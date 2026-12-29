// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page and the header dot say (frontend/admin/js/maintenanceVerdict.js). The page
// script needs nothing from a browser, so it runs here as it is. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withReadiness } = require('./helpers/readiness');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceVerdict.js'), 'utf8');
// the page loads the one table of parts and steps before these scripts (admin.html)
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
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
    return withReadiness({
        state, note, checking, alarms, faults, everySeconds: 300,
        nextRunAt: new Date(NOW + 3 * 60000).toISOString(),
        lastRun: run ? { at: new Date(NOW - 2 * 60000).toISOString(), trigger: 'timer', state, steps } : null
    }, { now: NOW });
}
const withStep = (key, change) => okSteps().map((s) => (s.key === key ? Object.assign(s, change) : s));
// one of the five steps at the top of the page: its colour, its short words and the sentence behind it
const card = (o, key) => { const c = mv.cards(o, { now: NOW }).find((x) => x.key === key); return [c.s, c.text, c.title]; };
const closedSteps = (opensAt) => withStep('start', { detail: { open: false, opensAt } });
const fault = (step) => ({ step, severity: 'critical', title: 'Fault', since: new Date(NOW - 600000).toISOString(), runs: 2 });

test('a database that comes and goes is told as that in every place, before the other steps that need a look, and never as a missing table', async () => {
    const { createRunner } = require('../../backend/features/maintenance/runner'), { MISSING_TABLE } = require('../../backend/features/maintenance/probes');
    const ok = async () => ({ state: 'ok', ms: 3, summary: 'ok' });
    const goes = (await createRunner({ steps: { start: ok, db: ok, questions: ok, save: ok, mail: ok }, shaky: () => 12 }).runNow({})).steps.find((s) => s.key === 'db').summary;
    const look = (summary, more = {}) => {
        const o = overview({ state: Object.values(more).some((m) => m.state === 'down') ? 'down' : 'warn', steps: okSteps().map((s) => ({ ...s, ...(s.key === 'db' ? { state: 'warn', summary } : {}), ...more[s.key] })) });
        const v = mv.verdict(o, { now: NOW });
        return { v, said: [v.s, v.dot, v.text], box: mv.nodes(o, []).database.line, card: card(o, 'db').slice(0, 2) };
    };
    const GOES = ['warn', 'Needs a look: Database', 'Visitors may not be able to sign off: the database comes and goes.'];
    const { v, ...alone } = look(goes);
    assert.deepEqual([alone, v.mayNot, v.works, v.step], [{ said: GOES, box: 'Comes and goes', card: ['warn', 'Comes and goes'] }, true, '', 'db']);
    for (const more of [{ start: { state: 'warn', summary: 'The certificate failed' } }, { questions: { state: 'warn', summary: 'No questions' } }, { mail: { state: 'warn', summary: 'Could not log in' } }]) {
        assert.deepEqual(look(goes, more).said, GOES, Object.keys(more)[0]);
    }
    assert.match(look(goes, { start: { state: 'down', summary: 'No answer' } }).said[2], /the start screen does not open/, 'a step that failed comes first');
    const table = look(MISSING_TABLE);
    assert.match(table.said[2], /, but the database check cannot run: a table is missing\.$/);
    assert.deepEqual([table.box, table.card], ['Table missing', ['warn', 'Table missing']]);
});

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
    assert.equal(mv.verdict(down('start'), { now: NOW }).text, 'Visitors may not be able to sign off: the start screen does not open.');
    assert.equal(mv.verdict(down('questions'), { now: NOW }).text, 'Visitors may not be able to sign off: the feedback questions do not load.');
    assert.equal(mv.verdict(down('db'), { now: NOW }).dot, 'Fault: Database');
    assert.match(mv.verdict(down('start', { faults: [fault('start')] }), { now: NOW }).sub, /^Confirmed after 2 failed checks\. Checked 2 min ago, next check in 3 minutes\.$/);
    assert.match(mv.verdict(down('start'), { now: NOW }).sub, /^Not confirmed yet\./);
    assert.match(mv.verdict(down('start', { alarms: 'detection-off' }), { now: NOW }).sub, /^Anomaly detection is off/);
    assert.match(mv.verdict(down('start', { alarms: 'detector-off' }), { now: NOW }).sub, /^The Visitor path check alarm is off/);
    // the database can already be a System Health incident, so nothing is promised about it
    assert.match(mv.verdict(down('db'), { now: NOW }).sub, /^Checked 2 min ago/);
});

test('the sentence at the top first answers whether visitors can sign off, and claims only what the check proved', () => {
    const MAY = 'Visitors may not be able to sign off', UNKNOWN = 'It is not known if visitors can sign off', CAN = 'Visitors can sign off', PASSED = 'The sign off checks passed';
    const bad = (key, state, ...more) => { const steps = okSteps(); for (const [k, s] of [[key, state], ...more]) Object.assign(steps.find((x) => x.key === k), { state: s, ms: null, summary: 'x' }); return { state: state === 'down' ? 'down' : 'warn', steps }; };
    const said = (change, how) => mv.verdict(how ? withReadiness(overview(change), { now: NOW, ...how }) : overview(change), { now: NOW }).text;
    const TABLE = [
        [said({}), `${CAN}.`],
        [said({}, { tablets: null }), `${PASSED}.`],
        [said(bad('start', 'down')), `${MAY}: the start screen does not open.`],
        [said(bad('db', 'down')), `${MAY}: the database does not answer.`],
        [said(bad('questions', 'down')), `${MAY}: the feedback questions do not load.`],
        [said(bad('save', 'down')), `${MAY}: a test sign off could not be saved.`],
        [said(bad('questions', 'warn')), `${MAY}: the feedback form has no questions to show.`],
        // the certificate check fails before the page loads, so it shows nothing about the page
        [said(bad('start', 'warn')), `${UNKNOWN}: the certificate of the start screen failed the check.`],
        [said(bad('save', 'warn')), `${UNKNOWN}: the save check needs a look.`],
        [said(bad('mail', 'warn')), `${CAN}, but emails may not be sent: the mail check failed.`],
        [said(bad('db', 'warn')), `${CAN}, but the database check cannot run: a table is missing.`],
        // no tablet reports: the checks passed, and that is all that is known
        [said(bad('mail', 'warn'), { ages: [7200] }), `${PASSED}, but emails may not be sent: the mail check failed.`],
        [said(bad('mail', 'warn', ['save', 'unknown'])), `${UNKNOWN}: some checks gave no answer, and the mail check failed.`],
        [said(bad('db', 'warn', ['questions', 'skipped'])), `${UNKNOWN}: some checks gave no answer, and the database check cannot run: a table is missing.`]
    ];
    for (const [got, want] of TABLE) assert.equal(got, want);
    // a kiosk that is closed now: the start screen passed and says so, and the fault waits for the visitors of the next opening
    const closed = bad('questions', 'down');
    Object.assign(closed.steps[0], { detail: { open: false, opensAt: null } });
    assert.equal(said(closed), `${MAY} when the kiosk opens: the feedback questions do not load.`);
    // codes of another run say nothing about this one
    const other = overview(bad('mail', 'warn'));
    other.readiness.runAt = 'x';
    assert.equal(mv.verdict(other, { now: NOW }).text, `${PASSED}, but emails may not be sent: the mail check failed.`);
    assert.equal(said({ state: 'down', steps: [] }), `${MAY}: the last check found a fault.`);
    assert.equal(said({ state: 'warn', steps: [] }), `${UNKNOWN}: the last check found something to look at.`);
});

