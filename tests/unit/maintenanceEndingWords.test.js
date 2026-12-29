// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page (maintenanceIncidents.js and maintenanceTimeline.js) says about a fix and about
// a closing when the records are old, lost or damaged, when the incident came back, and while it is still open. The events
// go through the two real routes and the real page puts them into words. The histories a kiosk can be played through are
// in aiopsFaultMailWords.test.js, next to what the emails say about them.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { memoryStore, createEngine } = require('../../backend/features/aiops/incidents');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
const at = (minute) => new Date(START + minute * 60000).toISOString();
const routes = incidentRoutes();

// One incident on the page at the minute now, opened at 9:00 am and closed at the minute closed (null: still open).
// events: [minute, type, detail]
async function shown(events, { now = 30, closed = 20, conf = {}, ...more } = {}) {
    const store = memoryStore();
    routes.engine.conf = conf; // settings that differ from the defaults
    const id = await store.insert({
        fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1,
        status: closed === null ? 'open' : 'resolved', opened_at: at(0), last_seen_at: at(10), resolved_at: closed === null ? null : at(closed), resolved_by: closed === null ? null : 'auto', verdict: null, ...more
    });
    for (const [minute, type, detail] of events) await store.addEvent(id, type, detail, at(minute));
    return onPage(store, id, now);
}
// what the page says at the minute now about one incident of a store
async function onPage(store, id, now) {
    const clock = Date.now;
    Date.now = () => START + now * 60000;
    try {
        const row = (await routes.list(store)).find((i) => i.id === id);
        return incidentPage(Date.now()).show(row, await routes.card(store, id));
    } finally { Date.now = clock; }
}

const AUTO = [1, 'fix', { fix: 'start-kiosk', by: 'automatic', automatic: true, test: false, dryRun: false }];
const JANE = [1, 'fix', { ...AUTO[2], by: 'jane', automatic: false }];
const STARTED = [2, 'fix-done', { fix: 'start-kiosk', ok: true, message: 'Server started successfully' }];
const RUNNING = [2, 'fix-done', { ...STARTED[2], message: 'Server is already running' }];
const JOINED = [2, 'fix-done', { ...STARTED[2], joined: true }];
const PASSED = [3, 'fix-verified', { fix: 'start-kiosk', ok: true, action: true, service: true, wall: true, rounds: [1, 2, 3], wanted: 3 }];
const FAILED = [3, 'fix-verified', { ...PASSED[2], ok: false, service: false, wall: false }];
const QUIET = [20, 'resolved', { auto: true }];
const ran = (minute) => [AUTO, STARTED, PASSED].map(([, ...event]) => [minute, ...event]); // a fix by itself that passed its checks
const GOOD = ', and the checks right after it found the kiosk server working. ';
const TEST = { fingerprint: 'test:services:down:kiosk' };
const OFF = 'The alarm was last on at 9:10 am. At 9:20 am it was off, so the incident closed by itself.';
const CAUSE = ' The app cannot say what ended the fault.';
const WHO = 'Who started the fix is not recorded.';
const LOST = 'The incident closed at 9:20 am. Why it closed is not recorded.';
const UNKNOWN = ', but no clear result is recorded, so it is not known whether it helped. ';
const CHECKED = 'the kiosk server answers and serves the wall page and its data (checked 3 times). Proof: level 3 of 5, no test sign off was tried after it.';

