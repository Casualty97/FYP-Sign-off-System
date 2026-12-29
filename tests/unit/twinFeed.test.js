// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Unit tests for the live twin's feed (backend/features/trace/twinFeed.js and twinRoutes.js): the recent submissions,
// the live stream that tells an open Maintenance page when they change, and that both need a signed in session.
// backend/core/db is replaced by a fake, so no database is used. Run: npm run test:unit
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { EventEmitter } = require('events');

// the fake database: queries lists every query run, answer(sql, params) gives its rows
const queries = [];
let answer = () => [];
const dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: { sidePool: (name, size) => ({ promise: () => ({ query: async (sql, params) => { const pool = `${name} ${size}`; queries.push({ sql, params, pool }); return [await answer(sql, params, pool)]; } }) }) }
};

const twinFeed = require('../../backend/features/trace/twinFeed');
const { createTwinFeed, recent, listLimit, formatEvent, fingerprintKey, LIST_DEFAULT, LIST_MAX } = twinFeed;

// warnings are kept here instead of being printed
const warnings = [];
console.warn = (...args) => warnings.push(args.join(' '));

// A fake open stream: what was written, whether it was ended, and close() as when the page goes away
function connection() {
    const req = new EventEmitter();
    const res = new EventEmitter();
    res.written = [];
    res.headers = null;
    res.ended = false;
    res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; };
    res.write = (chunk) => { res.written.push(chunk); return true; };
    res.end = () => { res.ended = true; };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; };
    return { req, res, close: () => req.emit('close'), events: (type) => res.written.filter((chunk) => chunk.startsWith(`event: ${type}`)) };
}

