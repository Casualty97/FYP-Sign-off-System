// Owner: Role 3, Jun Kai.
// The stop sign of an update. While an update changes the database, the installer puts the real startAll.js away
// (startAll.put-away.js) and copies this file to its place. Every way to start the kiosk runs "node startAll.js"
// (start-kiosk.cmd, restart-app.bat, startup-monitor.bat, npm start), so none of them can start it on a half changed
// database, also not in a version that is older than this rule.
// It says why the kiosk does not start, in the window and in a message box, because the window opens minimised.
// When the update was cut off before anything was at stake, it puts the real file back and starts the kiosk.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PUT_AWAY = 'startAll.put-away.js';
const NOTE = 'update-unfinished.json';
const LOCK = 'update-running.lock';
const TITLE = 'RP Xperience Centre Kiosk';
const LOOK_AGAIN_MS = 3000;

// 'gone' only when Windows says the file does not exist. Every other error is an answer of its own.
function there(file) {
    try { fs.statSync(file); return 'there'; } catch (error) { return error.code === 'ENOENT' ? 'gone' : 'unknown'; }
}
// The installer keeps its lock file open for itself alone while it works, so opening it fails exactly then
function installerWorks(file) {
    try { fs.closeSync(fs.openSync(file, 'r')); return false; } catch (error) { return error.code !== 'ENOENT'; }
}
function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

// What the disk says about this app folder: open, running (an installer works on it), ready (nothing is at stake) or blocked
function look(app) {
    const data = path.join(app, '..', 'data');
    if (there(path.join(app, PUT_AWAY)) === 'gone') return { state: 'open' };
    if (installerWorks(path.join(data, LOCK))) return { state: 'running', text: 'The kiosk is being updated right now. It starts by itself when the update is done.' };
    const how = `Run ${path.join(app, 'update.cmd')} or install.cmd of a kiosk package`;
    const note = path.join(data, NOTE);
    if (there(note) !== 'gone') {
        const update = readJson(note);
        const named = update && update.to ? ` to build ${update.to}` : '';
        const newer = update && update.to ? ` (build ${update.to} or newer)` : '';
        return { state: 'blocked', text: `The kiosk was not started: the update${named} stopped half way (was the PC turned off?), and the version and database from before it have to be put back first. Nothing is lost, and no visitor can sign off until then. ${how}${newer}: it repairs this first.` };
    }
    for (const needed of [path.join(app, 'backend', '.env'), path.join(app, '..', 'mysql', 'bin', 'mysqld.exe')]) {
        if (there(needed) === 'gone') return { state: 'blocked', text: `The kiosk was not started: an update or uninstall stopped half way and ${needed} is missing. Nothing is lost. ${how}: it repairs this first.` };
    }
    return { state: 'ready' };
}

// The message box comes back every minute until somebody clicks it, and goes away once this program has ended
function showBox(text, seconds, open = spawn) {
    const command = '$s = New-Object -ComObject WScript.Shell; do { $r = $s.Popup($env:KIOSK_BOX_TEXT, [int]$env:KIOSK_BOX_SECONDS, $env:KIOSK_BOX_TITLE, 4144) } '
        + 'while ($r -eq -1 -and $env:KIOSK_BOX_AGAIN -eq "yes" -and (Get-Process -Id $env:KIOSK_BOX_OWNER -ErrorAction SilentlyContinue))';
    const env = { ...process.env, KIOSK_BOX_TEXT: text, KIOSK_BOX_TITLE: TITLE, KIOSK_BOX_OWNER: String(process.pid), KIOSK_BOX_SECONDS: String(seconds || 60), KIOSK_BOX_AGAIN: seconds ? 'no' : 'yes' };
    const shell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // it can live a minute longer than this program, so it must not stand in the app folder: the update renames that folder
    const child = open(shell, ['-NoProfile', '-Command', command], { cwd: path.dirname(shell), env, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {}); // the window still shows the text
    child.unref();
}

// Stays open while the kiosk is closed: startup-monitor.bat would open a new window every few seconds otherwise
async function run(app, { box = showBox, say = console.log, wait = (ms) => new Promise((done) => setTimeout(done, ms)), start = startKiosk } = {}) {
    let said = '';
    for (;;) {
        const now = look(app);
        if (now.state === 'open') { say('The update is done.'); return 'open'; }
        if (now.state === 'ready') {
            say('An update or uninstall was cut off before it changed the database: the kiosk starts as before.');
            fs.renameSync(path.join(app, PUT_AWAY), path.join(app, 'startAll.js')); // takes this file's place in one step
            start(path.join(app, 'startAll.js'));
            return 'started';
        }
        if (now.text !== said) {
            say(now.text);
            box(now.text, now.state === 'running' ? 20 : 0);
            said = now.text;
        }
        await wait(LOOK_AGAIN_MS);
    }
}
function startKiosk(file) {
    delete require.cache[require.resolve(file)]; // this program was loaded under the same name
    require(file);
}

module.exports = { look, run, showBox, PUT_AWAY, NOTE, LOCK };
if (require.main === module) {
    run(__dirname, process.env.KIOSK_NO_BOX ? { box: () => {} } : {}).catch((error) => {
        console.error(`The kiosk was not started: ${error.message}. Run install.cmd of a kiosk package: it repairs this.`);
        process.exitCode = 1;
    });
}
// <Jun Kai end>
