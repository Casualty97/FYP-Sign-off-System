// Owner: Role 3, Jun Kai.
// Unit tests for the incident file when the saved feedback and the recorded journeys differ (backend/features/trace/bothSides.js,
// maintenance/impact.js, playback.js). Most go the whole way, from the rows of the two tables to the sentence that staff read
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const impact = require('../../backend/features/maintenance/impact');

const words = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceImpact.js'), 'utf8')}\nmaintenanceImpact;`, { filename: 'maintenanceImpact.js' });
const both = () => require('../../backend/features/trace/bothSides');

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-20T02:00:00.000Z'), END = T0 + HOUR, NOW = T0 + 3 * HOUR;
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const ctx = { test: false, short: (s) => Math.round(s / 60) + ' min', clock, at: (ms) => 'at ' + clock(ms) };
let id = 1000;
// a journey: saved with its feedback number unless the outcome says something else
const row = (t, outcome = 'saved', extra = {}) => ({ id: ++id, t, received_at: new Date(t), committed_at: outcome === 'saved' ? new Date(t + 46) : null, outcome, server: 'main',
    feedback_id: outcome === 'saved' ? id : null, line_ms: 5, gate_ms: 1, save_ms: 40, reply_ms: 4, email_state: null, ...extra });
// a saved feedback without a journey, as playback.load gives it
const alone = (t, extra = {}) => ({ id: ++id, t: Math.floor(t / SEC) * SEC, ...extra });
const outage = { detector: 'services', kind: 'down', subject: 'database' }, kiosk = { ...outage, subject: 'kiosk' };

// what the incident file says. saved: null when the saved feedback could not be read
function file(journeys, saved, { incident = {}, open = false, now = NOW, oldest = T0 - DAY, cut = null, savedCut = null, waiting = [], ...more } = {}) {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: open ? null : new Date(END).toISOString(), ...incident };
    const data = { journeys, saved: saved && { rows: saved, cut: savedCut }, journeysCut: cut, walks: [], snaps: [], health: [], incidents: [] };
    const r = impact.receipt(inc, data, impact.windowOf(inc, now), now, oldest, { missing: (from, to) => waiting.filter((t) => t >= from && t <= to).length, ...more });
    const met = words.during(r, ctx);
    return { r, lead: met.lead, all: [met.lead, ...met.lines, ...met.soft].join(' '), after: words.recovery(r, ctx).join(' ') };
}

test('one saved feedback without a journey counts as saved, and the file says that how it went is not known', () => {
    const one = file([], [alone(T0 + 5 * MIN)]);
    assert.equal(one.lead, '1 visitor sign off was saved while this incident was open.');
    assert.match(one.all, /How it went is not on record, so a failed sign off can be missing here too\./);
    const more = file([row(T0 + MIN), row(T0 + 2 * MIN), row(T0 + 3 * MIN, 'error', { committed_at: null })], [alone(T0 + 30 * MIN), alone(T0 + 31 * MIN)]);
    assert.equal(more.lead, '4 visitor sign offs were saved while this incident was open, of at least 5 that were sent.');
    assert.match(more.all, /How 2 of the saved ones went is not on record/);
    // the read begins 16 minutes earlier and goes on for an hour, and those are not of this time
    for (const saved of [[], [alone(T0 - MIN), alone(END + MIN)]]) assert.equal(file([], saved).lead, 'The records show no visitor sign off that came in or was saved while this incident was open.');
    // the emails and the slowest sign off are known of the ones on record only
    const rows = [row(T0 + MIN, 'saved', { email_state: 'sent' }), row(T0 + 2 * MIN, 'saved', { email_state: 'sent' })];
    assert.match(file(rows, [alone(T0 + 9 * MIN)]).all, /Thank you emails of the 2 on record as saved: 2 sent\. The slowest of the 2 on record as saved took 0\.1 s/);
    assert.match(file(rows.slice(1), [alone(T0 + 9 * MIN)]).all, /Thank you emails of the one on record as saved: 1 sent\. The one on record as saved took 0\.1 s/);
    // how the third one was answered is not known, so not "all" of them got an error
    const errors = [1, 2].map((n) => row(T0 + n * MIN, 'error', { feedback_id: n, committed_at: new Date(T0 + n * MIN + 46) }));
    assert.match(file(errors, []).all, /All the saved ones got an error/);
    assert.match(file(errors, [alone(T0 + 9 * MIN)]).all, /2 of the 2 on record as saved got an error/);
    assert.match(file(errors.slice(1), [alone(T0 + 9 * MIN)]).all, /\. The one on record as saved got an error/);
    for (const got of [file(errors, null), file(errors, [], { cut: T0 + 2 * MIN })]) assert.match(got.all, /2 of the saved ones got an error/);
    assert.match(file(rows, []).all, /Thank you emails: 2 sent\. The slowest saved sign off took 0\.1 s/);
});

