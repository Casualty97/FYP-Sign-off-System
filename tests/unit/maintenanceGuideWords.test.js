// Owner: Role 3, Jun Kai.
// Unit tests for the words and the drawing of the step by step help for a "Database slow" incident
// (frontend/admin/js/maintenanceGuide.js). The page script runs here as it is, with the page's own escape functions.
// Every guide object is made from saved steps by the real rules (backend/features/maintenance/guideRules.js), so a field
// that the page reads under another name than the rules give it fails here. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rules = require('../../backend/features/maintenance/guideRules');
const { diagnose } = require('../../backend/features/maintenance/serverDiagnosis');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
// In the order of admin.html: the new file is loaded directly above maintenanceIncidents.js, so a name of that file
// which is used while this one loads fails here
const ctx = vm.createContext({ document: { getElementById: () => null }, incidentText: String });
vm.runInContext('var window = globalThis;', ctx);
vm.runInContext(read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0], ctx, { filename: 'analysis.js' });
vm.runInContext(read('vips.js').match(/function escapeHtmlSafe\(value\) \{[\s\S]*?\n\}/)[0], ctx, { filename: 'vips.js' });
vm.runInContext(read('incidents.js').match(/function incidentStepHtml\(text, busiest\) \{[\s\S]*?\n\}/)[0], ctx, { filename: 'incidents.js' });
const SOURCE = read('maintenanceGuide.js');
const guide = vm.runInContext(`${SOURCE}\nmaintenanceGuide;`, ctx, { filename: 'maintenanceGuide.js' });
vm.runInContext(read('maintenanceIncidents.js'), ctx, { filename: 'maintenanceIncidents.js' });

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-17T06:00:00.000Z');
const at = (min, sec = 0) => T0 + min * MIN + sec * 1000;
const iso = (ms) => new Date(ms).toISOString();
const clock = (ms) => new Date(ms).toISOString().slice(11, 16); // at(14) is written "06:14"
const EVERY = 300, MAX_AGE = 11 * MIN, JUMP = 5000;

// health rounds: quick up to 06:09, slow from 06:14 on. The incident opened at 06:16:05
const round = (time, ms) => ({ at: iso(time), results: [{ key: 'database', status: ms === null ? 'down' : 'ok', latencyMs: ms }] });
const EVIDENCE = { metric: 'database_latency', value: 1310, baseline: 11, spread: 1, unit: 'ms', runs: 3, since: iso(at(14)) };
const HOUR = Array.from({ length: 14 }, (_, i) => round(at(-56 + 5 * i), 11));
const SLOW = [round(at(14), 1240), round(at(15), 1310), round(at(16), 1190)];
const OPENED = at(16, 5), STARTED = at(-300);
const askedOf = (more = {}) => rules.timeAsked({ runs: [...HOUR, ...SLOW], openedAt: iso(OPENED), since: EVIDENCE.since, closed: false, maxAgeMs: MAX_AGE, now: at(31), ...more });
const ASKED = askedOf();
const reading = (min, ms, more = {}) => ({ ms, failed: ms === null, line: 500, usual: 11, at: at(min), steady: at(min) - STARTED, pid: 4120, started: STARTED, rounds: 'ok', ...more });

// The four record checks, each made by its own rule. recordsFor() in guideRecords.js adds the time it was read at
const READ = { readAt: at(31) };
const run = (start, end, more = {}) => ({ startedAt: iso(start), finishedAt: end === null ? null : iso(end), status: end === null ? 'running' : 'done', live: end === null, restarted: false, ...more });
const archive = (rows, more = {}) => ({ ...rules.archiveOutcome({ asked: ASKED, rows, busy: Array.isArray(rows) && rows.some((r) => r && r.live), now: at(31), ...more }), ...READ });
const job = (time, action) => ({ at: iso(time), action });
const exported = (rows, more = {}) => ({ ...rules.exportsOutcome({ asked: ASKED, rows, keptFrom: at(-365 * 24 * 60), ...more }), ...READ });
const lines = (pid, change = () => ({})) => Array.from({ length: 27 }, (_, i) => {
    const time = OPENED - 10 * MIN + i * 30000;
    return {
        at: iso(time), pid, started: iso(STARTED), mono: time - STARTED, spanMs: 30000, cpu: 4, cpuMs: 1200, cores: 8, loopP99Ms: 12, loopMaxMs: 30, rssMb: 200, pcMemMb: 16000,
        heapMb: 60, heapLimitMb: 4000, queued: {}, limits: { main: 10 }, watched: ['main'], ...change(i)
    };
}).filter((reading) => !reading.lost);
const SLOW_DATABASE = { detector: 'services', kind: 'slow', subject: 'database', opened_at: iso(OPENED) };
const servers = (readings = {}, more = {}) => ({
    ...rules.serversOutcome({ asked: ASKED, openedAt: iso(OPENED), keptFrom: at(-3 * 24 * 60), now: at(31), diagnosis: diagnose(SLOW_DATABASE, { admin: lines(4120), kiosk: lines(4200), ...readings }, more.now || at(31)), ...more }), ...READ
});
const EACH_MINUTE = Array.from({ length: 23 }, (_, i) => ({ at: iso(at(9 + i)), cpu: 20, memory: 60 }));
const pc = (rows, more = {}) => ({ ...rules.pcOutcome({ asked: ASKED, rows, lines: { cpu: 70, memory: 80 }, stepSeconds: 60, keptFrom: at(-30 * 24 * 60), ...more }), ...READ });
const CLEAR = { archive: archive([]), exports: exported([]), servers: servers(), pc: pc(EACH_MINUTE) };
const RUNNING = { archive: archive([run(at(11), null)]) };
const POOL = servers({ kiosk: lines(4200, (i) => (i === 15 ? { queued: { main: 3 } } : {})) });
const BUSY = pc(EACH_MINUTE.map((s, i) => (i === 10 ? { ...s, cpu: 91, memory: 85 } : s)));

// the incident row and its events as the store gives them. A step is saved in the nine fields of the contract
let lastId = 100;
const event = (time, type, detail = {}) => ({ id: ++lastId, type, at: iso(time), detail });
const step = (min, did, more = {}) => event(at(min), 'guide', JSON.parse(JSON.stringify({ v: 1, opening: OPENED, did, asked: null, checks: [], reading: null, result: null, archive: null, waits: null, ...more })));
const opened = () => event(OPENED, 'opened');
const startedWith = (first, more = {}) => step(31, 'start', { asked: ASKED, checks: Object.values({ ...CLEAR, ...more }), reading: first });
const started = (ms = 1240, more = {}) => startedWith(reading(31, ms), more);
const answered = (min, key, answer) => step(min, 'answer', { checks: [rules.answerOutcome(key, answer)] });
// "Check the database again" at 06:46, compared with the reading before it by the rules
const rechecked = (after, before = reading(31, 1240), more = {}, jump = JUMP) => step(46, 'recheck', { reading: after, result: rules.compare(before, after, jump), ...more });
const INCIDENT = {
    id: 42, status: 'open', detector: 'services', kind: 'slow', subject: 'database', title: 'Database slow: 1310 ms, usually 11 ms', evidence: EVIDENCE,
    opened_at: iso(OPENED), last_seen_at: iso(at(31)), resolved_at: null, resolved_by: null
};
const CLOSED = { status: 'resolved', resolved_at: iso(at(56)), resolved_by: 'auto' };
// made when it is used, because the events are put in order by their id
const closing = (detail = { auto: true }) => event(at(56), 'resolved', detail);
const RESTART_STEP = 'If it stays slow for an hour, restart MySQL by hand at a quiet time: **Services**, right-click **MySQL84**, **Restart**.';

// The guide object of section 2 of the contract: next and summary come from the rules, the outer fields are written here
const newestAt = (events) => events.reduce((last, e) => Math.max(last, Date.parse(e.at)), at(31));
function guideOf(events, row = {}, outer = {}, when = {}) {
    const incident = { ...INCIDENT, ...row }, closed = incident.status === 'resolved';
    const now = when.now || newestAt(events), busy = when.busy || false;
    const opening = rules.openingOf(incident, events).start;
    const state = rules.stateOf(events, opening);
    return {
        v: rules.RULES_VERSION, refused: null, opening, closed, pressing: false, stepsLeft: 40 - state.steps.length - state.unread, readingAt: null, every: EVERY, clearAfter: 10,
        mysql: 'service', restartStep: RESTART_STEP, next: rules.nextStep(state, { closed, busy, now, maxAgeMs: MAX_AGE }),
        summary: rules.summaryOf({ incident, events, busy, now, maxAgeMs: MAX_AGE }), ...outer
    };
}

