// Owner: Role 3, Jun Kai.
// The words of "Find a sign off" (frontend/admin/js/signOffWords.js): a row of the list, a stretch in which the kiosk recorded
// nothing, and the answer when no sign off is recorded at that time. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'America/New_York'; // every time is told in Singapore time, wherever the browser is
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { holesOf } = require('../../backend/features/trace/findSignOffs');

const page = vm.createContext({ MI_DAY: 86400000, document: { getElementById: () => null }, miMs: (v) => { const ms = Date.parse(v); return Number.isFinite(ms) ? ms : null; } });
for (const name of ['signOffWords', 'maintenanceSubmissions']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name + '.js'), 'utf8'), page, { filename: name + '.js' });
const { holeText, noneText, soRow, soMoment, soFields } = page;
const MIN = 60000, T = (h, m, s = 0) => Date.parse('2026-12-25T16:00:00Z') + (h * 3600 + m * 60 + s) * 1000, NOW = T(10, 50); // times of 26 Dec in Singapore
const every5 = (from, to, not = []) => { const out = []; for (let t = from; t <= to; t += 5 * MIN) if (!not.includes(t)) out.push(t); return out; };
const own = (value) => JSON.parse(JSON.stringify(value)), said = [];
test.after(() => {
    assert.ok(said.length > 40, 'the texts were looked at: ' + said.length);
    for (const text of said) {
        assert.doesNotMatch(text, /[\u2013\u2014]| - |undefined|NaN|null|nobody|arrived|\s{2}/i, text);
        for (const sentence of text.split(/(?<=\.)\s/)) assert.ok(sentence.split(' ').length <= 24, 'a long sentence: ' + sentence);
    }
});

const AWAY = 'the database was away. A form that could not be saved then left no record.', OFF = 'the kiosk recorded no check of itself. It may have been off or without its database, or its clock was changed, so a form sent then may have left no record.';

test('a stretch without a record names its times, and never claims more than what is known', () => {
    const W = [T(10, 15), T(10, 45)], cases = [
        ['the database was away, fault alarms on', { rounds: every5(T(10, 10), NOW, [T(10, 25), T(10, 30)]), outages: [[T(10, 25), T(10, 33)]] }, W, ['10:25 am to 10:33 am: ' + AWAY]],
        ['the same outage, fault alarms off', { rounds: every5(T(10, 10), NOW, [T(10, 25), T(10, 30)]) }, W, ['10:20 am to 10:35 am: ' + OFF]],
        ['every round is there', { rounds: every5(T(10, 10), NOW) }, W, []],
        ['one round is missing', { rounds: every5(T(10, 10), NOW, [T(10, 30)]) }, W, ['10:25 am to 10:35 am: ' + OFF]],
        ['the rounds are set to 30 minutes', { rounds: [T(9, 50), T(10, 20), NOW], every: 30 * MIN }, W, []],
        ['the PC was off over night', { rounds: [T(-6, 0), T(8, 10)] }, [T(7, 15), T(7, 45)], ['25 Dec, 6:00 pm to 8:10 am: ' + OFF]],
        ['it ended before the window', { rounds: every5(T(9, 0), NOW, [T(9, 30)]), outages: [[T(9, 30), T(9, 34)]] }, W, []],
        ['an outage and a second stretch', { rounds: every5(T(10, 10), NOW, [T(10, 20), T(10, 40)]), outages: [[T(10, 18), T(10, 23)]] }, W, ['10:18 am to 10:23 am: ' + AWAY, '10:35 am to 10:45 am: ' + OFF]],
        ['less than a minute, or the clock was set back meanwhile', { rounds: every5(T(10, 10), NOW), outages: [[T(10, 25, 5), T(10, 25, 50)], [T(10, 40), T(10, 40)]] }, W, ['Around 10:25 am: ' + AWAY, 'Around 10:40 am: ' + AWAY]],
        ['its end is not written down', { rounds: every5(T(9, 0), T(10, 25)), outages: [[T(10, 30), null]] }, W, ['From 10:30 am on: ' + AWAY]]
    ];
    for (const [name, { rounds, every = 5 * MIN, outages = [] }, [from, to], want] of cases) {
        const got = holesOf({ rounds, every, outages, now: NOW }, from, to).map((h) => holeText(h, NOW));
        said.push(...got);
        assert.deepEqual(got, want, name);
    }
    assert.match(holeText({ from: T(-6, 0), to: T(-5, 0), why: 'database' }, T(-6, 0)), /^6:00 pm to 7:00 pm: /, 'the day that is looked at needs no date');
});

