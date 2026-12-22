// Owner: Role 3, Jun Kai.
// Unit tests for the incident file on the Maintenance page (frontend/admin/js/maintenanceIncidents.js): the file follows
// the incident's newest opening. A file read for an earlier opening is never shown as the current one, a file that can
// still change is read again at the page's own pace, and an answer that comes back late never replaces a newer one.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const episodes = require('../../backend/features/aiops/episodes');
const serverDiagnosis = require('../../backend/features/maintenance/serverDiagnosis');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const escapeHtml = vm.runInThisContext('(' + read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0] + ')');
const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.parse('2026-12-10T02:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const OPENED = T0 - 60 * MIN;
const ENDED = OPENED + 10 * MIN;

// the page with a fake network: every read waits until the test answers it
function filePage(row) {
    const clock = { now: T0 };
    const el = () => ({ innerHTML: '', textContent: '', hidden: true, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
        contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() {} });
    const parts = { 'mt-file': el(), 'mt-shade': el() };
    const calls = [];
    const page = { clock, calls, parts, story: null };
    const ctx = vm.createContext({
        document: { activeElement: null, getElementById: (id) => parts[id] || null },
        maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), incidentText: String, escapeHtml,
        incidentsList: [row], incidentsDetail: new Map(), incidentsDetailLoading: new Set(), incidentsDetailStale: new Set(),
        incidentFind: (id) => ctx.incidentsList.find((i) => String(i.id) === String(id)) || null,
        incidentIsOpen: (i) => i.status === 'open' || i.status === 'acknowledged', incidentIsNumber: (v) => Number.isFinite(Number(v)),
        incidentShort: (s) => Math.round(s) + ' s', incidentsIsAdmin: () => true, uiIcon: () => '',
        INCIDENT_DETECTOR_LABEL: { services: 'Services' }, INCIDENT_FIX_DONE: {}, INCIDENT_RANK: { critical: 0, warn: 1, info: 2 },
        MT_NODES: {}, mt: { failed: false, overview: null, health: [], checking: false, local: null },
        incidentsFetch: (url) => new Promise((resolve, reject) => { calls.push({ url, resolve, reject, at: clock.now, done: false }); })
    });
    ctx.__clock = clock;
    vm.runInContext('Date.now = () => __clock.now;', ctx);
    vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    vm.runInContext(`${read('maintenanceImpact.js')}\nglobalThis.maintenanceImpact = maintenanceImpact;`, ctx, { filename: 'maintenanceImpact.js' });
    vm.runInContext(`${read('maintenanceInvestigation.js')}\nglobalThis.maintenanceInvestigation = maintenanceInvestigation;`, ctx, { filename: 'maintenanceInvestigation.js' });
    vm.runInContext(read('maintenanceIncidents.js'), ctx, { filename: 'maintenanceIncidents.js' });
    page.ctx = ctx;
    page.run = (code) => vm.runInContext(code, ctx);
    page.files = () => calls.filter((c) => c.url.includes('/maintenance/incident-file/'));
    page.stories = () => calls.filter((c) => c.url.includes('/aiops/incidents/'));
    page.html = () => parts['mt-file'].innerHTML;
    page.clockOf = (ms) => page.run('miClock(' + JSON.stringify(iso(ms)) + ')');
    page.flush = () => new Promise((resolve) => setImmediate(resolve));
    page.answer = async (call, data) => { call.done = true; call.resolve(JSON.parse(JSON.stringify(data))); await page.flush(); };
    page.fail = async (call) => { call.done = true; call.reject(Object.assign(new Error('Request failed (500)'), { status: 500 })); await page.flush(); };
    // the history of the incident, answered with whatever page.story holds when it is asked for
    page.stories_ = async () => { for (const c of page.stories()) if (!c.done) await page.answer(c, page.story); };
    page.open = async () => { page.run('miOpenFile(7)'); await page.stories_(); };
    page.close = () => page.run('miCloseFile()');
    page.paint = async () => { page.run('miPaintFile()'); await page.stories_(); };
    page.setRow = (more) => { ctx.incidentsList = [Object.assign({}, ctx.incidentsList[0], more)]; };
    page.lastFile = () => page.files()[page.files().length - 1];
    // paints every step ms for the given time, answering each new file read with answerOf(call), as the page timer would
    page.wait = async (ms, step, answerOf) => {
        for (let t = 0; t < ms; t += step) {
            clock.now += step;
            await page.paint();
            for (const c of page.files()) if (!c.done && answerOf) await page.answer(c, answerOf(c));
        }
    };
    return page;
}

