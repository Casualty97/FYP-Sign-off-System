// Owner: Role 3, Jun Kai.
// Unit tests for an archive that was cut off (backend/features/archive/leftFiles.js): its unfinished file holds the names,
// pledges and photos of visitors. Either it is gone for sure, or the history names it and staff can delete it on the page.
// The drive that is pulled out is a folder that gets another name here. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, errorOf, fasterClock } = require('./helpers/archiveDb');
const { request } = require('./helpers/kioskRoutes');
const { until } = require('./helpers/until');
const wait = fasterClock(200);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'unfinished-archive-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'stick'), AWAY = path.join(folder, 'pulled out'), OWN = path.join(paths.DATA, 'visitor-archives');
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner');
const writer = require('../../backend/features/archive/visitorWriter');
const router = require('../../backend/features/archive/visitorRoutes');
const app = require('express')().use(require('express').json()).use((req, res, next) => { req.session = req.socket.testSession; req.sessionID = String(req.session.visits); next(); }).use('/api', router);
test.after(() => db.end());

const PASSWORD = 'a made up one', WHEN = '2020-06-10 03:00:00';
db.exec('CREATE TABLE admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER)');
db.add('admin_users', { id: 1, password_hash: PASSWORD, is_active: 1 });

function fresh(home = ZIPS) {
    db.comeBack();
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM audit_logs');
    for (const dir of [ZIPS, AWAY, paths.DATA]) fs.rmSync(dir, { recursive: true, force: true });
    for (const dir of [ZIPS, OWN]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: home }));
    db.add('users', { id: 1, name: 'Mei Lin', created_at: WHEN, last_visit: WHEN });
    db.add('feedback', { id: 1, user_id: 1, comment: 'a pledge', metadata: '{}', created_at: WHEN });
}
const settled = async () => { await wait(5); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
async function run(home = ZIPS, more = {}) {
    const criteria = { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true };
    const id = await runner.startRun({ trigger: 'manual', startedBy: 'staff', criteria, deleteAfter: true, folder: home, ...more });
    await until(() => !runner.isBusy());
    await settled();
    return id;
}
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
const how = (id) => [row(id).status, row(id).file_state];
const partial = (id) => `${row(id).file_name}.partial`;
// the server does not wait for its search for forgotten files, so a busy computer can still be at it: the tests wait
const leftFiles = require('../../backend/features/archive/leftFiles'), search = leftFiles.findForgotten;
let searched = Promise.resolve();
leftFiles.findForgotten = () => (searched = Promise.all([searched, search()]));
const recover = async () => { await runner.ensureRecovered(); await searched; await settled(); };
const records = () => db.rows('SELECT id FROM feedback').length;
const audits = () => db.rows('SELECT action, target_id FROM audit_logs').map((line) => `${line.action} ${line.target_id}`);
const pullOut = () => fs.renameSync(ZIPS, AWAY);
const plugIn = () => { fs.rmSync(ZIPS, { recursive: true, force: true }); fs.renameSync(AWAY, ZIPS); };
// the writer gets as far as a part of the file, then this happens
const cutOff = (t, happens) => t.mock.method(writer, 'writeArchive', async (selection, meta, file) => { fs.writeFileSync(file, 'names and photos'); return happens(file); });
const cannot = (t, wanted, code = 'EBUSY') => {
    const rm = fs.promises.rm;
    return t.mock.method(fs.promises, 'rm', async (file, ...more) => { if (wanted(String(file))) throw errorOf(code); return rm(file, ...more); });
};
let visits = 0;
const ask = (method, url, body, role = 'system_admin') => { visits++; return request({ app }, method, `/api/runs/${url}`, { body, session: { user: { id: 1, username: 'staff', role }, visits }, waitMs: 600000 }); };
const remove = (id, more, password = PASSWORD) => ask('DELETE', `${id}/file`, { password, ...more });

// the row and the file as a server that was killed leaves them
function killed({ stage = 'writing', home = ZIPS, file = true, status = 'running', state = 'none', error = null } = {}) {
    const name = `visitor-archive-${db.rows('SELECT id FROM visitor_archives').length}.zip`;
    if (file) fs.writeFileSync(path.join(home, `${name}.partial`), 'names and photos');
    return db.add('visitor_archives', { started_at: WHEN, trigger_type: 'manual', started_by: 'staff', status, stage, folder: home, file_name: name, file_state: state, error_message: error });
}

test('the drive is pulled out while the archive is written: the history names the file, and staff delete it there', async (t) => {
    fresh();
    cutOff(t, () => { pullOut(); throw errorOf('EIO'); });
    const id = await run();
    assert.deepEqual([how(id), records()], [['failed', 'partial'], 1]);
    assert.equal((await runner.overview()).unfinishedFiles, 1);
    const told = (await runner.describeRun(await runner.getRunRow(id))).file;
    assert.deepEqual([told.state, told.folder, told.name], ['partial', ZIPS, row(id).file_name]);

    // the drive is not there yet: nothing is called deleted
    assert.deepEqual((await ask('GET', `${id}/copies`)).body, { success: true, left: 'missing' });
    const refused = await remove(id);
    assert.deepEqual([refused.status, how(id), audits()], [409, ['failed', 'partial'], []]);
    assert.match(refused.body.message || refused.body.error, /Connect the drive that holds it/);

    plugIn();
    assert.ok(fs.existsSync(path.join(ZIPS, partial(id))), 'the drive brings the file back');
    assert.deepEqual((await ask('GET', `${id}/copies`)).body, { success: true, left: 'unfinished' });
    assert.notEqual((await remove(id, {}, 'a wrong one')).status, 200);
    assert.ok(fs.existsSync(path.join(ZIPS, partial(id))), 'only with the password');
    assert.equal((await ask('DELETE', `${id}/file`, { password: PASSWORD }, 'viewer')).status, 403);
    db.exec(`UPDATE visitor_archives SET status = 'running' WHERE id = ${id}`);
    assert.equal((await remove(id)).status, 409, 'an archive that runs keeps its file');
    db.exec(`UPDATE visitor_archives SET status = 'failed' WHERE id = ${id}`);
    await settled();
    db.exec('DELETE FROM audit_logs');
    assert.equal((await remove(id)).status, 200);
    await settled();
    assert.deepEqual([fs.readdirSync(ZIPS), how(id), audits(), records()], [[], ['failed', 'deleted'], [`VISITOR_ARCHIVE_DELETE_FILE ${id}`], 1]);
    assert.equal((await runner.overview()).unfinishedFiles, 0);
    assert.ok([404, 409].includes((await remove(id)).status), 'the second time there is nothing to delete');
    assert.deepEqual([how(id), audits().length], [['failed', 'deleted'], 1]);
});

test('an archive that fails with its drive there leaves no file and says nothing about one', async (t) => {
    fresh();
    cutOff(t, () => { throw errorOf('ENOSPC'); });
    const id = await run();
    assert.deepEqual([how(id), fs.readdirSync(ZIPS), records()], [['failed', 'none'], [], 1]);
    t.mock.restoreAll();
    // it failed before there was a file
    t.mock.method(writer, 'writeArchive', async () => { throw errorOf('EACCES'); });
    assert.deepEqual(how(await run()), ['failed', 'none']);
});

test('another drive has the letter when the archive fails: the file is on the first one', async (t) => {
    fresh();
    cutOff(t, () => { pullOut(); fs.mkdirSync(ZIPS); throw errorOf('EIO'); });
    const id = await run();
    assert.deepEqual([how(id), fs.readdirSync(AWAY)], [['failed', 'partial'], [partial(id)]]);
    assert.deepEqual((await ask('GET', `${id}/copies`)).body.left, 'missing');
    assert.deepEqual([(await remove(id)).status, how(id)], [409, ['failed', 'partial']], 'a file that is not there is not called deleted');
});

test('another program holds the file: the history names it, and a later try deletes it', async (t) => {
    fresh();
    cutOff(t, () => { throw errorOf('ENOSPC'); });
    cannot(t, (file) => file.endsWith('.partial'));
    const id = await run();
    assert.deepEqual(how(id), ['failed', 'partial']);
    const held = await remove(id);
    assert.deepEqual([held.status, how(id)], [409, ['failed', 'partial']]);
    assert.match(held.body.message || held.body.error, /could not be deleted \(EBUSY\)/);
    t.mock.restoreAll();
    assert.deepEqual([(await remove(id)).status, how(id), fs.readdirSync(ZIPS)], [200, ['failed', 'deleted'], []]);
});

test('a server that was killed while it wrote: the next start deletes the file, or names it when it cannot', async (t) => {
    fresh();
    let id = killed();
    await recover();
    assert.deepEqual([how(id), fs.readdirSync(ZIPS)], [['interrupted', 'none'], []]);

    fresh();
    id = killed();
    pullOut();
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'partial'], 'the drive is away');

    fresh();
    id = killed();
    pullOut();
    fs.mkdirSync(ZIPS);
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'partial'], 'another drive has the letter');

    fresh();
    id = killed({ stage: 'verifying' });
    cannot(t, (file) => file.endsWith('.partial'));
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'partial'], 'another program holds it');
    t.mock.restoreAll();

    fresh();
    id = killed();
    t.mock.method(fs.promises, 'readdir', async () => { throw errorOf('EIO'); });
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'partial'], 'nobody can look into the folder after the delete');
});

