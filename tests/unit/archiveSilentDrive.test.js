// Owner: Role 3, Jun Kai.
// Unit tests for an archive whose drive gives no answer (visitorRunner.js, visitorScheduler.js, silentDrive.js): the wait ends after
// its time with a reason, nothing is deleted because of it, and no second archive starts while the first one can still write. The
// real code and files in a temp folder, the SQL runs on a small SQLite file. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const said = [];
for (const name of ['log', 'warn', 'debug', 'error', 'info']) console[name] = (line) => { said.push(String(line)); };
fs.fsyncSync = () => {};
const { archiveDb } = require('./helpers/archiveDb');
const { until: untilIt } = require('./helpers/until');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'silent-drive-'));
const db = archiveDb(fs.mkdtempSync(path.join(os.tmpdir(), 'silent-drive-db-')));
test.after(() => { db.end(); fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }); });
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { ...db, onNewPool() {} } };
const at = (...names) => path.join(DIR, ...names);
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => at('data', name), DATA: at('data'), UPLOADS: at('uploads') }); // never the data of this PC

const archive = (name) => require(`../../backend/features/archive/${name}`);
const runner = archive('visitorRunner'), files = archive('visitorFiles'), settings = archive('visitorSettings'), scheduler = archive('visitorScheduler'), leftFiles = archive('leftFiles');
const HUNG = at('hung'), WELL = at('well');
// each of these folders stands for a drive of its own, so one can hang while the others are well
const { driveOf } = files;
files.driveOf = (folder) => { const [first] = path.relative(DIR, folder).split(path.sep); return !first || first === '..' ? driveOf(folder) : at(first); };

leftFiles.whose = async () => ({ gone: false, own: true }); // whose a zip is has its own tests: unfinishedArchive.test.js

const turns = async (n = 30) => { while (n--) await new Promise(setImmediate); };
const until = (ready) => untilIt(ready, { ms: 20000, step: () => turns(1) });
const inside = (folder, target) => String(target) === folder || String(target).startsWith(folder + path.sep);
const isWaiting = async (promise) => { let waits = true; promise.catch(() => {}).finally(() => { waits = false; }); await turns(60); return waits; };

const EVERY = ['stat', 'statfs', 'realpath', 'readlink', 'access', 'readdir', 'mkdir', 'writeFile', 'readFile', 'rm', 'rename', 'open'];
let busy = 0; // real questions to the disk that are on their way
// a drive that gives no answer: these questions about it wait until letGo(). Writing into a file of it waits too when `writes` is on
function hang(t, folder, { names = EVERY, writes = false } = {}) {
    const asked = [];
    let waiting = [], on = true;
    const hold = (what, go) => { asked.push(what); waiting.push(go); };
    for (const name of EVERY) {
        const real = fs.promises[name];
        const ask = (...all) => { busy++; return real(...all).finally(() => { busy--; }); };
        t.mock.method(fs.promises, name, (target, ...rest) => (!on || !names.includes(name) || !inside(folder, target) ? ask(target, ...rest)
            : new Promise((resolve, reject) => { hold(`${name} ${path.basename(String(target))}`, (error) => (error ? reject(error) : resolve(ask(target, ...rest)))); })));
    }
    if (writes) {
        const real = fs.createWriteStream;
        t.mock.method(fs, 'createWriteStream', (target, options) => (!inside(folder, target) ? real(target, options) : real(target, { ...options, fs: { ...fs, write: (...all) => (on ? hold(`write ${path.basename(target)}`, (error) => (error ? all.at(-1)(error) : fs.write(...all))) : fs.write(...all)) } })));
    }
    const letGo = (error) => { const all = waiting; waiting = []; all.forEach((go) => go(error)); };
    // the drive is well again, and nothing goes on into the next test
    const end = async (error) => { on = false; do { letGo(error); await turns(); } while (busy || waiting.length); };
    t.after(async () => { await end(); t.mock.restoreAll(); });
    return { asked, held: () => waiting.length, letGo, end };
}
// time passes by hand, and only when every healthy folder has answered: a slow test PC is not a drive that hangs
function clock(t) {
    const now = performance.now.bind(performance);
    let ahead = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(performance, 'now', () => now() + ahead);
    return async (ms, step = 1000) => { for (let left = ms; left > 0; left -= step) { do await turns(6); while (busy); ahead += Math.min(step, left); t.mock.timers.tick(Math.min(step, left)); } await turns(); };
}

