// Owner: Role 3, Jun Kai.
// The settings files the admin page saves in backend/data and both servers read. A file that is cut off or damaged (the
// PC lost power, the disk was full, a slip in a text editor) never turns into the built in settings without a word:
//  - reading it gives null, so the feature uses its built in settings, and the log says so once. The files marked with
//    keeps have lastGood(): a server that read them before goes on with the settings it read last. The operating hours have
//    no built in ones: they are not known then, and the kiosk stays open (serverControl/control.js)
//  - before anything is saved over it, it is copied next to it as <name>.damaged-<date>-<time>.json
//  - System Health says so (problems()) until it is saved again, and for 7 days after a copy was made
// A file that cannot be opened (another program holds it) is not damaged: nothing is saved until it opens again. A page
// opened in the meantime shows other settings and may save them later, so the first save after it copies the good
// file too, as <name>.good-<date>-<time>.json. The newest 3 copies of each kind are kept.
// A file that is not there is a new kiosk, unless this server saw it before, also a broken one. Nothing written or answered here quotes
// a file, because one of them holds the mail login.
// A file can also be fine but for one value that means nothing, such as the word "false" for a switch. That is never read
// as on or off: only this value is the one read last or the built in one, and staff are told its name.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { readBytes, parseJson, writeAtomic, writeJsonAtomic, sumOf, FRESH_MS } = require('./jsonFile');

const isSettings = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// a number, also one saved as text. null, an empty text, false or a list would become 0 or 1 otherwise
const isNumber = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));

