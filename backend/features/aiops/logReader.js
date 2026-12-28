// Owner: Role 3, Jun Kai.
// Reads the warning and error lines that core/log.js captureEvents keeps (logs/app-events-<process>.jsonl, one JSON
// line each) for the log detectors: the tail of each file once at the start, then only what was added since.
// <Jun Kai start>
const fs = require('fs');
const { codesOf } = require('../../core/log');

const TAIL_BYTES = 2 * 1024 * 1024;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 50000;
const NEWLINE = 10;

// numbers -> #, the part of detectors.templateOf that matters here; used until detectors.js (built next to this
// file) is there
const mask = (message) => String(message).replace(/\d+/g, '#');
let detectors = null;
function templateOf(message) {
    if (!detectors) {
        try {
            detectors = require('./detectors');
        } catch (error) {
            if (error.code !== 'MODULE_NOT_FOUND' || !/detectors/.test(error.message)) throw error;
            return mask(message);
        }
    }
    return typeof detectors.templateOf === 'function' ? detectors.templateOf(message) : mask(message);
}

// size and identity of a file (the identity tells a rotated file from the fresh one that took its name); null when missing
function statOf(file) {
    try {
        const stat = fs.statSync(file, { bigint: true });
        if (!stat.isFile()) return null;
        return { size: Number(stat.size), id: stat.ino ? String(stat.ino) : null };
    } catch {
        return null;
    }
}
// for a file statOf() gives nothing for: not there at all, or there and not readable
function whyNot(file) {
    try { fs.statSync(file); } catch (error) { if (error.code === 'ENOENT') return 'missing'; }
    return 'unread';
}
const sizeOf = (file) => {
    const stat = statOf(file);
    return stat ? stat.size : -1;
};

