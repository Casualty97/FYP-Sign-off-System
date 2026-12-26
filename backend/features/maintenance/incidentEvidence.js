// Owner: Role 3, Jun Kai.
// A saved copy of what the readings from inside the two servers showed around each time an incident opened. The raw
// readings (aiops/serverReadings.js) are deleted after 3 days, and serverDiagnosis.forIncident() only looks at the latest
// time an incident opened. Without a copy the incident file says "not known" for every older incident and shows nothing
// about the earlier times of an incident that opened again.
// One JSON file per time an incident opened (an episode), backend/data/incident-evidence/<incident id>-<start in ms>.json:
// the reading lines around that time exactly as serverReadings.readWindow() gave them, what serverDiagnosis.diagnose()
// said about them, and the range the lines were read over (serverDiagnosis.readRangeOf(): 5 seconds before the minutes
// judged to 80 seconds after them), so the copy says what its verdicts are based on. No visitor data. A copy is
// "partial" until that range is over and the next reading after it is due, then it is written once more as "final"
// and never changed again. The folder stays within MAX_FILES, MAX_BYTES and MAX_AGE_DAYS; every copy
// removed for that is noted in evicted.json, so the incident file says that a copy was removed instead of showing nothing.
// Only the admin server runs the sweep (backend/server.js). The sweep asks the database which incidents there are: while
// the database is down it changes nothing and the next sweep tries again, so an incident whose readings are deleted
// before the database is back keeps no copy of them. At most LIST_MAX incidents are looked at in one sweep, and
// always the same first ones of the list, so an incident past them gets no copy and no note says why.
// listSaved() gives the newest copies in short without the database. The database panel of the Maintenance page uses it
// (through localView.js), so it has to work while the database is down.
// Nothing here starts an action, sends anything or changes a verdict. The unit tests are in tests/unit/incidentEvidence.test.js.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const clockCheck = require('../../core/clockCheck');
const { isTest } = require('../aiops/fixes');
const { actualEpisodes, timeOf } = require('../aiops/episodes');
const readingFiles = require('../aiops/serverReadings');
const diagnosis = require('./serverDiagnosis');

const DIR = path.join(__dirname, '..', '..', 'data', 'incident-evidence');
const FORMAT = 1;
const SWEEP_EVERY_MS = 2 * 60 * 1000;
const FIRST_SWEEP_MS = 20 * 1000;
// a sweep that takes longer than this is given up, so one call that never answers (the database has no time limit of
// its own) cannot stop every later sweep
const SWEEP_LIMIT_MS = 60 * 1000;
// the PC's clock moved this much more or less than the steady clock between two sweeps: the clock was changed
const CLOCK_JUMP_MS = 5 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// one copy is about 15 to 30 KB (27 reading lines from each server), so 1000 copies stay under 25 MB in normal use.
// The limits are chosen sizes: enough for about a year of incidents, small next to the PC's disk
const MAX_FILES = 1000;
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_AGE_DAYS = 365;
// a copy far larger than that comes from a damaged readings file (the same lines many times). Its lines are left out,
// so one copy cannot push all the others out of the folder
const MAX_RECORD_BYTES = 256 * 1024;
const EVICTED_FILE = 'evicted.json';
const EVICTED_MAX = 1000;
// a full list is about 150 KB. A file far larger than that is not this list and is not read
const EVICTED_MAX_BYTES = 1024 * 1024;
// a readings file that is there but cannot be read may be readable later (another program holds it), so a copy stays
// partial this long past the time it would be closed and every sweep tries the read again. Then it is closed and
// keeps saying that the readings could not be read. One day is long enough for a held file to be let go, and it
// ends while the readings files are still kept, so the copy is closed before "not read" could turn into "not there"
const UNREADABLE_WAIT_MS = 24 * 60 * 60 * 1000;
// how a server's readings were when a copy was made: lines were read, the read worked and found none, or a file
// was there and could not be read
const READING_STATES = ['read', 'none', 'unreadable'];
// each copy made reads up to two day files of each server, so a restart with many missed episodes is spread over sweeps
const MAX_READS = 40;
const TEMP_OLD_MS = 10 * 60 * 1000;
const LIST_MAX = 500; // the most incidents the store lists at once (aiops/incidents.js)
// listSaved() reads this many copies at most, so no caller can make it read the whole folder
const LIST_SAVED_MAX = 50;
const LIST_SAVED_DEFAULT = 20;
const TEXT_MAX = 120; // the longest text listSaved() passes on from a copy
const RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES'];
// only names made of the two numbers are copies: a temp file or evicted.json can never be read as one
const FILE_NAME = /^([1-9]\d{0,14})-(\d{13})\.json$/;
const SERVERS = readingFiles.SERVERS;
const LIMITS = { maxFiles: MAX_FILES, maxBytes: MAX_BYTES, maxAgeDays: MAX_AGE_DAYS, maxRecordBytes: MAX_RECORD_BYTES, evictedMax: EVICTED_MAX, maxReads: MAX_READS };

// finals: the episodes known to have a final copy, so a sweep does not read their files again. settled: incident id ->
// { mark, times }, the row as it was when every episode of it was done and in how many sweeps, so an unchanged closed
// incident costs no database read. running: the number of the sweep that holds the slot, 0 when none does. slot: the
// last number given out, never set back. work: the sweep that was started last, for the tests. clock: { wall, steady }
// when the last sweep started, to see a change of the PC's clock between two sweeps
const state = {
    timer: null, first: null, running: 0, slot: 0, work: null, finals: new Set(), settled: new Map(), told: new Set(), lastError: null, lastSweep: null,
    tempSeq: 0, clock: null
};

