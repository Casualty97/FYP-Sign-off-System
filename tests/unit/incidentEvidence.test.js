// Checks for the saved copies of what the servers' readings showed around each time an incident opened
// (backend/features/maintenance/incidentEvidence.js): when a copy is partial or final, that a final copy never changes,
// that a failed write leaves the old copy, that the folder stays within its limits and notes what it removed, and that
// a copy which is missing, removed or damaged is never read as "nothing was seen". No database, no network: an incident
// store in memory and temp folders for the readings and the copies.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const evidence = require('../../backend/features/maintenance/incidentEvidence');
const diagnosis = require('../../backend/features/maintenance/serverDiagnosis');
const readingFiles = require('../../backend/features/aiops/serverReadings');
const { memoryStore } = require('../../backend/features/aiops/incidents');

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OPENED = '2026-12-17T04:00:00.000Z';
const O = Date.parse(OPENED);
const STARTED = '2026-12-17T01:00:00.000Z';
// the range the readings are read over for a start at O: 5 s before the 10 minutes before it to 80 s after the 2 minutes after it
const READ = [O - 10 * MIN - 5 * SEC, O + 2 * MIN + 80 * SEC];
// the first moment a copy is final, 3 min 55 s after the start: the range read is over and the next reading after it
// is due (one step of 30 s and 5 s more)
const OVER = O + 235 * SEC;
const SLOW_DB = { fingerprint: 'services:slow:database', detector: 'services', kind: 'slow', subject: 'database', severity: 'warn', status: 'open', title: 'The database answers slowly' };
const iso = (ms) => new Date(ms).toISOString();

// what the module said (quietly, and aloud for a removal), so a test can count it and the test output stays clean
const said = [];
const told = [];
console.debug = (line) => { said.push(String(line)); };
console.log = (line) => { told.push(String(line)); };

// one server's readings every 30 seconds around a start, from and to in seconds from it
function series({ at = O, from = -600, to = 180, pid = 10, change = () => ({}) } = {}) {
    const out = [];
    for (let s = from; s <= to; s += 30) {
        const t = at + s * SEC;
        out.push({
            at: iso(t), pid, started: STARTED, cpu: 5, cpuMs: 1500, rssMb: 200, heapMb: 60, heapLimitMb: 4096, loopP99Ms: 2, loopMaxMs: 10,
            pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 }, mono: t - Date.parse(STARTED), spanMs: 30000, watched: ['main'], ...change(s)
        });
    }
    return out;
}

// adds reading lines to the day files of one server, the way serverReadings.js names them
function put(dir, server, lines) {
    for (const line of lines) fs.appendFileSync(path.join(dir, `${server}-${line.at.slice(0, 10)}.jsonl`), JSON.stringify(line) + '\n');
}

// a fresh set of folders and an incident store; the module forgets what it knew, like a server that just started
function world(t) {
    evidence.reset();
    said.length = 0;
    told.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'incident-evidence-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const w = { root, dir: path.join(root, 'evidence'), readingsDir: path.join(root, 'readings'), store: memoryStore() };
    fs.mkdirSync(w.readingsDir);
    w.sweep = (now, limits, store = w.store) => evidence.sweep({ store, dir: w.dir, readingsDir: w.readingsDir, now, limits });
    w.names = () => (fs.existsSync(w.dir) ? fs.readdirSync(w.dir).sort() : []);
    w.file = (id, at = O) => path.join(w.dir, `${id}-${at}.json`);
    w.text = (id, at = O) => fs.readFileSync(w.file(id, at), 'utf8');
    w.record = (id, at = O) => JSON.parse(w.text(id, at));
    w.both = (lines) => { put(w.readingsDir, 'admin', lines); put(w.readingsDir, 'kiosk', lines); };
    return w;
}

async function open(store, at = O, row = {}) {
    const id = await store.insert({ ...SLOW_DB, opened_at: iso(at), last_seen_at: iso(at), ...row });
    await store.addEvent(id, 'opened', { severity: 'warn' }, iso(at));
    return id;
}

async function resolve(store, id, at) {
    await store.update(id, { status: 'resolved', resolved_at: iso(at) });
    await store.addEvent(id, 'resolved', {}, iso(at));
}

async function reopen(store, id, at) {
    const row = await store.get(id);
    await store.update(id, { status: 'open', resolved_at: null, last_seen_at: iso(at), occurrences: row.occurrences + 1 });
    await store.addEvent(id, 'reopened', { severity: 'warn' }, iso(at));
}

// a store that answers like the given one, with some calls replaced
const storeWith = (store, changes) => ({ ...store, ...changes });

// runs fn with one fs.promises call replaced, and puts the real one back
async function withFs(name, fake, fn) {
    const real = fs.promises[name];
    fs.promises[name] = (...args) => fake(real, ...args);
    try {
        return await fn();
    } finally {
        fs.promises[name] = real;
    }
}

// a copy and the list of removed copies are read through open(file, 'r'): the fake sees only those, never a temp file
const withRead = (fake, fn) => withFs('open', (real, file, flags, ...rest) => (flags === 'r' ? fake(real, file, flags, ...rest) : real(file, flags, ...rest)), fn);

const failWith = (code) => Object.assign(new Error(`${code}: made up for the test`), { code });

test('a copy says of a start that the incident\'s own fix made it, as the page does while the readings are kept', async (t) => {
    const w = world(t);
    const start = O + 45 * SEC;
    put(w.readingsDir, 'admin', series());
    put(w.readingsDir, 'kiosk', [...series({ to: -30 }), ...series({ from: 60, pid: 11, change: (s) => ({ started: iso(start), mono: s * SEC - 45 * SEC, spanMs: Math.min(30, s - 45) * SEC }) })]);
    const id = await open(w.store, O, { fingerprint: 'services:down:kiosk', kind: 'down', subject: 'kiosk' });
    await w.store.addEvent(id, 'fix', { fix: 'start-kiosk', by: 'automatic', automatic: true, attempt: 'a1' }, iso(start - 5 * SEC));
    await w.store.addEvent(id, 'fix-done', { fix: 'start-kiosk', ok: true, message: 'Server started successfully', attempt: 'a1' }, iso(start + 8 * SEC));
    await w.sweep(OVER);
    const live = await diagnosis.forIncident(await w.store.get(id), OVER, w.readingsDir, () => w.store.events(id));
    for (const result of [w.record(id).diagnosis, live]) {
        const restart = result.causes.find((c) => c.key === 'restart');
        assert.deepEqual([restart.for, restart.byFix], [['The kiosk server started again at 12:00 pm. That was the fix of this incident starting it.'], true]);
    }
    assert.equal((await evidence.forIncident(await w.store.get(id), w.dir)).episodes[0].diagnosis.causes.find((c) => c.key === 'restart').byFix, true);
});

test('a copy is partial while the range it reads is not over, and final one reading step and 5 s after it', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);

    assert.deepEqual(await w.sweep(O + 60 * SEC), { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
    const partial = w.record(id);
    assert.equal(partial.state, 'partial');
    assert.equal(partial.finalisedAt, null);
    assert.equal(partial.capturedAt, iso(O + 60 * SEC));
    assert.equal(partial.readings.admin.length, 23);

    w.both(series({ from: 90, to: 180 }));
    assert.equal((await w.sweep(OVER - 1)).partials, 1);
    assert.equal(w.record(id).state, 'partial');
    assert.equal(w.record(id).readings.kiosk.length, 27);

    // a restart in between changes nothing: the partial copy on disk is picked up again
    evidence.reset();
    assert.deepEqual(await w.sweep(OVER), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    const row = await w.store.get(id);
    assert.deepEqual(diagnosis.readRangeOf(diagnosis.windowOf(row, OVER, OPENED)), READ);
    const lines = await readingFiles.readWindow(READ[0], READ[1], w.readingsDir);
    const final = w.record(id);
    assert.deepEqual(final, {
        format: 1, rulesVersion: diagnosis.RULES_VERSION, incidentId: id, detector: 'services', kind: 'slow', subject: 'database',
        // the range that was read, which is wider than the minutes the diagnosis judges
        openedAt: OPENED, episodeStart: OPENED, window: { from: iso(READ[0]), to: iso(READ[1]) },
        state: 'final', capturedAt: iso(OVER), finalisedAt: iso(OVER), readingsAvailable: true, readingsState: READ_BOTH,
        // the time of each server's newest line in the copy
        readingsEnd: { admin: iso(O + 180 * SEC), kiosk: iso(O + 180 * SEC) },
        // the lines exactly as they were read, and the diagnosis exactly as diagnose() gave it for that range
        readings: lines, diagnosis: JSON.parse(JSON.stringify(diagnosis.diagnose(row, lines, OVER, OPENED, READ)))
    });
    assert.deepEqual([final.diagnosis.from, final.diagnosis.to], [iso(O - 10 * MIN), iso(O + 2 * MIN)]);
    assert.equal(final.diagnosis.used, true);
    assert.deepEqual(final.diagnosis.readings, { admin: 25, kiosk: 25 });
});

test('a final copy is never written again, also after a restart and when the readings changed', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const text = w.text(id);

    fs.rmSync(w.readingsDir, { recursive: true });
    fs.mkdirSync(w.readingsDir);
    w.both(series({ change: () => ({ cpu: 99, cpuMs: 29700 }) }));
    assert.deepEqual(await w.sweep(O + HOUR + 2 * MIN), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.equal(w.text(id), text);

    evidence.reset();
    assert.deepEqual(await w.sweep(O + 2 * HOUR), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.equal(w.text(id), text);

    // the memory of which copies are final is emptied when it has grown large: the copy on disk still says it is final
    for (let i = 0; i <= 20000; i += 1) evidence._state.finals.add(`0-${i}`);
    await w.sweep(O + 2 * HOUR + 2 * MIN);
    assert.equal(evidence._state.finals.size, 0);
    evidence._state.settled.clear();
    assert.deepEqual(await w.sweep(O + 2 * HOUR + 4 * MIN), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.equal(w.text(id), text);
    assert.equal(evidence._state.finals.size, 1);
});

test('after a restart an episode that was missed is saved as final from the readings still on disk', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    await resolve(w.store, id, O + 20 * MIN);

    assert.equal((await w.sweep(O + 2 * DAY)).finals, 1);
    const record = w.record(id);
    assert.equal(record.state, 'final');
    assert.equal(record.capturedAt, iso(O + 2 * DAY));
    assert.equal(record.finalisedAt, iso(O + 2 * DAY));
    assert.equal(record.readingsAvailable, true);
    assert.equal(record.readings.admin.length, 27);
    assert.deepEqual(record.diagnosis.readings, { admin: 25, kiosk: 25 });
});

test('when the readings are already gone the copy says so: not known for every cause, never nothing seen', async (t) => {
    const w = world(t);
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 2 * DAY)).finals, 1);
    const record = w.record(id);
    assert.equal(record.state, 'final');
    assert.equal(record.readingsAvailable, false);
    assert.deepEqual(record.readings, { admin: [], kiosk: [] });
    assert.ok(record.diagnosis.causes.length > 0);
    for (const cause of record.diagnosis.causes) assert.equal(cause.verdict, 'not known', cause.key);
    assert.equal(record.diagnosis.complete, false);
    assert.ok(record.diagnosis.unknown.length > 0);
});

test('an episode older than the readings are kept gets no copy, and a partial copy of it stays partial', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const text = w.text(id);
    // the server was off for 4 days: the readings of that time are deleted by then, so nothing more can be added
    evidence.reset();
    assert.deepEqual(await w.sweep(O + 4 * DAY), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.equal(w.text(id), text);

    // an incident that is still open after 5 days: its start is older than any readings kept
    const w2 = world(t);
    w2.both(series({ at: O - 5 * DAY }));
    await open(w2.store, O - 5 * DAY);
    assert.deepEqual(await w2.sweep(O), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w2.names(), []);
});

test('each time a reopened incident opened gets its own copy with its own readings', async (t) => {
    const w = world(t);
    const again = O + 30 * MIN;
    w.both(series());
    w.both(series({ at: again, pid: 11, change: () => ({ cpu: 80, cpuMs: 24000 }) }));
    const id = await open(w.store);
    await resolve(w.store, id, O + 10 * MIN);
    await reopen(w.store, id, again);

    assert.equal((await w.sweep(O + HOUR)).finals, 2);
    assert.deepEqual(w.names(), [`${id}-${O}.json`, `${id}-${again}.json`]);
    const [first, second] = [w.record(id), w.record(id, again)];
    assert.equal(first.diagnosis.started, OPENED);
    assert.equal(first.diagnosis.reopened, false);
    assert.equal(first.readings.admin[0].at, iso(O - 10 * MIN));
    assert.equal(first.readings.admin.every((line) => line.pid === 10), true);
    assert.equal(second.diagnosis.started, iso(again));
    assert.equal(second.diagnosis.reopened, true);
    assert.equal(second.episodeStart, iso(again));
    assert.equal(second.openedAt, OPENED);
    assert.equal(second.readings.admin[0].at, iso(again - 10 * MIN));
    assert.equal(second.readings.admin.every((line) => line.pid === 11), true);

    // only the newer episode is within the 3 days: the older one is left as it is
    const w2 = world(t);
    const old = await open(w2.store, O - 5 * DAY);
    await resolve(w2.store, old, O - 5 * DAY + 10 * MIN);
    await reopen(w2.store, old, O);
    assert.equal((await w2.sweep(O + HOUR)).finals, 1);
    assert.deepEqual(w2.names(), [`${old}-${O}.json`]);
});

test('a test incident and a kind the servers cannot explain get no copy', async (t) => {
    const w = world(t);
    w.both(series());
    await open(w.store, O, { fingerprint: 'test:services:slow:database' });
    await open(w.store, O, { detector: 'test' });
    await open(w.store, O, { fingerprint: 'services:down:email', kind: 'down', subject: 'email' });
    let asked = 0;
    const store = storeWith(w.store, { events: async (id) => { asked += 1; return w.store.events(id); } });
    assert.deepEqual(await w.sweep(O + 60 * SEC, undefined, store), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(await w.sweep(O + HOUR, undefined, store), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w.names(), []);
    // each of them is passed over before the database is asked for its events
    assert.equal(asked, 0);
});

test('the first opening is saved under the time on the incident row when its event is a moment earlier', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await w.store.insert({ ...SLOW_DB, opened_at: OPENED, last_seen_at: OPENED });
    await w.store.addEvent(id, 'opened', {}, iso(O - 400));
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
    assert.equal(w.record(id).diagnosis.started, OPENED);

    // an incident with no opening event still opened once
    const bare = await w.store.insert({ ...SLOW_DB, opened_at: iso(O + MIN), last_seen_at: iso(O + MIN) });
    assert.equal((await w.sweep(O + HOUR + 2 * MIN)).finals, 1);
    assert.equal(w.record(bare, O + MIN).episodeStart, iso(O + MIN));
});