// Timers run by hand: tick() runs every interval once and waits for the checks it starts, timeUp() runs the timeouts
function manualTimers() {
    const intervals = new Map();
    const timeouts = new Map();
    let next = 1;
    return {
        setInterval: (fn) => { const id = next++; intervals.set(id, fn); return id; },
        clearInterval: (id) => intervals.delete(id),
        setTimeout: (fn) => { const id = next++; timeouts.set(id, fn); return id; },
        clearTimeout: (id) => timeouts.delete(id),
        tick: () => Promise.all([...intervals.values()].map((fn) => fn())),
        timeUp: () => { const due = [...timeouts.values()]; timeouts.clear(); due.forEach((fn) => fn()); },
        intervals: () => intervals.size,
        timeouts: () => timeouts.size
    };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const print = (count, newest, checksum) => ({ row_count: count, newest_id: newest, checksum });

test('a message is the event type and its JSON data, and the fingerprint is one string', () => {
    assert.equal(formatEvent('traces', { at: 'x' }), 'event: traces\ndata: {"at":"x"}\n\n');
    assert.equal(fingerprintKey(print(3, 41, '9000')), '3|41|9000');
    assert.equal(fingerprintKey(null), null);
});

test('the number of submissions asked for is kept between 1 and the most, and anything else gets the default', () => {
    assert.equal(listLimit(undefined), LIST_DEFAULT);
    assert.equal(listLimit('20'), 20);
    assert.equal(listLimit('0'), 1);
    assert.equal(listLimit('9999'), LIST_MAX);
    for (const odd of ['abc', '-5', '2.5', '12345', ['1', '2'], '', ' 7']) assert.equal(listLimit(odd), LIST_DEFAULT, String(odd));
});

test('the recent submissions come with each kind of wall screen, the tree the walls show and the server time', async () => {
    const asked = [];
    const run = async (sql, params) => {
        asked.push({ sql, params });
        if (/FROM twin_wall_screens/.test(sql)) return [{ kind: '3d', watching_since: 'w', last_load_at: 'l' }, { kind: 'odd', watching_since: 1, last_load_at: 2 }];
        return [{ id: 7, outcome: 'saved' }];
    };
    const result = await recent('5', { run, now: () => Date.parse('2026-12-08T10:00:00.000Z'), display: () => '3d' });
    assert.deepEqual(result, {
        at: '2026-12-08T10:00:00.000Z',
        traces: [{ id: 7, outcome: 'saved' }],
        walls: { '2d': null, '3d': { watching_since: 'w', last_load_at: 'l' } },
        display: '3d'
    });
    assert.deepEqual(asked.find((q) => /FROM submission_traces/.test(q.sql)).params, [5]);
});

test('the tree the walls show is null when the setting cannot be read or holds something else', async () => {
    const run = async () => [];
    assert.equal((await recent('5', { run, display: () => '2d' })).display, '2d');
    assert.equal((await recent('5', { run, display: () => 'odd' })).display, null);
    assert.equal((await recent('5', { run, display: () => undefined })).display, null);
    const broken = await recent('5', { run, display: () => { throw new Error('the settings file could not be read'); } });
    assert.equal(broken.display, null);
    assert.deepEqual(broken.walls, { '2d': null, '3d': null });
});

test('a page is told "traces" once when the submissions change, and nothing when nothing changed', async () => {
    const timers = manualTimers();
    let current = print(5, 20, '100');
    const feed = createTwinFeed({ read: async () => current, timers });
    const page = connection();
    feed.handler(page.req, page.res);
    await settle();
    assert.equal(page.res.statusCode, 200);
    assert.equal(page.res.headers['Content-Type'], 'text/event-stream; charset=utf-8');
    assert.equal(page.res.headers['Cache-Control'], 'no-cache, no-transform');
    assert.ok(page.res.written[0].startsWith('retry: '));
    assert.equal(page.events('ready').length, 1);
    assert.equal(feed.clientCount(), 1);
    await timers.tick();                    // nothing new
    assert.equal(page.events('traces').length, 0);
    current = print(5, 20, '177');          // the same rows, but an email ended or a wall loaded a leaf
    await timers.tick();
    assert.equal(page.events('traces').length, 1);
    await timers.tick();                    // the same again: no repeat
    assert.equal(page.events('traces').length, 1);
    current = print(6, 21, '250');          // a new submission
    await timers.tick();
    assert.equal(page.events('traces').length, 2);
    feed.stop();
});

test('one check runs at a time, and a check asked for meanwhile runs once straight after', async () => {
    const timers = manualTimers();
    let reads = 0;
    let release;
    const feed = createTwinFeed({ read: () => { reads++; return new Promise((resolve) => { release = resolve; }); }, timers });
    const page = connection();
    feed.handler(page.req, page.res);       // the starting check is now waiting for the database
    assert.equal(reads, 1);
    feed.check();
    feed.check();
    assert.equal(reads, 1, 'no second read while the first one waits');
    release(print(1, 1, '1'));
    await settle();
    assert.equal(reads, 2, 'one more read straight after');
    release(print(1, 1, '1'));
    await settle();
    assert.equal(reads, 2);
    feed.stop();
});

test('a database that fails is reported once, and the next answer is compared with the last good one', async () => {
    const timers = manualTimers();
    let current = print(2, 9, '5');
    let failing = false;
    const feed = createTwinFeed({ read: async () => { if (failing) throw Object.assign(new Error('gone'), { code: 'ER_NO_SUCH_TABLE' }); return current; }, timers });
    const page = connection();
    warnings.length = 0;
    feed.handler(page.req, page.res);
    await settle();
    failing = true;
    await timers.tick();
    await timers.tick();
    assert.equal(warnings.length, 1, 'reported once');
    assert.match(warnings[0], /ER_NO_SUCH_TABLE \(run npm run db:migrate\)/);
    assert.equal(page.events('traces').length, 0);
    failing = false;
    current = print(3, 10, '6');
    await timers.tick();
    assert.equal(page.events('traces').length, 1);
    feed.stop();
});

test('more pages than the most allowed are refused, and the checks stop when the last page goes', async () => {
    const timers = manualTimers();
    const feed = createTwinFeed({ read: async () => print(1, 1, '1'), timers, maxClients: 2 });
    const one = connection();
    const two = connection();
    const three = connection();
    feed.handler(one.req, one.res);
    feed.handler(two.req, two.res);
    feed.handler(three.req, three.res);
    assert.equal(three.res.statusCode, 503);
    assert.equal(three.res.body.success, false);
    assert.equal(three.res.headers, null, 'no stream was opened');
    assert.equal(feed.clientCount(), 2);
    assert.equal(timers.intervals(), 2, 'the check and the keep alive line');
    one.close();
    assert.equal(timers.intervals(), 2);
    two.close();
    two.res.emit('close');                  // a page goes away only once, however many close events come
    assert.equal(feed.clientCount(), 0);
    assert.equal(timers.intervals(), 0, 'nothing runs while no page is open');
    assert.equal(timers.timeouts(), 0);
    await settle();
});

test('a page that comes back after all pages went is not told about changes from before', async () => {
    const timers = manualTimers();
    let current = print(1, 1, '1');
    const feed = createTwinFeed({ read: async () => current, timers });
    const first = connection();
    feed.handler(first.req, first.res);
    await settle();
    first.close();
    current = print(2, 2, '2');             // changed while no page was open
    const again = connection();
    feed.handler(again.req, again.res);
    await settle();
    await timers.tick();
    assert.equal(again.events('traces').length, 0, 'the page fetched the list when it connected (ready)');
    feed.stop();
});

test('a stream ends after its lifetime, so the browser connects again and the session is checked again', async () => {
    const timers = manualTimers();
    const feed = createTwinFeed({ read: async () => print(1, 1, '1'), timers });
    const page = connection();
    feed.handler(page.req, page.res);
    await settle();
    assert.equal(timers.timeouts(), 1);
    timers.timeUp();
    assert.equal(page.res.ended, true);
    assert.equal(feed.clientCount(), 0);
    assert.equal(timers.intervals(), 0);
});

test('a page that cannot be written to any more is dropped', async () => {
    const timers = manualTimers();
    let current = print(1, 1, '1');
    const feed = createTwinFeed({ read: async () => current, timers });
    const page = connection();
    feed.handler(page.req, page.res);
    await settle();
    page.res.write = () => { throw new Error('socket closed'); };
    current = print(2, 2, '2');
    await timers.tick();
    assert.equal(feed.clientCount(), 0);
    feed.stop();
});

// The routes, served on a free port. A request that carries the test user header is signed in, as the session would be.
async function serve() {
    const app = express();
    app.use((req, res, next) => {
        res.set('Connection', 'close'); // no connection, and no timer of one, is left for the next test
        req.session = req.headers['x-test-user'] ? { user: { username: 'tester', role: req.headers['x-test-role'] || 'staff' } } : {};
        next();
    });
    app.use('/api/admin/twin', require('../../backend/features/trace/twinRoutes'));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { base: `http://127.0.0.1:${server.address().port}/api/admin/twin`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

test('the recent submissions and the live stream need a signed in session', async () => {
    const site = await serve();
    try {
        for (const path of ['/traces', '/events', '/around?of=41']) {
            const response = await fetch(site.base + path);
            assert.equal(response.status, 401, path);
        }
    } finally {
        await site.close();
    }
});

test('a signed in page gets the recent submissions, and a clear error when the database cannot answer', async (t) => {
    const site = await serve();
    try {
        queries.length = 0;
        answer = (sql) => (/FROM twin_wall_screens/.test(sql) ? [{ kind: '2d', watching_since: '2026-12-08T09:00:00.000Z', last_load_at: '2026-12-08T09:59:50.000Z' }] : [{ id: 3, feedback_id: 41, outcome: 'saved', wall2d_ms: 812 }]);
        const ok = await fetch(`${site.base}/traces?limit=10`, { headers: { 'x-test-user': '1' } });
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get('cache-control'), 'no-store');
        const body = await ok.json();
        assert.equal(body.success, true);
        assert.deepEqual(body.traces, [{ id: 3, feedback_id: 41, outcome: 'saved', wall2d_ms: 812 }]);
        assert.equal(body.walls['2d'].last_load_at, '2026-12-08T09:59:50.000Z');
        assert.equal(body.walls['3d'], null);
        assert.ok([null, '2d', '3d'].includes(body.display), String(body.display));
        assert.ok(!Number.isNaN(Date.parse(body.at)));
        assert.equal(body.tree, null, 'the watch of the wall has not looked yet');
        t.mock.method(require('../../backend/features/maintenance/wallPresence'), 'sure', async () => ({ state: 'no-tree', lastAt: null }));
        assert.equal((await (await fetch(`${site.base}/traces`, { headers: { 'x-test-user': '1' } })).json()).tree, 'The saved layout of the wall has no tree.');
        assert.deepEqual(queries.find((q) => /FROM submission_traces/.test(q.sql)).params, [10]);

        answer = () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); };
        const failed = await fetch(`${site.base}/traces`, { headers: { 'x-test-user': '1' } });
        assert.equal(failed.status, 500);
        assert.deepEqual(await failed.json(), { success: false, error: 'The recent feedback could not be loaded. Try again.' });
    } finally {
        answer = () => [];
        await site.close();
    }
});

