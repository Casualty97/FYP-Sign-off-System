// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What an Operating Hours change would do, before it is saved. The list is built the way the save builds it
// (policies.place) and openState.work, the same function the kiosk asks, runs on the saved list and on the draft.
// Nothing is written. Used by POST /api/admin/server-schedules/check (features/admin/routes.js).
const control = require('./control');
const policies = require('./policies');
const openState = require('./openState');

// change: { kind: 'save', id (none for a new policy), policy } | { kind: 'toggle', id, is_active } | { kind: 'delete', id }
// | { kind: 'enable-all' } | { kind: 'default-order' }. Answers { list, policy } or { status, error }.
function draft(saved, change) {
    const kind = change && change.kind;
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
    if (kind === 'enable-all') return { list: saved.map((p) => ({ ...p, is_active: true })) };
    if (kind === 'default-order') return { list: policies.defaultOrder(saved) };
    return { status: 400, error: 'kind must be save, toggle, delete, enable-all or default-order' };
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

// opts.work goes to openState.work, like policyChanges.pending (the tests give it the mode and the environment)
function check(change, { now = new Date(), work = {}, saved = control.readSchedulesConfig().schedules } = {}) {
    const built = draft(saved, change);
    if (built.error) return built;
    const at = (list) => openState.work({ ...work, now, readPolicies: () => list });
    const before = at(saved);
    const after = at(built.list);
    const manual = (work.readMode || (() => control.readModeConfig().mode))() !== 'auto';
    return {
        manual,
        closesNow: before.open && !after.open,
        opensNow: !before.open && after.open,
        opensAt: after.open ? null : after.opensAt || null,
        closedBy: after.open ? null : after.closedBy || null,
        beatenBy: built.policy ? policies.beatenBy(built.list, built.policy, now) : [],
        days: manual ? null : openDays(built.list, now, work)
    };
}

module.exports = { draft, openDays, check };
// <Jun Kai end>
