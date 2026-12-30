// <Jun Kai start>
// Maintenance & Diagnostics: the panel of a fault, a step or a box of the map, the "Recent activity" list, the line about
// the past week on the Timeline card and the incident file. The incidents come from incidents.js and the path checks from maintenance.js.

const mi = {
    faultId: null, part: null, step: null, policyOn: false, pop: false, auto: false,
    fileId: null, fileFrom: null, fileAt: 0, fileReq: 0, fileOnce: new Set(),
    seen: new Map(), shown: new Set(), files: new Map(), loading: new Set(), gone: new Set(),
    feedTop: null, feedAll: false, first: true, bound: false, html: new WeakMap(),
    view: null, moved: 0, // the panel as it was painted last ({ key, small, box }), and when somebody last did something on the page
    policy: { change: null, undone: null, at: 0, loading: false, doing: null, shownId: null }
};

const MI_THING = { start: 'the start screen', db: 'the database', questions: 'the questions', save: 'saving a sign off', mail: 'the mail login' };
// the kiosk server is not a step: it feeds the wall screen of the server PC, and the tablets use the main server
const MI_SERVICE_STEP = { database: 'db', email: 'mail' };
const MI_READS = [['cpu', 'CPU'], ['memory', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk']];
const MI_PC = ['disk', 'spike', 'timeOfDay', 'drift'];
const MI_FALSE_MS = 30 * 60000;
const MI_BACK_MS = 10 * 60000;
const MI_STILL_MS = 20000;
const MI_HEADER_MS = 130000; // two rounds of the header button
const MI_HIGH = 85;
const MI_FEED_ROWS = 3; // of "Recent activity" before "See all"
const MI_DAY = 86400000;

// ---- small helpers ----

const miStr = (text) => (text === null || text === undefined ? '' : String(text));
const miEsc = (text) => escapeHtml(miStr(text));
const miT = (text) => miEsc(incidentText(miStr(text)));
const miEv = (inc) => (inc && inc.evidence && typeof inc.evidence === 'object' ? inc.evidence : {});
const miMs = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? ms : null; };
const miDone = (inc) => inc.status === 'resolved';
const miLower = (text) => (/^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);
const miUpper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const miJoin = (items) => (items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);
const miTimes = (n) => Number(n).toLocaleString('en-SG') + (n === 1 ? ' time' : ' times');
const miNoStop = (text) => {
    let t = miStr(text).trimEnd();
    while (t.endsWith('.')) t = t.slice(0, -1).trimEnd();
    return t;
};
const miSentence = (text) => { const t = miNoStop(text); return t ? t + '.' : ''; };

// "2:05 pm" today, "Sun 2:05 pm" this week, "5 Dec, 2:05 pm" before that
function miClock(iso) {
    const ms = miMs(iso), now = Date.now();
    if (ms === null) return '';
    if (now - ms < 6 * MI_DAY) return maintenanceVerdict.when(ms, now);
    return new Date(ms).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' }) + ', ' + maintenanceVerdict.when(ms, ms);
}

function miAt(iso) {
    const ms = miMs(iso);
    if (ms === null) return '';
    return (new Date(ms).toDateString() === new Date().toDateString() ? 'at ' : 'on ') + miClock(iso);
}

function miStamp(iso) {
    const ms = miMs(iso);
    if (ms === null) return '';
    return new Date(ms).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + maintenanceVerdict.when(ms, ms);
}

// writes only when the HTML changed, so a poll does not rebuild what is on screen. A reader keeps the focused button and
// the place scrolled to
function miSet(el, html) {
    if (!el || mi.html.get(el) === html) return false;
    const active = typeof keyboardHolder === 'function' ? keyboardHolder() : document.activeElement;
    const held = active && el.contains(active) && active.dataset && active.dataset.act ? '[data-act="' + active.dataset.act + '"]' + ['inc', 'h'].map((k) => (active.dataset[k] ? '[data-' + k + '="' + active.dataset[k] + '"]' : '')).join('') : null;
    const top = held ? el.scrollTop : 0;
    const opened = el.querySelector('details.mt-proc[open]') !== null;
    // what a reader opened or closed in the incident file stays that way: the folded evidence, and the saved copies by their
    // start time. data-d: a fold that is open by itself
    const turned = new Map([...el.querySelectorAll('details[data-k]')].filter((d) => d.open !== 'd' in d.dataset).map((d) => [d.dataset.k, d.open]));
    mi.html.set(el, html);
    el.innerHTML = html;
    if (opened) el.querySelectorAll('details.mt-proc').forEach((d) => { d.open = true; });
    if (turned.size) el.querySelectorAll('details[data-k]').forEach((d) => { if (turned.has(d.dataset.k)) d.open = turned.get(d.dataset.k); });
    if (held) {
        const again = el.querySelector(held);
        el.scrollTop = top;
        if (again && again.disabled && typeof giveKeyboard === 'function') giveKeyboard(again);
        else if (again) again.focus({ preventScroll: true });
    }
    return true;
}

function miText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
}

// ---- the incidents this page shows ----

// an incident outside the list, shaped like a list row from its own story. The server puts fixRun and closing on both
function miRowOf(data) {
    const events = Array.isArray(data.events) ? data.events : [];
    const advice = events.filter((e) => e && e.type === 'advice').pop() || null;
    const status = data.fix ? data.fix.status || {} : null;
    return Object.assign({}, data.incident, {
        advice: advice ? Object.assign({ at: advice.at }, advice.detail) : null,
        adviceBusy: false,
        fix: data.fix ? { key: data.fix.key, label: data.fix.label, state: status.state || 'offer', at: status.at || null, dryRun: !!status.dryRun, check: status.check || null } : null
    });
}

// the story of an incident; a copy is kept because incidents.js forgets the ones outside its list
function miData(id) {
    const key = String(id), entry = incidentsDetail.get(key);
    if (entry && entry.data) {
        mi.seen.delete(key);
        mi.seen.set(key, entry.data);
        if (mi.seen.size > 30) mi.seen.delete(mi.seen.keys().next().value);
        return entry.data;
    }
    return mi.seen.get(key) || null;
}

function miIncident(id) {
    const row = incidentFind(id);
    if (row) return row;
    const data = miData(id);
    return data && data.incident ? miRowOf(data) : null;
}

// What the newest check says about the fault of an open incident: 'gone' it was not found any more, 'old' nobody has looked for
// a while (detection is off, quiet hours, no reading), '' it is there. The server sends it as look, and nothing for a test or a
// closed incident. Only with '' may the page say that the fault is there now
function miLook(inc, o = mt.overview || {}) {
    if (!['gone', 'old'].includes(inc.look)) return '';
    // System Health checks the kiosk server too, also in quiet hours when the detection does not look for it. Its newest
    // check wins: a kiosk server that did not answer it is down, whatever the look before it said
    const answers = miIsKiosk(inc) && o.kioskServer ? o.kioskServer.answers : null;
    // the same for a step of the visitor path that failed in the newest check
    const run = inc.detector === 'path' ? o.lastRun : null, step = run && (run.steps || []).find((x) => x.key === inc.subject);
    if (answers === false || (step && ['down', 'warn'].includes(step.state))) return '';
    if (step && ['skipped', 'unknown'].includes(step.state)) return 'old'; // that check could not try the step
    return inc.look === 'old' && answers === true ? 'gone' : miServerUnread(inc, o) ? 'old' : inc.look;
}
// the newest check of the kiosk server is too old, so nobody knows how it is now
const miServerUnread = (inc, o) => miIsKiosk(inc) && !!o.kioskServer && o.kioskServer.stale === true;

// Why nobody has looked for the fault of this open incident lately, and what helps: [why, what to do]. It only repeats what
// the status of the server says (GET /api/admin/aiops/status). null when that names no reason: the page then gives the time
// alone and no guess
const MI_NO_READING = {
    services: ['There is no new System Health check to compare.', 'Open System Health to see when it last ran.'],
    path: ['There is no new check of the sign off to compare.', 'Press Check now.'],
    tablets: ['No tablet has a name now, and only named tablets are watched.', 'A tablet that is still in use needs a name on System Health.'],
    logs: ['There is no log of the servers to read yet.', '']
};
function miWhyOld(inc) {
    const s = incidentsStatus, now = Date.now();
    if (!s || !Array.isArray(s.detectors) || miListStale()) return null;
    const own = s.detectors.find((x) => x && x.key === inc.detector), next = miMs(s.nextTickAt), last = miMs(s.lastTickAt);
    const at = (ms) => miClock(new Date(ms).toISOString()), due = next === null ? '' : 'The next check is ' + miAt(s.nextTickAt) + '.';
    if (s.enabled === false) return ['Anomaly detection is switched off, so nothing looks for faults.', 'A System Admin can switch it on with the gear at the top of the Maintenance & Diagnostics page.'];
    if (own && own.enabled === false) return ['The detector "' + own.label + '" is switched off.', 'A System Admin can switch it on with the gear at the top of the Maintenance & Diagnostics page.'];
    // the next check is long due: twice the interval, and at least 3 minutes, so a check that takes a while is not called stopped
    if (next !== null && now - next > Math.max(180, 2 * (Number(s.intervalSeconds) || 60)) * 1000) {
        return [(last === null ? 'No check for faults has run since the admin server started.' : 'No check for faults has started since ' + at(last) + '.') + ' One was due ' + miAt(s.nextTickAt) + '.', 'A System Admin can restart the application under Operating Hours, in manual mode.'];
    }
    if (last === null) return next === null ? null : ['The admin server has just started and has not looked for faults yet.', due];
    if (s.lastError) {
        return /^Tables missing/.test(s.lastError) ? ['The checks for faults cannot run, because the database misses tables of this version.', 'A System Admin runs npm run db:migrate on the server PC.']
            : ['The last check for faults, ' + miAt(s.lastTickAt) + ', failed.', 'Look at Database on System Health.' + (next > now ? ' ' + due : '')];
    }
    if (s.quietNow === true && (inc.detector === 'tablets' || miIsKiosk(inc))) return ['The kiosk is closed by Operating Hours, and ' + (inc.detector === 'tablets' ? 'tablets are' : 'the kiosk server is') + ' not watched while it is closed.', 'Nothing to do now. The checks go on when the kiosk opens.'];
    if (!own) return null;
    if (own.state === 'no-data') return MI_NO_READING[own.key] || (MI_PC.includes(own.key) || own.key === 'disk' ? ['There is no new reading of the server PC to compare.', 'Open Hardware to see whether it is measured.'] : null);
    if (own.key === 'services' && own.state === 'learning') return ['Only one System Health check has run since the admin server started, and two are needed.', 'Nothing to do now. The next one follows by itself.'];
    if (own.state === 'muted' && (own.key === 'spike' || own.key === 'timeOfDay')) return ['The server PC started or woke up a short while ago, and its readings settle first.', 'Nothing to do now. The checks go on by themselves.'];
    if (own.key === 'tablets' && /^Watching again/.test(own.note || '')) return ['The checks went on a short while ago, and a tablet counts as offline only after some quiet minutes.', 'Nothing to do now. The next checks tell.'];
    return null;
}

// A silent tablet while the checks pause by themselves (the kiosk is closed, or has just opened) or while no tablet has a name
// (the last one is not in use any more): nobody watches it now, so the panel sends nobody to it either
function miTabletRests(inc) {
    if (inc.detector !== 'tablets' || miLook(inc) !== 'old') return false;
    const why = miWhyOld(inc) || ['', ''];
    return why === MI_NO_READING.tablets || /^Nothing to do now/.test(why[1]);
}

// The time of a System Health check that found the kiosk server down again after it had answered the checks of a fix, or 0. The
// incident's own "last seen" does not show that: it is the time of a look, which can still rest on a check from before the fix
function miDownAgain(check, o = mt.overview || {}) {
    const ks = check && (check.state === 'verified' || check.service) && o.kioskServer, at = ks && ks.answers === false ? miMs(ks.checkedAt) || 0 : 0;
    return at > (miMs(check && check.at) || 0) ? at : 0;
}

// Why the page must not say that the fault of this open incident is there now, or '' when it is there: 'gone' and 'old' as in
// miLook, or 'fixed' when the checks after its fix passed. While a fix runs or is checked, and when the checks after it failed
// (miCheckStage), the sentence of the band says so (mtKioskDown), so no other place calls the fault over. o: only for the other
// pages, what the header button there was told last (miHeader)
function miOver(inc, o) {
    const stage = miIsKiosk(inc) && !inc.test && !miDone(inc) ? miFixStage(inc, o) : null;
    return stage && (stage[2] || stage[3]) ? (stage[3] !== 'back' ? '' : miServerUnread(inc, o || mt.overview || {}) ? 'old' : 'fixed') : miLook(inc, o);
}
// Somebody uses the step by step help of a slow database (maintenanceGuide.js), which can still ask for an answer or a check. So the
// incident is not called over and counts. regularCheck: the row has it from the first reading of that help on. The same for a burst
// of errors while its answer still has a step (maintenanceBurst.js)
const miHelped = (inc) => !!inc.regularCheck || (typeof maintenanceGuide !== 'undefined' && maintenanceGuide.begun(inc.id, miData(inc.id))) ||
    (typeof maintenanceBurst !== 'undefined' && maintenanceBurst.left(inc, miData(inc.id)));
const miIsOver = (inc, o) => ['gone', 'fixed'].includes(miOver(inc, o)) && !miHelped(inc);

// what the header button was told last, or {} when that is too old
const miHeader = () => (mt.header && Date.now() - mt.header.readAt < MI_HEADER_MS ? mt.header : {});

// What an open incident is for the number in the menu: '' it needs nobody, because its fault is over and it closes by itself, 'red'
// a critical fault is there now, 'amber' every other one, also one that nobody has checked lately. System Health and the
// Dashboard ask it too (incidentIsOver), so every page gives the same answer
function miMenu(inc) {
    const o = incidentsPageOpen() ? undefined : miHeader();
    if (miIsOver(inc, o) && !miAtTablets(inc)) return '';
    return inc.severity === 'critical' && !miOver(inc, o) ? 'red' : 'amber';
}

// The open incidents, the first one to look at first: what concerns the sign off, then the rest, then what the newest check
// did not find or look for any more, then what needs nobody, then tests. The worst and then the newest one comes first in each of these
function miOpen() {
    const rank = (i) => (INCIDENT_RANK[i.severity] === undefined ? 3 : INCIDENT_RANK[i.severity]), part = (i) => (i.test ? 4 : !miMenu(i) ? 3 : miOver(i) ? 2 : i.signOff ? 0 : 1);
    return incidentsList.filter(incidentIsOpen).sort((a, b) => part(a) - part(b) || rank(a) - rank(b) || (miMs(b.opened_at) || 0) - (miMs(a.opened_at) || 0));
}

// A load that failed keeps the list of the load before it, so "none" worked out from that list is not a finding. The
// places that would say "nothing" say that it could not be read instead
const miListStale = () => !!incidentsError;
const miNoPastFault = () => (miListStale() ? 'Its faults of the past 7 days could not be read just now.' : 'No faults in the past 7 days.');
const miNoFeedRows = () => (miListStale() ? 'Could not be read just now.' : 'Nothing yet. The faults the kiosk finds show here, with how each one ended.');

// the step of the visitor path an incident is about, or null
function miStepOf(inc) {
    if (inc.detector === 'path') return maintenanceVerdict.STEP[inc.subject] ? inc.subject : null;
    if (inc.detector === 'services') return MI_SERVICE_STEP[inc.subject] || null;
    return null;
}

// "Kiosk server down" and its test copy
const miIsKiosk = (inc) => !!inc && inc.detector === 'services' && inc.kind === 'down' && inc.subject === 'kiosk';
// The admin server ended by itself and startAll.js started it again. It is written when it is already over; held: the
// new run was still up a minute later, so the restart worked.
const miIsRestart = (inc) => !!inc && inc.detector === 'services' && inc.kind === 'restarted';
// the title of a disk incident is the one of its last check (incidents.js toldNow), so the story takes the first one from the event
const miDiskOnly = (inc) => inc.detector === 'disk' || (inc.detector === 'drift' && inc.subject === 'disk');
const miRestartHeld = (inc) => miIsRestart(inc) && miEv(inc).held === true;
const miRestartGap = (inc) => (incidentIsNumber(miEv(inc).seconds) ? incidentShort(miEv(inc).seconds) : '');
// An update that the installer put back (Install-Kiosk.ps1). It is also written when it is already over.
const miIsPutBack = (inc) => !!inc && inc.detector === 'services' && inc.kind === 'put-back';
const miBuild = (value, other) => (value ? 'build ' + String(value) : other);

// the box on the map an incident belongs to, or null
// the sign off itself is saved, and the folders of the photos take no file (saveCheck.js)
const miIsPhoto = (inc) => inc.detector === 'path' && miStepOf(inc) === 'save' && miEv(inc).state === 'warn';
function miPartOf(inc) {
    const step = miStepOf(inc);
    if (inc.detector === 'path' && inc.subject === 'wall') return 'tree';
    if (miIsKiosk(inc)) return 'kiosk';
    if (miIsRestart(inc)) return 'admin';
    if (miIsPhoto(inc)) return 'pc'; // photos go onto its disk and not into the database
    if (step) return maintenanceVerdict.PART[step] || 'database';
    if (inc.detector === 'tablets') return 'tablets';
    if (MI_PC.includes(inc.detector)) return 'pc';
    if (inc.detector === 'logs') return 'admin';
    return null;
}
// the part an incident shows is down, or null. A fault of a step that tries one function (the questions, saving a sign
// off) sits at its box but does not show the whole part is down (own in maintenanceDependencies.STEPS)
function miPartDown(inc) {
    const step = miStepOf(inc), info = step ? maintenanceDependencies.stepOf(step) : null;
    return info && info.own === false ? null : miPartOf(inc);
}

// the checks after a fix, from its 'fix-verified' event, shaped like the server's fixCheck() (fixes.js)
function miCheckOf(ev) {
    const v = (ev && ev.detail) || {};
    const path = v.path && typeof v.path === 'object' ? { ok: v.path.ok === true, reason: v.path.reason ? String(v.path.reason) : null } : null;
    return { state: v.ok ? 'verified' : 'not-verified', action: !!v.action, service: !!v.service, wall: !!v.wall, level: maintenanceVerdict.fixLevel(v), path, rounds: Array.isArray(v.rounds) ? v.rounds.length : 0, wanted: Number(v.wanted) || 0, at: ev.at };
}

// What is recorded about a fix and about the closing comes from the server on every incident (inc.fixRun and inc.closing),
// by the rules the fault emails use (fixRuns.js). The page only puts it into words, the same ones as the emails.

// the newest fix since the incident last opened, or null
const miRun = (inc) => (inc && inc.fixRun && !inc.fixRun.earlier ? inc.fixRun : null);
const miSinceBack = (inc) => (inc.fixRun && inc.fixRun.earlier ? ' since it came back' : '');
// what is recorded about it: 'passed', 'checks' or 'start' (which of the two failed), 'nothing', 'unknown', or '' when no
// fix ran. A test or a dry run starts nothing
function miFound(run) {
    if (!run || run.proof !== 'failed') return (run && run.proof) || '';
    return run.ok === false && !(run.check && run.check.state === 'not-verified') ? 'start' : 'checks';
}
// A run that started nothing itself: the kiosk server was already running, or something else was already starting it. x: the
// newest fix, or an event of its run
const miBusy = (x) => (x.joined ? 'already being started' : 'already running');
const miNone = (x) => (x.joined ? 'this fix started nothing itself' : 'nothing was started');
const MI_WHO_LOST = 'Who started the fix is not recorded';
const MI_START_LOST = 'It is not recorded whether the fix started anything.'; // a lost answer, or one recorded as failed
// a fix that really ran, also one from before the incident came back
const miRanFix = (run) => !['', 'nothing'].includes(miFound(run));

// The fix as the story of the incident has it. The story of a closed panel is not read again, so once the row changed after
// it (incidentsDetailStale), the row says where the fix is and what happens next. What the story knows about the same
// state stays.
function miStoryFix(inc, data) {
    const full = data && data.fix, row = inc.fix;
    if (!full || typeof incidentsDetailStale === 'undefined' || !incidentsDetailStale.has(String(inc.id))) return full;
    const st = full.status || {};
    return row && { ...full, ...row, status: st.state === row.state && (st.at || null) === row.at ? { ...st, check: row.check } : { state: row.state, at: row.at, dryRun: row.dryRun, check: row.check } };
}

// the fix of an incident and how far it is. The story knows more; the list row is enough until the story loads.
function miFix(inc, data) {
    const full = miDone(inc) ? null : miStoryFix(inc, data), run = miRun(full && full === data.fix && data.incident ? data.incident : inc);
    const found = { found: miFound(run), joined: !!(run && run.joined), sure: !(run && run.startKnown === false) };
    // checks are only made after a start that went through, and a test or a dry run starts nothing: neither is a failed start
    const went = (state) => (state === 'failed' && run && (run.check || run.proof === null) ? 'started' : state || 'offer');
    if (full) {
        const st = full.status || { state: 'offer' };
        return {
            label: full.label, state: went(st.state), ...found, by: st.by || (run && run.by) || null, automatic: !!(st.automatic || (run && run.automatic)), at: st.at || null,
            message: st.message || '', test: !!(full.test || st.test), dryRun: !!(st.dryRun || (run && run.dryRun)), last: st.last || null, check: st.check || (run && run.check) || null,
            mode: full.mode, automation: full.automation, minutes: full.confirmMinutes || 15,
            procedure: full.procedure || null, limits: full.limits || null
        };
    }
    if (inc.fix) {
        return {
            label: inc.fix.label, state: went(inc.fix.state), ...found, by: run ? run.by : null, automatic: !!(run && run.automatic), at: inc.fix.at,
            message: '', test: !!inc.test, dryRun: !!(inc.fix.dryRun || (run && run.dryRun)), last: null, check: inc.fix.check || (run && run.check) || null,
            mode: inc.fix.mode || 'ask', automation: inc.fix.automation || 'off', minutes: inc.fix.confirmMinutes || 15, limits: inc.fix.limits || null
        };
    }
    if (!run) return null;
    const events = data && Array.isArray(data.events) ? data.events : [];
    const done = events.find((e) => e && e.type === 'fix-done' && e.at === run.at); // the answer of this run, not of an older one
    return {
        label: run.label || 'The fix', state: went(run.ok ? 'started' : 'failed'), ...found, by: run.by, automatic: !!run.automatic, at: run.at,
        message: done && done.detail && done.detail.message ? done.detail.message : '', test: !!run.test, dryRun: !!run.dryRun,
        last: null, check: run.check || null, mode: 'ask', automation: 'off', minutes: 15
    };
}

// What happens next with the fix of an open incident, by the server's own counting (fixLimits in fixes.js): the one answer
// for the panel, the band and the short words. self: a run by itself can still come, null when that could not be read.
// say(it): the sentence, where it names the fix. A time is the earliest one, never a promise.
function miNext(fix) {
    const lim = fix.limits, ask = ' A System Admin can approve it.';
    if (fix.automation !== 'on' || !['auto', 'delayed'].includes(fix.mode) || fix.test) return { self: false, say: (it) => it + ' waits for a System Admin to approve it.' };
    if (!lim) return { self: null, say: (it) => 'Whether ' + it + ' still runs by itself could not be read.' + ask };
    if (lim.stop === 'tries') return { self: false, say: (it) => it + ' ran by itself ' + lim.used + ' times and the incident is still open, so it waits for a System Admin now.' };
    const held = { acknowledged: 'now, because the incident was acknowledged', off: 'while anomaly detection is switched off', closed: 'while Operating Hours keep the kiosk closed or cannot be read' }[lim.stop];
    if (held) return { self: false, say: (it) => it + ' does not run by itself ' + held + '.' + ask };
    const next = miMs(lim.notBefore);
    return { self: true, say: (it) => (next === null || next <= Date.now() ? it + ' runs by itself at the next check, if the kiosk server still does not answer.'
        : 'If nobody approves it, ' + it + ' runs by itself not before ' + maintenanceVerdict.when(next, next) + '.') };
}
// the name of a fix inside a sentence: The fix "Start the kiosk server" is running
const miFixSays = (label) => 'the fix "' + label + '"';
const miTheFix = (label) => miUpper(miFixSays(label));
// after a start that did not go through, or checks that failed
const miNextOr = (fix, person) => { const next = miNext(fix); return next.self ? miUpper(next.say('it')) : person; };

