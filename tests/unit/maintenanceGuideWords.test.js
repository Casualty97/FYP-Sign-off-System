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
vm.runInContext(read('uiKit.js').match(/const UI_ICON_PATHS = \{[\s\S]*?\n\};/)[0] + '\n' + read('uiKit.js').match(/function uiIcon\(name, size = 16\) \{[\s\S]*?\n\}/)[0], ctx, { filename: 'uiKit.js' });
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
    const now = when.now || Math.max(newestAt(events), Date.parse(incident.last_seen_at)), busy = when.busy || false;
    const { start: opening, end: closedAt } = rules.openingOf(incident, events);
    const state = rules.stateOf(events, opening);
    return {
        v: rules.RULES_VERSION, refused: null, opening, closed, pressing: false, stepsLeft: 40 - state.steps.length - state.unread, readingAt: null, waitMs: null, every: EVERY, clearAfter: 10,
        mysql: 'service', restartStep: RESTART_STEP, next: rules.nextStep(state, { closed, closedAt, busy, now, maxAgeMs: MAX_AGE, runs: when.runs }),
        summary: rules.summaryOf({ incident, events, busy, now, maxAgeMs: MAX_AGE, runs: when.runs }), ...outer
    };
}

// everything that was drawn in this file is kept, for the test of the words that no sentence may hold
const shown = [];
const VIEW = { shownFor: 0, clock, sending: null, unsaved: null, notice: null, local: false };
const parts = (g, view = {}) => guide.panel(g, { ...VIEW, ...view });
// the whole panel in one piece: the note, the next step, what was found so far, and all checks
const html = (g, view = {}) => { const { note, next, found, all } = parts(g, view), out = note + next + found + all; shown.push(out); return out; };
// the words of a piece of the page, without its tags
const words = (text) => String(text).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const say = (g, view) => words(html(g, view));
const acts = (text) => [...String(text).matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
const buttons = (key, but) => rules.CODES[key].filter((answer) => answer !== but).map((answer) => `guide-answer-${key}-${answer}`);
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `"${part}" is missing in: ${text}`));
const hasNot = (text, ...parts) => parts.forEach((part) => assert.ok(!text.toLowerCase().includes(part.toLowerCase()), `"${part}" stands in: ${text}`));

const count = (text, part) => text.split(part).length - 1;
// what is drawn for one check: its tag, its sentence and its small lines. It is kept with the drawn pages too
const line = (check) => { const l = guide.checkLine(check, { every: EVERY }, VIEW); shown.push([l.tag, l.text, ...l.small.filter(Boolean)].join(' ')); return shown[shown.length - 1]; };
const FACTS = { start: at(11), end: at(43), readAt: at(31), at: at(46), from: at(31), to: at(46), closedAt: at(56), clearAfter: 10, retryAt: at(62), since: at(40), reason: 'test', n: 2, day: '12 December', around: at(14), first: 'no export', names: 'Archive' };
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
            // a next step has a title and a text, and some have a warning
            const texts = list !== 'next' ? [guide.say(list, code, FACTS, VIEW)] : Object.values(guide.WORDS.next[code]).map((entry) => (typeof entry === 'function' ? entry({ ...FACTS, first: 'an archive', mysql: 'service' }, (time) => (Number.isFinite(time) ? clock(time) : 'no time')) : entry));
            if (list === 'next') assert.ok(texts.length >= 2 && !Object.keys(guide.WORDS.next[code]).some((part) => !['title', 'text', 'dont'].includes(part)), code);
            for (const text of texts) assert.ok(text.length > 2 && text !== guide.UNKNOWN, `${list}.${code}: ${text}`);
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
    assert.deepEqual(['ended', 'did', 'refusal', 'check'].map((list) => Object.keys(guide.WORDS[list]).filter((code) => guide.say(list, code).includes('undefined'))), [[], [], [], []]);
    // a question, a reason and a button for every answer of the rules, for each step that a person does
    for (const key of ['backup', 'disk', 'restart']) {
        assert.deepEqual(Object.keys(guide.WORDS.button[key]), rules.CODES[key], key);
        assert.ok(guide.say('why', key).length > 20 && Object.values(guide.WORDS.button[key]).every((label) => label.length > 1), key);
    }
    assert.deepEqual(Object.keys(guide.WORDS.ask), rules.CHECKS);
    assert.equal(guide.VERSION, rules.RULES_VERSION);
});

test('a code that this page does not know is a sentence in every place a code is drawn, never an empty line and never the code', () => {
    const lead = guideOf([opened(), started(1240, { ...RUNNING, exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: POOL, pc: BUSY }),
        rechecked(reading(46, 900), undefined, { archive: { code: 'not-known', at: at(46) }, waits: { code: 'still', from: at(31), to: at(46) } })], {}, {}, { busy: true });
    const unread = guideOf([opened(), started(1240, { archive: archive(null) })]);
    const shut = guideOf([opened(), started(), answered(33, 'backup', 'no'), closing()], CLOSED);
    // nothing is left to try, and the restart was held back
    const end = guideOf([opened(), started(1240, { servers: servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})) }) }), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')]);
    assert.equal(end.next.next, 'to-it');
    for (const base of [lead, unread, shut, end]) hasNot(say(base), guide.UNKNOWN);
    const places = [
        [lead, (g) => { g.summary.leads[0].runs[0].ended = 'new-code'; }], [lead, (g) => { g.summary.leads[0].runs[0].order = 'new-code'; }], [lead, (g) => { g.summary.leads[0].key = 'new-code'; }],
        [lead, (g) => { g.summary.leads[1].jobs[0].kind = 'new-code'; }], [lead, (g) => { g.summary.leads[2].seen = ['new-code']; }], [lead, (g) => { g.summary.leads[3].over = ['new-code']; }],
        [lead, (g) => { g.summary.steps[1].result.result = 'new-code'; }], [lead, (g) => { Object.assign(g.summary.steps[1].result, { result: 'same', after: 'new-code' }); }],
        [lead, (g) => { Object.assign(g.summary.steps[1].result, { result: 'unknown', reason: 'new-code' }); }], 
        [lead, (g) => { g.summary.archive.code = 'new-code'; }], [lead, (g) => { g.summary.waits.code = 'new-code'; }], [lead, (g) => { g.next.next = 'new-code'; }],
        [end, (g) => { g.next.leftOut[0].reason = 'new-code'; }], [end, (g) => { g.next.leftOut[0].key = 'new-code'; }], [lead, (g) => { g.summary.blindSpots[0] = 'new-code'; }],
        [unread, (g) => { g.summary.notKnown.find((c) => c.key === 'archive').reason = 'new-code'; }], [shut, (g) => { g.summary.closing = 'new-code'; }], [shut, (g) => { g.summary.clear.find((c) => c.key === 'backup').answer = 'new-code'; }],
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
    const [out, text, { next, found, all, note }] = [html(guideOf([opened()])), say(guideOf([opened()])), parts(guideOf([opened()]))];
    // the next step with its button, and beside it what the alarm saw
    assert.equal(words(next), 'Your next step Let the app look for a cause It looks in its own records for anything that ran at the same time, and times the database once. It changes no setting and stops nothing. What it finds is saved with this incident. Start the checks');
    assert.equal(words(found), 'Found so far Confirmed: at least 3 database checks in a row were slow, and the incident opened at 06:16. The cause is not known.');
    assert.equal(words(all), 'How this help works This help follows the same rules every time and uses no AI. It starts nothing by itself and proves no cause.');
    assert.equal(note, '');
    hasNot(text, 'began', '06:14', 'keeps no record of these', 'No step to take', 'again');
    has(next, '<div class="mt-go mt-walk" tabindex="-1" role="group" aria-label="Your next step"><p class="mt-go-k">Your next step</p><p class="mt-go-q">Let the app look for a cause</p>', '<div class="mt-btns"><button type="button" class="mt-btn is-main" data-act="guide-checks">Start the checks</button></div>');
    assert.deepEqual(acts(out), ['guide-checks']);
    has(say(guideOf([opened()], { evidence: { ...EVIDENCE, runs: 1 } })), 'at least 1 database check in a row was slow');
    // without the count it only says what the incident itself says
    assert.equal(words(parts(guideOf([opened()], { evidence: null })).found), 'Found so far The database was slow when this incident opened at 06:16. The cause is not known.');
});

