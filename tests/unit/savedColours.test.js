// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Style & Theme: colour changes that were saved stay after the next sign in, and two tabs keep each other's changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server, open } = require('./helpers/themePage');

const [NAVY, TEAL, LEAF, AMBER] = ['#0F172A', '#0F766E', '#16A34A', '#D97706'];
const DEFAULT = '#FFFFFFFF', EMERALD = '#047857'; // the button colour of an untouched account and of the starter theme
const button = async (...where) => (await open(...where)).colour('button-color');

// Emerald is in use and a teal button was saved on top of it
async function onTopOfEmerald() {
    const [here, themes] = [new Map(), server()], tab = await open(here, themes);
    await tab.run('useStarterTheme(0)');
    tab.pick('button-color', TEAL);
    await tab.save();
    return { here, themes, tab };
}

test('saved colour changes are there after the next sign in, in this browser and for this account', async () => {
    const [here, themes] = [new Map(), server()], tab = await open(here, themes);
    tab.pick('button-color', TEAL);
    await tab.save();
    assert.match(tab.says().textContent, /saved in this browser/);
    for (let i = 0; i < 2; i += 1) assert.equal(await button(here, themes), TEAL);
    here.delete('adminThemeNote_user_kai');
    assert.equal(await button(here, themes), TEAL, 'colours saved before there was a note stay too');
    assert.equal(await button(new Map(), themes), DEFAULT, 'another browser does not have them');
    assert.equal(await button(here, themes, { name: 'ben' }), DEFAULT, 'nor another account');
    const page = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    assert.match(page, /Changes are kept in this browser; a theme you save is there in every browser\./);
});

test('changes on top of a theme stay, and its card puts the theme itself back', async () => {
    const { here, themes } = await onTopOfEmerald();
    const again = await open(here, themes);
    assert.deepEqual([again.colour('button-color'), again.colour('page-background')], [TEAL, '#ECFDF5']);
    await again.run('loadSavedThemes()');
    const onTop = () => again.run('themeHasOwnOnTop(savedThemesCache[0])'), card = () => again.run('createSavedThemeCard(savedThemesCache[0]).innerHTML');
    assert.equal(onTop(), true);
    assert.match(card(), />Apply<[\s\S]*In use, with your colour changes on top/);
    again.pick('button-color', EMERALD);
    await again.save();
    assert.equal(onTop(), false, 'picked back to the colour of the theme by hand');
    again.pick('button-color', LEAF);
    await again.save();
    await again.run('activateSavedTheme(1)');
    assert.equal(onTop(), false);
    assert.doesNotMatch(card(), />Apply<|on top/);
    assert.equal(await button(here, themes), EMERALD);
});

test('a theme picked in another browser comes here too, and goes when it is given up there', async () => {
    const { here, themes } = await onTopOfEmerald();
    themes.add('Amber', { 'button-color': AMBER });
    const other = await open(new Map(), themes);
    await other.run('loadSavedThemes()');
    await other.run('activateSavedTheme(2)');
    const moved = await open(here, themes, { signIn: false });
    await moved.run('loadSavedThemes()');
    assert.equal(moved.run('themeHasOwnOnTop(savedThemesCache[1])'), false, 'the changes sit on Emerald, not on Amber');
    await moved.run('loadActiveThemeOnLogin()');
    assert.deepEqual([moved.colour('button-color'), moved.colour('page-background')], [AMBER, '#F3F6FA'], 'and nothing of Emerald is left');
    await other.run('resetAllToDefaults()');
    assert.equal(await button(here, themes), DEFAULT);
});

test('a save after another browser picked a theme is the newer choice', async () => {
    const { here, themes, tab } = await onTopOfEmerald();
    themes.add('Amber', { 'button-color': AMBER });
    await tab.run('loadSavedThemes()');
    themes.use(2);
    tab.pick('button-color', LEAF);
    await tab.save();
    assert.equal(tab.run('themeHasOwnOnTop(savedThemesCache[1])'), true, 'the cards know it without opening the page again');
    assert.equal(await button(here, themes), LEAF);
});

test('a server that does not answer takes no saved colour away, at the save or at the sign in', async () => {
    for (const down of [true, 'lost']) {
        const { here, themes, tab } = await onTopOfEmerald();
        themes.down = down;
        tab.pick('button-color', LEAF);
        await tab.save();
        assert.equal(await button(here, themes), LEAF);
        themes.down = false;
        assert.equal(await button(here, themes), LEAF);
        // only the copy of a theme: it stays too
        await tab.run('loadSavedThemes()');
        await tab.run('activateSavedTheme(1)');
        themes.down = down;
        assert.equal(await button(here, themes), EMERALD);
    }
});

test('another account that signed in in another tab does not answer for this one', async () => {
    const { here, themes, tab } = await onTopOfEmerald();
    themes.account = 2;
    themes.use(null); // what the other account has in use: nothing
    tab.pick('page-background', LEAF);
    await tab.save();
    themes.account = 1;
    themes.use(1);
    const again = await open(here, themes);
    assert.deepEqual([again.colour('button-color'), again.colour('page-background')], [TEAL, LEAF]);
});

