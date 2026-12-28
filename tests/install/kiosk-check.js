// Owner: Role 3, Jun Kai.
// Helper of the package install test (tests/install/package-flow.ps1), run with the Node.js inside an installed copy:
//   node kiosk-check.js login <port> <user> <ENV_NAME>   prints the HTTP status of an admin sign in (password from ENV_NAME)
//   node kiosk-check.js marker add <appDir>              adds the visitor "CI marker" to the installed database
//   node kiosk-check.js marker has <appDir>              exit 0 when the visitor "CI marker" is in the database
//   node kiosk-check.js visitor add <appDir>             adds one whole visitor with awkward text and an email locked with the kiosk's key
//   node kiosk-check.js visitor opens <appDir>           exit 0 when the emails of all these visitors open with the key of this install
//   node kiosk-check.js contents <appDir>                one line for each table: rows and a SHA-256 of their contents
//   node kiosk-check.js archives add <appDir> <folder>   adds two archive files to the list: one in the kiosk, one in <folder>
//   node kiosk-check.js archives moved <appDir> <folder> exit 0 when the first is in the list and on the disk of this install,
//                                                        and the second is still in the list with <folder>
//   node kiosk-check.js archives work <appDir> <file>    a server that works on an archive run until <file> is deleted. Then the run is
//                                                        cut off, and "archives end <appDir>" takes it away
//   node kiosk-check.js late <appDir> <file>             a sign off that is being saved while an export copies the database: it makes
//                                                        <file> when it has its number, and is saved when that copy is finished
//   node kiosk-check.js gone <appDir> <file>             the same, for a sign off that is deleted then
//   node kiosk-check.js scanner <port> <user> <ENV_NAME> prints the Bluetooth scanner's state and message, as the Assets page gets them
// <Jun Kai start>
const https = require('https');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
// from this repo, not the installed copy: an older installed version has no dbHost.js
const { isLocalDbHost } = require('../../backend/core/dbHost');

function login(port, username, envName) {
    const body = JSON.stringify({ username, password: process.env[envName] || '' });
    return new Promise((resolve) => {
        const req = https.request({ host: '127.0.0.1', port, path: '/api/admin/login', method: 'POST', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on('error', (e) => resolve(`error ${e.message}`));
        req.end(body);
    });
}

// Signs in, then asks for the assets the way the Assets page does: "<status> <message>" of the Bluetooth scanner
function scanner(port, username, envName) {
    const ask = (method, urlPath, body, cookie) => new Promise((resolve) => {
        const headers = body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {};
        if (cookie) headers.Cookie = cookie;
        const req = https.request({ host: '127.0.0.1', port, path: urlPath, method, rejectUnauthorized: false, headers }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] || [], text }));
        });
        req.on('error', (e) => resolve({ status: 0, cookies: [], text: e.message }));
        req.end(body || undefined);
    });
    return ask('POST', '/api/admin/login', JSON.stringify({ username, password: process.env[envName] || '' })).then((signIn) => {
        if (signIn.status !== 200) return `sign in failed (${signIn.status})`;
        const cookie = signIn.cookies.map((c) => c.split(';')[0]).join('; ');
        return ask('GET', '/api/admin/assets', null, cookie).then((res) => {
            try {
                const info = JSON.parse(res.text).scanner;
                return `${info.status} ${info.message}`;
            } catch {
                return `no scanner state (HTTP ${res.status})`;
            }
        });
    });
}

