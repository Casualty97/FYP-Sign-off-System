#!/usr/bin/env node
// Owner: Role 3, Jun Kai.
// Long run lab: what grows when the kiosk stays on for hours. The visitor load lab (scripts/load-lab.js) runs for minutes,
// and a leak that is invisible in minutes stops a kiosk in week two. This one starts both servers from a throwaway copy, opens
// the pages that really stay open in headless browsers, signs visitors off the way a day does, and writes one row a minute.
//   node scripts/long-run.js --leg=day --minutes=325      one leg (see LEGS below)
//   --every=60    seconds between two rows (a run under an hour: 15)    --warm-up=45   minutes before the measuring starts
//   --background  starts the same run without a window and ends at once: a step of a workflow takes everything it started with it
//   --wait=60     no run: waits up to 60 minutes for the run in the background, for the uploads in between
// It only runs on a computer that GitHub starts for one job (.github/workflows/capacity.yml), never on a PC of the team:
// it uses the ports of the real kiosk, so the checks the servers make of each other find what they find at the centre.
// The rows go to backend/data/load-lab/long-<leg>.jsonl; scripts/load-lab/growth.js reads them and says what grew.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn, spawnSync } = require('child_process');
const lab = require('./load-lab/lab');
const steady = require('./load-lab/steady');
const parts = require('./load-lab/parts');
const { Page } = require('./load-lab/pages');
const { ROOT, sleep, readOrNull } = parts;

const PORT = 3000; // and 3003 for the kiosk server, as on the kiosk PC
const OUT = path.join(ROOT, 'backend', 'data', 'load-lab');
const PROBE = path.join(__dirname, 'load-lab', 'long-probe.js');
const MINUTE = 60000;

const ADMIN_PAGES = ['dashboard', 'maintenance', 'twin', 'walk'];
const LEGS = {
    // about 30 times the visitors of a busy day and an admin who asks for everything: what grows with each request
    servers: { load: 'busy', pages: [] },
    // the screens of the centre with about one sign off a minute, a burst every half hour and a quiet stretch. Three runs, because
    // a runner draws the pages with its processors: the 3D wall and the tablet, the 2D wall (a kiosk shows either of the two) and
    // the pulse page, and the pages of an admin
    day: { load: 'day', wall: '3d', pages: ['wall', 'tablet'] },
    wall2d: { load: 'day', wall: '2d', pages: ['wall', 'pulse'] },
    admin: { load: 'day', wall: '3d', pages: ADMIN_PAGES },
    // screens without a single visitor: what grows with time alone
    idle: { load: 'none', wall: '3d', pages: ['wall', 'tablet', 'dashboard', 'maintenance'] },
    // the wall that stays open for weeks, alone on its computer, so that it draws more often
    wall3d: { load: 'none', wall: '3d', pages: ['wall'] },
    // two experiments: the same screens with one setting of the kiosk changed. The 3D view goes once round the tree in ten minutes
    // and not in a day, and a leaf of the 2D tree stays light for half an hour and not for a day
    turn: { load: 'none', wall: '3d', pages: ['wall'], set: { tree3dParameters: { orbitSeconds: 600 } } },
    tint: { load: 'day', wall: '2d', pages: ['wall', 'pulse'], set: { badgeLeafStyles: { tintDurationHours: 0.5 } } },
    // one hour over the last day of the year: the kiosk opens by its policy, a UTC day ends (8 am in Singapore), then the PC
    // is found at a quarter to twelve at night, the policy closes the kiosk, and midnight brings a new day, month and year
    newyear: { load: 'brisk', wall: '3d', pages: ['wall', 'tablet', 'pulse', 'dashboard'], clock: [[0, '2026-12-31T07:40:00+08:00'], [30, '2026-12-31T23:45:00+08:00']],
        policies: [{ id: 1, schedule_name: 'Opening hours', action: 'active', schedule_type: 'daily', start_time: '07:50', end_time: '23:50', is_active: true }] },
    // two short runs that are the same but for the leak on purpose
    proof: { load: 'brisk', wall: '2d', pages: ['pulse', 'dashboard'] },
    'proof-leak': { load: 'brisk', wall: '2d', pages: ['pulse', 'dashboard'], leak: 'requests,connections,timers', pageLeak: ['pulse'] },
};
const SIZES = { wall: [1920, 1080], tablet: [1280, 800], pulse: [1920, 1080] };
const SCALE = 0.25, ADMIN_SCALE = 0.5; // painted with a sixteenth and a quarter of the pixels: a runner has no graphics card
const LOADS = {
    none: { everyMs: 0 },
    day: { everyMs: MINUTE, burst: true, quiet: [0.45, 0.6], devices: 3 },
    busy: { everyMs: 2000, quiet: [0.85, 1], devices: 12, smallPhoto: true, admin: true },
    brisk: { everyMs: 5000, devices: 3, smallPhoto: true, admin: true },
};
// what an admin page asks for, without the downloads
const ADMIN_READS = ['dashboard', 'feedback-stats', 'visitor-trends', 'feedback', 'archive', 'archive/stats', 'users', 'overlays', 'questions', 'audit-logs', 'saved-themes',
    'vips', 'form-ui', 'countdown-management', 'server-schedules', 'server/mode', 'server/status', 'server/automation', 'kiosk-status', 'parameters', 'lost-found-reports',
    'flagged-feedback', 'feedback-insight-summary', 'leaf-pledge-trends', 'ai-settings', 'aiops/status', 'aiops/incidents', 'aiops/processes', 'aiops/reliability',
    'visitor-archive/overview', 'visitor-archive/runs', 'visitor-archive/unused-photos', 'assets', 'dashboard/layout', 'email/status', 'hardware/overview', 'hardware/live', 'hardware/series',
    'health', 'health/history', 'health/layout', 'maintenance/status', 'maintenance/overview', 'maintenance/local', 'maintenance/windows', 'maintenance/resources',
    'twin/traces', 'twin/usual'].map((one) => `/api/admin/${one}`);
