// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Section 5 of the incident file: what came before incidents of the same kind. The server counts it
// (backend/features/maintenance/evidence.js, sent as file.investigation by GET /api/admin/maintenance/incident-file/:id)
// and this file only words the result. It never counts anything itself and never calls a pattern a cause: the history
// shows what happened together, not which one made the other happen.
const maintenanceInvestigation = (() => {
    // where to look next for each condition that passed; fixed rules, the same for every incident
    const LOOK = {
        wake: 'Check what the server does in the first minutes after the PC wakes up or the server starts: System Health right after a wake up shows whether the database and services are ready yet.',
        cpu: 'Look at the busiest programmes in section 2 and at what else runs on the server PC at those times.',
        memory: 'Look at the busiest programmes in section 2 by memory, and whether one of them keeps growing during the day.',
        database: 'Look at the Database line on System Health and at what else uses MySQL at those times.',
        other: 'Look at the other incident that was open. Sorting that one out may stop this one coming back.',
        admin: 'Look at the admin actions in section 1 and at which setting was changed.'
    };
    const HERE_WORD = { true: 'yes', false: 'no', null: 'not recorded' };
    const pct = (yes, n) => (n ? Math.round((100 * yes) / n) + '%' : '');
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

    // "11 of 18 incidents (61%)", with the ones that were not recorded counted apart
    function share(c, one, many) {
        const n = (Number(c.yes) || 0) + (Number(c.no) || 0);
        const k = Number(c.unknown) || 0;
        const base = n ? c.yes + ' of ' + plural(n, one, many) + ' (' + pct(c.yes, n) + ')' : 'no ' + (many || one + 's') + ' recorded';
        return base + (k ? ', ' + k + ' not recorded' : '');
    }
    const counts = (part) => share(part.incidents, 'incident') + ', against ' + share(part.normal, 'normal moment');
    const often = (f) => (f.more === false ? 'less often' : 'more often');
    const lower = (t) => String(t || '').charAt(0).toLowerCase() + String(t || '').slice(1);

    // what was measured around this incident, one plain line each; titles and actions are left for the page to escape
    function measured(details, clock) {
        const out = [];
        if (!details) return out;
        const w = details.wake;
        if (w) {
            const hours = Number(w.pause) / 3600000;
            const pause = !Number.isFinite(hours) || hours <= 0 ? '' : hours >= 1.5 ? ' after a pause of ' + Math.round(hours) + ' hours' : ' after a pause of ' + Math.max(1, Math.round(hours * 60)) + ' minutes';
            out.push('The PC woke up or the server started at ' + clock(w.at) + pause + (w.after ? '. That was stored just after the incident opened, so the counts do not include it' : ''));
        }
        for (const [key, name] of [['cpu', 'CPU'], ['memory', 'Memory']]) {
            const r = details[key];
            if (!r) continue;
            if (!r.minutes) out.push(name + ' use was not recorded in the half hour before');
            else out.push(name + ' use was above its usual ' + Math.round(r.limit) + '% in ' + r.above + ' of the ' + r.minutes + ' recorded minutes before, at most ' + Math.round(r.highest) + '%');
        }
        const db = details.database;
        if (db) {
            out.push(db.slowest ? 'The slowest database check in the half hour before took ' + Math.round(db.slowest.ms) + ' ms at ' + clock(db.slowest.at) + ' (usual: up to ' + Math.round(db.limit) + ' ms, ' + plural(db.checks, 'check') + ')' : 'No database check was stored in the half hour before');
        }
        for (const o of Array.isArray(details.other) ? details.other : []) {
            out.push({ pre: 'Already open since ' + clock(o.openedAt) + ': incident #' + o.id + ', ', text: o.title || 'no title' });
        }
        for (const a of Array.isArray(details.admin) ? details.admin : []) {
            out.push({ pre: 'Admin action at ' + clock(a.at) + ': ', text: a.action || 'not named' });
        }
        return out;
    }

    // ctx: { test, openedAt (ms), clock(ms) -> "2:05 pm", day(ms) -> "5 Dec" }
    function report(inv, ctx) {
        if (ctx.test) return null;
        if (!inv) return { state: 'unread', lead: 'The history could not be read, so this incident cannot be compared with earlier ones.' };
        const { clock, day } = ctx;
        const out = { state: inv.state, lead: '', findings: [], timeOnly: [], tested: [], context: [], notes: [], quality: '', measured: measured(inv.details, clock) };
        if (!inv.inHistory) out.notes.push('This incident opened before the stored history began, so it is not one of the incidents counted.');
        else if (Number.isFinite(inv.at) && Number.isFinite(ctx.openedAt) && Math.abs(inv.at - ctx.openedAt) > 60000) {
            out.notes.push('This incident is part of a run of incidents of the same kind that started at ' + clock(inv.at) + '. The checks look at the half hour before that start.');
        }
        const need = inv.need || { episodes: 8, normal: 30 };
        if (inv.state === 'not-enough-history') {
            const parts = [];
            if (inv.episodes < need.episodes) parts.push(inv.episodes + ' of the ' + need.episodes + ' incidents of this kind it needs');
            if (inv.normal < need.normal) parts.push(inv.normal + ' of the ' + need.normal + ' normal moments it needs');
            out.lead = 'Not enough history yet to compare this incident with earlier ones: ' + (parts.join(' and ') || 'too few incidents of this kind') + '.';
            return out;
        }
        const factors = Array.isArray(inv.factors) ? inv.factors : [];
        const found = factors.filter((f) => f.finding);
        const conditions = factors.filter((f) => !f.time);
        for (const f of found) {
            if (f.time) { out.context.push('Incidents of this kind came ' + often(f) + ' ' + lower(f.text).replace(/^it was /, '') + ': ' + counts(f.all) + '.'); continue; }
            out.findings.push({
                key: f.key,
                title: f.text,
                more: f.more !== false,
                text: 'Seen ' + often(f) + ' before incidents of this kind than at normal moments: ' + counts(f.all) + '.',
                halves: 'Older part of the history: ' + counts(f.older) + '. Newer part: ' + counts(f.newer) + '.',
                here: HERE_WORD[String(f.here)] || 'not recorded',
                verdict: f.here === null || f.here === undefined ? 'It was not recorded at this incident, so this incident cannot be checked against the pattern.'
                    : f.here === f.more ? 'It was there at this incident too, so this incident fits the pattern.'
                        : 'It was not there at this incident, so the pattern does not explain this one.',
                look: LOOK[f.key] || ''
            });
        }
        for (const f of factors.filter((x) => x.pass && x.guard && x.guard.result === 'follows-time')) {
            out.timeOnly.push('Seen ' + often(f) + ' before these incidents: ' + lower(f.text) + '. But that is only because both happen at the same times of day, so it is not counted as a pattern.');
        }
        if (inv.state === 'no-cause-found') {
            out.lead = 'No pattern found in the history: none of the ' + plural(Number(inv.tests) || conditions.length, 'condition') + ' checked came before incidents of this kind more often in both the older and the newer part of the history.';
            out.tested = conditions.filter((f) => f.tested && !(f.pass && f.guard && f.guard.result === 'follows-time')).map((f) => ({ text: f.text, counts: counts(f.all) }));
        } else {
            const supporting = out.findings.filter((f) => f.here === 'yes').length;
            const against = out.findings.filter((f) => f.here === 'no').length;
            out.lead = plural(out.findings.length, 'condition') + ' came before incidents of this kind ' + (out.findings.every((f) => f.more) ?'more often' : 'more or less often') + ' than at normal moments, in both the older and the newer part of the history.' +
                (against && !supporting ? ' At this incident it was not there, so look further for this one.' : '');
        }
        const tests = Number(inv.tests) || 0;
        const guarded = factors.filter((f) => f.pass && f.guard && f.guard.result);
        const removed = guarded.filter((f) => f.guard.result === 'follows-time').length;
        out.quality = 'Based on ' + plural(inv.episodes, 'incident') + ' of this kind and ' + plural(inv.normal, 'normal moment') + ' from ' + day(inv.from) + ' to ' + day(inv.to) +
            (inv.splitAt ? ', split into an older part before ' + day(inv.splitAt) + ' and a newer part after it' : '') + '. ' +
            (tests ? plural(tests, 'condition was', 'conditions were') + ' checked, so a pattern only counts when a difference that big would come by chance less than 1 time in ' + Math.round(tests / 0.05) + '. ' : '') +
            (!guarded.length ? '' : removed ? 'The time of day check took away ' + plural(removed, 'pattern') + ' that only followed the time of day.' : 'The time of day check left ' + (guarded.length === 1 ? 'the pattern' : 'every pattern') + ' standing.');
        return out;
    }

    const CAVEAT = 'This is a pattern in the recorded history. It does not show which one causes the other, or whether both come from something else.';
    return { report, measured, CAVEAT, LOOK };
})();
// <Jun Kai end>
