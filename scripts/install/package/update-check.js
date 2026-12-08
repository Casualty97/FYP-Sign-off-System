// Owner: Role 3, Jun Kai.
// The Safe Update check of the command line installer (Install-Kiosk.ps1). It tries the visitor path steps (start
// screen, database, feedback questions) on the running version just before an update and on the new version right
// after it starts. When a step that worked before fails after the update, the installer puts the previous version back.
// It also keeps the notes of each update in the app's backend/data folder (note mode).
//   node update-check.js before --app <app folder> --port <admin port> --work <file> --from <build> --to <build>
//   node update-check.js after  --app <app folder> --port <admin port> --work <file> --from <build> --to <build>
//   node update-check.js note   --app <app folder> --work <file> --input <file>
// Exit codes: 0 done (after: passed, or nothing to compare with), 21 a step worked before and fails now (after only),
// anything else means the check could not run, and the installer never puts a version back for that.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');

const REGRESSION_EXIT = 21;
const HARD_STEPS = ['startScreen', 'database', 'questions'];
const STEP_NAMES = { startScreen: 'start screen', database: 'database', questions: 'feedback questions' };
const STEP_GUARD_MS = 6000;
const RETRY_AFTER_MS = 3000;
const DEADLINE_MS = 30000;
const HISTORY_FILE = 'update-checks.json';
const PUTBACK_FILE = 'update-putbacks.json';
const MAX_ENTRIES = 20;
const MAX_RECORDS = 10;
const TEST_POINT = 'check';
const FAILING = ['warn', 'down'];

const stateOf = (check, key) => (check && check.steps && check.steps[key] ? check.steps[key].state : 'unknown');
const text = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : null);

// The rule. A hard step that worked in the baseline and still fails after the retry is a regression. A baseline of
// another update (other from and to builds) or no baseline at all means nothing is compared. A step the check could
// not run ('unknown') never counts, so a fault in this check can never put a good update back.
function decide(before, after) {
    const failing = HARD_STEPS.filter((key) => FAILING.includes(stateOf(after, key)));
    const compared = Boolean(before && before.steps && after && before.from === after.from && before.to === after.to);
    const regressed = compared ? failing.filter((key) => stateOf(before, key) === 'ok') : [];
    let result = 'pass';
    if (regressed.length) result = 'regression';
    else if (!compared) result = 'not-compared';
    else if (!HARD_STEPS.every((key) => stateOf(after, key) === 'ok')) result = 'kept-failing';
    const summary = regressed.map((key) => `The ${STEP_NAMES[key]} worked before the update and failed after it (${after.steps[key].summary})`).join('. ') || null;
    return { result, regressed, failing, summary };
}

const describe = (steps, keys = HARD_STEPS) => keys.map((key) => `${STEP_NAMES[key]} ${steps[key].state}`).join(', ');

function readJson(file) {
    try {
        const raw = fs.readFileSync(file, 'utf8');
        return JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
    } catch {
        return null;
    }
}

// temp file + rename, retried while Windows still has the file open for a read by the server
function writeJson(file, data) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(tmp, file); return; } catch (error) {
            if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
                try { fs.unlinkSync(tmp); } catch { /* already gone */ }
                throw error;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    }
}

function appendCapped(file, key, item, max) {
    const saved = readJson(file);
    const list = saved && Array.isArray(saved[key]) ? saved[key] : [];
    list.push(item);
    writeJson(file, { [key]: list.slice(-max) });
}

function readArgs(argv) {
    const opts = { mode: argv[0] };
    for (let i = 1; i < argv.length; i += 2) {
        if (!String(argv[i]).startsWith('--') || argv[i + 1] === undefined) throw new Error(`unexpected argument ${argv[i]}`);
        opts[argv[i].slice(2)] = argv[i + 1];
    }
    return opts;
}

// the installer ships its own copy of the steps beside this file, so the baseline never uses the old app's copy
function loadProbes() {
    const shipped = path.join(__dirname, 'probes.js');
    return require(fs.existsSync(shipped) ? shipped : path.join(__dirname, '..', '..', '..', 'backend', 'features', 'maintenance', 'probes.js'));
}