test('the time around one sign off: a link that is none, one that is not there, and a row that cannot be read', async () => {
    const site = await serve(), get = async (of) => { const r = await fetch(`${site.base}/around?of=${of}`, { headers: { 'x-test-user': '1' } }), body = await r.json(); delete body.at; return [r.status, r.headers.get('cache-control'), body]; };
    try {
        answer = () => [];
        assert.deepEqual(await get('41x'), [400, 'no-store', { success: false, error: 'This is not the number of a sign off.' }]);
        assert.deepEqual(await get('41'), [200, 'no-store', { success: true, moment: null }]);
        answer = () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); };
        assert.deepEqual(await get('41'), [500, 'no-store', { success: false, error: 'What was saved around this sign off could not be read. Try again.' }]);
    } finally {
        answer = () => [];
        await site.close();
    }
});

test('a page never waits for ever on a database that hangs, and gets the submissions again after it', async (t) => {
    const site = await serve();
    // the real clock ends every wait of the test itself, so a missing limit fails it and does not hold it up
    const realTimeout = setTimeout;
    const soon = (job) => Promise.race([job, new Promise((resolve) => { realTimeout(resolve, 30000, 'still waiting').unref(); })]);
    const get = (path) => soon(fetch(site.base + path, { headers: { 'x-test-user': '1' } }).then((response) => response.status));
    const asked = async (count) => {
        for (const end = performance.now() + 30000; queries.length < count && performance.now() < end;) await new Promise((resolve) => setImmediate(resolve));
        assert.equal(queries.length, count);
    };
    const waiting = [];
    try {
        const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
        const before = timers();
        await twinFeed.between(0, 1);
        assert.equal(timers(), before, 'a read that was answered leaves no timer');
        queries.length = 0;
        answer = () => new Promise((resolve, reject) => waiting.push(waiting.length % 2 ? resolve : reject));
        t.mock.timers.enable({ apis: ['setTimeout'] });
        for (const path of ['/traces', '/usual']) {
            queries.length = 0;
            const status = get(path);
            await asked(path === '/traces' ? 2 : 1); // the submissions and the wall screens
            t.mock.timers.tick(7999);
            assert.equal(await Promise.race([status, new Promise((resolve) => setImmediate(resolve, 'waits'))]), 'waits', path);
            t.mock.timers.tick(1);
            assert.equal(await status, 500, path);
        }
        // the PC slept: the wait is over and the answer has come in too, so the page gets its rows
        const slept = soon(twinFeed.between(0, 1));
        t.mock.timers.tick(8000);
        waiting[3]([]);
        assert.deepEqual(await slept, []);
        const playback = soon(twinFeed.between(0, 1).catch((error) => error.code));
        t.mock.timers.tick(8000);
        assert.equal(await playback, 'ETIMEDOUT');
        // 4 queries are out now. From 100 on no new one is sent, so they do not pile up in the pool
        queries.length = 0;
        const more = Array.from({ length: 96 }, () => get('/usual'));
        await asked(96);
        assert.equal(await get('/usual'), 500);
        assert.equal(queries.length, 96);
        t.mock.timers.tick(8000);
        assert.deepEqual(new Set(await Promise.all(more)), new Set([500]));
        // the late answers and errors go nowhere, and make room for new reads
        answer = () => [];
        waiting.forEach((end) => end([]));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(await get('/traces'), 200);
        assert.equal(await get('/usual'), 200);
        queries.length = 0;
        assert.equal(await get('/usual'), 200);
        assert.equal(queries.length, 0, 'the usual times of now are kept for a minute');
    } finally {
        answer = () => [];
        await site.close();
    }
});