// everything that was drawn in this file is kept, for the test of the words that no sentence may hold
const shown = [];
const VIEW = { now: at(60), clock, sending: null, unsaved: null, notice: null, local: false };
const html = (g, view = {}) => { const out = guide.panel(g, { ...VIEW, ...view }); shown.push(out); return out; };
// the words of a piece of the page, without its tags
const words = (text) => String(text).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const say = (g, view) => words(html(g, view));
const acts = (text) => [...String(text).matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `"${part}" is missing in: ${text}`));
const hasNot = (text, ...parts) => parts.forEach((part) => assert.ok(!text.toLowerCase().includes(part.toLowerCase()), `"${part}" stands in: ${text}`));

const count = (text, part) => text.split(part).length - 1;
// what is drawn for one check: its tag, its sentence and its small lines. It is kept with the drawn pages too
const line = (check) => { const l = guide.checkLine(check, { every: EVERY }, VIEW); shown.push([l.tag, l.text, ...l.small.filter(Boolean)].join(' ')); return shown[shown.length - 1]; };
const FACTS = { start: at(11), end: at(43), readAt: at(31), at: at(46), from: at(31), to: at(46), closedAt: at(56), clearAfter: 10, retryAt: at(62), since: at(40), reason: 'test', n: 2, day: '12 December', around: at(14), first: 'no export' };
// the codes of the routes and of the guide object that the rules do not list
const CONTRACT = {
    refusal: ['bad-request', 'not-found', 'busy', 'unreadable', 'no-guide', 'other-opening', 'full', 'nothing-to-check', 'nothing-new', 'answered', 'not-offered', 'closed', 'not-started', 'wait', 'failed', 'no-answer'],
    saved: ['yes', 'not-sure', 'no', 'too-big'], refused: ['no-opening', 'error'], noGuide: ['test', 'other-kind', 'false-alarm', 'no-opening']
};

test('every code of the rules and of the routes has words of its own, and an unknown code is a sentence too', () => {
    for (const [list, codes] of Object.entries({ ...rules.CODES, ...CONTRACT })) {
        // the table itself, so a code that only gets the stand in sentence fails here
        assert.deepEqual(Object.keys(guide.WORDS[list]).sort(), [...codes].sort(), list);
        for (const code of codes) {
            const text = guide.say(list, code, FACTS, VIEW);
            assert.ok(text.length > 2 && text !== guide.UNKNOWN, `${list}.${code}: ${text}`);
        }
    }
    for (const [list, code] of [['reason', 'new-code'], ['no-list', 'lead'], ['reason', 'constructor'], ['reason', '__proto__'], ['reason', undefined], ['reason', ['staff']], ['WORDS', 'reason'], ['button', 'backup']]) {
        assert.equal(guide.say(list, code, FACTS, VIEW), guide.UNKNOWN, `${list}.${code}`);
    }
    // a time that is missing, or that the page cannot write, is said as that
    assert.equal(guide.say('ended', 'known', { start: at(11), end: null }, VIEW), 'An archive ran from 06:11 to a time that is not recorded.');
    assert.equal(guide.say('ended', 'known', { start: at(11), end: at(20) }, { clock: () => '' }), 'An archive ran from a time that is not recorded to a time that is not recorded.');
    assert.equal(guide.say('ended', 'running', { start: at(11) }, VIEW), 'An archive run started at 06:11 and was still running when this was read.');
    // a sentence that is made from facts is still a sentence without them
    assert.equal(guide.say('next', 'restart'), 'This is the last step.');
    // a question, a reason and a button for every answer of the rules, for each step that a person does
    for (const key of ['backup', 'disk', 'restart']) {
        assert.deepEqual(Object.keys(guide.WORDS.button[key]), rules.CODES[key], key);
        assert.ok(guide.WORDS.why[key].length > 20 && Object.values(guide.WORDS.button[key]).every((label) => label.length > 1), key);
    }
    assert.deepEqual(Object.keys(guide.WORDS.ask), rules.CHECKS);
    assert.equal(guide.VERSION, rules.RULES_VERSION);
});

test('a code that this page does not know is a sentence in every place a code is drawn, never an empty line and never the code', () => {
    const lead = guideOf([opened(), started(1240, { ...RUNNING, exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: POOL, pc: BUSY }),
        rechecked(reading(46, 900), undefined, { archive: { code: 'not-known', at: at(46) }, waits: { code: 'still', from: at(31), to: at(46) } })], {}, {}, { busy: true });
    const unread = guideOf([opened(), started(1240, { archive: archive(null) })]);
    const shut = guideOf([opened(), started(), answered(33, 'backup', 'no'), closing()], CLOSED);
    for (const base of [lead, unread, shut]) hasNot(say(base), guide.UNKNOWN);
    const places = [
        [lead, (g) => { g.summary.leads[0].runs[0].ended = 'new-code'; }], [lead, (g) => { g.summary.leads[0].runs[0].order = 'new-code'; }], [lead, (g) => { g.summary.leads[0].key = 'new-code'; }],
        [lead, (g) => { g.summary.leads[1].jobs[0].kind = 'new-code'; }], [lead, (g) => { g.summary.leads[2].seen = ['new-code']; }], [lead, (g) => { g.summary.leads[3].over = ['new-code']; }],
        [lead, (g) => { g.summary.steps[1].result.result = 'new-code'; }], [lead, (g) => { g.summary.steps[1].result.after = 'new-code'; }],
        [lead, (g) => { Object.assign(g.summary.steps[1].result, { result: 'unknown', reason: 'new-code' }); }], [lead, (g) => { Object.assign(g.summary.steps[1].result, { result: 'better', before: 'new-code' }); }],
        [lead, (g) => { g.summary.archive.code = 'new-code'; }], [lead, (g) => { g.summary.waits.code = 'new-code'; }], [lead, (g) => { g.next.next = 'new-code'; }],
        [lead, (g) => { g.next.leftOut[0].reason = 'new-code'; }], [lead, (g) => { g.next.leftOut[0].key = 'new-code'; }], [lead, (g) => { g.summary.blindSpots[0] = 'new-code'; }],
        [unread, (g) => { g.summary.notKnown[0].reason = 'new-code'; }], [shut, (g) => { g.summary.closing = 'new-code'; }], [shut, (g) => { g.summary.clear.find((c) => c.key === 'backup').answer = 'new-code'; }],
        [shut, (g) => { g.summary.clear.find((c) => c.key === 'backup').outcome = 'new-code'; }],
        // the rows of a check this page does not know are not worded as exports
        [lead, (g) => { g.summary.leads[1].key = 'new-code'; }]
    ];
    places.forEach(([base, change], i) => {
        const g = JSON.parse(JSON.stringify(base));
        change(g);
        const out = html(g);
        has(words(out), guide.UNKNOWN);
        hasNot(out, 'new-code');
        assert.doesNotMatch(out, /<(p|li|small|span|b|button)[^>]*><\/\1>/, `place ${i}`);
    });
    // a code with the name of something every object has is unknown too
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
        const g = JSON.parse(JSON.stringify(shut));
        Object.assign(g.next, { next: name, again: [name], leftOut: [{ key: name, reason: name }] });
        Object.assign(g.summary, { closing: name, blindSpots: [name] });
        Object.assign(g.summary.clear[0], { key: name, reason: name });
        g.summary.steps[0].reading.rounds = name;
        hasNot(html(g), 'native code', 'function', '[object', name);
        const compared = JSON.parse(JSON.stringify(lead));
        compared.summary.steps[1].result.clock = name;
        hasNot(html(compared), 'native code', 'function', '[object', name);
    }
    // a hole in a list is passed over
    const holes = JSON.parse(JSON.stringify(lead));
    const [first, { leads }] = [holes.summary.steps[0], holes.summary];
    for (const list of [leads, holes.summary.clear, holes.summary.notKnown, holes.summary.steps, holes.summary.blindSpots, holes.next.leftOut, holes.next.again, leads[0].runs, leads[1].jobs, leads[2].seen, leads[3].over, first.checks]) list.unshift(null);
    assert.equal(words(html(holes)), words(html(lead)));
});

