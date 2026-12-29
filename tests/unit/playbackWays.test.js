// Owner: Role 3, Jun Kai.
// The ways into the live twin's playback at one past moment: from an incident to its opening, from a sign off to the moment
// its answer went out, and back to live. The real scripts of the Maintenance page run here on a small stand in for the
// browser. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { memoryStore } = require('../../backend/features/aiops/incidents');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
const MIN = 60000, DAY = 1440 * MIN;
const T = Date.parse('2026-12-18T02:30:00Z'); // 10:30 am in Singapore
const iso = (t) => new Date(t).toISOString();
const plain = (v) => JSON.parse(JSON.stringify(v));

// The Maintenance page at the moment now. answer(from, to): the stretch that the server sends for it. log: what the page did
function pageAt(now, answer) {
    const log = [], waits = [];
    const el = (name, more) => ({ name, hidden: true, disabled: false, textContent: '', innerHTML: '', dataset: {}, style: {}, classList: { toggle() {} }, on: {}, attr: {},
        setAttribute(k, v) { this.attr[k] = v; }, addEventListener(k, f) { this.on[k] = f; }, appendChild() {}, scrollIntoView() { log.push(`to ${name}`); },
        focus() { if (!this.disabled && !this.hidden) page.document.activeElement = this; }, querySelector: () => null, ...more });
    const keys = Object.fromEntries(['before', 'worst', 'after'].map((k) => [k, el(k)])), large = { 'mt-twin-large-title': el('title'), 'mt-twin-large-say': el('say'), 'mt-verdict': el('verdict', { textContent: 'Visitors can sign off.' }) };
    const page = vm.createContext({ console, matchMedia: () => ({ matches: true }), setInterval() {}, addEventListener() {}, clearTimeout() {}, setTimeout: (f) => waits.push(f),
        maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), incidentText: String, incidentFind: () => null, incidentsDetail: new Map(), incidentsPageOpen: () => false,
        document: { activeElement: null, addEventListener() {}, createElement: () => el('tag'), getElementById: (id) => large[id] || null, querySelector: () => null },
        incidentsFetch: async (url) => { const [, from, to] = /from=(\d+)&to=(\d+)/.exec(url).map(Number); log.push('read'); return { playback: { from, to, ...answer(from, to) } }; } });
    vm.runInContext(`Date = class extends Date { constructor(...given) { super(...(given.length ? given : [${now}])); } static now() { return ${now}; } };
        ${['maintenanceVerdict', 'maintenanceTwinPlan', 'maintenanceLanes', 'maintenancePlayback', 'signOffWords', 'maintenanceSubmissions', 'maintenanceIncidents', 'maintenance'].map(read).join('\n;\n')}
        ;Object.assign(globalThis, { mt, pb: maintenancePlayback, clock: mtPlayClock, can: mtPlayCan });`, page);
    const part = (name, more) => el(name, { hidden: false, ...more }), { mt } = page;
    const P = Object.fromEntries(['open', 'legend', 'when', 'gaps', 'marks', 'range', 'say', 'all', 'live', 'incName'].map((k) => [k, part(k)]));
    P.box = el('box');
    P.inc = el('inc', { querySelector: (s) => keys[/data-stop="(\w+)"/.exec(s)[1]] });
    mt.el = { play: P, twin: el('twin', { querySelector: () => el('stage') }), turn: el('turn'), note: el('note'), views: el('views'), view: { map: part('map'), twin: part('twin button') } };
    const dots = [], painted = [];
    mt.twin = { paint: (model) => painted.push(plain(model.parts)), stopMotion() {}, setBars() {}, setAvoid() {}, setMore() {}, isShown: () => true, dotsBusy: () => [], dotIds: () => [], pulse: (plans, click) => { dots.push(plain(plans)); page.click = click; } };
    mt.twinLoad = Promise.resolve();
    page.mtFitHead = page.mtTwinStep = () => {};
    page.mtPlayWire();
    return { page, mt, P, keys, log, dots, painted, large, at: () => mt.play && mt.play.t, settle: () => waits.splice(0).forEach((f) => f()), focus: () => page.document.activeElement && page.document.activeElement.name };
}

// ---- the incident ----

const snaps = (...minutes) => ({ snaps: minutes.map((m) => ({ t: T + m * MIN, alarms: 'on' })) });
// opened and closed: minutes. title is the one of its opening, the row has the one of today
const incident = (id, opened, closed, title, more) => { const from = T + opened * MIN, to = closed === null ? null : T + closed * MIN;
    return { id, detector: 'services', kind: 'slow', subject: 'database', severity: 'critical', title: 'Database slow: 4200 ms', openedAt: from, closedAt: to, spans: [[from, to]], stretches: [{ from, to, title, severity: 'warn' }], ...more }; };
