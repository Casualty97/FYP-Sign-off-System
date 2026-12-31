// Owner: Role 3, Jun Kai.
// Visitor Data Archive runs: what is due, previews, the run itself (write, check, delete, clean up), history and recovery.
// Nothing is deleted without a look at the finished file right before it (finishedFile.js).
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const db = require('../../core/db');
const auth = require('../../core/auth');
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const { logAudit } = require('../../core/audit');
const { withoutVisitor } = require('../../core/log');
const { comesBack } = require('../../core/dbErrors');
const clockCheck = require('../../core/clockCheck');
const cacheStore = require('../analysis/cacheStore');
const parametersConfigStore = require('../parameters/store');
const settingsStore = require('./visitorSettings');
const schedule = require('./visitorSchedule');
const files = require('./visitorFiles');
const photoFolders = require('./photoFolders');
const folderTest = require('./folderTest');
const writer = require('./visitorWriter');
const deletedCounts = require('./deletedCounts');
const { photosOfArchive } = require('./photoDelete');
const archivedLeaves = require('./archivedLeaves');
const leftFiles = require('./leftFiles');
const { onDrive, disk, answered } = require('./silentDrive');
const finishedFile = require('./finishedFile');
const saveGate = require('./saveGate');
const oneDeletion = require('./oneDeletion');
const { patient, hold, isFree, whenLeftOver } = require('./runLock');
const { CHOICE_JOIN } = require('../admin/feedbackList');
const { forgetDeleted } = require('../trace/traceStore');

const STATE_FILE = 'visitor-archive-state.json';
const ACTIVE_STATUSES = ['running', 'deleting', 'cleaning'];
const CHUNK_SIZE = 500;
const RECENT_VISIT_MS = 60 * 1000;
const HAND_WAIT_MS = 30 * 1000; // somebody waits at the page, and the folder has answered a moment ago (visitorRoutes.js)
const CHANGED_MESSAGE = 'Some records changed while the archive was being written, so nothing was deleted. Run the archive again.';
const MISSING_FOLDER_MESSAGE = 'The archive folder is not available. Connect the drive that holds it, then try again.';
// a run that no server works on any more, by the last status it saved
const NOTHING_DONE = 'Nothing was archived or deleted.';
const ALREADY_RUNS = 'An archive is already running.';
const OLD_PAGE = 'This page is older than the last update of the kiosk, so no archive was started. Load it again (F5), then start once more.';
const NOT_ENDED = {
    running: 'The archive stopped before its end was saved. Nothing was deleted.',
    deleting: 'It is not known yet whether the records were deleted, because that has not been read from the database yet.',
    cleaning: 'The records were deleted, but the clean-up of their photos has not finished.'
};
// compared before the delete; archive_status, email_sent and email_sent_at change on their own and are left out
const FEEDBACK_COLUMNS = ['comment', 'admin_notes', 'metadata', 'is_active', 'data_retention', 'photo_path', 'processed_photo_path'];

const state = { busy: false, progress: null, recovering: null, stuck: null }; // stuck: why no archive starts although none runs
const reportedRecoveryErrors = new Set(); // "<run id>: <error>", so a row that keeps failing is logged once

const query = async (sql, params = []) => (await db.pool.promise().query(sql, params))[0];
const isoOf = (value) => (value ? new Date(value).toISOString() : null);
const { formatSize } = folderTest;

function chunks(list, size = CHUNK_SIZE) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

function httpError(status, message, field) {
    const error = new Error(message);
    error.status = status;
    if (field) error.field = field;
    return error;
}

const takenOver = () => Object.assign(new Error('Another server has taken this archive over.'), { takenOver: true });

// Changes the row of the run this server works on. Waits while the database is away, and leaves a run that was taken over alone
function updateRun(id, fields) {
    return patient(async () => {
        const { affectedRows } = await query("UPDATE visitor_archives SET ? WHERE id = ? AND status IN (?) AND stage <> 'recovering'", [fields, id, ACTIVE_STATUSES]);
        const row = affectedRows ? null : await getRunRow(id); // saved already, when only the answer to it was lost
        if (!affectedRows && !(row && row.stage === fields.stage && row.status === (fields.status || row.status) && !(Math.abs(fields.finished_at - row.finished_at) > 1000))) throw takenOver();
    });
}

function readAutomationState() {
    const file = paths.dataFile(STATE_FILE), read = readJson(file, null), good = read && typeof read === 'object' && !Array.isArray(read);
    const saved = good ? read : {}, damaged = !good && fs.existsSync(file); // then automaticState.js says that it is not known
    const waitMs = clockCheck.waitMs();
    const now = new Date().toISOString();
    const { enabledAt } = settingsStore.read().automatic;
    // one from before it was switched on is over, and a time ahead is from a clock that was wrong
    const failingSince = saved.failingSince <= now && saved.failingSince > (enabledAt > now ? '' : enabledAt) ? saved.failingSince : null;
    return { ...saved, failingSince, ...(damaged && { damaged }), ...(waitMs ? { waitsUntil: new Date(Date.now() + waitMs) } : {}) };
}

function writeAutomationState(next) {
    writeJsonAtomic(paths.dataFile(STATE_FILE), { lastAutomaticAt: next.lastAutomaticAt || null, lastAutomaticResult: next.lastAutomaticResult || null, failures: next.failures || null, failingSince: next.failingSince || null, countFrom: next.countFrom || null });
}

// A visitor seen in the minute before the records were collected, or later, is never deleted (a kiosk save takes
// seconds between its last_visit update and its feedback insert). Only that minute counts: older versions also moved
// last_visit at other updates (the consent clean-up did), and a wider window would keep those visitors past their keep period.
function recentGuard(collectedAt) {
    return new Date(collectedAt.getTime() - RECENT_VISIT_MS);
}

// Visitors with no feedback at all are due once last seen before the feedback cutoff (and not in that last minute)
function orphanGuard(criteria, collectedAt) {
    const recent = recentGuard(collectedAt);
    return criteria.feedbackBefore && criteria.feedbackBefore < recent ? criteria.feedbackBefore : recent;
}

// VIP leaves stay out of the archive (supervisor, 18 Nov 2026): a submission of a name on the VIP list is never saved to a
// zip or deleted, so the leaf stays on the tree with its name. Returns the ids of those submissions made before `before`
// (the lookup itself is archivedLeaves.vipLeafIds, which Permanent Data Deletion uses too).
const vipLeafIds = (before) => archivedLeaves.vipLeafIds('f.created_at < ?', [before]);

