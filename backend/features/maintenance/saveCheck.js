// <Jun Kai start> Step 4 of the visitor path check: save a test sign off through the same save code a tablet's sign off
// goes through (saveFeedbackToDatabase in feedback/routes.js), inside a transaction that is always rolled back. Nothing
// is kept, and no email, wall leaf or trace comes from it, because those start in the route after the save. It proves
// that the live settings accept a sign off and that every insert of the save works. It does not prove the route itself,
// the commit, the wall or the email. The test sign off has no photo, so the two photo folders are tried on their own.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { clock } = require('../../core/clock');

// a rolled back insert still uses up its id, so a passed check is used again for an hour; a failed one is tried each run,
// and so is a pass from before the newest real sign off that was not saved (realSaves.js)
const EVERY_MS = 60 * 60 * 1000;
// the save decrypts every visitor's email to find a returning visitor, so it gets longer than the other steps
const GUARD_MS = 15 * 1000;
const DEVICE = 'save-check';

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const elapsed = (start) => Math.round(Number(process.hrtime.bigint() - start) / 1e6);
const result = (state, ms, summary, detail = null) => ({ state, ms, summary, detail });
const reason = (error) => String((error && (error.code || error.message)) || 'unknown error').slice(0, 120);

// the save went through and was committed instead of rolled back: the save works, the check did not undo it
const KEPT = new Error('the test sign off was kept instead of undone');

// the error that rolls the test save back; any other error is a real failure of the save
class Undo extends Error {
    constructor() {
        super('save check undone');
        this.undo = true;
    }
}

function query(pool, sql, values) {
    return new Promise((resolve, reject) => pool.query(sql, values, (err, rows) => (err ? reject(err) : resolve(rows))));
}

// the pledge the word rules score most surely, so the save never has to ask the online AI; a positive one before a negative one
function pickPreset(presets, score) {
    let best = null;
    for (const p of Array.isArray(presets) ? presets : []) {
        if (!p || !p.id || !text(p.text) || !text(p.topic)) continue;
        const r = score(p.text) || {};
        const confidence = Number(r.confidence) || 0;
        const rank = (confidence >= 0.75 ? 2 : 0) + (r.sentiment === 'positive' ? 1 : 0) + confidence;
        if (!best || rank > best.rank) best = { preset: p, rank };
    }
    return best ? best.preset : null;
}

// A sign off with a photo first writes two pictures, so both folders have to take a file, and there has to be room for more
const PHOTO_FAILED = 'A photo could not be saved';
const PHOTO_ROOM = 50 * 1024 * 1024;
const PHOTO_MS = 5000;
async function photoProblem(folders) {
    for (const folder of folders) {
        const file = path.join(folder, '.photo-check.tmp'); // always the same name: one that cannot be deleted never becomes many
        try {
            await fs.promises.mkdir(folder, { recursive: true }); // as the sign off does
            await fs.promises.writeFile(file, 'ok', { flush: true });
            const disk = await fs.promises.statfs(folder); // a file this small finds room on a full disk too
            if (disk.bavail * disk.bsize < PHOTO_ROOM) return 'the disk is full';
        } catch (error) {
            return reason(error);
        } finally {
            await fs.promises.rm(file, { force: true }).catch(() => {}); // a virus scanner holds it: the next check writes over it
        }
    }
    return null;
}

// a sign off the way a tablet sends it, built from the live settings: a listed pledge with its topic, no photo, and an
// answer for every active question
function buildSignOff({ config, questions, nonce, score }) {
    const content = (config && config.contentSettings) || {};
    const preset = pickPreset(content.pledgePresets, score);
    if (!preset) return { error: 'The settings list no pledge to sign off with' };
    const answers = {};
    for (const q of Array.isArray(questions) ? questions : []) answers[q.id] = q.question_type === 'rating' ? '5' : 'Save check';
    const userData = {
        name: `Save check ${nonce}`,
        email: `save-check-${nonce}@kiosk.invalid`,
        pledge: text(preset.text),
        pledgePresetIds: [preset.id],
        pledgeTopics: [text(preset.topic)],
        pledgeTopic: text(preset.topic),
        photoSkipped: true,
        answers
    };
    return { payload: { userData, retention: 'longterm' }, preset: preset.id };
}

