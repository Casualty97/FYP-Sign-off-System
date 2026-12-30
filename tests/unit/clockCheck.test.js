// Owner: Role 3, Jun Kai.
// Unit tests for the clean ups under a clock that is wrong (backend/core/clockCheck.js): how long they wait, that the wait
// always ends, and that every clean up by age and the automatic archive ask first. The real clean ups on a temp folder with
// a stand-in database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-check-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
const asked = [];
const answer = (sql, params, done = params) => { asked.push(String(sql).replace(/\s+/g, ' ').trim()); if (typeof done === 'function') done.call({ changes: 0 }, null, []); };
const promised = { query: async (sql) => { asked.push(String(sql.sql || sql).replace(/\s+/g, ' ').trim()); return [[]]; } };
const pool = { query: answer, promise: () => promised, on() {}, getConnection: (done) => done(null, { query: answer, release() {}, destroy() {} }) };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { all: answer, get: (sql, params, done) => answer(sql, params, (error) => done(error, { count: 3 })), run: answer, query: answer, withTransaction() {}, pool, sidePool: () => pool, pools: () => [], onNewPool() {} } };
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
const clockCheck = require('../../backend/core/clockCheck');
const runLog = require('../../backend/features/serverControl/runLog');

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR, YEAR = 365 * DAY;
const T = Date.UTC(2026, 11, 26, 9, 0);
const need = (ms) => Math.min(7 * DAY, Math.max(HOUR, ms / 72)); // 20 minutes per day

// the admin server, saving every 20 seconds; the PC runs since up. go() lets time pass, set() changes the clock, off()
// switches the PC off for a while and gives the clock that it starts with
function pc({ up = HOUR, now = T } = {}) {
    const w = { now, up, last: clockCheck.look(null, now, up) };
    w.look = () => { w.last = clockCheck.look(w.last, w.now, w.up); return w.last.waitMs; };
    w.go = (ms) => { for (let left = ms; left > 0; left -= 20000) { w.now += Math.min(left, 20000); w.up += Math.min(left, 20000); w.look(); } return w.last.waitMs; };
    w.set = (ms) => { w.now += ms; w.up += 1000; w.now += 1000; return w.look(); };
    w.off = (ms, wrong = 0) => { w.now += ms + wrong; w.up = 40000; return w.look(); };
    w.sleep = (ms) => { w.now += ms; w.up += ms; return w.look(); };
    return w;
}

test('a clock that goes on evenly never holds a clean up: also after a sleep, a small correction and a restart of the server', () => {
    const w = pc();
    assert.deepEqual([w.go(3 * HOUR), w.sleep(14 * HOUR), w.set(4 * MIN), w.go(MIN), w.set(-4 * MIN), w.sleep(80 * DAY)], [0, 0, 0, 0, 0, 0]);
    assert.deepEqual([w.set(4 * MIN), w.set(4 * MIN), w.set(4 * MIN)], [0, 0, 0], 'many small ones are no large one');
});

test('a clock that was set holds the clean ups, longer for a larger difference, and the wait always ends', () => {
    const wait = {
        'an hour ahead': [HOUR, HOUR], 'a day ahead': [DAY, HOUR], '30 days ahead': [30 * DAY, 10 * HOUR], 'a year ahead': [YEAR, need(YEAR)],
        'an hour back': [-HOUR, HOUR], 'a day back': [-DAY, HOUR], 'six years back': [-6 * YEAR, 7 * DAY]
    };
    for (const [name, [moved, needed]] of Object.entries(wait)) {
        const w = pc();
        assert.ok(Math.abs(w.set(moved) - needed) <= MIN, `${name}: ${w.last.waitMs / HOUR} h`);
        assert.ok(w.go(needed - 2 * MIN) > 0, `${name}: not before that time`);
        assert.equal(w.go(3 * MIN), 0, `${name}: and then it runs`);
        assert.equal(w.go(DAY), 0, `${name}: the new time counts from then on`);
        const other = pc();
        other.set(moved);
        other.go(20 * MIN);
        assert.equal(other.set(-moved), 0, `${name}: put right again, so nothing waits`);
    }
});

