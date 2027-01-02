// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Every field of Tree Settings that has a text above it is tied to it, so a screen reader says what the field is and a click on the
// text goes to it; and a button is called what it shows, so that somebody who speaks to the PC can press it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.html'), 'utf8').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
const textOf = (id) => { const label = new RegExp(`<label for="${id}"[^>]*>([\\s\\S]*?)</label>`).exec(html); return label ? label[1].replace(/\s+/g, ' ').trim() : null; };

test('the 12 fields of the tree stages and of the title box have the text above them as their name', () => {
    const names = {
        'threshold-stage1': 'Stage 1 (Early Growth) min leaves:', 'threshold-stage2': 'Stage 2 (Young Canopy) min leaves:', 'threshold-stage3': 'Stage 3 (Mature Canopy) min leaves:', 'threshold-stage4': 'Stage 4 (Full Canopy) min leaves:',
        'param-titleOpacity': 'Background Opacity', 'param-titleBlur': 'Blur Amount (px)', 'param-titleRadius': 'Border Radius (px)', 'param-titlePaddingX': 'Horizontal Padding (px)', 'param-titlePaddingY': 'Vertical Padding (px)',
        'param-titlePosition': 'Position', 'param-titleText': 'Title Text', 'param-subtitleText': 'Subtitle Text'
    };
    for (const [id, name] of Object.entries(names)) {
        assert.equal(textOf(id), name);
        assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
    }
});

test('no label stands beside its field without being tied to it on the page of the tree', () => {
    const page = html.slice(html.indexOf('id="tree-adjustment-page"'), html.indexOf('class="page"', html.indexOf('id="tree-adjustment-page"') + 200));
    assert.match(page, /param-subtitleText/);
    // a label without "for" is only right when its field stands inside it
    const loose = [...page.matchAll(/<label(?![^>]*\bfor=)[^>]*>([\s\S]*?)<\/label>/g)].filter((m) => !/<(input|select|textarea)\b/.test(m[1])).map((m) => m[1].replace(/\s+/g, ' ').trim());
    assert.deepEqual(loose, []);
});

test('the quick picks of the countdown are called what they show', () => {
    const picks = /<div class="ui-quick" id="timer-quick"[^>]*>([\s\S]*?)<\/div>/.exec(html)[1];
    const buttons = [...picks.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)];
    assert.deepEqual(buttons.map((b) => b[2]), ['Off', '3 s', '5 s', '10 s']);
    for (const [, attributes, shown] of buttons) {
        // "3 seconds" over "3 s" is another name: the words have to be the same ones
        const name = /aria-label="([^"]*)"/.exec(attributes);
        assert.ok(!name || ` ${name[1]} `.includes(` ${shown} `), `${shown} is called ${name && name[1]}`);
    }
});
// <Jun Kai end>
