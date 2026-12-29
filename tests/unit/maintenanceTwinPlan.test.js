// Owner: Role 3, Jun Kai.
// Unit tests for what the live twin view of the Maintenance page shows (frontend/admin/js/maintenanceTwinPlan.js). The
// model is built from the same boxes as the flat map, so maintenanceVerdict.js runs here too. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
// the page loads the one table of parts and steps before these scripts (admin.html)
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${read('maintenanceVerdict.js')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });
const plan = vm.runInThisContext(`${read('maintenanceTwinPlan.js')}\nmaintenanceTwinPlan;`, { filename: 'maintenanceTwinPlan.js' });

const NOW = Date.parse('2026-12-05T06:00:00Z');
const PARTS = ['t1', 't2', 't3', 'admin', 'kiosk', 'db', 'ai', 'archive', 'email', 'pledge', 'tree'];
const okSteps = () => [
    { key: 'start', label: 'Start screen', state: 'ok', ms: 120, summary: 'The start screen loads', detail: { open: true, opensAt: null } },
    { key: 'db', label: 'Database', state: 'ok', ms: 30, summary: 'Saved and read back a test row' },
    { key: 'questions', label: 'Questions', state: 'ok', ms: 50, summary: '8 questions load' },
    { key: 'mail', label: 'Mail', state: 'ok', ms: null, summary: 'Ready to send' }
];
const withStep = (key, change) => okSteps().map((s) => (s.key === key ? Object.assign(s, change) : s));
function overview({ steps = okSteps(), kioskDown = null } = {}) {
    return {
        state: 'ok', note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, kioskDown, kioskQuiet: null,
        lastRun: { at: new Date(NOW - 2 * 60000).toISOString(), trigger: 'timer', state: 'ok', steps }
    };
}
const tablet = (name, online, extra = {}) => Object.assign({ device_id: 'dev' + name, label: null, name, online, seconds_ago: online ? 20 : 400, battery_level: null, charging: null }, extra);
function checks({ server = 'ok', ollama = 'ok', kiosk = 'ok', devices = [tablet('Tablet A', true), tablet('Tablet B', true)] } = {}) {
    const list = [
        { key: 'server', status: server, summary: '' },
        { key: 'ollama', status: ollama, summary: '' },
        { key: 'disk', status: 'ok', summary: '' },
        { key: 'tablets', status: devices.some((d) => d.online) ? 'ok' : devices.length ? 'warn' : 'unknown', summary: '', detail: { devices } }
    ];
    if (kiosk) list.push({ key: 'kiosk', status: kiosk, summary: '' });
    return list;
}
// a wall screen that last asked for the leaves this long ago
const screen = (agoMs) => ({ watching_since: new Date(NOW - agoMs - 60000).toISOString(), last_load_at: new Date(NOW - agoMs).toISOString() });
// the model the page would build: the same boxes and chips as the flat map, optionally coloured by an open incident
function build({ o = overview(), health = checks(), walls = { '2d': null, '3d': screen(20000) }, display = '3d', wallsLoaded = true, failed = false, tone = null } = {}) {
    const seen = failed ? null : o;
    const nodes = mv.nodes(seen, health, NOW);
    if (tone) tone(nodes);
    return plan.model({ o: seen, nodes, chips: mv.chips(seen), health, walls, display, wallsLoaded, now: NOW, failed });
}

test('a healthy kiosk is green where something reports and graphite where nothing does', () => {
    const { parts, cut } = build();
    assert.equal(cut, false);
    // step 1 passed, so the admin server answered
    assert.deepEqual(parts.admin, { s: 'ok', sub: 'Answering' });
    assert.deepEqual(parts.kiosk, { s: 'ok', sub: 'Running' });
    assert.equal(parts.db.s, 'ok');
    assert.equal(parts.db.em, 'MySQL');
    assert.equal(parts.ai.s, 'ok');
    assert.equal(parts.email.s, 'ok');
    assert.deepEqual(parts.tree, { s: 'ok', em: '/3dTree', sub: 'Screen open' });
    // nothing reports from the archive and the pledgeboard, so they stay graphite with the map's own words
    assert.equal(parts.archive.s, 'off');
    assert.equal(parts.pledge.s, 'off');
    assert.equal(parts.pledge.sub, mv.nodes(overview(), checks(), NOW).pledge.line);
    assert.deepEqual([parts.t1.s, parts.t2.s, parts.t3.hidden], ['ok', 'ok', true]);
});

test('every part always has a known state and text, even with nothing loaded', () => {
    const shapes = [
        plan.model(),
        plan.model({ nodes: null, chips: null, health: 'broken', walls: 'broken' }),
        build({ failed: true }),
        build({ health: null, wallsLoaded: false }),
        build({ health: [], walls: null, display: '' })
    ];
    for (const m of shapes) {
        for (const id of PARTS) {
            assert.ok(['ok', 'warn', 'bad', 'off'].includes(m.parts[id].s), id + ' has a known state');
            assert.equal(typeof m.parts[id].sub, 'string', id + ' has a text');
        }
        assert.equal(typeof m.cut, 'boolean');
    }
});

