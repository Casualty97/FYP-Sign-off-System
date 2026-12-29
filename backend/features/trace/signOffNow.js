// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Where the leaf of a sign off is now and what became of its thank you email: the two lines at the end of the journey sheet
// (Maintenance and Diagnostics), answered with GET /api/admin/twin/signoff. The rules are pure functions of facts and hold
// their own sentences. now() at the end reads the facts. Each of them is read on its own: one that cannot be read is null,
// and only the sentence that needs it says so. Nothing here names a visitor, and only that a word of the word list was
// found leaves the server, never which one.
const { isFeedbackFlagged } = require('../analysis/flagged');
const { yearRange } = require('../archive/archivedLeaves');
const { EMAIL_TRY_MS } = require('../email/service');
const mailWhy = require('../email/mailWhy');
const emailWhy = require('./emailWhy');
const { createOneRead } = require('../maintenance/oneRead');
const { ASK_MS, IN_USE_MS, treeShown } = require('../maintenance/wallPresence');
const { saveState } = require('./saveState');

const SLACK_MS = 2000;               // created_at has whole seconds, and a list of leaves is noted a moment after it was read
// a healthy wall asks at least every ASK_MS, and wallPresence.js looks once a minute, so it can know of a load a minute late
const LATE_MS = ASK_MS + 65 * 1000;
const EMAIL_SOON_MS = 30 * 1000;
const AGAIN_MS = 60 * 1000;          // email_sent_at is written right after the first email, so a later time is another one
const LATE_WALL_MS = 60 * 60 * 1000; // a wall that was off loads the leaf when it is on again: then only the time is told
const SHARED_MS = 2000;              // for so long one reading of the newest leaves serves every page that asks
const PART_MS = 3000;                // the wait for all parts together. The page gives up after 12 s, the journey may take 8
const SPARE = 100;                   // so many of the newest sign offs may have no leaf before the count gives up
// A new leaf stands at the bottom of the wall for "Time at the bottom middle" and then flies to the tree (frontend/tree/tree.js and
// 3dTree/feedback-leaves.js). free: from when it leaves until the next one stands there, fly: the longest flight, in ms
const WALLS = { '2d': { free: 2500, fly: () => 6500 }, '3d': { free: 5500, fly: (floatMs) => floatMs * 1.17 } };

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
// table is emptied). It can be older than the arrival, when the visitor sent a sign off again that was saved the first time,
// but not by a day: then it is from an older copy of the table
const sameSignOff = (trace, record) => !record.created_at
    || ((!trace.committed_at || record.created_at <= +trace.committed_at + SLACK_MS) && !(+record.created_at <= +trace.received_at - DAY_MS));

// Is the record still there. Each part is null when it could not be read. row, kept: the record and the leaf that the archive
// kept, undefined when there is none. deletions, bulk: when an admin deleted this number, or several archived records at once,
// which is only written down as how many. runs: { finishedAt, before } of the archive runs that deleted records
function recordNow(trace, { row, kept, deletions, bulk, runs }) {
    if (!trace.feedback_id) return { state: 'no-number' };
    if (row === null) return { state: 'unread' };
    if (row && sameSignOff(trace, row)) return { state: Number(row.is_active) === 1 ? 'here' : 'off', createdAt: +row.created_at, page: row.archive_status === 'archived' ? 'Archived Feedback' : 'Feedback' };
    const saved = +(trace.committed_at || trace.received_at);
    // a kept leaf is not drawn once another record has its number (archivedLeaves.js)
    if (kept && sameSignOff(trace, kept)) return { state: 'archived', leafKept: !row, at: +kept.archived_at, createdAt: +kept.created_at };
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

// The tree shows the newest leaves only ("Maximum Visible Leaves"). leaves: newest first. Since when there are enough newer ones
// that a leaf makes room, null while there are too few
const older = (a, b) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);
const roomSince = (leaf, leaves, max) => leaves.filter((l) => older(leaf, l)).at(-max)?.createdAt ?? null;
// sure: false for a leaf that the tree may leave out ('unsure' when it depends on such a one). until: the time of the last leaf
// that was read, 0 when all were
function placeOf(leaf, leaves, max, until = 0) {
    if (roomSince(leaf, leaves.filter((l) => l.sure), max) !== null) return 'made-room';
    return leaf.createdAt <= until || roomSince(leaf, leaves, max) !== null ? 'unsure' : 'shown';
}
// When a leaf that a wall loaded hangs on the tree at the latest: the ones before it take their turn first. A wall loads a leaf
// at most ASK_MS after its save, and never later than one that came after it. holdMs, floatMs: the settings of the staff
function restAt(leaf, load, leaves, { holdMs, floatMs }) {
    const { free, fly } = WALLS[load.kind], turn = holdMs + free;
    let turns = 1, end = load.at + turn;
    for (const l of leaves) if (older(l, leaf)) { turns += 1; end = Math.max(end, Math.min(load.at, l.createdAt + ASK_MS) + turns * turn); }
    return end + fly(floatMs);
}

