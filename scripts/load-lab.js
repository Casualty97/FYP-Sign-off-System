#!/usr/bin/env node
// Owner: Role 3, Jun Kai.
// Visitor load lab: how many tablets can sign visitors off at the same time before the kiosk slows down or fails,
// and which part slows down first (the save line, the database save, the photo uploads or the tree update).
//   npm run load:lab                      1, 2 and 4 tablets at once, 10 visitors each
//   npm run load:lab -- --full            1, 2, 4, 8, 16, 32 and 40 tablets (stops early when it gets too slow)
//   npm run load:lab -- --steps=1,8,40    your own steps;  --per-tablet=25  visitors per tablet (1 to 500);  --port=3191
//   --repeat=3      run the whole list of steps 3 times (1 to 5), to see how much the numbers change between runs
//   --warm-up=5     visitors sent on one tablet before the first step and left out of the result (0 to 20, default 3)
//   --no-recovery   skip the recovery step (the first step's load again, 10 s after the last step)
// A slowest 5% (p95) needs at least 100 sign offs in a step and a typical time (p50) at least 10.
// It never touches the real kiosk. It refuses to start unless DB_NAME names a test database (ending in _citest or
// _loadlab) and the port is not 3000 or 3003, then runs its own server from a throwaway copy of the backend in the
// temp folder, bound to this PC only, with mail replaced by a recorder (scripts/load-lab/guard.js). The database
// login comes only from DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME in the shell; backend/.env is not read.
// Each tablet sends from its own 127.x address, so the per address limits count it as its own tablet. Afterwards
// every visitor the run made is deleted again, the server is stopped and the copy is removed, also after Ctrl+C.
// The result is printed and saved in backend/data/load-lab/.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const lab = require('./load-lab/lab');
const steady = require('./load-lab/steady');
const { ROOT, COPY_PREFIX, sleep, readLines, portFree, waitFor, makeCopy, removeCopy, visitor, visitorKit, startServers, stopServers, labDb,
    tracesOf, savedRows, cleanUp } = require('./load-lab/parts');

const { LEAF_WAIT_MS } = lab;

const arg = (name) => {
    const found = process.argv.slice(2).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!found) return undefined;
    return found.includes('=') ? found.slice(found.indexOf('=') + 1) : true;
};
const port = Number(arg('port') || lab.DEFAULT_PORT);
const { options, problems: optionProblems } = lab.runOptions(arg);
const { steps, perTablet } = options;
const schedule = lab.runSchedule(options);

let stopping = false;
process.on('SIGINT', () => {
    if (stopping) return;
    stopping = true;
    console.log('\nCtrl+C: finishing the requests that are on their way, then cleaning up...');
});

// One wall screen, as the real 2D and 3D walls do it: one live events connection to the kiosk server, and the leaves
// fetched again whenever it says the tree changed. Reports when each expected visitor's name first shows up.
function wallWatcher(base, ca, call) {
    const book = lab.wallBook();
    let fetching = false;
    let again = false;
    let stream = null;
    let closed = false;
    const look = async () => {
        if (fetching) { again = true; return; }
        fetching = true;
        do {
            again = false;
            const r = await call('GET', '/api/tree', { raw: true, timeoutMs: 30000 });
            if (r.status === 200) book.look(r.text, Date.now());
        } while (again && !closed);
        fetching = false;
    };
    const open = () => {
        if (closed) return;
        const lib = base.startsWith('https:') ? https : http;
        stream = lib.get(`${base}/api/tree/events`, { ca, headers: { Accept: 'text/event-stream' } }, (res) => {
            res.setEncoding('utf8');
            res.on('data', (chunk) => { if (/event: tree/.test(chunk)) look(); });
            res.on('end', () => { if (!closed) setTimeout(open, 3000); });
        });
        stream.on('error', () => { if (!closed) setTimeout(open, 3000); });
    };
    const fallback = setInterval(() => { if (book.waiting()) look(); }, 10000); // the walls' own timed check
    open();
    return {
        expect: book.expect,
        replied: book.replied,
        forget: book.forget,
        leafMs: book.leafMs,
        pending: book.waiting,
        close: () => { closed = true; clearInterval(fallback); if (stream) stream.destroy(); },
    };
}

