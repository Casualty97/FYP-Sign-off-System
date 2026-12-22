// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The AI Settings page: one switch for every AI feature of the kiosk, and one switch per feature.
//   all            off: no AI model runs and nothing is sent to an online AI service, whatever the rows say
//   incidentAdvisor  the local AI that explains each incident (Ollama). Its switch is advisor.enabled in the incident
//                  settings (aiops-settings.json), so the incident settings (Maintenance & Diagnostics) and this page change the same value
//   reportModels   the AI modes of Feedback Reports: Xenova on this PC, and Qwen, Gemma and LocalGPT through Ollama
//   pledgeCheck    the check of each pledge when a visitor submits it (word rules first, then an online service or
//                  Xenova, as PLEDGE_SENTIMENT_MODE in backend/.env says). Off: word rules only
//   translate      Translate to English on the admin page (Google Translate, online)
// Forecasts and anomaly detection are statistics, not AI, so they are not here.
// Fails closed (16 Dec 2026): a missing file is written with everything off, and a file that cannot be read, a value
// that is not true or false, or a feature the store does not know counts as off. An existing file is never changed.
// A missing file that cannot be written counts as all off too, and nothing is saved until it can be (23 Dec 2026).
// The file is read on every call: the kiosk server (port 3003) runs the pledge check too, and it must see a change
// made on the admin page without a restart.
const fs = require('fs');
const { writeJsonAtomic } = require('../../core/jsonFile');
const paths = require('../../core/paths');
const aiopsSettings = require('../aiops/settings');

const FILE_NAME = 'ai-settings.json';
const OWN = ['all', 'reportModels', 'pledgeCheck', 'translate'];
const KEYS = [...OWN, 'incidentAdvisor'];
const DEFAULTS = { all: false, reportModels: false, pledgeCheck: false, translate: false };