// The checked app's own settings and database module: the same pool options and mysql2 version its server uses.
// A setup problem makes the step 'unknown' (could not run), never 'down'.
function setup(app, port, probes) {
    const ctx = { pool: null, request: null, dbProblem: null, requestProblem: null };
    try {
        const envFile = path.join(app, 'backend', '.env');
        if (!fs.existsSync(envFile)) throw new Error('the settings file backend/.env is missing');
        require(require.resolve('dotenv', { paths: [path.join(app, 'backend')] })).config({ path: envFile, quiet: true });
        const db = require(path.join(app, 'backend', 'core', 'db.js'));
        ctx.pool = typeof db.sidePool === 'function' ? db.sidePool('maintenance', 1) : db.pool;
    } catch (error) {
        ctx.dbProblem = { state: 'unknown', summary: `The check could not open the database settings: ${error.message}` };
    }
    try {
        const certFile = path.join(app, 'backend', 'certs', 'selfsigned.pem');
        // read it straight away, not after an exists check, so the file cannot change in between. No file means http
        let cert = null;
        try { cert = fs.readFileSync(certFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        ctx.request = probes.makeRequester({ port, host: process.env.BIND_HOST, cert });
    } catch (error) {
        ctx.requestProblem = { state: 'unknown', summary: `The check could not read the server's certificate: ${error.message}` };
    }
    return ctx;
}

// every try has its own 6 s limit; no answer in time counts as down, a step that throws as 'unknown'
function guarded(step) {
    let timer;
    const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ state: 'down', summary: `No answer in ${STEP_GUARD_MS / 1000} s` }), STEP_GUARD_MS);
    });
    const run = Promise.resolve().then(step).catch((error) => ({ state: 'unknown', summary: `The check itself failed: ${error.message}` }));
    return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

async function runSteps(keys, probes, ctx, forceDown) {
    const steps = {
        startScreen: () => {
            if (forceDown) return { state: 'down', summary: 'test failure at check (KIOSK_INSTALL_TEST_FAIL)' };
            return ctx.requestProblem || probes.startScreen({ request: ctx.request, openState: () => null, kioskCheck: null });
        },
        database: () => ctx.dbProblem || probes.database({ pool: ctx.pool }),
        questions: () => ctx.requestProblem || probes.questions({ request: ctx.request })
    };
    const answers = await Promise.all(keys.map((key) => guarded(steps[key])));
    const out = {};
    keys.forEach((key, i) => { out[key] = { state: answers[i].state, summary: String(answers[i].summary || '').slice(0, 300) }; });
    return out;
}

// all steps at once, then the ones that did not pass once more about 3 s later
async function checkSteps(opts, mode) {
    const probes = loadProbes();
    const ctx = setup(opts.app, Number(opts.port), probes);
    const forceDown = mode === 'after' && process.env.KIOSK_INSTALL_TEST_FAIL === TEST_POINT;
    let steps = await runSteps(HARD_STEPS, probes, ctx, forceDown);
    const again = HARD_STEPS.filter((key) => FAILING.includes(steps[key].state));
    if (again.length) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
        steps = { ...steps, ...(await runSteps(again, probes, ctx, forceDown)) };
    }
    return steps;
}

function say(kind, line) {
    process.stdout.write(`${kind} ${line}\n`);
}

async function before(opts) {
    const steps = await checkSteps(opts, 'before');
    writeJson(opts.work, { from: opts.from, to: opts.to, before: { from: opts.from, to: opts.to, at: new Date().toISOString(), steps } });
    say('ok', `the running version was checked: ${describe(steps)}`);
    return 0;
}

