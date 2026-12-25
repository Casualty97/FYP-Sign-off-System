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
        mtPlayEnd: () => log.push('playback ended'), mtTwinStep() {}, mtFitHead() {}, mtTwinLoad() {}
    });
    vm.runInContext(['mtTwinLarger', 'mtTwinSmaller', 'mtSetView'].map(part).join('\n'), page);
    return { page, box, twin, log };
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

test('a click on a part or on a new feedback closes the window before its card opens on the page', () => {
    assert.match(code, /mtTwinSmaller\(\); miShowPart\(node\);/);
    const opens = code.match(/rfOpen\(id\)/g).length;
    assert.ok(opens >= 3, `${opens} places open a journey`);
    assert.equal(code.match(/mtTwinSmaller\(\); rfOpen\(id\);/g).length, opens);
    // Escape closes a dialog without a click, so the way back hangs on its close event
    assert.match(code, /addEventListener\('close', \(\) => \{\n {8}E\.map\.after\(E\.twin\);/);
});
// <Jun Kai end>
