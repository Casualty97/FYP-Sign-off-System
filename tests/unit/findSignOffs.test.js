// Owner: Role 3, Jun Kai.
// "Find a sign off" on the server (backend/features/trace/findSignOffs.js and its route): the nearest ones to a moment, all of
// a stretch page by page, and what is known about a time without any. Its real SQL runs on a small SQLite database in
// memory, and no MySQL is needed. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'America/New_York'; // the answer never depends on where the server stands
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');

let answer = async () => [];
const pools = new Set(), dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sidePool: (name) => ({ promise: () => ({ query: async (sql, params) => { pools.add(name); return [await answer(sql, params)]; } }) }) } };
const { find, holesOf } = require('../../backend/features/trace/findSignOffs');
const twinFeed = require('../../backend/features/trace/twinFeed');
const { EMAIL_TRY_MS } = require('../../backend/features/email/service');

const MIN = 60000, DAY = 1440 * MIN;
const T = (h, m, s = 0) => Date.parse('2026-12-25T16:00:00Z') + (h * 3600 + m * 60 + s) * 1000; // a time of 26 Dec in Singapore
const NOW = T(10, 50), down = () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); };
const list = (n, one) => Array.from({ length: n }, (_, i) => one(i));
const every5 = (from, to, not = []) => list(Math.floor((to - from) / (5 * MIN)) + 1, (i) => from + i * 5 * MIN).filter((t) => !not.includes(t));

// rows: arrivals in ms, or whole rows. json: a JSON column comes as an object, as from MySQL, or as text. fail: the tables that cannot be read. run() is what the server hands its questions to
function world({ rows = [], rounds = every5(T(8, 0), NOW), extra = [], incidents = [], events = [], snaps = [], feedback = [], fail = null, json = true } = {}) {
    const lite = new DatabaseSync(':memory:'), asked = [];
    lite.exec(`CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, feedback_id INTEGER, server TEXT, source TEXT, received_at INTEGER, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER, reply_ms INTEGER, committed_at INTEGER, outcome TEXT, waited_behind INTEGER, email_state TEXT, email_ms INTEGER, wall2d_at INTEGER, wall3d_at INTEGER);
        CREATE TABLE feedback (id INTEGER PRIMARY KEY, created_at INTEGER, email_sent_at INTEGER);
        CREATE TABLE health_check_results (id INTEGER PRIMARY KEY, checked_at INTEGER, check_key TEXT);
        CREATE TABLE incidents (id INTEGER PRIMARY KEY, fingerprint TEXT, opened_at INTEGER, resolved_at INTEGER, evidence TEXT);
        CREATE TABLE incident_events (id INTEGER PRIMARY KEY, incident_id INTEGER, at INTEGER, type TEXT, detail TEXT);
        CREATE TABLE maintenance_snapshots (id INTEGER PRIMARY KEY, taken_at INTEGER, meant_open INTEGER, tablets_online INTEGER, tablets_known INTEGER, tablets TEXT, opens_at INTEGER)`);
    const put = (table, all) => { for (const row of all) lite.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row)); };
    put('submission_traces', rows.map((row) => (typeof row === 'number' ? { received_at: row, outcome: 'saved', server: 'main' } : { server: 'main', ...row })));
    put('health_check_results', extra.length ? [...rounds.map((t) => ({ checked_at: t, check_key: 'kiosk' })), ...extra.map((t) => ({ checked_at: t, check_key: 'database' }))].sort((a, b) => a.checked_at - b.checked_at) : rounds.map((t) => ({ checked_at: t, check_key: 'kiosk' })));
    put('incidents', incidents.map((i) => ({ fingerprint: 'services:down:database', ...i })));
    put('incident_events', events);
    put('maintenance_snapshots', snaps);
    put('feedback', feedback);
    return { asked, run: async (sql, params) => {
        asked.push(sql);
        if (fail && fail.test(sql)) down();
        const lines = lite.prepare(sql.replace(/<=>/g, 'IS').replace(/TIMESTAMPDIFF\(MICROSECOND, (\w+), (\w+)\) DIV 1000/g, '$2 - $1')).all(...params.map((v) => (typeof v === 'string' ? v : Number(v))));
        return lines.map((line) => Object.fromEntries(Object.entries(line).map(([k, v]) => [k, v === null ? v : /(^|_)at$/.test(k) ? new Date(v) : json && ['detail', 'evidence'].includes(k) ? JSON.parse(v) : v])));
    } };
}
const ask = (query, w, more) => find(Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])), { ...reads(w.run ? w : world(w)), now: () => NOW, every: () => 5 * MIN, recording: () => true, ...more });
const reads = (w) => ({ run: w.run, saved: w.saved || w.run });
const times = (found) => found.traces.map((t) => +t.received_at);
// an incident as aiops/incidents.js writes it once it is over: every stretch opens and closes it in one go
const past = (id, spans, fingerprint = 'services:down:database') => ({ incidents: [{ id, fingerprint, opened_at: spans[0][0], resolved_at: spans.at(-1)[1] }],
    events: spans.flatMap(([a, b], i) => [{ incident_id: id, type: i ? 'reopened' : 'opened', at: a, detail: '{"past":true}' }, { incident_id: id, type: 'resolved', at: b, detail: '{"auto":true}' }]) });
const both = (...all) => ({ incidents: all.flatMap((w) => w.incidents), events: all.flatMap((w) => w.events) });

