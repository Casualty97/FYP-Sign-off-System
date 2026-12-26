// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What startAll.js does when one of its two servers ends, and how it stops them on purpose.
//   The kiosk server ends by itself: the admin server keeps running. Its health check reports the kiosk server as
//     down, and the fix for that incident starts it again. startAll.js only starts it again while it has never answered
//     since startAll.js runs, two times at most: then the start itself, which startAll.js was asked for, did not work.
//   The admin server ends by itself: startAll.js starts it again after a wait, as long as core/starterPolicy.js
//     allows it. When it gives up it stops the kiosk server too and ends with the admin server's exit code.
//   Exit code 0, Ctrl+C, a closed window, a stop request and Restart application are stops on purpose: both stop.
// Every restart is written into the stop note (core/stopNote.js), so the admin server can record it at its next start.
// The clock, the timers, the note and the process lookup come in as options, so the tests pass their own.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const stopNote = require('./stopNote');
const { createPolicy, whyText } = require('./starterPolicy');

const ADMIN = 'backend/server.js';
const KIOSK = 'backend/kioskServer.js';
// Windows gives this exit code (0xC000013A) to a program that a console event closed: Ctrl+C, and also a closed
// window. The kiosk server has no handler for them, so it ends with that code, sometimes before startAll.js gets
// the same event. The code only says the stop was on purpose; the signal that follows says which one it was.
const CONSOLE_EVENT_EXIT = 0xC000013A;
const KIOSK_AGAIN_MS = [3000, 30000]; // the waits before the two more starts of a kiosk server that has never answered
const LOOKUP_MS = 3000; // Windows ends a program a few seconds after its window was closed, so the lookup is short
const STOP_TEXT = { 'ctrl-c': 'with Ctrl+C', 'window-closed': 'by closing the server window', terminated: 'by another program' };

const times = (n) => (n === 1 ? 'once' : `${n} times`);

// Name, start time and command line of one Windows process: callback(error, null when there is no such process, or
// { name, createdAt, commandLine }). One PowerShell call, about one to two seconds.
function lookupProcess(target, callback, { run = execFile, timeoutMs = LOOKUP_MS } = {}) {
    const id = Math.floor(Number(target));
    if (!Number.isInteger(id) || id <= 0) return callback(new Error('not a process id'));
    const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${id}'; if ($p) { $p.Name; $p.CreationDate.ToUniversalTime().ToString('o'); $p.CommandLine }`;
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
        if (error) return callback(error);
        const lines = String(stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length < 2) return callback(null, null);
        callback(null, { name: lines[0], createdAt: lines[1], commandLine: lines.slice(2).join(' ') });
    });
}

// True when the process is a kiosk server of this folder that was running before the stop began
function isKioskServer(found, { root, beforeMs }) {
    if (!found || !/^node(\.exe)?$/i.test(String(found.name || ''))) return false;
    const script = path.join(root, 'backend', 'kioskServer.js').split('/').join('\\').toLowerCase();
    if (!String(found.commandLine || '').split('/').join('\\').toLowerCase().includes(script)) return false;
    const createdMs = Date.parse(found.createdAt);
    return Number.isFinite(createdMs) && createdMs < beforeMs;
}