async function opened(data, id = '12', minute = 1, now = T + 3 * DAY) {
    const p = pageAt(now, () => data);
    await p.page.mtPlayIncident(id, T + minute * MIN);
    return p;
}

test('an incident opens the playback at the first saved moment after its opening, with the words and the stops of that time', async () => {
    const p = await opened({ ...snaps(-10, -5, 0, 5, 10, 15, 20, 25, 30), health: [{ key: 'database', t: T + 10 * MIN, status: 'down' }], incidents: [incident(12, 1, 21, 'Database slow: 640 ms')] });
    assert.equal((p.at() - T) / MIN, 5, 'the moment a minute before the opening is nearer and does not know the fault');
    assert.equal(p.P.say.textContent, 'The first saved moment after the incident opened. Saved moment 4 of 9 · Feedback could not be read');
    assert.equal(p.P.incName.textContent, 'When it opened: Database slow: 640 ms');
    assert.deepEqual(Object.values(p.keys).map((k) => [k.textContent, k.disabled, k.attr['aria-pressed']]), [['5 min before', false, 'false'], ['Worst moment', false, 'false'], ['5 min after', false, 'false']]);
    for (const [key, minute] of [['before', -5], ['worst', 10], ['after', 30]]) { p.page.mtPlayStop(key); assert.equal((p.at() - T) / MIN, minute, key); }
    assert.equal(p.log.filter((x) => x === 'read').length, 1, 'one stretch is enough');
    assert.equal(((await opened({ ...snaps(-5, 0, 5), incidents: [incident(12, 0, 21, 'x')] }, '12', 0)).at() - T) / MIN, 0, 'a moment saved in the same millisecond');
});

test('the chosen incident stays when it was over at that moment and another one was open', async () => {
    const p = await opened({ ...snaps(0, 5, 10), incidents: [incident(9, -30, null, 'Tablet A01 offline'), incident(12, 1, 3, 'Database slow: 640 ms')] });
    assert.equal(p.P.incName.textContent, 'Not open then: Database slow: 640 ms');
    p.page.mtPlayGo(T + 10 * MIN);
    assert.equal(p.P.incName.textContent, 'When it opened: Tablet A01 offline', 'the slider chooses what was open, as before');
});

test('an incident that opened and closed in the same moment is still found, with its words of then', async () => {
    const p = await opened({ ...snaps(0, 5), incidents: [incident(12, 1, 1, 'Database down')] });
    assert.equal(p.P.incName.textContent, 'Not open then: Database down');
    assert.doesNotMatch(p.P.say.textContent, /does not hold/);
    assert.deepEqual([T, T + MIN, T + MIN + 1].map((t) => p.page.pb.stateAt(p.mt.play.data, t).incidents.length), [0, 1, 0]);
});

test('an incident that came back is shown at its newest opening', async () => {
    const twice = incident(12, -60, 40, 'First', { spans: [[T - 60 * MIN, T - 40 * MIN], [T + MIN, T + 40 * MIN]],
        stretches: [{ from: T - 60 * MIN, to: T - 40 * MIN, title: 'First', severity: 'warn' }, { from: T + MIN, to: T + 40 * MIN, title: 'Second', severity: 'warn' }] });
    const p = await opened({ ...snaps(-65, -55, -35, -5, 0, 5, 45), incidents: [twice] });
    assert.deepEqual([(p.at() - T) / MIN, p.P.incName.textContent], [5, 'When it opened: Second']);
    p.page.mtPlayStop('before');
    assert.equal((p.at() - T) / MIN, -5);
});