test('the nearest sign offs come first, however many there are, and the count is the one of the 15 minutes around', async () => {
    for (const [n, shown, count] of [[0, 0, 0], [1, 1, 1], [20, 20, 20], [21, 20, 21], [200, 20, 200], [2340, 20, 1801]]) {
        // one every second, half of them before the moment
        const found = await ask({ at: T(10, 30) }, { rows: list(n, (i) => T(10, 30) + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 1000) });
        assert.deepEqual([found.traces.length, found.count], [shown, count], `${n} rows`);
        assert.deepEqual(times(found), times(found).sort((a, b) => Math.abs(a - T(10, 30)) - Math.abs(b - T(10, 30)) || b - a), 'and of two that are as near the later one');
        assert.deepEqual([found.from, found.to, found.at, found.kept_days], [T(10, 15), T(10, 45), new Date(NOW).toISOString(), 30]);
    }
    // not saved ones are in it like the others, a row that only a wall wrote is not
    const all = await ask({ at: T(10, 30) }, { rows: [{ received_at: T(10, 29), outcome: 'error' }, { received_at: T(10, 31), outcome: 'daily_limit' }, { outcome: 'saved', wall3d_at: T(10, 30) }] });
    assert.deepEqual(all.traces.map((t) => t.outcome), ['daily_limit', 'error']);
    // none near it: the nearest on both sides, on whatever day, and the window ends now
    const none = await ask({ at: T(10, 40) }, { rows: [T(10, 0), T(-30, 0)] });
    assert.equal(none.email_try_ms, EMAIL_TRY_MS);
    assert.deepEqual([none.count, none.before, none.after, none.from, none.to, times(none)], [0, T(10, 0), null, T(10, 25), NOW, [T(10, 0), T(-30, 0)]]);
});

test('rows that are later than now are found too, up to a day, because the clock of the PC can have been put back', async () => {
    assert.deepEqual(times(await ask({ at: T(10, 48) }, { rows: [T(10, 40), T(10, 55), NOW + DAY, NOW + DAY + 1] })), [T(10, 55), T(10, 40), NOW + DAY]);
});

test('sign offs of the same moment have one order in both questions, or the next page could repeat one or leave one out', async () => {
    const w = world({ rows: [T(10, 20)] });
    await ask({ at: T(10, 30) }, w);
    const orders = w.asked.filter((sql) => /ORDER BY t\./.test(sql)).map((sql) => /ORDER BY (.*) LIMIT/.exec(sql)[1]);
    assert.deepEqual(orders, ['t.received_at, t.id', 't.received_at DESC, t.id DESC'], 'MySQL promises no other one');
});

test('a stretch comes oldest first in pages of 20, each sign off once', async () => {
    for (const n of [0, 1, 20, 21, 200, 201, 2340]) {
        const w = world({ rows: list(n, (i) => T(9, 0) + i * 1000) }), seen = [];
        let page = await ask({ from: T(9, 0), to: T(10, 0) }, w);
        assert.equal(page.count, n);
        for (let pages = 0; ; pages += 1) {
            seen.push(...times(page));
            assert.ok(page.traces.length <= 20 && pages < 200);
            if (!page.next) break;
            page = await ask({ from: T(9, 0), to: T(10, 0), after: page.next }, w);
            assert.deepEqual([page.count, page.recording], [undefined, undefined], 'only the first page asks for more than its rows');
            assert.equal(page.email_try_ms, EMAIL_TRY_MS, 'every row needs it for its colour');
        }
        assert.deepEqual(seen, list(n, (i) => T(9, 0) + i * 1000), `${n} rows`);
    }
    // 45 that came in the same millisecond, over two ends of a page, and the edges of the stretch belong to it
    const w = world({ rows: [T(9, 0) - 1, T(9, 0), ...list(45, () => T(9, 5)), T(10, 0), T(10, 0) + 1] }), seen = [];
    for (let after; after !== null;) { const page = await ask({ from: T(9, 0), to: T(10, 0), ...(after && { after }) }, w); seen.push(...page.traces.map((t) => t.id)); after = page.next; }
    assert.deepEqual(seen, list(47, (i) => i + 2));
});

test('a sign off whose late save was written again is there once, also while both rows are, and at the end of a page', async () => {
    const gone = { received_at: T(9, 30), outcome: 'client_gone' }, late = { received_at: T(9, 30), outcome: 'saved_late', feedback_id: 7 };
    // a wall can have written the row of the late save first, so its number can be the lower one
    for (const pair of [[gone, late], [late, gone]]) for (const before of [0, 18, 19, 20]) {
        const w = world({ rows: [...list(before, (i) => T(9, 0) + i), ...pair, T(9, 40)] }), seen = [];
        for (let after; after !== null;) { const page = await ask({ from: T(9, 0), to: T(10, 0), ...(after && { after }) }, w); seen.push(...page.traces.map((t) => t.outcome)); after = page.next; if (page.count !== undefined) assert.equal(page.count, before + 2); }
        assert.deepEqual(seen, [...list(before, () => 'saved'), 'saved_late', 'saved'], `${before} before it`);
        assert.equal((await ask({ at: T(9, 30) }, w)).traces[0].outcome, 'saved_late');
        assert.deepEqual((await ask({ at: T(9, 31) }, w)).traces.filter((t) => +t.received_at === T(9, 30)).map((t) => t.outcome), ['saved_late'], 'also when it came before the moment');
    }
    // another server, another arrival or an answer that says something else: these are two sign offs
    const two = await ask({ at: T(9, 30) }, { rows: [{ ...gone, server: 'kiosk' }, { ...gone, received_at: T(9, 30) + 1 }, { ...late, outcome: 'saved' }, { ...late, feedback_id: 8 }, { ...gone, feedback_id: 9 }] });
    assert.equal(two.traces.length, 5, 'one that was saved for a visitor who had left is a sign off of its own');
});