test('an opening the diagnosis does not take as a start is not saved under another start', async (t) => {
    const w = world(t);
    const now = O + HOUR;
    // the row says the incident closed 5 days ago, but an event says it opened again an hour ago
    const row = { ...SLOW_DB, id: 7, status: 'resolved', opened_at: iso(now - 5 * DAY), resolved_at: iso(now - 5 * DAY + 10 * MIN), last_seen_at: iso(now - 5 * DAY), occurrences: 1 };
    const events = [
        { id: 1, incident_id: 7, type: 'opened', at: row.opened_at },
        { id: 2, incident_id: 7, type: 'resolved', at: row.resolved_at },
        { id: 3, incident_id: 7, type: 'reopened', at: OPENED }
    ];
    const store = { list: async () => [row], events: async () => events };
    assert.deepEqual(await w.sweep(now, undefined, store), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w.names(), []);
});

test('an opening later than the clock is left for a later sweep', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    // the PC clock was set back an hour
    assert.deepEqual(await w.sweep(O - HOUR), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.equal((await w.sweep(O - HOUR + 2 * MIN)).later, 1);
    assert.equal((await w.sweep(O - HOUR + 4 * MIN)).later, 1);
    assert.deepEqual(w.names(), []);
    assert.equal((await w.sweep(OVER)).finals, 1);
    assert.equal(w.record(id).state, 'final');
});

test('a partial copy is not replaced by one made at an earlier clock time', async (t) => {
    const w = world(t);
    w.both(series({ to: 90 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 100 * SEC)).partials, 1);
    const text = w.text(id);
    assert.deepEqual(await w.sweep(O + 50 * SEC), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.equal(w.text(id), text);
});

test('a failed rename leaves the old copy, leaves no temp file, and the next sweep tries again', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const text = w.text(id);
    w.both(series({ from: 90, to: 180 }));

    let tries = 0;
    await withFs('rename', () => { tries += 1; throw failWith('EPERM'); }, async () => {
        assert.deepEqual(await w.sweep(OVER), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
        assert.deepEqual(await w.sweep(OVER + 2 * MIN), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    });
    // Windows refuses a rename while another program holds the file, so each write tries a few times
    assert.equal(tries, 10);
    assert.equal(w.text(id), text);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
    assert.equal(said.filter((line) => line.includes('a copy could not be saved')).length, 1);
    const read = await evidence.forIncident(await w.store.get(id), w.dir);
    assert.equal(read.episodes.length, 1);
    assert.equal(read.episodes[0].state, 'partial');

    let held = 0;
    await withFs('rename', (real, ...args) => { held += 1; if (held <= 2) throw failWith('EBUSY'); return real(...args); }, async () => {
        assert.equal((await w.sweep(OVER + 4 * MIN)).finals, 1);
    });
    assert.equal(held, 3);
    assert.equal(w.record(id).state, 'final');
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
});

test('a full disk while the temp file is written leaves the old copy', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const text = w.text(id);
    // only the temp file is opened for writing: the saved copy is opened to be read and must still be readable
    await withFs('open', (real, file, flags) => { if (flags === 'w') throw failWith('ENOSPC'); return real(file, flags); }, async () => {
        assert.equal((await w.sweep(OVER)).later, 1);
    });
    assert.deepEqual(said, ['[incident evidence] a copy could not be saved: ENOSPC: made up for the test. The next sweep tries again.']);
    assert.equal(w.text(id), text);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
});

test('a temp file is never read as a copy, and an old one is cleaned up', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    const now = O + HOUR;
    assert.equal((await w.sweep(now)).finals, 1);
    const text = w.text(id);
    fs.rmSync(w.file(id));
    const stale = path.join(w.dir, `.${id}-${O}.json.99.1.tmp`);
    const fresh = path.join(w.dir, `.${id}-${O}.json.99.2.tmp`);
    fs.writeFileSync(stale, text);
    fs.writeFileSync(fresh, text);
    fs.utimesSync(stale, new Date(now - 11 * MIN), new Date(now - 11 * MIN));
    fs.utimesSync(fresh, new Date(now - 5 * MIN), new Date(now - 5 * MIN));

    assert.deepEqual((await evidence.forIncident(await w.store.get(id), w.dir)).episodes, []);
    await w.sweep(now);
    assert.deepEqual(w.names(), [path.basename(fresh)]);
});

test('broken JSON, another format and a copy under the wrong name read as could not be read', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const text = w.text(id);
    // the same copy as if it had been made for another start, with one thing changed
    const copyAt = (ms, change = (r) => r) => {
        const r = JSON.parse(text);
        r.episodeStart = iso(ms);
        r.diagnosis.started = iso(ms);
        return JSON.stringify(change(r));
    };
    const damaged = [
        () => text, // a copy under a name that is not its own
        () => '{"format":1,"incidentId":',
        (ms) => copyAt(ms, (r) => ({ ...r, format: 2 })),
        (ms) => copyAt(ms, (r) => ({ ...r, incidentId: id + 1 })),
        (ms) => copyAt(ms, (r) => ({ ...r, state: 'done' })),
        (ms) => copyAt(ms, (r) => ({ ...r, capturedAt: 'some day' })),
        (ms) => copyAt(ms, (r) => ({ ...r, finalisedAt: null })),
        (ms) => copyAt(ms, (r) => ({ ...r, rulesVersion: '1' })),
        (ms) => copyAt(ms, (r) => { delete r.readingsAvailable; return r; }),
        (ms) => copyAt(ms, (r) => { delete r.readingsState; return r; }),
        (ms) => copyAt(ms, (r) => ({ ...r, readingsState: { admin: 'read' } })),
        (ms) => copyAt(ms, (r) => ({ ...r, readingsState: { admin: 'read', kiosk: 'gone' } })),
        (ms) => copyAt(ms, (r) => ({ ...r, diagnosis: { used: false } })),
        (ms) => copyAt(ms, (r) => ({ ...r, diagnosis: { ...r.diagnosis, causes: null } })),
        (ms) => copyAt(ms, (r) => ({ ...r, diagnosis: { ...r.diagnosis, started: OPENED } })),
        (ms) => copyAt(ms, (r) => ({ ...r, episodeStart: OPENED })),
        (ms) => copyAt(ms, (r) => ({ ...r, diagnosis: { ...r.diagnosis, used: false } })),
        () => 'null'
    ];
    damaged.forEach((make, i) => fs.writeFileSync(w.file(id, O + (i + 1) * 1000), make(O + (i + 1) * 1000)));
    // the same change of start alone leaves a copy that reads, so each one above fails for its own reason
    const good = O + 60 * 1000;
    fs.writeFileSync(w.file(id, good), copyAt(good));
    fs.writeFileSync(w.file(id + 1, O + 4000), text);
    // before the incident opened: a leftover of another incident that had this id
    fs.writeFileSync(w.file(id, O - 1000), 'not json');
    fs.writeFileSync(path.join(w.dir, 'evicted.json'), JSON.stringify({ format: 1, complete: true, entries: [] }));

    const read = await evidence.forIncident(await w.store.get(id), w.dir);
    assert.deepEqual(read.episodes.map((e) => [e.episodeStart, e.unreadable === true, e.state]), [
        [OPENED, false, 'final'], ...damaged.map((make, i) => [iso(O + (i + 1) * 1000), true, undefined]), [iso(good), false, 'final']
    ]);
    assert.deepEqual(await evidence.readRecord(w.dir, id + 1, O + 4000), { unreadable: true });
    assert.deepEqual(await evidence.readRecord(w.dir, id, O + 500), { missing: true });
    assert.deepEqual(await evidence.readRecord(w.dir, '../x', O), { unreadable: true });
});

test('a copy whose lists hold an item the diagnosis never makes cannot be read, so no page meets an item it cannot draw', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const text = w.text(id);
    const cause = (change) => (r) => ({ ...r, diagnosis: { ...r.diagnosis, causes: [{ ...r.diagnosis.causes[0], ...change }, ...r.diagnosis.causes.slice(1)] } });
    const diag = (change) => (r) => ({ ...r, diagnosis: { ...r.diagnosis, ...change } });
    const lines = (change) => (r) => ({ ...r, readings: { ...r.readings, ...change } });
    const bad = [
        diag({ causes: [null] }), diag({ causes: [5] }), diag({ causes: ['restart'] }), diag({ causes: [{}] }),
        cause({ verdict: 'maybe' }), cause({ verdict: null }), cause({ title: 7 }), cause({ key: null }),
        cause({ for: 'a sentence' }), cause({ for: [null] }), cause({ against: [5] }), cause({ unknown: [{}] }), cause({ against: undefined }),
        diag({ unknown: 'a sentence' }), diag({ unknown: [null] }), diag({ readings: null }), diag({ readings: { admin: '27', kiosk: 27 } }),
        diag({ readings: { admin: 27 } }), diag({ from: 'some day' }), diag({ to: undefined }), diag({ complete: 'yes' }), diag({ reopened: 'no' }),
        diag({ group: 5 }),
        (r) => ({ ...r, readings: 'lines' }), (r) => ({ ...r, readings: null }), lines({ admin: 'lines' }), lines({ admin: [null] }),
        lines({ admin: [5] }), lines({ kiosk: [{ at: 'some day' }] }), lines({ kiosk: undefined }), (r) => ({ ...r, linesLeftOut: true }),
        (r) => ({ ...r, readingsEnd: { ...r.readingsEnd, admin: 'some day' } }), (r) => ({ ...r, readingsEnd: { ...r.readingsEnd, kiosk: 5 } })
    ];
    fs.rmSync(w.file(id));
    bad.forEach((change, i) => fs.writeFileSync(w.file(id, O + (i + 1) * 1000), copyFor(text, id, O + (i + 1) * 1000, change)));
    // the same copy under another start reads, also with one server's lines not read or with every line left out, so
    // each change above fails for its own reason
    const good = [(r) => r, lines({ admin: null }), lines({ admin: null, kiosk: null }), (r) => ({ ...r, readings: null, linesLeftOut: true }),
        (r) => ({ ...r, readingsEnd: { ...r.readingsEnd, admin: null } })];
    good.forEach((change, i) => fs.writeFileSync(w.file(id, O + (100 + i) * 1000), copyFor(text, id, O + (100 + i) * 1000, change)));

    const read = await evidence.forIncident(await w.store.get(id), w.dir);
    assert.deepEqual(read.episodes.map((e) => [e.episodeStart, e.unreadable === true]), [
        ...bad.map((change, i) => [iso(O + (i + 1) * 1000), true]), ...good.map((change, i) => [iso(O + (100 + i) * 1000), false])
    ]);
    const list = await evidence.listSaved({ dir: w.dir, limit: 40 });
    assert.deepEqual([list.total, list.shown.length, list.unreadable], [bad.length + good.length, good.length, bad.length]);
});

test('a copy of every kind of incident reads back whole', async (t) => {
    const w = world(t);
    // the figures make each cause hold sentences for and against, so every list of the diagnosis has items
    w.both(series({ change: (s) => (s === 0 ? { cpu: 99, cpuMs: 29700, rssMb: 15000, heapMb: 4000, loopMaxMs: 1800 } : {}) }));
    const ids = [
        await open(w.store, O),
        await open(w.store, O, { fingerprint: 'spike:high:memory', detector: 'spike', kind: 'high', subject: 'memory' }),
        await open(w.store, O, { fingerprint: 'drift:high:cpu', detector: 'drift', kind: 'high', subject: 'cpu' })
    ];
    assert.equal((await w.sweep(O + HOUR)).finals, 3);
    const groups = [];
    for (const id of ids) {
        const got = await evidence.readRecord(w.dir, id, O);
        assert.ok(got.record, `copy of incident ${id}`);
        groups.push(got.record.diagnosis.group);
        const sentences = got.record.diagnosis.causes.reduce((n, c) => n + c.for.length + c.against.length + c.unknown.length, 0);
        assert.ok(sentences > 0, `sentences of incident ${id}`);
    }
    assert.deepEqual(groups, ['requests', 'memory', 'cpu']);
    assert.equal((await evidence.listSaved({ dir: w.dir })).unreadable, 0);
});

test('a copy that cannot be read is left alone, not written over', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    fs.mkdirSync(w.dir);
    fs.writeFileSync(w.file(id), 'damaged');
    assert.deepEqual(await w.sweep(O + HOUR), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.equal(w.text(id), 'damaged');
    assert.deepEqual((await evidence.forIncident(await w.store.get(id), w.dir)).episodes, [{ episodeStart: OPENED, unreadable: true }]);

    // a copy that is there but cannot be opened is not the same as no copy
    const w2 = world(t);
    w2.both(series());
    const held = await open(w2.store);
    fs.mkdirSync(w2.file(held), { recursive: true });
    assert.deepEqual(await evidence.readRecord(w2.dir, held, O), { unreadable: true });
    assert.deepEqual(await w2.sweep(O + HOUR), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.equal(said.filter((line) => line.includes('a saved copy could not be read')).length, 1);
    assert.deepEqual((await evidence.forIncident(await w2.store.get(held), w2.dir)).episodes, [{ episodeStart: OPENED, unreadable: true }]);
});

test('a copy of another incident that had the same id is not shown and not written over', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const text = w.text(id);

    // the database was set up again: the same id and time, another incident
    const w2 = world(t);
    const other = await open(w2.store, O, { fingerprint: 'services:slow:kiosk', subject: 'kiosk' });
    assert.equal(other, id);
    fs.mkdirSync(w2.dir);
    fs.writeFileSync(w2.file(id), text);
    assert.deepEqual((await evidence.forIncident(await w2.store.get(other), w2.dir)).episodes, []);
    assert.equal((await w2.sweep(O + HOUR)).later, 1);
    assert.equal(w2.text(id), text);

    const w3 = world(t);
    const later = await open(w3.store, O + 1);
    fs.mkdirSync(w3.dir);
    fs.writeFileSync(w3.file(later), text);
    assert.deepEqual((await evidence.forIncident(await w3.store.get(later), w3.dir)).episodes, []);

    // the same id, start and subject: another detector, or another first opening time, is still another incident
    for (const change of [{ detector: 'devices' }, { openedAt: iso(O - HOUR) }]) {
        const w4 = world(t);
        w4.both(series());
        const same = await open(w4.store);
        const other = JSON.stringify({ ...JSON.parse(text), ...change });
        fs.mkdirSync(w4.dir);
        fs.writeFileSync(w4.file(same), other);
        assert.deepEqual((await evidence.forIncident(await w4.store.get(same), w4.dir)).episodes, [], JSON.stringify(change));
        assert.equal((await w4.sweep(O + HOUR)).later, 1);
        assert.equal(w4.text(same), other);
    }
});

