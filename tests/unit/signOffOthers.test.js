// Owner: Role 3, Jun Kai.
// The other sign offs around one sign off that were not saved, in the two past parts of its sheet: what counts comes from the
// rules of Maintenance (maintenance/realSaves.js), and the two never say different things about the same rows. The statements
// run in SQLite. Run: npm run test:unit
process.env.TZ = 'Asia/Singapore';
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const { others, read, count, NEWEST, WINDOW_MAX } = require('../../backend/features/maintenance/realSaves');

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const T0 = Date.parse('2027-01-12T02:30:00Z'), T = T0 + 75; // it came at 10:30 am in Singapore and was answered 75 ms later
const iso = (t) => new Date(t).toISOString(), at = (min, sec = 0) => T0 + min * MIN + sec * SEC;
const OWN = { id: 1, server: 'main', received_at: new Date(T0), outcome: 'saved' };
// the kinds of sign offs, each with the times that the recorder writes for it (trace/submissionTrace.js)
let number = 100;
const QUICK = { line_ms: 5, gate_ms: 2 };
const saved = (t, more = {}) => ({ t, outcome: 'saved', feedback_id: number++, ...QUICK, save_ms: 60, reply_ms: 8, committed_at: t + 67, ...more });
const error = (t, more = {}) => ({ t, outcome: 'error', feedback_id: null, ...QUICK, save_ms: 40, reply_ms: 3, committed_at: null, ...more });
const left = (t, more = {}) => error(t, { outcome: 'client_gone', save_ms: null, reply_ms: null, ...more });
const unsure = (t, more = {}) => error(t, { outcome: 'save_unknown', save_ms: 5000, ...more });
const late = (t, ms, more = {}) => saved(t, { outcome: 'saved_late', save_ms: ms, reply_ms: null, committed_at: t + 7 + ms, ...more });

// the real statements in a real SQL engine, on the rows of a case. broken: a word of the statement that gives no answer
function table(rows, { own = saved(T0, { id: 1 }), broken = [], asked = [] } = {}) {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, server TEXT, received_at TEXT, outcome TEXT, feedback_id INTEGER, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER, reply_ms INTEGER, committed_at TEXT, visit TEXT)');
    const add = db.prepare('INSERT INTO submission_traces (id, server, received_at, outcome, feedback_id, line_ms, gate_ms, save_ms, reply_ms, committed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    [own, ...rows].filter(Boolean).forEach((r, i) => add.run(r.id || i + 10, r.server || 'main', r.t === null ? null : iso(r.t), r.outcome, r.feedback_id, r.line_ms, r.gate_ms, r.save_ms, r.reply_ms, r.committed_at === null ? null : iso(r.committed_at)));
    return async (sql, params = []) => {
        asked.push(sql);
        if (broken.some((word) => sql.includes(word))) throw new Error('no answer');
        return db.prepare(sql).all(...params.map((p) => (p instanceof Date ? iso(+p) : p)));
    };
}
// alone: the times of saved feedback that no journey belongs to. held: when the sign offs came in that wait in memory
const look = (rows, { alone = [], cut = null, held = [], now = T0 + 5 * DAY, recording = true, asked = [], at: moment = T, ...more } = {}) => others({
    run: table(rows, { ...more, asked }), own: { ...OWN, ...(more.own ? { outcome: more.own.outcome, feedback_id: more.own.feedback_id, save_ms: more.own.save_ms } : {}) }, at: moment, until: T + HOUR, now, recording: () => recording, held: (from, to) => held.filter((t) => t >= from && t <= to).length,
    savedAlone: async (from, to) => { asked.push(`alone ${from} ${to}`); return { rows: alone.filter((t) => t >= from && t <= to).sort((a, b) => b - a).map((t, i) => ({ id: 9000 + i, t })), cut }; }
});
const short = (a) => (a.state === 'unsaved' ? [a.n, a.unknown] : a.state === 'unread' ? a.why : a.state);
const both = async (rows, more) => { const got = await look(rows, more); return [short(got.before), short(got.after)]; };

