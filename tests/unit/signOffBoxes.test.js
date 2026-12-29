// Owner: Role 3, Jun Kai.
// The two past parts in the sheet of one sign off ("Known at ..." and "What happened after"): when the page asks for them, and
// what the sheet does until the answer is there, when it comes late, when it fails and when another sheet was opened meanwhile.
// Their words are in signOffPast.test.js. Run: npm run test:unit
process.env.TZ = 'Asia/Singapore';
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '../..');
const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend/admin/js', name + '.js'), 'utf8');
const T0 = Date.parse('2026-12-18T02:30:00Z'), MIN = 60000, DAY = 1440 * MIN, iso = (ms) => new Date(ms).toISOString();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function sheet() {
    const p = { asks: [], timers: [], clicks: [], active: null, rows: 0, say: { textContent: '' } }; // say: what a screen reader reads out
    // rows: how often the keyboard went back to the row of the list
    const body = { html: '', scrollTop: 0, get offsetWidth() { return dialog.open ? 500 : 0; }, get clientWidth() { return dialog.open ? 485 : 0; }, style: { setProperty(name, value) { this[name] = value; } }, writes: 0, contains: (el) => !!el && el.home === body, get innerHTML() { return body.html; }, set innerHTML(html) { body.html = html; body.writes += 1; if (body.contains(p.active)) p.active = null; },
        querySelector: (q) => { const key = /^\[data-rf="(.*)"\]$/.exec(q); return key && body.html.includes('data-rf="' + key[1] + '"') ? node(key[1]) : null; } };
    const node = (key) => { const el = { home: body, dataset: key ? { rf: key } : {}, focus(options) { p.active = el; p.focused = options; }, closest: (q) => (q === '[data-rf]' || q === '[data-rf="' + key + '"]' ? el : q === 'details' ? { open: p.unfolded } : null) }; return el; };
    const dialog = { open: false, classList: { remove() {} }, showModal() { dialog.open = true; }, addEventListener: (type, run) => { if (type === 'click') p.clicks.push(run); } };
    const list = { addEventListener() {}, querySelectorAll: () => [] };
    const ctx = vm.createContext({
        console, AbortController, CSS: { escape: String }, setInterval() {}, clearTimeout: (id) => { p.timers[id - 1] = null; }, setTimeout: (run, ms) => p.timers.push({ run, ms }),
        document: { get activeElement() { return p.active; }, visibilityState: 'visible', addEventListener() {}, getElementById: (id) => ({ 'mt-journey-say': p.say, 'mt-journey': dialog, 'mt-journey-in': body, 'mt-sign-list': list })[id] || null, querySelector: (q) => (q.startsWith('#mt-journey [data-rf=') ? body.querySelector(q.slice(12)) : q === '#mt-journey .rf-past' && body.html.includes('rf-past') ? (p.section = node()) : q.startsWith('#mt-sign-list [data-trace=') ? { focus() { p.rows += 1; } } : null) },
        incidentsFetch: (url, { signal }) => new Promise((resolve, reject) => { if (url.includes('/usual')) return; signal.addEventListener('abort', () => reject(new Error('stopped'))); p.asks.push({ url, ok: async (data) => { resolve(data); await settle(); }, no: async () => { reject(new Error('500')); await settle(); } }); }),
        window: {}, history: { replaceState() {} }, location: { pathname: '/admin', search: '', hash: '' }, sessionStorage: { getItem: () => 'admin' }, maintenanceTwinPlan: { usual: () => null, stages: () => ({ plays: [] }) }, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), uiIcon: () => '',
        miEsc: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), miSentence: (t) => t.replace(/\.*$/, '.'), miStamp: String, miClock: String, miMs: (v) => (v ? Date.parse(v) : null)
    });
    for (const name of ['maintenanceVerdict', 'maintenancePlayback', 'signOffWords', 'signOffPast', 'maintenanceSubmissions', 'maintenanceSignOff']) vm.runInContext(read(name), ctx, { filename: name + '.js' });
    Object.assign(p, { body, dialog, run: (code) => vm.runInContext(code, ctx), html: () => body.html });
    // the sheet opens from the list, and is painted again as every second
    p.show = (t) => { ctx.row = t; p.run('rfShow(String(row.id), row, "list", "x")'); };
    p.paint = () => p.run('rfPaintSheet()');
    p.click = (key) => p.clicks.forEach((run) => run({ target: node(key) }));
    p.starts = () => { const at = body.html.search(/<details class="rf-steps"(?: open)?><summary data-rf="part-then"/); return at < 0 ? body.html.indexOf('<section class="rf-steps rf-past rf-line">') : at; }; // the first fold, or the one line without them
    p.past = () => (p.starts() < 0 ? null : body.html.slice(p.starts()));
    p.above = () => body.html.slice(0, p.starts());
    p.folds = () => [...body.html.matchAll(/<details class="rf-steps"( open)?><summary data-rf="([\w-]+)">([^<]*)</g)].map((m) => [m[2], !!m[1], m[3].replace(/\s/g, ' ')]);
    p.focus = (key) => node(key).focus();
    return p;
}
const row = (more) => ({ id: 9, feedback_id: 41, server: 'main', outcome: 'saved', received_at: iso(T0), committed_at: iso(T0 + 67), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, email_state: 'sent', email_ms: 3000, wall3d_at: null, ...more });
const ALL_SAVED = { before: { state: 'saved' }, after: { state: 'saved' } }; // the other sign offs of that time
const answer = (t = row(), more = {}) => {
    const at = Date.parse(t.received_at) + 75;
    return { success: true, at: at + 90 * MIN, id: t.id, moment: { at, kind: 'answered' }, data: { from: at - 75 * MIN, to: at + 60 * MIN, health: [{ key: 'database', t: at - 2 * MIN, status: 'ok', summary: 'Answered in 3 ms' }], walks: [], snaps: [], incidents: [], oldest: { database: 0, kiosk: 0, walk: 0, snap: 0 }, starts: {}, others: ALL_SAVED }, ...more };
};
const READING = 'Reading what was known then and after…', FAILED = 'What is saved about the time around this sign off could not be read.';