test('no id or time can make a path outside the folder', async (t) => {
    const w = world(t);
    const inside = path.join(w.dir, `5-${O}.json`);
    assert.equal(evidence.fileOf(w.dir, 5, O), inside);
    // numbers only: text is never put into a file name, also when it is made of digits
    for (const id of ['5', '../5', '..\\5', '5/../../x', 0, -5, 1.5, NaN, null, undefined, 1e16, {}]) assert.equal(evidence.fileOf(w.dir, id, O), null, String(id));
    for (const at of [String(O), '../x', 5, 0, -O, O + 0.5, NaN, null, O * 100]) assert.equal(evidence.fileOf(w.dir, 5, at), null, String(at));
    assert.equal(evidence.pathIn(w.dir, 'a.json'), path.join(w.dir, 'a.json'));
    for (const name of ['../a.json', 'sub/a.json', '../evidence/../a.json', path.join(w.root, 'a.json')]) assert.equal(evidence.pathIn(w.dir, name), null, name);

    w.both(series());
    const rows = ['../../evil', '5/../6', '5.json', -3, 2.5].map((id) => ({ ...SLOW_DB, id, opened_at: OPENED, last_seen_at: OPENED, occurrences: 1 }));
    let asked = 0;
    const store = { list: async () => rows, events: async () => { asked += 1; return [{ id: 1, type: 'opened', at: OPENED }]; } };
    assert.deepEqual(await w.sweep(O + HOUR, undefined, store), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(fs.readdirSync(w.root).sort(), ['readings']);
    // a row without a usable id is passed over before anything is asked or read for it
    assert.equal(asked, 0);
    assert.equal(await evidence.forIncident({ ...rows[0] }, w.dir), null);
});

test('a row whose opening time cannot be read or does not fit a file name gets no copy and stops nothing else', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    const bad = { ...SLOW_DB, id: 50, opened_at: 'never', last_seen_at: OPENED, occurrences: 1 };
    let asked = 0;
    const store = storeWith(w.store, {
        list: async (query) => [bad].concat(await w.store.list(query)),
        events: async (i) => { if (i !== 50) return w.store.events(i); asked += 1; return [{ id: 9, incident_id: 50, type: 'opened', at: OPENED }]; }
    });
    assert.deepEqual(await w.sweep(O + HOUR, undefined, store), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.equal(asked, 1);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);

    // a PC clock set to 2001: the start is too short for a file name
    const w2 = world(t);
    const then = Date.parse('2001-01-01T00:00:00.000Z');
    put(w2.readingsDir, 'admin', series({ at: then }));
    await open(w2.store, then);
    assert.equal(evidence.fileOf(w2.dir, 1, then), null);
    assert.deepEqual(await w2.sweep(then + HOUR), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w2.names(), []);

    // a list that is not a list is no incidents, not a failure
    const w3 = world(t);
    assert.deepEqual(await w3.sweep(O + HOUR, undefined, storeWith(w3.store, { list: async () => null })), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
});

test('an incident id that the database gives in digits is the same incident', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    const store = storeWith(w.store, { list: async (query) => (await w.store.list(query)).map((row) => ({ ...row, id: String(row.id) })) });
    assert.equal((await w.sweep(O + HOUR, undefined, store)).finals, 1);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
    assert.equal(w.record(id).incidentId, id);
    const read = await evidence.forIncident({ ...(await w.store.get(id)), id: String(id) }, w.dir);
    assert.deepEqual(read.episodes.map((e) => [e.episodeStart, e.state]), [[OPENED, 'final']]);
});

test('a sweep and a read of the saved copies never throw, and the next sweep runs again', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    const row = { get id() { throw new Error('made up for the test'); } };
    assert.deepEqual(await w.sweep(O + HOUR, undefined, storeWith(w.store, { list: async () => [row] })), { ok: false });
    assert.equal(said.filter((line) => line.includes('the sweep stopped')).length, 1);
    assert.equal(await evidence.forIncident(row, w.dir), null);
    assert.equal((await w.sweep(O + HOUR + 2 * MIN)).finals, 1);
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
});

test('readings that fail to read are tried again on the next sweep and do not stop the other copies', async (t) => {
    const w = world(t);
    w.both(series());
    const first = await open(w.store);
    const second = await open(w.store, O + MIN, { fingerprint: 'services:slow:kiosk', subject: 'kiosk' });
    const real = readingFiles.readWindow;
    let calls = 0;
    readingFiles.readWindow = async (...args) => { calls += 1; if (calls === 1) throw failWith('EIO'); return real(...args); };
    try {
        assert.deepEqual(await w.sweep(O + HOUR), { ok: true, finals: 1, partials: 0, later: 1, removed: 0 });
        assert.equal(w.names().length, 1);
        assert.equal(said.filter((line) => line.includes('the readings could not be read')).length, 1);
        assert.equal((await w.sweep(O + HOUR + 2 * MIN)).finals, 1);
    } finally {
        readingFiles.readWindow = real;
    }
    assert.deepEqual(w.names(), [`${first}-${O}.json`, `${second}-${O + MIN}.json`]);
});

