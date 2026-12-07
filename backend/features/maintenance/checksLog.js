// Owner: Role 3, Jun Kai.
// Keeps every visitor path check in the table maintenance_checks (migration 016), so the Maintenance page can say how
// many checks passed this week. The runner itself keeps only the last 24 hours in memory. Rows older than 8 days go.
// rowOf and weekFrom are pure and unit-tested in tests/unit/maintenanceChecksLog.test.js.
// <Jun Kai start>
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_DAYS = 8;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPrune = 0;
let warned = false;

// a run from runner.js -> [checked_at, state, run_trigger, steps], steps like "start:ok,db:ok,questions:ok,mail:warn"
function rowOf(run) {
    const steps = (run.steps || []).map((step) => `${step.key}:${step.state}`).join(',').slice(0, 255);
    return [new Date(run.at), String(run.state || 'unknown').slice(0, 10), String(run.trigger || 'timer').slice(0, 10), steps];
}

// "this week" on the page is the past 7 days, the same 7 days as its time line
const weekFrom = (now = Date.now()) => now - WEEK_MS;

const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err) => (err ? reject(err) : resolve())));
const get = (sql, params) => new Promise((resolve, reject) => db().get(sql, params, (err, row) => (err ? reject(err) : resolve(row))));

// a missing table is said once; a database that is down is already shown on the page, so it stays quiet
function report(error) {
    if (error.code === 'ER_NO_SUCH_TABLE' && !warned) {
        warned = true;
        console.warn('[maintenance] table maintenance_checks is missing: run npm run db:migrate');
        return;
    }
    console.debug(`[maintenance] path check not saved: ${error.code || error.message}`);
}

async function save(entry) {
    try {
        await run('INSERT INTO maintenance_checks (checked_at, state, run_trigger, steps) VALUES (?, ?, ?, ?)', rowOf(entry));
        if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
            lastPrune = Date.now();
            await run('DELETE FROM maintenance_checks WHERE checked_at < UTC_TIMESTAMP() - INTERVAL ? DAY', [KEEP_DAYS]);
        }
    } catch (error) {
        report(error);
    }
}

// { from, passed, checks }: the checks of the past 7 days, and how many of them passed every step
async function week(now = Date.now()) {
    const from = weekFrom(now);
    const row = await get('SELECT COUNT(*) AS checks, COALESCE(SUM(state = \'ok\'), 0) AS passed FROM maintenance_checks WHERE checked_at >= ?', [new Date(from)]);
    return { from: new Date(from).toISOString(), passed: Number((row || {}).passed) || 0, checks: Number((row || {}).checks) || 0 };
}

module.exports = { save, week, rowOf, weekFrom, WEEK_MS, KEEP_DAYS };
// <Jun Kai end>