test('a closed incident says how it closed, and its checks only look in the records', () => {
    const closed = (detail) => guideOf([opened(), closing(detail)], CLOSED);
    has(say(closed()), "This incident closed at 06:56, because the alarm had been quiet for long enough (10 minutes with today's setting). That does not say why it was slow.",
        'Let the app look for a cause It looks in its own records for anything that ran at the time. It only reads records, and what it finds is saved with this incident.');
    has(words(parts(closed()).found), "What was found This incident closed at 06:56, because the alarm had been quiet for long enough (10 minutes with today's setting). That does not say why it was slow.");
    assert.deepEqual(acts(html(closed())), ['guide-checks']);
    // nothing has to be done after the closing: the help is an offer, without a main button
    has(say(closed()), 'Optional Let the app look for a cause');
    hasNot(say(closed()), 'Your next step');
    has(html(closed()), '<div class="mt-go is-extra mt-walk"', '<button type="button" class="mt-btn" data-act="guide-checks"');
    has(html(guideOf([opened()])), '<div class="mt-go mt-walk"', '<button type="button" class="mt-btn is-main" data-act="guide-checks"');
    has(say(closed({ auto: true, reason: 'detector-off' })), 'This incident was closed at 06:56, because its check was switched off. That does not show that the database recovered.');
    has(say(closed({ by: 'an admin' })), 'A person closed this incident at 06:56. That does not say why it was slow.');
    has(say(closed({})), 'This incident closed at 06:56. How it closed is not recorded.');
    has(say({ ...closed(), clearAfter: null }), 'because the alarm had been quiet for long enough. That does not say why it was slow.');
    hasNot(say(guideOf([opened()])), 'closed');
    // the saved results of a closed incident: the database is not timed again, and an archive that still ran can be asked about
    const after = guideOf([opened(), started(1240, RUNNING), closing()], CLOSED);
    assert.deepEqual(acts(html(after)), [...buttons('backup'), 'guide-checks']);
    has(html(after), 'data-act="guide-checks">Try these again</button>');
    // the backup is still asked, with the reason that counts once it is over
    has(say(after), 'These can be tried again: Archive.', 'Optional Ask IT: was a backup or other work on the database planned around 06:14? The answer can explain why it was slow, and a planned backup can be moved to a time when nobody uses the kiosk.');
    hasNot(say(after), 'left out', 'Not asked');
    hasNot(say(after), 'does not show that it will last');
});

test('with nothing left to do a closed incident has one grey line, and an open one says how it goes on', () => {
    const none = (g) => ({ ...g, next: { ...g.next, next: null, answers: [], again: [], recheck: false } });
    const shut = none(guideOf([opened(), started(), closing()], CLOSED)), BARE = '<div class="mt-walk" tabindex="-1" role="group" aria-label="Your next step">';
    assert.equal(parts(shut).next, BARE + '<p class="mt-soft">No step to take right now.</p></div>');
    const full = { ...guideOf([opened(), closing()], CLOSED), stepsLeft: 0 };
    assert.equal(full.next.next, 'start');
    assert.equal(parts(full).next, BARE + '<p class="mt-soft">This help has no step left. No more steps can be saved for this incident.</p></div>');
    // a question that can still be answered, or a step that was not saved, brings the box back
    has(parts({ ...shut, next: { ...shut.next, answers: ['restart'] } }).next, '<div class="mt-go is-extra mt-walk"', '<p class="mt-go-q">No step to take right now</p>', 'data-act="guide-answer-restart-done"');
    has(parts(shut, { unsaved: { saved: 'no', step: rules.stateOf([opened(), answered(33, 'backup', 'no')], OPENED).steps[0] } }).next, '<div class="mt-go is-extra mt-walk"', 'mt-walk-unsaved');
    const open = none(guideOf([opened(), startedWith(reading(31, 14))]));
    assert.equal(words(parts(open).next), 'Your next step No step to take right now One answer under the alarm line does not show that it will last. The incident closes by itself after 10 minutes without the alarm.');
});

test('what holds for two leads stands once, at the first one', () => {
    const two = guideOf([opened(), started(1240, { archive: archive([run(at(12), at(18))]), exports: exported([job(at(13), 'DATA_EXPORT_STARTED')]) })]);
    const text = say(two);
    has(text, '2 possible causes so far. That is not proof.', 'Which came first cannot be told. The database is only checked every 5 minutes', 'Whether that was before or after the slow answers began cannot be told.');
    assert.equal(count(text, 'do not show the order more exactly.'), 1);
    has(text.slice(text.indexOf('An export was started')), 'cannot be told.');
    // the newest answer beside the step is amber while it is over the alarm line, green under it, and grey without a line
    const first = (g) => (parts(g).found.match(/<li data-v="([a-z]+)">/) || [])[1];
    assert.deepEqual([1240, 14].map((ms) => first(guideOf([opened(), startedWith(reading(31, ms))]))).concat(first(guideOf([opened(), startedWith(reading(31, 1240, { line: null }))]))), ['lead', 'clear', 'said']);
    // two of them at most, and how many more there are. More runs of one check are counted too
    const many = guideOf([opened(), started(1240, { archive: archive([run(at(12), at(18)), run(at(19), at(20))]), exports: exported([job(at(13), 'DATA_EXPORT_STARTED')]), servers: POOL, pc: BUSY })]), rows = words(parts(many).found);
    assert.equal(many.summary.leads.length, 4);
    assert.equal(count(rows, 'Possible cause, not proven.'), 2);
    has(rows, 'An archive ran from 06:12 to 06:18. Possible cause, not proven. 1 more below.', 'An export was started at 06:13. Possible cause, not proven. 2 more below.');
    // beside the next step each of them is one sentence
    has(words(parts(two).found), 'An archive ran from 06:12 to 06:18. Possible cause, not proven. An export was started at 06:13. Possible cause, not proven. Nothing found: the kiosk servers and the server PC.');
});

test('an archive that still runs is a lead that is not proven, and the next step is to let it finish', () => {
    const g = guideOf([opened(), started(1240, RUNNING)], {}, {}, { busy: true });
    const [out, text] = [html(g), say(g)];
    has(text, '1 possible cause so far. That is not proof.', 'Possible cause, not proven An archive run started at 06:11 and was still running when this was read, at 06:31. Which came first cannot be told.',
        "The database is only checked every 5 minutes with today's setting, so the checks that are kept do not show the order more exactly.",
        'Your next step Wait for the archive to end A visitor data archive is running or being prepared, or it was when the app last looked. Check the database again when it has ended. Check the database again Do not restart the server or MySQL while an archive runs.');
    hasNot(text, 'left out', 'Try these again', 'The records do not explain it');
    // the button that checks the database asks about the archive again too, so no second button does
    assert.deepEqual([g.next.again, acts(out)], [['archive'], ['guide-recheck']]);
    has(out, '<li data-v="lead"><span class="mt-inv-here">Possible cause, not proven</span>', 'class="mt-btn is-main" data-act="guide-recheck">Check the database again</button>');
    const over = guideOf([opened(), started(1240, RUNNING)]);
    assert.equal(over.next.next, 'recheck');
    has(say(over), 'Your next step Check the database again The app is not working on an archive any more, so this shows how the database answers without one.');
    has(say({ ...g, every: 30 }), "every 30 seconds with today's setting");
    has(say({ ...g, every: null }), 'The database is only checked from time to time, so');
});

