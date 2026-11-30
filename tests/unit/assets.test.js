// Owner: Role 4, Ryan.
const test = require('node:test');
const assert = require('node:assert/strict');
const { BluetoothTracker } = require('../../backend/features/assets/tracker');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BluetoothSettingsStore, validateSettings } = require('../../backend/features/assets/store');
const ID = '7b9e1001-4c6a-4f52-9a83-28b176db1020';
const asset = { bluetoothId: ID.toUpperCase(), name: 'Test asset' };

function setup() {
    let clock = 1000000;
    const tracker = new BluetoothTracker({ now: () => clock });
    tracker.setScanner('running', 'Running');
    const report = fields => tracker.report({ service_uuids: [ID], rssi: -52, address: 'A', ...fields }, [asset]);
    return { tracker, report, advance: ms => { clock += ms; tracker.heartbeat(); } };
}

test('registration alone has no detection timestamp', () => {
    const { tracker } = setup();
    const state = tracker.assetStatus({ ...asset, addedAt: '2026-11-11T00:00:00Z' });
    assert.equal(state.status, 'not_detected');
    assert.equal(state.lastSeen, null);
    assert.equal(state.rssi, null);
});
test('service identity survives a change of radio address and name', () => {
    const { tracker, report, advance } = setup();
    assert.equal(report(), true);
    assert.equal(tracker.assetStatus(asset).isDetected, true);
    advance(1000);
    report({ address: 'B', name: null });
    const state = tracker.assetStatus(asset);
    assert.equal(tracker.devices.size, 1);
    assert.equal(state.observedAddress, 'B');
    assert.equal(state.lastSeen, new Date(1001000).toISOString());
});
test('threshold includes the boundary and treats weak fresh readings separately', () => {
    const { tracker, report } = setup();
    report({ rssi: -75 });
    assert.equal(tracker.assetStatus(asset).status, 'nearby');
    report({ rssi: -76 });
    assert.equal(tracker.assetStatus(asset).status, 'weak_signal');
    assert.equal(tracker.assetStatus(asset).readingFresh, true);
    assert.equal(tracker.assetStatus(asset).isDetected, false);
});
test('expired detections retain last seen and require sustained advertisements to recover', () => {
    const { tracker, report, advance } = setup();
    report();
    const lastSeen = tracker.assetStatus(asset).lastSeen;
    advance(20000);
    const stale = tracker.assetStatus(asset);
    assert.equal(stale.status, 'not_detected');
    assert.equal(stale.readingFresh, false);
    assert.equal(stale.lastSeen, lastSeen);
    report();
    assert.equal(tracker.assetStatus(asset).status, 'recovering');
    advance(1000);
    report();
    assert.equal(tracker.assetStatus(asset).status, 'nearby');
});
test('fluctuating RSSI cannot clear the alarm on one stronger reading', () => {
    const { tracker, report, advance } = setup();
    const sample = (rssi, expected) => {
        advance(500);
        report({ rssi });
        assert.equal(tracker.assetStatus(asset).status, expected);
    };
    sample(-74, 'nearby');
    sample(-76, 'weak_signal');
    sample(-74, 'recovering');
    sample(-71, 'recovering');
    sample(-73, 'recovering');
    sample(-70, 'recovering');
    sample(-71, 'recovering');
    sample(-71, 'nearby');
});
test('a failed or stalled scanner never counts a tablet as detected nearby', () => {
    const { tracker, report } = setup();
    report();
    tracker.setScanner('error', 'Adapter off');
    assert.equal(tracker.assetStatus(asset).status, 'scanner_unavailable');
    assert.equal(tracker.assetStatus(asset).isDetected, false);
    const stalled = new BluetoothTracker({ now: () => 0 });
    stalled.setScanner('running', 'Running');
    stalled.now = () => 15001;
    assert.equal(stalled.scannerInfo().status, 'error');
    stalled.setScanner('starting', 'Starting');
    stalled.now = () => 30002;
    assert.equal(stalled.scannerInfo().status, 'error');
});
test('unknown services, invalid RSSI, and inactive assets never create detections', () => {
    const { tracker, report } = setup();
    assert.equal(report({ service_uuids: ['00000000-0000-4000-8000-000000000001'] }), false);
    for (const rssi of [null, '-52', NaN, 1, -128]) assert.equal(report({ rssi }), false);
    tracker.report({ service_uuids: [ID], rssi: -50 }, [{ ...asset, active: false }]);
    assert.equal(tracker.devices.size, 0);
    assert.equal(tracker.assetStatus({ bluetoothId: '02:00:00:00:00:01' }).status, 'unsupported_id');
});

