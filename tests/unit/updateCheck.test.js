// Owner: Role 3, Jun Kai.
// Unit tests for the Safe Update check of the installer (scripts/install/package/update-check.js): the rule that decides
// a put back, and the program itself against a small fake app (its own server, settings and database module) in a temp
// folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const { decide, readArgs, REGRESSION_EXIT, HISTORY_FILE, PUTBACK_FILE, MAX_ENTRIES } = require('../../scripts/install/package/update-check');
const { cleanRecord, FILE_NAME: APP_PUTBACK_FILE } = require('../../backend/features/aiops/updatePutBacks');

const PROGRAM = path.join(__dirname, '..', '..', 'scripts', 'install', 'package', 'update-check.js');
const check = (states, from = '7', to = '8') => ({
    from,
    to,
    steps: {
        startScreen: { state: states[0], summary: `start screen ${states[0]}` },
        database: { state: states[1], summary: `database ${states[1]}` },
        questions: { state: states[2], summary: `questions ${states[2]}` }
    }
});

test('decide: every step works before and after the update, so it passes', () => {
    const d = decide(check(['ok', 'ok', 'ok']), check(['ok', 'ok', 'ok']));
    assert.equal(d.result, 'pass');
    assert.deepEqual(d.regressed, []);
    assert.equal(d.summary, null);
});

test('decide: a step that worked before and is down or warn after is a regression', () => {
    const down = decide(check(['ok', 'ok', 'ok']), check(['down', 'ok', 'ok']));
    assert.equal(down.result, 'regression');
    assert.deepEqual(down.regressed, ['startScreen']);
    assert.match(down.summary, /^The start screen worked before the update and failed after it \(start screen down\)$/);
    const warn = decide(check(['ok', 'ok', 'ok']), check(['ok', 'ok', 'warn']));
    assert.deepEqual(warn.regressed, ['questions']);
});

test('decide: a step that failed before the update too keeps the new version', () => {
    const d = decide(check(['ok', 'warn', 'ok']), check(['ok', 'down', 'ok']));
    assert.equal(d.result, 'kept-failing');
    assert.deepEqual(d.failing, ['database']);
    assert.deepEqual(d.regressed, []);
});

test('decide: a step the check could not run never counts as a regression', () => {
    const d = decide(check(['ok', 'ok', 'ok']), check(['ok', 'unknown', 'ok']));
    assert.equal(d.result, 'kept-failing');
    assert.deepEqual(d.failing, []);
});

test('decide: no baseline, or the baseline of another update, means nothing is compared', () => {
    assert.equal(decide(null, check(['ok', 'ok', 'ok'])).result, 'not-compared');
    const failing = decide(undefined, check(['down', 'ok', 'ok']));
    assert.equal(failing.result, 'not-compared');
    assert.deepEqual(failing.failing, ['startScreen']);
    assert.deepEqual(failing.regressed, []);
    assert.equal(decide(check(['ok', 'ok', 'ok'], '7', '8'), check(['down', 'ok', 'ok'], '7', '9')).result, 'not-compared');
    assert.equal(decide({ from: '7', to: '8' }, check(['down', 'ok', 'ok'])).result, 'not-compared');
});

test('readArgs: every option needs its value', () => {
    assert.deepEqual(readArgs(['before', '--app', 'C:/k/app', '--port', '3000']), { mode: 'before', app: 'C:/k/app', port: '3000' });
    assert.throws(() => readArgs(['before', '--app']), /unexpected argument --app/);
    assert.throws(() => readArgs(['before', 'app']), /unexpected argument app/);
});

