// Owner: Role 3, Jun Kai.
// Visitor Data Archive timer, started by backend/server.js only: finishes interrupted runs at boot, then every 15 minutes deletes expired archive files and starts the automatic archive when it is due.
// <Jun Kai start>
const settingsStore = require('./visitorSettings');
const schedule = require('./visitorSchedule');
const runner = require('./visitorRunner');
const folderTest = require('./folderTest');
const automaticState = require('./automaticState');
const saveGate = require('./saveGate');
const cacheStore = require('../analysis/cacheStore');
const { comesBack } = require('../../core/dbErrors');
const clockCheck = require('../../core/clockCheck');

const FIRST_TICK_MS = 2 * 60 * 1000;
const TICK_MS = 15 * 60 * 1000;
const state = { started: false, ticking: false };

// Due but not started, because the database is away or another server archives: no failed attempt, the next tick tries again
function notStarted(now, error) {
    const { settings, problem } = settingsStore.forRun();
    const saved = runner.readAutomationState();
    if (problem || runner.isBusy() || !schedule.isDue(settings.automatic, saved, now)) return;
    const at = now.toISOString();
    runner.writeAutomationState({ ...saved, failingSince: saved.failingSince || at, lastAutomaticResult: { at, status: 'failed', runId: null, error: comesBack(error) ? 'The database did not answer.' : error.message } });
}

async function automaticArchive(settings, now) {
    const auto = settings.automatic;
    if (!auto.enabled || runner.isBusy()) return;
    const saved = runner.readAutomationState();
    const { unseen } = schedule.countsFrom(auto, saved, now);
    if (unseen) runner.writeAutomationState({ ...saved, countFrom: unseen });
    if (!schedule.isDue(auto, saved, now)) return;
    // a failure that an archive by hand has ended is not the beginning of the next one
    if (await automaticState.doneByHand(settings, saved, now)) runner.writeAutomationState({ ...runner.readAutomationState(), failingSince: null });
    const key = schedule.periodKey(auto, saved, now);
    const at = now.toISOString();
    const criteria = runner.criteriaFromSettings(settings, now);
    if (!criteria.types.length) return;
    // validate() refuses this; a hand-edited settings file could still hold it (each run would save the same records)
    if (!settings.deleteAfterArchive) {
        const next = schedule.afterFailure(saved, key, now);
        runner.writeAutomationState({ ...next, lastAutomaticResult: { at, status: 'failed', runId: null, error: settingsStore.EXPORT_ONLY_AUTOMATIC } });
        return;
    }
    try {
        const { counts } = await runner.preview(criteria);
        if (!counts.feedback && !counts.lostFound && !counts.visitors) {
            runner.writeAutomationState({ ...saved, lastAutomaticAt: at, lastAutomaticResult: { at, status: 'nothing-due' }, failures: null, failingSince: null });
            return;
        }
        await runner.startRun({
            trigger: 'automatic',
            criteria,
            deleteAfter: settings.deleteAfterArchive,
            folder: settings.folder,
            onFinish: ({ runId, status, error }) => {
                // 'saved' means the records are still there (the delete failed or they changed): try again later
                const ok = status === 'done';
                const current = runner.readAutomationState();
                const next = ok ? { ...current, lastAutomaticAt: at, failures: null, failingSince: null } : schedule.afterFailure(current, key, new Date());
                runner.writeAutomationState({ ...next, lastAutomaticResult: { at, status, runId, error: error || null } });
            }
        });
    } catch (error) {
        if (error.status === 409 || comesBack(error)) return notStarted(now, error);
        const next = schedule.afterFailure(runner.readAutomationState(), key, now);
        runner.writeAutomationState({ ...next, lastAutomaticResult: { at, status: 'failed', runId: null, error: error.message } });
        console.log(`Automatic visitor archive did not start: ${error.message}`);
    }
}

// an archive that is due at several looks in a row did not begin: automaticState.js says that it is overdue
function noteLook(now) {
    try { automaticState.looked((!runner.isBusy() || runner.stuck()) && schedule.isDue(settingsStore.read().automatic, runner.readAutomationState(), now)); } catch (error) { console.debug(`Visitor archive: ${error.message}`); }
}

// "Needs you" says before the next archive that it cannot start. Once a day, so that the drive can sleep, and at every look while the folder has a problem
async function lookAtFolder() {
    const seen = folderTest.lastSeen();
    if (!seen || seen.problem || Date.now() - seen.at > 24 * 60 * 60 * 1000) await folderTest.savedReport();
}

async function tick(now = new Date()) {
    noteLook(now);
    if (state.ticking) return;
    state.ticking = true;
    const clockSure = !clockCheck.waitMs(); // asked with now: the recovery can take minutes, and the clock can be put right meanwhile
    state.held = !clockSure;
    try {
        await runner.ensureRecovered(); // tried again here when the database was not reachable at boot
        await cacheStore.dropOrphans().catch((error) => console.debug(`Feedback analysis cache: the words of deleted records are looked for again later (${error.message})`));
        // nothing is deleted or archived by settings that nobody saved: the next tick reads the file again
        const { settings, problem } = settingsStore.forRun();
        if (problem || !clockSure) return;
        try {
            await runner.expireFiles(settings.keepFiles, now);
        } catch (error) {
            console.debug(`Visitor archive: file expiry skipped (${error.message})`);
        }
        if (!settings.automatic.enabled) return;
        const latest = settingsStore.forRun(); // read again: staff may have switched it off while the timer waited for a drive
        if (!latest.problem) await automaticArchive(latest.settings, now);
        lookAtFolder().catch((error) => console.debug(`Visitor archive: the folder was not looked at (${error.message})`)); // nobody waits for its drive
    } catch (error) {
        console.debug(`Visitor archive: tick failed (${error.message})`);
        notStarted(now, error);
    } finally {
        state.ticking = false;
    }
}

function start() {
    if (state.started) return;
    state.started = true;
    saveGate.clearStaleDeletes(); // a delete step cut off by a stop would otherwise make kiosk saves wait
    runner.ensureRecovered()
        .catch((error) => {
            if (error.code === 'ER_NO_SUCH_TABLE') console.warn('Visitor Data Archive: table visitor_archives is missing, run npm run db:migrate');
            else console.debug(`Visitor archive: recovery skipped (${error.message})`);
        })
        .finally(() => {
            const first = setTimeout(() => {
                tick().catch(() => {});
                setInterval(() => tick().catch(() => {}), TICK_MS).unref();
                setInterval(() => state.held && tick().catch(() => {}), 60 * 1000).unref(); // it runs right after the wait for the clock
            }, FIRST_TICK_MS);
            first.unref();
        });
}

module.exports = { start, tick };
// <Jun Kai end>
