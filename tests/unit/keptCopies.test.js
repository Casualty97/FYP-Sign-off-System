// Owner: Role 3, Jun Kai.
// Unit tests for the sentence about archive files in the question before a delete on Feedback and Archived Feedback
// (keptCopies.js, its route, feedbackDeletion.js and archiveDeletion.js). "It is removed for good" is not the whole truth for a
// visitor who is also in a kept archive file. The real SQL runs on a small SQLite file, with real files in a folder of this test.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb } = require('./helpers/archiveDb');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-copies-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};
const folderTest = require('../../backend/features/archive/folderTest');
const router = require('../../backend/features/archive/visitorRoutes');
test.after(() => db.end());

const ONE = path.join(folder, 'one'), TWO = path.join(folder, 'two'), THREE = path.join(folder, 'three');
const day = (text) => new Date(`${text}T04:00:00Z`);

test.beforeEach(() => {
    db.before = () => null;
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users');
    for (const dir of [ONE, TWO, THREE]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir); }
    // visitor 1 came once in June. Visitor 2 came in January and again in June
    for (const [id, first] of [[1, '2026-06-10'], [2, '2026-01-10']]) db.add('users', { id, name: `Visitor ${id}`, created_at: day(first) });
    for (const [id, user] of [[11, 1], [12, 2]]) db.add('feedback', { id, user_id: user, archive_status: 'archived', created_at: day('2026-06-10') });
});
let made = 0;
function archive(before, { dir = ONE, onDisk = true, status = 'saved', state = 'present' } = {}) {
    const name = `visitor-archive-${made += 1}.zip`;
    if (onDisk) fs.writeFileSync(path.join(dir, name), 'zip');
    db.add('visitor_archives', { folder: dir, file_name: name, status, file_state: state, feedback_before: before && day(before) });
}

const steps = router.stack.find((layer) => layer.route && layer.route.path === '/copies').route.stack.map((step) => step.handle);
async function ask(body, role = 'system_admin') {
    const req = { body, headers: {}, session: role ? { user: { id: 1, username: 'mei', role } } : {} };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(answer) { this.body = answer; return this; }, redirect() { this.statusCode = 302; } };
    for (const step of steps) { let on = false; await step(req, res, () => { on = true; }); if (!on) break; }
    return res;
}
const text = async (body, role) => (await ask(body, role)).body.text;

test('a kept archive file is named with its number and its folder, and only when it can hold this visitor', async () => {
    assert.equal(await text({ ids: [11] }), '', 'no archive at all');
    archive('2026-07-01');
    assert.equal(await text({ ids: [11] }), `This visitor can also be in 1 archive file in ${ONE}, and nothing is deleted there.`);
    archive('2026-08-01', { dir: TWO });
    archive('2026-09-01', { dir: TWO });
    assert.equal(await text({ ids: [11] }), `This visitor can also be in 3 archive files in ${ONE} and ${TWO}, and nothing is deleted there.`);
    archive('2026-09-01', { dir: THREE });
    assert.equal(await text({ ids: [11] }), `This visitor can also be in 4 archive files in ${ONE}, ${TWO} and 1 more folder, and nothing is deleted there.`);
});

test('an archive from before the first visit cannot hold the visitor, one with an earlier visit can', async () => {
    archive('2026-03-01', { status: 'done' }); // deleted what came before March: the first visit of visitor 2
    assert.equal(await text({ ids: [11] }), '');
    assert.match(await text({ ids: [12] }), /^This visitor can also be in 1 archive file /);
    assert.match(await text({ ids: [11, 12] }), /^These visitors can also be in 1 archive file /, 'one of them is enough');
    assert.match(await text({ before: '2026-07-01' }), /^These visitors can also be in 1 archive file /);
    archive(null); // took only lost and found reports
    assert.equal(await text({ ids: [11] }), '');
    assert.equal(await text({ ids: [99] }), '', 'a sign off that is not there');
});

test('a file that is gone does not count, and what nobody can see now is told as not known', async () => {
    archive('2026-07-01', { onDisk: false });
    archive('2026-07-01', { state: 'deleted', onDisk: false });
    archive('2026-07-01', { state: 'expired', onDisk: false });
    assert.equal(await text({ ids: [11] }), '', 'the folder is there and the files are not');
    // the drive of this archive is in a drawer
    archive('2026-07-01', { dir: path.join(folder, 'not connected'), onDisk: false });
    assert.equal(await text({ ids: [11] }), `It could not be checked whether this visitor is also in 1 archive file in ${path.join(folder, 'not connected')}.`);
    archive('2026-07-01', { dir: TWO });
    assert.equal(await text({ ids: [11, 12] }), `These visitors can also be in 1 archive file in ${TWO}, and nothing is deleted there. It could not be checked whether these visitors are also in 1 more archive file in ${path.join(folder, 'not connected')}.`);
});

test('a drive without an answer, an archive that is being written, and an unfinished file are not known', async (t) => {
    archive('2026-07-01');
    t.mock.method(folderTest, 'filesThere', async (list) => list.map(() => null));
    assert.match(await text({ ids: [11] }), /^It could not be checked whether this visitor is also in 1 archive file in /);
    t.mock.restoreAll();
    db.exec('DELETE FROM visitor_archives');
    archive('2026-07-01', { status: 'running', state: 'none', onDisk: false });
    archive('2026-07-01', { status: 'interrupted', state: 'partial', onDisk: false });
    assert.match(await text({ ids: [11] }), /^It could not be checked whether this visitor is also in 2 archive files in /);
});

