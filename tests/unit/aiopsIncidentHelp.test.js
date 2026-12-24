// Owner: Role 3, Jun Kai.
// The help of an incident must fit what is wrong: from the readings, through the real detector, to the advice of the
// built in rules (advisor.js) and the steps on the page (playbooks.js). Covers the visitor path faults, where "Nothing
// to do yet" may show, and a sudden rise of memory or disk use against a climb. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const advisor = require('../../backend/features/aiops/advisor');
const playbooks = require('../../backend/features/aiops/playbooks');
const { detectPath, RULES } = require('../../backend/features/maintenance/detector');
const { MISSING_TABLE } = require('../../backend/features/maintenance/probes');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-17T04:00:00.000Z'); // 12:00 in Singapore
const IDLE = /Nothing to do yet|Nothing else to do|needs no action|short.lived change|keep an eye on it|resolves itself/i;
const texts = (help) => help.steps.concat(help.fallback ? help.fallback.steps : []).map((s) => s.text).join('\n');
const adviceText = (advice) => [advice.summary, ...advice.causes.map((c) => c.cause), advice.why].join('\n');
// every action a model answer may name, no advice at all, and an answer with an action nobody knows
const ANSWERS = [null, { action: 'end-all-programs' }, ...Object.keys(advisor.ACTIONS).map((action) => ({ action }))];

// ---- the visitor path ----

const KEYS = ['start', 'db', 'questions', 'save'];
const run = (at, bad = {}) => ({ at: new Date(at).toISOString(), steps: KEYS.map((key) => ({ key, ...(bad[key] || { state: 'ok', summary: 'OK' }) })) });
// two failed checks of one step, through the real rules, as the incident the engine would save
function pathIncident(step, state, summary) {
    const bad = { [step]: { state, summary } };
    const runs = [run(NOW - 10 * MINUTE), run(NOW - 5 * MINUTE, bad), run(NOW, bad)];
    const found = detectPath({ path: { runs, intervalSeconds: 300, lastRunAt: runs[2].at }, health: [], now: NOW + 5000, sensitivity: 3 }).findings.find((f) => f.step === step);
    assert.ok(found, `${step} (${state}) opens an incident`);
    return { detector: 'path', kind: 'fault', subject: found.step, severity: found.severity, title: found.title, explanation: found.explanation, evidence: found.evidence };
}
const PATH_CASES = {
    'start down': pathIncident('start', 'down', 'The start screen answered 500'),
    'db down': pathIncident('db', 'down', 'The database did not answer: ER_DISK_FULL'),
    'db warn': pathIncident('db', 'warn', MISSING_TABLE),
    'questions down': pathIncident('questions', 'down', 'The questions answered 500'),
    'questions warn': pathIncident('questions', 'warn', 'The feedback form has no questions to show'),
    'save down': pathIncident('save', 'down', 'A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT')
};

test('every visitor path fault gets steps of its own: what is broken, what to look at first and when to get help', () => {
    const first = new Set();
    for (const [name, incident] of Object.entries(PATH_CASES)) {
        const rule = RULES[incident.subject];
        const help = playbooks.helpFor(incident, advisor.ruleAdvice(incident));
        const all = texts(help);
        assert.equal(help.action, 'check-visitor-path', name);
        assert.ok(help.steps.length >= 4, `${name} has real steps`);
        if (name !== 'db warn') assert.ok(help.steps[0].text.startsWith(incident.evidence.state === 'warn' ? rule.warn.means : rule.means), `${name} starts with what visitors meet`);
        assert.match(all, /\*\*Check again\*\*/, `${name} says how to test it now`);
        assert.match(all, /tell the team|ask the team/i, `${name} says when to get help`);
        first.add(help.steps.map((s) => s.text).join('\n'));
    }
    assert.equal(first.size, Object.keys(PATH_CASES).length, 'no two faults share the same steps');
    const of = (name) => texts(playbooks.helpFor(PATH_CASES[name], null));
    assert.match(of('start down'), /tablet/);
    assert.match(of('db down'), /\*\*MySQL database\*\*[\s\S]*\*\*Disk space\*\*/);
    assert.match(of('db warn'), /npm run db:migrate/);
    assert.match(of('questions down'), /\*\*MySQL database\*\*/);
    assert.match(of('questions warn'), /\*\*Questions\*\* in the sidebar[\s\S]*\*\*Active\*\*/);
    assert.match(of('save down'), /\*\*Feedback\*\* in the sidebar/);
    // the last run decides: a form without questions that then fails fully gets the steps of the failure
    assert.deepEqual(playbooks.helpFor({ ...PATH_CASES['questions warn'], evidence: { ...PATH_CASES['questions warn'].evidence, state: 'down' } }, null), playbooks.helpFor(PATH_CASES['questions down'], null));
});

