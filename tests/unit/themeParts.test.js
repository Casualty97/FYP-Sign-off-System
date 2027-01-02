// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Style & Theme: the five colours of the card parts (the head of a card, the row under the mouse, the open row) and the head of a
// page with colours of its own reach the pages of today. A set of colours from before this worked still changes nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server, open } = require('./helpers/themePage');

const ADMIN = path.join(__dirname, '../../frontend/admin');
const html = fs.readFileSync(path.join(ADMIN, 'admin.html'), 'utf8');
const pageCode = html + fs.readdirSync(path.join(ADMIN, 'js')).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(ADMIN, 'js', name), 'utf8')).join('\n').replace(/const THEME_PARTS = \{[^]*?\n\};/, '');
const HEAD = '.ui-card .ui-card-header', HOVER = '.ui-card .ui-table tbody tr:not(.is-open):hover td', OPEN = '.ui-card .ui-table tbody tr.is-open td';
const NOW = { 'card-header-background': '#FFFFFFFF', 'card-item-hover-bg': '#FAFBFC', 'card-item-hover-text': '#1E293B', 'card-item-active-bg': '#EEF3FD', 'card-item-active-text': '#1E293B' };

// what stands in a card head in admin.html, and what the lists put into their cells
function partsOfPage() {
    const heads = [...html.matchAll(/<(div|header)[^>]*class="[^"]*(?:ui-card-header|fr-card-head|be-card-head|ai-card-head)[^>]*>/g)].map((at) => {
        const tag = new RegExp(`<(/?)${at[1]}\\b`, 'g'); tag.lastIndex = at.index + at[0].length;
        for (let depth = 1, one; depth && (one = tag.exec(html));) { depth += one[1] ? -1 : 1; if (!depth) return html.slice(at.index, one.index); }
        return '';
    });
    const rows = fs.readdirSync(path.join(ADMIN, 'js')).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(ADMIN, 'js', name), 'utf8')).flatMap((code) => [...code.matchAll(/<td\b[^]*?<\/td>/g)].map(([cell]) => cell));
    return { heads, rows };
}

const fresh = async () => { const tab = await open(new Map(), server()); tab.run('applyThemeSettings()'); return tab; };
const partsOf = (tab, option) => [...tab.run(`THEME_PARTS['${option}']`)];
const swatches = (tab, option) => [...tab.run(`getThemeColorPresets({ id: '${option}' }).map((one) => one.value)`)];
const put = (tab, colours, section = 'global') => { for (const [option, value] of Object.entries(colours)) tab.pick(option, value, section); tab.run('applyThemeSettings()'); };
const ratio = (tab, a, b) => tab.run(`themeContrast('${a}', '${b}')`);
const painted = (tab) => Object.keys(NOW).flatMap((option) => partsOf(tab, option)).filter((part) => ['background', 'color'].some((one) => tab.rule(part, one) !== undefined || tab.rule(`#theme-settings-page ${part}`, one) !== undefined));
const hint = (tab, option, row = 'global') => tab.run(`themeTextHint('${row}', '${option}')`);

test('an account that picked nothing gets no rule for the parts of a card', async () => {
    const tab = await fresh();
    assert.deepEqual(painted(tab), []);
    for (const [option, value] of Object.entries(NOW)) assert.equal(tab.colour(option), value);
});

test('each of the three backgrounds paints every part it stands for, in every colour the page offers', async () => {
    const tab = await fresh();
    for (const option of ['card-header-background', 'card-item-hover-bg', 'card-item-active-bg']) {
        const parts = partsOf(tab, option), offered = swatches(tab, option);
        assert.ok(parts.length >= 3 && offered.length >= 8);
        for (const value of offered) {
            put(tab, { [option]: value });
            for (const part of parts) assert.equal(tab.rule(part, 'background'), value, `${option} ${value} on ${part}`);
        }
        put(tab, { [option]: NOW[option].slice(0, 7) }); // the way back, which the field offers as its first colour
        assert.deepEqual(painted(tab), []);
        assert.equal(tab.run(`getPresetOptionsForColor(themeConfig.colorOptions.card.find((one) => one.id === '${option}'), '#2563EB')[0].value`), NOW[option].slice(0, 7));
    }
});