test('over a restart of the PC, where nobody knows how long it was off', () => {
    const night = pc();
    assert.ok(Math.abs(night.off(14 * HOUR) - HOUR) <= MIN);
    assert.equal(night.go(HOUR), 0, 'an hour in the morning');
    const holiday = pc();
    assert.ok(Math.abs(holiday.off(42 * DAY) - 14 * HOUR) <= MIN);
    assert.ok(Math.abs(pc().off(14 * HOUR, YEAR) - need(YEAR + 14 * HOUR)) <= MIN, 'it starts with a clock a year ahead');
    const steady = pc();
    steady.go(8 * DAY);
    assert.ok(Math.abs(steady.off(14 * HOUR, YEAR) - need(YEAR + 14 * HOUR)) <= MIN, 'the days it ran with the right time count for nothing');
    assert.ok(Math.abs(pc().off(14 * HOUR, -6 * YEAR) - 7 * DAY) <= MIN, 'an empty battery: it starts in 2020');
    // the wait goes on over a start, and a PC that runs only 25 minutes a day gets its clean up too
    const short = pc();
    let days = 0;
    do { short.off(DAY - 25 * MIN); short.go(25 * MIN); days++; } while (short.last.waitMs && days < 100);
    assert.equal(days, 3);
    // off for days, then so many minutes a day: the nights in between do not make the wait longer
    for (const [away, minutes, most] of [[42, 30, 28], [59.5, 600, 2], [61, 600, 3], [70, 60, 24], [1, 5, 13]]) {
        const w = pc();
        w.off(away * DAY);
        w.go(minutes * MIN);
        for (days = 1; w.last.waitMs && days < 400; days++) { w.off(DAY - minutes * MIN); w.go(minutes * MIN); }
        assert.ok(days <= most, `${away} days off, then ${minutes} min a day: ${days}`);
    }
    // the battery is empty: every start is in the year 2020 again
    const empty = pc();
    empty.off(14 * HOUR, -6 * YEAR);
    for (days = 1; empty.go(10 * HOUR) && days < 400; days++) empty.off(0, -10 * HOUR);
    assert.ok(days <= 18, String(days));
    // also when the server starts late, so that the uptime is larger than the last one
    const late = pc();
    late.off(14 * HOUR);
    late.go(25 * MIN);
    late.now += DAY;
    late.up = 50 * MIN;
    late.look();
    assert.ok(late.last.ranMs > 25 * MIN);
});

test('running with one wrong time does not count for the next one, and a sleep is no running', () => {
    const w = pc();
    w.set(YEAR);
    w.go(20 * HOUR);
    assert.ok(Math.abs(w.set(-YEAR + 60 * DAY) - 20 * HOUR) <= MIN, 'put back to a day in February: 20 hours from now');
    // whatever lies between the two looks: a server that was stopped, a sleep, a restart of the PC
    for (const between of [(x) => x.sleep(5 * MIN), (x) => { x.now += 5 * MIN - 335 * DAY; x.up += 5 * MIN; x.look(); x.now += 335 * DAY; }, (x) => x.off(5 * MIN)]) {
        const twice = pc();
        twice.set(YEAR);
        twice.go(20 * HOUR);
        between(twice);
        twice.set(-YEAR + 30 * DAY);
        assert.ok(twice.last.waitMs >= 10 * HOUR - MIN, String(twice.last.waitMs / HOUR));
    }
    const other = pc();
    other.set(-2 * YEAR);
    other.go(100 * HOUR);
    assert.ok(Math.abs(other.set(3 * YEAR) - need(YEAR)) <= MIN, 'from behind to ahead');
    const larger = pc();
    larger.set(30 * DAY);
    larger.go(9 * HOUR);
    assert.ok(Math.abs(larger.set(60 * DAY) - 20 * HOUR) <= MIN, 'and further ahead');
    const slept = pc();
    slept.set(30 * DAY);
    assert.ok(slept.sleep(12 * HOUR) > 9 * HOUR);
});