test('no answer of the rules or the local AI brings "Nothing to do yet" back to a visitor path fault', () => {
    for (const [name, incident] of Object.entries(PATH_CASES)) {
        assert.deepEqual(playbooks.allowedFor(incident), ['check-visitor-path'], name);
        for (const answer of ANSWERS) assert.doesNotMatch(texts(playbooks.helpFor(incident, answer)), IDLE, `${name}, ${answer && answer.action}`);
        const advice = advisor.ruleAdvice(incident);
        assert.doesNotMatch(adviceText(advice), IDLE, name);
        assert.equal(advice.action, 'check-visitor-path');
        assert.ok(Object.hasOwn(advisor.ACTIONS, advice.action));
        assert.ok(advice.causes.length >= 1 && advice.causes.every((c) => c.likelihood !== 'high'), 'no cause is called most likely');
    }
    const summaries = Object.values(PATH_CASES).map((i) => advisor.ruleAdvice(i).summary);
    assert.equal(new Set(summaries).size, summaries.length, 'each fault has a summary of its own');
});

test('the visitor path help never restarts, archives or promises a fix, and a step it does not know still gets help', () => {
    const cases = { ...PATH_CASES, 'a step without rules': { detector: 'path', kind: 'fault', subject: 'something-new', evidence: { state: 'down' } }, 'a step named like a part of every object': { detector: 'path', kind: 'fault', subject: 'constructor', evidence: { state: 'warn' } }, 'no evidence': { detector: 'path', kind: 'fault', subject: 'save', evidence: null } };
    for (const [name, incident] of Object.entries(cases)) {
        const all = `${texts(playbooks.helpFor(incident, null))}\n${adviceText(advisor.ruleAdvice(incident))}`;
        assert.doesNotMatch(all, /Restart application|Archive now|undefined|null|%/, name);
        assert.doesNotMatch(all, /\b(?:this|that) (?:will )?fix(?:es)?\b|will be solved|probab/i, name);
        assert.doesNotMatch(all, IDLE, name);
    }
    // MySQL stays with IT: nothing in a path check shows which service runs the kiosk's database
    assert.match(texts(playbooks.helpFor(PATH_CASES['db down'], null)), /Do not restart a MySQL service yourself/);
    // the evidence of an incident may still be the saved text
    const saved = { ...PATH_CASES['questions warn'], evidence: JSON.stringify(PATH_CASES['questions warn'].evidence) };
    assert.deepEqual(playbooks.helpFor(saved, null), playbooks.helpFor(PATH_CASES['questions warn'], null));
    assert.deepEqual(advisor.ruleAdvice(saved), advisor.ruleAdvice(PATH_CASES['questions warn']));
});

test('an answer of the database check that was never saved cannot reach the steps as text', () => {
    const odd = { ...PATH_CASES['save down'], evidence: { ...PATH_CASES['save down'].evidence, summary: 'A sign off could not be saved: **x** {busiest} [[' } };
    assert.deepEqual(playbooks.helpFor(odd, null), playbooks.helpFor(PATH_CASES['save down'], null));
});

test('rule advice saved for a visitor path fault before it had rules no longer shows "needs no action yet"', () => {
    const saved = { source: 'rules', summary: 'This incident needs no action yet.', causes: [{ cause: 'A short-lived change', likelihood: 'medium' }], action: 'none', why: 'Keep an eye on it; it resolves itself when the readings are normal again.' };
    const shown = advisor.shownAdvice(saved);
    assert.doesNotMatch(JSON.stringify(shown), IDLE);
    assert.ok(shown.summary);
    assert.equal(saved.summary, 'This incident needs no action yet.', 'the saved event itself is left as it is');
    const ai = { ...saved, source: 'llm' };
    assert.equal(advisor.shownAdvice(ai), ai, 'the words of the local AI are shown as saved');
});

// ---- where "Nothing to do yet" may show ----