// Rows of one archive. With `only`, a run is limited to those ids and a missing list means none of that type.
// vipLeaves: how many submissions matched but stay out because they are VIP leaves.
async function collectRows(criteria, collectedAt) {
    const types = criteria.types || [];
    const only = criteria.only;
    const raw = { feedback: [], answers: [], likes: [], users: [], userTotals: new Map(), orphanIds: [], lostFound: [], questions: [], options: [], guard: recentGuard(collectedAt), vipLeaves: 0 };

    if (types.includes('feedback') && criteria.feedbackBefore) {
        if (only) {
            for (const part of chunks(only.feedbackIds || [])) raw.feedback.push(...await query('SELECT * FROM feedback WHERE created_at < ? AND id IN (?) ORDER BY id', [criteria.feedbackBefore, part]));
        } else {
            raw.feedback = await query('SELECT * FROM feedback WHERE created_at < ? ORDER BY id', [criteria.feedbackBefore]);
        }
        const vip = new Set(await vipLeafIds(criteria.feedbackBefore));
        const matched = raw.feedback.length;
        raw.feedback = raw.feedback.filter((f) => !vip.has(f.id));
        raw.vipLeaves = matched - raw.feedback.length;
    }
    for (const part of chunks(raw.feedback.map((f) => f.id))) {
        raw.answers.push(...await query(
            `SELECT fa.id, fa.feedback_id, fa.question_id, fa.answer_value, fa.created_at, q.question_text, q.question_type, qo.option_label
             FROM feedback_answers fa
             LEFT JOIN questions q ON q.id = fa.question_id
             ${CHOICE_JOIN}
             WHERE fa.feedback_id IN (?) ORDER BY fa.feedback_id, fa.id`, [part]));
        raw.likes.push(...await query('SELECT id, feedback_id, user_identifier, created_at FROM pledge_likes WHERE feedback_id IN (?) ORDER BY id', [part]));
    }
    for (const part of chunks([...new Set(raw.feedback.map((f) => f.user_id))])) {
        raw.users.push(...await query('SELECT * FROM users WHERE id IN (?) ORDER BY id', [part]));
        // all of each visitor's feedback, selected or not: decides who stays and whose email is not kept
        const totals = await query(
            `SELECT user_id, COUNT(*) AS total, SUM(LOWER(COALESCE(data_retention, '')) IN ('temporary', '7days', '7day')) AS temporary
             FROM feedback WHERE user_id IN (?) GROUP BY user_id`, [part]);
        for (const row of totals) raw.userTotals.set(row.user_id, { total: Number(row.total), temporary: Number(row.temporary) });
    }
    if (types.includes('feedback') && criteria.feedbackBefore && !only) {
        const orphans = await query(
            `SELECT * FROM users u WHERE COALESCE(u.last_visit, u.created_at) < ?
             AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.user_id = u.id) ORDER BY u.id`, [orphanGuard(criteria, collectedAt)]);
        raw.users.push(...orphans);
        raw.orphanIds = orphans.map((u) => u.id);
    }
    if (types.includes('lostFound') && criteria.lostFoundBefore) {
        const resolved = criteria.onlyResolved ? " AND status = 'resolved'" : '';
        if (only) {
            for (const part of chunks(only.lostFoundIds || [])) raw.lostFound.push(...await query(`SELECT * FROM lost_found_reports WHERE created_at < ?${resolved} AND id IN (?) ORDER BY id`, [criteria.lostFoundBefore, part]));
        } else {
            raw.lostFound = await query(`SELECT * FROM lost_found_reports WHERE created_at < ?${resolved} ORDER BY id`, [criteria.lostFoundBefore]);
        }
    }
    for (const part of chunks([...new Set(raw.answers.map((a) => a.question_id))])) {
        raw.questions.push(...await query('SELECT * FROM questions WHERE id IN (?) ORDER BY id', [part]));
        raw.options.push(...await query('SELECT id, question_id, option_label, display_order FROM question_options WHERE question_id IN (?) ORDER BY question_id, display_order', [part]));
    }
    return raw;
}

// encrypt: true for a real run (lost & found contact details are encrypted before anything is written).
// collectedAt: when the records are read, which decides the visitors that count as recently seen.
async function collect(criteria, encrypt, collectedAt = new Date()) {
    const raw = await collectRows(criteria, collectedAt);
    const plan = await files.planPhotos(raw.feedback, raw.lostFound, criteria.includePhotos !== false);
    const { lost, unread } = await photoFolders.lostFolders(query, plan.uncopied);
    if (unread.length) {
        const keyOf = ({ id, column }) => `${column}:${id}`, moved = new Set(unread.map(keyOf));
        plan.missing = plan.missing.filter((photo) => !moved.has(keyOf(photo)));
        plan.unread.push(...unread);
    }
    const selection = writer.buildSelection(raw, plan, { encrypt: encrypt ? auth.encryptEmail : null });
    selection.vipLeaves = raw.vipLeaves;
    selection.lostFolders = lost;
    // what staff have to confirm: every photo that should be in the zip and is not there, also the few of a folder that is not asked about
    selection.lostPhotos = lost.length ? plan.uncopied.length - unread.length : 0;
    return selection;
}

const isEmpty = (counts) => !counts.feedback && !counts.lostFound && !counts.visitors;

// photos / photoBytes: the photo files of the selected records (all of them go with the records);
// photosArchived: how many of those are written into the zip (none when photos are switched off);
// leaves / leavesNamed: the submissions the digital tree draws, and how many of those show a name there;
// vipLeaves: submissions that match the dates but are VIP leaves, so they are not in any of the other counts
async function preview(criteria) {
    const s = await collect(criteria, false);
    const c = s.counts;
    const drawn = archivedLeaves.countDrawn(s.records.feedback);
    return {
        counts: {
            feedback: c.feedback, visitors: c.visitors, visitorsKept: c.visitorsKept, visitorsDeleted: c.visitorsDeleted, answers: c.answers,
            likes: c.likes, lostFound: c.lostFound, photos: s.photosOnDisk, photosArchived: c.photos, missingPhotos: c.missingPhotos, unreadPhotos: c.unreadPhotos,
            leaves: drawn.leaves, leavesNamed: drawn.named, vipLeaves: s.vipLeaves
        },
        photoBytes: s.photoBytesOnDisk,
        photoProblem: files.unreadText(s.unreadPhotos), // '' or why nothing can be deleted now
        photoQuestion: s.lostFolders.length ? { text: photoFolders.lostText(s.lostFolders), photos: s.lostPhotos } : null, // null or what staff have to confirm first
        estimatedBytes: s.estimatedBytes,
        oldest: s.oldest,
        newest: s.newest,
        leaves: settingsStore.read().leaves // the window shows it and sends it back with the start
    };
}

// Criteria of an automatic run: cutoffs from now, only the record types that are switched on
function criteriaFromSettings(s, now = new Date()) {
    const types = [];
    if (s.feedback.enabled) types.push('feedback');
    if (s.lostFound.enabled) types.push('lostFound');
    return {
        types,
        feedbackBefore: s.feedback.enabled ? schedule.cutoffFor(s.feedback.keep, now) : null,
        lostFoundBefore: s.lostFound.enabled ? schedule.cutoffFor(s.lostFound.keep, now) : null,
        onlyResolved: s.lostFound.onlyResolved,
        includePhotos: s.includePhotos
    };
}