const closedRow = (more) => Object.assign({ id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down',
    status: 'resolved', opened_at: iso(OPENED), resolved_at: iso(ENDED), last_seen_at: iso(ENDED), occurrences: 1, test: false, fix: null, fixRun: null, advice: null }, more);
const openRow = (more) => closedRow(Object.assign({ status: 'open', resolved_at: null }, more));
const ev = (id, type, ms) => ({ id, incident_id: 7, type, at: iso(ms), detail: {} });
const story = (row, events) => ({ success: true, incident: Object.assign({}, row), events, help: [], fix: null, fixKind: null, floor: null });

// one answer of the file route for the opening that started at ep
function fileOf(ep, { advice, state = 'final', to = ep + 2 * MIN, open = false, copies } = {}) {
    const diagnosis = { used: true, group: 'kiosk', reopened: ep > OPENED, started: iso(ep), from: iso(ep - 10 * MIN), to: iso(to), readings: [], complete: true, unknown: [], causes: [] };
    return { success: true, file: {
        from: iso(OPENED - 30 * MIN), to: iso(OPENED), changes: [], reading: null, investigation: null,
        impact: { from: iso(ep), to: iso(ep + 5 * MIN), open, cut: false, reopenedAt: ep > OPENED ? iso(ep) : null, visitors: 'before' },
        servers: diagnosis,
        evidence: { episodes: copies || [{ episodeStart: iso(ep), state, capturedAt: iso(ep + 3 * MIN), finalisedAt: state === 'final' ? iso(ep + 6 * MIN) : null, diagnosis }],
            removed: [], removedListComplete: true, maxAgeDays: 30, readingsKeptDays: 7, rulesNow: 4 },
        guidance: { steps: [{ text: advice }], seen: [], possible: [], against: [], unknown: [] }
    } };
}

const ONE = 'Advice for opening one';
const TWO = 'Advice for opening two';
const EP2 = T0 + 2 * MIN;
const BEING_READ = 'The parts of this file about that latest opening are being read.';