test('the ones before it count in a row up to its answer, the ones after it for an hour', async () => {
    const rows = [error(at(-90)), saved(at(-50)), error(at(-20)), error(at(-10)), error(at(-1)), saved(at(5)), error(at(6)), saved(at(7)), error(at(59)), error(at(61))];
    const got = await look(rows);
    assert.deepEqual(got, {
        before: { state: 'unsaved', why: null, n: 3, tries: 3, visitors: false, tried: null, unknown: 0, warns: true, first: iso(at(-20)), last: iso(at(-1)), gap: false },
        after: { state: 'unsaved', why: null, n: 2, tries: 2, visitors: false, tried: null, unknown: 0, warns: false, first: iso(at(6)), last: iso(at(59)) }
    });
    assert.deepEqual(await both([saved(at(-5)), saved(at(5))]), ['saved', 'saved']);
    assert.deepEqual(await both([]), ['none', 'none']);
    // the edges of the hour, to the ms
    assert.deepEqual([await both([error(T + HOUR)]), await both([error(T + HOUR + 1)])], [['none', [1, 0]], ['none', 'none']]);
});

test('after it a warning needs three in a row, as on Maintenance', async () => {
    const warns = async (...kinds) => (await look(kinds.map((kind, i) => kind(at(i + 1))))).after.warns;
    assert.deepEqual([await warns(error, error), await warns(error, error, error), await warns(error, error, saved, error, error), await warns(saved, error, unsure, left, saved)], [false, true, false, true]);
});

test('one that came in while this one was being saved', async () => {
    const slow = { at: T0 + 2400 }, base = { own: saved(T0, { id: 1, save_ms: 2300, committed_at: T0 + 2390 }), ...slow }, lost = { own: error(T0, { id: 1, save_ms: 2300 }), ...slow }, second = (...ms) => ms.map((n) => error(T0 + n));
    const first = async (rows, more) => { const { before: b } = await look(rows, more); return [b.n, b.warns, b.gap]; }, two = [error(at(-5)), error(at(-4))];
    assert.deepEqual([await first([...two, ...second(1000)], base), await first([...two, error(at(-3)), ...second(1000)], base)], [[3, false, true], [4, true, true]], 'this one was saved, so they are not in one row');
    assert.deepEqual([await first([...two, ...second(500, 1000, 1500)], base), await first([error(at(-5)), ...second(1000)], base)], [[5, true, true], [2, false, true]]);
    assert.deepEqual([await first([error(at(-5)), ...second(1000)], lost), await first(two, base)], [[2, true, true], [2, false, false]], 'this one was not saved either');
});

test('nothing in the first part was only known later', async () => {
    // each row came before the answer. name, the row, what the first part says, what the second one says
    for (const [name, row, before, after] of [
        ['a save that failed before it', error(T - 47), [1, 0], 'none'], ['one that failed 1 ms after it', error(T - 46), 'none', [1, 0]],
        ['one that was saved in the ms of the answer', saved(T - 67), 'saved', 'none'], ['and a ms later', saved(T - 66), 'none', 'none'],
        // nobody saw its end: from 30 seconds on Maintenance says that it is not on record
        ['one whose screen had left, 30 seconds before', left(T - 30 * SEC), [1, 1], 'none'], ['and less than that', left(T - 30 * SEC + 1), 'none', [1, 1]],
        // the server looks for the end of a commit for 15 minutes, and the row does not say when it was found
        ['a save that failed after 5 s: whether it was saved can have been found out later', error(at(-10), { save_ms: 5000 }), [1, 1], 'none'], ['a quicker one', error(at(-10), { save_ms: 4999 }), [1, 0], 'none'],
        ['a slow one 16 minutes before', error(T - 16 * MIN, { save_ms: 5000 }), [1, 0], 'none'], ['a slow one a ms after that', error(T - 16 * MIN + 1, { save_ms: 5000 }), [1, 1], 'none'],
        ['one that nobody could check', unsure(at(-10)), [1, 1], 'none'],
        ['the same for one whose screen had left', left(at(-10), { save_ms: 10000 }), [1, 1], 'none'], ['and a quicker one', left(at(-10), { save_ms: 4999 }), [1, 0], 'none']
    ]) assert.deepEqual(await both([row]), [before, after], name);
    // a save that was found out later ends no row before that can have been known, and is never told as not saved
    const row = [error(at(-12)), error(at(-11))];
    assert.deepEqual(await both([...row, late(at(-3), 2 * MIN)]), [[2, 0], 'none']);
    assert.deepEqual(await both([...row, error(at(-3), { feedback_id: 77, committed_at: at(-3, 1) })]), [[2, 0], 'none'], 'the answer was an error, and it was saved all the same');
    assert.deepEqual([await both([...row, left(at(-3), { save_ms: 10000, feedback_id: 78, committed_at: at(-3, 1) })]), await both([...row, left(at(-3), { save_ms: 4999, feedback_id: 78, committed_at: at(-3, 5) })])], [[[2, 0], 'none'], ['saved', 'none']], 'its screen had left, and the save was slow');
    assert.deepEqual([await both([error(at(-40)), late(T - 16 * MIN, 2 * MIN)]), await both([error(at(-40)), late(T - 16 * MIN + 1, 2 * MIN)])], [['saved', 'none'], [[1, 0], 'none']]);
    // what comes later changes nothing of it, whatever it is
    const base = (await look(row)).before;
    for (const more of [[error(at(1))], [saved(at(1))], [left(at(1))], [late(at(1), MIN)]]) assert.deepEqual((await look([...row, ...more])).before, base);
    assert.deepEqual((await look(row, { alone: [at(1)], held: [at(1)] })).before, base);
});

