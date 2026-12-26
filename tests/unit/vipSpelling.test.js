// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// VIPs with an accent: the VIP list takes "Renée Lim" and "Renee Lim" for one name, the tree for two. The page (vips.js and
// tree.js) runs against the real admin routes, with a stand in for the table that compares names the way MySQL does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let list = []; // the names in vip_management
let broken = ''; // the kind of change that the database refuses
let lost = ''; // the kind of request whose answer never comes back
const plain = (name) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const db = {
    run(sql, params, done) {
        const at = list.findIndex((name) => plain(name) === plain(String(params[0])));
        if (broken && sql.trim().startsWith(broken)) return done.call({}, new Error('made up'));
        if (/^\s*INSERT INTO vip_management/.test(sql)) {
            if (at >= 0) return done.call({}, Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }));
            list.push(params[0]);
            return done.call({ lastID: list.length }, null);
        }
        if (/^DELETE FROM vip_management/.test(sql) && at >= 0) list.splice(at, 1);
        return done && done.call({ changes: at >= 0 ? 1 : 0 }, null);
    },
    get(sql, params, done) { const found = /FROM vip_management WHERE name = \?/.test(sql) && list.find((name) => plain(name) === plain(params[0])); done(null, found ? { name: found } : { name: 'vip_management' }); },
    all(sql, params, done) { done(null, list.map((name, i) => ({ id: i, name }))); }
};
const file = require.resolve('../../backend/core/db');
require.cache[file] = { id: file, filename: file, loaded: true, exports: { ...db, query: db.all, pool: { query() {}, promise: () => ({ query: async () => [[]] }), on() {} }, sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }), onNewPool() {} } };
const routes = require('../../backend/features/admin/routes');

const send = async (url, options = {}) => { const answer = await ask(url, options); if (lost === (options.method || 'GET')) throw new Error('Failed to fetch'); return answer; };
const ask = (url, { method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const req = { method, url: url.replace('/api/admin', ''), originalUrl: url, body: body ? JSON.parse(body) : {}, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: { user: { id: 1, username: 'tester', role: 'system_admin' } }, get() {} };
    const res = { statusCode: 200, set() { return res; }, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ ok: res.statusCode < 400, status: res.statusCode, headers: { get: () => 'application/json' }, json: async () => value }); return res; } };
    routes.handle(req, res, (error) => reject(error || new Error('no route ' + url)));
});

// the Tree Leaves page of a System Admin. leaves: names on the tree, or null when the tree could not be loaded
function page(leaves) {
    const parts = {}, told = [];
    const part = () => ({ innerHTML: '', textContent: '', value: '', dataset: {}, classList: { add() {} }, addEventListener() {}, focus() {}, querySelector() { const own = this; return { focus() {}, addEventListener(type, press) { own.press = press; } }; } });
    const world = vm.createContext({
        console: { log() {}, error() {}, warn() {} }, fetch: send, setTimeout() {}, CustomEvent: class {}, localStorage: { setItem: (key) => { told.push(key); } }, sessionStorage: { getItem: () => 'system_admin' },
        loadTreeStageSelection() {}, loadAvailableTreeBackgrounds() {}, window: { addEventListener() {}, dispatchEvent() {} }, uiIcon: () => '', uiPill: (tone, text) => `[${tone}] ${text}`, showNotification() {},
        document: { readyState: 'loading', addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => (/^(vip-|dt-)/.test(id) ? parts[id] = parts[id] || part() : null) }
    });
    for (const name of ['tree.js', 'vips.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8'), world, { filename: name });
    // the tree compares the letters as they are, only capitals do not matter (backend/features/tree/routes.js)
    world.rows = leaves && leaves.map((leaf, id) => ({ id, hasPublicName: true, ...(leaf.name ? leaf : { name: leaf, isVip: list.some((vip) => vip.toLowerCase() === leaf.toLowerCase()) }) }));
    vm.runInContext('updateDigitalTreeTable(rows)', world);
    const text = (id) => (parts[id] ? parts[id].innerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '');
    const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(setImmediate); };
    return {
        told, text, html: (id) => parts[id].innerHTML, load: async () => { world.loadTreePreview = () => {}; await world.loadDigitalTreeData(); }, press: async (id) => { const done = parts[id].press(); assert.ok(!parts[id].innerHTML.includes('<button'), 'one click is enough'); await done; await settle(); },
        make: async (name, button = {}) => { await world.makeVip(name, button); await settle(); },
        add: async (name) => { world.document.getElementById('vip-name-input').value = name; await world.addVip(); await settle(); },
        remove(name) { const row = part(); row.dataset.vipIndex = 0; vm.runInContext(`vipData = [{ name: ${JSON.stringify(name)} }]`, world); world.vipListClick({ target: { closest: () => ({ dataset: { vipAction: 'ask' }, closest: () => row }) } }); return row.innerHTML.replace(/<[^>]*>/g, ' '); },
        golden: () => vm.runInContext('treeVisitorRows.filter((row) => row.isVip).map((row) => row.name).join()', world)
    };
}

test('Make VIP names the other spelling that is on the list, and does not call the leaf golden', async () => {
    list = ['Renee Lim'];
    const tree = page(['Renée Lim', 'Renee Lim', 'Tan Wei']);
    await tree.make('Renée Lim');
    assert.equal(tree.golden(), 'Renee Lim');
    assert.match(tree.text('dt-status'), /The VIP list has Renee Lim\..* a leaf of Renée Lim stays green.* The golden leaf of Renee Lim turns green if you change it/);
    await tree.press('dt-status');
    assert.deepEqual(list, ['Renée Lim']);
    assert.equal(tree.golden(), 'Renée Lim');
    assert.match(tree.text('dt-status'), /Renée Lim is now a VIP, in place of Renee Lim/);
    await tree.make('renée lim');
    assert.match(tree.text('dt-status'), /renée lim is already a VIP/, 'capitals do not matter to either of them');
});

