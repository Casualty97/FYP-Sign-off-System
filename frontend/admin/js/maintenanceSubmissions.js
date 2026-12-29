// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Maintenance and Diagnostics: the Recent feedback card and the journey sheet. The card lists the feedback submissions
// of the past 7 days as the server timed them (GET /api/admin/twin/traces), newest first. A live stream
// (GET /api/admin/twin/events) tells the page when one arrives or changes, so a new feedback shows within about a second.
// A click on a row opens the journey of that submission: the answer first (signOffWords.js), then the lines about its email
// and its leaf, and folded under them each step on the server with its real time. Every time comes from the server clock.

const RF_LIMIT = 20;
const RF_ROWS = 3;               // rows of the card before "See all"
const RF_NOW_MS = 30000;         // an open journey asks this often where its leaf is and what became of its email
const RF_SOON = ['wall-soon', 'landing', 'room-soon', 'on-its-way', 'not-yet']; // the answers to that which change by themselves in a moment
const RF_LATE_WALL_MS = 3600000; // a wall that was off loads the leaf when it comes on again, hours or weeks later: then the day is told
const RF_SLOW_POLL_MS = 30000;   // while the live stream is open, a fetch now and then still catches a missed message
const RF_POLL_MS = 5000;         // without the stream, or while a journey is open (the walls' last load has no message)
const RF_PAST_MS = 300000;       // the part "What happened after" is read again this often, which is how often a check is saved
const RF_OLD_MS = 120000;        // an answer that is older than this is not "now" any more
// the four steps on the server, in order: key, field, name, what happened in that step
const RF_STAGES = [
    ['line', 'line_ms', 'Line of saves', 'Waited for the saves ahead of it'],
    ['gate', 'gate_ms', 'Save gate', 'Waited while the archive clean up had its turn'],
    ['save', 'save_ms', 'Save', 'Checked the daily limit and wrote it to the database'],
    ['reply', 'reply_ms', 'Reply', "Sent the answer back to the visitor's screen"]
];

const rf = {
    traces: new Map(), order: [], walls: {}, display: '', at: 0, atLocal: 0, seen: new Map(), fresh: [], loaded: false, failed: false,
    stageSeen: new Map(), stagePlays: [],
    all: false, busy: false, again: false, lastFetch: 0, stream: null, streamFailedAt: 0,
    openId: null, openTrace: null, replay: null, closeTimer: 0, leaving: false, downOut: false, html: new WeakMap(), bound: false,
    find: null, // "Find a sign off" while its list is in the sheet, also under a journey that was opened from it (maintenanceFind.js)
    asked: null, look: null, way: '', // the open journey: the question to the server, when its own answer was read, and how it was opened
    steps: false, // the four steps of the open journey are unfolded
    play: null, // the row whose moment the playback opens at once the sheet has closed (rfPlayButton)
    past: null, // what was saved around the open journey: { data, done, again, folds, asked, read, kept } (rfPast). asked: the newest question, read: the one of data, kept: its two parts
    mails: new Map(), // feedback number: the email that was sent again from this page, { state: 'sending' | 'took' | 'not', text }
    tree: null, // the line about the newest leaves
    from: null, cameAt: 0, // the sign off that the open fault panel was opened from, { id of the incident, key } (rfCameFrom), and when a sheet was opened or a file over it was closed
    key: null, over: null, place: null, // the link of the open journey, the incident whose file lies over it, { part, id }, and where to go back to in it (rfPutBack)
    now: null, // where its leaf is and what became of its email: { read, at, leaf, email }, and failed when the newest reading did not work. last: the last one that had them
    usual: new Map() // trace id: the usual times before it, { state: 'loading' | 'ok' | 'failed', data }
};

// a time in whole ms, or null when it was not recorded
const rfMs = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
};

// "420 ms", "1.4 s", "12 s", "2 min 5 s"
function rfDur(ms) {
    if (ms < 1000) return ms + ' ms';
    if (ms < 9950) return (ms / 1000).toFixed(1) + ' s';
    const s = Math.round(ms / 1000);
    return s < 60 ? s + ' s' : Math.floor(s / 60).toLocaleString('en-SG') + ' min ' + (s % 60) + ' s';
}
// "9.0 s" and "10:02 am" stay on one line
const rfKeep = (text) => text.replace(/(\d) (?=(?:ms|s|min|am|pm)\b)/g, '$1\u00a0');

// how long ago, also when the clock of this PC was put back since then
const rfSince = (ms) => Math.abs(Date.now() - ms);

// the time on the server from arrival to the answer, only when all four steps were recorded
function rfTotal(t) {
    const parts = RF_STAGES.map(([, field]) => rfMs(t[field]));
    return parts.includes(null) ? null : parts.reduce((a, b) => a + b, 0);
}

// the server's clock now, from the time it sent with the last list
const rfNow = () => (rf.at ? rf.at + (Date.now() - rf.atLocal) : Date.now());

// whether the feedback is saved: 'saved', 'not-saved' or 'unknown'. The same rule as the server's (backend/features/trace/
// saveState.js): the feedback id is only recorded once the database has confirmed the save, so it decides
function rfSaveState(t) {
    const none = (v) => v === null || v === undefined;
    if (!none(t.feedback_id) || t.outcome === 'saved' || t.outcome === 'saved_late') return 'saved';
    if (t.outcome === 'error' || t.outcome === 'daily_limit') return 'not-saved';
    if (t.outcome === 'client_gone' && !none(t.save_ms)) return 'not-saved';
    return 'unknown';
}

