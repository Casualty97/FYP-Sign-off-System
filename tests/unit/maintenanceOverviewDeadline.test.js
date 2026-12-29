// Owner: Role 3, Jun Kai.
// Unit tests for the time limit of the Maintenance page's own requests (mtLoad in frontend/admin/js/maintenance.js)
// and for the database panel while the overview cannot be read in time (frontend/admin/js/maintenanceLocal.js).
// The page code runs in a vm with a clock, timers and requests that the test holds. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin', 'js');
const read = (name) => fs.readFileSync(path.join(ADMIN, name), 'utf8');
const PAGE = read('maintenance.js');
// one top level function of maintenance.js, as it is written there
const cut = (name) => new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0];
const QUICK = { timeout: 5000 };
const OVERVIEW = '/api/admin/maintenance/overview', LOCAL = '/api/admin/maintenance/local', HEALTH = '/api/admin/health?all=1', LIVE = '/api/admin/hardware/live';
const AT = Date.parse('2026-12-23T02:00:00.000Z');
const CLEAN = { week: { from: '2026-12-16T02:00:00.000Z', passed: 3, checks: 3 }, line: { blocks: [] } };
const flush = () => new Promise((resolve) => setImmediate(resolve));
// a request of the page that should have ended by now: the test goes on after one turn even when it has not
const ended = (load) => Promise.race([load, flush()]);

// the page with a steady clock (mono), a PC clock (t), timers that run only when the test moves the clock on, and
// requests that wait until the test answers them. aborts: false makes a stopped request keep waiting, like an answer
// that was already on its way
function pageAt({ abort = true, aborts = true } = {}) {
    const page = { mono: 1000, t: AT, asked: [], timers: new Map(), next: 0, rounds: [], paints: 0, livePaints: 0, loads: [], notes: [], open: true, aborts };
    class Clock extends Date { static now() { return page.t; } }
    const box = { innerHTML: '', hidden: true, setAttribute() {} };
    const ctx = vm.createContext({
        Date: Clock, mtTimer: null, mtTick: 0,
        performance: { now: () => page.mono },
        mt: { built: true, loaded: false, busy: {}, local: null, localAt: 0, localAsked: -Infinity, localBusy: false, localHtml: '', localVotes: [], localMode: null, localSoon: 0,
            overview: null, failed: false, failStatus: null, failText: '', overviewFrom: null, overviewSince: 0, asks: {}, health: null, live: null, checking: false, el: {} },
        setInterval: (run, ms) => { page.rounds.push({ run, ms }); return 1; },
        setTimeout: (run, ms) => { page.next += 1; page.timers.set(page.next, { run, at: page.mono + ms, ms }); return page.next; },
        clearTimeout: (id) => { page.timers.delete(id); },
        document: { getElementById: (id) => (id === 'maintenance-page' ? { classList: { contains: (name) => name === 'active' && page.open } } : id === 'mt-local' ? box : null) },
        sessionStorage: { getItem: (name) => (name === 'loggedUser' ? 'staff' : null) },
        incidentsErrorStatus: null,
        incidentsFetch: (url, options) => {
            const ask = { url, options, signal: options && options.signal ? options.signal : null, from: page.mono };
            page.asked.push(ask);
            return new Promise((resolve, reject) => {
                ask.resolve = resolve; ask.reject = reject;
                // a stopped fetch fails with an AbortError, which has no status
                if (ask.signal) ask.signal.addEventListener('abort', () => { if (page.aborts) reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })); });
            });
        },
        loadIncidents: (all) => { page.loads.push('incidents ' + all); },
        showNotification: (text) => { page.notes.push(text); },
        escapeHtml: (s) => String(s),
        MT_NODES: {}, incidentsPageOpen: () => page.open,
        mtPaint: () => { page.paints += 1; }, mtPaintLive: () => { page.livePaints += 1; }
    });
    if (abort) ctx.AbortController = AbortController;
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(['mtNow', 'mtLocalSigns', 'mtLocalPaint', 'mtAsk', 'mtLost', 'mtDatabaseTurned', 'mtLoad', 'mtLocalSync', 'startMaintenancePolling', 'mtCheckNow'].map(cut).join('\n'), ctx, { filename: 'maintenance.js' });
    page.ctx = ctx;
    page.box = box;
    page.mt = ctx.mt;
    page.run = (code) => vm.runInContext(code, ctx);
    page.asks = (url) => page.asked.filter((ask) => ask.url === url);
    page.last = (url) => page.asks(url)[page.asks(url).length - 1];
    // the clocks move on by ms, and every timer that is due by then runs, in the order they are due
    page.pass = async (ms) => {
        const end = page.mono + ms;
        for (;;) {
            const due = [...page.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            page.t += due[1].at - page.mono;
            page.mono = due[1].at;
            page.timers.delete(due[0]);
            due[1].run();
            await flush();
        }
        page.t += end - page.mono;
        page.mono = end;
        await flush();
    };
    page.judge = () => page.run('maintenanceLocal.judge(mt.localMode, mt.localVotes, mtLocalSigns())');
    return page;
}

