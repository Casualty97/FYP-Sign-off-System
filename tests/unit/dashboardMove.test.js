// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Moving a widget of the Dashboard without dragging: the arrow keys in edit mode, and "Move widget" in the menu with its four
// arrows for a finger. The page is made up in helpers/dashboardPage.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dashboard, settle } = require('./helpers/dashboardPage');

const at = (p) => { const el = p.focused(); return !el ? 'nothing' : el.isWidget ? el.dataset.type : el.id || el.name; };
// 6 columns: today, month, leaves, pledges and the wide kiosk card on top, then trends and needs, then daily and breakdown
const BOARD = [['today', 'S'], ['month', 'S'], ['leaves', 'S'], ['pledges', 'S'], ['kiosk', 'M'], ['trends', 'XL'], ['needs', 'L'], ['daily', 'L'], ['breakdown', 'M']].map(([type, size]) => ({ type, size }));
const order = (p) => p.board.children.filter((el) => el.className === 'wg').map((el) => el.dataset.type).join();
const saved = async (p) => { p.pass(1000); await settle(); return p.saved.at(-1); };
async function editing(more) { const p = await dashboard({ layout: BOARD, ...more }); p.enter(p.get('wg-edit')); return p; }
const place = (p, type) => /translate3d\(([\d.]+)px,([\d.]+)px/.exec(p.widget(type).style.transform).slice(1).map(Number);
const ARROW = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };
const menuEntry = (p, type, act) => { p.send(p.widget(type), 'contextmenu', { clientX: 5, clientY: 5 }); return p.menu().querySelectorAll('[data-act]').find((b) => b.dataset.act === act); };
const bar = (p, way) => p.get('wg-move').querySelectorAll('[data-way]').find((b) => b.dataset.way === way);

test('an arrow key moves the widget one place, at once, and the keyboard stays on it', async () => {
    const p = await editing();
    p.widget('today').focus();
    assert.ok(p.key('ArrowRight').prevented, 'the page does not scroll');
    assert.equal(at(p), 'today');
    p.paint();
    assert.deepEqual([place(p, 'today')[0], place(p, 'month')[0]], [186, 0], 'the other one made room, without a slide');
    assert.equal(p.spoken(), 'Feedback today is now at place 2 of 9.');
    p.key('ArrowRight');
    assert.equal(at(p), 'today');
    // a name that changed too would be read out beside this line, which says the same
    assert.deepEqual([p.widget('today').attributes['aria-label'], p.spoken()], ['Feedback today widget. Move it with the arrow keys.', 'Feedback today is now at place 3 of 9.']);
    assert.equal(await saved(p), order(p), 'Tab goes through the widgets in the saved order');
});

// what the board looks like at every scroll
function atScroll(p) {
    const seen = [], { style } = p.board;
    Object.defineProperty(p, 'scrolled', { get: () => 0, set() { seen.push([style.transition, style.marginBottom || '']); } });
    return seen;
}
test('a board that gets a row longer has its whole height before the page scrolls to the widget', async () => {
    const p = await editing({ width: 360 }), seen = atScroll(p);
    p.board.getBoundingClientRect = () => ({ left: 0, top: -500, right: 360, bottom: 2000, width: 360, height: 2500 });
    p.widget('breakdown').focus();
    p.key('ArrowUp'); p.key('ArrowDown');
    assert.deepEqual(seen, [['none', ''], ['none', '']], 'no easing of the height');
    assert.equal(p.board.style.transition, '', 'other changes of the height still ease');
    // Delete on a widget and Undo with the keyboard scroll the same way
    p.enter(p.widget('breakdown').querySelector('.wg-remove'));
    p.enter(p.message.querySelectorAll('button')[0] || p.message.querySelector('button'));
    assert.ok(seen.length > 2 && seen.every(([transition]) => transition === 'none'), JSON.stringify(seen));
});

test('the board has room under it while the bar of "Move widget" is open, so the last widget can stand above the bar', async () => {
    const p = await dashboard({ layout: BOARD, width: 360 }), seen = atScroll(p);
    p.get('wg-move').offsetHeight = 91; // on a phone it has two lines
    p.board.getBoundingClientRect = () => ({ left: 0, top: -500, right: 360, bottom: 2000, width: 360, height: 2500 });
    p.send(menuEntry(p, 'breakdown', 'move'), 'click', { detail: 1 });
    assert.deepEqual(seen, [['none', '133px']], 'the bar, 28 px to the edge of the window and 14 px to the widget, before the page scrolls');
    p.send(bar(p, 'up'), 'click', { detail: 1 });
    assert.equal(p.board.style.marginBottom, '133px');
    p.key('Escape');
    assert.equal(p.board.style.marginBottom, '');
});