async function withDatabase(appDir, work) {
    const mysql = require(path.join(appDir, 'node_modules', 'mysql2', 'promise'));
    const env = {};
    for (const line of fs.readFileSync(path.join(appDir, 'backend', '.env'), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (m) env[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    const conn = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, allowPublicKeyRetrieval: isLocalDbHost(env.DB_HOST) });
    try { return await work(conn, env); } finally { await conn.end(); }
}

async function marker(action, appDir) {
    return withDatabase(appDir, async (conn) => {
        if (action === 'add') {
            await conn.query("INSERT INTO users (name, visit_count, last_visit) VALUES ('CI marker', 1, CURRENT_TIMESTAMP)");
            return 0;
        }
        const [[row]] = await conn.query("SELECT COUNT(*) AS n FROM users WHERE name = 'CI marker'");
        console.log(`CI marker rows: ${row.n}`);
        return Number(row.n) > 0 ? 0 : 1;
    });
}

// What a copy of a database can damage: letters outside ASCII, quotes, backslashes, line ends, an empty text next to
// NULL, JSON, and the email, which is only of use together with the key in backend/.env (the format of core/auth.js)
const TRICKY = 'Zo\u00eb \u9648\u4f1f \ud83c\udf31 "double" \'single\' back\\slash; -- %_`';
const ADDRESS = 'ci.restore@example.invalid';
const keyOf = (env) => Buffer.from(env.ENCRYPTION_KEY.slice(0, 64), 'hex');
async function visitor(action, appDir) {
    return withDatabase(appDir, async (conn, env) => {
        if (action === 'add') {
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(env), iv);
            const text = cipher.update(ADDRESS, 'utf8', 'hex') + cipher.final('hex');
            const [user] = await conn.query('INSERT INTO users (name, email_encrypted, visit_count, last_visit) VALUES (?, ?, 2, CURRENT_TIMESTAMP)', [TRICKY, [iv.toString('hex'), cipher.getAuthTag().toString('hex'), text].join(':')]);
            const [saved] = await conn.query('INSERT INTO feedback (user_id, comment, metadata, photo_path, admin_notes) VALUES (?, ?, ?, ?, ?)', [user.insertId, `${TRICKY}\r\nsecond line\ttab`, JSON.stringify({ pledge: TRICKY }), 'photos/ci-marker.txt', '']);
            const [questions] = await conn.query('SELECT id FROM questions ORDER BY id');
            for (const q of questions) await conn.query('INSERT INTO feedback_answers (feedback_id, question_id, answer_value) VALUES (?, ?, ?)', [saved.insertId, q.id, `${q.id} ${TRICKY}`]);
            await conn.query("INSERT INTO lost_found_reports (report_type, item_description, location_text, contact_info, details) VALUES ('lost', ?, 'desk', '', ?)", [TRICKY, TRICKY]);
            return questions.length ? 0 : 1;
        }
        const [rows] = await conn.query('SELECT email_encrypted FROM users WHERE name = ?', [TRICKY]);
        const opens = (row) => {
            const [iv, tag, text] = String(row.email_encrypted).split(':');
            const open = crypto.createDecipheriv('aes-256-gcm', keyOf(env), Buffer.from(iv, 'hex'), { authTagLength: 16 });
            open.setAuthTag(Buffer.from(tag, 'hex'));
            return open.update(text, 'hex', 'utf8') + open.final('utf8') === ADDRESS;
        };
        return rows.length && rows.every(opens) ? 0 : 1;
    });
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function archives(action, appDir, other) {
    return withDatabase(appDir, async (conn, env) => {
        if (action === 'end') return (await conn.query("DELETE FROM visitor_archives WHERE status = 'deleting'"))[0].affectedRows ? 0 : 1;
        const add = (row) => conn.query('INSERT INTO visitor_archives SET started_at = UTC_TIMESTAMP(), trigger_type = ?, ?', ['manual', row]);
        if (action === 'work') {
            // the lock is the one of the installed kiosk, so the export and the server must mean the same name
            const [{ insertId }] = await add({ status: 'deleting', stage: 'deleting' });
            Object.assign(process.env, env);
            const lock = require(path.join(appDir, 'backend', 'features', 'archive', 'runLock.js'));
            const letGo = lock.hold(insertId);
            while (await lock.isFree(insertId)) await sleep(50);
            fs.writeFileSync(other, '');
            while (fs.existsSync(other)) await sleep(100);
            letGo();
            return 0;
        }
        const places = [[path.join(appDir, 'backend', 'data', 'archives'), 'visitor-archive-ci-1.zip'], [other, 'visitor-archive-ci-2.zip']];
        if (action === 'add') {
            for (const [folder, name] of places) {
                fs.mkdirSync(folder, { recursive: true });
                fs.writeFileSync(path.join(folder, name), `stand in for ${name}`);
                await add({ status: 'done', stage: 'finished', finished_at: new Date(), folder, file_name: name, file_size: fs.statSync(path.join(folder, name)).size, file_state: 'present' });
            }
            return 0;
        }
        const [rows] = await conn.query("SELECT folder, file_name FROM visitor_archives WHERE file_state = 'present' ORDER BY file_name");
        console.log(JSON.stringify(rows));
        return JSON.stringify(rows.map((r) => [r.folder, r.file_name])) === JSON.stringify(places) && places.every((p) => fs.existsSync(path.join(...p))) ? 0 : 1;
    });
}

// Waits until an export has copied the database: env.txt is the first file that it writes after that
async function databaseCopied() {
    const copied = () => fs.readdirSync(os.tmpdir()).some((d) => d.startsWith('rpk-export-') && fs.existsSync(path.join(os.tmpdir(), d, 'content', 'env.txt')));
    for (const until = Date.now() + 60000; !copied(); await sleep(20)) if (Date.now() > until) throw new Error('no export came');
}

// Two visitors at the same time. The first one gets the lower number and is saved after the second one, and in between the
// export copies the database
async function late(appDir, readyFile) {
    return withDatabase(appDir, (first) => withDatabase(appDir, async (second) => {
        const signOff = async (conn, name) => {
            const [user] = await conn.query('INSERT INTO users (name, visit_count) VALUES (?, 1)', [name]);
            return (await conn.query("INSERT INTO feedback (user_id, comment) VALUES (?, 'late')", [user.insertId]))[0].insertId;
        };
        await first.beginTransaction();
        const lower = await signOff(first, 'CI late 1');
        const higher = await signOff(second, 'CI late 2');
        fs.writeFileSync(readyFile, '');
        await databaseCopied();
        await first.commit();
        return lower < higher ? 0 : 1;
    }));
}

async function gone(appDir, readyFile) {
    return withDatabase(appDir, async (conn) => {
        fs.writeFileSync(readyFile, '');
        await databaseCopied();
        const [deleted] = await conn.query("DELETE f FROM feedback f JOIN users u ON u.id = f.user_id WHERE u.name = 'CI late 2'");
        return deleted.affectedRows === 1 ? 0 : 1;
    });
}

// The tables that only change when a visitor, an admin or an update changes them, so two readings can be compared. A
// running kiosk itself writes the columns named here (the lookup of an email, which also moved last_visit in older versions, and the last
// sign in), and all health, audit and trace tables: those are left out. The last lines are every table's structure and
// the visitor photos.
const COMPARED = { users: ['email_lookup', 'email_lookup_iv', 'email_lookup_key', 'last_visit'], admin_users: ['last_login'], feedback: [], feedback_answers: [],
    questions: [], question_options: [], pledge_likes: [], lost_found_reports: [], archived_leaves: [], visitor_archives: [], deleted_record_counts: [], vip_management: [], schema_migrations: [] };
const MUST_HOLD = ['users', 'admin_users', 'feedback', 'feedback_answers', 'questions', 'lost_found_reports', 'schema_migrations'];
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
async function contents(appDir) {
    return withDatabase(appDir, async (conn) => {
        const lines = [];
        let empty = 0;
        for (const [table, skip] of Object.entries(COMPARED)) {
            const [rows] = await conn.query({ sql: `SELECT * FROM \`${table}\``, dateStrings: true });
            // an archive file in the kiosk's own folder has the folder of this install in the list, and after a move that is another one
            const own = path.join(appDir, 'backend', 'data');
            if (table === 'visitor_archives') for (const row of rows) if (row.folder && row.folder.startsWith(own)) row.folder = `(this kiosk)${row.folder.slice(own.length)}`;
            const kept = rows.map((row) => Object.entries(row).filter(([column]) => !skip.includes(column))).map((row) => JSON.stringify(row)).sort();
            if (!rows.length && MUST_HOLD.includes(table)) empty++;
            lines.push(`${table} ${rows.length} ${sha(kept.join('\n'))}`);
        }
        const [tables] = await conn.query('SHOW TABLES');
        const made = [];
        for (const name of tables.map((t) => Object.values(t)[0]).sort()) {
            const [[one]] = await conn.query(`SHOW CREATE TABLE \`${name}\``);
            // after a dump and a reload MySQL 8 also prints the character set in front of the collation it belongs to
            made.push(one['Create Table'].replace(/ AUTO_INCREMENT=\d+/, '').replace(/ CHARACTER SET \w+(?= COLLATE )/g, ''));
        }
        lines.push(`structure ${made.length} ${sha(made.join('\n'))}`);
        const uploads = path.join(appDir, 'uploads');
        const files = fs.readdirSync(uploads, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).sort();
        lines.push(`photos ${files.length} ${sha(files.map((f) => `${path.relative(uploads, f)} ${sha(fs.readFileSync(f))}`).join('\n'))}`);
        console.log(lines.join('\n'));
        return empty || !files.length ? 1 : 0; // two empty databases are equal too, and that would prove nothing
    });
}

(async () => {
    const [cmd, a, b, c] = process.argv.slice(2);
    if (cmd === 'login') { console.log(await login(Number(a), b, c)); process.exit(0); }
    if (cmd === 'marker') process.exit(await marker(a, b));
    if (cmd === 'visitor') process.exit(await visitor(a, b));
    if (cmd === 'archives') process.exit(await archives(a, b, c));
    if (cmd === 'late') process.exit(await late(a, b));
    if (cmd === 'gone') process.exit(await gone(a, b));
    if (cmd === 'contents') process.exit(await contents(a));
    if (cmd === 'scanner') { console.log(await scanner(Number(a), b, c)); process.exit(0); }
    console.log('usage: kiosk-check.js login <port> <user> <ENV_NAME> | marker add|has <appDir> | visitor add|opens <appDir> | archives add|moved|work|end <appDir> [folder or file] | late|gone <appDir> <file> | contents <appDir> | scanner <port> <user> <ENV_NAME>');
    process.exit(2);
})().catch((e) => { console.error(e.message); process.exit(1); });
// <Jun Kai end>
