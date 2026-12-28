// Owner: Role 3, Jun Kai.
// Unit tests for the playback of the live twin (frontend/admin/js/maintenancePlayback.js): the state at a past moment
// is built from the saved rows only, and goes through the same rules as the live map and twin. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
// the page loads the one table of parts and steps before these scripts (admin.html)
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
vm.runInThisContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });
vm.runInThisContext(`${read('maintenanceTwinPlan.js')}\nglobalThis.maintenanceTwinPlan = maintenanceTwinPlan;`, { filename: 'maintenanceTwinPlan.js' });
const pb = vm.runInThisContext(`${read('maintenancePlayback.js')}\nmaintenancePlayback;`, { filename: 'maintenancePlayback.js' });

const MIN = 60000;
const T0 = Date.parse('2026-12-08T02:00:00Z');
const row = (key, t, status, summary = '') => ({ key, t, status, summary });
const okWalk = (t, change = {}) => ({ t, state: 'ok', trigger: 'timer', steps: ['start', 'db', 'questions', 'mail'].map((key) => ({ key, state: change[key] || 'ok' })) });
const inc = (extra) => Object.assign({ id: 1, detector: 'path', kind: 'fault', subject: 'db', severity: 'critical', title: 'Database step failed', openedAt: T0, closedAt: null, verdict: null, verdictAt: null }, extra);

test('the state takes the newest fresh row of each check and names the checks with none', () => {
    const data = { health: [row('server', T0 - 10 * MIN, 'warn'), row('server', T0 - 5 * MIN, 'ok'), row('disk', T0 - 20 * MIN, 'ok'), row('email', T0 - 60 * MIN, 'ok')], walks: [okWalk(T0 - 3 * MIN)], incidents: [] };
    const st = pb.stateAt(data, T0);
    assert.equal(st.health.find((c) => c.key === 'server').status, 'ok');
    // disk is 20 minutes old (more than 15), the mail login 60 minutes (less than 90)
    assert.deepEqual(st.missing, ['disk']);
    assert.ok(st.health.find((c) => c.key === 'email'));
    assert.equal(st.o.lastRun.steps.length, 4);
    assert.ok(st.o.lastRun.steps.every((s) => s.summary === ''));
});

test('a row taken after the moment is never used', () => {
    const data = { health: [row('server', T0 + MIN, 'down')], walks: [okWalk(T0 + MIN)], incidents: [] };
    const st = pb.stateAt(data, T0);
    assert.deepEqual(st.health, []);
    assert.equal(st.o.lastRun, null);
    assert.equal(st.walk, false);
});

test('an incident counts only between its opening and closing, and a false alarm only after it was marked', () => {
    const a = inc({ closedAt: T0 + 10 * MIN, verdict: 'false-alarm', verdictAt: T0 + 5 * MIN });
    const data = { health: [], walks: [okWalk(T0)], incidents: [a] };
    assert.equal(pb.stateAt(data, T0 - MIN).o.faults.length, 0);
    const during = pb.stateAt(data, T0 + 2 * MIN);
    assert.equal(during.o.faults.length, 1);
    assert.equal(during.o.faults[0].quiet, false);
    // an incident of the wall screen is no fault of the sign off
    assert.deepEqual(pb.stateAt({ ...data, incidents: data.incidents.map((i) => ({ ...i, subject: 'wall' })) }, T0 + MIN).o.faults, []);
    assert.equal(during.incidents.length, 1);
    const marked = pb.stateAt(data, T0 + 6 * MIN);
    assert.equal(marked.o.faults[0].quiet, true);
    assert.equal(marked.incidents.length, 0);
    assert.equal(pb.stateAt(data, T0 + 10 * MIN).o.faults.length, 0);
});