test('a saved feedback has whole seconds, so one of the second in which the incident opened or ended is not counted as saved in it', () => {
    const at = (from, to = END) => ({ incident: { opened_at: new Date(from).toISOString(), resolved_at: new Date(to).toISOString() } });
    // the server was stopped right after a save: the feedback of 02:00:00 is there, its journey is lost, and the incident opened at 02:00:00.400
    const only = file([], [alone(T0)], at(T0 + 400));
    assert.equal(only.lead, 'No visitor sign off is known to be saved while this incident was open.');
    assert.match(only.all, /One sign off was saved in the second in which this incident opened, so it may have been saved just before it\./);
    assert.deepEqual([only.r.both.saved, only.r.both.sent, only.r.both.atStart, only.r.both.atEnd], [0, 0, 1, 0]);
    assert.match(words.during({ ...only.r, reopenedAt: only.r.from }, ctx).lines.join(' '), /in the second in which this incident reopened, so/);
    const more = file([row(T0 + MIN)], [alone(T0), alone(T0 + 5 * MIN)], at(T0 + 400));
    assert.equal(more.lead, 'At least 2 visitor sign offs were saved while this incident was open.');
    assert.match(more.all, /One more sign off was saved in the second in which this incident opened/);
    assert.match(file([row(T0 + MIN)], [alone(T0)], at(T0 + 400)).lead, /^At least 1 of 1 sign off sent/);
    const early = row(T0 - 20 * SEC, 'saved', { committed_at: new Date(T0 + 5 * SEC) });
    assert.match(file([early], [alone(T0)], at(T0 + 400)).lead, /^At least 1 visitor sign off that came in shortly before was saved/);
    // the same at the end, and both at once
    assert.match(file([], [alone(END)], at(T0, END + 400)).all, /^No visitor sign off is known .* in the second in which this incident ended, so it may have been saved just after it\./);
    assert.match(file([], [alone(T0), alone(END)], at(T0 + 400, END + 400)).all, /2 sign offs were saved in the second in which this incident opened or ended, so they may have been saved just before or after it\./);
    const blink = file([], [alone(T0)], at(T0 + 200, T0 + 700)).r.both;
    assert.deepEqual([blink.saved, blink.atStart, blink.atEnd], [0, 1, 0], 'an incident of half a second: it stands there once');
    // counted over its first day only: the end of that day is no end of the incident
    assert.deepEqual([[alone(T0 + DAY)]].map((saved) => file([], saved, { now: T0 + 3 * DAY, ...at(T0 + 400, T0 + 2 * DAY) }).r.both).map((b) => [b.saved, b.atEnd]), [[1, 0]]);
    // the whole second lies inside: it counts. An incident that is still open has no end yet
    assert.equal(file([], [alone(T0)], at(T0)).lead, '1 visitor sign off was saved while this incident was open.');
    assert.equal(file([], [alone(END - SEC)]).lead, '1 visitor sign off was saved while this incident was open.');
    assert.match(file([], [alone(NOW)], { open: true, now: NOW + 300 }).lead, /^1 visitor sign off was saved since/);
});

test('one saved in the hour after the end is named, and is not called the first that worked', () => {
    const one = file([], [alone(END + 12 * MIN)]);
    assert.match(one.after, /^A visitor sign off was saved 12 min after it ended \(03:12\)\. How it was answered is not on record, so it does not show whether the visitor got the answer\./);
    assert.equal(one.r.after.firstSignOff, null);
    // the newest one is read first, and one from before the end is not of this hour
    const three = file([], [alone(END + 30 * MIN), alone(END + 12 * MIN), alone(END - MIN)]);
    assert.deepEqual([three.r.after.alone, three.r.after.firstAlone.afterMs], [2, 12 * MIN]);
    const later = file([row(END + 20 * MIN)], [alone(END + 12 * MIN)]);
    assert.match(later.after, /^A visitor sign off was saved 20 min after it ended \(03:20\)\. 1 earlier sign off was saved too, but how it went is not on record\./);
    assert.match(file([row(END + 20 * MIN)], [alone(END + 22 * MIN)]).after, /^The first visitor sign off was saved 20 min after it ended/);
    assert.match(file([], []).after, /^The records show no saved visitor sign off in the hour after it ended\./);
    // the file says nothing while some sign offs of that hour wait in the memory of the server, unless one is seen as saved
    assert.doesNotMatch(file([], [], { waiting: [END + MIN] }).after, /sign off/);
    for (const rows of [[], [row(END + 20 * MIN)]]) assert.match(file(rows, [alone(END + 12 * MIN)], { waiting: [END + MIN] }).after, /^A visitor sign off was saved 12 min/);
    // a row has whole seconds, so one saved in the second of the end may have been the first one after it
    const closed = { incident: { resolved_at: new Date(END + 400).toISOString() } }, at = (t) => file([row(END + 5 * MIN)], [alone(t)], closed).after;
    assert.match(at(END + 900), /^A visitor sign off was saved 5 min after it ended/);
    assert.match(at(END - SEC), /^The first visitor sign off was saved 5 min after it ended/);
    const own = row(END + 100), ended = file([own, row(END + 5 * MIN)], [alone(END + 146, { id: own.feedback_id })], closed).after;
    assert.match(ended, /^The first visitor sign off was saved 5 min after it ended/, 'its own journey says that it was saved before the end');
    const last = file([row(END + HOUR - 2 * SEC, 'save_unknown')], [alone(END + HOUR - 300)], { incident: { resolved_at: new Date(END - 200).toISOString() } });
    assert.equal(last.r.after.pairs, 1, 'the last second of the hour counts');
    const failed = file([row(END + MIN, 'error'), row(END + 2 * MIN, 'save_unknown')], [alone(END + 12 * MIN)]).after;
    assert.match(failed, /whether the visitor got the answer\. 1 sign off failed in that time\. For 1 other sign off it is not known/);
});

test('the saved feedback cannot be read: half of the answer, said as half', () => {
    const half = file([row(T0 + MIN), row(T0 + 2 * MIN, 'error')], null);
    const only = 'The saved feedback of this time could not be read, so only the sign offs that the server knows of are counted: ';
    assert.equal(half.lead, only + 'at least 1 of 2 sign offs sent while this incident was open was saved.');
    assert.doesNotMatch(half.all, /Not all records/, 'said once');
    assert.match(file([], null).all, /Not all records of this time could be read, so there can be more saved sign offs than this file says\./);
    assert.equal(half.r.both, null, 'the page reads such a file again at the next opening');
    assert.equal(file([], null).lead, 'The records that could be read show no visitor sign off that came in or was saved while this incident was open.');
    assert.equal(file([row(T0 + MIN, 'error')], null).lead, only + 'the one sign off sent while this incident was open is not known to be saved.');
    assert.match(file([row(T0 + MIN)], null, { incident: { ...outage } }).all, /^(?!The saved feedback)/, 'one reason in front, not two');
    assert.match(file([], null).after, /^The records that could be read show no saved visitor sign off in the hour after it ended\. The saved feedback could not be read, so one can be missing here\./);
    assert.match(file([row(END + MIN)], null).after, /^A visitor sign off was saved 1 min after/);
    // not "no records": those that are there cannot tell how many were saved
    for (const opts of [{ oldest: NOW }, { now: T0 + 40 * DAY }]) assert.equal(file([row(T0 + MIN)], null, opts).lead, 'Some records of this time could not be read, so how many sign offs were saved is not known.');
});