test('no file is named when there was none', async () => {
    fresh();
    const early = killed({ stage: 'collecting', file: false });
    const own = killed({ home: OWN, file: false });
    await recover();
    assert.deepEqual([how(early), how(own)], [['interrupted', 'none'], ['interrupted', 'none']], 'no byte was written yet, or it is a folder that cannot be pulled out');
});

test('a file that an older version left behind is found when its drive is there', async () => {
    fresh();
    const old = killed({ status: 'failed', stage: 'finished', error: 'The archive could not be written.' });
    const clean = killed({ status: 'interrupted', stage: 'finished', file: false });
    const done = killed({ status: 'done', stage: 'finished' });
    pullOut();
    await recover();
    assert.deepEqual([how(old), how(clean)], [['failed', 'none'], ['interrupted', 'none']]);
    plugIn();
    await recover();
    assert.deepEqual([how(old), how(clean), how(done)], [['failed', 'partial'], ['interrupted', 'none'], ['done', 'none']]);
    assert.ok(fs.existsSync(path.join(ZIPS, partial(old))), 'it is only named: nothing is deleted without staff');
    assert.equal(row(old).error_message, 'The archive could not be written.');

    // the file of a finished archive is never offered as an unfinished one
    fresh();
    const failed = killed({ status: 'failed', stage: 'finished', file: false });
    fs.writeFileSync(path.join(ZIPS, row(failed).file_name), 'zip');
    db.add('visitor_archives', { status: 'done', stage: 'finished', folder: ZIPS, file_name: row(failed).file_name, file_state: 'present' });
    await recover();
    assert.deepEqual(how(failed), ['failed', 'none']);
});