function createStore({ file = () => paths.dataFile(FILE_NAME), aiops = aiopsSettings, writeJson = writeJsonAtomic } = {}) {
    // { stored } from the file, { missing } when there is none, { unreadable } when it cannot be read or parsed
    let warned = false;
    let setupWarned = false;
    function load(target) {
        let text;
        try {
            text = fs.readFileSync(target, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') return { missing: true };
            return { unreadable: true };
        }
        try {
            const stored = JSON.parse(text);
            if (stored && typeof stored === 'object' && !Array.isArray(stored)) { warned = false; return { stored }; }
        } catch { /* reported below */ }
        if (!warned) console.error(`⚠️ Could not read ${FILE_NAME}, so every AI feature counts as off until a switch is saved`);
        warned = true;
        return { unreadable: true };
    }

    // A PC with no file yet starts with every AI feature off. The incident advisor's switch lives in the incident
    // settings, so it is written off there too, and the old "Local AI models" switch is cleared (it is no longer read).
    // The incident settings are written first, so the file only exists once the advisor has been switched off.
    // Throws when a write fails.
    function takeOver(target) {
        const settings = { ...DEFAULTS };
        const current = aiops.read() || {};
        aiops.write({ ...current, localAi: true, advisor: { ...current.advisor, enabled: false } });
        writeJson(target, settings);
        return settings;
    }

    function read() {
        const target = file();
        const found = load(target);
        if (found.missing) {
            try {
                const made = takeOver(target);
                setupWarned = false;
                return made;
            } catch (error) {
                // every feature answers off (the pledge check of a visitor never fails on this); tried again next read
                if (!setupWarned) console.error(`⚠️ Could not make ${FILE_NAME} (${error.message}), so every AI feature counts as off`);
                setupWarned = true;
                return { ...DEFAULTS };
            }
        }
        setupWarned = false;
        const stored = found.stored || {};
        const settings = {};
        // only a saved true is on
        for (const key of OWN) settings[key] = stored[key] === true;
        return settings;
    }

    // whether the file exists but could not be read (the page says so)
    const unreadable = () => Boolean(load(file()).unreadable);

    // every switch as saved, the advisor's included
    function saved() {
        const settings = read();
        const current = aiops.read() || {};
        return { ...settings, incidentAdvisor: Boolean(current.advisor && current.advisor.enabled === true) };
    }

    // whether a feature may use AI right now: its own switch and the switch for all of them
    function on(feature) {
        if (!KEYS.includes(feature)) return false;
        const settings = saved();
        if (!settings.all) return false;
        return settings[feature] === true;
    }

    // the switch for all AI features, read without the takeover (never writes): a missing or unreadable file is off
    function allOn() {
        const found = load(file());
        return Boolean(found.stored && found.stored.all === true);
    }

    // Ollama is needed by the advisor and by three of the Feedback Reports modes
    const ollamaInUse = () => on('incidentAdvisor') || on('reportModels');

    // { settings } or { error, field }; only true or false, only known switches
    function validate(changes) {
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return { error: 'Send the switches to change.', field: null };
        const unknown = Object.keys(changes).find((key) => !KEYS.includes(key));
        if (unknown) return { error: `Unknown switch: ${unknown}`, field: unknown };
        const wrong = Object.keys(changes).find((key) => typeof changes[key] !== 'boolean');
        if (wrong) return { error: `${wrong} must be true or false.`, field: wrong };
        return { settings: { ...saved(), ...changes } };
    }

    // Saves what changed; returns { settings, changed } (the switches that changed, for the audit log).
    // Two files are written one after the other, in the order that never lets a feature work that the request does not
    // switch on: when the switch for all AI goes on, the advisor's switch first and this file (with all on) last;
    // otherwise this file first. A failed write throws, with error.changed (what was saved before it failed) and
    // error.settings (what is saved now). A PC's first file is made before anything is saved, and a save is refused
    // while it cannot be, so an advisor left on from before can never start working with the switch for all AI.
    function save(changes) {
        const target = file();
        if (load(target).missing) takeOver(target);
        const result = validate(changes);
        if (result.error) return result;
        const before = saved();
        const next = result.settings;
        const own = {};
        for (const key of OWN) own[key] = next[key];
        const writeOwn = () => writeJson(target, own);
        const writeAdvisor = () => {
            if (next.incidentAdvisor === before.incidentAdvisor) return;
            const current = aiops.read() || {};
            aiops.write({ ...current, advisor: { ...current.advisor, enabled: next.incidentAdvisor } });
        };
        const steps = next.all && !before.all ? [writeAdvisor, writeOwn] : [writeOwn, writeAdvisor];
        const changedFrom = (now) => KEYS.filter((key) => now[key] !== before[key]).map((key) => [key, now[key]]);
        try {
            for (const step of steps) step();
        } catch (error) {
            const now = saved();
            error.changed = changedFrom(now);
            error.settings = now;
            throw error;
        }
        const now = saved();
        return { settings: now, changed: changedFrom(now) };
    }

    return { read, saved, on, allOn, ollamaInUse, validate, save, unreadable };
}

// what the pledge check really does with the switch on: the mode from backend/.env and whether an online key is set
// (only true or false is told, never the key)
function pledgeEngine(env = process.env) {
    const mode = String(env.PLEDGE_SENTIMENT_MODE || 'hybrid').toLowerCase();
    const provider = String(env.AI_SENTIMENT_PROVIDER || 'openai').toLowerCase();
    const key = provider === 'groq' ? (env.GROQ_API_KEY || env.AI_SENTIMENT_API_KEY) : (env.OPENAI_API_KEY || env.AI_SENTIMENT_API_KEY);
    return { mode, provider, onlineKey: Boolean(key) };
}

const store = createStore();

// what the page and the other admin pages read
function status() {
    const settings = store.saved();
    const effective = {};
    for (const key of KEYS.filter((k) => k !== 'all')) effective[key] = store.on(key);
    return { settings, effective, pledge: pledgeEngine(), ...(store.unreadable() ? { unreadable: true } : {}) };
}

module.exports = { ...store, status, pledgeEngine, createStore, FILE_NAME, KEYS, DEFAULTS };
// <Jun Kai end>
