// Owner: Role 3, Jun Kai.
// Unit tests for the test of the archive folder (backend/features/archive/folderTest.js and its routes): Ready only after a real
// write, no write for a typed path, a refused folder does not stay saved, and a drive that hangs holds nobody up. The real routes and
// files in a temp folder, the SQL runs on a small SQLite file. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

for (const name of ['log', 'warn', 'debug', 'error', 'info']) console[name] = () => {};
fs.fsyncSync = () => {}; // the many saves here need not reach the disk itself
const { archiveDb, errorOf } = require('./helpers/archiveDb');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-test-'));
const db = archiveDb(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-test-db-')));
db.exec("CREATE TABLE admin_users (id INTEGER, password_hash TEXT, is_active INTEGER); INSERT INTO admin_users VALUES (1, 'made up', 1)");
test.after(() => { db.end(); fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }); });
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { ...db, onNewPool() {} } };
const at = (...names) => path.join(DIR, ...names);
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => at('data', name), DATA: at('data'), UPLOADS: at('uploads') }); // never the data of this PC

const archive = (name) => require(`../../backend/features/archive/${name}`);
const router = archive('visitorRoutes'), runner = archive('visitorRunner'), files = archive('visitorFiles'), settings = archive('visitorSettings');
const NOTE = at('data', 'visitor-archive-folder.json'), FILE = at('data', settings.FILE_NAME);
const OLD = at('old'), NEW = at('new'), HUNG = at('hung'), PAST = at('past'), AWAY = at('away');
// each of these folders stands for a drive of its own, so D: can hang while C: is well. AWAY is not plugged in
const { driveOf } = files;
files.driveOf = (folder) => { const [first] = path.relative(DIR, folder).split(path.sep); return !first || first === '..' ? driveOf(folder) : at(first); };
const { allDrives } = files;
files.allDrives = () => [OLD, NEW, HUNG, PAST, AWAY];

function send(method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body: JSON.parse(JSON.stringify(body)), query: {}, headers: {}, ip: '127.0.0.1', connection: {}, sessionID: 'one', session: { user: { id: 1, username: 'ben', role: 'system_admin' } }, get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: JSON.parse(JSON.stringify(value)) }); } };
        router.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
const save = async (more) => { const answer = await send('PUT', '/settings', { ...settings.read(), password: 'made up', ...more }); await turns(5); return answer; }; // the audit line comes a moment after the answer
const check = (body) => send('POST', '/folder-check', body);
const lookAt = async ({ folder }) => ({ body: { folder: await archive('folderTest').look(folder) } }); // as for a saved folder: the folder itself is asked for
const page = async () => { const { status, body } = await send('GET', '/overview'); assert.equal(status, 200, body.error); return body; };
const report = async () => (await page()).folder;
const isReady = (f) => Boolean(f.saved && f.exists && f.testedAt && !f.problem);
const audits = () => db.rows('SELECT action FROM audit_logs').map((row) => row.action);
const turns = async (n = 30) => { while (n--) await new Promise(setImmediate); };
const until = async (ready) => { for (const end = Date.now() + 20000; !ready(); await turns(1)) if (Date.now() > end) throw new Error(`waited too long: ${ready}`); };
const stillWaits = async (promise) => { let waits = true; promise.finally(() => { waits = false; }); await turns(); return waits; };
const inside = (folder, target) => String(target) === folder || String(target).startsWith(folder + path.sep);
const listed = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => { const full = path.join(entry.parentPath, entry.name), { size, mtimeMs } = fs.statSync(full); return [full, size, mtimeMs]; });
const refuse = (t, folder, code) => t.mock.method(files, 'prepareFolder', async (dir) => { if (inside(folder, dir)) throw errorOf(code); return 1e12; });
const noted = () => (fs.existsSync(NOTE) ? JSON.parse(fs.readFileSync(NOTE, 'utf8')) : null);

async function fresh(folder = OLD) {
    await turns();
    fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 });
    for (const dir of [at('data'), at('uploads'), OLD, NEW, HUNG, PAST]) fs.mkdirSync(dir, { recursive: true });
    db.exec('DELETE FROM visitor_archives; DELETE FROM audit_logs; DELETE FROM feedback; DELETE FROM users');
    Object.assign(require('../../backend/core/settingsFile').open(settings.FILE_NAME).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
    settings.write({ ...settings.DEFAULTS, folder });
}
const zip = (id, folder, there = true) => {
    if (there) fs.writeFileSync(path.join(folder, `${id}.zip`), 'zip');
    db.add('visitor_archives', { id, status: 'done', stage: 'finished', started_at: '2020-01-01 00:00:00', finished_at: '2020-01-01 00:00:00', folder, file_name: `${id}.zip`, file_size: 1000, file_state: 'present' });
};
const EVERY = ['stat', 'statfs', 'realpath', 'readlink', 'access', 'readdir', 'mkdir', 'writeFile', 'readFile', 'rm'];
// drives that hang: these questions about them wait until letGo(). held() is the number of threads they would hold
let busy = 0; // real questions to the disk that are on their way
function hang(t, folders, names = EVERY) {
    const asked = [];
    let waiting = [];
    for (const name of EVERY) {
        const real = fs.promises[name];
        const ask = (...all) => { busy++; return real(...all).finally(() => { busy--; }); };
        t.mock.method(fs.promises, name, (target, ...rest) => {
            if (!names.includes(name) || !folders.some((folder) => inside(folder, target))) return ask(target, ...rest);
            asked.push(`${name} ${target}`);
            return new Promise((resolve, reject) => waiting.push((error) => (error ? reject(error) : resolve(ask(target, ...rest)))));
        });
    }
    const letGo = (error) => { const all = waiting; waiting = []; all.forEach((end) => end(error)); };
    const end = async (error) => { do { letGo(error); await turns(); } while (busy || waiting.length); t.mock.restoreAll(); }; // nothing goes on into the next test
    t.after(() => end());
    return { asked, held: () => waiting.length, letGo, end };
}
// the 5 seconds pass by hand, and only when every healthy folder has answered: a slow test PC is not a drive that hangs
function clock(t) {
    const now = performance.now.bind(performance);
    let ahead = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(performance, 'now', () => now() + ahead);
    return async (ms, justBefore = () => {}) => { do await turns(); while (busy); setImmediate(justBefore); ahead += ms; t.mock.timers.tick(ms); await turns(); };
}
const SAVING = 'The archive settings are being saved just now, so no archive was started and nothing was deleted. Try again in a few seconds.';
const ANOTHER = 'Another save of the archive settings is being tested just now, so this one was not saved. Try again in a few seconds.';
const DAILY = { ...settings.DEFAULTS.automatic, enabled: true, frequency: 'daily', enabledAt: '2020-01-01T00:00:00.000Z' };
// what the page says when the server is started again now: every module of the archive is read again
async function afterRestart() {
    const kept = { ...require.cache }, ours = (name) => /[\\/]features[\\/]archive[\\/]|settingsFile\.js$/.test(name);
    for (const name of Object.keys(kept)) if (ours(name)) delete require.cache[name];
    try { return { ...await archive('folderTest').savedReport(), run: archive('visitorSettings').forRun().problem }; } finally { for (const name of Object.keys(kept)) require.cache[name] = kept[name]; }
}
const SILENT = /did not answer within 5 seconds\. A drive that was asleep can need a moment, so try again\./;

// every question to the disk, with its name and its place. own: answers that are made up
function watch(t, own = {}) {
    const asked = [];
    for (const name of [...EVERY, 'lstat', 'open', 'opendir', 'unlink']) { const real = own[name] || fs.promises[name]; t.mock.method(fs.promises, name, (target, ...rest) => { asked.push([name, String(target)]); return real(target, ...rest); }); }
    return asked;
}

test('a typed folder never reaches the disk: only its drive is asked how much room is free, and the answer tells nothing about files', async (t) => {
    await fresh();
    fs.mkdirSync(path.join(NEW, 'there'));
    fs.writeFileSync(path.join(NEW, 'a file'), 'x');
    const before = listed(DIR), asked = watch(t), told = new Set();
    for (const name of ['there', 'a file', path.join('a file', 'below'), path.join('not', 'there'), path.join('there', '..', 'there')]) {
        const { status, body } = await check({ folder: ` ${path.join(NEW, 'x', '..')}${path.sep}${name} ` });
        assert.deepEqual([status, isReady(body.folder), body.folder.path.endsWith(name)], [200, false, true], name);
        assert.deepEqual(asked.splice(0), [['statfs', NEW]], name);
        told.add(JSON.stringify({ ...body.folder, path: '', freeBytes: body.folder.freeBytes > 0 }));
    }
    assert.equal(told.size, 1, 'one answer for a folder, a file and nothing at all');
    const { totalBytes, ...rest } = JSON.parse([...told][0]);
    assert.deepEqual([rest, totalBytes > 0], [{ path: '', isDefault: false, drive: NEW, exists: null, writable: null, willCreate: null, freeBytes: true, problem: null }, true]);
    for (const body of [{ folder: '' }, { folder: 5 }, {}]) {
        const { folder } = (await check(body)).body;
        assert.deepEqual(Object.keys(folder).sort(), ['exists', 'freeBytes', 'isDefault', 'path', 'problem', 'totalBytes', 'willCreate', 'writable'], 'nothing says that the default folder is saved or was tested');
        assert.deepEqual([folder.isDefault, folder.exists, folder.willCreate, isReady(folder)], [true, false, true, false], 'its path is known, so it is looked at');
    }
    assert.ok((await check({ folder: NEW, saved: 'yes' })).body.folder.drive, 'only a real true is the saved folder');
    assert.deepEqual([listed(DIR), audits()], [before, []]);
});

test('a typed folder on a drive that is away, that tells nothing or that hangs', async (t) => {
    await fresh();
    const words = (code) => `The drive ${AWAY} cannot be reached (${code}). Connect it and try again, or choose a folder on another drive.`;
    assert.deepEqual([(await check({ folder: path.join(AWAY, 'x') })).body.folder].map((f) => [f.problem, f.freeBytes]), [[words('ENOENT'), null]]);
    for (const code of ['ENODEV', 'ENXIO', 'EIO', 'UNKNOWN']) {
        t.mock.method(fs.promises, 'statfs', async () => { throw errorOf(code); });
        assert.equal((await check({ folder: path.join(AWAY, 'x') })).body.folder.problem, words(code), 'as the save says it');
        fs.promises.statfs.mock.restore();
    }
    const strange = watch(t);
    assert.deepEqual([(await check({ folder: at('no such drive', 'x') })).body.folder].map((f) => [f.problem, f.drive, strange]), [['Choose a folder on a drive of this PC.', null, []]], 'only a drive in the list of the server');
    t.mock.restoreAll();
    const real = fs.promises.statfs;
    t.mock.method(fs.promises, 'statfs', async (target) => { if (inside(NEW, target)) throw errorOf('EPERM'); return real(target); });
    assert.deepEqual([(await check({ folder: path.join(NEW, 'x') })).body.folder].map((f) => [f.problem, f.freeBytes, f.totalBytes, f.drive]), [[null, null, null, NEW]], 'not known is no problem: the save finds out');
    fs.promises.statfs.mock.restore();
    const drive = hang(t, [HUNG]), pass = clock(t), late = check({ folder: path.join(HUNG, 'x') });
    await until(() => drive.held());
    await pass(5100);
    assert.match((await late).body.folder.problem, SILENT);
    for (const name of ['y', 'z']) assert.match((await check({ folder: path.join(HUNG, name) })).body.folder.problem, SILENT, 'at once');
    assert.deepEqual([(await check({ folder: path.join(NEW, 'x') })).body.folder.problem, isReady((await check({ saved: true })).body.folder), drive.held()], [null, true, 1]);
    await drive.end();
});

