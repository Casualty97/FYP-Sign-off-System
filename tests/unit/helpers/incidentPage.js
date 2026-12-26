// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// For the unit tests of what staff read about an incident: the real routes of the incidents over any store, and the real
// scripts of the Maintenance page on a small stand in for the browser. No database, no server and no network is used.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PAGE = path.join(__dirname, '..', '..', '..', 'frontend', 'admin', 'js');
const read = (name) => fs.readFileSync(path.join(PAGE, name), 'utf8');

// list(store) gives the rows of GET /incidents, card(store, id) the body of GET /incidents/:id, both as they travel
function incidentRoutes() {
    const at = (file) => require.resolve(`../../../backend/${file}`);
    const stub = (file, exports) => { require.cache[at(file)] = { id: at(file), filename: at(file), loaded: true, exports }; };
    const pass = (req, res, next) => next();
    const engine = { store: null, advisor: { isBusy: () => false }, fixer: null, kioskWanted: () => true, lookOf: () => 'found' };
    stub('core/auth', { requireAuth: pass, requireAdmin: pass });
    stub('core/audit', { logAudit() {} });
    stub('core/db', {});
    stub('features/aiops/engine', engine);
    const settings = require('../../../backend/features/aiops/settings');
    settings.read = () => ({ ...settings.DEFAULTS, ...engine.conf }); // not the ones saved on this PC
    const router = require('../../../backend/features/aiops/routes');
    async function ask(url, store, req) {
        engine.store = store;
        const { route } = router.stack.find((item) => item.route && item.route.path === url && item.route.methods.get);
        let body = null;
        const res = { status() { return res; }, json(sent) { body = JSON.parse(JSON.stringify(sent)); } };
        await route.stack[route.stack.length - 1].handle(req, res);
        return body;
    }
    return {
        engine, control: require('../../../backend/features/serverControl/control'),
        list: async (store) => (await ask('/incidents', store, { query: { status: 'all' } })).incidents,
        card: (store, id) => ask('/incidents/:id', store, { params: { id: String(id) } })
    };
}