// what: the file in staff words; now: what it means for the kiosk that the file cannot be used, and until when (cold: the
// same when this server never had a good file); check: what to look at after a new save; repair: what staff can do;
// keeps: this server goes on with the settings it read last; waits: what else waits for a good file, and waitsFor: the one value
// it waits for, when a wrong value somewhere else does not stop it; page: where staff see and save every setting of it, for a
// file that other pages save as well; lost: what to do besides that when this server never had a good file; things and after: other words than "settings" and "it uses the built in ones" for what
// is read last and for what comes after a restart; partly: other words for why a change of only a part of the file is refused;
// elsewhere: another path for the file, when one is set; noGood: no copy of a good file is made, because a change
// is made from the file itself and never from what a page showed before; log: true for a list the server writes itself, which is no settings file: it is
// not on System Health
const FILES = {
    'parametersConfig.json': {
        what: 'kiosk settings file', valid: isSettings,
        now: 'The built in kiosk settings are in use',
        waits: 'The clean up for "Temporary retention (days)" deletes no photo and no email meanwhile.', waitsFor: 'contentSettings.temporaryRetentionDays',
        check: 'Check the kiosk and tree settings: some may be back to the built in ones.', page: 'Kiosk Settings',
        keeps: true
    },
    'visitor-archive-settings.json': {
        what: 'archive settings file', valid: isSettings,
        now: 'The server only has the built in archive settings',
        waits: 'No visitor archive starts, and no archive file is deleted for its age, before the file can be used again.',
        check: 'Check the settings on the Visitor Data Archive page: some may be back to the built in ones.',
        keeps: true
    },
    'aiops-settings.json': {
        what: 'detection settings file', valid: isSettings,
        now: 'The built in detection settings are in use',
        waits: 'No health results and no old incidents are deleted meanwhile.',
        check: 'Check the detection settings on Maintenance & Diagnostics: some may be back to the built in ones.', page: 'Detection settings on Maintenance & Diagnostics',
        keeps: true
    },
    'sign-in-settings.json': {
        what: 'sign in settings file', valid: isSettings,
        now: 'The built in time before an admin is signed out is in use',
        check: 'Check the time on User Management.',
        keeps: true
    },
    'kiosk-schedules.json': {
        what: 'policy file', valid: (data) => isSettings(data) && Array.isArray(data.schedules) && data.schedules.every(isSettings), elsewhere: () => process.env.SCHEDULE_CONFIG_PATH,
        now: 'The policies are not known, so in automatic mode the kiosk stays open', things: 'policies', after: 'they are not known and in automatic mode the kiosk stays open',
        check: 'Check the policies on Operating Hours.', repair: 'Save the policies again on Operating Hours to make a new file.',
        lost: 'If that page has no button for it, ask the person who looks after the kiosk to put the file back.',
        partly: 'A change now would save a list without the policies in it. Save the policies again on Operating Hours first.',
        keeps: true, noGood: true
    },
    'server-control-mode.json': {
        what: 'mode file', valid: (data) => isSettings(data) && ['auto', 'manual'].includes(data.mode) && (!data.kioskClosed || isSettings(data.kioskClosed)),
        now: 'The mode is not known, so the kiosk stays open and no policy runs', things: 'mode', after: 'the mode is not known and the kiosk stays open',
        check: 'Check the mode on Operating Hours.', repair: 'Save the mode again on Operating Hours to make a new file.',
        lost: 'If the kiosk was closed by hand, it may be open again now. After the mode is saved as manual, press Close kiosk once more.',
        partly: 'The mode is not known. Choose it again on Operating Hours first.',
        keeps: true, noGood: true
    },
    'server-automation.json': {
        what: 'History file', valid: (data) => isSettings(data) && Array.isArray(data.events) && data.events.every(isSettings),
        now: 'A new History starts', things: 'lines', after: 'a new History starts',
        keeps: true, noGood: true, log: true
    },
    'hardware-settings.json': {
        what: 'hardware settings file', valid: isSettings,
        now: 'The built in hardware settings are in use',
        waits: 'No hardware samples are deleted meanwhile.',
        check: 'Check the settings on the Hardware page: some may be back to the built in ones.', page: 'Settings on the Hardware page',
        keeps: true
    },
    'health-settings.json': {
        what: 'System Health settings file', valid: isSettings,
        now: 'The built in time before a quiet tablet counts as offline is in use',
        check: 'Check "Offline after" beside the tablets on System Health.', repair: 'Choose the time again under "Offline after" beside the tablets on System Health to make a new file.',
        keeps: true
    },
    'emailConfig.json': {
        what: 'mail account file', valid: (data) => isSettings(data) && typeof (data.provider ?? '') === 'string' && /^(gmail|outlook|custom)?$/i.test(data.provider ?? ''),
        now: 'After a restart the kiosk has no mail login', cold: 'The kiosk has no mail login',
        until: 'the account is entered again on the Mail Account page',
        check: 'Check the mail account and send a test email.'
    },
    'badgeEmailTemplates.json': {
        what: 'badge email file', valid: isSettings,
        now: 'The built in badge emails are in use',
        check: 'Check the badge emails: some may be back to the built in ones.'
    },
    'form-ui.json': {
        what: 'start screen text file', valid: isSettings,
        now: 'The kiosk shows its built in start screen',
        check: 'Check the start screen text and the QR code.'
    },
    'pledge-topics.json': {
        what: 'pledge topics file', valid: Array.isArray,
        now: 'The built in pledge topics are in use',
        check: 'Check the pledge topics.',
        repair: 'No admin page can save the pledge topics, so ask the person who looks after the kiosk to put the file back.'
    }
};
const MAX_COPIES = 3;
const TELL_DAYS = 7;
const READ_TRIES = 5;
const HELD = ['EBUSY', 'EPERM', 'EACCES'];
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const opened = new Map();

// The value at a place such as 'feedback.enabled', and putting one there (undefined takes it away)
const valueAt = (data, place) => place.split('.').reduce((part, key) => (isSettings(part) ? part[key] : undefined), data);
function putAt(data, place, value) {
    const keys = place.split('.');
    const last = keys.pop();
    let part = data;
    for (const key of keys) {
        if (!isSettings(part[key])) part[key] = {};
        part = part[key];
    }
    if (value === undefined) delete part[last]; else part[last] = value;
}

