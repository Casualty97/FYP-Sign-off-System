// <Jun Kai start> The timeline and the disk prediction of the Maintenance & Diagnostics page (Role 3). The timeline
// shows the past 7 days in five lanes: the visitor path check in blocks of 3 hours (Health checks, from the overview's
// line), every incident with how its fix went (Incidents, from the list that incidents.js loads), and the server PC's
// CPU, Memory, GPU and Disk use as one average per hour (from /api/admin/maintenance/resources, drawn by
// maintenanceLanes.js), with the stretches their incidents were open marked behind the line. A click on an incident
// opens its file (maintenanceIncidents.js). A click on the Health checks lane or a CPU, Memory or Disk lane opens the
// live twin's playback at that moment (mtPlayAt in maintenance.js). The timeline closes to a slim bar and this browser
// keeps the choice. maintenance.js calls mtPaintTimeline every time it paints the page.

const MTL_KEY = 'mtTimeLine';
const MTL_DAY = 86400000;
const MTL_SPAN = 7 * MTL_DAY;
const MTL_MAX = INCIDENTS_LIST_LIMIT; // incidents.js loads the incidents of the past 8 days, this many at most
const MTL_H = 11;
const MTL_FINGER = 12; // half of the 24 px that a finger needs
const MTL_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MTL_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MTL_BLOCK = { o: 'Every check passed', w: 'A check needed a look', d: 'A check failed' };
const MTL_STATES = ['learning', 'steady', 'filling', 'far'];
const MTL_CHEV = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';
const mtl = { built: false, ready: false, open: true, f: 'all', key: '', marks: '', tipHtml: '', timer: 0, o: null, stale: false, readAt: null, from: 0, blockMs: 3 * 3600000, el: {}, tip: null,
    res: { data: null, at: 0, failed: false, busy: false }, bands: {} };
// the saved readings change once an hour, so the page asks for them at most every 5 minutes (1 after a failure)
const MTL_RES_EVERY = 5 * 60000;
const MTL_RES_RETRY = 60000;
// a band of an incident that was open for a moment stays wide enough to point at and click
const MTL_BAND_MIN = 4;

const mtlDay = (ms) => { const d = new Date(ms); return MTL_DOW[d.getDay()] + ' ' + d.getDate() + ' ' + MTL_MON[d.getMonth()]; };
// with the year when the day is nearly a year or more after the time in from: "Fri 31 Dec 2027"
const mtlYear = (ms, from) => mtlDay(ms) + (ms - from > 330 * 86400000 ? ' ' + new Date(ms).getFullYear() : '');
const mtlDays = (n) => (n > 3650 ? '10+ years' : n + (n === 1 ? ' day' : ' days'));
const mtlGb = (x) => { const a = Math.abs(x); return (a >= 100 ? String(Math.round(x)) : a >= 1 ? x.toFixed(1) : x.toFixed(2)) + ' GB'; };
const mtlNum = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const mtlPct = (ms) => (((ms - mtl.from) / MTL_SPAN) * 100).toFixed(3);
const mtlLine = (o) => (o && o.line && typeof o.line.blocks === 'string' && miMs(o.line.from) !== null ? o.line : null);
const mtlSaved = () => { try { return localStorage.getItem(MTL_KEY); } catch (err) { return null; } };
const mtlDefault = () => { const s = mtlSaved(); return s === 'open' || s === 'shut' ? s === 'open' : window.innerHeight >= 820; };
// a fix that really ran: tests and dry runs start nothing, and neither does one that found the server running already. A
// restart of the admin server by startAll.js counts as one too (it worked when the admin server kept running), unless it
// was marked as a false alarm.
const mtlRestart = (inc) => miIsRestart(inc) && inc.verdict !== 'false-alarm';
const mtlRan = (inc) => !inc.test && (mtlRestart(inc) || (miRanFix(inc.fixRun) && !(inc.fix && inc.fix.state === 'running')));
const mtlFailed = (inc) => (mtlRestart(inc) ? !miRestartHeld(inc) : !!inc.fixRun && inc.fixRun.proof === 'failed');
// the dot of a fix on an incident's mark: red when it failed, green when its checks passed or the restart lasted, and
// none while its result is not known, or whether it started anything, because green would say that it worked
const mtlDot = (inc) => (!mtlRan(inc) || (!mtlRestart(inc) && inc.fixRun.proof === 'unknown') ? '' : mtlFailed(inc) ? 'failed' : !mtlRestart(inc) && inc.fixRun.startKnown === false ? '' : 'started');
const mtlEnd = (inc, now) => (miDone(inc) ? (miMs(inc.resolved_at) ?? miMs(inc.opened_at)) : now);

// a fix that was still offered or waiting when the incident closed never ran
function mtlFixWord(inc) {
    if (mtlRestart(inc)) return miRestartHeld(inc) ? 'startAll.js restarted it, and it kept running' : 'startAll.js restarted it, but it stopped again';
    if (miDone(inc) && inc.fix && (inc.fix.state === 'offer' || inc.fix.state === 'running')) return 'No fix ran';
    return miFixResult(inc, null);
}

// "Mon 14 to Thu 17 Dec"
function mtlRange(from, to, now) {
    const a = new Date(from), b = new Date(to);
    const same = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
    return (same ? MTL_DOW[a.getDay()] + ' ' + a.getDate() : mtlYear(a.getTime(), now)) + ' to ' + mtlYear(b.getTime(), now);
}

// one CPU, Memory or Disk lane: the bands of its incidents at the back, the hourly line over them (it takes no clicks,
// so the bands under it still do), and a note while there is nothing to draw
const mtlResLane = (k) => `<span class="mt-name mt-res-name" data-k="${k}"><b>${maintenanceLanes.NAME[k]}</b><em></em></span>` +
    `<div class="mt-track mt-res" data-k="${k}" role="group"><div class="mt-res-bands"></div>` +
    '<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="mt-res-area" d=""></path><path class="mt-res-line" d=""></path></svg>' +
    '<span class="mt-lane-note" hidden></span></div>';

// the moment under the pointer on a lane
const mtlTimeAt = (el, clientX) => { const r = el.getBoundingClientRect(); return r.width ? mtl.from + ((clientX - r.left) / r.width) * MTL_SPAN : NaN; };
// the live twin can play back a moment of the past 8 days, unless it could not load in this browser
const mtlCanPlay = (t) => typeof mtPlayAt === 'function' && mtTwinCanReplay() && !!maintenanceLanes.playWindow(t, Date.now());
// block: the clicked health block when it had a warning or a failure, so the playback lands on its worst moment
function mtlPlay(t, block) {
    if (!mtl.open || !mtlCanPlay(t)) return;
    mtlHideTip();
    mtPlayAt(t, block);
}

// the hourly readings, asked for again after MTL_RES_EVERY; the lanes repaint when the answer comes
function mtlResLoad() {
    const R = mtl.res, now = Date.now();
    if (R.busy || (R.at && now - R.at < (R.failed ? MTL_RES_RETRY : MTL_RES_EVERY))) return;
    R.busy = true;
    incidentsFetch('/api/admin/maintenance/resources')
        .then((data) => { R.data = data.resources && Array.isArray(data.resources.hours) ? data.resources : null; R.failed = !R.data; })
        .catch(() => { R.failed = true; })
        .finally(() => { R.busy = false; R.at = Date.now(); if (mtl.built && mtl.open) mtlPaint(false); });
}

