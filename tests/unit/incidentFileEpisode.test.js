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
const { startedAt } = require('../../backend/features/maintenance/serverDiagnosis');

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
    // paints every step ms for the given time, as the page timer would, and answers each file read with answerOf(call)
    // once it has waited for slow ms
    page.wait = async (ms, step, answerOf, slow = 0) => {
        for (let t = 0; t < ms; t += step) {
            clock.now += step;
            await page.paint();
            for (const c of page.files()) if (!c.done && answerOf && clock.now - c.at >= slow) await page.answer(c, answerOf(c));
        }
    };
    page.note = () => notesOf(page.html());
    return page;
}

const closedRow = (more) => Object.assign({ id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down',
    status: 'resolved', opened_at: iso(OPENED), resolved_at: iso(ENDED), last_seen_at: iso(ENDED), occurrences: 1, test: false, fix: null, fixRun: null, advice: null }, more);
const openRow = (more) => closedRow(Object.assign({ status: 'open', resolved_at: null }, more));
const ev = (id, type, ms) => ({ id, incident_id: 7, type, at: iso(ms), detail: {} });
// the history route's answer: started comes from the server's own function
const story = (row, events) => ({ success: true, incident: Object.assign({}, row), started: startedAt(row, events, T0 + 24 * 60 * MIN), events, help: [], fix: null, fixKind: null, floor: null });

