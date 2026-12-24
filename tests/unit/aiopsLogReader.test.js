// Owner: Role 3, Jun Kai.
// Unit tests for the log reader behind the log detectors: the tail at the start, new lines, rotation, the 7-day cut
// and the known templates. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLogReader, KEEP_MS, MAX_EVENTS } = require('../../backend/features/aiops/logReader');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-log-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

const NOW = Date.parse('2026-11-11T06:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const line = (agoMs, message, { process = 'server', level = 'warn' } = {}) => `${JSON.stringify({ at: new Date(NOW - agoMs).toISOString(), process, level, message })}\n`;
let count = 0;
const fileWith = (name, text) => {
    const file = path.join(TMP, `${name}-${count++}.jsonl`);
    fs.writeFileSync(file, text);
    return file;
};
const messages = (reader, hours) => reader.events(hours).map((e) => e.message);

test('the reader loads without the database', () => {
    const loaded = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/'));
    assert.deepEqual(loaded.filter((file) => /backend\/(core\/db|features\/health\/checks)\.js$/.test(file)), []);
});

test('load reads the tail of each file, skips bad lines and anything older than 7 days, newest last', () => {
    const server = fileWith('server', line(8 * 24 * HOUR, 'too old') + line(6 * 24 * HOUR, 'disk 91% full') + 'not json\n' + '\n'
        + '{"at":"never","process":"server","level":"warn","message":"bad time"}\n' + '{"at":"2026-11-11T05:00:00.000Z","level":"warn"}\n'
        + line(2 * HOUR, 'kiosk timed out after 5000 ms'));
    const kiosk = fileWith('kiosk', line(1 * HOUR, 'photo upload failed', { process: 'kiosk', level: 'error' }));
    const reader = createLogReader([server, kiosk, path.join(TMP, 'missing.jsonl')], { now: () => new Date(NOW) });
    reader.load();
    assert.deepEqual(messages(reader, 24), ['kiosk timed out after 5000 ms', 'photo upload failed']);
    assert.deepEqual(messages(reader, 24 * 7), ['disk 91% full', 'kiosk timed out after 5000 ms', 'photo upload failed']);
    assert.deepEqual(messages(reader, 0.5), [], 'nothing in the last half hour');
    const [first, second] = reader.events(24);
    assert.deepEqual(Object.keys(first), ['at', 'process', 'level', 'message']);
    assert.deepEqual(second, { at: new Date(NOW - HOUR).toISOString(), process: 'kiosk', level: 'error', message: 'photo upload failed' });
    assert.equal(Math.round(reader.historyHours()), 6 * 24);
});

test('readNew picks up only whole new lines, follows a file that appears later and drops old lines', () => {
    const server = fileWith('server', line(3 * HOUR, 'first'));
    const later = path.join(TMP, 'later.jsonl');
    const reader = createLogReader([server, later], { now: () => NOW });
    reader.load();
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['first']);
    const second = line(2 * HOUR, 'second');
    fs.appendFileSync(server, second.slice(0, 25)); // a line still being written
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['first'], 'a half line waits');
    fs.appendFileSync(server, second.slice(25));
    fs.writeFileSync(later, line(1 * HOUR, 'third', { process: 'kiosk' }));
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['first', 'second', 'third']);
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['first', 'second', 'third'], 'nothing is read twice');
    fs.appendFileSync(server, line(KEEP_MS + HOUR, 'ancient') + line(0.5 * HOUR, 'fourth'));
    reader.readNew();
    assert.deepEqual(messages(reader, 24 * 7), ['first', 'second', 'third', 'fourth'], 'the 7-day cut applies to new lines too');
});

test('a line that is only for the count on the Email page is handed to nobody', () => {
    const file = fileWith('server', line(3 * HOUR, 'held back', { level: 'info' }) + line(2 * HOUR, 'a warning'));
    const reader = createLogReader([file], { now: () => NOW });
    reader.load();
    fs.appendFileSync(file, line(1 * HOUR, 'held back', { level: 'info' }) + line(1 * HOUR, 'an error', { level: 'error' }));
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['a warning', 'an error']);
});

test('a rotated file is followed: the lines written before the rotation come from the .1 file', () => {
    const server = fileWith('server', line(5 * HOUR, 'a'));
    const reader = createLogReader([server], { now: () => NOW });
    reader.load();
    fs.appendFileSync(server, line(4 * HOUR, 'b, written after the last read and before the rotation'));
    fs.renameSync(server, `${server}.1`);
    fs.writeFileSync(server, line(3 * HOUR, 'c'));
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['a', 'b, written after the last read and before the rotation', 'c']);
    fs.appendFileSync(server, line(2 * HOUR, 'd'));
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['a', 'b, written after the last read and before the rotation', 'c', 'd']);
    const again = createLogReader([server], { now: () => NOW });
    again.load();
    assert.deepEqual(messages(again, 24), messages(reader, 24), 'a .1 file that is there at the start is read too');

    // a rotation where the fresh file happens to be exactly as big as what was read of the old one: the file identity
    // tells them apart (where the file system has one)
    if (fs.statSync(server, { bigint: true }).ino) {
        fs.renameSync(server, `${server}.1`);
        fs.writeFileSync(server, line(1 * HOUR, 'e') + line(1 * HOUR, 'f'));
        reader.readNew();
        assert.deepEqual(messages(reader, 24).slice(-3), ['d', 'e', 'f']);
    }
});

