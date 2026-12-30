// Owner: Role 3, Jun Kai. Previous team: Bernissa (schedule and mode files), Yu Kang (kiosk status probe).
// Kiosk server control shared by the admin routes and the automation scheduler: the schedule, mode and
// automation-log files, the kiosk status probe, the start action, the previous team's manual hibernate (the Stop
// button), and the schedule maths.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec, spawn } = require('child_process');
const paths = require('../../core/paths');
const settingsFiles = require('../../core/settingsFile');

// <Jun Kai start>
// While one of these files cannot be read, this server goes on with what it read last. A server that never read it gives
// unknown: true with an empty list of policies, and the mode 'unknown': the kiosk stays open then, and nothing is started,
// recorded or saved over the file, until a person saves the policies or the mode again
const policyFile = settingsFiles.open('kiosk-schedules.json', () => []);
const modeFile = settingsFiles.open('server-control-mode.json', () => []);
const historyFile = settingsFiles.open('server-automation.json', () => []);
// <Jun Kai end>
const MAX_EVENTS = 500; // <Jun Kai/> starts, stops and their causes are kept here too, so the list is longer than 50

const kioskControlConfig = {
    windowsPidFile: path.join(paths.BACKEND, 'kioskServer.pid'),
    kioskScriptPath: path.join(paths.BACKEND, 'kioskServer.js'),
    kioskPort: 3003
};

const localStamp = () => new Date().toLocaleString('sv-SE');
const scheduleListeners = [];

// ---------------------------------------------------------------- schedule + mode files
// <Jun Kai start>
function readSchedulesConfig() {
    const config = policyFile.lastGood();
    if (config) return config;
    const empty = { schedules: [], last_updated: null };
    return policyFile.state() === 'missing' ? empty : { ...empty, unknown: true }; // missing: a new kiosk, it has no policies yet
}

// The list for a change, which writes all of it back. Throws while the policies are not known
function policiesToChange() {
    policyFile.needAll();
    return readSchedulesConfig();
}

// Throws the reason in staff words (error.forStaff) when nothing was saved
function writeSchedulesConfig(config) {
    config.last_updated = localStamp();
    policyFile.save(config);
    for (const listener of scheduleListeners) {
        try { listener(config.schedules); } catch (error) { console.error('⚠️ Schedule listener failed:', error.message); }
    }
}
// <Jun Kai end>

// Called after every schedule save (the scheduler uses it to refresh the Windows wake timer)
function onSchedulesChanged(listener) {
    scheduleListeners.push(listener);
}

// Manual is the safe default: in auto mode the policies run the kiosk
function readModeConfig() {
    // <Jun Kai start>
    const config = modeFile.lastGood();
    if (config) return config;
    return { mode: modeFile.state() === 'missing' ? 'manual' : 'unknown', last_updated: new Date().toISOString(), updated_by: 'system' };
}

// Throws the reason in staff words (error.forStaff) when nothing was saved
function writeModeConfig(config) {
    const before = modeFile.lastGood();
    // when the mode was switched. Close kiosk, Start kiosk and the same mode saved again do not move it (policyChanges.pending)
    config.last_updated = (before && before.mode === config.mode && before.last_updated) || new Date().toISOString();
    modeFile.save(config);
    console.debug(`✅ Mode file updated: ${config.mode}`);
    // <Jun Kai end>
}

// <Jun Kai start>
// Close kiosk (Operating Hours, manual mode) is a mark in the mode file: the kiosk page stays closed until Start kiosk
// clears it (by = null). A restart keeps it and so does a switch of the mode: in automatic mode it only does not count
// (openState.js)
function setKioskClosed(by) {
    modeFile.needAll(); // the mark goes into the file beside the mode, so the mode must be known
    const config = readModeConfig();
    if (by) config.kioskClosed = { by, at: new Date().toISOString() };
    else delete config.kioskClosed;
    writeModeConfig(config);
}

// For the page: what is wrong with the two files, in staff words
const fileNotes = () => {
    readSchedulesConfig();
    readModeConfig();
    return { policies: policyFile.note(), mode: modeFile.note() };
};
// <Jun Kai end>

// ---------------------------------------------------------------- automation log
// <Jun Kai start>
// It is a log, so a damaged one is copied and written new, with every line this server still knows. What cannot be written
// now waits here for the next save
const waiting = { events: [] }; // and lastHibernateKey, once one was set

function readAutomation() {
    const data = historyFile.lastGood() || { events: [], lastHibernateKey: null };
    return { ...data, ...waiting, events: waiting.events.length ? byTime([...data.events, ...waiting.events]).slice(-MAX_EVENTS) : data.events };
}

