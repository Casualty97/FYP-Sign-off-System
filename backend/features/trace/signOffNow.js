// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Where the leaf of a sign off is now and what became of its thank you email: the two lines at the end of the journey sheet
// (Maintenance and Diagnostics), answered with GET /api/admin/twin/signoff. The rules are pure functions of facts and hold
// their own sentences. now() at the end reads the facts. Each of them is read on its own: one that cannot be read is null,
// and only the sentence that needs it says so. Nothing here names a visitor, and only that a word of the word list was
// found leaves the server, never which one.
const { isFeedbackFlagged } = require('../analysis/flagged');
const { yearRange } = require('../archive/archivedLeaves');
const { createOneRead } = require('../maintenance/oneRead');
const { ASK_MS } = require('../maintenance/wallPresence');
const { saveState } = require('./saveState');

const SLACK_MS = 2000;               // created_at has whole seconds, and a list of leaves is noted a moment after it was read
const SOON_MS = 2 * 60 * 1000;       // a wall asks for its leaves at least this often
const EMAIL_SOON_MS = 30 * 1000;
const AGAIN_MS = 60 * 1000;          // email_sent_at is written right after the first email, so a later time is another one
const LATE_WALL_MS = 60 * 60 * 1000; // a wall that was off loads the leaf when it is on again: then only the time is told
const PART_MS = 3000;                // the wait for all parts together. The page gives up after 12 s, the journey may take 8
const SPARE = 100;                   // so many of the newest sign offs may have no leaf before the count gives up

const DAY_MS = 86400000;
const inSingapore = (options) => new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', ...options });
const DAY = inSingapore({ day: 'numeric', month: 'short' }), CLOCK = inSingapore({ hour: 'numeric', minute: '2-digit', hour12: true }), YEAR = inSingapore({ year: 'numeric' });
const day = (ms) => DAY.format(ms), clock = (ms) => CLOCK.format(ms), year = (ms) => Number(YEAR.format(ms));
// the time alone for today, with its date for another day
const time = (ms, now) => (day(ms) === day(now) ? clock(ms) : `${day(ms)}, ${clock(ms)}`);
const at = (ms, now) => (day(ms) === day(now) ? 'at ' : 'on ') + time(ms, now);
const dur = (ms) => (ms < 1000 ? `${ms} ms` : ms < 9950 ? `${(ms / 1000).toFixed(1)} s` : ms < 59500 ? `${Math.round(ms / 1000)} s`
    : `${Math.floor(Math.round(ms / 1000) / 60)} min ${Math.round(ms / 1000) % 60} s`);

// A record that is younger than the end of the save is another feedback with the same number (numbers start over when the
// table is emptied). It can be older than the arrival, when the visitor sent a sign off again that was saved the first time
const sameSignOff = (trace, record) => !trace.committed_at || record.created_at <= +trace.committed_at + SLACK_MS;

// Is the record still there. Each part is null when it could not be read. row, kept: the record and the leaf that the archive
// kept, undefined when there is none. deletions, bulk: when an admin deleted this number, or several archived records at once,
// which is only written down as how many. runs: { finishedAt, before } of the archive runs that deleted records
function recordNow(trace, { row, kept, deletions, bulk, runs }) {
    if (!trace.feedback_id) return { state: 'no-number' };
    if (row === null) return { state: 'unread' };
    if (row && sameSignOff(trace, row)) return { state: Number(row.is_active) === 1 ? 'here' : 'off', createdAt: +row.created_at };
    const arrived = +trace.received_at, saved = trace.committed_at ? +trace.committed_at : arrived;
    // a kept leaf can be left from an older feedback with this number. A second try comes within the day
    if (kept && sameSignOff(trace, kept) && +kept.created_at > arrived - DAY_MS) return { state: 'archived', leafKept: true, at: +kept.archived_at, createdAt: +kept.created_at };
    const first = (times) => Math.min(...times.filter((ms) => ms >= saved - SLACK_MS));
    if (deletions && first(deletions) < Infinity) return { state: 'deleted', at: first(deletions) };
    if (!deletions || !bulk || !runs || kept === null) return { state: 'gone', why: 'unread' };
    if (first(bulk) < Infinity) return { state: 'gone', why: 'bulk', at: first(bulk) };
    // such a run takes every sign off from before its date. That it took this one is not written down
    const run = runs.find((r) => r.finishedAt >= saved - SLACK_MS && r.before > saved + SLACK_MS);
    return run ? { state: 'archived', leafKept: false, at: run.finishedAt } : { state: 'gone', why: '' };
}

