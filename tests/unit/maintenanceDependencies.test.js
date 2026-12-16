// Owner: Role 3, Jun Kai.
// Unit tests for the one table of parts, steps and lines (backend/features/maintenance/dependencies.js). The expected
// values are written out here, the same as the separate tables the path check, the verdict, the live twin and the map
// kept before, so a change to the table shows up as a change to what the page says. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const deps = require('../../backend/features/maintenance/dependencies');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the steps are the five path check steps, in order, with their labels and which are timed', () => {
    assert.deepEqual(deps.STEPS.map((s) => [s.key, s.label, s.timed]), [
        ['start', 'Start screen', true], ['db', 'Database', true], ['questions', 'Questions', true],
        ['save', 'Saving a sign off', false], ['mail', 'Mail', false]
    ]);
});

test('each step needs the parts the path check skipped it for, and is put on the box the map showed it on', () => {
    assert.deepEqual(Object.fromEntries(deps.STEPS.map((s) => [s.key, s.needs])),
        { start: ['admin'], db: ['database'], questions: ['admin', 'database'], save: ['database'], mail: ['email'] });
    assert.deepEqual(Object.fromEntries(deps.STEPS.map((s) => [s.key, s.blames])),
        { start: 'admin', db: 'database', questions: 'database', save: 'database', mail: 'email' });
    assert.deepEqual(deps.stepsFor('admin'), ['start']);
    assert.deepEqual(deps.stepsFor('database'), ['db', 'questions', 'save']);
    assert.deepEqual(deps.stepsFor('email'), ['mail']);
    assert.deepEqual(deps.stepsFor('kiosk'), [], 'the kiosk server feeds only the walls, the path check does not try it');
    // the "Not checked: needs ..." words of the path check
    assert.deepEqual(['admin', 'database', 'email'].map((p) => deps.PARTS[p].need), ['the start screen', 'the database', 'mail']);
    for (const s of deps.STEPS) {
        assert.ok(s.needs.includes(s.blames), `${s.key} is put on a part it needs`);
        for (const p of s.needs) assert.ok(deps.PARTS[p] && deps.PARTS[p].need, `${s.key} needs ${p}, which has its words`);
    }
});

test('the lines are the eight the map draws, in its paint order, plus the kiosk server to the pledgeboard', () => {
    assert.deepEqual(deps.drawnEdges(), ['kt', 'ia', 'ae', 'dp', 'da', 'ta', 'ad', 'dt']);
    assert.deepEqual(deps.EDGES.filter((e) => e.drawn === false).map((e) => [e.key, e.user, e.provider]), [['kp', 'pledge', 'kiosk']]);
    assert.equal(new Set(deps.EDGES.map((e) => e.key)).size, deps.EDGES.length, 'no line twice');
    for (const e of deps.EDGES) {
        assert.ok(deps.PARTS[e.user] && deps.PARTS[e.provider], `${e.key} joins two parts`);
        assert.ok(['required', 'optional', 'conditional'].includes(e.kind), `${e.key} has a kind`);
        if (e.kind === 'conditional') assert.ok(e.setting, `${e.key} names the setting that decides it`);
    }
    // the path check travels three lines, through the steps of the box at the far end
    assert.deepEqual(Object.fromEntries(deps.EDGES.filter((e) => e.path).map((e) => [e.key, deps.edgeSteps(e.key)])),
        { ae: ['mail'], ta: ['start'], ad: ['db', 'questions', 'save'] });
    assert.deepEqual(deps.edgeSteps('dt'), []);
    assert.deepEqual(deps.edgeSteps('nope'), []);
});

test('every drawn line has its shape on the map, and every shape is a drawn line', () => {
    const page = read('frontend/admin/js/maintenance.js');
    const block = page.slice(page.indexOf('const D = {'), page.indexOf('};', page.indexOf('const D = {')));
    const shapes = [...block.matchAll(/^\s+([a-z]{2}): /gm)].map((m) => m[1]);
    assert.equal(shapes.length, 8);
    assert.deepEqual([...shapes].sort(), [...deps.drawnEdges()].sort());
    // and every part is a box of the map
    const boxes = [...page.slice(page.indexOf('const MT_NODES = {'), page.indexOf('const MT_COLS')).matchAll(/^\s{4}([a-z]+): \{/gm)].map((m) => m[1]);
    assert.deepEqual([...boxes].sort(), Object.keys(deps.PARTS).sort());
});

test('the parts no check watches are the ones a part that is down takes with it', () => {
    // the verdict's old rule: the database down, so the wall, the archive and the pledgeboard cannot load
    assert.deepEqual([...deps.unwatchedUsers('database')].sort(), ['archive', 'pledge', 'tree']);
    // the live twin's old rule: the kiosk server down, so both screens it serves cannot load
    assert.deepEqual([...deps.unwatchedUsers('kiosk')].sort(), ['pledge', 'tree']);
    assert.deepEqual(deps.unwatchedUsers('email'), [], 'the admin server has its own check, so it is never only expected');
    assert.deepEqual(deps.unwatchedUsers('ai'), []);
});

test('every watched part names a real System Health check, and the down incidents that reopen are watched parts', () => {
    const checks = new Set([...read('backend/features/health/checks.js').matchAll(/key: '(\w+)'/g)].map((m) => m[1]));
    for (const [id, p] of Object.entries(deps.PARTS)) if (p.health) assert.ok(checks.has(p.health), `${id} watched by ${p.health}`);
    const quiet = read('backend/features/aiops/incidents.js').match(/const DOWN_QUIET_KEYS = \[([^\]]*)\]/)[1];
    const keys = [...quiet.matchAll(/'services:down:(\w+)'/g)].map((m) => m[1]);
    assert.deepEqual(keys, ['kiosk', 'database']);
    const watched = new Set(Object.values(deps.PARTS).map((p) => p.health).filter(Boolean));
    for (const k of keys) assert.ok(watched.has(k), k);
});

test('the browser gets the same file as a plain script, with nothing that needs Node', () => {
    const vm = require('vm');
    const text = read('backend/features/maintenance/dependencies.js');
    assert.doesNotMatch(text, /require\(/);
    const ctx = vm.createContext({});
    const fromPage = vm.runInContext(`${text}\nmaintenanceDependencies;`, ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(fromPage.STEPS)), JSON.parse(JSON.stringify(deps.STEPS)));
    assert.match(read('backend/server.js'), /'\/admin\/js\/maintenanceDependencies\.js'/);
    const admin = read('frontend/admin/admin.html');
    const at = (name) => admin.indexOf(`<script src="/admin/js/${name}"></script>`);
    assert.ok(at('maintenanceDependencies.js') > 0, 'the admin page loads it');
    assert.ok(at('maintenanceDependencies.js') < at('maintenanceVerdict.js'), 'before the verdict, which reads it when it loads');
});
// <Jun Kai end>