// A fake app: backend/.env, a dotenv and a database module of its own (the check loads the app's own modules), and a
// plain http server for the start screen and the questions (no certificate file, so the check asks over http).
function fakeApp() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-check-'));
    const app = path.join(dir, 'app');
    fs.mkdirSync(path.join(app, 'backend', 'core'), { recursive: true });
    fs.mkdirSync(path.join(app, 'node_modules', 'dotenv'), { recursive: true });
    fs.writeFileSync(path.join(app, 'backend', '.env'), 'FAKE=1\n');
    fs.writeFileSync(path.join(app, 'node_modules', 'dotenv', 'index.js'), 'module.exports = { config: () => ({}) };\n');
    fs.writeFileSync(path.join(app, 'backend', 'core', 'db.js'), [
        'let token = null;',
        'const pool = { query(opts, cb) {',
        "    if (/^INSERT/.test(opts.sql)) token = opts.values[0];",
        "    if (/^SELECT/.test(opts.sql)) return setImmediate(() => cb(null, [{ token }]));",
        '    setImmediate(() => cb(null, {}));',
        '} };',
        "console.log('fake db loaded');",
        'module.exports = { pool, sidePool: () => pool };',
        ''
    ].join('\n'));
    const state = { screen: 200 };
    const server = http.createServer((req, res) => {
        if (req.url === '/feedback') { res.writeHead(301, { location: '/feedback/' }); return res.end(); }
        if (req.url === '/feedback/') { res.writeHead(state.screen, { 'content-type': 'text/html' }); return res.end('<html></html>'); }
        if (req.url === '/api/feedback/questions') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ questions: [{ id: 1 }] })); }
        res.writeHead(404);
        res.end();
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        dir, app, state, port: server.address().port, work: path.join(dir, 'update-check.json'),
        cleanup: () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
    })));
}

function run(args, env = {}) {
    return new Promise((resolve) => {
        const childEnv = { ...process.env, ...env };
        if (!env.KIOSK_INSTALL_TEST_FAIL) delete childEnv.KIOSK_INSTALL_TEST_FAIL;
        execFile(process.execPath, [PROGRAM, ...args], { env: childEnv, timeout: 60000 }, (error, stdout) => {
            resolve({ code: error ? error.code : 0, out: String(stdout) });
        });
    });
}

const checkArgs = (f, mode, to = '8') => [mode, '--app', f.app, '--port', String(f.port), '--work', f.work, '--from', '7', '--to', to];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('the program: a baseline and an update that still works pass, and the app\'s own console lines stay quiet', async () => {
    const f = await fakeApp();
    try {
        const first = await run(checkArgs(f, 'before'));
        assert.equal(first.code, 0, first.out);
        assert.match(first.out, /^ok the running version was checked: start screen ok, database ok, feedback questions ok\n$/);
        const second = await run(checkArgs(f, 'after'));
        assert.equal(second.code, 0, second.out);
        assert.doesNotMatch(second.out, /fake db loaded/);
        const work = readJson(f.work);
        assert.equal(work.decision.result, 'pass');
        assert.equal(work.before.steps.database.state, 'ok');
    } finally { f.cleanup(); }
});

test('the program: a step that worked before and fails after the retry ends with the regression code', async () => {
    const f = await fakeApp();
    try {
        assert.equal((await run(checkArgs(f, 'before'))).code, 0);
        f.state.screen = 500;
        const after = await run(checkArgs(f, 'after'));
        assert.equal(after.code, REGRESSION_EXIT, after.out);
        assert.match(after.out, /^error the start screen worked before the update and fails now: The start screen answered 500$/m);
        const work = readJson(f.work);
        assert.equal(work.decision.result, 'regression');
        assert.deepEqual(work.decision.regressed, ['startScreen']);
    } finally { f.cleanup(); }
});

test('the program: KIOSK_INSTALL_TEST_FAIL=check fails the start screen of the new version only', async () => {
    const f = await fakeApp();
    try {
        assert.equal((await run(checkArgs(f, 'before'), { KIOSK_INSTALL_TEST_FAIL: 'check' })).code, 0);
        const after = await run(checkArgs(f, 'after'), { KIOSK_INSTALL_TEST_FAIL: 'check' });
        assert.equal(after.code, REGRESSION_EXIT, after.out);
        assert.equal(readJson(f.work).after.steps.startScreen.summary, 'test failure at check (KIOSK_INSTALL_TEST_FAIL)');
    } finally { f.cleanup(); }
});