// a closed incident whose file is open and was read for its first opening; the clock is then moved on
async function closedAndRead() {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.equal(page.files().length, 1);
    assert.ok(page.html().includes(ONE));
    page.clock.now += 5 * MIN;
    return page;
}
// it opened again at EP2 and is open now, as the list and the history say
function reopenLive(page) {
    page.setRow({ status: 'open', resolved_at: null, occurrences: 2, last_seen_at: iso(EP2) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
}

test('the page works out the latest start of an incident by the same rule as the server', () => {
    const page = filePage(closedRow());
    const NOW = T0;
    page.clock.now = NOW;
    const at = (m) => iso(T0 + m * MIN);
    const inc = (opened, resolved) => ({ id: 7, detector: 'services', subject: 'kiosk', opened_at: at(opened), resolved_at: resolved === null ? null : at(resolved) });
    const cases = [
        [inc(-60, -50), []],
        [inc(-60, -50), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }]],
        [inc(-60, null), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }, { id: 3, type: 'reopened', at: at(-20) }]],
        // no ids: by time, whatever order they come in
        [inc(-60, null), [{ type: 'reopened', at: at(-20) }, { type: 'opened', at: at(-60) }, { type: 'resolved', at: at(-50) }]],
        // reopened while still open, then closed: one stretch
        [inc(-60, -10), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'reopened', at: at(-30) }, { id: 3, type: 'resolved', at: at(-10) }]],
        // overlapping stretches: an outage written later inside an earlier stretch
        [inc(-60, -5), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-40) }, { id: 3, type: 'reopened', at: at(-50) }, { id: 4, type: 'resolved', at: at(-5) }]],
        // a past outage written after a later stretch
        [inc(-60, -5), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-55) }, { id: 3, type: 'reopened', at: at(-20) }, { id: 4, type: 'resolved', at: at(-15) },
            { id: 5, type: 'reopened', at: at(-40) }, { id: 6, type: 'resolved', at: at(-5) }]],
        // a resolved with nothing open, and an opening while already open
        [inc(-60, null), [{ id: 1, type: 'resolved', at: at(-59) }, { id: 2, type: 'opened', at: at(-60) }, { id: 3, type: 'reopened', at: at(-30) }]],
        // a reopening at the opening time, and one after the incident closed
        [inc(-60, -10), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'reopened', at: at(-60) }, { id: 3, type: 'resolved', at: at(-10) }]],
        [inc(-60, -10), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }, { id: 3, type: 'reopened', at: at(-5) }]],
        // a reopening the clock has not reached yet on an open incident
        [inc(-60, null), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }, { id: 3, type: 'reopened', at: at(5) }]],
        // a time that cannot be read, ids written as text, a number for a time and t in place of at
        [inc(-60, null), [{ id: '1', type: 'opened', at: at(-60) }, { id: '2', type: 'resolved', at: at(-50) }, { id: '3', type: 'reopened', at: 'not a time' }]],
        [inc(-60, null), [{ id: 1, type: 'opened', at: T0 - 60 * MIN }, { id: 2, type: 'resolved', at: T0 - 50 * MIN }, { id: 3, type: 'reopened', at: T0 - 25 * MIN }]],
        [inc(-60, null), [{ id: 1, type: 'opened', t: at(-60) }, { id: 2, type: 'resolved', t: at(-50) }, { id: 3, type: 'reopened', t: at(-25) }]],
        // some ids missing: the order falls back to time for all of them
        [inc(-60, null), [{ id: 9, type: 'reopened', at: at(-25) }, { type: 'opened', at: at(-60) }, { id: 1, type: 'resolved', at: at(-50) }]],
        // no opening time
        [{ id: 7, detector: 'services', subject: 'kiosk', opened_at: null, resolved_at: null }, [{ id: 1, type: 'opened', at: at(-60) }]]
    ];
    for (const [incident, events] of cases) {
        const sent = JSON.parse(JSON.stringify({ incident, events }));
        const span = serverDiagnosis.windowOf(sent.incident, NOW, episodes.latestStart(sent.events));
        const server = span ? span[0] + serverDiagnosis.BEFORE_MS : null;
        assert.equal(page.run('miEpisodeMs(' + JSON.stringify(sent) + ')'), server, JSON.stringify(events));
    }
    assert.equal(page.run('miEpisodeMs(null)'), null, 'no history read yet');
    assert.equal(page.run('miEpisodeMs(' + JSON.stringify({ incident: inc(-60, null) }) + ')'), null, 'a history with no events list');
});

test('a closed incident whose newest opening has a final saved copy is read once, however often its file is opened', async () => {
    const page = await closedAndRead();
    for (let i = 0; i < 3; i++) {
        page.close();
        page.clock.now += MIN;
        await page.open();
        assert.ok(page.html().includes(ONE));
    }
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 1);
});

test('a closed incident whose saved copy is not final yet is read again each time its file is opened', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: 'Advice while the copy is partial', state: 'partial' }));
    page.close();
    page.clock.now += MIN;
    await page.open();
    assert.equal(page.files().length, 2, 'a copy that is not final can still change');
    assert.ok(page.html().includes('Advice while the copy is partial'), 'the same opening stays on screen while it is read again');
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: 'Advice from the final copy' }));
    assert.ok(page.html().includes('Advice from the final copy'));
    page.close();
    await page.open();
    assert.equal(page.files().length, 2, 'a final copy is not read again');
});