// The line in the Recent feedback card: how far back the tree goes now, or what keeps all leaves away. It follows leafNow() and
// placeOf(), and it is null, so not shown, when one of its parts is not known for sure
// f: { now, max, auto (the number of leaves gives the stage), bare, hidden, noTree, leaves: { list, until } (newestLeaves), wall }
const NO_LEAF = 'The tree has no leaf of this year.';
function treeText({ now, max, auto, bare, hidden, noTree, leaves: { list, until }, wall }) {
    const lastAt = wall.lastAt ? Date.parse(wall.lastAt) : null, sure = list.filter((l) => l.sure), last = list[max - 1];
    if (noTree || wall.state === 'no-tree') return 'The saved layout of the wall has no tree.';
    if (hidden) return 'The wall shows no leaves, because "Show a leaf for each feedback on the 3D tree" is switched off in the tree settings.';
    // on 1 January the stage is 0 in Auto because the year is new, and nobody has to look for a setting that was changed
    if (bare) return auto && !list.length && !until ? NO_LEAF : 'The tree shows no leaves now, because its growth stage is 0.';
    if (bare === null || list.some((l) => l.createdAt > now + SLACK_MS)) return null; // or the clock of the server was put back
    if (wall.state === 'unused') return 'No wall page has loaded its leaves in the last 7 days.';
    if (wall.state === 'silent' || wall.state === 'not-seen') return `The wall has not loaded its leaves since ${time(lastAt, now)}, so its page may be closed or frozen.`;
    // whether a wall asks for them now is not known, for example while the kiosk server does not answer
    if (wall.state !== 'closed' && !(wall.state === 'running' && now - lastAt <= LATE_MS)) return null;
    if (max < 3) return null; // the 2D tree can keep 3 all the same (tree.js)
    if (!last) return until ? null : list.length ? 'The tree still has room, so it keeps every leaf of this year.' : NO_LEAF;
    // a leaf that the tree may leave out stands before it, or newer ones than this were not read
    if (sure[max - 1] !== last || last.createdAt <= until) return null;
    return `The tree has room for the newest ${max} leaves. The oldest of them now is from ${time(last.createdAt, now)}.`;
}

const LIMIT = ' Its email address had reached the daily limit.', RUNS = 'Whether a wall page runs now is not known.';

