// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Ends the sign-ins of one admin account. A session keeps the name and role from the moment of the sign-in, and the
// admin page's own requests keep it alive, so a deleted admin stayed signed in for as long as the tab was open.
//  - end(userId) gets the next number and notes it for that account;
//  - place() is the number of the last end(). A sign-in asks for it before the password or the kept sign-in is checked,
//    so a sign-in that was checked against the old account while the account was changed ends too;
//  - stamp(session, place) writes it into the session;
//  - dropEnded (right after the session setup in server.js, for every path) empties a session of that account with a
//    smaller number than its end. The request goes on with a new, empty session, so the sign-in checks answer as they
//    do for anyone who is not signed in.
// Numbers and no times: the clock of the PC can be set while the server runs. With times, a sign-in from before the change
// went on when the clock was set back in between, and a new one after the change was ended at once.
// The numbers are kept in memory, like the sessions themselves: a restart of the server ends both.
let ends = 0;
const ended = new Map(); // account id as text -> number of the last end()

// the id comes as a number from the database and as text from a route (/users/:id)
const key = (userId) => String(userId);

function end(userId) {
    if (userId === undefined || userId === null || userId === '') return;
    ends += 1;
    ended.set(key(userId), ends);
}

const place = () => ends;

function stamp(session, at = place()) {
    if (session) session.signInPlace = at;
}

function isEnded(session) {
    if (!session || !session.user) return false;
    const at = ended.get(key(session.user.id));
    return at !== undefined && !(session.signInPlace >= at); // a session without a number counts as old
}

function dropEnded(req, res, next) {
    if (!isEnded(req.session)) return next();
    req.session.regenerate(() => next());
}

// After an account was edited (PUT /users/:id). `target` is the row before the edit. A new name, role or password ends
// every sign-in of that account, because their sessions hold the old name and role. An admin who edited their own
// account stays signed in on this browser: this session takes the new name and role.
function accountChanged(req, target, { username, role, passwordChanged } = {}) {
    const renamed = username !== undefined && username !== target.username;
    const newRole = role !== undefined && role !== target.role;
    if (!renamed && !newRole && !passwordChanged) return;
    // a sign-in that somebody else ended while this edit was on its way stays ended
    const own = req.session && req.session.user && key(req.session.user.id) === key(target.id) && !isEnded(req.session);
    end(target.id);
    if (!own) return;
    if (renamed) req.session.user.username = username;
    if (newRole) req.session.user.role = role;
    stamp(req.session);
}

// for the tests
function reset() {
    ended.clear();
}

module.exports = { end, place, stamp, isEnded, dropEnded, accountChanged, reset };
// <Jun Kai end>