test('staff know that the file is gone: the history stops naming it and calls nothing deleted', async () => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    const there = await remove(id, { gone: true });
    assert.deepEqual([there.status, fs.readdirSync(ZIPS), how(id)], [409, [partial(id)], ['failed', 'partial']], 'it is there after all, so staff look at it first');
    pullOut();
    assert.equal((await remove(id, { gone: true })).status, 200);
    await settled();
    assert.deepEqual([how(id), row(id).file_deleted_at, audits()], [['failed', 'none'], null, [`VISITOR_ARCHIVE_FILE_GONE ${id}`]]);
    plugIn();
    await recover();
    assert.deepEqual(how(id), ['failed', 'partial'], 'when the drive comes back with the file, it is named again');
});

test('a finished zip that was left behind is checked for the only copy, like every archive file', async () => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    db.exec(`UPDATE visitor_archives SET status = 'failed', file_state = 'partial' WHERE id = ${id}`);
    assert.deepEqual((await ask('GET', `${id}/copies`)).body, { success: true, there: 1, total: 1 });
    db.exec('DELETE FROM feedback');
    assert.deepEqual((await ask('GET', `${id}/copies`)).body, { success: true, there: 0, total: 1 });
    assert.deepEqual([(await remove(id, { gone: true })).status, fs.readdirSync(ZIPS).length], [409, 2], 'the window said that it is gone, and it is there');
    assert.deepEqual([(await remove(id, { there: 0 })).status, fs.readdirSync(ZIPS)], [200, []], 'its checksum file too'); // there: what the window said
});

// a cut off archive and a finished one of the same minute have the same name when they were on two drives. The second drive is
// in the place of the first one now
async function sameName(more = {}) {
    const done = await run(ZIPS);
    const cut = db.add('visitor_archives', { started_at: WHEN, trigger_type: 'manual', started_by: 'staff', status: 'failed', stage: 'finished', folder: ZIPS, file_name: row(done).file_name, file_state: 'partial', ...more });
    assert.deepEqual([how(done), records()], [['done', 'present'], 0], 'the zip is the only copy');
    return { done, cut, files: [row(done).file_name, `${row(done).file_name}.sha256`] };
}

test('the finished zip of another archive with the same name is never deleted', async (t) => {
    fresh();
    const { done, cut, files } = await sameName();
    assert.deepEqual((await ask('GET', `${cut}/copies`)).body, { success: true, left: 'other' });
    const tried = cannot(t, () => false);
    const refused = await remove(cut);
    assert.deepEqual([refused.status, how(cut), how(done), fs.readdirSync(ZIPS)], [409, ['failed', 'partial'], ['done', 'present'], files]);
    assert.deepEqual([tried.mock.callCount(), audits().filter((line) => /DELETE_FILE/.test(line))], [0, []], 'nothing is tried');
    t.mock.restoreAll();
    // another PC started its archive in the same second: only the number tells them apart
    db.exec(`UPDATE visitor_archives SET started_at = (SELECT started_at FROM visitor_archives WHERE id = ${done}) WHERE id = ${cut}`);
    assert.deepEqual([(await remove(cut)).status, fs.readdirSync(ZIPS)], [409, files]);
    db.exec(`UPDATE visitor_archives SET started_at = '${WHEN}' WHERE id = ${cut}`);
    // its own unfinished file beside that zip goes alone
    fs.writeFileSync(path.join(ZIPS, partial(cut)), 'names');
    assert.equal((await ask('GET', `${cut}/copies`)).body.left, 'unfinished');
    assert.deepEqual([(await remove(cut)).status, how(cut), fs.readdirSync(ZIPS)], [200, ['failed', 'deleted'], files]);
    // staff know that the unfinished file is gone: only the history changes
    db.exec(`UPDATE visitor_archives SET file_state = 'partial' WHERE id = ${cut}`);
    assert.deepEqual([(await remove(cut, { gone: true })).status, how(cut), fs.readdirSync(ZIPS)], [200, ['failed', 'none'], files]);
    await recover();
    assert.deepEqual(how(cut), ['failed', 'none'], 'the zip of another archive is not offered later either');
    // an emptied database gives the same number again
    db.exec(`DELETE FROM visitor_archives WHERE id = ${done}; UPDATE visitor_archives SET id = ${done}, file_state = 'partial' WHERE id = ${cut}`);
    assert.deepEqual([(await remove(done)).status, fs.readdirSync(ZIPS)], [409, files], 'the time in the zip is another one');
});