test('an open "Kiosk server down" incident marks the kiosk server, other incidents do not', () => {
    const down = inc({ id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical' });
    const spike = inc({ id: 8, detector: 'spike', kind: 'high', subject: 'memory', severity: 'warning' });
    const st = pb.stateAt({ health: [], walks: [], incidents: [down, spike] }, T0 + MIN);
    assert.equal(st.o.kioskDown.id, 7);
    assert.equal(st.o.faults.length, 0);
    assert.equal(st.incidents.length, 2);
});

test('the slider stops once for each round, on its last row', () => {
    const data = { health: [row('server', T0, 'ok'), row('disk', T0 + 2000, 'ok'), row('server', T0 + 5 * MIN, 'ok')], walks: [okWalk(T0 + 5 * MIN + 1000)] };
    assert.deepEqual(pb.stops(data, T0 - MIN, T0 + 10 * MIN), [T0 + 2000, T0 + 5 * MIN + 1000]);
    assert.deepEqual(pb.stops(data, T0 + MIN, T0 + 10 * MIN), [T0 + 5 * MIN + 1000]);
});

test('a long stretch with no round is a gap, a normal one is not', () => {
    const points = [T0, T0 + 5 * MIN, T0 + 40 * MIN];
    assert.deepEqual(pb.gaps(points, T0, T0 + 45 * MIN), [[T0 + 5 * MIN, T0 + 40 * MIN]]);
    assert.deepEqual(pb.gaps([], T0, T0 + 10 * MIN), []);
    assert.equal(pb.nearest(points, T0 + 30 * MIN), T0 + 40 * MIN);
    assert.equal(pb.nearest([], T0), null);
});

test('the worst moment of a block is its first worst row', () => {
    const data = { health: [row('server', T0, 'ok'), row('server', T0 + 5 * MIN, 'warn'), row('disk', T0 + 7 * MIN, 'warn')], walks: [okWalk(T0 + 9 * MIN, { db: 'down' })] };
    data.walks[0].state = 'down';
    assert.equal(pb.worst(data, T0, T0 + 8 * MIN), T0 + 5 * MIN);
    assert.equal(pb.worst(data, T0, T0 + 10 * MIN), T0 + 9 * MIN);
    assert.equal(pb.worst(data, T0 + 20 * MIN, T0 + 30 * MIN), null);
});

test('the model draws a failed database step with the same rules as the live twin', () => {
    const data = { health: [row('server', T0 - MIN, 'ok'), row('kiosk', T0 - MIN, 'ok'), row('tablets', T0 - MIN, 'ok')], walks: [Object.assign(okWalk(T0 - MIN, { db: 'down' }), { state: 'down' })], incidents: [inc({ openedAt: T0 - 2 * MIN })] };
    const m = pb.model(data, T0);
    assert.equal(m.nodes.database.s, 'fail');
    assert.equal(m.twin.parts.db.s, 'bad');
    assert.equal(m.nodes.admin.line, '1 fault open');
    // the screens read the database, so they show the effect; the wall was never saved, but its effect is known
    assert.equal(m.twin.parts.pledge.s, 'warn');
    assert.equal(m.twin.parts.tree.s, 'warn');
});

test('parts with nothing saved say so instead of a guess', () => {
    const m = pb.model({ health: [row('server', T0 - MIN, 'ok')], walks: [], incidents: [] }, T0);
    assert.equal(m.twin.parts.ai.sub, pb.NOT_SAVED);
    assert.equal(m.twin.parts.email.sub, pb.NOT_SAVED);
    assert.equal(m.twin.parts.tree.sub, pb.NOT_SAVED);
    assert.equal(m.twin.parts.tree.s, 'off');
    assert.equal(m.twin.parts.t1.sub, pb.NOT_SAVED);
    assert.equal(m.twin.parts.t2.hidden, true);
    assert.equal(m.twin.parts.t3.hidden, true);
});

test('the tablets stand shows the answer of the saved check, never "No tablet has reported yet"', () => {
    const m = pb.model({ health: [row('tablets', T0 - MIN, 'warn', 'None of the 3 known tablets reported')], walks: [], incidents: [] }, T0);
    assert.equal(m.twin.parts.t1.s, 'warn');
    assert.equal(m.twin.parts.t1.sub, 'None online');
    const all = JSON.stringify(m.twin.parts);
    assert.ok(!all.includes('No tablet has reported yet'));
});

test('a passed step 1 shows on the Admin server box and never claims the kiosk was open, because that was not saved', () => {
    const m = pb.model({ health: [], walks: [okWalk(T0 - MIN)], incidents: [] }, T0);
    assert.deepEqual([m.nodes.admin.s, m.nodes.admin.line], ['ok', 'Answering']);
    // the Kiosk server box follows its own health check, and none was saved then
    assert.deepEqual([m.nodes.kiosk.s, m.nodes.kiosk.line], ['idle', pb.NOT_SAVED]);
    assert.ok(!JSON.stringify(m).includes('Open now'));
    assert.ok(!JSON.stringify(m).includes('Path check passed'));
});

test('the incidents open then colour their parts through the tones function', () => {
    const spike = inc({ id: 3, detector: 'spike', kind: 'high', subject: 'memory', severity: 'warning' });
    let seen = null;
    pb.model({ health: [], walks: [], incidents: [spike] }, T0 + MIN, { tones: (nodes, list) => { seen = list.map((i) => i.id); } });
    assert.deepEqual(seen, [3]);
    pb.model({ health: [], walks: [], incidents: [spike] }, T0 - MIN, { tones: (nodes, list) => { seen = list.map((i) => i.id); } });
    assert.deepEqual(seen, []);
});
test('the bars show the newest saved PC reading at or before the moment, and none after 11 minutes', () => {
    const data = { load: [{ t: T0 - 12 * MIN, cpu: 90, mem: 90, gpu: 90, disk: 90 }, { t: T0 - 2 * MIN, cpu: 21.5, mem: 64, gpu: null, disk: 49 }, { t: T0 + MIN, cpu: 99, mem: 99, gpu: 99, disk: 99 }] };
    assert.deepEqual(pb.loadAt(data, T0), { cpu: 21.5, mem: 64, gpu: null, disk: 49 });
    // the reading from 12 minutes before is too old, the one after the moment is never used
    assert.equal(pb.loadAt({ load: [data.load[0]] }, T0), null);
    assert.deepEqual(pb.loadAt({ load: [data.load[0]] }, T0 - MIN), { cpu: 90, mem: 90, gpu: 90, disk: 90 });
    assert.equal(pb.loadAt({ load: null }, T0), null);
    assert.equal(pb.loadAt({}, T0), null);
});

test('each feedback belongs to the first stop at or after it, the edges included, and at most three play', () => {
    const points = [T0, T0 + 5 * MIN, T0 + 10 * MIN];
    const j = (id, t) => ({ id, t });
    const data = { from: T0 - 2 * MIN, journeys: [j(1, T0 - MIN), j(2, T0 + MIN), j(3, T0 + 5 * MIN), j(4, T0 + 6 * MIN), j(5, T0 + 7 * MIN), j(6, T0 + 8 * MIN), j(7, T0 + 9 * MIN), j(8, T0 + 12 * MIN)] };
    const ids = (r) => r.items.map((x) => x.id);
    assert.deepEqual(ids(pb.journeysAt(data, points, T0)), [1], 'the first stop takes the ones before it');
    assert.deepEqual(ids(pb.journeysAt(data, points, T0 + 5 * MIN)), [2, 3], 'a feedback at the stop itself belongs to it');
    const last = pb.journeysAt(data, points, T0 + 10 * MIN);
    assert.deepEqual([ids(last), last.more, last.later], [[5, 6, 7], 1, 1], 'the last three play and one is counted, and the one after the last stop is only named as later');
    assert.deepEqual(pb.journeysAt(data, points, T0 + 3 * MIN), { known: true, items: [], more: 0 }, 'a time that is not a stop has none');
});

test('submissions the server could not read are "not known", never "none"', () => {
    assert.deepEqual(pb.journeysAt({ journeys: null }, [T0], T0), { known: false, items: [], more: 0 });
    assert.equal(pb.journeysAt({}, [T0], T0).known, false);
    assert.deepEqual(pb.journeysAt({ from: T0 - MIN, journeys: [] }, [T0], T0), { known: true, items: [], more: 0, from: T0 - MIN, to: T0, later: 0 });
});

test('after the cut of a too busy stretch the feedback is not known, before it is', () => {
    const data = { journeys: [{ id: 1, t: T0 + MIN }, { id: 2, t: T0 + 2 * MIN }], journeysCut: T0 + 2 * MIN };
    const points = [T0, T0 + 2 * MIN, T0 + 4 * MIN];
    assert.deepEqual(pb.journeysAt(data, points, T0 + 4 * MIN), { known: false, cut: true, items: [], more: 0 });
    assert.deepEqual(pb.journeysAt(data, points, T0 + 2 * MIN).items.map((j) => j.id), [1, 2], 'the stop at the cut still counts');
});

test('the slider marks each feedback inside the stretch, in time order', () => {
    const data = { journeys: [{ t: T0 + 2 * MIN }, { t: T0 - MIN }, { t: T0 + MIN }, { t: null }, { t: T0 + 30 * MIN }] };
    assert.deepEqual(pb.journeyTimes(data, T0, T0 + 10 * MIN), [T0 + MIN, T0 + 2 * MIN]);
    assert.deepEqual(pb.journeyTimes({ journeys: null }, T0, T0 + MIN), []);
});

test('the playback answer carries the feedback of the stretch, or null when it could not be read', async () => {
    const dbPath = require.resolve('../../backend/core/db');
    const had = require.cache[dbPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all: (sql, params, cb) => cb(null, []), query: async () => [] } };
    const pbPath = require.resolve('../../backend/features/maintenance/playback');
    delete require.cache[pbPath];
    try {
        const playback = require(pbPath);
        const asked = [];
        const got = await playback.load(T0, T0 + MIN, { journeys: async (from, to) => { asked.push([from, to]); return [{ id: 9, received_at: new Date(T0 + 1000), save_ms: 12 }, { id: 10, received_at: null }]; } });
        assert.deepEqual(asked, [[T0, T0 + MIN]]);
        assert.deepEqual(got.journeys.map((r) => [r.id, r.t, r.save_ms]), [[9, T0 + 1000, 12]], 'a row with no receive time is left out');
        const broken = await playback.load(T0, T0 + MIN, { journeys: async () => { throw new Error('no table'); } });
        assert.equal(broken.journeys, null, 'a table that cannot be read only loses the feedback');
        assert.ok(Array.isArray(broken.health));
        assert.equal(got.journeysCut, null, 'a stretch under the limit is not cut');
        const max = require('../../backend/features/trace/twinFeed').BETWEEN_MAX;
        const full = await playback.load(T0, T0 + MIN, { journeys: async () => Array.from({ length: max }, (_, i) => ({ id: i + 1, received_at: new Date(T0 + i) })) });
        assert.equal(full.journeysCut, T0 + max - 1, 'a full read is cut at its last feedback');
        assert.equal(full.capped, true);
        // the saved side first: a sign off that is saved between the two reads is then in the journeys
        const order = [], side = { rows: [], cut: null }, wait = (name, answer) => async () => { order.push(name + ' asked'); await new Promise(setImmediate); order.push(name + ' read'); return answer; };
        assert.equal((await playback.load(T0, T0 + MIN, { saved: wait('saved', side), journeys: wait('journeys', []) })).saved, side);
        assert.deepEqual(order, ['saved asked', 'saved read', 'journeys asked', 'journeys read']);
        const half = await playback.load(T0, T0 + MIN, { saved: async () => { throw new Error('gone'); }, journeys: async () => [] });
        // the playback page shows no saved feedback, so it never waits for that table
        const page = await playback.load(T0, T0 + MIN, { journeys: async () => [] });
        assert.equal('saved' in page, false);
        assert.deepEqual(page.journeys, []);
        assert.deepEqual([half.saved, half.journeys], [null, []]);
        // 2,000 rows are a full read, also when one sign off stands in them twice
        const twice = Array.from({ length: max }, (_, i) => ({ id: i, server: 'main', received_at: new Date(T0 + Math.max(1, i)), feedback_id: i ? null : 5, outcome: i ? 'client_gone' : 'saved_late' }));
        const same = await playback.load(T0, T0 + MIN, { saved: async () => side, journeys: async () => twice });
        assert.deepEqual([same.journeys.length, same.journeysCut], [max - 1, T0 + max - 1]);
    } finally {
        delete require.cache[pbPath];
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});
// a snapshot as playback.js sends it (maintenance_snapshots, migration 018)
const snapAt = (t, extra = {}) => Object.assign({ t, tablets: null, open: null, closedBy: null, opensAt: null, display: '', walls: null }, extra);
const tab = (name, online, lastSeen, battery = null, charging = null) => ({ name, online, lastSeen: new Date(lastSeen).toISOString(), battery, charging });

test('a snapshot fills the tablet stands, online first, and counts the tablets without a stand from its totals', () => {
    const stands = [tab('Front desk', true, T0 - 20000, 81, true), tab('Lobby', false, T0 - 5 * MIN), tab('Lift', false, T0 - 2 * 3600000)];
    const data = { health: [row('tablets', T0 - MIN, 'ok')], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { tablets: { online: 4, known: 46, stands } })] };
    const p = pb.model(data, T0).twin.parts;
    assert.equal(p.t1.title, 'Front desk');
    assert.equal(p.t1.sub, 'Online · 81% charging');
    assert.equal(p.t2.s, 'warn');
    assert.equal(p.t2.sub, 'Last seen 5 min ago');
    assert.equal(p.t3.title, 'Lift');
    // 4 online (1 shown), 42 offline (2 shown)
    assert.equal(p.t3.em, '+3 more, 40 offline');
});