test('a diagnosis that was not used, or is about another start, is never saved', async (t) => {
    const w = world(t);
    w.both(series());
    await open(w.store);
    const real = diagnosis.diagnose;
    try {
        for (const fake of [() => ({ used: false }), () => null, (...args) => ({ ...real(...args), started: iso(O + MIN) })]) {
            diagnosis.diagnose = fake;
            evidence.reset();
            assert.deepEqual(await w.sweep(O + HOUR), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
            assert.deepEqual(w.names(), []);
        }
    } finally {
        diagnosis.diagnose = real;
    }
});

test('while the database is down a sweep changes nothing', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const text = w.text(id);
    fs.writeFileSync(w.file(99, O - 400 * DAY), 'old');

    const down = storeWith(w.store, { list: async () => { throw failWith('ECONNREFUSED'); } });
    assert.deepEqual(await w.sweep(OVER, undefined, down), { ok: false, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.equal(w.text(id), text);
    assert.deepEqual(w.names(), [`${id}-${O}.json`, `99-${O - 400 * DAY}.json`]);
    assert.equal((await w.sweep(OVER + 2 * MIN)).finals, 1);
});

test('events that cannot be read for one incident do not stop the copies of the others', async (t) => {
    const w = world(t);
    w.both(series());
    const first = await open(w.store);
    const second = await open(w.store, O + MIN, { fingerprint: 'services:slow:kiosk', subject: 'kiosk' });
    const store = storeWith(w.store, { events: async (id) => { if (id === first) throw failWith('ETIMEDOUT'); return w.store.events(id); } });
    assert.deepEqual(await w.sweep(O + HOUR, undefined, store), { ok: true, finals: 1, partials: 0, later: 1, removed: 0 });
    assert.deepEqual(w.names(), [`${second}-${O + MIN}.json`]);
    assert.equal((await w.sweep(O + HOUR + 2 * MIN)).finals, 1);
});

test('only one sweep runs at a time, and an incident listed twice is one incident', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    const row = await w.store.get(id);
    const store = storeWith(w.store, { list: async () => [row, { ...row }] });
    const running = w.sweep(O + 60 * SEC, undefined, store);
    assert.equal(await w.sweep(O + 60 * SEC, undefined, store), null);
    assert.deepEqual(await running, { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
    assert.equal((await w.sweep(O + 90 * SEC, undefined, store)).partials, 1);
});

test('a later read with fewer lines never takes lines away from a copy', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const saved = w.record(id).readings.admin;
    assert.equal(saved.length, 23);

    // the admin server's readings file is lost before the minutes are over; the kiosk server's file grows
    fs.rmSync(path.join(w.readingsDir, 'admin-2026-12-17.jsonl'));
    put(w.readingsDir, 'kiosk', series({ from: 90, to: 180 }));
    assert.equal((await w.sweep(OVER)).finals, 1);
    const final = w.record(id);
    assert.deepEqual(final.readings.admin, saved);
    assert.equal(final.readings.kiosk.length, 27);
    assert.equal(final.diagnosis.readings.admin, 23);
});

test('the lines are read from 5 s before the minutes judged to 80 s after them, and no further', async (t) => {
    const w = world(t);
    // the admin server's readings lie 5 s before each half minute and the kiosk server's 20 s after it, so one of the
    // admin server's lies exactly on the start of the range read and one of the kiosk server's exactly on its end
    put(w.readingsDir, 'admin', series({ from: -635, to: 205 }));
    put(w.readingsDir, 'kiosk', series({ from: -610, to: 230 }));
    const id = await open(w.store);
    const real = readingFiles.readWindow;
    const asked = [];
    readingFiles.readWindow = (...args) => { asked.push(args); return real(...args); };
    try {
        assert.equal((await w.sweep(O + HOUR)).finals, 1);
    } finally {
        readingFiles.readWindow = real;
    }
    assert.deepEqual(asked, [[READ[0], READ[1], w.readingsDir]]);
    const record = w.record(id);
    const times = (server) => record.readings[server].map((l) => Date.parse(l.at));
    assert.deepEqual([times('admin')[0], times('admin').at(-1), times('admin').length], [READ[0], O + 175 * SEC, 27]);
    assert.deepEqual([times('kiosk')[0], times('kiosk').at(-1), times('kiosk').length], [O - 580 * SEC, READ[1], 27]);
    assert.deepEqual(record.window, { from: iso(READ[0]), to: iso(READ[1]) });
    // the copy holds what the incident file's own diagnosis says over the same files at the same moment
    const row = await w.store.get(id);
    const live = await diagnosis.forIncident(row, O + HOUR, w.readingsDir, (incidentId) => w.store.events(incidentId));
    assert.equal(live.used, true);
    assert.deepEqual(record.diagnosis, JSON.parse(JSON.stringify(live)));
});

test('a partial copy says the range its lines were read over, also while that range is not over', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
    const partial = w.record(id);
    assert.deepEqual(partial.window, { from: iso(READ[0]), to: iso(READ[1]) });
    // the minutes judged end at the time the copy was made, and the reading after that is still to come
    assert.deepEqual([partial.diagnosis.from, partial.diagnosis.to], [iso(O - 10 * MIN), iso(O + 60 * SEC)]);
    const row = await w.store.get(id);
    assert.deepEqual(partial.diagnosis, JSON.parse(JSON.stringify(diagnosis.diagnose(row, partial.readings, O + 60 * SEC, OPENED, READ))));
});

test('a final copy never says that a reading had not come yet', async (t) => {
    // the PC's clock was put 79.5 s forward 5 minutes before the start, so the readings are looked at up to 79.5 s past
    // the 2 minutes after it. Each server's last reading on disk was saved 3 min 17 s after the start: for 35 s from
    // then the diagnosis says the next one "had not come yet", and after that it is a time with no reading
    const w = world(t);
    const forward = (s) => (s > -300 ? { at: iso(O + s * SEC + 79500) } : {});
    w.both(series({ from: -602.5, to: 117.5, change: forward }));
    const id = await open(w.store);
    const seen = [];
    for (let s = 229; s <= 237; s += 1) {
        await w.sweep(O + s * SEC);
        const record = w.record(id);
        seen.push([s, record.state, record.diagnosis.unknown.filter((line) => / had not come yet\.$/.test(line)).length, record.capturedAt === iso(O + s * SEC)]);
    }
    assert.deepEqual(seen, [
        [229, 'partial', 2, true], [230, 'partial', 2, true], [231, 'partial', 2, true],
        [232, 'partial', 0, true], [233, 'partial', 0, true], [234, 'partial', 0, true],
        [235, 'final', 0, true], [236, 'final', 0, false], [237, 'final', 0, false]
    ]);
    assert.equal(w.record(id).diagnosis.complete, false);
});

test('a clock change that reaches past the range read is said in the copy, which is then never a complete finding', async (t) => {
    // the PC's clock was put 40 s forward 5 minutes before the start, so a reading saved up to 40 s outside the minutes
    // judged may belong to them. The admin server's reading 30 s before them shows a block, and the files are read only
    // 5 s before them
    const UNREAD = 'The PC\'s clock moved by as much as 40 s against the servers\' own timers, so a reading saved up to 40 s before or after this time ' +
        'may belong to it. The readings were not read that far out, so what such a reading shows is not known.';
    const w = world(t);
    const forward = (s) => (s > -300 ? { at: iso(O + s * SEC + 40000) } : {});
    put(w.readingsDir, 'admin', series({ from: -660, to: 150, change: (s) => ({ ...forward(s), ...(s === -630 ? { loopMaxMs: 1800, cpu: 0, cpuMs: 0 } : {}) }) }));
    put(w.readingsDir, 'kiosk', series({ from: -660, to: 150, change: forward }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const record = w.record(id);
    assert.equal(record.diagnosis.unknown.filter((line) => line === UNREAD).length, 1);
    assert.equal(record.diagnosis.complete, false);
    for (const cause of record.diagnosis.causes) assert.notEqual(cause.verdict, 'not seen', cause.key);
    // the copy shows how far its lines were read: the reading with the block is not among them
    assert.deepEqual(record.window, { from: iso(READ[0]), to: iso(READ[1]) });
    assert.equal(record.readings.admin.some((l) => l.loopMaxMs === 1800), false);
    assert.ok(record.readings.admin.every((l) => Date.parse(l.at) >= READ[0] && Date.parse(l.at) <= READ[1]));
    // the sentence comes from the range that goes along with the lines: the same lines without it get no such line
    const row = await w.store.get(id);
    assert.equal(diagnosis.diagnose(row, record.readings, O + HOUR, OPENED).unknown.includes(UNREAD), false);
    assert.deepEqual(record.diagnosis, JSON.parse(JSON.stringify(diagnosis.diagnose(row, record.readings, O + HOUR, OPENED, READ))));
    // the incident file gets that line with the saved copy
    const shown = await evidence.forIncident(row, w.dir);
    assert.deepEqual(shown.episodes.map((e) => e.diagnosis.unknown.filter((line) => line === UNREAD).length), [1]);
});

test('lines of an older copy are put back only when they were read over the same range', async (t) => {
    const older = { from: iso(O - 10 * MIN), to: iso(O + 2 * MIN + 75 * SEC) };
    const same = { from: iso(READ[0]), to: iso(READ[1]) };
    // each case: the range written into the partial copy, and how many of its 23 admin lines the next copy holds
    const cases = [
        ['the same range', same, 23], ['another start and end', older, 0], ['another start', { ...same, from: older.from }, 0],
        ['another end', { ...same, to: older.to }, 0], ['no range', undefined, 0], ['an empty range', null, 0], ['a text', 'all', 0], ['a number', 5, 0]
    ];
    for (const [name, range, kept] of cases) {
        const w = world(t);
        w.both(series({ to: 60 }));
        const id = await open(w.store);
        assert.equal((await w.sweep(O + 60 * SEC)).partials, 1, name);
        const partial = w.record(id);
        assert.equal(partial.readings.admin.length, 23, name);
        fs.writeFileSync(w.file(id), JSON.stringify({ ...partial, window: range }));
        // the admin server's readings file is lost before the copy is closed
        fs.rmSync(path.join(w.readingsDir, 'admin-2026-12-17.jsonl'));
        assert.deepEqual(await w.sweep(OVER), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 }, name);
        const final = w.record(id);
        assert.deepEqual([final.readings.admin.length, final.readings.kiosk.length, final.diagnosis.readings.admin], [kept, 23, kept], name);
        assert.deepEqual(final.window, same, name);
        assert.equal(final.diagnosis.complete, false, name);
        for (const cause of final.diagnosis.causes) assert.notEqual(cause.verdict, 'not seen', `${name}: ${cause.key}`);
        if (!kept) assert.ok(final.diagnosis.unknown.some((line) => /^No readings from the admin server/.test(line)), name);
    }
});

const WAIT = evidence.UNREADABLE_WAIT_MS;
const HELD = { ok: true, finals: 0, partials: 0, later: 1, removed: 0 };
// runs fn and gives the names of the files a write was renamed to
async function writesIn(fn) {
    const written = [];
    await withFs('rename', (real, from, to) => { written.push(path.basename(String(to))); return real(from, to); }, fn);
    return written;
}

test('readings that cannot be read keep the copy partial for a day, then it closes as could not be read', async (t) => {
    const w = world(t);
    put(w.readingsDir, 'kiosk', series());
    // a folder where the admin server's day file should be: it is there but reading it fails
    fs.mkdirSync(path.join(w.readingsDir, 'admin-2026-12-17.jsonl'));
    const id = await open(w.store);
    assert.equal(WAIT, 24 * HOUR);

    assert.equal((await w.sweep(OVER)).partials, 1);
    assert.equal(w.record(id).readings.admin, null);
    assert.deepEqual(w.record(id).readingsState, { admin: 'unreadable', kiosk: 'read' });
    // every sweep of the day tries the read again, and writes nothing while nothing changed
    const written = await writesIn(async () => {
        for (const at of [OVER + 2 * MIN, OVER + HOUR, OVER + WAIT - 1]) assert.deepEqual(await w.sweep(at), HELD, String(at - OVER));
    });
    assert.deepEqual(written, []);
    assert.deepEqual([w.record(id).state, w.record(id).capturedAt], ['partial', iso(OVER)]);
    assert.equal((await w.sweep(OVER + WAIT)).finals, 1);
    const final = w.record(id);
    assert.equal(final.state, 'final');
    assert.equal(final.readings.admin, null);
    assert.equal(final.readingsAvailable, true);
    // closed, and it still says the admin server's readings could not be read: not that there were none
    assert.deepEqual(final.readingsState, { admin: 'unreadable', kiosk: 'read' });
    assert.ok(final.diagnosis.unknown.some((line) => /could not be read/.test(line)));
    const row = await w.store.get(id);
    assert.deepEqual((await evidence.forIncident(row, w.dir)).episodes[0].readingsState, { admin: 'unreadable', kiosk: 'read' });
    assert.deepEqual((await evidence.listSaved({ dir: w.dir })).shown[0].readingsState, { admin: 'unreadable', kiosk: 'read' });
});

test('readings files that are held when the minutes are over are read on a later sweep, and the copy closes with them', async (t) => {
    const busy = (real, file, ...rest) => { if (String(file).endsWith('.jsonl')) throw failWith('EBUSY'); return real(file, ...rest); };
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    // both files are there with every line, and no read of them works from the first sweep to half an hour after the end
    await withFs('readFile', busy, async () => {
        assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);
        await w.sweep(OVER);
        assert.deepEqual(await w.sweep(OVER + 30 * MIN), HELD);
    });
    const held = w.record(id);
    assert.deepEqual([held.state, held.readingsAvailable, held.readings, held.readingsState],
        ['partial', false, { admin: null, kiosk: null }, { admin: 'unreadable', kiosk: 'unreadable' }]);
    // two minutes later they can be read: the copy is made from them and closed
    assert.equal((await w.sweep(OVER + 32 * MIN)).finals, 1);
    const final = w.record(id);
    assert.deepEqual([final.state, final.readingsAvailable, final.readingsState], ['final', true, READ_BOTH]);
    assert.deepEqual(final.diagnosis.readings, { admin: 25, kiosk: 25 });
    assert.equal(final.diagnosis.complete, true);

    // they never can be read: the copy closes a day later, and says for both servers that the readings could not be read
    const w2 = world(t);
    w2.both(series());
    const second = await open(w2.store);
    await withFs('readFile', busy, async () => {
        assert.equal((await w2.sweep(OVER)).partials, 1);
        assert.deepEqual(await w2.sweep(OVER + WAIT - 1), HELD);
        assert.equal((await w2.sweep(OVER + WAIT)).finals, 1);
    });
    const closed = w2.record(second);
    assert.deepEqual([closed.state, closed.readingsAvailable, closed.readings, closed.readingsState],
        ['final', false, { admin: null, kiosk: null }, { admin: 'unreadable', kiosk: 'unreadable' }]);
    for (const cause of closed.diagnosis.causes) assert.equal(cause.verdict, 'not known', cause.key);
});

test('a readings file that could not be read and is gone on the next sweep is not saved as "no readings on disk"', async (t) => {
    const w = world(t);
    put(w.readingsDir, 'kiosk', series());
    const file = path.join(w.readingsDir, 'admin-2026-12-17.jsonl');
    fs.mkdirSync(file);
    const id = await open(w.store);
    assert.equal((await w.sweep(OVER)).partials, 1);
    assert.equal(w.record(id).readingsState.admin, 'unreadable');
    // the file is gone: this read works and finds nothing, but something was there that this copy never got
    fs.rmdirSync(file);
    await w.sweep(OVER + 2 * MIN);
    assert.deepEqual([w.record(id).state, w.record(id).readings.admin, w.record(id).readingsState.admin], ['partial', [], 'unreadable']);
    assert.equal((await w.sweep(OVER + WAIT)).finals, 1);
    assert.deepEqual(w.record(id).readingsState, { admin: 'unreadable', kiosk: 'read' });

    // a server with no readings file at all is "none" from the start, and that copy closes at once
    const w2 = world(t);
    put(w2.readingsDir, 'kiosk', series());
    const second = await open(w2.store);
    assert.equal((await w2.sweep(OVER)).finals, 1);
    assert.deepEqual(w2.record(second).readingsState, { admin: 'none', kiosk: 'read' });
});

test('readings that can no longer be read keep the saved lines, and the copy stays open for a while', async (t) => {
    const hold = (w) => {
        const file = path.join(w.readingsDir, 'admin-2026-12-17.jsonl');
        const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        fs.rmSync(file, { force: true });
        fs.mkdirSync(file);
        return () => { fs.rmdirSync(file); fs.writeFileSync(file, text); };
    };
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await w.sweep(O + 60 * SEC)).partials, 1);

    // the admin server's file cannot be read when the minutes are over: a copy closed now would keep 23 lines for good
    const release = hold(w);
    put(w.readingsDir, 'kiosk', series({ from: 90, to: 180 }));
    assert.deepEqual(await w.sweep(OVER), { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    assert.equal(w.record(id).state, 'partial');
    assert.equal(w.record(id).readings.admin.length, 23);
    assert.equal(w.record(id).readings.kiosk.length, 27);

    // it can be read again within the wait: the copy closes with every line
    release();
    put(w.readingsDir, 'admin', series({ from: 90, to: 180 }));
    assert.equal((await w.sweep(OVER + 2 * MIN)).finals, 1);
    assert.equal(w.record(id).readings.admin.length, 27);
    assert.equal(w.record(id).diagnosis.complete, true);
    assert.deepEqual(w.record(id).readingsState, READ_BOTH);

    // it stays unreadable: after the wait the copy closes with the lines it has and says which minutes are missing
    const w2 = world(t);
    w2.both(series({ to: 60 }));
    const second = await open(w2.store);
    assert.equal((await w2.sweep(O + 60 * SEC)).partials, 1);
    hold(w2);
    assert.equal((await w2.sweep(OVER + evidence.UNREADABLE_WAIT_MS - 1)).partials, 1);
    assert.equal((await w2.sweep(OVER + evidence.UNREADABLE_WAIT_MS)).finals, 1);
    const final = w2.record(second);
    assert.equal(final.readings.admin.length, 23);
    // it keeps the lines of the earlier read, and says the last read of the admin server's readings did not work
    assert.deepEqual(final.readingsState, { admin: 'unreadable', kiosk: 'read' });
    assert.equal(final.diagnosis.complete, false);
    assert.ok(final.diagnosis.unknown.some((line) => /^No readings from the admin server from /.test(line)));
    for (const cause of final.diagnosis.causes) assert.notEqual(cause.verdict, 'not seen', cause.key);

    // a saved "no lines" does not hide readings that cannot be read now
    const w3 = world(t);
    put(w3.readingsDir, 'kiosk', series({ to: 60 }));
    const third = await open(w3.store);
    assert.equal((await w3.sweep(O + 60 * SEC)).partials, 1);
    assert.deepEqual(w3.record(third).readings.admin, []);
    hold(w3);
    assert.equal((await w3.sweep(OVER)).partials, 1);
    assert.equal(w3.record(third).readings.admin, null);
    assert.equal((await w3.sweep(OVER + evidence.UNREADABLE_WAIT_MS)).finals, 1);
    assert.equal(w3.record(third).readings.admin, null);
    assert.ok(w3.record(third).diagnosis.unknown.some((line) => /could not be read/.test(line)));
});

test('a copy that is far too large keeps its diagnosis and leaves the reading lines out', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const whole = w.record(id);
    const bare = Buffer.byteLength(JSON.stringify({ ...whole, readings: null, linesLeftOut: true }));
    assert.ok(Buffer.byteLength(w.text(id)) > bare + 1000);

    const w2 = world(t);
    w2.both(series());
    await open(w2.store);
    assert.equal((await w2.sweep(O + HOUR, { maxRecordBytes: bare })).finals, 1);
    const small = w2.record(id);
    assert.equal(small.linesLeftOut, true);
    assert.equal(small.readings, null);
    assert.deepEqual(small.diagnosis, whole.diagnosis);
    assert.equal((await evidence.forIncident(await w2.store.get(id), w2.dir)).episodes[0].linesLeftOut, true);

    const w3 = world(t);
    w3.both(series());
    await open(w3.store);
    assert.deepEqual(await w3.sweep(O + HOUR, { maxRecordBytes: bare - 1 }), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.deepEqual(w3.names(), []);
});

test('one sweep makes only so many copies, the rest follow on the next sweeps', async (t) => {
    const w = world(t);
    w.both(series());
    await open(w.store);
    await open(w.store, O + MIN, { fingerprint: 'services:slow:kiosk', subject: 'kiosk' });
    await open(w.store, O + 2 * MIN, { fingerprint: 'services:slow:admin', subject: 'admin' });
    assert.deepEqual(await w.sweep(O + HOUR, { maxReads: 2 }), { ok: true, finals: 2, partials: 0, later: 1, removed: 0 });
    assert.equal(w.names().length, 2);
    assert.deepEqual(await w.sweep(O + HOUR + 2 * MIN, { maxReads: 2 }), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.equal(w.names().length, 3);
});

test('an incident whose copies are all done is not asked for again until its row changes', async (t) => {
    const w = world(t);
    w.both(series());
    const again = O + 2 * HOUR;
    w.both(series({ at: again }));
    const id = await open(w.store);
    await resolve(w.store, id, O + 10 * MIN);
    let asked = 0;
    const store = storeWith(w.store, { events: async (i) => { asked += 1; return w.store.events(i); } });

    assert.equal((await w.sweep(O + HOUR, undefined, store)).finals, 1);
    await w.sweep(O + HOUR + 2 * MIN, undefined, store);
    assert.equal(asked, 2);
    await w.sweep(O + HOUR + 4 * MIN, undefined, store);
    await w.sweep(O + HOUR + 6 * MIN, undefined, store);
    assert.equal(asked, 2);

    // the engine changes the row a moment before it writes the event of the new opening: a sweep in between must not
    // take the incident as done
    const row = await w.store.get(id);
    await w.store.update(id, { status: 'open', resolved_at: null, last_seen_at: iso(again), occurrences: row.occurrences + 1 });
    await w.sweep(again + 1, undefined, store);
    assert.equal(asked, 3);
    await w.store.addEvent(id, 'reopened', {}, iso(again));
    assert.equal((await w.sweep(again + 10 * MIN, undefined, store)).finals, 1);
    assert.equal(asked, 4);
    assert.deepEqual(w.names(), [`${id}-${O}.json`, `${id}-${again}.json`]);

    // an incident that is no longer listed is forgotten, so this memory does not grow with every incident ever seen
    assert.equal(evidence._state.settled.has(id), true);
    await w.sweep(again + 12 * MIN, undefined, storeWith(w.store, { list: async () => [] }));
    assert.equal(evidence._state.settled.size, 0);
});

// three incidents an hour apart, each with a final copy that says the readings were gone
async function three(w) {
    const ids = [];
    for (const [i, subject] of ['database', 'kiosk', 'admin'].entries()) {
        ids.push(await open(w.store, O + i * HOUR, { fingerprint: `services:slow:${subject}`, subject }));
    }
    assert.equal((await w.sweep(O + 3 * HOUR)).finals, 3);
    return ids;
}

test('every file is written to the disk before it takes the place of the old one, so a power cut never leaves an empty copy', async (t) => {
    const w = world(t);
    const steps = {};
    const step = (file, what) => { const name = path.basename(String(file)); (steps[name] = steps[name] || []).push(what); };
    // each file opened for writing gets a handle that notes what is done with it, then its rename is noted
    const watched = (real, file, flags, ...rest) => real(file, flags, ...rest).then((handle) => (flags !== 'w' ? handle : new Proxy(handle, {
        get(target, key) {
            const value = target[key];
            if (typeof value !== 'function') return value;
            return ['writeFile', 'sync', 'close'].includes(key) ? (...args) => { step(file, key); return value.apply(target, args); } : value.bind(target);
        }
    })));
    await withFs('open', watched, () => withFs('rename', (real, from, to) => { step(from, 'rename'); return real(from, to); }, async () => {
        await three(w);
        assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 2);
    }));
    const names = Object.keys(steps);
    assert.equal(names.filter((name) => /^\.\d+-\d+\.json\..+\.tmp$/.test(name)).length, 3, names.join(' '));
    assert.equal(names.filter((name) => /^\.evicted\.json\..+\.tmp$/.test(name)).length, 1, names.join(' '));
    for (const name of names) assert.deepEqual(steps[name], ['writeFile', 'sync', 'close', 'rename'], name);
});

test('too many copies: the oldest are removed first and every removal is noted', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    const now = O + 4 * HOUR;
    assert.deepEqual(told, []);
    assert.deepEqual(await w.sweep(now, { maxFiles: 1 }), { ok: true, finals: 0, partials: 0, later: 0, removed: 2 });
    assert.deepEqual(told, ['[incident evidence] removed 2 saved copies to stay within the storage limits']);
    assert.deepEqual(w.names(), [`${c}-${O + 2 * HOUR}.json`, 'evicted.json']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.dir, 'evicted.json'), 'utf8')), {
        format: 1, complete: true, entries: [
            { incidentId: a, episodeStart: OPENED, openedAt: OPENED, at: iso(now), why: 'limit' },
            { incidentId: b, episodeStart: iso(O + HOUR), openedAt: iso(O + HOUR), at: iso(now), why: 'limit' }
        ]
    });
    const read = await evidence.forIncident(await w.store.get(a), w.dir);
    assert.deepEqual(read.episodes, []);
    assert.deepEqual(read.removed, [{ episodeStart: OPENED, at: iso(now), why: 'limit', matched: true }]);
    assert.equal(read.removedListComplete, true);
    assert.deepEqual((await evidence.forIncident(await w.store.get(c), w.dir)).removed, []);

    // a removed copy is not made again, also not after a restart with room for it
    evidence.reset();
    assert.deepEqual(await w.sweep(now + 2 * MIN), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w.names(), [`${c}-${O + 2 * HOUR}.json`, 'evicted.json']);

    // the notes of one incident come out oldest first, whatever their order in the list. A note from before the
    // incident opened belongs to another incident that had its id
    const note = (start) => ({ incidentId: a, episodeStart: iso(start), at: iso(now), why: 'limit' });
    fs.writeFileSync(path.join(w.dir, 'evicted.json'), JSON.stringify({ format: 1, complete: true, entries: [note(O + 2 * HOUR), note(O - HOUR), note(O + HOUR)] }));
    const mixed = await evidence.forIncident(await w.store.get(a), w.dir);
    assert.deepEqual(mixed.removed.map((r) => r.episodeStart), [iso(O + HOUR), iso(O + 2 * HOUR)]);
    assert.equal(mixed.removedListComplete, true);
});

