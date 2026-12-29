// Owner: Role 3, Jun Kai.
// Unit tests for the sign offs behind the tries of an incident (backend/features/trace/visitors.js, maintenance/impact.js) and
// their words (frontend/admin/js/maintenanceImpact.js): a visitor who taps Submit five times is one sign off, and when that is
// not sure the file says "at most". Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const impact = require('../../backend/features/maintenance/impact');
const { tally, savedLater, each, addVisits } = require('../../backend/features/trace/visitors');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceImpact.js'), 'utf8') + '\nthis.words = maintenanceImpact;', context);
const { words } = context;

const SEC = 1000, MIN = 60 * SEC, DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-29T02:00:00.000Z'), END = T0 + 30 * MIN, NOW = T0 + 5 * 60 * MIN;
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const ctx = { test: false, clock, at: (ms) => 'at ' + clock(ms), short: (s) => (s < 60 ? Math.round(s) + ' s' : Math.round(s / 60) + ' min') };
let id = 0;
// one try. visit: the number of its sign off, null when it has none
const row = (t, visit, outcome = 'error', extra = {}) => ({ id: ++id, t, visit, received_at: new Date(t), committed_at: outcome === 'saved' ? new Date(t + 46) : null, outcome, server: 'main',
    feedback_id: outcome === 'saved' ? id : null, line_ms: 5, gate_ms: 1, save_ms: 40, reply_ms: 4, email_state: null, ...extra });
const rows = (visit, ...outcomes) => outcomes.map((outcome) => row(T0 + (++id % 25 + 1) * MIN, visit, outcome));
const alone = (t) => ({ id: ++id, t: Math.floor(t / SEC) * SEC });
function file(journeys, { saved = [], incident = {}, cut = null, waiting = [], ...more } = {}) {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString(), ...incident };
    const data = { journeys: journeys.sort((a, b) => a.t - b.t), saved: { rows: saved, cut: null }, journeysCut: cut, walks: [], snaps: [], health: [], incidents: [] };
    const r = impact.receipt(inc, data, impact.windowOf(inc, NOW, more.episodeAt), NOW, T0 - DAY, { missing: (from, to) => waiting.filter((t) => t >= from && t <= to).length });
    const met = words.during(r, ctx);
    return { r, lead: met.lead, all: [met.lead, ...met.lines].join(' '), after: words.recovery(r, ctx).join(' ') };
}
const F = 'error', S = 'saved', U = 'save_unknown';
const five = (visit, last) => rows(visit, F, F, F, F, last);

test('3 visitors who tapped 15 times are 3 sign offs, and the file says how many of them were saved', () => {
    const got = file([...five('a-1', S), ...five('a-2', S), ...five('a-3', F)]);
    assert.equal(got.lead, '2 of 3 sign offs sent while this incident was open were saved (15 tries).');
    assert.match(got.all, / 13 tries failed: /);
    assert.equal(file(five('a-1', F)).lead, '0 of 1 sign off sent while this incident was open were saved (5 tries).');
    assert.equal(file(five('a-1', S)).lead, '1 of 1 sign off sent while this incident was open was saved (5 tries).');
    assert.equal(file(five('a-1', U)).lead, 'The one sign off sent while this incident was open is not known to be saved (5 tries).');
    assert.equal(file([...five('a-1', U), ...five('a-2', F)]).lead, 'None of the 2 sign offs sent while this incident was open is known to be saved (10 tries).');
    assert.match(file([...five('a-1', U), ...rows('a-2', 'daily_limit', 'daily_limit')]).all, / For 1 try it is not known whether .* 4 tries failed: .* 2 tries were stopped by the daily limit/);
});

test('one try each: the words stay as they were', () => {
    const got = file([...rows('a-1', S), ...rows('a-2', F), ...rows('a-3', S)]);
    assert.equal(got.lead, '2 of 3 sign offs sent while this incident was open were saved.');
    assert.match(got.all, / 1 sign off failed: /);
    // saved ones are sign offs of their own, also from before the numbers
    assert.equal(file([...rows(null, S), ...rows(null, S)]).lead, '2 of 2 sign offs sent while this incident was open were saved.');
    assert.equal(file(rows(null, F)).lead, '0 of 1 sign off sent while this incident was open were saved.');
});

