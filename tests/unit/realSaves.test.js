// Owner: Role 3, Jun Kai.
// Unit tests for the sentence "Visitors can sign off" while the sign offs of real visitors are not saved
// (backend/features/maintenance/realSaves.js, readiness.js and the words of maintenanceVerdict.js). The new test save after
// such a sign off: maintenanceSaveCheck.test.js. The button of the band: statusClaims.test.js.
// Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { read, count, createRealSaves, NEWEST } = require('../../backend/features/maintenance/realSaves');
const { decide, tabletsOf } = require('../../backend/features/maintenance/readiness');
const { tabletsCheck, SAVES } = require('./helpers/readiness');

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceVerdict.js'), 'utf8')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const MIN = 60000, NOW = Date.parse('2026-12-15T06:00:00Z'); // 2 pm in Singapore, a Tuesday
const iso = (ms) => new Date(ms).toISOString();
const SAVED = { outcome: 'saved', feedback_id: 7, save_ms: 30 }, ERROR = { outcome: 'error', feedback_id: null, save_ms: 12 };
const LEFT = { outcome: 'client_gone', feedback_id: null, save_ms: null }, UNSURE = { outcome: 'save_unknown', feedback_id: null, save_ms: 15000 };
// kinds: oldest first, one a minute, the newest one a minute ago. The database gives them newest first
const rowsOf = (kinds, now = NOW) => kinds.map((kind, i) => ({ ...kind, received_at: new Date(now - (kinds.length - i) * MIN) })).reverse();
const reading = (kinds, { alone = [], cut = null, now = NOW } = {}) => {
    const asked = [];
    return read({ run: async () => rowsOf(kinds), savedAlone: async (from, to) => { asked.push([from, to]); return { rows: alone, cut }; }, now }).then((got) => ({ got, asked, said: count(got) }));
};
const minutesAgo = (got) => got.missed.map((row) => (NOW - row.t) / MIN);

test('three newest sign offs in a row without a save count, two do not, and a saved one ends the row', async () => {
    const three = (await reading([SAVED, ERROR, ERROR, ERROR])).said;
    assert.deepEqual(three, { state: 'read', n: 3, unknown: 0, first: iso(NOW - 3 * MIN), last: iso(NOW - MIN), readAt: null, failedAt: NOW - MIN });
    const none = { state: 'read', n: 0, unknown: 0, first: null, last: null, readAt: null };
    assert.deepEqual((await reading([SAVED, ERROR, ERROR])).said, { ...none, failedAt: NOW - MIN });
    assert.deepEqual((await reading([ERROR, ERROR, ERROR, SAVED])).said, { ...none, failedAt: NOW - 2 * MIN });
    assert.deepEqual((await reading([SAVED, SAVED])).said, { ...none, failedAt: null });
    assert.deepEqual((await reading([])).said, { ...none, failedAt: null });
    assert.equal((await reading(Array(NEWEST).fill(ERROR))).said.n, NEWEST);
    assert.deepEqual((({ n, unknown }) => [n, unknown])((await reading([SAVED, ERROR, LEFT, UNSURE])).said), [3, 2], 'the ones whose end nobody saw are counted apart');
});

test('a saved feedback without a journey only takes back the ones before it', async () => {
    const { got, asked } = await reading([ERROR, ERROR, ERROR], { alone: [{ id: 9, t: NOW - MIN }] });
    assert.deepEqual(got.missed, [], 'it was saved in the second in which the newest one came, so it can be that one');
    assert.equal(asked[0][0], NOW - 3 * MIN - 1000);
    assert.ok(asked[0][1] >= NOW + 60000, 'a database whose clock is ahead is read to its end');
    // thirteen fail in a row, and one was saved near the beginning: the eleven after it still count
    const alone = [{ id: 9, t: NOW - 12 * MIN }, { id: 8, t: NOW - 13 * MIN }];
    const long = await reading([SAVED, ...Array(13).fill(ERROR)], { alone });
    assert.deepEqual(minutesAgo(long.got), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(long.said.first, iso(NOW - 11 * MIN));
    assert.equal((await reading(Array(5).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN }] })).said.n, 0, 'two after it are too few');
    // two clocks that are 5 seconds apart
    assert.equal((await reading(Array(4).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN - 5000 }] })).said.n, 0);
    assert.equal((await reading(Array(4).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN - 6000 }] })).said.n, 3);
    assert.deepEqual((await reading([ERROR, ERROR, SAVED, ERROR, ERROR])).asked, [], 'nothing is looked up for fewer than three');
});

