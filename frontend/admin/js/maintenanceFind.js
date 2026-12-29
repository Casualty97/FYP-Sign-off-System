// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Maintenance and Diagnostics: "Find a sign off". It opens the sheet of the journey (maintenanceSubmissions.js) with the
// newest sign offs. Once a day and a time are chosen it shows the ones nearest to that moment, also those that were not saved,
// or all of the 30 minutes around it. The answers come from GET /api/admin/twin/find, their words from signOffWords.js. A
// click on a row opens its journey in the same sheet, and closing that goes back to the list. Only the arrival, the result
// and the times are shown here, never a name, an address or an answer.

const RF_TYPE_MS = 500; // the wait after a change of the day or the time, because an arrow key changes it step by step
const RF_PAGE = 20;     // rows in one answer
const RF_MOST = 200;    // rows that are listed at once
const RF_SLOW_MS = 1000; // an answer that takes longer is worth a line

const rfFindFields = () => document.querySelectorAll('#mt-journey-in .rf-find input');

// opener: the button that gets the keyboard back when the sheet closes. kind, query: what is listed first (rfFindAsk)
function rfFindOpen(opener, kind = 'newest', query = { at: 'now' }) {
    const dialog = document.getElementById('mt-journey'), now = rfNow();
    if (!dialog) return;
    rf.html.delete(document.getElementById('mt-journey-in')); // the fields start empty again
    // asked: the question that is out. typed: the time that waits to be asked. list: the last answer. row and scroll: the place in the list while a journey is open
    rf.find = {
        opener, asked: null, typed: null, list: null, timer: 0, row: null, scroll: 0, day: soFields(query.from || now).day, time: '',
        frame: rfHead('Find a sign off', '', 'Recent feedback', 'Close the search') + '<fieldset class="rf-find"><legend class="ui-mode-label">When did the visitor sign off, about?</legend>'
            + '<input type="date" class="ui-input" aria-label="Day" min="' + soFields(now - 30 * MI_DAY).day + '"><input type="time" class="ui-input" aria-label="Time"></fieldset><p class="ui-text rf-note" id="rf-note"></p><div class="rf-found" id="rf-found"></div>'
            + '<p class="rf-foot mt-soft">No name is shown here. When the visitor gives a name, <button type="button" class="ui-link" data-rf="go" data-to="feedback-data">search for it on the Feedback page</button>.</p>'
    };
    Object.assign(rf, { openId: null, openTrace: null, asked: null, leaving: false });
    rfAloud('');
    rfAddress(null, 'maintenance'); // like every way into the sheet: closing it never goes back to another page
    rfFindAsk(kind, query);
    rfUnveil(dialog);
    rfFindFields()[1].focus(); // the day is there already
}

// Asks the server. Only the newest question counts, so an answer that comes after a newer question is dropped.
// kind: 'newest' (nothing chosen yet), 'near' a moment, 'all' of a stretch, 'more' for the next page of it, or 'left': the ones whose
// email still has to be sent again (backend/features/trace/emailsLeft.js)
async function rfFindAsk(kind, query) {
    const f = rf.find, my = f.asked = { kind, query };
    f.typed = null;
    rfPaintSheet();
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), RF_ASK_MS);
    setTimeout(() => { my.slow = true; rfPaintSheet(); }, RF_SLOW_MS);
    let data = null, error = null;
    try {
        data = await incidentsFetch(kind === 'left' ? '/api/admin/twin/emails-left' : '/api/admin/twin/find?' + new URLSearchParams(query), { cache: 'no-store', signal: stop.signal });
        if (!Array.isArray(data.traces)) throw Object.assign(new Error('no list'), { status: 200 });
    } catch (err) {
        data = null;
        error = err.status === 400 ? { title: err.message } : { title: 'The sign offs could not be read', why: rfWhy(err.status || 0, 'them') };
    }
    clearTimeout(timer);
    if (rf.find !== f || f.asked !== my) return;
    f.asked = null;
    const last = kind === 'more' ? f.list.rows.at(-1).id : null;
    // read again after a journey: the place in the list stays, and so do its rows when they could not be read again
    const same = kind === 'left' && !!f.list && f.list.kind === 'left' && !!f.list.data, place = same ? f.list.rows.findIndex((row) => String(row.id) === f.row) : -1;
    if (same && error) f.list.late = error.why || error.title;
    else if (kind !== 'more') f.list = { kind, query, data, error, rows: data ? data.traces : [], next: data && data.next };
    else if (error) f.list.late = error.why || error.title;
    else {
        // the late save of a row that is listed already came in as a new row, or it stands in the list by now (rfFindBack)
        const again = (row) => data.traces.some((t) => String(t.id) === String(row.id) || (row.outcome === 'client_gone' && t.outcome === 'saved_late' && t.server === row.server && t.received_at === row.received_at));
        Object.assign(f.list, { rows: [...f.list.rows.filter((row) => !again(row)), ...data.traces], next: data.next, late: '' });
    }
    const box = document.getElementById('rf-found'), had = !!box && box.contains(document.activeElement);
    rfPaintSheet();
    if (rf.openId) return; // a journey was opened from the list meanwhile
    // the button that was pressed is gone: the keyboard goes on at the first new row, or at the top of the new list
    if (had && last === null && !same) document.getElementById('mt-journey-in').scrollTop = 0;
    if (had && !box.contains(document.activeElement)) ((last !== null && box.querySelector('[data-trace="' + CSS.escape(last) + '"] ~ [data-trace]')) || (f.list.rows[place] && box.querySelector('[data-trace="' + CSS.escape(f.list.rows[place].id) + '"]')) || box.querySelector('h4'))?.focus({ preventScroll: true });
    rfAloud((same && error ? 'The list could not be read again. ' : '') + rfFoundHead(f.list).filter(Boolean).join('. '));
}