test('load reads only the last 2 MB of a big file and starts at a whole line', () => {
    const big = fileWith('big', line(23 * HOUR, 'start'.padEnd(3 * 1024 * 1024, '.')) + line(22 * HOUR, 'after'));
    const reader = createLogReader([big], { now: () => NOW });
    reader.load();
    assert.deepEqual(messages(reader, 24), ['after']);
    fs.appendFileSync(big, line(21 * HOUR, 'later'));
    reader.readNew();
    assert.deepEqual(messages(reader, 24), ['after', 'later']);
});

test('the events carry how far back the lines go and which files could not be read', (t) => {
    let clock = NOW;
    const load = (...files) => { const reader = createLogReader(files, { now: () => clock }); reader.load(); return reader; };
    const reach = (...files) => load(...files).events(1).reach;
    const long = (agoMs) => line(agoMs, 'start'.padEnd(3 * 1024 * 1024, '.'));
    const whole = fileWith('whole', line(100 * HOUR, 'old') + line(HOUR, 'new'));
    const big = fileWith('cut', long(23 * HOUR) + line(22 * HOUR, 'after') + line(HOUR, 'new'));
    const all = { from: null, to: NOW, missing: [], unread: [] };
    assert.deepEqual(reach(whole), all);
    assert.deepEqual(Object.keys(load(whole).events(1)), ['0'], 'the detectors see a plain list');
    // the file that was cut decides, not the oldest line of the other one
    for (const files of [[whole, big], [big, whole]]) assert.deepEqual(reach(...files), { ...all, from: NOW - 22 * HOUR });
    assert.ok(load(whole, big).historyHours() > 99);
    // no whole line in the part that was read
    assert.deepEqual(reach(fileWith('one', long(HOUR))).from, NOW);
    // the older file that was rotated out: what was in the one before it is gone
    const second = (older, newer) => { const file = fileWith('rotated', newer); fs.writeFileSync(`${file}.1`, older); return reach(file).from; };
    assert.equal(second(line(9 * HOUR, 'a') + line(8 * HOUR, 'b'), line(HOUR, 'c')), NOW - 9 * HOUR);
    assert.equal(second(long(9 * HOUR) + line(8 * HOUR, 'b'), line(HOUR, 'c')), NOW - 8 * HOUR);
    assert.equal(second(line(9 * HOUR, 'a'), long(3 * HOUR) + line(2 * HOUR, 'c')), NOW - 2 * HOUR);
    // a file that is not there, that is no file, that cannot be opened, and one that comes and goes
    const gone = path.join(TMP, 'gone.jsonl'), folder = path.join(TMP, 'folder.jsonl');
    fs.mkdirSync(folder);
    assert.deepEqual(reach(gone, folder, whole), { ...all, missing: [gone], unread: [folder] });
    assert.deepEqual(createLogReader([whole], { now: () => NOW }).events(1).reach, { ...all, to: null, unread: [whole] }, 'never read');
    const reader = load(gone);
    fs.writeFileSync(gone, line(2 * HOUR, 'first'));
    const open = t.mock.method(fs, 'openSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    assert.deepEqual(reach(whole), { ...all, unread: [whole] });
    reader.readNew();
    assert.deepEqual(reader.events(9).reach, { ...all, unread: [gone] });
    open.mock.restore();
    reader.readNew();
    assert.deepEqual([messages(reader, 9), reader.events(9).reach], [['first'], all]);
    fs.rmSync(gone);
    reader.readNew();
    assert.deepEqual(reader.events(9).reach, { ...all, missing: [gone] });
    // the start stays when more lines come, and of two files that were cut the later start counts
    const cut = load(big);
    fs.appendFileSync(big, line(0, 'more'));
    cut.readNew();
    assert.equal(cut.events(1).reach.from, NOW - 22 * HOUR);
    const other = fileWith('cut', long(5 * HOUR) + line(4 * HOUR, 'x'));
    for (const files of [[big, other], [other, big]]) assert.equal(reach(...files).from, NOW - 4 * HOUR);
    // the lines go no further than the last read, which stops while the detection is off
    clock += HOUR;
    assert.equal(reader.events(9).reach.to, NOW);
    reader.readNew();
    assert.equal(reader.events(9).reach.to, NOW + HOUR);
    clock = NOW;
    // a flood pushes the oldest lines out of the memory
    fs.writeFileSync(gone, line(2 * HOUR, 'first') + line(HOUR, 'm').repeat(MAX_EVENTS));
    reader.readNew();
    assert.equal(reader.events(9).reach.from, NOW - HOUR);
});

test('known() holds the templates seen before a moment, with the numbers masked', () => {
    const server = fileWith('server', line(30 * HOUR, 'disk 91% full') + line(29 * HOUR, 'disk 85% full') + line(1 * HOUR, 'kiosk timed out after 5000 ms'));
    const reader = createLogReader([server], { now: () => NOW });
    reader.load();
    const before = reader.known(NOW - 24 * HOUR);
    assert.equal(before.size, 1, 'two messages that differ only in their numbers are one template');
    const [template] = before;
    assert.doesNotMatch(template, /91|85/);
    assert.equal(reader.known(new Date(NOW)).size, 2);
    assert.equal(reader.known(NOW - 31 * HOUR).size, 0);
    assert.equal(createLogReader([], { now: () => NOW }).historyHours(), 0);
});
// <Jun Kai end>