test('another drive is in the place of the first one: the finished zip there is not deleted for the archive of the same minute', async () => {
    for (const how of ['by hand', 'by its keep time']) {
        fresh();
        const first = await run(ZIPS, { deleteAfter: false });
        pullOut();
        fs.mkdirSync(ZIPS);
        db.exec(`UPDATE visitor_archives SET file_name = 'x', started_at = '${WHEN}', finished_at = '${WHEN}' WHERE id = ${first}`);
        const second = await run();
        db.exec(`UPDATE visitor_archives SET file_name = (SELECT file_name FROM visitor_archives WHERE id = ${second}) WHERE id = ${first}`);
        const files = fs.readdirSync(ZIPS);
        assert.deepEqual([files.length, records()], [2, 0], 'the zip of the second one is the only copy');
        if (how === 'by hand') {
            const refused = await remove(first, { there: 0 });
            assert.deepEqual([refused.status, refused.body.error], [409, `The file with this name in the folder ${ZIPS} belongs to another archive, so it was not deleted. Connect the drive that holds the file of this archive, then open this window again.`]);
        } else assert.deepEqual(await runner.expireFiles({ amount: 1, unit: 'years' }), { count: 0, bytes: 0 });
        assert.deepEqual([fs.readdirSync(ZIPS), row(first).file_state, row(second).file_state], [files, 'present', 'present']);
        // the zip of the second one on its own line: what nobody can read stays, unless the checksum file beside it is its own
        const zip = path.join(ZIPS, row(second).file_name), sum = `${row(second).file_sha256}  x\n`;
        fs.writeFileSync(zip, 'damaged');
        for (const [beside, inRow] of [[null], [`0${sum}`], [sum, '']]) {
            if (inRow === '') db.exec(`UPDATE visitor_archives SET file_sha256 = '' WHERE id = ${second}`);
            fs.rmSync(`${zip}.sha256`, { force: true });
            if (beside) fs.writeFileSync(`${zip}.sha256`, beside);
            const unsure = await remove(second, { there: 0 });
            assert.deepEqual([unsure.status, unsure.body.error], [409, `The file ${row(second).file_name} in the folder ${ZIPS} cannot be read now, so it is not known to which archive it belongs. It was not deleted. Try again later, or delete it by hand when you know what it is.`]);
            db.exec(`UPDATE visitor_archives SET finished_at = '${WHEN}' WHERE id = ${second}`);
            assert.deepEqual([await runner.expireFiles({ amount: 1, unit: 'years' }), row(second).file_state, fs.existsSync(zip)], [{ count: 0, bytes: 0 }, 'present', true]);
        }
        db.exec(`UPDATE visitor_archives SET file_sha256 = '${sum.slice(0, 64)}' WHERE id = ${second}`);
        fs.writeFileSync(`${zip}.sha256`, sum);
        assert.deepEqual([(await remove(second, { there: 0 })).status, fs.readdirSync(ZIPS)], [200, []]);
        // staff deleted the file by hand: the history can be put right
        db.exec(`UPDATE visitor_archives SET file_state = 'present' WHERE id = ${second}`);
        assert.deepEqual([(await remove(second, { there: 0 })).status, row(second).file_state], [200, 'deleted']);
    }
});

test('the file of the same minute on another drive was deleted: its own one is named when its drive is back', async () => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    pullOut();
    fs.mkdirSync(ZIPS);
    fs.writeFileSync(path.join(ZIPS, partial(id)), 'of the other archive');
    assert.deepEqual([(await remove(id)).status, how(id), fs.readdirSync(ZIPS)], [200, ['failed', 'deleted'], []]);
    await recover();
    assert.deepEqual(how(id), ['failed', 'deleted'], 'nothing is there');
    plugIn();
    await recover();
    assert.deepEqual(how(id), ['failed', 'partial']);
    assert.deepEqual([(await remove(id)).status, how(id), fs.readdirSync(ZIPS)], [200, ['failed', 'deleted'], []]);
});

test('two admins delete a finished zip that was left behind: the second one is not told that it is still there', async () => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    db.exec(`UPDATE visitor_archives SET status = 'failed', file_state = 'partial' WHERE id = ${id}`);
    db.before = (sql) => { if (/^SELECT password_hash/.test(sql)) { db.before = () => null; for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name)); } return null; };
    const second = await remove(id, { there: 0 });
    assert.deepEqual([second.status, second.body.error], [409, `The file of this archive is not in the folder ${ZIPS} any more, or it cannot be read now. Nothing was deleted now. Close this window and look at the history.`]);
});

test('the drive is swapped while the password is checked: the finished zip of another archive stays', async () => {
    fresh();
    const [other, id] = [await run(OWN, { deleteAfter: false }), await run(ZIPS, { deleteAfter: false })];
    db.exec(`UPDATE visitor_archives SET status = 'failed', file_state = 'partial' WHERE id = ${id}`);
    const zip = path.join(ZIPS, row(id).file_name), own = fs.readFileSync(zip);
    for (const there of [fs.readFileSync(path.join(OWN, row(other).file_name)), Buffer.from('cannot be read')]) {
        fs.writeFileSync(zip, own);
        assert.equal((await ask('GET', `${id}/copies`)).body.total, 1, 'its own finished zip');
        db.before = (sql) => { if (/^SELECT password_hash/.test(sql)) { db.before = () => null; fs.writeFileSync(zip, there); fs.rmSync(`${zip}.sha256`, { force: true }); } return null; };
        const refused = await remove(id);
        assert.deepEqual([refused.status, how(id), fs.readFileSync(zip).equals(there)], [409, ['failed', 'partial'], true]);
    }
    fs.writeFileSync(zip, own);
    assert.deepEqual([(await remove(id)).status, how(id), fs.existsSync(zip)], [200, ['failed', 'deleted'], false]);
});

// one byte of the records is another one, so only the manifest can be read
const spoil = (zip) => { const bytes = fs.readFileSync(zip); bytes[bytes.indexOf('data/feedback.json') + 40] ^= 0xff; fs.writeFileSync(zip, bytes); };
test('the records in the zip cannot be read: its manifest still says whose it is', async () => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false }), zip = path.join(ZIPS, row(id).file_name);
    spoil(zip);
    await assert.rejects(writer.readArchiveData(zip));
    fs.rmSync(`${zip}.sha256`);
    // the real start is kept in finished_at: on a slow computer the end is seconds later, and the zip knows the start
    db.exec(`UPDATE visitor_archives SET finished_at = started_at, started_at = '${WHEN}' WHERE id = ${id}`);
    const refused = await remove(id, { there: 0 });
    assert.deepEqual([refused.status, fs.existsSync(zip)], [409, true]);
    assert.match(refused.body.error, /belongs to another archive/);
    db.exec(`UPDATE visitor_archives SET started_at = finished_at WHERE id = ${id}`);
    assert.deepEqual([(await remove(id, { there: 0 })).status, fs.existsSync(zip)], [200, false]);
});

