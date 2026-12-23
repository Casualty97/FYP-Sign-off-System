// Owner: Role 3, Jun Kai.
// Unit tests for the photo name, stored photo path and kind of picture checks (backend/core/photoFiles.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { plainName, insideUploads, isPngOrJpeg, isGif, tooManyParts } = require('../../backend/core/photoFiles');

test('plainName keeps the names the kiosk really saves', () => {
    for (const name of [
        'ASDFGHJ_desktop_2026-01-29T08-14-47-838Z.png',
        'asdfghjkl__desktop_cute_processed_2026-01-29T09-22-22-037Z.png',
        '____desktop_2026-05-12T08-45-46-978Z.jpg', // a name in another script becomes underscores
        'anonymous_kiosk-1_ocean_processed_2026-11-25T10-00-00-000Z.gif'
    ]) assert.equal(plainName(name), name);
    assert.equal(plainName('  photo.png  '), 'photo.png', 'spaces around the name are dropped');
});

test('plainName refuses anything that could point outside the folder', () => {
    for (const name of [
        '../../backend/.env', '..\\..\\backend\\.env', 'photos/x.png', 'photos\\x.png', '/etc/passwd',
        'C:\\Windows\\win.ini', 'C:photo.png', '..', 'a..b.png', 'photo.png\0.txt', '', '   ', 'x'.repeat(256)
    ]) assert.equal(plainName(name), null, name);
    for (const value of [null, undefined, 42, {}, ['photo.png']]) assert.equal(plainName(value), null);
});

test('insideUploads gives the same file as before for stored paths, and null when they leave the folder', () => {
    const root = path.resolve('/kiosk/uploads');
    assert.equal(insideUploads('photos/a.png', root), path.join(root, 'photos', 'a.png'));
    assert.equal(insideUploads('processed/b.png', root), path.join(root, 'processed', 'b.png'));
    assert.equal(insideUploads('/photos/c.png', root), path.join(root, 'photos', 'c.png'), 'a leading slash still joins under uploads');
    assert.equal(insideUploads('photos/../photos/d.png', root), path.join(root, 'photos', 'd.png'));
    for (const stored of ['photos/../../backend/.env', '../x.png', 'photos/../..', '.', '', '   ', null, 7]) {
        assert.equal(insideUploads(stored, root), null, String(stored));
    }
});

test('isPngOrJpeg and isGif go by the first bytes of a picture', () => {
    const png = '89504e470d0a1a0a', jpeg = 'ffd8ff', gif = '474946383961', oldGif = '474946383761';
    const kinds = (hex) => [isPngOrJpeg(Buffer.from(hex, 'hex')), isGif(Buffer.from(hex, 'hex'))];
    for (const start of [png, jpeg]) assert.deepEqual([kinds(start), kinds(`${start}00aabb`)], [[true, false], [true, false]], start);
    for (const start of [gif, oldGif]) assert.deepEqual([kinds(start), kinds(`${start}00aabb`)], [[false, true], [false, true]], start);
    for (const start of [png, jpeg, gif]) {
        assert.deepEqual(kinds(start.slice(0, -2)), [false, false], `${start} without its last byte`);
        assert.deepEqual(kinds(`00${start}`), [false, false], `${start} one byte later`);
    }
    // a drawing (SVG), a WebP, a word that only starts like a GIF, and nothing at all
    for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'RIFF0000WEBPVP8 ', 'GIF8 is not a picture', '']) {
        assert.deepEqual(kinds(Buffer.from(text).toString('hex')), [false, false], text);
    }
});

test('tooManyParts lets 200 parts of a JPEG and 10,000 of a GIF pass, and a PNG has none', () => {
    const png = '89504e470d0a1a0a', jpeg = 'ffd8ff', gif = '474946383961', pass = 'ffda', picture = '002c';
    const tooMany = (start, part, times, between = '') => tooManyParts(Buffer.from(start + (between + part).repeat(times), 'hex'));
    for (const between of ['', '11']) {
        assert.deepEqual([0, 1, 20, 200, 201].map((times) => tooMany(jpeg, pass, times, between)), [false, false, false, false, true]);
        assert.deepEqual([0, 24, 10000, 10001].map((times) => tooMany(gif, picture, times, between)), [false, false, false, true]);
    }
    assert.equal(tooMany(jpeg, picture, 10001), false);
    assert.equal(tooMany(gif, pass, 10001), false);
    assert.equal(tooMany(png, pass + picture, 10001), false);
});
// <Jun Kai end>