test('before the first press: how many checks were slow and when it opened, and one button', () => {
    const [out, text] = [html(guideOf([opened()])), say(guideOf([opened()]))];
    has(text, 'Work through it', 'Confirmed: at least 3 database checks in a row were slow, and the incident opened at 06:16. The cause is not known.', 'It changes no setting and stops nothing.');
    hasNot(text, 'began', '06:14', 'Next step', 'keeps no record of these', 'no further step');
    has(out, '<div class="mt-next mt-walk" tabindex="-1" role="group" aria-label="Work through it"><h5>Work through it</h5>', '<div class="mt-btns"><button type="button" class="mt-btn is-main" data-act="guide-checks">Start the checks</button></div>');
    assert.deepEqual(acts(out), ['guide-checks']);
    has(say(guideOf([opened()], { evidence: { ...EVIDENCE, runs: 1 } })), 'at least 1 database check in a row was slow');
    has(say(guideOf([opened()], { evidence: null })), 'How many database checks in a row were slow is not recorded, and the incident opened at 06:16.');
});

test('a closed incident says how it closed, and its checks only look in the records', () => {
    const closed = (detail) => guideOf([opened(), closing(detail)], CLOSED);
    has(say(closed()), "This incident closed at 06:56, because the alarm had been quiet for long enough (10 minutes with today's setting). That does not say why it was slow.",
        'It reads records only', 'Steps about what is happening right now are left out, because the incident is closed.');
    assert.deepEqual(acts(html(closed())), ['guide-checks']);
    has(say(closed({ auto: true, reason: 'detector-off' })), 'This incident was closed at 06:56, because its check was switched off. That does not show that the database recovered.');
    has(say(closed({ by: 'an admin' })), 'A person closed this incident at 06:56. That does not say why it was slow.');
    has(say(closed({})), 'This incident closed at 06:56. How it closed is not recorded.');
    has(say({ ...closed(), clearAfter: null }), 'because the alarm had been quiet for long enough. That does not say why it was slow.');
    hasNot(say(guideOf([opened()])), 'closed');
    // the saved results of a closed incident: the database is not timed again, and an archive that still ran can be asked about
    const after = guideOf([opened(), started(1240, RUNNING), closing()], CLOSED);
    assert.deepEqual(acts(html(after)), ['guide-checks', 'guide-answer-backup-yes', 'guide-answer-backup-no', 'guide-answer-backup-not-found-out']);
    has(html(after), 'data-act="guide-checks">Try these again</button>');
    has(say(after), 'These can be tried again: Archive.', 'Task Manager: left out, because the incident is closed, and steps about what is happening right now are only offered while it is open.');
    hasNot(say(after), 'does not show that it will last');
});

test('an archive that still runs is a lead that is not proven, and the next step is to let it finish', () => {
    const g = guideOf([opened(), started(1240, RUNNING)], {}, {}, { busy: true });
    const [out, text] = [html(g), say(g)];
    has(text, '1 lead so far. A lead is not proof.', 'A lead, not proven An archive run started at 06:11 and was still running when this was read, at 06:31. Which came first cannot be told.',
        "The database is only checked every 5 minutes with today's setting, so the checks that are kept do not show the order more exactly.",
        'Next step: A visitor data archive is running or being prepared, or it was when the app last looked. Let it finish, and do not restart the server or MySQL while it runs.',
        'Restart of MySQL: left out, because an archive is running, and a restart would break it off.');
    hasNot(text, 'Try these again', 'The records do not explain it');
    // the button that checks the database asks about the archive again too, so no second button does
    assert.deepEqual([g.next.again, acts(out)], [['archive'], ['guide-recheck']]);
    has(out, '<li data-v="lead"><span class="mt-inv-here">A lead, not proven</span>', 'class="mt-btn is-main" data-act="guide-recheck">Check the database again</button>');
    const over = guideOf([opened(), started(1240, RUNNING)]);
    assert.equal(over.next.next, 'recheck');
    has(say(over), 'Next step: The app is not working on an archive any more. Check the database again to see how it answers now.');
    has(say({ ...g, every: 30 }), "every 30 seconds with today's setting");
    has(say({ ...g, every: null }), 'The database is only checked from time to time, so');
});

test('with nothing found the records do not explain it, the four checks stand as cleared and the first question is asked', () => {
    const g = guideOf([opened(), started()]);
    const [out, text] = [html(g), say(g)];
    has(text, 'Confirmed: at least 3 database checks in a row were slow. The slow answers began between 06:09 and 06:14. The records do not explain it.',
        'Nothing recorded Archive: none was recorded from 06:09 to 06:31 when the app looked at 06:31.', 'Nothing recorded Exports and clean ups: none was recorded from 05:39 to 06:31 when the app looked at 06:31.',
        'Kiosk servers: in their own readings from 06:06 to 06:18 no request waited for a database connection, and neither server was blocked, at a full core or restarted.',
        'Nothing recorded Server PC: every sample that is recorded from 06:09 to 06:31 was under the amber lines (CPU 70%, memory 80%).',
        'Next step: Ask IT whether a backup or other work on the database was planned around 06:14. Why this step: A backup reads the whole database, and the app keeps no record of backups.',
        'The app keeps no record of these, so none of them is ruled out:', 'These steps follow the same rules every time. They use no AI, start nothing by themselves and prove no cause.');
    hasNot(text, 'none ran', 'lead', 'gave no result', 'opened at', 'Not asked', 'not looked at', 'no further step');
    assert.equal(count(out, 'data-v="clear"'), 4);
    assert.deepEqual(acts(out), ['guide-answer-backup-yes', 'guide-answer-backup-no', 'guide-answer-backup-not-found-out', 'guide-recheck']);
    has(out, '<button type="button" class="mt-btn" data-act="guide-answer-backup-not-found-out" data-key="backup" data-answer="not-found-out">I could not find out</button>',
        'class="mt-btn" data-act="guide-recheck">Check the database again</button>');
    assert.deepEqual(rules.CODES.blindSpots.filter((code) => text.includes(guide.WORDS.blindSpots[code])), rules.CODES.blindSpots);
    has(text, 'whether an archive preview ran (it reads the same records as an archive and leaves no row)');
    // an answer of staff is no check of the records: it is not counted as one, and next to a lead from it the records are not the last word
    const open = say(guideOf([opened(), started(), answered(33, 'backup', 'not-found-out')]));
    has(open, 'The slow answers began between 06:09 and 06:14. The records do not explain it.', 'Not known Staff could not find out');
    hasNot(open, 'gave no result');
    const led = say(guideOf([opened(), started(), answered(33, 'backup', 'yes')]));
    has(led, '1 lead so far. A lead is not proof.');
    hasNot(led, 'The records do not explain it');
});