const MI_FOUND = {
    passed: ', and the checks right after it found the kiosk server working.',
    checks: ', but the checks right after it failed.',
    start: ', but the start is recorded as failed.',
    unknown: ', but no clear result is recorded, so it is not known whether it helped.'
};

// the newest fix as a sentence
function miRunWords(inc) {
    const run = miRun(inc), found = miFound(run);
    if (!found) return 'No fix was run from this incident' + miSinceBack(inc) + '.';
    return (run.automatic ? 'The kiosk ran the fix by itself ' : run.by ? run.by + ' approved the fix ' : found === 'nothing' ? 'A fix was asked for ' : 'A fix ran ') + miAt(run.began) +
        (found === 'nothing' ? ', but the kiosk server was ' + miBusy(run) + ', so ' + miNone(run) + '.' : MI_FOUND[found]) + (run.automatic || run.by ? '' : ' ' + MI_WHO_LOST + '.');
}

// The app closed it because the alarm was off. It knows when the alarm was last on, and not that it stayed quiet after
// that: nothing looks in closed hours or while the PC is off
function miQuietWords(inc) {
    const seen = miMs(inc.last_seen_at), at = miAt(inc.resolved_at), last = miAt(inc.last_seen_at);
    // "last on at 9:14 am", and for another day "last on Wed 9:14 am"
    return seen !== null && seen <= miMs(inc.resolved_at) ? 'The alarm was last on ' + (last.startsWith('on ') ? last.slice(3) : last) + '. ' + miUpper(at) + ' it was off, so the incident closed by itself.'
        : 'The alarm was off, so the incident closed by itself.';
}

// the one ending that names the fix: the server tells it as what ended the fault, by the rule of the fault emails (closing.byFix)
const miFixEnded = (inc) => miDone(inc) && !!inc.closing && inc.closing.byFix === true && miFound(miRun(inc)) === 'passed';

// A database outage whose end nobody saw: the PC was off or asleep when the database answered again, so the closing time
// of its incident is the last check that failed. No place gives it a length or calls that time its end
const miEndUnknown = (inc) => !!inc.closing && inc.closing.endKnown === false;

// A database outage that went on after a pause of the checks (closing.stillDown), or ''. Nothing is known about the time in
// the pause, so it says when the first check failed and that the database still did not answer when the checks went on
function miStillDown(inc) {
    const still = inc.closing && inc.closing.stillDown;
    if (!still) return '';
    const [[ended, since]] = still.pauses, n = still.pauses.length;
    return (still.since ? 'The first failed check was ' + miAt(still.since) + '. ' : '') + (n > 1 ? 'The checks paused ' + n + ' times after that, and each time they went on the database still did not answer. '
        : 'After ' + miClock(ended) + ' the checks paused, and ' + miAt(since) + ' the database still did not answer. ');
}

// how an incident ended: [kind, short label, sentence]
function miEnding(inc) {
    if (!miDone(inc)) {
        const over = inc.test || inc.detector === 'test' ? 'test' : miOver(inc), why = over === 'old' ? miWhyOld(inc) : null;
        return ['open', 'Still open', {
            test: 'This is a test incident, so nothing checks for it.',
            gone: 'The newest check did not find the fault any more.' + (inc.look === 'gone' ? ' When it stays that way, the incident closes by itself.' : ''),
            fixed: 'The checks after the fix passed. The incident closes once the next regular checks see it working too.',
            old: 'It was last found ' + miAt(inc.last_seen_at) + ' and has not been checked lately, so whether the fault is still there is not known.' + (why ? ' ' + why[0] : '')
        }[over] || 'The kiosk keeps checking, and what it finds is added to this file.'];
    }
    const end = miClosed(inc);
    if (inc.verdict !== 'false-alarm') return end;
    const closed = inc.closing && inc.closing.reason === 'false-alarm';
    return ['person', 'False alarm', end[2] + (closed ? '' : ' ' + (inc.verdict_by || 'A System Admin') + ' marked it as a false alarm ' + miAt(inc.verdict_at) + '.')];
}

function miClosed(inc) {
    const { reason, from } = inc.closing || {}, found = miFound(miRun(inc)), at = miAt(inc.resolved_at), still = miStillDown(inc);
    const by = inc.resolved_by && inc.resolved_by !== 'auto' ? inc.resolved_by : '';
    const sec = ((miMs(inc.resolved_at) || 0) - (miMs(from || inc.opened_at) || 0)) / 1000;
    // the time beside these words is the first opening, so the length of an incident that came back says where it starts
    const back = miMs(from || inc.opened_at) === miMs(inc.opened_at) ? '' : reason === 'database-back' ? ' after it went down again' : ' after it came back';
    const dur = still ? '' : (reason === 'database-back' && incidentLasted(inc)) || (sec >= 1 ? incidentShort(sec) : ''), after = !dur ? '' : back ? ' ' + dur + back : ' after ' + dur;
    const ran = found ? miRunWords(inc) + ' ' : '';
    if (miIsRestart(inc)) {
        const gap = miRestartGap(inc);
        return miRestartHeld(inc)
            ? ['itself', 'Started again by itself' + (gap ? ' after ' + gap : ''), 'startAll.js started the admin server again after it stopped by itself, and it was still running a minute later. No fix had to be run.']
            : ['person', 'Restart did not last', 'startAll.js started the admin server again, but it stopped again before a check could see it running for a minute, so this restart is not counted as fixed. If it keeps happening, read the error in the server window.'];
    }
    // the installer's own account: the step that failed, the database, and whether the nightly update tries it again
    if (miIsPutBack(inc)) return ['itself', 'Previous version back' + after, inc.explanation ? String(inc.explanation) : 'The installer put the previous version back.'];
    if (miEndUnknown(inc)) return ['itself', 'Closed, end time not known', still + 'The last failed check on record was ' + at + '. The database answered again later, and when is not known. No fix was run.'];
    if (reason === 'database-back' && still) return ['itself', 'Working again ' + at, still + 'It answered again ' + at + ', so the incident closed by itself. No fix was run.'];
    if (reason === 'database-back') return ['itself', 'Working again' + after, 'The database answered again, so the incident closed by itself. No fix was run.'];
    if (reason === 'detector-off') return ['person', 'Closed' + after, ran + 'Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone.'];
    if (reason === 'not-soon') return ['itself', 'Closed by itself' + after, ran + 'At the speed of the newest readings the disk would not be full soon enough for this alarm, so the incident closed by itself ' + at + '.'];
    if (by) {
        const did = reason === 'false-alarm' ? ' marked it as a false alarm ' + at + ', so the incident closed.' + (inc.verdict === 'false-alarm' ? '' : ' That mark was changed later.')
            : (reason === 'person' ? ' marked it as fixed ' : ' closed this incident ') + at + '.';
        return ['person', 'Closed by ' + by + after, ran + by + did];
    }
    if (reason === 'test') return ['itself', 'Closed by itself' + after, 'A test incident closes by itself after 10 minutes.'];
    if (reason !== 'quiet') return ['person', 'Closed' + after, ran + 'The incident closed ' + at + '. Why it closed is not recorded.'];
    if (miFixEnded(inc)) {
        const run = miRun(inc);
        return [run.automatic ? 'itself' : 'person', 'Closed' + after + (after ? ', with ' : ' with ') + (run.automatic ? 'an automatic fix' : run.by ? 'an approved fix' : 'a fix'), ran + miQuietWords(inc)];
    }
    const cannot = ' The app cannot say what ended the fault.';
    if (!found) return ['itself', 'Closed by itself' + after, miQuietWords(inc) + ' ' + miRunWords(inc) + cannot];
    // a fix was started here and it is not known that it ended the fault, so this ending never gets the green look
    return ['person', 'Closed' + after, ran + miQuietWords(inc) + cannot];
}

// the short version for one line: "a fix ran and its checks passed", "a false alarm"
// what the time of a closed incident is: without the word it reads as the time when the fault began
function miEndedAt(inc) {
    if (inc.verdict !== 'false-alarm' && (miIsRestart(inc) || miIsPutBack(inc))) return '';
    return miEndUnknown(inc) ? 'Last failed check ' : 'Ended ';
}
function miEndedHow(inc) {
    if (inc.verdict === 'false-alarm') return 'a false alarm';
    // the title of a restart already says what happened
    if (miIsRestart(inc)) return miRestartHeld(inc) ? 'the restart worked' : 'not counted as fixed';
    if (miIsPutBack(inc)) return 'the previous version is back';
    if (miEndUnknown(inc)) return 'when it ended is not known';
    if (inc.resolved_by && inc.resolved_by !== 'auto') return 'closed by ' + inc.resolved_by;
    return miFixEnded(inc) ? 'a fix ran and its checks passed' : 'the incident closed';
}

const miWaits = (fix) => { const { self } = miNext(fix); return self ? ' is set to run by itself' : self === null ? ' is ready' : ' waits for approval'; };
// What the playback calls the moment 5 minutes after an incident (pin: the stretch it shows). The closing of an outage
// whose end nobody saw is its last failed check. A row only tells that about its newest closing.
function miStopAfter(pin) {
    const inc = miIncident(pin.id), newest = inc && miMs(inc.resolved_at) === pin.closedAt;
    return '5 minutes after the ' + (!inc || (!newest && inc.detector === 'services' && inc.subject === 'database') ? 'closing time on record' : miEndUnknown(inc) ? 'last failed check' : 'incident closed') + '. ';
}

function miFixResult(inc, data) {
    const fix = miFix(inc, data);
    if (!fix) return inc.fixRun && inc.fixRun.earlier && miRanFix(inc.fixRun) ? 'A fix ran before it came back, and none since' : 'No fix ran' + miSinceBack(inc);
    if (fix.state === 'offer') return miTheFix(fix.label) + miWaits(fix);
    if (fix.state === 'running') return miTheFix(fix.label) + ' is running';
    if (fix.test) return 'Test: nothing was started';
    if (fix.dryRun) return 'Dry run: nothing was started';
    if (fix.found === 'nothing') return miUpper(miNone(fix)) + ', because the kiosk server was ' + miBusy(fix);
    const check = fix.check ? fix.check.state : '';
    const checked = check === 'verified' ? ' (its checks passed, level ' + maintenanceVerdict.fixLevel(fix.check) + ' of 5)'
        : check === 'checking' ? '' : fix.found === 'checks' ? ' (its checks failed)' : fix.found === 'unknown' ? ' (no clear result is recorded)' : '';
    return (fix.found === 'start' ? 'Fix recorded as failed: ' : 'Fix ran: ') + fix.label + (fix.automatic ? ', ran by itself' : fix.by ? ', approved by ' + fix.by : '') + checked;
}

// ---- what a fault means ----

// The feedback form asks for its questions once, when it opens. A tablet that opened it during the fault stays without them, also
// after the server gives them again, and no check sees that. Said until a day after the end. The other sentence
// is for the incident of all tablets; '' for every other incident
function miTabletsAfter(inc) {
    // the incident for all tablets is over with the first one that reports
    if (inc.detector === 'tablets' && inc.kind === 'all-offline' && !miDone(inc) && miLook(inc) === 'gone') return 'At least one tablet reports again. Each one that is still silent has an incident of its own.';
    const lost = inc.detector === 'path' && inc.subject === 'questions' && !inc.test && inc.verdict !== 'false-alarm' && !(miDone(inc) && Date.now() - miMs(inc.resolved_at) > MI_DAY);
    return lost ? 'Open the kiosk page again on each tablet where the questions are missing.' : '';
}

// one sentence for visitors: [while it is open, after it ended]
function miEffect(inc) {
    const e = miEv(inc), d = inc.detector, step = miStepOf(inc);
    const title = miSentence(incidentText(String(inc.title || 'Something needs a look')));
    if (d === 'path' && inc.subject === 'wall') return ['The page on the wall does not load its leaves. Visitors do not need it to sign off.', 'The page on the wall did not load its leaves. Visitors do not need it to sign off.'];
    if (miIsPhoto(inc)) return ['Visitors with a photo may not be able to sign off.' + (miRealNow().text ? '' : ' Without one it works.'), 'Visitors with a photo may not have been able to sign off.'];
    if (d === 'path' && e.state === 'warn') {
        const st = maintenanceVerdict.STEP[inc.subject];
        return [st && st.warn ? st.warn : title, title];
    }
    if (d === 'services' && inc.kind === 'slow') return ['Saving feedback is slower than usual.', 'Saving feedback was slower than usual.'];
    if (miIsKiosk(inc)) return ['The wall screen on the server PC cannot load its pages.', 'The wall screen on the server PC could not load its pages.'];
    if (miIsRestart(inc)) {
        const gap = miRestartGap(inc);
        return ['The tablets cannot reach the admin server, so visitors cannot give feedback.', 'The tablets could not reach the admin server' + (gap ? ' for ' + gap : '') + ', so visitors could not give feedback.'];
    }
    if (miIsPutBack(inc)) return ['The kiosk is stopped while the update runs, so visitors cannot give feedback.', 'The kiosk was stopped while the update ran, so visitors could not give feedback.'];
    if (step === 'start') return ['Visitors may not be able to start feedback on the tablets.', 'Visitors may not have been able to start feedback on the tablets.'];
    if (step === 'db') return ['Feedback from visitors may not be saved.', 'Feedback from visitors may not have been saved.'];
    if (step === 'questions') return ['The feedback form shows no questions.', 'The feedback form showed no questions.'];
    if (step === 'save') return ['Visitors may not be able to save their sign off.', 'Visitors may not have been able to save their sign off.'];
    if (step === 'mail') return ['Visitors may not get their email after feedback.', 'Visitors may not have got their email after feedback.'];
    if (d === 'tablets') {
        const name = e.name || (Array.isArray(e.names) && e.names.length ? miJoin(e.names.map(String)) : 'a tablet');
        return ['Visitors at ' + name + ' may not be able to give feedback.', 'Visitors at ' + name + ' may not have been able to give feedback.'];
    }
    if (d === 'disk') return ['The server PC disk is full or filling up.', 'The server PC disk was full or filling up.'];
    if (MI_PC.includes(d)) {
        const metric = INCIDENT_METRIC_LABEL[inc.subject] || INCIDENT_METRIC_LABEL[e.metric] || 'Hardware';
        return [metric + ' use on the server PC is higher than usual.', metric + ' use on the server PC was higher than usual.'];
    }
    if (d === 'logs') return ['The servers log more errors than usual.', 'The servers logged more errors than usual.'];
    if (d === 'test' || inc.test) return ['This is a test incident. It reports no fault.', 'This was a test incident. It reported no fault.'];
    return [title, title];
}

// The sign offs in the card of another fault: the last check, and beside it what is known about the sign offs of visitors
// (maintenanceVerdict.signOffs, the same answer as in the band). Red only while that answer warns, green only with nothing to say
const miRealNow = () => maintenanceVerdict.signOffs(mt.failed ? null : mt.overview, Date.now());
const miRealRow = (real) => (real.text ? [[real.warns ? 'bad' : 'off', real.text]] : []);
function miSignOffRow(more = '') {
    const real = miRealNow();
    return real.warns ? ['bad', real.text + more] : [real.text ? 'off' : 'ok', 'The latest sign off checks passed.' + (real.text && ' ' + real.text) + more];
}

// what a person still has to do at the tablets after a fault that is over, or ''
const miAtTablets = (inc) => (inc.detector === 'path' ? miTabletsAfter(inc) : '');

// The one sentence of a fault that is over, or that ended while its panel was open. When only System Health saw the kiosk server
// answer, nobody looks for the fault, so nothing says when its incident closes
function miOverSays(inc) {
    if (miDone(inc)) { const end = miEnding(inc); return end[1] + '. ' + end[2]; }
    const wait = Number((incidentsStatus || {}).clearAfterMinutes);
    return 'Nothing to do for this fault: the newest check did not find it any more.' + (inc.look !== 'gone' ? '' : ' The incident closes by itself ' + (wait > 0 ? 'once it has stayed away for ' + incidentWait(wait) : 'when it stays that way') + '.') + (miTabletsAfter(inc) ? ' ' + miTabletsAfter(inc) : '');
}

// the lines under "What it means": the effect, then what else the last path check says
function miEffectRows(inc, short) {
    const done = miDone(inc), pair = miEffect(inc), over = !done && miOver(inc);
    // a false alarm did not happen, so the effect of its fault is only what the alarm said
    const rows = done && inc.verdict === 'false-alarm' ? [['off', 'It was marked as a false alarm. The alarm said: "' + pair[1] + '"']] : [['bad', done || over ? pair[1] : pair[0]]];
    if (over === 'old') {
        const why = miWhyOld(inc);
        rows.push(['off', 'It was last found ' + miAt(inc.last_seen_at) + ' and has not been checked lately, so whether it is still there is not known.' + (why ? ' ' + why[0] : '')]);
        if (why && why[1]) rows.push(['info', why[1]]);
    }
    if (over === 'gone') rows.push(['ok', miOverSays(inc).replace('Nothing to do for this fault: the newest check did not find it', 'The newest check did not find the fault')]);
    if (done || over || short) return rows;
    const run = mt.overview && !mt.failed ? mt.overview.lastRun : null;
    const steps = run && Array.isArray(run.steps) ? run.steps : [];
    const real = miRealNow(), passed = steps.length > 0 && ['start', 'questions', 'save'].every((key) => steps.some((x) => x.key === key && x.state === 'ok'));
    if (inc.detector === 'path') {
        const mine = steps.find((x) => x.key === inc.subject);
        if (!mine || mine.state === 'ok') return rows.concat(miRealRow(real));
        const things = (state) => steps.filter((x) => x.state === state && x.key !== inc.subject).map((x) => MI_THING[x.key]).filter(Boolean);
        // the save of the check says nothing about the sign offs of visitors while those were not saved, or are not known
        const off = things('skipped'), ok = things('ok').filter((thing) => !real.text || thing !== MI_THING.save);
        if (off.length) rows.push(['off', miUpper(miJoin(off)) + ' cannot be checked while this step fails.']);
        else if (ok.length) rows.push(['ok', 'Still working: ' + miJoin(ok) + '.']);
        if (real.n || !off.length) rows.push(...miRealRow(real));
    } else if (passed && miIsKiosk(inc)) {
        rows.push(miSignOffRow(' The tablets use the main server, not the kiosk server.'));
    } else if (passed && (MI_PC.includes(inc.detector) || inc.detector === 'logs' || inc.detector === 'test')) {
        rows.push(miSignOffRow());
    } else rows.push(...miRealRow(real));
    return rows;
}

// the reading that raised the incident, in one line
function miFlag(inc) {
    const e = miEv(inc), runs = Number(e.runs) || 0;
    if (inc.detector === 'path') {
        const st = maintenanceVerdict.STEP[inc.subject];
        return [st ? st.label.toLowerCase() : inc.subject === 'wall' ? 'wall screen' : 'visitor path', miLower(miNoStop(e.summary)), runs > 1 ? runs + ' failed checks in a row' : ''].filter(Boolean).join(', ');
    }
    if (inc.detector === 'services' && inc.kind === 'down') {
        const name = miLower(INCIDENT_SERVICE_LABEL[inc.subject] || 'The service');
        const still = inc.closing && inc.closing.stillDown;
        // the check knows more than that nothing answered, for example that the server cannot be reached
        if (inc.subject === 'email' && e.summary) return ['mail', miLower(miNoStop(incidentText(String(e.summary)))), runs > 1 ? runs + ' failed checks in a row' : ''].filter(Boolean).join(', ');
        if (incidentIsNumber(e.times)) return name + (e.until ? ' came and went until ' + miClock(e.until) : ' comes and goes') + ': it did not answer ' + e.times + ' times, ' + (e.awaySeconds ? 'about ' + incidentShort(e.awaySeconds) + ' together' : 'how long is not known');
        // how long is not known for these two: nobody saw the end, or the checks paused in the middle
        if (e.until && e.endKnown === false) return name + ' did not answer, ' + (runs > 1 ? runs + ' failed checks in a row, the last ' : 'one failed check ') + miAt(e.until);
        if (e.until && still) return name + ' did not answer' + (still.since ? ' ' + miAt(still.since) : '') + ', and answered again ' + miAt(e.until);
        if (e.until && Number.isFinite(Number(e.minutes))) return name + ' did not answer for ' + (incidentLasted(inc) || incidentShort(Number(e.minutes) * 60)) + ', until ' + miClock(e.until);
        return name + ' does not answer' + (runs > 1 ? ', ' + runs + ' failed checks in a row' : '');
    }
    if (miIsRestart(inc)) {
        const how = e.signal ? 'signal ' + e.signal : incidentIsNumber(e.code) ? 'exit code ' + e.code : '', gap = miRestartGap(inc);
        return 'the admin server stopped by itself' + (how ? ' with ' + how : '') + ', and startAll.js started it again' + (gap ? ' ' + gap + ' later' : '');
    }
    const tiles = incidentFacts(inc).slice(0, 2).map((t) => miLower(String(t.label)) + ' ' + String(t.value));
    return tiles.length ? tiles.join(', ') : miNoStop(incidentText(String(inc.title || '')));
}

// ---- the pieces of the fault panel ----

// what it means for the visitors, in one row under the title
const MI_EFFECT_ICON = { bad: 'cross', off: 'minus', ok: 'check', info: 'info' };
const miEffectHtml = (rows) => '<ul class="mt-eff" aria-label="What it means">' +
    rows.map(([kind, text]) => '<li class="is-' + kind + '">' + uiIcon(MI_EFFECT_ICON[kind], 13) + '<span>' + miEsc(text) + '</span></li>').join('') + '</ul>';

function miFlagHtml(inc) {
    const again = miDone(inc) ? '' : '<button type="button" class="mt-btn" data-act="again"' + (mt.checking ? ' disabled>Checking' : '>Check again') + '</button>';
    return '<div class="mt-flag' + (miDone(inc) ? ' is-past' : '') + '"><span><b>Flagged:</b> ' + miT(miFlag(inc)) + '</span>' + again + '</div>';
}

// Another open incident on a part this incident's part cannot work without (the required lines of the one table,
// maintenanceDependencies.providers). Only a hint to look there first: both stay open and keep their own tone
const miReal = (i) => !!i && !i.test && i.detector !== 'test' && i.verdict !== 'false-alarm';
function miLinkedHtml(inc) {
    if (miDone(inc) || !miReal(inc)) return '';
    const part = miPartOf(inc);
    if (!part) return '';
    const needs = maintenanceDependencies.providers(part);
    const linked = miOpen().filter((i) => i !== inc && miReal(i) && needs.includes(miPartDown(i)));
    if (!linked.length) return '';
    const name = (p) => maintenanceDependencies.PARTS[p].name.toLowerCase();
    return '<p class="mt-soft"><b>May be caused by:</b> ' + linked.map((i) => '<button type="button" class="ui-link" data-act="open-inc" data-inc="' + miEsc(i.id) + '">' +
        miT(miNoStop(i.title || 'Incident #' + i.id)) + '</button>').join(', ') + '. The ' + miEsc(name(part)) + ' cannot work without the ' +
        miEsc(needs.filter((p) => linked.some((i) => miPartDown(i) === p)).map(name).join(' or the ')) + ', so look there first. This closes no incident.</p>';
}

