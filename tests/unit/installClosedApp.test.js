// Owner: Role 3, Jun Kai.
// Unit tests for what stands between a visitor and an update: the stop sign in the place of startAll.js
// (scripts/install/package/app-closed.js).
// tests/install/power-cut.test.ps1 runs the stop sign in every state of an update. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..');
const PACKAGE = path.join(REPO, 'scripts', 'install', 'package');
const sign = require('../../scripts/install/package/app-closed');

function tempFolder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-closed-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// ---------------------------------------------------------------- the stop sign
// a closed kiosk with nothing at stake: the real start file is put away, the settings and MySQL are there, no note
function closedKiosk(t) {
    const root = tempFolder(t);
    const app = path.join(root, 'app');
    for (const dir of ['app/backend', 'data', 'mysql/bin']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(app, 'backend', '.env'), 'x');
    fs.writeFileSync(path.join(root, 'mysql', 'bin', 'mysqld.exe'), 'x');
    fs.writeFileSync(path.join(app, sign.PUT_AWAY), 'the real one');
    fs.writeFileSync(path.join(app, 'startAll.js'), 'the stop sign');
    return { root, app, note: path.join(root, 'data', sign.NOTE) };
}
// runs it until it would wait for the second time, or ends
async function runSign(app, { onWait = () => {} } = {}) {
    const seen = { said: [], boxes: [], started: [], waits: 0 };
    const stop = new Error('waits');
    const result = await sign.run(app, {
        say: (text) => seen.said.push(text),
        box: (text) => seen.boxes.push(text),
        start: (file) => seen.started.push(file),
        wait: async () => { seen.waits += 1; if (seen.waits > 2) throw stop; onWait(seen.waits); }
    }).catch((error) => { if (error !== stop) throw error; return 'waits'; });
    return { ...seen, result };
}

test('an update that was cut off with nothing at stake: the real start file comes back and the kiosk starts', async (t) => {
    const { app } = closedKiosk(t);
    const run = await runSign(app);
    assert.equal(run.result, 'started');
    assert.deepEqual(run.started, [path.join(app, 'startAll.js')]);
    assert.equal(fs.readFileSync(path.join(app, 'startAll.js'), 'utf8'), 'the real one');
    assert.equal(fs.existsSync(path.join(app, sign.PUT_AWAY)), false);
    assert.equal(run.boxes.length, 0);
});