for (const [name, events, more, title, sentence, inFile = [], short = ['Closed', '', '', 'itself', 'done']] of [
    ['of an older version, without attempt ids and without a check after the fix', [AUTO, STARTED, QUIET], {}, 'Closed after 20 min', `The kiosk ran the fix by itself at 9:01 am${UNKNOWN}${OFF}${CAUSE}`,
        ['No approval needed: the fix ran by itself Fix ran: Start the kiosk server, ran by itself (no clear result is recorded)', '9:02 am The start answered: Server started successfully 9:20 am The alarm was off, so the incident closed 2 How it ended'], ['Closed', '', '', 'person', '']],
    ['whose details cannot be read', [[1, 'fix', {}], [2, 'fix-done', {}], [3, 'fix-verified', {}], [20, 'resolved', {}]], {}, 'Closed after 20 min', `A fix ran at 9:01 am${UNKNOWN}${WHO} ${LOST}`,
        ['Who started the fix is not recorded Fix ran: The fix (no clear result is recorded)', '9:01 am A fix ran. Who started the fix is not recorded 9:02 am The start answered, but its result cannot be read 9:03 am The checks after the fix ran, but their result cannot be read 9:20 am The incident closed 2 How it ended'], ['Closed', '', '', 'person', '']],
    ['with only its row left, and a clock that was set back', [], { closed: -5 }, 'Closed', LOST.replace('9:20', '8:55'), ['No fix was approved No fix ran', 'Nothing is written down for this incident.'], ['Closed', '', '', 'person', '']],
    ['whose closing was never written down, after a fix that passed', [AUTO, STARTED, PASSED, [21, 'email', { kind: 'fixed', count: 2 }]], {}, 'Closed after 20 min', `The kiosk ran the fix by itself at 9:01 am, and the checks right after it found the kiosk server working. ${LOST}`,
        ['(its checks passed, level 3 of 5)', '9:21 am Emailed how it ended to 2 admins'], ['Closed', '', 'green', 'person', '']],
    ['because the database answered again', [[20, 'resolved', { auto: true, reason: 'database-back' }]], {}, 'Working again after 20 min', 'The database answered again, so the incident closed by itself. No fix was run.', ['9:20 am The database answered again, so the incident closed']],
    ['that was only a test', [[1, 'fix', { ...JANE[2], test: true }], [1, 'fix-done', { ...STARTED[2], test: true }], [10, 'resolved', { auto: true }]], { ...TEST, closed: 10 }, 'Closed by itself after 10 min', 'A test incident closes by itself after 10 minutes.',
        ['Approved by jane Test: nothing was started', '9:01 am jane approved: start the kiosk server (test, nothing was started) 9:01 am The start answered', 'The test incident closed by itself']],
    ['by a false alarm mark, which stands once in its steps', [[25, 'verdict', { by: 'omar', verdict: 'false-alarm' }], [25, 'resolved', { by: 'omar', reason: 'false-alarm' }]], { closed: 25, resolved_by: 'omar', verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(25) }, 'False alarm',
        'omar marked it as a false alarm at 9:25 am, so the incident closed.', ['1 What the kiosk did 9:25 am Marked as a false alarm by omar 2 How it ended'], ['False alarm', '', '', 'person', '']],
    ['that came back after a run that found the kiosk server running, which is not a fix that ran before', [JANE, RUNNING, PASSED, QUIET, [60, 'reopened', {}], [80, 'resolved', { auto: true }]], { closed: 80, now: 90, last_seen_at: at(70) }, 'Closed by itself 20 min after it came back',
        `The alarm was last on at 10:10 am. At 10:20 am it was off, so the incident closed by itself. No fix was run from this incident since it came back.${CAUSE}`, ['No fix was approved since it came back No fix ran since it came back 1 What the kiosk did']],
    ['that came back after a fix that passed, and then closed with no fix', [AUTO, STARTED, PASSED, QUIET, [60, 'reopened', {}], [80, 'resolved', { auto: true }]], { closed: 80, now: 90, last_seen_at: at(70) }, 'Closed by itself 20 min after it came back',
        `The alarm was last on at 10:10 am. At 10:20 am it was off, so the incident closed by itself. No fix was run from this incident since it came back.${CAUSE}`,
        ['No fix was approved since it came back A fix ran before it came back, and none since'], ['Closed', '', 'green', 'itself', 'done']],
    ['that came back, and the checks after its second fix failed', [AUTO, STARTED, PASSED, QUIET, [60, 'reopened', {}], [61, 'fix', JANE[2]], [62, 'fix-done', STARTED[2]], [63, 'fix-verified', FAILED[2]], [80, 'resolved', { auto: true }]], { closed: 80, now: 90, last_seen_at: at(70) }, 'Closed 20 min after it came back',
        `jane approved the fix at 10:01 am, but the checks right after it failed. The alarm was last on at 10:10 am. At 10:20 am it was off, so the incident closed by itself.${CAUSE}`,
        ['Approved by jane Fix ran: Start the kiosk server, approved by jane (its checks failed)'], ['Closed', '', 'red', 'person', '']],
    ['after two runs, with a clock that was set back between them: the run that was written last counts', [[21, ...JANE.slice(1)], [22, ...STARTED.slice(1)], [23, ...PASSED.slice(1)], [6, ...AUTO.slice(1)], [7, ...STARTED.slice(1)], [8, ...FAILED.slice(1)], QUIET], {}, 'Closed after 20 min',
        `The kiosk ran the fix by itself at 9:06 am, but the checks right after it failed. ${OFF}${CAUSE}`, ['(its checks failed)'], ['Closed', '', 'red', 'person', '']],
    ['whose alarm has no usable time', [QUIET], { last_seen_at: at(25) }, 'Closed by itself after 20 min', `The alarm was off, so the incident closed by itself. No fix was run from this incident.${CAUSE}`],
    ['of a fix that passed, marked as a false alarm later', [...ran(8), QUIET], { verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(25) }, 'False alarm',
        `The kiosk ran the fix by itself at 9:08 am${GOOD}${OFF} omar marked it as a false alarm at 9:25 am.`, [], ['False alarm', '', 'green', 'person', '']],
    ['of a fix that passed more than a week ago', [...ran(8), QUIET], { now: 8 * 1440 }, 'Closed after 20 min, with an automatic fix',
        `The kiosk ran the fix by itself on 23 Dec, 9:08 am${GOOD}The alarm was last on 23 Dec, 9:10 am. On 23 Dec, 9:20 am it was off, so the incident closed by itself.`, [], ['Fix ran, checks passed', '', 'green', 'itself', 'done']],
    // a run that found the kiosk server running started nothing, so no place tells it as a fix that ran or passed
    ['after a run by itself that found the kiosk server running', [AUTO, RUNNING, PASSED, QUIET], {}, 'Closed after 20 min', `The kiosk ran the fix by itself at 9:01 am, but the kiosk server was already running, so nothing was started. ${OFF}${CAUSE}`,
        ['No approval needed: the fix was due by itself Nothing was started, because the kiosk server was already running', '9:01 am Due by itself: start the kiosk server (it was already running, nothing was started) 9:02 am The start answered: Server is already running 9:03 am The checks after that passed: the kiosk server answers',
            `What the checks found ${CHECKED[0].toUpperCase()}${CHECKED.slice(1)}`], ['Closed', '', '', 'person', '']],
    ['after an approval that found the kiosk server running, and the checks after that failed', [JANE, RUNNING, FAILED, QUIET], {}, 'Closed after 20 min', `jane approved the fix at 9:01 am, but the kiosk server was already running, so nothing was started. ${OFF}${CAUSE}`,
        ['Approved by jane Nothing was started, because the kiosk server was already running', '9:01 am jane approved: start the kiosk server (it was already running, nothing was started) 9:02 am The start answered: Server is already running 9:03 am The checks after that failed: the kiosk server did not answer every time 9:20 am'], ['Closed', '', '', 'person', '']],
    ['after a run with the event of its beginning lost, that found the kiosk server running', [RUNNING, PASSED, QUIET], {}, 'Closed after 20 min', `A fix was asked for at 9:02 am, but the kiosk server was already running, so nothing was started. ${WHO} ${OFF}${CAUSE}`,
        ['Who started the fix is not recorded Nothing was started, because the kiosk server was already running'], ['Closed', '', '', 'person', '']],
    ['of a fix that got the answer of a start that something else had begun', [AUTO, JOINED, PASSED, QUIET].map(([minute, ...event]) => [minute < 20 ? minute + 7 : minute, ...event]), {}, 'Closed after 20 min',
        `The kiosk ran the fix by itself at 9:08 am, but the kiosk server was already being started, so this fix started nothing itself. ${OFF}${CAUSE}`, [], ['Closed', '', '', 'person', '']],
    // the fix is only told as what ended the fault when the times fit, by the rule of the fault emails (quietEnd in fixRuns.js)
    ['of a fix that passed 9 minutes before the alarm was last on', [AUTO, STARTED, PASSED, QUIET], {}, 'Closed after 20 min', `The kiosk ran the fix by itself at 9:01 am${GOOD}${OFF}${CAUSE}`, [], ['Closed', '', 'green', 'person', '']],
    ['of a fix that passed, closed 13 minutes after its alarm was last on, the longest that still counts', [...ran(5), [19, 'resolved', { auto: true }]], { closed: 19, last_seen_at: at(6) }, 'Closed after 19 min, with an automatic fix',
        `The kiosk ran the fix by itself at 9:05 am${GOOD}The alarm was last on at 9:06 am. At 9:19 am it was off, so the incident closed by itself.`, [], ['Fix ran, checks passed', '1 problem closed after an automatic fix or restart.', 'green', 'itself', 'done']],
    ['of a fix that passed, closed half a minute later than that, so nothing looked at the alarm for a while', [...ran(5), [19.5, 'resolved', { auto: true }]], { closed: 19.5, last_seen_at: at(6) }, 'Closed after 20 min',
        `The kiosk ran the fix by itself at 9:05 am${GOOD}The alarm was last on at 9:06 am. At 9:19 am it was off, so the incident closed by itself.${CAUSE}`, [], ['Closed', '', 'green', 'person', '']],
    ['of a fix that passed an hour before the closing, with slower checks in the settings', [...ran(5), [60, 'resolved', { auto: true }]], { closed: 60, now: 70, last_seen_at: at(28), conf: { healthEverySeconds: 1800, clearAfterMinutes: 30 } }, 'Closed after 60 min, with an automatic fix',
        `The kiosk ran the fix by itself at 9:05 am${GOOD}The alarm was last on at 9:28 am. At 10:00 am it was off, so the incident closed by itself.`, [], ['Fix ran, checks passed', '1 problem closed after an automatic fix or restart.', 'green', 'itself', 'done']]
]) {
    test(`a closed incident ${name}`, async () => {
        const said = await shown(events, more);
        assert.deepEqual([said.title, said.sentence], [title, sentence]);
        assert.deepEqual([said.tag, said.week, said.dot, said.kind, said.box], short);
        assert.equal(said.topic, 'How it ended');
        // the picture of its row in Recent activity: blue arrows only for a fix that is told as what ended it
        assert.equal(said.feedKind, said.kind !== 'itself' ? 'person' : / with an? .*fix/.test(title) ? 'fix' : 'ok');
        // the mark on the timeline is drawn with that dot
        assert.equal((said.mark || '').includes('has-fix') && (said.mark.match(/data-fix="(\w+)"/) || [])[1], more.now > 7 * 1440 ? false : { red: 'failed', green: 'started' }[said.dot] || false, said.mark);
        for (const words of inFile) assert.ok(said.file.includes(words), said.file);
        assert.ok(said.file.includes(said.story), 'a story from before the closing changes nothing: ' + said.story);
        // the proof of a fix is only told next to the ending it belongs to, and the badge only for a fix that ran
        const proved = sentence.includes('found the kiosk server working');
        assert.equal(said.file.includes('Proof from the checks after the fix'), proved);
        const badge = [['The kiosk ran the fix by itself', /nothing was started|started nothing itself/.test(sentence) ? 'By itself, nothing started ' : 'Fix ran by itself '], ['jane approved the fix', 'Approved by jane '], ['A fix ran', 'Fix ran '], ['A fix was asked for', 'Nothing started ']].find(([start]) => sentence.startsWith(start)) || ['', ''];
        assert.equal(said.fix, title === 'False alarm' ? 'Marked as a false alarm by omar at 9:25 am.' : `${badge[1]}${title}. ${sentence}${proved ? ' Checked after the fix: ' + CHECKED : ''}`);
    });
}