// The two files as they run on Windows or on Linux, wherever this test runs. The disk is made up and notes each question
function kiosk(windows, bavail = 1e6) {
    const asked = [], where = windows ? path.win32 : path.posix, root = windows ? 'C:\\kiosk' : '/opt/kiosk', dir = (...names) => where.join(root, ...names);
    const promises = new Proxy({}, { get: (_, name) => async (target) => { asked.push(`${name} ${target}`); return name === 'realpath' ? target : { bavail, blocks: 2e6, bsize: 1024, isDirectory: () => true }; } });
    const own = { fs: { promises, constants: fs.constants }, path: where, '../../core/paths': { ROOT: root, DATA: dir('backend', 'data'), FRONTEND: dir('frontend'), ASSETS: dir('assets'), UPLOADS: dir('uploads') } };
    const load = (name) => {
        const file = require.resolve(`../../backend/features/archive/${name}`), theirs = require('node:module').createRequire(file), module = { exports: {} };
        new Function('require', 'module', 'process', fs.readFileSync(file, 'utf8'))((wanted) => own[wanted] || theirs(wanted), module, Object.create(process, { platform: { value: windows ? 'win32' : 'linux' } }));
        return module.exports;
    };
    own['./visitorFiles'] = load('visitorFiles');
    return { asked, ...load('folderTest') };
}

test('Windows: a typed folder on any letter works and only that drive is asked. Everything else is refused by its text', async () => {
    const { asked, lookTyped } = kiosk(true);
    const letters = Array.from({ length: 26 }, (_, n) => String.fromCharCode(65 + n));
    for (const letter of letters) for (const folder of [`${letter}:\\Archives`, `${letter.toLowerCase()}:/Archives/deep`]) {
        const { problem, drive, path: said, freeBytes, totalBytes } = await lookTyped(folder);
        assert.deepEqual([problem, drive, said, asked.splice(0), freeBytes, totalBytes], [null, `${letter}:\\`, folder, [`statfs ${letter}:\\`], 1e6 * 1024, 2e6 * 1024], folder);
    }
    for (const folder of ['D:\\', 'D:\\Visitor archives\\2026', 'D:\\a\\..\\b', 'D:\\..\\..\\b', 'D:\\Archives\\', 'D:\\Größe', 'C:\\Users\\kiosk\\Documents', 'C:\\kiosk\\backend\\data\\archives', 'C:\\kiosk 2']) {
        assert.equal((await lookTyped(folder)).problem, null, folder);
        assert.deepEqual(asked.splice(0), [`statfs ${folder[0]}:\\`], folder);
    }
    for (const folder of ['\\\\server\\share\\a', '//server/share/a', '\\/server\\share', '\\\\?\\D:\\a', '\\\\.\\D:\\a', '\\\\?\\UNC\\server\\share', 'D:', 'D:Archives', 'Archives', '..\\Archives', '\\Archives', '/Archives', 'DD:\\a', '1:\\a', 'Ä:\\a', 'file:///D:/a',
        'D:\\a:hidden', 'D:\\a\\*', 'D:\\a\0b', 'D:\\a\nb', 'D:\\NUL', 'D:\\con.txt\\a', 'D:\\a.', 'D:\\a \\b', `D:\\${'x'.repeat(256)}`, `D:\\${'x\\'.repeat(200)}`, 'C:\\kiosk', 'c:\\KIOSK\\backend', 'C:\\kiosk\\frontend\\a', 'D:\\..\\kiosk\\..\\\\?\\a', 'C:\\other\\..\\kiosk\\uploads\\a']) {
        const { problem, freeBytes, drive } = await lookTyped(folder);
        assert.deepEqual([typeof problem, freeBytes, drive, asked.splice(0)], ['string', null, null, []], folder);
    }
});

test('a full drive is no problem of a typed folder, because the folder can lead to another disk. The room is told', async () => {
    const { problem, freeBytes } = await kiosk(true, 4).lookTyped('C:\\Mount\\Big');
    assert.deepEqual([problem, freeBytes], [null, 4096]);
    assert.equal((await kiosk(true, 4).look('D:\\')).problem, 'Only 4 KB is free on the drive D:\\. An archive needs at least 50 MB.', 'the drive itself is the saved folder');
});

test('Check folder on the drive of the server answers beside a dead junction, and the words name the folder that hangs', async (t) => {
    await fresh();
    t.mock.method(files, 'driveOf', () => DIR);
    t.mock.method(files, 'allDrives', () => [DIR]);
    const drive = hang(t, [HUNG]), pass = clock(t), first = lookAt({ folder: path.join(HUNG, 'a') });
    await until(() => drive.held());
    const waits = check({ folder: path.join(NEW, 'x') });
    await pass(5100);
    await first;
    const said = `The drive of ${path.join(HUNG, 'a')} did not answer`;
    assert.ok(String((await waits).body.folder.problem).startsWith(said), 'it waited behind that folder, and its own drive was not asked');
    assert.equal((await check({ folder: path.join(NEW, 'x') })).body.folder.problem, null);
    assert.ok((await lookAt({ folder: path.join(HUNG, 'b') })).body.folder.problem.startsWith(said), 'at once');
    assert.equal(drive.held(), 1);
    await drive.end();
    t.mock.timers.reset();
    t.mock.method(files, 'driveOf', () => DIR);
    t.mock.method(files, 'allDrives', () => [DIR]);
    const all = hang(t, [DIR]), again = clock(t), late = check({ folder: path.join(NEW, 'x') });
    await until(() => all.held());
    await again(5100);
    const { problem } = (await late).body.folder;
    assert.ok(SILENT.test(problem) && problem.startsWith(`The drive of ${DIR} did not answer`), `the drive itself hangs: ${problem}`);
    assert.ok((await lookAt({ folder: OLD })).body.folder.problem.startsWith(`The drive of ${DIR} did not`), 'so all its folders wait');
    await all.end();
});

test('Linux: a typed folder works and only the root is asked. Everything else is refused by its text', async () => {
    const { asked, lookTyped } = kiosk(false);
    for (const folder of ['/', '/srv/archives', '/mnt/usb/2026/', '/srv/a/../b', '/../srv', '/srv/NUL', '/srv/a.', '/srv/a:b', '/opt/kiosk/backend/data/archives', '/opt/kiosk2']) {
        assert.equal((await lookTyped(folder)).problem, null, folder);
        assert.deepEqual(asked.splice(0), ['statfs /'], folder);
    }
    for (const folder of ['//server/share', '\\\\server\\share', 'archives', './archives', '../archives', '~/archives', 'D:\\Archives', '/srv/a\0b', `/${'x'.repeat(256)}`, `/${'x/'.repeat(201)}`, '/opt/kiosk', '/opt/kiosk/frontend/a', '/srv/../opt/kiosk/uploads/a']) {
        assert.deepEqual([typeof (await lookTyped(folder)).problem, asked.splice(0)], ['string', []], folder);
    }
    assert.deepEqual([allDrives(true).length, allDrives(true)[3], allDrives(false), allDrives()], [26, 'D:\\', ['/'], allDrives(process.platform === 'win32')]);
});

test('the preview takes no folder from the request: the free room is that of the saved one', async (t) => {
    await fresh();
    const asked = watch(t, { statfs: async () => ({ bavail: 7, blocks: 9, bsize: 1024 }) }), counted = t.mock.method(runner, 'preview'), wanted = { types: ['feedback'], feedbackBefore: '2020-01-01' };
    for (const folder of [NEW, '', at('not', 'there'), 5, null]) {
        const { status, body } = await send('POST', '/preview', { ...wanted, folder });
        assert.deepEqual([status, body.field, asked.length], [400, 'folder', 0], body.error);
    }
    assert.equal(counted.mock.callCount(), 0, 'refused before the records are counted');
    const { status, body } = await send('POST', '/preview', wanted);
    assert.deepEqual([status, body.freeBytes === 7 * 1024, asked.some(([name, target]) => name === 'statfs' && target === OLD), asked.some(([, target]) => inside(NEW, target))], [200, true, true, false], body.error);
});

test('a save says when the folder was not there and the server made it, because a look cannot say that', async (t) => {
    await fresh();
    for (const [folder, made] of [[NEW, false], [at('new', 'wrong', 'name'), true], [at('new', 'wrong', 'name'), false], [at('new', 'wrong', 'other'), true]]) {
        const { status, body } = await save({ folder });
        assert.deepEqual([status, body.folder.made], [200, made], body.error || folder);
    }
    refuse(t, OLD, 'ENOSPC');
    settings.write({ ...settings.read(), folder: at('old', 'gone') });
    const same = await save({ leaves: 'remove' });
    assert.deepEqual([same.status, same.body.folder.made, same.body.folder.testedNow], [200, false, false], 'nothing was made');
    t.mock.restoreAll();
    const real = fs.promises.statfs;
    t.mock.method(fs.promises, 'statfs', async (target) => ({ ...await real(target), bavail: 1, bsize: 1 }));
    assert.deepEqual([(await save({ leaves: 'keep' })).body.folder].map((f) => [f.made, f.testedNow, f.problem.includes('Only 1 KB is free')]), [[true, false, true]], 'made, and the drive is full');
});

