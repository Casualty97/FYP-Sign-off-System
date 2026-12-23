// Owner: Role 3, Jun Kai.
// Which Windows service runs this kiosk's database, for the database help steps and the System Health hint. A PC can
// have more than one MySQL and a name proves nothing, so a service is only called the kiosk's when its mysqld.exe was the
// program that listens on the kiosk's port while the kiosk's own database check was good, before and after the lookup.
// Read only. The database check (checks.js) starts the lookups with refresh(); the steps and the hint only read the last
// answer with current(). Neither throws or waits.
// The answers: 'service' { name, display, program } proven; 'found' { services } and 'none' nothing proven; 'elsewhere'
// { host } the settings point to a host that is not this PC; 'unknown'.
// <Jun Kai start>
const { execFile } = require('child_process');
const os = require('os');
const { isLocalDbHost } = require('../../core/dbHost');

// what install.cmd registers (KioskCommon.ps1), and the usual service of a development PC. Services lists the display name
const INSTALLED = { name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const DEVELOPMENT = { name: 'MySQL84', display: 'MySQL84' };
// the lookup took 5 to 7 s on a development PC; nobody waits for it, so a slow PC gets plenty of time
const TIMEOUT_MS = 30 * 1000;
// a proven service is looked up again after an hour, or after 4 minutes when the database does not answer; without a
// proof it is 4 minutes too, just under the 5 minutes between two rounds of the health checks
const KEEP_MS = 60 * 60 * 1000;
const RETRY_MS = 4 * 60 * 1000;
const UNKNOWN = { kind: 'unknown' };
const state = { answer: UNKNOWN, at: 0, running: false };

// Stop makes a failed query end with an error; without it PowerShell prints empty lists and the failure reads as "none"
const scriptFor = (port) => "$ErrorActionPreference = 'Stop'; try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }; "
    + "$services = @(Get-CimInstance Win32_Service | Where-Object { $_.PathName -like '*mysqld*' } | Select-Object Name, DisplayName, PathName, ProcessId); "
    + `$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq ${port} } | Select-Object LocalAddress, OwningProcess); `
    + "$programs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'mysqld.exe' } | Select-Object ProcessId, ParentProcessId, "
    + "@{ n = 'Started'; e = { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }); "
    + '[pscustomobject]@{ services = $services; listeners = $listeners; programs = $programs } | ConvertTo-Json -Compress -Depth 3';

// no step mark or control character comes from a service's name or a host
const clean = (text) => String(text || '').replace(/[*[\]{}<>\p{C}]/gu, ' ').replace(/ +/g, ' ').trim().slice(0, 120);

// The database the kiosk connects to, with the host and port read the way core/db.js reads them: the host, the port, and
// the addresses on this PC that answer for the host. addresses is null when the host is not this PC; the whole answer is
// null when the port is not a real one, or this PC's own addresses cannot be read. pc is for tests
function target(env = process.env, pc = os) {
    const host = String(env.DB_HOST || 'localhost').trim().toLowerCase();
    const port = Number(env.DB_PORT) || 3306;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const here = (...own) => ({ host, port, addresses: ['0.0.0.0', '::', ...own] });
    if (host === 'localhost') return here('127.0.0.1', '::1');
    if (isLocalDbHost(host) || /^127(\.\d{1,3}){3}$/.test(host)) return here(host);
    try {
        // this PC's own network address or name is still this PC; a name can stand for any of its addresses
        const own = Object.values(pc.networkInterfaces()).flat().map((i) => i.address.toLowerCase());
        if (own.includes(host)) return here(host);
        const name = pc.hostname().toLowerCase();
        return host === name || host.startsWith(`${name}.`) ? here(...own) : { host, port, addresses: null };
    } catch {
        return null;
    }
}

// a service's path is "C:\...\mysqld.exe" --defaults-file=...; gives the program when it is mysqld.exe itself, else null
function mysqldOf(pathName) {
    const m = String(pathName || '').match(/^\s*(?:"([^"]+)"|(.+?\.exe)(?=\s|$))/i);
    const program = m ? (m[1] || m[2]).trim().toLowerCase() : '';
    return /(^|[\\/])mysqld\.exe$/.test(program) ? program : null;
}

// the PowerShell answer -> { services, listeners, programs }, or null when any of the three lists is missing or broken
function parse(stdout) {
    try {
        const parsed = JSON.parse(String(stdout || '').trim());
        const [services, listeners, programs] = ['services', 'listeners', 'programs'].map((key) => {
            const list = parsed[key];
            return Array.isArray(list) && list.every((row) => row && typeof row === 'object') ? list : null;
        });
        if (!services || !listeners || !programs) return null;
        const own = services.map((s) => ({ name: clean(s.Name), display: clean(s.DisplayName) || clean(s.Name), program: mysqldOf(s.PathName), pid: s.ProcessId })).filter((s) => s.program);
        return own.every((s) => s.name) ? { services: own, listeners, programs } : null;
    } catch {
        return null;
    }
}

// The service whose mysqld.exe is the one program that listens for the kiosk's address and port, or null. On Windows a
// service's mysqld.exe starts a second one that does the listening, so its parent counts too, when the parent is known
// to have started first (a pid can be used again)
function listening({ services, listeners, programs }, addresses) {
    const pids = [...new Set(listeners.filter((l) => addresses.includes(l.LocalAddress)).map((l) => l.OwningProcess))];
    const program = pids.length === 1 ? programs.find((p) => p.ProcessId === pids[0]) : null;
    if (!program) return null;
    const parent = programs.find((p) => p.ProcessId === program.ParentProcessId);
    const starter = parent && Number.isFinite(parent.Started) && parent.Started <= program.Started ? parent.ProcessId : null;
    // a stopped service has process id 0
    return services.find((s) => s.pid > 0 && (s.pid === program.ProcessId || s.pid === starter)) || null;
}

const runPowerShell = (script, done) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, done);