test('this sign off counts in the row for the warning when it was not saved either, as on Maintenance', async () => {
    const failed = (more) => ({ own: error(T0, { id: 1, ...more }) }), warns = async (mins, own, extra = []) => { const { before: b, after: a } = await look([...mins.map((m) => error(at(m))), ...extra], own); return [b.n, b.warns, a.n, a.warns]; };
    assert.deepEqual([await warns([1, 2], failed()), await warns([1, 2]), await warns([1], failed()), await warns([1, 3], failed(), [saved(at(2))])], [[0, false, 2, true], [0, false, 2, false], [0, false, 1, false], [0, false, 2, false]]);
    // the row goes over this one to the ones before it
    assert.deepEqual([await warns([-2, -1], failed()), await warns([-2, -1]), await warns([-1, 1], failed()), await warns([-1, 1]), await warns([-1], failed())], [[2, true, 0, false], [2, false, 0, false], [1, false, 1, true], [1, false, 1, false], [1, false, 0, false]]);
    // one between them that was saved after all, one that the daily limit stopped, and a row that ends before the second part
    assert.deepEqual(await warns([-3, 1], failed(), [error(at(-2), { feedback_id: 79, committed_at: at(-2, 1) })]), [1, false, 1, false]);
    assert.deepEqual(await warns([-4, 1], { ...failed(), alone: [at(-3)] }), [0, false, 1, false], 'a saved one without a journey ended the row before this one');
    assert.deepEqual(await warns([10, 20], { ...failed(), alone: [at(4)] }), [0, false, 2, false], 'and the same after it');
    assert.deepEqual([await warns([-1, 1], { ...failed(), alone: [at(-3)] }), await warns([-1, 1], { ...failed(), alone: [at(0, 30)] })], [[1, false, 1, true], [1, false, 1, false]]);
    assert.deepEqual([await warns([-2, -1, 1], failed({ outcome: 'daily_limit' })), await warns([-2, 1], failed({ outcome: 'daily_limit' })), await warns([-2, -1, 10], { ...failed({ outcome: 'daily_limit' }), alone: [at(4)] })], [[2, false, 1, true], [1, false, 1, false], [2, false, 1, false]]);
    // one between them was saved after all, and only later it was known: they are counted, and not in one row
    const after = error(at(-10), { feedback_id: 80, committed_at: at(-10, 1) });
    assert.deepEqual([await warns([-14, -12, -4], failed(), [after]), await warns([-14, -12, -4, -3], failed(), [after]), await warns([-14, -12, -11, -4], failed(), [after])], [[3, false, 0, false], [4, true, 0, false], [4, true, 0, false]]);
    assert.deepEqual(await warns([-5, -4, -3, 9], undefined), [3, true, 1, false], 'this one was saved');
    // its screen had left: nobody knew then that it was not saved
    const gone = { own: left(T0, { id: 1 }), at: T0 };
    assert.deepEqual([await warns([-2, -1], gone), await warns([-1, 1], gone)], [[2, false, 0, false], [1, false, 1, true]]);
});

