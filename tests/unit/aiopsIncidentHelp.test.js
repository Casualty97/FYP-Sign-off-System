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
const { PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-17T04:00:00.000Z'); // 12:00 pm in Singapore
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
    'save warn': pathIncident('save', 'warn', PHOTO_FAILED),
    'save down': pathIncident('save', 'down', 'A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT')
};

test('photos that cannot be saved get their own words: visitors can go on without one', () => {
    const incident = PATH_CASES['save warn'], facts = advisor.ruleAdvice(incident);
    const steps = playbooks.helpFor(incident, facts).steps;
    assert.equal(steps.find((s) => s.means).text, RULES.save.warn.means);
    assert.match(steps.find((s) => s.tell).text, /Continue Without a Photo/);
    assert.match(facts.summary, /folders of the photos\. The test sign off itself, without a photo, was saved\.$/, 'no word that the ones of visitors work');
    assert.doesNotMatch(advisor.ruleAdvice(PATH_CASES['save down']).summary, /photo/);
});

test('every visitor path fault gets steps of its own: what is broken, what to look at first and when to get help', () => {
    const first = new Set();
    for (const [name, incident] of Object.entries(PATH_CASES)) {
        const rule = RULES[incident.subject];
        const help = playbooks.helpFor(incident, advisor.ruleAdvice(incident));
        const all = texts(help);
        assert.equal(help.action, 'check-visitor-path', name);
        const plain = help.steps.filter((s) => !s.means && !s.tell && !s.team);
        assert.equal(plain.length, 3, `${name} has three steps for staff`);
        for (const s of plain) assert.doesNotMatch(s.text, /Notepad|jsonl|npm run|the \*\*logs\*\* folder/, `${name} keeps the log file for the technical team`);
        assert.match(plain[2].text, /IT support/, `${name} ends with who to call`);
        assert.ok(help.steps.some((s) => s.team), `${name} has something for the technical team`);
        assert.equal(help.steps.filter((s) => s.tell).length, name === 'db warn' ? 0 : 1, `${name} says what to tell visitors`);
        if (name !== 'db warn') assert.ok(help.steps[0].text.startsWith(incident.evidence.state === 'warn' ? rule.warn.means : rule.means), `${name} starts with what visitors meet`);
        assert.match(all, /\*\*Check again\*\*/, `${name} says how to test it now`);
        assert.match(plain[2].text, /call IT support now|Ask IT support/, `${name} says when to get help`);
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
    // a certificate warning opens no incident any more, but one from an earlier version can still be saved
    const CERT = "The server's own certificate failed the check (CERT_HAS_EXPIRED)";
    const empty = PATH_CASES['questions warn'];
    const certificate = { ...empty, explanation: empty.explanation.replace(NO_QUESTIONS, () => CERT), evidence: { ...empty.evidence, summary: CERT } };
    assert.ok(certificate.explanation.includes(CERT));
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
    assert.deepEqual([...named].sort(), ['Mail Account', 'Operating Hours', 'Questions', 'Visitor Data Archive']);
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
    // nothing in a path check shows which service runs the kiosk's database, so only the card of System Health may name one
    assert.match(texts(playbooks.helpFor(PATH_CASES['db down'], null)), /do only what the card says/);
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
// a rise of the disk is only an incident while it could fill the disk soon (aiopsDiskRise.test.js), so this disk does
const FILLING = { totalGb: 100, points: [{ t: NOW - 12 * HOUR, v: 60 }, { t: NOW, v: 95 }] };
function drift(metric, points) {
    const found = detectors.detectDrift({ series: points, metric, now: NOW, sensitivity: 3, disk: FILLING });
    assert.ok(found && found.detector === 'drift', 'the detector opens an incident');
    assert.equal(found.fingerprint, `drift:rising:${metric}`, 'one incident for memory and one for disk, whatever the shape');
    assert.ok(found.title.length <= 90 && !found.title.endsWith('...'), found.title);
    const advice = advisor.ruleAdvice(found);
    return { found, advice, help: playbooks.helpFor(found, advice), all: [found.title, found.explanation, adviceText(advice), texts(playbooks.helpFor(found, advice))].join('\n') };
}
const memory = (values) => drift('memory', series(values, 10 * MINUTE));
const disk = (values) => drift('disk', series(values, HOUR));
const CLIMB = /climb(?:s|ed|ing)? for|creeping|crept|steady climb rather|for (?:hours|days)(?! after)|has risen about|had been rising/i;

// the averages after a jump, moving a little so that the alarm goes on
const after = (n, level) => Array.from({ length: n }, (_, i) => level + wob(i) + i * 0.02);
// the PC slept for some hours: the last average before it and the first after it are next to each other
const slept = (values, at, hours = 9) => series(values, 10 * MINUTE).map((p, i) => (i < at ? { ...p, t: p.t - hours * HOUR } : p));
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
        assert.match(one.found.explanation, /from about 50 % \(average from [78]:\d\d am\) to about 86 % \(average from 8:10 am\), Singapore time\. The newest average, from 12:00 pm on 17 Dec, is 86 %\. This is a sudden rise, not a steady one\.$/, name);
        assert.match(one.advice.summary, /^Memory use went up suddenly from about 50 % to 86 % between [78]:\d\d am and 8:20 am on 17 Dec\.$/, name);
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
    assert.equal(one.found.title, 'Memory went up from 50 % to 86 % between 11:50 am and 12:00 pm on 17 Dec');
    assert.equal(one.advice.summary, 'Memory use went up from about 50 % to 86 % between 11:50 am and 12:00 pm on 17 Dec.');
    const short = [one];
    for (let n = 2; n < 7; n++) short.push(memory([...flat(144 - n, 50), ...ramp(n, 50, 86)]));
    // a jump looks the same until enough averages came after it, also when the level was unsteady for hours before
    for (let n = 1; n < 7; n++) short.push(memory([...flat(144 - n, 50), 86, ...Array.from({ length: n - 1 }, (_, i) => 86.6 + i * 0.5)]));
    short.push(memory([...Array.from({ length: 142 }, (_, i) => 52 + 2 * wob(i * 7 % 5)), 86, 87]));
    for (const { found, advice, help, all } of short) {
        assert.equal(found.evidence.shape, 'unsure', found.title);
        assert.match(found.title, /^Memory went up from \d\d % to 8\d % between 1[01]:\d\d am and 12:00 pm on 17 Dec$/);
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
        assert.match(one.found.explanation, /most of it came in separate jumps\. The biggest was from about \d\d % \(average from \d\d?:\d\d [ap]m(?: on 16 Dec)?\) to about \d\d % \(average from/, name);
        assert.match(one.advice.summary, /in more than one jump between \d\d?:\d\d [ap]m(?: on 16 Dec)? and \d\d?:\d\d [ap]m on 17 Dec\.$/, name);
        assert.doesNotMatch(one.all, CLIMB, name);
        assert.doesNotMatch(one.all, /restart|sudden/i, name);
        assert.equal(one.help.action, 'close-heavy-apps', name);
    }
    // many small stairs are a climb
    assert.equal(memory([...flat(60, 50), ...Array.from({ length: 84 }, (_, i) => 53 + 3 * Math.floor(i / 7) + wob(i) / 4)]).found.evidence.shape, 'climb');
});

test('a rise of disk use that was no climb sends nobody to the archive, but to what was written between two named times', () => {
    const cases = [
        [[...flat(167, 60), 75], '11:00 am** and **12:00 pm on 17 Dec'],
        [[...flat(164, 60), 69, 71, 73, 75], '8:00 am** and **12:00 pm on 17 Dec'],
        [[...flat(140, 60), 74, ...Array.from({ length: 27 }, (_, i) => 74 + i * 0.03)], '8:00 am** and **10:00 am on 16 Dec'],
        [[...flat(155, 60), 74, ...Array.from({ length: 12 }, (_, i) => 74 + i * 0.03)], '11:00 pm on 16 Dec** and **1:00 am on 17 Dec']
    ];
    for (const [values, span] of cases) {
        const one = disk(values);
        assert.ok(texts(one.help).includes(`Disk use went up between about **${span}**, Singapore time. Look for what was added in that time`), `${span}: ${texts(one.help)}`);
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /Archive now|Archive old|Recycle Bin: right-click/);
        assert.equal(one.help.action, 'free-disk-space');
        assert.match(texts(one.help), /Do not delete a file you do not recognise/);
    }
    assert.match(disk(cases[2][0]).found.explanation, /average from 8:00 am on 16 Dec\) to about 74 % \(average from 9:00 am on 16 Dec\)/);
    // a disk that is full or filling up is no rise: it keeps its own steps
    for (const kind of ['full', 'filling']) {
        const own = texts(playbooks.helpFor({ detector: 'disk', kind, subject: null, severity: 'warn', evidence: {} }, { action: 'free-disk-space' }));
        assert.match(own, /Disk Cleanup[\s\S]*Archive old visitor records[\s\S]*large files nobody needs/, kind);
        assert.doesNotMatch(own, /while disk use went up|can stay open for/, kind);
    }
});