// what the live twin asks for when somebody plays back the last ten minutes
const playback = () => `/api/admin/maintenance/playback?from=${Date.now() - 10 * MINUTE}&to=${Date.now()}`;

const arg = (name, fallback) => {
    const found = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
    return found ? found.slice(name.length + 3) : fallback;
};
const legName = arg('leg', 'proof');
const minutes = Number(arg('minutes', 10));
const everyMs = Number(arg('every', minutes >= 60 ? 60 : 15)) * 1000;
const warmUp = Number(arg('warm-up', minutes >= 120 ? 45 : 3));
const leg = Object.hasOwn(LEGS, legName) ? LEGS[legName] : null;
const outFile = (end) => path.join(OUT, `long-${leg ? legName : 'unknown'}${end}`);
// the time on a clock that never jumps: the newyear leg sets the runner's own clock
const now = () => performance.timeOrigin + performance.now();
const say = (text) => console.log(`${new Date(now()).toISOString().slice(11, 19)} ${text}`);

// --- the two other ways to call this script: a step of the workflow that starts the run, and one that waits, so the rows can be
// uploaded in between
function startInBackground() {
    fs.mkdirSync(OUT, { recursive: true });
    const [out, err] = ['-output.log', '-errors.log'].map((end) => fs.openSync(outFile(end), 'a'));
    const child = spawn(process.execPath, process.argv.slice(1).filter((a) => a !== '--background'), { detached: true, stdio: ['ignore', out, err], windowsHide: true });
    child.unref();
    say(`${legName}: started as process ${child.pid}`);
}
async function waitForRun(waitMinutes) {
    const end = now() + waitMinutes * MINUTE;
    let done = null;
    // a run that wrote nothing for 25 minutes is gone (a comparison of snapshots takes minutes, a row at most one)
    const silent = () => { const times = ['.jsonl', '-output.log'].map((f) => { try { return fs.statSync(outFile(f)).mtimeMs; } catch { return 0; } }); return Date.now() - Math.max(...times) > 25 * MINUTE; };
    while (!done && now() < end && !silent()) { await sleep(5000); done = readOrNull(outFile('-done.json'), true); }
    const rows = parts.readLines(outFile('.jsonl'));
    say(`${legName}: ${rows.length} rows, ${done ? `finished${done.error ? ` with an error: ${done.error}` : ''}` : silent() ? 'but it wrote nothing for 25 minutes: it is gone' : 'still running'}`);
    process.exit(0);
}