test('a path that its own text rules out is never asked, so no server in the network is contacted', async (t) => {
    await fresh();
    const drive = hang(t, ['\\\\server', '//server', path.resolve('//server'), 'relative', path.resolve('relative')]);
    for (const folder of ['\\\\server\\share', '//server/share', 'relative']) {
        assert.ok((await check({ folder })).body.folder.problem, folder);
        assert.equal((await save({ folder })).status, 400, folder);
        assert.equal((await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2020-01-01', folder, password: 'made up' })).status, 400, folder);
    }
    assert.deepEqual(drive.asked, []);
});

test('a save tests the folder with a real file and deletes it. Ready with the time survives a restart', async () => {
    await fresh();
    assert.deepEqual([(await report()).testedAt, isReady(await report())], [null, false], 'never tested');
    const from = Date.now();
    const { status, body } = await save({ folder: NEW });
    assert.deepEqual([status, body.settings.folder, body.folder.path, body.folder.problem, isReady(body.folder)], [200, NEW, NEW, null, true], body.error);
    assert.ok(Date.parse(body.folder.testedAt) >= from && Date.parse(body.folder.testedAt) <= Date.now());
    assert.deepEqual([fs.readdirSync(NEW), audits()], [[], ['VISITOR_ARCHIVE_SETTINGS']]);
    assert.deepEqual(noted(), { folder: NEW, at: body.folder.testedAt, problem: null, pc: os.hostname() });
    const name = require.resolve('../../backend/features/archive/folderTest'), running = require.cache[name];
    delete require.cache[name];
    try { assert.equal((await require(name).savedReport()).testedAt, body.folder.testedAt, 'read again from the disk'); } finally { require.cache[name] = running; }
    const made = await save({ folder: at('made', 'now') });
    assert.deepEqual([isReady(made.body.folder), fs.readdirSync(at('made', 'now'))], [true, []], 'a folder that is not there yet is made');
    assert.equal((await save({ folder: `${OLD}${path.sep}` })).body.folder.path, `${OLD}${path.sep}`, 'the path as it was saved, the page compares it');
});

test('a save writes the settings first and tests the folder that is saved now. No other file gets the path', async (t) => {
    await fresh();
    const real = files.prepareFolder, during = [], renamed = [], rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => { renamed.push(to); return rename(from, to); });
    t.mock.method(files, 'prepareFolder', (dir) => { during.push([dir, JSON.parse(fs.readFileSync(FILE, 'utf8')).folder, noted(), audits(), renamed.splice(0)]); return real(dir); });
    const { status, body } = await save({ folder: NEW });
    assert.deepEqual([status, during], [200, [[NEW, NEW, null, [], [FILE]]]], body.error);
    assert.deepEqual([renamed, noted().folder, audits()], [[NOTE], NEW, ['VISITOR_ARCHIVE_SETTINGS']]);
    const own = await check({ saved: true, folder: HUNG });
    assert.deepEqual([own.body.folder.path, own.body.folder.saved, during.at(-1)[0]], [NEW, true, NEW], 'Check folder takes the saved one too');
});

test('a new folder that refuses is not saved: the settings, the old Ready and the archive files stay as they were', async (t) => {
    await fresh();
    zip(1, OLD);
    const { testedAt } = (await check({ saved: true })).body.folder;
    const bytes = fs.readFileSync(FILE);
    const said = { EACCES: 'not allowed to write, read and delete', EPERM: 'not allowed to write, read and delete', EROFS: 'not allowed to write, read and delete', ENOSPC: 'is full', EEXIST: 'leads to a file', ENOTDIR: 'leads to a file', ENOENT: 'cannot be reached', ENODEV: 'cannot be reached', ENXIO: 'cannot be reached', EIO: 'cannot be reached', UNKNOWN: 'cannot be reached', EBUSY: 'something went wrong' };
    for (const [code, words] of Object.entries(said)) {
        refuse(t, NEW, code);
        const { status, body } = await save({ folder: NEW, leaves: 'remove', keepFiles: { amount: 1, unit: 'years' } });
        assert.deepEqual([status, body.success, body.field], [400, false, 'folder'], code);
        for (const part of [NEW, words, `(${code})`, 'another', `Nothing was saved, so the archive folder is still ${OLD}.`]) assert.ok(body.error.includes(part), `${code}: ${body.error}`);
        t.mock.restoreAll();
    }
    await turns();
    assert.deepEqual([fs.readFileSync(FILE).equals(bytes), fs.readdirSync(OLD), audits()], [true, ['1.zip'], []]);
    const now = await report();
    assert.deepEqual([now.path, now.testedAt, isReady(now)], [OLD, testedAt, true]);
});

test('a folder that says it can be written to and refuses each new file, as on Windows, is refused', async (t) => {
    await fresh('');
    const real = fs.promises.writeFile;
    t.mock.method(fs.promises, 'writeFile', async (target, ...rest) => { if (inside(NEW, target)) throw errorOf('EPERM'); return real(target, ...rest); });
    const look = (await lookAt({ folder: NEW })).body.folder;
    assert.deepEqual([look.writable, look.problem], [true, null], 'a look cannot see it');
    const { status, body } = await save({ folder: NEW });
    assert.equal(status, 400);
    assert.ok(body.error.endsWith(`the archive folder is still the default folder (${at('data', 'archives')}).`), body.error);
});

test('a folder with archive files that was moved away is not made again, so its files are not written off', async (t) => {
    await fresh();
    zip(1, OLD);
    visitor();
    const keepFiles = { amount: 1, unit: 'years' };
    for (const folder of [OLD, path.join(OLD, 'inside')]) {
        fs.renameSync(OLD, at('away'));
        const words = /old is not there any more, and it held archive files\. Connect its drive or put the folder back/;
        if (folder === OLD) assert.match((await check({ saved: true })).body.folder.problem, words);
        const { status, body } = await save({ folder, keepFiles });
        if (folder === OLD) assert.deepEqual([status, body.folder.failed, words.test(body.folder.problem)], [200, true, true]);
        else assert.deepEqual([status, words.test(body.error)], [400, true]);
        settings.write({ ...settings.read(), folder });
        const archived = await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: false, password: 'made up' });
        settings.write({ ...settings.read(), folder: OLD });
        if (archived.status === 202) await idle();
        assert.deepEqual([archived.body.runId ? (await runner.getRunRow(archived.body.runId)).status : 'refused', String(archived.body.error).startsWith(`${OLD} is not there any more`)], ['refused', true], 'an archive does not make it either');
        await runner.expireFiles(keepFiles);
        assert.deepEqual([fs.existsSync(OLD), db.rows('SELECT file_state FROM visitor_archives')[0].file_state], [false, 'present']);
        fs.renameSync(at('away'), OLD);
    }
    assert.equal(isReady((await check({ saved: true })).body.folder), true, 'the folder is back');
    db.exec("UPDATE visitor_archives SET file_state = 'deleted'");
    fs.rmSync(OLD, { recursive: true });
    assert.equal(isReady((await check({ saved: true })).body.folder), true, 'a folder without archive files is made again');
});

test('while the database is away the same folder does not stop the other settings, and Check folder says why', async (t) => {
    await fresh();
    const { testedAt } = (await check({ saved: true })).body.folder;
    const real = db.pool.promise;
    t.mock.method(db.pool, 'promise', () => { const pool = real.call(db.pool); return { ...pool, query: async (sql, ...rest) => { if (/DISTINCT folder/.test(sql.sql || sql)) throw errorOf('ECONNREFUSED'); return pool.query(sql, ...rest); } }; });
    const words = 'The folder could not be tested, because the database did not answer. Try again in a minute.';
    assert.equal((await check({ saved: true })).body.folder.problem, words);
    const { status, body } = await save({ includePhotos: false });
    assert.deepEqual([status, settings.read().includePhotos, body.folder.testedNow, body.folder.testedAt, body.folder.notTested], [200, false, false, testedAt, words], body.error);
    assert.equal((await save({ folder: NEW })).body.error, `${words} Nothing was saved, so the archive folder is still ${OLD}.`);
});

test('a test that had to wait for something else is no failed test, and no test file is claimed', async (t) => {
    await fresh();
    const { testedAt } = (await check({ saved: true })).body.folder;
    const pass = clock(t);
    let end;
    const look = t.mock.method(files, 'checkFolder', () => new Promise((resolve) => { end = resolve; }));
    const slow = page();
    await until(() => end);
    const saving = save({ includePhotos: false });
    await until(() => audits().length === 0 && look.mock.callCount() === 1);
    await pass(5100);
    look.mock.restore();
    end({ path: OLD, exists: true, problem: null, freeBytes: null, totalBytes: null });
    await slow;
    const { status, body } = await saving;
    assert.deepEqual([status, body.folder.testedNow], [200, false], body.error);
    await turns();
    assert.deepEqual([(await report()).testedAt, noted().problem], [testedAt, null], 'the last test is still the one that counts');
    assert.equal((await save({ includePhotos: true })).body.folder.testedNow, true);
});

test('the drive itself as the folder: the words name a folder on it', async (t) => {
    await fresh();
    const { root } = path.parse(DIR);
    t.mock.method(files, 'prepareFolder', async () => { throw errorOf('EPERM'); }); // as Windows does it for E:\
    assert.ok((await save({ folder: root })).body.error.includes(`Choose a folder on the drive, for example ${path.join(root, 'Archives')}.`));
});

test('a folder where no archive may be is refused, also when it is the saved one', async (t) => {
    await fresh();
    t.mock.method(files, 'folderRealProblem', async () => 'This folder leads into the app.');
    const written = t.mock.method(files, 'prepareFolder', async () => 1e12);
    for (const folder of [NEW, OLD]) assert.match((await save({ folder, leaves: 'remove' })).body.error, /^This folder leads into the app\. Nothing was saved/);
    assert.deepEqual([written.mock.callCount(), settings.read().leaves, noted()], [0, 'keep', null]);
});

test('the saved folder itself refuses: the other settings are saved, and the page says why', async (t) => {
    await fresh();
    zip(1, PAST);
    await check({ saved: true });
    refuse(t, OLD, 'EACCES');
    const { status, body } = await save({ includePhotos: false, keepFiles: { amount: 1, unit: 'years' } });
    assert.deepEqual([status, body.expired, body.folder.saved, body.folder.testedAt, body.folder.failed], [200, { count: 1, bytes: 1000 }, true, null, true], body.error);
    assert.deepEqual([settings.read().includePhotos, audits()[0]], [false, 'VISITOR_ARCHIVE_SETTINGS']);
    const later = await report();
    assert.match(later.problem, /^On \d+ \w+ \d{4}, .*[ap]m the server could not use the folder .*not allowed to write, read and delete files there \(EACCES\)\..*Press Check folder to test it again\.$/);
    assert.deepEqual([later.testedAt, later.failed, later.problem.includes(OLD)], [null, true, true], 'the old Ready is over');
    fs.rmSync(OLD, { recursive: true });
    fs.writeFileSync(OLD, 'a file');
    assert.deepEqual([(await report()).problem, (await report()).failed], ['This path is a file, not a folder.', undefined], 'what the look finds now counts first');
    t.mock.restoreAll();
    fs.rmSync(OLD);
    assert.equal(isReady((await check({ saved: true })).body.folder), true, 'Check folder tests the saved folder again');
});

test('less than 50 MB free is a problem for a look, a save and the page, as it is for a run', async (t) => {
    await fresh();
    let free = 4096;
    const real = fs.promises.statfs;
    t.mock.method(fs.promises, 'statfs', async (target) => ({ ...await real(target), bavail: free, bsize: 1, blocks: 1e12 }));
    const words = (folder) => `Only 4 KB is free on the drive of ${folder}. An archive needs at least 50 MB.`;
    assert.equal((await lookAt({ folder: NEW })).body.folder.problem, words(NEW));
    assert.ok((await save({ folder: NEW })).body.error.startsWith(`${words(NEW)} Nothing was saved`));
    const same = await save({ leaves: 'remove' });
    assert.deepEqual([same.status, same.body.folder.problem, same.body.folder.failed, (await report()).problem], [200, words(OLD), undefined, words(OLD)]);
    free = 50 * 1024 * 1024;
    assert.equal(isReady(await report()), true, 'the write itself worked');
});