// One lookup. stillAnswers asks the kiosk's database again; it is only given after a good database check, and without it,
// or when it fails, nothing is proven. exec, platform and db are for tests, so no test runs a real PowerShell
async function lookup({ stillAnswers = null, exec = runPowerShell, platform = process.platform, db = target() } = {}) {
    if (!db || !db.addresses || platform !== 'win32') return UNKNOWN;
    try {
        const facts = parse(await new Promise((resolve, reject) => exec(scriptFor(db.port), (error, stdout) => (error ? reject(error) : resolve(stdout)))));
        if (!facts) return UNKNOWN;
        const plain = ({ name, display, program }) => ({ name, display, program });
        const service = stillAnswers ? listening(facts, db.addresses) : null;
        if (service && await stillAnswers().then(() => true, () => false)) return { kind: 'service', ...plain(service) };
        return facts.services.length > 0 ? { kind: 'found', services: facts.services.map(plain) } : { kind: 'none' };
    } catch {
        return UNKNOWN;
    }
}

// A proven service stays until another one is proven, or until the services were read and none has its name and program
// any more. Its display name follows the newest list
function next(before, answer) {
    if (before.kind !== 'service' || answer.kind === 'service') return answer;
    if (answer.kind === 'unknown') return before;
    const same = (answer.services || []).find((s) => s.name === before.name && s.program === before.program);
    return same ? { ...before, display: same.display } : answer;
}

// only the admin server looks for real; tests and scripts that run a database check never start a PowerShell
const isServer = (main = require.main && require.main.filename) => typeof main === 'string' && /[\\/]backend[\\/]server\.js$/.test(main);

// from the database check: with stillAnswers after a good one, without it after a failed one
function refresh(stillAnswers = null, { now = Date.now, live = isServer(), exec, platform, db } = {}) {
    const age = now() - state.at;
    // a clock that was set back gives a negative age, which counts as due
    const due = age < 0 || age >= (stillAnswers && state.answer.kind === 'service' ? KEEP_MS : RETRY_MS);
    if (!live || !due || state.running) return;
    Object.assign(state, { at: now(), running: true });
    lookup({ stillAnswers, exec, platform, db }).then((answer) => Object.assign(state, { answer: next(state.answer, answer), running: false }));
}

function current(db = target()) {
    return db && !db.addresses ? { kind: 'elsewhere', host: clean(db.host) } : state.answer;
}

// the name as Services lists it, with the service name behind it when the two differ; mark is ** in the steps
const nameOf = ({ name, display }, mark = '') => `${mark}${display}${mark}${display === name ? '' : ` (${name})`}`;
const namesOf = (services, mark = '') => services.map((s) => nameOf(s, mark)).join(', ');
const usual = (mark = '') => `${nameOf(INSTALLED, mark)} on an installed kiosk, ${nameOf(DEVELOPMENT, mark)} on a development PC`;
const elsewhere = (host) => `The kiosk's settings point to a database at ${host}, which is not an address or the name of this PC right now`;

// the System Health card's hint when the database does not answer (plain text, no bold)
function hint(answer = current()) {
    const ask = 'Check with IT before you start or restart one';
    switch (answer.kind) {
        case 'service': return `Check that the Windows service ${nameOf(answer)} is running`;
        case 'elsewhere': return `${elsewhere(answer.host)}. Check with IT that this is the right address, and that MySQL is running there`;
        case 'none': return "No MySQL service was found on this PC. Ask IT how the kiosk's database is started";
        case 'found': return `MySQL services on this PC: ${namesOf(answer.services)}. It is not confirmed that the kiosk uses ${answer.services.length === 1 ? 'it' : 'one of them'}. ${ask}`;
        default: return `The kiosk's MySQL service is not confirmed yet. It is usually ${usual()}. ${ask}`;
    }
}

module.exports = { current, refresh, lookup, target, parse, next, mysqldOf, hint, nameOf, namesOf, usual, elsewhere, isServer, _state: state };
// <Jun Kai end>
