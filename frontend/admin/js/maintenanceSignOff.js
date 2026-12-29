// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Maintenance and Diagnostics: a link to one sign off. The Recent feedback card (maintenanceSubmissions.js) only holds the
// newest 20, so a link asks the server for the row (GET /api/admin/twin/signoff), however old it is while it is kept. It
// ends with #signoff= and the feedback number, which also finds a row that was written again later. A sign off without one
// goes by "t", the journey number, "-" and the arrival in ms. The link on the Feedback page, a past dot of the live twin
// and a pasted address all come through here.

const RF_ASK_MS = 12000;      // the server gives up on its database after 11 s (8 for the journey, 3 for its leaf and email), so after this nobody answers
const RF_MAIL_MS = 180000;   // so long the page waits for the answer about an email. The server refuses another try of it until its own one ended
const RF_SLACK_MS = 2000;     // the time of a record has whole seconds (sameSignOff in backend/features/trace/signOffNow.js)
const RF_TWICE_MS = 500;      // the second press of a double click comes within this time
const RF_YOUNG_MS = 120000;   // a sign off this new can still change: its save, its email, a wall that loads the leaf

const rfLink = (t) => (t.feedback_id ? String(t.feedback_id) : 't' + t.id + '-' + new Date(t.received_at).getTime());
const rfAddress = (state, link) => history.replaceState(state, '', location.pathname + location.search + '#' + link);

// #signoff=7341&then=12 is that sign off with the file of incident 12 over it, opened from "Known at 10:24 am", and &after=12 from
// "What happened after"
function rfParts(link) {
    const [, key, part, id] = /^(.*)&(then|after)=(\d{1,10})$/.exec(link) || [];
    return part ? { key, part, id } : { key: link };
}

// opens a link. away: it was followed from another page of the admin, so closing the journey goes back there. A step in
// the history keeps that for Back, Forward and a refresh
function openSignOff(link, away) {
    if (!incidentsPageOpen()) showPage('maintenance');
    if (!incidentsPageOpen()) return; // this role may not open the page, and showPage said so
    const { key, part, id } = rfParts(link), sheet = document.getElementById('mt-journey');
    rf.cameAt = Date.now();
    if (rf.from?.key === key) rf.from = null; // back at that sign off, also by the Back key: the panel of the incident needs no way back any more
    const here = !!sheet && sheet.open && !sheet.classList.contains('is-closing') && !!rf.openId && rf.key === key;
    rfAddress({ ...(history.state || { signOffAway: !!away }), ...(here && part ? { overSheet: true } : {}) }, 'signoff=' + link); // showPage wrote the name of the page there
    if (here && part) { rfOver(part, id); return; }
    if (here && rf.over) { rfOverEnd(); return; }
    rfOverDrop();
    if (typeof mtTwinSmaller === 'function') mtTwinSmaller();
    if (rf.find) clearTimeout(rf.find.timer);
    rf.find = null; // a search that is open ends, so closing the journey does not go back to its list
    rfAsk(key, 'link');
    rf.place = history.state.place || null;
    if (part) rfOver(part, id);
}

// Opens the sheet and reads the journey for it. Only the newest question counts: another click or a closed sheet drops
// the older one. how: 'link', 'row' or 'past' (a dot in the playback), or 'quiet' to read the open journey again.
// row: the one that was pressed
async function rfAsk(key, how, row) {
    const had = rf.asked, again = !!had && had.key === key && !!had.done;
    const my = rf.asked = again ? { ...had, again } : { key, quiet: how === 'quiet', was: how === 'quiet' ? rf.openTrace : row };
    if (again) { rfAloud(''); rfPaintSheet(); }
    else if (!my.quiet) rfShow('#' + key, null, how, key);
    const first = !rf.now, stop = new AbortController(), timer = setTimeout(() => stop.abort(), RF_ASK_MS);
    let data = null, status = 0;
    try {
        data = await incidentsFetch('/api/admin/twin/signoff?of=' + encodeURIComponent(key), { cache: 'no-store', signal: stop.signal });
    } catch (err) {
        status = err.status || 0;
    }
    clearTimeout(timer);
    if (rf.asked !== my) return;
    const { was } = my, other = !!data && !!was && (data.trace ? !rfSame(data.trace, was) : !!was.committed_at && miMs(data.saved_at) > miMs(was.committed_at) + RF_SLACK_MS);
    if (!data || !data.trace || other) {
        rf.asked = my.quiet && !other ? null : { key, done: true, status, data, was, other };
        if (my.quiet) rf.now = { ...rf.now, read: Date.now(), failed: data ? 'gone' : 'unread' };
    } else {
        const t = data.trace, id = String(t.id);
        rf.asked = null;
        rf.openId = id;
        rf.openTrace = t;
        rf.seen.set(id, t.received_at);
        if (rf.traces.has(id) && miMs(data.at) >= rf.at) rf.traces.set(id, t); // a list that was read later knows more
        rf.look = { at: miMs(data.at) };
        rf.now = { failed: data.now ? '' : 'unread', ...data.now, read: Date.now(), at: rf.look.at, last: data.now && (data.now.leaf || data.now.email) ? rf.look.at : rf.now?.last };
        rfLoadUsual(id, t);
    }
    rfPaintSheet();
    if (first && rf.find) rfAloud(document.getElementById('mt-journey-title').textContent, true); // the sheet was open with the list, so its new title is not read out by itself
    if (again) rfHoldFocus(); // "Try again" is gone once there is an answer
}