function miCauseHtml(cause) {
    const low = cause.likelihood === 'low';
    return '<div class="mt-cause"><span class="mt-likely' + (low ? ' is-low' : '') + '">' + (INCIDENT_LIKELY[cause.likelihood] || 'Possible') + '</span><span>' + miT(cause.cause) + '</span></div>';
}

function miCauses(inc) {
    const advice = inc.advice;
    return advice && Array.isArray(advice.causes) ? advice.causes.filter((c) => c && c.cause).slice(0, 3) : [];
}

// whether the page may offer the AI adviser: it is switched on, and System Health does not say that its model is not running
const miAiHere = () => incidentsAdvisorOn && !(mt.health || []).some((c) => c && c.key === 'ollama' && c.status === 'down');

// The rules have answered a burst of errors already (maintenanceBurst.js), and their general causes can say something else than that answer
const miAnswered = (inc, data) => (data ? !!data.burst : inc.kind === 'burst') && !(inc.advice && inc.advice.source === 'llm');
function miAdviserHtml(inc) {
    const answered = miAnswered(inc, miData(inc.id));
    if (answered && (!miAiHere() || miDone(inc))) return '';
    const advice = answered ? null : inc.advice, done = miDone(inc), on = miAiHere(), causes = miCauses(inc);
    let inner;
    if (inc.adviceBusy) inner = '<div class="mt-looking"><i></i>' + (advice ? 'Asking again' : 'Looking at the readings and earlier incidents like this one') + '</div>';
    else if (advice && causes.length) inner = (advice.summary ? '<p>' + miT(advice.summary) + '</p>' : '') + causes.map(miCauseHtml).join('') + incidentAiNote(advice);
    else if (advice) inner = '<div class="mt-none"><b>No likely cause found</b><span>' + (advice.summary ? miT(advice.summary) : 'Nothing in the readings or the earlier incidents explains this.') + '</span></div>' + incidentAiNote(advice);
    else if (done) inner = '<p class="mt-soft">No advice was given for this one.</p>';
    // AI off or not running: the built in rules still answer
    else if (!on) inner = '<p class="mt-soft">Fixed rules look at the readings and at earlier incidents like this one.</p><div class="mt-btns"><button type="button" class="mt-btn" data-act="ask">Get advice from the rules</button></div>';
    else inner = '<p class="mt-soft">' + (answered ? 'There is no answer from the AI adviser yet.' : 'The AI adviser has not looked at this one yet.') + '</p><div class="mt-btns"><button type="button" class="mt-btn" data-act="ask">Ask the AI adviser</button></div>';
    const again = advice && !done && on && !inc.adviceBusy ? '<button type="button" class="ui-link" data-act="ask">' + (advice.source === 'llm' ? 'Ask again' : 'Ask the AI adviser') + '</button>' : '';
    // the box is titled by where its advice came from, not by the feature
    const fromAi = advice ? advice.source === 'llm' : on;
    const from = advice ? (fromAi ? 'From the local AI' + (advice.model ? ' (' + advice.model + ')' : '') : 'From the built in rules' + (advice.fallbackReason ? ' (' + advice.fallbackReason + ')' : '')) + ', ' + miClock(advice.at) : '';
    return '<div class="mt-adv' + (advice || inc.adviceBusy ? '' : ' is-ask') + '"><div class="mt-adv-head"' + (from ? ' title="' + miEsc(from) + '"' : '') + '>' + uiIcon(fromAi ? 'brain' : 'clipboard', 14) + '<b>' + (fromAi ? 'AI adviser' : 'Advice from rules') + '</b>' + again + '</div>' + inner + '</div>';
}

// what the steps begin with can only say what visitors meet, and the panel says that above them
function miStepsOf(data, afterFail) {
    const help = data && data.help;
    if (!help) return '';
    const fallback = help.fallback && Array.isArray(help.fallback.steps) && help.fallback.steps.length ? help.fallback.steps : null;
    return incidentStepsList((afterFail && fallback ? fallback : Array.isArray(help.steps) ? help.steps : []).filter((step) => !step || step.means !== true), true, data.incident ? data.incident.id : '');
}
// the card of a silent tablet stands in the incident file too, '' for every other help
const miCardOf = (data) => (data && data.help && (data.help.steps || []).some((step) => step && step.cases) ? miStepsOf(data, false) : '');

// under a start or checks that failed: what a person can try, and when the fix runs again by itself (fix null: it does not)
function miNextHtml(steps, fix) {
    const next = fix ? miNextOr(fix, '') : '';
    return (steps ? '<div class="mt-next"><h5>What to try next</h5>' + steps + '</div>' : '') + (next ? '<p>' + miEsc(next) + '</p>' : '');
}

// the fix block: a false alarm, how a closed one ended, a fix that runs, failed, ran or waits, or nothing to run
function miFixHtml(inc, data) {
    const done = miDone(inc), admin = incidentsIsAdmin(), fix = miFix(inc, data);
    const badge = () => '<span class="mt-ran">' + uiIcon('check', 12) + miEsc(fix.dryRun ? 'Dry run' : fix.automatic ? (fix.found === 'nothing' ? 'By itself, nothing started' : 'Fix ran by itself') : fix.by ? 'Approved by ' + fix.by : fix.found === 'nothing' ? 'Nothing started' : 'Fix ran') + '</span>';
    if (inc.verdict === 'false-alarm') {
        return '<div class="mt-do"><p><b>Marked as a false alarm</b> by ' + miEsc(inc.verdict_by || 'a System Admin') + ' ' + miEsc(miAt(inc.verdict_at)) + '.</p></div>';
    }
    if (done) {
        const end = miEnding(inc), passed = !!fix && fix.found === 'passed';
        return '<div class="mt-do"' + (end[0] === 'itself' || miFixEnded(inc) ? ' data-s="done"' : '') + '>' + (fix && fix.found ? badge() : '') + '<p><b>' + miEsc(end[1]) + '.</b></p><p>' +
            miEsc(end[2] + (passed && fix.check ? ' Checked after the fix: ' + maintenanceVerdict.fixProof(fix.check) : '')) + '</p>' + (miTabletsAfter(inc) ? '<p><b>' + miTabletsAfter(inc) + '</b></p>' : '') + '</div>';
    }
    if (fix && fix.state === 'running') {
        return '<div class="mt-do">' + badge() + '<p>' + miEsc(miTheFix(fix.label)) + ' is running. This takes about 30 seconds.</p><div class="mt-bar"><u></u></div></div>';
    }
    if (fix && fix.state === 'failed') {
        const steps = miStepsOf(data, true);
        const again = admin && inc.fix ? '<div class="mt-btns"><button type="button" class="mt-btn" data-act="approve">Try again</button></div>' : '';
        return '<div class="mt-do" data-s="bad">' + badge() + '<p><b>' + (fix.found === 'start' ? 'The start is recorded as failed.' : 'Fix ran, but no clear result is recorded.') + '</b> ' + miEsc(miTheFix(fix.label)) + ' ran ' + miEsc(miAt(fix.at)) + '.' + (fix.message ? ' ' + miT(miSentence(fix.message)) : '') + '</p>' +
            miNextHtml(steps, fix) + again + miProcedureHtml(fix) + '</div>';
    }
    const approve = admin && fix ? '<div class="mt-btns"><button type="button" class="mt-btn is-main" data-act="approve">' + (fix.test ? 'Approve' : 'Approve and start') + '</button></div>' : '';
    const check = miFixCheck(fix), down = miDownAgain(check);
    if (check && (check.state === 'not-verified' || down)) {
        const steps = miStepsOf(data, true);
        const again = admin && inc.fix ? '<div class="mt-btns"><button type="button" class="mt-btn" data-act="approve">Try again</button></div>' : '';
        const what = down ? 'The check ' + miEsc(miAt(new Date(down).toISOString())) + ' got no answer from it.' : check.service ? 'The kiosk server answers, but the wall page or its data does not load from it.' : 'The kiosk server did not answer every time.';
        return '<div class="mt-do" data-s="bad">' + badge() + (down ? '<p><b>The kiosk server stopped answering again.</b> ' + (check.state === 'verified' ? 'The checks after ' + miEsc(miFixSays(fix.label)) + ' had passed ' : 'It answered the checks after ' + miEsc(miFixSays(fix.label)) + ' ') + miEsc(miAt(check.at)) + '. ' : fix.found === 'nothing' ? '<p><b>' + miUpper(miNone(fix)) + ', and the checks after that failed.</b> The kiosk server was ' + miBusy(fix) + ' ' + miEsc(miAt(fix.at)) + '. ' : fix.sure ? '<p><b>Fix ran, but the checks after it failed.</b> ' + miEsc(miTheFix(fix.label)) + ' ran ' + miEsc(miAt(fix.at)) + '. ' : '<p><b>The checks after it failed.</b> ' + MI_START_LOST + ' ') + what + '</p>' +
            miNextHtml(steps, check.service && !down ? null : fix) + again + miProcedureHtml(fix) + '</div>';
    }
    if (check && check.state === 'checking') {
        return '<div class="mt-do">' + badge() + '<p>' + (fix.found === 'nothing' ? miEsc(miDid(fix)) : miEsc(miTheFix(fix.label)) + ' started') + miEsc('. Checking that the kiosk server answers and serves the wall page and its data, then a test sign off, up to 2 minutes.') + '</p><div class="mt-bar"><u></u></div></div>';
    }
    if (fix && fix.state === 'started') {
        const passed = check && check.state === 'verified' ? ' Checked after it: ' + miEsc(maintenanceVerdict.fixProof(check)) : '';
        let text;
        if (fix.test) text = '<p><b>Test: nothing was started.</b> On a real incident ' + miEsc(miFixSays(fix.label)) + ' would run now.</p>';
        else if (fix.dryRun) text = '<p><b>Dry run: nothing was started.</b> This PC only writes down what it would run by itself.' + (inc.fix ? ' ' + miEsc(miNextWords(fix, admin)) + '</p>' + approve : '</p>');
        else if (fix.found === 'nothing') text = '<p><b>' + miUpper(miNone(fix)) + ': the kiosk server was ' + miBusy(fix) + '.</b>' + passed + ' The incident closes once the next health checks see it working, usually within ' + fix.minutes + ' minutes.</p>';
        else if (passed && !fix.sure) text = '<p><b>The checks after it passed.</b> ' + MI_START_LOST + passed + ' The incident closes once the next health checks see it working too, usually within ' + fix.minutes + ' minutes.</p>';
        else if (passed) text = '<p><b>Fix worked.</b> ' + miEsc(miTheFix(fix.label)) + ' ran ' + miEsc(miAt(fix.at)) + '.' + passed + ' The incident closes once the next health checks see it too, usually within ' + fix.minutes + ' minutes.</p>';
        else text = '<p><b>Fix ran.</b> ' + miEsc(miTheFix(fix.label)) + ' finished ' + miEsc(miAt(fix.at)) + '. The incident closes once the next checks see it working, usually within ' + fix.minutes + ' minutes.</p>';
        // only a fix that ran gets the green box
        return '<div class="mt-do"' + (fix.found === 'nothing' || !fix.sure ? '' : ' data-s="done"') + '>' + badge() + text + '</div>';
    }
    // the fault is over, and somebody still has to go to the tablets: every other one that is over has no box (miFaultView)
    if (miLook(inc) === 'gone') {
        return '<div class="mt-do"><p class="mt-go-q">Look at each tablet</p><p class="mt-go-why">' + miAtTablets(inc) + ' The newest check did not find the fault any more.' + (inc.look === 'gone' ? ' When it stays that way, the incident closes by itself.' : '') + '</p></div>';
    }
    if (miTabletRests(inc)) return '<div class="mt-do"><p class="mt-go-q">Nothing to do now</p><p class="mt-go-why">What to do stands here again when a check finds the tablet silent.</p></div>';
    if (fix && fix.state === 'offer') {
        let say = miNextWords(fix, admin);
        if (fix.test) say += admin ? ' This is a test incident, so approving it starts nothing.' : ' This is a test incident, so nothing is started.';
        if (fix.last && fix.last.at && !(fix.limits && fix.limits.stop === 'tries')) say += ' The incident is still open after the run ' + miAt(fix.last.at) + '.';
        if (miNext(fix).self) say += ' At most ' + fix.limits.max + ' runs by itself on this incident: ' + fix.limits.left + ' left.';
        return '<div class="mt-do"><p class="mt-go-q">' + miEsc(fix.label) + '</p><p class="mt-go-why">' + miEsc(say) + '</p>' + approve + miProcedureHtml(fix) + '</div>';
    }
    // whether a fix can run is only known from the incident's own detail, which comes a moment after its row
    if (!data) {
        const entry = incidentsDetail.get(String(inc.id));
        return '<div class="mt-do"><p class="mt-go-why">' + (entry && entry.error ? 'The details of this incident could not be read. Reload the page to try again.' : 'Reading the incident.') + '</p></div>';
    }
    const steps = miStepsOf(data, false);
    // the steps say by themselves what to do
    if (steps && !data.fixKind) return '<div class="mt-do"><div class="mt-next">' + steps + '</div></div>';
    return '<div class="mt-do"><p class="mt-go-q">' + (steps ? 'What to try' : 'A person has to look at this one') + '</p><p class="mt-go-why">' + (data.fixKind
        ? 'Fixes are switched off, so nothing starts by itself. A System Admin can switch them on in Detection settings.' : 'No fix can run for this one, so a person has to do it.') + '</p>' + (steps ? '<div class="mt-next">' + steps + '</div>' : '') + '</div>';
}

// what happens next, for the panel: a System Admin reads there that a fix which needs an approval waits for them
const miNextWords = (fix, admin) => (admin && (fix.automation !== 'on' || fix.mode === 'ask' || fix.test) ? 'Fixes need approval, so it waits for you.' : miUpper(miNext(fix).say('it')));

// "How this fix works": the rules the fix runs under, from the server's fixProcedure (fixes.js). Folded, read only.
function miProcedureHtml(fix) {
    const p = fix && fix.procedure;
    if (!p) return '';
    const list = (items, tag) => '<' + tag + '>' + (items || []).map((t) => '<li>' + miEsc(t) + '</li>').join('') + '</' + tag + '>';
    const row = (term, body) => '<dt>' + miEsc(term) + '</dt><dd>' + body + '</dd>';
    return '<details class="mt-proc"><summary>How this fix works</summary><dl>' +
        row('Runs on', miEsc(p.runsOn)) + row('Who can run it', miEsc(p.who)) +
        row('Before an approval runs', list(p.byHand, 'ul')) + row('Before it runs by itself', list(p.byItself, 'ul')) +
        row('Steps', list(p.steps, 'ol')) + row('Check after', miEsc(p.check)) + row('Time limit', miEsc(p.timeLimit)) +
        row('Tries', miEsc(p.tries)) + row('Wait between tries', miEsc(p.wait)) + row('When it gives up', miEsc(p.givesUp)) +
        row('Undo', miEsc(p.undo)) + '</dl></details>';
}

function miFalseHint(inc) {
    const base = 'Marks this as a false alarm and closes it.';
    if (inc.test || inc.detector === 'test') return base;
    const label = INCIDENT_DETECTOR_LABEL[inc.detector] || 'this detector';
    if (incidentsStatus && incidentsStatus.learnFromVerdicts === false) return base + ' Learning from false alarms is off, so "' + label + '" stays the same.';
    return base + ' A few false alarms in a row make "' + label + '" less sensitive.';
}

// whether the open panel is about this incident. A question about one goes away when Back or Forward opened another
const miPanelShows = (id) => incidentsPageOpen() && mi.faultId === String(id);

// it closes the incident and cannot be taken back on the page, so one slip of the finger is not enough
async function miAskFalse(id, el) {
    const inc = incidentFind(id), still = () => miPanelShows(id);
    if (!inc || !(await uiConfirm({
        title: 'Mark this as a false alarm?', confirmText: 'False alarm', still,
        message: '"' + miNoStop(incidentText(String(inc.title || 'Incident #' + id))) + '", found ' + miAt(inc.opened_at) + '.\n' + miFalseHint(inc) + ' Choose it only when nothing was wrong.'
    }))) return;
    if (!still()) { showNotification('Nothing was changed, because the page does not show this incident any more.', 'warning'); return; }
    // the panel can be drawn again behind the window; the keyboard waits for the button that is there now
    const button = el && !el.isConnected ? document.querySelector('#mt-fault [data-act="false"]') : el;
    incidentAction(id, 'verdict', button, { verdict: 'false-alarm' });
    if (button && button.disabled) giveKeyboard(button);
}

// ---- the fault panel ----

function miShell() {
    const fault = document.getElementById('mt-fault');
    if (!fault || fault.dataset.built) return fault;
    fault.dataset.built = '1';
    fault.innerHTML = '<div class="mt-fault-head"><span class="mt-fault-tag" id="mt-f-tag"></span><button type="button" class="mt-x" data-act="hide-fault" aria-label="Close this panel">' + uiIcon('close', 14) +
        '</button><strong id="mt-f-title"></strong><span class="mt-fault-sub" id="mt-f-sub"></span><p class="ui-sr-only" id="mt-f-say" role="status"></p></div><div class="mt-fault-body" id="mt-f-body"></div><div class="mt-fault-foot" id="mt-f-foot"></div>';
    return fault;
}

function miPanelParts() {
    return ['tag', 'title', 'sub', 'body', 'foot'].reduce((out, k) => { out[k] = document.getElementById('mt-f-' + k); return out; }, {});
}

// the checks after a real start. A test and a dry run started nothing, so nothing is checked after them
const miFixCheck = (fix) => (fix && fix.state === 'started' && !fix.test && !fix.dryRun ? fix.check : null);

// the small line over the fix block: what the block is about
function miFixTopic(inc, fix) {
    if (miDone(inc)) return 'How it ended';
    if (!fix || fix.state === 'offer') return 'Your next step';
    const check = miFixCheck(fix);
    return fix.state === 'running' || (check && check.state === 'checking') ? 'Being fixed' : 'What happened';
}

// The panel of a fault that is over is small (.is-over). One that gets small while somebody is at the page keeps its height and its
// links stay where they were, so nothing moves to where they are about to press. It takes its small form when nobody has moved,
// pressed or typed for a while. now: { key, small, box }, or null for a panel about something else. paint writes the body
function miHoldPanel(fault, now, paint) {
    const was = mi.view, small = !!now && now.small, foot = miPanelParts().foot;
    const hold = small && !!was && was.key === now.key && (!was.small || !!fault.style.minHeight) && !mi.pop && !fault.hidden && Date.now() - mi.moved < MI_STILL_MS;
    const first = hold && !was.small, top = first ? foot.offsetTop : 0;
    if (first) fault.style.minHeight = fault.offsetHeight + 'px';
    if (!hold) fault.style.minHeight = foot.style.transform = '';
    fault.classList.toggle('is-over', small && !hold);
    mi.view = now;
    if (paint) paint();
    if (first) foot.style.transform = 'translateY(' + (top - foot.offsetTop) + 'px)';
}

function miFaultView(fault) {
    const key = mi.faultId, inc = miIncident(key), data = miData(key), P = miPanelParts();
    if (!inc) {
        miHoldPanel(fault, null);
        const entry = incidentsDetail.get(key);
        fault.dataset.tone = 'amber';
        fault.classList.remove('is-failed');
        miSet(P.tag, '<i></i>Incident');
        miText(P.title, 'Incident #' + key);
        miText(P.sub, '');
        miSet(P.body, '<section class="mt-sec"><p class="mt-soft">' + (entry && entry.error ? 'This incident could not be read. It may have been removed.' : 'Reading the incident.') + '</p></section>');
        miSet(P.foot, '');
        return;
    }
    const done = miDone(inc), fix = miFix(inc, data);
    const failed = !done && !!fix && fix.state === 'failed';
    const busy = !!fix && fix.state === 'running';
    const look = miOver(inc);
    let tag = look === 'fixed' ? 'Fix ran, checks passed' : miIsOver(inc) ? 'Fault is over' : look === 'gone' ? 'Not found any more' : look ? 'Not checked lately' : 'Fault found';
    if (done) tag = inc.verdict === 'false-alarm' ? 'False alarm' : miFixEnded(inc) ? 'Fix ran, checks passed' : 'Closed';
    else if (inc.test || inc.detector === 'test') tag = 'Test incident';
    if (done && miIsRestart(inc) && inc.verdict !== 'false-alarm') tag = miRestartHeld(inc) ? 'Started again by itself' : 'Restart did not last';
    if (done && miIsPutBack(inc) && inc.verdict !== 'false-alarm') tag = 'Previous version back';
    fault.dataset.tone = done ? (miIsRestart(inc) && !miRestartHeld(inc) && inc.verdict !== 'false-alarm' ? 'amber' : 'green') : look ? 'grey' : inc.severity === 'critical' ? 'red' : 'amber';
    fault.classList.toggle('is-failed', failed);
    miSet(P.tag, '<i></i>' + tag);
    miText(P.title, incidentText(String(inc.title || 'Incident #' + key)));
    const seen = Number(inc.occurrences) || 0;
    miText(P.sub, (done ? (miEndUnknown(inc) ? 'Last failed check ' : 'Closed ') + miAt(inc.resolved_at) : 'Found ' + miAt(inc.opened_at)) + (seen > 1 ? ', seen ' + miTimes(seen) + (miIsOver(inc) && miMs(inc.last_seen_at) ? ', last ' + miAt(inc.last_seen_at) : '') + '.' : '.'));
    const canFalse = incidentsIsAdmin() && !inc.verdict && !done && !busy;
    miSet(P.foot, '<div class="mt-foot-links">' + (typeof rfCameFrom === 'function' && rfCameFrom(key) ? '<button type="button" class="ui-link" data-act="to-signoff" data-key="' + miEsc(rfCameFrom(key)) + '">Back to the sign off</button>' : '') + '<button type="button" class="ui-link" data-act="file">Open the incident file</button>' + miTwinButton(inc, 'ui-link') +
        (canFalse ? '<button type="button" class="ui-link mt-false" data-act="false" title="' + miEsc(miFalseHint(inc)) + '">False alarm</button>' : '') + '</div>');
    // Over: what it meant for visitors, and one sentence, or the box when a fix ran or something is left to do at the tablets.
    // The old causes are in the incident file. One that closes while it is shown like this stays small
    const was = mi.view && mi.view.key === key && !mi.pop ? mi.view : {}, small = done ? !!was.small : miIsOver(inc), box = done ? !!was.box : look === 'fixed' || !!miAtTablets(inc);
    const from = typeof keyboardHolder === 'function' ? keyboardHolder() : document.activeElement, inside = !!from && fault.contains(from);
    miHoldPanel(fault, { key, small, box }, () => {
        // a false alarm and a test did nothing to a visitor
        const meant = inc.test || inc.verdict === 'false-alarm' ? [] : miEffectRows(inc, true).slice(0, 1);
        if (small) miSet(P.body, box ? (meant.length ? miEffectHtml(meant) : '') + '<div class="mt-todo"><div class="mt-go"><p class="mt-go-k">' + miFixTopic(inc, fix) + '</p>' + miFixHtml(inc, data) + '</div></div>' : miEffectHtml([...meant, ['ok', miOverSays(inc)]]));
    });
    // A burst of errors has an answer of its own (maintenanceBurst.js). An older server sends none, and then its steps are drawn as
    // before. It is asked for again every minute, also while nothing is left to do: the next check can find a fault that left no line yet
    const burst = typeof maintenanceBurst !== 'undefined' ? maintenanceBurst.parts(key, data) : null;
    if (small) {
        if (inside && !fault.contains(document.activeElement)) miGoToPanel();
        return;
    }
    // One step on the left, what is known on the right. An incident of a slow database has its own step by step help
    // (maintenanceGuide.js), which takes the place of "What to try" and of the flagged line. It is worked out first,
    // because it can put a newer guide into data
    const guide = burst || (typeof maintenanceGuide !== 'undefined' ? maintenanceGuide.parts(key, data) : { next: '', found: '', all: '', note: '' });
    const fixBlock = !done && !fix && (guide.next || look === 'gone') ? '' : '<div class="mt-go"><p class="mt-go-k">' + miFixTopic(inc, fix) + '</p>' + miFixHtml(inc, data) + '</div>';
    miSet(P.body, miEffectHtml(miEffectRows(inc, failed)) + '<div class="mt-todo">' + withItSupport(fixBlock + guide.next + guide.note, undefined, inc.test) + '</div>' +
        '<div class="mt-known">' + (guide.found || '<h4>What was found</h4>' + miFlagHtml(inc)) + miLinkedHtml(inc) + miAdviserHtml(inc) + '</div>' + guide.all);
}

