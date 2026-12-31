// Owner: Role 3, Jun Kai.
// Admin Visitor Data Archive API, mounted at /api/admin/visitor-archive (system_admin only): overview, settings, folder check, preview, runs, the archive viewer, and the photos that belong to no sign off.
// <Jun Kai start>
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { once } = require('events');
const { pipeline } = require('stream/promises');
const { isDeepStrictEqual } = require('util'); // <Jun Kai/>
const auth = require('../../core/auth');
const requestLimit = require('../../core/requestLimit'); // <Jun Kai/> request limits per address
const db = require('../../core/db');
const zip = require('../../core/zip');
const { logAudit, watchDownload } = require('../../core/audit'); // <Jun Kai/> watchDownload
const { changedMeanwhile } = require('../../core/olderPage');
const settingsStore = require('./visitorSettings');
const schedule = require('./visitorSchedule');
const files = require('./visitorFiles');
const folderTest = require('./folderTest');
const writer = require('./visitorWriter');
const runner = require('./visitorRunner');
const automaticState = require('./automaticState');
const leftFiles = require('./leftFiles');
const { disk, readStream, known } = require('./silentDrive');
const unusedPhotos = require('./unusedPhotos');
const oneDeletion = require('./oneDeletion');
const keptCopies = require('./keptCopies');
const settingsReview = require('./settingsReview'); // <Jun Kai/> warnings for risky settings

const router = express.Router();
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
// The same, but it sees the rows of a save that is still open too. The setting is for the one statement after it
async function queryOpenToo(sql, params) {
    const connection = await db.pool.promise().getConnection();
    try {
        await connection.query('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED');
        const [rows] = await connection.query(sql, params);
        connection.release();
        return rows;
    } catch (error) {
        connection.destroy(); // the setting may still wait for its statement, and the next one is not ours
        throw error;
    }
}
const httpError = runner.httpError;

const UNLOCK_MS = 10 * 60 * 1000;
const LOCKOUT_MS = 60 * 1000;
const MAX_WRONG_PASSWORDS = 5;
const SESSION_IDLE_MS = 30 * 60 * 1000; // the session cookie's idle timeout in server.js
const VIEW_CACHE_MS = 5 * 60 * 1000;
const PHOTO_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

let viewCache = null; // parsed records of the last archive opened in the View dialog
// Wrong passwords and unlocks per session, kept here and not in req.session: the MemoryStore gives every request its
// own copy of the session and saves it at the end, so overlapping requests would overwrite each other's values
const attempts = new Map(); // sessionID -> { wrong, lockedUntil, pending, at }
const unlocks = new Map(); // sessionID -> when the unlock ends (ms)

function pruneSessions(now) {
    for (const [sid, entry] of attempts) {
        if (!entry.pending && entry.lockedUntil <= now && (entry.wrong === 0 || now - entry.at > SESSION_IDLE_MS)) attempts.delete(sid);
    }
    for (const [sid, until] of unlocks) if (until <= now) unlocks.delete(sid);
}

function fail(res, error, what) {
    if (error.status) return res.status(error.status).json({ success: false, error: error.message, ...(error.field ? { field: error.field } : {}) });
    if (error.late) return res.status(503).json({ success: false, error: error.message }); // a drive that owes an answer (silentDrive.js)
    if (error.forStaff) return res.status(500).json({ success: false, error: error.forStaff }); // the settings file could not be saved
    if (error.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ success: false, error: 'Table visitor_archives is missing: run npm run db:migrate' });
    console.error(`Visitor archive ${what} failed: ${error.message}`);
    return res.status(500).json({ success: false, error: `Visitor archive ${what} failed: ${error.message}` });
}

const isBcryptHash = (value) => typeof value === 'string' && /^\$2[aby]\$\d{2}\$/.test(value);

async function passwordMatches(userId, password) {
    const rows = await query('SELECT password_hash FROM admin_users WHERE id = ? AND is_active = 1', [userId]);
    const hash = rows[0] ? rows[0].password_hash : null;
    if (!hash) return false;
    // a fresh install keeps the seeded admin password in plain text until the first login upgrades it
    return isBcryptHash(hash) ? auth.verifyPassword(password, hash) : password === hash;
}

