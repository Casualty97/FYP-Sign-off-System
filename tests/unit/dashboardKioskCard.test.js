// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Kiosk card of the Dashboard never cuts its sentence at the edge of the card. The two states beside the sentence give way
// first, and only a small card takes a shorter sentence. The room is worked out without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { textWidth, linesOf, pen } = require('./helpers/letterWidths');
const FILE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/dashboardWidgets.js'), 'utf8');
const BY = { open: false, closedBy: 'Weekend and holidays' }, HOURS = { open: false, opensAt: 'Tomorrow 8:00 am' };
const AGAIN = 'no policy opens it again', BOTH = 'the kiosk server is not answering, and the kiosk is closed in off hours, opens tomorrow 8:00 am';

async function card(answer, silentAfter) {
    let lost = false;
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance, uiIcon: () => '', escapeHtmlSafe: (v) => String(v).replace(/"/g, '&quot;'), formatPlannedTime: String,
        document: { body: {}, createElement: () => ({ getContext: pen }) }, getComputedStyle: () => ({ fontFamily: 'Inter' }),
        fetch: async () => { if (lost) throw new TypeError('Failed to fetch'); return { ok: !!answer, status: answer ? 200 : 500, json: async () => ({ success: !!answer, ...answer }) }; }
    });
    vm.runInContext(FILE + '\nthis.widgets = dashboardWidgets;', context);
    await context.widgets.load(['kiosk']);
    if (silentAfter) { lost = true; await context.widgets.load(['kiosk'], true, true); }
    return (size, w, h) => {
        const plain = (text) => text && text.replace(/&quot;/g, '"'), html = context.widgets.html({ type: 'kiosk', size }, { w, h }, 'Kiosk'), [, kind, word] = /wg-value (is-\w+)"><i[^>]*><\/i>([^<]*)/.exec(html), [, title, note] = /<div class="wg-note"(?: title="([^"]*)")?>([^<]*)/.exec(html);
        return { kind, word, note: plain(note), title: plain(title), beside: html.includes('wg-legend') };
    };
}
// how far the last line stands above the edge of the card
function roomBelow({ kind, word, note, beside }, w, h, spare = 0) {
    // the letters of the word stand closer together: 0.02 or 0.01 of their size
    const big = kind === 'is-word', first = big ? 17 + textWidth(word, 750, 30) - 0.6 * word.length : 14 + textWidth(word, 750, 20) - 0.2 * word.length, inside = w - 34;
    const lines = linesOf(note, beside ? Math.max(inside * 0.42, first) - spare : inside);
    // the padding, the title row, the word on one line or two, and the sentence
    return h - 49 - (big ? 30.6 : 24) * (first > inside ? 2 : 1) - 5 - lines * 16.875;
}
const STATES = {
    open: [{ kiosk_running: true, kiosk: { open: true } }], hours: [{ kiosk_running: true, kiosk: HOURS }], admin: [{ kiosk_running: true, kiosk: { open: false, byAdmin: true } }], policy: [{ kiosk_running: true, kiosk: BY }],
    nothing: [{ kiosk_running: true, kiosk: { open: false } }], stopped: [{ kiosk_running: false, kiosk: { open: true } }], both: [{ kiosk_running: false, kiosk: HOURS }], silent: [{ kiosk_running: true, kiosk: { open: true } }, true], error: [null]
};
// the card on the board from a window of 360 px (142 px a side) to 1920 px: the wide one is two squares and the gap between them.
// A window of 320 px has the narrowest one, 122 px a side
const SIDES = Array.from({ length: 113 }, (_, i) => 142 + i), ALL = Array.from({ length: 20 }, (_, i) => 122 + i).concat(SIDES);

test('no state of the card is cut, small or wide, in a card of every width', async () => {
    let checked = 0;
    for (const [state, of] of Object.entries(STATES)) {
        const draw = await card(...of);
        for (const h of ALL) for (const [size, w] of [['S', h], ['M', 2 * h + 16]]) {
            const drawn = draw(size, w, h), room = roomBelow(drawn, w, h);
            assert.ok(room >= 2, `${state} ${size} ${w} by ${h}: ${room} px, "${drawn.note}"`);
            if (size === 'S') assert.equal(drawn.beside, false, `${state}: a small card has no room for the states`);
            // the two states only leave when the whole sentence has no room beside them, with 8 px to the edge and 1 px at the side. A card that is too low for the whole sentence has no room for them
            if (size === 'M' && !drawn.beside && !drawn.title && !['silent', 'error'].includes(state)) assert.ok(roomBelow({ ...drawn, beside: true }, w, h, 1) < 8, `${state} ${w} by ${h}: the states could stay`);
            checked += 1;
        }
    }
    assert.equal(checked, 9 * 133 * 2);
});