// how a submission ended: the dot, the pill of the journey and the short line of the card. saved is null when nobody saw
// how the save ended: the visitor's screen left while it was still going on, or the database did not confirm it
function rfOutcome(t) {
    const state = rfSaveState(t);
    const w2 = rfMs(t.wall2d_ms) !== null, w3 = rfMs(t.wall3d_ms) !== null;
    const walls = w2 && w3 ? 'both walls loaded it' : w2 ? 'the 2D wall loaded it' : w3 ? 'the 3D wall loaded it' : '';
    if (t.outcome === 'saved') return { kind: 'ok', pill: 'Saved', s: '', saved: true, short: walls ? 'Saved, ' + walls : 'Saved' };
    if (t.outcome === 'daily_limit' && state !== 'saved') return { kind: 'person', pill: 'Daily limit', s: 'person', saved: false, short: "Not saved because this email reached the daily limit" };
    if (t.outcome === 'error') {
        return state === 'saved'
            ? { kind: 'person', pill: 'Saved, then error', s: 'person', saved: true, short: soSecondTry(t) ? 'Saved, after a first answer that was an error' : 'Saved, but the server answered with an error' }
            : { kind: 'bad', pill: 'Error', s: 'open', saved: false, short: 'Not saved because the server hit an error' };
    }
    if (t.outcome === 'save_unknown' && state !== 'saved') return { kind: 'person', pill: 'Not known', s: 'person', saved: null, short: 'The database did not confirm the save' };
    // the save ended over a minute after the visitor's screen left, when the recorder had stopped waiting for it
    if (t.outcome === 'saved_late') return { kind: 'person', pill: 'Saved late', s: 'person', saved: true, short: "Saved late, over a minute after the visitor's screen left" };
    if (t.outcome === 'client_gone') {
        if (state === 'saved') return { kind: 'ok', pill: 'Saved', s: '', saved: true, short: "Saved, but the visitor's screen left first" };
        return state === 'not-saved'
            ? { kind: 'person', pill: 'Not saved', s: 'person', saved: false, short: "Not saved, and the visitor's screen left first" }
            : { kind: 'person', pill: 'Left early', s: 'person', saved: null, short: "The visitor's screen left before the save finished" };
    }
    if (state === 'saved') return { kind: 'ok', pill: 'Saved', s: '', saved: true, short: 'Saved, but how it was answered was not recorded' };
    return { kind: 'person', pill: 'Not known', s: 'person', saved: null, short: 'How it ended was not recorded' };
}

// writes only when the HTML changed, and keeps the focused row or button and the scroll place
function rfSet(el, html) {
    if (!el || rf.html.get(el) === html) return false;
    const active = document.activeElement;
    let held = null;
    if (active && el.contains(active) && active.dataset) {
        if (active.dataset.trace) held = '[data-trace="' + CSS.escape(active.dataset.trace) + '"]';
        else if (active.dataset.rf) held = '[data-rf="' + CSS.escape(active.dataset.rf) + '"]';
    }
    const top = el.scrollTop;
    rf.html.set(el, html);
    el.innerHTML = html;
    el.scrollTop = top;
    if (held) {
        const again = el.querySelector(held);
        if (again) again.focus({ preventScroll: true });
    }
    return true;
}

// one fetch at a time: a message that comes during a fetch asks for one more after it
async function rfLoad() {
    if (rf.busy) { rf.again = true; return; }
    rf.busy = true;
    rf.lastFetch = Date.now();
    try {
        rfTake(await incidentsFetch('/api/admin/twin/traces?limit=' + RF_LIMIT));
        rf.failed = false;
    } catch (err) {
        // a 401 means the session ended, and the admin page signs out by itself
        if (err.status !== 401) rf.failed = true;
    }
    rf.busy = false;
    rfPaint();
    rfFollow();
    if (rf.again) {
        rf.again = false;
        rfLoad();
    }
}

function rfTake(data) {
    const list = Array.isArray(data.traces) ? data.traces : [];
    const traces = new Map();
    list.forEach((t) => { if (t && t.id !== null && t.id !== undefined) traces.set(String(t.id), t); });
    // the open journey has left the list: it stays with the time of its last reading
    if (rf.openId && !rf.look && !traces.has(rf.openId)) rf.look = { at: rf.at };
    rf.traces = traces;
    rf.order = Array.from(traces.keys());
    rf.walls = data.walls && typeof data.walls === 'object' ? data.walls : {};
    rf.display = data.display === '2d' || data.display === '3d' ? data.display : '';
    rf.tree = data.tree || '';
    const at = miMs(data.at);
    if (at !== null) {
        rf.at = at;
        rf.atLocal = Date.now();
    }
    // a row slides in only when it arrived while the page was watching, never on the first load
    rf.fresh = rf.loaded ? rf.order.filter((id) => !rf.seen.has(id)) : [];
    rf.order.forEach((id) => rf.seen.set(id, traces.get(id).received_at));
    // the email and the wall times are added to a row after it was written: each one that came since the last list is
    // drawn once in the live twin. This is noted on every list, even when the twin cannot draw, so nothing piles up
    const st = maintenanceTwinPlan.stages(rf.loaded ? rf.stageSeen : null, rf.order.map((id) => rfDotItem(traces.get(id))));
    rf.stageSeen = st.seen;
    rf.stagePlays = st.plays;
    rf.loaded = true;
    if (rf.openId && traces.has(rf.openId)) rf.openTrace = traces.get(rf.openId);
}

function rfRow(t) {
    const end = rfOutcome(t), total = rfTotal(t), o = end.kind === 'ok' && t.email_state === 'failed' ? { kind: 'person', short: end.pill + ', but the first email failed' } : end;
    return '<button type="button" class="rf-row" data-kind="' + o.kind + '" data-trace="' + miEsc(t.id) + '" aria-haspopup="dialog" title="Open the journey of this feedback">'
        + '<i></i><time>' + miEsc(miClock(t.received_at)) + '</time><b>' + miEsc(o.short) + '</b>'
        + '<span>' + (total !== null ? miEsc(rfDur(total)) : '') + '</span></button>';
}

// the new feedback as plain data for the live twin's dots (maintenanceTwinPlan.signoffs picks and times them): the
// server that took it, when it arrived, the line, the gate, the save and the reply with their real times, how it
// ended, and the email and the walls when they were recorded. A step is marked slow only when its usual times are
// already loaded (the journey of that feedback was opened), so a live dot never waits for them
function rfDotItems(ids) {
    return ids.map((id) => rf.traces.get(id)).filter(Boolean).map(rfDotItem);
}

