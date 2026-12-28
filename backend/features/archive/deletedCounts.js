// Owner: Role 3, Jun Kai.
// Deleted record counts: when visitor records are deleted (Visitor Data Archive, Permanent Data Deletion, the per-row
// Delete), how many of each kind were made on each Singapore day goes into deleted_record_counts in the same
// transaction, so running totals (the kiosk's visitor number and pledge totals, Pulse's All-Time Pledges, the tree's
// year book) keep counting them. Counts only: no names, emails or ids.
// <Jun Kai start>
const { isFeedbackFlagged } = require('../analysis/flagged');
const { toSgtDay } = require('./visitorSchedule');
const saveGate = require('./saveGate');
const { patient } = require('./runLock');
const oneDeletion = require('./oneDeletion');

const TABLE = 'deleted_record_counts';
const KINDS = Object.freeze({
    feedback: 'feedback',     // feedback rows with is_active = 1 (the kiosk's visitor number counts these)
    pledge: 'pledge',         // the same rows with a pledge written (the all-time pledge totals count these)
    leaf: 'leaf',             // the same rows without flagged words in the pledge or answers (the tree draws these);
                              // not counted when the archive keeps the leaf on the tree (table archived_leaves)
    visitor: 'visitor',       // users rows
    lostFound: 'lost_found'   // lost_found_reports rows
});
const CHUNK_SIZE = 500;
const db = () => require('../../core/db'); // loaded on first use, so the counting below works without a database
const cacheStore = () => require('../analysis/cacheStore');

// The SQL rule "comment IS NOT NULL AND comment != ''" in JS: the column's collation ignores trailing spaces
const hasPledge = (comment) => comment !== null && comment !== undefined && String(comment).replace(/ +$/, '') !== '';

// The answers of a feedback row joined exactly like the tree joins them, so the flagged check gives the tree's answer
const ANSWERS_SQL = `SELECT feedback_id, GROUP_CONCAT(answer_value SEPARATOR ' ') AS answer_values
    FROM feedback_answers
    WHERE answer_value IS NOT NULL AND TRIM(answer_value) != '' AND feedback_id IN (?)
    GROUP BY feedback_id`;

// What is read before each delete; the rows are locked (FOR UPDATE), so exactly these rows are counted and deleted.
// A locked feedback row cannot get new answers either (their foreign key needs that row).
const SOURCES = {
    feedback: {
        load: async (tx, ids) => {
            const rows = await tx.all('SELECT id, created_at, is_active, comment FROM feedback WHERE id IN (?) FOR UPDATE', [ids]);
            if (!rows.length) return rows;
            const answers = new Map((await tx.all(ANSWERS_SQL, [rows.map((row) => row.id)])).map((a) => [a.feedback_id, a.answer_values]));
            return rows.map((row) => ({ ...row, answer_values: answers.get(row.id) || null }));
        },
        kinds: (row) => {
            if (Number(row.is_active) !== 1) return [];
            const kinds = [KINDS.feedback];
            if (hasPledge(row.comment)) kinds.push(KINDS.pledge);
            if (!isFeedbackFlagged([row.comment, row.answer_values])) kinds.push(KINDS.leaf);
            return kinds;
        }
    },
    users: {
        load: (tx, ids) => tx.all('SELECT id, COALESCE(created_at, last_visit) AS created_at FROM users WHERE id IN (?) FOR UPDATE', [ids]),
        kinds: () => [KINDS.visitor]
    },
    lost_found_reports: {
        load: (tx, ids) => tx.all('SELECT id, created_at FROM lost_found_reports WHERE id IN (?) FOR UPDATE', [ids]),
        kinds: () => [KINDS.lostFound]
    }
};

function chunks(list, size = CHUNK_SIZE) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