const NEEDS = ' This one needs a person.';
const WAITS = ['The fix "Start the kiosk server" waits for a System Admin to approve it.', ''];
for (const [name, events, more, fix, band, inFile, dot] of [
    ['is being started', [AUTO], { now: 2 }, 'Fix ran by itself The fix &quot;Start the kiosk server&quot; is running. This takes about 30 seconds.', ['The fix "Start the kiosk server" is running by itself, about 30 seconds.', 'Fixing by itself'], 'The fix &quot;Start the kiosk server&quot; is running', ''],
    ['is still being checked', [JANE, STARTED], { now: 3, checking: true }, 'Approved by jane The fix &quot;Start the kiosk server&quot; started. Checking that the kiosk server answers', [/^The fix "Start the kiosk server" started\. Checking that/, 'Fixing'], 'Fix ran: Start the kiosk server, approved by jane 1 What the kiosk did', ''],
    ['never answered, after an older run that failed', [JANE, [2, 'fix-done', { ok: false, message: 'Failed to start server' }], [13, ...AUTO.slice(1)]], { now: 16 }, 'Fix ran by itself Fix ran, but no clear result is recorded. The fix &quot;Start the kiosk server&quot; ran at 9:13 am.', [`The fix "Start the kiosk server": no clear result is recorded.${NEEDS}`, ''], '(no clear result is recorded)', ''],
    ['failed to start', [JANE, [2, 'fix-done', { ok: false, message: 'Failed to start server' }]], {}, 'Approved by jane The start is recorded as failed. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. Failed to start server.', [`The fix "Start the kiosk server": the start is recorded as failed.${NEEDS}`, ''],
        'Fix recorded as failed: Start the kiosk server, approved by jane', 'red'],
    ['started, but its checks failed', [JANE, STARTED, FAILED], {}, 'Approved by jane Fix ran, but the checks after it failed. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. The kiosk server did not answer every time.', [`The fix "Start the kiosk server" started. The kiosk server did not answer every time.${NEEDS}`, ''], ['(its checks failed)', '9:02 am The start answered: Server started successfully 9:03 am The checks after the fix failed: the kiosk server did not answer every time 2 How it ended'], 'red'],
    ['has an answer that reads as failed, and checks that failed too', [JANE, [2, 'fix-done', { ok: false }], FAILED], {}, 'Approved by jane The checks after it failed. It is not recorded whether the fix started anything. The kiosk server did not answer every time.',
        [`The checks after the fix "Start the kiosk server" failed. The kiosk server did not answer every time.${NEEDS}`, ''], '(its checks failed)', 'red'],
    ['started, but its wall page does not load', [JANE, STARTED, [3, 'fix-verified', { ...FAILED[2], service: true }]], {}, 'Approved by jane Fix ran, but the checks after it failed. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. The kiosk server answers, but the wall page or its data does not load from it.',
        [`The fix "Start the kiosk server" started. The kiosk server answers, but the wall page or its data does not load from it.${NEEDS}`, ''], ['(its checks failed)', 'The checks after the fix failed: the kiosk server answers, but the wall page or its data does not load from it 2 How it ended'], 'red'],
    ['passed its checks', [JANE, STARTED, PASSED], {}, `Approved by jane Fix worked. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. Checked after it: ${CHECKED} The incident closes once the next health checks see it too, usually within 15 minutes.`, [`The fix "Start the kiosk server" worked: ${CHECKED}`, 'Checks passed'], '(its checks passed, level 3 of 5)', 'green'],
    ['passed its checks, but its answer was lost', [AUTO, PASSED], {}, `Fix ran by itself The checks after it passed. It is not recorded whether the fix started anything. Checked after it: ${CHECKED}`, ['The checks after the fix "Start the kiosk server" passed. It is not recorded whether the fix started anything.', 'Checks passed'], '(its checks passed, level 3 of 5)', ''],
    ['passed its checks, but its start was written down as failed', [JANE, [2, 'fix-done', { ok: false, message: 'connect ECONNRESET' }], PASSED], {}, 'Approved by jane The checks after it passed. It is not recorded whether the fix started anything.', ['The checks after the fix "Start the kiosk server" passed. It is not recorded whether the fix started anything.', 'Checks passed'], '(its checks passed, level 3 of 5)', ''],
    ['lost the answer of its start, and the wall page did not load after it', [AUTO, [3, 'fix-verified', { ...FAILED[2], service: true }]], {}, 'Fix ran by itself The checks after it failed. It is not recorded whether the fix started anything. The kiosk server answers, but the wall page or its data does not load from it.', [`The checks after the fix "Start the kiosk server" failed. The kiosk server answers, but the wall page or its data does not load from it.${NEEDS}`, ''], '(its checks failed)', 'red'],
    ['found the kiosk server running, and nothing checked it after that', [JANE, RUNNING], {}, 'Approved by jane Nothing was started: the kiosk server was already running. The incident closes once', ['The kiosk server was already running, so nothing was started. The next checks show whether the kiosk server works.', ''], 'Nothing was started, because the kiosk server was already running', ''],
    ['got the answer of a start that something else had begun', [AUTO, JOINED, PASSED], {}, `By itself, nothing started This fix started nothing itself: the kiosk server was already being started. Checked after it: ${CHECKED}`, [`The kiosk server was already being started: ${CHECKED}`, 'Checks passed'],
        ['No approval needed: the fix was due by itself This fix started nothing itself, because the kiosk server was already being started', 'Due by itself: start the kiosk server (it was already being started, this fix started nothing itself) 9:02 am The start answered'], ''],
    ['got that answer, and the checks after that failed', [AUTO, JOINED, FAILED], {}, 'By itself, nothing started This fix started nothing itself, and the checks after that failed. The kiosk server was already being started at 9:02 am.', [`The kiosk server was already being started, so this fix started nothing itself. The kiosk server did not answer every time.${NEEDS}`, ''], 'This fix started nothing itself', ''],
    ['shared a start that failed', [AUTO, [2, 'fix-done', { ok: false, message: 'Failed to start server', joined: true }]], {}, 'Fix ran by itself The start is recorded as failed. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. Failed to start server.', [`The fix "Start the kiosk server": the start is recorded as failed.${NEEDS}`, ''], 'Fix recorded as failed', 'red'],
    ['found it running, with the event of its beginning lost', [RUNNING, PASSED], {}, 'Nothing started Nothing was started: the kiosk server was already running.', [`The kiosk server was already running: ${CHECKED}`, 'Checks passed'],
        ['Who started the fix is not recorded Nothing was started, because', '9:02 am The start answered: Server is already running. Who started the fix is not recorded 9:03 am The checks after that passed'], ''],
    ['found it running, with a damaged event of its beginning', [[1, 'fix', {}], RUNNING], {}, 'Nothing started Nothing was started: the kiosk server was already running.', ['The kiosk server was already running, so nothing was started. The next checks show whether the kiosk server works.', ''],
        ['Who started the fix is not recorded Nothing was started, because', '9:01 am A fix was asked for (it was already running, nothing was started). Who started the fix is not recorded 9:02 am'], ''],
    ['has a check nobody can read', [JANE, STARTED, [3, 'fix-verified', {}]], {}, 'Approved by jane Fix ran. The fix &quot;Start the kiosk server&quot; finished at 9:02 am. The incident closes once the next checks see it working', ['The fix "Start the kiosk server" finished. The next checks show whether it worked.', 'Fixing'], '(no clear result is recorded)', ''],
    ['found the kiosk server running', [JANE, RUNNING, PASSED], {}, `Approved by jane Nothing was started: the kiosk server was already running. Checked after it: ${CHECKED}`, [`The kiosk server was already running: ${CHECKED}`, 'Checks passed'], 'Nothing was started, because the kiosk server was already running', ''],
    ['found it running and is still checking', [JANE, RUNNING], { checking: true }, 'Approved by jane The kiosk server was already running, so nothing was started. Checking that the kiosk server answers', [/^The kiosk server was already running, so nothing was started\. Checking that/, 'Checking'], 'Nothing was started', ''],
    ['found it running, but its checks failed', [JANE, RUNNING, FAILED], {}, 'Approved by jane Nothing was started, and the checks after that failed. The kiosk server was already running at 9:02 am. The kiosk server did not answer every time.',
        [`The kiosk server was already running, so nothing was started. The kiosk server did not answer every time.${NEEDS}`, ''], 'Nothing was started', ''],
    ['is a dry run with a lost answer', [[1, 'fix', { ...AUTO[2], dryRun: true }]], {}, 'Dry run Dry run: nothing was started.', WAITS, ['No fix was approved Dry run: nothing was started', '9:01 am Due by itself: start the kiosk server (dry run, nothing was started) 2 How it ended'], ''],
    ['is a test with a lost answer', [[1, 'fix', { ...JANE[2], test: true }]], TEST, 'Approved by jane Test: nothing was started.', [undefined, undefined], 'Approved by jane Test: nothing was started', ''],
    ['ran, and the incident is still open long after it', [JANE, STARTED, FAILED], { now: 40 }, 'Start the kiosk server Fixes need approval, so it waits for you. The incident is still open after the run at 9:02 am.', WAITS, 'The fix &quot;Start the kiosk server&quot; waits for approval', 'red'],
    ['ran before the incident came back', [JANE, STARTED, PASSED, QUIET, [30, 'reopened', {}]], { now: 32 }, 'Start the kiosk server Fixes need approval, so it waits for you. Approve and start', WAITS, 'No fix was approved since it came back The fix &quot;Start the kiosk server&quot; waits for approval', 'green']
]) {
    test(`an open incident whose fix ${name}`, async () => {
        routes.engine.fixer = { isRunning: () => false, isVerifying: () => !!more.checking };
        const said = await shown(events, { now: 5, closed: null, ...more });
        assert.equal(said.fix.slice(0, fix.length), fix);
        assert.equal(said.stale, said.fix);
        assert.ok(said.fix.startsWith(said.early.replace(/ (Try again|Approve and start)$/, '')), said.early);
        assert.equal(said.box, /failed|no clear result/.test(fix) ? 'bad' : /is running|Checking that|Fixes need approval|othing was started: the|started nothing itself|It is not recorded/.test(fix) ? '' : 'done');
        // the small line over the block says what the block is about, so a fix that waits is the only next step
        assert.equal(said.topic, /is running|Checking that/.test(fix) ? 'Being fixed' : /Fixes need approval/.test(fix) ? 'Your next step' : 'What happened');
        assert.equal(said.band[1], band[1]);
        if (band[0] instanceof RegExp) assert.match(said.band[0], band[0]);
        else assert.equal(said.band[0], band[0]);
        for (const words of [].concat(inFile)) assert.ok(said.file.includes(words), said.file);
        assert.equal(said.dot, dot);
        assert.equal(said.title, 'Still open');
        if (events.length === 1 && !events[0][2].dryRun && !more.fingerprint) assert.equal(said.ran, false, 'a fix that is still being started did not run yet, so the filter Fixes leaves it out');
        if (!/is running|Checking that|Fixes need approval/.test(fix)) { // reads the same when Offer fixes is switched off after it, only the band then has no fix to offer after a dry run
            const off = await shown(events, { now: 5, closed: null, conf: { offerFixes: false }, ...more });
            assert.deepEqual([off.fix.slice(0, fix.length), /Failed to start/.test(off.fix), /^Dry run/.test(fix) ? said.band : off.band, off.box, off.dot], [fix, /Failed to start/.test(fix), said.band, said.box, dot]);
        }
        assert.doesNotMatch(Object.values(said).join(' '), /did not help|did not work|did not bring|still does not answer/);
    });
}