test('step 1 failing shows on the admin server, because the tablets ask it for the start screen', () => {
    const down = build({ o: overview({ steps: withStep('start', { state: 'down', ms: null, summary: 'No answer from the start screen' }) }) });
    assert.deepEqual(down.parts.admin, { s: 'bad', sub: 'Start screen: No answer' });
    assert.equal(down.parts.kiosk.s, 'ok');
    assert.equal(down.cut, false);
    const look = build({ o: overview({ steps: withStep('start', { state: 'warn', summary: 'The certificate failed' }) }) });
    assert.deepEqual(look.parts.admin, { s: 'warn', sub: 'Start screen: Certificate failed' });
    // a step 1 warning never lowers an admin server that is already in trouble
    const both = build({ o: overview({ steps: withStep('start', { state: 'warn', summary: 'The certificate failed' }) }), health: checks({ server: 'down' }) });
    assert.equal(both.parts.admin.s, 'bad');
});

test('the admin server is not answering when the page cannot read the check', () => {
    // grey, not red: the network of the person who reads can be down while the server is fine
    assert.deepEqual(build({ failed: true }).parts.admin, { s: 'off', sub: 'Not answering' });
});

test('while the server gives no answer the parts keep their names and places, and none says how it is now', () => {
    const devices = [tablet('Tablet A', true, { battery_level: 80 }), tablet('Tablet B', false)];
    // the last answers from before: a start screen that failed, and a kiosk server that was down
    const chips = mv.chips(overview({ steps: withStep('start', { state: 'down', ms: null, summary: 'No answer from the start screen' }) }));
    const nodes = mv.nodes(null, null, NOW);
    for (const id of Object.keys(nodes)) nodes[id].line = 'Not known';
    const silent = (devs, more) => plan.model(Object.assign({ nodes, chips, last: checks({ kiosk: 'down', devices: devs }), walls: { '3d': screen(20000) }, display: '3d', wallsLoaded: true, now: NOW, silent: true, kiosk: 'down' }, more));
    const { parts, cut } = silent(devices);
    assert.deepEqual([parts.t1, parts.t2], [{ s: 'off', title: 'Tablet A', em: '', sub: 'Not known', hidden: false }, { s: 'off', title: 'Tablet B', em: '', sub: 'Not known', hidden: false }]);
    // a stand that never had a tablet stays faded and empty
    assert.deepEqual(parts.t3, { s: 'off', title: 'Tablet 3', em: '', sub: '', hidden: true });
    assert.deepEqual(parts.tree, { s: 'off', em: '/3dTree', sub: 'Not known' });
    for (const id of PARTS) if (id !== 't3') assert.deepEqual([parts[id].s, parts[id].sub], ['off', 'Not known'], id);
    assert.equal(cut, false);
    // the count of the tablets without a stand is as old as the rest
    assert.equal(silent([...devices, tablet('Tablet C', true), tablet('Tablet D', true)]).parts.t3.em, '');
    // a request that failed still shows who does not answer
    assert.deepEqual(silent(devices, { failed: true }).parts.admin, { s: 'off', sub: 'Not answering' });
});

test('while only System Health has no answer its last one names the tablets and says nothing more', () => {
    const last = checks({ kiosk: 'down', devices: [tablet('Tablet A', true), tablet('Tablet B', false)] });
    const model = (o) => plan.model({ o, nodes: mv.nodes(o, null, NOW), chips: mv.chips(o), last, now: NOW }).parts;
    const parts = model(overview());
    assert.deepEqual([parts.t1.title, parts.t1.s, parts.t1.sub, parts.t2.title, parts.t2.sub, parts.t3.hidden], ['Tablet A', 'off', 'Not checked', 'Tablet B', 'Not checked', true]);
    assert.deepEqual([parts.kiosk.s, parts.admin], ['off', { s: 'ok', sub: 'Answering' }]);
    // the hours are known from the path check
    const shut = model(overview({ steps: withStep('start', { detail: { open: false, opensAt: null } }) }));
    assert.deepEqual([shut.t1.title, shut.t1.s, shut.t1.sub], ['Tablet A', 'off', 'Closed now']);
    // a new answer counts and not the last one
    assert.equal(plan.model({ nodes: mv.nodes(null, last, NOW), health: last, last: checks({ devices: [] }), now: NOW }).parts.t1.sub, 'Online');
});