test('a list that was cut only proves the time it reaches back to', async () => {
    assert.equal((await reading(Array(8).fill(ERROR), { cut: NOW - 5 * MIN })).said.n, 4);
    const short = (await reading(Array(8).fill(ERROR), { cut: NOW - 3 * MIN })).said;
    assert.deepEqual([short.state, short.n], ['unread', 0], 'the earlier ones can all be saved, or none of them');
    // with a saved visitor in it the cut does not matter
    assert.deepEqual((({ state, n }) => [state, n])((await reading(Array(8).fill(ERROR), { cut: NOW - 7 * MIN, alone: [{ id: 9, t: NOW - 3 * MIN }] })).said), ['read', 0]);
});

test('a row whose time cannot be read is left out, and does not break the answer', async () => {
    const run = async () => [{ ...ERROR, received_at: new Date(NaN) }, ...rowsOf([SAVED, ERROR, ERROR, ERROR])];
    const said = count(await read({ run, savedAlone: async () => ({ rows: [], cut: null }), now: NOW }));
    assert.deepEqual([said.state, said.n, said.last], ['read', 3, iso(NOW - MIN)]);
});

test('newer sign offs whose journeys the table did not take are not known, and never "none"', async () => {
    // waiting: when the sign offs came in that are only in memory (trace/traceStore.js unrecorded)
    const said = async (kinds, waiting) => (({ state, n }) => [state, n])(count(await read({ run: async () => rowsOf(kinds), savedAlone: async () => ({ rows: [], cut: null }), now: NOW,
        held: (from, to) => waiting.filter((t) => t >= from && t <= to).length })));
    assert.deepEqual(await said([SAVED, SAVED], [NOW - 40000]), ['unread', 0]);
    assert.deepEqual(await said([], [NOW - 40000]), ['unread', 0], 'also when nothing is in the table yet');
    assert.deepEqual(await said([SAVED, SAVED], [NOW - 20000]), ['read', 0], 'one that is being saved right now');
    assert.deepEqual(await said([SAVED, SAVED], [NOW - MIN, NOW - 5 * MIN]), ['read', 0], 'a newer one is in the table');
    assert.deepEqual(await said([ERROR, ERROR, ERROR], [NOW - 40000]), ['read', 3], 'the warning stays');
});

test('a time in the future means that the clock was set back, so nothing is known', async () => {
    assert.equal((await reading([SAVED, SAVED, SAVED], { now: NOW - 10 * MIN })).said.state, 'unread');
    assert.equal((await reading([ERROR, ERROR, ERROR], { now: NOW - MIN - 30000 })).said.n, 3, 'half a minute is no clock change');
});

test('sign offs that failed while the check failed as well belong to a fault that is over, all others count', () => {
    const got = (...ago) => ({ state: 'read', failedAt: NOW - ago[0] * MIN, missed: ago.map((m) => ({ t: NOW - m * MIN, unknown: false })) });
    const fault = [{ from: NOW - 30 * MIN, to: NOW - 20 * MIN }];
    assert.equal(count(got(21, 25, 30)).n, 3, 'without a fault of the check they count');
    assert.equal(count(got(21, 25, 30), fault).n, 0);
    assert.equal(count(got(20, 21, 25, 30), fault).n, 0, 'one after it');
    assert.equal(count(got(5, 10, 20, 25), fault).n, 4, 'three after it, and the page then tells how many were not saved in all');
    assert.equal(count(got(25, 31, 40, 50), fault).n, 4, 'three before it, which the check did not see');
    assert.equal(count(got(5, 10, 30), fault).n, 0, 'one in the moment of the last pass belongs to it');
    assert.equal(count(got(21, 25, 30), fault).failedAt, NOW - 21 * MIN);
});