const OLD = new Date('2020-06-10T03:00:00Z');
const DAILY = { ...settings.DEFAULTS.automatic, enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' };
const STATE = () => at('data', 'visitor-archive-state.json');
const hour = (h, m = 0) => new Date(Date.UTC(2026, 11, 24, h, m));
const auto = () => runner.readAutomationState();
const idle = async () => { await until(() => !runner.isBusy()); await turns(); };
const left = () => db.rows('SELECT id FROM feedback').length;
const runs = () => db.rows('SELECT id, status, stage, file_state, error_message, folder FROM visitor_archives ORDER BY id');
const zips = (folder) => fs.readdirSync(folder).filter((name) => /\.(zip|partial)$/.test(name)).map((name) => name.replace(/^.*?\.zip/, 'zip'));
const start = (folder = WELL, more = {}) => runner.startRun({ trigger: 'manual', startedBy: 'ben', criteria: { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true }, deleteAfter: true, folder, ...more });
async function fresh(folder = HUNG) {
    await idle();
    fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 });
    for (const dir of [at('data'), at('uploads', 'photos'), HUNG, WELL]) fs.mkdirSync(dir, { recursive: true });
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM audit_logs; DELETE FROM feedback; DELETE FROM users');
    Object.assign(require('../../backend/core/settingsFile').open(settings.FILE_NAME).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
    settings.write({ ...settings.DEFAULTS, folder, leaves: 'remove', automatic: DAILY, lostFound: { ...settings.DEFAULTS.lostFound, enabled: false } });
    for (const n of [1, 2]) {
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: `pledge ${n}`, metadata: '{}', created_at: OLD });
    }
    said.length = 0;
}

test('the drive gives no answer when the automatic archive begins: the wait ends with a reason, and the next things work again', async (t) => {
    await fresh();
    const drive = hang(t, HUNG), pass = clock(t);
    const first = scheduler.tick(hour(4));
    await until(() => drive.held());
    assert.equal(await isWaiting(first), true, 'a drive that sleeps needs a moment');
    await pass(3 * 60 * 1000);
    assert.deepEqual([await isWaiting(first), runner.isBusy(), runs()], [false, false, []], 'the timer goes on, and nothing runs');
    const { lastAutomaticResult: last, failingSince } = auto();
    assert.deepEqual([last.status, failingSince !== null, left()], ['failed', true, 2]);
    assert.match(last.error, /did not answer within 2 minutes/);
    // Archive now on the same drive: at once the true reason, and no "already running"
    const again = start(HUNG).catch((error) => error);
    await pass(31000);
    const { status, message } = await again;
    assert.deepEqual([status, /did not answer within/.test(message), runner.isBusy(), drive.held()], [400, true, false, 2], message);
    const old = path.join(WELL, 'old.zip'), YEAR = { amount: 1, unit: 'years' };
    fs.writeFileSync(old, 'zip');
    db.add('visitor_archives', { id: 90, status: 'done', stage: 'finished', started_at: '2020-01-01 00:00:00', finished_at: '2020-01-01 00:00:00', folder: WELL, file_name: 'old.zip', file_state: 'present' });
    settings.write({ ...settings.read(), keepFiles: YEAR });
    const second = scheduler.tick(hour(4, 15));
    await pass(1000);
    await second;
    assert.equal(fs.existsSync(old), false, 'the next look of the timer deletes old files');
    db.exec('DELETE FROM visitor_archives');
    // into a folder that is well
    await start();
    await pass(1000);
    await idle();
    assert.deepEqual([runs().map((run) => run.status), left(), zips(WELL)], [['done'], 0, ['zip']]);
    await drive.end();
    assert.deepEqual([zips(HUNG), runs().length], [[], 1], 'the drive answers at last: nothing of the first try goes on');
});

test('a drive that sleeps for 40 seconds gets the archive of the timer', async (t) => {
    await fresh();
    const drive = hang(t, HUNG), pass = clock(t), first = scheduler.tick(hour(4));
    await until(() => drive.held());
    await pass(40000);
    await drive.end();
    await first;
    await pass(1000);
    await idle();
    assert.deepEqual([runs().map((run) => run.status), left(), zips(HUNG), auto().failingSince], [['done'], 0, ['zip'], null]);
});

test('a drive that hangs later, after its first answers, ends the wait too, and no row and no file comes after it', async (t) => {
    for (const names of [['statfs'], ['readdir'], ['mkdir'], ['rm']]) {
        await fresh();
        const drive = hang(t, HUNG, { names }), pass = clock(t), first = scheduler.tick(hour(4));
        await until(() => drive.held());
        await pass(125000);
        assert.deepEqual([await isWaiting(first), runner.isBusy(), runs(), auto().lastAutomaticResult.status, left()], [false, false, [], 'failed', 2], names[0]);
        await drive.end();
        await pass(1000);
        assert.deepEqual([runs(), zips(HUNG), left()], [[], [], 2], names[0]);
        t.mock.timers.reset();
        t.mock.restoreAll();
    }
});
// <Jun Kai end>