// the button that had the keyboard was drawn again or is gone: it stays in the sheet
function rfHoldFocus() {
    if (!rf.openId || document.activeElement?.closest?.('#mt-journey')) return;
    (document.querySelector('#mt-journey [data-rf="resend"]') || document.querySelector('#mt-journey .mt-x'))?.focus({ preventScroll: true });
}

// The next action of the open journey: a page of the admin, the fault about the wall, or the answer at the top of this page.
// A journey that came from a link does not go back to where it came from then
function rfGo({ to, id, rf: own = 'go' }) {
    if (to === 'fault') {
        rfKeepPlace(own); // its own name, because the line of the leaf can have such a button beside the one at the top
        rfStepOn('incident=' + id, String(id));
        mtShowIncident(id);
        return;
    }
    if (id) { // one visitor on the Feedback or the Archived Feedback page, as the number of the sign off above
        rfKeepPlace(own);
        location.hash = rfRecordLink(to === 'archive' ? 'Archived Feedback' : 'Feedback', id);
        return;
    }
    rfLeave();
    if (to !== 'band') { showPage(to); return; }
    rfAddress(null, 'maintenance');
    document.getElementById('mt-band')?.scrollIntoView({ block: 'center' });
    document.getElementById('mt-band-act')?.focus({ preventScroll: true });
}

// ---- the incident file over the sheet ----
// A click on the name of a fault opens its incident file. The sheet stays as it is under it, and the file moves into it for that time,
// because nothing outside an open dialog can be seen in front of it or used. The address is a step of its own, so the browser's Back
// does the same as "Back to the sign off", the X, Escape and a click beside the file

function rfOver(part, id) {
    const sheet = document.getElementById('mt-journey'), file = document.getElementById('mt-file'), inner = document.getElementById('mt-journey-in');
    if (!sheet || !file || !inner) return;
    rf.over = { part, id };
    sheet.classList.add('is-still'); // a sheet that still slides in would take the file along
    inner.inert = true;
    if (file.parentNode !== sheet) sheet.append(file);
    miOpenFile(id);
    document.getElementById('mt-shade').hidden = true; // the sheet dims the page already
}

// the file goes back to its own place on the page, and the sheet can be used again
function rfOverDrop() {
    if (!rf.over) return;
    rf.over = null;
    miCloseFile();
    document.getElementById('mt-shade').after(document.getElementById('mt-file'));
    document.getElementById('mt-journey-in').inert = false;
}

// the address is the one of the sign off again
function rfOverEnd() {
    const { part, id } = rf.over;
    rf.cameAt = Date.now();
    rfOverDrop();
    document.querySelector('#mt-journey .mt-x')?.focus({ preventScroll: true }); // for a fault that is not in the sheet any more
    rf.place = history.state?.place || { part, id };
    rfPutBack();
}

function rfOverClose() {
    if (rf.over.left) return;
    if (history.state?.overSheet) { rf.over.left = true; rfBackTo(rf.key); return; }
    rfAddress(history.state, 'signoff=' + rf.key); // the address was opened directly, so the step before it is another page
    rfOverEnd();
}

// One step back in the history, where the sign off was opened. That step can name something else by now, because its sheet was closed
// and Forward was pressed. Then its address is opened, as a new step that knows the place. The same when the step of now is not the one
// that was made from the sheet, because another sheet was opened and closed since
function rfBackTo(key) {
    const link = '#signoff=' + key, place = rf.over ? { part: rf.over.part, id: rf.over.id } : rf.from?.place;
    const open = () => { location.hash = link; if (place) history.replaceState({ place }, ''); };
    if (!history.state?.overSheet) { open(); return; }
    window.addEventListener('hashchange', () => { if (location.hash !== link) open(); }, { once: true });
    history.back();
}