// realSaves.now() with a database that can fail, or answer late
function page({ kinds = [ERROR, ERROR, ERROR], recording = () => true } = {}) {
    const db = { kinds, mode: 'ok', reads: 0, clock: NOW, late: [] };
    const saves = createRealSaves({
        recording, waitMs: 20, clock: () => db.clock,
        run: async () => {
            db.reads += 1;
            if (db.mode === 'fail') throw new Error('no answer');
            const rows = rowsOf(db.kinds);
            if (db.mode === 'late') await new Promise((resolve) => db.late.push(resolve));
            return rows;
        },
        savedAlone: async () => ({ rows: [], cut: null })
    });
    return { db, now: saves.now };
}
const brief = ({ state, n, readAt }) => [state, n, readAt];

test('the page asks the server which journeys wait in memory', async () => {
    const db = require.resolve('../../backend/core/db'), was = require.cache[db], off = process.env.SIGNOFF_TRACE;
    require.cache[db] = { id: db, filename: db, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: async () => [[{ ...SAVED, received_at: new Date(Date.now() - 5 * MIN) }]] }) }) } };
    delete process.env.SIGNOFF_TRACE;
    try {
        const { now } = require('../../backend/features/maintenance/realSaves');
        assert.equal((await now()).state, 'read');
        require('../../backend/features/trace/traceStore').rowFor(new Date(Date.now() - 2 * MIN)); // it never gets a row
        assert.equal((await now()).state, 'unread');
    } finally {
        if (was) require.cache[db] = was; else delete require.cache[db];
        if (off !== undefined) process.env.SIGNOFF_TRACE = off;
    }
});

test('a read that fails or comes late is not known, and never looks like none', async () => {
    const { db, now } = page({ kinds: [SAVED] });
    db.mode = 'fail';
    assert.deepEqual(brief(await now()), ['unread', 0, null]);
    db.mode = 'late';
    assert.deepEqual(brief(await now()), ['unread', 0, null]);
    assert.deepEqual(brief(await now()), ['unread', 0, null], 'while that read is still out');
    assert.equal(db.reads, 2, 'no second one is sent beside it');
    db.late.forEach((done) => done());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await Promise.all([now(), now()]).then(([a, b]) => { db.late.forEach((done) => done()); assert.deepEqual(a, b); return a; })), ['unread', 0, null]);
    db.mode = 'ok';
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await now()), ['read', 0, null]);
});

test('sign offs that were not saved are still told when the next read gives no answer, until one is read', async () => {
    const { db, now } = page();
    assert.deepEqual(brief(await now()), ['read', 3, null]);
    db.mode = 'fail';
    db.clock += 5 * MIN;
    assert.deepEqual(brief(await now()), ['read', 3, iso(NOW)], 'with the time of the read');
    assert.deepEqual(brief(await now([{ from: NOW - 5 * MIN, to: NOW }])), ['unread', 0, null], 'they belong to a fault that is over, and the newer ones are not known');
    db.clock = NOW - 60 * MIN;
    assert.deepEqual(brief(await now()), ['unread', 0, null], 'the clock was set back since that read');
    db.clock = NOW + 6 * MIN;
    db.mode = 'ok';
    db.kinds = [ERROR, ERROR, SAVED];
    assert.deepEqual(brief(await now()), ['read', 0, null]);
    db.mode = 'fail';
    assert.deepEqual(brief(await now()), ['unread', 0, null]);
    // an answer that came too late for the page still counts for the next one
    const slow = page();
    slow.db.mode = 'late';
    assert.deepEqual(brief(await slow.now()), ['unread', 0, null]);
    slow.db.late.forEach((done) => done());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await slow.now()), ['read', 3, iso(NOW)]);
    slow.db.late.forEach((done) => done());
});

test('with the recording switched off nothing is read, and that is said', async () => {
    let on = true;
    const { db, now } = page({ recording: () => on });
    assert.equal((await now()).n, 3);
    on = false;
    assert.deepEqual(brief(await now()), ['off', 0, null]);
    assert.equal(db.reads, 1);
});

