// Owner: Role 3, Jun Kai.
// The tries of visitors that wait for the database, in a small file. While the database is away the row of a sign off waits in the
// memory of the server (traceStore.js), and a server that was started again had forgotten it: the pages then only said that the number
// could not be read. Each server has a file of its own, backend/data/waiting-sign-offs-main.json and waiting-sign-offs-kiosk.json.
// It holds what the table submission_traces holds and nothing else: times, how each try ended, and numbers. No name, no address and no
// answer: only the fields below are written, and each one only when it has the kind of value that belongs there.
// At most 500 rows, less than 200 KB. A row leaves the file when it is in the table. The clock of a PC can be wrong at a start, so a row that
// looks older than the table keeps its rows, or more than a day ahead, stays in the file for a later start. After a year it is left out.
// This is an extra. A file that is damaged, missing or held by another program stops neither a sign off nor a start.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { parseJson, readBytes, writeAtomic } = require('../../core/jsonFile');
const mailWhy = require('../email/mailWhy');

const MAX_ROWS = 500;
const MAX_BYTES = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const YEAR = 365 * DAY;

const none = (test) => (value) => value === null || test(value);
const whole = (value) => Number.isInteger(value) && value >= 0 && value <= 2147483647; // what an INT column takes
const time = (value) => Number.isInteger(value) && value > 0 && value < 253402300800000; // the year 9999
const oneOf = (...words) => (value) => words.includes(value);
// The fields of a row, each with what it can be. A time stands there in ms
const FIELDS = {
    receivedAt: time, outcome: oneOf('saved', 'saved_late', 'daily_limit', 'error', 'client_gone', 'save_unknown'),
    feedbackId: none((value) => whole(value) && value > 0), source: none(oneOf('mobile', 'desktop')),
    lineMs: none(whole), gateMs: none(whole), saveMs: none(whole), replyMs: none(whole), committedAt: none(time), waitedBehind: none(whole),
    visit: none((value) => typeof value === 'string' && value.length <= 48 && /^[0-9a-z]+-\d+(?:=\d+)?\?{0,2}$/.test(value)), // visitNumbers.js
    emailState: none(oneOf('none', 'queued', 'sent', 'failed')), emailMs: none(whole), emailWhy: none((value) => mailWhy.wordOf(value) === value)
};
const TIMES = ['receivedAt', 'committedAt'];

function toFile({ row, late = false }) {
    const out = {};
    for (const [key, fits] of Object.entries(FIELDS)) {
        const value = row[key] instanceof Date ? row[key].getTime() : row[key] ?? null;
        out[key] = fits(value) ? value : null;
    }
    return late ? { ...out, late } : out;
}

// A row of the file as traceStore.js writes it, or null when one value is not what belongs there. Nothing is made up for it
function fromFile(saved, server) {
    if (!saved || typeof saved !== 'object' || Object.keys(saved).some((key) => key !== 'late' && !FIELDS[key])) return null;
    if (!Object.entries(FIELDS).every(([key, fits]) => fits(saved[key])) || ![undefined, true].includes(saved.late)) return null;
    const { late = false, ...row } = saved;
    for (const key of TIMES) if (row[key] !== null) row[key] = new Date(row[key]);
    return { row: { ...row, server }, late };
}

function createWaitingFile({ server, dir = paths.DATA, keepDays, now = Date.now, log = console }) {
    const file = path.join(dir, `waiting-sign-offs-${server}.json`), name = path.basename(file);
    let text = null; // what the file holds, as far as this server knows
    let told = false; // a write that failed was told
    let later = []; // rows whose time does not fit the clock, as they stand in the file

    // [{ row, late }], or null when another program holds the file: then it is not known what is in it, and it must not be written over
    function read() {
        let list;
        try {
            const bytes = readBytes(file);
            text = bytes.toString('utf8'); // so a server that changes nothing writes nothing
            list = bytes.length <= MAX_BYTES ? parseJson(bytes).rows : null;
        } catch (error) {
            if (error.code === 'ENOENT') { text = ''; return []; }
            if (error.code) return null;
        }
        if (!Array.isArray(list)) {
            text = null; // whatever comes next takes its place
            log.warn(`⚠️ backend/data/${name} is damaged, so the tries of visitors that waited in it for the database are lost`);
            return [];
        }
        const seen = new Set(), rows = [];
        later = [];
        for (const saved of list.slice(0, MAX_ROWS)) {
            const entry = fromFile(saved, server), key = JSON.stringify(saved);
            if (!entry || seen.has(key) || saved.receivedAt < now() - YEAR) continue;
            seen.add(key);
            if (saved.receivedAt < now() - keepDays * DAY || saved.receivedAt > now() + DAY) later.push(saved); else rows.push(entry);
        }
        const out = list.length - rows.length - later.length;
        if (later.length) log.warn(`⚠️ ${later.length} of the ${list.length} tries in backend/data/${name} have a time that does not fit the clock of this PC. They stay in the file until a start at which it does`);
        if (out) log.warn(`⚠️ ${out} of the ${list.length} tries in backend/data/${name} are too old, twice there or damaged, and were left out`);
        return rows;
    }

    // entries: [{ row, late }]. True when the file holds them now. Nothing to keep does not make a file
    function write(entries) {
        const rows = entries.slice(0, MAX_ROWS).map(toFile).concat(later).slice(0, MAX_ROWS), next = rows.length ? JSON.stringify({ rows }) : '';
        if (next === text) return true;
        try {
            // flush: the text is on the disk before the file gets its name, so a power cut cannot leave an empty one
            if (next) writeAtomic(file, next, { flush: true }); else fs.rmSync(file, { force: true });
            text = next;
            told = false;
            return true;
        } catch (error) {
            if (!told) log.warn(`⚠️ backend/data/${name} could not be written (${error.code || error.name}). The tries of visitors wait in memory only until it can`);
            told = true;
            return false;
        }
    }

    return { file, read, write };
}

module.exports = { createWaitingFile, FIELDS, MAX_ROWS, MAX_BYTES };
// <Jun Kai end>
