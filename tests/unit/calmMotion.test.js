// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What moves on the admin pages and what stands still, read from the style sheet and the scripts, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { css } = require('./helpers/pageStyle');

const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name + '.js'), 'utf8').split('\r\n').join('\n');
// one function of a page script, from its first line to the line that closes it
function cutOut(source, first) {
    const at = source.indexOf(first), indent = first.match(/^ */)[0];
    assert.ok(at >= 0, first + ' is found');
    return source.slice(at, source.indexOf('\n' + indent + '}', at) + indent.length + 2);
}

// every rule of the style sheet: its selectors, what it says, and the blocks it stands in (@media, @starting-style)
const RULES = [];
(function cut(text, inside) {
    for (let at = 0; at < text.length;) {
        const open = text.indexOf('{', at);
        if (open < 0) return;
        const head = text.slice(at, open).trim();
        let end = open + 1;
        for (let depth = 1; depth; end += 1) { if (text[end] === '{') depth += 1; else if (text[end] === '}') depth -= 1; }
        const body = text.slice(open + 1, end - 1);
        if (head.startsWith('@') && !head.startsWith('@keyframes')) cut(body, inside + head + ' ');
        else RULES.push({ inside, head, on: head.split(',').map((s) => s.trim()), body });
        at = end;
    }
})(css, '');
const styles = RULES.filter((r) => !r.head.startsWith('@')), frames = new Map(RULES.filter((r) => r.head.startsWith('@keyframes')).map((r) => [r.head.slice(11).trim(), r.body]));
// the last value of a property for exactly this selector, outside of every block or in the named one
const says = (selector, name, inside = '') => styles.filter((r) => r.inside === inside && r.on.includes(selector))
    .flatMap((r) => r.body.split(';').map((p) => [p.slice(0, p.indexOf(':')).trim(), p.slice(p.indexOf(':') + 1).trim()])).filter(([k]) => k === name).map(([, v]) => v).pop();
const animated = (r) => /(^|;)\s*animation(-name)?:(?!\s*none)/.test(r.body);

