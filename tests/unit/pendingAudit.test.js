// Owner: Role 3, Jun Kai.
// Unit tests for the audit entries that wait on this PC while the database is down (backend/core/pendingAudit.js) and
// for core/audit.js in front of it. No database is used: fakeMysql() keeps the two tables in memory and can refuse a
// connection, never answer, or lose an answer. Every test works in a temporary folder of its own.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { setTimeout: pause } = require('timers/promises'); // real time, also in a test that stops the clock
const express = require('express');

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

const WAIT = Symbol('waits for a lock');
// What pendingAudit.js needs of MySQL and its driver. A transaction is undone when its connection closes before COMMIT
// (a new START TRANSACTION commits it), an id that another open transaction has written makes a second insert wait, and
// a pool has one place that only release() or destroy() gives back. fault(sql, values) can answer { error }, { hang }, { lost } (done, never answered)
// or { late: ms } (done after the connection was closed). silent grows each time a question gets no answer
function fakeMysql() {
    const my = { rows: [], receipts: new Map(), hasReceipts: true, connect: 'ok', connects: 0, inUse: 0, asked: [], silent: 0, fault: () => null, now: () => Date.now(), badRelease: 0 };
    const open = new Set();
    my.error = (code, sqlState = 'HY000') => Object.assign(new Error(`${code} near 'aisha.tan'`), { code, sqlState, sqlMessage: "near 'aisha.tan'", sql: "VALUES ('aisha.tan', '10.9.8.7')" });

    function execute(connection, sql, values) {
        const tx = connection.tx;
        if (sql === 'SET SESSION lock_wait_timeout = ?') return {};
        if (sql === 'START TRANSACTION') {
            if (tx) execute(connection, 'COMMIT', []);
            connection.tx = { rows: [], ids: [] };
            open.add(connection.tx);
            return {};
        }
        if (sql.startsWith('INSERT INTO audit_receipts')) {
            if (!my.hasReceipts) throw my.error('ER_NO_SUCH_TABLE', '42S02');
            if (my.receipts.has(values[0])) throw my.error('ER_DUP_ENTRY', '23000');
            if ([...open].some((other) => other !== tx && other.ids.includes(values[0]))) return WAIT;
            tx.ids.push(values[0]);
            return {};
        }
        if (sql.startsWith('INSERT INTO audit_logs')) {
            assert.match(sql, /created_at\)\s+VALUES \(\?, \?, \?, \?, \?, \?, FROM_UNIXTIME\(\?\)\)$/, 'the values go in as parameters');
            const [action, username, targetType, targetId, ip, userAgent, seconds] = values;
            tx.rows.push({ action, username, targetType, targetId, ip, userAgent, created: seconds });
            return {};
        }
        if (sql === 'COMMIT') {
            my.rows.push(...tx.rows);
            for (const id of tx.ids) my.receipts.set(id, my.now());
            open.delete(tx);
            connection.tx = null;
            return {};
        }
        if (sql.startsWith('DELETE FROM audit_receipts')) {
            if (!my.hasReceipts) throw my.error('ER_NO_SUCH_TABLE', '42S02');
            for (const [id, at] of my.receipts) if (at < my.now() - values[0] * DAY) my.receipts.delete(id);
            return {};
        }
        throw new Error(`a statement the tests do not know: ${sql}`);
    }

    function connection(giveBack) {
        const c = { tx: null, closed: false, busy: false };
        const undo = () => { open.delete(c.tx); c.tx = null; };
        c.query = (sql, values, done) => {
            my.asked.push({ sql, values });
            const fault = my.fault(sql, values) || {};
            const step = () => {
                if (c.closed && !c.busy) return;
                if (fault.hang) return void (my.silent += 1);
                let result;
                let error = fault.error;
                try { if (!error) result = execute(c, sql, values); } catch (e) { error = e; }
                if (result === WAIT || fault.lost) my.silent += 1;
                if (result === WAIT && !c.closed) return void setTimeout(step, 2);
                // a statement that was still at work when its connection closed: what is not committed is undone now
                c.busy = false;
                if (c.closed) return undo();
                if (!fault.lost && !fault.late) done(error || null, result);
            };
            if (!fault.late) return void setImmediate(step);
            c.busy = true;
            my.silent += 1;
            setTimeout(step, fault.late);
        };
        c.destroy = () => { if (c.closed) return; c.closed = true; if (!c.busy) undo(); giveBack(); };
        c.release = () => { if (c.tx || c.closed) my.badRelease += 1; giveBack(); };
        return c;
    }

    my.pool = () => {
        let used = 0;
        return {
            getConnection(done) {
                my.connects += 1;
                if (my.connect === 'throw') throw my.error('POOL_BROKE');
                if (my.connect === 'refuse') return void setImmediate(done, my.error('ECONNREFUSED'));
                if (used) return void setImmediate(done, my.error('POOL_CONNLIMIT'));
                used += 1;
                my.inUse += 1;
                const made = connection(() => { used -= 1; my.inUse -= 1; });
                if (my.connect === 'ok') return void setImmediate(done, null, made);
                my.silent += 1;
                if (my.connect === 'late') setTimeout(done, LATE, null, made);
            }
        };
    };
    return my;
}

// core/db as the tests see it: the pool of the waiting entries, and the way straight to the database
let database = fakeMysql();
const pools = [];
const straight = [];
stub('../../backend/core/db', {
    run: (sql, params, done) => {
        straight.push(params);
        const error = database.connect === 'ok' ? null : database.error('ECONNREFUSED');
        if (!error) database.rows.push({ action: params[0], straight: true });
        setImmediate(done, error);
    },
    all: (sql, params, done) => setImmediate(done, database.error('ECONNREFUSED')),
    get: (sql, params, done) => setImmediate(done, database.error('ECONNREFUSED')),
    sidePool: (...args) => { pools.push(args); return database.pool(); }
});
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
// the password reset routes run for real, on a store that answers reads only when the test says so
const reset = { reads: false };
const account = { id: 7, username: 'aisha.tan', email: 'aisha@example.com' };
const READS = {
    ensureTables: () => {}, // its tables were made while the database still answered
    findAccount: () => (reset.reads ? account : null),
    recentRequests: () => ({ count: 5, secondsSinceLast: 600 }), // as many as an account gets in an hour
    wrongCodesToday: () => 0,
    findByLink: () => ({ id: 1, admin_user_id: 7, username: account.username, email: account.email })
};
const resetStore = new Proxy({}, {
    get: (target, name) => async () => {
        if (name in READS && (reset.reads || name === 'ensureTables')) return READS[name]();
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    }
});
stub('../../backend/features/passwordReset/store', { createStore: () => resetStore, TTL_MINUTES: 15, MAX_WRONG_CODES_PER_DAY: 10 });
stub('../../backend/features/passwordReset/mailer', { ready: async () => true, sendReset: async () => ({ success: true }), sendChanged: async () => ({ success: true }) });

