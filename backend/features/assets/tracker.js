// Owner: Role 4, Ryan.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normalizeId = value => String(value || '').trim().toUpperCase();
const RECOVERY_MARGIN_DB = 4;
const RECOVERY_HOLD_MS = 1000;

class BluetoothTracker {
    constructor({ now = Date.now, timeoutMs = 20000, threshold = -75 } = {}) {
        this.now = now;
        this.timeoutMs = timeoutMs;
        this.threshold = threshold;
        this.devices = new Map();
        this.scanner = { status: 'disabled', message: 'Bluetooth scanner is disabled.' };
        this.lastHeartbeat = null;
        this.changedAt = this.now();
    }
    setScanner(status, message) {
        this.scanner = { status, message };
        this.changedAt = this.now();
        if (status === 'running') this.lastHeartbeat = this.now();
    }
    heartbeat() { this.lastHeartbeat = this.now(); }
    configure(threshold, timeoutMs) {
        if (this.threshold === threshold && this.timeoutMs === timeoutMs) return;
        this.threshold = threshold;
        this.timeoutMs = timeoutMs;
        for (const reading of this.devices.values()) {
            reading.recoveryPending = reading.rssi < threshold || this.now() - reading.lastSeen >= timeoutMs;
            reading.strongSince = null;
        }
    }
    scannerInfo() {
        const stale = (this.scanner.status === 'running' && this.now() - this.lastHeartbeat > 15000)
            || (this.scanner.status === 'starting' && this.now() - this.changedAt > 15000);
        return {
            ...(stale ? { status: 'error', message: 'Scanner heartbeat was lost. Restart the application.' } : this.scanner),
            threshold: this.threshold, timeoutMs: this.timeoutMs
        };
    }
    report(advertisement, assets) {
        if (!advertisement || !Number.isInteger(advertisement.rssi) || advertisement.rssi < -127 || advertisement.rssi > 0) return false;
        const services = new Set((Array.isArray(advertisement.service_uuids) ? advertisement.service_uuids : []).filter(id => UUID.test(id)).map(normalizeId));
        let matched = false;
        for (const asset of assets) {
            const id = normalizeId(asset.bluetoothId);
            if (asset.active === false || !services.has(id)) continue;
            const now = this.now();
            const previous = this.devices.get(id);
            const expired = previous && now - previous.lastSeen >= this.timeoutMs;
            let recoveryPending = Boolean(expired || previous?.recoveryPending || advertisement.rssi < this.threshold);
            let strongSince = null;
            if (recoveryPending && advertisement.rssi >= Math.min(0, this.threshold + RECOVERY_MARGIN_DB)) {
                strongSince = expired ? now : (previous?.strongSince ?? now);
                if (now - strongSince >= RECOVERY_HOLD_MS) recoveryPending = false;
            }
            this.devices.set(id, {
                id, name: String(advertisement.name || '').slice(0, 160),
                rssi: advertisement.rssi, lastSeen: now, source: 'ble',
                recoveryPending, strongSince: recoveryPending ? strongSince : null,
                address: String(advertisement.address || '').slice(0, 80)
            });
            matched = true;
        }
        return matched;
    }
    assetStatus(asset) {
        const id = normalizeId(asset.bluetoothId);
        const reading = this.devices.get(id);
        const scanner = this.scannerInfo();
        const fresh = !!reading && this.now() - reading.lastSeen < this.timeoutMs;
        let status;
        if (asset.active === false) status = 'inactive';
        else if (!UUID.test(id)) status = 'unsupported_id';
        else if (scanner.status !== 'running') status = 'scanner_unavailable';
        else if (!fresh) status = 'not_detected';
        else if (reading.rssi < this.threshold) status = 'weak_signal';
        else status = reading.recoveryPending ? 'recovering' : 'nearby';
        return {
            ...asset, status, isDetected: status === 'nearby',
            lastSeen: reading ? new Date(reading.lastSeen).toISOString() : null,
            signalAgeMs: reading ? Math.max(0, this.now() - reading.lastSeen) : null,
            rssi: reading?.rssi ?? null, readingFresh: fresh && scanner.status === 'running',
            nearbyName: reading?.name || null, source: reading?.source || null,
            observedAddress: reading?.address || null
        };
    }
}
module.exports = { BluetoothTracker, normalizeId, UUID };