// ---------------------------------------------------------------- the file that the admin server saves
const save = (record) => fs.writeFileSync(at('run-state.json'), typeof record === 'string' ? record : JSON.stringify(record));
const UP = () => Math.round(os.uptime() * 1000);
// aheadMs: how far the clock is ahead of the time it should be now; ranMs: how long the server ran with it already
const saveClock = (aheadMs, ranMs = 0) => { clockCheck.reset(); save({ aliveAt: new Date().toISOString(), up: UP() - 1000, clock: { expected: Date.now() - 1000 - aheadMs, needMs: aheadMs && need(aheadMs), ranMs } }); };
const fresh = () => { clockCheck.reset(); fs.rmSync(at('run-state.json'), { force: true }); };

test('every process reads the time from the file of the admin server, and goes by its own looks when that is not saved any more', (t) => {
    fresh();
    t.after(fresh);
    assert.equal(clockCheck.waitMs(T, HOUR), 0, 'the first start ever: nothing to compare with');
    assert.equal(clockCheck.waitMs(T + YEAR, HOUR + MIN) > 5 * DAY, true, 'but a change after that is seen');
    clockCheck.reset();
    save({ aliveAt: new Date(T).toISOString(), startedAt: null, kioskUp: true });
    assert.equal(clockCheck.waitMs(T + MIN, 3 * DAY), 0, 'a file of an older version');
    clockCheck.reset();
    assert.ok(clockCheck.waitMs(T + YEAR, 3 * DAY) > 5 * DAY);
    clockCheck.reset();
    save({ aliveAt: new Date(T).toISOString(), up: 5 * HOUR, clock: { expected: T, needMs: 0, ranMs: 0 } });
    assert.equal(clockCheck.waitMs(T + HOUR, 6 * HOUR), 0);
    assert.ok(clockCheck.waitMs(T + YEAR, 6 * HOUR) > 5 * DAY, 'between two saves');
    // the admin server does not save, and the PC starts again every day: each start of the kiosk server begins with the
    // same old file. It asks every minute, and 20 minutes later the clean ups run, on every day
    const minutesOn = (day, from, up) => {
        let minutes = 0;
        while (clockCheck.waitMs(from + minutes * MIN, up + minutes * MIN) && minutes < 500) minutes++;
        assert.ok(minutes >= 19 && minutes <= 21, `day ${day}: ${minutes}`);
    };
    for (const day of [1, 30, 300]) {
        clockCheck.reset();
        minutesOn(day, T + day * DAY, 3 * MIN);
        for (const later of [5 * HOUR - MIN, 5 * HOUR + MIN]) assert.equal(clockCheck.waitMs(T + day * DAY + later - 3 * MIN, later), 0, 'also when the PC runs for as long as the file says');
    }
    // a clock that is set after that holds them once more
    minutesOn('set', T + 300 * DAY + YEAR, 5 * HOUR + 2 * MIN);
    // the admin server saves again: its record is newer, and says that the time is wrong
    save({ aliveAt: new Date(T + 30 * HOUR).toISOString(), up: 5 * HOUR, clock: { expected: T - YEAR, needMs: need(YEAR), ranMs: 0 } });
    assert.ok(clockCheck.waitMs(T + 30 * HOUR, 5 * HOUR) > 5 * DAY);
    // and while it saves, the wait is as long as it says
    for (let i = 1; i < 60; i++) {
        save({ aliveAt: new Date(T + 30 * HOUR + i * MIN).toISOString(), up: 5 * HOUR + i * MIN, clock: { expected: T - YEAR + i * MIN, needMs: need(YEAR), ranMs: i * MIN } });
        assert.ok(clockCheck.waitMs(T + 30 * HOUR + i * MIN, 5 * HOUR + i * MIN) > 4 * DAY);
    }
});

