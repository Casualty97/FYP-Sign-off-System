// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page says about an incident in one sentence: the tablets that stay without questions
// after a fault is over, the wall screen, a mail fault in the words of its check, and no claim that a check cannot prove.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { incidentPage } = require('./helpers/incidentPage');

process.env.TZ = 'Asia/Singapore';
const NOW = Date.parse('2026-12-23T02:00:00Z'), MIN = 60000, DAY = 24 * 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').trim();
const TABLETS = 'Open the kiosk page again on each tablet where the questions are missing.';
const row = (more = {}) => ({ id: 7, status: 'open', detector: 'path', kind: 'fault', subject: 'questions', severity: 'critical', title: 'Feedback questions not loading (2 checks in a row)', opened_at: iso(NOW - 60 * MIN),
    last_seen_at: iso(NOW - MIN), resolved_at: null, resolved_by: null, verdict: null, occurrences: 2, evidence: { state: 'down', runs: 2, summary: 'The questions answered 500' }, ...more });
const ended = (ago, more) => row({ status: 'resolved', resolved_by: 'auto', last_seen_at: iso(NOW - ago - 5 * MIN), resolved_at: iso(NOW - ago), ...more });

// what the page says about one incident: panel (the box "Your next step"), todo (the line "What to do" of its file),
// effect (now and after it), flag (the line under "What was found") and part (its box on the map)
function said(inc, data = {}) {
    const page = incidentPage(NOW);
    page.set({ inc, data });
    page.run('incidentsList = [inc]; incidentsLoadedAt = Date.now(); mi.fileId = "7"; incidentsDetail.set("7", { data });');
    const file = page.run('miFileShort("7", inc, {}, miEnding(inc))');
    return { html: page.run('miFixHtml(inc, data)'), panel: words(page.run('miFixHtml(inc, data)')), todo: words(/<dt>What to do<\/dt><dd>(.*?)<\/dd>/.exec(file)[1]),
        effect: [...page.run('miEffect(inc)')], flag: page.run('miFlag(inc)'), part: page.run('miPartOf(inc)'), page };
}

const incidentTile = (page, state) => page.run(`(({ label, value }) => ({ label, value }))(incidentFacts({ detector: 'path', subject: 'wall', status: 'open', evidence: { state: '${state}' } })[0])`);

test('a database that came and went, or still does, says how often and how long it was away', () => {
    const evidence = { status: 'down', metric: 'database', runs: 9, times: 7, awaySeconds: 200, since: iso(NOW - 20 * MIN) }, one = (more, ev = {}) => ({ detector: 'services', kind: 'down', subject: 'database', title: 'Database comes and goes', ...more, evidence: { ...evidence, ...ev } });
    const over = { status: 'resolved', resolved_at: iso(NOW - 2 * MIN), title: 'Database came and went for 18 minutes' }, until = { until: iso(NOW - 2 * MIN) };
    const tiles = (inc) => { const { page } = said(row(inc)); return [...page.run('incidentFacts(inc).map((f) => [f.label, f.value, f.hint || ""].join(" "))')].join(', '); };
    assert.match(tiles(one()), /^\S+ Down ?, Did not answer 7 times about 3 min together, Since [^,]+$/);
    assert.match(tiles(one(over, until)), /, Since [^,]+, Until [^,]+$/);
    assert.equal(said(row(one())).flag, 'database comes and goes: it did not answer 7 times, about 3 min together');
    // nothing proves how long
    assert.match(tiles(one(over, { ...until, awaySeconds: 0 })), /Did not answer 7 times how long is not known,/);
    assert.match(said(row(one(over, { ...until, awaySeconds: 0 }))).flag, /it did not answer 7 times, how long is not known$/);
    assert.match(said(row(one(over, until))).flag, /^database came and went until .+: it did not answer 7 times, about 3 min together$/);
});

