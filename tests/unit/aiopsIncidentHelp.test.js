// Owner: Role 3, Jun Kai.
// The help of an incident must fit what is wrong: from the readings, through the real detector, to the advice of the
// built in rules (advisor.js) and the steps on the page (playbooks.js). Covers the visitor path faults, where "Nothing
// to do yet" may show, and a sudden rise of memory or disk use against a climb. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const detectors = require('../../backend/features/aiops/detectors');
const advisor = require('../../backend/features/aiops/advisor');
const playbooks = require('../../backend/features/aiops/playbooks');
const settings = require('../../backend/features/aiops/settings');
const { detectPath, RULES } = require('../../backend/features/maintenance/detector');
const { MISSING_TABLE, NO_QUESTIONS } = require('../../backend/features/maintenance/probes');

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
    'questions warn': pathIncident('questions', 'warn', NO_QUESTIONS),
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

test('only the answer of an empty list is told as a form without questions, any other warning gets the words of the step', () => {
    const down = PATH_CASES['questions down'];
    const certificate = pathIncident('questions', 'warn', "The server's own certificate failed the check (CERT_HAS_EXPIRED)");
    const cut = { ...PATH_CASES['questions warn'], evidence: { state: 'warn' } };
    for (const incident of [certificate, cut, { ...certificate, evidence: JSON.stringify(certificate.evidence) }]) {
        assert.deepEqual(playbooks.helpFor(incident, null), playbooks.helpFor(down, null));
        assert.deepEqual(advisor.ruleAdvice(incident), advisor.ruleAdvice(down));
        assert.doesNotMatch(`${texts(playbooks.helpFor(incident, null))}\n${adviceText(advisor.ruleAdvice(incident))}`, /empty list|no questions|switched off/i);
    }
    // the answer about the table belongs to the database step only
    assert.deepEqual(playbooks.helpFor({ ...down, evidence: { state: 'warn', summary: MISSING_TABLE } }, null), playbooks.helpFor(down, null));
});