// The places in data where the built in settings have a switch and data has something else than true or false. A switch
// that is not there at all was saved before that setting existed
const hasSwitch = (value) => typeof value === 'boolean' || (isSettings(value) && Object.values(value).some(hasSwitch));
function wrongSwitches(data, builtIn, before = '') {
    return Object.entries(builtIn).flatMap(([key, value]) => {
        if (data[key] === undefined || !hasSwitch(value)) return [];
        if (isSettings(value) && isSettings(data[key])) return wrongSwitches(data[key], value, `${before}${key}.`);
        return typeof data[key] === typeof value && !isSettings(value) ? [] : [before + key];
    });
}

// Puts the values read last, or else the built in ones, in the place of the values that cannot be used
function mend(entry, data) {
    const places = entry.wrongIn ? entry.wrongIn(data) : [];
    if (!places.length) return null;
    const last = entry.kept ? parseJson(entry.kept) : {};
    const neverRead = (place) => entry.filled.some((filled) => place === filled || place.startsWith(`${filled}.`));
    for (const place of places) putAt(data, place, neverRead(place) ? undefined : valueAt(last, place));
    const filled = [...new Set([...entry.wrongIn(data), ...places.filter((place) => valueAt(data, place) === undefined)])];
    for (const place of filled) putAt(data, place, structuredClone(valueAt(entry.builtIn, place)));
    return { places, filled };
}

// The settings just read from the file become the ones to go on with. When something else was given out in the meantime,
// a page may still show that and save it
function keep(entry, bytes, filled) {
    if (entry.stale && !entry.kept.equals(bytes)) entry.guessed = true;
    Object.assign(entry, { kept: bytes, filled, stale: false }); // filled: the places in it that are only the built in values
}

// The note of paths.js beside a copy of the built in file, or null. A file that was saved or put back since then is no copy
// any more. A note that cannot be read counts, because nobody knows
const noteOf = (entry) => `${entry.file}.copied`;
function readNote(entry) {
    try { return parseJson(fs.readFileSync(noteOf(entry))); } catch (error) { return error.code === 'ENOENT' ? null : { ranBefore: true }; }
}
function copyNote(entry, bytes) {
    const note = readNote(entry);
    return note && (!note.sum || note.sum === sumOf(bytes)) ? note : null;
}

// The whole data folder can be lost too. Then only the database tells that the kiosk ran before: older(at) says whether it
// holds something from before the copy was made
async function checkCopy(entry, older) {
    const note = readNote(entry);
    if (note && !note.ranBefore && await older(new Date(note.at))) writeJsonAtomic(noteOf(entry), { ...note, ranBefore: true });
}

// { state: 'ok', data, bytes }, { state: 'wrong', data, bytes } when single values cannot be used (entry.wrong names them),
// { state: 'missing' }, { state: 'gone' } when this server knows that it was there, { state: 'copied', data, bytes } when it was
// lost before this start and the built in one was copied in its place, { state: 'damaged', bytes } or { state: 'unreadable', error }
function look(entry) {
    let bytes;
    // the other server or a virus scanner can hold the file for a moment; a file that stays held is tried once per read
    const tries = entry.told === 'unreadable' ? 1 : READ_TRIES;
    for (let attempt = 1; ; attempt++) {
        try { bytes = readBytes(entry.file); break; } catch (error) {
            if (error.code === 'ENOENT') return { state: entry.seen || ['damaged', 'unreadable', 'gone'].includes(entry.last) ? 'gone' : 'missing' };
            if (attempt >= tries || !HELD.includes(error.code)) return { state: 'unreadable', error };
            pause(10);
        }
    }
    let data;
    try { data = parseJson(bytes); } catch { /* cut off or not JSON: data stays empty, which is not valid */ }
    if (!entry.valid(data)) return { state: 'damaged', bytes };
    entry.seen = true;
    if (copyNote(entry, bytes)?.ranBefore) {
        if (entry.kept?.equals(bytes)) entry.kept = null; // read before anybody knew it
        return { state: 'copied', data, bytes };
    }
    const wrong = mend(entry, data);
    if (wrong) entry.wrong = wrong;
    if (entry.keeps) keep(entry, wrong ? Buffer.from(JSON.stringify(data)) : bytes, wrong ? wrong.filled : []);
    return { state: wrong ? 'wrong' : 'ok', data, bytes };
}