// The Maintenance page of a System Admin in Singapore at the moment now. show(row, card) puts one incident on it, as the
// two routes send it, and gives what the page says about it in every place. stale: the row changed after the card was read.
// card.file: the incident file as its route sends it, or nothing while it loads
function incidentPage(now) {
    const element = () => ({ innerHTML: '', textContent: '', hidden: true, dataset: {}, style: {}, offsetWidth: 0, offsetHeight: 0, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        contains: () => false, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, setAttribute() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0 }) });
    const parts = Object.fromEntries(['mt-fault', 'mt-f-tag', 'mt-f-title', 'mt-f-sub', 'mt-f-body', 'mt-f-foot', 'mt-file', 'mt-week', 'mt-feed-list', 'mt-feed-all', 'mt-map', 'mt-sign-list', 'mt-sign-all', 'mt-sign-live'].map((id) => [id, element()]));
    const page = vm.createContext({
        console, AbortController, clock: { now }, setTimeout: () => 0, clearTimeout() {}, uiIcon: () => '', window: { innerWidth: 1600, innerHeight: 900 },
        sessionStorage: { getItem: () => 'system_admin' }, localStorage: { getItem: () => null },
        document: { activeElement: null, body: { appendChild() {} }, addEventListener() {}, createElement: element, getElementById: (id) => parts[id] || null, querySelector: () => null },
        maintenanceDependencies: require('../../../backend/features/maintenance/dependencies'), mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
        MT_NODES: { kiosk: { name: 'Kiosk server', about: '' }, database: { name: 'Database', about: '' } }, mt: { failed: false, overview: { week: { from: new Date(now - 7 * 86400000).toISOString(), passed: 5 }, faults: [] }, health: [] }
    });
    const run = (code) => vm.runInContext(code, page);
    run('Date = class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } };');
    run(read('analysis.js').slice(read('analysis.js').indexOf('function escapeHtml')).split('\n}')[0] + '\n} escapeHtmlSafe = escapeHtml;');
    for (const name of ['incidents', 'maintenanceVerdict', 'maintenanceImpact', 'maintenanceInvestigation', 'maintenanceIncidents', 'maintenanceTimeline']) vm.runInContext(read(name + '.js'), page, { filename: name + '.js' });
    run('incidentsFetch = () => new Promise(() => {}); incidentsStatus = {};');
    const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').trim();
    function look(row, card, stale) {
        Object.assign(page, { row, card, id: String(row.id) });
        run(`incidentsDetailStale.${stale ? 'add' : 'delete'}(id); incidentsList = [row]; incidentsLoadedAt = Date.now(); incidentsDetail.set(id, { data: card }); mi.html = new WeakMap(); mi.files.clear(); mi.faultId = mi.fileId = id;
            miFaultView(document.getElementById('mt-fault'));
            ${card.file ? 'mi.files.set(id, { file: card.file, ep: miMs(card.file.to), epAt: Date.now(), at: Date.now(), flight: 0, failed: false, mark: miRowMark(row), cur: miFileCur(id) });' : 'miLoadFile(id);'} miPaintFile(); mtPaintWeek();
            mtlIncTip({ dataset: { mtl: id }, getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0 }) });`);
        const [kind, title, sentence] = run('miEnding(row)');
        const open = row.status !== 'resolved' && run('mtKioskDown()');
        // the band says how it ended for 10 minutes
        page.clock.now = open ? now : Date.parse(row.resolved_at) + 60000;
        const band = open ? [open.sub, open.pill] : words(run("mtBandExtra({ s: 'ok', text: '', sub: '' })").sub);
        page.clock.now = now;
        const fix = run('miFixHtml(row, card)');
        // the incident's mark as the timeline draws it, or null when the incident is older than its 7 days
        const mark = (run(`mtl.built = mtl.open = true; mtl.marks = ''; mtl.from = Date.now() - MTL_SPAN; mtl.el = { lanes: { hidden: false }, marks: { clientWidth: 1000, offsetTop: 0, contains: () => false, querySelector: () => null }, inc: { offsetHeight: 20, offsetTop: 0 } };
            mtlMarks(); mtl.marks`).match(/<button[^>]*>/) || [null])[0];
        const said = {
            // before the story of the incident is loaded, with a row from before the fix ran, and with a story from before that
            story: run("miFixResult(row, { ...card, fix: { label: 'The fix', status: { state: 'offer' } } })"), early: words(run('miFixHtml(row, null)')), stale: words(run('miFixHtml({ ...row, fixRun: null }, card)')),
            kind, title, sentence, band, tag: words(parts['mt-f-tag'].innerHTML), panel: words(parts['mt-f-sub'].textContent + ' ' + parts['mt-f-body'].innerHTML), topic: (parts['mt-f-body'].innerHTML.match(/<p class="mt-go-k">([^<]*)</) || [])[1], fix: words(fix), box: (fix.match(/^<div class="mt-do" data-s="(\w+)"/) || ['', ''])[1],
            file: words(parts['mt-file'].innerHTML), feed: run('(r => r.title + ". " + r.how)(miFeedRows()[0])'), feedKind: run('miFeedRows()[0].kind'), tip: words(run('mtl.tipHtml')), last: run('miEndedHow(row)'),
            dot: { failed: 'red', started: 'green' }[run('mtlDot(row)')] || '', mark, week: parts['mt-week'].textContent,
            // whether the filter Fixes of the timeline lists it
            ran: run('mtlRan(row)'),
            // the playback on its moment after the closing
            stop: open ? '' : run('miStopAfter({ id: row.id, closedAt: miMs(row.resolved_at) })'),
            // the same for an earlier closing of this incident, and for one that is not in the list
            stops: open ? '' : run('[miStopAfter({ id: row.id, closedAt: miMs(row.resolved_at) - 1 }), miStopAfter({ id: "gone", closedAt: 1 })]').join('')
        };
        // the box of the map this incident belongs to, which names its last fault
        if (!open && run('MT_NODES[miPartOf(row)]')) {
            run("mi.faultId = null; mi.part = miPartOf(row); miPartView(document.getElementById('mt-fault')); mi.part = null;");
            said.part = words(parts['mt-f-body'].innerHTML);
        }
        return said;
    }
    function show(row, card, stale) {
        const zone = process.env.TZ;
        process.env.TZ = 'Asia/Singapore';
        try { return look(row, card, stale); } finally {
            if (zone === undefined) delete process.env.TZ;
            else process.env.TZ = zone;
        }
    }
    // for a test that paints a part of the page itself: the parts, a way to run code on the page and to hand values over
    return { show, run, parts, set: (values) => Object.assign(page, values) };
}

module.exports = { incidentRoutes, incidentPage };
// <Jun Kai end>
