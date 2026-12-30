// Owner: Role 3, Jun Kai.
// Unit tests for the runner that drives anomaly detection inside server.js (backend/features/aiops/engine.js): a fake
// clock, a fake database that only answers the runner's own queries, the memory store and the real detectors.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const { createRunner } = require('../../backend/features/aiops/engine');
const { createOutage } = require('../../backend/features/aiops/outage');
const { createRestarts } = require('../../backend/features/aiops/starterRestarts');
const { createPutBacks } = require('../../backend/features/aiops/updatePutBacks');

const START = Date.parse('2026-11-11T02:00:00Z'); // 10:00 in Singapore
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const held = () => Object.assign(new Error('a statement of the monitoring waits'), { held: true }); // the database answers, only that waits
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED', fatal: true });
// policies work in the local time of the PC, so the windows are set around the local hour of START: ON_NOW holds
// the first hours of every test, OFF_NOW only opens 12 hours later
const hourAt = (offset) => `${String((new Date(START).getHours() + 24 + offset) % 24).padStart(2, '0')}:00`;
const policy = (over = {}) => ({
    id: 1, schedule_name: 'Opening hours', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: hourAt(-3), end_time: hourAt(9), ...over
});
const ON_NOW = policy();
const OFF_NOW = policy({ schedule_name: 'Evening only', start_time: hourAt(12), end_time: hourAt(13) });

// world: what the fakes answer; the test changes it between checks (dbDown: MySQL does not answer the queries or the
// store; schedules and kioskClosed: the mode file of Server Schedule; env: the process settings, so
// KIOSK_AUTOMATION is on whatever the shell says). overrides: other fakes for createRunner. from: the time the
// server starts
function setup(world = {}, overrides = {}, from = START) {
    let t = from;
    const w = {
        devices: [], names: {}, mode: 'manual', schedules: [ON_NOW], kioskClosed: null, env: {},
        heartbeatsMissing: false, samplesError: null, dbDown: false, healthRuns: [], healthBefore: [], ...world
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-engine-'));
    const outageFile = path.join(dir, 'aiops-outage.json');
    const restartsFile = path.join(dir, 'starter-restarts.json');
    const putBacksFile = path.join(dir, 'update-putbacks.json');
    const store = incidents.memoryStore();
    const reachable = new Proxy(store, {
        get(target, key) {
            const value = target[key];
            return typeof value === 'function' ? (...args) => (w.dbDown ? Promise.reject(w.dbDown === 'held' ? held() : refused()) : value.apply(target, args)) : value;
        }
    });
    const db = {
        all(sql, params, callback) {
            if (w.dbDown) return callback(w.dbDown === 'held' ? held() : refused());
            if (/device_heartbeats/.test(sql)) {
                if (w.heartbeatsMissing) return callback(Object.assign(new Error('no such table'), { code: 'ER_NO_SUCH_TABLE' }));
                return callback(null, w.devices);
            }
            if (w.sql) w.sql.push(sql);
            if (/FROM feedback/.test(sql)) return w.savesError ? callback(w.savesError === 'refused' ? refused() : new Error(w.savesError)) : callback(null, (w.saves || []).filter((at) => at > +params[0] && at < +params[1]).map((at) => ({ created_at: new Date(at) })));
            if (/FROM submission_traces WHERE received_at >/.test(sql)) return w.lostError ? callback(w.lostError === 'refused' ? refused() : new Error(w.lostError)) : callback(null, (w.lost || []).filter((row) => row.at > +params[0] && row.at < +params[1] && !(row.outcome === 'daily_limit' && /<> 'daily_limit'/.test(sql))).map((row) => ({ outcome: 'error', feedback_id: null, line_ms: 1, gate_ms: 1, save_ms: 5, ...row, received_at: new Date(row.at) })));
            if (w.samplesError) return callback(new Error(w.samplesError));
            if (w.newest && /AS readAt/.test(sql)) return callback(null, [w.newest(t)]);
            if (w.samples && /INTERVAL 1 DAY ORDER BY/.test(sql)) return callback(null, w.samples(t)); // the last 24 h of samples
            return callback(null, []); // no hardware samples: the hardware detectors report "no data"
        }
    };
    const runner = createRunner({
        db: () => db,
        store: () => reachable,
        recorder: () => ({ start() {}, runs: () => w.healthRuns.slice(), before: () => w.healthBefore.slice(), latest: () => null, getStatus: () => ({ lastRunAt: null, lastError: null, runCount: 0 }) }),
        hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
        control: () => ({ readModeConfig: () => ({ mode: w.mode, kioskClosed: w.kioskClosed }), readSchedulesConfig: () => ({ schedules: w.schedules }) }),
        env: () => w.env,
        tabletNames: () => ({ all: () => w.names }),
        settings: () => settings.DEFAULTS,
        audit: () => {},
        files: () => [path.join(dir, 'app-events-server.jsonl'), path.join(dir, 'app-events-kiosk.jsonl')],
        now: () => new Date(t),
        outage: () => createOutage({ file: outageFile }),
        // the restarts by startAll.js, in a temp file; this server started at from
        restarts: () => { const kept = createRestarts({ file: restartsFile }); return { ...kept, ready: (o) => kept.ready({ bornMs: from, ...o }) }; },
        // the updates the installer put back, in a temp file
        putBacks: () => createPutBacks({ file: putBacksFile }),
        ...overrides
    });
    return {
        runner, store, world: w, outageFile,
        restartsFile, putBacksFile,
        now: () => t,
        advance: (ms) => { t += ms; },
        // one check a minute, like the timer
        async minutes(n) { let last; for (let i = 0; i < n; i++) { t += MINUTE; last = await runner.runNow(); } return last; },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
    };
}

test('the lines of this moment can be read between two checks, and each one counts once', async (t) => {
    const s = setup(); t.after(s.cleanup); await s.minutes(1); fs.appendFileSync(path.join(path.dirname(s.restartsFile), 'app-events-server.jsonl'), JSON.stringify({ at: new Date(s.now()).toISOString(), process: 'server', level: 'error', message: 'x' }) + '\n');
    const seen = [s.runner.logs(1).length, s.runner.countedLogs(1).length, s.runner.countedLogs(1).length]; await s.minutes(1); assert.deepEqual([...seen, s.runner.logs(1).length], [0, 1, 1, 1]); });
test('the disk alarm looks only at readings up to now, and a percent from an old row is no alarm', async () => {
    const hours = { ago: 1 };
    const s = setup({ sql: [], newest: (now) => ({ percent: 96, totalGb: 200, readAt: now - hours.ago * 60 * MINUTE }) });
    try {
        const fresh = await s.minutes(1);
        assert.deepEqual([fresh.states.disk, fresh.anomalies], ['ok', 1]);
        hours.ago = 40 * 24;
        const old = await s.minutes(1);
        assert.deepEqual([old.states.disk, old.anomalies, old.notes.disk], ['no-data', 0, 'Disk: No disk sample for more than a day']);
        const averages = s.world.sql.filter((q) => /AVG\(/.test(q)), newest = s.world.sql.filter((q) => /AS readAt/.test(q));
        assert.ok(averages.length >= 6 && newest.length === 2, `${averages.length} and ${newest.length}`);
        for (const q of [...averages, ...newest]) assert.match(q, /sampled_at <= UTC_TIMESTAMP\(\)/);
    } finally {
        s.cleanup();
    }
});

test('the runner hands on what the newest check says about the fault of an open incident', async () => {
    const s = setup({ newest: (now) => ({ percent: 96, totalGb: 200, readAt: now }) });
    try {
        await s.minutes(1);
        const [row] = await s.store.list({ status: 'open' });
        assert.equal(s.runner.lookOf(row), 'found');
        s.advance(6 * MINUTE);
        assert.equal(s.runner.lookOf(row), 'old');
    } finally {
        s.cleanup();
    }
});

test('the hardware detectors wait 15 minutes after a start and again after a wake-up from hibernation', async () => {
    const s = setup();
    try {
        let result = await s.minutes(1);
        assert.equal(result.states.spike, 'muted');
        assert.equal(result.states.timeOfDay, 'muted');
        assert.match(result.notes.spike, /started or woke up 1 min ago/);
        assert.equal(result.states.disk, 'no-data', 'the other detectors run at once');

        result = await s.minutes(13);
        assert.equal(result.states.spike, 'muted', 'still settling 14 minutes in');
        result = await s.minutes(1);
        assert.equal(result.states.spike, 'no-data', 'looking again from minute 15 (there are no samples in this test)');

        s.advance(15 * HOUR); // the PC hibernated overnight: no check ran
        result = await s.minutes(1);
        assert.equal(result.states.spike, 'muted', 'a long pause between two checks counts as a wake-up');
        assert.match(result.notes.spike, /woke up 0 min ago/);
        result = await s.minutes(15);
        assert.equal(result.states.spike, 'no-data');
    } finally { s.cleanup(); }
});

test('a named tablet counts as offline only after 10 quiet minutes of watch time, however old its last report is', async () => {
    const s = setup({ devices: [{ device_id: 'tab-000001', seconds_ago: 15 * 3600 }, { device_id: 'phone-00001', seconds_ago: 15 * 3600 }], names: { 'tab-000001': 'Tablet 1' } });
    try {
        let result = await s.minutes(9);
        assert.equal(result.opened, 0, 'nine minutes after the start nothing is offline yet');
        assert.equal(result.states.tablets, 'ok');
        assert.equal(s.runner.getStatus().data.namedTablets, 1);

        result = await s.minutes(2);
        const open = await s.store.list();
        assert.deepEqual(open.map((i) => i.fingerprint), ['tablets:offline:tab-000001'], 'the unnamed phone is never watched');
        assert.match(open[0].title, /^Tablet 1 offline for 15 h/, 'the text gives the real time since the last report');
    } finally { s.cleanup(); }
});

test('quiet hours hold a tablet incident, and the end of quiet hours starts the watch time again', async () => {
    const s = setup({ devices: [{ device_id: 'tab-000001', seconds_ago: 3 * 3600 }], names: { 'tab-000001': 'Tablet 1' } });
    try {
        await s.minutes(11);
        assert.equal((await s.store.list()).length, 1);

        // the policies switch the kiosk off in automatic mode: quiet hours
        Object.assign(s.world, { mode: 'auto', schedules: [OFF_NOW] });
        let result = await s.minutes(30);
        assert.equal(result.states.tablets, 'muted');
        assert.equal(result.resolved, 0);
        assert.equal((await s.store.list()).length, 1, 'the incident is held, not closed, while nothing looks at the tablets');
        assert.equal(s.runner.getStatus().quietNow, true);

        // the kiosk is on again; the tablet is still silent
        s.world.schedules = [ON_NOW];
        result = await s.minutes(5);
        assert.equal(result.resolved, 0, 'held for the first 10 minutes of watching again');
        assert.match(result.notes.tablets, /Watching again for 4 min/);
        result = await s.minutes(7);
        const [incident] = await s.store.list();
        assert.equal(incident.status, 'open', 'the same incident carries on');
        assert.equal(incident.occurrences, 2, 'seen again once the tablet has been quiet for 10 watched minutes');
        assert.equal((await s.store.list({ status: 'resolved' })).length, 0, 'it was never closed and reopened in between');

        // the tablet reports again: the incident closes by itself
        s.world.devices = [{ device_id: 'tab-000001', seconds_ago: 20 }];
        result = await s.minutes(9);
        assert.equal(result.resolved, 0, 'not yet: clearAfterMinutes is 10');
        result = await s.minutes(1);
        assert.equal(result.resolved, 1);
    } finally { s.cleanup(); }
});

// one check in the given world: whether the kiosk and tablet alarms are muted (quiet hours) and whether the kiosk
// server may be started by itself. Both come from the answer the kiosk page uses (openState.js)
async function kioskAnswers(world, overrides = {}) {
    const s = setup(world, overrides);
    try {
        const result = await s.minutes(1);
        const muted = s.runner.getStatus().quietNow;
        assert.equal(result.states.tablets === 'muted', muted, 'the tablets detector follows the same answer');
        return { muted, startAllowed: s.runner.kioskWanted() };
    } finally { s.cleanup(); }
}
const quietHoursOff = { settings: () => ({ ...settings.DEFAULTS, quietHours: false }) };

test('automatic mode with no policy keeps the kiosk open, so nothing is muted and the kiosk server may be started', async () => {
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: [] }), { muted: false, startAllowed: true });
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: null }), { muted: false, startAllowed: true });
});