// at: when each part had ended, null when that was not recorded, so that a past moment leaves out what came after it
// (maintenanceTwinPlan.past). The email starts after the answer, or after the save when nobody
// got one. When the visitor did not get the answer "saved", it can have gone out with a second tap, and when that came is not recorded
function rfDotItem(t) {
    const o = rfOutcome(t), total = rfTotal(t), id = String(t.id), savedAt = miMs(t.committed_at), left = rfLeft(t);
    const after = (at, ms) => (at === null || ms === null ? null : at + ms);
    const slow = (key, ms) => { const j = rfUsual(id, t, key, ms); return !!j && j.state === 'slow'; };
    const timed = (text, ms) => (ms === null ? text : text + ' · ' + rfDur(ms));
    const emailMs = rfMs(t.email_ms);
    let at = miMs(t.received_at);
    const stages = RF_STAGES.map(([key, field, name]) => {
        const ms = rfMs(t[field]);
        at = after(at, ms);
        return { ms, at, text: timed(name, ms), slow: slow(key, ms) };
    });
    const from = t.outcome !== 'saved' ? null : at === null ? savedAt : at;
    const email = t.email_state === 'sent' ? { state: 'sent', text: timed('Email sent', emailMs), slow: slow('email', emailMs) }
        : t.email_state === 'failed' ? { state: 'failed', text: timed('Email failed', emailMs) } : { state: '', due: t.email_state === 'queued' };
    const walls = ['2d', '3d'].map((kind) => {
        const ms = rfMs(t['wall' + kind + '_ms']);
        // 0: the wall had it before the server knew that the save went through, so there is no time after the save
        return ms === null ? null : { kind, text: timed(kind.toUpperCase() + ' wall loaded it', ms === 0 || ms > RF_LATE_WALL_MS ? null : ms), slow: slow('wall' + kind, ms), at: after(savedAt, ms) };
    }).filter(Boolean);
    return {
        id, server: t.server, receivedAt: miMs(t.received_at), stages, savedAt, left,
        // without an answer the save decides, and it is known when that ended
        end: { kind: o.kind, saved: o.saved, text: o.saved === true && total !== null ? o.pill + ' · ' + rfDur(total) : o.pill, at: at !== null || !left ? at : o.saved ? savedAt : o.saved === false ? stages[2].at : null },
        email: { ...email, from, at: after(from, emailMs) }, walls
    };
}

function rfPaint() {
    rfPaintLive();
    // the live twin's tree wall follows the wall screens that came with the list
    if (typeof mtTwinRepaint === 'function') mtTwinRepaint();
    const list = document.getElementById('mt-sign-list');
    if (!list) return;
    let html;
    if (!rf.loaded) {
        html = rf.failed ? '<p class="mt-soft">The recent feedback could not be loaded. It tries again by itself.</p>'
            : '<p class="mt-soft">Loading the recent feedback…</p>';
    } else if (!rf.order.length) {
        html = '<p class="mt-soft">No feedback in the past 7 days yet.</p>';
    } else {
        html = (rf.all ? rf.order : rf.order.slice(0, RF_ROWS)).map((id) => rfRow(rf.traces.get(id))).join('');
    }
    const all = document.getElementById('mt-sign-all');
    if (all) all.hidden = rf.all || rf.order.length <= RF_ROWS;
    rfSet(list, html);
    const tree = document.getElementById('mt-sign-tree');
    if (tree) { tree.hidden = !rf.tree || rf.failed; tree.textContent = tree.hidden ? '' : rfKeep(rf.tree); }
    rf.fresh.forEach((id) => {
        const row = list.querySelector('[data-trace="' + CSS.escape(id) + '"]');
        if (row) row.classList.add('is-new');
    });
    // each new feedback also runs as a dot in the live twin, and a click on its chip opens the same journey
    if (rf.fresh.length && typeof mtTwinSignoffs === 'function') mtTwinSignoffs(rfDotItems(rf.fresh));
    rf.fresh = [];
    if (rf.stagePlays.length && typeof mtTwinStages === 'function') mtTwinStages(rf.stagePlays);
    rf.stagePlays = [];
    rfPaintSheet();
}

// "See all": the rest of the rows, and the keyboard goes on from the list, because the button leaves
function rfAll() {
    const list = document.getElementById('mt-sign-list');
    rf.all = true;
    rfPaint();
    if (list) { list.tabIndex = -1; list.focus({ preventScroll: true }); }
}

function rfPaintLive() {
    const live = document.getElementById('mt-sign-live');
    if (!live) return;
    const open = !!rf.stream && rf.stream.readyState === EventSource.OPEN;
    live.classList.toggle('is-on', open && !rf.failed);
    rfSet(live, rf.failed ? 'Trying again' : open ? '<i></i>Live' : '');
}

// the journey of one submission

// numbers start over when a table is emptied: then the same number names a sign off that came at another time
const rfSame = (a, b) => miMs(a.received_at) === miMs(b.received_at);

// past: the row of a dot in the playback. A row that is not in the list is read from the server (maintenanceSignOff.js)
function rfOpen(id, past) {
    const card = rf.traces.get(id), t = card && past && !rfSame(card, past) ? null : card, how = past ? 'past' : 'row', link = rfLink(t || past || { id, received_at: rf.seen.get(id) });
    if (!t) { rfAsk(link, how, past); return; }
    rf.asked = null;
    rfShow(id, t, how, link);
    rfAsk(link, 'quiet');
}

const rfAloud = (text, more) => { const say = document.getElementById('mt-journey-say'); if (say) say.textContent = more && say.textContent ? say.textContent + ' ' + text : text; }; // more: what it said before stays

// every way into the sheet. Its right margin stays as wide as the left one, with a scrollbar and without one (--rf-bar)
function rfUnveil(dialog) {
    const inner = document.getElementById('mt-journey-in');
    dialog.showModal();
    inner.style.setProperty('--rf-bar', inner.offsetWidth - inner.clientWidth + 'px');
}

// opens the sheet, with t null while the row is still being read. The address holds the link of the open journey
function rfShow(id, t, how, link) {
    const dialog = document.getElementById('mt-journey');
    if (!dialog) return;
    clearTimeout(rf.closeTimer);
    dialog.classList.remove('is-closing');
    rf.openId = id;
    rf.key = link;
    rf.place = null;
    rf.openTrace = t;
    rf.look = null;
    rf.now = null;
    rf.way = how;
    rf.leaving = false;
    rf.replay = rf.play = null;
    rf.steps = false;
    rf.past = null;
    rfAloud(''); // it was about the sign off before this one
    if (t) rfLoadUsual(id, t);
    rfPaintSheet();
    if (!dialog.open) rfUnveil(dialog);
    if (how !== 'link') rfAddress(null, 'signoff=' + link);
}

// the usual time of each step, from the submissions in the 30 days before this one. Fetched once per submission: the
// past does not change, apart from old rows leaving the 30 days
async function rfLoadUsual(id, t) {
    const had = rf.usual.get(id);
    if (had && had.state !== 'failed') return;
    rf.usual.set(id, { state: 'loading' });
    let next;
    try {
        const before = t.received_at ? '?before=' + encodeURIComponent(t.received_at) : '';
        next = { state: 'ok', data: await incidentsFetch('/api/admin/twin/usual' + before) };
    } catch {
        next = { state: 'failed' };
    }
    rf.usual.set(id, next);
    if (rf.openId === id) rfPaintSheet();
}