test('a first saved moment long after the opening is named, and so is an opening with nothing saved after it', async () => {
    const say = async (minutes, inc, now) => { const p = await opened({ ...snaps(...minutes), incidents: [inc] }, '12', 1, now); return [(p.at() - T) / MIN, p.P.say.textContent.replace(/[\u202f\u00a0]/g, ' ')]; };
    const inc = incident(12, 1, null, 'x'), clock = pageAt(T + 3 * DAY, () => ({})).page.clock, when = (m) => clock(T + m * MIN).replace(/[\u202f\u00a0]/g, ' ');
    assert.deepEqual(await say([-5, 0, 600], inc), [600, `The incident opened on ${when(1)}. The first saved moment after that is ${when(600)}.`]);
    assert.match((await say([-5, 0, 16], inc))[1], /^The first saved moment after the incident opened\. Saved moment 3 of 3/, '15 minutes later is still that time');
    assert.deepEqual(await say([-5, 0], inc), [0, `The incident opened on ${when(1)}. Nothing was saved from then to ${when(721)}. This is the last saved moment before it.`]);
    assert.deepEqual(await say([-5, 0], inc, T + 2 * MIN), [0, `The incident opened on ${when(1)}. No saved moment after that is read yet. This is the last saved moment before it.`]);
    assert.deepEqual((await opened({ ...snaps(), incidents: [inc] })).P.say.textContent.slice(0, 40), 'Nothing was saved in the 24 hours around');
});

test('a stretch that does not hold the incident says so, chooses no other one, and shows the moment', async () => {
    for (const incidents of [[], [incident(9, -30, null, 'Tablet A01 offline')], [incident(12, 60, 70, 'Database slow')]]) {
        const p = await opened({ ...snaps(0, 5), incidents });
        assert.equal((p.at() - T) / MIN, 5);
        assert.match(p.P.say.textContent, /^What is saved of that time does not hold this incident\. The first saved moment after the incident opened\. Saved moment 2 of 2/);
        assert.equal(p.P.inc.hidden, true);
    }
});

test('a way that cannot be taken changes nothing, and a time the server wrote down has come', async () => {
    const start = async (at, now, more) => { const p = pageAt(now, () => snaps(0, 5)); Object.assign(p.mt, more); p.mt.play = { stops: [] }; await p.page.mtPlayIncident(12, at); return [p.log, !!p.mt.play.stops.length]; };
    assert.deepEqual(await start(T, T + 8 * DAY), [[], false], 'older than the 8 days');
    assert.deepEqual(await start(T, T + DAY, { twinDead: true }), [[], false], 'a browser that cannot draw the twin');
    assert.deepEqual(await start(NaN, T + DAY), [[], false]);
    const dead = pageAt(T + DAY, () => ({}));
    assert.deepEqual([dead.page.can(T), (dead.mt.twinDead = true) && dead.page.can(T)], [true, false], 'then there is no button');
    assert.deepEqual(await start(T, T - 200), [['to twin', 'read'], true], 'the clock of the page is 200 ms behind');
});

test('the twin comes into view, and the keyboard goes to the slider and after "Back to live" to a button that is there', async () => {
    const p = pageAt(T + DAY, () => ({ ...snaps(0, 5), incidents: [] }));
    const going = p.page.mtPlayIncident(12, T);
    assert.deepEqual([p.log, p.focus()], [['to twin'], 'twin button'], 'the file with the button is closed by now');
    await going;
    assert.deepEqual([p.focus(), p.P.box.hidden, p.P.open.hidden], ['range', false, true]);
    p.P.live.on.click();
    assert.deepEqual([p.mt.play, p.focus(), p.P.box.hidden, p.P.open.hidden], [null, 'open', true, false]);
    // no 3D graphics: the note that says so comes into view instead
    const flat = () => { const p = pageAt(T + DAY, () => ({})); p.mt.twin = p.mt.twinLoad = null; p.page.mtHasWebGL = () => false; return p; }, none = flat(), line = flat();
    const map = none.mt.el.view.map;
    await none.page.mtPlayIncident(12, T);
    assert.equal(none.focus(), map.name, 'the button goes at the next repaint, so the keyboard is not left on it');
    assert.deepEqual([none.log, none.P.box.hidden, none.mt.el.note.hidden], [['to note'], true, false]);
    await line.page.mtPlayAt(T);
    assert.deepEqual([line.log, line.mt.el.note.hidden], [[], false], 'a click on the timeline moves nothing, as before');
    const click = pageAt(T + DAY, () => snaps(0, 5));
    click.page.mtPlayAt(T);
    assert.equal(click.focus(), null, 'also not the keyboard, before the slider is there');
});

// ---- the sign off ----