test('a check that could not be read has its own words and colour, and can be tried again above the next step', () => {
    const g = guideOf([opened(), started(1240, { archive: archive(null), exports: exported(null), servers: servers({}, { now: OPENED + 30000 }) })]);
    const [out, text] = [html(g), say(g)];
    has(text, '3 checks of the records gave no result. This does not mean that nothing ran.',
        'Could not be read Whether a visitor data archive ran at the time: could not be read completely, so nothing is said about it. This does not mean that nothing ran.',
        "Too early Whether requests were held up inside the kiosk's own servers: cannot be told yet. The readings of this time are saved by 06:19. Try again then.",
        'These can be tried again: Archive, Exports and clean ups and Kiosk servers. You can check by hand: a System Admin can open Visitor Data Archive for the archive runs and Audit Logs for the exports.',
        'Restart of MySQL: left out, because it is not known whether an archive is running, and a restart would break one off.');
    hasNot(text, 'The records do not explain it', 'being prepared');
    assert.deepEqual([count(out, 'data-v="unknown"'), count(out, 'data-v="clear"')], [3, 1]);
    for (const [, li] of out.matchAll(/<li data-v="unknown">(.*?)<\/li>/g)) hasNot(li, 'Nothing recorded', 'none was recorded', 'was under');
    assert.deepEqual(acts(out), ['guide-checks', 'guide-answer-backup-yes', 'guide-answer-backup-no', 'guide-answer-backup-not-found-out', 'guide-recheck']);
    assert.ok(out.indexOf('Try these again') > 0 && out.indexOf('Try these again') < out.indexOf('Next step:'), 'what can be tried again stands above the next step');
    // the reasons that are final are not offered again
    const final = guideOf([opened(), started(1240, { pc: pc(EACH_MINUTE.slice(0, 11)), exports: exported([], { keptFrom: at(20) }), servers: servers({ kiosk: null }) })]);
    has(say(final), 'Could not be established Whether the whole server PC was busy: cannot be told, because what is recorded does not cover the whole time or does not show when the slow answers began.',
        'Could not be established Whether an export, a download or a clean up started near it: cannot be told, because the records of that time may already be deleted.',
        'These can be tried again: Kiosk servers.');
    hasNot(say(final), 'by hand', 'are saved by');
    // only the check of the servers waits for readings to be saved
    hasNot(line({ ...archive(null), retryAt: at(40) }), 'are saved by');
    has(line(archive([], { busy: true })), 'Too early Whether a visitor data archive ran at the time: cannot be told yet. An archive is being prepared, or one has no end saved yet. Try again in a moment.');
});

test('an export, waiting requests and a busy PC are leads, worded by what their records stand for', () => {
    const jobs = [job(at(2), 'DATA_EXPORT_PLEDGES'), job(at(5), 'RETENTION_CLEANUP_RUN'), job(at(12), 'DATA_EXPORT_FEEDBACK_FULL'), job(at(13), 'DOWNLOAD_EXCEL'), job(at(16), 'DOWNLOAD_LOST_FOUND_CSV'), job(at(20), 'DELETE_ARCHIVE_BY_DATE')];
    const all = exported(jobs);
    assert.deepEqual([all.count, all.jobs.map((j) => j.kind)], [6, ['export-started', 'download-asked', 'download-done', 'delete-done']]);
    has(line(all), 'A lead, not proven An export was started at 06:12. Its end is not recorded. Whether that was before or after the slow answers began cannot be told.',
        'A download was asked for at 06:13. Whether it ran is not recorded.', 'A download was done at 06:16. Its start is not recorded.', 'A delete of archived records was done at 06:20. Its start is not recorded.',
        '6 are recorded for this time, and 4 of them are shown.');
    // a job whose row was written at its end has no place against the slow answers, and gets no sentence about one
    hasNot(line(all), 'running', 'At least', 'only a part', 'DATA_EXPORT', guide.UNKNOWN, 'not recorded. That is');
    // a list that was cut is only a part of what there was
    has(line({ ...all, cut: true }), 'At least 6 are recorded for this time, and 4 of them are shown. There were more records of this time than were read, so this is only a part of them.');
    has(line(exported(jobs.slice(0, 2))), 'An export was started at 06:02. Its end is not recorded. That is before the slow answers began. A clean up was started at 06:05.');
    has(line(exported([job(at(20), 'DATA_EXPORT_PLEDGES')])), 'An export was started at 06:20. Its end is not recorded. That is after the first slow check.');
    hasNot(line(exported(jobs.slice(0, 2))), 'are recorded for this time');
    const kind = (code) => guide.say('kind', code, FACTS, VIEW);
    hasNot(kind('download-asked'), 'started');
    hasNot(kind('delete-done'), 'started');
    hasNot(kind('export-started'), 'ran ', 'running');
    // what was measured inside the servers, and what the readings leave open
    has(line(POOL), 'A lead, not proven The readings from inside the kiosk servers show that requests waited for a free database connection.');
    hasNot(line(POOL), 'may not come from MySQL', 'Not known from the readings');
    const blocked = servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})), kiosk: lines(4200, (i) => (i === 12 ? { lost: true } : {})) });
    assert.deepEqual([blocked.seen, blocked.adminBlocked, blocked.notKnown.length > 0], [['blocked'], true, true]);
    has(line(blocked), 'show that a server was blocked and could not answer. The database is timed inside the admin server, so the slow answers may not come from MySQL.', 'Not known from the readings: whether ');
    has(say(guideOf([opened(), started(1240, { servers: blocked })])), 'Restart of MySQL: left out, because the readings show a blocked server that may be the admin server, and the database is timed inside that server, so MySQL may not be what was slow.');
    has(line(BUSY), 'A lead, not proven The server PC was busy: CPU reached 91% at 06:19 (amber line 70%) and memory reached 85% at 06:19 (amber line 80%).');
    // a figure that did not come with the check is said as missing
    assert.equal(line({ key: 'pc', outcome: 'lead', over: ['cpu'] }), 'A lead, not proven The server PC was busy: CPU reached a value that is not recorded at a time that is not recorded (amber line a value that is not recorded).');
    assert.equal(line({ key: 'pc', outcome: 'clear', from: at(9), to: at(31) }), 'Nothing recorded Server PC: every sample that is recorded from 06:09 to 06:31 was under the amber lines (CPU a value that is not recorded, memory a value that is not recorded).');
    has(say(guideOf([opened(), started(1240, { exports: all, servers: POOL, pc: BUSY })])), '3 leads so far. A lead is not proof.');
});

test('an archive run is worded by how its end is known and by where it lies against the slow answers', () => {
    has(line(archive([run(at(-20), at(20))])), 'A lead, not proven An archive ran from 05:40 to 06:20. It started before the last check that was not slow, and no end before the first slow check is recorded.');
    // an end that only its record gives may be later than the real one, so it is never said to have run at that time
    has(line(archive([run(at(-20), at(20), { restarted: null })])), 'An archive ran from 05:40 to 06:20 by its record. Nothing else confirms that end. It started before the last check that was not slow');
    hasNot(line(archive([run(at(-20), at(20), { restarted: null })])), 'was running', 'was already', 'The database is only checked');
    has(line(archive([run(at(10), at(12))])), 'By its record it ended before the first slow check, but not before the last check that was not slow. So it may still have run when the slow answers began.');
    // a start after the slow answers never clears it: an archive reads the database before its start is written
    const later = askedOf({ runs: [...HOUR, ...SLOW, round(at(19), 14)] });
    for (const text of [line(archive([run(at(20), at(25))])), line(archive([run(at(25), at(28))], { asked: later }))]) {
        has(text, 'A lead, not proven', 'Its recorded start is after the first', 'so this does not rule it out.');
        hasNot(text, 'did not', 'cannot have', 'too late');
    }
    has(line(archive([run(at(25), at(28))], { asked: later })), 'after the first check that was not slow any more');
    // an end that is not sure is shown as that, and such a run is no lead
    has(line(archive([run(at(11), at(20), { restarted: true })])), 'Could not be established', 'An archive run started at 06:11. Its end is not known:');
    hasNot(line(archive([run(at(11), at(20), { restarted: true })])), '06:20', 'not proven', guide.UNKNOWN);
    has(line(archive([run(at(11), null, { live: false })])), 'Too early', 'An archive run started at 06:11 and has no end saved yet.');
    const never = line(archive([run(at(11), null, { live: false })], { starting: false }));
    has(never, 'Could not be established Whether a visitor data archive ran at the time: cannot be told, because', 'An archive run started at 06:11 and no end is recorded for it. The app was not working on an archive any more when it looked.');
    hasNot(never, 'yet', 'try again', 'still running');
    assert.deepEqual(rules.CODES.ended.filter((code) => !['known', 'record', 'not-known', 'not-saved', 'running', 'not-recorded'].includes(code)), []);
});