// The day and the time that stand in the fields now. While they are not whole nothing is asked, and a line under them says so
// (half). The browser gives no value for a time without its AM or PM, only that something is there
function rfFindTyped(wait) {
    const f = rf.find, fields = [...rfFindFields()], [day, time] = fields, at = soMoment(day.value, time.value);
    Object.assign(f, { day: day.value, time: time.value, typed: at, half: f.half && at === null });
    clearTimeout(f.timer);
    f.timer = setTimeout(() => {
        if (at !== null) { rfFindAsk('near', { at }); return; }
        if (rf.openId) return;
        f.half = fields.some((field) => field.value || field.validity.badInput);
        rfPaintSheet();
        rfAloud(rfNote(f));
    }, wait);
    rfPaintSheet();
}

// the line under the fields. The first list says in its own place that it is on its way
const rfNote = ({ asked, list, half }) => (asked && asked.slow && list ? 'Looking for sign offs…' : half ? 'Choose the day and the whole time, with AM or PM.' : '');

function rfFindFill() {
    const [day, time] = rfFindFields();
    day.value = rf.find.day;
    time.value = rf.find.time;
}

// the sheet with the search in it: the fields are only drawn once, so nothing that is typed gets lost
function rfPaintFind() {
    const f = rf.find, inner = document.getElementById('mt-journey-in');
    if (rfSet(inner, f.frame)) rfFindFill();
    rfSet(document.getElementById('rf-note'), rfNote(f));
    const box = document.getElementById('rf-found');
    box.setAttribute('aria-busy', String(!!f.asked));
    rfSet(box, rfKeep(rfFound(f)));
}

// closing a journey that was opened from the list: back to the same place in it
function rfFindBack() {
    const f = rf.find, inner = document.getElementById('mt-journey-in'), read = rf.now && rf.now.at ? rf.openTrace : null;
    if (read) { // the server answered for it meanwhile. Before that it can be an older copy, from the card
        // the journey does not hold when a later email went out, only that one did
        const { email } = rfMail(read), later = email && email.key === 'later' ? { emailed_at: read.received_at } : {};
        f.list.rows = f.list.rows.map((t) => (String(t.id) === f.row ? { ...t, ...read, ...later } : t));
        f.row = String(read.id);
    }
    rf.openId = null;
    rf.openTrace = null;
    rf.asked = null;
    rfAloud('');
    rfAddress(null, 'maintenance');
    rfPaintSheet();
    const row = inner.querySelector('[data-trace="' + CSS.escape(f.row) + '"]');
    inner.scrollTop = row ? f.scroll : 0; // a time that was typed before can have brought another list
    (row || inner.querySelector('h4'))?.focus({ preventScroll: true });
    if (f.list && f.list.kind === 'left' && (!f.asked || f.asked.kind === 'left')) rfFindAsk('left', {}); // an email that was sent meanwhile leaves the list
}

// ---- the list as HTML, from the last answer ----

const rfNumber = (n) => n.toLocaleString('en-SG');
const rfFindButton = (key, text, busy) => '<button type="button" class="mt-btn" data-rf="' + key + '"' + (busy ? ' aria-disabled="true"' : '') + '>' + miEsc(text) + '</button>';
const rfWithin = ({ rows, data }) => rows.filter((t) => miMs(t.received_at) >= data.from && miMs(t.received_at) <= data.to).length;