test('asked once for each opened sheet, and nothing above the two parts changes when they arrive', async () => {
    const p = sheet();
    p.show(row());
    assert.deepEqual([p.asks.map((a) => a.url), words(p.past()), p.timers.map((t) => t.ms)], [['/api/admin/twin/around?of=41'], READING, [12000]]);
    assert.equal(p.body.style['--rf-bar'], '15px', 'the room of the scrollbar, measured once the sheet is on the page');
    const above = p.above();
    assert.ok(words(above).includes('How long each step took'));
    // painted again every second while the answer is on its way, 1.5 s or 8 s: nothing is written at all
    p.body.scrollTop = 40;
    p.focus('steps');
    for (let second = 0; second < 8; second += 1) p.paint();
    assert.deepEqual([p.body.writes, p.asks.length], [1, 1]);
    await p.asks[0].ok(answer());
    assert.deepEqual([p.above() === above, p.body.scrollTop, p.active.dataset.rf, p.timers[0]], [true, 40, 'steps', null], 'the lines, the place and the keyboard stay');
    assert.match(words(p.past()), /^Known at 10:30 am: no fault is recorded as open What the kiosk had found out by then\. .* What happened after\b[^.]* Until 11:30 am\. /);
    for (let second = 0; second < 5; second += 1) p.paint();
    assert.deepEqual([p.body.writes, p.asks.length], [2, 1]);
    // opened a second time it is read again, because more can be known by then
    p.show(row());
    assert.deepEqual([p.asks.length, words(p.past())], [2, READING]);
});

test('the line of the date says what is true now and when it was read, and each past part is one fold like the steps', async () => {
    const p = sheet(), folds = () => p.folds().map(([key, open, title]) => [key, open, title.split(': ')[0]]);
    p.show(row());
    assert.match(words(p.html()), / Feedback 41 True now , not read yet Email Reading… Leaf Reading… How long each step took/);
    // the row with the close button is on its own, because only that one stays in view while the sheet scrolls
    assert.match(p.html(), /^<div class="mt-file-head rf-top"><span class="mt-file-kicker">[^<]*<\/span><button type="button" class="mt-x" data-rf="close"[^>]*>.*?<\/button><\/div><div class="mt-file-head"><h3 id="mt-journey-title">[^<]*<\/h3><div class="mt-file-meta">(<span>[^<]*<\/span>){2}<span class="rf-now"><b>True now<\/b>, not read yet<\/span><\/div><\/div><ul /);
    assert.deepEqual(folds(), [['steps', false, 'How long each step took']]);
    await p.asks[0].ok(answer());
    const PARTS = [['part-then', false, 'Known at 10:30 am'], ['how-then', false, 'How do you know what was known then?'], ['part-after', false, 'What happened after'], ['how-after', false, 'How do you know what happened after?']];
    assert.deepEqual(folds().slice(1), PARTS);
    // one after the other, so one line stands between two of them, and what belongs to a part is inside of its fold
    assert.match(p.html(), /<\/details><details class="rf-steps"><summary data-rf="part-then">[^<]*<\/summary><section class="mt-known rf-past"><div class="mt-feed-top"><p class="mt-soft">What the kiosk had found out by then[.]<\/p><\/div><ul /);
    assert.match(p.html(), /<\/details><\/section><\/details><details class="rf-steps"><summary data-rf="part-after">[^<]*<\/summary><section class="mt-known rf-past"><div class="mt-feed-top"><p class="mt-soft">Until 11:30\sam[.]<\/p><\/div><ul /);
    assert.match(p.html(), /<\/details><\/section><\/details>$/, 'nothing stands under them');
    // with the button for the twin in between they stay the same, and the line of the reading is drawn like a fold
    p.run('function mtTwinCanReplay() { return true; }');
    p.paint();
    assert.deepEqual(folds().slice(1), PARTS);
    p.show(row({ id: 10, feedback_id: 42 }));
    assert.match(p.html(), /<section class="rf-steps rf-past rf-line"><p class="mt-soft">Reading what was known then[^<]*<\/p><\/section>$/);
});

test('an answer that comes after another sheet was opened is dropped, and so is its failure', async () => {
    const p = sheet(), other = row({ id: 10, feedback_id: 42, received_at: iso(T0 + 30 * MIN), committed_at: iso(T0 + 30 * MIN + 67) });
    p.show(row());
    p.show(other);
    assert.deepEqual(p.asks.map((a) => a.url.split('=')[1]), ['41', '42']);
    await p.asks[0].ok(answer());
    assert.equal(words(p.past()), READING);
    await p.asks[1].ok(answer(other));
    assert.match(words(p.past()), /^Known at 11:00 am: /);
    // the keyboard stays on the button of the sheet that is open now
    p.show(row());
    p.show(other);
    await p.asks[3].no();
    p.focus('past-again');
    await p.asks[2].ok(answer());
    assert.equal(p.active && p.active.dataset.rf, 'past-again');
    p.asks.splice(2);
    p.show(row());
    p.show(other);
    await p.asks[3].ok(answer(other));
    await p.asks[2].no();
    assert.match(words(p.past()), /^Known at 11:00 am: /);
    // the server answers about another record than the one that is open: one line, no part and no button
    p.show(row());
    await p.asks[4].ok(answer(other));
    assert.equal(words(p.past()), 'The server has another record under this link now. Open the sign off again to see this part.');
});