// ---- one sign off, by the end of its link (#signoff= on the Maintenance page)

const ARRIVED = Date.parse('2026-12-25T02:00:00.000Z');
const link = (ms = ARRIVED) => 't9-' + ms;
const row = (more) => ({ id: 9, feedback_id: 7341, server: 'main', outcome: 'saved', received_at: new Date(ARRIVED), committed_at: new Date(ARRIVED + 41500), ...more });
const { RECORD_SQL } = require('../../backend/features/trace/signOffNow');
// the answer for a link, with the rows that the tables hold. made: when the feedback record was made
async function ask(of, { traces = [], made = null } = {}) {
    const asked = [];
    const run = async (sql, params) => {
        asked.push({ sql, params });
        if (/FROM submission_traces/.test(sql)) return traces;
        return sql === RECORD_SQL && made !== null ? [{ id: 7341, is_active: 1, comment: null, email_sent_at: null, created_at: new Date(ARRIVED + made) }] : [];
    };
    return { asked, found: await twinFeed.signOff(of, { run, now: () => ARRIVED + 60000, wall: () => ({ state: 'off' }), settings: { read: () => ({ treeStage: 4 }) } }) };
}

test('a link that names no sign off is told apart from one that is not there, and asks the database nothing', async () => {
    for (const odd of [undefined, '', '0', '-1', '07', '1.5', 'abc', ' 7', '7 ', '7\n', '12345678901', 't9', 't9-', 't9-17', 't0-1766628372123', 't9-17666283721234', "7' OR '1'='1", ['7', '8'], { a: '7' }]) {
        const { asked, found } = await ask(odd, { traces: [row()] });
        assert.equal(found, null, JSON.stringify(odd));
        assert.equal(asked.length, 0, JSON.stringify(odd));
    }
    assert.deepEqual((await ask('4294967296')).found, { at: '2026-12-25T02:01:00.000Z', trace: null, saved_at: null, kept_days: 30, now: null });
});