test('with nothing found the box has the state, the next step with its buttons, and the four checks in one line', () => {
    const g = guideOf([opened(), started()]);
    const [out, text, { next, found, all }] = [html(g), say(g), parts(g)];
    assert.equal(words(next), 'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc on the server PC to open Task Manager, and click the Disk column. It shows this moment only, not the time the incident opened. ' +
        'MySQL (mysqld) Another program Nothing stands out I could not check Check the database again Do not end any program because of it.');
    assert.equal(words(found), 'Found so far The database took 1,240 ms at 06:31. Usually 11 ms. Nothing found: archives, exports and clean ups, the kiosk servers and the server PC. The records do not explain it.');
    assert.equal(words(all), 'All checks and their times The database was slow when this help last checked it, at 06:31: 1,240 ms, usually 11 ms. ' +
        'Why this step: What is busy on the disk now may be what slows the database. ' +
        'The slow answers began between 06:09 and 06:14. The records do not explain it. Nothing recorded: Archive (06:09 to 06:31) and Exports and clean ups (05:39 to 06:31). ' +
        "Nothing unusual in the readings: Kiosk servers (06:06 to 06:18) and Server PC (06:09 to 06:31). Alarm line: 500 ms with today's setting. " +
        'The app keeps no record of these, so none of them is ruled out: MySQL backups, how busy the disk was, queries that block each other, how many connections were in use, archive previews and the timed clean ups. ' +
        'This help follows the same rules every time and uses no AI. It starts nothing by itself and proves no cause.');
    // what stands open is short, and the rest is one row until somebody opens it
    assert.ok(words(next + found).length <= 560, `${words(next + found).length} letters`);
    has(all, '<details class="mt-proc mt-all"><summary>All checks and their times</summary>');
    assert.deepEqual(acts(out), [...buttons('disk'), 'guide-recheck']);
    has(out, '<button type="button" class="mt-btn" data-act="guide-answer-disk-not-checked" data-key="disk" data-answer="not-checked">I could not check</button>',
        'class="mt-btn" data-act="guide-recheck">Check the database again</button>');
    assert.deepEqual(rules.CODES.blindSpots.filter((code) => text.includes(guide.WORDS.blindSpots[code])), rules.CODES.blindSpots);
    // the whole sentence of a check stands in the incident file
    has(line(CLEAR.archive), 'Nothing recorded Archive: none was recorded from 06:09 to 06:31 when the app looked at 06:31.');
    has(line(CLEAR.servers), 'Kiosk servers: in their own readings from 06:06 to 06:18 no request waited for a database connection, and neither server was blocked, at a full core or restarted.');
    has(line(CLEAR.pc), 'Nothing recorded Server PC: every sample that is recorded from 06:09 to 06:31 was under the amber lines (CPU 70%, memory 80%).');
    // an answer of staff is no check of the records: it is not counted as one, and next to a lead from it the records are not the last word
    const open = say(guideOf([opened(), started(), answered(33, 'backup', 'not-found-out')]));
    has(open, 'The slow answers began between 06:09 and 06:14. The records do not explain it.', 'Not known Staff could not find out', 'If IT has told you since, save it here: Yes, there was No Found so far', 'Nothing recorded:');
    hasNot(open, 'gave no result');
    const led = say(guideOf([opened(), started(), answered(33, 'backup', 'yes')]));
    has(led, '1 possible cause so far. That is not proof.');
    hasNot(led, 'The records do not explain it');
});

test('the checks that could not be read stand in one line under the next step, with what that means and the button to try again', () => {
    const g = guideOf([opened(), started(1240, { archive: archive(null), exports: exported(null), servers: servers({}, { now: OPENED + 30000 }) })]);
    const [out, text] = [html(g), say(g)];
    has(text, 'Could not be read: Archive and Exports and clean ups. This does not mean that nothing ran. The other checks went on. Try again in a minute. ' +
        'A System Admin can also look by hand: Visitor Data Archive shows the archive runs, and Audit Logs the exports. ' +
        "Too early Whether requests were held up inside the kiosk's own servers: cannot be told yet. The readings of this time are saved by 06:19. Try again then. " +
        'These can be tried again: Kiosk servers. Nothing unusual in the readings: Server PC (06:09 to 06:31).',
        // beside the next step they are one row, with the button under it
        "Not known: archives, exports and clean ups and the kiosk servers. This does not mean that nothing ran. Nothing found: the server PC. Try these again");
    hasNot(text, 'The records do not explain it', 'being prepared', 'left out');
    // once beside the step and once with the details, and never twice in one of the two
    for (const place of [parts(g).found, parts(g).all]) assert.equal(count(words(place), 'This does not mean that nothing ran.'), 1);
    assert.equal(count(text, 'look by hand'), 1);
    assert.deepEqual([count(parts(g).all, 'data-v="unknown"'), count(parts(g).all, 'data-v="clear"')], [1, 0]);
    assert.deepEqual(acts(out), [...buttons('disk'), 'guide-recheck', 'guide-checks']);
    // part of the evidence is enough to go on: with nothing readable the next step is still there
    const none = guideOf([opened(), started(1240, { archive: archive(null), exports: exported(null), servers: rules.serversOutcome({ asked: ASKED, openedAt: iso(OPENED), keptFrom: at(-600), now: at(31) }), pc: pc(null) })]);
    has(say(none), 'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc on the server PC to open Task Manager', 'Not known: archives, exports and clean ups, the kiosk servers and the server PC. This does not mean that nothing ran.', 'Could not be read: Archive, Exports and clean ups, Kiosk servers and Server PC. This does not mean that nothing ran. Try again in a minute.');
    hasNot(say(none), 'The other checks went on', 'Nothing recorded', 'Nothing unusual');
    // what staff could not find out says nothing about the records
    const asked = words(parts(guideOf([opened(), started(), answered(33, 'backup', 'not-found-out')])).found);
    has(asked, 'Not known: a planned backup.');
    hasNot(asked, 'does not mean that nothing ran');
    // trying again does not help with a damaged entry
    const damaged = guideOf([opened(), started(1240, { exports: exported([], { damaged: true }) })]);
    has(say(damaged), 'Could not be established Whether an export, a download or a clean up started near it: cannot be told, because an entry for Audit Logs from that time is damaged.');
    hasNot(say(damaged), 'Try again', 'can be tried again', 'Could not be read');
    assert.ok(!acts(html(damaged)).includes('guide-checks'));
    // the reasons that are final are not offered again
    const final = guideOf([opened(), started(1240, { pc: pc(EACH_MINUTE.slice(0, 11)), exports: exported([], { keptFrom: at(20) }), servers: servers({ kiosk: null }) })]);
    has(say(final), 'Could not be established Whether the whole server PC was busy: cannot be told, because what is recorded does not cover the whole time or does not show when the slow answers began.',
        'Could not be established Whether an export, a download or a clean up started near it: cannot be told, because the records of that time may already be deleted.',
        'Could not be read: Kiosk servers. This does not mean that nothing ran. The other checks went on.');
    hasNot(say(final), 'by hand', 'are saved by');
    // only the check of the servers waits for readings to be saved
    hasNot(line({ ...archive(null), retryAt: at(40) }), 'are saved by');
    has(line(archive([], { busy: true })), 'Too early Whether a visitor data archive ran at the time: cannot be told yet. An archive is being prepared, or one has no end saved yet. Try again in a moment.');
});