test('the wide card always has the whole sentence, and the two states beside it while there is room', async () => {
    const [both, policy, open] = [await card(...STATES.both), await card(...STATES.policy), await card(...STATES.open)];
    for (const h of SIDES) {
        assert.equal(both('M', 2 * h + 16, h).note, BOTH);
        assert.equal(policy('M', 2 * h + 16, h).note, 'closed by the Stop policy "Weekend and holidays", and ' + AGAIN);
        assert.equal(open('M', 2 * h + 16, h).beside, true, 'a short sentence keeps the states in every card');
    }
    // the cards of a window of 1024 and of 1920 px
    assert.deepEqual([both('M', 310, 147).beside, both('M', 522, 253).beside], [false, true]);
    assert.deepEqual([policy('M', 310, 147).beside, policy('M', 522, 253).beside], [false, true]);
});

test('a small card says less, says nothing that is not so, and keeps the whole sentence for the pointer', async () => {
    const at = async (state) => (await card(...STATES[state]))('S', 147, 147);
    const both = await at('both'), policy = await at('policy'), silent = await at('silent');
    assert.deepEqual([both.word, both.note, both.title], ['Stopped', 'the kiosk server is not answering', BOTH]);
    assert.deepEqual([policy.word, policy.note], ['Closed', 'closed, and ' + AGAIN]);
    assert.match(policy.title, /Weekend and holidays/);
    assert.deepEqual([silent.word, silent.note], ['Not known', 'the server gave no answer']);
    assert.match(silent.title, /the kiosk was open at \d/);
    assert.equal((await at('stopped')).title, undefined);
});

test('in a window of 320 px the small card still says why, in two or three words', async () => {
    const at = async (state) => { const { word, note, title } = (await card(...STATES[state]))('S', 122, 122); return [word, note, !!title]; };
    assert.deepEqual(await at('open'), ['Open', 'the kiosk page is open', false]);
    assert.deepEqual(await at('hours'), ['Closed', 'until 8:00\u00a0am tomorrow', true]);
    // the time only comes first when the sentence would be cut otherwise, and it stays on one line. A day of the next year has no room, so only the reason is told
    for (const [opensAt, note] of [['Today 11:00 am', 'opens today 11:00 am'], ['Mon, 28 Dec 8:30 am', 'opens Mon, 28 Dec 8:30 am'], ['Mon, 13 Nov 2028 8:30 am', 'in off hours']]) assert.equal((await card({ kiosk_running: true, kiosk: { open: false, opensAt } }))('S', 122, 122).note, note);
    assert.deepEqual(await at('admin'), ['Closed', 'by an admin', true]);
    for (const state of ['policy', 'nothing']) assert.deepEqual(await at(state), ['Closed', 'no policy opens it again', true], state);
    for (const state of ['stopped', 'both']) assert.deepEqual(await at(state), ['Stopped', 'no answer', true], state);
    assert.deepEqual([await at('silent'), await at('error')], [['Not known', 'no answer', true], ['Not known', 'status not read', true]]);
});

test('a policy with a very long name does not push the sentence out of the card', async () => {
    const draw = await card({ kiosk_running: true, kiosk: { open: false, closedBy: 'W'.repeat(80) } }), other = await card({ kiosk_running: true, kiosk: { open: false, closedBy: 'the week of the exams '.repeat(12).trim() } });
    for (const drawn of [draw('M', 338, 161), draw('S', 161, 161), other('M', 338, 161), other('S', 161, 161)]) assert.equal(drawn.note, 'closed, and ' + AGAIN);
});

test('the word stands on one line with its dot: in a small card it gets smaller for that', async () => {
    const stopped = await card(...STATES.stopped);
    assert.deepEqual([stopped('S', 147, 147).kind, stopped('S', 200, 200).kind, stopped('M', 310, 147).kind], ['is-text', 'is-word', 'is-word']);
});
// <Jun Kai end>
