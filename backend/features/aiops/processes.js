// Owner: Role 3, Jun Kai.
// The programmes using the most CPU or memory on this PC right now, for the "What to do" steps of a CPU or memory
// incident. Windows: one PowerShell call to the performance counters (read twice, the first read only primes them);
// Linux: ps. Cached for 15 s and never throws: an empty list just leaves that step out. MySQL and Ollama are listed
// with `keep` saying what they are, so the page can say to leave them running; the idle counters are never listed.
// A Node.js process is the kiosk only when its process id and start time match one of the kiosk's own servers in their
// recent readings, or it is the starter that runs them: any program can run on Node.js, so the name alone proves nothing.
// <Jun Kai start>
const { execFile } = require('child_process');
const os = require('os');
const serverReadings = require('./serverReadings');

const CACHE_MS = 15 * 1000;
const TIMEOUT_MS = 10 * 1000;
const KEEP = { mysqld: "the kiosk's database", ollama: 'the local AI', 'ollama app': 'the local AI', ollama_llama_server: 'the local AI' };
const FRIENDLY = {
    node: 'Node.js', ollama_llama_server: 'Ollama',
    chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Firefox', teams: 'Microsoft Teams', 'ms-teams': 'Microsoft Teams',
    code: 'Visual Studio Code', mysqld: 'MySQL', ollama: 'Ollama', 'ollama app': 'Ollama', explorer: 'File Explorer', onedrive: 'OneDrive',
    searchhost: 'Windows Search', zoom: 'Zoom', discord: 'Discord', spotify: 'Spotify', excel: 'Microsoft Excel',
    winword: 'Microsoft Word', powerpnt: 'Microsoft PowerPoint', outlook: 'Microsoft Outlook', olk: 'Microsoft Outlook', steam: 'Steam',
    obs64: 'OBS Studio', vlc: 'VLC', blender: 'Blender'
};
// the idle counters, Windows' own processes (ending them breaks Windows or is refused), the antivirus, and the
// PowerShell and WMI processes that this very reading starts
const HIDDEN = new Set([
    '_total', 'idle', 'system idle process', 'system', 'memory compression', 'registry', 'secure system',
    'svchost', 'csrss', 'lsass', 'lsaiso', 'services', 'smss', 'wininit', 'winlogon', 'dwm', 'fontdrvhost', 'sihost', 'ctfmon',
    'taskhostw', 'runtimebroker', 'audiodg', 'spoolsv', 'conhost', 'wmiprvse', 'powershell', 'pwsh',
    'msmpeng', 'mssense', 'nissrv', 'securityhealthservice', 'sgrmbroker', 'smartscreen'
]);
const cache = { cpu: { at: 0, list: [] }, memory: { at: 0, list: [] } };

