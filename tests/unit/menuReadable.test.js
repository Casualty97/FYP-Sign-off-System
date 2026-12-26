// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Style & Theme: the words of the menu, the top bar and Logout can be read on every colour that can be picked for them or
// for the page behind them. The contrast is worked out from the rules that themes.js writes, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server, open } = require('./helpers/themePage');

const PICKS = ['#052E1B', '#083B3A', '#0F172A', '#1F2937', '#047857', '#16A34A', '#0F766E', '#2563EB', '#D97706', '#B91C1C'];
const NAVY = '#0F172A', AT = '#admin-dashboard ';
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const mix = (over, under, share) => over.map((v, i) => v * share + under[i] * (1 - share));
const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// the colour of a word: a row of the menu without one of its own has that of every row
const ink = (tab, selector) => tab.rule(AT + selector, 'color') || tab.rule(AT + '.nav-item', 'color');

// the lowest contrast of each word. Behind the glass is the page, and on a dark page also the light spot of its colour wash
function lowest(tab) {
    const page = rgb(tab.rule(':root', '--l3-page-tint')), spots = light(page) < 0.4 ? [page, rgb('#d9f2e4')] : [page];
    const glass = (name, share) => spots.map((spot) => mix(rgb(tab.rule(':root', name)), spot, parseFloat(tab.rule(':root', name + '-share') || share) / 100));
    const menu = glass('--l3-nav-tint', 55), bar = glass('--l3-header-tint', 62); // the shares of admin.css
    const pill = (selector) => { const colour = tab.rule(AT + selector, 'background-color'), alpha = colour.length === 9 ? parseInt(colour.slice(7), 16) / 255 : 1; return menu.map((spot) => mix(rgb(colour), spot, alpha)); };
    const words = {
        group: ['.sidebar-section h3', menu], page: ['.nav-item', menu], open: ['.nav-item.active', pill('.nav-item.active')], pointed: ['.nav-item:hover', pill('.nav-item:hover')],
        title: ['.header-left h1', bar], state: ['.mt-status', bar], user: ['.username', bar], switch: ['.theme-toggle', bar], under: ['.header-left p', bar], role: ['.user-role', bar], logout: ['.logout-btn', [rgb(tab.rule(AT + '.logout-btn', 'background-color'))]]
    };
    return Object.entries(words).map(([name, [selector, on]]) => [name, Math.min(...on.map((spot) => contrast(rgb(ink(tab, selector)), spot)))]);
}

for (const option of ['navbar-background', 'admin-header-bg', 'button-color', 'page-background']) {
    test(`every word can be read with each ${option}: untouched before, on a dark page and with the starter theme`, async (t) => {
        const tab = await open(new Map(), server());
        for (const start of ['untouched', 'a navy page', 'Emerald']) {
            for (const colour of PICKS) {
                await tab.run('resetAllToDefaults()');
                if (start === 'Emerald') await tab.run('useStarterTheme(0)');
                if (start === 'a navy page') tab.pick('page-background', NAVY);
                tab.pick(option, colour);
                await tab.save();
                const words = lowest(tab), said = `${option} ${colour} from ${start}: ${words.map(([name, low]) => `${name} ${low.toFixed(2)}`).join(', ')}`;
                t.diagnostic(said);
                assert.ok(words.every(([, low]) => low >= 4.5), said);
            }
        }
    });
}

test('the preview shows the menu text that the page will have', async () => {
    const tab = await open(new Map(), server()), seen = {};
    tab.show('theme-preview', { style: { setProperty(name, value) { seen[name] = value; } } });
    tab.pick('navbar-background', NAVY);
    tab.pick('admin-header-bg', NAVY);
    tab.run("updatePreview('global')");
    for (const part of ['nav', 'header']) assert.ok(contrast(rgb(seen[`--preview-${part}-text`]), rgb(seen[`--preview-${part}-bg`])) >= 7, part);
});

test('an untouched account keeps the colours it had', async () => {
    const tab = await open(new Map(), server());
    assert.deepEqual(['.sidebar-section h3', '.nav-item', '.nav-item.active', '.nav-item:hover', '.header-left h1', '.mt-status', '.user-role', '.logout-btn'].map((one) => ink(tab, one).slice(0, 7)),
        ['#64748b', '#334155', '#334155', '#334155', '#0f172a', '#0f172a', '#64748b', '#000000']);
    assert.deepEqual([['nav', 55], ['header', 62]].map(([one, usual]) => parseInt(tab.rule(':root', '--l3-' + one + '-tint-share') || usual, 10)), [55, 62]);
    assert.equal(tab.rule(AT + '.sidebar', '--l3-nav-heading'), undefined);
});

