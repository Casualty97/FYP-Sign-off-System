// Owner: Role 3, Jun Kai.
// Unit tests for the turns at an archive drive (backend/features/archive/silentDrive.js). Node has 4 threads for all files of the server,
// and a drive that hangs holds one for each call it owes. So here every real file call to an archive folder is counted, for every pair of
// callers: one for each drive and two together, whatever happens. Real code and files, the SQL runs on SQLite. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of ['log', 'warn', 'debug', 'error', 'info']) console[name] = () => {};
fs.fsyncSync = () => {};
// the program that reads whose a zip is holds no thread of this server. Here it cannot tell
require('node:child_process').execFile = (file, args, options, done) => { setImmediate(done, null, '{}'); return { kill() {}, unref() {} }; };
const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { until: untilIt } = require('./helpers/until');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-turns-')), at = (...names) => path.join(DIR, ...names);
const db = archiveDb(fs.mkdtempSync(path.join(os.tmpdir(), 'drive-turns-db-')));
db.exec("CREATE TABLE admin_users (id INTEGER, password_hash TEXT, is_active INTEGER); INSERT INTO admin_users VALUES (1, 'made up', 1)");
test.after(() => { db.end(); fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }); });
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { ...db, onNewPool() {} } };
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => at('data', name), DATA: at('data'), UPLOADS: at('uploads') });

const DRIVES = [at('one'), at('two'), at('three')]; // each stands for a drive of its own
const driveOf = (target) => DRIVES.find((drive) => String(target) === drive || String(target).startsWith(drive + path.sep));
const sleep = fasterClock(100); // the waits for the database, not the ones for a drive
const until = (ready) => untilIt(ready, { ms: 20000, step: () => sleep(1) });

// The drives. dead: these give no answer after `left` more calls, or only to the calls of the name `only`. out: the calls that are out just now, most: the most of them at one time
const drives = { dead: new Set(), left: 0, only: null, out: [], waiting: [], most: 0, mostOnOne: 0 };
function count(target, call, name = '') {
    const drive = driveOf(target);
    if (!drive) return call();
    drives.out.push(drive);
    drives.most = Math.max(drives.most, drives.out.length);
    drives.mostOnOne = Math.max(drives.mostOnOne, drives.out.filter((one) => one === drive).length);
    const hangs = drives.dead.has(drive) && (drives.only ? drives.only.test(name) : drives.left-- <= 0);
    const answer = hangs ? new Promise((resolve) => { drives.waiting.push(resolve); }).then(call) : call();
    return answer.finally(() => { drives.out.splice(drives.out.indexOf(drive), 1); });
}
function answerAgain() {
    drives.dead.clear();
    drives.waiting.splice(0).forEach((go) => go());
}
for (const name of ['stat', 'statfs', 'realpath', 'readlink', 'access', 'readdir', 'mkdir', 'writeFile', 'readFile', 'rm', 'rename', 'unlink', 'lstat', 'opendir', 'copyFile']) {
    const real = fs.promises[name];
    fs.promises[name] = (target, ...rest) => count(target, () => real(target, ...rest));
}
const { open } = fs.promises, opened = new Map();
fs.promises.open = async (file, ...rest) => {
    const handle = await count(file, () => open(file, ...rest));
    for (const name of ['read', 'stat', 'close']) { const real = handle[name].bind(handle); handle[name] = (...all) => count(file, () => real(...all)); }
    return handle;
};
for (const name of ['open', 'fstat', 'read', 'write', 'writev', 'fsync', 'close']) {
    const real = fs[name];
    fs[name] = (first, ...rest) => {
        const file = name === 'open' ? first : opened.get(first), done = rest.at(-1);
        if (typeof done !== 'function' || !driveOf(file)) return real(first, ...rest);
        count(file, () => new Promise((resolve) => { real(first, ...rest.slice(0, -1), (...answer) => resolve(answer)); }), name).then((answer) => {
            if (name === 'open' && !answer[0]) opened.set(answer[1], file);
            done(...answer);
        });
    };
}