test('"Nothing to do yet" only shows for a PC that is busier than usual, a rise that is a warning, and a test incident', () => {
    const inc = (detector, kind, subject = null, severity = 'warn', evidence = {}) => ({ detector, kind, subject, severity, evidence });
    const real = [
        inc('services', 'down', 'database', 'critical'), inc('services', 'slow', 'database'), inc('services', 'down', 'kiosk', 'critical'), inc('services', 'down', 'email'),
        inc('services', 'restarted', 'admin'), inc('services', 'put-back', 'update'), inc('tablets', 'offline', 't1'), inc('tablets', 'all-offline', null, 'critical'),
        inc('logs', 'burst'), inc('logs', 'new', 'abc', 'info'), inc('disk', 'full', null, 'critical'), inc('disk', 'filling'), ...Object.values(PATH_CASES),
        inc('spike', 'high', 'cpu', 'critical'), inc('timeOfDay', 'unusual', 'memory', 'critical'), inc('nobody-wrote-rules-for-this', 'x', 'y')
    ];
    for (const incident of real) {
        for (const answer of ANSWERS) {
            const help = playbooks.helpFor(incident, answer);
            assert.doesNotMatch(texts(help), /Nothing to do yet/, `${incident.detector}/${incident.kind}/${incident.subject} (${incident.severity}), ${answer && answer.action}`);
            if (incident.detector !== 'nobody-wrote-rules-for-this') assert.notEqual(help.action, 'none', `${incident.detector}/${incident.kind}/${incident.subject} keeps its real steps`);
        }
        assert.doesNotMatch(adviceText(advisor.ruleAdvice(incident)), /needs no action/, `${incident.detector}/${incident.kind}`);
    }
    const idle = [inc('spike', 'high', 'cpu'), inc('timeOfDay', 'unusual', 'gpu'), inc('drift', 'rising', 'memory'), inc('test', 'sample')];
    for (const incident of idle) assert.match(texts(playbooks.helpFor(incident, { action: 'none' })), /Nothing to do yet/, `${incident.detector} may still say it when the adviser picks it`);
});

test('every detector has help of its own, so a new one cannot fall back to "Nothing to do yet" unseen', () => {
    for (const detector of detectors.DETECTOR_KEYS) {
        const incident = { detector, kind: 'x', subject: 'x', evidence: {} };
        assert.notEqual(playbooks.helpFor(incident, null).action, 'none', detector);
        assert.notEqual(advisor.ruleAdvice(incident).action, 'none', detector);
    }
});

// ---- a sudden rise against a climb ----

const wob = (i) => (i % 3 === 0 ? 0.4 : i % 3 === 1 ? -0.4 : 0);
const flat = (n, level) => Array.from({ length: n }, (_, i) => level + wob(i));
const ramp = (n, from, to) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);
const series = (values, every) => values.map((v, i) => ({ t: NOW - (values.length - 1 - i) * every, v }));
function drift(metric, points) {
    const found = detectors.detectDrift({ series: points, metric, now: NOW, sensitivity: 3 });
    assert.ok(found && found.detector === 'drift', 'the detector opens an incident');
    assert.equal(found.fingerprint, `drift:rising:${metric}`, 'one incident for memory and one for disk, whatever the shape');
    assert.ok(found.title.length <= 80 && !found.title.endsWith('...'), found.title);
    const advice = advisor.ruleAdvice(found);
    return { found, advice, help: playbooks.helpFor(found, advice), all: [found.title, found.explanation, adviceText(advice), texts(playbooks.helpFor(found, advice))].join('\n') };
}
const memory = (values) => drift('memory', series(values, 10 * MINUTE));
const disk = (values) => drift('disk', series(values, HOUR));
const CLIMB = /climb(?:s|ed|ing)? for|creeping|steady climb rather|for hours|has risen about|has been rising/i;

test('one sudden rise of memory is called that, with the level before it, and leads to no restart', () => {
    const cases = {
        'in the newest average': memory([...flat(143, 50), 86]),
        'in the middle of an average': memory([...flat(142, 50), 68, 86]),
        'over three averages': memory([...flat(141, 50), 62, 74, 86]),
        'hours ago, with the level moving a little since': memory([...flat(120, 50), 86, ...Array.from({ length: 23 }, (_, i) => 86 + wob(i) + i * 0.02)]),
        'after a peak that fell back': memory([...flat(125, 50), 75, ...flat(17, 50), 86])
    };
    for (const [name, one] of Object.entries(cases)) {
        assert.equal(one.found.evidence.shape, 'step', name);
        assert.match(one.found.title, /^Memory at 8[67] % after a sudden rise from about 50 %$/, name);
        assert.match(one.found.explanation, /from about 50 % \(average from \d\d:\d\d\) to about \d\d % \(average from \d\d:\d\d\)/, name);
        assert.doesNotMatch(one.all, CLIMB, name);
        assert.doesNotMatch(one.all, /restart/i, `${name}: no restart for a climb that did not happen`);
        assert.equal(one.help.action, 'close-heavy-apps', name);
        assert.match(one.advice.summary, /suddenly/, name);
        assert.equal(one.found.evidence.slopePerHour, undefined, `${name}: the page draws no "Rising" and no "Before the climb"`);
        assert.equal(one.found.evidence.baseline, undefined, name);
    }
    assert.match(cases['in the newest average'].found.explanation, /average from 11:50\) to about 86 % \(average from 12:00\)/);
    assert.match(cases['hours ago, with the level moving a little since'].found.explanation, /average from 08:00\) to about 86 % \(average from 08:10\)/, 'the time it went up, not the time of the alarm');
});