// Re-checks the signed-in admin's own password (not auth.loginUser, which bumps last_login).
// A wrong password is 403 "Wrong password." (a 401 would log the admin out); 5 wrong in a row lock it for a minute.
// The attempt is counted before the first await and a second check while one is running is refused, so requests
// sent together cannot get past the limit.
async function checkPassword(req, password, action) {
    const now = Date.now();
    pruneSessions(now);
    const entry = attempts.get(req.sessionID) || { wrong: 0, lockedUntil: 0, pending: false, at: now };
    if (entry.pending || entry.lockedUntil > now) throw httpError(429, 'Too many attempts. Wait a minute.');
    if (typeof password !== 'string' || !password) throw httpError(400, 'Enter your password.', 'password');
    entry.wrong += 1;
    entry.pending = true;
    entry.at = now;
    attempts.set(req.sessionID, entry);
    let ok;
    try {
        ok = await passwordMatches(req.session.user.id, password);
    } catch (error) {
        entry.wrong -= 1; // a database error is not a wrong password
        throw error;
    } finally {
        entry.pending = false;
    }
    if (ok) {
        attempts.delete(req.sessionID);
        return;
    }
    logAudit('VISITOR_ARCHIVE_UNLOCK_FAILED', req.session.user.username, 'visitor_archive', action, req);
    if (entry.wrong >= MAX_WRONG_PASSWORDS) {
        entry.wrong = 0;
        entry.lockedUntil = Date.now() + LOCKOUT_MS;
        throw httpError(429, 'Too many attempts. Wait a minute.');
    }
    throw httpError(403, 'Wrong password.', 'password');
}

function unlockedUntil(req) {
    pruneSessions(Date.now());
    const until = unlocks.get(req.sessionID) || 0;
    return Date.now() < until ? new Date(until).toISOString() : null;
}

// Download, View and Decrypt need a password entered in the last 10 minutes
function requireUnlocked(req, res, next) {
    if (unlockedUntil(req)) return next();
    res.status(403).json({ success: false, error: 'Enter your password to open archive files.', locked: true });
}

function optionalBool(value, fallback, field) {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'boolean') throw httpError(400, 'Choose on or off.', field);
    return value;
}

// Only a save tests a folder and says why it is refused
function onlySavedFolder(body) {
    if (body.folder !== undefined) throw httpError(400, 'An archive goes into the folder that is saved in the settings. Save the folder there first.', 'folder');
}

// Request body -> archive criteria. Dates are 'YYYY-MM-DD': records submitted before the start of that Singapore day.
function parseCriteria(body, settings) {
    const b = body && typeof body === 'object' ? body : {};
    const types = Array.isArray(b.types) ? [...new Set(b.types)] : [];
    if (!types.length || types.some((t) => t !== 'feedback' && t !== 'lostFound')) throw httpError(400, 'Choose feedback, lost & found reports, or both.', 'types');
    const latest = schedule.sgtDayStart(schedule.toSgtDay(new Date(Date.now() + 24 * 60 * 60 * 1000)));
    const day = (value, field) => {
        const at = schedule.sgtDayStart(value);
        if (!at) throw httpError(400, 'Pick a valid date.', field);
        if (at > latest) throw httpError(400, 'Pick a date no later than tomorrow.', field);
        return at;
    };
    const criteria = {
        types,
        feedbackBefore: types.includes('feedback') ? day(b.feedbackBefore, 'feedbackBefore') : null,
        lostFoundBefore: types.includes('lostFound') ? day(b.lostFoundBefore, 'lostFoundBefore') : null,
        onlyResolved: optionalBool(b.onlyResolved, settings.lostFound.onlyResolved, 'onlyResolved'),
        includePhotos: optionalBool(b.includePhotos, settings.includePhotos, 'includePhotos')
    };
    if (b.only !== undefined && b.only !== null) {
        if (typeof b.only !== 'object' || Array.isArray(b.only)) throw httpError(400, 'only must hold feedbackIds and lostFoundIds lists.', 'only');
        const ids = (list, field) => {
            if (list === undefined) return undefined;
            if (!Array.isArray(list) || list.length > 10000 || !list.every((id) => Number.isInteger(id) && id > 0)) throw httpError(400, 'Record ids must be a list of whole numbers.', field);
            return [...new Set(list)];
        };
        criteria.only = { feedbackIds: ids(b.only.feedbackIds, 'only.feedbackIds'), lostFoundIds: ids(b.only.lostFoundIds, 'only.lostFoundIds') };
    }
    return criteria;
}