// one answer of the file route for the opening that started at ep
function fileOf(ep, { advice, state = 'final', to = ep + 2 * MIN, open = false, copies } = {}) {
    const diagnosis = { used: true, group: 'kiosk', reopened: ep > OPENED, started: iso(ep), from: iso(ep - 10 * MIN), to: iso(to), readings: [], complete: true, unknown: [], causes: [] };
    return { success: true, file: {
        from: iso(ep - 30 * MIN), to: iso(ep), changes: [], reading: null, investigation: null,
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
const BEING_READ = 'The newest copy of this file is being read.';
const FAILED = 'The newest copy of this file could not be read. Close this file and open it again to try again.';
// the line at the top of the file about which opening it shows
const notesOf = (html) => [...html.matchAll(/<p class="mt-soft mt-file-ep">([^<]*)<\/p>/g)].map((m) => m[1]);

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
    page.clock.now += 90 * SEC;
    await page.open();
    assert.equal(page.files().length, 2, 'a copy that is not final can still change');
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(T0) + '. ' + BEING_READ]);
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

test('the readings after the start are read every 20 seconds until they are all there, and then the saved copy every 2 minutes until it is final', async () => {
    const opened = T0;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    page.clock.now = opened + 10 * SEC;
    let state = 'partial';
    const answer = () => fileOf(opened, { open: true, state, to: Math.min(opened + 2 * MIN, page.clock.now), advice: 'Advice from a ' + state + ' copy' });
    await page.open();
    await page.answer(page.lastFile(), answer());
    await page.wait(9 * MIN, SEC, answer);
    assert.deepEqual(page.files().map((c) => (c.at - opened) / SEC), [10, 30, 50, 70, 90, 110, 130, 250, 370, 490]);
    state = 'final';
    await page.wait(2 * MIN, SEC, answer);
    assert.ok(page.html().includes('Advice from a final copy'));
    const n = page.files().length;
    await page.wait(60 * MIN, 5 * SEC, answer);
    assert.equal(page.files().length, n, 'a final copy is not read again');
});

test('a clock set back while a growing file is open does not stop its reads, and they are still not sent in a loop', async () => {
    const row = openRow({ opened_at: iso(T0) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', T0)]);
    page.clock.now = T0 + 10 * SEC;
    const f = fileOf(T0, { open: true, state: 'partial', to: T0 + 10 * SEC });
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
    assert.equal(page.files().length, 1, 'no second read next to one that has not answered');
    page.close();
    await page.open();
    assert.equal(page.files().length, 2, 'opening the file again does not wait for the older read');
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
        page.close();
        page.clock.now += 25 * SEC;
        reopenLive(page);
        await page.open();
        assert.equal(page.files().length, 2);
        return page;
    };
    let page = await start();
    await page.answer(page.files()[0], fileOf(OPENED, { advice: ONE }));
    assert.ok(!page.html().includes(ONE));
    assert.ok(page.html().includes('Reading what changed.'), 'the newer read is still on its way');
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
    page.close();
    page.clock.now += 25 * SEC;
    reopenLive(page);
    await page.open();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    await page.answer(first, fileOf(OPENED, { advice: ONE }));
    assert.ok(!page.html().includes(ONE), 'the older answer is not shown as the current file');
    assert.ok(page.html().includes('What changed could not be read.'));
});

test('the file of a wall incident says which check wrote it', async () => {
    for (const [subject, words] of [['wall', 'Logged by the wall screen check'], ['save', 'Logged by the path check']]) {
        const page = await closedAndRead();
        page.setRow({ detector: 'path', kind: 'fault', subject });
        await page.paint();
        assert.ok(page.html().includes(words), subject);
    }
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

test('a visitor count made while the incident was open is read once more when it closes, and only once', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    page.setRow({ status: 'resolved', resolved_at: iso(T0) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', T0)]);
    for (let i = 0; i < 20; i++) page.run('miPaintFile()');
    assert.equal(page.files().length, 2);
    assert.ok(page.html().includes(ONE), 'the file stays while the count is read again');
    await page.stories_();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'a count that still says open is not read in a loop');
});

test('a failed read of the newest opening says so, never loops, and never shows the earlier opening as current', async () => {
    const page = await closedAndRead(), again = 'This incident opened again at ' + page.clockOf(EP2) + '. ';
    reopenLive(page);
    await page.paint();
    assert.equal(page.files().length, 2);
    // the history named the new opening after that read was sent, so the page tries once more by itself
    await page.fail(page.lastFile());
    assert.equal(page.files().length, 3);
    assert.deepEqual(page.note(), [again + BEING_READ]);
    await page.fail(page.lastFile());
    const html = page.html();
    assert.deepEqual(notesOf(html), [again + FAILED]);
    assert.ok(!html.includes(ONE));
    for (const line of ['What changed could not be read.', 'The readings could not be read.', 'What visitors met could not be read.', 'The history could not be read.']) assert.ok(html.includes(line), line);
    await page.wait(3 * MIN, 5 * SEC);
    assert.equal(page.files().length, 3, 'not again after that');
    page.close();
    await page.open();
    assert.equal(page.files().length, 4, 'opening the file again tries again');
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('What visitors met could not be read.'));
    assert.deepEqual(notesOf(page.html()), []);
});

test('a failed read again of the same opening keeps the file with the time it was read', async () => {
    const opened = T0 - 30 * SEC;
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    await page.open();
    const readAt = page.clock.now;
    await page.answer(page.lastFile(), fileOf(opened, { state: 'partial', to: readAt, open: true, advice: 'Advice while the copy is partial' }));
    page.clock.now += 20 * SEC;
    await page.paint();
    assert.equal(page.files().length, 2);
    await page.fail(page.lastFile());
    assert.ok(page.html().includes('Advice while the copy is partial'));
    assert.deepEqual(notesOf(page.html()), ['This is the file as it was read at ' + page.clockOf(readAt) + '. The newest copy of this file could not be read. Close this file and open it again to try again.']);
    await page.wait(5 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'no read again by itself after a failure');
});

test('the first read of a file that fails says so and is not tried again by itself', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    assert.deepEqual(page.note(), [], 'nothing opened again');
    await page.fail(page.lastFile());
    assert.deepEqual(page.note(), []);
    assert.ok(page.html().includes('What changed could not be read.'));
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 1);
});

test('a server answer that is still for the earlier opening is asked for once more, and then shown with that opening named', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    await page.paint();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.equal(page.files().length, 3);
    assert.ok(!page.html().includes(ONE));
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(page.clock.now) + ', for the opening at ' + page.clockOf(OPENED) + '. This incident opened again at ' + page.clockOf(EP2) + '.']);
    assert.ok(page.html().includes(ONE));
    await page.wait(5 * MIN, 5 * SEC);
    assert.equal(page.files().length, 3);
});

test('a file for an earlier opening says once that the incident opened again, also when the closing is missing in the history', async () => {
    const page = await closedAndRead();
    page.setRow({ resolved_at: iso(T0 + 3 * MIN) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
    for (let i = 0; i < 4; i++) {
        await page.paint();
        for (const c of page.files()) if (!c.done) await page.answer(c, fileOf(OPENED, { advice: ONE }));
    }
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(page.clock.now) + ', for the opening at ' + page.clockOf(OPENED) +
        '. This incident opened again at ' + page.clockOf(EP2) + '.']);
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
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(EP2 + 2 * MIN) + '. ' + BEING_READ]);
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
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('mt-file-ep'));
    await page.wait(3 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
});