test('there is no slide after an arrow key, also when the widgets move', async () => {
    const p = await editing({ moves: true });
    for (let i = 0; i < 3; i++) p.paint();
    const before = place(p, 'today')[0];
    p.widget('today').focus();
    p.key('ArrowRight');
    p.paint();
    assert.deepEqual([before, place(p, 'today')[0], place(p, 'month')[0]], [0, 186, 0]);
});

test('the saved order after an arrow key is the one after a drag to the same place', async () => {
    for (const [type, way] of [['today', 'right'], ['kiosk', 'left'], ['pledges', 'right'], ['kiosk', 'down'], ['needs', 'up'], ['daily', 'up'], ['breakdown', 'up'], ['trends', 'down']]) {
        const keys = await editing(), hand = await editing();
        keys.widget(type).focus();
        keys.key(ARROW[way]);
        keys.paint(); hand.paint();
        const [x, y] = place(keys, type), [x0, y0] = place(hand, type), from = hand.cell(0);
        hand.down(type, { x: x0 + from.x, y: y0 + from.y });
        hand.move({ x: x0 + from.x + 7, y: y0 + from.y });
        hand.move({ x: x + from.x, y: y + from.y });
        hand.up(type);
        const after = await saved(keys);
        assert.ok(after && after !== BOARD.map((w) => w.type).join(), `${type} ${way} moved`);
        assert.equal(after, await saved(hand), `${type} ${way}`);
        assert.equal(order(hand), await saved(hand), 'and after the drag Tab follows too');
    }
});

test('the arrow back undoes the last step, as often as there were steps', async () => {
    const p = await editing(), start = order(p);
    p.widget('kiosk').focus();
    const ways = ['down', 'down', 'left'], seen = [start];
    for (const way of ways) { p.key(ARROW[way]); seen.push(order(p)); }
    assert.equal(new Set(seen).size, 4);
    for (const way of ways.reverse()) { seen.pop(); p.key(ARROW[{ up: 'down', down: 'up', left: 'right' }[way]]); assert.equal(order(p), seen.at(-1)); }
    assert.equal(await saved(p), start);
});

test('after a widget got another size the arrow back is a new step, not an undo', async () => {
    const p = await editing();
    p.widget('kiosk').focus();
    for (const way of ['down', 'down']) p.key(ARROW[way]);
    const before = order(p);
    p.send(p.widget('today'), 'contextmenu', { clientX: 5, clientY: 5 });
    p.send(p.menu().querySelectorAll('[data-size]').find((b) => b.dataset.size === 'M'), 'click', { detail: 1 });
    p.widget('kiosk').focus();
    p.key('ArrowUp');
    p.paint();
    const list = (names) => names.split(',').map((type) => ({ id: type, size: type === 'today' ? 'M' : BOARD.find((w) => w.type === type).size }));
    assert.equal(order(p), p.pack.step(list(before), 'kiosk', 'up', p.metrics).map((it) => it.id).join());
});

test('the arrow back of one widget does not undo the step of another', async () => {
    const p = await editing();
    p.widget('today').focus();
    p.key('ArrowRight');
    const after = order(p);
    p.widget('month').focus();
    p.key('ArrowLeft');
    assert.deepEqual([order(p), p.spoken()], [after, 'This month cannot go further to the left.']);
});

test('at the edge of the board nothing moves, nothing is saved, and it is said', async () => {
    const p = await editing();
    p.widget('today').focus();
    for (const [way, words] of [['left', 'to the left'], ['up', 'up']]) {
        assert.ok(p.key(ARROW[way]).prevented);
        assert.equal(p.spoken(), `Feedback today cannot go further ${words}.`);
    }
    await saved(p);
    assert.deepEqual(p.saved, []);
});

test('the arrow keys stay the ones of the browser outside edit mode, with another key held, and off a widget', async () => {
    const p = await dashboard({ layout: BOARD });
    p.widget('today').focus();
    assert.ok(!p.key('ArrowRight').prevented);
    assert.equal(p.widget('today').attributes['aria-label'], 'Feedback today widget');
    p.enter(p.get('wg-edit'));
    p.widget('today').focus();
    for (const held of ['ctrlKey', 'altKey', 'shiftKey', 'metaKey']) assert.ok(!p.key('ArrowRight', { [held]: true }).prevented, held);
    p.widget('today').querySelector('.wg-remove').focus();
    assert.ok(!p.key('ArrowRight').prevented);
    p.key('Escape');
    assert.equal(p.widget('today').attributes['aria-label'], 'Feedback today widget');
    await saved(p);
    assert.deepEqual(p.saved, []);
});