test('a dry run says that the fix still waits, and the minutes until an incident closes follow the settings, also before its story is read', async () => {
    const dry = [[1, 'fix', { ...AUTO[2], dryRun: true }]], text = 'Dry run Dry run: nothing was started. This PC only writes down what it would run by itself.';
    assert.equal((await shown(dry, { now: 5, closed: null })).fix, text + ' Fixes need approval, so it waits for you. Approve and start');
    assert.equal((await shown(dry, { now: 5, closed: null, conf: { offerFixes: false } })).fix, text);
    const said = await shown([JANE, STARTED, PASSED], { now: 5, closed: null, conf: { clearAfterMinutes: 20 } });
    for (const words of [said.fix, said.early]) assert.ok(words.includes('usually within 25 minutes.'), words);
});

test('a fix that ran and may run by itself: the incident is still open, and what ran is not called useless', async () => {
    const before = process.env.KIOSK_AUTOMATION, conf = (mode) => ({ fixes: { 'start-kiosk': mode }, fixDelayMinutes: 30 });
    process.env.KIOSK_AUTOMATION = 'on';
    try {
        const again = [AUTO, STARTED, PASSED].map(([minute, ...event]) => [minute + 15, ...event]);
        const { fix, file } = await shown([AUTO, STARTED, PASSED, ...again, [31, 'fix-stopped', { fix: 'start-kiosk', tries: 2 }]], { now: 40, closed: null, conf: conf('auto') });
        assert.ok(file.includes('9:31 am Stopped trying to start the kiosk server by itself after 2 tries, because the incident was still open. A System Admin has to take over. 2 How it ended'), file);
        assert.match(fix, /^Start the kiosk server It ran by itself 2 times and the incident is still open, so it waits for a System Admin now\. Approve and start/);
        assert.match((await shown([JANE, STARTED, FAILED], { now: 20, closed: null, conf: conf('delayed') })).fix, /^Start the kiosk server If nobody approves it, it runs by itself not before 9:30 am\. The incident is still open after the run at 9:02 am\. At most 2 runs/);
    } finally {
        if (before === undefined) delete process.env.KIOSK_AUTOMATION;
        else process.env.KIOSK_AUTOMATION = before;
    }
});