test('a removal note keeps whose copy it was, so a note of another incident with the same id never shows under this one', async (t) => {
    const w = world(t);
    const [a, b] = await three(w);
    // the copy of a is damaged, so whose copy it was is not known when it is removed
    fs.writeFileSync(w.file(a, O), '{"format":1');
    assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 2);
    assert.deepEqual((await evidence.readEvicted(w.dir)).entries.map((e) => [e.incidentId, e.openedAt]), [[a, null], [b, iso(O + HOUR)]]);
    assert.deepEqual((await evidence.forIncident(await w.store.get(a), w.dir)).removed, [{ episodeStart: OPENED, at: iso(O + 4 * HOUR), why: 'limit', matched: false }]);
    assert.deepEqual((await evidence.forIncident(await w.store.get(b), w.dir)).removed, [{ episodeStart: iso(O + HOUR), at: iso(O + 4 * HOUR), why: 'limit', matched: true }]);

    // a database set up again: incident a is a new incident, and the list still holds a note of the old incident a,
    // which opened a day earlier and opened again after the new one opened
    const note = (openedAt) => ({ incidentId: a, episodeStart: iso(O + 5 * HOUR), openedAt, at: iso(O + 6 * HOUR), why: 'limit' });
    fs.writeFileSync(path.join(w.dir, 'evicted.json'), JSON.stringify({ format: 1, complete: true, entries: [note(iso(O - DAY))] }));
    assert.deepEqual((await evidence.forIncident(await w.store.get(a), w.dir)).removed, []);
    fs.writeFileSync(path.join(w.dir, 'evicted.json'), JSON.stringify({ format: 1, complete: true, entries: [note(OPENED), note(undefined)] }));
    assert.deepEqual((await evidence.forIncident(await w.store.get(a), w.dir)).removed.map((r) => r.matched), [true, false]);
});

test('too many bytes: the oldest copy goes, the others stay', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    const total = w.names().reduce((sum, name) => sum + fs.statSync(path.join(w.dir, name)).size, 0);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxBytes: total })).removed, 0);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxBytes: total - 1 })).removed, 1);
    assert.deepEqual(w.names(), [`${b}-${O + HOUR}.json`, `${c}-${O + 2 * HOUR}.json`, 'evicted.json']);
    assert.deepEqual((await evidence.readEvicted(w.dir)).entries.map((e) => [e.incidentId, e.why]), [[a, 'limit']]);
});

test('copies older than the oldest age are removed by the time in their name, and noted as age', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    // a copied or restored file has a new date of its own: the age is the episode start in the name
    const now = O + 365 * DAY + 90 * MIN;
    assert.equal(await evidence.prune(w.dir, O + 365 * DAY), 0);
    assert.equal(await evidence.prune(w.dir, now), 2);
    assert.deepEqual(w.names(), [`${c}-${O + 2 * HOUR}.json`, 'evicted.json']);
    assert.deepEqual((await evidence.readEvicted(w.dir)).entries, [
        { incidentId: a, episodeStart: OPENED, openedAt: OPENED, at: iso(now), why: 'age' },
        { incidentId: b, episodeStart: iso(O + HOUR), openedAt: iso(O + HOUR), at: iso(now), why: 'age' }
    ]);
});

test('nothing is removed when its removal cannot be noted', async (t) => {
    const w = world(t);
    await three(w);
    const before = w.names();
    await withFs('rename', (real, from, to) => { if (path.basename(to) === 'evicted.json') throw failWith('ENOSPC'); return real(from, to); }, async () => {
        assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 0);
    });
    assert.deepEqual(w.names(), before);

    // the list is there but cannot be opened right now: it is not written over, and nothing is removed
    fs.mkdirSync(path.join(w.dir, 'evicted.json'));
    assert.equal(await evidence.readEvicted(w.dir), null);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 0);
    assert.deepEqual(w.names(), before.concat('evicted.json'));
    const read = await evidence.forIncident(await w.store.get(1), w.dir);
    assert.equal(read.episodes.length, 1);
    assert.equal(read.removedListComplete, false);

    // another program holds a list that has notes in it: a new list written now would lose them
    const w2 = world(t);
    await three(w2);
    assert.equal((await w2.sweep(O + 4 * HOUR, { maxFiles: 2 })).removed, 1);
    const list = fs.readFileSync(path.join(w2.dir, 'evicted.json'), 'utf8');
    const names = w2.names();
    await withRead((real, file, ...rest) => { if (path.basename(String(file)) === 'evicted.json') throw failWith('EACCES'); return real(file, ...rest); }, async () => {
        assert.equal(await evidence.readEvicted(w2.dir), null);
        assert.equal((await w2.sweep(O + 4 * HOUR + 2 * MIN, { maxFiles: 1 })).removed, 0);
    });
    assert.equal(fs.readFileSync(path.join(w2.dir, 'evicted.json'), 'utf8'), list);
    assert.deepEqual(w2.names(), names);
});

// the ways nothing can be removed: the list of removed copies is a folder, cannot be opened right now or cannot be
// written, or the copies themselves cannot be deleted
const STUCK = {
    'the list is a folder': async (w, fn) => {
        fs.mkdirSync(path.join(w.dir, 'evicted.json'));
        try { return await fn(); } finally { fs.rmdirSync(path.join(w.dir, 'evicted.json')); }
    },
    'the list cannot be opened': (w, fn) => withRead((real, file, ...rest) => { if (path.basename(String(file)) === 'evicted.json') throw failWith('EPERM'); return real(file, ...rest); }, fn),
    'the list cannot be written': (w, fn) => withFs('rename', (real, from, to) => { if (path.basename(to) === 'evicted.json') throw failWith('ENOSPC'); return real(from, to); }, fn),
    'a copy cannot be deleted': (w, fn) => withFs('unlink', (real, file) => { if (/^\d+-\d+\.json$/.test(path.basename(file))) throw failWith('EPERM'); return real(file); }, fn)
};

test('while nothing can be removed, a folder over its limits gets no new copy, and that is said once', async (t) => {
    for (const [how, stuck] of Object.entries(STUCK)) {
        const w = world(t);
        await three(w);
        const limits = { maxFiles: 2 };
        let at = O + 3 * HOUR;
        await stuck(w, async () => {
            for (let k = 0; k < 3; k++) {
                at += 10 * MIN;
                await open(w.store, at, { fingerprint: `path:slow:${k}`, detector: 'path', subject: `/route${k}` });
                const out = await w.sweep(at + 5 * MIN, limits);
                assert.deepEqual([out.ok, out.finals, out.partials, out.later >= 1, out.removed], [true, 0, 0, true, 0], how);
                assert.equal(w.names().filter((name) => name !== 'evicted.json').length, 3, how);
            }
        });
        assert.equal(said.filter((line) => line.includes('over their storage limits')).length, 1, `${how}: ${said}`);
        const read = how === 'the list is a folder' || how === 'the list cannot be opened' ? 1 : 0;
        assert.equal(said.filter((line) => line.includes('the list of removed copies could not be read')).length, read, `${how}: ${said}`);

        // once copies can be removed again, the folder is brought back within its limits, and the next sweep saves the
        // copies that waited (the oldest of them are then removed again to stay within the limits)
        assert.deepEqual(await w.sweep(at + 6 * MIN, limits), { ok: true, finals: 0, partials: 0, later: 3, removed: 1 }, how);
        assert.deepEqual(await w.sweep(at + 7 * MIN, limits), { ok: true, finals: 3, partials: 0, later: 0, removed: 3 }, how);
        assert.equal(w.names().filter((name) => name !== 'evicted.json').length, 2, how);
    }
});

test('a folder over its limits by a lower limit waits one sweep, and a folder within them gets its copies at once', async (t) => {
    const w = world(t);
    await three(w);
    await open(w.store, O + 3 * HOUR, { fingerprint: 'path:slow:new', detector: 'path', subject: '/new' });
    assert.deepEqual(await w.sweep(O + 4 * HOUR, { maxFiles: 3 }), { ok: true, finals: 1, partials: 0, later: 0, removed: 1 });
    assert.deepEqual(said, []);
    const w2 = world(t);
    await three(w2);
    await open(w2.store, O + 3 * HOUR, { fingerprint: 'path:slow:new', detector: 'path', subject: '/new' });
    assert.deepEqual(await w2.sweep(O + 4 * HOUR, { maxFiles: 2 }), { ok: true, finals: 0, partials: 0, later: 1, removed: 1 });
    assert.deepEqual(await w2.sweep(O + 4 * HOUR + 2 * MIN, { maxFiles: 2 }), { ok: true, finals: 1, partials: 0, later: 0, removed: 1 });
});

test('a folder of the copies that cannot be listed gets no new copy', async (t) => {
    const w = world(t);
    await three(w);
    await open(w.store, O + 3 * HOUR, { fingerprint: 'path:slow:new', detector: 'path', subject: '/new' });
    const names = w.names();
    await withFs('readdir', (real, dir, ...rest) => { if (path.resolve(String(dir)) === path.resolve(w.dir)) throw failWith('EPERM'); return real(dir, ...rest); }, async () => {
        assert.deepEqual(await w.sweep(O + 4 * HOUR), { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    });
    assert.deepEqual(w.names(), names);
    assert.equal((await w.sweep(O + 4 * HOUR + 2 * MIN)).finals, 1);
});

test('a copy that could not be deleted is still shown, and is removed on a later sweep', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    await withFs('unlink', (real, file) => { if (path.basename(file) === `${a}-${O}.json`) throw failWith('EPERM'); return real(file); }, async () => {
        assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 1);
    });
    assert.deepEqual(w.names(), [`${a}-${O}.json`, `${c}-${O + 2 * HOUR}.json`, 'evicted.json']);
    const read = await evidence.forIncident(await w.store.get(a), w.dir);
    assert.equal(read.episodes.length, 1);
    assert.deepEqual(read.removed, []);

    assert.equal((await w.sweep(O + 4 * HOUR + 2 * MIN, { maxFiles: 1 })).removed, 1);
    assert.deepEqual(w.names(), [`${c}-${O + 2 * HOUR}.json`, 'evicted.json']);
    const entries = (await evidence.readEvicted(w.dir)).entries;
    assert.deepEqual(entries.map((e) => e.incidentId), [b, a]);
    assert.equal(entries[1].at, iso(O + 4 * HOUR + 2 * MIN));
});

test('a list of removed copies that lost entries or is damaged reads as not complete', async (t) => {
    const w = world(t);
    const [a, b] = await three(w);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1, evictedMax: 1 })).removed, 2);
    assert.deepEqual(await evidence.readEvicted(w.dir), { complete: false, entries: [{ incidentId: b, episodeStart: iso(O + HOUR), openedAt: iso(O + HOUR), at: iso(O + 4 * HOUR), why: 'limit' }] });
    const read = await evidence.forIncident(await w.store.get(a), w.dir);
    assert.deepEqual(read.removed, []);
    assert.equal(read.removedListComplete, false);

    for (const text of ['{"format":1,"comp', JSON.stringify({ format: 2, complete: true, entries: [] }), JSON.stringify({ format: 1, complete: true, entries: [{ incidentId: 'x' }] }), '[]']) {
        fs.writeFileSync(path.join(w.dir, 'evicted.json'), text);
        assert.deepEqual(await evidence.readEvicted(w.dir), { entries: [], complete: false }, text);
    }
    assert.equal((await evidence.forIncident(await w.store.get(a), w.dir)).removedListComplete, false);

    // one note that lacks a part is dropped, and the list then reads as not complete
    const good = { incidentId: a, episodeStart: OPENED, at: iso(O + 4 * HOUR), why: 'age' };
    for (const bad of [{ ...good, incidentId: String(a) }, { ...good, episodeStart: 'never' }, { ...good, at: 'never' }, { ...good, why: 'other' }, { ...good, openedAt: 'never' }, { ...good, openedAt: Date.parse(OPENED) }, null]) {
        fs.writeFileSync(path.join(w.dir, 'evicted.json'), JSON.stringify({ format: 1, complete: true, entries: [good, bad] }));
        assert.deepEqual(await evidence.readEvicted(w.dir), { entries: [good], complete: false }, JSON.stringify(bad));
    }
});