test('automatic mode with only switched off policies is the same as no policy', async () => {
    const off = [{ ...OFF_NOW, is_active: false }, { ...OFF_NOW, id: 2, action: 'stop', is_active: 'false' }];
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: off }), { muted: false, startAllowed: true });
});

test('a policy in its off hours mutes the alarms only with the quiet hours setting on, and holds the start either way', async () => {
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: [OFF_NOW] }), { muted: true, startAllowed: false });
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: [OFF_NOW] }, quietHoursOff), { muted: false, startAllowed: false });
});

test('a policy in its on hours mutes nothing and allows the start', async () => {
    assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: [ON_NOW] }), { muted: false, startAllowed: true });
});

test('manual mode is never muted, also after Close kiosk, and the kiosk server may still be started', async () => {
    const closed = { by: 'systemadmin', at: iso(START - HOUR) };
    assert.deepEqual(await kioskAnswers({ mode: 'manual', schedules: [OFF_NOW], kioskClosed: closed }), { muted: false, startAllowed: true });
    assert.deepEqual(await kioskAnswers({ mode: 'manual', schedules: [OFF_NOW] }), { muted: false, startAllowed: true });
});

test('automatic mode with the automation off or in dry run keeps the kiosk open in off hours, so nothing is muted', async () => {
    for (const value of ['off', 'dry-run', 'OFF']) {
        assert.deepEqual(await kioskAnswers({ mode: 'auto', schedules: [OFF_NOW], env: { KIOSK_AUTOMATION: value } }), { muted: false, startAllowed: true }, value);
    }
});

test('a mode file that cannot be read mutes nothing and starts nothing by itself', async () => {
    const broken = { control: () => ({ readModeConfig: () => { throw new Error('bad JSON'); }, readSchedulesConfig: () => ({ schedules: [OFF_NOW] }) }) };
    assert.deepEqual(await kioskAnswers({ mode: 'auto' }, broken), { muted: false, startAllowed: false });
});

test('a missing heartbeat table means no tablets, not a failed check', async () => {
    const s = setup({ heartbeatsMissing: true });
    try {
        const result = await s.minutes(1);
        assert.equal(result.skipped, null);
        assert.equal(result.states.tablets, 'no-data');
        const status = s.runner.getStatus();
        assert.equal(status.lastError, null);
        assert.equal(status.detectors.length, 8);
        assert.equal(status.clearAfterMinutes, 10, 'the page says when an incident closes');
        assert.equal(status.detectors.find((d) => d.key === 'tablets').state, 'no-data');
    } finally { s.cleanup(); }
});

test('server.js hands in the visitor path runs at start; a fault opens a path incident and a failing read is only no data', async () => {
    const step = (state) => [{ key: 'start', state, summary: 'No answer: ECONNREFUSED' }, { key: 'db', state: 'ok', summary: 'fine' }];
    const runs = [{ at: new Date(START - 4 * MINUTE).toISOString(), trigger: 'timer', steps: step('down') }, { at: new Date(START + MINUTE).toISOString(), trigger: 'button', steps: step('down') }];
    const s = setup();
    const original = console.log;
    console.log = () => {};
    try {
        s.runner.start({ maintenance: () => ({ runs, intervalSeconds: 300, lastRunAt: runs[1].at }) });
        const result = await s.minutes(1);
        assert.equal(result.states.path, 'ok');
        assert.deepEqual((await s.store.list()).map((i) => i.fingerprint), ['path:fault:start']);
        // a longer streak gives the open incident the new count
        runs.push({ at: new Date(START + 2 * MINUTE).toISOString(), trigger: 'timer', steps: step('down') });
        await s.minutes(1);
        const [incident] = await s.store.list();
        assert.ok(incident.title.endsWith('(3 checks in a row)'), incident.title);
    } finally { console.log = original; s.cleanup(); }

    const broken = setup({}, { maintenance: () => { throw new Error('not started'); } });
    try {
        const result = await broken.minutes(1);
        assert.equal(result.states.path, 'no-data');
        assert.equal(broken.runner.getStatus().lastError, null);
    } finally { broken.cleanup(); }
});

test('before the first check every detector is waiting, and a failed check keeps its error for the status', async () => {
    const s = setup();
    try {
        assert.deepEqual(s.runner.getStatus().detectors.map((d) => d.state), Array(8).fill('waiting'));
        s.world.samplesError = 'connection lost'; // the fake database now fails the sample queries
        const original = console.warn;
        console.warn = () => {};
        try {
            await assert.rejects(() => s.minutes(1));
        } finally { console.warn = original; }
        assert.equal(s.runner.getStatus().lastError, 'connection lost', 'the status carries the message');
        s.world.samplesError = null;
        await s.minutes(1);
        assert.equal(s.runner.getStatus().lastError, null, 'the next good check clears it');
    } finally { s.cleanup(); }
});

test('with Anomaly detection off nothing is compared, but the advisor still looks at the open incidents', async () => {
    let sweeps = 0;
    const advisor = () => ({ sweep: async () => { sweeps++; return 0; }, request: () => ({ queued: false }), isBusy: () => false, getStatus: () => ({ on: true, localAi: true }) });
    const s = setup({}, { settings: () => ({ ...settings.DEFAULTS, enabled: false }), advisor });
    try {
        const result = await s.minutes(2);
        assert.equal(result.skipped, 'disabled');
        assert.equal(sweeps, 2, 'one advice sweep after every check, as with detection on');
    } finally { s.cleanup(); }
});
// a health run and a visitor path run at ms, with the database up or down
const healthRun = (ms, status) => ({ at: iso(ms), results: [{ key: 'database', status, latencyMs: 3, summary: status === 'down' ? 'No answer: ECONNREFUSED' : 'fine' }] });
const pathRun = (ms, db) => ({
    at: iso(ms), trigger: 'timer',
    steps: [{ key: 'start', state: 'ok', summary: 'fine' }, { key: 'db', state: db, summary: db === 'down' ? 'No answer: ECONNREFUSED' : 'fine' }, { key: 'questions', state: db === 'down' ? 'skipped' : 'ok', summary: '' }]
});
const outageFileOf = (s) => JSON.parse(fs.readFileSync(s.outageFile, 'utf8'));
async function quietly(work) {
    const warn = console.warn;
    const log = console.log;
    console.warn = () => {};
    console.log = () => {};
    try { return await work(); } finally { console.warn = warn; console.log = log; }
}
async function failMinutes(s, n, each = () => {}) {
    for (let i = 0; i < n; i++) {
        await assert.rejects(() => s.minutes(1), (error) => error.code === 'ECONNREFUSED');
        each();
    }
}

test('a database outage is written as one finished incident once the database answers, and its old health runs open nothing more', async () => {
    const s = setup();
    try {
        await quietly(async () => {
            await s.minutes(6); // past the 5 minute start grace
            const downAt = s.now() + MINUTE;
            s.world.dbDown = true;
            await failMinutes(s, 4, () => s.world.healthRuns.push(healthRun(s.now(), 'down')));
            assert.equal(outageFileOf(s).current.failures, 4, 'counted in the file while nothing can be saved');
            assert.match(s.runner.getStatus().lastError, /ECONNREFUSED/);

            s.world.dbDown = false;
            await s.minutes(1);
            const backAt = s.now();
            let list = await s.store.list({ status: 'all' });
            assert.deepEqual(list.map((i) => [i.fingerprint, i.status, i.opened_at, i.resolved_at, i.title]), [['services:down:database', 'resolved', iso(downAt), iso(backAt), 'Database down for about 4 minutes']], 'only the checks saw it');
            assert.deepEqual(outageFileOf(s), { current: null, finished: [] });

            await s.minutes(3); // the newest health runs still say the database is down
            list = await s.store.list({ status: 'all' });
            assert.deepEqual(list.map((i) => [i.status, i.occurrences]), [['resolved', 1]], 'not reopened by the health runs from the outage');
        });
    } finally { s.cleanup(); }
});

test('the errors of an outage open no second incident after it, and other errors still do', async () => {
    const s = setup();
    const file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl');
    const say = (n, message, later = 0) => fs.appendFileSync(file, Array.from({ length: n }, () => JSON.stringify({ at: iso(s.now() + later), process: 'server', level: 'error', message }) + '\n').join(''));
    try {
        await quietly(async () => {
            await s.minutes(6);
            s.world.dbDown = true;
            // it stopped between two checks: these came before the first check that fails, and are too far apart for a hiccup
            for (const later of [10, 30, 50]) say(5, `connect ECONNREFUSED 127.0.0.1:${process.env.DB_PORT || 3306}`, later * 1000);
            await failMinutes(s, 3, () => say(20, `connect ECONNREFUSED 127.0.0.1:${process.env.DB_PORT || 3306}`));
            s.world.dbDown = false;
            await s.minutes(3);
            const found = async () => (await s.store.list({ status: 'all' })).map((i) => i.fingerprint).sort();
            assert.deepEqual(await found(), ['services:down:database']);
            say(20, 'TypeError: x is not a function');
            await s.minutes(1);
            assert.deepEqual(await found(), ['logs:burst:-', 'services:down:database']);
        });
    } finally { s.cleanup(); }
});

