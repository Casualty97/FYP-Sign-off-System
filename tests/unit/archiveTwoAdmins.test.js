// Owner: Role 3, Jun Kai.
// Unit tests for two admins who work with the Visitor Data Archive at the same time: one deletes an archive file while the
// other deletes its records, and one starts an archive while the other changes what happens to the leaves on the tree.
// The real routes run on a small SQLite file (helpers/archiveDb.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { request } = require('./helpers/kioskRoutes');
const wait = fasterClock(100); // half a second of the code is 5 ms here
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'two-admins-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner');
const deletedCounts = require('../../backend/features/archive/deletedCounts');
const router = require('../../backend/features/archive/visitorRoutes');
const app = require('express')().use(require('express').json()).use((req, res, next) => { req.session = req.socket.testSession; req.sessionID = String(req.session.visits); next(); }).use('/api', router);
test.after(() => db.end());

const PASSWORD = 'a made up one', WHEN = '2020-06-10 03:00:00';
db.exec('CREATE TABLE admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER)');
db.add('admin_users', { id: 1, password_hash: PASSWORD, is_active: 1 });
const save = (more) => fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, ...more }));

function fresh() {
    db.comeBack();
    db.before = () => null;
    db.open = false;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM audit_logs');
    for (const dir of [ZIPS, paths.DATA]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
    save();
    for (let id = 1; id <= 3; id++) {
        db.add('users', { id, name: `Visitor ${id}`, created_at: WHEN, last_visit: WHEN });
        db.add('feedback', { id, user_id: id, comment: `pledge ${id}`, metadata: '{}', created_at: WHEN });
    }
}
let visits = 0;
const ask = (method, url, body) => { visits++; return request({ app }, method, `/api${url}`, { body, session: { user: { id: 1, username: 'staff', role: 'system_admin' }, visits }, waitMs: 6000000 }); };
const ended = async () => { for (const end = Date.now() + 8000; runner.isBusy(); await wait(5)) if (Date.now() > end) throw new Error('the run did not end'); };
const START = { password: PASSWORD, types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: true };
const archives = () => db.rows('SELECT id FROM visitor_archives').length;
const zips = () => fs.readdirSync(ZIPS).filter((name) => name.endsWith('.zip')).length;

// a saved archive file whose three records are still in the database
async function saved() {
    fresh();
    const { status, body } = await ask('POST', '/runs', { ...START, deleteAfter: false });
    assert.equal(status, 202);
    await ended();
    assert.deepEqual((await ask('GET', `/runs/${body.runId}/copies`)).body, { success: true, there: 3, total: 3 });
    return body.runId;
}
const removeFile = (id, more, password = PASSWORD) => ask('DELETE', `/runs/${id}/file`, { password, ...more });
const stateOf = (id) => db.rows('SELECT file_state FROM visitor_archives WHERE id = ?', id)[0].file_state;

test('the records were deleted after the window said that they are still there: the only copy stays', async () => {
    const id = await saved();
    db.exec('DELETE FROM feedback WHERE id = 2');
    const refused = await removeFile(id, { there: 3 });
    assert.deepEqual([refused.status, stateOf(id), zips()], [409, 'present', 1]);
    assert.equal(refused.body.error, 'Records of this file are not in the database any more, so this file may be the only copy left. Nothing was deleted. Close this window and open it again.');
    assert.equal(db.rows("SELECT action FROM audit_logs WHERE action LIKE '%DELETE_FILE%'").length, 0);
    // the window that was opened again says it, so now staff decide
    assert.deepEqual((await ask('GET', `/runs/${id}/copies`)).body, { success: true, there: 2, total: 3 });
    assert.deepEqual([(await removeFile(id, { there: 2 })).status, stateOf(id), zips()], [200, 'deleted', 0]);
});

test('nothing changed since the window looked: the file goes', async () => {
    const id = await saved();
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, stateOf(id), zips()], [200, 'deleted', 0]);
});

test('the records are being deleted at this moment: the file waits for the end of that deletion', async () => {
    const id = await saved();
    let end;
    const held = new Promise((resolve) => { db.onCommit = (commit, rollback) => { end = { commit, rollback }; resolve(); }; });
    const deletion = new Promise((resolve) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [[1, 2, 3]], resolve); });
    await held;
    const answer = removeFile(id, { there: 3 });
    await wait(12);
    assert.equal(zips(), 1, 'it waits');
    end.commit();
    const refused = await answer;
    assert.deepEqual([refused.status, zips(), db.rows('SELECT id FROM feedback').length], [409, 1, 0]);
    assert.match(refused.body.error, /may be the only copy left/);
    await deletion;

    // the deletion is taken back: the records are there, so the file may go
    const other = await saved();
    db.open = true;
    const later = removeFile(other, { there: 3 });
    await wait(12);
    assert.equal(zips(), 1);
    db.open = false;
    assert.deepEqual([(await later).status, zips()], [200, 0]);
});

test('a deletion that takes long: the file is not deleted, and the answer says why', async () => {
    const id = await saved();
    db.open = true;
    const refused = await removeFile(id, { there: 3 });
    db.open = false;
    assert.deepEqual([refused.status, refused.body.error, zips()], [409, 'The records in this file are being changed or deleted right now, so the file was not deleted. Try again in a minute.', 1]);
});

test('the window warned that it may be the only copy: staff can delete the file, also a damaged one', async () => {
    const id = await saved();
    fs.writeFileSync(path.join(ZIPS, fs.readdirSync(ZIPS).find((name) => name.endsWith('.zip'))), 'damaged');
    assert.equal((await removeFile(id, { there: 3 })).status, 409, 'the window promised that the records are there, and nobody can tell now');
    assert.equal(zips(), 1);
    assert.equal((await removeFile(id, { there: 0 })).status, 200);
    assert.equal(zips(), 0);
});