// which steps of this submission can be compared with the usual time: the same rule as the server's (usualTimes.js)
function rfJudged(key, t) {
    if (key === 'save') return t.outcome === 'saved' || t.outcome === 'saved_late' || (t.outcome === 'client_gone' && t.feedback_id !== null && t.feedback_id !== undefined);
    if (key === 'reply') return t.outcome === 'saved';
    if (key === 'email') return t.email_state === 'sent';
    return true;
}

// this step against its usual time, or null when there is nothing to say (still loading, not judged, no time)
function rfUsual(id, t, key, ms) {
    const u = rf.usual.get(id);
    if (!u || u.state !== 'ok' || !rfJudged(key, t) || ms === null) return null;
    const steps = u.data && u.data.steps ? u.data.steps : {};
    const min = Number.isFinite(u.data.min) ? u.data.min : 20;
    return maintenanceTwinPlan.usual(ms, steps[key], min);
}

// "Usually 12 ms, and 9 in 10 took 30 ms or less." with how much longer this one took when it was slower than usual
function rfUsualText(j) {
    if (!j || (j.state !== 'usual' && j.state !== 'slow')) return '';
    return 'Usually ' + rfDur(j.median) + ', and 9 in 10 took ' + rfDur(j.p90) + ' or less.'
        + (j.state === 'slow' ? ' This one took ' + rfDur(j.diff) + ' longer than usual.' : '');
}

