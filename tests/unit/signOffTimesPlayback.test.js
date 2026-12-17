// Owner: Role 3, Jun Kai.
// The sign off timing (backend/features/maintenance/signOffTimes.js) fed by the real playback read
// (backend/features/maintenance/playback.js load), so both sides agree on the shape of a health row. The database module
// is replaced by a fake before playback asks for it: nothing here reaches a database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const DB = path.join(__dirname, '..', '..', 'backend', 'core', 'db.js');
const MIN = 60000;
const T0 = Date.UTC(2026, 11, 14, 2, 0);

// a stand in for core/db: only the health read answers, every other table is empty
const healthRows = [
    { check_key: 'database', t: T0 + 5 * MIN, status: 'warn', summary: '1800 ms' },
    { check_key: 'database', t: T0 + 10 * MIN, status: 'ok', summary: '' },
    { check_key: 'kiosk', t: T0 + 5 * MIN, status: 'ok', summary: '' }
];
require.cache[DB] = {
    id: DB, filename: DB, loaded: true,
    exports: { all: (sql, params, done) => done(null, /FROM health_check_results/.test(sql) ? healthRows : []) }
};

const playback = require('../../backend/features/maintenance/playback');
const times = require('../../backend/features/maintenance/signOffTimes');

const step = (median, p90) => ({ n: 40, median, p90, floor: 25 });
const PAST = { steps: { line: step(2, 6), gate: step(3, 8), save: step(40, 90), reply: step(4, 10) } };
const journeys = async () => Array.from({ length: 5 }, (_, i) => ({
    received_at: new Date(T0 + (i + 1) * MIN).toISOString(), outcome: 'saved', feedback_id: i + 1,
    line_ms: 2, gate_ms: 3, save_ms: 700, reply_ms: 4, waited_behind: 0
}));

test('a slow save is read against the database health rows that playback gives', async () => {
    const win = { from: T0, to: T0 + 30 * MIN };
    const data = await playback.load(win.from, win.to, { journeys, readEpisodes: async () => null });
    assert.equal(data.health.length, 3);
    times.forget();
    const out = await times.forStretch({ id: 1, detector: 'services', kind: 'slow', subject: 'database' },
        { visitors: 'ok', journeysCut: false }, data, win, {
            now: T0 + 60 * MIN, dbCheck: () => null, readUsual: async () => PAST, archivesIn: async () => []
        });
    const save = out.causes.find((c) => c.cause === 'save');
    assert.equal(save.verdict, 'supported');
    assert.doesNotMatch(save.because, /No database health check ran/);
    assert.match(save.because, /slow or down 1 of 2 times/);
});
// <Jun Kai end>