test('a file that came with a newer opening than the history on the page is not called an earlier one', async () => {
    const page = await closedAndRead();
    reopenLive(page);
    page.run('miPaintFile()');
    await page.answer(page.lastFile(), fileOf(EP2 + MIN, { advice: TWO }));
    assert.ok(!page.html().includes('This incident opened again at'), 'no time is named while the history is behind');
    await page.stories_();
    assert.ok(page.html().includes(TWO));
    assert.ok(!page.html().includes('mt-file-ep'));
    // the same while a new end is on the list and the history does not hold it yet
    const past = await closedAndRead();
    past.setRow({ resolved_at: iso(T0 + 3 * MIN) });
    past.run('miPaintFile()');
    await past.answer(past.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(past.html().includes(TWO));
    assert.ok(!past.html().includes('This incident opened again at'), 'the history names an opening that is older than the file');
});

test('an open incident that closes keeps its file on screen, and its count is read again at once', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    // one main button: the next step while there is one, and the report once there is none
    const main = () => [...page.html().matchAll(/ui-btn-primary[^>]*data-act="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(main(), ['to-panel']);
    page.clock.now += 5 * SEC;
    page.setRow({ status: 'resolved', resolved_at: iso(T0) });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', T0)]);
    page.run('miPaintFile()');
    assert.deepEqual(main(), ['print']);
    assert.ok(page.html().includes(ONE), 'the same opening stays on screen');
    assert.ok(!page.html().includes('mt-file-ep'));
    assert.equal(page.files().length, 2);
});

test('a read that failed while the incident was open does not cancel the count after it closes', async () => {
    const opened = T0 - 30 * SEC;
    const close = (page) => {
        page.setRow({ status: 'resolved', resolved_at: iso(page.clock.now) });
        page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', opened), ev(2, 'resolved', page.clock.now)]);
    };
    const row = openRow({ opened_at: iso(opened) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', opened)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(opened, { advice: ONE, open: true, state: 'partial', to: T0 }));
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
    // the same after a first read that failed
    const none = filePage(row);
    none.story = story(row, [ev(1, 'opened', opened)]);
    await none.open();
    await none.fail(none.lastFile());
    close(none);
    await none.paint();
    assert.equal(none.files().length, 2);
    await none.fail(none.lastFile());
    assert.ok(none.html().includes('What changed could not be read.'));
    await none.wait(2 * MIN, 5 * SEC);
    assert.equal(none.files().length, 2);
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
    assert.ok(!page.html().includes('being read'));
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
    const page = await closedAndRead(), old = ['This is the file as it was read at ' + page.clockOf(T0) + '. It may not be for the newest opening. ' + BEING_READ];
    // the row says open, the history does not hold the reopening yet
    page.setRow({ status: 'open', resolved_at: null, occurrences: 2 });
    page.story = story(page.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    page.run('miPaintFile()');
    assert.equal(page.stories().length, 2);
    await page.answer(page.stories()[1], page.story);
    assert.deepEqual(page.note(), old);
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
    assert.deepEqual(past.note(), old);
    assert.equal(past.stories().length, 3);
    // a history that never gets it is not read in a loop
    await past.wait(2 * MIN, 5 * SEC);
    assert.equal(past.stories().length, 3);
});

test('while the history does not explain the list row, the file says that the incident may have opened again, and nothing is read in a loop', async () => {
    // the database went away between the row and its events, so the second outage is on the list and not in the history
    const row = closedRow({ resolved_at: iso(T0 - 5 * MIN), occurrences: 2 });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    const line = 'This is the file as it was read at ' + page.clockOf(T0) + '. It may not be for the newest opening.';
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(page.note(), [line]);
    await page.wait(60 * MIN, 5 * SEC);
    assert.deepEqual(page.note(), [line], 'an hour later too, and nothing is said to be read');
    assert.ok(page.html().includes(ONE));
    assert.equal(page.stories().length, 2);
    assert.equal(page.files().length, 1);
    // the same for an open incident whose history ends with a closing (whatever else was written after it), for a closing
    // that is missing next to an opening at the same time, and for a history with no list of events
    for (const [other, events] of [[openRow(), [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]], [openRow(), [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'verdict', ENDED + MIN)]],
        [closedRow({ resolved_at: iso(T0 - MIN) }), [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', T0 - MIN)]], [openRow(), []], [closedRow(), undefined]]) {
        const lost = filePage(other);
        lost.story = { ...story(other, events || []), events };
        await lost.open();
        await lost.answer(lost.lastFile(), fileOf(Date.parse(lost.story.started), { advice: ONE }));
        assert.deepEqual(lost.note(), [line]);
        await lost.paint();
        assert.equal(lost.stories().length, 2);
    }
    // a clock set back puts the newest opening before the closing it came after. The history is whole all the same
    const back = filePage(openRow());
    back.story = story(openRow(), [ev(1, 'opened', OPENED), ev(3, 'reopened', ENDED - MIN), ev(2, 'resolved', ENDED)]);
    await back.open();
    await back.answer(back.lastFile(), fileOf(Date.parse(back.story.started)));
    assert.deepEqual(back.note(), []);
    assert.equal(back.stories().length, 1);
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

test('the pause between two reads is counted from the last answer, so a slow server gets a real pause', async () => {
    const row = openRow({ opened_at: iso(T0) });
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', T0)]);
    await page.open();
    const answer = () => fileOf(T0, { open: true, state: 'partial', to: Math.min(T0 + 2 * MIN, page.clock.now) });
    await page.wait(10 * MIN, 5 * SEC, answer, 25 * SEC);
    // sent at 0, answered at 25, sent 20 seconds later at 45, and so on, and every 2 minutes once the readings are all there
    assert.deepEqual(page.files().map((c) => (c.at - T0) / SEC), [0, 45, 90, 135, 280, 425, 570]);
    // and one that never answers gets no other next to it
    const n = page.files().length;
    await page.wait(60 * MIN, 5 * SEC);
    assert.equal(page.files().length, n + 1);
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
    const page = await run(() => {}, 3);
    assert.equal(page.files().length, 2, 'read at 0 and 2 minutes');
    await page.wait(MIN, 5 * SEC, () => fileOf(OPENED, { advice: TWO }));
    assert.equal(page.files().length, 3);
    assert.ok(page.html().includes(TWO));
    await page.wait(5 * MIN, 5 * SEC);
    assert.equal(page.files().length, 3, 'the copy is final now');
    // no copy after ten minutes: the page stops asking, until the incident has another opening to wait for
    const long = await run(() => {}, 60);
    assert.equal(long.files().length, 5, 'one read every 2 minutes for ten minutes');
    const start = long.clock.now - 5 * MIN;
    long.setRow({ resolved_at: iso(start + MIN) });
    long.story = story(long.ctx.incidentsList[0], [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', start), ev(4, 'resolved', start + MIN)]);
    await long.wait(60 * MIN, 5 * SEC, () => fileOf(start, { copies: [] }));
    assert.equal(long.files().length, 10);
    const removed = (at) => [{ episodeStart: iso(at), at: iso(T0), why: 'age', matched: true }];
    assert.equal((await run((f) => { f.evidence.removed = removed(OPENED); }, 5)).files().length, 1, 'a removed copy is not made again');
    assert.equal((await run((f) => { f.evidence.removed = removed(OPENED - 60 * MIN); }, 5)).files().length, 3, 'the removed copy of another opening says nothing about this one');
    assert.equal((await run((f) => { f.evidence.readingsKeptDays = 0; }, 5)).files().length, 1, 'the readings are no longer kept');
    assert.equal((await run((f) => { f.evidence.readingsKeptDays = 0; f.evidence.episodes = fileOf(OPENED, { state: 'partial' }).file.evidence.episodes; }, 5)).files().length, 1, 'a copy that will never be final');
    assert.equal((await run((f) => { f.evidence = null; }, 5)).files().length, 1, 'the saved copies could not be read');
    assert.equal((await run((f) => { f.servers = { used: false }; }, 5)).files().length, 1, 'no readings of the servers for this kind');
    assert.equal((await run((f) => { f.servers = null; }, 5)).files().length, 1, 'the readings of the servers could not be read');
    assert.equal((await run((f) => { delete f.servers.to; }, 5)).files().length, 1, 'an answer that does not say how far its readings go');
    assert.equal((await run((f) => { f.evidence.episodes = [{ episodeStart: iso(OPENED), unreadable: true }]; }, 5)).files().length, 1, 'a copy that cannot be read');
});

test('the final copy of an earlier opening does not stand for the newest one', async () => {
    const back = EP2 + MIN;
    const copy = (start, state) => fileOf(start, { state }).file.evidence.episodes[0];
    for (const [copies, reads] of [[[copy(OPENED, 'final'), copy(EP2, 'partial')], 3], [[copy(OPENED, 'final')], 3], [[copy(OPENED, 'final'), copy(EP2, 'final')], 1]]) {
        const row = closedRow({ resolved_at: iso(back) });
        const page = filePage(row);
        page.clock.now = EP2 + 4 * MIN;
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2), ev(4, 'resolved', back)]);
        const answer = () => fileOf(EP2, { advice: TWO, copies });
        await page.open();
        await page.answer(page.lastFile(), answer());
        await page.wait(5 * MIN, 5 * SEC, answer);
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

test('after an email of a sign off each file from before is read again, the open one at once', async () => {
    const page = await closedAndRead(), again = async () => { page.close(); await page.open(); return page.files().length; }, full = () => fileOf(OPENED, { advice: ONE });
    // a closed one with its next opening, once
    page.close();
    const was = page.files().length;
    page.run('miFilesOld(Date.now())');
    assert.equal(page.files().length, was, 'nobody looks at it');
    page.clock.now += SEC;
    await page.open();
    assert.equal(page.files().length, was + 1);
    await page.answer(page.lastFile(), full());
    assert.equal(await again(), was + 1, 'it is kept from then on');
    // the open one at once, and an answer that was on its way is from before
    page.run('miLoadFile(7)');
    const late = page.lastFile();
    page.run('miFilesOld(Date.now())');
    assert.equal(page.files().length, was + 3);
    const fresh = page.lastFile();
    page.clock.now += SEC;
    await page.answer(fresh, fileOf(OPENED, { advice: 'The newest answer.' }));
    await page.answer(late, full());
    assert.ok(page.html().includes('The newest answer.') && !page.html().includes(ONE));
    assert.equal(await again(), was + 3);
    // the email can still go out for three minutes: until then no answer is kept, also when another email is answered meanwhile
    page.run('miFilesOld(Date.now() + 180000); miFilesOld(Date.now());');
    page.clock.now += SEC;
    await page.answer(page.lastFile(), full());
    const then = page.files().length;
    assert.equal(await again(), then + 1);
    page.clock.now += 181 * SEC;
    await page.answer(page.lastFile(), full());
    assert.equal(await again(), then + 1);
    // closed while its answer was on its way: that answer is from before too
    page.run('miLoadFile(7)');
    page.close();
    page.run('miFilesOld(Date.now())');
    page.clock.now += SEC;
    await page.answer(page.lastFile(), full());
    await page.open();
    assert.equal(page.files().length, then + 3);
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
    assert.equal(page.files().length, 2, 'the file does not wait for it, because the server works out the opening itself');
    await page.answer(page.stories()[1], old);
    assert.equal(page.stories().length, 3);
    await page.stories_();
    assert.equal(page.files().length, 2);
    assert.deepEqual(page.note(), ['This incident opened again at ' + page.clockOf(EP2) + '. ' + BEING_READ]);
});

test('the history is asked for once more for each step it is behind, and for each incident', async () => {
    const page = await closedAndRead();
    const back = T0 + 3 * MIN, events = [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)];
    const waiting = () => page.stories().filter((c) => !c.done);
    const next = async (...more) => {
        assert.equal(waiting().length, 1);
        events.push(...more);
        await page.answer(waiting()[0], story(page.ctx.incidentsList[0], events));
    };
    // an outage saved later: the row comes first, then the opening, then the closing
    page.setRow({ resolved_at: iso(back) });
    page.run('miPaintFile()');
    await next();
    await next(ev(3, 'reopened', EP2));
    await next(ev(4, 'resolved', back));
    assert.equal(waiting().length, 0);
    // its end moved on
    page.setRow({ resolved_at: iso(back + MIN) });
    page.run('miPaintFile()');
    await next(ev(5, 'reopened', back), ev(6, 'resolved', back + MIN));
    assert.equal(waiting().length, 0);

    // two incidents of the same check open and close at the same moment
    const both = filePage(closedRow());
    both.ctx.incidentsList.push(closedRow({ id: 8 }));
    both.story = story(closedRow(), [ev(1, 'opened', OPENED)]);
    for (const id of [7, 8]) {
        both.run('miOpenFile(' + id + ')');
        for (let i = 0; i < 4; i++) await both.stories_();
        assert.equal(both.stories().filter((c) => c.url.endsWith('/' + id)).length, 2);
    }
});

test('a file read before its incident was on the list stays on screen while it is read again', async () => {
    const row = openRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    page.ctx.incidentsList = [];
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true, state: 'partial' }));
    page.ctx.incidentsList = [row];
    await page.wait(2 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2);
    await page.paint();
    assert.equal(page.lastFile().done, false);
    assert.ok(page.html().includes(ONE));
});

test('a closed incident whose visitor count was not read, was made while it was open or has not covered the hour after it, is read again on the next open', async () => {
    const count = { from: iso(OPENED), to: iso(ENDED), open: false, cut: false, reopenedAt: null, visitors: 'before' };
    for (const [impact, reads] of [[null, 2], [{ ...count, open: true }, 2], [{ ...count, after: { lookedMs: 50 * MIN } }, 2], [{ ...count, after: { lookedMs: 60 * MIN } }, 1], [count, 1],
        [{ ...count, both: null }, 2], [{ ...count, both: {}, visitors: 'unread' }, 2], [{ ...count, both: {}, after: { lookedMs: 60 * MIN, alone: null } }, 2], [{ ...count, both: {}, after: { lookedMs: 60 * MIN, alone: 0 } }, 1]]) {
        const row = closedRow();
        const page = filePage(row);
        page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
        await page.open();
        const f = fileOf(OPENED);
        f.file.impact = impact;
        await page.answer(page.lastFile(), f);
        page.close();
        await page.open();
        assert.equal(page.files().length, reads, JSON.stringify(impact));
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
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(T0) + '. ' + BEING_READ]);
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: TWO }));
    assert.deepEqual(notesOf(page.html()), []);
    assert.ok(page.html().includes(TWO));
});

test('an answer that may be out of date says when it was read', async () => {
    const readAt = (page) => 'This is the file as it was read at ' + page.clockOf(T0) + '.';
    // an open incident left on screen: its counts are from when the file was read, however long ago that is
    for (const servers of [undefined, { used: false }]) {
        const row = openRow();
        const page = filePage(row);
        page.story = story(row, [ev(1, 'opened', OPENED)]);
        await page.open();
        const f = fileOf(OPENED, { open: true });
        if (servers) f.file.servers = servers;
        await page.answer(page.lastFile(), f);
        await page.wait(MIN, 5 * SEC);
        assert.deepEqual(page.note(), []);
        await page.wait(5 * SEC, 5 * SEC);
        assert.deepEqual(page.note(), [readAt(page)]);
        await page.wait(60 * MIN, 5 * SEC);
        assert.deepEqual(page.note(), [readAt(page)]);
        assert.equal(page.files().length, 1);
    }
    // a closed one whose count has not covered the hour after its end, against one that has and one with no such count
    for (const [after, note] of [[{ lookedMs: 59 * MIN }, true], [{ lookedMs: 60 * MIN }, false], [undefined, false]]) {
        const page = await closedAndRead();
        page.close();
        page.clock.now = T0;
        const again = filePage(page.ctx.incidentsList[0]);
        again.story = page.story;
        await again.open();
        const f = fileOf(OPENED);
        f.file.impact.after = after;
        await again.answer(again.lastFile(), f);
        await again.wait(2 * 60 * MIN, 5 * SEC);
        assert.deepEqual(again.note(), note ? [readAt(again)] : [], JSON.stringify(after));
    }
    // read during the first opening while the incident was open. It closed and opened again while its file was closed
    const page = filePage(openRow());
    page.story = story(openRow(), [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE, open: true }));
    page.close();
    page.clock.now = T0 + 7 * MIN;
    reopenLive(page);
    page.run('miOpenFile(7)');
    assert.deepEqual(page.note(), [readAt(page) + ' ' + BEING_READ]);
    await page.fail(page.stories()[1]);
    await page.wait(5 * MIN, 5 * SEC);
    assert.deepEqual(page.note(), [readAt(page) + ' ' + BEING_READ], 'while the server has not answered');
    page.run('miLoadDetail(7)');
    await page.stories_();
    assert.deepEqual(page.note(), ['This incident opened again at ' + page.clockOf(EP2) + '. ' + BEING_READ]);
    assert.ok(!page.html().includes(ONE));
});

test('a new opening is read at once, also right after an answer and while the history does not come', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    page.clock.now += 2 * SEC;
    page.setRow({ status: 'open', resolved_at: null, occurrences: 2 });
    page.run('miPaintFile()');
    assert.equal(page.files().length, 2, 'two seconds after the last answer');
    assert.equal(page.stories().filter((c) => !c.done).length, 1, 'the history has not answered');
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO }));
    assert.ok(page.html().includes(TWO));
});