// The folder of a run and the names in it. A drive that gives no answer ends this after waitMs. No file of the archive is there
// yet, so nothing of this try goes on when the drive answers later. The first question wakes a drive that sleeps, because the other
// folders of the history have 5 seconds each
async function prepareTarget(requested, savedFolder, estimatedBytes, waitMs) {
    const chosen = typeof requested === 'string' && requested.trim() ? requested.trim() : savedFolder;
    const target = chosen ? path.resolve(chosen) : files.DEFAULT_FOLDER;
    const ask = (work) => folderTest.inTime(target, work, waitMs);
    let free, names;
    try {
        const problem = await ask(() => files.folderRealProblem(chosen || ''));
        if (problem) throw httpError(400, problem, 'folder');
        const gone = await folderTest.goneFolders();
        free = await ask((job) => folderTest.prepare(target, gone, job));
        folderTest.note({ folder: target });
        names = await ask(() => disk.readdir(target));
    } catch (error) {
        if (error.status || comesBack(error)) throw error;
        folderTest.note({ folder: target, error });
        throw httpError(400, error.gone || error.late ? error.message : `The archive folder cannot be used: ${folderTest.whyNot(target, error)}`, 'folder');
    }
    const needed = Math.ceil(estimatedBytes * 1.1) + folderTest.MIN_FREE;
    if (free < needed) throw httpError(400, `Not enough free space in the archive folder: about ${formatSize(needed)} is needed and ${formatSize(free)} is free.`, 'folder');
    return { target, names };
}

function setProgress(runId, fields) {
    if (state.progress && state.progress.runId === runId) Object.assign(state.progress, fields);
}

async function setStage(runId, stage, extra = {}) {
    setProgress(runId, { stage });
    await updateRun(runId, { stage, ...extra });
}

// Starts a run and returns its id once the history row exists; the work carries on in the background.
// Throws an error with .status 409 (busy), 503 (the settings file cannot be used) or 400 (nothing to archive, folder
// problem) before any row is written.
// photosGone: how many missing photos staff confirmed as really gone (photoFolders.js). Only the window sends it, and null when it had
// nothing to ask. A page from before the update does not send it at all
async function startRun({ trigger, startedBy = null, criteria, deleteAfter, folder, photosGone, req = null, onFinish = null }) {
    if (state.stuck) throw httpError(503, state.stuck);
    if (state.busy) throw httpError(409, ALREADY_RUNS);
    const { settings, problem, status = 503 } = settingsStore.forRun();
    if (problem) throw httpError(status, problem);
    state.busy = true;
    let started = false;
    try {
        await ensureRecovered();
        const active = await query('SELECT id FROM visitor_archives WHERE status IN (?) LIMIT 1', [ACTIVE_STATUSES]);
        if (active.length) throw httpError(409, ALREADY_RUNS);
        // The window that was confirmed says what happens to the leaves. Somebody else can have saved another choice since then
        const shown = deleteAfter && criteria.types.includes('feedback') && req && req.body ? req.body.leaves : undefined;
        // a page from before an update does not say it, and its window can have promised that the leaves stay without names
        if (shown === undefined && deleteAfter && criteria.types.includes('feedback') && req && settings.leaves !== 'keep') throw httpError(400, OLD_PAGE);
        if (shown !== undefined && shown !== settings.leaves) throw httpError(409, 'Somebody else changed the setting Leaves on the tree. No archive was started and nothing was deleted. Look at this window again, then start.', 'leaves');
        // whole seconds, like the TIMESTAMP columns it is compared with before the delete
        const collectedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
        const selection = await collect(criteria, true, collectedAt);
        if (isEmpty(selection.counts)) {
            throw httpError(400, selection.vipLeaves
                ? 'Nothing to archive: the only records that match these dates are VIP leaves, and VIP leaves stay on the tree.'
                : 'Nothing to archive: no records match these dates.');
        }
        // somebody agreed to a number. Photos that went or came back since then were not part of it
        const lost = selection.lostPhotos;
        if (deleteAfter && lost && req && photosGone === undefined) throw httpError(400, OLD_PAGE);
        if (deleteAfter && lost && photosGone !== undefined && photosGone !== lost) throw httpError(409, `The number of missing photos is ${lost} now${photosGone === null ? '' : `, not ${photosGone}`}. No archive was started and nothing was deleted. Look at this window again, then start.`, 'photos');
        const { target, names } = await prepareTarget(folder, settings.folder, selection.estimatedBytes, trigger === 'automatic' ? folderTest.WAIT_MS : HAND_WAIT_MS);
        const startedAt = new Date();
        const used = (await query('SELECT file_name FROM visitor_archives WHERE folder = ? AND file_name IS NOT NULL', [target])).map((r) => r.file_name);
        const fileName = files.pickArchiveName(target, startedAt, used, names);
        const c = selection.counts;
        const result = await query('INSERT INTO visitor_archives SET ?', [{
            started_at: startedAt, trigger_type: trigger, started_by: startedBy, status: 'running', stage: 'collecting',
            delete_records: deleteAfter ? 1 : 0, photos_included: criteria.includePhotos !== false ? 1 : 0,
            feedback_before: criteria.feedbackBefore || null, lost_found_before: criteria.lostFoundBefore || null,
            visitor_count: c.visitors, feedback_count: c.feedback, answer_count: c.answers, like_count: c.likes, lost_found_count: c.lostFound,
            photo_count: c.photos, missing_photo_count: c.missingPhotos, folder: target, file_name: fileName
        }]);
        const runId = result.insertId;
        state.progress = { runId, stage: 'collecting', processedEntries: 0, totalEntries: 0, processedBytes: 0, totalBytes: 0, startedAt: startedAt.toISOString() };
        const job = {
            runId, trigger, startedBy, criteria, deleteAfter: !!deleteAfter, folder: target, fileName, startedAt, selection, onFinish,
            confirmed: lost && photosGone === lost ? lost : 0,
            collectedAt, guard: recentGuard(collectedAt),
            // the "Leaves on the tree" setting as it was at the start; a later change only affects later archives
            leaves: { mode: settings.leaves, ...archivedLeaves.countDrawn(selection.records.feedback) },
            req: req ? { ip: req.ip, headers: { 'user-agent': req.headers['user-agent'] } } : null
        };
        started = true;
        const letGo = hold(runId);
        console.log(`Visitor archive ${runId} started (${trigger}): ${c.feedback} feedback, ${c.lostFound} lost & found, ${c.visitors} visitor${c.visitors === 1 ? '' : 's'}`);
        runJob(job)
            .catch((error) => console.error(`Visitor archive ${runId} stopped: ${error.message}`))
            .then(() => job.silent && afterSilence(job))
            .finally(() => { letGo(); state.busy = false; state.progress = state.stuck = null; });
        return runId;
    } finally {
        if (!started) state.busy = false;
    }
}

// Staff agreed that so many photos have no copy, and the history keeps that
const goneText = (n) => `The records were deleted, but ${n === 1 ? '1 photo was' : `${n} photos were`} missing and ${n === 1 ? 'has' : 'have'} no copy. That was confirmed before the start.`;
const both = (...sentences) => sentences.filter(Boolean).join(' ') || null;
// An archive that keeps the records is written without the photos that nobody could read or find, and says so
const withoutPhotos = (unread) => (unread ? `The archive was saved, but not every photo is in the zip. ${unread}` : null);
const stoppedEarly = (error) => `The records were deleted, but the clean-up stopped early (${error.message}).`;

// The run has ended because its drive gave no answer, but Windows can still write what was asked before. So no other archive starts until
// that has come back. Then the unfinished file goes, as after every other fault
async function afterSilence(job) {
    state.progress = null;
    if (job.silent.writes) state.stuck = `The drive of ${job.folder} still owes an answer from the archive of ${folderTest.timeOf(job.startedAt)}. The server may still be writing there, so it starts no other archive. Connect the drive again or pull it out. If that does not help, restart the kiosk server.`;
    const tidy = job.silent.rest.catch(() => {}).then(() => answered(job.folder)).then(async () => {
        if (await clearFiles(job)) await query("UPDATE visitor_archives SET file_state = 'none' WHERE id = ? AND file_state = ?", [job.runId, leftFiles.LEFT]);
    }).catch((error) => console.debug(`Visitor archive ${job.runId}: ${error.message}`)); // its row says that a file may be left
    if (job.silent.writes) await tidy;
}

