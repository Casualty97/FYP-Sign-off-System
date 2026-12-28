// Owner: Role 3, Jun Kai.
// Unit tests for the reads behind the checks of a slow database incident (backend/features/maintenance/guideRecords.js).
// Each test fills a small kiosk with rows, health rounds and server readings and looks at what the checks say about them.
// The query texts run on Node's own SQLite in memory, on tables with the columns of database/schema.snapshot.sql, so a
// wrong text or a wrong column fails here. Nothing reaches MySQL. Run: npm run test:unit
// <Jun Kai start>
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { format } = require('mysql2');
const { createRecords, refusalOf, MOST, RECOVERY_MS } = require('../../backend/features/maintenance/guideRecords');
const { createConnections } = require('../../backend/features/maintenance/guideConnections');
const { archiveThen, readingOf, waitsSince } = require('../../backend/features/maintenance/guideRules');
const serverDiagnosis = require('../../backend/features/maintenance/serverDiagnosis');
const incidentEvidence = require('../../backend/features/maintenance/incidentEvidence');
const { readWindow } = require('../../backend/features/aiops/serverReadings');

// Node 22.12 has its SQLite behind a flag only, so there these tests show as skipped
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') || {};
const test = DatabaseSync ? nodeTest : nodeTest.skip;

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-17T06:00:00.000Z'); // 2:00 pm in Singapore, so at(14) is 2:14 pm
const at = (min, sec = 0) => T0 + min * MIN + sec * 1000;
const iso = (ms) => new Date(ms).toISOString();
const NOW = at(22);
const OPENED = at(15, 4);
const incident = (more) => ({
    id: 7, fingerprint: 'services:slow:database', detector: 'services', kind: 'slow', subject: 'database', status: 'open', verdict: null,
    opened_at: iso(OPENED), last_seen_at: iso(at(21)), resolved_at: null, evidence: { metric: 'database_latency', since: iso(at(14)) }, ...more
});
const EVENTS = [{ id: 1, type: 'opened', at: iso(OPENED), detail: null }];

// one health round as healthRecorder.runs() keeps it, mail check with its address included. ms null: the database check failed
const round = (time, ms, more) => ({
    at: iso(time), ...more, results: [
        { key: 'database', status: ms === null ? 'down' : 'ok', latencyMs: ms, summary: 'MySQL', detail: {} }, { key: 'kiosk', status: 'ok', latencyMs: 4 },
        { key: 'email', status: 'ok', latencyMs: 90, detail: { sender: 'desk@example.org' } }
    ]
});
const follow = (time, ms) => ({ ...round(time, ms, { followUp: true }), results: round(time, ms).results.slice(0, 1) });
// normal rounds from 1:04 pm to 2:09 pm, slow ones from 2:14 pm on
const NORMAL = Array.from({ length: 14 }, (_, i) => round(at(-56 + 5 * i), 11));
const SLOW = [round(at(14), 1240), follow(at(15), 1310), follow(at(16), 1190), round(at(19), 1200), follow(at(20), 1210), follow(at(21), 1100)];

const STARTED = at(-300);
// the readings of one server, one each 30 seconds. started: the start of its process
const series = (pid, from = at(-60, 10), to = NOW, started = STARTED, more = {}) => Array.from({ length: Math.floor((to - from) / 30000) + 1 }, (_, i) => {
    const time = from + i * 30000;
    return {
        at: iso(time), pid, started: iso(started), mono: time - started, spanMs: Math.min(30000, time - started), cpuMs: 300, cpu: 1, rssMb: 200, heapMb: 60,
        heapLimitMb: 4144, loopP99Ms: 9, loopMaxMs: 22, pcMemMb: 16000, cores: 8, queued: {}, limits: { main: 10 }, watched: ['main'], ...more
    };
});
const ADMIN = 4120;
const minutes = (from, to, more) => Array.from({ length: to - from + 1 }, (_, i) => ({ sampled_at: at(from + i, 30), cpu_percent: '21.5', memory_percent: '48.0', ...more }));

