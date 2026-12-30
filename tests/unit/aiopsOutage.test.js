// Owner: Role 3, Jun Kai.
// Unit tests for the database outage tracker of the anomaly detection (backend/features/aiops/outage.js): the failed
// checks it counts while MySQL does not answer, and the outage it hands back once the database answers again.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOutage, withoutOutages, unreachable, counts, START_GRACE_MS, KEEP_FINISHED } = require('../../backend/features/aiops/outage');
const { errorText } = require('../../backend/core/dbErrors');

const T = Date.parse('2026-12-05T02:00:00Z'); // 10:00 in Singapore
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const GAP = 5 * MINUTE;
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });

// a tracker on its own temp file; awake: when the server started (long before T unless the test says otherwise)
function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-outage-'));
    const file = path.join(dir, 'aiops-outage.json');
    return { file, make: () => createOutage({ file }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const fail = (tracker, nowMs, awakeSince = T - HOUR, error = refused()) => tracker.failed(error, { nowMs, awakeSince, gapMs: GAP });

test('only errors of a database that does not answer count, and one failed check is not an outage yet', () => {
    assert.equal(unreachable(refused()), true);
    assert.equal(unreachable({ code: 'PROTOCOL_CONNECTION_LOST' }), true);
    assert.equal(unreachable({ code: 'ER_SERVER_SHUTDOWN', errno: 1053 }), true, 'MySQL is being stopped');
    assert.equal(unreachable({ code: 'ER_SOMETHING', fatal: true }), true, 'a fatal error closed the connection');
    assert.equal(unreachable({ code: 'ER_NO_SUCH_TABLE' }), false, 'the database answered with an error');
    assert.equal(unreachable(new Error('connection lost')), false);
    assert.equal(unreachable(null), false);

    const s = setup();
    try {
        const tracker = s.make();
        assert.equal(fail(tracker, T, T - HOUR, Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' })), false);
        assert.equal(tracker.pending(), false, 'another error is not counted at all');
        assert.equal(fail(tracker, T), true);
        assert.equal(tracker.pending(), true);
        assert.deepEqual(tracker.ready({ nowMs: T + MINUTE, gapMs: GAP }), [], 'a single failed check is not written');
    } finally { s.cleanup(); }
});

test('two failed checks make an outage that ends when the database answers again', () => {
    const s = setup();
    try {
        const tracker = s.make();
        fail(tracker, T);
        fail(tracker, T + MINUTE);
        assert.deepEqual(tracker.ready({ nowMs: T + 2 * MINUTE, gapMs: GAP }), [{
            since: T, lastFailedAt: T + MINUTE, failures: 2, afterGrace: 2, code: 'ECONNREFUSED',
            message: 'connect ECONNREFUSED 127.0.0.1:3306', until: T + 2 * MINUTE, endKnown: true
        }]);
        assert.equal(counts({ failures: 2, afterGrace: 1 }), true);
        assert.equal(counts({ failures: 2, afterGrace: 0 }), false);
    } finally { s.cleanup(); }
});

test('the database answered between two regular checks: both failed ones count, and the outage begins at the first one after it', () => {
    const s = setup();
    try {
        const tracker = s.make();
        tracker.between();
        assert.equal(tracker.pending(), false, 'nothing failed, so nothing begins');
        fail(tracker, T);
        tracker.between();
        fail(tracker, T + MINUTE);
        fail(tracker, T + 2 * MINUTE);
        const { since, failures, between } = tracker.read().current;
        assert.deepEqual([since - T, failures, between], [MINUTE, 3, false]);
    } finally { s.cleanup(); }
});

test('a restart while the database comes and goes: what was seen of it is one outage that is over, and the next one begins anew', () => {
    const s = setup();
    try {
        const seen = { since: T, until: null, lastFailedAt: T + 95000, failures: 20, timedOut: 0, message: 'ECONNREFUSED', pathFailures: 2, times: 2, awayMs: 40000, stretches: [[T, T + 40000], [T + 80000, null]], repeats: true };
        const tracker = s.make();
        fail(tracker, T + 10000);
        tracker.goes(seen, T + 100000);
        assert.deepEqual(tracker.read().finished, [], 'nothing is over while the server runs');
        for (const again of [s.make(), s.make()]) {
            const { current, finished } = again.read();
            assert.deepEqual([current, finished.length], [null, 1]);
            assert.deepEqual([finished[0].since, finished[0].until, finished[0].endKnown, finished[0].times, finished[0].awayMs, finished[0].pathFailures], [T, T + 100000, true, 2, 60000, 2]);
            assert.deepEqual(finished[0].stretches, [[T, T + 40000], [T + 80000, T + 100000]]);
            fail(again, T + 160000);
            assert.equal(again.ready({ nowMs: T + 170000, gapMs: GAP }).length, 1, 'one failed check after it is not a part of it');
        }
        // a list that somebody damaged is no list, and a time in it that runs backwards neither
        const raw = JSON.parse(fs.readFileSync(s.file, 'utf8'));
        for (const stretches of [[], 'x', [[1]], [[5, 1]], [[1, 'x']], [['a', 'b']]]) {
            fs.writeFileSync(s.file, JSON.stringify({ ...raw, going: undefined, finished: [{ ...raw.finished[0], stretches }] }));
            assert.equal('stretches' in s.make().read().finished[0], false, JSON.stringify(stretches));
        }
    } finally { s.cleanup(); }
});

test('once it no longer comes and goes a restart finds nothing of it, and nothing is written to the file before', () => {
    const s = setup();
    try {
        const tracker = s.make();
        tracker.goes(null, T);
        assert.equal(fs.existsSync(s.file), false);
        tracker.goes({ since: T, until: null, lastFailedAt: T, failures: 1, pathFailures: 1, times: 1, stretches: [[T, null]] }, T);
        tracker.goes(null, T + 1000);
        assert.deepEqual([s.make().read(), JSON.parse(fs.readFileSync(s.file, 'utf8'))], [{ current: null, finished: [] }, { current: null, finished: [] }]);
    } finally { s.cleanup(); }
});

test('failed checks in the 5 minutes after a start count only once the database is still down after them', () => {
    const s = setup();
    try {
        const tracker = s.make();
        fail(tracker, T + MINUTE, T);
        fail(tracker, T + 2 * MINUTE, T);
        assert.deepEqual(tracker.ready({ nowMs: T + 3 * MINUTE, gapMs: GAP }), [], 'MySQL still starting is normal');
        fail(tracker, T + START_GRACE_MS, T);
        const [outage] = tracker.ready({ nowMs: T + START_GRACE_MS + MINUTE, gapMs: GAP });
        assert.equal(outage.since, T + MINUTE, 'the outage still began at the first failed check');
        assert.equal(outage.failures, 3);
    } finally { s.cleanup(); }
});

test('a long pause ends the outage at its last failed check, because the PC slept or the server was off', () => {
    const s = setup();
    try {
        const tracker = s.make();
        fail(tracker, T);
        fail(tracker, T + MINUTE);
        assert.deepEqual(tracker.ready({ nowMs: T + 20 * MINUTE, gapMs: GAP }).map((o) => [o.until, o.endKnown]), [[T + MINUTE, false]]);

        fail(tracker, T + 30 * MINUTE);
        const { current, finished } = tracker.read();
        assert.deepEqual(finished.map((o) => [o.since, o.until, o.endKnown]), [[T, T + MINUTE, false]]);
        assert.equal(current.since, T + 30 * MINUTE, 'a new outage began after the pause');
        assert.deepEqual(tracker.ready({ nowMs: T + 31 * MINUTE, gapMs: GAP }).map((o) => o.since), [T], 'the new one has 1 failed check only');
    } finally { s.cleanup(); }
});

test('the outage survives a restart, and written or clear removes it for good', () => {
    const s = setup();
    try {
        let tracker = s.make();
        fail(tracker, T);
        fail(tracker, T + MINUTE);
        tracker = s.make(); // the server restarted
        assert.equal(tracker.read().current.since, T);
        fail(tracker, T + 2 * MINUTE);
        const [outage] = tracker.ready({ nowMs: T + 3 * MINUTE, gapMs: GAP });
        assert.equal(outage.failures, 3);
        tracker.written(outage);
        assert.equal(tracker.pending(), false);
        assert.equal(s.make().pending(), false, 'the file is empty too');

        fail(tracker, T + 10 * MINUTE);
        tracker.clear();
        assert.equal(s.make().pending(), false, 'a good check clears an outage that did not count');
    } finally { s.cleanup(); }
});

test('a broken or old file starts empty, and only the last 5 finished outages are kept', () => {
    const s = setup();
    try {
        fs.writeFileSync(s.file, 'not json');
        const shout = console.error;
        console.error = () => {};
        try { assert.equal(s.make().pending(), false); } finally { console.error = shout; }
        fs.writeFileSync(s.file, JSON.stringify({ current: { since: 'soon' }, finished: [{ since: T, lastFailedAt: T }, 'x', null] }));
        assert.deepEqual(s.make().read(), { current: null, finished: [] }, 'entries without times are dropped');

        const tracker = s.make();
        for (let i = 0; i < KEEP_FINISHED + 2; i++) {
            fail(tracker, T + i * HOUR);
            fail(tracker, T + i * HOUR + MINUTE);
        }
        fail(tracker, T + 20 * HOUR); // ends the last one
        const kept = s.make().read().finished;
        assert.equal(kept.length, KEEP_FINISHED);
        assert.equal(kept[0].since, T + 2 * HOUR, 'the oldest ones went first');
    } finally { s.cleanup(); }
});
test('a refused connection with an empty message keeps the words of its first inner error', () => {
    const joined = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:3306'), new Error('connect ECONNREFUSED 127.0.0.1:3306')], ''), { code: 'ECONNREFUSED', fatal: true });
    assert.equal(errorText(joined), 'connect ECONNREFUSED ::1:3306');
    assert.equal(errorText({ code: 'ETIMEDOUT' }), 'ETIMEDOUT');
    assert.equal(errorText(null), '');
    const s = setup();
    try {
        const tracker = s.make();
        fail(tracker, T, T - HOUR, joined);
        fail(tracker, T + MINUTE, T - HOUR, joined);
        assert.deepEqual(tracker.ready({ nowMs: T + 2 * MINUTE, gapMs: GAP }).map((o) => o.message), ['connect ECONNREFUSED ::1:3306']);
    } finally { s.cleanup(); }
});

test('an outage begins when the question every 10 seconds got no answer first, not when a check noticed it', () => {
    const began = (seen, checks = [100]) => {
        const s = setup(), tracker = s.make(), time = (second) => (second === null ? null : T + second * 1000);
        for (const [i, second] of checks.entries()) tracker.failed(refused(), { nowMs: time(second), awakeSince: T - HOUR, gapMs: GAP, aliveMs: time(second), seenSince: time([].concat(seen)[i]) });
        s.cleanup();
        return (tracker.read().current.since - T) / 1000;
    };
    assert.equal(began(55), 55);
    assert.equal(began(null), 100);
    assert.equal(began(103), 100, 'the check was first');
    assert.equal(began([null, 97], [100, 160]), 97, 'the question was not sure yet at the first check');
    assert.deepEqual([began(-200), began(-201)], [-200, 100], 'from before a pause or a changed clock');
});

test('error lines that only say that the database did not answer are left out for an outage with an incident, and for one hiccup', () => {
    const line = (ago, message = 'Error in submit-feedback: Error: connect ECONNREFUSED 127.0.0.1:3306', level = 'error') => ({ at: new Date(T - ago * 1000).toISOString(), level, message });
    const left = (events, outages = []) => withoutOutages(events, outages, T, '3306').length;
    const outage = [{ from: T - 300 * 1000, to: T - 60 * 1000 }];
    const during = [290, 200, 120, 61].map((ago) => line(ago));
    assert.deepEqual([left(during), left(during, outage)], [4, 0], 'without an incident of its own a long one is told as errors');
    assert.equal(left([line(301), ...during, line(1)], outage), 2, 'before and after it, further apart than a hiccup');
    // what the time limits print, and what a server that goes away prints
    const ofDriver = (message, code) => ({ ...line(100, message), code, fatal: true }); // as core/log.js keeps an error of the database driver
    for (const [message, code] of [['connect ETIMEDOUT', 'ETIMEDOUT'], ['Error: read ECONNRESET', 'ECONNRESET'], ['Error: Connection lost', 'PROTOCOL_CONNECTION_LOST'], ['Error: getaddrinfo ENOTFOUND kiosk', 'ENOTFOUND']])
        assert.equal(left([ofDriver(`${message} ${code}`, code)], outage), 0, message);
    for (const message of ['Login: the database did not answer in time', 'Error: The database does not answer', 'Error: MySQL gave no answer within 15 seconds', 'Heartbeat insert failed: Connection lost: The server closed the connection.'])
        assert.equal(left([line(100, message)], outage), 0, message);
    // the same from a line that prints only the words of the error, or none at all
    for (const message of ['❌ Heartbeat insert failed: connect ECONNREFUSED 127.0.0.1:3306', '❌ Heartbeat insert failed: read ECONNRESET', '❌ Heartbeat insert failed:', '❌ Q5: read ECONNRESET', 'Audit log failed: LOGIN (ECONNREFUSED)', 'Tree: the leaves could not be read: ECONNREFUSED AggregateError'])
        assert.equal(left([line(100, message)], outage), 0, message);
    for (const message of ['❌ Heartbeat insert failed: Too many connections', "❌ Heartbeat insert failed: Table 'kiosk.device_heartbeats' doesn't exist"]) assert.equal(left([line(100, message)], outage), 1, message);
    // another fault in the same minutes keeps its lines
    for (const message of ['TypeError: x is not a function', 'connect ECONNREFUSED 127.0.0.1:3000', 'connect ETIMEDOUT 142.250.1.108:587', 'getaddrinfo ENOTFOUND smtp.gmail.com', 'ER_NO_SUCH_TABLE: Table does not exist', 'read ECONNRESET'])
        assert.equal(left([line(100, message)], outage), 1, message);
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT']) assert.equal(left([{ ...line(100, `Mail login failed: getaddrinfo ${code} smtp.gmail.com`), code }], outage), 1, 'the mail server, ' + code);
    // the mail server gives the same codes, with no address in the line: how the line begins says whose it is, also in a hiccup
    const mail = (ago) => ({ ...line(ago, '❌ Failed to send email: Error: read ECONNRESET'), code: 'ECONNRESET' });
    assert.deepEqual([left([mail(100)], outage), left([mail(12), mail(8), mail(4)])], [1, 3]);
    // MySQL answered, only with a refusal: that is another fault
    for (const code of ['ER_CON_COUNT_ERROR', 'ER_ACCESS_DENIED_ERROR', 'ER_LOCK_WAIT_TIMEOUT']) assert.equal(left([ofDriver(`Error: ${code}: x`, code)], outage), 1, code);
    assert.equal(left([line(100, undefined, 'warn')], outage), 1, 'a warning');
    // a hiccup: 15 seconds, also with other errors around it. A second one within 10 minutes is no hiccup any more
    const hiccup = [65, 60, 55, 50].map((ago) => line(ago));
    assert.equal(left([line(400, 'TypeError: x'), ...hiccup]), 1);
    assert.equal(left([...hiccup, line(49)]), 5, '16 seconds');
    assert.equal(left([line(599), ...hiccup]), 5);
    assert.equal(left([line(601), ...hiccup]), 1);
});
// <Jun Kai end>
