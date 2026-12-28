// Owner: Role 3, Jun Kai.
// The larger view of the live twin: the twin itself moves into the window, so there is one 3D scene, and it comes back
// whichever way the window closes. The real functions of maintenance.js run here with a fake page.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8').split('\r\n').join('\n');
const part = (name) => new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0];

function pageOf() {
    const log = [], inner = { append: (el) => log.push(el === twin ? 'moved into the window' : 'moved something else') };
    const twin = { hidden: false }, view = () => ({ setAttribute() {} });
    const box = { open: false, showModal() { if (box.open) throw new Error('already open'); box.open = true; log.push('opened'); }, close() { box.open = false; log.push('closed'); } };
    const page = vm.createContext({
        document: { getElementById: (id) => (id === 'mt-twin-large' ? box : null) }, mtQ: (sel, root) => (root === box && sel === '.va-dialog-inner' ? inner : null),
        mt: { twinDead: false, twinLoad: true, el: { twin, view: { map: view(), twin: view() }, views: { classList: { toggle() {} } } } },
        mtPlayEnd: () => log.push('playback ended'), mtTwinStep() {}, mtFitHead() {}, mtTwinLoad() {},
        maintenanceTwinPlan: { details: (v) => ({ live: v }) }, maintenancePlayback: { details: (data, t) => ({ then: [data, t] }) }, console
    });
    vm.runInContext(['mtTwinLarger', 'mtTwinSmaller', 'mtSetView', 'mtTwinIsLarge', 'mtTwinMore', 'mtTwinKeepOff'].map(part).join('\n'), page);
    return { page, box, twin, log };
}
// the page with a loaded 3D view: more holds what its labels were last given, avoid what they keep off
function loadedPage() {
    const p = pageOf(), mt = p.page.mt, got = { more: 'nothing yet', avoid: null };
    mt.twin = { setMore: (v) => { got.more = v; }, setAvoid: (v) => { got.avoid = [...v]; } };
    Object.assign(mt, { twinIn: { o: 'the overview' }, health: 'the checks', healthAt: 'their time', live: 'the readings', play: null });
    Object.assign(mt.el, { play: { tag: { hidden: true } }, turn: 'turn note', title: 'title', more: 'button', switcher: 'switch' });
    return { ...p, mt, got };
}

test('the twin moves into the window once, and only while it is shown', () => {
    const p = pageOf();
    p.page.mtTwinLarger();
    p.page.mtTwinLarger();
    assert.deepEqual(p.log, ['moved into the window', 'opened']);
    p.page.mtTwinSmaller();
    p.page.mtTwinSmaller();
    assert.deepEqual(p.log.slice(2), ['closed']);
    p.twin.hidden = true;
    p.page.mtTwinLarger();
    assert.equal(p.box.open, false, 'the map has no larger view');
});

test('a 3D view that stops, or the Map button, closes the window too', () => {
    const p = pageOf();
    p.page.mtTwinLarger();
    p.page.mt.twinDead = true;
    p.page.mtSetView('twin');
    assert.equal(p.box.open, false);
    assert.equal(p.twin.hidden, true);
});

test('the labels have their extra line only in the larger view, and in the playback only the values of that moment', () => {
    const { page, box, mt, got } = loadedPage();
    page.mtTwinMore();
    assert.equal(got.more, null, 'none in the card');
    page.mtTwinLarger();
    const { o, health, healthAt, live } = got.more.live;
    assert.deepEqual([o, health, healthAt, live], ['the overview', 'the checks', 'their time', 'the readings']);
    // the server gives no answer: no old value stays, also not the ones that nobody emptied
    for (const [where, key] of [[mt, 'failed'], [mt.twinIn, 'silent']]) {
        where[key] = true;
        page.mtTwinMore();
        assert.equal(got.more, null, 'no old value');
        where[key] = false;
        page.mtTwinMore();
        assert.ok(got.more.live);
    }
    mt.failed = true;
    // a playback that is still loading shows no value of now under its tag
    mt.play = { data: null, t: null };
    page.mtTwinMore();
    assert.equal(got.more, null);
    mt.play = { data: 'what was saved', t: 5 };
    page.mtTwinMore();
    assert.deepEqual([...got.more.then], ['what was saved', 5]);
    box.open = false;
    page.mtTwinMore();
    assert.equal(got.more, null);
    // new values come with each reading of the server PC, each painted state (the slider of the playback too) and the start of a playback
    assert.match(part('mtPaintLive'), /mt\.barsKey = key;\n {4}mtTwinMore\(\);/);
    assert.match(part('mtTwinRepaint'), /\n {4}mtTwinMore\(\);\n {4}mtTwinEvents\(\);/);
    assert.match(part('mtPlayStart'), /setBars\(null, 0, ''\);\n {4}mtTwinMore\(\);/);
    // and the window gives the line back when it closes, by whatever way
    assert.match(code, /addEventListener\('close', \(\) => \{\n {8}E\.map\.after\(E\.twin\);\n {8}mtTwinKeepOff\(\);\n {8}mtTwinMore\(\);/);
});

test('the labels keep off the note in the corner, and in the card off the title row over the scene too', () => {
    const { page, mt, got } = loadedPage();
    page.mtTwinKeepOff();
    assert.deepEqual(got.avoid, ['turn note', 'title', 'button', 'switch']);
    mt.el.play.tag.hidden = false;
    page.mtTwinKeepOff();
    assert.deepEqual(got.avoid, [mt.el.play.tag, 'title', 'button', 'switch'], 'during the playback the tag with its time');
    page.mtTwinLarger();
    assert.deepEqual(got.avoid, [mt.el.play.tag], 'the window has its own title above the scene');
    // Larger view moved up, so the playback button is the one in the strip
    assert.match(code, /open: mtQ\('\.mt-twin-foot \.mt-play-open', pathEl\)/);
});

test('the notes of the scene start under the title row, whatever its height is', () => {
    const set = {}, page = vm.createContext({ mt: { el: { head: { offsetTop: 12, offsetHeight: 61.2 }, views: { style: { setProperty: (k, v) => { set[k] = v; } } } } } });
    vm.runInContext(part('mtFitHead') + '\nmtFitHead();', page);
    assert.equal(set['--mt-head-b'], '82px');
});

test('a click on a part or on a new feedback closes the window before its card opens on the page', () => {
    assert.match(code, /mtTwinSmaller\(\); miShowPart\(node\);/);
    const opens = code.match(/rfOpen\(id\b/g).length;
    assert.ok(opens >= 3, `${opens} places open a journey`);
    assert.equal(code.match(/mtTwinSmaller\(\); rfOpen\(id\b/g).length, opens);
    // Escape closes a dialog without a click, so the way back hangs on its close event, and so does the keyboard
    assert.match(code, /addEventListener\('close', \(\) => \{\n {8}E\.map\.after\(E\.twin\);[^}]*E\.more\.focus\(/);
});
// <Jun Kai end>