// a sheet whose clock can be put on: minutes after it was opened. told: the line under the second heading
function aging() {
    const p = sheet(), start = Date.now();
    p.later = (minutes) => { p.run('Date.now = () => ' + (start + minutes * MIN)); p.paint(); };
    p.hidden = (yes) => p.run("document.visibilityState = '" + (yes ? 'hidden' : 'visible') + "'");
    p.after = () => p.past().split('data-rf="part-after"')[1]; // the second part, from its title on
    p.told = () => words(p.after().split('</summary>')[1].split('</p>')[0]);
    p.later(0);
    return p;
}
const readAt = (minutes, more = {}) => answer(row(), { at: T0 + 75 + minutes * MIN, data: { ...answer().data, to: T0 + 75 + Math.min(minutes, 60) * MIN, ...more } });
const fault = (closed) => ({ id: 5, title: 'Kiosk server not reachable', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', since: T0 + 2 * MIN, events: [], stretches: [{ id: 1, from: T0 + 3 * MIN, to: closed, began: T0 + 2 * MIN, during: false, title: 'Kiosk server not reachable', severity: 'critical' }] });

test('an open sheet asks again every 5 minutes until the hour after the sign off was read, and an old answer never says "now"', async () => {
    const p = aging();
    p.show(row());
    await p.asks[0].ok(readAt(6));
    assert.equal(p.told(), 'Until now, 10:36 am.');
    p.later(1.9);
    assert.equal(p.told(), 'Until now, 10:36 am.');
    p.later(2);
    assert.deepEqual([p.told(), /\bnow\b/.test(words('<b ' + p.after())), p.asks.length], ['Until 10:36 am, when this was read.', false, 1]);
    p.later(4.9);
    assert.equal(p.asks.length, 1);
    p.hidden(true);
    p.later(5);
    assert.equal(p.asks.length, 1, 'not while nobody can see the page');
    p.hidden(false);
    p.later(5.1);
    p.later(5.2);
    assert.deepEqual([p.asks.length, p.told(), p.past().includes('Reading ')], [2, 'Until 10:36 am, when this was read.', false], 'once, and the old answer stays meanwhile');
    // a reading that failed keeps the old answer with its own time, and the next one comes 5 minutes later
    const before = p.past();
    await p.asks[1].no();
    assert.deepEqual([p.past() === before, p.past().includes('Try again')], [true, false]);
    p.later(10);
    assert.equal(p.asks.length, 2);
    p.later(10.1);
    assert.equal(p.asks.length, 3);
    p.click('part-after');
    p.click('how-after');
    await p.asks[2].ok(readAt(16));
    assert.deepEqual([p.told(), p.folds().filter(([, open]) => open).map(([key]) => key)], ['Until now, 10:46 am.', ['part-after', 'how-after']], 'the folds stay as they are');
    // read before the hour was over: once more after it, and then never again
    p.later(65);
    await p.asks[3].ok(readAt(71));
    assert.equal(p.told(), 'Until 11:30 am.');
    p.later(200);
    assert.deepEqual([p.asks.length, p.told()], [4, 'Until 11:30 am.']);
});

test('a PC that slept between a question and its answer: the new answer stands there, with its own time', async () => {
    const p = aging();
    p.show(row());
    await p.asks[0].ok(readAt(6));
    p.later(5);
    p.later(8);
    await p.asks[1].ok(readAt(11));
    assert.equal(p.told(), 'Until 10:41 am, when this was read.');
});

test('while a fault in the answer is still open the sheet asks again too, and tells when it was read', async () => {
    const p = aging();
    p.show(row());
    await p.asks[0].ok(readAt(90, { incidents: [fault(null)] }));
    assert.deepEqual([p.told(), words(p.past()).includes('is not closed')], ['Until 11:30 am. Read at 12:00 pm.', true], '"is not closed" is only so for the time when it was read');
    p.later(3);
    assert.equal(p.told(), 'Until 11:30 am. Read at 12:00 pm.', 'the line does not change its length after 2 minutes');
    p.later(5);
    await p.asks[1].ok(readAt(95, { incidents: [fault(T0 + 93 * MIN)] }));
    p.later(60);
    assert.deepEqual([p.asks.length, p.told(), words(p.past()).includes('is not closed')], [2, 'Until 11:30 am.', false]);
    // a clock of this PC that was put back does not stop it
    p.show(row());
    await p.asks[2].ok(readAt(96, { incidents: [fault(null)] }));
    p.later(-60);
    assert.deepEqual([p.asks.length, p.told()], [4, 'Until 11:30 am. Read at 12:06 pm.']);
    // a sheet that was closed in between gets nothing any more
    const old = p.past();
    p.run('rf.openId = null');
    await p.asks[3].ok(readAt(97));
    p.later(120);
    assert.deepEqual([p.asks.length, p.past()], [4, old]);
});

test('the last line of an old answer has the time without "now" too, and a first reading that failed is not tried again by itself', async () => {
    const p = aging(), look = (minutes) => ({ key: 'database', t: T0 + minutes * MIN, status: 'ok', summary: 'Answered in 3 ms' }), last = () => /<em>Checks<[/]em><span>(?:<small[^>]*>)?([^<]*)</.exec(p.past().replace(/\u00a0/g, ' '))[1];
    p.show(row());
    await p.asks[0].ok(readAt(6, { health: [look(-2), look(3), look(5)] }));
    assert.match(last(), /^Until now, 10:36 am, no fault was found\./);
    p.later(2);
    assert.match(last(), /^Until 10:36 am no fault was found\./);
    p.show(row());
    await p.asks[1].no();
    p.later(20);
    assert.deepEqual([p.asks.length, words(p.past())], [2, FAILED + ' Try again']);
});

test('which answers can still change, and only the newest question counts', async () => {
    const p = aging(), changes = (a) => p.run('signOffPast.canChange(' + JSON.stringify(a) + ')'), of = (stretch) => changes(readAt(90, { incidents: [{ ...fault(null), stretches: [{ ...fault(null).stretches[0], ...stretch }] }] }));
    assert.deepEqual([changes(readAt(59.9)), changes(readAt(60)), changes({ at: 1, moment: null }), changes(readAt(90, { incidents: null }))], [true, false, false, false]);
    const waits = (why) => changes(readAt(90, { others: { before: { state: 'saved' }, after: { state: 'unread', why } } }));
    assert.deepEqual([waits('waiting'), waits('read'), waits('off'), changes(readAt(90, { others: null }))], [true, false, false, false], 'one that is not in the record yet can still come');
    assert.deepEqual([of({}), of({ to: T0 + 80 * MIN }), of({ past: true })], [true, false, false], 'an outage without an end in the record is not open');
    // the clock of this PC was put on while a question is on its way
    p.show(row());
    await p.asks[0].ok(readAt(1));
    p.later(5);
    p.later(300);
    await p.asks[2].ok(readAt(40));
    await p.asks[1].ok(readAt(6));
    assert.deepEqual([p.asks.length, p.told()], [3, 'Until now, 11:10 am.']);
});

test('an answer without its readings counts as one that could not be read', async () => {
    const p = aging();
    p.show(row());
    await p.asks[0].ok({ ...readAt(1), data: null });
    assert.equal(words(p.past()), FAILED + ' Try again');
    p.click('past-again');
    await p.asks[1].ok(readAt(1));
    const before = p.past();
    p.later(5);
    await p.asks[2].ok({ ...readAt(6), data: null });
    assert.deepEqual([p.asks.length, p.past()], [3, before.replace(/Until now, (10:31.am)\./, 'Until $1, when this was read.').replace(/Until now, (10:31.am), no/, 'Until $1 no').replace('no check is recorded yet', `no check was recorded by ${before.match(/10:31.am/)[0]}`)]);
});

test('the two parts are only worked out again when the answer, the row or its age changed', async () => {
    const p = aging(), counts = () => p.run('counted');
    p.run('var counted = 0; { const parts = signOffPast.parts; signOffPast.parts = (...of) => { counted += 1; return parts(...of); }; }');
    p.show(row());
    await p.asks[0].ok(readAt(1));
    // the list brings the same row as a new object every few seconds
    for (let i = 0; i < 5; i += 1) { p.run('rf.openTrace = JSON.parse(JSON.stringify(rf.openTrace))'); p.paint(); }
    assert.equal(counts(), 1);
    p.click('how-then');
    p.paint();
    assert.deepEqual([counts(), p.past().includes('<details class="rf-steps" open')], [1, true], 'a fold needs no new parts');
    p.run("rf.openTrace = { ...rf.openTrace, email_state: 'queued', email_ms: null }");
    p.paint();
    assert.deepEqual([counts(), p.past().includes('Its email was on its way.')], [2, true]);
    p.later(2);
    assert.deepEqual([counts(), p.told()], [3, 'Until 10:31 am, when this was read.']);
    p.later(5);
    await p.asks[1].ok(readAt(6));
    assert.deepEqual([counts(), p.told()], [4, 'Until now, 10:36 am.']);
});

test('when it cannot be read: one line and "Try again", which keeps its place until the new answer is there', async () => {
    const p = sheet();
    p.show(row());
    p.click('past-again');
    assert.equal(p.asks.length, 1, 'nothing to try again while it is read');
    p.timers[0].run(); // no answer within the limit
    await settle();
    assert.equal(words(p.past()), FAILED + ' Try again');
    const above = p.above();
    p.focus('past-again');
    p.click('past-again');
    p.click('past-again');
    assert.deepEqual([p.asks.length, p.active.dataset.rf, p.above() === above], [2, 'past-again', true], 'a second press waits for the first one');
    assert.match(p.past(), /aria-disabled="true">Reading again…</);
    await p.asks[1].no();
    assert.deepEqual([words(p.past()), p.active.dataset.rf], [FAILED + ' Try again', 'past-again']);
    // the button is gone with the answer, so the keyboard goes on from what came in its place, without a jump of the page
    p.click('past-again');
    await p.asks[2].ok(answer());
    assert.match(words(p.past()), /^Known at 10:30 am: /);
    assert.deepEqual([p.active.dataset.rf, p.active.tabIndex, p.focused.preventScroll, p.above() === above], ['part-then', undefined, true, true], 'the title of the first part, which can be opened from there');
    // but nobody is moved who was somewhere else
    p.show(row());
    await p.asks[3].no();
    p.focus('past-again');
    p.click('past-again');
    p.focus('steps');
    await p.asks[4].ok(answer());
    assert.equal(p.active.dataset.rf, 'steps');
    // a record that is gone has no fold: the keyboard goes to the line that says so
    p.show(row());
    await p.asks[5].no();
    p.focus('past-again');
    p.click('past-again');
    await p.asks[6].ok({ ...answer(), moment: null });
    assert.deepEqual([p.active === p.section, p.section.tabIndex, p.focused.preventScroll], [true, -1, true]);
});

test('the two parts as they are drawn: a hollow grey dot only for what is not known, and a title is never read as HTML', async () => {
    const t = row(), at = T0 + 75, p = sheet(), a = answer(t);
    const fault = (id, more) => ({ id, detector: 'services', kind: 'slow', subject: 'database', openedAt: more.from, closedAt: more.to, lastSeen: null, stretches: [{ id, toldAt: more.from, endToldAt: more.to, answeredBy: null, how: null, marks: [], pauses: [], ...more }] });
    a.data.incidents = [fault(1, { from: at - 20 * MIN, to: null, title: 'Wall quiet', severity: 'critical' }), fault(2, { from: at + 10 * MIN, to: at + 20 * MIN, title: 'Database slow <b>', severity: 'warn', how: 'gone', began: at - 2 * MIN, good: null, by: at - MIN, last: null, during: true })];
    p.show(t);
    await p.asks[0].ok(a);
    const html = p.past().replace(/\s/g, ' '), first = html.indexOf('>Known at 10:30 am'), cut = html.indexOf('>What happened after');
    assert.ok(first > 0 && cut > first);
    assert.deepEqual([html.indexOf('Database slow') > cut, html.indexOf('10:40') > cut, html.includes('Database slow &lt;b&gt;.'), html.includes('slow <b>')], [true, true, true, false]);
    for (const line of ['<li class="is-bad"><i></i><em class="rf-kind">Fault</em><span><a class="ui-link" href="#signoff=x&amp;then=1" data-rf="fault-then-1-0" title="Open the incident file">Wall quiet.</a> Open since 10:10 am.</span></li>', '<li><i></i><em>Database</em><span>Checked at 10:28 am. It was fine.</span></li>',
        '<li class="is-none"><i></i><em>Kiosk server</em><span><small class="rf-usual">No check is recorded in the 15 minutes before.</small></span></li>']) assert.ok(html.includes(line), line);
});

test('every text of the two parts is drawn as text, whatever the words of a check or a title hold, and no paragraph is empty', async () => {
    const p = sheet(), X = '<i data-x>x</i>', a = answer(), tags = () => (p.html().match(/<i data-x/g) || []).length;
    a.data.health[0].summary = X; // the words of a check can be the error text of another program, and a proof has them
    p.show(row());
    await p.asks[0].ok(a);
    assert.deepEqual([tags(), p.past().includes('&lt;i data-x&gt;x&lt;/i&gt;')], [0, true]);
    assert.equal(p.past().includes('<p class="mt-soft"></p>'), false, 'the second part has nothing to say about all of its lines here');
    // whatever the words hold
    p.run('signOffPast.parts = () => [0, 1].map((n) => ({ key: "k" + n, title: X, sub: X, how: X, lines: ["", "none", "bad"].map((tone) => ({ label: X, name: X, text: X, proof: X, tone })) }));'.replace(/\bX\b/g, JSON.stringify(X)));
    p.show(row({ id: 10, feedback_id: 42 }));
    await p.asks[1].ok(answer(row({ id: 10, feedback_id: 42 })));
    assert.deepEqual([tags(), p.html().split('&lt;i data-x&gt;').length - 1], [0, 2 * (3 + 3 * 5)], 'the label is there twice');
});

test('a screen reader is told once that the two parts came or could not be read, and their two folds have their own names', async () => {
    const p = aging(), CAME = 'What was known then and what happened after can be read now.';
    p.show(row());
    assert.equal(p.say.textContent, '');
    await p.asks[0].no();
    assert.equal(p.say.textContent, FAILED);
    p.click('past-again');
    assert.equal(p.say.textContent, '', 'so the same words are read out again');
    // what was said meanwhile is not lost
    p.say.textContent = 'The mail server took it at 10:31 am.';
    await p.asks[1].ok(readAt(1));
    assert.equal(p.say.textContent, 'The mail server took it at 10:31 am. ' + CAME);
    p.say.textContent = '';
    p.later(6);
    await p.asks[2].ok(readAt(7));
    p.later(12);
    await p.asks[3].no();
    assert.deepEqual([p.asks.length, p.say.textContent], [4, ''], 'a later reading says nothing');
    assert.deepEqual(p.folds().map(([key, , title]) => [key, title.split(': ')[0]]).slice(1), [['part-then', 'Known at 10:30 am'], ['how-then', 'How do you know what was known then?'], ['part-after', 'What happened after'], ['how-after', 'How do you know what happened after?']]);
    // the record is gone, and a sheet that was closed before the answer came
    p.show(row());
    await p.asks[4].ok({ at: T0 + DAY, moment: null });
    assert.equal(p.say.textContent, 'The record of this sign off is not there any more, so this part cannot be shown.');
    p.show(row());
    p.run('rf.openId = null');
    await p.asks[5].ok(readAt(1));
    assert.equal(p.say.textContent, '');
});

test('long titles and large numbers are drawn whole, and every fault has its row in the order of time', async () => {
    const LONG = 'Database slow: 1,284 min of slow answers in a row, and the usual answer of this hour took 12,840 ms or so';
    const WORD = 'C:/kiosk/archive/2026-12/feedback-photos-and-leaves-of-the-week.zip', t = row(), at = T0 + 75;
    assert.ok(LONG.length >= 100 && WORD.length >= 60 && !WORD.includes(' '));
    const fault = (id, title, from, to = null) => ({ id, detector: 'services', kind: 'slow', subject: 'database', openedAt: from, closedAt: to, lastSeen: null, stretches: [{ id, title, severity: 'warn', from, to, toldAt: from, endToldAt: to, answeredBy: null, how: to && 'gone', marks: [], pauses: [], began: from > at ? null : undefined, during: null }] });
    const p = sheet(), a = answer(t), open = [LONG, WORD, 'Open 3', 'Open 4', 'Open 5'], later = Array.from({ length: 20 }, (none, i) => [LONG, WORD][i] || 'Later ' + (i + 1));
    a.data.health = Array.from({ length: 12 }, (none, i) => ({ key: 'kiosk', t: at + 5 * (i + 1) * MIN, status: 'ok', summary: '' }));
    // the rows of the database come in the order of their numbers, which is not the one of time
    a.data.incidents = [...later.map((title, i) => fault(100 + i, title, at + (2 * i + 1) * MIN, at + 55 * MIN)).reverse(), ...open.map((title, i) => fault(i + 1, title, at - (60 - i) * MIN, at + 50 * MIN))];
    p.show(t);
    await p.asks[0].ok(a);
    const [then, after] = p.past().split('data-rf="part-after"').map((html) => [...html.split('data-rf="how-')[0].matchAll(/<li[^>]*><i><\/i><em[^>]*>(.*?)<\/em><span>(?:<(?:b|a [^>]*)>(.*?)<\/[ab]>)?/g)].map((m) => [m[1].replace(/\s/g, ' '), (m[2] || '').replace(/\s/g, ' ')]));
    assert.deepEqual(then.filter(([label]) => label === 'Fault').map(([, title]) => title), open.map((title) => title + '.'));
    const found = after.filter(([, title]) => title), clock = (min) => (min < 30 ? '10:' + (30 + min) : '11:' + String(min - 30).padStart(2, '0')) + ' am';
    assert.deepEqual(found.slice(0, 20), later.map((title, i) => [clock(2 * i + 1), title + '.']));
    assert.deepEqual(found.slice(20).map(([label]) => label), Array(5).fill('11:20 am'), 'the five that were open have the row of their closing after them');
    assert.match(words(p.past()).replace(/\s/g, ' '), /Until 11:30 am no other fault was found\./);
    // a visitor whose save came through after 21 hours
    const late = row({ id: 10, outcome: 'saved_late', reply_ms: null, committed_at: iso(T0 + 1284 * MIN) }), b = answer(late), q = sheet();
    q.show(late);
    await q.asks[0].ok({ ...b, at: T0 + 2000 * MIN, moment: { at: T0, kind: 'arrived' } });
    assert.match(words(q.past()).replace(/\s/g, ' '), /It was saved, 1,284 min 0 s after it arrived\./);
});

test('nothing in the past parts cuts a text, and a word without a space breaks inside its column', () => {
    const { css, pageStyle } = require('./helpers/pageStyle'), say = pageStyle(['.mt-log li > span', '.rf-past .mt-log', '.rf-next em', '.rf-past em'])(1440);
    assert.deepEqual([say('.mt-log li > span', 'overflow-wrap'), say('.mt-log li > span', 'min-width'), say('.rf-past .mt-log', 'grid-template-columns')], ['anywhere', '0', '13px 88px minmax(0, 1fr)']);
    assert.equal(say(['.rf-next em', '.rf-past em'], 'white-space'), 'normal', 'the label takes two lines');
    const own = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, head]) => /\.(rf-past|rf-next|rf-steps|rf-sheet-in|mt-known|mt-log)(?![\w-])/.test(head));
    assert.ok(own.length > 20);
    assert.deepEqual(own.filter(([, , says]) => /text-overflow|line-clamp|max-height/.test(says)).map(([, head]) => head.trim()), []);
});