test('the stretches without a record: from the outages, and from the rounds of the health check alone', async () => {
    const H = (from, to, why) => ({ from, to, why }), gap = (from, to) => H(from, to, 'nothing'), W = [T(10, 15), T(10, 45)];
    const cases = [
        ['the database was away from 10:25 to 10:33, fault alarms on', { rounds: every5(T(10, 10), NOW, [T(10, 25), T(10, 30)]), outages: [[T(10, 25), T(10, 33)]] }, W, [H(T(10, 25), T(10, 33), 'database')]],
        ['the same outage, fault alarms off: only the missing rounds say it', { rounds: every5(T(10, 10), NOW, [T(10, 25), T(10, 30)]) }, W, [gap(T(10, 20), T(10, 35))]],
        ['every round is there', { rounds: every5(T(10, 10), NOW) }, W, []],
        ['one round is missing', { rounds: every5(T(10, 10), NOW, [T(10, 30)]) }, W, [gap(T(10, 25), T(10, 35))]],
        ['the rounds are set to 30 minutes', { rounds: [T(9, 50), T(10, 20), NOW], every: 30 * MIN }, W, []],
        ['the PC was off over night', { rounds: [T(-6, 0), T(8, 10)] }, [T(7, 15), T(7, 45)], [gap(T(-6, 0), T(8, 10))]],
        ['a stretch that ended before the window', { rounds: every5(T(9, 0), NOW, [T(9, 30)]), outages: [[T(9, 30), T(9, 34)]] }, W, []],
        ['an outage and a second stretch', { rounds: every5(T(10, 10), NOW, [T(10, 20), T(10, 40)]), outages: [[T(10, 18), T(10, 23)]] }, W, [H(T(10, 18), T(10, 23), 'database'), gap(T(10, 35), T(10, 45))]],
        ['its end lies ahead: the clock was put back since', { rounds: every5(T(9, 0), NOW), outages: [[T(10, 30), T(12, 33)]] }, W, [H(T(10, 30), NOW, 'database')]],
        ['the admin server was started again, and the rounds of that time are missing too', { rounds: every5(T(9, 0), NOW, [T(10, 25), T(10, 30)]), outages: [[T(10, 22), T(10, 31), 'restart']] }, W, [H(T(10, 22), T(10, 31), 'restart')]],
        ['the rounds stopped and never came back', { rounds: every5(T(9, 0), T(10, 25)) }, W, [gap(T(10, 25), NOW)]],
        ['the next round is not due yet', { rounds: every5(T(9, 0), T(10, 45)) }, [T(10, 35), NOW], []],
        // the last failed check was at 6:05 pm, then the PC slept
        ['an outage whose end nobody saw', { rounds: [...every5(T(-7, 0), T(-6, 0)), ...every5(T(8, 0), NOW)], outages: [[T(-6, 2), T(-6, 5)]] }, [T(7, 15), T(7, 45)], [gap(T(-6, 5), T(8, 0))]],
        // the setting was changed since: a day is judged by its own rounds
        ['30 minutes then, 5 now', { rounds: list(9, (i) => T(6, 0) + i * 30 * MIN).concat(every5(T(10, 5), NOW)) }, [T(8, 45), T(10, 0)], []],
        ['5 minutes then, 30 now', { rounds: [...every5(T(8, 0), T(9, 0)), T(9, 30), T(10, 0), T(10, 30)], every: 30 * MIN }, [T(8, 45), NOW], []],
        ['5 minutes then, 30 now, and the first of these', { rounds: every5(T(8, 0), T(10, 25)), every: 30 * MIN }, W, []],
        ['5 minutes then and one is missing, 30 now', { rounds: [...every5(T(8, 0), T(9, 0), [T(8, 20)]), T(9, 30), T(10, 0)], every: 30 * MIN }, [T(8, 10), T(8, 30)], [gap(T(8, 15), T(8, 25))]],
        ['one round between two stretches', { rounds: [...every5(T(8, 0), T(9, 0)), T(9, 20), T(9, 40), ...every5(T(10, 0), NOW)] }, [T(9, 0), T(10, 0)], [gap(T(9, 0), T(9, 20)), gap(T(9, 20), T(9, 40)), gap(T(9, 40), T(10, 0))]],
        ['off over night, and an outage before it', { rounds: [T(-6, 0), T(8, 10)], outages: [[T(-7, 0), T(-7, 20)]] }, [T(7, 15), T(7, 45)], [gap(T(-6, 0), T(8, 10))]],
        ['a stretch, and an outage after it', { rounds: every5(T(10, 0), NOW, [T(10, 20), T(10, 40)]), outages: [[T(10, 38), T(10, 43)]] }, W, [gap(T(10, 15), T(10, 25)), H(T(10, 38), T(10, 43), 'database')]],
        ['a round that came two minutes late', { rounds: [...every5(T(9, 0), T(10, 25)), T(10, 32), T(10, 37), T(10, 42), T(10, 47)] }, W, []],
        ['5 minutes then, 30 now, and the last round was just now', { rounds: [...every5(T(8, 0), T(9, 15)), T(9, 45), T(10, 15), T(10, 45)], every: 30 * MIN }, [T(9, 0), NOW], []],
        // the clock of the PC was changed: the rounds come in the order in which they were written
        ['set back by 61 minutes', { rounds: [...every5(T(9, 0), T(10, 40)), ...every5(T(9, 44), T(10, 49))] }, [T(9, 0), NOW], []],
        ['set ahead by two hours, and it stays', { rounds: [...every5(T(7, 0), T(8, 0)), ...every5(T(10, 5), NOW)] }, [T(7, 0), NOW], [gap(T(8, 0), T(10, 5))]],
        ['set ahead by a year for a quarter of an hour, and then put right', { rounds: [...every5(T(9, 0), T(10, 0)), ...every5(NOW + 365 * DAY, NOW + 365 * DAY + 10 * MIN), ...every5(T(10, 20), NOW)] }, [T(9, 0), NOW], [gap(T(10, 0), T(10, 20))]],
        ['set back, and the PC was off at both times', { rounds: [...every5(T(9, 0), T(10, 40), [T(10, 0), T(10, 5)]), ...every5(T(9, 41), T(10, 46), [T(10, 1), T(10, 6)])] }, [T(9, 0), NOW], [gap(T(9, 56), T(10, 10))]],
        ['set back twice, and the PC was off after it', { rounds: [T(10, 49), T(10, 25), T(10, 7)] }, [T(9, 0), NOW], [gap(T(10, 7), NOW)]],
        ['three rounds seconds after another one: the setting was changed', { rounds: [...every5(T(10, 0), T(10, 25)), T(10, 25, 10), T(10, 25, 20), T(10, 25, 30), T(10, 30), T(10, 35), T(10, 40), T(10, 45), NOW] }, W, []],
        ['six rounds around each one', { rounds: every5(T(10, 0), T(10, 45)).flatMap((t) => list(6, (i) => t + i * 10000)) }, W, []]
    ];
    for (const [name, { outages = [], every = 5 * MIN, rounds }, [from, to], want] of cases) {
        assert.deepEqual(holesOf({ rounds, away: outages.map(([a, b, why = 'database']) => H(a, b, why)), every, now: NOW }, from, to), want, name);
    }
});

