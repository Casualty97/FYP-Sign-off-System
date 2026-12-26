// Owner: Role 3, Jun Kai.
// Unit tests for how much work a boomerang may cost the server (backend/features/feedback/boomerangLimits.js): the kind and
// the size of a frame, and how many are made at a time. Through the real route, with a temp uploads folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

// sharp as it is, or with GIFs that are only finished when a test says so. A frame is then a name after the first bytes of a
// PNG, and a GIF is simply its frames in a row, so the saved file shows whose frames it was made from. A frame called
// "broken" cannot be read
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const names = (bytes) => String(bytes).split(String(PNG)).slice(1);
let making = null;
const asked = []; // what each of those GIFs was asked to be
const read = { now: 0, most: 0, frames: [] };
async function readFrame(input) {
    read.frames.push(...names(input));
    read.most = Math.max(read.most, ++read.now);
    await settle(1);
    read.now--;
    if (names(input)[0] === 'broken') throw new Error('not a picture');
    return input;
}
require.cache[require.resolve('sharp')].exports = (input, options) => {
    if (!making) return sharp(input, options);
    const picture = { rotate: () => picture, png: () => picture, toBuffer: () => readFrame(input) };
    const gif = { toBuffer: () => new Promise((resolve, reject) => { making.push({ frames: names(Buffer.concat(input)).join(' '), finish: () => resolve(Buffer.concat(input)), fail: () => reject(new Error('a broken frame')) }); }) };
    return Array.isArray(input) ? { gif: (options) => { asked.push(options); return gif; } } : picture;
};
const kiosk = create();
const NOT_SAVED = 'Your photo could not be saved, but your answers are still here. Go back and continue without a photo, or ask a staff member.';
test.after(async () => { await settle(); kiosk.remove(); });