const pendingAudit = require('../../backend/core/pendingAudit');
const { logAudit } = require('../../backend/core/audit');
const { createPendingAudit } = pendingAudit;

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T = Date.UTC(2026, 11, 23, 4, 0, 0, 750);
const ENTRY = { action: 'AI_SETTING_OFF', username: 'aisha.tan', targetType: 'ai_settings:advisor', targetId: null, ip: '10.9.8.7', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' };
const row = (more = {}) => ({ ...ENTRY, created: Math.floor(T / 1000), ...more });
const signedIn = () => ({ ip: ENTRY.ip, headers: { 'user-agent': ENTRY.userAgent }, session: { user: { username: ENTRY.username, role: 'admin' } } });
const ANSWER = pendingAudit.LIMITS.answerMs;
const LATE = ANSWER + 1000; // an answer that comes a second after the wait for it is over
// true as soon as check() is, false after ten seconds
async function until(check) {
    const end = performance.now() + 10000;
    while (!check()) { if (performance.now() > end) return false; await pause(5); }
    return true;
}
// For tests with a database that does not answer. The clock of the waits stands still and only the test moves it on, so
// a busy PC never ends a wait too early
function stopClock(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    return {
        pass: (ms) => t.mock.timers.tick(ms),
        // one run that meets a question without an answer, and is over when the wait for it is over
        async run(s, box) {
            const before = s.my.silent;
            let over = false;
            const run = box.run().then(() => { over = true; });
            assert.equal(await until(() => s.my.silent > before), true, 'the database leaves a question without an answer');
            t.mock.timers.tick(ANSWER - 1);
            await pause(2);
            assert.equal(over, false, 'the run waits as long as it should');
            t.mock.timers.tick(1);
            await run;
        }
    };
}
const held = (code = 'EPERM', syscall = 'rename') => Object.assign(new Error(`${code}: held`), { code, syscall });
const printed = []; // every line of every test, looked at by the last one

// one folder, one database, and as many servers on them as a test makes
function setup(t, more = {}) {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pending-audit-')), 'pending');
    t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
    const s = { dir, my: fakeMysql(), clock: { at: T }, said: [] };
    const say = (kind) => (...words) => { s.said.push(`${kind}: ${words.join(' ')}`); printed.push(words.join(' ')); };
    s.my.now = () => s.clock.at;
    s.options = { dir, now: () => s.clock.at, log: { log: say('log'), warn: say('warn'), error: say('error') }, ...more };
    s.make = (extra = {}) => { const pool = s.my.pool(); return createPendingAudit({ ...s.options, pool: () => pool, ...extra }); };
    s.files = () => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
    s.put = (name, text) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), typeof text === 'string' ? text : JSON.stringify(text)); };
    return s;
}
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const nameOf = (n, at = T) => `${String(at).padStart(13, '0')}-${id(n)}.json`;
const fileOf = (n, at = T, more = {}) => ({ id: id(n), at, ...ENTRY, ...more });

// core/audit.js in front of a started server, as in backend/server.js
function started(t, more = {}) {
    const s = setup(t, more);
    delete s.options.now;
    database = s.my;
    s.my.now = () => Date.now();
    straight.length = 0;
    const pool = s.my.pool(); // of this test's own database, also for a run that is still going when the test is over
    pendingAudit.start({ everyMs: 15, pool: () => pool, ...s.options });
    t.after(() => pendingAudit.stop());
    return s;
}

// ---------------------------------------------------------------- core/audit.js and a started server
test('an entry made while the database is down reaches it once it answers again, with the time of the action', async (t) => {
    const s = started(t);
    s.my.connect = 'refuse';
    const from = Math.floor(Date.now() / 1000);
    assert.equal(logAudit(ENTRY.action, ENTRY.username, 'ai_settings', 'advisor', signedIn()), undefined);
    const to = Math.floor(Date.now() / 1000);
    const files = s.files();
    await pause(1100); // the outage lasts longer than a second, so the time of the sending is another one
    const during = s.files();
    s.my.connect = 'ok';
    await until(() => s.my.rows.length && !s.files().length);
    assert.equal(s.my.rows.length, 1, 'the entry is in the database after the outage');
    const { created, ...rest } = s.my.rows[0];
    assert.deepEqual(rest, ENTRY);
    assert.ok(created >= from && created <= to, `the time of the action (${from} to ${to}), not of the sending: ${created}`);
    assert.equal(files.length, 1, 'the file was there before logAudit came back');
    assert.deepEqual(during, files, 'the file stays while the database is down');
    assert.deepEqual([s.files(), s.my.receipts.size, straight.length], [[], 1, 0]);
});

test('the caller gets its answer before the database is asked, also when the database never answers', async (t) => {
    stopClock(t);
    for (const connect of ['ok', 'refuse', 'hang', 'throw']) {
        const s = started(t);
        await pause(5); // the run at the start of a server is over
        s.my.connect = connect;
        s.my.connects = 0;
        logAudit(ENTRY.action, ENTRY.username, null, null, signedIn());
        assert.deepEqual([s.my.connects, s.my.asked.length, s.files().length], [0, 0, 1], connect);
        assert.equal(await until(() => s.my.connects > 0), true, `${connect}: the run follows`);
        assert.equal(straight.length, 0, `${connect}: the shared pool is not used`);
        pendingAudit.stop();
    }
});

test('an entry goes in as long as its columns are, with nothing instead of a missing value', async (t) => {
    const s = started(t);
    const req = { ...signedIn(), ip: '1'.repeat(60), headers: { 'user-agent': 'u'.repeat(900) } };
    logAudit('A'.repeat(140), 'n'.repeat(140), 't'.repeat(90), 42, req);
    logAudit('SECOND', 'system', 'incident', 9, null);
    logAudit('THIRD', 'system', null, null, { headers: {}, session: { user: {} } });
    assert.equal(await until(() => s.my.rows.length === 3), true);
    const rows = Object.fromEntries(s.my.rows.map((r) => [r.action.slice(0, 6), r]));
    assert.deepEqual([rows.AAAAAA.action.length, rows.AAAAAA.username.length, rows.AAAAAA.targetType.length, rows.AAAAAA.ip.length, rows.AAAAAA.userAgent.length, rows.AAAAAA.targetId], [100, 100, 50, 45, 512, 42]);
    assert.deepEqual([rows.SECOND.targetType, rows.SECOND.targetId, rows.SECOND.ip, rows.SECOND.userAgent], ['incident', 9, 'unknown', 'unknown']);
    assert.deepEqual([rows.THIRD.targetType, rows.THIRD.ip, rows.THIRD.userAgent], [null, null, null]);
});

