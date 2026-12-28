// Owner: Role 3, Jun Kai.
// Unit tests for the weekly check of the files that the pages load from the internet (.github/scripts/cdn-check.js) and for
// the rules of the weekly run and of the release. Nothing is asked over the network. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { addressesIn, pageFiles, fileOf, check, report } = require('../../.github/scripts/cdn-check');

const ROOT = path.join(__dirname, '..', '..');
const workflow = (name) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8').split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).map((line) => line.trim());

test('every address is found once, and a folder is replaced by a file of it', () => {
    const base = 'https://cdn.jsdelivr.net/npm/';
    assert.deepEqual(addressesIn([`a('${base}chart.js@4.4.0/dist/chart.umd.js') b("${base}chart.js@4.4.0/dist/chart.umd.js")`, `<script src="https://unpkg.com/x@1/y.js"></script> https://example.com/z.js`]),
        [`${base}chart.js@4.4.0/dist/chart.umd.js`, 'https://unpkg.com/x@1/y.js']);
    assert.equal(fileOf(`${base}@mediapipe/tasks-vision@9.8.7/wasm`), `${base}@mediapipe/tasks-vision@9.8.7/wasm/vision_wasm_internal.wasm`);
    assert.equal(fileOf(`${base}@vladmandic/face-api@1.7.15/model/`), `${base}@vladmandic/face-api@1.7.15/model/tiny_face_detector_model-weights_manifest.json`);
    assert.equal(fileOf(`${base}@mediapipe/tasks-vision@1.2.0`), `${base}@mediapipe/tasks-vision@1.2.0`);
});

test('the folders the pages really use are known here, so none of them is asked for as a folder', () => {
    const pages = pageFiles(path.join(ROOT, 'frontend')).map((name) => fs.readFileSync(name, 'utf8'));
    const folders = addressesIn(pages).filter((address) => !/\.[a-z]+$/i.test(address) && !/@[\d.]+$/.test(address));
    assert.ok(folders.length > 0, 'no folder was found');
    for (const address of folders) assert.notEqual(fileOf(address), address, address);
});

test('a missing file fails, and one short fault of the network does not', async () => {
    const asked = [];
    const ask = async (url) => { asked.push(url); if (url === 'gone') return { ok: false, status: 404 }; if (url === 'shaky' && asked.filter((u) => u === url).length === 1) throw new Error('reset'); if (url === 'down') return { ok: false, status: 503 }; return { ok: true, status: 200 }; };
    assert.deepEqual(await check(['fine', 'gone', 'shaky', 'down'], ask), [{ ok: true, text: 'ok fine' }, { ok: false, text: '404 gone' }, { ok: true, text: 'ok shaky' }, { ok: false, text: '503 down' }]);
    assert.deepEqual(asked, ['fine', 'gone', 'shaky', 'shaky', 'down', 'down']);
    const [folder] = await check(['https://unpkg.com/new/'], ask);
    assert.deepEqual([folder.ok, asked.length], [false, 6], 'a folder without a known file is not asked for and not fine');
});

test('one missing file or no address at all is red, and the pages and their scripts are both read', async (t) => {
    t.mock.method(console, 'log', () => {});
    const ask = async (url) => ({ ok: url !== 'gone', status: 404 });
    assert.deepEqual([await report(['fine'], ask), await report(['fine', 'gone'], ask), await report([], ask)], [0, 1, 1]);
    const hosts = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'ajax.googleapis.com', 'storage.googleapis.com'].map((host) => `https://${host}/a.js`);
    assert.deepEqual(addressesIn(hosts), [...hosts].sort());
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-pages-'));
    try {
        fs.mkdirSync(path.join(folder, 'js'));
        for (const name of ['a.html', 'b.css', path.join('js', 'c.js')]) fs.writeFileSync(path.join(folder, name), '');
        assert.deepEqual(pageFiles(folder).map((file) => path.basename(file)).sort(), ['a.html', 'c.js']);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the weekly run is red when one of its two checks failed', () => {
    const lines = workflow('maintenance.yml');
    assert.ok(lines.some((line) => line.startsWith('run: node .github/scripts/cdn-check.js')));
    const last = lines.lastIndexOf('- name: Red when one of the two checks failed');
    assert.ok(last > 0 && !lines.slice(last + 1).some((line) => line.startsWith('- name:')), 'the red step is not the last one');
    assert.equal(lines[last + 1], "if: always() && (steps.audit.outcome != 'success' || steps.cdn.outcome != 'success')");
    assert.ok(lines.slice(last).includes('exit 1'));
});

test('a release is only made from main, after a look whether CI passed, and three builds are kept', () => {
    const lines = workflow('release.yml'), at = (text) => lines.findIndex((line) => line.includes(text));
    assert.match(lines.find((line) => line.startsWith('if: (github.event_name')), /^if: \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\) \|\| \(github\.event\.workflow_run\.conclusion == 'success' && /);
    const look = at('- name: Did CI pass for this commit on main?');
    assert.ok(look > 0 && look < at('build-package.js') && look < at('gh release create'));
    // the look has no condition of its own and may not be let through: only the first try of the checkout may fail
    assert.equal(lines[look + 1], 'shell: bash');
    assert.deepEqual(lines.flatMap((line, i) => (line.includes('continue-on-error') ? [i] : [])), [at('- id: checkout-first-try') + 3]);
    assert.ok(lines.slice(look).some((line) => line.includes('head_sha=$SHA&branch=main&event=push&status=success')));
    // the look waits for the workflow with the name of ci.yml, and a draft never counts as a release
    assert.ok(lines.includes(`workflows: [${workflow('ci.yml').find((line) => line.startsWith('name: ')).slice(6)}]`));
    const tags = lines.filter((line) => line.includes('/releases?per_page=100'));
    assert.ok(tags.length === 2 && tags.every((line) => line.includes('select(.draft | not)')));
    assert.ok(lines.some((line) => line.includes(`awk -v b="$BUILD" '$1 < b' | sort -rn | awk 'NR > 2 { print $2 }'`)));
});
// <Jun Kai end>
