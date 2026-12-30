// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The incident bars on the time line of Maintenance under a finger: each is at least 24 by 24 px to press, and when several lie under
// one press the page asks which one to open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8').replace(/\r\n/g, '\n');
const css = read('admin.css'), source = read('js', 'maintenanceTimeline.js');

// one part of the page, as far as the choice needs it
const node = (props) => ({ dataset: {}, style: {}, setAttribute(name, value) { this[name] = value; }, addEventListener(type, run) { this[`on${type}`] = run; }, focus() { page.focused = this; }, ...props });
const mark = (id, left, width = 11) => node({ dataset: { mtl: String(id) }, getBoundingClientRect: () => ({ left, right: left + width, width, top: 100, bottom: 111 }) });
const INCIDENTS = { 1: { id: 1, title: 'Kiosk server down', opened_at: '2026-12-24T01:19:00Z', done: true }, 2: { id: 2, title: 'Database <slow>', opened_at: '2026-12-24T01:39:00Z' } };
const page = { opened: [], focused: null, menu: null };
const box = vm.createContext({
    INCIDENTS_LIST_LIMIT: 500, console, window: { innerWidth: 390, innerHeight: 844 },
    document: { body: { appendChild() {} }, createElement: () => { page.menu = node({ offsetWidth: 280, offsetHeight: 130, open: false, showPopover() { this.open = true; }, hidePopover() { this.open = false; }, querySelector: () => node({ first: true }) }); return page.menu; } },
    mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), miIncident: (id) => INCIDENTS[id] || null, miMs: (t) => Date.parse(t), miStamp: (t) => t.slice(11, 16), miDone: (inc) => inc.done === true,
    miEsc: (t) => String(t).replace(/</g, '&lt;'), miNoStop: (t) => t, incidentText: (t) => t, miStr: String, miTimes: String, miEnding: () => ['', ''], miRestartGap: () => '', miIsRestart: () => false, miFixResult: () => 'No fix ran', miOpenFile: (id) => page.opened.push(id)
});
vm.runInContext(`${source}\nmtlShowTip = (rect, html) => { this.tipSaid = html; };
this.line = { mtl, mtlNear, mtlPick, mtlPress, mtlIncTip, MTL_H, MTL_FINGER };`, box);
const { line } = box;
const lay = (...marks) => { line.mtl.el.marks = { querySelectorAll: () => marks, querySelector: (sel) => marks.find((m) => sel.includes(`"${m.dataset.mtl}"`)) || null }; return marks; };
const ids = (list) => [...list].map((m) => m.dataset.mtl).join();