test('when the same visitor can stand behind two numbers the file says "at most"', () => {
    const most = (n, ...given) => assert.match(file(given.flat()).lead, new RegExp(`^(At least )?\\d+ of ${given.flat().length} tries sent while this incident was open (was|were) saved \\(at most ${n} visitors\\)\\.$`));
    most(15, rows(null, ...Array(15).fill(F)));                // from before the numbers, or a list that was full
    most(3, five('a-1', F), rows('a-2', F), rows(null, F));
    most(2, five('a-1', F), rows('a-2?', S));                  // a corrected email, or the next one of a family
    most(2, five('a-1', F), rows('b-1', S));                   // after a restart, or on the other server
    most(2, five('a-1', F), rows(null, S));
    // all saved: each of them is a sign off, whatever its number says
    assert.equal(file([...five('a-1', S), ...rows('a-2?', F, S), ...rows('b-1', S), ...rows(null, S)]).lead, '4 of 4 sign offs sent while this incident was open were saved (9 tries).');
    // one visitor alone is one, also with a number that is not sure
    assert.equal(file(five('a-7?', F)).lead, '0 of 1 sign off sent while this incident was open were saved (5 tries).');
});

test('two saved ones with one number are two sign offs', () => {
    assert.deepEqual(tally(rows('a-1', S, S, F)), { tries: 3, signOffs: 2, sure: true });
    assert.deepEqual([tally([]), each(tally([]))], [{ tries: 0, signOffs: 0, sure: true }, true]);
});

test('a saved one without a row, or a try in the memory of the server, can be of the same visitor', () => {
    const got = file(five('a-1', F), { saved: [alone(T0 + 29 * MIN)] });
    assert.equal(got.lead, '1 visitor sign off was saved while this incident was open, in at least 6 tries.');
    // of the second in which it opened: in no count, and it can be the retry
    assert.equal(file([row(T0 + MIN, 'a-1')], { saved: [{ id: 9000, t: T0 - 500 }], incident: { opened_at: new Date(T0 - 100).toISOString() } }).r.during.tries.sure, false);
    assert.equal(file([row(T0 + MIN, 'a-1')], { saved: [{ id: 9001, t: END }], incident: { resolved_at: new Date(END + 300).toISOString() } }).r.during.tries.sure, false, 'the second in which it ended');
    assert.equal(file(five('a-1', F), { waiting: [T0 + MIN] }).lead, 'None of the 6 tries sent while this incident was open is known to be saved (at most 2 visitors).');
    assert.match(file(five('a-1', F), { waiting: [T0 + MIN] }).all, / 1 try is not in the records, /);
    assert.equal(file([], { waiting: [T0 + MIN] }).lead, 'The one sign off sent while this incident was open is not known to be saved.');
});

test('a read that reached its limit counts tries, and says nothing about the most there can be', () => {
    assert.equal(file([...five('a-1', S), ...five('a-2', F)], { cut: END - MIN }).lead, 'At least 1 of 10 tries sent while this incident was open was saved.');
    assert.equal(file([...rows('a-1', S), ...rows('a-2', F)], { cut: END - MIN }).lead, 'At least 1 of 2 sign offs sent while this incident was open was saved.');
});