async function loadRun(req) {
    if (!/^\d+$/.test(req.params.id)) throw httpError(404, 'Archive not found.');
    const row = await runner.getRunRow(Number(req.params.id));
    if (!row) throw httpError(404, 'Archive not found.');
    return row;
}

async function presentFile(row) {
    const file = runner.archivePath(row);
    if (row.file_state === 'deleted') throw httpError(404, 'The archive file was deleted.');
    if (row.file_state === 'expired') throw httpError(404, 'The archive file was deleted when its keep period ended.');
    if (row.file_state === leftFiles.LEFT && await leftFiles.look(row) === 'whole') return file; // <Jun Kai/>
    if (row.file_state !== 'present' || !file) throw httpError(404, 'This run has no archive file.');
    const [there] = await folderTest.filesThere([file]);
    if (there === null) throw known(row.folder) || httpError(503, `The server could not look into the folder ${row.folder}. An archive drive may not answer. Check the drives, then try again.`);
    if (!there) throw httpError(404, 'The archive file is missing.');
    return file;
}

async function sha256File(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of readStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

// The archive's records, parsed once and kept for 5 minutes (never the zip handle itself). The cache holds the
// promise, so the thumbnails of one page that arrive together share a single read.
async function archiveData(row) {
    const file = await presentFile(row);
    const key = `${row.id}:${row.file_sha256}`;
    if (viewCache && viewCache.key === key && Date.now() - viewCache.at < VIEW_CACHE_MS) return viewCache.data;
    const entry = { key, at: Date.now(), data: readCheckedArchive(row, file) };
    viewCache = entry;
    entry.data.catch(() => { if (viewCache === entry) viewCache = null; });
    setTimeout(() => { if (viewCache === entry) viewCache = null; }, VIEW_CACHE_MS).unref();
    return entry.data;
}

// A file replaced or damaged since it was written is never parsed or shown as this archive
async function readCheckedArchive(row, file) {
    if (row.file_sha256 && (await sha256File(file)) !== row.file_sha256) {
        throw httpError(409, 'The archive file has changed since it was written. Check the file from the history.');
    }
    return parseArchive(file);
}

async function parseArchive(file) {
    const raw = await writer.readArchiveData(file);
    const visitors = new Map(raw.visitors.map((v) => [v.id, v]));
    const feedbackRows = raw.feedback.map((f) => {
        const visitor = visitors.get(f.user_id) || {};
        return {
            id: f.id,
            visitorId: f.user_id,
            name: visitor.name || null,
            hasEmail: !!visitor.email_encrypted,
            pledge: f.comment,
            topics: writer.topicsOf(f.metadata),
            // an older archive file can hold the words of a wrong option next to an answer that is not a number
            answers: (f.answers || []).map((a) => ({ question: a.question_text, answer: /^\d+$/.test(a.answer_value ?? '') ? a.answer_text : a.answer_value ?? a.answer_text })),
            createdAt: f.created_at,
            photos: f.photos || { raw: null, processed: null },
            keptVisitor: !!visitor.keptInDatabase,
            search: [visitor.name, f.comment].join(' ').toLowerCase()
        };
    });
    const lostFoundRows = raw.lostFound.map((r) => ({
        id: r.id,
        trackingCode: r.tracking_code,
        type: r.report_type,
        item: r.item_description,
        location: r.location_text,
        details: r.details,
        status: r.status,
        createdAt: r.created_at,
        hasContact: !!r.contact_info_encrypted,
        photo: r.photo || null,
        search: [r.item_description, r.location_text, r.tracking_code].join(' ').toLowerCase()
    }));
    return {
        manifest: raw.manifest,
        visitors,
        feedback: new Map(raw.feedback.map((f) => [f.id, f])),
        lostFound: new Map(raw.lostFound.map((r) => [r.id, r])),
        feedbackRows,
        lostFoundRows
    };
}

router.get('/overview', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        res.json({ success: true, ...(await runner.overview()), unlockedUntil: unlockedUntil(req) });
    } catch (error) { fail(res, error, 'overview'); }
});