test('a database outage that came back is timed from then, and one whose end nobody saw gets no length and no end time', async () => {
    const db = () => {
        const store = memoryStore(), engine = createEngine({ store, now: () => new Date(START), load: async () => ({}), settings: () => ({ enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10 }) });
        return { store, outage: (since, until, endKnown = true) => engine.recordOutage({ since: Date.parse(at(since)), until: Date.parse(at(until)), lastFailedAt: Date.parse(at(until - (endKnown ? 1 : 0))), failures: 4, endKnown }) };
    };
    const { store, outage } = db(), id = await outage(0, 45);
    const once = await onPage(store, id, 50);
    assert.deepEqual([once.title, once.sentence], ['Working again after 45 min', 'The database answered again, so the incident closed by itself. No fix was run.']);
    assert.equal(await outage(55, 59), id);
    const again = await onPage(store, id, 60);
    for (const text of [again.title, again.file, again.feed, again.tip, again.band]) assert.ok(text.includes('orking again 4 min after it went down again'), text);
    // down from 9:03, the last check that failed at 10:02, then the PC was off: the database answered again hours later
    const off = db(), dark = await onPage(off.store, await off.outage(3, 62, false), 800);
    assert.deepEqual([dark.title, dark.sentence], ['Closed, end time not known', 'The last failed check on record was at 10:02 am. The database answered again later, and when is not known. No fix was run.']);
    assert.ok(dark.file.includes('10:02 am The last failed check on record. When the database answered again is not known 2 How it ended'), dark.file);
    assert.ok(dark.panel.includes('Last failed check at 10:02 am.'), dark.panel);
    for (const text of [dark.file, dark.feed, dark.tip, dark.band]) assert.match(text, /losed, end time not known\./);
    assert.doesNotMatch([dark.file, dark.feed, dark.tip, dark.band, dark.panel].join(' '), /Working again|59 min|so the incident closed|Closed at/);
    assert.ok((await shown([QUIET], { evidence: { endKnown: false } })).panel.includes('Closed at 9:20 am.'), 'another closing of such an incident has a known time');
    // only the outage whose end nobody saw is told that way
    assert.equal(await outage(63, 70, false), id);
    assert.ok((await onPage(store, id, 800)).file.includes('9:59 am The database answered again, so the incident closed 10:03 am Found it again 10:10 am The last failed check on record.'));
});