const steps = (change) => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 5, summary: 'fine', detail: key === 'start' ? { open: true, opensAt: null } : null, ...change[key] }));
function answer({ saves = SAVES, open = { open: true }, change = {}, at = NOW - 2 * MIN, tablets = tabletsCheck([20]), more = {} } = {}) {
    const list = steps(change), state = list.some((s) => s.state === 'down') ? 'down' : list.some((s) => s.state === 'warn') ? 'warn' : 'ok';
    const status = { state, note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: { at: iso(at), trigger: 'timer', state, steps: list }, ...more };
    return { ...status, readiness: decide({ status, open, tablets, saves, now: NOW }) };
}
const FAILED = { state: 'read', n: 3, unknown: 0, first: iso(NOW - 9 * MIN), last: iso(NOW - MIN), readAt: null, failedAt: NOW - MIN };
const verdict = (o, more) => mv.verdict(o, { now: NOW, readAt: NOW, ...more });
const said = (o, more) => { const v = verdict(o, more); return [v.s, v.text, v.sub]; };

test('the page does not say that visitors can sign off while the newest real ones were not saved', () => {
    const before = verdict(answer()), v = verdict(answer({ saves: FAILED }));
    assert.deepEqual([before.s, before.text], ['ok', 'Visitors can sign off.']);
    assert.deepEqual([v.s, v.pill, v.text, v.dot, v.link, v.mayNot], ['warn', 'Needs a look', 'Visitors may not be able to sign off: the newest 3 sign offs were not saved.', 'Sign offs are not saved', 'signoffs', true]);
    assert.match(v.sub, /^They came from 1:51 pm to 1:59 pm\. The warning ends when a real one is saved\.$/i);
    const open = verdict(answer({ saves: { ...FAILED, unknown: 1 } }));
    assert.equal(open.text, 'Visitors may not be able to sign off: the newest 3 sign offs have no save on record.');
    assert.equal(open.dot, 'No save on record');
    assert.equal(mv.bandAct({ signoffs: true }).act, 'signoffs');
    // the test sign off that was saved, with its own time: the timer uses a pass of the last hour again
    const tested = verdict(answer({ saves: FAILED, change: { save: { detail: { testedAt: iso(NOW - 40 * MIN), reused: true } } } }));
    assert.match(tested.sub, /The test sign off of 1:20 pm was saved\./i);
    assert.match(verdict(answer({ saves: { ...FAILED, first: FAILED.last } })).sub, /^They came at 1:59 pm\./i);
    assert.match(verdict(answer({ saves: { ...FAILED, readAt: iso(NOW - 4 * MIN) } })).sub, /This was last read at 1:56 pm\./i);
    // three on Friday evening, seen on Tuesday
    assert.match(verdict(answer({ saves: { ...FAILED, first: iso(NOW - 4 * 24 * 60 * MIN), last: iso(NOW - 4 * 24 * 60 * MIN + 3 * MIN) } })).sub, /^They came from Fri 2:00 pm to Fri 2:03 pm\./i);
});

test('sign offs that could not be read, or are not recorded, never look like none', () => {
    const noMail = { mail: { state: 'warn', summary: 'x' } };
    assert.match(verdict(answer({ change: noMail })).text, /^Visitors can sign off, but emails/);
    for (const [saves, words] of [[{ state: 'unread', n: 0 }, 'The newest real sign offs could not be read.'], [{ state: 'off', n: 0 }, 'Real sign offs are not recorded (SIGNOFF_TRACE).']]) {
        const o = answer({ saves }), v = verdict(o), mail = verdict(answer({ saves, change: noMail }));
        assert.deepEqual([o.readiness.level, v.s, v.text], ['passed', 'ok', 'The sign off checks passed.']);
        assert.ok(v.sub.startsWith('1 tablet is online. ' + words), v.sub);
        assert.match(mail.text, /^The sign off checks passed, but emails/);
        // it is still said when the wall takes the line under the sentence
        const wall = verdict({ ...o, wall: { state: 'silent', lastAt: iso(NOW - 12 * MIN) } });
        assert.ok(wall.sub.includes(words), wall.sub);
    }
    // an answer without them claims nothing about them
    const bare = answer();
    assert.equal(decide({ status: bare, open: { open: true }, tablets: tabletsCheck([20]), now: NOW }).level, 'passed');
});