test('the program that reads a zip cannot start, or says nothing: the zip stays and the server goes on', async (t) => {
    const node = process.execPath;
    t.after(() => { process.execPath = node; });
    for (const program of ['not\0possible', path.join(folder, 'not there'), ...(process.platform === 'win32' ? [] : ['/bin/true'])]) {
        fresh();
        const id = await run(ZIPS, { deleteAfter: false }), zip = path.join(ZIPS, row(id).file_name);
        process.execPath = program;
        const refused = await remove(id, { there: 0 });
        process.execPath = node;
        assert.deepEqual([refused.status, fs.existsSync(zip)], [409, true], program);
        assert.match(refused.body.error, /cannot be read/);
    }
});

// reading a pipe that nobody fills never ends, like reading from a broken stick. Windows has no such files
test('files that hang when they are read: every delete is refused in time, and the server still reads its other files', { skip: process.platform === 'win32' }, async () => {
    fresh();
    const { execFileSync } = require('node:child_process');
    leftFiles.LIMITS.ownMs = 400;
    try {
        for (const [status, state] of [['done', 'present'], ['failed', 'partial']]) {
            for (let i = 0; i < 5; i++) {
                const name = `hangs-${state}-${i}.zip`;
                execFileSync('mkfifo', [path.join(ZIPS, name)]);
                const id = db.add('visitor_archives', { started_at: WHEN, finished_at: WHEN, trigger_type: 'manual', started_by: 'staff', status, stage: 'finished', folder: ZIPS, file_name: name, file_state: state });
                const refused = await remove(id, { there: 0 });
                assert.deepEqual([refused.status, how(id)], [409, [status, state]]);
                assert.match(refused.body.error, /cannot be read/);
                await wait(200);
                assert.throws(() => fs.openSync(path.join(ZIPS, name), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK), { code: 'ENXIO' }, 'nobody reads it any more');
            }
        }
        const read = await Promise.race([fs.promises.readFile(__filename, 'utf8'), new Promise((done) => { setTimeout(done, 3000, 'no answer').unref(); })]);
        assert.match(read, /^\/\/ Owner/);
    } finally { leftFiles.LIMITS.ownMs = 20 * 1000; }
    // the disk answers with a fault: that is not "there is no such file"
    const loop = path.join(ZIPS, 'loop.zip');
    fs.symlinkSync(loop, loop);
    assert.deepEqual(await leftFiles.whose({ folder: ZIPS, file_name: 'loop.zip' }), { gone: false, late: false, own: null });
    assert.deepEqual(await leftFiles.whose({ folder: ZIPS, file_name: 'nothing.zip' }), { gone: true, late: false, own: null });
});

test('the keep time of files on a drive that hangs is over: the drive is waited for once, and healthy files are not held back', { skip: process.platform === 'win32' }, async (t) => {
    fresh();
    const { execFileSync, ChildProcess } = require('node:child_process'), stop = ChildProcess.prototype.kill;
    const other = path.join(folder, 'other stick', 'zips'), stick = path.join(ZIPS, 'zips'), keep = { amount: 1, unit: 'years' };
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, keepFiles: keep }));
    for (const dir of [stick, other]) fs.mkdirSync(dir, { recursive: true });
    const old = (home, name) => db.add('visitor_archives', { started_at: WHEN, finished_at: WHEN, trigger_type: 'manual', started_by: 'staff', status: 'done', stage: 'finished', folder: home, file_name: name, file_state: 'present', file_sha256: 'abc', file_size: 5 });
    const hanging = (name) => { execFileSync('mkfifo', [path.join(stick, name)]); return old(stick, name); };
    // damaged, but the checksum file beside it is its own, so it goes
    const healthy = (home, name) => { fs.writeFileSync(path.join(home, name), 'names'); fs.writeFileSync(path.join(home, `${name}.sha256`), 'abc'); return old(home, name); };
    let asked = 0;
    ChildProcess.prototype.kill = function (...more) { asked++; return stop.apply(this, more); };
    leftFiles.LIMITS.ownMs = 2000;
    try {
        const first = hanging('1.zip'), second = hanging('2.zip'), beside = healthy(stick, '3.zip'), far = healthy(other, '4.zip');
        assert.deepEqual([(await runner.expireFiles(keep)).count, asked], [1, 1], 'one wait for the stick, and the other folder goes on');
        assert.deepEqual([first, second, beside, far].map((id) => row(id).file_state), ['present', 'present', 'present', 'expired']);
        assert.deepEqual([(await runner.expireFiles(keep)).count, asked], [0, 2], 'the next one that hangs');
        assert.deepEqual([(await runner.expireFiles(keep)).count, asked], [1, 3], 'both came last this time');
        assert.deepEqual([first, second, beside].map((id) => row(id).file_state), ['present', 'present', 'expired']);
        // the file could be read, and then its folder gives no answer
        db.exec('DELETE FROM visitor_archives');
        for (const name of ['5.zip', '6.zip']) healthy(stick, name);
        let folders = 0;
        t.mock.method(require('../../backend/features/archive/folderTest'), 'folderThere', async () => { folders++; throw Object.assign(new Error('no answer'), { late: true }); });
        assert.deepEqual([(await runner.expireFiles(keep)).count, folders], [0, 1]);
    } finally { leftFiles.LIMITS.ownMs = 20 * 1000; ChildProcess.prototype.kill = stop; }
});

// every question to the disk about the folder waits for ever, as with a stick that hangs
test('the server asks nothing about the file itself before it knows whose it is', async (t) => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    db.exec(`UPDATE visitor_archives SET started_at = '${WHEN}' WHERE id = ${id}`);
    const asked = [];
    for (const name of ['stat', 'readFile', 'open', 'readdir', 'access', 'rm']) {
        const real = fs.promises[name];
        t.mock.method(fs.promises, name, (file, ...more) => { if (!String(file).startsWith(ZIPS)) return real(file, ...more); asked.push(name); return new Promise(() => {}); });
    }
    let refused;
    runner.removeArchiveFile(row(id), 'deleted').catch((error) => error.message).then((said) => { refused = String(said); });
    await until(() => refused);
    assert.match(refused, /belongs to another archive/);
    assert.deepEqual(asked, []);
});