test('the incident file gets every saved episode oldest first, without the reading lines', async (t) => {
    const w = world(t);
    const again = O + 30 * MIN;
    w.both(series());
    w.both(series({ at: again }));
    const id = await open(w.store);
    await resolve(w.store, id, O + 10 * MIN);
    await reopen(w.store, id, again);
    assert.equal((await w.sweep(again + 60 * SEC)).finals, 1);

    const row = await w.store.get(id);
    const read = await evidence.forIncident(row, w.dir);
    assert.deepEqual(Object.keys(read), ['episodes', 'removed', 'removedListComplete', 'maxAgeDays', 'readingsKeptDays', 'rulesNow']);
    assert.deepEqual([read.removed, read.removedListComplete, read.maxAgeDays, read.readingsKeptDays, read.rulesNow], [[], true, 365, 3, diagnosis.RULES_VERSION]);
    assert.deepEqual(read.episodes.map((e) => [e.episodeStart, e.state]), [[OPENED, 'final'], [iso(again), 'partial']]);
    assert.deepEqual(Object.keys(read.episodes[0]), ['episodeStart', 'state', 'capturedAt', 'finalisedAt', 'rulesVersion', 'readingsAvailable', 'readingsState', 'readingsEnd', 'linesLeftOut', 'diagnosis']);
    assert.deepEqual(read.episodes[0], {
        episodeStart: OPENED, state: 'final', capturedAt: iso(again + 60 * SEC), finalisedAt: iso(again + 60 * SEC), rulesVersion: diagnosis.RULES_VERSION,
        readingsAvailable: true, readingsState: READ_BOTH, readingsEnd: { admin: iso(O + 180 * SEC), kiosk: iso(O + 180 * SEC) }, linesLeftOut: false,
        diagnosis: w.record(id).diagnosis
    });
    assert.equal(read.episodes[1].finalisedAt, null);
    assert.equal(read.episodes[1].diagnosis.started, iso(again));
    assert.equal(JSON.stringify(read).includes('rssMb'), false);

    // no folder yet: nothing was saved, which is not the same as a folder that cannot be read
    assert.deepEqual(await evidence.forIncident(row, path.join(w.root, 'none')),
        { episodes: [], removed: [], removedListComplete: true, maxAgeDays: 365, readingsKeptDays: 3, rulesNow: diagnosis.RULES_VERSION });
    fs.writeFileSync(path.join(w.root, 'a-file'), '');
    assert.equal(await evidence.forIncident(row, path.join(w.root, 'a-file')), null);
    assert.equal(await evidence.forIncident({ ...row, id: null }, w.dir), null);
    assert.equal(await evidence.forIncident({ ...row, opened_at: 'never' }, w.dir), null);
    assert.equal(await evidence.forIncident(null, w.dir), null);
});

// what a folder holds: every name with its size and the time it was last written
const holds = (dir) => fs.readdirSync(dir).sort().map((name) => {
    const s = fs.statSync(path.join(dir, name));
    return [name, s.isDirectory() ? 'folder' : s.size, s.mtimeMs];
});

// what the module remembers between two calls
const remembered = () => {
    const s = evidence._state;
    return JSON.stringify([[...s.finals], [...s.settled], [...s.told], s.lastError, s.lastSweep, s.tempSeq, s.running]);
};

// the text of a saved copy as if it had been made for another incident and another start, with one thing changed
function copyFor(text, id, ms, change = (r) => r) {
    const r = JSON.parse(text);
    r.incidentId = id;
    r.episodeStart = iso(ms);
    r.diagnosis.started = iso(ms);
    return JSON.stringify(change(r));
}

// both servers' readings were read when the copy was made
const READ_BOTH = { admin: 'read', kiosk: 'read' };
const NO_COPIES = { readable: true, total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: diagnosis.RULES_VERSION };
const NOT_LISTED = { readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: diagnosis.RULES_VERSION };

test('the list of saved copies reads the folder only: newest first, in short, and it changes nothing', async (t) => {
    const w = world(t);
    const again = O + 30 * MIN;
    w.both(series());
    w.both(series({ at: again }));
    const id = await open(w.store);
    await resolve(w.store, id, O + 10 * MIN);
    await reopen(w.store, id, again);
    const now = again + 60 * SEC;
    assert.deepEqual(await w.sweep(now), { ok: true, finals: 1, partials: 1, later: 0, removed: 0 });

    const folder = holds(w.dir);
    const memory = remembered();
    const lines = said.length;
    const list = await evidence.listSaved({ dir: w.dir });
    assert.deepEqual(Object.keys(list), ['readable', 'total', 'shown', 'more', 'unreadable', 'evicted', 'rulesNow']);
    assert.deepEqual({ ...list, shown: list.shown.length }, { ...NO_COPIES, total: 2, shown: 2 });
    const short = (at) => w.record(id, at).diagnosis.causes.map((c) => ({ key: c.key, verdict: c.verdict }));
    assert.equal(short(O).length, 4);
    assert.deepEqual(list.shown, [{
        incidentId: id, detector: 'services', kind: 'slow', subject: 'database', openedAt: OPENED, episodeStart: iso(again), state: 'partial',
        capturedAt: iso(now), finalisedAt: null, rulesVersion: diagnosis.RULES_VERSION, readingsAvailable: true, readingsState: READ_BOTH, linesLeftOut: false,
        complete: w.record(id, again).diagnosis.complete === true, causes: short(again)
    }, {
        incidentId: id, detector: 'services', kind: 'slow', subject: 'database', openedAt: OPENED, episodeStart: OPENED, state: 'final',
        capturedAt: iso(now), finalisedAt: iso(now), rulesVersion: diagnosis.RULES_VERSION, readingsAvailable: true, readingsState: READ_BOTH, linesLeftOut: false,
        complete: true, causes: short(O)
    }]);
    assert.equal(w.record(id).diagnosis.complete, true);
    // no reading line and no sentence of the saved diagnosis is passed on
    const text = JSON.stringify(list);
    for (const part of ['"rssMb"', '"readings"', '"window"', '"title"', '"against"', '"unknown"', '"group"']) {
        assert.equal(w.text(id).includes(part), true, part);
        assert.equal(text.includes(part), false, part);
    }
    assert.deepEqual([...new Set(list.shown.flatMap((item) => item.causes.map((cause) => Object.keys(cause).join())))], ['key,verdict']);

    // the call wrote nothing, removed nothing, remembered nothing and said nothing
    assert.deepEqual(holds(w.dir), folder);
    assert.equal(remembered(), memory);
    assert.equal(said.length, lines);
    assert.equal(told.length, 0);
});

test('a missing or empty folder has no saved copies, and a folder that cannot be listed is not an empty one', async (t) => {
    const w = world(t);
    const none = path.join(w.root, 'none');
    assert.deepEqual(await evidence.listSaved({ dir: none }), NO_COPIES);
    assert.equal(fs.existsSync(none), false);
    fs.mkdirSync(w.dir);
    assert.deepEqual(await evidence.listSaved({ dir: w.dir }), NO_COPIES);
    // files that are not copies are not counted: a temp file, a name with a path in it, a note
    for (const name of [`1-${O}.json.5.tmp`, `1-${O}.json.bak`, `0-${O}.json`, `1-${O}.txt`, 'notes.json']) fs.writeFileSync(path.join(w.dir, name), '{}');
    assert.deepEqual(await evidence.listSaved({ dir: w.dir }), NO_COPIES);
    assert.equal(holds(w.dir).length, 5);

    // the folder is there but cannot be listed: that is said, and never given as a folder with nothing in it
    fs.writeFileSync(path.join(w.root, 'a-file'), '');
    assert.deepEqual(await evidence.listSaved({ dir: path.join(w.root, 'a-file') }), NOT_LISTED);
    await withFs('readdir', () => { throw failWith('EACCES'); }, async () => {
        assert.deepEqual(await evidence.listSaved({ dir: w.dir }), NOT_LISTED);
    });
    // whatever it is given, it answers and does not throw
    assert.deepEqual(await evidence.listSaved({ dir: null }), NOT_LISTED);
    assert.deepEqual(await evidence.listSaved({ dir: 5 }), NOT_LISTED);
    assert.deepEqual(await evidence.listSaved({ dir: w.dir, get limit() { throw new Error('made up for the test'); } }), NOT_LISTED);
    assert.equal(said.length, 0);

    // with nothing given it lists the usual folder. Both file calls are replaced here, so the real folder is never read
    const asked = [];
    const usual = await withFs('readdir', (real, dir) => { asked.push(dir); throw failWith('ENOENT'); },
        () => withRead(() => { throw failWith('ENOENT'); }, async () => [await evidence.listSaved(), await evidence.listSaved(null)]));
    assert.deepEqual(asked, [evidence.DIR, evidence.DIR]);
    assert.deepEqual(usual, [NO_COPIES, NO_COPIES]);
});

test('more copies than the list reads: the newest are read, the older ones are counted, and the number read has a top', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    const starts = async (limit) => {
        const list = await evidence.listSaved({ dir: w.dir, limit });
        return [list.shown.map((item) => [item.incidentId, item.episodeStart]), list.total, list.more, list.unreadable];
    };
    assert.deepEqual(await starts(2), [[[c, iso(O + 2 * HOUR)], [b, iso(O + HOUR)]], 3, 1, 0]);
    assert.deepEqual(await starts(1), [[[c, iso(O + 2 * HOUR)]], 3, 2, 0]);
    assert.deepEqual(await starts(3), [[[c, iso(O + 2 * HOUR)], [b, iso(O + HOUR)], [a, OPENED]], 3, 0, 0]);
    // these copies were saved when the readings were already gone: the list says so and gives no verdict of not seen
    const list = await evidence.listSaved({ dir: w.dir });
    assert.deepEqual(list.shown.map((item) => [item.readingsAvailable, item.complete, item.state]), [[false, false, 'final'], [false, false, 'final'], [false, false, 'final']]);
    assert.deepEqual([...new Set(list.shown.flatMap((item) => item.causes.map((cause) => cause.verdict)))], ['not known']);

    // two copies with the same start: the higher incident id comes first, whatever order the folder gives them in
    const text = w.text(c, O + 2 * HOUR);
    for (const id of [8, 30, 9]) fs.writeFileSync(w.file(id, O + 2 * HOUR), copyFor(text, id, O + 2 * HOUR));
    assert.deepEqual((await evidence.listSaved({ dir: w.dir, limit: 4 })).shown.map((item) => item.incidentId), [30, 9, 8, c]);

    // 70 copies: without a number 20 are read, a number that is not a whole number from 1 means 20, and 50 is the most
    const w2 = world(t);
    fs.mkdirSync(w2.dir);
    for (let i = 0; i < 70; i += 1) fs.writeFileSync(w2.file(7, O + i * MIN), copyFor(text, 7, O + i * MIN));
    const folder = holds(w2.dir);
    for (const [limit, most] of [[undefined, 20], [0, 20], [-3, 20], [2.5, 20], ['30', 20], [null, 20], [NaN, 20], [30, 30], [50, 50], [51, 50], [1000, 50], [Infinity, 20]]) {
        let reads = 0;
        const got = await withRead((real, file, ...rest) => { if (/^\d+-\d+\.json$/.test(path.basename(String(file)))) reads += 1; return real(file, ...rest); },
            () => evidence.listSaved({ dir: w2.dir, limit }));
        assert.deepEqual([got.shown.length, got.total, got.more, got.unreadable, reads], [most, 70, 70 - most, 0, most], String(limit));
        assert.equal(got.shown[0].episodeStart, iso(O + 69 * MIN));
        assert.equal(got.shown[most - 1].episodeStart, iso(O + (70 - most) * MIN));
    }
    assert.equal(evidence.LIST_SAVED_MAX, 50);
    assert.equal(evidence.LIST_SAVED_DEFAULT, 20);
    assert.deepEqual(holds(w2.dir), folder);
});

test('a copy that cannot be read is counted in the list, never dropped, and the good ones are still listed', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    const text = w.text(a);
    fs.writeFileSync(w.file(b, O + HOUR), 'damaged');
    // a copy of another incident under this name, and a folder where a copy should be
    fs.writeFileSync(w.file(40, O + 3 * HOUR), copyFor(text, 41, O + 3 * HOUR));
    fs.mkdirSync(w.file(42, O + 4 * HOUR));
    const folder = holds(w.dir);
    const list = await evidence.listSaved({ dir: w.dir });
    assert.deepEqual([list.readable, list.total, list.more, list.unreadable], [true, 5, 0, 3]);
    assert.deepEqual(list.shown.map((item) => [item.incidentId, item.episodeStart]), [[c, iso(O + 2 * HOUR)], [a, OPENED]]);
    // the two newest are both unreadable: nothing is shown, and that is two unreadable copies with three more not read
    const two = await evidence.listSaved({ dir: w.dir, limit: 2 });
    assert.deepEqual([two.total, two.shown, two.more, two.unreadable], [5, [], 3, 2]);
    assert.deepEqual(holds(w.dir), folder);
    assert.equal(said.length, 0);

    // a copy removed between the listing and the read is no longer one of the copies, and is not called unreadable
    const gone = await withRead((real, file, ...rest) => { if (path.basename(String(file)) === `${c}-${O + 2 * HOUR}.json`) throw failWith('ENOENT'); return real(file, ...rest); },
        () => evidence.listSaved({ dir: w.dir }));
    assert.deepEqual([gone.total, gone.shown.map((item) => item.incidentId), gone.more, gone.unreadable], [4, [a], 0, 3]);
    // every copy held by another program: all of them are counted, none is shown, and the removal list is not known
    const held = await withRead(() => { throw failWith('EACCES'); }, () => evidence.listSaved({ dir: w.dir }));
    assert.deepEqual(held, { ...NO_COPIES, total: 5, unreadable: 5, evicted: null });
});