test('"Move widget" in the menu opens a bar with four arrows, for a finger: it starts edit mode and Done ends both', async () => {
    const p = await dashboard({ layout: BOARD, width: 360 });
    p.send(menuEntry(p, 'month', 'move'), 'click', { detail: 1 });
    const el = p.get('wg-move');
    assert.deepEqual([p.editing(), el.classList.contains('is-on'), el.attributes['aria-label'], at(p), p.widget('month').classList.contains('is-moving')], [true, true, 'Move This month', 'month', true]);
    assert.deepEqual(['left', 'right', 'up', 'down'].map((way) => [bar(p, way).attributes['aria-label'], bar(p, way).attributes['aria-disabled']]),
        [['Move to the left', 'false'], ['Move to the right', 'true'], ['Move up', 'true'], ['Move down', 'false']], 'in the right column of the first row');
    const pressed = bar(p, 'left');
    p.send(pressed, 'click', { detail: 1 });
    assert.equal(bar(p, 'left'), pressed, 'the pressed arrow stays, so it can be pressed again');
    assert.deepEqual([bar(p, 'left').attributes['aria-disabled'], bar(p, 'right').attributes['aria-disabled']], ['true', 'false']);
    assert.match(await saved(p), /^month,today,/);
    p.send(p.get('wg-move').querySelectorAll('[data-done]')[0], 'click', { detail: 1 });
    assert.deepEqual([p.editing(), el.classList.contains('is-on'), p.widget('month').classList.contains('is-moving')], [false, false, false]);
});

test('Escape ends the move first, and edit mode that was there before stays', async () => {
    const p = await editing();
    p.enter(menuEntry(p, 'today', 'move'));
    assert.deepEqual([at(p), p.spoken()], ['today', 'Move Feedback today with the arrow keys. Escape ends it.']);
    p.key('ArrowRight');
    bar(p, 'right').focus();
    p.key('ArrowRight');
    assert.match(await saved(p), /^month,leaves,today,/, 'the arrow keys work on the bar too');
    p.key('Escape');
    assert.deepEqual([p.get('wg-move').classList.contains('is-on'), p.editing(), at(p)], [false, true, 'today']);
    p.key('Escape');
    assert.equal(p.editing(), false);
    // started from the menu alone, one Escape ends both
    p.enter(menuEntry(p, 'today', 'move'));
    p.key('Escape');
    assert.deepEqual([p.editing(), at(p)], [false, 'today']);
});

test('whatever else is done with the board ends the move', async () => {
    const open = (p) => p.get('wg-move').classList.contains('is-on');
    for (const [what, act] of Object.entries({
        drag: (p) => { p.down('month', p.cell(1)); p.move({ x: p.cell(1).x + 9, y: p.cell(1).y }); }, resize: (p) => p.down('month', p.cell(1), 'mouse', p.widget('month').querySelector('.wg-resize')),
        gallery: (p) => p.press('wg-add'), reset: (p) => p.press('wg-reset'), done: (p) => p.press('wg-done'), remove: (p) => p.enter(p.widget('today').querySelector('.wg-remove'))
    })) {
        const p = await editing();
        p.enter(menuEntry(p, 'today', 'move'));
        assert.ok(open(p), what);
        act(p);
        assert.equal(open(p), false, what);
    }
    // an arrow key on another widget goes on with that one
    const p = await editing();
    p.enter(menuEntry(p, 'today', 'move'));
    p.widget('kiosk').focus();
    p.key('ArrowLeft');
    assert.deepEqual([open(p), p.get('wg-move').attributes['aria-label'], at(p)], [true, 'Move Kiosk', 'kiosk']);
    assert.equal(p.widget('today').classList.contains('is-moving'), false);
});

test('a board with one widget has no "Move widget"', async () => {
    const p = await dashboard({ layout: [{ type: 'today', size: 'S' }] });
    assert.equal(menuEntry(p, 'today', 'move'), undefined);
    assert.ok(menuEntry(p, 'today', 'remove'));
});

test('a widget that is put back with Undo stands in its old place of the Tab order', async () => {
    const p = await editing(), start = order(p);
    for (const gone of [false, true]) {
        p.enter(p.widget('month').querySelector('.wg-remove'));
        if (gone) { p.paint(); assert.equal(p.widget('month'), undefined, 'it has faded out'); }
        p.key('F6');
        p.enter(p.focused());
        assert.deepEqual([order(p), at(p)], [start, 'month']);
    }
});

test('with less motion the dashes of edit mode do not hide where the keyboard is', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.css'), 'utf8');
    const dashes = [...css.matchAll(/^\s*(\S[^{}]*?) \{ outline: 2px dashed var\(--wg-line\)/gm)].map((m) => m[1]);
    assert.deepEqual(dashes, ['.wg-editing .wg:not(:focus-visible):not(.is-moving) .wg-inner']);
});

test('the line under the title names the keys for somebody who started edit mode with one', async () => {
    const p = await editing(), line = () => p.get('dashboard-updated').textContent;
    assert.equal(line(), 'Go to a widget with Tab and move it with the arrow keys. Shift F10 on it opens its menu.');
    p.key('Escape');
    p.press('wg-edit');
    assert.equal(line(), 'Drag a widget to move it, pull its corner to resize it, or right click it for more.');
});
// <Jun Kai end>
