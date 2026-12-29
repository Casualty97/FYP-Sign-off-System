// Owner: Role 3, Jun Kai.
// Unit tests for the JSON file helpers both servers use (backend/core/jsonFile.js, backend/core/paths.js): what a read
// sees while the other server saves the same file. On Windows the old file is gone for a moment before the new one gets
// its name. Runs on a copy of the two modules in a temp folder, so backend/data is never touched.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'json-file-'));
test.after(() => fs.rmSync(TOP, { recursive: true, force: true }));
for (const folder of ['backend/core', 'backend/config/defaults', 'backend/data']) fs.mkdirSync(path.join(TOP, folder), { recursive: true });
for (const name of ['jsonFile.js', 'paths.js']) fs.copyFileSync(path.join(__dirname, '../../backend/core', name), path.join(TOP, 'backend/core', name));
fs.writeFileSync(path.join(TOP, 'backend/config/defaults/a.json'), '{"from":"the default"}');
const { readJson, writeJsonAtomic } = require(path.join(TOP, 'backend/core/jsonFile'));
const paths = require(path.join(TOP, 'backend/core/paths'));
const FILE = path.join(TOP, 'backend/data/a.json');
const TEMP = `${FILE}.4711.tmp`;
const clear = () => { for (const name of fs.readdirSync(path.dirname(FILE))) fs.rmSync(path.join(path.dirname(FILE), name)); };

// the moment in the middle of a save: only the temp file is there, and it gets its name at the given look
function middleOfSave(t, method, look) {
    clear();
    fs.writeFileSync(TEMP, '{"from":"the save"}');
    const real = fs[method];
    let looks = 0;
    return t.mock.method(fs, method, (file, ...rest) => {
        if (file === FILE && ++looks === look) fs.renameSync(TEMP, FILE);
        return real(file, ...rest);
    });
}
const timed = (work) => { const start = performance.now(); const result = work(); return { result, ms: performance.now() - start }; };

test('a read in the middle of a save waits for the new file, and does not answer that there is none', (t) => {
    const reads = middleOfSave(t, 'readFileSync', 4);
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the save' });
    assert.equal(reads.mock.callCount(), 4);
});

test('the default file never takes the place of settings that are being saved', (t) => {
    middleOfSave(t, 'existsSync', 4);
    assert.equal(paths.dataFile('a.json'), FILE);
    assert.equal(fs.readFileSync(FILE, 'utf8'), '{"from":"the save"}');
});

test('a default that takes the place of a lost settings file is told in the log, and nothing is said on a new kiosk', (t) => {
    const lines = [];
    t.mock.method(console, 'warn', (...args) => lines.push(args.join(' ')));
    const ages = {}; // minutes before this process started
    const real = fs.statSync;
    t.mock.method(fs, 'statSync', (file, ...rest) => {
        const minutes = ages[path.basename(file)];
        return minutes === undefined ? real(file, ...rest) : { birthtimeMs: Date.now() - process.uptime() * 1000 - minutes * 60000 };
    });
    const others = (made) => {
        clear();
        Object.assign(ages, Object.fromEntries(Object.keys(ages).map((name) => [name, undefined])), made);
        for (const name of Object.keys(made)) fs.writeFileSync(path.join(path.dirname(FILE), name), '{}');
        lines.length = 0;
        paths.dataFile('a.json');
        assert.equal(fs.readFileSync(FILE, 'utf8'), '{"from":"the default"}');
        return [...lines];
    };
    // a new kiosk: its first hour, and what the installer and an update make before the first start
    for (const made of [{}, { 'form-ui.json': 59 }, { 'form-ui.json': -5 }, { 'form-ui.json.4711.tmp': 6000 }, { 'bluetoothAssets.json': 6000, 'update-checks.json': 6000 }]) assert.deepEqual(others(made), [], JSON.stringify(made));
    for (const name of ['parametersConfig.json', 'pledge-topics.json']) assert.equal(others({ [name]: 61 }).length, 1, name);
    assert.deepEqual(others({ 'form-ui.json': 61, 'bluetoothAssets.json': 1 }), ['⚠️ a.json was not in the data folder of the kiosk, so the built in one was copied there. When the kiosk had this file before, its settings are lost: check them on the admin page and save them again, or put the file back from a backup.']);
    paths.dataFile('a.json');
    assert.equal(lines.length, 1, 'once');
    // the other server was first: it says so
    fs.rmSync(FILE);
    t.mock.method(fs, 'copyFileSync', () => { fs.writeFileSync(FILE, '{}'); throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); });
    paths.dataFile('a.json');
    assert.equal(lines.length, 1);
    fs.copyFileSync.mock.restore();
    // a new kiosk gets these two when their page is opened, maybe days later
    for (const name of ['dashboard-layout.json', 'tablet-names.json']) {
        fs.copyFileSync(path.join(__dirname, '../../backend/config/defaults', name), path.join(TOP, 'backend/config/defaults', name));
        paths.dataFile(name);
    }
    assert.equal(lines.length, 1);
    clear();
});