test('the list says how many copies were removed, or that this is not known', async (t) => {
    const w = world(t);
    await three(w);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 1 })).removed, 2);
    const list = await evidence.listSaved({ dir: w.dir });
    assert.deepEqual([list.total, list.shown.length, list.evicted], [1, 1, { removed: 2, complete: true }]);

    const file = path.join(w.dir, 'evicted.json');
    const whole = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...whole, complete: false }));
    assert.deepEqual((await evidence.listSaved({ dir: w.dir })).evicted, { removed: 2, complete: false });
    fs.writeFileSync(file, 'damaged');
    assert.deepEqual((await evidence.listSaved({ dir: w.dir })).evicted, { removed: 0, complete: false });
    // the list of removed copies cannot be opened: the count is not known, which is not the same as none removed
    fs.rmSync(file);
    fs.mkdirSync(file);
    const unknown = await evidence.listSaved({ dir: w.dir });
    assert.deepEqual([unknown.readable, unknown.total, unknown.shown.length, unknown.evicted], [true, 1, 1, null]);
});

test('the list gives a copy saved without its lines, and passes on nothing but short plain values', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await w.sweep(O + HOUR)).finals, 1);
    const bare = Buffer.byteLength(JSON.stringify({ ...w.record(id), readings: null, linesLeftOut: true }));
    const w2 = world(t);
    w2.both(series());
    await open(w2.store);
    assert.equal((await w2.sweep(O + HOUR, { maxRecordBytes: bare })).finals, 1);
    const [left] = (await evidence.listSaved({ dir: w2.dir })).shown;
    assert.deepEqual([left.linesLeftOut, left.readingsAvailable, left.state, left.complete, left.causes.length], [true, true, 'final', true, 4]);
    assert.equal((await evidence.listSaved({ dir: w.dir })).shown[0].linesLeftOut, false);

    // a copy that was changed by hand: text is cut short, anything that is not text or not a time is left out as null,
    // and what a cause carries besides its key and its verdict stays in the file. (A cause that is not whole makes the
    // whole copy one that cannot be read: see the test of the items of every list)
    const long = 'x'.repeat(500);
    const causes = w.record(id).diagnosis.causes;
    fs.writeFileSync(w.file(id), copyFor(w.text(id), id, O, (r) => ({
        ...r, detector: 7, kind: { a: 1 }, subject: long, openedAt: 'never', capturedAt: '2026-12-17T05:00:00+08:00', linesLeftOut: 'yes',
        diagnosis: { ...r.diagnosis, causes: [{ ...causes[0], key: long, text: 'a sentence', error: 'EACCES: a path' }, ...causes.slice(1)] }
    })));
    const [odd] = (await evidence.listSaved({ dir: w.dir })).shown;
    assert.deepEqual(odd, {
        incidentId: id, detector: null, kind: null, subject: 'x'.repeat(120), openedAt: null, episodeStart: OPENED, state: 'final',
        capturedAt: '2026-12-16T21:00:00.000Z', finalisedAt: iso(O + HOUR), rulesVersion: diagnosis.RULES_VERSION, readingsAvailable: true, readingsState: READ_BOTH, linesLeftOut: false,
        complete: true, causes: [{ key: 'x'.repeat(120), verdict: causes[0].verdict }, ...causes.slice(1).map((c) => ({ key: c.key, verdict: c.verdict }))]
    });
    // a partial copy never carries a time it was closed, whatever its file says
    fs.writeFileSync(w.file(id), copyFor(w.text(id), id, O, (r) => ({ ...r, state: 'partial', finalisedAt: iso(O + HOUR) })));
    assert.deepEqual((await evidence.listSaved({ dir: w.dir })).shown.map((item) => [item.state, item.finalisedAt]), [['partial', null]]);
});

test('one sweep lists 500 incidents at most, always the same first ones, so an incident past them gets no copy', async (t) => {
    const w = world(t);
    w.both(series());
    // 500 open incidents of a kind that uses no readings come first in the list, before an acknowledged one
    const first = [];
    for (let i = 0; i < 500; i += 1) {
        first.push(await w.store.insert({ ...SLOW_DB, fingerprint: `services:down:mail${i}`, kind: 'down', subject: 'email', opened_at: iso(O), last_seen_at: iso(O) }));
    }
    const late = await open(w.store, O, { status: 'acknowledged' });
    for (const at of [O + HOUR, O + HOUR + 2 * MIN, O + HOUR + 4 * MIN]) {
        const out = await w.sweep(at);
        assert.deepEqual([out.ok, out.finals, out.partials], [true, 0, 0]);
    }
    assert.equal(fs.existsSync(w.file(late)), false);
    // with one incident fewer before it, it is listed and gets its copy
    await w.store.update(first[0], { status: 'resolved', resolved_at: iso(O - 4 * DAY) });
    assert.equal((await w.sweep(O + HOUR + 6 * MIN)).finals, 1);
    assert.equal(w.record(late).incidentId, late);
});

test('the timers sweep by themselves and never keep the server alive', async (t) => {
    const w = world(t);
    let listed = 0;
    const store = { list: async () => { listed += 1; return []; }, events: async () => [] };
    t.after(() => evidence.stop());
    assert.equal(evidence.start({ store, dir: w.dir, everyMs: 15, firstMs: 1 }), true);
    assert.equal(evidence.start({ store, dir: w.dir }), false);
    assert.equal(evidence._state.timer.hasRef(), false);
    assert.equal(evidence._state.first.hasRef(), false);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.ok(listed >= 2);
    evidence.stop();
    assert.equal(evidence._state.timer, null);
    const seen = listed;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(listed, seen);

    // stopped before its first sweep: that sweep never runs
    assert.equal(evidence.start({ store, dir: w.dir, everyMs: 10000, firstMs: 20 }), true);
    evidence.stop();
    assert.equal(evidence._state.first, null);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(listed, seen);
});

test('a sweep that cannot start says so quietly and throws nothing into the server', async (t) => {
    const w = world(t);
    // with no store given the sweep takes the store of the incident engine: here that module fails when it is asked
    const file = require.resolve('../../backend/features/aiops/engine');
    const before = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { get store() { throw new Error('made up for the test'); } } };
    t.after(() => {
        evidence.stop();
        if (before) require.cache[file] = before;
        else delete require.cache[file];
    });
    assert.equal(evidence.start({ dir: w.dir, everyMs: 10000, firstMs: 1 }), true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.match(String(evidence._state.lastError), /^the sweep could not start: made up for the test$/);
    assert.equal(said.filter((line) => line.includes('the sweep could not start')).length, 1);
    assert.deepEqual(w.names(), []);
});

// a call that a test answers by hand, for a store or a disk that answers late or never
function gate() {
    let open;
    const promise = new Promise((resolve) => { open = resolve; });
    return { promise, open };
}

// a sweep with a short time limit. The limit's timer does not keep the test process running, so this timer does
function short(t, w, now, more = {}) {
    const awake = setInterval(() => {}, 1000);
    t.after(() => clearInterval(awake));
    return evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir, now, limitMs: 15, ...more });
}

// each test below takes well under a second. A sweep that no longer gives up in time would make it wait for ever, so
// it fails after this long instead of holding up the whole run
const HANG = { timeout: 30000 };

test('the time limit of a sweep never keeps the admin server running', async (t) => {
    const w = world(t);
    w.both(series());
    await open(w.store);
    // the sweep starts its timer before its first wait, so the timer can be caught here
    const real = global.setTimeout;
    const timers = [];
    global.setTimeout = (...args) => {
        const timer = real(...args);
        if (args[1] === 98765) timers.push(timer);
        return timer;
    };
    let running;
    try {
        running = evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir, now: OVER, limitMs: 98765 });
    } finally {
        global.setTimeout = real;
    }
    assert.equal(timers.length, 1);
    assert.equal(timers[0].hasRef(), false);
    assert.equal((await running).finals, 1);
});

// everything a sweep can change: the folder, what the module remembers and what it said
const everything = (w) => JSON.stringify([fs.existsSync(w.dir) ? holds(w.dir) : null, remembered(), said, told]);

test('a sweep that waits on a call that never answers is given up, said once, and the next sweep runs', HANG, async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    const never = storeWith(w.store, { list: () => new Promise(() => {}) });
    for (let i = 0; i < 3; i += 1) {
        const running = short(t, w, OVER, { store: never });
        // inside the time limit it is still the one sweep that runs
        assert.equal(await w.sweep(OVER), null);
        assert.deepEqual(await running, { ok: false, givenUp: true });
        assert.equal(evidence._state.running, 0);
    }
    assert.deepEqual(said, ['[incident evidence] a sweep did not finish in time: given up after 0 s. The next sweep tries again.']);
    assert.deepEqual(w.names(), []);
    assert.deepEqual(await w.sweep(OVER), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.equal(w.record(id).state, 'final');
});

test('the list of incidents that comes after its sweep was given up changes nothing, also after a newer sweep', HANG, async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    const g = gate();
    const slow = storeWith(w.store, { list: async (...args) => { await g.promise; return w.store.list(...args); } });
    const stale = short(t, w, OVER, { store: slow });
    const work = evidence._state.work;
    assert.deepEqual(await stale, { ok: false, givenUp: true });
    // the newer sweep does its own work while the old one still waits
    assert.deepEqual(await w.sweep(O + 60 * SEC), { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    const before = everything(w);
    w.both(series({ from: 90, to: 180 }));
    g.open();
    await work;
    assert.equal(everything(w), before);
    assert.equal(w.record(id).state, 'partial');
});

// One case for each place a sweep waits. set: makes the world and returns the sweep's time and limits. The call that
// answers late is a store call, or a file call: 'wait' waits before the real call, 'hold' after it (a call that was
// already handed to the disk), 'fail' waits and then fails. The sweep is given up while it waits there. What it gets
// back afterwards must change nothing, and each case is built so that the step after the wait would leave a mark.
const A_COPY = (file) => /-\d+\.json$/.test(String(file));
const LATE = [
    {
        name: 'an empty list of incidents',
        mark: 'the incident would be forgotten',
        async set(w) { w.both(series()); await open(w.store); await w.sweep(OVER); return { now: OVER + 2 * MIN }; },
        store: (w, wait) => ({ list: async () => { await wait(); return []; } })
    },
    {
        name: 'a list of incidents that fails',
        mark: 'the failure would be said and remembered',
        async set(w) { await open(w.store); return { now: OVER }; },
        store: (w, wait) => ({ list: async () => { await wait(); throw failWith('ETIMEDOUT'); } })
    },
    {
        name: 'the events of an incident',
        mark: 'the incident would be remembered as done a second time',
        async set(w) { w.both(series()); await open(w.store); await w.sweep(OVER); return { now: OVER + 2 * MIN }; },
        store: (w, wait) => ({ events: async (id) => { await wait(); return w.store.events(id); } })
    },
    {
        name: 'the saved copy',
        mark: 'the copy would be remembered as closed',
        async set(w) { w.both(series()); await open(w.store); await w.sweep(OVER); evidence.reset(); return { now: OVER + 2 * MIN }; },
        fs: ['open', (file, flags) => flags === 'r' && A_COPY(file), 'wait']
    },
    {
        name: 'the readings',
        mark: 'the folder of the copies would be made',
        async set(w) { w.both(series()); await open(w.store); return { now: OVER }; },
        fs: ['readFile', (file) => String(file).endsWith('.jsonl'), 'wait']
    },
    {
        name: 'the folder of the copies',
        mark: 'a temp file would be counted and written',
        async set(w) { w.both(series()); await open(w.store); return { now: OVER }; },
        fs: ['mkdir', () => true, 'hold']
    },
    {
        name: 'the temp file of a copy',
        mark: 'the partial copy would be replaced',
        async set(w) { w.both(series({ to: 60 })); await open(w.store); await w.sweep(O + 60 * SEC); w.both(series({ from: 90, to: 180 })); return { now: OVER }; },
        fs: ['open', (file) => String(file).endsWith('.tmp'), 'wait']
    },
    {
        name: 'the rename of a copy',
        mark: 'the copy would be remembered as closed',
        async set(w) { w.both(series()); await open(w.store); return { now: OVER }; },
        fs: ['rename', () => true, 'hold']
    },
    {
        name: 'the size of an old temp file',
        mark: 'the temp file would be removed',
        async set(w) {
            fs.mkdirSync(w.dir);
            const temp = path.join(w.dir, '.1-1.json.99.1.tmp');
            fs.writeFileSync(temp, 'x');
            fs.utimesSync(temp, new Date(OVER - 11 * MIN), new Date(OVER - 11 * MIN));
            return { now: OVER };
        },
        fs: ['stat', (file) => String(file).endsWith('.tmp'), 'wait']
    },
    {
        name: 'the removal of the first of two copies',
        mark: 'the second copy would be removed and the removal said',
        async set(w) { await three(w); return { now: O + 4 * HOUR, limits: { maxFiles: 1 } }; },
        fs: ['unlink', A_COPY, 'hold']
    },
    {
        name: 'a removal that fails',
        mark: 'the failure would be said and remembered',
        async set(w) { await three(w); return { now: O + 4 * HOUR, limits: { maxFiles: 2 } }; },
        fs: ['unlink', A_COPY, 'fail']
    }
];

for (const late of LATE) {
    test(`given up while it waits for ${late.name}: what comes back later changes nothing (${late.mark})`, HANG, async (t) => {
        // a slow PC can reach the time limit before the sweep is at the wait. That run proves nothing, so the case is
        // run again with a longer limit until the sweep really waited in the place the case is about
        for (let limitMs = 15; ; limitMs *= 4) {
            const w = world(t);
            const { now, limits } = await late.set(w);
            const g = gate();
            let waiting = 0;
            const wait = async () => { waiting += 1; await g.promise; };
            const run = async () => {
                const stale = short(t, w, now, { limits, limitMs, store: late.store ? storeWith(w.store, late.store(w, wait)) : w.store });
                const work = evidence._state.work;
                assert.deepEqual(await stale, { ok: false, givenUp: true });
                const reached = waiting === 1;
                // a sweep that did not get to the wait may still be writing a file, so the folder is only looked at
                // while the sweep is held at the wait
                const before = reached ? everything(w) : null;
                g.open();
                await work;
                if (reached) assert.equal(everything(w), before);
                return reached;
            };
            const [name, match, how] = late.fs || [];
            let entered = false;
            const reached = !late.fs ? await run() : await withFs(name, async (real, ...args) => {
                if (entered || !match(...args)) return real(...args);
                entered = true;
                const out = how === 'hold' ? await real(...args) : null;
                await wait();
                if (how === 'fail') throw failWith('EPERM');
                return how === 'hold' ? out : real(...args);
            }, run);
            if (reached) break;
            assert.equal(limitMs < 4000, true, 'the sweep never got to the wait');
        }
    });
}

test('a sweep from before the module was told to forget frees nothing, says nothing and remembers nothing', HANG, async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    await open(w.store);
    const a = gate();
    const b = gate();
    const slowA = storeWith(w.store, { list: async () => { await a.promise; return []; } });
    const slowB = storeWith(w.store, { list: async (...args) => { await b.promise; return w.store.list(...args); } });
    const old = short(t, w, O + 60 * SEC, { store: slowA });
    evidence.reset();
    const newer = evidence.sweep({ store: slowB, dir: w.dir, readingsDir: w.readingsDir, now: O + 60 * SEC });
    const slot = evidence._state.running;
    assert.equal(slot > 0, true);
    // the old sweep runs into its time limit while the newer one holds the slot
    assert.deepEqual(await old, { ok: false, givenUp: true });
    assert.equal(evidence._state.running, slot);
    assert.equal(await w.sweep(O + 60 * SEC), null);
    assert.deepEqual(said, []);
    assert.equal(evidence._state.lastError, null);
    a.open();
    b.open();
    assert.deepEqual(await newer, { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    assert.equal(evidence._state.running, 0);

    // an old sweep that stops with an error after that says nothing
    const c = gate();
    const failing = evidence.sweep({ store: storeWith(w.store, { list: async () => { await c.promise; return []; } }), dir: w.dir, readingsDir: w.readingsDir, now: O + 90 * SEC });
    evidence.reset();
    c.open();
    assert.deepEqual(await failing, { ok: false });
    assert.deepEqual(said, []);
    assert.equal(evidence._state.lastError, null);

    // and one that still ends well is not remembered as the last sweep
    const d = gate();
    const there = gate();
    let held = 0;
    await withFs('readdir', async (real, ...args) => {
        const names = await real(...args);
        // the folder is listed twice in a sweep: first to see whether it is over its limits, then by prune() at the end
        if (path.resolve(String(args[0])) === path.resolve(w.dir) && ++held === 2) {
            there.open();
            await d.promise;
        }
        return names;
    }, async () => {
        const ending = evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir, now: O + 90 * SEC });
        await there.promise;
        evidence.reset();
        d.open();
        assert.deepEqual(await ending, { ok: true, finals: 0, partials: 1, later: 0, removed: 0 });
    });
    assert.equal(evidence._state.lastSweep, null);
});

