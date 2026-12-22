// Owner: Role 3, Jun Kai.
// Which Windows service runs this kiosk's database, for the database help steps and the System Health hint. A PC can
// have more than one MySQL and a name proves nothing, so a service is only called the kiosk's when its mysqld.exe is the
// program that listens on the port the kiosk connects to. Read only: one PowerShell call lists the MySQL services, the
// programs that listen on that port and the running mysqld.exe programs. Never throws and never makes a caller wait:
// current() gives the last answer at once and starts a lookup in the background when one is due.
// The answers: { kind: 'service', name, display } proven; { kind: 'program' } proven, MySQL runs without a service;
// { kind: 'found', services } and { kind: 'none' } nothing proven; 'elsewhere' the database is on another PC; 'unknown'.
// <Jun Kai start>
const { execFile } = require('child_process');
const os = require('os');
const { isLocalDbHost } = require('../../core/dbHost');

// what install.cmd registers (KioskCommon.ps1), and the usual service of a development PC. Services lists the display name
const INSTALLED = { name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const DEVELOPMENT = { name: 'MySQL84', display: 'MySQL84' };
// the lookup took 5 to 7 s on a development PC; nobody waits for it, so a slow PC gets plenty of time
const TIMEOUT_MS = 30 * 1000;
// a proven answer is checked again after an hour, anything else after 5 minutes
const KEEP_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const UNKNOWN = { kind: 'unknown' };
const ELSEWHERE = { kind: 'elsewhere' };
const state = { answer: UNKNOWN, sure: false, at: 0, running: false };
const proven = (answer) => answer.kind === 'service' || answer.kind === 'program';

// Stop makes a failed query end with an error; without it PowerShell prints empty lists and the failure reads as "none"
const scriptFor = (port) => "$ErrorActionPreference = 'Stop'; try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }; "
    + "$services = @(Get-CimInstance Win32_Service | Where-Object { $_.PathName -like '*mysqld*' } | Select-Object Name, DisplayName, PathName, ProcessId); "
    + `$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq ${port} } | Select-Object LocalAddress, OwningProcess); `
    + "$programs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'mysqld.exe' } | Select-Object ProcessId, ParentProcessId, "
    + "@{ n = 'Started'; e = { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }); "
    + '[pscustomobject]@{ services = $services; listeners = $listeners; programs = $programs } | ConvertTo-Json -Compress -Depth 3';

// The database the kiosk connects to, with the host and port read the way core/db.js reads them: the port, and the
// addresses on this PC that answer for the host. addresses is null when the host is another PC; the whole answer is
// null when the port is not a real one, or this PC's own addresses cannot be read. pc is for tests
function target(env = process.env, pc = os) {
    const host = String(env.DB_HOST || 'localhost').trim().toLowerCase();
    const port = Number(env.DB_PORT) || 3306;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const every = ['0.0.0.0', '::'];
    if (isLocalDbHost(host)) return { port, addresses: [...every, ...(host === 'localhost' ? ['127.0.0.1', '::1'] : [host])] };
    try {
        // this PC's own network address or name is still this PC
        if (Object.values(pc.networkInterfaces()).flat().some((i) => i.address.toLowerCase() === host)) return { port, addresses: [...every, host] };
        return { port, addresses: host === pc.hostname().toLowerCase() ? every : null };
    } catch {
        return null;
    }
}

// a service's path is "C:\...\mysqld.exe" --defaults-file=...; true only when the program itself is mysqld.exe
function runsMysqld(pathName) {
    const m = String(pathName || '').match(/^\s*(?:"([^"]+)"|(.+?\.exe)(?=\s|$))/i);
    return Boolean(m) && /(^|[\\/])mysqld\.exe$/i.test((m[1] || m[2]).trim());
}

// no step mark or control character comes from a service's name
const clean = (text) => String(text || '').replace(/[*[\]{}<>\p{C}]/gu, ' ').replace(/ +/g, ' ').trim().slice(0, 120);

// the PowerShell answer -> { services, listeners, programs }, or null when any of the three lists is missing or broken
function parse(stdout) {
    try {
        const parsed = JSON.parse(String(stdout || '').trim());
        const [services, listeners, programs] = ['services', 'listeners', 'programs'].map((key) => {
            const list = parsed[key];
            return Array.isArray(list) && list.every((row) => row && typeof row === 'object') ? list : null;
        });
        if (!services || !listeners || !programs) return null;
        const own = services.filter((s) => runsMysqld(s.PathName)).map((s) => ({ name: clean(s.Name), display: clean(s.DisplayName) || clean(s.Name), pid: s.ProcessId }));
        return own.every((s) => s.name) ? { services: own, listeners, programs } : null;
    } catch {
        return null;
    }
}

// Does this service run that mysqld.exe? On Windows a service's mysqld.exe starts a second one that does the listening,
// so its parent counts too, when the parent started first (a pid can be used again). null: cannot tell
function runs(service, program, programs) {
    if (!(service.pid > 0)) return false; // a stopped service has no program
    if (service.pid === program.ProcessId) return true;
    if (service.pid !== program.ParentProcessId) return false;
    const parent = programs.find((p) => p.ProcessId === service.pid);
    if (!parent || !Number.isFinite(parent.Started) || !Number.isFinite(program.Started)) return null;
    return parent.Started <= program.Started;
}

// the lists -> the answer. Exactly one program must listen for the kiosk's address and port, and it must be a mysqld.exe
function decide(facts, addresses) {
    if (!facts) return UNKNOWN;
    const services = facts.services.map(({ name, display }) => ({ name, display }));
    const unproven = services.length > 0 ? { kind: 'found', services } : { kind: 'none' };
    const pids = [...new Set(facts.listeners.filter((l) => addresses.includes(l.LocalAddress)).map((l) => l.OwningProcess))];
    const program = pids.length === 1 ? facts.programs.find((p) => p.ProcessId === pids[0]) : null;
    if (!program) return unproven;
    const links = facts.services.map((s) => runs(s, program, facts.programs));
    if (links.includes(true)) return { kind: 'service', ...services[links.indexOf(true)] };
    return links.includes(null) ? unproven : { kind: 'program' };
}

const runPowerShell = (script, done) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, done);