// --- one reading of everything
function ask(server, message, waitMs = 60000) {
    return new Promise((resolve) => {
        if (server.exited !== null || !server.child.connected) return resolve(null);
        const id = crypto.randomUUID();
        const done = (answer) => { clearTimeout(timer); server.child.off('message', hear); resolve(answer); };
        const hear = (answer) => { if (answer && answer.id === id) done(answer); };
        const timer = setTimeout(() => done(null), waitMs);
        server.child.on('message', hear);
        server.child.send({ ...message, id });
    });
}

// one slow page must not keep the row of all the others
function within(ms, work) {
    let timer;
    return Promise.race([work, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer));
}

// memory, handles and threads the way Windows counts them, for all processes at once: { pid: { handles, threads, privateMb, rssMb } }
function fromWindows(pids) {
    const script = `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1} {2} {3} {4}' -f $_.Id, $_.HandleCount, $_.Threads.Count, $_.PrivateMemorySize64, $_.WorkingSet64 }; `
        + "Get-Process mysqld -ErrorAction SilentlyContinue | ForEach-Object { 'mysqld {0} {1} {2} {3}' -f $_.HandleCount, $_.Threads.Count, $_.PrivateMemorySize64, $_.WorkingSet64 }";
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 40000 }, (error, stdout) => {
            resolve(lab.processList(stdout));
        });
    });
}

const powershell = (script) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });

// The browsers get half of the processors and no more, or the drawing would leave nothing for the servers and the database.
// Each process is told once; the process that draws takes all processors and a higher priority when it starts
const told = new Set();
function keepToHalf(kinds) {
    const pids = Object.values(kinds).flat().filter((pid) => !told.has(pid)), n = os.cpus().length;
    if (!pids.length) return;
    const half = 2 ** n - 2 ** Math.floor(n / 2);
    powershell(`Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessorAffinity = ${half}; $_.PriorityClass = 'BelowNormal' }`);
    pids.forEach((pid) => told.add(pid));
}

// only on the runner, which is thrown away afterwards (main refuses every other computer). A running Node reads the clock of
// Windows again once a minute at the latest, so a jump forward reaches this process and the servers a little later
async function setClock(at) {
    const done = powershell(`Stop-Service w32time -Force -ErrorAction SilentlyContinue; Set-Date -Date ([DateTimeOffset]::FromUnixTimeMilliseconds(${Math.round(at)}).LocalDateTime) | Out-Null`);
    if (done.status !== 0) throw new Error(`the clock could not be set: ${done.error || String(done.stderr).slice(0, 200)}`);
    say(`the clock of the runner is now ${new Date(at).toISOString()}`); // also a sign of life with the new time for the step that waits
    const set = now(), off = () => Math.abs(Date.now() - at - (now() - set));
    while (off() > 30000 && now() - set < 90000) await sleep(1000);
    if (off() > 30000) throw new Error('the clock was set, but this process still reads another time');
}

function folder(dir) {
    let files = 0, bytes = 0;
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true, recursive: true }); } catch { /* not made yet */ }
    for (const entry of list) {
        if (!entry.isFile()) continue;
        try { bytes += fs.statSync(path.join(entry.parentPath, entry.name)).size; files++; } catch { /* it went away */ }
    }
    return { files, mb: Math.round(bytes / 10485.76) / 100 };
}

const STATUS = { Threads_connected: 'connected', Threads_running: 'running', Prepared_stmt_count: 'prepared', Open_tables: 'openTables', Aborted_clients: 'abortedClients' };
async function databaseReading(conn, withTables) {
    const [rows] = await conn.query(`SHOW GLOBAL STATUS WHERE Variable_name IN (${Object.keys(STATUS).map((n) => `'${n}'`).join(',')})`);
    const out = Object.fromEntries(rows.map((r) => [STATUS[r.Variable_name], Number(r.Value)]));
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM feedback');
    out.signOffs = Number(n);
    if (withTables) {
        await conn.query('SET SESSION information_schema_stats_expiry = 0');
        const [tables] = await conn.query('SELECT TABLE_NAME AS name, DATA_LENGTH + INDEX_LENGTH AS bytes FROM information_schema.tables WHERE table_schema = DATABASE()');
        out.mb = Math.round(tables.reduce((s, t) => s + Number(t.bytes), 0) / 104857.6) / 10;
        out.rows = {};
        for (const { name } of tables) { const [[{ c }]] = await conn.query('SELECT COUNT(*) AS c FROM ??', [name]); if (Number(c)) out.rows[name] = Number(c); }
    }
    return out;
}