test('when the start of the slow answers is not known exactly, the page says what is known', () => {
    const withAsked = (asked) => say(guideOf([opened(), step(31, 'start', { asked, checks: [archive([], { asked }), exported([], { asked }), servers({}, { asked }), pc(EACH_MINUTE, { asked })], reading: reading(31, 1240) })]));
    has(withAsked(askedOf({ runs: [...HOUR.slice(0, 6), ...SLOW] })), 'The first slow check that is known was at 06:14. The last check that was not slow was at 05:29, and checks are missing in between, so the start is not known more exactly.');
    const none = withAsked(askedOf({ runs: SLOW }));
    has(none, 'The first slow check that is known was at 06:14. The checks that are kept do not show the last check before it that was not slow, so the start is not known more exactly.', '4 checks of the records gave no result.');
    hasNot(none, 'between', 'The records do not explain it');
    has(withAsked(askedOf({ runs: SLOW, unread: true })), 'The first slow check that is known was at 06:14. Older checks could not be read, so the start is not known more exactly.');
    has(withAsked(askedOf({ runs: [], since: null })), 'When the slow answers began is not known: the checks that are kept do not show it.', 'was planned around 06:16.');
    has(withAsked(askedOf({ runs: null, since: null })), 'When the slow answers began is not known: the saved checks could not be read completely.');
});

test('better, the same and worse come from the rules, with both figures, the alarm line of today and the usual answer', () => {
    const after = (r, before) => say(guideOf([opened(), startedWith(before || reading(31, 1240)), rechecked(r, before)]));
    has(after(reading(46, 14)), "Better: under the alarm line at this check, slow at the one before. The check at 06:31: 1,240 ms. The check at 06:46: 14 ms. Alarm line: 500 ms with today's setting. Usual answer: 11 ms.",
        'One answer under the alarm line does not show that it will last. The incident closes by itself after 10 minutes without the alarm.', 'The answer is timed inside the admin server, so a busy server also makes it look slow.',
        'Not asked Whether a backup or other work on the database was planned: this was not looked at.', 'This help has no further step for this incident right now.',
        'Task Manager: left out, because the newest check of the database was under the alarm line.');
    hasNot(after(reading(46, 14)), 'Next step');
    has(after(reading(46, 480)), 'Better: under the alarm line', 'The check at 06:46: 480 ms. Alarm line: 500 ms', 'Usual answer: 11 ms.');
    has(after(reading(46, 900)), 'The same: slow both times. One answer each is too little to say whether it is getting quicker or slower.', 'Next step: Ask IT');
    hasNot(after(reading(46, 900)), 'does not show that it will last');
    has(after(reading(46, 12), reading(31, 14)), 'The same: under the alarm line both times. The slow answers may already have been over at the check before.');
    has(after(reading(46, 900), reading(31, null)), 'Better: slow at this check, failed at the one before. The check at 06:31: no answer in time, or an error. The check at 06:46: 900 ms.');
    has(after(reading(46, null), reading(31, null)), 'The same: failed both times. The check still fails.');
    const failed = guideOf([opened(), started(), rechecked(reading(46, null))]);
    has(say(failed), 'Worse: failed at this check, slow at the one before.', 'The check at 06:46: no answer in time, or an error.',
        'Next step: The newest check of the database failed. If this page shows the panel "Database not reachable", read it: it shows what can still be read without the database.');
    assert.deepEqual(acts(html(failed)), ['guide-recheck']);
    // the first check has nothing to be compared with, and the page works out no result of its own
    const first = (change) => say(guideOf([opened(), startedWith(reading(31, 1240, change))]));
    has(first({}), "The check at 06:31: 1,240 ms. Alarm line: 500 ms with today's setting. Usual answer: 11 ms.");
    hasNot(first({}), 'Better:', 'Worse:', 'The same:', "Can't tell", 'under the alarm line');
    has(first({ rounds: 'woke-up' }), 'The server PC has just woken up or the server has just started.');
    has(first({ rounds: 'stopped' }), 'The regular checks have not run lately, so this incident may not be up to date.');
    has(first({ line: null, usual: null, ms: null, failed: null }), 'The check at 06:31: no usable answer. The alarm line cannot be worked out for this incident. The usual answer time is not recorded.');
    // "under the alarm line" comes from a code of the rules: the result of the newest check, or the reason a step is left out
    has(first({ ms: 14 }), 'One answer under the alarm line does not show that it will last.', 'because the newest check of the database was under the alarm line');
    const old = guideOf([opened(), started(), rechecked(reading(46, 14))], {}, { clearAfter: null }, { now: at(70) });
    assert.deepEqual(old.next.leftOut.filter((left) => left.reason === 'under-line'), []);
    has(say(old), 'One answer under the alarm line does not show that it will last. The answer is timed');
});

test('two checks that cannot be compared give "Can\'t tell" with the reason and both figures', () => {
    const b = reading(31, 1240);
    const told = (r, before = b, jump = JUMP) => say(guideOf([opened(), startedWith(before), rechecked(r, before, {}, jump)]));
    const pairs = {
        restarted: [reading(46, 14, { pid: 5000 })], 'out-of-order': [reading(46, 14, { steady: b.steady })], 'no-line': [reading(46, 14, { line: null })], 'woke-up': [reading(46, 14, { rounds: 'woke-up' })],
        'rounds-stopped': [reading(46, 14, { rounds: 'stopped' })], 'before-not-sure': [reading(46, 14), reading(31, 1240, { rounds: 'stopped' })], 'no-reading': [reading(46, null, { failed: null })]
    };
    assert.deepEqual(Object.keys(pairs).sort(), [...rules.CODES.pair].sort());
    for (const [reason, [r, before]] of Object.entries(pairs)) {
        assert.equal(rules.compare(before || b, r, JUMP).reason, reason);
        const text = told(r, before);
        has(text, "Can't tell: " + guide.say('pair', reason, {}), 'The check at 06:31: 1,240 ms. The check at 06:46: ');
        hasNot(text, 'Better:', 'Worse:', 'The same:');
    }
    has(told(pairs.restarted[0]), 'the readings do not show that both checks came from the same run of the admin server, so they are not compared.');
    // two checks that are not compared get no second sentence about a clock that nothing was read from
    assert.equal(rules.compare(b, pairs.restarted[0], JUMP).clock, 'unknown');
    hasNot(told(pairs.restarted[0]), "PC's clock");
    has(told(pairs['woke-up'][0]), 'the server PC has just woken up or the server has just started.', 'Check again in a few minutes.');
    assert.equal(count(told(pairs['woke-up'][0]), 'has just woken up'), 1, 'the reason is said once');
    // a check with no readable check before it stands alone
    assert.equal(rules.compare(null, reading(46, 14), JUMP).reason, 'no-reading');
    has(say(guideOf([opened(), step(31, 'start', { v: 2 }), rechecked(reading(46, 14), null)])), "there is no check before it, so there is nothing to compare. The check at 06:46: 14 ms. Alarm line: 500 ms with today's setting.");
    // a regular health check is never called a check of the guide
    const regular = reading(31, 1240, { pid: null, steady: null });
    has(told(reading(46, 14), regular), "Can't tell: one of the two is a regular health check, which this guide did not take itself, so the two are not compared. The regular check at 06:31: 1,240 ms. The check at 06:46: 14 ms.");
    hasNot(told(reading(46, 14), regular), 'admin server, so they');
    // the reading of a closed incident, as the rules make it from a health round: no process, and saved as JSON
    const round59 = JSON.parse(JSON.stringify(rules.readingOf({ check: { status: 'ok', latencyMs: 12 }, evidence: EVIDENCE, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE, at: at(59), started: STARTED })));
    assert.deepEqual([round59.pid, round59.ms], [null, 12]);
    const shut = guideOf([opened(), startedWith(round59), closing()], CLOSED);
    assert.deepEqual(shut.next.leftOut.map((left) => left.reason), ['under-line', 'under-line']);
    has(say(shut), 'The regular check at 06:59: 12 ms.');
    hasNot(say(shut), 'The check at', 'does not show that it will last');
    has(say(guideOf([opened(), startedWith({ ...round59, pid: undefined }), closing()], CLOSED)), 'The regular check at 06:59: 12 ms.');
    // a later look at a closed incident has no result, so only its own figure stands there
    const twice = say(guideOf([opened(), startedWith(round59), closing(), step(64, 'retry', { reading: { ...round59, at: at(62), ms: 13 } })], CLOSED));
    has(twice, 'The regular check at 07:02: 13 ms.');
    hasNot(twice, '06:59: 12 ms');
    // a clock that was changed keeps the result and says so
    has(told(reading(46, 14, { steady: b.steady + 16 * MIN })), 'Better: under the alarm line', "The PC's clock was changed between the two checks. Both answer times are still right, but times of day are not put in order.");
    has(told(reading(46, 14), b, null), 'Better: under the alarm line', "Whether the PC's clock was changed between the two checks cannot be told, so times of day are not put in order.");
    hasNot(told(reading(46, 14)), "PC's clock");
});