test('a fault marked as a false alarm stays red but opens no incident and is not counted as open', () => {
    const steps = () => withStep('start', { state: 'down', ms: null, summary: 'No answer: timeout' });
    const quiet = Object.assign(fault('start'), { quiet: true, incidentId: 41 });
    const marked = overview({ state: 'down', steps: steps(), faults: [quiet] });
    const v = mv.verdict(marked, { now: NOW });
    assert.equal(v.text, 'Visitors may not be able to sign off: the start screen does not open.');
    assert.equal(v.s, 'fault');
    assert.match(v.sub, /^It was marked as a false alarm, so no incident opens while it keeps failing\./);
    // the Admin server box counts open faults only, so it reads as with no fault at all
    assert.equal(mv.nodes(marked, null).admin.line, mv.nodes(overview({ state: 'down', steps: steps() }), null).admin.line);
    assert.equal(mv.nodes(overview({ state: 'down', steps: steps(), faults: [quiet, fault('questions')] }), null).admin.line, '1 fault open');
});

test('a mail fault is named by what the check saw, and only a refused sign in is called a login', () => {
    const { mail } = require('../../backend/features/maintenance/probes'), { FAULTS } = require('../../backend/features/email/mailFault'), { WORDS, FILE_FAULTS } = require('../../backend/features/email/state');
    const TABLE = [
        [FAULTS.refused, 'Login fails', 'the mail login fails'],
        [FAULTS.unreachable, 'Not reached', 'the mail server cannot be reached'],
        [FAULTS.later, 'Try later', 'the mail server asks to try again later'],
        [FAULTS.certificate, 'Not trusted', 'the certificate of the mail server was not accepted'],
        [FAULTS.other, 'Not ready', 'the mail check failed'],
        [WORDS.gone, 'Account gone', 'the saved mail account is gone'],
        [WORDS.unreadable, 'Not readable', 'the saved mail account cannot be read'],
        [WORDS.incomplete, 'Not complete', 'the saved mail account is not complete'],
        [WORDS['not-sent'], 'Not sent', 'none of the newest 3 visitor emails went out'],
        ['', 'Not ready', 'the mail check failed']
    ];
    assert.equal(TABLE.length, Object.keys(FAULTS).length + FILE_FAULTS.length + 2, 'every fault the check can name has its words');
    for (const [summary, look, text] of TABLE) {
        // the step as the real check makes it from the answer of System Health
        const step = mail({ status: 'down', words: summary });
        assert.equal(step.state, 'warn', summary);
        const seen = overview({ state: 'warn', steps: withStep('mail', step) });
        assert.equal(mv.verdict(seen, { now: NOW }).text, 'Visitors can sign off, but emails may not be sent: ' + text + '.');
        const works = mail({ status: 'warn', enter: true, words: summary + '. The admin server can still send for now' });
        assert.equal(mv.verdict(overview({ state: 'warn', steps: withStep('mail', works) }), { now: NOW }).text, 'Visitors can sign off, but emails may not be sent: ' + text + '.');
        assert.equal(mv.cards(seen, { now: NOW }).find((c) => c.key === 'mail').text, look);
        assert.equal(mv.nodes(seen, []).email.line, look);
        const half = overview({ state: 'warn', steps: withStep('mail', step).map((s) => (s.key === 'save' ? { ...s, state: 'unknown' } : s)) });
        assert.equal(mv.verdict(half, { now: NOW }).text, 'It is not known if visitors can sign off: some checks gave no answer, and ' + text + '.');
    }
});

test('photos that cannot be saved: a sign off without one still works, and an incident opens', () => {
    const photo = { state: 'warn', steps: withStep('save', { state: 'warn', summary: 'A photo could not be saved', detail: { photo: 'ENOSPC' } }), faults: [] };
    const open = mv.verdict(overview(photo), { now: NOW });
    assert.equal(open.text, 'Visitors with a photo may not be able to sign off: the photo cannot be saved. Without one it works.');
    assert.equal(open.pill, 'Needs a look');
    assert.match(open.sub, /^Not confirmed yet\./);
    // on the map it is a matter of the server PC, and the database box stays green
    const map = mv.nodes(overview(photo), []);
    assert.deepEqual([map.pc.s, map.pc.line, map.database.s], ['warn', 'Photos fail', 'ok']);
    assert.equal(mv.nodes(overview(photo), [{ key: 'disk', status: 'down', summary: 'Full' }]).pc.s, 'fail', 'a disk that failed its own check stays red');
    assert.equal(mv.cards(overview(photo), { now: NOW }).find((c) => c.key === 'save').text, 'Photos fail');
    const other = mv.verdict(overview({ state: 'warn', steps: withStep('save', { state: 'warn', summary: 'x', detail: { field: 'name' } }) }), { now: NOW });
    assert.match(other.sub, /^This does not open an incident\./);
});