async function runJob(job) {
    // a photo that nobody could read has no copy, so its record stays, and with it all the others: they are one delete. The run ends
    // before the zip, because the automatic archive tries again by itself and would leave a whole zip each time
    const unread = files.unreadText(job.selection.unreadPhotos);
    if (job.deleteAfter && unread) return finishRun(job, 'failed', `${NOTHING_DONE} ${unread}`);
    // most photos of a folder are missing, so it may be the wrong one. Only a person can say that they are really gone
    const lost = photoFolders.lostText(job.selection.lostFolders);
    if (job.deleteAfter && lost && !job.confirmed) return finishRun(job, 'failed', `${NOTHING_DONE} ${lost} ${photoFolders.CONFIRM}`);
    try {
        await writeAndCheck(job);
    } catch (error) {
        const why = error.unread ? `${NOTHING_DONE} ${files.unreadText([error.unread])}` : error.late ? `The archive was ended, because ${error.message}. ${NOTHING_DONE} Look whether the drive is connected and switched on, then archive again.` : `The archive could not be written: ${/^E[A-Z]+$/.test(error.code) ? folderTest.whyNot(job.folder, error) : error.message}`;
        return finishRun(job, 'failed', why, { file_state: job.cleared ? 'none' : leftFiles.LEFT });
    }
    if (!job.deleteAfter) return finishRun(job, 'saved', withoutPhotos(unread || lost));
    let visitorsDeleted;
    try {
        visitorsDeleted = await deleteWithFile(job);
    } catch (error) {
        // the commit got no answer: the row of the run tells whether the records went with it
        if (error.commitUnknown) return patient(() => recoverRow({ id: job.runId }, job)).catch((notRead) => endLater(job, notRead));
        // the transaction rolled back, so nothing was deleted
        if (error.fileLost) return endWithoutFile(job, error);
        if (error.recordsChanged) return finishRun(job, 'saved', CHANGED_MESSAGE);
        if (error.kioskBusy) return finishRun(job, 'saved', error.message);
        if (error.code === 'ER_NO_SUCH_TABLE') return finishRun(job, 'saved', 'The archive was saved and checked, but the database needs an update before records can be deleted: run npm run db:migrate, then archive again.');
        return finishRun(job, 'saved', `The archive was saved and checked, but the records could not be deleted: ${error.message}`);
    }
    // the records are gone now, so the run ends as done whatever the clean-up finds
    let warning = null;
    try {
        await setStage(job.runId, 'cleaning', { status: 'cleaning', visitors_deleted: visitorsDeleted });
        warning = await cleanUp(job.manifest, job.selection.records.feedback, job.mark);
    } catch (error) {
        if (comesBack(error)) return endLater(job, error);
        warning = stoppedEarly(error);
    }
    return finishRun(job, 'done', both(job.confirmed && goneText(job.confirmed), warning), { visitors_deleted: visitorsDeleted });
}

// write <name>.partial -> check it -> rename -> sidecar; any error removes every file of this run (job.cleared: for sure)
async function writeAndCheck(job) {
    const finalPath = path.join(job.folder, job.fileName);
    const partial = `${finalPath}.partial`;
    const sidecar = `${finalPath}.sha256`;
    const bytes = job.selection.estimatedBytes;
    // writes: the drive can still do it after the limit
    const drive = (work, writes) => onDrive(job.folder, work, bytes).catch((error) => { if (error.late) job.silent = { writes, rest: error.rest }; throw error; });
    try {
        job.place = await drive(() => leftFiles.placeOf(job.folder), false);
        await setStage(job.runId, 'writing');
        const meta = {
            archiveId: job.runId, createdAt: job.startedAt, createdBy: job.trigger === 'automatic' ? 'automatic' : job.startedBy, trigger: job.trigger,
            criteria: job.criteria, photosIncluded: job.criteria.includePhotos !== false, deleteAfterArchive: job.deleteAfter,
            encryption: { keyFingerprint: auth.keyFingerprint(), developmentKey: auth.usesDevelopmentKey() },
            leaves: job.leaves
        };
        const written = await drive(({ alive }) => writer.writeArchive(job.selection, meta, partial, (progress) => { alive(); setProgress(job.runId, progress); }), true);
        await setStage(job.runId, 'verifying');
        const check = await drive(() => writer.verifyArchive(partial, { ids: job.selection.ids }), false);
        if (!check.ok) throw new Error(`the finished file did not pass the check (${check.problems[0]})`);
        await drive(() => disk.rename(partial, finalPath), true);
        await drive(() => disk.writeFile(sidecar, `${written.sha256}  ${job.fileName}\n`), true);
        await updateRun(job.runId, { file_size: written.size, file_sha256: written.sha256, key_fingerprint: meta.encryption.keyFingerprint, file_state: 'present' });
        Object.assign(job, { fileSize: written.size, manifest: check.manifest, written: { file: finalPath, size: written.size, sha256: written.sha256, place: job.place } });
    } catch (error) {
        job.cleared = error.late ? !('place' in job) : await clearFiles(job, !error.takenOver); // before the place was known nothing was written
        throw error;
    }
}

// True when it is sure that no file of this run is left. zipToo: another server may have finished the file by now, then only the
// unfinished one of this server goes
function clearFiles(job, zipToo = true) {
    const mine = { id: job.runId, started_at: job.startedAt, folder: job.folder, file_name: job.fileName };
    return onDrive(job.folder, (wait) => leftFiles.clear(mine, async () => (await leftFiles.placeOf(job.folder)) === job.place, () => zipToo && !wait.over))
        .catch((error) => { if (error.late) return false; throw error; });
}

// The whole finished file is read again before the delete begins, and deleteRecords looks at it once more before its commit.
// When it looks different there, it is read again: a program that only touches it must not stop the archive
async function deleteWithFile(job) {
    for (let turn = 1; ; turn++) {
        job.mark = await finishedFile.readAgain(job.written);
        if (turn === 1) await setStage(job.runId, 'deleting', { status: 'deleting' });
        try { return await oneDeletion.ofRun(() => deleteRecords(job)); } catch (error) { if (error.fileLost !== 'touched' || turn === 3) throw error; }
    }
}

async function endWithoutFile(job, error) {
    const [status, message, fields] = finishedFile.endOf(error, job.folder);
    // the checksum file of a zip that is not there says nothing, and it holds no visitor data
    if (error.fileLost === 'gone') await disk.rm(`${job.written.file}.sha256`, { force: true }).catch(() => {});
    return finishRun(job, status, message, fields);
}