test('the twin admin server always has the state of the map Admin server box, so step 1 is counted once', () => {
    const tone = { ok: 'ok', warn: 'warn', fail: 'bad', idle: 'off' };
    for (const start of ['ok', 'warn', 'down']) {
        for (const server of ['ok', 'warn', 'down']) {
            const o = overview({ steps: withStep('start', { state: start, summary: 'Step 1 said ' + start }) });
            o.state = start === 'ok' ? 'ok' : start;
            const health = checks({ server });
            const nodes = mv.nodes(o, health, NOW);
            assert.equal(build({ o, health }).parts.admin.s, tone[nodes.admin.s], `start ${start}, server ${server}`);
        }
    }
});

test('a kiosk server that is down cuts its rails, and both screens it serves say why', () => {
    const down = build({ health: checks({ kiosk: 'down' }) });
    assert.deepEqual(down.parts.kiosk, { s: 'bad', sub: 'Not running' });
    assert.equal(down.cut, true);
    assert.deepEqual(down.parts.tree, { s: 'warn', em: '/3dTree', sub: 'Kiosk server down' });
    assert.deepEqual(down.parts.pledge, { s: 'warn', sub: 'Kiosk server down' });
    // with no check at all, the open fault is the only sign, so it cuts the rails too
    const blind = build({ o: overview({ kioskDown: { id: 7, since: new Date(NOW - 60000).toISOString() } }), health: checks({ kiosk: null }) });
    assert.deepEqual(blind.parts.kiosk, { s: 'bad', sub: 'Fault open' });
    assert.equal(blind.cut, true);
    // a check that answers without a clear state counts as no answer, so the open fault still cuts the rails
    const unclear = build({ o: overview({ kioskDown: { id: 7, since: new Date(NOW - 60000).toISOString() } }), health: checks({ kiosk: 'unknown' }) });
    assert.deepEqual(unclear.parts.kiosk, { s: 'bad', sub: 'Fault open' });
    assert.equal(unclear.cut, true);
    // never asked yet: graphite, and nothing is cut
    const unknown = build({ health: checks({ kiosk: null }) });
    assert.deepEqual(unknown.parts.kiosk, { s: 'off', sub: 'Not checked' });
    assert.equal(unknown.cut, false);
});

test('a kiosk server that is back keeps its fault open but no longer cuts the screens', () => {
    // the fault closes itself only after the readings stay normal for a while, and the check already found the server
    // running again, so both screens follow their own state, the same as on the map
    const back = build({ o: overview({ kioskDown: { id: 7, since: new Date(NOW - 5 * 60000).toISOString() } }) });
    assert.deepEqual(back.parts.kiosk, { s: 'bad', sub: 'Fault open' });
    assert.equal(back.cut, false);
    assert.deepEqual(back.parts.tree, { s: 'ok', em: '/3dTree', sub: 'Screen open' });
    // no check watches the pledgeboard, so with nothing it needs down it says so instead of claiming it shows the pledges
    assert.deepEqual(back.parts.pledge, { s: 'off', sub: 'Not monitored' });
});

test('the stands show online tablets first in the server order, with the battery only when it is a real reading', () => {
    const devices = [
        tablet('Tablet B', false, { seconds_ago: 400 }),
        tablet('Tablet A', true, { battery_level: 86, charging: 1 }),
        tablet('Tablet C', true, { battery_level: 150 }),
        tablet('<b>Tablet D</b>', true, { battery_level: 40, charging: 0 }),
        tablet(null, false, { label: 'Front desk', seconds_ago: 7200 })
    ];
    const { parts } = build({ health: checks({ devices }) });
    assert.deepEqual(parts.t1, { s: 'ok', title: 'Tablet A', em: '', sub: 'Online · 86% charging', hidden: false });
    assert.deepEqual(parts.t2, { s: 'ok', title: 'Tablet C', em: '', sub: 'Online', hidden: false });
    // a name is passed on as it is: the scene writes it as text, never as HTML
    assert.deepEqual(parts.t3, { s: 'ok', title: '<b>Tablet D</b>', em: '+2 offline', sub: 'Online · 40%', hidden: false });
});

test('the last stand counts the tablets without a stand, the ones still reporting apart from the quiet ones', () => {
    const on = Array.from({ length: 10 }, (_, i) => tablet('On ' + i, true));
    const off = Array.from({ length: 40 }, (_, i) => tablet('Off ' + i, false, { seconds_ago: 90000 }));
    assert.equal(build({ health: checks({ devices: off.concat(on) }) }).parts.t3.em, '+7 more, 40 offline');
    assert.equal(build({ health: checks({ devices: on }) }).parts.t3.em, '+7 more');
    assert.equal(build({ health: checks({ devices: on.slice(0, 3) }) }).parts.t3.em, '');
});

test('a tablet that stopped reporting is amber and says when it was last seen', () => {
    const { parts } = build({ health: checks({ devices: [tablet(null, false, { label: 'Front desk', seconds_ago: 400 })] }) });
    assert.deepEqual(parts.t1, { s: 'warn', title: 'Front desk', em: '', sub: 'Last seen 6 min ago', hidden: false });
    assert.equal(parts.t2.hidden, true);
    assert.equal(parts.t3.hidden, true);
});

