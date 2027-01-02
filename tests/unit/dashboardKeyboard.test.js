// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Dashboard without a mouse: the keyboard stays where it was when a widget is added, removed or put back, a screen reader
// hears what changed, and the message with Undo waits for whoever is on it. The page is made up in helpers/dashboardPage.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dashboard, settle } = require('./helpers/dashboardPage');

const at = (p) => { const el = p.focused(); return !el ? 'nothing' : el.isWidget ? el.dataset.type : el.id || el.name; };
const gallery = async () => { const p = await dashboard(); p.enter(p.get('wg-edit')); p.enter(p.get('wg-add')); await settle(); return p; };

test('Enter on Add keeps the keyboard on the same button of the gallery, for several widgets one after another', async () => {
    const p = await gallery(), drawn = p.tiles.drawn;
    for (const [i, type] of ['leaves', 'pledges', 'daily', 'needs'].entries()) {
        const button = p.tileButton(type);
        assert.deepEqual([button.attributes['aria-pressed'], button.attributes['aria-label'], button.innerHTML], ['false', `Add ${{ leaves: 'Leaves', pledges: 'Pledges', daily: 'Daily leaves and pledges', needs: 'Needs you' }[type]}`, 'Add']);
        p.enter(button);
        p.paint();
        assert.equal(p.focused(), button, type);
        assert.equal(p.tileButton(type), button, 'and it is still the button of the page');
        assert.deepEqual([button.attributes['aria-pressed'], button.innerHTML, button.classList.contains('is-on')], ['true', 'Added', true]);
        assert.ok(p.widget(type), 'it is on the board');
        assert.match(p.spoken(), new RegExp(`${4 + i} widgets are on your dashboard\\.$`));
    }
    assert.equal(p.tiles.drawn, drawn, 'no tile is drawn again');
    p.pass(1000);
    await settle();
    assert.deepEqual(p.saved, ['today,month,kiosk,leaves,pledges,daily,needs']);
});

test('a screen reader hears what was added and to which size, and what was taken off again', async () => {
    const p = await gallery();
    p.enter(p.tileButton('trends'));
    assert.equal(p.spoken(), 'Feedback trends added, size Extra large. 4 widgets are on your dashboard.');
    p.enter(p.tileButton('trends'));
    assert.equal(p.spoken(), 'Feedback trends removed. 3 widgets are on your dashboard.');
    assert.equal(p.focused(), p.tileButton('trends'));
    for (const type of ['today', 'month']) p.enter(p.tileButton(type));
    assert.equal(p.spoken(), 'This month removed. 1 widget is on your dashboard.');
});

test('a key that is held down on Add adds once', async () => {
    const p = await gallery();
    p.tileButton('leaves').focus();
    assert.ok(!p.key('Enter').prevented, 'the first press works');
    assert.ok(p.key('Enter', { repeat: true }).prevented);
    assert.ok(!p.key('Tab', { repeat: true }).prevented, 'other keys go on');
});

test('the keyboard goes into the gallery it opened, stays on the group it picked, and comes back when the gallery closes', async () => {
    const p = await gallery();
    assert.equal(at(p), 'wg-search');
    const group = p.get('wg-cats').querySelectorAll('[data-cat]').find((b) => b.dataset.cat === 'kiosk');
    p.enter(group);
    assert.equal(p.focused().dataset.cat, 'kiosk');
    assert.notEqual(p.focused(), group, 'the group was drawn again');
    p.key('Escape');
    assert.deepEqual([at(p), p.editing()], ['wg-add', true]);
    // with the mouse the keyboard is left where it is
    p.press('wg-add');
    assert.equal(at(p), 'wg-add');
});

test('Escape ends edit mode and gives the keyboard to "Edit widgets", or to the widget it was on', async () => {
    const p = await dashboard();
    p.enter(p.get('wg-edit'));
    assert.equal(at(p), 'wg-done');
    p.key('Escape');
    assert.deepEqual([at(p), p.editing()], ['wg-edit', false]);
    p.enter(p.get('wg-edit'));
    p.widget('month').querySelector('.wg-remove').focus();
    p.key('Escape');
    assert.deepEqual([at(p), p.editing()], ['month', false]);
});