function mtlBuild() {
    if (mtl.built) return;
    const box = document.getElementById('mt-time');
    if (!box) return;
    box.innerHTML = '<div class="mt-time-top"><div class="mt-time-say"><h3>Timeline</h3><span class="mt-week" id="mt-week" hidden></span><span class="mt-time-sum"></span></div>' +
        '<div class="mt-time-acts"><span class="mt-filter" role="group" aria-label="Show on the timeline">' +
        '<button type="button" data-f="all" class="is-on" aria-pressed="true">All</button>' +
        '<button type="button" data-f="faults" aria-pressed="false">Faults</button>' +
        '<button type="button" data-f="fixes" aria-pressed="false">Fixes</button></span>' +
        '<button type="button" class="mt-time-tog" aria-controls="mt-lanes" aria-expanded="true"><span>Hide timeline</span>' + MTL_CHEV + '</button></div></div>' +
        '<div class="mt-lanes" id="mt-lanes">' +
        '<span></span><div class="mt-caps"><span></span></div>' +
        '<span class="mt-name"><b>Health checks</b></span><div class="mt-track" data-k="health" role="img"></div>' +
        '<span class="mt-name"><b>Incidents</b><em hidden title="The page loads at most ' + MTL_MAX + ' incidents. Older incidents of these 7 days are not drawn on any lane.">newest ' + MTL_MAX + '</em></span><div class="mt-track" data-k="inc"></div>' +
        maintenanceLanes.LANES.map(mtlResLane).join('') +
        '<span></span><div class="mt-axis"></div>' +
        '<div class="mt-over mt-marks"></div></div>';
    const q = (sel) => box.querySelector(sel);
    const E = { box, sum: q('.mt-time-sum'), tog: q('.mt-time-tog'), filter: q('.mt-filter'), lanes: q('.mt-lanes'), cap: q('.mt-caps span'), health: q('[data-k="health"]'), inc: q('[data-k="inc"]'), cut: q('.mt-name em'), axis: q('.mt-axis'), marks: q('.mt-marks') };
    mtl.el = E;
    E.tog.addEventListener('click', () => mtlSet(!mtl.open, true, true));
    // the closed bar opens with a click anywhere on it
    box.addEventListener('click', (event) => { if (!mtl.open && !event.target.closest('button')) mtlSet(true, true, true); });
    E.filter.addEventListener('click', (event) => {
        const b = event.target.closest('button[data-f]');
        if (!b || b.dataset.f === mtl.f) return;
        mtl.f = b.dataset.f;
        E.filter.querySelectorAll('button').forEach((x) => { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        mtlPaint(true);
    });
    E.marks.addEventListener('click', (event) => {
        const m = event.target.closest('[data-mtl]');
        if (m) mtlPress(m, event);
    });
    // the move too: further along the same bar a second one can lie, and the click does something else there
    ['pointerover', 'pointermove'].forEach((type) => E.marks.addEventListener(type, (event) => { const m = event.target.closest('[data-mtl]'); if (m) mtlIncTip(m, event.clientX, mtlReach(event)); }));
    E.marks.addEventListener('pointerout', (event) => { const m = event.target.closest('[data-mtl]'); if (m && !m.contains(event.relatedTarget)) mtlHideTip(); });
    E.marks.addEventListener('focusin', (event) => { const m = event.target.closest('[data-mtl]'); if (m) mtlIncTip(m); });
    E.marks.addEventListener('focusout', mtlHideTip);
    E.health.addEventListener('pointermove', (event) => mtlHealthTip(event.clientX));
    E.health.addEventListener('pointerleave', mtlHideTip);
    E.health.addEventListener('click', (event) => { const t = mtlTimeAt(E.health, event.clientX), b = mtlBlockAt(t); mtlPlay(t, b && (b.s === 'w' || b.s === 'd') ? b : null); });
    E.res = {};
    maintenanceLanes.LANES.forEach((k) => {
        const track = q(`.mt-res[data-k="${k}"]`);
        const L = E.res[k] = { track, now: q(`.mt-res-name[data-k="${k}"] em`), bands: track.querySelector('.mt-res-bands'), area: track.querySelector('.mt-res-area'), line: track.querySelector('.mt-res-line'), note: track.querySelector('.mt-lane-note') };
        track.addEventListener('pointermove', (event) => mtlResTip(k, event.clientX, event.target.closest('.mt-res-band')));
        track.addEventListener('pointerleave', mtlHideTip);
        // a band pressed with the keyboard plays back from the moment its incident opened
        track.addEventListener('click', (event) => {
            const band = event.target.closest('.mt-res-band');
            mtlPlay(band && event.detail === 0 ? Number(band.dataset.at) : mtlTimeAt(track, event.clientX));
        });
        L.bands.addEventListener('focusin', (event) => { const band = event.target.closest('.mt-res-band'); if (band) mtlResTip(k, null, band); });
        L.bands.addEventListener('focusout', mtlHideTip);
    });
    window.addEventListener('scroll', mtlHideTip, { capture: true, passive: true });
    // with no choice saved, a window that becomes short or tall gets its own default
    window.addEventListener('resize', () => { const s = mtlSaved(); if (s !== 'open' && s !== 'shut' && mtlDefault() !== mtl.open) mtlSet(mtlDefault(), false, false); });
    if (window.ResizeObserver) new ResizeObserver(() => { if (mtl.open && !box.classList.contains('is-moving')) mtlMarks(); }).observe(E.lanes);
    mtl.built = true;
    mtlSet(mtlDefault(), false, false);
}

function mtlSet(open, anim, save) {
    if (save) { try { localStorage.setItem(MTL_KEY, open ? 'open' : 'shut'); } catch (err) { /* kept for this visit only */ } }
    if (open === mtl.open && mtl.ready) return;
    mtl.ready = true;
    mtl.open = open;
    clearTimeout(mtl.timer);
    const E = mtl.el, still = !anim || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    mtlHideTip();
    E.box.classList.toggle('is-instant', still);
    if (open && E.lanes.hidden) {
        E.lanes.hidden = false;
        // the lanes start see-through, so they fade in while the bar opens
        if (!still) void E.lanes.offsetWidth;
    }
    E.box.classList.add('is-moving');
    E.box.classList.toggle('is-shut', !open);
    E.tog.setAttribute('aria-expanded', String(open));
    E.tog.firstElementChild.textContent = open ? 'Hide timeline' : 'Show timeline';
    const done = () => {
        E.box.classList.remove('is-moving');
        if (mtl.open) mtlPaint(true); else E.lanes.hidden = true;
    };
    if (still) done(); else mtl.timer = setTimeout(done, 340);
}

// the incidents that overlap the past 7 days, oldest first; one that began earlier is drawn from the left edge
function mtlShown(now, f) {
    const list = Array.isArray(incidentsList) ? incidentsList : [];
    return list.filter((inc) => {
        const a = miMs(inc.opened_at);
        if (a === null || a > now || mtlEnd(inc, now) < mtl.from) return false;
        return f !== 'fixes' || mtlRan(inc);
    }).sort((x, y) => miMs(x.opened_at) - miMs(y.opened_at));
}

// stale: the last overview request brought no answer, so the Health checks lane is the one that was read at readAt
function mtPaintTimeline(o, stale, readAt) {
    mtlBuild();
    if (!mtl.built) return;
    if (o) mtl.o = o;
    mtl.stale = stale === true;
    mtl.readAt = readAt;
    mtPaintAhead(mtl.o);
    mtlPaint(false);
}

function mtlPaint(force) {
    const E = mtl.el, now = Date.now(), o = mtl.o, line = mtlLine(o);
    const list = Array.isArray(incidentsList) ? incidentsList : [];
    const sig = list.map((inc) => JSON.stringify([inc.id, inc.status, inc.opened_at, inc.resolved_at, inc.title, inc.test, inc.fix, inc.fixRun, inc.occurrences, inc.verdict, inc.resolved_by])).join('|');
    if (mtl.open) mtlResLoad();
    const key = [line ? line.from + line.blocks + line.since : o && o.line === null ? 'none' : 'wait', mtl.f, incidentsLoadedAt ? 1 : 0, incidentsError ? 1 : 0, Math.floor(now / 60000), sig, mtl.res.at, mtl.res.failed ? 1 : 0, mtl.stale ? 'read ' + mtl.readAt : ''].join('~');
    if (!force && key === mtl.key) return;
    mtl.key = key;
    mtl.blockMs = line && line.blockMs > 0 ? line.blockMs : 3 * 3600000;
    mtl.from = line ? miMs(line.from) : Math.ceil((now + 1) / mtl.blockMs) * mtl.blockMs - MTL_SPAN;

    // the Health checks lane: one bar per block, nothing where no check was saved
    const since = line && line.since ? miMs(line.since) : null;
    const rec0 = since !== null && since - mtl.from >= mtl.blockMs ? since : mtl.from;
    // a lane from before never looks current: it says when it was read (a lane always came with its time)
    const read = line && mtl.stale ? 'read ' + miAt(new Date(mtl.readAt).toISOString()) : '';
    miSet(E.cap, read ? 'Health checks ' + read : rec0 > mtl.from ? 'Recorded since ' + mtlDay(rec0) : 'Past 7 days, recorded');
    let bars = '', bad = 0, warn = 0;
    if (line) {
        const inset = mtl.blockMs / 30;
        Array.from(line.blocks).forEach((s, i) => {
            const b = mtl.from + i * mtl.blockMs;
            if (!MTL_BLOCK[s] || b >= now) return;
            const l = b + inset, r = Math.min(b + mtl.blockMs, now) - inset;
            if (r <= l) return;
            if (s === 'd') bad++;
            if (s === 'w') warn++;
            bars += `<b${s === 'd' ? ' class="is-bad"' : s === 'w' ? ' class="is-warn"' : ''} style="left:${mtlPct(l)}%;width:${(((r - l) / MTL_SPAN) * 100).toFixed(3)}%"></b>`;
        });
    }
    const healthNote = line ? 'No check recorded yet' : mtl.stale || (o && o.line === null) ? 'Could not be read just now' : 'Loading';
    miSet(E.health, bars || `<span class="mt-lane-note">${healthNote}</span>`);
    const hours = Math.round(mtl.blockMs / 3600000);
    E.health.setAttribute('aria-label', line
        ? `Health checks of the past 7 days in ${hours} hour blocks: ${bad ? bad + (bad === 1 ? ' block' : ' blocks') + ' with a failed check' : 'no failed check'}${warn ? ', ' + warn + ' that needed a look' : ''}${read ? ', ' + read : ''}`
        : 'Health checks of the past 7 days: ' + healthNote);

    // one day name at noon of each day
    let axis = '';
    for (let d = 0; d <= 8; d++) {
        const day = new Date(mtl.from);
        day.setDate(day.getDate() + d);
        day.setHours(12, 0, 0, 0);
        const p = ((day.getTime() - mtl.from) / MTL_SPAN) * 100, today = day.toDateString() === new Date(now).toDateString();
        if (p > 2.5 && p < 97.5) axis += `<span${today ? ' class="is-today"' : ''} style="left:${p.toFixed(3)}%">${today ? 'Today' : MTL_DOW[day.getDay()] + ' ' + day.getDate()}</span>`;
    }
    miSet(E.axis, axis);

    // the list holds the open incidents and those that closed in the past 8 days, MTL_MAX at most, so a full list says
    // from when it is complete
    // a failed load with nothing loaded before must not read as "0 incidents"
    const st = incidentsError && !list.length ? 'error' : !incidentsLoadedAt ? 'wait' : 'ok';
    const all = mtlShown(now, 'all'), open = all.filter((inc) => !miDone(inc)).length;
    const cutAt = st === 'ok' && list.length >= MTL_MAX ? Math.min(...list.map((inc) => mtlEnd(inc, now) ?? Infinity)) : null;
    const cut = cutAt !== null && Number.isFinite(cutAt) && cutAt > mtl.from;
    E.cut.hidden = !cut;
    let sum;
    if (st === 'error') sum = 'Incidents could not be loaded just now';
    else if (st === 'wait') sum = 'Loading incidents';
    else sum = `<span><b>${all.length} ${all.length === 1 ? 'incident' : 'incidents'}</b> ${cut ? 'since ' + mtlDay(cutAt) : 'in the last 7 days'}</span>${open ? `<em>${open} open</em>` : ''}`;
    miSet(E.sum, sum);
    const shown = mtl.f === 'all' ? all : mtlShown(now, mtl.f);
    let incNote = '';
    if (st === 'error') incNote = 'Incidents could not be loaded just now';
    else if (st === 'wait') incNote = 'Loading';
    else if (!shown.length) incNote = mtl.f === 'fixes' ? 'No fix ran in the past 7 days' : 'No incidents in the past 7 days';
    miSet(E.inc, incNote ? `<span class="mt-lane-note">${incNote}</span>` : '');
    mtlResPaint(now, list, cut ? cutAt : null);
    mtlMarks();
}

// the CPU, Memory, GPU and Disk lanes: the hourly average as a line, a gap where no reading was saved, and a band for each
// stretch one of their incidents was open. The name shows the newest average when it is from the last 2 hours.
// cutAt: when the incident list was full, the time before which incidents may be missing, so each lane says so
function mtlResPaint(now, list, cutAt) {
    const R = mtl.res, hours = R.data ? R.data.hours : null;
    maintenanceLanes.LANES.forEach((k) => {
        const L = mtl.el.res[k], name = maintenanceLanes.NAME[k];
        const p = hours ? maintenanceLanes.paths(hours, k, mtl.from, MTL_SPAN, now) : { area: '', line: '' };
        if (L.area.getAttribute('d') !== p.area) L.area.setAttribute('d', p.area);
        if (L.line.getAttribute('d') !== p.line) L.line.setAttribute('d', p.line);
        // hours only holds hours where some part was read, so other readings with no GPU value in any of them mean
        // this PC has no GPU source (the sampler saves NULL then)
        const noGpu = k === 'gpu' && hours && hours.length && !hours.some((h) => h.gpu !== null);
        const note = !hours ? (R.failed ? 'Could not be read just now' : 'Loading')
            : !p.line ? (noGpu ? 'No GPU readings saved on this PC' : 'No readings saved in the past 7 days')
            : cutAt ? 'Incidents before ' + mtlDay(cutAt) + ' not marked' : '';
        L.note.hidden = !note;
        miSet(L.note, note);
        const last = hours ? hours.filter((h) => h[k] !== null && h.t > now - 2 * 3600000).pop() : null;
        miSet(L.now, last ? Math.round(last[k]) + '%' : '');
        L.now.title = last ? 'Average of the newest hour with readings' : '';

        const bands = maintenanceLanes.marks(list, k, mtl.from, now, mtlEnd);
        mtl.bands[k] = bands;
        const html = bands.map((m, i) => {
            const what = (incidentText(miStr(m.inc.title)) || name + ' incident');
            const label = `${name}: ${miNoStop(what)}, from ${miStamp(m.inc.opened_at)}. Open the playback at that time.`;
            return `<button type="button" class="mt-res-band" data-i="${i}" data-id="${Number(m.inc.id)}" data-at="${Math.round(m.a)}" data-s="${miDone(m.inc) ? 'closed' : 'open'}" ` +
                `style="left:${mtlPct(m.a)}%;width:max(${MTL_BAND_MIN}px, ${(((m.b - m.a) / MTL_SPAN) * 100).toFixed(3)}%)" aria-label="${miEsc(label)}"></button>`;
        }).join('');
        const act = document.activeElement, held = act && L.bands.contains(act) ? act.dataset.id : null;
        if (miSet(L.bands, html) && held) {
            const back = L.bands.querySelector(`[data-id="${Number(held)}"]`);
            if (back) back.focus({ preventScroll: true });
        }
        const gaps = hours && p.line ? maintenanceLanes.runs(hours, k).length - 1 : 0;
        L.track.setAttribute('aria-label', `${name} use of the past 7 days, one average an hour` + (note ? ': ' + note : '') +
            (gaps > 0 ? `. ${gaps === 1 ? 'One stretch has' : gaps + ' stretches have'} no readings saved` : '') +
            (bands.length ? `. ${bands.length} ${bands.length === 1 ? 'incident' : 'incidents'} marked` : ''));
    });
}

function mtlResTip(k, clientX, band) {
    const L = mtl.el.res[k], r = L.track.getBoundingClientRect(), now = Date.now(), name = maintenanceLanes.NAME[k];
    if (!r.width) return;
    const m = band ? (mtl.bands[k] || [])[Number(band.dataset.i)] : null;
    const t = clientX === null ? (m ? m.a : NaN) : mtl.from + ((clientX - r.left) / r.width) * MTL_SPAN;
    if (!Number.isFinite(t) || t < mtl.from || t > now) { mtlHideTip(); return; }
    const H = maintenanceLanes.HOUR, b = Math.floor(t / H) * H, e = Math.min(b + H, now), when = maintenanceVerdict.when;
    const h = mtl.res.data ? maintenanceLanes.hourAt(mtl.res.data.hours, t) : null;
    const v = h && h[k] !== null ? h[k] : null, peak = h ? h[k + 'Max'] : null;
    let html = `<b>${miEsc(mtlDay(b) + ', ' + when(b, b) + ' to ' + (e >= now ? 'now' : when(e, e)))}</b>` +
        `<span>${v === null ? name + ': no readings saved in this hour' : `${name} averaged ${Math.round(v)}%` + (peak !== null ? `, peak ${Math.round(peak)}%` : '')}</span>`;
    if (m) html += `<span>${miDone(m.inc) ? '' : 'Open: '}${miEsc(miNoStop(incidentText(miStr(m.inc.title))))}, from ${miEsc(miStamp(m.inc.opened_at))}.</span>`;
    if (mtlCanPlay(t)) html += '<span>Click to see this moment in the playback.</span>';
    const at = band && clientX === null ? band.getBoundingClientRect() : { left: clientX, width: 0, top: r.top, bottom: r.bottom };
    mtlShowTip(at, html);
}

// one mark per incident, all in one row across the middle of the lane. Marks that overlap sit on top of each other,
// and the tip of the top one says how many it covers
function mtlMarks() {
    const E = mtl.el;
    if (!mtl.built || !mtl.open || E.lanes.hidden) return;
    const W = E.marks.clientWidth, laneH = E.inc.offsetHeight;
    if (!W) return;
    const now = Date.now(), put = [];
    (incidentsLoadedAt ? mtlShown(now, mtl.f) : []).forEach((inc) => {
        const a = Math.max(miMs(inc.opened_at), mtl.from), b = Math.max(a, Math.min(mtlEnd(inc, now), now));
        const w = Math.min(W, Math.max(MTL_H, ((b - a) / MTL_SPAN) * W)), x = Math.min(((a - mtl.from) / MTL_SPAN) * W, W - w);
        const more = put.filter((p) => p.x < x + w && x < p.x + p.w).length;
        put.push({ inc, x, w, more });
    });
    const top = Math.round(E.inc.offsetTop - E.marks.offsetTop + Math.max(0, (laneH - MTL_H) / 2));
    const html = put.map(({ inc, x, w, more }) => {
        const fix = mtl.f !== 'faults' ? mtlDot(inc) : '';
        const what = (inc.test ? 'Test: ' : '') + miNoStop(incidentText(miStr(inc.title)));
        const label = 'Incident on ' + miStamp(inc.opened_at) + ': ' + what + '. ' + (miDone(inc) ? '' : 'Still open. ') + miNoStop(mtlFixWord(inc)) + '. Open its file.';
        return `<button type="button" class="mt-inc${fix ? ' has-fix' : ''}" data-mtl="${Number(inc.id)}" data-s="${miDone(inc) ? 'closed' : 'open'}"${fix ? ` data-fix="${fix}"` : ''}${more ? ` data-more="${Number(more)}"` : ''} style="left:${((x / W) * 100).toFixed(3)}%;top:${top}px;width:${((w / W) * 100).toFixed(3)}%" aria-label="${miEsc(label)}"></button>`;
    }).join('');
    if (html === mtl.marks) return;
    // the mark that has the keyboard, and the one the incident file goes back to, survive the repaint
    const act = document.activeElement;
    const held = act && E.marks.contains(act) ? act.dataset.mtl : null;
    const back = mi.fileFrom && E.marks.contains(mi.fileFrom) ? mi.fileFrom.dataset.mtl : null;
    mtl.marks = html;
    E.marks.innerHTML = html;
    const find = (id) => E.marks.querySelector(`[data-mtl="${Number(id)}"]`);
    if (held && find(held)) find(held).focus({ preventScroll: true });
    if (back && find(back)) mi.fileFrom = find(back);
}

function mtlShowTip(rect, html) {
    if (!mtl.tip) {
        mtl.tip = document.createElement('div');
        mtl.tip.className = 'wg-tip mt-tip';
        mtl.tip.setAttribute('aria-hidden', 'true');
        document.body.appendChild(mtl.tip);
    }
    const t = mtl.tip;
    if (mtl.tipHtml !== html) { t.innerHTML = html; mtl.tipHtml = html; }
    const tw = t.offsetWidth, th = t.offsetHeight;
    const x = mtClamp(rect.left + rect.width / 2 - tw / 2, 8, window.innerWidth - tw - 8);
    let y = rect.top - th - 9;
    if (y < 8) y = rect.bottom + 9;
    t.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    void t.offsetWidth;
    t.classList.add('is-on');
}

function mtlHideTip() {
    if (mtl.tip) mtl.tip.classList.remove('is-on');
}

// a finger covers more than the point that it reports, a mouse does not
const mtlReach = (event) => (event.pointerType === 'mouse' ? 0 : MTL_FINGER);

// the marks under a pointer at x, reach px to each side, the pressed one first. A long bar counts only at x itself: beside it there is
// room enough to press it alone. A press on the free edge of one bar that hits another bar means the other one
function mtlNear(m, x, reach) {
    const hit = (mark) => { const r = mark.getBoundingClientRect(), more = r.width > 4 * MTL_FINGER ? 0 : reach; return r.left <= x + more && r.right >= x - more; };
    const others = [...mtl.el.marks.querySelectorAll('[data-mtl]')].reverse().filter((mark) => mark !== m && hit(mark));
    return hit(m) || !others.length ? [m, ...others] : others;
}

// the keyboard is on one mark and opens that one; a finger can lie on several
function mtlPress(m, event) {
    mtlHideTip();
    const near = event.detail === 0 ? [m] : mtlNear(m, event.clientX, mtlReach(event));
    if (near.length > 1) mtlPick(near[0], near);
    else miOpenFile(near[0].dataset.mtl);
}

// the menu closes and the keyboard goes to the bar of the first of these incidents that is still drawn
function mtlUnpick(ids) {
    mtl.pick.hidePopover();
    const mark = ids.map((id) => mtl.el.marks.querySelector(`[data-mtl="${Number(id)}"]`)).find(Boolean);
    if (mark) mark.focus({ preventScroll: true });
}

// several incidents under one press: a small menu names each of them, so every one can be opened
function mtlPick(m, near) {
    const list = near.map((mark) => miIncident(mark.dataset.mtl)).filter(Boolean).sort((a, b) => miMs(b.opened_at) - miMs(a.opened_at));
    if (list.length < 2) return miOpenFile(m.dataset.mtl); // the list is newer than the bars: nothing to choose between
    let menu = mtl.pick;
    if (!menu) {
        menu = mtl.pick = document.createElement('div');
        menu.className = 'ui-menu mt-pick';
        menu.popover = 'auto'; // the browser closes it on Escape and on a press beside it
        menu.setAttribute('role', 'group');
        document.body.appendChild(menu);
        menu.addEventListener('click', (event) => {
            const b = event.target.closest('button[data-pick]');
            if (!b) return;
            // the file gives the keyboard back to the mark when it closes
            mtlUnpick([b.dataset.pick]);
            mtlHideTip();
            miOpenFile(b.dataset.pick);
        });
        // The browser would give the keyboard back to the bar that was pressed, but the bars can be drawn again while the menu is open.
        // Tab past its last line and back past its first one close it too, so it never stays open behind the keyboard
        menu.addEventListener('keydown', (event) => {
            const lines = menu.querySelectorAll('button'), leaves = event.key === 'Tab' && event.target === lines[event.shiftKey ? 0 : lines.length - 1];
            if (event.key !== 'Escape' && !leaves) return;
            if (event.key === 'Escape' || event.shiftKey) event.preventDefault();
            mtlUnpick(mtl.picked);
        });
    }
    mtl.picked = [m.dataset.mtl, ...near.map((mark) => mark.dataset.mtl)];
    const head = `${list.length} incidents at this place`;
    menu.setAttribute('aria-label', head);
    menu.innerHTML = `<p aria-hidden="true">${head}</p>` + list.map((inc) => `<button type="button" data-pick="${Number(inc.id)}"><b>${miEsc(miStamp(inc.opened_at))}, ${miDone(inc) ? 'closed' : 'open'}</b>` +
        `${inc.test ? 'Test: ' : ''}${miEsc(miNoStop(incidentText(miStr(inc.title))))}</button>`).join('');
    menu.showPopover();
    const at = m.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = `${Math.round(mtClamp(at.left + at.width / 2 - w / 2, 8, Math.max(8, window.innerWidth - w - 8)))}px`;
    menu.style.top = `${Math.round(at.bottom + 8 + h <= window.innerHeight - 8 ? at.bottom + 8 : Math.max(8, at.top - 8 - h))}px`;
    menu.querySelector('button').focus({ preventScroll: true });
}

// x: where the pointer is, reach: how far it reaches; without them the keyboard is on the mark
function mtlIncTip(over, x, reach = 0) {
    const near = x === undefined ? [over] : mtlNear(over, x, reach), m = near[0], inc = miIncident(m.dataset.mtl);
    if (!inc) return;
    const seen = Number(inc.occurrences) || 1, more = Number(m.dataset.more) || 0;
    // the title of a restart already says how it ended, so the tip says how long the admin server was gone instead
    const gap = mtlRestart(inc) ? miRestartGap(inc) : '';
    const how = mtlRestart(inc) ? (gap ? 'Gone for ' + gap : '') : miNoStop(miEnding(inc)[1]);
    mtlShowTip(m.getBoundingClientRect(), `<b>${miEsc(miStamp(inc.opened_at))}${seen > 1 ? ', seen ' + miTimes(seen) : ''}</b>` +
        `<span>${inc.test ? 'Test: ' : ''}${miEsc(miNoStop(incidentText(miStr(inc.title))))}.${how ? ' ' + miEsc(how) + '.' : ''}</span>` +
        `<span>${miEsc(miNoStop(mtlFixWord(inc)))}.</span>` +
        (more ? `<span>${more === 1 ? '1 more incident from about this time is' : more + ' more incidents from about this time are'} under this mark.</span>` : '') +
        `<span>${near.length > 1 ? 'Click to choose which one to open.' : 'Click to open its file.'}</span>`);
}

// the health block at t: its start, its end (now at the latest) and its letter (o, w, d or '' for no check), or null
function mtlBlockAt(t) {
    const now = Date.now(), line = mtlLine(mtl.o);
    if (!Number.isFinite(t) || t < mtl.from || t > now) return null;
    const i = Math.floor((t - mtl.from) / mtl.blockMs), from = mtl.from + i * mtl.blockMs;
    return { from, to: Math.min(from + mtl.blockMs, now), s: line ? line.blocks.charAt(i) : '' };
}

function mtlHealthTip(clientX) {
    const r = mtl.el.health.getBoundingClientRect(), now = Date.now();
    if (!r.width) return;
    const t = mtl.from + ((clientX - r.left) / r.width) * MTL_SPAN, k = mtlBlockAt(t);
    if (!k) { mtlHideTip(); return; }
    const b = k.from, e = k.to, s = k.s, when = maintenanceVerdict.when;
    // a block with a warning or a failure opens the playback at its worst moment, a calm one at the clicked moment
    const go = s === 'w' || s === 'd' ? 'Click to see its worst moment in the playback.' : 'Click to see this moment in the playback.';
    mtlShowTip({ left: clientX, width: 0, top: r.top, bottom: r.bottom },
        `<b>${miEsc(mtlDay(b) + ', ' + when(b, b) + ' to ' + (e >= now ? 'now' : when(e, e)))}</b><span>${MTL_BLOCK[s] || 'No check recorded'}</span>` +
        (mtlCanPlay(t) ? '<span>' + go + '</span>' : ''));
}

// ---- the forecasts ----

function mtPaintAhead(o) {
    const box = document.getElementById('mt-ahead');
    if (!box || !o || o.disk === undefined) return;
    if (!box.dataset.wired) {
        box.dataset.wired = '1';
        box.addEventListener('click', mtlOutToggle);
    }
    mtlWinLoad(false);
    mtlRoomLoad();
    miSet(box, '<div class="mt-feed-top"><h3>Forecasts</h3></div>' + mtlDisk(o.disk) + mtlOutlook(o.outlook, !!o.disk && o.disk.state === 'filling', o));
    box.hidden = false;
}

// the dates of a forecast come from the server and stay the same until new readings come. This says from when an old one is
const mtlOldDisk = (at, failed) => `Last estimate from ${mtlDay(Date.parse(at))}, newer readings ${failed ? 'could not be read' : 'are not available'}.`;

// a button that opens the part under it. mtlOpenRows remembers it, so a poll that paints the card again keeps it open
const mtlMore = (k, show, hide) => `<button type="button" class="ui-link" data-act="outlook-${k}" aria-expanded="${mtlOpenRows.has(k)}" aria-controls="mt-out-${k}">${mtlOpenRows.has(k) ? hide : show}</button>`;
const mtlPart = (k, html) => `<div class="mt-fc-more" id="mt-out-${k}"${mtlOpenRows.has(k) ? '' : ' hidden'}>${html}</div>`;

// What the full date does not show by itself: that the disk fills faster than before, what came today, and what is no part of
// the growth (hardware/diskTrend.js): one jump, up to three clean ups, big files that came and went. One sentence each, as
// text without HTML. More than one jump is growth, so these are named: staff know whether they were installs
const MTL_FRESH_DAYS = 6; // a jump or a clean up this close to the newest reading can still turn out to be something else
function mtlDiskNews(d) {
    const list = (key) => (Array.isArray(d[key]) ? d[key] : []), out = [], left = list('leftOut'), f = d.faster, on = (iso) => mtlDay(Date.parse(iso)), size = (gb) => (Math.abs(gb) < 1 ? mtlGb(Math.abs(gb)) : Math.round(Math.abs(gb)) + ' GB');
    if (f) out.push(`It fills faster now: ${mtlGb(f.gbPerDay)} a day in the last ${mtlDays(f.days)}, ${f.before > 0 ? mtlGb(f.before) + ' a day' : 'no growth'} before that.`);
    if (d.lately && !d.lately.told && d.lately.days === null && d.left.kind !== 'rise') out.push(`About ${size(d.lately.gb)} came in the newest 24 hours of readings. That is not counted yet.`);
    const jumps = list('jumps').slice(-3);
    if (jumps.length) out.push(`Big jumps are counted as growth here: ${jumps.map((e) => `${size(e.gb)} on ${on(e.at)}`).join(', ')}. If these were installs that are done, the disk fills more slowly than this.`);
    for (const e of list('files')) out.push(`About ${size(e.gb)} came on ${on(e.at)} and were gone again on ${on(e.goneAt)}. That is not counted.`);
    for (const e of left) {
        const since = (Date.parse(d.measuredAt) - Date.parse(e.at)) / 86400000, n = Math.max(1, Math.floor(since)), gb = `About ${size(e.gb)}`;
        out.push(e.gb > 0 ? `${gb} came at once on ${on(e.at)}. That one jump is not counted as growth${since < MTL_FRESH_DAYS ? ', and it is too early to tell whether more will follow' : ''}.`
            : `${gb} were freed on ${on(e.at)}. That is not counted${since < MTL_FRESH_DAYS ? `, and with ${mtlDays(n)} of readings since then the date can still move` : ''}.`);
    }
    if (d.cleanUps > 3) out.push(`Space was freed ${d.cleanUps} times in the last ${mtlDays(Math.round(d.spanDays))}, so the growth is the average with that included.`);
    return out;
}

// whether an incident about a rise of the disk is open. The card then never says "not expected to fill" or just "not growing"
const mtlDiskWatched = () => typeof incidentsList !== 'undefined' && Array.isArray(incidentsList) && incidentsList.some((i) => i.fingerprint === 'drift:rising:disk' && incidentIsOpen(i));

const mtlUp = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// The disk at first sight: how much is free, when it may be full, the range of that, and from when an old estimate is.
// What it rests on is behind "Show details", and how it is worked out behind one more click. The time until the disk is full
// (left) comes in words from the server (backend maintenance/predict.js), the same ones on every page
function mtlDisk(disk, watched = mtlDiskWatched()) {
    // an estimate without its words is no estimate
    const d = disk && MTL_STATES.includes(disk.state) && (disk.state === 'learning' || disk.left) ? disk : null, left = d && d.left;
    const num = (k) => mtlNum(d[k]), free = d ? num('freeGb') : null, used = d ? num('usedGb') : null, total = d ? num('totalGb') : null;
    const old = !!d && d.stale === true && !!d.measuredAt;
    // tone: warn when the disk may be full soon. facts: [name, value] of the details, more: a button beside the range
    const part = (say, sub, { tone = 'ok', facts = null, act = '', news = [] } = {}) => {
        const share = free !== null && used !== null && total ? Math.round((used / total) * 100) : null;
        return `<div class="mt-fc-disk" data-k="disk" data-s="${tone}">` +
            (share === null ? '' : `<p class="mt-fc-big"><b>${mtlGb(free)}</b> ${old ? 'was free on ' + mtlDay(Date.parse(d.measuredAt)) : 'free on the disk'}</p><div class="mt-fc-bar" role="img" aria-label="${share} % of the disk is used"><i style="width:${share}%"></i></div>`) +
            `<p class="mt-fc-say">${say}</p>` + (old ? `<p class="mt-fc-old">${mtlOldDisk(d.measuredAt, d.refreshFailed)}</p>` : '') +
            (sub || facts ? `<p class="mt-fc-sub">${sub ? `<span>${sub}</span>` : ''}${facts ? mtlMore('disk', 'Show details', 'Hide details') : ''}</p>` : '') + news.map((text) => `<p class="mt-why">${text}</p>`).join('') + act +
            (facts ? mtlPart('disk', '<dl class="mt-fc-facts">' + facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('') + '</dl>' +
                '<p class="mt-why">Actual use can change. This estimate has not been checked against what the disk did later.</p>' + mtlMore('how', 'How is this worked out?', 'Hide how it is worked out') +
                mtlPart('how', '<p class="mt-why">The page takes the middle reading of each day and looks at the step from one day to the next. The average step is the growth, once over all days and once over the last 7. The faster one counts, so a disk that starts to fill faster is seen within days.</p><p class="mt-why">One single jump (an install), up to three clean ups and a big file that came and was gone again within 10 days are left out. The range is a rough spread, worked out from how much the daily steps differ. It is not a probability. A new change of speed is not in it.</p>')) : '') + '</div>';
    };
    if (!d) return part('The disk forecast is not available.', 'The disk readings could not be read just now. The page asks again in a moment.');
    if (d.state === 'learning') {
        const need = num('readyDays') || 6, have = mtClamp(Math.floor(num('recorded') || 0), 0, need), more = Math.max(1, need - have);
        return part(`The disk forecast needs ${more} more ${more === 1 ? 'day' : 'days'} of readings.`, `${have} of ${need} days recorded so far. Until then the &quot;Disk filling up&quot; detector still warns when the disk is 90% full.`);
    }
    const span = num('spanDays') === null ? '' : mtlDays(Math.max(1, Math.round(num('spanDays')))), from = Date.parse(d.earliestAt), to = Date.parse(d.latestAt);
    // something fills the disk at this moment, sooner than the whole days say: they cannot know it yet
    if (left.kind === 'now' || left.kind === 'before') {
        const now = left.kind === 'now', came = `${mtlGb(d.lately.gbNow)} came in the ${now ? 'newest ' + d.lately.hours + ' hours of readings' : d.lately.hours + ' hours before it'}. At that speed the disk is full in <b>${left.text}</b>.`;
        return part(now ? 'The disk is filling up right now.' : 'The disk was filling up before the break in the readings.', came + (now ? '' : ' The next hours of readings show whether it goes on.'),
            { tone: 'warn', news: d.faster ? mtlDiskNews(d).slice(0, 1) : [], act: '<p class="mt-fc-act"><span>A big copy or an install stops by itself. If nobody is doing one, find out what writes to this disk.</span></p>' });
    }
    const full = used !== null && total && used / total >= 0.9 ? Math.floor((used / total) * 100) : 0;
    if (d.state === 'steady' && left.kind === 'none') {
        const net = num('netGb'), over = !span ? '.' : old ? ` over the ${span} before that.` : ` over the last ${span}.`;
        const events = Array.isArray(d.leftOut) ? d.leftOut : [], jump = events.some((e) => e.gb > 0);
        const flat = (it) => (watched ? `Apart from the rise in the open incident, ${it} is not growing.` : `${it[0].toUpperCase() + it.slice(1)} is not growing${jump ? ', apart from one jump' : ''}.`);
        const apart = [jump && 'the jump', events.some((e) => e.gb < 0) && 'the clean up'].filter(Boolean).join(' and ');
        return part(full ? `The disk is ${full} % full. ${flat('it')}` : flat('the disk'), net === null ? '' : (net < 0 ? 'Used space went down by ' + mtlGb(-net) : net > 0 ? 'Used space went up by only ' + mtlGb(net) : 'Used space stayed the same') + (apart ? over.replace(/\.$/, `, apart from ${apart}.`) : over), { tone: full || watched ? 'warn' : 'ok', news: mtlDiskNews(d) });
    }
    // the range comes from how much the daily steps differ. No latest day: the slowest likely growth is none
    const facts = [['Used', used !== null && total ? `${mtlGb(used)} of ${mtlGb(total)}` : ''], ['Daily growth', num('gbPerDay') === null ? '' : mtlGb(num('gbPerDay')) + (num('rateDays') !== null && num('rateDays') < Math.round(num('spanDays')) ? ` (last ${mtlDays(num('rateDays'))})` : '')],
        ['Readings used', !span ? '' : old ? `${span} up to ${mtlDay(Date.parse(d.measuredAt))}` : 'the last ' + span], ['Time left', left.byDays || left.text], ['Rough range', left.range]].filter(([, value]) => value);
    // what helps: the archive, unless it is known that it would free nothing now. When only its settings are in the way, the page of these settings helps
    const frees = mtlRoomFrees();
    const next = !mtlIsSysAdmin() ? 'Tell a System Admin, so that space can be freed in time.' : frees === false ? 'An archive now would free nothing. Ask IT to free space on the server PC.'
        : (frees === 'settings' ? '<span>With the current Archive settings an archive would free nothing.</span>' : '') + '<button type="button" class="ui-btn ui-btn-secondary" data-act="outlook-archive">Review archive options</button>';
    const news = mtlDiskNews(d), warn = { tone: 'warn', facts, news, act: typeof withItSupport === 'function' ? withItSupport(`<p class="mt-fc-act">${next}</p>`) : `<p class="mt-fc-act">${next}</p>` };
    const day = (at) => mtlYear(at, Date.parse(d.measuredAt)), was = `It was estimated to be full around <b>${day(Date.parse(d.fullAt))}</b>`;
    if (left.kind === 'over') return part('The estimated full date has passed.', was + '.', warn);
    // the speed of the newest 24 hours, while an incident about that rise is open
    if (left.kind === 'rise') return part(`The disk may be full in ${left.text}.`, `${mtlGb(num('newestGb'))} came in the newest 24 hours of readings, and this is that speed. By whole days it is ${left.byDays}.`, warn);
    // an old estimate whose date is over while its range is not: nobody knows yet, so no "less than a day"
    if (left.kind === 'due') return part('The disk may be full by now.', was + (Number.isFinite(to) ? ', at the latest ' + day(to) : '') + '.', warn);
    if (d.state === 'filling' || watched) {
        const sub = !left.range ? (Number.isFinite(from) ? `Around <b>${day(from)}</b>.` : '') : left.range.startsWith('not') ? `<b>${mtlUp(left.range)}</b>, ${day(from)}. The growth is too uneven to give a latest day.`
            : `Rough range <b>${left.range}</b>, ${mtlRange(from, to, Date.parse(d.measuredAt))}.`;
        return part(`The disk may be full in ${left.text}.`, sub, watched && d.state === 'far' ? { ...warn, news: ['An incident about the rise of disk use is open.', ...news] } : warn);
    }
    return part(`Not expected to fill within ${mtlDays(num('aheadDays') || 14)}.`, `<b>${mtlUp(left.text)}</b> left${left.range ? ` (${left.range})` : ''}.`, { facts, news });
}

// ---- the sign off time, sign offs at this hour and answer time outlook (backend/features/maintenance/outlook.js) ----

// "4 am on Fri 25 Dec"
const mtlAtHour = (at) => { const h = new Date(at).getHours(); return `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'} on ${mtlDay(Date.parse(at))}`; };
const mtlMs = (v) => (v >= 1000 ? (Math.round(v / 100) / 10) + ' s' : Math.round(v) + ' ms');
// the same time in plain words: "0.8 seconds"
const mtlSec = (v) => (v < 95 ? Math.round(v) + ' ms' : (Math.round(v / 100) / 10) + (Math.round(v / 100) === 10 ? ' second' : ' seconds'));
const mtlCount = (n, one, many) => n + ' ' + (n === 1 ? one : many);

// "9 to 10 pm", "11 am to 12 pm"
function mtlHour(h) {
    const b = (h + 1) % 24, f = (x) => x % 12 || 12, half = (x) => (x < 12 ? 'am' : 'pm');
    return half(h) === half(b) ? `${f(h)} to ${f(b)} ${half(b)}` : `${f(h)} ${half(h)} to ${f(b)} ${half(b)}`;
}

// rows the admin opened stay open when a poll paints the card again
const mtlOpenRows = new Set();

const mtlOutRow = (r) => {
    const open = mtlOpenRows.has(r.k);
    return `<div class="mt-out-row" data-k="${r.k}"><button type="button" class="mt-out-tog" data-act="outlook-${r.k}" aria-expanded="${open}" aria-controls="mt-out-${r.k}">` +
        `<strong>${r.name}</strong><span class="mt-out-val${r.warn ? ' is-warn' : ''}">${r.value}</span>${MTL_CHEV}</button>` +
        `<div class="mt-out-more" id="mt-out-${r.k}"${open ? '' : ' hidden'}>${r.more}</div></div>`;
};

// Nothing while the outlook could not be read (null) or the server has none (undefined), so no made-up number shows. A row
// stands in view when it asks for attention, tells the sign off time or when the server PC can be worked on, or says what an
// archive frees while the disk fills up. The others are behind one row that says how many they are, and a single one simply
// stands there. A click on a row shows its reasons
function mtlOutlook(a, soon, o) {
    const got = !!a && typeof a === 'object';
    const rows = [got && mtlSignoff(a.signoff, mtlUnsaved(o)), got && mtlVisitors(a.visitors), got && mtlService(a.service), mtlWindow(), mtlRoom()].filter(Boolean);
    const first = rows.filter((r) => r.warn || r.front || (r.k === 'signoff' && !r.wait) || (r.k === 'room' && soon));
    const rest = rows.filter((r) => !first.includes(r)), wait = rest.filter((r) => r.wait).length;
    if (rest.length < 2) return [...first, ...rest].map(mtlOutRow).join('');
    const all = wait === rest.length, name = rest.length + (all ? ' forecasts are still collecting data' : ' more forecasts');
    return first.map(mtlOutRow).join('') + mtlOutRow({ k: 'rest', name, value: all || !wait ? '' : wait + ' still collecting data', more: rest.map(mtlOutRow).join('') });
}

// The disk forecast for the band, only while it says that the disk may be full soon: { text, sub }, or null. The same time and
// range as on the card under the map, never without what it rests on, and never from an old estimate. The card says more about
// both, and it turns amber earlier, with the earliest day of the range
const MTL_SOON_DAYS = 14;
function mtlDiskSoon(disk) {
    const left = disk && disk.left, days = left && left.kind === 'days', num = (k) => mtlNum(disk[k]);
    if (!left || disk.stale === true || !['now', 'before', 'rise', 'days'].includes(left.kind)) return null;
    if (days ? num('days') === null || num('daysLow') === null || num('days') > MTL_SOON_DAYS : left.unit === 'days' && left.n > MTL_SOON_DAYS) return null;
    return {
        text: 'the disk may be full in ' + left.text,
        sub: !days ? mtlUp(left.basis) + '.' : !left.range ? 'Around ' + mtlDay(Date.parse(disk.earliestAt)) + '.' : left.range.startsWith('not') ? mtlUp(left.range) + '. The growth is too uneven to give a latest day.' : 'Rough range ' + left.range + '.'
    };
}

// from the button of the band: the disk forecast with its details open, in view and with the keyboard on it
function mtlShowDisk() {
    mtlOpenRows.add('disk');
    mtPaintAhead(mtl.o);
    const btn = document.querySelector('#mt-ahead [data-act="outlook-disk"]');
    if (!btn) return;
    btn.focus({ preventScroll: true });
    btn.closest('#mt-ahead').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function mtlOutToggle(event) {
    const act = event.target.closest('[data-act^="win-"]');
    if (act) { mtlWinAct(act); return; }
    const tog = event.target.closest('[data-act^="outlook-"]');
    if (!tog) return;
    const k = tog.dataset.act.slice('outlook-'.length);
    if (k === 'archive') { showPage('visitor-archive'); return; }
    if (mtlOpenRows.has(k)) mtlOpenRows.delete(k);
    else mtlOpenRows.add(k);
    mtPaintAhead(mtl.o);
}

// how many sign offs were usually recorded in this hour. Only what was saved: a quiet hour and a stopped kiosk both
// save nothing, so it is never worded as visitors a stop would turn away. Only past days when the kiosk was meant to be
// open in this hour and the health checks watched it with the kiosk up count; 'unwatched' means too few such days, so
// no count is shown. 'closed': the kiosk is closed to visitors right now, so no sign offs are expected. When the hour of
// a number is over and the new one could not be read yet, the row names the hour instead of "this hour".
function mtlVisitors(v, painted = Date.now()) {
    const hour = mtClamp(Math.floor(mtlNum(v && v.hour) || 0), 0, 23);
    const old = !!v && ['ready', 'unwatched'].includes(v.state) && (v.old === true || painted - Date.parse(v.hourAt) >= 3600000);
    const row = (value, more, wait = false) => ({ k: 'visitors', wait, name: old ? `Sign offs, ${mtlHour(hour)}` : 'Sign offs at this hour', value,
        more: (old ? `<p class="mt-why">This is for ${mtlHour(hour)}. The hour now has no number yet.</p>` : '') + more });
    if (v && v.state === 'closed') {
        const by = v.byAdmin ? 'an admin closed it' : 'the Operating Hours keep it closed';
        return row('closed now', `<p class="mt-why">The kiosk is closed now (${by}), so no sign offs are expected at this hour.</p>`);
    }
    const span = mtlNum(v && v.spanDays) || 8;
    if (!v || !['ready', 'unwatched'].includes(v.state)) {
        const days = mtlNum(v && v.days) || 0, n = mtlNum(v && v.n) || 0;
        return row('not ready yet', `<p class="mt-why">Known after ${mtlNum(v && v.need) || 30} sign offs on at least ${mtlNum(v && v.needDays) || 5} of the past ${span} days. ${mtlCount(days, 'day', 'days')} and ${mtlCount(n, 'sign off', 'sign offs')} so far.</p>`, true);
    }
    const usual = mtlNum(v.usual) || 0, low = mtlNum(v.low) || 0, high = mtlNum(v.high) || 0;
    const seen = mtlNum(v.watchedDays) || 0;
    const why = `A closed hour, an hour with no saved opening state (kept ${span} days), no health checks or the kiosk down is left out, because nothing saved then does not mean nobody came.`;
    if (v.state === 'unwatched') {
        return row('too few days', `<p class="mt-why">Only past hours when the kiosk was meant to be open and the health checks watched it with the kiosk up count. ${mtlHour(hour)} had that on only ${seen} of the past ${span} days, and ${mtlNum(v.needDays) || 5} are needed. ${why}</p>`, true);
    }
    const range = low !== high ? ` (${low} to ${high})` : '';
    const now = usual ? `About ${mtlCount(usual, 'sign off was', 'sign offs were')} recorded from ${mtlHour(hour)} on past days the kiosk was open then${range}.`
        : `Usually no sign off was recorded from ${mtlHour(hour)} on past days the kiosk was open then${range}.`;
    const top = mtlNum(v.busiestHour);
    const busy = top !== null && top !== hour && mtlNum(v.busiestUsual) ? ` Busiest: ${mtlHour(top)}.` : '';
    return row(usual ? `about ${usual}` : 'none usually', `<p class="mt-why">${now}${seen ? ` Counted on ${seen} of the past ${span} days.` : ''}${busy} ${why}</p>`);
}

// { n, unknown, since, what } of the newest sign offs without a save, while the band warns about them, or null. The answer is the one of the
// band (maintenanceVerdict.signOffs), so this row never says more than the top of the page
function mtlUnsaved(o) {
    const saves = o && maintenanceVerdict.signOffs(o, Date.now()).warns ? o.readiness.saves : null;
    return saves && { n: saves.n, unknown: saves.unknown, since: saves.first, what: maintenanceVerdict.whatOf(saves) };
}

function mtlSignoff(s, un = null) {
    // the sign offs without a time to save are no part of any number here, so the row says how many there were
    const out = mtlNum(s && s.leftOut) || 0;
    const without = out ? `<p class="mt-why">${mtlCount(out, 'more sign off has', 'more sign offs have')} no time here, because ${out === 1 ? 'it was' : 'they were'} not saved or nobody saw the end.</p>` : '';
    // the newest ones in a row without a save: no time of an earlier sign off says that all is well, so this comes first
    const open = un ? un.unknown || 0 : 0;
    const row = (name, value, more, on = {}) => (un
        ? { k: 'signoff', name: open ? 'No save on record' : 'Sign offs not saved', value: open ? `newest ${un.n} ${un.what}` : `the newest ${un.n}${un.what === 'visitors' ? ' visitors' : ''}`, warn: true, more: `<p class="mt-why">Since ${maintenanceVerdict.when(Date.parse(un.since), Date.now())} no sign off has a save on record.${open ? ` Nobody saw how ${open === 1 ? 'one' : open === un.n ? 'any' : open} of them ended, so ${open === 1 ? 'it' : 'these'} may be saved after all.` : ''} What follows is about the ones that were saved.</p>${on.wait ? '' : `<p class="mt-why">${name}: ${value}.</p>`}${more}` }
        : { k: 'signoff', name, value, more: more + without, ...on });
    if (!s || !['learning', 'untested', 'steady', 'changed', 'tail', 'rising'].includes(s.state)) return null;
    if (s.state === 'learning') {
        const n = mtlNum(s.n) || 0, need = mtlNum(s.need) || 20, days = mtlNum(s.days) || 0, needDays = mtlNum(s.needDays) || 3;
        const more = Math.max(0, need - n), moreDays = Math.max(0, needDays - days);
        const ask = more && moreDays ? `<b>${more} more sign offs</b> over at least ${mtlCount(moreDays, 'more day', 'more days')}`
            : more ? `<b>${more} more ${more === 1 ? 'sign off' : 'sign offs'}</b>` : `sign offs on <b>${mtlCount(moreDays, 'more day', 'more days')}</b>`;
        const have = more ? `${n} of ${need} saved so far.` : `${n} saved so far, on ${mtlCount(days, 'day', 'days')}.`;
        return row('Sign off time', 'not ready yet', `<p class="mt-why">The forecast needs ${ask}. ${have}</p>`, { wait: true });
    }
    const n = mtlNum(s.n) || 0;
    // of a busy day only some count in what is usual, so one load test does not decide it
    const counted = mtlNum(s.counted) || n, share = counted < n ? ` (at most ${mtlNum(s.dayShare) || 10} of each day)` : '';
    const took = `half of ${counted} recent sign offs${share} took under ${mtlMs(mtlNum(s.median) || 0)}, 9 in 10 under ${mtlMs(mtlNum(s.p90) || 0)}`;
    // the usual time is known, but nobody looked for a rise yet, so it is not called steady
    if (s.state === 'untested') {
        const have = mtlNum(s.trendDays) || 0, need = mtlNum(s.needTrendDays) || 10;
        return row('Sign off time', 'about ' + mtlSec(mtlNum(s.median) || 0), `<p class="mt-why">Why: ${took}. Too few days to see a trend (${have} of ${need}). A day counts with at least ${mtlNum(s.dayMin) || 3} sign offs.</p>`);
    }
    // how many of the sign offs since that day were the slow ones, and the middle time of these
    const slowest = (t) => `${mtlNum(t.count) || 0} of ${mtlCount(mtlNum(t.newN) || 0, 'sign off', 'sign offs')} ${(mtlNum(t.newDays) || 1) > 1 ? 'since' : 'on'} ${mtlDay(Date.parse(t.since))} took much longer, about ${mtlMs(mtlNum(t.newTime) || 0)}`;
    // one step up or down some days ago is no rise a day: both times, and one day alone does not count as lasting
    if (s.state === 'changed') {
        const lately = mtlNum(s.newTime) || 0, days = mtlNum(s.newDays) || 1, on = mtlDay(Date.parse(s.since)), slower = s.slower === true;
        return row(slower ? 'Sign offs take longer now' : 'Sign offs are faster now', 'about ' + mtlSec(lately), `<p class="mt-why">Why: half of ${mtlCount(mtlNum(s.newN) || 0, 'sign off', 'sign offs')} ${days > 1 ? 'since' : 'on'} ${on} took ${mtlMs(lately)} or more. Before that the middle time was ${mtlMs(mtlNum(s.oldTime) || 0)}.${s.tail ? ` The slow ones began earlier: ${slowest(s.tail)}.` : days > 1 ? '' : ' One day does not show whether it stays that way.'}</p>`, { warn: slower && (days > 1 || !!s.tail) });
    }
    // the usual sign off is as quick as before, and the slowest ones are not
    if (s.state === 'tail') {
        const days = mtlNum(s.newDays) || 1, lately = mtlNum(s.newTime) || 0;
        return row('Some sign offs are slow now', 'about ' + mtlSec(lately), `<p class="mt-why">Why: ${slowest(s)}. Before that 9 in 10 took under ${mtlMs(mtlNum(s.oldTime) || 0)}.${days > 1 ? '' : ' One day does not show whether it stays that way.'}</p>`, { warn: days > 1 });
    }
    if (s.state === 'steady') {
        return row('Sign off time is steady', 'about ' + mtlSec(mtlNum(s.median) || 0), `<p class="mt-why">Why: ${took}, and no rise is clear.</p>`);
    }
    const per = mtlNum(s.msPerDay) || 0, low = mtlNum(s.lowPerDay) || 0, high = mtlNum(s.highPerDay) || 0;
    return row('Sign off gets slower', `by ${mtlMs(per)} a day`, `<p class="mt-why">With the day to day ups and downs seen so far: ${mtlMs(low)} to ${mtlMs(high)} a day (a rough spread, not a probability). In ${mtlDays(mtlNum(s.aheadDays) || 14)}: about ${mtlMs(mtlNum(s.inAhead) || 0)}.</p>` +
        `<p class="mt-why">Why: on ${mtlNum(s.tried) || 0} past days a line through the daily times guessed better than the usual time and than the day before (off by ${mtlMs(mtlNum(s.lineMiss) || 0)} against ${mtlMs(mtlNum(s.flatMiss) || 0)}).</p>`, { warn: true });
}

function mtlService(s) {
    if (!s || !s.checks) return null;
    const row = (value, more, on = {}) => ({ k: 'service', name: 'Response time', value, more, ...on });
    const days = mtlNum(s.days) || 7, need = mtlNum(s.needHours) || 48;
    const one = (name, c) => (c && mtlNum(c.low) !== null && mtlNum(c.high) !== null ? `${name} ${mtlMs(c.low)} to ${mtlMs(c.high)}` : null);
    if (s.state !== 'ready') {
        const have = Math.min(...['database', 'kiosk'].map((k) => mtlNum(s.checks[k] && s.checks[k].hours) || 0));
        return row('not ready yet', `<p class="mt-why">The usual range needs ${need} hours of checks in the past ${mtlDays(days)}. ${have} so far.</p>`, { wait: true });
    }
    const named = [['Database', s.checks.database], ['Kiosk server', s.checks.kiosk]].filter(([name, c]) => one(name, c));
    if (!named.length) return null;
    const parts = named.map(([name, c]) => one(name, c));
    const top = Math.max(...named.map(([, c]) => mtlNum(c.high)));
    // a forecast only when the replay of every check found its middle closer to the past hours than the hour before
    const forecast = named.every(([, c]) => c.beats === true);
    const replay = named.map(([name, c]) => {
        const tried = mtlNum(c.tried) || 0, usual = mtlNum(c.usualMiss), last = mtlNum(c.lastMiss);
        if (!tried) return ` ${name}: no hour could be replayed yet.`;
        // the same rule as the server (outlook.js): enough compared hours, then a miss clearly smaller than the hour before
        const compared = mtlNum(c.compared) || 0, needCompared = mtlNum(s.needCompared) || 48;
        const vs = c.beats === true ? `, and its middle guessed each hour clearly closer than the hour before it (off by ${mtlMs(usual)} against ${mtlMs(last)})`
            : !compared ? ', but no hour could be compared with the hour before yet'
                : compared < needCompared ? `, but only ${mtlCount(compared, 'hour', 'hours')} of the ${needCompared} needed could be compared with the hour before yet`
                    : usual !== null && last !== null ? `, but its middle did not guess each hour clearly closer than the hour before it (off by ${mtlMs(usual)} against ${mtlMs(last)})`
                        : ', but no hour could be compared with the hour before yet';
        return ` ${name}: the range held for ${mtlNum(c.held) || 0} of ${tried} hours${vs}.`;
    }).join('');
    const lead = forecast ? '' : ' This is the usual range, not a forecast.';
    // the newest hours come first when they are slow: a range over a week hardly moves for some hours
    const slow = named.filter(([, c]) => c.lately);
    if (slow.length) {
        const told = slow.map(([name, c]) => `${name}: about ${mtlMs(mtlNum(c.lately.ms) || 0)} in the last ${mtlCount(mtlNum(c.lately.hours) || 0, 'hour', 'hours')} with a check, since ${mtlAtHour(c.lately.since)}. Before that 9 in 10 hours were at ${mtlMs(mtlNum(c.lately.high) || 0)} or less.`).join(' ');
        return row('slower than usual now', `<p class="mt-why">${told}</p><p class="mt-why">The past ${mtlDays(days)}: ${parts.join(', ')} (8 in 10 hours).${replay}</p>`, { front: true });
    }
    return row(`${forecast ? 'usually' : 'usual range'} under ${mtlMs(top)}`, `<p class="mt-why">${parts.join(', ')} (8 in 10 hours of the past ${mtlDays(days)}).${lead}${replay}</p>`);
}

// The maintenance window (GET /api/admin/maintenance/windows, windows.js): a time the Operating Hours already keep the
// kiosk closed, and the open time with the fewest recorded sign offs. It only recommends. The fill button opens the
// normal New policy form on Operating Hours with a dated Stop policy, and nothing changes until the admin saves it.
// front: the row stands in view and not behind the others. It is decided when an answer comes, see mtlWinLoad
const mtlWin = { hours: 2, data: null, at: 0, busy: false, failed: false, front: false };
const MTL_WIN_MS = 5 * 60 * 1000;
const mtlWinByDisk = (w) => !!(w.blocked && w.blocked.disk > 0 && w.fullAt); // the disk may be full before the 7 days are over
// no time to name yet, because too few past days are recorded
const mtlWinWaits = (w) => !w.closed && !(Array.isArray(w.quiet) && w.quiet.length) && !mtlWinByDisk(w) && (w.checks || {}).openState === 'checked';

async function mtlWinLoad(force) {
    if (mtlWin.busy || (!force && Date.now() - mtlWin.at < MTL_WIN_MS)) return;
    mtlWin.busy = true;
    mtlWin.at = Date.now();
    const hours = mtlWin.hours;
    try {
        const data = await incidentsFetch('/api/admin/maintenance/windows?hours=' + hours);
        mtlWin.data = data.windows || null;
        mtlWin.failed = false;
        // in view once it has something to say. An open row keeps its place, so it never moves while somebody picks a length
        if (!mtlOpenRows.has('window')) mtlWin.front = !!mtlWin.data && !mtlWinWaits(mtlWin.data);
    } catch (err) {
        if (err.status === 401) return;
        mtlWin.failed = true;
        mtlWin.at = Date.now() - MTL_WIN_MS + 30000; // asks again in 30 seconds
    } finally {
        mtlWin.busy = false;
    }
    if (hours !== mtlWin.hours) { mtlWinLoad(true); return; } // the admin picked another length meanwhile
    if (mtl.o) mtPaintAhead(mtl.o);
}

function mtlClock(ms) {
    const d = new Date(ms), h = d.getHours(), m = d.getMinutes();
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
}

function mtlWindow() {
    const w = mtlWin.data;
    // while another length is read, the answer before it still says whether enough days are recorded
    const row = (value, more) => ({ k: 'window', front: mtlWin.front, wait: !!w && mtlWinWaits(w), name: 'Maintenance window', value, more });
    const pick = '<div class="mt-view mt-win-h" role="group" aria-label="Length of the window">' +
        [1, 2, 4].map((h) => `<button type="button" data-act="win-h" data-h="${h}" aria-pressed="${mtlWin.hours === h}">${h} ${h === 1 ? 'hour' : 'hours'}</button>`).join('') + '</div>';
    if (!w || mtlNum(w.hours) !== mtlWin.hours) {
        return mtlWin.failed ? row('could not be read', pick + '<p class="mt-why">The recommendation could not be read just now. The page asks again in a moment.</p>')
            : row('checking', pick + '<p class="mt-why">Checking the next 7 days.</p>');
    }
    const at = (iso) => Date.parse(iso);
    const span = (s) => `${mtlDay(at(s.start))}, ${mtlClock(at(s.start))} to ${mtlClock(at(s.end))}`;
    const ck = w.checks || {};
    const byDisk = mtlWinByDisk(w);
    const parts = [pick];
    const c = w.closed;
    if (c) {
        const by = c.closedBy ? `by the policy &quot;${miEsc(c.closedBy)}&quot;` : 'because no Active policy covers that time';
        parts.push(`<p class="mt-why"><b>Already closed: ${span(c)}.</b> The Operating Hours keep the kiosk closed to visitors then, ${by}, so no change is needed. The kiosk server and the admin page keep running.</p>`);
    } else {
        parts.push(`<p class="mt-why">${ck.policies === 'in-force' ? 'The Operating Hours keep the kiosk closed for this long at no time ' + (byDisk ? 'before the disk may be full.' : 'in the next 7 days.') : ck.policies === 'unknown' ? 'The Operating Hours could not be read, so when they close the kiosk is not known.' : 'The Operating Hours do not set opening hours now, so the kiosk is never closed by them.'}</p>`);
    }
    const quiet = Array.isArray(w.quiet) ? w.quiet : [];
    const usual = (s) => Math.round(mtlNum(s.score) || 0);
    const recorded = (n) => (n ? `about ${mtlCount(n, 'sign off is', 'sign offs are')} usually recorded` : 'usually no sign off is recorded');
    if (quiet.length) {
        const first = quiet[0];
        const all = Array.isArray(first.hours) ? first.hours.length : 0;
        const open = Array.isArray(first.hours) ? first.hours.filter((h) => !h.closed).length : 0;
        const which = open === all ? (all === 1 ? 'The kiosk is open to visitors in that hour' : all === 2 ? 'Both hours are open to visitors' : `All ${all} hours are open to visitors`)
            : `Only ${open} of its ${all} hours ${open === 1 ? 'is' : 'are'} open to visitors, the rest are already closed`;
        const next = quiet.length > 1 ? ` Next quietest, with the usual sign offs: ${quiet.slice(1).map((s) => `${span(s)} (${usual(s)})`).join(', ')}.` : '';
        parts.push(`<p class="mt-why"><b>Quietest time to close: ${span(first)}.</b> ${which}. In ${open === 1 ? 'that hour' : 'those hours'} ${recorded(usual(first))}, going by past days the kiosk was open and watched by the health checks.${next}</p>`);
        if (first.fill) {
            parts.push('<p class="mt-why mt-win-fill"><button type="button" class="ui-btn ui-btn-secondary" data-act="win-fill">Plan a closed time</button> ' +
                'Opens a new Stop policy on Operating Hours for this time. Nothing changes until you save it there.</p>');
        }
    } else if (ck.openState !== 'checked') {
        parts.push('<p class="mt-why">No quiet time is ranked, because the past opening hours could not be read. A closed hour is never taken as quiet: the kiosk server keeps running while the kiosk is closed, so nobody signs off then anyway.</p>');
    } else if (byDisk && !(w.notEnough && w.notEnough.slots > 0)) {
        parts.push(`<p class="mt-why">No quiet time is ranked, because the disk may be full from ${mtlDay(at(w.fullAt))} on, and no suitable open time is left before that.</p>`);
    } else {
        const ne = w.notEnough || {};
        const need = mtlNum(ne.needDays) || 5, have = mtlNum(ne.fewestDays);
        parts.push(`<p class="mt-why">No quiet time is ranked yet. Each open hour needs ${mtlCount(need, 'past day', 'past days')} when the kiosk was open and watched${have !== null ? `, and the hour with the fewest has ${mtlCount(have, 'day', 'days')}` : ''}. A closed hour is never taken as quiet, because nobody can sign off then.</p>`);
    }
    const upTo = w.diskFrom ? `readings up to ${mtlDay(at(w.diskFrom))}` : '';
    const said = [
        ck.archive === 'checked' ? 'it avoids the automatic archive runs' : ck.archive === 'off' ? 'automatic archive is off' : 'the automatic archive runs could not be read, so check Archive yourself',
        ck.disk === 'checked' ? (w.fullAt ? `${c || quiet.length ? 'it ends before the disk is forecast to fill' : 'no time after the disk is forecast to fill is recommended'} (${mtlDay(at(w.fullAt))}${upTo ? ', from ' + upTo : ''})` : `the disk is not forecast to fill${upTo ? ` (${upTo})` : ''}`) : ck.disk === 'learning' ? 'the disk forecast is still learning, so the disk was not checked' : 'there is no recent disk forecast, so the disk was not checked'
    ];
    parts.push(`<p class="mt-why">Also checked: ${said.join('; ')}. Sign offs are not a count of visitors. This only recommends: nothing is scheduled.</p>`);
    const value = c ? `closed ${mtlDay(at(c.start))}, ${mtlClock(at(c.start))}` : quiet.length ? `quiet ${mtlDay(at(quiet[0].start))}, ${mtlClock(at(quiet[0].start))}` : 'none ranked yet';
    return row(value, parts.join(''));
}

function mtlWinAct(el) {
    if (el.dataset.act === 'win-h') {
        const h = Number(el.dataset.h);
        if (![1, 2, 4].includes(h) || h === mtlWin.hours) return;
        mtlWin.hours = h;
        mtlWinLoad(true);
        mtPaintAhead(mtl.o);
        return;
    }
    const q = mtlWin.data && Array.isArray(mtlWin.data.quiet) ? mtlWin.data.quiet[0] : null;
    if (el.dataset.act !== 'win-fill' || !q || !q.fill || typeof showAddScheduleModal !== 'function') return;
    showPage('server-schedule');
    showAddScheduleModal();
    fillPolicyForm({ ...q.fill, is_active: true, color: policyFreeColor() });
    updateFormFields();
}

// ---- what an archive would free on the disk (System Admin only, like the Archive page) ----
// Measured sizes from /api/admin/maintenance/archive-room: the photo files a run with the Archive settings would delete,
// the zip it would write, and the disk forecast's days to full before and after. It only measures.
const mtlRoomState = { data: null, at: 0, busy: false, failed: false, denied: false };
const MTL_ROOM_MS = 5 * 60 * 1000;
const mtlIsSysAdmin = () => sessionStorage.getItem('userRole') === 'system_admin';

async function mtlRoomLoad() {
    const s = mtlRoomState;
    if (!mtlIsSysAdmin() || s.denied || s.busy || Date.now() - s.at < MTL_ROOM_MS) return;
    s.busy = true;
    s.at = Date.now();
    try {
        const data = await incidentsFetch('/api/admin/maintenance/archive-room');
        s.data = data.room || null;
        s.failed = !s.data;
    } catch (err) {
        if (err.status === 401) return;
        if (err.status === 403) s.denied = true;
        else {
            s.failed = true;
            s.at = Date.now() - MTL_ROOM_MS + 30000; // asks again in 30 seconds
        }
    } finally {
        s.busy = false;
    }
    if (mtl.o) mtPaintAhead(mtl.o);
}

function mtlBytes(n) {
    const a = Math.abs(n), MB = 1024 * 1024;
    if (!a) return '0 MB';
    if (a >= 1024 * MB) return mtlGb(a / (1024 * MB));
    if (a >= MB) return (a >= 10 * MB ? Math.round(a / MB) : (a / MB).toFixed(1)) + ' MB';
    return Math.max(1, Math.round(a / 1024)) + ' KB';
}

const mtlKeep = (k) => (k ? miEsc(mtlCount(Number(k.amount), String(k.unit).replace(/s$/, ''), String(k.unit))) : null);

// true: an archive now frees disk space. false: it frees nothing. 'settings': it frees nothing, because the Archive settings leave
// everything where it is. null: not known (not read yet, a run is going on)
function mtlRoomFrees() {
    const r = mtlRoomState.data, net = r ? mtlNum(r.freedBytes) : null;
    if (!r) return null;
    if (r.state === 'off' || (r.state === 'ready' && r.deleteAfter === false)) return 'settings';
    return r.state === 'none' ? false : r.state === 'ready' && net !== null ? net > 0 : null;
}

function mtlRoom() {
    const s = mtlRoomState;
    if (!mtlIsSysAdmin() || s.denied) return null;
    const row = (value, more, warn) => ({ k: 'room', name: 'Archive and disk space', value, more, warn });
    const r = s.data;
    if (!r || r.state === 'unknown') {
        return s.failed || (r && r.state === 'unknown') ? row('could not be read', '<p class="mt-why">The archive sizes could not be read just now. The page asks again in a moment.</p>')
            : row('checking', '<p class="mt-why">Measuring what an archive would free.</p>');
    }
    if (r.state === 'busy') return row('archive running', '<p class="mt-why">An archive run is going on now, so nothing is measured. The sizes are measured again after it ends.</p>');
    const kept = [r.keep && r.keep.feedback && `feedback ${mtlKeep(r.keep.feedback)}`, r.keep && r.keep.lostFound && `lost and found ${mtlKeep(r.keep.lostFound)}`].filter(Boolean).join(', ');
    const parts = [];
    const tail = [];
    tail.push('<p class="mt-why">');
    if (r.deleteAfter && r.state === 'ready') tail.push('Deleted records free no disk space at once, because the database keeps the size of its files, so they are not counted. ');
    if (mtlNum(r.uploadsBytes) !== null) tail.push(`All visitor photos together take about ${mtlBytes(r.uploadsBytes)}${r.uploadsCapped ? ' (only the first 50,000 files were counted)' : ''}. `);
    const at = Date.parse(r.measuredAt);
    if (Number.isFinite(at)) tail.push(`Measured ${mtlDay(at)}, ${mtlClock(at)}. `);
    tail.push('This only measures: nothing is archived or deleted here. Runs start on the Archive page.</p>');
    if (r.state === 'off') {
        parts.push('<p class="mt-why">The Archive settings switch off both feedback and lost and found records, so an archive would free nothing.</p>');
        return row('nothing to archive', parts.join('') + tail.join(''));
    }
    if (r.state === 'none') {
        parts.push(`<p class="mt-why"><b>No record is old enough to archive.</b> The Archive settings keep ${kept}, so an archive now would free nothing.</p>`);
        return row('frees nothing now', parts.join('') + tail.join(''));
    }
    const c = r.counts || {};
    const what = [c.feedback && mtlCount(c.feedback, 'feedback', 'feedback'), c.lostFound && mtlCount(c.lostFound, 'lost and found record', 'lost and found records')].filter(Boolean).join(' and ');
    const first = r.oldest ? new Date(r.oldest) : null;
    const since = first && !isNaN(first) ? `, the oldest from ${first.getDate()} ${MTL_MON[first.getMonth()]} ${first.getFullYear()}` : '';
    parts.push(`<p class="mt-why"><b>An archive now would take ${what}</b>${since}. The Archive settings keep ${kept}.</p>`);
    const space = [];
    if (r.deleteAfter) space.push(`It deletes their photo files, about ${mtlBytes(r.photosFreedBytes)}. A photo that a kept record still uses stays, so this is the most it frees.`);
    else space.push('Delete after archive is off, so the records and their photos stay and nothing is freed.');
    const until = r.keepFiles ? `until the Archive settings remove it after ${mtlKeep(r.keepFiles)}` : 'until someone removes it, because the Archive settings keep zip files forever';
    if (r.sameDrive === true) space.push(`The zip file, about ${mtlBytes(r.zipBytes)}, is saved on this same drive and stays there ${until}.`);
    else if (r.sameDrive === false) space.push('The zip file is saved on another drive, so it takes nothing from this one.');
    else space.push('Whether the archive folder is on this drive could not be told, so the zip file is not counted.');
    const net = mtlNum(r.freedBytes);
    if (net !== null) space.push(net > 0 ? `In all it frees about ${mtlBytes(net)} on this drive.` : net < 0 ? `In all it uses about ${mtlBytes(-net)} more on this drive.` : 'In all it frees nothing on this drive.');
    parts.push(`<p class="mt-why">${space.join(' ')}</p>`);
    const now = r.leftNow, after = r.leftAfter;
    let date;
    if (r.diskState === 'learning') date = 'The disk forecast is still learning, so no full date can move yet.';
    else if (!r.diskState || !r.diskKind) date = 'There is no recent disk forecast, so no full date is shown.';
    else if (r.diskKind === 'none') date = 'The disk is not filling up, so there is no full date to move.';
    else if (!now) date = 'The estimated full date has passed, so there is no date to move.';
    else if (!after) date = 'No full date is worked out without the zip file size on this drive.';
    else if (after.text === now.text) date = `This does not move the disk forecast: full in ${now.text} either way.`;
    else date = `<b>The disk forecast moves from full in ${now.text} to ${after.text}.</b>`;
    if (r.diskState && r.diskStale) date += ' ' + mtlOldDisk(r.diskMeasuredAt);
    parts.push(`<p class="mt-why">${date}</p>`);
    const freed = net;
    const value = freed === null ? `frees at most ${mtlBytes(r.photosFreedBytes)}` : freed > 0 ? `frees about ${mtlBytes(freed)}` : freed < 0 ? `uses about ${mtlBytes(-freed)}` : 'frees nothing';
    return row(value, parts.join('') + tail.join(''), freed !== null && freed < 0);
}
// <Jun Kai end>
