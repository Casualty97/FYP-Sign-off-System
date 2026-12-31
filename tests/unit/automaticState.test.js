// Owner: Role 3, Jun Kai.
// Unit tests for how the automatic archive is (backend/features/archive/automaticState.js): one place says off, waiting, running, failed,
// overdue or not known, for the archive page, the Dashboard tile and "Needs you". The real timer and its real SQL on a small SQLite
// file, with a made up clock in Singapore time whatever the PC has. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TZ = 'America/New_York';
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};
const { archiveDb, errorOf } = require('./helpers/archiveDb');
const { until } = require('./helpers/until');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'automatic-state-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const dir of [ZIPS, paths.DATA, path.join(paths.UPLOADS, 'photos')]) fs.mkdirSync(dir, { recursive: true });
const defaults = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner'), scheduler = require('../../backend/features/archive/visitorScheduler');
const status = require('../../backend/features/archive/automaticState'), folderTest = require('../../backend/features/archive/folderTest');
const clockCheck = require('../../backend/core/clockCheck');
// the archives by hand end today and their rows say another day, so the tests ask for the end of a failure themselves
const { endFailure } = status;
status.endFailure = async () => {};
test.after(() => db.end());

const SETTINGS = paths.dataFile('visitor-archive-settings.json'), STATE = paths.dataFile('visitor-archive-state.json');
const OLD = new Date('2020-06-10T03:00:00Z');
const WEEKLY = { ...defaults.automatic, enabled: true, frequency: 'weekly', weekday: 5, time: '18:00', enabledAt: '2026-01-01T00:00:00.000Z' }; // Friday, 6 pm
const save = (more = {}) => fs.writeFileSync(SETTINGS, JSON.stringify({ ...defaults, folder: ZIPS, leaves: 'remove', automatic: WEEKLY, lostFound: { ...defaults.lostFound, enabled: false }, ...more }));
const sgt = (day, time) => new Date(`2026-12-${day}T${time}:00+08:00`); // 18 December is a Friday
const idle = async () => { await until(() => !runner.isBusy()); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const look = async (now) => { await scheduler.tick(now); await idle(); };
const visitor = () => { db.exec('DELETE FROM feedback; DELETE FROM users'); db.add('users', { id: 1, name: 'Visitor', created_at: OLD, last_visit: OLD }); db.add('feedback', { id: 1, user_id: 1, comment: 'pledge', metadata: '{}', created_at: OLD }); };
const is = async (now) => { const { state, word, note, text } = await status.read(now); return [state, word, note, text]; };
const asked = (role, now) => status.note(role === 'system_admin', { ask: () => status.read(now) });
const byHand = async (when, more = {}) => {
    const id = await runner.startRun({ trigger: 'manual', startedBy: 'ben', criteria: runner.criteriaFromSettings(require('../../backend/features/archive/visitorSettings').read(), when), deleteAfter: true, folder: ZIPS, ...more });
    await idle();
    db.exec(`UPDATE visitor_archives SET started_at = '${when.toISOString().slice(0, 19).replace('T', ' ')}' WHERE id = ${id}`);
    return db.rows('SELECT status FROM visitor_archives WHERE id = ?', id)[0].status;
};
function fresh(more) {
    db.comeBack();
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM audit_logs');
    fs.rmSync(STATE, { force: true });
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    status.looked(false);
    save(more);
    visitor();
}
const WAITS = ['waiting', '', '', ''];
const AWAY = (t, full) => t.mock.method(folderTest, 'prepare', async () => { if (full) return 1024; throw errorOf('ENODEV'); });

test('one that failed on Friday evening is still told on Monday, in the time of Singapore, and until it works again', async (t) => {
    fresh();
    assert.deepEqual(await is(sgt(18, '17:00')), WAITS);
    const away = AWAY(t);
    for (const time of ['18:05', '19:10', '20:15']) await look(sgt(18, time)); // the three tries of this week
    const reason = 'The archive folder cannot be used: the drive cannot be reached. Connect it and try again, or choose another folder.', monday = sgt(21, '09:00');
    assert.deepEqual(await is(monday), ['failed', 'Not working', 'since 18 Dec 2026, 6:05 pm', `Not working since 18 Dec 2026, 6:05 pm. ${reason}`]);
    assert.equal((await status.read(monday)).nextDueAt, sgt(25, '18:00').toISOString());
    assert.deepEqual(await asked('system_admin', monday), { title: 'The visitor data archive is not working', text: `Not working since 18 Dec 2026, 6:05 pm. ${reason}`, action: 'Press "Open" beside it in "Needs you" on this page.', metric: 'Not working', open: 'page:visitor-archive' });
    const other = await asked('IT_staff', monday);
    assert.equal(other.text, 'Tell a System Admin. Not working since 18 Dec 2026, 6:05 pm. Old visitor records stay in the database until it works.', 'the row shows one line, so what to do stands first');
    assert.match((await status.read(monday)).lastResult.error, /cannot be reached \(ENODEV\)/, 'the code stands on the archive page');
    assert.deepEqual([other.open, JSON.stringify(other).includes('ENODEV')], [undefined, false], 'no reason and no button for who may not open the page');
    // the drive is back, and the next Friday works
    away.mock.restore();
    await look(sgt(25, '18:05'));
    assert.deepEqual([await is(sgt(26, '09:00')), await asked('system_admin', sgt(26, '09:00'))], [WAITS, null]);
});

test('an archive by hand that deleted the same records ends the failure, and another one does not', async (t) => {
    fresh();
    const away = AWAY(t);
    for (const time of ['18:05', '19:10', '20:15']) await look(sgt(18, time));
    away.mock.restore();
    const monday = sgt(21, '10:00'), fails = async () => (await is(sgt(21, '11:00')))[0];
    assert.equal(await byHand(monday, { deleteAfter: false }), 'saved');
    assert.equal(await fails(), 'failed', 'it kept the records');
    assert.equal(await byHand(monday, { criteria: { ...runner.criteriaFromSettings(require('../../backend/features/archive/visitorSettings').read(), monday), feedbackBefore: new Date('2021-01-01T00:00:00Z') } }), 'done');
    assert.equal(await fails(), 'failed', 'it took fewer records');
    visitor();
    assert.equal(await byHand(sgt(17, '10:00')), 'done');
    assert.equal(await fails(), 'failed', 'it was before the failure');
    visitor();
    const elsewhere = path.join(folder, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    assert.equal(await byHand(monday, { folder: elsewhere }), 'done');
    assert.equal(await fails(), 'failed', 'another folder says nothing about this one');
    visitor();
    assert.equal(await byHand(monday), 'done');
    assert.deepEqual([await is(sgt(21, '11:00')), (await status.read(sgt(21, '11:00'))).failingSince], [WAITS, null]);
    await endFailure(sgt(21, '11:00'));
    // the next one fails again, and that is a new failure
    visitor();
    AWAY(t);
    await look(sgt(25, '18:05'));
    assert.deepEqual((await is(sgt(25, '18:10'))).slice(0, 3), ['failed', 'Not working', 'since 25 Dec 2026, 6:05 pm']);
});

test('one by hand from before the failure does not end it, and neither does one that left the lost and found reports out', async (t) => {
    fresh({ lostFound: { ...defaults.lostFound, enabled: true } });
    const settings = require('../../backend/features/archive/visitorSettings').read(), all = { ...runner.criteriaFromSettings(settings, sgt(21, '10:00')) };
    assert.equal(await byHand(sgt(17, '10:00'), { criteria: { ...all, types: ['feedback', 'lostFound'] } }), 'done');
    visitor();
    AWAY(t);
    await look(sgt(18, '18:05'));
    assert.equal((await is(sgt(18, '18:10')))[0], 'failed', 'its dates reach further, but it was before');
    folderTest.prepare.mock.restore();
    assert.equal(await byHand(sgt(21, '10:00'), { criteria: { ...all, types: ['feedback'], lostFoundBefore: null } }), 'done');
    assert.equal((await is(sgt(21, '11:00')))[0], 'failed', 'without lost and found');
    visitor();
    assert.equal(await byHand(sgt(21, '10:00'), { criteria: all }), 'done');
    assert.deepEqual(await is(sgt(21, '11:00')), WAITS);
});

test('one by hand that leaves due records behind does not end the failure: only resolved reports, or chosen records', async (t) => {
    fresh({ lostFound: { ...defaults.lostFound, enabled: true, onlyResolved: false } });
    const all = { ...runner.criteriaFromSettings(require('../../backend/features/archive/visitorSettings').read(), sgt(21, '10:00')) }, fails = async () => (await is(sgt(21, '11:00')))[0];
    const report = (id, state) => db.add('lost_found_reports', { id, status: state, created_at: OLD, updated_at: OLD });
    report(1, 'resolved');
    report(2, 'open');
    db.add('users', { id: 2, name: 'Second visitor', created_at: OLD, last_visit: OLD });
    db.add('feedback', { id: 2, user_id: 2, comment: 'pledge', metadata: '{}', created_at: OLD });
    AWAY(t);
    await look(sgt(18, '18:05'));
    folderTest.prepare.mock.restore();
    assert.equal(await byHand(sgt(21, '10:00'), { criteria: { ...all, onlyResolved: true } }), 'done');
    assert.deepEqual([await fails(), db.rows('SELECT id FROM lost_found_reports').length, db.rows('SELECT id FROM feedback').length], ['failed', 1, 0], 'an open report is still due');
    db.exec('DELETE FROM lost_found_reports');
    assert.equal(await fails(), WAITS[0], 'now nothing is due any more');
    visitor();
    db.add('users', { id: 2, name: 'Second visitor', created_at: OLD, last_visit: OLD });
    db.add('feedback', { id: 2, user_id: 2, comment: 'pledge', metadata: '{}', created_at: OLD });
    assert.equal(await byHand(sgt(21, '10:00'), { criteria: { ...all, only: { feedbackIds: [1], lostFoundIds: [] } } }), 'done');
    assert.equal(await fails(), 'failed', 'one of the two was not chosen');
});

test('a failure that ended by hand stays ended when the settings change, and at once: MySQL rounds the start of the archive up', async (t) => {
    fresh();
    AWAY(t);
    await look(sgt(18, '18:05'));
    folderTest.prepare.mock.restore();
    assert.equal(await byHand(new Date('2026-12-21T02:00:01Z')), 'done');
    const now = new Date('2026-12-21T02:00:00.600Z'); // the row says :01
    assert.equal((await is(now))[0], WAITS[0]);
    await endFailure(now);
    save({ feedback: { ...defaults.feedback, keep: { amount: 1, unit: 'months' } }, folder: path.join(folder, 'elsewhere') });
    assert.deepEqual([(await is(sgt(22, '10:00')))[0], runner.readAutomationState().failingSince], [WAITS[0], null]);
});

test('one that fails by hand after a good automatic one says nothing about the automatic one', async (t) => {
    fresh();
    await look(sgt(18, '18:05'));
    assert.equal(db.rows('SELECT status FROM visitor_archives')[0].status, 'done');
    visitor();
    AWAY(t);
    await assert.rejects(byHand(sgt(19, '10:00')), /cannot be used/);
    assert.deepEqual(await is(sgt(19, '11:00')), WAITS);
});

test('a full disk, and automatic archiving that is switched off after a failure', async (t) => {
    fresh();
    const full = AWAY(t, true);
    await look(sgt(18, '18:05'));
    assert.match((await is(sgt(18, '18:10')))[3], /^Not working since 18 Dec 2026, 6:05 pm\. Not enough free space in the archive folder: about .+ is needed and 1 KB is free\.$/);
    full.mock.restore();
    save({ automatic: { ...WEEKLY, enabled: false } });
    assert.deepEqual([await is(sgt(18, '18:20')), await asked('system_admin', sgt(18, '18:20'))], [['off', '', '', ''], null]);
    // switched on again: that failure is over
    save({ automatic: { ...WEEKLY, enabledAt: sgt(18, '18:30').toISOString() } });
    assert.deepEqual(await is(sgt(18, '18:40')), WAITS);
});

test('a PC that was off at that time is not overdue, and a timer that does not begin is', async () => {
    fresh();
    // off since Friday noon: the next archive comes at the first look after the start
    assert.deepEqual([await is(sgt(21, '09:00')), (await status.read(sgt(21, '09:00'))).nextDueAt], [WAITS, sgt(21, '09:00').toISOString()]);
    // the look before never ended, so nothing begins
    let end;
    const { ensureRecovered } = runner;
    runner.ensureRecovered = () => new Promise((resolve) => { end = resolve; });
    try {
        const first = scheduler.tick(sgt(21, '09:02'));
        await scheduler.tick(sgt(21, '09:17'));
        assert.deepEqual(await is(sgt(21, '09:20')), WAITS, 'two looks: a long check of a big file');
        await scheduler.tick(sgt(21, '09:32'));
        const [state, word, note, text] = await is(sgt(21, '09:33'));
        assert.deepEqual([state, word, note], ['overdue', 'Overdue', 'since 18 Dec 2026, 6:00 pm']);
        assert.equal(text, 'Overdue since 18 Dec 2026, 6:00 pm. The server has not begun it. Restart the kiosk server when it stays like this.');
        assert.deepEqual([(await asked('system_admin', sgt(21, '09:33'))).title, (await asked('viewer', sgt(21, '09:33'))).open], ['The visitor data archive is overdue', undefined]);
        runner.ensureRecovered = ensureRecovered;
        end();
        await first;
        await idle();
    } finally { runner.ensureRecovered = ensureRecovered; }
    await look(sgt(21, '09:47'));
    assert.deepEqual(await is(sgt(21, '09:50')), WAITS);
});

test('an archive that runs says since when, one that nobody works on any more does not, and the automatic one waits behind one of staff', async () => {
    fresh();
    db.add('visitor_archives', { id: 5, status: 'running', stage: 'writing', trigger_type: 'manual', started_at: '2026-12-18 09:50:00', folder: ZIPS, file_name: 'x.zip' });
    db.names.set(5, {}); // the other server holds it
    assert.deepEqual(await is(sgt(18, '17:55')), ['running', 'Running', 'since 18 Dec 2026, 5:50 pm', 'An archive is running since 18 Dec 2026, 5:50 pm.']);
    await look(sgt(18, '18:05'));
    assert.deepEqual([(await is(sgt(18, '18:06')))[0], await asked('system_admin', sgt(18, '18:06'))], ['running', null], 'it waits, and that is no failure');
    db.names.clear();
    db.exec("UPDATE visitor_archives SET status = 'saved'");
    assert.deepEqual(await is(sgt(18, '18:07')), WAITS);
    // a restart while it runs: the row still says running, but no server holds it
    db.exec("UPDATE visitor_archives SET status = 'running'");
    assert.notEqual((await is(sgt(18, '18:08')))[0], 'running');
    // it failed before and is tried again just now
    fs.writeFileSync(STATE, JSON.stringify({ failingSince: sgt(18, '18:05').toISOString(), lastAutomaticResult: { at: sgt(18, '18:05').toISOString(), status: 'failed', runId: null, error: 'x' } }));
    db.names.set(5, {});
    const [state, , , text] = await is(sgt(18, '19:10'));
    assert.deepEqual([state, text], ['running', 'An archive is running since 18 Dec 2026, 5:50 pm. Before that it did not work since 18 Dec 2026, 6:05 pm.']);
    assert.equal((await asked('system_admin', sgt(18, '19:10'))).title, 'The visitor data archive is not working', 'the row stays until it worked');
});

test('an archive of staff that takes long makes nothing overdue, one that waits behind it for a second look did not work, and a stuck drive says its name', async (t) => {
    fresh();
    db.add('visitor_archives', { id: 5, status: 'running', stage: 'writing', trigger_type: 'manual', started_at: '2026-12-18 09:50:00', folder: ZIPS, file_name: 'x.zip' });
    db.names.set(5, {});
    for (const time of ['18:05', '18:20']) await look(sgt(18, time));
    db.names.clear();
    db.exec("UPDATE visitor_archives SET status = 'saved'");
    assert.deepEqual((await is(sgt(18, '18:25'))).slice(0, 3), ['failed', 'Not working', 'since 18 Dec 2026, 6:05 pm']);
    // this server itself works on one for four looks
    fresh();
    let busy = t.mock.method(runner, 'isBusy', () => true);
    for (const time of ['18:05', '18:20', '18:35', '18:50']) await scheduler.tick(sgt(18, time));
    assert.deepEqual(await is(sgt(18, '18:51')), WAITS);
    // and here its drive owes an answer
    const stuck = t.mock.method(runner, 'stuck', () => 'The drive of E: still owes an answer.');
    for (const time of ['19:05', '19:20', '19:35']) await scheduler.tick(sgt(18, time));
    assert.equal((await is(sgt(18, '19:36')))[3], 'Overdue since 18 Dec 2026, 6:00 pm. The drive of E: still owes an answer.');
    busy.mock.restore();
    stuck.mock.restore();
});

test('a folder with a problem is told before the archive is due, and a save of the settings is no fault', async (t) => {
    fresh();
    const now = sgt(18, '12:00'), seen = async (folder) => { const { state, text } = await status.read(now, folder); return [state, text]; };
    assert.deepEqual(await seen(Promise.resolve({ problem: 'x' })), ['blocked', 'The archive folder has a problem, so the next archive cannot start.']);
    assert.deepEqual(await seen({ problem: null }), ['waiting', '']);
    const store = require('../../backend/features/archive/visitorSettings'), settings = store.read();
    t.mock.method(store, 'note', () => ({ problem: 'x' }));
    const forRun = t.mock.method(store, 'forRun', () => ({ settings, status: 409, problem: 'being saved' }));
    assert.deepEqual(await is(now), WAITS);
    forRun.mock.mockImplementation(() => ({ settings, problem: 'broken' }));
    assert.deepEqual((await is(now))[3], 'Not known. broken');
});

test('what could not be read is "not known" and never fine', async () => {
    fresh();
    const now = sgt(18, '12:00');
    fs.writeFileSync(STATE, '{ "failingSi');
    assert.deepEqual((await is(now)).slice(0, 2), ['unknown', 'Not known']);
    assert.match((await is(now))[3], /^Not known\. The file with the last automatic archive could not be read, so it is not known how that one went\. The next automatic archive writes the file again\./);
    await look(sgt(18, '18:05'));
    assert.deepEqual(await is(sgt(18, '18:10')), WAITS, 'as it says');
    fs.rmSync(STATE);
    db.goAway();
    assert.deepEqual(await is(now), ['unknown', 'Not known', 'it could not be read', 'Not known. The database did not answer.']);
    assert.equal((await asked('viewer', now)).text, 'Tell a System Admin. Whether old visitor records are archived is not known.');
    for (const [code, words] of [['ER_NO_SUCH_TABLE', 'A table of the archive is missing in the database. Run npm run db:migrate on the kiosk PC.'], ['ER_PARSE_ERROR', 'The database could not be read.']]) {
        db.comeBack();
        db.before = () => { throw errorOf(code); };
        assert.equal((await is(now))[3], `Not known. ${words}`);
        db.before = () => null;
    }
    db.goAway();
    // what is known stays known: it failed before the database went away
    fs.writeFileSync(STATE, JSON.stringify({ failingSince: sgt(18, '09:00').toISOString(), lastAutomaticResult: { at: sgt(18, '09:00').toISOString(), status: 'failed', runId: null, error: 'x' } }));
    assert.equal((await is(now))[0], 'failed');
    db.comeBack();
    fs.rmSync(STATE);
    fs.writeFileSync(SETTINGS, '{ "automatic": ');
    const [state, , , text] = await is(now);
    assert.deepEqual([state, text], ['unknown', 'Not known. The archive settings file could not be read, so nothing is archived. Check the settings on the Visitor Data Archive page and save them, then try again.']);
    // an answer that does not come holds the other alerts up for 3 seconds at most, and an error stops none of them
    const slow = await status.note(true, { ask: () => new Promise(() => {}), ms: 20 }), broken = await status.note(true, { ask: async () => { throw new Error('x'); } });
    assert.deepEqual([slow.title, broken.title], Array(2).fill('The visitor data archive could not be checked'));
});

test('a folder that failed its last test and can be repaired since: the next archive may not start, and after one that worked nothing is said', async () => {
    fresh();
    const saved = require('../../backend/features/archive/visitorSettings').read().folder, now = sgt(18, '12:00');
    folderTest.note({ folder: saved, error: errorOf('ENOSPC') });
    const { state, text } = await status.read(now, folderTest.savedReport());
    assert.deepEqual([state, text], ['blocked', 'The archive folder has a problem, so the next archive may not start.']);
    assert.deepEqual((await asked('viewer', now)).text, 'Tell a System Admin. Not ready, the archive folder has a problem. Old visitor records stay in the database until it works.');
    await look(sgt(18, '18:05'));
    assert.deepEqual([await is(sgt(18, '18:10')), await asked('viewer', sgt(18, '18:10'))], [WAITS, null]);
});

test('while the clock of the PC is not sure nothing is overdue, and a failure from a clock that was ahead is none', async (t) => {
    fresh();
    t.mock.method(clockCheck, 'waitMs', () => 60 * 60 * 1000);
    for (const time of ['18:05', '18:20', '18:35', '18:50']) await look(sgt(18, time));
    const { state, waitsForClock } = await status.read(new Date());
    assert.deepEqual([state, waitsForClock], ['waiting', true]);
    clockCheck.waitMs.mock.restore();
    fs.writeFileSync(STATE, JSON.stringify({ failingSince: '2040-01-01T00:00:00.000Z' }));
    assert.deepEqual(await is(sgt(18, '12:00')), WAITS);
});
// <Jun Kai end>
