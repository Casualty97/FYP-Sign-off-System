// Owner: Role 3, Jun Kai.
// Unit tests for the faults of the visitor path check (backend/features/maintenance/detector.js), the rules behind the
// 'path' detector of the anomaly detection. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectPath, STREAK, SPAN } = require('../../backend/features/maintenance/detector');
const { MISSING_TABLE } = require('../../backend/features/maintenance/probes');
const { PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck');

const NOW = Date.parse('2026-12-05T06:40:00Z'); // 2:40 pm in Singapore
const SECOND = 1000;
const SUMMARY = { ok: 'fine', down: 'No answer: ECONNREFUSED', warn: 'The feedback form has no questions to show', skipped: 'Not checked: needs the database' };

// one run secondsAgo before NOW; states: { start, db, questions, mail }, ok when left out
function run(secondsAgo, states = {}, summaries = {}, trigger = 'timer') {
    return {
        at: new Date(NOW - secondsAgo * SECOND).toISOString(),
        trigger,
        steps: ['start', 'db', 'questions', 'mail'].map((key) => {
            const state = states[key] || 'ok';
            return { key, state, summary: summaries[key] || SUMMARY[state] };
        })
    };
}
const pathOf = (runs, intervalSeconds = 300) => ({ runs, intervalSeconds, lastRunAt: runs.length ? runs[runs.length - 1].at : null });
const detect = (runs, extra = {}) => detectPath({ path: pathOf(runs), now: NOW, sensitivity: 3, ...extra });
const prints = (result) => result.findings.map((f) => `path:fault:${f.step}`);
const healthRun = (status) => ({ at: new Date(NOW).toISOString(), results: [{ key: 'kiosk', status: 'ok' }, { key: 'database', status, latencyMs: 3, summary: 'x' }] });

test('no runs, a check that stopped running and a single run all hold the open path incidents', () => {
    for (const empty of [detectPath(), detectPath({ path: null, now: NOW }), detectPath({ path: { runs: 'nope' }, now: NOW }), detect([])]) {
        assert.deepEqual(empty, { findings: [], state: 'no-data', note: 'No visitor path check runs yet', held: ['path:'] });
    }
    // 3 intervals of 5 minutes plus 30 s
    const stale = detect([run(1000, { start: 'down' }), run(931, { start: 'down' })]);
    assert.equal(stale.state, 'no-data');
    assert.match(stale.note, /has not run lately \(last at 2:24 pm\)/);
    assert.deepEqual(stale.held, ['path:']);
    assert.deepEqual(stale.findings, []);
    assert.equal(detect([run(1000, { start: 'down' }), run(929, { start: 'down' })]).state, 'ok', 'still fresh 929 s after the last run');

    const learning = detect([run(0, { start: 'down' })]);
    assert.equal(learning.state, 'learning');
    assert.equal(learning.note, 'Needs 2 visitor path check runs (has 1)');
    assert.deepEqual(learning.held, ['path:']);
});

test('two failed runs at least 60 s apart raise; two runs 10 s apart or an ok run between them do not', () => {
    const r = detect([run(60, { start: 'down' }), run(0, { start: 'down' }, {}, 'button')]);
    assert.equal(r.state, 'ok');
    assert.deepEqual(r.held, []);
    assert.equal(r.findings.length, 1, 'a timer run and a Check now run both count');
    const [f] = r.findings;
    assert.equal(f.step, 'start');
    assert.equal(f.severity, 'critical');
    assert.equal(f.title, 'Kiosk start screen not loading (2 checks in a row)');
    assert.match(f.explanation, /2 times in a row since 2:39 pm \(Singapore time\)/);
    assert.match(f.explanation, /Last answer: No answer: ECONNREFUSED/);
    assert.deepEqual(f.evidence, { step: 'start', state: 'down', runs: 2, value: 2, unit: 'checks in a row', since: new Date(NOW - 60 * SECOND).toISOString(), summary: 'No answer: ECONNREFUSED' });

    assert.deepEqual(detect([run(10, { start: 'down' }), run(0, { start: 'down' })]).findings, []);
    assert.deepEqual(detect([run(120, { start: 'down' }), run(60), run(0, { start: 'down' })]).findings, []);
    // the start screen's certificate warning only breaks a streak
    assert.deepEqual(detect([run(120, { start: 'warn' }), run(0, { start: 'warn' })]).findings, []);

    const long = 'x'.repeat(300);
    const cut = detect([run(60, { start: 'down' }, { start: long }), run(0, { start: 'down' }, { start: long })]).findings[0];
    assert.equal(cut.evidence.summary.length, 140);
    assert.ok(cut.evidence.summary.endsWith('...'));
});

test('a newest run that failed after a good one is no alarm, but the fault of an open incident is not over', () => {
    const again = detect([run(660, { questions: 'down' }), run(360), run(60, { questions: 'down' })]);
    assert.deepEqual([prints(again), again.still, again.held], [[], ['path:fault:questions'], []]);
    // it passed: nothing keeps the incident open. Two in a row: that is the alarm itself
    assert.deepEqual(detect([run(360, { questions: 'down' }), run(60)]).still, []);
    const alarm = detect([run(360, { questions: 'down' }), run(60, { questions: 'down' })]);
    assert.deepEqual([prints(alarm), alarm.still], [['path:fault:questions'], []]);
    // a warning of its own counts too, and a mail login that fails never opens an incident here
    assert.deepEqual(detect([run(360), run(60, { questions: 'warn', mail: 'warn' })]).still, ['path:fault:questions']);
    // the database is left to the health check while that one finds it down, so nothing is said about it here
    const left = detect([run(360), run(60, { db: 'down' })], { health: [healthRun('down')] });
    assert.deepEqual([left.still, left.unread], [[], ['path:fault:db']]);
});

test('a skipped run in the middle neither breaks nor lengthens a streak', () => {
    const across = detect([run(120, { questions: 'down' }), run(60, { questions: 'skipped' }), run(0, { questions: 'down' })]);
    assert.deepEqual(prints(across), ['path:fault:questions']);
    assert.equal(across.findings[0].evidence.runs, 2, 'the skipped run is not counted');

    const short = detect([run(100, { questions: 'skipped' }), run(40, { questions: 'down' }), run(0, { questions: 'down' })]);
    assert.deepEqual(short.findings, [], 'the span runs from the first to the last real run: 40 s');
});

test('a skipped latest run holds the questions incident instead of raising or closing it', () => {
    const held = detect([run(120, { questions: 'down' }), run(60, { questions: 'down' }), run(0, { db: 'down', questions: 'skipped' })]);
    assert.deepEqual(held.findings, []);
    assert.deepEqual(held.held, ['path:fault:questions']);
    assert.deepEqual(detect([run(60), run(0, { questions: 'skipped' })]).held, [], 'nothing to hold after a good run');
});

test('empty questions are one warning that turns critical under the same fingerprint', () => {
    const warn = detect([run(60, { questions: 'warn' }), run(0, { questions: 'warn' })]);
    assert.deepEqual(prints(warn), ['path:fault:questions']);
    assert.equal(warn.findings[0].severity, 'warn');
    assert.equal(warn.findings[0].title, 'Feedback questions not showing (2 checks in a row)');

    const mixed = detect([run(120, { questions: 'warn' }), run(60, { questions: 'warn' }), run(0, { questions: 'down' })]);
    assert.equal(mixed.findings[0].severity, 'warn', 'one failed run after the warnings is not critical yet');
    assert.equal(mixed.findings[0].evidence.runs, 3);

    const worse = detect([run(180, { questions: 'warn' }), run(120, { questions: 'warn' }), run(60, { questions: 'down' }), run(0, { questions: 'down' })]);
    assert.deepEqual(prints(worse), ['path:fault:questions']);
    assert.equal(worse.findings[0].severity, 'critical');
    assert.equal(worse.findings[0].title, 'Feedback questions not loading (2 checks in a row)');
});

test('a certificate warning says nothing about the questions: it opens no incident and keeps an open one', () => {
    const CERT = { questions: "The server's own certificate failed the check (CERT_HAS_EXPIRED)" };
    const cert = (ago) => run(ago, { questions: 'warn' }, CERT);
    for (const sensitivity of [1, 2, 3, 4, 5]) {
        const only = detect([cert(240), cert(180), cert(120), cert(60), cert(0)], { sensitivity });
        assert.deepEqual(only.findings, [], `sensitivity ${sensitivity}`);
        assert.deepEqual(only.held, ['path:fault:questions']);
    }
    // nor does it count with the runs that really found no questions or got no answer
    assert.deepEqual(detect([cert(120), cert(60), run(0, { questions: 'warn' })]).findings, []);
    assert.deepEqual(detect([cert(120), cert(60), run(0, { questions: 'down' })]).findings, []);
    const later = detect([run(180, { questions: 'warn' }), run(120, { questions: 'warn' }), cert(60), run(0, { questions: 'skipped' })]);
    assert.deepEqual([later.findings, later.held], [[], ['path:fault:questions']]);
    assert.deepEqual(detect([cert(60), run(0)]).held, [], 'a good run lets it end');
});

test('the database step stays quiet while the health check already reports the database down', () => {
    const runs = [run(60, { db: 'down', questions: 'skipped' }), run(0, { db: 'down', questions: 'skipped' })];
    assert.deepEqual(detect(runs, { health: [healthRun('down')] }).findings, []);
    assert.deepEqual(detect(runs, { health: { runs: [healthRun('ok'), healthRun('down')] } }).findings, [], 'the latest health run decides');
    const mailOnly = { at: new Date(NOW).toISOString(), results: [{ key: 'email', status: 'ok' }] };
    assert.deepEqual(detect(runs, { health: [healthRun('down'), mailOnly] }).findings, [], 'a newer run without a database result changes nothing');
    const raised = detect(runs, { health: [healthRun('ok')] });
    assert.deepEqual(prints(raised), ['path:fault:db']);
    assert.equal(raised.findings[0].severity, 'critical');
    assert.equal(raised.findings[0].title, 'Feedback may not be saved (2 checks in a row)');
    assert.deepEqual(prints(detect(runs)), ['path:fault:db'], 'no health runs: the database step decides alone');
});

test('a missing check table is a warning that says to run the migration', () => {
    const missing = detect([run(60, { db: 'warn' }, { db: MISSING_TABLE }), run(0, { db: 'warn' }, { db: MISSING_TABLE })]);
    assert.deepEqual(prints(missing), ['path:fault:db']);
    assert.equal(missing.findings[0].severity, 'warn');
    assert.equal(missing.findings[0].title, 'Database table missing: run npm run db:migrate (2 checks in a row)');
    assert.match(missing.findings[0].explanation, /Run npm run db:migrate/);
    assert.deepEqual(detect([run(60, { db: 'warn' }, { db: 'odd' }), run(0, { db: 'warn' }, { db: 'odd' })]).findings, []);
});

test('photos that cannot be saved are a warning of their own with the reason, and any other warning of that step opens nothing', () => {
    const save = (ago, state, summary, photo) => { const r = run(ago); r.steps.push({ key: 'save', state, summary, detail: photo ? { photo } : null }); return r; };
    const photos = detect([save(60, 'warn', PHOTO_FAILED, 'EPERM'), save(0, 'warn', PHOTO_FAILED, 'ENOSPC')]);
    assert.deepEqual(prints(photos), ['path:fault:save']);
    const { severity, title, explanation } = photos.findings[0];
    assert.deepEqual([severity, title], ['warn', 'Photos cannot be saved (2 checks in a row)']);
    assert.ok(explanation.endsWith('Without a photo it works. Last answer: A photo could not be saved (ENOSPC)'), explanation);
    const refused = 'The settings turn down a sign off: Name is required';
    assert.deepEqual(detect([save(60, 'warn', refused), save(0, 'warn', refused)]).findings, []);
    // that answer does not show either that the photos work again
    assert.deepEqual(detect([save(120, 'warn', PHOTO_FAILED, 'EPERM'), save(60, 'warn', PHOTO_FAILED, 'EPERM'), save(0, 'warn', refused)]).held, ['path:fault:save']);
    // a sign off that cannot be saved at all is worse, and tells no reason of the photos
    const worse = detect([save(60, 'down', 'A sign off could not be saved: x'), save(0, 'down', 'A sign off could not be saved: x')]).findings[0];
    assert.equal(worse.severity, 'critical');
    assert.ok(worse.explanation.endsWith('Last answer: A sign off could not be saved: x'), worse.explanation);
});

test('mail never raises, however long it fails', () => {
    const runs = [600, 480, 360, 240, 120, 0].map((ago, i) => run(ago, { mail: i % 2 ? 'down' : 'warn' }));
    assert.deepEqual(detect(runs).findings, []);
    assert.deepEqual(detect([600, 300, 0].map((ago) => run(ago, { mail: 'down' })), { sensitivity: 5 }).findings, []);
});

test('sensitivity changes only how many runs and how long: very low needs 4 runs over 3 minutes', () => {
    assert.deepEqual(STREAK, { 1: 4, 2: 3, 3: 2, 4: 2, 5: 1 });
    assert.deepEqual(SPAN, { 1: 180, 2: 120, 3: 60, 4: 0, 5: 0 });
    const four = [run(180, { start: 'down' }), run(120, { start: 'down' }), run(60, { start: 'down' }), run(0, { start: 'down' })];
    assert.deepEqual(prints(detect(four, { sensitivity: 1 })), ['path:fault:start']);
    assert.deepEqual(detect(four.slice(1), { sensitivity: 1 }).findings, [], '3 runs are not enough at very low');
    const quick = [run(10, { start: 'down' }), run(0, { start: 'down' })];
    assert.deepEqual(detect(quick, { sensitivity: undefined }).findings, [], 'the default is normal: a Check again 10 s later is not enough');
    assert.deepEqual(prints(detect(quick, { sensitivity: 4 })), ['path:fault:start'], 'high: a Check again right after confirms it');
    for (const f of detect(four, { sensitivity: 1 }).findings) assert.ok(f.title.length <= 80);
});

test('very high alarms at the first failed run, and says 1 failed check instead of a count', () => {
    const runs = [run(300), run(0, { db: 'down' })];
    assert.deepEqual(detect(runs, { sensitivity: 4 }).findings, [], 'high still needs a second run');
    const [f] = detect(runs, { sensitivity: 5 }).findings;
    assert.equal(f.title, 'Feedback may not be saved (1 failed check)');
    assert.match(f.explanation, /failed the visitor path check at \d\d?:\d\d [ap]m \(Singapore time\)/);
    assert.equal(f.evidence.unit, 'failed check');
    assert.deepEqual(detect([run(0, { db: 'down' })], { sensitivity: 5 }).findings, [], 'one run in memory is still learning');
});
test('the database step goes by the health run from the time of the path run, not by the newest one', () => {
    const runs = [run(60, { db: 'down', questions: 'skipped' }), run(0, { db: 'down', questions: 'skipped' })];
    const healthAt = (secondsAgo, status) => ({ ...healthRun(status), at: new Date(NOW - secondsAgo * SECOND).toISOString() });
    const later = { now: NOW + 240 * SECOND };
    assert.deepEqual(detect(runs, { ...later, health: [healthAt(120, 'down'), healthAt(-180, 'ok')] }).findings, [], 'the database came back after these path runs');
    assert.deepEqual(detect(runs, { health: [healthAt(-30, 'down')] }).findings, [], 'a health run half a minute later saw the same database');
    assert.deepEqual(prints(detect(runs, { health: [healthAt(20 * 60, 'down')] })), ['path:fault:db'], '20 minutes old says nothing about now');
    assert.deepEqual(prints(detect(runs, { ...later, health: [healthAt(60, 'ok'), healthAt(-120, 'down')] })), ['path:fault:db'], 'the health check still saw the database up');
});
// <Jun Kai end>