test('a snapshot with no tablet known says so, and a snapshot too old is not used', () => {
    const none = pb.model({ health: [], walks: [], incidents: [], snaps: [snapAt(T0 - MIN, { tablets: { online: 0, known: 0, stands: [] } })] }, T0).twin.parts;
    assert.equal(none.t1.sub, 'No tablet has reported yet');
    const old = pb.model({ health: [], walks: [], incidents: [], snaps: [snapAt(T0 - 20 * MIN, { tablets: { online: 1, known: 1, stands: [tab('Front desk', true, T0 - 20 * MIN)] } })] }, T0).twin.parts;
    assert.equal(old.t1.title, 'Tablets');
    assert.equal(old.t1.sub, pb.NOT_SAVED);
});

test('a snapshot shows the wall screen of the tree that was set then', () => {
    const walls = { '2d': { watching_since: null, last_load_at: new Date(T0 - 30 * MIN).toISOString() }, '3d': { watching_since: null, last_load_at: new Date(T0 - 2 * MIN).toISOString() } };
    const open = pb.model({ health: [row('kiosk', T0 - MIN, 'ok')], walks: [], incidents: [], snaps: [snapAt(T0 - MIN, { display: '3d', walls })] }, T0).twin.parts.tree;
    assert.equal(open.s, 'ok');
    assert.equal(open.em, '/3dTree');
    assert.equal(open.sub, 'Screen open');
    const away = pb.model({ health: [row('kiosk', T0 - MIN, 'ok')], walks: [], incidents: [], snaps: [snapAt(T0 - MIN, { display: '2d', walls })] }, T0).twin.parts.tree;
    assert.equal(away.s, 'off');
    assert.match(away.sub, /^No screen since /);
    const unread = pb.model({ health: [], walks: [], incidents: [], snaps: [snapAt(T0 - MIN, { walls: null })] }, T0).twin.parts.tree;
    assert.equal(unread.sub, pb.NOT_SAVED);
});

test('a snapshot tells whether the kiosk was open then, in words for the past', () => {
    const open = pb.model({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: true })] }, T0);
    assert.equal(open.nodes.kiosk.line, 'Open then');
    assert.ok(!JSON.stringify(open).includes('Open now'));
    const hours = pb.model({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: false, closedBy: 'Weekday hours', opensAt: T0 + 3 * 3600000, tablets: { online: 0, known: 1, stands: [tab('Front desk', false, T0 - 3600000)] } })] }, T0);
    assert.equal(hours.nodes.kiosk.s, 'closed');
    assert.match(hours.nodes.kiosk.line, /^Opens /);
    assert.equal(hours.twin.parts.t1.s, 'off');
    assert.equal(hours.chips.find((c) => c.key === 'start').b, 'Closed by Operating Hours');
    const admin = pb.model({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: false, closedBy: 'admin', tablets: { online: 0, known: 1, stands: [tab('Front desk', false, T0 - 3600000)] } })] }, T0);
    assert.equal(admin.nodes.kiosk.line, 'Closed then');
    assert.equal(admin.chips.find((c) => c.key === 'start').b, 'Closed by an admin');
    const named = pb.model({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: false, closedBy: 'admin', opensAt: T0 + 3 * 3600000 })] }, T0);
    assert.equal(named.chips.find((c) => c.key === 'start').b, 'Closed by Operating Hours', 'a policy with the name admin');
    assert.equal(admin.nodes.kiosk.title, 'Closed by an admin');
    assert.equal(admin.chips.find((c) => c.key === 'start').b, 'Closed by an admin');
    assert.equal(admin.twin.parts.t1.sub, 'Closed then');
    assert.ok(!JSON.stringify(admin).includes('Closed now'));
});

test('a saved kiosk server check keeps the closed state of then on the Kiosk server box, and step 1 on the Admin box', () => {
    const kiosk = (status) => [row('kiosk', T0 - MIN, status, status === 'down' ? 'No answer on port 3003' : 'Answers on port 3003')];
    const open = pb.model({ health: kiosk('ok'), walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: true })] }, T0);
    assert.deepEqual([open.nodes.kiosk.s, open.nodes.kiosk.line], ['ok', 'Open then']);
    assert.equal(open.nodes.admin.line, 'Answering');
    const byAdmin = pb.model({ health: kiosk('ok'), walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: false, closedBy: 'admin' })] }, T0);
    assert.deepEqual([byAdmin.nodes.kiosk.s, byAdmin.nodes.kiosk.line, byAdmin.nodes.kiosk.title], ['closed', 'Closed then', 'Closed by an admin']);
    assert.equal(byAdmin.nodes.admin.line, 'Answering');
    // a kiosk server that was down then wins over the closed line, as it does live
    const down = pb.model({ health: kiosk('down'), walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { open: false, closedBy: 'admin' })] }, T0);
    assert.deepEqual([down.nodes.kiosk.s, down.nodes.kiosk.line], ['fail', 'Not running']);
});