// Does the tree draw a sign off with this pledge and these answers. It leaves out the ones with a word of the word list, and it
// reads the answers as one text that MySQL cuts (group_concat_max_len). null: a word stands in answers that were cut, so
// nobody can say whether the tree read it
function drawn(pledge, texts) {
    const read = texts ? texts.answer_values : null, all = texts ? texts.all_answers.join(' ') : null;
    const word = (answers) => isFeedbackFlagged([pledge, answers]);
    if (!texts || read.length === all.length) return !word(read);
    if (word(null)) return false;
    return word(read) || word(all) ? null : true;
}

// The tree shows the newest leaves only ("Maximum Visible Leaves"). leaves: newest first. The oldest one that is still shown, or
// null while there is room for all
const oldestShown = (leaves, max) => (leaves.length >= max ? leaves[max - 1] : null);
const madeRoom = (leaf, edge) => !!edge && (leaf.createdAt < edge.createdAt || (leaf.createdAt === edge.createdAt && leaf.id < edge.id));
// sure: false for a leaf that the tree may leave out ('unsure' when it depends on such a one)
function placeOf(leaf, leaves, max) {
    if (madeRoom(leaf, oldestShown(leaves.filter((l) => l.sure), max))) return 'made-room';
    return madeRoom(leaf, oldestShown(leaves, max)) ? 'unsure' : 'shown';
}

