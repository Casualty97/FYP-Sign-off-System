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
// Answers { list, policy, existing, undo } or { status, error }.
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
        return { list: policies.place(saved, policy, index).list, policy, existing };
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

const DAY_MS = 24 * 60 * 60 * 1000, LOOK_DAYS = 400;
const dayAt = (date, days = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const clock = (date) => [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
// policies.timeline, also for list null: then no policy holds the kiosk to hours, and it is open day and night
const pieces = (list, from, to) => (list ? policies.timeline(list, from, to) : [{ start: from, end: to, on: true, policy: null }]);

// The periods in which the kiosk is open and that begin on the day of `from`, looked at until `until`
function openFrom(list, from, until) {
    const midnight = dayAt(from, 1), open = [];
    for (const s of pieces(list, from, until).filter((one) => one.on)) {
        const last = open.at(-1);
        if (last && +last.end === +s.start) last.end = s.end;
        else if (s.start < midnight) open.push({ start: s.start, end: s.end });
    }
    return open;
}

// The same as [{ from, to, next }], next: it ends on the day after. '24:00' is the end of the day, with next the end of the day after or later
const openOn = (list, from, until) => openFrom(list, from, until).map(({ start, end }) => ({ from: clock(start), to: +end === +dayAt(end) ? '24:00' : clock(end), ...(end > dayAt(from, 1) && { next: true }) }));

// One day with a policy on it. open: its hours. When the policy goes over midnight, a period over midnight is followed until the kiosk really
// closes, at most to the end of the day after. also: the Active policies that keep the kiosk open outside of the hours of this one, later: the ones
// that do it only after midnight. as: the kiosk does just what the policy says. Answers [that, the moment up to which open speaks]
function dayOf(list, policy, day) {
    const own = [-1, 0, 1].map((i) => policies.windowOn(policy, dayAt(day, i))), w = own[1], midnight = dayAt(day, 1), until = w && w.endAt > midnight ? dayAt(day, 2) : midnight;
    const open = openFrom(list, day, until), told = new Date(Math.max(midnight, ...open.map((s) => s.end)));
    const others = (from, to) => pieces(list, day, until).filter((s) => s.on && s.start >= from && s.start < to && s.policy.id !== policy.id && !own.some((one) => one && one.startAt <= s.start && s.end <= one.endAt)).map((s) => s.policy.schedule_name);
    const also = [...new Set(others(day, midnight))], later = [...new Set(others(midnight, told))].filter((name) => !also.includes(name));
    const as = policies.actionOf(policy) === 'active' && Boolean(w) && open.length === 1 && +open[0].start === +w.startAt && +open[0].end === +w.endAt;
    return [{ date: policies.localYmd(day), open: openOn(list, day, until), also, later, as }, told];
}

// The day of a policy with one date. When it goes over midnight and changes the day after too, in a way that the hours of its own day do not say,
// that day stands in next. The day after alone when it is the only one that changes, or when the first one is over
function dateOf(was, list, policy, day, now) {
    const [first, told] = dayOf(list, policy, day), midnight = dayAt(day, 1), end = dayAt(day, 2), over = now >= midnight;
    if (policies.windowOn(policy, day).endAt <= midnight) return first;
    const later = (a, b) => new Date(Math.max(a, b)), changes = (from, to) => from < to && JSON.stringify(openFrom(was, from, to)) !== JSON.stringify(openFrom(list, from, to));
    const next = changes(told, end);
    if (over || (next && !changes(later(day, now), midnight))) return dayOf(list, policy, midnight)[0];
    return next ? { ...first, next: { date: policies.localYmd(midnight), open: openOn(list, midnight, end) } } : first;
}

// Whether the closed time from `from` to `end` is longer by a day at least than any that the list before the change has in it. Half an hour more
// at the edge of a month that was closed already is no news
function isNew(before, from, end) {
    let since = from; // it is closed since then
    for (let d = dayAt(from); d < end; d = dayAt(d, 1)) {
        for (const s of pieces(before, new Date(Math.max(d, from)), new Date(Math.min(dayAt(d, 1), end))).filter((one) => one.on)) {
            if (s.start - since > end - from - DAY_MS) return false;
            since = s.end;
            if (since - from >= DAY_MS) return true;
        }
    }
    return false;
}

// The first time in the next LOOK_DAYS that the kiosk closes for more than 7 days in a row, when the change makes it that long (isNew). Such a time
// holds 6 whole days at least, so one day in 6 is looked at. Its end is looked for LOOK_DAYS from its own beginning. until: null when nothing opens
// the kiosk again in that time. begun: it is closed from now on, and from is only the time of this look
function longShut(before, after, now) {
    const part = (list, i) => pieces(list, i ? dayAt(now, i) : now, dayAt(now, i + 1)), shut = (list, i) => !part(list, i).some((s) => s.on);
    for (let i = 0; i < LOOK_DAYS + 6; i += 6) {
        if (!shut(after, i)) continue;
        let a = i, b = i;
        while (a > 0 && shut(after, a - 1)) a--;
        while (b < a + LOOK_DAYS && shut(after, b)) b++;
        const from = a ? part(after, a - 1).findLast((s) => s.on).end : now, until = b < a + LOOK_DAYS ? part(after, b).find((s) => s.on).start : null;
        if (from >= dayAt(now, LOOK_DAYS)) return null;
        if (until && until - from <= 7 * DAY_MS) continue;
        if (isNew(before, from, until || dayAt(from, LOOK_DAYS))) return { from: from.toISOString(), until: until && until.toISOString(), ...(from === now && { begun: true }) };
        if (!until) return null; // nothing opens the kiosk before the last day that is looked at
        i = Math.max(i, Math.floor(b / 6) * 6);
    }
    return null;
}

// Whether the kiosk is closed at a time between the two moments at which it was open
function loses(was, list, from, to) {
    const shut = pieces(list, from, to).filter((s) => !s.on);
    return shut.length > 0 && pieces(was, from, to).some((s) => s.on && shut.some((one) => one.start < s.end && s.start < one.end));
}

// The days of the next 7 whose open hours change, today only what is still to come, equal neighbours together [{ from, to, open }].
// less: only the days that lose open hours (loses). told: dates that are said already
function daysChanged(was, list, now, less = false, told = []) {
    const days = [];
    for (let i = 0; i < 7; i++) {
        const day = dayAt(now, i), end = dayAt(now, i + 1), from = i ? day : now, date = policies.localYmd(day), open = openOn(list, day, end), last = days.at(-1);
        if (told.includes(date) || JSON.stringify(openOn(was, from, end)) === JSON.stringify(openOn(list, from, end))) continue;
        if (less && !loses(was, list, from, end)) continue;
        if (last && last.to === policies.localYmd(dayAt(day, -1)) && JSON.stringify(last.open) === JSON.stringify(open)) last.to = date;
        else days.push({ from: date, to: date, open });
    }
    return days;
}

// The policies that hold the kiosk to hours in automatic mode, null for none
const inForceOf = (list, work) => openState.policiesInForce({ ...work, readMode: () => 'auto', readPolicies: () => list });

// What a switch or a delete takes away: { lost, shut }, as in said
function taken(before, after, now, work) {
    const was = inForceOf(before, work), list = inForceOf(after, work);
    return { lost: daysChanged(was, list, now, true), shut: longShut(was, list, now) };
}

// What the form says about a policy before it is saved, worked out as in automatic mode:
//   over    { again }: its one date is over, so it would never do anything. again: the next year in which that day is still to come
//   off     the automation is off or a dry run on this PC, so no policy counts
//   day     one date: that day, however far away it is, and the day after when a policy over midnight changes it (dateOf)
//   days    any other: the days of the next 7 whose open hours change, equal neighbours together [{ from, to, open }], and wider: the names of
//           the policies that keep the kiosk open outside of its hours on one of these days
//   shut    longShut
//   lost    a saved policy that gets one date or is switched off: the other days of the next 7 that lose open hours, like days
//   keep    it got another kind (weekly to one date) and hours go on a day of the saved one, also after these 7 days. An Active policy that is
//           added beside the others only adds hours, so then both can stay
function said(before, after, policy, now, work, existing) {
    const list = inForceOf(after, work), was = inForceOf(before, work), enabled = policies.isEnabled(policy);
    const less = (told) => {
        if (!existing) return {};
        const lost = daysChanged(was, list, now, true, told), goes = (day) => policies.windowOn(existing, day) && loses(was, list, new Date(Math.max(day, now)), dayAt(day, 2));
        const keep = existing.schedule_type !== policy.schedule_type && policies.actionOf(policy) === 'active' && Array.from({ length: LOOK_DAYS }, (_, i) => dayAt(now, i)).some(goes);
        return { ...(lost.length && { lost }), ...(keep && { keep }) };
    };
    if (enabled && policy.schedule_type === 'specific_date') {
        const date = policy.specific_date, ends = (text) => { const [y, m, d] = text.split('-').map(Number), day = new Date(y, m - 1, d); return policies.localYmd(day) === text ? policies.windowOn({ ...policy, specific_date: text }, day).endAt : null; };
        if (ends(date) <= now) {
            const years = date === policies.localYmd(now) ? [] : Array.from({ length: 9 }, (_, i) => `${now.getFullYear() + i}${date.slice(4)}`);
            return { over: { again: years.find((text) => ends(text) > now) || null }, ...less() };
        }
    }
    if (!list && after.some(policies.isEnabled)) return { off: true };
    const shut = longShut(was, list, now);
    if (!enabled) return { shut, ...less() };
    if (policy.schedule_type === 'specific_date') {
        const [y, m, d] = policy.specific_date.split('-').map(Number), day = dateOf(was, list, policy, new Date(y, m - 1, d), now);
        return { day, shut, ...less([day.date, day.next && day.next.date]) };
    }
    const wider = new Set();
    for (let i = 0; i < 7; i++) {
        const day = dayAt(now, i);
        if (policies.windowOn(policy, day)) { const [{ also, later }] = dayOf(list, policy, day); [...also, ...later].forEach((name) => wider.add(name)); }
    }
    const { keep } = less();
    return { days: daysChanged(was, list, now), wider: [...wider], shut, ...(keep && { keep }) };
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
        ...(built.policy && { said: said(list, built.list, built.policy, now, work, built.existing) }),
        ...(['toggle', 'delete'].includes(change.kind) && { said: taken(list, built.list, now, work) }),
        ...(built.undo && { undo: { ...built.undo, opensAt: before.opensAt } }), // what goes, and when the hours of now open the kiosk
        days: next === 'auto' ? openDays(built.list, now, work) : null
    };
}

module.exports = { draft, openDays, check };
// <Jun Kai end>