function rfClose() {
    const dialog = document.getElementById('mt-journey');
    if (!dialog || !dialog.open) return;
    if (rf.over) { rfOverClose(); return; } // the incident file over it goes first
    if (rf.find && rf.openId && !rf.replay && !rf.play) { rfFindBack(); return; }
    clearTimeout(rf.closeTimer);
    const end = () => { dialog.close(); rfClosed(); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { end(); return; }
    dialog.classList.add('is-closing');
    rf.closeTimer = setTimeout(() => { if (dialog.open) end(); }, 150);
}

// the admin left the page or signed out: close at once, and leave the focus where it is
function rfLeave() {
    const dialog = document.getElementById('mt-journey');
    if (!dialog || !dialog.open) return;
    rf.leaving = true;
    rfOverDrop();
    dialog.close();
    if (typeof uiDropQuestions === 'function') uiDropQuestions(); // a question about it goes with it
}

// The browser sends its close event only with the next picture it draws, and by then another journey can be open: that
// one stays. rfClose() does not wait for the event, which counts after rfLeave() and when Escape was pressed twice
function rfClosed() {
    const dialog = document.getElementById('mt-journey');
    if ((!rf.openId && !rf.find) || dialog.open) return;
    clearTimeout(rf.closeTimer);
    rfOverDrop();
    dialog.classList.remove('is-closing', 'is-still');
    const id = rf.openId, find = rf.find;
    rf.openId = null;
    rf.openTrace = null;
    rf.asked = null;
    rf.find = null;
    if (find) clearTimeout(find.timer);
    const { replay, play } = rf;
    rf.replay = rf.play = null;
    // "Show in the live twin" closed it: the playback has the page now. false: that moment is not kept any more
    const plays = !!play && !rf.leaving && mtPlaySignOff(play, signOffPast.momentOf(play).at);
    // "Replay in the twin" closed the sheet: the page goes to the Live twin instead of back to the row
    if (replay && !rf.leaving && typeof mtTwinReplay === 'function') {
        mtTwinReplay(rfDotItem(replay), 'Replay · ' + miClock(replay.received_at));
    } else if (!plays && !rf.leaving && find) find.opener.focus();
    else if (!plays && !rf.leaving && id && rf.way !== 'link') {
        const row = document.querySelector(rf.way === 'past' ? '#maintenance-page .mt-play-range' : '#mt-sign-list [data-trace="' + CSS.escape(id) + '"]');
        if (row) row.focus();
    }
    // a link that was followed from another page goes back there (navigation.js)
    if (!rf.leaving && !replay && !plays && history.state && history.state.signOffAway) history.back();
    else if (!rf.leaving) rfAddress(null, 'maintenance');
    rf.leaving = false;
}

// The two buttons that close the sheet and go on in the twin (rfClosed). The sheet fades out first, and only the first press counts
function rfPlay(what) {
    if (rf.replay || rf.play) return;
    rf[what] = rf.openTrace;
    rfClose();
}

// the button under the four steps, shown while the Live twin can still open in this browser
function rfReplayButton() {
    if (typeof mtTwinCanReplay !== 'function' || !mtTwinCanReplay()) return '';
    return '<div class="rf-replay"><button type="button" class="mt-btn" data-rf="replay">Replay in the twin</button>'
        + '<span>Runs this feedback again as a dot in the Live twin, with the real time of each step.</span></div>';
}

// the row of the open journey. A late save is written as a new row, and the one that said that the visitor had left is
// deleted, so the journey goes on with the new one
function rfOpenRow() {
    const was = rf.openTrace;
    if (was && !rf.traces.has(rf.openId)) {
        const late = Array.from(rf.traces.values()).find((t) => t.outcome === 'saved_late' && t.server === was.server && t.received_at === was.received_at);
        if (late) rf.openId = String(late.id);
    }
    const now = rf.traces.get(rf.openId);
    return now && (!was || rfSame(now, was)) ? now : was;
}

// repainted in place while open, from the newest list, or from the last copy once the row has left the list
function rfPaintSheet() {
    const inner = document.getElementById('mt-journey-in');
    if (inner && rf.find && !rf.openId) { rfPaintFind(); return; }
    if (!inner || !rf.openId) return;
    if (rf.asked && !rf.asked.quiet) { rfSet(inner, rfAskSheet(rf.asked)); return; }
    const t = rfOpenRow();
    if (!t) return;
    rf.openTrace = t;
    if (rf.look && rf.look.at <= rf.at && rf.traces.has(rf.openId)) rf.look = null;
    rfSet(inner, rfKeep(rfSheet(t) + rfPast(t)));
    rfAskPast(t);
    if (rf.place) rfPutBack();
}

function rfSheet(t) {
    const o = rfOutcome(t), total = rfTotal(t), { leaf, failed, at, last, page } = rf.now || {}, mail = rfMail(t), overview = typeof mt === 'undefined' ? null : mt.overview;
    const says = answerOf(t, { leaf, email: mail.email, failed, now: rfNow(), wallFault: overview && overview.wall && overview.wall.incidentId, noSignOffs: !!overview && (overview.state === 'down' || maintenanceVerdict.signOffs(overview, Date.now()).warns), systemAdmin: sessionStorage.getItem('userRole') === 'system_admin' });
    const button = (act, cls, own = 'go') => (act.to === 'resend' ? rfMailButton(cls, act.label, mail)
        : '<button type="button" class="' + cls + '" data-rf="' + own + '" data-to="' + act.to + '"' + (act.id ? ' data-id="' + miEsc(act.id) + '"' : '') + '>' + miEsc(act.label) + '</button>');
    const act = says.act && button(says.act, 'mt-btn is-main');
    // something else can come before the email, for example the question to the visitor: then the line of the email has the link
    const link = mail.email && mail.email.again && !(says.act && says.act.to === 'resend') ? rfMailButton('ui-link', soSendName(mail.email), mail) : '';
    const help = says.leaf || '', leafDo = typeof help === 'string' ? help : help.why || '';
    const next = mail.email && mail.email.next, first = next && (says.todo || (says.act && says.act.why)) !== next ? next : ''; // what to do before it is sent again stands beside the link, when the step above is about something else
    const took = leaf && leaf.took;
    const slow = slowSay(t, rf.usual.get(rf.openId)), read = !!leaf || !!mail.email;
    // what stands above the folds is true now, so the line of the date says when it was read, with the day when it is another one than
    // the day of the sign off. A journey that was deleted before it was read has no time
    const stamp = (ms) => (new Date(ms).toDateString() === new Date(t.received_at).toDateString() ? 'at ' : new Date(ms).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' }) + ', ') + maintenanceVerdict.when(ms, ms);
    const now = read ? (at ? ', read ' + stamp(at) : '') : last ? ', last read ' + stamp(last) : failed === 'gone' ? '' : ', not read yet';
    // the number leads to this visitor on the page that has the record. Only a System Admin may open the archive
    const number = o.saved && t.feedback_id ? 'Feedback ' + miEsc(t.feedback_id) : '', opens = page === 'Feedback' || (page === 'Archived Feedback' && sessionStorage.getItem('userRole') === 'system_admin');
    const meta = '<span>' + miEsc(miStamp(t.received_at)) + '</span>' + (number ? '<span>' + (opens ? '<a class="ui-link" data-rf="record" href="' + rfRecordLink(page, Number(t.feedback_id)) + '" title="Open this visitor on the ' + page + ' page">' + number + '</a>' : number) + '</span>' : '') + '<span class="rf-now"><b>True now</b>' + now + '</span>';
    return rfHead(says.title, meta) + (slow ? '<div class="mt-file-meta">' + miEsc(slow) + '</div>' : '') + (act || says.todo ? '<div class="rf-do">' + (act || '') + (says.todo || says.act.why ? '<p>' + miEsc(says.todo || says.act.why) + '</p>' : '') + '</div>' : '')
        + '<ul class="mt-log is-steps rf-next">'
        + rfItem(rfNowItem('Email', mail.email, 'is-bad', mail.email && mail.email.key === 'sent' ? rfUsual(rf.openId, t, 'email', rfMs(t.email_ms)) : null, mail.text, first), link)
        + rfItem(rfNowItem('Leaf', leaf, 'is-wait', took ? rfUsual(rf.openId, t, 'wall' + took.kind, took.ms) : null, '', leafDo), help.label ? button(help, 'ui-link', 'go-leaf') : '') + '</ul>'
        + (rf.failed && rfYoung(t) ? '<p class="rf-foot">Last read at ' + miClock(new Date((rf.look || rf).at).toISOString()) + ', newer readings could not be read.</p>' : '')
        + '<details class="rf-steps"' + (rf.steps ? ' open' : '') + '><summary data-rf="steps">How long each step took' + (total !== null ? ': ' + rfDur(total) + ' in all' : '') + '</summary>'
        + rfServer(t, total) + '<ul class="mt-log is-steps rf-next">' + rfNext(t, o) + '</ul>'
        + "<p class=\"rf-foot\">Every time here is measured by the server, so the time on the network to and from the visitor's screen is not included."
        + ' "The wall" is any open page with the tree of this year at the address of the kiosk server. What its screen shows is not recorded.</p></details>' + rfReplayButton();
}

// The record of a sign off on the page that has it. A link, so it is a step of its own and Back leads to the sheet again
const rfRecordLink = (page, id) => '#' + (page === 'Archived Feedback' ? 'archive' : 'feedback') + '=' + id;

// what the page knows about an email belongs to one sign off. Its number can be given again after the table was emptied
const rfMailKey = (t) => t.feedback_id + ' ' + miMs(t.received_at);

// the line of the email, with what this page knows and the server's line does not say yet: an email that was sent again
function rfMail(t) {
    const { email: read } = rf.now || {}, mail = rf.mails.get(rfMailKey(t)), email = read && mail && mail.pressed ? { ...read, tried: read.tried || true } : read;
    // what the server says by now comes first: it went out, or the failed try is written down. Why nothing was sent stays, also
    // when it cannot be sent again now
    const tried = read && (read.tried || null), written = !!mail && mail.had !== undefined && tried !== mail.had;
    // the record of a failed try does not say why it failed. So the reason stays here, until there is another try after it
    if (written && mail.own === undefined) Object.assign(mail, { own: tried, text: '' });
    if (!mail || !email || email.ok || (written && mail.own !== tried)) return { email };
    if (mail.state === 'took') return { email: { key: 'later', ok: true, text: mail.text } };
    // the reason of the newest try also decides what comes before the next one. But once the visitor can have an email, that stays first
    const told = written && mail.said ? { ...email, text: email.text + ' ' + mail.said } : email;
    if (!mail.why || !email.again || (email.key === 'unsure' && mail.why !== 'unsure')) return { ...mail, email: told };
    return { ...mail, email: { ...told, why: mail.why, next: mail.next, ...(mail.why === 'unsure' ? { key: 'unsure', ok: null } : {}) } };
}

const rfMailButton = (cls, label, mail) => '<button type="button" class="' + cls + '" data-rf="resend"' + (mail.state === 'sending' ? ' aria-disabled="true">Sending…' : '>' + miEsc(label)) + '</button>';

// the row with the close button stays at the top while the rest of the sheet scrolls
const rfHead = (title, meta, kicker = 'Feedback journey', close = 'Close the feedback journey') => '<div class="mt-file-head rf-top">'
    + (rf.find && rf.openId ? '<span class="mt-soft"><button type="button" class="ui-link" data-rf="back">Back to the list</button></span>' : '<span class="mt-file-kicker">' + kicker + '</span>')
    + '<button type="button" class="mt-x" data-rf="close" aria-label="' + close + '">' + uiIcon('close', 14) + '</button>'
    + '</div><div class="mt-file-head"><h3 id="mt-journey-title">' + miEsc(title) + '</h3><div class="mt-file-meta">' + meta + '</div></div>';

// folded: the four steps on one time line, each bar starting where the step before it ended
function rfServer(t, total) {
    // when the visitor's screen left first, the server could not send the answer, so it has no reply time
    const gone = rfLeft(t), failed = t.outcome === 'error' || t.outcome === 'save_unknown', state = rfSaveState(t);
    const steps = RF_STAGES.map(([key, field, name, hint]) => ({
        key, name, ms: rfMs(t[field]), none: key === 'reply' && gone ? 'not sent' : 'not recorded',
        hint: key === 'save' && t.outcome === 'daily_limit' ? 'Checked the daily limit, which was already reached'
            : key === 'save' && t.outcome === 'save_unknown' ? 'The database did not confirm the save'
            : key === 'save' && state === 'not-saved' ? 'Ended without a save'
            : key === 'save' && state === 'unknown' ? 'How it ended was not recorded'
            : key === 'reply' && gone ? "The connection to the visitor's screen ended before the answer had gone out"
            : key === 'reply' && failed ? "Sent an error back to the visitor's screen" : hint
    }));
    const sum = steps.reduce((n, s) => n + (s.ms || 0), 0);
    const timed = steps.filter((s) => s.ms !== null);
    // the longest step is only a fact about this submission: a step can be the longest and still quite usual
    const longest = timed.length > 1 && sum > 0 ? timed.reduce((a, b) => (b.ms > a.ms ? b : a)) : null;
    steps.forEach((s) => { s.usual = rfUsual(rf.openId, t, s.key, s.ms); });
    let at = 0;
    const rows = steps.map((s) => {
        let bar = '';
        if (s.ms !== null) {
            const left = sum ? (at / sum) * 100 : 0, width = sum ? (s.ms / sum) * 100 : 0;
            bar = '<u style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%"></u>';
            at += s.ms;
        }
        const slow = s.usual && s.usual.state === 'slow';
        const usual = rfUsualText(s.usual);
        return '<li data-k="' + s.key + '"' + (slow ? ' data-usual="slow"' : '') + '>'
            + '<span class="rf-fall-name">' + miEsc(s.name) + (s === longest ? '<em>longest</em>' : '')
            + (slow ? '<em class="rf-slow">slower than usual</em>' : '') + '<small>' + miEsc(s.hint + (slow && s.key === 'gate' ? '. The gate also writes its own row, so a slow database makes the gate slow too' : '')) + '</small>'
            + (usual ? '<small class="rf-usual">' + miEsc(usual) + '</small>' : '') + '</span>'
            + '<span class="rf-fall-track">' + bar + '</span>'
            + (s.ms !== null ? '<b>' + miEsc(rfDur(s.ms)) + '</b>' : '<b class="is-none">' + miEsc(s.none) + '</b>') + '</li>';
    }).join('');
    const lines = [];
    if (t.server === 'kiosk' || t.server === 'main') lines.push('<p>It came in through the ' + (t.server === 'kiosk' ? 'kiosk' : 'admin') + ' server.</p>');
    if (total !== null && !gone) lines.push('<p>The server sent ' + (failed ? 'an error' : 'the answer') + " back to the visitor's screen " + miEsc(rfDur(total)) + ' after the feedback arrived.</p>');
    const behind = rfMs(t.waited_behind);
    if (behind !== null) {
        lines.push('<p class="mt-soft">' + (behind === 0 ? 'No other save was ahead of it in the line.'
            : behind === 1 ? '1 other form had its turn while it waited.' : behind.toLocaleString('en-SG') + ' other forms had their turn while it waited.') + '</p>');
    }
    lines.push(rfUsualNote(steps));
    return '<ol class="rf-fall">' + rows + '</ol>' + lines.join('');
}

// one line under the four steps when the usual times are missing: still loading, not loaded, or too few earlier
// submissions. With too few for every step it says so once, instead of on each row
function rfUsualNote(steps) {
    const u = rf.usual.get(rf.openId);
    if (!u || u.state === 'loading') return '';
    if (u.state === 'failed') return '<p class="mt-soft rf-usual-note">The usual time of each step could not be loaded.</p>';
    const judged = steps.map((s) => s.usual).filter(Boolean);
    const few = judged.filter((j) => j.state === 'few');
    if (!few.length) return '';
    const min = few[0].min, n = Math.max(...few.map((j) => j.n));
    const which = few.length === judged.length ? 'each step' : few.length === 1 ? 'one step' : few.length + ' steps';
    return '<p class="mt-soft rf-usual-note">The usual time of ' + which + ' needs at least ' + min + ' earlier feedback submissions'
        + ' from the 30 days before this one. Found: ' + n + '.</p>';
}

// the connection to the visitor's screen ended before the answer had gone out
const rfLeft = (t) => t.outcome === 'client_gone' || t.outcome === 'saved_late' || (['save_unknown', 'daily_limit'].includes(t.outcome) && rfMs(t.reply_ms) === null);

// one line with a dot. A fourth item is the step against its usual time: its line goes under the text, with a tag when it
// was slower
function rfItem([cls, label, text, j, note], link = '') {
    const slow = j && j.state === 'slow', usual = rfUsualText(j), small = (line) => (line ? '<small class="rf-usual">' + miEsc(line) + '</small>' : '');
    return '<li' + (cls ? ' class="' + cls + '"' : '') + (slow ? ' data-usual="slow"' : '') + '><i></i><em>' + miEsc(label) + '</em><span>'
        + miEsc(text) + (slow ? '<b class="rf-slow">slower than usual</b>' : '') + (link && ' ') + link + small(usual) + small(note) + '</span></li>';
}

// what the server sent to the visitor's screen
function rfNext(t, o) {
    // only what the server sent is known, not what the screen showed
    const screen = soSecondTry(t) ? ['', 'The server first sent it an error. After a second tap it sent the answer that the feedback is saved.'] : rfLeft(t) ? ['is-wait', 'Its connection ended before the answer had gone out, so it probably did not show one.'] : {
        saved: ['', 'The server sent it the answer that the feedback is saved. Whether the visitor saw it is not recorded.'],
        daily_limit: ['is-wait', 'The server sent it the answer that this email address has reached the daily feedback limit.'],
        error: ['is-bad', o.saved ? 'The server sent it an error after the save. The visitor may have sent the feedback again.' : 'The server sent it an error: the save failed, or could not be checked at that moment.'],
        save_unknown: ['is-bad', 'The server sent it an error. If the feedback was saved after all, a second try may have saved it twice.']
    }[t.outcome] || ['is-none', 'Not recorded.'];
    return rfItem([screen[0], "Visitor's screen", screen[1]]);
}

// one of the two lines that the server works out (backend/features/trace/signOffNow.js), from the last reading that worked.
// ok: true for a good end, false for one to look at, null for the rest
function rfNowItem(label, line, bad, usual, note, first = '') { // first: what to do before the link beside it is used
    const { failed, at } = rf.now || {};
    if (!line) return ['is-none', label, failed === 'gone' ? 'Not known, because this journey is not kept any more.' : failed ? 'Could not be read. It tries again by itself.' : 'Reading…'];
    return [line.ok ? '' : line.ok === false ? bad : RF_SOON.includes(line.key) ? 'is-wait' : 'is-none', label, line.text, usual,
        note || [first, failed ? 'Read at ' + miClock(new Date(at).toISOString()) + '. ' + (failed === 'gone' ? 'This journey is not kept any more.' : 'A newer reading did not work.') : ''].filter(Boolean).join(' ')];
}

// the live stream, and the fetches that stand in for it

function rfStart() {
    if (rf.stream || typeof EventSource === 'undefined') return;
    if (rf.streamFailedAt && Date.now() - rf.streamFailedAt < 15000) return;
    const stream = new EventSource('/api/admin/twin/events');
    rf.stream = stream;
    stream.addEventListener('ready', () => {
        if (Date.now() - rf.lastFetch > 1500) rfLoad();
        rfPaintLive();
    });
    stream.addEventListener('traces', () => rfLoad());
    stream.addEventListener('error', () => {
        // the browser connects again by itself after a dropped line; a refusal (signed out, too many pages) closes it
        if (stream.readyState === EventSource.CLOSED) {
            if (rf.stream === stream) rf.stream = null;
            rf.streamFailedAt = Date.now();
        }
        rfPaintLive();
    });
}

function rfStop() {
    if (!rf.stream) return;
    rf.stream.close();
    rf.stream = null;
}

// once a second: the stream runs only while the page is open in a visible tab, and a fetch stands in when needed
function rfTick() {
    if (!incidentsPageOpen() || !sessionStorage.getItem('loggedUser')) {
        rfStop();
        rfLeave();
        return;
    }
    if (document.visibilityState !== 'visible') { rfStop(); return; }
    rfStart();
    const live = !!rf.stream && rf.stream.readyState === EventSource.OPEN;
    if (Date.now() - rf.lastFetch >= (live && !rf.openId ? RF_SLOW_POLL_MS : RF_POLL_MS)) rfLoad();
    rfPaintLive();
    if (rf.openId) rfPaintSheet();
}

function rfBind() {
    if (rf.bound) return;
    const list = document.getElementById('mt-sign-list'), dialog = document.getElementById('mt-journey');
    if (!list || !dialog) return;
    rf.bound = true;
    list.addEventListener('click', (event) => {
        const row = event.target.closest('[data-trace]');
        if (row) rfOpen(row.dataset.trace);
    });
    const all = document.getElementById('mt-sign-all');
    if (all) all.addEventListener('click', rfAll);
    dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        rfClose();
    });
    dialog.addEventListener('close', rfClosed);
    // a click on the dimmed page around the sheet closes it, but not a drag that started inside the sheet
    const outside = (event) => {
        if (event.target !== dialog) return false;
        const r = dialog.getBoundingClientRect();
        return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
    };
    dialog.addEventListener('pointerdown', (event) => { rf.downOut = outside(event); });
    // The X of the sheet lies under the X of the incident file, and the dimmed page under its way back. So the second press of a double
    // click there does nothing: it would close the sheet too, or take the keyboard away from the fault
    const second = () => rfSince(rf.cameAt) < RF_TWICE_MS;
    dialog.addEventListener('mousedown', (event) => { if (second()) event.preventDefault(); });
    // somebody goes on in the sheet while its past parts are still read, so nothing moves it to the place of before any more
    ['pointerdown', 'keydown', 'wheel'].forEach((kind) => dialog.addEventListener(kind, () => { if (rf.past && !rf.past.done && !rf.past.again && !(kind === 'pointerdown' && second())) rf.place = null; }, { passive: true }));
    dialog.addEventListener('click', (event) => {
        const twice = event.detail > 0 && second(); // 0: pressed with the keyboard
        if (event.target.closest('[data-rf="close"], [data-rf="back"]')) { if (!twice) rfClose(); }
        else if (event.target.closest('[data-rf="again"]')) { if (rf.asked && !rf.asked.again) rfAsk(rf.asked.key, rf.way); }
        else if (event.target.closest('[data-rf="steps"]')) rf.steps = !event.target.closest('details').open;
        else if (event.target.closest('[data-rf="resend"]')) rfResend();
        else if (event.target.closest('[data-rf="go"], [data-rf="go-leaf"]')) rfGo(event.target.closest('[data-rf="go"], [data-rf="go-leaf"]').dataset);
        else if (event.target.closest('[data-rf="record"]')) rfKeepPlace('record'); // the browser follows the link
        else if (event.target.closest('[data-rf="replay"]')) rfPlay('replay');
        else if (rf.downOut && outside(event) && !twice) rfClose();
    });
    document.addEventListener('keydown', (event) => rfEscape(event));
    document.addEventListener('visibilitychange', rfTick);
    setInterval(rfTick, 1000);
}

