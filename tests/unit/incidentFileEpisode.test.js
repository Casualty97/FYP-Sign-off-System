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
const BEING_READ = 'The parts of this file about the latest opening are being read.';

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
        // an opening from before the row's own opening time
        [inc(-60, null), [{ id: 1, type: 'opened', at: at(-70) }]],
        // a reopening at the opening time, and one after the incident closed
        [inc(-60, -10), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'reopened', at: at(-60) }, { id: 3, type: 'resolved', at: at(-10) }]],
        [inc(-60, -10), [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }, { id: 3, type: 'reopened', at: at(-5) }]],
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
    // the one difference: an opening written by a server whose clock is ahead of this PC's is not left out
    const ahead = { incident: inc(-60, null), events: [{ id: 1, type: 'opened', at: at(-60) }, { id: 2, type: 'resolved', at: at(-50) }, { id: 3, type: 'reopened', at: at(5) }] };
    assert.equal(page.run('miEpisodeMs(' + JSON.stringify(ahead) + ')'), T0 + 5 * MIN, 'an opening this clock has not reached yet');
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
    assert.ok(page.html().includes('This incident opened again at ' + page.clockOf(EP2) + '.'));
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
        const f = fileOf(OPENED, { open: true });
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

test('an older read that answers or fails while a newer one is on its way changes nothing about the newer one', async () => {
    const start = async () => {
        const row = closedRow();
        const page = filePage(row);
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
        await page.open();
        page.clock.now += 25 * SEC;
        reopenLive(page);
        await page.paint();
        assert.equal(page.files().length, 2);
        return page;
    };
    let page = await start();
    await page.answer(page.files()[0], fileOf(OPENED, { advice: ONE }));
    assert.ok(!page.html().includes(ONE));
    assert.ok(page.html().includes(BEING_READ), 'the newer read is still on its way');
    await page.answer(page.files()[1], fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    page = await start();
    await page.answer(page.files()[1], fileOf(EP2, { advice: TWO }));
    await page.fail(page.files()[0]);
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('mt-file-ep'), 'the older failure is not said about the newer file');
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
    assert.ok(html.includes('This incident opened again at ' + page.clockOf(EP2) + '. The parts of this file about the latest opening could not be read. Close this file and open it again to try again.'));
    assert.ok(!html.includes(ONE));
    assert.ok(html.includes('What visitors met could not be read.'));
    assert.ok(html.includes('The readings from inside the servers around the latest opening could not be read.'));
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
    assert.ok(html.includes('Some parts of this file are from the opening at ' + page.clockOf(OPENED) + '. This incident opened again at ' + page.clockOf(EP2) + '.'));
    assert.ok(!html.includes('being read'));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
});

test('an outage written later that joins the last opening from an earlier start is followed too', async () => {
    // the last opening on the file started at 10:02, and the outage started at 10:00:30 and ended after it
    const start = EP2 - 90 * SEC, back = EP2 + 4 * MIN;
    const begin = async () => {
        const row = closedRow({ resolved_at: iso(EP2 + MIN) });
        const page = filePage(row);
        page.clock.now = EP2 + 2 * MIN;
        const events = [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', EP2 + MIN)];
        page.story = story(row, events);
        await page.open();
        await page.answer(page.lastFile(), fileOf(EP2, { advice: ONE }));
        assert.ok(page.html().includes(ONE));
        page.clock.now += 5 * MIN;
        return { page, later: () => {
            page.setRow({ resolved_at: iso(back) });
            page.story = story(page.ctx.incidentsList[0], [...events, ev(5, 'reopened', start), ev(6, 'resolved', back)]);
        } };
    };
    // while the file is open
    let { page, later } = await begin();
    later();
    await page.paint();
    assert.equal(page.files().length, 2);
    assert.ok(!page.html().includes(ONE));
    assert.ok(page.html().includes('This incident opened again at ' + page.clockOf(start) + '.'));
    await page.answer(page.lastFile(), fileOf(start, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('mt-file-ep'));
    // while the file is closed, with the file answered before the history
    ({ page, later } = await begin());
    page.close();
    later();
    page.run('miOpenFile(7)');
    assert.equal(page.files().length, 2);
    await page.answer(page.lastFile(), fileOf(start, { advice: TWO }));
    await page.stories_();
    assert.ok(!page.html().includes(ONE), 'the earlier file is not shown as the current one');
    await page.wait(20 * SEC, 5 * SEC, () => fileOf(start, { advice: TWO }));
    assert.equal(page.files().length, 3);
    assert.ok(page.html().includes(TWO));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 3);
});

test('a newer read that answers for an older opening does not replace the file of the newest one', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
    page.clock.now = EP2 + 30 * SEC;
    await page.open();
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO, to: EP2 + 30 * SEC }));
    page.clock.now += 20 * SEC;
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes(ONE));
    // not even when the history on the page still names the older one, because that history is older than the list
    const other = await closedAndRead();
    other.setRow({ status: 'open', resolved_at: null });
    other.run('miLoadFile(7)');
    await other.answer(other.lastFile(), fileOf(EP2, { advice: TWO }));
    other.run('miLoadFile(7)');
    await other.answer(other.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.ok(other.html().includes(TWO));
    assert.ok(!other.html().includes(ONE));
});

