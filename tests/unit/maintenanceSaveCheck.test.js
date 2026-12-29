// Owner: Role 3, Jun Kai.
// Unit tests for step 4 of the visitor path check (backend/features/maintenance/saveCheck.js): a test sign off saved
// through a fake save inside a fake transaction, and the real settings rules for the sign off it builds.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSaveCheck, buildSignOff, pickPreset, EVERY_MS, PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck');
const { validateFeedbackSubmission } = require('../../backend/features/feedback/validationRules');
const { detectPledgeSentimentRule } = require('../../backend/features/feedback/pledgeSentiment');
const DEFAULTS = require('../../backend/config/defaults/parametersConfig.json');

const START = Date.parse('2026-12-14T06:00:00.000Z');
const QUESTIONS = [{ id: 1, question_type: 'rating' }, { id: 2, question_type: 'text' }, { id: 3, question_type: 'choice' }];
const CONFIG = {
    contentSettings: { pledgePresets: [{ id: 'p1', text: 'I will recycle more', topic: 'Waste' }], allowMultiplePledges: true },
    validationRules: {},
    featureFlags: {}
};

// a database with a users table: a save inside a transaction only lands in it on commit. commitAnyway: a broken
// transaction that commits even when it is told to roll back
function fakes({ saveError = null, questionsError = null, deleteError = null, commitAnyway = false, valid = true, photoFolders, photoMs, featureFlags = {}, failedAt } = {}) {
    let clock = START;
    const users = [];
    const calls = { save: 0, deletes: 0, validate: 0 };
    const logs = [];
    const save = (tx, userData, device, theme, retention, vip, callback) => {
        calls.save++;
        assert.equal(device, 'save-check');
        assert.equal(retention, 'longterm');
        assert.equal(vip, false);
        if (saveError) return callback(saveError);
        tx.pending.push({ id: users.length + 1, name: userData.name });
        callback(null);
    };
    const withTransaction = (work, done) => {
        const tx = { pending: [] };
        work(tx, (err) => {
            if (!err || commitAnyway) users.push(...tx.pending);
            done(commitAnyway ? null : err);
        });
    };
    const pool = {
        query(sql, values, callback) {
            if (/FROM questions/.test(sql)) return questionsError ? callback(questionsError) : callback(null, QUESTIONS);
            if (/^SELECT id FROM users/.test(sql)) return callback(null, users.filter((u) => u.name === values[0]).map((u) => ({ id: u.id })));
            if (/^DELETE FROM users/.test(sql)) {
                if (deleteError) return callback(deleteError);
                calls.deletes++;
                for (const id of values[0]) users.splice(users.findIndex((u) => u.id === id), 1);
            }
            return callback(null, []);
        }
    };
    const validate = () => {
        calls.validate++;
        return valid ? { valid: true, errors: [] } : { valid: false, errors: [{ field: 'name', message: 'Name is required' }] };
    };
    const check = createSaveCheck({
        save, withTransaction, pool, validate, photoFolders, photoMs, failedAt,
        readConfig: () => ({ ...CONFIG, featureFlags }),
        score: () => ({ sentiment: 'positive', confidence: 0.9 }),
        now: () => clock,
        log: (line) => logs.push(line),
        makeNonce: () => 'abc123'
    });
    return { check, users, calls, logs, tick: (ms) => { clock += ms; } };
}

test('a pass saves through the real save signature, keeps nothing, and is used again on the timer for an hour', async () => {
    const { check, users, calls, logs, tick } = fakes();
    const first = await check.run({ trigger: 'timer' });
    assert.equal(first.state, 'ok');
    assert.equal(first.summary, 'A test sign off was saved and undone');
    // testedAt: when the test save started, so a reused pass still tells it (impact.js)
    assert.deepEqual(first.detail, { preset: 'p1', answers: 3, testedAt: new Date(START).toISOString() });
    assert.ok(Number.isFinite(first.ms));
    assert.equal(users.length, 0, 'the rollback keeps nothing');
    assert.equal(logs.length, 1);
    tick(EVERY_MS - 1000);
    const reused = await check.run({ trigger: 'timer' });
    assert.equal(calls.save, 1, 'the timer does not save again within the hour');
    assert.equal(reused.state, 'ok');
    assert.equal(reused.ms, null);
    assert.equal(reused.summary, 'A test sign off was saved and undone at 2:00 pm');
    assert.equal(reused.detail.reused, true);
    assert.equal(reused.detail.testedAt, new Date(START).toISOString(), 'a reused pass keeps the time its test save ran');
    tick(2000);
    await check.run({ trigger: 'timer' });
    assert.equal(calls.save, 2, 'after an hour the timer saves again');
    // the database answers again after an outage: a pass from before it proves nothing now
    tick(1000);
    assert.notEqual((await check.run({ trigger: 'database' })).detail.reused, true);
    assert.equal(calls.save, 3);
});