test('a server started again right after an outage knows it from its incident, so its error lines open no second one', async () => {
    const line = (at, message = `connect ECONNREFUSED 127.0.0.1:${process.env.DB_PORT || 3306}`) => JSON.stringify({ at: iso(at), process: 'server', level: 'error', message }) + '\n';
    for (const way of ['read', 'read later', 'not to be read', 'another error']) {
        const s = setup(), file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl'); let list = null;
        try {
            await quietly(async () => {
                await s.minutes(6);
                s.world.dbDown = true;
                for (const later of [10, 30, 50]) fs.appendFileSync(file, line(s.now() + later * 1000).repeat(5)); // before the first check that fails
                await failMinutes(s, 3, () => fs.appendFileSync(file, line(s.now()).repeat(20)));
                s.world.dbDown = false;
                await s.minutes(1);
                assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => i.fingerprint), ['services:down:database']);
                // the server starts again: what it knew of the outage is gone, its log and the incidents are not
                const store = new Proxy(s.store, { get: (target, key) => (key === 'list' && list ? list : typeof target[key] === 'function' ? target[key].bind(target) : target[key]) });
                if (way === 'read later') list = async () => { list = null; throw refused(); };
                if (way === 'not to be read') list = async () => { throw Object.assign(new Error('no such table'), { code: 'ER_NO_SUCH_TABLE', sqlState: '42S02' }); };
                if (way === 'another error') fs.appendFileSync(file, line(s.now(), 'TypeError: x is not a function').repeat(20));
                const after = setup({}, { store: () => store, files: () => [file] }, s.now() + 30 * 1000), found = async () => (await s.store.list({ status: 'all' })).map((i) => i.fingerprint).sort();
                try {
                    assert.equal(after.runner.countedLogs(24).filter((e) => /ECONNREFUSED/.test(e.message)).length, 0, `${way}: before the first check too`);
                    if (way === 'read later') await assert.rejects(after.minutes(1)); // the database does not answer yet
                    await after.minutes(1);
                    assert.deepEqual(await found(), way === 'another error' ? ['logs:burst:-', 'services:down:database'] : ['services:down:database'], way);
                    assert.equal(after.runner.countedLogs(24).filter((e) => /ECONNREFUSED/.test(e.message)).length, 0, way);
                    // new errors of the same kind, after the start and with no outage that tells them, still count
                    if (way !== 'another error') { fs.appendFileSync(file, line(after.now() + 1000).repeat(10) + line(after.now() + 40 * 1000).repeat(10)); await after.minutes(1); assert.deepEqual(await found(), ['logs:burst:-', 'services:down:database'], `${way}: new ones`); }
                } finally { after.cleanup(); }
            });
        } finally { s.cleanup(); }
    }
});

test('the outages before a start are the newest of the last day, each from its real beginning to its end', async () => {
    const s = setup({}, {}, START), file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl'), port = process.env.DB_PORT || 3306, M = (m) => START - m * MINUTE;
    const say = (m) => fs.appendFileSync(file, JSON.stringify({ at: iso(M(m)), process: 'server', level: 'error', message: `connect ECONNREFUSED 127.0.0.1:${port}` }) + '\n');
    // began: what the evidence says. opened: a database that comes and goes is noticed later than it began
    const outage = async (began, opened, closed) => {
        const id = await s.store.insert({ fingerprint: 'services:down:database', detector: 'services', kind: 'down', subject: 'database', severity: 'critical', status: 'resolved', title: 'x', opened_at: iso(M(opened)), last_seen_at: iso(M(closed)), resolved_at: iso(M(closed)), evidence: { since: iso(M(began)) } });
        await s.store.addEvent(id, 'opened', {}, iso(M(opened))); await s.store.addEvent(id, 'resolved', { reason: 'database-back' }, iso(M(closed)));
    };
    try {
        await quietly(async () => {
            await outage(20, 15, 10);
            for (const m of [90, 80, 70, 60, 50]) await outage(m, m, m - 1); // written later than the newest one, as an open incident keeps its row
            for (const m of [89.5, 79.5, 59.5, 18, 12, 30]) say(m);
            await s.minutes(1);
            // the sixth newest is not kept, and at 30 minutes there was no outage
            assert.deepEqual(s.runner.countedLogs(24).map((e) => (START - Date.parse(e.at)) / MINUTE).sort((a, b) => a - b), [30, 89.5]);
        });
    } finally { s.cleanup(); }
});

test('an outage that is still open at a start tells the error lines up to that start, and the ones after it count', async () => {
    const s = setup({}, {}, START), file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl'), port = process.env.DB_PORT || 3306;
    const say = (seconds) => fs.appendFileSync(file, JSON.stringify({ at: iso(START + seconds * 1000), process: 'server', level: 'error', message: `connect ECONNREFUSED 127.0.0.1:${port}` }) + '\n');
    try {
        await quietly(async () => {
            // the database came and went, and the server started again seconds after the last time, before a check could close it
            const at = (minutes) => iso(START - minutes * MINUTE), id = await s.store.insert({ fingerprint: 'services:down:database', detector: 'services', kind: 'down', subject: 'database', severity: 'critical', status: 'open', title: 'Database comes and goes', opened_at: at(3), last_seen_at: at(1), evidence: { since: at(4) } });
            await s.store.addEvent(id, 'opened', {}, at(3));
            for (const seconds of [-600, -230, -90, -5, 20, 50]) say(seconds);
            await s.minutes(1);
            assert.deepEqual(s.runner.countedLogs(24).map((e) => (Date.parse(e.at) - START) / 1000).sort((a, b) => a - b), [-600, 20, 50]);
        });
    } finally { s.cleanup(); }
});

test('an outage too short for two failed checks gets its incident from the question every 10 seconds, once, and its errors none', async () => {
    let outage = null;
    const conf = structuredClone(settings.DEFAULTS);
    const s = setup({}, { maintenance: () => ({ runs: [], intervalSeconds: 300, outage }), settings: () => conf });
    const file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl');
    const errors = (from, to) => { for (let t = from; t < to; t += 2000) fs.appendFileSync(file, JSON.stringify({ at: iso(t), process: 'server', level: 'error', message: 'read ECONNRESET', code: 'ECONNRESET', fatal: true }) + '\n'); };
    const all = async () => (await s.store.list({ status: 'all' })).map((i) => [i.fingerprint, i.status, i.opened_at, i.resolved_at, i.title]).sort();
    try {
        await quietly(async () => {
            await s.minutes(6);
            const since = s.now() + 10 * 1000, until = since + 40 * 1000;
            errors(since - 200 * 1000, since - 192 * 1000); // an earlier hiccup
            errors(since - 10 * 1000, until);
            // the timer's check comes when the database answers again, and before the second good answer says so
            outage = { since, until: null, failures: 9, timedOut: 0, message: 'ECONNREFUSED', lastFailedAt: until - 3000, pathFailures: 1, stretches: [[since, null]] };
            await s.minutes(1);
            assert.deepEqual(await all(), [], 'not told as server errors, and not told as over');
            outage = { ...outage, until };
            s.world.healthRuns.push(healthRun(since + 20 * 1000, 'down')); // a health round of that time
            await s.runner.runNow();
            const one = [['services:down:database', 'resolved', iso(since), iso(until), 'Database down for less than a minute']];
            assert.deepEqual(await all(), one);
            await s.minutes(3);
            assert.deepEqual(await all(), one);
            assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => i.occurrences), [1]);
            // with the detection or its Services detector off nothing is written, and not later either
            for (const off of [conf, conf.detectors.services]) {
                const t = s.now() + 10 * 1000;
                off.enabled = false;
                outage = { ...outage, since: t, until: t + 40 * 1000, lastFailedAt: t + 37 * 1000, stretches: [[t, t + 40 * 1000]] };
                await s.minutes(2);
                off.enabled = true;
                await s.minutes(1);
                assert.deepEqual(await all(), one);
            }
        });
    } finally { s.cleanup(); }
});

// what the question every 10 seconds saw (databaseWatch.js outage()), seconds after t0
const sawOutage = (t0, since, until, more = {}) => ({
    since: t0 + since * 1000, until: until === null ? null : t0 + until * 1000, lastFailedAt: t0 + ((until === null ? since : until) - 3) * 1000, failures: 9, timedOut: 0, message: 'ECONNREFUSED',
    pathFailures: 1, times: 1, awayMs: 0, stretches: [[t0 + since * 1000, until === null ? null : t0 + until * 1000]], repeats: false, ...more
});
const told = async (s) => (await s.store.list({ status: 'all' })).sort((a, b) => a.id - b.id).map((i) => [i.fingerprint, i.status, i.title]);
function withOutage(overrides = {}) {
    const box = { outage: null, mails: [], sweeps: 0 };
    const faultMail = () => ({ outageDown: (o) => box.mails.push(['down', o.since]), outageBack: (o) => box.mails.push(['back', o.since]), sweep: async () => { box.sweeps++; }, onOpen: async () => {} });
    const s = setup({}, { maintenance: () => ({ runs: [], intervalSeconds: 300, outage: box.outage }), faultMail, ...overrides });
    const file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl');
    return Object.assign(box, { s, lines: (from, to) => { for (let t = from; t < to; t += 1500) fs.appendFileSync(file, JSON.stringify({ at: iso(t), process: 'server', level: 'error', message: 'connect ECONNREFUSED 127.0.0.1:' + (process.env.DB_PORT || 3306) }) + '\n'); } });
}

test('the question alone writes no incident and hides no error line: a path check must have failed in the same stretch', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now();
        box.lines(t0 + 1000, t0 + 40000);
        box.outage = sawOutage(t0, 5, null, { pathFailures: 0 });
        await s.minutes(1);
        assert.deepEqual((await told(s)).map((i) => i[0]), ['logs:burst:-'], 'the lines count while it goes on');
        box.outage = sawOutage(t0, 5, 70, { pathFailures: 0 });
        await s.minutes(3);
        assert.deepEqual((await told(s)).map((i) => i[0]), ['logs:burst:-']);
        // what was found before its end is no older news either: a health round that says down is not taken for one of an outage
        s.world.healthRuns.push(healthRun(t0 + 20000, 'down'), healthRun(t0 + 60000, 'down'));
        await s.minutes(1);
        assert.ok((await told(s)).some((i) => i[0] === 'services:down:database'));
    });
});

test('a sign off that was saved in the time of an outage cuts it: the database worked then', async (t) => {
    // saves, in seconds after t0: what is left of an outage from 5 to 65 with its last failed question at 62, as [from, to] in seconds
    const cases = [
        [[], [5, 65], /\(9 failed checks\)/], [[1, 4, 66], [5, 65], /\(9 failed checks\)/], [[63], [5, 63], /\(9 failed checks\)/], [[61, 63], [5, 45.5], /./, 30], [[61, 63], null],
        [[62], [5, 62], /./], [[61.5], [5, 61.5], /\(9 failed checks\)/], [[8, 20], [36, 65], /Singapore time\. Feedback/, 51], [[20, 64], [35.5, 64], /could not be saved in that time/, 50], [[10, 40], null], [[30, 60], null],
        [[8, 20], null], [[20, 64], null], [[6], null] // with few visitors nobody comes for 59 seconds, that is no proof
    ];
    for (const [saves, left, words, lost] of cases) {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await quietly(async () => {
            await s.minutes(6);
            const t0 = s.now();
            s.world.saves = saves.map((x) => t0 + x * 1000);
            if (lost) loseSignOffs(s, t0, [{ at: lost }]);
            box.outage = sawOutage(t0, 5, 65);
            await s.minutes(2);
            const rows = await s.store.list({ status: 'all' }), name = saves.join();
            if (!left) return assert.deepEqual(rows, [], name);
            assert.deepEqual(rows.map((i) => [(Date.parse(i.opened_at) - t0) / 1000, (Date.parse(i.resolved_at) - t0) / 1000]), [left], name);
            assert.match(rows[0].explanation, words, name);
        });
    }
});

test('an outage that the regular checks counted is cut into its parts, and each part with a lost sign off stays', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now();
        s.world.dbDown = true;
        await failMinutes(s, 5);
        s.world.dbDown = false;
        s.world.saves = [t0 + 100000, t0 + 110000, t0 + 200000]; // the first failed check was at 60 s, the last one at 300 s
        loseSignOffs(s, t0, [{ at: 80 }, { at: 151 }, { at: 251 }]);
        await s.minutes(1);
        const [row] = await s.store.list({ status: 'all' }), closing = (await s.store.events(row.id)).at(-1).detail;
        assert.deepEqual(closing.stretches.map((part) => part.map((x) => (x - t0) / 1000)), [[60, 90], [131, 175.5], [226, 360]]);
        assert.match(row.title, /came and went/);
        assert.doesNotMatch(row.explanation, /could not be read/);
        assert.doesNotMatch(row.explanation, /answered for a minute/, 'nobody saw that');
    });
});