test('a note counts only for this folder, this PC and a time that has come. Any other one is Not tested yet and never an error', async () => {
    await fresh();
    const good = { folder: OLD, at: new Date(Date.now() - 1000).toISOString(), problem: null, pc: os.hostname() };
    const answer = async (note) => { fs.writeFileSync(NOTE, typeof note === 'string' ? note : JSON.stringify(note)); const { testedAt, problem, exists } = await report(); return [testedAt, problem, exists]; };
    assert.deepEqual(await answer(good), [good.at, null, true]);
    assert.deepEqual(await answer({ ...good, next: NEW }), [good.at, null, true], 'a save that was refused later');
    const { pc, ...noPc } = good;
    for (const note of [{ ...good, pc: `${pc}2` }, noPc, { ...good, folder: NEW }, { ...good, at: new Date(Date.now() + 60000).toISOString() }, { ...good, at: 'soon' }, { ...good, at: null }, { ...good, at: [] }, { ...good, problem: 7 },
        { folder: OLD, at: good.at, pc }, '{"folder":', '', 'null', '[]', '"text"', '5']) assert.deepEqual(await answer(note), [null, null, true], JSON.stringify(note));
    fs.writeFileSync(NOTE, '{"folder":');
    assert.equal(isReady((await save({ folder: NEW })).body.folder), true, 'a damaged note stops no save');
    fs.rmSync(NOTE);
    fs.mkdirSync(NOTE);
    assert.equal((await report()).testedAt, null, 'not even a file');
});

test('a note that cannot be written stops nothing, and an older Ready does not outlive it', async (t) => {
    await fresh();
    assert.equal(isReady((await check({ saved: true })).body.folder), true);
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => { if (to === NOTE) throw errorOf('ENOSPC'); return real(from, to); });
    refuse(t, OLD, 'EACCES');
    assert.match((await check({ saved: true })).body.folder.problem, /not allowed to write/);
    assert.match((await report()).problem, /not allowed to write/);
    const { status, body } = await save({ includePhotos: false });
    assert.deepEqual([status, settings.read().includePhotos], [200, false], body.error);
    t.mock.restoreAll();
    assert.equal(isReady((await check({ saved: true })).body.folder), true);
});

const CRITERIA = { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: false };
const run = (folder) => runner.startRun({ trigger: 'manual', startedBy: 'ben', criteria: CRITERIA, deleteAfter: false, folder });
const idle = async () => { await until(() => !runner.isBusy()); await turns(); };
const visitor = () => {
    db.add('users', { id: 1, name: 'Mei', created_at: '2020-06-10 03:00:00', last_visit: '2020-06-10 03:00:00' });
    db.add('feedback', { id: 1, user_id: 1, comment: 'a pledge', metadata: '{}', created_at: '2020-06-10 03:00:00' });
};

test('a run notes for the saved folder that it could write or not, and nothing for another folder', async (t) => {
    await fresh();
    visitor();
    await run(NEW);
    await idle();
    assert.equal(noted(), null, 'another folder that works');
    await run(OLD);
    await idle();
    const good = noted();
    assert.deepEqual([good.folder, good.problem, (await report()).testedAt, isReady(await report())], [OLD, null, good.at, true]);
    refuse(t, NEW, 'EACCES');
    await assert.rejects(run(NEW), { status: 400 });
    assert.deepEqual(noted(), good, 'another folder that refuses');
    t.mock.restoreAll();
    refuse(t, OLD, 'EACCES');
    await assert.rejects(run(undefined), { status: 400, message: 'The archive folder cannot be used (EACCES).' });
    assert.match((await report()).problem, /not allowed to write, read and delete files there \(EACCES\)/, 'the failed run at night is on the page');
});

test('a run that still waits for the old drive does not write over the note of the new folder', async (t) => {
    await fresh();
    visitor();
    let refused = null;
    t.mock.method(files, 'prepareFolder', (dir) => (dir === OLD ? new Promise((_, reject) => { refused = reject; }) : 1e12));
    const slow = run(undefined);
    await until(() => refused);
    assert.equal((await save({ folder: NEW })).status, 200);
    refused(errorOf('EIO'));
    await assert.rejects(slow, { status: 400 });
    assert.deepEqual([noted().folder, noted().problem, isReady(await report())], [NEW, null, true]);
});

test('opening the page writes nothing and makes no folder', async (t) => {
    await fresh('');
    await page();
    assert.deepEqual([fs.existsSync(NOTE), fs.existsSync(at('data', 'archives'))], [false, false]);
    const before = listed(DIR), wrote = [];
    for (const name of ['mkdir', 'writeFile', 'rm']) t.mock.method(fs.promises, name, async () => { wrote.push(name); });
    for (const name of ['writeFileSync', 'renameSync', 'mkdirSync', 'unlinkSync']) t.mock.method(fs, name, () => { wrote.push(name); });
    zip(1, at('not', 'there'), false);
    for (let n = 0; n < 3; n++) assert.deepEqual([(await report()).saved, (await page()).totals.missing], [true, 1]);
    t.mock.restoreAll();
    assert.deepEqual([wrote, listed(DIR)], [[], before]);
});

test('a settings file that cannot be used: no test, and nothing is written', async (t) => {
    await fresh();
    fs.writeFileSync(FILE, '{"cut');
    const prepared = t.mock.method(files, 'prepareFolder', async () => 1e12);
    const { status, body } = await check({ saved: true });
    assert.deepEqual([status, body.success, prepared.mock.callCount(), noted()], [503, false, 0, null]);
    assert.match(body.error, /^The archive settings file could not be read/);
    prepared.mock.restore();
    refuse(t, NEW, 'EACCES');
    assert.match((await save({ folder: NEW })).body.error, /another folder\. Nothing was saved\.$/, 'nobody knows which folder is saved');
});

test('settings that are refused are never in force, not even while the folder is tested', async (t) => {
    await fresh();
    zip(1, OLD);
    const drive = hang(t, [HUNG]), pass = clock(t), was = JSON.stringify(settings.read()), bytes = fs.readFileSync(FILE), seen = new Set();
    let answer = null;
    const refused = save({ folder: HUNG, keepFiles: { amount: 1, unit: 'years' }, leaves: 'remove' }).then((got) => { answer = got; });
    await until(() => drive.held());
    const tick = pass(5100); // the 15 minute timer looks at every moment meanwhile
    const look = async () => { const now = settings.forRun(); for (const one of [now.problem, JSON.stringify(now.settings), JSON.stringify(settings.read()), JSON.stringify((await page()).settings)]) seen.add(one); await runner.expireFiles(now.settings.keepFiles); await archive('visitorScheduler').tick(); };
    for (let n = 0; n < 200 && !answer; n++) await look().then(() => turns(1));
    await Promise.all([refused, tick]);
    assert.deepEqual([answer.status, answer.body.field, [...seen].sort(), fs.readFileSync(FILE).equals(bytes), fs.readdirSync(OLD), audits()], [400, 'folder', [SAVING, was].sort(), true, ['1.zip'], []]);
    assert.deepEqual([settings.forRun().problem, JSON.stringify(settings.read())], [null, was]);
    assert.match(answer.body.error, SILENT);
    assert.ok(answer.body.error.includes(HUNG) && answer.body.error.endsWith(`Nothing was saved, so the archive folder is still ${OLD}.`), answer.body.error);
    await drive.end();
});

