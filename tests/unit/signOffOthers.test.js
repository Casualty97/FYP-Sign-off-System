// Owner: Role 3, Jun Kai.
// The other sign offs around one sign off that were not saved, in the two past parts of its sheet: what counts comes from the
// rules of Maintenance (maintenance/realSaves.js), and the two never say different things about the same rows. The statements
// run in SQLite. Run: npm run test:unit
process.env.TZ = 'Asia/Singapore';
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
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
    db.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, server TEXT, received_at TEXT, outcome TEXT, feedback_id INTEGER, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER, reply_ms INTEGER, committed_at TEXT)');
    const add = db.prepare('INSERT INTO submission_traces (id, server, received_at, outcome, feedback_id, line_ms, gate_ms, save_ms, reply_ms, committed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    [own, ...rows].filter(Boolean).forEach((r, i) => add.run(r.id || i + 10, r.server || 'main', r.t === null ? null : iso(r.t), r.outcome, r.feedback_id, r.line_ms, r.gate_ms, r.save_ms, r.reply_ms, r.committed_at === null ? null : iso(r.committed_at)));
    return async (sql, params = []) => {
        asked.push(sql);
        if (broken.some((word) => sql.includes(word))) throw new Error('no answer');
        return db.prepare(sql).all(...params.map((p) => (p instanceof Date ? iso(+p) : p)));
    };
}
// alone: the times of saved feedback that no journey belongs to. held: when the sign offs came in that wait in memory
const look = (rows, { alone = [], cut = null, held = [], now = T0 + 5 * DAY, recording = true, asked = [], ...more } = {}) => others({
    run: table(rows, { ...more, asked }), own: OWN, at: T, until: T + HOUR, now, recording: () => recording, held: (from, to) => held.filter((t) => t >= from && t <= to).length,
    savedAlone: async (from, to) => { asked.push(`alone ${from} ${to}`); return { rows: alone.filter((t) => t >= from && t <= to).sort((a, b) => b - a).map((t, i) => ({ id: 9000 + i, t })), cut }; }
});
const short = (a) => (a.state === 'unsaved' ? [a.n, a.unknown] : a.state === 'unread' ? a.why : a.state);
const both = async (rows, more) => { const got = await look(rows, more); return [short(got.before), short(got.after)]; };