// ok: true on the tree now, false something keeps it away, null an ordinary end or not known
// f: { now, saved (saveState.js), outcome, from, savedAt, record (recordNow), drawn (true, false, 'cut'), place (placeOf), year,
//      treeYear, max, bare, hidden (the 3D tree is shown without leaves), noTree (the layout of the 2D wall has none),
//      loaded: { kind, at } (the first recorded load of this leaf by a wall), restsAt (restAt), roomAt (roomSince),
//      wall (wallPresence.state()) }.
// listed: the Feedback Reports page has a row of it with the word. drawn, place, max and bare are null when they could not be read. look: wallPresence.js knows
// that the wall stopped. Before that somebody would be sent to a wall that is fine: the kiosk is closed, or its server does not answer
function leafNow(f) {
    const say = (key, ok, text, more) => ({ key, ok, text, ...more });
    if (f.saved === 'not-saved') return say('not-saved', null, `There is no leaf, because this sign off was not saved.${f.outcome === 'daily_limit' ? LIMIT : ''}`);
    if (f.saved !== 'saved') return say('not-known', null, 'Not known, because it is not known whether this sign off was saved.');
    const r = f.record, w = f.wall, own = f.loaded, look = w && ['silent', 'not-seen', 'unused'].includes(w.state) ? { look: true } : {};
    // a wall can have the leaf before the server hears that the save went through, so the time after the save can be 0 or less
    const ms = own ? own.at - f.savedAt : 0, took = ms > 0 && ms <= LATE_WALL_MS ? { took: { kind: own.kind, ms } } : {};
    const loaded = own && `The ${own.kind.toUpperCase()} wall loaded it ${at(own.at, f.now)}${took.took ? `, ${dur(ms)} after the save` : ''}`;

    if (r.state === 'no-number') return say('no-number', null, 'Not known, because the number of its feedback was not recorded.');
    const unread = () => say('unread', null, `${own ? `${loaded}. ` : ''}Whether it is on the tree now could not be read.`, took);
    if (r.state === 'unread') return unread();
    if (r.state === 'deleted') return say('deleted', null, `Gone. An admin deleted this sign off ${at(r.at, f.now)}.`);
    if (r.state === 'archived' && !r.leafKept) return say('archived', null, `Gone. The archive run of ${day(r.at)} took the older sign offs out of the database, and the tree has no leaf of this one.`);
    if (r.state === 'gone') return say('gone', null, `Its record is not in the database any more. ${r.why === 'bulk' ? `Archived feedback was deleted on ${day(r.at)}, and this one may be among it.` : r.why ? 'Why could not be read just now.' : 'Why is not recorded.'}`);
    if (r.state === 'off') return say('off', false, 'Not on the tree, because its record is switched off in the database.');
    if (r.state === 'here' && !r.createdAt) return say('no-date', false, 'Not on the tree, because its record has no date.');
    if (f.drawn === false) return say('flagged', false, 'Not on the tree. Its text has a word from the word list of the kiosk, and the tree leaves such sign offs out.', f.listed ? { listed: true } : {});
    if (f.drawn === 'cut' && !own) return say('text-cut', null, 'Not known. Its answers hold a word from the word list of the kiosk. They are so long that the tree may not read as far as that word.');
    if (f.drawn === null && !own) return unread();
    if (f.year !== f.treeYear) return say('last-year', null, `Not on the wall, which shows the leaves of ${f.treeYear}. It is on the tree of ${f.year}, which the Year Review of the wall can show.`, { year: f.year });
    if (f.bare) return say('bare', false, 'Not on the tree, because the growth stage of the tree is 0. That is a bare trunk without leaves.');
    if (f.hidden) return say('hidden', false, 'Not on the wall, because "Show a leaf for each feedback on the 3D tree" is switched off in the tree settings.');
    if (f.noTree || w.state === 'no-tree') return say('no-tree', false, 'The saved layout of the wall has no tree for this leaf. A wall page that is still open keeps its tree until it is opened again.');

    const kept = r.state === 'archived' ? ` Its record was archived on ${day(r.at)}, and its leaf was kept.` : '';
    const gone = f.place === 'made-room', top = `the newest ${f.max === 1 ? 'leaf' : `${f.max} leaves`}`, newest = `The tree shows ${top}, and newer ones came after this one`;
    const still = f.place === 'unsure' ? 'Whether it is on the tree now is not known.' : !f.place || f.bare === null || f.drawn === null ? 'Whether it is on the tree now could not be read.' : '';
    // the clock of the server was put back since the save: then no time of the wall can be compared with it
    const back = f.savedAt > f.now + SLACK_MS;
    const lastAt = w.lastAt ? Date.parse(w.lastAt) : null, silent = back || (w.state !== 'unused' && lastAt === null);
    // its own time comes first. A list that a wall loaded later has the leaf too, one from around the save perhaps not
    if (!own && !(lastAt > f.savedAt + SLACK_MS)) {
        const ready = still || 'It is ready.';
        if (silent && gone) return say('made-room', null, `Not on the tree now. ${newest}. Whether a wall showed it is not known.${kept}`);
        if (silent) return say('wall-unread', null, `${ready} When a wall last loaded its leaves ${back ? 'is not known, because the clock of the server was put back since then' : w.state === 'off' ? 'is not recorded, because the recording is switched off' : w.state === 'unread' ? 'could not be read' : 'is not known yet'}.${kept}`);
        const asks = w.state === 'running' && f.now - lastAt <= LATE_MS;
        if (asks && !gone && !w.young) return say(still ? 'place-unread' : 'wall-soon', null, `${ready} The wall asks for new leaves every few minutes.${kept}`);
        const never = lastAt === null || w.state === 'unused' ? 'No wall page has loaded its leaves in the last 7 days.'
            : `The wall last loaded its leaves ${at(lastAt, f.now)}, ${lastAt < f.from ? 'before this sign off' : 'at about the time of the save'}.`;
        if (gone) return say('wall-missed', false, `Not on the tree, and no wall load of it is recorded. ${never} ${newest}.${kept}`, look);
        if (asks) return say('wall-unsure', null, `${ready} ${never} ${RUNS}${kept}`);
        return say('wall-behind', false, `${still ? `No wall load of it is recorded. ${never} ${still}` : `It is ready for the wall, but no wall load of it is recorded. ${never}`}${w.state === 'closed' ? ' The kiosk is closed now.' : ''}${kept}`, look);
    }
    // a list can be read before the save and be noted after it, and a wall gets all leaves of the year but shows the newest ones
    const had = own ? loaded : 'A wall loaded its leaves after the save. Whether this one was among them is not recorded';
    const asked = Math.max(lastAt, own && !back ? own.at : 0), late = lastAt !== null && f.now - asked > LATE_MS;
    // a wall that stopped shows its old picture or none, and no newer leaf reaches it. So this comes before "newer ones came"
    if (w.state === 'unused' && !(own && f.now - own.at < IN_USE_MS)) return say('wall-away', false, `${had}. No wall page has loaded its leaves in the last 7 days.${kept}`, { ...took, ...look });
    if (w.state === 'silent' || w.state === 'not-seen') return say('wall-away', false, `${had}. The wall has not loaded its leaves since ${time(asked, f.now)}, so its page may be closed or frozen.${kept}`, { ...took, ...look });
    if (late && w.state !== 'closed') return say('wall-late', null, `${had}. The wall asks for its leaves every few minutes, but the last time that is recorded was ${at(asked, f.now)}. ${RUNS}${kept}`, took);
    // the newer ones are not on the wall before it has loaded them
    if (gone && own && f.roomAt > asked) return say('room-soon', null, `${had}. ${newest}, so it makes room as soon as the wall has loaded them.${kept}`, took);
    if (gone) return say('made-room', null, `Not on the tree now. ${newest}. ${had}.${kept}`, took);
    if (w.state === 'closed') return say('was-on', null, `${had}. The kiosk is closed now, so the wall may be off.${kept}`, took);
    if (w.state !== 'running') return say('wall-unsure', null, `${had}. ${RUNS}${kept}`, took);
    if (still) return say('place-unread', null, `${had}. ${still}${kept}`, took);
    if (f.now < f.restsAt) return say('landing', null, `${had}. New leaves first show at the bottom of the wall, one after the other, and then fly to the tree.${kept}`, took);
    // a page that has not run for 10 minutes yet can be one that somebody opened for a look and closed again
    if (w.young) return say('wall-unsure', null, `${had}. ${RUNS}${kept}`, took);
    const among = `It is ${f.max === 1 ? '' : 'among '}${top}, and the wall last asked for them ${at(asked, f.now)}.`;
    if (!own) return say('not-seen', null, `${among} Whether it got this one is not recorded.${kept}`);
    return say('on-tree', true, `On the tree. ${had}. ${among}${kept}`, took);
}