// the two past parts, last in the sheet: what the kiosk had found out when the answer went out, and what happened after. Their
// words and times come from signOffPast.js. Each is one fold like "How long each step took", and on a usual day both stand in one.
// Nothing above them moves when they arrive

function rfPast(t) {
    const p = rf.past || {}, no = p.done ? signOffPast.notThis(t, p.data) : 'Reading what was known then and after…';
    // as high as one fold, so the one of a usual day takes its place without a move. Only a reading that failed can be tried again
    if (no) return '<section class="rf-steps rf-past rf-line"><p class="mt-soft">' + miEsc(no) + '</p>' + ((p.done && !p.data) || (p.again && !p.done)
        ? '<p class="mt-soft"><button type="button" class="mt-btn" data-rf="past-again"' + (p.done ? '>Try again' : ' aria-disabled="true">Reading again…') + '</button></p>' : '') + '</section>';
    // the sheet is painted every second, and with many faults the parts take a while
    const old = rfSince(p.read) >= RF_OLD_MS, of = JSON.stringify(t);
    if (!p.kept || p.kept.data !== p.data || p.kept.old !== old || p.kept.of !== of) p.kept = { data: p.data, old, of, parts: signOffPast.parts(t, p.data, old) };
    const fold = (key, title, inner) => '<details class="rf-steps"' + (p.folds[key] ? ' open' : '') + '><summary data-rf="' + key + '">' + miEsc(title) + '</summary>' + inner + '</details>';
    // two folds never become one again while the sheet is open, so nothing moves up under the mouse. One that is open opens both
    const all = p.kept.parts, one = p.two ? '' : all[0].one;
    if (!one && !p.two) { p.two = true; p.folds['part-after'] ??= !!p.folds['part-then']; }
    const part = ({ key, title, sub, lines, ask, how }) => '<section class="mt-known rf-past"><div class="mt-feed-top">' + (one ? '<h4>' + miEsc(title) + '</h4>' : '<p class="mt-soft">' + miEsc(sub) + '</p>') + (key === 'then' ? rfPlayButton(t) : '') + '</div>'
        + (one ? '<p class="mt-soft">' + miEsc(sub) + '</p>' : '') + '<ul class="mt-log is-steps rf-next">' + lines.map((l, i) => rfPastLine(l, key, lines.slice(0, i).filter(({ id }) => id === l.id).length)).join('') + '</ul>'
        + fold('how-' + key, ask, (how ? '<p class="mt-soft">' + miEsc(how) + '</p>' : '') + lines.map((l) => '<p class="mt-soft"><b>' + miEsc(l.label) + '</b> ' + miEsc(l.proof) + '</p>').join('')) + '</section>';
    return one ? fold('part-then', one, all.map(part).join('')) : all.map((x) => fold('part-' + x.key, x.title + (x.short ? ': ' + x.short : ''), part(x))).join('');
}