test('the stretches come from the tables: the rounds of one check, and each time the outage was really open', async () => {
    const at = (query, more) => ask(query, { rows: [T(10, 31)], ...more });
    // a slow database is checked again a minute later, alone: this is no round of its own
    const slow = await at({ at: T(10, 30) }, { extra: every5(T(8, 0), NOW).flatMap((t) => [t, t + MIN, t + 2 * MIN]) });
    assert.deepEqual(slow.recording, { holes: [], known: true });
    // one incident that opened twice: the time between them was fine. Another fault is no outage of the database
    const twice = both(past(1, [[T(9, 0), T(9, 6)], [T(10, 25), T(10, 33)]]), past(2, [[T(10, 20), T(10, 40)]], 'services:down:kiosk'));
    const away = await at({ from: T(8, 30), to: NOW }, twice);
    assert.deepEqual(away.recording.holes, [{ from: T(9, 0), to: T(9, 6), why: 'database' }, { from: T(10, 25), to: T(10, 33), why: 'database' }]);
    // no form can arrive while the admin server starts again or an update runs
    const starting = await at({ from: T(8, 30), to: NOW }, both(past(1, [[T(9, 1, 30), T(9, 5, 10)]], 'services:restarted:admin'), past(2, [[T(10, 2), T(10, 7)]], 'services:put-back:update')));
    assert.deepEqual(starting.recording.holes, [{ from: T(9, 1, 30), to: T(9, 5, 10), why: 'restart' }, { from: T(10, 2), to: T(10, 7), why: 'update' }]);
    assert.deepEqual((await at({ from: T(10, 0), to: NOW }, past(1, [[T(10, 20), T(9, 40)]]))).recording.holes, [{ from: T(10, 20), to: T(10, 20), why: 'database' }], 'the clock was set back during the outage');
    // an outage that the checks opened: they only see it later, so its times count once the database is back and told since when
    const seen = (reason, since, open) => ({ incidents: [{ id: 1, opened_at: T(9, 0), resolved_at: open ? null : T(10, 31), evidence: JSON.stringify({ since: new Date(since).toISOString() }) }],
        events: [...past(1, [[T(9, 0), T(9, 6)]]).events, { incident_id: 1, type: 'reopened', at: T(10, 30), detail: '{}' }, ...(open ? [] : [{ incident_id: 1, type: 'resolved', at: T(10, 31), detail: JSON.stringify({ reason }) }])] });
    const first = { from: T(9, 0), to: T(9, 6), why: 'database' };
    for (const [w, more] of [[seen('database-back', T(10, 21)), [{ from: T(10, 21), to: T(10, 31), why: 'database' }]], [seen('gone', T(10, 21)), []], [seen(null, T(10, 21), true), []]]) {
        for (const json of [true, false]) assert.deepEqual((await at({ from: T(9, 3), to: NOW }, { ...w, json })).recording.holes, [first, ...more]);
    }
    // a database that came and went: only the times it did not answer, because the sign offs in between were saved
    const flapped = past(1, [[T(9, 0), T(9, 30)]]), own = [[T(9, 0), T(9, 1)], [T(9, 20), T(9, 22)]];
    flapped.events[1].detail = JSON.stringify({ auto: true, reason: 'database-back', stretches: own });
    assert.deepEqual((await at({ from: T(8, 30), to: NOW }, flapped)).recording.holes, own.map(([from, to]) => ({ from, to, why: 'database' })));
    // its end is not written down yet: nobody can tell until when
    const half = past(1, [[T(9, 0), T(9, 6)]]);
    assert.deepEqual((await at({ from: T(8, 30), to: NOW }, { ...half, events: half.events.slice(0, 1) })).recording.holes, []);
    // a sign off in the middle of a gap proves that the kiosk was on at that moment, so the gap is cut there. Also at one that is not
    // in the list: more came nearer, or it came before the stretch. One at the edge changes nothing, and a gap with a reason stays whole
    const odd = { rounds: every5(T(8, 0), NOW, [T(9, 0), T(9, 40), T(10, 20)]) }, many = list(30, (i) => T(10, 30) + i), whys = async (query, more) => (await at(query, { ...odd, ...more })).recording.holes.map((h) => [h.from, h.to, h.why]);
    assert.deepEqual(await whys({ at: T(10, 30) }, { rows: [T(9, 10), T(10, 17), ...many] }), [[T(10, 17), T(10, 25), 'nothing']]);
    assert.deepEqual(await whys({ from: T(10, 21), to: T(10, 40) }, { rows: [T(10, 17), ...many] }), [[T(10, 17), T(10, 25), 'nothing']]);
    assert.deepEqual(await whys({ from: T(10, 0), to: T(10, 16) }, { rows: [T(10, 17)] }), [], 'or after it');
    assert.deepEqual(await whys({ from: T(8, 30), to: NOW }, { rows: [T(8, 55), T(9, 5), { received_at: T(9, 40), outcome: 'error' }, T(10, 15), T(10, 25)] }), [[T(8, 55), T(9, 5), 'nothing'], [T(10, 15), T(10, 25), 'nothing']], 'two pieces of 5 minutes are no gap');
    assert.deepEqual((await at({ from: T(10, 0), to: T(10, 40) }, { rows: [T(10, 27)], ...past(1, [[T(10, 25), T(10, 33)]]) })).recording.holes, [{ from: T(10, 25), to: T(10, 33), why: 'database' }]);
    // off from 6 pm to 8:10 am: the rounds on both sides are needed, also when they are more than 12 hours away
    const night = { rounds: [...every5(T(-8, 0), T(-6, 0)), ...every5(T(8, 10), NOW)] };
    for (const query of [{ at: T(7, 30) }, { from: T(7, 15), to: T(7, 45) }]) assert.deepEqual((await at(query, night)).recording, { holes: [{ from: T(-6, 0), to: T(8, 10), why: 'nothing' }], known: true });
    // one sign off right after the last check does not take the reason away from the rest of the night, and what lies between two that
    // came shortly after each other is no gap
    const cut = async (rows, query = { from: T(-8, 0), to: T(10, 0) }) => (await ask(query, { ...night, rows })).recording, piece = (from, to) => ({ from, to, why: 'nothing' });
    assert.deepEqual(await cut([T(-6, 0, 40)]), { holes: [piece(T(-6, 0, 40), T(8, 10))], known: true });
    assert.deepEqual((await cut([T(-6, 0, 40), T(3, 0), T(3, 7), T(8, 9)])).holes, [piece(T(-6, 0, 40), T(3, 0)), piece(T(3, 7), T(8, 9))]);
    // so many that not all are read: then it is not known. The ones outside of the gaps do not count
    const crowd = (n) => list(n, (i) => T(3, 0) + i);
    assert.equal(await cut(crowd(3001)), null);
    assert.deepEqual((await cut(crowd(3000))).holes, [piece(T(-6, 0), T(3, 0)), piece(T(3, 0) + 2999, T(8, 10))]);
    assert.deepEqual((await cut(list(3001, (i) => T(8, 30) + i))).holes, [piece(T(-6, 0), T(8, 10))]);
    // only what lies between the rows that are listed, or around the moment
    const later = both(past(1, [[T(9, 25), T(9, 28)]]), past(2, [[T(10, 20), T(10, 23)]]));
    assert.deepEqual((await at({ at: T(9, 0) }, { rows: [T(9, 40)], ...later })).recording.holes, [{ from: T(9, 25), to: T(9, 28), why: 'database' }]);
    assert.deepEqual((await at({ at: T(10, 30) }, twice)).recording.holes.length, 1);
    assert.deepEqual((await at({ at: T(10, 30) }, { ...twice, rows: [T(8, 40), T(10, 31)] })).recording.holes.length, 2);
    // the clock was set back at 10:40: read by their time alone, the rounds of both passes would look one minute apart
    assert.deepEqual((await at({ from: T(8, 30), to: NOW }, { rounds: [...every5(T(8, 0), T(10, 40)), ...every5(T(9, 41), T(10, 46))] })).recording, { holes: [], known: true });
    // the rounds do not reach back to that day, so nobody knows whether something is missing
    assert.deepEqual((await at({ at: T(10, 30) - 20 * DAY }, {})).recording, { holes: [], known: false });
    assert.deepEqual((await at({ at: T(10, 30) }, { rounds: [] })).recording, { holes: [], known: false });
    // the clock was an hour ahead for a while: what lies later than now is not told
    assert.deepEqual((await at({ at: T(10, 40) }, { rows: [T(10, 31), T(12, 5)], ...past(1, [[T(11, 0), T(12, 0)]]) })).recording.holes, []);
});

