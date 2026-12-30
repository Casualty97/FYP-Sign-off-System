// Owner: Role 3, Jun Kai.
// Unit tests for the presses of the step by step help on the Maintenance page: the end of maintenanceGuide.js and its
// three hooks in maintenanceIncidents.js. The page scripts run as they are on a small stand in for the browser. Every
// answer of the server is made by the real presses of backend/features/maintenance/guide.js over the store and the small
// kiosk of guide.test.js, so a field that the page and the server name differently fails here. Run: npm run test:unit
// <Jun Kai start>
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// the world of guide.test.js, which is everything above its first test
const head = fs.readFileSync(path.join(__dirname, 'guide.test.js'), 'utf8').split('\r\n').join('\n').split("\ntest('")[0];
const lab = { exports: {} };
new Function('require', 'module', '__dirname', `${head}\nmodule.exports = { world, clock, turn, until, at, OPENED, sqlite: test === nodeTest };`)(require, lab, __dirname);
const { world, clock, turn, until, at, OPENED } = lab.exports;
const test = lab.exports.sqlite ? nodeTest : nodeTest.skip;

const ADMIN_DIR = path.join(__dirname, '..', '..', 'frontend', 'admin');
const read = (name) => fs.readFileSync(path.join(ADMIN_DIR, name), 'utf8');
const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/ +/g, ' ').replace(/ ([.,:])/g, '$1').trim();
const count = (text, part) => text.split(part).length - 1;
const HELP = { steps: [{ text: 'Ask IT to look at the database.' }] };
const LIST = '<div class="mt-do"><div class="mt-next"><ol class="inc-steps">';
const BOX = '<div class="mt-go mt-walk" tabindex="-1" role="group" aria-label="Your next step">';
const KNOWN = '</div><div class="mt-known">';
const urlOf = (w, route) => `/api/admin/maintenance/guide/${w.id}/${route}`;