test('a drive that hangs: the delete answers after a while, and nothing is called deleted', async () => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    for (const [status, state] of [['saved', 'present'], ['failed', 'partial']]) {
        db.exec(`UPDATE visitor_archives SET status = '${status}', file_state = '${state}' WHERE id = ${id}`);
        db.before = (sql) => { if (/^SELECT password_hash/.test(sql)) leftFiles.LIMITS.ownMs = 1; return null; }; // the look after the password
        const refused = await remove(id, { there: 0 });
        leftFiles.LIMITS.ownMs = 20 * 1000;
        db.before = () => null;
        assert.deepEqual([refused.status, how(id), fs.existsSync(path.join(ZIPS, row(id).file_name))], [409, [status, state], true]);
    }
});

test('a folder that cannot be read: nobody says that the file is not there', async (t) => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    const broken = t.mock.method(fs.promises, 'readdir', async () => { throw errorOf('EIO'); });
    assert.deepEqual((await ask('GET', `${id}/copies`)).body, { success: true, left: 'unreadable' });
    const refused = await remove(id);
    assert.deepEqual([refused.status, how(id)], [409, ['failed', 'partial']]);
    assert.match(refused.body.error, /^The unfinished file was not found in the folder/);
    // the stick is broken and staff give it up. It is named again when it can be read after all
    assert.deepEqual([(await remove(id, { gone: true })).status, how(id)], [200, ['failed', 'none']]);
    await recover();
    assert.deepEqual(how(id), ['failed', 'none']);
    broken.mock.restore();
    await recover();
    assert.deepEqual([how(id), fs.readdirSync(ZIPS)], [['failed', 'partial'], [partial(id)]]);
});

test('only a clear yes counts as "the file is gone"', async () => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    pullOut();
    for (const gone of ['true', 1, 'no', {}, null]) assert.deepEqual([(await remove(id, { gone })).status, how(id)], [409, ['failed', 'partial']], String(gone));
});

test('a drive that hangs collects no questions, and the history waits a moment for the database', async (t) => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'none' });
    await searched;
    let answer;
    const hangs = t.mock.method(fs.promises, 'readdir', () => new Promise((resolve) => { answer = resolve; }));
    const looks = [search(), search(), search()];
    await settled();
    assert.equal(hangs.mock.callCount(), 1);
    answer([partial(id)]);
    await Promise.all(looks);
    t.mock.restoreAll();
    assert.deepEqual(how(id), ['failed', 'partial']);
    // while it looks, the line changes: what it is now stays
    db.exec(`UPDATE visitor_archives SET file_state = 'none' WHERE id = ${id}`);
    db.before = (sql) => { if (/^UPDATE visitor_archives SET file_state/.test(sql)) { db.before = () => null; db.exec(`UPDATE visitor_archives SET file_state = 'expired' WHERE id = ${id}`); } return null; };
    await search();
    assert.deepEqual(how(id), ['failed', 'expired']);
    db.exec(`UPDATE visitor_archives SET file_state = 'partial' WHERE id = ${id}`);
    let away = 2;
    db.before = (sql) => (/^UPDATE visitor_archives SET/.test(sql) && away-- > 0 ? errorOf('PROTOCOL_CONNECTION_LOST') : null);
    assert.deepEqual([(await remove(id)).status, how(id)], [200, ['failed', 'deleted']]);
    db.before = () => null;
});

test('the server was stopped while it wrote, and the zip of another archive is there now: the start keeps it', async () => {
    fresh();
    const { done, cut, files } = await sameName({ status: 'running', stage: 'writing', file_state: 'none' });
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS), how(done), how(cut)], [files, ['done', 'present'], ['interrupted', 'partial']]);
    db.exec(`UPDATE visitor_archives SET status = 'running', stage = 'writing', file_state = 'none' WHERE id = ${cut}`);
    fs.writeFileSync(path.join(ZIPS, partial(cut)), 'names');
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS), how(cut)], [files, ['interrupted', 'none']], 'its own file is gone for sure');
});

test('the server was stopped right after the zip got its name: its own zip goes, one that cannot be read stays and is named', async () => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    const cut = () => db.exec(`UPDATE visitor_archives SET status = 'running', stage = 'verifying', file_state = 'none' WHERE id = ${id}`);
    const zip = path.join(ZIPS, row(id).file_name), whole = fs.readFileSync(zip);
    cut();
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS), how(id)], [[], ['interrupted', 'none']]);

    // damaged, but the checksum file beside it is the one of this run
    const sum = `${row(id).file_sha256}  ${row(id).file_name}\n`;
    fs.writeFileSync(zip, whole.subarray(0, 100));
    fs.writeFileSync(`${zip}.sha256`, sum);
    cut();
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS), how(id)], [[], ['interrupted', 'none']]);
    // another checksum, or none in the row: nobody knows
    fs.writeFileSync(zip, whole.subarray(0, 100));
    fs.writeFileSync(`${zip}.sha256`, `0${sum}`);
    cut();
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS).length, how(id)], [2, ['interrupted', 'partial']]);
    fs.rmSync(`${zip}.sha256`);
    db.exec(`UPDATE visitor_archives SET file_sha256 = NULL WHERE id = ${id}`); // a power cut before the row knew it
    cut();
    await recover();
    assert.deepEqual([fs.readdirSync(ZIPS), how(id)], [[row(id).file_name], ['interrupted', 'partial']]);
    assert.equal((await ask('GET', `${id}/copies`)).body.left, 'unknown');
    for (const more of [{}, { gone: true }]) {
        const refused = await remove(id, more);
        assert.deepEqual([refused.status, fs.readdirSync(ZIPS)], [409, [row(id).file_name]]);
        assert.match(refused.body.message || refused.body.error, /cannot be read, so it is not known to which archive it belongs\. It was not deleted/);
    }
    // from an older version: named too, but not when a finished archive has this name
    db.exec(`UPDATE visitor_archives SET file_state = 'none' WHERE id = ${id}`);
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'partial']);
});