test('a climb keeps its words, and its advice takes the time from the incident', () => {
    const long = memory([...flat(72, 60), ...ramp(72, 60, 84)]);
    assert.equal(long.found.evidence.shape, 'climb');
    assert.match(long.found.title, /^Memory creeping up: 84 %, about 2 % per hour for 12 hours$/);
    assert.match(long.found.explanation, /^Memory has risen about 2 % per hour for 12 hours, from about 61 % to 84 % in the average from 12:00 pm on 17 Dec, Singapore time\. No sudden rise makes up most of it\. In the 6 hours before 12:00 pm on 17 Dec it went from 72 % to 84 %\.$/);
    assert.equal(long.found.evidence.baseline, 61, 'the page shows the level the text starts from');
    assert.equal(long.advice.summary, 'At 12:00 pm on 17 Dec, memory use had been rising for 12 hours.');
    assert.equal(long.help.action, 'restart-kiosk-server');
    // a peak that fell back is no part of the climb that came after it
    const peak = memory([...flat(72, 50), 88, 88, 88, ...ramp(69, 50, 86)]);
    assert.equal(peak.found.evidence.shape, 'climb');
    assert.doesNotMatch(peak.found.explanation, /no readings/);
    // the PC slept for two hours in the middle of a long climb: said, but the climb itself was measured
    const asleep = drift('memory', slept([...flat(72, 60), ...ramp(72, 60, 84)], 100, 2));
    assert.equal(asleep.found.evidence.shape, 'climb');
    assert.match(asleep.found.explanation, /No sudden rise makes up most of it\. There are no readings for part of that time\. In the 6 hours before 12:00 pm on 17 Dec it went from 72 % to 84 %\.$/);
    // about an hour is not "hours"
    const short = memory([...flat(137, 50), 56, 62, 68, 74, 80, 86, 92]);
    assert.equal(short.advice.summary, 'At 12:00 pm on 17 Dec, memory use had been rising for about an hour.');
    assert.doesNotMatch(short.all, /for hours(?! after)|\d+ hours/);
    const full = disk(ramp(168, 60, 75));
    assert.equal(full.found.evidence.shape, 'climb');
    assert.match(full.advice.summary, /^At 12:00 pm on 17 Dec, disk use had been rising for \d+ hours\.$/);
    assert.equal(full.help.action, 'run-archive-now');
});

