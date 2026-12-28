// Owner: Role 3, Jun Kai.
// The page on the wall: when it may be called stopped, and every case in which nothing may be said (maintenance/wallPresence.js),
// what the detection makes of it (maintenance/detector.js) and what the top of the Maintenance page and the Tree wall box say.
// All times are made up, so nothing here needs a clock, a database or a wall.
// Run with: node --test tests/unit/maintenanceWallPresence.test.js
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const wall = require('../../backend/features/maintenance/wallPresence');
const readiness = require('../../backend/features/maintenance/readiness');
const { detectPath } = require('../../backend/features/maintenance/detector');
const incidents = require('../../backend/features/aiops/incidents');
const { createRunner } = require('../../backend/features/maintenance/runner');
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const { withReadiness, tabletsCheck } = require('./helpers/readiness');
const mv = vm.runInThisContext(`(() => { ${fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceVerdict.js'), 'utf8')}\nreturn maintenanceVerdict; })()`, { filename: 'maintenanceVerdict.js' });

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-18T14:00:00+08:00');
const OPENED = NOW - 5 * HOUR;
const iso = (t) => new Date(t).toISOString();
// everything proved: open by its hours since 9 am, watched for an hour, the kiosk server checked a minute ago
const facts = (more) => ({ rows: [{ kind: '3d', age_ms: 12 * MIN }], watchedMs: HOUR, provedMs: HOUR, upMs: HOUR, open: true, hours: { since: OPENED, opened: true }, kiosk: { answers: true, checkedAt: iso(NOW - MIN) }, now: NOW, ...more });
const at = (age, more) => wall.judge(facts({ rows: [{ kind: '3d', age_ms: age }], ...more })).state;

test('a wall page is called stopped after ten minutes without its leaves, and not before', () => {
    assert.deepEqual(wall.judge(facts()), { state: 'silent', kind: '3d', lastAt: iso(NOW - 12 * MIN) });
    // the slowest healthy page asks every 190 s, so two missed asks and the third on its way still count as running
    assert.ok(wall.LIMIT_MS >= 3 * wall.ASK_MS, 'the limit is three asks of the slowest healthy page');
    assert.deepEqual([at(5 * MIN), at(3 * wall.ASK_MS), at(10 * MIN - 1), at(10 * MIN)], ['running', 'running', 'running', 'silent']);
});

test('never seen, seen before the opening, and long ago are three different answers', () => {
    assert.deepEqual(wall.judge(facts({ rows: [] })), { state: 'unused', kind: null, lastAt: null });
    // a page that ran yesterday evening and not since the opening at 9 am
    assert.deepEqual(wall.judge(facts({ rows: [{ kind: '2d', age_ms: 20 * HOUR }] })), { state: 'not-seen', kind: '2d', lastAt: iso(NOW - 20 * HOUR), opened: iso(OPENED) });
    // the first half hour after the opening is for switching things on
    const early = { hours: { since: NOW - 29 * MIN, opened: true } };
    assert.equal(at(20 * HOUR, early), 'waiting');
    assert.equal(at(20 * HOUR, { hours: { since: NOW - 30 * MIN, opened: true } }), 'not-seen');
    assert.equal(at(12 * MIN, early), 'silent', 'it ran since the opening, so it needs no time to start');
    // open day and night: there is no opening to name
    assert.equal(wall.judge(facts({ rows: [{ kind: '2d', age_ms: 30 * HOUR }], hours: { since: NOW - DAY, opened: false } })).opened, null);
    assert.deepEqual([at(7 * DAY), at(7 * DAY + 1)], ['not-seen', 'unused']);
});