test('a file that came with a newer opening than the history on the page is not called an earlier one', async () => {
    // asked for while the list said closed, answered after it had opened again twice
    const page = await closedAndRead();
    page.run('miLoadFile(7)');
    await page.answer(page.lastFile(), fileOf(EP2 + MIN, { advice: TWO }));
    reopenLive(page);
    page.run('miPaintFile()');
    assert.ok(!page.html().includes('This incident opened again at'), 'no time is named while the history is behind');
    await page.stories_();
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('mt-file-ep'));
    // the same while a new end is on the list and the history does not hold it yet
    const past = await closedAndRead();
    past.run('miLoadFile(7)');
    await past.answer(past.lastFile(), fileOf(EP2, { advice: TWO }));
    past.setRow({ resolved_at: iso(T0 + 3 * MIN) });
    past.run('miPaintFile()');
    assert.ok(!past.html().includes('This incident opened again at'), 'the history names an opening that is older than the file');
});

test('an open incident that closes keeps its file on screen, and its count is read again at once', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    page.clock.now += 5 * SEC;
    page.setRow({ status: 'resolved', resolved_at: iso(T0) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', T0)]);
    page.run('miPaintFile()');
    assert.ok(page.html().includes(ONE), 'the same opening stays on screen');
    assert.ok(!page.html().includes('mt-file-ep'));
    assert.equal(page.files().length, 2);
});

test('a read that failed while the incident was open does not cancel the count after it closes', async () => {
    const opened = T0 - 3 * MIN;
    const close = (page) => {
        page.setRow({ status: 'resolved', resolved_at: iso(page.clock.now) });
        page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', opened), ev(2, 'resolved', page.clock.now)]);
    };
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(opened, { advice: ONE, open: true, state: 'partial' }));
    page.clock.now += 20 * SEC;
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    close(page);
    await page.paint();
    assert.equal(page.files().length, 3, 'the count is read after the end');
    await page.fail(page.lastFile());
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 3, 'and not in a loop when that fails too');
    // a first read that failed has no count to read again, and closing the incident breaks nothing
    const none = filePage(row);
    none.story = story(row, [ev(1, 'opened', opened)]);
    await none.open();
    await none.fail(none.lastFile());
    close(none);
    await none.paint();
    assert.equal(none.files().length, 1);
    assert.ok(none.html().includes('What changed could not be read.'));
});

test('a new opening is noticed for a file that does not say which opening it was read for', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    page.run('miLoadFile(7)');
    const f = fileOf(OPENED, { advice: ONE });
    f.file.servers = null;
    f.file.impact = null;
    await page.answer(page.lastFile(), f);
    page.clock.now += 5 * MIN;
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
    page.run('miLoadDetail(7)');
    await page.stories_();
    assert.equal(page.files().length, 3);
    assert.ok(page.html().includes(BEING_READ));
    assert.ok(!page.html().includes('Inside the admin and kiosk servers'), 'an incident with no such readings gets no line about them');
});

test('an incident that is not on the list and has no closing in its history is shown without waiting for anything', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.ctx.incidentsList = [];
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    page.run('miOpenFile(7)');
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    await page.stories_();
    await page.stories_();
    assert.ok(page.html().includes(ONE));
    assert.ok(!page.html().includes('mt-file-ep'));
    assert.equal(page.stories().length, 2);
});