test('a feedback number opens its journey, unless the feedback with that number is another one', async () => {
    // when the record was made, against a form that came at 0 s and was confirmed at 41.5 s. The record has whole seconds
    // -900000: saved the first time, and this row is of the second time the visitor sent it, 15 minutes later
    // -86400000: the record of the day before is from an older copy of the table
    const cases = [[-1000, true], [-900000, true], [-86399000, true], [-86400000, false], [0, true], [40000, true], [43500, true], [43501, false], [44000, false], [86400000, false]];
    for (const [made, same] of cases) {
        const { asked, found } = await ask('7341', { traces: [row()], made });
        assert.equal(found.trace !== null, same, `record made ${made} ms after the arrival`);
        assert.equal(+found.saved_at, ARRIVED + made);
        assert.deepEqual(asked.find((q) => /FROM submission_traces/.test(q.sql)).params, [7341]);
    }
    // the record was deleted since: the journey is still there
    const gone = (await ask('7341', { traces: [row()] })).found;
    assert.deepEqual([gone.trace.id, gone.saved_at, gone.now.leaf.key], [9, null, 'gone']);
    // its own two lines come with it, with the time of the wall's load itself: this wall had the leaf 41 s before the server knew of the save
    const own = await ask('7341', { traces: [row({ wall2d_at: new Date(ARRIVED + 500) })], made: 0 });
    assert.match(own.found.now.leaf.text, /^The 2D wall loaded it at 10:00 am\. /);
    assert.deepEqual([Object.keys(own.found.now).filter((key) => key !== 'page'), own.asked.filter((q) => q.sql === RECORD_SQL).length], [['leaf', 'email'], 1], 'and the record is asked for once');
    assert.match(own.asked[1].sql, /wall2d_at, wall3d_at FROM submission_traces/);
    // the time of the answer is from before its reads, so a list that was read meanwhile counts as the newer one
    let clock = ARRIVED + 60000;
    const slow = await twinFeed.signOff('7341', { now: () => clock, run: async (sql) => { clock += 2000; return /FROM submission_traces/.test(sql) ? [row()] : []; }, settings: { read: () => ({}) }, wall: () => ({ state: 'off' }) });
    assert.equal(slow.at, new Date(ARRIVED + 60000).toISOString());
    // saved, but its steps were never written down; a row that only a wall wrote is left out by the question itself
    const { asked, found } = await ask('7341', { made: 0 });
    assert.deepEqual([found.trace, +found.saved_at], [null, ARRIVED]);
    assert.match(asked.find((q) => /FROM submission_traces/.test(q.sql)).sql, /feedback_id = \? AND received_at IS NOT NULL/);
});