test('with no tablet the first stand says so instead of standing empty', () => {
    assert.deepEqual(build({ health: checks({ devices: [] }) }).parts.t1, { s: 'off', title: 'Tablets', em: '', sub: 'No tablet has reported yet', hidden: false });
    assert.equal(build({ health: null }).parts.t1.sub, 'Not checked');
});

test('a closed kiosk turns every stand graphite and says when it opens', () => {
    const later = new Date(NOW + 3600000).toISOString();
    const o = overview({ steps: withStep('start', { detail: { open: false, opensAt: later } }) });
    const line = mv.nodes(o, checks(), NOW).kiosk.line;
    const { parts } = build({ o, health: checks({ devices: [tablet('Tablet A', true), tablet('Tablet B', false)] }) });
    assert.equal(parts.t1.s, 'off');
    assert.equal(parts.t2.s, 'off');
    assert.equal(parts.t1.sub, 'Closed, o' + line.slice(1));
    assert.equal(parts.admin.s, 'ok');
    const never = build({ o: overview({ steps: withStep('start', { detail: { open: false, opensAt: null } }) }) });
    assert.equal(never.parts.t1.sub, 'Closed now');
});

test('the tree wall follows the screen of the tree the walls are set to show', () => {
    assert.equal(plan.WALL_AWAY_MS, require('../../backend/features/trace/wallWatch').AWAY_MS, 'the same time as the recorder');
    const atEdge = build({ walls: { '2d': null, '3d': screen(plan.WALL_AWAY_MS) } });
    assert.equal(atEdge.parts.tree.sub, 'Screen open');
    const gone = build({ walls: { '2d': null, '3d': screen(4 * 60000) } });
    assert.deepEqual(gone.parts.tree, { s: 'off', em: '/3dTree', sub: 'No screen since ' + mv.when(NOW - 4 * 60000, NOW) });
    assert.equal(build({ walls: { '2d': null, '3d': null } }).parts.tree.sub, 'No screen seen yet');
    // set to the 2D tree: a 3D screen does not count
    assert.deepEqual(build({ display: '2d' }).parts.tree, { s: 'off', em: '/tree', sub: 'No screen seen yet' });
    // the setting not known: the wall whose screen asked last
    assert.deepEqual(build({ display: '', walls: { '2d': screen(10 * 60000), '3d': screen(30000) } }).parts.tree, { s: 'ok', em: '/3dTree', sub: 'Screen open' });
    assert.equal(build({ wallsLoaded: false }).parts.tree.sub, 'Checking the wall screens…');
});

test('a database that is down warns on the tree wall even while its screen is open', () => {
    const o = overview({ steps: withStep('db', { state: 'down', ms: null, summary: 'The database did not answer' }) });
    const { parts } = build({ o });
    assert.equal(parts.db.s, 'bad');
    assert.equal(parts.tree.s, 'warn');
    assert.equal(parts.tree.sub, mv.nodes(o, checks(), NOW).tree.line);
});

test('the colour an open incident gives a box on the map carries over', () => {
    const { parts } = build({ tone: (nodes) => Object.assign(nodes.email, { s: 'warn', line: 'Fault open' }) });
    assert.deepEqual(parts.email, { s: 'warn', sub: 'Fault open' });
});

test('how long ago a tablet reported reads in plain units', () => {
    const cases = [[0, '0 s ago'], [89, '89 s ago'], [90, '1 min ago'], [3599, '59 min ago'], [3600, '1 h ago'], [86400, '1 d ago'], [-5, '0 s ago'], ['x', '0 s ago']];
    for (const [secs, text] of cases) assert.equal(plan.ago(secs), text);
});

// one new feedback as the Recent feedback card hands it over: the line, the gate and the save, then how it ended
function item(id, { server = 'main', at = NOW - 2000, line = 1, gate = 0, save = 38, end = { kind: 'ok', saved: true, text: 'Saved · 41 ms' } } = {}) {
    const stage = (name, ms) => ({ ms, text: ms === null ? name : name + ' · ' + ms + ' ms' });
    return { id, server, receivedAt: at, stages: [stage('Line of saves', line), stage('Save gate', gate), stage('Save', save)], end };
}
const dots = (items, busy) => plan.signoffs(items, { now: NOW, busy });

test('a new feedback runs from the server that took it to the database, with no waits on a quiet server', () => {
    const [main] = dots([item(7)]);
    assert.deepEqual(main, {
        id: '7', from: 'admin', slot: 0, delay: 0,
        steps: [{ move: true, ms: 900, text: 'Save · 38 ms', tone: 'go' }],
        end: { at: 'db', tone: 'ok', text: 'Saved · 41 ms' },
        after: []
    });
    assert.equal(dots([item(8, { server: 'kiosk' })])[0].from, 'kiosk');
});