// one answer of GET /maintenance/local, made now on the test's PC clock: ok says whether the database answered
function reply(page, ok) {
    const now = new Date(page.t).toISOString();
    return {
        at: now,
        database: { answers: ok, reason: ok ? null : 'ECONNREFUSED', ms: 4, checkedAt: now, waitMs: 1500, lastAnsweredAt: now, lastAnsweredFrom: 'ping' },
        live: { everyMs: 30000, windowMs: 1800000,
            servers: [{ name: 'the admin server', state: 'read', ageMs: 12000, cpu: 12.4, memoryMb: 180.2, loopP99Ms: 20, loopMaxMs: 45, poolWaits: 0 }],
            path: { state: 'down', note: null, checking: false, checkedAt: now }, kiosk: { answers: true, open: true, checkedAt: now, stale: false } },
        preserved: null
    };
}
// the page asks the route and gets one answer: at once when it has set a quick question, else after the calm wait of 30 s
async function answerLocal(page, ok) {
    const quick = page.timers.get(page.mt.localSoon);
    await page.pass(quick ? quick.at - page.mono : 30000);
    const sync = page.run('mtLocalSync()');
    const ask = page.last(LOCAL);
    assert.ok(ask && !ask.answered, 'the page asked the route');
    ask.answered = true;
    ask.resolve({ success: true, local: reply(page, ok) });
    await sync;
    await flush();
}
// the database did not answer twice, then answered twice: the panel says it answers again, and the page has asked the
// overview again. The overview of before the fault was read whole
async function backAgain(page) {
    const first = page.run('mtLoad("overview")');
    page.last(OVERVIEW).resolve({ success: true, overview: CLEAN });
    await first;
    // an earlier answer of the route said that the database does not answer, so the page keeps asking it
    page.mt.local = reply(page, false);
    await answerLocal(page, false);
    await answerLocal(page, false);
    assert.equal(page.mt.localMode, 'down');
    await answerLocal(page, true);
    await answerLocal(page, true);
    assert.equal(page.mt.localMode, 'back');
    assert.equal(page.asks(OVERVIEW).length, 2, 'the database answers again, so the overview is asked again');
    return page.last(OVERVIEW);
}

test('an overview request that never answers frees the page after its time limit, and later rounds ask again at the normal rate', QUICK, async () => {
    const page = pageAt();
    page.run('startMaintenancePolling()');
    const load = page.run('mtLoad("overview")');
    const first = page.last(OVERVIEW);
    assert.ok(first.signal, 'the request can be stopped');
    assert.equal(first.options.cache, 'no-store', 'the request is still never answered from the browser cache');
    await page.pass(7999);
    assert.equal(page.mt.busy.overview, true, 'still waiting just before the limit');
    await page.pass(1);
    await ended(load);
    assert.equal(page.mt.busy.overview, false);
    assert.equal(first.signal.aborted, true, 'the request that ran out of time is stopped');
    assert.deepEqual([page.mt.loaded, page.mt.failed, page.mt.failStatus, page.mt.overviewSince, page.mt.overview],
        [true, true, null, 0, null]);
    assert.equal(page.mt.failText, 'The Maintenance overview could not be read in time. The page tries again every 10 seconds.');
    assert.equal(page.paints, 1, 'the request that was stopped paints nothing more');
    // ten more overview rounds against a server that never answers: each one sends a new request
    for (let i = 0; i < 20; i++) {
        await page.pass(5000);
        page.rounds[0].run();
        await flush();
    }
    assert.equal(page.asks(OVERVIEW).length, 11);
    const gaps = page.asks(OVERVIEW).slice(1).map((ask, i, list) => (i ? ask.from - list[i - 1].from : null)).slice(1);
    assert.deepEqual([...new Set(gaps)], [10000], 'one overview request every 10 s');
    assert.ok(page.asks(OVERVIEW).slice(0, -1).every((ask) => ask.signal.aborted), 'every request that ran out of time was stopped');
});

