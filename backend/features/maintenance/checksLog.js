// Owner: Role 3, Jun Kai.
// Keeps every visitor path check in the table maintenance_checks (migration 016), so the Maintenance page can say how
// many checks passed this week and draw the Health checks lane of its timeline. The runner itself keeps only the last
// 24 hours in memory. Rows older than 8 days go.
// rowOf, weekFrom, lineFrom and blocksOf are pure and unit-tested in tests/unit/maintenanceChecksLog.test.js.
// <Jun Kai start>
const { slotsOf } = require('../health/history');
const { cleanReason } = require('./snapshots');
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_DAYS = 8;
// the timeline: the past 7 days in blocks of 3 hours, each one coloured by the worst check in it
const BLOCK_MS = 3 * 60 * 60 * 1000;
const BLOCKS = WEEK_MS / BLOCK_MS;
const RANK_STATE = ['ok', 'warn', 'down'];
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPrune = 0;
let warned = false;

// a run from runner.js -> [checked_at, state, run_trigger, steps], steps like "start:ok,db:ok,questions:ok,mail:warn"
function rowOf(run) {
    const steps = (run.steps || []).map((step) => `${step.key}:${step.state}`).join(',').slice(0, 255);
    return [new Date(run.at), String(run.state || 'unknown').slice(0, 10), String(run.trigger || 'timer').slice(0, 10), steps];
}

const testedAtOf = (step) => {
    const at = step.detail && typeof step.detail.testedAt === 'string' ? Date.parse(step.detail.testedAt) : NaN;
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

// each step with its time and reason, saved in step_detail (migration 018) so a past check can say why a step failed;
// an address in a reason is masked. null when the run has no steps.
function detailOf(run) {
    const steps = (run.steps || []).filter((step) => step && step.key);
    if (!steps.length) return null;
    return JSON.stringify(steps.slice(0, 12).map((step) => ({
        key: String(step.key).slice(0, 20),
        state: String(step.state || 'unknown').slice(0, 10),
        ms: Number.isFinite(step.ms) ? Math.round(step.ms) : null,
        summary: cleanReason(step.summary),
        // when the save step's test sign off ran, also when the step reused an earlier pass (saveCheck.js)
        ...(testedAtOf(step) ? { testedAt: testedAtOf(step) } : {})
    })));
}

// "this week" on the page is the past 7 days, the same 7 days as its time line
const weekFrom = (now = Date.now()) => now - WEEK_MS;

const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err) => (err ? reject(err) : resolve())));

// the overview reads wait at most READ_WAIT_MS (the same wait as the other parts of the overview, routes.js). Each one
// has its own connection, closed when the time is up, and calls while a read is out share it, so a database that never
// answers keeps at most one week query and one line query waiting
const READ_WAIT_MS = 1500;
const READ_CONNECT_MS = 1000;

// the first block starts on a 3 hour mark, so a block keeps its place between two polls; the last one holds now
const lineFrom = (now = Date.now()) => Math.ceil((now + 1) / BLOCK_MS) * BLOCK_MS - BLOCKS * BLOCK_MS;

// rows of { b: block number, w: 0 ok, 1 warn, 2 down } -> one letter a block, '-' where no check ran (like the health strips)
function blocksOf(rows, from) {
    const list = (rows || []).map((row) => ({ key: 'path', t: from + Number(row.b) * BLOCK_MS, status: RANK_STATE[Number(row.w)] || 'ok' }));
    return slotsOf(list, { from, slotMs: BLOCK_MS, slots: BLOCKS }).path || '-'.repeat(BLOCKS);
}

// a missing table is said once; a database that is down is already shown on the page, so it stays quiet
function report(error) {
    if (error.code === 'ER_NO_SUCH_TABLE' && !warned) {
        warned = true;
        console.warn('[maintenance] table maintenance_checks is missing: run npm run db:migrate');
        return;
    }
    console.debug(`[maintenance] path check not saved: ${error.code || error.message}`);
}