// two folders below a temp folder, not made yet, and a file where the second one should be when blocked is set
function photoFolders(t, { blocked = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-check-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const folders = ['photos', 'processed'].map((name) => path.join(root, name));
    if (blocked) fs.writeFileSync(folders[1], 'a file stands here');
    return folders;
}

test('the photo folders are tried on every check: made when they are missing, and nothing stays in them', async (t) => {
    const folders = photoFolders(t);
    const { check, calls } = fakes({ photoFolders: folders });
    const passed = await check.run({ trigger: 'timer' });
    assert.deepEqual([passed.state, passed.detail.photo], ['ok', undefined]);
    assert.deepEqual(folders.map((folder) => fs.readdirSync(folder)), [[], []]);
    // the save is not tried again within the hour, and the folders are
    fs.rmSync(folders[0], { recursive: true });
    fs.writeFileSync(folders[0], 'a file stands here');
    const failed = await check.run({ trigger: 'timer' });
    assert.equal(calls.save, 1);
    assert.deepEqual([failed.state, failed.summary, failed.detail.photo, failed.detail.reused], ['warn', PHOTO_FAILED, 'EEXIST', true]);
    assert.equal(failed.detail.testedAt, new Date(START).toISOString(), 'the sign off itself was saved, and the check still tells when');
    fs.rmSync(folders[0]);
    assert.equal((await check.run({ trigger: 'timer' })).state, 'ok', 'it is good again with the next check');
});

test('one bad folder is enough, and without a camera and an upload nobody needs them', async (t) => {
    const folders = photoFolders(t, { blocked: true });
    for (const [featureFlags, state] of [[{}, 'warn'], [{ cameraCaptureEnabled: false }, 'warn'], [{ photoUploadEnabled: false }, 'warn'], [{ cameraCaptureEnabled: false, photoUploadEnabled: false }, 'ok']]) {
        assert.equal((await fakes({ photoFolders: folders, featureFlags }).check.run()).state, state, JSON.stringify(featureFlags));
    }
});

test('a disk that takes a few bytes and has no room for a picture is a full disk', async (t) => {
    const folders = photoFolders(t), MB = 1024 * 1024;
    let free = 0;
    t.mock.method(fs.promises, 'statfs', async () => ({ bavail: free / 4096, bsize: 4096 }));
    for (const [room, state] of [[50 * MB - 4096, 'warn'], [50 * MB, 'ok']]) {
        free = room;
        const answer = await fakes({ photoFolders: folders }).check.run();
        assert.deepEqual([answer.state, answer.detail.photo], [state, state === 'warn' ? 'the disk is full' : undefined]);
        assert.deepEqual(fs.readdirSync(folders[0]), [], 'the test file is gone in both cases');
    }
});

test('a test file that another program holds is no fault, and a sign off that fails is told first', async (t) => {
    const folders = photoFolders(t);
    t.mock.method(fs.promises, 'rm', async () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); });
    for (let i = 0; i < 2; i++) assert.equal((await fakes({ photoFolders: folders }).check.run()).state, 'ok');
    assert.deepEqual(folders.map((folder) => fs.readdirSync(folder).length), [1, 1], 'the second check wrote over the file of the first');
    const both = await fakes({ photoFolders: photoFolders(t, { blocked: true }), saveError: Object.assign(new Error('x'), { code: 'ER_DISK_FULL' }) }).check.run();
    assert.deepEqual([both.state, both.summary], ['down', 'A sign off could not be saved: ER_DISK_FULL']);
});

test('a disk that hangs is a photo fault, never a sign off that is down, and its writes do not pile up', async (t) => {
    let writes = 0, goOn = null;
    // the first write waits until the disk goes on, every later one is answered at once
    t.mock.method(fs.promises, 'writeFile', () => { writes += 1; return writes === 1 ? new Promise((resolve) => { goOn = resolve; }) : Promise.resolve(); });
    const { check, calls } = fakes({ photoFolders: photoFolders(t).slice(0, 1), photoMs: 300 });
    for (let i = 1; i <= 3; i++) {
        const answer = await check.run({ trigger: 'button' });
        assert.deepEqual([answer.state, answer.summary, answer.detail.photo, calls.save, writes < 2], ['warn', PHOTO_FAILED, 'no answer in 0.3 s', i, true]);
    }
    for (let i = 0; i < 400 && !goOn; i++) await new Promise((resolve) => { setTimeout(resolve, 25); }); // its folder can still be on the way
    assert.equal(writes, 1);
    goOn();
    // the folder is a real one, so on a busy PC a check can still say that it got no answer. It is asked again, never timed
    let next = null;
    for (let i = 0; i < 20 && !(writes > 1 && next.state === 'ok'); i++) next = await check.run({ trigger: 'button' });
    assert.deepEqual([next.state, writes > 1], ['ok', true], 'a new write starts once the old one is over');
});