test('the tries that failed just before it opened are told, up to the last saved one', () => {
    const before = [row(T0 - 5 * MIN, 'a-1', F), row(T0 - 4 * MIN, 'a-2', S), row(T0 - 9 * SEC, 'a-3', F), row(T0 - 4 * SEC, 'a-4', F)];
    assert.match(file([...before, ...five('a-3', F)]).all, / 2 more tries failed in the 9 s before it opened\./);
    assert.match(file([...before, ...rows('a-5', S)]).all, / 2 more sign offs failed in the 9 s before it opened\./);
    const quiet = file(before);
    assert.match(quiet.lead, /^The records show no visitor sign off /);
    assert.match(quiet.all, / 2 sign offs failed in the 9 s before it opened\./);
    assert.match(file([row(T0 - 300, 'a-1', F)]).all, / 1 sign off failed in the second before it opened\./);
    assert.match(file([row(T0 - 30 * SEC, 'a-1', F), row(T0 - 20 * SEC, 'a-1', U)]).all, / 2 tries sent in the 30 s before it opened are not known to be saved\./);
    assert.match(file([row(T0 - 30 * SEC, 'a-1', U)]).all, / 1 sign off sent in the 30 s before it opened is not known to be saved\./);
    assert.match(file([row(T0 + 9 * MIN, 'a-1', F)], { episodeAt: T0 + 10 * MIN }).all, / 1 sign off failed in the 60 s before it reopened\.| 1 sign off failed in the 1 min before it reopened\./);
    // saved in between, also without a row or later than it came in, the daily limit, and one from long before
    assert.equal(file([row(T0 - 9 * SEC, 'a-1', F)], { saved: [alone(T0 - 5 * SEC)] }).r.before, null);
    assert.equal(file([row(T0 - 60 * SEC, 'a-2', S, { committed_at: new Date(T0 - 5 * SEC) }), row(T0 - 9 * SEC, 'a-1', F)]).r.before, null);
    assert.equal(file([row(T0 - 9 * SEC, 'a-1', 'daily_limit')]).r.before, null);
    assert.equal(file([row(T0 - 17 * MIN, 'a-1', F)]).r.before, null);
    // a sign off of the incident without a row can be the retry of the lost one, and it is no save from before it opened
    const later = file([row(T0 - 9 * SEC, 'a-1', F), row(T0 + MIN, 'a-2', F)], { saved: [alone(T0 + 10 * MIN)] });
    assert.deepEqual([later.r.before.failed, later.r.before.each], [1, false]);
    assert.match(later.all, / 1 more try failed in the 9 s before it opened\./);
    // nothing on record of the incident itself, because the database was down: nothing is said about the seconds before it either
    const down = file([row(T0 - 9 * SEC, 'a-1', F)], { incident: { detector: 'services', kind: 'down', subject: 'database' } }).r;
    assert.deepEqual([down.visitors, down.before], ['unrecorded', null]);
    // one that came in before and was saved in it is no loss, and does not hide the failed one
    assert.equal(file([row(T0 - 60 * SEC, 'a-2', S, { committed_at: new Date(T0 + 5 * SEC) }), row(T0 - 9 * SEC, 'a-1', F)]).r.before.failed, 1);
});

test('after the end: the failed tries of the visitor who got through are no sign offs that failed', () => {
    const at = (min, visit, outcome) => row(END + min * MIN, visit, outcome);
    assert.match(file([at(1, 'a-1', F), at(2, 'a-1', F), at(3, 'a-1', S)]).after, /^The first visitor sign off was saved 3 min after it ended .*\. 2 tries failed before it\./);
    assert.match(file([at(1, 'a-1', F), at(2, 'a-2', F), at(3, 'a-3', S)]).after, / 2 sign offs failed before it\./);
    assert.match(file([at(1, 'a-1', F), at(2, 'a-1', U)]).after, / 1 try failed in that time\. For 1 try it is not known /);
    assert.match(file([at(1, 'a-1', F), at(2, 'a-2', F)]).after, / 2 sign offs failed in that time\./);
    assert.match(file([at(1, 'a-1', U), at(3, 'a-1', S)]).after, / For 1 earlier try it is not known /);
    // the limit is no fault and changes no word
    assert.match(file([at(1, 'a-1', F), at(2, 'b-1', 'daily_limit'), at(3, 'a-3', S)]).after, / 1 sign off failed before it\./);
    const kiosk = { detector: 'services', kind: 'down', subject: 'kiosk' }, through = (r) => Object.assign(r, { server: 'kiosk' });
    assert.match(file([at(1, 'a-1', F), at(3, 'a-1', S)].map(through), { incident: kiosk }).after, / 1 try through the kiosk server failed before it\./);
    assert.match(file([row(T0 + MIN, 'a-1', F), at(3, 'a-1', S)].map(through), { incident: kiosk }).after, /^The first sign off through the kiosk server was saved 3 min after it ended \(02:33\) by a visitor who had failed while it was open\./);
    assert.match(file([at(1, 'a-1', F), at(2, 'a-1', F)].map(through), { incident: kiosk }).after, / 2 tries through the kiosk server failed in that time\./);
});