// ok: true on the tree now, false something keeps it away, null an ordinary end or not known
// f: { now, saved (saveState.js), outcome, from, savedAt, record (recordNow), drawn (true, false, 'cut'), place (placeOf), year,
//      treeYear, max, bare, hidden (the 3D tree is shown without leaves), loaded: { kind, at } (the first recorded load of this leaf by a wall), wall (wallPresence.state()) }.
// drawn, place, max and bare are null when they could not be read
function leafNow(f) {
    const say = (key, ok, text, more) => ({ key, ok, text, ...more });
    if (f.saved === 'not-saved') return say('not-saved', null, f.outcome === 'daily_limit' ? 'This try made no leaf. The leaf belongs to the sign off that was saved before.' : 'There is no leaf, because this sign off was not saved.');
    if (f.saved !== 'saved') return say('not-known', null, 'Not known, because it is not known whether this sign off was saved.');
    const r = f.record, w = f.wall, own = f.loaded;
    // a wall can have the leaf before the server hears that the save went through, so the time after the save can be 0 or less
    const ms = own ? own.at - f.savedAt : 0, took = ms > 0 && ms <= LATE_WALL_MS ? { took: { kind: own.kind, ms } } : {};
    const loaded = own && `The ${own.kind.toUpperCase()} wall loaded it ${at(own.at, f.now)}${took.took ? `, ${dur(ms)} after the save` : ''}`;

    if (r.state === 'no-number') return say('no-number', null, 'Not known, because the number of its feedback was not recorded.');
    const unread = () => say('unread', null, `${own ? `${loaded}. ` : ''}Whether it is on the tree now could not be read.`, took);
    if (r.state === 'unread') return unread();
    if (r.state === 'deleted') return say('deleted', null, `Gone. An admin deleted this sign off ${at(r.at, f.now)}.`);
    if (r.state === 'archived' && !r.leafKept) return say('archived', null, `Gone. The archive run of ${day(r.at)} took the sign offs of that time out of the database, and no leaf was kept for this one.`);
    if (r.state === 'gone') return say('gone', null, `Its record is not in the database any more. ${r.why === 'bulk' ? `Archived feedback was deleted on ${day(r.at)}, and this one may be among it.` : r.why ? 'Why could not be read just now.' : 'Why is not recorded.'}`);
    if (r.state === 'off') return say('off', false, 'Not on the tree, because its record is switched off in the database.');
    if (f.drawn === false) return say('flagged', false, 'Not on the tree. Its text has a word from the word list of the kiosk, and the tree leaves such sign offs out.');
    if (f.drawn === 'cut' && !own) return say('text-cut', null, 'Not known. Its answers hold a word from the word list of the kiosk. They are so long that the tree may not read as far as that word.');
    if (f.drawn === null && !own) return unread();
    if (f.year !== f.treeYear) return say('last-year', null, `Not on the wall, which shows the leaves of ${f.treeYear}. It is on the tree of ${f.year}, which the Year Review of the wall can show.`);
    if (f.bare) return say('bare', false, 'Not on the tree, because the growth stage of the tree is 0. That is a bare trunk without leaves.');
    if (f.hidden) return say('hidden', false, 'Not on the wall, because "Show a leaf for each feedback on the 3D tree" is switched off in the tree settings.');
    if (w.state === 'no-tree') return say('no-tree', false, 'Not on the wall, because the saved layout of the wall has no tree.');

    const kept = r.state === 'archived' ? ` Its record was archived on ${day(r.at)}, and its leaf was kept.` : '';
    const gone = f.place === 'made-room', top = `the newest ${f.max === 1 ? 'leaf' : `${f.max} leaves`}`, newest = `The tree shows ${top}, and newer ones came after this one`;
    const still = f.place === 'unsure' ? 'Whether it is still on the tree is not known.' : !f.place || f.bare === null || f.drawn === null ? 'Whether it is still on the tree could not be read.' : '';
    const lastAt = w.lastAt ? Date.parse(w.lastAt) : null, silent = w.state !== 'unused' && lastAt === null;
    // its own time comes first. A list that a wall loaded later has the leaf too, one from around the save perhaps not
    if (!own && !(lastAt > f.savedAt + SLACK_MS)) {
        const ready = still || 'It is ready.';
        if (silent && gone) return say('made-room', null, `Not on the tree any more. ${newest}. Whether a wall showed it is not known.${kept}`);
        if (silent) return say('wall-unread', null, `${ready} When a wall last loaded its leaves ${w.state === 'off' ? 'is not recorded, because the recording is switched off' : w.state === 'unread' ? 'could not be read' : 'is not known yet'}.${kept}`);
        if (w.state === 'running' && !gone && f.now - lastAt <= ASK_MS && f.now - f.savedAt < SOON_MS) return say('wall-soon', null, `${ready} The wall asks for new leaves at least every 2 minutes.${kept}`);
        const never = lastAt === null || w.state === 'unused' ? 'No wall page has loaded its leaves in the last 7 days.'
            : `The wall last loaded its leaves ${at(lastAt, f.now)}, ${lastAt < f.from ? 'before this sign off' : 'at about the time of the save'}.`;
        if (gone) return say('wall-missed', false, `Not on the tree, and no wall load of it is recorded. ${never} ${newest}, so it will not come up later either.${kept}`);
        return say('wall-behind', false, `${still ? `No wall load of it is recorded. ${never} ${still}` : `It is ready for the wall, but no wall load of it is recorded. ${never}`}${w.state === 'closed' ? ' The kiosk is closed now.' : ''}${kept}`);
    }
    const had = own ? loaded : 'A wall loaded its leaves after the save, and this one was among them';
    const asked = Math.max(lastAt, own ? own.at : 0), late = lastAt !== null && f.now - asked > ASK_MS;
    // a wall that stopped shows its old picture or none, and no newer leaf reaches it. So this comes before "newer ones came"
    if (w.state === 'unused') return say('wall-away', false, `${had}. No wall page has loaded its leaves in the last 7 days.${kept}`, took);
    if (w.state === 'silent' || w.state === 'not-seen') return say('wall-away', false, `${had}. The wall has not loaded its leaves since ${time(asked, f.now)}, so its page may be closed or frozen.${kept}`, took);
    if (late && w.state !== 'closed') return say('wall-late', false, `${had}. The wall asks for its leaves at least every 2 minutes, but the last time was ${at(asked, f.now)}.${kept}`, took);
    if (gone) return say('made-room', null, `Not on the tree any more. ${newest}. ${had}.${kept}`, took);
    if (w.state === 'closed') return say('was-on', null, `${had}. The kiosk is closed now, so the wall may be off.${kept}`, took);
    if (w.state !== 'running') return say('wall-unsure', null, `${had}. Whether a wall page runs now is not known.${kept}`, took);
    if (still) return say('place-unread', null, `${had}. ${still}${kept}`, took);
    return say('on-tree', true, `On the tree. ${had}. It is ${f.max === 1 ? '' : 'among '}${top}, and the wall last asked for them ${at(asked, f.now)}.${kept}`, took);
}