test('the saved reason of a step reaches its chip, and the stop of a round lands on its snapshot', () => {
    const walk = okWalk(T0 - MIN, { mail: 'unknown' });
    walk.steps.find((s) => s.key === 'mail').summary = 'Mail is not set up';
    const m = pb.model({ health: [], walks: [walk], incidents: [] }, T0);
    assert.equal(m.chips.find((c) => c.key === 'mail').b, 'Not set up');
    const data = { health: [row('server', T0, 'ok'), row('disk', T0 + 1000, 'ok')], walks: [], snaps: [snapAt(T0 + 3000)] };
    assert.deepEqual(pb.stops(data, T0 - MIN, T0 + MIN), [T0 + 3000]);
});

test('the playback answer carries the snapshots and the step reasons, and loses only them when they cannot be read', async () => {
    const dbPath = require.resolve('../../backend/core/db');
    const had = require.cache[dbPath];
    let broken = false;
    const rows = (sql) => {
        if (/FROM maintenance_snapshots/.test(sql)) return broken ? null : [{ t: T0, tablets_online: 1, tablets_known: 5, tablets: JSON.stringify([tab('A', true, T0), tab('B', false, T0), tab('C', false, T0), tab('D', false, T0)]), meant_open: 0, closed_by: 'admin', opens: null, display: '3d', walls: '{"2d":null,"3d":null}' }, { t: T0 + MIN, tablets_online: null, tablets_known: null, tablets: null, meant_open: null, closed_by: null, opens: null, display: null, walls: 'not json' }];
        if (/step_detail/.test(sql)) return broken ? null : [{ t: T0, step_detail: JSON.stringify([{ key: 'mail', state: 'unknown', ms: null, summary: 'Mail is not set up' }]) }];
        if (/FROM maintenance_checks/.test(sql)) return [{ t: T0, state: 'ok', run_trigger: 'timer', steps: 'start:ok,mail:unknown' }];
        return [];
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all: (sql, params, cb) => { const r = rows(sql); if (r === null) cb(new Error('Unknown column')); else cb(null, r); }, query: async () => [] } };
    const pbPath = require.resolve('../../backend/features/maintenance/playback');
    delete require.cache[pbPath];
    try {
        const playback = require(pbPath);
        const got = await playback.load(T0, T0 + 2 * MIN, { journeys: async () => [] });
        assert.deepEqual(got.walks[0].steps, [{ key: 'start', state: 'ok' }, { key: 'mail', state: 'unknown', summary: 'Mail is not set up' }]);
        const [a, b] = got.snaps;
        assert.deepEqual(a.tablets, { online: 1, known: 5, stands: [tab('A', true, T0), tab('B', false, T0), tab('C', false, T0)] });
        assert.equal(a.open, false);
        assert.equal(a.closedBy, 'admin');
        assert.equal(a.display, '3d');
        assert.deepEqual(a.walls, { '2d': null, '3d': null });
        assert.deepEqual([b.tablets, b.open, b.display, b.walls], [null, null, '', null], 'a part not read stays unknown');
        broken = true;
        const old = await playback.load(T0, T0 + 2 * MIN, { journeys: async () => [] });
        assert.equal(old.snaps, null);
        assert.deepEqual(old.walks[0].steps, [{ key: 'start', state: 'ok' }, { key: 'mail', state: 'unknown' }]);
    } finally {
        delete require.cache[pbPath];
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});
test('a moment says what the snapshot saved about the fault alarms, and "unknown" when nothing was saved', () => {
    const at = (alarms) => pb.stateAt({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { alarms })] }, T0).o.alarms;
    for (const alarms of ['on', 'detection-off', 'detector-off']) assert.equal(at(alarms), alarms);
    assert.equal(at(null), 'unknown', 'a snapshot from before migration 022');
    assert.equal(at('bogus'), 'unknown');
    assert.equal(pb.stateAt({ health: [], walks: [okWalk(T0 - MIN)], incidents: [] }, T0).o.alarms, 'unknown', 'no snapshot at all');
    assert.equal(pb.stateAt({ health: [], walks: [], incidents: [] }, T0).o.alarms, 'unknown', 'no walk either');
});

test('the playback status line says when fault alarms were off, and never guesses when nothing was saved', () => {
    const say = (alarms) => pb.alarmsSay(pb.stateAt({ health: [], walks: [okWalk(T0 - MIN)], incidents: [], snaps: [snapAt(T0 - MIN, { alarms })] }, T0).o.alarms);
    assert.equal(say('on'), '', 'alarms on is the normal case and adds nothing');
    assert.match(say('detection-off'), /^Fault alarms were off then/);
    assert.match(say('detector-off'), /Visitor path check alarm was off then/);
    for (const unknown of [null, 'bogus']) {
        assert.equal(say(unknown), 'Whether fault alarms were on was not saved then');
        assert.ok(!/were off then|alarm was off/.test(say(unknown)));
    }
});

test('a tablets check with no answer of its own is "not recorded", never "switched off"', () => {
    const m = pb.model({ health: [row('tablets', T0 - MIN, 'unknown', 'Could not read the heartbeats')], walks: [], incidents: [] }, T0);
    assert.equal(m.twin.parts.t1.s, 'off');
    assert.equal(m.twin.parts.t1.sub, pb.NOT_SAVED);
    assert.ok(!JSON.stringify(m.twin.parts).includes('Switched off'));
});

test('a saved walk step keeps its reason and the time its test sign off ran', () => {
    const pbBack = require('../../backend/features/maintenance/playback');
    const at = '2026-12-14T15:30:00.000Z';
    const steps = pbBack.withReasons([{ key: 'db', state: 'ok' }, { key: 'save', state: 'ok' }], [
        { key: 'db', summary: 'Answered' }, { key: 'save', summary: 'A test sign off was saved and undone', testedAt: at }
    ]);
    assert.deepEqual(steps, [{ key: 'db', state: 'ok', summary: 'Answered' }, { key: 'save', state: 'ok', summary: 'A test sign off was saved and undone', testedAt: at }]);
});