const HOW = { damaged: 'could not be read: it is cut off or damaged', unreadable: 'could not be opened just now', gone: 'is not there any more', copied: 'was lost, and the built in one was copied in its place' };
const usable = (state) => state === 'ok' || state === 'wrong';
// Another text after each save, or null while the file is not there. It is asked without opening the file
function markOf(entry) {
    try {
        const { ino, size, mtimeNs, ctimeNs } = fs.statSync(entry.file, { bigint: true });
        return [ino, size, mtimeNs, ctimeNs].join(' ');
    } catch { return null; }
}
function listOf(places) { // 'a', 'a and b', 'a, b and c', 'a, b, c and 2 more'
    const parts = places.length > 3 ? [...places.slice(0, 3), `${places.length - 3} more`] : places;
    return parts.join(', ').replace(/, ([^,]*)$/, ' and $1');
}
const howText = (entry, state) => (state === 'wrong' ? `has no usable value for ${listOf(entry.wrong.places)}` : HOW[state]);
const waitsText = (entry, state) => (entry.waits && (state !== 'wrong' || !entry.waitsFor || entry.wrong.places.some((place) => entry.waitsFor.startsWith(place))) ? ` ${entry.waits}` : '');
function nowText(entry, state) {
    if (state === 'wrong') {
        const one = entry.wrong.places.length === 1;
        if (entry.wrong.filled.length) return `The built in ${one ? 'value is used for it' : 'values are used for them, or the ones read last'}.`;
        return `The kiosk goes on with the ${one ? 'value' : 'values'} it read last. After a restart it uses the built in ${one ? 'one' : 'ones'}.`;
    }
    if (entry.kept) return `The kiosk goes on with the ${entry.things || 'settings'} it read last${state === 'unreadable' ? ' until it opens again' : `. After a restart ${entry.after || 'it uses the built in ones'}`}.`;
    return `${entry.cold && !entry.seen ? entry.cold : entry.now}${state === 'unreadable' ? ' until it opens again' : entry.until ? ` until ${entry.until}` : ''}.`;
}

// orLast: while the file cannot be used, give the settings read last when there are any
function read(entry, orLast = false) {
    const found = look(entry);
    entry.last = found.state;
    const last = orLast && entry.kept && (!found.data || found.state === 'copied') ? parseJson(entry.kept) : null;
    if (last) entry.stale = true;
    else if (found.state !== 'ok') entry.guessed = true; // whoever asked got settings that are not in the file and may save them later
    if (found.state !== entry.told) {
        if (howText(entry, found.state)) console.error(`⚠️ ${entry.name} ${howText(entry, found.state)}${found.error ? ` (${found.error.code})` : ''}. ${nowText(entry, found.state)}${waitsText(entry, found.state)}`);
        entry.told = found.state;
    }
    return last || found.data || null;
}

// The copies of one file, oldest first: { name, kind, at, nr }. The time is the PC's own, taken from the name.
function copiesOf(entry) {
    const stem = path.basename(entry.name, '.json');
    const copies = [];
    for (const name of fs.readdirSync(path.dirname(entry.file))) {
        if (!name.startsWith(`${stem}.`)) continue;
        const m = name.slice(stem.length).match(/^\.(damaged|good)-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-(\d+))?\.json$/);
        if (m) copies.push({ name, kind: m[1], at: new Date(m[2], m[3] - 1, m[4], m[5], m[6], m[7]), nr: Number(m[8] || 1) });
    }
    return copies.sort((a, b) => a.at - b.at || a.nr - b.nr);
}

const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