// bytes [from, to) of a file; null when it cannot be read
function readBytes(file, from, to) {
    let fd = null;
    try {
        fd = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(Math.max(0, to - from));
        let total = 0;
        while (total < buffer.length) {
            const n = fs.readSync(fd, buffer, total, buffer.length - total, from + total);
            if (!n) break;
            total += n;
        }
        return buffer.subarray(0, total);
    } catch {
        return null;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
}

function parseLine(line) {
    let event;
    try { event = JSON.parse(line); }
    catch { return null; }
    if (!event || typeof event !== 'object' || typeof event.message !== 'string' || typeof event.level !== 'string') return null;
    const ms = Date.parse(event.at);
    if (Number.isNaN(ms)) return null;
    return { at: event.at, process: typeof event.process === 'string' ? event.process : '', level: event.level, message: event.message, ...codesOf(event), ms };
}

// The whole lines in bytes [from, to): { events, end } where end is the byte after the last complete line, so a line
// still being written is read whole next time. midLine drops the part of a line the window starts in. failed: the file
// could not be read, so there may be lines that are not in events
function readLines(file, from, to, midLine) {
    const buffer = readBytes(file, from, to);
    if (!buffer) return { events: [], end: from, failed: true };
    let begin = 0;
    if (midLine) {
        const first = buffer.indexOf(NEWLINE);
        if (first < 0) return { events: [], end: from + buffer.length };
        begin = first + 1;
    }
    const last = buffer.lastIndexOf(NEWLINE);
    if (last < begin) return { events: [], end: from + begin };
    const events = [];
    for (const line of buffer.toString('utf8', begin, last).split('\n')) {
        const event = line.trim() ? parseLine(line) : null;
        if (event) events.push(event);
    }
    return { events, end: from + last + 1 };
}

// One look at the lines of a file since a moment, for a page that counts them: { events, complete }, or null when the file
// cannot be read. complete is false when the lines that are left do not reach back to that moment. first is the time of the
// first line, or null when there is none.
function readBack(file, sinceMs) {
    const look = (name) => {
        try {
            const stat = fs.statSync(name);
            const { size, mtimeMs } = stat;
            if (!stat.isFile()) return null;
            const from = Math.max(0, size - TAIL_BYTES);
            const { events } = readLines(name, from, size, from > 0);
            if (size > 0 && !events.length) return null;
            return { events, whole: from === 0, reaches: size > 0 ? events.some((e) => e.ms < sinceMs) : mtimeMs < sinceMs };
        } catch {
            return null;
        }
    };
    const newest = look(file);
    if (!newest) return null;
    // the older file continues the newer one only when that one was read from its first line
    const older = newest.whole && sizeOf(`${file}.1`) > 0 ? look(`${file}.1`) : null;
    const events = [...(older ? older.events : []), ...newest.events].filter((e) => e.ms >= sinceMs);
    const first = ((older && older.events[0]) || newest.events[0] || { ms: null }).ms;
    return { events, first, complete: newest.reaches || !!(older && older.reaches) };
}

// files: the event files to follow (each may have a .1 next to it, the one captureEvents rotated out); now may return
// milliseconds or a Date
function createLogReader(files, { now = () => Date.now() } = {}) {
    const list = Array.isArray(files) ? files : [files];
    // file -> { offset: byte after the last line read, id, why: 'missing' or 'unread' when the last read failed, start: the
    // time of the first line read (ms) when older ones may have been left out, else null }
    const tracked = new Map();
    let events = [];
    let readAt = null; // when the files were last read (ms)
    let dropped = null; // the time of the oldest line left (ms) after the ceiling cut older ones
    const nowMs = () => {
        const t = now();
        return t instanceof Date ? t.getTime() : Number(t);
    };

    function take(found) {
        for (const event of found) if (event.level !== 'info') events.push(event); // those are only for the page that counts them (readBack)
    }

    // the 7-day cut, oldest first, and a ceiling so a flood of errors cannot fill the memory
    function settle() {
        readAt = nowMs();
        const cutoff = readAt - KEEP_MS;
        events = events.filter((e) => e.ms >= cutoff).sort((a, b) => a.ms - b.ms);
        if (events.length > MAX_EVENTS) {
            events = events.slice(events.length - MAX_EVENTS);
            dropped = events[0].ms;
        }
    }

    function tail(file) {
        const stat = statOf(file);
        if (!stat) return { events: [], end: 0, id: null, why: whyNot(file), cut: false };
        const from = Math.max(0, stat.size - TAIL_BYTES);
        const found = readLines(file, from, stat.size, from > 0);
        return { ...found, id: stat.id, why: found.failed ? 'unread' : null, cut: from > 0 };
    }

    function load() {
        for (const file of list) {
            const older = sizeOf(`${file}.1`) > 0 ? tail(`${file}.1`).events : null;
            if (older) take(older);
            const result = tail(file);
            take(result.events);
            // lines are left out in front of a tail, and an older file means that the one before it was removed
            const first = result.cut || !older || !older.length ? result.events[0] : older[0];
            tracked.set(file, { offset: result.end, id: result.id, why: result.why, start: result.cut || older ? (first ? first.ms : nowMs()) : null });
        }
        settle();
    }

    function readNew() {
        for (const file of list) {
            const seen = tracked.get(file) || { offset: 0, id: null, start: null };
            const stat = statOf(file);
            let offset = seen.offset;
            let why = stat ? null : whyNot(file);
            const replaced = !stat || stat.size < offset || (!!stat.id && !!seen.id && stat.id !== seen.id);
            if (replaced && offset > 0) {
                // rotated by captureEvents (or gone): the lines written since the last read are in the .1 file now
                const rotatedSize = sizeOf(`${file}.1`);
                if (rotatedSize >= offset) take(readLines(`${file}.1`, offset, rotatedSize, false).events);
                offset = 0;
            }
            if (stat && stat.size > offset) {
                const result = readLines(file, offset, stat.size, false);
                take(result.events);
                offset = result.end;
                if (result.failed) why = 'unread';
            }
            tracked.set(file, { offset, id: stat ? stat.id : null, why, start: seen.start });
        }
        settle();
    }

    // what the lines can miss, for a page that says nothing was logged. from: lines before this moment may have been left
    // out (ms; null when all of the last 7 days were read); to: the last read (ms), which stops while the detection is off. historyHours() cannot tell: one old line of the other server is enough for it
    function reach() {
        const files = list.map((file) => [file, tracked.get(file) || { why: 'unread', start: null }]);
        const starts = [dropped, ...files.map(([, f]) => f.start)].filter((ms) => ms !== null);
        const named = (why) => files.filter(([, f]) => f.why === why).map(([file]) => file);
        return { from: starts.length ? Math.max(...starts) : null, to: readAt, missing: named('missing'), unread: named('unread') };
    }

    // reach is a hidden property, so the list stays a plain one for the detectors
    function eventsSince(hours = 24) {
        const from = nowMs() - hours * 60 * 60 * 1000;
        const found = events.filter((e) => e.ms >= from).map((e) => ({ at: e.at, process: e.process, level: e.level, message: e.message, ...codesOf(e) }));
        return Object.defineProperty(found, 'reach', { value: reach() });
    }

    // the templates (message with its numbers and ids masked) seen before this moment
    function known(beforeMs) {
        const before = beforeMs instanceof Date ? beforeMs.getTime() : Number(beforeMs);
        const templates = new Set();
        // each line is turned into its template once (an error flood keeps up to 50,000 lines, checked every minute)
        for (const e of events) if (e.ms < before) templates.add(e.template || (e.template = templateOf(e.message)));
        return templates;
    }

    function historyHours() {
        return events.length ? Math.max(0, (nowMs() - events[0].ms) / (60 * 60 * 1000)) : 0;
    }

    return { load, readNew, events: eventsSince, known, historyHours };
}

module.exports = { createLogReader, readBack, TAIL_BYTES, KEEP_MS, MAX_EVENTS };
// <Jun Kai end>
