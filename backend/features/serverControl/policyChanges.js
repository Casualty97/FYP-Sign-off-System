// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Operating Hours saves, so a save that closed the kiosk can be put back (Undo) or kept (Keep) from Maintenance &
// Diagnostics. The policy routes stay as they are: a middleware in front of them copies the list before each save and
// records the change after it, only when the list really changed. Kept in a file, so it also works while MySQL is down.
// Off hours with a next opening are normal, whoever changed the hours. A kiosk that no policy opens again is a fault. The
// kiosk cannot know whether that was meant, so it changes nothing by itself: a System Admin decides.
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

// whether a list alone has the kiosk open at a moment, in automatic mode: without an enabled policy it is always open
const openBy = (list, at) => {
    const winner = policies.winnerAt(list, at);
    return !list.some(policies.isEnabled) || (!!winner && policies.actionOf(winner.policy) === 'active');
};
const switches = (list, from, to) => policies.transitions(list, from, to);

// When the policies closed the kiosk this time. A save made while it was closed already changes nothing about that, so this goes
// back from save to save. null when the list of changes does not reach that far
function closedSince(all, now) {
    let until = new Date(now.getTime() + 1), next = null;
    for (const change of [...all].reverse()) {
        if (next && !same(change.after, next.before)) return null;
        const at = new Date(change.at), off = switches(change.after, at, until).filter((c) => !c.on).pop();
        if (off || openBy(change.before, at)) return off ? off.at : at;
        until = at;
        next = change;
    }
    return null;
}

// The save after which no policy opens the kiosk any more: the newest one with a list before it that still would, now or later. A
// save after it that only gave a policy another name is not the one. null when no save that is kept did it
function closedBySave(all, opens) {
    for (let i = all.length - 1; i >= 0; i--) {
        if (opens(all[i].before)) return all[i];
        if (i && !same(all[i - 1].after, all[i].before)) return null;
    }
    return null;
}

// The first time that a change closes the kiosk at a time it used to be open, the change is the news. The next time these
// are just the hours. began: when the kiosk closed this time
function isNews(change, began) {
    const from = new Date(change.at);
    const moments = [from, ...switches(change.before, from, began).map((c) => c.at), ...switches(change.after, from, began).map((c) => c.at)];
    return !moments.some((at) => at < began && openBy(change.before, at) && !openBy(change.after, at));
}

// For the page: the newest save, while the kiosk is closed by it. That is worked out when the page asks, not at the save, so
// a Stop policy that starts later counts once it starts, and a close that ended shows nothing.
//   opensAt  the next opening. With one these are normal off hours, and the change is only told while it is news: null after that
//   null     no policy opens the kiosk again: the fault. Then at, who and summary are the save that took the last opening away,
//            also when a newer one came after it. known: false when no save that is kept did, then they are the newest one
//   id       always the newest save, the one that Undo and Keep are about. helps: whether it is the one named, so Undo helps
//   since    when the kiosk closed, null when that is not known
//   kept     who said that it is meant. An answer from before this closing does not count
// opts.work goes to openState.work (the tests give it the mode and the environment). modeSince: when the mode was
// switched, because the policies of before did not close anything then.
function pending({ now = new Date(), file = FILE, current = null, work = {}, modeSince = () => control.readModeConfig().last_updated } = {}) {
    const all = readAll(file), change = all[all.length - 1];
    if (!change || change.undoneBy) return null;
    const list = current || control.readSchedulesConfig().schedules;
    if (!same(list, change.after)) return null;
    const by = (policyList) => openState.work({ ...work, now, readPolicies: () => policyList });
    const is = by(list);
    if (is.open || is.byAdmin) return null;
    if (is.opensAt && !openBy(change.before, now)) return null;
    const saved = new Date(change.at), shut = closedSince(all, now), again = shut > saved; // the hours closed it after the save
    if (is.opensAt && !isNews(change, again ? shut : saved)) return null;
    const cause = is.opensAt ? change : closedBySave(all, (before) => { const was = by(before); return was.open || was.opensAt; });
    const { at, who, summary: did } = cause || change, switched = Date.parse(modeSince()) || 0, since = shut && new Date(Math.max(shut, switched));
    // not compared with the save itself: the clock of the PC can be set back behind it
    const kept = change.kept && Date.parse(change.kept.at) >= Math.max(switched, again ? shut : 0) ? change.kept : null;
    return { id: change.id, at, who, summary: did, known: Boolean(cause), kept,
        opensAt: is.opensAt, since: since && since <= now ? since.toISOString() : null, helps: cause === change };
}

