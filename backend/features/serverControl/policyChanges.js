// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Operating Hours saves, so a save that closed the kiosk can be put back (Undo) or kept (Keep) from Maintenance &
// Diagnostics. The policy routes stay as they are: a middleware in front of them copies the list before each save and
// records the change after it, only when the list really changed. Kept in a file, so it also works while MySQL is down.
// The kiosk cannot know whether a close was meant, so it changes nothing by itself: a System Admin decides.
const fs = require('fs');
const crypto = require('crypto');
const control = require('./control');
const openState = require('./openState');
const policies = require('./policies');
const paths = require('../../core/paths');
const { readBytes, parseJson, writeJsonAtomic } = require('../../core/jsonFile');

const FILE = process.env.POLICY_CHANGES_PATH || paths.dataFile('policy-changes.json');
const KEEP_MS = 30 * 86400000;
const KEEP_MAX = 100;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const copy = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));

const areObjects = (list) => Array.isArray(list) && list.every((item) => item && typeof item === 'object');

// null: the list is damaged. Throws while another program holds it
function load(file) {
    let bytes;
    try { bytes = readBytes(file); } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    try {
        const { changes } = parseJson(bytes);
        return areObjects(changes) ? changes : null;
    } catch { return null; }
}

function readAll(file = FILE) {
    try { return load(file) || []; } catch { return []; }
}