test('the journeys cannot be read: no number and never "none", whatever the other read found', () => {
    for (const saved of [[], [alone(T0 + MIN), alone(END + MIN)], null]) {
        const got = file(null, saved);
        assert.equal(got.lead, 'The sign off records of this time could not be read.');
        assert.doesNotMatch(got.all + got.after, /\d visitor|records show|was saved|Not all records/);
    }
});

test('no journeys of that time (too old, from before, switched off, database down): how many were saved is still told', () => {
    const why = { old: [{ now: T0 + 40 * DAY }, 'The kiosk keeps the records of how sign offs went for 30 days.'], before: [{ oldest: NOW }, 'Those records do not go back to this time.'],
        off: [{ tracing: false }, 'Sign off timing is switched off (SIGNOFF_TRACE).'], database: [{ incident: outage }, ''] };
    for (const [name, [opts, reason]] of Object.entries(why)) {
        const two = file([], [alone(T0 + MIN), alone(T0 + 2 * MIN)], opts), none = file([], [], opts);
        const down = name === 'database' ? 'The database was down in this time, so only the sign offs that the server knows of are counted: ' : '';
        // a feedback that was deleted since is in no record any more
        assert.equal(two.lead, down + (down ? 'at' : 'At') + ' least 2 visitor sign offs were saved while this incident was open.', name);
        assert.ok(two.all.includes('How they went is not on record, so a failed sign off can be missing here too.' + (reason && ' ' + reason)), two.all);
        assert.equal(none.lead, down ? down + 'the records show no saved visitor sign off while this incident was open.' : 'The records show no saved visitor sign off while this incident was open.', name);
        assert.ok(none.all.includes('A failed sign off of this time can be missing in the records.' + (reason && ' ' + reason)), none.all);
        assert.match(none.all, /this does not show how many visitors were turned away/);
        assert.doesNotMatch(two.all, /because the database/, 'a fact beside it, and never the cause');
    }
    // the recording began inside the incident: the journeys that are there count, and the rest is not known
    const begins = file([row(T0 + 30 * MIN), row(T0 + 31 * MIN, 'error')], [alone(T0 + MIN)], { oldest: T0 + 30 * MIN });
    assert.equal(begins.lead, 'At least 2 visitor sign offs were saved while this incident was open, of at least 3 that were sent.');
    assert.match(file([row(T0 + 30 * MIN), row(T0 + 31 * MIN, 'error')], [], { oldest: T0 + 30 * MIN }).all, /^At least 1 .* of at least 2 that were sent\. A failed sign off of this time can be missing in the records\. Those/);
    // without its commit time a saved one counts by when it came in
    assert.match(file([row(T0 + 30 * MIN, 'saved', { committed_at: null })], [], { oldest: T0 + 30 * MIN }).lead, /^At least 1 visitor/);
    assert.match(file([row(T0 - 20 * SEC, 'saved', { committed_at: new Date(T0 + 5 * SEC) })], [], why.old[0]).lead, /^At least 1 visitor sign off that came in shortly before/);
    assert.match(file([], [alone(END + 5 * MIN)], why.old[0]).after, /^A visitor sign off was saved 5 min after it ended/);
});

test('what was saved while it was open counts by when it was saved, not by when it came in', () => {
    const [late, early] = [[END - 2 * MIN, END + MIN], [T0 - 20 * SEC, T0 + 5 * SEC]].map(([came, saved]) => row(came, 'saved', { committed_at: new Date(saved) })), one = [alone(T0 + 10 * MIN)];
    const after = file([late], one);
    assert.equal(after.lead, '1 visitor sign off was saved while this incident was open, of at least 2 that were sent.');
    assert.match(after.after, /^The first visitor sign off was saved 1 min after it ended/);
    assert.match(after.all, /1 sign off that came in then was saved only after this time\./);
    assert.doesNotMatch(after.all, /emails|took/, 'the first sentence does not count it, so nothing is said about it under it');
    assert.doesNotMatch(file([late], []).all, /only after/, 'the first sentence speaks of those that were sent');
    assert.equal(file([late], [], { oldest: T0 + MIN }).lead, 'No visitor sign off is known to be saved while this incident was open, of at least 1 that was sent.');
    assert.equal(file([early], one).lead, '2 visitor sign offs were saved while this incident was open.');
    assert.match(file([early, row(T0 + MIN, 'error')], one).lead, /^2 visitor .*, of at least 3 that were sent\.$/);
    // saved after it closed as well, so it is in neither number
    assert.equal(file([row(T0 - 20 * SEC, 'saved', { committed_at: new Date(END + MIN) })], one).r.both.early, 0);
});

test('the clock of MySQL can be ahead of the one of the server, and then a sign off still counts once', () => {
    const at = T0 + MIN, lead = (ahead, extra) => file([row(at, 'saved', { feedback_id: 5, ...extra })], [alone(at + ahead, { id: 5 })]).lead;
    for (const ahead of [0, 3 * SEC, 9 * MIN]) assert.equal(lead(ahead), '1 of 1 sign off sent while this incident was open was saved.');
    assert.match(lead(0, { committed_at: null }), /^1 of 1/, 'a journey without its commit time');
    assert.match(both().ALONE_SQL, /f\.created_at > t\.committed_at \+ INTERVAL 600 SECOND/);
});