test('a climb never gets "Nothing to do yet", and nor does a rise that may be one', () => {
    for (const metric of ['memory', 'disk']) {
        const inc = (evidence) => ({ detector: 'drift', kind: 'rising', subject: metric, severity: 'warn', evidence });
        for (const evidence of [{ shape: 'climb', value: 97 }, { shape: 'climb' }, { shape: 'unsure' }, {}]) {
            for (const answer of ANSWERS) assert.doesNotMatch(texts(playbooks.helpFor(inc(evidence), answer)), IDLE, `${metric} ${JSON.stringify(evidence)} ${answer && answer.action}`);
        }
        for (const shape of ['step', 'jumps', 'level']) assert.match(texts(playbooks.helpFor(inc({ shape }), { action: 'none' })), metric === 'disk' ? /^(?![\s\S]*Nothing to do yet)/ : /Nothing to do yet/, `${metric} ${shape}`);
    }
});

test('nearly all of the rise in one jump is a sudden rise, also when the level climbs a little before or after it', () => {
    const one = memory([...flat(72, 50), ...ramp(30, 50, 52), 84, ...ramp(41, 84, 86)]);
    assert.equal(one.found.evidence.shape, 'step');
    assert.equal(one.found.title, 'Memory went up suddenly from about 52 % to 84 %, 86 % at 12:00 pm on 17 Dec');
    assert.match(one.found.explanation, /from about 52 % \(average from 5:00 am\) to about 84 % \(average from 5:10 am\).*This is a sudden rise, not a steady one\. In the 6 hours before 12:00 pm on 17 Dec it went from 84 % to 86 %\.$/);
    // in a row of rising averages it is the gap, or the two gaps, that hold nearly all of it
    assert.match(memory([...Array(80).fill(50), 51.5, 80, 81.5, ...Array(30).fill(81.5)]).found.explanation, /^Memory went up from about 52 % \(average from 6:40 am\) to about 80 % \(average from 6:50 am\)/);
    assert.match(memory([...Array(80).fill(50), 52, 66, 80, 82, ...Array(30).fill(82)]).found.explanation, /^Memory went up from about 52 % \(average from 6:30 am\) to about 80 % \(average from 6:50 am\)/);
    // the alarm counts from an average in the middle of the jump: the level before that one counts too
    const half = memory([...flat(20, 60), 73, ...after(123, 86)]);
    assert.match(half.found.title, /^Memory went up suddenly from about 60 % to 86 %/);
});

