// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Section 6 of the incident file: what came before incidents of the same kind. The server counts it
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
        admin: 'Look at the admin actions in section 1 and at which setting was changed.',
        job: 'Look at when the visitor archive and the clean up of old records run, and whether they can run at a quieter time.'
    };
    const HERE_WORD = { true: 'yes', false: 'no', null: 'not recorded' };
    const pct = (yes, n) => (n ? Math.round((100 * yes) / n) + '%' : '');
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

    // "11 of 18 episodes (61%)", with the ones that were not recorded counted apart
    function share(c, one, many) {
        const n = (Number(c.yes) || 0) + (Number(c.no) || 0);
        const k = Number(c.unknown) || 0;
        const base = n ? c.yes + ' of ' + plural(n, one, many) + ' (' + pct(c.yes, n) + ')' : 'no ' + (many || one + 's') + ' recorded';
        return base + (k ? ', ' + k + ' not recorded' : '');
    }
    // the server counts grouped episodes, not incident rows (evidence.js episodesOf), so the page names them that way
    const counts = (part) => share(part.incidents, 'episode') + ', against ' + share(part.normal, 'normal moment');
    const grouping = (inv) => 'incidents of this kind within ' + (Number(inv.groupMinutes) || 30) + ' minutes of each other count as one episode' +
        (Number.isFinite(inv.incidents) && inv.incidents !== inv.episodes ? ', so ' + plural(inv.incidents, 'incident') + ' made ' + plural(inv.episodes, 'episode') : '');
    const often = (f) => (f.more === false ? 'less often' : 'more often');
    const lower = (t) => String(t || '').charAt(0).toLowerCase() + String(t || '').slice(1);
    // the parts of the day the time of day check could use, and how many of them still showed the difference
    const usableParts = (f) => (f.guard && Array.isArray(f.guard.bins) ? f.guard.bins.filter((b) => b && b.usable) : []);

    // what the time of day check did for one condition that passed: held, could not be made, or (timeOnly) took it away
    function timeCheck(f) {
        const result = f.guard && f.guard.result;
        if (result === 'not-checked') return 'The time of day check could not be made: no part of the day had enough episodes and normal moments.';
        if (result !== 'holds') return '';
        const m = usableParts(f).length;
        if (!m) return 'The pattern also shows inside every part of the day with enough history to check.';
        return 'The pattern also shows inside ' + (m === 1 ? 'the one part of the day' : m + ' of the ' + m + ' parts of the day') + ' with enough history to check.';
    }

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
            const down = Number(db.down) || 0;
            const usual = db.limit === null || db.limit === undefined ? '' : 'usual: up to ' + Math.round(db.limit) + ' ms, ';
            if (down) out.push('The database was found down in ' + plural(down, 'check') + ' in the half hour before');
            if (db.slowest) out.push('The slowest database check in the half hour before took ' + Math.round(db.slowest.ms) + ' ms at ' + clock(db.slowest.at) + ' (' + usual + plural(db.checks, 'check') + ')');
            else if (!down) out.push('No database check was stored in the half hour before');
        }
        for (const o of Array.isArray(details.other) ? details.other : []) {
            out.push({ pre: 'Already open since ' + clock(o.openedAt) + ': incident #' + o.id + ', ', text: o.title || 'no title' });
        }
        for (const a of Array.isArray(details.admin) ? details.admin : []) {
            out.push({ pre: 'Setting changed at ' + clock(a.at) + ': ', text: a.action || 'not named' });
        }
        for (const a of Array.isArray(details.job) ? details.job : []) {
            out.push({ pre: 'Archive or clean up job at ' + clock(a.at) + ': ', text: a.action || 'not named' });
        }
        return out;
    }

    // the control the server ran: the same checks on copies of the history with the incidents at random moments
    function controlLine(c) {
        if (!c || !Number(c.repeats)) return '';
        const start = 'Control: the same checks were run on ' + c.repeats + ' copies of this history with the incidents moved to random moments at the same times of day (seed ' + c.seed;
        if (!Number(c.ran)) return start + '), but none of the copies had enough normal moments to be checked, so the control could not be made and no condition is counted as a pattern.';
        return start + ', so the same history always gives the same answer). A condition still passed in ' + c.runsWithAPass + ' of the ' +
            (c.ran === c.repeats ? String(c.ran) : c.ran + ' copies that had enough normal moments to be checked') + '. ' +
            (c.trusted ? 'That is no more often than chance allows.' : 'That is more often than chance allows, so no condition is counted as a pattern.');
    }

    // why a condition is only preliminary, and what would change that; the counts come from the server
    function stillMissing(f) {
        const why = f.gradeWhy;
        if (why === 'newer-small') {
            const n = (Number(f.newer && f.newer.incidents && f.newer.incidents.yes) || 0) + (Number(f.newer && f.newer.incidents && f.newer.incidents.no) || 0);
            const m = (Number(f.newer && f.newer.normal && f.newer.normal.yes) || 0) + (Number(f.newer && f.newer.normal && f.newer.normal.no) || 0);
            const short = [];
            if (n < 4) short.push(plural(n, 'episode') + ' with a recorded value (it needs 4)');
            if (m < 30) short.push(plural(m, 'normal moment') + ' with a recorded value (it needs 30)');
            return 'The newer part of the history has only ' + (short.join(' and ') || 'too few counts') + ', so it cannot yet show whether the difference holds. More incidents of this kind will settle it.';
        }
        if (why === 'time-not-checked') return 'No part of the day had enough episodes and normal moments to check whether it only follows the time of day. More incidents of this kind will let that check run.';
        if (why === 'control') return 'The control found patterns on random moments too often, so this one is not trusted. It is counted again each time the history is read.';
        if (why === 'control-not-made') return 'The control could not be made, so this one is not trusted yet.';
        return '';
    }

    // ctx: { test, openedAt and newestAt (ms, the first and the newest opening), clock(ms) -> "2:05 pm", day(ms) -> "5 Dec" }
    function report(inv, ctx) {
        if (ctx.test) return null;
        if (!inv) return { state: 'unread', lead: 'The history could not be read, so this incident cannot be compared with earlier ones.' };
        const { clock, day } = ctx;
        if (inv.state === 'too-old') return { state: 'too-old', lead: 'Not compared with earlier incidents. This part reads the last ' + inv.days + ' days, and this incident opened before them.' };
        // the server left the read out on purpose (investigation.js skipFor): nothing was compared, and it was not a failure
        if (inv.state === 'skipped') {
            const at = Date.parse(inv.at);
            const how = inv.reason === 'database-down' ? 'was not answering' : 'was slow' + (Number.isFinite(inv.ms) ? ' (' + inv.ms + ' ms)' : '');
            return { state: 'skipped', lead: 'Not compared with earlier incidents this time. At its last check' + (Number.isFinite(at) ? ' (' + clock(at) + ')' : '') + ' the database ' + how +
                ', and reading the history would add to its load. Open this incident again once the database is quick.' };
        }
        const out = { state: inv.state, lead: '', findings: [], preliminary: [], conflicting: [], timeOnly: [], tested: [], context: [], notes: [], quality: '', measured: measured(inv.details, clock) };
        if (ctx.newestAt > ctx.openedAt) out.notes.push('Incidents are compared by their first opening, so this part is about ' + clock(ctx.openedAt) + '. Parts 1 and 2 are about the newest opening, at ' + clock(ctx.newestAt) + '.');
        if (inv.falseAlarm) out.notes.push('An admin marked this incident as a false alarm, so it is not one of the incidents counted.');
        else if (!inv.inHistory) out.notes.push('This incident opened before the stored history began, so it is not one of the incidents counted.');
        else if (Number.isFinite(inv.at) && inv.inRun) {
            out.notes.push('This incident is part of a run of incidents of the same kind that started at ' + clock(inv.at) + (inv.fromOnset ? ', when the first failing check was seen' : '') + '. The checks look at the half hour before that start.');
        } else if (Number.isFinite(inv.at) && inv.fromOnset) {
            out.notes.push('The first failing check was at ' + clock(inv.at) + ', before this incident opened. The checks look at the half hour before that check, so they leave out the minutes when the fault was already there.');
        }
        const leftOut = Number(inv.leftOut) || 0;
        if (leftOut) out.notes.push(plural(leftOut, 'incident') + ' of this kind that an admin marked as a false alarm ' + (leftOut === 1 ? 'is' : 'are') + ' left out of the counts.');
        const need = inv.need || { episodes: 8, normal: 30 };
        if (inv.state === 'not-enough-history') {
            const parts = [];
            const few = inv.episodes < need.episodes;
            if (few) parts.push(inv.episodes + ' of the ' + need.episodes + ' episodes of this kind it needs');
            if (inv.normal < need.normal) parts.push(inv.normal + ' of the ' + need.normal + ' normal moments it needs');
            out.lead = 'Not enough history yet' + (inv.days ? ' in the last ' + (inv.days === 1 ? 'day' : inv.days + ' days') : '') + ' to compare this incident with earlier ones: ' + (parts.join(' and ') || 'too few incidents of this kind') + (few ? ' (' + grouping(inv) + ')' : '') + '.';
            return out;
        }
        const factors = Array.isArray(inv.factors) ? inv.factors : [];
        const found = factors.filter((f) => f.finding && !f.time);
        const conditions = factors.filter((f) => !f.time);
        // a part of the day that passed is context: the backend never makes it a finding. When one part has more
        // incidents the others have fewer by the same count, so the fewer lines only show when no part has more.
        const parts = factors.filter((x) => x.time && x.pass);
        const moreParts = parts.filter((x) => x.more !== false);
        for (const f of moreParts.length ? moreParts : parts) {
            out.context.push('Episodes of this kind came ' + often(f) + ' ' + lower(f.text).replace(/^it was /, '') + ': ' + counts(f.all) + '.');
        }
        for (const f of found) {
            out.findings.push({
                key: f.key,
                title: f.text,
                more: f.more !== false,
                text: 'Seen ' + often(f) + ' before incidents of this kind than at normal moments: ' + counts(f.all) + '.',
                halves: 'Older part of the history: ' + counts(f.older) + '. Newer part: ' + counts(f.newer) + '.' + (timeCheck(f) ? ' ' + timeCheck(f) : ''),
                here: HERE_WORD[String(f.here)] || 'not recorded',
                verdict: f.here === null || f.here === undefined ? 'It was not recorded at this incident, so this incident cannot be checked against the pattern.'
                    : f.here === f.more ? 'It was there at this incident too, so this incident fits the pattern.'
                        : 'It was not there at this incident, so the pattern does not explain this one.',
                look: LOOK[f.key] || ''
            });
        }
        // seen, but one check is still missing: never offered as a pattern, and each line says what would change that
        for (const f of conditions.filter((x) => x.grade === 'preliminary')) {
            out.preliminary.push({
                key: f.key,
                title: f.text,
                text: 'Seen ' + often(f) + ' before incidents of this kind than at normal moments: ' + counts(f.all) + '.',
                halves: 'Older part of the history: ' + counts(f.older) + '. Newer part: ' + counts(f.newer) + '.',
                missing: stillMissing(f)
            });
        }
        for (const f of conditions.filter((x) => x.grade === 'conflicting' && x.gradeWhy === 'parts')) {
            out.conflicting.push('The older and the newer part of the history disagree about ' + lower(f.text).replace(/\.$/, '') + ': older part ' + counts(f.older) +
                ', newer part ' + counts(f.newer) + '. It is not counted as a pattern.');
        }
        for (const f of factors.filter((x) => x.pass && x.guard && x.guard.result === 'follows-time')) {
            const usable = usableParts(f);
            const failed = usable.filter((b) => !b.holds).length;
            out.timeOnly.push('Seen ' + often(f) + ' before these incidents: ' + lower(f.text) + '. But inside the same part of the day the difference is under 20 points in ' +
                failed + ' of the ' + plural(usable.length, 'part') + ' of the day that could be checked, so this may only follow the time of day. It is not counted as a pattern.');
        }
        const checked = conditions.filter((f) => f.tested);
        if (inv.state === 'no-cause-found') {
            // held: the same difference in both parts of the history, then stopped by the chance test or the time of day check
            const later = checked.filter((f) => f.held && !f.finding && f.grade !== 'preliminary' && f.gradeWhy !== 'parts').length;
            const seen = out.preliminary.length;
            const control = inv.control || {};
            const distrusted = factors.some((f) => f.gradeWhy === 'control' || f.gradeWhy === 'control-not-made');
            out.lead = !checked.length ? 'No pattern found in the history: no condition was recorded often enough in both the older and the newer part of the history to be checked.'
                : distrusted ? 'No pattern can be trusted in this history: ' + (control.trusted === false ? 'the counting did not pass its own control check, which found patterns on random moments too often.'
                    : 'the control check of the counting could not be made.') + ' The conditions below were seen, but they are not counted as patterns.'
                    : 'No pattern found in the history: none of the ' + plural(checked.length, 'condition') + ' checked passed every check.' +
                    (seen ? ' ' + plural(seen, 'condition') + (seen === 1 ? ' looks' : ' look') + ' like a pattern, but the evidence is still preliminary.' : '') +
                    (later ? ' ' + plural(later, 'condition') + ' showed the same difference in both the older and the newer part of the history, but did not pass a later check.' : '');
            // the ones listed above (preliminary, the two parts disagree, only the time of day) are not repeated here
            out.tested = conditions.filter((f) => f.tested && !(f.pass && f.guard && f.guard.result === 'follows-time') && f.grade !== 'preliminary' && f.gradeWhy !== 'parts')
                .map((f) => ({ text: f.text, counts: counts(f.all) }));
        } else {
            const supporting = out.findings.filter((f) => f.here === 'yes').length;
            const against = out.findings.filter((f) => f.here === 'no').length;
            out.lead = plural(out.findings.length, 'condition') + ' came before incidents of this kind ' + (out.findings.every((f) => f.more) ?'more often' : 'more or less often') + ' than at normal moments, in both the older and the newer part of the history.' +
                (against && !supporting ? ' At this incident it was not there, so look further for this one.' : '');
        }
        const tests = Number(inv.tests) || 0;
        const times = factors.filter((f) => f.time && f.tested).length;
        // each condition says itself whether the time of day check held or could not be made (timeCheck)
        const removed = factors.filter((f) => f.pass && f.guard && f.guard.result === 'follows-time').length;
        out.quality = 'Based on ' + plural(inv.episodes, 'episode') + ' of this kind (' + grouping(inv) + ') and ' + plural(inv.normal, 'normal moment') + ' from ' + day(inv.from) + ' to ' + day(inv.to) +
            (inv.splitAt ? ', split into an older part before ' + day(inv.splitAt) + ' and a newer part after it' : '') + '. ' +
            (tests ? plural(tests, 'check was', 'checks were') + ' made (' + plural(checked.length, 'condition') + (times ? ' and ' + plural(times, 'part') + ' of the day' : '') + '), so a pattern only counts when a difference that big would come by chance less than 1 time in ' + Math.round(tests / 0.05) + '. ' : '') +
            (removed ? 'The time of day check took away ' + plural(removed, 'pattern') + ' that only followed the time of day. ' : '') +
            controlLine(inv.control);
        out.quality = out.quality.trim();
        return out;
    }

    const CAVEAT = 'This is a pattern in the recorded history. It does not show which one causes the other, or whether both come from something else.';
    return { report, measured, CAVEAT, LOOK };
})();
// <Jun Kai end>