test('one sign off that stands twice counts once, and two servers in the same ms or two times under one number stay two', async () => {
    const at = new Date(T0 + MIN), gone = { id: 1, server: 'main', received_at: at, feedback_id: null, outcome: 'client_gone' }, late = { ...gone, id: 2, feedback_id: 7, outcome: 'saved_late' };
    const ids = (rows) => both().onceEach(rows).map((r) => r.id);
    assert.deepEqual(ids([gone, late]), [2]);
    const list = await require('../../backend/features/trace/twinFeed').recent(5, { run: async (sql) => (sql.includes('feedback_id') ? [gone, late] : []), display: () => null });
    assert.deepEqual(list.traces.map((r) => r.id), [2], 'the list of recent feedback as well');
    assert.deepEqual(ids([{ ...gone, server: 'kiosk' }, late]), [1, 2]);
    assert.deepEqual(ids([{ ...gone, received_at: new Date(+at + 1) }, late]), [1, 2]);
    assert.deepEqual(ids([gone, { ...late, outcome: 'saved' }]), [1, 2]);
    assert.deepEqual(ids([{ ...gone, feedback_id: 9 }, late]), [1, 2]);
    // the numbers started over in the middle of the stretch: the same number twice is two sign offs
    const first = row(T0 + MIN, 'saved', { feedback_id: 7 });
    assert.equal(file([first], [alone(T0 + 40 * MIN, { id: 7 })]).lead, '2 visitor sign offs were saved while this incident was open.');
    // its journey was written between the two reads
    assert.equal(file([first], [alone(T0 + MIN, { id: 7 })]).lead, '1 of 1 sign off sent while this incident was open was saved.');
});

test('after a kiosk server incident, and after an outage whose end nobody saw, a saved one without a journey is told as no more than that', () => {
    const server = (journeys, saved, more) => file(journeys, saved, { incident: kiosk, ...more }).after, unseen = (journeys, saved) => file(journeys, saved, { incident: outage, endKnown: false }).after;
    assert.match(server([], [alone(END + MIN)]), /^1 sign off was saved in the hour after it ended, but through which server is not on record\./);
    assert.match(server([], [alone(END + 5 * SEC)], { now: END + 30 * SEC }), /^1 sign off was saved since it ended, but through/);
    assert.match(server([], []), /^The records show no sign off saved through the kiosk server and no new leaf on a wall screen in the hour after it ended\./);
    // a failed one went through it too, so the sentence before it only speaks of saved ones
    assert.match(server([row(END + MIN, 'error', { server: 'kiosk' })], []), /^The records show no sign off saved through the kiosk server and .* ended\. 1 sign off through the kiosk server failed in that time\./);
    assert.match(server([row(END + MIN, 'error', { server: 'kiosk' }), row(END + 2 * MIN, 'save_unknown', { server: 'kiosk' })], []), /^No sign off is known to be saved through the kiosk server or to have reached a wall screen .* ended\. 1 sign off through the kiosk server failed/);
    assert.match(server([], null), /^The records that could be read show no sign off saved through the kiosk server .* so one can be missing here\./);
    // one that is saved, of a server nobody knows, is not told as the proof that the kiosk server works again
    assert.doesNotMatch(server([], [alone(END + MIN)], { waiting: [END + MIN] }), /sign off/);
    assert.match(unseen([], [alone(END + 7 * MIN)]), /^1 visitor sign off was saved in the hour after the last failed check \(03:00\)\./);
    assert.match(unseen([row(END + 5 * MIN)], [alone(END + 7 * MIN)]), /^A visitor sign off was saved at 03:05,/);
    assert.match(unseen([], []), /^The records show no saved visitor sign off in the hour after the last failed check \(03:00\)\./);
    assert.match(unseen([], null), /^The records that could be read show no saved visitor .* \(03:00\)\. The saved feedback could not be read/);
});

test('after a kiosk server incident the one whose server is not known stands beside the ones of the main server', () => {
    const server = (journeys, saved) => file(journeys, saved, { incident: kiosk }).after;
    const three = [row(END + MIN), row(END + 2 * MIN)];
    assert.match(server(three, [alone(END + 3 * MIN)]), /^3 sign offs were saved in the hour after it ended: 2 through the main server, and for 1 the server is not on record\./);
    assert.match(server([row(END + MIN, 'error')], [alone(END + 3 * MIN)]), /^1 sign off was saved in the hour after it ended, but through which server is not on record\./, 'a failed one is no saved one');
    // the ones after the proof do not matter any more
    assert.equal(file([row(END + MIN), row(END + 2 * MIN, 'saved', { server: 'kiosk' }), row(END + 3 * MIN)], [], { incident: kiosk }).r.after.savedElsewhere, 1);
    assert.equal(file(three, []).r.after.savedElsewhere, 0, 'after another incident the main server is the proof');
});

