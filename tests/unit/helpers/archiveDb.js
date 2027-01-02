// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A stand in for backend/core/db.js in the tests of the Visitor Data Archive. The real SQL of the code runs on a small
// SQLite file, with a second connection for the transaction, so an open transaction really holds its changes back. On top of
// that a test can lose the answer of a commit, keep the old transaction open, or take the whole database away.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TABLES = `
    PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email_encrypted TEXT, visit_count INTEGER DEFAULT 1, created_at TEXT, last_visit TEXT);
    CREATE TABLE feedback (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id) ON DELETE CASCADE, comment TEXT, admin_notes TEXT, metadata TEXT, is_active INTEGER DEFAULT 1,
        data_retention TEXT DEFAULT 'longterm', photo_path TEXT COLLATE NOCASE, processed_photo_path TEXT COLLATE NOCASE, archive_status TEXT DEFAULT 'not_archived', created_at TEXT);
    CREATE TABLE feedback_answers (id INTEGER PRIMARY KEY, feedback_id INTEGER REFERENCES feedback (id) ON DELETE CASCADE, question_id INTEGER, answer_value TEXT, created_at TEXT);
    CREATE TABLE pledge_likes (id INTEGER PRIMARY KEY, feedback_id INTEGER, user_identifier TEXT, created_at TEXT);
    CREATE TABLE questions (id INTEGER PRIMARY KEY, question_text TEXT, question_type TEXT, display_order INTEGER);
    CREATE TABLE question_options (id INTEGER PRIMARY KEY, question_id INTEGER, option_label TEXT, display_order INTEGER);
    CREATE TABLE lost_found_reports (id INTEGER PRIMARY KEY, item_photo_path TEXT COLLATE NOCASE, contact_info TEXT, status TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE vip_management (name TEXT);
    CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, feedback_id INTEGER, server TEXT, outcome TEXT, visit TEXT);
    CREATE TABLE feedback_analysis_cache (cache_key TEXT PRIMARY KEY, analysis_mode TEXT, model_name TEXT, normalized_text TEXT, source_text TEXT, sentiment TEXT, hit_count INTEGER, analyzed_at TEXT, last_used_at TEXT);
    CREATE TABLE archived_leaves (archive_id INTEGER, label TEXT);
    CREATE TABLE audit_logs (action TEXT, admin_username TEXT, target_type TEXT, target_id INTEGER, ip_address TEXT, user_agent TEXT);
    CREATE TABLE visitor_archives (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT, finished_at TEXT, trigger_type TEXT, started_by TEXT, status TEXT, stage TEXT, delete_records INTEGER DEFAULT 1,
        photos_included INTEGER DEFAULT 1, feedback_before TEXT, lost_found_before TEXT, visitor_count INTEGER DEFAULT 0, visitors_deleted INTEGER DEFAULT 0, feedback_count INTEGER DEFAULT 0,
        answer_count INTEGER DEFAULT 0, like_count INTEGER DEFAULT 0, lost_found_count INTEGER DEFAULT 0, photo_count INTEGER DEFAULT 0, missing_photo_count INTEGER DEFAULT 0, folder TEXT, file_name TEXT,
        file_size INTEGER, file_sha256 TEXT, key_fingerprint TEXT, file_state TEXT DEFAULT 'none', file_deleted_at TEXT, error_message TEXT);