// Inside the delete transaction: locks the selected rows (FOR UPDATE, so nobody can change them before the commit)
// and compares them with what went into the zip. True when anything changed after the records were collected.
async function recordsChanged(all, job) {
    const { ids, records } = job.selection;
    const since = job.collectedAt;
    const archived = new Map(records.feedback.map((f) => [f.id, f]));
    const archivedIds = { feedback_answers: new Set(), pledge_likes: new Set() };
    for (const f of records.feedback) {
        for (const answer of f.answers || []) archivedIds.feedback_answers.add(answer.id);
        for (const like of f.likes || []) archivedIds.pledge_likes.add(like.id);
    }
    for (const part of chunks(ids.feedback)) {
        const rows = await all(`SELECT id, ${FEEDBACK_COLUMNS.join(', ')} FROM feedback WHERE id IN (?) FOR UPDATE`, [part]);
        for (const row of rows) {
            const before = archived.get(row.id) || {};
            if (FEEDBACK_COLUMNS.some((column) => (row[column] ?? null) !== (before[column] ?? null))) return true;
        }
        // answers and likes added since would go with their feedback without being in the zip. Compared by id:
        // created_at has whole seconds, so a like from earlier in the same second as collectedAt would look new.
        for (const table of ['feedback_answers', 'pledge_likes']) {
            const current = await all(`SELECT id FROM ${table} WHERE feedback_id IN (?) FOR UPDATE`, [part]);
            if (current.some((row) => !archivedIds[table].has(row.id))) return true;
        }
    }
    for (const part of chunks(ids.lostFound)) {
        const rows = await all('SELECT status, updated_at FROM lost_found_reports WHERE id IN (?) FOR UPDATE', [part]);
        if (rows.some((row) => (row.updated_at && new Date(row.updated_at) >= since) || (job.criteria.onlyResolved && row.status !== 'resolved'))) return true;
    }
    return false;
}

// One transaction: answers and likes go with their feedback (ON DELETE CASCADE); a visitor only goes when no feedback
// is left and they were not seen since the guard. Rolls back, with error.recordsChanged, when a record changed.
// Every deleted row is also added to deleted_record_counts in this transaction, so running totals keep counting it.
// A kiosk save goes first: the transaction checks the save gate before every statement and is rolled back and run
// again from the top when a save starts (error.kioskBusy after too many tries).
// With "Leaves on the tree" on keep or initials, the leaf of every feedback row the tree was drawing is written to
// archived_leaves in this transaction, just before the row is deleted, and is not counted as a deleted leaf.
// The row of the run goes to 'cleaning' in this transaction too, so it always tells whether the records are gone. What staff confirmed
// goes into it as well, for a run that is cut off after this.
function deleteRecords(job) {
    const { ids, records } = job.selection;
    const leafOptions = archivedLeaves.keeps(job.leaves.mode)
        ? { mode: job.leaves.mode, details: archivedLeaves.detailsOf(records), archiveId: job.runId }
        : null;
    return saveGate.deleteStep((checkpoint) => new Promise((resolve, reject) => {
        db.withTransaction((tx, finish) => {
            const run = async (sql, params) => {
                await checkpoint();
                return new Promise((ok, fail) => tx.run(sql, params, function (error) { if (error) fail(error); else ok(this.changes); }));
            };
            const all = async (sql, params) => {
                await checkpoint();
                return new Promise((ok, fail) => tx.all(sql, params, (error, rows) => (error ? fail(error) : ok(rows))));
            };
            (async () => {
                if (!(await all("SELECT id FROM visitor_archives WHERE id = ? AND status = 'deleting' AND stage = 'deleting' FOR UPDATE", [job.runId])).length) throw takenOver();
                if (await recordsChanged(all, job)) throw Object.assign(new Error(CHANGED_MESSAGE), { recordsChanged: true });
                await deletedCounts.deleteCounted({ all, run }, 'feedback', ids.feedback, { keepLeaves: leafOptions ? archivedLeaves.keeper(leafOptions) : null });
                let visitorsDeleted = 0;
                for (const part of chunks(ids.visitorsDeleted)) {
                    const due = await all(
                        `SELECT id FROM users WHERE id IN (?) AND COALESCE(last_visit, created_at) < ?
                         AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.user_id = users.id) FOR UPDATE`, [part, job.guard]);
                    visitorsDeleted += await deletedCounts.deleteCounted({ all, run }, 'users', due.map((user) => user.id));
                }
                await deletedCounts.deleteCounted({ all, run }, 'lost_found_reports', ids.lostFound);
                await run("UPDATE visitor_archives SET status = 'cleaning', stage = 'cleaning', visitors_deleted = ?, error_message = ? WHERE id = ?", [visitorsDeleted, job.confirmed ? goneText(job.confirmed) : null, job.runId]);
                await checkpoint(); // the last question to the gate before the commit
                await finishedFile.look(job.mark); // after it, because a file that is gone cannot be brought back, and a save only waits
                return visitorsDeleted;
            })().then((count) => { finish(null, count); }, (error) => { finish(error); });
        }, (error, count) => (error ? reject(error) : resolve(count)));
    }));
}

// Pledge texts and answers of the deleted feedback that no remaining feedback uses -> removed from the analysis cache
async function purgeAnalysisCache(feedbackRecords) {
    const texts = new Set();
    for (const f of feedbackRecords) {
        texts.add(cacheStore.normalizeAnalysisText(f.comment));
        for (const a of f.answers || []) texts.add(cacheStore.normalizeAnalysisText(a.answer_value));
    }
    texts.delete('');
    if (!texts.size) return;
    for (const row of await query('SELECT comment AS text FROM feedback')) texts.delete(cacheStore.normalizeAnalysisText(row.text));
    for (const row of await query('SELECT answer_value AS text FROM feedback_answers')) texts.delete(cacheStore.normalizeAnalysisText(row.text));
    if (texts.size) await cacheStore.purgeTexts(texts);
}

// Deletes the photo files of the deleted rows that no remaining row points at; returns a warning or null. manifest: read out of the
// finished zip, and only the photos go that it has or that were left out on purpose (visitorFiles.js photosToDelete). Waits while the
// database is away and throws when it stays away, because then all of it has to be done again. mark: the finished file as it
// was read before the delete. When it is not that file any more, the photos stay: they are the only ones left
async function cleanUp(manifest, feedbackRecords, mark) {
    forgetDeleted(); // the numbers that tied them to their earlier tries (trace/visitNumbers.js)
    // before the photos are noted: the retention clean up deletes what a note names
    let note = await finishedFile.lookWell(mark).then(() => null, (error) => finishedFile.photosKept(error));
    if (!note) {
        const photos = photosOfArchive(files.photosToDelete(manifest));
        ({ note } = await photos.finish((sql, params) => patient(() => query(sql, params))));
    }
    try {
        await patient(() => purgeAnalysisCache(feedbackRecords || []));
    } catch (error) {
        if (comesBack(error)) throw error;
        note = `${note ? `${note} Also, ` : ''}their pledge texts could not be removed from the analysis cache (${error.code || error.message}).`;
    }
    return note ? `The records were deleted, but ${note}` : null;
}

async function finishRun(job, status, message, extra = {}) {
    const error = message ? withoutVisitor(message).slice(0, 500) : null; // the history and the page show it
    try {
        await updateRun(job.runId, { status, stage: 'finished', finished_at: new Date(), error_message: error, ...extra });
    } catch (updateError) {
        return endLater(job, updateError);
    }
    ended(job, status, error);
}