test('a rise that came partly at once is told over its whole time, with help for a jump and for a climb', () => {
    const cases = {
        'a climb, a jump and a climb': [[...flat(72, 50), ...ramp(30, 50, 55), 80, ...ramp(41, 80, 88)], '52 % to 87 % between 1:30 am and 11:20 am'],
        'a jump that goes on as a climb': [[...flat(72, 50), 72, ...ramp(71, 72, 86)], '50 % to 85 % between 12:00 am and 11:20 am'],
        'two jumps, the first one bigger': [[...flat(72, 50), ...Array(40).fill(73), ...Array(32).fill(90)], '50 % to 90 % between 12:00 am and 7:00 am'],
        'two jumps, the second one bigger': [[...Array(60).fill(82), ...Array(20).fill(87), ...Array(20).fill(98)], '82 % to 98 % between 5:20 am and 9:00 am'],
        'a jump, and another one just now': [[...flat(72, 50), ...Array(69).fill(76), ...Array(3).fill(88)], '50 % to 88 % between 12:00 am and 11:50 am'],
        'a climb and then a jump': [[...flat(72, 50), ...ramp(60, 50, 62), ...Array(12).fill(80)], '51 % to 80 % between 1:00 am and 10:20 am'],
        'two jumps and a climb': [[...Array(60).fill(60), ...Array(12).fill(68), ...Array(12).fill(76), ...ramp(40, 76, 90)], '60 % to 89 % between 1:20 am and 11:50 am']
    };
    for (const [name, [values, words]] of Object.entries(cases)) {
        const one = memory(values);
        assert.equal(one.found.evidence.shape, 'unsure', name);
        assert.equal(one.found.title, `Memory went up from ${words} on 17 Dec`, name);
        assert.match(one.found.explanation, / Part of it came at once and part of it at other times\. The newest average/, name);
        assert.doesNotMatch(one.all, /sudden|do not show/i, name);
        assert.doesNotMatch(one.all, CLIMB, name);
        assert.doesNotMatch(texts(playbooks.helpFor(one.found, { action: 'none' })), IDLE, name);
        assert.equal(one.advice.causes.length, 3, name);
    }
    // the disk step names a time that has the newest jump in it
    const files = disk([...flat(60, 60).map((v) => 60 + (v - 60) / 4), ...Array(80).fill(75), 88, 88]);
    assert.match(texts(files.help), /Disk use went up between about \*\*2:00 am on 14 Dec\*\* and \*\*12:00 pm on 17 Dec\*\*/);
});

test('"at once" is only said of a jump that was measured and stayed, else the rise did not go up evenly', () => {
    const cases = {
        'a jump of a few averages ago can be a climb that got faster': [...flat(72, 50), ...ramp(70, 50, 62), 84, 84.5],
        'three averages of rise are no jump': [...flat(60, 60), ...ramp(3, 60, 78), ...ramp(30, 78, 88)],
        'the level stood still in the middle': [...flat(60, 60), ...ramp(20, 60, 72), ...flat(40, 72), ...ramp(20, 72, 84)],
        'a quarter of it in one jump inside a climb': [...flat(60, 60).map((v) => 60 + (v - 60) / 4), ...ramp(30, 60, 69), 78, ...ramp(30, 78, 87)],
        'readings in whole percent': [...Array(100).fill(80), ...Array(10).fill(81), ...Array(10).fill(82), 83, 83, 83]
    };
    for (const [name, values] of Object.entries(cases)) {
        const one = memory(values);
        assert.equal(one.found.evidence.shape, 'unsure', `${name}: ${one.found.title}`);
        assert.match(one.found.explanation, / It did not go up evenly\. The newest average/, name);
        assert.doesNotMatch(one.all, /at once|sudden|do not show/i, name);
        assert.doesNotMatch(one.all, CLIMB, name);
    }
    // smaller jumps and shorter stops are part of a climb, and so is a slow start before it
    for (const values of [
        [...flat(60, 60).map((v) => 60 + (v - 60) / 4), ...ramp(30, 60, 70), 74.5, ...ramp(30, 74.5, 84.5)],
        [...flat(60, 60), ...ramp(20, 60, 72), ...flat(12, 72), ...ramp(20, 72, 84)],
        [...flat(40, 60), ...ramp(52, 60, 61.5), ...ramp(52, 61.5, 84)],
        Array.from({ length: 140 }, (_, i) => Math.round(i < 60 ? 70 : 70 + (i - 59) / 4))
    ]) assert.equal(memory(values).found.evidence.shape, 'climb', memory(values).found.title);
});