// thrown inside a sweep that was given up: it stops there, so an answer that comes late changes nothing
const GIVEN_UP = new Error('this sweep was given up');
// slot: the number of the sweep that asks, or undefined for a call from outside a sweep
function own(slot) {
    if (slot !== undefined && state.running !== slot) throw GIVEN_UP;
}

const iso = (ms) => new Date(ms).toISOString();
const whole = (value) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null);
// an incident id as the store gives it: a whole number, or the same written in digits. Anything else is no id
const idOf = (value) => (typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : whole(value));
const subjectOf = (incident) => (incident.subject === null || incident.subject === undefined ? null : String(incident.subject));
// readings that could not be read count as no lines: they never replace saved lines, and saved "no lines" never hide them
const countOf = (lines) => (Array.isArray(lines) ? lines.length : 0);
// the time of the newest line, or null when there is none
const lastAtOf = (lines) => {
    const last = (Array.isArray(lines) ? lines : []).reduce((most, line) => Math.max(most, Date.parse(line && line.at) || -Infinity), -Infinity);
    return Number.isFinite(last) ? iso(last) : null;
};
const keyOf = (id, startMs) => `${id}-${startMs}`;

// the path of a file of this folder, or null when the name would lead out of the folder
function pathIn(dir, name) {
    const file = path.resolve(dir, name);
    return path.dirname(file) === path.resolve(dir) ? file : null;
}

// The file of one episode, or null. The name is made from two whole numbers only, never from text, so no id or time
// can reach a file outside the folder.
function fileOf(dir, id, startMs) {
    if (whole(id) === null || whole(startMs) === null) return null;
    const name = `${id}-${startMs}.json`;
    return FILE_NAME.test(name) ? pathIn(dir, name) : null;
}

// each kind of failure is said once (LOG_LEVEL=debug shows it), so a full disk does not fill the terminal every sweep
function quiet(kind, err, slot) {
    own(slot);
    state.lastError = `${kind}: ${err && err.message ? err.message : err}`;
    if (state.told.has(kind)) return;
    state.told.add(kind);
    console.debug(`[incident evidence] ${state.lastError}. The next sweep tries again.`);
}

