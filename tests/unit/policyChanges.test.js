// Owner: Role 3, Jun Kai.
// Unit tests for Undo and Keep of an Operating Hours save (backend/features/serverControl/policyChanges.js).
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// the policies and the changes live in a folder of their own, never in the kiosk's data folder
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-changes-'));
process.env.SCHEDULE_CONFIG_PATH = path.join(DIR, 'kiosk-schedules.json');
const FILE = path.join(DIR, 'policy-changes.json');
const control = require('../../backend/features/serverControl/control');
const changes = require('../../backend/features/serverControl/policyChanges');

// Thursday 19 Nov 2026, 14:00 in Singapore
const NOW = new Date(2026, 10, 19, 14, 0, 0);
const AUTO = { env: {}, readMode: () => 'auto', readClosed: () => null };
const policy = (over = {}) => ({
    id: 1, schedule_name: 'Every day', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: '09:00', end_time: '18:00', ...over
});
const OPEN = [policy()];
const STOP = [policy({ id: 2, schedule_name: 'Maintenance', action: 'stop', start_time: '13:00', end_time: '17:00' }), policy()];

function fresh(list) {
    fs.rmSync(FILE, { force: true });
    control.writeSchedulesConfig({ schedules: list });
}
// a save as the policy routes make it: the file changes, and the middleware records it
function save(before, after, at = NOW.getTime()) {
    control.writeSchedulesConfig({ schedules: after });
    return changes.record({ who: 'alice', before, after, at, file: FILE });
}
const pending = (over = {}) => changes.pending({ now: NOW, file: FILE, work: AUTO, ...over });

test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

test('a save that closes the kiosk now is offered for Undo and Keep, with who, when and what', () => {
    fresh(OPEN);
    const entry = save(OPEN, STOP);
    const shown = pending();
    assert.equal(shown.id, entry.id);
    assert.equal(shown.who, 'alice');
    assert.equal(shown.at, entry.at, 'the page shows when it was saved');
    assert.ok(!Number.isNaN(Date.parse(shown.at)));
    assert.equal(shown.summary, 'added "Maintenance"');
    assert.equal(shown.kept, null);
});

test('nothing is offered when the kiosk stays open, when it was closed anyway, or for a save that changed nothing', () => {
    fresh(OPEN);
    save(OPEN, [policy({ end_time: '19:00' })]);
    assert.equal(pending(), null, 'still open after the save');
    fresh(OPEN);
    save(OPEN, STOP);
    assert.equal(pending({ now: new Date(2026, 10, 19, 20, 0, 0) }), null, 'evening: closed before the save as well');
    assert.equal(changes.record({ who: 'alice', before: OPEN, after: OPEN, file: FILE }), null);
});

test('a Stop policy that starts later counts once it starts, and stops counting when it ends', () => {
    fresh(OPEN);
    save(OPEN, STOP);
    assert.equal(pending({ now: new Date(2026, 10, 19, 12, 0, 0) }), null, 'before 13:00');
    assert.ok(pending({ now: new Date(2026, 10, 19, 13, 30, 0) }), 'after 13:00');
    assert.equal(pending({ now: new Date(2026, 10, 19, 17, 30, 0) }), null, 'after 17:00');
});

test('manual mode, the automation off and a newer save take the offer away', () => {
    fresh(OPEN);
    save(OPEN, STOP);
    assert.equal(pending({ work: { ...AUTO, readMode: () => 'manual' } }), null);
    assert.equal(pending({ work: { ...AUTO, env: { KIOSK_AUTOMATION: 'off' } } }), null);
    const third = [...STOP, policy({ id: 3, schedule_name: 'Spare', is_active: false })];
    save(STOP, third);
    assert.equal(pending(), null, 'the newest save did not close the kiosk');
});

test('a policy file changed outside the routes takes the offer away', () => {
    fresh(OPEN);
    save(OPEN, STOP);
    control.writeSchedulesConfig({ schedules: [...STOP, policy({ id: 9 })] });
    assert.equal(pending(), null);
});

test('Undo puts the policies back, records the Undo and opens the kiosk again', () => {
    fresh(OPEN);
    const entry = save(OPEN, STOP);
    const result = changes.undo(entry.id, 'bob', { file: FILE, at: NOW.getTime() + 60_000 });
    assert.equal(result.status, 200);
    assert.deepEqual(control.readSchedulesConfig().schedules, OPEN);
    assert.equal(result.change.undoOf, entry.id);
    assert.equal(result.change.who, 'bob');
    const all = changes.readAll(FILE);
    assert.equal(all.find((c) => c.id === entry.id).undoneBy, result.change.id);
    assert.equal(pending(), null);
    assert.equal(changes.undo(entry.id, 'bob', { file: FILE }).status, 409, 'not twice');
});

test('Undo answers 409 for an older save or a file that changed, and 404 for an unknown one', () => {
    fresh(OPEN);
    const first = save(OPEN, STOP);
    const third = [...STOP, policy({ id: 3, schedule_name: 'Spare', is_active: false })];
    save(STOP, third);
    assert.equal(changes.undo(first.id, 'bob', { file: FILE }).status, 409);
    assert.deepEqual(control.readSchedulesConfig().schedules, third, 'nothing written');

    fresh(OPEN);
    const entry = save(OPEN, STOP);
    control.writeSchedulesConfig({ schedules: OPEN });
    assert.equal(changes.undo(entry.id, 'bob', { file: FILE }).status, 409);
    assert.equal(changes.undo(999, 'bob', { file: FILE }).status, 404);
});

test('Keep leaves the policies as they are and remembers who kept the change', () => {
    fresh(OPEN);
    const entry = save(OPEN, STOP);
    const result = changes.keep(entry.id, 'carol', { file: FILE, at: NOW.getTime() });
    assert.equal(result.status, 200);
    assert.equal(result.kept.by, 'carol');
    assert.deepEqual(control.readSchedulesConfig().schedules, STOP);
    assert.equal(pending().kept.by, 'carol', 'the page then says it is closed on purpose');
    assert.equal(pending().kept.at, NOW.toISOString(), 'the page shows when it was kept');
    assert.equal(changes.keep(entry.id, 'dave', { file: FILE }).kept.by, 'carol', 'the first Keep stays');
});

test('the summary names what the save did', () => {
    assert.equal(changes.summary(OPEN, [policy({ is_active: false })]), 'switched off "Every day"');
    assert.equal(changes.summary(STOP, OPEN), 'deleted "Maintenance"');
    assert.equal(changes.summary(OPEN, [policy({ end_time: '12:00', updated_at: 'x' })]), 'edited "Every day"');
    assert.equal(changes.summary(STOP, [...STOP].reverse()), 'changed the order');
});

test('the page says "Previous settings restored" for 10 minutes after an Undo, and not after a normal save', () => {
    fresh(OPEN);
    const entry = save(OPEN, STOP);
    assert.equal(changes.lastUndo({ now: NOW, file: FILE }), null);
    changes.undo(entry.id, 'bob', { file: FILE, at: NOW.getTime() });
    assert.equal(changes.lastUndo({ now: new Date(NOW.getTime() + 5 * 60000), file: FILE }).who, 'bob');
    assert.equal(changes.lastUndo({ now: new Date(NOW.getTime() + 11 * 60000), file: FILE }), null);
});

test('old entries are dropped after 30 days', () => {
    fresh(OPEN);
    save(OPEN, STOP, NOW.getTime() - 31 * 86400000);
    save(STOP, OPEN, NOW.getTime());
    assert.equal(changes.readAll(FILE).length, 1);
});
// <Jun Kai end>