// Keeps the bytes a save is about to replace under a new name, and returns that name. Throws when they cannot be kept.
function keepCopy(entry, bytes, kind) {
    const dir = path.dirname(entry.file);
    const now = stamp(new Date());
    const stem = `${path.basename(entry.name, '.json')}.${kind}-${now}`;
    let name;
    // counts on from the copies of the same second, so their order stays the order they were made in
    for (let nr = 1 + Math.max(0, ...copiesOf(entry).filter((copy) => stamp(copy.at) === now).map((copy) => copy.nr)); ; nr++) {
        name = nr === 1 ? `${stem}.json` : `${stem}-${nr}.json`;
        try {
            fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx', mode: 0o600, flush: true });
            break;
        } catch (error) {
            if (error.code === 'EEXIST') continue; // the other server made that one just now
            try { fs.unlinkSync(path.join(dir, name)); } catch { /* it was never made */ }
            throw error;
        }
    }
    return name;
}

// After the save went through. A file that breaks in the same way again is copied again: the older copy of the same bytes
// goes, so it never pushes out a different one. The new copy always stays, even when the PC's clock was put back.
function dropOlder(entry, name, bytes, kind) {
    const dir = path.dirname(entry.file);
    const older = copiesOf(entry).filter((copy) => copy.name !== name);
    const same = older.filter((copy) => { try { return fs.readFileSync(path.join(dir, copy.name)).equals(bytes); } catch { return false; } });
    const others = older.filter((copy) => copy.kind === kind && !same.includes(copy));
    for (const copy of [...same, ...others.slice(0, Math.max(0, others.length - (MAX_COPIES - 1)))]) {
        try { fs.unlinkSync(path.join(dir, copy.name)); } catch { /* held by another program: the next copy tries again */ }
    }
}

// A server that stopped in the middle of a save left its temp file, and the one of the mail account holds the login. A
// younger one stays: the other server may be saving right now.
function dropLeftovers(file) {
    const name = path.basename(file);
    let names = [];
    try { names = fs.readdirSync(path.dirname(file)); } catch { /* a new kiosk: no data folder yet */ }
    for (const other of names) {
        if (!other.startsWith(`${name}.`) || !/^\d+\.tmp$/.test(other.slice(name.length + 1))) continue;
        const left = path.join(path.dirname(file), other);
        try { if (Date.now() - fs.statSync(left).mtimeMs > FRESH_MS) fs.unlinkSync(left); } catch { /* the next start tries again */ }
    }
}

// Windows never replaces a file that is set to read only
function readOnly(file) {
    try { fs.accessSync(file, fs.constants.W_OK); return false; } catch (error) { return error.code === 'EPERM' || error.code === 'EACCES'; }
}

// The sentence of a refused save or undo is for the page of the admin; the log gets the error code
function refuse(entry, error, sentence) {
    console.warn(`⚠️ ${entry.name} was not changed (${error.code || error.message}).`);
    throw Object.assign(new Error(sentence), { forStaff: sentence });
}
function reason(error, next = 'Try again in a minute') {
    if (error.code === 'EBUSY' || (error.syscall === 'rename' && HELD.includes(error.code))) return `another program has it open. ${next}`;
    return error.code === 'ENOSPC' ? 'the disk is full' : 'Windows did not allow it';
}