// nothing was found: near a moment that is so when even the nearest one came more than 15 minutes from it
function rfNone(list) {
    if (list.kind === 'left') return list.rows.length ? null : { title: 'No visitor email has to be sent again', lines: ['That goes for the sign offs of the last ' + list.data.days + ' days whose steps are recorded.', list.data.off && SO_OFF].filter(Boolean) };
    if (list.kind === 'newest') return list.rows.length ? null : { title: 'No sign off is recorded in the last ' + list.data.kept_days + ' days', lines: [soSaving(list.data), list.data.off && SO_OFF].filter(Boolean) };
    return rfWithin(list) ? null : noneText(list.data, list.query.at);
}

// what the list is, and how much of it is shown
function rfFoundHead(list) {
    const { kind, query, data, error, rows } = list, none = error || rfNone(list), now = data && miMs(data.at);
    if (none) return [none.title, ''];
    if (kind === 'newest') return ['The newest sign offs', 'Read at ' + soTime(now)];
    if (kind === 'left') return ['Visitors still without their email', (data.count > rows.length ? 'The newest ' + rfNumber(rows.length) + ' of ' + rfNumber(data.count) : rfNumber(rows.length)) + ' from the last ' + data.days + ' days'];
    const n = kind === 'near' ? rfWithin(list) : rows.length, of = data.count, shown = n === 1 ? ' is shown' : ' are shown';
    if (kind === 'near') return ['Nearest to ' + soWhen(query.at, now), of === null ? 'How many there were could not be counted' : of > n ? rfNumber(n) + ' of the ' + rfNumber(of) + ' within 15 minutes' + shown : rfNumber(n) + ' within 15 minutes'];
    return [soWhen(data.from, now) + ' to ' + soWhen(data.to, data.from), of > n ? rfNumber(n) + ' of ' + rfNumber(of) + shown : rfNumber(n) + (of === null ? shown : n === 1 ? ' sign off' : ' sign offs')];
}

function rfFoundRow(t, ref, data) {
    const row = t.left ? leftRow(t, ref) : soRow(t, ref, data);
    return '<button type="button" class="rf-row" data-kind="' + row.kind + '" data-trace="' + miEsc(t.id) + '" title="Open the journey of this feedback">'
        + '<i></i><time>' + (row.day ? miEsc(row.day) + '<br>' : '') + miEsc(row.time) + '</time><b>' + miEsc(row.title) + '</b><span class="rf-rest">' + miEsc(row.missing) + '</span>'
        + '<span>' + miEsc(row.took) + '</span></button>';
}

// The rows, and between them each stretch in which the kiosk recorded nothing: the nearest first. All of a stretch come after its
// beginning, so the nearest first is the order of the day there. While half a time stands in the fields each one tells its day. Many
// stretches are told once above the list (soFold)
function rfFoundRows({ kind, query, data, rows, next }, half) {
    const ref = kind === 'newest' || kind === 'left' ? miMs(data.at) : kind === 'near' ? query.at : data.from, times = rows.map((t) => miMs(t.received_at)), last = next ? times.at(-1) : Infinity, day = half ? null : ref;
    const place = (from, to) => Math.max(from - ref, ref - to), [told, holes] = soFold((data.recording ? data.recording.holes : []).filter((h) => h.from <= last), day, kind === 'all' ? NaN : ref);
    return (told && '<p class="ui-text">' + miEsc(told) + '</p>') + '<div class="rf-list">' + [
        ...rows.map((t, i) => [place(times[i], times[i]), rfFoundRow(t, day, data)]),
        ...holes.map((h) => [place(h.from, h.to), '<p class="rf-foot rf-hole">' + miEsc(holeText(h, day, told)) + '</p>'])
    ].sort((a, b) => a[0] - b[0]).map(([, html]) => html).join('') + '</div>';
}