test('a file that is already for the new opening stays on screen when the list row catches up, also when the read for that row fails', async () => {
    const now = openRow({ occurrences: 2, last_seen_at: iso(EP2) }), read = EP2 + 5 * SEC;
    const page = filePage(closedRow());
    page.clock.now = read;
    page.story = story(now, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(EP2, { advice: TWO, open: true }));
    page.clock.now += 14 * SEC;
    page.setRow(now);
    await page.paint();
    assert.equal(page.files().length, 2, 'read again for the row that changed');
    assert.ok(page.html().includes(TWO));
    assert.deepEqual(page.note(), []);
    await page.fail(page.lastFile());
    assert.ok(page.html().includes(TWO));
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(read) + '. ' + FAILED]);
    await page.wait(3 * MIN, 5 * SEC);
    assert.equal(page.files().length, 2, 'the history named that opening before the read was sent, so it is not tried again');
});

test('part 6 names the first opening it is about when the incident opened again, and only then', async () => {
    const page = await closedAndRead(), said = 'Incidents are compared by their first opening, so this part is about ' + page.clockOf(OPENED) +
        '. Parts 4 and 5 are about the newest opening, at ' + page.clockOf(EP2) + '.';
    const file = (ep) => { const f = fileOf(ep); f.file.investigation = { state: 'not-enough-history', inHistory: true, episodes: 1, incidents: 1, normal: 30 }; return f; };
    page.close();
    page.run('mi.files.clear()');
    await page.open();
    await page.answer(page.lastFile(), file(OPENED));
    assert.ok(page.html().includes('Not enough history yet'));
    assert.ok(!page.html().includes('by their first opening'));
    reopenLive(page);
    await page.paint();
    await page.answer(page.lastFile(), file(EP2));
    assert.ok(page.html().includes(said));
});

