// Owner: Role 3, Jun Kai.
// Unit tests for the 24-hour strip of the System Health cards. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const history = require('../../backend/features/health/history');

const HALF = 30 * 60 * 1000;
const FROM = Date.UTC(2026, 10, 11, 16, 0); // midnight in Singapore

test('one letter per half hour, oldest first, and "-" where nothing was checked', () => {
    const rows = [
        { key: 'database', t: FROM + 1000, status: 'ok' },
        { key: 'database', t: FROM + 2 * HALF + 5000, status: 'ok' }
    ];
    assert.deepEqual(history.slotsOf(rows, { from: FROM, slots: 4 }), { database: 'o-o-' });
});

test('a block shows the worst result in it', () => {
    const rows = [
        { key: 'kiosk', t: FROM + 60000, status: 'ok' },
        { key: 'kiosk', t: FROM + 120000, status: 'down' },
        { key: 'kiosk', t: FROM + 180000, status: 'warn' },
        { key: 'kiosk', t: FROM + HALF + 60000, status: 'unknown' },
        { key: 'kiosk', t: FROM + HALF + 120000, status: 'ok' },
        { key: 'kiosk', t: FROM + 2 * HALF + 60000, status: 'unknown' }
    ];
    assert.deepEqual(history.slotsOf(rows, { from: FROM, slots: 3 }), { kiosk: 'dou' });
});

test('results outside the 24 hours and unknown words are left out; each check has its own strip', () => {
    const rows = [
        { key: 'disk', t: FROM - 1, status: 'down' },
        { key: 'disk', t: FROM + 48 * HALF, status: 'down' },
        { key: 'disk', t: FROM + 47 * HALF, status: 'warn' },
        { key: 'email', t: FROM, status: 'broken' },
        { key: 'email', t: FROM + HALF, status: 'ok' }
    ];
    const out = history.slotsOf(rows, { from: FROM });
    assert.equal(out.disk.length, 48);
    assert.equal(out.disk, `${'-'.repeat(47)}w`);
    assert.equal(out.email, `-o${'-'.repeat(46)}`);
    assert.deepEqual(history.slotsOf([], { from: FROM }), {});
});

// ---------- the times beside the blocks ----------
const MIN = 60 * 1000;
const at = (key, status, ...minutes) => minutes.map((m) => ({ key, status, t: FROM + m * MIN }));
const stretches = (rows, now = 60, more = {}) => history.stretchesOf(rows, { from: FROM, now: FROM + now * MIN, everySeconds: 300, ...more });

test('results in a row are one stretch with the times of the first and the last one; the order of the rows does not matter', () => {
    const rows = [...at('kiosk', 'ok', 30, 1), ...at('kiosk', 'down', 25, 15, 20), ...at('disk', 'ok', 5)];
    assert.deepEqual(stretches(rows), { kiosk: { total: { d: 1 }, list: [{ state: 'd', from: FROM + 15 * MIN, to: FROM + 25 * MIN, count: 3 }] } });
});

test('a healthy result and another state both end a stretch', () => {
    const list = stretches([...at('kiosk', 'ok', 0, 10, 30), ...at('kiosk', 'down', 5, 15), ...at('kiosk', 'warn', 20, 25)]).kiosk.list;
    assert.deepEqual(list.map((one) => [one.state, (one.from - FROM) / MIN, (one.to - FROM) / MIN, one.count]), [['d', 5, 5, 1], ['d', 15, 15, 1], ['w', 20, 25, 2]]);
});

test('a long time without a result ends it; for the mail login that time is longer, as in the recorder', () => {
    const count = (key, ...minutes) => stretches([...at(key, 'ok', 0), ...at(key, 'down', ...minutes)], 200)[key].list.length;
    assert.equal(count('kiosk', 5, 16), 1);
    assert.equal(count('kiosk', 5, 17), 2);
    assert.equal(count('email', 5, 46), 1);
    assert.equal(count('email', 5, 47), 2);
    for (const seconds of [60, 300, 3600]) {
        const recorder = require('../../backend/features/aiops/healthRecorder').createRecorder({ checks: () => ({}), db: () => ({}), getSettings: () => ({ healthEverySeconds: seconds }) });
        for (const key of ['kiosk', 'email']) assert.equal(history.gapMs(key, seconds), recorder.maxAgeMs(key), `${key} ${seconds}`);
    }
});

test('it still has that state only when the newest result is in it and is not old; the first result may have begun earlier', () => {
    const last = (rows, now) => { const one = stretches(rows, now).kiosk.list.at(-1); return [one.still, one.first]; };
    assert.deepEqual(last([...at('kiosk', 'ok', 0), ...at('kiosk', 'down', 5, 10)], 21), [true, undefined]);
    assert.deepEqual(last([...at('kiosk', 'ok', 0), ...at('kiosk', 'down', 5, 10)], 22), [undefined, undefined]);
    assert.deepEqual(last([...at('kiosk', 'down', 5, 10), ...at('kiosk', 'ok', 15)], 16), [undefined, true]);
});

test('a result from before the clock was set back does not count as the newest one, and one from before the 24 hours is left out', () => {
    const rows = [...at('kiosk', 'down', -5, 90), ...at('kiosk', 'ok', 5)];
    assert.deepEqual(stretches(rows, 10), {});
});

test('the answer of the server holds both, from one question to the database', async () => {
    const file = require.resolve('../../backend/core/db'), before = require.cache[file], asked = [];
    const now = FROM + 24 * 60 * MIN - 1;
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { all(sql, params, done) { asked.push(params); done(null, at('kiosk', 'ok', 1, 11).concat(at('kiosk', 'down', 6)).map((row) => ({ check_key: row.key, t: String(row.t), status: row.status }))); } } };
    try {
        const answer = await history.lastDay(now);
        assert.deepEqual([asked.length, answer.from, answer.checks.kiosk.slice(0, 2)], [1, FROM, 'd-']);
        assert.deepEqual(answer.stretches, { kiosk: { total: { d: 1 }, list: [{ state: 'd', from: FROM + 6 * MIN, to: FROM + 6 * MIN, count: 1 }] } });
    } finally { if (before) require.cache[file] = before; else delete require.cache[file]; }
});

test('of each state the newest ones are sent, and how many there were', () => {
    const rows = [];
    for (let m = 0; m < 300; m += 5) rows.push(...at('kiosk', m % 10 ? 'ok' : m === 0 ? 'warn' : 'down', m));
    const { total, list } = stretches(rows, 300).kiosk;
    assert.deepEqual(total, { w: 1, d: 29 });
    assert.equal(list.length, 1 + history.STRETCHES_SENT);
    assert.equal(list[0].state, 'w');
    assert.equal(list.at(-1).from, FROM + 290 * MIN);
    assert.equal(list[1].from, FROM + 200 * MIN);
});
// <Jun Kai end>