// "Show in the live twin" at the end of the first line of the first part, or beside its heading: the playback at that moment (maintenance.js). "Replay in the twin" runs the
// dot of this sign off again now. '' when the moment is not kept any more, or when this browser draws no twin
function rfPlayButton(t) {
    const m = signOffPast.momentOf(t);
    if (typeof mtPlayCan !== 'function' || !mtPlayCan(m.at)) return '';
    return '<button type="button" class="ui-link" data-rf="twin" title="Shows how the parts looked when ' + (m.kind === 'arrived' ? 'it arrived' : 'the answer went out') + '">Show in the live twin</button>';
}

// what is not known has a hollow grey dot and grey words. The name of a fault opens its incident file over the sheet (rfOver in
// maintenanceSignOff.js). It is a real link, so it breaks like text, and Back, a refresh and a copied address come back to this sign off.
// nr: how many lines of this incident stand before it in its part. The keyboard finds the line by it, because the time of a line can move
function rfPastLine(l, part, nr) {
    const name = l.name ? miEsc(miSentence(l.name)) : '';
    const text = (l.id ? '<a class="ui-link" href="#signoff=' + miEsc(rf.key) + '&amp;' + part + '=' + miEsc(l.id) + '" data-rf="fault-' + part + '-' + miEsc(l.id) + '-' + nr + '" title="Open the incident file">' + name + '</a> ' : name ? '<b>' + name + '</b> ' : '') + (l.tone === 'none' ? '<small class="rf-usual">' + miEsc(l.text) + '</small>' : miEsc(l.text));
    return '<li' + (l.tone ? ' class="is-' + l.tone + '"' : '') + '><i></i><em' + (l.name && l.label === 'Fault' ? ' class="rf-kind"' : '') + '>' + miEsc(l.label) + '</em><span>' + text + '</span></li>';
}

