// Owner: shared (lead: Role 3, Jun Kai).
// How much the servers print in the terminal. console.debug is request chatter ("Fetching overlay data...",
// "Found 6 overlays", the steps of saving one visit) and stays silent unless backend/.env has LOG_LEVEL=debug;
// console.log (startup lines and one line per real action), console.warn and console.error always print.
// <Jun Kai start>
const silent = () => {};
function setupLogging(level = process.env.LOG_LEVEL) {
    if (String(level || '').trim().toLowerCase() === 'debug') return false;
    console.debug = silent;
    return true;
}
// <Jun Kai end>

// <Jun Kai start>
// Warnings and errors are also kept as one JSON line each in logs/app-events-<process>.jsonl, so the anomaly detection
// (backend/features/aiops) can see error bursts and kinds of error never seen before. Lines that start with "[aiops]"
// are the detection's own and are skipped, so it never feeds on itself. keep() below adds lines that are neither.
const fs = require('fs');
const path = require('path');
const util = require('util');
const paths = require('./paths');

const LOG_DIR = path.join(paths.ROOT, 'logs');
const MAX_MESSAGE_CHARS = 400;
const SKIP_PREFIX = '[aiops]';
// No line holds the email address of a visitor or the name of a photo, which starts with the name of the visitor. They are
// taken out of the finished text, so it does not matter in which field of an error they stand (message, path, dest, stack).
// The word for a photo has no signs that end a path in templateOf (aiops/detectors.js): the same fault stays the same kind.
// A name that is only a number belongs to no visitor and stays: the archive check tells "photos/lost-found/12.png" that way.
const PHOTO = 'photo-of-a-visitor';
const PHOTO_IN_FOLDER = /(?<=^|[^\w-]|%2F|%5C)((?:uploads|photos|processed|lost-found)(?:[\\/]|%2F|%5C)+)(?!\d+\.(?:png|jpe?g|gif|webp)\b)[^\r\n"<>|:*?\\/]{1,255}?\.(?:png|jpe?g|gif|webp)\b/gi;
// without its folder: the two photo routes end every name with the time (feedback/routes.js)
const PHOTO_ALONE = /[\w%.-]{0,255}\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(?:_[0-9a-f]+)?\.(?:png|jpe?g|gif|webp)\b/gi;
// a path that was cut off somewhere in the name
const PHOTO_CUT_OFF = /(uploads(?:[\\/]|%2F|%5C)+(?:photos|processed|lost-found)(?:[\\/]|%2F|%5C)+)(?!\d+\.(?:png|jpe?g|gif|webp)\b)[^\s"'<>|:*?\\/]+/gi;

// The form takes any address without a space that has one @ and a dot behind it, so every sign can belong to it. It begins
// behind a quote or a bracket that opens around it and ends in front of the one that closes it, or of the end of a sentence.
const PAIRS = { '"': '"', "'": "'", '`': '`', '<': '>', '(': ')', '[': ']', '{': '}' };
const LONGEST = 254; // the form takes no longer one
const isDomain = (text) => /.[.,]./.test(text); // a comma is a dot with a typing mistake
const withoutEnd = (text) => text.replace(/[.,;:!?\\]+$/, '');
// What can stand in front of the opening quote or bracket and stays, like {"id":7,"email": in front of "a@b.com". Anything
// else belongs to the address, because the form takes quotes and brackets in it too
const OBJECT_TEXT = /^(?:"(?:\\.|[^"\\])*"(?=[:,\]}])|'(?:\\.|[^'\\])*'(?=[:,\]}])|true|false|null|[[\]{}(),:<>\d.+-])*$/;
// "@scope/package@1.2.3" and the folders of such a package, also in the address of a file, and an account of the database
const isPackage = (before, behind) => /(?:node_modules|npm)[\\/]+$/.test(before)
    || (/(?:\/npm|@[\w.-]+)\/[\w.-]+$/.test(before) && /^\d+\.\d+\.\d+(?!\.?\d)/.test(behind));
const isAccount = (before, behind) => /\buser '[^']*'$/i.test(before) && behind.startsWith("'");
// How far the address goes on behind its @. opened: the signs of PAIRS that stand in front of it. more: another @ follows
function domainOf(behind, opened, more) {
    const own = []; // the brackets of the address itself that are still open
    for (let i = 0; i < behind.length; i++) {
        if (own.at(-1) === behind[i]) own.pop();
        else if ('<([{'.includes(behind[i])) own.push(PAIRS[behind[i]]);
        else if (opened.some((sign) => PAIRS[sign] === behind[i])) {
            const domain = withoutEnd(behind.slice(0, i));
            if (isDomain(domain)) return domain;
        }
    }
    const first = more ? withoutEnd(behind.replace(/[,;][^,;]*$/, '')) : ''; // "a@b.com,c@d.com"
    return isDomain(first) ? first : withoutEnd(behind);
}

