// Owner: Role 3, Jun Kai.
// Settings of the anomaly detection on the System Health page: the master switch, how often the engine looks, how long
// results are kept, which detectors run and how sensitive each one is. Kept in backend/data/aiops-settings.json
// (seeded from backend/config/defaults).
// <Jun Kai start>
const settingsFiles = require('../../core/settingsFile');
const { FIXES } = require('./fixes');

const FILE_NAME = 'aiops-settings.json';
const DETECTORS = [
    { key: 'spike', label: 'Sudden spikes', description: 'CPU, memory or GPU far above the last 24 hours' },
    { key: 'timeOfDay', label: 'Unusual for the time of day', description: 'Higher than this hour usually is' },
    { key: 'drift', label: 'Slow creep', description: 'Memory use that climbs for hours, or jumps up, and disk use that does so and could fill the disk soon' },
    { key: 'disk', label: 'Disk filling up', description: 'Full within days at the current growth, or over 90 %' },
    { key: 'services', label: 'Services down or slow', description: 'MySQL, the kiosk server or the mail login' },
    { key: 'tablets', label: 'Named tablets offline', description: 'A tablet with a name stops reporting' },
    { key: 'logs', label: 'Server errors', description: 'A burst of errors, or a kind of error never seen before' },
    { key: 'path', label: 'Visitor path check', description: 'A step a visitor needs fails: start screen, questions or saving. Also a wall page that stopped loading its leaves' }
];
const DEFAULTS = {
    enabled: true,
    intervalSeconds: 60,
    healthEverySeconds: 300,
    // <Jun Kai/> the visitor path check of the Maintenance page (features/maintenance/runner.js)
    pathCheckEverySeconds: 300,
    retentionDays: 30,
    keepIncidentsDays: 90,
    quietHours: true,
    // AIOps part 2: a detector whose incidents keep being marked False alarm turns itself less sensitive (learning.js)
    learnFromVerdicts: true,
    // how it learns: this many answers in a row make one step, at most learnMaxSteps below the admin's level, only
    // answers from the last learnWindowDays count
    learnStreak: 3,
    learnMaxSteps: 2,
    learnWindowDays: 30,
    cooldownMinutes: 30,
    clearAfterMinutes: 10,
    // fixes the app can do itself (fixes.js): offered on the incident for a System Admin to approve, or approved below
    // once per fix (ask | delayed | auto)
    offerFixes: true,
    // fault emails to every admin (faultMail.js): a fault found, a reminder, and how it ended. Off until an admin turns it on
    faultEmails: false,
    // "Ask, then automatic": how long a fix waits for an approval after its incident opens or opens again
    fixDelayMinutes: 5,
    // every local AI model of the app: Ollama (the advisor; Feedback Reports' Qwen, Gemma and LocalGPT) and Xenova
    // (Feedback Reports' Xenova AI). Off: none of them is used, whatever the advisor switch says (localAiOn)
    localAi: true,
    // who to call when a page tells staff to ask IT, and the phone or another way to reach them (contact). Empty: no line
    itName: '',
    itReach: '',
    detectors: Object.fromEntries(DETECTORS.map((d) => [d.key, { enabled: true, sensitivity: 3 }])),
    // AIOps part 2: the local LLM that explains each incident and suggests one step (advisor.js)
    advisor: { enabled: false, model: 'qwen2.5:3b' },
    fixes: Object.fromEntries(Object.keys(FIXES).map((key) => [key, 'ask']))
};
const NESTED = ['detectors', 'advisor', 'fixes'];
// the longest text of each
const TEXTS = { itName: 60, itReach: 80 };
// an Ollama model name such as qwen2.5:3b or gemma2:2b
const MODEL = /^[A-Za-z0-9._:/-]{1,80}$/;
// [min, max] like the Hardware settings; sensitivity applies to every detector
const LIMITS = {
    intervalSeconds: [30, 600],
    healthEverySeconds: [60, 3600],
    pathCheckEverySeconds: [60, 3600],
    retentionDays: [1, 365],
    keepIncidentsDays: [7, 730],
    learnStreak: [2, 10],
    learnMaxSteps: [1, 4],
    learnWindowDays: [7, 365],
    cooldownMinutes: [0, 1440],
    clearAfterMinutes: [1, 120],
    fixDelayMinutes: [1, 60],
    sensitivity: [1, 5]
};

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isSwitch = (key) => typeof DEFAULTS[key] === 'boolean';