// A database that has not had migration 018 yet has no step_detail column: the check is then saved without its reasons
// instead of not at all. exec is swapped in by the tests.
async function insert(entry, exec = run) {
    try {
        await exec('INSERT INTO maintenance_checks (checked_at, state, run_trigger, steps, step_detail) VALUES (?, ?, ?, ?, ?)', [...rowOf(entry), detailOf(entry)]);
    } catch (error) {
        if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
        await exec('INSERT INTO maintenance_checks (checked_at, state, run_trigger, steps) VALUES (?, ?, ?, ?)', rowOf(entry));
    }
}

async function save(entry) {
    try {
        await insert(entry);
        if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
            lastPrune = Date.now();
            await run('DELETE FROM maintenance_checks WHERE checked_at < UTC_TIMESTAMP() - INTERVAL ? DAY', [KEEP_DAYS]);
        }
    } catch (error) {
        report(error);
    }
}

// week and line; given can replace the pool and the wait (the unit tests)
function createReads(given) {
    const d = { waitMs: READ_WAIT_MS, pool: () => db().sidePool('maintenance-overview', 2, { connectTimeout: READ_CONNECT_MS, waitForConnections: false }), ...given };
    const out = {};
    // the rows, or null when the database failed or did not answer in time; never rejects
    const ask = (sql, params) => new Promise((resolve) => {
        let done = false, held = null;
        const finish = (rows) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            // a connection whose query failed or is still running is closed, so it never goes back to the pool
            try { if (held && rows) held.release(); else if (held) held.destroy(); } catch { /* closed already */ }
            resolve(rows);
        };
        const timer = setTimeout(() => finish(null), d.waitMs);
        try {
            d.pool().getConnection((err, connection) => {
                if (err || !connection) return finish(null);
                if (done) { try { connection.destroy(); } catch { /* closed already */ } return; }
                held = connection;
                try { connection.query(sql, params, (error, rows) => finish(error || !Array.isArray(rows) ? null : rows)); } catch { finish(null); }
            });
        } catch { finish(null); }
    });
    const reading = {};
    const once = (kind, read) => reading[kind] || (reading[kind] = read().finally(() => { reading[kind] = null; }));

    // { from, passed, checks }: the checks of the past 7 days, and how many of them passed every step; null when they
    // could not be read, never a week with no checks
    out.week = (now = Date.now()) => once('week', async () => {
        const from = weekFrom(now);
        const rows = await ask('SELECT COUNT(*) AS checks, COALESCE(SUM(state = \'ok\'), 0) AS passed FROM maintenance_checks WHERE checked_at >= ?', [new Date(from)]);
        if (!rows || !rows[0]) return null;
        return { from: new Date(from).toISOString(), passed: Number(rows[0].passed) || 0, checks: Number(rows[0].checks) || 0 };
    });

    // { from, blockMs, blocks, since }: the Health checks lane, and when the oldest saved check ran (the lane is empty
    // before it); null when it could not be read
    out.line = (now = Date.now()) => once('line', async () => {
        const from = lineFrom(now);
        const rows = await ask('SELECT FLOOR(TIMESTAMPDIFF(SECOND, ?, checked_at) / ?) AS b, MAX(CASE state WHEN \'down\' THEN 2 WHEN \'warn\' THEN 1 ELSE 0 END) AS w, MIN(checked_at) AS first FROM maintenance_checks WHERE checked_at >= ? GROUP BY b', [new Date(from), BLOCK_MS / 1000, new Date(from)]);
        if (!rows) return null;
        const first = rows.reduce((m, row) => Math.min(m, new Date(row.first).getTime() || Infinity), Infinity);
        return { from: new Date(from).toISOString(), blockMs: BLOCK_MS, blocks: blocksOf(rows, from), since: Number.isFinite(first) ? new Date(first).toISOString() : null };
    });
    return out;
}

const { week, line } = createReads();

module.exports = { save, insert, detailOf, week, line, createReads, rowOf, weekFrom, lineFrom, blocksOf, WEEK_MS, KEEP_DAYS, BLOCK_MS, BLOCKS, READ_WAIT_MS, READ_CONNECT_MS };
// <Jun Kai end>