const DAILY = { enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' }, OLD = new Date('2020-06-10T03:00:00Z');
const NOW = new Date(Date.UTC(2026, 11, 24, 4));
// the server after a start: every module of the archive is loaded again
function server() {
    for (const name of Object.keys(require.cache)) if (/[\\/]features[\\/](archive|maintenance)[\\/]|settingsFile\.js$/.test(name)) delete require.cache[name];
    const archive = (name) => require(`../../backend/features/archive/${name}`);
    const all = { gate: archive('silentDrive'), files: archive('visitorFiles'), settings: archive('visitorSettings'), leftFiles: archive('leftFiles'), runner: archive('visitorRunner'), router: archive('visitorRoutes'), scheduler: archive('visitorScheduler') };
    const real = all.files.driveOf;
    all.files.driveOf = (folder) => driveOf(folder) || real(folder);
    all.files.allDrives = () => DRIVES;
    all.gate.LIMITS.silentMs = 20;
    all.send = (method, url, body = {}) => new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, sessionID: 'one', session: { user: { id: 1, username: 'ben', role: 'system_admin' } }, get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: value }); } };
        all.router.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
    return all;
}
const CRITERIA = { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true };
const begin = (kiosk, folder, deleteAfter = false) => kiosk.runner.startRun({ trigger: 'manual', startedBy: 'ben', criteria: CRITERIA, deleteAfter, folder });
const idle = (kiosk) => until(() => !kiosk.runner.isBusy());
const records = () => db.rows('SELECT id FROM feedback').length;
let whole = null; // a finished archive: { bytes, row }

// drive n has a finished archive, one that failed and left its unfinished file, one that left a file nobody knows about, and one that was cut off
async function fresh(used = DRIVES) {
    for (const dir of [at('data'), at('uploads', 'photos'), ...DRIVES]) { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); fs.mkdirSync(dir, { recursive: true }); }
    db.exec('DELETE FROM visitor_archives; DELETE FROM audit_logs; DELETE FROM feedback; DELETE FROM users');
    for (const n of [1, 2]) {
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: `pledge ${n}`, metadata: '{}', created_at: OLD });
    }
    const kiosk = server();
    kiosk.settings.write({ ...kiosk.settings.DEFAULTS, folder: DRIVES[0], leaves: 'remove', automatic: { ...kiosk.settings.DEFAULTS.automatic, ...DAILY }, lostFound: { ...kiosk.settings.DEFAULTS.lostFound, enabled: false } });
    if (!whole) {
        await begin(kiosk, DRIVES[0]);
        await idle(kiosk);
        const [row] = db.rows('SELECT * FROM visitor_archives');
        assert.equal(row.status, 'saved', row.error_message);
        whole = { row, bytes: fs.readFileSync(path.join(DRIVES[0], row.file_name)) };
        return fresh(used);
    }
    used.forEach((folder) => {
        const n = DRIVES.indexOf(folder);
        const row = (id, more) => db.add('visitor_archives', { ...whole.row, id: n * 10 + id, folder, ...more });
        row(1, {});
        row(2, { status: 'failed', file_state: 'partial', file_name: 'left.zip', file_sha256: null });
        row(3, { status: 'failed', file_state: 'none', file_name: 'forgotten.zip', file_sha256: null });
        row(4, { status: 'running', stage: 'writing', file_state: 'none', file_name: 'cut.zip', file_sha256: null, finished_at: null });
        fs.writeFileSync(path.join(folder, whole.row.file_name), whole.bytes);
        for (const name of ['left', 'forgotten', 'cut']) fs.writeFileSync(path.join(folder, `${name}.zip.partial`), 'names');
    });
    Object.assign(drives, { left: 0, most: 0, mostOnOne: 0 });
    return kiosk;
}