test('two outages close together: the first sign off after the first one is named, and the time after the second one is not known', () => {
    const second = (from, to) => ({ ...outage, openedAt: from, closedAt: to });
    const after = (journeys, saved, incidents, health = [], more = {}) => {
        const inc = { ...outage, opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString() };
        const r = impact.receipt(inc, { journeys, saved: { rows: saved, cut: null }, walks: [], snaps: [], health, incidents }, impact.windowOf(inc, NOW), NOW, T0 - DAY, more);
        return { ...r.after, text: words.recovery(r, ctx).join(' ') };
    };
    const soon = row(END + 5 * SEC), late = alone(END + 38 * MIN), again = [second(END + 4 * MIN, END + 9 * MIN)];
    const got = after([soon, row(END + 20 * MIN)], [late], again);
    assert.equal(got.firstSignOff.afterMs, 5 * SEC + 46);
    assert.match(got.text, /^The first visitor sign off was saved 0 min after it ended/);
    assert.equal(got.alone, 0, 'the one after the second outage is not an earlier one');
    // one is known from before the second outage, with its record or without it
    for (const text of [got.text, after([], [alone(END + 3 * MIN)], again).text]) { assert.match(text, /visitor sign off was saved [03] min after it ended/); assert.doesNotMatch(text, /No saved sign off is known/); }
    // the second one shows as a round that found the database down as well, and one that is still open counts
    assert.equal(after([soon], [late], [], [{ key: 'database', status: 'down', t: END + 4 * MIN }]).firstSignOff.afterMs, 5 * SEC + 46);
    assert.equal(after([soon], [late], [second(END + 4 * MIN, null)]).firstSignOff.afterMs, 5 * SEC + 46);
    const when = (incidents, health = []) => { const down = after([], [], incidents, health).downAgain; return down && down.afterMs / MIN; }, round = (t, status = 'down', key = 'database') => ({ key, status, t });
    assert.deepEqual([when([second(END + 4 * MIN, null)]), when([], [round(END + 4 * MIN)]), when([], [round(END + 6 * MIN), round(END + 3 * MIN)])], [4, 4, 3]);
    // the round that found this outage, one of another service, one that passed, and an outage after the hour
    assert.deepEqual([when([], [round(END)]), when([], [round(END + MIN, 'down', 'kiosk')]), when([], [round(END + MIN, 'ok')]), when([second(END + 61 * MIN, null)], [round(END + 61 * MIN)])], [null, null, null, null]);
    assert.equal(after([row(END + 90 * MIN)], [], [second(END + 100 * MIN, null)]).firstSignOff, null);
    assert.equal(after([soon], [], [], [round(END - MIN), round(END)]).signOffsKnown, true, 'the rounds that found this outage are over at its end');
    // none before the second one: nothing after it is told as the proof for the first one
    const none = after([row(END + 20 * MIN)], [late], again);
    assert.deepEqual([none.signOffsKnown, none.firstSignOff, none.firstAlone], [false, null, null]);
    assert.match(none.text, /^No saved sign off is known from before the database was down again, 4 min after it ended \(03:04\)\. The visitor path check/);
    // the earliest of two later ones decides, and an outage that was over by then does not count
    assert.equal(after([], [], [second(END + 9 * MIN, END + 10 * MIN), ...again]).downAgain.afterMs, 4 * MIN);
    assert.equal(after([row(END + 20 * MIN)], [], [second(T0 - MIN, END - MIN)]).firstSignOff.afterMs, 20 * MIN + 46);
    assert.equal(after([row(END + 20 * MIN)], [], [{ ...second(END + 4 * MIN, END + 9 * MIN), subject: 'kiosk' }]).firstSignOff.afterMs, 20 * MIN + 46, 'only an outage of the database hides records');
    // an outage that came back was down only while it was open, so not in the time between
    assert.equal(after([soon], [], [{ ...second(END - 30 * MIN, END + 15 * MIN), spans: [[END - 30 * MIN, END - 20 * MIN], [END + 10 * MIN, END + 15 * MIN]] }]).firstSignOff.afterMs, 5 * SEC + 46);
    // it was still down at the end: nothing is known, as before
    const still = after([row(END + 20 * MIN)], [late], [second(END - MIN, END + 9 * MIN)]);
    assert.deepEqual([still.signOffsKnown, still.downAgain, still.firstSignOff, still.firstAlone], [false, null, null, null]);
    // one that this server could not write down yet counts up to the second outage only
    assert.equal(after([soon], [], again, [], { missing: (from, to) => [END + 6 * MIN].filter((t) => t >= from && t <= to).length }).signOffsKnown, true);
});

test('a kiosk whose records begin inside the incident: they are told of from there, and the file says since when', () => {
    const begins = file([row(T0 + 30 * MIN, 'saved', { email_state: 'sent' }), row(T0 + 31 * MIN, 'error'), row(T0 + 32 * MIN, 'daily_limit'), row(T0 + 33 * MIN, 'save_unknown')], [alone(T0 + MIN)], { oldest: T0 + 30 * MIN });
    assert.match(begins.all, /How one of the saved ones went is not on record, so a failed sign off can be missing here too\. Those records begin at 02:30\./);
    assert.doesNotMatch(begins.all, /do not go back/);
    for (const text of [/1 sign off failed:/, /1 sign off was stopped by the daily limit/, /For 1 sign off it is not known whether it was saved/, /Thank you emails of the one on record as saved: 1 sent\./]) assert.match(begins.all, text);
    // the hour after the end is on record as a whole
    assert.match(file([row(T0 + 30 * MIN), row(END + 20 * MIN)], [], { oldest: T0 + 30 * MIN }).after, /^The first visitor sign off was saved 20 min after it ended/);
    // the first record came after the end: nothing of this time, and that hour is not known as a whole either
    const later = file([row(END + 20 * MIN)], [], { oldest: END + 20 * MIN });
    assert.match(later.all, /Those records do not go back to this time\./);
    assert.deepEqual([later.r.since, later.r.after.signOffsKnown], [null, false]);
});

test('sign offs that wait in the memory of the server can be the saved ones, so nobody is counted twice', () => {
    const got = file([], [alone(T0 + MIN)], { waiting: [T0 + MIN, T0 + 2 * MIN] });
    assert.equal(got.lead, '1 visitor sign off was saved while this incident was open, of at least 2 that were sent.');
    assert.match(got.all, /At least 1 more sign off is not in the records, so this file cannot say whether it was saved\./);
    const same = file([], [alone(T0 + MIN)], { waiting: [T0 + MIN] });
    assert.equal(same.lead, '1 visitor sign off was saved while this incident was open.');
    assert.doesNotMatch(same.all, /not in the records/);
    // the saved one can be the waiting one, also when a save of that second has an unknown end
    assert.doesNotMatch(file([row(T0 + MIN, 'save_unknown')], [alone(T0 + MIN)], { waiting: [T0 + MIN] }).all, /more sign off/);
});