test('the parts are there: every class of the lists is used by a page', async () => {
    const tab = await fresh();
    const names = new Set(Object.keys(NOW).flatMap((option) => partsOf(tab, option)).flatMap((part) => part.replace(/:not\([^)]*\)/g, '').match(/\.[a-z-]+/g)).map((name) => name.slice(1)));
    assert.ok(names.size >= 9);
    assert.doesNotMatch(pageCode, /const THEME_PARTS = /);
    for (const name of names) assert.ok(new RegExp(`['"\` ]${name}['"\` $]`).test(pageCode), name);
});

test('the words on a painted part can be read, whatever else is picked', async () => {
    let words = 0;
    for (const more of [{}, { 'button-color': '#D97706' }, { 'card-background': '#EFF6FF', 'card-primary-text': '#166534', 'card-secondary-text': '#64748B' }, { 'page-background': '#0F172A' }]) {
        const tab = await fresh();
        put(tab, more);
        for (const [option, part] of [['card-header-background', HEAD], ['card-item-hover-bg', HOVER], ['card-item-active-bg', OPEN]]) for (const value of [...swatches(tab, option), '#808080', '#7A1FA2']) {
            put(tab, { [option]: value });
            const usual = tab.run('themeKitColours(themeSettings.global.colors)');
            for (const [name, plain] of [['--theme-text-color', usual.text || '#1E293B'], ['--theme-card-text', '#475569'], ['--color-dark-gray', usual.sub || '#64748B'], ['--l3-link', usual.accent || '#2563EB']]) {
                const colour = tab.rule(part, name) || plain; words += 1;
                assert.ok(ratio(tab, colour, value) >= 4.5, `${name} ${colour} on ${option} ${value} with ${JSON.stringify(more)}`);
            }
        }
    }
    assert.ok(words > 400);
});

