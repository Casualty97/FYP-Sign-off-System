// Owner: Role 3, Jun Kai.
// The settings files the admin page saves in backend/data and both servers read. A file that is cut off or damaged (the
// PC lost power, the disk was full, a slip in a text editor) never turns into the built in settings without a word:
//  - reading it gives null, so the feature uses its built in settings, and the log says so once
//  - before anything is saved over it, it is copied next to it as <name>.damaged-<date>-<time>.json; 3 copies are kept
//  - System Health says so (problems()) until it is saved again, and for 7 days after a copy was made
// A file that cannot be opened (another program holds it) is not damaged: nothing is saved until it opens again. A file
// that is not there is a new kiosk. Nothing written or answered here quotes a file, because one of them holds the mail
// login; the text of a JSON error does quote it, so that text is never passed on.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { readBytes, writeJsonAtomic } = require('./jsonFile');

const isSettings = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// what: the file in staff words; now: what it means for the kiosk that the file cannot be used, and until when for a
// damaged one; check: what to look at after a new save
const FILES = {
    'parametersConfig.json': {
        what: 'kiosk settings file', valid: isSettings,
        now: 'The built in kiosk settings are in use',
        check: 'Check the kiosk and tree settings: some may be back to the built in ones.'
    },
    'emailConfig.json': {
        what: 'mail account file', valid: isSettings,
        now: 'After a restart the kiosk has no mail login', until: 'the account is entered again on the Mail Account page',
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
        check: 'Check the pledge topics.'
    }
};
const MAX_COPIES = 3;
const TELL_DAYS = 7;
const SAVE_MS = 1000; // an admin waits for this save, so it keeps trying longer than the background writes do
const READ_TRIES = 5;
const HELD = ['EBUSY', 'EPERM', 'EACCES'];
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const opened = new Map();

// { state: 'ok', data }, { state: 'missing' }, { state: 'damaged', bytes } or { state: 'unreadable', code }
function look(entry) {
    let bytes;
    // the other server or a virus scanner can hold the file for a moment; a file that stays held is tried once per read
    const tries = entry.told === 'unreadable' ? 1 : READ_TRIES;
    for (let attempt = 1; ; attempt++) {
        try { bytes = readBytes(entry.file); break; } catch (error) {
            if (error.code === 'ENOENT') return { state: 'missing' };
            if (attempt >= tries || !HELD.includes(error.code)) return { state: 'unreadable', code: error.code || 'unknown error' };
            pause(10);
        }
    }
    let data;
    try { data = JSON.parse(bytes.toString('utf8')); } catch { /* cut off or not JSON: data stays empty, which is not valid */ }
    return entry.valid(data) ? { state: 'ok', data } : { state: 'damaged', bytes };
}

const nowText = (entry, state) => `${entry.now}${state === 'unreadable' ? ' until it opens again' : entry.until ? ` until ${entry.until}` : ''}.`;

function read(entry) {
    const found = look(entry);
    entry.last = found.state;
    if (found.state !== entry.told) {
        if (found.state === 'damaged') console.error(`⚠️ ${entry.name} could not be read: it is cut off or damaged. ${nowText(entry, 'damaged')}`);
        if (found.state === 'unreadable') console.error(`⚠️ ${entry.name} could not be opened (${found.code}). ${nowText(entry, 'unreadable')}`);
        entry.told = found.state;
    }
    return found.state === 'ok' ? found.data : null;
}

// The copies of one file, oldest first: { name, at, nr }. The time is the PC's own, taken from the name.
function copiesOf(entry) {
    const stem = path.basename(entry.name, '.json');
    const copies = [];
    for (const name of fs.readdirSync(path.dirname(entry.file))) {
        if (!name.startsWith(`${stem}.damaged-`)) continue;
        const m = name.slice(stem.length).match(/^\.damaged-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-(\d+))?\.json$/);
        if (m) copies.push({ name, at: new Date(m[1], m[2] - 1, m[3], m[4], m[5], m[6]), nr: Number(m[7] || 1) });
    }
    return copies.sort((a, b) => a.at - b.at || a.nr - b.nr);
}

const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