test('a save that nobody saw end and the feedback of that second are one sign off', () => {
    for (const outcome of ['save_unknown', 'error']) {
        const got = file([row(T0 + MIN, outcome)], [alone(T0 + MIN)]);
        assert.equal(got.lead, 'At least 1 visitor sign off was saved while this incident was open.', outcome);
        assert.match(got.all, outcome === 'error' ? /One of the saved ones can be the same sign off as one below that failed or is not known to be saved\./ : /One of the saved ones can be the same sign off as one below that is not known to be saved\./);
    }
    // since 27 Dec 2026 (in Singapore) an error counts as a failed one, so it is never one of the saved ones
    const day = Date.parse('2026-12-26T16:00:00.000Z'), pairsAt = (t, outcome) => both().stretch([row(t, outcome)], [alone(t)], t - MIN, t + MIN);
    assert.deepEqual([pairsAt(day - 1, 'error').pairs, pairsAt(day, 'error').pairs, pairsAt(day, 'error').sent, pairsAt(day, 'save_unknown').pairs], [1, 0, 2, 1]);
    const mixed = both().stretch([row(day, 'error'), row(day + SEC, 'save_unknown')], [alone(day)], day - MIN, day + MIN);
    assert.deepEqual([mixed.pairs, mixed.orFailed, pairsAt(day - 1, 'error').orFailed], [1, false, true], 'a failed one is only named when it can be the one');
    const far = both().stretch([row(day - 30 * MIN, 'error'), row(day + SEC, 'save_unknown')], [alone(day)], day - HOUR, day + MIN);
    assert.deepEqual([far.pairs, far.orFailed], [1, false], 'the older failed one is half an hour away');
    // without its step times such a save can have ended up to 16 minutes later. Half an hour later it is another one
    const gone = { line_ms: null, gate_ms: null, save_ms: null };
    assert.equal(file([row(T0 + MIN, 'client_gone', gone)], [alone(T0 + 9 * MIN)]).r.both.pairs, 1);
    // two clocks that are set by the network can be some seconds apart
    for (const [ahead, pairs] of [[-4, 1], [-7, 0], [4, 1], [7, 0], [9 * 60, 0]]) assert.equal(file([row(T0 + MIN, 'save_unknown')], [alone(T0 + MIN + ahead * SEC)]).r.both.pairs, pairs, ahead + ' s');
    // created_at has whole seconds. One feedback is one of two at most, and one with its number is another sign off
    const { recorded, ...sides } = file([row(T0 + MIN + 500, 'save_unknown')], [alone(T0 + MIN + 546)]).r.both;
    assert.equal(sides.pairs, 1);
    for (const value of [...Object.values(sides), ...Object.values(recorded)]) assert.ok(value === null || ['number', 'boolean'].includes(typeof value), 'the file of an incident gets counts and no rows');
    assert.equal(file([row(END - 250)], [alone(END + 5 * MIN)]).r.after.endSecond, false, 'its own journey says when');
    for (const list of [[T0 + MIN, T0 + 20 * MIN], [T0 + MIN]]) assert.equal(file([row(T0 + MIN, 'save_unknown'), row(T0 + MIN + 9, 'save_unknown')], list.map((t) => alone(t))).r.both.pairs, 1);
    assert.equal(file([row(T0 + MIN, 'save_unknown')], [alone(T0 + MIN), alone(T0 + MIN + 9)]).r.both.pairs, 1);
    assert.match(file([1, 2].map(() => row(T0 + MIN, 'save_unknown')), [alone(T0 + MIN), alone(T0 + MIN)]).all, /Up to 2 of the saved ones can be the same sign off/);
    assert.equal(file([row(T0 + MIN, 'error', { feedback_id: 5, committed_at: new Date(T0 + MIN + 46) })], [alone(T0 + MIN)]).r.both.pairs, 0);
    // the same in the hour after the end
    const after = (t, outcome = 'save_unknown', more) => file([row(END + 5 * MIN, outcome)], [alone(t)], more).after;
    assert.match(after(END + 5 * MIN), /For 1 sign off it is not known whether it was saved\. A sign off that is not known to be saved can be one of the saved ones\./);
    assert.match(after(END + 5 * MIN, 'error'), /1 sign off failed in that time\. A sign off that failed or/);
    assert.doesNotMatch(after(END + 5 * MIN, 'save_unknown', { incident: kiosk }), /can be one of the saved ones/, 'one of the main server is not named there');
    assert.doesNotMatch(after(END + 5 * MIN, 'save_unknown', { waiting: [END + 7 * MIN] }), /can be one of the saved ones/, 'and nobody is named while some wait');
    // one that failed after the first proof is not in this list, so it is not named as a saved one either
    const proof = END + 10 * MIN, past = file([row(proof), row(proof + SEC, 'error')], [alone(proof - SEC)]);
    assert.equal(past.r.after.pairs, 0);
    assert.doesNotMatch(past.after, /can be one of the saved ones/);
    assert.match(after(END + 7 * MIN), /For 1 other sign off it is not known whether it was saved\.(?! A sign)/);
    assert.match(file([row(T0 + MIN, 'client_gone', gone)], [alone(T0 + 31 * MIN)]).lead, /^At least 1 visitor .*, of at least 2 that were sent\.$/);
});

test('an open incident: how a sign off of the last minutes went can still be written down', () => {
    const now = T0 + 30 * MIN, says = (list, more) => file([], list.map((ms) => alone(now - ms)), { open: true, now, ...more }).all;
    assert.match(says([5 * SEC]), /^1 visitor sign off was saved since this incident opened\. It was saved in the last 16 minutes, so how it went can still be written down\./);
    assert.doesNotMatch(says([5 * SEC]), /not on record/);
    assert.match(says([5 * SEC, 20 * MIN]), /One of the saved ones was saved in the last 16 minutes, so how it went can still be written down\. How one of the saved ones went is not on record/);
    assert.match(says([17 * MIN]), /How it went is not on record/);
    assert.match(says([5 * SEC], { tracing: false }), /How it went is not on record.*switched off/);
    assert.equal(both().STILL_MS, 16 * MIN, 'the words name this number');
});