test('what the later checks say about the archive and about waiting requests stands under the newest check', () => {
    const then = (more, row) => say(guideOf([opened(), started(1240, RUNNING), rechecked(reading(46, 14), undefined, more)], row));
    for (const code of rules.CODES.archive) has(then({ archive: { code, at: at(46) } }), guide.say('archive', code, { at: at(46) }, VIEW));
    for (const code of rules.CODES.waits) has(then({ waits: { code, from: at(31), to: at(46) } }), guide.say('waits', code, { from: at(31), to: at(46) }, VIEW));
    has(then({ archive: { code: 'fits', at: at(46) } }), 'Every check up to the end of the archive was slow, and the first one after it, at 06:46, was not. That fits the lead, but it does not prove it.');
    has(then({ archive: { code: 'against', at: at(40) } }), 'The database was already under the alarm line at 06:40, while the archive was still running, so this speaks against the lead.');
    has(then({ archive: { code: 'not-known', at: null } }), 'Whether the slow answers stopped before or after the archive ended is not known.');
    has(then({ archive: { code: 'order-not-known', at: null } }), 'So the order of the archive and the checks cannot be told.');
    has(then({ waits: { code: 'not-yet', from: null, to: null } }), 'Whether requests still wait for a database connection is not known yet: no whole reading from after the step before is saved so far.');
    for (const code of ['still', 'stopped']) has(then({ waits: { code, from: at(31), to: at(46) } }), 'Requests, the check itself included,');
    has(then({ waits: { code: 'none-since', from: at(31), to: at(46) } }), 'No request has waited for a database connection in the readings from 06:31 to 06:46. Few requests may have been made in that time.');
    // nothing is said without a code, and what looked settled is left out once the alarm was seen again long after
    hasNot(then({}), 'the archive alone', 'fits', 'speaks against', 'database connection in the readings', 'The alarm was still seen');
    const again = then({ archive: { code: 'fits', at: at(46) }, waits: { code: 'none-since', from: at(31), to: at(46) } }, { last_seen_at: iso(at(70)) });
    has(again, 'The alarm was still seen at 07:10, long after the newest check, so that check does not show how it went on.');
    hasNot(again, 'fits the lead', 'No request has waited');
});

test('the steps for a person come one at a time, and the restart of MySQL comes last in the words of the playbook', () => {
    const disk = [opened(), started(), answered(33, 'backup', 'yes')];
    has(say(guideOf(disk)), 'A lead, not proven Staff said that a backup or other work on the database was planned around that time.',
        'Next step: Press Ctrl + Shift + Esc on the server PC to open Task Manager, click the Disk column and look at what uses the disk most right now. Do not end any programme because of it.',
        'Why this step: What is busy on the disk now may be what slows the database. It shows this moment only, not the time the incident opened.');
    assert.deepEqual(acts(html(guideOf(disk))), ['guide-answer-disk-mysql', 'guide-answer-disk-other', 'guide-answer-disk-nothing', 'guide-answer-disk-not-checked', 'guide-recheck']);
    // an answer has no check of the database, so the newest check stays the one before it
    has(say(guideOf(disk)), 'The check at 06:31: 1,240 ms.');
    const far = say(guideOf(disk, {}, { mysql: 'elsewhere' }));
    has(far, "Next step: The kiosk's database does not run on this PC. Ask IT what is using the disk on the PC that runs the database.");
    hasNot(far, 'Ctrl');
    const last = guideOf([...disk, answered(34, 'disk', 'nothing')]);
    assert.deepEqual([last.next.next, last.next.askFirst], ['restart', ['exports', 'backup']]);
    const out = html(last);
    has(words(out), 'Next step: This is the last step. First make sure that no export and no backup is running right now, because a restart would break it off.',
        'Why this step: It is the only step that changes something, so it comes last and only while the database is still slow.', 'Task Manager Staff said that nothing stood out in the use of the disk when they looked.');
    has(out, '<p>If it stays slow for an hour, restart MySQL by hand at a quiet time: <strong>Services</strong>, right-click <strong>MySQL84</strong>, <strong>Restart</strong>.</p>');
    assert.ok(out.indexOf('First make sure') < out.indexOf('<strong>Services</strong>'), 'what to make sure of first stands above the sentence of the playbook');
    assert.deepEqual(acts(out), ['guide-answer-restart-done', 'guide-answer-restart-not-done', 'guide-recheck']);
    hasNot(html(guideOf(disk)), 'MySQL84', 'First make sure');
    for (const none of ['', null, 42]) has(say({ ...last, restartStep: none }), "Ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.");
    has(say({ ...last, next: { ...last.next, askFirst: [] } }), 'Next step: This is the last step. If it stays slow');
    has(say({ ...last, next: { ...last.next, askFirst: ['new-code', 'backup'] } }), 'First make sure that no backup is running right now');
    // every answer is shown as what staff said
    const before = { backup: [], disk: [answered(33, 'backup', 'no')], restart: [answered(33, 'backup', 'no'), answered(34, 'disk', 'nothing')] };
    for (const key of Object.keys(before)) {
        for (const answer of rules.CODES[key]) has(say(guideOf([opened(), started(), ...before[key], answered(35, key, answer)])), guide.WORDS[key][answer]);
    }
    const done = say(guideOf([opened(), started(), answered(33, 'backup', 'not-found-out'), answered(34, 'disk', 'mysql'), answered(35, 'restart', 'done'), answered(36, 'restart', 'not-done')]));
    has(done, 'Not known Staff could not find out whether a backup or other work on the database was planned.', 'A lead, not proven Staff said that MySQL (mysqld) used the disk most when they looked.',
        'Done Staff said that MySQL was restarted by hand.', 'This help has no further step for this incident right now.');
    hasNot(done, 'was not restarted');
    has(say(guideOf([...disk, answered(34, 'disk', 'nothing'), answered(35, 'restart', 'not-done')])), 'Not done Staff said that MySQL was not restarted.');
});

test('no button is offered while a press is out, no step can be saved, the database does not answer or its next check must wait', () => {
    const g = (outer) => guideOf([opened(), started(1240, { archive: archive(null) })], {}, outer);
    assert.equal(acts(html(g())).length, 5);
    const held = [[{ pressing: true }, {}, 'Another step for this incident is still being worked on or saved. The buttons come back when it has ended.'], [{ stepsLeft: 0 }, {}, 'No more steps can be saved for this incident.'],
        [{ stepsLeft: null }, {}, 'No more steps can be saved for this incident.'], [{}, { local: true }, 'The database does not answer right now, so no step can be saved. The buttons come back when it answers.']];
    for (const [outer, view, why] of held) {
        const out = html(g(outer), view);
        hasNot(out, '<button', 'data-act', 'mt-btns');
        has(words(out), why, 'Next step: Ask IT whether a backup', 'These can be tried again: Archive.');
    }
    hasNot(say(g()), ...held.map(([, , why]) => why));
    // after a check that failed, only the presses that time the database wait
    const failed = (outer, view) => html(guideOf([opened(), started(null, { archive: archive(null) })], {}, outer), view);
    assert.deepEqual(acts(failed({ readingAt: at(62) })), ['guide-checks']);
    has(words(failed({ readingAt: at(62) })), 'The last check of the database failed. The next one can start at 07:02.');
    assert.deepEqual(acts(failed({ readingAt: at(60) })), ['guide-checks', 'guide-recheck'], 'at that time the button is back');
    hasNot(failed({ readingAt: at(60) }), 'The next one can start');
    assert.deepEqual(acts(failed({ readingAt: undefined })), ['guide-checks', 'guide-recheck'], 'no time to wait for');
    assert.deepEqual(acts(failed({ readingAt: at(62) }, { now: undefined })), ['guide-checks'], 'without the time now nothing shows that the wait is over');
    assert.deepEqual(acts(html(guideOf([opened()], {}, { readingAt: at(62) }))), [], 'the first press of an open incident times the database too');
    assert.deepEqual(acts(html(guideOf([opened(), closing()], CLOSED, { readingAt: at(62) }))), ['guide-checks'], 'a closed incident is never timed');
    hasNot(say(guideOf([opened(), closing()], CLOSED, { readingAt: at(62) })), 'The next one can start');
    // one press at a time: every button waits, and the pressed one says so
    const sent = html(g(), { sending: 'guide-recheck' });
    assert.equal(count(sent, ' aria-disabled="true">'), 5);
    has(sent, 'data-act="guide-recheck" aria-disabled="true">Checking</button>', 'data-act="guide-checks" aria-disabled="true">Try these again</button>');
    // a press can take about 20 seconds at a slow database, so the wait is said, and an answer is saved and not checked
    const WAIT = '<p class="mt-soft">This takes a few seconds, and up to half a minute while the database is slow. The result shows here by itself.</p>';
    assert.equal(count(sent, WAIT), 1);
    const other = html(g(), { sending: 'other' });
    assert.deepEqual([count(other, ' aria-disabled="true">'), count(other, 'A step for another incident is still being worked on. The buttons can be used when it has ended.')], [5, 1]);
    has(html(g(), { sending: 'guide-answer-backup-no' }), 'data-answer="no" aria-disabled="true">Saving</button>', 'aria-disabled="true">Check the database again</button>', WAIT);
    hasNot(html(g()) + other, 'disabled="true">Checking', 'Saving', 'This takes a few seconds');
    hasNot(html(g()), 'disabled', 'another incident');
});