// Written to a temp file in the same folder and renamed over the real one, so a reader finds the old copy or the new
// one and never half of one. Windows refuses the rename while another program holds the file: tried a few times, then
// the temp file is removed, the old copy stays as it was and the caller tries again on a later sweep.
async function writeAtomic(file, text, slot) {
    own(slot);
    state.tempSeq += 1;
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${state.tempSeq}.tmp`);
    try {
        const handle = await fs.promises.open(temp, 'w');
        try {
            await handle.writeFile(text);
            await handle.sync();
        } finally {
            await handle.close();
        }
        for (let attempt = 0; ; attempt += 1) {
            // the temp file of a sweep that was given up is removed below and never takes the place of the copy
            own(slot);
            try {
                await fs.promises.rename(temp, file);
                return;
            } catch (err) {
                if (attempt >= 4 || !RETRY_CODES.includes(err.code)) throw err;
                await new Promise((resolve) => setTimeout(resolve, 40));
            }
        }
    } catch (err) {
        await fs.promises.unlink(temp).catch(() => {});
        throw err;
    }
}

// the verdicts a cause can have (serverDiagnosis.js verdictOf)
const VERDICTS = ['seen', 'not seen', 'not seen in the readings kept', 'not known'];
const textsOk = (list) => Array.isArray(list) && list.every((t) => typeof t === 'string');
const timeOk = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
// every item of a cause is checked, so a page that draws a copy never meets one it cannot draw
const causeOk = (c) => !!c && typeof c === 'object' && typeof c.key === 'string' && typeof c.title === 'string' && VERDICTS.includes(c.verdict)
    && textsOk(c.for) && textsOk(c.against) && textsOk(c.unknown);
// one server's lines: null when they could not be read, else lines with a time, the only ones readWindow gives
const linesOk = (lines) => lines === null || (Array.isArray(lines) && lines.every((l) => !!l && typeof l === 'object' && Number.isFinite(Date.parse(l.at))));

// a whole copy of this format whose own id and start are the ones in its file name, with every item of every list of
// the type the diagnosis makes
function valid(record, id, startMs) {
    const d = record && record.diagnosis;
    return !!record && typeof record === 'object' && record.format === FORMAT && record.incidentId === id
        && Date.parse(record.episodeStart) === startMs && (record.state === 'partial' || record.state === 'final')
        && Number.isFinite(Date.parse(record.capturedAt)) && (record.state !== 'final' || Number.isFinite(Date.parse(record.finalisedAt)))
        && typeof record.rulesVersion === 'number' && typeof record.readingsAvailable === 'boolean'
        && !!record.readingsState && SERVERS.every((server) => READING_STATES.includes(record.readingsState[server]))
        && !!record.readingsEnd && SERVERS.every((server) => record.readingsEnd[server] === null
            || (typeof record.readingsEnd[server] === 'string' && Number.isFinite(Date.parse(record.readingsEnd[server]))))
        && !!d && d.used === true && Array.isArray(d.causes) && Date.parse(d.started) === startMs
        && typeof d.group === 'string' && typeof d.reopened === 'boolean' && typeof d.complete === 'boolean' && timeOk(d.from) && timeOk(d.to)
        && !!d.readings && SERVERS.every((server) => Number.isFinite(d.readings[server])) && textsOk(d.unknown) && d.causes.every(causeOk)
        // the lines are left out only of a copy that was too large with them
        && (record.linesLeftOut === true ? record.readings === null
            : !!record.readings && typeof record.readings === 'object' && SERVERS.every((server) => linesOk(record.readings[server])));
}

// The text of one file of this folder: { text }, { missing: true } when there is no file, { large: true } when it
// holds more than cap bytes, or { err }. The size is asked first and through the same handle the text is read with,
// so nothing of a file over the cap is ever read into memory, whatever its name is.
async function readCapped(file, cap) {
    let handle;
    try {
        handle = await fs.promises.open(file, 'r');
    } catch (err) {
        return err.code === 'ENOENT' ? { missing: true } : { err };
    }
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) return { err: new Error('not a file') };
        if (stat.size > cap) return { large: true };
        const buffer = Buffer.alloc(stat.size);
        let got = 0;
        while (got < stat.size) {
            const { bytesRead } = await handle.read(buffer, got, stat.size - got, got);
            if (!bytesRead) break;
            got += bytesRead;
        }
        return { text: buffer.toString('utf8', 0, got) };
    } catch (err) {
        return { err };
    } finally {
        await handle.close().catch(() => {});
    }
}

// One saved copy: { record }, { missing: true } when there is no file, or { unreadable: true } for anything else (it
// cannot be opened, it is larger than a copy can be, it is not JSON, another format, or not the copy its name says).
// A copy that cannot be read is never taken as "nothing was seen", and never written over.
async function readRecord(dir, id, startMs) {
    const file = fileOf(dir, id, startMs);
    if (!file) return { unreadable: true };
    const got = await readCapped(file, MAX_RECORD_BYTES);
    if (got.missing) return { missing: true };
    if (got.text === undefined) return { unreadable: true };
    let record;
    try { record = JSON.parse(got.text); } catch { return { unreadable: true }; }
    return valid(record, id, startMs) ? { record } : { unreadable: true };
}

// The copy belongs to this incident row. A database that was set up again gives the same ids to other incidents, and
// their copies must not show under this one.
function sameIncident(record, incident) {
    return record.detector === String(incident.detector) && record.subject === subjectOf(incident)
        && Date.parse(record.openedAt) === timeOf(incident.opened_at);
}

// why: 'limit' and 'age' are copies removed to stay within the limits, 'size' is a file that was too large to be a copy.
// openedAt: when the incident of the removed copy first opened, null when that is not known (a file too large or
// damaged to be read), so a note is never shown under another incident that got the same id
const entryOk = (e) => !!e && whole(e.incidentId) !== null && Number.isFinite(Date.parse(e.episodeStart))
    && Number.isFinite(Date.parse(e.at)) && (e.why === 'limit' || e.why === 'age' || e.why === 'size')
    && (e.openedAt === undefined || e.openedAt === null || (typeof e.openedAt === 'string' && Number.isFinite(Date.parse(e.openedAt))));

// The list of removed copies: { entries, complete }, or { err } when the file is there but cannot be opened right now.
// complete is false when entries fell off the full list or the list was damaged (or far too large to be this list),
// so a copy that is not on it may still have been removed.
async function evictedOf(dir) {
    const got = await readCapped(path.join(dir, EVICTED_FILE), EVICTED_MAX_BYTES);
    if (got.missing) return { entries: [], complete: true };
    if (got.err) return { err: got.err };
    try {
        const data = got.large ? null : JSON.parse(got.text);
        if (data && data.format === FORMAT && Array.isArray(data.entries)) {
            const entries = data.entries.filter(entryOk);
            return { entries, complete: data.complete === true && entries.length === data.entries.length };
        }
    } catch { /* a damaged list: read as not complete below */ }
    return { entries: [], complete: false };
}

// The same for a caller outside the sweep: null when the list cannot be opened right now.
async function readEvicted(dir) {
    const got = await evictedOf(dir);
    return got.err ? null : got;
}

// Adds the files about to be removed to the list. False when the list could not be read or written: a new list is
// never written over one that could not be read.
async function noteEvicted(dir, files, now, limits, slot) {
    const old = await evictedOf(dir);
    if (old.err) {
        quiet('the list of removed copies could not be read', old.err, slot);
        return false;
    }
    const going = new Set(files.map((f) => keyOf(f.id, f.start)));
    let entries = old.entries.filter((e) => !going.has(keyOf(e.incidentId, Date.parse(e.episodeStart))))
        .concat(files.map((f) => ({ incidentId: f.id, episodeStart: iso(f.start), openedAt: f.openedAt || null, at: iso(now), why: f.why })));
    let complete = old.complete;
    if (entries.length > limits.evictedMax) {
        entries = entries.slice(entries.length - limits.evictedMax);
        complete = false;
    }
    try {
        await writeAtomic(path.join(dir, EVICTED_FILE), JSON.stringify({ format: FORMAT, complete, entries }), slot);
        return true;
    } catch (err) {
        quiet('the list of removed copies could not be saved', err, slot);
        return false;
    }
}

// Every sweep ends with prune(), so a folder that is over its limits when a sweep starts is one the last sweep could not
// bring back within them: the list of removed copies could not be read or written, or a copy could not be deleted. No
// new copy is saved then, so the folder cannot keep growing while nothing can be removed. A folder that cannot be listed
// counts as over, because prune() cannot work on it either.
async function overLimits(dir, limits) {
    let names;
    try { names = await fs.promises.readdir(dir); } catch (err) { return err.code !== 'ENOENT'; }
    let count = 0;
    let bytes = 0;
    for (const name of names) {
        if (!FILE_NAME.test(name)) continue;
        let stat;
        try { stat = await fs.promises.stat(path.join(dir, name)); } catch { continue; }
        // a file too large to be a copy is removed by prune() without a note, so it does not count here either
        if (stat.size > MAX_RECORD_BYTES) continue;
        count += 1;
        bytes += stat.size;
    }
    return count > limits.maxFiles || bytes > limits.maxBytes;
}

// Keeps the folder within the limits: copies older than the oldest age go first, then the oldest ones while there are
// too many files or bytes. The age of a copy is the episode start in its name, because a file's own date changes when
// it is copied or restored. Each removal is noted before the file is deleted, so a copy never goes missing without a note.
async function prune(dir, now, limits = LIMITS, slot, clockSure = !clockCheck.waitMs()) {
    let names;
    try { names = await fs.promises.readdir(dir); } catch { return 0; }
    const files = [];
    const large = [];
    for (const name of names) {
        const m = FILE_NAME.exec(name);
        let stat;
        // gone or held by another program: looked at again on the next sweep
        try { stat = await fs.promises.stat(path.join(dir, name)); } catch { continue; }
        if (m) (stat.size > MAX_RECORD_BYTES ? large : files).push({ name, id: Number(m[1]), start: Number(m[2]), size: stat.size });
        // a temp file left when the server stopped in the middle of a write: not a copy, and it must not pile up
        else if (name.endsWith('.tmp') && now - stat.mtimeMs > TEMP_OLD_MS) {
            own(slot);
            await fs.promises.unlink(path.join(dir, name)).catch(() => {});
        }
    }
    // A file with a copy's name that is larger than any copy this module writes is not one of its copies. It goes
    // first and is never counted, so it cannot push the real copies out. Its note is tried, but the removal does not
    // wait for the note: the file must go also while the list cannot be written.
    if (large.length) {
        quiet('a file with the name of a saved copy is too large to be one and is removed', new Error(large[0].name), slot);
        await noteEvicted(dir, large.map((f) => ({ ...f, why: 'size' })), now, limits, slot);
        for (const f of large) {
            own(slot);
            await fs.promises.unlink(path.join(dir, f.name)).catch(() => {});
        }
    }
    files.sort((a, b) => a.start - b.start || a.id - b.id);
    let count = files.length;
    let bytes = files.reduce((sum, f) => sum + f.size, 0);
    const going = [];
    for (const f of files) {
        const why = clockSure && f.start < now - limits.maxAgeDays * DAY_MS ? 'age' : count > limits.maxFiles || bytes > limits.maxBytes ? 'limit' : null;
        if (!why) break;
        going.push({ ...f, why });
        count -= 1;
        bytes -= f.size;
    }
    if (!going.length) return 0;
    // the note keeps whose copy it was; a copy that cannot be read is noted with that not known
    for (const f of going) {
        const got = await readRecord(dir, f.id, f.start);
        f.openedAt = got.record ? iso(Date.parse(got.record.openedAt)) : null;
    }
    own(slot);
    if (!(await noteEvicted(dir, going, now, limits, slot))) return 0;
    let removed = 0;
    for (const f of going) {
        own(slot);
        try {
            await fs.promises.unlink(path.join(dir, f.name));
            removed += 1;
        } catch (err) {
            if (err.code === 'ENOENT') removed += 1;
            else quiet('a saved copy could not be removed', err, slot);
        }
    }
    if (removed) console.log(`[incident evidence] removed ${removed} saved ${removed === 1 ? 'copy' : 'copies'} to stay within the storage limits`);
    return removed;
}

// Saves or updates the copy of one episode. episode: { at: the start as its event gave it, ms, first }.
// Returns 'final' or 'partial' (written), 'kept' (nothing to do, now or ever), 'later' (look again on the next sweep).
async function capture(ctx, incident, id, episode) {
    const { dir, readingsDir, now, limits, gone } = ctx;
    const span = diagnosis.windowOf(incident, now, episode.at);
    if (!span) return 'kept';
    // the start the diagnosis really uses. It falls back to the incident's first start when it does not accept the
    // episode's own time, and a copy saved then would show one episode's readings under another episode's name.
    const startMs = span[0] + diagnosis.BEFORE_MS;
    if (startMs !== episode.ms && !(episode.first && startMs === timeOf(incident.opened_at))) return 'kept';
    const file = fileOf(dir, id, startMs);
    if (!file) return 'kept';
    const key = keyOf(id, startMs);
    // a removed copy is not made again: it would only be removed again, and its note would no longer be true
    if (state.finals.has(key) || gone.has(key)) return 'kept';
    const old = await readRecord(dir, id, startMs);
    own(ctx.slot);
    if (old.unreadable || (old.record && !sameIncident(old.record, incident))) {
        quiet('a saved copy could not be read', new Error(path.basename(file)), ctx.slot);
        return 'later';
    }
    if (old.record && old.record.state === 'final') {
        state.finals.add(key);
        return 'kept';
    }
    // the PC clock was set back since the partial copy was made: a copy made now would say less than the saved one
    if (old.record && now < Date.parse(old.record.capturedAt)) return 'later';
    // the folder is over its limits and nothing could be removed: a partial copy may still be closed, but no file is added
    if (ctx.hold && !old.record) return 'later';
    if (ctx.reads >= limits.maxReads) return 'later';
    ctx.reads += 1;
    // the same range serverDiagnosis.forIncident() reads: the minutes judged and a little more on both sides
    const read = diagnosis.readRangeOf(span);
    const range = { from: iso(read[0]), to: iso(read[1]) };
    let lines;
    try {
        lines = await readingFiles.readWindow(read[0], read[1], readingsDir);
    } catch (err) {
        quiet('the readings could not be read', err, ctx.slot);
        return 'later';
    }
    own(ctx.slot);
    // what this read could not get. Lines put back from the saved copy below do not change that: the file may be
    // readable later, and a copy closed now would keep fewer lines for good
    const failed = SERVERS.filter((server) => !Array.isArray(lines[server]));
    // a later read never takes lines away from a copy: a readings file can be deleted or damaged between two sweeps.
    // Only lines read over this same range are put back, because the diagnosis is told that the lines reach that far
    const before = old.record && old.record.window;
    const same = Boolean(before) && before.from === range.from && before.to === range.to;
    const saved = same ? old.record.readings : null;
    if (saved) for (const server of SERVERS) if (countOf(lines[server]) < countOf(saved[server])) lines[server] = saved[server];
    const readingsState = {};
    for (const server of SERVERS) {
        if (failed.includes(server)) readingsState[server] = 'unreadable';
        else if (countOf(lines[server]) > 0) readingsState[server] = 'read';
        // a file that could not be read and is gone now did hold something: "none" would say more than is known
        else readingsState[server] = same && old.record.readingsState[server] === 'unreadable' ? 'unreadable' : 'none';
    }
    const unreadable = SERVERS.some((server) => readingsState[server] === 'unreadable');
    // when a server's lines end before the minutes judged end, the page says that the copy does not cover that end: a
    // hole there may come from a PC clock that was wrong when the copy was made. Kept apart from the lines, which a
    // copy that is too large leaves out
    const readingsEnd = Object.fromEntries(SERVERS.map((server) => [server, lastAtOf(lines[server])]));
    // the range goes along: when the PC's clock moved further than the files were read, the diagnosis says so and
    // takes nothing as complete
    const result = diagnosis.diagnose(incident, lines, now, episode.at, read, episode.events);
    if (!result || result.used !== true || Date.parse(result.started) !== startMs) return 'kept';
    // every line of the range is on disk by its end. One reading step and the slack later the diagnosis no longer says
    // of a last reading that it "had not come yet", so a copy closed from then on never holds that line
    const overAt = read[1] + diagnosis.EVERY_MS + diagnosis.SLACK_MS;
    const final = now >= overAt && (!unreadable || now >= overAt + UNREADABLE_WAIT_MS);
    const record = {
        format: FORMAT, rulesVersion: diagnosis.RULES_VERSION, incidentId: id, detector: String(incident.detector),
        kind: incident.kind === null || incident.kind === undefined ? null : String(incident.kind), subject: subjectOf(incident),
        // window: the range the lines were read over. The minutes judged are diagnosis.from and diagnosis.to
        openedAt: iso(timeOf(incident.opened_at)), episodeStart: result.started, window: range,
        state: final ? 'final' : 'partial', capturedAt: iso(now), finalisedAt: final ? iso(now) : null,
        // false: the copy holds no line from either server. readingsState says for each server why
        readingsAvailable: SERVERS.some((server) => countOf(lines[server]) > 0), readingsState, readingsEnd,
        readings: lines, diagnosis: result
    };
    let written = record;
    let text = JSON.stringify(written);
    if (Buffer.byteLength(text) > limits.maxRecordBytes) {
        written = { ...record, readings: null, linesLeftOut: true };
        text = JSON.stringify(written);
    }
    // a copy that waits for readings that cannot be read is looked at on every sweep, but it is only written again
    // when something in it changed. So capturedAt is the time its content last changed
    if (!final && now >= overAt && old.record && JSON.stringify({ ...written, capturedAt: old.record.capturedAt }) === JSON.stringify(old.record)) return 'later';
    try {
        if (Buffer.byteLength(text) > limits.maxRecordBytes) throw new Error(`${path.basename(file)} is too large to keep`);
        await fs.promises.mkdir(dir, { recursive: true });
        await writeAtomic(file, text, ctx.slot);
    } catch (err) {
        quiet('a copy could not be saved', err, ctx.slot);
        return 'later';
    }
    own(ctx.slot);
    if (final) state.finals.add(key);
    return record.state;
}

// the reading states of a copy for a caller: the known servers only, each one of READING_STATES (valid() checked that)
const statesOf = (record) => Object.fromEntries(SERVERS.map((server) => [server, record.readingsState[server]]));

// the parts of an incident row that change when it opens again or closes
const markOf = (incident) => [timeOf(incident.opened_at), timeOf(incident.resolved_at), incident.status, incident.occurrences, timeOf(incident.last_seen_at)].join('|');

async function sweepOnce({ store, dir, readingsDir, now, limits, slot }) {
    const clockSure = !clockCheck.waitMs(); // asked with now: the clock can be put right while the sweep waits for the database
    const out = { ok: true, finals: 0, partials: 0, later: 0, removed: 0 };
    const keepFrom = now - readingFiles.KEEP_DAYS * DAY_MS;
    let incidents;
    try {
        incidents = await store.list({ status: 'all', limit: LIST_MAX, since: keepFrom });
    } catch (err) {
        // the database is down, so which incidents there are is not known: nothing on disk is touched
        quiet('the incidents could not be listed', err, slot);
        return { ...out, ok: false };
    }
    const evicted = await evictedOf(dir);
    own(slot);
    if (evicted.err) quiet('the list of removed copies could not be read', evicted.err, slot);
    const hold = await overLimits(dir, limits);
    own(slot);
    if (hold) quiet('the saved copies are over their storage limits and none could be removed', new Error('no new copy is saved until old ones can be removed'), slot);
    // a file removed for its size was never a copy, so the copy of that time may still be made
    const gone = (evicted.entries || []).filter((e) => e.why !== 'size').map((e) => keyOf(e.incidentId, Date.parse(e.episodeStart)));
    const ctx = { dir, readingsDir, now, limits, slot, reads: 0, gone: new Set(gone), hold };
    const listed = new Set();
    for (const incident of Array.isArray(incidents) ? incidents : []) {
        const id = idOf(incident && incident.id);
        // a row listed twice is one incident
        if (id === null || listed.has(id)) continue;
        listed.add(id);
        // a test incident is made up, and the other kinds are not explained by a server's own state: no copy for either
        if (isTest(incident) || !diagnosis.groupOf(incident)) continue;
        const mark = markOf(incident);
        const before = state.settled.get(id);
        // done in two sweeps with the same row. One is not enough: the engine changes the row a moment before it writes the
        // event of a new episode, and a sweep that lands in between sees the new row with the old events
        if (before && before.mark === mark && before.times >= 2) continue;
        let episodes;
        try {
            const events = await store.events(id);
            own(slot);
            // inside the try: an answer that is no list of events must not stop the copies of the other incidents
            episodes = actualEpisodes(events, incident.resolved_at).map((e, i) => ({ at: e.startEvent.at !== undefined ? e.startEvent.at : e.startEvent.t, ms: e.start, first: i === 0, events }));
        } catch (err) {
            quiet('the events of an incident could not be read', err, slot);
            out.later += 1;
            continue;
        }
        // an incident with no opening event still opened once, at the time on its row
        if (!episodes.length) episodes.push({ at: null, ms: timeOf(incident.opened_at), first: true });
        let done = true;
        for (const episode of episodes.reverse()) {
            // older than the readings are kept: there is nothing left to copy. Later than now (the clock was set back): not yet
            if (!(episode.ms >= keepFrom)) continue;
            const result = episode.ms > now ? 'later' : await capture(ctx, incident, id, episode);
            if (result === 'final') out.finals += 1;
            else if (result === 'partial') out.partials += 1;
            else if (result === 'later') out.later += 1;
            if (result === 'partial' || result === 'later') done = false;
        }
        if (done) state.settled.set(id, { mark, times: before && before.mark === mark ? before.times + 1 : 1 });
        else state.settled.delete(id);
    }
    for (const id of state.settled.keys()) if (!listed.has(id)) state.settled.delete(id);
    if (state.finals.size > 20000) state.finals.clear();
    out.removed = await prune(dir, now, limits, slot, clockSure);
    return out;
}

// One sweep: saves a copy for every episode of the last KEEP_DAYS that has no final copy yet, then keeps the folder
// within its limits. Never throws. Returns null when a sweep is already running, else what it did.
// A sweep that is not done after limitMs is given up ({ ok: false, givenUp: true }) and the next one may run. What the
// old sweep still gets back after that changes nothing: it checks own() before each thing it would write, close,
// remove, remember or say. Only a file call that was already handed to the disk still finishes.
// now and steady are read here when the caller gives no now. steady is a clock that a change of the PC's clock does
// not move (performance.now()). A caller that gives now without steady skips the clock check.
async function sweep({ store, dir = DIR, readingsDir, now, steady, limits, limitMs = SWEEP_LIMIT_MS } = {}) {
    if (state.running) return null;
    const fromClock = now === undefined;
    const wall = fromClock ? Date.now() : now;
    const mono = fromClock ? performance.now() : steady;
    const last = state.clock;
    state.clock = Number.isFinite(mono) ? { wall, steady: mono } : null;
    // The PC's clock was changed since the last sweep, so the time this sweep would work with may be far from the time
    // of the copies: it could remove copies by age, close a copy too early or save a hole in the readings that is not
    // there. It changes nothing, and the next sweep works from the new time. A clock that stays wrong is taken as the
    // time from then on, and a change while the admin server was off cannot be seen this way.
    const moved = last && state.clock ? (wall - last.wall) - (mono - last.steady) : 0;
    if (Math.abs(moved) > CLOCK_JUMP_MS) {
        quiet('the PC clock was changed since the last sweep', new Error(`by ${Math.round(moved / 1000)} s, so this sweep changed nothing`));
        return { ok: false, clockJumped: true };
    }
    state.slot += 1;
    const slot = state.slot;
    state.running = slot;
    let timer;
    const late = new Promise((resolve) => {
        timer = setTimeout(resolve, limitMs, GIVEN_UP);
        timer.unref();
    });
    // a failure is kept as a value, so a sweep that fails after it was given up leaves no error nobody handles
    state.work = sweepOnce({ store, dir, readingsDir, now: wall, limits: { ...LIMITS, ...limits }, slot }).then((out) => ({ out }), (err) => ({ err }));
    const first = await Promise.race([state.work, late]);
    clearTimeout(timer);
    // the slot is only freed by the sweep that still holds it (reset() may have freed it already)
    const mine = state.running === slot;
    if (mine) state.running = 0;
    if (first === GIVEN_UP) {
        if (mine) quiet('a sweep did not finish in time', new Error(`given up after ${Math.round(limitMs / 1000)} s`));
        return { ok: false, givenUp: true };
    }
    if (first.err) {
        if (mine) quiet('the sweep stopped', first.err);
        return { ok: false };
    }
    if (mine) state.lastSweep = first.out;
    return first.out;
}

// Everything saved for one incident, for the incident file. Reads this folder only, never the database.
// incident: the row; its id, detector, subject and opened_at decide which copies are its own.
// Returns null when the folder cannot be read, else { episodes, removed, removedListComplete, maxAgeDays, readingsKeptDays,
// rulesNow }: episodes oldest first, each { episodeStart, state, capturedAt, finalisedAt, rulesVersion, readingsAvailable, readingsState,
// linesLeftOut, diagnosis } or { episodeStart, unreadable: true }; removed: the copies taken out to stay within the limits
// and the files too large to be a copy, each { episodeStart, at, why, matched };
// rulesNow: the rules version of today, so the page can say when a copy was judged by other rules.
async function forIncident(incident, dir = DIR) {
    try {
        const id = idOf(incident && incident.id);
        const opened = timeOf(incident && incident.opened_at);
        if (id === null || opened === null) return null;
        let names = [];
        try {
            names = await fs.promises.readdir(dir);
        } catch (err) {
            if (err.code !== 'ENOENT') return null;
        }
        const episodes = [];
        for (const name of names) {
            const m = FILE_NAME.exec(name);
            // a copy from before this incident opened belongs to another incident that had this id
            if (!m || Number(m[1]) !== id || Number(m[2]) < opened) continue;
            const startMs = Number(m[2]);
            const got = await readRecord(dir, id, startMs);
            if (got.unreadable) episodes.push({ episodeStart: iso(startMs), unreadable: true });
            if (!got.record || !sameIncident(got.record, incident)) continue;
            const r = got.record;
            episodes.push({
                episodeStart: iso(startMs), state: r.state, capturedAt: r.capturedAt, finalisedAt: r.finalisedAt, rulesVersion: r.rulesVersion,
                readingsAvailable: r.readingsAvailable, readingsState: statesOf(r), readingsEnd: Object.fromEntries(SERVERS.map((server) => [server, r.readingsEnd[server]])),
                linesLeftOut: r.linesLeftOut === true, diagnosis: r.diagnosis
            });
        }
        episodes.sort((a, b) => Date.parse(a.episodeStart) - Date.parse(b.episodeStart));
        const have = new Set(episodes.map((e) => Date.parse(e.episodeStart)));
        const evicted = await readEvicted(dir);
        // a note that names another first opening is of another incident that had this id. matched is false when the
        // note cannot say whose copy it was
        const removed = (evicted ? evicted.entries : [])
            .filter((e) => e.incidentId === id && Date.parse(e.episodeStart) >= opened && !have.has(Date.parse(e.episodeStart)))
            .filter((e) => typeof e.openedAt !== 'string' || Date.parse(e.openedAt) === opened)
            .map((e) => ({ episodeStart: iso(Date.parse(e.episodeStart)), at: e.at, why: e.why, matched: typeof e.openedAt === 'string' }))
            .sort((a, b) => Date.parse(a.episodeStart) - Date.parse(b.episodeStart));
        return {
            episodes, removed, removedListComplete: !!evicted && evicted.complete, maxAgeDays: MAX_AGE_DAYS, readingsKeptDays: readingFiles.KEEP_DAYS,
            rulesNow: diagnosis.RULES_VERSION
        };
    } catch {
        return null;
    }
}

// The result the incident file shows under "Inside the admin and kiosk servers": the copy saved for the latest start
// when it holds more readings than are still kept, else the one from the readings still kept (servers). It is the same
// rule as miFileServers() in frontend/admin/js/maintenanceIncidents.js, so the advice under it follows what the page shows.
function shownFor(servers, evidence) {
    if (!servers || servers.test || !servers.used || !evidence || !Array.isArray(evidence.episodes)) return servers;
    // the page's count: a number of readings that is not a number is 0
    const count = (d) => SERVERS.reduce((sum, server) => sum + (d.readings && Number.isFinite(Number(d.readings[server])) ? Number(d.readings[server]) : 0), 0);
    // a start that is not a time matches no copy, as on the page
    const startMs = Date.parse(servers.started);
    // a copy the page cannot draw is said there as one that could not be read (miSrvWhole), so it is never used here either
    const drawable = (d) => !!d && textsOk(d.unknown) && Array.isArray(d.causes) && d.causes.every((c) => !!c
        && typeof c.title === 'string' && VERDICTS.includes(c.verdict) && textsOk(c.for) && textsOk(c.against) && textsOk(c.unknown));
    const saved = evidence.episodes.find((e) => !!e && !e.unreadable && drawable(e.diagnosis) && Date.parse(e.episodeStart) === startMs);
    return saved && count(saved.diagnosis) > count(servers) ? saved.diagnosis : servers;
}

const textOf = (value) => (typeof value === 'string' ? value.slice(0, TEXT_MAX) : null);
const timeTextOf = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? iso(Date.parse(value)) : null);

// one saved copy in short: what it is about and what it concluded, without the reading lines or any sentence
function itemOf(r, startMs) {
    return {
        incidentId: r.incidentId, detector: textOf(r.detector), kind: textOf(r.kind), subject: textOf(r.subject), openedAt: timeTextOf(r.openedAt),
        episodeStart: iso(startMs), state: r.state, capturedAt: timeTextOf(r.capturedAt), finalisedAt: r.state === 'final' ? timeTextOf(r.finalisedAt) : null,
        rulesVersion: r.rulesVersion, readingsAvailable: r.readingsAvailable, readingsState: statesOf(r), linesLeftOut: r.linesLeftOut === true,
        complete: r.diagnosis.complete === true, causes: r.diagnosis.causes.map((c) => ({ key: textOf(c && c.key), verdict: textOf(c && c.verdict) }))
    };
}

// The newest saved copies, for a page that has to work while the database does not answer (the database panel of the Maintenance page, through localView.js). Reads this folder only: it
// never asks the incident store, writes nothing, changes nothing this module remembers, and never throws.
// limit: how many copies to read, a whole number from 1 (anything else means LIST_SAVED_DEFAULT), at most LIST_SAVED_MAX.
// Returns { readable, total, shown, more, unreadable, evicted, rulesNow }. readable is false when the folder could not
// be listed, and everything but rulesNow is then null: that is not the same as a folder with no copies. Else total = the
// copies in the folder; shown = the newest of them by the start in the file name, each { incidentId, detector, kind,
// subject, openedAt, episodeStart, state, capturedAt, finalisedAt, rulesVersion, readingsAvailable, readingsState, linesLeftOut, complete,
// causes: [{ key, verdict }] }; unreadable = how many of the newest could not be read or are not whole copies; more =
// the older copies that were not read; evicted = { removed, complete } from the list of removed copies, or null when
// that list could not be read. There is no incident row to compare a copy with here, so every whole copy is listed.
async function listSaved(options) {
    const none = { readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: diagnosis.RULES_VERSION };
    try {
        const { dir = DIR, limit = LIST_SAVED_DEFAULT } = options || {};
        let names = [];
        try {
            names = await fs.promises.readdir(dir);
        } catch (err) {
            if (err.code !== 'ENOENT') return none;
        }
        const files = [];
        for (const name of names) {
            const m = FILE_NAME.exec(name);
            if (m) files.push({ id: Number(m[1]), start: Number(m[2]) });
        }
        files.sort((a, b) => b.start - a.start || b.id - a.id);
        const most = Math.min(whole(limit) || LIST_SAVED_DEFAULT, LIST_SAVED_MAX);
        let total = files.length;
        let unreadable = 0;
        const shown = [];
        for (const f of files.slice(0, most)) {
            const got = await readRecord(dir, f.id, f.start);
            // removed between the listing and this read: it is no longer one of the copies
            if (got.missing) total -= 1;
            else if (!got.record) unreadable += 1;
            else shown.push(itemOf(got.record, f.start));
        }
        const evicted = await readEvicted(dir);
        return {
            readable: true, total, shown, more: total - shown.length - unreadable, unreadable,
            // a file removed for its size was never read as a copy, so it is not counted as a removed copy
            evicted: evicted ? { removed: evicted.entries.filter((e) => e.why !== 'size').length, complete: evicted.complete } : null, rulesNow: diagnosis.RULES_VERSION
        };
    } catch {
        return none;
    }
}

// called once by the admin server (backend/server.js). The timers never keep the process alive.
function start({ store, dir = DIR, everyMs = SWEEP_EVERY_MS, firstMs = FIRST_SWEEP_MS } = {}) {
    if (state.timer) return false;
    const run = () => {
        try {
            sweep({ store: store || require('../aiops/engine').store, dir });
        } catch (err) {
            quiet('the sweep could not start', err);
        }
    };
    state.first = setTimeout(run, firstMs);
    state.first.unref();
    state.timer = setInterval(run, everyMs);
    state.timer.unref();
    return true;
}

function stop() {
    clearTimeout(state.first);
    clearInterval(state.timer);
    state.first = null;
    state.timer = null;
}

// for the tests: what the module remembers between sweeps
function reset() {
    // frees the slot without setting the counter back, so a sweep still on its way from before can never own it again
    state.running = 0;
    state.work = null;
    state.finals.clear();
    state.settled.clear();
    state.told.clear();
    state.lastError = null;
    state.lastSweep = null;
    state.clock = null;
}

module.exports = {
    sweep, forIncident, shownFor, listSaved, start, stop, fileOf, pathIn, readRecord, readEvicted, prune, writeAtomic, reset,
    DIR, FORMAT, MAX_FILES, MAX_BYTES, MAX_AGE_DAYS, MAX_RECORD_BYTES, EVICTED_MAX, UNREADABLE_WAIT_MS, SWEEP_EVERY_MS, LIST_SAVED_MAX,
    LIST_SAVED_DEFAULT, CLOCK_JUMP_MS, _state: state
};
// <Jun Kai end>