test('the answer of an overview request that ran out of time is ignored, also when it comes after a newer request', QUICK, async () => {
    const page = pageAt({ aborts: false });
    const old = page.run('mtLoad("overview")');
    const late = page.last(OVERVIEW);
    await page.pass(8000);
    const load = page.run('mtLoad("overview")');
    const newer = page.last(OVERVIEW);
    assert.notEqual(newer, late, 'a new request went out');
    assert.equal(page.mt.overviewSince, newer.from);
    // the old answer comes now: nothing of it is taken, and the newer request still counts as waiting
    late.resolve({ success: true, overview: CLEAN });
    await old;
    assert.deepEqual([page.mt.busy.overview, page.mt.overview, page.mt.failed, page.mt.overviewSince, page.mt.overviewFrom], [true, null, true, newer.from, late.from]);
    // the newer answer is taken
    const fresh = { week: { from: 'x', passed: 1, checks: 2 }, line: { blocks: [] } };
    newer.resolve({ success: true, overview: fresh });
    await ended(load);
    assert.deepEqual([page.mt.busy.overview, page.mt.overview, page.mt.failed, page.mt.overviewFrom], [false, fresh, false, newer.from]);
    // a request that answered is not given up later
    const paints = page.paints;
    await page.pass(8000);
    assert.deepEqual([page.mt.failed, page.mt.overview, page.paints, page.timers.size], [false, fresh, paints, 0]);
});

test('a request that was stopped and fails afterwards changes nothing, and never frees the newer request', QUICK, async () => {
    for (const end of ['error', 'answer']) {
        const page = pageAt({ aborts: false });
        const old = page.run('mtLoad("overview")');
        const stopped = page.last(OVERVIEW);
        await page.pass(8000);
        const paints = page.paints;
        const load = page.run('mtLoad("overview")');
        // the old request ends only now, after the newer one went out
        if (end === 'error') stopped.reject(Object.assign(new Error('Request failed (200)'), { status: 200 }));
        if (end === 'answer') stopped.resolve({ success: true, overview: CLEAN });
        await old;
        assert.deepEqual([page.mt.busy.overview, page.mt.failStatus, page.mt.overviewSince, page.paints], [true, null, page.last(OVERVIEW).from, paints], end);
        page.last(OVERVIEW).reject(Object.assign(new Error('Could not load the overview'), { status: 500 }));
        await ended(load);
        assert.deepEqual([page.mt.busy.overview, page.mt.failStatus], [false, 500], end);
    }
});

test('the page still has its time limit in a browser that cannot stop a request', QUICK, async () => {
    const page = pageAt({ abort: false });
    const load = page.run('mtLoad("overview")');
    assert.deepEqual(Object.entries(page.last(OVERVIEW).options), [['cache', 'no-store']], 'nothing to stop it with, and still never answered from the cache');
    await page.pass(8000);
    assert.deepEqual([page.mt.busy.overview, page.mt.failed, page.mt.loaded], [false, true, true]);
    page.last(OVERVIEW).resolve({ success: true, overview: CLEAN });
    await ended(load);
    assert.equal(page.mt.overview, null, 'the late answer is not taken');
});

test('a server reading or a health request that never answers is given up too, and asked again', QUICK, async () => {
    const page = pageAt({ aborts: false });
    page.mt.live = { cpu: 10 };
    page.mt.health = [{ key: 'database', status: 'ok' }];
    page.run('mtLoad("live")');
    page.run('mtLoad("health")');
    const [oldLive, oldHealth] = [page.last(LIVE), page.last(HEALTH)];
    await page.pass(8000);
    assert.deepEqual([page.mt.busy.live, page.mt.live, page.livePaints], [false, null, 1]);
    assert.equal(oldLive.signal.aborted, true);
    assert.equal(page.mt.busy.health, true, 'the health checks can take up to 15 s, so they wait longer');
    await page.pass(12000);
    assert.deepEqual([page.mt.busy.health, page.mt.health], [false, null]);
    assert.equal(oldHealth.signal.aborted, true);
    // a late answer of the old ones is not taken, before or after the next round asks again
    oldLive.resolve({ success: true, live: { cpu: 99 } });
    await flush();
    assert.equal(page.mt.live, null);
    page.run('mtLoad("live")');
    page.run('mtLoad("health")');
    assert.deepEqual([page.asks(LIVE).length, page.asks(HEALTH).length], [2, 2]);
    oldHealth.resolve({ success: true, health: { checks: [{ key: 'database', status: 'ok' }], checkedAt: 'before' } });
    await flush();
    assert.deepEqual([page.mt.health, page.mt.busy.health], [null, true]);
    page.last(LIVE).resolve({ success: true, live: { cpu: 55 } });
    page.last(HEALTH).resolve({ success: true, health: { checks: [{ key: 'database', status: 'down' }], checkedAt: 'now' } });
    await flush();
    assert.deepEqual([page.mt.live, page.mt.health], [{ cpu: 55 }, [{ key: 'database', status: 'down' }]]);
});