test('the program: without a baseline of this update nothing is compared and the new version stays', async () => {
    const f = await fakeApp();
    try {
        assert.equal((await run(checkArgs(f, 'before', '9'))).code, 0);
        f.state.screen = 500;
        const after = await run(checkArgs(f, 'after', '8'));
        assert.equal(after.code, 0, after.out);
        assert.match(after.out, /^note the new version stays, but start screen down/);
        assert.equal(readJson(f.work).decision.result, 'not-compared');
    } finally { f.cleanup(); }
});

test('the program: setup problems and bad arguments end as "could not run", never as a regression', async () => {
    const f = await fakeApp();
    try {
        assert.equal((await run(checkArgs(f, 'before'))).code, 0);
        fs.rmSync(path.join(f.app, 'backend', '.env'));
        const after = await run(checkArgs(f, 'after'));
        assert.equal(after.code, 0, after.out);
        assert.equal(readJson(f.work).after.steps.database.state, 'unknown');
        const bad = await run(['after', '--app', f.app]);
        assert.equal(bad.code, 1);
        assert.match(bad.out, /^note the update check could not run: missing --port, --work, --from, --to$/m);
    } finally { f.cleanup(); }
});

test('the program: note mode keeps the last updates and a record of each put back, and reads a byte order mark', async () => {
    const f = await fakeApp();
    try {
        const input = path.join(f.dir, 'update-note.json');
        const dataDir = path.join(f.app, 'backend', 'data');
        fs.writeFileSync(f.work, JSON.stringify({ from: '7', to: '8', after: check(['down', 'ok', 'ok']), decision: decide(check(['ok', 'ok', 'ok']), check(['down', 'ok', 'ok'])) }));
        fs.writeFileSync(input, '\uFEFF' + JSON.stringify({ outcome: 'put-back', from: 7, to: 8, startedMs: Date.now() - 60000, reason: 'the new version failed a visitor path step', tried: true, restored: true }));
        const putBack = await run(['note', '--app', f.app, '--work', f.work, '--input', input]);
        assert.equal(putBack.code, 0, putBack.out);
        assert.equal(fs.existsSync(f.work) || fs.existsSync(input), false, 'the work and input files are removed');
        const entry = readJson(path.join(dataDir, HISTORY_FILE)).entries[0];
        assert.equal(entry.outcome, 'put-back');
        assert.equal(entry.check, 'regression');
        assert.deepEqual(entry.steps, { startScreen: 'down', database: 'ok', questions: 'ok' });
        assert.equal(entry.from, '7');
        const record = readJson(path.join(dataDir, PUTBACK_FILE)).records[0];
        assert.ok(record.until >= record.since && record.until - record.since >= 60000);
        assert.equal(record.restored, true);
        // the app reads the record back with updatePutBacks.js, from the same file, and nothing in it is lost or changed there
        assert.equal(PUTBACK_FILE, APP_PUTBACK_FILE);
        assert.deepEqual(cleanRecord(record), record);
        assert.equal(record.check, 'regression');
        for (let i = 0; i < MAX_ENTRIES + 2; i++) {
            fs.writeFileSync(input, JSON.stringify({ outcome: 'kept', from: 8, to: 9 + i, startedMs: Date.now(), reason: null, tried: true }));
            assert.equal((await run(['note', '--app', f.app, '--work', f.work, '--input', input])).code, 0);
        }
        const entries = readJson(path.join(dataDir, HISTORY_FILE)).entries;
        assert.equal(entries.length, MAX_ENTRIES);
        assert.equal(entries[entries.length - 1].check, 'not-run');
        assert.equal(readJson(path.join(dataDir, PUTBACK_FILE)).records.length, 1, 'a kept update adds no put back record');
    } finally { f.cleanup(); }
});
// <Jun Kai end>