// --- the admin account of the run: a random password, only in this process and hashed in the runner's own database
async function makeAdmin(conn) {
    const account = { username: `longrun_${crypto.randomBytes(3).toString('hex')}`, word: crypto.randomBytes(18).toString('base64url') };
    const hash = await require('bcrypt').hash(account.word, 10);
    await conn.query('INSERT INTO admin_users (username, full_name, password_hash, role) VALUES (?, ?, ?, ?)', [account.username, 'Long run lab', hash, 'system_admin']);
    return account;
}

/* global document */ // signIn runs in the browser
function signIn(name, word) {
    document.getElementById('username').value = name;
    document.getElementById('password').value = word;
    document.getElementById('login-form').requestSubmit();
}
async function openAdminPage(page, name, account) {
    await page.start({ url: `https://127.0.0.1:${PORT}/admin`, width: 1440, height: 900, scale: ADMIN_SCALE });
    keepToHalf(await page.processes());
    await enterAdminPage(page, name, account);
}
async function enterAdminPage(page, name, account) {
    if (!await page.until("!!document.getElementById('login-form') && typeof handleLogin === 'function'", 60000)) throw new Error('the sign in card did not show');
    await sleep(1500);
    await page.run(signIn, account.username, account.word);
    if (!await page.until("!!sessionStorage.getItem('loggedUser')", 60000)) throw new Error('the sign in did not work');
    await sleep(3000);
    if (name === 'maintenance' || name === 'twin') await page.evaluate("showPage('maintenance')");
    if (name === 'twin') {
        const button = 'document.querySelector(\'[data-view="twin"]\')';
        if (!await page.until(`!!${button}`, 60000)) throw new Error('the Live twin button did not show');
        await page.evaluate(`${button}.click(); ${button}.scrollIntoView()`);
    }
}

// one more part of the way through every page of the sidebar, back on the Dashboard before the reading
async function walkOn(page, state) {
    if (!state.keys) state.keys = await page.evaluate("[...new Set([...document.querySelectorAll('.nav-item')].map((a) => (/showPage\\('([^']+)'\\)/.exec(a.getAttribute('onclick') || '') || [])[1]).filter(Boolean))]");
    for (let i = 0; i < 4; i++) {
        const key = state.keys[state.at++ % state.keys.length];
        await page.evaluate(`document.querySelector('.nav-item[onclick*="showPage(\\'${key}\\')"]').click()`);
        await sleep(2500);
    }
    await page.evaluate("showPage('dashboard')");
    state.rounds = Math.floor(state.at / state.keys.length);
}

// --- the visitors
function visitors(ctx, load, isQuiet) {
    const tablets = Array.from({ length: load.devices || 0 }, (_, i) => ({ localAddress: `127.0.0.${21 + i}`, jar: {} }));
    const counts = { ok: 0, failed: 0, sent: 0, times: [], kinds: {} };
    let stop = false;
    const going = new Set();
    const send = async (n) => {
        // one in three signs off on a phone: another address and a browser that never comes back. The others take turns at the tablets
        const phone = n % 3 === 2;
        const device = phone ? { localAddress: `127.0.${1 + (Math.floor(n / 250) % 250)}.${1 + (n % 250)}`, jar: {} } : tablets[(n - Math.floor(n / 3)) % tablets.length];
        const agent = new ctx.lib.Agent({ keepAlive: true, maxSockets: 1, ca: ctx.ca });
        counts.sent++;
        const result = await parts.visitor(ctx, { name: `${lab.NAME_PREFIX} ${ctx.run} ${n}`, email: `${ctx.run}.${n}@${lab.MAIL_DOMAIN}`, ...device, agent });
        agent.destroy();
        if (result.ok) { counts.ok++; counts.times.push(result.ms.total); return; }
        counts.failed++;
        const why = `${result.failedAt}: ${result.kind}`;
        counts.kinds[why] = (counts.kinds[why] || 0) + 1;
    };
    const start = (n) => { const one = send(n).catch((e) => { counts.failed++; counts.kinds[e.message] = 1; }).finally(() => going.delete(one)); going.add(one); };
    const run = (async () => {
        let n = 0;
        let lastBurst = now();
        while (!stop) {
            const wait = load.everyMs * (0.5 + Math.random());
            for (let slept = 0; slept < wait && !stop; slept += 250) await sleep(250);
            if (stop || isQuiet() || going.size > 20) continue;
            start(n++);
            if (load.burst && now() - lastBurst > 30 * MINUTE) { lastBurst = now(); for (let i = 0; i < 12; i++) { start(n++); await sleep(1000); } }
        }
    })();
    return {
        counts,
        // what happened since the last row
        take: () => { const { times } = counts; counts.times = []; return { ok: counts.ok, failed: counts.failed, typicalMs: lab.percentile(times, 0.5), slowestMs: lab.percentile(times, 1), n: times.length }; },
        close: async () => { stop = true; await run; await Promise.all(going); },
    };
}