test('visitors who failed while it was open and were saved after its end are told in the first sentence', () => {
    const later = (min, visit, outcome = S, extra = {}) => row(END + min * MIN, visit, outcome, extra), ends = (journeys, more) => file(journeys, more).lead.split(' while this incident was open ')[1];
    const three = () => [...five('a-1', F), ...five('a-2', F), ...five('a-3', F)];
    // none of the 15 tries was saved, and all three visitors were seconds later
    const all = file([...three(), later(0.1, 'a-1'), later(0.2, 'a-2'), later(0.3, 'a-3')]);
    assert.equal(all.lead, '0 of 3 sign offs sent while this incident was open were saved, but 3 got through in the hour after it ended (15 tries).');
    assert.match(all.after, /^The first visitor sign off was saved 6 s after it ended \(02:30\) by a visitor who had failed while it was open\./);
    assert.equal(ends([...five('a-1', S), ...five('a-2', F), later(2, 'a-2')]), 'was saved, and 1 more got through in the hour after it ended (10 tries).');
    assert.equal(ends([...five('a-1', F), later(2, 'a-1')]), 'were saved, but it got through in the hour after it ended (5 tries).');
    assert.equal(ends([...rows('a-1', F), later(2, 'a-1')]), 'were saved, but it got through in the hour after it ended.');
    assert.equal(ends([...five('a-1', U), later(2, 'a-1')]), 'is not known to be saved, but it got through in the hour after it ended (5 tries).');
    assert.equal(ends([...five('a-1', U), ...five('a-2', F), later(2, 'a-1')]), 'is known to be saved, but 1 got through in the hour after it ended (10 tries).');
    // another visitor after the end, one who was saved while it was open, and one more than an hour later change nothing
    for (const other of [later(2, 'a-9'), later(2, 'a-1', F), later(61, 'a-1')]) assert.equal(ends([...five('a-1', F), other]), 'were saved (5 tries).');
    assert.equal(ends([...five('a-1', S), later(2, 'a-1')]), 'was saved (5 tries).');
    assert.doesNotMatch(file([...five('a-1', F), later(2, 'a-9')]).after, /had failed while/);
    assert.match(file([...five('a-1', F), later(2, 'a-1', S, { email_state: 'sent' })]).after, / by a visitor who had failed while it was open, and the thank you email was sent\./);
});