test('one sudden rise of disk use sends nobody to the archive, but to what was written at that time', () => {
    for (const values of [[...flat(167, 60), 75], [...flat(166, 60), 68, 75], [...flat(150, 60), 74, ...Array.from({ length: 17 }, (_, i) => 74.5 + i * 0.03)]]) {
        const one = disk(values);
        assert.equal(one.found.evidence.shape, 'step');
        assert.match(one.found.title, /^Disk at 75 % after a sudden rise from about 60 %$/);
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /Archive now|Archive old|Recycle Bin: right-click/);
        assert.equal(one.help.action, 'free-disk-space');
        assert.match(texts(one.help), /added at about that time/);
        assert.match(texts(one.help), /Do not delete a file you do not recognise/);
    }
    // a rise of another day carries its date
    assert.match(disk([...flat(140, 60), 74, ...Array.from({ length: 27 }, (_, i) => 74.5 + i * 0.03)]).found.explanation, /average from 08:00 on 16 Dec\) to about 74 % \(average from 09:00 on 16 Dec\)/);
});

test('a climb keeps its words, and its advice takes the time from the incident', () => {
    const long = memory([...flat(72, 60), ...ramp(72, 60, 84)]);
    assert.equal(long.found.evidence.shape, 'climb');
    assert.match(long.found.title, /^Memory creeping up: 84 %, about 2 % per hour for 12 hours$/);
    assert.match(long.found.explanation, /^Memory has risen about 2 % per hour for 12 hours, from about 60 % to 84 %\. No sudden rise makes up most of it\.$/);
    assert.equal(long.advice.summary, 'Memory use has been rising for 12 hours.');
    assert.equal(long.help.action, 'restart-kiosk-server');
    // one jump in it, but most of the rise came bit by bit
    const mixed = memory([...flat(72, 50), ...ramp(30, 50, 62), 72, ...ramp(41, 72, 86)]);
    assert.equal(mixed.found.evidence.shape, 'climb');
    // a peak that fell back is no part of the climb that came after it
    const peak = memory([...flat(72, 50), 88, 88, 88, ...ramp(69, 50, 86)]);
    assert.equal(peak.found.evidence.shape, 'climb');
    assert.equal(peak.found.evidence.missing, undefined);
    assert.doesNotMatch(peak.found.explanation, /no readings/);
    // the PC slept for two hours in the middle of a long climb: said, but the climb itself was measured
    const slept = drift('memory', series([...flat(72, 60), ...ramp(72, 60, 84)], 10 * MINUTE).map((p, i) => (i < 100 ? { ...p, t: p.t - 2 * HOUR } : p)));
    assert.equal(slept.found.evidence.shape, 'climb');
    assert.match(slept.found.explanation, /No sudden rise makes up most of it\. There are no readings for part of that time\.$/);
    // about an hour is not "hours"
    const short = memory([...flat(137, 50), 56, 62, 68, 74, 80, 86, 92]);
    assert.equal(short.found.evidence.shape, 'climb');
    assert.equal(short.advice.summary, 'Memory use has been rising for about an hour.');
    assert.doesNotMatch(short.all, /for hours|\d+ hours/);
    const full = disk(ramp(168, 60, 75));
    assert.equal(full.found.evidence.shape, 'climb');
    assert.match(full.advice.summary, /^Disk use has been rising for \d+ hours\.$/);
    assert.equal(full.help.action, 'run-archive-now');
});