test('on a dark part the pills get a light ground, and buttons and fields keep their usual words', async () => {
    const tab = await fresh(), sheet = () => tab.run('themePartCss(themeSettings.global.colors, "")');
    put(tab, { 'card-header-background': '#0F172A' });
    assert.match(sheet(), /:is\(\.ui-pill\) \{ background-image: linear-gradient\(rgb\(255 255 255 \/ 0\.93\) 0 0\); \}/);
    assert.match(sheet(), /:is\(\.is-error, \.users-no-email\) \{ color: inherit; \}/);
    assert.match(sheet(), /:is\(\.ui-btn:not\(\.ui-btn-icon\), [^{]*\) \{ --theme-text-color: #1E293B; --theme-card-text: #475569; --color-dark-gray: #475569; --color-muted: #5C6A80; \}/);
    assert.equal(tab.rule(`${HEAD}:first-child`, 'border-radius'), '17px 17px 0 0');
    put(tab, { 'card-header-background': '#F0FDF4' });
    assert.doesNotMatch(sheet(), /ui-pill|ui-btn/);
    assert.equal(tab.rule(HEAD, '--theme-text-color'), undefined, 'the usual words stay where they can be read');
});

test('an icon button can be seen in every colour that a part offers: at rest, under the mouse, pressed and with the keyboard on it', async () => {
    const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8'), rule = (name) => css.split('\n').find((line) => line.startsWith(name + ' {'));
    // what the button is made of: at rest it stands on the part, under the mouse it gets a light ground
    assert.match(rule('.ui-btn-icon'), /color: var\(--color-dark-gray\); background: transparent;/);
    assert.match(rule('.ui-btn-icon:hover:not(:disabled)'), /background: var\(--theme-bg-color\); color: var\(--theme-text-color\);/);
    assert.doesNotMatch(css, /ui-btn(-icon)?:active/, 'pressed looks as under the mouse');
    const light = css.match(/--theme-bg-color: (#[0-9a-f]{6});/)[1], tab = await fresh();
    let tried = 0;
    for (const [option, part] of [['card-header-background', HEAD], ['card-item-hover-bg', HOVER], ['card-item-active-bg', OPEN]]) for (const value of swatches(tab, option)) {
        put(tab, { ...Object.fromEntries(Object.entries(NOW).map(([key, usual]) => [key, usual.slice(0, 7)])), [option]: value });
        const sheet = tab.run('themePartCss(themeSettings.global.colors, "")').split('\n'), rest = tab.rule(part, '--color-dark-gray') || '#64748B';
        assert.ok(ratio(tab, rest, value) >= 3, `at rest on ${value}`);
        const words = tab.rule(part, '--theme-text-color'), kept = sheet.find((line) => line.includes(':is(.ui-btn:not(.ui-btn-icon), .ui-btn-icon:hover:not(:disabled), '));
        const pointed = kept ? kept.match(/--theme-text-color: (#[0-9A-F]{6});/)[1] : words || '#1E293B';
        assert.ok(ratio(tab, pointed, light) >= 3, `under the mouse on ${value}`);
        const ring = (sheet.find((line) => line.includes(`:is(${tab.run('THEME_PART_RINGS')}):focus-visible`)) || 'outline-color: #2563EB !important').match(/outline-color: (#[0-9A-F]{6}) !important/)[1];
        assert.ok(ratio(tab, ring, value) >= 3, `the ring on ${value}`);
        tried += 1;
    }
    assert.ok(tried >= 26);
});

test('whatever has a ground of its own in a card head or in a row keeps its own words there', async () => {
    const tab = await fresh(), keeps = tab.run('THEME_PART_KEEPS').split(', ');
    // every rule of admin.css that paints a ground and takes its words from a colour that a painted part changes
    const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /(^|;)\s*background(-color)?:\s*(?!\s|none|transparent)/.test(body) && /(^|;)\s*color:\s*var\(--(theme-card-text|theme-text-color|color-dark-gray|color-muted|l3-link)/.test(body));
    const names = rules.flatMap(([, sel]) => sel.trim().split(/,(?![^(]*\))/)).filter((sel) => !sel.includes('data-theme')).map((sel) => sel.trim().split(/[\s>+~]+(?![^([]*[)\]])/).at(-1));
    assert.ok(names.length > 40 && names.includes('button[aria-checked="true"]') && names.includes('.ui-btn-secondary'));
    const { heads, rows } = partsOfPage();
    assert.ok(heads.length > 40);
    assert.ok(rows.length > 40);
    const inside = heads.concat(rows).join('\n'), used = (name) => new RegExp(`["' ]${name}["' ]`).test(inside);
    const open = [...new Set(names)].filter((name) => {
        const classes = [...name.matchAll(/\.([a-z][\w-]*)/g)].map(([, one]) => one).filter((one) => !one.startsWith('is-'));
        if (name === 'button[aria-checked="true"]') return !keeps.includes('.fr-modes ' + name); // the open mode of Feedback Reports
        if (!classes.length || !classes.every(used)) return false;
        return !keeps.some((keep) => keep === name || keep.replace(/:not\([^)]*\)/, '') === `.${classes[0]}`) && !(classes[0] === 'ui-btn-secondary' || classes[0] === 'hw-seg-btn' || classes[0].startsWith('ui-info'));
    });
    assert.deepEqual(open, []);
    // also where only the lighter titles change, beside a dark Card Body Text
    const grey = await fresh();
    put(grey, { 'card-secondary-text': '#111111', 'card-header-background': '#A3A3A3' });
    assert.deepEqual([grey.rule(HEAD, '--color-dark-gray'), grey.rule(HEAD, '--theme-card-text')], [undefined, '#1E293B']);
    assert.match(grey.run('themePartCss(themeSettings.global.colors, "")'), /:is\(\.ui-btn[^{]*\{[^}]*--theme-card-text: #475569;/);
    // the closed modes stand on a thin veil over the head
    for (const value of swatches(tab, 'card-header-background')) {
        put(tab, { 'card-header-background': value });
        const line = tab.run('themePartCss(themeSettings.global.colors, "")').split('\n').find((one) => one.includes(':is(.fr-modes)'));
        assert.ok(ratio(tab, line ? line.match(/--color-dark-gray: (#[0-9A-F]{6})/)[1] : tab.rule(HEAD, '--color-dark-gray') || '#64748B', tab.run(`themeMixHex('${value}', '#94A3B8', 0.08)`)) >= 4.5, value);
    }
    // a keyboard ring in the button blue around something that stands there takes a colour that can be seen on the part
    const rings = css.split('\n').filter((line) => /:focus-visible/.test(line) && /outline: 2px solid (var\(--theme-btn-primary-bg\)|#2563eb|#3b82f6)/.test(line) && !/outline-offset: -/.test(line)).flatMap((line) => line.split('{')[0].split(',')).map((one) => one.trim().split(/\s+/).at(-1).match(/\.([a-z][\w-]*)/)?.[1]).filter((one) => one && used(one));
    assert.ok(rings.length >= 2);
    const listed = tab.run('THEME_PART_RINGS').split(', ');
    assert.deepEqual([...new Set(rings)].filter((one) => !listed.includes(`.${one}`) && !one.startsWith('ui-btn') && !['health-rename-btn', 'health-customise-close'].includes(one)), []);
    // and what is kept gets back all four words of the page
    put(tab, { 'card-header-background': '#0F766E' });
    const rule = tab.run('themePartCss(themeSettings.global.colors, "")').split('\n').find((line) => line.includes('.fr-modes button[aria-checked="true"]'));
    for (const name of ['--theme-text-color: #1E293B', '--theme-card-text: #475569', '--color-dark-gray: #475569', '--color-muted: #5C6A80']) assert.ok(rule.includes(name), name);
});

test('the keyboard ring of a row can be seen on every colour, also beside a button colour of its own', async () => {
    const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
    assert.match(css, /\.fb-table tbody tr\[data-feedback-id\]:focus-visible \{ outline: 2px solid var\(--l3-focus\); outline-offset: -2px; \}/); // inside the row, in the row's own colour
    for (const button of [null, '#047857', '#D97706', '#B91C1C']) for (const [option, part] of [['card-item-hover-bg', HOVER], ['card-item-active-bg', OPEN]]) {
        const tab = await fresh();
        if (button) put(tab, { 'button-color': button });
        for (const value of [...swatches(tab, option), '#0F766E', '#808080']) {
            put(tab, { [option]: value });
            const ring = tab.rule(part.replace(/ td$/, ''), '--l3-focus') || tab.run('themeKitColours(themeSettings.global.colors)').accent || '#2563EB';
            assert.ok(ratio(tab, ring, value) >= 3, `${ring} on ${value}`);
        }
    }
});

test('a picked row text is used where it can be read; where it cannot, the row shows another colour and the field says so', async () => {
    for (const [text, ground, part, word] of [['card-item-hover-text', 'card-item-hover-bg', HOVER, 'hover'], ['card-item-active-text', 'card-item-active-bg', OPEN, 'active']]) {
        const tab = await fresh();
        put(tab, { [text]: '#166534' });
        assert.deepEqual([tab.rule(part, 'color'), tab.rule(part, '--color-dark-gray'), tab.rule(part, 'background'), hint(tab, text)], ['#166534', '#166534', undefined, '']);
        put(tab, { [ground]: '#0F172A' });
        assert.ok(ratio(tab, tab.rule(part, 'color'), '#0F172A') >= 4.5);
        assert.equal(hint(tab, text), `This cannot be read on the ${word} background (2.5 to 1, 4.5 is needed), so the row shows a colour that can.`);
        assert.equal(hint(tab, ground), '');
        const alone = await fresh(); // a text that cannot be read on the look of today paints nothing
        put(alone, { [text]: '#FEF3C7' });
        assert.deepEqual(painted(alone), []);
        assert.match(hint(alone, text), /^This cannot be read on the /);
    }
});

test('the way back is called Default and comes first in all five fields, and no colour is offered twice', async () => {
    const tab = await fresh();
    for (const [option, usual] of Object.entries(NOW)) for (const current of [usual.slice(0, 7), '#0F172A', '#123456', '#64748B']) {
        const offered = [...tab.run(`getPresetOptionsForColor(themeConfig.colorOptions.card.find((one) => one.id === '${option}'), '${current}').map((one) => one.label + ' ' + one.value)`)];
        assert.equal(offered[0], `Default ${usual.slice(0, 7)}`, option);
        assert.equal(offered.filter((one) => one.startsWith('Default')).length, 1);
        const values = offered.map((one) => one.split(' ').at(-1));
        assert.equal(new Set(values).size, values.length, option);
        assert.ok(values.includes(current));
    }
});

test('a text that the row replaces has its line, the default one too, and a row that follows the overall theme has none', async () => {
    const tab = await fresh();
    for (const [text, ground, part] of [['card-item-hover-text', 'card-item-hover-bg', HOVER], ['card-item-active-text', 'card-item-active-bg', OPEN]]) for (const value of swatches(tab, ground)) for (const word of swatches(tab, text)) {
        put(tab, { [ground]: value, [text]: word });
        const shown = tab.rule(part, 'color') || '#1E293B', replaced = shown !== word;
        assert.equal(hint(tab, text).startsWith('This cannot be read on the '), replaced, `${word} on ${value}`);
        assert.equal(replaced, ratio(tab, word, value) < 4.5);
        if (replaced) assert.ok(hint(tab, text).includes(`(${(Math.floor(ratio(tab, word, value) * 10) / 10).toFixed(1)} to 1,`), hint(tab, text));
        assert.equal(hint(tab, text, 'theme-settings-page'), '');
    }
});

test('the row under the mouse and the open row stay apart', async () => {
    const tab = await fresh();
    for (const part of partsOf(tab, 'card-item-hover-bg')) assert.ok(part.includes(':hover') && (part.includes(':not(') || part.includes('.inc-sum-row')), part);
    put(tab, { 'card-item-hover-bg': '#EFF6FF' });
    assert.equal(tab.rule(OPEN, 'background'), undefined);
});

test('Style & Theme with colours of its own: a part it did not pick is the overall one', async () => {
    const tab = await fresh(), own = (part) => `#theme-settings-page ${part}`;
    for (const id of ['theme-settings-page', 'users-page']) tab.show(id, { querySelector: () => ({}) }); // both have cards
    put(tab, { 'card-header-background': '#0F766E' });
    tab.run("themeSettings['theme-settings-page'].useGlobal = false");
    put(tab, { 'card-item-hover-bg': '#EFF6FF' }, 'theme-settings-page');
    assert.deepEqual([tab.rule(own(HOVER), 'background'), tab.rule(HOVER, 'background'), tab.rule(HEAD, 'background'), tab.rule(own(HEAD), 'background')], ['#EFF6FF', undefined, '#0F766E', '#0F766E']);
    // a page whose row does not offer them has the overall ones, also when it once took over a copy of all colours
    tab.run("themeSettings['users-page'].useGlobal = false; themeSettings['users-page'].colors['card-header-background'] = '#B91C1C'; applyThemeSettings()");
    assert.equal(tab.rule(`#users-page ${HEAD}`, 'background'), undefined);
});

test('a default on Style & Theme says so when the overall colour shows there instead', async () => {
    const tab = await fresh(), page = 'theme-settings-page', says = (value) => `The default leaves this to the overall theme, so its colour shows here (${value}).`;
    tab.show(page, { querySelector: () => ({}) }); // it has cards
    put(tab, { 'card-header-background': '#0F766E', 'card-item-active-bg': '#0F172A', 'card-item-hover-text': '#166534' });
    assert.equal(hint(tab, 'card-header-background', page), '', 'the row follows the overall theme');
    tab.run(`themeSettings['${page}'].useGlobal = false`);
    put(tab, { 'card-item-hover-bg': '#EFF6FF' }, page);
    assert.deepEqual(['card-header-background', 'card-item-hover-bg', 'card-item-hover-text', 'card-item-active-bg'].map((option) => hint(tab, option, page)), [says('#0F766E'), '', says('#166534'), says('#0F172A')]);
    assert.match(hint(tab, 'card-item-active-text', page), /^This cannot be read on the active background/);
    put(tab, { 'card-header-background': '#2563EB' }, page);
    assert.equal(hint(tab, 'card-header-background', page), '');
    put(tab, { 'card-header-background': '#FFFFFF' }, page); // the swatch "Default" is pressed
    assert.deepEqual([hint(tab, 'card-header-background', page), tab.rule(`#${page} ${HEAD}`, 'background')], [says('#0F766E'), '#0F766E']);
    assert.equal(hint(tab, 'card-header-background'), '', 'the overall row has nothing above it');
});

test('the head of every page with colours of its own shows them', async () => {
    const tab = await fresh();
    const pages = [...tab.run("Object.entries(themeConfig.selectorMapping).filter(([id, own]) => id !== 'global' && own.general && own.general['page-background']).map(([id]) => id)")];
    assert.equal(pages.length, 15);
    assert.ok(html.includes('<div id="vip-page" class="page" aria-hidden="true"></div>')); // empty: the VIPs are a card on Tree Leaves now
    for (const id of pages.filter((one) => one !== 'vip-page')) {
        const at = html.search(new RegExp(`<div id="${id}" class="page[" ]`));
        assert.ok(at > 0, id);
        assert.match(html.slice(at, at + 1600), /<div class="ui-page-header[" ]/, id);
        assert.deepEqual([tab.rule(`#${id} .ui-page-header h2`, 'color'), tab.rule(`#${id} .ui-page-header p`, 'color')], [undefined, undefined], 'without colours of its own the overall rule counts');
        tab.run(`themeSettings['${id}'].useGlobal = false`);
        put(tab, { 'primary-text': '#166534', 'secondary-text': '#1E293B' }, id);
        assert.deepEqual([tab.rule(`#${id} .ui-page-header h2`, 'color'), tab.rule(`#${id} .ui-page-header p`, 'color')], ['#166534', '#1E293B'], id);
    }
});

test('a head colour that cannot be read is left out: the head stays as it is, and is the usual grey only where the overall colour is lost on this page', async () => {
    const tab = await fresh(), line = '#users-page .ui-page-header p';
    tab.run("themeSettings['users-page'].useGlobal = false");
    put(tab, {});
    assert.equal(tab.rule(line, 'color'), undefined, 'nothing was picked, so nothing is painted');
    put(tab, { 'secondary-text': '#166534' });
    assert.equal(tab.rule(line, 'color'), undefined, 'the rule of the overall colour counts');
    put(tab, { 'page-background': '#F0FDF4' });
    put(tab, { 'secondary-text': '#64748B' }); // 4.3 to 1 on the page colour of Users: it showed there before, so it stays
    assert.ok(ratio(tab, '#64748B', '#F3F6FA') < 4.5);
    assert.equal(tab.rule(line, 'color'), undefined);
    put(tab, { 'page-background': '#0F172A' });
    assert.equal(tab.colour('secondary-text'), '#D1FAE5'); // reads on the dark overall page, not on the light one of Users
    assert.equal(tab.rule(line, 'color'), 'var(--color-dark-gray)');
});

test('a page with colours of its own keeps the head of the overall theme until somebody picks a text colour there', async () => {
    const tab = await fresh(), seen = {}, head = (tag) => tab.rule(`#users-page .ui-page-header ${tag}`, 'color');
    tab.show('theme-preview', { style: { setProperty(name, value) { seen[name] = value; } } });
    const sample = () => { tab.run("updatePreview('users-page')"); return [seen['--preview-title'], seen['--preview-sub']]; };
    put(tab, { ...tab.run('THEME_STARTERS[0].colors') }); // Emerald
    assert.deepEqual([head('h2'), head('p')], [undefined, undefined], 'a page that follows the overall theme has no rule of its own');
    tab.run("themeSettings['users-page'].useGlobal = false; applyThemeSettings()");
    assert.deepEqual([head('h2'), head('p'), tab.rule('.page-header h2', 'color')], [undefined, undefined, '#064E3B']);
    assert.deepEqual(sample(), ['#064E3B', '#3F6B5A']);
    put(tab, { 'primary-text': '#1E293B' }, 'users-page');
    assert.deepEqual([head('h2'), sample()[0]], ['#1E293B', '#1E293B']);
    // under a dark overall theme the title would be white on the light page
    const dark = await fresh();
    put(dark, { 'page-background': '#0F172A' });
    dark.run("themeSettings['users-page'].useGlobal = false; applyThemeSettings()");
    assert.deepEqual([dark.colour('primary-text'), dark.rule('#users-page .ui-page-header h2', 'color')], ['#FFFFFF', 'var(--theme-text-color)']);
});

// what a browser or the server holds from before, for an account that never picked one of the five
const OLD = { 'button-color': '#ffffffff', 'card-item-hover-bg': '#f1f5f9', 'card-item-hover-text': '#64748b', 'card-item-active-bg': '#ede9fe', 'card-item-active-text': '#7c3aed' };
const upper = (colours) => Object.fromEntries(Object.entries(colours).map(([key, value]) => [key, value.toUpperCase()]));
const BEFORE = {
    'the defaults': { 'card-header-background': '#ffffffff', ...OLD },
    'the defaults, read once more': { 'card-header-background': '#ffffffff', ...OLD, 'card-item-active-text': '#0a1e81' },
    'a light page colour': { 'page-background': '#F0FDF4', 'card-header-background': '#F8FAFC', ...OLD },
    'a dark page colour': { 'page-background': '#0F172A', 'card-header-background': '#052E1B', ...OLD, 'card-item-active-text': '#0a1e81' },
    'a saved theme': { 'card-header-background': '#F8FAFC', ...upper(OLD) },
    'a theme without the five': { 'button-color': '#047857' }
};
for (const [name, colours] of Object.entries(BEFORE)) {
    test(`a set from before changes no part of a card: ${name}`, async () => {
        const storage = new Map([['adminThemeSettings_user_kai', JSON.stringify({ global: { useGlobal: false, colors: colours }, 'theme-settings-page': { useGlobal: false, colors: colours } })]]);
        const kept = await open(storage, server(), { signIn: false });
        kept.show('theme-settings-page', { querySelector: () => ({}) }); kept.run('applyThemeSettings()');
        assert.deepEqual(painted(kept), [], 'kept in the browser');
        const saved = server(); saved.add('Ours', colours); saved.use(1);
        const tab = await open(new Map(), saved);
        assert.deepEqual(painted(tab), [], 'a saved theme');
        for (const [option, value] of Object.entries(NOW)) assert.equal(tab.colour(option).replace(/FF$/, ''), value.replace(/FF$/, ''), option);
        await tab.save();
        const theme = { ...saved.themes[0], is_active: true };
        assert.equal(tab.run(`themeHasOwnOnTop(${JSON.stringify(theme)})`), false, 'and its card does not say that something was changed on top');
        tab.pick('button-color', '#2563EB'); await tab.save();
        assert.equal(tab.run(`themeHasOwnOnTop(${JSON.stringify(theme)})`), true);
    });
}

test('a set from before with one colour picked looks as if that colour was picked today', async () => {
    const base = { 'card-header-background': '#F8FAFC', ...upper(OLD) }, five = Object.keys(NOW);
    for (const picked of five) for (const value of ['#F0FDF4', '#0F172A', '#166534']) for (const head of ['#F8FAFC', '#FFFFFFFF', '#052E1B']) {
        const colours = { ...base, 'card-header-background': head, [picked]: value };
        const old = await open(new Map([['adminThemeSettings_user_kai', JSON.stringify({ global: { useGlobal: false, colors: colours } })]]), server(), { signIn: false });
        const today = await fresh(); put(today, { [picked]: value });
        const css = (tab) => tab.run('themePartCss(themeSettings.global.colors, "")'), lines = (tab) => five.map((option) => hint(tab, option)).join('|');
        assert.ok(css(today).length > 40 || value === '#F0FDF4' || lines(today).length > 10, 'the pick of today shows');
        assert.deepEqual([css(old), lines(old)], [css(today), lines(today)], `${picked} ${value}, header ${head}`);
    }
});

test('each old default that no field offers shows by itself that a set is from before; without one Gray and Forest are picks', async () => {
    const tab = await fresh(), adopt = (colours) => tab.run(`(() => { const set = ${JSON.stringify({ 'card-header-background': '#052E1B', 'card-item-hover-bg': '#EFF6FF', 'card-item-hover-text': '#64748B', 'card-item-active-bg': '#EFF6FF', 'card-item-active-text': '#166534', ...colours })}; themeAdoptParts(set); return [set['card-header-background'], set['card-item-hover-text']].join(' ').toUpperCase(); })()`);
    assert.equal(adopt({}), '#052E1B #64748B');
    for (const sign of [{ 'card-item-hover-bg': '#f1f5f9' }, { 'card-item-active-bg': '#ede9fe' }, { 'card-item-active-text': '#7c3aed' }, { 'card-item-active-text': '#0a1e81' }]) assert.equal(adopt(sign), '#FFFFFFFF #1E293B', JSON.stringify(sign));
    assert.equal(adopt({ 'card-header-background': '#F8FAFC' }), '#FFFFFFFF #1E293B');
});

test('a colour that is picked now stays after the next sign in, also one that was an old default', async () => {
    const storage = new Map(), themes = server(), tab = await open(storage, themes);
    put(tab, { 'page-background': '#0F172A' });
    assert.deepEqual(painted(tab), [], 'a page colour brings no colour for the head of the cards');
    put(tab, { 'card-header-background': '#052E1B', 'card-item-hover-text': '#64748B' });
    await tab.save();
    const next = await open(storage, themes);
    assert.deepEqual([next.colour('card-header-background'), next.colour('card-item-hover-text')], ['#052E1B', '#64748B']);
    assert.equal(next.rule(HEAD, 'background'), '#052E1B');
});

test('the sample shows a part once a colour is picked for it, with the words that the pages use, and none of them in dark mode', async () => {
    const tab = await fresh(), seen = {}, show = () => tab.run("updatePreview('global')");
    tab.show('theme-preview', { style: { setProperty(name, value) { seen[name] = value; } } });
    const now = () => ['head-pad', 'head-bg', 'hover', 'active'].map((name) => seen[`--preview-${name}`]);
    show();
    assert.deepEqual(now(), ['0px', 'transparent', 'none', 'none']);
    put(tab, { 'card-header-background': '#0F172A', 'card-item-hover-bg': '#0F766E', 'card-item-active-text': '#1E3A8A' });
    show();
    assert.deepEqual(now(), ['10px', '#0F172A', 'block', 'block']);
    assert.deepEqual([seen['--preview-head-text'], seen['--preview-hover-bg'], seen['--preview-hover-text']], [tab.rule(HEAD, 'color'), '#0F766E', tab.rule(HOVER, 'color')]);
    assert.deepEqual([seen['--preview-active-bg'].toUpperCase(), seen['--preview-active-text']], ['#EEF3FD', '#1E3A8A']);
    tab.run('document').documentElement.dataset.theme = 'dark';
    show();
    assert.deepEqual(now(), ['0px', 'transparent', 'none', 'none']);
    // the page has a row for each, and hides it as long as the variable says none
    const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
    for (const [row, name] of [['is-hover', 'hover'], ['is-open', 'active']]) {
        assert.match(html, new RegExp(`class="theme-preview-item ${row}"`));
        assert.match(css, new RegExp(`\\.theme-preview-item\\.${row} \\{ display: var\\(--preview-${name}, none\\);`));
    }
});

test('the notes of the fields follow a switch between light and dark, on Style & Theme only', async () => {
    const tab = await fresh();
    tab.run('var drawn = []; renderThemeControls = (row) => drawn.push(row);');
    tab.fire('admin-color-scheme');
    assert.equal(tab.run('drawn.length'), 0, 'the page was never opened');
    tab.show('theme-settings-form', { children: [{}] });
    tab.fire('admin-color-scheme');
    assert.deepEqual([...tab.run('drawn')], [tab.run('currentSection')]);
});

test('in dark mode every field but the button colour says that it shows in light mode only', async () => {
    const tab = await fresh(), says = (id) => tab.run(`createColorControl(getColorOptionsForSection('global').find((one) => one.id === '${id}'), 'global', false).innerHTML`);
    const ids = [...tab.run("getColorOptionsForSection('global').map((one) => one.id)")], NOTE = 'Shows in light mode only.';
    assert.equal(ids.length, 26);
    assert.deepEqual(ids.filter((id) => says(id).includes(NOTE)), []);
    tab.run('document').documentElement.dataset.theme = 'dark';
    assert.deepEqual(ids.filter((id) => !says(id).includes(NOTE)), ['button-color']);
    assert.deepEqual(ids.filter((id) => says(id).includes('Not in the preview')), []);
    // and that is so: the sheet for dark mode has a rule for the button colour only
    for (const id of ids) assert.equal(tab.run(`themeKitDark({ '${id}': '#0F766E' }, ':root')`) !== '', id === 'button-color', id);
});
// <Jun Kai end>