const at = (row) => { const steps = [row.line_ms, row.gate_ms, row.save_ms, row.reply_ms]; return Date.parse(row.received_at) + (steps.includes(null) ? 0 : steps.reduce((a, b) => a + b, 0)); };
const signOff = (id, arrived, save = 60, more) => ({ id, feedback_id: id, server: 'main', outcome: 'saved', received_at: iso(arrived), line_ms: 5, gate_ms: 2, save_ms: save, reply_ms: 8, committed_at: iso(arrived + 7 + save), email_state: 'none', email_ms: null, wall2d_ms: null, wall3d_ms: null, ...more });
const came = (...rows) => rows.map((r) => ({ ...r, t: Date.parse(r.received_at) }));
async function signed(data, row, now = T + DAY) {
    const p = pageAt(now, () => data), said = p.page.mtPlaySignOff(row, at(row));
    await new Promise(setImmediate);
    p.settle();
    return { ...p, said, dot: () => p.dots[p.dots.length - 1].map((d) => [d.id, d.end.text]), text: () => p.P.say.textContent, key: (key) => p.P.range.on.keydown({ key, preventDefault() {} }) };
}

test('a sign off opens the playback when its answer went out, plays there, and that stop is no saved moment', async () => {
    const me = signOff(41, T + 2 * MIN), p = await signed({ ...snaps(-10, 0, 20), journeys: came(signOff(40, T + MIN), me, signOff(42, T + 3 * MIN)) }, me);
    assert.deepEqual([p.said, p.at() - T, p.dot()], [true, 2 * MIN + 75, [['41', 'Saved · 75 ms'], ['40', 'Saved · 75 ms']]]);
    assert.equal(p.text(), 'When the answer to this sign off went out. 2 feedback since the moment before');
    // no check was saved from 10:30 to 10:50: the stop in the middle leaves that hole on the track, and the count too
    assert.equal(p.P.gaps.innerHTML, (await opened({ ...snaps(-10, 0, 20), incidents: [] }, '12', 2, T + DAY)).P.gaps.innerHTML);
    p.key('ArrowRight');
    assert.deepEqual([p.at() - T, p.text()], [20 * MIN, 'Saved moment 3 of 3 · 1 feedback since the moment before']);
    p.key('ArrowLeft');
    p.key('ArrowLeft');
    assert.deepEqual([p.at() - T, p.text()], [0, 'Saved moment 2 of 3']);
    p.page.mtPlayGo(T + 3 * MIN);
    assert.equal(p.at(), at(me), 'the slider reaches it as well');
    p.P.live.on.click();
    assert.deepEqual([p.mt.play, p.focus()], [null, 'open']);
});

test('its dot waits until the view is in the window, and a newer moment ends that wait', async () => {
    const row = signOff(41, T), p = pageAt(T + DAY, () => ({ ...snaps(-5, 5), submissions: came(row) }));
    let shown = false;
    p.mt.twin.isShown = () => shown;
    p.page.mtPlaySignOff(row, at(row));
    await new Promise(setImmediate);
    p.settle();
    p.settle();
    assert.equal(p.dots.length, 0);
    shown = true;
    p.settle();
    assert.deepEqual(p.dots.map((plans) => plans.map((d) => d.id)), [['41']]);
    p.settle();
    assert.equal(p.dots.length, 1, 'once');
    shown = false;
    p.page.mtPlayGo(at(row));
    p.settle();
    p.P.live.on.click();
    shown = true;
    p.settle();
    assert.equal(p.dots.length, 1, 'nothing plays after "Back to live"');
});

test('one that got no answer opens when it arrived', async () => {
    const left = signOff(41, T + 2 * MIN, null, { outcome: 'client_gone', feedback_id: null, reply_ms: null, committed_at: null });
    const p = await signed({ ...snaps(0, 5), journeys: came(left) }, left);
    assert.deepEqual([p.at() - T, p.dot(), p.text()], [2 * MIN, [['41', 'No answer by then']], 'When this sign off arrived. 1 feedback since the moment before']);
});

test('a slow sign off plays first when more than three came in while it waited, also after a saved moment', async () => {
    const me = signOff(41, T - MIN, 3 * MIN), late = [42, 43, 44, 45].map((id, i) => signOff(id, T + (i + 1) * 1000));
    let p = await signed({ ...snaps(-5, 0, 5), journeys: came(me, ...late) }, me);
    assert.deepEqual(p.dot(), [['41', 'Saved · 3 min 0 s'], ['44', 'Saved · 75 ms'], ['45', 'Saved · 75 ms']]);
    assert.equal(p.text(), 'When the answer to this sign off went out. 4 other feedback since the moment before, this one and the last 2 play');
    const all = () => [p.P.all.hidden, p.P.all.textContent, (p.mt.play.all.from - T) / 1000, (p.mt.play.all.to - T) / 1000];
    assert.deepEqual(all(), [false, 'Show all 4', 0.001, 120.015], 'the list has the same ones as the words beside it, from the moment before to this answer');
    p.page.rfOpen = (id, row) => p.log.push([id, row && row.id]);
    p.page.click('41');
    assert.deepEqual(p.log.pop(), ['41', 41], 'a click on its chip opens it');
    p = await signed({ ...snaps(-5, 5), journeys: came(me, ...late) }, me);
    assert.deepEqual([p.dot().map(([id]) => id), p.text()], [['41', '44', '45'], 'When the answer to this sign off went out. 5 feedback since the moment before, this one and the last 2 play']);
    assert.deepEqual(all(), [false, 'Show all 5', -299.999, 120.015]);
    p.key('ArrowLeft');
    p.settle();
    assert.equal(p.dots.length, 1, 'only at its own stop');
});