// the panel of something with no open incident: what it is, what its check says and its last fault
function miCalmView(fault, w) {
    const P = miPanelParts(), since = Date.now() - 7 * MI_DAY;
    fault.dataset.tone = w.tone;
    fault.classList.remove('is-failed');
    miSet(P.tag, '<i></i>' + w.tag);
    miText(P.title, w.title);
    miText(P.sub, w.sub);
    const again = '<button type="button" class="mt-btn" data-act="again"' + (mt.checking ? ' disabled>Checking' : '>Check again') + '</button>';
    const last = incidentsList.filter((i) => miDone(i) && w.mine(i) && (miMs(i.resolved_at) || 0) >= since)
        .sort((a, b) => (miMs(b.resolved_at) || 0) - (miMs(a.resolved_at) || 0))[0];
    const past = !incidentsLoadedAt ? '' : last
        ? '<p class="mt-soft">Last fault: <button type="button" class="ui-link" data-act="open-inc" data-inc="' + miEsc(last.id) + '">' + miT(miNoStop(last.title)) + '</button>, ' + miEndedAt(last).toLowerCase() + miEsc(miClock(last.resolved_at)) + ', ' + miEsc(miEndedHow(last)) + '.</p>'
        : '<p class="mt-soft">' + miEsc(miNoPastFault()) + '</p>';
    miSet(P.body, '<div class="mt-todo"><h4>' + w.heading + '</h4><p>' + miEsc(w.about) + '</p></div><div class="mt-known"><div class="mt-flag"><span>' + w.flag + '</span>' + again + '</div>' + past + '</div>');
    miSet(P.foot, w.link ? '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="' + w.link[0] + '">' + w.link[1] + '</button></div>' : '');
}

// one of the five steps with no open incident
const MI_STEP_TAG = { ok: ['green', 'Check passed'], warn: ['amber', 'Needs a look'], fail: ['red', 'Check failed'], closed: ['grey', 'Closed'], idle: ['grey', 'Not checked'] };
function miStepView(fault) {
    const key = mi.step, card = mtStepCards().find((c) => c.key === key), run = !mt.failed && mt.overview && mt.overview.lastRun;
    // the check of this step passed, and the card is grey because of the sign offs of visitors
    const [tone, tag] = card.passed && card.s === 'idle' ? ['grey', 'Check passed'] : MI_STEP_TAG[card.s];
    // the check's own sentence can begin with the short words of the step: "3 questions load, 12 ms"
    const seen = card.title, same = seen.toLowerCase().startsWith(card.text.toLowerCase());
    const more = same ? seen.slice(card.text.length) : seen && '. ' + seen;
    miCalmView(fault, {
        tone, tag, title: card.name,
        sub: run && miMs(run.at) !== null ? 'Last checked ' + miAt(run.at) + '.' : '',
        heading: 'What this step checks', about: maintenanceVerdict.ABOUT[key],
        flag: '<b>' + miEsc(card.text) + '</b>' + miEsc(miNoStop(more)) + '.',
        mine: (i) => miStepOf(i) === key,
        link: key === 'start' && card.s === 'closed' ? ['hours', 'Open Operating Hours'] : null
    });
}

// a box of the map with no open incident
function miPartView(fault) {
    const id = mi.part, N = MT_NODES[id];
    const o = mt.failed ? null : mt.overview;
    const nodes = maintenanceVerdict.nodes(o, mt.health);
    // the Database box is not called working while the database is not answering, the same as on the map
    if (typeof maintenanceLocal !== 'undefined') maintenanceLocal.tone(nodes, mt.local, mt.localMode);
    const node = nodes[id] || { s: 'idle', line: '', title: '' };
    const flagged = node.s === 'fail' || node.s === 'warn';
    const about = N.about || (N.steps || []).map((k) => maintenanceVerdict.ABOUT[k]).filter(Boolean).join(' ');
    // expected or unknown: no check watches this box, so the panel never says it works (k from maintenanceVerdict.nodes)
    const unwatched = node.k === 'expected' || node.k === 'unknown';
    const said = [id === 'pc' ? 'disk' : miLower(String(node.line || '')), miLower(miNoStop(node.title))].filter(Boolean).join(', ');
    // own: a box that brings its own words (the Tree wall)
    const flag = node.own ? '<b>' + miEsc(node.line) + '.</b> ' + miEsc(node.title) : unwatched
        ? '<b>' + (node.k === 'expected' ? miEsc(node.line) + '.' : 'Not monitored.') + '</b> ' + miEsc(node.title)
        : flagged
            ? '<b>Flagged:</b> ' + miEsc(said || 'its check needs a look')
            : '<b>Nothing flagged.</b> ' + (node.s === 'ok' ? (id === 'pc' ? 'The disk is normal.' : 'Its last check passed.') : miEsc(node.line ? node.line + '.' : 'Not checked.'));
    miCalmView(fault, {
        tone: node.s === 'fail' ? 'red' : node.s === 'warn' ? 'amber' : node.s === 'ok' ? 'green' : 'grey',
        tag: node.own ? miEsc(node.line) : node.k === 'expected' ? 'Expected' : node.k === 'unknown' ? 'Not monitored' : flagged ? 'Flagged' : 'Nothing flagged', title: N.name,
        sub: !unwatched && o && o.lastRun && miMs(o.lastRun.at) !== null ? 'Last checked ' + miAt(o.lastRun.at) + '.' : '',
        heading: 'What it means', about, flag, mine: (i) => miPartOf(i) === id, link: id === 'pc' ? ['hardware', 'Open Hardware'] : null
    });
}

// An Operating Hours save that closed the kiosk, and for a System Admin the way back. c.opensAt: normal off hours, told in grey
// while the change is news. Without it no policy opens the kiosk again, which a System Admin repairs or keeps
const miWhen = (iso) => maintenanceVerdict.when(miMs(iso), Date.now());
const miPolicySays = (c) => c.who + ' ' + c.summary + ' in Operating Hours ' + miAt(c.at);
function miPolicyView(fault) {
    const c = mi.policy.change, back = !c ? mi.policy.undone : null, P = miPanelParts();
    if (c && c.opensAt) { miHoursView(fault, c); return; }
    const kept = c && c.kept, undoing = mi.policy.doing === 'undo', shut = back && back.open === false;
    fault.dataset.tone = back || kept ? 'green' : 'amber';
    fault.classList.remove('is-failed');
    miSet(P.tag, '<i></i>' + (back ? 'Settings restored' : kept ? 'Closed on purpose' : 'No opening planned'));
    miText(P.title, back && !shut ? 'The kiosk is open again.' : back || kept ? 'The kiosk is closed by Operating Hours.' : maintenanceVerdict.NO_OPENING);
    miText(P.sub, back ? 'Restored ' + miAt(back.at) + '.' : c.since ? 'Closed since ' + miWhen(c.since) + '.' : '');
    const last = mt.overview && !mt.failed && mt.overview.state === 'ok' ? mt.overview.readiness : null, checked = !!last && !last.noAnswer.some((m) => m.step !== 'mail');
    const opens = shut && back.opensAt ? miWhen(back.opensAt) : '', helps = !c || c.helps !== false; // not: the list before the newest save would not open the kiosk either
    const rows = shut ? [['off', 'Visitors see the closed screen' + (opens ? ' until ' + opens : '') + '.']] : back ? [['ok', 'Visitors no longer see the closed screen.']]
        : kept ? [['off', 'Visitors see the closed screen until Operating Hours opens the kiosk again.']]
            : [['bad', 'Visitors see the closed screen.'], ['off', 'Nothing reopens it until Operating Hours changes.'], ...(checked ? [miSignOffRow()] : [])];
    let act;
    if (back) act = '<div class="mt-do" data-s="done"><p><b>Previous settings restored ' + miEsc(miAt(back.at)) + '</b> by ' + miEsc(back.who) + '. Operating Hours are as they were before the change, and the kiosk ' + (!shut ? 'is open' : opens ? 'opens ' + miEsc(opens) : 'is closed') + '.</p></div>';
    else if (kept) act = '<div class="mt-do" data-s="done"><p><b>Kept</b> by ' + miEsc(kept.by) + ' ' + miEsc(miAt(kept.at)) + '. The kiosk stays closed by Operating Hours.</p></div>';
    else if (undoing) act = '<div class="mt-do"><p>Restoring the previous settings. The visitor path is checked once more after that.</p></div>';
    else if (sessionStorage.getItem('userRole') !== 'system_admin') act = '<div class="mt-do"><p>A System Admin can ' + (helps ? 'restore the previous settings' : 'change Operating Hours') + ' or keep the kiosk closed.</p></div>';
    else {
        const dis = mi.policy.doing ? ' disabled' : '';
        act = '<div class="mt-do"><p class="mt-go-q">Was the kiosk closed on purpose?</p><p class="mt-go-why">If nobody meant to close it, ' + (helps ? 'restore the previous settings and the kiosk opens again.' : 'change the policies on Operating Hours.') + '</p><div class="mt-btns">' +
            (helps ? miRestoreButton(c, ' is-main') : '<button type="button" class="mt-btn is-main" data-act="hours">Open Operating Hours</button>') +
            '<button type="button" class="mt-btn" data-act="policy-keep" data-id="' + miEsc(c.id) + '"' + dis + '>Keep it closed</button></div></div>';
    }
    const flag = c ? '<div class="mt-flag"><span><b>' + (c.known === false ? 'Last change' : 'Changed') + ':</b> ' + miEsc(miPolicySays(c)) + '</span></div>' : '';
    miSet(P.body, miEffectHtml(rows) + '<div class="mt-todo"><div class="mt-go"><p class="mt-go-k">' + (back || kept ? 'What happened' : undoing ? 'Being restored' : 'Your next step') + '</p>' + act + '</div></div>' +
        '<div class="mt-known">' + (flag ? '<h4>What was found</h4>' + flag : '') + '</div>');
    miSet(P.foot, '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="hours">Open Operating Hours</button></div>');
}

const miRestoreButton = (c, main = '') => '<button type="button" class="mt-btn' + main + '" data-act="policy-undo" data-id="' + miEsc(c.id) + '"' + (mi.policy.doing ? ' disabled' : '') + '>Restore previous settings</button>';

// off hours with a next opening, the first time that a change makes them: nothing is wrong, and a slip can be put right
function miHoursView(fault, c) {
    const P = miPanelParts(), opens = miWhen(c.opensAt), admin = sessionStorage.getItem('userRole') === 'system_admin';
    fault.dataset.tone = 'grey';
    fault.classList.remove('is-failed');
    miSet(P.tag, '<i></i>Closed');
    miText(P.title, 'The kiosk is closed by Operating Hours.');
    miText(P.sub, 'Opens ' + opens + '.');
    const act = mi.policy.doing === 'undo' ? '<p>Restoring the previous settings. The visitor path is checked once more after that.</p>'
        : admin ? '<p>If they are not, change them on Operating Hours or restore the previous settings.</p><div class="mt-btns">' + miRestoreButton(c) + '</div>' : '<p>A System Admin can change them on Operating Hours.</p>';
    miSet(P.body, miEffectHtml([['off', 'Visitors see the closed screen until ' + opens + '.']]) + '<div class="mt-todo"><div class="mt-go"><p class="mt-go-k">Nothing to do if these hours are right</p><div class="mt-do">' + act + '</div></div></div>' +
        '<div class="mt-known"><h4>What was found</h4><div class="mt-flag"><span><b>Changed:</b> ' + miEsc(miPolicySays(c)) + '. Without that, the kiosk would be open now.</span></div></div>');
    miSet(P.foot, '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="hours">Open Operating Hours</button></div>');
}

// the map keeps its height while its words show under it, so the box that was clicked stays under the pointer
function miHoldMap(on) {
    const map = document.getElementById('mt-map');
    if (map) map.style.minHeight = on ? map.style.minHeight || map.offsetHeight + 'px' : '';
}