// an admin who signs in again every ten minutes, asks for everything, and opens the two live streams and leaves them again
function busyAdmin(main, kiosk, account) {
    let stop = false;
    const counts = { asked: 0, refused: {} };
    const stream = (server, route, jar) => new Promise((resolve) => {
        const lib = server.base.startsWith('https:') ? require('https') : require('http');
        const headers = { Accept: 'text/event-stream', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
        const req = lib.get(`${server.base}${route}`, { ca: server.ca, headers }, (res) => { res.resume(); setTimeout(() => { req.destroy(); resolve(); }, 8000); });
        req.on('error', () => resolve());
    });
    const run = (async () => {
        while (!stop) {
            const jar = {}, localAddress = '127.0.0.99', until = now() + 10 * MINUTE;
            await main.call('POST', '/api/admin/login', { body: { username: account.username, password: account.word }, jar, localAddress });
            while (!stop && now() < until) {
                for (const route of [...ADMIN_READS, playback()]) {
                    if (stop) break;
                    const r = await main.call('GET', route, { jar, localAddress, raw: true, timeoutMs: 20000 });
                    counts.asked++;
                    const refused = `${route.split('?')[0]} ${r.status}`;
                    if (r.status !== 200) counts.refused[refused] = (counts.refused[refused] || 0) + 1;
                    await sleep(400);
                }
                await Promise.all([stream(kiosk, '/api/tree/events', {}), stream(main, '/api/admin/twin/events', jar), kiosk.call('GET', '/api/tree', { raw: true }), kiosk.call('GET', '/api/pulse/summary', { raw: true })]);
            }
            await main.call('POST', '/api/admin/logout-audit', { body: {}, jar, localAddress });
        }
    })();
    return { counts, close: async () => { stop = true; await run; } };
}

async function main() {
    const env = process.env;
    const problems = lab.refusals({ port: PORT, env });
    if (!lab.onHostedRunner(env)) problems.push('The long run only runs on a computer that GitHub starts for one job (Actions, Capacity). A PC of the team can be a kiosk PC, and this run uses the ports of the kiosk.');
    if (!leg) problems.push(`There is no leg "${legName}": ${Object.keys(LEGS).join(', ')}.`);
    if (!(minutes >= 5 && minutes <= 340) || !(everyMs >= 5000)) problems.push('--minutes is 5 to 340 and --every at least 5 seconds.');
    if (problems.length) { console.error('The long run did not start:\n- ' + problems.join('\n- ')); process.exit(1); }

    fs.mkdirSync(OUT, { recursive: true });
    const startedAt = now();
    const endAt = startedAt + minutes * MINUTE;
    const load = LOADS[leg.load];
    const meta = { leg: legName, minutes, everyMs, warmUpMinutes: warmUp, startedAt: new Date(startedAt).toISOString(), load: leg.load, wall: leg.wall || null, pages: leg.pages, set: leg.set || null, leak: leg.leak || null, pageLeak: leg.pageLeak || null, notes: [] };
    const saveMeta = () => fs.writeFileSync(outFile('-meta.json'), JSON.stringify(meta, null, 1));
    let conn = null, load1 = null, admin = null, error = null;
    const servers = [], pages = new Map();
    try {
        conn = await parts.labDb(env);
        meta.header = await lab.runHeader({ root: ROOT, conn });
        const defaults = path.join(ROOT, 'backend', 'config', 'defaults', 'parametersConfig.json');
        const parameters = JSON.parse(fs.readFileSync(defaults, 'utf8'));
        parameters.treeParameters.treeDisplayMode = leg.wall || '3d';
        for (const [part, values] of Object.entries(leg.set || {})) parameters[part] = { ...parameters[part], ...values };
        const policies = leg.policies && { 'kiosk-schedules.json': { schedules: leg.policies, last_updated: null }, 'server-control-mode.json': { mode: 'auto', updated_by: 'long run lab', last_updated: null } };
        // a mail account that exists nowhere: a letter is made for each visitor until the kiosk's own limit for a day, and the guard
        // writes it down instead of sending it
        const mail = { provider: 'custom', senderEmail: `long-run@${lab.MAIL_DOMAIN}`, custom: { host: '127.0.0.1', port: 2525, secure: false, user: 'long-run', pass: crypto.randomBytes(12).toString('hex') } };
        const copy = parts.makeCopy({ pages: true, settings: { 'parametersConfig.json': parameters, 'emailConfig.json': mail, ...policies } });
        const clock = (leg.clock || []).map(([at, to]) => ({ at: startedAt + at * MINUTE, to }));
        const moveClock = async () => { while (clock.length && now() >= clock[0].at) await setClock(Date.parse(clock.shift().to)); };
        await moveClock();
        const secrets = { secret: crypto.randomBytes(32).toString('hex'), key: crypto.randomBytes(32).toString('hex') };
        const envOf = (one) => Object.assign(lab.serverEnv({ env, port: PORT, kioskPort: lab.kioskPortOf(PORT), nodePath: path.join(ROOT, 'node_modules'), files: one.files, ...secrets }), {
            // as on the kiosk PC. What the automation could start by itself is stopped by the guard
            KIOSK_AUTOMATION: 'on', EMAIL_LOOKUP_FILL: 'on',
            GITHUB_ACTIONS: env.GITHUB_ACTIONS, RUNNER_ENVIRONMENT: env.RUNNER_ENVIRONMENT, LOAD_LAB_SAMPLE_MS: '10000', LOAD_LAB_LEAK: leg.leak || '',
        });
        const plan = lab.serverPlan({ copy, port: PORT });
        await parts.startServers({ plan, copy, envOf, dbName: env.DB_NAME, servers, preload: [PROBE], ipc: true });
        const [mainServer, kiosk] = servers;
        const kit = await parts.visitorKit({ conn, copy });
        if (load.smallPhoto) kit.photo = `data:image/png;base64,${(await require('sharp')(Buffer.from(kit.photo.split(',')[1], 'base64')).resize(320, 180).png().toBuffer()).toString('base64')}`;
        const account = await makeAdmin(conn);
        say(`${legName}: both servers answer, database ${env.DB_NAME}, photo ${kit.photoKb} KB`);

        for (const name of leg.pages) {
            const page = new Page(name);
            pages.set(name, page);
            try {
                if (ADMIN_PAGES.includes(name)) await openAdminPage(page, name, account);
                else {
                    const [width, height] = SIZES[name];
                    const url = { wall: leg.wall === '2d' ? `${kiosk.base}/tree` : `${kiosk.base}/3dTree`, tablet: `${mainServer.base}/feedback`, pulse: `${kiosk.base}/pulse` }[name];
                    await page.start({ url, width, height, scale: SCALE, leak: (leg.pageLeak || []).includes(name) });
                    keepToHalf(await page.processes());
                }
                say(`page ${name} is open`);
            } catch (e) { page.gone = page.gone || `it did not open: ${e.message}`; meta.notes.push(`${name}: ${page.gone}`); say(`page ${name}: ${page.gone}`); }
        }

        const measureFrom = now() + warmUp * MINUTE;
        meta.measureFrom = new Date(measureFrom).toISOString();
        // a snapshot itself takes memory in the process it looks into: the first ones come well before the measuring, so that is over
        const snapFrom = measureFrom - Math.min(12, warmUp / 2) * MINUTE;
        saveMeta();
        const share = () => (now() - measureFrom) / Math.max(1, endAt - measureFrom);
        const isQuiet = () => !!load.quiet && share() >= load.quiet[0] && share() < load.quiet[1];
        const ctx = { base: mainServer.base, ca: mainServer.ca, call: mainServer.call, lib: mainServer.lib, run: `r${crypto.randomBytes(3).toString('hex')}`, ...kit, wall: { expect() {}, replied() {}, forget() {} } };
        if (load.everyMs) load1 = visitors(ctx, load, isQuiet);
        if (load.admin) admin = busyAdmin(mainServer, kiosk, account);

        // two snapshots of every process, one near the end of the warm up and one at the end
        const processes = () => [...servers.map((s) => ['server', s.name, s]), ...[...pages].filter(([, p]) => !p.gone).map(([name, p]) => ['page', name, p])];
        const snapshots = async (when) => {
            for (const [kind, name, one] of processes()) {
                const file = path.join(copy, `${kind}-${name}-${when}.heapsnapshot`);
                try {
                    if (kind === 'page') await one.snapshot(file);
                    else { const answer = await ask(one, { lab: 'snapshot', file }, 180000); if (!answer || answer.error) throw new Error(answer ? answer.error : 'no answer'); }
                } catch (e) { fs.rmSync(file, { force: true }); meta.notes.push(`snapshot of ${name} (${when}): ${e.message}`); }
            }
        };

        let cpus = os.cpus(), number = 0, snapped = false, pictured = false;
        const walk = { at: 0 };
        for (let next = now(); now() < endAt; next += everyMs) {
            if (next > now()) await sleep(next - now());
            await moveClock();
            if (servers.every((s) => s.exited !== null)) throw new Error('both servers ended');
            if (!snapped && now() >= snapFrom) { snapped = true; await snapshots('first'); say('first snapshots taken'); next = now(); }
            const began = now();
            const row = { t: Math.round(began), ...(leg.clock ? { clock: new Date().toISOString() } : {}), minute: Math.round((began - startedAt) / 6000) / 10, warm: began < measureFrom, quiet: isQuiet(), server: {}, page: {}, os: {} };
            for (const [name, page] of pages) {
                if (page.gone) { row.page[name] = { gone: page.gone }; continue; }
                try {
                    row.page[name] = await within(50000, (async () => {
                        if (page.signedOut) await enterAdminPage(page, name, account);
                        if (ADMIN_PAGES.includes(name)) await page.stir();
                        if (name === 'walk') await walkOn(page, walk);
                        return page.reading();
                    })());
                    page.signedOut = ADMIN_PAGES.includes(name) && !row.page[name].signedIn;
                    if (name === 'walk') row.page[name].rounds = walk.rounds;
                } catch (e) { row.page[name] = { late: e.message.slice(0, 120) }; }
            }
            for (const server of servers) {
                const answer = await ask(server, { lab: 'reading' });
                row.server[server.name] = server.exited !== null ? { gone: `it ended (code ${server.exited})` } : answer ? answer.reading || { late: answer.error } : { late: 'no answer in 60 s' };
            }
            const kinds = {};
            for (const [name, page] of pages) if (!page.gone) { try { kinds[name] = await page.processes(); keepToHalf(kinds[name]); } catch { /* the next row */ } }
            const pids = [...servers.map((s) => s.child.pid), ...Object.values(kinds).flatMap((k) => Object.values(k).flat())];
            const seen = await fromWindows(pids);
            for (const server of servers) row.os[server.name] = seen[server.child.pid] || null;
            row.os.mysqld = seen.mysqld || null;
            for (const [name, byKind] of Object.entries(kinds)) {
                const sum = (list, key) => lab.sumOver(seen, list, key);
                const all = Object.values(byKind).flat();
                Object.assign(row.page[name] || {}, { privateMb: sum(all, 'privateMb'), rendererMb: sum(byKind.renderer, 'privateMb'), gpuMb: sum(byKind.GPU, 'privateMb'), handles: sum(all, 'handles'), processes: all.length, cpuSeconds: pages.get(name).cpuSeconds });
            }
            try { row.db = await databaseReading(conn, number % 10 === 0); } catch (e) { row.db = { late: e.message.slice(0, 120) }; }
            row.files = { logs: folder(path.join(copy, 'logs')), data: folder(path.join(copy, 'backend', 'data')), cache: folder(path.join(copy, 'backend', 'cache')), uploads: folder(path.join(copy, 'uploads')),
                output: { mb: Math.round(servers.reduce((n, s) => n + (fs.statSync(s.log).size || 0), 0) / 10485.76) / 100 } };
            if (load1) row.signOff = load1.take();
            row.letters = parts.readLines(plan[0].files.mail).length; // the kiosk itself stops after 450 in 24 hours
            if (admin) row.adminAsked = admin.counts.asked;
            const cpusNow = os.cpus();
            row.pc = { cpu: steady.cpuShare(cpus, cpusNow), freeMb: Math.round(os.freemem() / 1048576) };
            cpus = cpusNow;
            row.tookMs = Math.round(now() - began);
            fs.appendFileSync(outFile('.jsonl'), JSON.stringify(row) + '\n');
            if (!pictured && number >= 2) {
                pictured = true;
                for (const [name, page] of pages) if (name !== 'wall' || leg.wall !== '3d') { try { await page.picture(outFile(`-${name}.jpg`)); } catch (e) { meta.notes.push(`${name}: no picture (${e.message})`); } }
            }
            if (number++ % 15 === 0) say(`row ${number}: main ${row.server.main.after ? row.server.main.after.heapMb : '?'} MB heap, ${row.db.signOffs} sign offs, ${row.db.connected} connections, reading took ${row.tookMs} ms`);
        }
        await snapshots('last');
        // the 3D tree needs minutes for one picture without a graphics card: now nothing waits for it
        if (leg.wall === '3d' && pages.has('wall') && !pages.get('wall').gone) { try { await pages.get('wall').picture(outFile('-wall.jpg'), 420000); } catch (e) { meta.notes.push(`wall: no picture at the end (${e.message})`); } }
        // the comparison needs much memory for a moment, so each one is its own process
        for (const [kind, name] of processes()) {
            const [first, last] = ['first', 'last'].map((when) => path.join(copy, `${kind}-${name}-${when}.heapsnapshot`));
            if (!fs.existsSync(first) || !fs.existsSync(last)) continue;
            const done = spawnSync(process.execPath, ['--max-old-space-size=9000', path.join(__dirname, 'load-lab', 'heap.js'), first, last, outFile(`-heap-${kind}-${name}.json`)], { encoding: 'utf8', timeout: 180000 });
            if (done.status !== 0) meta.notes.push(`the snapshots of ${name} could not be compared: ${String(done.stderr || done.error || '').slice(-200)}`);
            fs.rmSync(first, { force: true }); fs.rmSync(last, { force: true });
        }
        const lines = servers.flatMap((s) => parts.readLines(s.files.samples));
        meta.blocked = [...new Set(lines.filter((s) => s.blocked).map((s) => `${s.blocked}:${s.port}`))];
        meta.programmesBlocked = [...new Set(lines.filter((s) => s.refusedRun).map((s) => s.refusedRun))];
        meta.mailRecorded = parts.readLines(plan[0].files.mail).length;
        for (const s of servers) fs.copyFileSync(s.log, outFile(`-${s.name}.log`));
    } catch (e) { error = e; meta.error = e.message; console.error(`The long run stopped: ${e.stack}`); }
    if (load1) { meta.visitors = { ...load1.counts, times: undefined }; await load1.close().catch(() => {}); }
    if (admin) { meta.adminReads = admin.counts; await admin.close().catch(() => {}); }
    if (leg.clock) { try { await setClock(now()); } catch (e) { meta.notes.push(e.message); } }
    for (const page of pages.values()) { try { await page.close(); } catch { /* it is gone */ } }
    await parts.stopServers(servers);
    if (conn) await conn.end().catch(() => {});
    meta.endedAt = new Date(now()).toISOString();
    saveMeta();
    fs.writeFileSync(outFile('-done.json'), JSON.stringify({ error: error && error.message, rows: parts.readLines(outFile('.jsonl')).length }));
    say(error ? 'finished with an error' : 'finished');
    process.exit(error ? 1 : 0);
}

if (arg('wait')) waitForRun(Number(arg('wait')));
else if (process.argv.includes('--background')) startInBackground();
else main();
// <Jun Kai end>