// The end of a run is not known or could not be saved: its row stays as it is, and recover() ends it
function endLater(job, error) {
    console.error(`Visitor archive ${job.runId}: its end is not saved yet, the server looks again by itself (${error.message})`);
    if (job.onFinish) job.onFinish({ runId: job.runId, status: 'interrupted', error: 'Its end could not be saved yet.' });
}

function ended(job, status, error, audit = true) {
    if (audit && (status === 'done' || status === 'saved')) {
        const what = `visitor_archive:records ${status === 'done' ? 'deleted' : 'kept'}`;
        if (job.trigger === 'automatic') logAudit('VISITOR_ARCHIVE_AUTO', 'system', what, job.runId, null);
        else logAudit('VISITOR_ARCHIVE_RUN', job.startedBy, what, job.runId, job.req);
    }
    const c = job.selection.counts;
    if (status === 'failed' || status === 'interrupted') console.log(`Visitor archive ${job.runId} ${status}: ${error}`);
    else console.log(`Visitor archive ${job.runId} ${status === 'done' ? 'done, records deleted' : 'saved, records kept'}: ${job.fileName} (${formatSize(job.fileSize || 0)}), ${c.feedback} feedback, ${c.lostFound} lost & found${error ? `. ${error}` : ''}`);
    if (job.trigger === 'manual' && status === 'done') require('./automaticState').endFailure(); // it catches its own errors
    if (job.onFinish) {
        try { job.onFinish({ runId: job.runId, status, error }); } catch (callbackError) { console.debug(`Visitor archive ${job.runId}: ${callbackError.message}`); }
    }
}

async function countVisitorsLeft(visitorIds) {
    let left = 0;
    for (const part of chunks(visitorIds)) left += (await query('SELECT id FROM users WHERE id IN (?)', [part])).length;
    return left;
}

// True when the delete step never happened: a feedback or lost & found id of the archive is still there or, for an
// archive of visitors only, every one of them still is (after a delete the guard can rightly keep a few)
async function stillInDatabase(ids) {
    for (const part of chunks(ids.feedback || [])) if ((await query('SELECT id FROM feedback WHERE id IN (?) LIMIT 1', [part])).length) return true;
    for (const part of chunks(ids.lostFound || [])) if ((await query('SELECT id FROM lost_found_reports WHERE id IN (?) LIMIT 1', [part])).length) return true;
    const visitors = ids.visitorsDeleted || [];
    if ((ids.feedback || []).length || (ids.lostFound || []).length || !visitors.length) return false;
    return (await countVisitorsLeft(visitors)) === visitors.length;
}

// The zip of a run that was cut off. It has to be the one that this run wrote: another stick can have the same letter, and a
// whole zip of another archive under this name. why: what is wrong with it, or null. mark: for the look before the photos go
async function fileOf(row, file) {
    let mark = null, why = null, unread = false;
    try { mark = await finishedFile.readAgain({ file, size: row.file_size, sha256: row.file_sha256 }); } catch (error) {
        unread = error.fileLost === 'unread';
        why = { changed: 'the archive file is not the one that was written', unread: `the archive file could not be read (${error.why})` }[error.fileLost] || 'the archive file is missing';
    }
    const check = mark && await onDrive(row.folder, () => writer.verifyArchive(file), row.file_size);
    if (check && !check.ok) why = `the archive file did not pass the check (${check.problems[0]})`;
    return { mark, why, unread, manifest: check && check.manifest };
}

// Ends a run that was cut off (restart, crash, power cut, a database that went away): never delete anything without a
// checked manifest. job: the run of this server when its commit got no answer
async function recoverRow({ id, stage }, job = null) {
    // Taken over first, so a server that still works on it stops. This waits for a delete transaction that is still open:
    // afterwards 'cleaning' means deleted, and 'deleting' means that nothing was
    const { affectedRows } = await query("UPDATE visitor_archives SET stage = 'recovering' WHERE id = ? AND status IN (?)", [id, ACTIVE_STATUSES]);
    const row = await getRunRow(id);
    if (!affectedRows) return job && ended(job, row.status, row.error_message, false); // another server has ended it, with its line in the audit log
    const end = async (status, message, extra = {}) => {
        const error = message ? message.slice(0, 500) : null;
        await patient(() => query("UPDATE visitor_archives SET ? WHERE id = ? AND stage = 'recovering'", [{ status, stage: 'finished', finished_at: new Date(), error_message: error, ...extra }, id]));
        const counts = { feedback: row.feedback_count, lostFound: row.lost_found_count };
        ended(job || { runId: id, trigger: row.trigger_type, startedBy: row.started_by, fileName: row.file_name, fileSize: row.file_size, selection: { counts } }, status, error);
    };
    const finalPath = row.folder && row.file_name ? path.join(row.folder, row.file_name) : null;
    const found = (row.status !== 'running' || row.file_state === 'present') && finalPath ? await fileOf(row, finalPath) : { why: 'the archive file is missing' };
    if (row.status === 'running') {
        if (!found.why) return end('saved', row.delete_records ? 'Stopped before the delete step. This archive deleted nothing.' : withoutPhotos(files.unreadText(found.manifest.unreadPhotos || [])));
        // before the stage "writing" there was no file yet
        // a whole file that could not be read now stays
        const cleared = !finalPath || await onDrive(row.folder, (wait) => leftFiles.clear(row, async () => stage === 'collecting' || leftFiles.inDataFolder(row.folder), () => !found.unread && !wait.over))
            .catch((error) => { if (error.late) return false; throw error; });
        return end('interrupted', 'The archive stopped before its file was finished. Nothing was deleted.', { file_state: cleared ? 'none' : leftFiles.LEFT });
    }
    if (found.why) {
        if (row.status === 'deleting') return end(found.mark ? 'saved' : 'failed', `The archive stopped during the delete step and ${found.why}. Check whether the records are still in the database before archiving again.`);
        return end('done', both(row.error_message, `The records were deleted, but ${found.why}, so the photo clean-up was not finished.`));
    }
    const ids = found.manifest.ids || {};
    if (row.status === 'deleting' && await stillInDatabase(ids)) {
        return end('saved', 'Stopped before the records were deleted; they are still in the database.');
    }
    const extra = {};
    if (row.status === 'deleting') extra.visitors_deleted = (ids.visitorsDeleted || []).length - await countVisitorsLeft(ids.visitorsDeleted || []);
    const data = await onDrive(row.folder, () => writer.readArchiveData(finalPath), row.file_size);
    // a fault of its own must not keep the row open, or no archive starts any more
    const warning = await cleanUp(found.manifest, data.feedback, found.mark).catch((error) => { if (comesBack(error)) throw error; return withoutVisitor(stoppedEarly(error)); });
    return end('done', both(row.error_message, warning), extra);
}

async function recover() {
    const rows = await query('SELECT * FROM visitor_archives WHERE status IN (?) ORDER BY id', [ACTIVE_STATUSES]);
    for (const row of rows) {
        try {
            if (!progressFor(row.id)) await whenLeftOver(row.id, () => recoverRow(row));
        } catch (error) {
            const key = `${row.id}: ${error.message}`;
            if (!reportedRecoveryErrors.has(key)) console.error(`Visitor archive ${row.id}: recovery failed (${error.message})`);
            reportedRecoveryErrors.add(key);
        }
    }
    state.recovering = null; // the next tick or run looks again
    leftFiles.findForgotten(); // nobody waits for it, because a drive may not answer
}