test('a journey number needs its arrival too, and finds the row of a late save that took its place', async () => {
    const late = (more) => row({ id: 12, outcome: 'saved_late', ...more });
    const of = async (...traces) => { const { asked, found } = await ask(link(), { traces }); assert.deepEqual(asked.find((q) => /FROM submission_traces/.test(q.sql)).params, [new Date(ARRIVED)]); return found.trace && found.trace.id; };
    assert.equal(await of(row({ feedback_id: null, outcome: 'error' })), 9);
    assert.equal(await of(late(), row()), 9, 'its own row comes first');
    assert.equal(await of(late()), 12);
    assert.equal(await of(row({ id: 10 })), null, 'another sign off that came in the same millisecond is never shown in its place');
    assert.equal(await of(late(), late({ id: 13, server: 'kiosk' })), null, 'two late ones: nobody can say which');
    assert.equal(await of(), null);
});

test('sheets that stay open on several PCs while MySQL is slow: each question is out only once', async (t) => {
    // a number of leaves that no test before this one asked for, or its answer would still be shared
    const settings = { read: () => ({ treeStage: 4, leafFallThreshold: 14 }) };
    // two days after it, still in its year: from 1 January on its leaf stands on the tree of the year before, whatever else is known
    const now = () => ARRIVED + 2 * 24 * 60 * 60 * 1000, pages = (of) => Promise.all([1, 2, 3, 4, 5].map(() => twinFeed.signOff(of, { now, settings, wall: () => ({ state: 'off' }) }).catch((error) => error.code)));
    const spin = async () => { for (let i = 0; i < 12; i += 1) await settle(); };
    const rounds = async (of) => { const said = []; for (let i = 0; i < 10; i += 1) { const all = pages(of); await spin(); t.mock.timers.tick(8000); said.push(await all); } return said; };
    let ends = [];
    const hang = () => new Promise((resolve) => { ends.push(resolve); });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        // the journey is read, everything after it hangs
        queries.length = 0;
        answer = (sql) => (/FROM submission_traces/.test(sql) ? [row()] : hang());
        for (const found of (await rounds('7341')).flat()) assert.match(found.now.leaf.text, /could not be read\.$/);
        assert.equal(ends.length, 5, 'the record, its answers, a second email, the newest leaves and the kept ones');
        // the journey hangs too, and a second sheet is open
        answer = hang;
        assert.deepEqual([...new Set((await rounds('7342')).flat())], ['ETIMEDOUT']);
        assert.equal(ends.length, 7);
        // MySQL answers again: the late answers are nobody's any more, and the next question is a new one
        ends.forEach((end) => end([]));
        await spin();
        answer = (sql) => (/FROM submission_traces/.test(sql) ? [row()] : sql === RECORD_SQL ? [{ id: 7341, is_active: 1, comment: null, email_sent_at: null, created_at: new Date(ARRIVED) }] : []);
        queries.length = 0;
        for (const found of await pages('7341')) assert.equal(found.now.leaf.key, 'wall-unread');
        assert.ok(queries.length <= 6, 'five pages at the same moment share the questions: ' + queries.length);
    } finally {
        answer = () => [];
        ends.forEach((end) => end([]));
        await spin();
    }
});