test('Check now always saves again', async () => {
    const { check, calls } = fakes();
    await check.run({ trigger: 'timer' });
    await check.run({ trigger: 'button' });
    await check.run({ trigger: 'button' });
    assert.equal(calls.save, 3);
});

test('after the clock was set back a pass is never used again: its age is not known', async () => {
    const { check, calls, tick } = fakes();
    await check.run({ trigger: 'timer' });
    tick(-24 * 3600000);
    const back = await check.run({ trigger: 'timer' });
    assert.equal(calls.save, 2);
    assert.notEqual(back.detail.reused, true);
    tick(60000);
    assert.equal((await check.run({ trigger: 'timer' })).detail.reused, true, 'the pass from after the change is');
});

test('the check after a kiosk fix always saves again, so an older pass never counts for it', async () => {
    const { check, calls } = fakes();
    await check.run({ trigger: 'timer' });
    const after = await check.run({ trigger: 'fix' });
    assert.equal(calls.save, 2);
    assert.equal(after.state, 'ok');
    assert.notEqual((after.detail || {}).reused, true);
});

test('a save that fails is down and is tried again on the next run', async () => {
    const { check, calls } = fakes({ saveError: Object.assign(new Error('Table is full'), { code: 'ER_RECORD_FILE_FULL' }) });
    const r = await check.run({ trigger: 'timer' });
    assert.equal(r.state, 'down');
    assert.equal(r.summary, 'A sign off could not be saved: ER_RECORD_FILE_FULL');
    await check.run({ trigger: 'timer' });
    assert.equal(calls.save, 2, 'a failure is never reused');
});

test('questions that cannot be read are down, and the save is not tried', async () => {
    const { check, calls } = fakes({ questionsError: Object.assign(new Error('gone'), { code: 'ECONNREFUSED' }) });
    const r = await check.run({ trigger: 'timer' });
    assert.equal(r.state, 'down');
    assert.match(r.summary, /ECONNREFUSED/);
    assert.equal(calls.save, 0);
});

test('settings that turn the sign off down are a warning, and nothing is saved', async () => {
    const { check, calls } = fakes({ valid: false });
    const r = await check.run({ trigger: 'timer' });
    assert.equal(r.state, 'warn');
    assert.equal(r.summary, 'The settings turn down a sign off: Name is required');
    assert.deepEqual(r.detail, { field: 'name' });
    assert.equal(calls.save, 0);
});

test('a broken rollback that keeps the sign off is caught, and the row is deleted again', async () => {
    const { check, users, calls, logs } = fakes({ commitAnyway: true });
    const r = await check.run({ trigger: 'timer' });
    assert.equal(r.state, 'warn', 'the save itself worked, so visitors can still sign off');
    assert.equal(r.summary, 'The test sign off was not undone, so it was deleted again');
    assert.equal(calls.deletes, 1);
    assert.equal(users.length, 0, 'the kept test sign off is gone again');
    assert.equal(logs.length, 0, 'no pass is logged');
});

test('a left over row that cannot be deleted is a warning that says so', async () => {
    const { check } = fakes({ commitAnyway: true, deleteError: new Error('lock wait timeout') });
    const r = await check.run({ trigger: 'timer' });
    assert.equal(r.state, 'warn');
    assert.equal(r.summary, 'Could not make sure the test sign off was undone: lock wait timeout');
});

test('a save that never answers makes the next run say so instead of starting a second save', async () => {
    let calls = 0;
    const check = createSaveCheck({
        save: () => { calls++; },
        withTransaction: (work, done) => work({}, done),
        pool: { query: (sql, values, callback) => callback(null, /FROM questions/.test(sql) ? QUESTIONS : []) },
        readConfig: () => CONFIG,
        validate: () => ({ valid: true, errors: [] }),
        score: () => ({ sentiment: 'positive', confidence: 0.9 }),
        log: () => {}
    });
    check.run({ trigger: 'timer' });
    await new Promise((resolve) => setImmediate(resolve));
    const second = await check.run({ trigger: 'button' });
    assert.equal(second.state, 'down');
    assert.equal(second.summary, 'The last save check has still not finished');
    assert.equal(calls, 1);
});