// root: the folder of startAll.js; restart(scriptName): starts that server again (startAll.js passes its startScript)
function createStarter({
    root, restart, note = stopNote, noteFile = stopNote.FILE, now = Date.now, steady = () => performance.now(), timers = { set: setTimeout, clear: clearTimeout },
    log = console.log, pid = process.pid, platform = process.platform, lookup = lookupProcess, kill = (target) => process.kill(target),
    pidFile = path.join(root, 'backend', 'kioskServer.pid'), policy = createPolicy()
} = {}) {
    const startedAt = now();
    const state = { stopping: false, onPurpose: false, noted: false, timer: null, cancelled: false, kioskRuns: true, kioskAnswered: false, kioskStarts: 0, kioskTimer: null, stopAt: null, lookedUp: false, after: [] };
    policy.started(steady()); // how long the admin server ran is never read from the clock of the PC, which can be set meanwhile

    // one more sentence about what startAll.js did, shown after the reason at the next start
    function addAfter(sentence, extra = {}, fallback = null) {
        state.after.push(sentence);
        note.merge({ ...extra, after: state.after.join(' ') }, { file: noteFile, fallback });
    }

    function cancelRestart() {
        timers.clear(state.kioskTimer);
        state.kioskTimer = null;
        if (state.timer === null) return;
        timers.clear(state.timer);
        state.timer = null;
        state.cancelled = true;
    }

    // The admin page's fix starts the kiosk server on its own, outside this program, and leaves its process id in
    // backend/kioskServer.pid. That file is never deleted, so the id alone proves nothing: the process is only ended
    // when it is a node program that runs this folder's kioskServer.js and was running before the stop began.
    function stopDetached() {
        if (state.lookedUp) return;
        state.lookedUp = true;
        if (platform !== 'win32' || state.kioskRuns) return;
        let target;
        try { target = Number(String(fs.readFileSync(pidFile, 'utf8')).trim()); } catch { return; }
        if (!Number.isInteger(target) || target <= 0 || target === pid) return;
        const beforeMs = state.stopAt;
        const left = `The kiosk server that the admin server had started (process ${target}) could not be checked, so it was left running.`;
        lookup(target, (error, found) => {
            if (error) {
                log(left);
                addAfter(left);
                return;
            }
            if (!isKioskServer(found, { root, beforeMs })) return;
            try {
                kill(target);
                log(`Stopped ${KIOSK} (the one the admin server had started)`);
            } catch {
                log(left);
                addAfter(left);
            }
        });
    }

    // One plain line for a stop on purpose and "Stopped ..." per server, not exit codes. reason: the stop note's
    // reason, or null when the signal with the reason has not come yet. keepDetached: Restart application ends
    // whatever listens on the kiosk port itself.
    function beginStop(reason, { keepDetached = false } = {}) {
        cancelRestart();
        if (!state.noted && typeof reason === 'string') {
            state.noted = true;
            // the note of the server that ended stays: it holds the time and the reason of that end
            if (state.cancelled) addAfter(`The programs were stopped ${STOP_TEXT[reason] || 'on purpose'} before startAll.js started it again.`);
            else note.write(reason, '', { file: noteFile, now: new Date(now()) });
        }
        if (state.stopping) return;
        state.stopping = true;
        state.onPurpose = true;
        state.stopAt = now();
        log('Stopping both servers...');
        if (!keepDetached) stopDetached();
    }

    function stopBoth() {
        cancelRestart();
        state.stopping = true;
        state.stopAt = now();
        stopDetached();
        return false;
    }

    // One of the two servers ended. True when the other one keeps running; false when startAll.js has to stop it.
    function ended(scriptName, code, signal) {
        const how = signal ? `(${signal})` : `(code ${code})`;
        const admin = scriptName === ADMIN;
        const nowMs = now();
        if (code === CONSOLE_EVENT_EXIT) {
            beginStop(null);
        } else if (!state.stopping) {
            // A fresh note of a stop on purpose: the admin server ends itself for Restart application and for a Ctrl+C
            // that reached it first, and Restart application ends whatever listens on the kiosk port.
            const asked = note.onPurpose({ file: noteFile, now: new Date(nowMs), notBefore: startedAt }) ? note.read(noteFile) : null;
            if (asked) beginStop(null, { keepDetached: asked.reason === 'restart-request' });
        }
        if (state.onPurpose) {
            log(`Stopped ${scriptName}`);
            return false;
        }
        if (state.stopping) {
            log(`Process ended: ${scriptName} ${how}`);
            return false;
        }
        if (code === 0) {
            log(`Process ended: ${scriptName} ${how}`);
            note.write('child-exit', `${scriptName} ended ${how}, so startAll.js stopped the other server too.`, { file: noteFile, now: new Date(nowMs) });
            state.noted = true;
            return stopBoth();
        }
        if (!admin) {
            state.kioskRuns = false; // from now on it can be one that the admin server started, until one of its own answers
            if (!state.kioskAnswered && state.kioskStarts < KIOSK_AGAIN_MS.length) {
                const delayMs = KIOSK_AGAIN_MS[state.kioskStarts++];
                log(`Process ended: ${scriptName} ${how}, before it ever answered. Starting it again in ${delayMs / 1000} seconds.`);
                state.kioskTimer = timers.set(() => {
                    state.kioskTimer = null;
                    if (state.stopping) return;
                    log(`Starting ${scriptName} again.`);
                    // Windows can refuse to make a process at all. That counts like a server that ended at once
                    try { restart(scriptName); } catch (error) { ended(scriptName, error.code || 1, null); }
                }, delayMs);
                return true;
            }
            log(`Process ended: ${scriptName} ${how}. The admin server keeps running. Its health check reports the kiosk server as down, and the fix for that incident starts it again.`);
            return true;
        }

        // a restart that is still in the note was never recorded: the server that was started ended before it could
        const old = note.read(noteFile);
        const carried = old && old.restart && old.restart.pid === pid ? old.restart : null;
        const first = carried
            ? { endedAt: carried.endedAt, code: carried.code, signal: carried.signal, attempts: Number(carried.attempts) || 0 }
            : { endedAt: new Date(nowMs).toISOString(), code, signal: signal || null, attempts: 0 };
        const fallback = { at: first.endedAt, reason: 'child-exit', detail: `${scriptName} ended ${how}.` };
        // the admin server's own note wins when it left one: it knows its error
        if (!carried) note.write('child-exit', fallback.detail, { file: noteFile, now: new Date(nowMs) });

        const decision = policy.ended(steady());
        if (!decision.restart) {
            const why = whyText(decision.why);
            log(`Process ended: ${scriptName} ${how}. It is not started again, because ${why}. Stopping the kiosk server too.`);
            addAfter(`startAll.js ${first.attempts ? `started it again ${times(first.attempts)}, then ` : ''}stopped both servers, because ${why}.`, { restart: null }, fallback);
            state.noted = true;
            return stopBoth();
        }
        log(`Process ended: ${scriptName} ${how}. Starting it again in ${Math.round(decision.delayMs / 1000)} seconds.`);
        state.timer = timers.set(() => {
            state.timer = null;
            if (state.stopping) return;
            const at = now();
            policy.started(steady());
            // written at the start itself, with this program's id: the admin server only believes a note of its own parent
            const info = { pid, endedAt: first.endedAt, code: first.code, signal: first.signal, attempts: first.attempts + 1, at: new Date(at).toISOString() };
            note.merge({ restart: info }, { file: noteFile, fallback });
            log(`Starting ${scriptName} again.`);
            restart(scriptName);
        }, decision.delayMs);
        return true;
    }

    // a server says that its port is open (startAll.js hands the message on)
    const answered = (scriptName) => { if (scriptName === KIOSK) state.kioskAnswered = state.kioskRuns = true; };

    return { beginStop, ended, answered, onPurpose: () => state.onPurpose, stopping: () => state.stopping, waiting: () => state.timer !== null };
}

module.exports = { createStarter, lookupProcess, isKioskServer, ADMIN, KIOSK, CONSOLE_EVENT_EXIT, LOOKUP_MS };
// <Jun Kai end>
