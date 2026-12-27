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
const { holeText, soFold, noneText, soRow, soMoment, soFields } = page;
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

const AWAY = 'the database was away, so a form sent then may have left no record.', OFF = 'nothing was recorded. The kiosk may have been off or without its database, or its clock was changed. So a form sent then may have left no record.';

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
        ['the admin server was started again', { rounds: every5(T(9, 0), NOW), outages: [[T(10, 21, 30), T(10, 25, 10), 'restart']] }, W, ['10:21 am to 10:25 am: the kiosk was starting again, and the tablets could not reach it. A form sent from a tablet then did not arrive.']],
        ['an update was put back', { rounds: every5(T(9, 0), NOW), outages: [[T(10, 21), T(10, 26), 'update']] }, W, ['10:21 am to 10:26 am: an update ran and was put back. The kiosk was stopped for a part of it, and a form sent while it was stopped did not arrive.']]
    ];
    for (const [name, { rounds, every = 5 * MIN, outages = [] }, [from, to], want] of cases) {
        const got = holesOf({ rounds, every, away: outages.map(([a, b, why = 'database']) => ({ from: a, to: b, why })), now: NOW }, from, to).map((h) => holeText(h, NOW));
        said.push(...got);
        assert.deepEqual(got, want, name);
    }
    assert.match(holeText({ from: T(-6, 0), to: T(-5, 0), why: 'database' }, T(-6, 0)), /^6:00 pm to 7:00 pm: /, 'the day that is looked at needs no date');
});

test('many short stretches are told once, and the longest one keeps its place', () => {
    const gap = (from, to, why = 'nothing') => ({ from, to, why }), four = [gap(T(7, 0), T(7, 12)), gap(T(7, 12), T(7, 25, 10)), gap(T(8, 0), T(8, 8)), gap(T(9, 0), T(9, 13, 10))], away = gap(T(8, 30), T(8, 32), 'database');
    const fold = (holes, ref = NOW) => own(soFold(holes, ref)), OF = (text) => text + '. ' + OFF.slice(OFF.indexOf('The kiosk'));
    assert.deepEqual(fold([...four.slice(0, 3), away]), ['', [...four.slice(0, 3), away]], 'three are listed as they are, and another reason does not count');
    assert.deepEqual(fold([...four, away]), [OF('4 stretches between 7:00 am and 9:13 am have no record, the longest of 14 min'), [four[1], away]], 'the first one of the two longest');
    // and the one that was asked about: the moment is in it, or it is the nearest one within 15 minutes
    const kept = (at) => own(soFold(four, NOW, at))[1].map((h) => four.findIndex((f) => f.from === h.from));
    for (const [at, want] of [[T(8, 4), [1, 2]], [T(8, 23), [1, 2]], [T(8, 23) + 1, [1]], [T(8, 45), [1, 3]], [T(7, 12), [0, 1]], [T(7, 20), [1]], [NaN, [1]]]) assert.deepEqual(kept(at), want, new Date(at + 8 * 60 * MIN).toUTCString());
    assert.equal(fold([...four, gap(T(-6, 0), T(6, 10))])[0], OF('5 stretches between 25 Dec, 6:00 pm and 9:13 am have no record, the longest of 13 h'));
    assert.match(fold(four, null)[0], /^4 stretches between 26 Dec, 7:00 am and 26 Dec, 9:13 am /);
    said.push(fold(four)[0]);
});

