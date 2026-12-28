// Owner: Role 3, Jun Kai. <Jun Kai start>
// The top of the Maintenance page: one sentence that also names an open fault the sign off check does not see, a disk that
// may be full soon, and one button that leads to the next step. It runs the page's own scripts with stand-ins for the
// parts of the page they write to.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { touchesSignOff } = require('../../backend/features/aiops/incidents');
const { incidentPage } = require('./helpers/incidentPage');
const { withReadiness } = require('./helpers/readiness');
const diskAnswer = require('./helpers/diskAnswer');

process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC

const NOW = Date.parse('2026-12-22T02:00:00Z'), MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const PAGE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (name) => new RegExp('function ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0];

const STEPS = ['start', 'db', 'questions', 'save', 'mail'];
// a visitor path check that passed two minutes ago; change: { step: { state, ... } }, ages: how many seconds ago the tablets reported
const overview = ({ state = 'ok', ages = [20, 40], ...more } = {}, change = {}) => withReadiness({ state, alarms: 'on', faults: [], week: null, nextAt: iso(NOW + 3 * MIN),
    lastRun: { at: iso(NOW - 2 * MIN), state, steps: STEPS.map((key) => ({ key, state: 'ok', ms: 12, summary: 'works', detail: key === 'questions' ? { count: 3 } : null, ...change[key] })) }, ...more }, { now: NOW, ages });
let nextId = 0;
// an open incident as the list of the server gives it. ago: minutes since it opened
const open = ({ ago = 10, ...more }) => {
    const row = { id: ++nextId, kind: 'down', subject: null, severity: 'warn', status: 'open', occurrences: 2, opened_at: iso(NOW - ago * MIN), last_seen_at: iso(NOW - MIN),
        resolved_at: null, resolved_by: null, verdict: null, evidence: {}, test: false, look: 'found', ...more };
    return { ...row, signOff: touchesSignOff(row) };
};
const slow = (more) => open({ detector: 'services', kind: 'slow', subject: 'database', title: 'Database slow: 760 ms, usually 12 ms', ...more });
const cpu = (more) => open({ detector: 'spike', kind: 'high', subject: 'cpu', title: 'CPU higher than usual: 84%', evidence: { metric: 'cpu', value: 84 }, ...more });
const tablet = (more) => open({ detector: 'tablets', kind: 'offline', subject: 'tab-1', title: 'Tablet 2 offline for 25 minutes', evidence: { name: 'Tablet 2' }, ...more });
const kiosk = (more) => open({ detector: 'services', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down (2 checks in a row)', ...more });
const filling = (more) => diskAnswer({ state: 'filling', days: 9, daysLow: 8, daysHigh: 10, freeGb: 36, gbPerDay: 4, fullAt: iso(NOW + 9 * 86400000), earliestAt: iso(NOW + 8 * 86400000), latestAt: iso(NOW + 10 * 86400000), ...more }, NOW);
const FILLING = filling();

function pageOf({ o = overview(), incidents = [], role = 'system_admin' } = {}) {
    const page = incidentPage(NOW);
    page.run(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceLocal.js'), 'utf8') + '\n' + ['mtVerdict', 'mtPaintBandAct'].map(cut).join('\n'));
    page.set({ o, incidents, sessionStorage: { getItem: () => role } });
    page.run('mt.overview = o; mt.loaded = true; mt.health = []; mt.localMode = null; incidentsList = incidents; incidentsLoadedAt = Date.now(); mi.html = new WeakMap(); mtIncidentsRepaint = () => {}; incidentsDetail.clear(); loadIncidentDetail = () => {}; miAutoShow = miPolicyLoad = () => {};');
    return page;
}
// what the band says: { s, text, sub, pill, tone, act } with the colour the page paints
const bandOf = (page) => page.run('(() => { const v = mtVerdict(), said = mtBandExtra(v); return { s: said.s || v.s, text: said.text, sub: said.sub, pill: said.pill, tone: said.tone || "", act: mtBandAct(v, said), chip: v.dot || v.pill }; })()');
const band = (from) => bandOf(pageOf(from));

test('the sentence names an open fault that the sign off check does not see', () => {
    const said = band({ incidents: [slow()] });
    assert.deepEqual([said.s, said.text, said.pill, said.chip], ['warn', 'Visitors can sign off, but the database is slow.', '', 'Fault open']);
    assert.match(said.sub, /^Database slow: 760 ms, usually 12 ms\. 2 tablets are online\. Checked 2 min ago/);
    const text = (incident) => band({ incidents: [incident] }).text.replace('Visitors can sign off, but ', '');
    assert.equal(text(tablet()), 'Tablet 2 is offline.');
    assert.equal(text(tablet({ evidence: { name: 'Entrance' } })), 'the tablet Entrance is offline.');
    assert.equal(text(tablet({ evidence: {} })), 'a fault is open.', 'no name, so none is made up');
    assert.equal(text(open({ detector: 'disk', kind: 'full', title: 'Disk 91% full', evidence: { percent: 91 } })), 'the disk is almost full.');
    assert.equal(text(open({ detector: 'disk', kind: 'filling', title: 'Disk filling up' })), 'the disk is filling up.');
    assert.equal(text(open({ detector: 'services', subject: 'email', title: 'Mail login failing (2 checks in a row)' })), 'emails may not be sent.');
    assert.equal(text(open({ detector: 'services', subject: 'database', title: 'Database down' })), 'a fault is open.', 'the sign off check just saved to it');
});

test('a busy server PC or a test incident does not change the sentence', () => {
    for (const [incident, pill] of [[cpu(), 'Fault open'], [open({ detector: 'logs', kind: 'unusual', title: 'More errors than usual' }), 'Fault open'], [slow({ test: true }), 'Test incident']]) {
        const said = band({ incidents: [incident] });
        assert.deepEqual([said.s, said.text, said.pill, said.chip], ['ok', 'Visitors can sign off.', pill, 'Visitors can sign off'], incident.title);
    }
});

test('a fault that the newest check no longer found is not told as there now', () => {
    const page = pageOf({ incidents: [slow({ look: 'gone' })] }), said = bandOf(page);
    assert.deepEqual([said.s, said.text, said.pill, said.tone], ['ok', 'Visitors can sign off.', 'Fault is over', 'meant']);
    assert.match(said.sub, /^The newest check did not find the last fault any more\. 2 tablets are online\./);
    assert.equal(said.act.label, 'See what happened');
    // the step, the box on the map and the panel say the same
    assert.equal(page.run('Object.keys(miStepFaults([])).length'), 0);
    assert.equal(page.run('(() => { const nodes = { database: { s: "ok", line: "Answers", title: "" } }; mtIncidentTones(nodes); return nodes.database.s; })()'), 'ok');
    assert.equal(page.run('miOverSays(incidents[0])'), 'Nothing to do for this fault: the newest check did not find it any more. The incident closes by itself when it stays that way.');
    // one of two is still there
    const two = band({ incidents: [slow({ look: 'gone' }), tablet()] });
    assert.equal(two.text, 'Visitors can sign off, but Tablet 2 is offline.');
    assert.doesNotMatch(two.sub, /more incident/, 'the one that is over needs nobody');
    assert.match(band({ incidents: [cpu(), tablet()] }).sub, /1 more incident needs a look\./);
    assert.equal(band({ incidents: [slow({ look: 'gone' }), cpu()] }).pill, 'Fault open');
    // an answer this page does not know is no reason to say that the fault is over
    assert.equal(band({ incidents: [slow({ look: 'something new' })] }).text, 'Visitors can sign off, but the database is slow.');
});

test('a fault that nobody has looked for lately is not told as there now, and not as over either', () => {
    // for example after the detection was switched off, or while its check has no reading
    const page = pageOf({ incidents: [slow({ look: 'old', last_seen_at: iso(NOW - 90 * MIN) })] }), said = bandOf(page);
    assert.deepEqual([said.s, said.text, said.pill, said.tone, said.act.label], ['ok', 'Visitors can sign off.', 'Incident open', 'meant', 'Show the next step']);
    assert.match(said.sub, /^The last fault was found at 8:30 am and has not been checked lately\. 2 tablets are online\./);
    assert.equal(page.run('Object.keys(miStepFaults([])).length'), 0);
    assert.equal(page.run('(() => { const nodes = { database: { s: "ok", line: "Answers", title: "" } }; mtIncidentTones(nodes); return nodes.database.s; })()'), 'ok');
    assert.deepEqual([...page.run('miEffectRows(incidents[0])')].map((row) => row.join(': ')), ['bad: Saving feedback was slower than usual.', 'off: It was last found at 8:30 am and has not been checked lately, so whether it is still there is not known.']);
    // only the kiosk server is looked at by System Health as well
    const other = band({ o: overview({ kioskServer: { answers: true, stale: false } }), incidents: [slow({ look: 'old' })] });
    assert.match(other.sub, /^The last fault was found at .* and has not been checked lately\./);
    // the playback of the live twin hands over the incidents of its own moment: what the newest check says now does not count then
    page.set({ then: [{ ...slow({ look: 'gone' }) }] });
    assert.equal(page.run('(() => { const nodes = { database: { s: "ok", line: "Answers", title: "" } }; mtIncidentTones(nodes, then); return nodes.database.s; })()'), 'warn');
    // a check of that moment that had found it working does
    page.set({ then: [{ ...slow(), over: true }] });
    assert.equal(page.run('(() => { const nodes = { database: { s: "ok", line: "Answers", title: "" } }; mtIncidentTones(nodes, then); return nodes.database.s; })()'), 'ok');
});

test('a false alarm is told as what the alarm said, and the line at the top keeps the rest of what it knows', () => {
    const page = pageOf({ incidents: [cpu({ status: 'resolved', resolved_by: 'jane', resolved_at: iso(NOW - 3 * MIN), verdict: 'false-alarm', verdict_by: 'jane', verdict_at: iso(NOW - 3 * MIN) })] });
    assert.deepEqual([...page.run('miEffectRows(incidents[0])')].map((row) => row.join(': ')), ['off: It was marked as a false alarm. The alarm said: "CPU use on the server PC was higher than usual."']);
    assert.match(bandOf(page).sub, /^Marked as a false alarm by jane\. 2 tablets are online\. Checked 2 min ago/);
});

test('why nobody looked is said only when the server names it, with what helps', () => {
    const page = pageOf({});
    const why = (status, incident = kiosk({ look: 'old' })) => {
        page.set({ told: status, one: incident });
        return [...(page.run('incidentsStatus = told; miWhyOld(one)') || [])];
    };
    const all = (states = {}) => ['spike', 'services', 'tablets', 'path', 'disk', 'logs'].map((key) => ({ key, label: key, enabled: true, state: 'ok', note: null, ...states[key] }));
    const status = (more = {}, states) => ({ enabled: true, intervalSeconds: 60, lastTickAt: iso(NOW - 30000), nextTickAt: iso(NOW + 30000), lastError: null, quietNow: false, detectors: all(states), ...more });
    // no reason known, or no answer of the server: no guess
    for (const none of [null, {}, status()]) assert.deepEqual(why(none), []);
    page.run("incidentsError = 'no answer'");
    assert.deepEqual(why(status({ enabled: false })), [], 'an older answer says nothing about now');
    page.run('incidentsError = null');
    assert.match(why(status({ enabled: false }))[0], /^Anomaly detection is switched off/);
    assert.match(why(status({}, { services: { enabled: false, label: 'Services' } }))[0], /^The detector "Services" is switched off/);
    // the server started a moment ago, and the first check is due or long overdue
    assert.deepEqual(why(status({ lastTickAt: null })), ['The admin server has just started and has not looked for faults yet.', 'The next check is at 10:01 am.'].map((x) => x.replace('10:01 am', page.run('miClock(told.nextTickAt)'))));
    assert.match(why(status({ lastTickAt: null, nextTickAt: iso(NOW - 10 * MIN) }))[0], /^No check for faults has run since the admin server started\. One was due at /);
    assert.deepEqual(why(status({ lastTickAt: null, nextTickAt: null })), []);
    // the checks stopped: not while one may only take a while
    assert.match(why(status({ lastTickAt: iso(NOW - 11 * MIN), nextTickAt: iso(NOW - 10 * MIN) }))[0], /^No check for faults has started since /);
    assert.deepEqual(why(status({ nextTickAt: iso(NOW - 170000) })), []);
    assert.deepEqual(why(status({ intervalSeconds: 600, nextTickAt: iso(NOW - 10 * MIN) })), []);
    // the check ran and failed
    assert.match(why(status({ lastError: 'connect ECONNREFUSED' })).join(' '), /^The last check for faults, at .*, failed\. Look at Database on System Health\. The next check is at /);
    assert.match(why(status({ lastError: 'Tables missing: run npm run db:migrate' })).join(' '), /misses tables of this version\. A System Admin runs npm run db:migrate/);
    // closed by Operating Hours: only for what is not watched then
    const closed = status({ quietNow: true });
    assert.match(why(closed)[0], /^The kiosk is closed by Operating Hours, and the kiosk server is not watched/);
    assert.match(why(closed, tablet({ look: 'old' }))[0], /and tablets are not watched/);
    assert.deepEqual(why(closed, slow({ look: 'old' })), [], 'the database is watched while the kiosk is closed');
    assert.deepEqual(why(closed, cpu({ look: 'old' })), []);
    // the detector had nothing to compare
    assert.match(why(status({}, { services: { state: 'no-data' } }))[0], /no new System Health check/);
    assert.match(why(status({}, { services: { state: 'learning' } }))[0], /two are needed/);
    assert.match(why(status({}, { spike: { state: 'no-data' } }), cpu())[0], /no new reading of the server PC/);
    assert.match(why(status({}, { spike: { state: 'muted' } }), cpu())[0], /started or woke up a short while ago/);
    assert.match(why(status({}, { tablets: { note: 'Watching again for 3 min: a tablet counts as offline after 10 quiet minutes' } }), tablet())[0], /went on a short while ago/);
    assert.match(why(status({}, { tablets: { state: 'no-data' } }), tablet())[0], /No tablet has a name now/);
    assert.deepEqual(why(status(), open({ detector: 'something new' })), []);
    // the band and the panel both say it
    const said = pageOf({ incidents: [slow({ look: 'old', last_seen_at: iso(NOW - 90 * MIN) })] });
    said.set({ told: status({ enabled: false }) });
    said.run('incidentsStatus = told');
    assert.match(bandOf(said).sub, /^The last fault was found at 8:30 am\. Anomaly detection is switched off, so nothing looks for faults\. 2 tablets/);
    const rows = [...said.run('miEffectRows(incidents[0])')].map((row) => row.join(': '));
    assert.match(rows[1], /is not known\. Anomaly detection is switched off/);
    assert.match(rows[2], /^info: A System Admin can switch it on with the gear/);
});

test('the panel and the list say it too, and nothing is offered to start for a fault that is not there any more', () => {
    const offer = { key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', state: 'offer' };
    const said = (more, health) => {
        const row = kiosk({ fix: offer, last_seen_at: iso(NOW - 90 * MIN), ...more }), page = pageOf({ incidents: [row], o: overview(health ? { kioskServer: health } : {}) });
        page.run("mi.faultId = String(incidents[0].id); incidentsDetail.set(mi.faultId, { data: { incident: incidents[0], fix: { label: 'Start the kiosk server', status: incidents[0].fix } } }); miFaultView(document.getElementById('mt-fault'));");
        const feed = page.run('miFeedRows()[0]'), body = page.parts['mt-f-body'].innerHTML;
        return { tag: page.parts['mt-f-tag'].innerHTML.replace('<i></i>', ''), tone: page.parts['mt-fault'].dataset.tone, start: body.includes('data-act="approve"'), body, feed: feed.kind + ': ' + feed.how };
    };
    const now = said({});
    assert.deepEqual([now.tag, now.tone, now.start, now.feed], ['Fault found', 'red', true, 'bad: The fix "Start the kiosk server" waits for approval.']);
    const gone = said({ look: 'gone' });
    assert.deepEqual([gone.tag, gone.tone, gone.start, gone.feed], ['Fault is over', 'grey', false, 'over: The newest check did not find it any more.']);
    assert.match(gone.body, /Nothing to do for this fault: the newest check did not find it any more\. The incident closes by itself when it stays that way\.<\/span>/);
    // System Health sees the server answer while the detection does not look: nothing says when the incident closes
    const back = said({ look: 'old' }, { answers: true, stale: false });
    assert.equal(back.start, false);
    assert.ok(back.body.includes('did not find it any more.</span>') && !back.body.includes('closes'));
    // a fix that runs keeps its own words
    const runs = said({ look: 'gone', fix: { ...offer, state: 'running' } });
    assert.match(runs.body.replace(/<[^>]*>/g, ''), /The fix &quot;Start the kiosk server&quot; is running\./);
    assert.ok(!runs.body.includes('Nothing to do'));
    // nobody looked: the fix stays on offer
    const old = said({ look: 'old' });
    assert.deepEqual([old.tag, old.tone, old.start, old.feed], ['Not checked lately', 'grey', true, 'look: Last found at 8:30 am, not checked lately.']);
    // open incidents stay above the closed ones and the newest check
    const page = pageOf({ incidents: [kiosk({ look: 'gone', ago: 60 }), slow({ status: 'resolved', resolved_by: 'auto', resolved_at: iso(NOW - 5 * MIN) })] });
    assert.deepEqual([...page.run('miFeedRows().map((r) => r.title)')], ['Kiosk server down (2 checks in a row)', 'All 5 checks passed', 'Database slow: 760 ms, usually 12 ms']);
});

test('until the list of incidents is read, the count in the status speaks for it', () => {
    const page = pageOf({ o: overview({ openFaults: 1 }) }), text = () => bandOf(page).text;
    assert.equal(text(), 'Visitors can sign off.', 'the list is read, and nothing is open in it');
    page.run('incidentsLoadedAt = 0;');
    assert.equal(text(), 'Visitors can sign off, but a fault is open.', 'not read yet');
    page.run("incidentsLoadedAt = Date.now(); incidentsError = 'no answer';");
    assert.equal(text(), 'Visitors can sign off, but a fault is open.', 'could not be read again');
    // the header button on the other pages only has the status
    const chip = (status, more = {}) => { page.set({ status, more }); const v = page.run('maintenanceVerdict.verdict(status, more)'); return [v.s, v.dot]; };
    assert.deepEqual(chip(overview({ openFaults: 2 })), ['warn', 'Fault open']);
    for (const count of [0, null, undefined]) assert.deepEqual(chip(overview({ openFaults: count })), ['ok', 'Visitors can sign off'], String(count));
    // something that says more keeps its own words
    assert.deepEqual(chip(overview({ openFaults: 2, ages: [4560, 4580] })), ['off', 'No tablet is reporting']);
    page.set({ status: overview({ openFaults: 2, state: 'warn' }, { mail: { state: 'warn', summary: 'Not ready: Cannot log in to the mail server' } }) });
    assert.equal(page.run('maintenanceVerdict.verdict(status, {}).text'), 'Visitors can sign off, but emails may not be sent: the mail login fails.');
    assert.deepEqual(chip(overview({ openFaults: 2 }), { failed: true }), ['off', 'Cannot reach the server']);
});

test('of several things that need somebody, the button leads to the first one', () => {
    const page = pageOf(), all = { fault: { id: 3, fix: null }, step: { step: 'db' }, change: {}, ended: { id: 4 }, byAdmin: true, tablets: true, disk: true };
    const act = (f) => { page.set({ f }); const a = page.run('maintenanceVerdict.bandAct(f)'); return a && [a.act, a.label, a.inc, a.step].join('|'); };
    const order = [['fault', 'show-fault|Show the next step|3|'], ['step', 'show-step|Show the next step||db'], ['change', 'show-policy|Look at the change||'], ['ended', 'show-fault|See how it ended|4|'],
        ['byAdmin', 'hours|Open Operating Hours||'], ['tablets', 'tablets|View tablets||'], ['disk', 'show-disk|See the forecast||']];
    for (const [key, expected] of order) {
        assert.equal(act(all), expected);
        // its panel is on the screen: the button does not lead past it to the next thing
        if (typeof all[key] === 'object') assert.equal(act({ ...all, [key]: { ...all[key], away: false } }), null, key);
        delete all[key];
    }
    assert.equal(act(all), null);
});

test('the button in the header follows a kiosk server that answers again', () => {
    const chip = (kioskDown) => { const page = pageOf(); page.set({ status: { ...overview(), kioskDown } }); const v = page.run('maintenanceVerdict.verdict(status, {})'); return [v.base, !!v.back, v.dot]; };
    assert.deepEqual(chip({ id: 1, since: iso(NOW), gone: false }), ['fault', false, 'Fault: kiosk server']);
    assert.deepEqual(chip({ id: 1, since: iso(NOW), gone: true }), ['fixing', true, 'Kiosk server is back up']);
    const el = { dataset: {}, classList: { add() {}, remove() {} }, setAttribute() {} }, page = pageOf();
    Object.assign(page.parts, { 'mt-status': el, 'mt-status-word': {}, 'mt-status-tip': {} });
    page.run(new RegExp('function mtPaintDot\\(v\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0]);
    page.run("mtPaintDot({ base: 'fixing', back: true, text: 'x', dot: 'y' })");
    assert.equal(el.dataset.s, 'warn');
    page.run("mtPaintDot({ base: 'fixing', text: 'x', dot: 'y' })");
    assert.equal(el.dataset.s, 'fault', 'red while a fix runs');
    // the Dashboard hears whether it is about real sign offs that are not saved, not a note about them
    const heard = []; page.set({ dashboardWidgets: { signOff: (said) => heard.push(said.unsaved) } });
    for (const more of ["warns: true", "link: 'signoffs', mayNot: true"]) page.run('mtPaintDot({ s: "warn", text: "x", ' + more + ' })');
    assert.deepEqual(heard, [true, false]);
});

test('while the detection does not look for the kiosk server, the newest System Health check decides', () => {
    const said = (answers, look = 'old') => band({ o: overview({ kioskServer: { answers, open: true, checkedAt: iso(NOW - 2 * MIN), stale: answers === null } }), incidents: [kiosk({ look })] });
    assert.deepEqual([said(false).s, said(false).text], ['fault', 'Visitors can sign off, but the kiosk server does not answer.']);
    assert.deepEqual([said(true).s, said(true).text, said(true).pill], ['ok', 'Visitors can sign off.', 'Fault is over']);
    assert.match(said(true).sub, /^The newest check did not find the last fault any more./);
    assert.deepEqual([said(null).s, said(null).text], ['ok', 'Visitors can sign off.']);
    assert.match(said(null).sub, /has not been checked lately\. .* The kiosk server was last checked 2 min ago, so its state now is not known\./);
    // the detection found it: a pass of System Health a moment later waits for the next look
    assert.equal(said(true, 'found').text, 'Visitors can sign off, but the kiosk server does not answer.');
});

test('the band, the panel that opens and the list start with the same incident', () => {
    // the CPU is the newer one, and a critical one too
    const db = slow({ ago: 20 }), page = pageOf({ incidents: [cpu({ ago: 1, severity: 'critical' }), db] });
    assert.equal(page.run('miOpen()[0].id'), db.id);
    const said = bandOf(page);
    assert.equal(said.text, 'Visitors can sign off, but the database is slow.');
    assert.equal(said.act.inc, String(db.id));
    // what the newest check did not find any more comes last
    assert.equal(pageOf({ incidents: [slow({ look: 'gone', severity: 'critical' }), cpu()] }).run('miOpen()[0].detector'), 'spike');
    assert.equal(pageOf({ incidents: [slow({ look: 'old', severity: 'critical' }), cpu()] }).run('miOpen()[0].detector'), 'spike');
    // and a real incident comes before a test
    assert.equal(pageOf({ incidents: [slow({ test: true, look: null, severity: 'critical' }), slow({ look: 'old' })] }).run('miOpen()[0].test'), false);
    // of two that concern the sign off the worst comes first
    assert.equal(pageOf({ incidents: [slow({ ago: 1 }), tablet({ severity: 'critical', ago: 30 })] }).run('miOpen()[0].detector'), 'tablets');
});

test('the kiosk server that works again without a fix is told as back up', () => {
    const down = band({ incidents: [kiosk()] });
    assert.deepEqual([down.s, down.text], ['fault', 'Visitors can sign off, but the kiosk server does not answer.']);
    const back = band({ incidents: [kiosk({ look: 'gone' })] });
    assert.deepEqual([back.s, back.text, back.sub], ['fixing', 'Visitors can sign off, and the kiosk server is back up.', 'The newest check found it working. Its incident closes when it stays that way.']);
    // a fix that is running or being checked keeps its own words
    const fixing = band({ incidents: [kiosk({ look: 'gone', fix: { key: 'start-kiosk', label: 'Start the kiosk server', state: 'running', mode: 'approve' } })] });
    assert.match(fixing.sub, /is running/);
});

// what the band says while the kiosk server works again and its incident is still open, with something else besides
const backWith = ({ o = {}, change = {}, incidents = [], ks = {}, look = 'gone', ...more } = {}) => {
    const first = kiosk({ look, ...more }), gone = look === 'gone' && ks.answers !== false;
    const o1 = overview({ kioskDown: { id: first.id, since: first.opened_at, gone }, kioskServer: { answers: true, open: true, checkedAt: iso(NOW - MIN), stale: false, ...ks }, openFaults: incidents.filter((i) => i.signOff).length, ...o }, change);
    return { first, o: o1, ...band({ o: o1, incidents: [first, ...incidents] }), other: pageOf().run('maintenanceVerdict').verdict(o1, { now: NOW }) };
};
const BACK = 'Visitors can sign off, and the kiosk server is back up.';

test('a kiosk server that is back up never stands in front of something that needs a look', () => {
    const alone = backWith();
    assert.deepEqual([alone.text, alone.pill, alone.act.label, alone.act.inc], [BACK, '', 'See what happened', String(alone.first.id)]);
    assert.deepEqual([alone.other.text, alone.other.dot], [BACK, 'Kiosk server is back up']);
    const db = slow(), slowToo = backWith({ incidents: [db] });
    assert.deepEqual([slowToo.s, slowToo.text, slowToo.act.inc], ['warn', 'Visitors can sign off, but the database is slow.', String(db.id)]);
    assert.match(slowToo.sub, / The kiosk server is back up\.$/);
    assert.deepEqual([slowToo.other.text, slowToo.other.dot], ['Visitors can sign off, but a fault is open.', 'Fault open']);
    // a busy server PC does not stop a sign off: the pill tells of it, and the button belongs to the sentence
    const busy = backWith({ incidents: [cpu()] });
    assert.deepEqual([busy.text, busy.pill, busy.tone, busy.act.inc], [BACK, 'Another fault open', '', String(busy.first.id)]);
    const quiet = backWith({ o: { ages: [4560, 4580] } });
    assert.deepEqual([quiet.text, quiet.act.act, quiet.pill, quiet.tone], ['The sign off checks passed, but no tablet is reporting.', 'tablets', 'Fault is over', 'meant']);
    assert.match(quiet.sub, / The kiosk server is back up\.$/);
    const missing = backWith({ o: { state: 'warn' }, change: { save: { state: 'warn', summary: 'A table is missing' } } });
    assert.equal(missing.text, 'It is not known if visitors can sign off: the save check needs a look.');
    const failed = backWith({ o: { state: 'down' }, change: { questions: { state: 'down', summary: 'No answer' } } });
    assert.deepEqual([failed.s, failed.text, failed.act.act], ['fault', 'Visitors may not be able to sign off: the feedback questions do not load.', 'show-step']);
    assert.doesNotMatch(failed.sub, /back up/, 'visitors cannot sign off, so nothing else is told');
});

test('"Recent activity" starts with the incident the sentence is about, not with the one that opened last', () => {
    const titles = (incidents, o) => [...pageOf({ incidents, o }).run('miFeedRows().map((r) => r.title)')].slice(0, incidents.length + (o ? 1 : 0));
    const db = slow({ ago: 30 }), busy = cpu({ ago: 5 }), back = kiosk({ ago: 2, look: 'gone' }), ended = tablet({ ago: 60, status: 'resolved', resolved_at: iso(NOW - MIN), resolved_by: 'auto' });
    assert.deepEqual(titles([ended, back, busy, db]), [db.title, busy.title, back.title, ended.title]);
    // a check that failed just now and has no incident yet stands above them
    const failed = overview({ state: 'down' }, { questions: { state: 'down', summary: 'No answer' } });
    assert.deepEqual(titles([busy], failed), ['Check failed: Questions', busy.title]);
});

test('the kiosk server is only back up while no newer check found it down, and while a check is not too old', () => {
    for (const look of ['gone', 'found']) {
        const down = backWith({ look, ks: { answers: false } });
        assert.deepEqual([down.s, down.text, down.other.text], ['fault', 'Visitors can sign off, but the kiosk server does not answer.', 'Visitors can sign off, but the kiosk server does not answer.'], look);
    }
    const old = backWith({ ks: { answers: null, stale: true, checkedAt: iso(NOW - 20 * MIN) } });
    assert.deepEqual([old.s, old.text, old.pill], ['ok', 'Visitors can sign off.', 'Incident open']);
    assert.match(old.sub, /The kiosk server was last checked 20 min ago, so its state now is not known\./);
});

// a fix that ran six minutes ago and whose checks passed a minute later
const FIXED = { key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', state: 'started', at: iso(NOW - 6 * MIN), check: { state: 'verified', action: true, service: true, wall: true, rounds: 3, wanted: 3, path: null, at: iso(NOW - 5 * MIN) } };

test('after a fix whose checks passed the whole page says that the kiosk server is back up, until a newer check finds it down', () => {
    const from = (ks, more = {}) => { const row = kiosk({ look: 'found', fix: FIXED, ...more }), page = pageOf({ incidents: [row], o: overview({ kioskDown: { id: row.id, since: row.opened_at, gone: false }, kioskServer: { open: true, stale: false, ...ks } }) }); return { page, row, ...bandOf(page) }; };
    const panel = ({ page, row }) => { page.set({ row }); return page.run('miEffectHtml(miEffectRows(row)) + miFixHtml(row, null) + miFeedRows().map((r) => r.kind + ": " + r.how).join(" ") + miOver(row)').replace(/<[^>]*>/g, ' ').replace(/ +/g, ' '); };
    // a check from before the fix, and a "last seen" that is newer than the fix, do not show that it is down again
    for (const ks of [{ answers: true, checkedAt: iso(NOW - MIN) }, { answers: false, checkedAt: iso(NOW - 7 * MIN) }]) {
        const good = from(ks, { last_seen_at: iso(NOW) });
        assert.deepEqual([good.text, good.act.label, good.page.run('mtVerdict().kiosk')], [BACK, 'See what happened', 'back']);
        assert.match(panel(good), /could not load its pages\..*Fix worked\..*over: The checks after the fix passed\..*fixed$/);
    }
    const again = from({ answers: false, checkedAt: iso(NOW - MIN) });
    assert.deepEqual([again.s, again.text, again.act.label, again.page.run('mtVerdict().kiosk')], ['fault', 'Visitors can sign off, but the kiosk server does not answer.', 'Show the next step', 'down']);
    assert.match(again.sub, /The checks after the fix &quot;Start the kiosk server&quot; passed, but the check at 9:59 am got no answer again\./);
    assert.match(panel(again), /cannot load its pages\..*The kiosk server stopped answering again\. The checks after the fix &quot;Start the kiosk server&quot; had passed at 9:55 am\. The check at 9:59 am got no answer from it\..*Try again/);
    // a busy server PC beside it still counts as open, and the fixed one does not
    const row = kiosk({ look: 'found', fix: FIXED }), o = overview({ ages: [4560, 4580], kioskServer: { answers: true, open: true, checkedAt: iso(NOW - MIN), stale: false } });
    assert.equal(band({ o, incidents: [row] }).pill, 'Fault is over');
    assert.equal(band({ o, incidents: [row, cpu()] }).pill, 'Fault open');
    assert.equal(pageOf({ incidents: [row, cpu()] }).run('miOpen()[0].detector'), 'spike', 'what needs somebody stands first');
});

test('the box on the map, the live twin and the page after the sign in go by the same answer as the sentence', () => {
    const page = pageOf(), health = [{ key: 'kiosk', status: 'ok', summary: 'Reachable' }];
    const box = (mark, kiosk) => { page.set({ o: overview({ kioskDown: mark }), health, kiosk }); return page.run('maintenanceVerdict.nodes(o, health, ' + NOW + ', kiosk).kiosk.s'); };
    const MARK = { id: 1, since: iso(NOW - 9 * MIN) };
    assert.deepEqual([box({ ...MARK, gone: false }), box({ ...MARK, gone: true }), box(null)], ['fail', 'ok', 'ok'], 'only the mark of the status');
    assert.deepEqual([box({ ...MARK, gone: false }, 'back'), box({ ...MARK, gone: true }, 'down'), box({ ...MARK, gone: false }, '')], ['ok', 'fail', 'ok'], 'what the sentence says wins');
    assert.match(PAGE, /maintenanceVerdict\.nodes\(o, mt\.health, undefined, v\.kiosk\)/);
    assert.match(PAGE, /chips: maintenanceVerdict\.chips\(o\), kiosk: v\.kiosk \}/);
    const plan = new Function('maintenanceVerdict', 'maintenanceDependencies', fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceTwinPlan.js'), 'utf8') + '; return maintenanceTwinPlan;')(page.run('maintenanceVerdict'), page.run('maintenanceDependencies'));
    const twin = (mark, kiosk) => JSON.stringify(plan.model({ o: overview({ kioskDown: mark }), health: [], now: NOW, kiosk }));
    const down = twin({ ...MARK, gone: false }), fine = twin(null);
    assert.notEqual(down, fine);
    for (const [mark, known, expected] of [[{ ...MARK, gone: true }, undefined, 'fine'], [{ ...MARK, gone: false }, 'back', 'fine'], [{ ...MARK, gone: true }, 'down', 'down']]) {
        const said = plan.model({ o: overview({ kioskDown: mark }), health: [], now: NOW, kiosk: known }), like = plan.model({ o: overview({ kioskDown: expected === 'down' ? { ...MARK, gone: false } : null }), health: [], now: NOW });
        assert.deepEqual(said, like, JSON.stringify([mark, known]));
    }
    // after the sign in: only a fault that is there takes somebody to the page
    const land = new Function('window', 'performance', 'location', 'document', new RegExp('function mtShouldLand\\([\\s\\S]*?\\n\\}').exec(PAGE)[0] + '; return mtShouldLand;')({}, {}, { hash: '' }, { getElementById: () => ({ classList: { contains: () => true } }) });
    assert.deepEqual([land({ kioskDown: { ...MARK, gone: false } }), land({ kioskDown: { ...MARK, gone: true } }), land({ kioskDown: null }), land({ faults: [{ step: 'db' }] })], [true, false, false, true]);
});

test('the button never serves another problem than the one in the sentence', () => {
    const act = (from) => { const said = band(from); return [said.act && said.act.act, said.act ? said.act.inc : '', said.pill]; };
    const busy = cpu(), byAdmin = overview({}, { start: { detail: { open: false, byAdmin: true } } }), hours = overview({}, { start: { detail: { open: false } } });
    assert.deepEqual(act({ incidents: [busy] }), ['show-fault', String(busy.id), 'Fault open'], 'all is well: the button is for what the pill tells of');
    assert.deepEqual(act({ o: overview({ ages: [4560, 4580] }), incidents: [busy] }), ['tablets', '', 'Fault open']);
    assert.deepEqual(act({ o: byAdmin, incidents: [busy] }), ['hours', '', 'Fault open']);
    assert.deepEqual(act({ o: hours, incidents: [busy] }), ['show-fault', String(busy.id), 'Fault open'], 'closed by the hours needs nobody');
    const silent = overview({ kioskServer: { answers: false, open: true, checkedAt: iso(NOW - MIN), stale: false } });
    assert.deepEqual(act({ o: silent, incidents: [busy] }), [null, '', 'Another fault open'], '"No incident is open for it." has no button of another one, and the pill says so');
    assert.equal(act({ o: silent, incidents: [cpu({ look: 'gone' })] })[2], 'Another fault is over');
    assert.deepEqual(act({ o: overview({ disk: FILLING }), incidents: [busy] }), ['show-disk', '', 'Another fault open'], 'the sentence is about the disk, and the pill is not');
    assert.equal(act({ o: overview({ disk: FILLING }), incidents: [cpu({ look: 'gone' })] })[2], 'Another fault is over');
    assert.equal(act({ o: overview({ disk: FILLING }), incidents: [cpu({ detector: 'disk', kind: 'filling', subject: 'disk', title: 'Disk filling up', look: 'gone' })] })[2], 'Fault is over', 'the incident of the disk itself');
    // an answer that is missing or too old
    for (const code of ['mt.failed = true;', 'mt.stateReadAt = Date.now() - 4 * 60000;', 'mt.loaded = false;']) { const page = pageOf({ incidents: [busy] }); page.run(code); assert.equal(bandOf(page).act, null, code); }
    // Operating Hours is a page of the System Admin, and the words do not send anybody else there
    assert.match(band({ o: byAdmin }).sub, /Start kiosk on Operating Hours opens it\./);
    const other = band({ o: byAdmin, role: 'admin' });
    assert.equal(other.act, null);
    assert.match(other.sub, /A System Admin can open it on Operating Hours\./);
});

test('a list of incidents that could not be read again is not told as the state now, and unread is not nothing', () => {
    const said = (openFaults) => { const page = pageOf({ incidents: [slow()], o: overview({ openFaults }) }); page.run("incidentsError = 'no answer';"); return bandOf(page); };
    assert.equal(said(1).text, 'Visitors can sign off, but a fault is open.', 'the status knows that one is there, not which');
    assert.equal(said(0).text, 'Visitors can sign off.');
    assert.doesNotMatch(said(0).sub, /could not be read/);
    assert.match(said(null).sub, / Whether a fault is open could not be read just now\.$/);
    assert.doesNotMatch(band({ o: overview({ openFaults: null }) }).sub, /could not be read/, 'the list of the page was read');
    // what the older list says of its incidents is not repeated as the newest check, not on the pill and not on the button
    const kept = (incidents, o = {}) => { const page = pageOf({ incidents, o: overview({ openFaults: null, ...o }) }), read = bandOf(page); page.run("incidentsError = 'no answer';"); return [read, bandOf(page)]; };
    const [read, unread] = kept([slow({ look: 'gone' })]);
    assert.deepEqual([read.pill, read.act.label, /^The newest check did not find the last fault any more\./.test(read.sub)], ['Fault is over', 'See what happened', true]);
    assert.deepEqual([unread.pill, unread.act, /newest check/.test(unread.sub)], ['', null, false]);
    const [, quiet] = kept([tablet()], { ages: [4560, 4580] });
    assert.deepEqual([quiet.text, quiet.pill, quiet.act.act], ['The sign off checks passed, but no tablet is reporting.', '', 'tablets']);
    // the status says that a fault is open: the button still leads to the one the page knows
    const db = slow(), [, counted] = kept([db], { openFaults: 1 });
    assert.deepEqual([counted.act.label, counted.act.inc], ['Show the next step', String(db.id)]);
});

test('a step that failed in the newest check is not told as over because an older look did not find its fault', () => {
    const failed = (state) => overview({ state }, { questions: { state, summary: 'No answer' } });
    for (const look of ['gone', 'old']) {
        const row = open({ detector: 'path', subject: 'questions', severity: 'critical', title: 'Feedback questions not loading', look });
        const now = pageOf({ o: failed('down'), incidents: [row] }), said = bandOf(now);
        assert.deepEqual([said.s, said.text, said.act.label, said.act.inc], ['fault', 'Visitors may not be able to sign off: the feedback questions do not load.', 'Show the next step', String(row.id)], look);
        now.set({ row });
        assert.equal(now.run('miOver(row)'), '');
        for (const [o, expected] of [[failed('warn'), ''], [overview(), look], [overview({ state: 'down' }, { save: { state: 'down', summary: 'x' } }), look], [overview({ lastRun: null }), look]]) {
            const page = pageOf({ o, incidents: [row] });
            page.set({ row });
            assert.equal(page.run('miOver(row)'), expected);
        }
    }
});

test('a press on the button of the band moves the keyboard to the panel it opened', () => {
    const page = pageOf(), fault = page.parts['mt-fault'], got = [];
    fault.focus = (options) => got.push(options);
    fault.hidden = true;
    page.run('miGoToPanel()');
    assert.deepEqual(got, [], 'nothing is open');
    fault.hidden = false;
    page.run('miGoToPanel()');
    assert.equal(JSON.stringify(got), '[{"preventScroll":true}]');
    assert.equal(fault.tabIndex, -1);
});

test('a disk that may be full soon is told with its range, unless something is wrong now', () => {
    const with_ = (disk, more = {}) => band({ o: overview({ disk }), ...more });
    const said = with_(FILLING);
    assert.deepEqual([said.s, said.text, said.act.act], ['warn', 'Visitors can sign off, but the disk may be full in about 9 days.', 'show-disk']);
    assert.match(said.sub, /^Rough range 8 to 10 days\. 2 tablets are online\./);
    assert.match(with_(filling({ days: 0, daysLow: 0, daysHigh: 1 })).text, /the disk may be full in less than a day\.$/);
    // beside a sign off that was not saved the headline names both, and the button leads to the sign offs
    const o = overview({ disk: FILLING });
    Object.assign(o.readiness, { level: 'passed', saves: { state: 'unsaved', n: 1, unknown: 0, warns: false, first: iso(NOW - 5 * MIN), last: iso(NOW - 5 * MIN), readAt: null } });
    const both = band({ o });
    assert.deepEqual([both.s, both.text, both.chip, both.act.act], ['warn', 'The newest sign off was not saved, and the disk may be full in about 9 days.', 'Newest sign off not saved', 'signoffs']);
    assert.match(both.sub, /^It was at \d+:\d+ [ap]m\. The sign off checks passed\. The disk: rough range 8 to 10 days\. 2 tablets are online\./);
    assert.match(with_(filling({ daysHigh: null })).sub, /^Not before 8 days\. The growth is too uneven to give a latest day\./);
    assert.match(with_(filling({ daysHigh: 8 })).sub, /^Around Wed 30 Dec\./);
    // no words from an old estimate, from one without its range, or from a disk with time left
    for (const disk of [null, filling({ stale: true }), filling({ daysLow: null }), filling({ days: null }), filling({ state: 'far', days: 80 }), { state: 'steady' }, { state: 'learning' }]) {
        const calm = with_(disk);
        assert.deepEqual([calm.s, calm.text, calm.act], ['ok', 'Visitors can sign off.', null], JSON.stringify(disk));
    }
    assert.equal(with_(FILLING, { incidents: [slow()] }).text, 'Visitors can sign off, but the database is slow.');
    // "soon" goes by the middle estimate, and the card under the map tells of the earliest day before that
    assert.match(with_(filling({ days: 14, daysLow: 6, daysHigh: 40 })).text, /in about 14 days\.$/);
    assert.equal(with_(filling({ days: 15, daysLow: 6, daysHigh: 40 })).text, 'Visitors can sign off.');
    // a disk that grows no longer or is not known yet is never named, and one that something fills now is, at the speed of now
    for (const state of ['steady', 'learning']) assert.equal(with_(filling({ state, days: null })).text, 'Visitors can sign off.', state);
    const now = with_(filling({ state: 'steady', days: null, lately: { gb: 9, hours: 3, gbNow: 6, fresh: true, days: 0.75 } }));
    assert.deepEqual([now.text, now.act.act], ['Visitors can sign off, but the disk may be full in about 18 hours.', 'show-disk']);
    assert.match(now.sub, /^At the speed of the newest 3 hours of readings\. /);
    // the speed of an open rise counts within 14 days as well: 36 GB at 6 GB and at 2 GB a day
    const rise = (newestGb) => { const d = filling({ state: 'steady', days: null, newestGb, newestOn: true }); return with_({ ...d, left: d.left.rise }).text; };
    assert.deepEqual([rise(6), rise(2)], ['Visitors can sign off, but the disk may be full in about 6 days.', 'Visitors can sign off.']);
    // the sentence stays while a check runs
    const checking = pageOf({ o: overview({ disk: FILLING }) });
    checking.run('mt.checking = true;');
    assert.deepEqual([bandOf(checking).s, bandOf(checking).text, bandOf(checking).sub], ['checking', said.text, 'Checking the five steps now.']);
    const page = pageOf({ o: overview({ disk: FILLING }) });
    page.run('mt.overviewStale = true');
    assert.equal(bandOf(page).text, 'Visitors can sign off.', 'an overview that could not be read again');
});

test('the button leads to the first thing that needs somebody', () => {
    const act = (from) => { const { act: a } = band(from); return a && [a.act, a.label, a.inc || a.step].join(' | '); };
    assert.equal(act({}), null, 'nothing needs anybody');
    const db = slow();
    assert.equal(act({ incidents: [db, cpu()] }), 'show-fault | Show the next step | ' + db.id);
    // a failed step whose incident is not open yet opens the step, and another incident does not get in between
    const failed = overview({ state: 'down' }, { questions: { state: 'down', summary: 'No answer' } });
    assert.equal(act({ o: failed, incidents: [cpu()] }), 'show-step | Show the next step | questions');
    const found = open({ detector: 'path', subject: 'questions', severity: 'critical', title: 'Feedback questions not loading' });
    assert.equal(act({ o: failed, incidents: [cpu(), found] }), 'show-fault | Show the next step | ' + found.id);
    assert.equal(act({ o: overview({ ages: [4560, 4580] }) }), 'tablets | View tablets | ');
});

test('the words on the button follow the fix, and only a System Admin is sent to approve one', () => {
    const label = (fix, more = {}, role) => { const row = kiosk({ fix: fix && { key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', ...fix }, ...more }); const { act: a } = band({ incidents: [row], role }); return a.label; };
    const check = (state) => ({ state, service: state === 'verified', checks: [] });
    assert.equal(label({ state: 'offer' }), 'Look at the fix');
    assert.equal(label({ state: 'offer' }, {}, 'admin'), 'Show the next step');
    assert.equal(label({ state: 'running' }), 'Follow the fix');
    assert.equal(label({ state: 'started', check: null }), 'Follow the fix');
    assert.equal(label({ state: 'started', check: check('checking') }), 'Follow the fix');
    assert.equal(label({ state: 'started', check: check('verified') }), 'See what happened');
    assert.equal(label({ state: 'started', check: check('failed') }), 'Show the next step');
    assert.equal(label({ state: 'failed' }), 'Show the next step');
    assert.equal(label({ state: 'started', dryRun: true }), 'Show the next step', 'a dry run started nothing');
    assert.equal(label(null), 'Show the next step');
    assert.equal(label({ state: 'offer' }, { look: 'gone' }), 'See what happened');
});

test('the button goes away while the next step is on the screen', () => {
    const db = slow(), page = pageOf({ incidents: [db] }), fault = page.parts['mt-fault'], box = (top, bottom, folded) => ({ checkVisibility: () => !folded, getBoundingClientRect: () => ({ top, bottom, left: 0, width: 10 }) });
    const at = (parts) => { fault.querySelectorAll = (selector) => [parts[selector] || []].flat(); const { act: a } = bandOf(page); return a ? a.label : null; };
    assert.equal(at({}), 'Show the next step', 'the panel is closed');
    page.run('mi.faultId = String(incidents[0].id);');
    fault.hidden = false;
    // the window of the stand-in is 900 px high
    assert.equal(at({ '.mt-todo button:not(:disabled)': box(560, 600), '.mt-todo': box(300, 1400) }), null, 'its button is on the screen, the end of the box is not');
    assert.equal(at({ '.mt-todo button:not(:disabled)': box(880, 920), '.mt-todo': box(300, 1400) }), 'Show the next step');
    assert.equal(at({ '.mt-todo button:not(:disabled)': box(-20, 20) }), 'Show the next step', 'scrolled past it');
    assert.equal(at({ '.mt-todo li': box(500, 540), '.mt-todo': box(300, 1400) }), null, 'the first thing to try, when there is no button');
    assert.equal(at({ '.mt-todo li': [box(0, 0, true), box(1100, 1140)], '.mt-todo': box(300, 1400) }), 'Show the next step', 'a folded list does not count');
    // the panel of another incident is open
    page.run('mi.faultId = "0";');
    assert.equal(at({ '.mt-todo button:not(:disabled)': box(560, 600) }), 'Show the next step');
});

test('the button does not turn into another one under the pointer, except when a fault stops the sign off', () => {
    const page = pageOf({ incidents: [slow()] });
    const btn = { dataset: {}, hidden: true, textContent: '', held: false, matches: () => btn.held };
    page.parts['mt-band-act'] = btn;
    const paint = () => { page.run('(() => { const v = mtVerdict(); mt.band = { v, said: mtBandExtra(v), down: mt.panel || null }; mtPaintBandAct(); })()'); return btn.hidden ? null : btn.textContent; };
    assert.equal(paint(), 'Show the next step');
    const other = overview({ disk: FILLING });
    page.set({ next: { incidents: [], o: other } });
    btn.held = true;
    page.run('incidentsList = []; mt.overview = next.o;');
    assert.equal(paint(), 'Show the next step', 'the pointer is on it');
    btn.held = false;
    assert.equal(paint(), 'See the forecast');
    btn.held = true;
    page.set({ failed: overview({ state: 'down' }, { db: { state: 'down', summary: 'No answer' } }) });
    page.run('mt.overview = failed;');
    assert.deepEqual([paint(), btn.dataset.act, btn.dataset.step], ['Show the next step', 'show-step', 'db'], 'visitors cannot sign off');
    page.run('mt.panel = { s: "warn" };');
    assert.equal(paint(), null, 'the panel for a database that does not work has its own buttons');
});
// <Jun Kai end>