test('after a restart or a clean up a rise is told from there, with the rate and the hours of that time', () => {
    const app = memory([...flat(20, 62), ...ramp(60, 62, 84), ...ramp(48, 64, 80)]);
    assert.equal(app.found.title, 'Memory creeping up: 80 %, about 2 % per hour for 8 hours');
    assert.equal(app.advice.summary, 'At 12:00 pm on 17 Dec, memory use had been rising for 8 hours.');
    const cleaned = disk([...flat(60, 65).map((v) => 65 + (v - 65) / 4), ...ramp(20, 65, 75), ...ramp(30, 66, 81)]);
    assert.match(cleaned.found.title, /^Disk creeping up: 81 %, about 0\.5 % per hour for \d+ hours$/);
    assert.ok(cleaned.found.evidence.hours <= 29, `${cleaned.found.evidence.hours} hours`);
    // a fall of less than half is no restart, and one that nearly nothing came after is no new rise
    assert.match(memory([...flat(60, 60), ...ramp(40, 60, 90), ...ramp(30, 78, 95)]).found.title, /for 12 hours$/);
    for (const values of [[...flat(60, 60), ...ramp(40, 60, 98), ...flat(30, 82)], [...flat(60, 60), ...ramp(40, 60, 98), ...ramp(24, 80, 84)]]) {
        const one = memory(values);
        assert.equal(one.found.evidence.shape, 'level');
        assert.match(one.found.title, /^Memory went up to 98 % from about 60 % earlier, 8[24] % at 12:00 pm on 17 Dec$/);
        assert.equal(one.advice.summary, 'Memory use went up earlier.');
    }
});

test('each rule for the words of a rise has a series that needs it', () => {
    const even = (n, level) => Array(n).fill(level);
    const cases = [
        // where the rise starts
        [memory, [...even(20, 74), 73, ...ramp(10, 73, 80)], /for about an hour, from about 74 % to 80 %/],
        [memory, [...flat(10, 77), ...after(7, 73), ...ramp(10, 73, 86)], /for about an hour, from about 77 % to 86 %/],
        [memory, [...flat(60, 60), ...ramp(30, 60, 90), ...ramp(40, 70, 94)], /for 6 hours, from about 71 % to 94 %/],
        [memory, [...even(30, 69), ...ramp(10, 69, 72), ...ramp(7, 72, 95)], /17\.5 % per hour for about an hour, from about 72 % to 95 %/],
        // nearly nothing came after the last fall, and the level the rise began at
        [disk, [...even(50, 76), ...ramp(45, 76, 96), ...after(10, 74)], /^Disk went up to 96 % from about 76 % earlier, 75 % at 12:00 pm/],
        [disk, [...even(40, 73), ...ramp(20, 73, 79), ...flat(7, 76)], /^Disk went up to 79 % from about 73 % earlier, 76 % at 12:00 pm/],
        [memory, [...flat(20, 60), ...flat(25, 90), ...flat(10, 20), ...ramp(10, 20, 88), ...flat(40, 88)], /^Memory went up to 88 % from about 20 % earlier/],
        // no "over by": that time would be the end of the second rise, and the 99 % came before it
        [memory, [...flat(30, 72), ...ramp(15, 72, 82), ...ramp(12, 91, 99), ...even(10, 99), ...ramp(8, 74, 83), ...even(14, 83)], /^Memory went up to 99 % from about 72 % earlier, 83 % at .*, is 83 %\.$/],
        // what counts as a jump, and which ones are told
        [memory, [...flat(10, 73), ...flat(5, 80), ...ramp(4, 80, 99)], /It did not go up evenly/],
        [memory, [...even(10, 68), ...even(15, 71), ...ramp(8, 71, 84), 99], /It did not go up evenly/],
        [disk, [...even(60, 68), ...even(6, 69), 70, 71, 71, 72, 70, 70, 71, 71, 71, 71, 72, 70, ...even(8, 72)], /It did not go up evenly/],
        [disk, [...even(90, 47), ...ramp(20, 47, 74), ...flat(6, 99), ...even(30, 99)], /Part of it came at once and part of it at other times.*In the 6 hours before/],
        [memory, [...flat(20, 73), ...after(11, 76), 98], /^Memory went up from 76 % to 98 %.*These averages do not show/],
        [memory, [50, 58, 66, 74, 82, 90].flatMap((level) => flat(20, level)), /Part of it came at once and part of it at other times/],
        [memory, [50, 60, 70, 80].flatMap((level) => flat(30, level)), /in more than one jump.*In the 6 hours before 12:00 pm on 17 Dec it went from 70 % to 80 %/],
        // not even: most of it late, or in two averages
        [memory, [...flat(60, 79), ...ramp(11, 79, 82), ...ramp(15, 82, 99), ...flat(10, 99)], /It did not go up evenly/],
        [memory, [...flat(10, 47), ...ramp(11, 47, 71), ...after(6, 86)], /It did not go up evenly/],
        [memory, [...flat(10, 52), ...ramp(5, 52, 80), 99, 99], /It did not go up evenly/],
        // a slow climb keeps the sentence when it says more than the rate, and a faster one keeps "stayed"
        [disk, [...flat(30, 73), ...ramp(40, 73, 78), ...ramp(6, 78, 79)], /about 0\.13 % per hour.*In the 6 hours before .* it went from 78 % to 79 %/],
        [disk, [...even(10, 82), ...ramp(20, 82, 98), ...ramp(8, 98, 99)], /about 0\.6 % per hour.*In the 6 hours before .* it stayed at about 99 %/]
    ];
    for (const [read, values, words] of cases) { const { found } = read(values); assert.match(`${found.title} | ${found.explanation}`, words); }
    // missing readings: a jump is never measured over them, and they are said once
    for (const [values, at, hours] of [[[...flat(10, 64), ...after(8, 70), ...flat(5, 85)], 10, 3], [[...even(10, 75), ...ramp(3, 75, 99), ...even(5, 99)], 10, 2]]) {
        const { found } = drift('memory', slept(values, at, hours));
        assert.match(found.explanation, /Singapore time\. There are no readings for part of that time, so nobody can tell how fast it went up\. The newest average/);
    }
    // a level is told by its own two numbers
    assert.doesNotMatch(memory([...flat(30, 55), ...ramp(20, 55, 90), ...flat(80, 90)]).found.explanation, /In the 6 hours/);
});