// The first email can still be on its way: its end is not written down yet, and a try can take that long. The time of the save does
// not tell when it began when that lies ahead of the clock (it was put back since), or when the visitor was not told that it is
// saved: then the email goes out with a second tap, half an hour later or a little more (feedback/openSignOffs.js). In both cases
// the time counts from the first look, by a timer that the clock does not change. id: of the row in submission_traces and its
// arrival, because a feedback number that is given again takes the row over
const lookedAt = new Map(), triedOf = (row) => `${row.id} ${+row.received_at}`;
const SECOND_TAP_MS = 40 * 60 * 1000;
function firstTryRuns(state, age, id, outcome) {
    if (state !== 'queued') return false;
    const second = outcome !== 'saved' && age < SECOND_TAP_MS + EMAIL_TRY_MS;
    if (age >= -SLACK_MS && !second && !lookedAt.has(id)) return age < EMAIL_TRY_MS;
    if (!lookedAt.has(id)) lookedAt.set(id, performance.now());
    return performance.now() - lookedAt.get(id) < EMAIL_TRY_MS;
}
// the newest of these times, null when there is none
const lastOf = (audit, action, ...more) => Math.max(...more, ...(audit || []).filter((a) => a.action === action).map((a) => +a.created_at)) || null;

// f: { id, now, saved, outcome, savedAt, record, email: { state, ms, sentAt, tried, lost, stored (is there an address) }, systemAdmin }. lost: when the
// answer of the mail server to a try of staff was lost, so the visitor can have that email and is asked first (emailsLeft.js). tried: when staff
// last sent it again and nothing confirmed that it went out, null when that could not be read. "sent" means that the mail server took
// it, not that it arrived. sentAt is written for every email of this sign off that the mail server took, the newest one stays.
// again: true when nothing says that it went out and staff can send it (POST /api/feedback/feedback/:id/retry-email)
function emailNow(f) {
    const email = emailOf(f);
    return email.again && f.email.lost ? { ...email, key: 'unsure', ok: null, next: mailWhy.next('unsure') } : email;
}
function emailOf(f) {
    const say = (key, ok, text, more) => ({ key, ok, text, ...more }), { state, ms, sentAt, tried } = f.email, age = f.now - f.savedAt;
    const again = f.record.state === 'here' && f.email.stored ? { again: true, ...(tried !== undefined ? { tried } : {}) } : {};
    if (f.saved === 'not-saved') return say('not-saved', null, `None was due, because this sign off was not saved.${f.outcome === 'daily_limit' ? LIMIT : ''}`);
    // the pages with the addresses only list the records that are there and switched on
    const check = ` If it did not arrive, the visitor can look in the spam folder${f.record.state !== 'here' ? '' : `, ${f.systemAdmin ? 'and you' : 'or a system admin'} can check the address on the ${f.record.page} page`}.`;
    if (state === 'none' && sentAt !== null) return say('later', true, `None was due at the save, but the mail server took one for it ${at(sentAt, f.now)}.`);
    if (sentAt !== null && (state !== 'sent' || sentAt - f.savedAt - ms > AGAIN_MS)) return say('later', true, `The mail server last took one ${at(sentAt, f.now)}.${check}`);
    if (state === 'sent') return say('sent', true, `The mail server took it${ms > 0 ? ` after ${dur(ms)}` : ''}.${check}`);
    if (state === 'none' && f.email.why) return say('none', null, `None was sent. ${mailWhy.said(f.email.why)}`);
    if (state === 'none') return say('none', null, 'None was due. The visitor gave no email address, the thank you email is switched off, or no mail account was set up.');
    const known = ['here', 'off'].includes(f.record.state) || f.saved !== 'saved';
    const staff = tried ? ` Staff ${tried === f.email.lost ? `sent it ${at(tried, f.now)}, but the answer of the mail server was lost` : `tried to send it ${at(tried, f.now)}, but nothing confirmed that it went out`}.` : tried === null ? ' Whether staff sent it again could not be read.' : '';
    const later = staff + (known || tried === null ? '' : f.record.state === 'unread' ? ' Whether one was sent later could not be read.' : ' Whether one was sent later is not known.');
    // the word that was kept when the first try ended (email/mailWhy.js). next: what to do before it is sent again
    const { why } = f.email, ended = ms > 0 ? ` The try ended after ${dur(ms)}.` : '', first = tried ? ' at the first try' : '';
    if (state === 'failed' && why) {
        const next = again.again ? { next: mailWhy.next(why, f.systemAdmin, f.record.page) } : {};
        if (why === 'unsure') return say('unsure', null, `It is not known whether it went out${first}. ${mailWhy.said(why)}${ended}${later}`, { ...again, why, ...next });
        return say('failed', false, `It did not go out${first}. ${mailWhy.said(why)}${ended}${later}`, { ...again, why, ...next });
    }
    const unread = f.email.whyUnread ? ' Why could not be read.' : '';
    if (state === 'failed' && ms === 0) return say('failed', false, `The kiosk held it back itself.${unread || ' Why is not recorded.'}${later}`, again);
    // it did not leave, the mail server did not answer in time, or the limit of the kiosk held it back (visitorLimit.js)
    if (state === 'failed') return say('failed', false, `Nothing confirmed that it was sent.${ended}${unread}${!unread && ms !== null && ms < 1000 ? ' One that ends this soon can also be held back by the limit that the kiosk has for visitor emails.' : ''}${later}`, again);
    // the email starts only after the answer that the feedback is saved (feedback/routes.js). After an error that answer can
    // still come, when the visitor sends the same again (feedback/openSignOffs.js), and the note about its email can get lost
    if (!state && f.outcome === 'save_unknown') return say('not-started', null, `None was sent, because the visitor was not told that the feedback is saved.${later}`, again);
    if (!state && f.outcome === 'error') return say('not-started', null, `None is recorded. The server answered this sign off with an error. After that an email goes out only when the visitor sends the same again or staff send it.${later}`, again);
    if (firstTryRuns(state, age, f.id, f.outcome)) return say('on-its-way', null, `On its way to the mail server.${age >= -SLACK_MS && age < EMAIL_SOON_MS ? '' : ' The end of the try is not recorded yet.'}${tried ? staff : ''}`);
    if (!state && age >= -SLACK_MS && age < EMAIL_SOON_MS) return say('not-yet', null, 'Nothing is recorded about it yet.');
    if (state === 'queued') return say('queued', null, `One was due, but whether it was sent is not recorded.${later}`, { ...again, ...(again.again ? { next: mailWhy.next('unsure') } : {}) }); // it can have arrived too
    return say('not-recorded', null, `Nothing is recorded about it, so it is not known whether one was sent.${later}`, again);
}