// save(tx, userData, device, theme, retention, vipTablet, callback) is the real save; the tests hand in fakes
function createSaveCheck({ save, withTransaction, pool, readConfig, validate, score, photoFolders = [], failedAt = async () => null, photoMs = PHOTO_MS, now = () => Date.now(), everyMs = EVERY_MS, log = console.log, makeNonce = () => crypto.randomBytes(3).toString('hex') }) {
    let last = null;
    let running = null;

    function rollback(userData) {
        return new Promise((resolve) => {
            withTransaction(
                (tx, finish) => save(tx, userData, DEVICE, DEVICE, 'longterm', false, (err) => finish(err || new Undo())),
                (err) => resolve(err && err.undo ? null : (err || KEPT))
            );
        });
    }

    // a test sign off that is still there after the rollback is deleted again, and the step says so
    async function leftOver(name) {
        const rows = await query(pool, 'SELECT id FROM users WHERE name = ?', [name]);
        const ids = (rows || []).map((r) => r.id);
        if (!ids.length) return false;
        await query(pool, 'DELETE fa FROM feedback_answers fa JOIN feedback f ON f.id = fa.feedback_id WHERE f.user_id IN (?)', [ids]);
        await query(pool, 'DELETE FROM feedback WHERE user_id IN (?)', [ids]);
        await query(pool, 'DELETE FROM users WHERE id IN (?)', [ids]);
        return true;
    }

    // not known counts as no: without an answer of the database the step before this one already says so
    const failedSince = (at) => Promise.resolve().then(failedAt).then((t) => Number.isFinite(t) && t >= at, () => false);

    async function check() {
        const start = process.hrtime.bigint();
        let questions;
        try {
            questions = await query(pool, 'SELECT id, question_type FROM questions WHERE is_active = 1', []);
        } catch (error) {
            return result('down', elapsed(start), `The questions could not be read: ${reason(error)}`);
        }
        const config = readConfig() || {};
        const built = buildSignOff({ config, questions, nonce: makeNonce(), score });
        if (built.error) return result('warn', null, built.error);
        const content = config.contentSettings || {};
        const verdict = validate(built.payload, config.validationRules || {}, config.featureFlags || {}, content.pledgePresets || [], content.allowMultiplePledges === true);
        if (!verdict.valid) return result('warn', null, `The settings turn down a sign off: ${verdict.errors[0].message}`, { field: verdict.errors[0].field });

        const failure = await rollback(built.payload.userData);
        const ms = elapsed(start);
        let kept;
        try {
            kept = await leftOver(built.payload.userData.name);
        } catch (error) {
            return result('warn', ms, `Could not make sure the test sign off was undone: ${reason(error)}`);
        }
        if (failure && failure !== KEPT) return result('down', ms, `A sign off could not be saved: ${reason(failure)}`);
        if (kept) return result('warn', ms, 'The test sign off was not undone, so it was deleted again');
        if (failure === KEPT) return result('warn', ms, 'The test sign off was not undone, and it could not be found to delete');
        // the save prints its own "Saved feedback with ID" line just before this one
        log('[maintenance] save check: the sign off saved above was a test and was undone, nothing kept');
        return result('ok', ms, 'A test sign off was saved and undone', { preset: built.preset, answers: questions.length });
    }

    // trigger 'button' (Check now), 'fix' (the check after a kiosk fix, aiops/verifyFix.js) and 'database' (it answers again, or
    // it stopped answering, databaseWatch.js) always save again; the timer uses a pass from the last hour, unless a real sign off was not saved since then
    async function runSave({ trigger } = {}) {
        const age = last ? now() - last.at : -1; // below 0: the clock was set back, so nobody knows how old the pass is
        if (last && last.result.state === 'ok' && !['button', 'fix', 'database'].includes(trigger) && age >= 0 && age < everyMs && !(await failedSince(last.at))) {
            return { ...last.result, ms: null, summary: `${last.result.summary} at ${clock(last.at)}`, detail: { ...last.result.detail, reused: true } };
        }
        if (running) return result('down', null, 'The last save check has still not finished');
        const startedAt = now();
        running = check().catch((error) => result('down', null, `The check itself failed: ${reason(error)}`));
        try {
            let r = await running;
            // when the test save ran, so a later check that reuses this pass still tells its time (impact.js)
            if (r.state === 'ok') r = { ...r, detail: { ...(r.detail || {}), testedAt: new Date(startedAt).toISOString() } };
            last = { at: now(), result: r };
            return r;
        } finally {
            running = null;
        }
    }

    // A disk that hangs answers nothing at all. Its write is given 5 seconds beside the save, so it never uses up the time of
    // the whole step, which would call the sign off down. While one write still hangs no second one is started
    let trying = null;
    async function photos() {
        const flags = (readConfig() || {}).featureFlags || {};
        if (flags.cameraCaptureEnabled === false && flags.photoUploadEnabled === false) return null;
        trying = trying || photoProblem(photoFolders).finally(() => { trying = null; });
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(resolve, photoMs, `no answer in ${photoMs / 1000} s`); });
        return Promise.race([trying, late]).finally(() => clearTimeout(timer));
    }

    // the folders are tried on every check, also when the save uses its pass of the last hour again
    async function run(options) {
        const [saved, problem] = await Promise.all([runSave(options), photos()]);
        const photo = saved.state === 'ok' ? problem : null;
        return photo ? { ...saved, state: 'warn', summary: PHOTO_FAILED, detail: { ...saved.detail, photo } } : saved;
    }

    return { run };
}

module.exports = { createSaveCheck, buildSignOff, pickPreset, EVERY_MS, GUARD_MS, DEVICE, PHOTO_FAILED };
// <Jun Kai end>