// Plain text on one line without the spaces around it, or null when it is none. A number copied from a contacts app can
// carry marks that nobody sees, so those are only taken out
function lineOf(value, longest) {
    if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return null;
    const text = value.replace(/\p{Cf}/gu, '').trim();
    return text.length > longest ? null : text;
}

function clampInt(value, [min, max], fallback) {
    const n = Number(value);
    return Math.min(max, Math.max(min, Math.round(Number.isFinite(n) ? n : fallback)));
}

// The stored settings with every key repaired (numbers clamped, switches on unless exactly false; a switch that starts
// off stays off unless exactly true), so a hand-edited file can never break the engine
function repair(stored) {
    const s = isObject(stored) ? stored : {};
    const saved = isObject(s.detectors) ? s.detectors : {};
    const settings = {};
    for (const key of Object.keys(DEFAULTS)) {
        if (NESTED.includes(key)) continue;
        if (TEXTS[key]) { settings[key] = lineOf(s[key], TEXTS[key]) || ''; continue; }
        settings[key] = isSwitch(key) ? (DEFAULTS[key] ? s[key] !== false : s[key] === true) : clampInt(s[key], LIMITS[key], DEFAULTS[key]);
    }
    settings.detectors = {};
    for (const { key } of DETECTORS) {
        const d = isObject(saved[key]) ? saved[key] : {};
        settings.detectors[key] = {
            enabled: d.enabled !== false,
            sensitivity: clampInt(d.sensitivity, LIMITS.sensitivity, DEFAULTS.detectors[key].sensitivity)
        };
    }
    const advisor = isObject(s.advisor) ? s.advisor : {};
    settings.advisor = {
        // <Jun Kai/> AI is never on by default: only a saved true turns the adviser on
        enabled: advisor.enabled === true,
        model: typeof advisor.model === 'string' && MODEL.test(advisor.model.trim()) ? advisor.model.trim() : DEFAULTS.advisor.model
    };
    const fixes = isObject(s.fixes) ? s.fixes : {};
    settings.fixes = Object.fromEntries(Object.entries(FIXES).map(([key, fix]) => [key, fix.modes.includes(fixes[key]) ? fixes[key] : DEFAULTS.fixes[key]]));
    return settings;
}

// The places of the values repair() would have to guess: a switch that is not true or false, a number that is none, a mode
// that is not on the list. A key that is not there was saved before that setting existed
const { isNumber } = settingsFiles;
function wrongIn(stored) {
    const wrong = [];
    const check = (holder, key, place, fine) => { if (has(holder, key) && !fine(holder[key])) wrong.push(place); };
    const isOnOff = (value) => typeof value === 'boolean';
    const isDays = (value) => isNumber(value) && Number(value) > 0; // 0 would be raised to 1, and older results deleted
    for (const key of Object.keys(DEFAULTS)) check(stored, key, key, NESTED.includes(key) ? isObject : TEXTS[key] ? (text) => lineOf(text, TEXTS[key]) !== null : isSwitch(key) ? isOnOff : key.endsWith('Days') ? isDays : isNumber);
    const part = (holder, key) => (isObject(holder[key]) ? holder[key] : {});
    const detectors = part(stored, 'detectors');
    for (const { key } of DETECTORS) {
        check(detectors, key, `detectors.${key}`, isObject);
        check(part(detectors, key), 'enabled', `detectors.${key}.enabled`, isOnOff);
        check(part(detectors, key), 'sensitivity', `detectors.${key}.sensitivity`, isNumber);
    }
    check(part(stored, 'advisor'), 'enabled', 'advisor.enabled', isOnOff);
    check(part(stored, 'advisor'), 'model', 'advisor.model', (model) => typeof model === 'string' && MODEL.test(model.trim()));
    for (const [key, fix] of Object.entries(FIXES)) check(part(stored, 'fixes'), key, `fixes.${key}`, (mode) => fix.modes.includes(mode));
    // who to call and the number go together, so the name read last never stands beside a new number
    const pair = Object.keys(TEXTS);
    if (pair.some((key) => wrong.includes(key))) wrong.push(...pair.filter((key) => has(stored, key) && !wrong.includes(key)));
    return wrong;
}
const file = settingsFiles.open(FILE_NAME, wrongIn);