// Throws a sentence for staff (error.forStaff) when nothing was saved; the old file is then as it was. Returns a function
// that takes the save back: the exact file from before it, a damaged one included.
function save(entry, data) {
    const found = look(entry);
    const file = `The ${entry.what}`;
    // The page may show the built in settings, while the real ones are still in the file. Saved a minute later, they would replace those
    const next = entry.guessed && (usable(found.state) || found.state === 'unreadable') ? 'Load the page again in a minute and check the settings before you save' : undefined;
    if (found.state === 'unreadable') refuse(entry, found.error, `${file} could not be saved, because ${reason(found.error, next)}.`);
    // the last read did not give the settings in the file, so what is being saved was made from other ones
    if (entry.guessed && entry.last && (found.state === 'ok' ? entry.last !== 'ok' : usable(found.state) && !usable(entry.last))) {
        entry.last = found.state;
        refuse(entry, { message: 'it can be read again only now' }, `${file} can be read again only now, so nothing was saved over it. Load the page again and check the settings, then save.`);
    }
    // the next read would not take these either
    if (!entry.valid(data)) refuse(entry, { message: 'what was to be saved cannot be used' }, `${file} could not be saved, because the new ${entry.things || 'settings'} cannot be used.`);
    const wrong = entry.wrongIn ? entry.wrongIn(data) : [];
    if (wrong.length) refuse(entry, { message: 'a value to save cannot be used' }, `${file} could not be saved, because ${listOf(wrong)} would have no usable value.`);
    if (readOnly(entry.file)) refuse(entry, { message: 'it is read only' }, `${file} could not be saved, because it is set to read only.`);
    const kind = found.state === 'ok' ? 'good' : 'damaged';
    let copy = null;
    // the old file is there as it was, so System Health must not tell of a copy from before a save that never happened
    const dropCopy = () => { if (copy) try { fs.unlinkSync(path.join(path.dirname(entry.file), copy)); } catch { /* the next save tidies up */ } };
    if (['damaged', 'wrong'].includes(found.state) || (found.state === 'ok' && entry.guessed && !entry.noGood)) {
        try {
            copy = keepCopy(entry, found.bytes, kind);
        } catch (error) { refuse(entry, error, `${file} could not be saved, because the old file could not be copied first: ${reason(error)}.`); }
    }
    const bytes = Buffer.from(JSON.stringify(data, null, 2));
    try {
        fs.mkdirSync(path.dirname(entry.file), { recursive: true });
        writeAtomic(entry.file, bytes, { flush: true });
    } catch (error) {
        dropCopy();
        refuse(entry, error, `${file} could not be saved, because ${reason(error, next)}.${found.state === 'ok' ? ' The old settings are still there.' : ''}`);
    }
    if (copy) {
        console.warn(`⚠️ The ${kind} ${entry.name} was copied to ${copy} before the new settings were saved.`);
        try { dropOlder(entry, copy, found.bytes, kind); } catch { /* the save went through: the next copy tries again */ }
    }
    const note = found.bytes && copyNote(entry, found.bytes);
    try { fs.rmSync(noteOf(entry), { force: true }); } catch { /* it counts only for the copy */ }
    const { guessed, stale, kept, filled } = entry;
    Object.assign(entry, { last: 'ok', seen: true, guessed: false, stale: false, kept: entry.keeps ? bytes : null, filled: [] });
    return () => {
        try {
            if (note) writeJsonAtomic(noteOf(entry), note);
            if (found.bytes) writeAtomic(entry.file, found.bytes, { flush: true }); else fs.unlinkSync(entry.file);
        } catch (error) { refuse(entry, error, `${file} could not be put back to the one from before, because ${reason(error)}. The new settings stay saved.`); }
        dropCopy();
        Object.assign(entry, { guessed, stale, kept, filled });
        if (found.state === 'missing') entry.seen = false;
    };
}

// Why the file cannot be used in this state, in staff words, or null
function trouble(entry, state) {
    if (!howText(entry, state)) return null;
    const these = entry.page || 'these settings';
    const next = state === 'unreadable' ? 'Nothing is saved over the file while it cannot be opened.'
        : state === 'copied' ? `Put it back from a backup, or open ${these}, check every setting and save there.`
        : state === 'wrong' ? `Save ${these} again to put that right. A copy of the file from before is kept then.`
        : entry.repair || (state === 'gone' ? `Save ${these} again to make a new file.`
            : `The damaged file is still there, and a copy of it is kept when ${these} are saved again.`);
    const lost = entry.lost && !entry.kept && state !== 'unreadable' ? ` ${entry.lost}` : '';
    return `The ${entry.what} (${entry.name}) ${howText(entry, state)}. ${nowText(entry, state)}${waitsText(entry, state)} ${next}${lost}`;
}