test('closed, or no device online: only when the snapshots say it for the whole time', async () => {
    const snaps = (from, to, more) => every5(from, to).map((t, i) => ({ taken_at: t, meant_open: 1, tablets_online: 1, tablets_known: 2, ...(typeof more === 'function' ? more(t, i) : more) }));
    const around = async (rows, at = T(10, 0), more = {}, options = {}) => (await ask({ at }, { snaps: rows, ...more }, options)).around;
    const all = [T(9, 30), T(10, 30)];
    assert.deepEqual(await around(snaps(...all)), { closed: false, tablets: { online: 1, of: 2, named: false } });
    assert.deepEqual(await around(snaps(...all, { meant_open: 0, tablets_online: 0 })), { closed: true, tablets: { online: 0, of: 2, named: false } });
    assert.deepEqual((await around(snaps(...all, (t) => ({ meant_open: t < T(10, 5) ? 1 : 0 })))).closed, 'part');
    assert.deepEqual((await around(snaps(...all, (t) => ({ tablets_online: t === T(10, 5) ? 1 : 0 })))).tablets, { online: 1, of: 2, named: false }, 'one was online for a while');
    // a part of the time without a snapshot, or a part of it that was not read then
    assert.deepEqual(await around(snaps(T(9, 30), T(9, 55), { meant_open: 0, tablets_online: 0 })), { closed: 'part', tablets: null });
    assert.deepEqual(await around(snaps(...all, (t) => (t === T(10, 0) ? { meant_open: null, tablets_online: null, tablets_known: null } : {}))), { closed: null, tablets: null });
    assert.deepEqual((await around(snaps(...all, { tablets_online: 0, tablets_known: 0 }))).tablets, null, 'no tablet is known at all');
    assert.deepEqual(await around([], T(10, 0) - 9 * DAY), { closed: null, tablets: null }, 'kept for 8 days');
    // phones of visitors are in the list too: where staff gave names, only the devices with a name count
    const named = (...parts) => ({ tablets: JSON.stringify(parts.flatMap(([n, name, online]) => list(n, () => ({ named: name, online })))) });
    const tablets = async (more) => (await around(snaps(...all, more))).tablets;
    assert.deepEqual(await tablets({ tablets_online: 1, tablets_known: 37, ...named([1, false, true], [2, true, false], [17, false, false]) }), { online: 0, of: 2, named: true }, 'a phone that is online says nothing about the tablets');
    assert.deepEqual(await tablets({ tablets_online: 0, tablets_known: 37, ...named([20, false, false]) }), { online: 0, of: 37, named: false }, 'no device has a name');
    for (const cut of [named([20, false, true]), named([19, false, true], [1, true, false]), named([1, true, false], [19, false, true])]) assert.deepEqual(await tablets({ tablets_online: 19, tablets_known: 30, ...cut }), { online: 19, of: 30, named: false }, 'a tablet can be cut from the list');
    assert.deepEqual(await tablets({ tablets_online: 0, tablets_known: 1, ...named([1, true, false]) }), { online: 0, of: 1, named: true });
    assert.deepEqual(await tablets((t) => ({ tablets_online: 0, ...(t < T(10, 0) ? named([2, false, false]) : named([2, true, false])) })), { online: 0, of: 2, named: false }, 'named in the middle of the time');
    assert.deepEqual(await tablets((t) => ({ tablets_online: 0, ...(t < T(9, 40) ? {} : named([2, true, false])) })), { online: 0, of: 2, named: true }, 'named before it');
    // closed until it opens: the check of 8:59 knows nothing about 9:02
    const shut = { meant_open: 0, opens_at: T(9, 0) }, early = every5(T(8, 4), T(8, 59));
    const morning = (now) => ask({ at: T(9, 2) }, { rounds: early, snaps: early.map((t) => ({ taken_at: t, ...shut })) }, { now: () => now }).then((found) => found.around.closed);
    assert.deepEqual([await morning(T(9, 3)), await around(snaps(...all, shut), T(9, 50)).then((a) => a.closed)], ['part', true], 'one that is told after the opening time was closed by somebody');
    assert.equal((await around(snaps(...all, { meant_open: 0, opens_at: T(20, 0) }))).closed, true);
    // the PC was off from 9:50 on, and the rounds are set to 60 minutes now: the last check before it tells nothing about 10:00
    const off = { rounds: [...every5(T(8, 0), T(9, 50)), ...every5(T(10, 30), NOW)] }, hourly = { every: () => 60 * MIN }, before = snaps(T(9, 0), T(9, 50), { meant_open: 0, tablets_online: 0 });
    assert.deepEqual(await around(before, T(10, 10), off, hourly), { closed: null, tablets: null });
    assert.deepEqual(await around(before, T(10, 0), off, hourly), { closed: 'part', tablets: null });
    assert.deepEqual(await around(snaps(...all), T(10, 0), { rounds: [] }), { closed: null, tablets: null }, 'no round is kept, so nobody knows how long a check holds');
    // only what lies in the time counts: it opened before it, and the checks went on after a gap in the middle
    assert.equal((await around([{ taken_at: T(9, 40), meant_open: 0, opens_at: T(9, 42) }, ...snaps(T(9, 50), T(10, 30))])).closed, null);
    assert.equal((await around(snaps(...all, (t) => ({ meant_open: t < T(10, 5) ? 1 : 0 })).filter((s) => ![T(9, 55), T(10, 0)].includes(s.taken_at)), T(10, 0), { rounds: every5(T(8, 0), NOW, [T(9, 55), T(10, 0)]) })).closed, 'part');
    assert.equal((await around(snaps(...all), T(10, 0), {}, { every: () => MIN })).closed, false, 'a check holds for 10 minutes at least: the setting was longer then');
    // an hourly check holds until the next one, also the one from before the time
    const hours = { rounds: list(9, (i) => T(2, 50) + i * 60 * MIN) }, hour = { taken_at: T(9, 40), meant_open: 0, tablets_online: 0, tablets_known: 2 };
    assert.deepEqual(await around([hour], T(10, 10), { rounds: [...hours.rounds.slice(0, 6), T(8, 40), T(9, 40), T(10, 40)] }, hourly), { closed: true, tablets: { online: 0, of: 2, named: false } });
});