test('the admin server saves what it saw, and goes on from it after a start', (t) => {
    t.after(() => { runLog.reset(); fresh(); });
    let now = T, up = 10 * HOUR;
    const start = (more = {}) => runLog.begin({ port: 3000, env: {}, deps: { stateFile: at('run-state.json'), noteFile: at('note.json'), record: () => {}, readEvents: (since, done) => done([]), probe: () => {}, noTimers: true, now: () => new Date(now), up: () => up, bootMs: () => now - up, readMode: () => 'manual', readPolicies: () => [], ...more } });
    const saved = () => JSON.parse(fs.readFileSync(at('run-state.json'), 'utf8'));
    fresh();
    start();
    assert.deepEqual([saved().up, saved().clock.expected, saved().clock.waitMs], [up, now, 0]);
    now += 2 * DAY + 20000;
    up += 20000;
    runLog.beat({ now: () => new Date(now), up: () => up, record: () => {}, readEvents: () => {} });
    assert.deepEqual([saved().clock.expected, saved().clock.ranMs, saved().clock.waitMs], [T + 20000, 0, HOUR]);
    runLog.reset();
    now += 40000;
    up += 40000;
    start();
    assert.deepEqual([saved().clock.expected, saved().clock.ranMs, saved().clock.waitMs], [T + 60000, 40000, HOUR - 40000]);
});