const run = (n, action = '') => `/runs/${n * 10 + 1}${action}`;
const CALLERS = {
    'an archive': (kiosk, n) => begin(kiosk, DRIVES[n], true).then(() => idle(kiosk)),
    'the timer': (kiosk) => kiosk.scheduler.tick(NOW).then(() => idle(kiosk)),
    'a save of the settings': (kiosk, n) => kiosk.send('PUT', '/settings', { ...kiosk.settings.read(), folder: DRIVES[n], password: 'made up' }),
    'Check folder': (kiosk) => kiosk.send('POST', '/folder-check', { saved: true }),
    'the page': (kiosk) => kiosk.send('GET', '/overview'),
    'the list': (kiosk) => kiosk.send('GET', '/runs'),
    'the look after a restart': (kiosk) => kiosk.runner.ensureRecovered(),
    'the look for forgotten files': (kiosk) => kiosk.leftFiles.findForgotten(),
    'a delete by hand': (kiosk, n) => kiosk.send('DELETE', run(n, '/file'), { password: 'made up', copies: 2 }),
    'a delete of an unfinished file': (kiosk, n) => kiosk.send('DELETE', `/runs/${n * 10 + 2}/file`, { password: 'made up' }),
    'an archive that is checked again': (kiosk, n) => kiosk.send('POST', run(n, '/verify')),
    'the window before a delete': (kiosk, n) => kiosk.send('GET', run(n, '/copies')),
    'the Maintenance page': (kiosk, n) => require('../../backend/features/maintenance/archiveRoom').onProjectDrive(DRIVES[n])
};
const NAMES = Object.keys(CALLERS);

// The callers begin at the same moment, the drives give no answer from their call number `after` on, and then staff press again and again
async function together(callers, dead, after) {
    const kiosk = await fresh(DRIVES.filter((_, n) => dead.includes(n))), said = callers.map(([name, n]) => `${name} on drive ${n + 1}`).join(' and '), what = `${said}, no answer after ${after} calls`;
    dead.forEach((n) => drives.dead.add(DRIVES[n]));
    drives.left = after;
    const ask = (name, n) => Promise.resolve(CALLERS[name](kiosk, n)).catch((error) => error); // refused is an answer too
    const all = callers.map(([name, n]) => ask(name, n));
    await sleep(15);
    all.push(...['the page', 'an archive', 'the timer'].map((name) => ask(name, dead.at(-1))));
    for (let n = 0; n < 50 && !drives.waiting.length; n++) await sleep(5); // a slow PC needs longer until it asks
    await sleep(35); // now the first call is a silent one
    const later = NAMES.filter((_, n) => n % 3 === after % 3).map((name) => ask(name, dead[0]));
    await sleep(10);
    const { most, mostOnOne } = drives, held = drives.waiting.length;
    answerAgain();
    await Promise.all([...all, ...later]);
    await idle(kiosk);
    await until(() => kiosk.gate.callsOut() === 0 && !drives.out.length);
    assert.ok(mostOnOne <= 1 && most <= 2, `${what}: ${most} threads, ${mostOnOne} for one drive`);
    const { status, body } = await kiosk.send('POST', '/folder-check', { saved: true });
    assert.deepEqual([status, body.folder && body.folder.problem], [200, null], `${what}: the drive answers, so everything goes on`);
    assert.ok(records() === 2 || db.rows("SELECT id FROM visitor_archives WHERE status = 'done' AND file_name IS NOT NULL").length, `${what}: records are only deleted with a finished file`);
    return held;
}

test('one drive that hangs holds one thread, for every pair of callers', async () => {
    let held = 0, cases = 0;
    for (const [i, one] of NAMES.entries()) for (const [j, two] of NAMES.entries()) {
        if (j < i) continue;
        held += await together([[one, 0], [two, 0]], [0], [0, 1, 3, 6, 12][(i * 3 + j) % 5]) > 0;
        cases += 1;
    }
    assert.ok(held >= cases * 0.9, `the drive really held a call in ${held} of ${cases} cases`);
});

test('two or three drives that hang hold two threads, for every caller', async () => {
    let held = 0;
    for (const [i, one] of NAMES.entries()) for (const next of [1, 4, 6]) held += await together([[one, 0], [NAMES[(i + next) % NAMES.length], 1], ['the page', 0]], next === 4 ? [0, 1, 2] : [0, 1], [0, 2, 5][(i + next) % 3]) > 0;
    assert.ok(held >= NAMES.length * 3 * 0.9, `${held} cases held a call`);
});