test('the proof from visitors of an earlier opening is not shown for the newest one', async () => {
    const page = await closedAndRead();
    page.close();
    page.run('miLoadFile(7)');
    const f = fileOf(OPENED, { advice: ONE });
    f.file.impact.after = { lookedMs: 60 * MIN, walksKnown: true, firstPassedCheck: { at: iso(ENDED + MIN), afterMs: MIN } };
    await page.answer(page.lastFile(), f);
    await page.open();
    assert.ok(page.html().includes('Proof from visitors'));
    assert.equal(page.files().length, 2);
    page.clock.now += MIN;
    const back = T0 + 3 * MIN;
    page.setRow({ resolved_at: iso(back) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', back)]);
    await page.paint();
    assert.ok(!page.html().includes('Proof from visitors'));
});

test('a history read between the saved row and its new opening is read again, and the old file is not shown as current', async () => {
    const page = await closedAndRead();
    // the row says open, the history does not hold the reopening yet
    page.setRow({ status: 'open', resolved_at: null, occurrences: 2 });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    page.run('miPaintFile()');
    assert.equal(page.stories().length, 2);
    await page.answer(page.stories()[1], page.story);
    assert.ok(!page.html().includes(ONE), 'an open incident is not shown with the file of its closed opening');
    assert.equal(page.stories().length, 3, 'the history is read once more');
    reopenLive(page);
    await page.stories_();
    assert.equal(page.files().length, 2);
    assert.ok(page.html().includes('This incident opened again at ' + page.clockOf(EP2) + '.'));
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    // the same for an outage written later: the row has its end, the history does not
    const past = await closedAndRead();
    past.setRow({ resolved_at: iso(T0 + 3 * MIN) });
    past.story = story(past.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    past.run('miPaintFile()');
    await past.answer(past.stories()[1], past.story);
    assert.ok(!past.html().includes(ONE));
    assert.equal(past.stories().length, 3);
    // a history that never gets it is not read in a loop
    await past.wait(2 * MIN, 5 * SEC);
    assert.equal(past.stories().length, 3);
});

test('a history with no closing for a closed incident costs one more read of the history and changes nothing else', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.stories().length, 2);
    assert.equal(page.files().length, 1);
    assert.ok(page.html().includes(ONE));
    assert.ok(!page.html().includes('mt-file-ep'));
    // and one with no list of events at all
    const none = filePage(row);
    none.story = { ...story(row, []), events: undefined };
    await none.open();
    await none.stories_();
    assert.equal(none.stories().length, 2);
});

test('a file whose parts were read on both sides of a new opening is for the earlier one and is read again', async () => {
    for (const older of ['servers', 'impact']) {
        const row = openRow();
        const page = filePage(row);
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
        page.clock.now = EP2 + MIN;
        await page.open();
        const mixed = fileOf(EP2, { advice: ONE }), first = fileOf(OPENED);
        mixed.file[older] = first.file[older];
        await page.answer(page.lastFile(), mixed);
        assert.ok(page.html().includes(BEING_READ), older);
        assert.ok(!page.html().includes(ONE), older);
        await page.wait(20 * SEC, 5 * SEC, () => fileOf(EP2, { advice: TWO }));
        assert.equal(page.files().length, 2, older);
        assert.ok(page.html().includes(TWO), older);
    }
});

test('a new opening is taken from the history even when the clock of this PC is behind the server', async () => {
    const page = await closedAndRead();
    page.clock.now = EP2 - 10 * MIN;
    reopenLive(page);
    page.run('miPaintFile()');
    await page.stories_();
    assert.ok(!page.html().includes(ONE));
    assert.ok(page.html().includes('This incident opened again at ' + page.clockOf(EP2) + '.'));
});

test('a read that never answers does not stop a new one when the file is opened again later', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    page.close();
    page.clock.now += 10 * SEC;
    await page.open();
    assert.equal(page.files().length, 1, 'a read just sent is not sent twice');
    page.close();
    page.clock.now += 10 * SEC;
    await page.open();
    assert.equal(page.files().length, 2);
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.ok(page.html().includes(ONE));
});

test('an open file waits for a slow read and does not send another one next to it', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.wait(MIN, 5 * SEC);
    assert.equal(page.files().length, 1, 'the first read');
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, state: 'partial' }));
    await page.wait(MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'a read of a file that can still change');
    assert.ok(page.html().includes(ONE));
});

