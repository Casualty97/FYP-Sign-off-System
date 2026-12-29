// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What an Operating Hours change would do, before it is saved. The list is built the way the save builds it
// (policies.place) and openState.work, the same function the kiosk asks, runs on the saved list and on the draft.
// Nothing is written. Used by POST /api/admin/server-schedules/check (features/admin/routes.js).
const control = require('./control');
const policies = require('./policies');
const openState = require('./openState');
const policyChanges = require('./policyChanges');

// change: { kind: 'save', id (none for a new policy), policy } | { kind: 'toggle', id, is_active } | { kind: 'delete', id }
// | { kind: 'enable-all' } | { kind: 'disable-all' } | { kind: 'default-order' } | { kind: 'order', ids } | { kind: 'mode', mode: 'auto' or 'manual' }.
// { kind: 'undo', id } puts the list from before the newest save back (policyChanges.undo), id: the number of that save.
// Answers { list, policy, undo } or { status, error }.
function draft(saved, change) {
    const kind = change && change.kind;
    if (kind === 'undo') {
        const { status, error, change: save } = policyChanges.undoable(Number(change.id), saved);
        return error ? { status, error } : { list: save.before, undo: policyChanges.takesBack(save) };
    }
    const hasId = change && change.id !== undefined && change.id !== null && change.id !== '';
    const index = hasId ? saved.findIndex((p) => p.id === Number(change.id)) : -1;
    if (hasId && index === -1) return { status: 404, error: 'Policy not found' };
    if (kind === 'save') {
        const existing = index === -1 ? undefined : saved[index];
        const checked = policies.normalize(change.policy || {}, existing);
        if (checked.error) return { status: 400, error: checked.error };
        const policy = existing ? { ...existing, ...checked.policy, id: existing.id } : { id: -1, ...checked.policy };
        return { list: policies.place(saved, policy, index).list, policy };
    }
    if ((kind === 'toggle' || kind === 'delete') && index === -1) return { status: 400, error: 'Which policy? id is missing' };
    if (kind === 'toggle') return { list: saved.map((p, i) => (i === index ? { ...p, is_active: !!change.is_active } : p)) };
    if (kind === 'delete') return { list: saved.filter((p, i) => i !== index) };
    if (kind === 'enable-all' || kind === 'disable-all') return { list: saved.map((p) => ({ ...p, is_active: kind === 'enable-all' })) };
    if (kind === 'mode' && ['auto', 'manual'].includes(change.mode)) return { list: saved, mode: change.mode };
    if (kind === 'default-order') return { list: policies.defaultOrder(saved) };
    if (kind === 'order' && Array.isArray(change.ids) && change.ids.length === saved.length) {
        const list = change.ids.map((one) => saved.find((p) => p.id === Number(one)));
        if (!list.includes(undefined)) return { list };
    }
    return { status: 400, error: 'kind must be save, toggle, delete, enable-all, disable-all, default-order, order (with every id), mode or undo' };
}

// Open periods per day for the next `days` days, back to back parts joined. null while no policy holds the kiosk to
// hours (no enabled policy, or the automation is off or a dry run): then the kiosk stays open.
function openDays(list, now, work, days = 7) {
    const inForce = openState.policiesInForce({ ...work, readMode: () => 'auto', readPolicies: () => list });
    if (!inForce) return null;
    return policies.preview(inForce, now, days).days.map((day) => {
        const open = [];
        day.segments.filter((s) => s.on).forEach((s) => {
            const last = open[open.length - 1];
            if (last && last.to === s.from) last.to = s.to;
            else open.push({ from: s.from, to: s.to });
        });
        return { date: day.date, weekday: day.weekday, open };
    });
}

// Open or closed at `now` with this list in this mode, and the next change. why: the reason that there is none
function outlook(list, mode, now, work) {
    const like = { ...work, readMode: () => mode, readPolicies: () => list };
    const { open, opensAt = null, closedBy = null } = openState.work({ ...like, now });
    const inForce = openState.policiesInForce(like);
    const closes = open && inForce ? policies.status(inForce, now).nextStop : null;
    let why = null;
    if (!opensAt && !closes) why = mode !== 'auto' ? 'manual' : inForce ? 'no-change' : list.some(policies.isEnabled) ? 'automation-off' : 'no-policy';
    return { open, opensAt, closedBy, closesAt: closes ? closes.toISOString() : null, why };
}

// opts.work goes to openState.work, like policyChanges.pending (the tests give it the mode and the environment)
function check(change, { now = new Date(), work = {}, saved = null } = {}) {
    const { schedules, unknown } = control.readSchedulesConfig();
    if (!saved && unknown && !(change && change.mode === 'manual')) return { status: 503, error: 'The policies are not known, so what this does cannot be worked out.' };
    const list = saved || schedules;
    const built = draft(list, change);
    if (built.error) return built;
    const mode = (work.readMode || (() => control.readModeConfig().mode))();
    const next = built.mode || mode;
    const before = outlook(list, mode, now, work);
    const after = outlook(built.list, next, now, work);
    return {
        ...after,
        kind: change.kind,
        mode: next,
        closesNow: before.open && !after.open,
        opensNow: !before.open && after.open,
        newlyEndless: after.open && Boolean(after.why) && !(before.open && before.why), // nothing closes the kiosk any more
        closedByAdmin: built.mode ? control.readModeConfig().kioskClosed || null : null,
        beatenBy: built.policy ? policies.beatenBy(built.list, built.policy, now) : [],
        ...(built.undo && { undo: { ...built.undo, opensAt: before.opensAt } }), // what goes, and when the hours of now open the kiosk
        days: next === 'auto' ? openDays(built.list, now, work) : null
    };
}

module.exports = { draft, openDays, check };
// <Jun Kai end>