test('its own row counts in neither part, also when it was written twice', async () => {
    assert.deepEqual(await both([], { own: error(T0, { id: 1 }) }), ['none', 'none']);
    // the write of a late save goes in first, and the older row is deleted after it
    assert.deepEqual(await both([left(T0), left(at(3)), late(at(3), 2 * MIN)]), ['none', 'saved'], 'a late save that stands there twice was saved');
    assert.deepEqual(await both([error(T0, { server: 'kiosk' })]), [[1, 0], 'none'], 'another server had one in the same ms, and it ended before the answer');
});

test('a sign off before it whose end was found out later: the ones before that are not "the" ones before it', async () => {
    const found = error(at(-5), { feedback_id: 77, committed_at: at(-5, 1) }), then = async (rows, more) => { const s = await sheet(rows, more); return [s.then, s.thenLines[0][1]]; };
    const ONE = ['a sign off before it was not saved', 'One before it, at 10:10 am, was not saved.'], THE = ['the sign off before it was not saved', 'The one before it, at 10:10 am, was not saved.'];
    for (const between of [found, late(at(-10), 2 * MIN), saved(T - 66)]) assert.deepEqual(await then([error(at(-20)), between]), ONE);
    assert.deepEqual([await then([error(at(-20))]), await then([error(at(-20)), late(at(-30), 14 * MIN)])], [THE, THE], 'the older ones say nothing about it');
    assert.deepEqual(await then([error(at(-22)), error(at(-21)), error(at(-20)), found]), ['3 sign offs before it were not saved', '3 sign offs before it were not saved, the last one at 10:10 am.']);
    // one that is older than the counted ones stands between nothing
    assert.deepEqual(await then([error(at(-5)), late(at(-10), 2 * MIN)]), ['the sign off before it was not saved', 'The one before it, at 10:25 am, was not saved.']);
    // and one that waits in memory stands between them too
    assert.deepEqual(await then([error(at(-22)), error(at(-21)), error(at(-20))], { held: [at(-10)] }), ['3 sign offs before it were not saved', '3 sign offs before it were not saved, the last one at 10:10 am.']);
});

test('the daily limit and a row of a wall screen are no sign offs that were not saved', async () => {
    assert.deepEqual(await both([error(at(-1), { outcome: 'daily_limit' }), error(at(1), { outcome: 'daily_limit' }), { ...saved(0), t: null }]), ['none', 'none']);
});

test('a saved feedback without a journey counts on both sides', async () => {
    assert.deepEqual(await both([error(at(-20)), error(at(-10))], { alone: [at(-15)] }), [[1, 0], 'none'], 'only the ones after it are in a row');
    assert.deepEqual(await both([error(at(-20)), error(at(-10))], { alone: [at(-9)] }), ['saved', 'none']);
    assert.deepEqual(await both([left(at(10)), error(at(20))], { alone: [at(10, 30)] }), ['none', [1, 0]], 'the one whose end nobody saw can be that one');
    assert.deepEqual(await both([left(at(10))], { alone: [at(10, 30)] }), ['none', 'saved']);
    assert.deepEqual(await both([left(at(59))], { alone: [at(62)] }), ['none', 'saved'], 'it can be saved after the hour');
    assert.deepEqual(await both([error(at(20))], { alone: [at(20, 1)] }), ['none', [1, 0]], 'an error is never one that was saved');
    // the times are the ones of the sign offs that are left
    const left3 = async (rows, alone) => { const { after: a } = await look(rows, { alone }); return [a.n, a.unknown, a.warns, (Date.parse(a.first) - T0) / MIN, (Date.parse(a.last) - T0) / MIN]; };
    assert.deepEqual([await left3([error(at(10)), left(at(20))], [at(20, 30)]), await left3([left(at(10)), error(at(20))], [at(10, 30)])], [[1, 0, false, 10, 10], [1, 0, false, 20, 20]]);
    assert.deepEqual([await left3([left(at(10)), left(at(20))], [at(10, 30)]), await left3([left(at(10)), left(at(20)), error(at(30))], [])], [[1, 1, false, 20, 20], [3, 2, true, 10, 30]]);
    assert.deepEqual(await left3([left(at(10)), left(at(10, 5))], [at(10, 30)]), [1, 1, false, 10, 10], 'one feedback is only one of the two');
    assert.deepEqual(await left3([error(at(5)), error(at(6)), left(at(10)), error(at(20))], [at(10, 30)]), [3, 0, false, 5, 20], 'the saved one stands between them, so they are not in a row');
    // a saved one without a journey ends the row for the warning too, up to 5 seconds before it as on Maintenance. The number stays
    const amber = async (alone) => { const { after: a } = await look([error(at(5)), error(at(6)), error(at(20))], { alone }); return [a.n, a.warns]; };
    assert.deepEqual([await amber([]), await amber([at(12)]), await amber([at(4)]), await amber([at(19, 56)]), await amber([at(19, 54)])], [[3, true], [3, false], [3, true], [3, false], [3, false]]);
    assert.deepEqual([await amber([at(4, 57)]), await amber([at(4, 54)])], [[3, false], [3, true]], 'one that came up to 5 s after it can be the same visitor');
    const asked = [];
    await look([saved(at(-5)), saved(at(5))], { asked });
    assert.equal(asked.filter((sql) => sql.startsWith('alone')).length, 0, 'a usual day does not ask for it');
});