test('a day that changes between the opening and now changes nothing', () => {
    const night = (date, hour, minute = 0) => Date.parse(`2026-12-${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);
    const policy = (id, start_time, end_time) => ({ id, schedule_name: 'P' + id, action: 'active', schedule_type: 'daily', start_time, end_time, is_active: true });
    // one policy over midnight, and two that meet there: the opening is 8 pm of the day before
    for (const list of [[policy(1, '20:00', '04:00')], [policy(1, '20:00', '00:00'), policy(2, '00:00', '04:00')]]) {
        const said = (now, last) => { const hours = readiness.hoursOf(list, now); assert.equal(hours.since, night(18, 20)); return wall.judge(facts({ now, hours, rows: [{ kind: '2d', age_ms: now - last }], kiosk: { answers: true, checkedAt: iso(now - MIN) } })); };
        assert.equal(said(night(19, 0, 5), night(18, 23, 56)).state, 'running');
        assert.deepEqual(said(night(19, 0, 5), night(18, 23, 55)), { state: 'silent', kind: '2d', lastAt: iso(night(18, 23, 55)) });
        assert.equal(said(night(19, 1), night(18, 20)).state, 'silent', 'it ran at the opening');
        assert.deepEqual(said(night(19, 1), night(18, 19, 59)), { state: 'not-seen', kind: '2d', lastAt: iso(night(18, 19, 59)), opened: iso(night(18, 20)) });
    }
    // the sentence names the day once it is another one
    const v = (now, last, state) => mv.verdict(withReadiness({ state: 'ok', alarms: 'on', faults: [], everySeconds: 300, lastRun: { at: iso(now - MIN), state: 'ok', steps: steps() }, openFaults: 0, wall: { state, kind: '2d', lastAt: iso(last), incidentId: null, quiet: null } }, { now }), { now }).text;
    assert.match(v(night(19, 0, 5), night(18, 23, 50), 'silent'), /for 15 minutes\.$/);
    assert.match(v(night(19, 1), night(18, 23, 50), 'silent'), /since Fri 11:50\Wpm\.$/i);
});

test('nothing is said about a wall that nobody needs now, or whose hours nobody has set', () => {
    assert.equal(at(12 * MIN, { open: false }), 'closed');
    assert.equal(at(12 * MIN, { hours: null }), 'no-hours');
    assert.equal(at(12 * MIN, { treeShown: false }), 'no-tree');
    assert.equal(at(12 * MIN, { recording: false }), 'off');
    assert.equal(at(MIN, { open: false }), 'running', 'a page that runs is told as it is');
});

test('what could not be read is an answer of its own, never none and never stopped', () => {
    assert.equal(wall.judge(facts({ rows: null })).state, 'unread');
    assert.equal(wall.judge(facts({ rows: undefined })).state, 'unread');
    assert.deepEqual([at(12 * MIN, { open: null }), at(12 * MIN, { hours: undefined })], ['unread', 'unread']);
    // the clock was set back: a load from after now
    assert.deepEqual([at(-61 * SEC), at(-30 * SEC)], ['unread', 'running']);
    // beside it the other tree: a page that runs is still seen, an old one proves nothing
    const two = (a, b) => wall.judge(facts({ rows: [{ kind: '2d', age_ms: a }, { kind: '3d', age_ms: b }] }));
    assert.deepEqual([two(-HOUR, MIN).state, two(-HOUR, MIN).kind, two(-HOUR, 12 * MIN).state], ['running', '3d', 'unread']);
    // a row without a time, or of something else, is no wall
    assert.equal(wall.judge(facts({ rows: [{ kind: '3d', age_ms: null }, { kind: 'x', age_ms: 5 }, null] })).state, 'unused');
});

test('with the two kinds of tree the one seen last counts', () => {
    const two = (a, b) => { const r = wall.judge(facts({ rows: [{ kind: '2d', age_ms: a }, { kind: '3d', age_ms: b }] })); return [r.state, r.kind]; };
    assert.deepEqual(two(MIN, 3 * HOUR), ['running', '2d'], 'the display was changed to the 2D tree three hours ago');
    assert.deepEqual(two(3 * HOUR, 12 * MIN), ['silent', '3d']);
});

test('a wall is only stopped when the kiosk server worked after the page should have asked again', () => {
    const with_ = (kiosk, more) => at(12 * MIN, { kiosk, ...more });
    assert.equal(with_(null), 'waiting');
    assert.equal(with_({ answers: false, checkedAt: iso(NOW - MIN) }), 'waiting');
    assert.equal(with_({ answers: null, checkedAt: null }), 'waiting');
    assert.equal(with_({ answers: true, checkedAt: null }), 'waiting');
    const last = NOW - 12 * MIN;
    assert.equal(with_({ answers: true, checkedAt: iso(last + wall.ASK_MS - 1) }), 'waiting', 'this check ran before the next ask was due');
    assert.equal(with_({ answers: true, checkedAt: iso(last + wall.ASK_MS) }), 'silent');
    // one passed check is one moment: a page that waited for the server first needs time to ask again
    const good = { answers: true, checkedAt: iso(NOW - MIN) };
    assert.deepEqual([with_(good, { provedMs: 0 }), with_(good, { provedMs: wall.ASK_MS - 1 }), with_(good, { provedMs: wall.ASK_MS })], ['waiting', 'waiting', 'silent']);
    assert.deepEqual([at(12 * MIN, { watchedMs: 10 * MIN - 1 }), at(12 * MIN, { watchedMs: 0 }), at(12 * MIN, { watchedMs: 10 * MIN })], ['waiting', 'waiting', 'silent']);
});

test('a page that ran only for some minutes is no wall that staff expect', () => {
    const ran = (stay, age = 12 * MIN) => wall.judge(facts({ rows: [{ kind: '2d', age_ms: age, stay_ms: stay }] })).state;
    assert.deepEqual([ran(MIN), ran(10 * MIN - 1), ran(10 * MIN), ran(null)], ['brief', 'brief', 'silent', 'silent']);
    assert.deepEqual([ran(MIN, 20 * HOUR), ran(0, 5 * SEC)], ['brief', 'running']);
    // a wall that ran for long before is no short visit: it stops like any other
    const known = (stay, age = 12 * MIN) => wall.judge(facts({ ranLong: true, rows: [{ kind: '2d', age_ms: age, stay_ms: stay }] }));
    assert.deepEqual([known(MIN).state, known(MIN, 20 * HOUR).state], ['silent', 'not-seen']);
    // young: the page has not run for ten minutes yet
    assert.deepEqual([known(10 * MIN - 1, MIN).young, known(10 * MIN, MIN).young, known(null, MIN).young, known(MIN).young], [true, undefined, undefined, undefined]);
});

test('a wall that stops again some minutes after it was loaded again is told again', async () => {
    const w = world();
    await w.watch.look();
    await w.go(60 * MIN, true); await w.go(12 * MIN);
    assert.equal(w.state(), 'silent');
    // F5 on the wall: the recording starts a new stay, and the page ends five minutes later
    w.began = w.t;
    await w.go(5 * MIN, true);
    assert.deepEqual([w.state(), w.watch.state().young], ['running', true]);
    await w.go(12 * MIN);
    assert.equal(w.state(), 'silent');
    // the last long run is a week ago: a page of some minutes is only a visit again
    w.pass(7 * DAY); w.last = w.t - 2 * MIN; w.began = w.t - 3 * MIN;
    await w.go(12 * MIN);
    assert.equal(w.state(), 'brief');
    // a server that never saw the wall run for long
    const fresh = world();
    fresh.began = fresh.last - 5 * MIN;
    await fresh.watch.look(); await fresh.go(20 * MIN);
    assert.equal(fresh.state(), 'brief');
});

test('a check that could not save says nothing about the wall, because the time of its load is saved in the same database', () => {
    assert.deepEqual([at(12 * MIN, { saves: false }), at(MIN, { saves: false })], ['waiting', 'running']);
});

test('why it is too early to say more comes with the answer', () => {
    const why = (more, age = 12 * MIN) => wall.judge(facts({ rows: [{ kind: '2d', age_ms: age }], ...more })).why;
    assert.deepEqual([why({ watchedMs: 0 }), why({ provedMs: 0 }), why({ kiosk: null }), why({ saves: false }), why({ hours: { since: NOW - MIN } }, 2 * HOUR), why({ upMs: 29 * MIN }, 20 * HOUR), why({})],
        ['looks', 'kiosk', 'kiosk', 'database', 'opening', 'opening', undefined]);
    assert.equal(at(12 * MIN, { upMs: 0 }), 'silent', 'a wall that ran since the opening needs no time to be switched on');
});

// a watch on made up clocks: go(ms) lets time pass with a look every minute
function world() {
    const w = { t: NOW, tick: 5000, last: NOW - MIN, reads: 0, broken: false, open: true, hours: { since: OPENED, opened: true }, kiosk: true, saves: true, checkedAt: () => w.t - 30 * SEC };
    w.watch = wall.createWatch({
        now: () => w.t, mono: () => w.tick,
        read: async () => { w.reads++; if (w.broken) throw new Error('down'); return [{ kind: '3d', age_ms: w.t - w.last, stay_ms: w.began ? w.last - w.began : 20 * HOUR }]; },
        facts: () => ({ open: w.open, hours: w.hours, saves: w.saves, kiosk: { answers: w.kiosk, checkedAt: iso(w.checkedAt()) } })
    });
    w.pass = (ms) => { w.t += ms; w.tick += ms; };
    w.go = async (ms, runs = false) => { for (let left = ms; left > 0; left -= MIN) { w.pass(MIN); if (runs) w.last = w.t - 5 * SEC; await w.watch.look(); } };
    w.state = () => w.watch.state().state;
    return w;
}

test('a wall that was just opened is known within 5 seconds, whatever was known before', async () => {
    const before = {
        brief: async (w) => { w.last = NOW - 40 * MIN; w.began = w.last - 6 * MIN; await w.watch.look(); await w.go(20 * MIN); },
        waiting: async (w) => { w.last = NOW - 40 * MIN; await w.watch.look(); await w.go(2 * MIN); },
        closed: async (w) => { w.last = NOW - 40 * MIN; w.open = false; await w.watch.look(); await w.go(2 * MIN); },
        'no-hours': async (w) => { w.last = NOW - 40 * MIN; w.hours = null; await w.watch.look(); await w.go(2 * MIN); },
        // it stopped some minutes ago, which is too short to say so, but its last load is from before a new sign off
        running: async (w) => { await w.watch.look(); await w.go(5 * MIN); }
    };
    for (const [state, make] of Object.entries(before)) {
        const w = world();
        await make(w);
        assert.equal(w.state(), state);
        w.last = w.t;
        const { state: is, lastAt } = await w.watch.sure();
        assert.deepEqual([is, lastAt], ['running', iso(w.t)], state);
    }
    // one that did not load since then becomes no look, or a kiosk server that is away for a moment costs what the looks proved
    const w = world();
    await w.watch.look(); await w.go(30 * MIN, true); await w.go(9 * MIN);
    w.kiosk = false;
    assert.equal((await w.watch.sure()).state, 'running');
    w.kiosk = true;
    await w.go(MIN);
    assert.equal(w.state(), 'silent');
});

test('a server that has just started does not say that nobody uses a wall: the recording can have been off until then', async () => {
    const w = world();
    w.last = NOW - 9 * 24 * HOUR;
    await w.watch.look();
    const said = ({ state, why, lastAt }) => [state, why, lastAt];
    assert.deepEqual(said(w.watch.state()), ['waiting', 'looks', null]);
    await w.go(9 * MIN);
    assert.equal(w.state(), 'waiting');
    await w.go(MIN);
    assert.equal(w.state(), 'unused');
    assert.deepEqual([wall.judge(facts({ rows: [], upMs: 0 })).state, wall.judge(facts({ rows: [], upMs: 0, recording: false })).state], ['waiting', 'off']);
});

test('a wall that would be said to have stopped is looked at once more first', async () => {
    const w = world();
    await w.watch.look();
    await w.go(30 * MIN, true);
    await w.go(12 * MIN);
    w.last = w.t; // somebody opens the page again
    const reads = w.reads;
    assert.deepEqual([w.state(), (await w.watch.sure()).state, w.reads], ['silent', 'running', reads + 2]);
    w.pass(5000);
    await w.watch.sure();
    assert.equal(w.reads, reads + 2, 'one that runs is not asked again');
    // it still does not run: many pages ask once in 5 seconds, and nothing that the looks have proved is lost
    await w.go(12 * MIN);
    w.reads = 0;
    assert.deepEqual((await Promise.all([1, 2, 3].map(() => w.watch.sure()))).map((s) => s.state).concat(w.reads), ['silent', 'silent', 'silent', 1]);
    w.pass(4999);
    await w.watch.sure();
    assert.equal(w.reads, 1);
    w.pass(1);
    w.broken = true;
    assert.deepEqual([(await w.watch.sure()).state, w.reads], ['silent', 2], 'a reading that failed');
    w.broken = false;
    w.pass(5000);
    const asks = w.watch.sure();
    w.kiosk = false;
    await asks;
    w.kiosk = true;
    assert.equal(w.state(), 'silent', 'the kiosk server was away for a moment');
});

test('a page that stops is found after ten minutes, and one that loads again ends it at once', async () => {
    const w = world();
    assert.deepEqual(w.watch.state(), { state: 'waiting', kind: null, lastAt: null, why: 'start' }, 'before the first look nothing is known');
    await w.watch.look();
    await w.go(30 * MIN, true);
    assert.equal(w.state(), 'running');
    await w.go(9 * MIN);
    assert.equal(w.state(), 'running');
    await w.go(MIN);
    assert.equal(w.state(), 'silent');
    assert.equal(w.watch.state().lastAt, iso(w.last), 'the time of the last load, not of the look');
    // between two looks the time goes on
    w.pass(MIN / 2);
    assert.equal(w.watch.state().lastAt, iso(w.last));
    await w.go(MIN, true);
    assert.equal(w.state(), 'running');
});

test('after a start of the server, an outage, a sleep or a clock that jumps, the wall gets its ten minutes again', async () => {
    const stopped = async () => { const w = world(); w.last = NOW - 40 * MIN; await w.watch.look(); await w.go(20 * MIN); assert.equal(w.state(), 'silent'); return w; };
    // a start: the wall can have been silent only because nothing answered it
    const fresh = world();
    fresh.last = NOW - 40 * MIN;
    await fresh.watch.look();
    assert.equal(fresh.state(), 'waiting');
    await fresh.go(9 * MIN);
    assert.equal(fresh.state(), 'waiting');
    await fresh.go(MIN);
    assert.equal(fresh.state(), 'silent');
    // each of these makes a hole; the first look after it can not call the wall stopped
    const holes = {
        'the database did not answer': async (w) => { w.broken = true; await w.go(2 * MIN); assert.equal(w.state(), 'unread'); w.broken = false; await w.go(MIN); },
        'the kiosk server did not answer': async (w) => { w.kiosk = false; await w.go(2 * MIN); assert.equal(w.state(), 'waiting'); w.kiosk = true; await w.go(MIN); },
        'the check could not save': async (w) => { w.saves = false; await w.go(2 * MIN); assert.equal(w.state(), 'waiting'); w.saves = true; await w.go(MIN); },
        'whether the kiosk is open could not be read': async (w) => { w.open = null; await w.go(2 * MIN); assert.equal(w.state(), 'unread'); w.open = true; await w.go(MIN); },
        'the hours could not be read': async (w) => { w.hours = undefined; await w.go(2 * MIN); assert.equal(w.state(), 'unread'); w.hours = { since: OPENED, opened: true }; await w.go(MIN); },
        'the PC slept with its steady clock running': async (w) => { w.pass(4 * MIN); assert.equal(w.state(), 'unread'); await w.go(MIN); },
        'the PC slept with its steady clock standing still': async (w) => { w.t += HOUR; assert.equal(w.state(), 'unread'); await w.go(MIN); },
        'the clock was set forward': async (w) => { w.t += 11 * MIN; await w.watch.look(); },
        'the clock was set back': async (w) => { w.t -= 11 * MIN; await w.watch.look(); }
    };
    for (const [name, hole] of Object.entries(holes)) {
        const w = await stopped();
        await hole(w);
        assert.equal(w.state(), 'waiting', name);
        await w.go(9 * MIN);
        assert.equal(w.state(), 'waiting', name + ', nine minutes later');
        await w.go(MIN);
        assert.equal(w.state(), 'silent', name + ', ten minutes later');
    }
    // small corrections of the clock are no jump
    const w = await stopped();
    w.t += 20 * SEC;
    await w.go(MIN);
    assert.equal(w.state(), 'silent');
});

test('hours that were changed during the day count from the opening that a look saw', async () => {
    // the plan says open since 9 am, but the kiosk was closed until now: the wall gets its half hour, and no incident
    for (const shut of [{ open: false }, { hours: null }]) {
        const w = world();
        w.last = NOW - 3 * HOUR;
        Object.assign(w, shut);
        await w.watch.look();
        await w.go(40 * MIN);
        Object.assign(w, { open: true, hours: { since: OPENED, opened: true } });
        await w.go(MIN);
        const from = w.t;
        await w.go(29 * MIN);
        assert.deepEqual([w.state(), w.watch.state().why], ['waiting', 'opening']);
        await w.go(MIN);
        assert.deepEqual([w.state(), w.watch.state().opened], ['not-seen', iso(from)]);
        // a page that ran after that opening and stopped is a stopped one
        await w.go(5 * MIN, true);
        await w.go(11 * MIN);
        assert.equal(w.state(), 'silent');
    }
    // open day and night by its hours: the opening that a look saw is still one to name
    const always = world();
    always.last = NOW - 3 * HOUR;
    Object.assign(always, { open: false, hours: { since: NOW - DAY, opened: false } });
    await always.watch.look();
    await always.go(MIN);
    always.open = true;
    await always.go(MIN);
    const seen = always.t;
    await always.go(31 * MIN);
    assert.deepEqual([always.state(), always.watch.state().opened], ['not-seen', iso(seen)]);
    // the clock is set back after such an opening: its time lies ahead now and counts no more
    always.t -= 2 * HOUR;
    await always.watch.look();
    await always.go(5 * MIN, true);
    await always.go(12 * MIN);
    assert.equal(always.state(), 'silent');
    // a server that started a minute ago does not know whether somebody is just switching the wall on
    const w = world();
    w.last = NOW - 20 * HOUR;
    await w.watch.look();
    await w.go(29 * MIN);
    assert.deepEqual([w.state(), w.watch.state().why], ['waiting', 'opening']);
    await w.go(MIN);
    assert.equal(w.state(), 'not-seen');
});

test('a kiosk server that was away between two checks is not told as a wall that stopped', async () => {
    // checks once an hour: one just before the outage, one just after it. The page asks again within its next 190 seconds
    const w = world();
    let checked = NOW;
    w.checkedAt = () => checked;
    await w.watch.look();
    await w.go(20 * MIN, true);
    await w.go(12 * MIN);
    assert.deepEqual([w.state(), w.watch.state().why], ['waiting', 'kiosk']);
    checked = w.t;
    assert.equal(w.state(), 'waiting', 'the check passed just now, and no look knows of it yet');
    await w.go(4 * MIN);
    assert.equal(w.state(), 'waiting', 'the first look that knew of the check was three minutes ago');
    await w.go(MIN);
    const gone = w.state();
    await w.go(MIN, true);
    assert.deepEqual([gone, w.state()], ['silent', 'running']);
    // a new load starts the proof again
    await w.go(11 * MIN);
    assert.deepEqual([w.state(), w.watch.state().why], ['waiting', 'kiosk']);
});

test('one look at a time, and a look that never ends says nothing', async () => {
    let reads = 0, t = NOW, tick = 0;
    const watch = wall.createWatch({ now: () => t, mono: () => tick, read: () => { reads++; return reads === 1 ? Promise.resolve([{ kind: '2d', age_ms: 0 }]) : new Promise(() => {}); }, facts: () => ({ open: true, hours: { since: OPENED }, kiosk: { answers: true, checkedAt: iso(t) } }) });
    await watch.look();
    assert.equal(watch.state().state, 'running');
    watch.look();
    watch.look();
    await Promise.resolve();
    assert.equal(reads, 2);
    t += 4 * MIN; tick += 4 * MIN;
    assert.equal(watch.state().state, 'unread', 'the last answer is too old to call the page running');
});

test('only a saved 2D layout without a tree has no leaves to wait for', () => {
    const layout = (...kinds) => ({ layoutSettings: { wallItems: kinds.map((kind) => ({ kind })) } });
    assert.deepEqual([wall.treeShown(layout('tree', 'pulse'), '2d'), wall.treeShown(layout('pulse'), '2d'), wall.treeShown(layout(), '2d')], [true, false, false]);
    assert.equal(wall.treeShown(layout('pulse'), '3d'), true, 'the 3D wall has no layout');
    assert.deepEqual([wall.treeShown({}, '2d'), wall.treeShown(null, '2d'), wall.treeShown({ layoutSettings: { wallItems: null } }, '2d')], [true, true, true]);
});

// ---- the detection ----

const okRun = (age) => ({ at: iso(NOW - age), trigger: 'timer', steps: ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, state: 'ok', summary: 'ok' })) });
const detect = (state, more) => detectPath({ path: { runs: [okRun(6 * MIN), okRun(MIN)], intervalSeconds: 300, lastRunAt: iso(NOW - MIN), wall: state && { state, kind: '3d', lastAt: iso(NOW - 12 * MIN), ...more } }, health: null, now: NOW, sensitivity: 3 });

test('only a wall that stopped opens an incident, as a warning, with no number that gets old', () => {
    const { findings } = detect('silent');
    assert.equal(findings.length, 1);
    assert.deepEqual([findings[0].step, findings[0].severity, findings[0].title], ['wall', 'warn', 'Wall screen stopped loading its leaves']);
    assert.equal(findings[0].evidence.since, iso(NOW - 12 * MIN));
    assert.equal(findings[0].evidence.value, undefined);
    assert.equal(findings[0].evidence.summary, 'No wall page has loaded its leaves since 1:48 pm');
    assert.match(findings[0].explanation, /^The 3D tree page on the wall last loaded its leaves at 1:48 pm \(Singapore time\)/);
    assert.doesNotMatch(findings[0].title + findings[0].explanation, /minutes ago|screen is off|nobody sees/);
    for (const state of ['running', 'not-seen', 'waiting', 'brief', 'closed', 'no-hours', 'no-tree', 'unused', 'off', 'unread']) assert.deepEqual(detect(state).findings, [], state);
});

test('an open incident of the wall ends when a page has run for ten minutes, or when nobody watches the wall any more', () => {
    const says = (state, more) => { const r = detect(state, more); return ['held', 'still', 'unread'].filter((k) => r[k].includes('path:fault:wall')).join(); };
    assert.equal(says('running'), '', 'nothing holds it, so it closes');
    assert.equal(says('running', { young: true }), 'held', 'the page can stop again in the next minutes');
    assert.equal(says('not-seen'), 'still');
    for (const state of ['waiting', 'closed', 'unread', 'brief']) assert.equal(says(state), 'held', state);
    for (const state of ['no-hours', 'no-tree', 'unused', 'off']) assert.equal(says(state), 'unread', state);
    assert.equal(says(null), 'held', 'the look itself failed');
    // the kiosk server and the page of the other tests know nothing about a wall
    const plain = { runs: [okRun(6 * MIN), okRun(MIN)], intervalSeconds: 300, lastRunAt: iso(NOW - MIN) };
    assert.deepEqual(detectPath({ path: plain, health: null, now: NOW }).held, []);
});

test('the wall is no part of the sign off: it is no fault of the check, and its false alarms do not make the check less sensitive', async () => {
    const stopped = { state: 'silent', kind: '3d', lastAt: iso(NOW - 12 * MIN) };
    let t = NOW;
    const step = async () => ({ state: 'ok', ms: 1, summary: 'ok', detail: null });
    const runner = createRunner({ now: () => t, getWall: () => stopped, steps: { start: step, db: step, questions: step, save: step, mail: step } });
    runner.start();
    try {
        await runner.runNow({}); t += 5 * MIN; await runner.runNow({});
        assert.deepEqual(runner.pathInput().wall, stopped);
        assert.deepEqual([runner.status().faults, runner.status().state], [[], 'ok']);
    } finally { runner.stop(); }
    const broken = createRunner({ getWall: () => { throw new Error('x'); } });
    assert.equal(broken.pathInput().wall, null, 'an error there never stops the detection');
    assert.equal(incidents.touchesSignOff({ detector: 'path', fingerprint: 'path:fault:wall' }), false);
    assert.equal(incidents.touchesSignOff({ detector: 'path', fingerprint: 'path:fault:save' }), true);
    const store = incidents.memoryStore();
    for (const subject of ['wall', 'save']) await store.insert({ detector: 'path', kind: 'fault', subject, severity: 'warn', title: subject, explanation: '', evidence: {}, fingerprint: 'path:fault:' + subject, status: 'resolved', opened_at: iso(NOW), last_seen_at: iso(NOW), resolved_at: iso(NOW), occurrences: 1, verdict: 'false-alarm', verdict_at: iso(NOW) });
    assert.equal((await store.verdicts('path', NOW - DAY)).length, 1);
});

test('the built in rules name the page on the wall, not a step that visitors need', async () => {
    const f = detect('silent').findings[0];
    const said = require('../../backend/features/aiops/advisor').ruleAdvice({ detector: 'path', kind: 'fault', subject: 'wall', severity: f.severity, title: f.title, evidence: f.evidence });
    assert.match(JSON.stringify(said), /The page on the wall stopped loading its leaves\. A sign off does not need it\./);
    assert.match(JSON.stringify(said), /A person has to look at the page on the wall\./);
    assert.doesNotMatch(JSON.stringify(said), /step that visitors need/);
});

// ---- the page ----

const steps = () => [['start', { open: true }], ['db', null], ['questions', null], ['save', null], ['mail', null]].map(([key, detail]) => ({ key, state: 'ok', ms: 9, summary: 'ok', detail }));
const page = (w, more, how) => withReadiness({ state: 'ok', note: null, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: { at: iso(NOW - 2 * MIN), state: 'ok', steps: steps() }, openFaults: 0, kioskServer: { answers: true, open: true, checkedAt: iso(NOW - MIN), stale: false },
    wall: { kind: '3d', lastAt: iso(NOW - 12 * MIN), incidentId: null, quiet: null, ...w }, ...more }, { now: NOW, ...how });
const say = (w, more, opts, how) => mv.verdict(page(w, more, how), { now: NOW, ...opts });

test('the sentence at the top names the wall as the second fact, and never when it is not proved', () => {
    const v = say({ state: 'silent', incidentId: 7 });
    assert.deepEqual([v.s, v.pill, v.text, v.incidentId], ['warn', 'Needs a look', 'Visitors can sign off, but the wall screen has not loaded its leaves for 12 minutes.', 7]);
    assert.match(v.sub, /press F5\. If that does not help, open localhost:3003\/tree there\.$/);
    // what is not known stays in the line below
    const gaps = mv.verdict(page({ state: 'silent' }, { alarms: 'detection-off' }, { tablets: null }), { now: NOW });
    assert.match(gaps.sub, /there\. Fault alarms are off\.$/);
    assert.match(say({ state: 'silent' }, {}, {}, { tablets: tabletsCheck([20 * 3600]) }).sub, /there\. No tablet has reported today\.$/);
    assert.equal(say({ state: 'silent' }, {}, {}, { tablets: null }).text, 'The sign off checks passed, but the wall screen has not loaded its leaves for 12 minutes.');
    assert.match(say({ state: 'silent', lastAt: iso(NOW - 2 * HOUR) }).text, /leaves since 12:00\Wpm\.$/i);
    assert.match(say({ state: 'not-seen', lastAt: iso(NOW - 20 * HOUR) }).text, /leaves since Thu 6:00\Wpm\.$/i);
    assert.match(say({ state: 'not-seen', lastAt: iso(NOW - 6.5 * DAY) }).text, /leaves since 12 Dec\.$/, 'a weekday alone would name the wrong week');
    const calm = 'Visitors can sign off.';
    for (const state of ['running', 'waiting', 'brief', 'closed', 'no-hours', 'no-tree', 'unused', 'off', 'unread']) assert.equal(say({ state }).text, calm, state);
    // marked as a false alarm: the sentence stays calm, and the line under it still says what is so
    const marked = say({ state: 'silent', quiet: { id: 3, by: 'a', at: iso(NOW) } });
    assert.deepEqual([marked.s, marked.text], ['ok', calm]);
    assert.match(marked.sub, /The wall screen has not loaded its leaves for 12 minutes, and that was marked as a false alarm\.$/);
    // without an incident of its own the button must not open the one of another fault
    assert.deepEqual([say({ state: 'silent', incidentId: 7 }).alone, say({ state: 'silent' }).alone, say({ state: 'not-seen' }).alone], [false, true, true]);
    assert.equal(say({ state: 'silent', lastAt: null }).text, calm);
});

test('anything worse keeps the sentence, and the wall stands behind it', () => {
    const slow = say({ state: 'silent' }, {}, { open: { id: 4, text: 'the database is slow', sub: 'Database slow.' } });
    assert.deepEqual([slow.text, slow.incidentId], ['Visitors can sign off, but the database is slow.', 4]);
    assert.match(slow.sub, /The wall screen has not loaded its leaves for 12 minutes\.$/);
    // the kiosk server is the reason then, and its own sentence says so
    for (const more of [{ kioskDown: { id: 2, since: iso(NOW - HOUR) } }, { kioskServer: { answers: false, open: true, checkedAt: iso(NOW - MIN), stale: false } }]) {
        const down = say({ state: 'silent' }, more);
        assert.match(down.text, /the kiosk server (does not answer|is not answering)\.$/);
        assert.doesNotMatch(down.sub, /has not loaded its leaves/);
    }
    const fixing = say({ state: 'silent' }, { kioskDown: { id: 2 } }, { kiosk: { id: 2, fixing: true, sub: 'The fix runs.' } });
    assert.deepEqual([fixing.s, fixing.sub], ['fixing', 'The fix runs.']);
    const lost = mv.verdict(page({ state: 'silent' }), { now: NOW, failed: true });
    assert.doesNotMatch(lost.text + lost.sub, /wall/, 'an answer that did not come says nothing about the wall');
});

test('after a kiosk server that is back, the wall is named only with a load from after the fault', () => {
    const back = (w) => say(w, { kioskDown: { id: 2, since: iso(NOW - HOUR), gone: true } });
    const seen = back({ state: 'running', lastAt: iso(NOW - MIN) });
    assert.equal(seen.text, 'Visitors can sign off, and the kiosk server is back up.');
    assert.match(seen.sub, /A wall page loaded its leaves at 1:59\Wpm\.$/i);
    assert.doesNotMatch(back({ state: 'running', lastAt: iso(NOW - 61 * MIN) }).sub, /wall page/);
    assert.doesNotMatch(back({ state: 'waiting' }).sub, /wall page/);
    assert.equal(back({ state: 'silent' }).text, 'Visitors can sign off, but the wall screen has not loaded its leaves for 12 minutes.', 'good news never covers a problem');
});

test('beside every button of the admin page that opens the tree stands the address of the wall', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    const buttons = [...html.matchAll(/data-tree-tab="rpx-tree"/g)].map((found) => found.index);
    assert.equal(buttons.length, 2);
    for (const at of buttons) assert.ok(html.slice(at, html.indexOf('ui-help', at) + 260).includes('opens http://localhost:3003/tree on the server PC'));
});

test('the Tree wall box says what a wall page showed, and not that the screen is on', () => {
    const box = (w, more, health = [{ key: 'kiosk', status: 'ok' }]) => mv.nodes(page(w, more), health, NOW).tree;
    const runs = box({ state: 'running', lastAt: iso(NOW - MIN) });
    assert.deepEqual([runs.s, runs.k], ['ok', undefined]);
    assert.match(runs.line, /^Loaded 1:59\Wpm$/i);
    assert.match(runs.title, /not that the screen is on/);
    assert.deepEqual([box({ state: 'silent' }).s, box({ state: 'silent' }).line], ['warn', 'Leaves stopped']);
    assert.deepEqual([box({ state: 'not-seen' }).s, box({ state: 'not-seen' }).line], ['warn', 'Not seen yet']);
    for (const state of ['waiting', 'brief', 'closed', 'no-hours', 'no-tree', 'unused', 'unread']) assert.deepEqual([box({ state }).s, box({ state }).k], ['idle', 'unknown'], state);
    assert.match(box({ state: 'waiting', why: 'kiosk' }).title, /waits until the kiosk server is known to work/);
    assert.doesNotMatch(box({ state: 'waiting', why: 'start', lastAt: null }).title, /10 minutes/, 'nothing was read yet');
    assert.match(box({ state: 'not-seen', opened: iso(OPENED) }).title, /since the kiosk opened\./);
    assert.match(box({ state: 'not-seen', opened: null, quiet: { id: 3 } }).title, /in the last 24 hours\..* It was marked as a false alarm\. Only a page/);
    // a page that was opened at the address of the admin server is never seen, so the right address stands with every "not there"
    for (const state of ['silent', 'not-seen', 'unused']) assert.match(box({ state }).title, /localhost:3003\/tree on the server PC counts\.$/, state);
    for (const state of ['running', 'waiting', 'brief', 'closed', 'no-tree', 'unread']) assert.doesNotMatch(box({ state }).title, /3003/, state);
    assert.equal(box({ state: 'unread' }).line, 'Could not be read');
    // marked as a false alarm: out of the sentence, but the box still shows what is so
    assert.equal(box({ state: 'silent', quiet: { id: 3 } }).s, 'warn');
    // nothing recorded, or a moment of the playback without the field: as before
    assert.equal(box({ state: 'off' }).line, 'Not monitored');
    const before = page({});
    delete before.wall;
    assert.equal(mv.nodes(before, [], NOW).tree.line, 'Not monitored');
    // a kiosk server that was seen down explains the wall
    assert.equal(box({ state: 'running' }, {}, [{ key: 'kiosk', status: 'down' }]).k, 'expected');
});
// <Jun Kai end>