test('a database that came and went: when the lost sign offs cannot be read, only the parts stay in which a check of the detection failed too', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now(), S = 1000, goes = { ...sawOutage(t0, 5, null), times: 2, repeats: true, stretches: [[t0 + 5 * S, t0 + 15 * S], [t0 + 70 * S, null]] };
        box.outage = goes;
        await s.minutes(1); // answers at 60
        s.world.dbDown = true;
        await failMinutes(s, 2); // 120 and 180 fail
        s.world.dbDown = false;
        await s.minutes(3); // 240, 300 and 360 answer, and the question goes on failing
        s.world.saves = [t0 + 12 * S, t0 + 110 * S, t0 + 190 * S];
        s.world.lostError = 'the table is damaged';
        box.outage = { ...goes, until: t0 + 400 * S, lastFailedAt: t0 + 397 * S, repeats: false, stretches: [goes.stretches[0], [t0 + 70 * S, t0 + 400 * S]], awayMs: 340 * S };
        await s.minutes(1);
        const [row] = (await s.store.list({ status: 'all' })).filter((i) => i.fingerprint === 'services:down:database'), closing = (await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop().detail;
        assert.deepEqual(closing.stretches.map((part) => part.map((x) => (x - t0) / S)), [[5, 12], [111, 190]], 'no check failed from 70 to 110');
        assert.match(row.explanation, /Which sign offs were lost could not be read/);
        assert.equal(row.evidence.awaySeconds, 86);
    });
});

// sign offs that were not saved, at so many seconds after t0. says: the error line that the kiosk server wrote after tookS seconds
const REFUSED = '❌ Error in submit-feedback: Error: connect ECONNREFUSED 127.0.0.1:' + (process.env.DB_PORT || 3306);
function loseSignOffs(s, t0, rows) {
    s.world.lost = rows.map((row) => ({ ...row, at: t0 + row.at * 1000 }));
    const lines = rows.filter((row) => row.says !== null).map(({ at, tookS = 0.007, says = REFUSED }) => JSON.stringify({ at: iso(t0 + (at + tookS) * 1000), process: 'kiosk', level: 'error', message: says }) + '\n');
    fs.appendFileSync(path.join(path.dirname(s.outageFile), 'app-events-server.jsonl'), lines.join(''));
}

test('a short part of an outage counts when a sign off in it got no answer, and without one it does not', async (t) => {
    // the saved ones at 12, 30 and 55 s cut the outage from 5 to 65 s. From a lost one to a saved one half of the time counts. lost: the others, in seconds. left: the parts that stay
    for (const [what, lost, left] of [
        ['none was lost', [], null],
        ['one was refused in the second part', [{ at: 20 }], [[16.5, 25]]],
        ['two in the second and one in the third', [{ at: 17 }, { at: 24 }, { at: 40 }], [[15, 27], [35.5, 47.5]]],
        ['one in the first and one in the last', [{ at: 8 }, { at: 60 }], [[5, 10], [58, 65]]],
        ['the visitor left before the end of a save that failed', [{ at: 20, outcome: 'client_gone' }], [[16.5, 25]]],
        ['nobody saw how it ended', [{ at: 20, outcome: 'client_gone', save_ms: null }], null],
        ['one over the daily limit was answered as it should be', [{ at: 20, outcome: 'daily_limit' }], null],
        ['it hung for 10 seconds before the save began', [{ at: 15, gate_ms: null, save_ms: null, tookS: 10, says: '❌ Error in submit-feedback: Error: MySQL gave no answer within 10 seconds' }], [[14, 22.5]]],
        // not saved for another reason, or nobody knows why: that proves nothing about the database
        ['a table was missing', [{ at: 20, says: "❌ Error in submit-feedback: Error: Table 'kiosk.users' doesn't exist" }], null],
        ['the kiosk wrote no line about it', [{ at: 20, says: null }], null],
        ['the line is about another request', [{ at: 20, says: '❌ GET /api/feedback/questions failed: Error: connect ECONNREFUSED 127.0.0.1:' + (process.env.DB_PORT || 3306) }], null],
        ['the line came long after it ended', [{ at: 20, tookS: 8 }], null],
        ['the line came before it', [{ at: 20, tookS: -3 }], null],
        ['they cannot be read', 'the table is damaged', null]
    ]) for (const times of [1, 2]) {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await quietly(async () => {
            await s.minutes(6);
            const t0 = s.now(), S = 1000;
            s.world.saves = [12, 30, 55].map((x) => t0 + x * S);
            if (typeof lost === 'string') s.world.lostError = lost;
            else loseSignOffs(s, t0, lost);
            box.outage = sawOutage(t0, 5, 65, { times });
            await s.minutes(2);
            const [row] = await s.store.list({ status: 'all' }), name = `${what}, ${times}`;
            if (!left) return assert.equal(row, undefined, name);
            const closing = (await s.store.events(row.id)).at(-1).detail, parts = closing.stretches || [[Date.parse(row.opened_at), Date.parse(row.resolved_at)]];
            assert.deepEqual(parts.map((part) => part.map((x) => (x - t0) / S)), left, name);
        });
    }
});

test('when only the connections of the question and of the path check fail, nothing is written, however few visitors come', async (t) => {
    // the question fails for 15 minutes. The checks of the detection get their answer each minute, or (hard) fail too
    for (const [every, hard] of [[25, false], [40, false], [90, false], [0, false], [40, true], [90, true]]) await quietly(async () => {
        const box = withOutage(), { s } = box, name = `a visitor every ${every} s, ${hard}`;
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now(), S = 1000;
        s.world.saves = every ? Array.from({ length: Math.floor(900 / every) }, (_, i) => t0 + (i * every + 12) * S) : [];
        s.world.dbDown = hard;
        for (let minute = 1; minute <= 15; minute++) {
            box.outage = sawOutage(t0, 5, null, { lastFailedAt: t0 + (minute * 60 - 2) * S });
            if (hard) await failMinutes(s, 1); else await s.minutes(1);
        }
        s.world.dbDown = false;
        box.outage = sawOutage(t0, 5, 905);
        await s.minutes(3);
        const wrote = (await s.store.list({ status: 'all' })).map((i) => [i.opened_at, i.resolved_at]);
        assert.deepEqual(wrote, [], name);
    });
});

test('a time that ended at a check while the question goes on failing counts when a sign off in it was lost, and the times before it stay', async (t) => {
    // the checks answer at 60 and 120 s
    for (const [stretches, lost, left, over] of [[[[5, null]], [30], [[5, 60]]], [[[5, null]], [], null], [[[5, null]], [], null, 115], [[[5, null]], [30], [[5, 60]], 115], [[[1, 20], [30, null]], [], [[1, 20]]], [[[1, 20], [30, null]], [40], [[1, 20], [30, 60]]]]) await quietly(async () => {
        const box = withOutage(), { s } = box, name = JSON.stringify([stretches, lost, over]);
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now(), S = 1000;
        loseSignOffs(s, t0, lost.map((at) => ({ at })));
        box.outage = sawOutage(t0, stretches[0][0], null, { times: stretches.length, stretches: stretches.map((part) => part.map((x) => x && t0 + x * S)), lastFailedAt: t0 + 118 * S });
        await s.minutes(1);
        if (over) box.outage = sawOutage(t0, stretches[0][0], over); // the question got its answer before the second check
        await s.minutes(1);
        const [row] = await s.store.list({ status: 'all' });
        if (!left) return assert.equal(row, undefined, name);
        const parts = (await s.store.events(row.id)).at(-1).detail.stretches || [[Date.parse(row.opened_at), Date.parse(row.resolved_at)]];
        assert.deepEqual(parts.map((part) => part.map((x) => (x - t0) / S)), left, name);
    });
});

test('while the sign offs are not recorded nobody can say which were lost, so half a minute decides and the incident says it', async (t) => {
    const before = process.env.SIGNOFF_TRACE;
    t.after(() => { if (before === undefined) delete process.env.SIGNOFF_TRACE; else process.env.SIGNOFF_TRACE = before; });
    for (const [setting, left] of [['off', [13, 65]], ['on', null]]) await quietly(async () => {
        process.env.SIGNOFF_TRACE = setting;
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now(), S = 1000;
        s.world.saves = [t0 + 12 * S];
        box.outage = sawOutage(t0, 5, 65);
        await s.minutes(2);
        const [row] = await s.store.list({ status: 'all' });
        if (!left) return assert.equal(row, undefined);
        assert.deepEqual([row.opened_at, row.resolved_at], left.map((x) => iso(t0 + x * S)));
        assert.match(row.explanation, /Which sign offs were lost could not be read/);
        // cut by a check that got its answer at 60 s, and nobody signed off: then nothing is said about sign offs in between
        const none = withOutage(), from = await none.s.minutes(6).then(() => none.s.now());
        t.after(none.s.cleanup);
        none.outage = sawOutage(from, 10, null);
        await none.s.minutes(1);
        none.s.world.dbDown = true;
        await failMinutes(none.s, 1);
        none.s.world.dbDown = false;
        none.outage = sawOutage(from, 10, 150);
        none.s.advance(40000);
        await none.s.runner.runNow({ extra: true });
        const [one] = await none.s.store.list({ status: 'all' });
        assert.deepEqual([one.opened_at, one.resolved_at], [iso(from + 61 * S), iso(from + 150 * S)]);
        assert.doesNotMatch(one.explanation, /Which sign offs were lost/);
    });
});

test('when the lost sign offs cannot be read, a part of half a minute still counts, and one that leaves nothing changes no open incident', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now(), S = 1000;
        s.world.saves = [t0 + 12 * S];
        s.world.lostError = 'the table is damaged';
        box.outage = sawOutage(t0, 5, 65);
        await s.minutes(2);
        const [row] = await s.store.list({ status: 'all' });
        assert.deepEqual([row.opened_at, row.resolved_at], [iso(t0 + 13 * S), iso(t0 + 65 * S)]);
        assert.match(row.explanation, /Which sign offs were lost could not be read, so a part of it between two saved sign offs counts only from half a minute on\./);
        assert.equal('stretches' in (await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop().detail, false, 'its own times are the ones of the outage');
        // later the incident is open, and a single time leaves nothing
        const t1 = s.now(), open = { status: 'open', title: 'Database down', resolved_at: null, evidence: { ...row.evidence, times: 3 } };
        await s.store.update(row.id, open);
        s.world.saves = [t1 + 12 * S, t1 + 25 * S];
        box.outage = sawOutage(t1, 5, 35);
        await s.minutes(1);
        assert.equal((await s.store.list({ status: 'all' }))[0].title, 'Database down');
        // and one that is written closes it with its own times, although the incident opened before
        const t2 = s.now();
        s.world.saves = [];
        box.outage = sawOutage(t2, 5, null);
        s.world.dbDown = true;
        await failMinutes(s, 2);
        s.world.dbDown = false;
        box.outage = sawOutage(t2, 5, 125);
        await s.minutes(1);
        assert.deepEqual((await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop().detail.stretches, [[t2 + 5 * S, t2 + 125 * S]]);
    });
});