// Ends the runs that were cut off, one look at a time: at the start, at every tick and before a new run
function ensureRecovered() {
    if (!state.recovering) state.recovering = recover().catch((error) => { state.recovering = null; throw error; });
    return state.recovering;
}

function archivePath(row) {
    return row.folder && row.file_name ? path.join(row.folder, row.file_name) : null;
}

const keptPath = (row) => (row.file_state === 'present' ? archivePath(row) : null);

// exists: whether the zip is on disk (describeRun checks it); leaves: { kept, initials } left on the digital tree
function toRun(row, exists = false, leaves = null) {
    return {
        id: row.id,
        startedAt: isoOf(row.started_at),
        finishedAt: isoOf(row.finished_at),
        trigger: row.trigger_type,
        startedBy: row.started_by,
        status: row.status,
        stage: row.stage === 'recovering' ? row.status.replace('running', 'verifying') : row.stage,
        deleteRecords: !!row.delete_records,
        photosIncluded: !!row.photos_included,
        feedbackBefore: isoOf(row.feedback_before),
        lostFoundBefore: isoOf(row.lost_found_before),
        counts: {
            visitors: row.visitor_count, visitorsDeleted: row.visitors_deleted, feedback: row.feedback_count, answers: row.answer_count,
            likes: row.like_count, lostFound: row.lost_found_count, photos: row.photo_count, missingPhotos: row.missing_photo_count,
            leavesKept: leaves ? leaves.kept : 0, leavesWithInitials: leaves ? leaves.initials : 0
        },
        file: {
            name: row.file_name, folder: row.folder, size: row.file_size === null ? null : Number(row.file_size), sha256: row.file_sha256,
            state: row.file_state, deletedAt: isoOf(row.file_deleted_at), exists
        },
        keyFingerprint: row.key_fingerprint,
        keyMatches: row.key_fingerprint ? row.key_fingerprint === auth.keyFingerprint() : null,
        error: row.error_message
    };
}

// Only a run that deleted its records can have left leaves on the tree
const mayKeepLeaves = (row) => row.status === 'done' && !!row.delete_records;

// The run object with its file looked up on disk: file.exists is null when its folder did not answer.
// leavesByRun and there: the kept-leaf counts, and whether the file is there, when the caller already read them for several runs.
async function describeRun(row, leavesByRun = null, there) {
    if (ACTIVE_STATUSES.includes(row.status) && !progressFor(row.id) && await isFree(row.id).catch(() => false)) {
        row = await getRunRow(row.id) || row; // read again, because it may have ended a moment ago
        there = undefined;
        if (NOT_ENDED[row.status]) row = { ...row, status: 'interrupted', error_message: `${NOT_ENDED[row.status]} The server looks again by itself, within 15 minutes and before the next archive.` };
    }
    if (there === undefined) [there] = await folderTest.filesThere([keptPath(row)]);
    const counts = leavesByRun || (mayKeepLeaves(row) ? await archivedLeaves.countsForRuns([row.id]) : null);
    return toRun(row, there, counts ? counts.get(row.id) || null : null);
}

async function getRunRow(id) {
    const rows = await query('SELECT * FROM visitor_archives WHERE id = ?', [id]);
    return rows[0] || null;
}

async function listRuns(limit) {
    const rows = await query('SELECT * FROM visitor_archives ORDER BY id DESC LIMIT ?', [limit]);
    const leavesByRun = await archivedLeaves.countsForRuns(rows.filter(mayKeepLeaves).map((row) => row.id));
    const there = await folderTest.filesThere(rows.map(keptPath));
    return Promise.all(rows.map((row, i) => describeRun(row, leavesByRun, there[i])));
}

function progressFor(runId) {
    return state.progress && state.progress.runId === Number(runId) ? { ...state.progress } : null;
}

// Deletes the zip and its sidecar and records why (deleted by an admin, or expired). An unplugged drive looks like a
// missing file, so the folder must be there first: otherwise a 409 and nothing is recorded (the file is still there).
// stillDue: asked after the wait for the drive, right before the file is deleted. False or an error: it stays
async function removeArchiveFile(row, fileState, limit, stillDue = () => true) {
    const file = archivePath(row);
    // <Jun Kai start> on another drive with the same letter, the file with this name can be the only copy of another archive
    const { gone, own, late } = file ? await leftFiles.whose(row) : { gone: true };
    if (own === false) throw httpError(409, `The file with this name in the folder ${row.folder} belongs to another archive, so it was not deleted. Connect the drive that holds the file of this archive, then open this window again.`);
    if (row.file_state === leftFiles.LEFT && !own) throw httpError(409, `The file of this archive is not in the folder ${row.folder} any more, or it cannot be read now. Nothing was deleted now. Close this window and look at the history.`);
    if (!gone && !own) throw Object.assign(httpError(409, `The file ${row.file_name} in the folder ${row.folder} cannot be read now, so it is not known to which archive it belongs. It was not deleted. Try again later, or delete it by hand when you know what it is.`), { late });
    // <Jun Kai end>
    if (file) {
        const there = await folderTest.folderThere(row.folder, limit).catch((error) => { throw Object.assign(httpError(409, error.message), { late: error.late }); });
        if (!there) throw httpError(409, MISSING_FOLDER_MESSAGE);
        if (!await stillDue()) throw httpError(409, 'The keep time was made longer in the meantime.');
        const remove = async () => {
            await disk.rm(file, { force: true, maxRetries: 5 });
            await disk.rm(`${file}.sha256`, { force: true, maxRetries: 5 }).catch(() => {}); // it holds no visitor data, and the zip is gone
        };
        // the timer goes on after its limit. Somebody at the page waits, because the drive has answered a moment ago and "not deleted" could be wrong
        await (limit ? folderTest.inTime(row.folder, remove, limit) : remove()).catch((error) => { throw error.late ? Object.assign(httpError(409, `${error.message} ${error.began ? 'It is not known whether the archive file was deleted.' : 'The archive file was not deleted.'}`), { late: true }) : error; });
    }
    await patient(() => query('UPDATE visitor_archives SET ? WHERE id = ?', [{ file_state: fileState, file_deleted_at: new Date() }, row.id])).catch(() => { throw Object.assign(httpError(503, 'The archive file was deleted, but its line in the history could not be changed. Press Delete again later.'), { fileGone: true }); });
}

// Runs whose old file gave no answer. They come last the next time, so a broken one does not hold back the others for good
const lateFiles = new Set();

// Finished runs whose zip is past the keep period (keepFiles.amount 0 keeps them forever)
async function filesToExpire(keepFiles, now = new Date()) {
    if (!(Number(keepFiles && keepFiles.amount) > 0)) return [];
    const rows = await query("SELECT * FROM visitor_archives WHERE file_state = 'present' AND finished_at IS NOT NULL AND status NOT IN (?)", [ACTIVE_STATUSES]);
    return rows.filter((row) => schedule.filesExpired(keepFiles, row.finished_at, now));
}