test('the snapshot reader keeps a valid alarm state and reads a database without migration 022 the old way', async () => {
    const pbBack = require('../../backend/features/maintenance/playback');
    assert.equal(pbBack.snapOf({ t: T0, alarms: 'detector-off' }).alarms, 'detector-off');
    assert.equal(pbBack.snapOf({ t: T0, alarms: 'off' }).alarms, null);
    assert.equal(pbBack.snapOf({ t: T0 }).alarms, null);
    const dbPath = require.resolve('../../backend/core/db');
    const had = require.cache[dbPath];
    const asked = [];
    const all = (sql, params, cb) => {
        if (!sql.includes('maintenance_snapshots')) return cb(null, []);
        asked.push(sql);
        if (sql.includes('alarms')) return cb(Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
        return cb(null, [{ t: T0, tablets_online: null, tablets_known: null, tablets: null, meant_open: 1, closed_by: null, opens: null, display: '3d', walls: null }]);
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all, query: async () => [] } };
    const pbPath = require.resolve('../../backend/features/maintenance/playback');
    delete require.cache[pbPath];
    try {
        const got = await require(pbPath).load(T0, T0 + MIN, { journeys: async () => [] });
        assert.equal(asked.length, 2);
        assert.ok(!asked[1].includes('alarms'));
        assert.equal(got.snaps.length, 1);
        assert.equal(got.snaps[0].alarms, null);
    } finally {
        delete require.cache[pbPath];
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});

// the incident stops: snapshots every 5 minutes over a 24 hour stretch, with a gap of 40 minutes before T0
const fiveMin = (a, b) => { const out = []; for (let t = a; t <= b; t += 5 * MIN) out.push({ t }); return out; };
const stopsOf = (list) => Object.fromEntries(list.map((s) => [s.key, s]));

test('the incident stops land on a snapshot before it opened and after it closed, and on the failed check at its worst moment', () => {
    const now = T0 + 6 * 60 * MIN;
    const data = { from: now - 24 * 60 * MIN, to: now, snaps: fiveMin(now - 24 * 60 * MIN, now).map((x) => ({ t: x.t + 20000 })),
        health: [row('server', T0 + 10 * MIN, 'ok'), row('server', T0 + 20 * MIN, 'down'), row('server', T0 + 30 * MIN, 'warn')], walks: [] };
    const s = stopsOf(pb.incidentStops(data, inc({ openedAt: T0, closedAt: T0 + 60 * MIN }), now));
    assert.deepEqual([s.before.state, s.worst.state, s.after.state], ['saved', 'saved', 'saved']);
    // the last snapshot at or before 5 minutes before the opening, the down round itself (the snapshot nearest to it can be
    // from before the failure), the first snapshot at or after 5 minutes after the close
    assert.equal(s.before.t, T0 - 10 * MIN + 20000);
    assert.ok(s.before.t < T0);
    assert.equal(s.worst.t, T0 + 20 * MIN);
    assert.equal(s.after.t, T0 + 65 * MIN + 20000);
    assert.ok(s.after.t > T0 + 60 * MIN);
});

test('the worst moment of an incident is a failed check, also the one just before it opened, or it says that none failed', () => {
    const now = T0 + 6 * 60 * MIN, data = (health, walks = []) => ({ from: now - 24 * 60 * MIN, to: now, snaps: fiveMin(now - 24 * 60 * MIN, now), health, walks });
    const worst = (it, health, walks) => { const s = pb.incidentStops(data(health, walks), it, now).find((x) => x.key === 'worst'); return [s.state, s.t === null ? null : (s.t - T0) / MIN, s.how]; };
    const kiosk = inc({ detector: 'services', kind: 'down', subject: 'kiosk', openedAt: T0, closedAt: T0 + 12 * MIN }), at = (m, status, key = 'kiosk') => row(key, T0 + m * MIN, status);
    // two failed checks in a row open it, and the next one finds the server working again
    assert.deepEqual(worst(kiosk, [at(-6, 'down'), at(-1, 'down'), at(4, 'ok'), at(9, 'ok')]), ['saved', -1, 'lead']);
    assert.deepEqual(worst(kiosk, [at(-6, 'down'), at(-1, 'down'), at(4, 'down'), at(9, 'ok')]), ['saved', 4, '']);
    // another part that asks for a look at that time is not the worst of this incident, and one before it is none of its own
    assert.deepEqual(worst(kiosk, [at(-1, 'down'), at(4, 'ok'), at(5, 'warn', 'email')]), ['saved', -1, 'lead']);
    assert.deepEqual(worst(kiosk, [at(-1, 'down', 'email'), at(4, 'ok'), at(9, 'ok')]), ['saved', 4, 'fine']);
    assert.deepEqual(worst(kiosk, [at(-1, 'down', 'email'), at(4, 'ok'), at(9, 'warn', 'email')]), ['saved', 9, '']);
    // of two that are as bad, the one of its own part, also when it came later
    assert.deepEqual(worst(kiosk, [at(2, 'down', 'email'), at(4, 'down')]), ['saved', 4, '']);
    // a tablet, or a step, with the name of a check has nothing to do with that check
    assert.deepEqual(worst({ ...kiosk, detector: 'tablets', kind: 'offline' }, [at(-1, 'down'), at(4, 'ok')]), ['saved', 4, 'fine']);
    // one from long before belongs to another time, and one that was saved when it closed is not of it
    assert.deepEqual(worst(kiosk, [at(-16, 'down'), at(4, 'ok'), at(12, 'down')]), ['saved', 4, 'fine']);
    assert.deepEqual(worst(kiosk, []), ['not-saved', null, undefined]);
    // when its part passed a check in between, the failed one before that belongs to an earlier fault
    assert.deepEqual(worst(kiosk, [at(-14, 'down'), at(-9, 'ok'), at(2, 'warn')]), ['saved', 2, '']);
    assert.deepEqual(worst(kiosk, [at(-14, 'down'), at(-9, 'ok', 'email'), at(2, 'warn')]), ['saved', -14, 'lead'], 'another part that passed says nothing about it');
    assert.deepEqual(worst(kiosk, [at(-14, 'ok'), at(-9, 'down'), at(4, 'ok')]), ['saved', -9, 'lead']);
    // a step of the visitor path: only a check in which that step failed
    const step = inc({ subject: 'db', openedAt: T0, closedAt: T0 + 12 * MIN }), walk = (m, state, change) => ({ ...okWalk(T0 + m * MIN, change), state });
    assert.deepEqual(worst(step, [], [walk(-1, 'down', { db: 'down' }), walk(4, 'ok')]), ['saved', -1, 'lead']);
    assert.deepEqual(worst(step, [], [walk(-1, 'warn', { mail: 'warn' }), walk(4, 'ok')]), ['saved', 4, 'fine']);
    assert.deepEqual(worst(step, [], [walk(-14, 'down', { db: 'down' }), walk(-9, 'ok'), walk(4, 'ok')]), ['saved', 4, 'fine']);
    assert.deepEqual(worst({ ...step, detector: 'services' }, [], [walk(-1, 'down', { db: 'down' }), walk(4, 'ok')]), ['saved', 4, 'fine']);
    // a slow database: its check says "ok" up to a second, and the time in its words tells which one was slow
    const slow = { ...kiosk, kind: 'slow', subject: 'database' }, took = (m, ms, status = 'ok', key = 'database') => ({ ...at(m, status, key), summary: 'MySQL 8.4.3 answered in ' + ms + ' ms' });
    assert.deepEqual(worst(slow, [took(-1, 700), took(4, 700), took(9, 3)]), ['saved', 4, '']);
    assert.deepEqual(worst(slow, [took(-1, 500), took(4, 499), took(9, 3)]), ['saved', -1, 'lead']);
    assert.deepEqual(worst(slow, [took(4, 700), took(9, 1500, 'warn')]), ['saved', 4, ''], 'the first of two slow ones');
    assert.deepEqual(worst(kiosk, [took(4, 700), at(5, 'ok')]), ['saved', 4, 'fine'], 'an incident of another part');
    assert.deepEqual(worst(slow, [took(4, 3), took(6, 700, 'ok', 'ollama'), took(9, 600)]), ['saved', 9, ''], 'the time of another part');
    assert.deepEqual(worst(slow, [took(4, 3), took(6, 700, 'ok', 'ollama')]), ['saved', 4, 'fine'], 'a slow answer of another part is no fault of this one');
    assert.deepEqual(worst(kiosk, [took(4, 700, 'ok', 'kiosk'), at(5, 'ok')]), ['saved', 4, 'fine'], 'an incident that is not about slow answers');
    // no snapshot was saved near it, so there is no picture of it
    const far = pb.incidentStops({ ...data([at(-1, 'down'), at(4, 'down')]), snaps: [{ t: T0 - 40 * MIN }, { t: T0 + 30 * MIN }] }, { ...kiosk, closedAt: T0 + 40 * MIN }, now).find((x) => x.key === 'worst');
    assert.deepEqual([far.state, far.t], ['not-saved', null]);
});

test('the worst moment of a long incident stays in the loaded stretch, and is looked for at its beginning when nothing failed there', () => {
    const DAY = 24 * 60 * MIN, now = T0 + 9 * 60 * MIN, from = now - DAY, data = (health) => ({ from, to: now, snaps: fiveMin(from, now), health, walks: [] }), at = (t, status) => row('kiosk', t, status);
    const worst = (it, health) => { const s = pb.incidentStops(data(health), it, now).find((x) => x.key === 'worst'); return [s.state, s.want, s.t]; };
    const long = (hours, closedAt = null) => inc({ detector: 'services', kind: 'down', subject: 'kiosk', openedAt: now - hours * 60 * MIN, closedAt });
    // down for 34 and 60 hours: a check from just before the stretch belongs to the same incident, so the first one in the stretch counts
    for (const hours of [34, 60]) assert.deepEqual(worst(long(hours), [at(from - 4 * MIN, 'down'), at(from + MIN, 'down'), at(from + 6 * MIN, 'down')]), ['saved', from + MIN, from + MIN]);
    // the failed checks are earlier than the stretch: no word that none was saved
    assert.deepEqual(worst(long(25, now - 60 * MIN), [at(from + 5 * MIN, 'ok')]), ['elsewhere', now - 25 * 60 * MIN, null]);
    assert.deepEqual(worst(long(25, now - 60 * MIN), []), ['elsewhere', now - 25 * 60 * MIN, null]);
    assert.deepEqual(worst(long(8 * 24 + 1), [at(from + 5 * MIN, 'ok')]), ['too-old', null, null]);
    assert.deepEqual(worst(long(8 * 24 + 1), [at(from + 5 * MIN, 'down')]).slice(0, 2), ['saved', from + 5 * MIN]);
    assert.deepEqual(worst(long(40, now - 30 * 60 * MIN), []), ['elsewhere', now - 40 * 60 * MIN, null], 'over before the stretch begins');
    assert.deepEqual(worst(long(5), [at(now - 4 * 60 * MIN, 'ok')]).slice(0, 2), ['saved', now - 4 * 60 * MIN], 'it began in the stretch, so none failed');
});

test('that no check failed is only said of the whole incident when the loaded stretch holds all of it', () => {
    const DAY = 24 * 60 * MIN, from = T0 - DAY / 2, to = T0 + DAY / 2, how = (closedAt, now) => pb.incidentStops({ from, to, snaps: fiveMin(from, to), health: [row('kiosk', T0 + 4 * MIN, 'ok')], walks: [] },
        inc({ detector: 'tablets', kind: 'offline', subject: 'a01', openedAt: T0, closedAt }), now).find((x) => x.key === 'worst').how;
    assert.deepEqual([how(T0 + 60 * MIN, to), how(to, to + DAY), how(to + MIN, to + DAY)], ['fine', 'fine', 'part']);
    assert.deepEqual([how(null, to + 10 * MIN), how(null, to + DAY)], ['fine', 'part'], 'still open: the stretch ends now, or it is an older one');
    const kiosk = inc({ detector: 'services', kind: 'down', subject: 'kiosk', openedAt: T0, closedAt: to + MIN });
    assert.equal(pb.incidentStops({ from, to, snaps: fiveMin(from, to), health: [row('kiosk', T0 + 4 * MIN, 'down')], walks: [] }, kiosk, to + DAY).find((x) => x.key === 'worst').how, '', 'one failed');
});

test('a step whose newest check passed is no fault of that moment any more', () => {
    const at = (m, walks) => pb.stateAt({ from: T0 - 60 * MIN, to: T0 + 60 * MIN, health: [], walks, incidents: [inc()] }, T0 + m * MIN).o.faults.length;
    assert.deepEqual([at(1, []), at(5, [okWalk(T0 + 4 * MIN)]), at(5, [okWalk(T0 + 4 * MIN, { db: 'down' })])], [1, 0, 1]);
});

test('a box goes by the newest check when that found the fault gone, and its incident stays open', () => {
    const drawn = (list, health, walks, m) => { const data = { from: T0 - 60 * MIN, to: T0 + 60 * MIN, health, walks, incidents: list }; let over = null;
        const { twin, state } = pb.model(data, T0 + m * MIN, { tones: (nodes, open) => { over = open.map((i) => i.over); } });
        return [twin.parts.kiosk.s + ' ' + twin.parts.kiosk.sub, twin.cut, over, state.incidents.length]; };
    const kiosk = inc({ detector: 'services', kind: 'down', subject: 'kiosk' }), at = (m, status, key = 'kiosk') => row(key, T0 + m * MIN, status), health = [at(-1, 'down'), at(4, 'ok'), at(9, 'down'), at(14, 'warn')];
    assert.deepEqual(drawn([kiosk], health, [], 1), ['bad Not running', true, [false], 1]);
    assert.deepEqual(drawn([kiosk], health, [], 5), ['ok Running', false, [true], 1], 'its next check found it working');
    assert.deepEqual(drawn([kiosk], health, [], 10), ['bad Not running', true, [false], 1], 'and the one after that not');
    assert.deepEqual(drawn([kiosk], health, [], 15), ['warn Needs a look', false, [true], 1], 'it runs, with something to look at');
    assert.deepEqual(drawn([kiosk], [at(4, 'ok', 'database'), at(4, 'down')], [], 5)[2], [false], 'the check of another part');
    assert.deepEqual(drawn([kiosk], [at(-1, 'ok')], [], 1), ['bad Fault open', false, [false], 1], 'a check from before the opening says nothing about it');
    // a slow database is over when it answers in under half a second again. Its check calls everything up to a second "ok"
    const slow = inc({ detector: 'services', kind: 'slow', subject: 'database', severity: 'warn' }), took = (m, status, ms) => ({ ...at(m, status, 'database'), summary: ms === null ? 'No answer' : 'MySQL 8.4.3 answered in ' + ms + ' ms' });
    assert.deepEqual([['ok', 499], ['ok', 500], ['ok', 700], ['warn', 1500], ['down', null], ['ok', null]].map(([status, ms]) => drawn([slow], [took(4, status, ms)], [], 5)[2][0]), [true, false, false, false, false, false]);
    assert.equal(drawn([{ ...slow, kind: 'down' }], [took(4, 'ok', 700)], [], 5)[2][0], true, 'it answers again, so it is not down');
    // the disk of the server PC has a check of its own, whatever its incident names. The alarm starts at 90%, whatever the Hardware page says
    const disk = inc({ detector: 'disk', kind: 'full', subject: null, severity: 'warn' }), used = (m, percent, status = 'ok', key = 'disk') => ({ ...at(m, status, key), summary: '135.2 GB free of 475.0 GB (' + percent + '% used)' });
    assert.deepEqual([used(4, 89), used(4, 90), used(4, 88, 'warn'), used(-1, 40), { ...at(4, 'unknown', 'disk'), summary: 'Could not read the disk' }].map((r) => drawn([disk], [r], [], 5)[2][0]), [true, false, true, false, false]);
    assert.equal(drawn([{ ...disk, kind: 'filling' }], [used(4, 60)], [], 5)[2][0], false, 'one that only fills up is judged by its growth');
    assert.deepEqual(drawn([{ ...disk, subject: 'kiosk' }], [used(4, 40, 'ok', 'kiosk')], [], 5)[2], [false], 'not the check of another part');
    assert.deepEqual(drawn([inc({ detector: 'tablets', kind: 'offline', subject: 'kiosk' })], [at(4, 'ok')], [], 5)[2], [false]);
    assert.deepEqual(drawn([inc({ detector: 'tablets', kind: 'offline' })], [], [okWalk(T0 + 4 * MIN)], 5)[2], [false]);
    assert.deepEqual([okWalk(T0 + 4 * MIN), okWalk(T0 + 4 * MIN, { db: 'warn' }), okWalk(T0 + 4 * MIN, { db: 'skipped' }), okWalk(T0 - MIN)].map((w) => drawn([inc()], [], [w], 5)[2]), [[true], [false], [false], [false]]);
});

test('what is wrong with the server PC stands at its load, and nothing stands there otherwise', () => {
    const photo = { t: T0, state: 'warn', trigger: 'timer', steps: [{ key: 'db', state: 'ok' }, { key: 'save', state: 'warn', summary: 'The photo could not be saved', detail: { photo: true } }] };
    const hw = (data, tones) => pb.model({ from: T0 - 60 * MIN, to: T0 + 60 * MIN, ...data }, T0 + MIN, { tones }).twin.parts.hw;
    assert.deepEqual(hw({ walks: [photo] }), { s: 'warn', sub: 'Photos fail' });
    assert.deepEqual(hw({ walks: [okWalk(T0)] }), { s: 'off', sub: '' });
    assert.deepEqual(hw({ health: [row('disk', T0, 'down')] }), { s: 'bad', sub: 'Needs a look' });
    assert.deepEqual(hw({ health: [row('disk', T0, 'ok')] }), { s: 'off', sub: '' });
    assert.deepEqual(hw({}), { s: 'off', sub: '' });
    // an incident of the PC with no saved check of it
    assert.deepEqual(hw({}, (nodes) => { nodes.pc.s = 'fail'; }), { s: 'bad', sub: 'Needs a look' });
});

test('a gap in the saving never moves the before stop into the incident or the after stop back into it', () => {
    const now = T0 + 6 * 60 * MIN;
    // nothing saved from 40 minutes before the opening until 10 minutes after it, nor in the 30 minutes after the close
    const snaps = fiveMin(now - 24 * 60 * MIN, now).filter((x) => !(x.t > T0 - 40 * MIN && x.t < T0 + 10 * MIN) && !(x.t > T0 + 60 * MIN && x.t < T0 + 90 * MIN));
    const data = { from: now - 24 * 60 * MIN, to: now, snaps, health: [row('server', T0 + 30 * MIN, 'down')], walks: [] };
    const s = stopsOf(pb.incidentStops(data, inc({ openedAt: T0, closedAt: T0 + 60 * MIN }), now));
    assert.equal(s.before.state, 'not-saved');
    assert.equal(s.before.t, null);
    assert.equal(s.after.state, 'not-saved');
    assert.equal(s.worst.state, 'saved');
});

test('an incident that is still open has no after stop and its worst moment counts up to the end of the stretch', () => {
    const now = T0 + 60 * MIN;
    const data = { from: now - 24 * 60 * MIN, to: now, snaps: fiveMin(now - 24 * 60 * MIN, now), health: [row('server', T0 + 5 * MIN, 'warn'), row('server', T0 + 50 * MIN, 'down')], walks: [] };
    const s = stopsOf(pb.incidentStops(data, inc({ openedAt: T0, closedAt: null }), now));
    assert.equal(s.after.state, 'open');
    assert.equal(s.worst.t, T0 + 50 * MIN);
    assert.equal(s.before.state, 'saved');
    // closed 2 minutes ago: 5 minutes after the close has not come yet
    const late = stopsOf(pb.incidentStops(data, inc({ openedAt: T0, closedAt: now - 2 * MIN }), now));
    assert.equal(late.after.state, 'not-yet');
});

test('an incident older than the 8 days of snapshots says so for every stop', () => {
    const now = T0;
    const data = { from: now - 24 * 60 * MIN, to: now, snaps: fiveMin(now - 24 * 60 * MIN, now), health: [], walks: [] };
    const old = inc({ openedAt: now - 9 * 24 * 60 * MIN, closedAt: now - 9 * 24 * 60 * MIN + 30 * MIN });
    assert.deepEqual(pb.incidentStops(data, old, now).map((s) => [s.key, s.state, s.t]), [['before', 'too-old', null], ['worst', 'too-old', null], ['after', 'too-old', null]]);
});

test('a stop outside the loaded stretch asks for the stretch around it, and no snapshots at all means not saved', () => {
    const now = T0 + 3 * 24 * 60 * MIN;
    // the stretch is the last 24 hours, the incident was 2 days before it
    const data = { from: now - 24 * 60 * MIN, to: now, snaps: fiveMin(now - 24 * 60 * MIN, now), health: [], walks: [] };
    const s = stopsOf(pb.incidentStops(data, inc({ openedAt: T0, closedAt: T0 + 30 * MIN }), now));
    assert.deepEqual([s.before.state, s.worst.state, s.after.state], ['elsewhere', 'elsewhere', 'elsewhere']);
    assert.equal(s.before.want, T0 - 5 * MIN);
    assert.equal(s.worst.want, T0);
    assert.equal(s.after.want, T0 + 35 * MIN);
    // before migration 018 there are no snapshots: every stop in the stretch is not saved
    const bare = { from: T0 - 60 * MIN, to: T0 + 120 * MIN, snaps: null, health: [row('server', T0 + 10 * MIN, 'down')], walks: [] };
    assert.deepEqual(pb.incidentStops(bare, inc({ openedAt: T0, closedAt: T0 + 30 * MIN }), T0 + 120 * MIN).map((x) => x.state), ['not-saved', 'not-saved', 'not-saved']);
});

// a reopened incident: open 0 to 10 min, resolved, reopened at 60 min and still open
const reopened = (extra) => inc(Object.assign({ openedAt: T0, closedAt: null, spans: [[T0, T0 + 10 * MIN], [T0 + 60 * MIN, null]] }, extra));

test('the events give each stretch a reopened incident was open', () => {
    const pbBack = require('../../backend/features/maintenance/playback');
    const ev = (type, m) => ({ type, t: T0 + m * MIN });
    assert.deepEqual(pbBack.spansOf([ev('opened', 0), ev('resolved', 10), ev('reopened', 60), ev('resolved', 70), ev('reopened', 90)], null),
        [[T0, T0 + 10 * MIN], [T0 + 60 * MIN, T0 + 70 * MIN], [T0 + 90 * MIN, null]]);
    // the row is closed but the last resolved event is missing: the stretch ends at the row's closing time
    assert.deepEqual(pbBack.spansOf([ev('opened', 0), ev('resolved', 10), ev('reopened', 60)], T0 + 80 * MIN), [[T0, T0 + 10 * MIN], [T0 + 60 * MIN, T0 + 80 * MIN]]);
    // a resolve with nothing open before it and a second open in a row change nothing
    assert.deepEqual(pbBack.spansOf([ev('resolved', -5), ev('opened', 0), ev('reopened', 3), ev('resolved', 10)], T0 + 10 * MIN), [[T0, T0 + 10 * MIN]]);
    assert.equal(pbBack.spansOf([], null), null);
    assert.equal(pbBack.spansOf(undefined, null), null);
});

test('a reopened incident is closed in the time between its resolve and its reopening', () => {
    const data = { health: [], walks: [okWalk(T0)], incidents: [reopened()] };
    assert.equal(pb.stateAt(data, T0 + 5 * MIN).incidents.length, 1);
    const gap = pb.stateAt(data, T0 + 30 * MIN);
    assert.equal(gap.incidents.length, 0);
    assert.equal(gap.o.faults.length, 0);
    const back = pb.stateAt(data, T0 + 61 * MIN);
    assert.equal(back.incidents.length, 1);
    // "since" and the incident handed to the page are the stretch open then, not the first opening
    assert.equal(back.o.faults[0].since, new Date(T0 + 60 * MIN).toISOString());
    assert.equal(back.incidents[0].openedAt, T0 + 60 * MIN);
    assert.equal(back.incidents[0].closedAt, null);
    assert.equal(pb.stateAt(data, T0 + 5 * MIN).incidents[0].closedAt, T0 + 10 * MIN);
    // without spans the row's times are used, as before
    assert.equal(pb.stateAt({ health: [], walks: [], incidents: [inc({ closedAt: null })] }, T0 + 30 * MIN).incidents.length, 1);
});

test('a reopened kiosk server incident marks the kiosk server only while it was open', () => {
    const down = reopened({ detector: 'services', kind: 'down', subject: 'kiosk', title: 'Kiosk server down' });
    const data = { health: [], walks: [okWalk(T0)], incidents: [down] };
    assert.equal(pb.stateAt(data, T0 + 30 * MIN).o.kioskDown, null);
    assert.equal(pb.stateAt(data, T0 + 61 * MIN).o.kioskDown.since, new Date(T0 + 60 * MIN).toISOString());
});

test('the stops of a reopened incident belong to the stretch picked', () => {
    const now = T0 + 6 * 60 * MIN;
    const data = { from: now - 24 * 60 * MIN, to: now, health: [], walks: [], incidents: [reopened()], snaps: fiveMin(now - 24 * 60 * MIN, now).map((x) => ({ t: x.t + 20000 })) };
    const first = stopsOf(pb.incidentStops(data, pb.stateAt(data, T0 + 5 * MIN).incidents[0], now));
    assert.equal(first.before.want, T0 - 5 * MIN);
    assert.equal(first.after.want, T0 + 15 * MIN);
    const second = stopsOf(pb.incidentStops(data, pb.stateAt(data, T0 + 61 * MIN).incidents[0], now));
    assert.equal(second.before.want, T0 + 55 * MIN);
    assert.ok(second.before.t <= T0 + 55 * MIN && second.before.t > T0 + 10 * MIN);
    assert.equal(second.after.state, 'open');
});

test('the playback route sends the stretches of a reopened incident from its events', async () => {
    const dbPath = require.resolve('../../backend/core/db');
    const had = require.cache[dbPath];
    const incRow = { id: 7, fingerprint: 'path:db', detector: 'path', kind: 'fault', subject: 'db', severity: 'critical', title: 'Database step failed', opened: T0, closed: null, verdict: null, verdict_t: null };
    const asked = [];
    const all = (sql, params, cb) => {
        if (sql.includes('FROM incidents')) return cb(null, [incRow]);
        if (!sql.includes('incident_events')) return cb(null, []);
        asked.push(params[0]);
        return cb(null, [{ incident_id: 7, t: T0, type: 'opened' }, { incident_id: 7, t: T0 + 10 * MIN, type: 'resolved' }, { incident_id: 7, t: T0 + 60 * MIN, type: 'reopened' }]);
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all, query: async () => [] } };
    const pbPath = require.resolve('../../backend/features/maintenance/playback');
    delete require.cache[pbPath];
    try {
        const pbBack = require(pbPath);
        const got = await pbBack.load(T0, T0 + 90 * MIN, { journeys: async () => [] });
        assert.deepEqual(asked, [[7]]);
        assert.deepEqual(got.incidents[0].spans, [[T0, T0 + 10 * MIN], [T0 + 60 * MIN, null]]);
        assert.equal(got.capped, false);
        // events that cannot be read leave the incident on its row's times
        const bare = await pbBack.load(T0, T0 + 90 * MIN, { journeys: async () => [], readEpisodes: async () => { throw new Error('no table'); } });
        assert.equal(bare.incidents[0].spans, undefined);
        assert.equal(bare.incidents[0].openedAt, T0);
    } finally {
        delete require.cache[pbPath];
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});


test('the larger view of a past moment holds only what was saved then', () => {
    const seen = T0 - 40000, load = T0 - 90 * MIN, clock = (t) => globalThis.maintenanceVerdict.when(t, T0);
    const data = {
        health: [row('database', T0 - 2 * MIN, 'ok', 'MySQL 8.0 answered in 21 ms'), row('database', T0 + MIN, 'ok', 'MySQL 8.0 answered in 99 ms'), row('kiosk', T0 - 2 * MIN, 'down', 'Not reachable'), row('disk', T0 - 2 * MIN, 'ok', '57.1 GB free of 252.0 GB (77% used)')],
        walks: [okWalk(T0 - 3 * MIN)], incidents: [],
        snaps: [{ t: T0 - MIN, tablets: { online: 1, known: 1, stands: [{ name: 'Tablet 1', online: true, battery: 80, charging: false, lastSeen: seen }] }, walls: { '2d': null, '3d': { watching_since: load, last_load_at: load } }, display: '3d' }]
    };
    const got = pb.details(data, T0);
    assert.deepEqual(got.db, [['Answer', '21 ms'], ['Checked', clock(T0 - 2 * MIN)]], 'the row of then, not the one after it');
    assert.deepEqual(got.kiosk, [['Checked', clock(T0 - 2 * MIN)]]);
    assert.deepEqual(got.admin, [['Checked', clock(T0 - 3 * MIN)]], 'the time of a step is not saved');
    assert.deepEqual(got.hw, [['Disk free', '57.1 GB']], 'the memory in GB is not saved');
    assert.deepEqual(got.t1, [['Last heartbeat', clock(seen)]]);
    assert.deepEqual(got.tree, [['Leaves loaded', clock(load)]]);
    // nothing saved: nothing is said
    assert.deepEqual(pb.details({ health: [], walks: [], incidents: [], snaps: [] }, T0), {});
    // a label that says its state was not saved has no answer time of a check beside it: with checks but no walk the database is not known
    const bare = { ...data, walks: [] }, parts = pb.model(bare, T0).twin.parts, said = pb.details(bare, T0);
    assert.equal(parts.db.sub, pb.NOT_SAVED);
    for (const id in parts) if (parts[id].sub === pb.NOT_SAVED) assert.equal(said[id], undefined, id);
    assert.ok(said.hw, 'the others keep theirs');
});
// <Jun Kai end>
