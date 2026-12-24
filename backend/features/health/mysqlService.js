// Owner: Role 3, Jun Kai.
// Which Windows service runs this kiosk's database, for the database help steps and the System Health hint. A PC can
// have more than one MySQL and a name proves nothing, so a service is only called the kiosk's when its mysqld.exe was the
// program that listens on the kiosk's port while the kiosk's own database check was good, before and after the lookup.
// Read only. A good database check (checks.js) starts the lookups with refresh(); the steps and the hint only read the
// last answer with current(). Neither throws or waits.
// The answers: 'service' { name, display } proven; 'found' { services } and 'none' nothing proven; 'elsewhere'
// { host } the settings point to a host that is not this PC; 'unknown'.
// <Jun Kai start>
const { execFile } = require('child_process');
const os = require('os');
const { isLocalDbHost } = require('../../core/dbHost');

// what install.cmd registers (KioskCommon.ps1), and the usual service of a development PC. Services lists the display name
const INSTALLED = { name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const DEVELOPMENT = { name: 'MySQL84', display: 'MySQL84' };
// the lookup took 5 to 11 s on a development PC; nobody waits for it, so a slow PC gets plenty of time
const TIMEOUT_MS = 30 * 1000;
// a proven service, or a PC with no MySQL service, is looked up again after an hour. Anything else, and a proven service
// that the last lookup ruled out, after 4 minutes, just under the 5 minutes between two rounds of the health checks
const KEEP_MS = 60 * 60 * 1000;
const RETRY_MS = 4 * 60 * 1000;
const UNKNOWN = { kind: 'unknown' };
// doubted: the last lookup that worked ruled the proven service out
const state = { answer: UNKNOWN, at: 0, doubted: false };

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
// null when nobody can tell: the port is not a real one, this PC's own addresses cannot be read, or the host is this PC's
// name with a domain behind it, which can also be another PC. pc is for tests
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
        if (host.startsWith(`${name}.`)) return null;
        return host === name ? here(...own) : { host, port, addresses: null };
    } catch {
        return null;
    }
}

// a service's path is "C:\...\mysqld.exe" --defaults-file=...; true only when the program itself is mysqld.exe
function runsMysqld(pathName) {
    const m = String(pathName || '').match(/^\s*(?:"([^"]+)"|(.+?\.exe)(?=\s|$))/i);
    return Boolean(m) && /(^|[\\/])mysqld\.exe$/i.test((m[1] || m[2]).trim());
}

// the PowerShell answer -> { services, listeners, programs }; throws when it cannot be read, which lookup() answers with 'unknown'
function parse(stdout) {
    const { services, listeners, programs } = JSON.parse(stdout.trim()); // trim also takes a byte order mark away
    const own = services.filter((s) => runsMysqld(s.PathName)).map((s) => ({ name: clean(s.Name), display: clean(s.DisplayName) || clean(s.Name), pid: s.ProcessId }));
    if (own.some((s) => !s.name)) throw new Error('a MySQL service without a name');
    return { services: own, listeners, programs };
}

// The service whose mysqld.exe is the one program that listens for the kiosk's address and port, or null. On Windows a
// service's mysqld.exe starts a second one that does the listening, so its parent counts too, when the parent is known
// to have started first (a pid can be used again)
const onPort = (listeners, addresses) => [...new Set(listeners.filter((l) => addresses.includes(l.LocalAddress)).map((l) => l.OwningProcess))];
function listening({ services, listeners, programs }, addresses) {
    const pids = onPort(listeners, addresses);
    const program = pids.length === 1 ? programs.find((p) => p.ProcessId === pids[0]) : null;
    if (!program) return null;
    const parent = programs.find((p) => p.ProcessId === program.ParentProcessId);
    const starter = parent && Number.isFinite(parent.Started) && parent.Started <= program.Started ? parent.ProcessId : null;
    // a stopped service has process id 0
    return services.find((s) => s.pid > 0 && (s.pid === program.ProcessId || s.pid === starter)) || null;
}

// Whether the lists rule a service out: one program listens for the kiosk's address and port, and it is not that
// service's own nor one it started. No listener, two, or one whose parent is not known does not say it
function heldByOther({ services, listeners, programs }, addresses, name) {
    const pids = onPort(listeners, addresses), service = services.find((s) => s.name === name);
    if (pids.length !== 1 || !service) return false;
    const program = programs.find((p) => p.ProcessId === pids[0]);
    return !(service.pid > 0) || (pids[0] !== service.pid && (!program || (program.ParentProcessId > 0 && program.ParentProcessId !== service.pid)));
}

const runPowerShell = (script, done) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, done);