function settingsFixture(t, extra = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esg-settings-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const options = { file: path.join(dir, 'bluetoothSettings.json'), defaults: { threshold: -75, timeoutMs: 3000 }, ...extra };
    return { options, store: new BluetoothSettingsStore(options) };
}
test('a new install preserves effective startup defaults until a website save', t => {
    const { options, store } = settingsFixture(t);
    assert.deepEqual(store.get(), options.defaults);
    assert.equal(fs.existsSync(options.file), false);
    const copy = store.get();
    copy.threshold = -1;
    assert.equal(store.get().threshold, -75);
});
test('saved website settings survive reload and override changed environment defaults', t => {
    const { options, store } = settingsFixture(t);
    store.save({ threshold: -62, timeoutSeconds: 4.5 });
    const restarted = new BluetoothSettingsStore({ ...options, defaults: { threshold: -90, timeoutMs: 20000 } });
    assert.deepEqual(restarted.get(), { threshold: -62, timeoutMs: 4500 });
    assert.equal(restarted.warning, null);
});
test('the documented input boundaries are accepted', () => {
    assert.deepEqual(validateSettings({ threshold: -127, timeoutSeconds: 1 }), { threshold: -127, timeoutMs: 1000 });
    assert.deepEqual(validateSettings({ threshold: 0, timeoutSeconds: 600 }), { threshold: 0, timeoutMs: 600000 });
});
test('invalid numbers, missing fields and wrong JSON types are rejected without altering the saved file', t => {
    const { options, store } = settingsFixture(t);
    store.save({ threshold: -75, timeoutSeconds: 3 });
    const before = fs.readFileSync(options.file, 'utf8');
    for (const payload of [null, [], {}, { threshold: '-75', timeoutSeconds: 3 },
        { threshold: null, timeoutSeconds: 3 }, { threshold: -75.5, timeoutSeconds: 3 },
        { threshold: -128, timeoutSeconds: 3 }, { threshold: 1, timeoutSeconds: 3 },
        { threshold: -75, timeoutSeconds: '3' }, { threshold: -75, timeoutSeconds: null },
        { threshold: -75, timeoutSeconds: 0.9 }, { threshold: -75, timeoutSeconds: 601 },
        { threshold: -75, timeoutSeconds: Infinity }]) {
        assert.throws(() => store.save(payload));
        assert.equal(fs.readFileSync(options.file, 'utf8'), before);
        assert.equal(store.get().timeoutMs, 3000);
    }
});
test('a disk failure does not update active settings', t => {
    const { store } = settingsFixture(t, { write: () => { throw new Error('Disk is full'); } });
    assert.throws(() => store.save({ threshold: -60, timeoutSeconds: 10 }), /Disk is full/);
    assert.deepEqual(store.get(), { threshold: -75, timeoutMs: 3000 });
});
test('invalid stored settings use defaults with a visible warning and recover on save', t => {
    const { options } = settingsFixture(t);
    fs.writeFileSync(options.file, '{broken');
    const store = new BluetoothSettingsStore(options);
    assert.deepEqual(store.get(), options.defaults);
    assert.match(store.warning, /could not be loaded/);
    store.save({ threshold: -70, timeoutSeconds: 5 });
    assert.equal(store.warning, null);
    assert.equal(new BluetoothSettingsStore(options).get().timeoutMs, 5000);
});