// false when the lines from before could not be read and this server never knew them. A kiosk that has written none yet has no file
const historyKnown = () => Boolean(historyFile.lastGood()) || historyFile.state() === 'missing';

function saveAutomation() {
    const data = readAutomation();
    if (historyFile.state() === 'damaged' && historyFile.note().builtIn) {
        data.events.unshift({ at: data.events[0] ? data.events[0].at : new Date().toISOString(), type: 'history', dryRun: false,
            detail: 'The older History could not be read. The file with it was kept in the data folder of the kiosk (server-automation.damaged).' });
    }
    try {
        historyFile.save(data);
        waiting.events = [];
        delete waiting.lastHibernateKey;
    } catch (error) { console.error('⚠️ Could not write the automation log:', error.message); }
}

// extra.at: when it happened, for something that is only known later (a stop is written down at the next start);
// extra.cause: a short key the page uses for its label, for example 'power-lost'
function recordEvent(type, detail, dryRun = false, extra = {}) {
    const event = { at: extra.at || new Date().toISOString(), type, detail, dryRun: !!dryRun };
    if (extra.cause) event.cause = extra.cause;
    waiting.events.push(event);
    saveAutomation();
    console.log(`🤖 Automation ${dryRun ? '[dry run] ' : ''}${type}: ${detail}`);
}

// oldest first; lines of the same moment stay in the order they were written
function byTime(events) {
    return events.map((event, index) => ({ event, index, at: new Date(event.at).getTime() || 0 }))
        .sort((a, b) => (a.at - b.at) || (a.index - b.index)).map((item) => item.event);
}
// <Jun Kai end>

function setLastHibernateKey(key) {
    waiting.lastHibernateKey = key; // <Jun Kai/>
    saveAutomation(); // <Jun Kai/>
}

// ---------------------------------------------------------------- kiosk status
function probeKioskHttp(callback) {
    const hostsToTry = ['127.0.0.1', '::1', 'localhost'];

    function tryHost(index) {
        if (index >= hostsToTry.length) {
            callback({ running: false, status: 'unreachable', source: 'http-probe' });
            return;
        }
        const host = hostsToTry[index];
        const formattedHost = host.includes(':') ? `[${host}]` : host;
        let settled = false; // a timeout followed by the 'error' event must not advance twice
        const next = (result) => {
            if (settled) return;
            settled = true;
            if (result) callback(result); else tryHost(index + 1);
        };
        const probe = http.get(`http://${formattedHost}:${kioskControlConfig.kioskPort}/feedback`, (probeRes) => {
            const reachable = probeRes.statusCode >= 200 && probeRes.statusCode < 500;
            probeRes.resume();
            next(reachable ? { running: true, status: `reachable (${host})`, source: 'http-probe' } : null);
        });
        probe.setTimeout(1500, () => { probe.destroy(); next(null); });
        probe.on('error', () => next(null));
    }

    tryHost(0);
}

function resolveKioskStatus(callback) {
    if (process.platform === 'win32') {
        probeKioskHttp(callback);
        return;
    }
    exec('systemctl is-active kiosk.service', (err, stdout) => {
        const status = (stdout || '').trim();
        if (!err && status) {
            callback({ running: status === 'active', status, source: 'systemctl' });
            return;
        }
        probeKioskHttp(callback);
    });
}

// <Jun Kai start>
let lastKioskStatusLogKey = null;
let lastKioskRunning = null;

// The admin page asks every few seconds, so only a change is worth a line. The first answer after a start, and a
// change that only names another address, are request chatter (shown with LOG_LEVEL=debug). The kiosk server
// starting or stopping to answer is a real change and gets one line in plain words.
function logKioskStatusIfNeeded(result) {
    const logKey = `${result.status}|${result.source}`;
    if (logKey === lastKioskStatusLogKey) return;
    lastKioskStatusLogKey = logKey;
    const running = Boolean(result.running);
    const changed = lastKioskRunning !== null && running !== lastKioskRunning;
    lastKioskRunning = running;
    if (!changed) {
        console.debug(`📊 Kiosk service status: ${result.status} (${result.source})`);
        return;
    }
    const port = kioskControlConfig.kioskPort;
    console.log(running ? `📊 The kiosk server (port ${port}) answers again` : `📊 The kiosk server (port ${port}) stopped answering`);
}
// <Jun Kai end>

