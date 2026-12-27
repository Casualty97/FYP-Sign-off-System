#!/usr/bin/env node
// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Moves every encrypted value in the database to a new random ENCRYPTION_KEY and then writes that key into
// backend/.env. Encrypted values: users.email_encrypted and lost_found_reports.contact_info_encrypted (both
// AES-256-GCM "iv:authTag:data", the same as backend/core/auth.js).
//
//   node database/rotate-encryption-key.js                                  dry run: counts, writes nothing
//   node database/rotate-encryption-key.js --apply --database <name>        does it (the name must be the database
//                                                                            it connects to; the real one also
//                                                                            needs --real --backup <file or folder>)
//
// Stop the kiosk first (both servers): a server still running with the old key would not find returning visitors
// and would save new emails with the old key. The tool refuses while anything answers on ports 3000 or 3003, or on
// the PORT and KIOSK_PORT of the .env, on 127.0.0.1 and on its BIND_HOST.
// Order, so that no step can leave values nobody can read:
//   1. the new key is saved in backend/data/key-rotation/pending.key and the old key in old-key-<fingerprint>.txt
//   2. one transaction re-encrypts every value (each new value is decrypted again and compared before it is written)
//   3. after the commit backend/.env gets the new key (a new file renamed over the old one), then pending.key goes
// If it stops anywhere, run the same command again: it takes the key from pending.key and skips values that already
// open with it. Visitor archives already written keep the old key: keep old-key-<fingerprint>.txt with them.
// The users.email_lookup hashes fill again by themselves, because every email_encrypted value changes.
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DEV_KEY = crypto.createHash('sha256').update('rp-esg-kiosk-development-email-key').digest('hex'); // auth.js fallback
const COLUMNS = [
    { table: 'users', column: 'email_encrypted', keep: ', last_visit = last_visit' }, // else MySQL sets it to now for every visitor
    { table: 'lost_found_reports', column: 'contact_info_encrypted' },
];
const REAL_DATABASE = 'dp_kiosk_db';
const DB_SETTINGS = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];

function keyBytes(keyHex) {
    return Buffer.from(String(keyHex).slice(0, 64), 'hex');
}

function fingerprint(keyHex) {
    return crypto.createHash('sha256').update(keyBytes(keyHex)).digest('hex').slice(0, 16);
}