test('the stops of an incident stay on saved moments beside the extra one', async () => {
    const me = signOff(41, T + 5 * MIN + 100), p = await signed({ ...snaps(0, 5.05), health: [{ key: 'database', t: T + 5 * MIN, status: 'down' }], incidents: [incident(12, 1, null, 'x')] }, me);
    assert.deepEqual([p.at() - T, p.P.incName.textContent], [5 * MIN + 175, 'When it opened: x']);
    p.page.mtPlayStop('worst');
    assert.equal(p.at() - T, 5.05 * MIN, 'the end of the round with the failed check, although the sign off is nearer to it');
});

test('its own dot also plays when the feedback of that time could not be read, was cut, or is gone', async () => {
    const me = signOff(41, T + 2 * MIN), say = 'When the answer to this sign off went out. ';
    for (const [more, text] of [[{ journeys: null }, 'The other feedback could not be read'], [{ journeys: [] }, 'No other feedback was recorded in this stretch'], [{ journeys: came(signOff(1, T)), journeysCut: T }, 'Too much other feedback in these 24 hours to show it from here on']]) {
        const p = await signed({ ...snaps(0, 5), ...more }, me);
        assert.deepEqual([p.dot(), p.text()], [[['41', 'Saved · 75 ms']], say + text]);
    }
    const alone = await signed({ snaps: [], journeys: came(me) }, me);
    assert.deepEqual([alone.dot(), alone.text()], [[['41', 'Saved · 75 ms']], say + 'No check was saved in these 24 hours · 1 feedback since the start of this stretch · Whether fault alarms were on was not saved then']);
});

test('the row can be older than the stretch: a late save has another number, and a number can name another sign off by now', async () => {
    const left = signOff(41, T + 2 * MIN, null, { outcome: 'client_gone', feedback_id: null, reply_ms: null, committed_at: null });
    const late = { ...left, id: 77, feedback_id: 9, outcome: 'saved_late', save_ms: 160000, committed_at: iso(T + 5 * MIN) };
    let p = await signed({ ...snaps(0, 8), journeys: came(late) }, left);
    assert.deepEqual([p.dot(), p.text()], [[['77', 'No answer by then']], 'When this sign off arrived. 1 feedback since the moment before'], 'one dot, and it is counted once');
    p = await signed({ ...snaps(0, 8), journeys: came({ ...late, server: 'kiosk' }) }, left);
    assert.deepEqual(p.dot().map(([id]) => id), ['41', '77'], 'the same millisecond on the other server is another one');
    const me = signOff(41, T + 2 * MIN);
    p = await signed({ ...snaps(0, 8), journeys: came({ ...late, id: 40 }, me) }, me);
    assert.equal(p.dot()[0][0], '41', 'two in the same millisecond, the first one saved late: the number decides');
    p = await signed({ ...snaps(0, 8), journeys: came(signOff(41, T + 4 * MIN, 3000)) }, me);
    assert.deepEqual([p.dot(), p.text().trim()], [[['41', 'Saved · 75 ms']], 'When the answer to this sign off went out.'], 'not the one that has its number now');
});

test('a sign off that cannot be played back answers false and changes nothing', () => {
    const p = pageAt(T + 9 * DAY, () => ({})), me = signOff(41, T);
    p.mt.play = { stops: [] };
    assert.deepEqual([p.page.mtPlaySignOff(me, at(me)), p.log, p.mt.play], [false, [], { stops: [] }]);
});