test('one sentence says what the last 6 hours did, from the averages of those hours only', () => {
    const last = (one) => (/ In the 6 hours before .*$/.exec(one.explanation) || [''])[0];
    const climb = series([...flat(72, 60), ...ramp(72, 60, 84)], 10 * MINUTE);
    const at = (points) => detectors.detectDrift({ series: points, metric: 'memory', now: NOW, sensitivity: 3 });
    assert.equal(last(at(climb)), ' In the 6 hours before 12:00 pm on 17 Dec it went from 72 % to 84 %.');
    assert.equal(last(disk([...flat(100, 60).map((v) => 60 + (v - 60) / 4), 75, ...Array(27).fill(75.2)]).found), ' In the 6 hours before 12:00 pm on 17 Dec it stayed at about 75 %. At the speed of the newest 12 hours of these readings the disk would be full in about 2 hours.');
    // both ends are the same, and it was higher in between
    assert.equal(last(memory([...Array(90).fill(60), 86, ...Array.from({ length: 53 }, (_, i) => (i > 30 && i < 40 ? 92 : 86 + i * 0.01))]).found), ' In the 6 hours before 12:00 pm on 17 Dec it was between 86 % and 92 %.');
    // no sentence when an average of those hours is missing, the first one too, and one from before them does not matter
    assert.equal(last(at(climb.filter((p, i) => i !== 130))), '');
    assert.equal(last(at(climb.filter((p, i) => i !== 107))), '');
    assert.notEqual(last(at(climb.filter((p, i) => i !== 106))), '');
    // nor when the text has the numbers already: the whole rise came in those hours, or a slow climb gives its rate
    assert.equal(last(memory([...flat(120, 50), 86, ...after(23, 86)]).found), '');
    assert.equal(last(disk([...flat(60, 70), ...ramp(108, 70, 75)]).found), '');
    // the readings do not reach back that far
    assert.equal(last(at(climb.slice(-30))), '');
});

test('noise, and the end of a climb from before, are no jump; the biggest jump is the one that is named', () => {
    const rough = (n, from, to, times, start = 0) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n + times * wob(start + i));
    // the level moves up and down by almost as much as it rose
    const noisy = memory([...rough(20, 82, 82, 1), ...rough(20, 83, 83, 1, 20)]);
    assert.equal(noisy.found.evidence.shape, 'unsure', noisy.found.title);
    // the averages are counted from where the rise starts, not from a low one in the noise before it
    const late = memory([...rough(10, 80, 80, 2), ...rough(6, 80, 98, 2, 10)]);
    assert.equal(late.found.title, 'Memory went up from 81 % to 99 % between 11:00 am and 12:00 pm on 17 Dec');
    // the readings only reach back to the last part of a fast climb
    const tail = memory([...Array(10).fill(55), ...ramp(6, 55, 85), ...ramp(60, 85, 86)]);
    assert.equal(tail.found.title, 'Memory went up to 86 % from about 55 % earlier');
    const slow = memory([...rough(10, 82, 82, 0.25), ...rough(20, 82, 98, 0.25, 10), ...rough(40, 98, 98, 0.25, 30)]);
    assert.equal(slow.found.title, 'Memory went up to 98 % from about 82 % earlier');
    // a small rise right before a jump is no part of it
    const tight = memory([...Array(10).fill(70), 71.5, 73, ...Array(12).fill(98)]);
    assert.match(tight.found.explanation, /^Memory went up from about 73 % \(average from 10:00 am\) to about 98 % \(average from 10:10 am\)/);
});

