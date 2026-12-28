// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The windows and short notes that hang outside the admin pages: their small grey words are as readable as on the pages,
// and the x that closes a note is wide enough to hit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const RULES = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const contrast = (one, two) => {
    const [a, b] = [one, two].map((c) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))).map(([r, g, bl]) => 0.2126 * r + 0.7152 * g + 0.0722 * bl).sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
};
const of = (selector) => RULES.filter(([head]) => head === selector).map(([, body]) => body).join(';');

test('the windows of Users and the picture and answer windows have the greys of the pages', () => {
    const greys = (dark) => RULES.filter(([head, body]) => head.startsWith('html[data-theme="dark"]') === dark && /^\s*--color-dark-gray: #[0-9a-f]{6}; --color-muted/.test(body));
    for (const name of ['.users-dialog', '.kit-viewer']) {
        for (const [dark, page] of [[false, '#ffffff'], [true, '#1e293b']]) {
            const rule = greys(dark).find(([head]) => new RegExp(`${name.replace('.', '\\.')}(?![\\w-])`).test(head));
            assert.ok(rule, `${name} in ${dark ? 'dark' : 'light'}`);
            for (const grey of rule[1].match(/#[0-9a-f]{6}/g)) assert.ok(contrast(rgb(grey), rgb(page)) >= 4.5, `${grey} on ${page}`);
        }
    }
    // the classes are the ones the scripts give these windows
    assert.match(fs.readFileSync(path.join(ADMIN, 'js', 'users.js'), 'utf8'), /className = 'va-dialog users-dialog'/);
    assert.match(fs.readFileSync(path.join(ADMIN, 'js', 'pledgeViewer.js'), 'utf8'), /className = `va-dialog kit-viewer/);
});

test('the x of a short note is 24 px wide and high, and can be read on each kind of note', () => {
    const x = of('.notification-close'), share = Number(/opacity: ([\d.]+);/.exec(x)[1]);
    for (const side of ['min-width', 'min-height']) assert.ok(Number(new RegExp(`${side}: (\\d+)px;`).exec(x)[1]) >= 24, side);
    for (const kind of ['success', 'error', 'info', 'warning']) {
        const [ground, words] = of('.notification-' + kind).match(/#[0-9a-f]{6}/g).map(rgb);
        const seen = words.map((v, i) => v * share + ground[i] * (1 - share));
        assert.ok(contrast(seen, ground) >= 4.5, `${kind}: ${contrast(seen, ground).toFixed(2)}`);
    }
});
// <Jun Kai end>