test('an outage that went on after a pause of the checks, and whose end is not on record, has no length', () => {
    const label = (stillDown) => said(ended(10 * MIN, { detector: 'services', kind: 'down', subject: 'database', title: 'Database down', closing: { reason: null, stillDown } })).page.run('miEnding(inc)[1]');
    assert.equal(label(null), 'Closed after 50 min');
    assert.equal(label({ since: iso(NOW - 60 * MIN), pauses: [[iso(NOW - 40 * MIN), iso(NOW - 30 * MIN)]] }), 'Closed');
});

test('photos that cannot be saved stop only the visitors who took one', () => {
    const file = (state) => said(row({ subject: 'save', title: 'Photos cannot be saved (2 checks in a row)', evidence: { state, runs: 2, summary: 'x' } })), save = (state) => file(state).effect;
    assert.deepEqual([file('warn').part, file('down').part], ['pc', 'database']);
    assert.deepEqual(save('warn'), ['Visitors with a photo may not be able to sign off. Without one it works.', 'Visitors with a photo may not have been able to sign off.']);
    assert.deepEqual(save('down'), ['Visitors may not be able to save their sign off.', 'Visitors may not have been able to save their sign off.']);
});

test('questions that load again: the tablets that opened the page during the fault still need somebody', () => {
    const gone = said(row({ look: 'gone' }));
    assert.equal(gone.panel, 'Look at each tablet ' + TABLETS + ' The newest check did not find the fault any more. When it stays that way, the incident closes by itself.');
    assert.equal(gone.todo, TABLETS);
    const over = said(ended(10 * MIN));
    assert.ok(over.panel.endsWith(TABLETS), over.panel);
    assert.equal(over.todo, TABLETS);
    // the band says it too in the minutes after the end
    const band = (inc) => said(inc).page.run('mt.overview = { state: "ok", lastRun: null, faults: [] }; mt.failed = false; miAutoShow = miPolicyLoad = () => {}; mtBandExtra({ s: "ok", text: "Visitors can sign off.", sub: "Checked 1 min ago." })');
    assert.equal(band(ended(5 * MIN)).text, 'The sign off checks pass again.');
    assert.ok(words(band(ended(5 * MIN)).sub).endsWith(TABLETS + ' Checked 1 min ago.'), band(ended(5 * MIN)).sub);
    assert.ok(!band(ended(5 * MIN, { subject: 'save' })).sub.includes(TABLETS));
    // a day later the tablets were opened again anyway
    assert.ok(said(ended(DAY - MIN)).panel.includes(TABLETS));
    const old = said(ended(DAY + MIN));
    assert.ok(!old.panel.includes(TABLETS));
    assert.equal(old.todo, 'Nothing now.');
});

test('the line about the tablets stands only with the questions, and not for an alarm that was no fault', () => {
    const MEANT = { save: 'Visitors may not have been able to save their sign off. ', start: 'Visitors may not have been able to start feedback on the tablets. ', db: 'Feedback from visitors may not have been saved. ' };
    for (const more of [{ subject: 'save' }, { subject: 'start' }, { subject: 'db' }, { test: true }]) {
        const gone = said(row({ look: 'gone', ...more }));
        const shown = gone.page.run('mi.faultId = "7"; miFaultView(document.getElementById("mt-fault")); document.getElementById("mt-f-body").innerHTML');
        assert.equal(words(shown), (more.test ? '' : MEANT[more.subject]) + 'Nothing to do for this fault: the newest check did not find it any more. The incident closes by itself when it stays that way.');
        if (!more.test) assert.equal(gone.todo, 'Nothing now.');
    }
    const alarm = said(ended(10 * MIN, { verdict: 'false-alarm', verdict_by: 'Jun Kai', verdict_at: iso(NOW - 5 * MIN) }));
    assert.ok(!alarm.panel.includes(TABLETS));
    assert.equal(alarm.todo, 'Nothing now.');
    // while the questions do not load, the steps say what to do
    assert.ok(!said(row()).panel.includes(TABLETS));
});