test('another server took the archive over and finished it: this server keeps the zip', async () => {
    fresh();
    db.before = (sql, params) => {
        if (/^UPDATE visitor_archives SET/.test(sql) && JSON.stringify(params).includes('"file_state":"present"')) {
            db.before = () => null;
            db.exec("UPDATE visitor_archives SET status = 'saved', stage = 'finished', file_state = 'present'");
        }
        return null;
    };
    const id = await run();
    assert.deepEqual([how(id), fs.readdirSync(ZIPS), records()], [['saved', 'present'], [row(id).file_name, `${row(id).file_name}.sha256`], 1]);
});

test('Windows holds the file for a moment: every deletion tries again', async (t) => {
    const rm = fs.promises.rm;
    t.mock.method(fs.promises, 'rm', async (file, options = {}) => { if (options.maxRetries !== 5) throw errorOf('EBUSY'); return rm(file, options); });
    fresh();
    cutOff(t, () => { throw errorOf('ENOSPC'); });
    assert.deepEqual([how(await run()), fs.readdirSync(ZIPS)], [['failed', 'none'], []]);
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    assert.deepEqual([(await remove(id)).status, fs.readdirSync(ZIPS)], [200, []]);
});

test('only a checksum file is left or held: it holds no visitor data, so nothing is named', async (t) => {
    fresh();
    const id = await run(ZIPS, { deleteAfter: false });
    db.exec(`UPDATE visitor_archives SET status = 'running', stage = 'verifying', file_state = 'none' WHERE id = ${id}`);
    cannot(t, (file) => file.endsWith('.sha256'));
    await recover();
    assert.deepEqual([how(id), fs.readdirSync(ZIPS)], [['interrupted', 'none'], [`${row(id).file_name}.sha256`]]);
    await recover();
    assert.deepEqual(how(id), ['interrupted', 'none']);
});

test('the drive is swapped right before the delete: the file is not called deleted', async (t) => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    const rm = fs.promises.rm;
    t.mock.method(fs.promises, 'rm', async (...args) => { pullOut(); fs.mkdirSync(ZIPS); return rm(...args); });
    const refused = await remove(id);
    await settled();
    assert.deepEqual([refused.status, how(id), audits(), fs.readdirSync(AWAY)], [409, ['failed', 'partial'], [], [partial(id)]]);
    assert.match(refused.body.message || refused.body.error, /Connect the drive that holds it/);
});

test('two admins press the button at the same moment: one deletes, the other is told', async () => {
    for (const second of [{}, { gone: true }]) {
        fresh();
        const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
        const answers = await Promise.all([remove(id, second), remove(id)]);
        await settled();
        assert.deepEqual([answers.map((answer) => answer.status).sort(), how(id), fs.readdirSync(ZIPS)], [[200, 409], ['failed', 'deleted'], []]);
        assert.match(answers.map((answer) => answer.body.message || answer.body.error || '').join(' '), /Somebody else has changed this line|The file is in its folder now/);
        assert.deepEqual(audits(), [`VISITOR_ARCHIVE_DELETE_FILE ${id}`]);
    }
});

test('an archive that runs now under the same name keeps its file', async () => {
    fresh();
    const old = killed({ status: 'failed', stage: 'finished', state: 'none' });
    const now = db.add('visitor_archives', { started_at: WHEN, status: 'running', stage: 'writing', folder: ZIPS, file_name: row(old).file_name, file_state: 'none' });
    const find = leftFiles.findForgotten;
    await find();
    assert.deepEqual(how(old), ['failed', 'none']);
    db.exec(`DELETE FROM visitor_archives WHERE id = ${now}`);
    await find();
    assert.deepEqual(how(old), ['failed', 'partial']);
});