test('without a started server an entry goes straight to the database and nothing is written on the PC', async (t) => {
    pendingAudit.stop();
    database = fakeMysql();
    straight.length = 0;
    const there = fs.existsSync(pendingAudit.DIR);
    const writes = ['writeFileSync', 'mkdirSync', 'renameSync', 'readdirSync'].map((name) => t.mock.method(fs, name));
    logAudit(ENTRY.action, ENTRY.username, null, null, signedIn());
    assert.deepEqual(writes.map((w) => w.mock.callCount()), [0, 0, 0, 0]);
    assert.equal(straight.length, 1);
    assert.equal(fs.existsSync(pendingAudit.DIR), there);
    assert.equal(pendingAudit.counts(), null);
});

test('an entry that cannot be written on the PC goes straight to the database and is counted', async (t) => {
    const errors = t.mock.method(console, 'error', (...words) => printed.push(words.join(' ')));
    for (const [name, code, syscall] of [['readdirSync', 'EPERM', 'scandir'], ['mkdirSync', 'EACCES', 'mkdir'], ['writeFileSync', 'ENOSPC', 'write'], ['renameSync', 'EIO', 'rename']]) {
        const s = started(t);
        const broken = t.mock.method(fs, name, () => { throw held(code, syscall); });
        logAudit(ENTRY.action, ENTRY.username, null, null, signedIn());
        s.my.connect = 'refuse';
        logAudit('SECOND', ENTRY.username, null, null, signedIn());
        broken.mock.restore();
        assert.deepEqual(straight.map((p) => p[0]), [ENTRY.action, 'SECOND'], name);
        assert.deepEqual(pendingAudit.counts().notKept, { signedIn: 2, open: 0 }, name);
        assert.deepEqual(s.said.filter((line) => /not kept/.test(line)), [`warn: ⚠️ The audit entry AI_SETTING_OFF is not kept on this PC (${code}), it goes straight to the database`], `${name}: one line, not one per entry`);
        pendingAudit.stop();
    }
    await until(() => errors.mock.callCount() === 4);
    assert.deepEqual(errors.mock.calls.map((c) => c.arguments.join(' ')).slice(-1), ['Audit log failed: SECOND (ECONNREFUSED)']);
});

test('a file that was only half written is not taken for the entry', async (t) => {
    const s = started(t);
    s.my.connect = 'refuse';
    const real = fs.writeFileSync;
    const full = t.mock.method(fs, 'writeFileSync', (file, text) => { real(file, text.slice(0, 30)); throw held('ENOSPC', 'write'); });
    t.mock.method(console, 'error', (...words) => printed.push(words.join(' ')));
    logAudit(ENTRY.action, ENTRY.username, null, null, signedIn());
    full.mock.restore();
    assert.deepEqual([straight.length, pendingAudit.counts().notKept.signedIn], [1, 1], 'the disk is full, so it goes straight to the database');
});

test('switches of the AI Settings page saved during an outage all reach the audit log', async (t) => {
    const { saveRoute } = require('../../backend/features/aiSettings/saveRoute');
    const s = started(t);
    s.my.connect = 'refuse';
    const answers = [];
    const aiSettings = { save: () => ({ changed: [['advisor', false], ['reports', false], ['captions', true]] }), status: () => ({}) };
    saveRoute({ aiSettings, logAudit })({ ...signedIn(), body: {} }, { json: (body) => answers.push(body.success) });
    assert.deepEqual([answers, s.files().length], [[true], 3]);
    s.my.connect = 'ok';
    await until(() => s.my.rows.length === 3);
    assert.deepEqual(s.my.rows.map((r) => `${r.action} ${r.targetType}`).sort(), ['AI_SETTING_OFF ai_settings:advisor', 'AI_SETTING_OFF ai_settings:reports', 'AI_SETTING_ON ai_settings:captions']);
});

test('a server sends what waits as soon as it starts, then looks every minute and never keeps the program open', async (t) => {
    const s = setup(t);
    s.put(nameOf(1), fileOf(1));
    const timers = t.mock.method(globalThis, 'setInterval');
    const box = s.make();
    box.start();
    t.after(() => box.stop());
    assert.deepEqual([timers.mock.calls[0].arguments[1], timers.mock.calls[0].result.hasRef()], [MINUTE, false]);
    assert.equal(await until(() => s.my.rows.length === 1), true);
});

// ---------------------------------------------------------------- one row per entry, whatever happens in between
test('a commit that lands while its answer is lost gives one row', async (t) => {
    const clock = stopClock(t);
    for (const fault of [{ lost: true }, { late: LATE }]) {
        const s = setup(t);
        const box = s.make();
        s.put(nameOf(1), fileOf(1));
        s.my.fault = (sql) => (sql === 'COMMIT' ? fault : null);
        await clock.run(s, box);
        assert.deepEqual([s.files().length, s.my.inUse, box.counts().stopped], [1, 0, 'NO_ANSWER_IN_TIME'], 'the file stays and the connection is closed');
        s.my.fault = () => null;
        clock.pass(1000);
        assert.equal(s.my.rows.length, 1, 'the row was there already');
        await box.run();
        assert.deepEqual([s.my.rows, s.files(), s.my.inUse, box.counts().stopped], [[row()], [], 0, null]);
    }
});

test('a server that stops before the sending, or before the file is deleted, leaves one row after a restart', async (t) => {
    const s = setup(t);
    s.my.connect = 'refuse';
    const first = s.make();
    first.keep(ENTRY);
    await first.run();
    s.my.connect = 'ok';
    const [name] = s.files();
    const text = fs.readFileSync(path.join(s.dir, name), 'utf8');
    await s.make().run();
    assert.deepEqual([s.my.rows, s.files()], [[row()], []], 'the next start sends what the last one left');
    s.put(name, text); // the server stopped between the commit and the deleting of the file
    s.my.asked.length = 0;
    await s.make().run();
    assert.deepEqual([s.my.rows.length, s.files(), s.my.inUse], [1, [], 0]);
    assert.equal(s.my.asked.some((q) => q.sql.startsWith('INSERT INTO audit_logs')), false, 'its receipt answers first');
});