test('while a save is tested nothing starts and nobody else saves. After that everything goes on', async (t) => {
    await fresh();
    visitor();
    zip(1, OLD);
    settings.write({ ...settings.read(), automatic: DAILY });
    const bytes = fs.readFileSync(FILE), state = at('data', 'visitor-archive-state.json'), drive = hang(t, [HUNG]), pass = clock(t);
    const first = save({ folder: HUNG, keepFiles: YEAR, feedback: { enabled: true, keep: { amount: 1, unit: 'days' } } });
    await until(() => drive.held());
    const others = [save({ folder: NEW, seen: JSON.parse(bytes) }), save({ leaves: 'remove', keepFiles: { amount: 2, unit: 'years' } }), check({ saved: true }), send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', password: 'made up' })];
    assert.deepEqual((await Promise.all(others)).map(({ status, body }) => [status, body.error]), [[409, ANOTHER], [409, ANOTHER], [503, SAVING], [503, SAVING]]);
    await archive('visitorScheduler').tick(new Date());
    await idle();
    assert.deepEqual([db.rows('SELECT id FROM visitor_archives').length, fs.readdirSync(OLD), fs.existsSync(state), db.rows('SELECT id FROM feedback').length], [1, ['1.zip'], false, 1], 'the timer did nothing and noted no failed try');
    await pass(5100);
    assert.deepEqual([(await first).status, fs.readFileSync(FILE).equals(bytes), audits()], [400, true, []]);
    assert.equal((await save({ leaves: 'remove' })).status, 200);
    await archive('visitorScheduler').tick(new Date());
    await idle();
    assert.equal(db.rows("SELECT id FROM visitor_archives WHERE trigger_type = 'automatic' AND status = 'done'").length, 1);
    await drive.end();
});

test('while a save is tested the page, the notes and the automatic archive go by the settings from before', async (t) => {
    await fresh();
    settings.write({ ...settings.read(), automatic: DAILY });
    const { testedAt } = (await check({ saved: true })).body.folder, state = at('data', 'visitor-archive-state.json'), since = '2026-01-02T00:00:00.000Z';
    fs.writeFileSync(state, JSON.stringify({ failingSince: since }));
    const drive = hang(t, [HUNG]), pass = clock(t), first = save({ folder: HUNG, leaves: 'remove', automatic: { ...DAILY, enabled: false } });
    await until(() => drive.held());
    const now = await page();
    assert.deepEqual([now.settings.folder, now.settings.leaves, now.folder.path, now.folder.testedAt, now.problem, runner.readAutomationState().failingSince], [OLD, 'keep', OLD, testedAt, null, since]);
    settings.read().folder = PAST;
    assert.equal(settings.read().folder, OLD, 'each reader gets a copy');
    archive('folderTest').note({ folder: OLD, error: errorOf('EACCES') }); // an archive that began before the save and fails now
    await pass(5100);
    assert.equal((await first).status, 400);
    assert.match((await report()).problem, /not allowed to write/, 'no Ready from before the failure');
    await drive.end();
});

test('a damaged file from before is still called damaged while a save over it is tested', async (t) => {
    await fresh();
    fs.writeFileSync(FILE, '{"cut');
    const { problem } = await page(), drive = hang(t, [HUNG], ['mkdir']), first = save({ folder: HUNG });
    await until(() => drive.held());
    assert.match(problem, /could not be read: it is cut off or damaged/);
    assert.equal((await page()).problem, problem);
    drive.letGo();
    assert.deepEqual([(await first).status, (await page()).problem], [200, null]);
    await drive.end();
});

test('the folder that is tested comes from the file and not from the request', async (t) => {
    await fresh();
    const real = fs.renameSync, asked = [];
    t.mock.method(fs, 'renameSync', (from, to) => { real(from, to); if (to === FILE) fs.writeFileSync(FILE, JSON.stringify({ ...settings.DEFAULTS, folder: PAST })); });
    t.mock.method(files, 'prepareFolder', async (dir) => { asked.push(dir); return 1e12; });
    assert.deepEqual([(await save({ folder: NEW })).status, asked, audits(), settings.read().folder], [409, [PAST], [], PAST]);
});

test('what was written is compared as it stands in the file', async () => {
    await fresh();
    assert.deepEqual(await settings.writeTested({ ...settings.DEFAULTS, automatic: { ...settings.DEFAULTS.automatic, weekday: -0 } }, async () => true), { stays: true });
});

test('a database that never answers does not hold a save up: 5 seconds, and the settings from before are back. An archive waits', async (t) => {
    await fresh();
    visitor();
    const bytes = fs.readFileSync(FILE), real = db.pool.promise, limits = [], pass = clock(t);
    let answers = false;
    t.mock.method(db.pool, 'promise', () => { const pool = real.call(db.pool); return { ...pool, query: (sql, ...rest) => {
        if (!/DISTINCT folder/.test(sql.sql || sql)) return pool.query(sql, ...rest);
        limits.push(sql.timeout);
        return answers ? pool.query(sql.sql || sql, ...rest) : new Promise((_, reject) => { if (sql.timeout) setTimeout(() => reject(errorOf('PROTOCOL_SEQUENCE_TIMEOUT')), sql.timeout); });
    } }; });
    const first = save({ folder: NEW });
    await until(() => limits.length);
    await pass(5100);
    assert.equal(await stillWaits(first), false);
    const { status, body } = await first;
    assert.deepEqual([status, body.error, fs.readFileSync(FILE).equals(bytes)], [400, `The folder could not be tested, because the database did not answer. Try again in a minute. Nothing was saved, so the archive folder is still ${OLD}.`, true]);
    answers = true;
    await run(undefined);
    assert.deepEqual(limits, [5000, undefined], 'nobody waits for the timer at night');
});

test('two saves that began together: the one that waited for the database does not write into the test of the other', async (t) => {
    await fresh();
    const real = runner.filesToExpire, drive = hang(t, [HUNG], ['mkdir']);
    let go = null;
    t.mock.method(runner, 'filesToExpire', async (...all) => { if (!go) await new Promise((resolve) => { go = resolve; }); return real(...all); });
    const second = save({ leaves: 'remove' });
    await until(() => go);
    const first = save({ folder: HUNG });
    await until(() => drive.held());
    go();
    const { status, body } = await second;
    assert.deepEqual([status, body.error, JSON.parse(fs.readFileSync(FILE)).folder, JSON.parse(fs.readFileSync(FILE)).leaves], [409, ANOTHER, HUNG, 'keep']);
    drive.letGo();
    assert.deepEqual([(await first).status, audits()], [200, ['VISITOR_ARCHIVE_SETTINGS']]);
    await drive.end();
});

test('somebody who saved while the password of another save was checked is not undone, and no folder is made', async (t) => {
    await fresh();
    const real = runner.filesToExpire, opened = settings.read();
    let go = null;
    t.mock.method(runner, 'filesToExpire', async (...all) => { if (!go) await new Promise((resolve) => { go = resolve; }); return real(...all); });
    const late = send('PUT', '/settings', { ...opened, folder: path.join(NEW, 'made'), password: 'made up', seen: opened });
    await until(() => go);
    assert.equal((await save({ folder: PAST, includePhotos: false })).status, 200);
    go();
    const { status, body } = await late;
    assert.deepEqual([status, body.changed.sort(), settings.read().folder, settings.read().includePhotos], [409, ['folder', 'includePhotos'], PAST, false]);
    assert.deepEqual([fs.readdirSync(NEW), audits()], [[], ['VISITOR_ARCHIVE_SETTINGS']]);
});

test('an automatic archive that was about to start when a save began is no failed try', async (t) => {
    await fresh();
    visitor();
    settings.write({ ...settings.read(), automatic: DAILY });
    const state = at('data', 'visitor-archive-state.json'), drive = hang(t, [HUNG]), pass = clock(t), real = runner.preview;
    let first = null;
    t.mock.method(runner, 'preview', async (...all) => { const found = await real(...all); first = save({ folder: HUNG }); await until(() => drive.held()); return found; });
    await archive('visitorScheduler').tick(new Date());
    assert.deepEqual([db.rows('SELECT id FROM visitor_archives'), fs.existsSync(state)], [[], false]);
    await pass(5100);
    assert.equal((await first).status, 400);
    await drive.end();
});

test('the server stops between the write and the test: the new folder is saved and says Not tested yet, never Ready', async (t) => {
    await fresh();
    assert.equal(isReady((await check({ saved: true })).body.folder), true);
    const drive = hang(t, [HUNG], ['mkdir']), first = save({ folder: HUNG, leaves: 'remove' });
    await until(() => drive.held());
    const now = await afterRestart();
    assert.deepEqual([now.path, now.exists, now.testedAt, now.problem, isReady(now), now.run, audits()], [HUNG, true, null, null, false, null, []]);
    drive.letGo();
    assert.equal((await first).status, 200);
    await drive.end();
});

test('a file that somebody else changed while the folder was tested stays as it is, and the answer says so', async (t) => {
    for (const [refuses, theirs] of [[true, (now) => JSON.stringify({ ...now, folder: PAST })], [false, (now) => JSON.stringify({ ...now, includePhotos: false })], [true, () => '{"cut'], [true, null], [false, null]]) {
        await fresh();
        zip(1, OLD);
        const change = () => (theirs ? fs.writeFileSync(FILE, theirs(settings.DEFAULTS)) : fs.rmSync(FILE));
        t.mock.method(files, 'prepareFolder', async () => { change(); if (refuses) throw errorOf('EACCES'); return 1e12; });
        const { status, body } = await save({ folder: NEW, keepFiles: YEAR });
        assert.deepEqual([status, body.changed, body.error.endsWith('Somebody else changed the archive settings while the folder was tested. Those are kept, and nothing of yours was saved. Load the page again (F5) to see them.')], [409, [], true], body.error);
        assert.equal(body.error.startsWith('The server could not use the folder'), refuses, body.error);
        assert.deepEqual([theirs ? fs.readFileSync(FILE, 'utf8') : fs.existsSync(FILE), audits(), fs.readdirSync(OLD), noted()], [theirs ? theirs(settings.DEFAULTS) : false, [], ['1.zip'], null]);
        assert.notEqual(settings.read().folder, NEW, 'the settings read last are not the refused ones');
        t.mock.restoreAll();
    }
});

test('a refused save puts back exactly what was there: a file with other spaces, a damaged one or none', async (t) => {
    for (const [before, end] of [[() => `${JSON.stringify({ ...settings.DEFAULTS, folder: OLD, more: 1 })}\n\n`, `Nothing was saved, so the archive folder is still ${OLD}.`], [() => '{"cut', 'Nothing was saved.'], [null, `the archive folder is still the default folder (${at('data', 'archives')}).`]]) {
        await fresh();
        if (before) fs.writeFileSync(FILE, before()); else { fs.rmSync(FILE); Object.assign(require('../../backend/core/settingsFile').open(settings.FILE_NAME).entry, { last: null, seen: false, kept: null }); }
        await page();
        const names = fs.readdirSync(at('data')), problem = settings.forRun().problem;
        refuse(t, NEW, 'EACCES');
        const { status, body } = await save({ folder: NEW });
        assert.deepEqual([status, body.error.endsWith(end)], [400, true], body.error);
        assert.deepEqual([before ? fs.readFileSync(FILE, 'utf8') : fs.existsSync(FILE), fs.readdirSync(at('data')), settings.forRun().problem, audits()], [before ? before() : false, names, problem, []], 'and no copy of a file that was not replaced');
        t.mock.restoreAll();
    }
});

test('a refused save that cannot be put back within a second stays, and the page, the answer and the audit log say so', async (t) => {
    const real = fs.renameSync, read = fs.readFileSync;
    const HELD = [['rename', 'The archive settings file could not be put back to the one from before, because another program has it open. Try again in a minute. The new settings stay saved.'], ['read', 'The archive settings file could not be opened just now, so the settings from before could not be put back. The new settings stay saved.']];
    for (const [way, words] of HELD) for (const lets of [false, true]) {
        await fresh();
        zip(1, OLD);
        const bytes = read(FILE);
        let freeAt = Infinity;
        const held = () => Date.now() < freeAt;
        t.mock.method(files, 'prepareFolder', async () => {
            if (lets) freeAt = Date.now() + 500; // a virus scanner that looks at the new file
            if (way === 'rename') t.mock.method(fs, 'renameSync', (from, to) => { if (to === FILE && held()) throw Object.assign(errorOf('EPERM'), { syscall: 'rename' }); return real(from, to); });
            else t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (file === FILE && held()) throw errorOf('EBUSY'); return read(file, ...rest); });
            throw errorOf('EACCES');
        });
        const { status, body } = await save({ folder: NEW, keepFiles: YEAR });
        if (way === 'rename') fs.renameSync.mock.restore(); else fs.readFileSync.mock.restore();
        assert.deepEqual(fs.readdirSync(OLD), ['1.zip'], 'this save deletes nothing, whatever stays');
        if (lets) assert.deepEqual([status, body.error.endsWith(`Nothing was saved, so the archive folder is still ${OLD}.`), read(FILE).equals(bytes), audits()], [400, true, true, []], body.error);
        else {
            const now = await report();
            assert.deepEqual([status, body.settings.folder, body.folder.path, body.folder.notTested.endsWith(` ${words}`), body.folder.notTested.includes('not allowed to write')], [200, NEW, NEW, true, true], JSON.stringify(body));
            assert.deepEqual([settings.read().folder, audits(), isReady(now), /not allowed to write/.test(now.problem)], [NEW, ['VISITOR_ARCHIVE_SETTINGS'], false, true], now.problem);
        }
        t.mock.restoreAll();
    }
});

test('a test that breaks off keeps nothing, and the next save works', async (t) => {
    await fresh();
    const bytes = fs.readFileSync(FILE);
    t.mock.method(files, 'nameProblem', () => { throw new Error('broken'); });
    const { status, body } = await save({ folder: NEW });
    assert.deepEqual([status, body.error, fs.readFileSync(FILE).equals(bytes), audits()], [500, 'Visitor archive settings save failed: broken', true, []]);
    t.mock.restoreAll();
    assert.equal((await save({ folder: NEW })).status, 200);
});