test('the line about the newest leaves never holds up the list, and the open sheets share its reading', async (t) => {
    const settings = { read: () => ({ treeStage: 4, leafFallThreshold: 13 }) }, wall = () => ({ state: 'running', lastAt: new Date().toISOString() }), more = { settings, wall };
    const spin = async () => { for (let i = 0; i < 12; i += 1) await settle(); }, ends = [];
    const warned = t.mock.method(console, 'warn', () => {});
    try {
        answer = () => { throw Object.assign(new Error('down'), { code: 'ER_LINE_TEST' }); };
        assert.equal(await twinFeed.treeLine(more), null, 'a part that cannot be read');
        assert.equal(warned.mock.callCount(), 1, 'it is told once in the log of the server');
        answer = (sql) => (/FROM submission_traces/.test(sql) ? [row()] : []);
        queries.length = 0;
        const [line, ...sheets] = await Promise.all([twinFeed.treeLine(more), ...[1, 2, 3].map(() => twinFeed.signOff('7341', more))]);
        assert.deepEqual([line, sheets.length], ['The tree has no leaf of this year.', 3]);
        assert.equal(queries.filter((q) => /ORDER BY created_at DESC, id DESC LIMIT/.test(q.sql)).length, 1);
        t.mock.timers.enable({ apis: ['setTimeout'] });
        answer = () => new Promise((resolve) => { ends.push(resolve); });
        let said;
        const late = twinFeed.treeLine({ ...more, settings: { read: () => ({ treeStage: 4, leafFallThreshold: 12 }) } }).then((x) => { said = x; });
        await spin();
        t.mock.timers.tick(999);
        await spin();
        assert.deepEqual([said, ends.length > 0], [undefined, true]);
        t.mock.timers.tick(1);
        await late;
        assert.equal(said, null, 'the list goes out without the line after one second');
    } finally {
        answer = () => [];
        ends.forEach((end) => end([]));
        await spin();
    }
});

test('the lists of all pages come through while many sheets of different sign offs wait for MySQL', async (t) => {
    const ends = [];
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        queries.length = 0;
        answer = (sql, params, pool) => (/^twin-s/.test(pool) ? new Promise((resolve) => { ends.push(resolve); }) : []);
        const sheets = Array.from({ length: 60 }, (_, i) => twinFeed.signOff(String(9000 + i)).catch((error) => error.code));
        for (let i = 0; i < 12; i += 1) await settle();
        assert.equal(ends.length, 100, 'two questions each, and over 100 none is sent');
        // the same while the feedback table is locked and an incident file waits for it
        sheets.push(twinFeed.savedAlone(0, 1).catch((error) => error.code));
        await settle();
        assert.deepEqual((await recent()).traces, []);
        assert.deepEqual([...new Set(queries.map((q) => q.pool))], ['twin-sheet 2', 'twin-saved 2', 'twin-feed 2']);
        t.mock.timers.tick(8000);
        assert.deepEqual([...new Set(await Promise.all(sheets))], ['ETIMEDOUT']);
    } finally {
        answer = () => [];
        ends.forEach((end) => end([]));
    }
});