// Why "Send the email again" must not send one now: [status, reason], or null. Both servers can have started the first email, so the
// database is asked and not the memory of one of them. record: the row of feedback. The button is only there while no email is known
// to have gone out, so one that did was sent by somebody else, or its page is an old one. Its time can be missing when only the end
// of the first try says that it was sent
async function noResend(record, { run = (...ask) => require('./twinFeed').pageQuery(...ask), now: clockNow = Date.now } = {}) {
    const [[trace], audit] = await Promise.all([run(FIRST_SQL, [record.id]), run(RESENT_SQL, [new Date(+record.created_at - SLACK_MS), record.id])]);
    const nowMs = clockNow(), sentAt = lastOf(audit, 'RESEND_VISITOR_EMAIL', +record.email_sent_at), own = !!trace && sameSignOff(trace, record);
    if (own && firstTryRuns(trace.email_state, nowMs - (trace.committed_at || trace.received_at), triedOf(trace), trace.outcome)) return [409, 'The first try may still be running'];
    return sentAt || (own && trace.email_state === 'sent') ? [409, `The mail server already took one${sentAt ? ` ${at(sentAt, nowMs)}` : ''}`] : null;
}

// ---- the reads ----

// has_email: only that an address is stored, never which
const RECORD_SQL = `SELECT id, created_at, is_active, archive_status, comment, email_sent_at,
    EXISTS (SELECT 1 FROM users u WHERE u.id = feedback.user_id AND u.email_encrypted != '') AS has_email FROM feedback WHERE id = ?`;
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
const FIRST_SQL = 'SELECT id, outcome, email_state, received_at, committed_at FROM submission_traces WHERE feedback_id = ?';
// what became of "Send the email again" (core/auditActions.js)
const RESENT_SQL = `SELECT action, created_at FROM audit_logs WHERE action IN ('RESEND_VISITOR_EMAIL', 'RESEND_VISITOR_EMAIL_FAILED', 'RESEND_VISITOR_EMAIL_UNSURE')
    AND created_at >= ? AND target_id = ?`;
