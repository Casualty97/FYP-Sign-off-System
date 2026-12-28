// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A limit on wrong passwords at the admin sign-in. Without it a password can be guessed for as long as someone likes.
//  - 5 wrong passwords for one username from one address within 15 minutes: that username is locked for that address
//    for 15 minutes. Another address can still sign in, so nobody locks the real admin out from another PC;
//  - 20 wrong passwords from one address within 15 minutes, whatever the usernames: that address is locked for
//    15 minutes, so trying one password on many usernames does not get around the first rule.
// Looking at a password is slow, so tries that arrive together would all pass a limit that only counts afterwards.
// signIn below therefore gives each try a place first: the wrong passwords so far and the tries being looked at now
// never go over the two numbers above. A try without a place waits for one and is not refused, so many right sign-ins
// at once from one shared address all work, and only passwords that were really wrong lock anything.
// Kept in memory: a restart of the server clears it.
const { AsyncResource } = require('async_hooks');

const MAX_PER_NAME = 5;
const MAX_PER_ADDRESS = 20;
const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
// How long one try may take, waiting and looking together. Longer than the 30 s a connection to the database may take
// (db.js), so a database that is down answers with its own error first
const ANSWER_MS = 45 * 1000;
const MAX_NAME_LENGTH = 100; // a username has at most 50 characters (schema.sql); a longer text is no account
const MAX_KEYS = 5000; // one address makes at most 21 keys in 15 minutes, so this is more than 200 addresses
const tries = new Map(); // key -> { fails: [times of wrong passwords], lockedUntil }
const running = new Map(); // key -> how many tries are being looked at now
const lines = new Map(); // address -> the tries that wait for a place, oldest first

// MySQL finds systemadmin also when it is written with capitals, accents, full width letters or characters that print
// nothing, so the name is counted without them. Letters that NFKD does not take apart, for example đ and ø, still
// count as another name; the limit of the address holds for those
const cleanName = (username) => String(username || '').normalize('NFKD').replace(/[\p{M}\p{C}]/gu, '')
    .trim().slice(0, MAX_NAME_LENGTH).toLowerCase();
const nameKey = (username, address) => `name:${cleanName(username)}|${address || ''}`;
const addressKey = (address) => `address:${address || ''}`;
const limitsOf = (username, address) => [[nameKey(username, address), MAX_PER_NAME], [addressKey(address), MAX_PER_ADDRESS]];

// { blocked, retryAfterMs, byAddress }. byAddress: the limit of the address is the one that lasts longer, so others at
// that address may have typed the wrong passwords
function lockOf(limits, now) {
    const [name, address] = limits.map(([key]) => tries.get(key)?.lockedUntil || 0);
    const until = Math.max(name, address, now);
    return { blocked: until > now, retryAfterMs: until - now, byAddress: address > name };
}

// a wrong password. True when this one started a lock
function fail(username, address) {
    const now = Date.now();
    let locked = false;
    for (const [key, max] of limitsOf(username, address)) {
        const entry = tries.get(key) || { fails: [], lockedUntil: 0 };
        entry.fails = entry.fails.filter((time) => now - time < WINDOW_MS);
        entry.fails.push(now);
        if (entry.fails.length >= max) {
            entry.lockedUntil = now + LOCK_MS;
            entry.fails = [];
            locked = true;
        }
        tries.delete(key); // taken out first, so the keys stay in the order of their last wrong password
        tries.set(key, entry);
    }
    if (tries.size > 500) prune(now);
    return locked;
}

// a place is free while the wrong passwords and the tries being looked at now stay under both limits
function hasPlace(limits, now) {
    return limits.every(([key, max]) => {
        const entry = tries.get(key);
        const wrong = entry ? entry.fails.filter((time) => now - time < WINDOW_MS).length : 0;
        return wrong + (running.get(key) || 0) < max;
    });
}

// Was the password wrong? auth.loginUser answers every refusal as an error. One with a code or the mark "fatal" comes
// from the database, and "Authentication failed" means that the server could not finish a check. Neither is a wrong
// password. Any other error counts as one.
const isWrongPassword = (err) => !err.code && !err.fatal && err.message !== 'Authentication failed';

// For the routes that ask an admin for the password again. True when nobody could look at it: the answer is given then, and it
// never says "Invalid password", because that is wrong and would count as a wrong try (requestLimit.passwordChecks)
function notChecked(err, res) {
    if (!err || isWrongPassword(err)) return false;
    res.status(503).json({ success: false, error: NOT_CHECKED_TEXT });
    return true;
}