test('a virus scanner holds the start file for a moment: the sign tries again and does not end', async (t) => {
    const { app } = closedKiosk(t);
    const real = fs.renameSync;
    let tries = 0;
    t.mock.method(fs, 'renameSync', (from, to) => { tries += 1; if (tries < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return real(from, to); });
    const run = await runSign(app);
    assert.deepEqual([run.result, tries, run.started.length, run.boxes.length], ['started', 3, 1, 0]);
    assert.equal(run.said.length, 2, 'why it waits is said once, then that it starts');
    assert.match(run.said[0], /does not let it rename startAll\.put-away\.js \(EBUSY\).*run install\.cmd of a kiosk package/);
});

test('an update that has to be taken back: nothing starts, and the reason, the build and the next step are told once', async (t) => {
    const { app, note } = closedKiosk(t);
    fs.writeFileSync(note, '\uFEFF{"from":7,"to":8}');
    const run = await runSign(app);
    assert.equal(run.result, 'waits', 'it stays open, or startup-monitor.bat would open windows for ever');
    assert.deepEqual(run.started, []);
    assert.equal(run.said.length, 1);
    assert.deepEqual(run.boxes, [run.said[0]], 'the box shows the same text and stays until somebody clicks');
    assert.match(run.said[0], /update to build 8 stopped half way/);
    assert.match(run.said[0], /No visitor can sign off until then/);
    assert.ok(run.said[0].includes(path.join(app, 'update.cmd')) && run.said[0].includes('of build 8 or newer'), run.said[0]);
    assert.equal(fs.readFileSync(path.join(app, 'startAll.js'), 'utf8'), 'the stop sign');
});

test('what cannot be read never counts as "nothing at stake"', async (t) => {
    for (const [name, harm] of [
        ['a damaged note', (k) => fs.writeFileSync(k.note, '{"to":')],
        ['a note that is a folder', (k) => fs.mkdirSync(k.note)],
        ['an uninstall that stopped, with the settings still in app', (k) => fs.mkdirSync(path.join(k.root, 'data', 'kept', 'app'), { recursive: true })],
        ['no MySQL program', (k) => fs.rmSync(path.join(k.root, 'mysql', 'bin', 'mysqld.exe'))]
    ]) {
        const kiosk = closedKiosk(t);
        harm(kiosk);
        const run = await runSign(kiosk.app);
        assert.deepEqual([run.result, run.started.length, run.boxes.length], ['waits', 0, 1], name);
        if (name.startsWith('no ')) assert.ok(run.said[0].includes('Run install.cmd of a kiosk package') && !run.said[0].includes('update.cmd'), run.said[0]);
        if (name.startsWith('an un')) assert.match(run.said[0], /settings and photos are in .*kept.*Run uninstall\.cmd again to finish it, or install\.cmd/);
    }
});

test('the sign looks again: it ends when the update is done, and starts the kiosk when the installer was closed', async (t) => {
    const done = closedKiosk(t);
    fs.writeFileSync(done.note, '{"to":8}');
    const ended = await runSign(done.app, { onWait: () => fs.renameSync(path.join(done.app, sign.PUT_AWAY), path.join(done.app, 'startAll.js')) });
    assert.deepEqual([ended.result, ended.started.length], ['open', 0], 'the installer starts the kiosk itself');
    const closed = closedKiosk(t);
    fs.writeFileSync(closed.note, '{"to":8}');
    assert.equal((await runSign(closed.app, { onWait: () => fs.rmSync(closed.note, { force: true }) })).result, 'started');
});

test('the program in the place of startAll.js looks at the disk by itself, and the real start file runs in its place', async (t) => {
    const { app, note } = closedKiosk(t);
    fs.copyFileSync(path.join(PACKAGE, 'app-closed.js'), path.join(app, 'startAll.js'));
    fs.writeFileSync(path.join(app, sign.PUT_AWAY), "console.log('the real kiosk')");
    const start = () => spawnSync(process.execPath, ['startAll.js'], { cwd: app, encoding: 'utf8', timeout: 5000, env: { ...process.env, KIOSK_NO_BOX: '1' } });
    fs.writeFileSync(note, '{"to":8}');
    const closed = start();
    assert.ok(closed.signal && closed.stdout.includes('build 8') && !closed.stdout.includes('the real kiosk'), closed.stdout);
    fs.rmSync(note);
    const open = start();
    assert.deepEqual([open.status, open.stdout.trim().split('\n').pop()], [0, 'the real kiosk'], open.stderr);
});

test('a file that Windows does not let us look at: an installer at work, and never "it is gone"', async (t) => {
    const { app, root, note } = closedKiosk(t);
    const refuse = (method, file, code) => {
        const real = fs[method];
        return t.mock.method(fs, method, (name, ...rest) => { if (name === file) throw Object.assign(new Error(code), { code }); return real(name, ...rest); });
    };
    const lock = refuse('openSync', path.join(root, 'data', sign.LOCK), 'EBUSY');
    const run = await runSign(app);
    assert.deepEqual([run.result, run.boxes, run.started], ['waits', [], []], 'no box: the kiosk starts by itself in a minute');
    assert.match(run.said[0], /being updated or removed right now/);
    lock.mock.restore();
    for (const file of [note, path.join(root, 'data', 'kept', 'app')]) {
        const held = refuse('statSync', file, 'EPERM');
        assert.equal(sign.look(app).state, 'blocked', file);
        held.mock.restore();
    }
});

test('the message box does not stand in the app folder, which the update has to rename', () => {
    let options = null;
    const child = { on() {}, unref() {} };
    sign.showBox('closed', (shell, args, given) => { options = given; return child; });
    assert.ok(options.cwd && !path.relative(process.env.SystemRoot || 'C:/Windows', options.cwd).startsWith('..'), `it starts in ${options.cwd}`);
    assert.equal(options.env.KIOSK_BOX_TEXT, 'closed');
});

test('every way to start the kiosk runs startAll.js, which the stop sign replaces', () => {
    const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
    assert.equal(JSON.parse(read('package.json')).scripts.start, 'node startAll.js');
    for (const file of ['restart-app.bat', 'startup-monitor.bat', 'scripts/install/package/app/start-kiosk.cmd']) {
        assert.match(read(file), /node startAll\.js/, file);
        assert.doesNotMatch(read(file), /node\s+\S*(server|kioskServer)\.js/i, file);
    }
});

test('every program the package scripts start from their own folder is copied into the package', () => {
    const wanted = new Set();
    for (const file of fs.readdirSync(PACKAGE).filter((name) => name.endsWith('.ps1'))) {
        for (const m of fs.readFileSync(path.join(PACKAGE, file), 'utf8').matchAll(/Join-Path \$PSScriptRoot '([\w-]+\.js)'/g)) wanted.add(m[1]);
    }
    assert.deepEqual([...wanted].sort(), ['app-closed.js', 'update-check.js']);
    const list = fs.readFileSync(path.join(REPO, 'scripts', 'install', 'build-package.js'), 'utf8').match(/for \(const f of \[([^\]]+)\]\) copyFile\([^\n]*'installer'/);
    for (const name of wanted) assert.ok(list && list[1].includes(`'${name}'`), `build-package.js copies ${name}`);
});
// <Jun Kai end>
