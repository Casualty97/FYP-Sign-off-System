// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// How the automatic archive is: the one place that says it, for the Visitor Data Archive page, its tile on the Dashboard (read) and the
// row in "Needs you" (note). "Could not be read" is an answer of its own and never "fine".
//   off, waiting (for its next time), blocked (it waits, but its folder cannot be used now), running, failed, overdue (due, but the timer
//   did not begin), unknown
// It opens no incident and sends no fault email: visitors can sign off meanwhile, and an incident closes by itself when its next check is
// good, while an archive has a few tries a week or a month. The row in "Needs you" stays until an archive worked.
// Tests: tests/unit/automaticState.test.js
const path = require('path');
const db = require('../../core/db');
const { comesBack } = require('../../core/dbErrors');
const { isFree } = require('./runLock');
const settingsStore = require('./visitorSettings');
const schedule = require('./visitorSchedule');
const files = require('./visitorFiles');
const folderTest = require('./folderTest');
const runner = require('./visitorRunner');

const NOTE_MS = 3000; // the alerts of the Dashboard wait so long
const LOOKS = 3;      // the timer looks every 15 minutes while the PC is awake, so a PC that slept or was off is not overdue
const NAME = 'The visitor data archive';

let dueLooks = 0; // looks of the timer in a row that began with an archive that was due already
const looked = (due) => { dueLooks = due ? dueLooks + 1 : 0; };