test('an IT admin gets the page and not the folder, IT staff and strangers get nothing', async () => {
    archive('2026-07-01');
    assert.equal(await text({ ids: [11] }, 'IT_admin'), 'This visitor can also be in 1 archive file of the Visitor Data Archive page, and nothing is deleted there.');
    assert.deepEqual([(await ask({ ids: [11] }, 'IT_staff')).statusCode, (await ask({ ids: [11] }, null)).body.text], [403, undefined]);
    for (const body of [undefined, {}, { ids: [] }, { ids: ['1 OR 1=1'] }, { ids: [1.5] }, { ids: Array(5001).fill(1) }, { before: 'last week' }, { before: ['2026-07-01'] }]) assert.equal((await ask(body)).statusCode, 400, JSON.stringify(body)?.slice(0, 40));
    db.before = () => Object.assign(new Error('gone'), { code: 'ECONNREFUSED' });
    const failed = await ask({ ids: [11] });
    assert.deepEqual([failed.statusCode, failed.body.success], [500, false], 'no answer is no "nothing"');
});

// ---------------------------------------------------------------- the page
const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const NOT_KNOWN = 'It could not be checked whether an archive file holds a copy too.';

function page(answer) {
    const asked = [], windows = [];
    const context = vm.createContext({ console: { log() {}, error() {}, debug() {} }, AbortSignal, document: { querySelector: () => null }, sessionStorage: { getItem: () => 'staff' }, dialogClosed: async () => {},
        fetch: async (url, options) => { asked.push([url, JSON.parse(options.body)]); return { json: async () => { const got = await answer(); if (got instanceof Error) throw got; return got; } }; },
        showPasswordPrompt: (question) => { windows.push(question); return new Promise(() => {}); } });
    vm.runInContext(script('feedbackDeletion.js'), context);
    return { context, asked, windows };
}

test('the question says it before the password is asked for, and stays as it was when there is no such file', async () => {
    const says = `This visitor can also be in 1 archive file in ${ONE}, and nothing is deleted there.`;
    for (const [answer, middle] of [[{ success: true, text: '' }, ''], [{ success: true, text: says }, `${says} `], [{ success: false, error: 'no database' }, `${NOT_KNOWN} `], [{ error: 'Not found' }, `${NOT_KNOWN} `], [new TypeError('Failed to fetch'), `${NOT_KNOWN} `]]) {
        for (const open of ['deleteFeedback', 'deleteArchiveFeedback']) {
            const p = page(async () => answer);
            await p.context[open]('5');
            assert.deepEqual(p.asked, [['/api/admin/visitor-archive/copies', { ids: [5] }]]);
            assert.deepEqual(p.windows, [`Delete feedback 5?\n\nIt is removed for good and cannot be undone. ${middle}Enter your password to confirm.`]);
        }
    }
});

test('two quick presses open one window, for the last one', async () => {
    const answers = [];
    const p = page(() => new Promise((resolve) => { answers.push(() => resolve({ success: true, text: '' })); }));
    const both = [p.context.deleteFeedback(5), p.context.deleteFeedback(6)];
    await new Promise(setImmediate);
    answers[1]();
    answers[0]();
    await Promise.all(both);
    assert.deepEqual(p.windows.map((question) => question.split('\n')[0]), ['Delete feedback 6?']);
});

test('the window of the permanent deletion shows the same sentence under its list', async () => {
    const line = { hidden: true, textContent: '' };
    const part = () => ({ addEventListener() {}, focus() {} });
    const dialog = { setAttribute() {}, querySelector: (what) => (what === '.archive-delete-copies' ? line : part()), querySelectorAll: () => [], addEventListener() {}, showModal() {}, remove() {} };
    const asked = [];
    const context = vm.createContext({ console: { log() {}, error() {} }, showNotification() {}, archiveCopies: async (which) => { asked.push(structuredClone(which)); return 'These visitors can also be in 2 archive files.'; },
        document: { createElement: () => dialog, body: { appendChild() {} }, activeElement: null, querySelectorAll: () => [{ value: '5' }, { value: '6' }],
            getElementById: (id) => ({ 'bulk-delete-date': { value: '2026-09-30' }, 'preview-number': { textContent: '3' } })[id] || null } });
    vm.runInContext(script('archiveDeletion.js'), context);
    for (const [work, which] of [['deleteSelectedArchive', { ids: [5, 6] }], ['bulkDeleteByDate', { before: '2026-09-30' }]]) {
        Object.assign(line, { hidden: true, textContent: '' });
        await context[work]();
        assert.deepEqual([asked.pop(), line], [which, { hidden: false, textContent: 'These visitors can also be in 2 archive files.' }]);
    }
    assert.match(dialog.innerHTML, /<\/ul>\s*<p class="archive-delete-copies" hidden><\/p>/);
    Object.assign(line, { hidden: true, textContent: '' });
    context.showDeletionConfirmationModal(1, 'selected');
    assert.equal(line.hidden, true, 'nothing to say, no empty line');
});
// <Jun Kai end>