test('a check that got an answer early in a database that comes and goes does not end the outage there', async (t) => {
    await quietly(async () => {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now(), S = 1000, all = [...Array(16)].map((_, i) => [t0 + (5 + 30 * i) * S, t0 + (30 + 30 * i) * S]);
        const upTo = (n, more) => sawOutage(t0, 5, null, { times: n, stretches: [...all.slice(0, n - 1), [all[n - 1][0], null]], ...more });
        // each check falls into a good moment. At the first one the database went away twice, and nobody knows yet that it goes on
        box.outage = upTo(2, {});
        await s.minutes(1);
        for (let n = 4; n <= 16; n += 2) {
            box.outage = upTo(n, { repeats: true });
            await s.minutes(1);
        }
        assert.deepEqual((await told(s)).map((i) => i[2]), ['Database comes and goes']);
        box.outage = sawOutage(t0, 5, 480, { times: 16, stretches: all, awayMs: 400 * S });
        await s.minutes(2);
        const [row] = await s.store.list({ status: 'all' }), closing = (await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop();
        assert.deepEqual([row.status, row.title, row.evidence.awaySeconds, closing.detail.stretches.length, iso(closing.at)], ['resolved', 'Database came and went for 8 minutes', 400, 16, iso(t0 + 480 * S)]);
    });
});

test('a second outage that ends at a check is told too, while the question goes on failing', async (t) => {
    const box = withOutage(), { s } = box, ends = [];
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        for (let i = 0; i < 2; i++) {
            const t0 = s.now();
            loseSignOffs(s, t0, [{ at: 30 }]);
            box.outage = sawOutage(t0, 5, null, { lastFailedAt: t0 + 118000 });
            await s.minutes(2);
            ends.push(iso(t0 + 60000));
            const closed = [];
            for (const row of await s.store.list({ status: 'all' })) closed.push(...(await s.store.events(row.id)).filter((e) => e.type === 'resolved').map((e) => iso(e.at)));
            assert.deepEqual(closed.sort(), ends, `after outage ${i + 1}`);
            await s.minutes(20);
        }
    });
});

test('an open incident of a database that came and went is closed also when nothing proves how long it was away, and its own times are not counted', async (t) => {
    for (const lost of [[], [35]]) await quietly(async () => {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now(), S = 1000, stretches = [[t0 + 5 * S, t0 + 25 * S], [t0 + 30 * S, t0 + 50 * S], [t0 + 62 * S, t0 + 80 * S]];
        box.outage = sawOutage(t0, 5, null, { times: 3, repeats: true, stretches });
        s.world.dbDown = true;
        await failMinutes(s, 1);
        s.world.dbDown = false;
        await s.minutes(1);
        assert.deepEqual((await told(s)).map((i) => i[2]), ['Database comes and goes']);
        s.world.saves = [12, 20, 40, 70].map((x) => t0 + x * S);
        loseSignOffs(s, t0, lost.map((at) => ({ at })));
        box.outage = sawOutage(t0, 5, 80, { times: 3, stretches, awayMs: 58 * S });
        await s.minutes(2);
        const [row] = await s.store.list({ status: 'all' }), closing = (await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop();
        if (lost.length) return assert.deepEqual([row.status, row.title, closing.detail.stretches], ['resolved', 'Database down for less than a minute', [[t0 + 30 * S, t0 + 37.5 * S]]]);
        assert.deepEqual([row.status, row.evidence.awaySeconds, closing.detail.stretches], ['resolved', 0, []]);
        assert.match(row.explanation, /did not answer 3 separate times between .* Singapore time\. .*The database answered in between, so how long it was away is not known\./);
        assert.doesNotMatch(row.explanation, /ign offs were saved/);
        assert.doesNotMatch(row.explanation, /together for|could not be saved/);
    });
});

test('sign offs that cannot be read are not known, so the incident does not say that none was saved', async (t) => {
    for (const times of [1, 2]) {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await quietly(async () => {
            await s.minutes(6);
            const t0 = s.now(), stretches = times === 1 ? [[t0 + 5000, t0 + 65000]] : [[t0 + 5000, t0 + 20000], [t0 + 40000, t0 + 65000]];
            s.world.savesError = 'the table is damaged';
            box.outage = sawOutage(t0, 5, 65, { times, awayMs: 40000, stretches });
            await s.minutes(2);
            const [row] = await s.store.list({ status: 'all' });
            assert.match(row.title, times === 1 ? /down for/ : /came and went/);
            assert.doesNotMatch(row.explanation, /could not be saved/);
        });
    }
});

test('when the database is away again while the sign offs are read, the outage waits in the file and is written later', async (t) => {
    for (const error of ['savesError', 'lostError']) await quietly(async () => {
        const box = withOutage(), { s } = box;
        t.after(s.cleanup);
        await s.minutes(6);
        const t0 = s.now();
        s.world.dbDown = true;
        await failMinutes(s, 3);
        s.world.dbDown = false;
        s.world.saves = [t0 + 100000];
        loseSignOffs(s, t0, [{ at: 80 }, { at: 131 }]);
        s.world[error] = 'refused';
        await s.minutes(2).catch(() => {});
        assert.deepEqual(await s.store.list({ status: 'all' }), []);
        s.world[error] = null;
        await s.minutes(2);
        const [row] = await s.store.list({ status: 'all' });
        assert.deepEqual((await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop().detail.stretches.map((part) => (part[0] - t0) / 1000), [60, 116]);
    });
});

test('a restart while the database comes and goes keeps the times that were seen, and the good ones in between are no down time', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now();
        const going = { ...sawOutage(t0, 5, null), times: 3, repeats: true, awayMs: 80000, stretches: [[t0 + 5000, t0 + 45000], [t0 + 85000, t0 + 125000], [t0 + 165000, t0 + 170000]], lastFailedAt: t0 + 168000 };
        createOutage({ file: s.outageFile }).goes(going, t0 + 175000); // the server that stopped
        const again = withOutage({ outage: () => createOutage({ file: s.outageFile }) });
        t.after(again.s.cleanup);
        await again.s.minutes(6);
        const [row] = await again.s.store.list({ status: 'all' }), closing = (await again.s.store.events(row.id)).at(-1).detail;
        assert.deepEqual([row.title, closing.stretches], ['Database came and went for 2 minutes', going.stretches], 'its times are known, so it is not about 2 minutes');
        assert.equal(row.evidence.pathFailures, 1, 'the new server has no list of those checks');
        assert.doesNotMatch(row.explanation, /answered for a minute/, 'no server was there to see that');
        assert.deepEqual(again.mails.filter((m) => m[0] === 'back').length, 1);
        // one that went on for hours: its last stretch holds the time of all later ones, so its end is no moment (databaseWatch.js)
        const long = withOutage({ outage: () => createOutage({ file: long.file }) });
        t.after(long.s.cleanup);
        long.file = long.s.outageFile;
        await long.s.minutes(6);
        const t1 = long.s.now() - 3 * HOUR;
        createOutage({ file: long.file }).goes({ ...going, since: t1 + 5000, folded: true, times: 1000, stretches: [[t1 + 5000, t1 + 45000], [t1 + 85000, t1 + HOUR]], lastFailedAt: t1 + 2 * HOUR }, t1 + 2 * HOUR + 5000);
        const next = withOutage({ outage: () => createOutage({ file: long.file }) });
        t.after(next.s.cleanup);
        next.s.world.saves = [t1 + 20000, t1 + 30 * MINUTE]; // two sign offs were saved: one in the first time, so that one goes, and one somewhere in between
        await next.s.minutes(6);
        assert.deepEqual((await told(next.s)).map((i) => i[2]), ['Database came and went for 119 minutes']);
    });
});

test('when only new connections go on failing, the outage ended at the first check that got an answer', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now();
        s.world.dbDown = true;
        box.outage = sawOutage(t0, 10, null);
        await failMinutes(s, 1);
        s.world.dbDown = false;
        await s.minutes(1);
        assert.deepEqual(await told(s), [], 'one answer can come just before the question gets one too');
        await s.minutes(1);
        const list = await s.store.list({ status: 'all' });
        assert.deepEqual(list.map((i) => [i.title, i.opened_at, i.resolved_at]), [['Database down for about 2 minutes', iso(t0 + 10000), iso(t0 + 120000)]]);
        box.outage = sawOutage(t0, 10, 3600);
        await s.minutes(65);
        assert.equal((await s.store.list({ status: 'all' })).length, 1);
        assert.equal((await s.store.list({ status: 'all' }))[0].resolved_at, iso(t0 + 120000));
        // the clock was set back after it began, so the first answer has an earlier time than the beginning
        const back = withOutage(), t2 = await back.s.minutes(6).then(() => back.s.now());
        back.outage = sawOutage(t2, 3600, null);
        await back.s.minutes(3);
        assert.deepEqual(await told(back.s), []);
        back.outage = sawOutage(t2, 3600, 3665);
        await back.s.minutes(1);
        assert.deepEqual(await told(back.s), [['services:down:database', 'resolved', 'Database down for 1 minute']]);
        back.s.cleanup();
        // the same for one that came and went: its last stretch ends there too
        const went = withOutage(), t1 = await went.s.minutes(6).then(() => went.s.now());
        went.outage = sawOutage(t1, 1, null, { times: 3, awayMs: 60000, stretches: [[t1 + 1000, t1 + 20000], [t1 + 30000, t1 + 65000], [t1 + 90000, null]] });
        await went.s.minutes(2);
        const [gone] = await went.s.store.list({ status: 'all' });
        assert.deepEqual([gone.title, gone.evidence.stretches], ['Database came and went for less than a minute', [[t1 + 1000, t1 + 20000], [t1 + 30000, t1 + 60000]]]);
        went.s.cleanup();
        // the question gets an answer a minute later than the first check: the time of the check stands. A few seconds later: its own
        for (const [until, title] of [[190, 'Database down for about 2 minutes'], [130, 'Database down for 2 minutes']]) {
            const one = withOutage(), from = await one.s.minutes(6).then(() => one.s.now());
            one.s.world.dbDown = true;
            one.outage = sawOutage(from, 10, null);
            await failMinutes(one.s, 1);
            one.s.world.dbDown = false;
            await one.s.minutes(1);
            one.outage = sawOutage(from, 10, until);
            one.s.advance(20000);
            await one.s.runner.runNow({ extra: true });
            assert.deepEqual((await told(one.s)).map((i) => i[2]), [title]);
            one.s.cleanup();
        }
        // no answer again after it: the first one was no end, but the database worked then
        for (const [first, saves, left] of [[false, [], [[61, 150]]], [false, [100], [[70.5, 90], [115.5, 150]]], ['held', [], [[61, 150]]]]) {
            const two = withOutage(), from = await two.s.minutes(6).then(() => two.s.now());
            two.outage = sawOutage(from, 10, null);
            two.s.world.dbDown = first;
            if (first) await assert.rejects(() => two.s.minutes(1), /waits/); else await two.s.minutes(1);
            two.s.world.dbDown = true;
            await failMinutes(two.s, 1);
            two.s.world.dbDown = false;
            two.s.world.saves = saves.map((at) => from + at * 1000);
            if (saves.length) loseSignOffs(two.s, from, [{ at: 80 }, { at: 130 }]);
            two.outage = sawOutage(from, 10, 150);
            two.s.advance(40000);
            await two.s.runner.runNow({ extra: true });
            const [one] = await two.s.store.list({ status: 'all' }), parts = (await two.s.store.events(1)).at(-1).detail.stretches || [[Date.parse(one.opened_at), Date.parse(one.resolved_at)]];
            assert.deepEqual(parts.map((part) => part.map((x) => (x - from) / 1000)), left, 'no check failed before the first answer');
            two.s.cleanup();
        }
    });
});