test('a saved copy that is still to be made is waited for, and one that will not come is not', async () => {
    // an outage of an hour ago that was only written now, in a history the server has made no copy for yet
    const run = async (edit, minutes) => {
        const row = closedRow();
        const page = filePage(row);
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
        const none = () => { const f = fileOf(OPENED, { copies: [], advice: ONE }); edit(f.file); return f; };
        await page.open();
        await page.answer(page.lastFile(), none());
        await page.wait(minutes * MIN, 5 * SEC, none);
        return page;
    };
    const page = await run(() => {}, 1);
    assert.equal(page.files().length, 4, 'read at 0, 20, 40 and 60 seconds');
    await page.wait(20 * SEC, 5 * SEC, () => fileOf(OPENED, { advice: TWO }));
    assert.equal(page.files().length, 5);
    assert.ok(page.html().includes(TWO));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 5, 'the copy is final now');
    // no copy after ten minutes: the page stops asking
    assert.equal((await run(() => {}, 30)).files().length, 30, 'one read every 20 seconds for ten minutes');
    assert.equal((await run((f) => { f.evidence.removed = [{ episodeStart: iso(OPENED), at: iso(T0), why: 'age', matched: true }]; }, 2)).files().length, 1, 'a removed copy is not made again');
    assert.equal((await run((f) => { f.evidence.readingsKeptDays = 0; }, 2)).files().length, 1, 'the readings are no longer kept');
    assert.equal((await run((f) => { f.evidence.readingsKeptDays = 0; f.evidence.episodes = fileOf(OPENED, { state: 'partial' }).file.evidence.episodes; }, 2)).files().length, 1, 'a copy that will never be final');
    assert.equal((await run((f) => { f.evidence = null; }, 2)).files().length, 1, 'the saved copies could not be read');
    assert.equal((await run((f) => { f.servers = { used: false }; }, 2)).files().length, 1, 'no readings of the servers for this kind');
    assert.equal((await run((f) => { f.evidence.episodes = [{ episodeStart: iso(OPENED), unreadable: true }]; }, 2)).files().length, 1, 'a copy that cannot be read');
});

test('the final copy of an earlier opening does not stand for the newest one', async () => {
    const back = EP2 + MIN;
    const copy = (start, state) => fileOf(start, { state }).file.evidence.episodes[0];
    for (const [copies, reads] of [[[copy(OPENED, 'final'), copy(EP2, 'partial')], 4], [[copy(OPENED, 'final')], 4], [[copy(OPENED, 'final'), copy(EP2, 'final')], 1]]) {
        const row = closedRow({ resolved_at: iso(back) });
        const page = filePage(row);
        page.clock.now = EP2 + 4 * MIN;
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', back)]);
        const answer = () => fileOf(EP2, { advice: TWO, copies });
        await page.open();
        await page.answer(page.lastFile(), answer());
        await page.wait(MIN, 5 * SEC, answer);
        assert.equal(page.files().length, reads, 'while it is open');
        page.close();
        await page.open();
        assert.equal(page.files().length, reads === 1 ? 1 : reads + 1, 'opened again');
    }
});

test('a file is read again on the next open when it was left out in part, failed, or is for an open incident', async () => {
    const again = async (page) => { page.close(); await page.open(); return page.files().length; };
    // the history of earlier incidents was left out while the database was slow
    let page = await closedAndRead();
    page.run('miLoadFile(7)');
    const f = fileOf(OPENED, { advice: ONE });
    f.file.investigation = { state: 'skipped' };
    await page.answer(page.lastFile(), f);
    assert.equal(await again(page), 3);
    page = await closedAndRead();
    page.run('miLoadFile(7)');
    await page.fail(page.lastFile());
    assert.equal(await again(page), 3);
    // an incident that is open, whatever its file says
    const row = openRow();
    page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.equal(await again(page), 2);
});

test('a closed file is read again at once when the history already names a newer opening than the list', async () => {
    const page = await closedAndRead();
    // even with a final copy of the newer opening in the file, because the rest of the file is for the earlier one
    page.run('miLoadFile(7)');
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, copies: [...fileOf(OPENED).file.evidence.episodes, ...fileOf(EP2).file.evidence.episodes] }));
    page.close();
    page.clock.now += 5 * SEC;
    const row = closedRow({ resolved_at: iso(EP2 + MIN) });
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', EP2 + MIN)]);
    page.run('miLoadDetail(7)');
    await page.stories_();
    page.run('miOpenFile(7)');
    assert.equal(page.files().length, 3);
    assert.ok(!page.html().includes(ONE));
});