test('an incident that opens again while its file is open is read again, and its newest opening is painted', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    assert.equal(page.files().length, 2, 'the newest opening needs a new file');
    assert.ok(!page.html().includes(ONE), 'the earlier opening is not shown as the current one');
    assert.ok(page.html().includes(BEING_READ));
    assert.ok(page.html().includes('It opened again at ' + page.clockOf(EP2) + '.'));
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('being read'), 'nothing is waiting any more');
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
});

test('an incident that opens again while its file is closed is read again when the file is opened', async () => {
    const page = await closedAndRead();
    page.close();
    reopenLive(page);
    await page.open();
    assert.equal(page.files().length, 2);
    assert.ok(!page.html().includes(ONE), 'the earlier opening is not shown while the newest one is read');
    assert.ok(page.html().includes(BEING_READ));
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes(ONE));
});

test('an outage written later, which opens and closes a closed incident at once, makes the file read again', async () => {
    const page = await closedAndRead();
    const back = T0 + 3 * MIN;
    page.setRow({ resolved_at: iso(back), last_seen_at: iso(back), occurrences: 2 });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', back)]);
    await page.paint();
    assert.equal(page.files().length, 2);
    assert.equal(page.stories().length, 2, 'the history of a closed incident is read again too');
    assert.ok(!page.html().includes(ONE));
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
});

test('a saved copy that is not final yet is read again every 20 seconds while the file is open, until it is final', async () => {
    const opened = T0 - 3 * MIN;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    await page.open();
    const base = (state, advice) => {
        const f = fileOf(OPENED, { state, advice });
        f.file.servers.started = iso(opened);
        f.file.servers.to = iso(opened + 2 * MIN);
        f.file.impact.from = iso(opened);
        f.file.evidence.episodes[0].episodeStart = iso(opened);
        f.file.evidence.episodes[0].diagnosis.started = iso(opened);
        return f;
    };
    await page.answer(page.lastFile(), base('partial', 'Advice while the copy is partial'));
    await page.wait(60 * SEC, 5 * SEC, () => base('partial', 'Advice while the copy is partial'));
    const sent = page.files().map((c) => c.at);
    assert.equal(sent.length, 4, 'read at 0, 20, 40 and 60 seconds');
    for (let i = 1; i < sent.length; i++) assert.ok(sent[i] - sent[i - 1] >= 20 * SEC);
    await page.wait(20 * SEC, 5 * SEC, () => base('final', 'Advice from the final copy'));
    assert.ok(page.html().includes('Advice from the final copy'));
    const n = page.files().length;
    await page.wait(2 * MIN, 5 * SEC, () => base('final', 'Advice from the final copy'));
    assert.equal(page.files().length, n, 'a final copy is not read again');
});

test('an open incident inside its growing readings window is read again every 20 seconds and not more often', async () => {
    const opened = T0;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    page.clock.now = opened + 10 * SEC;
    const growing = () => {
        const f = fileOf(OPENED);
        const to = Math.min(opened + 2 * MIN, page.clock.now);
        Object.assign(f.file.servers, { started: iso(opened), reopened: false, to: iso(to) });
        f.file.impact.from = iso(opened);
        f.file.evidence.episodes[0].episodeStart = iso(opened);
        f.file.evidence.episodes[0].state = to < opened + 2 * MIN ? 'partial' : 'final';
        return f;
    };
    await page.open();
    await page.answer(page.lastFile(), growing());
    await page.wait(3 * MIN, SEC, growing);
    const sent = page.files().map((c) => c.at - opened);
    assert.deepEqual(sent, [10, 30, 50, 70, 90, 110, 130].map((s) => s * SEC));
});