// validate() builds the saved object from known keys only, so `password` (and anything else) is never stored
router.put('/settings', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const body = req.body || {};
        const previous = settingsStore.read();
        const result = settingsStore.validate(body, previous);
        if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
        const older = (now) => !settingsStore.note().problem && changedMeanwhile(res, body, now); // a damaged file is written new
        if (older(previous)) return;
        const settings = result.settings;
        // a shorter "Keep archive files" deletes older zips for good, so it needs the admin's password
        const now = new Date();
        const alreadyDue = new Set((await runner.filesToExpire(previous.keepFiles, now)).map((row) => row.id));
        const due = await runner.filesToExpire(settings.keepFiles, now);
        const expiring = due.some((row) => !alreadyDue.has(row.id)) ? due : []; // all that go with this save, also the ones that were due before
        if (expiring.length) {
            if (typeof body.password !== 'string' || !body.password) {
                const count = expiring.length;
                const bytes = expiring.reduce((sum, row) => sum + (Number(row.file_size) || 0), 0);
                return res.status(409).json({
                    success: false,
                    error: `Saving this deletes ${count} archive file${count === 1 ? '' : 's'} (${runner.formatSize(bytes)}). Enter your password to confirm.`,
                    field: 'password',
                    expiring: { count, bytes }
                });
            }
            await checkPassword(req, body.password, 'settings');
        }
        const { warnings } = settingsReview.review(previous, settings, { now, state: runner.readAutomationState() }); // <Jun Kai/>
        const before = settingsStore.read(), known = !settingsStore.note().problem, moved = settings.folder !== before.folder;
        if (older(before)) return; // saved by somebody else while the password was checked
        const still = `Nothing was saved${known ? `, so the archive folder is still ${before.folder || `the default folder (${files.DEFAULT_FOLDER})`}` : ''}.`;
        // the text of a name is asked before anything is written. A folder with such a name from before the rule stops no other setting
        const name = moved ? files.nameProblem(settings.folder) : null;
        if (name) throw httpError(400, `${name} ${still}`, 'folder');
        // after the password, because the test makes a new folder. The same folder as before may fail: automatic archiving can be
        // switched off while a drive is away
        let tested = {}, yes = false;
        const { saved, why } = await settingsStore.writeTested(settings, before, async (folder) => {
            tested = await folderTest.tryFolder(folder);
            yes = !tested.problem || (!tested.place && !moved);
            return yes;
        });
        const reason = why || tested.problem ? `${why || tested.problem} ` : '';
        if (saved === 'theirs') return res.status(409).json({ success: false, changed: [], error: `${reason}Somebody else changed the archive settings while the folder was tested. Those are kept, and nothing of yours was saved. Load the page again (F5) to see them.` });
        if (saved === 'nothing') throw yes ? httpError(500, `${reason}${still}`) : httpError(400, `${reason}${still}`, 'folder');
        if (saved === 'all' || moved) logAudit('VISITOR_ARCHIVE_SETTINGS', req.session.user.username, 'visitor_archive', 'settings', req);
        folderTest.note(tested, moved && !yes);
        if (saved !== 'all') {
            const [title, error] = saved === 'unknown' ? ['It is not known what is saved', 'The archive settings file cannot be opened just now, so it could not be checked what is saved. Load the page again (F5) in a minute and look at the settings.']
                : ['Only the new folder was saved', yes ? 'The folder works, but your other changes could not be saved. Only the new folder is saved now.' : 'The folder was refused, but the old settings file could not be put back. So the new folder is saved now, and your other changes are not.'];
            return res.status(500).json({ success: false, title, error: error + (known || saved === 'unknown' ? '' : ' All others are the built in ones now.'), settings: settingsStore.read(), folder: await folderTest.savedReport() });
        }
        const report = await folderTest.savedReport(), folder = { ...report, testedNow: !tested.problem, made: Boolean(tested.made), notTested: report.problem ? null : tested.problem };
        if (!expiring.length) return res.json({ success: true, settings, warnings, folder });
        const expired = await runner.expireFiles(settings.keepFiles, now, req.session.user.username, req);
        // the timer deletes the others later, unless somebody saved another keep time meanwhile
        if (expiring.length > expired.count && isDeepStrictEqual(settingsStore.read().keepFiles, settings.keepFiles)) expired.left = expiring.length - expired.count; // <Jun Kai/>
        viewCache = null;
        res.json({ success: true, settings, expired, warnings, folder });
    } catch (error) { fail(res, error, 'settings save'); }
});