// for the page after an Undo: { at, who } while the newest change is an Undo of the past 10 minutes, and what the kiosk does now
function lastUndo({ now = new Date(), file = FILE, work = {} } = {}) {
    const change = readAll(file).slice(-1)[0];
    if (!change || !change.undoOf || change.undoneBy || now.getTime() - Date.parse(change.at) > 10 * 60000) return null;
    const { open, opensAt = null } = openState.work({ ...work, now });
    return { at: change.at, who: change.who, open, opensAt };
}

// What putting the list from before a save back does to the policies: { gone, back, changed: [{ now, then }], order }
function takesBack({ before, after }) {
    const bare = (p) => ({ ...p, updated_at: null, is_active: policies.isEnabled(p) }), find = (list, p) => list.find((one) => one.id === p.id);
    const changed = after.map((p) => ({ now: p, then: find(before, p) })).filter((c) => c.then && !same(bare(c.now), bare(c.then)));
    const ids = (list, other) => list.filter((p) => find(other, p)).map((p) => p.id);
    return { gone: after.filter((p) => !find(before, p)), back: before.filter((p) => !find(after, p)), changed, order: !same(ids(before, after), ids(after, before)) };
}

// Undo and Keep while another program holds the list of changes: it is still kept, so staff can try again
const HELD = { status: 503, error: 'The list of Operating Hours changes cannot be opened just now. Try again in a moment.' };

// the save that can be taken back: { change }, or why not: { status, error }. schedules: the policies of now
function undoable(id, schedules, file = FILE) {
    let list;
    try { list = load(file) || []; } catch { return HELD; }
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists. Undo that one first.' };
    if (!same(schedules, change.after)) return { status: 409, error: 'Operating Hours changed since this save, so Undo would lose that change.' };
    return { change };
}

// Undo: the list before the save goes back, only while this save is still the newest and nothing changed since. Not over the
// answer of another System Admin, which the page of this one may not show yet. note: the policies are back, but the list of
// changes does not say so
function undo(id, who, { file = FILE, at = Date.now(), ...opts } = {}) {
    let change;
    try {
        const config = control.policiesToChange(), found = undoable(id, config.schedules, file);
        if (found.error) return found;
        change = found.change;
        const { kept } = (change.kept && pending({ ...opts, file, now: new Date(at) })) || {};
        if (kept) return { status: 409, error: `Nothing was changed, because ${kept.by} pressed "Keep it closed" in the meantime.` };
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

// Keep: the close was meant. Nothing changes, the page stops asking. The first answer stays, until one from before the kiosk closed
// does not count any more (pending)
function keep(id, who, { file = FILE, at = Date.now(), ...opts } = {}) {
    let list;
    try { list = load(file) || []; } catch { return HELD; }
    const change = list.find((c) => c.id === id);
    if (!change) return { status: 404, error: 'That Operating Hours change is no longer kept.' };
    if (change.undoneBy) return { status: 409, error: 'That change was already undone.' };
    if (list[list.length - 1] !== change) return { status: 409, error: 'A newer Operating Hours change exists.' };
    const asked = change.kept && pending({ ...opts, file, now: new Date(at) });
    if (!change.kept || (asked && !asked.kept)) change.kept = { by: String(who || 'unknown'), at: new Date(at).toISOString() };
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

module.exports = { record, pending, lastUndo, takesBack, undoable, undo, keep, saveAgain, middleware, summary, readAll, forPage, newer, FILE };
// <Jun Kai end>