test('100 random kiosks: the extra stop plays its sign off, changes no saved moment, and every feedback has one stop', async () => {
    let seed = 7, data = null;
    const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const p = pageAt(T + DAY, () => data), { pb } = p.page, seen = { before: 0, after: 0, same: 0, pair: 0, crowd: 0, left: 0 };
    for (let k = 0; k < 100; k += 1) {
        const rounds = Array.from({ length: 30 }, (_, i) => T + i * 5 * MIN + rnd(9000)).filter(() => rnd(4)), rows = [];
        for (let i = 0; i < 25; i += 1) {
            const near = rows.length && !rnd(3) ? Date.parse(rows[rows.length - 1].received_at) + rnd(3) * 400 : T - 20 * MIN + rnd(190 * MIN), save = rnd(4) ? rnd(90) : rnd(200000);
            rows.push(signOff(i + 1, near, save, rnd(6) ? {} : { reply_ms: null, outcome: 'client_gone' }));
        }
        const times = rows.map(at), pick = [() => times.indexOf(Math.min(...times)), () => times.indexOf(Math.max(...times)), () => rows.findIndex((r, i) => times.indexOf(times[i]) !== i || rows.findIndex((x) => x.received_at === r.received_at) !== i), () => rnd(25)][k % 4](), me = rows[Math.max(0, pick)], M = at(me);
        if (k % 8 === 3) rounds.push(M); // saved in the same millisecond
        data = { snaps: rounds.sort((a, b) => a - b).map((t) => ({ t, alarms: 'on' })), health: rounds.map((t) => ({ key: 'database', t, status: rnd(5) ? 'ok' : 'down' })), journeys: came(...rows).sort((a, b) => a.t - b.t), incidents: [incident(12, 30, 60, 'x')] };
        p.page.mtPlayEnd();
        p.dots.length = 0;
        assert.equal(p.page.mtPlaySignOff(me, M), true);
        await new Promise(setImmediate);
        p.settle();
        const play = p.mt.play, saved = pb.stops(play.data, play.from, play.to), points = [...new Set([...saved, M])].sort((a, b) => a - b), i = points.indexOf(M);
        assert.deepEqual([play.t, plain(play.stops), plain(play.points)], [M, plain(saved), points], `kiosk ${k}`);
        // the dots: this one first, then the last ones that came in since the stop before
        const from = i ? points[i - 1] : play.from - 1, others = data.journeys.filter((j) => j.t > from && j.t <= M && j.id !== me.id).slice(-2).map((j) => String(j.id));
        assert.deepEqual(p.dots[0].map((d) => d.id), [String(me.id), ...others], `kiosk ${k}`);
        assert.equal(p.P.say.textContent.startsWith(me.reply_ms === null ? 'When this sign off arrived. ' : 'When the answer to this sign off went out. '), true);
        if (me.reply_ms !== null) assert.match(p.dots[0][0].end.text, /^Saved/, 'its answer had just gone out');
        // every feedback belongs to one stop, and the count under the twin holds all of a stop
        const all = points.flatMap((t) => { const fb = pb.journeysAt(play.data, play.points, t, 99, play.sign); return fb.items.map((j) => j.id); });
        assert.deepEqual(all.sort((a, b) => a - b), data.journeys.filter((j) => j.t <= points[points.length - 1]).map((j) => j.id).sort((a, b) => a - b), `kiosk ${k}`);
        const three = pb.journeysAt(play.data, play.points, M, 3, play.sign);
        assert.equal(three.items.length + three.more, data.journeys.filter((j) => j.t > from && j.t <= M).length);
        assert.equal(/Saved moment/.test(p.P.say.textContent), saved.includes(M));
        for (const [key, is] of Object.entries({ before: M < saved[0], after: M > saved[saved.length - 1], same: saved.includes(M), pair: rows.some((r) => r !== me && r.received_at === me.received_at), crowd: three.more > 0, left: me.reply_ms === null })) seen[key] += is ? 1 : 0;
    }
    assert.ok(Object.values(seen).every((n) => n >= 3), `each edge came up: ${JSON.stringify(seen)}`);
});

// ---- the two buttons of an incident ----

