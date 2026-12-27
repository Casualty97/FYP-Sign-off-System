// Owner: Role 3, Jun Kai.
// The title row of the Maintenance page on a zoomed screen: 200 % at 1440x900 is a window of 720x450. The gear and Check
// now stand beside the title there, so the answer under it is whole on the first screen.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageStyle } = require('./helpers/pageStyle');

const PAGE = '#maintenance-page.mt-page.active';
const styleOf = pageStyle(['.ui-page-header', '.mt-header', '.mt-header h2', PAGE]);
const direction = (width, height) => styleOf(width, height)(['.ui-page-header', '.mt-header'], 'flex-direction');
const above = (width, height) => { const say = styleOf(width, height)(PAGE, 'padding-top') || styleOf(width, height)(PAGE, 'padding').split(' ')[0]; return parseFloat(say); };

test('the buttons stay beside the title while its two lines leave them the room', () => {
    for (const width of [620, 640, 683, 720, 721, 960, 1366, 1440]) assert.equal(direction(width, 450), 'row', String(width));
    // a phone keeps them on a row of their own
    for (const width of [320, 390, 560, 619]) assert.equal(direction(width, 844), 'column', String(width));
    // every other page keeps the shared rule
    assert.equal(styleOf(720)('.ui-page-header', 'flex-direction'), 'column');
});

test('only a low window gets less empty space above the title, and the title keeps its size', () => {
    assert.ok(above(720, 450) < above(720, 900) && above(720, 450) >= 14);
    for (const [width, height] of [[1440, 900], [1366, 768], [1024, 700], [960, 600], [390, 844]]) assert.equal(above(width, height), 28, width + 'x' + height);
    for (const width of [620, 720, 960, 1440]) assert.equal(styleOf(width, 450)('.mt-header h2', 'font-size'), '24px');
});
// <Jun Kai end>
