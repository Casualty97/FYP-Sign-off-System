// A pressed button that waits for its answer gets the keyboard back, and a person who went on is left alone.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const js = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8').split('\r\n').join('\n');

function pageOf() {
    const heard = {}, focused = [];
    let watch = null;
    const document = { body: { id: 'body' }, documentElement: {}, addEventListener: (type, fn) => { (heard[type] = heard[type] || []).push(fn); } };
    document.activeElement = document.body;
    const button = (id) => {
        const b = { id, disabled: false, dataset: {}, closest: () => b, focus: (how) => { if (b.disabled) return; document.activeElement = b; focused.push([id, how]); (heard.focusin || []).forEach((fn) => fn({ target: b })); } };
        return b;
    };
    const page = vm.createContext({ document, MutationObserver: class { constructor(fn) { watch = fn; } observe() {} } });
    vm.runInContext(js('keepKeyboard.js'), page, { filename: 'keepKeyboard.js' });
    return {
        page, document, focused, button,
        fire: (type, event) => heard[type].forEach((fn) => fn(event)),
        turn(b, off) { b.disabled = off; if (off && document.activeElement === b) document.activeElement = document.body; watch([{ target: b }]); }
    };
}

test('the button has the keyboard again once it works again, and the page does not jump', () => {
    const p = pageOf(), check = p.button('check'), other = p.button('other');
    check.focus(); p.fire('click', { target: check }); p.turn(check, true);
    assert.equal(p.document.activeElement, p.document.body);
    assert.equal(p.page.keyboardHolder(), check, 'a repaint knows whose keyboard it is');
    p.turn(other, true); p.turn(other, false);
    assert.equal(p.document.activeElement, p.document.body, 'another button that comes back takes nothing');
    p.turn(check, false);
    assert.equal(p.document.activeElement, check);
    assert.equal(JSON.stringify(p.focused.at(-1)), '["check",{"preventScroll":true}]');
    // a button that was pressed and never switched off is not looked for when another one comes back
    p.fire('click', { target: check }); p.document.activeElement = p.document.body;
    p.turn(other, true); p.turn(other, false);
    assert.equal(p.document.activeElement, p.document.body);
});

test('Enter in a field presses the button of its form, and the keyboard stays in the field', () => {
    const p = pageOf(), field = p.button('field'), save = p.button('save');
    field.focus(); p.fire('click', { target: save });
    p.turn(save, true); p.turn(save, false);
    assert.equal(p.document.activeElement, field);
});

test('a person who went on while it waited is left alone', () => {
    for (const go of ['Tab', 'click', 'focus']) {
        const p = pageOf(), check = p.button('check'), next = p.button('next');
        check.focus(); p.fire('click', { target: check }); p.turn(check, true);
        if (go === 'Tab') p.fire('keydown', { key: 'Tab' });
        else if (go === 'click') p.fire('click', { target: { closest: () => null } });
        else next.focus();
        p.turn(check, false);
        assert.notEqual(p.document.activeElement, check, go);
    }
    // the thing somebody went to is gone before the first button is back
    const p = pageOf(), check = p.button('check'), next = p.button('next');
    check.focus(); p.fire('click', { target: check }); p.turn(check, true);
    next.focus(); p.document.activeElement = p.document.body;
    p.turn(check, false);
    assert.equal(p.document.activeElement, p.document.body);
});

test('a button drawn again while it waits hands the keyboard on to the new one', () => {
    const p = pageOf(), old = p.button('old'), waits = p.button('new');
    waits.disabled = true;
    old.focus(); p.fire('click', { target: old }); p.turn(old, true);
    old.dataset.act = 'again';
    vm.runInContext('const mi = { html: new Map() };\n' + /function miSet[\s\S]*?\n\}/.exec(js('maintenanceIncidents.js'))[0], p.page);
    const box = { contains: (x) => x === old, querySelector: (q) => (q === '[data-act="again"]' ? waits : null), querySelectorAll: () => [], scrollTop: 0 };
    assert.equal(p.page.miSet(box, 'Checking'), true);
    assert.equal(p.page.keyboardHolder(), waits);
    p.turn(waits, false);
    assert.equal(p.document.activeElement, waits);
});
// <Jun Kai end>