test('a press that was refused says so under the buttons, and one that was not saved for sure above the steps', () => {
    const g = guideOf([opened(), started()]);
    // under the last button, where the reader pressed, and above the sentence about a button that is held back
    const note = (notice, more) => (html({ ...g, ...more }, { notice }).match(/Check the database again<\/button><\/div><p class="mt-walk-note" role="status">([^<]*)<\/p>/) || [])[1];
    const said = {
        busy: 'Another check for this incident is still running. Wait until it has finished.', unreadable: 'The saved steps could not be read, so nothing was done and nothing was saved. Try again.',
        full: 'No more steps can be saved for this incident.', wait: 'Another check of the database is still running.', 'no-guide': 'This incident has no step by step help, because it is a test incident.',
        'no-answer': 'No answer from the server. It is not certain that this step was saved.', closed: 'This incident is closed, so the database is not checked again for it.',
        'other-opening': 'This incident opened again after the page was loaded. The page shows the new state now.',
        'nothing-new': 'Looked again: every check came out the same as before, so nothing new was saved.'
    };
    for (const code of CONTRACT.refusal) assert.equal(note({ code, reason: 'test', since: at(40), saving: false, retryAt: null }), said[code] || guide.WORDS.refusal[code], code);
    assert.equal(note({ code: 'busy', since: at(40), saving: true }), 'The step sent at 06:40 has not been confirmed as saved yet, because the database has not answered. Nothing more can be saved for this incident until it has.');
    // only the answer "true" says that a step waits to be confirmed
    assert.equal(note({ code: 'busy', since: at(40), saving: 'yes' }), said.busy);
    assert.equal(note({ code: 'wait', retryAt: at(62) }), 'The last check of the database failed. The next one can start at 07:02.');
    assert.equal(note({ code: 'no-guide', reason: 'new-code' }), 'This incident has no step by step help.');
    assert.deepEqual([note({ code: 'new-code' }), note(null)], [guide.UNKNOWN, undefined]);
    // the results of a press that was not saved for sure stay on the page with what happened to the save
    const press = rules.stateOf([rechecked(reading(46, 14), undefined, { checks: [archive([run(at(11), at(20))])], waits: { code: 'not-yet', from: null, to: null } })], OPENED).steps[0];
    for (const [saved, sentence] of [['not-sure', 'It is not certain that this was saved.'], ['no', 'Not saved, so the incident file will not show this. Try again.'], ['too-big', 'Not saved, because the step is too large. Tell the team.']]) {
        has(say({ ...g, pressing: saved === 'not-sure' }, { unsaved: { saved, step: press } }), 'Work through it ' + sentence + ' Checked the database again at 06:46. Better: under the alarm line at this check, slow at the one before. The check at 06:31: 1,240 ms. The check at 06:46: 14 ms.',
            'Whether requests still wait for a database connection is not known yet: no whole reading from after the step before is saved so far.', 'A lead, not proven An archive ran from 06:11 to 06:20.');
    }
    has(say({ ...g, pressing: true }, { unsaved: { saved: 'not-sure', step: press } }), 'Another step for this incident is still being worked on or saved.');
    // the copy goes once the saved steps hold a step with its time and its kind
    const later = guideOf([opened(), started(), rechecked(reading(46, 14))]);
    assert.deepEqual([later, g, null, { ...later, v: 2 }].map((had) => guide.isSaved(had, press)), [true, false, false, false]);
    assert.deepEqual([{ ...press, did: 'retry' }, { ...press, at: at(47) }, null].map((other) => guide.isSaved(later, other)), [false, false, false]);
    hasNot(say(later, { unsaved: { saved: 'not-sure', step: press } }), 'It is not certain');
    hasNot(say(g, { unsaved: { saved: 'yes', step: press } }), 'Checked the database again at', 'Saved with this incident');
    hasNot(say(g, { unsaved: { saved: 'no', step: null } }), 'Not saved');
    // an answer that was not saved has no check of the database to show
    const answer = say(g, { unsaved: { saved: 'no', step: rules.stateOf([answered(33, 'backup', 'yes')], OPENED).steps[0] } });
    has(answer, 'Try again. Answered a question at 06:33. A lead, not proven Staff said that a backup or other work on the database was planned around that time. Confirmed:');
    assert.equal(count(answer, 'The check at'), 1);
    // the first press, not saved: its reading and its checks stand above the page as it was before the press
    const first = say(guideOf([opened()]), { unsaved: { saved: 'no', step: rules.stateOf([started()], OPENED).steps[0] } });
    has(first, "Try again. Started the checks at 06:31. The check at 06:31: 1,240 ms. Alarm line: 500 ms with today's setting. Usual answer: 11 ms. The answer is timed inside the admin server, so a busy server also makes it look slow. Nothing recorded Archive:",
        'Confirmed: at least 3 database checks in a row were slow, and the incident opened at 06:16.');
    hasNot(first, guide.UNKNOWN);
});

test('an incident without a guide keeps its panel, and a guide that cannot be shown is one grey line without a button', () => {
    for (const none of [null, undefined, 'guide', 0]) assert.equal(guide.panel(none, VIEW), '');
    const full = guideOf([opened(), started()]);
    const grey = '<p class="mt-soft mt-gap">The step by step help is not available for this incident right now.</p>';
    for (const refused of ['no-opening', 'error', 'new-code']) assert.equal(html({ v: 1, refused }), grey);
    for (const broken of [{ ...full, refused: 'error' }, { ...full, summary: null }, { ...full, summary: 'none' }, { ...full, next: null }, { ...full, next: 'none' }]) assert.equal(html(broken), grey);
    assert.equal(html({ ...full, v: 2 }), '<p class="mt-soft mt-gap">The steps of this incident were saved by a newer version of the kiosk than this page knows, so they are not shown. Reload the page.</p>');
    assert.deepEqual([full, { ...full, v: 2 }, { ...full, v: '1' }, { v: 1, refused: 'error' }, { ...full, refused: 'error' }, { ...full, summary: null }, null].map(guide.isFull), [true, false, false, false, false, false, false]);
    // without a view no time can be written, and nothing is held back that the guide itself does not hold back
    const bare = guide.panel(full);
    shown.push(bare);
    has(words(bare), 'The slow answers began between a time that is not recorded and a time that is not recorded.');
    assert.equal(acts(bare).length, 4);
});