test('an email that went out after the first try is told, and only the one of this sign off counts', async () => {
    const one = (id, at, email_state, more) => ({ received_at: at, committed_at: at + 50, outcome: 'saved', feedback_id: id, email_state, ...more }), kept = (id, at, sent) => ({ id, created_at: Math.floor(at / 1000) * 1000, email_sent_at: sent });
    const rows = [one(1, T(10, 1), 'failed'), one(2, T(10, 2), 'failed'), one(3, T(10, 3), 'failed'), one(4, T(10, 4), 'failed'), one(5, T(10, 5), 'queued'), one(6, T(10, 6), null, { outcome: 'error' }), one(7, T(10, 7), 'sent'), { received_at: T(10, 8), outcome: 'error' }, one(9, T(10, 9), 'failed'), one(10, T(10, 10) + 900, 'queued')];
    const feedback = [
        kept(1, T(10, 1), T(10, 30)), kept(2, T(10, 2), null),
        kept(3, T(10, 20), T(10, 21)),                      // its number was given again, so its own record is gone. So is the one of 9
        kept(4, T(10, 4), T(9, 0)),                         // the clock was set back before its later email, and the record is its own
        kept(5, T(10, 5), T(10, 5, 9)), kept(6, T(10, 6), T(10, 40)), kept(7, T(10, 7), T(10, 45)),
        kept(10, T(10, 10), T(10, 10))                      // in the second it came
    ], want = [T(10, 30), null, undefined, T(9, 0), T(10, 5, 9), T(10, 40), undefined, undefined, undefined, T(10, 10)];
    const told = (found) => [...found.traces].sort((a, b) => a.received_at - b.received_at).map((t) => (t.emailed_at ? +t.emailed_at : t.emailed_at));
    for (const query of [{ at: T(10, 4) }, { from: T(10, 0), to: T(10, 40) }]) assert.deepEqual(told(await ask(query, { rows, feedback })), want);
    assert.deepEqual(told(await ask({ from: T(10, 0), to: T(10, 40), after: `${T(10, 0)}-0` }, { rows, feedback })), want, 'the next pages too');
    const gone = (found) => found.traces.filter((t) => t.no_record).map((t) => t.feedback_id).sort();
    assert.deepEqual(gone(await ask({ at: T(10, 4) }, { rows, feedback })), [3, 9], 'and a record that is gone is told');
    // not read is not "none": the field is missing then
    for (const query of [{ at: T(10, 4) }, { from: T(10, 0), to: T(10, 40), after: `${T(10, 0)}-0` }]) {
        const found = await ask(query, { rows, feedback, fail: /FROM feedback/ });
        assert.deepEqual([found.traces.length, told(found).filter((t) => t !== undefined), gone(found)], [10, [], []]);
    }
    const w = world({ rows: rows.slice(6, 8) });
    await ask({ at: T(10, 4) }, w);
    assert.ok(!w.asked.some((sql) => /FROM feedback/.test(sql)), 'without such a row nothing is asked');
});