`;
const TIMES = /(_at|_before|^last_visit|^oldest)$/;
const errorOf = (code, more) => Object.assign(new Error(`${code}: made up`), { code, ...more });
const lost = () => errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
const text = (value) => (value instanceof Date ? value.toISOString().slice(0, 19).replace('T', ' ') : typeof value === 'boolean' ? Number(value) : value);

// The values go in as mysql2 does it: IN (?) takes a list, SET ? takes an object
function bound(sql, params) {
    const values = [];
    let nth = 0;
    const written = sql.replace(/ FOR (UPDATE|SHARE)( NOWAIT)?/g, '').replace(/INSERT INTO (\w+) SET \?/, (all, table) => {
        const row = params[nth++];
        values.push(...Object.values(row).map(text));
        return `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`;
    }).replace(/(\bSET )?\?/g, (all, set) => {
        if (nth >= params.length) return all; // the places of the INSERT above
        const value = params[nth++];
        if (set && value && typeof value === 'object') {
            values.push(...Object.values(value).map(text));
            return `SET ${Object.keys(value).map((name) => `${name} = ?`).join(', ')}`;
        }
        const list = Array.isArray(value) ? value : [value];
        values.push(...list.map(text));
        return (set || '') + list.map(() => '?').join(', ');
    });
    return [written, values];
}

// The few words that SQLite writes in another way
const inSqlite = (sql) => sql.replace(/GROUP_CONCAT\((\w+) SEPARATOR ' '\)/, "GROUP_CONCAT($1, ' ')").replace(/`(\w+)` = /g, '$1 = ');

function archiveDb(folder) {
    const file = path.join(folder, 'archive.sqlite');
    const main = new DatabaseSync(file);
    main.exec(TABLES);
    const second = new DatabaseSync(file);
    second.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 0');
    main.exec('PRAGMA busy_timeout = 0');
    // two words of MySQL that SQLite does not have
    main.function('LEAST', (a, b) => (a < b ? a : b));
    main.function('CONVERT_TZ', (time, from, to) => (Number.isNaN(Date.parse(time)) ? null : new Date(Date.parse(`${time.length > 10 ? time.replace(' ', 'T') : `${time}T00:00:00`}${from}`) + parseInt(to, 10) * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')));

    const db = {
        asked: [],
        before: () => null,      // a test sets this: an Error it returns is the answer to that question
        away: false,             // true: MySQL takes no connection
        onCommit: null,          // 'lost after', 'lost before', or a function (commit, rollback) => for an old transaction that stays open
        gate: { save: false },
        ahead: 0,                // so many milliseconds is the clock of MySQL ahead of the one of the server
        names: new Map(),        // the names of GET_LOCK: name -> the connection that holds it
        open: false,             // a transaction is open
        connections: new Set()
    };

    function ask(where, sql, params = [], timeout = null) {
        const flat = sql.replace(/\s+/g, ' ').trim();
        db.asked.push({ sql: flat, params, timeout });
        if (db.away) throw errorOf('ECONNREFUSED', { fatal: true });
        const error = db.before(flat, params);
        if (error) throw error;
        if (/visitor_save_gate/.test(flat)) return /^SELECT/.test(flat) ? (params[0] === 'save' && db.gate.save ? [{ 1: 1 }] : []) : { insertId: 1, affectedRows: 1 };
        if (/^INSERT INTO (deleted_record_counts|archived_leaves)/.test(flat)) return { insertId: 1, affectedRows: 1 };
        // rows that an open transaction holds: a reader that asks for a lock has to wait
        if (where === main && db.open && / FOR SHARE NOWAIT/.test(flat)) throw errorOf('ER_LOCK_NOWAIT');
        const list = /^INSERT .* VALUES \(\?/.test(flat);
        const [written, values] = list ? [flat, params.map(text)] : bound(flat, params);
        const statement = where.prepare(inSqlite(written).replace(/UTC_TIMESTAMP\(\)/g, `'${text(new Date(Date.now() + db.ahead))}'`));
        if (/^SELECT/.test(flat)) {
            return statement.all(...values).map((row) => {
                const plain = { ...row };
                for (const name of Object.keys(plain)) if (TIMES.test(name) && typeof plain[name] === 'string') plain[name] = new Date(`${plain[name].replace(' ', 'T')}Z`);
                return plain;
            });
        }
        try {
            const { changes, lastInsertRowid } = statement.run(...values);
            return { affectedRows: Number(changes), insertId: Number(lastInsertRowid) };
        } catch (busy) {
            if (/locked|busy/i.test(busy.message)) throw errorOf('ER_LOCK_WAIT_TIMEOUT');
            throw busy;
        }
    }

    const later = (work) => new Promise((resolve, reject) => { setImmediate(() => { try { resolve(work()); } catch (error) { reject(error); } }); });
    const query = (sql, params) => later(() => [ask(main, typeof sql === 'string' ? sql : sql.sql, params, sql.timeout)]);

    // a connection of the side pool that holds names, as GET_LOCK does it
    function nameQuery(connection, asked, params) {
        const { sql = asked, timeout = null } = Object(asked);
        return later(() => {
            if (db.away || (connection && connection.broken)) throw lost();
            const [name] = params || [];
            if (name) db.asked.push({ sql, params, timeout });
            const error = name && db.before(sql, params);
            if (error) throw error;
            if (/GET_LOCK/.test(sql)) {
                const free = !db.names.has(name) || db.names.get(name) === connection;
                if (free) db.names.set(name, connection);
                return [[{ got: free ? 1 : 0 }]];
            }
            if (/IS_USED_LOCK/.test(sql)) return [[{ mine: db.names.get(name) === connection ? 1 : 0 }]];
            if (/IS_FREE_LOCK/.test(sql)) return [[{ free: db.names.has(name) ? 0 : 1 }]];
            return [[{ 1: 1 }]];
        });
    }
    // a question with a limit takes a connection of its own (backend/core/answerLimit.js)
    const connection = { stream: {}, release() {}, destroy() {}, query: (sql, params, done) => { query(sql, params).then(([rows]) => done(null, rows), done); } };
    db.sidePool = (poolName) => ({ getConnection: (done) => setImmediate(done, null, connection), promise: () => (poolName === 'visitor-archive' ? {
        query: (sql, params) => nameQuery(null, sql, params),
        getConnection: () => later(() => {
            if (db.away) throw errorOf('ECONNREFUSED', { fatal: true });
            const connection = { broken: false, release() {}, query: (sql, params) => nameQuery(connection, sql, params) };
            connection.destroy = () => { connection.broken = true; db.connections.delete(connection); for (const [name, holder] of db.names) if (holder === connection) db.names.delete(name); };
            db.connections.add(connection);
            return connection;
        })
    } : { query }) });
    // MySQL goes away: every connection breaks and its names are free
    db.goAway = () => { db.away = true; for (const connection of [...db.connections]) connection.destroy(); };
    db.comeBack = () => { db.away = false; };

    db.pool = { getConnection: (done) => setImmediate(done, null, connection), promise: () => ({ query }) };
    db.all = (sql, params, done) => { query(sql, params).then(([rows]) => done(null, rows), (error) => done(error, null)); };
    db.run = (sql, params, done = () => {}) => { query(sql, params).then(([result]) => done.call({ changes: result.affectedRows }, null), (error) => done.call({ changes: 0 }, error)); };
    db.withTransaction = (work, done) => {
        setImmediate(() => {
            if (db.away) return done(errorOf('ECONNREFUSED', { fatal: true }));
            second.exec('BEGIN IMMEDIATE');
            db.open = true;
            const end = (how) => { if (db.open) { db.open = false; second.exec(how); } };
            const step = (then) => (sql, params, callback) => { later(() => ask(second, sql, params)).then((result) => then(callback, null, result), (error) => then(callback, error)); };
            work({
                all: step((callback, error, rows) => callback(error, rows)),
                run: step((callback, error, result) => callback.call({ changes: result ? result.affectedRows : 0 }, error))
            }, (error, result) => {
                if (error) { end('ROLLBACK'); return done(error); }
                const how = db.onCommit;
                db.onCommit = null;
                if (!how) { end('COMMIT'); return done(null, result); }
                if (typeof how === 'function') how(() => end('COMMIT'), () => end('ROLLBACK'));
                else end(how === 'lost after' ? 'COMMIT' : 'ROLLBACK');
                done(Object.assign(lost(), { commitUnknown: true }));
            });
        });
    };

    // for the tests themselves
    db.add = (table, row) => Number(main.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row).map(text)).lastInsertRowid);
    db.rows = (sql, ...values) => main.prepare(inSqlite(sql)).all(...values).map((row) => ({ ...row }));
    db.exec = (sql) => main.exec(sql);
    db.end = () => { main.close(); second.close(); fs.rmSync(folder, { recursive: true, force: true }); };
    return db;
}

// The waits of the code pass so many times as fast, and its own clock with them. Call it before the code is loaded.
// Gives a wait in real time
function fasterClock(times) {
    const { performance } = require('node:perf_hooks');
    const [now, timeout] = [performance.now.bind(performance), global.setTimeout];
    performance.now = () => now() * times;
    const timers = []; // what the code asked for, in its own milliseconds
    // a real disk does not get faster, so the time that a folder has for its answer stays
    const speed = () => (/folderTest\.js/.test(new Error().stack) ? 1 : times);
    global.setTimeout = (work, ms, ...rest) => { timers.push(ms); return timeout(work, ms / speed(), ...rest); };
    return Object.assign((ms) => new Promise((resolve) => { timeout(resolve, ms); }), { timers });
}

module.exports = { archiveDb, errorOf, lost, fasterClock };
// <Jun Kai end>