test('a wait is drawn only when it was long enough to matter, slowed down inside its limits', () => {
    const steps = (line, gate, save) => dots([item(1, { line, gate, save })])[0].steps.map((s) => [s.move, s.ms]);
    assert.deepEqual(steps(19, 0, 38), [[true, 900]]);
    assert.deepEqual(steps(20, 0, 38), [[false, 450], [true, 900]]);
    assert.deepEqual(steps(120, 5000, 150), [[false, 960], [false, 2000], [true, 1200]]);
    assert.deepEqual(steps(0, 0, 900), [[true, 2600]]);
});

test('only a save that went through runs to the database', () => {
    const one = (end, save) => dots([item(1, { save, end })])[0];
    const limit = one({ kind: 'person', saved: false, text: 'Daily limit' }, 30);
    assert.deepEqual(limit.steps, [{ move: false, ms: 450, text: 'Save · 30 ms', tone: 'go' }]);
    assert.deepEqual(limit.end, { at: 'server', tone: 'warn', text: 'Daily limit' });
    assert.deepEqual(one({ kind: 'bad', saved: false, text: 'Error' }, null).end, { at: 'server', tone: 'bad', text: 'Error' });
    assert.deepEqual(one({ kind: 'person', saved: null, text: 'Left early' }, 12).steps, []);
    assert.equal(one({ kind: 'ok', saved: true, text: 'Saved' }, null).end.at, 'server');
    assert.deepEqual(one({}, 5).end, { at: 'server', tone: 'off', text: 'Not known' });
});

test('only feedback from the last minute is replayed, at most the newest three, oldest first', () => {
    const list = [item(1, { at: NOW - 61000 }), item(2, { at: NOW - 5000 }), item(3, { at: NOW - 1000 }), item(4, { at: NOW - 3000 }), item(5, { at: NOW - 4000 }), item(6, { at: NaN })];
    const got = dots(list);
    assert.deepEqual(got.map((d) => [d.id, d.slot, d.delay]), [['5', 0, 0], ['4', 1, 400], ['3', 2, 800]]);
    assert.deepEqual(dots([]), []);
    assert.deepEqual(plan.signoffs(null, { now: NOW }), []);
});

test('a new dot takes a free slot first, then the one whose dot started longest ago', () => {
    const slots = (busy, n) => dots([1, 2, 3].slice(0, n).map((id) => item(id)), busy).map((d) => d.slot);
    assert.deepEqual(slots([null, null, null], 3), [0, 1, 2]);
    assert.deepEqual(slots([100, null, 50], 3), [1, 2, 0]);
    assert.deepEqual(slots([100, 300, 200], 1), [0]);
    assert.deepEqual(plan.replay(item(1), { busy: [100, 300, 200] }).map((d) => d.slot), [0]);
    assert.deepEqual(slots(undefined, 2), [0, 1]);
    // a feedback whose dot already shows (a replay) gets no second live dot; the others still get theirs
    const live = plan.signoffs([item(1), item(2)], { now: NOW, busy: [5, null, null], ids: ['2', '', ''] });
    assert.deepEqual(live.map((d) => [d.id, d.slot]), [['1', 1]]);
});

test('a replay from the journey plays one feedback of any age with its real steps and its own first text', () => {
    const old = item(9, { at: NOW - 3 * 24 * 3600000, line: 120, save: 150 });
    assert.deepEqual(dots([old]), []);
    const [one, ...rest] = plan.replay(old, { busy: [5, null, null], label: 'Replay · 7:42:10 pm' });
    assert.deepEqual(rest, []);
    assert.deepEqual(one, {
        id: '9', from: 'admin', slot: 1, delay: 0, label: 'Replay · 7:42:10 pm',
        steps: [{ move: false, ms: 960, text: 'Line of saves · 120 ms', tone: 'go' }, { move: true, ms: 1200, text: 'Save · 150 ms', tone: 'go' }],
        end: { at: 'db', tone: 'ok', text: 'Saved · 41 ms' },
        after: []
    });
    assert.equal(plan.replay(item(2), {})[0].label, '');
    // asked again while its dot still shows: the same slot, even when another slot is free
    assert.equal(plan.replay(item(9), { busy: [5, null, 7], ids: ['4', '', '9'] })[0].slot, 2);
    assert.equal(plan.replay(item(9), { busy: [5, null, 7], ids: ['4', '', '8'] })[0].slot, 1);
    assert.deepEqual(plan.replay(null), []);
    assert.deepEqual(plan.replay({ id: null }), []);
});

test('a saved moment of the playback plays its last three feedback, oldest first, each in its own slot', () => {
    const old = [1, 2, 3, 4].map((id) => item(id, { at: NOW - 2 * 24 * 3600000 + id * 1000 }));
    const plans = plan.past(old.concat({ id: null }), (it) => 'Then · ' + it.id);
    assert.deepEqual(plans.map((p) => [p.id, p.slot, p.delay, p.label]), [['2', 0, 0, 'Then · 2'], ['3', 1, 400, 'Then · 3'], ['4', 2, 800, 'Then · 4']]);
    assert.deepEqual(plans[0].end, plan.replay(old[1])[0].end, 'the same dot as a replay of that feedback');
    assert.equal(plan.past([old[0]], 'Then')[0].label, 'Then');
    assert.deepEqual(plan.past(null), []);
});