test('what is not known is never none', async () => {
    const young = { now: at(20) };
    assert.deepEqual(await both([], { ...young, held: [at(5)] }), ['none', 'waiting']);
    assert.deepEqual(await both([], { ...young, held: [at(19, 31)] }), ['none', 'none'], 'one that came less than 30 seconds ago still has time');
    assert.deepEqual([await both([], { held: [at(-3)] }), await both([saved(at(-4))], { held: [at(-3)] })], [['waiting', 'none'], ['waiting', 'none']]);
    assert.deepEqual(await both([saved(at(-2))], { held: [at(-3)] }), ['saved', 'none'], 'a later one was saved');
    const told = (await look([error(at(3))], { ...young, held: [at(5), at(6)] })).after;
    assert.deepEqual([told.state, told.n, told.why], ['unsaved', 1, 'waiting']);
    // the clock of the server was set back, so a row lies ahead of it
    assert.deepEqual(await both([error(at(3)), saved(at(22))], young), ['none', 'clock']);
    assert.deepEqual(await both([error(at(3)), saved(at(75))], young), ['none', 'clock'], 'also when it lies after the hour');
    assert.deepEqual(await both([error(at(3)), saved(at(21))], young), ['none', [1, 0]], 'a minute is only a wrong clock');
    assert.deepEqual(await both([error(at(-5))], { recording: false }), [[1, 0], 'off'], 'nobody knows since when it is off');
    const off = async (rows) => { const { after } = await look(rows, { recording: false }); return [after.state, after.why]; };
    assert.deepEqual([await off([error(at(5))]), await off([error(at(5)), saved(at(70))]), await off([saved(at(70))])], [['unsaved', 'off'], ['unsaved', null], ['none', null]], 'a later one shows that it was still on in the hour');
    // the clean up takes them after 30 days
    assert.deepEqual([await both([], { now: T + 30 * DAY - HOUR }), await both([], { now: T + 30 * DAY - HOUR - 1 }), await both([saved(at(-9))], { now: T + 30 * DAY - HOUR })], [['old', 'none'], ['none', 'none'], ['saved', 'none']]);
});

test('a read that fails gives no answer, and lists that are full are not known', async () => {
    assert.equal(await look([], { broken: ['submission_traces'] }), null);
    const many = (n, from, step, kind = saved) => Array.from({ length: n }, (_, i) => kind(from + i * step));
    assert.deepEqual(await both(many(WINDOW_MAX - 1, T + 1, 1000)), ['none', 'saved']);
    assert.deepEqual(await both(many(WINDOW_MAX, T + 1, 1000)), ['none', 'read']);
    assert.deepEqual(await both(many(NEWEST + 50, at(-60), 1000, error)), [[NEWEST, 0], 'none'], 'as many as Maintenance counts');
    assert.deepEqual(await both([error(at(-5))], { cut: at(-4) }), ['read', 'none']);
    assert.deepEqual(await both([left(at(5))], { cut: at(6) }), ['none', 'read']);
});

// ---- in words: the sheet, and Maintenance on the same rows ----

const js = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
const page = vm.createContext({ console, maintenanceTwinPlan: {}, document: { getElementById: () => null, querySelector: () => null }, window: {}, maintenanceDependencies: require('../../backend/features/maintenance/dependencies') });
vm.runInContext(`${['maintenanceVerdict', 'maintenancePlayback', 'maintenanceSubmissions', 'signOffPast'].map(js).join('\n')}\n;globalThis.past = signOffPast; globalThis.verdict = maintenanceVerdict;`, page);
const plain = (v) => JSON.parse(JSON.stringify(v).replace(/\u202f|\u00a0/g, ' '));

