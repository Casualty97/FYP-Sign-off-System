// Owner: shared (lead: Role 3, Jun Kai).
// Writes one audit_logs row, for every feature router.
// In a started server the entry goes to a file on this PC first (pendingAudit.js), so it is not lost while the database
// is down.
// <Jun Kai start>
const db = require('./db');
const pendingAudit = require('./pendingAudit');

// no longer than its column, so a long value cannot make the database refuse the entry
const cut = (value, length) => (value === null || value === undefined ? null : String(value).slice(0, length));

// the requests with a row from their own route, and the action that auditActions.js wrote for a request
const byRoute = new WeakSet();
const fromOutside = new WeakMap();
const begun = new WeakMap(); // request -> the action that beforeDelete() noted, and its entry on this PC
const MAX_INT = 2147483647;

// at: when it was asked for, when that is earlier than now (Start kiosk answers up to half a minute later)
function logAudit(action, adminUsername, targetType = null, targetId = null, req = null, at = undefined) {
    if (req && fromOutside.get(req) === action) return; // a route that writes the same row later than its answer
    if (req) byRoute.add(req);
    const entry = entryOf(action, adminUsername, targetType, targetId, req);
    const note = req && begun.get(req);
    // a request without a sign in (a forgotten password) can take only a few of the places for waiting entries
    const open = Boolean(req) && !(req.session && req.session.user);
    const kept = pendingAudit.keep(entry, { open, at, id: note && note.action === action ? note.id : undefined });
    if (kept) return;

    // no started server (a test or a script), or the file could not be written: fire and forget, like the original
    db.run('INSERT INTO audit_logs (action, admin_username, target_type, target_id, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
        [entry.action, entry.username, entry.targetType, entry.targetId, entry.ip, entry.userAgent], (err) => {
            if (err) console.error(`Audit log failed: ${entry.action} (${err.code || err.name})`); // its message can hold the values
        });
}

function entryOf(action, adminUsername, targetType, targetId, req) {
    // target_id is an INT column: text ids go into target_type instead
    let targetIdValue = null;
    let targetTypeValue = targetType;
    if (targetId !== null && targetId !== undefined && /^\d+$/.test(String(targetId)) && Number(targetId) <= MAX_INT) targetIdValue = Number(targetId);
    else if (targetId) targetTypeValue = String(targetType ? `${targetType}:${targetId}` : targetId).slice(0, 50);

    const ip = req ? req.ip || req.headers['x-forwarded-for'] || (req.connection && req.connection.remoteAddress) : 'unknown';
    const userAgent = req ? req.headers['user-agent'] : 'unknown';

    return {
        action: cut(action, 100), username: cut(adminUsername, 100), targetType: cut(targetTypeValue, 50), targetId: targetIdValue,
        ip: cut(ip, 45), userAgent: cut(userAgent, 512)
    };
}

// Call this right before a route deletes records. The line "not known if deleted" is on this PC from then on, and it is only
// sent when this server stops before the route is done. The line that logAudit writes for the same action takes its place,
// and an answer without such a line means that nothing was deleted
function beforeDelete(req, res, action, targetType, targetId) {
    const note = pendingAudit.begin(entryOf(action, req.session.user.username, `${targetType}:not known if deleted`, targetId, req));
    if (!note) return;
    begun.set(req, { action, ...note });
    const json = res.json.bind(res);
    res.json = (body) => { note.end(); return json(body); };
}

// Call this after the line of a download, which is written when it starts. A file that did not go out as a whole gets a second
// line, because the first one alone looks like a file that somebody has now. For a text that is sent in one piece Node calls
// the answer finished also when the browser left, and then only the closed connection tells it
function watchDownload(req, res, action, adminUsername, targetType, targetId = null) {
    res.once('close', () => {
        if (!res.writableFinished || req.socket.destroyed || res.statusCode >= 400) logAudit(`${action}_FAILED`, adminUsername, targetType, targetId, req);
    });
}

// the row that core/auditActions.js makes from the answer of a route, unless the route wrote one itself
function logForRoute(action, adminUsername, targetType, targetId, req, at) {
    if (byRoute.has(req)) return;
    logAudit(action, adminUsername, targetType, targetId, req, at);
    fromOutside.set(req, action);
}

module.exports = { logAudit, logForRoute, beforeDelete, watchDownload };
// <Jun Kai end>
