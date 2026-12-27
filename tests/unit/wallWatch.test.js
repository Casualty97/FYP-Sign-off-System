// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Unit tests for the live twin's wall watch (backend/features/trace/wallWatch.js): which requests count as a live wall
// screen, when a leaf is new to a screen, and that nothing going wrong in it can break GET /api/tree. A fake store
// records the writes, so no database is used. Run: npm run test:unit
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// GET /api/tree reads the leaves the Visitor Data Archive kept through backend/core/db's pool: a fake one here (as in
// treeBadges.test.js), so the real pool is never opened
const dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { promise: () => ({ query: async () => [[]] }) } } };

const wallWatch = require('../../backend/features/trace/wallWatch');
const { createWallWatch, wallKind, AWAY_MS, FRESH_MS, SLACK_MS } = wallWatch;

const WALL = 'http://127.0.0.1:3003';
const asked = (page) => ({ headers: { referer: `${WALL}${page}` } });
const leaf = (id, made = '2026-12-08T09:00:00.000Z', more = {}) => ({ id, created_at: new Date(made), ...more });

// a wall watch with a fake store and clock; writes lists every write as [what, kind, ...]. The clock starts an hour
// after the leaves above were made, as on a real wall.
function watcher({ watching = true, tracingOn } = {}) {
    const writes = [];
    const clock = { at: Date.parse('2026-12-08T10:00:00.000Z') };
    const store = {
        wallSeen: (kind, id, createdAt) => { writes.push(['seen', kind, id, createdAt]); return Promise.resolve(); },
        wallScreen: (kind, restarted) => { writes.push(['screen', kind, restarted]); return Promise.resolve(); },
        wallLost: (kind) => { writes.push(['lost', kind]); return Promise.resolve(); }
    };
    const watch = createWallWatch(store, { now: () => clock.at, ...(tracingOn ? { tracingOn } : {}) });
    if (watching) watch.watch();
    return { watch, writes, clock, seen: () => writes.filter((write) => write[0] === 'seen') };
}

test('only the live 2D and 3D wall screens count, known by the address of the page that asked', () => {
    const kinds = {
        '/tree': '2d', '/tree/': '2d', '/TREE': '2d', '/tree?v=2': '2d',
        '/3dTree': '3d', '/3dtree/': '3d', '/3dTree?quality=low&orbit=off&weather=live&clean=1': '3d',
        '/tree?demoFall=1&leaves=40': null, '/tree?demoYears=1': null, '/tree?demoLanding=1': null, '/3dTree?demo=7': null,
        '/3dTree?embed=1': null, '/3dTree?EMBED=1': null, '/3dTree?viewEditor=1&clean=1': null, '/3dTree?capture2d=1': null,
        // a wall with a saved layout (Wall Studio) shows its tree in this frame, and only the frame asks for the leaves
        '/tree/?tile=tree': '2d', '/tree?tile=pulse': null, '/tree/?tile=tree&draft=1': null, '/tree?draft=1': null, '/tree?preview=1': null, '/tree?year=2025': null,
        '/tree-demo': null, '/tree-preview/2d?draft=1': null, '/tree/tree.html': null, '/3dTree/3dTree.html': null,
        '/feedback': null, '/feedback/': null, '/admin': null, '/': null,
        '/constructor': null, '/__proto__': null, '/toString': null
    };
    for (const [page, kind] of Object.entries(kinds)) assert.equal(wallKind(asked(page)), kind, page);
    assert.equal(wallKind({ headers: { referrer: `${WALL}/3dTree` } }), '3d', 'the header spelled the other way');
    const odd = ['', 'not an address', 'x:constructor', 'x:__proto__', 'x:toString'].map((referer) => ({ headers: { referer } }));
    for (const req of [{}, { headers: {} }, ...odd, { headers: { referer: ['x'] } }]) {
        assert.equal(wallKind(req), null, JSON.stringify(req));
    }
});