const routes = incidentRoutes();
// the foot of the panel and of the file of one incident at the minute now. events: [minute, type]
async function feet({ events = [[0, 'opened']], now = 60, closed = null, story = true, can = 'true', ...more } = {}) {
    const store = memoryStore(), at = (m) => iso(T + m * MIN), clock = Date.now;
    const id = await store.insert({ fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1,
        status: closed === null ? 'open' : 'resolved', opened_at: at(0), last_seen_at: at(1), resolved_at: closed === null ? null : at(closed), resolved_by: closed === null ? null : 'auto', verdict: null, ...more });
    for (const [minute, type] of events) await store.addEvent(id, type, {}, at(minute));
    Date.now = () => T + now * MIN;
    try {
        const page = incidentPage(Date.now()), [row] = await routes.list(store);
        page.set({ asked: [], went: [] });
        page.run(`mtPlayCan = (at) => { asked.push(at); return ${can}; }; mtPlayIncident = (id, at) => went.push(['played', String(id), at, mi.fileId]);`);
        page.show(row, await routes.card(store, id));
        page.run(`${story ? '' : 'incidentsDetail.clear(); mi.seen.clear();'} mi.faultId = id; miFaultView(document.getElementById("mt-fault")); miPaintFile();`);
        const has = (html) => (html.match(/<button[^>]*data-act="twin"[^>]*>[^<]*/) || [''])[0];
        return { page, id, asked: page.run('asked'), panel: has(page.parts['mt-f-foot'].innerHTML), file: has(page.parts['mt-file'].innerHTML), feet: [page.parts['mt-f-foot'].innerHTML, page.parts['mt-file'].innerHTML] };
    } finally { Date.now = clock; }
}

test('the panel and the file of an incident have the button, beside the ones of today and in their look', async () => {
    const { panel, file, feet: [foot, sheet] } = await feet();
    assert.match(panel, /^<button type="button" class="ui-link" .*>Show in the live twin$/);
    assert.match(file, /^<button type="button" class="ui-btn ui-btn-secondary" .*>Show in the live twin$/);
    assert.ok(foot.indexOf('data-act="file"') < foot.indexOf('data-act="twin"') && foot.indexOf('data-act="twin"') < foot.indexOf('data-act="false"'));
    assert.ok(sheet.indexOf('data-act="to-incidents"') < sheet.indexOf('data-act="twin"'));
});

test('no button for a test incident, a time that is not kept, or a history that is not read yet', async () => {
    assert.deepEqual([(await feet({ evidence: { test: true }, fingerprint: 'test:down:kiosk' })), await feet({ can: 'false' }), await feet({ story: false })].map((f) => [f.panel, f.file]), Array(3).fill(['', '']));
});

test('while the story is older than its row the button waits in its place, because the story ends at an older opening', async () => {
    const f = await feet({ events: [[0, 'opened'], [10, 'resolved'], [30, 'reopened']] }), foot = (how) => { f.page.run(how + ' miFaultView(document.getElementById("mt-fault")); miPaintFile();'); return ['mt-f-foot', 'mt-file'].map((part) => (/<button[^>]*data-act="twin"[^>]*>/.exec(f.page.parts[part].innerHTML) || [''])[0]); };
    const off = (html) => / disabled title="Its newest history is not read yet"/.test(html), story = `const story = miData(${f.id});`;
    assert.deepEqual([f.panel, f.file].map(off), [false, false]);
    assert.deepEqual(foot(`{ ${story} story.incident = { ...story.incident, status: 'resolved', resolved_at: '${iso(T + 10 * MIN)}' }; }`).map(off), [true, true], 'read before it came back');
    assert.deepEqual(foot(`{ ${story} story.incident = miIncident(${f.id}); }`).map(off), [false, false]);
    assert.deepEqual(foot(`{ ${story} story.events = story.events.filter((e) => e.type !== 'reopened'); }`).map(off), [true, true], 'its last opening was never written down');
});

test('the buttons hand over the number of their own incident and its newest opening, and the file closes first', async () => {
    const back = { events: [[0, 'opened'], [10, 'resolved'], [30, 'reopened'], [50, 'resolved']], closed: 50 };
    const f = await feet(back);
    assert.deepEqual([...new Set(plain(f.asked))], [T + 30 * MIN]);
    const press = (html) => { const inc = (html.match(/data-inc="(\d+)"/) || [])[1]; f.page.set({ pressed: { target: { closest: () => ({ dataset: { act: 'twin', inc } }) } } }); f.page.run('miAct(pressed)'); };
    f.page.run("mi.faultId = 'another'");
    press(f.file);
    press(f.panel);
    assert.deepEqual(plain(f.page.run('went')), Array(2).fill(['played', String(f.id), T + 30 * MIN, null]));
    f.page.run('mtPlayCan = () => false;');
    press(f.panel);
    assert.equal(f.page.run('went').length, 2, 'the 8 days ran out while the page was open');
});

// ---- what stands on the twin while there is no past moment to show, and in its larger view ----