test('a saved folder that hangs does not stop the other settings', async (t) => {
    await fresh(HUNG);
    const drive = hang(t, [HUNG]), pass = clock(t);
    const off = save({ includePhotos: false });
    await until(() => drive.held());
    await pass(5100);
    const { status, body } = await off;
    assert.deepEqual([status, settings.read().includePhotos, isReady(body.folder), drive.held()], [200, false, false, 1], body.error);
    assert.match(body.folder.problem, SILENT);
    const moved = await save({ folder: NEW });
    assert.deepEqual([moved.status, settings.read().folder], [200, NEW], 'and staff can choose another folder meanwhile');
    await drive.end(errorOf('EIO'));
    assert.equal(isReady(await report()), true);
});

test('a drive that hangs holds the page for 5 seconds once and then no longer. Its files are not called missing', async (t) => {
    await fresh(HUNG);
    fs.writeFileSync(NOTE, JSON.stringify({ folder: HUNG, at: new Date().toISOString(), problem: null, pc: os.hostname() }));
    zip(1, HUNG);
    zip(2, HUNG);
    zip(3, OLD);
    zip(4, OLD, false);
    const drive = hang(t, [HUNG]), pass = clock(t);
    const polls = Array.from({ length: 6 }, page), runs = send('GET', '/runs');
    await until(() => drive.held());
    await pass(4900);
    assert.equal(await stillWaits(polls[0]), true, 'a slow drive has its 5 seconds');
    await pass(200);
    for (const answer of await Promise.all(polls)) {
        assert.match(answer.folder.problem, SILENT);
        assert.deepEqual([answer.folder.problem.includes(HUNG), isReady(answer.folder), answer.totals], [true, false, { runs: 4, files: 1, bytes: 1000, missing: 1, unchecked: 2 }]);
    }
    assert.deepEqual((await runs).body.runs.map(({ id, file }) => [id, file.exists]), [[4, false], [3, true], [2, null], [1, null]]);
    for (let n = 0; n < 20; n++) assert.match((await report()).problem, SILENT, 'at once');
    assert.deepEqual([drive.asked.length, drive.held()], [1, 1], 'one thread of the server, and not one for each poll');
    const row = await runner.getRunRow(1);
    await assert.rejects(runner.removeArchiveFile(row, 'deleted'), { status: 409, message: SILENT }, 'the drive is connected, so the words are not to connect it');
    settings.write({ ...settings.read(), keepFiles: { amount: 1, unit: 'years' } });
    assert.deepEqual(await runner.expireFiles({ amount: 1, unit: 'years' }), { count: 2, bytes: 2000 }, 'the timer goes on with the other folders');
    const looked = await send('POST', '/runs/1/verify');
    assert.deepEqual([looked.status, looked.body.error, drive.held()], [503, `The server could not look into the folder ${HUNG}. An archive drive may not answer. Check the drives, then try again.`, 1]);
    await drive.end();
    assert.deepEqual([isReady(await report()), (await page()).totals.unchecked, fs.existsSync(path.join(HUNG, '1.zip'))], [true, undefined, true], 'the drive is back');
});

test('a drive that answers the first question and hangs on the next one holds one thread too', async (t) => {
    for (const name of ['statfs', 'access', 'readdir', 'writeFile']) {
        await fresh(HUNG);
        zip(1, HUNG);
        const drive = hang(t, [HUNG], [name]), pass = clock(t);
        const polls = [page(), page(), check({ saved: true }), page(), send('GET', '/runs')];
        await until(() => drive.held());
        await pass(5100);
        await Promise.all(polls);
        for (let n = 0; n < 10; n++) assert.match((await report()).problem, SILENT, name);
        assert.equal(drive.held(), 1, name);
        await drive.end();
        t.mock.timers.reset();
    }
});

test('a healthy saved folder answers while a typed folder and one of the history are stuck', async (t) => {
    await fresh();
    zip(1, OLD);
    zip(2, PAST);
    const drive = hang(t, [HUNG, PAST]), pass = clock(t);
    const both = [lookAt({ folder: HUNG }), page()];
    await until(() => drive.held() === 2);
    await pass(5100);
    await Promise.all(both);
    assert.equal(isReady((await check({ saved: true })).body.folder), true);
    const { folder, totals } = await page();
    assert.deepEqual([isReady(folder), totals], [true, { runs: 2, files: 1, bytes: 1000, missing: 0, unchecked: 1 }], 'only the files on the drive that hangs are not known');
    const looked = await send('POST', '/runs/1/verify');
    assert.deepEqual([looked.status, looked.body.ok, looked.body.run && looked.body.run.file.exists], [200, false, true], `a file in a healthy folder can still be checked: ${looked.body.error}`);
    assert.equal((await lookAt({ folder: NEW })).body.folder.problem, null, 'another folder can be looked at');
    const moved = await save({ folder: NEW });
    assert.deepEqual([moved.status, isReady(moved.body.folder)], [200, true], moved.body.error);
    assert.match((await check({ folder: 'relative' })).body.folder.problem, /^Enter a full folder path/, 'nothing has to be asked for that');
    assert.equal(drive.held(), 2);
    await drive.end();
    assert.equal((await lookAt({ folder: NEW })).body.folder.problem, null);
});

test('the way out of a drive that hangs: the new folder is Ready at once and an archive can start', async (t) => {
    await fresh(HUNG);
    zip(1, HUNG);
    const drive = hang(t, [HUNG]), pass = clock(t);
    const first = page();
    await pass(5000);
    assert.match((await first).folder.problem, SILENT);
    const moved = await save({ folder: NEW });
    assert.deepEqual([moved.status, isReady(moved.body.folder), moved.body.folder.path], [200, true, NEW], moved.body.error || moved.body.folder.problem);
    const next = page();
    await pass(5000);
    const { folder, totals } = await next;
    assert.deepEqual([isReady(folder), totals.unchecked], [true, 1]);
    const run = await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2020-01-01', password: 'made up' });
    assert.match(run.body.error, /^Nothing to archive/, 'it got as far as the records');
    assert.ok(drive.held() <= 2, `${drive.held()} threads`);
});

test('three folders that hang: the page waits 5 seconds once and not for each, and no fourth one is asked', async (t) => {
    await fresh(HUNG);
    zip(1, PAST);
    const drive = hang(t, [HUNG, NEW, PAST]), pass = clock(t);
    const all = [page(), lookAt({ folder: NEW })];
    await until(() => drive.held() === 3);
    await pass(5100);
    assert.equal(await stillWaits(all[0]), false);
    await Promise.all(all);
    for (let n = 0; n < 5; n++) await Promise.all([page(), lookAt({ folder: NEW }), check({ saved: true }), send('GET', '/runs')]);
    for (const ask of [() => lookAt({ folder: OLD }), () => save({ folder: OLD })]) {
        const said = JSON.stringify((await ask()).body);
        for (const part of ['The server still waits for an answer from ', 'hung', 'new', 'past', '. Try again in a minute.']) assert.ok(said.includes(part), said);
    }
    assert.equal(drive.held(), 3);
    await drive.end();
});

test('one after the other: the next look starts when the one before has ended, and not at all when nobody waits for it any more', async (t) => {
    await fresh();
    const looks = [], ends = [];
    t.mock.method(files, 'checkFolder', (folder) => { looks.push(folder); return new Promise((resolve) => ends.push(() => resolve({ path: folder, problem: null, freeBytes: null }))); });
    const pass = clock(t);
    const first = lookAt({ folder: HUNG }), second = lookAt({ folder: HUNG });
    await turns();
    assert.deepEqual(looks, [HUNG]);
    await pass(3000);
    ends[0]();
    assert.equal((await first).body.folder.problem, null);
    await until(() => ends[1]);
    const third = lookAt({ folder: HUNG });
    await pass(2100);
    assert.match((await second).body.folder.problem, SILENT);
    assert.match((await lookAt({ folder: HUNG })).body.folder.problem, SILENT, 'at once');
    await pass(3000);
    assert.match((await third).body.folder.problem, SILENT);
    ends[1]();
    await turns();
    assert.deepEqual(looks, [HUNG, HUNG], 'nobody waits for the third look any more');
    const last = lookAt({ folder: HUNG });
    await until(() => ends[2]);
    ends[2]();
    assert.equal((await last).body.folder.problem, null);
});

test('a write that hangs: not saved, no write starts after the limit, and an error that comes later harms nobody', async (t) => {
    await fresh();
    let end = null, started = 0;
    const slow = t.mock.method(files, 'folderRealProblem', () => new Promise((resolve) => { end = resolve; }));
    t.mock.method(files, 'prepareFolder', () => { started++; return new Promise((_, reject) => { end = reject; }); });
    const pass = clock(t);
    const early = save({ folder: NEW });
    await until(() => end);
    await pass(5100);
    assert.match((await early).body.error, SILENT);
    const asked = watch(t);
    end(null);
    await turns();
    assert.deepEqual([started, asked], [0, []], 'nobody waits any more, so nothing more is asked');
    slow.mock.restore();
    let there = null;
    const asks = t.mock.method(files, 'pathExists', () => new Promise((resolve) => { there = resolve; }));
    const next = save({ folder: NEW });
    await until(() => there);
    await pass(5100);
    assert.match((await next).body.error, SILENT);
    there(true);
    await turns();
    assert.equal(started, 0, 'also when the last question before the write is the one that hangs');
    asks.mock.restore();
    const late = save({ folder: NEW });
    await until(() => started);
    await pass(5100);
    assert.deepEqual([(await late).status, settings.read().folder], [400, OLD]);
    end(errorOf('EIO')); // an unhandled rejection would fail this file
    await turns();
    assert.equal((await lookAt({ folder: NEW })).body.folder.problem, null);
});

test('no run is started on a drive that hangs, so the next one is not told that one is running', async (t) => {
    await fresh();
    visitor();
    const drive = hang(t, [HUNG]), pass = clock(t);
    const start = (folder) => { settings.write({ ...settings.read(), folder }); return send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: false, password: 'made up' }); };
    const stuck = start(HUNG);
    await until(() => drive.held());
    await pass(5100);
    const { status, body } = await stuck;
    assert.deepEqual([status, body.field, SILENT.test(body.error), runner.isBusy()], [400, 'folder', true, false]);
    const { status: works, body: said } = await start(OLD);
    assert.equal(works, 202, said.error);
    await idle();
    assert.equal(fs.readdirSync(OLD).filter((name) => name.endsWith('.zip')).length, 1);
    await drive.end();
});