test('a page that does not tell what its window said only deletes a file whose records are all there', async () => {
    let id = await saved();
    for (const there of [undefined, null, '0', -1, 1.5]) {
        db.exec('DELETE FROM feedback WHERE id = 2');
        const refused = await removeFile(id, { there });
        assert.deepEqual([refused.status, zips()], [409, 1], String(there));
        if (there === undefined) assert.match(refused.body.error, /load the page again\.$/);
    }
    id = await saved();
    assert.equal((await removeFile(id)).status, 200);
});

test('the password is asked before the records are counted', async () => {
    const id = await saved();
    db.asked.length = 0;
    assert.equal((await removeFile(id, { there: 3 }, 'a wrong one')).status, 403);
    assert.deepEqual([zips(), db.asked.filter(({ sql }) => /NOWAIT/.test(sql)).length], [1, 0]);
});

test('somebody else changed what happens to the leaves after the window was opened: no archive starts', async () => {
    fresh();
    save({ leaves: 'keep' });
    const shown = (await ask('POST', '/preview', START)).body.leaves;
    assert.equal(shown, 'keep');
    save({ leaves: 'remove' });
    const refused = await ask('POST', '/runs', { ...START, leaves: shown });
    assert.deepEqual([refused.status, refused.body.field, archives(), runner.isBusy()], [409, 'leaves', 0, false]);
    assert.match(refused.body.error, /^Somebody else changed the setting Leaves on the tree\. No archive was started and nothing was deleted\./);
    assert.equal(db.rows('SELECT id FROM feedback').length, 3);

    // the window counts again and shows the new choice, so this start is the one that was confirmed
    const next = (await ask('POST', '/preview', START)).body.leaves;
    assert.equal(next, 'remove');
    assert.equal((await ask('POST', '/runs', { ...START, leaves: next })).status, 202);
    await ended();
    assert.equal(db.rows('SELECT id FROM feedback').length, 0);
});

test('the choice about the leaves is only asked where the window shows it', async () => {
    fresh();
    save({ leaves: 'remove' });
    // nothing is deleted, so no leaf changes; and a script that sends no choice takes the saved one
    assert.equal((await ask('POST', '/runs', { ...START, deleteAfter: false, leaves: 'keep' })).status, 202);
    await ended();
    assert.equal((await ask('POST', '/runs', START)).status, 202);
    await ended();
});

test('the page sends what its two windows showed', async () => {
    const parts = {}, sent = [], seen = [];
    const part = (id) => (parts[id] ||= { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, checked: true, className: '', dataset: {}, open: true, listeners: {},
        classList: { toggle() {}, add() {}, remove() {}, contains: (name) => name === 'active' }, setAttribute() {}, removeAttribute() {}, focus() {}, select() {}, addEventListener() {}, querySelectorAll: () => [], getClientRects: () => [{}], scrollIntoView() { seen.push([id, parts['va-sum-leaves'].textContent]); } });
    const answers = { copies: { there: 2, total: 3 }, preview: { counts: { feedback: 3, visitors: 3, leaves: 3 }, estimatedBytes: 1, freeBytes: 9e9, leaves: 'keep' } };
    const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, escapeHtmlSafe: String, showNotification() {}, uiFileProblem() {}, sessionStorage: { getItem: () => 'staff' },
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null },
        fetch: async (url, { method, body }) => {
            sent.push([`${method} ${url.split('/visitor-archive')[1]}`, body && JSON.parse(body)]);
            const answer = url.endsWith('/copies') ? answers.copies : url.endsWith('/preview') ? answers.preview : { status: 409, field: 'leaves', error: 'Somebody else changed the setting' };
            const { status = 200, ...data } = answer;
            return { ok: status < 400, status, json: async () => ({ success: status < 400, ...data }) };
        } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8'), page);
    for (const name of ['vaOpenDialog', 'vaPasswordReset', 'vaAnnounce', 'vaLoad']) page[name] = () => {};
    vm.runInContext("vaRuns = [{ id: 1, status: 'done', file: { name: 'a.zip' } }]; vaData = { settings: { leaves: 'initials' }, due: {} }; vaRunCriteria = () => ({ types: ['feedback'], feedbackBefore: '2021-01-01', includePhotos: true }); vaCriteriaProblem = () => '';", page);
    const last = (start) => sent.filter(([name]) => name.startsWith(start)).at(-1)[1];
    const quiet = () => wait(20);

    page.vaOpenDelete(1);
    await quiet();
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.deepEqual(last('DELETE'), { password: 'made up', there: 2 });
    // the count failed, so the window warned that this may be the only copy
    answers.copies = { status: 500 };
    page.vaOpenDelete(1);
    await quiet();
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.equal(last('DELETE').there, 0);

    await page.vaRunPreview();
    assert.match(part('va-sum-leaves').textContent, /^3 leaves stay on the tree without names/, 'what the server counted with, not the older settings of the page');
    part('va-run-password').value = 'made up';
    answers.preview = { ...answers.preview, leaves: 'remove' };
    await page.vaStartRun({ preventDefault() {} });
    assert.equal(last('POST /runs').leaves, 'keep');
    assert.match(part('va-run-error').textContent, /Somebody else changed the setting/);
    assert.match(part('va-sum-leaves').textContent, /^3 leaves leave the tree/, 'the window was counted again and says the new choice');
    assert.deepEqual(seen, [['va-run-error', part('va-sum-leaves').textContent]], 'the reason is brought into view, after the window has its last height');
    await page.vaStartRun({ preventDefault() {} });
    assert.equal(last('POST /runs').leaves, 'remove');
});
// <Jun Kai end>