const url = (bytes, type = 'png') => `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
const named = (name) => url(Buffer.concat([PNG, Buffer.from(name)]));
const frame = async (width, height, type = 'png') => url(await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 90, b: 60 } } }).toFormat(type).toBuffer(), type);
const save = (boomerangFrames, boomerangFrameDelayMs = 90) => request(kiosk, 'POST', '/api/feedback/save-processed-photo', {
    waitMs: 10000, body: { photo: null, boomerangFrames, boomerangFrameDelayMs, userName: 'Siti', device: 'desktop', theme: 'nature', captureMode: 'boomerang', expectedFormat: 'gif' }
});
const saved = (answer) => fs.readFileSync(path.join(kiosk.uploads, 'processed', answer.body.filename));

test('a frame may have 500,000 pixels, and one with more is refused without making a GIF', async () => {
    const files = () => fs.readdirSync(path.join(kiosk.uploads, 'processed'));
    // the page sends frames of 480 x 270 and 360 x 450
    for (const [width, height] of [[480, 270], [360, 450], [800, 625]]) {
        const answer = await save([await frame(width, height, 'png'), await frame(width, height, 'jpeg')]);
        assert.equal(answer.status, 200, answer.text);
        const { format, pages } = await sharp(saved(answer), { animated: true }).metadata();
        assert.deepEqual([format, pages], ['gif', 2], `${width} x ${height}`);
    }
    const before = files();
    for (const type of ['png', 'jpeg']) {
        const answer = await save([await frame(480, 270, type), await frame(800, 626, type)]);
        assert.deepEqual([answer.status, answer.body], [500, { error: NOT_SAVED }], type);
    }
    assert.deepEqual(files(), before);
});

test('a frame with far more parts than a real picture has is not read', async () => {
    const jpeg = Buffer.from((await frame(480, 270, 'jpeg')).split(',')[1], 'base64');
    // the bytes a part starts with, put behind the picture, where they change nothing in it. The picture has one part itself
    const answers = [];
    for (const more of [199, 200]) answers.push(await save([await frame(480, 270), url(Buffer.concat([jpeg, Buffer.from('ffda'.repeat(more), 'hex')]), 'jpeg')]));
    assert.deepEqual(answers.map((answer) => answer.status), [200, 500]);
});

test('only a real PNG or JPEG is read, whatever the sender calls it', async () => {
    const drawing = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="red"/></svg>');
    const picture = async (type) => Buffer.from((await frame(480, 270, type)).split(',')[1], 'base64');
    const files = () => fs.readdirSync(path.join(kiosk.uploads, 'processed'));
    const before = files();
    for (const [kind, bytes] of Object.entries({ svg: drawing, gif: await picture('gif'), webp: await picture('webp'), text: Buffer.from('hello'), nothing: Buffer.alloc(0) })) {
        for (const type of ['png', 'jpeg']) {
            const answer = await save([await frame(480, 270), url(bytes, type)]);
            assert.deepEqual([answer.status, answer.body], [500, { error: NOT_SAVED }], `${kind} as ${type}`);
        }
    }
    assert.deepEqual(files(), before);
});

test('the time between two frames is what was sent, as a number or as text, from 40 to 300 ms, and 90 ms for anything else', async () => {
    const frames = [await frame(8, 8), await frame(8, 8)];
    for (const [sent, time] of [[120, 120], ['120', 120], [1, 40], ['9000', 300], ['fast', 90], [null, 90], [[120], 90], [{ toString: 1 }, 90]]) {
        const answer = await save(frames, sent);
        assert.equal(answer.status, 200, answer.text);
        assert.deepEqual((await sharp(saved(answer), { animated: true }).metadata()).delay, [time, time], JSON.stringify(sent));
    }
});

test('two boomerangs are made at a time, the others wait for their turn, and every visitor gets the right one', async () => {
    making = [];
    const visitor = (name) => save([named(`${name}1`), named(`${name}2`)]);
    const answers = {};
    for (const name of ['a', 'b', 'c', 'd', 'e']) visitor(name).then((answer) => { answers[name] = answer; });
    const step = async (i, end) => { making[i][end](); await settle(); return [making.map((gif) => gif.frames), Object.keys(answers)]; };
    await settle();
    assert.deepEqual(making.map((gif) => gif.frames), ['a1 a2', 'b1 b2']);
    assert.equal(read.most, 2, 'each boomerang reads its frames one after the other');
    // the second one is done first: the next in line takes its place, and only that one
    assert.deepEqual(await step(1, 'finish'), [['a1 a2', 'b1 b2', 'c1 c2'], ['b']]);
    // one that fails gives its place away too
    assert.deepEqual(await step(0, 'fail'), [['a1 a2', 'b1 b2', 'c1 c2', 'd1 d2'], ['b', 'a']]);
    assert.deepEqual(await step(2, 'finish'), [['a1 a2', 'b1 b2', 'c1 c2', 'd1 d2', 'e1 e2'], ['b', 'a', 'c']]);
    await step(4, 'finish');
    await step(3, 'finish');
    assert.deepEqual(Object.entries(answers).map(([name, answer]) => [name, answer.status, answer.status === 200 ? names(saved(answer)).join(' ') : answer.body.error]), [
        ['b', 200, 'b1 b2'], ['a', 500, NOT_SAVED], ['c', 200, 'c1 c2'], ['e', 200, 'e1 e2'], ['d', 200, 'd1 d2']
    ]);
    // with nobody left in line both places are free again, not more and not fewer
    making = [];
    const later = ['f', 'g', 'h'].map(visitor);
    await settle();
    assert.equal(making.length, 2);
    for (let i = 0; i < 3; i++) await step(i, 'finish');
    assert.deepEqual((await Promise.all(later)).map((answer) => answer.status), [200, 200, 200]);
    // a broken frame ends its boomerang at once, so none of its frames is still being read when the next one has the place
    read.frames = [];
    assert.equal((await save(['i1', 'broken', 'i3', 'i4'].map(named))).status, 500);
    await settle();
    assert.deepEqual(read.frames, ['i1', 'broken']);
    making = null;
});

// 18 frames of the page took 7 seconds with 7 and 1.4 seconds with 4, and everybody in line waits for them
test('a GIF is made with little work, and keeps all its frames and colours', () => {
    assert.ok(asked.length > 5);
    for (const { effort, colours, keepDuplicateFrames } of asked) assert.deepEqual([effort, colours, keepDuplicateFrames], [4, 256, true]);
});
// <Jun Kai end>
