// Owner: Role 3, Jun Kai.
// Settings of the Hardware page: how often to sample, how long to keep samples, how far to forecast
// (1 hour up to 1 year; routes.js tells the page when a forecast reaches further than the samples go back), and the
// alert lines of each part (amber and red), which System Health's Server PC and Disk cards use too.
// Kept in backend/data/hardware-settings.json (seeded from backend/config/defaults). While that file cannot be used, a
// running server goes on with the settings it read last (backend/core/settingsFile.js).
// <Jun Kai start>
const settingsFiles = require('../../core/settingsFile');

const FILE_NAME = 'hardware-settings.json';
const DEFAULTS = { intervalSeconds: 60, retentionDays: 30, forecastHours: 24 };
const LIMITS = { intervalSeconds: [15, 600], retentionDays: [1, 365], forecastHours: [1, 8760] };
// amber ("warn") and red ("critical") per part, in percent; red is always above amber
const PARTS = ['cpu', 'memory', 'gpu', 'disk'];
const ALERT_DEFAULTS = Object.fromEntries(PARTS.map((part) => [part, { warn: 85, critical: 95 }]));
const ALERT_LIMITS = { warn: [30, 99], critical: [31, 100] };

// the percent pair of one part when it can be used, or null
function lineOf(line) {
    const warn = Number(line && line.warn);
    const critical = Number(line && line.critical);
    return Number.isInteger(warn) && Number.isInteger(critical) && warn >= ALERT_LIMITS.warn[0] && critical <= ALERT_LIMITS.critical[1] && warn < critical ? { warn, critical } : null;
}

// Every kiosk has the three numbers since the first version. Fewer than 1 day would delete every sample. The alert lines came
// later, so a file without them, or without one part, is fine
function wrongIn(data) {
    const wrong = Object.keys(DEFAULTS).filter((key) => !settingsFiles.isNumber(data[key]) || (key === 'retentionDays' && data[key] < 1));
    if (data.alerts === undefined) return wrong;
    if (!data.alerts || typeof data.alerts !== 'object' || Array.isArray(data.alerts)) return [...wrong, 'alerts'];
    return [...wrong, ...PARTS.filter((part) => data.alerts[part] !== undefined && !lineOf(data.alerts[part])).map((part) => `alerts.${part}`)];
}
const file = settingsFiles.open(FILE_NAME, wrongIn, { ...DEFAULTS, alerts: ALERT_DEFAULTS });

function clamp(key, value) {
    const [min, max] = LIMITS[key];
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULTS[key];
    return Math.min(max, Math.max(min, Math.round(n)));
}

function read() {
    const saved = stored();
    const settings = {};
    for (const key of Object.keys(DEFAULTS)) settings[key] = clamp(key, saved[key] ?? DEFAULTS[key]);
    return settings;
}

// Returns { settings } or { error } without writing anything
function validate(body) {
    if (!body || typeof body !== 'object') return { error: 'Send the settings as a JSON object' };
    const settings = {};
    for (const key of Object.keys(DEFAULTS)) {
        const value = body[key] ?? DEFAULTS[key];
        const n = Number(value);
        const [min, max] = LIMITS[key];
        if (!Number.isFinite(n)) return { error: `${key} must be a number` };
        if (n < min || n > max) return { error: `${key} must be between ${min} and ${max}` };
        settings[key] = Math.round(n);
    }
    return { settings };
}

// the file as it is, so a save of the sampling keeps the alert lines and the other way round
const stored = () => file.lastGood() || {};

// alerts: saved together with the sampling, which is the whole file. A save of one half throws while the other half is
// not known (error.forStaff)
function write(settings, alerts = null) {
    if (!alerts) file.needAll();
    file.save({ ...stored(), ...settings, ...(alerts ? { alerts } : {}) });
    return settings;
}

// The alert lines with every part repaired: a part that is missing or broken in the file gets 85 / 95
function readAlerts(data = stored()) {
    const saved = data && data.alerts;
    const alerts = {};
    for (const part of PARTS) alerts[part] = lineOf(saved && typeof saved === 'object' ? saved[part] : null) || { ...ALERT_DEFAULTS[part] };
    return alerts;
}

// Returns { alerts } or { error, field } (field like "disk.critical") and writes nothing. A part left out keeps its line.
function validateAlerts(body, previous = readAlerts()) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Send the alert lines as an object, one entry per part', field: '' };
    const alerts = {};
    for (const part of PARTS) {
        const line = { ...previous[part], ...(body[part] && typeof body[part] === 'object' ? body[part] : {}) };
        for (const kind of ['warn', 'critical']) {
            const n = typeof line[kind] === 'string' && line[kind].trim() !== '' ? Number(line[kind]) : line[kind];
            const [min, max] = ALERT_LIMITS[kind];
            if (!Number.isInteger(n) || n < min || n > max) return { error: `Enter a whole number from ${min} to ${max}.`, field: `${part}.${kind}` };
            line[kind] = n;
        }
        if (line.critical <= line.warn) return { error: 'Red must be higher than amber.', field: `${part}.critical` };
        alerts[part] = { warn: line.warn, critical: line.critical };
    }
    return { alerts };
}

function writeAlerts(alerts) {
    file.needAll();
    file.save({ ...stored(), alerts });
    return alerts;
}

// 'ok' | 'warn' | 'down' for a reading against one part's line
function alertTone(percent, line = ALERT_DEFAULTS.cpu) {
    if (percent === null || percent === undefined || !Number.isFinite(Number(percent))) return 'unknown';
    return Number(percent) >= line.critical ? 'down' : Number(percent) >= line.warn ? 'warn' : 'ok';
}

// the worse of several tones, e.g. the Server PC card from CPU and memory
const TONE_RANK = { unknown: 0, ok: 1, warn: 2, down: 3 };
const worstTone = (...tones) => tones.reduce((worst, tone) => (TONE_RANK[tone] > TONE_RANK[worst] ? tone : worst), 'ok');

module.exports = { note: file.note, read, write, validate, readAlerts, validateAlerts, writeAlerts, alertTone, worstTone, FILE_NAME, DEFAULTS, LIMITS, PARTS, ALERT_DEFAULTS, ALERT_LIMITS };
// <Jun Kai end>