// a programme can be called constructor.exe, so only the table's own names count
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
const baseName = (name) => String(name || '').replace(/#\d+$/, '').replace(/\.exe$/i, '').trim();
function friendly(name) {
    const base = baseName(name);
    return own(FRIENDLY, base.toLowerCase()) || base;
}

// How a Node.js row is named. The kiosk: its pid and start time match a kiosk server, or it started one. Not identified:
// both kiosk servers were found in this list and this row is neither. Plain Node.js: a kiosk server was not found (no
// reading in the last 90 s because it is stuck or just started, or its file cannot be read), so this row may be it.
const NODE_KIOSK = 'Node.js (the kiosk)';
const NODE_OTHER = 'Node.js (not identified as the kiosk)';
// a reading's start time is rounded to the second and the age in the list is in whole seconds, so allow 3 s on top of
// the time the list itself took
const START_SLACK_MS = 3000;
// a server's readings are 30 s apart, so 90 s is about three of them: one late or unsaved reading does not lose it
const FRESH_MS = 90 * 1000;

// The list gives an age, and the list takes time to read, so a process started somewhere from startFrom to startTo
const startFits = (row, startMs) => startMs >= row.startFrom - START_SLACK_MS && startMs <= row.startTo + START_SLACK_MS;
const isPid = (n) => Number.isInteger(n) && n > 0;

// rows of node processes and the readings' processes per server ({ admin: [{ pid, startMs }], kiosk: [...] }) -> the
// rows that are the kiosk (a server, or the node process that started one: its parent pid, started no later than it),
// and whether both servers were found. Only a server's own parent counts, never the programme that started that one
function kioskRows(nodeRows, kiosk) {
    const matches = (server) => nodeRows.filter((row) => isPid(row.pid)
        && (Array.isArray(kiosk[server]) ? kiosk[server] : []).some((k) => k.pid === row.pid && startFits(row, k.startMs)));
    const found = serverReadings.SERVERS.map(matches);
    const servers = found.flat();
    const starters = nodeRows.filter((row) => isPid(row.pid) && servers.some((s) => s.ppid === row.pid && row.startFrom <= s.startFrom + START_SLACK_MS));
    return { rows: new Set([...servers, ...starters]), both: found.every((list) => list.length > 0) };
}

// Which MySQL install each mysqld row belongs to: the first mysqld process of its line of parents, because on Windows one
// install runs as two processes. An empty map when a process id or a parent is not known: then they cannot be told apart
function mysqlInstalls(rows) {
    const byPid = new Map(rows.map((row) => [row.pid, row])), out = new Map();
    if (!rows.every((row) => isPid(row.pid) && isPid(row.ppid))) return out;
    for (const row of rows) {
        let top = row;
        for (let i = 0; i < rows.length && byPid.has(top.ppid); i++) top = byPid.get(top.ppid);
        out.set(row, top.pid);
    }
    return out;
}

// rows: [{ name, cpu (percent of one core), memoryBytes, pid?, ppid?, startFrom?, startTo? }] -> one entry per programme,
// cpu as a percent of the whole PC, the busiest first, at most `limit`; MySQL and Ollama carry keep: what they are.
// kiosk is what kioskFromReadings gives, or null when no reading could be used
function summarise(rows, by = 'cpu', cores = (os.cpus() || []).length || 1, limit = 3, kiosk = null) {
    const groups = new Map();
    const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object');
    const nodeRows = list.filter((row) => baseName(row.name).toLowerCase() === 'node');
    const mine = kioskRows(nodeRows, kiosk || {});
    const installs = mysqlInstalls(list.filter((row) => baseName(row.name).toLowerCase() === 'mysqld'));
    const servers = new Set(installs.values()).size;
    for (const row of list) {
        const base = baseName(row.name);
        if (!base || HIDDEN.has(base.toLowerCase())) continue;
        const isNode = nodeRows.includes(row);
        const isKiosk = mine.rows.has(row);
        // with more than one MySQL this list cannot say which one the kiosk uses
        const install = servers > 1 ? installs.get(row) : undefined;
        const keep = isKiosk ? 'the kiosk' : install !== undefined ? `one of ${servers} MySQL servers on this PC, so it may be the kiosk's database` : own(KEEP, base.toLowerCase());
        const name = isKiosk ? NODE_KIOSK : isNode && mine.both && isPid(row.pid) ? NODE_OTHER : friendly(base);
        // Ollama and its runner are one programme; the prefix keeps another programme with the same name apart
        const group = isNode || keep ? `own:${name}${install === undefined ? '' : `:${install}`}` : `other:${base.toLowerCase()}`;
        const entry = groups.get(group) || { name, cpu: 0, memoryMb: 0, ...(keep ? { keep } : {}), ...(isKiosk ? { kiosk: true } : {}) };
        entry.cpu += Math.max(0, Number(row.cpu) || 0) / Math.max(1, cores);
        entry.memoryMb += Math.max(0, Number(row.memoryBytes) || 0) / (1024 * 1024);
        groups.set(group, entry);
    }
    const key = by === 'memory' ? 'memoryMb' : 'cpu';
    return [...groups.values()]
        .filter((e) => (by === 'memory' ? e.memoryMb >= 50 : e.cpu >= 1))
        .sort((a, b) => b[key] - a[key])
        .slice(0, limit)
        .map((e) => ({ name: e.name, cpu: Math.round(e.cpu), memoryMb: Math.round(e.memoryMb), ...(e.keep ? { keep: e.keep } : {}), ...(e.kiosk ? { kiosk: true } : {}) }));
}

// the clock is read before and after the second read: an age in it was true somewhere in between
const WINDOWS_SCRIPT = "$null = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process; Start-Sleep -Milliseconds 900; "
    + '$from = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); '
    + '$rows = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object Name, IDProcess, CreatingProcessID, ElapsedTime, PercentProcessorTime, WorkingSetPrivate); '
    + '[pscustomobject]@{ from = $from; to = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); rows = $rows } | ConvertTo-Json -Compress -Depth 3';

const numberOr = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

// an age in seconds read between two moments -> when that process started; NaN fits nothing, so it is never matched
const startOf = (from, to, age) => (from <= to && age >= 0 ? { startFrom: from - age * 1000, startTo: to - age * 1000 } : { startFrom: NaN, startTo: NaN });

// the PowerShell answer -> rows; one process comes back as an object, not a list
function parseWindows(stdout) {
    try {
        const parsed = JSON.parse(String(stdout || '').trim() || '{}');
        const [from, to] = [numberOr(parsed && parsed.from), numberOr(parsed && parsed.to)];
        let list = parsed && parsed.rows;
        if (list && !Array.isArray(list) && Array.isArray(list.value)) list = list.value;
        list = Array.isArray(list) ? list : list && typeof list === 'object' ? [list] : [];
        return list.filter((p) => p && typeof p === 'object').map((p) => ({
            name: p.Name, pid: numberOr(p.IDProcess), ppid: numberOr(p.CreatingProcessID),
            ...startOf(from, to, numberOr(p.ElapsedTime)),
            cpu: p.PercentProcessorTime, memoryBytes: p.WorkingSetPrivate
        }));
    } catch {
        return [];
    }
}

function readWindows() {
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
            resolve(error ? [] : parseWindows(stdout));
        });
    });
}