test('a bar is 24 px or more to press, and its edge stays inside the gaps beside the lane', () => {
    const edge = Number(/\.mt-inc::before \{[^}]*inset: -(\d+)px;/.exec(css)[1]), rows = /\.mt-lanes \{[^}]*grid-template-rows: 16px 18px (\d+)px[^;]*; gap: (\d+)px/.exec(css);
    assert.ok(line.MTL_H + 2 * edge >= 24, String(line.MTL_H + 2 * edge));
    assert.ok(line.MTL_H + 2 * edge <= Number(rows[1]) + 2 * Number(rows[2]));
    assert.equal(line.MTL_FINGER * 2, 24);
    // the edge lies under the bars of the same layer, so it never takes the click of the bar beside it
    assert.match(css, /\.mt-inc::before \{[^}]*z-index: -1;/);
    assert.match(css, /\.mt-marks \{ z-index: \d+;/);
});

test('two incidents 20 minutes apart are both under the finger, a third one further on is not', () => {
    const [a, b, far] = lay(mark(1, 100), mark(2, 102), mark(3, 140));
    assert.equal(ids(line.mtlNear(b, 107, line.MTL_FINGER)), '2,1');
    assert.equal(ids(line.mtlNear(a, 101, 0)), '1');
    assert.equal(ids(line.mtlNear(far, 145, line.MTL_FINGER)), '3');
});

test('beside a bar: the mouse means the bar it is on, a finger can mean both', () => {
    const [, b] = lay(mark(1, 100), mark(2, 118));
    assert.equal(ids(line.mtlNear(b, 120, 0)), '2');
    assert.equal(ids(line.mtlNear(b, 120, line.MTL_FINGER)), '2,1');
});

test('a press on the free edge of one bar that lies on another bar means the other bar', () => {
    const [a, b] = lay(mark(1, 100), mark(2, 113));
    assert.equal(ids(line.mtlNear(a, 114, 0)), '2'); // the edge of the first one, which has the keyboard and so lies on top
    assert.equal(ids(line.mtlNear(b, 109, 0)), '1');
    assert.equal(ids(line.mtlNear(b, 126, 0)), '2'); // nothing else is drawn there
    line.mtlIncTip(a, 114);
    assert.match(box.tipSaid, /Database &lt;slow>/); // the tip names the one that a click opens
    page.opened = [];
    line.mtlPress(a, { detail: 1, clientX: 114, pointerType: 'mouse' });
    assert.deepEqual(page.opened, ['2']);
});

test('a long bar under another one is offered where both lie, and not to a finger beside it; pressed itself it is the first', () => {
    const [long, short] = lay(mark(1, 50, 200), mark(2, 100));
    assert.equal(ids(line.mtlNear(short, 105, 0)), '2,1');
    // two incidents that have been open for days, begun 20 minutes apart: the lower one shows 2 px of itself
    const [, upper] = lay(mark(1, 50, 200), mark(2, 52, 198));
    assert.equal(ids(line.mtlNear(upper, 150, 0)), '2,1');
    const [, beside] = lay(mark(1, 50, 200), mark(2, 255));
    assert.equal(ids(line.mtlNear(beside, 258, line.MTL_FINGER)), '2');
    lay(long, short);
    assert.equal(ids(line.mtlNear(long, 90, line.MTL_FINGER)), '1,2');
});

test('a press: a finger on two bars asks, the mouse beside the second bar and the keyboard open the one they are on', () => {
    const press = (m, event) => { page.opened = []; if (page.menu) page.menu.open = false; line.mtlPress(m, event); return page.menu && page.menu.open ? 'asks' : page.opened.join(); };
    const [a, b] = lay(mark(1, 100), mark(2, 118));
    assert.equal(press(b, { detail: 1, clientX: 120, pointerType: 'touch' }), 'asks');
    assert.equal(press(b, { detail: 1, clientX: 120, pointerType: 'mouse' }), '2');
    assert.equal(press(a, { detail: 0, clientX: 0, pointerType: '' }), '1');
    const [c, d] = lay(mark(1, 100), mark(2, 102));
    assert.equal(press(d, { detail: 1, clientX: 107, pointerType: 'mouse' }), 'asks'); // the mouse too, when both lie under it
    assert.equal(press(c, { detail: 0, clientX: 107, pointerType: '' }), '1');
});

test('the tip says before the press that it opens a choice, and for the keyboard that it opens the file', () => {
    const [, b] = lay(mark(1, 100), mark(2, 102));
    line.mtlIncTip(b, 107);
    assert.match(box.tipSaid, /Click to choose which one to open\./);
    line.mtlIncTip(b);
    assert.match(box.tipSaid, /Click to open its file\./);
    const [alone] = lay(mark(1, 100));
    line.mtlIncTip(alone, 105);
    assert.match(box.tipSaid, /Click to open its file\./);
});

test('the choice names every incident with its time and state, the newest first, and opens the pressed one from its mark', () => {
    const [a, b] = lay(mark(1, 370), mark(2, 372));
    page.opened = [];
    line.mtlPick(b, [b, a]);
    assert.equal(page.menu.open, true);
    assert.equal(page.menu['aria-label'], '2 incidents at this place');
    const rows = [...page.menu.innerHTML.matchAll(/<button type="button" data-pick="(\d+)"><b>([^<]*)<\/b>([^<]*(?:&lt;)?[^<]*)<\/button>/g)].map((m) => m.slice(1).join(' '));
    assert.deepEqual(rows, ['2 01:39, open Database &lt;slow>', '1 01:19, closed Kiosk server down']);
    assert.equal(page.menu.style.left, `${390 - 280 - 8}px`); // inside the window
    page.menu.onclick({ target: { closest: () => ({ dataset: { pick: '1' } }) } });
    assert.deepEqual(page.opened, ['1']);
    assert.equal(page.menu.open, false);
    assert.equal(page.focused, a); // the file gives the keyboard back to this mark
});

test('the menu closes on Escape and when Tab leaves it, and the keyboard is on the bar of the same incident, also when the bars were drawn again', () => {
    const [a, b] = lay(mark(1, 370), mark(2, 372)), lines = [node({ line: 1 }), node({ line: 2 })];
    const key = (name, target, shiftKey = false) => { let stopped = false; page.menu.onkeydown({ key: name, shiftKey, target, preventDefault() { stopped = true; } }); return [page.menu.open, stopped]; };
    const open = () => { line.mtlPick(b, [b, a]); page.menu.querySelectorAll = () => lines; page.focused = null; };
    open();
    const [, again] = lay(mark(1, 370), mark(2, 372)); // drawn again meanwhile
    assert.deepEqual(key('Escape', lines[0]), [false, true]);
    assert.equal(page.focused, again);
    open();
    assert.deepEqual(key('Tab', lines[0]), [true, false]); // to the second line
    assert.equal(page.focused, null);
    assert.deepEqual(key('Tab', lines[1]), [false, false]); // the browser goes on from the bar
    assert.equal(page.focused, again);
    open();
    assert.deepEqual(key('Tab', lines[0], true), [false, true]);
    assert.equal(page.focused, again);
    // its bar is gone from the time line: the other one under the same press
    open();
    const [left] = lay(mark(1, 370));
    key('Escape', lines[0]);
    assert.equal(page.focused, left);
    // and none is left: nothing takes the keyboard
    lay(a, b);
    open();
    lay();
    key('Escape', lines[0]);
    assert.equal(page.focused, null);
});

test('the tip follows the pointer along one bar, and the name of an open incident says that it is', () => {
    const [long] = lay(mark(1, 50, 200), mark(2, 100));
    line.mtlIncTip(long, 60);
    assert.match(box.tipSaid, /Click to open its file\./);
    line.mtlIncTip(long, 104);
    assert.match(box.tipSaid, /Click to choose which one to open\./);
    line.mtlIncTip(long, 95, line.MTL_FINGER);
    assert.match(box.tipSaid, /Click to choose which one to open\./);
    assert.match(source, /\['pointerover', 'pointermove'\]\.forEach\(\(type\) => E\.marks\.addEventListener\(type/);
    assert.match(source, /\(miDone\(inc\) \? '' : 'Still open\. '\)/);
});

test('bars that the newest list no longer knows are not offered, and one alone opens at once', () => {
    const [a, gone] = lay(mark(1, 200), mark(9, 202));
    page.opened = [];
    page.menu.open = false;
    line.mtlPick(a, [a, gone]);
    assert.deepEqual(page.opened, ['1']);
    assert.equal(page.menu.open, false);
});

test('near the foot of the window the choice opens above the bar', () => {
    const [a, b] = lay(mark(1, 200), mark(2, 202));
    box.window.innerHeight = 200;
    line.mtlPick(b, [b, a]);
    assert.equal(page.menu.style.top, '8px');
    box.window.innerHeight = 844;
    line.mtlPick(b, [b, a]);
    assert.equal(page.menu.style.top, '119px');
});
// <Jun Kai end>