test('a part that cannot be read is null and the list still comes, but without the list there is no answer', async () => {
    const rows = [T(10, 20), T(10, 40)], parts = (found) => [found.traces.length, found.count, found.recording, found.around];
    const whole = parts(await ask({ at: T(10, 30) }, { rows }));
    assert.deepEqual(whole, [2, 2, { holes: [], known: true }, { closed: null, tablets: null }]);
    for (const [table, at] of [[/COUNT\(\*\)/, 1], [/health_check_results/, 2], [/FROM incidents/, 2], [/maintenance_snapshots/, 3]]) {
        // without the rounds nobody knows how long a snapshot holds
        assert.deepEqual(parts(await ask({ at: T(10, 30) }, { rows, fail: table })), whole.map((part, i) => (i === at || (at === 2 && i === 3) ? null : part)), String(table));
    }
    // the sign offs in the middle of a gap could not be read, so nobody knows how far it goes
    const gap = { rows, rounds: every5(T(8, 0), NOW, [T(10, 30)]) }, CAME = /SELECT received_at FROM submission_traces/;
    assert.deepEqual(parts(await ask({ at: T(10, 30) }, gap))[2].holes, [{ from: T(10, 25), to: T(10, 35), why: 'nothing' }]);
    assert.deepEqual(parts(await ask({ at: T(10, 30) }, { ...gap, fail: CAME })), [2, 2, null, null]);
    const quiet = world({ rows });
    await ask({ at: T(10, 30) }, quiet);
    const away = world({ rows, ...past(1, [[T(10, 25), T(10, 33)]]) });
    await ask({ at: T(10, 30) }, away);
    for (const w of [quiet, away]) assert.ok(!w.asked.some((sql) => CAME.test(sql)), 'without a gap that has no reason nothing is asked');
    for (const tablets of ['[{', 'null', '{}', '[null]']) assert.deepEqual(parts(await ask({ at: T(10, 30) }, { rows, snaps: [{ taken_at: T(10, 20), tablets_online: 0, tablets_known: 1, tablets }] })), [2, 2, { holes: [], known: true }, null], 'a damaged snapshot: ' + tablets);
    for (const query of [{ at: T(10, 30) }, { from: T(10, 0), to: T(10, 40) }]) await assert.rejects(ask(query, { rows, fail: /ORDER BY t\.received_at/ }), { code: 'ECONNREFUSED' });
    await assert.rejects(ask({ at: T(10, 30) }, { rows, fail: /DESC, t\.id DESC/ }), { code: 'ECONNREFUSED' }, 'half a list is none');
    // more rounds than 24 hours can hold: the table is broken, and a cut list would look like a stretch without a record
    assert.equal((await ask({ at: T(10, 30) }, { rows, rounds: list(3001, (i) => T(9, 0) + i * 1000) })).recording, null);
});

test('a part that hangs costs 3 seconds after the list, not the answer', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const w = world({ rows: [T(10, 31)] }), spin = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
    let said = null;
    const asking = ask({ at: T(10, 30) }, { run: (sql, params) => (/COUNT|health_check/.test(sql) ? new Promise(() => {}) : w.run(sql, params)) }).then((found) => { said = found; });
    await spin();
    t.mock.timers.tick(2999);
    await spin();
    assert.equal(said, null);
    t.mock.timers.tick(1);
    await asking;
    assert.deepEqual([said.traces.length, said.count, said.recording, said.around], [1, null, null, null]);
    // the emails of the next page
    const paging = ask({ from: T(10, 0), to: T(10, 40), after: `${T(10, 0)}-0` }, { run: world({ rows: [{ received_at: T(10, 31), outcome: 'saved', feedback_id: 1, email_state: 'failed' }] }).run, saved: () => new Promise(() => {}) }).then((found) => { said = found; });
    said = null;
    await spin();
    t.mock.timers.tick(2999);
    await spin();
    assert.equal(said, null);
    t.mock.timers.tick(1);
    await paging;
    assert.deepEqual([said.traces.length, 'emailed_at' in said.traces[0]], [1, false]);
});