// <Jun Kai start>
// After a save of the settings (by is a person) a fault here is no "could not save": the timer deletes these files later
async function expireFiles(keepFiles, now = new Date(), by = 'system', req = null) {
    try {
        return await expireDue(keepFiles, now, by, req);
    } catch (error) {
        if (by === 'system') throw error;
        console.error('Visitor archive: old files are not deleted yet:', error.message);
        return { count: 0, bytes: 0 };
    }
}
// <Jun Kai end>

// Deletes those zips; one on a drive that is not plugged in is skipped and tried again at the next tick.
// by / req: who the audit log names ('system' for the scheduler). Returns { count, bytes } of the deleted files.
async function expireDue(keepFiles, now, by, req) {
    let count = 0;
    let bytes = 0;
    // staff can save a longer keep time while a drive is waited for, and what is deleted is gone for good
    const stillDue = (row) => { const { settings, problem } = settingsStore.forRun(); return !problem && schedule.filesExpired(settings.keepFiles, row.finished_at, now); };
    const silent = []; // folders that gave no answer. The other files beside them are not asked: each would wait as long
    for (const row of (await filesToExpire(keepFiles, now)).sort((a, b) => lateFiles.has(a.id) - lateFiles.has(b.id))) {
        try {
            if (silent.some((folder) => folderTest.isBeside(row.folder, folder))) throw new Error('its drive gave no answer for another file');
            await removeArchiveFile(row, 'expired', by === 'system' ? 60000 : undefined, () => stillDue(row)); // nobody waits for the timer, and a USB drive that sleeps needs up to 10 seconds
            logAudit('VISITOR_ARCHIVE_EXPIRE', by, 'visitor_archive', row.id, req);
            count++;
            bytes += Number(row.file_size) || 0;
            lateFiles.delete(row.id);
        } catch (error) {
            if (error.late) { silent.push(row.folder); lateFiles.add(row.id); }
            console.debug(`Visitor archive ${row.id}: expired file not removed (${error.message})`);
        }
    }
    if (count) console.debug(`Visitor archive: ${count} file(s) past the keep period deleted`);
    return { count, bytes };
}

// The files the database still lists as kept, without the ones that are not on the disk any more (deleted by hand, or on a
// drive that is not there): those are counted on their own, so nobody counts on a file that is gone. unchecked: how many files
// nobody knows about, because their drive did not answer.
// all: { files, bytes } of every listed file; rows: the newest listed files with their folder, name and size
async function filesOnDisk(all, rows) {
    const there = await folderTest.filesThere(rows.map(archivePath));
    const gone = rows.filter((_, i) => !there[i]);
    const unchecked = there.filter((one) => one === null).length;
    return { files: Number(all.files) - gone.length, bytes: Number(all.bytes) - gone.reduce((sum, row) => sum + Number(row.file_size || 0), 0), missing: gone.length - unchecked, ...(unchecked && { unchecked }) };
}

async function overview() {
    const s = settingsStore.read();
    const note = settingsStore.note(); // problem: why these may not be the saved settings, or null
    const now = new Date();
    const feedbackBefore = schedule.cutoffFor(s.feedback.keep, now);
    const lostFoundBefore = schedule.cutoffFor(s.lostFound.keep, now);
    const vip = await vipLeafIds(feedbackBefore); // never archived, so not counted as ready
    const [fb] = await query(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest, COUNT(DISTINCT user_id) AS visitors,
                SUM(photo_path IS NOT NULL AND photo_path <> '') + SUM(processed_photo_path IS NOT NULL AND processed_photo_path <> '') AS photos
         FROM feedback WHERE created_at < ?${vip.length ? ' AND id NOT IN (?)' : ''}`, vip.length ? [feedbackBefore, vip] : [feedbackBefore]);
    const [orphans] = await query('SELECT COUNT(*) AS n FROM users u WHERE COALESCE(u.last_visit, u.created_at) < ? AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.user_id = u.id)', [feedbackBefore]);
    const [lf] = await query(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest, SUM(item_photo_path IS NOT NULL AND item_photo_path <> '') AS photos
         FROM lost_found_reports WHERE created_at < ?${s.lostFound.onlyResolved ? " AND status = 'resolved'" : ''}`, [lostFoundBefore]);
    const [totals] = await query(
        `SELECT COUNT(*) AS runs, COALESCE(SUM(file_state = 'present'), 0) AS files,
                COALESCE(SUM(CASE WHEN file_state = 'present' THEN file_size END), 0) AS bytes, COALESCE(SUM(file_state = 'partial'), 0) AS unfinished
         FROM visitor_archives`);
    // the page counts how many files a shorter "Keep archive files" would delete
    const present = await query("SELECT id, finished_at, file_size, status, delete_records, folder, file_name FROM visitor_archives WHERE file_state = 'present' ORDER BY id DESC LIMIT 1000");
    const [last] = await query('SELECT * FROM visitor_archives ORDER BY id DESC LIMIT 1');
    // asked together, so two drives that hang take 5 seconds and not 10
    const report = folderTest.savedReport();
    const [automatic, folder, lastRun, onDisk] = await Promise.all([require('./automaticState').read(now, report), report, last ? describeRun(last) : null, filesOnDisk(totals, present)]);
    const softArchive = parametersConfigStore.readParametersConfig().archiveSettings || {};
    return {
        settings: s,
        ...note,
        limits: settingsStore.LIMITS,
        defaults: { folder: files.DEFAULT_FOLDER },
        folder,
        due: {
            feedback: { enabled: s.feedback.enabled, before: feedbackBefore.toISOString(), beforeDay: schedule.toSgtDay(feedbackBefore), count: Number(fb.n), oldest: isoOf(fb.oldest), vipLeaves: vip.length },
            lostFound: { enabled: s.lostFound.enabled, before: lostFoundBefore.toISOString(), beforeDay: schedule.toSgtDay(lostFoundBefore), count: Number(lf.n), oldest: isoOf(lf.oldest) },
            visitors: s.feedback.enabled ? Number(fb.visitors) + Number(orphans.n) : 0,
            orphanVisitors: s.feedback.enabled ? Number(orphans.n) : 0,
            photos: (s.feedback.enabled ? Number(fb.photos || 0) : 0) + (s.lostFound.enabled ? Number(lf.photos || 0) : 0)
        },
        automatic,
        running: state.progress ? { ...state.progress } : null,
        lastRun,
        totals: { runs: Number(totals.runs), ...onDisk },
        presentFiles: present.map((row) => ({
            id: row.id, finishedAt: isoOf(row.finished_at), size: row.file_size === null ? null : Number(row.file_size),
            recordsDeleted: row.status === 'done' && !!row.delete_records
        })),
        unfinishedFiles: Number(totals.unfinished),
        softArchive: { enabled: softArchive.autoArchiveEnabled === true, afterDays: Number(softArchive.archiveAfterDays) || 90 },
        encryption: { keyFingerprint: auth.keyFingerprint(), developmentKey: auth.usesDevelopmentKey() }
    };
}

module.exports = {
    ACTIVE_STATUSES, ALREADY_RUNS, httpError, formatSize, preview, criteriaFromSettings, startRun, ensureRecovered, isBusy: () => state.busy, stuck: () => state.stuck, progressFor,
    getRunRow, listRuns, toRun, describeRun, archivePath, removeArchiveFile, filesToExpire, expireFiles, filesOnDisk, overview, readAutomationState, writeAutomationState,
    cleanUp, finishRun // for the unit tests
};
// <Jun Kai end>
