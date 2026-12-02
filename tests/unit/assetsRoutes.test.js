// Owner: Role 4, Ryan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const { createRequire } = require('module');
const { BluetoothTracker } = require('../../backend/features/assets/tracker');
const { BluetoothSettingsStore, validateSettings } = require('../../backend/features/assets/store');

test('asset HTTP routes require admin access and expose real reading state', async t => {
    const filename = path.resolve(__dirname, '../../backend/features/assets/routes.js');
    const realRequire = createRequire(filename);
    let records = [];
    let clock = 1000000;
    const tracker = new BluetoothTracker({ now: () => clock });
    tracker.setScanner('running', 'Running');
    const store = {
        BluetoothSettingsStore, validateSettings,
        readBluetoothAssets: () => records,
        addBluetoothAsset: asset => { records = [asset]; return records; },
        removeBluetoothAsset: id => { records = records.filter(asset => asset.bluetoothId !== id.toUpperCase()); return records; }
    };
    // Exercise the real admin guard; only database and radio dependencies are replaced.
    const authFilename = path.resolve(__dirname, '../../backend/core/auth.js');
    const authRequire = createRequire(authFilename);
    const authModule = { exports: {} };
    vm.runInNewContext(fs.readFileSync(authFilename, 'utf8'), {
        module: authModule, process: { env: {} }, Buffer,
        require: name => name === './db' ? {} : name === '../features/assets/bluetooth'
            ? { isDeviceNearby: () => false } : authRequire(name)
    }, { filename: authFilename });
    const guards = authModule.exports;
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'esg-settings-http-'));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const bluetoothFilename = path.resolve(__dirname, '../../backend/features/assets/bluetooth.js');
    const bluetoothRequire = createRequire(bluetoothFilename);
    const bluetoothModule = { exports: {} };
    class InjectedTracker {
        constructor(options) {
            tracker.threshold = options.threshold;
            tracker.timeoutMs = options.timeoutMs;
            return tracker;
        }
    }
    vm.runInNewContext(fs.readFileSync(bluetoothFilename, 'utf8'), {
        module: bluetoothModule, process: { env: {}, platform: process.platform },
        require: name => name === '../../core/paths' ? { ROOT: temporary, dataFile: name => path.join(temporary, name) }
            : name === './store' ? store : name === './tracker' ? { BluetoothTracker: InjectedTracker } : bluetoothRequire(name)
    }, { filename: bluetoothFilename });
    const bluetooth = bluetoothModule.exports;
    const moduleUnderTest = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module: moduleUnderTest,
        require: name => name === '../../core/auth' ? guards : name === './store' ? store : name === './bluetooth'
            ? bluetooth
            : realRequire(name)
    }, { filename });
    const app = realRequire('express')();
    app.use((req, res, next) => {
        if (req.headers['x-test-role']) req.session = { user: { role: req.headers['x-test-role'] === 'admin' ? 'system_admin' : 'viewer' } };
        next();
    });
    app.use('/api/admin', moduleUnderTest.exports);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/api/admin/assets`;
    for (const method of ['GET', 'POST', 'DELETE']) {
        const result = await fetch(method === 'DELETE' ? url + '/test' : url, { method });
        assert.equal(result.status, 403);
        assert.equal((await result.json()).error, 'Admin access required');
    }
    const noSettingsAccess = await fetch(url + '/settings', { method: 'PUT' });
    assert.equal(noSettingsAccess.status, 403);
    const forbidden = await fetch(url, { headers: { 'x-test-role': 'viewer' } });
    assert.equal(forbidden.status, 403);
    const headers = { 'x-test-role': 'admin', 'Content-Type': 'application/json' };
    let result = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ bluetoothId: 'not-a-uuid' }) });
    assert.equal(result.status, 400);
    const id = '7b9e1001-4c6a-4f52-9a83-28b176db1020';
    result = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ bluetoothId: id, name: '<Test>', notes: 'saved' }) });
    assert.equal(result.status, 200);
    let body = await result.json();
    assert.equal(body.assets[0].lastSeen, null);
    tracker.report({ service_uuids: [id], rssi: -52, name: 'Test', address: 'temporary' }, records);
    result = await fetch(url, { headers });
    assert.equal(result.headers.get('cache-control'), 'no-store');
    body = await result.json();
    assert.equal(body.assets[0].isDetected, true);
    assert.equal(body.assets[0].rssi, -52);
    assert.ok(body.assets[0].lastSeen);
    assert.equal(body.scanner.status, 'running');
    assert.equal(body.settings.threshold, -75);
    assert.equal(body.settings.alertEnabled, false);
    assert.equal(typeof body.assets[0].signalAgeMs, 'number');
    const putSettings = (payload, role = 'admin') => fetch(url + '/settings', {
        method: 'PUT', headers: { ...headers, 'x-test-role': role }, body: JSON.stringify(payload)
    });
    assert.equal((await putSettings({ threshold: -65, timeoutSeconds: 3 }, 'viewer')).status, 403);
    assert.equal((await putSettings({ threshold: -65, timeoutSeconds: 0 })).status, 400);
    assert.equal((await putSettings({ threshold: -65, timeoutSeconds: 3, alertEnabled: 'true' })).status, 400);
    result = await putSettings({ threshold: -65, timeoutSeconds: 3, alertEnabled: true });
    assert.equal(result.status, 200);
    const saved = await result.json();
    assert.equal(saved.settings.threshold, -65);
    assert.equal(saved.settings.timeoutSeconds, 3);
    assert.equal(saved.settings.alertEnabled, true);
    assert.equal(saved.scanner.threshold, -65);
    assert.equal(saved.scanner.timeoutMs, 3000);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const settingsFile = path.join(temporary, 'bluetoothSettings.json');
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).timeoutMs, 3000);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).alertEnabled, true);
    const legacySave = await putSettings({ threshold: -65, timeoutSeconds: 3 });
    assert.equal((await legacySave.json()).settings.alertEnabled, true);
    tracker.report({ service_uuids: [id], rssi: -70 }, records);
    result = await fetch(url, { headers });
    assert.equal((await result.json()).assets[0].status, 'weak_signal', 'new threshold applies to the running tracker');
    clock += 3000;
    tracker.heartbeat();
    result = await fetch(url, { headers });
    assert.equal((await result.json()).assets[0].status, 'not_detected', 'new timeout applies without a worker restart');
    fs.unlinkSync(settingsFile);
    fs.mkdirSync(settingsFile); // A directory at the target path forces a real atomic-write failure.
    result = await putSettings({ threshold: -90, timeoutSeconds: 10 });
    assert.equal(result.status, 500);
    result = await fetch(url, { headers });
    assert.equal((await result.json()).settings.threshold, -65, 'failed persistence leaves live settings unchanged');
    result = await fetch(url + '/' + id, { method: 'DELETE', headers });
    assert.equal((await result.json()).assets.length, 0);
});