test('the check after a return neither forgets a failed one nor counts as one, so the email about a database that keeps going goes out', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now(), extra = () => s.runner.runNow({ extra: true });
        s.world.dbDown = true;
        await failMinutes(s, 1); // the first regular check that failed
        await assert.rejects(extra);
        await assert.rejects(extra);
        assert.deepEqual(box.mails, [], 'an extra one that fails is no second failed check');
        s.world.dbDown = false;
        s.advance(5000);
        await extra();
        s.world.dbDown = true;
        await failMinutes(s, 1);
        assert.deepEqual(box.mails, [['down', t0 + 125000]], 'the second regular one: told, from the time it was away again');
        s.world.dbDown = false;
        await s.minutes(1);
        assert.deepEqual(box.mails.slice(1), [['back', t0 + 125000]]);
        // a regular check that gets an answer still forgets one failed check
        s.world.dbDown = true;
        await failMinutes(s, 1);
        s.world.dbDown = false;
        await s.minutes(1);
        s.world.dbDown = true;
        await failMinutes(s, 1);
        assert.equal(box.mails.length, 2);
    });
});

test('a database that comes and goes is one open incident until it has stayed for a minute, with four lines of history and one email', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now(), S = 1000;
        const first = () => sawOutage(t0, 5, 40, { stretches: [[t0 + 5 * S, t0 + 40 * S]] });
        box.outage = first();
        s.advance(45 * S);
        await s.runner.runNow({ extra: true });
        assert.deepEqual((await told(s)).map((i) => i.slice(1)), [['resolved', 'Database down for less than a minute']]);
        // it is away again. The path check failed, and a check finds it there in between
        const goes = (times, last) => sawOutage(t0, 80, null, { times, repeats: true, awayMs: times * 30 * S, stretches: Array.from({ length: times }, (_, i) => [t0 + (80 + i * 60) * S, i + 1 < times || last ? t0 + (110 + i * 60) * S : null]) });
        box.outage = goes(1, true);
        await s.minutes(1);
        assert.deepEqual((await told(s)).map((i) => i[1]), ['resolved'], 'the second time alone is no coming and going yet');
        for (const [times, down] of [[2, false], [3, true], [4, false], [5, true], [6, false]]) {
            box.outage = goes(times, !down);
            box.lines(s.now() + 1000, s.now() + 30000);
            s.world.dbDown = down;
            if (down) await failMinutes(s, 1); else await s.minutes(1);
            assert.deepEqual((await told(s)).map((i) => i.slice(1)), [['open', 'Database comes and goes']], `${times} times`);
        }
        const open = (await s.store.list({ status: 'all' }))[0];
        assert.match(open.explanation, /did not answer 6 separate times since .* Singapore time, together for about 3 minutes\. It counts as working again once it has answered for a minute\. A sign off can be lost each time it is away\./);
        assert.deepEqual([open.evidence.times, open.evidence.awaySeconds, open.evidence.until], [6, 180, undefined]);
        assert.deepEqual(box.mails.map((m) => m[0]), ['down'], 'two regular checks failed, also with good ones in between');
        const kept = () => (JSON.parse(fs.readFileSync(s.outageFile, 'utf8')).going || {}).times;
        assert.equal(kept(), 6, 'a restart now finds what was seen');
        // it stays
        const until = t0 + 410 * S;
        box.outage = { ...goes(6, true), until, repeats: false };
        s.advance(60 * S);
        await s.runner.runNow({ extra: true });
        const [row] = await s.store.list({ status: 'all' }), history = (await s.store.events(row.id)).map((e) => e.type);
        assert.deepEqual([(await told(s)).length, row.status, row.title, row.evidence.until], [1, 'resolved', 'Database came and went for 5 minutes', iso(t0 + 405 * S)], 'the last check of before got an answer 5 seconds earlier');
        assert.deepEqual(history.filter((type) => !['seen', 'advice'].includes(type)), ['opened', 'resolved', 'reopened', 'resolved']);
        assert.equal(kept(), undefined);
        const closing = (await s.store.events(row.id)).filter((e) => e.type === 'resolved').pop();
        assert.deepEqual([closing.detail.reason, closing.detail.stretches.length], ['database-back', 6]);
        assert.deepEqual(box.mails.map((m) => m[0]), ['down', 'back']);
        assert.equal(box.mails[0][1], box.mails[1][1], 'the last email is about the same outage');
        await s.minutes(3);
        assert.equal((await told(s)).length, 1);
    });
});

test('a database that is away at every regular check gets its incident while it comes and goes, by one more look at a good answer', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        assert.equal(s.runner.lookAgain(), null, 'no check yet');
        await s.minutes(6);
        assert.equal(s.runner.lookAgain(), null, 'the newest check reached it');
        const t0 = s.now(), S = 1000;
        box.outage = sawOutage(t0, 5, null, { times: 3, repeats: true, awayMs: 30 * S, stretches: [[t0 + 5 * S, t0 + 15 * S], [t0 + 25 * S, t0 + 35 * S], [t0 + 55 * S, null]] });
        s.world.dbDown = true;
        await failMinutes(s, 1);
        await assert.rejects(() => s.runner.lookAgain()); // away again before the look
        assert.deepEqual(box.mails, [], 'that is no second failed check');
        s.world.dbDown = false;
        s.advance(5 * S);
        const swept = async (work) => { const before = box.sweeps; await work(); return box.sweeps - before; };
        assert.equal(await swept(() => s.runner.lookAgain()), 0, 'no end of the outage for the emails');
        assert.deepEqual((await told(s)).map((i) => i.slice(1)), [['open', 'Database comes and goes']]);
        assert.equal(s.runner.lookAgain(), null, 'once for each check that did not reach it');
        assert.equal(await swept(() => s.minutes(1)), 1, 'a regular check sends the emails of the other faults also now');
        box.outage = { ...box.outage, until: s.now(), repeats: false };
        assert.equal(await swept(() => s.runner.runNow({ extra: true })), 1, 'and so does the one at the end');
    });
});

test('an incident that was opened after the last time the database was away does not close before it opened', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const t0 = s.now(), stretches = [[t0 + 1000, t0 + 5000], [t0 + 9000, t0 + 20000]];
        box.outage = sawOutage(t0, 1, null, { times: 2, repeats: true, awayMs: 15000, stretches });
        await s.minutes(1); // opened at 60 s, and it never went away again
        box.outage = sawOutage(t0, 1, 20, { times: 2, awayMs: 15000, stretches });
        s.advance(22000);
        await s.runner.runNow({ extra: true });
        const [row] = await s.store.list({ status: 'all' }), events = await s.store.events(row.id);
        assert.deepEqual([row.title, row.opened_at, row.resolved_at, row.evidence.until], ['Database came and went for less than a minute', iso(t0 + 60000), iso(t0 + 60000), iso(t0 + 20000)]);
        assert.deepEqual(events.filter((e) => e.type !== 'advice').map((e) => [e.type, e.at]), [['opened', iso(t0 + 60000)], ['resolved', iso(t0 + 60000)]]);
    });
});

test('two checks at the same moment write a short outage once, and a clock that was set back hides nothing later', async (t) => {
    const box = withOutage(), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        box.outage = sawOutage(s.now(), 5, 40);
        s.advance(45000);
        await Promise.all([s.runner.runNow({ extra: true }), s.runner.runNow(), s.runner.runNow()]);
        assert.equal((await told(s)).length, 1);
        // the clock goes back an hour in the next outage. Health rounds after it that say down are news, not left over from it
        const t1 = s.now();
        box.outage = sawOutage(t1, 5, 40);
        s.advance(45000 - 60 * MINUTE);
        await s.runner.runNow({ extra: true });
        await s.minutes(1);
        s.world.healthRuns.push(healthRun(s.now() - 40000, 'down'), healthRun(s.now() - 20000, 'down'));
        await s.minutes(1);
        assert.ok((await s.store.list({ status: 'open' })).some((i) => i.fingerprint === 'services:down:database'));
    });
});

test('only the newest 5 short outages are kept to leave their error lines out', async (t) => {
    const box = withOutage({ settings: () => ({ ...structuredClone(settings.DEFAULTS), cooldownMinutes: 0 }) }), { s } = box;
    t.after(s.cleanup);
    await quietly(async () => {
        await s.minutes(6);
        const starts = [];
        for (let n = 0; n < 6; n++) {
            const t0 = s.now();
            starts.push(t0);
            box.outage = sawOutage(t0, 5, 40);
            for (const later of [6, 30]) box.lines(t0 + later * 1000, t0 + later * 1000 + 1);
            s.advance(45000);
            await s.runner.runNow({ extra: true });
            s.advance(60000);
        }
        const left = s.runner.countedLogs(24).map((e) => Date.parse(e.at));
        assert.deepEqual(left, [starts[0] + 6000, starts[0] + 30000], 'the lines of the oldest one count again, the ones of the other 5 do not');
    });
});

test('one outage has one length: the question every 10 seconds tells its first and last moment, and without it the title says about', async () => {
    const S = 1000;
    // seconds after the last check that passed; the checks fail at 60, 120 and 180 and the one at 240 passes
    for (const [what, since, until, opened, resolved, title] of [
        ['both seen', 22, 188, 22, 188, 'Database down for 3 minutes'],
        ['a check failed before the first question did', 64, 188, 60, 188, 'Database down for 2 minutes'],
        ['only the last check failed before it', 191, 215, 60, 215, 'Database down for 2 minutes'],
        ['it answered in between, before the last failed check', 22, 170, 22, 240, 'Database down for about 4 minutes'],
        ['another one, over before the checks failed', -200, -100, 60, 240, 'Database down for about 3 minutes'],
        ['a check passed after its first failed question', -20, 188, 60, 240, 'Database down for about 3 minutes'],
        ['it stopped again right after its end, before a check came', 22, 50, 60, 240, 'Database down for about 3 minutes'],
        ['another one after the last failed check', 200, 230, 60, 240, 'Database down for about 3 minutes'],
        ['a clock that was changed: no end after the check', 22, 250, 22, 240, 'Database down for about 4 minutes'],
        ['its end is not sure yet', 22, null, 22, 240, 'Database down for about 4 minutes'],
        ['the question saw nothing', null, null, 60, 240, 'Database down for about 3 minutes']
    ]) {
        let outage = null;
        const s = setup({}, { maintenance: () => ({ runs: [], intervalSeconds: 300, outage }) });
        try {
            await quietly(async () => {
                await s.minutes(6);
                const t0 = s.now(), at = (n) => (n === null ? null : t0 + n * S);
                if (since !== null) outage = { since: at(since), until: until !== null && until < 60 ? at(until) : null, failures: 20, timedOut: 0, message: 'ECONNREFUSED', pathFailures: 1, stretches: [[at(since), null]], lastFailedAt: at(since) };
                if (since < 0 && until < 0) await s.runner.runNow(); // written when it ended
                s.world.dbDown = true;
                await failMinutes(s, 3);
                s.world.dbDown = false;
                if (outage) outage = { ...outage, until: at(until) };
                await s.minutes(1);
                const [incident] = (await s.store.list({ status: 'all' })).filter((i) => i.fingerprint === 'services:down:database');
                assert.deepEqual([incident.evidence.since, incident.resolved_at, incident.title], [iso(at(opened)), iso(at(resolved)), title], what);
            });
        } finally { s.cleanup(); }
    }
});