test('a screen\'s first load stamps none of the older leaves it gets; a leaf new to it is stamped once, for each kind of screen', () => {
    const { watch, writes, clock, seen } = watcher();
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.deepEqual(writes, [['screen', '2d', true]], 'a start, and no leaf: these were on the screen already');
    clock.at += 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.equal(seen().length, 0);
    clock.at += 1000;
    const made = '2026-12-08T09:30:00.000Z';
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3, made)], true);
    assert.deepEqual(seen(), [['seen', '2d', 3, new Date(made)]]);
    clock.at += 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3, made)], true);
    assert.equal(seen().length, 1, 'stamped once');
    // the 3D screen starts with leaf 3 already on it, then gets leaf 4 like the 2D screen does
    watch.saw(asked('/3dTree'), [leaf(1), leaf(2), leaf(3, made)], true);
    assert.deepEqual(writes.at(-1), ['screen', '3d', true]);
    clock.at += 1000;
    watch.saw(asked('/3dTree?quality=low'), [leaf(1), leaf(2), leaf(3, made), leaf(4)], true);
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3, made), leaf(4)], true);
    assert.deepEqual(seen().slice(1).map((write) => write.slice(0, 3)), [['seen', '3d', 4], ['seen', '2d', 4]]);
});

test('demo copies, previews, other years and pages that are not walls change nothing, so the real wall still stamps the leaf', () => {
    const { watch, writes, clock, seen } = watcher();
    watch.saw(asked('/tree'), [leaf(1)], true);
    clock.at += 1000;
    for (const page of ['/tree?demoFall=1', '/tree?tile=pulse', '/3dTree?embed=1', '/tree-preview/2d?draft=1', '/feedback']) {
        watch.saw(asked(page), [leaf(1), leaf(2)], true);
    }
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], false);
    watch.saw({}, [leaf(1), leaf(2)], true);
    assert.deepEqual(writes, [['screen', '2d', true]]);
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.deepEqual(seen().map((write) => write.slice(0, 3)), [['seen', '2d', 2]]);
});

test('nothing is written by a server that does not watch, with SIGNOFF_TRACE=off, or for an answer that is not a list', () => {
    const quiet = watcher({ watching: false });
    quiet.watch.saw(asked('/tree'), [leaf(1)], true);
    quiet.clock.at += 1000;
    quiet.watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.deepEqual(quiet.writes, [], 'server.js never calls watch()');

    const before = process.env.SIGNOFF_TRACE;
    process.env.SIGNOFF_TRACE = 'off';
    try {
        const off = watcher();
        off.watch.saw(asked('/tree'), [leaf(1)], true);
        off.clock.at += 1000;
        off.watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
        assert.deepEqual(off.writes, []);
    } finally {
        if (before === undefined) delete process.env.SIGNOFF_TRACE;
        else process.env.SIGNOFF_TRACE = before;
    }

    const odd = watcher();
    for (const answer of [undefined, null, { error: 'x' }, 'leaves']) odd.watch.saw(asked('/tree'), answer, true);
    assert.deepEqual(odd.writes, []);
});

test('the leaves the archive kept and leaves without a real feedback id are never stamped', () => {
    const { watch, clock, seen } = watcher();
    watch.saw(asked('/tree'), [leaf(1)], true);
    clock.at += 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2, undefined, { archived: true }), null, { id: 'x' }, leaf(0), leaf(-3), leaf(2.5), leaf('7'), leaf(9)], true);
    assert.deepEqual(seen().map((write) => write[2]), [9]);
});

test('a feedback id that comes back with a new created_at (the feedback table was emptied) is a new leaf', () => {
    const { watch, clock, seen } = watcher();
    watch.saw(asked('/3dTree'), [leaf(5, '2026-11-01T01:00:00.000Z')], true);
    clock.at += 1000;
    watch.saw(asked('/3dTree'), [leaf(5, '2026-12-08T10:00:00.000Z')], true);
    assert.deepEqual(seen(), [['seen', '3d', 5, new Date('2026-12-08T10:00:00.000Z')]]);
    // a leaf hidden and shown again is sent again: the store keeps its first time (WALL_SEEN_SQL in traceStore.js)
    clock.at += 1000;
    watch.saw(asked('/3dTree'), [], true);
    clock.at += 1000;
    watch.saw(asked('/3dTree'), [leaf(5, '2026-12-08T10:00:00.000Z')], true);
    assert.equal(seen().length, 2);
});

test('a page in a covered window, which asks at most every 190 seconds, is not called away', () => {
    assert.ok(AWAY_MS >= require('../../backend/features/maintenance/wallPresence').ASK_MS);
});

test('a screen that stopped asking for longer than AWAY_MS starts again, without stamping what it missed', () => {
    const { watch, writes, clock, seen } = watcher();
    watch.saw(asked('/tree'), [leaf(1)], true);
    clock.at += AWAY_MS;
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.deepEqual(seen().map((write) => write[2]), [2], 'exactly AWAY_MS later still counts');
    clock.at += AWAY_MS + 1;
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3)], true);
    assert.equal(seen().length, 1, 'leaf 3 came while the screen was away');
    assert.equal(writes.filter((write) => write[0] === 'screen' && write[2] === true).length, 2);
    clock.at += 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3), leaf(4)], true);
    assert.deepEqual(seen().map((write) => write[2]), [2, 4]);
});

