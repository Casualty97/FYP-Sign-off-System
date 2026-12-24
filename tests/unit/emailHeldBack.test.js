// Owner: Role 3, Jun Kai.
// Unit tests for the line about held back visitor emails on the Email page: the lines in the logs of both servers
// (backend/core/log.js), the count of them (backend/features/email/heldBack.js) and the words of the page.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const log = require('../../backend/core/log');
const { TAIL_BYTES } = require('../../backend/features/aiops/logReader');
const { note, lastDay, LINES } = require('../../backend/features/email/heldBack');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-held-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-24T04:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const line = (hoursAgo, message, level = 'info') => `${JSON.stringify({ at: new Date(NOW - hoursAgo * HOUR).toISOString(), process: 'server', level, message })}\n`;
let made = 0;
// a log file with this text, last written so many hours ago
function logFile(text, hoursAgo = 0) {
    const file = path.join(HOME, `log-${++made}.jsonl`);
    fs.writeFileSync(file, text);
    fs.utimesSync(file, new Date(NOW), new Date(NOW - hoursAgo * HOUR));
    return file;
}
const day = (...files) => lastDay({ files, now: NOW });
const old = line(30, 'something else', 'warn');

test('the held back emails of the last 24 hours are counted over the logs of both servers', () => {
    const server = logFile(line(25, LINES.share) + line(5, LINES.share) + line(2, LINES.limit) + line(-1, LINES.limit));
    const kiosk = logFile(old + line(1, LINES.share) + line(0.5, 'a warning of something else', 'warn'));
    assert.deepEqual(day(server, kiosk), {
        known: true, n: 3, atLeast: false, firstAt: null, lastAt: new Date(NOW - HOUR).toISOString(), reasons: { limit: 1, share: 2 }
    }, 'not the one of yesterday, and not one from a time when the clock was ahead');
    assert.deepEqual(day(logFile(old), logFile('', 30)), { known: true, n: 0, atLeast: false, firstAt: null, lastAt: null, reasons: { limit: 0, share: 0 } });
});

test('only a line that was written for the count is counted', () => {
    const others = [line(1, LINES.share, 'warn'), line(1, `${LINES.share} and more`), line(1, `Sent to ${LINES.share}`), line(1, 'toString')];
    assert.equal(day(logFile(old + others.join(''))).n, 0);
});

test('a log that cannot be read makes the number unknown, never 0', () => {
    const good = logFile(old);
    const folder = path.join(HOME, 'a-folder.jsonl');
    fs.mkdirSync(folder);
    for (const bad of [path.join(HOME, 'missing.jsonl'), folder, logFile('no JSON at all\n'), logFile('{"at":"2026-12-24T03')]) {
        assert.deepEqual(day(good, bad), { known: false }, bad);
        assert.deepEqual(day(bad, good), { known: false }, bad);
    }
});

test('a log that starts less than 24 hours ago gives a number that can be too low, and it says so', () => {
    const good = logFile(old);
    const young = logFile(line(3, LINES.share));
    assert.deepEqual([day(good, young).n, day(good, young).atLeast], [1, true]);
    assert.equal(day(good, young).firstAt, new Date(NOW - 3 * HOUR).toISOString());
    assert.equal(day(logFile(line(2, 'x') + line(1, 'y')), young).firstAt, new Date(NOW - 2 * HOUR).toISOString(), 'both logs are known from there on');
    const empty = day(young, logFile('', 2));
    assert.deepEqual([empty.atLeast, empty.firstAt], [true, null], 'an empty log that was made 2 hours ago');
    fs.writeFileSync(`${young}.1`, line(20, LINES.limit));
    assert.equal(day(good, young).firstAt, new Date(NOW - 20 * HOUR).toISOString(), 'the first line of the older file');
    fs.writeFileSync(`${young}.1`, line(40, LINES.limit) + line(20, LINES.limit));
    assert.deepEqual([day(good, young).n, day(good, young).atLeast], [2, false], 'the older file goes on where the newer one starts');
    // a newer file that is longer than one look: what lies between the two looks is not known
    const rows = line(4, LINES.share);
    const long = logFile(rows.repeat(Math.ceil(TAIL_BYTES / rows.length) + 100));
    fs.writeFileSync(`${long}.1`, old);
    assert.equal(day(good, long).atLeast, true);
});

test('a server makes its log at the start, and a held back email leaves a line there and nothing in the terminal', () => {
    const real = { log: console.log, warn: console.warn, error: console.error };
    const printed = [];
    for (const level of ['log', 'warn', 'error']) console[level] = (...parts) => printed.push(parts.join(' '));
    try {
        note('share'); // before the log is open: no error
        const capture = log.captureEvents('held', { dir: path.join(HOME, 'logs') });
        assert.equal(fs.readFileSync(capture.file, 'utf8'), '');
        note('share');
        note('limit');
        capture.stop();
        note('limit');
        const result = lastDay({ files: [capture.file] });
        assert.deepEqual([result.n, result.atLeast, result.reasons], [2, true, { limit: 1, share: 1 }]);
        assert.deepEqual(printed, []);
        // a server whose log folder cannot be made starts and sends as always, says it once, and the page knows no number
        fs.writeFileSync(path.join(HOME, 'no-folder'), '');
        const without = log.captureEvents('held', { dir: path.join(HOME, 'no-folder') });
        note('share');
        note('share');
        without.stop();
        assert.deepEqual([printed.length, /cannot write/.test(printed[0])], [1, true]);
        assert.deepEqual(lastDay({ files: [without.file] }), { known: false });
    } finally {
        Object.assign(console, real);
    }
});

test('the Email page says how many emails were held back, when and why, and never 0 for a log it cannot read', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/email.js'), 'utf8');
    const page = vm.createContext({ emailAgo: () => '5 min ago' });
    vm.runInContext(/function emailHeldText[\s\S]*?\n\}/.exec(source)[0], page);
    const said = (held) => vm.runInContext(`emailHeldText(${JSON.stringify(held)})`, page);
    const held = (n, atLeast, reasons, firstAt = null) => ({ known: true, n, atLeast, firstAt, lastAt: 'x', oneDevice: 225, reasons: { limit: 0, share: 0, ...reasons } });
    assert.equal(said(held(0, false)), '');
    assert.equal(said({ known: false }), 'Visitor emails held back in the last 24 hours: not known, because a log of the kiosk cannot be read.');
    assert.equal(said(held(0, true)), 'No visitor email was held back since the kiosk\'s log was made.');
    assert.equal(said(held(0, true, {}, 'x')), 'No visitor email was held back since the first line in the kiosk\'s log (5 min ago).');
    assert.equal(said(held(1, false, { limit: 1 })), 'In the last 24 hours 1 visitor email was not sent, the last one 5 min ago. The kiosk reached its limit of visitor emails for 24 hours. The sign offs are saved.');
    assert.equal(said(held(12, true, { share: 12 }, 'x')), 'At least 12 visitor emails were not sent in the last 24 hours, the last one 5 min ago. One device may use half of the visitor emails (225 in 24 hours), and one reached that. '
        + 'A tablet of the centre with more sign offs needs a name under System Health, Tablets. Devices behind one router address count as one. The sign offs are saved. Nothing is known from before the first line in the kiosk\'s log (5 min ago).');
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    assert.match(html, /<div class="health-status-sub" id="email-health-held" hidden><\/div>/);
});
// <Jun Kai end>
