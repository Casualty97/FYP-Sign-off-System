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
    assert.deepEqual(parts.admin, { s: 'ok', sub: 'Running' });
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
    assert.deepEqual(build({ failed: true }).parts.admin, { s: 'bad', sub: 'Not answering' });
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
    assert.deepEqual(back.parts.pledge, { s: 'off', sub: 'Shows the pledges' });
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
        steps: [{ move: true, ms: 900, text: 'Save · 38 ms' }],
        end: { at: 'db', tone: 'ok', text: 'Saved · 41 ms' }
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
    assert.deepEqual(limit.steps, [{ move: false, ms: 450, text: 'Save · 30 ms' }]);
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
        steps: [{ move: false, ms: 960, text: 'Line of saves · 120 ms' }, { move: true, ms: 1200, text: 'Save · 150 ms' }],
        end: { at: 'db', tone: 'ok', text: 'Saved · 41 ms' }
    });
    assert.equal(plan.replay(item(2), {})[0].label, '');
    // asked again while its dot still shows: the same slot, even when another slot is free
    assert.equal(plan.replay(item(9), { busy: [5, null, 7], ids: ['4', '', '9'] })[0].slot, 2);
    assert.equal(plan.replay(item(9), { busy: [5, null, 7], ids: ['4', '', '8'] })[0].slot, 1);
    assert.deepEqual(plan.replay(null), []);
    assert.deepEqual(plan.replay({ id: null }), []);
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
    // a mail account that is not set up reports 'down' on System Health, but has nothing to watch: no red line to Email
    const noMail = healthOf([]).map((c) => (c.key === 'email' ? { key: 'email', status: 'down', summary: 'Cannot log in to the mail server', detail: { sender: null } } : c));
    assert.deepEqual(plan.events(null, { checkedAt: AT, checks: noMail }).list[0].legs.map((l) => l.path), ['adminDb', 'adminKiosk']);
    const broken = noMail.map((c) => (c.key === 'email' ? Object.assign({}, c, { detail: { sender: 'kiosk@example.com' } }) : c));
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
// <Jun Kai end>
