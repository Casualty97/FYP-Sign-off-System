// <Jun Kai start>
// Maintenance & Diagnostics: the fault panel over the right column, the "Done by itself" list, the week record in the
// band and the incident file. The incidents come from incidents.js and the path checks from maintenance.js.

const mi = {
    faultId: null, part: null, policyOn: false, pop: false, auto: false,
    fileId: null, fileFrom: null, fileAt: 0, fileReq: 0, fileOnce: new Set(),
    seen: new Map(), shown: new Set(), files: new Map(), loading: new Set(), gone: new Set(),
    counts: null, feedTop: null, first: true, bound: false, html: new WeakMap(),
    policy: { change: null, undone: null, at: 0, loading: false, doing: null, shownId: null }
};

const MI_THING = { start: 'the start screen', db: 'saving feedback', questions: 'the questions', save: 'saving a sign off', mail: 'the mail login' };
// the kiosk server is not a step: it feeds the wall screen of the server PC, and the tablets use the main server
const MI_SERVICE_STEP = { database: 'db', email: 'mail' };
const MI_READS = [['cpu', 'CPU'], ['memory', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk']];
const MI_PC = ['disk', 'spike', 'timeOfDay', 'drift'];
const MI_FALSE_MS = 30 * 60000;
const MI_BACK_MS = 10 * 60000;
const MI_HIGH = 85;
const MI_PANEL_MIN = 320;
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
const miTimes = (n) => n + (n === 1 ? ' time' : ' times');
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

// writes only when the HTML changed, so a poll does not rebuild what is on screen
function miSet(el, html) {
    if (!el || mi.html.get(el) === html) return false;
    const active = document.activeElement;
    const held = active && el.contains(active) && active.dataset ? active.dataset.act : null;
    const opened = el.querySelector('details.mt-proc[open]') !== null;
    // the saved copies a reader opened in the incident file stay open, each by its own start time
    const copies = [...el.querySelectorAll('details.mt-srv-ep[open]')].map((d) => d.dataset.k);
    mi.html.set(el, html);
    el.innerHTML = html;
    if (opened) el.querySelectorAll('details.mt-proc').forEach((d) => { d.open = true; });
    if (copies.length) el.querySelectorAll('details.mt-srv-ep').forEach((d) => { if (copies.includes(d.dataset.k)) d.open = true; });
    if (held) {
        const again = el.querySelector('[data-act="' + held + '"]');
        if (again) again.focus();
    }
    return true;
}

function miText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
}

// ---- the incidents this page shows ----

// an incident outside the list, shaped like a list row from its own story
function miRowOf(data) {
    const events = Array.isArray(data.events) ? data.events : [];
    const last = (type) => events.filter((e) => e && e.type === type).pop() || null;
    const advice = last('advice'), fix = last('fix'), done = last('fix-done'), verified = last('fix-verified');
    const fixed = (fix && fix.detail) || {}, ended = (done && done.detail) || {};
    const status = data.fix ? data.fix.status || {} : null;
    // the checks after a fix count only when they came after its last run, and (when both carry one) for the same attempt
    const run = ended.attempt, checkedRun = verified && verified.detail ? verified.detail.attempt : null;
    const checked = done && verified && Date.parse(verified.at) >= Date.parse(done.at) && !(run && checkedRun && run !== checkedRun) ? miCheckOf(verified) : null;
    return Object.assign({}, data.incident, {
        advice: advice ? Object.assign({ at: advice.at }, advice.detail) : null,
        adviceBusy: false,
        fix: data.fix ? { key: data.fix.key, label: data.fix.label, state: status.state || 'offer', at: status.at || null, dryRun: !!status.dryRun, check: status.check || null } : null,
        fixRun: done ? { at: done.at, ok: !!ended.ok, by: fixed.by || null, automatic: !!fixed.automatic, test: !!ended.test, dryRun: !!ended.dryRun, check: checked } : null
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

// open incidents, the worst first and then the newest
function miOpen() {
    const rank = (i) => (INCIDENT_RANK[i.severity] === undefined ? 3 : INCIDENT_RANK[i.severity]);
    return incidentsList.filter(incidentIsOpen).sort((a, b) => rank(a) - rank(b) || (miMs(b.opened_at) || 0) - (miMs(a.opened_at) || 0));
}

// A load that failed keeps the list of the load before it, so "none" worked out from that list is not a finding. The
// places that would say "nothing" say that it could not be read instead
const miListStale = () => !!incidentsError;
const miNoPastFault = () => (miListStale() ? 'Its faults of the past 7 days could not be read just now.' : 'No faults in the past 7 days.');
const miNoFeedRows = () => (miListStale() ? 'Could not be read just now.' : 'Nothing yet. What the kiosk finds and fixes by itself shows here.');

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
const miRestartHeld = (inc) => miIsRestart(inc) && miEv(inc).held === true;
const miRestartGap = (inc) => (incidentIsNumber(miEv(inc).seconds) ? incidentShort(miEv(inc).seconds) : '');
// An update that the installer put back (Install-Kiosk.ps1). It is also written when it is already over.
const miIsPutBack = (inc) => !!inc && inc.detector === 'services' && inc.kind === 'put-back';
const miBuild = (value, other) => (value ? 'build ' + String(value) : other);

// the box on the map an incident belongs to, or null
function miPartOf(inc) {
    const step = miStepOf(inc);
    if (miIsKiosk(inc)) return 'kiosk';
    if (miIsRestart(inc)) return 'admin';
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

function miFixName(data) {
    const events = data && Array.isArray(data.events) ? data.events : [];
    const fix = events.filter((e) => e && e.type === 'fix').pop();
    const name = fix && fix.detail ? INCIDENT_FIX_DONE[fix.detail.fix] : null;
    return name ? miUpper(name) : 'The fix';
}

// the checks after a fix, from its 'fix-verified' event, shaped like the server's fixCheck() (fixes.js)
function miCheckOf(ev) {
    const v = (ev && ev.detail) || {};
    const path = v.path && typeof v.path === 'object' ? { ok: v.path.ok === true, reason: v.path.reason ? String(v.path.reason) : null } : null;
    return { state: v.ok ? 'verified' : 'not-verified', action: !!v.action, service: !!v.service, wall: !!v.wall, level: maintenanceVerdict.fixLevel(v), path, rounds: Array.isArray(v.rounds) ? v.rounds.length : 0, wanted: Number(v.wanted) || 0, at: ev.at };
}

// the fix of an incident and how far it is. The story knows more; the list row is enough until the story loads.
function miFix(inc, data) {
    const full = data && data.fix, run = inc.fixRun || null;
    if (full) {
        const st = full.status || { state: 'offer' };
        return {
            label: full.label, state: st.state || 'offer', by: st.by || null, automatic: !!st.automatic, at: st.at || null,
            message: st.message || '', test: !!(full.test || st.test), dryRun: !!st.dryRun, last: st.last || null, check: st.check || null,
            mode: full.mode, delay: full.delayMinutes || 5, automation: full.automation, minutes: full.confirmMinutes || 15,
            procedure: full.procedure || null, limits: full.limits || null
        };
    }
    if (inc.fix) {
        const ran = inc.fix.state === 'started' || inc.fix.state === 'failed' ? run : null;
        return {
            label: inc.fix.label, state: inc.fix.state || 'offer', by: ran ? ran.by : null, automatic: !!(ran && ran.automatic), at: inc.fix.at,
            message: '', test: !!inc.test, dryRun: !!inc.fix.dryRun, last: null, check: ran ? inc.fix.check || ran.check || null : null,
            mode: inc.fix.mode || 'ask', delay: inc.fix.delayMinutes || 5, automation: inc.fix.automation || 'off', minutes: 15
        };
    }
    if (!run) return null;
    const events = data && Array.isArray(data.events) ? data.events : [];
    const done = events.filter((e) => e && e.type === 'fix-done').pop();
    return {
        label: miFixName(data), state: run.ok ? 'started' : 'failed', by: run.by, automatic: !!run.automatic, at: run.at,
        message: done && done.detail && done.detail.message ? done.detail.message : '', test: !!run.test, dryRun: !!run.dryRun,
        last: null, check: run.check || null, mode: 'ask', delay: 5, automation: 'off', minutes: 15
    };
}

// why a closed incident closed, from its story: 'detector-off', 'database-back', 'false-alarm' or ''
function miReason(data) {
    const events = data && Array.isArray(data.events) ? data.events : [];
    const end = events.filter((e) => e && e.type === 'resolved').pop();
    return end && end.detail && end.detail.reason ? String(end.detail.reason) : '';
}

// how an incident ended: [kind, short label, sentence]
function miEnding(inc, data) {
    if (!miDone(inc)) return ['open', 'Still open', 'The kiosk keeps checking. This file is updated as things happen.'];
    const sec = ((miMs(inc.resolved_at) || 0) - (miMs(inc.opened_at) || 0)) / 1000;
    const dur = sec >= 1 ? incidentShort(sec) : '';
    const run = inc.fixRun, reason = miReason(data);
    if (inc.verdict === 'false-alarm') return ['person', 'False alarm', (inc.verdict_by || 'A System Admin') + ' marked it as a false alarm ' + miAt(inc.verdict_at) + ', so the incident closed.'];
    if (miIsRestart(inc)) {
        const gap = miRestartGap(inc);
        return miRestartHeld(inc)
            ? ['itself', 'Started again by itself' + (gap ? ' after ' + gap : ''), 'startAll.js started the admin server again after it stopped by itself, and it was still running a minute later. No fix had to be run.']
            : ['person', 'Restart did not last', 'startAll.js started the admin server again, but it stopped again before a check could see it running for a minute, so this restart is not counted as fixed. If it keeps happening, read the error in the server window.'];
    }
    // the installer's own account: the step that failed, the database, and whether the nightly update tries it again
    if (miIsPutBack(inc)) return ['itself', 'Previous version back' + (dur ? ' after ' + dur : ''), inc.explanation ? String(inc.explanation) : 'The installer put the previous version back.'];
    if (run && run.ok && !run.test && !run.dryRun) {
        return run.automatic
            ? ['itself', 'Fixed by itself' + (dur ? ' in ' + dur : ''), 'The kiosk ran the fix by itself, and the next checks saw it working again.']
            : ['person', 'Fixed after approval' + (dur ? ' in ' + dur : ''), (run.by || 'A System Admin') + ' approved the fix, and the next checks saw it working again.'];
    }
    if (reason === 'detector-off') return ['person', 'Closed', 'Its detector was switched off in Detection settings, so the incident closed.'];
    if (inc.resolved_by && inc.resolved_by !== 'auto') return ['person', 'Closed by ' + inc.resolved_by + (dur ? ' after ' + dur : ''), inc.resolved_by + ' closed this incident ' + miAt(inc.resolved_at) + '.'];
    if (reason === 'database-back') return ['itself', 'Working again' + (dur ? ' after ' + dur : ''), 'The database answered again, so the incident closed by itself. No fix was run.'];
    return ['itself', 'Working again' + (dur ? ' after ' + dur : ''), 'The next checks saw it working again, so the incident closed by itself. No fix was run.'];
}

// the short version for one line: "fixed by itself", "a false alarm"
function miEndedHow(inc) {
    const run = inc.fixRun;
    if (inc.verdict === 'false-alarm') return 'a false alarm';
    // the title of a restart already says what happened
    if (miIsRestart(inc)) return miRestartHeld(inc) ? 'the restart worked' : 'not counted as fixed';
    if (miIsPutBack(inc)) return 'the previous version is back';
    if (run && run.ok && !run.test && !run.dryRun) return run.automatic ? 'fixed by itself' : 'fixed after ' + (run.by || 'a System Admin') + ' approved';
    if (inc.resolved_by && inc.resolved_by !== 'auto') return 'closed by ' + inc.resolved_by;
    return 'it works again';
}

function miFixResult(inc, data) {
    const fix = miFix(inc, data);
    if (!fix) return 'No fix ran';
    if (fix.state === 'offer') return fix.label + ' waits for approval';
    if (fix.state === 'running') return fix.label + ' is running';
    if (fix.test) return 'Test: nothing was started';
    if (fix.dryRun) return 'Dry run: nothing was started';
    const checked = fix.state === 'started' && fix.check && fix.check.state !== 'checking' ? (fix.check.state === 'verified' ? ' (its checks passed, level ' + maintenanceVerdict.fixLevel(fix.check) + ' of 5)' : ' (its checks failed)') : '';
    return (fix.state === 'failed' ? 'Fix did not work: ' : 'Fix ran: ') + fix.label + (fix.automatic ? ', ran by itself' : fix.by ? ', approved by ' + fix.by : '') + checked;
}

// ---- what a fault means ----

// one sentence for visitors: [while it is open, after it ended]
function miEffect(inc) {
    const e = miEv(inc), d = inc.detector, step = miStepOf(inc);
    const title = miSentence(incidentText(String(inc.title || 'Something needs a look')));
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
    if (step === 'start') return ['Visitors cannot start feedback on the tablets.', 'Visitors could not start feedback on the tablets.'];
    if (step === 'db') return ['Feedback from visitors cannot be saved.', 'Feedback from visitors could not be saved.'];
    if (step === 'questions') return ['The feedback form shows no questions.', 'The feedback form showed no questions.'];
    if (step === 'save') return ['Visitors cannot save their sign off.', 'Visitors could not save their sign off.'];
    if (step === 'mail') return ['Visitors do not get their email after feedback.', 'Visitors did not get their email after feedback.'];
    if (d === 'tablets') {
        const name = e.name || (Array.isArray(e.names) && e.names.length ? miJoin(e.names.map(String)) : 'a tablet');
        return ['Visitors at ' + name + ' cannot give feedback.', 'Visitors at ' + name + ' could not give feedback.'];
    }
    if (d === 'disk') return ['The server PC disk is filling up.', 'The server PC disk was filling up.'];
    if (MI_PC.includes(d)) {
        const metric = INCIDENT_METRIC_LABEL[inc.subject] || INCIDENT_METRIC_LABEL[e.metric] || 'Hardware';
        return [metric + ' use on the server PC is higher than usual.', metric + ' use on the server PC was higher than usual.'];
    }
    if (d === 'logs') return ['The servers log more errors than usual.', 'The servers logged more errors than usual.'];
    if (d === 'test' || inc.test) return ['This is a test incident. Nothing is wrong.', 'This was a test incident. Nothing was wrong.'];
    return [title, title];
}

// the lines under "What it means": the effect, then what else the last path check says
function miEffectRows(inc, short) {
    const done = miDone(inc), pair = miEffect(inc);
    const rows = [['bad', done ? pair[1] : pair[0]]];
    if (done || short) return rows;
    const run = mt.overview && !mt.failed ? mt.overview.lastRun : null;
    const steps = run && Array.isArray(run.steps) ? run.steps : [];
    if (!steps.length) return rows;
    if (inc.detector === 'path') {
        const mine = steps.find((x) => x.key === inc.subject);
        if (!mine || mine.state === 'ok') return rows;
        const things = (state) => steps.filter((x) => x.state === state && x.key !== inc.subject).map((x) => MI_THING[x.key]).filter(Boolean);
        const off = things('skipped'), ok = things('ok');
        if (off.length) rows.push(['off', miUpper(miJoin(off)) + ' cannot be checked while this step fails.']);
        else if (ok.length) rows.push(['ok', 'Still working: ' + miJoin(ok) + '.']);
    } else if (miIsKiosk(inc) && steps.every((x) => x.state === 'ok')) {
        rows.push(['ok', 'Visitors can still give feedback on the tablets. They use the main server, and the latest path check passed.']);
    } else if ((MI_PC.includes(inc.detector) || inc.detector === 'logs' || inc.detector === 'test') && steps.every((x) => x.state === 'ok')) {
        rows.push(['ok', 'Visitors can still give feedback: the latest path check passed.']);
    }
    return rows;
}

// the reading that raised the incident, in one line
function miFlag(inc) {
    const e = miEv(inc), runs = Number(e.runs) || 0;
    if (inc.detector === 'path') {
        const st = maintenanceVerdict.STEP[inc.subject];
        return [st ? st.label.toLowerCase() : 'visitor path', miLower(miNoStop(e.summary)), runs > 1 ? runs + ' failed checks in a row' : ''].filter(Boolean).join(', ');
    }
    if (inc.detector === 'services' && inc.kind === 'down') {
        const name = miLower(INCIDENT_SERVICE_LABEL[inc.subject] || 'The service');
        if (e.until && e.endKnown !== false && Number.isFinite(Number(e.minutes))) return name + ' did not answer for ' + incidentShort(Number(e.minutes) * 60) + ', until ' + miClock(e.until);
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

function miEffectHtml(inc, short) {
    const icon = { bad: 'cross', off: 'minus', ok: 'check' };
    return '<section class="mt-sec"><h4>What it means</h4><ul class="mt-eff">' +
        miEffectRows(inc, short).map(([kind, text]) => '<li class="is-' + kind + '">' + uiIcon(icon[kind], 13) + '<span>' + miEsc(text) + '</span></li>').join('') + '</ul></section>';
}

function miFlagHtml(inc) {
    const again = miDone(inc) ? '' : '<button type="button" class="mt-btn" data-act="again"' + (mt.checking ? ' disabled>Checking' : '>Check again') + '</button>';
    return '<div class="mt-flag"><span><b>Flagged:</b> ' + miT(miFlag(inc)) + '</span>' + again + '</div>';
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

function miAdviserHtml(inc) {
    const advice = inc.advice, done = miDone(inc), on = incidentsAdvisorOn !== false, causes = miCauses(inc);
    let inner;
    if (inc.adviceBusy) inner = '<div class="mt-looking"><i></i>' + (advice ? 'Asking again' : 'Looking at the readings and earlier incidents like this one') + '</div>';
    else if (advice && causes.length) inner = (advice.summary ? '<p>' + miT(advice.summary) + '</p>' : '') + causes.map(miCauseHtml).join('');
    else if (advice) inner = '<div class="mt-none"><b>No likely cause found</b><span>' + (advice.summary ? miT(advice.summary) : 'Nothing in the readings or the earlier incidents explains this.') + '</span></div>';
    else if (done) inner = '<p class="mt-soft">No advice was given for this one.</p>';
    // AI off: the built in rules still answer
    else if (!on) inner = '<p class="mt-soft">AI is switched off, so the built in rules give the advice.</p><div class="mt-btns"><button type="button" class="mt-btn" data-act="ask">Get advice from the rules</button></div>';
    else inner = '<p class="mt-soft">The AI adviser has not looked at this one yet.</p><div class="mt-btns"><button type="button" class="mt-btn" data-act="ask">Ask the AI adviser</button></div>';
    const again = advice && !done && on && !inc.adviceBusy ? '<button type="button" class="ui-link" data-act="ask">' + (advice.source === 'llm' ? 'Ask again' : 'Ask the AI adviser') + '</button>' : '';
    // the box is titled by where its advice came from, not by the feature
    const fromAi = advice ? advice.source === 'llm' : on;
    const from = advice ? (fromAi ? 'From the local AI' + (advice.model ? ' (' + advice.model + ')' : '') : 'From the built in rules' + (advice.fallbackReason ? ' (' + advice.fallbackReason + ')' : '')) + ', ' + miClock(advice.at) : '';
    return '<div class="mt-adv"><div class="mt-adv-head"' + (from ? ' title="' + miEsc(from) + '"' : '') + '>' + uiIcon(fromAi ? 'brain' : 'clipboard', 14) + '<b>' + (fromAi ? 'AI adviser' : 'Advice from rules') + '</b>' + again + '</div>' + inner + '</div>';
}

function miStepsOf(data, afterFail) {
    const help = data && data.help;
    if (!help) return '';
    const fallback = help.fallback && Array.isArray(help.fallback.steps) && help.fallback.steps.length ? help.fallback.steps : null;
    return incidentStepsList(afterFail && fallback ? fallback : help.steps);
}

// the fix block: a false alarm, a fix that runs, failed, ran or waits, or nothing to run
function miFixHtml(inc, data) {
    const done = miDone(inc), admin = incidentsIsAdmin(), fix = miFix(inc, data);
    const name = fix ? '<b>' + miEsc(fix.label) + '</b>' : '';
    const badge = () => '<span class="mt-ran">' + uiIcon('check', 12) + miEsc(fix.automatic ? 'Fix ran by itself' : fix.by ? 'Approved by ' + fix.by : 'Approved') + '</span>';
    if (inc.verdict === 'false-alarm') {
        return '<div class="mt-do"><p><b>Marked as a false alarm</b> by ' + miEsc(inc.verdict_by || 'a System Admin') + ' ' + miEsc(miAt(inc.verdict_at)) + '.</p></div>';
    }
    if (fix && fix.state === 'running') {
        return '<div class="mt-do">' + badge() + '<p>' + name + ' is running. This takes about 30 seconds.</p><div class="mt-bar"><u></u></div></div>';
    }
    if (fix && fix.state === 'failed') {
        const steps = miStepsOf(data, true);
        const again = admin && !done && inc.fix ? '<div class="mt-btns"><button type="button" class="mt-btn" data-act="approve">Try again</button></div>' : '';
        return '<div class="mt-do" data-s="bad">' + badge() + '<p><b>Fix did not work.</b> ' + miEsc(fix.label) + ' ran ' + miEsc(miAt(fix.at)) + '.' + (fix.message ? ' ' + miT(miSentence(fix.message)) : '') + '</p>' +
            (steps ? '<div class="mt-next"><h5>What to try next</h5>' + steps + '</div>' : '') + again + miProcedureHtml(fix) + '</div>';
    }
    const check = fix && fix.state === 'started' && !fix.test && !fix.dryRun ? fix.check : null;
    if (check && check.state === 'not-verified' && !done) {
        const steps = miStepsOf(data, true);
        const again = admin && inc.fix ? '<div class="mt-btns"><button type="button" class="mt-btn" data-act="approve">Try again</button></div>' : '';
        const what = check.service ? 'The kiosk server answers, but the wall page or its data does not load from it.' : 'The kiosk server still does not answer.';
        return '<div class="mt-do" data-s="bad">' + badge() + '<p><b>Fix ran, but the checks after it failed.</b> ' + miEsc(fix.label) + ' ran ' + miEsc(miAt(fix.at)) + '. ' + what + '</p>' +
            (steps ? '<div class="mt-next"><h5>What to try next</h5>' + steps + '</div>' : '') + again + miProcedureHtml(fix) + '</div>';
    }
    if (check && check.state === 'checking') {
        return '<div class="mt-do">' + badge() + '<p>' + name + miEsc(' started. Checking that the kiosk server answers and serves the wall page and its data, then a test sign off, up to 2 minutes.') + '</p><div class="mt-bar"><u></u></div></div>';
    }
    if (fix && fix.state === 'started') {
        const passed = check && check.state === 'verified' ? ' Checked after it: ' + miEsc(maintenanceVerdict.fixProof(check)) : '';
        let text;
        if (fix.test) text = '<p><b>Test: nothing was started.</b> On a real incident ' + miEsc(miLower(fix.label)) + ' would run now.</p>';
        else if (fix.dryRun) text = '<p><b>Dry run: nothing was started.</b> This PC only writes down what it would run by itself.</p>';
        else if (done) text = '<p><b>Fix worked.</b> ' + miEsc(fix.label) + ' ran ' + miEsc(miAt(fix.at)) + '.' + passed + ' Working again ' + miEsc(miAt(inc.resolved_at)) + '.</p>';
        else if (passed) text = '<p><b>Fix worked.</b> ' + miEsc(fix.label) + ' ran ' + miEsc(miAt(fix.at)) + '.' + passed + ' The incident closes once the next health checks see it too, usually within ' + fix.minutes + ' minutes.</p>';
        else text = '<p><b>Fix ran.</b> ' + miEsc(fix.label) + ' finished ' + miEsc(miAt(fix.at)) + '. The incident closes once the next checks see it working, usually within ' + fix.minutes + ' minutes.</p>';
        return '<div class="mt-do" data-s="done">' + badge() + text + '</div>';
    }
    if (fix && !done) {
        const self = fix.automation === 'on' && !fix.test;
        let say;
        if (self && fix.mode === 'auto') say = 'It runs by itself within a minute.';
        else if (self && fix.mode === 'delayed') say = 'If nobody approves it, it runs by itself ' + fix.delay + ' minutes after the incident opened.';
        else say = admin ? 'Fixes need approval, so it waits for you.' : 'It waits for a System Admin to approve it.';
        if (fix.test) say += admin ? ' This is a test incident, so approving it starts nothing.' : ' This is a test incident, so nothing is started.';
        if (fix.last && fix.last.at) say += ' The run ' + miAt(fix.last.at) + ' did not bring it back.';
        if (self && (fix.mode === 'auto' || fix.mode === 'delayed')) say = miSelfLimits(inc, fix, say);
        const approve = admin ? '<div class="mt-btns"><button type="button" class="mt-btn is-main" data-act="approve">' + (fix.test ? 'Approve' : 'Approve and start') + '</button></div>' : '';
        return '<div class="mt-do"><p>' + name + ' is ready. ' + miEsc(say) + '</p>' + approve + miProcedureHtml(fix) + '</div>';
    }
    if (done) {
        const end = miEnding(inc, data);
        const head = miIsRestart(inc) || miIsPutBack(inc) ? end[1] + '.' : end[0] === 'itself' ? 'Nothing ran. Working again ' + miAt(inc.resolved_at) + '.' : end[1] + '.';
        return '<div class="mt-do" data-s="done"><p><b>' + miEsc(head) + '</b></p><p>' + miEsc(end[2]) + '</p></div>';
    }
    const steps = miStepsOf(data, false);
    const off = data && data.fixKind;
    return '<div class="mt-do"><p>' + (off ? '<b>Fixes are switched off.</b> A System Admin can switch them on in Detection settings.' : '<b>No fix can run for this one.</b> A person has to do it.') + '</p></div>' +
        (steps ? '<div class="mt-next"><h5>What to try</h5>' + steps + '</div>' : '');
}

// The runs by itself on an incident with an automatic mode, from the server's fixLimits (fixes.js). The time is the
// earliest one: the fixer also waits for its other rules (Operating Hours, another kiosk start), so it says "not before".
function miSelfLimits(inc, fix, say) {
    const lim = fix.limits;
    if (!lim) return say;
    if (inc.status === 'acknowledged') return 'It does not run by itself now, because the incident was acknowledged.';
    if (lim.left === 0) return 'It ran by itself ' + lim.used + ' times and did not fix it, so it waits for a System Admin now.';
    const tries = ' At most ' + lim.max + ' runs by itself on this incident: ' + lim.left + ' left.';
    const next = miMs(lim.notBefore);
    if (next === null || next <= Date.now()) return say + tries;
    // a run by itself has to wait, so "within a minute" or "N minutes after it opened" would not be true now
    const before = fix.last && fix.last.at ? ' The run ' + miAt(fix.last.at) + ' did not bring it back.' : '';
    return 'If nobody approves it, it runs by itself not before ' + maintenanceVerdict.when(next, next) + '.' + before + tries;
}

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

// ---- the fault panel ----

function miShell() {
    const fault = document.getElementById('mt-fault');
    if (!fault || fault.dataset.built) return fault;
    fault.dataset.built = '1';
    fault.innerHTML = '<div class="mt-fault-head"><span class="mt-fault-tag" id="mt-f-tag"></span><button type="button" class="mt-x" data-act="hide-fault" aria-label="Close this panel">' + uiIcon('close', 14) +
        '</button><strong id="mt-f-title"></strong><span class="mt-fault-sub" id="mt-f-sub"></span></div><div class="mt-fault-body" id="mt-f-body"></div><div class="mt-fault-foot" id="mt-f-foot"></div>';
    return fault;
}

function miPanelParts() {
    return ['tag', 'title', 'sub', 'body', 'foot'].reduce((out, k) => { out[k] = document.getElementById('mt-f-' + k); return out; }, {});
}

function miFaultView(fault) {
    const key = mi.faultId, inc = miIncident(key), data = miData(key), P = miPanelParts();
    if (!inc) {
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
    const done = miDone(inc), fix = miFix(inc, data), run = inc.fixRun;
    const failed = !done && !!fix && fix.state === 'failed';
    const busy = !!fix && fix.state === 'running';
    let tag = 'Fault found';
    if (done) tag = inc.verdict === 'false-alarm' ? 'False alarm' : run && run.ok && !run.test && !run.dryRun ? (run.automatic ? 'Fixed by itself' : 'Fixed') : inc.resolved_by && inc.resolved_by !== 'auto' ? 'Closed' : 'Working again';
    else if (inc.test || inc.detector === 'test') tag = 'Test incident';
    if (done && miIsRestart(inc) && inc.verdict !== 'false-alarm') tag = miRestartHeld(inc) ? 'Started again by itself' : 'Restart did not last';
    if (done && miIsPutBack(inc) && inc.verdict !== 'false-alarm') tag = 'Put back';
    fault.dataset.tone = done ? (miIsRestart(inc) && !miRestartHeld(inc) && inc.verdict !== 'false-alarm' ? 'amber' : 'green') : inc.severity === 'critical' ? 'red' : 'amber';
    fault.classList.toggle('is-failed', failed);
    miSet(P.tag, '<i></i>' + tag);
    miText(P.title, incidentText(String(inc.title || 'Incident #' + key)));
    const step = miStepOf(inc), seen = Number(inc.occurrences) || 0;
    miText(P.sub, (step ? 'Step ' + maintenanceVerdict.STEP[step].n + ' of the visitor path. ' : '') +
        (done ? 'Closed ' + miAt(inc.resolved_at) : 'Found ' + miAt(inc.opened_at)) + (seen > 1 ? ', seen ' + miTimes(seen) + '.' : '.'));
    miSet(P.body, miEffectHtml(inc, failed) + '<section class="mt-sec">' + miFlagHtml(inc) + miLinkedHtml(inc) + miAdviserHtml(inc) + miFixHtml(inc, data) + '</section>');
    const canFalse = incidentsIsAdmin() && !inc.verdict && !done && !busy;
    miSet(P.foot, '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="file">Open the incident file</button>' +
        (canFalse ? '<button type="button" class="ui-link mt-false" data-act="false" title="' + miEsc(miFalseHint(inc)) + '">False alarm</button>' : '') + '</div>');
}

// a box of the map with no open incident: what it is, what its check says and its last fault
function miPartView(fault) {
    const id = mi.part, N = MT_NODES[id], P = miPanelParts();
    const o = mt.failed ? null : mt.overview;
    const nodes = maintenanceVerdict.nodes(o, mt.health);
    // the Database box is not called working while the database is not answering, the same as on the map
    if (typeof maintenanceLocal !== 'undefined') maintenanceLocal.tone(nodes, mt.local, mt.localMode);
    const node = nodes[id] || { s: 'idle', line: '', title: '' };
    const flagged = node.s === 'fail' || node.s === 'warn';
    const about = N.about || (N.steps || []).map((k) => maintenanceVerdict.ABOUT[k]).filter(Boolean).join(' ');
    // expected or unknown: no check watches this box, so the panel never says it works (k from maintenanceVerdict.nodes)
    const unwatched = node.k === 'expected' || node.k === 'unknown';
    fault.dataset.tone = node.s === 'fail' ? 'red' : node.s === 'warn' ? 'amber' : node.s === 'ok' ? 'green' : 'grey';
    fault.classList.remove('is-failed');
    miSet(P.tag, '<i></i>' + (node.k === 'expected' ? 'Expected' : node.k === 'unknown' ? 'Not watched' : flagged ? 'Flagged' : 'Nothing flagged'));
    miText(P.title, N.name);
    miText(P.sub, !unwatched && o && o.lastRun && miMs(o.lastRun.at) !== null ? 'Last checked ' + miAt(o.lastRun.at) + '.' : '');
    const again = '<button type="button" class="mt-btn" data-act="again"' + (mt.checking ? ' disabled>Checking' : '>Check again') + '</button>';
    const said = [id === 'pc' ? 'disk' : miLower(String(node.line || '')), miLower(miNoStop(node.title))].filter(Boolean).join(', ');
    const flag = unwatched
        ? '<span><b>' + (node.k === 'expected' ? miEsc(node.line) + '.' : 'Not watched.') + '</b> ' + miEsc(node.title) + '</span>'
        : flagged
            ? '<span><b>Flagged:</b> ' + miEsc(said || 'its check needs a look') + '</span>'
            : '<span><b>Nothing flagged.</b> ' + (node.s === 'ok' ? (id === 'pc' ? 'The disk is normal.' : 'It works as usual.') : miEsc(node.line ? node.line + '.' : 'Not checked.')) + '</span>';
    const since = Date.now() - 7 * MI_DAY;
    const last = incidentsList.filter((i) => miDone(i) && miPartOf(i) === id && (miMs(i.resolved_at) || 0) >= since)
        .sort((a, b) => (miMs(b.resolved_at) || 0) - (miMs(a.resolved_at) || 0))[0];
    const past = !incidentsLoadedAt ? '' : last
        ? '<p class="mt-soft">Last fault: <button type="button" class="ui-link" data-act="open-inc" data-inc="' + miEsc(last.id) + '">' + miT(miNoStop(last.title)) + '</button>, ' + miEsc(miClock(last.resolved_at)) + ', ' + miEsc(miEndedHow(last)) + '.</p>'
        : '<p class="mt-soft">' + miEsc(miNoPastFault()) + '</p>';
    miSet(P.body, '<section class="mt-sec"><h4>What it means</h4><p>' + miEsc(about) + '</p></section><section class="mt-sec"><div class="mt-flag">' + flag + again + '</div>' + past + '</section>');
    miSet(P.foot, id === 'pc' ? '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="hardware">Open Hardware</button></div>' : '');
}

// an Operating Hours save that closed the kiosk in opening hours: what it does, and Undo or Keep for a System Admin
function miPolicyView(fault) {
    const c = mi.policy.change, back = !c ? mi.policy.undone : null, P = miPanelParts();
    const kept = c && c.kept, undoing = mi.policy.doing === 'undo';
    fault.dataset.tone = back || kept ? 'green' : 'amber';
    fault.classList.remove('is-failed');
    miSet(P.tag, '<i></i>' + (back ? 'Put back' : kept ? 'Closed on purpose' : 'Closed in opening hours'));
    miText(P.title, back ? 'The kiosk is open again.' : kept ? 'The kiosk is closed by Operating Hours.' : 'The kiosk is closed in opening hours.');
    miText(P.sub, back ? 'Put back ' + miAt(back.at) + '.' : 'Found ' + miAt(c.at) + '.');
    const icon = { bad: 'cross', off: 'minus', ok: 'check' };
    const rows = back ? [['ok', 'Visitors can give feedback again.']]
        : kept ? [['off', 'Visitors see the closed screen until Operating Hours opens the kiosk again.']]
            : [['bad', 'Visitors see the closed screen.'], ['off', 'Nothing reopens it until Operating Hours changes.'], ['ok', 'Still working: everything else a visitor needs.']];
    const effect = '<section class="mt-sec"><h4>What it means</h4><ul class="mt-eff">' +
        rows.map(([kind, text]) => '<li class="is-' + kind + '">' + uiIcon(icon[kind], 13) + '<span>' + miEsc(text) + '</span></li>').join('') + '</ul></section>';
    let act;
    if (back) act = '<div class="mt-do" data-s="done"><p><b>Put back ' + miEsc(miAt(back.at)) + '</b> by ' + miEsc(back.who) + '. Operating Hours are as they were before the change, and the kiosk is open.</p></div>';
    else if (kept) act = '<div class="mt-do" data-s="done"><p><b>Kept</b> by ' + miEsc(kept.by) + ' ' + miEsc(miAt(kept.at)) + '. The kiosk stays closed by Operating Hours.</p></div>';
    else if (undoing) act = '<div class="mt-do"><p>Putting the policy back. Checking the visitor path once more.</p></div>';
    else if (sessionStorage.getItem('userRole') !== 'system_admin') act = '<div class="mt-do"><p>A System Admin can undo this change or keep it.</p></div>';
    else {
        const dis = mi.policy.doing ? ' disabled' : '';
        act = '<div class="mt-do"><p>If nobody meant to close the kiosk, undo the change. Keep it if the kiosk should stay closed.</p><div class="mt-btns">' +
            '<button type="button" class="mt-btn is-main" data-act="policy-undo" data-id="' + miEsc(c.id) + '"' + dis + '>Undo this change</button>' +
            '<button type="button" class="mt-btn" data-act="policy-keep" data-id="' + miEsc(c.id) + '"' + dis + '>Keep</button></div></div>';
    }
    const flag = c ? '<div class="mt-flag"><span><b>Changed:</b> ' + miEsc(c.who) + ' ' + miEsc(c.summary) + ' in Operating Hours ' + miEsc(miAt(c.at)) + '</span></div>' : '';
    miSet(P.body, effect + '<section class="mt-sec">' + flag + act + '</section>');
    miSet(P.foot, '<div class="mt-foot-links"><button type="button" class="ui-link" data-act="hours">Open Operating Hours</button></div>');
}

function miPaintPanel() {
    const fault = miShell();
    if (!fault) return;
    const feed = document.getElementById('mt-feed'), ahead = document.getElementById('mt-ahead'), sign = document.getElementById('mt-sign');
    const side = fault.parentElement;
    // the policy card closes once the change is gone (another admin put it back, or Operating Hours opened the kiosk)
    if (mi.policyOn && !mi.policy.change && !mi.policy.undone) mi.policyOn = false;
    if (!mi.faultId && !mi.part && !mi.policyOn) {
        if (!fault.hidden) fault.hidden = true;
        side.classList.remove('has-fault');
        [feed, ahead, sign].forEach((el) => { if (el && el.inert) el.inert = false; });
        return;
    }
    if (mi.faultId) miFaultView(fault); else if (mi.policyOn) miPolicyView(fault); else miPartView(fault);
    const opened = fault.hidden || mi.pop, byItself = mi.auto;
    if (opened) {
        fault.hidden = false;
        fault.style.animation = 'none';
        void fault.offsetWidth;
        fault.style.animation = '';
    }
    mi.pop = false;
    mi.auto = false;
    // what the panel covers must not take the keyboard, and is not shown under a panel that ends above it
    const covers = getComputedStyle(fault).position === 'absolute';
    [feed, ahead, sign].forEach((el) => { if (el && el.inert !== covers) el.inert = covers; });
    side.classList.toggle('has-fault', covers);
    miFitPanel(fault, covers);
    // in a narrow window the panel sits under the map, so a click on a part brings it into view
    if (opened && !covers && !byItself) fault.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// The panel never reaches below the window: its body scrolls and its foot with the links stays in view.
function miFitPanel(fault, covers) {
    let max = '';
    if (covers) {
        // where the side starts when the page is scrolled to its top
        let top = fault.parentElement.getBoundingClientRect().top;
        for (let el = fault.parentElement; el; el = el.parentElement) top += el.scrollTop;
        max = Math.max(MI_PANEL_MIN, window.innerHeight - top - 12) + 'px';
    }
    if (fault.style.maxHeight !== max) fault.style.maxHeight = max;
}

function miSelect(key) {
    if (incidentsSelected === key) return;
    incidentsSelected = key;
    incidentsBusiestFor.clear();
}

function miShowFault(id) {
    const key = String(id);
    mi.part = null;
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
    mi.policyOn = false;
    mi.part = node;
    mi.pop = true;
    miSelect(null);
    mtIncidentsRepaint();
}

function miShowPolicy() {
    mi.faultId = null;
    mi.part = null;
    mi.policyOn = true;
    mi.pop = true;
    if (mi.policy.change) mi.policy.shownId = mi.policy.change.id;
    miSelect(null);
    mtIncidentsRepaint();
}

function miHideFault() {
    const from = document.activeElement, fault = document.getElementById('mt-fault');
    const inside = fault && fault.contains(from);
    mi.faultId = null;
    mi.part = null;
    mi.policyOn = false;
    miSelect(null);
    mtIncidentsRepaint();
    if (inside) { const check = document.getElementById('mt-check'); if (check) check.focus(); }
}

// a new open incident shows itself once. A panel that was closed stays closed.
function miAutoShow() {
    if (!incidentsLoadedAt || !incidentsPageOpen()) return;
    const open = miOpen();
    const fresh = open.filter((i) => !mi.shown.has(String(i.id)));
    open.forEach((i) => mi.shown.add(String(i.id)));
    const first = mi.first;
    mi.first = false;
    if (mi.faultId || mi.part || mi.policyOn || mi.fileId) return;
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
        if (!node) continue;
        const tone = inc.severity === 'critical' && miPartDown(inc) ? 'fail' : 'warn';
        if (node.s === 'fail' || node.s === tone) continue;
        if (part !== 'pc' && (node.s === 'ok' || node.s === 'idle')) {
            node.line = 'Fault open';
            node.title = incidentText(String(inc.title || ''));
        }
        node.s = tone;
    }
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

// where the fix of an open incident stands, for the band: [sentence, pill word or '', fixing]
function miFixStage(inc) {
    const fix = miFix(inc, miData(inc.id));
    if (!fix || fix.test) return null;
    const pill = fix.automatic ? 'Fixing by itself' : 'Fixing';
    if (fix.state === 'running') return [fix.label + ' is running' + (fix.automatic ? ' by itself' : fix.by ? ', approved by ' + fix.by : '') + ', about 30 seconds.', pill, true];
    // a dry run started nothing, so the fix still waits
    if (fix.state === 'started' && !fix.dryRun) return miCheckStage(fix, pill);
    if (fix.state === 'failed') return [fix.label + ' did not help. This one needs a person.', '', false];
    if (miDone(inc) || !inc.fix) return null;
    if (fix.automation === 'on' && fix.mode === 'auto') return [fix.label + ' runs by itself within a minute.', '', false];
    if (fix.automation === 'on' && fix.mode === 'delayed') return [fix.label + ' runs by itself ' + fix.delay + ' minutes after the fault was found, unless a System Admin approves it sooner.', '', false];
    return [fix.label + ' waits for a System Admin to approve it.', '', false];
}

// what the checks after a started fix found (verifyFix.js): still checking, passed, or which part is still broken. The
// fourth item names the band's headline when the kiosk server answers again: 'back' (the checks passed, the incident
// waits for the health checks to close it) or 'wall' (the server answers, the wall page or its data still does not load).
function miCheckStage(fix, pill) {
    const check = fix.check;
    if (!check) return [fix.label + ' finished. The next checks show whether it worked.', pill, true];
    if (check.state === 'checking') return [fix.label + ' started. Checking that the kiosk server answers and serves the wall page and its data, then a test sign off, up to 2 minutes.', pill, true];
    if (check.state === 'verified') return [fix.label + ' worked: ' + maintenanceVerdict.fixProof(check), 'Fixed', true, 'back'];
    if (!check.service) return [fix.label + ' started, but the kiosk server still does not answer. This one needs a person.', '', false];
    return [fix.label + ' started and the kiosk server answers, but the wall page or its data does not load from it. This one needs a person.', '', false, 'wall'];
}

// The open "Kiosk server down" incident (never a test one), for the verdict of the band and the header button. The
// visitor path check cannot see it: the tablets use the main server. undefined until the incidents are read (the mark
// in the status counts until then), null when there is none. A list that could not be read again cannot say "none"
// either, so the mark in the status counts then too.
function mtKioskDown() {
    if (!incidentsLoadedAt) return undefined;
    const inc = miOpen().find((i) => miIsKiosk(i) && !i.test);
    if (!inc) return miListStale() ? undefined : null;
    const stage = miFixStage(inc);
    const sub = stage ? stage[0] : 'Found ' + miAt(inc.opened_at) + '. This one needs a person.';
    return { id: inc.id, sub, pill: stage ? stage[1] : '', fixing: !!(stage && stage[2]), head: (stage && stage[3]) || '' };
}

// the band after a false alarm and after a fault ended, the amber pill for an incident the verdict does not name, and
// the way back to an open incident that is not on screen
function mtBandExtra(v) {
    miAutoShow();
    miPolicyLoad();
    const base = v.base || v.s, busy = v.s === 'checking';
    let text = v.text, sub = miEsc(v.sub || ''), pill = '';
    if (base === 'ok') {
        const recent = miRecentFalse(), back = recent ? null : miRecentEnd();
        if (recent) {
            text = 'The latest check passed.';
            // v.note: the newest kiosk server check failed, which says more than who marked it
            if (!busy) sub = v.note ? miEsc(v.note) : 'Marked as a false alarm by ' + miEsc(recent.verdict_by || 'a System Admin') + '.';
        } else if (back) {
            text = 'Everything a visitor needs is working again.';
            sub = miEsc(miEnding(back, null)[1] + '. ' + (v.sub || ''));
        } else if (mi.policy.undone && !busy) {
            text = 'Everything a visitor needs is working again.';
            sub = 'Put back ' + miAt(mi.policy.undone.at) + ' by ' + miEsc(mi.policy.undone.who) + '. Operating Hours are as they were before the change, and the kiosk is open.';
        }
    }
    // the path works, but an incident of another kind (a tablet, the disk, the server PC) is open
    if (base === 'ok' || base === 'meant') {
        const open = miOpen();
        if (open.some((i) => !i.test)) pill = 'Fault open';
        else if (open.length) pill = 'Test incident';
    }
    const named = v.incidentId === undefined || v.incidentId === null ? null : miIncident(v.incidentId);
    const first = named && !miDone(named) ? named : miOpen()[0];
    // an Operating Hours save closed the kiosk: a System Admin undoes it or keeps it
    const policy = base === 'meant' && !busy ? miPolicyBand(v) : null;
    if (policy) {
        // v.note: the kiosk server is not running now, which the policy words do not say
        text = policy.text; sub = (v.note ? miEsc(v.note) + ' ' : '') + policy.sub;
        miPolicyAutoShow();
        // an open incident has its own link; without one the link opens the policy card
        const link = first ? miShowLink(first, sub) : miPolicyLink(sub);
        if (!pill) return { text, sub: link, pill: policy.pill, tone: policy.tone };
        return { text, sub: link, pill };
    }
    return { text, sub: miShowLink(first, sub), pill };
}

function miShowLink(first, sub) {
    if (first && (mi.faultId !== String(first.id) || miPanelAway())) return sub + ' <button type="button" class="ui-link" data-act="show-fault" data-inc="' + miEsc(first.id) + '">Show details</button>';
    return sub;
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

// the band only says what happened; Undo and Keep are in the policy card of the right column
function miPolicyBand(v) {
    const c = mi.policy.change;
    if (!c) return null;
    if (c.kept) {
        return { text: v.text, pill: 'Closed on purpose', tone: 'meant',
            sub: miEsc(c.kept.by) + ' kept the change ' + miAt(c.kept.at) + '. The kiosk stays closed by Operating Hours.' };
    }
    const sub = mi.policy.doing === 'undo' ? 'Putting the policy back. Checking the visitor path once more.'
        : miEsc(c.who) + ' ' + miEsc(c.summary) + ' in Operating Hours ' + miAt(c.at) + '.';
    return { text: 'The kiosk is closed in opening hours.', pill: 'Closed', tone: 'warn', sub };
}

function miPolicyLink(sub) {
    if (mi.policyOn && !miPanelAway()) return sub;
    return sub + ' <button type="button" class="ui-link" data-act="show-policy">Show details</button>';
}

// a change that closed the kiosk opens its card once, when the panel shows nothing else. A card that was closed stays closed.
function miPolicyAutoShow() {
    const c = mi.policy.change;
    if (!c || c.kept || mi.policy.shownId === c.id || !incidentsPageOpen()) return;
    mi.policy.shownId = c.id;
    if (mi.faultId || mi.part || mi.policyOn || mi.fileId) return;
    mi.policyOn = true;
    mi.pop = true;
    mi.auto = true;
}

async function miPolicyDo(kind, id) {
    if (mi.policy.doing || !id) return;
    mi.policy.doing = kind;
    mtPaint();
    try {
        const data = await incidentsFetch('/api/admin/maintenance/policy-change/' + encodeURIComponent(id) + '/' + kind, { method: 'POST', body: '{}' });
        if (kind === 'undo') {
            mi.policy.change = null;
            mi.policy.undone = { at: data.change.at, who: data.change.who };
            showNotification('Operating Hours are back as they were before the change.', 'success');
        } else {
            mi.policy.change = { ...mi.policy.change, kept: data.kept };
        }
    } catch (error) {
        if (error.status !== 401) showNotification(error.status ? error.message : 'The server did not answer. Try again.', 'error');
    } finally {
        mi.policy.doing = null;
        mi.policy.at = 0;
    }
    // the kiosk opens straight away after an Undo, so the path is checked again for the band and the map
    if (kind === 'undo') mtCheckNow(); else mtPaint();
    miPolicyLoad();
}

// In a narrow window the panel sits under the map. A panel that opened by itself does not move the page,
// so it can end below the window's edge: the band then keeps its link, which brings the panel into view.
function miPanelAway() {
    const fault = document.getElementById('mt-fault');
    if (!fault || fault.hidden || getComputedStyle(fault).position === 'absolute') return false;
    const box = fault.getBoundingClientRect();
    return box.bottom > window.innerHeight + 1 || box.top < 0;
}

// "This week, by itself": the path checks that passed and the faults the kiosk fixed without a person
function mtPaintRecord() {
    const rec = document.querySelector('#mt-band .mt-record');
    if (!rec) return;
    const week = !mt.failed && mt.overview ? mt.overview.week : null;
    const from = week ? miMs(week.from) : null;
    const byItself = (i) => (i.fixRun && i.fixRun.ok && i.fixRun.automatic && !i.fixRun.test && !i.fixRun.dryRun && !i.test && (miMs(i.fixRun.at) || 0) >= from) ||
        // a restart by startAll.js that lasted, and its row says so ("Done by itself")
        (miRestartHeld(i) && i.verdict !== 'false-alarm' && !i.test && (miMs(i.resolved_at) || 0) >= from);
    const counts = {
        passed: week && Number.isFinite(Number(week.passed)) ? Number(week.passed) : null,
        fixed: from === null || !incidentsLoadedAt ? null : incidentsList.filter(byItself).length
    };
    rec.hidden = counts.passed === null && counts.fixed === null;
    [['passed', 'path check passed', 'path checks passed'], ['fixed', 'fault fixed', 'faults fixed']].forEach(([key, one, many]) => {
        const stat = rec.querySelector('[data-n="' + key + '"]'), n = counts[key];
        if (!stat) return;
        stat.hidden = n === null;
        if (n === null) return;
        miText(stat.firstChild, n.toLocaleString('en-SG'));
        miText(stat.lastChild, n === 1 ? one : many);
        if (mi.counts && mi.counts[key] !== null && n > mi.counts[key]) {
            stat.classList.remove('is-bump');
            void stat.offsetWidth;
            stat.classList.add('is-bump');
        }
    });
    mi.counts = counts;
}

// ---- "Done by itself" ----

function miFeedRows() {
    const rows = [];
    for (const inc of incidentsList) {
        const done = miDone(inc), at = done ? inc.resolved_at : inc.opened_at, ms = miMs(at);
        if (ms === null) continue;
        const end = miEnding(inc, null), seen = Number(inc.occurrences) || 0;
        const tail = done ? end[1] + '.'
            : inc.fix && inc.fix.state === 'offer' ? inc.fix.label + ' waits for approval.'
                : inc.fix && inc.fix.state === 'running' ? inc.fix.label + ' is running.' : 'Still open.';
        // the title of a restart already says how it ended, so its row says how long the server was gone instead
        const restart = miIsRestart(inc) && inc.verdict !== 'false-alarm', gap = restart ? miRestartGap(inc) : '';
        const after = restart ? (gap ? 'Gone for ' + gap + '.' : '') : tail;
        rows.push({
            ms, at, id: inc.id, kind: !done ? 'bad' : end[0] === 'itself' ? 'ok' : 'person',
            text: (inc.test ? 'Test: ' : '') + miNoStop(incidentText(String(inc.title || 'Incident'))) + (seen > 1 ? ', seen ' + miTimes(seen) : '') + '.' + (after ? ' ' + after : '')
        });
    }
    const o = mt.failed ? null : mt.overview, run = o && o.lastRun;
    const steps = run && Array.isArray(run.steps) ? run.steps : [], runMs = run ? miMs(run.at) : null;
    if (runMs !== null && steps.length) {
        const bad = steps.find((x) => x.state === 'down') || steps.find((x) => x.state === 'warn');
        const st = bad ? maintenanceVerdict.STEP[bad.key] : null;
        const fault = bad && Array.isArray(o.faults) ? o.faults.find((f) => f.step === bad.key) : null;
        const ok = steps.filter((x) => x.state === 'ok').length;
        let text;
        if (bad) text = 'Path check: ' + (st ? 'step ' + st.n + ', ' + st.label.toLowerCase() + ', ' : 'a step ') + (bad.state === 'down' ? 'failed.' : 'needs a look.');
        else if (mtVerdict().base === 'meant') text = 'Path check passed. The kiosk is closed by Operating Hours.';
        else text = 'Path check passed: ' + (ok === steps.length ? 'all ' + ok + ' steps.' : ok + ' of ' + steps.length + ' steps, the rest not checked.');
        rows.push({ ms: runMs, at: run.at, id: fault && fault.incidentId ? fault.incidentId : null, kind: bad ? (bad.state === 'down' ? 'bad' : 'look') : 'ok', text });
    }
    return rows.sort((a, b) => b.ms - a.ms).slice(0, 9);
}

function mtPaintFeed() {
    const list = document.getElementById('mt-feed-list');
    if (!list) return;
    const rows = miFeedRows();
    const top = rows[0] ? rows[0].id + '|' + rows[0].at + '|' + rows[0].text : '';
    const isNew = mi.feedTop !== null && top !== mi.feedTop;
    mi.feedTop = incidentsLoadedAt ? top : null;
    const html = rows.length ? rows.map((r, i) => {
        const inc = r.id ? ' data-inc="' + miEsc(r.id) + '"' : '';
        return '<div class="mt-row' + (i === 0 && isNew ? ' is-new' : '') + '" data-kind="' + r.kind + '"' + inc + '><i></i><div><time>' + miEsc(miClock(r.at)) + '</time>' + miEsc(r.text) +
            (r.id ? ' <button type="button" class="ui-link" data-act="file"' + inc + '>Open the file</button>' : '') + '</div></div>';
    }).join('') : '<p class="mt-soft">' + miEsc(miNoFeedRows()) + '</p>';
    if (miSet(list, html)) mtFitFeed();
}

// rows that do not fit the card are left out, so no row is cut in half
function mtFitFeed() {
    const feed = document.getElementById('mt-feed'), list = document.getElementById('mt-feed-list');
    if (!feed || !list || feed.hidden) return;
    const rows = Array.from(list.querySelectorAll('.mt-row'));
    rows.forEach((row) => { row.hidden = false; });
    // a row is left out only when the list cuts it off; the padding under the list is not part of the room for rows
    const limit = list.getBoundingClientRect().bottom + 0.5;
    rows.forEach((row, i) => { if (i > 0 && row.getBoundingClientRect().bottom > limit) row.hidden = true; });
}

// ---- the incident file ----

// The file follows the incident's newest opening. The server picks that opening from the history with latestStart
// (aiops/episodes.js) and the start rule in maintenance/serverDiagnosis.js, and the page works it out the same way from
// the same history, so it can tell when the file it holds was read for an earlier opening.
// The page reads the history of the chosen incident again after this long, so the file is not read more often either
const MI_FILE_FRESH_MS = 20000;
// AFTER_MS in serverDiagnosis.js: the readings from inside the servers run until two minutes after the start
const MI_AFTER_MS = 2 * 60000;
// incidentEvidence.js looks every two minutes for openings with no saved copy yet
const MI_COPY_WAIT_MS = 10 * 60000;

// timeOf in episodes.js
function miTimeOf(value) {
    if (value === null || value === undefined || value === '') return null;
    const t = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(t) ? t : null;
}

// actualEpisodes in episodes.js: the last stretch the incident was open, with overlapping stretches joined. Its start is
// what latestStart gives, and end is null while no closing is written for it
function miLastStretch(events) {
    const opens = (type) => type === 'opened' || type === 'reopened';
    const timeOf = (e) => miTimeOf(e.at !== undefined ? e.at : e.t);
    const hasId = (e) => e.id !== null && e.id !== undefined && e.id !== '' && Number.isFinite(Number(e.id));
    const list = events.filter((e) => e && (opens(e.type) || e.type === 'resolved') && timeOf(e) !== null);
    const byId = list.every(hasId);
    const written = list.map((e, i) => ({ e, i }))
        .sort((a, b) => (byId ? Number(a.e.id) - Number(b.e.id) : timeOf(a.e) - timeOf(b.e)) || a.i - b.i)
        .map((x) => x.e);
    const stretches = [];
    let open = null;
    for (const e of written) {
        if (opens(e.type)) {
            if (!open) open = { start: timeOf(e), end: null };
        } else if (open) {
            open.end = Math.max(open.start, timeOf(e));
            stretches.push(open);
            open = null;
        }
    }
    if (open) stretches.push(open);
    stretches.sort((a, b) => a.start - b.start);
    let last = null;
    for (const s of stretches) {
        if (last && (last.end === null || s.start < last.end)) {
            if (last.end !== null && (s.end === null || s.end > last.end)) last.end = s.end;
        } else last = { ...s };
    }
    return last;
}

// The newest opening of an incident from its history (the story route), as startOf in serverDiagnosis.js picks it. The
// server also leaves out an opening later than its own clock. This PC's clock can be behind the server's, so the page
// does not: a new opening would otherwise be missed until this clock reaches it
function miEpisodeMs(data) {
    const inc = data && data.incident;
    if (!inc || !Array.isArray(data.events)) return null;
    const opened = miTimeOf(inc.opened_at);
    if (opened === null) return null;
    const last = miLastStretch(data.events), episode = last ? last.start : null, resolved = miTimeOf(inc.resolved_at);
    return episode !== null && episode > opened && (resolved === null || episode <= resolved) ? episode : opened;
}

// the opening a file answer was read for: its servers part and its visitor count both start there. The server reads the
// history once for each, so an opening written in between gives two starts, and the file is then for the earlier one
function miFileEp(file) {
    const s = file && file.servers, imp = file && file.impact;
    const starts = [s ? miMs(s.started) : null, imp ? miMs(imp.from) : null].filter((t) => t !== null);
    return starts.length ? Math.min(...starts) : null;
}

// a closed incident that gets a new end was opened again in the past, so its end is part of the mark
const miRowMark = (inc) => (miDone(inc) ? 'closed ' + miTimeOf(inc.resolved_at) : 'open');

// The server saves the incident row a moment before it writes the opening or the closing to the history, so a history
// read in between does not hold the last one yet
function miHistoryWhole(data) {
    if (!Array.isArray(data.events)) return false;
    if (!miDone(data.incident)) {
        const last = miLastStretch(data.events);
        return Boolean(last) && last.end === null;
    }
    const resolved = miTimeOf(data.incident.resolved_at);
    return data.events.some((e) => e && e.type === 'resolved' && miTimeOf(e.at) === resolved);
}

// One entry per incident. file is the newest answer taken, ep the opening it was read for and epAt when that opening was
// first read, mark the list row when it was asked for and at the time it came. Every read gets a number: an answer for
// an older read than one already settled is dropped, so a late answer never replaces a newer file or a newer failure.
function miFileEntry(key) {
    if (!mi.files.has(key)) mi.files.set(key, { file: null, ep: null, epAt: 0, mark: null, at: 0, settled: 0, failed: false, flight: 0, flightEp: null, flightMark: null, sent: 0, retry: false });
    return mi.files.get(key);
}

// a read was sent within the page's own pace. A clock set back does not hold the next one until it catches up
const miFileFresh = (entry) => Date.now() >= entry.sent && Date.now() - entry.sent < MI_FILE_FRESH_MS;

async function miLoadFile(id) {
    const key = String(id), entry = miFileEntry(key), inc = miIncident(key);
    const n = ++mi.fileReq, mark = inc ? miRowMark(inc) : null, asked = miEpisodeMs(miData(key));
    Object.assign(entry, { flight: n, flightEp: asked, flightMark: mark, sent: Date.now() });
    try {
        const data = await incidentsFetch(`/api/admin/maintenance/incident-file/${encodeURIComponent(key)}`);
        const file = data.file || {}, said = miFileEp(file), ep = said !== null ? said : asked;
        if (n > entry.settled) {
            entry.settled = n;
            // never an answer for an older opening over a file for a newer one, unless the history now names that older
            // one as the newest: an outage written later can start before the last opening and join it
            const row = miIncident(key), st = row ? miFileStand(row, miData(key), entry) : null;
            if (!(entry.ep !== null && said !== null && said < entry.ep) || (st && !st.behind && st.cur === said)) {
                if (ep !== entry.ep) entry.epAt = Date.now();
                Object.assign(entry, { file, ep, mark, at: Date.now(), failed: false,
                    retry: Boolean(file.investigation && file.investigation.state === 'skipped') });
            }
        }
    } catch (error) {
        // only the newest read says that the newest file could not be read
        if (entry.flight === n) {
            entry.settled = n;
            entry.failed = true;
        }
    } finally {
        if (entry.flight === n) entry.flight = 0;
    }
    if (mi.fileId === key) miPaintFile();
}

// A file is read again on every open unless the parts about its opening cannot change any more: the incident is closed,
// the file was read for its newest opening after it closed, and the saved copy of that opening is final. A read just sent
// is not sent twice, but one that has not answered for longer than that does not stop a new one.
function miFileKept(key) {
    const entry = mi.files.get(key), inc = miIncident(key);
    if (entry && entry.flight && miFileFresh(entry)) return true;
    if (!entry || !entry.file || entry.failed || entry.retry) return false;
    if (!inc || !miDone(inc) || entry.mark !== miRowMark(inc)) return false;
    // a visitor count that could not be read, was made while the incident was open, or did not cover the hour after it yet
    const imp = entry.file.impact;
    if (!imp || imp.open || (imp.after && imp.after.lookedMs < 3600000)) return false;
    const cur = miEpisodeMs(miData(key));
    if (cur === null || entry.ep !== cur) return false;
    const ev = miSrvChecked(entry.file.evidence);
    const copy = ev ? miSrvList(ev.episodes).find((e) => miMs(e.episodeStart) === cur) : null;
    return Boolean(copy) && copy.state === 'final';
}

// a file that can still change by itself: the readings window after the start is not over yet, or the saved copy of
// that opening is not final yet, or is still to be made. The server makes one for an opening whose readings are still
// kept, unless it was removed, and an outage written later gets its copy long after it started
function miFileGrows(entry) {
    const s = entry.file.servers, start = entry.ep;
    if (!s || typeof s !== 'object' || !s.used || s.test || start === null) return false;
    const to = miMs(s.to);
    if (to !== null && to < start + MI_AFTER_MS) return true;
    const ev = miSrvChecked(entry.file.evidence);
    if (!ev) return false;
    const copy = miSrvList(ev.episodes).find((e) => miMs(e.episodeStart) === start);
    // once the readings are not kept any more, no copy is made and one that is not final stays like that
    if (!(Date.now() - start < Number(ev.readingsKeptDays) * 86400000)) return false;
    if (copy) return !copy.unreadable && copy.state !== 'final';
    if (ev.removed.some((r) => miMs(r.episodeStart) === start)) return false;
    return Date.now() - entry.epAt < MI_COPY_WAIT_MS;
}

// What the file on screen is against the incident's newest opening. behind: the history is older than the list row, or
// does not hold its last opening or closing yet. moved: the file was read while the incident was closed, and since then
// it opened again or got a new end. later: the history names another opening than the file: a newer one, or for a new end
// also one that starts before it (an outage written later can join the last opening). The file is for an earlier opening
// when it is later, or moved while the history has not caught up.
function miFileStand(inc, data, entry) {
    const mark = miRowMark(inc), cur = miEpisodeMs(data), has = Boolean(entry && entry.file);
    const behind = !data || !data.incident || miRowMark(data.incident) !== mark || !miHistoryWhole(data);
    const moved = has && entry.mark !== null && entry.mark !== 'open' && entry.mark !== mark;
    const later = has && cur !== null && entry.ep !== null && (cur > entry.ep || (moved && !behind && miDone(inc) && cur !== entry.ep));
    return { mark, cur, want: mark + ' ' + cur, behind, later, earlier: later || (moved && behind) };
}

// Reads started from painting. An answer paints again, so each of them starts at most once for the same incident, list
// row and opening: the history (once more when it came back with the new row but without its opening), the file of a
// newer opening, and the count after the end. A file that can still change is read every MI_FILE_FRESH_MS, but not after
// a failed read: closing the file and opening it again tries that again.
function miFileFollow(key, inc, data, entry, st) {
    const once = (name) => {
        const k = name + ' ' + key + ' ' + st.want;
        if (mi.fileOnce.has(k)) return false;
        mi.fileOnce.add(k);
        return true;
    };
    if (data && data.incident && st.behind && !mi.loading.has(key) && once('story ' + miRowMark(data.incident))) miLoadDetail(key);
    if (!entry) return;
    const fresh = miFileFresh(entry);
    // the newest read sent, on its way or answered, is for an earlier opening or an older list row
    const ep = entry.flight ? entry.flightEp : entry.ep, mark = entry.flight ? entry.flightMark : entry.mark;
    const stale = (ep !== null && st.cur !== null && st.cur > ep) || (mark !== null && mark !== 'open' && mark !== st.mark);
    if (stale) {
        // wait for the history on its way, so the read is for the opening it names
        if (!fresh && !(st.behind && mi.loading.has(key)) && once('new')) miLoadFile(key);
        return;
    }
    if (entry.flight) return;
    // the visitor count was made while the incident was open: read it once more for the proof after the end
    if (entry.file && entry.file.impact && entry.file.impact.open && miDone(inc)) {
        if (once('again')) miLoadFile(key);
        return;
    }
    if (!entry.failed && !fresh && miFileGrows(entry)) miLoadFile(key);
}

// What to show from the file. part is for the parts that follow the newest opening (the readings from inside the
// servers, the advice, what visitors met): while the file is for an earlier opening they are never shown as current.
// note is the line at the top that says which opening the file is for.
function miFileView(key, entry, st) {
    if (!entry) return { extra: {}, part: {}, note: '' };
    const extra = { file: entry.file, error: !entry.file && entry.failed && !entry.flight };
    const clock = (ms) => miClock(new Date(ms).toISOString());
    if (!entry.file) return { extra, part: extra, note: '' };
    if (!st.earlier) {
        const old = ' This is the file as it was read at ' + clock(entry.at) + '.';
        const note = !entry.failed ? '' : entry.flight ? 'The newest copy of this file is being read.' + old
            : 'The newest copy of this file could not be read.' + old + ' Close this file and open it again to try again.';
        return { extra, part: extra, note };
    }
    const when = st.later ? 'This incident opened again at ' + clock(st.cur) + '.' : 'This incident may have opened again since this file was read.';
    const asked = mi.fileOnce.has('new ' + key + ' ' + st.want);
    const s = entry.file.servers, used = Boolean(s && typeof s === 'object' && s.used && !s.test);
    if (entry.flight || !asked) {
        return { extra, part: { file: null, error: false, srv: used ? 'The readings from inside the servers around the latest opening are being read.' : '' },
            note: when + ' The parts of this file about the latest opening are being read.' };
    }
    if (entry.failed) {
        return { extra, part: { file: null, error: true, srv: used ? 'The readings from inside the servers around the latest opening could not be read.' : '' },
            note: when + ' The parts of this file about the latest opening could not be read. Close this file and open it again to try again.' };
    }
    // the read for the newest opening came back still for the earlier one: shown, with that opening named
    return { extra, part: extra, note: 'Some parts of this file are from ' + (entry.ep !== null ? 'the opening at ' + clock(entry.ep) : 'an earlier opening') + '. ' + when };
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

// what the kiosk and the admins did, one line per event of the story
function miFileSteps(inc, data) {
    const events = data && Array.isArray(data.events) ? data.events.slice() : [];
    events.sort((a, b) => (miMs(a.at) || 0) - (miMs(b.at) || 0));
    const out = [];
    let fixName = 'the fix';
    for (const ev of events) {
        const d = (ev && ev.detail) || {};
        switch (ev && ev.type) {
            case 'opened':
                out.push(['is-bad', ev.at, d.test ? 'A test incident was made' + (d.by ? ' by ' + d.by : '') : miIsRestart(inc) ? 'The admin server stopped by itself' : miIsPutBack(inc) ? 'The update to ' + miBuild(miEv(inc).to, 'a new build') + ' started' : 'Found it: ' + miNoStop(incidentText(String(inc.title || 'a fault')))]);
                break;
            case 'reopened':
                out.push(['is-bad', ev.at, miIsRestart(inc) ? 'The admin server stopped by itself again' : 'Found it again']);
                break;
            case 'advice':
                out.push(['', ev.at, d.source === 'llm' ? 'The AI adviser looked at it and gave its causes' : 'The adviser used its built in rules' + (d.localAiOff ? ', because the local AI is switched off' : d.advisorOff ? ', because the AI adviser is switched off' : d.offDuring ? ', because AI was switched off while the model was answering' : '')]);
                break;
            case 'fix':
                fixName = INCIDENT_FIX_DONE[d.fix] || 'the fix';
                out.push(['is-wait', ev.at, (d.automatic ? 'Ran by itself: ' + fixName : (d.by || 'A System Admin') + ' approved: ' + fixName) + (d.test ? ' (test, nothing was started)' : d.dryRun ? ' (dry run, nothing was started)' : '')]);
                break;
            case 'fix-done':
                out.push([d.ok ? '' : 'is-bad', ev.at, (d.ok ? 'The fix ran' : 'The fix did not work') + (d.message ? ': ' + miNoStop(d.message) : '')]);
                break;
            case 'fix-stopped':
                out.push(['is-bad', ev.at, 'Stopped trying to ' + fixName + ' by itself after ' + (Number(d.tries) || 2) + ' tries that did not fix it. A System Admin has to take over.']);
                break;
            case 'fix-verified': {
                out.push([d.ok ? '' : 'is-bad', ev.at, d.ok ? 'The checks after the fix passed: ' + maintenanceVerdict.fixProof(miCheckOf(ev))
                    : d.service ? 'The checks after the fix failed: the kiosk server answers, but the wall page or its data does not load from it'
                        : 'The checks after the fix failed: the kiosk server does not answer']);
                break;
            }
            case 'email': {
                const admins = (Number(d.count) || 0) + ' admin' + (Number(d.count) === 1 ? '' : 's');
                out.push(['', ev.at, (d.kind === 'found' ? 'Emailed the fault to ' : d.kind === 'reminder' ? 'Emailed a reminder to ' : 'Emailed that it is fixed to ') + admins + (d.late ? ' (sent late)' : '')]);
                break;
            }
            case 'verdict':
                if (d.verdict === 'false-alarm') out.push(['', ev.at, 'Marked as a false alarm by ' + (d.by || 'a System Admin')]);
                break;
            case 'resolved':
                if (d.reason === 'false-alarm') break;
                out.push(['', ev.at, d.reason === 'detector-off' ? 'Closed, because its detector was switched off'
                    : d.reason === 'database-back' ? 'The database answered again, so the incident closed'
                        : d.reason === 'starter-restart' ? 'startAll.js started the admin server again'
                            : d.reason === 'update-put-back' ? 'The installer put ' + miBuild(miEv(inc).from, 'the previous build') + ' back'
                            : d.auto || !d.by ? 'The checks saw it working again, so the incident closed' : 'Closed by ' + d.by]);
                break;
            default:
        }
    }
    return out;
}

function miFileChanges(extra, inc) {
    let body;
    if (extra.error) body = '<p class="mt-soft">What changed could not be read.</p>';
    else if (!extra.file) body = '<p class="mt-soft">Reading what changed.</p>';
    else if (!Array.isArray(extra.file.changes)) body = '<p class="mt-soft">What changed could not be read.</p>';
    else if (!extra.file.changes.length) body = '<p class="mt-soft">Nothing changed: no admin action and no error in the server logs.</p>';
    else {
        body = '<ul class="mt-log">' + extra.file.changes.map((c) => '<li><time>' + miEsc(miClock(c.at)) + '</time><span>' + miT(c.text) + (c.tag ? '<small>' + miEsc(c.tag) + '</small>' : '') + '</span></li>').join('') + '</ul>';
    }
    const causes = miCauses(inc);
    const likely = causes.length ? '<div class="mt-gap">' + causes.map(miCauseHtml).join('') + '</div>' : inc.advice ? '<p class="mt-soft mt-gap">No likely cause found.</p>' : '';
    return '<section class="mt-fsec"><h4><i>1</i>What changed in the 30 minutes before</h4>' + body + likely + '</section>';
}

// whole: the file for the readings at the start. extra: what the servers part and the advice may show (miFileView)
function miFileReads(whole, data, extra = whole) {
    const reading = whole.file ? whole.file.reading : null;
    let body, when = 'at that moment';
    if (whole.error) body = '<p class="mt-soft">The readings could not be read.</p>';
    else if (!whole.file) body = '<p class="mt-soft">Reading the server PC readings.</p>';
    else if (!reading) body = '<p class="mt-soft">No reading of the server PC was kept for that moment.</p>';
    else {
        const vals = MI_READS.map(([k]) => (reading[k] === null || reading[k] === undefined || !Number.isFinite(Number(reading[k])) ? null : Math.round(Number(reading[k]))));
        const have = vals.filter((v) => v !== null);
        if (miMs(reading.at) !== null) when = miAt(reading.at);
        body = '<div class="mt-reads">' + MI_READS.map(([k, label], i) => '<div class="mt-read" data-k="' + k + '"' + (vals[i] === null ? '' : ' data-v="' + vals[i] + '"') + '><span>' + label + '</span><b>' +
            (vals[i] === null ? 'n/a' : vals[i] + '<small>%</small>') + '</b><u><i></i></u></div>').join('') + '</div><p class="mt-soft mt-gap">' +
            (have.some((v) => v >= MI_HIGH) ? 'A reading above ' + MI_HIGH + '% is too high.' : have.length === MI_READS.length ? 'All four were normal.' : 'The readings it has were normal.') + '</p>';
    }
    return '<section class="mt-fsec"><h4><i>2</i>The readings ' + miEsc(when) + '</h4>' + body + miFileProgrammes(data) + miFileServers(extra) + miFileGuidance(extra) + '</section>';
}

// the busiest programmes saved when a CPU or memory incident opened (a "programmes" event); the list is of that moment, not now
function miFileProgrammes(data) {
    const events = data && Array.isArray(data.events) ? data.events.filter((ev) => ev && ev.type === 'programmes' && ev.detail) : [];
    if (!events.length) return '';
    const d = events[events.length - 1].detail;
    const list = Array.isArray(d.programmes) ? d.programmes : [];
    const by = d.by === 'memory' ? 'by memory' : 'by CPU';
    if (!list.length) return '<p class="mt-soft mt-gap">No programme stood out ' + by + ' when it opened.</p>';
    const one = (p) => miEsc(p.name) + ' (' + (Number.isFinite(Number(p.cpu)) ? Math.round(Number(p.cpu)) + '% CPU, ' : '') + (Number.isFinite(Number(p.memoryMb)) ? Math.round(Number(p.memoryMb)) + ' MB' : 'memory not read') + ')';
    return '<p class="mt-gap mt-inv-progs"><b>Busiest programmes ' + by + ' when it opened:</b> ' + list.map(one).join(', ') + '.</p>';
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
    const wrap = (inner) => '<div class="mt-srv"><h5>Inside the admin and kiosk servers</h5>' + inner + '</div>';
    // the file is for an earlier opening: the line about the newest one in place of the old readings
    if (extra.srv) return wrap('<p class="mt-soft">' + miEsc(extra.srv) + '</p>');
    const s = extra.file ? extra.file.servers : undefined;
    if (extra.error || s === undefined) return '';
    const ev = miSrvChecked(extra.file.evidence);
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
    return wrap(miSrvBody(d, first, copy ? miSrvSaved(copy, ev) : [], why ? [why] : []) +
        '<p class="mt-soft mt-inv-note">Seen means the readings show it in these minutes. It does not prove it caused the incident.</p>' +
        miSrvOthers(startMs, ev, Boolean(s.reopened), ev === null && Boolean(why)));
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
        seen.map((c) => item('seen', away(c) ? 'Confirmed, but some readings point away' : 'Confirmed by the readings', c.title, [])),
        list('possible').map((p) => item('', 'Possible, not confirmed', p.text, [])),
        // only findings that say they are firm get the firm tag
        against.filter((a) => !told(a)).map((a) => (a.mixed ? item('not-seen-in-the-readings-kept', 'Some readings point away', a.title, [])
            : a.limited === false ? item('not-seen', 'The readings point away', a.title, []) : item('not-seen-in-the-readings-kept', 'Not seen in the readings kept', a.title, []))),
        unknown.map((u) => item('not-known', 'Cannot be told', u.texts.filter(Boolean).join(' '), u.check ? ['To find out: ' + u.check] : [])));
    if (!items.length && !steps.length) return '';
    return '<div class="mt-srv mt-guide"><h5>What the readings point to</h5>' + (items.length ? '<ul class="mt-inv-list mt-srv-list">' + items.join('') + '</ul>' : '') +
        (steps.length ? '<h5 class="mt-gap">What you can do</h5><ol class="mt-inv-list">' + steps.map((s) => '<li>' + miEsc(s.text) + '</li>').join('') + '</ol>' : '') +
        '<p class="mt-soft mt-inv-note">' + MI_GUIDE_NOTE + (list('seen').length ? MI_GUIDE_SEEN : '') + '</p></div>';
}

// section 5: what visitors met while it was open (maintenanceImpact.js words the server's counts)
const miImpactCtx = (inc) => ({ test: Boolean(inc.test || inc.detector === 'test'), short: incidentShort, clock: (ms) => miClock(new Date(ms).toISOString()) });
function miFileImpact(extra, inc) {
    const wrap = (inner) => '<section class="mt-fsec mt-imp"><h4><i>5</i>What visitors met</h4>' + inner + '</section>';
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
    return '<h5>Proof from the checks after the fix</h5><p>' + miEsc(text.charAt(0).toUpperCase() + text.slice(1)) + '</p>';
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
    const r = maintenanceInvestigation.report(extra.file.investigation || null, { test: false, openedAt: miMs(inc.opened_at), clock, day });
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
    html += (r.context || []).map((c) => '<p>' + miEsc(c) + '</p>').join('');
    html += (r.conflicting || []).map((t) => '<p class="mt-soft">' + miEsc(t) + '</p>').join('');
    html += (r.timeOnly || []).map((t) => '<p class="mt-soft">' + miEsc(t) + '</p>').join('');
    if (r.tested && r.tested.length) html += '<h5>What was checked</h5><ul class="mt-inv-list">' + r.tested.map((t) => '<li><span>' + miEsc(t.text) + '</span><small>' + miEsc(t.counts) + '</small></li>').join('') + '</ul>';
    if (r.measured && r.measured.length) html += '<h5>Measured around this incident</h5><ul class="mt-inv-list">' + r.measured.map((m) => '<li><span>' + line(m) + '</span></li>').join('') + '</ul>';
    if (r.quality) html += '<p class="mt-soft mt-gap">' + miEsc(r.quality) + '</p>';
    if (r.state === 'findings' || r.state === 'no-cause-found') html += '<p class="mt-soft mt-inv-note">' + miEsc(maintenanceInvestigation.CAVEAT) + '</p>';
    return wrap(html);
}

function miPaintFile() {
    const file = document.getElementById('mt-file');
    if (!file || !mi.fileId) return;
    const key = mi.fileId, inc = miIncident(key), data = miData(key);
    const close = '<button type="button" class="mt-x" data-act="close-file" aria-label="Close the incident file">' + uiIcon('close', 14) + '</button>';
    if (!inc) {
        miSet(file, '<div class="mt-file-head"><span class="mt-file-kicker">Incident file</span>' + close + '<h3 id="mt-file-title">Incident #' + miEsc(key) + '</h3></div><div class="mt-file-body"><div><p class="mt-soft">' +
            (mi.gone.has(key) ? 'This incident could not be found. It may have been removed.' : 'Reading the incident file.') + '</p></div><div></div></div>');
        return;
    }
    const st = miFileStand(inc, data, mi.files.get(key) || null);
    miFileFollow(key, inc, data, mi.files.get(key) || null, st);
    const view = miFileView(key, mi.files.get(key) || null, st), extra = view.extra, part = view.part;
    const note = view.note ? '<p class="mt-soft mt-file-ep">' + miEsc(view.note) + '</p>' : '';
    const end = miEnding(inc, data), fix = miFix(inc, data), run = inc.fixRun, step = miStepOf(inc), seen = Number(inc.occurrences) || 0;
    const where = step ? 'Step ' + maintenanceVerdict.STEP[step].n + ' of the visitor path: ' + maintenanceVerdict.STEP[step].label.toLowerCase() : INCIDENT_DETECTOR_LABEL[inc.detector] || 'Incident';
    const logged = inc.detector === 'path' ? 'Logged by the path check' : inc.test || inc.detector === 'test' ? 'Logged as a test' : 'Logged by the detector "' + (INCIDENT_DETECTOR_LABEL[inc.detector] || inc.detector) + '"';
    const approved = run && run.automatic ? 'No approval needed: the fix ran by itself'
        : run && run.by ? 'Approved by ' + run.by
            : fix && fix.by && !fix.automatic ? 'Approved by ' + fix.by : 'No fix was approved';
    const head = '<div class="mt-file-head"><span class="mt-file-kicker">Incident file</span>' + close + '<h3 id="mt-file-title">' + miT(inc.title || 'Incident #' + key) + '</h3>' +
        '<div class="mt-file-meta"><span>' + miEsc(miStamp(inc.opened_at)) + '</span><span>' + miEsc(where) + '</span><span class="mt-end" data-s="' + end[0] + '">' + miEsc(end[1]) + '</span></div>' +
        '<p class="mt-file-who"><span>' + miEsc(logged) + '</span><span>' + miEsc(approved) + '</span><span>' + miEsc(miFixResult(inc, data)) + '</span>' +
        (seen > 1 ? '<span>Seen ' + miTimes(seen) + ', last ' + miEsc(miAt(inc.last_seen_at)) + '</span>' : '') + '</p></div>';
    const steps = miFileSteps(inc, data);
    const did = '<section class="mt-fsec"><h4><i>3</i>What the kiosk did</h4>' + (steps.length
        ? '<ul class="mt-log is-steps">' + steps.map(([cls, at, text]) => '<li' + (cls ? ' class="' + cls + '"' : '') + '><i></i><time>' + miEsc(miClock(at)) + '</time><span>' + miT(text) + '</span></li>').join('') + '</ul>'
        : '<p class="mt-soft">' + (data ? 'Nothing is written down for this incident.' : 'Reading what the kiosk did.') + '</p>') + '</section>';
    const ended = '<section class="mt-fsec"><h4><i>4</i>How it ended</h4><p><b>' + miEsc(end[1]) + '.</b></p><p>' + miEsc(end[2]) + '</p>' + miFileFixProof(fix) + miFileProof(part, inc) + '</section>';
    const foot = '<div class="mt-file-foot"><button type="button" class="ui-btn ui-btn-primary" data-act="print">Print the report</button>' +
        '<button type="button" class="ui-btn ui-btn-secondary" data-act="to-incidents">Copy incident link</button><span>Kept with the incident on this page</span></div>';
    const html = head + '<div class="mt-file-body"><div>' + note + miFileChanges(extra, inc) + miFileReads(extra, data, part) + '</div><div>' + did + ended + miFileImpact(part, inc) + '</div>' + miFileHistory(extra, inc) + '</div>' + foot;
    if (miSet(file, html)) {
        file.querySelectorAll('.mt-read[data-v]').forEach((el) => {
            const bar = el.querySelector('u > i');
            if (bar) bar.style.width = Math.max(0, Math.min(100, Number(el.dataset.v))) + '%';
        });
    }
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

function miPrint() {
    const root = document.documentElement;
    const done = () => { root.classList.remove('mt-print-file'); window.removeEventListener('afterprint', done); };
    root.classList.add('mt-print-file');
    window.addEventListener('afterprint', done);
    window.print();
}

async function miCopyLink() {
    if (!mi.fileId) return;
    const link = location.origin + location.pathname + '#incident=' + encodeURIComponent(mi.fileId);
    try {
        await navigator.clipboard.writeText(link);
        showNotification('Incident link copied', 'success');
    } catch (error) {
        // no clipboard on a plain http address: copy from a hidden field
        const field = document.createElement('textarea');
        field.value = link;
        field.setAttribute('readonly', '');
        field.className = 'mt-copy-field';
        document.body.appendChild(field);
        field.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        field.remove();
        showNotification(ok ? 'Incident link copied' : 'The link could not be copied: ' + link, ok ? 'success' : 'error');
    }
}

// ---- painting and clicks ----

function miPaintAll() {
    miBind();
    const gear = document.getElementById('mt-gear');
    if (gear) gear.hidden = !incidentsIsAdmin();
    miAutoShow();
    miPaintPanel();
    mtPaintFeed();
    mtPaintRecord();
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
    if (id) { miShowFault(id); return; }
    const top = incidentsLoadedAt ? miOpen()[0] : null;
    if (top) miShowFault(top.id);
}

function miAct(event) {
    const el = event.target.closest('[data-act]');
    if (!el) {
        const row = event.target.closest('.mt-row[data-inc]');
        if (row) miOpenFile(row.dataset.inc);
        return;
    }
    const id = el.dataset.inc || mi.faultId;
    switch (el.dataset.act) {
        case 'hide-fault': miHideFault(); break;
        case 'show-fault':
        case 'open-inc': if (el.dataset.inc) miShowFault(el.dataset.inc); break;
        case 'again': mtCheckNow().then(() => loadIncidents(true)); break;
        case 'ask': if (id) askIncidentAdvice(id, el); break;
        case 'approve': if (id) openIncidentApprove(id); break;
        case 'false': if (id) incidentAction(id, 'verdict', el, { verdict: 'false-alarm' }); break;
        case 'file': if (id) miOpenFile(id); break;
        case 'busiest': loadIncidentBusiest(el.dataset.kind); break;
        case 'hardware': showPage('hardware'); break;
        case 'hours': showPage('server-schedule'); break;
        case 'show-policy': miShowPolicy(); break;
        case 'close-file': miCloseFile(); break;
        case 'print': miPrint(); break;
        case 'to-incidents': miCopyLink(); break;
        case 'policy-undo': miPolicyDo('undo', el.dataset.id); break;
        case 'policy-keep': miPolicyDo('keep', el.dataset.id); break;
        default:
    }
}

function miBind() {
    if (mi.bound) return;
    const side = document.getElementById('mt-side'), band = document.getElementById('mt-band'), file = document.getElementById('mt-file');
    const shade = document.getElementById('mt-shade'), path = document.getElementById('mt-path');
    if (!side || !band || !file || !shade || !path) return;
    mi.bound = true;
    [side, band, file].forEach((el) => el.addEventListener('click', miAct));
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
        else if (mi.faultId || mi.part) miHideFault();
    });
    let fit = 0;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(fit);
        fit = requestAnimationFrame(() => { if (incidentsPageOpen()) { miPaintPanel(); mtFitFeed(); } });
    });
    window.addEventListener('hashchange', () => {
        const link = /^#incident=(\d{1,10})$/.exec(location.hash);
        if (link && sessionStorage.getItem('loggedUser')) openIncidentsPage(link[1]);
    });
}

miBind();
// <Jun Kai end>