test('painting the file again keeps the place a reader scrolled to and the button that had the focus', async () => {
    const page = await closedAndRead();
    const file = page.parts['mt-file'], log = [];
    // a new inner HTML takes the focused button away, and a browser may move the scroll place with it
    let html = file.innerHTML, top = 300;
    Object.defineProperty(file, 'innerHTML', { get: () => html, set: (next) => { html = next; top = 0; log.push('html'); } });
    Object.defineProperty(file, 'scrollTop', { get: () => top, set: (next) => { top = next; log.push('scrollTop ' + next); } });
    const button = { dataset: { act: 'close-file' }, focus: (options) => log.push('focus ' + JSON.stringify(options)) };
    file.contains = (el) => el === button;
    file.querySelector = (css) => (css === '[data-act="close-file"]' ? button : null);
    page.ctx.document.activeElement = button;
    reopenLive(page);
    await page.paint();
    assert.deepEqual(log.slice(0, 3), ['html', 'scrollTop 300', 'focus {"preventScroll":true}']);
    assert.equal(top, 300);
    // another file starts at its top
    page.ctx.incidentsList.push(closedRow({ id: 8, title: 'Another incident' }));
    page.run('miOpenFile(8)');
    assert.ok(html.includes('Another incident'));
    assert.equal(top, 0);
    page.run('miOpenFile(7)');
    // the focus is somewhere else: the browser keeps the place, and nothing takes the focus
    log.length = 0;
    page.ctx.document.activeElement = null;
    await page.answer(page.files().filter((c) => c.url.endsWith('/7')).pop(), fileOf(EP2, { advice: TWO }));
    assert.ok(html.includes(TWO));
    assert.deepEqual(log, ['html']);
});

