// Owner: Role 3, Jun Kai.
// Unit tests for the campaign goal in the School Impact Report (backend/features/archive/exportRoutes.js): the CSV and the
// PDF measure against the goal that staff set in Kiosk Settings, and name no goal when there is none. The real routes and
// the real settings store run on a settings file in a temp folder, with a stand in for the database.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-goal-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = () => {};

let rows = [];
const ask = (sql, params, done) => setImmediate(() => typeof done === 'function' && done(null, /like_counts/.test(sql) ? rows : []));
const file = require.resolve('../../backend/core/db');
const pool = { on() {}, query: ask, promise: () => ({ query: async () => [[]] }) };
require.cache[file] = { id: file, filename: file, loaded: true, exports: { all: ask, get: ask, run: ask, query: ask, pool, sidePool: () => pool, onNewPool() {} } };

const SAVED = at('parametersConfig.json');
const save = (campaignSettings) => fs.writeFileSync(SAVED, JSON.stringify({ campaignSettings }));
process.env.PULSE_CAMPAIGN_GOAL = '3'; // the old source of the goal: it must not turn up anywhere below
fs.writeFileSync(SAVED, '{"campaignSettings":{"enabled":true,"pulseGoal":4'); // damaged before this server ever read it
const routes = require('../../backend/features/archive/exportRoutes');

const get = (url) => new Promise((resolve, reject) => {
    const req = { method: 'GET', url, originalUrl: url, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, socket: {}, get() {},
        session: { user: { id: 1, username: 'tester', role: 'system_admin' }, data_export_unlocked: true, data_export_unlock_time: new Date() } };
    const done = (body) => { resolve(Buffer.isBuffer(body) ? body.toString('latin1') : String(body)); return res; };
    const res = { statusCode: 200, on() {}, once() {}, set() { return res; }, setHeader() {}, getHeader() {}, type() { return res; }, status(code) { res.statusCode = code; return res; }, send: done, end: done, json: (value) => done(JSON.stringify(value)) };
    routes.handle(req, res, (error) => reject(error || new Error('no route')));
});
// what the two files say: [goal and progress in the CSV, the line of the PDF]
async function said() {
    const csv = await get('/school-impact/csv');
    const cell = (name) => new RegExp(`^"?${name}"?,"?([^"\\n]*?)"?\\r?$`, 'm').exec(csv)?.[1];
    const pdf = (await get('/school-impact/pdf')).replace(/\\([()])/g, '$1');
    return [cell('Campaign Goal'), cell('Campaign Progress %'), /\((Campaign progress: .*|Pledges this month: .*)\) Tj/.exec(pdf)?.[1]];
}
const pledges = (count) => Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'A', comment: 'I pledge to walk', metadata: '{}', created_at: new Date(), like_count: 0 }));

test('settings that could not be read give no goal, not the built in one', async () => {
    rows = pledges(5);
    const none = 'Not known, the kiosk settings could not be read';
    assert.deepEqual(await said(), [none, 'N/A', `Pledges this month: 5. Campaign goal: ${none}`]);
});

test('the report measures against the goal of Kiosk Settings, and follows a change at once', async () => {
    rows = pledges(5);
    save({ enabled: true, pulseGoal: 40 });
    assert.deepEqual(await said(), ['40', '13', 'Campaign progress: 5/40 pledges (13%)']);
    save({ enabled: true, pulseGoal: 20 });
    assert.deepEqual(await said(), ['20', '25', 'Campaign progress: 5/20 pledges (25%)']);
    save({ enabled: true, pulseGoal: 2 });
    assert.deepEqual(await said(), ['2', '100', 'Campaign progress: 5/2 pledges (100%)']);
    rows = [];
    assert.deepEqual(await said(), ['2', '0', 'Campaign progress: 0/2 pledges (0%)']);
});

test('without a campaign the report says so and measures nothing', async () => {
    rows = pledges(5);
    for (const enabled of [false, undefined]) {
        save({ enabled, pulseGoal: 40 });
        const none = 'None, Smart campaign is off in Kiosk Settings';
        assert.deepEqual(await said(), [none, 'N/A', `Pledges this month: 5. Campaign goal: ${none}`]);
    }
    for (const pulseGoal of [0, -5, '', null, 'many']) {
        save({ enabled: true, pulseGoal });
        assert.deepEqual(await said(), ['None is set in Kiosk Settings', 'N/A', 'Pledges this month: 5. Campaign goal: None is set in Kiosk Settings'], String(pulseGoal));
    }
});

test('a file that breaks later keeps the goal this server read last', async () => {
    rows = pledges(5);
    save({ enabled: true, pulseGoal: 40 });
    await said();
    fs.writeFileSync(SAVED, '{"campaignSettings":{"ena');
    assert.deepEqual(await said(), ['40', '13', 'Campaign progress: 5/40 pledges (13%)']);
});
// <Jun Kai end>