test('the history reads each folder once, however many files it lists', async (t) => {
    await fresh();
    for (let id = 1; id <= 5; id++) zip(id, id % 2 ? OLD : PAST, id !== 5);
    zip(6, at('not', 'there'), false);
    const read = t.mock.method(fs.promises, 'readdir');
    const { runs } = (await send('GET', '/runs')).body;
    assert.deepEqual([runs.map((one) => one.file.exists), read.mock.callCount()], [[false, false, true, true, true, true], 3]);
    assert.deepEqual((await page()).totals, { runs: 6, files: 4, bytes: 4000, missing: 2 }, 'unchecked is only there when there are some');
    t.mock.method(fs.promises, 'readdir', async () => { throw errorOf('EACCES'); });
    assert.deepEqual((await send('GET', '/runs')).body.runs.map((one) => one.file.exists), Array(6).fill(null), 'not known is not missing');
});

test('no timer is left, and an answer that came while the server stood still counts', async (t) => {
    await fresh();
    zip(1, OLD);
    let answer = null;
    t.mock.method(files, 'pathExists', () => new Promise((resolve) => { answer = resolve; }));
    const pass = clock(t);
    const [made, cleared] = [t.mock.method(global, 'setTimeout'), t.mock.method(global, 'clearTimeout')];
    const gone = runner.removeArchiveFile(await runner.getRunRow(1), 'deleted');
    await until(() => answer);
    await pass(9000, () => answer(true));
    await gone;
    files.pathExists.mock.restore();
    await lookAt({ folder: NEW });
    assert.deepEqual([fs.readdirSync(OLD), made.mock.callCount(), cleared.mock.callCount()], [[], 2, 2]);
    assert.equal((await lookAt({ folder: OLD })).body.folder.problem, null, 'the folder that answered late is no stuck one');
});

const { onProjectDrive } = require('../../backend/features/maintenance/archiveRoom');
test('a dead drive holds one thread, whatever folder names are asked for on it, and the healthy drives go on', async (t) => {
    await fresh(HUNG);
    zip(1, path.join(HUNG, 'one'), false);
    const drive = hang(t, [HUNG]), pass = clock(t);
    const first = [page(), lookAt({ folder: path.join(HUNG, 'two') }), lookAt({ folder: path.join(HUNG, 'three') }), onProjectDrive(path.join(HUNG, 'four'))];
    await until(() => drive.held());
    await pass(5100);
    const [{ totals }, two, three, room] = await Promise.all(first);
    assert.deepEqual([totals.unchecked, SILENT.test(two.body.folder.problem), SILENT.test(three.body.folder.problem), room], [1, true, true, null]);
    for (const name of ['five', 'six', 'seven']) assert.match((await lookAt({ folder: path.join(HUNG, name) })).body.folder.problem, SILENT, 'at once');
    assert.equal(await onProjectDrive(path.join(HUNG, 'eight')), null, 'the Maintenance page is told at once too');
    assert.deepEqual([drive.asked.length, drive.held()], [1, 1]);
    assert.equal(typeof await onProjectDrive(NEW), 'boolean');
    const moved = await save({ folder: NEW });
    assert.deepEqual([moved.status, isReady(moved.body.folder), drive.held()], [200, true, 1], moved.body.error);
    await drive.end();
});

test('the Maintenance page gives up on a drive that hangs after 5 seconds', async (t) => {
    await fresh();
    const drive = hang(t, [HUNG]), pass = clock(t), room = onProjectDrive(HUNG);
    await until(() => drive.held());
    await pass(5100);
    assert.equal(await stillWaits(room), false);
    assert.equal(await room, null);
    await drive.end();
});

test('one drive is one letter or one share, whatever the folder and the capitals', () => {
    const on = (folder) => driveOf(folder, path.win32);
    assert.equal(new Set(['D:\\Archives', 'd:\\other\\deep', 'D:/x', 'D:\\'].map(on)).size, 1);
    assert.equal(new Set(['\\\\server\\share\\a', '\\\\SERVER\\Share\\b', '//server/share'].map(on)).size, 1);
    assert.equal(new Set(['C:\\a', 'D:\\a', '\\\\server\\share\\a', '\\\\server\\more\\a', '\\\\other\\share\\a'].map(on)).size, 5);
});

test('a slow drive with many folders is not a dead one: each folder has its own 5 seconds', async (t) => {
    await fresh();
    const both = [path.join(PAST, 'a'), path.join(PAST, 'b')];
    both.forEach((folder, id) => { fs.mkdirSync(folder); zip(id + 1, folder); });
    const drive = hang(t, [PAST], ['readdir']), pass = clock(t), answer = send('GET', '/runs');
    for (const folder of both) {
        await until(() => drive.held());
        assert.equal(drive.asked.at(-1), `readdir ${folder.replace(/[ab]$/, (name) => (name === 'a' ? 'b' : 'a'))}`, 'the newest run first');
        await pass(4000);
        drive.letGo();
        await turns();
    }
    assert.deepEqual((await answer).body.runs.map((one) => one.file.exists), [true, true]);
    await drive.end();
});

test('two dead drives in the history cost the page 5 seconds once, not one after the other', async (t) => {
    await fresh();
    zip(1, HUNG);
    zip(2, PAST);
    const drive = hang(t, [HUNG, PAST]), pass = clock(t), first = page();
    await until(() => drive.held());
    await pass(5100);
    assert.equal(await stillWaits(first), false);
    assert.deepEqual([isReady((await check({ saved: true })).body.folder), (await first).totals.unchecked], [true, 2]);
    await drive.end();
});

test('a folder that was moved away is not made again through a second name of it', async (t) => {
    await fresh();
    const real = at('real'), link = (target, name) => fs.symlinkSync(target, at(name), 'junction');
    fs.mkdirSync(path.join(real, 'archives'), { recursive: true });
    zip(1, path.join(real, 'archives'));
    link(real, 'above');
    link(path.join(real, 'archives'), 'itself');
    link(at('round'), 'circle');
    link(at('circle'), 'round');
    fs.renameSync(path.join(real, 'archives'), at('away'));
    visitor();
    for (const folder of [path.join(at('above'), 'archives'), path.join(at('above'), 'archives', 'deep')]) {
        const words = `${path.join(real, 'archives')} is not there any more, and it held archive files.`, { status, body } = await save({ folder });
        assert.deepEqual([status, body.error.includes(words)], [400, true], `${folder}: ${body.error}`);
        await assert.rejects(run(folder), (error) => error.status === 400 && error.message.startsWith(words));
    }
    assert.ok((await save({ folder: at('itself') })).body.error.includes(`${path.join(real, 'archives')} is not there any more`), 'a link that leads to it');
    db.exec('DELETE FROM visitor_archives');
    zip(2, path.join(at('above'), 'archives'), false);
    assert.match((await save({ folder: path.join(real, 'archives') })).body.error, /is not there any more, and it held archive files/, 'the history has the second name');
    db.exec('DELETE FROM visitor_archives');
    zip(3, at('itself'), false);
    assert.match((await save({ folder: path.join(real, 'archives') })).body.error, /itself is not there any more, and it held archive files/, 'the history has a link that leads to nothing now');
    assert.equal(fs.existsSync(path.join(real, 'archives')), false);
    assert.equal((await save({ folder: path.join(at('above'), 'other') })).status, 200, 'another folder beside it');
    const circle = await save({ folder: at('circle') });
    assert.deepEqual([circle.status, SILENT.test(circle.body.error)], [400, false], 'links that lead in a circle end by themselves');
});

test('a folder that cannot be listed, or whose files cannot be read, is not Ready and keeps no test file', async (t) => {
    for (const name of ['readdir', 'readFile']) {
        await fresh();
        const real = fs.promises[name];
        t.mock.method(fs.promises, name, async (target, ...rest) => { if (inside(NEW, target) || inside(OLD, target)) throw errorOf('EPERM'); return real(target, ...rest); });
        const { status, body } = await save({ folder: NEW });
        assert.deepEqual([status, /not allowed to write, read and delete files there \(EPERM\)/.test(body.error)], [400, true], `${name}: ${body.error}`);
        assert.equal(isReady((await check({ saved: true })).body.folder), false, name);
        t.mock.restoreAll();
        assert.deepEqual([fs.readdirSync(NEW), fs.readdirSync(OLD)], [[], []], name);
    }
});

test('a zip whose name has other capitals is there for Windows, and only for Windows', async (t) => {
    await fresh();
    zip(1, OLD, false);
    fs.writeFileSync(path.join(OLD, '1.ZIP'), 'zip');
    const { platform } = process;
    t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
    db.add('visitor_archives', { id: 2, status: 'done', stage: 'finished', started_at: '2020-01-01 00:00:00', finished_at: '2020-01-01 00:00:00', folder: OLD, file_name: 'Two.zip', file_size: 1000, file_state: 'present' });
    fs.writeFileSync(path.join(OLD, 'two.zip'), 'zip');
    for (const [value, there] of [['win32', true], ['linux', false]]) {
        Object.defineProperty(process, 'platform', { value });
        assert.deepEqual((await send('GET', '/runs')).body.runs.map((one) => one.file.exists), [there, there], value);
    }
});

test('a note that cannot be written does not refuse a new folder: it is Ready until the server starts again', async (t) => {
    await fresh();
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => { if (to === NOTE) throw errorOf('EPERM'); return real(from, to); });
    const { status, body } = await save({ folder: NEW });
    assert.deepEqual([status, settings.read().folder, isReady(body.folder), noted()], [200, NEW, true, null], body.error);
    assert.deepEqual([(await afterRestart()).testedAt, (await afterRestart()).problem], [null, null], 'Not tested yet');
});

test('an archive takes no folder from the request, only the one that is saved', async () => {
    await fresh();
    visitor();
    for (const folder of [NEW, at('not', 'there'), OLD, '', null]) {
        const { status, body } = await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: false, folder, password: 'made up' });
        assert.deepEqual([status, body.field, /Save the folder there first/.test(body.error)], [400, 'folder', true], String(folder));
    }
    assert.deepEqual([runner.isBusy(), fs.readdirSync(NEW), fs.existsSync(at('not')), db.rows('SELECT id FROM visitor_archives')], [false, [], false, []]);
});

test('a save that still needs the password makes no folder', async () => {
    await fresh();
    zip(1, OLD);
    const body = { folder: at('not', 'there'), keepFiles: { amount: 1, unit: 'years' } };
    const none = await save({ ...body, password: undefined }), wrong = await save({ ...body, password: 'not it' });
    assert.deepEqual([none.status, none.body.field, wrong.body.success, wrong.body.field], [409, 'password', false, 'password'], wrong.body.error);
    assert.deepEqual([fs.existsSync(at('not')), fs.readdirSync(OLD), settings.read().folder], [false, ['1.zip'], OLD]);
    assert.equal((await save(body)).status, 200);
});