test('two servers that send the same entries at the same moment write each of them once', async (t) => {
    const s = setup(t);
    for (let n = 0; n < 20; n++) s.put(nameOf(n, T + n * 1000), fileOf(n, T + n * 1000));
    const [admin, kiosk] = [s.make(), s.make()];
    await Promise.all([admin.run(), kiosk.run()]);
    await Promise.all([admin.run(), kiosk.run()]);
    assert.deepEqual(s.my.rows.map((r) => r.created).sort(), Array.from({ length: 20 }, (_, n) => Math.floor(T / 1000) + n));
    assert.deepEqual([s.files(), s.my.receipts.size, s.my.inUse, s.my.badRelease], [[], 20, 0, 0]);
    assert.deepEqual(s.said, [], 'nothing of it is a fault');
    // the database is down for one run of the admin server, and the kiosk server is the one that sends the entry
    s.my.connect = 'refuse';
    s.put(nameOf(30), fileOf(30));
    await admin.run();
    s.my.connect = 'ok';
    await kiosk.run();
    await admin.run();
    assert.deepEqual([s.my.rows.length, admin.counts().stopped, s.said.length], [21, null, 1], 'the admin server does not say that it sent something');
});

test('a server that waits for the id the other one is still writing gives up in time, and one row comes out', async (t) => {
    const clock = stopClock(t);
    for (const end of ['undone', 'landed']) {
        const s = setup(t);
        s.put(nameOf(1), fileOf(1));
        let commits = 0;
        // the first server hangs in its commit, with the id locked, until its connection is closed or the commit lands
        s.my.fault = (sql) => (sql === 'COMMIT' && commits++ === 0 ? (end === 'landed' ? { late: 3 * ANSWER } : { hang: true }) : null);
        const [admin, kiosk] = [s.make({ answerMs: 2 * ANSWER }), s.make()];
        const first = admin.run();
        await until(() => s.my.silent === 1);
        await clock.run(s, kiosk);
        assert.deepEqual([s.my.rows.length, s.files().length, kiosk.counts().stopped], [0, 1, 'NO_ANSWER_IN_TIME'], end);
        clock.pass(ANSWER);
        await first;
        clock.pass(ANSWER);
        await kiosk.run();
        assert.deepEqual([s.my.rows, s.files(), s.my.inUse], [[row()], [], 0], end);
    }
});

test('entries written while a run is going all arrive, and the oldest goes first', async (t) => {
    const s = setup(t);
    const box = s.make();
    s.clock.at = T + 5000;
    box.keep({ ...ENTRY, action: 'LATER' });
    s.clock.at = T;
    box.keep({ ...ENTRY, action: 'FIRST' });
    let more = 0;
    s.my.fault = (sql) => {
        if (sql === 'COMMIT' && more < 5) { more += 1; s.clock.at = T + 9000 + more; box.keep({ ...ENTRY, action: `DURING_${more}` }); }
        return null;
    };
    await box.run();
    await until(() => !s.files().length);
    assert.deepEqual(s.my.rows.map((r) => r.action).slice(0, 2), ['FIRST', 'LATER']);
    assert.deepEqual(s.my.rows.map((r) => r.action).slice(2).sort(), [1, 2, 3, 4, 5].map((n) => `DURING_${n}`));
});

test('a database that stops answering at any step ends the run in time, and the next run gets through', async (t) => {
    const clock = stopClock(t);
    for (const step of ['SET SESSION', 'START TRANSACTION', 'INSERT INTO audit_receipts', 'INSERT INTO audit_logs', 'COMMIT']) {
        const s = setup(t);
        const box = s.make();
        s.put(nameOf(1), fileOf(1));
        s.my.fault = (sql) => (sql.startsWith(step) ? { hang: true } : null);
        await clock.run(s, box);
        assert.deepEqual([s.files().length, s.my.inUse, s.my.rows.length, box.counts().stopped], [1, 0, 0, 'NO_ANSWER_IN_TIME'], step);
        s.my.fault = () => null;
        await box.run();
        assert.deepEqual([s.my.rows, s.files(), s.my.inUse], [[row()], [], 0], step);
    }
});

test('a connection that comes after the wait is closed, so the next run gets the place of the pool', async (t) => {
    const clock = stopClock(t);
    const s = setup(t);
    const box = s.make();
    s.my.connect = 'late';
    s.put(nameOf(1), fileOf(1));
    await clock.run(s, box);
    assert.deepEqual([s.my.inUse, box.counts().stopped], [1, 'NO_ANSWER_IN_TIME'], 'the connection is still on its way');
    s.my.connect = 'ok';
    clock.pass(1000);
    await box.run();
    assert.deepEqual([s.my.rows.length, s.files(), s.my.inUse], [1, [], 0]);
});

test('an error of the database that is not about the entry keeps every file', async (t) => {
    const errors = [['ER_LOCK_WAIT_TIMEOUT', 'HY000'], ['ER_LOCK_DEADLOCK', '40001'], ['ER_NO_SUCH_TABLE', '42S02'], ['ER_DUP_ENTRY', '23000'], ['ER_RECORD_FILE_FULL', 'HY000'], ['PROTOCOL_CONNECTION_LOST', undefined]];
    for (const [code, sqlState] of errors) {
        const s = setup(t);
        const box = s.make();
        for (const n of [1, 2]) s.put(nameOf(n), fileOf(n));
        await box.run();
        assert.deepEqual([s.my.rows.splice(0).length, s.said], [2, []], 'two entries on a good day');
        s.my.receipts.clear();
        box.keep(ENTRY);
        s.my.fault = (sql) => (sql.startsWith('INSERT INTO audit_logs') ? { error: s.my.error(code, sqlState) } : null);
        await box.run();
        await box.run();
        assert.deepEqual([s.files().length, s.my.rows.length, s.my.receipts.size, s.my.inUse, box.counts().stopped, box.counts().damaged], [1, 0, 0, 0, code, 0], code);
        s.my.fault = () => null;
        await box.run();
        assert.deepEqual([s.my.rows, s.files()], [[row()], []], code);
        assert.deepEqual(s.said, [
            `warn: ⚠️ Audit entries cannot go to the database now (${code}). They wait in files on this PC and are tried again every minute`,
            'log: ✅ Audit entries that waited on this PC and are in the database now: 1'
        ], `${code}: one line when it stops and one when it gets through`);
    }
});