test('no sign off at that time: what is recorded about it, and never that nobody came', () => {
    const base = { at: new Date(NOW).toISOString(), kept_days: 30, from: T(7, 15), to: T(7, 45), before: T(-6, -13), after: T(9, 12), recording: { holes: [], known: true }, around: { closed: false, tablets: { online: 1, of: 2 } }, off: false };
    const GENERIC = 'A form leaves no record when it was never sent, when its photo could not be saved, or when the kiosk refused it.', NEAR = 'The nearest ones came on 25 Dec, 5:47 pm and at 9:12 am.', AGAIN = 'Ask the visitor to sign off again.';
    const hole = (why, from = T(7, 10), to = T(7, 50)) => ({ recording: { known: true, holes: [{ from, to, why }] } }), title = 'No sign off is recorded between 7:15 am and 7:45 am';
    const cases = [
        ['nothing explains it', {}, title, [NEAR, GENERIC], null],
        ['closed', { around: { closed: true, tablets: { online: 0, of: 2 } } }, title, [NEAR, 'The kiosk was closed at that time.', GENERIC], null],
        ['closed for a part of it', { around: { closed: 'part', tablets: null } }, title, [NEAR, 'The kiosk was closed for a part of that time.', GENERIC], null],
        ['no tablet was online', { around: { closed: false, tablets: { online: 0, of: 2 } } }, title, [NEAR, 'None of the 2 tablets was online at that time.', GENERIC], null],
        ['the only tablet was not online', { around: { closed: false, tablets: { online: 0, of: 1 } } }, title, [NEAR, 'The only tablet was not online at that time.', GENERIC], null],
        ['a hole', hole('database'), title, [NEAR, '7:10 am to 7:50 am: ' + AWAY], AGAIN],
        ['a hole beside the window belongs to the list', hole('database', T(7, 45), T(7, 50)), title, [NEAR, GENERIC], null],
        ['the rounds could not be read', { recording: null }, title, [NEAR, 'Whether the kiosk was recording at that time could not be read just now.', GENERIC], null],
        ['nothing is kept of the rounds', { recording: { holes: [], known: false } }, title, [NEAR, 'Whether the kiosk was recording at that time is not known.', GENERIC], null],
        ['the snapshots could not be read', { around: null }, title, [NEAR, 'Whether the kiosk was open then could not be read just now.', GENERIC], null],
        ['day 9 to 30: no snapshot is kept', { around: { closed: null, tablets: null } }, title, [NEAR, 'Whether the kiosk was open then is not recorded.', GENERIC], null],
        ['the recording is switched off now', { off: true }, title, [NEAR, 'New sign offs are not recorded now, because that is switched off on the server.'], null],
        ['the table is empty', { before: null, after: null }, title, ['None is recorded in the last 30 days.', GENERIC], null],
        ['only one side', { before: null }, title, ['The nearest one came at 9:12 am.', GENERIC], null],
        ['a stretch does not ask for the nearest ones', { before: undefined, after: undefined }, title, [GENERIC], null],
        ['another day', { from: T(-9, 45), to: T(-9, 75) }, 'No sign off is recorded between 25 Dec, 3:45 pm and 4:15 pm', ['The nearest ones came at 5:47 pm and on 26 Dec, 9:12 am.', GENERIC], null],
        ['over midnight', { from: T(0, -10), to: T(0, 20) }, 'No sign off is recorded between 25 Dec, 11:50 pm and 26 Dec, 12:20 am', ['The nearest ones came at 5:47 pm and on 26 Dec, 9:12 am.', GENERIC], null],
        ['up to now', { from: T(10, 35), to: NOW, after: null }, 'No sign off is recorded between 10:35 am and 10:50 am', ['The nearest one came on 25 Dec, 5:47 pm.', GENERIC], null],
        ['31 days ago', { from: NOW - 31 * 1440 * MIN, to: NOW - 31 * 1440 * MIN + 30 * MIN, before: null, recording: { holes: [], known: false } }, 'Nothing from before 26 Nov, 10:50 am is kept', ['The steps of a sign off are kept for 30 days.', 'The nearest one came on 26 Dec, 9:12 am.'], null]
    ];
    for (const [name, change, wantTitle, lines, todo] of cases) {
        const got = own(noneText({ ...base, ...change }));
        said.push(got.title, ...got.lines);
        assert.deepEqual(got, { title: wantTitle, lines, todo }, name);
    }
});

