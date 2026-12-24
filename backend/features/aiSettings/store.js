// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The AI Settings page: one switch for every AI feature of the kiosk, and one switch per feature.
//   all            off: none of the features below runs and nothing is sent to an online AI service, whatever the rows say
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
// "All AI off" works whatever happens to the file (24 Dec 2026): when it cannot be saved, a small file next to it,
// ai-settings-off.json, holds AI off in both servers and after a restart. When that one cannot be written either, this
// server holds AI off in its memory and tries the small file again. A save that works lets go of both. The small file is
// looked for on every call.
const fs = require('fs');
const { writeJsonAtomic } = require('../../core/jsonFile');
const paths = require('../../core/paths');
const aiopsSettings = require('../aiops/settings');

const FILE_NAME = 'ai-settings.json';
const OWN = ['all', 'reportModels', 'pledgeCheck', 'translate'];
const KEYS = [...OWN, 'incidentAdvisor'];
const DEFAULTS = { all: false, reportModels: false, pledgeCheck: false, translate: false };
const SETUP_RETRY_MS = 60 * 1000;
const HOLD_RETRY_MS = 60 * 1000;
// What the page says while a switch is held off and the settings file does not say so itself. all: every AI feature.
// some: what a failed save switched on. file: the small file holds it. memory: only this server does
const HELD_ASK = 'Ask the person who looks after this PC to check the free space on the disk and the file backend\\data\\ai-settings.json.';
const HELD_TEXT = {
    all: {
        file: `Every AI feature is off, and stays off after a restart. The AI settings file could not be saved, so a second small file on the server keeps AI off. ${HELD_ASK}`,
        memory: `Every AI feature is off in this server, but that could not be saved. If the server restarts now, the switches saved before count again, and AI can be on. The kiosk server (port 3003) follows the saved switches too, so its pledge check may still use AI. Open this page again after a minute: the server then tries again to save it. ${HELD_ASK}`
    },
    some: {
        file: 'A save failed, and the AI settings file could not be put back. A second small file on the server keeps off what that save switched on, also after a restart.',
        memory: 'A save failed, and the AI settings file could not be put back. What that save switched on is off in this server, but the file says on: after a restart it can be on, and the kiosk server (port 3003) follows the file already. Open this page again after a minute: the server then tries again to save it.'
    }
};
const HOLD_STUCK = 'The small file that holds AI off, backend\\data\\ai-settings-off.json, could not be opened or removed. Another program may be using it.';

