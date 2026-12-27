// Owner: Role 3, Jun Kai.
// Unit tests for text that a visitor or staff typed and that a page puts into its HTML: the name on Live Pulse, a question
// and its options, the name of a frame and a Bluetooth id. Such a text stays a text, also inside an attribute, where a quote
// sign would end the attribute and add new ones. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const read = (file) => fs.readFileSync(path.join(FRONTEND, file), 'utf8');
const TYPED = `Ann" data-mark="1' data-mark='2 <i data-mark="3">&amp;`;

// what a browser gives back for a text that was put into an element: it leaves the quote signs as they are
const element = () => ({ text: '', dataset: {}, style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, set textContent(value) { this.text = String(value); }, get innerHTML() { return this.html ?? this.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }, set innerHTML(html) { this.html = html; } });
const plain = (html) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

// the tags of a piece of HTML as a browser reads them: the name of the tag and its attributes with their values
function tagsOf(html) {
    return [...html.replace(/<!--[^]*?-->/g, '').matchAll(/<([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)].map(([, tag, inside]) => ({
        tag, attributes: Object.fromEntries([...inside.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map((m) => [m[1], plain(m[2] ?? m[3] ?? m[4] ?? '')]))
    }));
}
const marked = (html) => tagsOf(html).filter((one) => 'data-mark' in one.attributes).length;

// runs the scripts of a page on a stand in for the browser
function page(files, more = {}) {
    const parts = {};
    const world = vm.createContext({
        console: { log() {}, warn() {}, error() {} }, URLSearchParams, Intl, addEventListener() {}, setInterval() {}, setTimeout() {}, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} }, navigator: {},
        location: { search: '' }, document: { addEventListener() {}, createElement: element, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => (parts[id] ||= element()), documentElement: { classList: { add() {} } } }, ...more
    });
    world.window = world;
    for (const file of files) vm.runInContext(read(file), world, { filename: file });
    return { parts, world, run: (code) => vm.runInContext(code, world) };
}

test('the reader of this test sees an attribute that a typed text adds', () => {
    for (const html of [`<div title="${TYPED}">x</div>`, `<div title='${TYPED}'>x</div>`, `<div>${TYPED}</div>`]) assert.ok(marked(html) > 0, html);
    assert.deepEqual(tagsOf(`<b title="a &quot;b&quot; > c" hidden>`), [{ tag: 'b', attributes: { title: 'a "b" > c', hidden: '' } }]);
});

test('a visitor name on Live Pulse stays inside its leaf, and is shown as it was typed', () => {
    const pulse = page(['pulse/pulse.js']);
    pulse.world.given = [{ name: TYPED, badge: TYPED }, { name: 'Ben', badge: 'Climate Champion' }];
    pulse.run(`renderTree(given); renderBadgeEarners(given); renderPledges([{ pledge: given[0].name, displayName: given[0].name, badge: given[0].name }]); renderBadgeBreakdown([{ badge: given[0].name, count: 1 }]);`);
    const [typed, usual] = tagsOf(pulse.parts['pulse-leaves'].innerHTML).filter((one) => one.tag === 'div');
    assert.deepEqual([Object.keys(typed.attributes), typed.attributes.title], [Object.keys(usual.attributes), `${TYPED} - ${TYPED}`]);
    for (const id of ['pulse-leaves', 'badge-earners', 'newest-pledges', 'badge-breakdown']) {
        const html = pulse.parts[id].innerHTML;
        assert.equal(marked(html), 0, id);
        assert.ok(plain(html).includes(TYPED), id);
    }
    assert.deepEqual(['escapeHtml(null)', 'escapeHtml(undefined)', 'escapeHtml(0)'].map(pulse.run), ['', '', '0']);
});

test('a question and its options on the kiosk page stay texts', () => {
    const kiosk = page(['feedback/js/navigation.js', 'feedback/js/questions.js'], {
        currentLanguage: 'en', translations: { en: { ratingPoor: 'Poor', ratingGood: 'Good' } }, translateKnownDynamicText: (text) => String(text).trim(), getDynamicLanguageText: () => ({ answerPlaceholder: 'Your answer', yes: 'Yes', no: 'No' })
    });
    for (const question_type of ['text', 'yesno', 'rating', 'choice']) {
        kiosk.world.given = { id: 4, question_text: TYPED, question_type, is_required: 1, options: [{ option_label: TYPED }, { option_label: 'Trees & "green" energy' }] };
        const html = kiosk.run('createQuestionElement(given, 1).innerHTML');
        assert.equal(marked(html), 0, question_type);
        const tags = tagsOf(html);
        assert.equal(tags.find((one) => one.tag === 'label').attributes['data-original-text'], TYPED, 'the other languages start from this text');
        assert.ok(plain(html).includes(`1. ${TYPED} *`), question_type);
        if (question_type !== 'choice') continue;
        assert.deepEqual(tags.filter((one) => one.tag === 'input').map((one) => one.attributes.value), [TYPED, 'Trees & "green" energy'], 'the answer that is saved');
        assert.deepEqual(tags.filter((one) => one.tag === 'span').map((one) => one.attributes['data-original-text']), [TYPED, 'Trees & "green" energy']);
    }
});

test('the name of a frame on the kiosk page stays a text', async () => {
    const made = [];
    const overlays = [{ theme_id: 'nature', display_name: TYPED, desktop_filename: '/assets/a.png', mobile_filename: '/assets/b.png' }];
    const kiosk = page(['feedback/js/navigation.js', 'feedback/js/overlays.js'], {
        currentDevice: 'desktop', overlayData: {}, kioskParameters: {}, kioskParametersLoadPromise: null, fetch: async () => ({ json: async () => ({ success: true, overlays }) })
    });
    kiosk.world.document.createElement = () => { const one = element(); made.push(one); return one; };
    await kiosk.run('loadOverlayOptions()');
    assert.deepEqual([made.length, marked(made[0].innerHTML), plain(made[0].innerHTML).includes(`<div class="theme-name">${TYPED}</div>`)], [1, 0, true]);
});

test('a Bluetooth id reaches the buttons of its card whole, whatever it holds', () => {
    const id = `A\\'" data-mark="1`;
    const admin = page(['admin/js/analysis.js', 'admin/js/navigation.js'], { uiIcon: () => '', formatAssetDate: String });
    admin.world.given = [{ bluetoothId: id, name: TYPED, category: TYPED, location: TYPED, notes: TYPED, status: 'nearby' }];
    admin.run('bluetoothAssetData = given; renderBluetoothAssets()');
    const html = Object.values(admin.parts).map((one) => one.innerHTML).find((text) => text.includes('asset-card')) || '';
    const presses = tagsOf(html).filter((one) => one.tag === 'button').map((one) => one.attributes.onclick);
    assert.deepEqual([presses.length, marked(html)], [2, 0]);
    for (const press of presses) assert.equal(vm.runInNewContext(press, { showAddAssetModal: (value) => value, deleteAsset: (value) => value }), id);
});

// Every function that a page uses for a text inside an attribute has to change the quote signs too
test('no page uses an escape function in an attribute that leaves a quote sign', () => {
    const files = fs.readdirSync(FRONTEND, { recursive: true }).map((file) => file.replaceAll('\\', '/')).filter((file) => file.endsWith('.js') && !/vendor|assets\//.test(file));
    const functionIn = (text, name) => (new RegExp(`^function ${name}\\([^]*?\\n\\}`, 'm').exec(text) || [])[0];
    const seen = [];
    for (const file of files) {
        const text = read(file);
        for (const name of new Set([...text.matchAll(/="[^"`<>]*\$\{\s*(\w*escape\w*)\(/gi)].map((m) => m[1]))) {
            const source = functionIn(text, name) || files.filter((one) => one.split('/')[0] === file.split('/')[0]).map((one) => functionIn(read(one), name)).find(Boolean);
            assert.ok(source, `${name} of ${file} was not found`);
            const world = vm.createContext({ document: { createElement: element } });
            world.window = {};
            assert.doesNotMatch(vm.runInContext(`${source}; ${name}(given)`, Object.assign(world, { given: `"'<` })), /["'<]/, `${name} in ${file}`);
            seen.push(`${file} ${name}`);
        }
    }
    assert.ok(seen.length > 15 && seen.includes('pulse/pulse.js escapeHtml') && seen.includes('feedback/js/questions.js escapePassportHtml'), seen.join('\n'));
});
// <Jun Kai end>