// <Jun Kai start>
// What a save of this body would warn about (a short keep period with delete on, an automatic run in opening hours).
// Saves nothing; the page asks the admin to confirm before the PUT when there is a warning.
router.post('/settings/review', auth.requireAuth, auth.requireAdmin, (req, res) => {
    try {
        const previous = settingsStore.read();
        const result = settingsStore.validate(req.body || {}, previous);
        if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
        res.json({ success: true, ...settingsReview.review(previous, result.settings, { state: runner.readAutomationState() }) });
    } catch (error) { fail(res, error, 'settings check'); }
});
// <Jun Kai end>

router.post('/folder-check', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const { folder, saved } = req.body || {};
        if (saved !== true) return res.json({ success: true, folder: await folderTest.lookTyped(folder) });
        const { settings, problem } = settingsStore.forRun('the folder was not tested');
        if (problem) throw httpError(503, problem);
        const tested = await folderTest.tryFolder(settings.folder);
        folderTest.note(tested);
        const report = await folderTest.savedReport();
        res.json({ success: true, folder: { ...report, problem: report.problem || tested.problem } });
    } catch (error) { fail(res, error, 'folder check'); }
});

router.post('/preview', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const settings = settingsStore.read();
        const criteria = parseCriteria(req.body, settings);
        onlySavedFolder(req.body);
        const result = await runner.preview(criteria);
        const folder = await folderTest.look(settings.folder);
        res.json({ success: true, ...result, freeBytes: folder.freeBytes });
    } catch (error) { fail(res, error, 'preview'); }
});

router.post('/runs', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const body = req.body || {};
        const { settings, problem } = settingsStore.forRun();
        if (problem) throw httpError(503, problem);
        const criteria = parseCriteria(body, settings);
        const deleteAfter = optionalBool(body.deleteAfter, settings.deleteAfterArchive, 'deleteAfter');
        onlySavedFolder(body);
        const { photosGone } = body;
        if ((photosGone ?? null) !== null && !(Number.isInteger(photosGone) && photosGone > 0)) throw httpError(400, 'photosGone must be the number of photos that was confirmed.', 'photos');
        await checkPassword(req, body.password, 'run');
        // a run waits for its folder as long as it takes, so none is started on a drive that hangs
        const folder = await folderTest.look(settings.folder, true);
        if (folder.problem) throw httpError(400, folder.problem, 'folder');
        const runId = await runner.startRun({ trigger: 'manual', startedBy: req.session.user.username, criteria, deleteAfter, photosGone, req, onFinish: () => automaticState.endFailure() });
        res.status(202).json({ success: true, runId });
    } catch (error) { fail(res, error, 'run'); }
});

router.get('/runs', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const n = Number(req.query.limit);
        const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : 50;
        res.json({ success: true, runs: await runner.listRuns(limit) });
    } catch (error) { fail(res, error, 'history'); }
});

router.get('/runs/:id', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const row = await loadRun(req);
        res.json({ success: true, run: await runner.describeRun(row), progress: runner.progressFor(row.id) });
    } catch (error) { fail(res, error, 'run lookup'); }
});

router.post('/runs/:id/verify', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const row = await loadRun(req);
        let result;
        try {
            const file = await presentFile(row);
            const check = await writer.verifyArchive(file);
            const problems = [...check.problems];
            if (row.file_sha256 && (await sha256File(file)) !== row.file_sha256) problems.unshift('The file has changed since it was written (its SHA-256 checksum is different).');
            result = { ok: problems.length === 0, checkedEntries: check.checkedEntries, problems };
        } catch (error) {
            if (error.status !== 404) throw error;
            result = { ok: false, checkedEntries: 0, problems: [error.message] };
        }
        res.json({ success: true, ...result, run: await runner.describeRun(row) });
    } catch (error) { fail(res, error, 'check'); }
});

router.post('/unlock', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        await checkPassword(req, req.body ? req.body.password : undefined, 'unlock');
        unlocks.set(req.sessionID, Date.now() + UNLOCK_MS);
        logAudit('VISITOR_ARCHIVE_UNLOCK', req.session.user.username, 'visitor_archive', 'unlock', req);
        res.json({ success: true, unlockedUntil: unlockedUntil(req) });
    } catch (error) { fail(res, error, 'unlock'); }
});