test('the number of an open incident is told as the worst one so far, because a lower reading after it is not kept', async () => {
    const said = async (metric, name, values, detector, more) => {
        const store = memoryStore();
        let minute = 0;
        const detect = () => ({ anomalies: [{ fingerprint: `${detector}:high:${metric}`, detector, kind: 'high', subject: metric, severity: 'warn', title: `${name} high`, explanation: '', evidence: { metric, value: values[minute], unit: '%', ...more } }], detectors: {} });
        const engine = createEngine({ store, detect, now: () => new Date(Date.parse(at(minute))), load: async () => ({}), settings: () => ({ enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10 }) });
        for (; minute < values.length; minute++) await engine.tick();
        const [row] = await store.list({});
        return [row.evidence.most || row.evidence.value, (await onPage(store, row.id, values.length)).panel]; // most: the disk, whose other numbers are the ones of now
    };
    for (const [metric, name, detector, more, words] of [
        ['memory', 'Memory', 'spike', { baseline: 40 }, 'Flagged: worst memory so far 86 %, usually 40 %'],
        ['cpu', 'CPU', 'timeOfDay', { baseline: 12 }, 'Flagged: worst CPU so far 86 %, usually at this hour 12 %'],
        ['disk', 'Disk', 'drift', { slopePerHour: 2 }, 'Flagged: worst disk so far 86 %, rose 2 % an hour']
    ]) {
        const [kept, panel] = await said(metric, name, [80, 86, 51], detector, more); // 51 % is the newest reading
        assert.equal(kept, 86);
        assert.ok(panel.includes(words), panel);
    }
    const closed = await shown([QUIET], { fingerprint: 'spike:high:memory', detector: 'spike', kind: 'high', subject: 'memory', title: 'Memory high', evidence: { metric: 'memory', value: 86, unit: '%', baseline: 40 } });
    assert.ok(closed.panel.includes('Flagged: memory 86 %, usually 40 %'), closed.panel);
});

test('one outage has one length on every place of the page, the one of its title', async () => {
    for (const [from, seconds, title, words, more] of [
        [46, 139, 'Database down for 3 minutes', '3 min'], // 9:00:46 to 9:03:05, and the page shows 9:00 and 9:03
        [46, 86, 'Database down for 2 minutes', '2 min'],
        [5, 60, 'Database down for 1 minute', '1 min'],
        [5, 41, 'Database down for less than a minute', 'less than a minute'],
        [5, 600, 'Database down for about 10 minutes', 'about 10 min', { about: true }],
        [0, 9600, 'Database not answering for 2 hours 40 minutes', '2 h 40 min', { timedOut: 3 }]
    ]) {
        const store = memoryStore(), engine = createEngine({ store, now: () => new Date(START), load: async () => ({}), settings: () => ({ enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10 }) });
        const outage = (start, more) => engine.recordOutage({ since: start, until: start + seconds * 1000, lastFailedAt: start + seconds * 1000 - 3000, failures: 4, ...more });
        const start = Date.parse(at(0)) + from * 1000, id = await outage(start, more), once = await onPage(store, id, 400);
        assert.deepEqual([(await store.get(id)).title, once.title], [title, `Working again after ${words}`]);
        assert.ok(once.panel.includes(`did not answer for ${words}, until`), once.panel);
        // it went down again a while later
        await outage(start + Math.ceil(seconds / 60 + 10) * 60000, more);
        assert.equal((await onPage(store, id, 400)).title, `Working again ${words} after it went down again`);
    }
    // a length in the title of another fault is how long it already was when it was found
    assert.match((await shown([QUIET], { title: 'Tablet lobby offline for 5 minutes' })).title, / after 20 min$/);
});