test('saved steps that cannot be read are counted, and the incident file has its lines for an unused guide and for earlier openings', () => {
    const damaged = () => [step(40, 'recheck', { v: 2 }), step(41, 'recheck', { checks: null })];
    const g = guideOf([opened(), started(), ...damaged()]);
    assert.equal(g.summary.unread, 2);
    has(say(g), '2 saved steps could not be read.');
    has(say(guideOf([opened(), started(), damaged()[0]])), '1 saved step could not be read.');
    hasNot(say(guideOf([opened(), started()])), 'could not be read');
    // with the first press unreadable, nothing says that the records were looked at
    const lost = html(guideOf([opened(), damaged()[0], answered(33, 'backup', 'no')]));
    has(words(lost), 'These can be tried again: Archive, Exports and clean ups, Kiosk servers and Server PC.', '1 saved step could not be read.');
    hasNot(lost, 'The records do not explain it', 'gave no result', 'lead', '<p></p>');
    const before = at(-7 * 24 * 60);
    const twice = guideOf([event(before, 'opened'), step(-600, 'start', { opening: before }), step(-599, 'answer', { opening: before }), event(before + MIN, 'resolved', { auto: true }), event(OPENED, 'reopened'), started()]);
    assert.deepEqual([twice.opening, twice.summary.others], [OPENED, { [before]: 2 }]);
    // the page script makes its lists in its own context, so they are copied before they are compared
    const earlier = (...given) => [...guide.earlier(...given)];
    assert.deepEqual(earlier(twice, { day: (ms) => new Date(ms).toISOString().slice(0, 10) }), ['An earlier opening on 2026-12-10 also has 2 saved steps.']);
    assert.deepEqual(earlier({ summary: { others: { [before]: 1, [before - MIN]: 3, [before + 1]: 0, 'new-code': 4, NaN: 2, Infinity: 5 } } }), ['An earlier opening also has 3 saved steps.', 'An earlier opening also has 1 saved step.']);
    assert.deepEqual([earlier(null), earlier(g), earlier({ summary: { others: null } }), earlier({ summary: { others: '12' } })], [[], [], [], []]);
    assert.equal(guide.say('note', 'unused'), 'Nobody worked through this incident with the guide.');
});

test('nothing from the server is drawn as HTML, a lead is never drawn as a fault, and the guide leads to no other page and to no fix', () => {
    const HOSTILE = '<img src=x onerror=alert(1)>';
    const deep = (v, change) => (Array.isArray(v) ? v.map((x) => deep(x, change)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'v' ? x : deep(x, change)])) : change(v));
    const bases = [guideOf([opened(), started(1240, { ...RUNNING, exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: POOL, pc: BUSY }), rechecked(reading(46, 900))], {}, {}, { busy: true }),
        guideOf([opened(), started(1240, { archive: archive(null), servers: servers({}, { now: OPENED + 30000 }) }), answered(33, 'backup', 'no')]), guideOf([opened(), started(), closing()], CLOSED), guideOf([opened()])];
    for (const g of bases) {
        for (const change of [(v) => (typeof v === 'string' ? HOSTILE : v), (v) => (typeof v === 'number' ? HOSTILE : v), (v) => (typeof v === 'boolean' || v === null ? v : HOSTILE)]) {
            const bad = deep(g, change);
            const out = html(bad, { notice: { code: HOSTILE, reason: HOSTILE, since: HOSTILE, retryAt: HOSTILE }, unsaved: { saved: HOSTILE, step: bad.summary.steps[0] || { did: HOSTILE, at: HOSTILE, checks: [{ key: HOSTILE }] } }, clock: (ms) => '<u>' + ms + '</u>' });
            assert.ok(out.length > 200);
            hasNot(out, '<img', '<u>', 'onerror=alert(1)>');
        }
    }
    has(html(bases[0], { clock: (ms) => '<u>' + ms + '</u>' }), '&lt;u&gt;' + at(31) + '&lt;/u&gt;');
    // what the page's own clock writes is text too, in each place a time stands: a notice, a step that was not saved, a check, its small line and the next step
    const u = (ms) => '&lt;u&gt;' + ms + '&lt;/u&gt;';
    const early = guideOf([opened(), started(1240, { exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: servers({}, { now: OPENED + 30000 }) })]);
    const timed = html(early, { clock: (ms) => '<u>' + ms + '</u>', notice: { code: 'wait', retryAt: at(62) }, unsaved: { saved: 'no', step: rules.stateOf([rechecked(reading(46, 14))], OPENED).steps[0] } });
    has(timed, `The next one can start at ${u(at(62))}.</p>`, `Checked the database again at ${u(at(46))}.</p>`, `An export was started at ${u(at(12))}.`,
        `<small>The readings of this time are saved by ${u(early.summary.notKnown[0].retryAt)}. Try again then.</small>`, `was planned around ${u(at(14))}.</p>`);
    hasNot(timed, '<u>');
    const last = guideOf([opened(), started(), answered(33, 'backup', 'no'), answered(34, 'disk', 'nothing')], {}, { restartStep: HOSTILE + ' **Services**' });
    has(html(last), '<p>&lt;img src=x onerror=alert(1)&gt; <strong>Services</strong></p>');
    assert.ok(shown.length > 150, 'the pages drawn by the tests above are looked through too');
    const ACTS = ['guide-checks', 'guide-recheck', ...['backup', 'disk', 'restart'].flatMap((key) => rules.CODES[key].map((answer) => `guide-answer-${key}-${answer}`))];
    for (const out of shown) {
        hasNot(out, '<a ', 'href', 'onclick', '<script', '<form', '<input', 'javascript:', 'data-page', 'fix-', '<ul class="mt-inv-list mt-walk-list"></ul>');
        for (const act of acts(out)) assert.ok(ACTS.includes(act), act);
        for (const [, v, tag] of out.matchAll(/<li data-v="([^"]*)"><span class="mt-inv-here">([^<]*)<\/span>/g)) {
            assert.ok(['lead', 'clear', 'unknown', 'said'].includes(v), v);
            assert.equal(v === 'lead', tag.includes('not proven'), `${v}: ${tag}`);
            assert.equal(v === 'clear' && tag !== 'Backup' && tag !== 'Task Manager', tag === 'Nothing recorded', `${v}: ${tag}`);
        }
        assert.equal(count(out, '<li data-v='), count(out, '<span class="mt-inv-here">'));
    }
});

test('no sentence of the guide names a cause as proven or a fault as over, and the words and the drawing ask the server nothing', () => {
    const strings = [];
    const time = (ms) => (Number.isFinite(ms) ? clock(ms) : 'a time');
    const collect = (entry) => {
        if (typeof entry === 'string') strings.push(entry);
        else if (typeof entry === 'function') for (const facts of [{}, FACTS, { ...FACTS, job: true, saving: true, closed: true, regular: true, mysql: 'elsewhere', reason: 'new-code', every: 'every 5 minutes' }]) strings.push(entry(facts, time));
        else Object.values(entry).forEach(collect);
    };
    collect(guide.WORDS);
    assert.ok(strings.length > 240 && shown.length > 180, `${strings.length} sentences and ${shown.length} drawn pages`);
    for (const text of [...strings, ...shown.map(words)]) {
        assert.equal(typeof text, 'string');
        hasNot(text, 'caused by', 'fixed', 'solved', 'back to normal', 'normal', '\u2014', '\u2013', 'undefined', 'NaN', '[object', 'you checked', 'certainly', 'probably', 'likely');
    }
    // the words and the drawing ask nothing and read no clock. The presses below them send one request, to the three routes of the guide
    const [drawing, presses] = SOURCE.split('\n    // The presses. ');
    assert.ok(drawing.includes('function panel(guide, view)') && presses.includes('function press(id, el)') && !presses.includes('function panel('));
    for (const banned of ['/api/', 'Date.now', 'new Date', 'fetch(', 'XMLHttpRequest', 'setTimeout', 'incidentsDetail']) assert.equal(count(drawing, banned), 0, banned);
    for (const banned of ['\u2014', '\u2013', 'XMLHttpRequest']) assert.equal(count(SOURCE, banned), 0, banned);
    assert.equal(count(presses, 'fetch('), 1);
    assert.deepEqual(presses.match(/\/api\/[^`'"]*/g), ['checks', 'recheck', 'answer'].map((route) => '/api/admin/maintenance/guide/${id}/' + route));
});
// <Jun Kai end>