// From the sheet, or from the file over it, on to the page behind it. That is a step of its own too, and the panel of this incident
// has the way back, also after a refresh (rfCameFrom)
function rfStepOn(to, incident) {
    const { key, over } = rf, state = { overSheet: true, signOff: key, incident, place: over ? { part: over.part, id: over.id } : history.state?.place };
    if (over && history.state?.overSheet) rfAddress(state, to);
    else {
        rfAddress(over ? { ...history.state, place: over } : history.state, 'signoff=' + key);
        history.pushState(state, '', location.pathname + location.search + '#' + to);
        unsavedStep = unsavedPlace(); // no event tells unsaved.js about this step
    }
    rfLeave();
}

// the sign off that the panel of this incident was opened from, or ''. It stays while the panel shows this incident, also when another
// sheet was opened and closed: a link that goes away with the next paint would leave another one under the mouse
function rfCameFrom(incident) {
    const { state } = history, id = String(incident);
    if (state?.incident === id) rf.from = { id, key: state.signOff, place: state.place };
    else if (rf.from?.id !== id) rf.from = null;
    return rf.from?.key || '';
}

// where somebody was in the sheet, kept with the step of the sign off, so it is there after a refresh and after Forward too. at: the data-rf of what was pressed
function rfKeepPlace(at) {
    const place = { at, top: document.getElementById('mt-journey-in').scrollTop, folds: { ...rf.past?.folds }, steps: rf.steps };
    history.replaceState({ ...history.state, place }, '');
}

// Back at that place, as soon as both past parts were read: the same folds are open, the same lines are on the screen and the keyboard
// is on the fault that was pressed. A copied address only knows the part and the incident. When the parts could not be read, a fault
// waits for "Try again", and the button about the wall does not
function rfPutBack() {
    const { place } = rf, inner = document.getElementById('mt-journey-in');
    const at = place.at || 'fault-' + place.part + '-' + place.id + '-0', find = () => [...inner.querySelectorAll('[data-rf]')].find(({ dataset }) => dataset.rf === at);
    if (!rf.past?.done || (!rf.past.data && !find())) return;
    rf.place = null;
    if (place.folds || find()) Object.assign(rf.past.folds, place.folds || { ['part-' + place.part]: true });
    rf.steps = !!place.steps;
    rfPaintSheet();
    if (place.top !== undefined) inner.scrollTop = place.top;
    const el = find();
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: place.top === undefined ? 'center' : 'nearest' }); // nearest: only moves when the lines have changed since then
}

// The browser closes a dialog by itself when nobody pressed anything on the page since it opened, so Escape is answered before it hears
// it. A key that is held down counts once, so it does not close the sheet after the file
function rfEscape(event) {
    if (event.key !== 'Escape' || !(rf.over || (event.repeat && rf.openId)) || event.defaultPrevented || document.querySelectorAll('dialog[open]').length > 1) return;
    event.preventDefault();
    if (rf.over) rfOverClose();
}

// "Send the email again". It asks first, because a real email goes out. The row of the sign off only tells the first email. What
// became of this one is told here, by the feedback number, until the server has it: from the record, or from the Audit Logs
async function rfResend() {
    const t = rf.openTrace, id = String(t.feedback_id), key = rfMailKey(t), link = rfLink(t), sheet = document.getElementById('mt-journey');
    const mine = () => !!rf.openTrace && rfMailKey(rf.openTrace) === key;
    // whether the sheet still shows this sign off, and not one that is still being read
    const still = () => sheet.open && !sheet.classList.contains('is-closing') && mine() && !(rf.asked && !rf.asked.quiet);
    if (rf.asksFirst || rf.mails.get(key)?.state === 'sending' || !still()) return;
    rf.asksFirst = true;
    const name = soSendName(rfMail(t).email || {});
    const go = await uiConfirm({
        title: name + '?', confirmText: name, still,
        message: 'The thank you email goes to the address that is stored for the sign off of ' + miStamp(t.received_at) + '. The visitor may get it twice. '
            + (sessionStorage.getItem('userRole') === 'system_admin' ? 'Check the address first, on the Feedback or the Archived Feedback page.' : 'Ask a system admin to check the address first.')
    });
    rf.asksFirst = false;
    rfHoldFocus();
    if (!go || (mine() && rf.now?.email?.ok)) return; // somebody else sent it while the question was open, and the sheet says so
    if (!still()) {
        showNotification('Nothing was sent, because the page does not show this sign off any more.', 'warning');
        if (sheet.open) sheet.append(document.querySelector('.notification')); // under a window nobody sees it
        return;
    }
    const had = rf.now?.email?.tried || null; // the failed try before this one
    const put = (state, text, more) => {
        rf.mails.set(key, { state, text, ...more });
        rfPaintSheet();
        if (mine()) rfAloud(text);
    };
    put('sending', 'Sending it. This can take a few minutes when the mail server is slow.');
    let answer = null, status = 0;
    try {
        const response = await fetch(`/api/feedback/feedback/${encodeURIComponent(id)}/retry-email`, { method: 'POST', signal: AbortSignal.timeout(RF_MAIL_MS) });
        status = response.status;
        answer = await response.json();
    } catch { /* told below */ }
    const at = miClock(new Date(rfNow()).toISOString());
    // signed out, or signed in as somebody else: nothing was sent, and the page itself says why
    if (status === 401 || status === 412) { rf.mails.delete(key); rfPaintSheet(); if (mine()) rfAloud(''); }
    else if (!answer) put('not', 'The answer of the server did not arrive, so it is not known whether it was sent. Look here again in a few minutes.', { had, pressed: true });
    else if (answer.success) put('took', 'The mail server took it at ' + at + '.' + (answer.flagUpdated ? '' : ' That could not be written into its record.'));
    else if (answer.refused) put('not', 'At ' + at + ': ' + answer.error, { had });
    else put('not', (answer.why === 'unsure' ? 'It is not known whether the try at ' + at + ' worked. ' : 'The try at ' + at + ' did not work. ') + (answer.said || 'Nothing confirmed that it was sent.'), { had, pressed: true, why: answer.why, said: answer.said, next: answer.next });
    // an incident file counts this email: the one under the sheet is read again, and a read that was sent before does not count as new
    if (typeof mi !== 'undefined') mi.files.forEach((entry) => { entry.sent = 0; });
    if (typeof mi !== 'undefined' && mi.fileId) miLoadFile(mi.fileId);
    rfHoldFocus();
    if (rf.openTrace && !rf.asked && rfLink(rf.openTrace) === link) rfAsk(link, 'quiet');
    if (typeof maintenanceBurst !== 'undefined') maintenanceBurst.sent(); // the band and the fault panel under the sheet follow the email
}