// a run that is cleaning has deleted the records and is still at their photos (archive/visitorRunner.js)
const RUNS_SQL = `SELECT finished_at, feedback_before FROM visitor_archives
    WHERE delete_records = 1 AND ((status = 'done' AND finished_at >= ?) OR status = 'cleaning')`;

// the newest leaves of the year as the tree draws them, newest first, with the ones that the archive kept. until: see placeOf.
// live: how many of them have a record, at least and at most
async function newestLeaves(run, treeYear, max) {
    const range = yearRange(treeYear), limit = max + SPARE;
    const [rows, kept] = await Promise.all([run(NEWEST_SQL, [...range, limit]), run(KEPT_LEAVES_SQL, [...range, max])]);
    const texts = new Map(rows.length ? (await run(TEXTS_SQL, [rows.map((row) => row.id)])).map((t) => [t.feedback_id, t]) : []);
    const leaves = rows.map((row) => ({ id: row.id, createdAt: +row.created_at, is: drawn(row.comment, texts.get(row.id)) })).filter((leaf) => leaf.is !== false);
    const list = [...leaves.map((leaf) => ({ ...leaf, sure: leaf.is === true })), ...kept.map((leaf) => ({ id: leaf.id, createdAt: +leaf.created_at, sure: true }))]
        .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    const more = rows.length === limit; // there can be more than were read
    return { list, until: more ? +rows[limit - 1].created_at : 0, live: [leaves.filter((leaf) => leaf.is === true).length, more ? Infinity : leaves.length] };
}