test('a row says when it came, how it ended, how long it took and what is missing', () => {
    const iso = (ms) => new Date(ms).toISOString(), base = { id: 9, feedback_id: 7, server: 'main', outcome: 'saved', received_at: iso(T(10, 6, 12)), line_ms: 1, gate_ms: 0, save_ms: 46, reply_ms: 5, email_state: 'sent', wall2d_ms: null, wall3d_ms: 6000 };
    const row = (more) => { const r = own(soRow({ ...base, ...more }, NOW)); said.push(r.title, r.missing); return [r.kind, r.day, r.time, r.title, r.missing, r.took]; };
    const ok = ['ok', '', '10:06:12 am', 'Saved', 'Loaded by the wall, emailed', '52 ms'], but = (at, value) => ok.map((v, i) => (i === at ? value : i === 0 ? 'person' : v));
    assert.deepEqual(row(), ok);
    assert.deepEqual(row({ wall3d_ms: null, wall2d_ms: 0 }), ok);
    assert.deepEqual(row({ wall3d_ms: null }), but(4, 'No wall load recorded, emailed'));
    assert.deepEqual(row({ email_state: 'failed' }), but(4, 'Loaded by the wall, email failed'));
    for (const [state, text] of [['none', 'no email was due'], ['queued', 'email not confirmed'], [null, 'nothing recorded about the email']]) assert.deepEqual(row({ email_state: state }), [...ok.slice(0, 4), 'Loaded by the wall, ' + text, '52 ms']);
    assert.deepEqual([row({ save_ms: 2993 }), row({ save_ms: 2994 })], [[...ok.slice(0, 5), '3.0 s'], but(5, '3.0 s')], 'slow from 3 seconds on, as on the journey');
    assert.deepEqual(row({ received_at: iso(T(0, 0) - 1000) }), ['ok', '25 Dec', '11:59:59 pm', ...ok.slice(3)]);
    const not = { feedback_id: null, email_state: null, wall3d_ms: null };
    assert.deepEqual(row({ ...not, outcome: 'error' }).slice(3), ['Not saved because the server hit an error', '', '52 ms']);
    assert.deepEqual(row({ ...not, outcome: 'daily_limit' }), ['person', '', '10:06:12 am', 'Not saved because this email reached the daily limit', '', '52 ms']);
    assert.deepEqual(row({ ...not, outcome: 'client_gone', save_ms: null, reply_ms: null }).slice(3), ["The visitor's screen left before the save finished", '', ''], 'a time that was not recorded is left out');
    assert.deepEqual(row({ outcome: 'saved_late', reply_ms: null }).slice(3), ["Saved late, over a minute after the visitor's screen left", 'Loaded by the wall, emailed', '']);
});

test('the day and the time in the two fields are Singapore time', () => {
    assert.equal(soMoment('2026-12-26', '10:30'), T(10, 30));
    assert.equal(soMoment('2026-12-26', '00:05'), T(0, 5));
    for (const [day, time] of [['', '10:30'], ['2026-12-26', ''], ['2026-13-40', '10:30'], [undefined, undefined]]) assert.equal(soMoment(day, time), null);
    assert.deepEqual(own([soFields(T(0, 0) - 1), soFields(T(0, 5))]), [{ day: '2026-12-25', time: '23:59' }, { day: '2026-12-26', time: '00:05' }], 'the date after midnight');
});
// <Jun Kai end>