test('most of the rise in one jump is a sudden rise, also when the level climbs a little before or after it', () => {
    const one = memory([...flat(72, 50), ...ramp(30, 50, 55), 80, ...ramp(41, 80, 88)]);
    assert.equal(one.found.evidence.shape, 'step');
    assert.match(one.found.explanation, /from about 55 % \(average from 05:00\) to about 80 % \(average from 05:10\)/);
    assert.match(one.found.explanation, /The newest average is 88 %\. The rise between those two averages was sudden\. The level also went up at other times\.$/);
    assert.equal(one.found.title, 'Memory went up suddenly from about 55 % to 80 %, now 88 %', 'the title does not call all of it sudden');
    // two jumps: the bigger one is named, and the text says that there was more
    const two = memory([...flat(72, 50), ...Array(40).fill(71), ...Array(32).fill(90)]);
    assert.equal(two.found.title, 'Memory went up suddenly from about 50 % to 71 %, now 90 %');
    // the climb came before the jump, so the title is about the jump and the text about both
    const late = memory([...flat(72, 50), ...ramp(60, 50, 62), ...Array(12).fill(80)]);
    assert.equal(late.found.title, 'Memory at 80 % after a sudden rise from about 62 %');
    assert.match(late.found.explanation, /The level also went up at other times\.$/);
    assert.doesNotMatch(one.all, /restart/i);
});

test('a rise across a time without readings is not called sudden, because nobody measured how fast it was', () => {
    const night = 9 * HOUR; // the PC slept: the last average before it and the first after it are next to each other
    const points = series([...flat(60, 50), 86, 86.2], 10 * MINUTE).map((p, i) => (i < 60 ? { ...p, t: p.t - night } : p));
    const one = drift('memory', points);
    assert.equal(one.found.evidence.shape, 'gap');
    assert.match(one.found.title, /^Memory at 86 %, up from about 50 % before a gap in the readings$/);
    assert.match(one.found.explanation, /no readings for part of the time in between, so they do not show how fast it went up/);
    assert.doesNotMatch(one.all, /sudden/i);
    assert.doesNotMatch(one.all, CLIMB);
    assert.doesNotMatch(one.all, /restart/i);
});

test('a rise that ended hours ago, and a level that is falling back, are not told as a climb that goes on', () => {
    const over = memory([...flat(72, 50), ...ramp(8, 50, 86), ...Array.from({ length: 64 }, (_, i) => 86 + i * 0.01)]);
    assert.equal(over.found.evidence.shape, 'level');
    assert.match(over.found.explanation, /Most of that rise was over by 01:\d\d\./);
    const back = memory([...flat(100, 90), ...ramp(43, 92, 99), 85]);
    assert.equal(back.found.evidence.shape, 'level');
    assert.match(back.found.title, /^Memory went up to 99 % from about 90 % earlier, now 85 %$/);
    for (const one of [over, back]) {
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /restart/i);
        assert.equal(one.help.action, 'close-heavy-apps');
    }
    assert.doesNotMatch(back.all, /has been higher|is higher/, 'it is lower than it was');
    // almost all of it went away again: what is left is no sudden rise
    const gone = drift('disk', series([...flat(100, 40), ...ramp(20, 70, 96), ...flat(44, 96), 75.1, 75.1, 75.1, 75.2], HOUR));
    assert.equal(gone.found.evidence.shape, 'level');
    assert.match(gone.found.title, /^Disk went up to 96 % from about 40 % earlier, now 75 %$/);
    // the same when its lowest average is the one it fell back to
    const fell = drift('disk', series([...flat(40, 40), ...flat(16, 95), ...ramp(108, 80, 99), 78, 78, 78, 78.6], HOUR));
    assert.equal(fell.found.evidence.shape, 'level');
});

test('the numbers in the words fit each other: the rate, the hours and the two levels', () => {
    // the rate comes from the two levels, not from a line through a curve
    const curved = memory([...flat(72, 50), ...ramp(20, 50, 65), ...ramp(20, 65, 66), ...ramp(32, 66, 90)]);
    assert.match(curved.found.explanation, /has risen about 3\.3 % per hour for 12 hours, from about 50 % to 90 %/);
    assert.equal(curved.found.evidence.slopePerHour, 3.3, 'the page shows the same rate');
    const from = (one) => Number(/from about ([\d.]+) %/.exec(one.found.explanation)[1]);
    // a climb is told from its lowest average, so a dip before it cannot hide a part of the rise
    const dip = memory([...flat(72, 70), ...Array(10).fill(88), 66, 66, ...ramp(60, 66, 92)]);
    assert.equal(from(dip), 66);
    // a very slow climb never reads "0 % per hour", and the page draws no rate for it
    const slow = disk([...flat(60, 70), ...ramp(108, 70, 75)]);
    assert.match(slow.found.title, /^Disk creeping up: 75 %, less than 0\.1 % per hour for \d+ hours$/);
    assert.equal(slow.found.evidence.slopePerHour, undefined);
    // two levels that round to the same number keep a decimal
    const small = memory([...Array(120).fill(81.6), ...Array(23).fill(82.4), 82.45]);
    assert.match(small.found.explanation, /from about 81\.6 % .* to about 82\.4 % /);
});