test('what stands before it: a fault, a closed kiosk, and a check that is missing or too old', () => {
    const level = (o) => answer(o).readiness.level;
    assert.equal(level({ saves: FAILED, change: { save: { state: 'down', summary: 'x' } } }), 'fault');
    assert.equal(level({ saves: FAILED, at: NOW + 5 * MIN }), 'unchecked');
    assert.equal(level({ saves: FAILED, more: { state: 'unknown' } }), 'unchecked');
    assert.equal(level({ saves: FAILED, open: { open: false } }), 'closed');
    assert.equal(level({ saves: { ...FAILED, n: 0 } }), 'ready', 'one that failed is no fault of the kiosk');
    // the sentence stays, and the line under it tells of the sign offs
    const SAYS = 'The newest 3 sign offs were not saved. ';
    const shut = verdict(answer({ saves: FAILED, open: { open: false, opensAt: iso(NOW + 60 * MIN) } }));
    assert.deepEqual([shut.s, shut.text, shut.link], ['meant', 'The kiosk is closed by Operating Hours.', 'signoffs']);
    assert.ok(shut.sub.startsWith(SAYS + 'Visitors see the closed screen until '), shut.sub);
    assert.equal(shut.note, SAYS.trim());
    const old = answer({ saves: FAILED, more: { state: 'unknown', note: 'The visitor path check is not running' } });
    assert.deepEqual(said(old).slice(0, 2), ['off', 'It is not known if visitors can sign off: the visitor path check is not running.']);
    assert.ok(verdict(old).sub.startsWith(SAYS + 'Last check at '), verdict(old).sub);
    const first = answer({ saves: FAILED, more: { state: 'unknown', note: 'The first check has not run yet', lastRun: null } });
    assert.ok(verdict(first).sub.startsWith(SAYS), 'right after a restart, before the first check');
    assert.ok(verdict(answer({ saves: FAILED, at: NOW + 5 * MIN })).sub.startsWith(SAYS), 'the clock was set back');
    // an answer that is too old itself, or none, says nothing
    for (const more of [{ readAt: NOW - 10 * MIN }, { failed: true }]) assert.doesNotMatch(verdict(answer({ saves: FAILED, open: { open: false } }), more).sub, /not saved/);
});

test('a step that needs a look is named with it, because it can be the reason', () => {
    const photo = verdict(answer({ saves: FAILED, change: { save: { state: 'warn', summary: 'x', detail: { photo: 'full', testedAt: iso(NOW - 2 * MIN) } } } }));
    assert.deepEqual([photo.s, photo.step, photo.link], ['warn', 'save', 'signoffs']);
    assert.match(photo.text, /the newest 3 sign offs were not saved\.$/);
    assert.match(photo.sub, /^The check could not save a photo\. They came from /);
    const form = verdict(answer({ saves: FAILED, change: { questions: { state: 'warn', summary: 'x' } } }));
    assert.deepEqual([form.step, form.sub.startsWith('The feedback form has no questions to show. ')], ['questions', true]);
    // email is not needed for a sign off, so its warning must not hide the sign offs that fail
    const mail = verdict(answer({ saves: FAILED, change: { mail: { state: 'warn', summary: 'x' } } }));
    assert.deepEqual([mail.step, /the newest 3 sign offs were not saved/.test(mail.text)], [undefined, true]);
});