test('every page opens in the same way: none of them slides in', () => {
    assert.ok(styles.some((r) => r.on.includes('#maintenance-page.mt-page.active')), 'the rule of an open page is found');
    assert.deepEqual(styles.filter((r) => animated(r) && r.on.some((s) => /(^|\s)[#.][\w-]*page(\.[\w-]+)*\.active$/.test(s))).map((r) => r.head), []);
});

test('an animation that is named has its keyframes, so nothing is left of one that was taken out', () => {
    const named = [...new Set(styles.filter(animated).flatMap((r) => [...r.body.matchAll(/animation(?:-name)?:\s*([\w-]+)/g)].map((m) => m[1])))];
    assert.ok(named.length > 20, named.length + ' names');
    assert.deepEqual(named.filter((n) => !frames.has(n) && n !== 'none' && n !== 'var'), []);
});

// What may go on for as long as it lasts: something that works at this moment, and the board while it is being arranged.
// The others are the parts of the old Dashboard and of the tree, which are not of these pages
const WORKING = /login-ring|skel|is-busy|is-active|"checking"|"fixing"|mt-looking|wg-editing|^#dashboard-page \.refresh-btn svg$|^\.status-|loading-spinner|name-scroll-track|leaf3d-/;
test('nothing pulses for as long as it is only fine', () => {
    const endless = styles.filter((r) => animated(r) && /infinite/.test(r.body));
    assert.ok(endless.length > 8, endless.length + ' endless ones');
    assert.deepEqual(endless.flatMap((r) => r.on).filter((s) => !WORKING.test(s)), []);
});

test('a mark of something that just happened stays, and it runs once', () => {
    for (const [selector, name] of [['.mt-node.is-lit::after', 'mt-ring'], ['.mt-status.is-new > i::after', 'mt-status-ping'], ['.mt-row.is-new', 'mt-new']]) {
        const rule = styles.find((r) => r.on.includes(selector) && animated(r));
        assert.ok(rule && rule.body.includes(name) && !rule.body.includes('infinite'), selector);
    }
});

test('a widget softens in with its first numbers, and a refresh only changes them', () => {
    const board = script('dashboardBoard'), said = new Set(), timers = [];
    const page = vm.createContext({ W: { answered: () => page.here, html: () => 'numbers' }, types: { today: { name: 'Feedback today' } }, tipOn: null, later: new Set(), hideTip() {}, here: false, setTimeout: (fn) => timers.push(fn) });
    vm.runInContext(cutOut(board, '    function draw(st'), page);
    const st = { box: { w: 1, h: 1 }, it: { type: 'today', size: 'S' }, el: { dataset: {} }, came: false, inner: { innerHTML: '', querySelectorAll: () => [], classList: { toggle: (name, on) => (on ? said.add(name) : said.delete(name)), remove: (name) => said.delete(name) } } };
    page.draw(st);
    assert.deepEqual([...said], [], 'while it loads');
    page.here = true;
    page.draw(st);
    assert.deepEqual([...said], ['is-coming'], 'its first numbers');
    page.draw(st);
    assert.deepEqual([...said], [], 'a refresh in the middle of it');
    said.add('is-coming');
    timers.forEach((fn) => fn());
    assert.deepEqual([...said], [], 'and it is over by itself, so opening the page again shows no second one');
    for (const part of ['.wg-body', '.wg-pair i', '.wg-hbar u i', '.wg-hw-bar u']) assert.equal(says(part, 'animation'), undefined, part);
    assert.match(says('.is-coming .wg-body', 'animation'), /^wg-in /);
});

test('the parts of a fault come with their panel, not one after the other', () => {
    assert.ok(says('.mt-sec', 'margin-top'), 'the rule of a part is found');
    assert.deepEqual(styles.filter((r) => animated(r) && r.on.some((s) => /\.mt-f?sec\b/.test(s))).map((r) => r.head), []);
});

test('a number is right from its first frame: no script counts it up', () => {
    const widgets = script('dashboardWidgets');
    assert.match(widgets, /class="wg-value"/);
    assert.doesNotMatch(widgets, /requestAnimationFrame|setInterval|nodeValue|countUp/);
    assert.doesNotMatch(script('dashboardBoard'), /countUp|data-count/);
});

test('one request checks all five steps, so one ring in the button turns and every step and part keeps its last result', () => {
    assert.match(says('#mt-check.is-busy::before', 'animation'), /^mt-spin .* infinite$/);
    assert.deepEqual(styles.filter((r) => r.on.some((s) => /\.mt-(step|node)\.is-busy/.test(s))).map((r) => r.head), []);
    assert.equal(script('maintenance').split("toggle('is-busy'").length - 1, 1, 'only the button is marked');
});

const LESS = '@media (prefers-reduced-motion: reduce) ';
test('with less motion nothing moves, whatever rule or script asks for it', () => {
    const all = styles.filter((r) => r.inside === LESS && /animation: none !important; transition: none !important;/.test(r.body));
    assert.equal(all.length, 1);
    for (const part of ['', '::before', '::after', '::backdrop']) assert.match(all[0].head, new RegExp('body :not\\([^)]*\\)' + part + '(,|$)'), part || 'the elements');
    // the pages of teammates are left as they are
    for (const page of ['tree-adjustment', 'asset', 'pulse']) assert.equal(all[0].head.split('#' + page + '-page *').length - 1, 4, page);
    assert.equal(says('.mt-bar', 'visibility', LESS), 'hidden');
    const files = fs.readdirSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
    const smooth = files.flatMap((f) => script(f).split('\n').filter((l) => /behavior: /.test(l)).map((l) => f + ': ' + l.trim()));
    assert.ok(smooth.length > 4, smooth.length + ' places scroll to something');
    assert.deepEqual(smooth.filter((l) => /behavior: *'smooth'/.test(l)), []);
});

test('a graph is simply there for somebody who asked for less motion', () => {
    for (const less of [true, false]) {
        const page = vm.createContext({ Chart: { defaults: { animation: {} } }, matchMedia: () => ({ matches: less }) });
        vm.runInContext(script('uiKit').match(/^if \(typeof Chart .*$/m)[0], page);
        assert.equal(page.Chart.defaults.animation === false, less);
    }
});

test('a real button answers the press, and nothing else on a page does', () => {
    const press = styles.filter((r) => /:active/.test(r.head) && /(^|;|\s)scale: /.test(r.body));
    assert.equal(press.length, 1);
    assert.equal(press[0].inside, '@media (prefers-reduced-motion: no-preference) ');
    assert.match(press[0].head, /^button:is\(\.ui-btn, .*\):active:not\(:disabled, \[aria-disabled="true"\], /, 'a button, and not one that is switched off');
    assert.match(press[0].body, /scale: 0\.97;/);
    // the same speed for each of them, and no other size left from before
    for (const part of ['.ui-btn', '.mt-btn', '.mt-alerts-btn', '.mt-time-tog', '.mt-x', '.wg-add', '.wg-acts button', '.theme-toggle', '.admin-header .logout-btn']) assert.match(String(says(part, 'transition')), /scale var\(--mo-press\) var\(--mo-ease\)/, part);
    assert.deepEqual(styles.filter((r) => /:active/.test(r.head) && /transform: scale/.test(r.body)).map((r) => r.head), []);
    assert.equal(says(':root', '--mo-press'), '0.1s');
});

test('a button keeps its whole size for the pointer while it is held, so a press at its very edge counts', () => {
    const [small] = styles.filter((r) => /:active/.test(r.head) && /(^|;|\s)scale: /.test(r.body)), whole = styles.find((r) => r.inside === small.inside && r.head === small.head + '::before');
    assert.ok(whole && /content: ""; position: absolute;/.test(whole.body), 'for the same buttons');
    const [, part, px] = /inset: calc\(-([\d.]+)% - (\d+)px\)/.exec(whole.body).map(Number), by = Number(/scale: ([\d.]+)/.exec(small.body)[1]);
    for (const wide of [30, 36, 104, 178, 400]) assert.ok(by * ((wide - 2) * (1 + 2 * part / 100) + 2 * px) >= wide + 1, wide + ' px, with its line of 1 px and what the browser rounds');
});

test('three speeds with a reason, and what leaves is quicker than what comes', () => {
    const speed = (name) => parseFloat(says(':root', name));
    assert.ok(speed('--mo-press') < speed('--mo-small') && speed('--mo-small') < speed('--mo-panel') && speed('--mo-panel') <= 0.25, 'press, small, panel');
    for (const [closed, open] of [['.wg-gallery', '.wg-gallery.is-open'], ['.wg-toast', '.wg-toast.is-on']]) {
        assert.match(says(closed, 'transition'), /^transform var\(--mo-small\) .*visibility 0s var\(--mo-small\)$/, closed + ' stays to be seen until it is out');
        assert.match(says(open, 'transition'), /^transform var\(--mo-panel\) var\(--mo-ease\)/, open);
    }
    assert.equal(says('.mt-hw u', 'transition'), 'width var(--mo-panel) var(--mo-ease)');
    assert.match(frames.get('wg-pop'), /scale\(0\.95\)/, 'a menu does not grow out of nothing');
});

test('what stands over a page leaves quicker and over a shorter way than it came, from its real state', () => {
    const START = '@starting-style ', px = (value) => Number(/translateX\((\d+)px\)/.exec(value)[1]);
    const find = (part, inside) => styles.filter((r) => r.inside === inside && r.head.includes(part));
    for (const part of ['.mt-file', '.inc-drawer', '.rf-sheet']) {
        const moves = (list) => list.map((r) => /transform: (translateX[^;]+);/.exec(r.body)).filter(Boolean).map((m) => px(m[1]));
        const [into] = moves(find(part, START)), [away] = moves(find(part, '').filter((r) => /\[hidden\]|:not\(\[open\]\)/.test(r.head)));
        assert.ok(into >= 28 && away > 0 && away * 2 < into, part + ' ' + into + ' ' + away);
        const all = find(part, '');
        assert.ok(all.some((r) => /transition: opacity .*display var\(--mo-panel\) allow-discrete/.test(r.body)), part + ' is seen until it is gone');
        assert.ok(all.some((r) => /pointer-events: none; transition-duration: 0\.14s/.test(r.body)), part + ' is gone quickly and takes no press on its way');
    }
    assert.ok(styles.some((r) => r.inside === START && r.on.includes('.rf-sheet > .mt-file') && /opacity: 1/.test(r.body)), 'over the sheet of a sign off no word shines through');
    assert.ok(styles.some((r) => r.inside === '@media print ' && r.head.includes('body *:not(#mt-file') && /transition: none !important/.test(r.body)), 'on paper nothing is on its way out');
});

test('a drawer is closed when it is told to, and not a moment later', () => {
    for (const [file, name, extra] of [['incidents', 'closeIncidentSettings', { incidentsDrawerDirty: true }], ['hardware', 'closeHardwareSettings', { hardwareDrawerWaiting: true }], ['serverControl', 'closeScheduleHistory', {}]]) {
        const drawer = { open: true, closed: 0, close() { this.open = false; this.closed += 1; }, classList: { contains: () => false, add() {} } };
        const page = vm.createContext({ ...extra, HARDWARE_REDUCE_MOTION: false, window: { matchMedia: () => ({ matches: false }) }, setTimeout() {}, document: { getElementById: () => drawer } });
        vm.runInContext(cutOut(script(file), 'function ' + name + '('), page);
        page[name]();
        assert.equal(drawer.open, false, name);
        page[name]();
        assert.equal(drawer.closed, 1, name + ': a second time there is nothing left to close');
    }
});

test('the scrollbar of the page comes back when a drawer has left, and not under it', () => {
    const block = '@media screen and (prefers-reduced-motion: no-preference) ', away = styles.find((r) => r.inside === '' && r.head.includes(':not([open])') && /transition-duration/.test(r.body));
    assert.equal(says('html:has(.inc-drawer[open])', 'overflow'), 'hidden');
    const [, wait] = /^overflow 0s ([\d.]+s) allow-discrete$/.exec(says('html', 'transition', block));
    assert.equal(wait, /transition-duration: ([\d.]+s)/.exec(away.body)[1], 'as long as the drawer takes to leave');
    assert.equal(says('html:has(.inc-drawer[open])', 'transition', block), 'none', 'it goes at once when a drawer opens');
});

test('the side panel of a list goes at once, because the list under it is wide again at once', () => {
    assert.equal(says('.ui-sidepanel[hidden]', 'display'), 'none');
    assert.match(says('.ui-sidepanel', 'animation'), /^uiSidepanelIn 0\.24s /);
    assert.deepEqual(styles.filter((r) => r.on.some((s) => /\.ui-sidepanel(\[hidden\])?$/.test(s)) && /transition/.test(r.body)).map((r) => r.head), []);
});

// the part of uiKit.js that listens to presses, with the elements of a page: each knows its tag, its class and what it stands in
function presses() {
    const source = script('uiKit'), at = source.indexOf('const UI_TWICE_MS'), hear = {}, page = vm.createContext({ document: { addEventListener: (kind, fn, first) => { assert.equal(first, true, kind + ' is heard before the page hears it'); hear[kind] = fn; } } });
    vm.runInContext(source.slice(at, source.indexOf('// The mark of one event', at)), page);
    const el = (tagName, name, inside, more) => ({ tagName, inside, ...more, closest(list) { return list.split(', ').some((s) => s === tagName.toLowerCase() || s === '.' + name) ? this : inside ? inside.closest(list) : null; } });
    let clock = 0;
    // one press as the browser tells it. moved: where the browser puts the click of a finger
    const press = (target, x, wait, { y = 40, detail = 1, moved = 0, then = () => {} } = {}) => {
        const lost = [];
        clock += wait;
        for (const kind of detail ? ['pointerdown', 'mousedown', 'click', 'dblclick'] : ['click']) {
            let stopped = false, kept = false;
            hear[kind]({ detail: kind === 'pointerdown' ? 0 : detail, timeStamp: clock, clientX: kind === 'pointerdown' ? x : x + moved, clientY: y, target, preventDefault() { kept = true; }, stopImmediatePropagation() { stopped = true; } });
            if (stopped) lost.push(kind + (kept ? ' and what it does' : ''));
        }
        if (!lost.length) then();
        return lost.length ? lost.join(', ') : 'counts';
    };
    return { el, press };
}
const LOST = 'pointerdown, mousedown and what it does, click and what it does, dblclick and what it does';
const panels = (el) => [['inc-drawer', 'DIALOG'], ['rf-sheet', 'DIALOG'], ['mt-file', 'ASIDE'], ['ui-sidepanel', 'ASIDE']].map(([name, tag]) => {
    const panel = el(tag, name, null, tag === 'DIALOG' ? { open: true } : { hidden: false });
    return { name, panel, open: () => Object.assign(panel, tag === 'DIALOG' ? { open: true } : { hidden: false }), shut: () => Object.assign(panel, tag === 'DIALOG' ? { open: false } : { hidden: true }) };
});

test('the second press on the X of a panel does not reach Logout under it, by mouse, pen or finger', () => {
    const { el, press } = presses(), out = el('BUTTON', 'logout-btn');
    for (const { name, panel, open, shut } of panels(el)) {
        const x = el('svg', '', el(name === 'ui-sidepanel' ? 'A' : 'BUTTON', 'x', panel)); // a link that leads away from the panel closes it too
        for (const [what, at, wait, more] of [['the same place', 1408, 150], ['the click of a finger is moved to Logout', 1408, 100, { moved: -40 }], ['a shaking hand', 1386, 250, { y: 55 }], ['slowly', 1408, 480]]) {
            open();
            assert.equal(press(x, 1408, 2000, { then: shut }), 'counts', name);
            assert.equal(press(out, at, wait, more), LOST, name + ', ' + what);
        }
        assert.equal(press(out, 1408, 10), LOST, name + ': a third one in the same half second');
        assert.equal(press(out, 1408, 0, { detail: 0 }), 'counts', name + ': a key right after a press that was lost');
        assert.equal(press(out, 1408, 200), 'counts', name + ': half a second is over');
        open();
        press(x, 1408, 2000, { then: shut });
        assert.equal(press(out, 1365, 60), 'counts', name + ': the middle of Logout, away from the X');
        assert.equal(press(out, 1408, 5), 'counts', name + ': the hand has pressed something else since');
        open();
        press(x, 1408, 2000, { then: shut });
        assert.equal(press(out, 1408, 5, { detail: 0 }), 'counts', name + ': the keyboard never waits');
        open();
        press(x, 1408, 2000);
        assert.equal(press(x, 1408, 100), 'counts', name + ' is still open: both presses are for it');
    }
});

test('a press beside a panel closes it, and the same place pressed again counts', () => {
    const { el, press } = presses(), menu = el('A', 'nav-item');
    for (const { name, panel, shut, open } of panels(el)) for (const [what, target] of [['the dimmed page, which belongs to a dialog', panel], ['a part of the panel that is no control', el('P', 'x', panel)], ['what dims the page under a file', el('DIV', 'mt-shade')]]) {
        open();
        press(target, 90, 2000, { then: shut });
        assert.equal(press(menu, 90, 250), 'counts', name + ': ' + what);
    }
});

test('the mark of one event runs once, also when its page is left and opened again', () => {
    const source = script('uiKit'), at = source.indexOf('// The mark of one event'), hear = {};
    const page = vm.createContext({ document: { addEventListener: (kind, fn) => { hear[kind] = fn; } } });
    vm.runInContext(source.slice(at, source.indexOf('\n}, true);', at) + 10), page);
    for (const [kind, name, mark] of [['animationend', 'mt-ring', 'is-lit'], ['animationcancel', 'mt-ring', 'is-lit'], ['animationend', 'mt-new', 'is-new'], ['animationend', 'mt-status-ping', 'is-new'], ['animationend', 'policyFlash', 'is-new']]) {
        assert.ok(styles.some((r) => r.body.includes('animation: ' + name + ' ') && r.head.includes('.' + mark)), name + ' is the animation of a mark');
        const box = (runs) => { const has = new Set([mark, 'mt-node']); return { has, target: { closest: (list) => (list.split(', ').includes('.' + mark) ? { classList: { remove: (...names) => names.forEach((n) => has.delete(n)) } } : null), getAnimations: () => runs.map((animationName) => ({ animationName })) } }; };
        const over = box(['mt-spin']), again = box([name]), other = box([]);
        hear[kind]({ target: over.target, animationName: name });
        assert.deepEqual([...over.has], ['mt-node'], kind + ' ' + name);
        hear[kind]({ target: again.target, animationName: name });
        assert.ok(again.has.has(mark), 'set again in the meantime: the new run goes on');
        hear[kind]({ target: other.target, animationName: 'mt-spin' });
        assert.ok(other.has.has(mark), 'another animation says nothing about it');
    }
});

test('a rule that is moved with the arrow keys is at its new place at once', () => {
    const rows = ['a', 'b'].map((id) => ({ dataset: { id }, style: {} })), list = { insertBefore: (row, before) => { rows.splice(rows.indexOf(row), 1); rows.splice(before ? rows.indexOf(before) : rows.length, 0, row); } };
    rows.forEach((row, i) => { row.parentElement = list; Object.defineProperty(row, 'nextElementSibling', { get: () => rows[rows.indexOf(row) + 1] || null }); Object.defineProperty(row, 'offsetTop', { get: () => rows.indexOf(row) * 66 }); row.getBoundingClientRect = () => ({}); row.nr = i; });
    const [first] = rows, handle = { closest: () => first, focused: 0, focus() { this.focused += 1; } }, saved = [];
    const page = vm.createContext({ policyOrderSaving: false, policyRows: () => [...rows], savePolicyOrder: (ids) => saved.push(ids) });
    vm.runInContext(cutOut(script('serverControl'), 'function policyFlip(') + cutOut(script('serverControl'), 'function policyKeyDown('), page);
    page.policyKeyDown({ key: 'ArrowDown', preventDefault() {}, target: { closest: () => handle } });
    assert.deepEqual([rows.map((r) => r.dataset.id), JSON.parse(JSON.stringify(saved)), handle.focused], [['b', 'a'], [['b', 'a']], 1]);
    assert.deepEqual(rows.map((r) => r.style), [{}, {}], 'no row is put back to slide');
});
// <Jun Kai end>