router.get('/runs/:id/download', auth.requireAuth, auth.requireAdmin, requireUnlocked, requestLimit.heavyWork, async (req, res) => {
    try {
        const row = await loadRun(req);
        const file = await presentFile(row);
        logAudit('VISITOR_ARCHIVE_DOWNLOAD', req.session.user.username, 'visitor_archive', row.id, req);
        watchDownload(req, res, 'VISITOR_ARCHIVE_DOWNLOAD', req.session.user.username, 'visitor_archive', row.id); // <Jun Kai/>
        // not res.download: each piece of the file takes its turn at the drive (silentDrive.js)
        const { size } = await disk.stat(file), source = readStream(file);
        await once(source, 'open'); // an error until here still gets its sentence
        res.attachment(row.file_name).set({ 'Content-Type': 'application/zip', 'Content-Length': String(size), 'Cache-Control': 'no-store' });
        await pipeline(source, res).catch(() => {}); // the browser says that it broke off
    } catch (error) { fail(res, error, 'download'); }
});

router.get('/runs/:id/records', auth.requireAuth, auth.requireAdmin, requireUnlocked, async (req, res) => {
    try {
        const row = await loadRun(req);
        const type = req.query.type === undefined ? 'feedback' : req.query.type;
        if (type !== 'feedback' && type !== 'lostFound') throw httpError(400, 'type must be feedback or lostFound.', 'type');
        const pageNumber = Number(req.query.page);
        const sizeNumber = Number(req.query.size);
        const page = Number.isInteger(pageNumber) && pageNumber > 0 ? pageNumber : 1;
        const size = Number.isInteger(sizeNumber) && sizeNumber > 0 ? Math.min(sizeNumber, 100) : 25;
        const q = String(req.query.q || '').trim().toLowerCase();
        const data = await archiveData(row);
        const all = type === 'feedback' ? data.feedbackRows : data.lostFoundRows;
        const matching = q ? all.filter((r) => r.search.includes(q)) : all;
        const rows = matching.slice((page - 1) * size, page * size).map(({ search, ...rest }) => rest);
        res.json({ success: true, type, total: matching.length, page, size, rows, keyMatches: row.key_fingerprint ? row.key_fingerprint === auth.keyFingerprint() : null });
    } catch (error) { fail(res, error, 'records'); }
});

router.get('/runs/:id/photo', auth.requireAuth, auth.requireAdmin, requireUnlocked, async (req, res) => {
    let handle = null;
    try {
        const row = await loadRun(req);
        const name = String(req.query.entry || '');
        const data = await archiveData(row);
        const listed = data.manifest && data.manifest.entries ? data.manifest.entries : {};
        if (!name.startsWith('photos/') || !Object.prototype.hasOwnProperty.call(listed, name)) throw httpError(404, 'This photo is not in the archive.');
        handle = await writer.openArchive(await presentFile(row));
        const entry = (await zip.listEntries(handle)).get(name);
        if (!entry) throw httpError(404, 'This photo is not in the archive.');
        res.set({
            'Content-Type': PHOTO_TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream',
            'Content-Length': String(entry.uncompressedSize),
            'Cache-Control': 'no-store', // never kept by the browser after the unlock ends or the admin logs out
            'X-Content-Type-Options': 'nosniff'
        });
        await zip.pipeEntry(handle, entry, res);
    } catch (error) {
        if (!res.headersSent) fail(res, error, 'photo');
        else res.destroy();
    } finally {
        if (handle) handle.close();
    }
});

router.post('/runs/:id/decrypt', auth.requireAuth, auth.requireAdmin, requireUnlocked, async (req, res) => {
    try {
        const row = await loadRun(req);
        const body = req.body || {};
        if (body.type !== 'feedback' && body.type !== 'lostFound') throw httpError(400, 'type must be feedback or lostFound.', 'type');
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
        if (!ids.length || ids.length > 100 || !ids.every((id) => Number.isInteger(id) && id > 0)) throw httpError(400, 'Send 1 to 100 record ids.', 'ids');
        await presentFile(row);
        if (row.key_fingerprint !== auth.keyFingerprint()) return res.status(409).json({ success: false, error: 'This archive was encrypted with a different key.', keyMismatch: true });
        const data = await archiveData(row);
        const values = {};
        for (const id of ids) {
            if (body.type === 'feedback') {
                const feedback = data.feedback.get(id);
                const visitor = feedback ? data.visitors.get(feedback.user_id) : null;
                if (feedback) values[id] = { email: visitor && visitor.email_encrypted ? auth.tryDecryptEmail(visitor.email_encrypted) : null };
            } else {
                const report = data.lostFound.get(id);
                if (report) values[id] = { contact: report.contact_info_encrypted ? auth.tryDecryptEmail(report.contact_info_encrypted) : null };
            }
        }
        logAudit('VISITOR_ARCHIVE_DECRYPT', req.session.user.username, 'visitor_archive', row.id, req);
        res.json({ success: true, values });
    } catch (error) { fail(res, error, 'decrypt'); }
});