test('the steps of an incident without a fix stand alone, and one without steps says that a person has to look', () => {
    const steps = said(row(), { help: { steps: [{ text: 'Open System Health.' }] } });
    assert.equal(steps.panel, 'Open System Health.');
    assert.equal(said(row(), {}).panel, 'A person has to look at this one No fix can run for this one, so a person has to do it.');
    // a fix that is switched off is still named over the steps
    assert.match(said(row(), { fixKind: true, help: { steps: [{ text: 'Open System Health.' }] } }).panel, /^What to try Fixes are switched off, .* Open System Health\.$/);
});

test('an incident of the wall screen is told as the wall, not as a step of the sign off', () => {
    const wall = said(row({ subject: 'wall', severity: 'warning', title: 'Tree wall not loading its leaves', evidence: { state: 'down', summary: 'No wall page loaded its leaves for 12 minutes' } }));
    assert.deepEqual(wall.effect, ['The page on the wall does not load its leaves. Visitors do not need it to sign off.', 'The page on the wall did not load its leaves. Visitors do not need it to sign off.']);
    assert.equal(wall.flag, 'wall screen, no wall page loaded its leaves for 12 minutes');
    assert.equal(wall.part, 'tree');
    const tile = (state) => ({ ...incidentTile(wall.page, state) });
    assert.deepEqual([tile('silent'), tile('down')], [{ label: 'Wall screen', value: 'Leaves not loading' }, { label: 'Wall screen', value: 'Down' }]);
    const logged = (inc) => { const p = said(inc, { incident: inc }).page; p.run('miLoadFile("7"); miPaintFile()'); return words(p.parts['mt-file'].innerHTML); };
    assert.ok(logged(row({ subject: 'wall' })).includes('Logged by the wall screen check'));
    assert.ok(logged(row()).includes('Logged by the path check'));
});

test('one failed check or one quiet tablet does not prove that every visitor was stopped', () => {
    for (const subject of ['start', 'db', 'save', 'mail']) {
        for (const text of said(row({ subject })).effect) assert.match(text, /\bmay not\b/, subject);
    }
    const quiet = said(row({ detector: 'tablets', kind: 'offline', subject: 'x', evidence: { name: 'Entrance' } }));
    assert.deepEqual(quiet.effect, ['Visitors at Entrance may not be able to give feedback.', 'Visitors at Entrance may not have been able to give feedback.']);
    // a disk can be full without growing
    assert.equal(said(row({ detector: 'disk', kind: 'full', subject: 'disk', evidence: {} })).effect[0], 'The server PC disk is full or filling up.');
});

test('a mail fault is flagged in the words of its check, and without them as a mail login that does not answer', () => {
    const mail = (evidence) => said(row({ detector: 'services', kind: 'down', subject: 'email', evidence })).flag;
    assert.equal(mail({ runs: 3, summary: 'Cannot reach the mail server' }), 'mail, cannot reach the mail server, 3 failed checks in a row');
    assert.equal(mail({ runs: 2 }), 'mail login does not answer, 2 failed checks in a row');
});

test('a box of the map that brings its own words shows them in its panel', () => {
    const { page } = said(row({ status: 'resolved', resolved_at: iso(NOW) }));
    page.run('MT_NODES.tree = { name: "Tree wall", about: "" }; mi.part = "tree"; mt.overview = { state: "ok", lastRun: null, faults: [] }; let node; const nodesBefore = maintenanceVerdict.nodes; '
        + 'maintenanceVerdict.nodes = () => ({ tree: node });');
    const show = (node) => { page.set({ given: node }); page.run('node = given; mi.html = new WeakMap(); miPartView(document.getElementById("mt-fault"))'); return [words(page.parts['mt-f-tag'].innerHTML), words(page.parts['mt-f-body'].innerHTML)]; };
    const own = show({ s: 'ok', own: true, line: 'Loads its leaves', title: 'The page loaded its leaves at 9:58 am.' });
    assert.equal(own[0], 'Loads its leaves');
    assert.match(own[1], /Loads its leaves\. The page loaded its leaves at 9:58 am\./);
    const plain = show({ s: 'idle', k: 'unknown', line: 'Not monitored', title: 'No check watches it.' });
    assert.equal(plain[0], 'Not monitored');
    assert.match(plain[1], /Not monitored\. No check watches it\./);
});
// <Jun Kai end>