test('while a drive hangs everybody hears it at once, and the others go on', async () => {
    const kiosk = await fresh();
    await kiosk.runner.ensureRecovered();
    drives.dead.add(DRIVES[1]);
    const first = kiosk.send('POST', run(1, '/verify'));
    await until(() => drives.waiting.length === 1);
    await sleep(25);
    for (const ask of [() => kiosk.send('POST', run(1, '/verify')), () => kiosk.send('GET', run(1, '/copies')), () => kiosk.send('DELETE', run(1, '/file'), { password: 'made up' }), () => kiosk.send('DELETE', '/runs/12/file', { password: 'made up' })]) {
        const { status, body } = await ask();
        assert.ok(status >= 409 && /still gives no answer since \d+ \w+ \d{4}, \d+:\d\d [ap]m/.test(body.error), JSON.stringify([status, body]));
    }
    assert.equal((await kiosk.send('POST', run(0, '/verify'))).body.ok, true, 'the other drive');
    assert.equal(drives.waiting.length, 1);
    answerAgain();
    assert.deepEqual([(await first).body.ok, (await kiosk.send('POST', run(1, '/verify'))).body.ok], [true, true]);
});

test('a drive that hangs in the middle of a check is not called a damaged file, and one that hangs at a delete is not called deleted', async () => {
    for (const after of [2, 4, 8, 16]) for (const sum of [whole.row.file_sha256, null]) { // null: an old row that knows no checksum
        const kiosk = await fresh();
        await kiosk.runner.ensureRecovered();
        if (!sum) db.exec('UPDATE visitor_archives SET file_sha256 = NULL');
        kiosk.gate.LIMITS.giveUpMs = 60;
        drives.dead.add(DRIVES[0]);
        drives.left = after;
        const { status, body } = await kiosk.send('POST', run(0, '/verify'));
        assert.deepEqual([status, /gave no answer for|still gives no answer since/.test(body.error), body.problems], [503, true, undefined], `${after}: ${JSON.stringify(body)}`);
        answerAgain();
        await until(() => kiosk.gate.callsOut() === 0);
        assert.equal((await kiosk.send('POST', run(0, '/verify'))).body.ok, true);
    }
});

test('a call that waits when the limit of its job is over never begins', async () => {
    const kiosk = await fresh(), { gate } = kiosk, job = { over: false }, begun = [];
    let answer;
    const first = gate.turn(DRIVES[0], () => new Promise((resolve) => { answer = resolve; }), '', {});
    const mine = gate.inJob(job, () => gate.disk.rm(path.join(DRIVES[0], 'left.zip.partial'))).catch((error) => error);
    const other = gate.inJob({}, () => gate.turn(DRIVES[0], () => { begun.push('other'); }));
    gate.end(job);
    assert.equal((await mine).late, true);
    answer();
    await Promise.all([first, other]);
    assert.deepEqual([fs.existsSync(path.join(DRIVES[0], 'left.zip.partial')), begun], [true, ['other']]);
});

test('a delete that hangs is waited for, because the drive can still do it. A question is given up after its time', async () => {
    const { gate, files, leftFiles } = await fresh(), file = path.join(DRIVES[0], 'left.zip.partial');
    gate.LIMITS.giveUpMs = 30;
    drives.dead.add(DRIVES[1]);
    const asked = await gate.disk.stat(DRIVES[1]).catch((error) => error);
    assert.deepEqual([asked.late, asked.began, /gave no answer for/.test(asked.message)], [true, true, true]);
    for (const ask of [files.pathExists, leftFiles.placeOf]) await assert.rejects(ask(DRIVES[1]), { late: true }, 'not known is not "not there"');
    answerAgain();
    drives.dead.add(DRIVES[0]);
    let told = false;
    const going = gate.disk.rm(file).then(() => { told = true; });
    await sleep(80);
    assert.deepEqual([told, fs.existsSync(file)], [false, true]);
    answerAgain();
    await going;
    assert.equal(fs.existsSync(file), false);
});

test('a slow drive that answers every call is not called silent', async () => {
    const { gate } = await fresh([]);
    Object.assign(gate.LIMITS, { quietMs: 20000, stepMs: 1000 }); // 200 ms here
    const slow = async () => { for (let i = 0; i < 10; i++) await gate.turn(DRIVES[0], () => sleep(50)); return 'saved'; };
    assert.equal(await gate.onDrive(DRIVES[0], slow).catch((error) => error.message), 'saved');
});