test('an overview that runs out of time is a sign of a database fault, also right after a limit of requests', QUICK, async () => {
    const page = pageAt();
    const hint = () => page.run('maintenanceLocal.hint(mtLocalSigns())');
    const load = page.run('mtLoad("overview")');
    page.last(OVERVIEW).reject(Object.assign(new Error('Too many requests'), { status: 429 }));
    await ended(load);
    assert.equal(hint(), false, 'a limit of requests says nothing about the database');
    page.run('mtLoad("overview")');
    await page.pass(8000);
    assert.equal(hint(), true, 'the limit of before is not the state of this request');
    assert.deepEqual([...page.run('maintenanceLocal.unread(mtLocalSigns())')], ['the Maintenance overview']);
});

test('the panel names the pool of the overview reads in plain words', QUICK, () => {
    const page = pageAt();
    page.mt.local = reply(page, true);
    page.mt.local.live.servers[0].poolsWatched = ['main', 'maintenance-overview'];
    page.mt.localMode = 'back';
    page.mt.localAt = page.mono;
    page.run('mtLocalPaint()');
    assert.match(page.box.innerHTML, /pools watched: main, overview reads/);
});

test('a signed out request still frees the page at once and paints nothing', QUICK, async () => {
    const page = pageAt();
    const load = page.run('mtLoad("overview")');
    page.last(OVERVIEW).reject(Object.assign(new Error('Unauthorized'), { status: 401 }));
    await ended(load);
    assert.deepEqual([page.mt.busy.overview, page.mt.loaded, page.mt.overviewSince, page.mt.failed, page.paints, page.timers.size], [false, true, 0, false, 0, 0]);
});

test('an overview request that runs out of time after the database answers again keeps the panel, which then says what was not read', QUICK, async () => {
    const page = pageAt();
    const again = await backAgain(page);
    await page.pass(8000);
    assert.equal(again.signal.aborted, true);
    assert.equal(page.mt.failed, true);
    // the next answers of the route: the database still answers, but the overview was not read again
    assert.equal(page.judge(), 'partial');
    await answerLocal(page, true);
    assert.equal(page.mt.localMode, 'partial');
    // a late answer of the stopped request changes nothing
    again.resolve({ success: true, overview: CLEAN });
    await flush();
    assert.equal(page.judge(), 'partial');
});

test('Check now after an overview that was not read does not end the database panel', QUICK, async () => {
    for (const end of ['limit', 'time']) {
        const page = pageAt();
        const again = await backAgain(page);
        if (end === 'limit') {
            again.reject(Object.assign(new Error('Too many requests'), { status: 429 }));
            await flush();
        } else {
            await page.pass(8000);
        }
        // a limit of requests says nothing about the database, no answer in time does
        const mode = end === 'limit' ? 'back' : 'partial';
        assert.equal(page.judge(), mode, end);
        const check = page.run('mtCheckNow()');
        page.last('/api/admin/maintenance/check-now').resolve({ success: true, run: {}, status: { checking: true } });
        await check;
        // Check now hands back the state of the path check only, never the 7 day record or the timeline
        assert.equal(page.mt.failed, false);
        assert.equal(page.run('mtLocalSigns().overviewFailed'), true, end + ': the overview still counts as not read');
        assert.equal(page.judge(), mode, end + ': the old week and timeline are not a fresh read');
        // the overview that Check now asks for comes back whole: now the panel ends
        page.last(OVERVIEW).resolve({ success: true, overview: CLEAN });
        await flush();
        assert.equal(page.judge(), null, end);
        await answerLocal(page, true);
        assert.equal(page.mt.localMode, null, end);
    }
});

test('a good overview that was asked after the database answered again ends the panel', QUICK, async () => {
    const page = pageAt();
    const again = await backAgain(page);
    again.resolve({ success: true, overview: CLEAN });
    await flush();
    assert.equal(page.mt.overviewFrom, again.from);
    await answerLocal(page, true);
    assert.equal(page.mt.localMode, null);
});