function createStore({ file = () => paths.dataFile(FILE_NAME), aiops = aiopsSettings, writeJson = writeJsonAtomic, removeFile = fs.unlinkSync, now = Date.now } = {}) {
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

    // The switches that are held off, whatever the settings file says
    let inMemory = []; // held by this server only, because the small file could not be written
    let holdTriedAt = 0;
    const holdFile = (target) => target.replace(/(\.json)?$/, '-off.json');
    // What the small file lists. One that cannot be opened (locked), or that lists something else, holds every AI feature
    // off for now. sure: it says so itself, so it still will in a moment
    function smallFile(target) {
        if (!target) return { keys: [], sure: true }; // no folder: there is no settings file either, so everything is off
        let text;
        try {
            text = fs.readFileSync(holdFile(target), 'utf8');
        } catch (error) {
            return error.code === 'ENOENT' ? { keys: [], sure: true } : { keys: ['all'], sure: false, locked: true };
        }
        try {
            const { off } = JSON.parse(text);
            if (Array.isArray(off) && off.length && off.every((key) => OWN.includes(key))) return { keys: off, sure: true };
        } catch { /* cut off */ }
        return { keys: ['all'], sure: false };
    }
    const listed = (target) => smallFile(target).keys;
    // Holds these switches off as well: in the small file, or in memory when it cannot be written. Never throws. A small
    // file that is locked is not written over, because nobody knows what else it holds off. One that lists them already is
    // not written again, because the other server could miss it in the moment it is replaced
    function hold(target, keys) {
        const small = smallFile(target);
        inMemory = [...new Set([...(small.locked ? [] : small.keys), ...inMemory, ...keys])];
        holdTriedAt = now();
        const covered = ({ keys: there, sure }) => sure && inMemory.every((key) => there.includes(key));
        try {
            if (!small.locked && !covered(small)) writeJson(holdFile(target), { off: inMemory, why: `${FILE_NAME} could not be saved. These switches stay off until a save on the AI Settings page works.` }, { flush: true });
        } catch { /* looked at below */ }
        if (covered(smallFile(target))) inMemory = [];
    }
    function heldKeys(target) {
        if (inMemory.length && Math.abs(now() - holdTriedAt) >= HOLD_RETRY_MS) hold(target, []);
        return [...new Set([...listed(target), ...inMemory])];
    }
    // Lets go of them, after a save that worked. needed: the save switches a held switch on, so it did not work when the
    // small file stays. Otherwise the settings file says off by now, and a small file that stays does no harm
    function letGo(target, needed) {
        let failure = null;
        try { removeFile(holdFile(target)); } catch (error) { failure = error; }
        if (needed && listed(target).length) throw Object.assign(failure || new Error('the small file that holds AI off is still there'), { say: HOLD_STUCK });
        inMemory = [];
    }
    // the switches of this file as they count now
    function ownNow(found) {
        const own = ownOf(found.stored);
        for (const key of heldKeys(found.target)) own[key] = false;
        return own;
    }
    // { by, switches, text } while a switch is only off because it is held, or null. A settings file that cannot be read
    // can be there again a moment later, so the hold is told then too
    function held() {
        const { target, stored } = load();
        const switches = heldKeys(target).filter((key) => !stored || stored[key] === true);
        if (!switches.length) return null;
        const { keys, sure } = smallFile(target);
        const lasts = (key) => sure && (keys.includes('all') || keys.includes(key));
        const by = switches.some((key) => inMemory.includes(key) && !lasts(key)) ? 'memory' : 'file';
        return { by, switches, text: HELD_TEXT[switches.includes('all') ? 'all' : 'some'][by] };
    }

    // A PC with no file yet starts with every AI feature off. The incident advisor's switch lives in the incident
    // settings, so it is written off there too, and the old "Local AI models" switch is cleared (it is no longer read).
    // The incident settings are written first, so the file only exists once the advisor has been switched off.
    // Throws when a write fails.
    function takeOver(target) {
        const current = aiops.read() || {};
        aiops.write({ ...current, localAi: true, advisor: { ...current.advisor, enabled: false } }, { part: true });
        writeJson(target, { ...DEFAULTS });
        setupWarned = false;
    }

    // Never throws: whatever cannot be read or made counts as off, so the pledge check of a visitor never fails on it.
    function read() {
        const found = load();
        if (!found.missing) {
            setupWarned = false;
            return ownNow(found);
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

    // every switch as saved, the advisor's included. A switch that is held off is off here
    const saved = () => ({ ...read(), incidentAdvisor: advisorSaved() === true });

    // whether a feature may use AI right now: its own switch and the switch for all of them
    function on(feature) {
        if (!KEYS.includes(feature)) return false;
        const settings = read();
        if (!settings.all) return false;
        return feature === 'incidentAdvisor' ? advisorSaved() === true : settings[feature] === true;
    }

    // the switch for all AI features, read without the takeover (never writes the settings): a missing or unreadable
    // file is off, and so is a switch that is held off. The incident advisor asks only this one
    const allOn = () => ownNow(load()).all;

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

    // Saves what changed; returns { settings, changed, held } (what is saved now, which of the asked switches changed, for
    // the audit log, and who holds AI off when the settings file does not: 'file', 'memory' or null), or { error, field }
    // for a request it refuses. Throws when a save failed: then error.changed says which of the asked switches changed
    // all the same. It is empty, unless the save asked for all AI off or a file could not be put back. error.say is the
    // reason in words for the page, when there is more to say than that a file could not be written.
    function save(changes) {
        const refused = refusal(changes);
        if (refused) return refused;
        if (changes.all !== false) return saveSwitches(changes);
        // all AI off comes first and always works. The other switches of the request are a save of their own after it
        const turned = allOn() ? [['all', false]] : [];
        allOff();
        const others = { ...changes };
        delete others.all;
        const by = () => (held() || { by: null }).by;
        try {
            const rest = Object.keys(others).length ? saveSwitches(others) : { settings: saved(), changed: [] };
            return { settings: rest.settings, changed: [...turned, ...rest.changed], held: by() };
        } catch (error) {
            error.changed = [...turned, ...(error.changed || [])];
            error.held = by();
            throw error;
        }
    }

    // In the settings file, or in the small file next to it, or in the memory of this server: the first that works
    function allOff() {
        const found = load(true);
        const { target } = found;
        const { locked } = smallFile(target);
        try {
            if (found.unreadable) throw new Error('it could not be opened');
            if (found.missing) takeOver(target);
            else writeJson(target, { ...ownNow(found), all: false });
        } catch (error) {
            hold(target, ['all']);
            console.error(`⚠️ Could not save "All AI off" in ${FILE_NAME} (${error.message}), so ${inMemory.length ? 'this server holds every AI feature off in its memory' : 'a small file next to it holds every AI feature off'}`);
            return;
        }
        if (!locked) letGo(target, false); // it can hold off a feature that the settings file still says on
    }

    // All or nothing. Two files are written one after the other, in the order that never lets a feature work that the
    // request does not switch on: when the switch for all AI goes on, the advisor's switch first and this file (with all
    // on) after it; otherwise this file first. When a step fails, the finished ones are taken back, so everything is as it
    // was before the request. A PC's first file is made before anything is saved, so an advisor left on from before can
    // never start working with the switch for all AI. It throws before it writes anything when that file cannot be made or
    // a file cannot be opened (nothing is written over a value nobody has seen).
    function saveSwitches(changes) {
        const found = load(true);
        if (found.unreadable) throw new Error(`${FILE_NAME} could not be opened`);
        const target = found.target;
        if (smallFile(target).locked) throw Object.assign(new Error('the small file that holds AI off could not be opened'), { say: HOLD_STUCK });
        if (found.missing) takeOver(target);
        const before = { ...ownNow(found), incidentAdvisor: advisorOf(aiops.read()) };
        const next = { ...before, ...changes };
        let known = before; // what the finished writes have saved
        // the switches as the two files hold them now: the kiosk server can make the first file in the same moment
        const ownSaved = () => {
            const own = load(true);
            return own.unreadable ? ownOf(known) : ownNow(own);
        };
        const result = () => {
            const advisor = advisorSaved();
            const settings = { ...ownSaved(), incidentAdvisor: advisor === null ? known.incidentAdvisor : advisor };
            const changed = Object.keys(changes).filter((key) => settings[key] !== before[key]);
            return { settings, changed: KEYS.filter((key) => changed.includes(key)).map((key) => [key, settings[key]]), held: null };
        };
        const writeOwn = (switches) => {
            writeJson(target, ownOf(switches));
            known = { ...known, ...ownOf(switches) };
        };
        const writeAdvisor = ({ incidentAdvisor }) => {
            const current = aiops.read() || {};
            aiops.write({ ...current, advisor: { ...current.advisor, enabled: incidentAdvisor } }, { part: true });
            known = { ...known, incidentAdvisor };
        };
        const release = (switches) => letGo(target, heldKeys(target).some((key) => switches[key]));
        const advisor = next.incidentAdvisor === before.incidentAdvisor ? [] : [writeAdvisor];
        const done = [];
        try {
            for (const step of next.all && !before.all ? [...advisor, writeOwn, release] : [writeOwn, release, ...advisor]) {
                step(next);
                done.push(step);
            }
        } catch (error) {
            for (const step of done.reverse()) {
                try { step(before); } catch (again) { console.error(`⚠️ Could not put the AI settings back after a failed save (${again.message})`); }
            }
            // what the file still says on because it could not be put back is held off
            const now = ownSaved();
            const left = OWN.filter((key) => now[key] && !before[key]);
            if (left.length) hold(target, left);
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
        const holding = held();
        return { settings, effective, pledge: pledgeEngine(), ...(unreadable() ? { unreadable: true } : {}), ...(holding ? { held: holding } : {}) };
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
