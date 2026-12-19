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

test('only a part\'s own check can show the part down; the questions and the save are functions that run on parts', () => {
    assert.deepEqual(Object.fromEntries(deps.STEPS.map((s) => [s.key, s.own])),
        { start: true, db: true, questions: false, save: false, mail: true });
    for (const part of ['admin', 'database', 'email']) {
        const own = deps.STEPS.filter((s) => s.blames === part && s.own);
        assert.equal(own.length, 1, `${part} has exactly one own check`);
        assert.deepEqual(own[0].needs, [part], `the own check of ${part} needs only that part`);
    }
    // a step uses only steps that run before it
    deps.STEPS.forEach((s, i) => (s.uses || []).forEach((key) => assert.ok(deps.STEPS.findIndex((x) => x.key === key) < i, `${s.key} uses ${key}`)));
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

test('providers: what each part cannot work without, over required lines only, the parts further back too', () => {
    assert.deepEqual(deps.providers('tree'), ['kiosk', 'database']);
    assert.deepEqual(deps.providers('pledge'), ['database', 'kiosk']);
    assert.deepEqual(deps.providers('archive'), ['database']);
    assert.deepEqual(deps.providers('tablets'), ['admin', 'database'], 'the tablets need the admin server, which needs the database');
    assert.deepEqual(deps.providers('admin'), ['database'], 'mail is optional and the local AI depends on a setting, so neither counts');
    assert.deepEqual(deps.providers('database'), []);
    assert.deepEqual(deps.providers('nothing'), []);
});

const states = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v.because.length ? `${v.state}:${v.because.join('+')}` : v.state]));

test('walk: nothing seen means every part is unknown, never fine', () => {
    assert.ok(Object.values(deps.walk({})).every((v) => v.state === 'unknown'));
    assert.ok(Object.values(deps.walk()).every((v) => v.state === 'unknown'));
    assert.deepEqual(Object.keys(deps.walk({})).sort(), Object.keys(deps.PARTS).sort());
});

test('walk: with every watched part working, the three unwatched parts stay unknown, not fine', () => {
    const all = { tablets: 'ok', admin: 'ok', kiosk: 'ok', database: 'ok', email: 'ok', ai: 'ok', pc: 'ok' };
    const s = states(deps.walk(all));
    assert.deepEqual([s.tree, s.pledge, s.archive], ['unknown', 'unknown', 'unknown']);
    assert.equal(s.database, 'unaffected');
});

test('walk: the database seen down makes the parts that need it and have no check expected, with the database as the reason', () => {
    const s = states(deps.walk({ database: 'down', kiosk: 'ok', admin: 'ok', tablets: 'ok' }));
    assert.equal(s.database, 'observed');
    assert.equal(s.tree, 'expected:database');
    assert.equal(s.pledge, 'expected:database');
    assert.equal(s.archive, 'expected:database');
    assert.equal(s.admin, 'unaffected', 'a part whose own check says working stays working, whatever it needs');
    assert.equal(s.tablets, 'unaffected');
});

test('walk: the kiosk server seen down makes the tree wall and the pledgeboard expected, not the archive', () => {
    const s = states(deps.walk({ kiosk: 'down', database: 'ok' }));
    assert.equal(s.tree, 'expected:kiosk');
    assert.equal(s.pledge, 'expected:kiosk');
    assert.equal(s.archive, 'unknown', 'the archive needs only the database, which was seen working');
});

test('walk: both down lists both reasons, nearest line first', () => {
    const s = states(deps.walk({ kiosk: 'down', database: 'down' }));
    assert.equal(s.tree, 'expected:kiosk+database');
    assert.equal(s.pledge, 'expected:database+kiosk');
});

test('walk: an own observation beats what is expected', () => {
    const s = states(deps.walk({ database: 'down', tablets: 'ok' }));
    assert.equal(s.tablets, 'unaffected');
    const t = states(deps.walk({ database: 'down', tablets: 'down' }));
    assert.equal(t.tablets, 'observed');
});

test('walk: trouble carries on through a part no check saw, and stops at a part seen working', () => {
    assert.equal(states(deps.walk({ database: 'down' })).tablets, 'expected:database', 'the admin server was not seen, so the tablets may lose it too');
    assert.equal(states(deps.walk({ database: 'down', admin: 'ok' })).tablets, 'unknown', 'the admin server was seen answering');
});

test('walk: optional and setting dependent lines carry nothing', () => {
    const s = states(deps.walk({ email: 'down', ai: 'down' }));
    assert.equal(s.admin, 'unknown');
    assert.equal(s.tablets, 'unknown');
    assert.equal(s.email, 'observed');
});

test('walk: an old or missing reading counts as not seen, so it can never make a part look fine', () => {
    const s = states(deps.walk({ database: undefined, kiosk: 'stale' }));
    assert.equal(s.database, 'unknown');
    assert.equal(s.kiosk, 'unknown');
    assert.equal(s.tree, 'unknown');
});
// <Jun Kai end>