// a day on which every check was fine. to: until when it was read
const STEPS = (state = 'ok') => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, state: key === 'start' ? state : 'ok', testedAt: null }));
const day = (to, { looks = [], ...more } = {}) => {
    const times = Array.from({ length: 28 }, (_, i) => at(-18 + 5 * i)).filter((t) => t <= to);
    return {
        from: at(-20), to, incidents: [], starts: true, stepTimes: true, keptFrom: {}, oldest: { database: 0, kiosk: 0, walk: 0, snap: 0 },
        health: times.flatMap((t) => ['database', 'kiosk'].map((key) => ({ key, t, status: looks.includes(`${key} ${(t - T0) / MIN}`) ? 'warn' : 'ok', summary: '' }))),
        walks: [-3, 27, 57].map((m) => at(m)).filter((t) => t <= to).map((t) => ({ t, state: looks.includes(`walk ${(t - T0) / MIN}`) ? 'warn' : 'ok', steps: STEPS(looks.includes(`walk ${(t - T0) / MIN}`) ? 'warn' : 'ok').map((s) => ({ ...s, testedAt: iso(t) })) })),
        snaps: times.map((t) => ({ t, alarms: 'on', open: true, tablets: { known: 2, online: 2 } })), ...more
    };
};
const FEEDBACK = { id: 1, feedback_id: 1, received_at: iso(T0), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, committed_at: iso(T0 + 67), outcome: 'saved', email_state: 'none', email_ms: null };
async function sheet(rows, { now = T0 + 5 * DAY, own = {}, data = {}, old = false, got, ...more } = {}) {
    const others = got === undefined ? await look(rows, { now, ...more }) : got;
    const [then, after] = plain(page.past.parts({ ...FEEDBACK, ...own }, { at: now, id: 1, moment: { at: T, kind: 'answered' }, data: { ...day(Math.min(now, T + HOUR), data), others } }, old));
    const pick = (part) => part.lines.filter((l) => l.label === 'Sign offs' || l.name === 'Sign offs').map(({ label, text, tone }) => [label, text, tone]);
    return { one: then.one, then: then.short, after: after.short, thenLines: pick(then), afterLines: pick(after), proofs: [then, after].flatMap((p) => p.lines).filter((l) => l.label === 'Sign offs' || l.name === 'Sign offs').map((l) => l.proof), all: after.lines };
}
const ONE_LINE = 'Known at 10:30 am and in the hour after: no fault', USUAL = { one: ONE_LINE, then: 'no fault was open', after: 'no fault was found', thenLines: [], afterLines: [], proofs: [] };
const parted = ({ all, ...rest }) => rest;

test('a usual day stays one line and says nothing about the others', async () => {
    for (const rows of [[], [saved(at(-5)), saved(at(5))], [error(at(-9)), saved(at(-5))], [saved(at(-5)), error(at(61))]]) assert.deepEqual(parted(await sheet(rows)), USUAL);
});

test('in words, the ones that were not saved, in the lines and in the title of their part', async () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => error(at(4 * i + 3)));
    assert.deepEqual(parted(await sheet([error(at(-40)), saved(at(-30)), error(at(-9)), error(at(-8)), error(at(-7)), left(at(-6)), ...thirteen])), {
        one: '', then: 'the 4 sign offs before it have no save on record', after: '13 sign offs were not saved',
        thenLines: [['Sign offs', 'The 4 sign offs before it have no save on record, the last one at 10:24 am.', 'wait']],
        afterLines: [['10:33 am', '13 others were not saved, the last one at 11:21 am.', 'wait']],
        proofs: ['The journey records of these 4 sign offs. The first one came in at 10:21:00 am, the last one at 10:24:00 am.', 'The journey records of these 13 sign offs. The first one came in at 10:33:00 am, the last one at 11:21:00 am.']
    });
    // one alone is no warning, and it still ends the one line
    const single = await sheet([error(at(-9)), left(at(20))]);
    assert.deepEqual(parted(single), {
        one: '', then: 'the sign off before it was not saved', after: 'another sign off has no save on record',
        thenLines: [['Sign offs', 'The one before it, at 10:21 am, was not saved.', 'none']], afterLines: [['10:50 am', 'Another one has no save on record.', 'none']],
        proofs: ['The journey record of that sign off, which came in at 10:21:00 am.', 'The journey record of that sign off, which came in at 10:50:00 am.']
    });
    // its end was only known after this one was answered
    assert.deepEqual((await sheet([left(at(0, -10))])).afterLines, [['Sign offs', 'One that came in before it, at 10:29 am, has no save on record. That was only known later.', 'none']]);
    // the one before it can be of another day, and a long row is counted like on Maintenance
    assert.match((await sheet([error(at(-14 * 60))])).thenLines[0][1], /^The one before it, on Mon.* 8:30 pm, was not saved\.$/);
    assert.equal((await sheet(Array.from({ length: 1284 }, (_, i) => error(T + 1 + i * 2000)))).after, '1,284 sign offs were not saved');
});