test('an answer of the sign in that comes late does not undo a save or another theme', async () => {
    for (const newer of ['save', 'theme']) {
        const { here, themes } = await onTopOfEmerald();
        themes.add('Amber', { 'button-color': AMBER });
        here.delete('adminThemeNote_user_kai');
        const tab = await open(here, themes, { signIn: false });
        await tab.run('loadSavedThemes()');
        let answer;
        themes.late = new Promise((resolve) => { answer = resolve; });
        const second = tab.run('loadActiveThemeOnLogin()');
        if (newer === 'save') { tab.pick('button-color', LEAF); tab.run('saveThemeSettings()'); } else await tab.run('activateSavedTheme(2)');
        answer();
        await second;
        assert.equal(tab.colour('button-color'), newer === 'save' ? LEAF : AMBER);
    }
});

test('a reset stays a reset, and one that the server did not take is not called done', async () => {
    const { here, themes, tab } = await onTopOfEmerald();
    themes.down = true;
    await tab.run('resetAllToDefaults()');
    assert.match(tab.says().textContent, /could not be reset/);
    themes.down = false;
    assert.equal(await button(here, themes), TEAL);
    await tab.run('resetAllToDefaults()');
    assert.equal(await button(here, themes), DEFAULT);
});

test('two tabs: the second save keeps the colours of the first one, and a reset clears both', async () => {
    const [here, themes] = [new Map(), server()], one = await open(here, themes), two = await open(here, themes, { signIn: false }), three = await open(here, themes, { signIn: false });
    two.page();
    one.run("themeSettings['users-page'].useGlobal = false");
    one.pick('page-background', NAVY, 'users-page');
    one.pick('navbar-background', LEAF);
    await one.save();
    two.pick('button-color', AMBER);
    await two.save();
    const both = (tab) => [tab.colour('navbar-background'), tab.colour('button-color'), tab.colour('page-background', 'users-page')];
    for (const tab of [two, await open(here, themes)]) assert.deepEqual(both(tab), [LEAF, AMBER, NAVY]);
    const before = new Map(here), four = await open(before, themes, { signIn: false });
    await three.run('resetAllToDefaults()');
    assert.deepEqual(both(await open(here, themes)), ['#FFFFFF', DEFAULT, '#F3F6FA'], 'also what this tab had not seen');
    // a theme takes the overall colours, the own colours of a page stay, also when another tab saved them
    four.run("themeSettings['users-page'].colors['button-color'] = '#D97706'");
    const five = await open(before, themes, { signIn: false });
    await four.save();
    await five.run('useStarterTheme(0)');
    assert.deepEqual([five.colour('button-color', 'users-page'), five.colour('button-color')], [AMBER, EMERALD]);
});

test('the own colours of one page outlive a sign in with a theme in use and a visit to Style & Theme', async () => {
    const { here, themes, tab } = await onTopOfEmerald();
    tab.run("themeSettings['users-page'].useGlobal = false");
    tab.pick('button-color', LEAF, 'users-page');
    await tab.save();
    const again = await open(here, themes);
    again.page();
    again.pick('button-color', AMBER);
    await again.save();
    const last = await open(here, themes);
    assert.deepEqual([last.colour('button-color', 'users-page'), last.colour('button-color')], [LEAF, AMBER]);
});

test('Apply drops the changes that were not saved, on every page', async () => {
    const { here, themes, tab } = await onTopOfEmerald();
    tab.run("themeSettings['users-page'].useGlobal = false");
    tab.pick('button-color', LEAF, 'users-page');
    await tab.run('loadSavedThemes()');
    await tab.run('activateSavedTheme(1)');
    const again = await open(here, themes);
    assert.deepEqual([again.colour('button-color', 'users-page'), again.colour('button-color')], [EMERALD, EMERALD]);
});

test('a page that goes back to the overall colours keeps its own ones for later', async () => {
    const [here, themes] = [new Map(), server()], tab = await open(here, themes);
    tab.run("themeSettings['users-page'].useGlobal = false");
    tab.pick('button-color', LEAF, 'users-page');
    tab.run("themeSettings['users-page'].useGlobal = true");
    await tab.save();
    const again = await open(here, themes);
    assert.equal(again.colour('button-color', 'users-page'), DEFAULT);
    again.run("themeSettings['users-page'].useGlobal = false");
    assert.equal(again.colour('button-color', 'users-page'), LEAF);
});

test('stored colours that cannot be used do not hide the theme in use', async () => {
    for (const stored of ['{"global":{"col', '5', 'true', '{}', null]) {
        const { here, themes } = await onTopOfEmerald();
        if (stored) here.set('adminThemeSettings_user_kai', stored); else here.delete('adminThemeSettings_user_kai');
        assert.equal(await button(here, themes), EMERALD, String(stored));
    }
});

test('stored colours that are cut off give the default colours, and the next save works', async () => {
    const here = new Map([['adminThemeSettings_user_kai', '{"global":{"col']]), themes = server(), tab = await open(here, themes);
    assert.equal(tab.colour('button-color'), DEFAULT);
    tab.pick('button-color', TEAL);
    await tab.save();
    assert.equal(await button(here, themes), TEAL);
});

test('a colour that was picked while the sign in still loads is not thrown away', async () => {
    const { here, themes } = await onTopOfEmerald(), tab = await open(here, themes);
    const second = tab.run('loadActiveThemeOnLogin()');
    tab.pick('button-color', LEAF);
    await second;
    assert.equal(tab.colour('button-color'), LEAF);
});
// <Jun Kai end>