// Reads it when the journey is on the screen, and again every 5 minutes while that can still say more. A newer reading that fails keeps the answer before it. An answer that comes after another sheet was opened is dropped.
// again: "Try again" was pressed
async function rfAskPast(t, again = false) {
    const had = rf.past, asked = Date.now(), later = !!had && !!had.data && document.visibilityState === 'visible' && rfSince(had.asked) >= RF_PAST_MS && signOffPast.canChange(had.data);
    if (had && !again && !later) return;
    const my = rf.past = Object.assign(later ? had : { again, folds: { ...had?.folds } }, { asked }), stop = new AbortController(), timer = setTimeout(() => stop.abort(), RF_ASK_MS);
    if (again) { rfAloud(''); rfPaintSheet(); }
    let data = null;
    try {
        data = await incidentsFetch('/api/admin/twin/around?of=' + encodeURIComponent(rfLink(t)), { cache: 'no-store', signal: stop.signal });
        if (data.moment && !data.data) data = null;
    } catch { /* told in the sheet */ }
    clearTimeout(timer);
    if (rf.past !== my || my.asked !== asked) return;
    const held = document.activeElement?.dataset?.rf === 'past-again' && !rf.place;
    Object.assign(my, data ? { data, read: asked } : {}, { done: true });
    rfPaintSheet();
    // once, also after "Try again", and not for what is read again later by itself
    if (!later && rf.openId && !rf.over) rfAloud(signOffPast.notThis(rf.openTrace, my.data) || 'What was known then and what happened after can be read now.', true);
    // the keyboard was on "Try again", which is gone now: it goes on from what came in its place, the title of the first part or a line
    if (!held || !data) return;
    const title = document.querySelector('#mt-journey [data-rf="part-then"]'), next = title || document.querySelector('#mt-journey .rf-past');
    if (!title && next) next.tabIndex = -1;
    if (next) next.focus({ preventScroll: true });
}

function rfPastClick(event) {
    const on = event.target.closest('[data-rf]'), key = on ? on.dataset.rf : '';
    if (key === 'past-again' && rf.past && rf.past.done) rfAskPast(rf.openTrace, true);
    else if (key === 'twin') rfPlay('play');
    else if (/^fault-/.test(key)) rfKeepPlace(key);
    else if (/^(part|how)-/.test(key) && rf.past) rf.past.folds[key] = !on.closest('details').open;
}

rfBind();
document.getElementById('mt-journey')?.addEventListener('click', rfPastClick);
// <Jun Kai end>
