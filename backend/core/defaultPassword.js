// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// database/schema.sql makes the first admin account, and everyone can read the password in that file, because the code
// is public. This looks whether that password still opens the account, so a System Admin is told to change it.
// It only reads: no sign in is counted, no audit row is written and the account stays as it is. The password is read
// from the file for each look and is never printed or sent.
const fs = require('fs');
const path = require('path');
const auth = require('./auth');
const paths = require('./paths');
const { untilAnswered } = require('./untilAnswered');

const SCHEMA_FILE = path.join(paths.ROOT, 'database', 'schema.sql');
const START_DELAY_MS = 20 * 1000; // MySQL may still be starting when the server starts
const ASK_TIMEOUT_MS = 2000;

// the rule of the sign in (auth.loginUser): an account that is switched off or in Deleted Users does not count
const ACTIVE = 'SELECT username, password_hash FROM admin_users WHERE username = ? AND is_active = 1 AND (is_deleted = 0 OR is_deleted IS NULL)';

// One row of values, read from the place after its opening bracket. A value in quotes may hold commas and brackets, and
// a quote inside it is written twice or after a backslash. A value without quotes (NULL, a number) reads as null.
function readRow(sql, start) {
    const values = [null];
    for (let i = start; i < sql.length; i++) {
        if (sql[i] === ')') return { values, end: i + 1 };
        if (sql[i] === ',') values.push(null);
        if (sql[i] !== "'") continue;
        let text = '';
        for (i++; i < sql.length; i++) {
            if (sql[i] === '\\') i++;
            else if (sql[i] === "'" && sql[i + 1] === "'") i++;
            else if (sql[i] === "'") break;
            text += sql[i];
        }
        values[values.length - 1] = text;
    }
    return null;
}

// the accounts an SQL text makes, with the password it writes for each
function accountsIn(sql) {
    const accounts = [];
    for (const insert of sql.matchAll(/INSERT INTO `?admin_users`? *\(([^)]*)\)\s*VALUES\s*\(/gi)) {
        const columns = insert[1].split(',').map((name) => name.replace(/[`\s]/g, ''));
        const nextRow = /\s*,\s*\(/y;
        let row = readRow(sql, insert.index + insert[0].length);
        while (row) {
            const username = row.values[columns.indexOf('username')];
            const password = row.values[columns.indexOf('password_hash')];
            if (row.values.length === columns.length && username && password) accounts.push({ username, password });
            nextRow.lastIndex = row.end;
            row = nextRow.test(sql) ? readRow(sql, nextRow.lastIndex) : null;
        }
    }
    return accounts;
}

function activeAccount(username) {
    const db = require('./db');
    let timer;
    const asked = new Promise((resolve, reject) => db.get(ACTIVE, [username], (error, row) => (error ? reject(error) : resolve(row))));
    return Promise.race([
        asked,
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', asked })), ASK_TIMEOUT_MS); })
    ]).finally(() => clearTimeout(timer));
}

// the two ways the sign in accepts a password: the bcrypt value, and the plain text that a new database still holds
const opens = async (password, stored) => (await auth.verifyPassword(password, stored)) || (!auth.isBcryptHash(stored) && stored === password);

const words = (name) => `The account ${name} still has its default password, which everyone can read in the public code. To change it, sign in as ${name}, open the Users page, press Edit my account and set a new password.`;

const looks = new Map(); // account -> { stored, open }: what the last look found, and for which stored value
let said = false;

// The accounts that the default password opens now. A stored value that is new is looked at in the background, and until
// that is done nothing is said about it. The names come from the database, so a wrongly read file shows nothing of itself.
async function openAccounts() {
    const open = [];
    for (const { username, password } of accountsIn(await fs.promises.readFile(SCHEMA_FILE, 'utf8'))) {
        const account = await activeAccount(username);
        if (!account) continue;
        const last = looks.get(username);
        if (last && last.stored === account.password_hash) {
            if (last.open) open.push(account.username);
            continue;
        }
        const look = { stored: account.password_hash, open: false };
        looks.set(username, look);
        opens(password, look.stored).then((yes) => {
            look.open = yes;
            if (!yes || said) return;
            said = true;
            console.log(`⚠️  ${words(account.username)}`); // not a warning: the anomaly detection would open an incident for it
        });
    }
    return open;
}

// The checks for the System Health page, with the line on the database card, after the warnings about the email key.
// Without the file, the account or an answer of the database there is no line.
async function withLine(checks) {
    const card = checks.find((check) => check.key === 'database');
    if (!card || card.status === 'down') return checks;
    const open = await openAccounts().catch(() => []);
    if (!open.length) return checks;
    const warnings = [...(card.detail.warnings || []), ...open.map(words)];
    return checks.map((check) => (check === card ? { ...card, detail: { ...card.detail, warnings } } : check));
}

// only the admin server asks for this (server.js)
function checkAtStart() {
    setTimeout(untilAnswered(openAccounts), START_DELAY_MS).unref();
}

const reset = () => { looks.clear(); said = false; };

module.exports = { accountsIn, withLine, checkAtStart, reset, START_DELAY_MS };
// <Jun Kai end>
