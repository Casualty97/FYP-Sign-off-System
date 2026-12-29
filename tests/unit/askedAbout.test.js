// Owner: Role 3, Jun Kai.
// Unit tests for the questions of the admin page (uiKit.js) that are about something open on the page: such a question goes away once
// Back, Forward or another address shows something else, and a key that is held down answers none. The real script runs on a small
// stand in for the browser. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8').replace(/\r\n/g, '\n');
const settle = async () => { for (let i = 0; i < 9; i++) await new Promise((resolve) => setImmediate(resolve)); }; // the page's timers run at once below

function browser() {
    const heard = {}, on = (where) => (kind, act) => { (heard[where + kind] = heard[where + kind] || []).push(act); }, made = [];
    const part = () => ({ textContent: '', dataset: {}, style: {}, own: {}, focus() {}, select() {}, setAttribute() {}, before() {}, addEventListener(kind, act) { this.own[kind] = act; } });
    // a dialog tells that it was closed a moment later, as in a browser
    const dialog = () => {
        const parts = {}, closed = [], names = new Set();
        return { ...part(), open: false, classList: { add: (name) => names.add(name), remove: (name) => names.delete(name), contains: (name) => names.has(name) }, querySelector: (selector) => (parts[selector] = parts[selector] || part()), showModal() { this.open = true; }, remove() {},
            close() { this.open = false; setImmediate(() => closed.forEach((act) => act())); }, addEventListener(kind, act) { if (kind === 'close') closed.push(act); else this.own[kind] = act; } };
    };
    const page = vm.createContext({
        console, setTimeout: (act) => setImmediate(act), clearTimeout: clearImmediate, requestAnimationFrame() {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => 'system_admin' },
        document: { activeElement: null, documentElement: { getAttribute: () => null }, body: { appendChild() {} }, contains: () => false, getElementById: (id) => page.parts[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener: on('document '), createElement: () => { const made1 = dialog(); made.push(made1); return made1; } },
        window: { addEventListener: on('window '), matchMedia: () => ({ matches: false, addEventListener() {} }) }, parts: {}
    });
    vm.runInContext(source('uiKit.js'), page, { filename: 'uiKit.js' });
    const press = () => made.at(-1).querySelector('form').own.submit({ preventDefault() {} });
    return { page, made, dialog, press, address: () => (heard['window hashchange'] || []).forEach((act) => act()), key: (event) => (heard['document keydown'] || []).forEach((act) => act(event)) };
}

test('a question about something on the page goes away when the page shows something else', async () => {
    const b = browser(), ask = (still) => { const seen = {}; b.page.uiConfirm({ title: 'Send it?', still }).then((answer) => { seen.answer = answer; }); return seen; };
    let shown = true;
    const own = ask(() => shown), other = ask();
    b.address();
    await settle();
    assert.deepEqual([own.answer, b.made[0].open], [undefined, true], 'another address with the same thing on the page');
    shown = false;
    b.address();
    await settle();
    assert.deepEqual([own.answer, b.made[0].open, other.answer, b.made[1].open], [false, false, undefined, true], 'as if it was cancelled, and a question about nothing on the page stays');
    b.address();
    b.page.uiDropQuestions();
    await settle();
    assert.equal(vm.runInContext('uiAskedAbout.size', b.page), 0, 'it is forgotten');
    // the scripts that open what the address names hear of it after this one, as on the page
    shown = true;
    const next = ask(() => shown);
    b.page.window.addEventListener('hashchange', () => { shown = false; });
    b.address();
    await settle();
    assert.equal(next.answer, false);
    // answered, and the page changes while the window fades: it is gone at once, and the caller asks still() itself
    shown = true;
    const late = ask(() => shown);
    b.press();
    shown = false;
    b.page.uiDropQuestions();
    assert.equal(b.made.at(-1).open, false);
    await settle();
    assert.equal(late.answer, true);
    // the server is asked for the answer: the window waits for it, because it still has to say what came of it
    shown = true;
    let checked;
    const box = {};
    b.page.uiPrompt({ title: 'Your password', value: 'x', still: () => shown, check: () => new Promise((done) => { checked = done; }) }).then((answer) => { box.answer = answer; });
    b.press();
    await settle();
    shown = false;
    b.page.uiDropQuestions();
    await settle();
    assert.deepEqual([b.made.at(-1).open, box.answer], [true, undefined]);
    checked('That password is not right.');
    await settle();
    b.page.uiDropQuestions();
    await settle();
    assert.deepEqual([b.made.at(-1).open, box.answer], [false, null]);
});

test('Approve a fix goes away with the panel of its incident', async () => {
    const b = browser(), { page } = b, box = b.dialog(), approve = source('incidents.js');
    Object.assign(page.parts, { 'incidents-approve-dialog': box });
    for (const id of ['title', 'sub', 'kv', 'error', 'go', 'cancel']) page.parts['incidents-approve-' + id] = box.querySelector(id);
    Object.assign(page, { incidentsDetail: new Map([['7', { data: { fix: { key: 'start-kiosk', label: 'Start the kiosk server' } } }]]), incidentsApproveFor: null, incidentsIsAdmin: () => true, incidentsUsername: () => 'jane', escapeHtmlSafe: String, mi: { faultId: '7' }, incidentsPageOpen: () => true });
    vm.runInContext(approve.slice(approve.indexOf('function openIncidentApprove'), approve.indexOf('// ---- the settings drawer ----')) + source('maintenanceIncidents.js').match(/\nconst miPanelShows = .*/)[0], page);
    for (const other of ['8', null]) {
        page.mi.faultId = '7';
        page.openIncidentApprove(7);
        b.address();
        await settle();
        assert.equal(box.open, true);
        page.mi.faultId = other;
        // pressed already: it says what the server answers, and its title says for which incident
        page.parts['incidents-approve-go'].disabled = true;
        b.address();
        await settle();
        assert.equal(box.open, true);
        page.parts['incidents-approve-go'].disabled = false;
        b.address();
        await settle();
        assert.equal(box.open, false, String(other));
    }
    // the server says no: beside the question while its incident is still in the panel, else in a note with its number
    const notes = [], error = page.parts['incidents-approve-error'];
    Object.assign(page, { incidentsFetch: async () => { throw new Error('Another fix is running.'); }, showNotification: (...said) => { notes.push(said); }, document: { ...page.document, getElementById: (id) => page.parts[id] } });
    for (const other of ['7', '8']) {
        page.mi.faultId = '7';
        page.openIncidentApprove(7);
        const asked = page.confirmIncidentApprove();
        page.mi.faultId = other;
        await asked;
        await settle();
        assert.deepEqual([box.open, error.textContent, notes], other === '7' ? [true, 'Another fix is running.', []] : [false, 'Another fix is running.', [['Incident #7: Another fix is running.', 'error']]]);
        box.close();
    }
    // Cancel while the server is asked. By then the window is gone, asks about another incident, or about the same one again, or it is on its way out.
    // What the server did counts either way: the incident is read again, and a fix that runs is watched
    page.incidentsDetail.set('8', page.incidentsDetail.get('7'));
    const read = [];
    Object.assign(page, { incidentsDetailStale: new Set(), loadIncidentDetail: async (id) => { read.push('read ' + id); }, loadIncidents() {}, incidentsWatchFix: (id) => { read.push('watch ' + id); } });
    const refuse = page.incidentsFetch, NOTE = [['Incident #7: Another fix is running.', 'error']];
    for (const [then, fetch, open, wrong, told] of [['8', refuse, true, false, NOTE], ['8', null, true, false, []], ['7', refuse, true, true, []], ['7', null, false, false, []], ['out', refuse, true, true, NOTE], ['out', null, true, false, []], ['gone', refuse, false, false, NOTE], ['gone', null, false, false, []]]) {
        notes.length = read.length = 0;
        page.mi.faultId = '7';
        page.openIncidentApprove(7);
        page.incidentsFetch = async () => { await settle(); await settle(); return fetch ? fetch() : { done: false }; };
        const asked = page.confirmIncidentApprove();
        if (then === 'out') box.classList.add('is-closing');
        else { box.close(); await settle(); if (then !== 'gone') { page.mi.faultId = then; page.openIncidentApprove(Number(then)); } }
        await asked;
        await settle();
        assert.deepEqual([box.open, !error.hidden, notes, read], [open, wrong, told, fetch ? [] : ['read 7', 'watch 7']], `${then} ${fetch ? 'refused' : 'done'}`);
        box.close();
        await settle();
    }
});

test('a key that is held down presses nothing in a window', () => {
    const b = browser(), at = (...inside) => ({ closest: (selector) => (selector.split(', ').some((one) => inside.includes(one)) ? {} : null) });
    const stopped = (event) => { let count = 0; b.key({ key: 'Enter', repeat: true, preventDefault() { count += 1; }, ...event }); return count > 0; };
    assert.equal(stopped({ target: at('dialog') }), true, 'the press that opened the window goes on');
    assert.equal(stopped({ target: at('.modal') }), true);
    assert.equal(stopped({ target: at('dialog'), repeat: false }), false, 'a press of its own answers');
    assert.equal(stopped({ target: at('dialog', 'textarea') }), false, 'new lines in a text');
    assert.equal(stopped({ target: at('dialog'), key: 'ArrowDown' }), false);
    assert.equal(stopped({ target: at() }), false, 'outside of a window as before');
    assert.equal(stopped({ target: {} }), false, 'and on the document itself');
});

test('a window with a wait takes no yes right after it opened, and Cancel at once', async () => {
    const b = browser(), ask = (more) => { const seen = {}; b.page.uiConfirm({ title: 'Restore them?', ...more }).then((answer) => { seen.answer = answer; }); return seen; };
    let clock = 1000;
    b.page.performance = { now: () => clock };
    const two = ask({ wait: 500 });
    clock += 499; // the second press of a double click
    b.press();
    await settle();
    assert.deepEqual([two.answer, b.made[0].open], [undefined, true], 'the question stays');
    clock += 1;
    b.press();
    await settle();
    assert.deepEqual([two.answer, b.made[0].open], [true, false]);
    const no = ask({ wait: 500 });
    b.made.at(-1).querySelector('[data-ui-cancel]').own.click();
    await settle();
    assert.equal(no.answer, false);
    const plain = ask();
    b.press();
    await settle();
    assert.equal(plain.answer, true, 'the other windows are as before');
});
// <Jun Kai end>