const query = async (sql, params = []) => (await db.pool.promise().query(sql, params))[0];
const isoOf = (value) => (value ? new Date(value).toISOString() : null);
// "24 Dec 2026, 4:00 pm", in Singapore wherever the PC thinks it is
const timeOf = (at) => new Date(at).toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace('Sept', 'Sep');
// The code of an error helps the person at the kiosk and stands in the history of the archive page. A headline and a row say it in words
const withoutCodes = (text) => text.replace(/ \((?:no code|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\)/g, '');
const sentence = (text) => text[0].toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');

// word and note: for a tile. text: whole sentences for staff who may open the archive page, they can name a folder
function wordsOf(state, since, why) {
    const from = since ? `since ${timeOf(since)}` : '';
    if (state === 'failed') return { word: 'Not working', note: from, text: `Not working ${from}. ${sentence(withoutCodes(why))}` };
    if (state === 'blocked') return { word: 'Not ready', note: 'the archive folder has a problem', text: `The archive folder has a problem, so the next archive ${why || 'cannot start'}.` };
    if (state === 'overdue') return { word: 'Overdue', note: from, text: `Overdue${from && ` ${from}`}. ${why}` };
    if (state === 'running') return { word: 'Running', note: from, text: `An archive is running ${from}.${why ? ` ${why}` : ''}` };
    if (state === 'unknown') return { word: 'Not known', note: 'it could not be read', text: `Not known. ${why}` };
    return { word: '', note: '', text: '' };
}

const databaseWords = (error) => (error.code === 'ER_NO_SUCH_TABLE' ? 'A table of the archive is missing in the database. Run npm run db:migrate on the kiosk PC.' : comesBack(error) ? 'The database did not answer.' : 'The database could not be read.');

// The run that somebody works on now. One that no server works on any more is none: the timer ends it
async function runningNow() {
    const [row] = await query('SELECT id, started_at FROM visitor_archives WHERE status IN (?) ORDER BY id DESC LIMIT 1', [runner.ACTIVE_STATUSES]);
    return row && (runner.progressFor(row.id) || !await isFree(row.id)) ? row : null;
}

// An archive that staff started and that deleted everything the failed one should have: old records do not wait any more, and the folder works.
// Its dates alone do not say it: with "Only resolved reports" or chosen records it leaves some behind, so what was due then is counted
async function doneByHand(settings, { failingSince, lastAutomaticResult }, now) {
    if (!failingSince) return false;
    const failed = new Date((lastAutomaticResult || {}).at || failingSince);
    const criteria = runner.criteriaFromSettings(settings, failed), { types, feedbackBefore, lostFoundBefore } = criteria;
    const folder = settings.folder ? path.resolve(settings.folder) : files.DEFAULT_FOLDER;
    const rows = await query("SELECT feedback_before, lost_found_before, folder FROM visitor_archives WHERE status = 'done' AND delete_records = 1 AND started_at >= ? AND started_at <= ? ORDER BY id DESC LIMIT 20", [failed, new Date(now.getTime() + 1000)]); // MySQL rounds a time up to the next second
    const covers = (value, before) => value && new Date(value).getTime() >= Math.floor(before.getTime() / 1000) * 1000;
    const covered = rows.some((row) => row.folder === folder && (!types.includes('feedback') || covers(row.feedback_before, feedbackBefore)) && (!types.includes('lostFound') || covers(row.lost_found_before, lostFoundBefore)));
    if (!covered) return false;
    const { counts } = await runner.preview(criteria);
    return !counts.feedback && !counts.lostFound && !counts.visitors;
}

// Right after an archive by hand. The end is written down, because other settings later (a shorter keep time, another folder) are no new failure
async function endFailure(now = new Date()) {
    try {
        if (await doneByHand(settingsStore.read(), runner.readAutomationState(), now)) runner.writeAutomationState({ ...runner.readAutomationState(), failingSince: null });
    } catch (error) { console.debug(`Visitor archive: the end of the failure was not noted (${error.message})`); }
}

// What the archive page and the tile get as "automatic". folder: what folderTest.savedReport() finds, when the page asks for it. note() takes
// what the last look found, because the Dashboard would wake the drive every minute
async function read(now = new Date(), folder = null) {
    const { settings, problem: refused, status: stop } = settingsStore.forRun('nothing is archived');
    const problem = stop !== 409 && settingsStore.note().problem && refused; // a kiosk that never saved them has none, and nothing is wrong. 409: they are being saved just now
    const auto = settings.automatic, saved = runner.readAutomationState(), last = saved.lastAutomaticResult || {};
    let result = last, running = null, failingSince = saved.failingSince || null, unread = null;
    try {
        const row = last.runId ? await runner.getRunRow(last.runId) : null; // a run that was ended later tells its real end here
        if (row) result = await runner.describeRun(row, null, null);
        running = await runningNow();
        if (result.status === 'done' || await doneByHand(settings, saved, now)) failingSince = null;
    } catch (error) { unread = error; }
    const found = folder ? await folder : folderTest.lastSeen();
    // it was due while staff archived by hand, so it waits behind that one: no failure yet
    const behind = failingSince && !last.runId && last.at === failingSince && last.error === runner.ALREADY_RUNS;
    const overdue = dueLooks >= LOOKS && schedule.isDue(auto, saved, now), period = overdue ? Date.parse(schedule.periodKey(auto, saved, now)) : NaN;
    const [state, since, why] = problem ? ['unknown', null, problem]
        : !auto.enabled ? ['off', null, '']
            : running ? ['running', running.started_at, failingSince && !behind ? `Before that it did not work since ${timeOf(failingSince)}.` : '']
                : failingSince && !behind ? ['failed', failingSince, result.error || 'The records were not archived']
                    : saved.damaged ? ['unknown', null, 'The file with the last automatic archive could not be read, so it is not known how that one went. The next automatic archive writes the file again.']
                        : unread ? ['unknown', null, databaseWords(unread)]
                            : overdue ? ['overdue', Number.isNaN(period) ? null : period, runner.stuck() || 'The server has not begun it. Restart the kiosk server when it stays like this.']
                                : [found?.problem ? 'blocked' : 'waiting', null, found?.failed && !found.moved ? 'may not start' : '']; // failed: only its last test, and the folder can be repaired since
    return {
        enabled: auto.enabled,
        nextDueAt: isoOf(schedule.nextDueAt(auto, saved, now)),
        waitsForClock: Boolean(saved.waitsUntil), // the wait counts only while the PC runs, so nextDueAt is the earliest time
        lastAt: saved.lastAutomaticAt || null,
        lastResult: last.at ? { ...last, status: result.status, error: result.error } : null,
        failingSince: behind ? null : failingSince, state, since: isoOf(since), ...wordsOf(state, since, why)
    };
}

// For "Needs you", or null when nobody has to do anything. staffOnly: the reason can name a folder, so only somebody who may open the
// archive page gets it. It never throws, because the other alerts do not depend on it
async function note(mayOpen, { ask = read, ms = NOTE_MS } = {}) {
    let timer, one;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ enabled: true, state: 'unknown', ...wordsOf('unknown', null, 'The database did not answer.') }), ms); });
    try { one = await Promise.race([ask(), late]); } catch (error) {
        console.debug(`Visitor archive: the state of the automatic archive was not read (${error.message})`);
        one = { state: 'unknown', ...wordsOf('unknown', null, 'It could not be read.') };
    } finally { clearTimeout(timer); }
    const failing = one.state === 'running' && one.failingSince;
    if (!failing && !['failed', 'overdue', 'unknown', 'blocked'].includes(one.state)) return null;
    const title = one.state === 'unknown' ? `${NAME} could not be checked` : one.state === 'overdue' ? `${NAME} is overdue` : one.state === 'blocked' ? `${NAME} is not ready` : `${NAME} is not working`;
    const others = one.state === 'unknown' ? 'Tell a System Admin. Whether old visitor records are archived is not known.' : `Tell a System Admin. ${one.word}${one.state === 'blocked' ? ', ' : ' '}${one.note}. Old visitor records stay in the database until it works.`; // the row shows one line, and a tablet has no mouse for the rest
    return {
        title, text: mayOpen ? one.text : others, metric: one.word,
        action: mayOpen ? 'Press "Open" beside it in "Needs you" on this page.' : 'Tell a System Admin.', ...(mayOpen ? { open: 'page:visitor-archive' } : {})
    };
}

module.exports = { read, note, doneByHand, endFailure, looked, wordsOf, LOOKS };
// <Jun Kai end>