test('damaged numbers, a time to come and a stretch of more than a day are refused before anything is read', async () => {
    const w = world(), ok = { from: T(9, 0), to: T(10, 0) }, NOT = 'This is not a time that can be looked up.', LATER = 'This time has not come yet.';
    for (const query of [{}, { at: '' }, { at: 'abc' }, { at: '1e12' }, { at: '-1766628372123' }, { at: ' 1766628372123' }, { at: '176662837212' }, { at: 'NaN' }, { from: T(9, 0) }, { to: T(9, 0) }, { from: T(10, 0), to: T(9, 0) }, { from: T(10, 0) - DAY - 1, to: T(10, 0) },
        { ...ok, after: '' }, { ...ok, after: '5' }, { ...ok, after: `${T(9, 30)}-` }, { ...ok, after: `${T(9, 30)}-1 OR 1` }, { ...ok, after: `${T(8, 59)}-5` }, { ...ok, after: `${T(10, 1)}-5` }, { at: T(9, 0), after: `${T(9, 0)}-5` }]) assert.deepEqual(await ask(query, w), { error: NOT }, JSON.stringify(query));
    assert.deepEqual(await find({ at: [String(T(9, 0))] }, { run: w.run, now: () => NOW }), { error: NOT }, 'the same name twice in the address');
    for (const query of [{ at: NOW + MIN + 1 }, { at: '9999999999999' }, { from: NOW + 2 * MIN, to: NOW + 3 * MIN }]) assert.deepEqual(await ask(query, w), { error: LATER });
    assert.equal(w.asked.length, 0);
    // the clock of the page can be a little ahead, a whole day is no more than a day, and the end of a stretch is now at the latest
    assert.equal((await ask({ at: NOW + MIN }, w)).to, NOW);
    assert.equal((await ask({ from: T(0, 0), to: T(24, 0) }, w)).to, NOW);
    const ahead = await ask({ from: NOW + 30000, to: NOW + MIN }, w);
    assert.deepEqual([ahead.from, ahead.to, ahead.around.closed], [NOW + 30000, NOW + 30000, null], 'nothing is known about a time that is not there yet');
    // the newest ones: 'now' is the clock of the server, and nothing else is taken for a word
    const newest = await ask({ at: 'now' }, { rows: [T(10, 40), T(9, 0)] });
    assert.deepEqual([times(newest), newest.from, newest.to], [[T(10, 40), T(9, 0)], NOW - 15 * MIN, NOW]);
    assert.deepEqual([await ask({ at: 'Now' }, w), await ask({ from: 'now', to: 'now' }, w)], [{ error: NOT }, { error: NOT }]);
    // 31 days ago nothing is kept any more, and just after midnight the evening before is still there
    const old = await ask({ at: NOW - 31 * DAY }, { rows: [NOW - 29 * DAY] });
    assert.deepEqual([old.count, old.before, old.after], [0, null, NOW - 29 * DAY]);
    const midnight = await ask({ at: T(0, 5) }, { rows: [T(0, -3), T(0, 4)] }, { now: () => T(0, 6) });
    assert.deepEqual([times(midnight), midnight.from, midnight.to], [[T(0, 4), T(0, -3)], T(0, -10), T(0, 6)]);
});

test('each list walks the index of the arrival, and an answer tells when the recording is switched off', async () => {
    const w = world(), sqls = [];
    await ask({ at: T(10, 0) }, w);
    await ask({ from: T(9, 0), to: T(10, 0) }, w);
    for (const sql of w.asked.filter((s) => /submission_traces t/.test(s))) sqls.push(/WHERE ([\s\S]*?)(?: ORDER BY| AND NOT)/.exec(sql.replace(/\s+/g, ' '))[1]);
    assert.deepEqual([...new Set(sqls)].sort(), ['t.received_at < ?', 't.received_at >= ? AND t.received_at <= ?', 't.received_at >= ? AND t.received_at <= ? AND (t.received_at > ? OR t.id > ?)']);
    assert.ok(w.asked.filter((s) => /ORDER BY t\./.test(s)).every((s) => s.startsWith(twinFeed.LIST_SQL.split('FROM')[0])), 'the same columns as the list of the card');
    assert.deepEqual([(await ask({ at: T(10, 0) }, w)).off, (await ask({ at: T(10, 0) }, w, { recording: () => false })).off], [false, true]);
});

test('how far apart the rounds are comes from the settings, in seconds', async (t) => {
    const settings = require('../../backend/features/aiops/settings'), first = { rounds: [T(10, 0), T(10, 30)] };
    for (const [seconds, holes] of [[1800, 0], [300, 1], [undefined, 1]]) {
        t.mock.method(settings, 'read', () => ({ healthEverySeconds: seconds }));
        assert.equal((await ask({ from: T(10, 0), to: T(10, 30) }, first, { every: undefined })).recording.holes.length, holes, String(seconds));
    }
});

test('the route: signed in only, never kept by the browser, and a list that cannot be read is an error', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const app = express(), site = http.createServer(app), w = world({ rows: [{ received_at: Date.now() - MIN, outcome: 'saved', feedback_id: 1, email_state: 'failed' }] });
    app.use((req, res, next) => { res.set('Connection', 'close'); req.session = req.headers['x-test-user'] ? { user: { username: 'tester', role: 'staff' } } : {}; next(); });
    app.use('/twin', require('../../backend/features/trace/twinRoutes'));
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    const get = async (query, headers = { 'x-test-user': '1' }) => { const r = await fetch(`http://127.0.0.1:${site.address().port}/twin/find?${query}`, { headers }); return [r.status, r.headers.get('cache-control'), await r.json()]; };
    try {
        answer = w.run;
        assert.equal((await get('at=' + Date.now(), {}))[0], 401);
        assert.deepEqual(await get('at=abc'), [400, 'no-store', { success: false, error: 'This is not a time that can be looked up.' }]);
        assert.equal(w.asked.length, 0);
        const [status, cache, body] = await get('at=' + Date.now());
        assert.deepEqual([status, cache, body.success, body.traces.length, body.count, [...pools]], [200, 'no-store', true, 1, 1, ['twin-feed', 'twin-saved']], 'the emails over other connections than the list, and nothing over those of the saves');
        answer = async () => down();
        assert.deepEqual(await get('at=' + Date.now()), [500, 'no-store', { success: false, error: 'The sign offs could not be read. Try again.' }]);
        // the terminal says why, once. A next page has no other part that would say it
        answer = async () => { throw Object.assign(new Error('x'), { code: 'NEXT_PAGE_LOST' }); };
        const from = Date.now() - 2 * MIN, lost = () => warn.mock.calls.filter((call) => /NEXT_PAGE_LOST/.test(call.arguments[0])).length;
        for (let i = 0; i < 2; i += 1) assert.equal((await get(`from=${from}&to=${from + MIN}&after=${from}-1`))[0], 500);
        assert.equal(lost(), 1);
    } finally {
        answer = async () => [];
        site.closeAllConnections();
        await new Promise((resolve) => site.close(resolve));
    }
});
// <Jun Kai end>
