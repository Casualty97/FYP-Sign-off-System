// <Jun Kai start>
// Finds returning visitors without decrypting every stored email. Each email is encrypted with a new random IV, so the
// same email never gives the same users.email_encrypted value and the old lookups decrypted all of them on every sign
// off, every passport and every daily limit check (about 0.2 s with 3,600 visitors, growing with each one).
// users.email_lookup (migration 019) holds a keyed hash of the lowercased email (auth.emailLookup), or 'undecryptable'
// for an email this key cannot open (the old lookups could never match those either). A lookup now only decrypts the
// rows whose hash matches, plus rows that are not filled yet, and keeps its own decrypt and compare as the final
// check, so the result is the same as before even while rows are still being filled.
// A row counts as filled only while email_lookup_iv equals the start of email_encrypted and email_lookup_key is this
// server's key fingerprint, so any code that writes email_encrypted again (a new email, a cleared email, a key
// rotation) or a server started with another key makes the row a candidate until it is filled again.
// Until migration 019 is applied, where() adds nothing and the old full decrypt runs.
// Migration 027 lets MySQL keep that answer itself, in users.email_lookup_valid: this server's key fingerprint on a filled
// row, NO_EMAIL on a row without an email, NULL on a row that is not filled. With its index a search reads the rows it
// looks for and no others. Until 027 is applied, the condition above works too, but it reads every visitor.
const db = require('../../core/db');
const auth = require('../../core/auth');

const UNDECRYPTABLE = 'undecryptable';
const NOT_FILLED = 'email_lookup IS NULL OR email_lookup_key IS NULL OR email_lookup_key <> ? OR email_lookup_iv IS NULL OR email_lookup_iv <> LEFT(email_encrypted, 32)';
// NOT_FILLED again, for the index of migration 027: the same rows, but written as ranges that MySQL can jump to. Between
// them lie the filled rows. The rows without an email are named, or a kiosk where few give one would read them all
const NO_EMAIL = 'no email, no hash'; // longer than any fingerprint
const NOT_FILLED_INDEXED = `email_lookup_valid IS NULL OR (email_lookup_valid <> ? AND email_lookup_valid <> '${NO_EMAIL}')`;
const RECHECK_MS = 60 * 1000;
const FILL_EVERY_MS = 30 * 1000;
const BATCH = 200;

let ready = false; // the columns of migration 019 are there
let indexed = false; // and the column of 027 with its index
let checkedAt = -Infinity; // by performance.now(): with the clock of the PC, a clock that is set back stopped the asking
let checking = null;

function side() {
    return db.sidePool('emailLookup', 1).promise();
}

// Are the columns there? Asked again every minute, so a database that is migrated while the server runs is picked up without
// a restart, and so is an older backup that is loaded while it runs: a search for a column it lacks fails every sign off
function checkColumns() {
    if (checking || performance.now() - checkedAt < RECHECK_MS) return checking || Promise.resolve(ready);
    checkedAt = performance.now();
    checking = side().query(
        `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
           AND COLUMN_NAME IN ('email_lookup', 'email_lookup_iv', 'email_lookup_key', 'email_lookup_valid')`
    ).then(([rows]) => {
        const n = Number(rows[0].n);
        ready = n >= 3; // three are the ones of 019, because 027 comes after it
        indexed = n === 4;
        return ready;
    }).catch(() => ready).finally(() => { checking = null; });
    return checking;
}
checkColumns();

// The extra condition for a SELECT on users that will decrypt and compare each email with `email`. The hash is made
// from the same string the caller compares, so a filled row whose hash differs could never have matched.
function where(email) {
    checkColumns();
    if (!ready) return { sql: '', params: [] };
    const hash = auth.emailLookup(email);
    if (!hash) return { sql: '', params: [] };
    const fingerprint = auth.keyFingerprint();
    // The oldest visitor first, as when every row was read: the save takes the first one with the same email and name
    if (indexed) return { sql: ` AND (${NOT_FILLED_INDEXED} OR (email_lookup_valid = ? AND email_lookup = ?)) ORDER BY id`, params: [fingerprint, fingerprint, hash] };
    return { sql: ` AND (${NOT_FILLED} OR email_lookup = ?)`, params: [fingerprint, hash] };
}

let sweeping = false;

async function sweep() {
    if (sweeping || !(await checkColumns())) return { filled: 0, undecryptable: 0 };
    sweeping = true;
    let filled = 0;
    let undecryptable = 0;
    try {
        const conn = side();
        const fingerprint = auth.keyFingerprint();
        // a cleared email also clears its hash. last_visit = last_visit: else MySQL sets it to now, and a fill is no visit
        await conn.query(
            `UPDATE users SET email_lookup = NULL, email_lookup_iv = NULL, email_lookup_key = NULL, last_visit = last_visit
             WHERE (email_encrypted IS NULL OR email_encrypted = '') AND email_lookup IS NOT NULL`
        );
        let lastId = 0;
        for (;;) {
            const [rows] = await conn.query(
                `SELECT id, email_encrypted FROM users
                 WHERE id > ? AND email_encrypted IS NOT NULL AND email_encrypted <> '' AND (${NOT_FILLED})
                 ORDER BY id LIMIT ${BATCH}`,
                [lastId, fingerprint]
            );
            if (!rows.length) break;
            for (const row of rows) {
                lastId = row.id;
                const email = auth.tryDecryptEmail(row.email_encrypted);
                const value = email ? auth.emailLookup(email) : UNDECRYPTABLE;
                // only if email_encrypted is still the value just decrypted
                const [result] = await conn.query(
                    `UPDATE users SET email_lookup = ?, email_lookup_iv = LEFT(email_encrypted, 32), email_lookup_key = ?, last_visit = last_visit
                     WHERE id = ? AND email_encrypted = ?`,
                    [value, fingerprint, row.id, row.email_encrypted]
                );
                if (!result.affectedRows) continue;
                if (email) filled++; else undecryptable++;
            }
            await new Promise((resolve) => setImmediate(resolve));
        }
    } catch (error) {
        console.warn(`⚠️  Email lookup fill stopped for now: ${error.message}`);
    } finally {
        sweeping = false;
    }
    if (filled || undecryptable) {
        console.log(`Email lookup: filled ${filled} visitor email hash(es)${undecryptable ? `, ${undecryptable} email(s) do not decrypt with this key` : ''}`);
    }
    return { filled, undecryptable };
}

let timer = null;
// The load lab (scripts/load-lab.js) runs with its own random key on a shared test database: a fill there would mark
// every visitor it did not create as undecryptable, so it turns the fill off with EMAIL_LOOKUP_FILL=off
function start({ env = process.env } = {}) {
    if (timer) return;
    if (env.EMAIL_LOOKUP_FILL === 'off') return;
    sweep();
    timer = setInterval(sweep, FILL_EVERY_MS);
    timer.unref();
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = { where, sweep, start, stop, checkColumns, NOT_FILLED, NOT_FILLED_INDEXED, NO_EMAIL, UNDECRYPTABLE };
// <Jun Kai end>