test('a write that hangs in the middle of the zip: no other archive starts before it has come back, also not on another drive', async () => {
    const kiosk = await fresh([]), { gate, runner } = kiosk;
    Object.assign(gate.LIMITS, { quietMs: 20000, stepMs: 1000 }); // 200 ms here
    drives.dead.add(DRIVES[0]);
    drives.only = /^writev?$/;
    await begin(kiosk, DRIVES[0], true);
    await until(() => drives.waiting.length === 1);
    await until(() => runner.stuck());
    await sleep(150);
    assert.deepEqual([drives.waiting.length, Boolean(runner.stuck())], [1, true]);
    await assert.rejects(begin(kiosk, DRIVES[1]), { status: 503 });
    answerAgain();
    drives.only = null;
    await idle(kiosk);
    assert.deepEqual([runner.stuck(), records(), fs.readdirSync(DRIVES[0]), db.rows('SELECT status, file_state FROM visitor_archives').map((row) => [row.status, row.file_state])], [null, 2, [], [['failed', 'none']]]);
    await begin(kiosk, DRIVES[1], true);
    await idle(kiosk);
    assert.equal(records(), 0);
});

test('two folders on the drive of the server: one after the other, and side by side only when the first one is silent', async () => {
    const { gate, files } = await fresh(), begun = [];
    files.driveOf = () => 'C:'; // the server runs from there too, and a folder of it can lead to a dead drive
    let answer;
    const first = gate.turn(at('one', 'a'), () => new Promise((resolve) => { answer = resolve; }));
    const second = gate.turn(at('two', 'b'), () => { begun.push('second'); });
    await new Promise(setImmediate);
    assert.deepEqual([gate.callsOut(), begun], [1, []]);
    await second;
    await until(() => gate.callsOut() === 1); // the first one is still out
    assert.deepEqual(begun, ['second']);
    answer();
    await first;
});

test('an archive that is downloaded is the file, in pieces that take their turn', async () => {
    const kiosk = await fresh(), express = require('express');
    const app = express().use((req, res, next) => { req.session = { user: { id: 1, username: 'ben', role: 'system_admin' } }; req.sessionID = 'one'; next(); }).use(kiosk.router);
    assert.equal((await kiosk.send('POST', '/unlock', { password: 'made up' })).status, 200);
    const listener = await new Promise((resolve) => { const one = app.listen(0, '127.0.0.1', () => resolve(one)); });
    try {
        const answer = await fetch(`http://127.0.0.1:${listener.address().port}${run(0, '/download')}`);
        assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.headers.get('content-length'), answer.headers.get('content-disposition')],
            [200, 'application/zip', String(whole.bytes.length), `attachment; filename=${whole.row.file_name}`]);
        assert.ok(Buffer.from(await answer.arrayBuffer()).equals(whole.bytes));
        assert.deepEqual([drives.most, opened.size > 0], [1, true]);
    } finally { listener.closeAllConnections(); listener.close(); }
});

test('no file of the archive asks a folder beside the gate', () => {
    // the gate itself, a program of its own, and files that only ask the uploads folder of the server
    const own = ['silentDrive.js', 'zipOwner.js', 'photoDelete.js', 'photoFolders.js', 'photoPlace.js', 'unusedPhotos.js', 'exportRoutes.js', 'retention.js', 'pdfText.js'];
    const folder = path.join(__dirname, '../../backend/features/archive'), found = [];
    for (const name of fs.readdirSync(folder)) {
        if (own.includes(name) || !name.endsWith('.js')) continue;
        fs.readFileSync(path.join(folder, name), 'utf8').split(/\r?\n/).forEach((line, n) => {
            const code = line.replace(/\/\/ .*$/, ''), raw = code.match(/\bfs\.(promises\.\w+|createReadStream|createWriteStream|open|read|write|stat|\w+Sync)\b|\bzip\.openZip\(|res\.(download|sendFile)\b/);
            if (raw) found.push(`${name} ${n + 1}: ${raw[0]}`);
        });
    }
    // a photo in the uploads folder, the state file of the kiosk, a photo again, and openArchive() with the reader of the gate
    assert.deepEqual(found.map((one) => one.replace(/ \d+/, '')), ['visitorFiles.js: fs.existsSync', 'visitorRunner.js: fs.existsSync', 'visitorWriter.js: fs.promises.open', 'visitorWriter.js: zip.openZip(']);
});
// <Jun Kai end>