function rfFound({ asked, list, half }) {
    if (!list) return '<p class="mt-soft">Looking for sign offs…</p>';
    const { kind, data, error, next, rows, late } = list, [title, note] = rfFoundHead(list), says = (text) => '<p class="ui-text">' + miEsc(text).replace(SO_AGAIN, () => '<button type="button" class="ui-link" data-rf="fresh"' + (asked ? ' aria-disabled="true"' : '') + '>' + SO_AGAIN + '</button>') + '</p>', busy = !!asked && asked.kind === 'more';
    const head = '<h4 class="ui-mode-label" tabindex="-1">' + miEsc(title) + '</h4>' + (note ? '<p class="mt-file-meta">' + miEsc(note) + '</p>' : '');
    if (error) return head + (error.why ? says(error.why) + rfFindButton('retry', asked ? 'Reading again…' : 'Try again', !!asked) : '');
    const none = rfNone(list), to = rfNearest(data);
    if (kind === 'left' && !none) return head + (late ? says('The list could not be read again. ' + late) + rfFindButton('retry', asked ? 'Reading again…' : 'Try again', !!asked) : '') + leftSay(data).map(says).join('') + rfFoundRows(list, half) + (data.off ? says(SO_OFF) : '');
    if (none) return head + none.lines.map(says).join('') + (none.todo ? '<p class="ui-text"><b>' + miEsc(none.todo) + '</b></p>' : '') + (kind === 'near' && to ? rfFindButton('near', 'Show ' + soWhen(to, data.from)) : '');
    const all = (data.count === null ? rows.length >= RF_PAGE : data.count > rfWithin(list)) && 'Show all ' + (data.count === null ? '' : rfNumber(data.count) + ' ') + 'from ' + soWhen(data.from, data.to) + ' to ' + soWhen(data.to, data.to);
    const left = data.count > rows.length ? Math.min(RF_PAGE, data.count - rows.length) : RF_PAGE;
    const more = kind === 'near' ? (all ? rfFindButton('all', all) : '')
        : !next ? '' : rows.length >= RF_MOST ? says('Only ' + RF_MOST + ' are listed at once. Choose a time above to see the ones around it.')
            : (late ? says('The next ones could not be read. ' + late) : '') + rfFindButton('more', busy ? 'Reading…' : late ? 'Try again' : 'Show ' + left + ' more', busy);
    return head + rfFoundRows(list, half) + more + [soSaving(data), data.off && SO_OFF, soRecording(data.recording)].filter(Boolean).map(says).join('');
}

// the nearest one on either side of a time without any
const rfNearest = ({ before, after, from, to }) => (!before || !after ? before || after : after - to < from - before ? after : before);

// What a button of the list does. A time that was typed after that list comes first: it is asked now, or it is out already
function rfFindDo(key) {
    const f = rf.find, { kind, query, data, next } = f.list;
    if (f.typed !== null) { rfFindTyped(0); return; }
    if (f.asked) return;
    if (key === 'retry') rfFindAsk(kind, query);
    else if (key === 'fresh') { // the newest one comes on top, so the list goes back there
        rfFindAsk(kind, query);
        document.getElementById('mt-journey-in').scrollTop = 0;
        document.getElementById('rf-found').querySelector('h4').focus({ preventScroll: true });
    }
    else if (key === 'more') rfFindAsk('more', { from: data.from, to: data.to, after: next });
    else if (key === 'all') rfFindAsk('all', { from: data.from, to: data.to });
    else if (key === 'near') {
        const at = rfNearest(data);
        clearTimeout(f.timer);
        Object.assign(f, soFields(at), { half: false });
        rfFindFill();
        rfFindAsk('near', { at });
    }
}

(function rfFindBind() {
    const dialog = document.getElementById('mt-journey');
    if (!dialog) return;
    for (const id of ['mt-find', 'mt-sign-find']) document.getElementById(id)?.addEventListener('click', (event) => rfFindOpen(event.currentTarget));
    dialog.addEventListener('input', () => rfFindTyped(RF_TYPE_MS)); // the sheet has no other fields
    // the last day that can be chosen, at the moment it is chosen: the sheet can stay open over midnight
    dialog.addEventListener('focusin', (event) => { const [day] = rfFindFields(); if (event.target === day) day.max = soFields(rfNow()).day; });
    // a time without its AM or PM that is typed into the empty field changes no value, so the browser sends no input for it
    dialog.addEventListener('keyup', (event) => { if (event.target.validity?.badInput) rfFindTyped(RF_TYPE_MS); });
    dialog.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.closest('.rf-find')) rfFindTyped(0); });
    dialog.addEventListener('click', (event) => {
        const target = event.target.closest('#rf-found [data-trace], #rf-found [data-rf]');
        if (!target || target.getAttribute('aria-disabled')) return;
        if (target.dataset.rf) { rfFindDo(target.dataset.rf); return; }
        const f = rf.find, inner = document.getElementById('mt-journey-in');
        Object.assign(f, { row: target.dataset.trace, scroll: inner.scrollTop });
        rfOpen(f.row, f.list.rows.find((t) => String(t.id) === f.row));
        inner.scrollTop = 0;
        inner.querySelector('[data-rf="back"]').focus({ preventScroll: true });
    });
})();
// <Jun Kai end>