test('a page asks for one sign off signed in, and a read that fails or hangs is never "not there"', async (t) => {
    const site = await serve(), get = (of, headers = { 'x-test-user': '1' }) => fetch(`${site.base}/signoff?of=${of}`, { headers });
    try {
        queries.length = 0;
        assert.equal((await get('7341', {})).status, 401);
        assert.equal(queries.length, 0);
        const odd = await get('abc');
        assert.deepEqual([odd.status, (await odd.json()).success], [400, false]);
        answer = (sql) => (/FROM submission_traces/.test(sql) ? [row()] : []);
        const ok = await get('7341'), body = await ok.json();
        assert.deepEqual([ok.status, ok.headers.get('cache-control'), body.success, body.trace.id, body.trace.received_at], [200, 'no-store', true, 9, '2026-12-25T02:00:00.000Z']);
        // the address of a visitor can only be read by a system admin
        answer = (sql) => (/FROM submission_traces/.test(sql) ? [row({ email_state: 'sent', email_ms: 900 })] : sql === RECORD_SQL ? [{ id: 7341, is_active: 1, comment: null, email_sent_at: null, created_at: new Date(ARRIVED) }] : []);
        for (const [role, end] of [['system_admin', /and you can check the address on the Feedback page\.$/], ['IT_admin', /or a system admin can check the address on the Feedback page\.$/]]) assert.match((await (await get('7341', { 'x-test-user': '1', 'x-test-role': role })).json()).now.email.text, end);
        // the journey was found and its record cannot be read: it opens, and only the lines that need the record say so
        answer = (sql) => { if (/FROM submission_traces/.test(sql)) return [row()]; throw Object.assign(new Error('down'), { code: 'EHOSTUNREACH' }); };
        warnings.length = 0;
        const part = await get('7341');
        assert.deepEqual([part.status, (await part.json()).now.leaf.text], [200, 'Whether it is on the tree now could not be read.']);
        assert.match(warnings.join(' '), /EHOSTUNREACH/, 'the log says why');
        for (const table of ['submission_traces', 'feedback']) {
            answer = (sql) => { if (new RegExp(`FROM ${table} `).test(sql + ' ')) throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); return []; };
            const failed = await get('7341');
            assert.deepEqual([failed.status, await failed.json()], [500, { success: false, error: 'This sign off could not be read. Try again.' }], table);
        }
        queries.length = 0;
        const ends = [];
        answer = () => new Promise((resolve) => { ends.push(resolve); });
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const hangs = get(link());
        while (!queries.length) await new Promise((resolve) => setImmediate(resolve));
        await settle();
        t.mock.timers.tick(8000);
        assert.equal((await hangs).status, 500);
        ends.forEach((end) => end([]));
    } finally {
        answer = () => [];
        await site.close();
    }
});

test('a signed in page gets the live stream, starting with ready', async () => {
    const site = await serve();
    const stop = new AbortController();
    try {
        answer = () => [print(0, 0, '0')];
        const response = await fetch(`${site.base}/events`, { headers: { 'x-test-user': '1' }, signal: stop.signal });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
        const reader = response.body.getReader();
        let text = '';
        while (!text.includes('event: ready')) text += new TextDecoder().decode((await reader.read()).value);
        assert.match(text, /^retry: \d+\n\n/);
    } finally {
        stop.abort();
        answer = () => [];
        await site.close();
    }
});
// <Jun Kai end>