// the coloured lines: only real events, each played once
const AT = '2026-12-05T06:00:00.000Z', AT2 = '2026-12-05T06:01:00.000Z';
const dev = (id, online, secs) => ({ device_id: id, online, seconds_ago: secs });
const healthOf = (devices, email = 'ok') => [
    { key: 'database', status: 'ok' }, { key: 'kiosk', status: 'down' }, { key: 'email', status: email },
    { key: 'tablets', status: 'ok', detail: { devices } }
];

test('events: the view opening plays the newest walk, health check and heartbeats once, one after another', () => {
    const r = plan.events(null, { run: { at: AT, steps: okSteps() }, checkedAt: AT, checks: healthOf([dev('a', true, 20), dev('b', false, 900), dev('c', true, 5)]) });
    const kinds = r.list.map((e) => e.kind);
    assert.deepEqual(kinds, ['path', 'health', 'beat', 'beat']);
    assert.deepEqual(r.list[0].steps.map((s) => s.key + ':' + s.tone), ['start:violet', 'db:violet', 'questions:violet', 'mail:violet']);
    // a check that found a part down draws its line red
    assert.deepEqual(r.list[1].legs, [{ path: 'adminDb', tone: 'graphite' }, { path: 'adminKiosk', tone: 'red' }, { path: 'adminEmail', tone: 'graphite' }]);
    // the offline tablet sends no beat; the online ones land on the stands that show them (online first)
    assert.deepEqual(r.list.filter((e) => e.kind === 'beat').map((e) => e.stand), ['t1', 't2']);
    assert.ok(r.list[1].delay > 0 && r.list[2].delay > r.list[1].delay && r.list[3].delay > r.list[2].delay);
    // nothing new: nothing plays again
    assert.deepEqual(plan.events(r.seen, { run: { at: AT, steps: okSteps() }, checkedAt: AT, checks: healthOf([dev('a', true, 20)]) }).list, []);
});

test('events: skipped steps and checks that did not run draw no line', () => {
    const steps = okSteps().map((s) => (s.key === 'mail' ? Object.assign({}, s, { state: 'skipped' }) : s.key === 'db' ? Object.assign({}, s, { state: 'down' }) : s));
    const r = plan.events(null, { run: { at: AT, steps }, checkedAt: AT, checks: healthOf([], 'unknown') });
    assert.deepEqual(r.list[0].steps.map((s) => s.key + ':' + s.tone), ['start:violet', 'db:red', 'questions:violet']);
    assert.deepEqual(r.list[1].legs.map((l) => l.path), ['adminDb', 'adminKiosk']);
    assert.deepEqual(plan.events(null, {}).list, []);
    // a mail account that nobody set up has nothing to watch: no line to Email. A damaged file has no sender either, and is red
    const noMail = healthOf([]).map((c) => (c.key === 'email' ? { key: 'email', status: 'off', summary: 'Mail is not set up', detail: { code: 'not-set-up' } } : c));
    assert.deepEqual(plan.events(null, { checkedAt: AT, checks: noMail }).list[0].legs.map((l) => l.path), ['adminDb', 'adminKiosk']);
    const broken = noMail.map((c) => (c.key === 'email' ? Object.assign({}, c, { status: 'down', detail: { code: 'unreadable' } }) : c));
    assert.deepEqual(plan.events(null, { checkedAt: AT, checks: broken }).list[0].legs.pop(), { path: 'adminEmail', tone: 'red' });
});

test('events: a heartbeat is new only when the report moved on, and plays at its real place in the minute', () => {
    const one = plan.events(null, { checkedAt: AT, checks: healthOf([dev('a', true, 20)]) });
    // a minute later the tablet reported 50 s ago: 10 s after the last check, so it plays 10 s into the next minute
    const two = plan.events(one.seen, { checkedAt: AT2, checks: healthOf([dev('a', true, 50)]) });
    const beat = two.list.find((e) => e.kind === 'beat');
    assert.equal(beat.stand, 't1');
    assert.equal(beat.delay, 10000);
    // rounding moves seconds_ago by a second or two: not a new report
    const three = plan.events(one.seen, { checkedAt: AT2, checks: healthOf([dev('a', true, 79)]) });
    assert.equal(three.list.filter((e) => e.kind === 'beat').length, 0);
    // a tablet past the third stand beats on the third stand, where its "+N more" is shown
    const four = plan.events(null, { checkedAt: AT, checks: healthOf([dev('a', true, 1), dev('b', true, 2), dev('c', true, 3), dev('d', true, 4)]) });
    assert.deepEqual(four.list.filter((e) => e.kind === 'beat').map((e) => e.stand), ['t1', 't2', 't3', 't3']);
});