test('in words, until when it was read, and what stands beside it', async () => {
    const rows = [error(at(3)), error(at(4))], NOW = { now: at(20) };
    assert.deepEqual([(await sheet(rows, NOW)).after, (await sheet(rows, { ...NOW, old: true })).after, (await sheet(rows.slice(1), NOW)).after], ['2 sign offs were not saved so far', '2 sign offs were not saved by 10:50 am', 'another sign off was not saved']);
    assert.equal((await sheet(rows, { own: { outcome: 'error', committed_at: null, feedback_id: null } })).after, 'this sign off was not saved, and 2 more sign offs were not saved');
    assert.equal((await sheet(rows, { own: { email_state: 'failed', email_ms: 900 } })).after, 'the email failed, and 2 sign offs were not saved');
    assert.equal((await sheet(rows, { held: [at(5)], ...NOW })).afterLines[0][1], '2 others were not saved, the last one at 10:34 am. Some more are not in the record yet.');
    assert.equal((await sheet(rows, { recording: false })).afterLines[0][1], '2 others were not saved, the last one at 10:34 am. The server keeps no record of sign offs now, so more can be missing.');
});

test('in words, when it is not known: the title says so, and never "no fault"', async () => {
    const NONE = { state: 'none', why: null, n: 0, unknown: 0, warns: false, first: null, last: null }, no = (why) => ({ ...NONE, state: 'unread', why });
    // an answer without this part, from a read that failed, counts the same
    for (const got of [null, undefined, {}]) {
        const s = await sheet([], got === undefined ? { broken: ['submission_traces'] } : { got });
        assert.deepEqual([s.one, s.then, s.after, s.thenLines, s.afterLines], ['', 'the sign offs before it could not be read', 'the other sign offs could not be read',
            [['Sign offs', 'Whether the sign offs before it were saved could not be read.', 'none']], [['Sign offs', 'Whether others were saved after it could not be read.', 'none']]]);
    }
    const said = async (why) => { const s = await sheet([], { got: { before: NONE, after: no(why) } }); return [s.one, s.then, s.after, s.afterLines[0][1]]; };
    assert.deepEqual(await said('waiting'), ['', 'no fault was open', 'the other sign offs are not known', 'Some sign offs after it are not in the record yet, so whether they were saved is not known.']);
    assert.deepEqual(await said('clock'), ['', 'no fault was open', 'the other sign offs are not known', 'The clock of the server was put back, so whether others were saved after it is not known.']);
    assert.deepEqual(await said('off'), ['', 'no fault was open', 'the other sign offs are not known', 'The server keeps no record of sign offs now, so whether others were saved after it is not known.']);
    const before = async (why) => { const s = await sheet([], { got: { before: no(why), after: NONE } }); return [s.one, s.then, s.after, s.thenLines[0][1]]; };
    assert.deepEqual(await before('waiting'), ['', 'the sign offs before it are not known', 'no fault was found', 'Some sign offs before it are not in the record yet, so whether they were saved is not known.']);
    assert.deepEqual(await before('old'), ['', 'the sign offs before it are no longer kept', 'no fault was found', 'The sign offs before it are no longer kept.']);
    // the same words only once
    const part = await sheet([], { got: null, data: { snaps: null } });
    assert.deepEqual([part.then, part.after], ['the sign offs before it could not be read', 'the other sign offs could not be read']);
    const lost = await sheet([], { got: null, data: { incidents: null, health: null, walks: null, snaps: null, oldest: {} } });
    assert.deepEqual([lost.then, lost.after], ['the faults and the sign offs before it could not be read', 'the faults and the other sign offs could not be read']);
});