// Asked before a save of only some of the settings: it writes all the others again as well. While some of those are built in
// ones that nobody chose, this gives the sentence for staff, or else null
function partProblem(entry) {
    const { state } = look(entry);
    if (!howText(entry, state) || (entry.kept && !entry.filled.length)) return null;
    const why = 'Saving only this change would also save built in values that nobody chose.';
    const next = state === 'unreadable' ? `${entry.partly ? '' : `${why} `}Try again in a minute.` : entry.partly || `${why} Open ${entry.page}, check every setting and save there first.`;
    return `The ${entry.what} (${entry.name}) ${howText(entry, state)}. ${next}`;
}

// The same as an error for the page
function needAll(entry) {
    const problem = partProblem(entry);
    if (problem) throw Object.assign(new Error(problem), { forStaff: problem, status: 409 });
}

// The newest copy, while an admin may still have to put settings back, or null
function lately(entry, now) {
    let copy;
    try { copy = copiesOf(entry).pop(); } catch { return null; }
    if (!copy || now - copy.at > TELL_DAYS * 24 * 60 * 60 * 1000) return null;
    const when = copy.at.toLocaleString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    const was = copy.kind === 'good' ? 'could not be read for a while, so a page may have shown ' + (entry.keeps ? 'other settings' : 'the built in settings') : 'was damaged';
    return `The ${entry.what} (${entry.name}) ${was}. A copy of it was kept on ${when}, just before a save: ${copy.name} in the data folder of the kiosk. ${entry.check} This line goes away ${TELL_DAYS} days after the copy was made.`;
}

// One settings file. read() gives what is saved, or null when there is nothing that can be used. state() says how that
// read went (ok, missing, gone, damaged or unreadable), and trouble() says it in staff words, or null. note() is that for
// a page: problem is trouble(), held says that the file cannot be opened, so it can be fine again at any moment, and builtIn
// says that the server has nothing but the built in settings, so a page that was opened before can still show the saved ones.
// lastGood() is read(), but while the file cannot be used it gives the settings this server read last, when there are any.
// wrongIn(data) gives the places of the values that cannot be used, such as ['feedback.enabled'], and wrong() gives the ones
// the last read found. mark() is another text after each save, for whoever keeps something made from the settings.
function open(name, wrongIn = null, builtIn = {}) {
    let file = opened.get(name);
    if (!file) {
        const entry = { ...FILES[name], name, file: (FILES[name].elsewhere && FILES[name].elsewhere()) || paths.dataFile(name), last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false, wrong: null };
        dropLeftovers(entry.file);
        file = { entry, read: () => read(entry), lastGood: () => read(entry, true), state: () => entry.last, mark: () => markOf(entry), wrong: () => (entry.last === 'wrong' ? entry.wrong.places : []), save: (data) => save(entry, data), trouble: () => trouble(entry, entry.last), partProblem: () => partProblem(entry), needAll: () => needAll(entry),
            checkCopy: (older) => checkCopy(entry, older),
            note: () => ({ problem: trouble(entry, entry.last), held: entry.last === 'unreadable', builtIn: Boolean(HOW[entry.last]) && !entry.kept }) };
        opened.set(name, file);
    }
    // read at once, so a file that breaks before its first use still has settings to go on with
    if (wrongIn) {
        Object.assign(file.entry, { wrongIn, builtIn });
        file.entry.last ??= look(file.entry).state; // a file that is broken now and deleted later is missed
    }
    return file;
}

// Every settings file staff should look at: [{ name, text }], for System Health
function problems(now = new Date()) {
    return Object.keys(FILES).filter((name) => !FILES[name].log).map((name) => {
        const { entry } = open(name);
        return { name, text: trouble(entry, look(entry).state) || lately(entry, now) };
    }).filter((problem) => problem.text);
}

module.exports = { open, problems, wrongSwitches, isNumber, MAX_COPIES, TELL_DAYS };
// <Jun Kai end>
