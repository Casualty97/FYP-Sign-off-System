// Owner: Role 3, Jun Kai.
// Unit tests for the admin page on a PC without internet: every script and style comes from this server, Chart.js is the
// published file byte for byte, and a graph without its library or without samples says what is true.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const FRONTEND = path.join(ROOT, 'frontend');
const PAGES = ['admin.html', 'recovery.html'];
const LIBRARY = 'frontend/admin/vendor/chart.umd.js';
// the sha256 of chart.js 4.4.0 dist/chart.umd.js as npm publishes it
const PUBLISHED = 'Mh46P6mNpKqpV9EL5Xy7UU3gmJ7tj51ya10FkCzQGQQ=';
const page = (name) => fs.readFileSync(path.join(FRONTEND, 'admin', name), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const tags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => m[0]);
const attribute = (tag, name) => (tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)`, 'i')) || [])[1];
const fromOutside = (address) => /^\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(address);
const scriptsOf = (html) => tags(html, 'script').map((tag) => attribute(tag, 'src')).filter(Boolean);
// every link that the browser fetches by itself (a style, an icon, a file to load early)
const linksOf = (html) => tags(html, 'link').map((tag) => attribute(tag, 'href')).filter(Boolean);
// url(...) and @import of a style, and the scripts that a script loads itself
const inStyle = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:url\(\s*["']?|@import\s+["'])([^"')\s]+)/gi)].map((m) => m[1]);
const inScript = (js) => [...js.matchAll(/(?:\bimport\s*\(\s*|\bimport\s+|\bfrom\s+|\bimportScripts\s*\(\s*|\.src\s*=\s*)["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
const fileOf = (address) => path.join(FRONTEND, ...address.split(/[?#]/)[0].split('/').filter(Boolean));

test('the search for outside addresses finds each way a page can ask for one', () => {
    const html = '<script defer src="https://a.example/x.js"></script><link rel="stylesheet" href="//b.example/y.css">';
    assert.deepEqual([...scriptsOf(html), ...linksOf(html)].filter(fromOutside), ['https://a.example/x.js', '//b.example/y.css']);
    assert.deepEqual(inStyle('@import "https://a.example/1.css"; a { background: url(https://b.example/2.png) } /* url(https://c.example) */'), ['https://a.example/1.css', 'https://b.example/2.png']);
    assert.deepEqual(inScript('import("https://a.example/1.js"); s.src = \'https://b.example/2.js\'; import { x } from "/admin/x.js";'), ['https://a.example/1.js', 'https://b.example/2.js', '/admin/x.js']);
    assert.ok(!fromOutside('/admin/js/core.js') && !fromOutside('data:image/svg+xml,http://www.w3.org'));
});

test('no script of the admin pages comes from another host', () => {
    for (const name of PAGES) {
        const scripts = scriptsOf(page(name));
        assert.ok(scripts.length > 2, `${name}: no scripts were found`);
        assert.deepEqual(scripts.filter(fromOutside), [], name);
        for (const address of scripts) {
            // this one is a file of the backend with a route of its own (server.js)
            if (address === '/admin/js/maintenanceDependencies.js') continue;
            assert.ok(fs.existsSync(fileOf(address)), `${name}: ${address} is not in the project`);
        }
    }
    // what these scripts load themselves: the whole folder, and the two of the wall that the page uses too
    const folder = path.join(FRONTEND, 'admin', 'js');
    const files = fs.readdirSync(folder, { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => path.join(folder, name));
    files.push(...scriptsOf(page('admin.html')).filter((address) => address.startsWith('/tree/')).map(fileOf));
    assert.ok(files.length > 40);
    for (const file of files) assert.deepEqual(inScript(fs.readFileSync(file, 'utf8')).filter(fromOutside), [], file);
});

test('no style of the admin pages comes from another host', () => {
    for (const name of PAGES) {
        const html = page(name);
        const links = linksOf(html);
        assert.ok(links.length > 0, `${name}: no styles were found`);
        assert.deepEqual(links.filter(fromOutside), [], name);
        const own = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
        const files = links.filter((address) => /\.css(\?|$)/.test(address)).map((address) => fs.readFileSync(fileOf(address), 'utf8'));
        for (const css of [...own, ...files]) assert.deepEqual(inStyle(css).filter(fromOutside), [], name);
    }
});

test('Chart.js is the published file, and the page names the same hash', () => {
    const bytes = fs.readFileSync(path.join(ROOT, LIBRARY));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('base64'), PUBLISHED);
    const tag = tags(page('admin.html'), 'script').find((text) => text.includes('chart'));
    assert.equal(attribute(tag, 'src'), '/admin/vendor/chart.umd.js');
    assert.equal(attribute(tag, 'integrity'), `sha256-${PUBLISHED}`);
    assert.match(fs.readFileSync(path.join(ROOT, 'frontend/admin/vendor/CHARTJS-LICENSE.txt'), 'utf8'), /The MIT License[\s\S]*Chart\.js Contributors[\s\S]*WITHOUT WARRANTY OF ANY KIND/);
});

test('git never changes a line end of Chart.js, and the package for the kiosk PC holds it', () => {
    assert.match(execFileSync('git', ['-C', ROOT, 'check-attr', 'text', '--', LIBRARY], { encoding: 'utf8' }), /: text: unset\s*$/);
    const files = [LIBRARY, 'frontend/admin/vendor/CHARTJS-LICENSE.txt'];
    assert.deepEqual(require('../../scripts/install/build-package').selectFiles(files), files);
});

// The words on an empty graph: the page's own scripts, with made up elements
const PARTS = ['all', 'cpu', 'memory', 'gpu', 'disk'];
function box(withNote) {
    const parts = [];
    const element = { children: parts, appendChild: (child) => { parts.push(child); }, querySelector: (selector) => parts.find((child) => `.${child.className}` === selector) || null };
    if (withNote) parts.push({ className: 'hw-chart-empty', hidden: false, textContent: 'as in the page' });
    const canvas = { parentElement: element, getContext: () => ({}) };
    return { element, canvas };
}
const plain = () => ({ textContent: '', innerHTML: '', className: '', hidden: false, dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [] });
function hardware({ library, overview, series }) {
    const boxes = Object.fromEntries(PARTS.map((key) => [key, box(true)]));
    const others = {};
    const getElementById = (id) => {
        const [, key, kind] = id.match(/^hardware-(all|cpu|memory|gpu|disk)-(chart|empty)$/) || [];
        if (key) return kind === 'chart' ? boxes[key].canvas : boxes[key].element.children[0];
        return id === 'hardware-page' || id === 'hardware-series-note' || id === 'hardware-sampler-pill' ? (others[id] = others[id] || plain()) : null;
    };
    const answer = (value) => (value instanceof Error ? { ok: false, json: async () => ({ success: false, error: value.message }) } : { ok: true, json: async () => ({ success: true, ...value }) });
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {}, debug() {} }, setTimeout, clearTimeout, setInterval() {}, clearInterval() {}, URLSearchParams,
        document: { getElementById, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, documentElement: { getAttribute: () => null }, createElement: plain },
        window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {},
        getComputedStyle: () => ({ getPropertyValue: () => '' }), localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} },
        fetch: async (url) => answer(url.includes('/overview') ? overview : series), escapeHtmlSafe: String, uiPill: () => '', uiIcon: () => ''
    });
    if (library) context.Chart = class { constructor(canvas, config) { Object.assign(this, { canvas, data: config.data, options: config.options }); } update() {} resize() {} };
    for (const name of ['uiKit.js', 'hardware.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin', 'js', name), 'utf8'), context, { filename: name });
    // the cards, the settings and the facts beside the graph are not what is looked at here
    vm.runInContext('renderHardwareCards = renderHardwareSettings = renderHardwareAlerts = renderHardwareKeys = renderHardwareForecast = renderHardwareFacts = () => {};', context);
    const words = () => Object.fromEntries(PARTS.map((key) => { const note = boxes[key].element.children[0]; return [key, note.hidden ? 'graph' : note.textContent]; }));
    return { context, words, boxes, load: () => vm.runInContext('loadHardware()', context) };
}
const same = (text) => Object.fromEntries(PARTS.map((key) => [key, text]));
const now = Date.now();
const points = [3, 2, 1].map((n) => ({ t: now - n * 600000, cpu: 20, memory: 50, gpu: 5, disk: 60, n: 10 }));
const overview = (total) => ({ overview: { latest: total ? { cpu: 20 } : null, sampler: { running: true }, settings: {}, stored: { total } } });
const series = (list) => ({ points: list, range: '24h', bucketSeconds: 600, forecast: {} });

test('without the library every Hardware graph says so and names the table, All parts too', async () => {
    const page1 = hardware({ library: false, overview: overview(3), series: series(points) });
    await page1.load();
    assert.deepEqual(page1.words(), same('The graph library did not load. Use Table view.'));
    await page1.load();
    assert.deepEqual(PARTS.map((key) => page1.boxes[key].element.children.length), [1, 1, 1, 1, 1], 'a refresh adds no second note');
});

test('"Waiting for samples" stands on a Hardware graph only when no sample was ever saved', async () => {
    const say = async (answers) => { const page1 = hardware({ library: true, ...answers }); await page1.load(); return page1.words(); };
    assert.deepEqual(await say({ overview: overview(3), series: series(points) }), same('graph'));
    assert.deepEqual(await say({ overview: overview(0), series: series([]) }), same('Waiting for samples'));
    assert.deepEqual(await say({ overview: overview(3), series: series([]) }), same('No samples in this range'));
    // the samples are deleted after a while, the daily summaries stay: there were samples
    const longAgo = overview(0);
    longAgo.overview.stored.daily = { days: 12 };
    assert.deepEqual(await say({ overview: longAgo, series: series([]) }), same('No samples in this range'));
    const holes = points.map((p) => ({ ...p, cpu: null, memory: null, gpu: null, disk: null }));
    assert.deepEqual(await say({ overview: overview(3), series: series(holes) }), { all: 'graph', cpu: 'No CPU reading in this range', memory: 'No memory reading in this range', gpu: 'No GPU reading on this PC', disk: 'No disk reading in this range' });
    // nothing is known when an answer failed, whichever of the two it was
    assert.deepEqual(await say({ overview: new Error('Overview failed'), series: series(points) }), same('Could not load the graph: Overview failed'));
    assert.deepEqual(await say({ overview: overview(3), series: new Error('Series failed') }), same('Could not load the graph: Series failed'));
    // and before the first answer the page does not say it either
    const html = page('admin.html');
    assert.deepEqual(PARTS.map((key) => (html.match(new RegExp(`id="hardware-${key}-empty">([^<]*)<`)) || [])[1]), PARTS.map(() => 'Loading the graph'));
});

test('without the library both graphs of Feedback Reports say so and where the numbers are', () => {
    const made = { sentimentChart: box(false), sentimentLineChart: box(false) };
    const context = vm.createContext({ console: { log() {}, warn() {}, error() {} }, window: { addEventListener() {} }, document: { getElementById: (id) => (made[id] ? made[id].canvas : null), createElement: () => ({}), addEventListener() {} }, addEventListener() {} });
    for (const name of ['uiKit.js', 'analysis.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin', 'js', name), 'utf8'), context, { filename: name });
    // the range buttons draw the second graph again and again
    vm.runInContext('createSentimentChart(3, 2, 1); createSentimentLineChart([{ date: "2026-12-01", positive: 3 }]); createSentimentLineChart([]);', context);
    const notes = Object.values(made).map(({ element }) => element.children.map((note) => [note.className, note.hidden, note.textContent]));
    assert.deepEqual(notes, [
        [['hw-chart-empty', false, 'The graph library did not load. The same numbers are in the summary.']],
        [['hw-chart-empty', false, 'The graph library did not load. Positive, Neutral and Negative in the summary open the texts with their dates.']]
    ]);
});
// <Jun Kai end>