// The fault panel of the Maintenance page with the incident of a world in it, in Singapore at the time of that world.
// guide: false leaves maintenanceGuide.js out, which is the page as it was before the guide. calls: every request the
// page sent. next: what the next request of a method gets instead of the real answer: 'hang', 'fail', [status, body], a
// function, or 'late' for the real answer that only arrives with release(). click: a click on a button that is drawn,
// through the page's own handler, after the button took the focus. pass: moves the clock and runs the timers that are due
async function page(w, { guide = true } = {}) {
    const p = { skew: 0, calls: [], next: { GET: [], POST: [] }, notes: [], focused: [], shown: [], moved: [], drift: 0, timers: [], held: [], made: 0 };
    const doc = { body: { dataset: {} }, addEventListener() {}, createElement: () => part('new'), getElementById: (id) => parts[id] || null,
        querySelector: (selector) => (selector === '.mt-walk-note' ? (parts['mt-f-body'].innerHTML.includes('<p class="mt-walk-note"') ? { scrollIntoView(how) { p.shown.push(['note', { ...how }]); } } : null)
            : selector === '.mt-walk' && parts['mt-f-body'].innerHTML.includes(BOX) ? { home: parts['mt-f-body'], dataset: {}, focus(how) { p.focused.push({ ...how }); doc.activeElement = this; },
            querySelectorAll: (name) => parts['mt-f-body'].innerHTML.split(BOX)[1].split(`<div class="${name.slice(1)}">`).slice(1).map((row, i) => ({ scrollIntoView(how) { p.shown.push([i, { ...how }]); } })) } : null) };
    doc.activeElement = doc.body;
    const button = (tag, home) => ({ home, dataset: Object.fromEntries([...tag.matchAll(/ data-([a-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])), focus() { if (!tag.includes(' disabled')) doc.activeElement = this; } });
    const find = (home, act) => { const tag = (home.innerHTML.match(new RegExp('<button[^>]* data-act="' + act + '"[^>]*>')) || [])[0]; return tag ? button(tag, home) : null; };
    // an element keeps its HTML as text. Writing it takes the focus away from what was inside, as a browser does
    function part(id) {
        let html = '';
        const el = { id, textContent: '', hidden: false, dataset: {}, style: {}, scrollTop: 0, offsetWidth: 0, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            contains: (other) => Boolean(other) && other.home === el, querySelectorAll: () => [], addEventListener() {}, setAttribute() {},
            querySelector: (selector) => (selector.startsWith('[data-act="') ? find(el, selector.split('"')[1]) : null) };
        Object.defineProperty(el, 'innerHTML', { get: () => html, set(value) { if (doc.activeElement.home === el) doc.activeElement = doc.body; html = value; ctx.window.scrollY += p.drift; } });
        return el;
    }
    const parts = Object.fromEntries(['mt-fault', 'mt-f-tag', 'mt-f-title', 'mt-f-sub', 'mt-f-body', 'mt-f-foot', 'mt-f-say'].map((id) => [id, part(id)]));
    const answer = (status, body) => ({ status, ok: status === 200, json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return JSON.parse(JSON.stringify(body)); } });
    const card = async () => ({ success: true, incident: await w.store.get(w.id), help: HELP, fix: null, fixKind: null, ...await w.load() });
    const real = (method, url, body) => {
        const route = /^\/api\/admin\/maintenance\/guide\/(\d+)\/(checks|answer|recheck)$/.exec(url);
        if (method === 'POST' && route) return w.guide.press(route[2], route[1], JSON.parse(body)).then((out) => answer(out.status, out.body));
        if (method === 'GET' && url === `/api/admin/aiops/incidents/${w.id}`) return card().then((data) => answer(200, data));
        return Promise.resolve(answer(404, { success: false, error: 'not a route of this test' }));
    };
    const ctx = vm.createContext({
        console, clock: { get now() { return w.k.now; } }, performance: { now: () => w.k.now + p.skew }, uiIcon: () => '', window: { innerWidth: 1600, innerHeight: 900, scrollX: 0, scrollY: 0, scrollTo(x, y) { p.moved.push([x, y]); this.scrollY = y; } }, document: doc, AbortController,
        sessionStorage: { getItem: () => 'system_admin' }, localStorage: { getItem: () => null }, showNotification: (...said) => p.notes.push(said),
        maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
        MT_NODES: { kiosk: { name: 'Kiosk server', about: '' } }, mt: { failed: false, overview: { week: { from: new Date(w.k.now - 7 * 86400000).toISOString(), passed: 5 }, faults: [] }, health: [], localMode: null },
        setTimeout: (run, ms) => { p.timers.push({ id: ++p.made, run, due: w.k.now + ms, ms }); return p.made; },
        clearTimeout: (id) => { p.timers = p.timers.filter((timer) => timer.id !== id); },
        fetch: (url, options = {}) => {
            const call = { url, method: options.method || 'GET', headers: options.headers, body: options.body, signal: options.signal, cache: options.cache };
            p.calls.push(call);
            const how = p.next[call.method].shift();
            if (how === 'hang') return new Promise(() => {});
            if (how === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
            if (Array.isArray(how)) return Promise.resolve(answer(...how));
            if (typeof how === 'function') return how();
            const made = real(call.method, url, options.body);
            return how === 'late' ? new Promise((resolve) => { p.held.push(() => resolve(made)); }) : made;
        }
    });
    const run = (code) => vm.runInContext(code, ctx);
    run('Date = class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } };');
    run(read('js/analysis.js').slice(read('js/analysis.js').indexOf('function escapeHtml')).split('\n}')[0] + '\n} escapeHtmlSafe = escapeHtml;');
    for (const name of ['incidents', 'maintenanceVerdict', 'maintenanceImpact', 'maintenanceInvestigation', ...(guide ? ['maintenanceGuide'] : []), 'maintenanceIncidents']) vm.runInContext(read(`js/${name}.js`), ctx, { filename: `${name}.js` });
    // the part of the page's repaint that draws the fault panel
    run("incidentsStatus = {}; mtIncidentsRepaint = () => miFaultView(document.getElementById('mt-fault'));");
    Object.assign(p, {
        ctx, run, mt: ctx.mt, doc, body: () => parts['mt-f-body'].innerHTML, text: () => words(parts['mt-f-body'].innerHTML), paint: () => run('mtIncidentsRepaint()'),
        acts: () => [...parts['mt-f-body'].innerHTML.matchAll(/<button[^>]* data-act="(guide-[^"]*)"/g)].map((m) => m[1]),
        posts: () => p.calls.filter((call) => call.method === 'POST'), gets: () => p.calls.filter((call) => call.method === 'GET').length,
        said: () => parts['mt-f-say'].textContent, shell: () => parts['mt-fault'].innerHTML,
        stores: () => JSON.parse(run('JSON.stringify([incidentsDetail.get(id).data.guide, mi.seen.get(id).guide])')),
        stale: (dataset) => run('miAct')({ target: { closest: () => ({ dataset }) } }),
        rest: () => until(() => !p.body().includes('aria-disabled="true"')),
        release: async () => { p.held.splice(0).forEach((go) => go()); for (let i = 0; i < 20; i++) await turn(); await p.rest(); },
        click(act) {
            const hit = find(parts['mt-f-body'], act);
            assert.ok(hit, `${act} is not drawn: ${p.acts()}`);
            doc.activeElement = hit;
            run('miAct')({ target: { closest: () => hit } });
        },
        async press(act) { p.click(act); await p.rest(); },
        // after the quiet time that follows an answer
        async go(act) { await p.pass(600); await p.press(act); },
        async pass(ms) {
            w.k.now += ms;
            for (const timer of p.timers.filter((one) => one.due <= w.k.now)) { ctx.clearTimeout(timer.id); timer.run(); }
            for (let i = 0; i < 20; i++) await turn();
        },
        async open() {
            Object.assign(ctx, { card: JSON.parse(JSON.stringify(await card())), id: String(w.id) });
            run('incidentsList = []; incidentsLoadedAt = Date.now(); incidentsSelected = id; incidentsDetail.set(id, { data: card }); mi.faultId = id; mtIncidentsRepaint();');
            return p;
        }
    });
    return p.open();
}
const zone = process.env.TZ;
nodeTest.before(() => { process.env.TZ = 'Asia/Singapore'; });
nodeTest.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

const has = (text, ...list) => list.forEach((piece) => assert.ok(text.includes(piece), `"${piece}" is missing in: ${text}`));
const hasNot = (text, ...list) => list.forEach((piece) => assert.ok(!text.includes(piece), `"${piece}" stands in: ${text}`));
const reopen = async (w) => { for (const [type, detail, min] of [['resolved', { auto: true }, 17], ['reopened', null, 20]]) await w.store.addEvent(w.id, type, detail, new Date(at(min)).toISOString()); };
const NO_ANSWER = 'No answer from the server. It is not certain that this step was saved.';
const PRESSING = 'Another step for this incident is still being worked on or saved. The buttons come back when it has ended.';
const BACKUP = ['guide-answer-backup-yes', 'guide-answer-backup-no', 'guide-answer-backup-not-found-out', 'guide-recheck'];
const DISK = ['guide-answer-disk-mysql', 'guide-answer-disk-other', 'guide-answer-disk-nothing', 'guide-answer-disk-not-checked', 'guide-recheck'];

test('the guide takes the place of the list and of the flagged line, and a panel without a guide keeps both', async () => {
    const w = await world();
    const [old, p] = [await page(w, { guide: false }), await page(w)];
    has(old.body(), LIST);
    has(old.body(), '<h4>What was found</h4><div class="mt-flag">');
    hasNot(old.body(), 'mt-walk');
    has(p.body(), '<div class="mt-todo">' + BOX + '<p class="mt-go-k">Your next step</p>', KNOWN + '<h4>Found so far</h4>');
    hasNot(p.body(), LIST, 'mt-flag');
    assert.equal(count(p.body(), 'Your next step</p>'), 1, 'one next step, not two');
    // the facts beside it and the folded checks are not in the box that takes the focus
    assert.ok(p.body().indexOf('<details class="mt-proc mt-all">') > p.body().indexOf(KNOWN));
    assert.deepEqual([p.body().endsWith('proves no cause.</p></div></details>'), p.acts()], [true, ['guide-checks']]);
    const grey = (words) => `<p class="mt-soft mt-gap">${words}</p>`;
    const drawn = [[null, ''], [undefined, ''], [{ v: 1, refused: 'error' }, grey('The step by step help is not available for this incident right now.')],
        [{ ...p.ctx.card.guide, v: 2 }, grey('The steps of this incident were saved by a newer version of the kiosk than this page knows, so they are not shown. Reload the page.')]];
    for (const [guide, line] of drawn) {
        p.ctx.card.guide = guide;
        p.paint();
        assert.equal(p.body(), old.body().split(KNOWN).join(line + KNOWN));
    }
    // an incident of the list whose detail is not loaded yet is drawn without the guide, and a click there sends nothing
    p.run('incidentsList = [miRowOf(mi.seen.get(id))]; incidentsDetail.delete(id); mi.seen.delete(id); mtIncidentsRepaint()');
    p.stale({ act: 'guide-checks' });
    hasNot(p.body(), 'mt-walk', LIST);
    has(p.body(), '<p class="mt-go-why">Reading the incident.</p>');
    // a click on another button of the panel still goes to the page's own handler, with and without the guide
    for (const one of [old, p]) one.stale({ act: 'hide-fault' });
    assert.deepEqual([old.run('mi.faultId'), p.run('mi.faultId'), p.calls.length], [null, null, 0]);
});

test('a press sends one request with the opening on the page, and its answer takes the place of the guide in both stores', async () => {
    const w = await world(), p = await page(w);
    p.click('guide-checks');
    assert.deepEqual(p.posts().map((call) => [call.url, call.method, call.cache, { ...call.headers }, call.body]), [[urlOf(w, 'checks'), 'POST', 'no-store', { 'Content-Type': 'application/json' }, JSON.stringify({ opening: OPENED })]]);
    has(p.body(), 'data-act="guide-checks" aria-disabled="true">Checking</button>');
    hasNot(p.body(), ' disabled');
    await p.rest();
    const saved = JSON.parse(JSON.stringify((await w.load()).guide));
    assert.deepEqual([saved.summary.steps.length, p.stores()], [1, [saved, saved]]);
    has(p.text(), 'The records do not explain it.', 'Nothing recorded: Archive (2:09 pm to 2:22 pm)', 'Your next step Look at what uses the disk on the server PC Press Ctrl + Shift + Esc');
    assert.deepEqual(p.acts(), DISK);
    await p.go('guide-answer-disk-nothing');
    await p.pass(600);
    // the incident file path keeps an incident in the second store only, and the panel is drawn from there
    p.run('incidentsDetail.delete(id)');
    await p.press('guide-recheck');
    assert.deepEqual(p.posts().slice(1).map((call) => [call.url, JSON.parse(call.body)]), [[urlOf(w, 'answer'), { opening: OPENED, key: 'disk', answer: 'nothing' }], [urlOf(w, 'recheck'), { opening: OPENED }]]);
    assert.deepEqual((await w.steps()).map((step) => step.detail.did), ['start', 'answer', 'recheck']);
    assert.deepEqual(JSON.parse(p.run('JSON.stringify(mi.seen.get(id).guide)')), JSON.parse(JSON.stringify((await w.load()).guide)));
    has(p.text(), 'The same: The database was slow when this help last checked it, at 2:22 pm: 1,240 ms', 'Staff said that nothing stood out in the use of the disk when they looked.', 'Your next step Ask IT: was a backup');
    assert.equal(p.gets(), 0);
});

test('a line for screen readers is in the head of the panel from the start, and says the next step after a press', async () => {
    const w = await world(), p = await page(w);
    // it is made once with the panel, because a reader may not hear a line that comes in together with its words
    p.run('miShell()');
    assert.equal(count(p.shell(), '<p class="ui-sr-only" id="mt-f-say" role="status"></p>'), 1);
    p.paint();
    assert.equal(p.said(), '', 'a paint alone says nothing');
    p.next.POST.push('late');
    p.click('guide-checks');
    assert.equal(p.said(), '');
    await p.release();
    assert.match(p.said(), /^Next step: Look at what uses the disk on the server PC\. Press Ctrl \+ Shift \+ Esc on the server PC/);
    p.next.POST.push('late');
    await p.pass(600);
    p.click('guide-answer-disk-nothing');
    assert.equal(p.said(), '', 'emptied while a press is out, so the same sentence is said a second time too');
    await p.release();
    assert.match(p.said(), /^Next step: Ask IT: was a backup or other work on the database planned around 2:14 pm\? A backup reads/);
    // nothing in it is HTML, and no other line of the panel says it a second time
    assert.equal(count(p.body(), 'role="status"'), 0);
});

test('the way to the incident file opens it from the last step, also when no step can be saved', async () => {
    const w = await world(), p = await page(w);
    await p.press('guide-checks');
    for (const act of ['guide-answer-disk-nothing', 'guide-answer-backup-no', 'guide-answer-restart-not-done']) await p.go(act);
    has(p.text(), 'Your next step Hand it to IT It is still slow, and this help has nothing more to try. Open the incident file and give it to IT. Open the incident file Check the database again');
    const FILE = '<button type="button" class="mt-btn is-main" data-act="file">Open the incident file</button>';
    assert.equal(count(p.body(), FILE), 1);
    // the guide leaves that button to the page, which has the same act under the panel
    assert.equal(p.run("maintenanceGuide.press(id, { dataset: { act: 'file' } })"), false);
    p.ctx.card.guide = { ...p.ctx.card.guide, stepsLeft: 0 };
    p.paint();
    assert.deepEqual([count(p.body(), FILE), p.acts()], [1, []]);
});

test('no second request goes out while one is on its way, right after an answer, or for a button that is not offered now', async () => {
    const w = await world(), p = await page(w);
    p.next.POST.push('late');
    p.click('guide-checks');
    p.click('guide-checks');
    p.stale({ act: 'guide-recheck' });
    // The guide of another incident says that the page is busy, and none of its buttons says Checking. A load in the
    // middle of the press says pressing, which is the lock of this very press: the button stays as it is
    const whole = "(() => { const { next, found, all, note } = maintenanceGuide.parts('2', mi.seen.get(id)); return next + found + all + note; })()", other = p.run(whole);
    p.run('mi.seen.get(id).guide.pressing = true; mtIncidentsRepaint()');
    assert.deepEqual([p.posts().length, count(other, 'A step for another incident is still being worked on.'), count(other, ' aria-disabled="true">'), count(other, '>Checking<'), count(p.body(), 'aria-disabled="true">Checking</button>'), p.text().includes(PRESSING), p.run(whole).includes(PRESSING)], [1, 1, 1, 0, 1, false, true]);
    await p.release();
    // the second click of a double click lands on the question that came with the answer, and an answer is final
    p.click('guide-answer-disk-mysql');
    await p.pass(599);
    p.click('guide-answer-disk-mysql');
    assert.equal(p.posts().length, 1);
    await p.pass(1);
    await p.press('guide-answer-disk-nothing');
    assert.equal(p.posts().length, 2);
    // a clock that is set back right after an answer does not lock the buttons
    w.k.now -= 3600000;
    p.skew += 3600600;
    // buttons of an older paint: the first press, a question that was answered, and one that is not asked yet
    for (const dataset of [{ act: 'guide-checks' }, { act: 'guide-answer-disk-nothing', key: 'disk', answer: 'nothing' }, { act: 'guide-answer-restart-done', key: 'restart', answer: 'done' }, { act: 'guide-answer-backup-x"', key: 'backup', answer: 'x"' }]) p.stale(dataset);
    assert.equal(p.posts().length, 2);
    w.k.now += 3600000;
    p.skew -= 3600000;
    const guide = p.ctx.card.guide, offered = p.acts();
    assert.deepEqual(offered, BACKUP);
    const held = [[{ pressing: true }, PRESSING, []], [{ stepsLeft: 0 }, 'No more steps can be saved for this incident.', []],
        [{ readingAt: w.k.now + 1000, waitMs: 1000 }, 'The last check of this help gave no usable answer. The next one can start at 2:22 pm.', offered.filter((act) => act !== 'guide-recheck')]];
    for (const [change, sentence, left] of held) {
        p.ctx.card.guide = { ...guide, ...change };
        p.paint();
        assert.deepEqual(p.acts(), left, sentence);
        has(p.text(), sentence);
        p.stale({ act: 'guide-recheck' });
        if (!left.length) p.stale({ act: 'guide-answer-backup-yes', key: 'backup', answer: 'yes' });
        assert.equal(p.posts().length, 2, sentence);
    }
    // the wait ends with the next paint after its time, also when the clock of this PC was set back or the server has another time
    await p.pass(999);
    p.paint();
    assert.equal(p.acts().includes('guide-recheck'), false);
    w.k.now -= 3600000;
    p.skew += 3600001;
    p.paint();
    assert.deepEqual(p.acts(), offered);
    p.ctx.card.guide = guide;
    for (const mode of ['down', 'mixed', 'partial', 'back', null]) {
        p.mt.localMode = mode;
        p.paint();
        assert.deepEqual(p.acts(), mode === 'down' ? [] : offered, String(mode));
        assert.equal(p.text().includes('The database does not answer right now, so no step can be saved.'), mode === 'down');
        if (mode === 'down') p.stale({ act: 'guide-recheck' });
    }
    // the server went silent after that, so nobody knows how the database is
    Object.assign(p.mt, { localMode: 'down', silent: true });
    p.paint();
    assert.deepEqual([p.acts(), p.text().includes('The page has no new answer from the server, so no step can be saved.'), p.text().includes('The database does not answer')], [[], true, false]);
    Object.assign(p.mt, { localMode: null, silent: false });
    p.paint();
    assert.equal(p.posts().length, 2);
    await p.press('guide-recheck');
    assert.equal(p.posts().length, 3);
});

test('a step that was not saved for sure stays on the page with its results, until it is saved after all or the next press was done', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const w = await world(), tick = clock(t, w), p = await page(w);
    w.how.save = ['fail'];
    await p.press('guide-checks');
    const box = '<div class="mt-walk-unsaved"><p><b>Not saved, so the incident file will not show this. Try again.</b> Started the checks at 2:22 pm.</p>';
    has(p.body(), box);
    has(p.text(), 'Try again. Started the checks at 2:22 pm. The check at 2:22 pm: 1,240 ms.', 'Nothing recorded Archive:');
    // the line for screen readers says that too
    assert.match(p.said(), /^Not saved, so the incident file will not show this\. Try again\. Next step: Let the app look/);
    assert.deepEqual([p.acts(), (await w.steps()).length], [['guide-checks'], 0]);
    p.paint();
    has(p.body(), box);
    await p.go('guide-checks');
    assert.deepEqual([p.body().includes('mt-walk-unsaved'), (await w.steps()).length], [false, 1]);
    // the database gives no answer to the save in 5 seconds: the buttons go, and the page looks again every 5 seconds
    await p.pass(600);
    w.how.save = [6000];
    p.click('guide-recheck');
    await until(() => w.calls.save === 3);
    await tick(5000);
    await p.rest();
    p.paint();
    has(p.body(), '<div class="mt-walk-unsaved"><p><b>It is not certain that this was saved.</b> Checked the database again at 2:22 pm.</p>', PRESSING);
    assert.deepEqual([p.acts(), p.gets(), p.timers.map((timer) => timer.ms)], [[], 0, [5000]]);
    await p.pass(4999);
    assert.equal(p.gets(), 0);
    await p.pass(1);
    assert.deepEqual([p.gets(), p.acts(), p.timers.map((timer) => timer.ms)], [1, [], [5000]]);
    has(p.body(), 'mt-walk-unsaved');
    // the save arrives: the step is among the saved ones, so the copy goes and the buttons come back
    await tick(1000);
    await p.pass(5000);
    assert.deepEqual([p.gets(), p.acts(), p.timers.length, (await w.steps()).length], [2, DISK, 0, 2]);
    hasNot(p.body(), 'mt-walk-unsaved', PRESSING);
    // a step that is too large for the store
    const guide = p.stores()[0];
    p.next.POST.push([200, { success: true, saved: 'too-big', step: guide.summary.steps[1], guide: { ...guide, summary: { ...guide.summary, steps: guide.summary.steps.slice(0, 1) } } }]);
    await p.press('guide-recheck');
    has(p.body(), '<b>Not saved, because the step is too large. Tell the team.</b> Checked the database again at 2:22 pm.');
    // a guide that is gone, while the step and the guide of the last press are still kept
    assert.equal(p.run('mi.seen.get(id).guide = null; mtIncidentsRepaint(); document.getElementById("mt-f-body").innerHTML.includes("mt-walk")'), false);
    // the results of one opening are not shown under the next one
    await reopen(w);
    p.run('loadIncidentDetail(id)');
    await p.pass(0);
    assert.equal(p.stores()[0].opening, at(20));
    hasNot(p.body(), 'mt-walk-unsaved');
});

test('a press that the server refused says why, and the page shows the state that came with the refusal', async (t) => {
    const w = await world(), tick = clock(t, w), p = await page(w);
    const note = () => (p.body().match(/<p class="mt-walk-note">([^<]*)<\/p>/) || [])[1];
    await p.press('guide-checks');
    // another admin answered the question first
    await w.press('answer', { key: 'disk', answer: 'mysql' });
    await p.go('guide-answer-disk-nothing');
    assert.deepEqual([note(), p.said()], Array(2).fill('This question was already answered. The saved answer is shown.'));
    assert.deepEqual(p.shown.pop(), ['note', { block: 'nearest' }]);
    has(p.text(), 'Staff said that MySQL (mysqld) used the disk most when they looked.', 'Your next step Ask IT: was a backup');
    assert.deepEqual(p.stores()[0], JSON.parse(JSON.stringify((await w.load()).guide)));
    // the next press takes the sentence away. The saved steps cannot be read: nothing changes on the page
    w.how.get = ['fail'];
    const shown = p.acts();
    await p.go('guide-recheck');
    assert.deepEqual([note(), p.acts(), p.gets(), count(p.body(), 'role="status"')], ['The saved steps could not be read, so nothing was done and nothing was saved. Try again.', shown, 0, 0]);
    // a press of another admin is still out: the page looks again by itself until that press has ended, but not in the middle of a press of its own
    w.how.check = [8000];
    const other = w.press('recheck');
    await until(() => w.calls.check === 2);
    await p.go('guide-recheck');
    assert.deepEqual([note(), p.acts(), p.timers.map((timer) => timer.ms)], ['Another check for this incident is still running. Wait until it has finished.', shown, [5000]]);
    p.next.POST.push('late');
    await p.pass(600);
    p.click('guide-recheck');
    await p.pass(4400);
    await p.release();
    await tick(5000);
    await p.pass(0);
    assert.deepEqual([p.gets(), p.acts(), note()], [1, [], 'Another check for this incident is still running. Wait until it has finished.']);
    has(p.text(), PRESSING);
    await tick(4000);
    await other;
    await tick(1000);
    await p.pass(0);
    assert.deepEqual([p.gets(), p.acts(), note(), p.timers.length], [2, shown, undefined, 0]);
    hasNot(p.text(), PRESSING);
    // a refusal is worded by the page from its code, and a reading that is out for another incident ends with the next load
    for (const [status, code, sentence] of [[500, 'failed', 'The step could not be done. Nothing was saved. Try again.'], [409, 'nothing-new', 'Looked again: every check came out the same as before, so nothing new was saved.']]) {
        p.next.POST.push([status, { success: false, code, error: '<img src=x onerror=alert(1)>', ...(status === 409 && { guide: p.stores()[0] }) }]);
        await p.go('guide-recheck');
        assert.deepEqual([note(), p.acts()], [sentence, shown]);
    }
    p.next.POST.push([409, { success: false, code: 'wait', error: 'x', retryAt: null, guide: p.stores()[0] }]);
    await p.go('guide-recheck');
    assert.deepEqual([note(), p.timers.map((timer) => timer.ms)], ['Another check of the database is still running.', [5000]]);
    await p.pass(5000);
    assert.deepEqual([note(), p.gets(), p.timers.length], [undefined, 3, 0]);
    // the page was behind: a check of the database failed meanwhile. The sentence stands once, where the button was
    w.ms = null;
    await w.press('recheck');
    await p.go('guide-recheck');
    assert.deepEqual([count(p.text(), 'The last check of this help gave no usable answer. The next one can start at 2:23 pm.'), note(), p.acts()], [1, undefined, []]);
    // the incident opened again after the page was loaded
    await reopen(w);
    await p.pass(60000);
    p.paint();
    await p.press('guide-recheck');
    assert.deepEqual([note(), p.stores()[1].opening, p.acts()], ['This incident opened again after the page was loaded. The page shows the new state now.', at(20), ['guide-checks']]);
    w.ms = 1240;
    await p.pass(600);
    p.click('guide-checks');
    assert.equal(JSON.parse(p.posts().pop().body).opening, at(20));
    await p.rest();
    // it was marked as a false alarm meanwhile: the guide goes, the sentence stays, and the list of the playbook is back
    await w.store.update(w.id, { verdict: 'false-alarm', status: 'resolved' });
    await p.go('guide-recheck');
    has(p.body(), LIST, '</div><p class="mt-walk-note">This incident has no step by step help, because it was marked as a false alarm.</p>' + KNOWN);
    hasNot(p.body(), BOX);
    assert.deepEqual(p.stores(), [null, null]);
});

test('an answer without a code: a refusal before the press is a notification, and no usable answer in 18 seconds is said in the guide', async () => {
    const w = await world(), p = await page(w);
    await p.press('guide-checks');
    const [body, steps] = [p.body(), (await w.steps()).length];
    const limit = 'Too many checks from this address. Wait a minute and try again.';
    for (const [status, sent, said] of [[429, { error: limit }, [[limit, 'error']]], [401, { error: 'Authentication required' }, []], [400, { error: 'The server could not read what was sent.' }, [['The server could not read what was sent.', 'error']]],
        [404, undefined, [['The server refused the request (404).', 'error']]], [413, { error: { text: 'too large' } }, [['The server refused the request (413).', 'error']]]]) {
        p.notes.length = 0;
        p.next.POST.push([status, sent]);
        await p.go('guide-recheck');
        assert.deepEqual([p.notes, p.body(), p.gets()], [said, body, 0], String(status));
    }
    p.notes.length = 0;
    // the request fails, the server answers without a code, or its answer has no guide: the incident is loaded again
    for (const [i, how] of ['fail', [502, undefined], [200, { success: true, saved: 'yes' }]].entries()) {
        p.next.POST.push(how);
        await p.go('guide-recheck');
        has(p.body(), `Check the database again</button></div><p class="mt-walk-note">${NO_ANSWER}</p>`);
        assert.deepEqual([p.gets(), p.acts(), p.notes, p.said()], [i + 1, DISK, [], NO_ANSWER]);
    }
    // no answer at all: the press ends after 18 seconds, and what comes later is not used
    let land = null;
    p.next.POST.push('hang', () => new Promise((resolve) => { land = resolve; }));
    await p.pass(600);
    p.click('guide-recheck');
    hasNot(p.body(), NO_ANSWER);
    await p.pass(17999);
    has(p.body(), 'aria-disabled="true">Checking</button>');
    assert.equal(p.posts().pop().signal.aborted, false);
    await p.pass(1);
    has(p.body(), NO_ANSWER);
    assert.deepEqual([p.posts().pop().signal.aborted, p.gets(), p.acts(), p.timers.length], [true, 4, DISK, 0]);
    await p.pass(600);
    p.click('guide-recheck');
    await p.pass(18000);
    const guide = p.stores()[0];
    land({ status: 200, json: async () => ({ success: true, saved: 'no', step: guide.summary.steps[0], guide }) });
    await p.pass(0);
    hasNot(p.body(), 'mt-walk-unsaved');
    assert.equal((await w.steps()).length, steps);
});

test('a load of the incident that was asked before the answer of a press and arrives after it does not bring the older guide back', async () => {
    const w = await world(), p = await page(w);
    p.next.GET.push('late');
    p.run('loadIncidentDetail(id)');
    await p.pass(0);
    await p.press('guide-checks');
    await p.release();
    assert.deepEqual([p.stores()[0].summary.steps.length, p.stores()[0].stepsLeft, p.acts()], [1, 39, DISK]);
    has(p.text(), 'Nothing recorded: Archive');
    // nor in part 7 of the incident file, which is drawn from the same guide
    const older = { opening: OPENED, stepsLeft: 40, v: 1, refused: 'error' };
    has(words(p.run(`maintenanceGuide.file(id, { guide: ${JSON.stringify(older)} })`)), 'Started the checks', 'The cause was not confirmed.');
    // a load that was asked after it is taken as it is
    await w.press('answer', { key: 'disk', answer: 'nothing' });
    p.run('loadIncidentDetail(id)');
    await p.pass(0);
    assert.deepEqual([p.stores()[0].summary.steps.length, p.acts()], [2, BACKUP]);
    // a guide of the opening before is older too
    p.next.GET.push('late');
    p.run('loadIncidentDetail(id)');
    await p.pass(0);
    await reopen(w);
    await p.go('guide-recheck');
    await p.release();
    assert.deepEqual([p.stores()[0].opening, p.acts()], [at(20), ['guide-checks']]);
});

test('the reader keeps the place: the pressed button holds the focus while it is out, and the guide takes it when the button is gone', async () => {
    const w = await world(), p = await page(w);
    // a narrow window is moved by the browser when the panel grows: the paint of a press puts it back
    p.drift = 22;
    p.click('guide-checks');
    assert.deepEqual([p.doc.activeElement.dataset.act, p.shown, p.moved, p.ctx.window.scrollY], ['guide-checks', [], [[0, 0]], 0]);
    await p.rest();
    p.drift = 0;
    // the paint of the answer does not: it brings the buttons of the next step into view by the shortest way
    assert.deepEqual([p.focused, p.shown, p.doc.activeElement.home.id, p.ctx.window.scrollY > 0], [[{ preventScroll: true }], [[0, { block: 'nearest' }]], 'mt-f-body', true]);
    // a button that is still there after the answer keeps the focus itself
    await p.go('guide-recheck');
    assert.deepEqual([p.doc.activeElement.dataset.act, p.focused.length, p.shown.length], ['guide-recheck', 1, 2]);
    // a reader who went elsewhere while the press was out is left there
    await p.pass(600);
    p.next.POST.push('late');
    p.click('guide-answer-disk-nothing');
    p.doc.activeElement = p.doc.body;
    await p.release();
    assert.deepEqual([p.doc.activeElement === p.doc.body, p.focused.length, p.shown.length, p.moved.length, p.acts()], [true, 1, 2, 1, BACKUP]);
    // "Start the checks" is gone with its answer too when "Try these again" stands further down: that is another button
    const other = await world({ how: { visitor_archives: 'fail' } }), q = await page(other);
    await q.go('guide-checks');
    assert.deepEqual([q.acts().includes('guide-checks'), q.doc.activeElement.dataset.act, q.focused], [true, undefined, [{ preventScroll: true }]]);
    // and it keeps the focus itself when it is the one that was pressed
    await q.go('guide-checks');
    assert.deepEqual([q.acts().includes('guide-checks'), q.doc.activeElement.dataset.act], [true, 'guide-checks']);
    // a number that is no date is written as a time that is not recorded
    p.ctx.card.guide = { ...p.ctx.card.guide, readingAt: 1e20, waitMs: 60000 };
    p.paint();
    has(p.text(), 'The last check of this help gave no usable answer. The next one can start at a time that is not recorded.');
});

// The page with the list route of the incidents as well, which it loads again every 30 seconds. loads: how often it asked for the incident itself
async function openPage(w) {
    const p = await page(w), { fetch } = p.ctx, { getElementById } = p.doc;
    p.doc.getElementById = (id) => (id === 'maintenance-page' ? { classList: { contains: () => true } } : getElementById(id));
    const ok = (body) => ({ status: 200, ok: true, json: async () => JSON.parse(JSON.stringify(body)) });
    const row = async () => { const incident = await w.store.get(w.id); return { ...incident, ...w.guide.inList(incident) }; };
    p.ctx.fetch = async (url, options) => (url === '/api/admin/aiops/status' ? ok({ success: true, status: {} }) : url.startsWith('/api/admin/aiops/incidents?') ? ok({ success: true, incidents: [await row()] }) : fetch(url, options));
    p.run('renderIncidents = () => mtIncidentsRepaint(); renderIncidentsBadge = () => {}; incidentsAfterDetail = () => {};');
    p.list = async (times = 1) => { for (let i = 0; i < times; i++) { p.run('loadIncidents(true)'); await p.pass(30000); } };
    p.loads = async (work) => { const before = p.gets(); await work(); return p.gets() - before; };
    p.round = (ms) => w.k.rounds.push({ at: new Date(w.k.now).toISOString(), results: [{ key: 'database', status: 'ok', latencyMs: ms }] });
    await p.list();
    return p;
}

test('a page that stays open follows the regular checks, and loads the incident once for each change', async () => {
    const w = await world(), p = await openPage(w), q = await openPage(w);
    for (const act of ['guide-checks', 'guide-answer-disk-nothing', 'guide-answer-backup-no']) await p.go(act);
    has(p.text(), 'Your next step Last step: restart MySQL in a quiet moment');
    await Promise.all([p.list(2), q.list(2)]);
    assert.equal(await p.loads(() => p.list(10)), 0, 'nothing changed');
    p.round(12);
    assert.deepEqual([await p.loads(() => p.list(10)), await q.loads(() => q.list(10))], [1, 1], 'both open pages');
    // the page of the second admin is loaded 5 minutes later here, and the regular check still counts
    for (const one of [p, q]) has(one.text(), 'was under the alarm line again (12 ms). Check the database again');
    hasNot(p.text(), 'This is the last step');
    p.round(12);
    assert.equal(await p.loads(() => p.list(10)), 0, 'the same once more');
    // it goes back and forth: one load for each change, and none in between
    for (const ms of [1240, 12, 1240]) { p.round(ms); assert.equal(await p.loads(() => p.list(4)), 1, String(ms)); }
    // a new reading that is slow, and then a regular check that is quick: the step before is not left on the page
    p.round(12);
    await p.list(2);
    await p.go('guide-recheck');
    has(p.text(), 'Your next step Last step: restart MySQL in a quiet moment');
    p.round(12);
    await p.pass(16000);
    p.round(12);
    await p.list(2);
    has(p.text(), 'was under the alarm line again (12 ms). Check the database again');
    // the admin server starts again: the page brings the steps back by itself, and follows the next check
    w.guide = w.make();
    await p.list(3);
    p.round(1240);
    await p.list(2);
    p.round(12);
    assert.equal(await p.loads(() => p.list(4)), 1);
    // it closes while the box is open: one load for that, and none for the checks after it
    await w.store.update(w.id, { status: 'resolved', resolved_at: new Date(w.k.now).toISOString() });
    assert.equal(await p.loads(() => p.list(2)), 1);
    for (const ms of [1240, 12]) { p.round(ms); assert.equal(await p.loads(() => p.list(4)), 0, 'closed'); }
    // a closed one still says how it ended, above what the help has left
    assert.ok(p.body().indexOf('How it ended</p>') > 0 && p.body().indexOf('How it ended</p>') < p.body().indexOf('mt-walk'));
});

test('a fix of an incident keeps its block when the incident has the step by step help as well', async () => {
    const w = await world(), p = await page(w);
    p.ctx.card.fix = { label: 'The fix', status: { state: 'offer' } };
    p.paint();
    assert.ok(p.body().indexOf('<p class="mt-go-q">The fix</p>') > 0 && p.body().indexOf('<p class="mt-go-q">The fix</p>') < p.body().indexOf(BOX));
});

test('the panel keeps the whole help while it has begun, also when one check does not find the fault', async () => {
    const w = await world(), p = await openPage(w), said = () => [words(p.run('document.getElementById("mt-f-tag").innerHTML')), p.run('miMenu(incidentsList[0])'), p.body().includes('mt-known')], LEFT = ['Not found any more', 'amber', true];
    const look = (more) => { p.run('incidentsList = [{ ...incidentsList[0], look: "gone", ...' + JSON.stringify(more || {}) + ' }]; mi.moved = 0; mi.view = null;'); p.paint(); };
    look();
    assert.deepEqual(said(), ['Fault is over', '', false], 'nobody has begun it');
    const other = await openPage(await world());
    other.next.POST.push('fail');
    await other.go('guide-checks');
    assert.equal(other.run('maintenanceGuide.begun(id, miData(id))'), true, 'a press without a clear answer');
    // the first press is out: what it brings, or why it was refused, has its place
    p.next.POST.push('late');
    p.run('incidentsList = [{ ...incidentsList[0], look: "found" }]');
    p.paint();
    p.click('guide-checks');
    look();
    assert.deepEqual(said(), LEFT);
    await p.release();
    look();
    assert.deepEqual([said(), p.acts()], [LEFT, DISK]);
    look({ regularCheck: undefined });
    assert.deepEqual(said(), LEFT, 'the admin server started again, and the saved steps still tell');
    has(p.text(), 'The newest check did not find the fault any more.');
    hasNot(p.text(), 'Nothing to do', 'A person has to look at this one');
});

test('no incident is loaded for a regular check while the box is not open', async () => {
    const w = await world(), p = await openPage(w);
    await p.go('guide-checks');
    await p.list(2);
    p.run('miHideFault()');
    for (const ms of [12, 1240, 12]) { p.round(ms); assert.equal(await p.loads(() => p.list(4)), 0); }
    // it is loaded when the box is opened again
    assert.equal(await p.loads(async () => { p.run('miShowFault(id)'); await p.pass(0); }), 1);
    has(p.text(), 'was under the alarm line again (12 ms). Check the database again');
});

test('a restart that this help never offered is asked about in words that are right, and one that it offered as well', async () => {
    const w = await world(), p = await page(w), ASK = 'Your next step Was MySQL restarted by hand during this incident? If nobody did, press Not done.';
    for (const act of ['guide-checks', 'guide-answer-disk-nothing']) await p.go(act);
    await p.pass(60000);
    w.k.rounds.push({ at: new Date(w.k.now).toISOString(), results: [{ key: 'database', status: 'ok', latencyMs: 12 }] });
    await p.go('guide-answer-backup-no');
    has(p.text(), 'was under the alarm line again (12 ms). Check the database again');
    w.ms = 12;
    await p.go('guide-recheck');
    has(p.text(), ASK);
    hasNot(p.text(), 'last step of this help');
    await p.go('guide-answer-restart-not-done');
    has(p.text(), 'Staff said that MySQL was not restarted.', 'No step to take right now');
});

test('the page loads the guide above the incident panel, has a sentence for each audit row of a press, and colours no result as a fault', () => {
    const scripts = [...read('admin.html').matchAll(/<script src="\/admin\/js\/(maintenance[A-Za-z]*)\.js"><\/script>/g)].map((m) => m[1]);
    assert.deepEqual([scripts[scripts.indexOf('maintenanceIncidents') - 1], count(read('admin.html'), 'maintenanceGuide.js')], ['maintenanceGuide', 1]);
    const written = [...read('../../backend/features/maintenance/routes.js').matchAll(/AIOPS_INCIDENT_GUIDE_[A-Z]+/g)].map((m) => m[0]);
    assert.deepEqual([...new Set(written)].sort(), ['AIOPS_INCIDENT_GUIDE_ANSWER', 'AIOPS_INCIDENT_GUIDE_CHECKS', 'AIOPS_INCIDENT_GUIDE_RECHECK']);
    const sentences = Object.fromEntries([...read('js/audit.js').matchAll(/^ {4}(AIOPS_INCIDENT_GUIDE_[A-Z]+): '([^']*)',$/gm)].map((m) => [m[1], m[2]]));
    assert.deepEqual(sentences, { AIOPS_INCIDENT_GUIDE_CHECKS: 'ran the record checks of the step by step help for incident {id}',
        AIOPS_INCIDENT_GUIDE_ANSWER: 'answered a question of the step by step help for incident {id}', AIOPS_INCIDENT_GUIDE_RECHECK: 'checked the database again for incident {id}' });
    const css = read('admin.css').split('\r\n').join('\n');
    const rules = css.split('\n').filter((line) => line.startsWith('.mt-walk'));
    for (const name of new Set(read('js/maintenanceGuide.js').match(/mt-walk[a-z-]*/g))) assert.ok(rules.some((line) => line.startsWith(`.${name} `) || line.startsWith(`.${name}:`)), name);
    has(rules.join('\n'), '.mt-walk-list li[data-v="lead"] .mt-inv-here { background: color-mix(in srgb, var(--wg-amber) 22%, transparent); }', '.mt-walk-list li[data-v="unknown"] .mt-inv-here { background: transparent; border: 1px dashed',
        '.mt-walk .mt-btn[aria-disabled="true"], .mt-known .mt-btn[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; }', '.mt-walk .mt-btns, .mt-walk-note { scroll-margin: 18px 0; }');
    hasNot(rules.join('\n'), '--wg-red', '--wg-green', 'data-v="clear"', 'data-v="said"');
    assert.ok(css.trimEnd().endsWith(rules[rules.length - 1] + '\n/* <Jun Kai end> */'), 'the rules of the guide close the block of the Maintenance page');
});
// <Jun Kai end>