// ps gives each process's average since it started (percent of one core, like the Windows counter), close enough for
// "what is busy". etimes is the age in seconds; from and to are the clock before and after ps ran
function parsePs(stdout, from, to) {
    return String(stdout || '').split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
        .map((m) => ({ name: m[6], pid: Number(m[1]), ppid: Number(m[2]), ...startOf(from, to, Number(m[3])), cpu: Number(m[4]), memoryBytes: Number(m[5]) * 1024 }));
}

function readPs() {
    return new Promise((resolve) => {
        const from = Date.now();
        execFile('ps', ['-eo', 'pid=,ppid=,etimes=,pcpu=,rss=,comm='], { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
            resolve(error ? [] : parsePs(stdout, from, Date.now()));
        });
    });
}

// The kiosk servers' own pids and start times, from their readings of the last FRESH_MS only: an older reading may
// belong to a server that has stopped since, and its pid may now be another program's. One list per server; a server
// with no usable reading, or whose file cannot be read, has an empty one. Null when nothing at all could be used
async function kioskFromReadings({ read = (from, to) => serverReadings.readWindow(from, to), now = Date.now() } = {}) {
    try {
        const out = await read(now - FRESH_MS, now);
        const kiosk = {};
        for (const server of serverReadings.SERVERS) {
            const seen = new Map();
            for (const line of Array.isArray(out[server]) ? out[server] : []) {
                const at = Date.parse(line && line.at);
                const startMs = Date.parse(line && line.started);
                if (!isPid(line && line.pid) || !Number.isFinite(startMs) || !(at >= now - FRESH_MS && at <= now)) continue;
                seen.set(`${line.pid}@${startMs}`, { pid: line.pid, startMs });
            }
            kiosk[server] = [...seen.values()];
        }
        return Object.values(kiosk).some((list) => list.length > 0) ? kiosk : null;
    } catch {
        return null;
    }
}

// reader and kiosk are for tests; a test reader with no kiosk given compares no pids
async function top(by = 'cpu', { reader, kiosk } = {}) {
    const kind = by === 'memory' ? 'memory' : 'cpu';
    const cached = cache[kind];
    const age = Date.now() - cached.at; // negative after the clock was set back: read again
    if (!reader && age >= 0 && age < CACHE_MS) return cached.list;
    const rows = await (reader ? reader() : process.platform === 'win32' ? readWindows() : readPs());
    const servers = kiosk ? await kiosk() : reader ? null : await kioskFromReadings();
    const list = summarise(rows, kind, undefined, undefined, servers);
    if (!reader) Object.assign(cache[kind], { at: Date.now(), list });
    return list;
}

// With the Local AI models switch off nothing in the app uses Ollama, so it is listed like any other programme
function withoutAiKeep(list) {
    return list.map((p) => (p.keep && p.name === 'Ollama' ? { name: p.name, cpu: p.cpu, memoryMb: p.memoryMb } : p));
}

// A CPU or memory incident from the reading detectors keeps the programmes of the moment it was found, because the busy
// programme may be closed by the time an admin opens the incident file. 'cpu', 'memory' or null for any other incident.
const READING_DETECTORS = new Set(['spike', 'timeOfDay', 'drift']);
function keptFor(anomaly) {
    if (!anomaly || !READING_DETECTORS.has(anomaly.detector)) return null;
    return anomaly.subject === 'cpu' || anomaly.subject === 'memory' ? anomaly.subject : null;
}

// the incident engine's onOpen: saves the top programmes as a 'programmes' event on the incident's timeline, names and
// amounts only, never command lines or process ids. kiosk: true marks a Node.js entry matched to the kiosk by process
// id; a list saved before that check has no such field. An empty reading saves nothing
function keepOnOpen({ store, read = top, now = () => new Date() }) {
    return async (id, anomaly) => {
        const by = keptFor(anomaly);
        if (!by) return false;
        const list = await read(by);
        if (!Array.isArray(list) || list.length === 0) return false;
        const programmes = list.map((p) => ({ name: String(p.name), cpu: Number(p.cpu) || 0, memoryMb: Number(p.memoryMb) || 0, ...(p.keep ? { keep: String(p.keep) } : {}), ...(p.kiosk === true ? { kiosk: true } : {}) }));
        await store.addEvent(id, 'programmes', { by, programmes }, now());
        return true;
    };
}

module.exports = { top, summarise, friendly, withoutAiKeep, keptFor, keepOnOpen, kioskFromReadings, parseWindows, parsePs, NODE_KIOSK, NODE_OTHER, FRESH_MS };
// <Jun Kai end>