test('a widget that was removed with the keyboard hands it to the next one, F6 leads to Undo and Undo leads back', async () => {
    const p = await dashboard();
    p.enter(p.get('wg-edit'));
    p.enter(p.widget('today').querySelector('.wg-remove'));
    assert.equal(at(p), 'month');
    assert.match(p.message.innerHTML, /^<span>Removed Feedback today<\/span><button [^>]*aria-keyshortcuts="F6">Undo<\/button><kbd>F6<\/kbd>$/);
    assert.ok(p.key('F6').prevented);
    assert.equal(p.focused(), p.message.querySelector('button'));
    p.key('F6');
    assert.equal(at(p), 'month', 'F6 goes there and back');
    p.key('F6');
    p.enter(p.message.querySelector('button'));
    assert.deepEqual([at(p), p.message.classList.contains('is-on')], ['today', false]);
    p.pass(1000);
    await settle();
    assert.deepEqual(p.saved, ['today,month,kiosk']);
    // the last one of the order hands it to the one before, and the empty board to "Add widgets"
    for (const [type, next] of [['kiosk', 'month'], ['month', 'today'], ['today', 'wg-add']]) {
        p.enter(p.widget(type).querySelector('.wg-remove'));
        assert.equal(at(p), next);
    }
});

test('a held Enter on "Remove widget" removes one widget and does not open the page of the next', async () => {
    const p = await dashboard();
    p.send(p.widget('today'), 'contextmenu', { clientX: 5, clientY: 5 });
    p.enter(p.menu().querySelectorAll('[data-act]').find((b) => b.dataset.act === 'remove'));
    assert.equal(at(p), 'month');
    p.key('Enter', { repeat: true });
    assert.deepEqual(p.opened, []);
    p.key('Enter');
    assert.deepEqual(p.opened, ['feedback-data']);
});

test('with the mouse the message is as it was, and nothing takes the keyboard', async () => {
    const p = await dashboard();
    p.press('wg-edit');
    const was = p.focused(), button = p.widget('today').querySelector('.wg-remove');
    p.send(button, 'click', { detail: 1 });
    assert.equal(p.focused(), was);
    assert.match(p.message.innerHTML, /Undo<\/button>$/);
});

test('the message with Undo stays 10 s, and as long as the pointer or the keyboard is on it', async () => {
    const p = await dashboard(), on = () => p.message.classList.contains('is-on'), again = () => { p.enter(p.widget('today').querySelector('.wg-remove')); p.paint(); };
    again();
    p.pass(9900);
    assert.ok(on());
    p.pass(200);
    assert.equal(on(), false);
    // the pointer rests on it, and it goes its whole time after the pointer has left
    p.press('wg-edit'); p.press('wg-add'); p.enter(p.tileButton('today')); p.press('wg-gallery-done'); again();
    p.pass(5000);
    p.send(p.message, 'pointerenter');
    p.pass(60000);
    assert.ok(on());
    p.send(p.message, 'pointerleave');
    p.pass(9900);
    assert.ok(on());
    p.pass(200);
    assert.equal(on(), false);
    p.press('wg-add'); p.enter(p.tileButton('today')); p.press('wg-gallery-done'); again();
    // the keyboard is on it
    p.key('F6');
    p.pass(60000);
    assert.ok(on());
    p.send(p.message, 'pointerenter'); p.send(p.message, 'pointerleave');
    p.pass(60000);
    assert.ok(on(), 'the pointer that leaves does not send it away under the keyboard');
    p.key('F6');
    p.pass(0);
    p.pass(9900);
    assert.ok(on());
    p.pass(200);
    assert.equal(on(), false);
    assert.ok(!p.key('F6').prevented, 'without a message F6 is the browser\'s');
});

test('Escape on the message puts it away and nothing else', async () => {
    const p = await dashboard();
    p.enter(p.get('wg-edit'));
    p.enter(p.widget('month').querySelector('.wg-remove'));
    p.key('F6');
    p.key('Escape');
    assert.deepEqual([p.message.classList.contains('is-on'), p.editing(), at(p)], [false, true, 'kiosk']);
});

test('a message does not cover the gallery that opens after it', async () => {
    const p = await dashboard();
    p.enter(p.get('wg-edit'));
    p.enter(p.widget('month').querySelector('.wg-remove'));
    assert.equal(p.message.classList.contains('is-high'), false);
    p.press('wg-add');
    assert.ok(p.message.classList.contains('is-high'));
    p.press('wg-gallery-done');
    assert.equal(p.message.classList.contains('is-high'), false);
});
// <Jun Kai end>