test('what came after the first answer and before the check that saw it still belongs to the outage', async () => {
    let outage = null;
    const s = setup({}, { maintenance: () => ({ runs: [], intervalSeconds: 300, outage }) });
    const file = path.join(path.dirname(s.outageFile), 'app-events-server.jsonl');
    try {
        await quietly(async () => {
            await s.minutes(6);
            const t0 = s.now(), until = t0 + 188 * 1000;
            outage = { since: t0 + 22 * 1000, until: null, failures: 40, timedOut: 40, message: 'x', lastFailedAt: t0 + 180 * 1000, pathFailures: 1, stretches: [[t0 + 22 * 1000, null]] };
            s.world.dbDown = true;
            await failMinutes(s, 3);
            s.world.dbDown = false;
            outage = { ...outage, until };
            // sign offs that waited for a database that hung give up a while after it answers again, and a health round was still out
            for (const later of [1, 10, 20, 30]) for (let n = 0; n < 5; n++) fs.appendFileSync(file, JSON.stringify({ at: iso(until + later * 1000), process: 'server', level: 'error', message: 'MySQL gave no answer within 15 seconds' }) + '\n');
            s.world.healthRuns.push(healthRun(until + 15 * 1000, 'down'), healthRun(until + 20 * 1000, 'down'));
            await s.minutes(3);
            assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => [i.fingerprint, i.resolved_at, i.occurrences]), [['services:down:database', iso(until), 1]]);
        });
    } finally { s.cleanup(); }
});

test('an outage that both the checks and the question saw is one incident, and none is written with the detector off', async () => {
    let outage = null;
    const conf = structuredClone(settings.DEFAULTS);
    const s = setup({}, { maintenance: () => ({ runs: [], intervalSeconds: 300, outage }), settings: () => conf });
    try {
        await quietly(async () => {
            await s.minutes(6);
            const since = s.now() + 8000;
            outage = { since, until: null, failures: 40, timedOut: 0, message: 'ECONNREFUSED', lastFailedAt: s.now() + 170000, pathFailures: 1, stretches: [[since, null]] };
            s.world.dbDown = true;
            await failMinutes(s, 3);
            s.world.dbDown = false;
            const until = s.now() + 5000;
            outage = { ...outage, until };
            await s.minutes(2);
            const list = await s.store.list({ status: 'all' });
            assert.deepEqual(list.map((i) => [i.fingerprint, i.opened_at, i.resolved_at, i.title, i.occurrences]), [['services:down:database', iso(since), iso(until), 'Database down for 3 minutes', 1]], 'the times of the question, not of the checks');
            for (const off of [conf.detectors.services, conf]) {
                off.enabled = false;
                outage = { ...outage, since: s.now() + 60 * MINUTE, until: s.now() + 62 * MINUTE };
                s.advance(70 * MINUTE);
                await s.minutes(1);
                off.enabled = true;
                await s.minutes(1);
                assert.equal((await s.store.list({ status: 'all' })).filter((i) => i.fingerprint === 'services:down:database').length, 1);
            }
        });
    } finally { s.cleanup(); }
});

test('the visitor path runs of an outage that only the question saw open no second incident', async () => {
    let outage = null;
    const runs = [];
    const s = setup({}, { maintenance: () => ({ runs, intervalSeconds: 60, lastRunAt: runs.length ? runs[runs.length - 1].at : null, outage }) });
    try {
        await quietly(async () => {
            await s.minutes(6);
            const since = s.now() + 5000;
            runs.push(pathRun(since + 2000, 'down'), pathRun(since + 80 * 1000, 'down'));
            s.advance(120 * 1000);
            outage = { since, until: s.now() - 5000, failures: 30, timedOut: 0, message: 'ECONNREFUSED', lastFailedAt: s.now() - 9000, pathFailures: 2, stretches: [[since, s.now() - 5000]] };
            await s.runner.runNow();
            assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => [i.fingerprint, i.status, i.evidence.pathFailures]), [['services:down:database', 'resolved', 2]]);
            // it is away once more, and nobody knows yet whether it comes and goes
            const again = s.now() + 5000;
            runs.push(pathRun(again + 2000, 'down'), pathRun(again + 70 * 1000, 'down'));
            s.advance(80 * 1000);
            outage = sawOutage(again, 0, null, { pathFailures: 2, repeats: true, stretches: [[again, null]] });
            await s.runner.runNow();
            assert.deepEqual((await s.store.list({ status: 'open' })).map((i) => i.fingerprint), []);
        });
    } finally { s.cleanup(); }
});

// two named tablets that report every minute while the database answers; silentSince: the time of the last report of one
// that has a fault of its own
function reporting(s, silentSince = {}) {
    const last = {};
    s.world.names = { 'tab-000001': 'Tablet 1', 'tab-000002': 'Tablet 2' };
    Object.defineProperty(s.world, 'devices', { get: () => Object.keys(s.world.names).map((id) => {
        if (s.world.dbDown || silentSince[id] !== undefined) last[id] = Math.min(last[id] ?? s.now(), silentSince[id] ?? Infinity);
        // the first check after an outage comes before the first report
        else if (s.now() - (s.world.backAt ?? -Infinity) >= MINUTE) last[id] = s.now() - 20 * 1000;
        return { device_id: id, seconds_ago: (s.now() - (last[id] ?? s.now())) / 1000 };
    }) });
}
const tabletIncidents = async (s) => (await s.store.list({ status: 'all' })).filter((i) => i.fingerprint.startsWith('tablets:')).map((i) => [i.fingerprint, i.status]);
const outageOf = async (s, minutes) => {
    s.world.dbDown = true;
    void s.world.devices; // the last reports are from now
    await failMinutes(s, minutes);
    s.world.dbDown = false;
    s.world.backAt = s.now() + MINUTE;
};

test('after a database outage no tablet counts as offline for the time in which none could report', async () => {
    const s = setup();
    try {
        await quietly(async () => {
            reporting(s);
            await s.minutes(60);
            await outageOf(s, 30);
            const back = await s.minutes(1);
            assert.deepEqual(await tabletIncidents(s), [], 'at the first check the last reports are 31 minutes old');
            assert.match(back.notes.tablets, /^Watching again for 0 min/);
            await s.minutes(30);
            assert.deepEqual(await tabletIncidents(s), [], 'both tablets reported again');
        });
    } finally { s.cleanup(); }
});

test('tablets that stay silent after a database outage are found once the 10 minutes since its end are over', async () => {
    const s = setup();
    try {
        await quietly(async () => {
            const silent = {};
            reporting(s, silent);
            await s.minutes(60);
            silent['tab-000001'] = silent['tab-000002'] = s.now(); // the router lost its power together with the database
            await outageOf(s, 30);
            await s.minutes(11);
            assert.deepEqual(await tabletIncidents(s), [], '10 minutes after the end is not more than 10');
            await s.minutes(1);
            assert.deepEqual(await tabletIncidents(s), [['tablets:all-offline:-', 'open']]);
        });
    } finally { s.cleanup(); }
});

test('one failed check does not start the watch of the tablets again, and an incident from before an outage stays open', async () => {
    const s = setup();
    try {
        await quietly(async () => {
            const silent = {};
            reporting(s, silent);
            await s.minutes(60);
            silent['tab-000001'] = s.now();
            await s.minutes(8);
            await outageOf(s, 1); // too short to count as an outage
            await s.minutes(2);
            assert.deepEqual(await tabletIncidents(s), [['tablets:offline:tab-000001', 'open']], 'found after 11 minutes as without the failed check');
            await outageOf(s, 30);
            await s.minutes(11);
            assert.deepEqual(await tabletIncidents(s), [['tablets:offline:tab-000001', 'open']], 'held while the watch starts again');
            await s.minutes(20);
            assert.deepEqual(await tabletIncidents(s), [['tablets:offline:tab-000001', 'open']], 'the same incident goes on');
        });
    } finally { s.cleanup(); }
});

test('the visitor path runs from an outage do not open a second incident after it, and the outage counts them', async () => {
    const runs = [];
    const s = setup({}, { maintenance: () => ({ runs, intervalSeconds: 300, lastRunAt: runs.length ? runs[runs.length - 1].at : null }) });
    try {
        await quietly(async () => {
            await s.minutes(6);
            s.world.dbDown = true;
            await failMinutes(s, 4, () => runs.push(pathRun(s.now() + 30 * 1000, 'down')));
            s.world.dbDown = false;
            await s.minutes(2); // the newest path runs still failed their database step
            const list = await s.store.list({ status: 'all' });
            assert.deepEqual(list.map((i) => i.fingerprint), ['services:down:database'], 'no path:fault:db for the same outage');
            assert.equal(list[0].evidence.pathFailures, 4);
            assert.match(list[0].explanation, /could not save its test row 4 times/);
        });
    } finally { s.cleanup(); }
});

test('a database that is slow at a start, a single failed check and other errors are not outages', async () => {
    const s = setup();
    try {
        await quietly(async () => {
            s.world.dbDown = true;
            await failMinutes(s, 2); // MySQL still starting in the first 5 minutes
            s.world.dbDown = false;
            await s.minutes(5);
            s.world.dbDown = true;
            await failMinutes(s, 1);
            s.world.dbDown = false;
            await s.minutes(1);
            s.world.samplesError = 'connection lost'; // the database answered, with an error
            await assert.rejects(() => s.minutes(1));
            await assert.rejects(() => s.minutes(1));
            s.world.samplesError = null;
            await s.minutes(1);
        });
        assert.deepEqual(await s.store.list({ status: 'all' }), []);
        assert.deepEqual(outageFileOf(s), { current: null, finished: [] });
    } finally { s.cleanup(); }
});

test('the gap that counts as a wake-up follows the health check interval from the settings', async () => {
    // a health round every 20 minutes, the mail login failing in the last two
    const rounds = (now) => [60, 40, 20, 0].map((ago) => ({
        at: iso(now - ago * MINUTE),
        results: [
            { key: 'database', status: 'ok', latencyMs: 12, summary: 'fine' },
            ...(ago <= 20 ? [{ key: 'email', status: 'down', latencyMs: null, summary: 'Invalid login' }] : [])
        ]
    }));
    const titles = async (s) => {
        s.world.healthRuns = rounds(s.now() + MINUTE);
        await s.minutes(1);
        return (await s.store.list({ status: 'all' })).map((incident) => incident.title);
    };
    const everyTen = setup({}, { settings: () => ({ ...settings.DEFAULTS, healthEverySeconds: 600 }) });
    const everyFive = setup();
    try {
        assert.deepEqual(await titles(everyTen), ['Mail login failing (2 checks in a row)'], 'at a 10 minute interval a 20 minute gap is no wake-up');
        assert.deepEqual(await titles(everyFive), [], 'at the usual 5 minutes each of these rounds comes after a wake-up');
    } finally { everyTen.cleanup(); everyFive.cleanup(); }
});

