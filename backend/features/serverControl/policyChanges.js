// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Operating Hours saves, so a save that closed the kiosk can be put back (Undo) or kept (Keep) from Maintenance &
// Diagnostics. The policy routes stay as they are: a middleware in front of them copies the list before each save and
// records the change after it, only when the list really changed. Kept in a file, so it also works while MySQL is down.
// The kiosk cannot know whether a close was meant, so it changes nothing by itself: a System Admin decides.
const control = require('./control');
const openState = require('./openState');
const policies = require('./policies');
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');

const FILE = process.env.POLICY_CHANGES_PATH || paths.dataFile('policy-changes.json');
const KEEP_MS = 30 * 86400000;
const KEEP_MAX = 100;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const copy = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));

function readAll(file = FILE) {
    const data = readJson(file, null);
    return data && Array.isArray(data.changes) ? data.changes : [];
}

function writeAll(list, file = FILE) {
    writeJsonAtomic(file, { changes: list });
}

// what the save did, for the page: 'switched off "Weekend closed"', 'added "Holiday"', 'changed the order'
function summary(before, after) {
    const name = (p) => '"' + String((p && p.schedule_name) || 'a policy') + '"';
    const was = new Map(before.map((p) => [p.id, p]));
    const now = new Set(after.map((p) => p.id));
    const bare = (p) => { const rest = { ...p }; delete rest.updated_at; delete rest.is_active; return rest; };
    const parts = [];
    after.forEach((p) => {
        const old = was.get(p.id);
        if (!old) parts.push('added ' + name(p));
        else if (!same(bare(old), bare(p))) parts.push('edited ' + name(p));
        else if (policies.isEnabled(old) !== policies.isEnabled(p)) parts.push((policies.isEnabled(p) ? 'switched on ' : 'switched off ') + name(p));
    });
    before.forEach((p) => { if (!now.has(p.id)) parts.push('deleted ' + name(p)); });
    if (!parts.length && !same(before.map((p) => p.id), after.map((p) => p.id))) parts.push('changed the order');
    if (parts.length > 3) return parts.slice(0, 2).join(', ') + ' and ' + (parts.length - 2) + ' more changes';
    return parts.join(', ') || 'saved the policies';
}

// one save -> one entry; an Undo is a change too, so an Undo can be undone the same way
function record({ who, before, after, at = Date.now(), undoOf = null, file = FILE }) {
    if (!Array.isArray(before) || !Array.isArray(after) || same(before, after)) return null;
    const list = readAll(file).filter((c) => at - Date.parse(c.at) < KEEP_MS);
    const entry = {
        id: list.reduce((top, c) => Math.max(top, c.id), 0) + 1,
        at: new Date(at).toISOString(),
        who: String(who || 'unknown'),
        summary: summary(before, after),
        before: copy(before),
        after: copy(after),
        undoOf
    };
    if (undoOf) list.forEach((c) => { if (c.id === undoOf) c.undoneBy = entry.id; });
    list.push(entry);
    writeAll(list.slice(-KEEP_MAX), file);
    return entry;
}

// for the page: the newest save, while it is the reason the kiosk is closed now. That is worked out when the page asks,
// not at the save, so a Stop policy that starts later counts once it starts, and a close that ended shows nothing.
// opts.work goes to openState.work (the tests give it the mode and the environment).
function pending({ now = new Date(), file = FILE, current = null, work = {} } = {}) {
    const change = readAll(file).slice(-1)[0];
    if (!change || change.undoneBy) return null;
    const list = current || control.readSchedulesConfig().schedules;
    if (!same(list, change.after)) return null;
    const open = (policyList) => openState.work({ ...work, now, readPolicies: () => policyList }).open;
    if (open(list) || !open(change.before)) return null;
    return { id: change.id, at: change.at, who: change.who, summary: change.summary, kept: change.kept || null };
}

// for the page after an Undo: { at, who } while the newest change is an Undo of the past 10 minutes
function lastUndo({ now = new Date(), file = FILE } = {}) {
    const change = readAll(file).slice(-1)[0];
    if (!change || !change.undoOf || change.undoneBy || now.getTime() - Date.parse(change.at) > 10 * 60000) return null;
    return { at: change.at, who: change.who };
}

// Undo: the list before the save goes back, only while this save is still the newest and nothing changed since
function undo(id, who, { file = FILE, at = Date.now() } = {}) {
    const list = readAll(file);
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists. Undo that one first.' };
    const config = control.readSchedulesConfig();
    if (!same(config.schedules, change.after)) return { status: 409, error: 'Operating Hours changed since this save, so Undo would lose that change.' };
    if (!control.writeSchedulesConfig({ ...config, schedules: copy(change.before) })) return { status: 500, error: 'The policies could not be saved.' };
    openState.reset();
    const entry = record({ who, before: change.after, after: change.before, at, undoOf: change.id, file });
    return { status: 200, change: entry };
}

// Keep: the close was meant. Nothing changes, the page stops asking.
function keep(id, who, { file = FILE, at = Date.now() } = {}) {
    const list = readAll(file);
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists.' };
    if (!change.kept) change.kept = { by: String(who || 'unknown'), at: new Date(at).toISOString() };
    writeAll(list, file);
    return { status: 200, kept: change.kept };
}

// in front of the policy routes: the list before, and the change once the save answered with success
function middleware(req, res, next) {
    if (req.method === 'GET') return next();
    let before;
    try { before = copy(control.readSchedulesConfig().schedules); } catch { return next(); }
    res.on('finish', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        try {
            const entry = record({ who: req.session && req.session.user && req.session.user.username, before, after: control.readSchedulesConfig().schedules });
            if (entry) console.log(`🕒 Operating Hours: ${entry.who} ${entry.summary}`);
        } catch (error) {
            console.error('⚠️ Could not record the Operating Hours change:', error.message);
        }
    });
    next();
}

module.exports = { record, pending, lastUndo, undo, keep, middleware, summary, readAll, FILE };
// <Jun Kai end>
