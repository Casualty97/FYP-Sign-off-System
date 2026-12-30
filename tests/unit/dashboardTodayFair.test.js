// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The note of the widget Feedback today: a day that is not over is compared with yesterday up to the same time of day, never
// with the whole day, and only when that number is known.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/dashboardWidgets.js'), 'utf8');
// the width of one letter of a note: the mean over a sentence, as in dashboardKioskCard.test.js
const LETTER = 5.5, pen = { font: '', measureText: (text) => { assert.equal(pen.font, '400 12.5px x'); return { width: text.length * LETTER }; } };

async function widget(stats, days = [5, 40, 12]) {
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, AbortSignal, uiIcon: () => '', escapeHtmlSafe: String, getComputedStyle: () => ({ fontFamily: 'x' }),
        document: { body: {}, createElement: () => ({ getContext: () => pen }) },
        fetch: async (url) => ({ ok: true, status: 200, json: async () => (/trends/.test(url) ? { success: true, data: { labels: days.map(() => 'Fri\nDec 4'), feedbackData: days } } : { success: true, stats }) })
    });
    vm.runInContext(code + '\nthis.widgets = dashboardWidgets;', context);
    await context.widgets.load(['stats', 'trends:week']);
    return (side = 170, size = 'S') => context.widgets.html({ type: 'today', size }, { w: size === 'S' ? side : 2 * side + 16, h: side }, 'Feedback today');
}
const noteOf = (html) => /<div class="wg-note">(.*?)<\/div>/.exec(html)[1];
const note = async (stats, ...at) => noteOf((await widget(stats))(...at));
const day = (feedbackToday, feedbackYesterdayByNow, feedbackYesterday = 40, more = {}) => ({ feedbackToday, feedbackYesterdayByNow, feedbackYesterday, kioskNotOpenedYet: false, ...more });

test('today is compared with yesterday up to the same time of day, and the note says so', async () => {
    assert.equal(await note(day(12, 9)), '<b class="wg-up">▲ 3</b> more than by this time yesterday');
    assert.equal(await note(day(12, 13)), '<b class="wg-down">▼ 1</b> fewer than by this time yesterday');
    assert.equal(await note(day(12, 12)), 'the same as by this time yesterday');
    assert.equal(await note(day(1500, 200, 300)), '<b class="wg-up">▲ 1,300</b> more than by this time yesterday');
});

test('nothing is compared when the number of yesterday is not known, also not with 0', async () => {
    for (const unknown of [null, undefined, 'x', '9']) assert.equal(await note(day(12, unknown)), 'feedback', String(unknown));
    // the week of the line does not stand in for it
    assert.equal(await note({ feedbackToday: 12 }), 'feedback');
});

test('the edges of a day: nobody yet, nobody yesterday, the first minutes, and a kiosk that has not opened', async () => {
    assert.equal(await note(day(0, 0)), 'the same as by this time yesterday', 'a minute after midnight');
    assert.equal(await note(day(5, 0)), '<b class="wg-up">▲ 5</b> more than by this time yesterday', 'yesterday began later');
    assert.equal(await note(day(5, 0, 0)), 'feedback, none yesterday', 'the kiosk was closed yesterday');
    assert.equal(await note(day(0, 0, 0)), 'feedback, none yesterday');
    assert.equal(await note(day(0, 7)), '<b class="wg-down">▼ 7</b> fewer than by this time yesterday');
    assert.equal(await note(day(0, 7, 40, { kioskNotOpenedYet: true })), 'the kiosk has not opened yet today');
    assert.equal(await note(day(0, null, 40, { kioskNotOpenedYet: true })), 'the kiosk has not opened yet today');
    // somebody signed off all the same, or the answer has no word about it
    assert.equal(await note(day(2, 1, 40, { kioskNotOpenedYet: true })), '<b class="wg-up">▲ 1</b> more than by this time yesterday');
    assert.equal(await note(day(0, 0, 40, { kioskNotOpenedYet: undefined })), 'the same as by this time yesterday');
});

test('the note never takes more than two lines, from a window of 320 px on, and always says what it compares with', async () => {
    const seen = new Set();
    for (const [stats, words] of [[day(12, 9), /^(<b.*<\/b> more than by this time yesterday|yesterday by now: 9)$/], [day(1500, 12345, 20000), /^(<b.*<\/b> fewer than by this time yesterday|yesterday by now: 12,345)$/],
        [day(4, 4), /^(the same as by this time yesterday|yesterday by now: 4)$/], [day(0, 3, 9, { kioskNotOpenedYet: true }), /^(the kiosk has )?not opened yet today$/], [day(4, 0, 0), /^feedback, none yesterday$/]]) {
        const html = await widget(stats);
        for (let side = 122; side <= 254; side++) for (const size of ['S', 'M']) {
            const text = noteOf(html(side, size)), room = size === 'S' ? side - 34 : (2 * side - 18) * 0.42;
            assert.match(text, words, `${size} ${side}`);
            let lines = 1, used = 0;
            for (const part of text.replace(/<[^>]*>/g, '').split(' ')) { const w = part.length * LETTER; if (used && used + LETTER + w > room) { lines += 1; used = w; } else used += (used ? LETTER : 0) + w; }
            assert.ok(lines <= 2, `${size} ${side}: ${text}`);
            seen.add(text);
        }
    }
    assert.ok(seen.has('yesterday by now: 9') && seen.has('not opened yet today'), 'the short ones were needed');
});
// <Jun Kai end>