async function tablet(ctx, { seq, index, count }) {
    const agent = new ctx.lib.Agent({ keepAlive: true, maxSockets: 1, ca: ctx.ca });
    const out = [];
    try {
        for (let v = 1; v <= count && !stopping; v++) {
            const name = `${lab.NAME_PREFIX} ${ctx.run} s${seq}t${index + 1}v${v}`;
            const email = `${ctx.run}.s${seq}t${index + 1}v${v}@${lab.MAIL_DOMAIN}`;
            out.push(await visitor(ctx, { name, email, localAddress: lab.addressOf({ seq, index, visitor: v }), agent }));
        }
    } finally {
        agent.destroy();
    }
    return out;
}

const fmt = (s) => (s === null || s === undefined ? '-' : s >= 10000 ? `${Math.round(s / 1000)} s` : `${(s / 1000).toFixed(1)} s`);
// a p95 with too few numbers behind it is not shown: the column says how many there were instead
const fmtP95 = (spread) => (spread.p95 === null && spread.n ? `n=${spread.n}` : fmt(spread.p95));
const fmtP50 = (spread) => (spread.p50 === null && spread.n ? `n=${spread.n}` : fmt(spread.p50));


(async () => {
    const env = process.env;
    const problems = [...lab.refusals({ port, env }), ...optionProblems];
    for (const p of problems.length ? [] : [port, lab.kioskPortOf(port)]) {
        if (!(await portFree(p))) problems.push(`Port ${p} is already in use on this PC (the lab uses ${port} and ${lab.kioskPortOf(port)}). Pick another one with --port.`);
    }
    if (problems.length) {
        console.error('The load lab did not start:\n- ' + problems.join('\n- '));
        process.exit(1);
    }

    const run = `r${crypto.randomBytes(3).toString('hex')}`;
    const prefix = `${lab.NAME_PREFIX} ${run} `;
    const result = { run, startedAt: new Date().toISOString(), port, kioskPort: lab.kioskPortOf(port), database: env.DB_NAME, steps: [], perTablet,
        settings: lab.runSettings(options), notes: [] };
    // the header comes first, so even a run that fails to connect or start its servers says what it ran on
    result.header = await lab.runHeader({ root: ROOT });
    let conn = null;
    let copy = null;
    const servers = [];
    let wall = null;
    let pcTimer = null;
    let exitCode = 0;
    try {
        conn = await labDb(env);
        result.header = await lab.runHeader({ root: ROOT, conn });
        // a run that was stopped hard (closed window, killed process) could not clean up: its visitors and copy go now,
        // unless another lab is still running (its server writes a sample every 250 ms)
        const copies = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(COPY_PREFIX)).map((n) => {
            const dir = path.join(os.tmpdir(), n);
            const times = [dir, path.join(dir, 'samples.jsonl')].map((p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } });
            return { dir, lastActiveMs: Math.max(...times) };
        });
        const { live, stale } = lab.splitCopies(copies, Date.now());
        if (live.length) {
            console.log(`Another load lab looks like it is still running (${live.length} temp copy changed in the last ${lab.LIVE_COPY_MS / 60000} minutes), so nothing from earlier runs is cleaned up now.`);
        } else {
            const leftover = await cleanUp(conn, `${lab.NAME_PREFIX} `);
            for (const old of stale) removeCopy(old.dir);
            if (leftover.users || stale.length) {
                result.earlierRunCleanedUp = { visitors: leftover.users, copies: stale.length };
                console.log(`Cleaned up after an earlier run that was stopped: visitors ${leftover.users}, temp copies ${stale.length}.`);
            }
        }
        const [[{ n: questions }]] = await conn.query('SELECT COUNT(*) AS n FROM questions WHERE is_active = 1');
        const [[{ n: known }]] = await conn.query('SELECT COUNT(*) AS n FROM users WHERE email_encrypted IS NOT NULL');
        result.visitorsAlreadyInDb = Number(known);
        if (!Number(questions)) throw new Error(`${env.DB_NAME} has no active questions, so a sign off cannot be made`);

        // the anomaly checks would watch the lab's own load and ask a local model about it: off in the copy
        copy = makeCopy({ settings: { 'aiops-settings.json': { enabled: false } } });
        // the main server and the kiosk server, both from the copy and both under the guard, with the same random
        // key and secret (the real two servers share theirs too)
        const plan = lab.serverPlan({ copy, port });
        const files = plan[0].files;
        const kioskFiles = plan[1].files;
        const secrets = { secret: crypto.randomBytes(32).toString('hex'), key: crypto.randomBytes(32).toString('hex') };
        const envOf = (one) => lab.serverEnv({ env, port, kioskPort: lab.kioskPortOf(port), nodePath: path.join(ROOT, 'node_modules'), files: one.files, ...secrets });
        await startServers({ plan, copy, envOf, dbName: env.DB_NAME, servers });
        const [mainServer, kioskCall] = servers;
        result.guard = { mail: mainServer.guard.mail, network: mainServer.guard.network };
        const kit = await visitorKit({ conn, copy });
        const { photoKb, answers } = kit;
        result.photoKb = photoKb;
        const ctx = { base: mainServer.base, ca: mainServer.ca, call: mainServer.call, lib: mainServer.lib, run, ...kit };
        // the wall screens get the tree from the kiosk server, which checks the database for changes every 2 s
        ctx.wall = wall = wallWatcher(kioskCall.base, undefined, kioskCall.call);
        await sleep(5000); // the wall connects and the servers finish their start up work before the first visitor

        console.log(`Load lab ${run}: main server on 127.0.0.1:${port}, kiosk server (wall) on 127.0.0.1:${lab.kioskPortOf(port)}, database ${env.DB_NAME} (${result.visitorsAlreadyInDb} visitors with an email already in it), photo ${result.photoKb} KB.`);
        console.log(`Steps: ${steps.join(', ')} tablets at once, ${perTablet} visitors each, one after another without a pause${options.repeat > 1 ? `, the whole list ${options.repeat} times` : ''}.`);
        console.log(`A p50 needs at least ${lab.MIN_P50_SAMPLES} numbers and a p95 at least ${lab.MIN_P95_SAMPLES}; with fewer the column shows how many there were (n=...).\n`);
        console.log('round     tablets  signed off  failed  per min  sign off p50/p95   save line p95  db save p95  wall p95  peak CPU  loop delay  db waiting  visitors in db');
        // the whole PC once a second: the servers, MySQL and the tablets of the lab share it
        const pcReadings = [];
        let cpusBefore = os.cpus();
        pcTimer = setInterval(() => {
            const now = os.cpus();
            pcReadings.push({ t: Date.now(), cpu: steady.cpuShare(cpusBefore, now), freeMb: Math.round(os.freemem() / 1048576) });
            cpusBefore = now;
        }, 1000);
        const everyVisitor = [];
        // one round: its tablets at once, then the wall, the traces and the server samples of that round only
        const runRound = async (round) => {
            const startedAt = Date.now();
            const count = round.perTablet || perTablet;
            const lists = await Promise.all(Array.from({ length: round.tablets }, (_, index) => tablet(ctx, { seq: round.seq, index, count })));
            const endedAt = Date.now();
            const visitors = lists.flat();
            everyVisitor.push(...visitors);
            if (!stopping) await waitFor(() => !wall.pending(), LEAF_WAIT_MS, 250);
            for (const v of visitors) if (v.ok) v.leafMs = wall.leafMs(v.name);
            const traces = await tracesOf(conn, `${prefix}s${round.seq}t`);
            const samples = readLines(files.samples).filter((s) => s.t >= startedAt && s.t <= endedAt && s.cpu !== undefined);
            const step = lab.summariseStep({ tablets: round.tablets, visitors, startedAt, endedAt, traces, samples });
            step.tail = steady.tail(step.totalsMs);
            step.overTime = steady.overTime({ visitors, samples, startedAt, endedAt });
            step.pc = steady.pcLoad(pcReadings, startedAt, endedAt);
            step.leavesMissing = visitors.filter((v) => v.ok && !Number.isFinite(v.leafMs)).length;
            step.kioskPeakCpuPercent = readLines(kioskFiles.samples).filter((s) => s.t >= startedAt && s.t <= endedAt && Number.isFinite(s.cpu))
                .reduce((m, s) => Math.max(m, s.cpu), 0);
            return step;
        };
        const printRow = (label, step) => console.log([
            label.padEnd(9), String(step.tablets).padEnd(8), `${step.signedOff}/${step.visitors}`.padEnd(11), String(step.failed).padEnd(7), String(step.perMinute).padEnd(8),
            `${fmtP50(step.ms.total)} / ${fmtP95(step.ms.total)}`.padEnd(18), fmtP95(step.server.lineMs).padEnd(14), fmtP95(step.server.saveMs).padEnd(12),
            fmtP95(step.leafMs).padEnd(9), `${step.peak.cpuPercent}%`.padEnd(9), `${step.peak.loopDelayMs} ms`.padEnd(11), String(step.peak.dbWaiting).padEnd(11), String(step.visitorsInDb ?? ''),
        ].join(' '));
        await lab.runRounds({ schedule, repeat: options.repeat, runRound, sleep, isStopping: () => stopping, onRow: printRow, into: result });
        // at the very end, so a save that was still running when its tablet gave up is in the table by now
        try { result.rows = steady.rowsCheck({ visitors: everyVisitor, rows: await savedRows(conn, prefix), answersSent: Object.keys(answers).length }); } catch (e) { result.rows = { ok: false, error: e.message }; }
        if (!result.rows.ok) exitCode = 1;
        result.verdict = lab.verdict(result.steps, { recovery: result.recovery || null });
        const limit = readLines(files.samples).find((s) => Number.isFinite(s.dbLimit));
        result.dbPoolLimit = limit ? limit.dbLimit : null;
        result.settingsFiles = lab.fileHashes(path.join(copy, 'backend', 'data'));
        const mail = readLines(files.mail);
        const all = [...readLines(files.samples), ...readLines(kioskFiles.samples)];
        result.mailRecorded = mail.length;
        result.blockedConnections = all.filter((s) => s.blocked).map((s) => `${s.blocked}:${s.port}`);
        result.programmesBlocked = [...new Set(all.filter((s) => s.refusedRun).map((s) => s.refusedRun))];
        result.notes.push('The lab servers and the tablets run on the same PC, so they share its CPU.');
        result.notes.push(`The wall time runs from the sign off's reply to the moment the name is in the tree that the lab's kiosk server (port ${lab.kioskPortOf(port)}) gives a wall screen. That server checks the database for changes every 2 s, so up to 2 s of it is that check, as on the real wall.`);
        result.notes.push('Pledge sentiment used the built in rules (PLEDGE_SENTIMENT_MODE=rules), not the local model.');
        result.notes.push('The lab servers may not start programmes, so their GPU, process list and event log reads (nvidia-smi, PowerShell) fail straight away; the time those reads take on the real kiosk is not in these numbers.');
        result.notes.push('Each tablet sends its next visitor straight away; real visitors take a minute or more to fill the form, so this is the worst case.');
        result.notes.push('The lab server has its own random encryption key, so it cannot read the emails already in the test database. Its email lookup fill is off (EMAIL_LOOKUP_FILL=off), so it never rewrites the lookup of visitors it did not create; every returning visitor check therefore decrypts every stored email and never matches, which costs more than on the real kiosk, where the filled lookup skips most of them. That cost also grows with every sign off of the run, so a later round (a higher step, a later repeat, the recovery step) runs on a bigger table than an earlier one; the visitors in db column shows how big it was when each round started.');
    } catch (error) {
        result.error = error.message;
        exitCode = 1;
        console.error(`\nThe load lab stopped: ${error.message}`);
    } finally {
        clearInterval(pcTimer);
        if (wall) wall.close();
        if (conn) {
            try { result.cleanUp = await cleanUp(conn, prefix); } catch (e) { result.cleanUp = { error: e.message }; exitCode = 1; }
            await conn.end().catch(() => {});
        }
        await stopServers(servers);
        try { result.copy = removeCopy(copy); } catch (e) { result.copy = `not removed: ${e.message}`; }
        result.endedAt = new Date().toISOString();
        const outDir = path.join(ROOT, 'backend', 'data', 'load-lab');
        fs.mkdirSync(outDir, { recursive: true });
        const outFile = path.join(outDir, `${result.startedAt.replace(/[:.]/g, '-')}-${run}.json`);
        fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
        if (result.verdict) console.log(`\n${result.verdict}`);
        if (result.stoppedBecause) console.log(result.stoppedBecause);
        if (result.steps.length) console.log(steady.rowsLine(result.rows));
        if (result.cleanUp) console.log(result.cleanUp.error ? `Clean up failed: ${result.cleanUp.error}` : `Clean up: ${result.cleanUp.signOffs} sign offs and ${result.cleanUp.users} visitors deleted, ${result.cleanUp.left} left.`);
        if (result.mailRecorded !== undefined) console.log(`Mail recorded, not sent: ${result.mailRecorded}. Connections blocked: ${result.blockedConnections.length}${result.blockedConnections.length ? ` (${[...new Set(result.blockedConnections)].join(', ')})` : ''}.`);
        console.log(`Lab copy: ${result.copy}. Result: ${path.relative(ROOT, outFile)}`);
        process.exit(exitCode || (result.cleanUp && result.cleanUp.left ? 1 : 0));
    }
})();
// <Jun Kai end>