test('an entry the database refuses is set aside, its id is not remembered, and the others go on', async (t) => {
    for (const [code, sqlState] of [['ER_DATA_TOO_LONG', '22001'], ['ER_BAD_NULL_ERROR', '23000'], ['ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 'HY000']]) {
        const s = setup(t);
        s.put(nameOf(1), fileOf(1, T, { action: 'REFUSED' }));
        s.put(nameOf(2, T + 1000), fileOf(2, T + 1000));
        s.my.fault = (sql, values) => (values[0] === 'REFUSED' ? { error: s.my.error(code, sqlState) } : null);
        const box = s.make();
        const stuck = t.mock.method(fs, 'renameSync', () => { throw held(); });
        await box.run();
        stuck.mock.restore();
        assert.deepEqual([s.files(), s.my.rows.length, s.said, s.my.badRelease], [[nameOf(1)], 1, [], 0], `${code}: its file is held, and the other entry still goes on`);
        await box.run();
        assert.deepEqual(s.files(), [`${nameOf(1)}.damaged`], code);
        assert.deepEqual([s.my.rows, [...s.my.receipts.keys()], s.my.inUse], [[row({ created: Math.floor(T / 1000) + 1 })], [id(2)], 0], code);
        assert.deepEqual([box.counts().damaged, box.counts().waiting, box.counts().stopped], [1, 0, null]);
        assert.deepEqual(s.said, [`warn: ⚠️ A file in backend/data/pending-audit was set aside and is not sent: the database refused REFUSED (${code})`]);
    }
});

test('until the table of the ids is made the entries still arrive, with one warning', async (t) => {
    const s = setup(t);
    s.my.hasReceipts = false;
    const box = s.make();
    const stuck = t.mock.method(fs, 'unlinkSync', () => { throw held('EBUSY', 'unlink'); });
    box.keep(ENTRY);
    box.keep(ENTRY);
    await box.run();
    await box.run();
    await box.run();
    assert.deepEqual([s.my.rows.length, s.files().length], [2, 2], 'a file that cannot be deleted is not sent again every minute');
    box.keep(ENTRY);
    assert.deepEqual([s.files().length, box.counts().waiting, box.counts().oldestAt], [3, 1, new Date(T).toISOString()], 'the two are in the database, so only the new one waits');
    await box.run();
    assert.deepEqual([s.files().length, box.counts().waiting, box.counts().oldestAt], [3, 0, null]);
    stuck.mock.restore();
    await box.run();
    assert.deepEqual([s.my.rows, s.files(), s.my.inUse], [[row(), row(), row()], [], 0]);
    assert.deepEqual(s.said, ['warn: ⚠️ The table audit_receipts is missing (npm run db:migrate makes it). Until then an audit entry that is sent twice is written twice']);
    s.my.hasReceipts = true;
    box.keep(ENTRY);
    await box.run();
    assert.equal(s.my.receipts.size, 1, 'the table is used as soon as it is there, without a restart');
});

// ---------------------------------------------------------------- the files
test('any text reaches the database as it was typed', async (t) => {
    const s = setup(t);
    const box = s.make();
    const text = "O'Brien \"x\" \\ 陈美玲 நன்றி 🌱\r\n'); DROP TABLE audit_logs; -- ${x} %s ?";
    box.keep({ ...ENTRY, username: text, targetType: text, userAgent: text });
    await box.run();
    assert.deepEqual(s.my.rows, [row({ username: text, targetType: text, userAgent: text })]);
});

test('a file that is no entry is set aside and never sent, an unfinished one gets its name when it is complete', async (t) => {
    const s = setup(t);
    // one thing is wrong in each of them: what the file name says, or the kind of one value
    const values = [{ id: id(99) }, { at: T + 1 }, { action: null }, { username: { admin_username: 1 } }, { targetType: 7 }, { targetId: '5' }, { targetId: 1.5 }, { userAgent: ['x'] }, { ip: undefined }];
    const bad = ['', '{"id":', 'null', '[]', '"text"', ...values];
    bad.forEach((text, i) => s.put(nameOf(i + 2), typeof text === 'string' ? text : fileOf(i + 2, T, text)));
    s.put(`${nameOf(40, T - 2 * MINUTE)}.4711.tmp`, fileOf(40, T - 2 * MINUTE)); // the server stopped before the rename
    s.put(`${nameOf(41, T - 2 * MINUTE)}.4711.tmp`, '{"id":'); // the PC stopped while it was written
    s.put(`${nameOf(42)}.4711.tmp`, '{"id":'); // it is being written right now
    const others = ['notes.txt', 'desktop.ini', `${nameOf(50)}.bak`, 'x.json', 'x.damaged', 'x.tmp'];
    others.forEach((name) => s.put(name, 'not mine'));
    const box = s.make();
    assert.equal(box.counts().waiting, bad.length + 3);
    await box.run();
    assert.deepEqual(s.my.rows, [row({ created: Math.floor(T / 1000) - 120 })], 'only the complete one is sent');
    const setAside = [...bad.map((text, i) => nameOf(i + 2)), nameOf(41, T - 2 * MINUTE)].map((name) => `${name}.damaged`);
    assert.deepEqual(s.files(), [...setAside, ...others, `${nameOf(42)}.4711.tmp`].sort());
    assert.deepEqual([box.counts().waiting, box.counts().damaged, s.said.length], [1, bad.length + 1, bad.length + 1]);
    s.clock.at = T + 2 * MINUTE;
    await box.run();
    assert.ok(s.files().includes(`${nameOf(42)}.damaged`), 'a minute later it is not being written any more');
});

test('an entry whose file is held by another program is sent later, and only once', async (t) => {
    const s = setup(t);
    const box = s.make();
    // the program holds the new file: neither the rename nor the deleting of the unfinished file works
    const mocks = ['renameSync', 'unlinkSync'].map((name) => t.mock.method(fs, name, () => { throw held(); }));
    assert.equal(box.keep(ENTRY), true, 'the text is on the disk, so the caller must not send it as well');
    mocks.forEach((m) => m.mock.restore());
    await box.run();
    assert.deepEqual([s.my.rows.length, s.files().length, box.counts().waiting, box.counts().notKept], [0, 1, 1, { signedIn: 0, open: 0 }]);
    s.clock.at = T + 2 * MINUTE;
    const reading = t.mock.method(fs, 'readFileSync', () => { throw held('EBUSY', 'open'); });
    await box.run();
    reading.mock.restore();
    assert.deepEqual([s.my.rows.length, s.files().length, box.counts().damaged], [0, 1, 0], 'a file that cannot be opened is not a damaged one');
    await box.run();
    assert.deepEqual([s.my.rows, s.files()], [[row()], []]);
});

test('the text of an entry is on the disk before its file gets its name', (t) => {
    const s = setup(t);
    const write = t.mock.method(fs, 'writeFileSync');
    assert.equal(s.make().keep(ENTRY), true);
    assert.deepEqual(write.mock.calls.map((call) => call.arguments[2]), [{ flush: true }]);
});

test('where files can be written but not renamed or deleted, an entry arrives a minute later, and only once', async (t) => {
    const s = setup(t);
    for (const name of ['renameSync', 'unlinkSync']) t.mock.method(fs, name, () => { throw held('EPERM', name.replace('Sync', '')); });
    const box = s.make();
    assert.equal(box.keep(ENTRY), true);
    await box.run();
    assert.deepEqual([s.my.rows.length, box.counts().waiting], [0, 1], 'the other server may be writing it right now');
    s.clock.at = T + MINUTE;
    await box.run();
    assert.deepEqual([s.my.rows, box.counts().waiting], [[row()], 0]);
    await box.run();
    await s.make().run(); // after a restart the file is still there: the database knows the id
    assert.deepEqual([s.my.rows.length, s.files().length], [1, 1]);
});

test('a folder that cannot be read is told as that: nothing waits in it', async (t) => {
    const s = setup(t);
    t.mock.method(fs, 'readdirSync', () => { throw held('ENOTDIR', 'scandir'); });
    const box = s.make();
    assert.equal(box.keep(ENTRY), false);
    await box.run();
    await box.run();
    assert.deepEqual(s.said.filter((line) => !/not kept/.test(line)), ['warn: ⚠️ The folder backend/data/pending-audit cannot be read (ENOTDIR). New audit entries go straight to the database']);
});

test('a file that is held never stops the others, and a moved clock never leaves one behind', async (t) => {
    const s = setup(t);
    s.put(`${nameOf(1, T - DAY)}.1.tmp`, fileOf(1, T - DAY));
    s.put(`${nameOf(2, T - 40 * DAY)}.damaged`, 'x');
    s.put(nameOf(3, T - 2000), 'no entry');
    s.put(nameOf(4), fileOf(4));
    s.put(`${nameOf(5, T + 2 * MINUTE)}.1.tmp`, fileOf(5, T + 2 * MINUTE)); // the clock was set back since it was written
    const mocks = ['renameSync', 'unlinkSync'].map((name) => {
        const real = fs[name];
        return t.mock.method(fs, name, (file, ...rest) => { if ([1, 2, 3].some((n) => file.includes(id(n)))) throw held(); return real(file, ...rest); });
    });
    const box = s.make();
    await box.run();
    assert.deepEqual([s.my.rows.map((r) => r.created - Math.floor(T / 1000)), box.counts().stopped, s.files().length], [[-86400, 0, 120], null, 3], 'a file that can only be read is sent too');
    mocks.forEach((m) => m.mock.restore());
    await box.run();
    assert.deepEqual([s.my.rows.length, s.files()], [3, [`${nameOf(3, T - 2000)}.damaged`]]);
});

test('at most 1000 entries wait, and a stranger can take 100 of the places', async (t) => {
    const s = setup(t);
    s.my.connect = 'refuse';
    const box = s.make();
    assert.deepEqual([pendingAudit.LIMITS.waiting, pendingAudit.LIMITS.openShare], [1000, 100]);
    for (let n = 0; n < 99; n++) s.put(nameOf(n), fileOf(n));
    assert.equal(box.keep(ENTRY, { open: true }), true, 'the 100th place');
    assert.equal(box.keep(ENTRY, { open: true }), false);
    assert.equal(box.keep(ENTRY, { open: true }), false);
    assert.equal(box.keep(ENTRY), true, 'a signed in admin still has a place');
    for (let n = 101; n < 999; n++) s.put(nameOf(n), fileOf(n));
    assert.equal(box.keep(ENTRY), true, 'the 1000th place');
    assert.deepEqual([box.keep(ENTRY), box.keep(ENTRY), box.keep(ENTRY, { open: true })], [false, false, false]);
    assert.deepEqual([s.files().length, box.counts().notKept], [1000, { signedIn: 2, open: 3 }], 'strangers are counted on their own');
    await box.run();
    assert.deepEqual(s.said.filter((line) => /not kept/.test(line)).map((line) => /\((.*?)\)/.exec(line)[1]), ['100 entries wait already', '1000 entries wait already'], 'one line per kind');
    s.my.connect = 'ok';
    await box.run();
    assert.deepEqual([s.files().length, box.keep(ENTRY)], [0, true]);
    t.mock.method(fs, 'mkdirSync', () => { throw held('EACCES', 'mkdir'); });
    assert.equal(box.keep(ENTRY), false);
    assert.equal(s.said.filter((line) => /not kept/.test(line)).length, 3, 'a new line, because entries were kept in between');
});

test('set aside files stay for 30 days and the 100 newest at most, one line for each that is deleted', async (t) => {
    const s = setup(t);
    for (let n = 0; n < 103; n++) s.put(`${nameOf(n, T - DAY + n)}.damaged`, 'x');
    s.put(`${nameOf(500, T - 30 * DAY - 1)}.damaged`, 'x');
    const box = s.make();
    await box.run();
    assert.deepEqual([s.files().length, s.files()[0], s.said.length], [100, `${nameOf(3, T - DAY + 3)}.damaged`, 4]);
    s.clock.at = T + 29 * DAY + 50;
    await box.run();
    assert.deepEqual([s.files().length, s.said.length], [53, 51]);
    assert.equal(s.my.connects, 0, 'the database is not asked when nothing waits');
});

test('the counts are those of the folder, and an unread folder never counts as an empty one', async (t) => {
    const s = setup(t);
    const box = s.make();
    const none = { signedIn: 0, open: 0 };
    assert.deepEqual(box.counts(), { readable: true, waiting: 0, damaged: 0, oldestAt: null, stopped: null, notKept: none }, 'no folder yet');
    box.counts().notKept.signedIn = 9;
    assert.deepEqual(box.counts().notKept, none, 'an answer that is changed later does not change the count');
    s.my.connect = 'refuse';
    s.put(nameOf(1, T - 5000), fileOf(1, T - 5000));
    s.put(`${nameOf(2, T - 9000)}.12.tmp`, 'x');
    s.put(`${nameOf(3)}.damaged`, 'x');
    await box.run();
    assert.deepEqual(box.counts(), { readable: true, waiting: 2, damaged: 1, oldestAt: new Date(T - 9000).toISOString(), stopped: 'ECONNREFUSED', notKept: none });
    t.mock.method(fs, 'readdirSync', () => { throw held('EPERM', 'scandir'); });
    assert.deepEqual(box.counts(), { readable: false, waiting: null, damaged: null, oldestAt: null, stopped: 'ECONNREFUSED', notKept: none });
});

test('the ids are forgotten after 30 days, once a day, and never while an entry waits', async (t) => {
    const clock = stopClock(t);
    const s = setup(t);
    const box = s.make();
    const deletes = () => s.my.asked.filter((q) => q.sql.startsWith('DELETE FROM audit_receipts')).length;
    s.my.receipts.set(id(1), T - 31 * DAY).set(id(2), T - 29 * DAY);
    // the entry of the old id landed long ago, but its file could not be deleted since then
    s.put(nameOf(1, T - 31 * DAY), fileOf(1, T - 31 * DAY));
    const stuck = t.mock.method(fs, 'unlinkSync', () => { throw held('EBUSY', 'unlink'); });
    box.keep(ENTRY);
    await box.run();
    assert.deepEqual([s.my.receipts.has(id(1)), deletes(), s.my.rows.length], [true, 0, 1]);
    stuck.mock.restore();
    await box.run();
    assert.deepEqual([s.files(), s.my.rows.length], [[], 1], 'the old entry was not written again');
    box.keep(ENTRY);
    await box.run();
    assert.deepEqual([s.my.receipts.has(id(1)), s.my.receipts.has(id(2)), deletes()], [false, true, 1]);
    box.keep(ENTRY);
    await box.run();
    assert.equal(deletes(), 1, 'not again on the same day');
    s.clock.at = T + DAY;
    s.my.fault = (sql) => (sql.startsWith('DELETE') ? { hang: true } : null);
    box.keep(ENTRY);
    await clock.run(s, box);
    assert.deepEqual([deletes(), s.my.inUse, box.counts().stopped, s.said], [2, 0, null, []], 'a delete that hangs is no trouble of the entries');
});

test('nothing that goes wrong with a file or the pool gets out of the module', async (t) => {
    stopClock(t);
    const s = setup(t);
    const rejected = [];
    const onRejected = (error) => rejected.push(error);
    process.on('unhandledRejection', onRejected);
    t.after(() => process.off('unhandledRejection', onRejected));
    for (const name of ['readdirSync', 'readFileSync', 'renameSync', 'unlinkSync', 'mkdirSync', 'writeFileSync']) {
        s.put(nameOf(1), fileOf(1));
        s.put(nameOf(2), 'no entry');
        s.put(`${nameOf(3, T - DAY)}.1.tmp`, 'cut off');
        s.put(`${nameOf(4, T - 40 * DAY)}.damaged`, 'x');
        const box = s.make({ everyMs: 5 });
        const broken = t.mock.method(fs, name, () => { throw held('EPERM', 'x'); });
        box.start();
        box.keep(ENTRY);
        await box.run();
        await pause(20);
        box.stop();
        broken.mock.restore();
        await box.run();
        assert.deepEqual([s.my.inUse, box.counts().waiting], [0, 0], `${name}: the next run does the rest`);
    }
    s.my.connect = 'throw';
    const box = s.make();
    box.keep(ENTRY);
    await box.run();
    assert.deepEqual([box.counts().stopped, box.counts().waiting, rejected], ['POOL_BROKE', 1, []]);
});

// ---------------------------------------------------------------- with the real driver, on a port of this test
test('the real driver closes a connection the database never answers on, also when its first question is stuck', async (t) => {
    const mysql = require('mysql2');
    const seen = { mode: 'silent', queries: [], sockets: 0 };
    const server = mysql.createServer();
    server.on('connection', (c) => {
        seen.sockets += 1;
        c.on('error', () => {});
        c.stream.on('close', () => { seen.sockets -= 1; });
        if (seen.mode === 'silent') return; // the port opens and nothing is said
        c.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: 1, statusFlags: 2, characterSet: 45, capabilityFlags: 0xffffff });
        const asked = (sql) => { seen.queries.push(sql); if (seen.mode !== 'stuck') c.writeOk(); };
        c.on('query', asked);
        c.on('stmt_prepare', asked); // how the driver's own server names a SET
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const pool = mysql.createPool({ host: '127.0.0.1', port: server._server.address().port, user: 'x', database: 'x', connectionLimit: 1, connectTimeout: 500, waitForConnections: false });
    pool.on('connection', (c) => c.query("SET time_zone = '+00:00'")); // as in core/db.js, without a limit of its own
    t.after(() => { pool.end(() => {}); server.close(); });
    t.mock.method(console, 'error', () => {}); // the driver's server warns about the order of its packets
    const clock = stopClock(t); // the driver's own wait for a connection is on it too
    const s = setup(t);
    const box = s.make({ pool: () => pool });
    s.put(nameOf(1), fileOf(1));
    let run = box.run();
    await until(() => seen.sockets === 1);
    clock.pass(500);
    await run;
    assert.deepEqual([box.counts().stopped, s.files().length], ['ETIMEDOUT', 1]);
    assert.equal(await until(() => seen.sockets === 0), true);
    seen.mode = 'stuck';
    run = box.run();
    await until(() => seen.queries.length === 1);
    clock.pass(ANSWER);
    await run;
    assert.deepEqual([box.counts().stopped, seen.queries], ['NO_ANSWER_IN_TIME', ["SET time_zone = '+00:00'"]]);
    assert.equal(await until(() => seen.sockets === 0), true, 'no connection is left behind');
    seen.mode = 'ok';
    seen.queries.length = 0;
    await box.run();
    assert.deepEqual([box.counts().stopped, s.files()], [null, []]);
    assert.deepEqual(seen.queries.map((sql) => sql.split(' ').slice(0, 3).join(' ')), ['SET time_zone =', 'SET SESSION lock_wait_timeout', 'START TRANSACTION', 'INSERT INTO audit_receipts', 'INSERT INTO audit_logs', 'COMMIT', 'DELETE FROM audit_receipts']);
    assert.equal(seen.queries[1], 'SET SESSION lock_wait_timeout = 4');
    assert.ok(pendingAudit.LIMITS.lockSeconds * 1000 < ANSWER, 'the database gives up first, so it keeps no connection of a try');
    assert.match(seen.queries[4], new RegExp(`FROM_UNIXTIME\\(${Math.floor(T / 1000)}\\)\\)$`), 'whole seconds of the action');
});

// ---------------------------------------------------------------- people who are not signed in
test('the open password reset routes write no entry while the database is down, and few when it only reads', async (t) => {
    t.mock.method(console, 'error', () => {});
    const app = express();
    app.use(express.json());
    app.use('/reset', require('../../backend/features/passwordReset/routes').router);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    // a connection for each request: one that is kept open is closed after 5 seconds, and a busy PC can stand still for longer
    const headers = { 'content-type': 'application/json', connection: 'close' };
    const post = async (route, body) => (await fetch(`http://127.0.0.1:${server.address().port}/reset/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).status;
    const words = 'nine green bottles 9 A';
    const everything = async () => [
        await post('request', { identifier: 'aisha.tan' }), await post('verify-code', { identifier: 'aisha.tan', code: '123456' }), await post('check-link', { token: 'a'.repeat(43) }),
        await post('complete', { identifier: 'aisha.tan', code: '123456', password: words, confirm: words }), await post('complete', { token: 'a'.repeat(43), password: words, confirm: words })
    ];
    const s = started(t);
    s.my.connect = 'refuse';
    reset.reads = false;
    assert.deepEqual(await everything(), [200, 500, 500, 500, 500]);
    await pause(30);
    assert.deepEqual([s.files(), straight.length], [[], 0], 'the database is down: no entry on any of the routes');

    reset.reads = true; // it reads and does not write, for example because its disk is full
    assert.deepEqual(await everything(), [200, 500, 200, 500, 500]);
    await until(() => s.files().length === 1);
    assert.deepEqual(s.files().map((name) => JSON.parse(fs.readFileSync(path.join(s.dir, name), 'utf8')).action), ['PASSWORD_RESET_LIMITED'], 'the one entry that needs no write before it');
    for (let n = 0; n < 98; n++) s.put(nameOf(n), fileOf(n));
    assert.equal(await post('request', { identifier: 'aisha.tan' }), 200);
    await until(() => s.files().length === 100);
    assert.equal(await post('request', { identifier: 'aisha.tan' }), 200);
    await until(() => straight.length === 1);
    assert.deepEqual([s.files().length, pendingAudit.counts().notKept], [100, { signedIn: 0, open: 1 }], 'the share of requests without a sign in is used up');
    logAudit(ENTRY.action, ENTRY.username, null, null, signedIn());
    logAudit('FIX_APPROVED', 'system', 'incident', 3, null);
    assert.deepEqual([s.files().length, straight.length], [102, 1], 'an admin and the server itself still have their places');
});

// ---------------------------------------------------------------- what waits, for a page that shows what changed
const ALL = { max: 13, wanted: () => true };
const seen = { action: ENTRY.action, username: ENTRY.username, at: T - 750 };
const FOUND = { readable: true, entries: [seen], damaged: 0, unread: 0, more: false };
test('the entries of a time are read without a started server, and nothing is made or changed', (t) => {
    const s = setup(t), box = s.make();
    assert.deepEqual(box.between(T - MINUTE, T, ALL), { ...FOUND, entries: [] });
    assert.equal(fs.existsSync(s.dir), false);
    s.put(nameOf(1), fileOf(1));
    s.put(nameOf(2, T + 1000), fileOf(2, T + 1000));
    assert.deepEqual([box.between(T - 750, T, ALL), box.between(T - 749, T, ALL).entries], [FOUND, []], 'the second of the entry decides, as in the table');
    assert.deepEqual([s.files().length, s.my.connects], [2, 0]);
    pendingAudit.stop();
    assert.equal(pendingAudit.between(0, 1, ALL).readable, true);
});

test('an entry that the database has does not wait, also while its file cannot be deleted', async (t) => {
    const s = setup(t), box = s.make();
    s.put(nameOf(1), fileOf(1));
    const busy = t.mock.method(fs, 'unlinkSync', () => { throw held('EBUSY', 'unlink'); });
    await box.run();
    busy.mock.restore();
    assert.deepEqual([s.my.rows.length, s.files().length, box.between(T - MINUTE, T, ALL).entries], [1, 1, []]);
    // the other server cannot know it, and then the row of the table takes it out
    assert.deepEqual(s.make().between(T - MINUTE, T, ALL), FOUND);
});

test('a file that gets its next name or is sent while it is read is found under that name, or not at all', (t) => {
    const s = setup(t), box = s.make(), name = nameOf(1), real = fs.readFileSync;
    for (const [from, to, found] of [[`${name}.77.tmp`, name, FOUND], [name, `${name}.damaged`, FOUND], [name, null, { ...FOUND, entries: [] }]]) {
        s.put(from, fileOf(1));
        const read = t.mock.method(fs, 'readFileSync', (file, ...more) => {
            if (fs.existsSync(path.join(s.dir, from))) fs.renameSync(path.join(s.dir, from), to ? path.join(s.dir, to) : path.join(s.dir, '..', 'gone'));
            return real(file, ...more);
        });
        assert.deepEqual(box.between(T - MINUTE, T, ALL), found, `${from} to ${to}`);
        read.mock.restore();
        for (const file of s.files()) fs.rmSync(path.join(s.dir, file));
    }
});

test('a file that the other server is still writing is not called damaged, one that was left half written is', (t) => {
    const s = setup(t), box = s.make();
    s.put(`${nameOf(1)}.77.tmp`, '{"id":');
    assert.deepEqual(box.between(T - MINUTE, T, ALL), { ...FOUND, entries: [], unread: 1 });
    s.put(nameOf(2), '{"id":'); // a file with its name is never half written by a server
    assert.deepEqual(box.between(T - MINUTE, T, ALL), { ...FOUND, entries: [], unread: 1, damaged: 1 });
    fs.rmSync(path.join(s.dir, nameOf(2)));
    // a minute later, or when the clock was set back since
    for (const at of [T + MINUTE, T - MINUTE]) {
        s.clock.at = at;
        assert.deepEqual(box.between(T - MINUTE, T, ALL), { ...FOUND, entries: [], damaged: 1 });
    }
});

// ---------------------------------------------------------------- where it is switched on
test('both servers start it, with a pool of one connection that never queues, and the AI settings use it', async (t) => {
    const source = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'backend', file), 'utf8');
    for (const file of ['server.js', 'kioskServer.js']) assert.equal((source(file).match(/^ *require\('\.\/core\/pendingAudit'\)\.start\(\);/gm) || []).length, 1, file);
    assert.match(source('features/admin/routes.js'), /router\.put\('\/ai-settings', auth\.requireAuth, auth\.requireAdmin, saveRoute\(\{ aiSettings, logAudit: require\('\.\.\/\.\.\/core\/audit'\)\.logAudit \}\)\);/);
    const s = setup(t);
    database = s.my;
    s.put(nameOf(1), fileOf(1));
    await createPendingAudit(s.options).run();
    assert.deepEqual([s.my.rows.length, pools], [1, [['pending-audit', 1, { connectTimeout: 2000, waitForConnections: false }]]]);
});

test('nothing of an entry is printed except its action', () => {
    assert.ok(printed.length > 100, `the tests above printed ${printed.length} lines`);
    const values = /aisha|10\.9\.8\.7|Mozilla|ai_settings|O'Brien|VALUES/;
    assert.match("near 'aisha.tan'", values);
    assert.deepEqual(printed.filter((line) => values.test(line)), []);
});
// <Jun Kai end>