test('the search box and the ring of the keyboard follow a dark menu, and the page names stay clearer than the group names', async () => {
    const tab = await open(new Map(), server());
    tab.pick('navbar-background', NAVY);
    await tab.save();
    const { group, page } = Object.fromEntries(lowest(tab));
    assert.ok(group < 6 && page >= 7, `group ${group}, page ${page}`);
    for (const name of ['--l3-nav-heading', '--l3-nav-strong', '--l3-focus']) assert.ok(contrast(rgb(tab.rule(AT + '.sidebar', name)), rgb(NAVY)) >= 4.5, name);
    assert.ok(contrast(rgb(tab.rule(AT + '.nav-item.active', '--l3-focus')), [255, 255, 255]) >= 4.5, 'the open page is a white row');
    assert.match(tab.rule(AT + '.sidebar', '--l3-field'), /^rgba\(0, 0, 0, /, 'the search box is no white one with light letters');
    // the small line under a search hit has the colour of its row, and is not made fainter
    const css = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.css'), 'utf8');
    assert.deepEqual([...css.matchAll(/\.nav-hit-(\w+)::after \{([^}]*)\}/g)].map(([, name, body]) => [name, /opacity|color/.test(body)]), [['was', false], ['also', false]]);
});

test('the Admin Panel can have colours of its own, and an old theme a colour by its name', async () => {
    const tab = await open(new Map(), server()), hint = (section, option) => tab.run(`themeTextHint('${section}', '${option}')`);
    tab.pick('navbar-secondary-text', '#D1FAE5');
    assert.match(hint('global', 'navbar-secondary-text'), /hard to read/);
    tab.pick('button-text-color', '#FEF3C7');
    tab.run("themeSettings['admin-dashboard'].useGlobal = false");
    tab.pick('navbar-background', NAVY, 'admin-dashboard');
    tab.pick('navbar-secondary-text', '#334155', 'admin-dashboard');
    await tab.save();
    assert.ok(lowest(tab).every(([, low]) => low >= 4.5), JSON.stringify(lowest(tab)));
    assert.deepEqual([hint('global', 'navbar-secondary-text'), hint('global', 'button-text-color')], ['', ''], 'the overall colours are not what the menu shows');
    tab.pick('navbar-secondary-text', '#1E293B', 'admin-dashboard');
    assert.match(hint('admin-dashboard', 'navbar-secondary-text'), /hard to read/);
    tab.pick('button-color', NAVY);
    tab.pick('button-text-color', '#052E1B');
    assert.match(hint('global', 'button-text-color'), /so the buttons show white letters/, 'the other buttons go by the overall colours');
    tab.run("themeSettings['admin-dashboard'].colors['navbar-hover'] = 'navy'");
    tab.run('applyThemeSettings()');
    assert.ok(tab.rule(AT + '.nav-item:hover', 'color'), 'the rules are all written');
});

test('a text colour that was picked stays, and the page says when it is hard to read', async () => {
    const tab = await open(new Map(), server()), hint = (option) => tab.run(`themeTextHint('global', '${option}')`);
    tab.pick('navbar-secondary-text', '#64748B');
    assert.equal(hint('navbar-secondary-text'), '');
    tab.pick('navbar-background', NAVY);
    await tab.save();
    assert.equal(tab.rule(AT + '.nav-item', 'color'), '#64748B');
    assert.match(hint('navbar-secondary-text'), /^This is hard to read on the sidebar \(3\.\d to 1, 4\.5 is needed\)/);
    assert.equal(hint('navbar-primary-text'), '', 'the group names were not picked');
    assert.equal(tab.run("themeTextHint('users-page', 'navbar-secondary-text')"), '', 'one page has no menu of its own');
    assert.match(tab.run("createColorControl({ id: 'navbar-secondary-text', label: 'Text', default: '#334155' }, 'global').innerHTML"), /data-kind="warn">This is hard to read on the sidebar/);
    tab.pick('navbar-secondary-text', '#FFFFFF');
    await tab.save();
    assert.deepEqual([tab.rule(AT + '.nav-item', 'color'), contrast(rgb(tab.rule(AT + '.nav-item.active', 'color')), rgb('#ffffff')) >= 4.5], ['#FFFFFF', true], 'the row of the open page is white');
    tab.pick('navbar-secondary-text', '#64748B');
    assert.match(tab.run("getThemeColorPresets({ id: 'navbar-secondary-text' }).map((preset) => preset.value).join()"), /#1E293B.*#FFFFFF/, 'dark and light ones can be picked');
    // one text colour for all buttons: one that cannot be read is left out on Logout as on the others
    tab.pick('button-text-color', '#052E1B');
    tab.pick('button-color', NAVY);
    await tab.save();
    assert.equal(tab.rule(AT + '.logout-btn', 'color'), '#FFFFFF');
    assert.match(hint('button-text-color'), /cannot be read on the button colour .* white letters/);
    tab.pick('button-color', '#FFFFFF');
    tab.pick('button-text-color', '#FEF3C7');
    await tab.save();
    assert.equal(tab.rule(AT + '.logout-btn', 'color'), '#000000');
    assert.match(hint('button-text-color'), /white Logout button .* black letters/);
});
// <Jun Kai end>
