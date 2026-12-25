// Owner: Role 3, Jun Kai.
// The first minutes of a new version. The installer starts it and checks it, and a version that fails the check is taken
// back together with its database. A sign off saved in between would be lost, so nothing is saved until the check is done:
// the tablet shows the sentence below, keeps the filled in form, and the visitor presses Submit again a minute later.
// The installer names a file (KIOSK_UPDATE_HOLD) when it starts the kiosk and deletes it after the check. A normal start
// has no such name, and a file older than 15 minutes does not count, so an installer that was closed cannot block the kiosk.
// <Jun Kai start>
const fs = require('fs');

const LIMIT_MS = 15 * 60 * 1000;
const MESSAGE = 'The kiosk is being updated. Please try again in a minute.';

function held(file = process.env.KIOSK_UPDATE_HOLD, now = Date.now()) {
    if (!file) return false;
    try {
        const age = now - fs.statSync(file).mtimeMs;
        return age >= 0 && age < LIMIT_MS;
    } catch {
        return false;
    }
}

// Reading stays possible, and the heartbeats of the tablets, which only say that a tablet is there
function updateHold(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/health') || !held()) return next();
    res.set('Retry-After', '60');
    return res.status(503).json({ success: false, message: MESSAGE });
}

module.exports = { updateHold, held, MESSAGE, LIMIT_MS };
// <Jun Kai end>
