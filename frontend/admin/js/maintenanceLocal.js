// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The database panel of the Maintenance page: when the page asks GET /api/admin/maintenance/local, whether the panel
// shows, and the words made from the answers. No page parts in here, so the unit tests can load this file by itself.
// maintenance.js asks the route and puts the result on the page.
const maintenanceLocal = (() => {
    // the page asks the route only while a sign of a database fault is on the page: this often while the database is not
    // answering or was not asked yet, and this often once it answers again and the sign is still there
    const ASK_EVERY_MS = 9000, ASK_CALM_MS = 30000;
    // the server waits at most 1.5 s for the overview's database reads, so a request that still waits this long is a sign by itself
    const SLOW_OVERVIEW_MS = 4000;
    // An answer older than this says so in the panel. After an answer that the database answers, the next question goes out
    // 30 to 35 s later (the calm wait and the page's 5 s round), so only an answer older than 40 s was really missed
    const OLD_AFTER_MS = 30000, OLD_CALM_MS = 40000;
    // the answers that decide whether the panel shows: the last 4, from the past 5 minutes of this page's clock
    const VOTES_KEPT = 4, VOTES_FOR_MS = 5 * 60000;
    // the waits of the asking in one place, so the unit tests can make them short. again: the wait before a question that
    // is asked at once because two answers disagree (null: the route's own reuse time)
    const waits = { every: ASK_EVERY_MS, calm: ASK_CALM_MS, again: null };
    const CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
    const NOT_NOTHING = 'This does not mean that nothing was saved.';
    const STEP_WORD = { ok: 'passed', down: 'failed', warn: 'needs a look', skipped: 'not checked' };
    const SEEN_BY = { path: 'the visitor path check', health: 'a System Health check', ping: 'this page\'s own check' };
    // the servers a saved copy holds readings of, and what the evidence store writes for each (readingsState)
    const SERVER_KEYS = ['admin', 'kiosk'];
    const SERVER_NAME = { admin: 'the admin server', kiosk: 'the kiosk server' };
    const READ_STATES = ['read', 'none', 'unreadable'];
    // a time more than this after the clock of the server PC is taken as a moved clock, as the server does for its readings
    const AHEAD_MS = 60 * 1000;
    // the database pools of the admin server, in the words of the page
    const POOL_WORDS = { main: 'main', maintenance: 'maintenance', outlook: 'disk forecast', 'twin-feed': 'live twin',
        'visitor-save-gate': 'visitor save', 'submission-trace': 'submission trace', 'local-ping': 'database check', 'maintenance-overview': 'overview reads', 'maintenance-checks': 'path checks',
        'pending-audit': 'audit entries', 'twin-sheet': 'sign off sheets' };
    const MAY_CHANGE = 'Changes that are saved in the database may not work now: acknowledging, resolving or marking an incident, asking for advice, approving a fix and raising a test incident can fail with an error, or wait without an answer while the database hangs.';
    // The words of each state of the panel (was: its title while the server gives no answer). 'unreachable' and 'error' are the two kinds of a database that does not work:
    // no answer came, or it answered with a MySQL error
    const WORDS = {
        unreachable: { title: 'Database not reachable', was: 'The database was not reachable', text: 'The database is not reachable.', box: 'Not reachable', tip: 'The database did not answer the last time the admin server asked it',
            unread: 'Cannot be read until the database is back', none: 'What is saved in the database cannot be read.' },
        error: { title: 'Database answers with an error', was: 'The database answered with an error', text: 'The database answers with an error.', box: 'Answers with an error', tip: 'The database answered the last question of the admin server with an error',
            unread: 'May not be readable while the database answers with an error', none: 'What is saved in the database may not be readable.', first: MAY_CHANGE },
        mixed: { title: 'Database comes and goes', was: 'The database came and went', text: 'The database comes and goes.', box: 'Comes and goes', tip: 'Some of the last questions of the admin server reached the database and some did not',
            unread: 'May not be readable while the database comes and goes', none: 'What is saved in the database may not be readable.', first: MAY_CHANGE },
        partial: { title: 'Parts of the page could not be read', text: 'The database answers, but parts of this page could not be read.', box: 'Parts not read',
            tip: 'The database answered a short check, but parts of this page could not be read' },
        back: { title: 'Database answers again', text: 'The database answers again. The page is reading the Maintenance overview again.', box: 'Answers again',
            tip: 'The database answered the admin server again, and the page is reading the Maintenance overview again' }
    };
    const TITLE = WORDS.unreachable.title;
    // down: every answer since the first one that failed failed too; mixed: some failed and some passed; partial: the
    // database answers but parts of the page could not be read; back: it answers again and the page reads it again
    const MODES = ['down', 'mixed', 'partial', 'back'];

    const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const whole = (x) => (Number.isInteger(x) && x >= 0 ? x : null);
    const word = (x) => (typeof x === 'string' ? x.trim() : num(x) !== null ? String(x) : '');
    const toMs = (x) => { const t = typeof x === 'string' && x ? Date.parse(x) : NaN; return Number.isFinite(t) ? t : null; };
    const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
    const gone = (x) => x === null || x === undefined;
    const and = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);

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
    // the kind of the fault: the route's own word, or else the reason's code (a MySQL error code starts with ER_)
    const kindOf = (db) => (db.kind === 'error' || db.kind === 'unreachable' ? db.kind : typeof db.reason === 'string' && /^ER_/.test(db.reason) ? 'error' : 'unreachable');
    // the state of the panel; with no state given, the one answer decides (the map box panel and older callers)
    const modeOf = (local, mode) => (mode === undefined ? (shows(local) ? 'down' : null) : MODES.includes(mode) ? mode : null);
    const wordsOf = (mode, local) => (!mode ? null : mode !== 'down' ? WORDS[mode] : WORDS[isObj(local) && isObj(local.database) ? kindOf(local.database) : 'unreachable']);

    const bad = (status) => num(status) !== null && status >= 500;
    // an overview request that failed with no answer or a server error. An answer under 500 (a limit, a missing page) says
    // nothing about the database
    const overviewBroke = (x) => x.overviewFailed === true && (num(x.failStatus) === null || x.failStatus >= 500);
    const OVERVIEW = 'the Maintenance overview';
    // the parts of the page that the database should have filled and did not
    function unread(s) {
        const x = s || {}, list = [];
        if (overviewBroke(x)) list.push(OVERVIEW);
        else if (x.overviewFailed !== true && isObj(x.overview)) {
            if (gone(x.overview.week)) list.push('the 7 day record');
            if (gone(x.overview.line)) list.push('the timeline of the past 7 days');
        }
        if (bad(x.incidentsStatus)) list.push('the incident list');
        return list;
    }
    // an overview that read every one of its database parts
    const clean = (x) => x.overviewFailed !== true && isObj(x.overview) && !gone(x.overview.week) && !gone(x.overview.line);

    const againMs = (local) => {
        if (num(waits.again) !== null && waits.again >= 0) return waits.again;
        const reuse = isObj(local) && isObj(local.database) ? num(local.database.reuseMs) : null;
        return reuse === null ? 3000 : Math.min(60000, Math.max(1000, reuse));
    };
    const answered = (local) => isObj(local) && isObj(local.database) && local.database.answers === true;
    // quick: a question asked at once because two answers disagree. It still waits the route's reuse time, or the route
    // would only hand back the same answer
    const due = (local, sinceAskMs, quick) => !(sinceAskMs < (quick ? againMs(local) : answered(local) ? waits.calm : waits.every));

    // whether the page has a sign of a database fault, so the route is worth asking. s: { local, mode, incidentsStatus,
    // overview, overviewFailed, failStatus, overviewWaitMs }
    function hint(s) {
        const x = s || {};
        if (MODES.includes(x.mode) || shows(x.local)) return true;
        if (bad(x.incidentsStatus)) return true;
        if (overviewBroke(x) || x.overviewWaitMs > SLOW_OVERVIEW_MS) return true;
        const o = x.overview;
        if (!isObj(o)) return false;
        // the overview sends null for a part when its database read failed or took longer than 1.5 s, and one is enough
        if (o.week === null || o.line === null) return true;
        const steps = isObj(o.lastRun) && Array.isArray(o.lastRun.steps) ? o.lastRun.steps : [];
        return steps.some((step) => isObj(step) && step.key === 'db' && step.state === 'down');
    }

    // One answer of the route as a vote: { at: its question time on the server, seen: when it reached the page on the
    // page's steady clock, ok }. An answer with the question time of a vote already counted is the same answer handed out
    // again, so it is not a second vote. An answer with no result or no question time that can be read is no vote
    function vote(votes, local, seen) {
        const list = (Array.isArray(votes) ? votes : []).filter((v) => isObj(v) && typeof v.ok === 'boolean' && num(v.at) !== null && num(v.seen) !== null);
        const db = isObj(local) && isObj(local.database) ? local.database : null;
        const at = db ? toMs(db.checkedAt) : null;
        if (!db || typeof db.answers !== 'boolean' || at === null || num(seen) === null || list.some((v) => v.at === at)) return list;
        return list.concat([{ at, seen, ok: db.answers }]).filter((v) => v.seen >= seen - VOTES_FOR_MS).slice(-VOTES_KEPT);
    }

    // The state of the panel from the votes and the other signs (see unread and hint); null: no panel. It shows fast and
    // hides slow: 2 failed answers, or 1 with a failed overview request or a server error of the incident list, show it.
    // It hides only after 2 passed answers in a row and an overview asked after them that read every database part.
    // s.now: the page's steady clock, so votes older than 5 minutes no longer count. The same input gives the same state
    function judge(mode, votes, s) {
        const x = s || {}, now = num(x.now), was = MODES.includes(mode) ? mode : null;
        // the server gives no answer at all, so an old vote no longer says that the database answers, and starts no panel.
        // One that already says that the database does not work is kept for the first answer after the silence. Until then nobody
        // knows how the database is, so band(), tone() and toneSteps() leave it out and the panel tells it as past
        if (x.silent === true) return was === 'down' || was === 'mixed' ? was : null;
        const list = (Array.isArray(votes) ? votes : []).filter((v) => isObj(v) && typeof v.ok === 'boolean' && num(v.seen) !== null && (now === null || v.seen >= now - VOTES_FOR_MS));
        if (!list.length) return was;
        const parts = unread(x), failed = list.some((v) => !v.ok);
        let run = 0;
        while (run < list.length && list[list.length - 1 - run].ok) run++;
        if (!run) {
            let tail = 0;
            while (tail < list.length && !list[list.length - 1 - tail].ok) tail++;
            if (!was && list.filter((v) => !v.ok).length < 2 && !overviewBroke(x) && !bad(x.incidentsStatus)) return null;
            // one failed answer right after a passed one is not yet "down"
            return tail >= 2 || !list.some((v) => v.ok) ? 'down' : 'mixed';
        }
        if (failed && run < 2) return was || parts.length ? 'mixed' : null;
        if (!was) return parts.length ? 'partial' : null;
        // an overview that could not be read (a limit of requests, no answer in time) or was not read yet ends nothing
        if (was === 'partial') return parts.length || !clean(x) ? 'partial' : null;
        if (run < 2) return 'back';
        // parts that could not be read before the database answered again are read once more before they count
        const from = num(x.overviewFrom), fresh = from !== null && from >= list[list.length - run + 1].seen;
        if (!fresh) return 'back';
        return parts.length ? 'partial' : clean(x) ? null : 'back';
    }

    // whether the next question goes out at once: the last two answers disagree, or the one answer disagrees with the state
    function soon(mode, votes) {
        const list = (Array.isArray(votes) ? votes : []).filter((v) => isObj(v) && typeof v.ok === 'boolean');
        if (list.length >= 2) return list[list.length - 1].ok !== list[list.length - 2].ok;
        const fine = !MODES.includes(mode) || mode === 'partial' || mode === 'back';
        return list.length === 1 && list[0].ok !== fine;
    }

    // the band over the map while the panel shows: a path check that passed before the database stopped working must
    // not read as "all working". An open fault keeps its own sentence
    function band(v, said, local, mode) {
        const w = wordsOf(modeOf(local, mode), local);
        if (silent || !w || !isObj(v) || !isObj(said)) return null;
        const base = v.base || v.s;
        if (base === 'fault' || (base === 'fixing' && !v.back)) return null;
        // v.open and v.back: the sentence starts with "Visitors can sign off", which nobody knows while the database does not work
        const lead = base === 'ok' || v.open || v.back || /^Visitors can sign off/.test(String(said.text || '')) ? 'The last visitor path check passed.' + (v.back ? ' The kiosk server is back up.' : '')
            : /the database comes and goes\.$/.test(String(said.text || '')) ? 'The last visitor path check got an answer from the database.' : String(said.text || ''); // the sentence says that already
        // a database that does not work is told by what it means for visitors, unless the kiosk is closed anyway
        const text = w.title === WORDS.partial.title || w.title === WORDS.back.title || base === 'meant' || v.shut ? w.text : 'Visitors may not be able to sign off: ' + w.text.charAt(0).toLowerCase() + w.text.slice(1);
        return { s: 'warn', icon: 'alert', pill: said.pill || 'Needs a look', dot: w.title, text, lead };
    }

    // Whether the server gives the page no answer at all (mtPaint). Then nothing is known of a box that a check watches, on
    // the map and in the panel that a click on the box opens: both of them come to tone()
    const WATCHED = ['tablets', 'admin', 'ai', 'kiosk', 'database', 'email', 'tree', 'pc'];
    // away: the last question got no answer at all, so the admin server is not answering, in the words of the live twin. It
    // stays grey like the header: the network of the person who reads can be down too, and then the server is fine
    let silent = false, away = false;
    const silence = (on, lost) => { silent = on === true; away = lost === true; };

    // The boxes of the map while the server is silent, and the Database box while the panel shows: the green of a path check
    // that ran before the database stopped working is not kept. A box that already shows a fault or an open incident keeps its own words, but not one that only tells of the
    // sign offs of visitors (signOffs)
    function tone(nodes, local, mode) {
        const node = isObj(nodes) ? nodes.database : null, w = wordsOf(modeOf(local, mode), local);
        // own: the box brings its words for the panel too. k: the dashed frame is only for a box that no check watches
        if (silent && isObj(nodes)) WATCHED.forEach((id) => { if (isObj(nodes[id])) Object.assign(nodes[id], { s: 'idle', line: 'Not known', title: 'The page has no new answer from the server.', own: true, k: null }); });
        if (away && isObj(nodes) && isObj(nodes.admin)) nodes.admin.line = 'Not answering';
        if (silent || !w || !isObj(node) || node.s === 'fail' || (node.s === 'warn' && !node.signOffs)) return;
        node.s = 'warn';
        node.line = w.box;
        node.title = w.tip;
    }

    // The five steps at the top of the page, by the same rule: Saving says what the panel knows, and the two steps that
    // need the database claim nothing from a check before it stopped working
    function toneSteps(cards, local, mode) {
        const w = wordsOf(modeOf(local, mode), local);
        if (silent || !w) return;
        cards.forEach((c) => {
            if (c.s === 'fail' || (c.s === 'warn' && !c.signOffs)) return;
            if (c.key === 'db') Object.assign(c, { s: 'warn', text: w.box, title: w.tip });
            else if (c.key === 'questions' || c.key === 'save') Object.assign(c, { s: 'idle', text: 'Not known now', title: 'This step needs the database.' });
        });
    }

    function reasonWords(db) {
        const r = db.reason, wait = num(db.waitMs);
        if (r === 'no-answer-in-time') return 'The database did not answer within ' + (wait !== null && wait > 0 ? (wait === 1000 ? '1 second' : wait / 1000 + ' seconds') : 'the short wait') + '.';
        if (r === 'ECONNREFUSED') return 'The database refused the connection.';
        if (r === 'ETIMEDOUT') return 'The connection to the database timed out.';
        if (typeof r === 'string' && CODE.test(r)) return (r.startsWith('ER_') ? 'The database answered with an error' : 'The connection to the database failed') + ' (' + r + ').';
        return 'The connection to the database failed.';
    }

    // the pools that the wait count holds, and the ones it leaves out
    function pools(s) {
        const say = (list) => {
            const names = (Array.isArray(list) ? list : []).filter((name) => typeof name === 'string');
            const known = names.filter((name) => Object.prototype.hasOwnProperty.call(POOL_WORDS, name)).map((name) => POOL_WORDS[name]);
            const other = names.length - known.length;
            return known.concat(other ? [many(other, 'other', 'others')] : []).join(', ');
        };
        const watched = say(s.poolsWatched), not = say(s.poolsNotWatched);
        if (!watched && !not) return '';
        return ' (pools watched: ' + (watched || 'none') + (not ? '; not watched: ' + not : '') + ')';
    }

    function figures(s) {
        const cpu = num(s.cpu), mem = num(s.memoryMb), pause = num(s.loopMaxMs), queued = whole(s.poolWaits);
        // a figure the reading does not hold is said, never shown as 0
        return [cpu === null ? 'CPU not measured' : 'CPU ' + Math.round(cpu) + '% of one core',
            mem === null ? 'memory not measured' : 'memory ' + Math.round(mem) + ' MB',
            pause === null ? 'longest pause not measured' : 'longest pause ' + Math.round(pause) + ' ms',
            queued === null ? 'waits for a database connection not measured' : (queued === 0 ? 'no request waited for a database connection' : many(queued, 'request', 'requests') + ' waited for a database connection') + pools(s)].join(', ');
    }

    // readings dated after the clock of the PC: the clock was set back, so their age cannot be worked out
    const ahead = (ms) => 'dated ' + (span(ms) || 'some time') + ' after the clock of the server PC, so the PC clock seems to have moved.';

    function serverLine(s, live, passed) {
        const name = word(s.name) || 'A server';
        if (s.state === 'none') return name + ': no reading in the past ' + (span(num(live.windowMs)) || '30 min') + '.';
        if (s.state === 'unreadable') return name + ': its readings file could not be read.';
        if (s.state === 'ahead') return name + ': its newest readings are ' + ahead(num(s.aheadMs)) + ' No reading can be shown.';
        if (s.state !== 'read') return name + ': its readings could not be read.';
        const age = num(s.ageMs) === null ? null : s.ageMs + passed;
        const moved = num(s.aheadMs) !== null && s.aheadMs > 0 ? ' Newer readings are ' + ahead(s.aheadMs) : '';
        if (s.late) return name + ': no reading for ' + (span(age) || 'a time that is not known') + ' (one is due every ' + (span(num(live.everyMs)) || '30 s') + '), so this may not be how it is now. The last one: ' + figures(s) + '.' + moved;
        return name + ': reading from ' + ago(age) + ': ' + figures(s) + '.' + moved;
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
            // per server: 'read' (lines saved), 'none' (no lines) or 'unreadable' (its file could not be read then); null when not known
            servers: Object.fromEntries(SERVER_KEYS.map((key) => [key, isObj(item.readingsState) && READ_STATES.includes(item.readingsState[key]) ? item.readingsState[key] : null])),
            // true: the copy grew too large, so its reading lines were not kept (its diagnosis was still made from them)
            leftOut: item.linesLeftOut === true ? true : item.linesLeftOut === false ? false : null,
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

    // which servers' readings a copy holds. "server readings" alone would read as both servers
    function readWords(servers) {
        const named = (state) => SERVER_KEYS.filter((key) => servers[key] === state).map((key) => SERVER_NAME[key]);
        const got = named('read'), none = named('none'), unknown = named(null);
        if (!got.length) return 'server readings saved with it, but not known of which server';
        return 'readings of ' + and(got) + ' saved with it' + (none.length ? ', none of ' + and(none) : '') + (unknown.length ? ', not known for ' + and(unknown) : '');
    }

    // One saved copy as words. What kind of copy it is, whether its diagnosis is complete and whether readings were saved
    // stand right in front of the causes, so a partial or incomplete copy never reads as a clean result
    function copyItem(c, when, rulesNow, now) {
        const what = [c.kind, c.subject].filter(Boolean).join(', ');
        const head = (c.id ? 'Incident ' + c.id : 'An incident') + (what ? ': ' + what : '') + (c.detector ? ' (found by ' + c.detector + ')' : '');
        const at = (ms) => (ms === null ? 'at a time that is not known' : when(ms));
        const times = 'Opened ' + at(c.openedAt) + '.' + (c.episodeStart !== null && c.episodeStart !== c.openedAt ? ' This episode started ' + when(c.episodeStart) + '.' : '') +
            ' Saved ' + at(c.capturedAt) + (c.finalisedAt === null ? '.' : ', finished ' + when(c.finalisedAt) + '.');
        const kind = [c.state === 'final' ? 'Final copy' : c.state === 'partial' ? 'Partial copy (not the final one, so parts can be missing)' : 'A copy of a kind this page does not know',
            c.complete === true ? 'diagnosis complete' : c.complete === false ? 'diagnosis incomplete' : 'not known whether the diagnosis is complete',
            c.readings === true && c.leftOut === true ? 'judged from server readings that were not kept with it, because the copy was too large'
                : c.readings === true ? readWords(c.servers) : c.readings === false ? 'no server readings saved with it' : 'not known whether server readings were saved with it'].join(', ') + '.';
        const causes = c.causes === null ? 'Its causes could not be read.' : !c.causes.length ? 'It names no cause.'
            : 'Causes: ' + c.causes.map((x) => (x.key || 'a cause with no name') + ': ' + (x.verdict || 'no verdict')).join('; ') + '.';
        // the same words as the incident file: a server whose readings could not be read may have held lines this copy lacks
        const failed = SERVER_KEYS.filter((key) => c.servers[key] === 'unreadable');
        const lost = failed.length ? 'The readings of ' + and(failed.map((key) => SERVER_NAME[key])) + ' could not be read when the copy was made, so readings that this copy does not hold may still have been on disk.' : '';
        // a server whose state is not known is not taken as fine either
        const sound = c.state === 'final' && c.complete === true && c.readings === true && SERVER_KEYS.every((key) => c.servers[key] === 'read' || c.servers[key] === 'none');
        // a copy dated after the clock of the server PC stands at the top of the list, above copies that are really newer
        const latest = Math.max(...[c.openedAt, c.capturedAt, c.finalisedAt].filter((ms) => ms !== null));
        // with no time that can be read, latest is -Infinity and never later
        const later = now === null || now === undefined || latest <= now + AHEAD_MS ? '' : 'This copy is ' + ahead(latest - now);
        const extra = [lost, sound ? '' : 'A cause that this copy does not show as seen is not ruled out.', later,
            c.leftOut === null ? 'Whether its reading lines were kept is not known.' : '',
            !c.rulesVersion ? 'Its rules version is not known.' : rulesNow && c.rulesVersion !== rulesNow ? 'Judged by rules version ' + c.rulesVersion + ', not version ' + rulesNow + ' that is in use now.' : 'Rules version ' + c.rulesVersion + '.'].filter(Boolean);
        return { head, lines: [times, [kind, causes].concat(extra).join(' ')] };
    }

    // now: the time of the server PC when it made the answer, null when that cannot be read
    function savedPart(preserved, when, now) {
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
        // the store reads a missing list of removed copies as complete, so "none were removed" would say more than is known
        else if (got.state === 'empty') part.soft.push('No copy is recorded as removed to stay within the storage limits.');
        if (got.state === 'empty') part.soft.push('An empty folder does not show that no fault happened.');
        part.items = got.shown.map((c) => copyItem(c, when, got.rulesNow, now));
        return part;
    }

    // What the counts of audit entries (core/pendingAudit.js) add: how many wait on the server PC, and how many may be
    // missing from the audit log. No line when there is nothing to say. A folder that could not be read is said, because
    // no line would read as none
    function auditLines(audit, since, mark) {
        if (audit === undefined) return [];
        const a = isObj(audit) ? audit : {}, kept = isObj(a.notKept) ? a.notKept : {}, lines = [];
        const waiting = a.readable === true ? whole(a.waiting) : null, age = span(since(a.oldestAt));
        if (waiting === null) lines.push('The folder of waiting audit entries could not be read.');
        else if (waiting > 0) lines.push(mark(many(waiting, 'audit entry waits', 'audit entries wait') + ' on the server PC' + (age === null ? '' : ' (' + (waiting === 1 ? '' : 'the oldest is ') + age + ' old)') + '.'));
        const lost = (whole(kept.signedIn) || 0) + (whole(kept.open) || 0), aside = whole(a.damaged) || 0;
        const parts = [lost && many(lost, 'audit entry', 'audit entries') + ' could not be kept on the server PC since the admin server started',
            aside && many(aside, 'audit entry has a damaged file or was', 'audit entries have a damaged file or were') + ' refused by the database'].filter(Boolean);
        if (parts.length) lines.push(and(parts) + ', so ' + (lost + aside === 1 ? 'it' : 'they') + ' may be missing from the audit log.');
        return lines;
    }

    const IN_FILES = 'Detection settings, and Undo or Keep of an Operating Hours change (System Admin only), are kept in files, so they still save. Their audit entries wait on the server PC and go into the audit log once the database answers again.';
    const CHANGES = [
        'Changes that are saved in the database cannot be made now: acknowledging, resolving or marking an incident, asking for advice, approving a fix and raising a test incident fail with an error, or wait without an answer while the database hangs.',
        'Check now still runs, but its result is not saved to the 7 day record.',
        IN_FILES,
        'Starting the kiosk server on the Operating Hours page (System Admin only) does not stop the admin server. The kiosk server then waits until the database answers. Only when the database answers with a fault, for example that it does not accept the sign in of the kiosk, does it stop again by itself within a minute.',
        'Restarting the app signs every admin out, and signing in again needs the database.'
    ];

    // What to do first, by the code of guideDatabaseDown.js: [title, how, what not to do]. s: the step, name: the MySQL
    // service as Windows shows it. The title and the words hold for a person who has never opened this page before
    const nameOf = (service) => (isObj(service) && word(service.display) ? word(service.display) + (word(service.name) && service.name !== service.display ? ' (' + word(service.name) + ')' : '') : '');
    // a service that is stopped does not show whether somebody did that on purpose
    const FIRST = 'If somebody from IT is working on this PC, ask them first. ';
    const ONLY_THIS = 'Start only this one. Another MySQL in the list belongs to another program. If Windows does not let you start it, call IT.';
    const DO = {
        'start-service': (s, name) => ['Start the database', FIRST + 'On the server PC press the Windows key, type Services and open it. Find ' + name + ', right click it and choose Start. This only starts the program again. It changes no data.',
            ONLY_THIS],
        'look-service': (s, name) => ['Look whether the database runs', FIRST + 'On the server PC press the Windows key, type Services and open it. Find ' + name + '. If its status is not Running, right click it and choose Start. If it is Running, ask IT to look at it.', ONLY_THIS],
        'other-mysql': (s, name) => ['Ask IT to look at MySQL on the server PC', 'The database of the kiosk, ' + name + ', is stopped, and another program answers in its place.', 'Do not start or stop a MySQL service yourself: the two can be in each other\'s way.'],
        starting: () => ['Wait 5 minutes', 'The database needs a few minutes to start, for example after the server PC was switched on. This panel shows by itself when it answers. If it does not, ask IT to look at it.', 'Do not restart the server PC meanwhile: that would make it start all over again.'],
        stopping: () => ['Ask IT whether somebody works on the database', 'The database is being stopped right now. Somebody may have done that on purpose.', 'Do not start it again before you know.'],
        running: (s, name) => ['Wait 5 minutes, then ask IT to look at the database', name + ' runs, but it takes no connection where the kiosk looks for it. It may still be starting.', 'Do not start another MySQL service.'],
        'no-answer': (s, name) => ['Wait 2 minutes, then ask IT to look at the database', 'The database gave no answer in time. It may be running and be stuck or very busy.' + (s.service ? ' Tell IT that the kiosk uses ' + name + '.' : ''), 'Do not restart the database or the server PC yourself: what is being saved right now would be lost.'],
        'no-room': (s) => ['Ask IT to free space on the server PC', 'The drive the kiosk is on has only ' + Math.round(s.freeBytes / 1048576) + ' MB left. A database on a full drive stops, or does not start. MySQL may keep its data on another drive, so tell IT too that the database does not answer.', 'Do not delete a file you do not recognise: it may be a backup or a part of the kiosk.'],
        login: () => ['Tell the team that looks after the kiosk', 'The database runs, but it does not accept the sign in of the kiosk. The settings of the kiosk or the account in the database may have been changed.', 'Do not restart the database: that does not help here.'],
        missing: () => ['Tell the team that looks after the kiosk', 'The database program runs, but the data of the kiosk is not in it. The kiosk may be looking at the wrong MySQL.', 'Do not install or set up anything: that could hide data that is still there.'],
        connections: () => ['Wait 2 minutes, then ask IT to look at the database', 'The database runs, but all its connections are in use.', 'Do not restart the app: signing in again needs a free connection too.'],
        error: () => ['Tell IT the error in the line above', 'The database runs and answers with an error, so it does not have to be started.', ''],
        'other-pc': (s) => ['Ask IT to look at the PC with the database', word(s.hint) ? word(s.hint) + '.' : 'The database of the kiosk is on another PC.', ''],
        'not-proven': (s) => ['Ask IT to start the database', (word(s.hint) ? word(s.hint) + '.' : 'It is not known which MySQL service belongs to the kiosk.'), 'Leave the start to IT: another MySQL on this PC may belong to another program.'],
        other: () => ['Ask IT to look at the database', 'The connection failed in a way that does not show the reason.', '']
    };
    const STATE = { running: 'is running', stopped: 'is stopped', starting: 'is starting', stopping: 'is being stopped' };
    const UNREAD = { service: 'what Windows says about the MySQL service', room: 'how much space the drive has left' };
    // Only a refused connection shows that no sign off can be saved. In the other cases the server may still have a
    // connection that works, and a database that hangs leaves the last button on "Submitting"
    const tellOf = (db) => 'Tell visitors who wait: ' + (db.reason === 'ECONNREFUSED' ? '"The kiosk cannot save sign offs right now. Please try again before you leave the centre."'
        : '"A sign off may not be saved right now. If the last button shows an error or stays on Submitting, please try again before you leave the centre."');
    // null without a step, for a code this page does not know, and while the panel is too old to say what is so now
    function stepPart(db, old) {
        const s = isObj(db.step) ? db.step : null, name = s ? nameOf(s.service) : '';
        if (!s || old || !Object.prototype.hasOwnProperty.call(DO, s.code)) return null;
        if (s.code === 'no-room' && num(s.freeBytes) === null) return null;
        const got = DO[s.code](s, name || 'The MySQL service of the kiosk');
        const facts = [name && !(s.code === 'stopping' && s.state === 'running') && Object.prototype.hasOwnProperty.call(STATE, s.state) ? 'Windows says that ' + name + ' ' + STATE[s.state] + '.' : '',
            s.code === 'starting' && num(s.upMs) !== null ? 'The server PC has been on for ' + (span(s.upMs) || 'a short time') + '.' : '',
            s.lowRoom === true && s.code !== 'no-room' && num(s.freeBytes) !== null ? 'The drive the kiosk is on has only ' + Math.round(s.freeBytes / 1048576) + ' MB left. A full drive can be the reason that a database stops, so tell IT.' : '',
            Array.isArray(s.unread) && s.unread.length ? 'Could not be read: ' + and(s.unread.map((key) => UNREAD[key]).filter(Boolean)) + '.' : ''].filter(Boolean);
        return { key: 'step', head: 'Your next step', title: got[0], how: got[1], dont: got[2], tell: tellOf(db), lines: [],
            soft: facts.concat(['When the database answers again, this panel says so by itself. Then open the kiosk page again on each tablet that shows no questions.']) };
    }

    // The panel as plain text; null while there is no panel. opts.mode: the state from judge (left out: the one answer
    // decides); opts.unread: the parts of the page that could not be read (see unread); opts.passedMs: how long ago the
    // page asked for the answer, on the page's steady clock; opts.when: a time in ms as the page's clock words. Every age is
    // the server's own age plus passedMs, so a browser clock that is off or moved changes nothing
    function view(local, opts) {
        const o = opts || {}, mode = modeOf(local, o.mode), w = wordsOf(mode, local);
        if (!w) return null;
        const passed = num(o.passedMs) !== null && o.passedMs > 0 ? o.passedMs : 0;
        const old = silent ? 'The page has no new answer from the server, so nobody knows how the database is now. This panel is from its last answer, ' + ago(passed) + '. The page keeps trying.' : passed > (answered(local) ? OLD_CALM_MS : OLD_AFTER_MS) ? 'This panel could not be updated for ' + span(passed) + '. The page keeps trying.' : '';
        const list = (Array.isArray(o.unread) ? o.unread : []).map(word).filter(Boolean);
        const notRead = ['The database answered a short check, but the page could not read ' + (list.length ? and(list) : 'some of its parts') + '.'];
        if (mode === 'partial' && !list.includes(OVERVIEW)) return { title: w.title, lead: notRead, old, parts: [], changes: [] };
        const db = isObj(local) && isObj(local.database) ? local.database : {}, live = isObj(local) && isObj(local.live) ? local.live : {};
        const when = typeof o.when === 'function' ? o.when : (ms) => 'on ' + new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
        const at = isObj(local) ? toMs(local.at) : null;
        const since = (iso) => { const t = toMs(iso); return t === null || at === null || at < t ? null : at - t + passed; };
        const checked = toMs(db.checkedAt) === null ? '' : ' Checked ' + ago(since(db.checkedAt)) + '.';
        const last = db.answers === false ? reasonWords(db) + checked : db.answers === true ? 'It answered the last check.' + checked : 'The last check has no result that can be read.';
        const seen = toMs(db.lastAnsweredAt) === null ? 'It has not been seen answering since the admin server started.'
            : 'It was last seen answering ' + ago(since(db.lastAnsweredAt)) + (SEEN_BY[db.lastAnsweredFrom] ? ', by ' + SEEN_BY[db.lastAnsweredFrom] : '') + '.';
        const servers = (Array.isArray(live.servers) ? live.servers : []).filter(isObj);
        const names = (isObj(local) && Array.isArray(local.unavailable) ? local.unavailable : []).map((item) => (isObj(item) ? word(item.name) : '')).filter(Boolean);
        // once the panel could not be updated for a while, no line about now is taken as now
        const mark = (line) => (old && !line.includes('may not be how it is now') ? line + ' This may not be how it is now.' : line);
        const now = (servers.length ? servers.map((s) => serverLine(s, live, passed)) : ['The server readings could not be read.'])
            .concat([pathLine(live.path, since), kioskLine(live.kiosk, since)]).map(mark);
        // until the overview is read again, what the admin server read without the database stays, with its age
        if (mode === 'back' || mode === 'partial') {
            const read = isObj(local) ? ['Read ' + ago(passed) + ' from the admin server\'s own files and checks, not from the database.'] : [];
            return { title: w.title, lead: mode === 'partial' ? notRead : ['The database answers again. This panel stays until the database has answered 2 checks in a row and the page has read the Maintenance overview again.'], old,
                parts: [{ key: 'now', head: 'What the servers showed', lines: read.concat(now) }, savedPart(isObj(local) ? local.preserved : undefined, when, at)], changes: [] };
        }
        const changes = CHANGES.slice();
        if (w.first) changes[0] = w.first;
        changes.splice(changes.indexOf(IN_FILES) + 1, 0, ...auditLines(isObj(local) ? local.audit : undefined, since, mark));
        return {
            title: (silent && w.was) || w.title,
            lead: (mode === 'mixed' ? [(silent ? 'The database came and went' : 'The database comes and goes') + ': some of its last checks answered and some did not.'] : []).concat([last], db.answers === false ? [seen] : []),
            old,
            parts: [
                ...(mode === 'mixed' || db.answers !== false ? [] : [stepPart(db, old)].filter(Boolean)),
                { key: 'now', head: silent ? 'What the servers showed' : 'What the servers show now', lines: now },
                savedPart(isObj(local) ? local.preserved : undefined, when, at),
                { key: 'unread', head: silent ? 'Could not be read then' : w.unread, list: names.length ? names : [w.none] }
            ],
            changes: silent ? [] : changes // they say what can be done now
        };
    }

    // The panel as HTML. Every text goes through esc, the page's own escape helper; with no helper nothing is written
    function html(panel, esc) {
        if (!panel || typeof esc !== 'function') return '';
        const p = (text, cls) => '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(text) + '</p>';
        // the next step looks like the one of an incident (maintenanceGuide.js)
        const step = (x) => '<div class="mt-go mt-local-do">' + p(x.head, 'mt-go-k') + p(x.title, 'mt-go-q') + p(x.how, 'mt-go-why') + (x.dont ? p(x.dont, 'mt-go-dont') : '') + p(x.tell, 'mt-go-tell') + x.soft.map((t) => p(t, 'mt-soft')).join('') + '</div>';
        const part = (x) => x.key === 'step' ? step(x) : '<div class="mt-sec mt-local-part"><h4>' + esc(x.head) + '</h4>' + (x.lines || []).map((t) => p(t)).join('') +
            (x.list && x.list.length ? '<ul class="mt-local-list">' + x.list.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '') +
            (x.items && x.items.length ? '<ul class="mt-local-items">' + x.items.map((item) => '<li><strong>' + esc(item.head) + '</strong>' + item.lines.map((t) => '<span>' + esc(t) + '</span>').join('') + '</li>').join('') + '</ul>' : '') +
            (x.soft || []).map((t) => p(t, 'mt-soft')).join('') + '</div>';
        const changes = Array.isArray(panel.changes) && panel.changes.length ? '<div class="mt-sec mt-local-part"><h4>' + esc('Changes') + '</h4>' + panel.changes.map((t) => p(t)).join('') + '</div>' : '';
        return '<div class="mt-local-top"><h3>' + esc(panel.title) + '</h3>' + panel.lead.map((t) => p(t)).join('') + (panel.old ? p(panel.old, 'mt-soft') : '') + '</div>' +
            panel.parts.map(part).join('') + changes;
    }

    return { hint, shows, due, againMs, vote, judge, soon, unread, band, silence, tone, toneSteps, saved, view, html, span, waits,
        ASK_EVERY_MS, ASK_CALM_MS, SLOW_OVERVIEW_MS, OLD_AFTER_MS, VOTES_KEPT, VOTES_FOR_MS, TITLE };
})();
// <Jun Kai end>