// The card and the open sheets of all pages ask this at the same moment, whenever a sign off arrives. run -> { key, at, leaves }
const read = new WeakMap();
function sharedLeaves(run, treeYear, max) {
    const key = `${treeYear} ${max}`, had = read.get(run), tick = performance.now();
    if (had && had.key === key && tick - had.at < SHARED_MS) return had.leaves;
    const leaves = newestLeaves(run, treeYear, max);
    read.set(run, { key, at: tick, leaves });
    leaves.catch(() => read.delete(run)); // a reading that failed is asked again at once
    return leaves;
}
const leavesShown = (tree) => Math.floor(Math.max(1, Number(tree.leafFallThreshold) || 15)); // "Maximum Visible Leaves"

// What the wall is told about the tree (GET /api/parameters). In Auto the growth stage comes from the number of leaves, and
// withAutoTreeStage() falls back to the saved one without a word when they cannot be counted. So it is worked out here, from the
// newest leaves when they are enough to know it. Else all of them are counted. That reads the whole tree over the connections
// that the saves use, so only one count is out at a time
const oneRead = createOneRead({ waitMs: PART_MS });
const treeSettings = {
    read: () => {
        const config = require('../parameters/store').readParametersConfig(), mode = require('../parameters/treeDisplay').activeTreeDisplayMode();
        const tree3d = config.tree3dParameters;
        return { ...config.treeParameters, leafFloatMs: tree3d && tree3d.leafFloatMs, hidden: mode === '3d' && !!tree3d && tree3d.showFeedbackLeaves === false, noTree: !treeShown(config, mode) };
    },
    count: async () => {
        const leaves = await oneRead('leaves', async () => require('../tree/routes').countLiveTreeLeaves());
        if (leaves === null) throw new Error('The leaves could not be counted');
        return leaves;
    }
};
// the times of the arrival as the walls read them: a setting that is missing or no number counts as its default
const within = (value, fallback, least, most) => (value === undefined || value === null || value === '' || !Number.isFinite(Number(value)) ? fallback : Math.min(most, Math.max(least, Number(value))));
const arrival = (tree) => ({ holdMs: within(tree.leafShowcaseSeconds, 12, 0, 30) * 1000, floatMs: within(tree.leafFloatMs, 7200, 2000, 20000) });
const isAuto = (tree) => require('../parameters/treeStage').normalizeTreeStageMode(tree.treeStageMode) === 'auto';
async function isBare(tree, newest, count) {
    const { stageForLeafCount } = require('../parameters/treeStage');
    if (!isAuto(tree)) return Math.round(Number(tree.treeStage) || 0) <= 0;
    const known = await newest, bare = (leaves) => stageForLeafCount(leaves, tree.leafThresholds) <= 0;
    if (!known) return null; // its place is not known either then, and a database in trouble is not asked for all leaves
    return bare(known.live[0]) && (bare(known.live[1]) || bare(await count()));
}

const wallNow = () => require('../maintenance/wallPresence').sure();
// treeText() from what is read now. It never counts the whole tree: then it says nothing
async function treeLine({ run, now: clockNow = Date.now, wall = wallNow, settings = treeSettings }) {
    const tree = await settings.read(), nowMs = clockNow(), max = leavesShown(tree), leaves = sharedLeaves(run, new Date(nowMs).getFullYear(), max);
    const bare = await isBare(tree, leaves, () => Promise.reject(new Error('not counted'))).catch(() => null);
    return treeText({ now: nowMs, max, auto: isAuto(tree), bare, hidden: tree.hidden, noTree: tree.noTree, leaves: await leaves, wall: await wall() });
}