// ---------------------------------------------------------------- every clean up asks
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
const deletes = () => asked.filter((sql) => /^DELETE/i.test(sql));
// each one: runs its clean up once and says what it deleted
const CLEAN_UPS = {
    'hardware samples': async () => { await require('../../backend/features/hardware/sampler').prune(); return deletes(); },
    'path checks': async () => { await require('../../backend/features/maintenance/checksLog').save({ at: new Date().toISOString(), ok: true, steps: [] }); return deletes(); },
    snapshots: async () => { await require('../../backend/features/maintenance/snapshots').save({ at: new Date().toISOString(), results: [], checks: [] }); return deletes(); },
    'health results': async () => {
        const { createRecorder } = require('../../backend/features/aiops/healthRecorder');
        await createRecorder({
            checks: () => ({ runAll: async () => ({ checkedAt: new Date().toISOString(), checks: [] }), checkEmail: async () => ({ key: 'email', status: 'ok' }), checkDatabase: async () => ({ key: 'database', status: 'ok' }) }),
            db: () => ({ run: answer, all: answer }), getSettings: () => ({ ...require('../../backend/features/aiops/settings').DEFAULTS })
        }).runNow();
        return deletes();
    },
    'resolved incidents': async (t, more = {}) => {
        const gone = [];
        const store = require('../../backend/features/aiops/incidents').memoryStore();
        store.prune = async (before) => { gone.push(before); };
        const kept = (name, make) => () => require(`../../backend/features/aiops/${name}`)[make]({ file: at(`${name}.json`) });
        await require('../../backend/features/aiops/engine').createRunner({
            db: () => ({ all: (sql, params, done) => done(null, []) }), store: () => store, audit: () => {}, files: () => [at('events.jsonl')],
            recorder: () => ({ start() {}, runs: () => [], latest: () => null, getStatus: () => ({}) }), hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
            control: () => ({ readModeConfig: () => ({ mode: 'manual' }), readSchedulesConfig: () => ({ schedules: [] }) }), tabletNames: () => ({ all: () => ({}) }), pathCheck: null, history: null,
            restarts: kept('starterRestarts', 'createRestarts'), putBacks: kept('updatePutBacks', 'createPutBacks'), outage: kept('outage', 'createOutage'), ...more
        }).runNow();
        return gone;
    },
    'server readings': async () => {
        const readings = require('../../backend/features/aiops/serverReadings');
        const old = path.join(DIR, 'admin-2020-01-01.jsonl');
        fs.writeFileSync(old, '{}\n');
        readings.stop();
        readings._state.lastPrune = 0;
        readings.start({ server: 'admin', dir: DIR, pools: () => [] });
        await readings.tick();
        await new Promise((resolve) => { setTimeout(resolve, 100); });
        readings.stop();
        return fs.existsSync(old) ? [] : ['file'];
    },
    'saved incident copies': async () => {
        const dir = at('copies');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir);
        const evidence = require('../../backend/features/maintenance/incidentEvidence');
        fs.writeFileSync(evidence.fileOf(dir, 5, Date.UTC(2020, 0, 1)), '{}');
        return Array(await evidence.prune(dir, Date.now())).fill('copy');
    },
    'hardware day summaries': async () => { await require('../../backend/features/hardware/sampler').rollUpDays(); return asked.filter((sql) => /^INSERT INTO hardware_daily/.test(sql)); },
    'audit entries that were set aside': async () => {
        const dir = at('pending-audit');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${Date.now() - 31 * DAY}-00000000-0000-4000-8000-000000000001.json.damaged`), '{}');
        const pending = require('../../backend/core/pendingAudit').createPendingAudit({ dir, pool: () => ({}), log: { warn() {}, log() {} } });
        await pending.run();
        return fs.readdirSync(dir).length ? [] : ['file'];
    },
    'sign offs that move to the archived ones': async (t) => {
        t.mock.method(require('../../backend/features/parameters/store'), 'readParametersConfig', () => ({ archiveSettings: { autoArchiveEnabled: true, archiveAfterDays: 90 } }));
        const database = require(dbFile), old = { id: 7, created_at: new Date(Date.now() - 100 * DAY), is_old: 1 };
        t.mock.method(database, 'all', (sql, params, done) => { answer(sql, params, () => done(null, [old])); });
        t.mock.method(database, 'withTransaction', (work, done) => work({ run: answer }, done));
        const file = require.resolve('../../backend/features/admin/routes');
        delete require.cache[file];
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
        require(file); // its timer begins when it loads
        t.mock.timers.tick(2 * MIN);
        await settle();
        t.mock.timers.reset();
        t.mock.restoreAll();
        fs.rmSync(at('auto-archive-state.json'), { force: true });
        return asked.filter((sql) => /^UPDATE feedback SET archive_status = 'archived'/.test(sql));
    },
    'traces, photos, emails and audit logs': async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
        const stop = require('../../backend/features/trace/submissionTrace').startCleanup();
        require('../../backend/features/archive/retention').initializeCleanup();
        for (let i = 0; i < 24; i++) { t.mock.timers.tick(5000); await settle(); }
        stop();
        t.mock.timers.reset();
        return [...new Set(asked.map((sql) => /^DELETE FROM (audit_logs|submission_traces)|FROM (feedback) f JOIN users/.exec(sql)).filter(Boolean).map((m) => m[1] || m[2]))].sort();
    }
};
for (const [name, cleanUp] of Object.entries(CLEAN_UPS)) {
    test(`${name}: nothing goes by age while the clock is a year ahead, and the clean up runs when the time is sure`, async (t) => {
        t.after(fresh);
        for (const console_ of ['log', 'warn', 'debug']) t.mock.method(console, console_, () => {});
        const deletedNow = async () => { asked.length = 0; return cleanUp(t); };
        fresh();
        saveClock(YEAR);
        assert.deepEqual(await deletedNow(), []);
        saveClock(YEAR, 7 * DAY);
        const gone = await deletedNow();
        assert.ok(gone.length > 0);
        if (name.startsWith('traces')) assert.deepEqual(gone, ['audit_logs', 'feedback', 'submission_traces']);
    });
}

test('a check that began under the wrong clock deletes incidents by the time that is right again', async (t) => {
    t.after(fresh);
    fresh();
    saveClock(0);
    let ahead = YEAR; // until the check reads the health rounds
    const [before] = await CLEAN_UPS['resolved incidents'](t, { now: () => new Date(Date.now() + ahead), recorder: () => ({ start() {}, runs: () => { ahead = 0; return []; }, latest: () => null, getStatus: () => ({}) }) });
    assert.equal(ahead, 0);
    assert.ok(before < Date.now(), new Date(before).toISOString());
});

test('a sweep of the saved copies that began under the wrong clock removes none by age when the clock is put right meanwhile', async (t) => {
    t.after(fresh);
    const evidence = require('../../backend/features/maintenance/incidentEvidence');
    const dir = at('swept');
    fs.mkdirSync(dir);
    fs.writeFileSync(evidence.fileOf(dir, 5, Date.now() - 20 * DAY), '{}');
    fresh();
    saveClock(YEAR);
    const store = { list: async () => { saveClock(0); return []; } };
    const out = await evidence.sweep({ store, dir, readingsDir: dir, now: Date.now() + 2 * YEAR });
    assert.deepEqual([out.ok, out.removed, clockCheck.waitMs()], [true, 0, 0]);
    assert.equal((await evidence.sweep({ store, dir, readingsDir: dir, now: Date.now() + 2 * YEAR })).removed, 1, 'the same time with a sure clock');
});

test('the timer of the visitor archive looks every minute while it waits for the clock, and every 15 minutes after that', async (t) => {
    t.after(fresh);
    const runner = require('../../backend/features/archive/visitorRunner');
    const settings = require('../../backend/features/archive/visitorSettings');
    let looks = 0;
    t.mock.method(settings, 'forRun', () => { looks++; return { settings: { ...settings.DEFAULTS, automatic: { enabled: false } }, problem: null }; });
    t.mock.method(runner, 'ensureRecovered', async () => {});
    t.mock.method(runner, 'expireFiles', async () => {});
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const minutes = async (count) => { looks = 0; for (let i = 0; i < count; i++) { t.mock.timers.tick(MIN); await settle(); } return looks; };
    fresh();
    saveClock(YEAR);
    require('../../backend/features/archive/visitorScheduler').start();
    await settle();
    assert.equal(await minutes(2), 1, 'the first look, 2 minutes after the start');
    assert.equal(await minutes(5), 5);
    saveClock(0);
    assert.equal(await minutes(1), 1, 'the wait is over');
    assert.equal(await minutes(15), 1);
    t.mock.timers.reset();
});

test('an hourly clean up goes on after the clock was set back, and not every time', (t) => {
    fresh();
    t.after(fresh);
    const now = Date.now();
    assert.deepEqual([clockCheck.due(now + YEAR, now, HOUR), clockCheck.due(now - 59 * MIN, now, HOUR), clockCheck.due(now - HOUR, now, HOUR), clockCheck.due(0, now, HOUR)], [true, false, true, true]);
});

test('the timer of the visitor archive deletes no old file while the clock is not sure', async (t) => {
    t.after(fresh);
    const runner = require('../../backend/features/archive/visitorRunner');
    const settings = require('../../backend/features/archive/visitorSettings');
    const did = [];
    t.mock.method(settings, 'forRun', () => ({ settings: { ...settings.DEFAULTS, keepFiles: { amount: 1, unit: 'months' } }, problem: null }));
    t.mock.method(runner, 'ensureRecovered', async () => {});
    t.mock.method(runner, 'expireFiles', async () => { did.push('expire'); });
    fresh();
    saveClock(YEAR);
    await require('../../backend/features/archive/visitorScheduler').tick();
    assert.deepEqual(did, []);
    // the clock is put right while the tick waits for the database: its own time is still the wrong one
    const wrong = new Date(Date.now() + YEAR);
    t.mock.method(runner, 'ensureRecovered', async () => { saveClock(0); });
    await require('../../backend/features/archive/visitorScheduler').tick(wrong);
    assert.deepEqual([did, clockCheck.waitMs()], [[], 0]);
    await require('../../backend/features/archive/visitorScheduler').tick();
    assert.deepEqual(did, ['expire']);
});
// <Jun Kai end>