test('a save that ends between the look and the list of the folder is found too', (t) => {
    clear();
    fs.writeFileSync(TEMP, '{"from":"the save"}');
    const real = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (...args) => { if (fs.existsSync(TEMP)) fs.renameSync(TEMP, FILE); return real(...args); });
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the save' });
});

test('a temp file that gets its name while its age is read is a save, not a leftover', (t) => {
    clear();
    fs.writeFileSync(TEMP, '{"from":"the save"}');
    const real = fs.statSync;
    t.mock.method(fs, 'statSync', (file, ...rest) => { if (file === TEMP && fs.existsSync(TEMP)) fs.renameSync(TEMP, FILE); return real(file, ...rest); });
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the save' });
});

test('a new kiosk without the file is told at once, also next to the temp file of an old crash or of another file', (t) => {
    clear();
    const folder = path.dirname(FILE);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    fs.writeFileSync(TEMP, '{"from":"a crash"}');
    fs.utimesSync(TEMP, old, old);
    const early = new Date(Date.now() + 60 * 60 * 1000);
    fs.writeFileSync(`${FILE}.4712.tmp`, '{"from":"a crash while the clock was wrong"}');
    fs.utimesSync(`${FILE}.4712.tmp`, early, early);
    fs.writeFileSync(path.join(folder, 'aa.json.4711.tmp'), '{}');
    fs.writeFileSync(path.join(folder, 'a.json.txt'), '{}');
    const reads = t.mock.method(fs, 'readFileSync');
    const log = t.mock.method(console, 'error', () => {});
    assert.equal(readJson(FILE, 'nothing'), 'nothing');
    assert.deepEqual([reads.mock.callCount(), log.mock.callCount()], [1, 0], 'it did not wait, and a file that was never saved is no fault');
    reads.mock.restore();
    const { ms } = timed(() => paths.dataFile('a.json'));
    assert.ok(ms < 250, `the default file is put there at once, after ${Math.round(ms)} ms`);
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the default' });
});

test('a save that never ends holds a read up for a moment only', () => {
    clear();
    fs.writeFileSync(TEMP, '{"from":"a save that hangs"}');
    const { result, ms } = timed(() => readJson(FILE, 'nothing'));
    assert.equal(result, 'nothing');
    assert.ok(ms >= 250 && ms < 2500, `${Math.round(ms)} ms`);
    const start = timed(() => paths.dataFile('a.json'));
    assert.ok(start.ms >= 250 && start.ms < 2500, `${Math.round(start.ms)} ms`);
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the default' });
});

test('a file Windows lists already but cannot open yet is waited for', (t) => {
    clear();
    fs.writeFileSync(FILE, '{"from":"the save"}');
    const real = fs.readFileSync;
    const until = performance.now() + 100;
    t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (performance.now() < until) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return real(file, ...rest);
    });
    assert.equal(fs.existsSync(FILE), true);
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the save' });
});

test('a save is tried again while the file is held or its place was taken, and ends at once when waiting cannot help', (t) => {
    clear();
    fs.writeFileSync(FILE, '{"from":"before"}');
    const real = fs.renameSync;
    let codes = ['EEXIST', 'EBUSY', 'EPERM', 'EACCES'], tries = 0; // a try that Windows itself refuses is not counted
    t.mock.method(fs, 'renameSync', (from, to) => {
        const code = codes.shift();
        if (code) { tries++; throw Object.assign(new Error(`${code}: made up, rename`), { code }); }
        real(from, to);
        tries++;
    });
    writeJsonAtomic(FILE, { from: 'the save' });
    assert.equal(tries, 5);
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'the save' });
    codes = ['ENOSPC'];
    assert.throws(() => writeJsonAtomic(FILE, { from: 'a save with a full disk' }), { code: 'ENOSPC' });
    assert.equal(tries, 6);
    assert.deepEqual(fs.readdirSync(path.dirname(FILE)), ['a.json']);
});

test('the log line about a file that cannot be read names the file and never quotes it', (t) => {
    clear();
    fs.writeFileSync(FILE, '{"token":MADEUP-SECRET-1"}');
    assert.throws(() => JSON.parse(fs.readFileSync(FILE, 'utf8')), /MADEUP/, 'the text of the JSON error does quote it');
    const lines = [];
    t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
    assert.equal(readJson(FILE, 'nothing'), 'nothing');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /a\.json: it is cut off or damaged$/);
});

test('the three extra bytes Notepad can put in front of a file do not make it a damaged one', () => {
    clear();
    fs.writeFileSync(FILE, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{"from":"Notepad"}')]));
    assert.deepEqual(readJson(FILE, 'nothing'), { from: 'Notepad' });
});
// <Jun Kai end>