test('a clock set back while a growing file is open does not stop its reads, and they are still not sent in a loop', async () => {
    const opened = T0;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    page.clock.now = opened + 10 * SEC;
    const f = fileOf(OPENED);
    Object.assign(f.file.servers, { started: iso(opened), reopened: false, to: iso(opened + 10 * SEC) });
    f.file.impact.from = iso(opened);
    f.file.evidence.episodes[0].episodeStart = iso(opened);
    f.file.evidence.episodes[0].state = 'partial';
    await page.open();
    await page.answer(page.lastFile(), f);
    page.clock.now -= 60 * MIN;
    await page.paint();
    assert.equal(page.files().length, 2, 'read again at once after the clock went back');
    await page.answer(page.lastFile(), f);
    for (let i = 0; i < 20; i++) await page.paint();
    assert.equal(page.files().length, 2, 'and not again until the next 20 seconds have passed');
});

test('an answer from an older read that comes back after a newer one never replaces it on screen or in the cache', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    const first = page.lastFile();
    page.clock.now += 25 * SEC;
    reopenLive(page);
    await page.paint();
    assert.equal(page.files().length, 2, 'the read for the newest opening does not wait for the older one');
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    await page.answer(first, fileOf(OPENED, { advice: ONE }));
    assert.ok(page.html().includes(TWO), 'the late answer is dropped');
    assert.ok(!page.html().includes(ONE));
    page.close();
    await page.open();
    assert.ok(page.html().includes(TWO), 'the cache kept the newer answer');
    assert.ok(!page.html().includes(ONE));
});

test('an answer from an older read never undoes a newer read that failed', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    const first = page.lastFile();
    page.clock.now += 25 * SEC;
    reopenLive(page);
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    await page.answer(first, fileOf(OPENED, { advice: ONE }));
    assert.ok(!page.html().includes(ONE), 'the older answer is not shown as the current file');
    assert.ok(page.html().includes('What changed could not be read.'));
});

test('many paints in a row start at most one read', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    for (let i = 0; i < 50; i++) page.run('miPaintFile()');
    assert.equal(page.stories().length, 2, 'one read of the history');
    await page.stories_();
    for (let i = 0; i < 50; i++) page.run('miPaintFile()');
    assert.equal(page.files().length, 2, 'exactly one new read of the file');
    assert.equal(page.stories().length, 2);
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    for (let i = 0; i < 50; i++) page.run('miPaintFile()');
    assert.equal(page.files().length, 2);
    assert.equal(page.stories().length, 2);
});

test('a closed incident whose visitor count was made while it was open is read once more, and only once', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    for (let i = 0; i < 20; i++) page.run('miPaintFile()');
    assert.equal(page.files().length, 2);
    assert.ok(page.html().includes(ONE), 'the file stays while the count is read again');
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'a count that still says open is not read in a loop');
});

test('a failed read of the newest opening says so, never loops, and never shows the earlier opening as current', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    const html = page.html();
    assert.ok(html.includes('It opened again at ' + page.clockOf(EP2) + '. The parts of this file about that latest opening could not be read. Close this file and open it again to try again.'));
    assert.ok(!html.includes(ONE));
    assert.ok(html.includes('What visitors met could not be read.'));
    assert.ok(html.includes('The readings from inside the servers around that latest opening could not be read.'));
    await page.wait(3 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'no read again by itself after a failure');
    page.close();
    await page.open();
    assert.equal(page.files().length, 3, 'opening the file again tries again');
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    // the history part of these test files is left out, so only the lines about the newest opening are checked
    assert.ok(!page.html().includes('latest opening could not be read'));
    assert.ok(!page.html().includes('What visitors met could not be read.'));
    assert.ok(!page.html().includes('mt-file-ep'));
});