// rows -> [[day, kind, count]]: one entry per Singapore day and kind. A row without a readable created_at is skipped.
function tally(rows, kindsOf) {
    const counts = new Map();
    for (const row of rows) {
        const created = row.created_at ? new Date(row.created_at) : null;
        if (!created || Number.isNaN(created.getTime())) continue;
        const day = toSgtDay(created);
        for (const kind of kindsOf(row)) {
            const key = `${day}|${kind}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        }
    }
    return [...counts].map(([key, count]) => [...key.split('|'), count]);
}

// tx: { all(sql, params) -> rows, run(sql, params) -> affected rows }, both inside the caller's transaction
async function save(tx, entries) {
    if (!entries.length) return;
    await tx.run(
        `INSERT INTO ${TABLE} (record_day, kind, record_count) VALUES ? AS added
         ON DUPLICATE KEY UPDATE record_count = ${TABLE}.record_count + added.record_count`, [entries]);
}

// kindsOf without the kind leaf for the rows whose leaf stays on the tree (the tree still draws those, so counting
// them as deleted leaves would put them in the year book twice)
function withoutKeptLeaves(kindsOf, keptIds) {
    if (!keptIds || !keptIds.size) return kindsOf;
    return (row) => kindsOf(row).filter((kind) => kind !== KINDS.leaf || !keptIds.has(row.id));
}

// Inside the caller's transaction: locks the rows of `table` with these ids, adds their counts, then deletes exactly
// those rows. Returns how many rows went. A missing deleted_record_counts table fails the whole transaction, so a
// delete never happens without its counts.
// keepLeaves (the Visitor Data Archive only, see archivedLeaves.keeper): async (tx, rows, kindsOf) called with the
// locked rows before they are counted; it writes the leaves that stay and returns the Set of their ids.
async function deleteCounted(tx, table, ids, { keepLeaves = null } = {}) {
    const source = SOURCES[table];
    if (!source) throw new Error(`deleted counts: unknown table ${table}`);
    let deleted = 0;
    for (const part of chunks([...new Set(ids)])) {
        const rows = await source.load(tx, part);
        if (!rows.length) continue;
        const kept = keepLeaves ? await keepLeaves(tx, rows, source.kinds) : null;
        await save(tx, tally(rows, withoutKeptLeaves(source.kinds, kept)));
        const gone = rows.map((row) => row.id);
        // the number of a sign off on its tries goes too (trace/visitNumbers.js), also of the ones that go with their visitor
        const signOffs = table === 'users' ? (await tx.all('SELECT id FROM feedback WHERE user_id IN (?)', [gone])).map((row) => row.id) : table === 'feedback' ? gone : [];
        if (signOffs.length) await require('../trace/traceStore').forgetVisits(tx, signOffs);
        deleted += await tx.run(`DELETE FROM ${table} WHERE id IN (?)`, [gone]);
    }
    return deleted;
}

// What visitors typed in these feedback rows. Read before the delete, because the answers go with their row
async function typedTexts(tx, ids) {
    const texts = [];
    for (const part of chunks(ids)) {
        const rows = await tx.all('SELECT comment AS text FROM feedback WHERE id IN (?) UNION ALL SELECT answer_value FROM feedback_answers WHERE feedback_id IN (?)', [part, part]);
        for (const row of rows) texts.push(row.text);
    }
    return texts;
}

// Takes these texts out of the stored answers of the AI reports. '' or, when only their file could not be changed, why
const forget = (texts, ask) => cacheStore().purgeTexts(texts, ask).then(() => '', (error) => { if (!error.cacheFile) throw error; return error.code; });

// Whether these rows, deleted in one transaction, are still there. Fails while that transaction is still open
async function stillThere(table, ids) {
    const sql = `SELECT id FROM ${table} WHERE id IN (?) LIMIT 1 FOR SHARE NOWAIT`;
    return ids.length > 0 && (await db().pool.promise().query({ sql, timeout: 5000 }, [ids.slice(0, CHUNK_SIZE)]))[0].length > 0;
}

// For the admin routes: one transaction that locks the rows of `table` matching `where`, counts and deletes them,
// taking turns with kiosk saves like the archive does (a save goes first).
// callback(error, deletedCount, deletedIds, notCleared): notCleared is why the file of the AI reports still has what was
// typed in them, or ''. These stored texts go before the commit: a server that stops in between has lost a stored
// answer that the model gives again, and never leaves the words of a deleted record behind.
// visitors: the condition on users for the visitors of these rows that go with them, so that none is left behind.
// When the commit gets no answer, the database is asked what happened. error.commitUnknown: it could not be read either
function deleteWhere(table, where, params, callback, visitors = null, still = async () => {}) {
    const sent = { count: 0, ids: [] };
    // the store loads before the transaction, because loading needs a connection of its own
    const ready = table === 'feedback' ? cacheStore().ensureReady().catch(() => {}) : Promise.resolve();
    ready.then(() => saveGate.deleteStep((checkpoint) => new Promise((resolve, reject) => {
        db().withTransaction((tx, finish) => {
            const all = async (sql, values) => {
                await checkpoint();
                return new Promise((ok, fail) => tx.all(sql, values, (error, rows) => (error ? fail(error) : ok(rows))));
            };
            const run = async (sql, values) => {
                await checkpoint();
                return new Promise((ok, fail) => tx.run(sql, values, function (error) { if (error) fail(error); else ok(this.changes); }));
            };
            (async () => {
                const rows = await all(`SELECT id${visitors ? ', user_id' : ''} FROM ${table} WHERE ${where} FOR UPDATE`, params);
                const ids = rows.map((row) => row.id);
                const texts = table === 'feedback' ? await typedTexts({ all }, ids) : [];
                const count = await deleteCounted({ all, run }, table, ids);
                for (const part of visitors ? chunks([...new Set(rows.map((row) => row.user_id))]) : []) {
                    const left = await all(`SELECT id FROM users WHERE id IN (?) AND ${visitors} FOR UPDATE`, [part]);
                    // their hidden sign offs go with them
                    if (left.length) texts.push(...await typedTexts({ all }, (await all('SELECT id FROM feedback WHERE user_id IN (?)', [left.map((user) => user.id)])).map((row) => row.id)));
                    await deleteCounted({ all, run }, 'users', left.map((user) => user.id));
                }
                Object.assign(sent, { texts, notCleared: await forget(texts, all) });
                await checkpoint();
                await still();
                return Object.assign(sent, { count, ids });
            })().then((result) => { finish(null, result); }, (error) => { finish(error); });
        }, (error, result) => (error ? reject(error) : resolve(result)));
    }), { maxTries: 3, waitMs: 20 * 1000 })).catch(async (error) => {
        if (!error.commitUnknown) throw error;
        if (await patient(() => stillThere(table, sent.ids), 15 * 1000, 500).catch(() => { throw error; })) throw Object.assign(new Error(error.message), { nothingDeleted: true });
        return sent;
    }).then(async (result) => {
        // once more, the table too: an analysis that read the records just before the commit must not store them again either
        result.notCleared = await forget(result.texts).catch(() => result.notCleared);
        return result;
    }).then((result) => callback(null, result.count, result.ids, result.notCleared), (error) => callback(error))
        .catch((error) => console.error(`Deleted record counts: the caller failed after the delete (${error.message})`));
}

// The same, in turn with the one who deletes an archive file just now. cameAt: when the request came in (performance.now())
function deleteInTurn(table, where, params, callback, visitors = null, cameAt = undefined) {
    oneDeletion.ofRecords((still) => new Promise((resolve) => { deleteWhere(table, where, params, (...answer) => resolve(answer), visitors, still); }), cameAt)
        .then((answer) => callback(...answer), (error) => callback(error))
        .catch((error) => console.error(`Deleted record counts: the caller failed after the delete (${error.message})`));
}

// What an admin route answers when a counted delete was refused; null for any other error
function deleteFailure(error) {
    if (error && error.deletionRefused) return { status: 409, message: error.message };
    if (error && error.kioskBusy) return { status: 409, message: 'Visitors are saving at the kiosk right now, so nothing was deleted. Try again in a minute.' };
    if (error && error.code === 'ER_NO_SUCH_TABLE') return { status: 503, message: 'The database needs an update before records can be deleted: run npm run db:migrate, then try again.' };
    if (error && error.nothingDeleted) return { status: 503, message: 'The connection to the database broke, so nothing was deleted. Try again.' };
    if (error && error.commitUnknown) return { status: 500, unknown: true, message: 'It is not known whether the records were deleted, because the database did not answer. Load the page again to see whether they are still there.' };
    return null;
}

// The kiosk's visitor number: live feedback plus deleted feedback, read in one statement so both come from the same
// moment (a delete that commits in between is never counted twice)
const VISITOR_NUMBER_SQL = `SELECT (SELECT COUNT(*) FROM feedback WHERE is_active = 1)
    + (SELECT COALESCE(SUM(record_count), 0) FROM ${TABLE} WHERE kind = '${KINDS.feedback}') AS count`;

// Every pledge ever made: the pledges in the database (archived ones too, whatever their moderation) plus the ones
// deletes removed, in one statement for the same reason
const LIVE_PLEDGES_SQL = "SELECT COUNT(*) AS count FROM feedback WHERE is_active = 1 AND comment IS NOT NULL AND comment != ''";
const ALL_PLEDGES_SQL = `SELECT (${LIVE_PLEDGES_SQL.replace(' AS count', '')})
    + (SELECT COALESCE(SUM(record_count), 0) FROM ${TABLE} WHERE kind = '${KINDS.pledge}') AS count`;

// The all-time pledge total for the kiosk and Pulse; without the deleted_record_counts table only the database's
// pledges, and null when the database cannot be read
async function allTimePledges() {
    try {
        const [rows] = await db().pool.promise().query(ALL_PLEDGES_SQL);
        return Number(rows[0] && rows[0].count) || 0;
    } catch (error) {
        readFailed(error);
        if (error.code !== 'ER_NO_SUCH_TABLE') return null;
        try {
            const [rows] = await db().pool.promise().query(LIVE_PLEDGES_SQL);
            return Number(rows[0] && rows[0].count) || 0;
        } catch (fallbackError) {
            readFailed(fallbackError);
            return null;
        }
    }
}

const reported = new Set();
function readFailed(error) {
    const code = error.code || error.message;
    if (reported.has(code)) return;
    reported.add(code);
    console.warn(`Deleted record counts could not be read (${code}), so totals show the database rows only.${error.code === 'ER_NO_SUCH_TABLE' ? ' Run npm run db:migrate.' : ''}`);
}

// Deleted rows of one kind, all time or for Singapore days from..to ('YYYY-MM-DD', both included). 0 when unreadable.
async function total(kind, { from = null, to = null } = {}) {
    let sql = `SELECT COALESCE(SUM(record_count), 0) AS n FROM ${TABLE} WHERE kind = ?`;
    const params = [kind];
    if (from) { sql += ' AND record_day >= ?'; params.push(from); }
    if (to) { sql += ' AND record_day <= ?'; params.push(to); }
    try {
        const [rows] = await db().pool.promise().query(sql, params);
        return Number(rows[0] && rows[0].n) || 0;
    } catch (error) {
        readFailed(error);
        return 0;
    }
}

// Deleted rows of one kind per Singapore year: Map(year -> { count, firstDay, lastDay }). Empty when unreadable.
async function byYear(kind) {
    try {
        const [rows] = await db().pool.promise().query(
            `SELECT YEAR(record_day) AS year, SUM(record_count) AS n,
                    DATE_FORMAT(MIN(record_day), '%Y-%m-%d') AS first_day, DATE_FORMAT(MAX(record_day), '%Y-%m-%d') AS last_day
             FROM ${TABLE} WHERE kind = ? GROUP BY YEAR(record_day)`, [kind]);
        return new Map(rows.filter((row) => Number(row.n) > 0).map((row) => [Number(row.year), { count: Number(row.n), firstDay: row.first_day, lastDay: row.last_day }]));
    } catch (error) {
        readFailed(error);
        return new Map();
    }
}

// The tree's year book: adds each year's deleted leaves to its leafCount (archivedLeafCount says how many) and lists a
// year whose leaves were all deleted. yearMap: Map(year -> { year, leafCount, firstSubmission, lastSubmission, isCurrentYear })
function mergeYearBook(yearMap, archivedYears, currentYear) {
    for (const [year, archived] of archivedYears) {
        const first = new Date(`${archived.firstDay}T00:00:00+08:00`);
        const last = new Date(`${archived.lastDay}T23:59:59+08:00`);
        const item = yearMap.get(year) || { year, leafCount: 0, firstSubmission: null, lastSubmission: null, isCurrentYear: year === currentYear };
        item.leafCount += archived.count;
        item.archivedLeafCount = archived.count;
        if (!item.firstSubmission || first < new Date(item.firstSubmission)) item.firstSubmission = first.toISOString();
        if (!item.lastSubmission || last > new Date(item.lastSubmission)) item.lastSubmission = last.toISOString();
        yearMap.set(year, item);
    }
    return yearMap;
}

async function addToYearBook(yearMap, currentYear) {
    return mergeYearBook(yearMap, await byYear(KINDS.leaf), currentYear);
}

module.exports = {
    TABLE, KINDS, SOURCES, ANSWERS_SQL, VISITOR_NUMBER_SQL, ALL_PLEDGES_SQL, hasPledge, tally, withoutKeptLeaves, deleteCounted, deleteWhere: deleteInTurn,
    deleteFailure, total, byYear, allTimePledges, mergeYearBook, addToYearBook
};
// <Jun Kai end>
