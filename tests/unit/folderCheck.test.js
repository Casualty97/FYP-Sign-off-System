// Owner: Role 3, Jun Kai.
// Unit tests for the button "Check folder" on the Visitor Data Archive page: the real route writes a test file, and the
// page only says "Ready" when one was written. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');

const dbFile = require.resolve('../../backend/core/db'); // nothing here asks the database
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { sidePool: () => ({}) } };
const router = require('../../backend/features/archive/visitorRoutes');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-check-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// the last step of the route, after the sign in checks that auditRoutes.test.js looks at
async function press(folder) {
    const steps = router.stack.find((layer) => layer.route && layer.route.path === '/folder-check').route.stack;
    let answer = null;
    await steps.at(-1).handle({ body: { folder } }, { status() { return this; }, json: (body) => { answer = body; } });
    return answer.folder;
}

function shown(folder) {
    const parts = { 'va-folder-status-pill': {}, 'va-folder-status-text': {} };
    const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, uiPill: (tone, word) => `${tone}: ${word}`,
        document: { getElementById: (id) => parts[id], querySelector: () => null, querySelectorAll: () => [], addEventListener() {} } });
    vm.runInContext(source, page, { filename: 'visitorArchive.js' });
    page.vaRenderFolderStatus(folder);
    return [parts['va-folder-status-pill'].innerHTML, parts['va-folder-status-text'].textContent];
}

test('the button writes a test file and deletes it, and only then the page says Ready', async () => {
    const folder = await press(TMP);
    assert.deepEqual([folder.tested, folder.writable, fs.readdirSync(TMP)], [true, true, []]);
    const [pill, text] = shown(folder);
    assert.equal(pill, 'ok: Ready');
    assert.match(text, / free of .+\. A test file was written and deleted again\.$/);
    assert.deepEqual(shown({ ...folder, tested: false, isDefault: true, freeBytes: null }), ['muted: Not tested', 'Default folder. Press Check folder to write a test file.']);
});

test('a folder that takes no file is a problem, although Windows calls it writable', async (t) => {
    t.mock.method(fs.promises, 'writeFile', async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); });
    assert.deepEqual(shown(await press(TMP)), ['down: Problem', 'The server cannot write to this folder.']);
});

test('a folder that does not exist yet is not made by the check', async () => {
    const [pill, text] = shown(await press(path.join(TMP, 'later')));
    assert.equal(pill, 'info: Will be created');
    assert.match(text, /^It does not exist yet\. The first archive creates it\./);
    assert.deepEqual(fs.readdirSync(TMP), []);
});
// <Jun Kai end>