test('the ones before it count in a row up to its answer, the ones after it for an hour', async () => {
    const rows = [error(at(-90)), saved(at(-50)), error(at(-20)), error(at(-10)), error(at(-1)), saved(at(5)), error(at(6)), saved(at(7)), error(at(59)), error(at(61))];
    const got = await look(rows);
    assert.deepEqual(got, {
        before: { state: 'unsaved', why: null, n: 3, unknown: 0, warns: true, first: iso(at(-20)), last: iso(at(-1)) },
        after: { state: 'unsaved', why: null, n: 2, unknown: 0, warns: false, first: iso(at(6)), last: iso(at(59)) }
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

test('nothing in the first part was only known later', async () => {
    // each row came before the answer. name, the row, what the first part says, what the second one says
    for (const [name, row, before, after] of [
        ['a save that failed before it', error(T - 47), [1, 0], 'none'], ['one that failed 1 ms after it', error(T - 46), 'none', [1, 0]],
        ['one that was saved in the ms of the answer', saved(T - 67), 'saved', 'none'],
        // nobody saw its end: from 30 seconds on Maintenance says that it is not on record
        ['one whose screen had left, 30 seconds before', left(T - 30 * SEC), [1, 1], 'none'], ['and less than that', left(T - 30 * SEC + 1), 'none', [1, 1]],
        // the server looks for the end of a commit for 15 minutes, and the row does not say when it was found
        ['a save that failed after 5 s: whether it was saved can have been found out later', error(at(-10), { save_ms: 5000 }), [1, 1], 'none'], ['a quicker one', error(at(-10), { save_ms: 4999 }), [1, 0], 'none'],
        ['a slow one 16 minutes before', error(T - 16 * MIN, { save_ms: 5000 }), [1, 0], 'none'], ['a slow one a ms after that', error(T - 16 * MIN + 1, { save_ms: 5000 }), [1, 1], 'none'],
        ['one that nobody could check', unsure(at(-10)), [1, 1], 'none']
    ]) assert.deepEqual(await both([row]), [before, after], name);
    // a save that was found out later ends no row before that can have been known, and is never told as not saved
    const row = [error(at(-12)), error(at(-11))];
    assert.deepEqual(await both([...row, late(at(-3), 2 * MIN)]), [[2, 0], 'none']);
    assert.deepEqual(await both([...row, error(at(-3), { feedback_id: 77, committed_at: at(-3, 1) })]), [[2, 0], 'none'], 'the answer was an error, and it was saved all the same');
    assert.deepEqual([await both([error(at(-40)), late(T - 16 * MIN, 2 * MIN)]), await both([error(at(-40)), late(T - 16 * MIN + 1, 2 * MIN)])], [['saved', 'none'], [[1, 0], 'none']]);
    // what comes later changes nothing of it, whatever it is
    const base = (await look(row)).before;
    for (const more of [[error(at(1))], [saved(at(1))], [left(at(1))], [late(at(1), MIN)]]) assert.deepEqual((await look([...row, ...more])).before, base);
    assert.deepEqual((await look(row, { alone: [at(1)], held: [at(1)] })).before, base);
});

test('its own row counts in neither part, also when it was written twice', async () => {
    assert.deepEqual(await both([], { own: error(T0, { id: 1 }) }), ['none', 'none']);
    // the write of a late save goes in first, and the older row is deleted after it
    assert.deepEqual(await both([left(T0), left(at(3)), late(at(3), 2 * MIN)]), ['none', 'saved'], 'a late save that stands there twice was saved');
    assert.deepEqual(await both([error(T0, { server: 'kiosk' })]), [[1, 0], 'none'], 'another server had one in the same ms, and it ended before the answer');
});

test('the daily limit and a row of a wall screen are no sign offs that were not saved', async () => {
    assert.deepEqual(await both([error(at(-1), { outcome: 'daily_limit' }), error(at(1), { outcome: 'daily_limit' }), { ...saved(0), t: null }]), ['none', 'none']);
});

test('a saved feedback without a journey counts on both sides', async () => {
    assert.deepEqual(await both([error(at(-20)), error(at(-10))], { alone: [at(-15)] }), [[1, 0], 'none'], 'only the ones after it are in a row');
    assert.deepEqual(await both([error(at(-20)), error(at(-10))], { alone: [at(-9)] }), ['saved', 'none']);
    assert.deepEqual(await both([left(at(10)), error(at(20))], { alone: [at(10, 30)] }), ['none', [1, 0]], 'the one whose end nobody saw can be that one');
    assert.deepEqual(await both([left(at(10))], { alone: [at(10, 30)] }), ['none', 'saved']);
    assert.deepEqual(await both([error(at(20))], { alone: [at(20, 1)] }), ['none', [1, 0]], 'an error is never one that was saved');
    const asked = [];
    await look([saved(at(-5)), saved(at(5))], { asked });
    assert.equal(asked.filter((sql) => sql.startsWith('alone')).length, 0, 'a usual day does not ask for it');
});

test('what is not known is never none', async () => {
    const young = { now: at(20) };
    assert.deepEqual(await both([], { ...young, held: [at(5)] }), ['none', 'waiting']);
    assert.deepEqual(await both([], { ...young, held: [at(19, 31)] }), ['none', 'none'], 'one that came less than 30 seconds ago still has time');
    assert.deepEqual(await both([], { held: [at(-3)] }), ['waiting', 'none']);
    assert.deepEqual(await both([saved(at(-2))], { held: [at(-3)] }), ['saved', 'none'], 'a later one was saved');
    const told = (await look([error(at(3))], { ...young, held: [at(5), at(6)] })).after;
    assert.deepEqual([told.state, told.n, told.why], ['unsaved', 1, 'waiting']);
    // the clock of the server was set back, so a row lies ahead of it
    assert.deepEqual(await both([error(at(3)), saved(at(22))], young), ['none', 'clock']);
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
// <Jun Kai end>
