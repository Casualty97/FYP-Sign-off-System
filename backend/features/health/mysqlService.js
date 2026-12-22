// Owner: Role 3, Jun Kai.
// The name of this PC's MySQL Windows service, for the database help steps and the System Health hint. An installed
// kiosk runs it as RPXKioskMySQL and a development PC usually as MySQL84, so the name is looked up instead of guessed.
// Read only: one PowerShell call lists the services whose program path has mysqld in it. Never throws and never makes
// a caller wait: current() gives the last answer at once and starts a lookup in the background when it is due.
// <Jun Kai start>
const { execFile } = require('child_process');

const INSTALLED = 'RPXKioskMySQL';
const TIMEOUT_MS = 10 * 1000;
// a found name is kept for an hour; a failed lookup is tried again after 5 minutes
const KEEP_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_NAMES = 10;
// Stop makes a failed service query end with an error; without it PowerShell prints [] and the failure reads as "none"
const SCRIPT = "$ErrorActionPreference = 'Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Service | "
    + "Where-Object { $_.PathName -like '*mysqld*' } | ForEach-Object { $_.Name })";
const UNKNOWN = { kind: 'unknown' };
const state = { answer: UNKNOWN, at: 0, running: false };

const plainName = (n) => typeof n === 'string' && /^[A-Za-z0-9 _.-]{1,80}$/.test(n);

// the names found -> one, none or several; RPXKioskMySQL wins when it is there, because that is the installed kiosk's own
function pick(names) {
    if (!Array.isArray(names)) return UNKNOWN;
    if (names.includes(INSTALLED)) return { kind: 'one', name: INSTALLED };
    if (names.length === 1) return { kind: 'one', name: names[0] };
    return names.length === 0 ? { kind: 'none' } : { kind: 'several', names };
}

// the PowerShell answer -> a list of names, or null when it cannot be trusted. The script always prints a list, [] when
// nothing matched, so no output at all means the lookup did not run as written
function parse(stdout) {
    const text = String(stdout || '').trim();
    if (!text) return null;
    try {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const names = list.map((n) => (n && typeof n === 'object' ? n.Name : n));
        if (names.length > MAX_NAMES || !names.every(plainName)) return null;
        return [...new Set(names)];
    } catch {
        return null;
    }
}

const runPowerShell = (done) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
    { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, done);

// one lookup; exec and platform are for tests, so no test runs a real PowerShell
function lookup({ exec = runPowerShell, platform = process.platform } = {}) {
    if (platform !== 'win32') return Promise.resolve(UNKNOWN);
    return new Promise((resolve) => {
        try {
            const child = exec((error, stdout) => resolve(error ? UNKNOWN : pick(parse(stdout))));
            if (child && typeof child.unref === 'function') child.unref();
        } catch {
            resolve(UNKNOWN);
        }
    });
}

// only the two kiosk servers look the name up for real; tests and scripts that load this file get the fallback text
const isServer = (main = require.main && require.main.filename) => typeof main === 'string'
    && /[\\/]backend[\\/](server|kioskServer)\.js$/.test(main);

function current({ now = Date.now(), live = isServer(), exec } = {}) {
    const due = now - state.at >= (state.answer.kind === 'unknown' ? RETRY_MS : KEEP_MS);
    if (live && due && !state.running) {
        state.running = true;
        lookup({ exec }).then((answer) => Object.assign(state, { answer, at: Date.now(), running: false }));
    }
    return state.answer;
}

const bold = (n) => `**${n}**`;
const listOf = (names) => names.map(bold).join(', ');
const BOTH = `${bold(INSTALLED)} on an installed kiosk, or ${bold('MySQL84')} on a development PC`;

// the Services step that finds the database's service
function findStep(answer = current()) {
    if (answer.kind === 'one') return `Find ${bold(answer.name)} in the list.`;
    if (answer.kind === 'none') return "Look for a MySQL service in the list. None was found on this PC when it was last checked, so if there is none, ask IT how the kiosk's database is run.";
    if (answer.kind === 'several') return `Find the kiosk's MySQL service in the list. More than one service runs MySQL on this PC (${listOf(answer.names)}), so check with IT which one is the kiosk's before you start one.`;
    return `Find the MySQL service in the list: ${BOTH}.`;
}

// the slow database's last step: a manual restart at a quiet time, only when one service is known
function restartStep(answer = current()) {
    const start = 'If it stays slow for an hour, restart MySQL by hand at a quiet time';
    if (answer.kind === 'one') return `${start}: **Services**, right-click ${bold(answer.name)}, **Restart**.`;
    if (answer.kind === 'none') return "If it stays slow for an hour, ask IT to restart the kiosk's database at a quiet time: no MySQL service was found on this PC.";
    if (answer.kind === 'several') return `If it stays slow for an hour, ask IT which MySQL service is the kiosk's (${listOf(answer.names)}) and restart that one by hand at a quiet time.`;
    return `${start}: **Services**, right-click the MySQL service (${BOTH}), **Restart**.`;
}

// the System Health card's hint when the database does not answer (plain text, no bold)
function hint(answer = current()) {
    if (answer.kind === 'one') return `Check that the ${answer.name} service is running`;
    if (answer.kind === 'none') return "No MySQL service was found on this PC: check with IT how the kiosk's database is run";
    if (answer.kind === 'several') return `More than one MySQL service is on this PC (${answer.names.join(', ')}): check with IT which one is the kiosk's`;
    return `Check that the MySQL service is running: ${INSTALLED} (installed kiosk) or MySQL84 (development PC)`;
}

module.exports = { current, lookup, parse, pick, findStep, restartStep, hint, isServer, INSTALLED, SCRIPT, _state: state };
// <Jun Kai end>