test('a check that needed a look without an alarm has a line of its own, and the title only when nothing else is there', async () => {
    const looked = (s) => s.all.filter((l) => /look/.test(l.text)).map(({ label, name, text, tone, proof }) => [label, name, text, tone, proof]);
    const path = await sheet([], { data: { looks: ['walk 27', 'walk 57'] } });
    assert.deepEqual([path.one, path.then, path.after], ['', 'no fault was open', 'no fault was found, but checks needed a look']);
    assert.deepEqual(looked(path), [['10:57 am', 'Visitor path', '2 checks needed a look at "Start screen".', 'wait', 'The visitor path checks between 10:57:00 am and 11:27:00 am say so.']]);
    const db = await sheet([], { data: { looks: ['database 2'] } });
    assert.deepEqual([db.after, looked(db)], ['no fault was found, but a check needed a look', [['10:32 am', 'Database', 'A check needed a look.', 'wait', 'The System Health check of 10:32:00 am says so.']]]);
    // beside the ones that were not saved it keeps its line and leaves the title
    const both = await sheet([error(at(9)), error(at(10))], { data: { looks: ['walk 27'] } });
    assert.deepEqual([both.after, looked(both).length], ['2 sign offs were not saved', 1]);
    // one of before it belongs to the first part
    assert.deepEqual([(await sheet([], { data: { looks: ['walk -3'] } })).after, (await sheet([], { data: { looks: ['walk -3'] } })).then], ['no fault was found', 'no fault was open, but a check needed a look']);
});

test('Maintenance and the sheet say the same about the same rows', async () => {
    // what Maintenance says when the page is opened at this time
    const maintenance = async (rows, now, own) => {
        const saves = count(await read({ run: table(rows, { own }), savedAlone: async () => ({ rows: [], cut: null }), now }));
        return { saves, ...plain(page.verdict.signOffs({ readiness: { saves } }, now)) };
    };
    // the 13 of the review, read an hour later: both have the number, the last time and the amber mark
    const rows = Array.from({ length: 13 }, (_, i) => error(at(4 * i + 3))), real = await maintenance(rows, T + HOUR), its = await sheet(rows, { now: T + HOUR });
    assert.deepEqual([real.text, real.warns, its.after, its.afterLines[0]], ['The newest 13 sign offs were not saved, the last one at 11:21 am.', true, '13 sign offs were not saved', ['10:33 am', '13 others were not saved, the last one at 11:21 am.', 'wait']]);
    // every mix of up to five sign offs after it, at the end of the hour
    const KINDS = [saved, error, left, unsure], seen = new Set();
    for (let mix = 0; mix < KINDS.length ** 5; mix++) {
        const list = [0, 1, 2, 3, 4].map((i) => KINDS[Math.floor(mix / KINDS.length ** i) % KINDS.length](at(6 * i + 5))), m = await maintenance(list, T + HOUR), { after } = await look(list, { now: T + HOUR }), why = `mix ${mix}`;
        seen.add(m.saves.state + m.warns);
        assert.ok(after.n >= m.n, why);
        if (m.warns) assert.equal(after.warns, true, why);
        if (after.state === 'saved') assert.equal(m.saves.state, 'saved', why);
        if (m.n) assert.deepEqual([after.last, after.unknown >= m.saves.unknown], [m.saves.last, true], why);
    }
    assert.deepEqual([...seen].sort(), ['savedfalse', 'unsavedfalse', 'unsavedtrue']);
    // the ones that came after the hour are not of this sheet: Maintenance warns, and the sheet names its own time
    const later = [1, 2, 3].map((i) => error(at(70 + i)));
    assert.deepEqual([(await maintenance(later, at(80))).warns, (await sheet(later, { now: at(80) })).one], [true, ONE_LINE]);
    // and the first part has what Maintenance said just before this one came in
    const run = [saved(at(-30)), error(at(-9)), left(at(-8)), unsure(at(-7))], then = await maintenance(run, T0 - 1, null), { before } = await look(run);
    assert.deepEqual([before.n, before.unknown, before.warns, before.last], [3, 2, true, iso(at(-7))]);
    assert.deepEqual([then.n, then.saves.unknown, then.warns, then.saves.last], [3, 2, true, iso(at(-7))]);
});
// <Jun Kai end>
