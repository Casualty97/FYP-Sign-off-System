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
    for (const end = Date.now() + 8000; runner.isBusy(); await wait(5)) if (Date.now() > end) throw new Error('the run did not end');
    await settled();
    return id;
}
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
const how = (id) => [row(id).status, row(id).file_state];
const partial = (id) => `${row(id).file_name}.partial`;
const recover = async () => { await runner.ensureRecovered(); await settled(); };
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
    await settled();
    db.exec('DELETE FROM audit_logs');
    assert.equal((await remove(id)).status, 200);
    await settled();
    assert.deepEqual([fs.readdirSync(ZIPS), how(id), audits(), records()], [[], ['failed', 'deleted'], [`VISITOR_ARCHIVE_DELETE_FILE ${id}`], 1]);
    assert.equal((await runner.overview()).unfinishedFiles, 0);
    assert.equal((await remove(id)).status, 404);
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
    assert.deepEqual([(await remove(id)).status, fs.readdirSync(ZIPS)], [200, []], 'its checksum file too');
});

test('the database goes away right after the file was deleted: the history is put right at the next try', async () => {
    fresh();
    const id = killed({ status: 'failed', stage: 'finished', state: 'partial' });
    db.before = (sql) => (/^UPDATE visitor_archives SET/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    const answer = await remove(id);
    assert.deepEqual([answer.status, how(id)], [503, ['failed', 'partial']]);
    db.before = () => null;
    assert.deepEqual([(await remove(id, { gone: true })).status, how(id)], [200, ['failed', 'none']]);
});

test('the page names the file in the history and offers only to delete it', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8');
    const parts = {};
    const part = (id) => (parts[id] = parts[id] || { textContent: '', innerHTML: '', classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [] });
    const page = vm.createContext({ window: {}, console, document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null, contains: () => true }, sessionStorage: { getItem: () => 'staff' }, setTimeout: () => 0, clearTimeout() {},
        uiPill: (tone, word) => word, uiIcon: () => '', escapeHtmlSafe: (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;') });
    vm.runInContext(source, page, { filename: 'visitorArchive.js' });
    const run = (state, status = 'failed') => ({ id: 4, status, startedAt: '2026-12-01T03:00:00.000Z', error: 'The archive could not be written.', counts: {}, file: { state, name: 'a<b.zip', folder: 'E:\\zips' } });
    const offered = (html) => [...html.matchAll(/data-va-action="(\w+)"[^>]*>/g)].filter(([tag]) => !/ disabled/.test(tag)).map(([, name]) => name);
    const html = page.vaRunRow(run('partial'));
    assert.match(html, /An unfinished file with visitor data may still be in the folder E:\\zips\. Its name starts with a&lt;b\.zip\./);
    assert.match(html, /The archive could not be written/);
    assert.deepEqual(offered(html), ['delete']);
    for (const other of [run('none'), run('deleted'), run('partial', 'running')]) {
        assert.doesNotMatch(page.vaRunRow(other), /unfinished file/);
        assert.deepEqual(offered(page.vaRunRow(other)), []);
    }
    assert.deepEqual(offered(page.vaRunRow(run('present', 'done'))), ['view', 'download', 'verify', 'delete']);
});
// <Jun Kai end>