// one lookup; exec, platform and db are for tests, so no test runs a real PowerShell
function lookup({ exec = runPowerShell, platform = process.platform, db = target() } = {}) {
    if (!db || platform !== 'win32') return Promise.resolve(UNKNOWN);
    return new Promise((resolve) => {
        try {
            exec(scriptFor(db.port), (error, stdout) => resolve(error ? UNKNOWN : decide(parse(stdout), db.addresses)));
        } catch {
            resolve(UNKNOWN);
        }
    });
}

// With the database down nothing listens on its port, so a lookup then proves nothing and a proven answer stays. It only
// goes when the services were read and that one is no longer on this PC
function next(before, answer) {
    if (proven(answer) || !proven(before)) return answer;
    if (before.kind === 'program' || answer.kind === 'unknown') return before;
    return (answer.services || []).some((s) => s.name === before.name) ? before : answer;
}

// only the two kiosk servers look the name up for real; tests and scripts that load this file get the fallback text
const isServer = (main = require.main && require.main.filename) => typeof main === 'string'
    && /[\\/]backend[\\/](server|kioskServer)\.js$/.test(main);

function current({ now = Date.now, live = isServer(), exec, platform, db = target() } = {}) {
    if (db && !db.addresses) return ELSEWHERE;
    const age = now() - state.at;
    // a clock that was set back gives a negative age, which counts as due
    const due = age < 0 || age >= (state.sure ? KEEP_MS : RETRY_MS);
    if (live && due && !state.running) {
        state.running = true;
        lookup({ exec, platform, db }).then((answer) => Object.assign(state, { answer: next(state.answer, answer), sure: proven(answer), at: now(), running: false }));
    }
    return state.answer;
}

// the name as Services lists it, with the service name behind it when the two differ; mark is ** in the steps
const nameOf = ({ name, display }, mark = '') => `${mark}${display}${mark}${display === name ? '' : ` (${name})`}`;
const namesOf = (services, mark = '') => services.map((s) => nameOf(s, mark)).join(', ');
const usual = (mark = '') => `${nameOf(INSTALLED, mark)} on an installed kiosk, ${nameOf(DEVELOPMENT, mark)} on a development PC`;

// the System Health card's hint when the database does not answer (plain text, no bold)
function hint(answer = current()) {
    const ask = 'Check with IT before you start or restart one';
    switch (answer.kind) {
        case 'service': return `Check that the Windows service ${nameOf(answer)} is running`;
        case 'program': return "The kiosk's database ran without a Windows service when it last answered. Ask IT to start it again";
        case 'elsewhere': return "The kiosk is set to use a database on another PC. Check with IT that the other PC, its MySQL and the network are working";
        case 'none': return "No MySQL service was found on this PC. Ask IT how the kiosk's database is started";
        case 'found': return `MySQL services on this PC: ${namesOf(answer.services)}. It is not confirmed that the kiosk uses ${answer.services.length === 1 ? 'it' : 'one of them'}. ${ask}`;
        default: return `The kiosk's MySQL service is not confirmed yet. It is usually ${usual()}. ${ask}`;
    }
}

module.exports = { current, lookup, target, parse, decide, next, runsMysqld, scriptFor, hint, nameOf, namesOf, usual, isServer, _state: state };
// <Jun Kai end>