test('an export, waiting requests and a busy PC are leads, worded by what their records stand for', () => {
    const jobs = [job(at(2), 'DATA_EXPORT_PLEDGES'), job(at(5), 'RETENTION_CLEANUP_RUN'), job(at(12), 'DATA_EXPORT_FEEDBACK_FULL'), job(at(13), 'DOWNLOAD_EXCEL'), job(at(16), 'DOWNLOAD_LOST_FOUND_CSV'), job(at(20), 'DELETE_ARCHIVE_BY_DATE')];
    const all = exported(jobs);
    assert.deepEqual([all.count, all.jobs.map((j) => j.kind)], [6, ['export-started', 'download-asked', 'download-done', 'delete-done']]);
    // two with the same place in a row get its sentence once
    has(line(all), 'Possible cause, not proven An export was started at 06:12. Its end is not recorded. A download was asked for at 06:13. Whether it ran is not recorded. Whether that was before or after the slow answers began cannot be told.',
        'A download was done at 06:16. Its start is not recorded.', 'A delete of archived records ended at 06:20. Its start is not recorded.',
        '6 are recorded for this time, and 4 of them are shown.');
    // a job whose row was written at its end has no place against the slow answers, and gets no sentence about one
    hasNot(line(all), 'running', 'At least', 'only a part', 'DATA_EXPORT', guide.UNKNOWN, 'not recorded. That is');
    // a list that was cut is only a part of what there was
    has(line({ ...all, cut: true }), 'At least 6 are recorded for this time, and 4 of them are shown. There were more records of this time than were read, so this is only a part of them.');
    has(line(exported(jobs.slice(0, 2))), 'An export was started at 06:02. Its end is not recorded. A clean up was started at 06:05. Its end is not recorded. That is before the slow answers began: the database was still quick at 06:09.');
    has(line(exported([job(at(20), 'DATA_EXPORT_PLEDGES')])), 'An export was started at 06:20. Its end is not recorded. That is after the first slow check.');
    hasNot(line(exported(jobs.slice(0, 2))), 'are recorded for this time');
    const kind = (code) => guide.say('kind', code, FACTS, VIEW);
    hasNot(kind('download-asked'), 'started');
    hasNot(kind('delete-done'), 'started');
    has(kind('delete-started'), 'A delete of archived records was started at', 'Its end is not known.');
    hasNot(kind('export-started'), 'ran ', 'running');
    // what was measured inside the servers, and what the readings leave open
    has(line(POOL), 'Possible cause, not proven The readings from inside the kiosk servers show that requests waited for a free database connection.');
    hasNot(line(POOL), 'may not come from MySQL', 'Not known from the readings');
    const blocked = servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})), kiosk: lines(4200, (i) => (i === 12 ? { lost: true } : {})) });
    assert.deepEqual([blocked.seen, blocked.adminBlocked, blocked.notKnown.length > 0], [['blocked'], true, true]);
    has(line(blocked), 'show that a server was blocked and could not answer. The database is timed inside the admin server, so the slow answers may not come from MySQL.', 'Not known from the readings: whether ');
    has(say(guideOf([opened(), started(1240, { servers: blocked }), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')])),
        'Your next step Hand it to IT It is still slow, and this help has nothing more to try. Open the incident file and give it to IT.', 'Restart of MySQL: left out, because the readings show a blocked server that may be the admin server, and the database is timed inside that server, so MySQL may not be what was slow.');
    has(line(BUSY), 'Possible cause, not proven The server PC was busy: CPU reached 91% at 06:19 (amber line 70%) and memory reached 85% at 06:19 (amber line 80%).');
    // a figure that did not come with the check is said as missing
    assert.equal(line({ key: 'pc', outcome: 'lead', over: ['cpu'] }), 'Possible cause, not proven The server PC was busy: CPU reached a value that is not recorded at a time that is not recorded (amber line a value that is not recorded).');
    assert.equal(line({ key: 'pc', outcome: 'clear', from: at(9), to: at(31) }), 'Nothing recorded Server PC: every sample that is recorded from 06:09 to 06:31 was under the amber lines (CPU a value that is not recorded, memory a value that is not recorded).');
    has(say(guideOf([opened(), started(1240, { exports: all, servers: POOL, pc: BUSY })])), '3 possible causes so far. That is not proof.');
});

test('an archive run is worded by how its end is known and by where it lies against the slow answers', () => {
    has(line(archive([run(at(-20), at(20))])), 'Possible cause, not proven An archive ran from 05:40 to 06:20. It started before the last check that was not slow, and no end before the first slow check is recorded.');
    // an end that only its record gives may be later than the real one, so it is never said to have run at that time
    has(line(archive([run(at(-20), at(20), { restarted: null })])), 'An archive ran from 05:40 to 06:20 by its record. Nothing else confirms that end. It started before the last check that was not slow');
    hasNot(line(archive([run(at(-20), at(20), { restarted: null })])), 'was running', 'was already', 'The database is only checked');
    has(line(archive([run(at(10), at(12))])), 'By its record it ended before the first slow check, but not before the last check that was not slow. So it may still have run when the slow answers began.');
    // a start after the slow answers never clears it: an archive reads the database before its start is written
    const later = askedOf({ runs: [...HOUR, ...SLOW, round(at(19), 14)] });
    for (const text of [line(archive([run(at(20), at(25))])), line(archive([run(at(25), at(28))], { asked: later }))]) {
        has(text, 'Possible cause, not proven', 'Its recorded start is after the first', 'so this does not rule it out.');
        hasNot(text, 'did not', 'cannot have', 'too late');
    }
    has(line(archive([run(at(25), at(28))], { asked: later })), 'after the first check that was not slow any more');
    // an end that is not sure is shown as that, and the start is enough for a lead
    has(line(archive([run(at(11), at(20), { restarted: true })])), 'Possible cause, not proven An archive run started at 06:11. Its end is not known:');
    hasNot(line(archive([run(at(11), at(20), { restarted: true })])), '06:20', guide.UNKNOWN);
    has(line(archive([run(at(11), null, { live: false })])), 'Possible cause, not proven An archive run started at 06:11 and has no end saved yet.');
    hasNot(line(archive([run(at(11), null, { live: false })])), 'being prepared');
    has(line(archive([run(at(11), at(12))], { busy: true })), 'An archive is being prepared, or one has no end saved yet. Try again in a moment.');
    const day = line(archive([run(at(-26 * 60), null, { live: false })], { starting: false }));
    has(day, 'Could not be established Whether a visitor data archive ran at the time: cannot be told, because', 'and no end is recorded for it.');
    const never = line(archive([run(at(11), null, { live: false })], { starting: false }));
    has(never, 'Possible cause, not proven An archive run started at 06:11 and no end is recorded for it. The app was not working on an archive any more when it looked.');
    hasNot(never, 'yet', 'try again', 'still running');
    assert.deepEqual(rules.CODES.ended.filter((code) => !['known', 'record', 'not-known', 'not-saved', 'running', 'not-recorded'].includes(code)), []);
});

test('what ran long after the start stands apart: it is no lead, and "nothing recorded" would be wrong', () => {
    const now = at(200), asked = askedOf({ now });
    const late = (rows) => archive(rows, { asked, now });
    has(line(late([run(at(180), at(190))])), 'Also while it was slow An archive ran from 09:00 to 09:10. That is long after the first slow check, so it does not show how the slow answers began.');
    // the sentence stands once behind several of them
    const three = line(late([run(at(100), at(110)), run(at(180), at(190)), run(at(192), null)]));
    has(three, 'An archive ran from 07:40 to 07:50. An archive ran from 09:00 to 09:10. An archive run started at 09:12 and was still running');
    assert.equal(count(three, 'does not show how the slow answers began'), 1);
    const jobs = exported([job(at(-15), 'DATA_EXPORT_PLEDGES'), job(at(180), 'DATA_EXPORT_PLEDGES')], { asked });
    has(line(jobs), 'Possible cause, not proven An export was started at 05:45. Its end is not recorded. That is before the slow answers began: the database was still quick at 06:09. ' +
        'An export was started at 09:00. Its end is not recorded. That is long after the first slow check, so');
    const over = askedOf({ now, runs: [...HOUR, ...SLOW, round(at(74), 12)], closed: true, lastSeenAt: at(69), closedAt: at(90) });
    has(line(archive([run(at(80), at(85))], { asked: over, now })), 'After the slow answers An archive ran from 07:20 to 07:25. That is long after the first slow check, and a check in between was not slow any more, so');
    // in the panel it stands below the leads, and it is not among "Nothing recorded"
    const g = guideOf([opened(), step(200, 'start', { asked, checks: [late([run(at(180), at(190))]), exported([], { asked }), servers({}), pc(EACH_MINUTE)], reading: reading(200, 1240) })], {}, {}, { now });
    const text = say(g);
    has(text, 'The records do not explain it.', 'Nothing recorded: Exports and clean ups (', 'Also while it was slow An archive ran from 09:00 to 09:10.');
    has(words(parts(g).found), 'An archive ran from 09:00 to 09:10. Also while it was slow. Nothing found: exports and clean ups, the kiosk servers and the server PC. The records do not explain it.');
    hasNot(text, 'Nothing recorded: Archive', 'possible cause so far', 'These can be tried again');
    // one that still runs then is waited for, and is asked again with the next check of the database
    const runs = guideOf([opened(), step(200, 'start', { asked, checks: [late([run(at(180), null)]), exported([], { asked }), servers({}), pc(EACH_MINUTE)], reading: reading(200, 1240) })], {}, {}, { now, busy: true });
    has(say(runs), 'Your next step Wait for the archive to end A visitor data archive is running or being prepared');
    // several runs of one check are one row, and the row says that there are more
    const several = guideOf([opened(), step(200, 'start', { asked, checks: [late([run(at(100), at(110)), run(at(180), at(190))]), exported([], { asked }), servers({}), pc(EACH_MINUTE)], reading: reading(200, 1240) })], {}, {}, { now });
    has(words(parts(several).found), 'An archive ran from 07:40 to 07:50. Also while it was slow. 1 more below.');
    assert.deepEqual([runs.next.again, acts(html(runs))], [['archive'], ['guide-recheck']]);
});

test('a PC that was over its line the whole time is not said to have reached it', () => {
    const all = pc(EACH_MINUTE.map((s, i) => ({ ...s, memory: 82, cpu: i === 10 ? 91 : 10 })));
    has(line(all), 'The server PC was busy: CPU reached 91% at 06:19 (amber line 70%) and memory was at or over its line the whole time, at most 82% (amber line 80%).');
});

test('when the start of the slow answers is not known exactly, the page says what is known', () => {
    const withAsked = (asked) => say(guideOf([opened(), step(31, 'start', { asked, checks: [archive([], { asked }), exported([], { asked }), servers({}, { asked }), pc(EACH_MINUTE, { asked })], reading: reading(31, 1240) })]));
    has(withAsked(askedOf({ runs: [...HOUR.slice(0, 6), ...SLOW] })), 'The first slow check that is known was at 06:14. The last check that was not slow was at 05:29, and there is no usable check in between, so the start is not known more exactly.');
    const none = withAsked(askedOf({ runs: SLOW }));
    has(none, 'The first slow check that is known was at 06:14. The checks that are kept do not show the last check before it that was not slow, so the start is not known more exactly.', 'Could not be established Whether a visitor data archive ran at the time: cannot be told');
    hasNot(none, 'between', 'The records do not explain it');
    has(withAsked(askedOf({ runs: SLOW, unread: true })), 'The first slow check that is known was at 06:14. Older checks could not be read, so the start is not known more exactly.');
    has(withAsked(askedOf({ runs: [], since: null })), 'When the slow answers began is not known: the checks that are kept do not show it.');
    has(say(guideOf([opened(), step(31, 'start', { asked: askedOf({ runs: [], since: null }), checks: Object.values(CLEAR), reading: reading(31, 14) })])), 'was a backup or other work on the database planned around 06:16?');
    has(withAsked(askedOf({ runs: null, since: null })), 'When the slow answers began is not known: the saved checks could not be read completely.');
});

test('better, the same and worse come from the rules, with both figures, the alarm line of today and the usual answer', () => {
    const after = (r, before) => say(guideOf([opened(), startedWith(before || reading(31, 1240)), rechecked(r, before)]));
    // the newest answer and its result stand beside the next step, and the check before it with the alarm line below the checks
    has(after(reading(46, 14)), 'Your next step Ask IT: was a backup', 'Found so far The database took 14 ms at 06:46. Better. Usually 11 ms.', 'All checks and their times Better: The database was under the alarm line when this help last checked it, at 06:46: 14 ms, usually 11 ms.',
        "The check at 06:31: 1,240 ms. Alarm line: 500 ms with today's setting. One answer under the alarm line does not show that it will last. The incident closes by itself after 10 minutes without the alarm.");
    // only the backup is asked, and no line lists what is not asked
    hasNot(after(reading(46, 14)), 'left out', 'Not asked', 'Task Manager', 'timed inside the admin server');
    has(after(reading(46, 480)), 'Better: The database was under the alarm line when this help last checked it, at 06:46: 480 ms, usually 11 ms.');
    has(after(reading(46, 900)), 'The same: The database was slow when this help last checked it, at 06:46: 900 ms', 'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc on the server PC to open Task Manager', 'One answer each is too little to say whether it is getting quicker or slower.');
    hasNot(after(reading(46, 900)), 'does not show that it will last');
    // much faster is said, and so is that it is still slow
    const [faster, slower] = [after(reading(46, 520), reading(31, 4900)), after(reading(46, 4900), reading(31, 520))];
    has(faster, 'The database took 520 ms at 06:46. Still over the alarm line, but faster. Usually 11 ms.', 'Still over the alarm line, but faster: The database was slow when this help last checked it, at 06:46: 520 ms', 'The check at 06:31: 4,900 ms.', 'One answer each is too little to say that it stays that way.');
    has(slower, 'Still over the alarm line, and slower: The database was slow when this help last checked it, at 06:46: 4,900 ms');
    for (const text of [faster, slower]) hasNot(text, 'The same:', 'getting quicker or slower');
    has(after(reading(46, 12), reading(31, 14)), 'The same: The database was under the alarm line', 'The slow answers may already have been over at the check before.');
    has(after(reading(46, 900), reading(31, null)), 'Better: The database was slow when this help last checked it', 'The check at 06:31: no answer in time, or an error.');
    has(after(reading(46, null), reading(31, null)), 'The same: The database did not answer when this help last checked it, at 06:46.', 'The check still fails.');
    const failed = guideOf([opened(), started(), rechecked(reading(46, null))]);
    has(say(failed), 'Your next step Check the database again If this page shows the panel "Database not reachable", read it first: it shows what can still be read without the database.',
        'Found so far The database did not answer at 06:46. Worse. Usually 11 ms.', 'Worse: The database did not answer when this help last checked it, at 06:46.');
    assert.deepEqual(acts(html(failed)), ['guide-recheck']);
    // the servers matter for the figure only when their check found something or could not be read
    for (const [check, told] of [[CLEAR.servers, false], [POOL, true], [servers({ kiosk: null }), true]]) assert.equal(say(guideOf([opened(), started(1240, { servers: check })])).includes('The answer is timed inside the admin server, so a busy server also makes it look slow.'), told);
    // the first check has nothing to be compared with, and the page works out no result of its own
    const first = (change) => say(guideOf([opened(), startedWith(reading(31, 1240, change))]));
    has(first({}), 'The database was slow when this help last checked it, at 06:31: 1,240 ms, usually 11 ms.', "Alarm line: 500 ms with today's setting.");
    hasNot(first({}), 'Better:', 'Worse:', 'The same:', "Can't tell", 'under the alarm line');
    has(first({ rounds: 'woke-up' }), 'The server PC has just woken up or the server has just started.');
    has(first({ rounds: 'stopped' }), 'The regular checks have not run lately, so this incident may not be up to date.');
    has(first({ line: null }), 'The database answered when this help last checked it, at 06:31: 1,240 ms, usually 11 ms.');
    has(first({ line: null, usual: null, ms: null, failed: null }), 'Your next step Check the database again The last check of this help gave no usable answer.', 'Found so far The check at 06:31 gave no usable answer.', 'The database gave no usable answer when this help last checked it, at 06:31.', 'The alarm line cannot be worked out for this incident. The usual answer time is not recorded.');
    // the database answers, and what the app asked it waits
    has(first({ ms: null, failed: null, waited: true }), 'Your next step Check the database again The last check of this help gave no usable answer.', 'The database answered at 06:31, but the questions of the app had to wait, for example for a lock.',
        'The database answered when this help last checked it, at 06:31, but the questions of the app had to wait, for example for a lock.');
    // "under the alarm line" comes from a code of the rules
    has(first({ ms: 14 }), 'One answer under the alarm line does not show that it will last. The incident closes by itself after 10 minutes without the alarm.');
    // without regular checks no incident closes by itself
    has(first({ ms: 14, rounds: 'stopped' }), 'One answer under the alarm line does not show that it will last.');
    hasNot(first({ ms: 14, rounds: 'stopped' }), 'closes by itself');
    has(say(guideOf([opened(), startedWith(reading(31, 1240, { rounds: 'stopped' })), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')])),
        'Restart of MySQL: left out, because the regular checks have not run lately, so this incident may not be up to date.');
    // a regular check that was quick again after the check of this help
    const quick = guideOf([opened(), started()], {}, {}, { runs: [{ at: iso(at(34)), results: [{ key: 'database', status: 'ok', latencyMs: 12 }] }], now: at(35) });
    has(say(quick), 'The database was slow when this help last checked it, at 06:31: 1,240 ms, usually 11 ms.', 'Your next step Check the database again The regular check at 06:34 was under the alarm line again (12 ms).');
    assert.deepEqual(acts(html(quick)), ['guide-recheck']);
    // and one that was slow again after a quick check of this help
    const slow = guideOf([opened(), started(14)], {}, {}, { runs: [{ at: iso(at(40)), results: [{ key: 'database', status: 'warn', latencyMs: 1240 }] }], now: at(41) });
    has(say(slow), 'The database was under the alarm line when this help last checked it, at 06:31: 14 ms, usually 11 ms.', 'Your next step Check the database again The regular check at 06:40 was slow again (1,240 ms).');
    assert.deepEqual(acts(html(slow)), ['guide-recheck']);
    // slow at both: nothing was quick in between, so it is not "again"
    const both = guideOf([opened(), startedWith(reading(31, 1240, { rounds: 'stopped' })), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')], {}, {}, { runs: [{ at: iso(at(36)), results: [{ key: 'database', status: 'warn', latencyMs: 1250 }] }], now: at(38) });
    has(say(both), 'The database was slow when this help last checked it, at 06:31: 1,240 ms, usually 11 ms.', 'Your next step Check the database again The regular check at 06:36 was slow too (1,250 ms).');
    // an answer of another version of the server has no figure
    has(say({ ...slow, next: { ...slow.next, regular: undefined } }), 'The regular check at a time that is not recorded was slow again.');
    hasNot(say({ ...guideOf([opened(), started(14)]), summary: { ...guideOf([opened(), started(14)]).summary, band: null } }), 'under the alarm line');
    const old = guideOf([opened(), started(), rechecked(reading(46, 14))], {}, { clearAfter: null }, { now: at(70) });
    has(say(old), 'Your next step Check the database again This help last checked it at 06:46, and that says nothing about now.', 'One answer under the alarm line does not show that it will last. The app keeps');
    assert.deepEqual(acts(html(old)), ['guide-recheck']);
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
        has(text, "Can't tell: " + guide.say('pair', reason, {}), 'The check at 06:31: 1,240 ms.', 'when this help last checked it, at 06:46');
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
    has(say(guideOf([opened(), step(31, 'start', { v: 2 }), rechecked(reading(46, 14), null)])), "there is no check before it, so there is nothing to compare. Alarm line: 500 ms with today's setting.");
    // a regular health check is never called a check of the guide
    const regular = reading(31, 1240, { pid: null, steady: null });
    has(told(reading(46, 14), regular), "Can't tell: one of the two is a regular health check, which this guide did not take itself, so the two are not compared. The regular check at 06:31: 1,240 ms.");
    hasNot(told(reading(46, 14), regular), 'admin server, so they');
    // the reading of a closed incident, as the rules make it from a health round: no process, and saved as JSON
    const round59 = JSON.parse(JSON.stringify(rules.readingOf({ check: { status: 'ok', latencyMs: 12 }, evidence: EVIDENCE, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE, at: at(59), started: STARTED })));
    assert.deepEqual([round59.pid, round59.ms], [null, 12]);
    const shut = guideOf([opened(), startedWith(round59), closing()], CLOSED);
    assert.deepEqual(shut.next.leftOut.map((left) => left.reason), ['closed', 'closed']);
    has(say(shut), 'The regular check at 06:59: 12 ms.');
    hasNot(say(shut), 'The check at', 'does not show that it will last');
    has(say(guideOf([opened(), startedWith({ ...round59, pid: undefined }), closing()], CLOSED)), 'The regular check at 06:59: 12 ms.');
    // a later look at a closed incident has no result, so only its own figure stands there
    const twice = say(guideOf([opened(), startedWith(round59), closing(), step(64, 'retry', { reading: { ...round59, at: at(62), ms: 13 } })], CLOSED));
    has(twice, 'The regular check at 07:02: 13 ms.');
    hasNot(twice, '06:59: 12 ms');
    // a clock that was changed keeps the result and says so
    has(told(reading(46, 14, { steady: b.steady + 16 * MIN })), 'Better: The database was under the alarm line', "The PC's clock was changed between the two checks. Both answer times are still right, but times of day are not put in order.");
    has(told(reading(46, 14), b, null), 'Better: The database was under the alarm line', "Whether the PC's clock was changed between the two checks cannot be told, so times of day are not put in order.");
    hasNot(told(reading(46, 14)), "PC's clock");
});

test('what the later checks say about the archive stands beside its lead, and about waiting requests under the newest check', () => {
    const then = (more, row) => say(guideOf([opened(), started(1240, RUNNING), rechecked(reading(46, 14), undefined, more)], row));
    for (const code of rules.CODES.archive) has(then({ archive: { code, at: at(46) } }), guide.say('archive', code, { at: at(46) }, VIEW));
    for (const code of rules.CODES.waits) has(then({ waits: { code, from: at(31), to: at(46) } }), guide.say('waits', code, { from: at(31), to: at(46) }, VIEW));
    has(then({ archive: { code: 'fits', at: at(46) } }), 'Every check up to the end of the archive was slow, and the first one after it, at 06:46, was not. That fits the lead, but it does not prove it.');
    has(then({ archive: { code: 'against', at: at(40) } }), 'The database was already under the alarm line at 06:40, while the archive was still running, so this speaks against the lead.');
    has(then({ archive: { code: 'not-known', at: null } }), 'Whether the slow answers stopped with the archive cannot be told from the checks.');
    has(then({ archive: { code: 'too-early', at: at(46) } }), 'The archive ended only a few minutes before the check at 06:46, which was still slow. It is too early to say whether the archive explains it.');
    has(then({ archive: { code: 'not-all', at: null } }), 'Only the archives nearest to the first slow check are listed.');
    has(then({ archive: { code: 'order-not-known', at: null } }), 'So the order of the archive and the checks cannot be told.');
    has(then({ waits: { code: 'not-yet', from: null, to: null } }), 'Whether requests still wait for a database connection is not known yet: no whole reading from after the step before is saved so far.');
    for (const code of ['still', 'stopped']) has(then({ waits: { code, from: at(31), to: at(46) } }), 'Requests, the check itself included,');
    has(then({ waits: { code: 'none-since', from: at(31), to: at(46) } }), 'No request has waited for a database connection in the readings from 06:31 to 06:46. Few requests may have been made in that time.');
    const lead = html(guideOf([opened(), started(1240, RUNNING), rechecked(reading(46, 14), undefined, { archive: { code: 'fits', at: at(46) } })]));
    assert.match(lead, /<li data-v="lead">(?:(?!<\/li>).)*That fits the lead, but it does not prove it\.<\/small><\/li>/);
    assert.equal(count(lead, 'That fits the lead'), 1);
    // nothing is said without a code, and what looked settled is left out once the alarm was seen again long after
    hasNot(then({}), 'the archive alone', 'fits', 'speaks against', 'database connection in the readings', 'The alarm was still seen');
    const again = then({ archive: { code: 'fits', at: at(46) }, waits: { code: 'none-since', from: at(31), to: at(46) } }, { last_seen_at: iso(at(70)) });
    has(again, 'The alarm was still seen at 07:10, long after this help last checked the database, so that check does not show how it went on.');
    hasNot(again, 'fits the lead', 'No request has waited');
});

test('the steps for a person come one at a time, and the restart of MySQL comes last in the words of the playbook', () => {
    // Task Manager first, because it only helps while the database is slow, then IT, then the restart
    has(say(guideOf([opened(), started(), answered(33, 'disk', 'nothing')])), 'Your next step Ask IT: was a backup or other work on the database planned around 06:14? A backup reads the whole database, and the app keeps no record of backups.');
    assert.deepEqual(acts(html(guideOf([opened(), started(), answered(33, 'disk', 'nothing')]))), [...buttons('backup'), 'guide-recheck']);
    const disk = [opened(), started(), answered(33, 'backup', 'yes')];
    has(say(guideOf(disk)), 'Possible cause, not proven Staff said that a backup or other work on the database was planned around that time.',
        'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc on the server PC to open Task Manager, and click the Disk column. It shows this moment only, not the time the incident opened.',
        'Do not end any program because of it.', 'Why this step: What is busy on the disk now may be what slows the database.');
    assert.deepEqual(acts(html(guideOf(disk))), ['guide-answer-disk-mysql', 'guide-answer-disk-other', 'guide-answer-disk-nothing', 'guide-answer-disk-not-checked', 'guide-recheck']);
    // an answer has no check of the database, so the newest check stays the one before it
    has(say(guideOf(disk)), 'when this help last checked it, at 06:31: 1,240 ms');
    const far = say(guideOf(disk, {}, { mysql: 'elsewhere' }));
    has(far, "Your next step Ask IT what is using the disk on the PC that runs the database The kiosk's database does not run on this PC. It shows this moment only, not the time the incident opened.");
    hasNot(far, 'Ctrl', 'end any program');
    // work that IT planned gets its time first
    const wait = guideOf([...disk, answered(34, 'disk', 'nothing')]);
    has(say(wait), 'Your next step Let the planned work end Staff said that work on the database was planned around 06:14. If it still runs, let it end. Then check the database again. Check the database again Do not restart the server or MySQL before that.');
    assert.deepEqual(acts(html(wait)), ['guide-recheck']);
    const last = guideOf([...disk, answered(34, 'disk', 'nothing'), rechecked(reading(46, 1240))]);
    assert.deepEqual([last.next.next, last.next.askFirst], ['restart', ['exports', 'backup', 'archive']]);
    const out = html(last);
    assert.equal(count(out, 'First make sure'), 1);
    has(words(out), 'Your next step Last step: restart MySQL in a quiet moment Visitors cannot sign off while MySQL restarts. ' +
        'First make sure that no export, no backup and no visitor data archive is running, because a restart would break it off. A System Admin sees an archive under Visitor Data Archive.',
        'Why this step: It is the only step that changes something, so it comes last and only while the database is still slow.', 'Task Manager Staff said that nothing stood out in the use of the disk when they looked.');
    has(out, '<p class="mt-go-why">If it stays slow for an hour, restart MySQL by hand at a quiet time: <strong>Services</strong>, right-click <strong>MySQL84</strong>, <strong>Restart</strong>.</p>');
    assert.ok(out.indexOf('First make sure') < out.indexOf('<strong>Services</strong>'), 'what to make sure of first stands above the sentence of the playbook');
    assert.deepEqual(acts(out), ['guide-answer-restart-done', 'guide-answer-restart-not-done', 'guide-recheck']);
    hasNot(html(guideOf(disk)), 'MySQL84', 'First make sure');
    for (const none of ['', null, 42]) has(say({ ...last, restartStep: none }), "Ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.");
    has(say({ ...last, next: { ...last.next, askFirst: [] } }), 'cannot sign off while MySQL restarts. If it stays slow');
    has(say({ ...last, next: { ...last.next, askFirst: ['new-code', 'backup'] } }), 'First make sure that no backup is running, because a restart would break it off. If it stays slow');
    // every answer is shown as what staff said
    const before = { backup: [], disk: [answered(33, 'backup', 'no')], restart: [answered(33, 'backup', 'no'), answered(34, 'disk', 'nothing')] };
    for (const key of Object.keys(before)) {
        for (const answer of rules.CODES[key]) has(say(guideOf([opened(), started(), ...before[key], answered(35, key, answer)])), guide.WORDS[key][answer]);
    }
    const done = say(guideOf([opened(), started(), answered(33, 'backup', 'not-found-out'), answered(34, 'disk', 'mysql'), answered(35, 'restart', 'done'), answered(36, 'restart', 'not-done')]));
    has(done, 'Not known Staff could not find out whether a backup or other work on the database was planned.', 'Possible cause, not proven Staff said that MySQL (mysqld) used the disk most when they looked.',
        'Done Staff said that MySQL was restarted by hand.', 'Your next step Check the database again This shows whether the restart helped.');
    hasNot(done, 'was not restarted');
    has(say(guideOf([...disk, answered(34, 'disk', 'nothing'), answered(35, 'restart', 'not-done')])), 'Not done Staff said that MySQL was not restarted.');
});

test('the restart that was offered can be answered an hour later, before a new check and after one that is quick', () => {
    const offered = [opened(), started(), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')], RESTART = buttons('restart');
    // the page stayed open, and the last check is an hour old: the check comes first, and the restart can be answered beside it
    const old = guideOf(offered, {}, {}, { now: at(95) }), text = say(old);
    assert.equal(old.next.next, 'check-old');
    has(text, 'If you restarted MySQL by hand since, save it here: Done Not done');
    assert.ok(text.indexOf('Next step:') < text.indexOf('If you restarted'), 'the next step stands first');
    assert.deepEqual(acts(html(old)), ['guide-recheck', ...RESTART]);
    // quick again: only whether it was done is asked, without the reason for doing it
    const quick = guideOf([...offered, rechecked(reading(46, 12))]);
    assert.equal(quick.next.next, 'asked-restart');
    has(say(quick), 'Your next step Was MySQL restarted by hand during this incident? If nobody did, press Not done.');
    hasNot(say(quick), 'Why this step', 'left out', 'If you restarted');
    assert.deepEqual(acts(html(quick)), [...RESTART, 'guide-recheck']);
    // a check that holds the restart back has its button at the next step, and no second one below
    const held = guideOf([opened(), started(1240, { archive: archive(null, { busy: false }) }), answered(33, 'disk', 'nothing'), answered(34, 'backup', 'no')]);
    assert.deepEqual([held.next.next, acts(html(held))], ['retry', ['guide-checks', 'guide-recheck']]);
});

test('no button is offered while a press is out, no step can be saved, the database does not answer or its next check must wait', () => {
    const g = (outer) => guideOf([opened(), started(1240, { archive: archive(null) })], {}, outer);
    assert.equal(acts(html(g())).length, 6);
    const held = [[{ pressing: true }, {}, 'Another step for this incident is still being worked on or saved. The buttons come back when it has ended.'],
        [{}, { local: 'local' }, 'The database does not answer right now, so no step can be saved. The buttons come back when it answers.'],
        [{}, { local: 'silent' }, 'The page has no new answer from the server, so no step can be saved. The buttons come back when it answers.']];
    for (const [outer, view, why] of held) {
        const out = html(g(outer), view);
        hasNot(out, '<button', 'data-act', 'mt-btns');
        has(words(out), why, 'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc on the server PC to open Task Manager', 'Could not be read: Archive.');
    }
    // with every step used up there is no question that nobody can answer: the file goes to IT, and it can still be opened
    for (const stepsLeft of [0, null]) {
        const out = html(g({ stepsLeft }));
        assert.deepEqual([acts(out), count(words(out), 'No more steps can be saved for this incident.')], [['file'], 1]);
        has(words(out), 'Your next step This help has no step left No more steps can be saved for this incident. Open the incident file and give it to IT.');
        hasNot(words(out), 'Task Manager', 'Why this step');
        assert.deepEqual(acts(html(guideOf([opened(), started(14)], {}, { stepsLeft }))), [], 'it is quick, so nobody has to do anything');
    }
    hasNot(say(g()), ...held.map(([, , why]) => why));
    // after a check that failed, only the presses that time the database wait
    const failed = (outer, view) => html(guideOf([opened(), started(null, { archive: archive(null) })], {}, outer), view);
    const wait = { readingAt: at(62), waitMs: 120000 };
    assert.deepEqual(acts(failed(wait)), ['guide-checks']);
    has(words(failed(wait)), 'The last check of this help gave no usable answer. The next one can start at 07:02.');
    // how long the wait still is comes from the server, and the page counts it down from when it got it
    assert.deepEqual(acts(failed(wait, { shownFor: 119999 })), ['guide-checks']);
    assert.deepEqual(acts(failed(wait, { shownFor: 120000 })), ['guide-recheck', 'guide-checks'], 'at that time the button is back');
    hasNot(failed(wait, { shownFor: 120000 }), 'The next one can start');
    assert.deepEqual(acts(failed({ readingAt: undefined })), ['guide-recheck', 'guide-checks'], 'no time to wait for');
    assert.deepEqual(acts(failed(wait, { shownFor: undefined })), ['guide-checks'], 'without the time gone by nothing shows that the wait is over');
    assert.deepEqual(acts(html(guideOf([opened()], {}, wait))), [], 'the first press of an open incident times the database too');
    assert.deepEqual(acts(html(guideOf([opened(), closing()], CLOSED, wait))), ['guide-checks'], 'a closed incident is never timed');
    hasNot(say(guideOf([opened(), closing()], CLOSED, wait)), 'The next one can start');
    // one press at a time: every button waits, and the pressed one says so
    const sent = html(g(), { sending: 'guide-recheck' });
    assert.equal(count(sent, ' aria-disabled="true">'), 6);
    has(sent, 'data-act="guide-recheck" aria-disabled="true">Checking</button>', 'data-act="guide-checks" aria-disabled="true">Try these again</button>');
    // a press can take 15 seconds at a slow database, so the wait is said, and an answer is saved and not checked
    const WAIT = '<p class="mt-soft">This takes a few seconds, and up to 15 seconds while the database is slow. The result shows here by itself.</p>';
    assert.equal(count(sent, WAIT), 1);
    const other = html(g(), { sending: 'other' });
    assert.deepEqual([count(other, ' aria-disabled="true">'), count(other, 'A step for another incident is still being worked on. The buttons can be used when it has ended.')], [6, 1]);
    has(html(g(), { sending: 'guide-answer-disk-nothing' }), 'data-answer="nothing" aria-disabled="true">Saving</button>', 'aria-disabled="true">Check the database again</button>', WAIT);
    hasNot(html(g()) + other, 'disabled="true">Checking', 'Saving', 'This takes a few seconds');
    hasNot(html(g()), 'disabled', 'another incident');
});

test('a press that was refused says so under the buttons, and one that was not saved for sure above the steps', () => {
    const g = guideOf([opened(), started()]);
    // under the last button, where the reader pressed, and above the sentence about a button that is held back
    const note = (notice, more) => (html({ ...g, ...more }, { notice }).match(/Check the database again<\/button><\/div><p class="mt-walk-note">([^<]*)<\/p>/) || [])[1];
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
    assert.equal(note({ code: 'wait', retryAt: at(62) }), 'The last check of this help gave no usable answer. The next one can start at 07:02.');
    assert.equal(note({ code: 'no-guide', reason: 'new-code' }), 'This incident has no step by step help.');
    assert.deepEqual([note({ code: 'new-code' }), note(null)], [guide.UNKNOWN, undefined]);
    // the results of a press that was not saved for sure stay on the page with what happened to the save
    const press = rules.stateOf([rechecked(reading(46, 14), undefined, { checks: [archive([run(at(11), at(20))])], waits: { code: 'not-yet', from: null, to: null } })], OPENED).steps[0];
    for (const [saved, sentence] of [['not-sure', 'It is not certain that this was saved.'], ['no', 'Not saved, so the incident file will not show this. Try again.'], ['too-big', 'Not saved, because the step is too large. Tell the team.']]) {
        has(say({ ...g, pressing: saved === 'not-sure' }, { unsaved: { saved, step: press } }), 'Your next step ' + sentence + ' Checked the database again at 06:46. Better: under the alarm line at this check, slow at the one before. The check at 06:31: 1,240 ms. The check at 06:46: 14 ms.',
            'Whether requests still wait for a database connection is not known yet: no whole reading from after the step before is saved so far.', 'Possible cause, not proven An archive ran from 06:11 to 06:20.');
    }
    has(say({ ...g, pressing: true }, { unsaved: { saved: 'not-sure', step: press } }), 'Another step for this incident is still being worked on or saved.');
    // what the checks say about the archive stands beside it here too, or under the reading when the archive is not in this step
    for (const [checks, place] of [[[archive([run(at(11), at(20))])], /<li data-v="lead">(?:(?!<\/li>).)*speaks against the lead\.<\/small><\/li>/], [[], /<p class="mt-soft">[^<]*speaks against the lead\.<\/p>/]]) {
        const out = html(g, { unsaved: { saved: 'no', step: { ...press, checks, archive: { code: 'against', at: at(24) } } } });
        assert.match(out, place);
        assert.equal(count(out, 'speaks against the lead'), 1);
    }
    // the copy goes once the saved steps hold a step with its time and its kind
    const later = guideOf([opened(), started(), rechecked(reading(46, 14))]);
    assert.deepEqual([later, g, null, { ...later, v: 2 }].map((had) => guide.isSaved(had, press)), [true, false, false, false]);
    assert.deepEqual([{ ...press, did: 'retry' }, { ...press, at: at(47) }, null].map((other) => guide.isSaved(later, other)), [false, false, false]);
    hasNot(say(later, { unsaved: { saved: 'not-sure', step: press } }), 'It is not certain');
    hasNot(say(g, { unsaved: { saved: 'yes', step: press } }), 'Checked the database again at', 'Saved with this incident');
    hasNot(say(g, { unsaved: { saved: 'no', step: null } }), 'Not saved');
    // an answer that was not saved has no check of the database to show
    const answer = say(g, { unsaved: { saved: 'no', step: rules.stateOf([answered(33, 'backup', 'yes')], OPENED).steps[0] } });
    has(answer, 'Try again. Answered a question at 06:33. Possible cause, not proven Staff said that a backup or other work on the database was planned around that time. Look at what uses the disk on the server PC');
    assert.equal(count(answer, 'The check at'), 0);
    // the first press, not saved: its reading and its checks stand above the page as it was before the press
    const first = say(guideOf([opened()]), { unsaved: { saved: 'no', step: rules.stateOf([started()], OPENED).steps[0] } });
    has(first, "Try again. Started the checks at 06:31. The check at 06:31: 1,240 ms. Alarm line: 500 ms with today's setting. Usual answer: 11 ms. Nothing recorded Archive:",
        'Confirmed: at least 3 database checks in a row were slow, and the incident opened at 06:16.');
    hasNot(first, guide.UNKNOWN);
});

test('an incident without a guide keeps its panel, and a guide that cannot be shown is one grey line without a button', () => {
    for (const none of [null, undefined, 'guide', 0]) assert.deepEqual({ ...guide.panel(none, VIEW) }, { next: '', found: '', all: '', note: '' });
    const full = guideOf([opened(), started()]);
    const grey = '<p class="mt-soft mt-gap">The step by step help is not available for this incident right now.</p>';
    for (const refused of ['no-opening', 'error', 'new-code']) assert.equal(html({ v: 1, refused }), grey);
    for (const broken of [{ ...full, refused: 'error' }, { ...full, summary: null }, { ...full, summary: 'none' }, { ...full, next: null }, { ...full, next: 'none' }]) assert.equal(html(broken), grey);
    assert.equal(html({ ...full, v: 2 }), '<p class="mt-soft mt-gap">The steps of this incident were saved by a newer version of the kiosk than this page knows, so they are not shown. Reload the page.</p>');
    assert.deepEqual([full, { ...full, v: 2 }, { ...full, v: '1' }, { v: 1, refused: 'error' }, { ...full, refused: 'error' }, { ...full, summary: null }, null].map(guide.isFull), [true, false, false, false, false, false, false]);
    // without a view no time can be written, and nothing is held back that the guide itself does not hold back
    const bare = Object.values(guide.panel(full)).join('');
    shown.push(bare);
    has(words(bare), 'The slow answers began between a time that is not recorded and a time that is not recorded.');
    assert.equal(acts(bare).length, 5);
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
    hasNot(words(lost), 'The records do not explain it', 'gave no result', 'lead', 'possible cause');
    hasNot(lost, '<p></p>');
    // when no step at all can be read, the page looks like before the first press and still says it
    const only = guideOf([opened(), damaged()[0]]);
    assert.deepEqual([only.summary.used, only.next.next], [false, 'start']);
    has(words(parts(only).all), 'How this help works 1 saved step could not be read. This help follows the same rules');
    const before = at(-7 * 24 * 60);
    const twice = guideOf([event(before, 'opened'), step(-600, 'start', { opening: before }), step(-599, 'answer', { opening: before }), event(before + MIN, 'resolved', { auto: true }), event(OPENED, 'reopened'), started()]);
    assert.deepEqual([twice.opening, twice.summary.others], [OPENED, { [before]: 2 }]);
    // the page script makes its lists in its own context, so they are copied before they are compared
    const earlier = (...given) => [...guide.earlier(...given)];
    assert.deepEqual(earlier(twice, { day: (ms) => new Date(ms).toISOString().slice(0, 10) }), ['An earlier opening on 2026-12-10 also has 2 saved steps.']);
    // the panel names the newest one in one line, and says that this opening is not the first
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    has(say(twice, { day }), 'usually 11 ms. This incident opened again at 06:16. An earlier opening on 2026-12-10 also has 2 saved steps. Why this step:');
    const unused = guideOf([event(before, 'opened'), step(-600, 'start', { opening: before }), event(before + MIN, 'resolved', { auto: true }), event(OPENED, 'reopened')]);
    has(say(unused, { day }), 'Your next step Let the app look', 'and the incident opened again at 06:16. The cause is not known.', 'How this help works An earlier opening on 2026-12-10 also has 1 saved step.');
    hasNot(say(g, { day }), 'opened again', 'earlier opening');
    assert.deepEqual(earlier({ summary: { others: { [before]: 1, [before - MIN]: 3, [before + 1]: 0, 'new-code': 4, NaN: 2, Infinity: 5 } } }), ['An earlier opening also has 3 saved steps.', 'An earlier opening also has 1 saved step.']);
    assert.deepEqual([earlier(null), earlier(g), earlier({ summary: { others: null } }), earlier({ summary: { others: '12' } })], [[], [], [], []]);
    assert.equal(guide.say('note', 'unused'), 'No step of the guide is saved for this incident.');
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
    const early = guideOf([opened(), answered(30, 'disk', 'nothing'), started(1240, { exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: servers({}, { now: OPENED + 30000 }) })]);
    const timed = html(early, { clock: (ms) => '<u>' + ms + '</u>', notice: { code: 'wait', retryAt: at(62) }, unsaved: { saved: 'no', step: rules.stateOf([rechecked(reading(46, 14))], OPENED).steps[0] } });
    has(timed, `The next one can start at ${u(at(62))}.</p>`, `Checked the database again at ${u(at(46))}.</p>`, `An export was started at ${u(at(12))}.`,
        `<small>The readings of this time are saved by ${u(early.summary.notKnown[0].retryAt)}. Try again then.</small>`, `was a backup or other work on the database planned around ${u(at(14))}?</p>`);
    hasNot(timed, '<u>');
    const last = guideOf([opened(), started(), answered(33, 'backup', 'no'), answered(34, 'disk', 'nothing')], {}, { restartStep: HOSTILE + ' **Services**' });
    has(html(last), '<p class="mt-go-why">&lt;img src=x onerror=alert(1)&gt; <strong>Services</strong></p>');
    assert.ok(shown.length > 150, 'the pages drawn by the tests above are looked through too');
    const ACTS = ['file', 'guide-checks', 'guide-recheck', ...['backup', 'disk', 'restart'].flatMap((key) => rules.CODES[key].map((answer) => `guide-answer-${key}-${answer}`))];
    for (const out of shown) {
        hasNot(out, '<a ', 'href', 'onclick', '<script', '<form', '<input', 'javascript:', 'data-page', 'fix-', '<ul class="mt-inv-list mt-walk-list"></ul>');
        for (const act of acts(out)) assert.ok(ACTS.includes(act), act);
        for (const [, v, tag] of out.matchAll(/<li data-v="([^"]*)"><span class="mt-inv-here">([^<]*)<\/span>/g)) {
            assert.ok(['lead', 'clear', 'unknown', 'said'].includes(v), v);
            assert.equal(v === 'lead', tag.includes('not proven'), `${v}: ${tag}`);
            assert.equal(v === 'clear' && tag !== 'Backup' && tag !== 'Task Manager', tag === 'Nothing recorded', `${v}: ${tag}`);
        }
        // every check has its tag, and every row beside the next step its sign
        assert.equal(count(out, '<li data-v='), count(out, '<span class="mt-inv-here">') + [...out.matchAll(/<li data-v="[a-z]+"><svg/g)].length);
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