test('a database outage with a pause of the checks in the middle never says that the database answered in that pause', async () => {
    // one failed check a minute from 9:03, the PC asleep from 9:12 to 9:20, and the database back at 9:35: two parts are saved then
    const outage = (written, since, until, endKnown = true) => ({ written, record: { since: Date.parse(at(since)), until: Date.parse(at(until)), lastFailedAt: Date.parse(at(until - (endKnown ? 1 : 0))), failures: 9, endKnown } });
    const saved = async (parts, store = memoryStore()) => {
        let clock = 0, id = null;
        const engine = createEngine({ store, now: () => new Date(Date.parse(at(clock))), load: async () => ({}), settings: () => ({ enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10 }) });
        for (const { written, record } of parts) { clock = written; id = await engine.recordOutage(record); }
        return [await onPage(store, id, 60), (await store.events(id)).map((e) => e.detail)];
    };
    const PAUSE = 'The first failed check was at 9:03 am. After 9:12 am the checks paused, and at 9:20 am the database still did not answer. ';
    const [said] = await saved([outage(35, 3, 12, false), outage(35, 20, 35)]);
    assert.deepEqual([said.title, said.sentence], ['Working again at 9:35 am', PAUSE + 'It answered again at 9:35 am, so the incident closed by itself. No fix was run.']);
    assert.ok(said.file.includes('9:12 am The last failed check on record. The checks paused after it 9:20 am The checks went on, and the database still did not answer 9:35 am The database answered again, so the incident closed 2 How it ended'), said.file);
    assert.ok(said.panel.includes('Flagged: database did not answer at 9:03 am, and answered again at 9:35 am'), said.panel);
    for (const text of [said.file, said.feed, said.tip, said.band]) assert.ok(text.includes('orking again at 9:35 am.'), text);
    assert.doesNotMatch([said.file, said.feed, said.tip, said.band, said.panel].join(' '), /went down again|came back|15 min|did not answer for/);
    assert.ok(said.feed.startsWith('Database down until 9:35 am'), said.feed);
    // the second part went on after it was saved, and comes again with a later end
    const [longer] = await saved([outage(35, 3, 12, false), outage(35, 20, 35), outage(50, 20, 50)]);
    assert.deepEqual([longer.title, longer.sentence], ['Working again at 9:50 am', PAUSE + 'It answered again at 9:50 am, so the incident closed by itself. No fix was run.']);
    // the end after a second pause was not seen either
    const [twice] = await saved([outage(60, 3, 12, false), outage(60, 20, 30, false), outage(60, 38, 45, false)]);
    assert.deepEqual([twice.title, twice.sentence], ['Closed, end time not known', 'The first failed check was at 9:03 am. The checks paused 2 times after that, and each time they went on the database still did not answer. The last failed check on record was at 9:45 am. The database answered again later, and when is not known. No fix was run.']);
    // an outage after that, which no pause belongs to
    const [third] = await saved([outage(35, 3, 12, false), outage(35, 20, 35), outage(60, 50, 60)]);
    assert.deepEqual([third.title, third.sentence], ['Working again 10 min after it went down again', 'The database answered again, so the incident closed by itself. No fix was run.']);
    // the first check that failed again came when the database had answered (the first part was saved then), or it is the last failed check itself: no pause is told
    for (const parts of [[outage(20, 3, 12, false), outage(35, 20, 35)], [outage(35, 3, 12, false), outage(35, 12, 35)]]) assert.doesNotMatch((await saved(parts))[0].sentence, /paused|still did not answer/);
    // the PC woke up at 9:20 and the database answered then, so the outage from 9:25 is another one
    const [other] = await saved([outage(20, 3, 12, false), outage(40, 25, 40)]);
    assert.deepEqual([other.title, other.sentence], ['Working again 15 min after it went down again', 'The database answered again, so the incident closed by itself. No fix was run.']);
    assert.ok(other.panel.includes('Flagged: database did not answer for 15 min, until 9:40 am'), other.panel);
    assert.ok(other.file.includes('9:12 am The last failed check on record. When the database answered again is not known 9:25 am Found it again 9:40 am The database answered'), other.file);
    // the database went away while the first part was written at 9:20: its row was saved then, and its history when it came back
    const store = memoryStore(), add = store.addEvent;
    store.addEvent = async () => { throw new Error('Connection lost'); };
    await assert.rejects(saved([outage(20, 3, 12, false)], store), /Connection lost/);
    store.addEvent = add;
    assert.equal((await saved([outage(40, 3, 12, false), outage(40, 25, 40)], store))[0].title, 'Working again 15 min after it went down again');
    // saved before the marks were written
    const old = memoryStore(), write = old.addEvent;
    old.addEvent = (id, type, { endKnown, answeredBy, stillDown, ...detail }, when) => write(id, type, detail, when);
    assert.equal((await saved([outage(35, 3, 12, false), outage(35, 20, 35)], old))[0].title, 'Working again 15 min after it went down again');
});

test('no place calls the last failed check of a database outage its end, also when its closing is not recorded', async () => {
    const OUTAGE = { fingerprint: 'services:down:database', subject: 'database', title: 'Database down (last failed check 10:02 am)', opened_at: at(3), last_seen_at: at(62), closed: 62, now: 700, evidence: { since: at(3), until: at(62), runs: 60, endKnown: false } };
    const CLOSED = [62, 'resolved', { auto: true, reason: 'database-back', endKnown: false }];
    for (const events of [[[3, 'opened', { past: true }], CLOSED], [[3, 'opened', { past: true }]]]) {
        const said = await shown(events, OUTAGE);
        assert.deepEqual([said.title, said.last, said.stop], ['Closed, end time not known', 'when it ended is not known', '5 minutes after the last failed check. ']);
        assert.ok(said.panel.includes('Last failed check at 10:02 am.') && said.panel.includes('Flagged: database did not answer, 60 failed checks in a row, the last at 10:02 am'), said.panel);
        assert.ok(said.part.includes('Last fault: Database down (last failed check 10:02 am), last failed check 10:02 am, when it ended is not known.'), said.part);
        assert.doesNotMatch(Object.values(said).join(' '), /Closed (at|after)|incident closed|59 min|not recorded/);
    }
    // an admin or a quiet alarm closed it, so the closing time is a real one
    const jane = await shown([[62, 'resolved', { by: 'jane' }]], { ...OUTAGE, resolved_by: 'jane' });
    assert.deepEqual([jane.last, jane.stop], ['closed by jane', '5 minutes after the incident closed. ']);
    // the playback of an earlier closing of this incident, which the row says nothing about
    const page = await shown([CLOSED], { ...OUTAGE, resolved_at: at(63) });
    assert.equal(page.stop, '5 minutes after the last failed check. ');
    assert.equal(page.stops, '5 minutes after the closing time on record. '.repeat(2));
    const kiosk = await shown([QUIET], {});
    assert.equal(kiosk.stops, '5 minutes after the incident closed. 5 minutes after the closing time on record. ', 'only an outage of the database can close at its last failed check');
    const once = await shown([CLOSED], { ...OUTAGE, evidence: { ...OUTAGE.evidence, runs: 1 } });
    assert.ok(once.panel.includes('Flagged: database did not answer, one failed check at 10:02 am'), once.panel);
    const play = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8');
    assert.ok(play.includes("stop === 'after' ? miStopAfter(p.pin)") && !play.includes('minutes after the incident closed'), 'the playback asks for these words');
});

