// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The admin page without a browser, for the settings that were typed and not saved (frontend/admin/js/unsaved.js). The real
// page files run with small stand ins for the fields, the server, the history and the window of the kit that asks.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '../../../frontend/admin/js');
const FILES = ['uiKit', 'kioskPreview', 'navigation', 'countdown', 'formUi', 'email', 'parameters', 'vips'];
const settle = () => new Promise((resolve) => setTimeout(resolve, 3));

// saved: what the server holds, by a part of its address. more: names that stand in for page files that are not loaded here. code: real functions of such a file
function open(saved = {}, more = {}, code = '') {
    const p = { asked: [], answer: false, sent: [], late: 0, fail: false, lines: [], signedOut: 0, steps: [''], at: 0, focused: null };
    const [byId, hears] = [new Map(), { document: {}, window: {} }];
    const listen = (where) => (type, run) => { (hears[where][type] ||= []).push(run); };
    const forget = (where) => (type, run) => { hears[where][type] = (hears[where][type] || []).filter((one) => one !== run); };
    // an event runs through the listeners of the document and then of the window, until one of them stops it. own: the onclick of the button between them
    const fire = (type, event, own) => {
        let stopped = false;
        const all = { type, target: document.body, isTrusted: true, stopped: false, prevented: false, preventDefault() { all.prevented = true; }, stopImmediatePropagation() { stopped = all.stopped = true; }, ...event };
        for (const run of [...(hears.document[type] || []), ...(own ? [own] : []), ...(hears.window[type] || [])]) if (!stopped) run(all);
        return all;
    };
    const element = (id, own = {}) => {
        const names = new Set(), lines = {};
        const e = { id, tagName: 'DIV', dataset: {}, style: {}, hidden: false, disabled: false, innerHTML: '', textContent: '', open: false, isConnected: true, offsetParent: {}, lines,
            classList: { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n), toggle() {} },
            addEventListener: (type, run) => { lines[type] = run; }, removeEventListener() {}, setAttribute() {}, removeAttribute() {}, append() {}, closest: () => null, matches: () => false, contains: () => false,
            querySelector: () => null, querySelectorAll: () => [], getClientRects: () => [1], focus() { p.focused = e; }, cloneNode: () => element(id), replaceWith() {}, ...own };
        if (id) byId.set(id, e);
        return e;
    };
    // a field: text by itself, or { type, checked, options, ... }. inside: what closest() finds for it
    const field = (id, own = {}) => {
        const { value = '', checked = false, label = id, inside = {}, options, ...rest } = own;
        let text = String(value);
        const f = element(id, { type: 'text', name: '', inputMode: '', checked, defaultChecked: checked, defaultValue: text, selectionStart: null, labels: [{ textContent: label, querySelector: () => null }], matches: () => true,
            closest: (selector) => (selector === '.page.active' ? byId.get(`${p.run('unsavedOpen')}-page`) : selector.split(', ').map((one) => inside[one]).find(Boolean) || null), setSelectionRange(from, to) { if (f.selectionStart === null) throw new Error('InvalidStateError'); [f.selectionStart, f.selectionEnd] = [from, to]; },
            dispatchEvent: (event) => fire(event.type, { target: f, isTrusted: false }), ...rest });
        Object.defineProperty(f, 'value', { get: () => text, set(next) { text = String(next).replace(/\r\n?/g, '\n'); f.written = (f.written || 0) + 1; if (f.selectionStart !== null) f.selectionStart = f.selectionEnd = text.length; } }); // a browser knows one kind of line break and puts the caret at the end
        if (options) Object.assign(f, { defaultValue: undefined, options: options.map((one) => ({ value: one, defaultSelected: one === text })) });
        return f;
    };
    const pages = ['dashboard', 'audit', 'timer-countdown', 'form-management', 'Feedback-page-QR', 'email-management', 'badge-email-templates', 'parameter-adjustment', 'tree-adjustment', 'digital-tree', 'theme-settings', 'visitor-archive', 'maintenance', 'ai-settings', 'overlay'].map((name) => element(`${name}-page`));
    for (const id of ['timer-countdown-seconds', 'fm-bg', 'fm-title', 'fm-subtitle', 'sender-email', 'badge-template-subject', 'badge-template-message', 'badge-template-highlights', 'vip-name-input']) field(id);
    field('qr-code-toggle', { type: 'checkbox' });
    field('email-provider', { value: 'gmail', options: ['gmail', 'outlook', 'custom'] });
    for (const id of ['save-timer-countdown-btn', 'refresh-timer-btn', 'email-save', 'vip-add-btn', 'asset-range-alert']) element(id);
    let mail = [], html = '';
    element('email-fields', { querySelectorAll: () => mail });
    element('email-form', { inert: false });
    Object.defineProperty(byId.get('email-fields'), 'innerHTML', { get: () => html, set(text) { html = text; mail.forEach(({ id }) => byId.delete(id)); mail = [...text.matchAll(/<(input|select)[^>]* id="([^"]+)"/g)].map(([, tag, id]) => field(id, tag === 'select' ? { value: 'false', options: ['false', 'true'] } : {})); } });
    p.kiosk = [];
    p.tree = [];
    const document = {
        get activeElement() { return p.focused || document.body; }, body: element('', { tagName: 'BODY' }), documentElement: { dataset: {} }, visibilityState: 'visible', getElementById: (id) => byId.get(id) || null, getElementsByName: (name) => [...byId.values()].filter((one) => name && one.name === name), createElement: () => element(''),
        addEventListener: listen('document'), removeEventListener: forget('document'),
        querySelectorAll(selector) {
            if (selector === '.page') return pages;
            if (selector === 'dialog[open], .modal') return p.window ? [p.window] : [];
            if (selector.startsWith('#parameter-adjustment-page [data-pa-group]')) return p.kiosk;
            if (selector.startsWith('#tree-adjustment-page :is(')) return p.tree.filter(({ id }) => !selector.includes(`:not(#${id})`));
            if (selector.startsWith('#tree-adjustment-page input,')) return p.tree;
            if (selector.includes('#email-fields :is(')) return [byId.get('email-provider'), byId.get('sender-email'), ...mail];
            if (p.locked && selector.startsWith(p.locked.box)) return p.locked.fields.filter((one) => !one.disabled);
            return /^#[\w-]+(, #[\w-]+)*$/.test(selector) ? selector.split(', ').map((id) => byId.get(id.slice(1))).filter(Boolean) : [];
        },
        querySelector: (selector) => (selector === '.page.active' && pages.find((page) => page.classList.contains('active'))) || null
    };
    // the server: gives what is saved, takes what is sent. late: an answer waits this long. fail: a save is refused
    const fetch = async (url, options = {}) => {
        const key = Object.keys(saved).find((part) => url.includes(part)), write = options.method && options.method !== 'GET';
        const answer = structuredClone(key ? saved[key] : {});
        if (write) p.sent.push(JSON.parse(options.body));
        if (p.late) await new Promise((resolve) => { p.lines.push(resolve); });
        const ok = !(write && p.fail);
        return { ok, status: ok ? 200 : 500, statusText: '', headers: { get: () => null }, json: async () => (ok ? { success: true, saved: {}, ...(url.includes('email-config') && { config: {} }), ...(write ? {} : answer) } : { success: false, error: 'refused' }) };
    };
    const none = () => {}, session = new Map([['loggedUser', 'staff'], ['userRole', 'system_admin']]);
    const ctx = vm.createContext({
        console: { log: none, warn: (...text) => { p.warned = text.join(' '); }, error: none }, document, fetch, setTimeout: (run, ms) => (ms > 100 ? 0 : setTimeout(run, ms)), clearTimeout: none, setInterval: none, clearInterval: none, structuredClone, URL, AbortSignal, performance,
        MutationObserver: class { constructor(run) { p.library = run; } observe() {} }, Element: class {}, Event: class { constructor(type) { this.type = type; } }, HashChangeEvent: class { constructor(type, own) { Object.assign(this, { type }, own); } },
        location: { pathname: '/admin', search: '', get hash() { return p.steps[p.at]; }, set hash(to) { p.address(to); } }, scrollTo: none, scrollY: 0, event: undefined,
        history: { state: null, replaceState(state, title, url) { p.steps[p.at] = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }, pushState: none, go(by) { p.went = by; p.at += by; } },
        navigation: { get currentEntry() { return { index: p.at }; } },
        addEventListener: listen('window'), removeEventListener: forget('window'), dispatchEvent: (event) => fire(event.type, event), matchMedia: () => ({ matches: false, addEventListener: none }),
        sessionStorage: { getItem: (key) => session.get(key) ?? null, setItem: none, removeItem: (key) => session.delete(key) }, localStorage: { getItem: () => null, setItem: none },
        escapeHtmlSafe: String, showNotification: (text) => { p.said = text; }, navMenuButton: () => null, navToPage: () => { p.heading = true; }, handleLogout: () => { p.signedOut += 1; },
        loadDashboardData: none, loadAuditLogs: none, loadDigitalTreeData: none, initThemeSettings: none, loadAiSettingsPage: none, loadOverlayData: none, vaLoad: none, vaStartPolling: none, loadMaintenance: none, startMaintenancePolling: none,
        treeAdjSaving: false, rfLeave: none, loadIncidentsPage: none, startIncidentsPolling: none, initTreeStageMode: none, updateAutoStagePreview: none, loadTree3dSettings: none, loadAvailableTreeBackgrounds: none, loadTreeTitleSettings: none, loadTreeStageSelection: none, ...more
    });
    ctx.window = ctx;
    for (const name of FILES) vm.runInContext(fs.readFileSync(path.join(JS, `${name}.js`), 'utf8'), ctx, { filename: `${name}.js` });
    Object.assign(ctx, { uiConfirm: async (words) => { p.asked.push(words); return p.answer; }, uiFileProblem: none, uiFileIsBack: async () => null, uiPill: String, uiIcon: () => '', kioskPreviewDraft: none, loadEmailHealth: none, loadEmailPreview: none, stopAssetPolling: none, startAssetPolling: none, ...more });
    if (more.loadTreeTitleSettings) document.addEventListener('DOMContentLoaded', ctx.loadTreeTitleSettings); // as treeSettings.js does
    const file = path.join(JS, 'unsaved.js'), others = (hears.document.DOMContentLoaded || []).filter((run) => run !== more.loadTreeTitleSettings); // before this file was there, the pages asked nothing
    vm.runInContext(code, ctx);
    if (fs.existsSync(file)) vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: 'unsaved.js' });
    for (const page of pages) page.classList.add('page');
    pages[0].classList.add('active');
    Object.assign(p, { ctx, fire, field, element, byId, settle, session,
        run: (code) => vm.runInContext(code, ctx), get: (id) => byId.get(id), value: (id) => byId.get(id).value,
        ready: () => (hears.document.DOMContentLoaded || []).filter((run) => !others.includes(run)).forEach((run) => run()), // the page is read to its end
        page: () => pages.find((one) => one.classList.contains('active')).id.slice(0, -5),
        show: async (name) => { ctx.showPage(name); await settle(); },
        names: () => (ctx.unsavedNames ? [...ctx.unsavedNames()] : 'nothing here compares'),
        // what a person does in a field: the value, the caret, and the events of the browser
        type(id, value, caret) {
            const f = byId.get(id);
            f.focus();
            if (typeof value === 'boolean') f.checked = value; else f.value = value;
            f.selectionStart = f.selectionEnd = caret ?? (typeof value === 'string' ? value.length : null);
            fire('focusin', { target: f });
            fire('input', { target: f });
            fire('change', { target: f });
        },
        press: (onclick) => { const button = { getAttribute: () => onclick, closest: (selector) => (selector === 'button[onclick]' ? button : null) }; fire('click', { target: button }, () => vm.runInContext(onclick, ctx)); return settle(); },
        // the late answers come now
        answers: async () => { p.late = 0; for (let i = 0; i < 4; i += 1) { p.lines.splice(0).forEach((go) => go()); await settle(); } },
        // another address: a link or a typed one makes a step, Back and Forward go to one that is there
        address: async (hash, by) => { const oldURL = `http://x/admin${p.steps[p.at]}`; if (by) p.at += by; else { p.steps.splice(p.at + 1, Infinity, hash); p.at += 1; } fire('hashchange', { oldURL, newURL: `http://x/admin${p.steps[p.at]}` }); await settle(); },
        closing: () => fire('beforeunload', {}).prevented
    });
    return p;
}

module.exports = { open, settle };
// <Jun Kai end>