// <Jun Kai start>
// What an archive that was cut off left in its folder. A zip that was finished after all is the business of the two routes
// below, like every archive file: it can be the only copy
router.get('/runs/:id/copies', auth.requireAuth, auth.requireAdmin, async (req, res, next) => {
    try {
        const row = await loadRun(req);
        const left = row.file_state === leftFiles.LEFT ? await leftFiles.look(row) || 'missing' : 'whole';
        return left === 'whole' ? next() : res.json({ success: true, left });
    } catch (error) { return fail(res, error, 'copies'); }
});

router.delete('/runs/:id/file', auth.requireAuth, auth.requireAdmin, async (req, res, next) => {
    try {
        const row = await loadRun(req), { password, gone } = req.body || {}; // gone: staff know that the file is gone, so nothing is deleted
        if (row.file_state !== leftFiles.LEFT || runner.ACTIVE_STATUSES.includes(row.status)) return next();
        res.locals.whole = gone !== true && await leftFiles.look(row) === 'whole';
        if (res.locals.whole) return next();
        await checkPassword(req, password, 'delete-file');
        await leftFiles.remove(row, gone === true, () => logAudit(gone === true ? 'VISITOR_ARCHIVE_FILE_GONE' : 'VISITOR_ARCHIVE_DELETE_FILE', req.session.user.username, 'visitor_archive', row.id, req));
        return res.json({ success: true, run: await runner.describeRun(await runner.getRunRow(row.id)) });
    } catch (error) { return fail(res, error, 'file delete'); }
});
// <Jun Kai end>

// How many records of the file are still in the database, by number and time (emptied tables give the same numbers again). A visitor counts alone only without a sign off here
async function recordsIn(row) {
    const { feedback, lostFound, visitors } = await writer.readArchiveData(await presentFile(row));
    if (feedback.length !== row.feedback_count || lostFound.length !== row.lost_found_count || visitors.length !== row.visitor_count) throw new Error('records are missing in the file');
    const signedOff = new Set(feedback.map((f) => f.user_id));
    return { feedback, lost_found_reports: lostFound, users: visitors.filter((v) => !signedOff.has(v.id)) };
}
async function copiesOf(inFile) {
    let there = 0;
    for (const [table, records] of Object.entries(inFile)) {
        for (let i = 0; i < records.length; i += 500) {
            const times = new Map(records.slice(i, i + 500).map((r) => [r.id, new Date(r.created_at).getTime()]));
            const rows = await query(`SELECT id, created_at FROM ${table} WHERE id IN (?)`, [[...times.keys()]]);
            there += rows.filter((row) => times.get(row.id) === new Date(row.created_at).getTime()).length;
        }
    }
    return { there, total: Object.values(inFile).flat().length };
}

router.get('/runs/:id/copies', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        res.json({ success: true, ...await copiesOf(await recordsIn(await loadRun(req))) });
    } catch (error) { fail(res, error, 'copies'); }
});

// Another admin can delete the records of the file while the delete window is open. So they are counted again right before the
// file goes, in turn with every deletion of records (oneDeletion.js).
// inFile: its records, null when they cannot be read. shown: how many records the window said are still in the database, 0
// when it warned that this may be the only copy
async function stillAsShown(row, inFile, shown) {
    if ((await runner.getRunRow(row.id)).file_state !== row.file_state) throw httpError(409, 'This archive file was deleted a moment ago by somebody else, or by its keep time.', 'file');
    if (shown === 0) return;
    const now = inFile && await copiesOf(inFile).catch(() => null);
    if (!now) throw httpError(409, 'It could not be checked whether the records in this file are still in the database. Nothing was deleted. Close this window and open it again.');
    if (Number.isInteger(shown) && shown > 0 ? now.there >= shown : now.there === now.total) return;
    throw httpError(409, `Records of this file are not in the database any more, so this file may be the only copy left. Nothing was deleted.${shown === undefined ? ' Close this window and open it again. If you see this again, load the page again.' : ''}`);
}