test('a rise across a time without readings is not called sudden, because nobody measured how fast it was', () => {
    for (const values of [[...flat(60, 50), 86, 86.2], [...flat(60, 50), 86, ...after(20, 86)]]) {
        const one = drift('memory', slept(values, 60));
        assert.equal(one.found.evidence.shape, 'unsure');
        assert.match(one.found.title, /^Memory went up from (?:about )?50 % to 86 % between \d\d?:\d\d [ap]m(?: on 1[67] Dec)? and \d\d?:\d\d [ap]m on 17 Dec$/);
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
    assert.match(half.found.explanation, /Part of it came at once and part of it at other times\. There are no readings for part of that time\. The newest/);
    // it names the time without readings when nearly all of the rise came in it, else the whole time of the rise
    const named = drift('memory', slept([...flat(60, 50), 80, ...ramp(30, 80, 83)], 60));
    assert.match(named.found.title, /^Memory went up from 50 % to 80 % between 9:50 pm on 16 Dec and 7:10 am on 17 Dec$/);
    const wider = drift('memory', slept([...flat(60, 50), 80, ...ramp(30, 80, 88)], 60));
    assert.match(wider.found.title, /^Memory went up from 50 % to 87 % between 9:50 pm on 16 Dec and 11:30 am on 17 Dec$/);
    assert.match(wider.found.explanation, /nobody can tell how fast it went up/);
});

test('a rise that ended hours ago, and a level that is falling back, are not told as a climb that goes on', () => {
    const over = memory([...flat(72, 50), ...ramp(8, 50, 86), ...Array.from({ length: 64 }, (_, i) => 86 + i * 0.01)]);
    assert.equal(over.found.evidence.shape, 'level');
    assert.match(over.found.explanation, /Most of that rise was over by 1:\d\d am\./);
    const back = memory([...flat(100, 90), ...ramp(43, 92, 99), 85]);
    assert.equal(back.found.evidence.shape, 'level');
    assert.match(back.found.title, /^Memory went up to 99 % from about 90 % earlier, 85 % at 12:00 pm on 17 Dec$/);
    for (const one of [over, back]) {
        assert.doesNotMatch(one.all, CLIMB);
        assert.doesNotMatch(one.all, /restart/i);
        assert.equal(one.help.action, 'close-heavy-apps');
    }
    assert.doesNotMatch(back.all, /has been higher|is higher/, 'it is lower than it was');
    // almost all of it went away again: what is left is no sudden rise
    const gone = drift('disk', series([...flat(100, 40), ...ramp(20, 70, 96), ...flat(44, 96), 75.1, 75.1, 75.1, 75.2], HOUR));
    assert.equal(gone.found.evidence.shape, 'level');
    assert.match(gone.found.title, /^Disk went up to 96 % from about 40 % earlier, 75 % at 12:00 pm on 17 Dec$/);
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
    assert.ok(diskOpen >= 18 * HOUR && diskOpen <= 24 * HOUR, `disk: ${diskOpen / HOUR} hours after the rise ended`);
    for (const evidence of [{ shape: 'step' }, { shape: 'climb', hours: 3 }, { shape: 'level' }, { shape: 'unsure' }, {}]) {
        for (const subject of ['memory', 'disk']) {
            for (const action of Object.keys(advisor.ACTIONS)) {
                const all = texts(playbooks.helpFor({ detector: 'drift', kind: 'rising', subject, severity: 'warn', evidence }, { action }));
                assert.doesNotMatch(all, /back to normal|readings are normal again|closes by itself once|closes once/, `${subject}, ${action}`);
                assert.ok(all.includes(subject === 'disk' ? 'This incident can stay open for about two days after disk use stopped going up, and longer while the disk may be full soon' : 'This incident stays open until memory use goes down again, or until a System Admin presses **False alarm** on it.'), `${subject}, ${JSON.stringify(evidence)}, ${action}`);
                assert.match(all, /\*\*Hardware\*\* in the sidebar shows the level now/);
            }
        }
    }
    assert.match(texts(playbooks.helpFor({ detector: 'spike', kind: 'high', subject: 'memory', evidence: {} }, null)), /once memory use is back to normal/);
});

test('the numbers in the words fit each other: the rate, the hours and the two levels', () => {
    // the rate comes from the two levels, not from a line through a curve
    const curved = memory([...flat(72, 50), ...ramp(20, 50, 65), ...ramp(20, 65, 66), ...ramp(32, 66, 90)]);
    assert.match(curved.found.explanation, /has risen about 3\.3 % per hour for 12 hours, from about 51 % to 90 %/);
    assert.equal(curved.found.evidence.slopePerHour, 3.3, 'the page shows the same rate');
    const from = (one) => Number(/from about ([\d.]+) %/.exec(one.found.explanation)[1]);
    // a climb is told from its lowest average, so a dip before it cannot hide a part of the rise
    const dip = memory([...flat(72, 70), ...Array(10).fill(88), 66, 66, ...ramp(60, 66, 92)]);
    assert.equal(from(dip), 66);
    // the rate of a slow climb has two decimals: "0.1 % per hour for 96 hours" would be twice this rise
    const slow = disk([...flat(60, 70), ...ramp(108, 70, 75)]);
    assert.equal(slow.found.title, 'Disk creeping up: 75 %, about 0.05 % per hour for 96 hours');
    assert.equal(slow.found.evidence.slopePerHour, 0.05);
    assert.ok(fs.readFileSync(require.resolve('../../frontend/admin/js/incidents.js'), 'utf8').includes("add('Rose', `${e.slopePerHour} ${unit} an hour`)"), 'the page shows that number as it is');
    // the level before a rise is one that was measured, not the middle between two levels
    assert.match(memory([...flat(11, 33), ...flat(10, 62), ...ramp(18, 62, 90), ...flat(62, 99)]).found.title, /^Memory went up to 99 % from about 33 % earlier$/);
    // two levels that round to the same number keep a decimal
    assert.deepEqual(detectors.levelsText(81.6, 82.4), ['81.6 %', '82.4 %']);
    // the title rounds the number the evidence keeps, as the advice does: 84.46 is saved as 84.5
    const both = memory([...flat(143, 50), 84.46]);
    assert.match(both.found.title, /to 85 % between/);
    assert.match(both.advice.summary, /to 85 % between/);
    // hours that are few keep a decimal, so the rate times the hours gives the rise
    assert.match(memory([...flat(100, 60), ...ramp(10, 60, 82)]).found.title, /^Memory creeping up: 82 %, about 13 % per hour for 1\.7 hours$/);
});

test('the words never say "now", and a title names the time of its newest average when that is old', () => {
    const climb = series([...flat(72, 60), ...ramp(72, 60, 84)], 10 * MINUTE);
    const at = (points, minutes) => detectors.detectDrift({ series: points, metric: 'memory', now: NOW + minutes * MINUTE, sensitivity: 3 });
    // the average from 12:00 ends at 12:10, and two more averages end at 12:30
    // the clock of the PC was set back: the two times stay in order
    assert.match(at(series([...flat(143, 50), 86], 10 * MINUTE), -60).title, /between 11:50 am and 12:00 pm on 17 Dec$/);
    assert.match(at(climb, 30).title, /^Memory creeping up: 84 %, about/);
    assert.equal(at(climb, 31).title, 'Memory crept up to 84 % by 12:00 pm on 17 Dec, about 2 % per hour');
    const back = series([...flat(100, 90), ...ramp(43, 92, 99), 85], 10 * MINUTE);
    for (const found of [at(climb, 0), at(climb, 360), at(back, 0), at(back, 360), at(series([...flat(120, 50), 86, ...after(23, 88)], 10 * MINUTE), 360)]) {
        assert.doesNotMatch(`${found.title} ${found.explanation}`, /\bnow\b/);
        assert.match(found.explanation, /average,? from 12:00 pm on 17 Dec/, 'the day too, because the text is read days later');
        assert.ok(found.title.length <= 90 && !found.title.endsWith('...'), found.title);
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
    // the times of a rise are only shown when both read like times. An incident from before 26 December 2026 has them as 23:00
    const times = { riseFrom: '11:00 pm on 16 Dec', riseTo: '1:00 am on 17 Dec' };
    const said = (evidence) => { const incident = { ...step, subject: 'disk', evidence }; return `${advisor.ruleAdvice(incident).summary}\n${texts(playbooks.helpFor(incident, null))}`; };
    assert.match(said({ shape: 'step', before: 60, after: 75, ...times }), /suddenly from about 60 % to 75 % between 11:00 pm on 16 Dec and 1:00 am on 17 Dec\.\n[\s\S]*between about \*\*11:00 pm on 16 Dec\*\* and \*\*1:00 am on 17 Dec\*\*/);
    assert.match(said({ shape: 'step', before: 60, after: 75, riseFrom: '23:00 on 16 Dec', riseTo: '01:00' }), /between 23:00 on 16 Dec and 01:00\.\n[\s\S]*between about \*\*23:00 on 16 Dec\*\* and \*\*01:00\*\*/);
    for (const bad of [{ ...times, riseFrom: '**x** {busiest}' }, { ...times, riseTo: undefined }, { riseTo: '1:00 am' }]) {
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
    assert.match(settings.DETECTORS.find((d) => d.key === 'drift').description, /^Memory use that climbs for hours, or jumps up, and disk use that does so and could fill the disk soon$/);
});
// <Jun Kai end>