test('while the database answers again the panel keeps what the admin server read on this PC, with its age', QUICK, async () => {
    const page = pageAt();
    await backAgain(page);
    await page.pass(41000);
    page.run('mtLocalPaint()');
    assert.match(page.box.innerHTML, /Read 40 s ago from the admin server's own files and checks, not from the database\./);
    assert.match(page.box.innerHTML, /the admin server: /);
    assert.match(page.box.innerHTML, /Kiosk server check: it answered /);
    assert.match(page.box.innerHTML, /This may not be how it is now\./, 'an answer this old says so');
    assert.equal(page.box.hidden, false);
});

const ml = vm.runInThisContext(read('maintenanceLocal.js') + '\nmaintenanceLocal;');
// two answers in a row that say the database answers, the second one at 109 s on the page's steady clock
const TWO_OK = [{ at: 1, seen: 100000, ok: true }, { at: 2, seen: 109000, ok: true }];
const FRESH = { now: 110000, overviewFrom: 109500 };

test('the panel for parts that could not be read ends only on an overview that read every part', () => {
    const at = (signs) => ml.judge('partial', TWO_OK, Object.assign({}, FRESH, signs));
    assert.equal(at({ overview: CLEAN, overviewFailed: false }), null);
    // a limit of requests, a missing page or no answer in time is not a read: the old week and timeline still show
    for (const failStatus of [429, 403, null]) assert.equal(at({ overview: CLEAN, overviewFailed: true, failStatus }), 'partial', String(failStatus));
    assert.equal(at({ overview: null, overviewFailed: false }), 'partial', 'no overview was read yet');
    assert.equal(at({ overview: { week: null, line: CLEAN.line }, overviewFailed: false }), 'partial');
    // the words say which part, or some of its parts when the page cannot say
    assert.deepEqual(ml.view(null, { mode: 'partial', unread: ml.unread({ overview: CLEAN, overviewFailed: true, failStatus: null }) }).lead,
        ['The database answered a short check, but the page could not read the Maintenance overview.']);
    assert.deepEqual(ml.view(null, { mode: 'partial', unread: ml.unread({ overview: CLEAN, overviewFailed: true, failStatus: 429 }) }).lead,
        ['The database answered a short check, but the page could not read some of its parts.']);
    // the same signs give the same state however often it is worked out
    for (const signs of [{ overview: CLEAN, overviewFailed: true, failStatus: 429 }, { overview: null }]) assert.equal(at(signs), ml.judge(at(signs), TWO_OK, Object.assign({}, FRESH, signs)));
});

test('the panel for a database that answers again keeps its evidence and its words, and says when an answer could not be read', () => {
    const now = new Date(AT).toISOString();
    const local = { at: now, database: { answers: true, checkedAt: now },
        live: { windowMs: 1800000, servers: [{ name: 'the admin server', state: 'unreadable' }], path: null, kiosk: { answers: false, checkedAt: now } }, preserved: null };
    const back = ml.view(local, { mode: 'back', passedMs: 5000 });
    assert.deepEqual(back.lead, ['The database answers again. This panel stays until the database has answered 2 checks in a row and the page has read the Maintenance overview again.']);
    assert.deepEqual([back.title, back.old, back.changes], ['Database answers again', '', []]);
    assert.deepEqual(back.parts.map((part) => part.key), ['now', 'saved']);
    assert.equal(back.parts[0].head, 'What the servers showed');
    // what could not be read says so, and is never read as checked and empty
    assert.deepEqual(back.parts[0].lines, ['Read just now from the admin server\'s own files and checks, not from the database.',
        'the admin server: its readings file could not be read.', 'Visitor path check: could not be read.', 'Kiosk server check: it did not answer just now.']);
    assert.ok(back.parts[1].lines.length > 0);
    // an answer of the route with nothing in it: no age, because nothing was read
    const empty = ml.view(null, { mode: 'back' });
    assert.deepEqual(empty.parts[0].lines, ['The server readings could not be read.', 'Visitor path check: could not be read.', 'Kiosk server check: could not be read.']);
    assert.ok(ml.html(back, String).includes('Read just now from the admin server'));
});

test('the new words of the page are plain', () => {
    const words = [PAGE.match(/'The Maintenance overview could not be read in time\.[^']*'/)[0], read('maintenanceLocal.js').match(/'Read ' \+ [^\n]*/)[0]];
    for (const text of words) assert.doesNotMatch(text, /[\u2013\u2014]|\b\w+-\w+\b|\bplease\b/i, text);
});
// <Jun Kai end>