// at its last reading this journey could still change
const rfYoung = (t) => (rf.look || rf).at - miMs(t.received_at) < RF_YOUNG_MS;

// the open journey is read again by itself: with each list while it is young or after a reading that failed, and later now
// and then, because its leaf can leave the tree and a wall can stop
function rfFollow() {
    const t = rf.openTrace, now = rf.now;
    if (t && !rf.asked && (rfYoung(t) || !now || now.failed === 'unread' || Math.abs(Date.now() - now.read) >= RF_NOW_MS)) rfAsk(rfLink(t), 'quiet');
}

// the sheet while there is no journey in it: still reading, not read, or not there
function rfAskSheet(a) {
    const [title, text, retry] = a.done ? rfAskSays(a) : ['Reading this sign off…', ''];
    return rfHead(title, '') + (text ? '<p class="mt-soft">' + miEsc(text) + '</p>' : '')
        + (retry ? '<p><button type="button" class="mt-btn" data-rf="again"' + (a.again ? ' aria-disabled="true">Reading again…' : '>Try again') + '</button></p>' : '');
}

// why there is no answer
const rfWhy = (status, what) => (status === 500 ? 'The server could not read ' + what + ' from the database.' : status >= 400 ? 'The server answered with an error (' + status + ').' : status ? 'The answer of the server broke off.' : 'The server did not answer.');

// the title, the line under it, and whether another try can help. A read that failed never says that something is gone
function rfAskSays({ key, status, data, was, other }) {
    if (other) return ['This number now belongs to another sign off', 'The sign off of ' + miStamp(was.received_at) + ' had feedback number ' + key + '. The numbers started again since then, so its journey can no longer be opened.'];
    if (status === 400) return ['This link names no sign off', 'It was cut off or changed. Copy the whole link again, or open the sign off from the Feedback page, under the name of the visitor.'];
    if (status === 403) return ['You may not see this sign off', 'Your account has no right to open it. Ask a system admin.'];
    if (!data) return ['This sign off could not be read', rfWhy(status, 'it') + ' It may still be kept.', true];
    const kept = 'Journeys are kept for ' + data.kept_days + ' days.';
    if (data.saved_at) {
        const age = miMs(data.at) - miMs(data.saved_at), when = 'It was saved on ' + miStamp(data.saved_at);
        // the clean up counts from the arrival, which is a little earlier than the save. Nobody can say that there was one
        if (age > data.kept_days * MI_DAY - RF_YOUNG_MS) return ['No journey of this sign off is kept', when + '. ' + kept];
        if (age < RF_YOUNG_MS) return ['The steps of this sign off are not recorded yet', when + '. They are written down after the visitor has the answer.', true];
        return ['No journey of this sign off is found', when + ', but its steps were not written down, or not under its number.'];
    }
    const arrived = Number(key.split('-')[1]);
    if (arrived) return ['No journey is kept under this link', 'It names a sign off of ' + miStamp(new Date(arrived).toISOString()) + '. ' + kept];
    return ['No sign off is kept under number ' + key, 'No feedback has this number, and no journey with it is there. ' + kept];
}
// <Jun Kai end>