function miPaintPanel() {
    const fault = miShell();
    if (!fault) return;
    // the policy card closes once the change is gone (another admin put it back, or Operating Hours opened the kiosk)
    if (mi.policyOn && !mi.policy.change && !mi.policy.undone) mi.policyOn = false;
    const step = miPanelStep();
    document.querySelectorAll('#mt-steps .mt-step').forEach((el) => {
        const open = String(el.dataset.step === step);
        if (el.getAttribute('aria-expanded') !== open) el.setAttribute('aria-expanded', open);
    });
    miHoldMap(Boolean(mi.part));
    if (!mi.faultId) miHoldPanel(fault, null);
    if (!mi.faultId && !mi.part && !mi.step && !mi.policyOn) {
        if (!fault.hidden) fault.hidden = true;
        return;
    }
    // a fault and a step open under the five steps. The words about a box of the map open under the map, so the map stays
    // where it was clicked
    const home = document.getElementById(mi.part ? 'mt-part-slot' : 'mt-fault-slot');
    if (home && fault.parentElement !== home) home.append(fault);
    if (mi.faultId) miFaultView(fault); else if (mi.policyOn) miPolicyView(fault); else if (mi.step) miStepView(fault); else miPartView(fault);
    const opened = fault.hidden || mi.pop, byItself = mi.auto;
    if (opened) {
        fault.hidden = false;
        fault.style.animation = 'none';
        void fault.offsetWidth;
        fault.style.animation = '';
    }
    mi.pop = false;
    mi.auto = false;
    miPlaceArrow(fault, step);
    // a panel that opened by itself does not move the page
    if (opened && !byItself) fault.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// the step the open panel is about, or null: its button shows as open and the panel's arrow points at it
function miPanelStep() {
    if (mi.faultId) { const inc = miIncident(mi.faultId); return inc ? miStepOf(inc) : null; }
    return mi.policyOn ? 'start' : mi.step;
}

function miPlaceArrow(fault, key) {
    const step = key ? document.querySelector('#mt-steps [data-step="' + key + '"]') : null;
    const a = step && step.getBoundingClientRect(), row = step && step.parentElement.getBoundingClientRect();
    // in a narrow window the steps take more than one line, and an arrow would point at a step of the last line
    const near = !!step && a.bottom > row.bottom - 8;
    fault.classList.toggle('has-arrow', near);
    if (near) fault.style.setProperty('--mt-arrow', Math.round(a.left + a.width / 2 - fault.getBoundingClientRect().left) + 'px');
}

function miSelect(key) {
    if (incidentsSelected === key) return;
    incidentsSelected = key;
    incidentsBusiestFor.clear();
}

function miShowFault(id) {
    const key = String(id);
    mi.part = null;
    mi.step = null;
    mi.policyOn = false;
    mi.faultId = key;
    mi.pop = true;
    mi.shown.add(key);
    miSelect(key);
    const entry = incidentsDetail.get(key);
    if (!entry || !entry.data || incidentsDetailStale.has(key)) loadIncidentDetail(key);
    else incidentsAfterDetail(key);
    mtIncidentsRepaint();
}

function miShowPart(node) {
    if (!MT_NODES[node]) return;
    const open = miOpen();
    // the tree, the archive and the pledge board all need the database
    const needsDb = ['tree', 'archive', 'pledge'].includes(node);
    const inc = open.find((i) => miPartOf(i) === node) || (needsDb ? open.find((i) => miPartDown(i) === 'database' && i.severity === 'critical') : null);
    if (inc) { miShowFault(inc.id); return; }
    if (node === 'kiosk' && mi.policy.change && !mi.policy.change.kept) { miShowPolicy(); return; }
    mi.faultId = null;
    mi.step = null;
    mi.policyOn = false;
    mi.part = node;
    mi.pop = true;
    miSelect(null);
    mtIncidentsRepaint();
}

// a step at the top of the page: its open incident, the policy that closed the kiosk, or what its check saw. A second
// click closes the panel again
function miShowStep(key) {
    if (!Object.keys(maintenanceVerdict.STEP).includes(key)) return;
    if (miPanelStep() === key) { miHideFault(); return; }
    const inc = miOpen().find((i) => !i.test && miStepOf(i) === key);
    if (inc) { miShowFault(inc.id); return; }
    if (key === 'start' && mi.policy.change && !mi.policy.change.kept) { miShowPolicy(); return; }
    mi.faultId = null;
    mi.part = null;
    mi.policyOn = false;
    mi.step = key;
    mi.pop = true;
    miSelect(null);
    mtIncidentsRepaint();
}

function miShowPolicy() {
    mi.faultId = null;
    mi.part = null;
    mi.step = null;
    mi.policyOn = true;
    mi.pop = true;
    if (mi.policy.change && !mi.policy.change.opensAt) mi.policy.shownId = mi.policy.change.id; // in off hours it can still turn into a fault
    miSelect(null);
    mtIncidentsRepaint();
}

function miHideFault() {
    const from = document.activeElement, fault = document.getElementById('mt-fault');
    const inside = fault && fault.contains(from);
    // the keyboard goes back to the step or the box the panel was about
    const step = miPanelStep(), back = document.querySelector(step ? '#mt-steps [data-step="' + step + '"]' : mi.part ? '#mt-map [data-node="' + mi.part + '"]' : '#mt-check');
    mi.faultId = null;
    mi.part = null;
    mi.step = null;
    mi.policyOn = false;
    miSelect(null);
    mtIncidentsRepaint();
    if (inside && back) back.focus({ preventScroll: true });
}

// a new open incident shows itself once. A panel that was closed stays closed.
function miAutoShow() {
    if (!incidentsLoadedAt || !incidentsPageOpen()) return;
    const open = miOpen();
    const fresh = open.filter((i) => !mi.shown.has(String(i.id)));
    open.forEach((i) => mi.shown.add(String(i.id)));
    const first = mi.first;
    mi.first = false;
    if (mi.faultId || mi.part || mi.step || mi.policyOn || mi.fileId) return;
    const pick = first ? open[0] : fresh[0];
    if (!pick) return;
    const key = String(pick.id);
    mi.faultId = key;
    mi.pop = true;
    mi.auto = true;
    miSelect(key);
    const entry = incidentsDetail.get(key);
    if (!entry || !entry.data || incidentsDetailStale.has(key)) loadIncidentDetail(key);
    else incidentsAfterDetail(key);
}

// ---- the map and the band (called by maintenance.js) ----

// an open incident colours its box on the map. A colour is never lowered. The playback of the live twin passes the
// incidents that were open at its moment (maintenancePlayback.js) instead of the ones open now.
function mtIncidentTones(nodes, list) {
    for (const inc of Array.isArray(list) ? list : miOpen()) {
        const part = miPartOf(inc), node = part && nodes[part];
        // the newest check did not find it any more or did not look, so the box shows what the checks say
        if (!node || (list ? inc.over : miOver(inc))) continue;
        const tone = inc.severity === 'critical' && miPartDown(inc) ? 'fail' : 'warn';
        if (node.s === 'fail' || node.s === tone) continue;
        if (part !== 'pc' && (node.s === 'ok' || node.s === 'idle')) {
            node.line = 'Fault open';
            node.title = incidentText(String(inc.title || ''));
        }
        node.s = tone;
    }
}

// what the open incidents say about the five steps at the top of the page (maintenanceVerdict.cards). A test incident says
// nothing about a visitor's sign off, so it colours no step
function miStepFaults(health) {
    const out = {}, db = (Array.isArray(health) ? health : []).find((c) => c && c.key === 'database');
    for (const inc of miOpen()) {
        const key = miStepOf(inc), bad = inc.severity === 'critical';
        // the worst one stands first in the list
        if (!key || inc.test || miLook(inc) || out[key]) continue;
        const slow = inc.kind === 'slow' && db && db.status === 'warn' && Number.isFinite(db.latencyMs);
        out[key] = { s: bad ? 'fail' : 'warn', text: slow ? 'Slow: ' + maintenanceVerdict.msText(db.latencyMs) : 'Fault open', title: incidentText(String(inc.title || '')) };
    }
    return out;
}

// The open fault that the sign off check does not see, for the sentence of the band: a slow database, a tablet, the disk.
// Only one that concerns the sign off (signOff, from the server) and that the newest check still found.
// The others keep the pill. undefined and null as in mtKioskDown
function mtOpenFault() {
    if (!incidentsLoadedAt || miListStale()) return undefined;
    const open = miOpen().filter((i) => !i.test), inc = open.find((i) => i.signOff && !miLook(i) && !miIsKiosk(i));
    if (!inc) return null;
    const more = open.filter((i) => i !== inc && miMenu(i)).length; // as many as the number in the menu says
    return { id: inc.id, text: miBandWords(inc), sub: miSentence(incidentText(String(inc.title || 'Something needs a look'))) + (more ? ' ' + (more === 1 ? '1 more incident needs' : more + ' more incidents need') + ' a look.' : '') };
}

// what such a fault is called after "Visitors can sign off, but". '' when it has no words of its own
function miBandWords(inc) {
    const e = miEv(inc), d = inc.detector;
    if (d === 'services') return inc.kind === 'slow' ? 'the database is slow' : inc.subject === 'email' ? 'emails may not be sent' : '';
    if (d === 'tablets') return e.name ? (/^tablet\b/i.test(e.name) ? '' : 'the tablet ') + e.name + ' is offline' : '';
    return d !== 'disk' ? '' : inc.kind === 'full' ? 'the disk is almost full' : 'the disk is filling up';
}

function miRecentFalse() {
    if (miOpen().length) return null;
    const now = Date.now();
    return incidentsList.filter((i) => i.verdict === 'false-alarm' && !i.test && now - (miMs(i.verdict_at) || 0) < MI_FALSE_MS)
        .sort((a, b) => (miMs(b.verdict_at) || 0) - (miMs(a.verdict_at) || 0))[0] || null;
}

// a fault on the visitor path or of the kiosk server that ended in the last 10 minutes, when nothing is open
function miRecentEnd() {
    if (miOpen().length) return null;
    const now = Date.now();
    return incidentsList.filter((i) => miDone(i) && !i.test && i.verdict !== 'false-alarm' && (miStepOf(i) || miIsKiosk(i)) && now - (miMs(i.resolved_at) || 0) < MI_BACK_MS)
        .sort((a, b) => (miMs(b.resolved_at) || 0) - (miMs(a.resolved_at) || 0))[0] || null;
}

// where the fix of an open incident stands, for the band: [sentence, pill word or '', fixing]. o as in miOver: the other pages
// go by the row of the list, because nothing there keeps the story of an incident up to date
function miFixStage(inc, o) {
    const fix = miFix(inc, o ? null : miData(inc.id));
    if (!fix || fix.test) return null;
    const pill = fix.automatic ? 'Fixing by itself' : 'Fixing';
    if (fix.state === 'running') return [miTheFix(fix.label) + ' is running' + (fix.automatic ? ' by itself' : fix.by ? ', approved by ' + fix.by : '') + ', about 30 seconds.', pill, true];
    // a dry run started nothing, so the fix still waits
    if (fix.state === 'started' && !fix.dryRun) return miCheckStage(fix, pill, o);
    if (fix.state === 'failed') return [miTheFix(fix.label) + (fix.found === 'start' ? ': the start is recorded as failed.' : ': no clear result is recorded.') + ' ' + miNextOr(fix, 'This one needs a person.'), '', false];
    if (miDone(inc) || !inc.fix) return null;
    return [miUpper(miNext(fix).say(miFixSays(fix.label))), '', false];
}

// what the checks after a started fix found (verifyFix.js): still checking, passed, or which part is still broken. The
// fourth item names the band's headline when the kiosk server answers again: 'back' (the checks passed, the incident
// waits for the health checks to close it), 'wall' (the server answers, the wall page or its data still does not load) or
// 'down' (it did not answer every time, and no check of System Health is newer).
const miDid = (fix) => (fix.found === 'nothing' ? 'The kiosk server was ' + miBusy(fix) + ', so ' + miNone(fix) : miTheFix(fix.label) + ' started');
function miCheckStage(fix, pill, o = mt.overview || {}) {
    const check = fix.check, nothing = fix.found === 'nothing', did = nothing || fix.sure ? miDid(fix) : 'The checks after ' + miFixSays(fix.label) + ' failed';
    if (!check && nothing) return [miDid(fix) + '. The next checks show whether the kiosk server works.', '', false];
    if (!check) return [miTheFix(fix.label) + ' finished. The next checks show whether it worked.', pill, true];
    if (check.state === 'checking') return [miDid(fix) + '. Checking that the kiosk server answers and serves the wall page and its data, then a test sign off, up to 2 minutes.', nothing ? 'Checking' : pill, true];
    const down = miDownAgain(check, o);
    if (down) return [(check.state === 'verified' ? 'The checks after ' + miFixSays(fix.label) + ' passed' : 'The kiosk server answered the checks after ' + miFixSays(fix.label)) + ', but the check ' + miAt(new Date(down).toISOString()) + ' got no answer again. ' + miNextOr(fix, 'This one needs a person.'), '', false];
    if (check.state === 'verified') return [nothing || fix.sure ? (nothing ? 'The kiosk server was ' + miBusy(fix) + ': ' : miTheFix(fix.label) + ' worked: ') + maintenanceVerdict.fixProof(check) : 'The checks after ' + miFixSays(fix.label) + ' passed. ' + MI_START_LOST, 'Checks passed', true, 'back'];
    if (!check.service) return [did + '. The kiosk server did not answer every time. ' + miNextOr(fix, 'This one needs a person.'), '', false, miMs(check.at) > miMs((o.kioskServer || {}).checkedAt) ? 'down' : ''];
    return [did + '. The kiosk server answers, but the wall page or its data does not load from it. This one needs a person.', '', false, 'wall'];
}

// The open "Kiosk server down" incident (never a test one), for the verdict of the band and the header button. The
// visitor path check cannot see it: the tablets use the main server. undefined until the incidents are read (the mark
// in the status counts until then), null when there is none. A list that could not be read again cannot say "none"
// either, so the mark in the status counts then too, and the older list only while the mark says that it is still down.
function mtKioskDown() {
    if (!incidentsLoadedAt) return undefined;
    const inc = miOpen().find((i) => miIsKiosk(i) && !i.test), mark = mt.overview && mt.overview.kioskDown;
    if (miListStale() && (!inc || (mt.overview && (!mark || mark.gone)))) return undefined;
    return inc ? miKioskSays(inc) : null;
}
// the same for the header button on the other pages: the newest list there, and the status o that came with the button.
// undefined without a list or the incident in it, so the mark in the status counts
function miHeaderKiosk(o) {
    const inc = ((incidentsSaid || {}).list || []).find((i) => miIsKiosk(i) && !i.test);
    return inc ? miKioskSays(inc, o) : undefined;
}
function miKioskSays(inc, o) {
    // it works again without a fix that is being checked, for example after a start by hand. When nobody looks for it now
    // (quiet hours, detection off), the band says what it would say without this incident
    const stage = miFixStage(inc, o), look = miLook(inc, o);
    if (look && !(stage && (stage[2] || stage[3]))) return look === 'gone' && inc.look === 'gone' ? { id: inc.id, ...maintenanceVerdict.KIOSK_BACK } : null;
    const sub = stage ? stage[0] : 'Found ' + miAt(inc.opened_at) + '. This one needs a person.';
    return { id: inc.id, sub, pill: stage ? stage[1] : '', fixing: !!(stage && stage[2]), head: (stage && stage[3]) || '' };
}

// The band after a false alarm and after a fault ended, the amber pill for an incident the verdict does not name, and a disk
// that may be full soon
function mtBandExtra(v) {
    miAutoShow();
    miPolicyLoad();
    const base = v.base || v.s, busy = v.s === 'checking';
    // v.came: sign offs that were not saved are the headline. What would stand there without them opens the small line then
    let text = v.checks || v.text, sub = miEsc(v.sub || ''), pill = '', disk = null, over = false;
    const recent = base === 'ok' ? miRecentFalse() : null, back = base === 'ok' && !recent ? miRecentEnd() : null;
    if (base === 'ok') {
        if (recent) {
            text = 'The latest check passed.';
            // v.note: the newest kiosk server check failed, which says more than who marked it
            if (!busy) sub = v.note ? miEsc(v.note) : (v.came ? 'The last fault was marked' : 'Marked') + ' as a false alarm by ' + miEsc(recent.verdict_by || 'a System Admin') + '. ' + sub;
        } else if (back) {
            // The sign off checks never stopped passing while only the kiosk server was down. That it answers again is only
            // said when the checks closed the incident: a person can close one while the server is still down
            text = !miIsKiosk(back) ? 'The sign off checks pass again.' : back.closing && back.closing.reason === 'quiet' ? 'The kiosk server answers again.' : text;
            // "Closed" alone could mean the kiosk here
            sub = miEsc(miEnding(back)[1].replace(/^Closed/, 'Incident closed') + '. ' + (miTabletsAfter(back) ? miTabletsAfter(back) + ' ' : '') + (v.real && !busy ? v.gaps.join(' ') : v.sub || ''));
        } else if (mi.policy.undone && !busy) {
            text = 'The sign off checks pass again.';
            sub = 'Previous settings restored ' + miAt(mi.policy.undone.at) + ' by ' + miEsc(mi.policy.undone.who) + '. Operating Hours are as they were before the change, and the kiosk is open.';
        } else {
            // nothing is wrong now, and this is the next thing that will need somebody
            disk = typeof mtlDiskSoon === 'function' && mt.overview && !mt.overviewStale ? mtlDiskSoon(mt.overview.disk) : null;
            // the sentence stays while a check runs, only the small line then says what is going on
            if (disk && !v.came) text = v.text.replace(/\.$/, '') + ', but ' + disk.text + '.';
            if (disk && !busy) sub = miEsc(v.came ? 'The disk: ' + miLower(disk.sub) : disk.sub) + ' ' + sub;
        }
    }
    // an incident is open that the sentence does not name: the kiosk is closed, no tablet reports, or it is only a test. A list
    // that could not be read again does not say how it is now
    const known = !miListStale();
    if (known && !v.open && (base === 'ok' || base === 'meant' || v.level || (v.alone && base === 'warn'))) {
        const open = miOpen().filter((i) => !v.back || String(i.id) !== String(v.incidentId)), real = open.filter((i) => !i.test);
        // no check says that one of them is there now
        over = real.length > 0 && real.every((i) => miOver(i));
        // beside a sentence about something else (the kiosk server that is back up, a fault without an incident, or the disk that fills up), the pill says so
        const other = v.back || (v.alone && base === 'warn') || (disk && !real.some((i) => i.detector === 'disk')) ? 'Another ' : '', word = !over ? 'Fault open' : real.every((i) => miIsOver(i)) ? 'Fault is over' : 'Incident open';
        if (real.length) pill = other + (other ? miLower(word) : word);
        else if (open.length) pill = 'Test incident';
        if (over && base === 'ok' && !busy && !disk) sub = (miLook(real[0]) === 'gone' ? (v.real ? '' : 'The newest check did not find the last fault any more. ') + (miAtTablets(real[0]) ? miAtTablets(real[0]) + ' ' : '') : 'The last fault was found ' + miEsc(miAt(real[0].last_seen_at)) + (miWhyOld(real[0]) ? '. ' + miEsc(miWhyOld(real[0])[0]) : ' and has not been checked lately.') + ' ') + sub;
    }
    // an Operating Hours save closed the kiosk. In normal off hours (policy.calm) it is only told
    const policy = (base === 'meant' || v.shut) && !busy ? miPolicyBand(v) : null;
    const named = v.incidentId === undefined || v.incidentId === null ? null : miIncident(v.incidentId);
    // The button belongs to the sentence. A fault of a step: its own incident counts, not another one (it may not be open yet, then
    // the button opens the step). A sentence with a next step of its own (the tablets, Operating Hours, the disk), or one that no
    // incident belongs to (v.alone), never gets the button of an incident it does not name: only the pill tells of that one
    const own = v.alone || v.byAdmin || v.warns || (policy && !policy.calm) || disk;
    const first = named && !miDone(named) ? named : miOpen().find((i) => (v.step ? !i.test && miStepOf(i) === v.step : v.link === 'tablets' ? known && !i.test && i.detector === 'tablets' && !miLook(i) : !own && (known || v.open)));
    const go = { first, step: v.step, back, disk: !!disk };
    const line = () => maintenanceVerdict.lineOf(v, sub, miEsc(v.real || ''), text !== v.text, text);
    if (policy) {
        // v.note: the kiosk server is not running now, which the policy words do not say
        text = policy.text; sub = (v.note ? miEsc(v.note) + ' ' : '') + policy.sub;
        miPolicyAutoShow();
        go.policy = true;
        if (!pill) return { text, sub: line(), pill: policy.pill, tone: policy.tone, go };
    }
    // beside: the small line for when the database panel takes the headline. The sentence about the sign offs is a whole one there
    const top = v.came ? { text: disk ? v.text.replace(/\.$/, '') + ', and ' + disk.text + '.' : v.text, beside: miEsc(v.real) + ' ' + sub } : {};
    return { text, sub: line(), pill, tone: over ? 'meant' : '', go, ...top, ...(disk && !busy ? { s: 'warn', icon: 'alert' } : {}) };
}

// The one button of the band: the way to the first thing that needs somebody (said.go, from mtBandExtra), or null.
// away: the next step of that panel is not on the screen
function mtBandAct(v, said) {
    const go = said.go || {}, part = (is, on) => (is ? { ...is, away: !on || miPanelAway() } : null), inc = (i) => i && part({ id: i.id, fix: miBandFix(i) }, mi.faultId === String(i.id));
    return maintenanceVerdict.bandAct({ fault: inc(go.first), step: part(go.step && { step: go.step }, mi.step === go.step), change: part(go.policy && {}, mi.policyOn), ended: inc(go.back), byAdmin: (v.byAdmin || (v.shut && !go.policy)) && incidentsIsAdmin(), tablets: v.link === 'tablets', signoffs: v.link === 'signoffs', disk: go.disk });
}

// a press on the button of the band also moves the keyboard to the panel it opened
function miGoToPanel() {
    const fault = document.getElementById('mt-fault');
    if (!fault || fault.hidden) return;
    fault.tabIndex = -1;
    fault.focus({ preventScroll: true });
}

// where the fix of an open incident stands, for the words on the button of the band. null: a person has the next step,
// also after a fix that failed
function miBandFix(inc) {
    if (inc.test) return 'test';
    const fix = miFix(inc, miData(inc.id)), check = miFixCheck(fix);
    const over = miIsOver(inc);
    if (!fix || fix.test) return over ? 'over' : null;
    if (fix.state === 'running' || (fix.state === 'started' && !fix.dryRun && (!check || check.state === 'checking'))) return 'running';
    if ((check && check.state === 'verified' && !miDownAgain(check)) || over) return 'over';
    return fix.state === 'offer' && sessionStorage.getItem('userRole') === 'system_admin' ? 'offer' : null;
}

// ---- Operating Hours: Undo and Keep of a save that closed the kiosk ----
// The kiosk cannot know whether a close was meant, so it asks. The server works out whether the newest save is the
// reason the kiosk is closed now; the page asks every 10 seconds, the same rhythm as the overview.

function miPolicyLoad() {
    if (mi.policy.loading || Date.now() - mi.policy.at < 10000) return;
    mi.policy.loading = true;
    mi.policy.at = Date.now();
    incidentsFetch('/api/admin/maintenance/policy-change')
        .then((data) => { mi.policy.change = data.change || null; mi.policy.undone = data.undone || null; })
        .catch(() => {})
        .finally(() => { mi.policy.loading = false; mtPaint(); });
}

// the band only says what happened; the buttons are in the panel (miPolicyView)
function miPolicyBand(v) {
    const c = mi.policy.change;
    if (!c) return null;
    // mtBandExtra puts the note about a kiosk server that is not running in front, and the time of the check moves to the map
    if (c.opensAt) return { calm: true, text: v.text, pill: '', tone: '', sub: miEsc(miPolicySays(c) + '. ' + [v.note && v.note + ' ', v.checked && ' ' + v.checked].reduce((all, part) => (part ? all.replace(part, '') : all), v.sub)) };
    if (c.kept) {
        return { text: v.text, pill: 'Closed on purpose', tone: 'meant',
            sub: miEsc(c.kept.by) + ' kept the change ' + miAt(c.kept.at) + '. The kiosk stays closed by Operating Hours.' };
    }
    const sub = mi.policy.doing === 'undo' ? 'Restoring the previous settings. The visitor path is checked once more after that.'
        : (c.known === false ? 'Last change: ' : '') + miEsc(miPolicySays(c)) + '.'; // known: that save closed it
    return { text: maintenanceVerdict.NO_OPENING, pill: 'Closed', tone: 'warn', sub };
}


// a change that closed the kiosk opens its card once, when the panel shows nothing else. A card that was closed stays closed.
function miPolicyAutoShow() {
    const c = mi.policy.change;
    if (!c || c.kept || c.opensAt || mi.policy.shownId === c.id || !incidentsPageOpen()) return;
    mi.policy.shownId = c.id;
    if (mi.faultId || mi.part || mi.step || mi.policyOn || mi.fileId) return;
    mi.policyOn = true;
    mi.pop = true;
    mi.auto = true;
}

// What "Restore previous settings" takes away and brings back, and what the kiosk does right after it: the server works it out
// (draftCheck.js), and the words are the ones of Operating Hours (serverControl.js)
function miRestoreSays(c, check) {
    if (check && !check.undo) return ''; // the server refuses the restore, and says why
    const full = (p) => (policyIsStop(p) ? 'Stop' : 'Active') + ', ' + policyRepeatText(p) + ', ' + policyHoursText(p) + '.', name = (p) => '"' + p.schedule_name + '"', undo = check ? check.undo : null;
    const lines = undo ? [...undo.gone.map((p) => name(p) + ' is deleted: ' + full(p)), ...undo.back.map((p) => name(p) + ' comes back: ' + full(p)),
        ...undo.changed.map((p) => name(p.now) + ' goes back to what it was.\n' + policyDifferences(p.then, p.now)), ...(undo.order ? ['The policies go back to the order they had.'] : [])] : [];
    const outside = check && check.opensNow && undo.opensAt ? ' That is outside the hours that are set now: they open it ' + formatPlannedTime(undo.opensAt).replace(/^To/, 'to') + '.' : '';
    return [miPolicySays(c) + '.', lines.join('\n'), policyEffect(check) + outside].filter(Boolean).join('\n\n');
}

// It takes away what somebody typed, so it asks first. One press is one question, also while the answer of the server takes long:
// after Cancel nothing may go out. When the page shows something else by then, or somebody kept the change, nothing is asked
async function miAskRestore(id) {
    const c = mi.policy.change, kept = () => mi.policy.change && mi.policy.change.kept, still = () => incidentsPageOpen() && mi.policyOn && !kept();
    if (mi.policy.asking || mi.policy.doing || !c || String(c.id) !== String(id)) return;
    mi.policy.asking = true;
    try {
        let told = '';
        if (!(await policyConfirmClose({ kind: 'undo', id: c.id }, { title: 'Restore the previous settings?', confirmText: 'Restore previous settings', still, wait: 500 }, (check) => (told = still() ? miRestoreSays(c, check) : told)))) return;
        if (still()) await miPolicyDo('undo', id);
        else showNotification('Nothing was changed, because ' + (kept() ? kept().by + ' pressed "Keep it closed" in the meantime.' : 'the page does not show this change any more.'), 'warning');
    } finally { mi.policy.asking = false; }
}

async function miPolicyDo(kind, id) {
    if (mi.policy.doing || !id) return;
    mi.policy.doing = kind;
    mtPaint();
    try {
        const data = await incidentsFetch('/api/admin/maintenance/policy-change/' + encodeURIComponent(id) + '/' + kind, { method: 'POST', body: '{}' });
        if (kind === 'undo') {
            mi.policy.change = null;
            mi.policy.undone = data.undone || { at: data.change.at, who: data.change.who };
            showNotification('Operating Hours are back as they were before the change.' + (data.note ? ' ' + data.note : ''), data.note ? 'warning' : 'success');
        } else {
            mi.policy.change = { ...mi.policy.change, kept: data.kept };
        }
    } catch (error) {
        if (error.status !== 401) showNotification(error.status ? error.message : 'The server did not answer. Try again.', 'error');
    } finally {
        mi.policy.doing = null;
        mi.policy.at = 0;
    }
    // the kiosk opens straight away after an Undo, so the path is checked again for the band and the map. After Keep the server
    // no longer calls it a fault
    if (kind === 'undo') mtCheckNow(); else { mtPaint(); mtLoad('overview'); }
    miPolicyLoad();
}

// A panel that opened by itself does not move the page, so in a low window its next step can be below the window's edge: the
// first button of the panel, or the first thing to try. The band then keeps its button, which brings the panel into view.
function miPanelAway() {
    const fault = document.getElementById('mt-fault');
    if (!fault || fault.hidden) return false;
    // a folded part of the panel does not count
    const seen = (selector) => [...fault.querySelectorAll(selector)].find((el) => el.checkVisibility());
    const box = (seen('.mt-todo button:not(:disabled)') || seen('.mt-todo li') || seen('.mt-todo') || fault).getBoundingClientRect();
    return box.bottom > window.innerHeight + 1 || box.top < 0;
}

// The past 7 days in one line on the Timeline card: the sign off checks that passed, whether email needed a look in some of
// them (a sign off works without it, but the timeline is amber then), and the incidents that closed after a
// fix that ran by itself and is told as what ended the fault (miFixEnded). A restart by startAll.js that lasted counts too,
// because a check saw the admin server running after it. The words name what is counted: a fix that passed its checks on an
// incident that came back, that a person closed or that is still open is not in this number
// mtWeekMail: in how many of these checks email needed a look, 0 when that is not known (the Reliability card asks too)
function mtWeekMail() {
    const week = !mt.failed && mt.overview ? mt.overview.week : null, mail = week ? Number(week.mail) : NaN;
    return mail > 0 && mail <= Number(week.checks) ? mail : 0;
}
function mtPaintWeek() {
    const line = document.getElementById('mt-week');
    if (!line) return;
    const week = !mt.failed && mt.overview ? mt.overview.week : null, from = week ? miMs(week.from) : null;
    const byItself = (i) => ((miFixEnded(i) && i.fixRun.automatic) || miRestartHeld(i)) && i.verdict !== 'false-alarm' && !i.test && (miMs(i.resolved_at) || 0) >= from;
    const fixed = from === null || !incidentsLoadedAt ? 0 : incidentsList.filter(byItself).length;
    const passed = week ? Number(week.passed) : NaN, checks = week ? Number(week.checks) : NaN, mail = mtWeekMail(), n = (x) => x.toLocaleString('en-SG');
    const said = checks > 0 && passed >= 0 && passed <= checks ? (passed === checks ? 'All ' + n(checks) : n(passed) + ' of ' + n(checks)) + ' sign off checks passed in the past 7 days.' : '';
    const email = said && mail ? 'Email needed a look ' + (mail === 1 ? 'once.' : n(mail) + ' times.') : '';
    const text = [said, email, fixed ? fixed + (fixed === 1 ? ' problem' : ' problems') + ' closed after an automatic fix or restart.' : ''].filter(Boolean).join(' ');
    line.hidden = !text;
    miText(line, text);
}

// ---- "Recent activity" ----

// One row per incident: what happened, and under it when and how it ended, or since when it is open. The newest check of
// the visitor path is a row too, as long as no row of an open incident says more. The open ones come first. kind picks the
// picture: bad (still open), look (also an open one that nobody has checked lately), over (its fault is over, and it closes by itself), ok, fix (an automatic fix ended it), person, test (a test incident that is open)
const MI_FEED_ICON = { bad: 'alert', look: 'alert', over: 'check', ok: 'check', fix: 'refresh', person: 'check', test: 'info' };

// "Tue 6:32 am, closed by itself after 13 min", "Open since 9:55 am. Start the kiosk server waits for approval"
function miFeedWhen(r) {
    const time = '<time>' + miEsc(miClock(r.at)) + '</time>', how = miNoStop(r.how);
    if (r.done) return r.ended + time + (how ? ', ' + miEsc(how.charAt(0).toLowerCase() + how.slice(1)) : '');
    return (r.kind === 'over' ? 'Found ' : r.done === false ? 'Open since ' : '') + time + (how ? '. ' + miEsc(how) : '');
}

function miFeedRows() {
    const rows = [];
    for (const inc of incidentsList) {
        const done = miDone(inc), at = done ? inc.resolved_at : inc.opened_at, ms = miMs(at);
        if (ms === null) continue;
        const end = miEnding(inc), look = miOver(inc);
        const tail = done ? end[1] + '.'
            : look === 'fixed' ? 'The checks after the fix passed.'
            : look === 'gone' ? 'The newest check did not find it any more.'
                : look ? 'Last found ' + miAt(inc.last_seen_at) + ', not checked lately.'
            : inc.fix && inc.fix.state === 'offer' ? miTheFix(inc.fix.label) + miWaits(miFix(inc)) + '.'
                : inc.fix && inc.fix.state === 'running' ? miTheFix(inc.fix.label) + ' is running.' : '';
        // the title of a restart already says how it ended, so its row says how long the server was gone instead
        const restart = miIsRestart(inc) && inc.verdict !== 'false-alarm', gap = restart ? miRestartGap(inc) : '';
        const after = restart ? (gap ? 'Gone for ' + gap + '.' : '') : tail;
        rows.push({
            ms, at, done, ended: done ? miEndedAt(inc) : '', id: inc.id, kind: !done ? (inc.test ? 'test' : miIsOver(inc) ? 'over' : look ? 'look' : 'bad') : end[0] !== 'itself' ? 'person' : miFixEnded(inc) ? 'fix' : 'ok',
            title: (inc.test ? 'Test: ' : '') + miNoStop(incidentText(String(inc.title || 'Incident'))), how: after, told: miDiskOnly(inc)
        });
    }
    const o = mt.failed ? null : mt.overview, run = o && o.lastRun;
    const steps = run && Array.isArray(run.steps) ? run.steps : [], runMs = run ? miMs(run.at) : null;
    const bad = steps.find((x) => x.state === 'down') || steps.find((x) => x.state === 'warn');
    const fault = bad && Array.isArray(o.faults) ? o.faults.find((f) => f.step === bad.key) : null;
    const told = bad ? !!fault && rows.some((r) => String(r.id) === String(fault.incidentId)) : rows.some((r) => r.kind === 'bad');
    if (runMs !== null && steps.length && !told) {
        const ok = steps.filter((x) => x.state === 'ok').length;
        const title = bad ? (bad.state === 'down' ? 'Check failed: ' : 'Needs a look: ') + (maintenanceVerdict.NAME[bad.key] || 'a step') : ok === steps.length ? 'All ' + ok + ' checks passed' : ok + ' of ' + steps.length + ' checks passed';
        const v = bad ? {} : mtVerdict(), how = bad ? '' : v.shut ? maintenanceVerdict.NO_OPENING : v.base === 'meant' ? maintenanceVerdict.closedText(o) : ok === steps.length ? '' : 'The rest could not be checked.';
        rows.push({ ms: runMs, at: run.at, id: fault && fault.incidentId ? fault.incidentId : null, kind: bad ? (bad.state === 'down' ? 'bad' : 'look') : 'ok', title, how });
    }
    // a failed check, then what is open in the order the band and the panel use, then the rest by time
    const open = miOpen().filter((i) => !i.test).map((i) => i.id);
    const place = (r) => (r.done === false && open.includes(r.id) ? open.indexOf(r.id) : r.kind === 'bad' ? -1 : open.length);
    return rows.sort((a, b) => place(a) - place(b) || b.ms - a.ms).slice(0, 9);
}

function mtPaintFeed() {
    const list = document.getElementById('mt-feed-list');
    if (!list) return;
    const rows = miFeedRows();
    const top = rows[0] ? [rows[0].id, rows[0].at, rows[0].told || rows[0].title, rows[0].how].join('|') : ''; // told: a disk is told anew at every check, and that is no new row
    const isNew = mi.feedTop !== null && top !== mi.feedTop;
    mi.feedTop = incidentsLoadedAt ? top : null;
    const all = document.getElementById('mt-feed-all');
    if (all) all.hidden = mi.feedAll || rows.length <= MI_FEED_ROWS;
    const html = rows.length ? (mi.feedAll ? rows : rows.slice(0, MI_FEED_ROWS)).map((r, i) => {
        const tag = r.id ? 'button type="button" data-act="file" data-inc="' + miEsc(r.id) + '" title="Open the incident file"' : 'div';
        return '<' + tag + ' class="mt-row' + (i === 0 && isNew ? ' is-new' : '') + '" data-kind="' + r.kind + '"><i>' + uiIcon(MI_FEED_ICON[r.kind], 16) + '</i><span class="mt-row-tx"><b>' + miEsc(r.title) +
            '</b><span>' + miFeedWhen(r) + '</span></span></' + (r.id ? 'button' : 'div') + '>';
    }).join('') : '<p class="mt-soft">' + miEsc(miNoFeedRows()) + '</p>';
    miSet(list, html);
}

// "See all": the rest of the rows, and the keyboard goes on from the list, because the button leaves
function miFeedAll() {
    const list = document.getElementById('mt-feed-list');
    mi.feedAll = true;
    mtPaintFeed();
    if (list) { list.tabIndex = -1; list.focus({ preventScroll: true }); }
}

// ---- the incident file ----

// The file follows the incident's newest opening. The server works out when that opening began, and sends it with the
// history (started) and with the file (to), so the page only compares the two.
// The page reads the history of the chosen incident again after this long, so the file is not read more often either
const MI_FILE_FRESH_MS = 20000;
// AFTER_MS in serverDiagnosis.js: the readings from inside the servers run until two minutes after the start. After that
// only their saved copy can change, and incidentEvidence.js makes and closes those copies once every two minutes
const MI_AFTER_MS = 2 * 60000;
const MI_COPY_EVERY_MS = 2 * 60000;
// a copy that has not come after this long will not come any more
const MI_COPY_WAIT_MS = 10 * 60000;

// a clock set back counts as time gone by, so no read waits for the clock to catch up
const miSince = (ms) => Math.abs(Date.now() - ms);

// a closed incident that gets a new end was opened again in the past, so its end is part of the mark
const miRowMark = (inc) => (miDone(inc) ? 'closed ' + miMs(inc.resolved_at) : 'open');

// The server saves the incident row a moment before it writes the opening or the closing to the history, so a history
// can miss the last one. Outages are written later with older times, so the newest event is the one with the highest id
function miHistoryWhole({ incident, events }) {
    const list = miSrvList(events).filter((e) => ['opened', 'reopened', 'resolved'].includes(e.type));
    if (miDone(incident)) return list.some((e) => e.type === 'resolved' && miMs(e.at) === miMs(incident.resolved_at));
    return list.length > 0 && list.reduce((a, b) => (b.id > a.id ? b : a)).type !== 'resolved';
}

// the start of the newest opening the page knows, or null
const miFileCur = (key) => { const data = miData(key); return data && miMs(data.started); };

// "Show in the live twin" plays that opening back (maintenance.js). The button, or '' for a test incident, before the history is
// read, and for a time that cannot be played back
const miTwinAt = (inc) => { const at = inc.test || inc.detector === 'test' ? null : miFileCur(String(inc.id)); return typeof mtPlayCan === 'function' && mtPlayCan(at) ? at : null; };
// The story of an incident is read after its row. Until it is the one of this row, it can end at an older opening, so the button
// waits. It stays in its place, or the keyboard would be on nothing
const miTwinOld = (inc) => { const data = miData(inc.id); return miRowMark(data.incident) !== miRowMark(inc) || !miHistoryWhole(data); };
const miTwinButton = (inc, cls) => (miTwinAt(inc) === null ? '' : '<button type="button" class="' + cls + '" data-act="twin" data-inc="' + miEsc(inc.id) + '"' + (miTwinOld(inc) ? ' disabled title="Its newest history is not read yet">' : ' title="Shows how the parts looked when it opened">') + 'Show in the live twin</button>');

// One entry per incident. file is the newest answer, at the time it came, ep the opening it is for and epAt when that
// opening was first read. mark and cur are the list row and the opening the newest read was sent for, and flight its
// number while it has no answer. Only the newest read counts, so a late answer never replaces a newer one.
async function miLoadFile(id) {
    const key = String(id), inc = miIncident(key), flight = ++mi.fileReq;
    if (!mi.files.has(key)) mi.files.set(key, { file: null, ep: null });
    const entry = mi.files.get(key), mark = inc && miRowMark(inc);
    Object.assign(entry, { flight, sent: Date.now(), mark, cur: miFileCur(key) });
    try {
        const file = (await incidentsFetch(`/api/admin/maintenance/incident-file/${encodeURIComponent(key)}`)).file || {}, ep = miMs(file.to);
        if (entry.flight === flight) {
            Object.assign(entry, { flight: 0, file, ep, epAt: ep === entry.ep ? entry.epAt : Date.now(), at: Date.now(), failed: false,
                retry: Boolean(file.investigation && file.investigation.state === 'skipped') });
        }
    } catch (error) {
        if (entry.flight === flight) Object.assign(entry, { flight: 0, failed: true });
    }
    if (mi.fileId === key) miPaintFile();
}

const miFileCopy = (entry) => {
    const ev = miSrvChecked(entry.file.evidence);
    return ev && miSrvList(ev.episodes).find((e) => miMs(e.episodeStart) === entry.ep);
};

// A file is read again on every open unless nothing about its opening can change any more: the incident is closed, the
// file was read for its newest opening after it closed, and the saved copy of that opening is final. A read just sent is
// not sent twice, but one that has not answered for longer than that does not stop a new one. A list row that changed
// since the read is seen when the file is painted (miFileFollow).
function miFileKept(key) {
    const entry = mi.files.get(key), inc = miIncident(key);
    if (!entry) return false;
    if (entry.flight) return miSince(entry.sent) < MI_FILE_FRESH_MS;
    if (entry.failed || entry.retry || !inc || !miDone(inc)) return false;
    // a visitor count that could not be read, was made while the incident was open, or did not cover the hour after it yet
    const imp = entry.file.impact, copy = miFileCopy(entry);
    if (!imp || imp.both === null || imp.visitors === 'unread' || imp.open || (imp.after && (imp.after.lookedMs < 3600000 || imp.after.alone === null))) return false;
    // an email that is missing can still be sent by staff, also on another PC
    const waits = (n) => Boolean(n) && (n.answeredError > n.answeredLater || n.emailsFailed > n.emailsLater || n.emailsUnknown > 0), first = imp.after && imp.after.firstSignOff;
    if (waits(imp.during) || waits(imp.both && imp.both.recorded) || (first && first.email === 'failed' && !first.emailLater)) return false;
    return Boolean(copy && copy.state === 'final' && miFileCur(key) === entry.ep);
}

// How long after its last answer a file that can still change by itself is read again, or 0 when it cannot: the readings
// after the start are not all there yet, or the saved copy of that opening is not final yet, or is still to be made. The
// server makes one while the readings are kept, unless it was removed, and an outage written later gets its copy late
function miFilePause(entry) {
    const s = entry.file.servers, to = s ? miMs(s.to) : null, ev = miSrvChecked(entry.file.evidence), copy = miFileCopy(entry);
    if (to === null) return 0;
    if (to < entry.ep + MI_AFTER_MS) return MI_FILE_FRESH_MS;
    if (!ev || !(Date.now() - entry.ep < Number(ev.readingsKeptDays) * MI_DAY)) return 0;
    const waits = copy ? !copy.unreadable && copy.state !== 'final'
        : miSince(entry.epAt) < MI_COPY_WAIT_MS && !ev.removed.some((r) => miMs(r.episodeStart) === entry.ep);
    return waits ? MI_COPY_EVERY_MS : 0;
}

// What the list row and the history say about the file on screen. behind: the history does not explain the row (it is
// older, or misses the last opening or closing). later: the history names a newer opening than the file is for. The row
// alone does not say that: it is read less often than the file, so it can still be older than a file that is right.
function miFileStand(key, inc, data, entry) {
    const mark = miRowMark(inc), cur = miFileCur(key), later = entry.ep !== null && cur > entry.ep;
    return { mark, cur, later,
        behind: Boolean(data) && (cur === null || miRowMark(data.incident) !== mark || !miHistoryWhole(data)) };
}

// Reads started from painting. An answer paints again, so each is sent once for the same change: the history once more
// for a row it does not explain, and the file when the row changed or a newer opening came. A read that failed is not
// tried again by itself, only for an opening that came after it was sent: closing the file and opening it again does that.
function miFileFollow(key, data, entry, st) {
    const ask = [key, st.mark, st.cur, data && miRowMark(data.incident)].join(' ');
    if (st.behind && !mi.loading.has(key) && !mi.fileOnce.has(ask)) {
        mi.fileOnce.add(ask);
        miLoadDetail(key);
    }
    if (!entry.flight && ((entry.mark && entry.mark !== st.mark) || (st.later && entry.cur !== st.cur))) miLoadFile(key);
}

// What to show from the file, and the line at its top. The file of an earlier opening is not shown while the newest one
// is being read or could not be read, and an answer that may be out of date names the time it was read.
function miFileView(key, inc, data, entry, st) {
    const clock = (ms) => miClock(new Date(ms).toISOString());
    const again = st.later ? ' This incident opened again at ' + clock(st.cur) + '.' : '';
    const read = entry.flight ? ' The newest copy of this file is being read.'
        : entry.failed ? ' The newest copy of this file could not be read. Close this file and open it again to try again.' : '';
    if (!entry.file || (st.later && read)) return { file: null, error: !entry.flight, note: again && again + read };
    const after = entry.file.impact && entry.file.impact.after;
    const lost = st.behind && !(mi.loading.has(key) && miRowMark(data.incident) !== st.mark);
    const old = miSince(entry.at) > 60000 && (entry.flight || !miDone(inc) || (after && after.lookedMs < 3600000));
    if (!st.later && !lost && !old && !entry.failed) return { file: entry.file, note: '' };
    return { file: entry.file, note: 'This is the file as it was read at ' + clock(entry.at) + (st.later ? ', for the opening at ' + clock(entry.ep) : '') + '.' +
        again + (lost && !again ? ' It may not be for the newest opening.' : '') + read };
}

// the story for the file is read here, because incidents.js only keeps the chosen incident fresh
async function miLoadDetail(id) {
    const key = String(id);
    if (mi.loading.has(key)) return;
    mi.loading.add(key);
    try {
        const data = await incidentsFetch('/api/admin/aiops/incidents/' + encodeURIComponent(key));
        mi.seen.set(key, data);
        if (incidentFind(key) && !incidentsDetailLoading.has(key)) incidentsDetail.set(key, { data });
        mi.gone.delete(key);
    } catch (error) {
        if (error.status === 404) mi.gone.add(key);
    } finally {
        mi.loading.delete(key);
        mi.fileAt = Date.now();
        if (mi.fileId === key) miPaintFile();
    }
}

// What was known when the incident opened. Its title is told anew when it gets worse, so its number is a later one: the first moment
// has the title that was written down then. When none was kept, a title with a number in it is left out.
// past: an outage of the database is written down when it is over, so its first title has the length already
function miFoundWords(inc, d) {
    if (d.past) return 'The database stopped answering';
    const title = miNoStop(incidentText(String(d.title || (/\d/.test(inc.title) ? '' : inc.title) || '')));
    return 'Found it' + (title ? ': ' + title : '');
}

// what the kiosk and the admins did, one line per event of the story
function miFileSteps(inc, data) {
    const events = data && Array.isArray(data.events) ? data.events.slice() : [];
    events.sort((a, b) => (miMs(a.at) || 0) - (miMs(b.at) || 0));
    const out = [];
    let hadAi = false; // rule advice needs no reason in an incident that no AI ever looked at
    let fixName = 'the fix';
    // the opening right after this closing says that the outage went on
    const wentOn = (ev) => { const next = events.slice(events.indexOf(ev) + 1).find((e) => ['reopened', 'resolved'].includes(e.type)); return !!next && !!(next.detail || {}).stillDown; };
    for (const ev of events) {
        const d = (ev && ev.detail) || {};
        switch (ev && ev.type) {
            case 'opened':
                out.push(['is-bad', ev.at, d.test ? 'A test incident was made' + (d.by ? ' by ' + d.by : '') : miIsRestart(inc) ? 'The admin server stopped by itself' : miIsPutBack(inc) ? 'The update to ' + miBuild(miEv(inc).to, 'a new build') + ' started' : miFoundWords(inc, d)]);
                break;
            case 'reopened':
                out.push(['is-bad', ev.at, miIsRestart(inc) ? 'The admin server stopped by itself again' : d.stillDown ? 'The checks went on, and the database still did not answer' : 'Found it again']);
                break;
            case 'advice':
                out.push(['', ev.at, d.source === 'llm' ? 'The AI adviser looked at it and gave its causes' : 'The adviser used its built in rules' + (!hadAi && !d.offDuring ? '' : d.localAiOff ? ', because the local AI is switched off' : d.advisorOff ? ', because the AI adviser is switched off' : d.offDuring ? ', because AI was switched off while the model was answering' : '')]);
                if (d.source === 'llm') hadAi = true;
                break;
            case 'fix':
                fixName = INCIDENT_FIX_DONE[d.fix] || 'the fix';
                // notStarted: the database did not save this record in time, so the run was called off (fixes.js)
                out.push(['is-wait', ev.at, (d.automatic ? (ev.nothing || d.dryRun || ev.notStarted ? 'Due by itself: ' : 'Ran by itself: ') + fixName : d.by ? d.by + ' approved: ' + fixName : ev.nothing || ev.notStarted ? 'A fix was asked for' : 'A fix ran') +
                    (d.test ? ' (test, nothing was started)' : d.dryRun ? ' (dry run, nothing was started)' : ev.notStarted ? ' (nothing was started)' : ev.nothing ? ' (it was ' + miBusy(ev) + ', ' + miNone(ev) + ')' : '') + (d.automatic || d.by ? '' : '. ' + MI_WHO_LOST)]);
                break;
            case 'fix-done':
                if (d.notStarted) { out.push(['is-wait', ev.at, miNoStop(d.message || 'Not started')]); break; }
                out.push([d.ok ? '' : 'is-bad', ev.at, (d.ok ? 'The start answered' : d.ok === false ? 'The start is recorded as failed' : 'The start answered, but its result cannot be read') + (d.message ? ': ' + miNoStop(d.message) : '') + (ev.lost ? '. ' + MI_WHO_LOST : '')]);
                break;
            case 'fix-stopped':
                out.push(['is-bad', ev.at, 'Stopped trying to ' + fixName + ' by itself after ' + (Number(d.tries) || 2) + ' tries, because the incident was still open. A System Admin has to take over.']);
                break;
            case 'fix-verified': {
                const checks = ev.nothing ? 'The checks after that ' : 'The checks after the fix '; // nothing was started: no fix to name
                out.push([d.ok ? '' : 'is-bad', ev.at, checks + (d.ok ? 'passed: ' + maintenanceVerdict.fixProof(miCheckOf(ev))
                    : d.ok !== false ? 'ran, but their result cannot be read'
                        : d.service ? 'failed: the kiosk server answers, but the wall page or its data does not load from it'
                            : 'failed: the kiosk server did not answer every time')]);
                break;
            }
            case 'email': {
                const admins = (Number(d.count) || 0) + ' admin' + (Number(d.count) === 1 ? '' : 's');
                out.push(['', ev.at, (d.kind === 'found' ? 'Emailed the fault to ' : d.kind === 'reminder' ? 'Emailed a reminder to ' : 'Emailed how it ended to ') + admins + (d.late ? ' (sent late)' : '')]);
                break;
            }
            case 'verdict':
                if (d.verdict === 'false-alarm') out.push(['', ev.at, 'Marked as a false alarm by ' + (d.by || 'a System Admin')]);
                break;
            case 'resolved':
                if (d.reason === 'false-alarm') break;
                out.push(['', ev.at, d.reason === 'detector-off' ? 'Closed, because its detector was switched off'
                    : d.reason === 'not-soon' ? 'At the speed of the newest readings the disk would not be full soon enough for this alarm, so the incident closed'
                    : d.reason === 'database-back' ? (d.endKnown === false || (miEndUnknown(inc) && miMs(ev.at) === miMs(inc.resolved_at)) ? 'The last failed check on record. ' + (wentOn(ev) ? 'The checks paused after it' : 'When the database answered again is not known') : 'The database answered again, so the incident closed')
                        : d.reason === 'starter-restart' ? 'startAll.js started the admin server again'
                            : d.reason === 'update-put-back' ? 'The installer put ' + miBuild(miEv(inc).from, 'the previous build') + ' back'
                            : d.by ? 'Closed by ' + d.by : !d.auto ? 'The incident closed' : inc.test ? 'The test incident closed by itself' : 'The alarm was off, so the incident closed']);
                break;
            default:
        }
    }
    return out;
}

// what the list of changes never holds. Change this line when one of these gets its own audit row
const MI_NOT_LISTED = 'This list does not hold sign ins, views, downloads and exports, starts and stops by the operating hours, or an archive run that has not ended yet.';

// which log lines of those 30 minutes could not be read, '' when all of them were
function miFileLogsNote(file) {
    const logs = file.logs, missing = 'so its warnings and errors may be missing here.';
    if (!logs) return 'It is not known which server log lines could be read, so warnings and errors may be missing here.';
    return [
        ...logs.unread.map((name) => 'The log file of the ' + name + ' server could not be read, ' + missing),
        ...logs.missing.map((name) => 'The ' + name + ' server has no log file (a server makes it when it starts, so it was removed, could not be made, or the server has not started since this was added), ' + missing),
        ...(logs.from && !(file.notKept || {}).logs ? ['The server log lines that could be read start ' + miAt(logs.from) + ', so warnings and errors before that may be missing here.'] : []),
        ...(logs.until ? ['The server log lines were last read ' + miAt(logs.until) + ', so warnings and errors after that may be missing here.'] : [])
    ].join(' ');
}

// what could not be read of the changes themselves, '' when all of them were
function miFileUnreadNote(file) {
    const { readable, damaged, unread, only } = file.waiting || {}, some = (n, one, more) => (n ? [n + (n === 1 ? ' entry of this time ' + one : ' entries of this time ' + more)] : []);
    return [
        ...(only ? ['Only changes that are not saved in the database yet are shown.'] : []),
        ...(readable ? [] : ['Changes that are not saved yet could not be read.']),
        ...some(damaged, 'is damaged and cannot be shown.', 'are damaged and cannot be shown.'),
        ...some(unread, 'was not opened and is not shown.', 'were not opened and are not shown.')
    ].join(' ');
}

// older versions wrote no row for many changes, so for an incident from before that a missing row proves nothing
function miFileSinceNote(file) {
    const what = 'Changes of the operating hours, Start, Close, the mode and some other settings ';
    if (!Number.isFinite(file.allSince)) return what + 'may be missing for older incidents.';
    return miMs(file.from) < file.allSince ? what + 'have rows only since ' + miStamp(new Date(file.allSince).toISOString()) + '.' : '';
}

// under the list of changes: how many rows are not shown, which records do not reach back to those 30 minutes, and what
// the list never holds
function miFileChangesNote(file) {
    const cut = file.leftOut || {}, kept = file.notKept || {}, some = (n, one, more) => (n ? [n + ' ' + (n === 1 ? one : more)] : []);
    const left = [...some(cut.actions, 'recorded action', 'recorded actions'), ...some(cut.logs, 'line of the server logs', 'different lines of the server logs')];
    return [[
        left.length ? 'Only the newest ' + file.changes.length + ' rows are shown, recorded actions first. Not shown: ' + (file.atLeast ? 'at least ' : '') + left.join(' and ') + '.' : '',
        miFileUnreadNote(file), miFileSinceNote(file),
        kept.actions ? 'The admin actions are kept for ' + kept.actions + ' days, so older ones may be missing here.' : '',
        kept.logs ? 'The server log lines are kept for ' + kept.logs + ' days, so warnings and errors of that time may be missing here.' : '',
        miFileLogsNote(file)
    ].filter(Boolean).join(' '), MI_NOT_LISTED];
}

// a part of the evidence that a reader opens; the line above it says what is inside. It stays open when the file is painted
// again. open: it is open by itself
const miFold = (name, title, inner, more, open) => '<details class="mt-fold" data-k="' + miEsc(mi.fileId + ':' + name) + '"' + (open ? ' data-d open' : '') + '><summary data-act="fold" data-h="' + name + '"><b>' + miEsc(title) + '</b>' + (more ? '<span>' + miEsc(more) + '</span>' : '') + '</summary>' + inner + '</details>';
// "1 seen, 3 not seen"
const miCounts = (words) => [...new Set(words)].map((w) => words.filter((x) => x === w).length + ' ' + w.charAt(0).toLowerCase() + w.slice(1)).join(', ');

// "3 recorded actions and 2 different lines of the server logs": the kiosk records its own ones too
function miChangesSay(changes) {
    const actions = changes.filter((c) => c.tag === 'Admin actions').length, logs = changes.length - actions;
    return [actions ? actions + ' recorded action' + (actions === 1 ? '' : 's') : '', logs ? logs + (logs === 1 ? ' line' : ' different lines') + ' of the server logs' : ''].filter(Boolean).join(' and ');
}
// Whether the file itself sends the reader to the list of changes: the lines of the server logs are the incident, a step of the
// advice or a thing to check does, or a changed setting or a job came before earlier incidents of this kind and before this one
// too. Part 6 says that, and a possible cause under the list can. Its words are not always ours, so one word is enough
const MI_CHANGED = /settings?|admin action|archive|clean ?up/i;
function miChangesMarked(file, inc) {
    const { steps, unknown } = file.guidance || {}, factors = file.investigation && file.investigation.factors;
    return inc.detector === 'logs' || (Array.isArray(steps) && steps.some((s) => s && s.key === 'changes')) || (Array.isArray(unknown) && unknown.some((u) => u && String(u.check).startsWith('Look in part 4 '))) ||
        (Array.isArray(factors) && factors.some((f) => f && ['admin', 'job'].includes(f.key) && f.finding && f.more !== false && f.here === true)) ||
        miCauses(inc).some((c) => MI_CHANGED.test(c.cause));
}

function miFileChanges(extra, inc, data) {
    let body;
    if (extra.error) body = '<p class="mt-soft">What changed could not be read.</p>';
    else if (!extra.file) body = '<p class="mt-soft">Reading what changed.</p>';
    else if (!Array.isArray(extra.file.changes)) body = '<p class="mt-soft">What changed could not be read.</p>';
    else {
        const { changes, notKept = {} } = extra.file, [note, never] = miFileChangesNote(extra.file);
        const none = miFileUnreadNote(extra.file) ? 'No changed setting was found in the part that could be read.' : notKept.actions ? 'No record of a change is left.' : notKept.logs || miFileLogsNote(extra.file) ? 'No changed setting was found in these 30 minutes.'
            : 'No changed setting and no logged error was found in these 30 minutes.';
        if (!changes.length) body = '<p>' + miEsc(none) + '</p>' + (note ? '<p class="mt-soft">' + miEsc(note) + '</p>' : '');
        else {
            // the line of the fold says it once when every row is of the same kind
            const fold = changes.length > 1, tags = !fold || changes.some((c) => c.tag !== changes[0].tag);
            const list = '<ul class="mt-log">' + changes.map((c) => '<li><time>' + miEsc(miClock(c.at)) + '</time><span>' + miT(c.text) + (c.tag && tags ? '<small>' + miEsc(c.tag) + '</small>' : '') + '</span></li>').join('') + '</ul>';
            body = (fold ? miFold('changes', 'In this list', list, miChangesSay(changes), miChangesMarked(extra.file, inc)) : list) + (note ? '<p class="mt-soft mt-gap">' + miEsc(note) + '</p>' : '');
        }
        body += miFold('never', 'What this list never holds', '<p class="mt-soft">' + miEsc(never) + '</p>');
    }
    const answered = miAnswered(inc, data), causes = answered ? [] : miCauses(inc), when = extra.file ? miClock(extra.file.to) : '';
    const likely = causes.length ? '<div class="mt-gap">' + causes.map(miCauseHtml).join('') + incidentAiNote(inc.advice) + '</div>' : inc.advice && !answered ? '<p class="mt-soft mt-gap">No likely cause found.</p>' : '';
    return '<section class="mt-fsec"><h4><i>' + miFileNo(inc).changes + '</i>What changed in the 30 minutes before' + miEsc(when && ' ' + when) + '</h4>' + body + (typeof maintenanceBurst !== 'undefined' ? maintenanceBurst.file(data) : '') + likely + '</section>';
}

// a test incident has no part "What visitors met", so the two parts after it move up
const miFileNo = (inc) => (inc.test || inc.detector === 'test' ? { changes: 3, reads: 4 } : { changes: 4, reads: 5 });

function miFileReads(extra, data, inc = {}) {
    const reading = extra.file ? extra.file.reading : null;
    let body, when = 'at that moment';
    if (extra.error) body = '<p class="mt-soft">The readings could not be read.</p>';
    else if (!extra.file) body = '<p class="mt-soft">Reading the server PC readings.</p>';
    else if (!reading) body = '<p class="mt-soft">' + (extra.file.readingFailed ? 'The reading of the server PC could not be read.' : 'No reading of the server PC was kept for that moment.') + '</p>';
    else {
        const vals = MI_READS.map(([k]) => (reading[k] === null || reading[k] === undefined || !Number.isFinite(Number(reading[k])) ? null : Math.round(Number(reading[k]))));
        const have = vals.filter((v) => v !== null);
        if (miMs(reading.at) !== null) when = miAt(reading.at);
        body = '<div class="mt-reads">' + MI_READS.map(([k, label], i) => '<div class="mt-read" data-k="' + k + '"' + (vals[i] === null ? '' : ' data-v="' + vals[i] + '"') + '><span>' + label + '</span><b>' +
            (vals[i] === null ? 'n/a' : vals[i] + '<small>%</small>') + '</b><u><i></i></u></div>').join('') + '</div><p class="mt-soft mt-gap">' +
            (have.some((v) => v >= MI_HIGH) ? 'A reading above ' + MI_HIGH + '% is too high.' : have.length === MI_READS.length ? 'All four were normal.' : 'The readings it has were normal.') + '</p>';
    }
    return '<section class="mt-fsec"><h4><i>' + miFileNo(inc).reads + '</i>The readings ' + miEsc(when) + '</h4>' + body + miFileProgrammes(data, extra) + miFileServers(extra) + miFileGuidance(extra) + '</section>';
}

// the busiest programmes saved when a CPU or memory incident opened (a "programmes" event); the list is of that moment, not
// now. An incident that opened more than once can have a list for each opening, so only the one of the opening this file is
// about counts: the ids only go up, so it is the list written after that opening and before the next one. When that opening
// is not in the history, the times decide
function miFileProgrammes(data, extra) {
    if (!data || !Array.isArray(data.events)) return '';
    const to = extra && extra.file ? miMs(extra.file.to) : miMs(data.started);
    const events = data.events.filter((ev) => ev && ev.detail).slice().sort((a, b) => a.id - b.id);
    const isOpening = (ev) => ev.type === 'opened' || ev.type === 'reopened';
    const opening = events.findLast((ev) => isOpening(ev) && miMs(ev.at) === to);
    const after = events.filter((ev) => (opening ? ev.id > opening.id : miMs(ev.at) >= to));
    const next = after.findIndex(isOpening);
    const saved = (next < 0 ? after : after.slice(0, next)).findLast((ev) => ev.type === 'programmes');
    const inc = data.incident || {};
    if (!saved) {
        // reading the list takes some seconds, and only these incidents keep one (keptFor in processes.js)
        const kept = ['spike', 'timeOfDay', 'drift'].includes(inc.detector) && ['cpu', 'memory'].includes(inc.subject) && !inc.test;
        if (!kept || to === null || Date.now() - to < 60000) return '';
        const time = miAt(new Date(to).toISOString());
        return '<p class="mt-soft mt-gap">' + miEsc(opening ? 'No list of the busiest programmes was saved when it opened ' + time + ', so which ones were busy then is not known.'
            : 'The opening ' + time + ' is not in the history that this page has read, so the list of the busiest programmes of that moment could not be read yet.') + '</p>';
    }
    const d = saved.detail, when = ' This list was saved ' + miEsc(miAt(saved.at)) + '.';
    const list = Array.isArray(d.programmes) ? d.programmes : [];
    const by = d.by === 'memory' ? 'by memory' : 'by CPU';
    if (!list.length) return '<p class="mt-soft mt-gap">No programme stood out ' + by + ' when it opened.' + when + '</p>';
    const one = (p) => miEsc(p.name) + ' (' + (Number.isFinite(Number(p.cpu)) ? Math.round(Number(p.cpu)) + '% CPU, ' : '') + (Number.isFinite(Number(p.memoryMb)) ? Math.round(Number(p.memoryMb)) + ' MB' : 'memory not read') + ')';
    return '<p class="mt-gap mt-inv-progs"><b>Busiest programmes ' + by + ' when it opened:</b> ' + list.map(one).join(', ') + '.' + when + '</p>';
}

// under the readings: what the readings from inside the admin and kiosk servers say (serverDiagnosis.js on the server)
const MI_SRV_TAG = { seen: 'Seen', 'not seen': 'Not seen', 'not seen in the readings kept': 'Not seen in the readings kept', 'not known': 'Not known' };
const miSrvSoft = (text) => (text ? '<p class="mt-soft">' + miEsc(text) + '</p>' : '');
const miSrvN = (d, k) => (d && d.readings && Number.isFinite(Number(d.readings[k])) ? Number(d.readings[k]) : 0);
const miSrvCount = (d) => miSrvN(d, 'admin') + miSrvN(d, 'kiosk');
const miSrvList = (list) => (Array.isArray(list) ? list : []);
// a saved copy's result the page can draw: every cause an object with a known verdict, and every list a list of text.
// The server checks this too; a copy that fails it here is still said as one that could not be read, never drawn
const miSrvTexts = (list) => Array.isArray(list) && list.every((t) => typeof t === 'string');
const miSrvWhole = (d) => !!d && typeof d === 'object' && miSrvTexts(d.unknown) && Array.isArray(d.causes) && d.causes.every((c) => !!c && typeof c === 'object'
    && typeof c.title === 'string' && Object.keys(MI_SRV_TAG).includes(c.verdict) && miSrvTexts(c.for) && miSrvTexts(c.against) && miSrvTexts(c.unknown));
// the saved copies with every copy the page cannot draw marked as one that could not be read
const miSrvChecked = (ev) => (ev && typeof ev === 'object' ? {
    ...ev,
    episodes: miSrvList(ev.episodes).filter((e) => !!e && typeof e === 'object').map((e) => (e.unreadable || miSrvWhole(e.diagnosis) ? e : { episodeStart: e.episodeStart, unreadable: true })),
    removed: miSrvList(ev.removed).filter((r) => !!r && typeof r === 'object')
} : ev);

// one diagnosis as the page shows it: the one from the readings still kept, or a copy saved while they were kept
// (incidentEvidence.js on the server). above and below are the lines before and after the lead
function miSrvBody(d, first, above, below) {
    const lead = first + 'From ' + miClock(d.from) + ' to ' + miClock(d.to) + ' the admin server kept ' + miSrvN(d, 'admin') + ' reading' + (miSrvN(d, 'admin') === 1 ? '' : 's') +
        ' and the kiosk server ' + miSrvN(d, 'kiosk') + ' (one every 30 s).';
    const lines = (list, cls) => miSrvList(list).map((t) => '<small class="' + cls + '">' + miEsc(t) + '</small>').join('');
    const items = miSrvList(d.causes).map((c) => '<li data-v="' + miEsc(String(c.verdict).split(' ').join('-')) + '"><span class="mt-inv-here">' +
        miEsc(MI_SRV_TAG[c.verdict] || c.verdict) + '</span>' + miEsc(c.title) + lines(c.for, 'mt-srv-for') + lines(c.against, 'mt-srv-against') + lines(c.unknown, 'mt-srv-unknown') + '</li>').join('');
    return above.map(miSrvSoft).join('') + miSrvSoft(lead) + below.map(miSrvSoft).join('') + miSrvList(d.unknown).map(miSrvSoft).join('') +
        (items ? '<ul class="mt-inv-list mt-srv-list">' + items + '</ul>' : '');
}

// what is said above a saved copy: when it was saved, and what it lacks. A copy without readings says so in words,
// so its "not known" results are not taken for a quiet server
const MI_SRV_NAME = { admin: 'the admin server', kiosk: 'the kiosk server' };
// the servers whose readings could not be read when a saved copy was made, in words. '' when every read worked
const miSrvUnread = (e) => Object.keys(MI_SRV_NAME).filter((s) => e.readingsState && e.readingsState[s] === 'unreadable').map((s) => MI_SRV_NAME[s]).join(' and ');
// why a saved copy holds no readings. Readings that could not be read are never said as "were not on disk"
function miSrvEmpty(e) {
    const unread = miSrvUnread(e);
    if (!unread) return 'no readings of that time were on disk when the copy was made';
    return 'the readings of ' + unread + ' could not be read when the copy was made' + (unread.includes(' and ') ? '' : ' and no readings of the other server were on disk then');
}
function miSrvSaved(e, ev) {
    // a copy that is not closed says only that, and when it was last written: why it is still open cannot be known here
    const notes = [e.state === 'final' ? 'Saved on ' + miStamp(e.finalisedAt || e.capturedAt) + ' from the readings of that time.'
        : 'This copy of the readings of that time has not been closed yet. It was last updated on ' + miStamp(e.capturedAt) + '.'];
    const unread = miSrvUnread(e), empty = miSrvEmpty(e);
    if (e.readingsAvailable === false) notes.push(empty.charAt(0).toUpperCase() + empty.slice(1) + ', so it shows nothing about these minutes.');
    else if (unread) notes.push('The readings of ' + unread + ' could not be read when the copy was made, so readings that this copy does not hold may still have been on disk.');
    // a server's lines that end before the minutes judged end: the copy does not cover that end. The missing readings
    // there may also come from a PC clock that was wrong when the copy was made, so nothing more is said about them
    const to = miMs(e.diagnosis && e.diagnosis.to);
    for (const s of Object.keys(MI_SRV_NAME)) {
        const end = e.readingsEnd && e.readingsState && e.readingsState[s] === 'read' ? miMs(e.readingsEnd[s]) : null;
        if (end !== null && to !== null && end < to) {
            notes.push('The last reading of ' + MI_SRV_NAME[s] + ' in this copy is from ' + miClock(e.readingsEnd[s]) + ', before these minutes end at ' + miClock(e.diagnosis.to) +
                ', so this copy does not show what ' + MI_SRV_NAME[s] + ' did after that.');
        }
    }
    if (Number.isFinite(Number(ev.rulesNow)) && Number.isFinite(Number(e.rulesVersion)) && Number(e.rulesVersion) !== Number(ev.rulesNow)) notes.push('The rules it was judged by have changed since then.');
    return notes;
}

const miSrvRemoved = (r, ev) => 'removed on ' + miStamp(r.at) + (r.why === 'age' && Number.isFinite(Number(ev.maxAgeDays))
    ? ' because saved copies are kept for ' + Number(ev.maxAgeDays) + ' days.' : ' to stay within the storage limit.');
// a file larger than a copy can be was removed without being read, so nothing says it ever was a copy
const miSrvTooLarge = (r) => 'The file saved for this time was larger than a saved copy can be, so it was removed on ' + miStamp(r.at) + ' without being read.';
const miSrvLost = (ev) => (ev.removedListComplete ? '' : ' The list of removed copies is not complete, so a copy may have been saved and removed since.');

// the readings still kept hold nothing for the minutes around this start: why, in words
function miSrvWhy(startMs, ev) {
    if (ev === undefined) return '';
    if (ev === null) return 'The saved copies of the readings could not be read.';
    const at = (e) => miMs(e.episodeStart) === startMs;
    const saved = miSrvList(ev.episodes).find(at), removed = miSrvList(ev.removed).find(at);
    if (saved && saved.unreadable) return 'A copy of these readings was saved, but the saved copy could not be read.';
    if (saved) {
        return (saved.state === 'final' ? 'A copy was saved on ' + miStamp(saved.finalisedAt || saved.capturedAt) : 'A copy that has not been closed yet was last updated on ' + miStamp(saved.capturedAt)) +
            ', but ' + miSrvEmpty(saved) + ', so nothing is known about these minutes.';
    }
    if (removed && removed.why === 'size') return miSrvTooLarge(removed);
    // a note that cannot say whose copy it was (the copy could not be read when it was removed) is never said as this one's
    if (removed && removed.matched !== true) return 'A file saved for this time could not be read when it was ' + miSrvRemoved(removed, ev) + ' So it is not known whether it was a copy of these readings.';
    if (removed) return 'A copy of these readings was saved. It was ' + miSrvRemoved(removed, ev);
    const days = Number(ev.readingsKeptDays);
    if (!Number.isFinite(days) || startMs === null || Date.now() - startMs <= days * MI_DAY) return '';
    return 'The readings of that time are no longer kept (they are deleted after ' + days + ' days) and no copy of them was saved.' + miSrvLost(ev);
}

// the saved copies for the other times this incident opened, one line each; a click opens a copy's own result.
// mainMs is the start shown above (null when nothing is shown above); said: a line above already said the copies could not be read
function miSrvOthers(mainMs, ev, reopened, said) {
    if (ev === undefined) return '';
    if (ev === null) return reopened && !said ? miSrvSoft('The saved copies of the readings for the earlier times it opened could not be read.') : '';
    const elsewhere = (e) => miMs(e.episodeStart) !== null && miMs(e.episodeStart) !== mainMs;
    // a removed file that cannot say whose it was may be of another incident that had this id, so its time is not listed
    // as a time this incident opened
    const unsure = miSrvList(ev.removed).some((r) => r.matched !== true && elsewhere(r))
        ? ' A file removed for another time that could not show which incident it belonged to is not listed.' : '';
    const others = [...miSrvList(ev.episodes), ...miSrvList(ev.removed).filter((r) => r.matched === true).map((r) => ({ ...r, removed: true }))]
        .filter(elsewhere)
        .sort((a, b) => miMs(a.episodeStart) - miMs(b.episodeStart));
    if (!others.length) return reopened ? miSrvSoft('No copy of the readings was saved for the earlier times it opened.' + unsure + miSrvLost(ev)) : '';
    const rows = others.map((e) => {
        const when = '<b>' + miEsc(miClock(e.episodeStart)) + '</b> ';
        if (e.removed) return '<p class="mt-srv-ep">' + when + miEsc('The saved copy was ' + miSrvRemoved(e, ev)) + '</p>';
        if (e.unreadable || !e.diagnosis) return '<p class="mt-srv-ep">' + when + 'The saved copy could not be read.</p>';
        const counts = Object.keys(MI_SRV_TAG).map((v) => [miSrvList(e.diagnosis.causes).filter((c) => c.verdict === v).length, MI_SRV_TAG[v].toLowerCase()])
            .filter(([n]) => n > 0).map(([n, tag]) => n + ' ' + tag);
        const short = (e.readingsAvailable === false ? [miSrvEmpty(e)] : counts).concat(e.state === 'final' ? [] : ['not closed yet']).join(', ');
        return '<details class="mt-srv-ep" data-k="' + miMs(e.episodeStart) + '"><summary>' + when + miEsc(short) + '</summary>' + miSrvBody(e.diagnosis, '', miSrvSaved(e, ev), []) + '</details>';
    }).join('');
    return '<h5 class="mt-srv-more">' + (mainMs === null ? 'Saved copies of the readings' : 'Other times it opened') + '</h5>' +
        miSrvSoft('A copy of the readings is saved each time the incident opens, while those readings are still kept. A time that is not listed here has no saved copy.' + unsure + miSrvLost(ev)) + rows;
}

function miFileServers(extra) {
    const s = extra.file ? extra.file.servers : undefined;
    if (extra.error || s === undefined) return '';
    const ev = miSrvChecked(extra.file.evidence);
    const TITLE = 'Inside the admin and kiosk servers', wrap = (inner) => '<div class="mt-srv"><h5>' + TITLE + '</h5>' + inner + '</div>';
    if (s === null) return wrap('<p class="mt-soft">The readings from inside the servers could not be read.</p>' + miSrvOthers(null, ev, false, false));
    if (s.test) return wrap('<p class="mt-soft">This is a test incident, so the real readings from inside the servers are not shown for it.</p>');
    if (!s.used) return wrap('<p class="mt-soft">The readings from inside the servers are not used for this kind of incident.</p>');
    const startMs = miMs(s.started);
    // the copy saved for this start is shown when it holds more readings than are still kept
    const saved = ev && startMs !== null ? miSrvList(ev.episodes).find((e) => miMs(e.episodeStart) === startMs && e.diagnosis && !e.unreadable) : null;
    const copy = saved && miSrvCount(saved.diagnosis) > miSrvCount(s) ? saved : null;
    const d = copy ? copy.diagnosis : s;
    const why = copy || miSrvCount(s) > 0 ? '' : miSrvWhy(startMs, ev);
    const first = d.reopened && d.started ? 'It opened again at ' + miClock(d.started) + ', so these are the minutes around that latest start. ' : '';
    const found = miSrvList(d.causes).map((c) => MI_SRV_TAG[c.verdict] || String(c.verdict));
    return miFold('servers', TITLE, miSrvBody(d, first, copy ? miSrvSaved(copy, ev) : [], why ? [why] : []) +
        '<p class="mt-soft mt-inv-note">Seen means the readings show it in these minutes. It does not prove it caused the incident.</p>' +
        miSrvOthers(startMs, ev, Boolean(s.reopened), ev === null && Boolean(why)), why ? 'no readings kept' : found.length ? miCounts(found) : 'no result');
}

// under those findings: advice in plain words that follows them (staffGuidance.js on the server). It is only text to read:
// nothing here can be pressed, and it is the same whether AI advice is on or off.
const MI_GUIDE_NOTE = 'This advice follows fixed rules on the findings above. It does not use AI and it starts nothing by itself.';
const MI_GUIDE_SEEN = ' Confirmed is what the findings above mark as Seen: the readings show it, which is not proof that it caused the incident.';
function miFileGuidance(extra) {
    const g = extra.file ? extra.file.guidance : undefined;
    if (extra.error || !g) return '';
    const list = (k) => (Array.isArray(g[k]) ? g[k].filter((x) => x && typeof x === 'object') : []);
    const item = (v, tag, text, small) => '<li' + (v ? ' data-v="' + v + '"' : '') + '><span class="mt-inv-here">' + tag + '</span>' + miEsc(text) +
        small.map((t) => '<small>' + miEsc(t) + '</small>').join('') + '</li>';
    const steps = list('steps').filter((s) => miStr(s.text));
    const seen = list('seen'), against = list('against');
    // a cause the readings show while some of them point away is one line here, not two
    const same = (a, c) => typeof a.key === 'string' && a.key !== '' && a.key === c.key;
    const away = (c) => against.some((a) => a.mixed && same(a, c));
    const told = (a) => a.mixed && seen.some((c) => same(a, c));
    // what cannot be told and has the same check is one line, so the check is given once.
    // A check that is also given as a step is not printed at all.
    const unknown = [];
    list('unknown').forEach((u) => {
        const check = miStr(u.check) && !steps.some((s) => s.text === u.check) ? miStr(u.check) : '';
        const group = check ? unknown.find((x) => x.check === check) : null;
        if (group) group.texts.push(miStr(u.text));
        else unknown.push({ texts: [miStr(u.text)], check: check });
    });
    // the sentences behind a cause are in the findings above, so only its name is repeated here
    const items = [].concat(
        seen.map((c) => item('seen', away(c) ? 'Confirmed, but some readings speak against it' : 'Confirmed by the readings', c.title, [])),
        list('possible').map((p) => item('', 'Possible, not confirmed', p.text, [])),
        // only findings that say they are firm get the firm tag
        against.filter((a) => !told(a)).map((a) => (a.mixed ? item('not-seen-in-the-readings-kept', 'Some readings speak against it', a.title, [])
            : a.limited === false ? item('not-seen', 'Unlikely', a.title, []) : item('not-seen-in-the-readings-kept', 'Not seen in the readings kept', a.title, []))),
        unknown.map((u) => item('not-known', 'Could not be checked', u.texts.filter(Boolean).join(' '), u.check ? ['To find out: ' + u.check] : [])));
    if (!items.length && !steps.length) return '';
    const note = '<p class="mt-soft mt-inv-note">' + MI_GUIDE_NOTE + (seen.length ? MI_GUIDE_SEEN : '') + '</p>';
    const point = [[seen.length, 'confirmed'], [list('possible').length, 'possible'], [unknown.length, 'could not be checked']].filter(([n]) => n).map(([n, word]) => n + ' ' + word).join(', ');
    return (items.length ? miFold('points', 'What the readings point to', '<ul class="mt-inv-list mt-srv-list">' + items.join('') + '</ul>' + note, point || 'no cause confirmed') : '') +
        (steps.length ? '<div class="mt-srv mt-guide"><h5>What you can do</h5><ol class="mt-inv-list">' + steps.map((s) => '<li>' + miEsc(s.text) + '</li>').join('') + '</ol>' + (items.length ? '' : note) + '</div>' : '');
}

// section 3: what visitors met while it was open (maintenanceImpact.js words the server's counts)
const miImpactCtx = (inc) => ({ test: Boolean(inc.test || inc.detector === 'test'), short: incidentShort, clock: (ms) => miClock(new Date(ms).toISOString()), at: (ms) => miAt(new Date(ms).toISOString()) });
function miFileImpact(extra, inc) {
    const wrap = (inner) => '<section class="mt-fsec mt-imp"><h4><i>3</i>What visitors met</h4>' + inner + '</section>';
    if (inc.test || inc.detector === 'test') return '';
    if (extra.error) return wrap('<p class="mt-soft">What visitors met could not be read.</p>');
    if (!extra.file) return wrap('<p class="mt-soft">Counting the sign offs.</p>');
    const r = maintenanceImpact.during(extra.file.impact || null, miImpactCtx(inc));
    if (!r) return '';
    return wrap('<p><b>' + miEsc(r.lead) + '</b></p>' + r.lines.map((l) => '<p>' + miEsc(l) + '</p>').join('') + r.soft.map((l) => '<p class="mt-soft">' + miEsc(l) + '</p>').join('') + miFileTiming(extra.file.impact));
}
// the fixed table of where the sign offs spent their time, under what visitors met
function miFileTiming(impact) {
    const t = maintenanceImpact.timing(impact && impact.timing, miImpactCtx({}));
    if (!t) return '';
    const items = t.causes.map((c) => '<li data-v="' + miEsc(c.verdict) + '"><span class="mt-inv-here">' + miEsc(c.tag) + '</span>' + miEsc(c.claim) + '<small>' + miEsc(c.because) + '</small></li>').join('');
    return '<h5>Where the sign offs spent their time</h5><p class="mt-soft">' + miEsc(t.lead) + '</p>' + (items ? '<ul class="mt-inv-list mt-time-list">' + items + '</ul>' : '');
}

// the level of proof the checks after a fix reached, under "How it ended"
function miFileFixProof(fix) {
    const check = fix && fix.state === 'started' ? fix.check : null;
    if (!check || check.state !== 'verified') return '';
    const text = maintenanceVerdict.fixProof(check);
    return '<h5>' + (fix.found === 'nothing' ? 'What the checks found' : 'Proof from the checks after the fix') + '</h5><p>' + miEsc(text.charAt(0).toUpperCase() + text.slice(1)) + '</p>';
}

// the proof from visitors under "How it ended"
function miFileProof(extra, inc) {
    const lines = extra.file ? maintenanceImpact.recovery(extra.file.impact || null, miImpactCtx(inc)) : [];
    return lines.length ? '<h5>Proof from visitors</h5>' + lines.map((l) => '<p>' + miEsc(l) + '</p>').join('') : '';
}

// section 6: what came before earlier incidents of the same kind (maintenanceInvestigation.js words the server's counts)
function miFileHistory(extra, inc) {
    const clock = (ms) => (Number.isFinite(Number(ms)) ? miClock(new Date(Number(ms)).toISOString()) : 'an unknown time');
    const day = (ms) => (Number.isFinite(Number(ms)) ? new Date(Number(ms)).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' }) : 'an unknown day');
    const wrap = (inner) => '<div class="mt-file-wide"><section class="mt-fsec mt-inv"><h4><i>6</i>What came before incidents like this</h4>' + inner + '</section></div>';
    if (inc.test || inc.detector === 'test') return '';
    if (extra.error) return wrap('<p class="mt-soft">The history could not be read.</p>');
    if (!extra.file) return wrap('<p class="mt-soft">Reading the history.</p>');
    const r = maintenanceInvestigation.report(extra.file.investigation || null, { test: false, openedAt: miMs(inc.opened_at), newestAt: miMs(extra.file.to), clock, day });
    if (!r) return '';
    const line = (m) => (typeof m === 'string' ? miEsc(m) : miEsc(m.pre) + miT(m.text));
    let html = '<p class="mt-inv-lead">' + miEsc(r.lead) + '</p>';
    html += (r.notes || []).map((n) => '<p class="mt-soft">' + miEsc(n) + '</p>').join('');
    html += (r.findings || []).map((f) => '<div class="mt-inv-find" data-here="' + miEsc(f.here.replace(' ', '-')) + '"><p><b>' + miEsc(f.title) + '</b></p><p>' + miEsc(f.text) + '</p><p class="mt-soft">' + miEsc(f.halves) + '</p>' +
        '<p><span class="mt-inv-here">At this incident: ' + miEsc(f.here) + '</span> ' + miEsc(f.verdict) + '</p>' + (f.look ? '<p class="mt-soft">Where to look next: ' + miEsc(f.look) + '</p>' : '') + '</div>').join('');
    if (r.preliminary && r.preliminary.length) {
        html += '<h5>Seen, but not yet a pattern</h5>' + r.preliminary.map((f) => '<div class="mt-inv-find mt-inv-prelim"><p><b>' + miEsc(f.title) + '</b></p><p>' + miEsc(f.text) + '</p><p class="mt-soft">' + miEsc(f.halves) + '</p>' +
            (f.missing ? '<p class="mt-soft">What would change this: ' + miEsc(f.missing) + '</p>' : '') + '</div>').join('');
    }
    const lead = html;
    html = (r.context || []).map((c) => '<p>' + miEsc(c) + '</p>').join('');
    html += (r.conflicting || []).map((t) => '<p class="mt-soft">' + miEsc(t) + '</p>').join('');
    html += (r.timeOnly || []).map((t) => '<p class="mt-soft">' + miEsc(t) + '</p>').join('');
    if (r.tested && r.tested.length) html += '<h5>What was checked</h5><ul class="mt-inv-list">' + r.tested.map((t) => '<li><span>' + miEsc(t.text) + '</span><small>' + miEsc(t.counts) + '</small></li>').join('') + '</ul>';
    if (r.measured && r.measured.length) html += '<h5>Measured around this incident</h5><ul class="mt-inv-list">' + r.measured.map((m) => '<li><span>' + line(m) + '</span></li>').join('') + '</ul>';
    if (r.quality) html += '<p class="mt-soft mt-gap">' + miEsc(r.quality) + '</p>';
    if (html) html = miFold('history', 'What was checked and measured', html, [[(r.tested || []).length, 'checked'], [(r.measured || []).length, 'measured']].filter(([n]) => n).map(([n, word]) => n + ' ' + word).join(', '));
    html = lead + html;
    if (r.state === 'findings' || r.state === 'no-cause-found') html += '<p class="mt-soft mt-inv-note">' + miEsc(maintenanceInvestigation.CAVEAT) + '</p>';
    return wrap(html);
}

// The answer first: what happened, whether it is over, what visitors met and what to do now. Every line repeats what the parts
// below or the panel say, and none of them guesses
// Nothing is left to do about the fault, but a visitor whose email failed in that time can still wait for it. The list behind "Needs you" goes back 7 days (DAYS in backend/features/trace/emailsLeft.js)
function miMailsLeft(inc, extra) {
    const met = (extra.file && extra.file.impact) || {}, { emailsFailed = 0, emailsLater = 0, emailsGone = 0, emailsUnread = 0 } = met.during || {}, n = emailsFailed - emailsLater - emailsGone;
    if (!(n > 0) || inc.test || inc.detector === 'test') return '';
    if (emailsUnread) return 'Whether the visitor emails that failed then went out later could not be read. ';
    return (n === 1 ? '1 visitor email failed then, and no later one is on record.' : n + ' visitor emails failed then, and no later ones are on record.')
        + (Date.now() - miMs(met.from) < 7 * 86400000 ? (n === 1 ? ' If it can still be sent, it stands' : ' The ones that can still be sent stand') + ' under "Needs you" on the Dashboard. ' : ' ');
}
function miFileShort(key, inc, extra, end) {
    const done = miDone(inc), test = inc.test || inc.detector === 'test', over = !done && !test ? miOver(inc) : '', false0 = inc.verdict === 'false-alarm';
    const g = extra.file && extra.file.guidance, seen = g && Array.isArray(g.seen) ? g.seen.filter((c) => c && miStr(c.title)) : [];
    const cause = seen.length ? 'The readings show: ' + miNoStop(miStr(seen[0].title)) + (seen.length > 1 ? ', and ' + (seen.length - 1) + ' more' : '') + '. That does not prove the cause.' : g && g.state === 'read' && !false0 ? 'The readings name no cause, so it is not known.' : '';
    const effect = miEffectRows(inc)[0][1];
    const met = test || !extra.file ? null : maintenanceImpact.during(extra.file.impact || null, miImpactCtx(inc));
    const go = done ? '' : miBandFix(inc), rest = miIsOver(inc) || go === 'over' || miTabletRests(inc), mails = miMailsLeft(inc, extra), none = mails + ((done || rest) && miTabletsAfter(inc) || (mails ? 'The fault needs nothing more.' : 'Nothing now.'));
    const rows = [
        ['What happened', effect + (cause ? ' ' + cause : '')],
        ['Is it over', '<b>' + miEsc(over ? { gone: 'Not found any more', old: 'Not checked lately', fixed: 'Fix ran, checks passed' }[over] : end[1]) + '.</b> ' + miEsc(end[2]), true],
        test ? null : ['What visitors met', extra.error ? 'It could not be read.' : !extra.file ? 'Counting the sign offs.' : met ? met.lead : ''],
        ['What to do', done ? none + (g && Array.isArray(g.steps) && g.steps.length && !false0 ? ' To find the cause, see "What you can do" in part 5.' : '')
            : go === 'running' ? 'Nothing now. The fix is running or being checked.' : rest ? none : miCardOf(miData(key)) || '<button type="button" class="ui-btn ui-btn-primary" data-act="to-panel" data-inc="' + miEsc(key) + '">' + (go === 'offer' ? 'Show the fix to approve' : 'Show the next step') + '</button>', !done && !rest && go !== 'running']
    ].filter((row) => row && row[1]);
    return '<dl class="mt-short">' + rows.map(([name, text, html]) => '<div><dt>' + name + '</dt><dd>' + (html ? text : miEsc(text)) + '</dd></div>').join('') + '</dl>';
}

function miPaintFile() {
    const file = document.getElementById('mt-file');
    if (!file || !mi.fileId) return;
    const key = mi.fileId, inc = miIncident(key), data = miData(key);
    // over the sheet of a sign off that names it: the way back stands first, as "Back to the list" does in the sheet (rfOver)
    const over = miOverSheet();
    const close = '<button type="button" class="mt-x" data-act="close-file" aria-label="Close the incident file">' + uiIcon('close', 14) + '</button>';
    const top = '<div class="mt-file-head">' + (over ? '<span class="mt-soft mt-file-back"><button type="button" class="ui-link" data-act="back-file">Back to the sign off</button></span>' + close : '') + '<span class="mt-file-kicker">Incident file</span>' + (over ? '' : close);
    if (!inc) {
        miSet(file, top + '<h3 id="mt-file-title">Incident #' + miEsc(key) + '</h3></div><div class="mt-file-body"><div><p class="mt-soft">' +
            (mi.gone.has(key) ? 'This incident could not be found. It may have been removed.' : mi.loading.has(key) ? 'Reading the incident file.' : 'This incident could not be read.') + '</p></div><div></div></div>');
        return;
    }
    const entry = mi.files.get(key), st = miFileStand(key, inc, data, entry);
    miFileFollow(key, data, entry, st);
    const extra = miFileView(key, inc, data, entry, st);
    const note = extra.note ? '<p class="mt-soft mt-file-ep">' + miEsc(extra.note.trim()) + '</p>' : '';
    const end = miEnding(inc), fix = miFix(inc, data), run = miRun(inc), step = miStepOf(inc), seen = Number(inc.occurrences) || 0;
    const where = step ? 'Visitor sign off: ' + maintenanceVerdict.STEP[step].label.toLowerCase() : INCIDENT_DETECTOR_LABEL[inc.detector] || 'Incident';
    const logged = inc.detector === 'path' ? (inc.subject === 'wall' ? 'Logged by the wall screen check' : 'Logged by the path check') : inc.test || inc.detector === 'test' ? 'Logged as a test' : 'Logged by the detector "' + (INCIDENT_DETECTOR_LABEL[inc.detector] || inc.detector) + '"';
    const approved = run && run.automatic && run.proof ? 'No approval needed: the fix ' + (run.proof === 'nothing' ? 'was due by itself' : 'ran by itself')
        : run && run.by && !run.automatic ? 'Approved by ' + run.by
            : run && run.proof ? MI_WHO_LOST
            : fix && fix.by && !fix.automatic ? 'Approved by ' + fix.by : 'No fix was approved' + miSinceBack(inc);
    const head = top + '<h3 id="mt-file-title">' + miT(inc.title || 'Incident #' + key) + '</h3>' +
        '<div class="mt-file-meta"><span>' + miEsc(miStamp(inc.opened_at)) + '</span><span>' + miEsc(where) + '</span><span class="mt-end" data-s="' + end[0] + '">' + miEsc(end[1]) + '</span></div></div>' +
        (over && over.part === 'then' ? '<p class="mt-soft mt-file-ep mt-file-later">This file tells what is known now, not what was known at that sign off.</p>' : '');
    // who logged it and what was approved stands under the answer
    const who = '<p class="mt-file-who"><span>' + miEsc(logged) + '</span><span>' + miEsc(approved) + '</span><span>' + miEsc(miFixResult(inc, data)) + '</span>' +
        (seen > 1 ? '<span>Seen ' + miTimes(seen) + ', last ' + miEsc(miAt(inc.last_seen_at)) + '</span>' : '') + '</p>';
    const steps = miFileSteps(inc, data);
    const did = '<section class="mt-fsec"><h4><i>1</i>What the kiosk did</h4>' + (steps.length
        ? '<ul class="mt-log is-steps">' + steps.map(([cls, at, text]) => '<li' + (cls ? ' class="' + cls + '"' : '') + '><i></i><time>' + miEsc(miClock(at)) + '</time><span>' + miT(text) + '</span></li>').join('') + '</ul>'
        : '<p class="mt-soft">' + (data ? 'Nothing is written down for this incident.' : mi.loading.has(key) ? 'Reading what the kiosk did.' : 'What the kiosk did could not be read.') + '</p>') + '</section>';
    const ended = '<section class="mt-fsec"><h4><i>2</i>How it ended</h4><p><b>' + miEsc(end[1]) + '.</b></p><p>' + miEsc(end[2]) + '</p>' + miFileFixProof(fix) + miFileProof(extra, inc) + '</section>';
    // section 7: what staff checked with the step by step help for a slow database (maintenanceGuide.js), '' for other incidents
    const checked = typeof maintenanceGuide !== 'undefined' ? maintenanceGuide.file(key, data) : '';
    // one main button: the next step while there is one, printing after that
    const short = miFileShort(key, inc, extra, end);
    const foot = '<div class="mt-file-foot"><button type="button" class="ui-btn ui-btn-' + (short.includes('data-act="to-panel"') ? 'secondary' : 'primary') + '" data-act="print">Print the report</button>' +
        '<button type="button" class="ui-btn ui-btn-secondary" data-act="to-incidents">Copy incident link</button>' + miTwinButton(inc, 'ui-btn ui-btn-secondary') + '<span>Kept with the incident on this page</span></div>';
    // first what happened, then what could explain it
    const html = head + short + who + '<div class="mt-file-body"><div>' + note + did + ended + miFileImpact(extra, inc) + '</div><div>' + miFileChanges(extra, inc, data) + miFileReads(extra, data, inc) + '</div>' + miFileHistory(extra, inc) + checked + '</div>' + foot;
    if (miSet(file, html)) {
        file.querySelectorAll('.mt-read[data-v]').forEach((el) => {
            const bar = el.querySelector('u > i');
            if (bar) bar.style.width = Math.max(0, Math.min(100, Number(el.dataset.v))) + '%';
        });
    }
    // sent after the file is drawn, so a quick answer does not make the line about it flash
    const pause = entry.flight || entry.failed ? 0 : miFilePause(entry);
    if (pause && miSince(entry.at) >= pause) miLoadFile(key);
}

function miOpenFile(id) {
    const file = document.getElementById('mt-file'), shade = document.getElementById('mt-shade');
    if (!file || !shade) return;
    if (!mi.fileId) mi.fileFrom = document.activeElement;
    mi.fileId = String(id);
    if (!miFileKept(mi.fileId)) miLoadFile(mi.fileId);
    miLoadDetail(mi.fileId);
    miPaintFile();
    file.hidden = false;
    file.scrollTop = 0;
    shade.hidden = false;
    const close = file.querySelector('.mt-x');
    if (close) close.focus();
}

function miCloseFile() {
    const file = document.getElementById('mt-file'), shade = document.getElementById('mt-shade');
    if (!mi.fileId) return;
    mi.fileId = null;
    if (file) file.hidden = true;
    if (shade) shade.hidden = true;
    const from = mi.fileFrom;
    mi.fileFrom = null;
    if (from && from.isConnected && typeof from.focus === 'function') from.focus();
}

// the file lies over the sheet of a sign off: { part, id } of the fault that was pressed there (rfOver in maintenanceSignOff.js), or null
const miOverSheet = () => (typeof rf === 'undefined' ? null : rf.over);

// from the file on to the page behind it. to: what the address names then
function miFileOn(to, incident) {
    if (miOverSheet()) rfStepOn(to, incident);
    miCloseFile();
}

// the paper has no folds to open, so every part is open while it prints. A file that lies over a sheet is on the page for that time
function miPrint() {
    const file = document.getElementById('mt-file'), sheet = miOverSheet() && file.parentNode, top = file.scrollTop;
    if (sheet) document.getElementById('mt-shade').after(file);
    const root = document.documentElement, folded = [...document.querySelectorAll('#mt-file details:not([open])')];
    folded.forEach((d) => { d.open = true; });
    const done = () => { folded.forEach((d) => { d.open = false; }); root.classList.remove('mt-print-file'); window.removeEventListener('afterprint', done);
        if (sheet && miOverSheet()) { sheet.append(file); file.scrollTop = top; file.querySelector('[data-act="print"]').focus({ preventScroll: true }); } };
    root.classList.add('mt-print-file');
    window.addEventListener('afterprint', done);
    window.print();
}

async function miCopyLink() {
    if (!mi.fileId) return;
    const link = location.origin + location.pathname + '#incident=' + encodeURIComponent(mi.fileId), sheet = miOverSheet() && document.getElementById('mt-journey');
    try {
        await navigator.clipboard.writeText(link);
        showNotification('Incident link copied', 'success');
    } catch (error) {
        // no clipboard on a plain http address: copy from a hidden field
        const field = document.createElement('textarea');
        field.value = link;
        field.setAttribute('readonly', '');
        field.className = 'mt-copy-field';
        (sheet || document.body).appendChild(field); // outside an open dialog nothing can be selected
        field.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        field.remove();
        showNotification(ok ? 'Incident link copied' : 'The link could not be copied: ' + link, ok ? 'success' : 'error');
    }
    if (sheet) sheet.append(document.querySelector('.notification')); // under a window nobody sees it
}

// ---- painting and clicks ----

function miPaintAll() {
    miBind();
    const gear = document.getElementById('mt-gear');
    if (gear) gear.hidden = !incidentsIsAdmin();
    miAutoShow();
    miPaintPanel();
    mtPaintFeed();
    incidentsBadgeAgain();
    mtPaintWeek();
    if (mi.fileId) {
        miPaintFile();
        const inc = miIncident(mi.fileId);
        // an open incident's file follows what happens
        if ((!inc || !miDone(inc)) && !mi.gone.has(mi.fileId) && Date.now() - mi.fileAt > MI_FILE_FRESH_MS) miLoadDetail(mi.fileId);
    }
}

// incidents.js calls this when the list or a story changed
function mtIncidentsRepaint() {
    if (typeof mt !== 'undefined' && mt.built) mtPaint();
    else miPaintAll();
}

// from a link, the header dot or the dashboard: this incident, or the worst open one, in the fault panel
function mtShowIncident(id) {
    if (id) {
        if (history.state?.incident === String(id)) rfAddress(history.state, 'incident=' + id); // showPage wrote the name of the page there
        miShowFault(id);
        return;
    }
    const top = incidentsLoadedAt ? miOpen()[0] : null;
    if (top) miShowFault(top.id);
}

function miAct(event) {
    const el = event.target.closest('[data-act]');
    if (!el) {
        return;
    }
    const id = el.dataset.inc || mi.faultId;
    // every button of the step by step help is handled in maintenanceGuide.js
    if (typeof maintenanceGuide !== 'undefined' && maintenanceGuide.press(id, el)) return;
    if (typeof maintenanceBurst !== 'undefined' && maintenanceBurst.press(id, el)) return;
    switch (el.dataset.act) {
        case 'hide-fault': miHideFault(); break;
        case 'feed-all': miFeedAll(); break;
        case 'show-fault':
        case 'open-inc': if (el.dataset.inc) miShowFault(el.dataset.inc); break;
        case 'again': mtCheckNow().then(() => loadIncidents(true)); break;
        case 'ask': if (id) askIncidentAdvice(id, el); break;
        case 'card-all': {
            const lines = [...el.closest('.inc-card').querySelectorAll('details')], open = lines.some((line) => !line.open);
            lines.forEach((line) => { line.open = open; });
            break;
        }
        case 'approve': if (id) openIncidentApprove(id); break;
        case 'false': if (id) miAskFalse(id, el); break;
        case 'file': if (id) miOpenFile(id); break;
        case 'busiest': loadIncidentBusiest(el.dataset.kind); break;
        case 'hardware': showPage('hardware'); break;
        case 'hours': showPage('server-schedule'); break;
        case 'tablets': showHealthTablets(); break;
        case 'signoffs': {
            // the keyboard goes there too
            const title = document.getElementById('mt-sign-title');
            title.scrollIntoView({ block: 'center' });
            title.tabIndex = -1;
            title.focus({ preventScroll: true });
            break;
        }
        case 'show-policy': miShowPolicy(); break;
        case 'show-step':
            // a second click on a step closes its panel, but this button only ever shows it
            if (miPanelStep() !== el.dataset.step) miShowStep(el.dataset.step);
            else { mi.pop = true; mtIncidentsRepaint(); }
            break;
        case 'show-disk': mtlShowDisk(); break;
        case 'back-file':
        case 'close-file': if (miOverSheet()) rfOverClose(); else miCloseFile(); break;
        case 'to-signoff': rfBackTo(el.dataset.key); break; // the key from the time when the panel was drawn, because another sheet can have been open since
        case 'to-panel': miFileOn('incident=' + id, String(id)); miShowFault(id); miGoToPanel(); break;
        case 'twin': {
            const inc = miIncident(id), at = inc && miTwinAt(inc);
            if (at) { miFileOn('maintenance'); mtPlayIncident(id, at); }
            break;
        }
        case 'print': miPrint(); break;
        case 'to-incidents': miCopyLink(); break;
        case 'policy-undo': miAskRestore(el.dataset.id); break;
        case 'policy-keep': miPolicyDo('keep', el.dataset.id); break;
        default:
    }
}

function miBind() {
    if (mi.bound) return;
    const side = document.getElementById('mt-side'), band = document.getElementById('mt-band'), file = document.getElementById('mt-file');
    const shade = document.getElementById('mt-shade'), path = document.getElementById('mt-path'), steps = document.getElementById('mt-steps'), fault = document.getElementById('mt-fault');
    if (!side || !band || !file || !shade || !path || !steps || !fault) return;
    mi.bound = true;
    ['pointermove', 'pointerdown', 'wheel', 'keydown'].forEach((kind) => document.addEventListener(kind, () => { mi.moved = Date.now(); }, { passive: true }));
    [side, band, file, fault].forEach((el) => el.addEventListener('click', miAct));
    band.addEventListener('click', (event) => { if (event.target.closest('#mt-band-act[data-act^="show-"]:not([data-act="show-disk"])')) miGoToPanel(); });
    document.addEventListener('scrollend', () => mtPaintBandAct(), true);
    steps.addEventListener('click', (event) => {
        const step = event.target.closest('.mt-step');
        if (step) miShowStep(step.dataset.step);
    });
    shade.addEventListener('click', miCloseFile);
    path.addEventListener('click', (event) => {
        const node = event.target.closest('.mt-node');
        if (node) miShowPart(node.dataset.node);
    });
    path.addEventListener('keydown', (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && event.target.classList.contains('mt-tile')) {
            event.preventDefault();
            miShowPart('pc');
        }
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !incidentsPageOpen() || document.querySelector('dialog[open]')) return;
        if (mi.fileId) miCloseFile();
        else if (mi.faultId || mi.part || mi.step) miHideFault();
    });
    let fit = 0;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(fit);
        fit = requestAnimationFrame(() => { if (incidentsPageOpen()) { miPaintPanel(); } });
    });
    window.addEventListener('hashchange', () => {
        const link = /^#incident=(\d{1,10})$/.exec(location.hash);
        if (link && sessionStorage.getItem('loggedUser')) openIncidentsPage(link[1]);
    });
}

miBind();
// <Jun Kai end>