test('events: a new walk plays at once and keeps the beats it already played', () => {
    const one = plan.events(null, { run: { at: AT, steps: okSteps() }, checkedAt: AT, checks: healthOf([dev('a', true, 20)]) });
    const two = plan.events(one.seen, { run: { at: AT2, steps: okSteps() }, checkedAt: AT, checks: healthOf([dev('a', true, 20)]) });
    assert.deepEqual(two.list.map((e) => e.kind + ':' + e.delay), ['path:0']);
    assert.equal(two.seen.beats.a, one.seen.beats.a);
});

// one feedback with the reply, the email and the walls the journey recorded after the save
function full(id, { server = 'main', at = NOW - 2000, reply = 3, email = { state: 'sent', text: 'Email sent · 1.4 s' }, walls = [], slow = {} } = {}) {
    const it = item(id, { server, at });
    it.stages.push({ ms: reply, text: reply === null ? 'Reply' : 'Reply · ' + reply + ' ms' });
    it.stages.forEach((s, i) => { if (slow[i]) s.slow = true; });
    return Object.assign(it, { email, walls });
}

test('the reply is a step of the chip after the save, and a slow step is drawn amber and says so', () => {
    const [d] = dots([full(1, { slow: { 2: true } })]);
    assert.deepEqual(d.steps, [
        { move: true, ms: 900, text: 'Save · 38 ms · slower than usual', tone: 'warn' },
        { move: false, ms: 450, text: 'Reply · 3 ms', tone: 'go' }
    ]);
    // no reply step when nothing reached the database, or when the reply was not timed
    assert.equal(dots([full(2, { reply: null })])[0].steps.length, 1);
    const notSaved = full(3);
    notSaved.end = { kind: 'person', saved: false, text: 'Daily limit' };
    assert.deepEqual(dots([notSaved])[0].steps.map((s) => s.text), ['Save · 38 ms']);
});

test('the email runs along its link only from the admin server, and a failed email never reaches the email part', () => {
    const leg = (server, email) => dots([full(1, { server, email })])[0].after;
    assert.deepEqual(leg('main', { state: 'sent', text: 'Email sent · 1.4 s' }),
        [{ kind: 'email', from: 'admin', via: 'adminEmail', at: 'email', tone: 'go', text: 'Email sent · 1.4 s' }]);
    assert.deepEqual(leg('kiosk', { state: 'sent', text: 'Email sent · 1.4 s', slow: true }),
        [{ kind: 'email', from: 'kiosk', via: null, at: 'email', tone: 'warn', text: 'Email sent · 1.4 s · slower than usual' }]);
    assert.deepEqual(leg('main', { state: 'failed', text: 'Email failed · 2 s' }),
        [{ kind: 'email', from: 'admin', via: null, at: 'admin', tone: 'bad', text: 'Email failed · 2 s' }]);
    assert.deepEqual(leg('main', { state: '', text: 'Email' }), []);
    assert.deepEqual(leg('main', null), []);
});

test('both walls are one leg after the email, amber when either was slow', () => {
    const walls = [{ kind: '2d', text: '2D wall · 3.1 s' }, { kind: '3d', text: '3D wall · 4 s', slow: true }];
    const after = dots([full(1, { walls })])[0].after;
    assert.deepEqual(after.map((l) => l.kind), ['email', 'wall']);
    assert.deepEqual(after[1], { kind: 'wall', from: 'admin', tone: 'warn', text: '2D wall · 3.1 s, 3D wall · 4 s · slower than usual' });
    assert.equal(dots([full(2, { walls: [{ kind: 'side', text: 'x' }, null] })])[0].after.length, 1);
});

test('a step recorded after the row is drawn once, never on the first load and never for a row not seen before', () => {
    const bare = (id, at) => full(id, { at, email: { state: '' } });
    const first = plan.stages(null, [full(1), bare(2, NOW - 1000)]);
    assert.deepEqual(first.plays, []);
    assert.deepEqual([...first.seen.get('1')], ['email']);
    // row 2 gains its email, row 3 is new and already has one
    const second = plan.stages(first.seen, [full(1), full(2, { at: NOW - 1000 }), full(3)]);
    assert.deepEqual(second.plays.map((p) => [p.id, p.legs.map((l) => l.kind)]), [['2', ['email']]]);
    // the same list again draws nothing; a wall time on row 2 draws only the wall
    assert.deepEqual(plan.stages(second.seen, [full(2, { at: NOW - 1000 })]).plays, []);
    const third = plan.stages(second.seen, [full(2, { at: NOW - 1000, walls: [{ kind: '3d', text: '3D wall · 2 s' }] })]);
    assert.deepEqual(third.plays[0].legs.map((l) => l.kind), ['wall']);
    // at most the newest three rows, oldest first
    const prev = new Map([1, 2, 3, 4, 5].map((id) => [String(id), new Set()]));
    const many = plan.stages(prev, [5, 1, 4, 2, 3].map((id) => full(id, { at: NOW - 10000 + id * 1000 })));
    assert.deepEqual(many.plays.map((p) => p.id), ['3', '4', '5']);
    assert.deepEqual(plan.stages(null, null).plays, []);
});