// One try to sign in. look(answer) looks at the password and calls answer(err, user), as auth.loginUser does. answer
// returns true when this wrong password started a lock, also when that is found out after ANSWER_MS.
// Resolves with one of:
//   { blocked: true, retryAfterMs, byAddress }   too many wrong passwords, this one was not looked at
//   { late: true }                    no answer within ANSWER_MS. A wrong one that is found out later still counts
//   { err, user, locked }             what look answered; locked is true when this wrong password started a lock
function signIn(username, address, look) {
    look = AsyncResource.bind(look); // a try that waited is started by the end of another one, but it belongs to its own request
    return new Promise((resolve, reject) => {
        const turn = { limits: limitsOf(username, address), waiting: true };
        let holdsPlace = false;
        let answered = false;
        // the end of the try: its place goes to the next one, once
        const leave = () => {
            clearTimeout(timer);
            turn.waiting = false;
            if (!holdsPlace) return;
            holdsPlace = false;
            for (const [key] of turn.limits) {
                const others = (running.get(key) || 0) - 1;
                if (others > 0) running.set(key, others); else running.delete(key);
            }
            setImmediate(serve, address);
        };
        const timer = setTimeout(() => { leave(); resolve({ late: true }); }, ANSWER_MS);
        timer.unref();
        turn.refuse = (lock) => { leave(); resolve(lock); };
        turn.look = () => {
            turn.waiting = false;
            holdsPlace = true;
            for (const [key] of turn.limits) running.set(key, (running.get(key) || 0) + 1);
            const answer = (err, user) => {
                if (answered) return false; // one try counts once, however often it is answered
                answered = true;
                const locked = !!err && isWrongPassword(err) && fail(username, address);
                if (!err && holdsPlace) success(username, address);
                leave();
                resolve({ err, user, locked });
                return locked;
            };
            try {
                look(answer);
            } catch (error) {
                answered = true;
                leave();
                reject(error);
            }
        };
        if (!start(turn)) lines.set(address, [...(lines.get(address) || []), turn]);
    });
}

// Refuses a try whose username or address is locked, looks at one that has a place, else false: it has to wait
function start(turn) {
    const now = Date.now();
    const lock = lockOf(turn.limits, now);
    if (lock.blocked) turn.refuse(lock);
    else if (hasPlace(turn.limits, now)) turn.look();
    else return false;
    return true;
}

// The tries of one address that wait, oldest first
function serve(address) {
    const left = (lines.get(address) || []).filter((turn) => turn.waiting && !start(turn));
    if (left.length) lines.set(address, left); else lines.delete(address);
}

// the right password clears the count of that username from that address (the count of the address stays)
function success(username, address) {
    tries.delete(nameKey(username, address));
}

// <Jun Kai/> after a password reset: the lock of that username ends on every address (the address counts stay)
function forgetName(username) {
    const begins = `name:${cleanName(username)}|`;
    for (const key of [...tries.keys()]) if (key.startsWith(begins)) tries.delete(key);
}

function prune(now) {
    for (const [key, entry] of tries) {
        if (entry.lockedUntil <= now && !entry.fails.some((time) => now - time < WINDOW_MS)) tries.delete(key);
    }
    // still too many: the ones whose last wrong password is the longest ago go first
    for (const key of tries.keys()) {
        if (tries.size <= MAX_KEYS) break;
        tries.delete(key);
    }
}

function message(retryAfterMs, byAddress = false) {
    const minutes = Math.max(1, Math.ceil(retryAfterMs / 60000));
    return `Too many wrong passwords${byAddress ? ' from this network' : ''}. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

const NOT_CHECKED_TEXT = 'The password could not be checked, because the database did not answer. Nothing was done. Please try again in a few minutes.';
const LATE_TEXT = 'The sign in took too long to check, so nobody was signed in. Please try again in a minute.';

// for the tests
function reset() {
    tries.clear();
    running.clear();
    lines.clear();
}
const sizes = () => ({ tries: tries.size, running: running.size, lines: lines.size });

module.exports = { signIn, isWrongPassword, notChecked, message, reset, sizes, forgetName, LATE_TEXT, MAX_NAME_LENGTH, MAX_PER_NAME, MAX_PER_ADDRESS, WINDOW_MS, LOCK_MS, ANSWER_MS, MAX_KEYS };
// <Jun Kai end>