test('the health rounds from before the start of this server tell what is usual for the database', async () => {
    const answered = (at, ms) => ({ at: iso(at), results: [{ key: 'database', status: 'ok', latencyMs: ms, summary: 'fine' }, { key: 'kiosk', status: 'ok', latencyMs: 3, summary: 'fine' }] });
    const s = setup();
    try {
        s.world.healthRuns = [10, 5, 0].map((ago) => answered(s.now() + MINUTE - ago * MINUTE, 760));
        await s.minutes(1);
        assert.deepEqual(await s.store.list({ status: 'all' }), [], 'nothing to compare the slow answers with');
        s.world.healthBefore = Array.from({ length: 12 }, (_, i) => answered(s.now() - (75 - 5 * i) * MINUTE, 12));
        await s.minutes(1);
        assert.deepEqual((await s.store.list({ status: 'all' })).map((incident) => incident.title), ['Database slow: 760 ms, usually 12 ms']);
    } finally { s.cleanup(); }
});

test('an outage counted before a restart is written by the new server, but dropped with the Services down or slow detector off', async () => {
    const before = setup();
    const outage = () => createOutage({ file: before.outageFile });
    try {
        await quietly(async () => {
            await before.minutes(6);
            before.world.dbDown = true;
            await failMinutes(before, 2);
            const after = setup({}, { outage }, before.now() + 2 * MINUTE); // the server restarted, the database answers again
            try {
                await after.minutes(1);
                const [incident] = await after.store.list({ status: 'all' });
                assert.equal(incident.opened_at, iso(START + 7 * MINUTE), 'the outage began before the restart');
                assert.equal(incident.resolved_at, iso(after.now()));
            } finally { after.cleanup(); }

            const off = structuredClone(settings.DEFAULTS);
            off.detectors.services.enabled = false;
            const quiet = setup({}, { outage, settings: () => off }, before.now() + HOUR);
            try {
                await quiet.minutes(6);
                quiet.world.dbDown = true;
                await failMinutes(quiet, 3);
                quiet.world.dbDown = false;
                await quiet.minutes(2);
                assert.deepEqual(await quiet.store.list({ status: 'all' }), []);
                assert.equal(outage().pending(), false, 'dropped, not kept for later');
            } finally { quiet.cleanup(); }
        });
    } finally { before.cleanup(); }
});

// restarts of the admin server by startAll.js, kept by the run log (starterRestarts.js) in the temp file of setup()
const restartsOf = (s) => createRestarts({ file: s.restartsFile });
const RESTART = { code: 1, signal: null, attempts: 1, stop: 'backend/server.js ended (code 1).' };
const OTHER_PID = { pid: process.pid + 1 }; // added by an earlier server

test('a restart by startAll.js from before this server started is written at the first check, as one that did not last', async () => {
    const s = setup();
    try {
        restartsOf(s).add({ ...RESTART, since: START - 10 * MINUTE, until: START - 10 * MINUTE + 3000 }, OTHER_PID);
        await quietly(() => s.minutes(1));
        const list = await s.store.list({ status: 'all' });
        assert.deepEqual(list.map((i) => [i.fingerprint, i.status, i.severity, i.opened_at, i.resolved_at, i.title]),
            [['services:restarted:admin', 'resolved', 'warn', iso(START - 10 * MINUTE), iso(START - 10 * MINUTE + 3000), 'Admin server stopped, and its restart did not last']]);
        assert.equal(restartsOf(s).pending(), false, 'written once, then gone from the file');
        await quietly(() => s.minutes(1));
        assert.equal((await s.store.list({ status: 'all' })).length, 1);
    } finally { s.cleanup(); }
});

test('the restart this server came from is written once the server has run for a minute, as one that worked', async () => {
    const s = setup();
    try {
        restartsOf(s).add({ ...RESTART, since: START - 3000, until: START + 1000 });
        await quietly(() => s.minutes(1));
        assert.deepEqual(await s.store.list({ status: 'all' }), [], 'up for 59 seconds: not yet');
        assert.equal(restartsOf(s).read()[0].held, false);
        await quietly(() => s.minutes(1));
        const [incident] = await s.store.list({ status: 'all' });
        assert.equal(incident.title, 'Admin server stopped and was started again by itself');
        assert.equal(incident.evidence.held, true);
        assert.equal(restartsOf(s).pending(), false);
    } finally { s.cleanup(); }
});

test('a restart waits in the file while the database does not answer, and the next check that reaches it writes it', async () => {
    const s = setup();
    try {
        restartsOf(s).add({ ...RESTART, since: START - HOUR, until: START - HOUR + 3000 }, OTHER_PID);
        s.world.dbDown = true;
        await quietly(() => failMinutes(s, 1));
        assert.equal(restartsOf(s).pending(), true, 'kept for later');
        s.world.dbDown = false;
        await quietly(() => s.minutes(1));
        assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => i.fingerprint), ['services:restarted:admin']);
        assert.equal(restartsOf(s).pending(), false);
    } finally { s.cleanup(); }
});

test('with the anomaly detection or its Services down or slow detector off, a restart is dropped, not kept for later', async () => {
    for (const turnOff of [(conf) => { conf.enabled = false; }, (conf) => { conf.detectors.services.enabled = false; }]) {
        const off = structuredClone(settings.DEFAULTS);
        turnOff(off);
        const s = setup({}, { settings: () => off });
        try {
            restartsOf(s).add({ ...RESTART, since: START - HOUR, until: START - HOUR + 3000 }, OTHER_PID);
            await quietly(() => s.minutes(1));
            assert.deepEqual(await s.store.list({ status: 'all' }), []);
            assert.equal(restartsOf(s).pending(), false);
        } finally { s.cleanup(); }
    }
});

test('a restart that cannot be saved for another reason is dropped with one log line, and the check goes on', async () => {
    const broken = incidents.memoryStore();
    broken.findResolvedSince = async () => { throw new Error('bad row'); };
    const s = setup({}, { store: () => broken });
    try {
        restartsOf(s).add({ ...RESTART, since: START - HOUR, until: START - HOUR + 3000 }, OTHER_PID);
        restartsOf(s).add({ ...RESTART, since: START - HOUR + MINUTE, until: START - HOUR + MINUTE + 3000 }, OTHER_PID);
        const warned = [];
        const { warn, log } = console;
        console.warn = (line) => warned.push(String(line));
        console.log = () => {};
        try { await s.minutes(1); } finally { console.warn = warn; console.log = log; }
        assert.deepEqual(warned.filter((line) => /startAll\.js/.test(line)), ['[aiops] check failed: restart by startAll.js not saved: bad row']);
        assert.equal(restartsOf(s).pending(), false, 'dropped, so it does not stop the next checks');
        assert.equal(s.runner.getStatus().lastError, null);
    } finally { s.cleanup(); }
});

// updates the installer put back, as update-check.js keeps them, in the temp file of setup()
const putBacksOf = (s) => createPutBacks({ file: s.putBacksFile });
const keepPutBacks = (s, ...records) => fs.writeFileSync(s.putBacksFile, JSON.stringify({ records }));
const PUT_BACK = { from: '7', to: '8', check: 'regression', summary: 'The start screen worked before the update and failed after it (HTTP 500)', reason: 'x', tried: true, restored: true };

test('an update the installer put back is written at the next check as an incident that is already over, once', async () => {
    const s = setup();
    try {
        keepPutBacks(s, { ...PUT_BACK, since: START - 10 * MINUTE, until: START - 6 * MINUTE });
        await quietly(() => s.minutes(1));
        const list = await s.store.list({ status: 'all' });
        assert.deepEqual(list.map((i) => [i.fingerprint, i.status, i.opened_at, i.resolved_at, i.title]),
            [['services:put-back:update', 'resolved', iso(START - 10 * MINUTE), iso(START - 6 * MINUTE), 'Update to build 8 failed its check and was put back']]);
        assert.equal(putBacksOf(s).pending(), false, 'written once, then gone from the file');
        await quietly(() => s.minutes(1));
        assert.equal((await s.store.list({ status: 'all' })).length, 1);
    } finally { s.cleanup(); }
});

test('a put back waits in the file while the database does not answer, and is dropped with the detection off', async () => {
    const s = setup();
    try {
        keepPutBacks(s, { ...PUT_BACK, since: START - HOUR, until: START - HOUR + 3000 });
        s.world.dbDown = true;
        await quietly(() => failMinutes(s, 1));
        assert.equal(putBacksOf(s).pending(), true, 'kept for later');
        s.world.dbDown = false;
        await quietly(() => s.minutes(1));
        assert.deepEqual((await s.store.list({ status: 'all' })).map((i) => i.fingerprint), ['services:put-back:update']);
    } finally { s.cleanup(); }
    const off = structuredClone(settings.DEFAULTS);
    off.detectors.services.enabled = false;
    const quiet = setup({}, { settings: () => off });
    try {
        keepPutBacks(quiet, { ...PUT_BACK, since: START - HOUR, until: START - HOUR + 3000 });
        await quietly(() => quiet.minutes(1));
        assert.deepEqual(await quiet.store.list({ status: 'all' }), []);
        assert.equal(putBacksOf(quiet).pending(), false);
    } finally { quiet.cleanup(); }
});

test('a broken put back record is never written and never stops the checks, and the file keeps only what it could not write', async () => {
    const s = setup();
    try {
        keepPutBacks(s, { since: 'x', until: START }, { ...PUT_BACK, since: START - HOUR, until: START - HOUR + 3000 });
        await quietly(() => s.minutes(1));
        assert.equal((await s.store.list({ status: 'all' })).length, 1);
        assert.equal(putBacksOf(s).pending(), false);
        assert.equal(JSON.parse(fs.readFileSync(s.putBacksFile, 'utf8')).records.length, 1, 'the broken one is left, capped by the installer');
        assert.equal(s.runner.getStatus().lastError, null);
    } finally { s.cleanup(); }
});

test('a CPU spike keeps the busiest programmes of that moment on its incident, like the processes route lists them', async () => {
    const reads = [];
    // a quiet day at about 10 % CPU, then the last 6 minutes at 95 %
    const samples = (now) => Array.from({ length: 24 * 60 + 1 }, (_, i) => {
        const back = 24 * 60 - i;
        return { t: now - back * MINUTE, cpu: back <= 5 ? 95 : 10 + (back % 3), memory: 40, gpu: 0, disk: 50 };
    });
    const s = setup({ samples }, {
        programmes: async (by) => {
            reads.push(by);
            return [{ name: 'Ollama', cpu: 60, memoryMb: 900, keep: 'Local AI model' }, { name: 'Busy app', cpu: 30, memoryMb: 200 }];
        },
        localAiOn: () => false
    });
    try {
        await s.minutes(16); // the hardware detectors wait 15 minutes after a start
        await new Promise((resolve) => setImmediate(resolve)); // the programmes are saved without holding up the check
        const spike = (await s.store.list()).find((i) => i.detector === 'spike' && i.subject === 'cpu');
        assert.ok(spike, 'the CPU spike opened an incident');
        assert.deepEqual(reads, ['cpu'], 'read once, by CPU, for the one new incident');
        const kept = (await s.store.events(spike.id)).filter((e) => e.type === 'programmes');
        assert.equal(kept.length, 1);
        assert.deepEqual(kept[0].detail, {
            by: 'cpu',
            programmes: [{ name: 'Ollama', cpu: 60, memoryMb: 900 }, { name: 'Busy app', cpu: 30, memoryMb: 200 }]
        }, 'with the Local AI models switch off, Ollama is not marked as one to keep');
    } finally { s.cleanup(); }
});
// <Jun Kai end>