test('one that can be such a visitor is told as "at most", and nothing is told when nobody knows', () => {
    const later = (min, visit, outcome = S) => row(END + min * MIN, visit, outcome), ends = (journeys, more) => file(journeys, more).lead.split(' while this incident was open ')[1];
    // a corrected email, no number, after a restart, on the other server, a try that nobody could check
    for (const maybe of [later(2, 'a-9?'), later(2, null), later(2, 'b-1'), later(2, 'a-9', U)]) assert.equal(ends([...five('a-1', F), ...five('a-2', F), maybe]), 'were saved, and at most 1 got through in the hour after it ended (10 tries).');
    // never more than there are left: one of the two is sure, and three can be the other one
    assert.equal(ends([...five('a-1', F), ...five('a-2', F), later(1, 'a-1'), later(2, 'a-7?'), later(3, 'a-8?'), later(4, null)]), 'were saved, but 1 to 2 got through in the hour after it ended (10 tries).');
    // two starts of the server in the incident: another number of one of them can be the visitor of the other
    assert.equal(ends([...five('a-1', F), ...five('b-1', F), later(2, 'b-9')]), 'were saved, and at most 1 of the visitors got through in the hour after it ended (at most 2 visitors).');
    // the same number is counted once, and one that came in while it was open is one of the first count
    assert.equal(ends([...five('a-1', F), ...five('a-2?', F), later(2, 'a-2?')]), 'were saved, but 1 of the visitors got through in the hour after it ended (at most 2 visitors).');
    assert.equal(ends([...five('a-1', F), row(END - SEC, 'a-2?', S, { committed_at: new Date(END + 5 * SEC) })]), 'was saved (at most 2 visitors).');
    // saved without a row, also in the second in which it ended
    assert.equal(ends(five('a-1', F), { saved: [alone(END + 5 * MIN)] }), 'were saved, and at most 1 got through in the hour after it ended (5 tries).');
    assert.match(ends(five('a-1', F), { saved: [{ id: 9002, t: END }], incident: { resolved_at: new Date(END + 300).toISOString() } }), /^were saved, and at most 1 of the visitors got through in the hour after it ended \(/);
    // tries without a number, or still in the memory of the server: each saved one can be of one of them
    assert.equal(ends([...rows(null, F, F), later(2, 'a-9')]), 'were saved, and at most 1 of the visitors got through in the hour after it ended (at most 2 visitors).');
    assert.equal(ends([...five('a-1', F), later(2, 'a-9')], { waiting: [T0 + MIN] }), 'is known to be saved, and at most 1 of the visitors got through in the hour after it ended (at most 2 visitors).');
    assert.equal(ends([...five('a-1', F), ...five('b-1', F), later(2, 'a-1'), later(3, 'b-1')]), 'were saved, but 2 of the visitors got through in the hour after it ended (at most 2 visitors).');
    // a saved one without a number is no try that waits for its save
    assert.equal(ends([...five('a-1', F), ...rows(null, S), later(2, 'a-9')]), 'was saved (at most 2 visitors).');
    // the list of the incident was cut: nothing is said about the ones in it
    assert.equal(ends([...five('a-1', S), ...five('a-2', F), later(2, 'a-2')], { cut: END - MIN }), 'was saved.');
    // a row of the hour after is missing: only the sure ones, as "at least"
    const lost = { waiting: [END + 30 * MIN] };
    assert.equal(ends([...five('a-1', F), ...five('a-2', F), later(2, 'a-1')], lost), 'were saved, but at least 1 got through in the hour after it ended (10 tries).');
    assert.equal(ends([...five('a-1', F), ...five('a-2', F), later(2, null)], lost), 'were saved (10 tries).');
    assert.deepEqual([savedLater([], [later(1, 'a-1')]), savedLater(rows('a-1', F), [])], [{ sure: 0, most: 0 }, { sure: 0, most: 0 }]);
});

test('the words fit to the time that has passed since the end', () => {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString() };
    const at = (now, more = {}) => { const r = impact.receipt(inc, { journeys: [...rows('a-1', F), row(END + 20 * SEC, 'a-1', S)], saved: { rows: [], cut: null }, journeysCut: null, walks: [], snaps: [], health: [], incidents: [], ...more }, impact.windowOf(inc, now), now, T0 - DAY); return [words.during(r, ctx).lead, r]; };
    assert.match(at(END + 40 * SEC)[0], / were saved, but it got through after it ended so far\.$/);
    assert.match(at(END + 12 * MIN)[0], / were saved, but it got through in the 12 min after it ended so far\.$/);
    // the read of that hour reached its limit, so it can be more
    assert.match(at(NOW, { afterCut: END + 30 * MIN })[0], / were saved, but it got through in the hour after it ended\.$/);
    // the saved feedback of that hour could not be read, or the database was down again in it
    const two = [...rows('a-1', F, F), ...rows('a-2', F), row(END + 20 * SEC, 'a-1', S)];
    for (const gone of [{ saved: null }, { health: [{ key: 'database', status: 'down', t: END + 30 * MIN }] }, { afterCut: END + 30 * MIN }]) {
        assert.match(at(NOW, { journeys: two, ...gone })[0], / saved, but at least 1 got through in the hour after it ended \(3 tries\)\.$/);
        assert.deepEqual(at(NOW, { journeys: [...two.slice(0, 3), row(END + 20 * SEC, null, S)], ...gone })[1].during.later, { sure: 0, most: 1, all: false });
    }
    // the recorder was switched off after the end: a deleted sign off of that hour is in no list, so nothing is said
    const off = impact.receipt(inc, { journeys: rows('a-1', F), saved: { rows: [alone(END + 5 * MIN)], cut: null }, journeysCut: null, walks: [], snaps: [], health: [], incidents: [] }, impact.windowOf(inc, NOW), NOW, T0 - DAY, { tracing: false });
    assert.equal(off.during.later, undefined);
    assert.doesNotMatch(words.during(off, ctx).lead, /got through/);
    // an outage whose end nobody saw
    const [, r] = at(NOW); r.after.endKnown = false;
    assert.match(words.during(r, ctx).lead, / were saved, but it got through in the hour after the last failed check\.$/);
    assert.match(words.recovery(at(NOW)[1], ctx).join(' '), / by a visitor who had failed while it was open\./);
});