test('a playback that cannot be read, or that holds nothing, leaves no picture of now under the name of a past moment', async () => {
    const words = (parts) => [...new Set(Object.values(parts).map((v) => v.s + ' ' + v.sub))], at = (answer) => { const p = pageAt(T, answer); p.mt.twinIn = {}; return p; }, end = async (answer) => { const p = at(answer); await p.page.mtPlayStart(); return p; };
    const lost = await end(() => { throw new Error('no answer'); });
    assert.equal(lost.P.say.textContent, 'Cannot reach the server. Go back to live and try again.');
    assert.deepEqual(words(lost.painted.pop()), ['off Could not be read']);
    lost.settle(); // the second in which a load may last without a word is over
    lost.page.mtTwinRepaint(); // a poll that paints the page again
    assert.deepEqual(words(lost.painted.pop()), ['off Could not be read']);
    assert.deepEqual(words((await end(() => ({}))).painted.pop()), ['off Not recorded then']);
    // a load that takes more than a moment
    const slow = at(() => ({})); let go; slow.page.incidentsFetch = () => new Promise((done) => { go = done; });
    const started = slow.page.mtPlayStart();
    assert.equal(slow.painted.length, 0);
    slow.settle();
    assert.deepEqual(words(slow.painted.pop()), ['off Loading']);
    go({ playback: { from: T - DAY, to: T, ...snaps(-10, -5) } });
    await started;
    assert.ok(!words(slow.painted.pop()).includes('off Loading'));
    // the time is over after the playback was left, or after its answer came
    for (const how of ['left', 'read']) {
        const p = at(() => snaps(-10, -5)), run = p.page.mtPlayStart();
        if (how === 'left') p.page.mtPlayEnd(); else await run;
        p.painted.length = 0; p.settle();
        assert.ok(!p.painted.some((parts) => words(parts).includes('off Loading')) && !(p.mt.play && p.mt.play.word), how);
    }
});

test('the larger view says that it shows a past moment, and that the sentence of the band is about now', async () => {
    const p = pageAt(T, () => snaps(-10, -5)), said = () => [p.large['mt-twin-large-title'].textContent, p.large['mt-twin-large-say'].textContent];
    p.page.mtTwinLargeSay();
    assert.deepEqual(said(), ['Live twin', 'Visitors can sign off.']);
    await p.page.mtPlayStart();
    assert.deepEqual(said(), ['Playback of a past moment', 'Now: Visitors can sign off.']);
    p.page.mtPlayEnd();
    assert.deepEqual(said(), ['Live twin', 'Visitors can sign off.']);
});

test('the line under the twin says when the newest check had not found the fault any more, and what its worst moment is', async () => {
    const kiosk = incident(12, 1, 13, 'Kiosk server down (2 checks in a row)', { kind: 'down', subject: 'kiosk' }), checks = (...list) => list.map(([m, status]) => ({ key: 'kiosk', t: T + m * MIN, status }));
    const p = await opened({ ...snaps(-10, -5, 0, 5, 10, 15, 20), health: checks([-5, 'down'], [0, 'down'], [5, 'ok'], [10, 'ok']), incidents: [kiosk] });
    assert.equal(p.P.say.textContent, 'The first saved moment after the incident opened. The newest check then did not find the fault any more. Saved moment 4 of 7 · Feedback could not be read');
    p.page.mtPlayStop('worst');
    assert.deepEqual([(p.at() - T) / MIN, p.P.say.textContent], [0, 'The failed check just before the incident opened. Saved moment 3 of 7 · Feedback could not be read']);
    // the incident had closed by then, so no sentence about its fault: the server can be down again
    p.page.mtPlayStop('after');
    assert.deepEqual([(p.at() - T) / MIN, /did not find the fault/.test(p.P.say.textContent), p.mt.play.pin.away], [20, false, true]);
    const fine = await opened({ ...snaps(-10, -5, 0, 5, 10, 15, 20), health: checks([5, 'ok']), incidents: [incident(12, 1, 13, 'Tablet A01 offline', { detector: 'tablets', kind: 'offline', subject: 'a01' })] });
    fine.page.mtPlayStop('worst');
    assert.match(fine.P.say.textContent, /^No check that was saved while the incident was open found a fault\. Saved moment 4 of 7/);
    fine.mt.play.data.to = T + 12 * MIN;
    fine.page.mtPlayStop('worst');
    assert.match(fine.P.say.textContent, /^No saved check of these 24 hours found a fault, and the incident stayed open after them\. Saved moment 4 of 7/);
});
// <Jun Kai end>