test('the pledge is the one the word rules score most surely, so the save never asks the online AI', () => {
    const scores = { a: { sentiment: 'negative', confidence: 0.95 }, b: { sentiment: 'positive', confidence: 0.8 }, c: { sentiment: 'positive', confidence: 0.6 } };
    const presets = [{ id: 'c', text: 'c', topic: 'T' }, { id: 'a', text: 'a', topic: 'T' }, { id: 'b', text: 'b', topic: 'T' }, { id: 'x', text: '', topic: 'T' }];
    assert.equal(pickPreset(presets, (t) => scores[t]).id, 'b');
    assert.equal(pickPreset([], () => ({})), null);
    assert.deepEqual(buildSignOff({ config: { contentSettings: { pledgePresets: [] } }, questions: [], nonce: 'n', score: () => ({}) }), { error: 'The settings list no pledge to sign off with' });
});

test('the sign off built from the shipped settings passes the real settings rules, with one pledge or several', () => {
    const content = DEFAULTS.contentSettings;
    for (const multi of [false, true]) {
        const built = buildSignOff({ config: DEFAULTS, questions: QUESTIONS, nonce: 'abc123', score: detectPledgeSentimentRule });
        assert.ok(built.payload, built.error);
        const u = built.payload.userData;
        assert.equal(u.email, 'save-check-abc123@kiosk.invalid');
        assert.deepEqual(u.answers, { 1: '5', 2: 'Save check', 3: 'Save check' });
        const preset = content.pledgePresets.find((p) => p.id === built.preset);
        assert.ok(detectPledgeSentimentRule(preset.text).confidence >= 0.75, 'the rules alone are sure of the pledge');
        const verdict = validateFeedbackSubmission(built.payload, DEFAULTS.validationRules, DEFAULTS.featureFlags, content.pledgePresets, multi);
        assert.deepEqual(verdict.errors, [], `allowMultiplePledges ${multi}`);
        assert.equal(verdict.valid, true);
    }
});

// the whole chain after a kiosk fix: the real path check runner and the real save step, after a timer pass an hour old at most
test('after a kiosk fix, the real runner saves a new test sign off and the fix reaches level 4', async () => {
    const { createRunner } = require('../../backend/features/maintenance/runner');
    const verifyFix = require('../../backend/features/aiops/verifyFix');
    const { check, calls } = fakes();
    let t = START;
    const ok = (summary) => async () => ({ state: 'ok', ms: 5, summary, detail: null });
    const runner = createRunner({
        now: () => t,
        steps: { start: ok('The start screen loads'), db: ok('Saved and read back a test row'), questions: ok('8 questions load'), save: (args) => check.run(args), mail: ok('Mail works') }
    });
    const timerRun = await runner.runNow({ trigger: 'timer' });
    assert.equal(timerRun.state, 'ok');
    assert.equal(calls.save, 1);
    const wallOk = { steps: { status: { state: 'ok' }, page: { state: 'ok' }, settings: { state: 'ok' }, leaves: { state: 'ok' }, tree: { state: 'ok' } } };
    const v = verifyFix.createVerifier({
        probe: async () => wallOk, wait: async (ms) => { t += ms; }, now: () => t,
        pathCheck: () => runner.runNow({ trigger: 'fix' })
    });
    const outcome = await v.after(true);
    assert.equal(calls.save, 2, 'the fix check saved a new test sign off instead of using the timer pass');
    assert.equal(runner.lastRun().trigger, 'fix');
    assert.equal(outcome.path.ok, true, outcome.path.reason);
    assert.equal(outcome.level, 4);
});
test('a pass from before a real sign off that was not saved is not used again', async () => {
    let failed = null;
    const { check, calls, tick } = fakes({ failedAt: async () => { if (failed === 'broken') throw new Error('no answer'); return failed; } });
    assert.equal((await check.run({ trigger: 'timer' })).state, 'ok');
    const again = async () => { tick(5 * 60 * 1000); const r = await check.run({ trigger: 'timer' }); return [r.state, calls.save, !!r.detail.reused]; };
    assert.deepEqual(await again(), ['ok', 1, true]);
    failed = START - 1000;
    assert.deepEqual(await again(), ['ok', 1, true], 'the pass is newer than that failure');
    failed = 'broken';
    assert.deepEqual(await again(), ['ok', 1, true], 'not known is no reason for a new test');
    failed = START + 12 * 60 * 1000;
    assert.deepEqual(await again(), ['ok', 2, false], 'a new test, although the pass is only 20 minutes old');
    assert.deepEqual(await again(), ['ok', 2, true], 'one new test for one failure');
    failed = START + 20 * 60 * 1000;
    assert.deepEqual(await again(), ['ok', 3, false], 'one that failed in the very moment of the pass counts as after it');
});
// <Jun Kai end>