// f: { now, saved, outcome, savedAt, record, email: { state, ms, sentAt }, systemAdmin }. "sent" means that the mail server took
// it, not that it arrived. sentAt is written for every email of this sign off that the mail server took, the newest one stays
function emailNow(f) {
    const say = (key, ok, text) => ({ key, ok, text }), { state, ms, sentAt } = f.email, spent = ms > 0 ? ` after ${dur(ms)}` : '';
    if (f.saved === 'not-saved') return say('not-saved', null, f.outcome === 'daily_limit' ? 'This try sent no email. The email belongs to the sign off that was saved before.' : 'None was due, because this sign off was not saved.');
    const check = ` If it did not arrive, the visitor can look in the spam folder, ${f.systemAdmin ? 'and you can check the address on the Feedback page' : 'or a system admin can check the address on the Feedback page'}.`;
    if (sentAt !== null && (state !== 'sent' || sentAt - f.savedAt - ms > AGAIN_MS)) return say('later', true, `The mail server last took one ${at(sentAt, f.now)}.${check}`);
    if (state === 'sent') return say('sent', true, `The mail server took it${spent}.${check}`);
    if (state === 'none') return say('none', null, 'None was due. The visitor gave no email address, or the thank you email is switched off.');
    const known = ['here', 'off'].includes(f.record.state) || f.saved !== 'saved';
    const later = known ? '' : f.record.state === 'unread' ? ' Whether one was sent later could not be read.' : ' Whether one was sent later is not known.';
    if (state === 'failed') return say('failed', false, `It failed${spent}: nothing confirmed that it was sent.${later}`);
    // the email starts only after the answer that the feedback is saved (feedback/routes.js)
    if (!state && (f.outcome === 'error' || f.outcome === 'save_unknown')) return say('not-started', null, `None was sent, because the visitor was not told that the feedback is saved.${later}`);
    if (f.now - f.savedAt < EMAIL_SOON_MS) return state === 'queued' ? say('on-its-way', null, 'On its way to the mail server.') : say('not-yet', null, 'Nothing is recorded about it yet.');
    if (state === 'queued') return say('queued', null, `One was due, but whether it was sent was not recorded.${later}`);
    return say('not-recorded', null, `Nothing is recorded about it, so it is not known whether one was sent.${later}`);
}

// ---- the reads ----

const RECORD_SQL = 'SELECT id, created_at, is_active, comment, email_sent_at FROM feedback WHERE id = ?';
// answer_values: joined as the tree joins them (tree/routes.js), so cut where the tree's text is cut. all_answers is never cut
const TEXTS_SQL = `SELECT feedback_id, GROUP_CONCAT(answer_value SEPARATOR ' ') AS answer_values, JSON_ARRAYAGG(answer_value) AS all_answers
    FROM feedback_answers WHERE answer_value IS NOT NULL AND TRIM(answer_value) != '' AND feedback_id IN (?) GROUP BY feedback_id`;
const NEWEST_SQL = `SELECT id, created_at, comment FROM feedback
    WHERE is_active = 1 AND created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?`;
const KEPT_LEAVES_SQL = `SELECT al.feedback_id AS id, al.created_at FROM archived_leaves al
    WHERE al.created_at >= ? AND al.created_at < ? AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.id = al.feedback_id)
    ORDER BY al.created_at DESC, al.feedback_id DESC LIMIT ?`;
const KEPT_SQL = 'SELECT created_at, archived_at FROM archived_leaves WHERE feedback_id = ?';
const DELETED_SQL = `SELECT action, created_at FROM audit_logs WHERE action IN ('DELETE_FEEDBACK', 'DELETE_ARCHIVE_SELECTED', 'DELETE_ARCHIVE_BY_DATE')
    AND created_at >= ? AND (action != 'DELETE_FEEDBACK' OR target_id = ?)`;
const RUNS_SQL = "SELECT finished_at, feedback_before FROM visitor_archives WHERE delete_records = 1 AND status = 'done' AND finished_at >= ?";

