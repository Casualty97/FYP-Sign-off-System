// Owner: Role 3, Jun Kai.
// Unit tests for the delete of one photo file (backend/features/archive/photoDelete.js): the answer is only "gone" when the
// file is really gone. The files lie in a temporary folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { deletePhoto } = require('../../backend/features/archive/photoDelete');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-delete-test-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const photo = (name) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, 'photo');
    return file;
};
const failing = (code) => Object.assign(new Error(`${code}: operation not permitted, unlink 'C:\\uploads\\Mei_Lin.png'`), code ? { code } : {});

test('a photo is deleted, and one that is not there any more counts as gone too', async () => {
    const file = photo('a.png');
    assert.equal(await deletePhoto(file), null);
    assert.equal(fs.existsSync(file), false);
    assert.equal(await deletePhoto(file), null);
});

test('a photo in a folder that is missing is not called gone', async () => {
    assert.equal(await deletePhoto(path.join(folder, 'not-connected', 'a.png')), 'ENOENT');
});

test('a photo that another program holds for a moment is tried again and goes', async (t) => {
    const file = photo('held.png');
    const real = fs.promises.unlink;
    const answers = ['EBUSY', 'EPERM'];
    const unlink = t.mock.method(fs.promises, 'unlink', (target) => (answers.length ? Promise.reject(failing(answers.shift())) : real.call(fs.promises, target)));
    const start = performance.now();
    assert.equal(await deletePhoto(file), null);
    assert.ok(performance.now() - start > 150, 'the other program gets time to finish between the tries');
    assert.equal(unlink.mock.callCount(), 3);
    assert.equal(fs.existsSync(file), false);
});

test('a photo the other server deleted at the same moment is gone, although this delete was refused at first', async (t) => {
    const file = photo('both.png');
    const real = fs.promises.unlink;
    let first = true;
    t.mock.method(fs.promises, 'unlink', async (target) => {
        await real.call(fs.promises, target); // the other server's delete: the second time there is nothing left
        if (first) { first = false; throw failing('EPERM'); }
    });
    assert.equal(await deletePhoto(file), null);
});

test('a photo that stays held answers with the code only, never with the path', async (t) => {
    const file = photo('stuck.png');
    const unlink = t.mock.method(fs.promises, 'unlink', () => Promise.reject(failing('EBUSY')));
    assert.equal(await deletePhoto(file), 'EBUSY');
    assert.equal(unlink.mock.callCount(), 3);
    assert.equal(fs.existsSync(file), true);
    unlink.mock.mockImplementation(() => Promise.reject(failing('')));
    assert.equal(await deletePhoto(file), 'unknown error');
});

test('a folder with the name of a photo is never deleted', async () => {
    const file = path.join(folder, 'folder.png');
    fs.mkdirSync(file);
    fs.writeFileSync(path.join(file, 'inside.txt'), 'stays');
    assert.match(await deletePhoto(file), /^E[A-Z]+$/);
    assert.equal(fs.readFileSync(path.join(file, 'inside.txt'), 'utf8'), 'stays');
});
// <Jun Kai end>