test('warnings that never open an incident say so', () => {
    const mail = mv.verdict(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: login failed' }) }), { now: NOW });
    assert.equal(mail.pill, 'Needs a look');
    // System Health checks the mail login too and opens an incident when that fails twice, so nothing is promised here
    assert.doesNotMatch(mail.sub, /incident/);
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
    assert.deepEqual(card(overview({ steps: closedSteps(null) }), 'start'), ['closed', 'Closed now', 'The kiosk is closed by Operating Hours.']);
    const byHand = { ...overview(), readiness: { open: false, byAdmin: true } };
    assert.deepEqual(card(byHand, 'start'), ['closed', 'Closed now', 'The kiosk is closed by an admin.']);
});

test('not checked states explain why', () => {
    assert.equal(mv.verdict(overview({ state: 'unknown', note: 'The first check has not run yet', run: false }), { now: NOW }).text, 'It is not known if visitors can sign off yet: the first check has not run.');
    assert.equal(mv.verdict(overview({ state: 'unknown', note: 'The visitor path check is not running', run: false }), { now: NOW }).text, 'It is not known if visitors can sign off: the visitor path check is not running.');
    const stale = mv.verdict(overview({ state: 'unknown', note: 'Not checked since x' }), { now: NOW });
    assert.match(stale.text, /^It is not known if visitors can sign off now: the last check ran at \d/);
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

test('the Tablets box is a warning only while a tablet has to report', () => {
    const none = [{ key: 'tablets', status: 'warn', summary: 'x' }], box = (readiness) => { const { s, line } = mv.nodes({ ...overview(), readiness }, none).tablets; return `${s} ${line}`; };
    assert.equal(box({ open: true, tablets: { expected: true } }), 'warn None online');
    assert.equal(box({ open: true, tablets: { expected: false } }), 'idle None online');
    // closed by an admin in the middle of the opening hours
    assert.equal(box({ open: false, byAdmin: true, tablets: { expected: true } }), 'idle None online');
    // an answer of the playback from before says nothing about it
    assert.equal(box(undefined), 'warn None online');
    // another state of the check stays what it is
    assert.equal(mv.nodes({ ...overview(), readiness: { open: false } }, [{ key: 'tablets', status: 'down', summary: 'x' }]).tablets.s, 'fail');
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
    // in the opening hours, when a tablet has to report
    const o = overview(), n = mv.nodes({ ...o, readiness: { ...o.readiness, tablets: { expected: true } } }, health);
    assert.equal(n.tablets.s, 'warn');
    assert.equal(n.tablets.line, 'None online');
    assert.equal(n.ai.s, 'idle');
    assert.equal(n.ai.line, 'Switched off');
    assert.equal(n.pc.s, 'warn');
    assert.equal(n.email.s, 'ok');
    // these checks hold no kiosk server check, so a passed step 1 alone never turns that box green
    assert.equal(n.kiosk.s, 'idle');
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
    // failed questions while step 2 passed: the function failed, the database is not shown down
    const q = mv.nodes(overview({ state: 'down', steps: withStep('questions', { state: 'down', summary: 'The questions route answered 500' }) }), health);
    assert.deepEqual([q.database.s, q.database.line], ['warn', 'Not loading']);
    assert.match(q.database.title, /^Questions failed: The questions route answered 500\. The database answered its own check, so/);
    assert.equal(q.admin.s, 'ok', 'step 1 passed, so the Admin server box stays as its own check says');
    assert.deepEqual([q.tree.s, q.archive.s, q.pledge.s], ['idle', 'idle', 'idle'], 'nothing that needs the database is expected down');
    // both failed: the database's own check wins and the box is red
    const both = withStep('db', { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' }).map((s) => (s.key === 'questions' ? Object.assign(s, { state: 'down', summary: 'x' }) : s));
    assert.equal(mv.nodes(overview({ state: 'down', steps: both }), health).database.s, 'fail');
    assert.equal(bad.admin.line, '1 fault open');
    assert.deepEqual([bad.tree.s, bad.archive.s, bad.pledge.s], ['warn', 'warn', 'warn']);
    // nothing loaded yet: every box neutral, none green
    const empty = mv.nodes(null, null);
    assert.ok(Object.values(empty).every((x) => x.s === 'idle'), JSON.stringify(empty));
});

test('the boxes no check watches are expected from what they need, else not watched, and never green', () => {
    const dbDown = withStep('db', { state: 'down', ms: null, summary: 'The database did not answer' });
    const kiosk = (status) => [{ key: 'kiosk', status, summary: 'x' }];
    // the database down: all three expected, each saying it was not seen
    const bad = mv.nodes(overview({ state: 'down', steps: dbDown }), kiosk('ok'));
    assert.deepEqual([bad.tree.k, bad.tree.line], ['expected', 'Leaves cannot load']);
    assert.equal(bad.tree.title, 'Expected, not seen: no check watches the tree wall itself, and the database it needs is down.');
    assert.deepEqual([bad.archive.k, bad.archive.line, bad.pledge.line], ['expected', 'Cannot open', 'Pledges cannot load']);
    // the kiosk server down: the tree and the pledgeboard need it, the archive does not
    const kd = mv.nodes(overview(), kiosk('down'));
    assert.deepEqual([kd.tree.s, kd.tree.k, kd.pledge.k, kd.archive.k], ['warn', 'expected', 'expected', 'unknown']);
    assert.match(kd.tree.title, /the kiosk server it needs is down\.$/);
    // both down: both named, nearest first
    const both = mv.nodes(overview({ state: 'down', steps: dbDown }), kiosk('down'));
    assert.match(both.tree.title, /the kiosk server and the database it needs are down\.$/);
    // everything it needs seen working still is not proof: idle, never ok
    const fine = mv.nodes(overview(), kiosk('ok'));
    assert.deepEqual([fine.tree.s, fine.tree.k, fine.tree.line], ['idle', 'unknown', 'Not monitored']);
    assert.equal(fine.tree.title, 'It shows the leaves. No check watches it. What it needs, the kiosk server and the database, are working, but that does not show the tree wall works.');
    // a run too old to trust (state unknown) and a stale kiosk check count as not seen
    const old = mv.nodes(Object.assign(overview({ state: 'unknown', steps: dbDown }), { kioskServer: { stale: true } }), kiosk('down'));
    assert.deepEqual([old.tree.k, old.archive.k, old.pledge.k], ['unknown', 'unknown', 'unknown']);
    assert.match(old.tree.title, /Nothing it needs was seen down/);
    // an open "Kiosk server down" fault with no fresh running check still counts as down
    const open = mv.nodes(Object.assign(overview(), { kioskDown: { id: 7 } }), null);
    assert.deepEqual([open.tree.k, open.archive.k], ['expected', 'unknown']);
    // but a fresh check that finds it running again wins over the open fault
    assert.equal(mv.nodes(Object.assign(overview(), { kioskDown: { id: 7 } }), kiosk('ok')).tree.k, 'unknown');
});

test('the five steps at the top: one card each, in the order a visitor meets them', () => {
    const all = (o, more) => mv.cards(o, { now: NOW, ...more });
    const fine = overview({ steps: withStep('questions', { detail: { count: 8 } }) });
    assert.deepEqual(all(fine).map((c) => [c.key, c.name, c.s, c.text]), [['start', 'Start screen', 'ok', 'Opens'], ['questions', 'Questions', 'ok', '8 questions load'],
        ['save', 'Sign off', 'ok', 'Test saved'], ['db', 'Saving', 'ok', 'Database answers'], ['mail', 'Email', 'ok', 'Ready to send']]);
    // a failed step is red with its short words, the check's own sentence is behind it, and what needs it was not tried
    const steps = withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }).map((s) => (s.key === 'questions' || s.key === 'save' ? Object.assign(s, { state: 'skipped', ms: null, summary: 'Not checked: needs the database' }) : s));
    const down = overview({ state: 'down', steps });
    assert.deepEqual(all(down).map((c) => c.s), ['ok', 'idle', 'idle', 'fail', 'ok']);
    assert.deepEqual([card(down, 'db'), card(down, 'save')], [['fail', 'No answer', 'connect ECONNREFUSED'], ['idle', 'Not tried', 'Not checked: needs the database']]);
    // a step that needs a look, and mail that nobody set up yet
    assert.deepEqual(card(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: Cannot log in to the mail server' }) }), 'mail'), ['warn', 'Login fails', 'Not ready: Cannot log in to the mail server']);
    assert.deepEqual(card(overview({ steps: withStep('mail', { state: 'unknown', ms: null, summary: 'Mail is not set up' }) }), 'mail'), ['idle', 'Not set up', 'Mail is not set up']);
    // the number of questions comes from the check. Without one the card only says that they load
    for (const [detail, said] of [[{ count: 1 }, '1 question loads'], [{ count: 0 }, 'Load'], [{}, 'Load'], [null, 'Load'], [{ count: 'x' }, 'Load']]) {
        assert.equal(card(overview({ steps: withStep('questions', { detail }) }), 'questions')[1], said, JSON.stringify(detail));
    }
    assert.equal(mv.msText(1500), '1.50 s');
});

test('a step is never green without a new answer about it', () => {
    const grey = (cards) => cards.every((c) => c.s === 'idle') && [...new Set(cards.map((c) => c.text))].join();
    assert.equal(grey(mv.cards(null, { now: NOW })), 'Not known');
    assert.equal(grey(mv.cards(overview(), { now: NOW, failed: true })), 'Not known');
    assert.equal(grey(mv.cards({ ...overview(), lastRun: null }, { now: NOW })), 'Not checked yet');
    assert.equal(grey(mv.cards(overview({ state: 'unknown' }), { now: NOW })), 'Not checked lately');
    assert.equal(grey(mv.cards(overview({ steps: [] }), { now: NOW })), 'Not checked');
    // the page read its last answer more than 3 minutes ago, or its clock was set back by more than that
    for (const ago of [180001, -180001]) assert.equal(grey(mv.cards(overview(), { now: NOW, readAt: NOW - ago })), 'Not known', String(ago));
    assert.equal(mv.cards(overview(), { now: NOW, readAt: NOW - 180000 })[0].s, 'ok');
});

test('an open incident raises the colour of its step and never lowers it', () => {
    const slow = { s: 'warn', text: 'Slow: 1.24 s', title: 'Database slow' }, save = (o, fault, more) => mv.cards(o, { now: NOW, faults: { db: fault }, ...more }).find((c) => c.key === 'db');
    assert.deepEqual([save(overview(), slow).s, save(overview(), slow).text, save(overview(), slow).name], ['warn', 'Slow: 1.24 s', 'Saving']);
    const failed = overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }) });
    assert.equal(save(failed, slow).text, 'No answer', 'the failed check stays');
    assert.equal(save(overview({ steps: withStep('db', { state: 'warn', summary: 'x' }) }), { ...slow, s: 'fail', text: 'Fault open' }).s, 'fail');
    // an answer that is too old says nothing, an open incident in it included
    assert.equal(save(overview(), slow, { failed: true }).s, 'idle');
});

test('a kiosk server that is down is a fault even when the visitor path passes', () => {
    const down = { id: 7, since: new Date(NOW - 600000).toISOString() };
    const withKiosk = (o) => Object.assign(o, { kioskDown: down });

    // the bare mark of the status route, as the header dot reads it on any page
    const bare = mv.verdict(withKiosk(overview()), { now: NOW });
    assert.equal(bare.s, 'fault');
    assert.equal(bare.base, 'fault');
    assert.equal(bare.text, 'Visitors can sign off, but the kiosk server does not answer.');
    assert.equal(bare.dot, 'Fault: kiosk server');
    assert.equal(bare.incidentId, 7);
    assert.match(bare.sub, /^The wall screen/);

    // the page knows where the fix stands
    const waiting = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'The fix "Start the kiosk server" waits for a System Admin to approve it.', pill: '', fixing: false } });
    assert.equal(waiting.s, 'fault');
    assert.equal(waiting.pill, 'Fault found');
    assert.equal(waiting.sub, 'The fix "Start the kiosk server" waits for a System Admin to approve it.');
    const fixing = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'The fix "Start the kiosk server" is running by itself, about 30 seconds.', pill: 'Fixing by itself', fixing: true } });
    assert.equal(fixing.s, 'fixing');
    assert.equal(fixing.base, 'fixing');
    assert.equal(fixing.pill, 'Fixing by itself');
    assert.equal(fixing.text, 'Visitors can sign off, but the kiosk server does not answer.');
    // the checks after the fix passed: the server is back while the incident waits for the health checks to close it
    const back = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'The fix "Start the kiosk server" worked: the kiosk server answers and serves the wall page and its data (checked 3 times). Proof: level 3 of 5, no test sign off was tried after it.', pill: 'Fixed', fixing: true, head: 'back' } });
    assert.equal(back.s, 'fixing');
    assert.equal(back.pill, 'Fixed');
    assert.equal(back.text, 'Visitors can sign off, and the kiosk server is back up.');
    assert.equal(back.sub, 'The fix "Start the kiosk server" worked: the kiosk server answers and serves the wall page and its data (checked 3 times). Proof: level 3 of 5, no test sign off was tried after it.');
    // the server answers again but the wall page does not load from it, so the headline does not say that it does not answer
    const wall = mv.verdict(withKiosk(overview()), { now: NOW, kiosk: { id: 7, sub: 'Start the kiosk server started and the kiosk server answers, but the wall page or its data does not load from it. This one needs a person.', pill: '', fixing: false, head: 'wall' } });
    assert.equal(wall.s, 'fault');
    assert.equal(wall.text, 'Visitors can sign off, but the wall page does not load from the kiosk server.');
    assert.match(wall.sub, /^Start the kiosk server started/);

    // once the page has read the incidents, its answer wins over the mark of the status
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, kiosk: null }).s, 'ok');
    assert.equal(mv.verdict(overview(), { now: NOW, kiosk: undefined }).s, 'ok');

    // a check going on never covers it
    assert.equal(mv.verdict(withKiosk(overview({ checking: true })), { now: NOW }).s, 'fault');
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, checking: true }).s, 'fault');

    // only a path that passed says that visitors can sign off
    const closed = mv.verdict(withKiosk(overview({ steps: closedSteps(null) })), { now: NOW });
    assert.equal(closed.s, 'fault');
    assert.equal(closed.text, 'The kiosk is closed, and the kiosk server does not answer.');
    assert.doesNotMatch(closed.sub, /sign off/);
    const warned = mv.verdict(withKiosk(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: login failed' }) })), { now: NOW });
    assert.equal(warned.s, 'fault');
    assert.equal(warned.text, 'Visitors can sign off, but the kiosk server does not answer.', 'the mail is not needed for a sign off');
    // a form without questions stops visitors, so it stands first, and its own step keeps the button
    const empty = mv.verdict(withKiosk(overview({ state: 'warn', steps: withStep('questions', { state: 'warn', summary: 'No questions' }) })), { now: NOW });
    assert.deepEqual([empty.s, empty.step, empty.incidentId, empty.text], ['fault', 'questions', undefined, 'Visitors may not be able to sign off: the feedback form has no questions to show, and the kiosk server does not answer.']);

    // a failed step of the path comes first
    const dbDown = mv.verdict(withKiosk(overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }) })), { now: NOW });
    assert.equal(dbDown.s, 'fault');
    assert.equal(dbDown.text, 'Visitors may not be able to sign off: the database does not answer.');

    // a path that was not checked yet still shows the open incident, without saying that visitors can sign off
    const unchecked = mv.verdict(withKiosk(overview({ state: 'unknown', note: 'The visitor path check is not running', run: false })), { now: NOW });
    assert.equal(unchecked.s, 'fault');
    assert.equal(unchecked.text, mv.KIOSK_DOWN);
    assert.equal(unchecked.dot, 'Fault: kiosk server');
    assert.match(unchecked.sub, /^It is not known if visitors can sign off\. The wall screen/);

    // a page that could not reach the server knows nothing, and says so
    assert.equal(mv.verdict(withKiosk(overview()), { now: NOW, failed: true }).s, 'off');
    assert.equal(mv.verdict(null, { now: NOW, kiosk: { id: 7 } }).s, 'off');
});

