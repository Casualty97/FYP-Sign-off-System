// Owner: Role 4, Ryan. Previous team: none marked.
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { writeJsonAtomic } = require('../../core/jsonFile');

const CONFIG_PATH = paths.dataFile('bluetoothAssets.json');

const DEFAULT_ASSETS = [];

function ensureConfigFile() {
  const dir = path.dirname(CONFIG_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_ASSETS, null, 2), 'utf8');
  }
}

function normalizeAsset(asset = {}, fallbackIndex = 0) {
  const bluetoothId = String(asset.bluetoothId || asset.bluetooth_id || asset.id || '').trim().toUpperCase();
  const name = String(asset.name || asset.assetName || '').trim();
  const category = String(asset.category || asset.type || '').trim();
  const location = String(asset.location || '').trim();
  const notes = String(asset.notes || '').trim();
  const addedAt = asset.addedAt || asset.createdAt || new Date().toISOString();

  return {
    id: Number(asset.id ?? fallbackIndex + 1),
    bluetoothId,
    name: name || bluetoothId || `Asset ${fallbackIndex + 1}`,
    category,
    location,
    notes,
    active: asset.active !== false,
    addedAt
  };
}

function readBluetoothAssets() {
  ensureConfigFile();
  try {
    const stored = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const list = Array.isArray(stored) ? stored : (stored.assets || []);
    return list.map((asset, index) => normalizeAsset(asset, index)).filter(asset => asset.bluetoothId);
  } catch (error) {
    console.error('Failed to read bluetooth assets:', error);
    return [];
  }
}

function writeBluetoothAssets(assets) {
  ensureConfigFile();
  const normalized = (Array.isArray(assets) ? assets : []).map((asset, index) => normalizeAsset(asset, index));
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
}

function addBluetoothAsset(asset) {
  const assets = readBluetoothAssets();
  const normalized = normalizeAsset(asset, assets.length);
  if (!normalized.bluetoothId) {
    throw new Error('Bluetooth ID is required');
  }

  const existingIndex = assets.findIndex((item) => item.bluetoothId === normalized.bluetoothId);
  if (existingIndex >= 0) {
    assets[existingIndex] = { ...assets[existingIndex], ...normalized, id: assets[existingIndex].id };
  } else {
    assets.push({ ...normalized, id: assets.length ? Math.max(...assets.map((item) => Number(item.id) || 0)) + 1 : 1 });
  }

  return writeBluetoothAssets(assets);
}

function removeBluetoothAsset(bluetoothId) {
  const key = String(bluetoothId || '').trim().toUpperCase();
  const filtered = readBluetoothAssets().filter((asset) => asset.bluetoothId !== key);
  writeBluetoothAssets(filtered);
  return filtered;
}

function validateSettings(body) {
    const threshold = body?.threshold;
    const seconds = body?.timeoutSeconds;
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || !Number.isInteger(threshold) || threshold < -127 || threshold > 0) {
        throw new Error('Signal threshold must be a whole number between -127 and 0 dBm.');
    }
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 1 || seconds > 600) {
        throw new Error('Detection timeout must be between 1 and 600 seconds.');
    }
    const { alertEnabled } = body;
    if (alertEnabled !== undefined && typeof alertEnabled !== 'boolean') {
        throw new Error('Out-of-range alert must be enabled or disabled.');
    }
    const settings = { threshold, timeoutMs: Math.round(seconds * 1000) };
    if (alertEnabled !== undefined) settings.alertEnabled = alertEnabled;
    return settings;
}

class BluetoothSettingsStore {
    constructor({ file, defaults, write = writeJsonAtomic }) {
        this.file = file;
        this.write = write;
        this.current = { ...defaults };
        this.warning = null;
        try {
            const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
            this.current = validateSettings({
                threshold: saved.threshold, timeoutSeconds: saved.timeoutMs / 1000, alertEnabled: saved.alertEnabled
            });
        } catch (error) {
            if (error.code !== 'ENOENT') {
                this.warning = 'Saved detection settings could not be loaded. Startup defaults are active; save valid settings to replace them.';
                console.error('[Bluetooth] Could not load detection settings:', error.message);
            }
        }
    }
    get() { return { ...this.current }; }
    save(body) {
        const settings = { ...this.current, ...validateSettings(body) };
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        this.write(this.file, settings); // Persist first: a disk failure must not change live behaviour.
        this.current = settings;
        this.warning = null;
        return this.get();
    }
}
module.exports = {
  readBluetoothAssets,
  writeBluetoothAssets,
  addBluetoothAsset,
  removeBluetoothAsset,
  BluetoothSettingsStore,
  validateSettings
};