function encrypt(keyHex, text) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes(keyHex), iv);
    let data = cipher.update(text, 'utf8', 'hex');
    data += cipher.final('hex');
    return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data}`;
}

function decrypt(keyHex, value) {
    try {
        const parts = String(value).split(':');
        if (parts.length !== 3) return null;
        const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes(keyHex), Buffer.from(parts[0], 'hex'));
        decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
        let text = decipher.update(parts[2], 'hex', 'utf8');
        text += decipher.final('utf8');
        return text;
    } catch {
        return null;
    }
}

// What to do with one stored value: move it to the new key, leave it (already on the new key), or it opens with neither
function plan(value, oldKey, newKey) {
    const text = decrypt(oldKey, value);
    if (text !== null) return { action: 'move', text };
    if (newKey && decrypt(newKey, value) !== null) return { action: 'done' };
    return { action: 'unreadable' };
}

// The .env text with ENCRYPTION_KEY set to keyHex: the last ENCRYPTION_KEY line is replaced, or one is added
function withKey(text, keyHex) {
    const eol = String(text).includes('\r\n') ? '\r\n' : '\n';
    const lines = text ? String(text).split(/\r?\n/) : [];
    const pattern = /^\s*(?:export\s+)?ENCRYPTION_KEY\s*=/;
    let at = -1;
    lines.forEach((line, i) => { if (pattern.test(line)) at = i; });
    if (at >= 0) lines[at] = `ENCRYPTION_KEY=${keyHex}`;
    else {
        while (lines.length && lines[lines.length - 1] === '') lines.pop();
        lines.push(`ENCRYPTION_KEY=${keyHex}`, '');
    }
    return lines.join(eol);
}

function writeReplacing(file, text) {
    const temporary = `${file}.rotate-${process.pid}`;
    fs.writeFileSync(temporary, text, { mode: 0o600 });
    fs.renameSync(temporary, file);
}

// Where a running kiosk would answer: the given ports (3000 and 3003 unless --server-ports is used) plus PORT and
// KIOSK_PORT from the .env, on 127.0.0.1 and on BIND_HOST when it names one address (server.js then listens only there)
function serverTargets(fileEnv, ports, portsGiven) {
    const all = new Set();
    if (!portsGiven) {
        for (const name of ['PORT', 'KIOSK_PORT']) {
            const port = Number(fileEnv[name]);
            if (Number.isInteger(port) && port > 0 && port < 65536) all.add(port);
        }
    }
    for (const port of ports) all.add(port);
    const hosts = ['127.0.0.1'];
    const bind = String(fileEnv.BIND_HOST || '').trim();
    if (bind && !['0.0.0.0', '::', '127.0.0.1'].includes(bind)) hosts.push(bind);
    return hosts.flatMap((host) => [...all].map((port) => ({ host, port })));
}

// true when something answers on host:port
function answers(host, port) {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port });
        socket.setTimeout(1500);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.once('error', () => resolve(false));
    });
}

function option(args, name) {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
}

// --backup for the real database: an export-data.cmd file, a mysqldump file, or an update backup folder in
// data\backups. The tool makes no copy itself, so no extra copy of visitor data is kept. It can only check that the
// backup is there, not empty and made in the last 24 hours, not that it can be loaded back.
const BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
function backupProblem(given, now = Date.now()) {
    const how = 'Make one first with export-data.cmd or mysqldump, stop the kiosk, then name it with --backup <file or folder>.';
    if (!given) return `The real database needs --backup: the backup made just before this run. ${how}`;
    let stat;
    try {
        stat = fs.statSync(given);
    } catch {
        return `--backup ${given} was not found. ${how}`;
    }
    let newest = null;
    if (stat.isDirectory()) {
        for (const name of fs.readdirSync(given)) {
            const s = fs.statSync(path.join(given, name));
            if (s.isFile() && s.size > 0 && (!newest || s.mtimeMs > newest.mtimeMs)) newest = s;
        }
    } else if (stat.isFile() && stat.size > 0) {
        newest = stat;
    }
    if (!newest) return `--backup ${given} is empty. ${how}`;
    if (now - newest.mtimeMs > BACKUP_MAX_AGE_MS) return `--backup ${given} is more than 24 hours old, so emails saved since then are not in it. ${how}`;
    return null;
}

async function main(args) {
    const apply = args.includes('--apply');
    const envFile = path.resolve(option(args, '--env') || path.join(ROOT, 'backend', '.env'));
    const folder = path.join(path.dirname(envFile), 'data', 'key-rotation');
    const pendingFile = path.join(folder, 'pending.key');
    const ports = (option(args, '--server-ports') || '3000,3003').split(',').map(Number).filter(Boolean);

    // the key comes from the file only: a key set in the shell would win over the file at every server start
    if (process.env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is set in this shell. Open a new window without it and run again.');
    // the database comes from the same file the key is written to, or one database could get another install's key
    const shellDb = DB_SETTINGS.filter((name) => process.env[name] !== undefined);
    if (shellDb.length) throw new Error(`${shellDb.join(', ')} ${shellDb.length > 1 ? 'are' : 'is'} set in this shell. The database must come from ${envFile}: open a new window without ${shellDb.length > 1 ? 'them' : 'it'} and run again.`);
    let envText = '';
    try { envText = fs.readFileSync(envFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const fileKey = require('dotenv').parse(envText).ENCRYPTION_KEY;
    const oldKey = fileKey || DEV_KEY;
    require('dotenv').config({ path: envFile, quiet: true });
    delete process.env.ENCRYPTION_KEY;

    let pendingKey = null;
    try { pendingKey = fs.readFileSync(pendingFile, 'utf8').trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (pendingKey && !/^[0-9a-f]{64}$/.test(pendingKey)) throw new Error(`${pendingFile} does not hold a key. Look at it before running again.`);
    // the last run finished except for removing pending.key
    const onlyCleanupLeft = !!pendingKey && pendingKey === oldKey;
    if (onlyCleanupLeft) pendingKey = null;

    const mysql = require('mysql2/promise');
    const { isLocalDbHost } = require('../backend/core/dbHost');
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER || 'kiosk_user',
        password: process.env.DB_PASSWORD || 'kiosk123',
        database: process.env.DB_NAME || REAL_DATABASE,
        allowPublicKeyRetrieval: isLocalDbHost(process.env.DB_HOST),
    });
    try {
        const [[where]] = await conn.query('SELECT DATABASE() AS db, @@hostname AS host, @@port AS port');
        console.log(`Database: ${where.db} on ${where.host}:${where.port}${apply ? '' : '  (dry run, nothing is written)'}`);
        console.log(`Key now: fingerprint ${fingerprint(oldKey)}${fileKey ? '' : ' (no ENCRYPTION_KEY in the file: the public development key)'}`);
        if (pendingKey) console.log(`An earlier run was stopped: continuing with the key in ${pendingFile} (fingerprint ${fingerprint(pendingKey)}).`);

        if (onlyCleanupLeft) {
            console.log(`The last rotation already finished: ${path.relative(ROOT, envFile)} has the key from ${pendingFile}.`);
            if (apply) {
                fs.unlinkSync(pendingFile);
                console.log('Removed pending.key.');
            }
            return;
        }

        // a database from before migration 010 has no encrypted Lost & Found contacts
        const [present] = await conn.query(
            'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
        );
        const columns = COLUMNS.filter(({ table, column }) => present.some((p) => p.t === table && p.c === column));

        const found = [];
        for (const { table, column } of columns) {
            const [rows] = await conn.query(`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL AND ${column} <> '' ORDER BY id`);
            const counts = { move: 0, done: 0, unreadable: 0 };
            const unreadable = [];
            for (const row of rows) {
                const { action } = plan(row.value, oldKey, pendingKey);
                counts[action]++;
                if (action === 'unreadable') unreadable.push(row.id);
            }
            found.push({ table, column, counts, unreadable });
            console.log(`${table}.${column}: ${rows.length} value(s), ${counts.move} open with the key now${pendingKey ? `, ${counts.done} already on the new key` : ''}, ${counts.unreadable} open with neither${unreadable.length ? ` (ids ${unreadable.slice(0, 20).join(', ')}${unreadable.length > 20 ? ', ...' : ''})` : ''}`);
        }
        const unreadableTotal = found.reduce((n, f) => n + f.counts.unreadable, 0);
        if (!apply) {
            if (unreadableTotal) console.log('Values that open with neither key stay unreadable after a rotation; --leave-unreadable lets --apply go on without them.');
            return;
        }

        if (option(args, '--database') !== where.db) throw new Error(`--apply needs --database ${where.db} (the database this connects to), so the target is named on purpose.`);
        if (where.db === REAL_DATABASE) {
            if (!args.includes('--real')) throw new Error(`${REAL_DATABASE} is the kiosk's real database: make a backup first, then add --real --backup <the backup file>.`);
            const backupNote = backupProblem(option(args, '--backup'));
            if (backupNote) throw new Error(backupNote);
            console.log(`Backup named: ${option(args, '--backup')}. This tool only checked that it is there, not empty and recent, not what is inside it.`);
        }
        if (unreadableTotal && !args.includes('--leave-unreadable')) throw new Error(`${unreadableTotal} value(s) open with neither key. Nothing was changed. Add --leave-unreadable to leave them as they are.`);
        // PORT and BIND_HOST come from the same .env the servers read, so a kiosk moved to another port is found too
        for (const { host, port } of serverTargets(require('dotenv').parse(envText), ports, option(args, '--server-ports') !== undefined)) {
            if (await answers(host, port)) throw new Error(`Something answers on ${host}:${port}: stop the kiosk (both servers) first.`);
        }

        fs.mkdirSync(folder, { recursive: true });
        const backup = path.join(folder, `old-key-${fingerprint(oldKey)}.txt`);
        try {
            fs.writeFileSync(backup, `# ENCRYPTION_KEY used until ${new Date().toISOString()}. Visitor archives written before then need it.\nENCRYPTION_KEY=${oldKey}\n`, { flag: 'wx', mode: 0o600 });
        } catch (error) {
            if (error.code !== 'EEXIST') throw error; // kept from a stopped run with the same old key
        }
        const newKey = pendingKey || crypto.randomBytes(32).toString('hex');
        if (!pendingKey) fs.writeFileSync(pendingFile, `${newKey}\n`, { flag: 'wx', mode: 0o600 });

        let moved = 0;
        await conn.beginTransaction();
        try {
            for (const { table, column, keep = '' } of columns) {
                const [rows] = await conn.query(`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL AND ${column} <> '' ORDER BY id FOR UPDATE`);
                for (const row of rows) {
                    const step = plan(row.value, oldKey, newKey);
                    if (step.action !== 'move') continue;
                    const value = encrypt(newKey, step.text);
                    if (decrypt(newKey, value) !== step.text) throw new Error(`${table} ${row.id}: the new value does not decrypt to the same text`);
                    const [result] = await conn.query(`UPDATE ${table} SET ${column} = ?${keep} WHERE id = ? AND ${column} = ?`, [value, row.id, row.value]);
                    if (result.affectedRows !== 1) throw new Error(`${table} ${row.id} changed during the rotation`);
                    moved++;
                }
            }
            await conn.commit();
        } catch (error) {
            await conn.rollback();
            throw new Error(`${error.message}. Rolled back: the database still uses the old key, and the next run uses the key in ${pendingFile}.`);
        }
        console.log(`Moved ${moved} value(s) to the new key (fingerprint ${fingerprint(newKey)}).`);

        writeReplacing(envFile, withKey(envText, newKey));
        if (require('dotenv').parse(fs.readFileSync(envFile, 'utf8')).ENCRYPTION_KEY !== newKey) {
            throw new Error(`${envFile} does not read back with the new key. The key is still in ${pendingFile}: put it into the file by hand before starting the kiosk.`);
        }
        fs.unlinkSync(pendingFile);
        console.log(`${path.relative(ROOT, envFile)} now has the new key. The old key is in ${path.relative(ROOT, backup)}: keep it with the visitor archives written before today.`);
        console.log('Start the kiosk again.');
    } finally {
        await conn.end();
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then(() => process.exit(0)).catch((error) => {
        console.error('Stopped:', error.message);
        process.exit(1);
    });
}

module.exports = { main, encrypt, decrypt, fingerprint, plan, withKey, serverTargets, answers, backupProblem, DEV_KEY, COLUMNS, DB_SETTINGS };
// <Jun Kai end>