test('a kiosk server that is down as well stands beside it, and the button stays with the sign offs', () => {
    const o = answer({ saves: FAILED });
    const down = verdict({ ...o, kioskDown: { id: 7 } });
    assert.equal(down.text, 'Visitors may not be able to sign off: the newest 3 sign offs were not saved, and the kiosk server does not answer.');
    assert.deepEqual([down.s, down.link, down.incidentId], ['fault', 'signoffs', undefined]);
    const fixing = verdict(o, { kiosk: { id: 7, fixing: true, sub: 'A fix runs.' } });
    assert.equal(fixing.s, 'fault', 'a fix of the kiosk server does not repair the sign offs');
    const quiet = verdict({ ...o, kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } });
    assert.deepEqual([quiet.s, quiet.link], ['warn', 'signoffs']);
    assert.match(quiet.text, /were not saved, and the kiosk server is not answering\.$/);
    assert.equal(verdict({ ...answer(), kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } }).link, undefined);
    // the Dashboard has to know that visitors are concerned (maintenance.js mtPaintDot)
    assert.deepEqual([down.mayNot, fixing.mayNot, quiet.mayNot], [true, true, true]);
    // closed, or without a check: the kiosk server takes the sentence, and the line under it still tells of the sign offs
    const also = { kioskDown: { id: 7 } }, silent = { kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } }, none = { state: 'unknown', note: 'The visitor path check is not running' };
    const shutDown = verdict({ ...answer({ saves: FAILED, open: { open: false } }), ...also });
    assert.deepEqual([shutDown.text, shutDown.link, !!shutDown.mayNot], ['The kiosk is closed, and the kiosk server does not answer.', undefined, false]);
    for (const v of [shutDown, verdict({ ...answer({ saves: FAILED, more: none }), ...also }), verdict({ ...answer({ saves: FAILED, more: none }), ...silent })]) assert.ok(v.sub.startsWith('The newest 3 sign offs were not saved. '), v.sub);
    // an earlier read says from when it is, in each of them
    const kept = { ...FAILED, readAt: iso(NOW - 3 * MIN) };
    for (const v of [verdict({ ...answer({ saves: kept }), ...also }), verdict({ ...answer({ saves: kept }), ...silent }), verdict(answer({ saves: kept, open: { open: false } }))]) assert.match(v.sub, /This was last read at 1:57 pm\. /);
    // closed: both facts stay
    const shut = verdict({ ...answer({ saves: FAILED, open: { open: false } }), kioskServer: { answers: false, open: false, checkedAt: iso(NOW - MIN) } });
    assert.equal(shut.note, 'The kiosk server is not running now. The newest 3 sign offs were not saved.');
    assert.ok(shut.sub.startsWith(shut.note + ' Visitors see the closed screen'), shut.sub);
});

test('once a tablet has a name, the phone of a visitor does not count as a tablet, in the sentence and on the map', () => {
    const check = (list, status = 'ok') => ({ key: 'tablets', status, summary: 'x', detail: { onlineWindowSeconds: 180, devices: list.map(([name, age]) => ({ device_id: 'x', name, seconds_ago: age, online: age !== null && age <= 180 })) } });
    const state = (list) => { const t = tabletsOf(check(list), NOW); return [t.state, t.online]; };
    assert.deepEqual(state([[null, 20], [null, 30]]), ['online', 2], 'without any name every device counts, as before');
    assert.deepEqual(state([['Lobby', 20], [null, 30]]), ['online', 1]);
    assert.deepEqual(state([['Lobby', 3600], [null, 30]]), ['other', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, 7200]]), ['stopped', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, null]]), ['stopped', 0], 'a device without a time is no tablet that reports');
    const o = answer({ tablets: check([['Lobby', 3600], [null, 30]]) }), v = verdict(o);
    assert.equal(o.readiness.level, 'passed');
    assert.match(v.sub, /^Only a device without a name is reporting\./);
    assert.equal(o.readiness.tablets.gone, false, 'a tablet that nobody named yet looks the same, so nothing is called missing');
    const both = check([['Lobby', 20], [null, 30], [null, 40]]), box = (c) => mv.nodes(answer({ tablets: c }), [c], NOW).tablets.line;
    assert.match(verdict(answer({ tablets: both })).sub, /^1 tablet is online\./);
    assert.equal(box(both), '1 online');
    assert.equal(box(check([[null, 20], [null, 30]])), '2 online');
});
// <Jun Kai end>