// { leaf, email } of a row of submission_traces, read now, and row, the record that was found. record: the same as a promise,
// when it was asked for already
async function now(trace, { run, record, now: clockNow = Date.now, wall = wallNow, settings = treeSettings, systemAdmin = false, failed = () => {} }) {
    const saved = saveState(trace), nowMs = clockNow(), arrived = +trace.received_at, savedAt = trace.committed_at ? +trace.committed_at : arrived;
    const facts = { id: triedOf(trace), now: nowMs, saved, outcome: trace.outcome, savedAt, from: arrived, systemAdmin, record: { state: 'unread' }, email: { state: trace.email_state, ms: trace.email_ms ?? null, why: null, sentAt: null, stored: false } };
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
        const max = tree && leavesShown(tree);
        const mine = id ? part(() => record || run(RECORD_SQL, [id])) : null, newest = tree && part(() => sharedLeaves(run, treeYear, max));
        const since = new Date(savedAt - SLACK_MS), isThere = (rows) => !!rows && !!rows[0] && sameSignOff(trace, rows[0]);
        // why the record is gone is asked as soon as that is known, whatever the other parts take
        const why = async () => { const rows = await mine; return !rows || isThere(rows) ? [null, null, null] : Promise.all([part(() => run(KEPT_SQL, [id])), part(() => run(DELETED_SQL, [since, id])), part(() => run(RUNS_SQL, [since]))]); };
        const mails = () => (['sent', 'none'].includes(trace.email_state) ? [] : run(RESENT_SQL, [since, id])); // else staff cannot send it again
        const [words, rows, texts, leaves, bare, [kept, audit, runs], resent] = await Promise.all([part(() => emailWhy.read(run, [trace])), mine, id ? part(() => run(TEXTS_SQL, [[id]])) : null, newest, tree && part(() => isBare(tree, newest, settings.count)), why(), id ? part(async () => mails()) : null]);
        const row = rows && rows[0], there = isThere(rows);
        Object.assign(facts.email, words ? { why: words.get(trace.id) ?? null } : { whyUnread: true });
        const times = (one) => audit && audit.filter((a) => (a.action === 'DELETE_FEEDBACK') === one).map((a) => +a.created_at);
        const loads = ['2d', '3d'].filter((kind) => trace[`wall${kind}_at`]).map((kind) => ({ kind, at: +trace[`wall${kind}_at`] })).sort((a, b) => a.at - b.at);
        const is = there && texts ? drawn(row.comment, texts[0]) : there && drawn(row.comment, null) === false ? false : undefined;
        Object.assign(facts, {
            record: recordNow(trace, { row: rows && row, kept: kept && kept[0], deletions: times(true), bulk: times(false), runs: runs && runs.map((r) => ({ finishedAt: r.finished_at ? +r.finished_at : nowMs, before: +r.feedback_before })) }),
            bare, max, treeYear, hidden: !!tree && !!tree.hidden, noTree: !!tree && !!tree.noTree, wall: await part(async () => wall()) || { state: 'unread', lastAt: null },
            loaded: loads[0] || null
        });
        const { createdAt, state } = facts.record, leaf = { id, createdAt };
        facts.drawn = state === 'archived' ? true : is === null ? 'cut' : is === undefined ? null : is; // only a leaf that was drawn is kept
        if (createdAt) Object.assign(facts, { from: Math.min(arrived, createdAt), year: year(createdAt) });
        // both walls can have loaded it, the second one later
        if (createdAt && leaves) Object.assign(facts, { place: placeOf(leaf, leaves.list, max, leaves.until), roomAt: roomSince(leaf, leaves.list.filter((l) => l.sure), max), restsAt: Math.max(...loads.map((load) => restAt(leaf, load, leaves.list, arrival(tree)))) });
        if (there) facts.listed = row.archive_status === 'not_archived' && !!texts && isFeedbackFlagged([row.comment, ...(texts[0] ? texts[0].all_answers : [])]);
        // The Audit Logs know an email that its record misses: the database could not be written then, or the record is gone since. What
        // they say is about another sign off when that one has the number now
        if (there || (rows && !row)) Object.assign(facts.email, { stored: there && !!Number(row.has_email), sentAt: lastOf(resent, 'RESEND_VISITOR_EMAIL', there ? +row.email_sent_at : 0), lost: lastOf(resent, 'RESEND_VISITOR_EMAIL_UNSURE', 0),
            tried: resent ? lastOf(resent, 'RESEND_VISITOR_EMAIL_FAILED', lastOf(resent, 'RESEND_VISITOR_EMAIL_UNSURE', 0) || 0) || undefined : null });
        return { leaf: leafNow(facts), email: emailNow(facts), page: facts.record.state === 'here' ? facts.record.page : '', row }; // page: the one that lists its record
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { now, noResend, firstTryRuns, triedOf, SECOND_TAP_MS, EMAIL_SOON_MS, treeLine, treeText, sameSignOff, recordNow, drawn, placeOf, roomSince, restAt, leafNow, emailNow, RECORD_SQL, TEXTS_SQL, RESENT_SQL, treeSettings };
// <Jun Kai end>