test('one that came in shortly before the incident and was saved in it is told, and is not one of those sent in it', () => {
    const early = row(T0 - 20 * SEC, 'saved', { committed_at: new Date(T0 + 5 * SEC) });
    assert.equal(file([early], []).lead, '1 visitor sign off that came in shortly before was saved while this incident was open.');
    const two = file([early, row(T0 + MIN)], []);
    assert.deepEqual([two.lead, two.r.both.early], ['1 of 1 sign off sent while this incident was open was saved.', 1]);
    assert.match(file([row(T0 - 20 * SEC)], []).lead, /^The records show no visitor sign off that came in or was saved/);
    // one that came in before and failed in it is not named, and nothing is said about failed ones
    assert.equal(file([row(T0 - 20 * SEC, 'error', { save_ms: 50 * SEC })], []).lead, 'The records show no visitor sign off that came in or was saved while this incident was open.');
    // the journeys tell of it without the saved side as well
    const half = file([early], null);
    assert.equal(half.lead, 'The saved feedback of this time could not be read, so only the sign offs that the server knows of are counted: at least 1 visitor sign off that came in shortly before was saved while this incident was open.');
    assert.equal(half.r.during.early, 1);
});

test('the emails and the slowest one are of the same saved ones as the first sentence', () => {
    const slow = row(T0 - 20 * SEC, 'saved', { committed_at: new Date(T0 + 5 * SEC), save_ms: 25 * SEC, email_state: 'failed' });
    const own = [row(T0 + MIN, 'saved', { email_state: 'sent' }), row(T0 + 2 * MIN, 'saved', { email_state: 'sent' })];
    const four = file([slow, ...own], [alone(T0 + 9 * MIN)]);
    assert.match(four.all, /^4 visitor sign offs were saved while this incident was open\. .* Thank you emails of the 3 on record as saved: 2 sent, 1 failed\. The slowest of the 3 on record as saved took 25\.0 s/);
    // sent then: only those that came in then, so the slowest is of them too
    const two = file([slow, ...own], []);
    assert.match(two.all, /^2 of 2 sign offs sent .* The slowest saved sign off that came in then took 0\.1 s/);
    assert.match(file([slow, ...own], null).all, /at least 2 of 2 sign offs sent .* The slowest saved sign off that came in then took 0\.1 s/);
    // only one that came in before: its own email and time stand under it
    assert.match(file([slow], []).all, /^1 visitor sign off that came in shortly before was saved .* Thank you emails: 0 sent, 1 failed\. The slowest saved sign off took 25\.0 s/);
    const late = { committed_at: new Date(T0 + 5 * SEC), feedback_id: 77 };
    assert.match(file([row(T0 - 20 * SEC, 'error', late)], []).all, /\. It got an error as the answer after the save/);
    assert.match(file([row(T0 - 90 * SEC, 'saved_late', late)], [alone(T0 + MIN)]).all, /1 sign off was saved late/);
});

test('a read that reached its limit says "At least", and one that did not get to this time says nothing', () => {
    const rows = [row(T0 + MIN)], one = [alone(T0 + 30 * MIN)];
    assert.match(file(rows, one, { cut: T0 + MIN }).all, /^At least 2 visitor.* Not all records of this time could be read/);
    assert.match(file(rows, one, { savedCut: T0 + 30 * MIN }).lead, /^At least 2 visitor/, 'the saved side is read from its newest end');
    assert.match(file(rows, [], { savedCut: T0 + 30 * MIN }).lead, /^At least 1 of 1/);
    const failed = [row(T0 + MIN, 'error')], unsaved = 'o visitor sign off is known to be saved while this incident was open, of at least 1 that was sent.';
    assert.equal(file(failed, [], { savedCut: T0 + 30 * MIN }).lead, 'N' + unsaved);
    assert.ok(file(failed, null, { cut: T0 + MIN }).lead.endsWith('are counted: n' + unsaved), 'both sides at once');
    assert.equal(file(failed, []).lead, '0 of 1 sign off sent while this incident was open were saved.', 'both sides were read');
    const early = row(T0 - 20 * SEC, 'saved', { committed_at: new Date(T0 + 5 * SEC) });
    assert.match(file([early], [], { savedCut: T0 + 30 * MIN }).lead, /^At least 1 visitor sign off that came in shortly before/);
    assert.match(file(rows, one, { savedCut: T0 - MIN }).lead, /^2 visitor/);
    assert.equal(file(rows, [], { savedCut: END + MIN }).r.both, null, 'a read that never got to this time is no read of it');
    const none = file([], [], { savedCut: T0 + 30 * MIN });
    assert.match(none.lead, /^The records that could be read show no visitor sign off that came in or was saved/);
    assert.match(none.all, /Not all records of this time could be read/);
    assert.equal(file([row(T0 - MIN)], [], { cut: T0 - MIN }).lead, 'The sign off records of this time could not be read.');
    for (const said of [file([], [], { savedCut: END + MIN }).lead, file([], [], { savedCut: END + MIN }).after]) assert.match(said, /^The records that could be read show no/);
    assert.match(file(rows, one, { cut: T0 + MIN, oldest: NOW }).lead, /^At least 2 visitor/, 'also for a time from before the recording');
});

test('test data and the test sign off of the path check are no visitors, and a full read says how far back it got', async () => {
    const asked = [], answer = (meta) => ({ id: ++id, created_at: new Date(T0 + MIN), meta }), run = (rows) => async (sql, params) => { asked.push(params); return rows; };
    const got = await both().savedAlone(T0 + 400, END, run([answer('visitor'), answer('none'), answer('check')]));
    assert.deepEqual([got.rows.length, got.cut], [1, null]);
    assert.deepEqual(asked[0].slice(0, 2), [new Date(T0), new Date(END)], 'created_at has whole seconds');
    const full = await both().savedAlone(T0, END, run(Array.from({ length: asked[0][2] }, () => answer('none'))));
    assert.deepEqual([full.rows.length, full.cut], [0, T0 + MIN]);
});