test('the database goes away right after the file was deleted: the audit log has the line, and the history is put right at the next try', async () => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    db.before = (sql) => (/^UPDATE visitor_archives SET/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    const answer = await remove(id);
    await settled();
    assert.deepEqual([answer.status, how(id), audits()], [503, ['failed', 'partial'], [`VISITOR_ARCHIVE_DELETE_FILE ${id}`]]);
    assert.match(answer.body.message || answer.body.error, /^The unfinished file was deleted, but the history could not be changed/);
    db.before = () => null;
    assert.deepEqual([(await remove(id, { gone: true })).status, how(id)], [200, ['failed', 'none']]);

    // the finished zip of an archive goes another way, with the same line
    fresh();
    const whole = await run(ZIPS, { deleteAfter: false });
    await settled();
    db.exec('DELETE FROM audit_logs');
    db.before = (sql) => (/^UPDATE visitor_archives SET \?/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    assert.equal((await remove(whole)).status, 503);
    await settled();
    assert.deepEqual([audits(), fs.readdirSync(ZIPS)], [[`VISITOR_ARCHIVE_DELETE_FILE ${whole}`], []]);
    db.before = () => null;
});

test('the page names the file in the history and offers only to delete it', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8');
    const parts = {};
    const part = (id) => (parts[id] = parts[id] || { textContent: '', innerHTML: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, focus() {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [] });
    const page = vm.createContext({ window: {}, console, document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null, contains: () => true }, sessionStorage: { getItem: () => 'staff' }, setTimeout: () => 0, clearTimeout() {},
        uiPill: (tone, word) => word, uiIcon: () => '', escapeHtmlSafe: (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;') });
    vm.runInContext(source, page, { filename: 'visitorArchive.js' });
    const run = (state, status = 'failed') => ({ id: 4, status, startedAt: '2026-12-01T03:00:00.000Z', error: 'The archive could not be written.', counts: {}, file: { state, name: 'a<b.zip', folder: 'E:\\zips' } });
    const offered = (html) => [...html.matchAll(/data-va-action="(\w+)"[^>]*>/g)].filter(([tag]) => !/ disabled/.test(tag)).map(([, name]) => name);
    const html = page.vaRunRow(run('partial'));
    assert.match(html, /This archive was cut off, and its file with visitor data may still be in the folder E:\\zips\. Its name starts with a&lt;b\.zip\./);
    assert.match(html, /The archive could not be written/);
    assert.deepEqual(offered(html), ['delete']);
    for (const other of [run('none'), run('deleted'), run('partial', 'running')]) {
        assert.doesNotMatch(page.vaRunRow(other), /cut off|may still be in the folder/);
        assert.deepEqual(offered(page.vaRunRow(other)), []);
    }
    assert.deepEqual(offered(page.vaRunRow(run('present', 'done'))), ['view', 'download', 'verify', 'delete']);
    // the window that shows how a run ended names it too, and the line over the history counts these files
    page.vaShowResult(run('partial'));
    assert.match(part('va-run-result').innerHTML, /may still be in the folder E:\\zips\. Its name starts with a&lt;b\.zip\./);
    vm.runInContext('globalThis.data = (value) => { vaData = value; }', page);
    for (const [count, words] of [[0, ''], [1, ' · 1 leftover file'], [3, ' · 3 leftover files']]) {
        page.data({ totals: { runs: 5 }, unfinishedFiles: count });
        page.vaRenderHistory('runs');
        assert.equal(part('va-history-totals').textContent, page.vaHistoryTotals({ runs: 5 }) + words);
    }
});

test('the delete window says what is in the folder, and only sends "gone" when the file is not there', async () => {
    const parts = {}, sent = [], said = [];
    const part = (id) => (parts[id] ||= { id, value: '', textContent: '', hidden: false, open: true, classList: { warn: false, toggle(name, on) { if (name === 'ui-note-warn') this.warn = on; }, add() {}, remove() {}, contains: () => false }, setAttribute() {}, removeAttribute() {}, focus() {}, addEventListener() {}, querySelectorAll: () => [] });
    let left;
    const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, escapeHtmlSafe: String, showNotification: (text) => said.push(text), sessionStorage: { getItem: () => 'staff' },
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null },
        fetch: async (url, { method, body }) => { if (method === 'DELETE') sent.push(JSON.parse(body)); return { ok: true, status: 200, json: async () => (method === 'DELETE' ? { success: true, run: {} } : { success: true, left }) }; } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8'), page);
    for (const name of ['vaOpenDialog', 'vaPasswordReset', 'vaAnnounce', 'vaLoad', 'vaReplaceRun']) page[name] = () => {};
    page.vaCloseDialog = (id, done) => done();
    vm.runInContext("vaRuns = [{ id: 1, status: 'failed', file: { name: 'a.zip', state: 'partial' } }];", page);
    const DELETED = 'The archive file was deleted', NOTED = 'The history no longer names this file', NO_FILE = 'No file is deleted. Only the line in the history changes.';
    for (const [state, text, warn, gone, end, sub] of [
        ['unreadable', /^This folder cannot be read now, so it is not known whether the unfinished file is still there\. .*nothing is deleted then/, true, true, NOTED, NO_FILE],
        ['unfinished', /^This file was never finished\. It can hold names, pledges and photos\. This archive deleted no records/, false, undefined, DELETED, 'The unfinished file is removed from this PC. The line in the history stays. This cannot be undone.'],
        ['missing', /^The unfinished file is not in this folder now\. .*only when you know that it is gone already: nothing is deleted then/, true, true, NOTED, NO_FILE],
        ['other', /belongs to another archive, and it stays\. .*nothing is deleted then/, true, true, NOTED, NO_FILE],
        ['unknown', /cannot be read now, so it is not known to which archive it belongs\. It is not deleted here/, true, undefined, DELETED, 'This file can only be deleted by hand.']
    ]) {
        left = state;
        page.vaOpenDelete(1);
        await settled();
        assert.match(part('va-delete-warn').textContent, text);
        assert.equal(part('va-delete-warn').classList.warn, warn, state);
        assert.deepEqual([part('va-delete-sub').textContent, part('va-delete-submit').disabled], [sub, state === 'unknown'], state);
        part('va-delete-password').value = 'made up';
        await page.vaSubmitDelete({ preventDefault() {} });
        const { there = 0, ...rest } = sent.at(-1); // a page that counts the records says 0 here
        assert.deepEqual([there, rest, said.at(-1)], [0, { password: 'made up', ...(gone && { gone }) }, end], state);
    }
    left = undefined; // the finished file of the next line
    page.vaOpenDelete(1);
    assert.equal(part('va-delete-sub').textContent, 'The zip file is removed from this PC. The line in the history stays. This cannot be undone.');
    await settled();
    assert.equal(part('va-delete-submit').disabled, false);
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.html'), 'utf8');
    for (const id of ['va-delete-sub', 'va-delete-warn', 'va-delete-submit']) assert.equal(html.split(`id="${id}"`).length, 2, id);
});
// <Jun Kai end>
