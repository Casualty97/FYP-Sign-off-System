// Owner: Role 3, Jun Kai.
// What visitors saved after a backup was made, so that loading the backup back never loses it silently.
//   node newer-sign-offs.js last  --app <app folder> --out <file>                 the last number of each table, next to a backup
//   node newer-sign-offs.js newer --app <app folder> --since <file> --out <file> --summary <file>
//                                                                                 counts and saves the rows with a higher number
//   node newer-sign-offs.js add   --app <app folder> --from <file>                copies those rows into the loaded backup
// Exit codes: 0 done (newer: there are none), 10 there are newer rows and the file holds them, 1 it could not be done.
// The rows keep their numbers. That cannot clash: the backup ends before the first of them, and the kiosk is closed.
// Either every row is added or none. Not copied: changes to older rows (a returning visitor's visit count, admin edits).
// <Jun Kai start>
const fs = require('fs');
const path = require('path');

// in this order, because a row may only point at a row that is already there
const TABLES = ['users', 'feedback', 'feedback_answers', 'lost_found_reports', 'pledge_likes'];
const SOME = 10;

function readArgs(argv) {
    const args = { mode: argv[0] };
    for (let i = 1; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1];
    return args;
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, value) { fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); }

async function connect(app) {
    const modules = path.join(app, 'node_modules');
    const env = require(path.join(modules, 'dotenv')).parse(fs.readFileSync(path.join(app, 'backend', '.env')));
    const host = env.DB_HOST || '127.0.0.1';
    // MySQL asks for its key at the first login after it was started, which is this one after a power cut (backend/core/dbHost.js)
    const allowPublicKeyRetrieval = ['127.0.0.1', 'localhost'].includes(host);
    // dates and JSON stay the text MySQL gives, so they go back exactly as they were
    return require(path.join(modules, 'mysql2', 'promise')).createConnection({
        host, allowPublicKeyRetrieval, port: Number(env.DB_PORT) || 3307, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, dateStrings: true, jsonStrings: true
    });
}
async function columnsOf(db, table) {
    const [rows] = await db.query("SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]);
    return rows.map((row) => row.name);
}

async function readLast(db) {
    const last = {};
    for (const table of TABLES) {
        if (!(await columnsOf(db, table)).length) continue; // an older version does not have every table yet
        const [[row]] = await db.query('SELECT COALESCE(MAX(id), 0) AS id FROM ??', [table]);
        last[table] = Number(row.id);
    }
    if (last.feedback === undefined) throw new Error('the database has no table feedback');
    return last;
}

// A table of the backup that cannot be read now throws: "could not be counted" is never "none"
async function readNewer(db, last) {
    const rows = {};
    for (const table of TABLES.filter((name) => last[name] !== undefined)) {
        const [found] = await db.query('SELECT * FROM ?? WHERE id > ? ORDER BY id', [table, last[table]]);
        rows[table] = found;
    }
    return rows;
}
function describe(rows) {
    const count = (table) => (rows[table] || []).length;
    const all = TABLES.flatMap((table) => rows[table] || []);
    const first = all.map((row) => row.created_at).filter(Boolean).sort()[0] || null;
    const parts = [];
    if (count('feedback')) parts.push(`${count('feedback')} sign off${count('feedback') === 1 ? '' : 's'}`);
    if (count('lost_found_reports')) parts.push(`${count('lost_found_reports')} lost and found report(s)`);
    if (count('pledge_likes')) parts.push(`${count('pledge_likes')} like(s)`);
    if (!parts.length) parts.push(`${all.length} row(s) without a sign off`);
    return { signOffs: count('feedback'), rowCount: all.length, first, text: `${parts.join(', ')} saved after the backup was made${first ? `, the first on ${first}` : ''}` };
}

async function addRows(db, last, rows) {
    await db.beginTransaction();
    try {
        for (const table of TABLES.filter((name) => (rows[name] || []).length)) {
            const names = await columnsOf(db, table);
            const extra = Object.keys(rows[table][0]).filter((name) => !names.includes(name));
            if (extra.length) console.log(`  note  the version before has no ${table}.${extra.join(', ')}: what visitors saved there is only in newer-sign-offs.json`);
            for (const row of rows[table]) {
                // binary data does not survive the file, and mysql2 would save "[object Object]" without an error
                const odd = names.find((name) => row[name] && typeof row[name] === 'object');
                if (odd) throw new Error(`the column ${table}.${odd} cannot be copied`);
                await db.query('INSERT INTO ?? (??) VALUES (?)', [table, names, names.map((name) => row[name])]);
            }
            const [[now]] = await db.query('SELECT COUNT(*) AS n FROM ?? WHERE id > ?', [table, last[table]]);
            if (Number(now.n) !== rows[table].length) throw new Error(`${table} holds ${now.n} of ${rows[table].length} rows`);
        }
        await db.commit();
    } catch (error) {
        await db.rollback().catch(() => {});
        throw error;
    }
}

async function main(args, open = connect) {
    const db = await open(args.app);
    try {
        if (args.mode === 'last') {
            writeJson(args.out, await readLast(db));
            return 0;
        }
        if (args.mode === 'newer') {
            const last = readJson(args.since);
            const rows = await readNewer(db, last);
            const about = describe(rows);
            if (about.rowCount) writeJson(args.out, { ...about, last, rows });
            writeJson(args.summary, about); // small, so PowerShell 5.1 can read it however many rows there are
            return about.rowCount ? SOME : 0;
        }
        if (args.mode === 'add') {
            const saved = readJson(args.from);
            await addRows(db, saved.last, saved.rows);
            return 0;
        }
        throw new Error(`unknown mode ${args.mode}`);
    } finally {
        await db.end().catch(() => {});
    }
}

module.exports = { main, readArgs, describe, TABLES, SOME };
if (require.main === module) {
    main(readArgs(process.argv.slice(2))).then((code) => { process.exitCode = code; }, (error) => {
        // the code and not the whole message, which can hold a row of a visitor
        console.log(`  note  ${error.code || error.message}`);
        process.exitCode = 1;
    });
}
// <Jun Kai end>