// While the file cannot be used: the settings read last, or the built in ones. note() says so on the page
function read() {
    return repair(file.lastGood());
}

// Each check returns { value } or { error, field } (field is the dotted settings key the page highlights)
const fail = (field, error) => ({ error, field });

function boolField(value, field) {
    return typeof value === 'boolean' ? { value } : fail(field, 'Choose on or off.');
}

function intField(value, [min, max], field) {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (!Number.isInteger(n) || n < min || n > max) return fail(field, `Enter a whole number from ${min} to ${max}.`);
    return { value: n };
}

function textField(value, longest, field) {
    const text = lineOf(value, longest);
    return text === null ? fail(field, `Use plain text on one line, at most ${longest} characters.`) : { value: text };
}

// Returns { settings } or { error, field } and writes nothing. Out-of-range values are refused, never clamped.
// Keys the body leaves out keep their previous value; keys the page does not know are ignored.
function validate(body, previous = read()) {
    if (!isObject(body)) return fail('', 'Send the settings as a JSON object.');
    const prev = repair(previous);
    const settings = {};
    for (const key of Object.keys(DEFAULTS)) {
        if (NESTED.includes(key)) continue;
        const value = has(body, key) ? body[key] : prev[key];
        const check = TEXTS[key] ? textField(value, TEXTS[key], key) : isSwitch(key) ? boolField(value, key) : intField(value, LIMITS[key], key);
        if (check.error) return check;
        settings[key] = check.value;
    }
    settings.detectors = {};
    const sent = isObject(body.detectors) ? body.detectors : {};
    for (const { key } of DETECTORS) {
        const d = { ...prev.detectors[key], ...(isObject(sent[key]) ? sent[key] : {}) };
        const enabled = boolField(d.enabled, `detectors.${key}.enabled`);
        if (enabled.error) return enabled;
        const sensitivity = intField(d.sensitivity, LIMITS.sensitivity, `detectors.${key}.sensitivity`);
        if (sensitivity.error) return sensitivity;
        settings.detectors[key] = { enabled: enabled.value, sensitivity: sensitivity.value };
    }
    const advisor = { ...prev.advisor, ...(isObject(body.advisor) ? body.advisor : {}) };
    const advisorOn = boolField(advisor.enabled, 'advisor.enabled');
    if (advisorOn.error) return advisorOn;
    if (typeof advisor.model !== 'string' || !MODEL.test(advisor.model.trim())) return fail('advisor.model', 'Choose a model name such as qwen2.5:3b.');
    settings.advisor = { enabled: advisorOn.value, model: advisor.model.trim() };
    const sentFixes = isObject(body.fixes) ? body.fixes : {};
    settings.fixes = {};
    for (const [key, fix] of Object.entries(FIXES)) {
        const mode = has(sentFixes, key) ? sentFixes[key] : prev.fixes[key];
        if (!fix.modes.includes(mode)) return fail(`fixes.${key}`, `Choose ${fix.modes.join(', ')}.`);
        settings.fixes[key] = mode;
    }
    return { settings };
}

// Throws a sentence for staff (error.forStaff) when the file could not be saved. part: a page that shows only some of these
// settings saves them, so it never writes built in ones that nobody chose. Returns the function that puts the file back as it was
function write(settings, { part = false } = {}) {
    const problem = part && file.partProblem();
    if (problem) throw Object.assign(new Error(problem), { forStaff: problem });
    return file.save(settings);
}

// Who to call, for an answer that only a signed in admin gets. null: nobody is named, so the pages show no line
function contact(conf = read()) {
    return conf.itName || conf.itReach ? { name: conf.itName, reach: conf.itReach } : null;
}

// <Jun Kai/> the old Local AI models switch moved to the AI Settings page: this now tells whether anything still uses Ollama
// (loaded on call, because aiSettings/store.js loads this file)
const localAiOn = () => require('../aiSettings/store').ollamaInUse();

module.exports = { read, note: file.note, partProblem: file.partProblem, validate, write, repair, contact, localAiOn, FILE_NAME, DETECTORS, DEFAULTS, LIMITS, TEXTS };
// <Jun Kai end>
