// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page and the header dot say (frontend/admin/js/maintenanceVerdict.js). The page
// script needs nothing from a browser, so it runs here as it is. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceVerdict.js'), 'utf8');
const mv = vm.runInThisContext(`${SCRIPT}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const NOW = Date.parse('2026-12-05T06:00:00Z');
const okSteps = () => [
    { key: 'start', label: 'Start screen', state: 'ok', ms: 120, summary: 'The start screen loads', detail: { open: true, opensAt: null } },
    { key: 'db', label: 'Database', state: 'ok', ms: 30, summary: 'Saved and read back a test row' },
    { key: 'questions', label: 'Questions', state: 'ok', ms: 50, summary: '8 questions load' },
    { key: 'save', label: 'Saving a sign off', state: 'ok', ms: 90, summary: 'A test sign off was saved and undone' },
    { key: 'mail', label: 'Mail', state: 'ok', ms: null, summary: 'Ready to send' }
];
// an overview like the status route gives, with the steps changed as asked
function overview({ state = 'ok', steps = okSteps(), alarms = 'on', faults = [], checking = false, note = null, run = true } = {}) {
    return {
        state, note, checking, alarms, faults, everySeconds: 300,
        nextRunAt: new Date(NOW + 3 * 60000).toISOString(),
        lastRun: run ? { at: new Date(NOW - 2 * 60000).toISOString(), trigger: 'timer', state, steps } : null
    };
}
const withStep = (key, change) => okSteps().map((s) => (s.key === key ? Object.assign(s, change) : s));
const closedSteps = (opensAt) => withStep('start', { detail: { open: false, opensAt } });
const fault = (step) => ({ step, severity: 'critical', title: 'Fault', since: new Date(NOW - 600000).toISOString(), runs: 2 });

test('every case keeps the colour rules: green only for a fresh passed run, a fault or warning never hidden', () => {
    const shapes = {
        ok: () => overview(),
        closed: () => overview({ steps: closedSteps(new Date(NOW + 3600000).toISOString()) }),
        down: () => overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' }) }),
        warn: () => overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: login failed' }) }),
        stale: () => overview({ state: 'unknown', note: 'Not checked since 2026-12-05T05:00:00Z' }),
        first: () => overview({ state: 'unknown', note: 'The first check has not run yet', run: false }),
        stopped: () => overview({ state: 'unknown', note: 'The visitor path check is not running', run: false })
    };
    let count = 0;
    for (const [name, make] of Object.entries(shapes)) {
        for (const alarms of ['on', 'detection-off', 'detector-off']) {
            for (const withFault of [false, true]) {
                for (const checking of [false, true]) {
                    for (const failed of [false, true]) {
                        const o = make();
                        o.alarms = alarms;
                        o.faults = withFault && alarms === 'on' && o.state === 'down' ? [fault('db')] : [];
                        const v = mv.verdict(o, { now: NOW, checking, failed });
                        count++;
                        const at = `${name} ${alarms} fault=${withFault} checking=${checking} failed=${failed}`;
                        assert.ok(v.pill && v.text && v.dot, at);
                        assert.equal(v.s === 'ok', !failed && !checking && name === 'ok', `green only when fresh and passed: ${at}`);
                        if (failed) assert.equal(v.s, 'off', at);
                        else if (name === 'down') assert.equal(v.s, 'fault', `a failed step stays red: ${at}`);
                        else if (name === 'warn') assert.equal(v.s, 'warn', at);
                        else if (checking) assert.equal(v.s, 'checking', at);
                        else if (name === 'closed') assert.equal(v.s, 'meant', at);
                        else if (name !== 'ok') assert.equal(v.s, 'off', at);
                        assert.ok(v.sub.length <= 120, `short sub line (${v.sub.length}): ${at}`);
                        assert.doesNotMatch(v.text + v.sub + v.pill + v.dot, /undefined|NaN|Invalid/, at);
                    }
                }
            }
        }
    }
    assert.equal(count, 7 * 3 * 2 * 2 * 2);
});

test('a failed step names the part that failed and says whether an incident is open', () => {
    const down = (key, extra) => overview(Object.assign({ state: 'down', steps: withStep(key, { state: 'down', ms: null, summary: 'No answer: timeout' }) }, extra));
    assert.equal(mv.verdict(down('start'), { now: NOW }).text, 'The start screen does not open.');
    assert.equal(mv.verdict(down('questions'), { now: NOW }).text, 'The feedback questions do not load.');
    assert.equal(mv.verdict(down('db'), { now: NOW }).dot, 'Fault: Database');
    assert.match(mv.verdict(down('start', { faults: [fault('start')] }), { now: NOW }).sub, /^Confirmed after 2 failed checks\. Checked 2 min ago, next check in 3 minutes\.$/);
    assert.match(mv.verdict(down('start'), { now: NOW }).sub, /^Not confirmed yet\./);
    assert.match(mv.verdict(down('start', { alarms: 'detection-off' }), { now: NOW }).sub, /^Anomaly detection is off/);
    assert.match(mv.verdict(down('start', { alarms: 'detector-off' }), { now: NOW }).sub, /^The Visitor path check alarm is off/);
    // the database can already be a System Health incident, so nothing is promised about it
    assert.match(mv.verdict(down('db'), { now: NOW }).sub, /^Checked 2 min ago/);
});

test('a fault marked as a false alarm stays red but opens no incident and is not counted as open', () => {
    const steps = () => withStep('start', { state: 'down', ms: null, summary: 'No answer: timeout' });
    const quiet = Object.assign(fault('start'), { quiet: true, incidentId: 41 });
    const marked = overview({ state: 'down', steps: steps(), faults: [quiet] });
    const v = mv.verdict(marked, { now: NOW });
    assert.equal(v.text, 'The start screen does not open.');
    assert.equal(v.s, 'fault');
    assert.match(v.sub, /^It was marked as a false alarm, so no incident opens while it keeps failing\./);
    // the Admin server box counts open faults only, so it reads as with no fault at all
    assert.equal(mv.nodes(marked, null).admin.line, mv.nodes(overview({ state: 'down', steps: steps() }), null).admin.line);
    assert.equal(mv.nodes(overview({ state: 'down', steps: steps(), faults: [quiet, fault('questions')] }), null).admin.line, '1 fault open');
});

test('warnings that never open an incident say so', () => {
    const mail = mv.verdict(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: login failed' }) }), { now: NOW });
    assert.equal(mail.pill, 'Needs a look');
    assert.match(mail.sub, /^This does not open an incident\./);
    const cert = mv.verdict(overview({ state: 'warn', steps: withStep('start', { state: 'warn', summary: 'The server\'s own certificate failed the check' }) }), { now: NOW });
    assert.match(cert.text, /certificate/);
    assert.match(cert.sub, /^This does not open an incident\./);
});

test('closed by Operating Hours is its own grey state with the opening time', () => {
    const open = new Date(NOW + 2 * 3600000);
    const v = mv.verdict(overview({ steps: closedSteps(open.toISOString()) }), { now: NOW });
    assert.equal(v.pill, 'Closed');
    assert.match(v.sub, /^Visitors see the closed screen until \d/);
    const noTime = mv.verdict(overview({ steps: closedSteps(null) }), { now: NOW });
    assert.match(noTime.sub, /^Visitors see the closed screen\. Checked/);
    assert.equal(mv.chips(overview({ steps: closedSteps(null) }))[0].s, 'closed');
    assert.equal(mv.nodes(overview({ steps: closedSteps(null) }), []).kiosk.line, 'Closed now');
    // the box counts "today" from the time it is given, so this test does not depend on the day it runs
    const kiosk = mv.nodes(overview({ steps: closedSteps(open.toISOString()) }), [], NOW).kiosk;
    assert.match(kiosk.line, /^Opens \d/);
    assert.match(kiosk.title, /^Closed by Operating Hours until \d/);
    // an opening time on another day gets its weekday in front
    const later = mv.nodes(overview({ steps: closedSteps(new Date(NOW + 3 * 24 * 3600000).toISOString()) }), [], NOW).kiosk;
    assert.match(later.line, /^Opens [A-Z][a-z]{2} \d/);
    assert.deepEqual(mv.total(overview({ steps: closedSteps(null) })), { s: 'closed', b: 'Closed', small: 'Operating Hours' });
});

test('not checked states explain why', () => {
    assert.equal(mv.verdict(overview({ state: 'unknown', note: 'The first check has not run yet', run: false }), { now: NOW }).text, 'The first check has not run yet.');
    assert.equal(mv.verdict(overview({ state: 'unknown', note: 'The visitor path check is not running', run: false }), { now: NOW }).text, 'The visitor path check is not running.');
    const stale = mv.verdict(overview({ state: 'unknown', note: 'Not checked since x' }), { now: NOW });
    assert.match(stale.text, /^No check since /);
    assert.equal(stale.dot, 'Not checked lately');
    const lost = mv.verdict(null, { now: NOW, failed: true });
    assert.equal(lost.dot, 'Cannot reach the server');
});

test('chips follow each step, a skipped step shows as blocked', () => {
    const steps = withStep('db', { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' }).map((s) => (s.key === 'questions' || s.key === 'save' ? Object.assign(s, { state: 'skipped', ms: null, summary: 'Not checked: needs the database' }) : s));
    const c = mv.chips(overview({ state: 'down', steps }));
    assert.deepEqual(c.map((x) => x.s), ['ok', 'fail', 'blocked', 'blocked', 'ok']);
    assert.deepEqual(c.map((x) => x.n), [1, 2, 3, 4, 5]);
    assert.equal(c[3].label, 'Sign off');
    assert.equal(c[0].b, '120 ms');
    assert.equal(c[1].b, 'Failed');
    assert.match(c[1].title, /ECONNREFUSED/);
    assert.equal(c[4].b, 'Ready');
    const unset = mv.chips(overview({ steps: withStep('mail', { state: 'unknown', summary: 'Mail is not set up' }) }));
    assert.equal(unset[4].b, 'Not set up');
    assert.equal(unset[3].b, '90 ms');
    const reused = mv.chips(overview({ steps: withStep('save', { state: 'ok', ms: null, summary: 'A test sign off was saved and undone at 14:05' }) }));
    assert.equal(reused[3].b, 'Passed', 'a pass reused from the last hour has no time of its own');
    assert.deepEqual(mv.chips(null).map((x) => x.s), ['idle', 'idle', 'idle', 'idle', 'idle']);
});

test('the Tablets box counts the tablets that report in, and keeps its word when the check lists none', () => {
    const devices = [{ device_id: 'a', online: true }, { device_id: 'b', online: true }, { device_id: 'c', online: false }];
    assert.equal(mv.nodes(overview(), [{ key: 'tablets', status: 'ok', summary: '2 online of 3 known', detail: { devices } }]).tablets.line, '2 online');
    assert.equal(mv.nodes(overview(), [{ key: 'tablets', status: 'ok', summary: 'ok' }]).tablets.line, 'Online');
    // a warn check never says a count, even when its list still has a tablet marked online
    assert.equal(mv.nodes(overview(), [{ key: 'tablets', status: 'warn', summary: 'x', detail: { devices } }]).tablets.line, 'None online');
});

test('the boxes: steps from the run, the rest from System Health, database users turn amber when it is down', () => {
    const health = [
        { key: 'tablets', status: 'warn', summary: 'None of the 3 known tablets reported in the last 3 minutes' },
        { key: 'server', status: 'ok', summary: 'Up 3 days' },
        { key: 'ollama', status: 'off', summary: 'Switched off' },
        { key: 'disk', status: 'warn', summary: 'Disk 91% full' },
        // System Health mail can disagree with the step; the Email box follows the step only
        { key: 'email', status: 'down', summary: 'Login failed' }
    ];
    const n = mv.nodes(overview(), health);
    assert.equal(n.tablets.s, 'warn');
    assert.equal(n.tablets.line, 'None online');
    assert.equal(n.ai.s, 'idle');
    assert.equal(n.ai.line, 'Switched off');
    assert.equal(n.pc.s, 'warn');
    assert.equal(n.email.s, 'ok');
    assert.equal(n.kiosk.line, 'Open now');
    assert.equal(n.database.line, 'Running');
    assert.equal(n.tree.s, 'idle');
    const steps = withStep('db', { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' });
    const bad = mv.nodes(overview({ state: 'down', steps, faults: [fault('db')] }), health);
    assert.equal(bad.database.s, 'fail');
    // a short word in the box, the whole server sentence on hover
    assert.equal(bad.database.line, 'No answer');
    assert.match(bad.database.title, /ECONNREFUSED/);
    const empty3 = mv.nodes(overview({ state: 'warn', steps: withStep('questions', { state: 'warn', summary: 'The feedback form has no questions' }) }), health);
    assert.deepEqual([empty3.database.s, empty3.database.line], ['warn', 'No questions']);
    assert.equal(bad.admin.line, '1 fault open');
    assert.deepEqual([bad.tree.s, bad.archive.s, bad.pledge.s], ['warn', 'warn', 'warn']);
    // nothing loaded yet: every box neutral, none green
    const empty = mv.nodes(null, null);
    assert.ok(Object.values(empty).every((x) => x.s === 'idle'), JSON.stringify(empty));
});

test('the total and the caption', () => {
    assert.deepEqual(mv.total(overview()), { s: 'ok', b: '200 ms', small: 'steps 1 to 3' });
    assert.deepEqual(mv.total(overview(), true), { s: 'busy', b: 'Checking', small: 'now' });
    assert.deepEqual(mv.total(null), { s: 'idle', b: 'No check', small: 'yet' });
    const steps = withStep('db', { state: 'down', ms: null, summary: 'x' }).map((s) => (s.key === 'questions' || s.key === 'save' ? Object.assign(s, { state: 'skipped', ms: null }) : s));
    assert.deepEqual(mv.total(overview({ state: 'down', steps })), { s: 'fail', b: 'Step 2', small: 'failed' });
    assert.equal(mv.caption(overview({ state: 'down', steps })), '<b>Step 2 failed: the database gives no answer.</b> Steps 3 and 4 were not checked, because they need the database. Steps 1 and 5 are fine.');
    assert.match(mv.caption(overview()), /^Every 5 minutes, and when you press Check now,/);
    assert.match(mv.caption(overview(), { name: 'Database', steps: ['db', 'questions'] }), /^<b>Steps 2 and 3 on Database\.<\/b>/);
    assert.equal(mv.caption(overview(), { name: 'Pledgeboard', steps: [] }, 'The pledge screen.'), '<b>Pledgeboard.</b> The pledge screen.');
    assert.equal(mv.msText(1500), '1.50 s');
});

test('the note under an empty Faults list never says "No open faults" next to a failed check', () => {
    const dbDown = withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' });
    assert.match(mv.faultsNote(overview({ state: 'down', steps: dbDown })), /^The last check failed, but it is not confirmed yet\./);
    assert.match(mv.faultsNote(overview({ state: 'warn', steps: withStep('questions', { state: 'warn', summary: 'No questions' }) })), /^The last check needed a look, but it is not confirmed yet\./);
    assert.match(mv.faultsNote(overview({ state: 'warn', steps: withStep('start', { state: 'warn', summary: 'Certificate failed' }) })), /never opens an incident/);
    assert.match(mv.faultsNote(overview({ state: 'down', steps: withStep('mail', { state: 'down', summary: 'Login failed' }) })), /never opens an incident/);
    assert.match(mv.faultsNote(overview({ state: 'down', steps: dbDown, alarms: 'detector-off' })), /alarm is switched off/);
    assert.match(mv.faultsNote(overview({ alarms: 'detection-off' })), /Anomaly detection is switched off/);
    assert.equal(mv.faultsNote(overview()), 'No open faults on the visitor path.');
    assert.equal(mv.faultsNote(overview({ state: 'unknown', note: 'Not checked since x' })), 'No open faults on the visitor path.');
    assert.equal(mv.faultsNote(null), 'Faults show here once the page has the last check.');
});

test('a kiosk server that is down is a fault even when the visitor path passes', () => {
    const down = { id: 7, since: new Date(NOW - 600000).toISOString() };
    const withKiosk = (o) => Object.assign(o, { kioskDown: down });

    // the bare mark of the status route, as the header dot reads it on any page
    const bare = mv.verdict(withKiosk(overview()), { now: NOW });
    assert.equal(bare.s, 'fault');
    assert.equal(bare.base, 'fault');
    assert.equal(bare.text, mv.KIOSK_DOWN);
    assert.equal(bare.dot, 'Fault: kiosk server');
    assert.equal(bare.incidentId, 7);
    assert.match(bare.sub, /^The tablets still work\. The wall screen/);

    // the page knows where the fix stands
    const waiting = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'Start the kiosk server waits for a System Admin to approve it.', pill: '', fixing: false } });
    assert.equal(waiting.s, 'fault');
    assert.equal(waiting.pill, 'Fault found');
    assert.equal(waiting.sub, 'The tablets still work. Start the kiosk server waits for a System Admin to approve it.');
    const fixing = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'Start the kiosk server is running by itself, about 30 seconds.', pill: 'Fixing by itself', fixing: true } });
    assert.equal(fixing.s, 'fixing');
    assert.equal(fixing.base, 'fixing');
    assert.equal(fixing.pill, 'Fixing by itself');
    assert.equal(fixing.text, 'The kiosk server does not answer.');
    // the checks after the fix passed: the server is back while the incident waits for the health checks to close it
    const back = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'Start the kiosk server worked: the kiosk server answers and the wall screen loads again (checked 3 times).', pill: 'Fixed', fixing: true, head: 'back' } });
    assert.equal(back.s, 'fixing');
    assert.equal(back.pill, 'Fixed');
    assert.equal(back.text, 'The kiosk server is back up.');
    assert.equal(back.sub, 'Start the kiosk server worked: the kiosk server answers and the wall screen loads again (checked 3 times).');
    // the server answers again but the wall screen does not load, so the headline does not say that it does not answer
    const wall = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'Start the kiosk server started and the kiosk server answers, but the wall screen does not load. This one needs a person.', pill: '', fixing: false, head: 'wall' } });
    assert.equal(wall.s, 'fault');
    assert.equal(wall.text, 'The wall screen does not load.');
    assert.match(wall.sub, /^The tablets still work\. /);

    // once the page has read the incidents, its answer wins over the mark of the status
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, kiosk: null }).s, 'ok');
    assert.equal(mv.verdict(overview(), { now: NOW, kiosk: undefined }).s, 'ok');

    // a check going on never covers it
    assert.equal(mv.verdict(withKiosk(overview({ checking: true })), { now: NOW }).s, 'fault');
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, checking: true }).s, 'fault');

    // only a path that passed says the tablets work
    const closed = mv.verdict(withKiosk(overview({ steps: closedSteps(null) })), { now: NOW });
    assert.equal(closed.s, 'fault');
    assert.doesNotMatch(closed.sub, /tablets still work/);
    const warned = mv.verdict(withKiosk(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: login failed' }) })), { now: NOW });
    assert.equal(warned.s, 'fault');
    assert.doesNotMatch(warned.sub, /tablets still work/);

    // a failed step of the path comes first
    const dbDown = mv.verdict(withKiosk(overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }) })), { now: NOW });
    assert.equal(dbDown.s, 'fault');
    assert.notEqual(dbDown.text, mv.KIOSK_DOWN);

    // a path that was not checked yet still shows the open incident, without saying that the tablets work
    const unchecked = mv.verdict(withKiosk(overview({ state: 'unknown', note: 'The visitor path check is not running', run: false })), { now: NOW });
    assert.equal(unchecked.s, 'fault');
    assert.equal(unchecked.text, mv.KIOSK_DOWN);
    assert.equal(unchecked.dot, 'Fault: kiosk server');
    assert.doesNotMatch(unchecked.sub, /tablets still work/);

    // a page that could not reach the server knows nothing, and says so
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, failed: true }).s, 'off');
    assert.equal(mv.verdict(null, { now: NOW, kiosk: { id: 7 } }).s, 'off');
});

test('a kiosk server fault that was marked as a false alarm is still named while the path passes', () => {
    const quiet = { id: 9, by: 'systemadmin', at: new Date(NOW - 600000).toISOString() };
    const withQuiet = (o, more) => Object.assign(o, { kioskQuiet: quiet }, more);
    const said = mv.verdict(withQuiet(overview()), { now: NOW });
    assert.equal(said.s, 'ok');
    assert.equal(said.pill, 'All working');
    assert.equal(said.note, 'The kiosk server is still down. systemadmin marked it as a false alarm, so no incident opens.');
    assert.match(said.sub, /^The kiosk server is still down\. systemadmin marked it as a false alarm, so no incident opens\. Checked /);
    assert.match(mv.verdict(withQuiet(overview(), { kioskQuiet: { id: 9, by: null, at: null } }), { now: NOW }).sub, /^The kiosk server is still down\. It was marked as a false alarm/);

    // nothing quiet: the sentence stays away
    assert.equal(mv.verdict(overview(), { now: NOW }).note, undefined);
    assert.equal(mv.verdict(withQuiet(overview(), { kioskQuiet: null }), { now: NOW }).note, undefined);

    // an open incident, a path fault and a page that could not reach the server say their own thing
    const open = mv.verdict(withQuiet(overview(), { kioskDown: { id: 10, since: quiet.at } }), { now: NOW });
    assert.equal(open.s, 'fault');
    assert.equal(open.note, undefined);
    const dbDown = mv.verdict(withQuiet(overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }) })), { now: NOW });
    assert.equal(dbDown.note, undefined);
    assert.doesNotMatch(dbDown.sub, /kiosk server is still down/);
    assert.equal(mv.verdict(withQuiet(overview()), { now: NOW, failed: true }).note, undefined);

    // a check going on keeps the note for the page, the line itself says that the check runs
    const checking = mv.verdict(withQuiet(overview()), { now: NOW, checking: true });
    assert.equal(checking.s, 'checking');
    assert.equal(checking.base, 'ok');
    assert.match(checking.note, /^The kiosk server is still down/);
});

test('the Kiosk server box follows the kiosk server check, like the Live twin, while the start screen loads', () => {
    const down = [{ key: 'kiosk', status: 'down', summary: 'No answer on port 3003' }];
    assert.deepEqual(mv.nodes(overview(), down, NOW).kiosk, { s: 'fail', line: 'Not running', title: 'No answer on port 3003' });
    // closed by Operating Hours does not hide a kiosk server that is down
    assert.equal(mv.nodes(overview({ steps: closedSteps(null) }), down, NOW).kiosk.line, 'Not running');
    // an open "Kiosk server down" fault turns it red too, with the twin's words
    const open = Object.assign(overview(), { kioskDown: { id: 7, since: new Date(NOW - 600000).toISOString() } });
    assert.equal(mv.nodes(open, [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Fault open');
    // a start screen that fails keeps its own words
    const failed = overview({ state: 'down', steps: withStep('start', { state: 'down', ms: null, summary: 'The start screen answered 500' }) });
    const box = mv.nodes(failed, down, NOW).kiosk;
    assert.equal(box.s, 'fail');
    assert.notEqual(box.line, 'Not running');
    // a running kiosk server leaves the box as the start screen says
    assert.equal(mv.nodes(overview(), [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Open now');
});
// <Jun Kai end>