function writeAll(list, file = FILE) {
    writeJsonAtomic(file, { changes: list }, { flush: true }); // it is also the spare copy of the policies (saveAgain)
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
    if (!load(file)) fs.renameSync(file, `${file}.damaged-${Date.now()}`); // a damaged list is not written over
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

// Undo and Keep while another program holds the list of changes: it is still kept, so staff can try again
const HELD = { status: 503, error: 'The list of Operating Hours changes cannot be opened just now. Try again in a moment.' };

// Undo: the list before the save goes back, only while this save is still the newest and nothing changed since. note: the
// policies are back, but the list of changes does not say so
function undo(id, who, { file = FILE, at = Date.now() } = {}) {
    let list;
    try { list = load(file) || []; } catch { return HELD; }
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists. Undo that one first.' };
    try {
        const config = control.policiesToChange();
        if (!same(config.schedules, change.after)) return { status: 409, error: 'Operating Hours changed since this save, so Undo would lose that change.' };
        control.writeSchedulesConfig({ ...config, schedules: copy(change.before) });
    } catch (error) {
        return { status: error.status || 500, error: error.forStaff || 'The policies could not be saved.' };
    }
    openState.noteChange({ readPolicies: () => change.after }, () => `${who} put back the policies from before a change: ${summary(change.after, change.before)}`);
    try {
        return { status: 200, change: record({ who, before: change.after, after: change.before, at, undoOf: change.id, file }) };
    } catch (error) {
        console.error('⚠️ Could not record the Undo of an Operating Hours change:', error.message);
        return { status: 200, change: { at: new Date(at).toISOString(), who }, note: 'The list of changes could not be updated, so this Undo is not in it.' };
    }
}

// Keep: the close was meant. Nothing changes, the page stops asking.
function keep(id, who, { file = FILE, at = Date.now() } = {}) {
    let list;
    try { list = load(file) || []; } catch { return HELD; }
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists.' };
    if (!change.kept) change.kept = { by: String(who || 'unknown'), at: new Date(at).toISOString() };
    try { writeAll(list, file); } catch (error) {
        console.error('⚠️ Could not save the Keep of an Operating Hours change:', error.message);
        return { status: 500, error: 'The list of Operating Hours changes could not be saved. Try again in a moment.' };
    }
    return { status: 200, kept: change.kept };
}

// The page sends this back with the button, so the button never saves another list than the one it was shown for
const keyOf = (schedules) => crypto.createHash('sha256').update(JSON.stringify(schedules)).digest('hex').slice(0, 16);

// A page sends the key of what it had read with every change, so a change made on an older state is refused instead of
// taking back the change of somebody faster. The key is made of what the policies say, not of the date of a save: dates
// have whole seconds, and a policy that says the same again is the same. It is cleaned like a save cleans it, and a policy
// without a colour has the one that the page draws, because the form saves that one
function contentOf(p) {
    const said = policies.normalize({ ...p, all_day: p.all_day === true || p.start_time === p.end_time }).policy || p;
    const colour = said.color || policies.COLORS[Math.abs(Number(p.id) || 0) % policies.COLORS.length];
    return [p.id, colour, policies.actionOf(p), policies.isEnabled(p), ...policies.FIELDS.filter((f) => !['action', 'is_active', 'color'].includes(f)).map((f) => said[f] || null)];
}
const policyKey = (p) => (p ? keyOf(contentOf(p)) : null);
const listKey = (list) => keyOf(list.map(contentOf));
const forPage = (list) => ({ key: listKey(list), schedules: list.map((p) => ({ ...p, action: policies.actionOf(p), key: policyKey(p) })) });

const OLD_PAGE = 'This page is older than the last update of the kiosk, so nothing was changed. Load it again (F5), then make the change once more.';

// null while `seen`, the key the page had, is still the key of the policy with this id (without an id: of the whole list).
// If not: { status, body } of the refusal, with who was faster when the list of changes above leads up to the state of now
function newer(list, seen, id) {
    const find = (from) => from.find((p) => Number(p.id) === id);
    const keyIn = (from) => (id === undefined ? listKey(from) : policyKey(find(from)));
    const now = keyIn(list);
    const gone = now === null;
    if (!gone && typeof seen !== 'string') return { status: 409, body: { error: OLD_PAGE } };
    if (!gone && now === seen) return null;
    const since = [];
    let at = now;
    for (const c of readAll().reverse()) {
        const known = areObjects(c.before) && areObjects(c.after) && c.who && !Number.isNaN(new Date(c.at).getTime());
        if (!known || keyIn(c.after) !== at) { since.length = 0; break; } // changed without a record in between
        if (keyIn(c.before) === at) continue;
        since.unshift(c);
        at = keyIn(c.before);
        if (id !== undefined || at === seen) break;
    }
    if (id === undefined && at !== seen) since.length = 0;
    const when = (c) => {
        const date = new Date(c.at);
        const time = date.toLocaleString('en-SG', { hour: 'numeric', minute: '2-digit' });
        return policies.localYmd(date) === policies.localYmd(new Date()) ? `at ${time}` : `on ${date.toLocaleString('en-SG', { day: 'numeric', month: 'short' })} at ${time}`;
    };
    const [last] = since;
    if (gone) return { status: 404, body: { gone: true, error: last ? `${last.who} deleted "${find(last.before).schedule_name}" ${when(last)}.` : 'This policy is not in the list any more.' } };
    if (id !== undefined) {
        const name = `"${find(list).schedule_name}"`;
        return { status: 409, body: { changed: true, policy: forPage([find(list)]).schedules[0],
            error: last ? `${last.who} ${find(last.before) ? `changed ${name}` : `put ${name} back`} ${when(last)}, after this page had read it.` : `${name} was changed after this page had read it. Who changed it is not known.` } };
    }
    const told = since.slice(-3).map((c) => `${c.who} ${c.summary} ${when(c)}`).join(', ') + (since.length > 3 ? `, and ${since.length - 3} more before that` : '');
    return { status: 409, body: { changed: true, error: `The list was changed after this page had read it${told ? `: ${told}.` : '. Who changed it is not known.'}` } };
}

// What a System Admin can save while the policy file is damaged or gone, for the button under its note: { label, ask,
// schedules, key }, or null. The policies this server read last, or after a restart the ones after the newest change here.
// When that is not known either, nothing is offered: an empty list would look like a repair and lose every policy.
// A deleted file is made new from the built in one, by whichever server starts first. That one has no policies and no date
// of a save, so then the last list is offered too, and note says why.
function saveAgain({ file = FILE } = {}) {
    const { problem, held } = control.fileNotes().policies;
    if (held) return null;
    const { schedules, unknown, last_updated: saved } = control.readSchedulesConfig();
    if (problem && !unknown) return { label: 'Save these policies again', ask: null, schedules, key: keyOf(schedules) };
    if (!problem && (schedules.length || saved)) return null;
    let last;
    try { last = (load(file) || []).pop(); } catch { /* held by another program: it can be read in a moment */ }
    if (!last || !areObjects(last.after) || (!problem && !last.after.length)) return null;
    const count = `${last.after.length} polic${last.after.length === 1 ? 'y' : 'ies'}`;
    const when = new Date(last.at).toLocaleString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    return { label: `Put ${count} back`, ask: `This is the list after the last change kept on this PC, from ${when} by ${last.who}${last.after.length ? `: ${last.after.map((p) => p.schedule_name).join(', ')}` : ''}. In automatic mode the kiosk follows it at once, so it may close now.`, schedules: last.after, key: keyOf(last.after),
        note: problem ? null : 'The policy file (kiosk-schedules.json) has no policies in it, but nobody saved it like that. It was probably deleted. The last list is still kept on this PC: put it back, or add the policies again.' };
}

// in front of the policy routes: the list before, and the change once the save answered with success
function middleware(req, res, next) {
    if (req.method === 'GET' || ['/again', '/check'].includes(req.url)) return next(); // putting the policies back is no change of them, and a check saves nothing
    const { schedules, unknown } = control.readSchedulesConfig();
    if (unknown) return next(); // the list before is not known
    const before = copy(schedules);
    let after = before;
    const json = res.json.bind(res);
    const who = (req.session && req.session.user && req.session.user.username) || 'unknown';
    // read before anybody else can change it. The list goes back with the answer, for the next change of the same page
    res.json = (body) => {
        if (!body || !body.success) return json(body);
        after = copy(control.readSchedulesConfig().schedules);
        openState.noteChange({ readPolicies: () => before }, () => `${who} ${summary(before, after)}`);
        return json({ ...body, ...forPage(after) });
    };
    res.on('finish', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        try {
            const entry = record({ who, before, after });
            if (entry) console.log(`🕒 Operating Hours: ${entry.who} ${entry.summary}`);
        } catch (error) {
            console.error('⚠️ Could not record the Operating Hours change:', error.message);
        }
    });
    next();
}

module.exports = { record, pending, lastUndo, undo, keep, saveAgain, middleware, summary, readAll, forPage, newer, FILE };
// <Jun Kai end>
