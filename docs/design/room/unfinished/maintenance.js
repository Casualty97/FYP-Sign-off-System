// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The look "room". This script moves the parts of the Maintenance page into the room, follows the states the product
// paints and shows them as one shape and one word. It asks the server nothing and changes no text of the product: the
// drawing comes from roomScene (part one), the numbers from the elements and lists the page already has.
(() => {
    if (window.roomLook) return;
    const q = (sel, root) => (root || document).querySelector(sel), qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const put = (el, key, value) => { if (value === null || value === undefined || value === false) { if (key in el.dataset) delete el.dataset[key]; } else if (el.dataset[key] !== String(value)) el.dataset[key] = value; };
    const write = (el, html) => { if (el.rmHtml !== html) { el.rmHtml = html; el.innerHTML = html; } };
    const esc = (text) => String(text === null || text === undefined ? '' : text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // a part of the product that is missing or fails must never stop the page
    const safe = (fn, other) => { try { const v = fn(); return v === undefined ? other : v; } catch { return other; } };
    const mark = (state) => '<i class="room-mark" data-mark="' + state + '" aria-hidden="true"></i>';
    const HOUR = 3600000, DAY = 24 * HOUR;

    const WORD = { ok: 'Working', look: 'Needs a look', fault: 'Fault', back: 'Working again', check: 'Checking', unknown: 'Not checked', closed: 'Closed', off: 'Switched off', unwatched: 'Not monitored', expect: 'Not known' };
    // the parts that the visit line names, beside the five steps
    const VISIT = ['tablets', 'email', 'tree', 'pledge'];
    // the words of a station in a narrow window. Its name stands right above them
    const brief = (text) => String(text || '').replace(/^(\d+) questions? (loads?)$/i, '$1 $2').replace(/^(database|leaves|pledges) (?=answers|cannot|stopped)/i, '').replace(/^./, (c) => c.toUpperCase());
    const E = {};
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });

    // ---- the states -------------------------------------------------------------------------------------------------
    // what the newest check says about an open incident: '' it is there, 'gone' or 'fixed' it was not found any more, 'old'
    const over = (inc) => safe(() => miOver(inc), '');
    // The parts with an open incident of this kind. On another page the list can be from an older visit: a menu that counts no
    // open incident is newer
    const openOn = (...kinds) => safe(() => new Set(incidentsPageOpen() || incidentsStatus.enabled === false || !q('#incidents-nav-badge').hidden ? miOpen().filter((i) => !i.test && kinds.includes(over(i))).map(miPartOf) : []), new Set());
    // What is too old to count as now, by the limits of the product. steps: its five steps say "Not checked lately" or "Not
    // known". health: a round of System Health counts for 15 minutes (maintenancePlayback.js). tablets: a tablet reports every
    // minute, so what is older than three says nothing about now
    function ages() {
        const steps = safe(() => maintenanceVerdict.cards(mt.overview, { failed: mt.failed, readAt: mt.stateReadAt }).every((c) => /^Not (known|checked (yet|lately))$/.test(c.text)), false);
        const age = safe(() => rfNow() - Date.parse(mt.healthAt), 0), health = age > safe(() => maintenancePlayback.HEALTH_FOR_MS, Infinity), server = safe(() => mt.health.find((c) => c.key === 'server').status === 'ok', false);
        return { database: steps, email: steps, admin: steps && (health || !server), tablets: age > 180000, other: health };
    }
    // the CPU or the memory is above its limit, while the server itself answers and no incident is open on it
    const loadOnly = () => safe(() => ['warn', 'down'].includes(mt.health.find((c) => c.key === 'server').status) && mt.overview.lastRun.steps.find((x) => x.key === 'start').state === 'ok' && !openOn('').has('admin'), false);
    // One state and one word for a part. n: what the product says about it ({ s, k, line, title }), now or at a saved moment
    function stateOf(id, n, { back, old, late, load }) {
        const { s, k, line } = n;
        if (n.busy) return ['check', WORD.check];
        if (line === 'Not recorded then') return ['unknown', line];
        if (k === 'expected') return ['expect', line || WORD.expect];
        // the load of the PC belongs to the row "Server PC" (paintPc). This box only says whether the server answers
        if (id === 'admin' && load && s === 'warn') return old.has(id) || late.admin ? ['unknown', WORD.unknown] : ['ok', WORD.ok];
        if (s === 'fail') return ['fault', WORD.fault];
        // the reason in the words of the product, when it has a short one: "Slow, 611 ms", "CPU 91%, memory 24%"
        if (s === 'warn') return ['look', [line, n.title].find((t) => t && t.length < 27 && t !== WORD.look && !/^(\d+ )?faults? open$/i.test(t)) || WORD.look];
        // a fault that is still open and that nobody looked for lately: a check of something else does not end it
        if (old.has(id)) return ['unknown', 'Not checked lately'];
        // the tree wall is watched by its own page, so it keeps the line of the product. "Not monitored" is only what no check watches
        if (k === 'unknown') return line && line !== WORD.unwatched ? ['unknown', line] : ['unwatched', WORD.unwatched];
        if (s === 'closed') return ['closed', WORD.closed];
        // nobody can sign off without a tablet, also when the product stays calm about it because no hours are set
        if (id === 'tablets' && line === 'None online') return ['look', line];
        if (s !== 'ok') return line === 'Not set up' || line === WORD.off ? ['off', line] : ['unknown', WORD.unknown];
        if (id in late ? late[id] : late.other) return ['unknown', WORD.unknown];
        if (back.has(id)) return ['back', WORD.back];
        return ['ok', (id === 'tablets' && /^\d+ online$/.test(line)) || id === 'tree' ? line : WORD.ok];
    }
    const TOP = { ok: 'ok', warn: 'look', fault: 'fault', checking: 'check', meant: 'closed', off: 'unknown' };
    const STEP = { ok: 'ok', warn: 'look', fail: 'fault', closed: 'closed', idle: 'unknown' };
    const ROW = { ok: 'ok', fix: 'back', look: 'look', bad: 'fault', test: 'unwatched' };

    // The state of the answer and of the button in the header. s: the tone of the product, said: its few words. A calm tone
    // gets the tick only when a tablet reports and no open incident is left out of the sentence
    function topState(s, said) {
        if (/is back up$/.test(said)) return 'back';
        // while a fix runs the fault is still there. The ring stands for "Checking", so it needs that word beside it
        if (s === 'fixing') return /\bchecking\b/i.test((q('#mt-verdict-sub') || {}).textContent || '') ? 'check' : 'fault';
        const mark = TOP[s] || 'unknown';
        if (!['ok', 'unknown'].includes(mark)) return mark;
        if (/^No tablet is reporting/.test(said)) return 'look';
        if (mark === 'unknown') return mark;
        if (/^Checks passed/.test(said)) { const tab = safe(() => mt.overview.readiness.tablets.state, ''); if (tab !== 'online') return tab === 'unknown' ? 'unknown' : 'look'; }
        return openOn('old').size ? 'unknown' : openOn('gone', 'fixed').size ? 'back' : mark;
    }

    // The shape of a row follows its incident: an open one that is critical is a fault, any other open one needs a look. One
    // that a person closed has no tick: nobody knows that the fault is gone, only a fix whose checks passed shows it
    function rowState(el, inc) {
        if (el.dataset.kind === 'bad') return !inc || inc.severity === 'critical' ? 'fault' : 'look';
        if (el.dataset.kind === 'look' && inc) return ['gone', 'fixed'].includes(over(inc)) ? 'back' : 'unknown';
        if (el.dataset.kind === 'person') return inc && inc.verdict !== 'false-alarm' && safe(() => miFixEnded(inc), false) ? 'back' : safe(() => miIsRestart(inc) && !miRestartHeld(inc), false) ? 'look' : 'unknown';
        // "4 of 5 checks passed", and the missing one is needed for a sign off
        if (el.dataset.kind === 'ok' && !inc && missing().some((m) => m.step !== 'mail')) return 'unknown';
        return ROW[el.dataset.kind] || 'unwatched';
    }
    // the steps of the newest check that gave no answer: [{ step, why }]
    const missing = () => safe(() => (mt.overview.readiness.runAt === mt.overview.lastRun.at ? mt.overview.readiness.noAnswer : []), []);

    // a rail is cut when the broken part brings nothing to the part at its end. edge: { user, provider }, state: the marks by
    // part, bad: the broken part or null. Also for other pages: roomLook.isCut
    const isCut = (edge, state, bad) => state[edge.user] === 'expect' && (!bad || edge.provider === bad);

    function paintStates() {
        const now = { back: openOn('gone', 'fixed'), old: openOn('old'), late: ages(), load: loadOnly() }, band = q('#mt-band'), dot = q('#mt-status');
        if (band) put(band, 'mark', topState(band.dataset.s, safe(() => mt.band.v.dot, '')));
        // the word of the state stands in the header and at the part, so the answer does not say it a third time
        const pill = q('#mt-pill');
        if (pill && band) put(pill, 'told', ((q('#mt-pill-word') || {}).textContent || '').trim().toLowerCase() === (WORD[band.dataset.mark] || '').toLowerCase() ? '' : null);
        if (dot) {
            // the header speaks for the whole kiosk: with a fault open beside the sign off (the CPU, the archive) it is not "Working"
            const said = topState(dot.dataset.s, (q('#mt-status-word') || {}).textContent || ''), s = ['ok', 'back'].includes(said) && openOn('').size ? 'look' : said;
            put(dot, 'mark', s); put(dot, 'word', WORD[s]);
        }
        qa('#mt-steps .mt-step').forEach((el) => {
            const none = el.dataset.s === 'idle' && /not set up/i.test((q('.mt-step-line', el) || {}).textContent || '');
            const line = q('.mt-step-line', el), text = (line || {}).textContent || '', s = el.classList.contains('is-busy') ? 'check' : none ? 'off' : STEP[el.dataset.s] || 'unknown', then = E.then && E.then.steps[el.dataset.step];
            put(el, 'mark', then ? then[0] : s);
            // "Fault open" says less than the product knows about it: "Database slow: 615 ms, usually 7 ms"
            const own = then ? then[1] : /faults? open$/i.test(text) ? (/\bslow\b/i.test(el.title) ? 'Slow' : s === 'fault' ? WORD.fault : WORD.look) : null;
            if (line) { put(line, 'say', own); put(line, 'short', brief(own || text)); }
        });
        paintBadge();
        qa('#mt-feed-list .mt-row').forEach((el) => {
            put(el, 'mark', rowState(el, el.dataset.inc ? safe(() => miIncident(el.dataset.inc), null) : null));
        });
        E.state = {};
        qa('#mt-map .mt-node').forEach((el) => {
            const id = el.dataset.node, [s, word] = stateOf(id, { s: el.dataset.s, k: el.dataset.k, line: (q('.mt-n-line', el) || {}).textContent || '', title: el.title, busy: el.classList.contains('is-busy') }, now);
            E.state[id] = s;
            put(el, 'mark', s); put(el, 'word', word);
            // The tick says "Working": the word comes when somebody points at the name. What the visit line above the picture
            // names has its word there. A ring of dots or dashes never stands without its word, so there it is only a name
            const visit = VISIT.includes(id), calm = visit || (s === 'ok' && word === WORD.ok) || (s === 'off' && word === 'Not set up');
            put(el, 'calm', calm ? '' : null);
            put(el, 'plain', visit && ['unwatched', 'unknown', 'expect'].includes(s) ? '' : null);
            if (calm && !el.title) el.title = word;
            const part = q('.rs-part[data-part="' + id + '"]', E.scene);
            if (!part) return;
            put(part, 's', el.dataset.s); put(part, 'k', el.dataset.k); put(part, 'state', s);
            part.toggleAttribute('hidden', el.classList.contains('is-gone'));
            // a wall that is expected to load nothing goes dark, and a tablet that reports shows its form
            part.classList.toggle('is-dark', s === 'expect' || s === 'fault');
            if (id === 'tablets') {
                // only a list that was read comes with its window. Without one the stands are a dashed outline: a dark tablet
                // would say that it is off
                const known = safe(() => { const d = mt.health.find((c) => c.key === 'tablets').detail; return d.onlineWindowSeconds && !now.late.tablets ? d.devices.length : null; }, null);
                put(part, 'blank', known === null ? '' : null);
                put(part, 'online', Math.min(3, Number((/^(\d+) online/.exec(word) || [])[1]) || 0));
                put(part, 'known', known);
            }
        });
        const on = focusPart();
        E.old = now.old;
        E.bad = on && E.state[on] === 'fault' ? on : Object.keys(E.state).find((k) => E.state[k] === 'fault') || null;
        safe(() => maintenanceDependencies.EDGES, []).forEach((e) => {
            const rail = q('.rs-rail[data-e="' + e.key + '"]', E.scene), own = q('.mt-lines [data-e="' + e.key + '"]');
            if (!rail) return;
            // also cut: a rail that no step could travel
            const cut = isCut(e, E.state, E.bad) || (own && own.classList.contains('is-off'));
            rail.classList.toggle('is-cut', !!cut);
            rail.toggleAttribute('hidden', !!(own && own.classList.contains('is-gone')));
        });
    }

    // The number in the menu: red for a fault that is there, amber for a warning, grey when the newest check did not find any
    // of them. Without the list of this page the count of the product knows whether one is critical
    function paintBadge() {
        const badge = q('#incidents-nav-badge'), dot = q('#mt-status');
        if (!badge) return;
        const list = safe(() => (incidentsLoadedAt ? miOpen().filter((i) => !i.test) : []), []), there = list.filter((i) => !over(i)), bad = badge.classList.contains('is-critical');
        const gone = list.length ? !there.length : dot && dot.dataset.mark === 'back';
        const tone = badge.textContent === '?' || gone ? 'none' : (there.length ? there.some((i) => i.severity === 'critical') : bad) ? 'fault' : 'look';
        [badge, ...qa('.nav-group-badge, #nav-menu-badge')].forEach((el) => put(el, 'tone', tone));
    }

    // the part everything is about now: of the open incident, or the part somebody clicked
    function focusPart() {
        const part = safe(() => mi.part, null);
        if (part) return part;
        const own = safe(() => (mi.faultId ? miPartOf(miIncident(mi.faultId)) : mi.step ? maintenanceVerdict.PART[mi.step] : null), null);
        return own && E.state[own] ? own : null;
    }

    // ---- the page ---------------------------------------------------------------------------------------------------
    function build() {
        if (E.room) return true;
        const page = q('#maintenance-page'), path = q('#mt-path'), band = q('#mt-band');
        // Everything that moves is there, or nothing moves: a half built room would be worse than the page of the product
        const needs = ['.mt-header', '.mt-head-actions', '#mt-side', '#mt-steps', '#mt-feed', '#mt-fault-slot', '#mt-part-slot', '#mt-map .mt-node', '#mt-views', '.mt-head', '#mt-band .mt-band-text'];
        if (!page || !path || !band || needs.some((sel) => !q(sel, page))) return false;
        E.room = make('<section class="rm-room is-first" id="room" aria-label="The centre now"></section>');
        E.text = make('<div class="rm-text"></div>');
        E.stage = make('<div class="rm-stage"><div class="rm-scene" aria-hidden="true"></div><svg class="rm-leads" aria-hidden="true" width="100%" height="100%"></svg></div>');
        E.dock = make('<div class="rm-dock" id="room-dock"><div class="rm-dock-in"></div></div>');
        E.visit = make('<section class="rm-visit" aria-label="The visit, step by step"><button type="button" data-part="tablets"></button><button type="button" data-part="tree"></button><button type="button" data-part="pledge"></button></section>');
        E.answer = make('<div class="rm-answer" aria-hidden="true"></div>');
        E.strip = make('<div class="rm-strip" id="room-strip"><b>24 hours</b><div class="rm-line" role="img"></div></div>');
        E.sign = make('<span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span>');
        E.past = make('<div class="rm-past" hidden><b></b><button type="button">Back to now</button></div>');
        E.facts = make('<p class="rm-facts"></p>');
        E.also = make('<div class="rm-also"></div>');
        E.parts = make('<ul class="rm-parts" aria-label="The parts"></ul>');
        E.tools = make('<div class="rm-tools"></div>');
        E.pc = make('<section class="rm-pc" aria-labelledby="rm-pc-h"><h3 id="rm-pc-h">Server PC</h3><dl class="rm-pc-row"></dl></section>');
        E.moreLocal = make('<button type="button" class="rm-more" aria-expanded="false">What can still be read</button>');
        E.causes = make('<button type="button" class="rm-causes" aria-expanded="false">Possible causes</button>');
        E.below = make('<div class="rm-below"></div>');
        E.scene = q('.rm-scene', E.stage);
        E.leads = q('.rm-leads', E.stage);
        page.prepend(E.room);
        E.acts = q('.mt-head-actions', page);
        E.text.append(q('.mt-header', page), E.past, band);
        band.prepend(E.answer);
        q('button', E.visit).after(q('#mt-steps'));
        // Map and Live twin stand in one row with the gear and Check now
        E.acts.prepend(q('.mt-head', path));
        E.dock.firstElementChild.append(...['#mt-local', '#mt-fault-slot', '#mt-part-slot'].map((id) => q(id)).filter(Boolean));
        E.stage.append(path, E.sign);
        // this element of the product hears the clicks of the feed and the forecasts, so it stays around them
        E.under = q('#mt-side');
        E.under.classList.add('rm-under');
        E.room.after(E.under, E.below);
        E.below.append(...['#mt-time', '#mt-rel', '#mt-sign'].map((id) => q(id)).filter(Boolean));
        const grid = q('.mt-grid', page);
        if (grid) grid.hidden = true;
        arrange();
        listen(page);
        draw();
        const again = () => { cancelAnimationFrame(E.frame); E.frame = requestAnimationFrame(paint); };
        E.again = again;
        const watch = new MutationObserver(again);
        const see = { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'data-k', 'data-v', 'data-kind', 'hidden', 'class', 'aria-pressed', 'disabled'] };
        ['#mt-band', '#mt-steps', '#mt-map', '#mt-fault-slot', '#mt-local', '#mt-part-slot', '#mt-feed-list', '#mt-sign-list', '#mt-status', '#mt-check', '#mt-gear', '.mt-play'].forEach((id) => { const el = q(id); if (el) watch.observe(el, see); });
        watch.observe(q('#mt-views'), { attributes: true, attributeFilter: ['class'] });
        if (q('#mt-twin-large')) watch.observe(q('#mt-twin-large'), { attributes: true, attributeFilter: ['open'] });
        const size = new ResizeObserver(again);
        [E.room, q('#mt-feed'), q('#mt-ahead')].forEach((el) => { if (el) size.observe(el); });
        window.addEventListener('resize', () => { arrange(); again(); });
        // the strip and the state "Working again" also change with the clock and with lists that paint nothing here
        setInterval(() => { if (page.classList.contains('active')) again(); }, 5000);
        return true;
    }

    // The visit line stands above the room. In a very small window it follows the next step, and on a phone it is the first part of
    // the list. Four shapes of the page. The order in the page is the order on the screen, so the keyboard and a screen reader go
    // the same way as the eye. wide: the dock beside the picture; mid: under it; low: the next step before the picture
    const modeNow = () => (innerWidth < 640 ? 'phone' : innerHeight < 640 ? 'low' : innerWidth <= 1024 ? 'mid' : 'wide');
    function arrange() {
        const mode = modeNow(), slim = mode === 'low' && innerWidth < 900;
        phoneFrame(mode === 'phone');
        if (!E.room || (E.mode === mode && E.slim === slim)) return;
        E.mode = mode;
        E.slim = slim;
        put(E.room, 'mode', mode);
        put(E.room, 'slim', slim ? '' : null);
        const ORDER = {
            wide: [E.text, E.dock, E.stage, E.also, E.strip], low: [E.text, E.dock, slim && E.visit, E.stage, E.also, E.strip], mid: [E.text, E.stage, E.also, E.dock, E.strip],
            phone: [E.text, E.stage, E.dock, E.visit, E.parts, E.pc, E.strip, E.tools]
        }[mode].filter(Boolean);
        [E.parts, E.tools, E.also].forEach((el) => { if (!ORDER.includes(el)) el.remove(); });
        move(() => {
            E.room.append(...ORDER);
            if (!ORDER.includes(E.visit)) E.room.before(E.visit);
            if (mode === 'phone') E.tools.append(E.acts);
            else { q('.mt-header', E.text).append(E.acts); E.under.prepend(E.pc); }
        });
        E.key = '';
    }
    // The keyboard stays where it is. Only when this script moved the very element that had it, that element gets it back
    function move(fn) {
        const had = document.activeElement;
        fn();
        if (had && had !== document.body && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true });
    }
    // on a phone the menu button stands in the header, and Logout stands at the end of the open menu
    function phoneFrame(on) {
        const out = q('.admin-header .logout-btn, .rm-nav-end .logout-btn'), menu = q('#admin-sidebar'), right = q('.admin-header .header-right');
        if (!out || !menu || !right) return;
        if (!E.end) E.end = make('<div class="rm-nav-end sidebar-section"></div>');
        if (on && out.parentElement !== E.end) { E.end.append(out); menu.append(E.end); } else if (!on && out.parentElement === E.end) { right.append(out); E.end.remove(); }
    }

    function listen(page) {
        const line = q('.rm-line', E.strip);
        const at = (event) => { const r = line.getBoundingClientRect(); return Date.now() - DAY + Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)) * DAY; };
        // in the 3D view a press or a drag on the strip shows that moment. From the map the click opens the 3D view there
        const show = (t) => {
            E.want = t;
            if (safe(() => mt.play && mt.play.stops.length, 0)) { safe(() => mtPlayGo(t)); return; }
            if (E.asks || safe(() => !!mt.play, false)) return;
            E.asks = true;
            Promise.resolve(safe(() => mtPlayStart(), null)).finally(() => { E.asks = false; if (E.want !== null) safe(() => mtPlayGo(E.want)); });
        };
        line.addEventListener('pointerdown', (event) => {
            if (!('play' in line.dataset) || !E.room.classList.contains('is-3d')) return;
            line.setPointerCapture(event.pointerId);
            E.drag = true;
            show(at(event));
        });
        line.addEventListener('pointermove', (event) => { if (E.drag) show(at(event)); });
        ['pointerup', 'pointercancel'].forEach((k) => line.addEventListener(k, () => { E.drag = false; }));
        line.addEventListener('click', (event) => { if ('play' in line.dataset && !E.room.classList.contains('is-3d')) safe(() => mtPlayAt(at(event))); });
        q('button', E.past).addEventListener('click', () => { const b = q('.mt-play-live'); if (b) b.click(); });
        // a click on the drawing or on the list of a phone is a click on the name of the part
        const press = (id) => { const node = id && q('.mt-node[data-node="' + id + '"]'); if (node) node.click(); };
        E.scene.addEventListener('click', (event) => { const part = event.target.closest('.rs-part'); if (part) press(part.dataset.part); });
        [E.parts, E.also, E.visit].forEach((el) => el.addEventListener('click', (event) => { const b = event.target.closest('button[data-part]'); if (b) press(b.dataset.part); }));
        // the product writes its panel new and our button in it goes: it only gets the keyboard back when nobody went elsewhere
        document.addEventListener('focusin', (event) => { E.held = event.target === E.causes; });
        document.addEventListener('pointerdown', (event) => { if (event.target !== E.causes) E.held = false; }, true);
        E.moreLocal.addEventListener('click', () => { const on = !('local' in E.dock.dataset); put(E.dock, 'local', on ? '' : null); E.moreLocal.setAttribute('aria-expanded', String(on)); fitDock(); });
        E.dock.addEventListener('click', (event) => { const b = event.target.closest('.rm-rest-b'); if (b) { b.parentElement.dataset.open = ''; fitDock(); } });
        E.dock.firstElementChild.addEventListener('scroll', edge, { passive: true });
        E.causes.addEventListener('click', () => { E.open = !('causes' in E.dock.dataset); fitDock(); setTimeout(showCauses, 300); });
        // an incident that is over opens its panel only for somebody who asked for it
        page.addEventListener('click', (event) => { const at = event.target.closest('.mt-node, .mt-step, [data-act], .rm-also button, .rm-visit button'); if (at) setTimeout(() => { if (at.id !== 'mt-feed-all') E.ask = safe(() => mi.faultId, null); E.again(); }); });
        qa('#mt-map .mt-node').forEach((el) => ['pointerleave', 'blur'].forEach((k) => el.addEventListener(k, () => E.again())));
    }

    const drawing = () => (typeof roomScene === 'object' && roomScene ? roomScene : null);
    function draw() {
        const scene = drawing();
        if (!scene) return;
        const html = safe(() => scene.svg(), '');
        if (html) E.scene.innerHTML = html;
    }

    function paint() {
        if (!E.room || !E.room.offsetParent) return;
        const three = !!q('#mt-views.is-twin');
        E.then = three ? saved() : null;
        paintStates();
        put(E.room, 'past', E.then ? '' : null);
        const fault = q('#mt-fault'), local = q('#mt-local'), id = safe(() => mi.faultId, null), inc = id ? safe(() => miIncident(id), null) : null;
        // only a fault that the newest check did not find any more waits for a click. One nobody looks for stays open here
        const rests = !!inc && ['gone', 'fixed'].includes(over(inc)) && String(E.ask) !== String(id);
        // the panel of the product is closed with it, once: then the product shows its own way back, "See what happened"
        E.shut = E.shut || new Set();
        if (inc && !over(inc)) E.shut.delete(String(id));
        if (rests && !E.shut.has(String(id))) { E.shut.add(String(id)); safe(() => miHideFault()); }
        const own = !!(fault && !fault.hidden && E.dock.contains(fault)) && !rests, away = !!(local && !local.hidden), open = own || away;
        put(E.room, 'dock', open ? '' : null);
        put(E.dock, 'rests', rests ? '' : null);
        put(E.dock, 'two', own && away ? '' : null);
        paintDock(own ? inc : null);
        // one lime button on the page: the fix, else the way to the fix, else Check now
        const act = q('#mt-band-act');
        put(E.room, 'main', (open && q('.mt-btn.is-main', E.dock)) || (act && !act.hidden && q('#mt-band').dataset.s === 'fault') ? '' : null);
        E.focus = open ? focusPart() : null;
        put(E.room, 'focus', E.focus);
        // while a part has a fault or needs a look, the rest of the room steps back
        const loud = E.focus && (['fault', 'look'].includes(E.state[E.focus]) || (E.state[E.focus] === 'unknown' && E.old.has(E.focus))) ? E.focus : null;
        E.loud = loud;
        // the part that gets the plate on its pole
        E.plate = E.bad || (loud && E.state[loud] !== 'fault' ? loud : null);
        put(E.room, 'fault', loud ? '' : null);
        qa('.rs-part, .rs-rail', E.scene).forEach((el) => { el.classList.toggle('is-dim', !!loud && el.dataset.part !== loud); if (el.dataset.part) el.classList.toggle('is-bad', el.dataset.part === E.bad); });
        const picked = open ? safe(() => mi.part, null) : null;
        qa('#mt-map .mt-node').forEach((el) => { const n = el.dataset.node; put(el, 'dim', loud && n !== loud ? '' : null); put(el, 'loud', n === loud || n === E.bad ? '' : null); put(el, 'signed', n === E.plate && q('.rs-cam', E.scene) ? '' : null); put(el, 'picked', picked === n ? '' : null); });
        E.room.classList.toggle('is-3d', three);
        paintVisit();
        paintAnswer();
        paintSay(open);
        paintStrip();
        paintFacts(own, open);
        fitDock();
        place();
        paintTwin(three);
        paintAlso(three);
        paintFeed();
        paintPc();
        paintParts();
        fold();
        if (E.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => E.room.classList.remove('is-first')));
    }

    // ---- the visit line and the answer --------------------------------------------------------------------------------
    // The proof for "Visitors can sign off": what a visit needs, one station after the other. The five steps are the buttons of
    // the product, the tablets and the two walls press their boxes on the map
    function paintVisit() {
        qa(':scope > button', E.visit).forEach((b) => {
            const id = b.dataset.part, el = q('#mt-map .mt-node[data-node="' + id + '"]'), [s, word] = (E.then && E.then.parts[id]) || [el.dataset.mark, el.dataset.word];
            put(b, 'mark', s);
            write(b, mark(s) + '<span class="mt-step-text"><strong>' + esc(nameOf(el)) + '</strong><span class="mt-step-line" data-short="' + esc(brief(word)) + '">' + esc(word) + '</span></span>');
        });
        const key = [innerWidth, E.mode, E.visit.textContent, qa('[data-say]', E.visit).map((el) => el.dataset.say)].join('|');
        if (E.line === key || E.mode === 'phone') return;
        E.line = key;
        put(E.visit, 'brief', null);
        ['1', '2'].some((level) => { if (E.visit.scrollWidth <= E.visit.clientWidth) return true; put(E.visit, 'brief', level); return false; });
    }
    // The answer in two halves, each with its own sign: a tick for what works, then what does not. The words are the product's,
    // its own sentence stays for a screen reader
    function paintAnswer() {
        const text = (q('#mt-verdict') || {}).textContent.trim(), s = q('#mt-band').dataset.mark;
        const two = /^((?:visitors can sign off|the sign off checks passed),) ((?:but|and) .+)$/i.exec(text), why = /^(.{8,60}?:) (.+)$/.exec(text);
        const halves = two ? [['ok', two[1]], [s, two[2]]] : why ? [[s, why[1]], ['', why[2]]] : [[s, text]];
        put(E.answer, 'long', halves[0][1].length > 30 ? '' : null);
        write(E.answer, halves.map(([m, t]) => '<span class="rm-half">' + (m ? mark(m) : '<i></i>') + '<b>' + esc(t) + '</b></span>').join(''));
    }

    // ---- the dock ---------------------------------------------------------------------------------------------------
    function paintDock(inc) {
        const said = safe(() => mt.band.v, null) || {};
        // The answer beside the dock already names this incident, so the head of the dock only stays for a screen reader. While
        // the strip shows a past moment the answer is small, and the dock says itself that it is about now
        put(E.room, 'told', inc && !E.then && !over(inc) && String(said.incidentId) === String(inc.id) ? '' : null);
        // "Check now" stands above, so its twin is a small round arrow with the same words for the mouse and a screen reader
        qa('.mt-flag .mt-btn[data-act="again"]', E.dock).forEach((b) => {
            const text = b.textContent.trim();
            if (b.title !== text) { b.title = text; b.setAttribute('aria-label', text); }
        });
        // the causes are folded behind a button of ours. The product writes its panel new, so the button comes back each time
        const adv = q('.mt-known .mt-adv', E.dock);
        if (!adv) { E.held = false; if (E.causes.isConnected) E.causes.remove(); return; }
        if (adv.previousElementSibling === E.causes) return;
        const held = E.held && !E.causes.isConnected && [document.body, null].includes(document.activeElement);
        move(() => adv.before(E.causes));
        if (held) E.causes.focus({ preventScroll: true });
    }
    // The time of the last check, in the facts of the dock. How often the fault was found stands beside it, except when the time
    // line already says since when. Without a dock the time stands under the answer, when the answer does not say it itself
    function paintFacts(own, open) {
        const known = own && q('.mt-known', E.dock), flag = known && q('.mt-flag', known), sub = (q('#mt-f-sub') || {}).textContent || '', at = (q('#mt-path-when') || {}).textContent || '';
        const host = known || (open ? q('#mt-local .mt-local-top') : E.text), told = 'told' in E.room.dataset;
        const time = (/\d+:\d+/.exec(at) || [''])[0], double = known ? /Last checked/.test(sub) : host === E.text && !!time && q('#mt-band').textContent.includes(time);
        const text = [known && told && (!E.since.has(String(safe(() => mi.faultId, ''))) || !at) ? sub : '', at && !double ? at + '.' : ''].filter(Boolean).join(' ');
        // "Kiosk server does not answer, 2 failed checks in a row": the first part is the answer itself
        const line = flag && q('span', flag), said = line ? line.textContent.replace((q('b', line) || {}).textContent || '', '').trim() : '', cut = said.indexOf(', ');
        if (line) put(line, 'rest', told && cut > 0 && flat(q('#mt-verdict').textContent).includes(flat(said.slice(0, cut))) ? said.slice(cut + 2).replace(/^./, (c) => c.toUpperCase()) : null);
        if (!text || !host) { E.facts.remove(); return; }
        if (E.facts.textContent !== text) E.facts.textContent = text;
        if (flag ? flag.nextElementSibling !== E.facts : E.facts.parentElement !== host) { if (flag) flag.after(E.facts); else host.append(E.facts); }
    }
    // Every part has its name on the page. The ones that the picture (lost) or the 3D view (far) leaves out stand right under
    // it, except the ones of the visit line. The list takes room itself, so it does not go away again until a state or the
    // window changes, and nothing jumps to and fro
    function miss(key, has) {
        const ids = qa('#mt-map .mt-node:not(.is-gone)').map((el) => el.dataset.node).filter((id) => !has(id) && !VISIT.includes(id) && (id !== 'pc' || !['ok', 'back', 'unknown'].includes(E.state.pc)));
        const same = JSON.stringify([E.mode, innerWidth, innerHeight, E.state, E.focus]), was = E[key];
        E[key] = { same, ids: !ids.length && was && was.same === same ? was.ids : ids };
    }
    function paintAlso(three) {
        const out = (E[three ? 'far' : 'lost'] || { ids: [] }).ids, list = E.mode === 'phone' || E.then ? [] : qa('#mt-map .mt-node').filter((el) => out.includes(el.dataset.node)), was = 'also' in E.room.dataset;
        write(E.also, list.map((el) => '<button type="button" data-part="' + el.dataset.node + '" data-mark="' + el.dataset.mark + '">' + mark(el.dataset.mark) + '<b>' + esc(nameOf(el)) + '</b>' + (el.dataset.mark === 'ok' ? '' : '<span>' + esc(el.dataset.word) + '</span>') + '</button>').join(''));
        put(E.room, 'also', list.length ? '' : null);
        if (was !== !!list.length) E.again();
    }
    const nameOf = (el) => (el.dataset.node === 'pc' ? 'Server PC' : (q('strong', el) || {}).textContent || '');

    // A long reason: its first sentence stays, the rest opens. The words are the product's, they are only put in two pieces
    function pieces() {
        qa('.mt-go-why', E.dock).forEach((p) => {
            if (q('.rm-rest', p) || p.firstElementChild) return;
            const cut = /^(.+?[.!?])\s+(?=[A-Z])/.exec(p.textContent.trim());
            if (!cut || p.textContent.length < 120) return;
            const rest = document.createElement('span');
            rest.className = 'rm-rest';
            rest.textContent = ' ' + p.textContent.trim().slice(cut[0].length);
            p.replaceChildren(cut[1], rest, make('<button type="button" class="rm-rest-b">More</button>'));
        });
    }
    // a dock that still has more than it can show gets a soft edge above its foot
    function edge() {
        const box = E.dock.firstElementChild;
        put(E.dock, 'over', E.mode === 'wide' && box.scrollHeight - box.scrollTop - box.clientHeight > 4 ? '' : null);
    }
    // in a low window the opened causes would stand behind the foot of the dock
    function showCauses() {
        const adv = q('.mt-known .mt-adv', E.dock), box = E.dock.firstElementChild;
        if (E.open && adv && E.mode === 'wide') box.scrollTop += Math.max(0, adv.getBoundingClientRect().bottom + 60 - box.getBoundingClientRect().bottom);
        edge();
    }

    // The dock beside the picture has a fixed height. Too much in it: long reasons fold. Room left: a little more air, and
    // with a lot of room the possible causes open by themselves, as long as nobody closed them
    function fitDock() { fill(); edge(); }
    function fill() {
        const box = E.dock.firstElementChild, local = q('#mt-local'), causes = (on) => { put(E.dock, 'causes', on ? '' : null); if (E.causes.getAttribute('aria-expanded') !== String(on)) E.causes.setAttribute('aria-expanded', String(on)); };
        const step = local && !local.hidden ? q('.mt-local-do', local) || q('.mt-local-top', local) : null;
        if (step) { if (step.nextElementSibling !== E.moreLocal && step.nextElementSibling) step.after(E.moreLocal); } else E.moreLocal.remove();
        pieces();
        put(E.dock, 'tight', E.mode === 'phone' ? '1' : null);
        put(E.dock, 'air', null);
        if (E.mode !== 'wide' || !box.clientHeight) return causes(E.open === true);
        const foot = q('.mt-fault:not([hidden]) .mt-fault-foot', box), last = foot && foot.offsetParent && foot.previousElementSibling, adv = q('.mt-known .mt-adv', box), full = () => box.scrollHeight > box.clientHeight + 1;
        if (full()) { ['1', '1 2', '1 2 3', '1 2 3 4', '1 2 3 4 5'].some((level) => { put(E.dock, 'tight', level); return !full(); }); return causes(E.open === true); }
        const free = () => (last ? foot.getBoundingClientRect().top - last.getBoundingClientRect().bottom + (adv ? adv.offsetHeight : 0) : 0);
        if (free() > 130 + (E.open && adv ? adv.scrollHeight : 0)) put(E.dock, 'air', '');
        // not while the incident is still being read: its next step may need the room
        causes(E.open === undefined ? !!adv && !!q('.mt-go-q', box) && free() > 150 && free() > adv.scrollHeight + 24 : E.open);
    }

    // ---- the line under the answer: only the sentences that stand nowhere else on the page --------------------------
    const flat = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.]$/, '');
    function paintSay(open) {
        const box = q('#mt-band .mt-band-text'), own = box && q('span', box);
        if (!own) return;
        const dock = open ? flat(q('.mt-fault', E.dock) ? q('.mt-fault', E.dock).textContent : '') : '', words = Object.fromEntries(qa('#mt-map .mt-node').map((el) => [el.dataset.node, el.dataset.word]));
        const told = (t) => {
            const fix = /^the fix "(.+?)" waits/i.exec(t);
            if (fix) return dock.includes(flat(fix[1]));
            if (dock && dock.includes(flat(t))) return true;
            const n = /^(\d+) tablets? (is|are) online\.$/i.exec(t);
            if (n) return words.tablets === n[1] + ' online';
            return /^email is not set up\.$/i.test(t) && words.email === 'Not set up';
        };
        const all = own.textContent.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"])/).filter(Boolean), left = all.filter((t) => !told(t));
        // a link in the line stays the product's own
        put(box, 'say', own.firstElementChild || left.length === all.length ? null : left.join(' '));
        if (box.dataset.say === undefined && !own.firstElementChild && left.length !== all.length) box.dataset.say = '';
    }

    // ---- the camera, the names and the fault sign -------------------------------------------------------------------
    // one box for each line of text, so the picture may come up beside a short line
    function textBoxes(room) {
        const out = [], up = (v, n) => Math.ceil(v / n) * n, add = (r, wide) => { if (r.width > 1 && r.height > 1) out.push({ l: Math.floor(r.left - room.left), t: Math.floor(r.top - room.top), r: up(r.right - room.left, wide || 1), b: Math.ceil(r.bottom - room.top) }); };
        const lines = (el, wide) => { if (!el || !el.offsetParent) return; const range = document.createRange(); range.selectNodeContents(el); Array.from(range.getClientRects()).forEach((r) => add(r, wide)); };
        const text = q('#mt-band .mt-band-text'), strong = text && q('strong', text), own = text && q('span', text);
        lines(q('.mt-tagline', E.text)); lines(q('.mt-title h2', E.text)); qa('.rm-half', E.answer).forEach((el) => { lines(q('b', el)); if (el.offsetParent) add(el.firstElementChild.getBoundingClientRect()); }); if (!E.answer.offsetParent) lines(strong);
        if (text && text.dataset.say) { const r = text.getBoundingClientRect(); add({ left: r.left, right: Math.min(r.right, r.left + wide(text.dataset.say, 400, 15)), top: r.top, bottom: r.bottom, width: 9, height: r.height }, 40); } else if (text && text.dataset.say === undefined) lines(own, 40);
        if (E.facts.parentElement === E.text) lines(E.facts);
        [q('#mt-band-act'), q('#mt-pill')].forEach((el) => { if (el && el.offsetParent) add(el.getBoundingClientRect()); });
        if (E.acts.isConnected && !('dock' in E.room.dataset && E.mode === 'wide')) add(E.acts.getBoundingClientRect(), 8);
        return out.filter((b) => b.b > 0 && b.t < E.stage.clientHeight && b.l < E.stage.clientWidth).map((b) => ({ l: Math.max(0, b.l), t: Math.max(0, b.t), r: b.r, b: b.b }));
    }
    function wide(text, weight, size) {
        const c = E.pen || (E.pen = document.createElement('canvas').getContext('2d'));
        c.font = weight + ' ' + size + 'px ' + getComputedStyle(E.room).fontFamily;
        return Math.ceil(c.measureText(text).width) + 2;
    }

    // the answer is as wide as its longest line, not as wide as the room would allow
    function snug() {
        qa('.rm-half b', E.answer).forEach((b) => {
            const range = document.createRange();
            b.style.maxWidth = '';
            range.selectNodeContents(b);
            const r = Array.from(range.getClientRects());
            if (r.length) b.style.maxWidth = Math.ceil(Math.max(...r.map((x) => x.right)) - Math.min(...r.map((x) => x.left))) + 1 + 'px';
        });
    }

    function place() {
        const w = E.scene.clientWidth, h = E.scene.clientHeight;
        if (!w || !h) return;
        snug();
        const phone = E.mode === 'phone', room = E.stage.getBoundingClientRect(), keepOut = textBoxes(room);
        const nodes = phone ? [] : qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone'));
        // a name that somebody points at shows its word and is wider for a moment: that moves nothing
        E.size = E.size || {};
        const sizes = {};
        nodes.forEach((el) => {
            const id = el.dataset.node, key = [el.dataset.mark, el.dataset.word, 'dim' in el.dataset, 'loud' in el.dataset, 'signed' in el.dataset, E.mode].join('|'), has = E.size[id];
            if (!has || has.key !== key || !el.matches(':hover, :focus-visible')) E.size[id] = { key, w: el.offsetWidth, h: el.offsetHeight };
            // beside the plate of 40 px the name is a little lower than the plate, so it keeps air to the parts around it
            sizes[id] = { w: E.size[id].w, h: E.size[id].h + ('signed' in el.dataset ? 8 : 0) };
        });
        const key = JSON.stringify([w, h, keepOut, sizes, E.focus, E.plate, E.state]);
        if (E.key === key) return;
        E.key = key;
        const scene = q('.rs-cam', E.scene) ? drawing() : null, plate = E.plate, gets = Object.keys(sizes).filter((id) => E.state[id] === 'expect');
        // Another set of parts that get nothing is another picture: the drawing keeps its camera for the same width and height,
        // so a hundredth of a pixel makes it look again
        const shot = scene && safe(() => shoot(scene, { w, h: h + gets.length / 100, keepOut, focus: E.focus, must: Object.keys(sizes).filter((id) => !['ok', 'unwatched', 'off', 'closed'].includes(E.state[id])), sign: plate || undefined }, sizes, phone), null), cam = shot && shot.cam;
        if (cam) q('.rs-cam', E.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
        // quiet parts that would lie behind the words step out of the picture, and so does a part of which only a thin edge would show
        const edge = (id) => { const b = id && id !== 'pc' && id !== E.bad && id !== E.focus && safe(() => scene.box(cam, id), null); return !!b && Math.max(0, Math.min(w, b.x + b.w) - Math.max(0, b.x)) * Math.max(0, Math.min(h, b.y + b.h) - Math.max(0, b.y)) < b.w * b.h * 0.12; };
        if (cam) qa('.rs-cam [data-part], .rs-cam [data-e]', E.scene).forEach((el) => el.classList.toggle('is-out', (!!cam.out && cam.out.includes(el.dataset.part || el.dataset.e)) || edge(el.dataset.part)));
        const at = shot ? shot.at : phone ? {} : plain(sizes, { w, h, keepOut });
        // A quiet name that stands closer to another part would name the wrong one, and in a low picture its line across
        // the drawing covers more than it says: such a name is left out
        if (cam && !phone) Object.keys(at).forEach((id) => {
            if (!at[id] || !['ok', 'unwatched', 'off'].includes(E.state[id])) return;
            const p = at[id], s = sizes[id], far = (o) => { const b = safe(() => scene.box(cam, o), null); return b ? Math.hypot(Math.max(0, b.x - p.x - s.w, p.x - b.x - b.w), Math.max(0, b.y - p.y - s.h, p.y - b.y - b.h)) : Infinity; };
            const own = far(id);
            if ((p.line && h < 380) || (own > 16 && Object.keys(sizes).some((o) => o !== id && far(o) + 4 < own))) delete at[id];
        });
        nodes.forEach((el) => {
            const id = el.dataset.node, b = !at[id] && cam ? scene.box(cam, id) : null;
            // a name without a free place steps aside: it is still a button, and its part is still in the drawing
            put(el, 'lost', at[id] ? null : '');
            const near = (v, max) => Math.max(4, Math.min(max - 4, v)), p = at[id] || (b && { x: near(b.x, w - E.size[id].w), y: near(b.y, h - E.size[id].h) });
            if (!p) return;
            el.style.setProperty('--rx', Math.round(p.x));
            el.style.setProperty('--ry', Math.round(p.y) + (at[id] && 'signed' in el.dataset ? 4 : 0));
        });
        write(E.leads, cam ? nodes.map((el) => lead(el.dataset.node, at[el.dataset.node], sizes, cam, 'dim' in el.dataset)).join('') : '');
        const sign = cam && plate ? safe(() => scene.sign(cam, plate), null) : null;
        if (sign) q('.room-mark', E.sign).dataset.mark = E.state[plate];
        E.sign.hidden = !sign;
        if (sign) E.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y) + 'px)';
        miss('lost', (id) => phone || !!at[id]);
    }

    // the camera, then the names. The drawing keeps the sign of a fault and the name of its part together as one unit
    function shoot(scene, area, sizes, phone) {
        // the picture may come up beside a short line of the answer, the names keep off the whole answer
        const r = q('#mt-band').getBoundingClientRect(), o = E.stage.getBoundingClientRect(), band = { l: Math.max(0, r.left - o.left), t: Math.max(0, r.top - o.top), r: r.right - o.left, b: r.bottom - o.top };
        const names = band.b > 0 && band.t < area.h ? [band] : null, cam = scene.fit({ ...area, sizes, names, small: phone && !area.focus });
        // a name right beside a line reads as its next word, so the names keep a little more distance than the picture
        const air = area.keepOut.map((b) => ({ l: Math.max(0, b.l - 16), t: Math.max(0, b.t - 4), r: b.r + 16, b: b.b + 4 }));
        return { cam, at: phone ? {} : scene.place(cam, sizes, { ...area, names, keepOut: air }) };
    }
    // a line to the part, only for a name that found no place at its part
    function lead(id, p, sizes, cam, dim) {
        if (!p || !p.line) return '';
        const b = drawing().box(cam, id), s = sizes[id], l = p.x, t = p.y, r = l + s.w, m = t + s.h, near = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const x2 = near((l + r) / 2, b.x + b.w * 0.3, b.x + b.w * 0.7), y2 = near((t + m) / 2, b.y + b.h * 0.3, b.y + b.h * 0.7), x1 = near(x2, l, r), y1 = near(y2, t, m);
        return `<path${dim ? ' data-dim' : ''} d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
    }
    // without the drawing the names still stand apart from each other, in the columns and rows of the product
    function plain(sizes, { w, h, keepOut }) {
        const cols = safe(() => MT_COLS, {}), rows = safe(() => MT_ROWS, []), out = {}, top = Math.max(0, ...keepOut.map((k) => k.b)) + 24, X = { a: 0.02, k: 0.26, d: 0.5, o: 0.74 };
        Object.keys(cols).forEach((c) => cols[c].forEach((id) => { const r = rows.findIndex((x) => x.includes(id)); out[id] = { x: Math.min(32 + X[c] * w, w - (sizes[id] ? sizes[id].w : 150) - 12), y: top + (r * (h - top - 20)) / 3 }; }));
        return out;
    }

    // ---- the parts as a list, on a phone: the same buttons, the one with the fault first -----------------------------
    function paintParts() {
        if (E.mode !== 'phone') return;
        const FIRST = ['fault', 'look', 'expect', 'back'], rank = (s) => (FIRST.indexOf(s) + 1 || 9);
        const list = qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone') && (el.dataset.node !== 'pc' || E.state.pc === 'fault' || E.state.pc === 'look')).map((el) => { const id = el.dataset.node, [s, word] = (E.then && E.then.parts[id]) || [el.dataset.mark, el.dataset.word]; return { id, s, word, name: nameOf(el) }; });
        // the four steps of the visit stand right above
        list.sort((a, b) => rank(a.s) - rank(b.s));
        write(E.parts, list.map((p) => '<li><button type="button" data-part="' + p.id + '" data-mark="' + p.s + '">' + mark(p.s) + '<span><b>' + esc(p.name) + '</b>' + esc(p.word) + '</span></button></li>').join(''));
    }

    // ---- the strip: only what the page has: the line of the checks, the incidents and the feedback of the past days ---
    function paintStrip() {
        const box = q('.rm-line', E.strip), W = box.clientWidth, past = safe(() => (mt.play && mt.play.to ? mt.play.to : null), null), now = past || Date.now(), from = now - DAY;
        if (!W) return;
        const at = (t) => ((t - from) / DAY) * 100, px = (t) => ((t - from) / DAY) * W, out = [], said = [];
        const line = safe(() => (mt.overview && typeof mt.overview.line.blocks === 'string' ? mt.overview.line : null), null);
        // A block of 3 hours has one colour, also when its newest check is long ago. The line stops at that check: nothing is
        // known about the time after it
        const newest = safe(() => Date.parse(mt.overview.lastRun.at), NaN), until = Number.isFinite(newest) && px(now) - px(newest) > 2 ? newest : now;
        const begin = line ? Date.parse(line.from) : NaN, since = line && line.since ? Date.parse(line.since) : NaN;
        // one stretch for each run of blocks with the same answer. A block with no answer stays "nothing recorded"
        const parts = [];
        const add = (k, a, b) => { a = Math.max(a, from); b = Math.min(b, now); if (b <= a) return; const last = parts[parts.length - 1]; if (last && last.k === k && a - last.b < 1000) last.b = b; else parts.push({ k, a, b }); };
        if (Number.isFinite(begin) && line.blockMs > 0) {
            const first = Number.isFinite(since) ? since : now;
            Array.from(line.blocks).forEach((c, i) => {
                const a = begin + i * line.blockMs, b = a + line.blockMs, k = { o: 'ok', w: 'warn', d: 'bad' }[c] || 'none';
                if (k === 'none' || first >= b) add('none', a, b);
                else { add('none', a, Math.max(a, first)); add(k, Math.max(a, first), Math.min(b, until)); add('none', Math.max(a, until), b); }
            });
        } else add('none', from, now);
        parts.forEach((p) => out.push('<i class="rm-seg" data-k="' + p.k + '" style="left:' + at(p.a).toFixed(3) + '%;width:' + (((p.b - p.a) / DAY) * 100).toFixed(3) + '%"></i>'));
        // a small line every 3 hours
        for (let t = new Date(from).setMinutes(0, 0, 0) + HOUR; t < now; t += HOUR) {
            const h = new Date(t).getHours();
            if (h % 3 || px(t) < 14 || W - px(t) < 8) continue;
            out.push('<i class="rm-notch" style="left:' + at(t).toFixed(3) + '%"></i>');
        }
        out.push('<span class="rm-hour" data-now>now</span>');
        // The incidents, each from its start to its end or to now. The one the answer and the dock are about only says
        // since when. One that the newest check did not find any more ends at the last time it was found
        const main = safe(() => String(mi.faultId || mt.band.v.incidentId || ''), ''), beside = 'dock' in E.room.dataset && E.mode === 'wide';
        const list = safe(() => incidentsList, []).filter((i) => i && !i.test && i.verdict !== 'false-alarm').map((i) => {
            const a = Date.parse(i.opened_at), done = i.status === 'resolved', lost = done && safe(() => miEndUnknown(i), false), gone = !done && !!over(i), b = done ? Date.parse(i.resolved_at) : gone ? Date.parse(i.last_seen_at) : now;
            return { id: String(i.id), a, b: Number.isFinite(b) ? b : a, done, lost, gone, me: beside && !gone && String(i.id) === main, k: i.severity === 'critical' ? 'bad' : 'look', name: safe(() => incidentText(String(i.title || '')), String(i.title || '')).replace(/\s*\([^)]*\)\s*$/, '') };
        }).filter((i) => Number.isFinite(i.a) && i.b >= from).sort((x, y) => x.a - y.a);
        const taken = [];
        E.since = new Set();
        const free = (a, b) => a >= 0 && b <= W && taken.every(([c, d]) => b + 16 < c || a > d + 16);
        // The red blocks come last, so a fault is never under something smaller. The words go first to the incident of the
        // answer, then to what is still open, then to the newest
        const draw = (i) => out.push('<i class="rm-block" data-k="' + i.k + '" style="left:min(' + at(Math.max(i.a, from)).toFixed(3) + '%,calc(100% - 6px));width:' + (((i.b - Math.max(i.a, from)) / DAY) * 100).toFixed(3) + '%"></i>');
        ['look', 'bad'].forEach((k) => list.filter((i) => i.k === k).forEach(draw));
        const first = (i) => (i.id === main ? 2 : 0) + (i.done || i.gone ? 0 : 1);
        list.slice().reverse().sort((x, y) => first(y) - first(x)).forEach((i) => {
            const a = Math.max(i.a, from), when = i.a < from ? 'since before' : 'since ' + clock(i.a), full = i.name + (i.gone ? ' from ' + clock(i.a) + ', last found ' + clock(i.b) : i.done ? '' : ' ' + when);
            const text = i.me ? when : i.gone ? i.name + ', last found ' + clock(i.b) : i.lost ? i.name + ', end not known' : full, w = wide(text, 600, 13), x = px(a), end = Math.max(px(i.b), x + 6);
            // the upright line is the end, so an end that nobody knows gets none
            if ((i.done && !i.lost) || i.gone) out.push('<i class="rm-tick" style="left:' + at(i.b).toFixed(3) + '%"></i>');
            const spot = [x, end - w, W - w].find((s) => free(s, s + w));
            if (spot !== undefined) { taken.push([spot, spot + w]); if (!i.done && !i.gone && i.a >= from) E.since.add(i.id); out.push('<span class="rm-say" data-k="' + i.k + '" style="' + (spot + w > W - 2 ? 'right:0' : 'left:' + ((spot / W) * 100).toFixed(3) + '%') + '">' + esc(text) + '</span>'); }
            said.push(full + (i.lost ? ', last failed check ' + clock(i.b) + ', its end is not known' : i.done ? ', ended ' + clock(i.b) : ''));
        });
        // Lime is a real event: one dot for each feedback. The page holds only the newest ones (RF_LIMIT), so a full list says
        // where it begins. The playback has the feedback of its own 24 hours
        const old = E.then && safe(() => mt.play.data, null), read = old ? Array.isArray(old.journeys) : safe(() => rf.loaded && !rf.failed, false);
        const all = !read ? [] : old ? safe(() => maintenancePlayback.journeyTimes(old, from, now), []) : safe(() => Array.from(rf.traces.values()).map((t) => Date.parse(t.received_at)), []);
        const dots = all.filter((t) => t >= from && t <= now), full = !old && dots.length > 0 && dots.length === all.length && all.length >= safe(() => RF_LIMIT, Infinity), part = 'newest ' + dots.length + ' feedback';
        dots.forEach((t) => out.push('<i class="rm-dot" style="left:' + at(t).toFixed(3) + '%"></i>'));
        // the stretch with nothing in it says so once, in words
        const none = parts.filter((p) => p.k === 'none').sort((x, y) => y.b - y.a - (x.b - x.a))[0];
        if (none) {
            const last = none.b >= now - 1000, texts = !line ? ['Not known: the checks could not be read', 'Not known'] : none.a > from + 1000 ? ['Nothing recorded from ' + clock(none.a) + ' to ' + clock(none.b), 'Nothing recorded'] : last ? ['Nothing recorded in these 24 hours', 'Nothing recorded'] : ['Recorded since ' + clock(none.b)];
            // "Recorded since" stands where the recording begins, or ends there when the other side has no room
            const starts = /^Recorded since/.test(texts[0]), w = wide(texts[0], 400, 13), x = starts ? [px(none.b), px(none.b) - w - 6, 0].find((l) => free(l, l + w)) : Math.max(px(none.a), 0), text = x === undefined ? null : texts.find((t) => free(x, x + wide(t, 400, 13)));
            if (text) { taken.push([x, x + wide(text, 400, 13)]); out.push('<span class="rm-say" style="left:' + ((x / W) * 100).toFixed(3) + '%">' + esc(text) + '</span>'); }
            said.unshift(texts[0]);
        }
        const gap = parts[parts.length - 1];
        if (line && gap && gap.k === 'none' && gap !== none && until < now) said.push('No check since ' + clock(until));
        if (full) { const x = px(Math.min(...dots)), w = wide(part, 400, 13), spot = [x, W - w].find((l) => free(l, l + w)); if (spot !== undefined) out.push('<span class="rm-say" style="left:' + ((spot / W) * 100).toFixed(3) + '%">' + part + '</span>'); }
        if (dots.length) said.push(full ? 'Only the ' + part + ', older ones are not drawn' : dots.length + ' feedback'); else if (!read) said.push('The feedback could not be read');
        write(box, out.join(''));
        const label = 'The last 24 hours. ' + said.join('. ') + '.';
        if (box.getAttribute('aria-label') !== label) box.setAttribute('aria-label', label);
        put(box, 'play', safe(() => mtTwinCanReplay() && mtHasGl(), false) ? '' : null);
    }
    // The rows of the feed. An open incident tells its fix in the dock and its time on the strip, so its row is only its name.
    // The checks of today say which one is missing, in the sentence the product has for it
    function paintFeed() {
        const gaps = missing(), named = (why) => gaps.filter((m) => (m.why === 'not-set-up') === why).map((m) => safe(() => maintenanceVerdict.NAME[m.step], m.step)), rest = [named(false).join(' and ') + ' could not be checked', named(true).join(' and ') + ' is not set up'].filter((t) => !t.startsWith(' ')).join('. ');
        qa('#mt-feed-list .mt-row').forEach((el) => {
            const tx = q('.mt-row-tx', el), at = q('time', el);
            if (!tx) return;
            const sum = /^(\d+) of (\d+) checks passed$/.exec((q('b', tx) || {}).textContent || ''), own = el.dataset.kind === 'bad' && el.dataset.inc && at, told = own && E.since.has(String(el.dataset.inc));
            const less = sum && !el.dataset.inc && at && /could not be checked[.]?$/.test(tx.textContent.trim()) && gaps.length === sum[2] - sum[1];
            put(tx, 'when', less ? at.textContent + '. ' + rest : own && !told ? 'Since ' + at.textContent : null);
            put(tx, 'only', told ? '' : null);
            // "(2 checks in a row)" stands under "What was found"
            put(tx, 'name', told && q('.mt-known .mt-flag', E.dock) ? q('b', tx).textContent.replace(/\s*\([^)]*\)\s*$/, '') : null);
        });
    }

    // The lower edge of the window cuts no part of the page: what would be cut begins right below it
    function fold() {
        const list = [E.mode === 'low' && !E.slim && q('.mt-known', E.dock), E.slim && E.visit, E.mode === 'low' && E.stage, E.strip, E.pc, q('#mt-feed'), q('#mt-ahead')].filter(Boolean);
        list.forEach((el) => { el.style.marginTop = ''; });
        if (E.mode === 'phone' || E.mode === 'wide') return;
        list.forEach((el) => {
            const r = el.getBoundingClientRect(), top = r.top + scrollY;
            if (r.height && r.height < innerHeight && top < innerHeight && top + r.height > innerHeight + 1) el.style.marginTop = Math.ceil(innerHeight - top) + 'px';
        });
    }

    // The menu beside the page ends after a whole line too. An arrow at its foot says that it goes on
    function fitMenu() {
        const menu = q('#admin-sidebar');
        if (!menu) return;
        menu.style.maxHeight = '';
        put(menu, 'more', null);
        if (innerWidth <= 1024 || menu.scrollHeight <= menu.clientHeight + 1) return;
        const top = menu.getBoundingClientRect().top - menu.scrollTop, room = menu.clientHeight - 28;
        const ends = qa('.nav-item, .nav-group-toggle', menu).filter((el) => el.offsetParent).map((el) => el.getBoundingClientRect().bottom - top).filter((v) => v <= room);
        if (!ends.length) return;
        put(menu, 'more', '');
        menu.style.maxHeight = Math.ceil(Math.max(...ends)) + 28 + 'px';
    }

    // the playback of the product needs its 3D view
    const mtHasGl = () => { if (E.gl === undefined) E.gl = safe(() => mtHasWebGL(), false); return E.gl; };

    // A saved moment: the states that the product paints for it, for the list of the phone. The 3D view reads the same moment
    // itself. null while the page shows now
    function saved() {
        const p = safe(() => mt.play, null);
        if (!p || !p.data || !Number.isFinite(p.t)) return null;
        if (E.then && E.then.data === p.data && E.then.t === p.t) return E.then;
        const m = safe(() => maintenancePlayback.model(p.data, p.t, { tones: typeof mtIncidentTones === 'function' ? mtIncidentTones : null }), null);
        if (!m) return null;
        const none = { back: new Set(), old: new Set(), late: {} }, parts = Object.fromEntries(Object.keys(m.nodes).map((id) => [id, stateOf(id, m.nodes[id], none)])), wall = m.twin.parts.tree;
        // the wall has its saved words in the 3D part of the model only: "Not recorded then", "No screen seen yet"
        if (wall && wall.s === 'off' && !/^not monitored/i.test(wall.sub)) parts.tree = ['unknown', wall.sub];
        const cards = safe(() => maintenanceVerdict.cards(m.state.o, { now: p.t }), []), steps = Object.fromEntries(cards.map((c) => [c.key, /^Not (known|checked)/.test(c.text) ? ['unknown', maintenancePlayback.NOT_SAVED] : [/not set up/i.test(c.text) ? 'off' : STEP[c.s] || 'unknown', c.text]]));
        return { data: p.data, t: p.t, parts, steps };
    }

    // ---- the 3D view in the place of the drawing, and the playback of the product in the strip ------------------------
    function paintTwin(three) {
        const twin = safe(() => mt.twin, null), box = q('.mt-play'), large = q('#mt-twin-large'), foot = q('.mt-twin-foot');
        // A past moment: a dashed frame around the room and a plain sentence in the place of the answer, so nobody reads it as
        // now. Without a saved moment the picture is of now, and the line says why
        const p = three ? safe(() => mt.play, null) : null;
        if (p) {
            const t = E.then && E.then.t, why = ((q('.mt-play-say') || {}).textContent || '').trim();
            const text = t ? 'You are looking at ' + (Date.now() - t > DAY - HOUR ? safe(() => mtPlayClock(t), clock(t)) : clock(t)) : why && !/^Loading/.test(why) ? why : 'Reading the saved moments';
            if (q('b', E.past).textContent !== text) q('b', E.past).textContent = text;
        } else if (!E.asks) E.want = null;
        E.past.hidden = !p;
        if (three && twin) {
            const keep = [q('.mt-tagline', E.text), q('.mt-title h2', E.text), ...qa('.rm-half', E.answer), q('#mt-band .mt-band-text'), q('#mt-band-act'), foot, E.past, E.facts, E.acts, q('.mt-play-inc')].filter((el) => el && el.offsetParent && E.room.contains(el) && !E.dock.contains(el));
            safe(() => twin.setAvoid(keep));
            // The 3D view paints the same states as the names here, "Working again" too. At a saved moment it drops these signs
            // and paints the moment itself, so all of them are sent each time, and the camera leaves the fault of today
            Object.keys(E.state).forEach((id) => safe(() => twin.setSign(id, E.state[id])));
            const near = (!E.then && E.focus) || '';
            if (E.near !== near) { E.near = near; safe(() => twin.focus(near || null)); }
            // which names the camera shows is known when it has arrived
            if (!E.seen) { E.seen = true; safe(() => twin.onView(E.again)); }
            const shown = new Set(qa('#mt-twin .lab[data-part]:not([hidden], .is-out)').map((el) => safe(() => MT_TWIN_PART[el.dataset.part], '') || 'tablets'));
            miss('far', (id) => shown.has(id));
        } else E.near = undefined;
        if (box && large && foot) { const home = large.open ? foot : E.strip; if (box.parentElement !== home) move(() => home.append(box)); }
    }

    // ---- the server PC: the readings that the page shows on its map --------------------------------------------------
    // One high reading is no fault: how high and how long is decided by the detectors and by the disk check of the product,
    // with the limits that a System Admin set. So the sign comes from them and never from the number
    function paintPc() {
        const NAME = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', disk: 'Disk' }, KEY = { cpu: 'cpu', memory: 'mem', gpu: 'gpu' }, sign = {};
        const flag = (k, bad) => { if (k && sign[k] !== 'fault') sign[k] = bad ? 'fault' : 'look'; };
        const disk = safe(() => mt.health.find((c) => c.key === 'disk').status, '');
        if (['warn', 'down'].includes(disk)) flag('disk', disk === 'down');
        safe(() => miOpen(), []).forEach((i) => { if (!i.test && !over(i) && safe(() => MI_PC.includes(i.detector), false)) flag(i.detector === 'disk' ? 'disk' : KEY[i.subject], i.severity === 'critical'); });
        // a load above its limit without an incident: the check does not say which of the two it is
        const load = !sign.cpu && !sign.mem && loadOnly() ? 'look' : null;
        put(E.pc, 'load', load);
        write(q('h3', E.pc), 'Server PC' + (load ? '<span class="rm-word">' + mark(load) + WORD.look + '</span>' : ''));
        write(q('.rm-pc-row', E.pc), Object.keys(NAME).map((k) => {
            const b = q('#mt-map .mt-hw[data-k="' + k + '"] b'), n = b ? parseInt(b.dataset.v || b.textContent, 10) : NaN, known = Number.isFinite(n), s = sign[k];
            return '<div' + (s ? ' data-mark="' + s + '"' : '') + '><dt>' + NAME[k] + '</dt><dd' + (known ? '' : ' data-none') + '>' + (known ? n + '%' : 'Not known') + '</dd>' +
                (known ? '<span class="rm-bar" aria-hidden="true"><u style="width:' + n + '%"></u></span>' : '<span class="rm-bar" data-none aria-hidden="true"></span>') + (s ? '<span class="rm-word" title="' + WORD[s] + '">' + mark(s) + WORD[s] + '</span>' : '') + '</div>';
        }).join(''));
    }

    // The colours of Style & Theme Settings come as a style with "important" on many texts. The look brings its own, so that
    // style rests. The product switches it on again after a change in <head> or of the mode: the watch puts it back to rest
    // before anything is drawn
    function hush() {
        const own = q('#dynamic-theme-styles');
        if (!own) return;
        if (own.media !== 'not all') own.media = 'not all';
        if (own === E.theme) return;
        E.theme = own;
        E.rest = E.rest || new MutationObserver(hush);
        E.rest.observe(own, { attributes: true, attributeFilter: ['media'] });
    }

    // The header has its state on every page, the room only once the Maintenance page was built by the product. That may be
    // long before or long after this script comes, so it looks at once and then at every change inside that page, until the
    // room stands. One step that fails is written to the console and stops no other step
    const step = (fn) => { try { return fn(); } catch (error) { console.error('room:', error); return undefined; } };
    function start() {
        const dot = q('#mt-status'), page = q('#maintenance-page');
        E.scene = document.createElement('div');
        step(hush);
        new MutationObserver(hush).observe(document.head, { childList: true });
        if (dot) new MutationObserver(() => step(paintStates)).observe(dot, { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'hidden'] });
        if (dot && q('#incidents-nav-badge')) new MutationObserver(() => step(paintStates)).observe(q('#incidents-nav-badge'), { attributes: true, attributeFilter: ['hidden'] });
        step(arrange);
        window.addEventListener('resize', () => arrange());
        // the shortcut is not printed in the field any more, so the field says it to the mouse
        const find = q('#nav-search'), menu = q('#admin-sidebar');
        if (find && !find.title) find.title = 'Ctrl K';
        if (menu) {
            step(fitMenu);
            menu.addEventListener('click', () => requestAnimationFrame(fitMenu));
            window.addEventListener('resize', fitMenu);
            new MutationObserver(fitMenu).observe(menu, { subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
        }
        step(paintStates);
        let watch = null;
        const look = () => {
            if (!step(build)) return;
            if (watch) watch.disconnect();
            step(paint);
        };
        watch = new MutationObserver(look);
        watch.observe(page || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        look();
    }
    window.roomLook = { paint: () => paint(), isCut, E };
    start();
})();
// <Jun Kai end>
