// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Edit mode of the Dashboard: the numbers go on every 30 seconds while widgets are arranged, and a click with a slip of the
// hand does not leave the board in edit mode. The page is made up in helpers/dashboardPage.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dashboard, Part, words, settle } = require('./helpers/dashboardPage');

test('the numbers go on every 30 seconds in edit mode, and in the open gallery', async () => {
    const p = await dashboard();
    assert.equal(p.every, 30000);
    assert.match(p.said('kiosk'), /Open the kiosk page is open/);
    p.press('wg-edit');
    assert.ok(p.editing());
    Object.assign(p, { today: 19, kiosk: { kiosk_running: false, kiosk: { open: true } } });
    await p.tick();
    assert.match(p.said('kiosk'), /Stopped the kiosk server is not answering/);
    assert.match(p.said('today'), /^Feedback today 19 /);
    // the blue Done of the gallery closes the gallery and leaves edit mode on
    p.press('wg-add');
    p.today = 23;
    await p.tick();
    assert.match(p.said('today'), /^Feedback today 23 /);
    p.press('wg-gallery-done');
    assert.ok(p.editing());
    p.today = 31;
    await p.tick();
    assert.match(p.said('today'), /^Feedback today 31 /);
});

test('the open gallery asks for its own numbers too, and only its pictures change', async () => {
    const p = await dashboard();
    p.press('wg-edit');
    p.press('wg-add');
    await settle();
    const drawn = p.tiles.drawn, row = p.tiles.rows['.wg-tile'], tile = (type) => row.find((t) => t.dataset.type === type);
    p.asked.length = 0;
    p.today = 47;
    await p.tick();
    assert.ok(p.asked.some((url) => url.includes('journey-passport')), 'a widget that is not on the board');
    assert.equal(p.tiles.drawn, drawn, 'the tiles with their buttons stay');
    assert.equal(p.tiles.rows['.wg-tile'], row);
    assert.match(words(tile('today').querySelector('.wg-inner').innerHTML), /^Feedback today 47 /);
    assert.equal(tile('actions').querySelector('.wg-inner').drawn, 0, 'a picture without new numbers is left alone');
});

test('while a widget is held nothing changes, and the round it missed is made up for when it is let go', async () => {
    const p = await dashboard(), corner = () => Object.assign(new Part('corner'), { closest: (sel) => (sel === '.wg' ? p.widget('today') : sel === '.wg-resize' ? {} : null) });
    p.press('wg-edit');
    let was = 12;
    for (const [how, target, dx] of [['pressed', null, 0], ['dragged', null, 30], ['pulled by its corner', corner(), 30]]) {
        p.down('today', p.cell(0), 'mouse', target);
        if (dx) p.move({ x: p.cell(0).x + dx, y: p.cell(0).y });
        p.asked.length = 0;
        p.today = was + 7;
        await p.tick();
        assert.deepEqual([p.asked.length, p.said('today').startsWith(`Feedback today ${was} `)], [0, true], how);
        p.up('today');
        await settle();
        was += 7;
        assert.ok(p.said('today').startsWith(`Feedback today ${was} `), `${how}: ${p.said('today')}`);
    }
    // nothing was missed any more, so the next release asks for nothing
    p.asked.length = 0;
    p.down('today', p.cell(0));
    p.up('today');
    await settle();
    assert.equal(p.asked.length, 0);
});

test('a click with a slip of the hand ends edit mode again, saves nothing and opens nothing', async () => {
    const p = await dashboard();
    for (const [dx, dy] of [[6, 0], [-9, 4], [0, 14]]) {
        p.down('month', p.cell(1));
        p.move({ x: p.cell(1).x + dx, y: p.cell(1).y + dy });
        assert.ok(p.editing(), 'the widget is picked up');
        // the click lands on an open incident
        p.up('month', Object.assign(new Part('row'), { closest: (sel) => (sel === '.wg' ? p.widget('month') : sel === '[data-open-incident]' ? { dataset: { openIncident: '31' } } : null) }));
        assert.equal(p.editing(), false, `${dx}, ${dy}`);
    }
    p.pass(1000);
    assert.deepEqual([p.saved, p.opened], [[], []]);
    // a click that stays where it is still opens the page
    p.down('month', p.cell(1));
    p.move({ x: p.cell(1).x + 5, y: p.cell(1).y });
    p.up('month');
    assert.deepEqual([p.editing(), p.opened], [false, ['feedback-data']]);
});

test('"Open" beside a topic shows its answers on the Feedback page, from the row and from the line under the title', async () => {
    const p = await dashboard(), row = (id) => Object.assign(new Part('row'), { closest: (sel) => (sel === '.wg' ? p.widget('month') : sel === '[data-open-incident]' ? { dataset: { openIncident: id } } : null) });
    for (const id of ['feedback:food', 'feedback:', 'emails-left', '31']) p.send(p.board, 'click', { target: row(id), detail: 1 });
    const go = p.get('wg-answer').querySelector('button'), alert = { id: 'x', severity: 'medium', title: 'More answers about food this week', message: '2 of them read as negative.' };
    for (const [open, words] of [['feedback:food', 'Read the answers'], ['emails-left', 'Show the next step'], ['page:visitor-archive', 'Open its page']]) { p.alerts = [{ ...alert, open }]; await p.tick(); assert.deepEqual([go.hidden, go.textContent, go.dataset.incident], [false, words, open]); }
    for (const id of ['feedback:food', '31', '']) { go.dataset.incident = id; p.send(go, 'click'); }
    assert.deepEqual(p.opened, ['feedback of the week with "food"', 'feedback of the week with ""', 'incident emails-left', 'incident 31', 'feedback of the week with "food"', 'incident 31', 'incident ']);
});

test('a widget that was moved stays in its new place, in edit mode, and is saved', async () => {
    const p = await dashboard();
    p.down('today', p.cell(0));
    p.move({ x: p.cell(0).x + 10, y: p.cell(0).y });
    p.move(p.cell(1));
    p.move(p.cell(1));
    p.up('today');
    assert.ok(p.editing());
    p.pass(1000);
    await settle();
    assert.deepEqual(p.saved, ['month,today,kiosk']);
});

test('a small movement in edit mode, and a long press, leave edit mode on', async () => {
    const p = await dashboard();
    p.press('wg-edit');
    p.down('today', p.cell(0));
    p.move({ x: p.cell(0).x + 9, y: p.cell(0).y });
    p.up('today');
    assert.ok(p.editing());
    p.key('Escape');
    assert.equal(p.editing(), false);
    p.down('today', p.cell(0));
    p.pass(480);
    p.up('today');
    assert.ok(p.editing());
    p.pass(1000);
    assert.deepEqual([p.saved, p.opened], [[], []]);
});
// <Jun Kai end>
