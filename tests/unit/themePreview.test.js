// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Style & Theme: what the page says about its small sample is true. A field says "Not in the preview" exactly when none of
// its colours changes the sample, in every row and whatever else is picked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server, open } = require('./helpers/themePage');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8');
const NOTE = 'Not in the preview';

// the page with a sample that keeps its colours, and one that is asked for them
async function sample() {
    const tab = await open(new Map(), server()), seen = {}, root = {};
    tab.show('theme-preview', { style: { setProperty(name, value) { seen[name] = value; } } });
    tab.run('document').documentElement.dataset = root;
    const look = (row) => { tab.run(`updatePreview('${row}')`); return JSON.stringify(seen); };
    const rows = tab.run('themeConfig.sections.filter((one) => !one.isSavedThemes).map((one) => one.id)');
    const fields = (row) => tab.run(`getColorOptionsForSection('${row}')`);
    const says = (row, option) => tab.run(`createColorControl(getColorOptionsForSection('${row}').find((one) => one.id === '${option}'), '${row}', false).innerHTML`).includes(NOTE);
    return { tab, seen, root, look, rows: [...rows], fields, says };
}

const STATES = {
    'an untouched account': () => {},
    'a button colour of its own': (tab) => tab.pick('button-color', '#047857'),
    'a navy page': (tab) => tab.pick('page-background', '#0F172A'),
    'a menu and a top bar of their own': (tab) => tab.run("themeSettings['admin-dashboard'].useGlobal = false")
};
for (const [state, make] of Object.entries(STATES)) {
    test(`with ${state} a field says that it is not in the preview exactly when no colour of it changes the sample`, async (t) => {
        const { tab, look, rows, fields, says } = await sample();
        make(tab);
        const wrong = [], count = { shown: 0, not: 0 };
        for (const row of rows) for (const option of fields(row)) {
            const kept = tab.run('JSON.stringify(themeSettings)'), said = says(row, option.id);
            assert.equal(tab.run('JSON.stringify(themeSettings)'), kept, 'the settings stay as they are');
            const own = () => tab.run(`themeSettings = JSON.parse(${JSON.stringify(kept)}); themeSettings['${row}'].useGlobal = false`);
            own();
            const before = look(row);
            const colours = [...tab.run(`getPresetOptionsForColor(getColorOptionsForSection('${row}').find((one) => one.id === '${option.id}'), themeSettings['${row}'].colors['${option.id}'])`)];
            const changes = colours.some(({ value }) => { own(); tab.run(`themeSettings['${row}'].colors['${option.id}'] = '${value}'`); return look(row) !== before; });
            tab.run(`themeSettings = JSON.parse(${JSON.stringify(kept)})`);
            count[changes ? 'shown' : 'not'] += 1;
            if (changes === said) wrong.push(`${row} ${option.id}: ${changes ? 'shown' : 'not shown'}, the field says ${said ? 'not shown' : 'nothing'}`);
        }
        t.diagnostic(`${count.shown} fields shown, ${count.not} not shown, in ${rows.length} rows`);
        assert.ok(count.shown > 20 && count.not > 20);
        assert.deepEqual(wrong, []);
    });
}

test('an untouched overall theme: 17 of the 26 fields are in the sample', async () => {
    const { fields, says } = await sample();
    const [not, shown] = [true, false].map((want) => [...fields('global')].filter(({ id }) => says('global', id) === want).map(({ id }) => id));
    assert.deepEqual(shown, ['page-background', 'primary-text', 'secondary-text', 'admin-header-bg', 'primary-header-text', 'navbar-background', 'navbar-secondary-text',
        'card-background', 'card-header-background', 'card-border-color', 'card-primary-text', 'card-secondary-text',
        'card-item-hover-bg', 'card-item-hover-text', 'card-item-active-bg', 'card-item-active-text', 'button-color']);
    assert.equal(not.length, 9);
});

test('the line below the title of the sample has the colour that the page gives it, and in dark mode none of the theme', async () => {
    const { tab, seen, root, look } = await sample();
    for (const [page, text, want] of [['#FFFFFF', '#166534', '#166534'], ['#0F172A', '#D1FAE5', '#D1FAE5'], ['#0F172A', '#166534', '#64748B'], ['#FFFFFF', '#959595', '#64748B']]) {
        tab.pick('page-background', page);
        tab.pick('secondary-text', text);
        tab.run('applyThemeSettings()');
        look('global');
        assert.equal(seen['--preview-sub'], want);
        assert.equal(tab.rule('.page-header p', 'color'), want === text ? text : undefined, `${text} on ${page}`); // the real page leaves out what cannot be read
    }
    tab.pick('page-background', '#FFFFFF');
    tab.pick('secondary-text', '#166534');
    // a page with colours of its own shows the line of the overall theme until it picks one, as its head does
    tab.run("themeSettings['users-page'].useGlobal = false");
    look('users-page');
    assert.equal(seen['--preview-sub'], '#166534');
    tab.pick('secondary-text', '#1E293B', 'users-page');
    tab.run('applyThemeSettings()');
    look('users-page');
    assert.deepEqual([seen['--preview-sub'], tab.rule('#users-page .ui-page-header p', 'color')], ['#1E293B', '#1E293B']);
    root.theme = 'dark';
    look('global');
    assert.equal(seen['--preview-sub'], '#A7B4C4');
    assert.match(read('admin.css'), /^\.theme-preview-page > \.theme-preview-text \{ color: var\(--preview-sub\); \}$/m);
});

test('the words of the preview: the name of today, and a caption that promises no more than the sample shows', async () => {
    const { tab, root } = await sample(), html = read('admin.html'), caption = () => tab.run("themePreviewCaption('Admin Overall Theme')");
    assert.equal(/id="theme-preview-for">([^<]*)</.exec(html)[1], caption());
    assert.match(caption(), new RegExp(`Changes show here before you save\\. Fields marked "${NOTE}" do not\\. Colours that are hard to read can be left out\\.$`));
    root.theme = 'dark';
    assert.match(caption(), /only the button colour shows here\. Switch to light mode to see more of the colours\.$/);
    const name = /theme-preview-header"><span>([^<]*)</.exec(html)[1];
    assert.equal(name, 'RP Xperience Centre');
    assert.ok(/<div class="header-left">\s*<h1>([^<]*)</.exec(html)[1].startsWith(name));
});

test('the preview can stay in view: the page area is no scroll container while the page is open', () => {
    const css = read('admin.css');
    assert.match(css, /^\.page-content:has\(> #theme-settings-page\.active\) \{ overflow: visible; \}$/m);
    assert.match(css, /^\.theme-preview-card \{ position: sticky; top: 16px; \}$/m);
    // the look of the small card in the sample does not reach the card around it, which has the same class name
    const rules = [...css.matchAll(/^ *([^{}\n]*\.theme-preview-card) \{([^}]*)\}/gm)].filter(([, , body]) => /background|border|padding|margin/.test(body));
    assert.deepEqual(rules.map(([, selector]) => selector), ['.theme-preview-page > .theme-preview-card']);
    assert.match(read('admin.html'), /<div class="ui-card theme-preview-card">/);
    assert.match(css, /@media \(max-width: 1100px\) \{\s*\.theme-layout \{ grid-template-columns: 1fr; \}\s*\.theme-preview-card \{ position: static; order: -1; \}/);
});
// <Jun Kai end>