const SCHEMA = fs.readFileSync(path.join(__dirname, '../../database/schema.snapshot.sql'), 'utf8');
const columnsOf = (table) => [...SCHEMA.split(`CREATE TABLE \`${table}\` (`)[1].split(') ENGINE')[0].matchAll(/^ {2}`(\w+)`/gm)].map((m) => m[1]);
// a time as MySQL keeps it in a DATETIME column: rounded to the second
const stored = (ms) => iso(Math.round(ms / 1000) * 1000).replace('T', ' ').slice(0, 23);
const folders = [];
nodeTest.after(() => folders.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const denied = () => Object.assign(new Error("Access denied for user 'mei.tan'@'localhost'"), { code: 'ER_ACCESS_DENIED_ERROR' });
const turn = () => new Promise((resolve) => setImmediate(resolve));

// A kiosk with an open slow database incident at 2:22 pm and nothing beside it. more replaces parts of it. how: how a
// reader behaves, by table or as 'servers', 'copies' and 'lines': it works, 'fail' gives an error, 'hang' never answers, a
// number is after how many ms it answers, and a list is used up one by one. asked: the readers that were used. read: the
// rows of each table that were read
function kiosk(more = {}) {
    const k = {
        now: NOW, rounds: [...NORMAL, ...SLOW], table: [], archives: [], audit: [], samples: minutes(-60, 21), admin: series(ADMIN), wall: series(4300),
        every: 60, busy: () => false, live: null, how: {}, asked: [], read: {}, work: [], thrown: 0, limits: { tableWaitMs: 20000, fileWaitMs: 20000 }, pid: ADMIN, upMs: 400 * MIN, ...more
    };
    const reader = (name, value) => {
        k.asked.push(name);
        const how = Array.isArray(k.how[name]) ? k.how[name].shift() : k.how[name];
        if (how === 'fail') return Promise.reject(denied());
        if (how) return new Promise((resolve) => { if (how !== 'hang') setTimeout(resolve, how); }).then(value);
        const answer = turn().then(value);
        k.work.push(answer);
        return answer;
    };
    const db = new DatabaseSync(':memory:');
    const fill = (table, rows) => {
        const columns = columnsOf(table);
        db.exec(`CREATE TABLE ${table} (${columns.join(', ')})`);
        const insert = db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`);
        db.exec('BEGIN');
        for (const key of new Set(rows.flatMap(Object.keys))) assert.ok(columns.includes(key), `${table} has no ${key}`);
        rows.forEach((row, i) => insert.run(...columns.map((c) => (c === 'id' ? row.id || i + 1 : row[c] === undefined || row[c] === null ? null : /_at$/.test(c) ? stored(row[c]) : row[c]))));
        db.exec('COMMIT');
    };
    fill('health_check_results', k.table.flatMap((run) => run.results.map((r) => ({ checked_at: Date.parse(run.at), check_key: r.key, status: r.status, latency_ms: r.latencyMs }))));
    fill('visitor_archives', k.archives);
    fill('audit_logs', k.audit);
    fill('hardware_samples', k.samples);
    // the driver gives a DATETIME as a Date and a DECIMAL as text
    const driven = (row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, v !== null && /_at$/.test(c) ? new Date(`${v.replace(' ', 'T')}Z`) : v]));
    // one connection that is always open and free. As the driver does, it gives a question up after its timeout
    const connection = {
        on() {}, release() {}, destroy() { k.thrown += 1; }, stream: { destroy() {} },
        query({ sql, values, timeout }, cb) {
            const table = /FROM (\w+)/.exec(sql)[1];
            const rowsOf = () => {
                const rows = db.prepare(format(sql, values, false, 'Z')).all();
                k.read[table] = [...(k.read[table] || []), ...rows];
                return rows.map(driven);
            };
            const timer = setTimeout(cb, timeout, new Error('Query inactivity timeout'));
            const end = (...out) => { clearTimeout(timer); cb(...out); };
            reader(table, () => k.answer || rowsOf()).then((rows) => end(null, rows), end);
        }
    };
    const pool = { on() {}, getConnection: (done) => done(null, connection) };
    const steady = () => (k.steady ? k.steady() : k.now);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-records-'));
    folders.push(dir);
    for (const [server, lines] of [['admin', k.admin], ['kiosk', k.wall]]) {
        for (const [day, own] of Object.entries(Object.groupBy(lines, (line) => line.at.slice(0, 10)))) {
            fs.writeFileSync(path.join(dir, `${server}-${day}.jsonl`), own.map((line) => `${JSON.stringify(line)}\n`).join(''));
        }
    }
    const { recordsFor } = createRecords({
        ...k.limits, now: () => k.now, steady, pid: k.pid, upMs: () => k.upMs, query: createConnections({ pool: () => pool, steady }).query,
        recorder: () => ({ runs: () => k.rounds, maxAgeMs: (key) => (key === 'database' ? 11 * MIN : 0) }),
        archive: () => ({ ACTIVE_STATUSES: ['running', 'deleting', 'cleaning'], isBusy: () => k.busy(), progressFor: (id) => (id === k.live ? { runId: id } : null) }),
        hardware: () => ({ readAlerts: () => ({ cpu: { warn: 85, critical: 95 }, memory: { warn: 80, critical: 95 } }), read: () => ({ intervalSeconds: k.every, retentionDays: 30 }) }),
        readings: (from, to) => { k.span = [from, to]; return reader('lines', () => readWindow(from, to, dir)); },
        ...(k.waiting === 'own' ? {} : { waiting: (...given) => (k.waiting ? k.waiting(k, ...given) : null) }),
        diagnose: (one, now, none, events) => reader('servers', () => serverDiagnosis.forIncident(one, now, dir, events)),
        saved: (one) => reader('copies', () => (k.copies === undefined ? incidentEvidence.forIncident(one, path.join(dir, 'copies')) : k.copies))
    });
    k.ask = (keys, one = incident(), events = EVENTS, endsAt = undefined) => recordsFor(one, events, keys, endsAt);
    // the outcome of one check, as [outcome, reason] unless the test reads more of it
    k.one = async (key, one, events) => (await k.ask([key], one, events)).checks[0];
    k.say = async (key, one, events) => { const { outcome, reason } = await k.one(key, one, events); return [outcome, reason]; };
    return k;
}
const quiet = (t) => t.mock.method(console, 'debug', () => {});
// lets the real time limit pass, once every reader that works has answered
async function limited(t, k, answer) {
    await Promise.allSettled(k.work);
    for (let i = 0; i < 5; i++) await turn();
    t.mock.timers.tick(3000);
    return answer;
}

test('nothing ran beside a slow database: all four checks were read for the whole time, and each says up to when', async () => {
    const k = kiosk();
    const got = await k.ask();
    assert.deepEqual([got.refused, got.opening], [null, OPENED]);
    assert.deepEqual(got.asked, { firstSlow: at(14), lastNormal: at(9), exact: true, over: null, from: at(9), exportsFrom: at(-21), to: NOW, archiveTo: NOW, reason: null });
    assert.deepEqual(got.checks.map((c) => [c.key, c.outcome, c.reason, c.from, c.to, c.readAt, c.cut]), [
        ['archive', 'clear', null, at(9), NOW, NOW, undefined], ['exports', 'clear', null, at(-21), NOW, NOW, undefined],
        ['servers', 'clear', null, OPENED - 10 * MIN, OPENED + 2 * MIN, NOW, undefined], ['pc', 'clear', null, at(9), NOW, NOW, undefined]
    ]);
    assert.deepEqual([got.checks[3].samples, got.checks[3].highest, got.checks[3].lines], [13, { cpu: 21.5, memory: 48 }, { cpu: 85, memory: 80 }]);
    // memory shows the last normal check, so the table of the rounds is left alone
    assert.deepEqual(k.asked.sort(), ['audit_logs', 'copies', 'hardware_samples', 'lines', 'servers', 'visitor_archives']);
    assert.deepEqual((await k.ask(['pc', 'archive'])).checks.map((c) => c.key), ['archive', 'pc']);
    assert.deepEqual((await k.ask([])).checks, []);
});

test('an incident that gets no guide is refused with the reason, and nothing is read for it', async () => {
    const k = kiosk();
    const asked = async (one, events = EVENTS) => { const got = await k.ask(undefined, one, events); assert.deepEqual(Object.keys(got), ['refused']); assert.equal(refusalOf(one, events), got.refused); return got.refused; };
    assert.equal(await asked(incident({ fingerprint: 'test:services:slow:database' })), 'test');
    assert.equal(await asked(incident({ detector: 'test' })), 'test');
    assert.equal(await asked(incident({ verdict: 'false-alarm' })), 'false-alarm');
    for (const more of [{ kind: 'down' }, { subject: 'kiosk' }, { detector: 'spike' }]) assert.equal(await asked(incident(more)), 'other-kind');
    assert.equal(await asked(null), 'other-kind');
    assert.equal(await asked(incident(), null), 'unreadable');
    // the event of a reopening was not saved: the row is open, but its events end with a closing
    assert.equal(await asked(incident(), [...EVENTS, { id: 2, type: 'resolved', at: iso(at(18)), detail: null }]), 'no-opening');
    assert.deepEqual(k.asked, []);
    assert.equal(refusalOf(incident(), EVENTS), null);
});

test('an archive run near the slow answers is a lead with what can be told about the order', async () => {
    const run = (start, finish, status = 'done') => ({ archives: [{ started_at: start, finished_at: finish, status }] });
    const seen = async (more, one) => { const { outcome, reason, runs, count } = await kiosk(more).one('archive', one); return [outcome, reason, runs.map((r) => [r.start, r.end, r.ended, r.order]), count]; };
    assert.deepEqual(await seen(run(at(5), at(18))), ['lead', null, [[at(5), at(18), 'known', 'before']], 1]);
    assert.deepEqual(await seen(run(at(11), at(18))), ['lead', null, [[at(11), at(18), 'known', 'unclear']], 1], 'between the last normal and the first slow check');
    assert.deepEqual(await seen(run(at(14, 40), at(18))), ['lead', null, [[at(14, 40), at(18), 'known', 'after']], 1], 'its recorded start is after the first slow check');
    assert.deepEqual(await seen(run(at(2), at(9) - 1000)), ['clear', null, [], 0], 'ended one second before the last normal check');
    // one that runs now, long after a closed incident, is no archive in preparation either
    const now = { ...run(at(23), null, 'running'), busy: () => true, live: 1 };
    assert.deepEqual(await seen(now, incident({ status: 'resolved', resolved_at: iso(at(21, 30)) })), ['clear', null, [], 0]);
    // two runs that touch the time, and one from the day before that does not
    const three = { archives: [{ started_at: at(-1500), finished_at: at(-1490), status: 'done' }, { started_at: at(6), finished_at: at(10), status: 'saved' }, { started_at: at(13), finished_at: at(17), status: 'done' }] };
    assert.deepEqual((await seen(three)).slice(2), [[[at(6), at(10), 'known', 'ended'], [at(13), at(17), 'known', 'unclear']], 2]);
});

test('each table is asked only for the time that counts, the ends of it included', async () => {
    // last seen at 2:16:05 pm, closed at 2:17 pm, normal before that at 2:09 pm and after it at 2:24 pm. No check was normal
    // before the closing, so the samples of the PC count up to it
    const shut = incident({ status: 'resolved', last_seen_at: iso(at(16, 5)), resolved_at: iso(at(17)) });
    const [first, last] = [OPENED - DAY, at(17) + DAY];
    const pair = (time) => [time, time + 1000];
    const k = kiosk({
        now: at(60), rounds: [], table: [first - 1000, first, at(9), at(14), at(15), at(16), at(24), ...pair(last)].map((time) => round(time, time > at(9) && time < at(17) ? 1200 : 11)),
        archives: [...pair(at(9) - 1000).map((end) => [at(2), end]), ...pair(at(24, 15)).map((start) => [start, at(30)])].map(([started_at, finished_at]) => ({ started_at, finished_at, status: 'done' })),
        audit: [...pair(at(-21) - 1000), ...pair(at(24))].map((created_at) => ({ created_at, action: 'DOWNLOAD_EXCEL' })),
        samples: [...pair(at(9) - 1000), ...pair(at(17))].map((sampled_at) => ({ sampled_at, cpu_percent: '9.0', memory_percent: '48.0' }))
    });
    assert.deepEqual((await k.ask(undefined, shut)).checks.map((c) => c.count), [2, 1, undefined, undefined]);
    const times = (table, column) => k.read[table].map((row) => row[column]);
    assert.deepEqual(times('visitor_archives', 'started_at'), [at(24, 15), at(2)].map(stored));
    assert.deepEqual(times('audit_logs', 'created_at'), [at(-21), at(24)].map(stored));
    assert.deepEqual(times('hardware_samples', 'sampled_at'), [at(9), at(17)].map(stored));
    assert.deepEqual([...new Set(times('health_check_results', 'checked_at'))].sort(), [first, at(9), at(14), at(15), at(16), at(24), last].map(stored));
    assert.deepEqual([...new Set(times('health_check_results', 'check_key'))].sort(), ['database', 'kiosk']);
});

test('the end of an archive is only known when the readings show no start of the admin server while it ran', async (t) => {
    quiet(t);
    const ended = async (more) => { const { runs: [r] } = await kiosk({ archives: [{ started_at: at(5), finished_at: at(18), status: 'done' }], ...more }).one('archive'); return [r.end, r.ended]; };
    const restart = [...series(9, at(-60, 10), at(12, 40)), ...series(ADMIN, at(13, 40), NOW, at(13, 10))];
    assert.deepEqual(await ended({}), [at(18), 'known']);
    // the recovery after a restart writes its own time as the end, also with the status done
    assert.deepEqual(await ended({ admin: restart }), [null, 'not-known']);
    // here it wrote 2:18 pm, rounded down to just before the first reading of the new process begins
    const [before, after] = [series(9, at(-60, 10), at(10, 10)), (started) => series(ADMIN, started + 30200, NOW, started)];
    assert.deepEqual(await ended({ admin: [...before, ...after(at(18))] }), [null, 'not-known']);
    assert.deepEqual(await ended({ admin: [...before, ...after(at(18, 1))] }), [at(18), 'record'], 'it started after that end, but nothing shows the time in between');
    // this process started half a minute ago, and it has no reading yet
    const fresh = (upMs) => ended({ admin: before, archives: [{ started_at: at(5), finished_at: at(21, 40), status: 'done' }], upMs });
    assert.deepEqual([await fresh(20000), await fresh(19999)], [[null, 'not-known'], [at(21, 40), 'record']]);
    assert.deepEqual(await ended({ admin: [] }), [at(18), 'record'], 'no readings are left');
    // inside one process a reading that was not saved hides no start, but a clock that was moved puts the end in doubt
    assert.deepEqual(await ended({ admin: series(ADMIN).filter((l) => l.at !== iso(at(10, 10))) }), [at(18), 'known']);
    const moved = series(ADMIN).map((l) => (l.at > iso(at(10)) ? { ...l, mono: l.mono - 20000 } : l));
    assert.deepEqual(await ended({ admin: moved }), [at(18), 'record']);
    // the server started again shortly before the archive, not while it ran
    assert.deepEqual(await ended({ admin: [...series(9, at(-60, 10), at(3, 40)), ...series(ADMIN, at(4, 40), NOW, at(4, 10))] }), [at(18), 'known']);
    assert.deepEqual(await ended({ admin: [...series(9, at(-60, 10), at(4, 40)), ...series(ADMIN, at(5, 30), NOW, at(5))] }), [at(18), 'record'], 'in the second in which it began');
    // the first process they show may have started while it ran, but that time does not fit its timer
    const first = series(ADMIN, at(13, 40), NOW, at(13, 10));
    assert.deepEqual([await ended({ admin: first }), await ended({ admin: first.map((l) => ({ ...l, mono: l.mono + 60000 })) })], [[null, 'not-known'], [at(18), 'record']]);
    // the readings are read from 3 hours before the last normal check
    const began = (start) => ended({ admin: series(ADMIN, at(-290)), archives: [{ started_at: start, finished_at: at(18), status: 'done' }] });
    assert.deepEqual([await began(at(9 - 170)), await began(at(9 - 190))], [[at(18), 'known'], [at(18), 'record']]);
    assert.deepEqual(await ended({ how: { lines: 'fail' } }), [at(18), 'record'], 'the readings could not be read, but the row was');
    // it ended after the newest reading. That reading is this process's own, so the server did not start again since
    const late = { archives: [{ started_at: at(5), finished_at: at(21, 50), status: 'done' }] };
    assert.deepEqual(await ended(late), [at(21, 50), 'known']);
    assert.deepEqual(await ended({ ...late, pid: 77 }), [at(21, 50), 'record'], 'the newest reading is from another process');
    assert.deepEqual(await ended({ ...late, upMs: 5000 }), [at(21, 50), 'record'], 'another process with the same number');
    assert.deepEqual(await ended({ archives: [{ started_at: at(21, 15), finished_at: at(21, 50), status: 'done' }] }), [at(21, 50), 'known'], 'only one reading since it began');
});

test('an archive that is running, that is being prepared, or that ends while it is read', async () => {
    const running = { archives: [{ id: 31, started_at: at(12), finished_at: null, status: 'running' }] };
    const seen = async (more) => { const { outcome, reason, runs } = await kiosk(more).one('archive'); return [outcome, reason, runs.map((r) => [r.start, r.ended, r.order])]; };
    assert.deepEqual(await seen({ ...running, busy: () => true, live: 31 }), ['lead', null, [[at(12), 'running', 'unclear']]]);
    // the row says running, but this server is not working on it. The end can still come while another archive is worked on, and
    // for 20 minutes after a start of the server, because its recovery writes one. After that nothing writes it any more
    const [early, never] = [['lead', null, [[at(12), 'not-saved', 'unclear']]], ['lead', null, [[at(12), 'not-recorded', 'unclear']]]];
    assert.deepEqual([await seen({ ...running, busy: () => true }), await seen({ ...running, upMs: 20 * MIN - 1 }), await seen({ ...running, upMs: 20 * MIN }), await seen(running)], [early, early, never, never]);
    // a row of last week that never got its end is no lead. Beside an archive that is running, that one is the lead
    assert.deepEqual(await seen({ archives: [{ started_at: at(12) - 7 * DAY, finished_at: null, status: 'deleting' }] }), ['unknown', 'not-recorded', [[at(12) - 7 * DAY, 'not-recorded', null]]]);
    assert.deepEqual((await seen({ archives: [{ started_at: at(2), finished_at: null, status: 'running' }, { ...running.archives[0] }], busy: () => true, live: 31 })).slice(0, 2), ['lead', null]);
    assert.deepEqual(await seen({ busy: () => true }), ['unknown', 'too-early', []], 'it has no row yet');
    // busy only at the start, or only at the end of the read
    for (const times of [[true, false], [false, true]]) assert.deepEqual(await seen({ busy: () => times.shift() }), ['unknown', 'too-early', []]);
    // its row was written while it was read
    const young = { archives: [{ id: 31, started_at: NOW + 2000, finished_at: null, status: 'running' }], busy: () => true, live: 31 };
    assert.deepEqual(await seen(young), ['lead', null, [[NOW + 2000, 'running', 'after']]]);
    // an end is held against the time at which the rows had been read, not against the time of the press
    const over = async (ms) => {
        const k = kiosk({ archives: [{ started_at: at(12), finished_at: NOW, status: 'done' }], now: NOW - 40000, busy: () => { k.now += ms; return false; } });
        const { runs: [r] } = await k.one('archive');
        return [r.end, r.ended];
    };
    assert.deepEqual([await over(12500), await over(12499)], [[NOW, 'known'], [null, 'not-known']], 'up to 15 seconds late, because MySQL rounds it');
    // the clock was set back while it ran: its end lies before its start, so nothing says when it ended
    assert.deepEqual(await seen({ archives: [{ started_at: at(10), finished_at: at(3), status: 'done' }] }), ['lead', null, [[at(10), 'not-known', 'unclear']]]);
    const back = (start) => seen({ archives: [{ started_at: start, finished_at: at(-3000), status: 'done' }] });
    assert.deepEqual([(await back(at(9) - DAY)).slice(0, 2), (await back(at(9) - DAY - 1000)).slice(0, 2), (await back(at(14) - DAY)).slice(0, 2)], [['unknown', 'not-recorded'], ['clear', null], ['lead', null]], 'it counts for a day');
});

test('the wait after a start of the server covers the second try of the recovery', () => {
    const text = fs.readFileSync(path.join(__dirname, '../../backend/features/archive/visitorScheduler.js'), 'utf8');
    const minutesOf = (name) => Number(new RegExp(`const ${name} = (\\d+) \\* 60 \\* 1000;`).exec(text)[1]);
    assert.ok(RECOVERY_MS > (minutesOf('FIRST_TICK_MS') + minutesOf('TICK_MS')) * MIN, `${minutesOf('FIRST_TICK_MS')} and ${minutesOf('TICK_MS')} minutes`);
});

test('an export, a download or a clean up is a lead with what its audit row stands for', async () => {
    const seen = async (...rows) => {
        const c = await kiosk({ audit: rows.map(([created_at, action]) => ({ created_at, action, admin_username: 'mei.tan', target_type: 'mei@example.org', ip_address: '10.0.0.8' })) }).one('exports');
        return [c.outcome, c.reason, c.jobs.map((j) => [j.at, j.kind, j.order])];
    };
    assert.deepEqual(await seen([at(12), 'DATA_EXPORT_FEEDBACK']), ['lead', null, [[at(12), 'export-started', 'unclear']]]);
    assert.deepEqual(await seen([at(12), 'DATA_EXPORT_UNLOCK_FAILED'], [at(13), 'LOGIN_SUCCESS']), ['clear', null, []]);
    assert.deepEqual(await seen([at(12), 'DOWNLOAD_EXCEL']), ['lead', null, [[at(12), 'download-asked', 'unclear']]], 'a refused download leaves the same row');
    assert.deepEqual(await seen([at(15), 'DELETE_ARCHIVE_BY_DATE']), ['lead', null, [[at(15), 'delete-done', null]]], 'its start is not recorded');
    const stopped = await kiosk({ audit: [{ created_at: at(15), action: 'DELETE_ARCHIVE_BY_DATE', target_type: 'archived_feedback:not known if deleted' }] }).one('exports');
    assert.deepEqual(stopped.jobs.map((j) => [j.at, j.kind, j.order]), [[at(15), 'delete-started', 'after']], 'the server stopped in the middle: this is its start');
    // from 30 minutes before the last normal check up to now
    assert.deepEqual((await seen([at(-21, -1), 'RETENTION_CLEANUP_RUN'], [at(-21), 'RETENTION_CLEANUP_RUN'], [NOW, 'DOWNLOAD_PHOTOS'], [at(22, 1), 'DOWNLOAD_PHOTOS']))[2],
        [[at(-21), 'cleanup-started', 'before'], [NOW, 'download-asked', 'after']]);
    const old = (now) => kiosk({ now }).say('exports', incident({ status: 'resolved', resolved_at: iso(at(31)) }));
    assert.deepEqual([await old(at(-21) + 365 * DAY), await old(at(-21) + 365 * DAY + 1)], [['clear', null], ['unknown', 'too-old']]);
});

test('an export, a clean up or a delete that still waits on this PC counts like one in the table, and a lost entry is never taken for none', async (t) => {
    quiet(t);
    // as between() of core/pendingAudit.js gives it, with times in whole seconds as in the table
    const kept = (entries = [], more = {}) => ({ readable: true, entries, damaged: 0, unread: 0, more: false, ...more });
    const EXPORT = { action: 'DOWNLOAD_EXCEL', username: 'mei.tan', at: at(12) };
    const jobs = async (waiting, more = {}) => { const c = await kiosk({ waiting: () => waiting, ...more }).one('exports'); return [c.outcome, c.reason, c.jobs.map((job) => job.at)]; };
    assert.deepEqual([await jobs(null), await jobs(kept()), await jobs(kept([EXPORT]))], [['clear', null, []], ['clear', null, []], ['lead', null, [at(12)]]]);
    // an entry that arrives in the table in between is in both places and counts once
    const table = (action, time) => ({ audit: [{ created_at: time, action }] });
    assert.deepEqual([await jobs(kept([EXPORT]), table('DOWNLOAD_EXCEL', at(12))), await jobs(kept([EXPORT]), table('DOWNLOAD_PHOTOS', at(12))), await jobs(kept([EXPORT]), table('DOWNLOAD_EXCEL', at(13)))],
        [['lead', null, [at(12)]], ['lead', null, [at(12), at(12)]], ['lead', null, [at(12), at(13)]]]);
    const noRound = (waiting) => jobs(waiting, { rounds: [], table: [] });
    for (const lost of [{ readable: false }, { damaged: 1 }, { unread: 1 }, { more: true }, { damaged: 1, unread: 1 }]) {
        // trying again can help for all but a damaged one
        const reason = lost.damaged && !lost.unread ? 'damaged' : 'unreadable';
        const name = JSON.stringify(lost);
        assert.deepEqual([await jobs(kept([], lost)), await jobs(kept([EXPORT], lost))], [['unknown', reason, []], ['lead', null, [at(12)]]], name);
        assert.deepEqual(await noRound(kept([], lost)), await noRound(null), 'there was no time to ask about');
    }
    // the entries are asked for this time and by the actions that count here
    const asks = [], actions = ['DOWNLOAD_EXCEL', 'DATA_EXPORT_FEEDBACK', 'RETENTION_CLEANUP_RUN', 'DATA_EXPORT_UNLOCK', 'LOGIN_SUCCESS'];
    t.mock.method(require('../../backend/core/pendingAudit'), 'between', (from, to, { max, wanted }) => { asks.push([from, to, max, actions.filter(wanted)]); return kept([EXPORT]); });
    const real = await kiosk({ waiting: 'own' }).ask(['exports']);
    assert.deepEqual([asks, real.checks[0].outcome], [[[real.asked.exportsFrom, real.asked.archiveTo, MOST, actions.slice(0, 3)]], 'lead']);
    // it asks before it reads the table, so an entry that arrives in between is seen in one of the two places
    const k = kiosk({ waiting: ({ asked }) => { asked.push('waiting'); return null; } });
    await k.ask(['exports']);
    assert.deepEqual(k.asked.filter((name) => ['waiting', 'audit_logs'].includes(name)), ['waiting', 'audit_logs']);
});

test('every audit row goes through core/audit.js, where it can wait', () => {
    const straight = [];
    for (const dir of ['core', 'features'].map((name) => path.join(__dirname, '../../backend', name))) {
        for (const name of fs.readdirSync(dir, { recursive: true }).filter((file) => file.endsWith('.js'))) {
            const text = fs.readFileSync(path.join(dir, name), 'utf8');
            if (/INSERT INTO audit_logs/.test(text)) straight.push(path.basename(name));
        }
    }
    assert.deepEqual(straight.sort(), ['audit.js', 'pendingAudit.js'], 'guideRecords.js and docs/features/audit.md say which rows can be lost');
});

test('an archive or a delete that wrote its row after the alarm counts up to the first normal check, and nothing from days later', async () => {
    // closed by hand at 2:17 pm while the database was slow, and normal again at 2:24 pm
    const shut = incident({ status: 'resolved', last_seen_at: iso(at(16, 5)), resolved_at: iso(at(17)) });
    const rounds = [...NORMAL, ...SLOW.slice(0, 3), round(at(19), 1200), round(at(24), 12), round(at(29), 12)];
    const [day, later] = [(n) => at(n * 24 * 60), { now: at(31) }];
    const archives = (start) => ({ archives: [{ started_at: start, finished_at: start + MIN, status: 'done' }] });
    for (const from of [{ rounds }, { rounds: [], table: rounds }, { rounds: rounds.slice(-1), table: rounds }]) {
        const said = async (key, more) => (await kiosk({ ...later, ...from, ...more }).one(key, shut)).outcome;
        assert.deepEqual([await said('archive', archives(at(24, 15))), await said('archive', archives(at(24, 16)))], ['lead', 'clear']);
        assert.deepEqual([await said('exports', { audit: [{ created_at: at(24), action: 'DELETE_ARCHIVE_BY_DATE' }] }), await said('exports', { audit: [{ created_at: at(24, 1), action: 'DELETE_ARCHIVE_BY_DATE' }] })], ['lead', 'clear']);
        assert.equal(await said('exports', { audit: [{ created_at: at(20), action: 'DOWNLOAD_EXCEL' }] }), 'clear', 'an export that was asked for after the alarm');
    }
    // the PC was off for two days then. An archive of the third day is not held against that incident, also when only the
    // rounds since the last start of the server are in memory
    const third = [round(day(2), 12), round(day(2) + 5 * MIN, 12), round(day(2) + 200 * MIN, 12)];
    const table = [...NORMAL, ...SLOW.slice(0, 3), ...third];
    for (const memory of [table, [], third.slice(-1)]) {
        const k = kiosk({ rounds: memory, table, now: day(2) + 210 * MIN, ...archives(day(2) + 100 * MIN) });
        const got = await k.ask(['archive'], shut);
        assert.deepEqual([got.asked.lastNormal, got.asked.archiveTo, got.checks[0].outcome], [at(9), at(17), 'clear'], `${memory.length} rounds in memory`);
    }
});

test('an archive that began after the first normal check gives the same while the incident is open and once it has closed', async () => {
    // slow from 2:14 to 2:16 pm, normal from 2:19 pm on, and closed by itself at 2:47 pm
    const rounds = [...NORMAL, ...SLOW.slice(0, 3), ...Array.from({ length: 9 }, (_, i) => round(at(19 + 5 * i), 12))];
    const seen = { last_seen_at: iso(at(16, 5)) };
    const shut = { ...seen, status: 'resolved', resolved_at: iso(at(47)) };
    const look = async (row, now, more, own = rounds) => {
        const k = kiosk({ archives: row ? [{ status: 'done', ...row }] : [], rounds: own.filter((r) => Date.parse(r.at) <= now), now, admin: series(ADMIN, at(-200, 10), now) });
        const { asked, checks: [archive], serverOnly: { runs, unread } } = await k.ask(['archive'], incident(more));
        const reading = { ms: 12, failed: false, line: 500, at: at(46), steady: 9e6, pid: ADMIN, started: STARTED, rounds: 'ok' };
        const said = archiveThen({ asked, archive, runs, unread, readings: [reading], everySeconds: 300, maxAgeMs: 11 * MIN, clockJumpMs: 5000 });
        return { ...archive, readAt: null, to: null, said, until: archive.to };
    };
    const both = async (row, own) => { const [open, closed] = [await look(row, at(46), seen, own), await look(row, at(61), shut, own)]; assert.deepEqual({ ...closed, until: null }, { ...open, until: null }); return closed; };
    const late = await both({ started_at: at(25), finished_at: at(35) });
    assert.deepEqual([late.outcome, late.reason, late.runs, late.until, late.said], ['lead', null, [{ start: at(25), end: at(35), ended: 'known', order: 'after-end' }], at(47), null]);
    // one slow answer at 2:29 pm that raised no alarm: the slow answers are over after that one, open or closed
    const blip = rounds.map((r) => (r.at === iso(at(29)) ? round(at(29), 700) : r));
    assert.deepEqual([(await both({ started_at: at(33), finished_at: at(35) }, blip)).runs[0].order, (await both({ started_at: at(35), finished_at: at(36) }, blip)).runs[0].order], ['after', 'after-end']);
    assert.equal((await both(null)).outcome, 'clear');
    // up to the closing, and a row from after it belongs to nothing here
    const last = async (start) => { const got = await look({ started_at: start, finished_at: start + MIN }, at(61), shut); return [got.outcome, got.count]; };
    assert.deepEqual([await last(at(44)), await last(at(47, 15)), await last(at(47, 16))], [['lead', 1], ['clear', 1], ['clear', 0]], 'one that began half an hour after the first slow check is listed only');
    // a delete is written when it is done, so the same holds for it. An export and the PC samples count up to the first check
    // that was normal again: here an export and a busy PC 2 minutes after the alarm was last seen, and an export after that
    const others = async (now, more) => {
        const samples = minutes(-60, 60).map((s) => (s.sampled_at === at(18, 30) ? { ...s, cpu_percent: '95.0' } : s));
        const k = kiosk({ rounds: rounds.filter((r) => Date.parse(r.at) <= now), now, samples, audit: [[at(18), 'DOWNLOAD_EXCEL'], [at(25), 'DELETE_ARCHIVE_BY_DATE'], [at(26), 'DOWNLOAD_EXCEL']].map(([created_at, action]) => ({ created_at, action })) });
        const [exports, pc] = (await k.ask(['exports', 'pc'], incident(more))).checks;
        return [exports.outcome, exports.jobs.map((job) => job.at).sort(), exports.to, pc.outcome, pc.reason, pc.highestAt.cpu, pc.to];
    };
    for (const [now, more] of [[at(46), seen], [at(61), shut]]) assert.deepEqual(await others(now, more), ['lead', [at(18), at(25)], at(19), 'lead', null, at(18, 30), at(19)], more.status);
});

test('the check of the servers is about the newest opening, and says when it is too early for it', async () => {
    const early = await kiosk({ now: OPENED + 30000 }).one('servers');
    assert.deepEqual([early.outcome, early.reason, early.retryAt], ['unknown', 'too-early', OPENED + 200000]);
    const again = [{ id: 1, type: 'opened', at: iso(at(-200)) }, { id: 2, type: 'resolved', at: iso(at(-180)), detail: { auto: true } }, { id: 3, type: 'reopened', at: iso(OPENED) }];
    const got = await kiosk().ask(undefined, incident({ opened_at: iso(at(-200)) }), again);
    assert.deepEqual([got.opening, got.asked.firstSlow, got.checks[2].outcome, got.checks[2].from], [OPENED, at(14), 'clear', OPENED - 10 * MIN]);
    // the closing before the second opening was not saved
    assert.deepEqual(await kiosk().say('servers', incident({ opened_at: iso(at(-200)) }), [again[0], again[2]]), ['clear', null]);
    const waits = await kiosk({ admin: series(ADMIN).map((l) => (l.at === iso(at(14, 10)) ? { ...l, queued: { main: 3 } } : l)) }).one('servers');
    assert.deepEqual([waits.outcome, waits.seen, waits.notKnown], ['lead', ['pool'], []]);
    const hole = await kiosk({ wall: series(4300).filter((l) => l.at !== iso(at(14, 10))) }).one('servers');
    assert.deepEqual([hole.outcome, hole.reason], ['unknown', 'not-recorded'], 'one reading of the kiosk server is missing');
});

test('a saved copy answers for readings that are deleted by now, and one that cannot be read is not the same as none', async () => {
    const closed = incident({ status: 'resolved', resolved_at: iso(at(31)) });
    const span = [OPENED - 11 * MIN, OPENED + 4 * MIN];
    const inside = (lines) => lines.filter((l) => Date.parse(l.at) >= span[0] && Date.parse(l.at) <= span[1]);
    const diagnosis = serverDiagnosis.diagnose(closed, { admin: inside(series(ADMIN)), kiosk: inside(series(4300)) }, at(40), OPENED, null);
    const copy = { episodeStart: iso(OPENED), diagnosis };
    const seen = (copies, more) => kiosk({ now: NOW + 6 * DAY, rounds: [], table: [...NORMAL, ...SLOW], admin: [], wall: [], copies, ...more }).say('servers', closed);
    assert.deepEqual(await seen({ episodes: [copy] }), ['clear', null]);
    assert.deepEqual(await seen({ episodes: [] }), ['unknown', 'too-old']);
    const holed = serverDiagnosis.diagnose(closed, { admin: inside(series(ADMIN)).slice(6), kiosk: inside(series(4300)) }, at(40), OPENED, null);
    assert.deepEqual(await seen({ episodes: [{ episodeStart: iso(OPENED), diagnosis: holed }] }), ['unknown', 'too-old'], 'the copy could be read, and it is not whole');
    assert.deepEqual(await seen({ episodes: [{ episodeStart: iso(OPENED), unreadable: true }] }), ['unknown', 'unreadable']);
    assert.deepEqual(await seen(null), ['unknown', 'unreadable'], 'the folder of the copies could not be read');
    assert.deepEqual(await seen({ episodes: [{ episodeStart: iso(at(-300)), unreadable: true }] }), ['unknown', 'too-old'], 'the copy of an earlier opening');
    // the readings that are still there settle it alone
    assert.deepEqual(await kiosk({ copies: null }).say('servers'), ['clear', null]);
    assert.deepEqual(await kiosk({ copies: null, wall: series(4300).slice(-30) }).say('servers'), ['unknown', 'unreadable']);
    assert.deepEqual(await kiosk({ copies: null, now: OPENED + 30000 }).say('servers'), ['unknown', 'too-early']);
});

test('the PC was busy when one sample was at its amber line, and quiet only when samples cover the whole time', async () => {
    const pc = async (samples, more) => { const c = await kiosk({ samples, ...more }).one('pc'); return [c.outcome, c.reason, c.over, c.highest.cpu]; };
    const one = (more) => minutes(-60, 21).map((s) => (s.sampled_at === at(15, 30) ? { ...s, ...more } : s));
    assert.deepEqual(await pc(one({ cpu_percent: '100.0' })), ['lead', null, ['cpu'], 100]);
    assert.deepEqual(await pc(one({ memory_percent: '80.0' })), ['lead', null, ['memory'], 21.5]);
    assert.deepEqual(await pc(one({ cpu_percent: '9.0' })), ['clear', null, [], 21.5]);
    assert.deepEqual(await pc(minutes(-60, 15)), ['unknown', 'not-recorded', [], 21.5], 'samples for the first half only');
    assert.deepEqual(await pc([]), ['unknown', 'not-recorded', [], null]);
    assert.deepEqual(await pc(minutes(-60, 21).reverse()), ['clear', null, [], 21.5], 'rows that were saved in another order');
    // a sample without a figure is no sample of 0 %
    assert.deepEqual(await pc(minutes(-60, 21, { cpu_percent: null })), ['unknown', 'not-recorded', [], null]);
    // only up to the first check that was not slow again
    const over = { rounds: [...NORMAL, ...SLOW.slice(0, 3), round(at(19), 12)] };
    assert.deepEqual(await pc([...minutes(-60, 19), ...minutes(20, 21, { cpu_percent: '99.0' })], over), ['clear', null, [], 21.5]);
    assert.deepEqual((await kiosk({ now: NOW + 40 * DAY, samples: [] }).say('pc', incident({ status: 'resolved', resolved_at: iso(at(31)) }))), ['unknown', 'too-old']);
    // today's setting is a sample each 10 minutes. The samples are a minute apart, so 7 minutes without one are a hole
    const holed = minutes(-60, 21).filter((s) => s.sampled_at < at(13) || s.sampled_at > at(20));
    assert.deepEqual([await pc(minutes(-60, 21), { every: 600 }), await pc(holed, { every: 600 })], [['clear', null, [], 21.5], ['unknown', 'not-recorded', [], 21.5]]);
    // the usual step of the samples counts, given here as the seconds between them, the last one at the time of the press
    const whole = async (...steps) => {
        const [first, ...others] = minutes(9, 9 + steps.length);
        const samples = [{ ...first, sampled_at: at(9, 30) }];
        others.forEach((s, i) => samples.push({ ...s, sampled_at: samples[i].sampled_at + steps[i] * 1000 }));
        return (await pc(samples, { every: 600, now: samples.at(-1).sampled_at }))[0];
    };
    assert.deepEqual(await Promise.all([whole(60, 420), whole(60, 60, 60, 180), whole(60, 60, 60, 181), whole(420, 420, 60, 60, 420)]), ['unknown', 'clear', 'unknown', 'clear']);
    assert.deepEqual(await pc(minutes(15, 15), { every: 600 }), ['clear', null, [], 21.5], 'with one sample there is no step to go by');
});

test('after a restart of the server the older rounds come from the table, each one once and with its follow ups marked', async () => {
    const memory = [round(at(14) + 400, 1240), follow(at(15), 1310), round(at(19), 1200)];
    const table = [...NORMAL.slice(-4, -1), round(at(9), 900), follow(at(10), 11), round(at(14) + 400, 1240), follow(at(15), 1310), round(at(19), 1200)];
    const k = kiosk({ rounds: memory, table });
    const got = await k.ask([]);
    assert.deepEqual([got.asked.lastNormal, got.asked.firstSlow, got.asked.reason], [at(10), at(14) + 400, null]);
    assert.deepEqual(got.serverOnly.runs.map((r) => [r.at, r.followUp]), [[at(-6), false], [at(-1), false], [at(4), false], [at(9), false], [at(10), true], [at(14) + 400, false], [at(15), true], [at(19), false]]);
    assert.equal(k.asked.includes('health_check_results'), true);
    assert.deepEqual(got.serverOnly.runs[7], { at: at(19), followUp: false, results: [{ key: 'database', status: 'ok', latencyMs: 1200 }] });
    // the table rounds a time to the second, so one from up to half a second before is the first round in memory itself
    const twice = async (ms) => (await kiosk({ rounds: [round(at(14) + ms, 1240)], table: [...NORMAL, round(at(14), 1240)] }).ask([])).serverOnly.runs.filter((r) => r.at >= at(14)).length;
    assert.deepEqual([await twice(500), await twice(501)], [1, 2]);
    // a round from the very second of the opening is read once
    const there = await kiosk({ rounds: [], table }).ask([], incident({ opened_at: iso(at(15)) }), [{ id: 1, type: 'opened', at: iso(at(15)) }]);
    assert.deepEqual(there.serverOnly.runs.map((r) => r.results.length), Array(8).fill(1));
    // a round that memory has and that could not be saved stays in, and a failed check is no normal one
    const down = kiosk({ rounds: memory, table: [...NORMAL.slice(-4), round(at(12), null)] });
    assert.deepEqual([(await down.ask([])).asked.lastNormal, (await down.ask([])).asked.exact], [at(9), true]);
});

test('the start is only as exact as the rounds show it', async (t) => {
    quiet(t);
    const asked = async (more, one) => (await kiosk(more).ask([], one)).asked;
    // a second slow stretch took over the evidence
    const second = incident({ evidence: { metric: 'database_latency', since: iso(at(40)) } });
    assert.equal((await asked({ now: at(50) }, second)).firstSlow, at(14));
    // the PC was asleep: no round for 40 minutes before the first slow one
    const slept = await asked({ rounds: [...NORMAL.slice(0, 6), ...SLOW] });
    assert.deepEqual([slept.lastNormal, slept.exact], [at(-31), false]);
    // nothing shows the last normal check: the start is only known to be before the first slow one
    const none = kiosk({ rounds: SLOW, table: [] });
    const got = await none.ask();
    assert.deepEqual([got.asked.firstSlow, got.asked.lastNormal, got.asked.reason, got.serverOnly.unread], [at(14), null, 'not-recorded', false]);
    assert.deepEqual(got.checks.map((c) => [c.outcome, c.reason]), Array(4).fill(['unknown', 'not-recorded']));
    // the table did not answer: the same, but it may be asked again
    for (const how of ['fail', ['fail', null], [null, 'fail']]) {
        const lost = await kiosk({ rounds: SLOW, table: [...NORMAL, ...SLOW], how: { health_check_results: how } }).ask();
        assert.deepEqual([lost.asked.lastNormal, lost.asked.reason, lost.serverOnly.unread], [null, 'unreadable', true]);
        assert.deepEqual(lost.checks.map((c) => [c.outcome, c.reason]), Array(4).fill(['unknown', 'unreadable']));
    }
    // a closed incident ends at its closing while no check was normal before it, also when the clock was set back after it. An open one goes on up to now
    const shut = incident({ status: 'resolved', resolved_at: iso(at(31)) });
    assert.equal((await asked({ now: at(60) }, shut)).to, at(31));
    assert.equal((await asked({ now: at(60), rounds: [...NORMAL, ...SLOW, round(at(24), 12)] }, shut)).to, at(21), 'and when it was last seen once one was');
    for (const back of [at(40), at(25)]) {
        const moved = [...NORMAL, ...SLOW, round(at(80), 12), round(back, 12)];
        for (const more of [{ rounds: moved }, { rounds: [], table: moved }]) {
            const { asked: { lastNormal }, serverOnly: { runs } } = await kiosk({ now: at(60), ...more }).ask([], shut);
            assert.deepEqual([lastNormal, runs[0].at, runs.at(-1).at], [at(9), at(-56), at(80)]);
        }
    }
    // the first round after the closing counts for a day at most, because the table is read no further
    const later = async (ms, table) => (await kiosk({ rounds: [round(at(31) + DAY + ms, 12)], table, now: at(31) + 2 * DAY }).ask([], shut)).serverOnly.runs.length;
    assert.deepEqual([await later(0, [...NORMAL, ...SLOW]), await later(1, [...NORMAL, ...SLOW]), await later(1, [])], [21, 20, 0]);
    // set back before the closing: then the opening may be from before that too, and nothing is in order
    const before = [...NORMAL, ...SLOW, round(at(19, 30), 12), round(at(24, 30), 12), round(at(29, 30), 12)];
    for (const more of [{ rounds: before }, { rounds: [], table: before }]) assert.equal((await asked({ now: at(60), ...more }, shut)).lastNormal, null);
    const opened = await kiosk().ask([], incident({ resolved_at: iso(at(16)) }), []);
    assert.deepEqual([opened.asked.to, opened.serverOnly.runs.length], [NOW, 20]);
    // without the evidence of the incident the rounds still show it
    assert.equal((await asked({}, incident({ evidence: null }))).firstSlow, at(14));
});

test('a clock that was set back never leads to nothing found', async () => {
    // the rounds of the table in the order they were written: 2:04 pm, 2:09 pm, then 1:58 pm by the new clock
    const table = [...NORMAL.slice(-2), round(at(-2), 11), round(at(3), 11), round(at(8), 11), round(at(13), 1200)];
    const got = await kiosk({ rounds: [], table, now: at(20) }).ask(undefined, incident({ opened_at: iso(at(14)) }), [{ id: 1, type: 'opened', at: iso(at(14)) }]);
    assert.deepEqual([got.asked.lastNormal, got.asked.reason], [null, 'not-recorded']);
    assert.ok(got.checks.every((c) => c.outcome === 'unknown'));
    // before the restart the clock was an hour ahead, and those rounds are dated later than now
    for (const ahead of [[...NORMAL.slice(0, 3), round(at(70), 11), round(at(75), 11)], [round(at(75), 11), ...NORMAL]]) {
        const later = await kiosk({ rounds: SLOW, table: [...ahead, ...SLOW] }).ask();
        assert.deepEqual([later.asked.lastNormal, later.asked.reason], [null, 'not-recorded']);
    }
    // the server started again at 1:59 pm, and until then the clock was 45 minutes ahead. Memory shows normal checks from
    // before the slow ones, and an export of 1:50 pm stands in the table as 2:35 pm
    const since = [...NORMAL.slice(-3), ...SLOW];
    const started = { rounds: since, audit: [{ created_at: at(35), action: 'DATA_EXPORT_FEEDBACK_FULL' }] };
    const says = async (more) => (await kiosk({ ...started, ...more }).ask()).checks.slice(0, 2).map((c) => [c.outcome, c.reason]);
    assert.deepEqual(await says({ table: [round(at(38), 11), round(at(43), 11), ...since] }), Array(2).fill(['unknown', 'not-recorded']));
    assert.deepEqual(await says({ table: [...NORMAL.slice(0, -3), ...since] }), Array(2).fill(['clear', null]), 'the same start with a right clock');
    // the table is asked when memory begins after 1:39 pm, half an hour before the last normal check, and else not
    const reads = async (from) => { const k = kiosk({ rounds: [...NORMAL.slice(from), ...SLOW] }); await k.ask(); return k.asked.includes('health_check_results'); };
    assert.deepEqual([NORMAL[7].at, await reads(7), await reads(8)], [iso(at(-21)), false, true]);
    // it was closed by a clock that had been set back, and the event of the closing was not saved
    const closed = await kiosk({ rounds: [], table: [...NORMAL, ...SLOW] }).ask([], incident({ status: 'resolved', resolved_at: iso(at(-30)) }));
    assert.deepEqual([closed.asked.lastNormal, closed.asked.to, closed.serverOnly.runs.length], [at(9), at(21), 20]);
    // the opening is later than now
    const k = kiosk({ now: at(3) });
    const before = await k.ask();
    assert.deepEqual([before.asked.firstSlow, before.asked.from], [null, null]);
    assert.deepEqual(before.checks.map((c) => [c.outcome, c.reason]), ['not-recorded', 'not-recorded', 'too-early', 'not-recorded'].map((reason) => ['unknown', reason]));
    assert.deepEqual(k.span, [OPENED - 180 * MIN, at(3)]);
    assert.deepEqual(k.asked.filter((name) => /_/.test(name)), Array(2).fill('health_check_results'), 'there is no time to ask the other tables about');
});

test('a reader that fails, hangs or answers late makes its own check unreadable and leaves the others alone', async (t) => {
    const log = quiet(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const OWN = { visitor_archives: 'archive', audit_logs: 'exports', servers: 'servers', copies: 'servers', hardware_samples: 'pc', lines: null };
    const all = async (how, name) => {
        const k = kiosk({ limits: {}, how: Object.fromEntries((name ? [name] : Object.keys(OWN)).map((key) => [key, how])) });
        const got = await limited(t, k, k.ask());
        return Object.fromEntries(got.checks.map((c) => [c.key, c.outcome === 'clear' ? 'clear' : c.reason]).concat([['lines', got.serverOnly.lines === null]]));
    };
    for (const how of ['fail', 'hang', 3001]) {
        for (const [name, key] of Object.entries(OWN)) {
            const want = { archive: 'clear', exports: 'clear', servers: 'clear', pc: 'clear', lines: name === 'lines' };
            assert.deepEqual(await all(how, name), key ? { ...want, [key]: 'unreadable' } : want, `${name}: ${how}`);
        }
        assert.deepEqual(await all(how), { archive: 'unreadable', exports: 'unreadable', servers: 'unreadable', pc: 'unreadable', lines: true }, `all of them: ${how}`);
    }
    // the text of a database error can hold a login name, so its code is written down
    assert.equal(log.mock.calls[0].arguments[0], '[maintenance] guide: archive could not be read: ER_ACCESS_DENIED_ERROR');
    // an answer that is no list of rows
    log.mock.resetCalls();
    assert.deepEqual((await kiosk({ answer: { affectedRows: 0 } }).ask()).checks.map((c) => c.reason), ['unreadable', 'unreadable', null, 'unreadable']);
    assert.ok(log.mock.calls[0].arguments[0].startsWith('[maintenance] guide: archive could not be read: rows'), 'an error without a code');
});

test('each read is waited for at most 3 s, and every read is over at the end of its press', async (t) => {
    quiet(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const names = ['health_check_results', 'visitor_archives', 'audit_logs', 'hardware_samples', 'servers', 'copies', 'lines'];
    // endsAt: by when the press wants it. first: what it asks when little time is left
    for (const [endsAt, steps, asked] of [
        // first the rounds alone, then everything else at the same time
        [undefined, [[2999, false], [1, false], [2999, false], [1, true]], 5],
        [NOW + 5000, [[2999, false], [1, false], [1999, false], [1, true]], 5],
        // with less than a second left no question is sent, and what comes from files is given up at the end
        [NOW + 3999, [[2999, false], [1, false], [998, false], [1, true]], 2], [NOW + 999, [[998, false], [1, true]], 0], [NOW - 1, [[0, true]], 0]
    ]) {
        let got = null;
        const k = kiosk({ limits: {}, rounds: SLOW, how: Object.fromEntries(names.map((name) => [name, 'hang'])) });
        k.ask(undefined, undefined, undefined, endsAt).then((answer) => { got = answer; });
        for (const [ms, done] of steps) {
            await turn();
            k.now += ms;
            t.mock.timers.tick(ms);
            for (let i = 0; i < 3; i++) await turn();
            assert.equal(got !== null, done, `${endsAt} ${k.now}`);
        }
        assert.ok(got.checks.every((c) => c.outcome === 'unknown' && c.reason === 'unreadable'));
        assert.deepEqual([k.asked.filter((name) => name.includes('_')).length, k.thrown], [asked, asked]);
    }
});

test('two calls for one opening share each read, and never say more than that read covers', async () => {
    const k = kiosk({ rounds: SLOW, table: [...NORMAL, ...SLOW] });
    const first = k.ask();
    k.now = NOW + 700; // the second press comes a moment later
    const [a, b] = await Promise.all([first, k.ask()]);
    assert.deepEqual(b.checks, a.checks);
    assert.deepEqual(k.asked.sort(), ['audit_logs', 'copies', 'hardware_samples', 'health_check_results', 'health_check_results', 'lines', 'servers', 'visitor_archives']);
    // the answer of the second press names the time that the read was made for
    const shared = kiosk();
    const before = shared.ask(['pc']);
    shared.now = NOW + 700;
    const [{ readAt, to }] = (await shared.ask(['pc'])).checks;
    assert.deepEqual([readAt, to, (await before).checks[0].readAt], [NOW, NOW, NOW]);
    // another incident, and another opening of this one, read for themselves
    k.asked.length = 0;
    await Promise.all([k.ask(['exports']), k.ask(['exports'], incident({ id: 8 })), k.ask(['exports'], incident({ opened_at: iso(at(16)) }), [{ id: 1, type: 'opened', at: iso(at(16)) }])]);
    assert.equal(k.asked.filter((name) => name === 'audit_logs').length, 3);
    // nothing is kept for a later call
    k.asked.length = 0;
    await k.ask(['exports']);
    assert.equal(k.asked.filter((name) => name === 'audit_logs').length, 1);
});

test('a question that hangs loses its connection, its late rows are given to nobody, and the next press asks again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const k = kiosk({ limits: {}, how: { audit_logs: [4000, 'hang'] }, audit: [{ created_at: at(12), action: 'DATA_EXPORT_FEEDBACK_FULL' }] });
    const asked = () => k.asked.filter((name) => name === 'audit_logs').length;
    assert.deepEqual([await limited(t, k, k.say('exports')), asked(), k.thrown], [['unknown', 'unreadable'], 1, 1]);
    // the late rows of the first question come in while the second one is out
    const second = k.say('exports');
    t.mock.timers.tick(1500);
    await turn();
    assert.deepEqual([await limited(t, k, second), asked(), k.thrown], [['unknown', 'unreadable'], 2, 2]);
    assert.deepEqual([await k.say('exports'), asked(), k.thrown], [['lead', null], 3, 2]);
});

test('files that hang are read once at a time, and a press in that time gets no server readings', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const k = kiosk({ limits: {}, how: { servers: 4000 } });
    assert.deepEqual(await limited(t, k, k.say('servers')), ['unknown', 'unreadable']);
    assert.deepEqual(await k.say('servers'), ['unknown', 'unreadable']);
    assert.equal(k.asked.filter((name) => name === 'servers').length, 1);
    // the late read ends, which gives its place back
    t.mock.timers.tick(2500);
    k.how = {};
    let said = null;
    for (let i = 0; i < 200 && (said === null || said[1] === 'unreadable'); i++) { await turn(); said = await k.say('servers'); }
    assert.deepEqual(said, ['clear', null]);
});

test('a list that was cut never says that nothing was found, and its count is only the least there were', async () => {
    const many = (n, row) => Array.from({ length: n }, (_, i) => row(i));
    const seen = async (more, key) => { const c = await kiosk(more).one(key); return [c.outcome, c.reason, c.cut]; };
    const audit = (n, first, rest = 'DATA_EXPORT_UNLOCK_DENIED') => ({ now: at(200), audit: many(n, (i) => ({ created_at: at(10) + i * 1000, action: i === 0 && first ? first : rest })) });
    // however many people sign in, an export after them is found and nothing is cut
    const busy = audit(MOST + 1, 'DOWNLOAD_EXCEL', 'LOGIN_SUCCESS');
    const found = await kiosk({ ...busy, audit: [...busy.audit, { created_at: at(190), action: 'DATA_EXPORT_FEEDBACK_FULL' }] }).one('exports');
    assert.deepEqual([found.outcome, found.cut, found.count, found.jobs.map((j) => j.kind)], ['lead', undefined, 2, ['download-asked', 'export-started']]);
    assert.deepEqual(await seen(audit(MOST), 'exports'), ['clear', null, undefined], 'exactly as many as fit');
    assert.deepEqual(await seen(audit(MOST + 1), 'exports'), ['unknown', 'unreadable', undefined]);
    assert.deepEqual(await seen(audit(MOST + 1, 'DOWNLOAD_EXCEL'), 'exports'), ['lead', null, true], 'the oldest rows are kept, those nearest to the start');
    // slow for a week, with one sample each minute
    const samples = (n) => ({ now: at(9 + n), samples: minutes(9, 8 + n) });
    assert.deepEqual([await seen(samples(MOST), 'pc'), await seen(samples(MOST + 1), 'pc')], [['clear', null, undefined], ['unknown', 'unreadable', undefined]]);
    const cutOff = (last, first = -2000) => ({ archives: many(MOST + 1, (i) => ({ started_at: at(first) + i * 1000, finished_at: at(12), status: 'interrupted', ...(i === MOST && last) })) });
    assert.deepEqual([await seen(cutOff(), 'archive'), await seen(cutOff(null, -1000), 'archive')], [['unknown', 'unreadable', undefined], ['lead', null, true]]);
    assert.deepEqual(await seen({ ...cutOff({ started_at: at(13), finished_at: null, status: 'running' }), busy: () => true, live: MOST + 1 }, 'archive'), ['lead', null, true], 'the newest ones are kept');
    // the rounds up to the opening: the newest ones are kept. The last normal one is among them, or it is not known
    const asked = async (table, now = NOW) => { const got = await kiosk({ rounds: [], table, now }).ask([]); return [got.asked.lastNormal, got.asked.reason, got.serverOnly.unread]; };
    const older = (n) => [...many(n, (i) => follow(at(14) - (n - i) * 8000, i === 0 ? 11 : 900)), ...SLOW];
    assert.deepEqual([await asked(older(MOST - 3)), await asked(older(MOST - 2))], [[at(14) - (MOST - 3) * 8000, null, false], [null, 'unreadable', true]]);
    // an incident that has been open for days: its own rounds are cut, and the start is known all the same
    const later = (n) => [...NORMAL, ...SLOW.slice(0, 2), ...many(n, (i) => follow(OPENED + (i + 1) * 20000, 900))];
    assert.deepEqual([await asked(later(MOST), at(5000)), await asked(later(MOST + 1), at(5000))], [[at(9), null, false], [at(9), null, true]]);
});

test('what step by step comparing needs of the same moment comes along, without answers from around an unseen start of the server', async (t) => {
    quiet(t);
    const archives = [{ started_at: at(12), finished_at: at(17), status: 'done' }];
    // slow up to the end of the archive, then quick. now is 2:40 pm
    const rounds = [...NORMAL, ...SLOW.slice(0, 3), round(at(19), 12), round(at(24), 12), round(at(29), 12)];
    const then = async (more) => {
        const k = kiosk({ archives, rounds, now: at(31), admin: series(ADMIN, at(-200, 10), at(31)), ...more });
        const { asked, checks: [archive], serverOnly } = await k.ask(['archive']);
        const reading = { ms: 12, failed: false, line: 500, at: k.now, steady: 9e6, pid: ADMIN, started: k.newest || STARTED, rounds: 'ok' };
        const said = archiveThen({ asked, archive, runs: serverOnly.runs, unread: serverOnly.unread, readings: [reading], everySeconds: 300, maxAgeMs: 11 * MIN, clockJumpMs: 5000 });
        return [archive.runs[0].ended, said.code];
    };
    assert.deepEqual(await then({}), ['known', 'fits']);
    // two starts after the archive: at 2:18 pm and at 2:27 pm. The answer from right after the first one says nothing
    const starts = [...series(9, at(-200, 10), at(17, 40)), ...series(10, at(18, 30), at(26, 30), at(18)), ...series(ADMIN, at(27, 30), at(31), at(27))];
    const older = [...NORMAL, ...SLOW.slice(0, 3), round(at(18, 20), 2400), round(at(23, 20), 12)];
    for (const table of [older, [...older.slice(0, -2), round(at(18, 20), 12), round(at(23, 20), 12)]]) {
        assert.deepEqual(await then({ rounds: [round(at(27, 20), 1900)], table, admin: starts, newest: at(27) }), ['known', 'not-known']);
    }
    assert.deepEqual(await then({ how: { lines: 'fail' } }), ['record', 'end-not-known']);
    // the waits since a step, from the lines of the same press
    const { serverOnly: { lines } } = await kiosk().ask([]);
    const servers = { seen: ['pool'] };
    assert.equal(waitsSince({ servers, lines, since: at(20), clock: 'ok', now: NOW }).code, 'none-since');
    // the rounds from after a closed incident belong to something else, all but the first one
    const shut = kiosk({ rounds, now: at(31) });
    assert.equal((await shut.ask([], incident({ status: 'resolved', resolved_at: iso(at(18)) }))).serverOnly.runs.at(-1).at, at(19));
    // the readings are asked for from 3 hours before the last normal check, or before the opening when that is not known,
    // up to now or up to 3 hours after the closing, and never from before the 4 days that can still be there
    const spans = [shut.span];
    for (const [more, one] of [[{}], [{ rounds: SLOW }], [{ now: at(500) }, incident({ status: 'resolved', resolved_at: iso(at(31)) })], [{ now: at(9) + 5 * DAY }]]) {
        const k = kiosk(more);
        await k.ask([], one);
        spans.push(k.span);
    }
    assert.deepEqual(spans, [[at(9 - 180), at(31)], [at(9 - 180), NOW], [at(14 - 180), NOW], [at(9 - 180), at(31 + 180)], [at(9) + DAY, at(9) + 5 * DAY]]);
});

test('an archive can end long after its incident closed, and the first check after that end tells what fits', async () => {
    // it read its records from 2:14 pm and wrote its files until 2:45 pm. The incident closed by itself at 2:27 pm
    const shut = incident({ status: 'resolved', last_seen_at: iso(at(16, 30)), resolved_at: iso(at(27)) });
    const later = (ms) => Array.from({ length: 9 }, (_, i) => round(at(19 + 5 * i), ms));
    const then = async (now, end, more) => {
        const k = kiosk({ archives: [{ started_at: at(18, 40), finished_at: end, status: 'done' }], rounds: [...NORMAL, ...SLOW.slice(0, 3), ...later(12)].filter((r) => Date.parse(r.at) <= now), now, admin: series(ADMIN, at(-200, 10), now), ...more });
        const { asked, checks: [archive], serverOnly: { runs, unread } } = await k.ask(['archive'], shut);
        const newest = runs.at(-1);
        const reading = readingOf({ check: newest.results[0], evidence: { metric: 'database_latency', baseline: 11, spread: 1 }, sensitivity: 3, runs, everySeconds: 300, maxAgeMs: 11 * MIN, at: newest.at, started: STARTED });
        const said = archiveThen({ asked, archive, runs, unread, readings: [reading], everySeconds: 300, maxAgeMs: 11 * MIN, clockJumpMs: 5000 });
        return [newest.at, said && [said.code, said.at]];
    };
    const fits = ['fits-reading', at(19)];
    assert.deepEqual(await then(at(61), at(45)), [at(49), fits]);
    assert.deepEqual(await then(at(61), at(43, 46)), [at(49), fits], 'a round dated within 15 seconds after the end may have been timed before it');
    assert.deepEqual(await then(at(61), at(43, 45)), [at(49), fits]);
    assert.deepEqual(await then(at(61), at(43, 44)), [at(44), fits]);
    assert.deepEqual(await then(at(61), at(24)), [at(29), fits], 'it ended before the closing');
    assert.deepEqual(await then(at(46), at(45)), [at(44), null], 'no check since its end yet');
});

test('a check of the database from a hole in the readings, or from the first 4.5 minutes after it, counts as one without an answer', async () => {
    const [last, first] = [at(16, 40), at(17, 40)];
    const times = [last - 1, last, first, first + 270000, first + 270001];
    const k = kiosk({ rounds: [...NORMAL, ...times.map((time) => round(time, 700))], now: at(25), admin: [...series(9, at(-200, 10), last), ...series(ADMIN, first, at(25), at(17, 10))] });
    const { runs } = (await k.ask([])).serverOnly;
    assert.deepEqual(runs.slice(-6).map((r) => [r.at, r.results[0].latencyMs]), [[at(9), 11], ...times.map((time, i) => [time, [700, null, null, null, 700][i]])]);
});

test('no name, address or file of a record comes along', async () => {
    const k = kiosk({
        rounds: SLOW, table: [...NORMAL, ...SLOW], audit: [{ created_at: at(12), action: 'DOWNLOAD_EXCEL', admin_username: 'mei.tan', ip_address: '10.0.0.8', target_type: 'mei@example.org' }],
        archives: [{ started_at: at(12), finished_at: at(13), status: 'done', started_by: 'mei.tan', folder: 'D:/Archive', file_name: 'visitors.zip' }]
    });
    const text = JSON.stringify(await k.ask());
    for (const word of ['mei', 'example.org', '10.0.0.8', 'Archive', 'zip', 'MySQL', 'opened_at']) assert.equal(text.includes(word), false, word);
    // and it is not even read
    assert.deepEqual(Object.fromEntries(Object.entries(k.read).map(([table, [row]]) => [table, Object.keys(row).join(' ')])), {
        health_check_results: 'id checked_at check_key status latency_ms', visitor_archives: 'id started_at finished_at status', audit_logs: 'created_at action unended',
        hardware_samples: 'sampled_at cpu_percent memory_percent'
    });
});

test('without stand ins it asks the files of the app, and has a small pool where nothing ever waits for a connection', async (t) => {
    const pools = [], questions = [];
    const connection = { on() {}, release() {}, destroy() {}, stream: { destroy() {} }, query: (question, cb) => { questions.push(question); setImmediate(cb, null, []); } };
    const parts = {
        'core/db': { sidePool: (...made) => { pools.push(made); return { on() {}, getConnection: (done) => setImmediate(done, null, connection) }; } },
        'features/aiops/healthRecorder': { runs: () => [], maxAgeMs: () => 11 * MIN },
        'features/archive/visitorRunner': { ACTIVE_STATUSES: ['running'], isBusy: () => false, progressFor: () => null },
        'features/hardware/settings': { readAlerts: () => ({ cpu: { warn: 85 }, memory: { warn: 85 } }), read: () => ({ intervalSeconds: 60, retentionDays: 30 }) }
    };
    for (const [name, exports] of Object.entries(parts)) {
        const file = require.resolve(`../../backend/${name}`);
        // the real file gives something of each name that is asked for here
        const source = fs.readFileSync(file, 'utf8');
        for (const key of Object.keys(exports)) assert.match(source, new RegExp(`\\{[^{}]*\\b${key}\\b[^{}]*\\};`), `${name}: ${key}`);
        require.cache[file] = { id: file, filename: file, loaded: true, exports };
        t.after(() => { delete require.cache[file]; });
    }
    const { recordsFor } = createRecords({ now: () => NOW, readings: async () => ({ admin: [], kiosk: [] }), diagnose: async () => null, saved: async () => null });
    assert.deepEqual((await recordsFor(incident(), EVENTS)).checks.map((c) => c.reason), ['not-recorded', 'not-recorded', 'unreadable', 'not-recorded']);
    assert.equal(questions.length, 5, 'two for the rounds, then one for each table');
    // MySQL ends each of them by itself too, so a question that was given up does not go on in there
    for (const { sql, timeout } of questions) assert.deepEqual([sql.slice(0, 39), timeout], ['SELECT /*+ MAX_EXECUTION_TIME(3000) */ ', 3000]);
    assert.equal(pools.length, 1);
    for (const made of pools) assert.deepEqual(made, ['guide-records', 5, { connectTimeout: 5000, keepAliveInitialDelay: 10000, waitForConnections: false }]);
});
// <Jun Kai end>
