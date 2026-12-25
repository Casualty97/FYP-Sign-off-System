// Owner: Role 3, Jun Kai.
// Unit tests for what stands between a visitor and an update: the stop sign in the place of startAll.js
// (scripts/install/package/app-closed.js) and the program that saves and copies back what visitors saved after a backup
// (newer-sign-offs.js).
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
const signOffs = require('../../scripts/install/package/newer-sign-offs');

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
        ['no settings file', (k) => fs.rmSync(path.join(k.app, 'backend', '.env'))],
        ['no MySQL program', (k) => fs.rmSync(path.join(k.root, 'mysql', 'bin', 'mysqld.exe'))]
    ]) {
        const kiosk = closedKiosk(t);
        harm(kiosk);
        const run = await runSign(kiosk.app);
        assert.deepEqual([run.result, run.started.length, run.boxes.length], ['waits', 0, 1], name);
        // without these files an uninstall was cut off, and its repair deletes update.cmd with the app
        if (name.startsWith('no ')) assert.ok(run.said[0].includes('Run install.cmd of a kiosk package') && !run.said[0].includes('update.cmd'), run.said[0]);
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
    refuse('statSync', note, 'EPERM');
    assert.equal(sign.look(app).state, 'blocked');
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
    assert.deepEqual([...wanted].sort(), ['app-closed.js', 'newer-sign-offs.js', 'update-check.js']);
    const list = fs.readFileSync(path.join(REPO, 'scripts', 'install', 'build-package.js'), 'utf8').match(/for \(const f of \[([^\]]+)\]\) copyFile\([^\n]*'installer'/);
    for (const name of wanted) assert.ok(list && list[1].includes(`'${name}'`), `build-package.js copies ${name}`);
});