test('no sign off at that time: what is recorded about it, and never that nobody came', () => {
    const base = { at: new Date(NOW).toISOString(), kept_days: 30, from: T(7, 15), to: T(7, 45), before: T(-6, -13), after: T(9, 12), recording: { holes: [], known: true }, around: { closed: false, tablets: { online: 1, of: 2, named: true } }, off: false };
    const GENERIC = 'A form leaves no record when it was never sent or did not reach the kiosk. It also leaves none when its photo could not be saved, when the kiosk refused it, or when writing down its steps was off.', NEAR = 'The nearest ones came on 25 Dec, 5:47 pm and at 9:12 am.', AGAIN = 'Look for the name on the Feedback page first. If it is not there, ask the visitor to sign off again.';
    const hole = (why, from = T(7, 10), to = T(7, 50)) => ({ recording: { known: true, holes: [{ from, to, why }] } }), title = 'No sign off is recorded between 7:15 am and 7:45 am', OFF_NOW = 'The steps of new sign offs are not written down now, because that is switched off on the server. The feedback itself is still saved.';
    const SAVING = 'A sign off is listed once it is saved. If the visitor has only just signed off, search again in a minute.';
    const KEPT = 'The steps of a sign off are kept for 30 days, so one from then may be deleted already.', OLD = NOW - 30 * 1440 * MIN, around = (ms) => ({ from: ms - 15 * MIN, to: ms + 15 * MIN, before: undefined, after: undefined });
    const cases = [
        ['nothing explains it', {}, title, [NEAR, GENERIC], AGAIN],
        ['closed', { around: { closed: true, tablets: { online: 0, of: 2, named: true } } }, title, [NEAR, 'The kiosk was closed at that time.', GENERIC], null],
        ['closed the whole time, and off for a part of it', { ...hole('nothing'), around: { closed: true, tablets: null } }, title, [NEAR, '7:10 am to 7:50 am: ' + OFF, 'The kiosk was closed at that time.'], null],
        ['closed for a part of it', { around: { closed: 'part', tablets: null } }, title, [NEAR, 'The kiosk was closed for a part of that time.', GENERIC], AGAIN],
        ['no tablet was online', { around: { closed: false, tablets: { online: 0, of: 2, named: true } } }, title, [NEAR, 'None of the 2 named tablets was online at the checks in that time.', GENERIC], AGAIN],
        ['the only tablet was not online', { around: { closed: false, tablets: { online: 0, of: 1, named: true } } }, title, [NEAR, 'The named tablet was not online at the checks in that time.', GENERIC], AGAIN],
        ['no tablet has a name: phones of visitors count too', { around: { closed: false, tablets: { online: 0, of: 37, named: false } } }, title, [NEAR, 'None of the 37 known devices had the feedback page open at the checks in that time.', GENERIC], AGAIN],
        ['the only device', { around: { closed: false, tablets: { online: 0, of: 1, named: false } } }, title, [NEAR, 'The only known device did not have the feedback page open at the checks in that time.', GENERIC], AGAIN],
        ['a hole', hole('database'), title, [NEAR, '7:10 am to 7:50 am: ' + AWAY], AGAIN],
        ['a hole beside the window belongs to the list', hole('database', T(7, 45), T(7, 50)), title, [NEAR, GENERIC], AGAIN],
        ['the rounds could not be read', { recording: null }, title, [NEAR, 'Whether the kiosk was recording at that time could not be read just now.', GENERIC], AGAIN],
        ['nothing is kept of the rounds', { recording: { holes: [], known: false } }, title, [NEAR, 'Whether the kiosk was recording at that time is not known.', GENERIC], AGAIN],
        ['the snapshots could not be read', { around: null }, title, [NEAR, 'Whether the kiosk was open then could not be read just now.', GENERIC], AGAIN],
        ['day 9 to 30: no snapshot is kept', { around: { closed: null, tablets: null } }, title, [NEAR, 'Whether the kiosk was open then is not recorded.', GENERIC], AGAIN],
        ['the recording is switched off now', { off: true }, title, [NEAR, OFF_NOW, GENERIC], AGAIN],
        ['switched off now, and a hole', { off: true, ...hole('database') }, title, [NEAR, '7:10 am to 7:50 am: ' + AWAY, OFF_NOW], AGAIN],
        ['the table is empty', { before: null, after: null }, title, ['None is recorded in the last 30 days.', GENERIC], AGAIN],
        ['only one side', { before: null }, title, ['The nearest one came at 9:12 am.', GENERIC], AGAIN],
        ['a stretch does not ask for the nearest ones', { before: undefined, after: undefined }, title, [GENERIC], AGAIN],
        ['another day', { from: T(-9, 45), to: T(-9, 75) }, 'No sign off is recorded between 25 Dec, 3:45 pm and 4:15 pm', ['The nearest ones came at 5:47 pm and on 26 Dec, 9:12 am.', GENERIC], AGAIN],
        ['over midnight', { from: T(0, -10), to: T(0, 20) }, 'No sign off is recorded between 25 Dec, 11:50 pm and 26 Dec, 12:20 am', ['The nearest ones came at 5:47 pm and on 26 Dec, 9:12 am.', GENERIC], AGAIN],
        ['up to now', { from: T(10, 35), to: NOW, after: null }, 'No sign off is recorded between 10:35 am and 10:50 am', [SAVING, 'The nearest one came on 25 Dec, 5:47 pm.', GENERIC], AGAIN],
        ['one could still be saved', { from: T(10, 35), to: NOW - 2 * MIN + 1, before: null }, 'No sign off is recorded between 10:35 am and 10:48 am', [SAVING, 'The nearest one came at 9:12 am.', GENERIC], AGAIN],
        ['2 minutes later', { from: T(10, 35), to: NOW - 2 * MIN, before: null }, 'No sign off is recorded between 10:35 am and 10:48 am', ['The nearest one came at 9:12 am.', GENERIC], AGAIN],
        ['up to now, and switched off', { from: T(10, 35), to: NOW, after: null, off: true }, 'No sign off is recorded between 10:35 am and 10:50 am', ['The nearest one came on 25 Dec, 5:47 pm.', OFF_NOW, GENERIC], AGAIN],
        ['31 days ago', { from: NOW - 31 * 1440 * MIN, to: NOW - 31 * 1440 * MIN + 30 * MIN, before: null, recording: { holes: [], known: false } }, 'This time is more than 30 days ago', [KEPT, 'The nearest one came on 26 Dec, 9:12 am.'], null],
        // the 15 minutes before the moment can be older than what is kept, and the moment itself not yet
        ['exactly 30 days ago', around(OLD), 'No sign off is recorded between 26 Nov, 10:35 am and 11:05 am', [KEPT, GENERIC], AGAIN, OLD],
        ['a moment longer ago', around(OLD - 1), 'This time is more than 30 days ago', [KEPT], null, OLD - 1],
        ['a stretch that ends 30 days ago', { ...around(OLD), to: OLD }, 'No sign off is recorded between 26 Nov, 10:35 am and 10:50 am', [KEPT, GENERIC], AGAIN],
        ['a stretch that ended before', { ...around(OLD), to: OLD - 1 }, 'This time is more than 30 days ago', [KEPT], null],
        ['the whole window is kept', around(OLD + 15 * MIN), 'No sign off is recorded between 26 Nov, 10:50 am and 11:20 am', [GENERIC], AGAIN, OLD + 15 * MIN]
    ];
    for (const [name, change, wantTitle, lines, todo, moment] of cases) {
        const got = own(noneText({ ...base, ...change }, moment));
        said.push(got.title, ...got.lines);
        assert.deepEqual(got, { title: wantTitle, lines, todo }, name);
    }
});