async function after(opts) {
    const steps = await checkSteps(opts, 'after');
    const work = readJson(opts.work) || {};
    const checked = { from: opts.from, to: opts.to, at: new Date().toISOString(), steps };
    const decision = decide(work.before, checked);
    // the installer puts the old version back only when this file says regression for this same update
    writeJson(opts.work, { from: opts.from, to: opts.to, before: work.before || null, after: checked, decision });
    if (decision.result === 'regression') {
        for (const key of decision.regressed) say('error', `the ${STEP_NAMES[key]} worked before the update and fails now: ${steps[key].summary}`);
        return REGRESSION_EXIT;
    }
    if (decision.result === 'pass') say('ok', 'the new version passes the visitor path check (start screen, database, feedback questions)');
    else if (decision.result === 'not-compared' && !decision.failing.length) say('ok', 'the new version passes the visitor path check (the old version was not checked, so nothing was compared)');
    else if (decision.result === 'not-compared') say('note', `the new version stays, but ${describe(steps, decision.failing)} (the old version was not checked, so nothing was compared)`);
    else say('note', `the new version stays: ${describe(steps)}. A step that fails now did not work before the update either, or could not be checked`);
    return 0;
}

// The two end points of an update write here: the history (the last 20 updates) and, after a put back, a record for
// the AIOps engine (backend/features/aiops/updatePutBacks.js), which files it as an incident that is already over
function note(opts) {
    const input = readJson(opts.input);
    if (!input) throw new Error('the note input is missing');
    const work = readJson(opts.work) || {};
    const decision = work.decision || null;
    const putBack = input.outcome === 'put-back';
    const dataDir = path.join(opts.app, 'backend', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const now = Date.now();
    const shared = {
        from: text(input.from, 20),
        to: text(input.to, 20),
        check: decision ? decision.result : 'not-run',
        summary: decision ? text(decision.summary, 600) : null,
        reason: text(input.reason, 400),
        tried: input.tried === true,
        restored: input.restored === true
    };
    const steps = work.after && work.after.steps ? Object.fromEntries(HARD_STEPS.map((key) => [key, stateOf(work.after, key)])) : null;
    appendCapped(path.join(dataDir, HISTORY_FILE), 'entries', { at: new Date(now).toISOString(), outcome: putBack ? 'put-back' : 'kept', ...shared, steps }, MAX_ENTRIES);
    if (putBack) {
        const since = Number(input.startedMs);
        appendCapped(path.join(dataDir, PUTBACK_FILE), 'records', { since: Number.isFinite(since) && since > 0 && since <= now ? since : now, until: now, ...shared }, MAX_RECORDS);
        say('ok', 'the put back is saved for Maintenance and Diagnostics');
    }
    for (const file of [opts.work, opts.input]) {
        try { fs.unlinkSync(file); } catch { /* already gone */ }
    }
    return 0;
}

async function main(argv) {
    // db.js logs its connection and ends the process when MySQL stays away: the check prints its own lines and
    // decides its own exit code
    const realExit = process.exit.bind(process);
    let done = false;
    const finish = (code, kind, line) => {
        if (done) return;
        done = true;
        if (line) say(kind, line);
        realExit(code);
    };
    for (const name of ['log', 'info', 'warn', 'error', 'debug']) console[name] = () => {};
    process.exit = () => {};
    process.on('uncaughtException', (error) => finish(1, 'note', `the update check could not run: ${error.message}`));
    process.on('unhandledRejection', (error) => finish(1, 'note', `the update check could not run: ${error && error.message}`));
    setTimeout(() => finish(1, 'note', `the update check did not finish in ${DEADLINE_MS / 1000} s`), DEADLINE_MS).unref();
    try {
        const opts = readArgs(argv);
        const modes = { before, after, note };
        if (!modes[opts.mode]) throw new Error('give the mode: before, after or note');
        const needed = opts.mode === 'note' ? ['app', 'work', 'input'] : ['app', 'port', 'work', 'from', 'to'];
        const missing = needed.filter((key) => !opts[key]);
        if (missing.length) throw new Error(`missing --${missing.join(', --')}`);
        finish(await modes[opts.mode](opts));
    } catch (error) {
        finish(1, 'note', `the update check could not run: ${error.message}`);
    }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { decide, readArgs, HARD_STEPS, REGRESSION_EXIT, HISTORY_FILE, PUTBACK_FILE, MAX_ENTRIES, MAX_RECORDS };
// <Jun Kai end>