// Keeps the bytes that could not be read under a new name, and returns that name. Throws when they cannot be kept.
function keepCopy(entry, bytes) {
    const dir = path.dirname(entry.file);
    const older = copiesOf(entry);
    const now = stamp(new Date());
    const stem = `${path.basename(entry.name, '.json')}.damaged-${now}`;
    let name;
    // counts on from the copies of the same second, so their order stays the order they were made in
    for (let nr = 1 + Math.max(0, ...older.filter((copy) => stamp(copy.at) === now).map((copy) => copy.nr)); ; nr++) {
        name = nr === 1 ? `${stem}.json` : `${stem}-${nr}.json`;
        try {
            fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx', mode: 0o600, flush: true });
            break;
        } catch (error) {
            if (error.code === 'EEXIST' && nr < 99) continue; // the other server made that one just now
            if (error.code !== 'EEXIST') try { fs.unlinkSync(path.join(dir, name)); } catch { /* it was never made */ }
            throw new Error(`The damaged ${entry.name} could not be copied (${error.code || 'unknown error'}), so nothing was saved over it.`);
        }
    }
    // a save that is tried again copies the same file again: the older copy of the same bytes goes, so it never pushes out
    // a different one. The new copy always stays, even when the PC's clock was put back.
    const same = older.filter((copy) => { try { return fs.readFileSync(path.join(dir, copy.name)).equals(bytes); } catch { return false; } });
    const others = older.filter((copy) => !same.includes(copy));
    for (const copy of [...same, ...others.slice(0, Math.max(0, others.length - (MAX_COPIES - 1)))]) {
        try { fs.unlinkSync(path.join(dir, copy.name)); } catch { /* held by another program: the next copy tries again */ }
    }
    return name;
}

// Throws when nothing was saved; the old file is then still there.
function save(entry, data) {
    const found = look(entry);
    if (found.state === 'unreadable') throw new Error(`${entry.name} could not be opened (${found.code}), so nothing was saved. Try again in a minute.`);
    // the last read gave the built in settings, so what is being saved was made from those and not from the real ones
    if (found.state === 'ok' && entry.last && entry.last !== 'ok') {
        entry.last = 'ok';
        throw new Error(`${entry.name} can be read again only now, so nothing was saved over it. Load the page again and check the settings, then save.`);
    }
    if (found.state === 'damaged') console.warn(`⚠️ The damaged ${entry.name} was copied to ${keepCopy(entry, found.bytes)} before the new settings were saved.`);
    try { writeJsonAtomic(entry.file, data, { flush: true, patience: SAVE_MS }); } catch (error) {
        // a page shows this, so it is a sentence and not the system's own line with the folder in it
        throw new Error(`${entry.name} could not be written (${error.code || 'unknown error'}), so nothing was saved and the old settings are still there.`);
    }
    entry.last = 'ok';
}

// Why the file cannot be used right now, in staff words, or null
function trouble(entry) {
    const { state } = look(entry);
    const file = `The ${entry.what} (${entry.name})`;
    if (state === 'damaged') return `${file} could not be read. ${nowText(entry, state)} The damaged file is still there, and a copy of it is kept when these settings are saved again.`;
    if (state === 'unreadable') return `${file} could not be opened just now. ${nowText(entry, state)} Nothing is saved over it before that.`;
    return null;
}

// The newest copy, while an admin may still have to put settings back, or null
function lately(entry, now) {
    let copy;
    try { copy = copiesOf(entry).pop(); } catch { return null; }
    if (!copy || now - copy.at > TELL_DAYS * 24 * 60 * 60 * 1000) return null;
    const when = copy.at.toLocaleString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    return `The ${entry.what} (${entry.name}) was damaged. A copy of it was kept on ${when}, before new settings were saved: ${copy.name} in backend/data. ${entry.check} This line goes away ${TELL_DAYS} days after the copy was made.`;
}

// One settings file. read() gives what is saved, or null when there is nothing that can be used, and state() how that
// read went (ok, missing, damaged or unreadable); save(data) throws when nothing was saved; trouble() looks at the file
// again and says why it cannot be used right now, or null.
function open(name) {
    if (!opened.has(name)) {
        const entry = { ...FILES[name], name, file: paths.dataFile(name), last: null, told: null };
        opened.set(name, { entry, read: () => read(entry), state: () => entry.last, save: (data) => save(entry, data), trouble: () => trouble(entry) });
    }
    return opened.get(name);
}

// Every settings file staff should look at: [{ name, text }], for System Health
function problems(now = new Date()) {
    return Object.keys(FILES).map((name) => {
        const { entry } = open(name);
        return { name, text: trouble(entry) || lately(entry, now) };
    }).filter((problem) => problem.text);
}

module.exports = { open, problems, MAX_COPIES, TELL_DAYS };
// <Jun Kai end>
