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

const baseName = (name) => String(name || '').replace(/#\d+$/, '').replace(/\.exe$/i, '').trim();
function friendly(name) {
    const base = baseName(name);
    return FRIENDLY[base.toLowerCase()] || base;
}

// How a Node.js row is named. The kiosk: its pid and start time match a kiosk server. Not identified: pids were read but
// this one matched none. Plain Node.js: no pids to compare, so no claim either way.
const NODE_KIOSK = 'Node.js (the kiosk)';
const NODE_OTHER = 'Node.js (not identified as the kiosk)';
// a reading's start time is rounded to the second and Windows gives the age in whole seconds, so allow 3 s
const START_SLACK_MS = 3000;
// a server's readings are 30 s apart, so 90 s is about three of them: one late or unsaved reading does not lose it
const FRESH_MS = 90 * 1000;

const sameStart = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= START_SLACK_MS;
const isPid = (n) => Number.isInteger(n) && n > 0;

// rows of node processes -> the pids that are the kiosk: a server whose pid and start match `kiosk` ([{ pid, startMs }]),
// and the node process that started one of them (its parent pid, started no later than the child)
function kioskPids(nodeRows, kiosk) {
    const own = new Set();
    for (const row of nodeRows) {
        if (isPid(row.pid) && kiosk.some((k) => k.pid === row.pid && sameStart(k.startMs, row.startMs))) own.add(row);
    }
    for (const row of nodeRows) {
        if (own.has(row) || !isPid(row.pid) || !Number.isFinite(row.startMs)) continue;
        const child = [...own].find((c) => c.ppid === row.pid && row.startMs <= c.startMs + START_SLACK_MS);
        if (child) own.add(row);
    }
    return own;
}

// rows: [{ name, cpu (percent of one core), memoryBytes, pid?, ppid?, startMs? }] -> one entry per programme, cpu as a
// percent of the whole PC, the busiest first, at most `limit`; MySQL and Ollama carry keep: what they are. kiosk is the
// kiosk servers' [{ pid, startMs }], or null when they could not be read
function summarise(rows, by = 'cpu', cores = (os.cpus() || []).length || 1, limit = 3, kiosk = null) {
    const groups = new Map();
    const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object');
    const nodeRows = list.filter((row) => baseName(row.name).toLowerCase() === 'node');
    const known = Array.isArray(kiosk) && kiosk.length > 0;
    const own = known ? kioskPids(nodeRows, kiosk) : new Set();
    for (const row of list) {
        const base = baseName(row.name);
        if (!base || HIDDEN.has(base.toLowerCase())) continue;
        let keep = KEEP[base.toLowerCase()];
        let name = friendly(base);
        let mine = false;
        if (nodeRows.includes(row) && known && isPid(row.pid)) {
            mine = own.has(row);
            name = mine ? NODE_KIOSK : NODE_OTHER;
            keep = mine ? 'the kiosk' : undefined;
        }
        const group = keep || nodeRows.includes(row) ? name.toLowerCase() : base.toLowerCase(); // ollama and its runner are one programme
        const entry = groups.get(group) || { name, cpu: 0, memoryMb: 0, ...(keep ? { keep } : {}), ...(mine ? { kiosk: true } : {}) };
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

// the time of the second read is taken inside PowerShell, so a process's start is that time less its age
const WINDOWS_SCRIPT = "$null = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process; Start-Sleep -Milliseconds 900; "
    + '$rows = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object Name, IDProcess, CreatingProcessID, ElapsedTime, PercentProcessorTime, WorkingSetPrivate); '
    + '[pscustomobject]@{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); rows = $rows } | ConvertTo-Json -Compress -Depth 3';

const numberOr = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

// the PowerShell answer -> rows; one process comes back as an object, not a list
function parseWindows(stdout) {
    try {
        const parsed = JSON.parse(String(stdout || '').trim() || '{}');
        const at = numberOr(parsed && parsed.at);
        let list = parsed && parsed.rows;
        if (list && !Array.isArray(list) && Array.isArray(list.value)) list = list.value;
        list = Array.isArray(list) ? list : list && typeof list === 'object' ? [list] : [];
        return list.filter((p) => p && typeof p === 'object').map((p) => {
            const age = numberOr(p.ElapsedTime);
            return {
                name: p.Name, pid: numberOr(p.IDProcess), ppid: numberOr(p.CreatingProcessID),
                startMs: Number.isFinite(at) && Number.isFinite(age) && age >= 0 ? at - age * 1000 : NaN,
                cpu: p.PercentProcessorTime, memoryBytes: p.WorkingSetPrivate
            };
        });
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
// "what is busy". etimes is the age in seconds, so the start is the time of the answer less the age
function parsePs(stdout, at) {
    return String(stdout || '').split('\n').map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
        .map((m) => ({ name: m[6], pid: Number(m[1]), ppid: Number(m[2]), startMs: at - Number(m[3]) * 1000, cpu: Number(m[4]), memoryBytes: Number(m[5]) * 1024 }));
}

function readPs() {
    return new Promise((resolve) => {
        execFile('ps', ['-eo', 'pid=,ppid=,etimes=,pcpu=,rss=,comm='], { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
            resolve(error ? [] : parsePs(stdout, Date.now()));
        });
    });
}

// The kiosk servers' own pids and start times, from their readings of the last FRESH_MS only: an older reading may
// belong to a server that has stopped since, and its pid may now be another program's. Null when a server's readings
// cannot be read or none are recent, so nothing is claimed either way.
async function kioskFromReadings({ read = (from, to) => require('./serverReadings').readWindow(from, to), now = Date.now() } = {}) {
    try {
        const out = await read(now - FRESH_MS, now);
        const servers = Object.values(out || {});
        if (servers.length === 0 || servers.some((lines) => !Array.isArray(lines))) return null;
        const seen = new Map();
        for (const line of servers.flat()) {
            const at = Date.parse(line && line.at);
            const startMs = Date.parse(line && line.started);
            if (!isPid(line && line.pid) || !Number.isFinite(startMs) || !(at >= now - FRESH_MS && at <= now)) continue;
            seen.set(`${line.pid}@${startMs}`, { pid: line.pid, startMs });
        }
        return seen.size > 0 ? [...seen.values()] : null;
    } catch {
        return null;
    }
}

// reader and kiosk are for tests; a test reader with no kiosk given compares no pids
async function top(by = 'cpu', { reader, kiosk } = {}) {
    const kind = by === 'memory' ? 'memory' : 'cpu';
    const cached = cache[kind];
    if (!reader && Date.now() - cached.at < CACHE_MS) return cached.list;
    const rows = await (reader ? reader() : process.platform === 'win32' ? readWindows() : readPs());
    const own = kiosk ? await kiosk() : reader ? null : await kioskFromReadings();
    const list = summarise(rows, kind, undefined, undefined, own);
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