test('folder names that Windows changes or keeps for itself, and names that are too long, are refused by their text', async () => {
    await fresh();
    for (const name of ['Archives.', 'Archives ', 'Archives /deep', 'NUL', 'nul.txt', 'con', 'COM1', 'lpt9', 'aux /deep']) assert.match(files.nameProblem(`D:\\${name}`, true) || '', /^Windows allows no folder name/, name);
    for (const name of ['Archives.old', 'null', 'console', 'com', 'COM10', '..\\Archives', '.\\Archives', '.archives', 'My archives']) assert.equal(files.nameProblem(`D:\\${name}`, true), null, name);
    assert.equal(files.nameProblem('/mnt/Archives.', false), null);
    assert.equal(Boolean(files.nameProblem(at('NUL'))), process.platform === 'win32');
    const long = at('x'.repeat(256)), words = 'A folder name in this path is too long (255 characters at most).';
    assert.deepEqual([(await check({ folder: long })).body.folder.problem, (await save({ folder: long })).body.error], [words, `${words} Nothing was saved, so the archive folder is still ${OLD}.`]);
    assert.equal(files.nameProblem(at('x'.repeat(255))), null);
    settings.write({ ...settings.read(), folder: long }); // from before this rule
    assert.deepEqual([settings.forRun().problem, (await report()).problem], [null, words], 'the page still opens and says it');
});

test('a test file that stays, comes back changed or is not in the list is no Ready, and a full disk keeps no empty file', async (t) => {
    const real = { ...fs.promises }, probe = (target) => inside(NEW, target) && String(target).includes('.write-test');
    const faults = {
        rm: [async (target, ...rest) => { if (probe(target)) throw errorOf('EPERM'); return real.rm(target, ...rest); }, /\(EPERM\)/],
        readFile: [async (target, ...rest) => (probe(target) ? 'no' : real.readFile(target, ...rest)), /came back changed/],
        readdir: [async (target, ...rest) => (inside(NEW, target) ? [] : real.readdir(target, ...rest)), /came back changed/],
        writeFile: [async (target, ...rest) => { if (!probe(target)) return real.writeFile(target, ...rest); await real.writeFile(target, ''); throw errorOf('ENOSPC'); }, /the drive is full \(ENOSPC\)/]
    };
    for (const [name, [fault, words]] of Object.entries(faults)) {
        await fresh();
        t.mock.method(fs.promises, name, fault);
        const { status, body } = await save({ folder: NEW });
        assert.deepEqual([status, words.test(body.error), settings.read().folder], [400, true, OLD], `${name}: ${body.error}`);
        t.mock.restoreAll();
        assert.equal(fs.readdirSync(NEW).length, name === 'rm' ? 1 : 0, name);
    }
});

test('the timer gives a drive that sleeps the time to wake up, and a request does not wait that long', async (t) => {
    const keep = { amount: 1, unit: 'years' };
    for (const [by, count] of [['ben', 0], ['system', 1]]) {
        await fresh();
        settings.write({ ...settings.read(), keepFiles: keep });
        zip(1, HUNG);
        const drive = hang(t, [HUNG], ['stat']), pass = clock(t), work = runner.expireFiles(keep, new Date(), by);
        await until(() => drive.held());
        await pass(8000);
        assert.equal(await stillWaits(work), by === 'system', by);
        drive.letGo();
        assert.deepEqual([(await work).count, fs.readdirSync(HUNG).length], [count, 1 - count], by);
        await drive.end();
        t.mock.timers.reset();
    }
});

test('a run does not make a folder that was moved away while another folder of its drive hangs', async (t) => {
    const moved = path.join(PAST, 'moved');
    await fresh(moved);
    visitor();
    zip(1, path.join(PAST, 'slow'), false);
    zip(2, moved, false);
    const drive = hang(t, [path.join(PAST, 'slow')]), pass = clock(t), started = run(undefined).catch((error) => error);
    await until(() => drive.held());
    await pass(5100);
    assert.match((await started).message, /moved is not there any more, and it held archive files/);
    assert.equal(fs.existsSync(moved), false);
    fs.mkdirSync(moved);
    assert.ok(await run(undefined), 'the folder is back, and the other one still hangs');
    await idle();
    assert.equal(fs.readdirSync(moved).filter((name) => name.endsWith('.zip')).length, 1);
    await drive.end();
});

test('a folder with such a name that was saved before the rule stops neither the other settings nor an archive', async (t) => {
    const before = at('Archives.');
    const real = files.nameProblem;
    t.mock.method(files, 'nameProblem', (folder) => real(folder, true));
    await fresh(before);
    visitor();
    const { status, body } = await save({ includePhotos: false });
    assert.deepEqual([status, settings.read().includePhotos, body.folder && body.folder.testedNow, /^Windows allows no folder name/.test(body.folder && body.folder.problem)], [200, false, false, true], body.error);
    assert.match((await save({ folder: at('More.') })).body.error, /^Windows allows no folder name .* Nothing was saved/);
    const now = await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: false, password: 'made up' });
    assert.equal(now.status, 202, now.body.error);
    await idle();
    assert.equal(db.rows('SELECT status FROM visitor_archives')[0].status, 'saved');
});

const automatic = { ...settings.DEFAULTS.automatic, enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' };
const YEAR = { amount: 1, unit: 'years' };
// one look of the timer with an old file on a drive that sleeps and one in a healthy folder. Meanwhile staff do something
async function tickWhile(t, meanwhile, more = {}) {
    await fresh();
    visitor();
    settings.write({ ...settings.DEFAULTS, folder: OLD, keepFiles: YEAR, lostFound: { ...settings.DEFAULTS.lostFound, enabled: false }, ...more });
    zip(1, HUNG);
    zip(2, OLD);
    const drive = hang(t, [HUNG], ['stat']), work = archive('visitorScheduler').tick(new Date());
    await until(() => drive.held());
    await meanwhile();
    drive.letGo();
    await work;
    await idle();
    await drive.end();
    const rows = db.rows('SELECT trigger_type, file_state FROM visitor_archives WHERE id < 3 ORDER BY id');
    return { files: [fs.existsSync(path.join(HUNG, '1.zip')), fs.existsSync(path.join(OLD, '2.zip'))], states: rows.map((row) => row.file_state), runs: db.rows("SELECT id FROM visitor_archives WHERE trigger_type = 'automatic'").length, audits: audits().filter((one) => one === 'VISITOR_ARCHIVE_EXPIRE').length };
}
const damage = () => fs.writeFileSync(FILE, fs.readFileSync(FILE, 'utf8').slice(0, -20));

test('a keep time that is made longer while the timer waits for a drive saves the old files, also in a healthy folder', async (t) => {
    const gone = { files: [false, false], states: ['expired', 'expired'], runs: 0, audits: 2 }, kept = { files: [true, true], states: ['present', 'present'], runs: 0, audits: 0 };
    const keep = (keepFiles) => () => settings.write({ ...settings.read(), keepFiles });
    assert.deepEqual(await tickWhile(t, () => {}), gone, 'nothing was changed');
    assert.deepEqual(await tickWhile(t, keep({ amount: 2, unit: 'years' })), gone, 'longer, and the files are still older');
    assert.deepEqual(await tickWhile(t, keep({ amount: 10, unit: 'years' })), kept, '10 years');
    assert.deepEqual(await tickWhile(t, keep({ amount: 0, unit: 'years' })), kept, 'for ever');
    assert.deepEqual(await tickWhile(t, damage), kept, 'a settings file that nobody can read');
});

test('a second save with a longer keep time stops the deletion of the first one too', async (t) => {
    await fresh();
    zip(1, HUNG);
    const drive = hang(t, [HUNG], ['stat']);
    const first = save({ keepFiles: YEAR });
    while (settings.read().keepFiles.amount !== 1 || settings.forRun().problem) { drive.letGo(); await turns(1); } // the test of the folder looks at that drive too
    await until(() => drive.held());
    settings.write({ ...settings.read(), keepFiles: { amount: 0, unit: 'years' } });
    drive.letGo();
    assert.deepEqual([(await first).body.expired, fs.readdirSync(HUNG)], [{ count: 0, bytes: 0 }, ['1.zip']]);
    await drive.end();
});

test('automatic archiving that is switched off while the timer waits for a drive does not run any more', async (t) => {
    assert.equal((await tickWhile(t, () => {}, { automatic })).runs, 1, 'still on');
    assert.equal((await tickWhile(t, () => settings.write({ ...settings.read(), automatic: { ...automatic, enabled: false } }), { automatic })).runs, 0, 'off');
    assert.equal((await tickWhile(t, damage, { automatic })).runs, 0, 'a settings file that nobody can read');
    assert.equal(runner.readAutomationState().lastAutomaticResult || null, null, 'and that is no failed attempt of the archive');
});

test('a junction on the drive of the server that leads to a dead drive does not lock its other folders', async (t) => {
    const second = at('second'), third = at('third');
    await fresh();
    visitor();
    zip(1, OLD);
    t.mock.method(files, 'driveOf', (folder) => (inside(PAST, folder) ? 'D:' : 'C:')); // the server runs from C: too
    const drive = hang(t, [HUNG, second, third, PAST]), pass = clock(t);
    const late = async (...folders) => { const all = []; for (const folder of folders) { all.push(lookAt({ folder })); await turns(); } await pass(5100); for (const one of all) assert.match((await one).body.folder.problem, SILENT); };
    const atOnce = async (folder) => { const { problem } = (await lookAt({ folder })).body.folder; assert.match(String(problem), SILENT, folder); };
    await late(path.join(HUNG, 'a'), NEW); // the second one waits behind the first one
    assert.equal(drive.held(), 1);
    assert.equal((await lookAt({ folder: NEW })).body.folder.problem, null);
    const looked = await send('POST', '/runs/1/verify');
    assert.equal(looked.status, 200, looked.body.error);
    const moved = await save({ folder: NEW });
    assert.deepEqual([moved.status, isReady(moved.body.folder)], [200, true], moved.body.error);
    const started = await send('POST', '/runs', { types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: false, password: 'made up' });
    assert.equal(started.status, 202, started.body.error);
    await idle();
    await atOnce(path.join(HUNG, 'b'));
    assert.equal(drive.held(), 1, 'no second thread for the dead drive');
    await atOnce(path.join(HUNG, 'b', 'deep'));
    await late(second);
    await atOnce(third);
    assert.equal(drive.held(), 2, 'a second junction holds one more, and a third one none');
    await late(path.join(PAST, 'a', 'deep'));
    await atOnce(path.join(PAST, 'b'));
    assert.equal(drive.held(), 3, 'another drive has one lane');
    await drive.end();
});

test('a dead junction directly on the drive of the server is stuck alone', async (t) => {
    await fresh();
    const link = path.resolve('/dead-junction');
    t.mock.method(files, 'driveOf', () => 'C:');
    const drive = hang(t, [link]), pass = clock(t), first = lookAt({ folder: link });
    await until(() => drive.held());
    await pass(5100);
    await first;
    const { status, body } = await save({ folder: NEW });
    assert.deepEqual([status, isReady(body.folder)], [200, true], body.error);
    assert.match((await lookAt({ folder: path.join(link, 'a') })).body.folder.problem, SILENT);
    assert.equal(drive.held(), 1);
    await drive.end();
});
// <Jun Kai end>