// the kiosk server's own state as the status route sends it: the newest kiosk health check and whether the kiosk is open
// (its check ran 4 minutes ago, the visitor path check 2 minutes ago, so the band's time shows which one it names)
const withServer = (o, answers, open, more) => Object.assign(o, { kioskServer: { answers, open, checkedAt: new Date(NOW - 4 * 60000).toISOString(), stale: false } }, more);
const quiet = { id: 9, by: 'systemadmin', at: new Date(NOW - 600000).toISOString() };
const openDown = { id: 7, since: new Date(NOW - 600000).toISOString() };

test('a kiosk server that does not answer is named even with no open incident: every row of the table', () => {
    // 1. open, the alarm opened an incident: a fault, as before
    const r1 = mv.verdict(withServer(overview(), false, true, { kioskDown: openDown }), { now: NOW });
    assert.equal(r1.s, 'fault');
    assert.equal(r1.text, 'Visitors can sign off, but the kiosk server does not answer.');
    // 2. open, the incident was marked as a false alarm, still down
    const r2 = mv.verdict(withServer(overview(), false, true, { kioskQuiet: quiet }), { now: NOW });
    assert.deepEqual([r2.s, r2.pill, r2.text, r2.dot], ['warn', 'Needs a look', 'Visitors can sign off, but the kiosk server is not answering.', 'Needs a look: kiosk server']);
    assert.equal(r2.sub, 'systemadmin marked it as a false alarm, so no incident opens. Checked 4 min ago.');
    assert.match(mv.verdict(withServer(overview(), false, true, { kioskQuiet: { id: 9, by: null, at: null } }), { now: NOW }).sub, /^It was marked as a false alarm, so no incident opens\./);
    // 3. open, no incident yet: the band says so, and names anomaly detection when it is off
    const r3 = mv.verdict(withServer(overview(), false, true), { now: NOW });
    assert.deepEqual([r3.s, r3.pill, r3.text], ['warn', 'Needs a look', 'Visitors can sign off, but the kiosk server is not answering.']);
    assert.match(r3.sub, /^No incident is open for it\. Checked /);
    assert.match(mv.verdict(withServer(overview({ alarms: 'detection-off' }), false, true), { now: NOW }).sub, /^Anomaly detection is off, so no incident opens\./);
    // the path alarm is not the alarm of the kiosk server, so its switch is not named as the reason
    assert.doesNotMatch(mv.verdict(withServer(overview({ alarms: 'detector-off' }), false, true), { now: NOW }).sub, /Visitor path check alarm/);
    // 4. closed by a policy with the alarm muted: still closed on purpose, with one line about the kiosk server
    const r4 = mv.verdict(withServer(overview({ steps: closedSteps(null) }), false, false), { now: NOW });
    assert.deepEqual([r4.s, r4.pill], ['meant', 'Closed']);
    assert.equal(r4.note, 'The kiosk server is not running now.');
    assert.match(r4.sub, /^The kiosk server is not running now\. Visitors see the closed screen\./);
    // 5 and 6. closed with an open incident (quiet hours off, or Close kiosk in Manual mode): a fault, as before
    const r5 = mv.verdict(withServer(overview({ steps: closedSteps(null) }), false, false, { kioskDown: openDown }), { now: NOW });
    assert.equal(r5.s, 'fault');
    assert.equal(r5.text, 'The kiosk is closed, and the kiosk server does not answer.');
    // the Kiosk server box is red in every row
    const health = [{ key: 'kiosk', status: 'down', summary: 'No answer on port 3003' }];
    assert.equal(mv.nodes(withServer(overview(), false, true, { kioskQuiet: quiet }), health, NOW).kiosk.line, 'Not running');
    assert.equal(mv.nodes(withServer(overview({ steps: closedSteps(null) }), false, false), health, NOW).kiosk.line, 'Not running');
    assert.equal(mv.nodes(withServer(overview(), false, true, { kioskDown: openDown }), [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Fault open');
});

test('when the kiosk server answers nothing changes, and an old false alarm mark adds no note', () => {
    for (const answers of [true, null]) {
        const v = mv.verdict(withServer(overview(), answers, true, { kioskQuiet: quiet }), { now: NOW });
        assert.deepEqual([v.s, v.pill, v.note], ['ok', 'Ready', undefined], 'answers ' + answers);
        assert.doesNotMatch(v.sub, /kiosk server/, 'answers ' + answers);
        const closed = mv.verdict(withServer(overview({ steps: closedSteps(null) }), answers, false, { kioskQuiet: quiet }), { now: NOW });
        assert.deepEqual([closed.s, closed.note], ['meant', undefined], 'closed, answers ' + answers);
        assert.doesNotMatch(closed.sub, /kiosk server/, 'closed, answers ' + answers);
    }
    // a status without the field (an older server) reads the same
    const old = mv.verdict(Object.assign(overview(), { kioskQuiet: quiet }), { now: NOW });
    assert.deepEqual([old.s, old.note], ['ok', undefined]);
    assert.doesNotMatch(old.sub, /still down/);
});

test('a kiosk server check too old to show the server now is said with its age, and never reads as a pass or a fault', () => {
    const stale = (o, at) => Object.assign(o, { kioskServer: { answers: null, open: true, checkedAt: at, stale: true } });
    const v = mv.verdict(stale(overview(), new Date(NOW - 25 * 60000).toISOString()), { now: NOW });
    assert.deepEqual([v.s, v.pill], ['ok', 'Ready'], 'the visitor path still passed, so the pill stays');
    assert.match(v.sub, / The kiosk server was last checked 25 min ago, so its state now is not known\.$/);
    const noTime = mv.verdict(stale(overview(), null), { now: NOW });
    assert.match(noTime.sub, / The kiosk server has not been checked recently, so its state now is not known\.$/);
    const closed = mv.verdict(stale(overview({ steps: closedSteps(null) }), new Date(NOW - 3 * 3600000).toISOString()), { now: NOW });
    assert.equal(closed.s, 'meant');
    assert.match(closed.sub, /The kiosk server was last checked at /);
    // an open incident or a failed page says its own thing
    assert.doesNotMatch(mv.verdict(stale(overview(), null), { now: NOW, kiosk: { id: 7 } }).sub, /not known/);
    assert.equal(mv.verdict(stale(overview(), null), { now: NOW, failed: true }).s, 'off');
    assert.doesNotMatch(mv.verdict(stale(overview(), null), { now: NOW, failed: true }).sub, /kiosk server/);
    // a fresh check adds nothing
    assert.doesNotMatch(mv.verdict(withServer(overview(), true, true), { now: NOW }).sub, /kiosk server/);
});

test('only a passed path says that visitors can still sign off, and a path fault or warning keeps its own words', () => {
    const unchecked = mv.verdict(withServer(overview({ state: 'unknown', note: 'The visitor path check is not running', run: false }), false, true), { now: NOW });
    assert.equal(unchecked.s, 'warn');
    assert.equal(unchecked.text, 'The kiosk server is not answering.');
    assert.match(unchecked.sub, /^It is not known if visitors can sign off\. No incident/);
    const dbDown = mv.verdict(withServer(overview({ state: 'down', steps: withStep('db', { state: 'down', ms: null, summary: 'connect ECONNREFUSED' }) }), false, true), { now: NOW });
    assert.deepEqual([dbDown.s, dbDown.text], ['fault', 'Visitors may not be able to sign off: the database does not answer.']);
    const mail = mv.verdict(withServer(overview({ state: 'warn', steps: withStep('mail', { state: 'warn', summary: 'Not ready: Cannot log in to the mail server' }) }), false, true), { now: NOW });
    assert.equal(mail.text, 'Visitors can sign off, but emails may not be sent: the mail login fails.');
    assert.equal(mv.verdict(withServer(overview(), false, true), { now: NOW, failed: true }).s, 'off');
    // a check going on never covers it; a closed kiosk keeps its line for the page
    assert.equal(mv.verdict(withServer(overview(), false, true), { now: NOW, checking: true }).s, 'warn');
    const busy = mv.verdict(withServer(overview({ steps: closedSteps(null) }), false, false), { now: NOW, checking: true });
    assert.deepEqual([busy.s, busy.base, busy.note], ['checking', 'meant', 'The kiosk server is not running now.']);
    // once the page has read the incidents, its answer wins over the bare mark of the status
    assert.equal(mv.verdict(withServer(overview(), false, true, { kioskDown: openDown }), { now: NOW, kiosk: null }).s, 'warn');
});

test('the Kiosk server box follows the kiosk server check, like the Live twin, while the start screen loads', () => {
    const down = [{ key: 'kiosk', status: 'down', summary: 'No answer on port 3003' }];
    assert.deepEqual(mv.nodes(overview(), down, NOW).kiosk, { s: 'fail', line: 'Not running', title: 'No answer on port 3003' });
    // closed by Operating Hours does not hide a kiosk server that is down
    assert.equal(mv.nodes(overview({ steps: closedSteps(null) }), down, NOW).kiosk.line, 'Not running');
    // an open "Kiosk server down" fault turns it red too, with the twin's words
    const open = Object.assign(overview(), { kioskDown: { id: 7, since: new Date(NOW - 600000).toISOString() } });
    assert.equal(mv.nodes(open, [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Fault open');
    // a start screen that fails is a fault of the admin server; the Kiosk box keeps its own check's words
    const failed = overview({ state: 'down', steps: withStep('start', { state: 'down', ms: null, summary: 'The start screen answered 500' }) });
    const n = mv.nodes(failed, down, NOW);
    assert.deepEqual(n.kiosk, { s: 'fail', line: 'Not running', title: 'No answer on port 3003' });
    assert.deepEqual(n.admin, { s: 'fail', line: 'No answer', title: 'The start screen answered 500' });
    // a running kiosk server that is open says so
    assert.equal(mv.nodes(overview(), [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Open now');
});

test('one table says which box each step belongs to', () => {
    assert.deepEqual(Object.assign({}, mv.PART), { start: 'admin', db: 'database', questions: 'database', save: 'database', mail: 'email' });
    assert.deepEqual(Object.keys(mv.PART), Object.keys(mv.STEP));
    assert.deepEqual(mv.stepsFor('admin'), ['start']);
    assert.deepEqual(mv.stepsFor('database'), ['db', 'questions', 'save']);
    assert.deepEqual(mv.stepsFor('email'), ['mail']);
    assert.deepEqual(mv.stepsFor('kiosk'), []);
});

test('the incident panel sends each step to the same box as the table', () => {
    // the panel script binds itself to the page only when the page parts are there, so it loads here with none
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
    const ctx = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: globalThis.maintenanceDependencies });
    vm.runInContext(`${SCRIPT}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    const { miPartOf } = vm.runInContext(`${read('maintenanceIncidents.js')}\n({ miPartOf });`, ctx, { filename: 'maintenanceIncidents.js' });
    assert.equal(miPartOf({ detector: 'path', kind: 'fault', subject: 'start' }), 'admin');
    for (const key of ['start', 'db', 'questions', 'save', 'mail']) assert.equal(miPartOf({ detector: 'path', kind: 'fault', subject: key }), ctx.maintenanceVerdict.PART[key], key);
    assert.equal(miPartOf({ detector: 'services', kind: 'down', subject: 'database' }), 'database');
    assert.equal(miPartOf({ detector: 'services', kind: 'down', subject: 'email' }), 'email');
    assert.equal(miPartOf({ detector: 'services', kind: 'down', subject: 'kiosk' }), 'kiosk');
    assert.equal(miPartOf({ detector: 'services', kind: 'restarted', subject: 'server' }), 'admin');
});

test('an open questions incident sits at the Database box but never shows the database down', () => {
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
    // incidentText comes from incidents.js, which the page loads first
    const ctx = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: globalThis.maintenanceDependencies, incidentText: String });
    vm.runInContext(`${SCRIPT}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    const { miPartOf, miPartDown, mtIncidentTones } = vm.runInContext(`${read('maintenanceIncidents.js')}\n({ miPartOf, miPartDown, mtIncidentTones });`, ctx, { filename: 'maintenanceIncidents.js' });
    const questions = { detector: 'path', kind: 'fault', subject: 'questions', severity: 'critical', title: 'Feedback questions not loading' };
    const db = { detector: 'path', kind: 'fault', subject: 'db', severity: 'critical', title: 'Feedback cannot be saved' };
    assert.equal(miPartOf(questions), 'database');
    assert.equal(miPartDown(questions), null);
    assert.equal(miPartDown({ detector: 'path', kind: 'fault', subject: 'save' }), null);
    assert.equal(miPartDown(db), 'database');
    assert.equal(miPartDown({ detector: 'services', kind: 'down', subject: 'database' }), 'database');
    // the step passes again while the incident is still open: amber, not red
    const nodes = { database: { s: 'ok', line: 'Running', title: '' } };
    mtIncidentTones(nodes, [questions]);
    assert.deepEqual([nodes.database.s, nodes.database.line], ['warn', 'Fault open']);
    const real = { database: { s: 'ok', line: 'Running', title: '' } };
    mtIncidentTones(real, [db]);
    assert.equal(real.database.s, 'fail');
});

test('a failed step 1 turns the Admin server box red and leaves the Kiosk server box as its own check says', () => {
    const health = (server = 'ok', kiosk = 'ok') => [
        { key: 'server', status: server, summary: 'CPU 12%, memory 40%' },
        { key: 'kiosk', status: kiosk, summary: kiosk === 'down' ? 'No answer on port 3003' : 'Answers on port 3003' }
    ];
    const startDown = overview({ state: 'down', steps: withStep('start', { state: 'down', ms: null, summary: 'The start screen did not answer: timeout' }) });
    let n = mv.nodes(startDown, health(), NOW);
    assert.deepEqual(n.admin, { s: 'fail', line: 'No answer', title: 'The start screen did not answer: timeout' });
    assert.deepEqual([n.kiosk.s, n.kiosk.line], ['ok', 'Running']);
    n = mv.nodes(overview({ state: 'warn', steps: withStep('start', { state: 'warn', summary: 'The certificate failed' }) }), health(), NOW);
    assert.deepEqual([n.admin.s, n.admin.line], ['warn', 'Certificate failed']);
    assert.equal(n.kiosk.s, 'ok');
    // the box is the worse of the CPU and memory check and step 1
    assert.equal(mv.nodes(overview(), health('down'), NOW).admin.s, 'fail');
    assert.equal(mv.nodes(overview({ state: 'warn', steps: withStep('start', { state: 'warn', summary: 'x' }) }), health('down'), NOW).admin.s, 'fail');
    const busy = mv.nodes(startDown, health('warn'), NOW).admin;
    assert.deepEqual([busy.s, busy.line], ['fail', 'No answer']);
    // a kiosk server that is down turns only its own box red
    n = mv.nodes(overview(), health('ok', 'down'), NOW);
    assert.deepEqual(n.kiosk, { s: 'fail', line: 'Not running', title: 'No answer on port 3003' });
    assert.equal(n.admin.s, 'ok');
});

test('the Admin server box says Answering when step 1 passed, with the CPU and memory on hover', () => {
    assert.deepEqual(mv.nodes(overview(), [{ key: 'server', status: 'ok', summary: 'CPU 12%, memory 40%' }], NOW).admin, { s: 'ok', line: 'Answering', title: 'CPU 12%, memory 40%' });
    assert.deepEqual(mv.nodes(overview(), [], NOW).admin, { s: 'ok', line: 'Answering', title: '' });
    // a busy PC keeps its own word, so the amber box says why
    assert.equal(mv.nodes(overview(), [{ key: 'server', status: 'warn', summary: 'CPU 97%, memory 40%' }], NOW).admin.line, 'Needs a look');
    // nothing walked yet: the CPU and memory check alone
    assert.equal(mv.nodes(overview({ run: false }), [{ key: 'server', status: 'ok', summary: 'CPU 12%, memory 40%' }], NOW).admin.line, 'Running');
});

test('the closed line stays on the Kiosk server box, under its own check and its own incident', () => {
    const closed = () => overview({ steps: closedSteps(new Date(NOW + 2 * 3600000).toISOString()) });
    const k = mv.nodes(closed(), [{ key: 'kiosk', status: 'ok' }], NOW).kiosk;
    assert.equal(k.s, 'closed');
    assert.match(k.line, /^Opens \d/);
    assert.equal(mv.nodes(closed(), [{ key: 'kiosk', status: 'down', summary: 'No answer on port 3003' }], NOW).kiosk.line, 'Not running');
    assert.equal(mv.nodes(Object.assign(closed(), { kioskDown: openDown }), [{ key: 'kiosk', status: 'ok' }], NOW).kiosk.line, 'Fault open');
    // the closed screen loaded, so the admin server answered
    assert.equal(mv.nodes(closed(), [{ key: 'kiosk', status: 'ok' }], NOW).admin.line, 'Answering');
});

test('after a kiosk fix: the words name what was checked and the level of 5 it reached', () => {
    const checked = { state: 'verified', action: true, service: true, wall: true, rounds: 3, wanted: 3 };
    const signedOff = { ...checked, level: 4, path: { ok: true, reason: null } };
    assert.equal(mv.fixLevel(signedOff), 4);
    assert.equal(mv.fixProof(signedOff), 'the kiosk server answers and serves the wall page and its data (checked 3 times), and a test sign off was saved and undone. Proof: level 4 of 5, a real wall screen showing the tree is not checked from this PC.');
    const noSignOff = { ...checked, level: 3, path: { ok: false, reason: 'Saving a sign off: A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT.' } };
    assert.equal(mv.fixLevel(noSignOff), 3);
    assert.equal(mv.fixProof(noSignOff), 'the kiosk server answers and serves the wall page and its data (checked 3 times). Proof: level 3 of 5, level 4 was not reached (Saving a sign off: A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT).');
    // a record from before the levels, with no path check
    assert.equal(mv.fixLevel(checked), 3);
    assert.equal(mv.fixProof({ ...checked, rounds: 1 }), 'the kiosk server answers and serves the wall page and its data (checked 1 time). Proof: level 3 of 5, no test sign off was tried after it.');
    // level 4 is only believed with the passed sign off behind it, and never without the wall
    assert.equal(mv.fixLevel({ ...checked, level: 4, path: { ok: false, reason: 'x' } }), 3);
    assert.equal(mv.fixLevel({ ...checked, level: 4 }), 3);
    assert.equal(mv.fixLevel({ action: true, service: true, wall: false, level: 4, path: { ok: true } }), 2);
    assert.equal(mv.fixLevel({ action: true }), 1);
    assert.equal(mv.fixLevel(null), 0);
    for (const c of [signedOff, noSignOff, checked]) {
        assert.doesNotMatch(mv.fixProof(c), /wall screen loads|loads again/, 'no claim that a screen was seen');
    }
});

test('the incident file names the level the checks after a fix reached, in its header line and under "How it ended"', () => {
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
    const ctx = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: globalThis.maintenanceDependencies });
    vm.runInContext(`${SCRIPT}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    // the page's own escaper, from analysis.js
    const escaper = read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0];
    vm.runInContext(escaper, ctx, { filename: 'analysis.js' });
    const { miFixResult, miFileFixProof } = vm.runInContext(`${read('maintenanceIncidents.js')}\n({ miFixResult, miFileFixProof });`, ctx, { filename: 'maintenanceIncidents.js' });
    const check = (extra) => ({ state: 'verified', action: true, service: true, wall: true, rounds: 3, wanted: 3, ...extra });
    const inc = (c) => ({ fix: { label: 'Start the kiosk server', state: 'started' }, fixRun: { at: '2026-12-16T02:00:00Z', ok: true, automatic: true, check: c } });
    assert.equal(miFixResult(inc(check({ level: 4, path: { ok: true, reason: null } })), null), 'Fix ran: Start the kiosk server, ran by itself (its checks passed, level 4 of 5)');
    assert.equal(miFixResult(inc(check({ level: 3, path: { ok: false, reason: 'No answer from the visitor path check in 45 s' } })), null), 'Fix ran: Start the kiosk server, ran by itself (its checks passed, level 3 of 5)');
    const started = (c) => ({ state: 'started', check: c });
    assert.equal(miFileFixProof(started(check({ level: 4, path: { ok: true, reason: null } }))),
        '<h5>Proof from the checks after the fix</h5><p>The kiosk server answers and serves the wall page and its data (checked 3 times), and a test sign off was saved and undone. Proof: level 4 of 5, a real wall screen showing the tree is not checked from this PC.</p>');
    // the reason comes from the server, so it is escaped
    assert.match(miFileFixProof(started(check({ level: 3, path: { ok: false, reason: 'Saving a sign off: <b>x</b>' } }))), /level 3 of 5, level 4 was not reached \(Saving a sign off: &lt;b&gt;x&lt;\/b&gt;\)/);
    assert.equal(miFileFixProof(started({ state: 'not-verified', action: true, service: true, wall: false })), '', 'no proof line for checks that failed');
    assert.equal(miFileFixProof(null), '');
});
// <Jun Kai end>
