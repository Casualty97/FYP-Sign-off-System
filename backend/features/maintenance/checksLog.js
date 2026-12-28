// Owner: Role 3, Jun Kai.
// Keeps every visitor path check in the table maintenance_checks (migration 016), so the Maintenance page can say how
// many checks passed this week and draw the Health checks lane of its timeline. The runner itself keeps only the last
// 24 hours in memory. Rows older than 8 days go. A check that the database did not take waits on this PC until it does
// (waitingChecks.js), and it is counted here already.
// rowOf, weekFrom, lineFrom and blocksOf are pure and unit-tested in tests/unit/maintenanceChecksLog.test.js.
// <Jun Kai start>
const path = require('path');
const { slotsOf } = require('../health/history');
const { cleanReason } = require('./snapshots');
const { createOneRead } = require('./oneRead');
const { createWaiting } = require('./waitingChecks');
const { signOffOf } = require('./dependencies');
const clockCheck = require('../../core/clockCheck');
const paths = require('../../core/paths');
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_DAYS = 8;
// the timeline: the past 7 days in blocks of 3 hours, each one coloured by the worst check in it
const BLOCK_MS = 3 * 60 * 60 * 1000;
const BLOCKS = WEEK_MS / BLOCK_MS;
const RANK_STATE = ['ok', 'warn', 'down'];
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let warned = false;

// a run from runner.js -> [checked_at, state, run_trigger, steps], steps like "start:ok,db:ok,questions:ok,mail:warn".
// The time in whole seconds, rounded as the table does it, so a check that is sent again finds its own row
function rowOf(run) {
    const steps = (run.steps || []).map((step) => `${step.key}:${step.state}`).join(',').slice(0, 255);
    return [new Date(Math.round(Date.parse(run.at) / 1000) * 1000), String(run.state || 'unknown').slice(0, 10), String(run.trigger || 'timer').slice(0, 10), steps];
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

// how long the database has for one check, and the pool for it
const ANSWER_MS = 5000;
const SAVE_POOL = ['maintenance-checks', 1, { connectTimeout: 3000 }];

// the overview reads wait at most READ_WAIT_MS, the same wait as the other parts of the overview (routes.js)
const READ_WAIT_MS = 1500;
// a pool of its own with one place for week and one for line. A connection that cannot be made is given up before the
// page asks again (every 10 s), and a connection that is silent for 10 s is checked, so one that died can be noticed
const READ_POOL = ['maintenance-overview', 2, { connectTimeout: 5000, keepAliveInitialDelay: 10000 }];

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

// A check goes in once, also when it is sent again because only the answer got lost
const COLUMNS = ['checked_at', 'state', 'run_trigger', 'steps', 'step_detail'];
const insertSql = (columns) => `INSERT INTO maintenance_checks (${columns.join(', ')}) SELECT ${columns.map(() => '?').join(', ')} FROM DUAL WHERE NOT EXISTS
    (SELECT 1 FROM maintenance_checks WHERE ${columns.map((column) => `${column} <=> ?`).join(' AND ')})`;

// row: the values of COLUMNS. A database that has not had migration 018 yet has no step_detail column: the check is then
// saved without its reasons instead of not at all
async function insert(row, exec) {
    const values = [new Date(row[0]), ...row.slice(1)];
    try {
        await exec(insertSql(COLUMNS), [...values, ...values]);
    } catch (error) {
        if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
        await exec(insertSql(COLUMNS.slice(0, 4)), [...values.slice(0, 4), ...values.slice(0, 4)]);
    }
}

// save and what waits; given can replace the file, the pool and the time limit (the unit tests)
function createSaves(given) {
    const d = { file: path.join(paths.DATA, 'waiting-checks.jsonl'), answerMs: ANSWER_MS, pool: () => db().sidePool(...SAVE_POOL), ...given };
    let lastPrune = 0;

    // One statement, on the one connection of its pool. A connection that gave no answer in time is closed, or a statement
    // that MySQL never answers would hold the place of every check after it
    const run = (sql, params) => new Promise((resolve, reject) => {
        let connection = null, over = false;
        const end = (error) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            if (connection) { if (error) connection.destroy(); else connection.release(); }
            if (error) reject(error); else resolve();
        };
        const timer = setTimeout(() => end(Object.assign(new Error('the database did not answer in time'), { code: 'NO_ANSWER_IN_TIME' })), d.answerMs);
        d.pool().getConnection((error, got) => {
            if (over) { if (got) got.release(); return; } // it came too late and nothing was sent on it
            connection = got;
            if (error) end(error); else got.query(sql, params, end);
        });
    });
    const waiting = createWaiting({ file: d.file, send: (row) => insert(row, run), report });

    async function save(entry) {
        await waiting.add([...rowOf(entry), detailOf(entry)]);
        if (waiting.list().length || !clockCheck.due(lastPrune, Date.now(), PRUNE_EVERY_MS)) return;
        lastPrune = Date.now();
        await run('DELETE FROM maintenance_checks WHERE checked_at < UTC_TIMESTAMP() - INTERVAL ? DAY', [KEEP_DAYS]).catch(report);
    }
    return { save, waiting: waiting.list };
}
const { save, waiting } = createSaves();

