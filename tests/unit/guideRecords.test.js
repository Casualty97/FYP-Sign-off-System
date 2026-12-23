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
const { createRecords, refusalOf, MOST } = require('../../backend/features/maintenance/guideRecords');
const { archiveThen, waitsSince } = require('../../backend/features/maintenance/guideRules');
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

// how a reader behaves: it works, or 'fail' gives an error, 'hang' never answers and a number is how many ms late it answers
const behave = (how, value) => (how === 'fail' ? Promise.reject(new Error('Connection lost')) : how === 'hang' ? new Promise(() => {})
    : new Promise((resolve) => (how ? setTimeout(resolve, how) : setImmediate(resolve))).then(value));

// A kiosk with an open slow database incident at 2:22 pm and nothing beside it. more replaces parts of it, how says how
// a reader behaves (by table, or 'servers', 'copies' and 'lines'), and asked lists the readers that were used
function kiosk(more = {}) {
    const k = {
        now: NOW, rounds: [...NORMAL, ...SLOW], table: [], archives: [], audit: [], samples: minutes(-60, 21), admin: series(ADMIN), wall: series(4300),
        every: 60, busy: () => false, live: null, how: {}, asked: [], waitMs: 1500, pid: ADMIN, upMs: 400 * MIN, ...more
    };
    const db = new DatabaseSync(':memory:');
    const fill = (table, rows) => {
        const columns = columnsOf(table);
        db.exec(`CREATE TABLE ${table} (${columns.join(', ')})`);
        const insert = db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`);
        db.exec('BEGIN');
        rows.forEach((row, i) => insert.run(...columns.map((c) => (c === 'id' ? row.id || i + 1 : row[c] === undefined || row[c] === null ? null : /_at$/.test(c) ? stored(row[c]) : row[c]))));
        db.exec('COMMIT');
    };
    fill('health_check_results', k.table.flatMap((run) => run.results.map((r) => ({ checked_at: Date.parse(run.at), check_key: r.key, status: r.status, latency_ms: r.latencyMs }))));
    fill('visitor_archives', k.archives);
    fill('audit_logs', k.audit);
    fill('hardware_samples', k.samples);
    // the driver gives a DATETIME as a Date and a DECIMAL as text
    const driven = (row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, v !== null && /_at$/.test(c) ? new Date(`${v.replace(' ', 'T')}Z`) : v]));
    const pool = {
        query(sql, params, cb) {
            const table = /FROM (\w+)/.exec(sql)[1];
            k.asked.push(table);
            behave(k.how[table], () => (k.answer ? k.answer : db.prepare(format(sql, params, false, 'Z')).all().map(driven))).then((rows) => cb(null, rows), cb);
        }
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-records-'));
    folders.push(dir);
    for (const [server, lines] of [['admin', k.admin], ['kiosk', k.wall]]) {
        for (const [day, own] of Object.entries(Object.groupBy(lines, (line) => line.at.slice(0, 10)))) {
            fs.writeFileSync(path.join(dir, `${server}-${day}.jsonl`), own.map((line) => `${JSON.stringify(line)}\n`).join(''));
        }
    }
    const reader = (name, value) => { k.asked.push(name); return behave(k.how[name], value); };
    const { recordsFor } = createRecords({
        waitMs: k.waitMs, now: () => k.now, pid: k.pid, upMs: () => k.upMs, pool: () => pool,
        recorder: () => ({ runs: () => k.rounds, maxAgeMs: (key) => (key === 'database' ? 11 * MIN : 0) }),
        archive: () => ({ ACTIVE_STATUSES: ['running', 'deleting', 'cleaning'], isBusy: () => k.busy(), progressFor: (id) => (id === k.live ? { runId: id } : null) }),
        hardware: () => ({ readAlerts: () => ({ cpu: { warn: 85, critical: 95 }, memory: { warn: 80, critical: 95 } }), read: () => ({ intervalSeconds: k.every, retentionDays: 30 }) }),
        readings: (from, to) => reader('lines', () => readWindow(from, to, dir)),
        diagnose: (one, now, none, events) => reader('servers', () => serverDiagnosis.forIncident(one, now, dir, events)),
        saved: (one) => reader('copies', () => (k.copies === undefined ? incidentEvidence.forIncident(one, path.join(dir, 'copies')) : k.copies))
    });
    k.ask = (keys, one = incident(), events = EVENTS) => recordsFor(one, events, keys);
    // the outcome of one check, as [outcome, reason] unless the test reads more of it
    k.one = async (key, one, events) => (await k.ask([key], one, events)).checks[0];
    k.say = async (key, one, events) => { const { outcome, reason } = await k.one(key, one, events); return [outcome, reason]; };
    return k;
}
const quiet = (t) => t.mock.method(console, 'debug', () => {});

test('nothing ran beside a slow database: all four checks were read for the whole time, and each says up to when', async () => {
    const k = kiosk();
    const got = await k.ask();
    assert.deepEqual([got.refused, got.opening], [null, OPENED]);
    assert.deepEqual(got.asked, { firstSlow: at(14), lastNormal: at(9), exact: true, over: null, from: at(9), exportsFrom: at(-21), to: NOW, reason: null });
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
    for (const more of [{ kind: 'down' }, { subject: 'kiosk' }, { detector: 'spike', kind: 'high', subject: 'memory' }]) assert.equal(await asked(incident(more)), 'other-kind');
    assert.equal(await asked(null), 'other-kind');
    assert.equal(await asked(incident(), null), 'unreadable');
    // the event of a reopening was not saved: the row is open, but its events end with a closing
    assert.equal(await asked(incident(), [...EVENTS, { id: 2, type: 'resolved', at: iso(at(18)), detail: null }]), 'no-opening');
    assert.deepEqual(k.asked, []);
});

test('an archive run near the slow answers is a lead with what can be told about the order', async () => {
    const run = (start, finish, status = 'done') => ({ archives: [{ started_at: start, finished_at: finish, status }] });
    const seen = async (more, one) => { const { outcome, reason, runs, count } = await kiosk(more).one('archive', one); return [outcome, reason, runs.map((r) => [r.start, r.end, r.ended, r.order]), count]; };
    assert.deepEqual(await seen(run(at(5), at(18))), ['lead', null, [[at(5), at(18), 'known', 'before']], 1]);
    assert.deepEqual(await seen(run(at(11), at(18))), ['lead', null, [[at(11), at(18), 'known', 'unclear']], 1], 'between the last normal and the first slow check');
    assert.deepEqual(await seen(run(at(14, 40), at(18))), ['lead', null, [[at(14, 40), at(18), 'known', 'after']], 1], 'its recorded start is after the first slow check');
    assert.deepEqual(await seen(run(at(2), at(9) - 1000)), ['clear', null, [], 0], 'ended one second before the last normal check');
    assert.deepEqual(await seen(run(at(23), null, 'running'), incident({ status: 'resolved', resolved_at: iso(at(21, 30)) })), ['clear', null, [], 0], 'one that runs now, long after a closed incident');
    // two runs that touch the time, and one from the day before that does not
    const three = { archives: [{ started_at: at(-1500), finished_at: at(-1490), status: 'done' }, { started_at: at(6), finished_at: at(10), status: 'saved' }, { started_at: at(13), finished_at: at(17), status: 'done' }] };
    assert.deepEqual((await seen(three)).slice(2), [[[at(6), at(10), 'known', 'ended'], [at(13), at(17), 'known', 'unclear']], 2]);
});

test('the end of an archive is only known when the readings show no start of the admin server while it ran', async (t) => {
    quiet(t);
    const ended = async (more) => { const { runs: [r] } = await kiosk({ archives: [{ started_at: at(5), finished_at: at(18), status: 'done' }], ...more }).one('archive'); return [r.end, r.ended]; };
    const restart = [...series(9, at(-60, 10), at(12, 40)), ...series(ADMIN, at(13, 40), NOW, at(13, 10))];
    assert.deepEqual(await ended({}), [at(18), 'known']);
    // the recovery after a restart writes its own time as the end, also with the status done
    assert.deepEqual(await ended({ admin: restart }), [null, 'not-known']);
    assert.deepEqual(await ended({ admin: [] }), [at(18), 'record'], 'no readings are left');
    // inside one process a reading that was not saved hides no start, but a clock that was moved puts the end in doubt
    assert.deepEqual(await ended({ admin: series(ADMIN).filter((l) => l.at !== iso(at(10, 10))) }), [at(18), 'known']);
    const moved = series(ADMIN).map((l) => (l.at > iso(at(10)) ? { ...l, mono: l.mono - 20000 } : l));
    assert.deepEqual(await ended({ admin: moved }), [at(18), 'record']);
    assert.deepEqual(await ended({ how: { lines: 'fail' } }), [at(18), 'record'], 'the readings could not be read, but the row was');
    // it ended after the newest reading. That reading is this process's own, so the server did not start again since
    const late = { archives: [{ started_at: at(5), finished_at: at(21, 50), status: 'done' }] };
    assert.deepEqual(await ended(late), [at(21, 50), 'known']);
    assert.deepEqual(await ended({ ...late, pid: 77 }), [at(21, 50), 'record'], 'the newest reading is from another process');
    assert.deepEqual(await ended({ ...late, upMs: 5000 }), [at(21, 50), 'record'], 'another process with the same number');
});

test('an archive that is running, that is being prepared, or that ends while it is read', async () => {
    const running = { archives: [{ id: 31, started_at: at(12), finished_at: null, status: 'running' }] };
    const seen = async (more) => { const { outcome, reason, runs } = await kiosk(more).one('archive'); return [outcome, reason, runs.map((r) => [r.start, r.ended, r.order])]; };
    assert.deepEqual(await seen({ ...running, busy: () => true, live: 31 }), ['lead', null, [[at(12), 'running', 'unclear']]]);
    assert.deepEqual(await seen(running), ['unknown', 'too-early', [[at(12), 'not-saved', null]]], 'the row says running, but this server is not working on it');
    assert.deepEqual(await seen({ busy: () => true }), ['unknown', 'too-early', []], 'it has no row yet');
    // busy only at the start, or only at the end of the read
    for (const times of [[true, false], [false, true]]) assert.deepEqual(await seen({ busy: () => times.shift() }), ['unknown', 'too-early', []]);
    // its row was written while it was read, and its time was rounded up past the press
    const young = { archives: [{ id: 31, started_at: NOW + 600, finished_at: null, status: 'running' }], busy: () => true, live: 31 };
    assert.deepEqual(await seen(young), ['lead', null, [[NOW, 'running', 'after']]]);
    // it ended a moment ago, and that time was rounded up as well
    assert.deepEqual((await seen({ archives: [{ started_at: at(12), finished_at: NOW - 400, status: 'done' }], now: NOW - 400 }))[0], 'lead');
    const { runs: [r] } = await kiosk({ archives: [{ started_at: at(12), finished_at: NOW - 400, status: 'done' }], now: NOW - 400 }).one('archive');
    assert.deepEqual([r.end, r.ended], [NOW, 'known']);
    // the clock was set back while it ran: its end lies before its start, so nothing says when it ended
    assert.deepEqual(await seen({ archives: [{ started_at: at(10), finished_at: at(3), status: 'done' }] }), ['unknown', 'not-recorded', [[at(10), 'not-known', null]]]);
    assert.deepEqual(await seen({ archives: [{ started_at: at(9) - DAY - 1000, finished_at: at(-3000), status: 'done' }] }), ['clear', null, []], 'the same more than a day before');
});

test('an export, a download or a clean up is a lead with what its audit row stands for', async () => {
    const seen = async (...rows) => {
        const c = await kiosk({ audit: rows.map(([created_at, action]) => ({ created_at, action, admin_username: 'mei.tan', target_type: 'mei@example.org', ip_address: '10.0.0.8' })) }).one('exports');
        return [c.outcome, c.reason, c.jobs.map((j) => [j.at, j.kind, j.order]), c.mayRun];
    };
    assert.deepEqual(await seen([at(12), 'DATA_EXPORT_FEEDBACK']), ['lead', null, [[at(12), 'export-started', 'unclear']], true]);
    assert.deepEqual(await seen([at(12), 'DATA_EXPORT_UNLOCK_FAILED'], [at(13), 'LOGIN_SUCCESS']), ['clear', null, [], false]);
    assert.deepEqual(await seen([at(12), 'DOWNLOAD_EXCEL']), ['lead', null, [[at(12), 'download-asked', 'unclear']], true], 'a refused download leaves the same row');
    assert.deepEqual(await seen([at(15), 'DELETE_ARCHIVE_BY_DATE']), ['lead', null, [[at(15), 'delete-done', null]], false], 'its start is not recorded');
    // from 30 minutes before the last normal check up to now
    assert.deepEqual((await seen([at(-21, -1), 'RETENTION_CLEANUP_RUN'], [at(-21), 'RETENTION_CLEANUP_RUN'], [NOW, 'DOWNLOAD_PHOTOS'], [at(22, 1), 'DOWNLOAD_PHOTOS']))[2],
        [[at(-21), 'cleanup-started', 'before'], [NOW, 'download-asked', 'after']]);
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
    assert.deepEqual(await seen({ episodes: [{ episodeStart: iso(OPENED), unreadable: true }] }), ['unknown', 'unreadable']);
    assert.deepEqual(await seen(null), ['unknown', 'unreadable'], 'the folder of the copies could not be read');
    assert.deepEqual(await seen({ episodes: [{ episodeStart: iso(at(-300)), unreadable: true }] }), ['unknown', 'too-old'], 'the copy of an earlier opening');
    // the readings that are still there settle it alone
    assert.deepEqual(await kiosk({ copies: null }).say('servers'), ['clear', null]);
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
    // a sample without a figure is no sample of 0 %
    assert.deepEqual(await pc(minutes(-60, 21, { cpu_percent: null })), ['unknown', 'not-recorded', [], null]);
    // only up to the first check that was not slow again
    const over = { rounds: [...NORMAL, ...SLOW.slice(0, 3), round(at(19), 12)] };
    assert.deepEqual(await pc([...minutes(-60, 19), ...minutes(20, 21, { cpu_percent: '99.0' })], over), ['clear', null, [], 21.5]);
    assert.deepEqual((await kiosk({ now: NOW + 40 * DAY, samples: [] }).say('pc', incident({ status: 'resolved', resolved_at: iso(at(31)) }))), ['unknown', 'too-old']);
    // today's setting is a sample each 10 minutes. The samples are a minute apart, so 7 minutes without one are a hole
    const holed = minutes(-60, 21).filter((s) => s.sampled_at < at(13) || s.sampled_at > at(20));
    assert.deepEqual([await pc(minutes(-60, 21), { every: 600 }), await pc(holed, { every: 600 })], [['clear', null, [], 21.5], ['unknown', 'not-recorded', [], 21.5]]);
});

test('after a restart of the server the older rounds come from the table, each one once and with its follow ups marked', async () => {
    const memory = [round(at(14) + 400, 1240), follow(at(15), 1310), round(at(19), 1200)];
    const table = [...NORMAL.slice(-4, -1), round(at(9), 900), follow(at(10), 11), round(at(14) + 400, 1240), follow(at(15), 1310), round(at(19), 1200)];
    const k = kiosk({ rounds: memory, table });
    const got = await k.ask([]);
    assert.deepEqual([got.asked.lastNormal, got.asked.firstSlow, got.asked.reason], [at(10), at(14) + 400, null]);
    assert.deepEqual(got.serverOnly.runs.map((r) => [r.at, r.followUp]), [[at(-6), false], [at(-1), false], [at(4), false], [at(9), false], [at(10), true], [at(14) + 400, false], [at(15), true], [at(19), false]]);
    assert.equal(k.asked.includes('health_check_results'), true);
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
    const lost = await kiosk({ rounds: SLOW, how: { health_check_results: 'fail' } }).ask();
    assert.deepEqual([lost.asked.reason, lost.serverOnly.unread], ['unreadable', true]);
    assert.deepEqual(lost.checks.map((c) => [c.outcome, c.reason]), Array(4).fill(['unknown', 'unreadable']));
    // a closed incident ends when it was last seen
    assert.equal((await asked({ now: at(60) }, incident({ status: 'resolved', resolved_at: iso(at(31)) }))).to, at(21));
});

test('a clock that was set back never leads to nothing found', async () => {
    // the rounds of the table in the order they were written: 2:04 pm, 2:09 pm, then 1:58 pm by the new clock
    const table = [...NORMAL.slice(-2), round(at(-2), 11), round(at(3), 11), round(at(8), 11), round(at(13), 1200)];
    const got = await kiosk({ rounds: [], table, now: at(20) }).ask(undefined, incident({ opened_at: iso(at(14)) }), [{ id: 1, type: 'opened', at: iso(at(14)) }]);
    assert.deepEqual([got.asked.lastNormal, got.asked.reason], [null, 'not-recorded']);
    assert.ok(got.checks.every((c) => c.outcome === 'unknown'));
    // before the restart the clock was an hour ahead, and those rounds are dated later than now
    const ahead = [...NORMAL.slice(0, 3), round(at(70), 11), round(at(75), 11)];
    const later = await kiosk({ rounds: SLOW, table: [...ahead, ...SLOW] }).ask();
    assert.deepEqual([later.asked.lastNormal, later.asked.reason], [null, 'not-recorded']);
    // it was closed by a clock that had been set back, and the event of the closing was not saved
    const closed = await kiosk({ rounds: [], table: [...NORMAL, ...SLOW] }).ask([], incident({ status: 'resolved', resolved_at: iso(at(-30)) }));
    assert.deepEqual([closed.asked.lastNormal, closed.asked.to, closed.serverOnly.runs.length], [at(9), at(21), 20]);
    // the opening is later than now
    const k = kiosk({ now: at(3) });
    const before = await k.ask();
    assert.deepEqual([before.asked.firstSlow, before.asked.from], [null, null]);
    assert.ok(before.checks.every((c) => c.outcome === 'unknown'));
    assert.deepEqual(k.asked.filter((name) => /_/.test(name)), Array(2).fill('health_check_results'), 'there is no time to ask the other tables about');
});

test('a reader that fails, hangs or answers late makes its own check unreadable and leaves the others alone', async (t) => {
    quiet(t);
    const OWN = { visitor_archives: 'archive', audit_logs: 'exports', servers: 'servers', copies: 'servers', hardware_samples: 'pc', lines: null };
    const all = async (how, name) => {
        const got = await kiosk({ how: Object.fromEntries((name ? [name] : Object.keys(OWN)).map((key) => [key, how])), waitMs: 60 }).ask();
        return Object.fromEntries(got.checks.map((c) => [c.key, c.outcome === 'clear' ? 'clear' : c.reason]).concat([['lines', got.serverOnly.lines === null]]));
    };
    for (const how of ['fail', 'hang', 200]) {
        for (const [name, key] of Object.entries(OWN)) {
            const want = { archive: 'clear', exports: 'clear', servers: 'clear', pc: 'clear', lines: name === 'lines' };
            assert.deepEqual(await all(how, name), key ? { ...want, [key]: 'unreadable' } : want, `${name}: ${how}`);
        }
        assert.deepEqual(await all(how), { archive: 'unreadable', exports: 'unreadable', servers: 'unreadable', pc: 'unreadable', lines: true }, `all of them: ${how}`);
    }
    // an answer that is no list of rows
    assert.deepEqual((await kiosk({ answer: { affectedRows: 0 } }).ask()).checks.map((c) => c.reason), ['unreadable', 'unreadable', null, 'unreadable']);
});

test('each read is waited for at most 1.5 s', async (t) => {
    quiet(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const names = ['health_check_results', 'visitor_archives', 'audit_logs', 'hardware_samples', 'servers', 'copies', 'lines'];
    let got = null;
    kiosk({ rounds: SLOW, how: Object.fromEntries(names.map((name) => [name, 'hang'])) }).ask().then((answer) => { got = answer; });
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    // first the rounds alone, then everything else at the same time
    for (const [ms, done] of [[1499, false], [1, false], [1499, false], [1, true]]) {
        await turn();
        t.mock.timers.tick(ms);
        await turn();
        assert.equal(got !== null, done);
    }
    assert.ok(got.checks.every((c) => c.outcome === 'unknown' && c.reason === 'unreadable'));
});

test('two calls for one opening share each read, and never say more than that read covers', async () => {
    const k = kiosk({ rounds: SLOW, table: [...NORMAL, ...SLOW] });
    const first = k.ask();
    k.now = NOW + 700; // the second press comes a moment later
    const [a, b] = await Promise.all([first, k.ask()]);
    assert.deepEqual(b.checks, a.checks);
    assert.deepEqual(k.asked.sort(), ['audit_logs', 'copies', 'hardware_samples', 'health_check_results', 'health_check_results', 'lines', 'servers', 'visitor_archives']);
    // another incident, and another opening of this one, read for themselves
    k.asked.length = 0;
    await Promise.all([k.ask(['exports']), k.ask(['exports'], incident({ id: 8 })), k.ask(['exports'], incident({ opened_at: iso(at(16)) }), [{ id: 1, type: 'opened', at: iso(at(16)) }])]);
    assert.equal(k.asked.filter((name) => name === 'audit_logs').length, 3);
    // nothing is kept for a later call
    k.asked.length = 0;
    await k.ask(['exports']);
    assert.equal(k.asked.filter((name) => name === 'audit_logs').length, 1);
});

test('a question that hangs is not asked again while it is out, and its late rows are given to nobody', async (t) => {
    quiet(t);
    const k = kiosk({ how: { audit_logs: 150 }, waitMs: 40 });
    assert.deepEqual(await k.say('exports'), ['unknown', 'unreadable']);
    assert.deepEqual(await k.say('exports'), ['unknown', 'unreadable']);
    assert.equal(k.asked.filter((name) => name === 'audit_logs').length, 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    k.how = {};
    assert.deepEqual(await k.say('exports'), ['clear', null]);
});

test('a list that was cut never says that nothing was found, and its count is only the least there were', async () => {
    const many = (n, row) => Array.from({ length: n }, (_, i) => row(i));
    const seen = async (more, key) => { const c = await kiosk(more).one(key); return [c.outcome, c.reason, c.cut]; };
    const audit = (n, first) => ({ audit: many(n, (i) => ({ created_at: at(10) + i * 60, action: i === 0 && first ? first : 'LOGIN_SUCCESS' })) });
    assert.deepEqual(await seen(audit(MOST), 'exports'), ['clear', null, undefined], 'exactly as many as fit');
    assert.deepEqual(await seen(audit(MOST + 1), 'exports'), ['unknown', 'unreadable', undefined]);
    assert.deepEqual(await seen(audit(MOST + 1, 'DOWNLOAD_EXCEL'), 'exports'), ['lead', null, true]);
    // slow for a week, with one sample each minute
    const samples = (n) => ({ now: at(9 + n), samples: minutes(9, 8 + n) });
    assert.deepEqual([await seen(samples(MOST), 'pc'), await seen(samples(MOST + 1), 'pc')], [['clear', null, undefined], ['unknown', 'unreadable', undefined]]);
    assert.deepEqual(await seen({ archives: many(MOST + 1, () => ({ started_at: at(11), finished_at: at(12), status: 'interrupted' })) }, 'archive'), ['unknown', 'unreadable', undefined]);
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
    // the rounds from after a closed incident belong to something else
    const closed = await kiosk({ rounds, now: at(31) }).ask([], incident({ status: 'resolved', resolved_at: iso(at(25)) }));
    assert.equal(closed.serverOnly.runs[closed.serverOnly.runs.length - 1].at, at(24));
});

test('no name, address or file of a record comes along', async () => {
    const k = kiosk({
        rounds: SLOW, table: [...NORMAL, ...SLOW], audit: [{ created_at: at(12), action: 'DOWNLOAD_EXCEL', admin_username: 'mei.tan', ip_address: '10.0.0.8', target_type: 'mei@example.org' }],
        archives: [{ started_at: at(12), finished_at: at(13), status: 'done', started_by: 'mei.tan', folder: 'D:/Archive', file_name: 'visitors.zip' }]
    });
    const text = JSON.stringify(await k.ask());
    for (const word of ['mei', 'example.org', '10.0.0.8', 'Archive', 'zip', 'MySQL', 'opened_at']) assert.equal(text.includes(word), false, word);
});

test('the questions have a small pool of their own, where nothing ever waits for a connection', async (t) => {
    const put = (name, exports) => { const file = require.resolve(`../../backend/${name}`); require.cache[file] = { id: file, filename: file, loaded: true, exports }; t.after(() => { delete require.cache[file]; }); };
    const pools = [];
    const pool = { query: (sql, params, cb) => setImmediate(cb, null, []) };
    put('core/db', { sidePool: (...made) => { pools.push(made); return pool; } });
    put('features/aiops/healthRecorder', { runs: () => [], maxAgeMs: () => 11 * MIN });
    put('features/archive/visitorRunner', { ACTIVE_STATUSES: ['running'], isBusy: () => false, progressFor: () => null });
    put('features/hardware/settings', { readAlerts: () => ({ cpu: { warn: 85 }, memory: { warn: 85 } }), read: () => ({ intervalSeconds: 60, retentionDays: 30 }) });
    const { recordsFor } = require('../../backend/features/maintenance/guideRecords');
    const { checks } = await recordsFor(incident({ status: 'resolved', resolved_at: iso(at(31)) }), EVENTS);
    assert.deepEqual(checks.map((c) => c.outcome), Array(4).fill('unknown'));
    assert.equal(pools.length, 5, 'two for the rounds, then one for each table');
    for (const made of pools) assert.deepEqual(made, ['guide-records', 5, { connectTimeout: 5000, keepAliveInitialDelay: 10000, waitForConnections: false }]);
});
// <Jun Kai end>