test('part 4 names the time it is about', async () => {
    const page = await closedAndRead();
    const heading = () => page.html().match(/<h4><i>4<\/i>([^<]*)<\/h4>/)[1];
    assert.equal(heading(), 'What changed in the 30 minutes before ' + page.clockOf(OPENED));
    reopenLive(page);
    await page.paint();
    assert.equal(heading(), 'What changed in the 30 minutes before');
    assert.ok(page.html().includes('Reading what changed.'));
    await page.answer(page.lastFile(), fileOf(EP2));
    assert.equal(heading(), 'What changed in the 30 minutes before ' + page.clockOf(EP2));
});

test('a history that could not be read is said as such, and as being read only while it is', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    page.run('miOpenFile(7)');
    assert.ok(page.html().includes('Reading what the kiosk did.'));
    await page.fail(page.stories()[0]);
    assert.ok(page.html().includes('What the kiosk did could not be read.'));
    assert.ok(!page.html().includes('Reading what the kiosk did.'));
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(page.note(), []);
    page.close();
    await page.open();
    assert.ok(!page.html().includes('What the kiosk did could not be read.'));
    // the same for an incident from a link that is not on the list
    const link = filePage(row);
    link.ctx.incidentsList = [];
    link.run('miOpenFile(7)');
    assert.ok(link.html().includes('Reading the incident file.'));
    await link.fail(link.stories()[0]);
    assert.ok(link.html().includes('This incident could not be read.'));
    assert.ok(!link.html().includes('Reading the incident file.'));
    // its file answered, but whether it is closed is not known, so nothing says that this file can be kept
    await link.answer(link.lastFile(), fileOf(OPENED));
    link.close();
    link.run('miOpenFile(7)');
    assert.equal(link.files().length, 2);
});

