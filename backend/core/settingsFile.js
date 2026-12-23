// Owner: Role 3, Jun Kai.
// The settings files the admin page saves in backend/data and both servers read. A file that is cut off or damaged (the
// PC lost power, the disk was full, a slip in a text editor) never turns into the built in settings without a word:
//  - reading it gives null, so the feature uses its built in settings, and the log says so once
//  - before anything is saved over it, it is copied next to it as <name>.damaged-<date>-<time>.json
//  - System Health says so (problems()) until it is saved again, and for 7 days after a copy was made
// A file that cannot be opened (another program holds it) is not damaged: nothing is saved until it opens again. A page
// opened in the meantime shows the built in settings and may save them later, so the first save after it copies the good
// file too, as <name>.good-<date>-<time>.json. The newest 3 copies of each kind are kept.
// A file that is not there is a new kiosk, unless this server had read it before. Nothing written or answered here quotes
// a file, because one of them holds the mail login.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { readBytes, parseJson, writeAtomic, writeJsonAtomic, FRESH_MS } = require('./jsonFile');

const isSettings = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// what: the file in staff words; now: what it means for the kiosk that the file cannot be used, and until when (cold: the
// same when this server never had a good file); check: what to look at after a new save; repair: what staff can do
const FILES = {
    'parametersConfig.json': {
        what: 'kiosk settings file', valid: isSettings,
        now: 'The built in kiosk settings are in use',
        check: 'Check the kiosk and tree settings: some may be back to the built in ones.'
    },
    'emailConfig.json': {
        what: 'mail account file', valid: isSettings,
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

// { state: 'ok', data, bytes }, { state: 'missing' }, { state: 'gone' } when this server had read it before,
// { state: 'damaged', bytes } or { state: 'unreadable', error }
function look(entry) {
    let bytes;
    // the other server or a virus scanner can hold the file for a moment; a file that stays held is tried once per read
    const tries = entry.told === 'unreadable' ? 1 : READ_TRIES;
    for (let attempt = 1; ; attempt++) {
        try { bytes = readBytes(entry.file); break; } catch (error) {
            if (error.code === 'ENOENT') return { state: entry.seen ? 'gone' : 'missing' };
            if (attempt >= tries || !HELD.includes(error.code)) return { state: 'unreadable', error };
            pause(10);
        }
    }
    let data;
    try { data = parseJson(bytes); } catch { /* cut off or not JSON: data stays empty, which is not valid */ }
    if (!entry.valid(data)) return { state: 'damaged', bytes };
    entry.seen = true;
    return { state: 'ok', data, bytes };
}

const HOW = { damaged: 'could not be read: it is cut off or damaged', unreadable: 'could not be opened just now', gone: 'is not there any more' };
const nowText = (entry, state) => `${entry.cold && !entry.seen ? entry.cold : entry.now}${state === 'unreadable' ? ' until it opens again' : entry.until ? ` until ${entry.until}` : ''}.`;

function read(entry) {
    const found = look(entry);
    entry.last = found.state;
    if (found.state !== 'ok') entry.guessed = true; // whoever asked got the built in settings and may save them later
    if (found.state !== entry.told) {
        if (HOW[found.state]) console.error(`⚠️ ${entry.name} ${HOW[found.state]}${found.error ? ` (${found.error.code})` : ''}. ${nowText(entry, found.state)}`);
        entry.told = found.state;
    }
    return found.state === 'ok' ? found.data : null;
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
// younger one stays: the other server may be saving right now. Without the settings file itself all of them stay, because
// then the temp file can be all that is left of the settings.
function dropLeftovers(file) {
    const name = path.basename(file);
    let names = [];
    try { names = fs.readdirSync(path.dirname(file)); } catch { /* a new kiosk: no data folder yet */ }
    if (!names.includes(name)) return;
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
    const next = entry.guessed && ['ok', 'unreadable'].includes(found.state) ? 'Load the page again in a minute and check the settings before you save' : undefined;
    if (found.state === 'unreadable') refuse(entry, found.error, `${file} could not be saved, because ${reason(found.error, next)}.`);
    // the last read gave the built in settings, so what is being saved was made from those and not from the real ones
    if (found.state === 'ok' && entry.last && entry.last !== 'ok') {
        entry.last = 'ok';
        refuse(entry, { message: 'it can be read again only now' }, `${file} can be read again only now, so nothing was saved over it. Load the page again and check the settings, then save.`);
    }
    if (readOnly(entry.file)) refuse(entry, { message: 'it is read only' }, `${file} could not be saved, because it is set to read only.`);
    const kind = found.state === 'ok' ? 'good' : 'damaged';
    let copy = null;
    // the old file is there as it was, so System Health must not tell of a copy from before a save that never happened
    const dropCopy = () => { if (copy) try { fs.unlinkSync(path.join(path.dirname(entry.file), copy)); } catch { /* the next save tidies up */ } };
    if (found.state === 'damaged' || (found.state === 'ok' && entry.guessed)) {
        try {
            copy = keepCopy(entry, found.bytes, kind);
        } catch (error) { refuse(entry, error, `${file} could not be saved, because the old file could not be copied first: ${reason(error)}.`); }
    }
    try {
        fs.mkdirSync(path.dirname(entry.file), { recursive: true });
        writeJsonAtomic(entry.file, data, { flush: true });
    } catch (error) {
        dropCopy();
        refuse(entry, error, `${file} could not be saved, because ${reason(error, next)}.${found.state === 'ok' ? ' The old settings are still there.' : ''}`);
    }
    if (copy) {
        console.warn(`⚠️ The ${kind} ${entry.name} was copied to ${copy} before the new settings were saved.`);
        try { dropOlder(entry, copy, found.bytes, kind); } catch { /* the save went through: the next copy tries again */ }
    }
    const { guessed } = entry;
    Object.assign(entry, { last: 'ok', seen: true, guessed: false });
    return () => {
        try {
            if (found.bytes) writeAtomic(entry.file, found.bytes, { flush: true }); else fs.unlinkSync(entry.file);
        } catch (error) { refuse(entry, error, `${file} could not be put back to the one from before, because ${reason(error)}. The new settings stay saved.`); }
        dropCopy();
        entry.guessed = guessed;
        if (found.state === 'missing') entry.seen = false;
    };
}

// Why the file cannot be used in this state, in staff words, or null
function trouble(entry, state) {
    if (!HOW[state]) return null;
    const next = state === 'unreadable' ? 'Nothing is saved over it before that.'
        : entry.repair || (state === 'gone' ? 'Save these settings again to make a new file.'
            : 'The damaged file is still there, and a copy of it is kept when these settings are saved again.');
    return `The ${entry.what} (${entry.name}) ${HOW[state]}. ${nowText(entry, state)} ${next}`;
}

// The newest copy, while an admin may still have to put settings back, or null
function lately(entry, now) {
    let copy;
    try { copy = copiesOf(entry).pop(); } catch { return null; }
    if (!copy || now - copy.at > TELL_DAYS * 24 * 60 * 60 * 1000) return null;
    const when = copy.at.toLocaleString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    const was = copy.kind === 'good' ? 'could not be read for a while, so a page may have shown the built in settings' : 'was damaged';
    return `The ${entry.what} (${entry.name}) ${was}. A copy of it was kept on ${when}, just before a save: ${copy.name} in the data folder of the kiosk. ${entry.check} This line goes away ${TELL_DAYS} days after the copy was made.`;
}

// One settings file. read() gives what is saved, or null when there is nothing that can be used. state() says how that
// read went (ok, missing, gone, damaged or unreadable), and trouble() says it in staff words, or null. note() is that for
// a page: problem is trouble(), and held says that the file cannot be opened, so it can be fine again at any moment.
function open(name) {
    if (!opened.has(name)) {
        const entry = { ...FILES[name], name, file: paths.dataFile(name), last: null, told: null, seen: false, guessed: false };
        dropLeftovers(entry.file);
        opened.set(name, { entry, read: () => read(entry), state: () => entry.last, save: (data) => save(entry, data), trouble: () => trouble(entry, entry.last),
            note: () => ({ problem: trouble(entry, entry.last), held: entry.last === 'unreadable' }) });
    }
    return opened.get(name);
}

// Every settings file staff should look at: [{ name, text }], for System Health
function problems(now = new Date()) {
    return Object.keys(FILES).map((name) => {
        const { entry } = open(name);
        return { name, text: trouble(entry, look(entry).state) || lately(entry, now) };
    }).filter((problem) => problem.text);
}

module.exports = { open, problems, MAX_COPIES, TELL_DAYS };
// <Jun Kai end>