test('a step that names a page only a System Admin can open says so', () => {
    const html = fs.readFileSync(require.resolve('../../frontend/admin/admin.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    const closed = [...html.matchAll(/<a href="#" onclick="showPage[^>]*class="nav-item"[^>]*\sdata-admin-only[\s>][\s\S]*?<span class="nav-label">([^<]+)</g)].map((m) => m[1].trim());
    const inc = (detector, kind, subject, evidence = {}) => ({ detector, kind, subject, severity: 'warn', evidence });
    const incidents = [
        inc('spike', 'high', 'memory'), inc('drift', 'rising', 'memory', { shape: 'climb' }), inc('drift', 'rising', 'disk', { shape: 'climb' }), inc('drift', 'rising', 'disk'),
        inc('disk', 'full'), inc('disk', 'filling'), inc('services', 'down', 'database'), inc('services', 'slow', 'database'), inc('services', 'down', 'kiosk'), inc('services', 'down', 'email'),
        inc('services', 'down', 'x'), inc('tablets', 'offline', 't1'), inc('tablets', 'all-offline', null), inc('logs', 'burst', null), inc('logs', 'burst', null, { process: 'kiosk' }), ...Object.values(PATH_CASES)
    ];
    const named = new Set();
    for (const incident of incidents) {
        for (const action of playbooks.allowedFor(incident)) {
            const help = playbooks.helpFor(incident, { action });
            for (const { text } of [...help.steps, ...(help.fallback ? help.fallback.steps : [])]) {
                for (const page of closed.filter((label) => text.includes(`**${label}**`))) {
                    named.add(page);
                    assert.match(text, /System Admin only\)/, `${page} in: ${text}`);
                }
            }
        }
    }
    assert.deepEqual([...named].sort(), ['Feedback QR Code', 'Mail Account', 'Operating Hours', 'Questions', 'Visitor Data Archive']);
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

test('"Nothing to do yet" only shows for a PC that is busier than usual, a rise that came at once or is over, and a test incident', () => {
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
    const idle = [inc('spike', 'high', 'cpu'), inc('timeOfDay', 'unusual', 'gpu'), inc('drift', 'rising', 'memory', 'warn', { shape: 'level' }), inc('test', 'sample')];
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
const CLIMB = /climb(?:s|ed|ing)? for|creeping|crept|steady climb rather|for (?:hours|days)(?! after)|has risen about|had been rising/i;

// the averages after a jump, moving a little so that the alarm goes on
const after = (n, level) => Array.from({ length: n }, (_, i) => level + wob(i) + i * 0.02);
const NEUTRAL = /sudden|steady|at once and|jump/i;

test('one sudden rise of memory is called that, with the level before it and the time, and leads to no restart', () => {
    const cases = {
        'between two averages': memory([...flat(120, 50), 86, ...after(23, 86)]),
        'in the middle of an average': memory([...flat(119, 50), 68, 86, ...after(23, 86)]),
        'after a peak that fell back': memory([...flat(100, 50), 75, ...flat(19, 50), 86, ...after(23, 86)])
    };
    for (const [name, one] of Object.entries(cases)) {
        assert.equal(one.found.evidence.shape, 'step', name);
        assert.match(one.found.title, /^Memory went up suddenly from about 50 % to 86 %$/, name);
        assert.match(one.found.explanation, /from about 50 % \(average from 0[78]:\d\d\) to about 86 % \(average from 08:10\), Singapore time\. The newest average, from 12:00 on 17 Dec, is 86 %\. This is a sudden rise, not a steady one\.$/, name);
        assert.match(one.advice.summary, /^Memory use went up suddenly from about 50 % to 86 % between 0[78]:\d\d and 08:20 on 17 Dec\.$/, name);
        assert.doesNotMatch(one.all, CLIMB, name);
        assert.doesNotMatch(one.all, /restart/i, `${name}: no restart for a climb that did not happen`);
        assert.equal(one.help.action, 'close-heavy-apps', name);
        assert.equal(one.found.evidence.slopePerHour, undefined, `${name}: the page draws no "Rose" and no "Before the climb"`);
        assert.equal(one.found.evidence.baseline, undefined, name);
        assert.doesNotMatch(adviceText(one.advice), /slowly/, name);
    }
});

test('a rise of fewer than seven averages says from what to what and between which times, not how it went up', () => {
    const one = memory([...flat(143, 50), 86]);
    assert.equal(one.found.title, 'Memory went up from 50 % to 86 % between 11:50 and 12:00 on 17 Dec');
    assert.equal(one.advice.summary, 'Memory use went up from about 50 % to 86 % between 11:50 and 12:00 on 17 Dec.');
    const short = [one];
    for (let n = 2; n < 7; n++) short.push(memory([...flat(144 - n, 50), ...ramp(n, 50, 86)]));
    // a jump looks the same until enough averages came after it, also when the level was unsteady for hours before
    for (let n = 1; n < 7; n++) short.push(memory([...flat(144 - n, 50), 86, ...Array.from({ length: n - 1 }, (_, i) => 86.6 + i * 0.5)]));
    short.push(memory([...Array.from({ length: 142 }, (_, i) => 52 + 2 * wob(i * 7 % 5)), 86, 87]));
    // the jump is the newest part of a longer rise
    short.push(memory([...flat(72, 50), ...ramp(70, 50, 62), 84, 84.5]));
    for (const { found, advice, help, all } of short) {
        assert.equal(found.evidence.shape, 'unsure', found.title);
        assert.match(found.title, /^Memory went up from \d\d % to 8\d % between 1[01]:\d\d and 12:00 on 17 Dec$/);
        assert.match(found.explanation, /These averages do not show whether it went up at once or bit by bit\./);
        assert.doesNotMatch(all, NEUTRAL, found.title);
        assert.doesNotMatch(all, CLIMB, found.title);
        assert.doesNotMatch(all, /restart/i, found.title);
        assert.equal(advice.summary, `${found.title.replace('Memory went up from', 'Memory use went up from about')}.`);
        assert.equal(help.action, 'close-heavy-apps');
        assert.deepEqual(advice.causes.map((c) => /opened on the server PC|task of its own|slowly holding more/.test(c.cause)), [true, true, true], 'a cause for a jump and one for a climb');
        assert.doesNotMatch(texts(playbooks.helpFor(found, { action: 'none' })), IDLE, 'it may be the start of a climb');
    }
    assert.equal(memory([...flat(137, 50), 86, ...after(6, 86.2)]).found.evidence.shape, 'step', 'seven averages after the level before it');
    assert.equal(memory([...flat(137, 50), 56, 62, 68, 74, 80, 86, 92]).found.evidence.shape, 'climb');
    // an old jump near the start of the readings: too little is known of the time before it
    assert.equal(memory([...flat(4, 50), 86, ...after(30, 86)]).found.evidence.shape, 'unsure');
});

test('a straight climb is never told as a sudden rise or as jumps, however fast it is and whenever you look', () => {
    let looked = 0;
    for (const per of [0.3, 0.6, 1.2, 2.5, 5, 9]) {
        for (const quiet of [30, 90]) {
            const values = [...flat(quiet, 52), ...Array.from({ length: Math.floor(46 / per) }, (_, i) => 52 + per * (i + 1) + wob(i) / 2)];
            for (let end = quiet + 1; end <= Math.min(values.length, 144); end++) {
                const found = detectors.detectDrift({ series: series(values.slice(0, end), 10 * MINUTE), metric: 'memory', now: NOW, sensitivity: 3 });
                if (!found || !found.detector) continue;
                looked++;
                assert.ok(['unsure', 'climb'].includes(found.evidence.shape), `${per} per average, ${end - quiet} averages: ${found.title}`);
                if (end - quiet < 6) assert.equal(found.evidence.shape, 'unsure', `${per} per average, ${end - quiet} averages`);
            }
        }
    }
    assert.ok(looked > 50, `${looked} moments with an alarm`);
});

test('several separate jumps are told as jumps, not as a climb, and lead to no restart', () => {
    const cases = {
        two: memory([...flat(60, 50), 70, ...after(41, 70), 90, ...after(41, 90)]),
        three: memory([...flat(40, 50), 62, ...after(40, 62), 74, ...after(30, 74), 86, ...after(31, 86)])
    };
    for (const [name, one] of Object.entries(cases)) {
        assert.equal(one.found.evidence.shape, 'jumps', name);
        assert.match(one.found.title, /^Memory went up from about 50 % to \d\d % in more than one jump$/, name);
        assert.match(one.found.explanation, /most of it came in separate jumps\. The biggest was from about \d\d % \(average from \d\d:\d\d(?: on 16 Dec)?\) to about \d\d % \(average from/, name);
        assert.match(one.advice.summary, /in more than one jump between \d\d:\d\d(?: on 16 Dec)? and \d\d:\d\d on 17 Dec\.$/, name);
        assert.doesNotMatch(one.all, CLIMB, name);
        assert.doesNotMatch(one.all, /restart|sudden/i, name);
        assert.equal(one.help.action, 'close-heavy-apps', name);
    }
    // many small stairs are a climb
    assert.equal(memory([...flat(60, 50), ...Array.from({ length: 84 }, (_, i) => 53 + 3 * Math.floor(i / 7) + wob(i) / 4)]).found.evidence.shape, 'climb');
});

test('a rise of disk use that was no climb sends nobody to the archive, but to what was written between two named times', () => {
    const cases = [
        [[...flat(167, 60), 75], '11:00** and **12:00 on 17 Dec'],
        [[...flat(164, 60), 69, 71, 73, 75], '08:00** and **12:00 on 17 Dec'],
        [[...flat(140, 60), 74, ...Array.from({ length: 27 }, (_, i) => 74 + i * 0.03)], '08:00** and **10:00 on 16 Dec'],
        [[...flat(155, 60), 74, ...Array.from({ length: 12 }, (_, i) => 74 + i * 0.03)], '23:00 on 16 Dec** and **01:00 on 17 Dec']
    ];
    for (const [values, span] of cases) {
        const one = disk(values);
        assert.ok(texts(one.help).includes(`Disk use went up between about **${span}**, Singapore time. Look for what was added in that time`), `${span}: ${texts(one.help)}`);
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /Archive now|Archive old|Recycle Bin: right-click/);
        assert.equal(one.help.action, 'free-disk-space');
        assert.match(texts(one.help), /Do not delete a file you do not recognise/);
    }
    assert.match(disk(cases[2][0]).found.explanation, /average from 08:00 on 16 Dec\) to about 74 % \(average from 09:00 on 16 Dec\)/);
    // a disk that is full or filling up is no rise: it keeps its own steps
    for (const kind of ['full', 'filling']) {
        const own = texts(playbooks.helpFor({ detector: 'disk', kind, subject: null, severity: 'warn', evidence: {} }, { action: 'free-disk-space' }));
        assert.match(own, /Disk Cleanup[\s\S]*Archive old visitor records[\s\S]*large files nobody needs/, kind);
        assert.doesNotMatch(own, /while disk use went up|can stay open for days/, kind);
    }
});

test('a climb keeps its words, and its advice takes the time from the incident', () => {
    const long = memory([...flat(72, 60), ...ramp(72, 60, 84)]);
    assert.equal(long.found.evidence.shape, 'climb');
    assert.match(long.found.title, /^Memory creeping up: 84 %, about 2 % per hour for 12 hours$/);
    assert.match(long.found.explanation, /^Memory has risen about 2 % per hour for 12 hours, from about 60 % to 84 % in the average from 12:00 on 17 Dec, Singapore time\. No sudden rise makes up most of it\.$/);
    assert.equal(long.advice.summary, 'At 12:00 on 17 Dec, memory use had been rising for 12 hours.');
    assert.equal(long.help.action, 'restart-kiosk-server');
    // one jump in it, but most of the rise came bit by bit
    const mixed = memory([...flat(72, 50), ...ramp(30, 50, 62), 72, ...ramp(41, 72, 86)]);
    assert.equal(mixed.found.evidence.shape, 'climb');
    // a peak that fell back is no part of the climb that came after it
    const peak = memory([...flat(72, 50), 88, 88, 88, ...ramp(69, 50, 86)]);
    assert.equal(peak.found.evidence.shape, 'climb');
    assert.doesNotMatch(peak.found.explanation, /no readings/);
    // the PC slept for two hours in the middle of a long climb: said, but the climb itself was measured
    const slept = drift('memory', series([...flat(72, 60), ...ramp(72, 60, 84)], 10 * MINUTE).map((p, i) => (i < 100 ? { ...p, t: p.t - 2 * HOUR } : p)));
    assert.equal(slept.found.evidence.shape, 'climb');
    assert.match(slept.found.explanation, /No sudden rise makes up most of it\. There are no readings for part of that time\.$/);
    // about an hour is not "hours"
    const short = memory([...flat(137, 50), 56, 62, 68, 74, 80, 86, 92]);
    assert.equal(short.advice.summary, 'At 12:00 on 17 Dec, memory use had been rising for about an hour.');
    assert.doesNotMatch(short.all, /for hours(?! after)|\d+ hours/);
    const full = disk(ramp(168, 60, 75));
    assert.equal(full.found.evidence.shape, 'climb');
    assert.match(full.advice.summary, /^At 12:00 on 17 Dec, disk use had been rising for \d+ hours\.$/);
    assert.equal(full.help.action, 'run-archive-now');
});

test('a climb never gets "Nothing to do yet", and nor does a rise that may be one', () => {
    for (const metric of ['memory', 'disk']) {
        const inc = (evidence) => ({ detector: 'drift', kind: 'rising', subject: metric, severity: 'warn', evidence });
        for (const evidence of [{ shape: 'climb', value: 97 }, { shape: 'climb' }, { shape: 'unsure' }, {}]) {
            for (const answer of ANSWERS) assert.doesNotMatch(texts(playbooks.helpFor(inc(evidence), answer)), IDLE, `${metric} ${JSON.stringify(evidence)} ${answer && answer.action}`);
        }
        for (const shape of ['step', 'jumps', 'level']) assert.match(texts(playbooks.helpFor(inc({ shape }), { action: 'none' })), /Nothing to do yet/, `${metric} ${shape}`);
    }
});

test('most of the rise in one jump is a sudden rise, also when the level climbs a little before or after it', () => {
    const one = memory([...flat(72, 50), ...ramp(30, 50, 55), 80, ...ramp(41, 80, 88)]);
    assert.equal(one.found.evidence.shape, 'step');
    assert.match(one.found.explanation, /from about 55 % \(average from 05:00\) to about 80 % \(average from 05:10\)/);
    assert.match(one.found.explanation, /The newest average, from 12:00 on 17 Dec, is 88 %\. The rise between those two averages was sudden\. The level also went up at other times\.$/);
    assert.equal(one.found.title, 'Memory went up suddenly from about 55 % to 80 %, 88 % at 12:00 on 17 Dec', 'the title does not call all of it sudden');
    assert.doesNotMatch(one.all, /restart/i);
    // two jumps, and the bigger one holds more than half: it is named, and the text says that there was more
    const two = memory([...flat(72, 50), ...Array(40).fill(73), ...Array(32).fill(90)]);
    assert.equal(two.found.title, 'Memory went up suddenly from about 50 % to 73 %, 90 % at 12:00 on 17 Dec');
    // the climb came before the jump, so the title is about the jump and the text about both
    const late = memory([...flat(72, 50), ...ramp(60, 50, 62), ...Array(12).fill(80)]);
    assert.equal(late.found.title, 'Memory went up suddenly from about 62 % to 80 %');
    assert.match(late.found.explanation, /The level also went up at other times\.$/);
});

test('noise, and the end of a climb from before, are no jump; the biggest jump is the one that is named', () => {
    const rough = (n, from, to, times, start = 0) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n + times * wob(start + i));
    // the level moves up and down by almost as much as it rose
    const noisy = memory([...rough(20, 82, 82, 1), ...rough(20, 83, 83, 1, 20)]);
    assert.equal(noisy.found.evidence.shape, 'unsure', noisy.found.title);
    // the averages are counted from where the rise starts, not from a low one in the noise before it
    const late = memory([...rough(10, 80, 80, 2), ...rough(6, 80, 98, 2, 10)]);
    assert.equal(late.found.title, 'Memory went up from 81 % to 99 % between 11:00 and 12:00 on 17 Dec');
    // the readings only reach back to the last part of a fast climb
    const tail = memory([...Array(10).fill(55), ...ramp(6, 55, 85), ...ramp(60, 85, 86)]);
    assert.equal(tail.found.evidence.shape, 'unsure', tail.found.title);
    const slow = memory([...rough(10, 82, 82, 0.25), ...rough(20, 82, 98, 0.25, 10), ...rough(40, 98, 98, 0.25, 30)]);
    assert.equal(slow.found.evidence.shape, 'unsure', slow.found.title);
    // two jumps, the second one bigger
    const bigger = memory([...Array(60).fill(82), ...Array(20).fill(87), ...Array(20).fill(98)]);
    assert.equal(bigger.found.title, 'Memory went up suddenly from about 87 % to 98 %');
    // a small rise right before a jump is no part of it
    const tight = memory([...Array(10).fill(70), 71.5, 73, ...Array(12).fill(98)]);
    assert.match(tight.found.explanation, /^Memory went up from about 73 % \(average from 10:00\) to about 98 % \(average from 10:10\)/);
});

test('a rise across a time without readings is not called sudden, because nobody measured how fast it was', () => {
    // the PC slept for nine hours: the last average before it and the first after it are next to each other
    const slept = (values, at) => series(values, 10 * MINUTE).map((p, i) => (i < at ? { ...p, t: p.t - 9 * HOUR } : p));
    for (const values of [[...flat(60, 50), 86, 86.2], [...flat(60, 50), 86, ...after(20, 86)]]) {
        const one = drift('memory', slept(values, 60));
        assert.equal(one.found.evidence.shape, 'unsure');
        assert.match(one.found.title, /^Memory went up from (?:about )?50 % to 86 % between \d\d:\d\d(?: on 1[67] Dec)? and \d\d:\d\d on 17 Dec$/);
        assert.match(one.found.explanation, /There are no readings for part of that time, so nobody can tell how fast it went up\./);
        assert.doesNotMatch(one.all, /sudden/i);
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /restart/i);
    }
    // a time without readings somewhere else says nothing about a jump that was measured
    const clean = drift('memory', slept([...flat(60, 50), 86, ...after(20, 86), 89, ...after(20, 89)], 81));
    assert.equal(clean.found.evidence.shape, 'step');
    assert.doesNotMatch(clean.found.explanation, /no readings/);
    // two jumps that make up most of the rise, and nobody measured the second one
    const half = drift('memory', slept([...flat(40, 50), 62, ...after(19, 62), 73.5, ...ramp(40, 73.5, 86)], 60));
    assert.equal(half.found.evidence.shape, 'unsure');
    assert.match(half.found.explanation, /There are no readings for part of that time/);
    // it names the time without readings, not the slow rise after it
    const named = drift('memory', slept([...flat(60, 50), 80, ...ramp(30, 80, 88)], 60));
    assert.match(named.found.title, /^Memory went up from 50 % to 80 % between/);
});

test('a rise that ended hours ago, and a level that is falling back, are not told as a climb that goes on', () => {
    const over = memory([...flat(72, 50), ...ramp(8, 50, 86), ...Array.from({ length: 64 }, (_, i) => 86 + i * 0.01)]);
    assert.equal(over.found.evidence.shape, 'level');
    assert.match(over.found.explanation, /Most of that rise was over by 01:\d\d\./);
    const back = memory([...flat(100, 90), ...ramp(43, 92, 99), 85]);
    assert.equal(back.found.evidence.shape, 'level');
    assert.match(back.found.title, /^Memory went up to 99 % from about 90 % earlier, 85 % at 12:00 on 17 Dec$/);
    for (const one of [over, back]) {
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /restart/i);
        assert.equal(one.help.action, 'close-heavy-apps');
    }
    assert.doesNotMatch(back.all, /has been higher|is higher/, 'it is lower than it was');
    // almost all of it went away again: what is left is no sudden rise
    const gone = drift('disk', series([...flat(100, 40), ...ramp(20, 70, 96), ...flat(44, 96), 75.1, 75.1, 75.1, 75.2], HOUR));
    assert.equal(gone.found.evidence.shape, 'level');
    assert.match(gone.found.title, /^Disk went up to 96 % from about 40 % earlier, 75 % at 12:00 on 17 Dec$/);
    // the same when its lowest average is the one it fell back to
    const fell = drift('disk', series([...flat(40, 40), ...flat(16, 95), ...ramp(108, 80, 99), 78, 78, 78, 78.6], HOUR));
    assert.equal(fell.found.evidence.shape, 'level');
});

test('the alarm goes on long after the level went flat, and the steps say so', () => {
    // the real detector at every new average: a climb that ends, then exactly the same level
    const lastAlarm = (metric, every, window, values, risen) => {
        let last = 0;
        for (let end = risen; end <= values.length; end++) {
            const found = detectors.detectDrift({ series: series(values.slice(Math.max(0, end - window), end), every), metric, now: NOW, sensitivity: 3 });
            if (found && found.detector) last = (end - risen) * every;
        }
        return last;
    };
    const memoryOpen = lastAlarm('memory', 10 * MINUTE, 144, [...Array(143).fill(80), ...ramp(12, 80, 90), ...Array(200).fill(90)], 155);
    const diskOpen = lastAlarm('disk', HOUR, 168, [...Array(167).fill(70), ...ramp(6, 70, 78), ...Array(240).fill(78)], 173);
    assert.ok(memoryOpen >= 12 * HOUR && memoryOpen <= 24 * HOUR, `memory: ${memoryOpen / HOUR} hours after the rise ended`);
    assert.ok(diskOpen >= 3 * 24 * HOUR && diskOpen <= 7 * 24 * HOUR, `disk: ${diskOpen / HOUR} hours after the rise ended`);
    for (const evidence of [{ shape: 'step' }, { shape: 'climb', hours: 3 }, { shape: 'level' }, { shape: 'unsure' }, {}]) {
        for (const subject of ['memory', 'disk']) {
            for (const action of Object.keys(advisor.ACTIONS)) {
                const all = texts(playbooks.helpFor({ detector: 'drift', kind: 'rising', subject, severity: 'warn', evidence }, { action }));
                assert.doesNotMatch(all, /back to normal|readings are normal again|closes by itself once|closes once/, `${subject}, ${action}`);
                assert.ok(all.includes(subject === 'disk' ? 'This incident can stay open for days after disk use stopped going up' : 'This incident can stay open for hours after memory use stopped going up'), `${subject}, ${JSON.stringify(evidence)}, ${action}`);
                assert.match(all, /\*\*Hardware\*\* in the sidebar shows the level now/);
            }
        }
    }
    assert.match(texts(playbooks.helpFor({ detector: 'spike', kind: 'high', subject: 'memory', evidence: {} }, null)), /once memory use is back to normal/);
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
    assert.match(slow.found.title, /^Disk creeping up: 75 %, under 0\.1 % per hour for \d+ hours$/);
    assert.equal(slow.found.evidence.slopePerHour, undefined);
    // two levels that round to the same number keep a decimal
    const small = memory([...Array(120).fill(81.6), ...Array(23).fill(82.4), 82.45]);
    assert.match(small.found.explanation, /from about 81\.6 % .* to about 82\.4 % /);
});

test('the words never say "now", and a title names the time of its newest average when that is old', () => {
    const climb = series([...flat(72, 60), ...ramp(72, 60, 84)], 10 * MINUTE);
    const at = (points, minutes) => detectors.detectDrift({ series: points, metric: 'memory', now: NOW + minutes * MINUTE, sensitivity: 3 });
    // the average from 12:00 ends at 12:10, and two more averages end at 12:30
    // the clock of the PC was set back: the two times stay in order
    assert.match(at(series([...flat(143, 50), 86], 10 * MINUTE), -60).title, /between 11:50 and 12:00 on 17 Dec$/);
    assert.match(at(climb, 30).title, /^Memory creeping up: 84 %, about/);
    assert.equal(at(climb, 31).title, 'Memory crept up to 84 % by 12:00 on 17 Dec, about 2 % per hour');
    const back = series([...flat(100, 90), ...ramp(43, 92, 99), 85], 10 * MINUTE);
    for (const found of [at(climb, 0), at(climb, 360), at(back, 0), at(back, 360), at(series([...flat(120, 50), 86, ...after(23, 88)], 10 * MINUTE), 360)]) {
        assert.doesNotMatch(`${found.title} ${found.explanation}`, /\bnow\b/);
        assert.match(found.explanation, /average,? from 12:00 on 17 Dec/, 'the day too, because the text is read days later');
        assert.ok(found.title.length <= 80 && !found.title.endsWith('...'), found.title);
    }
});

test('an incident saved before the shape was kept gets neutral help: no climb, no restart and no archive on its word', () => {
    for (const evidence of [{}, null, { hours: 0, slopePerHour: 0.1 }, '{"hours":5}', 'not json', { shape: 'something else' }]) {
        for (const [subject, action] of [['memory', 'close-heavy-apps'], ['disk', 'free-disk-space']]) {
            const incident = { detector: 'drift', kind: 'rising', subject, evidence };
            const advice = advisor.ruleAdvice(incident);
            assert.equal(playbooks.helpFor(incident, advice).action, action);
            assert.doesNotMatch(`${adviceText(advice)}\n${texts(playbooks.helpFor(incident, advice))}`, /for (?:hours|days)(?! after)|climb|restart|Archive now|undefined/i);
        }
    }
    // a saved or a model answer cannot bring the restart or the archive back for a rise that was no climb
    const step = { detector: 'drift', kind: 'rising', subject: 'memory', evidence: { shape: 'step' } };
    assert.equal(playbooks.helpFor(step, { action: 'restart-kiosk-server' }).action, 'close-heavy-apps');
    assert.equal(playbooks.helpFor({ ...step, subject: 'disk' }, { action: 'run-archive-now' }).action, 'free-disk-space');
    // the times of a rise are only shown when both read like times
    const times = { riseFrom: '23:00 on 16 Dec', riseTo: '01:00 on 17 Dec' };
    const said = (evidence) => { const incident = { ...step, subject: 'disk', evidence }; return `${advisor.ruleAdvice(incident).summary}\n${texts(playbooks.helpFor(incident, null))}`; };
    assert.match(said({ shape: 'step', before: 60, after: 75, ...times }), /suddenly from about 60 % to 75 % between 23:00 on 16 Dec and 01:00 on 17 Dec\.\n[\s\S]*between about \*\*23:00 on 16 Dec\*\* and \*\*01:00 on 17 Dec\*\*/);
    for (const bad of [{ ...times, riseFrom: '**x** {busiest}' }, { ...times, riseTo: undefined }, { riseTo: '01:00' }]) {
        for (const shape of ['step', 'jumps', 'unsure', 'level']) assert.doesNotMatch(said({ shape, before: 60, after: 75, ...bad }), /between|busiest|undefined/, JSON.stringify(bad));
    }
    assert.doesNotMatch(said({ shape: 'step', ...times }), /NaN|undefined|null/);
    const climb = { ...step, evidence: JSON.stringify({ shape: 'climb', hours: 4 }) };
    assert.equal(playbooks.helpFor(climb, null).action, 'restart-kiosk-server', 'evidence as saved text works too');
    assert.equal(advisor.ruleAdvice(climb).summary, 'Memory use had been rising for 4 hours when these readings were taken.');
    assert.equal(advisor.ruleAdvice({ ...step, evidence: { shape: 'climb' } }).summary, 'Memory use had been rising when these readings were taken.');
});

test('every step that names the archive page says who can open it, and none guesses the letter of the drive', () => {
    const all = [];
    for (const [detector, kind, subject] of [['drift', 'rising', 'memory'], ['drift', 'rising', 'disk'], ['disk', 'full'], ['disk', 'filling'], ['services', 'slow', 'database'], ['spike', 'high', 'memory'], ['spike', 'high', 'cpu']]) {
        for (const shape of ['climb', 'step', undefined]) for (const answer of ANSWERS) all.push(...texts(playbooks.helpFor({ detector, kind, subject, severity: 'warn', evidence: { shape } }, answer)).split('\n'));
    }
    const archive = all.filter((text) => text.includes('Visitor Data Archive'));
    assert.ok(new Set(archive).size >= 3, 'the steps that name it are really among them');
    for (const text of archive) assert.match(text, /\*\*Visitor Data Archive\*\*[^.]*\(System Admin only\)/, text);
    assert.ok(all.some((text) => /the drive the kiosk is on/.test(text)));
    for (const text of all) assert.doesNotMatch(text, /\bC:/, text);
});

test('the path steps say where the new result is, and promise nothing of the server log that the code does not write there', () => {
    const source = (file) => fs.readFileSync(require.resolve(file), 'utf8');
    for (const [name, incident] of Object.entries(PATH_CASES)) {
        const all = `${texts(playbooks.helpFor(incident, null))}\n${adviceText(advisor.ruleAdvice(incident))}`;
        assert.match(all, /The visitor path steps on this page show the new result\. The text after \*\*Flagged\*\* is the failure that was saved with this incident/, name);
        assert.doesNotMatch(all, /last answer of the failed step|the log says/, name);
        if (/app-events-server/.test(all)) assert.match(all, name.startsWith('questions') ? /a line with \*\*Error fetching questions\*\*/ : name.startsWith('save') ? /usually writes an error there/ : /writes no line of its own there/, name);
    }
    assert.match(source('../../backend/features/feedback/routes'), /console\.error\([^\n]*Error fetching questions/);
    assert.match(source('../../backend/features/feedback/routes'), /console\.error\('Error saving feedback:'/);
    for (const file of ['probes', 'runner']) assert.doesNotMatch(source(`../../backend/features/maintenance/${file}`), /console\.(?:error|warn)/, file);
    // a database that is down is not told as a table that is missing
    assert.notEqual(advisor.ruleAdvice(PATH_CASES['db down']).summary, advisor.ruleAdvice(PATH_CASES['db warn']).summary);
    assert.doesNotMatch(advisor.ruleAdvice(PATH_CASES['db down']).summary, /table/);
    assert.match(advisor.ruleAdvice(PATH_CASES['db warn']).summary, /table/);
});

test('the alarm rule itself did not change: the same series fire and stay quiet as before', () => {
    const fires = (values) => Boolean((detectors.detectDrift({ series: series(values, 10 * MINUTE), metric: 'memory', now: NOW, sensitivity: 3 }) || {}).detector);
    assert.equal(fires(flat(144, 50)), false);
    assert.equal(fires([...flat(143, 50), 79]), false, 'under the floor');
    assert.equal(fires([...flat(143, 50), 86]), true);
    assert.equal(fires([...flat(141, 50), 86, 86, 86]), false, 'a level that no longer rises');
    assert.match(detectors.levels().drift.sentence, /sudden rise/, 'the settings say that a sudden rise alarms too');
    assert.match(settings.DETECTORS.find((d) => d.key === 'drift').description, /climbs for hours, or jumps up/);
});
// <Jun Kai end>