test('a history that does not say when the newest opening began is never taken as the same opening', async () => {
    const row = closedRow();
    const page = filePage(row);
    page.story = { ...story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]), started: undefined };
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    assert.deepEqual(page.note(), ['This is the file as it was read at ' + page.clockOf(T0) + '. It may not be for the newest opening.']);
    await page.wait(60 * MIN, 5 * SEC);
    assert.equal(page.files().length, 1, 'not in a loop');
    assert.equal(page.stories().length, 2);
    page.close();
    await page.open();
    assert.equal(page.files().length, 2, 'read again when it is opened');
    // the same when the file does not say it either
    const f = fileOf(OPENED);
    delete f.file.to;
    await page.answer(page.lastFile(), f);
    page.close();
    await page.open();
    assert.equal(page.files().length, 3);
});

test('the lines about the newest opening are these plain short sentences', async () => {
    const seen = [];
    const keep = (page) => { assert.equal(page.note().length, 1); seen.push(...page.note()); };
    let page = await closedAndRead();
    assert.deepEqual(page.note(), [], 'a file for the newest opening has no such line');
    const readAt = page.clockOf(T0), at = page.clockOf(EP2);
    reopenLive(page);
    await page.paint();
    keep(page);
    await page.fail(page.lastFile());
    await page.fail(page.lastFile());
    keep(page);

    page = await closedAndRead();
    page.story = story(openRow(), [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED), ev(3, 'reopened', EP2)]);
    page.run('miLoadDetail(7)');
    await page.stories_();
    await page.answer(page.lastFile(), fileOf(OPENED, { advice: ONE }));
    keep(page);

    const row = openRow();
    page = filePage(row);
    page.story = story(row, [ev(1, 'opened', OPENED)]);
    await page.open();
    await page.answer(page.lastFile(), fileOf(OPENED, { open: true }));
    await page.wait(2 * MIN, 5 * SEC);
    keep(page);
    page.close();
    await page.open();
    keep(page);
    await page.fail(page.lastFile());
    keep(page);
    page.story = story(row, [ev(1, 'opened', OPENED), ev(2, 'resolved', ENDED)]);
    page.run('miLoadDetail(7)');
    await page.stories_();
    keep(page);

    assert.deepEqual(seen, [
        'This incident opened again at ' + at + '. ' + BEING_READ,
        'This incident opened again at ' + at + '. ' + FAILED,
        'This is the file as it was read at ' + page.clockOf(T0 + 5 * MIN) + ', for the opening at ' + page.clockOf(OPENED) + '. This incident opened again at ' + at + '.',
        'This is the file as it was read at ' + readAt + '.',
        'This is the file as it was read at ' + readAt + '. ' + BEING_READ,
        'This is the file as it was read at ' + readAt + '. ' + FAILED,
        'This is the file as it was read at ' + readAt + '. It may not be for the newest opening. ' + FAILED
    ]);
    for (const line of seen) {
        assert.doesNotMatch(line, /[\u2013\u2014;]/, line);
        for (const sentence of line.split('. ')) assert.ok(sentence.split(' ').length <= 17, sentence);
    }
});
// <Jun Kai end>
