// Owner: Role 3, Jun Kai.
// "Keep me signed in for 1 day" on the admin login (supervisor meeting 04): a random token in an httpOnly cookie; the
// server keeps only its SHA-256 hash (backend/data/remember-tokens.json), never the password. While the token is valid
// the server signs the admin back in by itself, also after the 30-minute session ran out or the server restarted.
// The token ends after 24 hours, on Logout, or when the admin's password changes or the account is removed.
// The pure parts are unit-tested in tests/unit/rememberMe.test.js, the restored sign-in in rememberMeRestore.test.js.
// <Jun Kai start>
const crypto = require('crypto');
const express = require('express');
const paths = require('./paths');
const { readJson, writeJsonAtomic } = require('./jsonFile');

const COOKIE = 'esg_admin_remember';
const LIFETIME_MS = 24 * 60 * 60 * 1000;
const MAX_PER_USER = 10;
const FILE_NAME = 'remember-tokens.json';
const db = () => require('./db');
const adminSessions = require('./adminSessions');
// how long the account check may take: a database that hangs never answers, so after this the token counts as not
// checked, as on a database error. restoreWait.ms is the limit in use (the unit tests make it shorter)
const RESTORE_WAIT_MS = 3000;
const restoreWait = { ms: RESTORE_WAIT_MS };

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
// a short fingerprint of the stored password hash: a new password ends every token made with the old one
const passwordMark = (passwordHash) => sha256(passwordHash || '').slice(0, 16);

// "a=1; esg_admin_remember=xyz" -> "xyz" (no cookie-parser in this app)
function readCookie(header, name = COOKIE) {
    for (const part of String(header || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) {
            try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
        }
    }
    return null;
}

// Keeps the tokens that have not expired and at most MAX_PER_USER per admin (the newest)
function prune(records, now = Date.now()) {
    const alive = (records || []).filter((r) => r && r.hash && Date.parse(r.expiresAt) > now);
    const byUser = new Map();
    for (const r of alive.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
        const list = byUser.get(r.userId) || [];
        if (list.length < MAX_PER_USER) list.push(r);
        byUser.set(r.userId, list);
    }
    return [...byUser.values()].flat();
}

// The record for a token, or null when it is unknown or expired
function findRecord(records, token, now = Date.now()) {
    if (!token) return null;
    const hash = sha256(token);
    return (records || []).find((r) => r.hash === hash && Date.parse(r.expiresAt) > now) || null;
}

const load = () => {
    const value = readJson(paths.dataFile(FILE_NAME), []);
    return Array.isArray(value) ? value : [];
};
const save = (records) => writeJsonAtomic(paths.dataFile(FILE_NAME), records);

function cookieOptions(req, maxAge) {
    return { httpOnly: true, secure: !!req.secure, sameSite: 'strict', path: '/api/admin', maxAge };
}

// After a good login with the box ticked: a new token for this browser. user: { id, username } from the login.
// done(error, expiresAt) runs after the cookie is set, so the login answer carries it.
function issue(req, res, user, done) {
    db().all('SELECT password_hash FROM admin_users WHERE id = ?', [user.id], (err, rows) => {
        if (err || !rows || !rows[0]) return done(err || new Error('Account not found'));
        // the account was changed while its old password was checked: this sign-in ends, so nothing is kept for it
        if (adminSessions.isEnded(req.session)) return done(new Error('The account was changed during the sign in'));
        const now = Date.now();
        const token = crypto.randomBytes(32).toString('base64url');
        const record = {
            hash: sha256(token),
            userId: user.id,
            username: user.username,
            passwordMark: passwordMark(rows[0].password_hash),
            createdAt: new Date(now).toISOString(),
            expiresAt: new Date(now + LIFETIME_MS).toISOString()
        };
        try {
            save(prune([...load(), record], now));
        } catch (saveErr) {
            return done(saveErr);
        }
        res.cookie(COOKIE, token, cookieOptions(req, LIFETIME_MS));
        done(null, record.expiresAt);
    });
}

// Logout: this browser's token goes
function revoke(req, res) {
    const token = readCookie(req.headers.cookie);
    if (!token) return; // this browser keeps nobody signed in
    const hash = sha256(token);
    const records = load();
    const kept = records.filter((r) => r.hash !== hash);
    if (kept.length !== records.length) save(kept);
    res.clearCookie(COOKIE, cookieOptions(req, undefined));
}

// Middleware on /api/admin: no session but a valid token -> a fresh session for that admin, if the account is still
// active and its password unchanged; a bad or expired token is cleared. While the database does not answer, or does not
// answer within restoreWait.ms, the token signs nobody in and is kept
function restore(req, res, next) {
    if (!req.session || req.session.user) return next();
    const token = readCookie(req.headers.cookie);
    if (!token) return next();
    const records = load();
    const record = findRecord(records, token);
    if (!record) {
        res.clearCookie(COOKIE, cookieOptions(req, undefined));
        return next();
    }
    // the account could not be checked: nobody is signed in, and the token and its cookie stay for a later request.
    // Only an answer that shows no such account ends the token. The mark lets the route below tell the login page that
    // the token did not end
    let done = false;
    const unchecked = () => {
        done = true;
        req.rememberUnchecked = true;
        next();
    };
    const timer = setTimeout(() => { if (!done) unchecked(); }, restoreWait.ms);
    const place = adminSessions.place(); // before the account is read: a change of it from here on ends this sign-in
    const answered = (err, rows) => {
        // an answer after the limit changes nothing: the request went on without it and its answer may be sent already
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) {
            req.rememberUnchecked = true;
            return next();
        }
        const user = rows && rows[0];
        if (!user || passwordMark(user.password_hash) !== record.passwordMark) {
            save(records.filter((r) => r.hash !== record.hash));
            res.clearCookie(COOKIE, cookieOptions(req, undefined));
            return next();
        }
        // a new session id for the restored sign-in
        req.session.regenerate((regenErr) => {
            if (regenErr) return next();
            req.session.user = { id: user.id, username: user.username, role: user.role };
            adminSessions.stamp(req.session, place);
            req.session.rememberUntil = record.expiresAt;
            next();
        });
    };
    try {
        db().all('SELECT id, username, role, password_hash FROM admin_users WHERE id = ? AND is_active = 1 AND is_deleted = 0', [record.userId], answered);
    } catch {
        if (!done) {
            clearTimeout(timer);
            unchecked();
        }
    }
}

// GET /api/admin/remember: the page asks on load whether this browser is still signed in. A token that is still good
// while its account could not be checked answers 503: nobody is signed in, and the page keeps its note for a later load
const router = express.Router();
router.get('/', (req, res) => {
    const signedIn = Boolean(req.session && req.session.user);
    if (!signedIn && req.rememberUnchecked === true) return res.status(503).json({ success: false, unchecked: true, error: 'The sign in could not be checked' });
    if (!signedIn) return res.status(401).json({ success: false, error: 'Not signed in on this browser' });
    res.json({ success: true, user: req.session.user, rememberUntil: req.session.rememberUntil || null });
});

module.exports = { issue, revoke, restore, router, readCookie, prune, findRecord, passwordMark, sha256, COOKIE, LIFETIME_MS, MAX_PER_USER, RESTORE_WAIT_MS, restoreWait };
// <Jun Kai end>