function withoutEmails(text) {
    const firsts = Object.keys(PAIRS).map((sign) => [sign, text.indexOf(sign)]).filter(([, at]) => at >= 0);
    let clean = '';
    let done = 0; // clean holds the text up to here
    let from = 0; // behind the last @ or the last address
    for (const { 0: sign, index } of text.matchAll(/@|%40/g)) {
        const before = text.slice(Math.max(0, index - LONGEST), index);
        const run = before.slice(Math.max(0, from - index + before.length)).split(/\s/).pop();
        from = index + sign.length;
        const [behind] = text.slice(from, from + LONGEST).split(/\s|@|%40/, 1);
        if (!run || !isDomain(behind) || isPackage(before, behind) || isAccount(before, behind)) continue;
        let start = 0;
        for (const { 0: opens, index: at } of run.matchAll(/["'`<([{]/g)) {
            if (at + 1 < run.length && behind.includes(PAIRS[opens]) && OBJECT_TEXT.test(run.slice(0, at))) start = at + 1;
        }
        const name = run.slice(start);
        if (/^.{0,2}\*{3}$/.test(name)) continue;
        const opened = firsts.filter(([, at]) => at < index).map(([opens]) => opens);
        const more = /^(?:@|%40)/.test(text.slice(from + behind.length, from + behind.length + 3));
        clean += `${text.slice(done, index - name.length)}<email>`;
        done = from + domainOf(behind, opened, more).length;
        from = done + /^["'`>)\]}]*[,;]?/.exec(text.slice(done, done + 9))[0].length; // in a list without spaces the next one begins behind the comma
    }
    return clean + text.slice(done);
}
const withoutVisitor = (text) => withoutEmails(String(text)).replace(PHOTO_IN_FOLDER, `$1${PHOTO}`).replace(PHOTO_ALONE, PHOTO)
    .replace(PHOTO_CUT_OFF, `$1${PHOTO}`);

// The values given to console.log and the others. When there is nothing to take out, they go on as they are
function cleaned(args) {
    const text = util.format(...args);
    const clean = withoutVisitor(text);
    return clean === text ? args : [clean];
}

// Texts about something a server does on purpose, such as stopping a visitor email at the limit. A line that prints one
// of them as an error is kept as a warning, so it does not count as a server error.
const onPurpose = new Set();
let active = null;

// The code of an error stands behind its stack, where a kept line is cut off, so it is kept beside the line. Nothing else of an error is: it can hold a login or a visitor
const isCode = (value) => typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(value); const codesOf = ({ code, responseCode: number, fatal }) => ({ ...(isCode(code) && { code }), ...(Number.isInteger(number) && number >= 100 && number <= 999 && { responseCode: number }), ...(fatal === true && { fatal }) });
function eventFile(processName, dir = LOG_DIR) {
    return path.join(dir, `app-events-${processName}.jsonl`);
}

// Wraps the console: everything still prints, without the visitor, and console.warn and console.error are kept too. Never
// throws: a file problem is reported once through the original console.warn and then ignored. Returns { file, stop }; stop()
// puts the console back (tests).
function captureEvents(processName, { dir = LOG_DIR, maxBytes = 5 * 1024 * 1024 } = {}) {
    if (active) return active;
    const file = eventFile(processName, dir);
    const { debug, log, info, warn, error } = console;
    const original = { debug, log, info, warn, error };
    let size = 0;
    let failed = false;
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.closeSync(fs.openSync(file, 'a')); // made now, so a missing file means trouble and not "nothing happened yet"
        size = fs.statSync(file).size;
    } catch { /* it starts at 0; a real problem shows on the first write */ }

    const append = (level, args) => {
        if (typeof args[0] === 'string' && args[0].startsWith(SKIP_PREFIX)) return;
        try {
            const message = withoutVisitor(util.format(...args)).slice(0, MAX_MESSAGE_CHARS);
            const line = `${JSON.stringify({ at: new Date().toISOString(), process: processName, level, message, ...codesOf(args.find((arg) => arg instanceof Error || typeof arg?.code === 'string') || { code: args.find((arg) => isCode(arg) && (Object.hasOwn(require('os').constants.errno, arg) || /^(?:ER|PROTOCOL)_/.test(arg))) }) })}\n`;
            if (size >= maxBytes) {
                // one older file is kept; when the rename fails the file just grows and the rename is tried again next time
                try { fs.renameSync(file, `${file}.1`); size = 0; } catch { /* ignore */ }
            }
            fs.appendFileSync(file, line, { flag: 'a' });
            size += Buffer.byteLength(line);
        } catch (error) {
            if (failed) return;
            failed = true;
            original.warn(`[aiops] cannot write ${file} (${error.message}); warnings stay in the terminal only`);
        }
    };
    for (const kind of ['debug', 'log', 'info']) {
        if (console[kind] !== silent) console[kind] = (...args) => original[kind](...cleaned(args));
    }
    console.warn = (...args) => { original.warn(...cleaned(args)); append('warn', args); };
    console.error = (...args) => { original.error(...cleaned(args)); append(args.some((arg) => onPurpose.has(arg)) ? 'warn' : 'error', args); };
    active = {
        file,
        append,
        stop() {
            Object.assign(console, original);
            active = null;
        }
    };
    return active;
}

// Writes a line into this server's file only: nothing is printed, and at the level "info" it is no warning or error for the
// anomaly detection. For things a page counts later (backend/features/email/heldBack.js).
function keep(message) {
    if (active) active.append('info', [message]);
}

// A value from a request, made safe to print in the terminal: line breaks are taken out, so a value cannot start a
// line that looks like a real log line ("✅ Admin signed in").
function forLog(value) {
    return String(value).replace(/[\r\n]/g, '');
}

// A visitor email for the log: the first two letters and the domain only ("jo***@gmail.com"). Visitor emails are
// encrypted in the database, so the terminal should not show them in full either.
function emailForLog(value) {
    const text = forLog(value);
    const at = text.lastIndexOf('@');
    if (at < 1) return text ? '***' : text;
    return `${text.slice(0, Math.min(2, at))}***${text.slice(at)}`;
}

module.exports = { setupLogging, captureEvents, keep, onPurpose, eventFile, withoutVisitor, withoutEmails, codesOf, forLog, emailForLog };
// <Jun Kai end>
