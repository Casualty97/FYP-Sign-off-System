// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The hours over the 7 days view of Operating Hours: midnight, 6 am, noon, 6 pm, midnight. On a phone they do not fit on one
// row, so every second one stands a row lower.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8').split('\r\n').join('\n');
const code = fs.readFileSync(path.join(ADMIN, 'js', 'serverControl.js'), 'utf8');
// measured in Inter at 12 px, which is wider than Segoe UI
const WIDE = { midnight: 50, '6 am': 28, noon: 30, '6 pm': 29 }, ROW = 15;

const px = (text, name) => Number(new RegExp(`[{ ;]${name}: (\\d+)px;`).exec(text)[1]);
const phone = /@media \(max-width: 480px\) \{\n {4}(\.policy-axis \{[^}]*\})\n {4}(\.policy-axis-track span:nth-child\(even\) \{[^}]*\})\n\}/.exec(css);
// how far the words of one row are apart on a track this wide: the first one starts at its left end, the last one ends at its right end
function gaps(track, words) {
    const at = words.map(([word, share]) => { const w = WIDE[word], left = share === 0 ? 0 : share === 1 ? track - w : track * share - w / 2; return [left, left + w]; });
    return at.slice(1).map(([left], i) => left - at[i][1]);
}

test('the words of the axis are the ones this test measures', () => {
    assert.match(code, /\['midnight', '6 am', 'noon', '6 pm', 'midnight'\]/);
});

test('on a phone no word of the axis stands on another', () => {
    // the track in a window of 360 px and of 480 px
    for (const track of [162, 282]) {
        for (const row of [[['midnight', 0], ['noon', 0.5], ['midnight', 1]], [['6 am', 0.25], ['6 pm', 0.75]]]) for (const gap of gaps(track, row)) assert.ok(gap >= 6, `${gap} px apart on ${track} px`);
    }
    const first = px(/\.policy-axis-track span \{[^}]*\}/.exec(css)[0], 'top'), second = px(phone[2], 'top');
    assert.ok(second >= first + ROW, 'the second row is under the first');
    assert.ok(px(phone[1], 'height') >= second + ROW, 'and over the days');
});

test('above that all five fit on one row', () => {
    for (const gap of gaps(283, [['midnight', 0], ['6 am', 0.25], ['noon', 0.5], ['6 pm', 0.75], ['midnight', 1]])) assert.ok(gap >= 6, String(gap));
});
// <Jun Kai end>
