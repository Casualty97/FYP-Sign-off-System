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
// A file that was read before and has not changed since keeps its switches, also while another program does not let it be opened.
// Every call looks at the time and the size of the file and opens it only when they changed, because every sign off asks
// and opening a file that was just saved can hold the server up. A change made on the admin page is still seen at once,
// also by the kiosk server (port 3003), which runs the pledge check too.
const fs = require('fs');
const { writeJsonAtomic } = require('../../core/jsonFile');
const paths = require('../../core/paths');
const aiopsSettings = require('../aiops/settings');

const FILE_NAME = 'ai-settings.json';
const OWN = ['all', 'reportModels', 'pledgeCheck', 'translate'];
const KEYS = [...OWN, 'incidentAdvisor'];
const DEFAULTS = { all: false, reportModels: false, pledgeCheck: false, translate: false };
const SETUP_RETRY_MS = 60 * 1000;

function createStore({ file = () => paths.dataFile(FILE_NAME), aiops = aiopsSettings, writeJson = writeJsonAtomic, now = Date.now } = {}) {
    // { stored } from the file, { missing } when there is none, { damaged } when it holds something else than settings,
    // { unreadable } when it, or its folder, cannot be opened
    let warned = false;
    let setupWarned = false;
    let setupTriedAt = 0;
    let kept = null; // the last good reading, and how the file looked just before it
    // when the file was written and changed, how long it is, and which file it is
    function lookOf(target) {
        const { mtimeNs, ctimeNs, size, ino } = fs.statSync(target, { bigint: true });
        return [mtimeNs, ctimeNs, size, ino].join(' ');
    }
    // anew opens the file in any case. A reading that fails is not kept, so the next call opens the file again
    function load(anew = false) {
        const last = anew ? null : kept;
        kept = null;
        let target = null;
        let look;
        let text;
        try {
            target = file();
            look = lookOf(target); // before the reading, so a save in between is seen by the next call
            if (last && last.look === look) {
                kept = last;
                return { target, stored: last.stored };
            }
            text = fs.readFileSync(target, 'utf8');
        } catch (error) {
            if (target && error.code === 'ENOENT') return { target, missing: true };
            if (!warned) console.error(`⚠️ Could not open ${FILE_NAME} (${error.message}), so every AI feature counts as off`);
            warned = true;
            return { target, unreadable: true };
        }
        try {
            const stored = JSON.parse(text);
            if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
                warned = false;
                kept = { look, stored };
                return { target, stored };
            }
        } catch { /* reported below */ }
        if (!warned) console.error(`⚠️ Could not read ${FILE_NAME}, so every AI feature counts as off until a switch is saved`);
        warned = true;
        return { target, damaged: true };
    }

    // the switches of this file: only a saved true is on
    const ownOf = (stored) => Object.fromEntries(OWN.map((key) => [key, Boolean(stored) && stored[key] === true]));
    const advisorOf = (current) => Boolean(current && current.advisor && current.advisor.enabled === true);

    // A PC with no file yet starts with every AI feature off. The incident advisor's switch lives in the incident
    // settings, so it is written off there too, and the old "Local AI models" switch is cleared (it is no longer read).
    // The incident settings are written first, so the file only exists once the advisor has been switched off.
    // Throws when a write fails.
    function takeOver(target) {
        const current = aiops.read() || {};
        aiops.write({ ...current, localAi: true, advisor: { ...current.advisor, enabled: false } });
        writeJson(target, { ...DEFAULTS });
        setupWarned = false;
    }

    // Never throws: whatever cannot be read or made counts as off, so the pledge check of a visitor never fails on it.
    function read() {
        const found = load();
        if (!found.missing) {
            setupWarned = false;
            return ownOf(found.stored);
        }
        // a failed try can hold the server up for a second, so it is tried again once a minute, not on every pledge
        const since = now() - setupTriedAt;
        if (setupWarned && since >= 0 && since < SETUP_RETRY_MS) return { ...DEFAULTS };
        try {
            takeOver(found.target);
        } catch (error) {
            if (!setupWarned) console.error(`⚠️ Could not make ${FILE_NAME} (${error.message}), so every AI feature counts as off`);
            setupWarned = true;
            setupTriedAt = now();
        }
        return { ...DEFAULTS };
    }

    // the advisor's switch, or null when the incident settings cannot be read
    function advisorSaved() {
        try { return advisorOf(aiops.read()); } catch { return null; }
    }

    // whether the file exists but could not be read (the page says so)
    const unreadable = () => {
        const found = load();
        return Boolean(found.damaged || found.unreadable);
    };

    // every switch as saved, the advisor's included
    const saved = () => ({ ...read(), incidentAdvisor: advisorSaved() === true });

    // whether a feature may use AI right now: its own switch and the switch for all of them
    function on(feature) {
        if (!KEYS.includes(feature)) return false;
        const settings = read();
        if (!settings.all) return false;
        return feature === 'incidentAdvisor' ? advisorSaved() === true : settings[feature] === true;
    }

    // the switch for all AI features, read without the takeover (never writes): a missing or unreadable file is off
    const allOn = () => ownOf(load().stored).all;

    // Ollama is needed by the advisor and by three of the Feedback Reports modes
    const ollamaInUse = () => on('incidentAdvisor') || on('reportModels');

    // { error, field } for a request that is not only true or false for known switches, or null
    function refusal(changes) {
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return { error: 'Send the switches to change.', field: null };
        const unknown = Object.keys(changes).find((key) => !KEYS.includes(key));
        if (unknown) return { error: `Unknown switch: ${unknown}`, field: unknown };
        const wrong = Object.keys(changes).find((key) => typeof changes[key] !== 'boolean');
        if (wrong) return { error: `${wrong} must be true or false.`, field: wrong };
        return null;
    }

    // Saves what changed; returns { settings, changed } (what is saved now, and which of the asked switches changed, for
    // the audit log), or { error, field } for a request it refuses.
    // Two files are written one after the other, in the order that never lets a feature work that the request does not
    // switch on: when the switch for all AI goes on, the advisor's switch first and this file (with all on) last;
    // otherwise this file first. A PC's first file is made before anything is saved, so an advisor left on from before
    // can never start working with the switch for all AI. A save throws when that file cannot be made, when a file
    // cannot be opened (nothing is written over a value nobody has seen) or when a write fails. After a failed write
    // error.changed says which of the asked switches did change.
    function save(changes) {
        const refused = refusal(changes);
        if (refused) return refused;
        const found = load(true);
        if (found.unreadable) throw new Error(`${FILE_NAME} could not be opened`);
        const target = found.target;
        if (found.missing) takeOver(target);
        const before = { ...ownOf(found.stored), incidentAdvisor: advisorOf(aiops.read()) };
        const next = { ...before, ...changes };
        let known = before; // what the finished writes have saved
        // the switches as the two files hold them now: the kiosk server can make the first file in the same moment
        const result = () => {
            const own = load(true);
            const advisor = advisorSaved();
            const settings = {
                ...(own.unreadable ? known : ownOf(own.stored)),
                incidentAdvisor: advisor === null ? known.incidentAdvisor : advisor
            };
            const changed = Object.keys(changes).filter((key) => settings[key] !== before[key]);
            return { settings, changed: KEYS.filter((key) => changed.includes(key)).map((key) => [key, settings[key]]) };
        };
        const writeOwn = () => {
            writeJson(target, ownOf(next));
            known = { ...known, ...ownOf(next) };
        };
        const writeAdvisor = () => {
            if (next.incidentAdvisor === before.incidentAdvisor) return;
            const current = aiops.read() || {};
            aiops.write({ ...current, advisor: { ...current.advisor, enabled: next.incidentAdvisor } });
            known = { ...known, incidentAdvisor: next.incidentAdvisor };
        };
        try {
            for (const step of next.all && !before.all ? [writeAdvisor, writeOwn] : [writeOwn, writeAdvisor]) step();
        } catch (error) {
            error.changed = result().changed;
            throw error;
        }
        return result();
    }

    // what the page and the other admin pages read
    function status() {
        const settings = saved();
        const effective = {};
        for (const key of KEYS.filter((k) => k !== 'all')) effective[key] = on(key);
        return { settings, effective, pledge: pledgeEngine(), ...(unreadable() ? { unreadable: true } : {}) };
    }

    return { read, saved, on, allOn, ollamaInUse, save, unreadable, status };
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

module.exports = { ...store, pledgeEngine, createStore, FILE_NAME, KEYS, DEFAULTS };
// <Jun Kai end>