test('the times of the steps are of tries when one visitor tapped more than once', () => {
    const lead = (more) => words.timing({ state: 'failed', signOffs: 5, ...more }, ctx).lead;
    assert.match(lead({ each: false }), /\(5 tries in this stretch\)/);
    assert.match(lead({ each: true }), /\(5 sign offs in this stretch\)/);
});

test('the numbers are read for the rows of the incident only, and none of them leaves the server', async () => {
    const asked = [], list = [row(T0 + 2 * MIN), row(T0 + MIN), row(T0 + 3 * MIN)];
    await addVisits(list, async (sql, params) => { asked.push([sql, params]); return [{ id: list[0].id, server: 'main', visit: 'k3y-1' }, { id: list[1].id, server: 'admin', visit: 'k3y-1' }]; });
    assert.deepEqual(list.map((r) => r.visit), ['main k3y-1', 'admin k3y-1', null]);
    assert.deepEqual(tally(list.slice(0, 2)), { tries: 2, signOffs: 2, sure: false }, 'two servers that started in the same millisecond gave the same number');
    assert.deepEqual(asked[0][1], [new Date(T0 + MIN), new Date(T0 + 3 * MIN)]);
    await addVisits([], () => assert.fail('nothing to ask'));
    const load = async () => ({ journeys: [row(T0 + MIN), row(T0 + 2 * MIN)], saved: { rows: [], cut: null }, walks: [], snaps: [], health: [], incidents: [] });
    const inc = { id: 1, detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(END).toISOString() };
    const read = (visits) => impact.forIncident(inc, { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, snapEvery: () => 300000, now: NOW, timing: null, visits });
    const got = await read(async (journeys) => { for (const r of journeys) r.visit = 'k3y-1'; });
    assert.deepEqual(got.during.tries, { tries: 2, signOffs: 1, sure: true });
    assert.doesNotMatch(JSON.stringify(got), /k3y|visit"/);
    // without the rows nothing is asked
    const none = { ...inc, id: 2 }, empty = { load: async () => ({ journeys: null, saved: null, walks: [], snaps: [], health: [], incidents: [] }), oldest: async () => null, events: async () => [], now: NOW, timing: null };
    assert.equal((await impact.forIncident(none, { ...empty, visits: () => assert.fail('nothing to ask') })).visitors, 'unread');
    // it could not be read: the file opens, and is not sure
    assert.deepEqual((await read(async () => { throw new Error('gone'); })).during.tries, { tries: 2, signOffs: 2, sure: false });
});
// <Jun Kai end>