test('events that are no list for one incident do not stop the copies of the others', async (t) => {
    for (const answer of [{}, null, 'no', 5, [null], [{ type: 'opened' }, 7]]) {
        const w = world(t);
        w.both(series());
        const first = await open(w.store);
        const second = await open(w.store, O + MIN, { fingerprint: 'services:slow:kiosk', subject: 'kiosk' });
        const store = storeWith(w.store, { events: async (id) => (id === first ? answer : w.store.events(id)) });
        const out = await w.sweep(O + HOUR, undefined, store);
        assert.equal(out.ok, true, JSON.stringify(answer));
        assert.equal(w.names().includes(`${second}-${O + MIN}.json`), true, JSON.stringify(answer));
    }
});

const CAP = evidence.MAX_RECORD_BYTES;
// a file of the given size made without writing its bytes
function hollow(file, bytes) {
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, bytes);
    fs.closeSync(fd);
}

// runs fn and gives the names of the files this module read bytes from
async function readsIn(fn) {
    const read = [];
    await withRead(async (real, file, ...rest) => {
        const handle = await real(file, ...rest);
        const bytes = handle.read.bind(handle);
        handle.read = (...args) => { read.push(path.basename(String(file))); return bytes(...args); };
        return handle;
    }, fn);
    return read;
}

test('a file larger than a copy can be is never read, also under the name of the newest copy, and is removed first', async (t) => {
    const w = world(t);
    const [a, b, c] = await three(w);
    const newest = `${c}-${O + 2 * HOUR}.json`;
    hollow(path.join(w.dir, newest), 300 * 1024 * 1024);
    evidence.reset();
    said.length = 0;
    const row = await w.store.get(c);
    let list, file, one;
    const read = await readsIn(async () => {
        list = await evidence.listSaved({ dir: w.dir });
        file = await evidence.forIncident(row, w.dir);
        one = await evidence.readRecord(w.dir, c, O + 2 * HOUR);
    });
    // the two real copies were read, the large file never was
    assert.deepEqual([...new Set(read)].sort(), [`${a}-${O}.json`, `${b}-${O + HOUR}.json`].sort());
    assert.deepEqual([list.total, list.shown.map((item) => item.incidentId), list.unreadable], [3, [b, a], 1]);
    assert.deepEqual(file.episodes, [{ episodeStart: iso(O + 2 * HOUR), unreadable: true }]);
    assert.deepEqual(one, { unreadable: true });

    // the sweep does not read it either. It removes that file and no real copy, with the real limits
    const now = O + 2 * HOUR + 30 * MIN;
    let out;
    const swept = await readsIn(async () => { out = await w.sweep(now); });
    assert.equal(swept.includes(newest), false);
    assert.deepEqual(out, { ok: true, finals: 0, partials: 0, later: 1, removed: 0 });
    assert.deepEqual(w.names(), [`${a}-${O}.json`, `${b}-${O + HOUR}.json`, 'evicted.json']);
    assert.deepEqual(told, []);
    assert.deepEqual(said.filter((line) => line.includes('too large')),
        [`[incident evidence] a file with the name of a saved copy is too large to be one and is removed: ${newest}. The next sweep tries again.`]);
    const noted = (await evidence.readEvicted(w.dir)).entries;
    assert.deepEqual(noted.map((e) => [e.incidentId, e.episodeStart, e.at, e.why]), [[c, iso(O + 2 * HOUR), iso(now), 'size']]);
    // the list does not count it as a removed copy, and the incident file says why the file is gone
    assert.deepEqual((await evidence.listSaved({ dir: w.dir })).evicted, { removed: 0, complete: true });
    assert.deepEqual((await evidence.forIncident(row, w.dir)).removed.map((r) => [r.episodeStart, r.why]), [[iso(O + 2 * HOUR), 'size']]);
    // it was never read, so whose file it was is not known
    assert.deepEqual(noted.map((e) => e.openedAt), [null]);
    assert.deepEqual((await evidence.forIncident(row, w.dir)).removed.map((r) => r.matched), [false]);
    // it never was a copy, so the copy of that time is made again while its readings are still kept
    assert.deepEqual(await w.sweep(now + 2 * MIN), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.equal(w.record(c, O + 2 * HOUR).state, 'final');
    assert.deepEqual((await evidence.forIncident(row, w.dir)).removed, []);
});

test('ten copies and one 26 MB file: the file goes, the ten copies stay, also when the removal cannot be noted', async (t) => {
    for (const noted of [true, false]) {
        const w = world(t);
        const [a] = await three(w);
        const text = w.text(a);
        const copies = [];
        for (let i = 0; i < 10; i += 1) {
            copies.push(`${100 + i}-${O + i * MIN}.json`);
            fs.writeFileSync(path.join(w.dir, copies[i]), copyFor(text, 100 + i, O + i * MIN));
        }
        for (const name of fs.readdirSync(w.dir)) if (!copies.includes(name)) fs.rmSync(path.join(w.dir, name));
        const large = `999-${O + 5 * DAY}.json`;
        hollow(path.join(w.dir, large), 26 * 1024 * 1024);
        if (!noted) fs.mkdirSync(path.join(w.dir, 'evicted.json'));
        evidence.reset();
        // the real byte limit, and a file limit the ten copies just fit in: the large file counts towards neither
        assert.deepEqual(await w.sweep(O + 5 * DAY + HOUR, { maxFiles: 10 }), { ok: true, finals: 0, partials: 0, later: 0, removed: 0 }, String(noted));
        assert.deepEqual(w.names(), copies.concat('evicted.json').sort(), String(noted));
        if (noted) assert.deepEqual((await evidence.readEvicted(w.dir)).entries.map((e) => [e.incidentId, e.why]), [[999, 'size']]);
    }
});

test('a file too large to be a copy does not count towards the limits of the folder, so a new copy is still saved', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    fs.mkdirSync(w.dir);
    const large = `999-${O - DAY}.json`;
    hollow(path.join(w.dir, large), 300 * 1024);
    // the large file alone is over this byte limit, the new copy is not
    assert.deepEqual(await w.sweep(O + HOUR, { maxBytes: 200 * 1024 }), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.equal(w.record(id).state, 'final');
    assert.equal(w.names().includes(large), false);
});

test('a copy is read up to the size a copy may have and not one byte past it', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    await w.sweep(OVER);
    const text = w.text(id);
    const padded = (bytes) => fs.writeFileSync(w.file(id), text + ' '.repeat(bytes - Buffer.byteLength(text)));
    padded(CAP);
    assert.equal(fs.statSync(w.file(id)).size, CAP);
    assert.equal((await evidence.readRecord(w.dir, id, O)).record.incidentId, id);
    // a whole and valid copy with spaces after it, one byte over: not read, so not taken as a copy
    padded(CAP + 1);
    assert.deepEqual(await evidence.readRecord(w.dir, id, O), { unreadable: true });
    assert.deepEqual(await readsIn(() => evidence.readRecord(w.dir, id, O)), []);
});

test('a list of removed copies far larger than a full list is not read, and reads as not complete', async (t) => {
    const w = world(t);
    await three(w);
    assert.equal((await w.sweep(O + 4 * HOUR, { maxFiles: 2 })).removed, 1);
    assert.equal((await evidence.readEvicted(w.dir)).entries.length, 1);
    hollow(path.join(w.dir, 'evicted.json'), 1024 * 1024 + 1);
    let list;
    assert.deepEqual(await readsIn(async () => { list = await evidence.readEvicted(w.dir); }), []);
    assert.deepEqual(list, { entries: [], complete: false });
    // the next removal writes a new, small list over it, and that list says it is not complete
    assert.equal((await w.sweep(O + 4 * HOUR + 2 * MIN, { maxFiles: 1 })).removed, 1);
    assert.equal(fs.statSync(path.join(w.dir, 'evicted.json')).size < 1000, true);
    assert.equal((await evidence.readEvicted(w.dir)).complete, false);
});

// a sweep at a PC clock time and a steady clock time, as start() runs it
const at = (w, now, steady, limits) => evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir, now, steady, limits });
const JUMPED = { ok: false, clockJumped: true };

test('a sweep after the PC clock was changed changes nothing, says so once, and the next sweep works from the new time', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await at(w, O + 60 * SEC, 0)).partials, 1);
    const files = JSON.stringify(holds(w.dir));
    const last = evidence._state.lastSweep;

    // a year ahead: the copy is not removed by age and not noted as removed
    assert.deepEqual(await at(w, O + 366 * DAY, 2 * MIN), JUMPED);
    // and back to the right time: also a change, so also nothing
    assert.deepEqual(await at(w, O + 4 * MIN, 4 * MIN), JUMPED);
    assert.deepEqual(said, ['[incident evidence] the PC clock was changed since the last sweep: by 31622220 s, so this sweep changed nothing. The next sweep tries again.']);
    assert.equal(JSON.stringify(holds(w.dir)), files);
    assert.equal(evidence._state.lastSweep, last);
    assert.equal(w.record(id).state, 'partial');

    // two sweeps that agree with the steady clock: the copy is closed as usual
    assert.deepEqual(await at(w, O + 6 * MIN, 6 * MIN), { ok: true, finals: 1, partials: 0, later: 0, removed: 0 });
    assert.deepEqual(w.names(), [`${id}-${O}.json`]);
});

test('a clock set 2 hours ahead before the copy could be closed does not close it with a hole that is not there', async (t) => {
    const w = world(t);
    w.both(series({ to: 60 }));
    const id = await open(w.store);
    assert.equal((await at(w, O + 60 * SEC, 0)).partials, 1);
    const text = w.text(id);
    assert.deepEqual(await at(w, O + 2 * HOUR + 3 * MIN, 2 * MIN), JUMPED);
    assert.equal(w.text(id), text);
    // the readings that were still on their way arrive, and the clock is put right
    w.both(series({ from: 90, to: 180 }));
    assert.deepEqual(await at(w, O + 4 * MIN, 4 * MIN), JUMPED);
    assert.equal((await at(w, O + 6 * MIN, 6 * MIN)).finals, 1);
    assert.deepEqual(w.record(id).diagnosis.readings, { admin: 25, kiosk: 25 });
    assert.equal(JSON.stringify(w.record(id).diagnosis).includes('No readings'), false);
});

test('a change of 5 s between two sweeps is no change of the clock, and more than that is', async (t) => {
    for (const [moved, jumped] of [[5 * SEC, false], [-5 * SEC, false], [5 * SEC + 1, true], [-5 * SEC - 1, true]]) {
        const w = world(t);
        await open(w.store);
        await at(w, O + 60 * SEC, 1000);
        const out = await at(w, O + 3 * MIN + moved, 1000 + 2 * MIN);
        assert.equal(out.clockJumped === true, jumped, String(moved));
    }
});

test('the clock check needs both clocks: a caller that gives no steady time, or a module that was told to forget, skips it', async (t) => {
    const w = world(t);
    w.both(series());
    const id = await open(w.store);
    assert.equal((await at(w, O + 60 * SEC, 0)).partials, 1);
    // the time given without a steady time: nothing to compare with, before or after
    assert.equal((await w.sweep(O + 2 * MIN)).partials, 1);
    assert.equal((await at(w, O + 3 * MIN, 0)).partials, 1);
    evidence.reset();
    assert.equal((await at(w, O + 6 * MIN, 0)).finals, 1);
    assert.equal(w.record(id).state, 'final');
});

test('without a time given, the sweep reads the PC clock and the steady clock itself', async (t) => {
    const w = world(t);
    await open(w.store);
    const realNow = Date.now;
    t.after(() => { Date.now = realNow; });
    Date.now = () => O + 60 * SEC;
    assert.equal((await evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir })).partials, 1);
    Date.now = () => O + 2 * HOUR;
    assert.deepEqual(await evidence.sweep({ store: w.store, dir: w.dir, readingsDir: w.readingsDir }), JUMPED);
    Date.now = realNow;
    assert.equal(said.filter((line) => line.includes('the PC clock was changed')).length, 1);
});
// <Jun Kai end>