test('what visitors prove after an outage whose end nobody saw is only that the database answered by then', async () => {
    const impact = require('../../backend/features/maintenance/impact');
    // down from 9:03, the last failed check at 10:02, then the PC was off. rows: [came in, saved], a walk: [passed, its save test, its database step]
    const file = async (rows, walks, now = 600, endKnown = false) => {
        const store = memoryStore(), engine = createEngine({ store, now: () => new Date(Date.parse(at(540))), load: async () => ({}), settings: () => ({ enabled: true, cooldownMinutes: 30 }) });
        const id = await engine.recordOutage({ since: Date.parse(at(3)), until: Date.parse(at(62)), lastFailedAt: Date.parse(at(62)), failures: 60, endKnown });
        const data = { walks: walks.map(([t, tested, db = 'ok']) => ({ t: Date.parse(at(t)), state: 'ok', steps: [{ key: 'kiosk', state: 'ok' }, { key: 'db', state: db }, ...(tested === null ? [] : [{ key: 'save', state: 'ok', testedAt: at(tested) }])] })), snaps: [], health: [], incidents: [], journeysCut: null, saved: { rows: [], cut: null },
            journeys: rows.map(([t, saved]) => ({ t: Date.parse(at(t)), outcome: 'saved', feedback_id: 1, server: 'main', email_state: 'sent', committed_at: saved ? at(saved) : null })) };
        const receipt = await impact.forIncident(await store.get(id), { load: async () => data, oldest: async () => START - 5 * 86400000, events: store.events, tracing: () => true, snapEvery: () => 300000, now: Date.parse(at(now)), timing: null });
        const clock = Date.now;
        Date.now = () => Date.parse(at(now));
        try {
            const card = await routes.card(store, id);
            const said = incidentPage(Date.now()).show((await routes.list(store))[0], { ...card, file: { to: card.started, impact: receipt, changes: [], reading: null } }).file;
            return said.slice(said.indexOf('Proof from visitors'), said.indexOf(' 3 What visitors met'));
        } finally { Date.now = clock; }
    };
    assert.equal(await file([[99, 100]], []), 'Proof from visitors A visitor sign off was saved at 10:40 am, so the database answered again by then. No passed visitor path check is recorded in the hour after the last failed check (10:02 am).');
    assert.equal(await file([[99, null]], [[105, 40]]), 'Proof from visitors A visitor sign off that came in at 10:39 am was saved, so the database answered again. The visitor path check passed at 10:45 am, so the database answered again by then.');
    for (const tested of [null, 40]) assert.equal(await file([], [[105, tested, 'unknown']]), await file([], []), 'a check that did not reach the database proves nothing, also with a save test from before the last failed check');
    assert.ok((await file([], [[105, 104, 'unknown']])).includes('passed at 10:45 am'), 'its own save test reached the database');
    assert.equal(await file([], []), 'Proof from visitors The records show no saved visitor sign off in the hour after the last failed check (10:02 am). No passed visitor path check is recorded in the hour after the last failed check (10:02 am). When the database answered again is not known.');
    assert.equal(await file([], [], 82), 'Proof from visitors The records show no saved visitor sign off in the 20 min after the last failed check (10:02 am) so far. No passed visitor path check is recorded in the 20 min after the last failed check (10:02 am) so far. When the database answered again is not known.');
    // the same incident came back at 11:10 and its alarm went quiet, so its closing at 11:30 is a real end although the row still tells about the old one
    const row = { id: 1, detector: 'services', kind: 'down', subject: 'database', status: 'resolved', resolved_by: 'auto', opened_at: at(3), last_seen_at: at(140), resolved_at: at(150), evidence: { endKnown: false } };
    const events = [[1, 3, 'opened', {}], [2, 62, 'resolved', { auto: true, reason: 'database-back' }], [3, 130, 'reopened', {}], [4, 150, 'resolved', { auto: true }], [5, 151, 'email', {}]].map(([id, minute, type, detail]) => ({ id, at: at(minute), type, detail }));
    const known = async (told) => (await impact.forIncident(row, { load: async () => ({ walks: [], snaps: [], health: [], incidents: [], journeysCut: null, journeys: [] }), oldest: async () => START - 5 * 86400000, events: async () => told, tracing: () => true, snapEvery: () => 300000, now: Date.parse(at(600)), timing: null })).after.endKnown;
    assert.deepEqual([await known(events), await known([...events].reverse()), await known([])], [undefined, undefined, false]);
    // an end that a check saw keeps its words
    assert.match(await file([[99, 100]], [], 600, true), /^Proof from visitors The first visitor sign off was saved 38 min after it ended \(10:40 am\), and the thank you email was sent\./);
});

test('the list with every incident is not headed "by itself", because it also has the ones a person closed', async () => {
    const jane = await shown([[20, 'resolved', { by: 'jane' }]], { resolved_by: 'jane' });
    assert.equal(jane.feed, 'Kiosk server down. Closed by jane after 20 min.');
    const read = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', name), 'utf8');
    const heading = read('js/maintenance.js').match(/class="mt-feed-top"><h3>([^<]+)</)[1];
    assert.deepEqual([heading, read('admin.html').match(/id="mt-feed" aria-label="([^"]+)"/)[1]], ['Recent activity', 'Recent activity']);
});

test('a restart by startAll.js counts in the week only when the admin server kept running after it', async () => {
    for (const [held, week, dot] of [[true, '1 problem closed after an automatic fix or restart.', 'green'], [false, '', 'red']]) {
        const said = await shown([[1, 'resolved', { auto: true, reason: 'starter-restart' }]], { fingerprint: 'services:restarted:server', kind: 'restarted', subject: 'server', evidence: { held, seconds: 20 }, closed: 1 });
        assert.deepEqual([said.week, said.dot, said.last], [week, dot, held ? 'the restart worked' : 'not counted as fixed']);
    }
});
// <Jun Kai end>