test('the folds of the two parts stand under each other with one thin line, and the time of now at the end of the line of the date', () => {
    const { css } = require('./helpers/pageStyle'), at = (rule) => css.indexOf('\n' + rule);
    // the first two are what a fold has today, and each later rule has the same weight or more
    const RULES = ['.rf-steps { margin-top: 12px; border-block: 1px solid var(--wg-line); }', '.rf-steps + .rf-steps { margin-top: 0; border-top: 0; }', '.rf-past > .rf-steps { border-bottom: 0; }'];
    assert.deepEqual(RULES.map((rule) => at(rule) > 0), [true, true, true]);
    assert.ok(at(RULES[1]) > at(RULES[0]) && at(RULES[2]) > at(RULES[0]));
    // the part itself brings no space of its own, and its list keeps the columns it had
    assert.ok(at('.rf-steps > .mt-known { margin-top: 0; }') > at('.mt-known { grid-column: 2;'));
    // the second line of a long title starts under its first word and not under the triangle, and one line stays where it was
    const [, left, indent] = /\n\.rf-steps > summary \{ padding: 9px 0 9px (\d+)px; text-indent: -(\d+)px;/.exec(css) || [];
    assert.deepEqual([left, indent], ['15', '15']);
    // "True now" goes to the right end, and "Show in the live twin" keeps the place that a link has in such a line
    assert.ok(at('.rf-now { margin-left: auto; }') > 0 && at('.mt-known .mt-feed-top :is(h4, p) { margin: 0; }') > 0);
    assert.match(css, /\n\.mt-feed-top \.ui-link \{[^}]*margin-left: auto;/);
});

test('a folded part says in its title what is in it, as text, and a part without such a line has only its title', async () => {
    const p = sheet(), titles = () => p.folds().filter(([key]) => key.startsWith('part-')).map(([, , title]) => title);
    p.show(row());
    await p.asks[0].ok(answer());
    assert.equal(titles()[0], 'Known at 10:30 am: no fault is recorded as open');
    p.run('const real = signOffPast.parts; signOffPast.parts = (...of) => real(...of).map((part, i) => ({ ...part, short: i ? "" : "a <b> & c" }))');
    p.show(row({ id: 10, feedback_id: 42 }));
    await p.asks[1].ok(answer(row({ id: 10, feedback_id: 42 })));
    assert.deepEqual(titles(), ['Known at 10:30 am: a &lt;b&gt; &amp; c', 'What happened after']);
});

test('a journey that was deleted before it was read has no time beside "True now"', () => {
    const p = sheet(), top = () => /<span class="rf-now">(.*?)<\/span>/.exec(p.html())[1];
    p.show(row());
    assert.equal(top(), '<b>True now</b>, not read yet');
    p.run('rf.now = { failed: "gone" }');
    p.paint();
    assert.equal(top(), '<b>True now</b>');
});

test('the time beside "True now" has its day when it was read on another day than the day of the sign off', () => {
    const p = sheet(), top = (now) => { p.run('rf.now = ' + JSON.stringify(now)); p.paint(); return /<\/b>(.*?)<\/span>/.exec(p.html())[1].replace(/\s/g, ' '); }, leaf = { key: 'wall', text: 'x', ok: true };
    p.show(row()); // it came in on 18 December at 10:30 am in Singapore
    assert.deepEqual([top({ leaf, at: T0 + 6 * MIN }), top({ leaf, at: T0 + 13.4 * 60 * MIN }), top({ leaf, at: T0 + 13.5 * 60 * MIN }), top({ leaf, at: T0 + 20 * DAY })], [', read at 10:36 am', ', read at 11:54 pm', ', read 19 Dec, 12:00 am', ', read 7 Jan, 10:30 am']);
    assert.deepEqual([top({ last: T0 + 6 * MIN }), top({ last: T0 + 2 * DAY })], [', last read at 10:36 am', ', last read 20 Dec, 10:30 am']);
});

// a usual day: every check of the hour before and after is fine. more: what is other than that
const usualDay = (t = row(), more = {}, read = 90) => {
    const at = Date.parse(t.received_at) + 75, times = [-12, -7, -2, 3, 8, 13, 18, 23, 28, 33, 38, 43, 48, 53, 58].filter((m) => m <= read), a = answer(t);
    const health = times.flatMap((m) => ['database', 'kiosk'].map((key) => ({ key, t: at + m * MIN, status: 'ok', summary: '' }))), walks = times.map((m) => ({ t: at + m * MIN, state: 'ok', steps: [{ key: 'save', state: 'ok', ms: 40, testedAt: iso(at + m * MIN) }] }));
    return { ...a, at: at + read * MIN, data: { ...a.data, to: at + Math.min(read, 60) * MIN, health, walks, snaps: times.map((m) => ({ t: at + m * MIN, alarms: 'on', open: true, tablets: { known: 2, online: 2 } })), ...more } };
};
test('on a usual day both parts stand in one fold, each with its own heading and proof', async () => {
    const p = sheet(), folds = () => p.folds().slice(1).map(([key, open, title]) => [key, open, title]);
    p.run('function mtPlayCan() { return true; }');
    p.show(row());
    const above = p.above();
    await p.asks[0].ok(usualDay());
    assert.deepEqual(folds(), [['part-then', false, 'Known at 10:30 am and in the hour after: no fault'], ['how-then', false, 'How do you know what was known then?'], ['how-after', false, 'How do you know what happened after?']]);
    assert.equal(p.above(), above);
    const html = p.past().replace(/\s/g, ' '), BUTTON = '<button type="button" class="ui-link" data-rf="twin"[^>]*>Show in the live twin</button>';
    assert.match(html, new RegExp('</summary><section class="mt-known rf-past"><div class="mt-feed-top"><h4>Known at 10:30 am</h4>' + BUTTON + '</div><p class="mt-soft">What the kiosk had found out by then.</p><ul '));
    assert.match(html, /<\/details><\/section><section class="mt-known rf-past"><div class="mt-feed-top"><h4>What happened after<\/h4><\/div><p class="mt-soft">Until 11:30 am[.]<\/p><ul /);
    assert.match(html, /<\/details><\/section><\/details>$/);
    // the line of the reading had the keyboard nowhere, and after "Try again" it goes to this title
    p.show(row({ id: 10, feedback_id: 42 }));
    await p.asks[1].no();
    p.focus('past-again');
    p.click('past-again');
    await p.asks[2].ok(usualDay(row({ id: 10, feedback_id: 42 })));
    assert.equal(p.active.dataset.rf, 'part-then');
});

test('news in an open sheet makes two folds out of one, and never one out of two', async () => {
    const p = aging(), keys = () => p.folds().slice(1).filter(([key]) => key.startsWith('part-')).map(([key, open]) => [key, open]);
    for (const open of [false, true]) {
        p.later(0);
        p.asks.splice(0);
        p.show(row());
        await p.asks[0].ok(usualDay(row(), {}, 6));
        assert.deepEqual(p.folds()[1].slice(0, 1).concat(p.folds()[1][2]), ['part-then', 'Known at 10:30 am and until now: no fault']);
        p.later(2);
        assert.equal(p.folds()[1][2], 'Known at 10:30 am and until 10:36 am: no fault');
        if (open) { p.unfolded = false; p.click('part-then'); p.paint(); }
        assert.deepEqual(keys(), [['part-then', open]]);
        p.focus('part-then');
        p.later(5.1);
        await p.asks[1].ok(usualDay(row(), { incidents: [fault(null)] }, 11));
        assert.deepEqual([keys(), p.active.dataset.rf], [[['part-then', open], ['part-after', open]], 'part-then'], 'both are open when the one was');
        // the fault is gone from the next answer, for example because it was one of another day: they stay two
        p.later(10.2);
        await p.asks[2].ok(usualDay(row(), {}, 16));
        assert.deepEqual(keys(), [['part-then', open], ['part-after', open]]);
        // what somebody folds then stays folded
        p.unfolded = true;
        p.click('part-after');
        p.paint();
        assert.deepEqual(keys(), [['part-then', open], ['part-after', false]]);
    }
    // the next sheet starts again with one
    p.show(row());
    await p.asks[3].ok(usualDay());
    assert.deepEqual(keys(), [['part-then', false]]);
});

test('the row with the close button stays in view, and a phone leaves out the word "Fault" beside the name of a fault', async () => {
    const { css, pageStyle } = require('./helpers/pageStyle'), wide = pageStyle(['.rf-top', '.rf-now', '.rf-past .rf-kind', '.rf-sheet-in'])(1440), phone = pageStyle(['.rf-top', '.rf-now', '.rf-past .rf-kind', '.rf-sheet-in'])(390);
    assert.deepEqual([wide('.rf-top', 'position'), wide('.rf-top', 'top'), wide('.rf-top', 'background'), wide('.rf-top', 'z-index'), wide('.rf-sheet-in', 'padding-top')], ['sticky', '0', 'var(--mt-sheet)', '1', '0']);
    assert.deepEqual([wide('.rf-now', 'margin-left'), phone('.rf-now', 'margin-left'), phone('.rf-now', 'flex-basis')], ['auto', '0', '100%']);
    assert.deepEqual([wide('.rf-past .rf-kind', 'position'), phone('.rf-past .rf-kind', 'position'), phone('.rf-past .rf-kind', 'clip-path')], [undefined, 'absolute', 'inset(50%)']);
    assert.match(css, /\n\.rf-sheet-in \{[^}]*scroll-padding-top: \d+px/, 'the keyboard never stops behind that row');
    // only a fault with its name has the mark: a line without one still needs its word
    const p = sheet(), t = row(), at = T0 + 75;
    p.show(t);
    await p.asks[0].ok(answer(t, { data: { ...answer().data, incidents: [{ ...fault(null), openedAt: at - 9 * MIN, stretches: [{ ...fault(null).stretches[0], from: at - 9 * MIN, toldAt: at - 9 * MIN, began: undefined, marks: [], pauses: [] }] }] } }));
    assert.deepEqual([...p.html().matchAll(/<em class="rf-kind">([^<]*)<[/]em><span><a [^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]), [['Fault', 'Kiosk server not reachable.']]);
    p.show(row({ id: 10, feedback_id: 42 }));
    await p.asks[1].ok(answer(row({ id: 10, feedback_id: 42 }), { data: { ...answer().data, incidents: null } }));
    assert.deepEqual([p.html().includes('rf-kind'), /<em>Faults<[/]em>/.test(p.html())], [false, true]);
});

test('a record that is gone is one line without headings and without "Try again"', async () => {
    const p = sheet();
    p.show(row());
    await p.asks[0].ok({ ...answer(), moment: null });
    assert.deepEqual([p.past().includes('<summary'), p.past().includes('past-again'), words(p.past())], [false, false, 'The record of this sign off is not there any more, so this part cannot be shown.']);
});

test('the parts and their proofs stay open or folded as somebody left them, and a new sheet starts folded', async () => {
    const p = sheet(), open = () => p.folds().filter(([, is]) => is).map(([key]) => key);
    p.show(row());
    await p.asks[0].ok(answer());
    assert.deepEqual(open(), []);
    p.unfolded = false; // the click comes before the browser opens it
    p.click('how-after');
    p.paint();
    assert.deepEqual(open(), ['how-after']);
    p.click('how-then');
    p.unfolded = true;
    p.click('how-after');
    p.paint();
    assert.deepEqual(open(), ['how-then']);
    // a part has a fold of its own
    p.unfolded = false;
    p.click('part-then');
    p.click('part-after');
    p.paint();
    assert.deepEqual(open(), ['part-then', 'how-then', 'part-after']);
    p.unfolded = true;
    p.click('part-then');
    p.paint();
    assert.deepEqual(open(), ['how-then', 'part-after']);
    p.show(row());
    await p.asks[1].ok(answer());
    assert.deepEqual(open(), []);
});

// the stand in for the playback (maintenance.js, tests/unit/playbackWays.test.js): can: whether the moment is still kept
const PLAYER = 'var can = true, played = [], looked = [], went = 0; function mtPlayCan(at) { return can && Number.isFinite(at); } function mtPlaySignOff(row, at) { played.push([row.id, at]); return can; }'
    + 'function matchMedia() { return { matches: true }; } history.state = { signOffAway: true }; history.back = () => { went += 1; };';
const withPlayer = () => { const p = sheet(); p.dialog.close = () => { p.dialog.open = false; }; p.run(PLAYER); p.button = () => [...p.html().matchAll(/<button[^>]*data-rf="twin"[^>]*>[^<]*<[/]button>/g)].map(String); p.told = () => JSON.parse(p.run('JSON.stringify([played, went])')); return p; };

test('"Show in the live twin" stands at the end of the first line of the first part, and only while that moment can be played back', async () => {
    const p = withPlayer(), SUB = '<p class="mt-soft">What the kiosk had found out by then.</p>', plain = () => p.past().replace(/\s/g, ' ');
    p.show(row());
    assert.deepEqual(p.button(), [], 'not before the part is there');
    await p.asks[0].ok(answer());
    assert.deepEqual(p.button(), ['<button type="button" class="ui-link" data-rf="twin" title="Shows how the parts looked when the answer went out">Show in the live twin</button>']);
    assert.ok(plain().includes('<div class="mt-feed-top">' + SUB + p.button()[0] + '</div>'));
    p.run('can = false');
    p.paint();
    assert.deepEqual([p.button(), plain().includes('<div class="mt-feed-top">' + SUB + '</div>')], [[], true]);
    // one that got no answer: the moment is its arrival
    const left = row({ id: 11, feedback_id: null, outcome: 'client_gone', reply_ms: null, committed_at: null }), at = Date.parse(left.received_at);
    p.run('can = true');
    p.show(left);
    await p.asks[1].ok(answer(left, { moment: { at, kind: 'arrived' } }));
    assert.match(p.button()[0], /title="Shows how the parts looked when it arrived"/);
    p.click('twin');
    assert.deepEqual(p.told(), [[[11, at]], 0]);
});

test('"Show in the live twin" closes the sheet and opens the playback at that moment, once, and never runs the dot of now', async () => {
    const p = withPlayer(), at = T0 + 75, open = async (n) => { p.show(row()); await p.asks[n].ok(answer()); };
    p.run('var ran = 0; function mtTwinCanReplay() { return true; } function mtTwinReplay() { ran += 1; }');
    await open(0);
    p.click('twin');
    assert.deepEqual([p.dialog.open, p.told(), p.run('ran'), p.rows], [false, [[[9, at]], 0], 0, 0]);
    // the next one that is closed goes back to where it was opened from, as before
    await open(1);
    p.run('rfClose()');
    assert.deepEqual([p.told(), p.run('ran'), p.rows], [[[[9, at]], 1], 0, 1]);
    // the moment is not kept any more by the time of the click: nothing opens, and the sheet closes like any other
    await open(2);
    p.run('can = false');
    p.click('twin');
    assert.deepEqual([p.dialog.open, p.told()], [false, [[[9, at], [9, at]], 2]]);
    // another page was opened while the sheet closed: it stays there
    p.run('can = true');
    await open(3);
    p.run('rf.play = rf.openTrace; rfLeave(); rfClosed()');
    assert.deepEqual([p.told()[0].length, p.run('rf.play')], [2, null]);
});

test('while the sheet fades out only the first press counts, and another sheet that is opened then plays nothing', async () => {
    const p = withPlayer(), at = T0 + 75, open = async (n) => { p.show(row()); await p.asks[n].ok(answer()); }, fades = () => p.timers.filter((t) => t && t.ms === 150).pop();
    p.run('var ran = 0; function mtTwinCanReplay() { return true; } function mtTwinReplay() { ran += 1; } matchMedia = () => ({ matches: false });');
    p.dialog.classList.add = () => {};
    const counts = () => [p.told()[0].length, p.run('ran')];
    await open(0);
    p.click('twin');
    p.click('replay');
    assert.deepEqual([p.dialog.open, counts()], [true, [0, 0]]);
    fades().run();
    assert.deepEqual([p.dialog.open, p.told()[0], counts()], [false, [[9, at]], [1, 0]]);
    await open(1);
    p.click('replay');
    p.click('twin');
    fades().run();
    assert.deepEqual([p.dialog.open, counts()], [false, [1, 1]]);
    // another sign off is opened by its link meanwhile. When that one is closed, nothing is played
    for (const [n, key] of [[2, 'twin'], [4, 'replay']]) {
        await open(n);
        p.click(key);
        await open(n + 1);
        p.run('rfClose()');
        fades().run();
        assert.deepEqual([p.dialog.open, counts()], [false, [1, 1]], key);
    }
});

test('"Show in the live twin" in a journey that was opened from the search closes the search too', async () => {
    const p = withPlayer(), at = T0 + 75, open = async (n) => { p.show(row()); p.run("rf.find = { opener: { focus() { went2.push('the button of the search'); } } }"); await p.asks[n].ok(answer()); };
    const after = () => [p.dialog.open, p.told()[0].length, ...JSON.parse(p.run('JSON.stringify([went2.splice(0), rf.find === null, rf.play])'))];
    p.run("var went2 = []; function rfFindBack() { went2.push('the list'); }");
    await open(0);
    p.click('twin');
    assert.deepEqual([after(), p.told()[0]], [[false, 1, [], true, null], [[9, at]]]);
    // the moment is not kept any more: nothing opens, and the keyboard goes back to where the search was opened
    await open(1);
    p.run('can = false');
    p.click('twin');
    assert.deepEqual(after(), [false, 2, ['the button of the search'], true, null]);
    await open(2);
    p.run('rfClose()');
    assert.deepEqual(after(), [true, 2, ['the list'], false, null]);
});

test('the clock of this PC changes nothing in the two parts, and the page loads their words after the ones they need', async () => {
    const p = sheet();
    p.show(row());
    await p.asks[0].ok(answer(row(), { at: T0 + 20 * MIN, data: { ...answer().data, to: T0 + 20 * MIN } }));
    const before = p.past();
    assert.match(words(before), / What happened after: no check is recorded Until now, 10:50 am\. /);
    p.run('Date.now = () => 0');
    p.paint();
    assert.equal(p.past(), before.replace(/Until now, (10:50.am)\./, 'Until $1, when this was read.').replace(/Until now, (10:50.am), no/, 'Until $1 no'), 'it only knows no more how old the answer is');
    const page = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.html'), 'utf8'), place = (name) => page.indexOf('/admin/js/' + name + '.js');
    assert.ok(place('maintenancePlayback') > 0 && place('signOffPast') > place('maintenancePlayback') && place('signOffPast') > place('maintenanceVerdict'));
});
// <Jun Kai end>