test('the legs play one feedback after another, and wait while that feedback still has a dot', () => {
    const plays = plan.stages(new Map([['1', new Set()], ['2', new Set()]]),
        [full(1, { at: NOW - 3000, walls: [{ kind: '2d', text: '2D wall · 1 s' }] }), full(2)]).plays;
    assert.deepEqual(plan.stageEvents(plays).map((e) => [e.id, e.leg.kind, e.delay]), [['1', 'email', 0], ['1', 'wall', 1200], ['2', 'email', 400]]);
    assert.deepEqual(plan.stageEvents(plays, { ids: ['2', '', ''] }).map((e) => e.delay), [0, 1200, 2900]);
    assert.ok(plan.stageEvents(plays).every((e) => e.kind === 'leg'));
    assert.deepEqual(plan.stageEvents(null), []);
});

// the larger view: each value next to its name, and no name without a value
const at = (ago) => new Date(NOW - ago).toISOString();

test('the larger view adds only what a check, a reading or a tablet really said', () => {
    const list = [
        { key: 'database', status: 'ok', latencyMs: 18.6, summary: '' }, { key: 'kiosk', status: 'warn', latencyMs: 28, summary: '' }, { key: 'email', status: 'ok', latencyMs: 300, summary: '', detail: { sender: 'set' }, cached: true },
        { key: 'ollama', status: 'off', latencyMs: 5, summary: '' }, { key: 'tablets', status: 'ok', detail: { devices: [tablet('Off', false, { last_seen: at(400000) }), tablet('On', true, { last_seen: at(20000) })] } }
    ];
    const steps = okSteps().concat({ key: 'save', label: 'Save', state: 'ok', ms: 11, summary: '' });
    const got = plan.details({ o: overview({ steps }), health: list, healthAt: at(60000), live: { memory: { usedMb: 1536, totalMb: 16384 }, disk: { usedGb: 193.4, totalGb: 252 } }, walls: { '2d': null, '3d': screen(3600000) }, display: '3d', now: NOW });
    const clock = (ago) => mv.when(NOW - ago, NOW);
    assert.deepEqual(got.admin, [['Start screen', '120 ms'], ['Checked', clock(120000)]]);
    assert.deepEqual(got.db, [['Answer', '19 ms'], ['Test save', '11 ms'], ['Checked', clock(60000)]]);
    assert.deepEqual(got.kiosk, [['Answer', '28 ms'], ['Checked', clock(60000)]]);
    // a mail answer kept from an earlier round does not say when it was, so it gets no time
    assert.deepEqual(got.email, [['Answer', '300 ms']]);
    assert.deepEqual(got.hw, [['Memory used', '1.5 GB of 16.0 GB'], ['Disk free', '58.6 GB']]);
    assert.deepEqual(got.tree, [['Leaves loaded', clock(3600000)]]);
    // the same order as the stands in the scene: the tablet that is online first
    assert.deepEqual([got.t1, got.t2, got.t3], [[['Last heartbeat', clock(20000)]], [['Last heartbeat', clock(400000)]], undefined]);
    // nothing is measured on these
    assert.deepEqual([got.ai, got.archive, got.pledge], [undefined, undefined, undefined]);
});

test('a value nobody measured has no name in the larger view, and a part that is down has no answer time', () => {
    assert.deepEqual(plan.details(), {});
    assert.deepEqual(plan.details({ o: overview({ steps: [] }), health: checks(), live: { memory: null, disk: null }, now: NOW }).hw, undefined);
    const down = plan.details({ o: overview({ kioskDown: { since: at(600000) }, steps: withStep('start', { state: 'bad', ms: 900 }) }), now: NOW, healthAt: at(60000),
        health: [{ key: 'kiosk', status: 'down', latencyMs: 4000, summary: 'Not reachable' }, { key: 'database', status: 'ok', latencyMs: null, summary: 'Connected' }, { key: 'email', status: 'unknown', latencyMs: null }] });
    assert.deepEqual(down.kiosk.map(([name]) => name), ['Checked', 'Down since']);
    assert.deepEqual(down.admin.map(([name]) => name), ['Checked'], 'the time of a failed step is not an answer time');
    assert.deepEqual(down.db.map(([name]) => name), ['Checked']);
    assert.equal(down.email, undefined);
    // no time for the round of checks: no "Checked"
    assert.equal(plan.details({ health: checks({ devices: [] }), now: NOW }).kiosk, undefined);
});
// <Jun Kai end>
