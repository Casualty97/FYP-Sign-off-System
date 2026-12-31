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
// the programs that read whose a zip is (zipOwner.js): how many were started and how many have ended
const childProcess = require('node:child_process'), { execFile } = childProcess, programs = { begun: 0, ended: 0 };
childProcess.execFile = (file, args, options, done) => { programs.begun++; return execFile(file, args, options, (...all) => { programs.ended++; done(...all); }); };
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
const gate = archive('silentDrive');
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
// (without writev, which Node takes instead when several pieces wait on a busy PC)
function hang(t, folder, { names = EVERY, writes = false, ends = '' } = {}) {
    const asked = [];
    let waiting = [], on = true;
    const hold = (what, go) => { asked.push(what); waiting.push(go); };
    for (const name of EVERY) {
        const real = fs.promises[name];
        const counted = (call) => (...all) => { busy++; return call(...all).finally(() => { busy--; }); };
        // the questions through an open file count too, or the clock below runs past the limit of a healthy drive
        const ask = name !== 'open' ? counted(real) : counted(async (...all) => { const file = await real(...all); for (const one of ['read', 'stat', 'close']) file[one] = counted(file[one].bind(file)); return file; });
        t.mock.method(fs.promises, name, (target, ...rest) => (!on || !names.includes(name) || !inside(folder, target) || !String(target).endsWith(ends) ? ask(target, ...rest)
            : new Promise((resolve, reject) => { hold(`${name} ${path.basename(String(target))}`, (error) => (error ? reject(error) : resolve(ask(target, ...rest)))); })));
    }
    if (writes) {
        const real = fs.createWriteStream;
        t.mock.method(fs, 'createWriteStream', (target, options) => (!inside(folder, target) ? real(target, options) : real(target, { ...options, fs: { ...fs, writev: undefined, write: (...all) => (on ? hold(`write ${path.basename(target)}`, (error) => (error ? all.at(-1)(error) : fs.write(...all))) : fs.write(...all)) } })));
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
    // clearing a timer of the clock before takes another one out of this clock (a fault of Node's test clock), so it only clears its own
    const { setTimeout: set, clearTimeout: clear } = globalThis, mine = new WeakSet();
    for (const place of [globalThis, require('node:timers')]) {
        place.setTimeout = (...all) => { const timer = set(...all); mine.add(timer); return timer; };
        place.clearTimeout = (timer) => { if (timer && mine.has(timer)) clear(timer); };
    }
    t.mock.method(performance, 'now', () => now() + ahead);
    return async (ms, step = 1000) => { for (let left = ms; left > 0; left -= step) { do await turns(6); while (busy); ahead += Math.min(step, left); t.mock.timers.tick(Math.min(step, left)); } await turns(); };
}

const OLD = new Date('2020-06-10T03:00:00Z');
const DAILY = { ...settings.DEFAULTS.automatic, enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' };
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
    // Archive now on the same drive: at once the true reason, no "already running" and no second thread
    const { status, message } = await start(HUNG).catch((error) => error);
    assert.deepEqual([status, /still gives no answer since/.test(message), runner.isBusy(), drive.held()], [400, true, false, 1], message);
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

test('a full disk ends the archive with words that staff understand, and nothing is deleted', async (t) => {
    await fresh(WELL);
    t.mock.method(fs.promises, 'rename', async () => { throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' }); });
    await start();
    await idle();
    assert.deepEqual([runs()[0].status, runs()[0].error_message, left()], ['failed', 'The archive could not be written: the drive is full (ENOSPC). Make room on it, or choose a folder on another drive.', 2]);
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

const ENDED = /^The archive was ended, because the drive of .+hung gave no answer for 5 minutes\. Nothing was archived or deleted\. Look whether the drive is connected and switched on, then archive again\.$/;
const OWES = /^The drive of .+hung still owes an answer from the archive of .+\. The server may still be writing there, so it starts no other archive\./;

test('the drive hangs while the zip is written: the run ends with its reason, no second archive starts beside the write, and all works after it', async (t) => {
    await fresh();
    const drive = hang(t, HUNG, { names: [], writes: true }), pass = clock(t);
    const first = scheduler.tick(hour(4));
    await until(() => drive.held());
    await first;
    // every entry is in the memory by now: each new one would be a sign of life
    await until(() => { const { processedEntries: n, totalEntries: all } = runner.progressFor(runs()[0].id); return n && n === all; });
    await pass(4 * 60 * 1000);
    assert.equal(runs()[0].status, 'running', 'a slow stick has 5 minutes for each piece');
    await pass(2 * 60 * 1000);
    const [run] = runs();
    assert.deepEqual([run.status, run.file_state, left(), ENDED.test(run.error_message)], ['failed', leftFiles.LEFT, 2, true], run.error_message);
    assert.deepEqual([auto().lastAutomaticResult.status, auto().failingSince !== null], ['failed', true]);
    // the write can still happen, so nothing else is written, also not into another folder, and the answer says why
    assert.equal(runner.isBusy(), true);
    await assert.rejects(start(), { status: 503, message: OWES });
    // the timer goes on meanwhile: it deletes old files of other drives
    fs.writeFileSync(path.join(WELL, 'old.zip'), 'zip');
    db.add('visitor_archives', { id: 90, status: 'done', stage: 'finished', started_at: '2020-01-01 00:00:00', finished_at: '2020-01-01 00:00:00', folder: WELL, file_name: 'old.zip', file_state: 'present' });
    settings.write({ ...settings.read(), keepFiles: { amount: 1, unit: 'years' } });
    const second = scheduler.tick(hour(4, 15));
    await pass(1000);
    await second;
    assert.equal(fs.existsSync(path.join(WELL, 'old.zip')), false);
    assert.equal(runs().length, 2, 'and starts no archive');
    // the drive answers: the unfinished file goes, no finished one comes out of it, and the next archive works
    await drive.end();
    await pass(1000);
    await idle();
    const mine = runs().find((one) => one.id === run.id);
    assert.deepEqual([zips(HUNG), mine.status, mine.file_state, left()], [[], 'failed', 'none', 2]);
    await start(HUNG);
    await pass(1000);
    await idle();
    assert.deepEqual([runs().at(-1).status, left(), zips(HUNG)], ['done', 0, ['zip']]);
});

test('the drive hangs at another step of the run: it ends with the reason, and nothing was deleted', async (t) => {
    const real = { place: leftFiles.placeOf, check: archive('visitorWriter').verifyArchive };
    for (const [step, file_state, busy] of [['place', 'none', false], ['check', leftFiles.LEFT, false], ['rename', leftFiles.LEFT, true]]) {
        await fresh();
        const pass = clock(t);
        let go, asked = false;
        const wait = () => new Promise((resolve) => { asked = true; go = resolve; });
        if (step === 'place') t.mock.method(leftFiles, 'placeOf', async (...all) => { if (!asked) await wait(); return real.place(...all); });
        if (step === 'check') t.mock.method(archive('visitorWriter'), 'verifyArchive', async (...all) => { if (!asked) await wait(); return real.check(...all); });
        if (step === 'rename') { const { rename } = fs.promises; t.mock.method(fs.promises, 'rename', async (...all) => { if (!asked) await wait(); return rename(...all); }); }
        await start(HUNG);
        await pass(1000);
        await until(() => asked);
        await pass(6 * 60 * 1000);
        const [run] = runs();
        assert.deepEqual([run.status, run.file_state, runner.isBusy(), left(), ENDED.test(run.error_message)], ['failed', file_state, busy, 2, true], `${step}: ${run.error_message}`);
        if (busy) await assert.rejects(start(), { status: 503, message: OWES });
        go();
        await pass(1000);
        await idle();
        await until(() => runs()[0].file_state === 'none');
        assert.deepEqual([zips(HUNG), left(), runner.stuck()], [[], 2, null], `${step}: its own file goes when the drive answers`);
        await start(HUNG);
        await pass(1000);
        await idle();
        assert.deepEqual([runs().at(-1).status, left()], ['done', 0], step);
        t.mock.timers.reset();
        t.mock.restoreAll();
    }
});

test('after a restart the drive of the run that was cut off hangs: the timer goes on, its row says that a file may be left', async (t) => {
    await fresh();
    fs.writeFileSync(path.join(HUNG, 'cut.zip.partial'), 'names');
    db.add('visitor_archives', { id: 7, status: 'running', stage: 'writing', trigger_type: 'automatic', started_at: '2026-12-24 03:00:00', folder: HUNG, file_name: 'cut.zip', delete_records: 1 });
    settings.write({ ...settings.read(), folder: WELL });
    const drive = hang(t, HUNG, { names: ['rm'] }), pass = clock(t);
    const first = scheduler.tick(hour(4));
    await pass(6000); // the server looks twice whether another one works on it
    await until(() => drive.held());
    await pass(6 * 60 * 1000);
    await first;
    await pass(1000);
    await idle();
    const [cut, next] = runs();
    assert.deepEqual([cut.status, cut.file_state, next && next.status, left()], ['interrupted', leftFiles.LEFT, 'done', 0], 'and the archive that is due comes, into its own folder');
    await drive.end();
});

test('the limit of a step: a sign of life starts it again, a big file has more, and after it nobody goes on', async (t) => {
    const { onDrive } = archive('silentDrive'), pass = clock(t), MINUTE = 60 * 1000;
    let job, end;
    const ask = (bytes) => { const asked = onDrive('E:', (given) => { job = given; return new Promise((resolve) => { end = resolve; }); }, bytes); asked.catch(() => {}); return asked; };
    let asked = ask();
    await pass(4 * MINUTE);
    job.alive();
    await pass(4 * MINUTE);
    assert.equal(await isWaiting(asked), true, '8 minutes, but it did something in between');
    await pass(1.5 * MINUTE);
    await assert.rejects(asked, { late: true, message: 'the drive of E: gave no answer for 5 minutes' });
    assert.throws(() => job.alive(), { late: true }, 'whoever writes on hears that it is over');
    end();
    asked = ask(300e6); // 300 MB are 5 minutes more
    await pass(9 * MINUTE);
    assert.equal(await isWaiting(asked), true);
    await pass(1.5 * MINUTE);
    await assert.rejects(asked, { message: 'the drive of E: gave no answer for 10 minutes' });
    end();
    asked = ask();
    await turns(1);
    end('answer');
    assert.equal(await asked, 'answer');
});

test('a clear away that comes back after the limit does not take the whole file any more', async (t) => {
    // after a restart
    await fresh();
    await start(HUNG, { deleteAfter: false });
    await idle();
    db.exec("UPDATE visitor_archives SET status = 'running', stage = 'verifying', file_state = 'none'");
    let drive = hang(t, HUNG, { names: ['rm'] }), pass = clock(t);
    const looked = runner.ensureRecovered();
    // the drive answers after the limit: the calls that were still to come never begin
    const over = async () => { const { begun } = programs; await drive.end(); await until(() => gate.callsOut() === 0); await drive.end(); assert.equal(programs.begun, begun); };
    await pass(6000);
    await until(() => drive.held());
    await pass(6 * 60 * 1000);
    await looked;
    await over();
    assert.deepEqual([runs()[0].status, runs()[0].file_state, zips(HUNG)], ['interrupted', leftFiles.LEFT, ['zip']]);
    t.mock.timers.reset();
    t.mock.restoreAll();
    // in a run: its checksum file could not be written, so it clears away
    await fresh();
    drive = hang(t, HUNG, { names: ['rm'], ends: '.partial' });
    const { writeFile } = fs.promises;
    t.mock.method(fs.promises, 'writeFile', async (file, ...rest) => { if (String(file).endsWith('.sha256')) throw new Error('made up'); return writeFile(file, ...rest); });
    pass = clock(t);
    await start(HUNG);
    await pass(1000);
    await until(() => drive.held());
    await pass(6 * 60 * 1000);
    await idle();
    await over();
    assert.deepEqual([runs()[0].status, runs()[0].file_state, zips(HUNG), left()], ['failed', leftFiles.LEFT, ['zip'], 2]);
});

test('an old file whose drive hangs in the middle of the delete holds up neither the timer nor the next file', async (t) => {
    await fresh(WELL);
    db.exec('DELETE FROM feedback; DELETE FROM users');
    for (const [id, folder] of [[1, HUNG], [2, WELL]]) {
        fs.writeFileSync(path.join(folder, `${id}.zip`), 'zip');
        db.add('visitor_archives', { id, status: 'done', stage: 'finished', started_at: '2020-01-01 00:00:00', finished_at: '2020-01-01 00:00:00', folder, file_name: `${id}.zip`, file_state: 'present' });
    }
    settings.write({ ...settings.read(), keepFiles: { amount: 1, unit: 'years' } });
    const drive = hang(t, HUNG, { names: ['rm'] }), pass = clock(t), first = scheduler.tick(hour(4));
    await until(() => drive.held());
    await pass(61000);
    assert.equal(await isWaiting(first), false);
    assert.deepEqual([runs().map((run) => run.file_state), fs.existsSync(path.join(WELL, '2.zip'))], [['present', 'expired'], false], 'the first one is not called deleted');
    await drive.end();
});

test('a whole file that could not be read after a restart stays, and nothing of it is deleted', async (t) => {
    await fresh();
    await start(HUNG, { deleteAfter: false });
    await idle();
    const [run] = runs();
    db.exec(`UPDATE visitor_archives SET status = 'running', stage = 'verifying' WHERE id = ${run.id}`);
    t.mock.method(archive('finishedFile'), 'readAgain', async () => { throw Object.assign(new Error('x'), { fileLost: 'unread', why: 'its drive did not answer in time' }); });
    const pass = clock(t), first = runner.ensureRecovered();
    await pass(6000);
    await first;
    assert.deepEqual([runs()[0].status, runs()[0].file_state, zips(HUNG)], ['interrupted', leftFiles.LEFT, ['zip']]);
});
// <Jun Kai end>