test('an incident saved before the shape was kept gets neutral help: no climb, no restart and no archive on its word', () => {
    for (const evidence of [{}, null, { hours: 0, slopePerHour: 0.1 }, '{"hours":5}', 'not json', { shape: 'something else' }]) {
        for (const [subject, action] of [['memory', 'close-heavy-apps'], ['disk', 'free-disk-space']]) {
            const incident = { detector: 'drift', kind: 'rising', subject, evidence };
            const advice = advisor.ruleAdvice(incident);
            assert.equal(playbooks.helpFor(incident, advice).action, action);
            assert.doesNotMatch(`${adviceText(advice)}\n${texts(playbooks.helpFor(incident, advice))}`, /for hours|climb|restart|Archive now/i);
        }
    }
    // a saved or a model answer cannot bring the restart or the archive back for a rise that was no climb
    const step = { detector: 'drift', kind: 'rising', subject: 'memory', evidence: { shape: 'step' } };
    assert.equal(playbooks.helpFor(step, { action: 'restart-kiosk-server' }).action, 'close-heavy-apps');
    assert.equal(playbooks.helpFor({ ...step, subject: 'disk' }, { action: 'run-archive-now' }).action, 'free-disk-space');
    // the time of a rise is only shown for a sudden one, and only when it reads like a time
    const disk = (evidence) => texts(playbooks.helpFor({ detector: 'drift', kind: 'rising', subject: 'disk', evidence }, null));
    assert.match(disk({ shape: 'step', when: '09:00 on 16 Dec' }), /Disk use went up at about \*\*09:00 on 16 Dec\*\*, Singapore time\./);
    for (const evidence of [{ shape: 'gap', when: '09:00' }, { shape: 'level', when: '09:00' }, { shape: 'step', when: '**x** {busiest}' }, { shape: 'step' }]) assert.doesNotMatch(disk(evidence), /went up at about|busiest|undefined/, JSON.stringify(evidence));
    assert.equal(advisor.ruleAdvice({ ...step, evidence: { shape: 'climb' } }).summary, 'Memory use has been rising.', 'no time when it is not known');
    const climb = { ...step, evidence: JSON.stringify({ shape: 'climb', hours: 4 }) };
    assert.equal(playbooks.helpFor(climb, null).action, 'restart-kiosk-server', 'evidence as saved text works too');
    assert.equal(advisor.ruleAdvice(climb).summary, 'Memory use has been rising for 4 hours.');
});

test('the words for a rise never say when the incident closes in a way the detector does not', () => {
    // a rise closes when the averages stop going up, also when the level stays high
    for (const evidence of [{ shape: 'step' }, { shape: 'climb', hours: 3 }]) {
        for (const subject of ['memory', 'disk']) {
            for (const action of ['close-heavy-apps', 'free-disk-space', 'none']) {
                const all = texts(playbooks.helpFor({ detector: 'drift', kind: 'rising', subject, severity: 'warn', evidence }, { action }));
                assert.doesNotMatch(all, /back to normal|readings are normal again/, `${subject}, ${action}`);
            }
        }
    }
    assert.match(texts(playbooks.helpFor({ detector: 'spike', kind: 'high', subject: 'memory', evidence: {} }, null)), /once memory use is back to normal/);
});

test('the alarm rule itself did not change: the same series fire and stay quiet as before', () => {
    const fires = (values) => Boolean((detectors.detectDrift({ series: series(values, 10 * MINUTE), metric: 'memory', now: NOW, sensitivity: 3 }) || {}).detector);
    assert.equal(fires(flat(144, 50)), false);
    assert.equal(fires([...flat(143, 50), 79]), false, 'under the floor');
    assert.equal(fires([...flat(143, 50), 86]), true);
    assert.equal(fires([...flat(141, 50), 86, 86, 86]), false, 'a level that no longer rises');
    assert.match(detectors.levels().drift.sentence, /sudden rise/, 'the settings say that a sudden rise alarms too');
});
// <Jun Kai end>