// week and line; given can replace the pool, the wait and what waits (the unit tests)
function createReads(given) {
    const d = { waitMs: READ_WAIT_MS, pool: () => db().sidePool(...READ_POOL), waiting, ...given };
    const out = {};
    // one query of each kind at a time (oneRead.js). made turns its rows into the answer; a query that fails, or an answer
    // that made cannot read, is null
    const oneRead = createOneRead({ waitMs: d.waitMs });
    const once = (kind, sql, params, made) => oneRead(kind, async () => made(await new Promise((resolve, reject) => {
        d.pool().query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
    })));

    // the checks that wait to be saved count too, or the page says "all passed" right after an outage of the database
    const late = (from) => d.waiting().filter(([at]) => new Date(at) >= from);

    // { from, passed, checks, mail }: the checks of the past 7 days, how many of them showed that a visitor could sign off
    // (signOffOf), and in how many the mail step had a problem; null when they could not be read, never a week with no checks
    out.week = (now = Date.now()) => {
        const from = weekFrom(now);
        return once('week', 'SELECT steps, state, COUNT(*) AS n FROM maintenance_checks WHERE checked_at >= ? GROUP BY steps, state', [new Date(from)], (saved) => {
            const rows = [...saved, ...late(from).map(([, state, , steps]) => ({ steps, state, n: 1 }))];
            const count = (test) => rows.filter(test).reduce((sum, row) => sum + Number(row.n), 0);
            return { from: new Date(from).toISOString(), passed: count((row) => signOffOf(row) === 'passed'), checks: count(() => true), mail: count((row) => /mail:(warn|down)/.test(row.steps)) };
        });
    };

    // { from, blockMs, blocks, since }: the Health checks lane, and when the oldest saved check ran (the lane is empty
    // before it); null when it could not be read
    out.line = (now = Date.now()) => {
        const from = lineFrom(now);
        return once('line', 'SELECT FLOOR(TIMESTAMPDIFF(SECOND, ?, checked_at) / ?) AS b, MAX(CASE state WHEN \'down\' THEN 2 WHEN \'warn\' THEN 1 ELSE 0 END) AS w, MIN(checked_at) AS first FROM maintenance_checks WHERE checked_at >= ? GROUP BY b', [new Date(from), BLOCK_MS / 1000, new Date(from)], (saved) => {
            const rows = [...saved, ...late(from).map(([at, state]) => ({ b: Math.floor((new Date(at) - from) / BLOCK_MS), w: RANK_STATE.indexOf(state), first: at }))];
            const first = rows.reduce((m, row) => Math.min(m, new Date(row.first).getTime() || Infinity), Infinity);
            return { from: new Date(from).toISOString(), blockMs: BLOCK_MS, blocks: blocksOf(rows, from), since: Number.isFinite(first) ? new Date(first).toISOString() : null };
        });
    };
    // Asked once when the admin server starts (runner.js). Both reads go out together, so the pool opens its two connections
    // and the first overview does not wait for them. It never fails: a read that brings nothing is null
    out.warm = () => Promise.all([out.week(), out.line()]);
    return out;
}

const { week, line, warm } = createReads();

module.exports = { save, insert, detailOf, week, line, warm, createReads, createSaves, rowOf, weekFrom, lineFrom, blocksOf, WEEK_MS, KEEP_DAYS, BLOCK_MS, BLOCKS };
// <Jun Kai end>