// ---------------------------------------------------------------- actions
// Starts the kiosk server if it is not reachable. callback({ success, message | error, ... })
// <Jun Kai/> callers use startKiosk below, which lets only one of these run at a time
function startKioskOnce(callback) {
    if (process.platform !== 'win32') {
        exec('sudo systemctl start kiosk.service', (err, stdout, stderr) => {
            if (err) {
                console.error('❌ Failed to start server:', stderr);
                return callback({ success: false, error: 'Failed to start server', platform: 'linux' });
            }
            callback({ success: true, message: 'Server started successfully', platform: 'linux' });
        });
        return;
    }

    resolveKioskStatus((statusInfo) => {
        if (statusInfo.running) {
            return callback({ success: true, message: 'Server is already running', platform: 'windows', source: statusInfo.source });
        }
        noteStartAttempt(); // <Jun Kai/> a start from the Start kiosk button counts for the policies and the incident fix too
        try {
            const child = spawn(process.execPath, [kioskControlConfig.kioskScriptPath], {
                cwd: paths.BACKEND,
                detached: true,
                stdio: 'ignore',
                windowsHide: true
            });
            child.unref();
            fs.writeFileSync(kioskControlConfig.windowsPidFile, String(child.pid));
        } catch (error) {
            console.error('❌ Failed to start Windows kiosk server:', error);
            return callback({ success: false, error: 'Failed to start server on Windows', platform: 'windows' });
        }
        // A cold start loads the AI modules first, so keep checking for up to 30 s
        const verifyStarted = (attempt) => {
            resolveKioskStatus((verifyInfo) => {
                if (verifyInfo.running) {
                    return callback({ success: true, message: 'Server started successfully', platform: 'windows', source: verifyInfo.source });
                }
                if (attempt < 15) return setTimeout(() => verifyStarted(attempt + 1), 2000);
                callback({
                    success: false,
                    error: 'Kiosk server did not become reachable within 30 seconds of the start command',
                    platform: 'windows',
                    status: verifyInfo.status
                });
            });
        };
        setTimeout(() => verifyStarted(1), 1500);
    });
}

// Hibernates the PC. Processes survive hibernation, so nothing needs to be stopped first.
function hibernateNow(reason, { dryRun = false } = {}) {
    recordEvent('hibernate', reason, dryRun);
    if (dryRun) return;
    const batFile = path.join(paths.ROOT, 'hibernate.bat');
    let command;
    if (process.platform === 'win32') command = fs.existsSync(batFile) ? `cmd.exe /c "${batFile}"` : 'shutdown /h';
    else command = 'systemctl hibernate';
    exec(command, (err, stdout, stderr) => {
        if (err) console.error('❌ Hibernate command failed:', err.message);
        if (stderr) console.error('❌ Hibernate command output:', stderr);
    });
}

// <Jun Kai start>
// The schedule maths (which policy decides when) lives in policies.js.
// One record of the last kiosk start attempt, shared by the policies (scheduler.js) and the incident fix (aiops/fixes.js),
// so the two never start the kiosk server twice within the same few minutes
const START_GAP_MS = 5 * 60 * 1000; // at most one automatic kiosk start in this time
// How long ago it was is counted by the running time of this program, so a clock of the PC that is set meanwhile makes that
// neither longer nor shorter. It is told as a time of the clock as it is now, and as 0 when there was none
let startAttempt = null;
const noteStartAttempt = (at = Date.now()) => { startAttempt = performance.now() - (Date.now() - at); };
const lastStartAttempt = () => (startAttempt === null ? 0 : Math.round(Date.now() - (performance.now() - startAttempt)));

// One kiosk start at a time. A cold start takes up to 30 s, and a second call in that time (the Start kiosk button
// pressed twice, or the button and a policy together) would start a second kioskServer.js and overwrite
// kioskServer.pid. A call that comes while a start is still running gets that start's answer instead, with joined: true,
// because it started nothing itself.
function sharedStart(run) {
    let waiters = null;
    return (callback) => {
        if (waiters) { waiters.push(callback); return; }
        waiters = [callback];
        run((result) => {
            const list = waiters;
            waiters = null;
            list.forEach((cb, i) => cb(i ? { ...result, joined: true } : result));
        });
    };
}
const startKiosk = sharedStart(startKioskOnce);

module.exports = {
    kioskControlConfig, fileNotes, policiesToChange,
    readSchedulesConfig, writeSchedulesConfig, onSchedulesChanged, readModeConfig, writeModeConfig, setKioskClosed, // <Jun Kai/> setKioskClosed
    readAutomation, historyKnown, recordEvent, byTime, MAX_EVENTS, setLastHibernateKey,
    resolveKioskStatus, logKioskStatusIfNeeded, startKiosk, hibernateNow, noteStartAttempt, lastStartAttempt, START_GAP_MS, sharedStart
};
// <Jun Kai end>