test('a row says when it came, how it ended, how long it took and what is missing', () => {
    const iso = (ms) => new Date(ms).toISOString(), base = { id: 9, feedback_id: 7, server: 'main', outcome: 'saved', received_at: iso(T(10, 6, 12)), line_ms: 1, gate_ms: 0, save_ms: 46, reply_ms: 5, email_state: 'sent', wall2d_ms: null, wall3d_ms: 6000 };
    const row = (more, now = NOW) => { const r = own(soRow({ ...base, ...more }, NOW, { at: iso(now), email_try_ms: 150000 })); said.push(r.title, r.missing); return [r.kind, r.day, r.time, r.title, r.missing, r.took]; };
    const ok = ['ok', '', '10:06:12 am', 'Saved', 'Loaded by the wall, emailed', '52 ms'], but = (at, value) => ok.map((v, i) => (i === at ? value : i === 0 ? 'person' : v));
    assert.deepEqual(row(), ok);
    assert.deepEqual(row({ wall3d_ms: null, wall2d_ms: 0 }), ok);
    assert.deepEqual(row({ wall3d_ms: null }), [...ok.slice(0, 4), 'No wall load recorded, emailed', '52 ms'], 'a wall screen that is off is no fault of the sign off');
    assert.deepEqual(row({ email_state: 'failed' }), but(4, 'Loaded by the wall, the first email failed'), 'whether another one went out could not be read');
    for (const [state, text] of [['none', 'no email was due'], [null, 'nothing recorded about the email']]) assert.deepEqual(row({ email_state: state }), [...ok.slice(0, 4), 'Loaded by the wall, ' + text, '52 ms']);
    // a later email went out, none did, or that could not be read
    const later = { emailed_at: iso(T(10, 40)) };
    assert.deepEqual([row({ email_state: 'failed', ...later }), row({ email_state: 'failed', emailed_at: null })], [[...ok.slice(0, 4), 'Loaded by the wall, emailed later', '52 ms'], but(4, 'Loaded by the wall, email failed')]);
    for (const state of ['queued', 'none', null]) assert.deepEqual(row({ email_state: state, committed_at: iso(T(10, 6, 13)), ...later }), ok, String(state));
    // on its way until the try must be over, counted from the save like the email line of the journey
    const queued = (ms) => row({ email_state: 'queued', committed_at: iso(T(10, 6, 13)) }, T(10, 6, 13) + ms);
    assert.deepEqual([queued(149999), queued(150000)], [[...ok.slice(0, 4), 'Loaded by the wall, email not confirmed', '52 ms'], but(4, 'Loaded by the wall, email not confirmed')]);
    assert.deepEqual([row({ save_ms: 2993 }), row({ save_ms: 2994 })], [[...ok.slice(0, 5), '3.0 s'], but(5, '3.0 s')], 'slow from 3 seconds on, as on the journey');
    assert.deepEqual(row({ received_at: iso(T(0, 0) - 1000) }), ['ok', '25 Dec', '11:59:59 pm', ...ok.slice(3)]);
    const not = { feedback_id: null, email_state: null, wall3d_ms: null };
    assert.deepEqual(row({ ...not, outcome: 'error' }).slice(3), ['Not saved because the server hit an error', '', '52 ms']);
    assert.deepEqual([row({ ...not, outcome: 'error', save_ms: 46 })[0], row({ ...not, outcome: 'error', save_ms: 9000 })[0]], ['bad', 'bad'], 'one that was not saved stays red when it was slow too');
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
