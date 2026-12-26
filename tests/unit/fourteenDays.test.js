// Owner: Role 3, Jun Kai.
// Fourteen days of the server's own clocks with a made up clock, in a few seconds: the opening hours, the measurements of
// the PC, and the clean up of old sign offs and audit lines. Each daily job must run once for each day, and no timer and no
// file may pile up from day to day. The database answers "nothing there", the files lie in a temporary folder, and no program is
// started. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the opening hours count in the time of the PC
process.env.KIOSK_AUTOMATION = 'on';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const asked = [];
const answer = (sql, args) => { asked.push({ at: Date.now(), sql: String(sql).replace(/\s+/g, ' ').trim() }); return args.reverse().find((a) => typeof a === 'function'); };
const db = {
    all: (sql, ...rest) => answer(sql, rest)(null, []),
    get: (sql, ...rest) => answer(sql, rest)(null, { count: 0 }),
    run: (sql, ...rest) => answer(sql, rest).call({ changes: 0 }, null, { affectedRows: 0 }),
};
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fourteen-days-'));
const paths = require('../../backend/core/paths');
paths.DATA = folder;
paths.UPLOADS = path.join(folder, 'uploads');
paths.dataFile = (name) => path.join(folder, name);

const MINUTE = 60 * 1000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const START = Date.parse('2026-12-24T12:00:30+08:00'); // over a month and a year that end
const DAYS = 14;
const settle = async () => { for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve)); };

test('fourteen days: every daily job runs once a day, and no timer, event or file is left over', async (t) => {
    const printed = [];
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { printed.push(parts.map(String).join(' ')); });
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
    t.mock.method(os, 'uptime', () => 3600 + (Date.now() - START) / 1000); // goes on with the clock: else the clean ups wait, as after a clock that was set

    // every timer that is set and neither ran nor was stopped
    const open = new Set();
    for (const [set, clear, again] of [['setTimeout', 'clearTimeout', false], ['setInterval', 'clearInterval', true]]) {
        const [realSet, realClear] = [globalThis[set], globalThis[clear]];
        globalThis[set] = (callback, ...rest) => { const timer = realSet((...args) => { if (!again) open.delete(timer); return callback(...args); }, ...rest); open.add(timer); return timer; };
        globalThis[clear] = (timer) => { open.delete(timer); return realClear(timer); };
        t.after(() => { globalThis[set] = realSet; globalThis[clear] = realClear; });
    }

    // the opening hours: 7 am to 10 pm every day
    const control = require('../../backend/features/serverControl/control');
    const schedules = [{ id: 1, schedule_name: 'Opening hours', action: 'active', schedule_type: 'daily', start_time: '07:00', end_time: '22:00', is_active: true }];
    t.mock.method(control, 'readSchedulesConfig', () => ({ schedules })); // read 20,000 times
    t.mock.method(control, 'readModeConfig', () => ({ mode: 'auto' }));
    const history = control.readAutomation;
    let kept = null;
    t.mock.method(control, 'readAutomation', () => (kept = kept || history()));
    t.mock.method(control, 'resolveKioskStatus', (done) => done({ running: true })); // no request and no program
    const events = [];
    const record = control.recordEvent;
    t.mock.method(control, 'recordEvent', (type, ...rest) => { events.push({ type, at: Date.now() }); kept = null; return record(type, ...rest); });

    // the measurements of the PC, without reading the PC (os.cpus can take 18 ms on a busy Windows, and is asked 20,000 times)
    t.mock.method(os, 'cpus', () => { const ran = Date.now() - START; return [{ times: { user: ran / 4, nice: 0, sys: 0, idle: ran * 3 / 4, irq: 0 } }]; });
    const collect = require('../../backend/features/hardware/collect');
    t.mock.method(collect, 'detectGpu', async () => ({ source: 'none', name: null }));
    t.mock.method(collect, 'gpu', async () => null);
    t.mock.method(collect, 'disk', async () => ({ percent: 50, usedGb: 100, totalGb: 200 }));
    const summed = [];
    t.mock.method(require('../../backend/features/hardware/daily'), 'rollUp', async () => { summed.push(new Date().toISOString().slice(0, 10)); });

    require('../../backend/features/serverControl/scheduler').start();
    require('../../backend/features/hardware/sampler').start();
    require('../../backend/features/archive/retention').initializeCleanup();

    const files = () => fs.readdirSync(folder, { recursive: true }).sort();
    let timersAfterADay = 0, filesAfterADay = null;
    for (let minute = 1; minute <= DAYS * 24 * 60; minute += 5) {
        t.mock.timers.tick(5 * MINUTE);
        await settle();
        if (minute === 24 * 60 + 1) [timersAfterADay, filesAfterADay] = [open.size, files()];
    }
    const until = START + DAYS * DAY;
    const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit' });
    const perDay = (part) => asked.filter((a) => a.sql.includes(part)).length / DAYS;

    // the kiosk opened and closed once a day, at the minute of the policy
    const days = events.filter((e) => e.at <= until);
    assert.deepEqual([...new Set(days.map((e) => `${e.type} ${clock(e.at)}`))].sort(), ['off 22:00', 'on 07:00']);
    assert.equal(days.filter((e) => e.type === 'off').length, DAYS);
    assert.equal(days.filter((e) => e.type === 'on').length, DAYS);

    // each finished UTC day is summed up once, the day of the start included
    assert.equal(summed.length, DAYS + 1);
    assert.equal(new Set(summed).size, summed.length);

    // old sign offs four times a day and old audit lines once a day, and one time more each after the start
    assert.equal(Math.round(perDay("LOWER(f.data_retention) IN ('temporary'") * DAYS), 4 * DAYS + 1);
    assert.equal(Math.round(perDay('FROM audit_logs') * DAYS), DAYS + 1, asked.map((a) => a.sql).filter((s) => /audit/.test(s)).slice(0, 2).join(' | '));
    assert.ok(perDay('hardware_samples WHERE') > 20 && perDay('hardware_samples WHERE') <= 25, `${perDay('hardware_samples WHERE')} clean ups of the measurements a day`);

    assert.equal(history().events.length, events.length);

    // as many timers as after the first day
    assert.ok(timersAfterADay > 0);
    assert.equal(open.size, timersAfterADay);
    // and the same files
    assert.deepEqual(files(), filesAfterADay);
    assert.ok(filesAfterADay.length > 0, 'the history of the automation is written');
    assert.deepEqual(printed.filter((line) => /could not|failed|error/i.test(line)), []);
});
// <Jun Kai end>