router.delete('/runs/:id/file', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const row = await loadRun(req);
        if (['deleted', 'expired'].includes(row.file_state)) throw httpError(409, 'This archive file was deleted already, by somebody else or by its keep time.', 'file'); // <Jun Kai/>
        if (runner.ACTIVE_STATUSES.includes(row.status)) throw httpError(409, 'Wait until this archive has finished.');
        if (row.file_state !== 'present' && !res.locals.whole) throw httpError(404, 'This archive has no file to delete.'); // <Jun Kai/> whole
        await checkPassword(req, req.body ? req.body.password : undefined, 'delete-file');
        const silent = known(row.folder);
        if (silent) throw silent;
        // the file is read before the turn, because a drive that hangs would hold up every other deletion
        const shown = req.body.there, inFile = shown === 0 ? null : await recordsIn(row).catch(() => null);
        await oneDeletion.ofFile(row.id, async (still) => {
            await stillAsShown(row, inFile, shown);
            await still();
            // once more right before the file goes: reading whose it is can take 20 seconds
            await runner.removeArchiveFile(row, 'deleted', undefined, () => still().then(() => true)); // 409 when the drive of the folder is not plugged in
        }, () => files.pathExists(runner.archivePath(row)).catch(() => false));
        if (viewCache && viewCache.key.startsWith(`${row.id}:`)) viewCache = null;
        logAudit('VISITOR_ARCHIVE_DELETE_FILE', req.session.user.username, 'visitor_archive', row.id, req);
        res.json({ success: true, run: await runner.describeRun(await runner.getRunRow(row.id)) });
    } catch (error) {
        if (error.fileGone) logAudit('VISITOR_ARCHIVE_DELETE_FILE', req.session.user.username, 'visitor_archive', Number(req.params.id), req); // <Jun Kai/>
        fail(res, error, 'file delete');
    }
});

// The question before a delete on Feedback and Archived Feedback asks whether an archive file can still hold these visitors.
// An IT admin may delete a sign off too, so this route is not only for system administrators
router.post('/copies', auth.requireAuth, async (req, res) => {
    const { role } = req.session.user, { ids, before } = req.body || {};
    if (!['IT_admin', 'system_admin'].includes(role)) return res.status(403).json({ success: false, error: 'Admin access required' });
    const some = Array.isArray(ids) && ids.length > 0 && ids.length <= 5000 && ids.every((id) => Number.isInteger(id) && id > 0);
    if (!some && !(typeof before === 'string' && /^\d{4}-\d\d-\d\d$/.test(before))) return res.status(400).json({ success: false, error: 'Say which sign offs.' });
    try {
        const found = await keptCopies.find(query, some ? { ids } : { before });
        res.json({ success: true, text: keptCopies.sentence(found, { many: !some || ids.length > 1, withFolders: role === 'system_admin' }) });
    } catch (error) { fail(res, error, 'copies'); }
});

// Photos that belong to no sign off: how many there are, and the button that deletes them

router.get('/unused-photos', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        // while an archive deletes its records, their photos have no record for a moment
        const found = runner.isBusy() ? null : await unusedPhotos.count(query);
        res.json({ success: true, ...(found && !runner.isBusy() ? found : { state: 'busy' }) });
    } catch (error) { fail(res, error, 'photo count'); }
});

router.delete('/unused-photos', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    try {
        const shown = req.body ? req.body.count : undefined;
        if (!Number.isInteger(shown) || shown < 1) throw httpError(400, 'The number of photos is missing. Refresh the page and try again.');
        await checkPassword(req, req.body.password, 'unused-photos');
        if (runner.isBusy()) throw httpError(409, 'Wait until the archive has finished.');
        // this line is there for a server that stops in the middle and never gets to the one with the result
        const begin = (count) => logAudit('VISITOR_ARCHIVE_DELETE_PHOTOS_STARTED', req.session.user.username, 'visitor_archive', `${count} ${count === 1 ? 'photo' : 'photos'}`, req);
        const result = await unusedPhotos.remove(query, shown, begin, queryOpenToo);
        logAudit('VISITOR_ARCHIVE_DELETE_PHOTOS', req.session.user.username, 'visitor_archive', `${result.deleted} deleted, ${result.total - result.deleted} not deleted`, req);
        res.json({ success: true, ...result });
    } catch (error) { fail(res, error, 'photo delete'); }
});

module.exports = router;
// <Jun Kai end>