test('a PC clock that is put back does not stop the writing until it has caught up', () => {
    const { watch, writes, clock, seen } = watcher(), screens = () => writes.splice(0).filter((write) => write[0] === 'screen').map((write) => write[2]);
    watch.saw(asked('/tree'), [leaf(1)], true);
    clock.at += 30 * 1000;
    watch.saw(asked('/tree'), [leaf(1)], true);
    assert.deepEqual(screens(), [true, false]);
    clock.at -= SLACK_MS;
    watch.saw(asked('/tree'), [leaf(1)], true);
    assert.deepEqual(screens(), [], 'a small correction is no new start');
    clock.at -= 22 * 60 * 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2)], true);
    assert.deepEqual([seen(), screens()], [[], [true]], 'its times from before the change say nothing any more');
    clock.at += 60 * 1000;
    watch.saw(asked('/tree'), [leaf(1), leaf(2), leaf(3)], true);
    assert.deepEqual([seen().map((write) => write[2]), screens()], [[3], [false]]);
});

test('a leaf made in the last 15 seconds is stamped even on a first load, since no screen can have shown it for long', () => {
    const { watch, writes, clock, seen } = watcher();
    const ago = (ms) => new Date(clock.at - ms).toISOString();
    const first = [
        leaf(1), leaf(2, ago(0)), leaf(3, ago(FRESH_MS)), leaf(4, ago(FRESH_MS + 1)), leaf(5, ago(-SLACK_MS)),
        leaf(6, ago(-SLACK_MS - 1)), { id: 7 }, leaf(8, ago(1000), { archived: true })
    ];
    watch.saw(asked('/tree'), first, true);
    assert.deepEqual(writes[0], ['screen', '2d', true]);
    assert.deepEqual(seen().map((write) => write[2]), [2, 3, 5], 'made 0 to 15 seconds ago, or up to 2 seconds ahead');
    assert.deepEqual(seen()[0], ['seen', '2d', 2, first[1].created_at]);
    clock.at += 1000;
    watch.saw(asked('/tree'), first, true);
    assert.equal(seen().length, 3, 'not again on the next load');
    // a screen that was away and is woken by the live update that brings a new leaf
    clock.at += AWAY_MS + 1;
    watch.saw(asked('/tree'), [...first, leaf(9, ago(1000))], true);
    assert.deepEqual(seen().map((write) => write[2]), [2, 3, 5, 9]);
    assert.equal(writes.filter((write) => write[0] === 'screen' && write[2] === true).length, 2);
});

test('a screen\'s last load is written at most every 10 seconds, for each kind', () => {
    const { watch, writes, clock } = watcher();
    watch.saw(asked('/tree'), [leaf(1)], true);
    watch.saw(asked('/3dTree'), [leaf(1)], true);
    for (let second = 1; second <= 25; second++) {
        clock.at += 1000;
        watch.saw(asked('/tree'), [leaf(1)], true);
        if (second % 2 === 0) watch.saw(asked('/3dTree'), [leaf(1)], true);
    }
    const screens = writes.filter((write) => write[0] === 'screen').map((write) => `${write[1]}${write[2] ? ' start' : ''}`);
    assert.deepEqual(screens, ['2d start', '3d start', '2d', '3d', '2d', '3d']);
});

test('a wall that got an error in place of its leaves starts again, and its next load still stamps what is new', () => {
    const { watch, writes, clock } = watcher(), page = asked('/tree');
    watch.failed(page);
    assert.deepEqual(writes, [], 'a page that never had leaves lost none');
    watch.saw(page, [leaf(1)], true);
    for (const other of [page, page, asked('/tree?preview=1'), asked('/3dTree')]) watch.failed(other);
    assert.deepEqual(writes.splice(0), [['screen', '2d', true], ['lost', '2d']], 'written once, and only for this wall');
    for (const [leaves, want] of [[[leaf(1), leaf(2)], [['seen', '2d', 2, leaf(2).created_at], ['screen', '2d', true]]], [[leaf(1), leaf(2)], []]]) {
        clock.at += 1000;
        watch.saw(page, leaves, true);
        assert.deepEqual(writes.splice(0), want);
    }
    watch.failed(page);
    assert.deepEqual(writes, [['lost', '2d']], 'the next error counts again');
    let on = true;
    const off = watcher({ tracingOn: () => on }), broken = createWallWatch({ wallScreen: () => { throw new Error('x'); } }, { now: () => 5000 });
    off.watch.saw(page, [leaf(1)], true);
    on = false;
    off.watch.failed(page);
    broken.watch();
    broken.saw(page, [leaf(1)], true);
    for (const req of [page, null, { get headers() { throw new Error('x'); } }]) assert.doesNotThrow(() => broken.failed(req));
    assert.deepEqual(off.writes, [['screen', '2d', true]], 'nothing is written while the recording is off');
});