test('when the oldest record cannot be read, the file does not say how far the records go back', async () => {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString() };
    const load = async () => ({ journeys: [row(T0 + MIN)], saved: { rows: [], cut: null }, journeysCut: null, walks: [], health: [], snaps: [], incidents: [] });
    const r = await impact.forIncident(inc, { load, oldest: async () => { throw new Error('gone'); }, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: NOW, timing: null });
    const met = words.during(r, ctx), all = [met.lead, ...met.lines].join(' ');
    assert.equal(r.visitors, 'unread', 'the page reads such a file again at the next opening');
    assert.match(all, /^At least 1 visitor sign off was saved .* can be missing in the records\. Whether/);
    assert.doesNotMatch(all, /go back/);
});

test('an email that staff sent later is read from the saved feedback, and one that cannot be read is not taken for none', async () => {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString() };
    const told = async (saved, emails) => {
        const rows = [{ ...row(T0 + MIN), outcome: 'error', email_state: null }, { ...row(END + MIN), email_state: 'failed' }], asked = [];
        const load = async () => ({ journeys: rows, saved, journeysCut: null, walks: [], health: [], snaps: [], incidents: [] });
        const r = await impact.forIncident(inc, { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: NOW, timing: null, emails: async (list) => { asked.push(list.length); await emails(list); } });
        return [words.during(r, ctx).lines.join(' '), words.recovery(r, ctx).join(' '), asked];
    };
    const read = { rows: [], cut: null }, kept = (created, sent) => (list) => require('../../backend/features/trace/findSignOffs').sentLater(list, async (sql, ids) => { assert.match(sql, /FROM feedback WHERE id IN/); return ids.map((id) => ({ id, created_at: created(id), email_sent_at: sent })); });
    const own = (list) => kept((id) => new Date(list.find((r) => r.feedback_id === id).t), new Date(NOW))(list);
    const sent = await told(read, own);
    assert.match(sent[0], /after the save\. Its thank you email went out later\./);
    assert.match(sent[1], /and the thank you email failed at first and went out later\./);
    assert.deepEqual(sent[2], [2]);
    const none = await told(read, (list) => kept((id) => new Date(list.find((r) => r.feedback_id === id).t), null)(list));
    assert.match(none[0], /No thank you email is recorded for it,/);
    assert.match(none[1], /, but the thank you email failed\./);
    // the number was given again, the table did not answer, and it did not answer a moment ago
    for (const [saved, emails, count] of [[read, kept(() => new Date(T0 + 3 * DAY), new Date(NOW)), [2]], [read, async () => { throw new Error('down'); }, [2]], [null, own, []]]) {
        const unread = await told(saved, emails);
        assert.match(unread[0], /Whether a thank you email went out later is not known,/);
        assert.match(unread[1], saved ? /, but the thank you email failed\./ : /./);
        assert.deepEqual(unread[2], count);
    }
    // the incident file of the page asks the saved feedback by itself
    const playback = require('../../backend/features/maintenance/playback'), find = require('../../backend/features/trace/findSignOffs'), kept1 = [playback.load, find.sentLater], asked = [];
    try {
        playback.load = async () => ({ journeys: [], saved: read, journeysCut: null, walks: [], health: [], snaps: [], incidents: [] });
        find.sentLater = async (rows, run) => { asked.push([rows, run === require('../../backend/features/trace/twinFeed').savedQuery]); };
        assert.ok(await impact.forIncident(inc, { oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: NOW, timing: null }));
    } finally { [playback.load, find.sentLater] = kept1; }
    assert.deepEqual(asked, [[[], true]]);
});

test('the saved feedback is asked for once when it does not answer, and a busy hour does not ask for it twice', async () => {
    const inc = (hours) => ({ detector: 'hardware', kind: 'cpu', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + hours * HOUR).toISOString() });
    const asked = async (incident, saved, journeysCut = null) => {
        const calls = [];
        const load = async (from, to, readers) => { calls.push(readers.saved === require('../../backend/features/trace/twinFeed').savedAlone); return { journeys: [], journeysCut, walks: [], health: [], snaps: [], incidents: [], ...(readers.saved ? { saved } : {}) }; };
        const r = await impact.forIncident(incident, { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: T0 + 5 * DAY, timing: null });
        return [calls, r.both === null, r.after.alone];
    };
    assert.deepEqual(await asked(inc(48), { rows: [], cut: null }), [[true, true], false, 0]);
    assert.deepEqual(await asked(inc(48), null), [[true, false], true, null]);
    assert.deepEqual(await asked(inc(1), { rows: [], cut: null }, T0 + MIN), [[true, false], false, 0]);
    assert.deepEqual(await asked(inc(1), { rows: [], cut: null }), [[true], false, 0]);
});

test('an incident longer than a day reads the saved feedback of the hour after its end apart', async () => {
    const end = T0 + 2 * DAY, inc = { detector: 'hardware', kind: 'cpu', opened_at: new Date(T0).toISOString(), resolved_at: new Date(end).toISOString() };
    const list = [alone(T0 + MIN), alone(end + 5 * MIN)], load = (fails) => async (from, to) => ({ journeys: [], journeysCut: null, walks: [], health: [], snaps: [], incidents: [],
        saved: fails(from) ? null : { rows: list.filter((f) => f.t >= from && f.t <= to), cut: null } });
    const read = (fails) => impact.forIncident(inc, { load: load(fails), oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: end + 2 * HOUR, timing: null });
    const whole = await read(() => false);
    assert.equal(whole.both.saved, 1);
    assert.match(words.recovery(whole, ctx)[0], /^A visitor sign off was saved 5 min after it ended/);
    const half = await read((from) => from > T0 + DAY);
    assert.equal(half.both.saved, 1);
    assert.match(words.recovery(half, ctx)[0], /^The records that could be read show no saved/);
});
// <Jun Kai end>