test('a change of the spelling that stops half way says what the list holds now', async () => {
    list = ['Renee Lim'];
    const tree = page(['Renée Lim', 'Renee Lim']), button = {};
    try {
        await tree.make('Renée Lim', button);
        assert.equal(button.disabled, false, 'Make VIP can be pressed again');
        broken = 'DELETE';
        await tree.press('dt-status');
        assert.match(tree.text('dt-status'), /^\[down\] The VIP list still has Renee Lim: /);
        assert.deepEqual([list, tree.golden()], [['Renee Lim'], 'Renee Lim']);
        broken = '';
        await tree.make('Renée Lim');
        broken = 'INSERT';
        await tree.press('dt-status');
        assert.match(tree.text('dt-status'), /^\[down\] Renee Lim is off the VIP list, but Renée Lim is not on it: ./);
        assert.deepEqual([list, tree.golden()], [[], '']);
        broken = '';
        // an answer that is lost, or somebody who was faster: the list decides what is said
        for (const [answer, meanwhile] of [['DELETE', null], ['POST', null], ['', []], ['', ['Renée Lim']]]) {
            list = ['Renee Lim'];
            await tree.make('Renée Lim');
            if (meanwhile) list = meanwhile;
            lost = answer;
            tree.told.length = 0;
            await tree.press('dt-status');
            lost = '';
            assert.match(tree.text('dt-status'), /^\[ok\] Renée Lim is now a VIP, in place of Renee Lim$/);
            assert.deepEqual([list, tree.golden(), tree.told], [['Renée Lim'], 'Renée Lim', ['tree-vip-refresh']]);
            assert.match(tree.html('vip-list'), /Renée Lim/);
        }
        list = ['Renee Lim'];
        await tree.make('Renée Lim');
        lost = 'GET';
        await tree.press('dt-status');
        assert.match(tree.text('dt-status'), /^\[down\] The VIP list could not be read after the change/);
    } finally { broken = lost = ''; }
    list = ['<b>Ann'];
    await tree.make('<b>Ánn');
    assert.ok(!tree.html('dt-status').includes('<b>'), 'a name is text, never a part of the page');
});

test('Add VIP says when no leaf shows the name, and which leaf is close', async () => {
    list = [];
    const tree = page(['Renée Lim', 'Tan Wei']);
    await tree.add('Renee Lim');
    assert.match(tree.text('vip-status'), /No leaf showed this name when this page last read the tree\. A leaf shows Renée Lim: press Make VIP on it/);
    assert.equal(tree.golden(), '');
    await tree.add('Siti');
    assert.match(tree.text('vip-status'), /^\[info\] Siti is on the VIP list\. No leaf showed this name when this page last read the tree\.$/);
    await tree.add('tan wei');
    assert.match(tree.text('vip-status'), /^\[ok\] tan wei is now a VIP\.$/);
    assert.equal(tree.golden(), 'Tan Wei');
    await tree.add('RENÉE LIM');
    assert.match(tree.text('vip-status'), /The VIP list has Renee Lim\. The tree goes by the exact letters/);
    // the VIP with the golden leaf, typed without the accent: a change would only take the gold away
    list = ['Renée Lim'];
    const right = page(['Renée Lim']);
    await right.add('Renee Lim');
    assert.match(right.text('vip-status'), /^\[info\] The VIP list has Renée Lim, so nothing was changed\. No leaf showed Renee Lim when this page last read the tree\.$/);
    // vowel signs are letters, no accents
    const tamil = page(['கவி']);
    await tamil.add('கவ');
    assert.doesNotMatch(tamil.text('vip-status'), /press Make VIP/);
    // a leaf without a name to show does not count, whatever is written on its row
    const hidden = page([{ name: 'Anonymous visitor', hasPublicName: false }, { name: 'Ong Bee', archived: true }]);
    for (const name of ['Anonymous visitor', 'Ong Bee']) {
        await hidden.add(name);
        assert.match(hidden.text('vip-status'), /No leaf showed this name when this page last read the tree\.$/);
    }
    // a tree that could not be loaded has no answer about its leaves
    const blind = page(['Ong Bee']);
    await blind.load();
    await blind.add('Mei');
    assert.match(blind.text('vip-status'), /^\[ok\] Mei is now a VIP\.$/);
});

test('Remove only promises a green leaf that is there', () => {
    list = ['Mei', 'Tan Wei'];
    const tree = page(['Mei', 'mei', 'Tan Wei']);
    assert.match(tree.remove('Mei'), /The 2 leaves turn green again\./);
    assert.match(tree.remove('Tan Wei'), /The leaf turns green again\./);
    assert.match(tree.remove('Siti'), /No leaf showed this name when this page last read the tree\./);
    assert.match(page(null).remove('Mei'), /A golden leaf with this name turns green again\./);
});

test('a name over the limit gets a sentence', async () => {
    list = [];
    const tree = page([]);
    await tree.add('x'.repeat(256));
    assert.match(tree.text('vip-status'), /^\[down\] x+ was not added: a name can have at most 255 letters\.$/);
    assert.deepEqual(list, []);
    assert.equal((await ask('/api/admin/vips', { method: 'POST', body: JSON.stringify({ name: 'é'.repeat(255) }) })).status, 200);
});
// <Jun Kai end>