test('saw() never throws and leaves no unhandled rejection, whatever goes wrong', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));
    const broken = createWallWatch({
        wallScreen: () => { throw Object.assign(new Error('screen'), { code: 'TEST_SCREEN_THROWS' }); },
        wallSeen: () => Promise.reject(Object.assign(new Error('seen'), { code: 'TEST_SEEN_REJECTS' }))
    }, { now: () => 5000 });
    broken.watch();
    assert.doesNotThrow(() => broken.saw(asked('/tree'), [leaf(1)], true));
    assert.doesNotThrow(() => broken.saw(asked('/tree'), [leaf(1), leaf(2)], true));
    assert.doesNotThrow(() => broken.saw({ get headers() { throw new Error('TEST_HEADERS_THROW'); } }, [leaf(1)], true));
    assert.doesNotThrow(() => broken.saw(asked('/tree'), [leaf(1), { get id() { throw new Error('TEST_LEAF_THROWS'); } }], true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
    const said = warn.mock.calls.map((call) => String(call.arguments[0]));
    for (const code of ['TEST_SCREEN_THROWS', 'TEST_SEEN_REJECTS', 'TEST_HEADERS_THROW', 'TEST_LEAF_THROWS']) {
        assert.equal(said.filter((line) => line.includes(code)).length, 1, code);
    }
});

test('GET /api/tree tells the wall watch what it sent, after the reply, and whether it was this year\'s tree', async (t) => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'debug', () => {});
    const tree = require('../../backend/features/tree/routes');
    const year = new Date().getFullYear();
    const made = new Date(`${year}-03-01T00:00:00.000Z`);
    const row = { feedback_id: 11, name: 'Ann', visit_count: 1, user_created_at: made, created_at: made, comment: 'Less plastic.', data_retention: 'longterm', metadata: '{}', answer_values: null };
    tree.setDatabase({
        all: (sql, params, callback) => (typeof params === 'function' ? params : callback)(null, /vip/i.test(sql) ? [] : [row]),
        get: (sql, params, callback) => (typeof params === 'function' ? params : callback)(null, {})
    });
    const calls = [];
    t.mock.method(wallWatch, 'saw', (req, leaves, live) => calls.push({ referer: req.headers.referer, leaves, live, replied: req.res.headersSent }));
    const app = express();
    app.use('/api/tree', tree.router);
    const server = await new Promise((resolve) => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
    t.after(() => { server.closeAllConnections(); server.close(); });
    const sent = [];
    for (const [query, page] of [['', '/3dTree'], [`?year=${year}`, '/tree'], [`?year=${year - 1}`, '/tree']]) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tree${query}`, { headers: { referer: `${WALL}${page}` } });
        assert.equal(response.status, 200);
        sent.push(await response.json());
    }
    assert.deepEqual(calls.map((call) => call.live), [true, true, false]);
    assert.deepEqual(calls.map((call) => call.referer), [`${WALL}/3dTree`, `${WALL}/tree`, `${WALL}/tree`]);
    assert.ok(calls.every((call) => call.replied), 'told once the reply was sent');
    assert.equal(calls[0].leaves[0].id, 11);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].leaves)), sent[0], 'the same leaves the screen got');
    // an answer without leaves: both questions of the route can fail, and the database may not be there yet
    const failed = [], down = (part) => ({ all: (sql, params, callback) => callback(part.test(sql) ? new Error('down') : null, []) });
    t.mock.method(wallWatch, 'failed', (req) => failed.push(req.headers.referer));
    t.mock.method(console, 'error', () => {});
    for (const db of [down(/vip/i), down(/FROM feedback/), null]) {
        tree.setDatabase(db);
        assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/tree`, { headers: { referer: `${WALL}/tree` } })).status, 500);
    }
    assert.deepEqual([failed, calls.length], [Array(3).fill(`${WALL}/tree`), 3]);
});
// <Jun Kai end>