test('a history asked for before the list changed is read again when it comes back without the change', async () => {
    const page = await closedAndRead();
    page.run('miLoadDetail(7)');
    const old = page.story, back = T0 + 3 * MIN;
    page.setRow({ resolved_at: iso(back) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', back)]);
    page.run('miPaintFile()');
    assert.equal(page.stories().length, 2, 'one history is on its way already');
    assert.equal(page.files().length, 1, 'the file waits for the history that names its opening');
    await page.answer(page.stories()[1], old);
    assert.equal(page.stories().length, 3);
    await page.stories_();
    assert.equal(page.files().length, 2);
    assert.ok(page.html().includes('This incident opened again at ' + page.clockOf(EP2) + '.'));
});

test('a closed incident whose visitor count was not read, was made while it was open or has not covered the hour after it, is read again on the next open', async () => {
    const count = { from: iso(OPENED), to: iso(ENDED), open: false, cut: false, reopenedAt: null, visitors: 'before' };
    for (const impact of [null, { ...count, open: true }, { ...count, after: { lookedMs: 50 * MIN } }]) {
        const page = await closedAndRead();
        page.run("mi.fileOnce.add('again 7 closed " + ENDED + ' ' + OPENED + "')");
        page.run('mi.files.get("7").file.impact = ' + JSON.stringify(impact));
        page.close();
        await page.open();
        assert.equal(page.files().length, 2);
    }
});

test('a file that is tried again after a failed read says it is being read', async () => {
    const row = closedRow();
    let page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.fail(page.lastFile());
    page.close();
    await page.open();
    assert.equal(page.files().length, 2);
    assert.ok(!page.html().includes('What changed could not be read.'), 'the first failure is not said while the new read runs');

    page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, state: 'partial' }));
    page.close();
    await page.open();
    await page.fail(page.lastFile());
    page.close();
    await page.open();
    assert.deepEqual(notesOf(page.html()), ['The newest copy of this file is being read. This is the file as it was read at ' + page.clockOf(T0) + '.']);
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: TWO }));
    assert.deepEqual(notesOf(page.html()), []);
    assert.ok(page.html().includes(TWO));
});

// the line at the top of the file about which opening it shows, and the line in its servers part
const notesOf = (html) => [...html.matchAll(/<p class="mt-soft mt-file-ep">([^<]*)<\/p>/g)].map((m) => m[1]);
const serversOf = (html) => [...html.matchAll(/<p class="mt-soft">([^<]*around the latest opening[^<]*)<\/p>/g)].map((m) => m[1]);

test('the lines about the newest opening are these plain short sentences', async () => {
    const seen = [];
    const keep = (html) => { seen.push(...notesOf(html), ...serversOf(html)); };
    let page = await closedAndRead();
    assert.deepEqual(notesOf(page.html()), [], 'a file for the newest opening has no such line');
    reopenLive(page);
    page.run('miPaintFile()');
    assert.deepEqual(notesOf(page.html()), ['This incident may have opened again since this file was read. The parts of this file about the latest opening are being read.']);
    keep(page.html());
    await page.stories_();
    const at = page.clockOf(EP2);
    assert.deepEqual(notesOf(page.html()), ['This incident opened again at ' + at + '. The parts of this file about the latest opening are being read.']);
    assert.deepEqual(serversOf(page.html()), ['The readings from inside the servers around the latest opening are being read.']);
    keep(page.html());
    await page.fail(page.lastFile());
    assert.deepEqual(notesOf(page.html()), ['This incident opened again at ' + at + '. The parts of this file about the latest opening could not be read. Close this file and open it again to try again.']);
    assert.deepEqual(serversOf(page.html()), ['The readings from inside the servers around the latest opening could not be read.']);
    keep(page.html());

    page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(notesOf(page.html()), ['Some parts of this file are from the opening at ' + page.clockOf(OPENED) + '. This incident opened again at ' + page.clockOf(EP2) + '.']);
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
        assert.doesNotMatch(line, /[\u2013\u2014;]/, line);
        for (const sentence of line.split('. ')) assert.ok(sentence.split(' ').length <= 14, sentence);
    }
});
// <Jun Kai end>