// One lookup, right after a good database check. stillAnswers asks the kiosk's database again when the lists are read; when
// that fails, nothing is proven. before: the answer until now. ruledOut in the new answer: the name of its proven service,
// when that one cannot be the kiosk's any more. exec, platform and db are for tests, so no test runs a real PowerShell
async function lookup({ stillAnswers, before = UNKNOWN, exec = runPowerShell, platform = process.platform, db = target() } = {}) {
    if (!db?.addresses || platform !== 'win32') return UNKNOWN;
    try {
        const facts = parse(await new Promise((resolve, reject) => exec(scriptFor(db.port), (error, stdout) => (error ? reject(error) : resolve(stdout)))));
        const plain = ({ name, display }) => ({ name, display });
        const service = listening(facts, db.addresses);
        const wrong = !service && before.kind === 'service' && heldByOther(facts, db.addresses, before.name);
        const answers = (service || wrong) && await stillAnswers().then(() => true, () => false);
        if (service && answers) return { kind: 'service', ...plain(service) };
        return facts.services.length > 0 ? { kind: 'found', services: facts.services.map(plain), ...(wrong && answers ? { ruledOut: before.name } : {}) } : { kind: 'none' };
    } catch {
        return UNKNOWN;
    }
}

// A proven service stays until another one is proven, until the services were read and none has its name any more, or until
// the database answered while another program held its port in two lookups in a row: the lists of one lookup are read one
// after another, so a restart of the service in between looks the same. Its display name follows the newest list
function next(before, answer, doubted = false) {
    if (doubted && before.kind === 'service' && answer.ruledOut === before.name) return { kind: 'found', services: answer.services };
    if (before.kind !== 'service') return answer;
    if (answer.kind === 'unknown') return before;
    const same = (answer.services || []).find((s) => s.name === before.name);
    return same ? { ...before, display: same.display } : answer;
}

// only the admin server looks for real; tests and scripts that run a database check never start a PowerShell
const isServer = (main = require.main && require.main.filename) => typeof main === 'string' && /[\\/]backend[\\/]server\.js$/.test(main);

// from the database check: with stillAnswers after a good one. A failed one starts no lookup, because another MySQL can have
// taken the port; it only makes the next good check look at once
function refresh(stillAnswers = null, { now = Date.now, live = isServer(), exec, platform, db } = {}) {
    if (!stillAnswers) { state.at = 0; return; }
    const at = now(), age = at - state.at;
    // a clock that was set back gives a negative age, which counts as due
    const due = age < 0 || age >= (['service', 'none'].includes(state.answer.kind) && !state.doubted ? KEEP_MS : RETRY_MS);
    if (!live || !due) return;
    state.at = at;
    // a newer lookup or a failed check in between has changed state.at, and then this answer is too old to keep
    lookup({ stillAnswers, before: state.answer, exec, platform, db }).then((answer) => {
        if (state.at !== at) return;
        state.answer = next(state.answer, answer, state.doubted);
        if (answer.kind !== 'unknown') state.doubted = Boolean(answer.ruledOut);
    });
}

function current(db = target()) {
    return db && !db.addresses ? { kind: 'elsewhere', host: clean(db.host) } : state.answer;
}

// the name as Services lists it, with the service name behind it when the two differ; mark is ** in the steps
const nameOf = ({ name, display }, mark = '') => `${mark}${display}${mark}${display === name ? '' : ` (${name})`}`;

// The System Health card's hint when the database does not answer (plain text, no bold). Without a proven service it is
// also the help step of the incident
function hint(answer = current()) {
    const ask = 'Check with IT before you start or restart one';
    switch (answer.kind) {
        case 'service': return `Press the Windows key, type Services and find ${nameOf(answer)}. If its status is not Running, right-click it and choose Start`;
        case 'elsewhere': return `The kiosk's settings point to a database at ${answer.host}, which does not match an address or the name of this PC right now. ` +
            'Check with IT that this is the right address, that the PC with this address is on and connected to the network, and that MySQL is running there';
        case 'none': return "No MySQL service was found on this PC. Ask IT how the kiosk's database is started, and to start it again";
        case 'found': return `MySQL services on this PC: ${answer.services.map((s) => nameOf(s)).join(', ')}. It is not confirmed that the kiosk uses ${answer.services.length === 1 ? 'it' : 'one of them'}. ${ask}`;
        default: return `The kiosk's MySQL service is not confirmed yet. It is usually ${nameOf(INSTALLED)} on an installed kiosk, ${nameOf(DEVELOPMENT)} on a development PC. ${ask}`;
    }
}

module.exports = { current, refresh, lookup, target, parse, next, runsMysqld, hint, nameOf, isServer, _state: state };
// <Jun Kai end>
