// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The visitor emails that a limit of visitorLimit.js held back. Each server writes one line for each of them into its own
// log file (backend/core/log.js), with the reason and never the visitor or the address of the device. The Email page counts
// those lines, so it knows about both servers and a restart loses nothing.
const log = require('../../core/log');
const { readBack } = require('../aiops/logReader');

const DAY_MS = 24 * 60 * 60 * 1000;
const LEVEL = 'info'; // only log.keep writes this level, so no other line of a log can look like one of these
const LINES = {
    limit: '[visitor email held back] the daily limit of the kiosk',
    share: '[visitor email held back] the share of one device'
};

const note = (reason) => log.keep(LINES[reason]);

// { known: false } when a log cannot be read. Else { known, n, atLeast, firstAt, lastAt, reasons: { limit, share } }.
// atLeast: the lines of a log do not reach back 24 hours, so there can have been more. firstAt: the first line of that log.
function lastDay({ files = [log.eventFile('server'), log.eventFile('kiosk')], now = Date.now() } = {}) {
    const looks = files.map((file) => readBack(file, now - DAY_MS));
    if (looks.includes(null)) return { known: false };
    const short = looks.filter((look) => !look.complete);
    const firstAt = short.length && short.every((look) => look.first) ? new Date(Math.max(...short.map((look) => look.first))).toISOString() : null;
    const result = { known: true, n: 0, atLeast: short.length > 0, firstAt, lastAt: null, reasons: { limit: 0, share: 0 } };
    let last = 0;
    for (const event of looks.flatMap((look) => look.events)) {
        const reason = event.level === LEVEL && Object.keys(LINES).find((key) => LINES[key] === event.message);
        if (!reason || event.ms > now) continue; // later than now: from a time when the clock of the PC was ahead
        result.n++;
        result.reasons[reason]++;
        last = Math.max(last, event.ms);
    }
    if (last) result.lastAt = new Date(last).toISOString();
    return result;
}

module.exports = { note, lastDay, LINES };
// <Jun Kai end>
