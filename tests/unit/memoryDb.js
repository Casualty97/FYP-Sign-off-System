// Owner: Role 3, Jun Kai.
// A stand-in for backend/core/db.js in the unit tests: the same get, all, run and pool.promise().query on a small SQLite
// database in memory. The real SQL of the code under test runs on it, and no MySQL is needed.
// <Jun Kai start>
const { DatabaseSync } = require('node:sqlite');

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

// Only the tables and columns the tests need. A time is kept as a number and comes back as a Date, as mysql2 gives it.
const TABLES = `
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email_encrypted TEXT, last_visit TEXT);
    CREATE TABLE feedback (id INTEGER PRIMARY KEY, user_id INTEGER, metadata TEXT, photo_path TEXT COLLATE NOCASE, processed_photo_path TEXT COLLATE NOCASE,
        data_retention TEXT DEFAULT 'longterm', is_active INTEGER DEFAULT 1, created_at INTEGER);
    CREATE TABLE lost_found_reports (id INTEGER PRIMARY KEY, item_photo_path TEXT COLLATE NOCASE, feedback_progress TEXT, created_at INTEGER);
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, created_at INTEGER);
    CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, feedback_id INTEGER, visit TEXT);
`;

const toDate = (value) => (value === null ? null : new Date(value));
// MySQL moves last_visit to now at each UPDATE of a visitor that does not name it
const fromMysql = (sql) => sql.replace(/DATE_SUB\(NOW\(\), INTERVAL 1 YEAR\)/g, () => String(Date.now() - YEAR_MS)).replace(/^UPDATE users SET (?!.*last_visit)/, "UPDATE users SET last_visit = 'now', ");

function memoryDb() {
    const lite = new DatabaseSync(':memory:');
    lite.exec(TABLES);
    const db = {
        asked: [],          // every question of the code under test: { sql, params }
        before: () => null, // a test sets this: called with each question first, an Error it returns is the answer
        pending: 0
    };

    async function ask(sql, params) {
        db.asked.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        db.pending++;
        try {
            await new Promise((resolve) => setImmediate(resolve)); // a real answer never comes in the same moment
            const error = await db.before(sql, params);
            if (error) throw error;
            if (/^SET /.test(sql)) return [];
            const values = params.flat().map((value) => (value instanceof Date ? value.getTime() : value));
            let nth = 0; // IN (?) takes a list, as in mysql2
            const statement = lite.prepare(fromMysql(sql).replace(/\?/g, () => [params[nth++]].flat().map(() => '?').join(', ')));
            if (!/^\s*SELECT/i.test(sql)) return { affectedRows: Number(statement.run(...values).changes) };
            return statement.all(...values).map((row) => {
                const plain = { ...row };
                for (const column of Object.keys(plain)) if (column.endsWith('_at')) plain[column] = toDate(plain[column]);
                return plain;
            });
        } finally { db.pending--; }
    }

    const query = async (sql, params = []) => [await ask(sql, params)];
    db.all = (sql, params, done) => { ask(sql, params).then((rows) => done(null, rows), (error) => done(error, null)); };
    db.get = (sql, params, done) => { ask(sql, params).then((rows) => done(null, rows[0] || null), (error) => done(error, null)); };
    db.run = (sql, params, done = () => {}) => {
        ask(sql, params).then((result) => done.call({ lastID: null, changes: result.affectedRows }, null), (error) => done.call({ lastID: null, changes: 0 }, error));
    };
    db.query = db.all;
    db.held = 0;      // the connections that were taken from the pool and not given back
    db.destroyed = 0; // the ones that were closed instead
    const getConnection = async () => {
        db.held++;
        return { query, release: () => { db.held--; }, destroy: () => { db.held--; db.destroyed++; } };
    };
    db.pool = { promise: () => ({ query, getConnection }) };

    // for the tests themselves: never counted in asked, never stopped by before
    db.add = (table, row) => {
        const columns = Object.keys(row);
        const values = columns.map((column) => (row[column] instanceof Date ? row[column].getTime() : row[column]));
        lite.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
    };
    db.row = (table, id) => ({ ...lite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) });
    db.exec = (sql) => lite.exec(sql);
    db.clear = () => {
        lite.exec('DELETE FROM users; DELETE FROM feedback; DELETE FROM lost_found_reports; DELETE FROM audit_logs');
        db.asked = [];
        db.before = () => null;
    };
    // waits until no question is open and none came for a while, for code that answers nobody when it is done
    db.quiet = async () => {
        for (let still = 0; still < 20; still++) {
            await new Promise((resolve) => setImmediate(resolve));
            if (db.pending) still = 0;
        }
    };
    return db;
}

module.exports = { memoryDb };
// <Jun Kai end>