// the newest leaves of the year as the tree draws them, newest first, with the ones that the archive kept
async function newestLeaves(run, treeYear, max) {
    const range = yearRange(treeYear), limit = max + SPARE;
    const [rows, kept] = await Promise.all([run(NEWEST_SQL, [...range, limit]), run(KEPT_LEAVES_SQL, [...range, max])]);
    const texts = new Map(rows.length ? (await run(TEXTS_SQL, [rows.map((row) => row.id)])).map((t) => [t.feedback_id, t]) : []);
    const leaves = rows.map((row) => ({ id: row.id, createdAt: +row.created_at, is: drawn(row.comment, texts.get(row.id)) })).filter((leaf) => leaf.is !== false);
    if (rows.length === limit && leaves.length < max) throw new Error('Too many of the newest sign offs have no leaf');
    return [...leaves.map((leaf) => ({ ...leaf, sure: leaf.is === true })), ...kept.map((leaf) => ({ id: leaf.id, createdAt: +leaf.created_at, sure: true }))]
        .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

// What the wall is told about the tree (GET /api/parameters). In Auto the growth stage comes from the number of leaves, and
// withAutoTreeStage() falls back to the saved one without a word when they cannot be counted: so it is counted here. That
// count reads the whole tree over the connections that the saves use, so only one of it is out at a time
const oneRead = createOneRead({ waitMs: PART_MS });
const treeSettings = {
    read: () => {
        const { treeParameters: tree, tree3dParameters: tree3d } = require('../parameters/store').readParametersConfig();
        return { ...tree, hidden: require('../parameters/treeDisplay').activeTreeDisplayMode() === '3d' && !!tree3d && tree3d.showFeedbackLeaves === false };
    },
    count: async () => {
        const leaves = await oneRead('leaves', async () => require('../tree/routes').countLiveTreeLeaves());
        if (leaves === null) throw new Error('The leaves could not be counted');
        return leaves;
    }
};
async function isBare(tree, count) {
    const { normalizeTreeStageMode, stageForLeafCount } = require('../parameters/treeStage');
    const auto = normalizeTreeStageMode(tree.treeStageMode) === 'auto';
    return (auto ? stageForLeafCount(await count(), tree.leafThresholds) : Math.round(Number(tree.treeStage) || 0)) <= 0;
}

// { leaf, email } of a row of submission_traces, read now, and row, the record that was found. record: the same as a promise,
// when it was asked for already
async function now(trace, { run, record, now: clockNow = Date.now, wall = () => require('../maintenance/wallPresence').state(), settings = treeSettings, systemAdmin = false, failed = () => {} }) {
    const saved = saveState(trace), nowMs = clockNow(), arrived = +trace.received_at, savedAt = trace.committed_at ? +trace.committed_at : arrived;
    const facts = { now: nowMs, saved, outcome: trace.outcome, savedAt, from: arrived, systemAdmin, record: { state: 'unread' }, email: { state: trace.email_state, ms: trace.email_ms ?? null, sentAt: null } };
    if (saved !== 'saved') return { leaf: leafNow(facts), email: emailNow(facts) };

    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, PART_MS, null); });
    // null when a part fails or takes too long
    const part = async (read) => {
        try { return await Promise.race([read(), late]); } catch (error) { failed(error); return null; }
    };
    const id = trace.feedback_id;
    try {
        const tree = await part(async () => settings.read()), treeYear = new Date(nowMs).getFullYear(); // the year of the tree page (tree/routes.js)
        const max = tree && Math.floor(Math.max(1, Number(tree.leafFallThreshold) || 15));
        const [rows, texts, leaves, bare] = await Promise.all([
            id ? part(() => record || run(RECORD_SQL, [id])) : null,
            id ? part(() => run(TEXTS_SQL, [[id]])) : null,
            tree && part(() => newestLeaves(run, treeYear, max)),
            tree && part(() => isBare(tree, settings.count))
        ]);
        const row = rows && rows[0], there = !!row && sameSignOff(trace, row);
        const since = new Date(savedAt - SLACK_MS);
        const [kept, audit, runs] = id && rows && !there ? await Promise.all([part(() => run(KEPT_SQL, [id])), part(() => run(DELETED_SQL, [since, id])), part(() => run(RUNS_SQL, [since]))]) : [null, null, null];
        const times = (mine) => audit && audit.filter((a) => (a.action === 'DELETE_FEEDBACK') === mine).map((a) => +a.created_at);
        const is = there && texts ? drawn(row.comment, texts[0]) : there && drawn(row.comment, null) === false ? false : undefined;
        Object.assign(facts, {
            record: recordNow(trace, { row: rows && row, kept: kept && kept[0], deletions: times(true), bulk: times(false), runs: runs && runs.map((r) => ({ finishedAt: +r.finished_at, before: +r.feedback_before })) }),
            bare, max, treeYear, hidden: !!tree && !!tree.hidden, wall: await part(async () => wall()) || { state: 'unread', lastAt: null },
            loaded: ['2d', '3d'].filter((kind) => trace[`wall${kind}_at`]).map((kind) => ({ kind, at: +trace[`wall${kind}_at`] })).sort((a, b) => a.at - b.at)[0] || null
        });
        const { createdAt, state } = facts.record;
        facts.drawn = state === 'archived' ? true : is === null ? 'cut' : is === undefined ? null : is; // only a leaf that was drawn is kept
        if (createdAt) Object.assign(facts, { from: Math.min(arrived, createdAt), year: year(createdAt), place: leaves && placeOf({ id, createdAt }, leaves, max) });
        if (there && row.email_sent_at) facts.email.sentAt = +row.email_sent_at;
        return { leaf: leafNow(facts), email: emailNow(facts), row };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { now, sameSignOff, recordNow, drawn, oldestShown, madeRoom, placeOf, leafNow, emailNow, RECORD_SQL, TEXTS_SQL, treeSettings };
// <Jun Kai end>
