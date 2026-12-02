// Owner: Role 3, Jun Kai.
// Unit tests for the tablet names on the System Health page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const tabletNames = require('../../backend/features/health/tabletNames');

test('clean tidies the spaces, and an empty name means the device name again', () => {
    assert.deepEqual(tabletNames.clean('  Tablet   1 '), { name: 'Tablet 1' });
    assert.deepEqual(tabletNames.clean(''), { name: null });
    assert.deepEqual(tabletNames.clean('   '), { name: null });
    assert.deepEqual(tabletNames.clean(null), { name: null });
    assert.deepEqual(tabletNames.clean('7'), { name: '7' });
});

test('clean refuses long names, hidden characters and anything that is not text', () => {
    assert.match(tabletNames.clean('x'.repeat(tabletNames.MAX_LENGTH + 1)).error, /characters or fewer/);
    assert.equal(tabletNames.clean('x'.repeat(tabletNames.MAX_LENGTH)).name.length, tabletNames.MAX_LENGTH);
    assert.match(tabletNames.clean('Tab' + String.fromCharCode(7) + 'let').error, /cannot be shown/);
    assert.match(tabletNames.clean(12).error, /must be text/);
    assert.match(tabletNames.clean({ name: 'x' }).error, /must be text/);
});

test('takenBy finds the same name on another tablet, whatever the case', () => {
    const names = { 'dev-aaaaaa': 'Tablet 1', 'dev-bbbbbb': 'Entrance' };
    assert.equal(tabletNames.takenBy(names, 'dev-cccccc', 'tablet 1'), 'dev-aaaaaa');
    assert.equal(tabletNames.takenBy(names, 'dev-aaaaaa', 'Tablet 1'), null, 'keeping its own name is fine');
    assert.equal(tabletNames.takenBy(names, 'dev-cccccc', 'Tablet 2'), null);
});

test('sortDevices puts named tablets first in number order and keeps the rest as they came', () => {
    const devices = [
        { device_id: 'dev-new', name: null },
        { device_id: 'dev-10', name: 'Tablet 10' },
        { device_id: 'dev-old', name: null },
        { device_id: 'dev-2', name: 'tablet 2' },
        { device_id: 'dev-1', name: 'Tablet 1' }
    ];
    assert.deepEqual(tabletNames.sortDevices(devices).map((d) => d.device_id), ['dev-1', 'dev-2', 'dev-10', 'dev-new', 'dev-old']);
    assert.equal(devices[0].device_id, 'dev-new', 'the input list is not changed');
});

test('isDeviceId accepts what the kiosk heartbeat accepts', () => {
    assert.equal(tabletNames.isDeviceId('dev-267pfd6lmw1py7q4'), true);
    assert.equal(tabletNames.isDeviceId('smoke-tablet-01'), true);
    assert.equal(tabletNames.isDeviceId('x'), false);
    assert.equal(tabletNames.isDeviceId('../etc'), false);
});
// setName works on a temp file: paths.dataFile is pointed there for these tests and put back after each one
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../../backend/core/paths');

function withTempNames(start, run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tablet-names-'));
    const target = path.join(dir, 'tablet-names.json');
    if (start) fs.writeFileSync(target, JSON.stringify({ names: start }));
    const real = paths.dataFile;
    paths.dataFile = () => target;
    try {
        run(() => JSON.parse(fs.readFileSync(target, 'utf8')).names, target);
    } finally {
        paths.dataFile = real;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('setName saves a name and keeps the other tablets\' names', () => {
    withTempNames({ 'tablet-aaa1': 'Entrance' }, (saved) => {
        assert.deepEqual(tabletNames.setName('tablet-bbb2', '  Tablet   2 '), { name: 'Tablet 2' });
        assert.deepEqual(saved(), { 'tablet-aaa1': 'Entrance', 'tablet-bbb2': 'Tablet 2' });
    });
});

test('setName refuses a name another tablet already has, whatever the case', () => {
    withTempNames({ 'tablet-aaa1': 'Entrance' }, (saved) => {
        assert.deepEqual(tabletNames.setName('tablet-bbb2', 'entrance'), { error: 'Another tablet is already called "Entrance"', status: 409 });
        assert.deepEqual(saved(), { 'tablet-aaa1': 'Entrance' });
    });
});

test('setName takes back a name left by a tablet that is no longer known', () => {
    withTempNames({ 'tablet-gone': 'Entrance', 'tablet-kept': 'Hall' }, (saved) => {
        assert.deepEqual(tabletNames.setName('tablet-new1', 'Entrance', new Set(['tablet-new1', 'tablet-kept'])), { name: 'Entrance' });
        assert.deepEqual(saved(), { 'tablet-kept': 'Hall', 'tablet-new1': 'Entrance' });
    });
});

test('setName with an empty name clears only that tablet, and clearing an unnamed tablet writes nothing', () => {
    withTempNames({ 'tablet-aaa1': 'Entrance', 'tablet-bbb2': 'Hall' }, (saved, target) => {
        assert.deepEqual(tabletNames.setName('tablet-aaa1', ''), { name: null });
        assert.deepEqual(saved(), { 'tablet-bbb2': 'Hall' });
        const before = fs.readFileSync(target, 'utf8');
        assert.deepEqual(tabletNames.setName('tablet-none', null), { name: null });
        assert.equal(fs.readFileSync(target, 'utf8'), before);
    });
});

test('setName refuses a device id that is not one, and a built in key, and saves nothing', () => {
    withTempNames({ 'tablet-aaa1': 'Entrance' }, (saved) => {
        for (const id of ['__proto__', 'constructor', 'prototype', 'x', '../etc/passwd']) {
            assert.deepEqual(tabletNames.setName(id, 'Bad'), { error: 'Not a device id', status: 400 });
        }
        assert.deepEqual(saved(), { 'tablet-aaa1': 'Entrance' });
    });
});

test('a device id that matches an object method name is saved as a plain name', () => {
    withTempNames(null, (saved) => {
        assert.deepEqual(tabletNames.setName('hasOwnProperty', 'Odd one'), { name: 'Odd one' });
        assert.deepEqual(tabletNames.setName('tablet-bbb2', 'Hall'), { name: 'Hall' });
        assert.deepEqual(saved(), { hasOwnProperty: 'Odd one', 'tablet-bbb2': 'Hall' });
    });
});
// <Jun Kai end>
