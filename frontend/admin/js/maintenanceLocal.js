// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The "Database not reachable" panel of the Maintenance page: when the page asks GET /api/admin/maintenance/local, and the
// words made from its answer. No page parts in here, so the unit tests can load this file by itself. maintenance.js asks
// the route and puts the result on the page.
const maintenanceLocal = (() => {
    // the page asks the route only while a sign of a database fault is on the page: this often while the database is not
    // answering or was not asked yet, and this often once it answers again and the sign is still there
    const ASK_EVERY_MS = 9000, ASK_CALM_MS = 30000;
    // the database reads of the overview have no time limit, so a request that waits this long is a sign by itself
    const SLOW_OVERVIEW_MS = 4000;
    // an answer older than this says so in the panel
    const OLD_AFTER_MS = 30000;
    const CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
    const TITLE = 'Database not reachable';
    const NOT_NOTHING = 'This does not mean that nothing was saved.';
    const STEP_WORD = { ok: 'passed', down: 'failed', warn: 'needs a look', skipped: 'not checked' };
    const SEEN_BY = { path: 'the visitor path check', health: 'a System Health check', ping: 'this page\'s own check' };

    const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const whole = (x) => (Number.isInteger(x) && x >= 0 ? x : null);
    const word = (x) => (typeof x === 'string' ? x.trim() : num(x) !== null ? String(x) : '');
    const toMs = (x) => { const t = typeof x === 'string' && x ? Date.parse(x) : NaN; return Number.isFinite(t) ? t : null; };
    const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);

    // a length of time in short words, rounded down; null when it is not known
    function span(ms) {
        if (num(ms) === null || ms < 0) return null;
        const s = Math.floor(ms / 1000);
        if (s < 10) return 'under 10 s';
        if (s < 60) return Math.floor(s / 10) * 10 + ' s';
        if (s < 3600) return Math.floor(s / 60) + ' min';
        if (s < 172800) return Math.floor(s / 3600) + ' h';
        return Math.floor(s / 86400) + ' days';
    }
    const ago = (ms) => { const t = span(ms); return t === null ? 'at a time that is not known' : ms < 10000 ? 'just now' : t + ' ago'; };

    const shows = (local) => isObj(local) && isObj(local.database) && local.database.answers === false;
    // the answer that ends the panel: the route asked the database and it answered
    const cameBack = (before, after) => shows(before) && isObj(after) && isObj(after.database) && after.database.answers === true;
    const due = (local, sinceAskMs) => !(sinceAskMs < (isObj(local) && isObj(local.database) && local.database.answers === true ? ASK_CALM_MS : ASK_EVERY_MS));

    // whether the page has a sign of a database fault, so the route is worth asking. s: { local, incidentsError,
    // overview, overviewFailed, overviewWaitMs }
    function hint(s) {
        const x = s || {};
        if (shows(x.local)) return true;
        if (x.incidentsError) return true;
        if (x.overviewFailed || x.overviewWaitMs > SLOW_OVERVIEW_MS) return true;
        const o = x.overview;
        if (!isObj(o)) return false;
        // the overview sends null for a part only when its database read failed
        if (o.week === null && o.line === null) return true;
        const steps = isObj(o.lastRun) && Array.isArray(o.lastRun.steps) ? o.lastRun.steps : [];
        return steps.some((step) => isObj(step) && step.key === 'db' && step.state === 'down');
    }

    // the band over the map while the panel shows: a path check that passed before the database stopped answering must
    // not read as "all working". An open fault keeps its own sentence
    function band(v, said, local) {
        if (!shows(local) || !isObj(v) || !isObj(said)) return null;
        const base = v.base || v.s;
        if (base === 'fault' || base === 'fixing') return null;
        const lead = base === 'ok' ? 'The last visitor path check passed.' : String(said.text || '');
        return { s: 'warn', icon: 'alert', pill: said.pill || 'Needs a look', dot: 'Database not answering', text: 'The database is not answering.', lead };
    }

    // The Database box of the map while the panel shows: the green of a path check that ran before the database stopped
    // answering is not kept. A box that already shows a fault or an open incident keeps its own words
    function tone(nodes, local) {
        const node = isObj(nodes) ? nodes.database : null;
        if (!shows(local) || !isObj(node) || node.s === 'fail' || node.s === 'warn') return;
        node.s = 'warn';
        node.line = 'Not answering';
        node.title = 'The database did not answer the last time the admin server asked it';
    }

    function reasonWords(db) {
        const r = db.reason, wait = num(db.waitMs);
        if (r === 'no-answer-in-time') return 'The database did not answer within ' + (wait !== null && wait > 0 ? (wait === 1000 ? '1 second' : wait / 1000 + ' seconds') : 'the short wait') + '.';
        if (r === 'ECONNREFUSED') return 'The database refused the connection.';
        if (r === 'ETIMEDOUT') return 'The connection to the database timed out.';
        if (typeof r === 'string' && CODE.test(r)) return (r.startsWith('ER_') ? 'The database answered with an error' : 'The connection to the database failed') + ' (' + r + ').';
        return 'The connection to the database failed.';
    }

    function figures(s) {
        const cpu = num(s.cpu), mem = num(s.memoryMb), pause = num(s.loopMaxMs), waits = whole(s.poolWaits);
        // a figure the reading does not hold is said, never shown as 0
        return [cpu === null ? 'CPU not measured' : 'CPU ' + Math.round(cpu) + '% of one core',
            mem === null ? 'memory not measured' : 'memory ' + Math.round(mem) + ' MB',
            pause === null ? 'longest pause not measured' : 'longest pause ' + Math.round(pause) + ' ms',
            waits === null ? 'waits for a database connection not measured' : waits === 0 ? 'no request waited for a database connection' : many(waits, 'request', 'requests') + ' waited for a database connection'].join(', ');
    }

    function serverLine(s, live, passed) {
        const name = word(s.name) || 'A server';
        if (s.state === 'none') return name + ': no reading in the past ' + (span(num(live.windowMs)) || '30 min') + '.';
        if (s.state !== 'read') return name + ': its readings could not be read.';
        const age = num(s.ageMs) === null ? null : s.ageMs + passed;
        if (s.late) return name + ': no reading for ' + (span(age) || 'a time that is not known') + ' (one is due every ' + (span(num(live.everyMs)) || '30 s') + '), so this may not be how it is now. The last one: ' + figures(s) + '.';
        return name + ': reading from ' + ago(age) + ': ' + figures(s) + '.';
    }

    function pathLine(path, since) {
        if (!isObj(path)) return 'Visitor path check: could not be read.';
        const busy = path.checking ? ' A check is running now.' : '';
        if (toMs(path.checkedAt) === null) return 'Visitor path check: it has not run since the admin server started.' + busy;
        const steps = (Array.isArray(path.steps) ? path.steps : []).filter(isObj)
            .map((step) => (word(step.label) || word(step.key) || 'A step') + ': ' + (STEP_WORD[step.state] || 'not known') + '.');
        return 'Visitor path check: last ran ' + ago(since(path.checkedAt)) + '.' + (steps.length ? ' ' + steps.join(' ') : '') + busy;
    }

    function kioskLine(kiosk, since) {
        if (!isObj(kiosk)) return 'Kiosk server check: could not be read.';
        if (kiosk.answers === true || kiosk.answers === false) return 'Kiosk server check: it ' + (kiosk.answers ? 'answered ' : 'did not answer ') + ago(since(kiosk.checkedAt)) + '.';
        // an old check says nothing about now, so its result is not repeated
        if (kiosk.stale) return 'Kiosk server check: the last one ' + (toMs(kiosk.checkedAt) === null ? 'has no time that can be read' : 'ran ' + ago(since(kiosk.checkedAt))) + ', which is too old to show how the kiosk server is now.';
        return 'Kiosk server check: no result to show.';
    }

    // The one place that reads the field names of the saved evidence: { readable, total, shown, more, unreadable, evicted:
    // null or { removed, complete }, rulesNow }. null is the empty slot of the route and readable: false a folder that could
    // not be read. Only readable: true with total 0 may say that no copy is saved now
    function saved(preserved) {
        if (preserved === null || preserved === undefined) return { state: 'slot' };
        if (!isObj(preserved) || preserved.readable !== true) return { state: 'unreadable' };
        const total = whole(preserved.total), unreadable = whole(preserved.unreadable);
        if (total === null || !Array.isArray(preserved.shown)) return { state: 'unknown' };
        const shown = preserved.shown.filter(isObj).map((item) => ({
            id: word(item.incidentId), detector: word(item.detector), kind: word(item.kind), subject: word(item.subject),
            openedAt: toMs(item.openedAt), episodeStart: toMs(item.episodeStart),
            state: item.state === 'final' || item.state === 'partial' ? item.state : 'unknown',
            capturedAt: toMs(item.capturedAt), finalisedAt: toMs(item.finalisedAt), rulesVersion: word(item.rulesVersion),
            readings: item.readingsAvailable === true ? true : item.readingsAvailable === false ? false : null,
            leftOut: whole(item.linesLeftOut),
            complete: item.complete === true ? true : item.complete === false ? false : null,
            // one entry that is no cause makes the whole list unreadable, so a damaged list never reads as a shorter or an empty one
            causes: Array.isArray(item.causes) && item.causes.every(isObj) ? item.causes.map((c) => ({ key: word(c.key), verdict: word(c.verdict) })) : null
        }));
        // copies removed to stay within the storage limits. complete: false means the list of them is damaged, so 0 is not "none"
        const evicted = isObj(preserved.evicted) && whole(preserved.evicted.removed) !== null ? { removed: preserved.evicted.removed, complete: preserved.evicted.complete === true } : null;
        const more = whole(preserved.more);
        const empty = total === 0 && !shown.length && !(unreadable > 0) && !(more > 0);
        return { state: empty ? 'empty' : 'list', total, shown, more, unreadable, evicted, rulesNow: word(preserved.rulesNow) };
    }

    // One saved copy as words. What kind of copy it is, whether its diagnosis is complete and whether readings were saved
    // stand right in front of the causes, so a partial or incomplete copy never reads as a clean result
    function copyItem(c, when, rulesNow) {
        const what = [c.kind, c.subject].filter(Boolean).join(', ');
        const head = (c.id ? 'Incident ' + c.id : 'An incident') + (what ? ': ' + what : '') + (c.detector ? ' (found by ' + c.detector + ')' : '');
        const at = (ms) => (ms === null ? 'at a time that is not known' : when(ms));
        const times = 'Opened ' + at(c.openedAt) + '.' + (c.episodeStart !== null && c.episodeStart !== c.openedAt ? ' This episode started ' + when(c.episodeStart) + '.' : '') +
            ' Saved ' + at(c.capturedAt) + (c.finalisedAt === null ? '.' : ', finished ' + when(c.finalisedAt) + '.');
        const kind = [c.state === 'final' ? 'Final copy' : c.state === 'partial' ? 'Partial copy (not the final one, so parts can be missing)' : 'A copy of a kind this page does not know',
            c.complete === true ? 'diagnosis complete' : c.complete === false ? 'diagnosis incomplete' : 'not known whether the diagnosis is complete',
            c.readings === true ? 'server readings saved with it' : c.readings === false ? 'no server readings saved with it' : 'not known whether server readings were saved with it'].join(', ') + '.';
        const causes = c.causes === null ? 'Its causes could not be read.' : !c.causes.length ? 'It names no cause.'
            : 'Causes: ' + c.causes.map((x) => (x.key || 'a cause with no name') + ': ' + (x.verdict || 'no verdict')).join('; ') + '.';
        const sound = c.state === 'final' && c.complete === true && c.readings === true;
        const extra = [sound ? '' : 'A cause that this copy does not show as seen is not ruled out.',
            c.leftOut > 0 ? many(c.leftOut, 'line was', 'lines were') + ' left out of this copy.' : c.leftOut === null ? 'Whether lines were left out of this copy is not known.' : '',
            !c.rulesVersion ? 'Its rules version is not known.' : rulesNow && c.rulesVersion !== rulesNow ? 'Judged by rules version ' + c.rulesVersion + ', not version ' + rulesNow + ' that is in use now.' : 'Rules version ' + c.rulesVersion + '.'].filter(Boolean);
        return { head, lines: [times, [kind, causes].concat(extra).join(' ')] };
    }

    function savedPart(preserved, when) {
        const got = saved(preserved), part = { key: 'saved', head: 'Saved evidence', lines: [], items: [], soft: [] };
        if (got.state === 'slot') { part.lines.push('No saved evidence can be shown yet.'); part.soft.push(NOT_NOTHING); return part; }
        if (got.state === 'unreadable') { part.lines.push('The folder of saved evidence could not be read.'); part.soft.push(NOT_NOTHING); return part; }
        if (got.state === 'unknown') { part.lines.push('The list of saved evidence could not be shown.'); part.soft.push(NOT_NOTHING); return part; }
        if (got.state === 'empty') part.lines.push('No copy is saved in the evidence folder now.');
        else {
            const counted = got.total > 0 && got.total >= got.shown.length;
            const say = [counted ? 'The evidence folder holds ' + many(got.total, 'saved copy', 'saved copies') + '.' : 'The number of saved copies could not be worked out.'];
            if (counted && got.shown.length < got.total) say.push(got.shown.length ? many(got.shown.length, 'is', 'are') + ' shown here.' : 'None of them can be shown here.');
            // neither count may go missing: the newest copies that could not be read, and the older ones that were not read at all
            if (got.unreadable > 0) say.push(got.unreadable + ' of the newest copies could not be read.');
            if (got.more > 0) say.push(many(got.more, 'older copy was', 'older copies were') + ' not read for this list.');
            part.lines.push(say.join(' '));
        }
        if (got.unreadable === null) part.soft.push('How many of the newest copies could not be read is not known.');
        if (got.more === null) part.soft.push('How many older copies were left out of this list is not known.');
        // copies removed to stay within the storage limits: 0 reads as none only when the list of them is complete
        if (!got.evicted) part.soft.push('It is not known whether older copies were removed to stay within the storage limits.');
        else if (got.evicted.removed > 0) part.soft.push((got.evicted.complete ? '' : 'At least ') + many(got.evicted.removed, 'older copy was', 'older copies were') + ' removed to stay within the storage limits.' +
            (got.evicted.complete ? '' : ' The list of removed copies is not complete.'));
        else if (!got.evicted.complete) part.soft.push('The list of removed copies is not complete, so older copies may have been removed to stay within the storage limits.');
        else if (got.state === 'empty') part.soft.push('None were removed to stay within the storage limits.');
        if (got.state === 'empty') part.soft.push('An empty folder does not show that no fault happened.');
        part.items = got.shown.map((c) => copyItem(c, when, got.rulesNow));
        return part;
    }

    const CHANGES = [
        'Changes that are saved in the database cannot be made now: acknowledging, resolving or marking an incident, asking the advisor, approving a fix and raising a test incident fail with an error, or wait without an answer while the database hangs.',
        'Check now still runs, but its result is not saved to the 7 day record.',
        'Detection settings, and Undo or Keep of an Operating Hours change (System Admin only), are kept in files, so they still save, but without their line in the audit log.',
        'Starting the kiosk server on the Operating Hours page (System Admin only) does not need the database.',
        'Restarting the app signs every admin out, and signing in again needs the database.'
    ];

    // The panel as plain text; null while the route does not say that the database is not answering. opts.passedMs: how
    // long ago the answer reached the page; opts.when: a time in ms as the page's clock words. Every age is worked out
    // from the server's own clock plus passedMs, so a browser clock that is off changes nothing
    function view(local, opts) {
        if (!shows(local)) return null;
        const o = opts || {}, db = local.database, live = isObj(local.live) ? local.live : {};
        const passed = num(o.passedMs) !== null && o.passedMs > 0 ? o.passedMs : 0;
        const when = typeof o.when === 'function' ? o.when : (ms) => 'on ' + new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
        const at = toMs(local.at);
        const since = (iso) => { const t = toMs(iso); return t === null || at === null || at < t ? null : at - t + passed; };
        const seen = toMs(db.lastAnsweredAt) === null ? 'It has not been seen answering since the admin server started.'
            : 'It was last seen answering ' + ago(since(db.lastAnsweredAt)) + (SEEN_BY[db.lastAnsweredFrom] ? ', by ' + SEEN_BY[db.lastAnsweredFrom] : '') + '.';
        const servers = (Array.isArray(live.servers) ? live.servers : []).filter(isObj);
        const names = (Array.isArray(local.unavailable) ? local.unavailable : []).map((item) => (isObj(item) ? word(item.name) : '')).filter(Boolean);
        return {
            title: TITLE,
            lead: [reasonWords(db) + (toMs(db.checkedAt) === null ? '' : ' Checked ' + ago(since(db.checkedAt)) + '.'), seen],
            old: passed > OLD_AFTER_MS ? 'This panel could not be updated for ' + span(passed) + '. The page keeps trying.' : '',
            parts: [
                { key: 'now', head: 'What the servers show now', lines: (servers.length ? servers.map((s) => serverLine(s, live, passed)) : ['The server readings could not be read.'])
                    .concat([pathLine(live.path, since), kioskLine(live.kiosk, since)]) },
                savedPart(local.preserved, when),
                { key: 'unread', head: 'Cannot be read until the database is back', list: names.length ? names : ['What is saved in the database cannot be read.'] }
            ],
            changes: CHANGES.slice()
        };
    }

    // The panel as HTML. Every text goes through esc, the page's own escape helper; with no helper nothing is written
    function html(panel, esc) {
        if (!panel || typeof esc !== 'function') return '';
        const p = (text, cls) => '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(text) + '</p>';
        const part = (x) => '<div class="mt-sec mt-local-part"><h4>' + esc(x.head) + '</h4>' + (x.lines || []).map((t) => p(t)).join('') +
            (x.list && x.list.length ? '<ul class="mt-local-list">' + x.list.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '') +
            (x.items && x.items.length ? '<ul class="mt-local-items">' + x.items.map((item) => '<li><strong>' + esc(item.head) + '</strong>' + item.lines.map((t) => '<span>' + esc(t) + '</span>').join('') + '</li>').join('') + '</ul>' : '') +
            (x.soft || []).map((t) => p(t, 'mt-soft')).join('') + '</div>';
        return '<div class="mt-local-top"><h3>' + esc(panel.title) + '</h3>' + panel.lead.map((t) => p(t)).join('') + (panel.old ? p(panel.old, 'mt-soft') : '') + '</div>' +
            panel.parts.map(part).join('') + '<div class="mt-sec mt-local-part"><h4>' + esc('Changes') + '</h4>' + panel.changes.map((t) => p(t)).join('') + '</div>';
    }

    return { hint, shows, cameBack, due, band, tone, saved, view, html, span, ASK_EVERY_MS, ASK_CALM_MS, SLOW_OVERVIEW_MS, OLD_AFTER_MS, TITLE };
})();
// <Jun Kai end>