// ---------------------------------------------------------------- what visitors saved after a backup
// a small database that knows the statements of newer-sign-offs.js and nothing else
function fakeDb(tables, { failOn = null } = {}) {
    let data = structuredClone(tables);
    let saved = null;
    return {
        rows: (table) => data[table].rows,
        beginTransaction: async () => { saved = structuredClone(data); },
        commit: async () => { saved = null; },
        rollback: async () => { data = saved; },
        ended: 0,
        async end() { this.ended += 1; },
        query: async (sql, args) => {
            if (failOn && failOn(sql, args)) throw Object.assign(new Error('Duplicate entry Ann'), { code: 'ER_TEST', sql });
            const table = data[args[0]];
            if (sql.includes('information_schema.COLUMNS')) return [(table ? table.columns : []).map((name) => ({ name }))];
            if (!table) throw Object.assign(new Error('no such table'), { code: 'ER_NO_SUCH_TABLE' });
            if (sql.startsWith('SELECT COALESCE(MAX(id)')) return [[{ id: Math.max(0, ...table.rows.map((r) => r.id)) }]];
            if (sql.startsWith('SELECT * FROM')) return [table.rows.filter((r) => r.id > args[1])];
            if (sql.startsWith('SELECT COUNT(*)')) return [[{ n: table.rows.filter((r) => r.id > args[1]).length }]];
            if (sql.startsWith('INSERT INTO')) { table.rows.push(Object.fromEntries(args[1].map((name, i) => [name, args[2][i]]))); return [{}]; }
            throw new Error(`unknown statement: ${sql}`);
        }
    };
}
const before = () => ({
    users: { columns: ['id', 'name', 'created_at'], rows: [{ id: 1, name: 'Ann', created_at: '2026-12-01 09:00:00' }] },
    feedback: { columns: ['id', 'user_id', 'created_at'], rows: [{ id: 5, user_id: 1, created_at: '2026-12-01 09:00:00' }] },
    feedback_answers: { columns: ['id', 'feedback_id'], rows: [{ id: 9, feedback_id: 5 }] },
    pledge_likes: { columns: ['id', 'feedback_id', 'created_at'], rows: [] }
});
// the same database later: two more visitors, and the new version has one more column
function later() {
    const db = before();
    db.feedback.columns.push('new_column');
    db.users.rows.push({ id: 2, name: 'Cid', created_at: '2026-12-26 10:05:00' }, { id: 3, name: 'Dee', created_at: '2026-12-26 10:03:00' });
    db.feedback.rows.push({ id: 6, user_id: 2, created_at: '2026-12-26 10:05:00', new_column: 'x' }, { id: 7, user_id: 3, created_at: '2026-12-26 10:03:00', new_column: null });
    db.feedback_answers.rows.push({ id: 10, feedback_id: 6 });
    return db;
}
const run = (args, db) => signOffs.main(args, async () => db);
async function saveNewer(t, tables = later()) {
    const dir = tempFolder(t);
    const files = { since: path.join(dir, 'last.json'), out: path.join(dir, 'newer.json'), summary: path.join(dir, 'summary.json') };
    assert.equal(await run({ mode: 'last', out: files.since }, fakeDb(before())), 0);
    const db = fakeDb(tables);
    const code = await run({ mode: 'newer', ...files }, db);
    assert.equal(db.ended, 1, 'an open connection would keep the program running, and the installer waiting');
    return { code, files };
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('sign offs after the backup are counted, with the time of the first one, and saved in a file', async (t) => {
    const { code, files } = await saveNewer(t);
    assert.equal(code, signOffs.SOME);
    assert.deepEqual(readJson(files.since), { users: 1, feedback: 5, feedback_answers: 9, pledge_likes: 0 });
    const summary = readJson(files.summary);
    assert.equal(summary.text, '2 sign offs saved after the backup was made, the first on 2026-12-26 10:03:00');
    assert.equal(summary.rowCount, 5);
    assert.deepEqual(readJson(files.out).rows.users.map((r) => r.name), ['Cid', 'Dee']);
});

test('rows without a sign off are never told as "0 sign offs"', async (t) => {
    const only = before();
    only.users.rows.push({ id: 2, name: 'Cid', created_at: '2026-12-26 10:05:00' });
    const { code, files } = await saveNewer(t, only);
    assert.deepEqual([code, readJson(files.summary).text], [signOffs.SOME, '1 row(s) without a sign off saved after the backup was made, the first on 2026-12-26 10:05:00']);
});

test('nobody after the backup: exit code 0, and no file with visitors is written', async (t) => {
    const { code, files } = await saveNewer(t, before());
    assert.equal(code, 0);
    assert.equal(readJson(files.summary).rowCount, 0);
    assert.equal(fs.existsSync(files.out), false);
});

test('a table that cannot be read is never "nobody": it fails and writes nothing', async (t) => {
    const broken = later();
    delete broken.feedback_answers;
    const dir = tempFolder(t);
    fs.writeFileSync(path.join(dir, 'last.json'), JSON.stringify({ users: 1, feedback: 5, feedback_answers: 9 }));
    await assert.rejects(run({ mode: 'newer', since: path.join(dir, 'last.json'), out: path.join(dir, 'o'), summary: path.join(dir, 's') }, fakeDb(broken)), /no such table/);
    assert.deepEqual(fs.readdirSync(dir), ['last.json']);
    await assert.rejects(run({ mode: 'last', out: path.join(dir, 'l') }, fakeDb({})), /no table feedback/);
});

test('they are copied into the loaded backup with their numbers, without the column only the newer version has', async (t) => {
    const { files } = await saveNewer(t);
    const loaded = fakeDb(before());
    const said = t.mock.method(console, 'log', () => {});
    assert.equal(await run({ mode: 'add', from: files.out }, loaded), 0);
    assert.match(said.mock.calls.map((call) => call.arguments[0]).join('\n'), /^ {2}note {2}the version before has no feedback\.new_column: .* newer-sign-offs\.json$/);
    assert.deepEqual(loaded.rows('users').map((r) => r.name), ['Ann', 'Cid', 'Dee']);
    assert.deepEqual(loaded.rows('feedback').slice(1), [{ id: 6, user_id: 2, created_at: '2026-12-26 10:05:00' }, { id: 7, user_id: 3, created_at: '2026-12-26 10:03:00' }]);
    assert.equal(loaded.rows('feedback_answers').length, 2);
});

test('all or none: one row that does not fit, or a count that is wrong afterwards, leaves the backup as it was loaded', async (t) => {
    const { files } = await saveNewer(t);
    const full = fakeDb(before(), { failOn: (sql, args) => sql.startsWith('INSERT') && args[0] === 'feedback_answers' });
    await assert.rejects(run({ mode: 'add', from: files.out }, full), /Duplicate/);
    assert.deepEqual([full.rows('users').length, full.rows('feedback').length], [1, 1]);
    const other = before();
    other.users.rows.push({ id: 4, name: 'Eve' });
    const wrong = fakeDb(other);
    await assert.rejects(run({ mode: 'add', from: files.out }, wrong), /users holds 3 of 2 rows/);
    assert.deepEqual(wrong.rows('users').map((r) => r.name), ['Ann', 'Eve']);
    const binary = later();
    binary.users.rows[1].name = Buffer.from('Cid');
    const { files: odd } = await saveNewer(t, binary);
    const kept = fakeDb(before());
    await assert.rejects(run({ mode: 'add', from: odd.out }, kept), /users\.name cannot be copied/);
    assert.equal(kept.rows('users').length, 1);
});

test('the program can be the first login after MySQL was started, asks for dates and JSON as text, and tells the code of an error, never a row of a visitor', (t) => {
    const app = tempFolder(t);
    const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true }); fs.writeFileSync(path.join(app, file), text); };
    put('backend/.env', '');
    put('node_modules/dotenv/index.js', "exports.parse = () => ({ DB_PORT: '3399', DB_NAME: 'made_up' });");
    put('node_modules/mysql2/promise.js', "exports.createConnection = async (o) => { console.log(JSON.stringify([o.host, o.port, o.database, o.dateStrings, o.jsonStrings, o.allowPublicKeyRetrieval])); throw Object.assign(new Error('Duplicate entry Ann'), { code: 'ER_DUP_ENTRY' }); };");
    const run = () => spawnSync(process.execPath, [path.join(PACKAGE, 'newer-sign-offs.js'), 'last', '--app', app, '--out', path.join(app, 'last.json')], { encoding: 'utf8' });
    const out = run();
    assert.deepEqual([out.status, out.stdout.trim().split(/\s*\n\s*/)], [1, ['["127.0.0.1",3399,"made_up",true,true,true]', 'note  ER_DUP_ENTRY']]);
    put('node_modules/dotenv/index.js', "exports.parse = () => ({ DB_HOST: 'another-pc', DB_PORT: '3399', DB_NAME: 'made_up' });");
    assert.match(run().stdout, /^\["another-pc",3399,"made_up",true,true,false\]/, 'the login key is only asked from this PC');
});
// <Jun Kai end>
