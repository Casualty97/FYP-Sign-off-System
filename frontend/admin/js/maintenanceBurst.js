// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The fault panel of a burst of errors ("120 server errors in 5 minutes"). The server works out which part the errors come from, the one
// next step and what is known (backend/features/maintenance/burst.js), and it writes the sentences. This file draws them in the places
// and with the look of the step by step help (maintenanceGuide.js), and asks for them again when something can have changed.
const maintenanceBurst = (() => {
    const AGAIN_MS = 3000, AGAIN_FOR_MS = 20000; // while the email is being checked the panel asks every 3 seconds, for at most 20
    const LATE_MS = 10000, OLD_MS = 60000; // after a read that failed the panel asks again in 10 seconds (one failed read only takes away "Nothing to repair", or the step of a reader who pressed "Check again"), else after a minute: the entry in the list can stay the same while the email or the database works again
    const st = new Map(); // of each incident: { data, at and time (when it came), since (the check that runs), shown (the answer on the page and its steps), painted, timer }
    const TAGS = { shown: ['shown', 'Shown'], points: ['supported', 'Points to it'], out: ['ruled-out', 'Ruled out'], unknown: ['not-checked', 'Not known'] };
    // the buttons of the answer: data-act of maintenanceIncidents.js, or of press() below
    const ACTS = { incident: 'open-inc', file: 'file', disk: 'hardware', health: 'burst-health', mail: 'burst-mail', signoff: 'burst-signoff' };
    const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
    const p = (text, cls) => (text ? '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + miEsc(text) + '</p>' : '');
    const fold = (key, title, more, inner) => '<details class="mt-fold" data-k="burst:' + key + '"><summary data-act="fold" data-h="burst-' + key + '"><b>' + title + '</b>' + (more ? '<span>' + miEsc(more) + '</span>' : '') + '</summary>' + inner + '</details>';
    const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

    function button(b, admin, cls = 'mt-btn') {
        if (!b || (b.kind === 'mail' && !admin)) return ''; // only a System Admin can open the page Mail Account
        return Object.hasOwn(ACTS, b.kind) ? '<button type="button" class="' + cls + '" data-act="' + ACTS[b.kind] + '"' + (b.id === null || b.id === undefined ? '' : ' data-inc="' + miEsc(b.id) + '"') + '>' + miEsc(b.label) + '</button>' : '';
    }
    // the first sentence is the step, and what follows says more about it
    const says = (text, only, admin) => (only && !admin ? 'Ask a System Admin to ' + lower(text) : text);
    function halves(step, admin) {
        const text = says(step.text, step.admin, admin), end = text.search(/[.] (?=[A-Z])/) + 1;
        return end ? [text.slice(0, end), text.slice(end + 1)] : [text, ''];
    }

    const mine = (b) => (b.step.button || {}).kind === 'again'; // "Check again" is the step itself, and then its button stands there and nowhere else
    function nextHtml(b, { admin, steps, again, late, check }) {
        // the step of an old answer can be wrong by now, for example "Nothing to repair" while the database is silent
        if (late) return '<div class="mt-go"><p class="mt-go-k">Your next step</p>' + p('Wait a moment.', 'mt-go-q') + p('If the top of this page shows a fault, begin with that one.', 'mt-go-why') + p('Why: This incident could not be read again since ' + late + ', so its step can be another one now.', 'mt-go-why') + p('The panel tries again by itself.', 'mt-soft') + '</div>';
        const { step } = b, [first, more] = halves(step, admin), go = mine(b) ? check.replace('mt-btn', 'mt-btn is-main') : button(step.button, admin, 'mt-btn is-main'), { after } = step;
        return '<div class="mt-go"><p class="mt-go-k">Your next step</p>' + p(first, 'mt-go-q') + p(more, 'mt-go-why') + p('Why: ' + b.reason, 'mt-go-why') + (go ? '<div class="mt-btns">' + go + '</div>' : '') +
            p(again, 'mt-soft') + (step.steps && steps ? '<div class="mt-next">' + steps + '</div>' : '') + (after ? '<div class="mt-go-later">' + p(after.text) + (after.id ? '<div class="mt-btns">' + button({ kind: 'signoff', id: after.id, label: 'Open sign off ' + after.id }, admin) + '</div>' : '') + '</div>' : '') +
            p(b.works, 'mt-soft') + (!step.steps && steps ? '<div class="mt-next">' + steps + '</div>' : '') + '</div>';
    }

    const linesHtml = (kinds, parts, more) => '<ul class="mt-log">' + kinds.map((k) => '<li><time>' + miEsc(k.at ? miClock(k.at) : '') + '</time><span>' + miEsc(k.line) + '<small>' + miEsc([miTimes(k.count), parts && (PART[k.part] || 'of no part that the kiosk knows'), k.code && 'code ' + k.code].filter(Boolean).join(', ')) + '</small></span></li>').join('') + '</ul>' + (more ? p('And ' + more + ' more different ' + (more === 1 ? 'text' : 'texts') + '.', 'mt-soft') : '');
    // for the incident file, which staff print and give to the technical team: each line also with its part
    const PART = { email: 'about the email', database: 'about the database', room: 'about a full drive', update: 'about an update of the database' };
    const file = (data) => { const kinds = list(data && data.burst && data.burst.lines && data.burst.lines.kinds); return kinds.length ? '<h5>The error lines</h5>' + linesHtml(kinds, true, data.burst.lines.more) : ''; };
    function proofHtml(b) {
        const rows = [...list(b.shown).map((s) => [s.proven === false ? 'points' : 'shown', s.what, s.fact + (s.proven === false ? '. This is not proven' : '')]),
            ...list(b.ruledOut).map((s) => ['out', s.what, s.fact]), ...list(b.notKnown).map((s) => ['unknown', s.what, s.why])];
        return '<ul class="mt-inv-list mt-time-list">' + rows.map(([kind, what, fact]) => '<li data-v="' + TAGS[kind][0] + '"><span class="mt-inv-here">' + TAGS[kind][1] + '</span> ' + miEsc(what) + '<small>' + miEsc(miUpper(fact)) + '</small></li>').join('') +
            '</ul><p class="mt-soft">Something that is not in this list stays possible.</p>';
    }

    // burst: the answer of the server. view: { admin, steps (the drawn steps of the server), check (the button "Check again"), again (a line while it is checked), late (the time of an answer that could not be read again), flag }
    function panel(burst, view) {
        const kinds = list(burst.lines && burst.lines.kinds), more = (burst.lines && burst.lines.more) || 0, folded = kinds.length ? fold('lines', 'The error lines', kinds.length > 1 ? kinds.length + more + ' different texts' : burst.lines.total === 1 ? '1 error' : 'all the same', linesHtml(kinds, false, more)) : '';
        const parts = (some) => ({ next: '', found: '', all: '', note: '', ...some });
        if (!burst.step) return parts({ found: '<h4>What was found</h4>' + view.flag + (kinds.length ? '<h5>The error lines</h5>' + linesHtml(kinds, false, more) : '') });
        // the lines of no part stand first in notKnown. Their step goes there, so that the panel names them once
        const unknown = list(burst.others).find((o) => o.part === null), same = (o) => ['file', 'again'].includes((o.button || {}).kind) && (burst.step.button || {}).kind === o.button.kind, link = (o) => (view.late || same(o) ? null : o.button);
        const after = (o) => (view.late ? '' : same(o) ? 'Your next step is the right one for this too.' : o.button ? 'After your next step: ' + lower(says(o.step, o.admin, view.admin)) : o.step);
        const rows = [...list(burst.others).filter((o) => o !== unknown).map((o) => ['clock', 'lead', o.found, after(o), link(o)]),
            ...list(burst.notKnown).filter((n) => !burst.found.includes(n.what)).map((n, i) => ['minus', 'unknown', 'Not known: ' + lower(n.what) + '.', miUpper(n.why) + '.' + (unknown && !i ? ' ' + after(unknown) : ''), unknown && !i ? link(unknown) : null])];
        return parts({
            next: nextHtml(burst, view),
            found: '<h4>What was found</h4><div class="mt-flag' + (burst.step.done || view.late ? ' is-past' : '') + '"><span>' + miEsc(burst.found) + (burst.readAt && burst.row !== 5 ? ' <small class="mt-soft">Checked at ' + miEsc(miClock(burst.readAt)) + '</small>' : '') + '</span>' + (mine(burst) && !view.late ? '' : view.check) + '</div>' + (burst.line ? p('The newest line: ' + burst.line, 'mt-soft') : '') +
                (rows.length ? '<ul class="mt-known-list">' + rows.map(([icon, v, text, small, b]) => '<li data-v="' + v + '">' + uiIcon(icon, 13) + '<span>' + miEsc(text) + '<small>' + miEsc(small) + '</small>' + button(b, view.admin, 'ui-link') + '</span></li>').join('') + '</ul>' : '') +
                folded + fold('proof', 'What is ruled out, and what is still possible', '', proofHtml(burst))
        });
    }

    // asks for the incident again after wait ms, while its panel is open
    function plan(s, key, wait) {
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { if (mi.faultId === key && incidentsPageOpen()) loadIncidentDetail(key); }, Math.max(1000, wait));
    }
    // True while a step is left. The errors can stop although emails still wait, and then nobody may read "Nothing to do". An open panel waits for its answer
    const left = (inc, data) => inc.detector === 'logs' && inc.kind === 'burst' && !inc.test && !miDone(inc) && (data ? !!(data.burst && data.burst.step && !data.burst.step.done) : mi.faultId === String(inc.id));
    // the button opens the page Mail Account already, so the steps below it do not say it again
    const onPage = (data) => ({ ...data, help: { ...data.help, steps: list(data.help && data.help.steps).map((step) => ({ ...step, text: String(step.text).replace(/^Open \*\*Mail Account\*\* in the sidebar \(System Admin only\)(?:,| and) /, 'On that page, ') })) } });
    // the parts of the panel, or null when the server sent no answer for this incident
    function parts(id, data) {
        const key = String(id), burst = data && data.burst, entry = incidentsDetail.get(key) || {}, now = performance.now();
        if (!data && left(miIncident(key) || {}, null)) return { next: '<div class="mt-go"><p class="mt-go-k">Your next step</p>' + p(entry.error ? 'The details of this incident could not be read. Reload the page to try again.' : 'Reading the incident.', 'mt-go-why') + '</div>', found: '', all: '', note: '' };
        if (!burst) return null;
        const s = st.get(key) || st.set(key, {}).get(key);
        if (now - (s.painted || 0) > 45000) s.shown = null; // the panel was closed meanwhile (an open one is drawn every 30 seconds)
        s.painted = now;
        if (s.data !== data) Object.assign(s, { data, pressed: false, at: now, time: miClock(new Date().toISOString()), since: burst.checking ? s.since || now : 0 });
        const team = list(data.help && data.help.steps).filter((step) => step.team), waits = burst.checking && now - s.since < AGAIN_FOR_MS, kept = waits && burst.row === 5 && s.shown;
        const steps = burst.step && burst.step.steps ? miStepsOf(incidentsIsAdmin() && (burst.step.button || {}).kind === 'mail' ? onPage(data) : data, false) : team.length ? fold('team', 'For the technical team', '', '<ol class="inc-steps">' + team.map((step) => '<li>' + incidentStepHtml(step.text) + '</li>').join('') + '</ol>') : '';
        if (!kept && burst.row !== 5) s.shown = !burst.step || burst.step.done ? null : { burst, steps }; // "Nothing to repair" is not kept: the check runs because something failed
        if (!burst.closed) plan(s, key, entry.lateAt ? LATE_MS - (now - entry.lateAt) : waits ? AGAIN_MS : OLD_MS - (now - s.at));
        const draw = kept || { burst, steps };
        return panel(draw.burst, {
            admin: incidentsIsAdmin(), late: entry.late > (s.pressed || (burst.step && burst.step.done) ? 0 : 1) ? s.time : '', again: waits && burst.row !== 5 || kept ? 'The email is being checked again.' : '', flag: miFlagHtml(data.incident), steps: draw.steps,
            check: '<button type="button" class="mt-btn" data-act="again"' + (mt.checking || busy ? ' aria-disabled="true">Checking' : '>Check again') + '</button>'
        });
    }

    // the panel can be drawn again under the sheet of a sign off, and then the button that opened it is gone
    const back = () => setTimeout(() => {
        const next = document.activeElement === document.body && document.querySelector('#mt-fault .mt-btn');
        if (next) next.focus({ preventScroll: true });
    });
    let busy = false; // the mail login takes longer than the check of the visitor path when the mail server is slow
    // A click in the panel: true when it was handled here. "Check again" asks the mail server too when there are errors about the email
    function press(id, el) {
        const { act } = el.dataset, data = miData(id), burst = data && data.burst;
        if (act === 'burst-health') showPage('health');
        else if (act === 'burst-mail') showPage('email-management');
        else if (act === 'burst-signoff') {
            const sheet = document.getElementById('mt-journey');
            if (sheet) sheet.addEventListener('close', back, { once: true });
            location.hash = '#signoff=' + el.dataset.inc; // the same way as every link to a sign off
        }
        else if (act === 'again' && burst && !burst.closed) {
            if (busy || mt.checking) return true; // the waiting button keeps the keyboard, so it can be pressed again
            Object.assign(st.get(String(id)) || {}, { pressed: true }); check(burst);
        } else return false;
        return true;
    }
    const follow = () => { if (busy) return; loadIncidents(true); if (mi.faultId && (miData(mi.faultId) || {}).burst) loadIncidentDetail(mi.faultId); }; // after a check, also one of the button at the top: its answer can change the step
    // The mail login comes first, so that the check of the visitor path knows its answer: the band above and this panel then say the same
    function check(burst) {
        const mail = [burst.main, ...list(burst.others).map((o) => o.part)].includes('email');
        busy = true; mtPaint();
        (mail ? mtAsk('/api/admin/email/status?refresh=1', 30000).catch(() => null) : Promise.resolve()).then(mtCheckNow).finally(() => { busy = false; mtPaint(); follow(); });
    }
    // an email was sent again on the sheet above the panel: the same as "Check again"
    const sent = () => { const { burst } = (mi.faultId && miData(mi.faultId)) || {}; if (burst && !burst.closed && !busy) check(burst); };

    return { panel, parts, left, press, sent, follow, file };
})();
// <Jun Kai end>