test('a failed read again of the same opening keeps the file with the time it was read', async () => {
    const opened = T0 - 3 * MIN;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    await page.open();
    const f = fileOf(OPENED, { state: 'partial', advice: 'Advice while the copy is partial' });
    Object.assign(f.file.servers, { started: iso(opened), reopened: false, to: iso(opened + 2 * MIN) });
    f.file.impact.from = iso(opened);
    f.file.evidence.episodes[0].episodeStart = iso(opened);
    const readAt = page.clock.now;
    await page.answer(page.lastFile(), f);
    page.clock.now += 20 * SEC;
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    assert.ok(page.html().includes('Advice while the copy is partial'));
    assert.ok(page.html().includes('The newest copy of this file could not be read. This is the file as it was read at ' + page.clockOf(readAt) + '.'));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'no read again by itself after a failure');
});

test('the first read of a file that fails says so and is not tried again by itself', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.fail(page.lastFile());
    assert.ok(page.html().includes('What changed could not be read.'));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 1);
});

test('a server answer that is still for the earlier opening is shown with that opening named, and nothing waits', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    const html = page.html();
    assert.ok(html.includes('Some parts of this file are from the opening at ' + page.clockOf(OPENED) + '. It opened again at ' + page.clockOf(EP2) + '.'));
    assert.ok(!html.includes('being read'));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
});

// the line at the top of the file about which opening it shows, and the line in its servers part
const notesOf = (html) => [...html.matchAll(/<p class="mt-soft mt-file-ep">([^<]*)<\/p>/g)].map((m) => m[1]);
const serversOf = (html) => [...html.matchAll(/<p class="mt-soft">([^<]*around that latest opening[^<]*)<\/p>/g)].map((m) => m[1]);

test('the lines about the newest opening are these plain short sentences', async () => {
    const seen = [];
    const keep = (html) => { seen.push(...notesOf(html), ...serversOf(html)); };
    let page = await closedAndRead();
    assert.deepEqual(notesOf(page.html()), [], 'a file for the newest opening has no such line');
    reopenLive(page);
    page.run('miPaintFile()');
    assert.deepEqual(notesOf(page.html()), ['It opened again after this file was read. The parts of this file about that latest opening are being read.']);
    keep(page.html());
    await page.stories_();
    const at = page.clockOf(EP2);
    assert.deepEqual(notesOf(page.html()), ['It opened again at ' + at + '. The parts of this file about that latest opening are being read.']);
    assert.deepEqual(serversOf(page.html()), ['The readings from inside the servers around that latest opening are being read.']);
    keep(page.html());
    await page.fail(page.lastFile());
    assert.deepEqual(notesOf(page.html()), ['It opened again at ' + at + '. The parts of this file about that latest opening could not be read. Close this file and open it again to try again.']);
    assert.deepEqual(serversOf(page.html()), ['The readings from inside the servers around that latest opening could not be read.']);
    keep(page.html());

    page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(notesOf(page.html()), ['Some parts of this file are from the opening at ' + page.clockOf(OPENED) + '. It opened again at ' + page.clockOf(EP2) + '.']);
    keep(page.html());

    page = await closedAndRead();
    page.setRow({ resolved_at: iso(T0), last_seen_at: iso(T0) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', ENDED - MIN), ev(4, 'resolved', T0)]);
    const readAt = page.files()[0].at;
    await page.paint();
    assert.equal(page.files().length, 2, 'a new end of the same opening is read again');
    assert.deepEqual(notesOf(page.html()), [], 'the same opening is still the current one');
    assert.ok(page.html().includes(ONE));
    await page.fail(page.lastFile());
    assert.deepEqual(notesOf(page.html()), ['The newest copy of this file could not be read. This is the file as it was read at ' + page.clockOf(readAt) + '. Close this file and open it again to try again.']);
    keep(page.html());

    assert.equal(seen.length, 8);
    for (const line of seen) {
        assert.doesNotMatch(line, /[–—;]/, line);
        for (const sentence of line.split('. ')) assert.ok(sentence.split(' ').length <= 14, sentence);
    }
});
// <Jun Kai end>
