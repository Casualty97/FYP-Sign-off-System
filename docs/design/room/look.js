// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The look "room". This script moves the parts of the Maintenance page into the room, follows the states the product
// paints and shows them as one shape and one word. It asks the server nothing and changes no text of the product: the
// drawing comes from roomScene (scene.js), the numbers from the elements and lists the page already has.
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
    const E = {};
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });

    // ---- the states -------------------------------------------------------------------------------------------------
    // what the newest check says about an open incident: '' it is there, 'gone' or 'fixed' it was not found any more, 'old'
    const over = (inc) => safe(() => miOver(inc), '');
    // the parts whose newest check passed while their incident is still open
    const backParts = () => safe(() => new Set(miOpen().filter((i) => !i.test && ['gone', 'fixed'].includes(over(i))).map(miPartOf)), new Set());
    function partState(id, el, back) {
        const s = el.dataset.s, k = el.dataset.k, line = (q('.mt-n-line', el) || {}).textContent || '';
        if (el.classList.contains('is-busy')) return ['check', WORD.check];
        if (k === 'expected') return ['expect', line || WORD.expect];
        if (k === 'unknown') return ['unwatched', WORD.unwatched];
        if (s === 'fail') return ['fault', WORD.fault];
        // the reason in the words of the product, when it has a short one: "Slow, 611 ms", "CPU 91%, memory 24%"
        if (s === 'warn') return ['look', [line, el.title].find((t) => t && t.length < 27 && t !== WORD.look && !/^(\d+ )?faults? open$/i.test(t)) || WORD.look];
        if (s === 'closed') return ['closed', WORD.closed];
        if (s !== 'ok') return line === 'Not set up' || line === WORD.off ? ['off', line] : ['unknown', WORD.unknown];
        if (back.has(id)) return ['back', WORD.back];
        return ['ok', id === 'tablets' && /^\d+ online$/.test(line) ? line : WORD.ok];
    }
    const TOP = { ok: 'ok', warn: 'look', fault: 'fault', fixing: 'check', checking: 'check', meant: 'closed', off: 'unknown' };
    const STEP = { ok: 'ok', warn: 'look', fail: 'fault', closed: 'closed', idle: 'unknown' };
    const ROW = { ok: 'ok', person: 'ok', fix: 'back', look: 'look', bad: 'fault', test: 'unwatched' };

    // the shape of a row follows its incident: an open one that is critical is a fault, any other open one needs a look
    function rowState(el, inc) {
        if (el.dataset.kind === 'bad') return !inc || inc.severity === 'critical' ? 'fault' : 'look';
        if (el.dataset.kind === 'look' && inc) return ['gone', 'fixed'].includes(over(inc)) ? 'back' : 'unknown';
        return ROW[el.dataset.kind] || 'unwatched';
    }

    // a rail is cut when the broken part brings nothing to the part at its end. edge: { user, provider }, state: the marks by
    // part, bad: the broken part or null. Also for other pages: roomLook.isCut
    const isCut = (edge, state, bad) => state[edge.user] === 'expect' && (!bad || edge.provider === bad);

    function paintStates() {
        const back = backParts(), band = q('#mt-band'), dot = q('#mt-status');
        const again = safe(() => mt.band.v.back === true, false);
        if (band) put(band, 'mark', again && ['ok', 'fixing'].includes(band.dataset.s) ? 'back' : TOP[band.dataset.s] || 'unknown');
        // the word of the state stands in the header and at the part, so the answer does not say it a third time
        const pill = q('#mt-pill');
        if (pill && band) put(pill, 'told', ((q('#mt-pill-word') || {}).textContent || '').trim().toLowerCase() === (WORD[band.dataset.mark] || '').toLowerCase() ? '' : null);
        if (dot) {
            const s = /is back up$/.test((q('#mt-status-word') || {}).textContent || '') ? 'back' : TOP[dot.dataset.s] || 'unknown';
            put(dot, 'mark', s); put(dot, 'word', WORD[s]);
        }
        qa('#mt-steps .mt-step').forEach((el) => {
            const none = el.dataset.s === 'idle' && /not set up/i.test((q('.mt-step-line', el) || {}).textContent || '');
            put(el, 'mark', el.classList.contains('is-busy') ? 'check' : none ? 'off' : STEP[el.dataset.s] || 'unknown');
        });
        qa('#mt-feed-list .mt-row').forEach((el) => {
            put(el, 'mark', rowState(el, el.dataset.inc ? safe(() => miIncident(el.dataset.inc), null) : null));
        });
        E.state = {};
        qa('#mt-map .mt-node').forEach((el) => {
            const id = el.dataset.node, [s, word] = partState(id, el, back);
            E.state[id] = s;
            put(el, 'mark', s); put(el, 'word', word);
            // "Working" and "Not monitored" have a shape of their own: the word comes when somebody points at the name
            const calm = (s === 'ok' && word === WORD.ok) || s === 'unwatched';
            put(el, 'calm', calm ? '' : null);
            if (calm && !el.title) el.title = word;
            const part = q('.rs-part[data-part="' + id + '"]', E.scene);
            if (!part) return;
            put(part, 's', el.dataset.s); put(part, 'k', el.dataset.k); put(part, 'state', s);
            part.toggleAttribute('hidden', el.classList.contains('is-gone'));
            // a wall that is expected to load nothing goes dark, and a tablet that reports shows its form
            part.classList.toggle('is-dark', s === 'expect' || s === 'fault');
            if (id === 'tablets') {
                const known = safe(() => mt.health.find((c) => c.key === 'tablets').detail.devices.length, null);
                put(part, 'online', Math.min(3, Number((/^(\d+) online/.exec(word) || [])[1]) || 0));
                put(part, 'known', known);
            }
        });
        const on = focusPart();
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
        E.strip = make('<div class="rm-strip" id="room-strip"><b>24 hours</b><div class="rm-line" role="img"></div></div>');
        E.sign = make('<span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span>');
        E.past = make('<div class="rm-past" hidden><b></b><button type="button">Back to now</button></div>');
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
        E.text.append(q('.mt-header', page), band);
        // Map and Live twin stand in one row with the gear and Check now
        E.acts.prepend(q('.mt-head', path));
        E.dock.firstElementChild.append(...['#mt-local', '#mt-fault-slot', '#mt-part-slot'].map((id) => q(id)).filter(Boolean));
        E.stage.append(path, E.sign, E.past);
        // this element of the product hears the clicks of the feed and the forecasts, so it stays around them
        E.under = q('#mt-side');
        E.under.classList.add('rm-under');
        E.room.after(E.under, E.below);
        E.below.append(...['#mt-steps', '#mt-time', '#mt-rel', '#mt-sign'].map((id) => q(id)).filter(Boolean));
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

    // Four shapes of the page. The order in the page is the order on the screen, so the keyboard and a screen reader go
    // the same way as the eye. wide: the dock beside the picture; mid: under it; low: the next step before the picture
    const modeNow = () => (innerWidth < 640 ? 'phone' : innerHeight < 640 ? 'low' : innerWidth <= 1024 ? 'mid' : 'wide');
    function arrange() {
        const mode = modeNow();
        phoneFrame(mode === 'phone');
        if (!E.room || E.mode === mode) return;
        E.mode = mode;
        put(E.room, 'mode', mode);
        const ORDER = {
            wide: [E.text, E.dock, E.stage, E.strip], low: [E.text, E.dock, E.stage, E.strip], mid: [E.text, E.stage, E.dock, E.strip],
            phone: [E.text, E.stage, E.dock, E.parts, E.pc, E.strip, E.tools]
        }[mode];
        [E.parts, E.tools].forEach((el) => { if (!ORDER.includes(el)) el.remove(); });
        E.room.append(...ORDER);
        if (mode === 'phone') E.tools.append(E.acts);
        else { q('.mt-header', E.text).append(E.acts); E.under.prepend(E.pc); }
        E.key = '';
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
        E.parts.addEventListener('click', (event) => { const b = event.target.closest('button'); if (b) press(b.dataset.part); });
        E.moreLocal.addEventListener('click', () => { const on = !('local' in E.dock.dataset); put(E.dock, 'local', on ? '' : null); E.moreLocal.setAttribute('aria-expanded', String(on)); fitDock(); });
        E.dock.addEventListener('click', (event) => { const b = event.target.closest('.rm-rest-b'); if (b) { b.parentElement.dataset.open = ''; fitDock(); } });
        E.dock.firstElementChild.addEventListener('scroll', edge, { passive: true });
        E.causes.addEventListener('click', () => { E.open = !('causes' in E.dock.dataset); fitDock(); setTimeout(showCauses, 300); });
        // an incident that is over opens its panel only for somebody who asked for it
        page.addEventListener('click', (event) => { const at = event.target.closest('.mt-node, .mt-step, [data-act]'); if (at) setTimeout(() => { if (at.id !== 'mt-feed-all') E.ask = safe(() => mi.faultId, null); E.again(); }); });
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
        paintStates();
        const fault = q('#mt-fault'), local = q('#mt-local'), id = safe(() => mi.faultId, null), inc = id ? safe(() => miIncident(id), null) : null;
        const rests = !!inc && !!over(inc) && String(E.ask) !== String(id);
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
        const loud = E.focus && ['fault', 'look'].includes(E.state[E.focus]) ? E.focus : null;
        E.loud = loud;
        put(E.room, 'fault', loud ? '' : null);
        qa('.rs-part, .rs-rail', E.scene).forEach((el) => { el.classList.toggle('is-dim', !!loud && el.dataset.part !== loud); if (el.dataset.part) el.classList.toggle('is-bad', el.dataset.part === E.bad); });
        const picked = open ? safe(() => mi.part, null) : null, three = !!q('#mt-views.is-twin');
        qa('#mt-map .mt-node').forEach((el) => { const n = el.dataset.node; put(el, 'dim', loud && n !== loud ? '' : null); put(el, 'loud', n === loud || n === E.bad ? '' : null); put(el, 'signed', n === E.bad && q('.rs-cam', E.scene) ? '' : null); put(el, 'picked', picked === n ? '' : null); });
        E.room.classList.toggle('is-3d', three);
        paintSay(open);
        fitDock();
        place();
        paintStrip();
        paintFeed();
        paintPc();
        paintParts();
        foldSteps();
        paintTwin(three);
        if (E.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => E.room.classList.remove('is-first')));
    }

    // ---- the dock ---------------------------------------------------------------------------------------------------
    function paintDock(inc) {
        const said = safe(() => mt.band.v, null) || {};
        // the answer beside the dock already names this incident, so the head of the dock only stays for a screen reader
        put(E.room, 'told', inc && !over(inc) && String(said.incidentId) === String(inc.id) ? '' : null);
        // "Check now" stands above, so its twin is a small round arrow with the same words for the mouse and a screen reader
        qa('.mt-flag .mt-btn[data-act="again"]', E.dock).forEach((b) => {
            const text = b.textContent.trim();
            if (b.title !== text) { b.title = text; b.setAttribute('aria-label', text); }
        });
        // the causes are folded behind a button of ours. The product writes its panel new, so the button comes back each time
        const adv = q('.mt-known .mt-adv', E.dock);
        if (!adv) { if (E.causes.isConnected) E.causes.remove(); return; }
        if (adv.previousElementSibling === E.causes) return;
        const held = E.held && !E.causes.isConnected;
        adv.before(E.causes);
        if (held) E.causes.focus({ preventScroll: true });
        E.causes.onfocus = () => { E.held = true; };
        E.dock.onfocusin = (event) => { E.held = event.target === E.causes; };
    }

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
        causes(E.open === undefined ? !!adv && free() > 150 && free() > adv.scrollHeight + 24 : E.open);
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
        lines(q('.mt-tagline', E.text)); lines(q('.mt-title h2', E.text)); lines(strong);
        if (text && text.dataset.say) { const r = text.getBoundingClientRect(), s = strong.getBoundingClientRect(); add({ left: r.left, right: Math.min(r.right, r.left + wide(text.dataset.say, 400, 15)), top: s.bottom + 8, bottom: r.bottom, width: 9, height: r.bottom - s.bottom }, 40); } else if (text && text.dataset.say === undefined) lines(own, 40);
        [q('.mt-band-ic', E.text), q('#mt-band-act'), q('#mt-pill')].forEach((el) => { if (el && el.offsetParent) add(el.getBoundingClientRect()); });
        if (E.acts.isConnected && !('dock' in E.room.dataset && E.mode === 'wide')) add(E.acts.getBoundingClientRect(), 8);
        return out.filter((b) => b.b > 0 && b.t < E.stage.clientHeight && b.l < E.stage.clientWidth).map((b) => ({ l: Math.max(0, b.l), t: Math.max(0, b.t), r: b.r, b: b.b }));
    }
    function wide(text, weight, size) {
        const c = E.pen || (E.pen = document.createElement('canvas').getContext('2d'));
        c.font = weight + ' ' + size + 'px ' + getComputedStyle(E.room).fontFamily;
        return Math.ceil(c.measureText(text).width) + 2;
    }

    function place() {
        const w = E.scene.clientWidth, h = E.scene.clientHeight;
        if (!w || !h) return;
        const phone = E.mode === 'phone', room = E.stage.getBoundingClientRect(), keepOut = textBoxes(room);
        const nodes = phone ? [] : qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone'));
        // a name that somebody points at shows its word and is wider for a moment: that moves nothing
        E.size = E.size || {};
        const sizes = {};
        nodes.forEach((el) => {
            const id = el.dataset.node, key = [el.dataset.mark, el.dataset.word, 'dim' in el.dataset, 'loud' in el.dataset, 'signed' in el.dataset, E.mode].join('|'), has = E.size[id];
            if (!has || has.key !== key || !el.matches(':hover, :focus-visible')) E.size[id] = { key, w: el.offsetWidth, h: el.offsetHeight };
            sizes[id] = { w: E.size[id].w, h: E.size[id].h };
        });
        // the row under the room has the title "Server PC" and its numbers, so a server PC that works needs no second one
        if (E.state.pc === 'ok') delete sizes.pc;
        const key = JSON.stringify([w, h, keepOut, sizes, E.focus, E.bad, E.loud]);
        if (E.key === key) return;
        E.key = key;
        const scene = q('.rs-cam', E.scene) ? drawing() : null;
        const shot = scene && safe(() => shoot(scene, { w, h, keepOut, focus: E.focus, must: Object.keys(sizes).filter((id) => E.state[id] !== 'ok'), sign: E.bad || undefined }, sizes, phone), null), cam = shot && shot.cam;
        if (cam) q('.rs-cam', E.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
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
            el.style.setProperty('--ry', Math.round(p.y));
        });
        write(E.leads, cam ? nodes.map((el) => lead(el.dataset.node, at[el.dataset.node], sizes, cam, 'dim' in el.dataset)).join('') : '');
        const sign = cam && E.bad ? safe(() => scene.sign(cam, E.bad), null) : null;
        E.sign.hidden = !sign;
        if (sign) E.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y) + 'px)';
        // when the name of a part that gets nothing found no place, the dock says that part again
        put(E.room, 'gaps', nodes.some((el) => 'lost' in el.dataset && el.dataset.mark === 'expect') ? '' : null);
        E.at = { cam, at, sizes, sign, keepOut };
    }

    // the camera, then the names. The drawing keeps the sign of a fault and the name of its part together as one unit
    function shoot(scene, area, sizes, phone) {
        const cam = scene.fit({ ...area, sizes, small: phone && !area.focus });
        // the picture may come up beside a short line of the answer, the names keep off the whole answer
        const r = q('#mt-band').getBoundingClientRect(), o = E.stage.getBoundingClientRect(), band = { l: Math.max(0, r.left - o.left), t: Math.max(0, r.top - o.top), r: r.right - o.left, b: r.bottom - o.top };
        // a name right beside a line reads as its next word, so the names keep a little more distance than the picture
        const air = area.keepOut.map((b) => ({ l: Math.max(0, b.l - 16), t: Math.max(0, b.t - 4), r: b.r + 16, b: b.b + 4 }));
        return { cam, at: phone ? {} : scene.place(cam, sizes, { ...area, keepOut: band.b > 0 && band.t < area.h ? [...air, band] : air }) };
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
        const list = qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone') && (el.dataset.node !== 'pc' || E.state.pc === 'fault' || E.state.pc === 'look')).map((el) => ({ id: el.dataset.node, s: el.dataset.mark, word: el.dataset.word, name: el.dataset.node === 'pc' ? 'Server PC' : (q('strong', el) || {}).textContent, more: el.getAttribute('aria-label') || '' }));
        list.sort((a, b) => rank(a.s) - rank(b.s));
        write(E.parts, list.map((p) => '<li><button type="button" data-part="' + p.id + '" data-mark="' + p.s + '">' + mark(p.s) + '<span><b>' + esc(p.name) + '</b>' + esc(p.word) + '</span></button></li>').join(''));
    }

    // ---- the strip: only what the page has: the line of the checks, the incidents and the feedback of the past days ---
    function paintStrip() {
        const box = q('.rm-line', E.strip), W = box.clientWidth, past = safe(() => (mt.play && mt.play.to ? mt.play.to : null), null), now = past || Date.now(), from = now - DAY;
        if (!W) return;
        const at = (t) => ((t - from) / DAY) * 100, px = (t) => ((t - from) / DAY) * W, out = [], said = [];
        const line = safe(() => (mt.overview && typeof mt.overview.line.blocks === 'string' ? mt.overview.line : null), null);
        const begin = line ? Date.parse(line.from) : NaN, since = line && line.since ? Date.parse(line.since) : NaN;
        // one stretch for each run of blocks with the same answer. A block with no answer stays "nothing recorded"
        const parts = [];
        const add = (k, a, b) => { a = Math.max(a, from); b = Math.min(b, now); if (b <= a) return; const last = parts[parts.length - 1]; if (last && last.k === k && a - last.b < 1000) last.b = b; else parts.push({ k, a, b }); };
        if (Number.isFinite(begin) && line.blockMs > 0) {
            const first = Number.isFinite(since) ? since : now;
            Array.from(line.blocks).forEach((c, i) => {
                const a = begin + i * line.blockMs, b = a + line.blockMs, k = { o: 'ok', w: 'warn', d: 'bad' }[c] || 'none';
                if (k === 'none' || first >= b) add('none', a, b);
                else { add('none', a, Math.max(a, first)); add(k, Math.max(a, first), b); }
            });
        } else add('none', from, now);
        parts.forEach((p) => out.push('<i class="rm-seg" data-k="' + p.k + '" style="left:' + at(p.a).toFixed(3) + '%;width:' + (((p.b - p.a) / DAY) * 100).toFixed(3) + '%"></i>'));
        // a small line every 3 hours, and one word where the day changes
        for (let t = new Date(from).setMinutes(0, 0, 0) + HOUR; t < now; t += HOUR) {
            const h = new Date(t).getHours();
            if (h % 3 || px(t) < 14 || W - px(t) < 8) continue;
            out.push('<i class="rm-notch" style="left:' + at(t).toFixed(3) + '%"></i>');
            if (h === 0 && W - px(t) > 60) out.push('<span class="rm-hour" style="left:' + at(t).toFixed(3) + '%">midnight</span>');
        }
        out.push('<span class="rm-hour" data-now>now</span>');
        // The incidents, each from its start to its end or to now. The one the answer and the dock are about only says
        // since when. One that the newest check did not find any more ends at the last time it was found
        const main = safe(() => String(mi.faultId || mt.band.v.incidentId || ''), ''), beside = 'dock' in E.room.dataset && E.mode === 'wide';
        const list = safe(() => incidentsList, []).filter((i) => i && !i.test && i.verdict !== 'false-alarm').map((i) => {
            const a = Date.parse(i.opened_at), done = i.status === 'resolved', gone = !done && !!over(i), b = done ? Date.parse(i.resolved_at) : gone ? Date.parse(i.last_seen_at) : now;
            return { id: String(i.id), a, b: Number.isFinite(b) ? b : a, done, gone, me: beside && !gone && String(i.id) === main, k: i.severity === 'critical' ? 'bad' : 'look', name: safe(() => incidentText(String(i.title || '')), String(i.title || '')).replace(/\s*\([^)]*\)\s*$/, '') };
        }).filter((i) => Number.isFinite(i.a) && i.b >= from).sort((x, y) => x.a - y.a);
        const taken = [];
        E.since = new Set();
        const free = (a, b) => a >= 0 && b <= W && taken.every(([c, d]) => b + 16 < c || a > d + 16);
        list.slice().reverse().forEach((i) => {
            const a = Math.max(i.a, from), when = i.a < from ? 'since before' : 'since ' + clock(i.a), full = i.name + (i.gone ? ' from ' + clock(i.a) + ', last found ' + clock(i.b) : i.done ? '' : ' ' + when);
            const text = i.me ? when : i.gone ? i.name + ', last found ' + clock(i.b) : full, w = wide(text, 600, 13), x = px(a), end = Math.max(px(i.b), x + 6);
            out.push('<i class="rm-block" data-k="' + i.k + '" style="left:min(' + at(a).toFixed(3) + '%,calc(100% - 6px));width:' + (((i.b - a) / DAY) * 100).toFixed(3) + '%"></i>');
            if (i.done || i.gone) out.push('<i class="rm-tick" style="left:' + at(i.b).toFixed(3) + '%"></i>');
            const spot = [x, end - w, W - w].find((s) => free(s, s + w));
            if (spot !== undefined) { taken.push([spot, spot + w]); if (!i.done && !i.gone && i.a >= from) E.since.add(i.id); out.push('<span class="rm-say" data-k="' + i.k + '" style="' + (spot + w > W - 2 ? 'right:0' : 'left:' + ((spot / W) * 100).toFixed(3) + '%') + '">' + esc(text) + '</span>'); }
            said.push(full + (i.done ? ', ended ' + clock(i.b) : ''));
        });
        // lime is a real event: one dot for each feedback
        const dots = safe(() => Array.from(rf.traces.values()).map((t) => Date.parse(t.received_at)), []).filter((t) => t >= from && t <= now);
        dots.forEach((t) => out.push('<i class="rm-dot" style="left:' + at(t).toFixed(3) + '%"></i>'));
        // the stretch with nothing in it says so once, in words
        const none = parts.filter((p) => p.k === 'none').sort((x, y) => y.b - y.a - (x.b - x.a))[0];
        if (none) {
            const last = none.b >= now - 1000, texts = !line ? ['Not known: the checks could not be read', 'Not known'] : none.a > from + 1000 ? ['Nothing recorded from ' + clock(none.a) + ' to ' + clock(none.b), 'Nothing recorded'] : last ? ['Nothing recorded in these 24 hours', 'Nothing recorded'] : ['Recorded since ' + clock(none.b)];
            const x = Math.max(px(none.a), 0), text = texts.find((t) => free(x, x + wide(t, 400, 13)));
            if (text) out.push('<span class="rm-say" style="left:' + ((x / W) * 100).toFixed(3) + '%">' + esc(text) + '</span>');
            said.unshift(texts[0]);
        }
        if (dots.length) said.push(dots.length + ' feedback');
        write(box, out.join(''));
        const label = 'The last 24 hours. ' + said.join('. ') + '.';
        if (box.getAttribute('aria-label') !== label) box.setAttribute('aria-label', label);
        put(box, 'play', safe(() => mtTwinCanReplay() && mtHasGl(), false) ? '' : null);
    }
    // The rows of the feed. An open incident tells its fix in the dock and its time on the strip, so its row is only its name.
    // The checks of today say which one is missing, in the sentence the product has for it
    function paintFeed() {
        const gaps = safe(() => mt.band.v.gaps, null) || [];
        qa('#mt-feed-list .mt-row').forEach((el) => {
            const tx = q('.mt-row-tx', el), at = q('time', el);
            if (!tx) return;
            const sum = /^(\d+) of (\d+) checks passed$/.exec((q('b', tx) || {}).textContent || ''), own = el.dataset.kind === 'bad' && el.dataset.inc && at, told = own && E.since.has(String(el.dataset.inc));
            const rest = sum && !el.dataset.inc && at && /could not be checked[.]?$/.test(tx.textContent.trim()) && gaps.length === sum[2] - sum[1];
            put(tx, 'when', rest ? at.textContent + '. ' + gaps.join(' ').replace(/[.]$/, '') : own && !told ? 'Since ' + at.textContent : null);
            put(tx, 'only', told ? '' : null);
            // "(2 checks in a row)" stands under "What was found"
            put(tx, 'name', told && q('.mt-known .mt-flag', E.dock) ? q('b', tx).textContent.replace(/\s*\([^)]*\)\s*$/, '') : null);
        });
    }

    // The lower edge of the window cuts no line. A row of the feed that would be cut waits behind the product's own
    // "See all". The five steps stand in the first window completely, or they begin right below it
    function foldSteps() {
        const steps = q('#mt-steps'), rows = qa('#mt-feed-list .mt-row'), edge = innerHeight - 8, y = (el) => el.getBoundingClientRect().top + scrollY;
        E.under.style.minHeight = '';
        rows.forEach((el) => { put(el, 'later', null); el.style.marginTop = ''; });
        const all = q('#mt-feed-all'), wide = E.mode !== 'phone', open = safe(() => mi.feedAll, false), at = wide ? rows.findIndex((el) => y(el) < innerHeight && y(el) + el.offsetHeight > edge) : -1, cut = open ? -1 : at;
        if (all) put(all, 'more', cut > 0 ? '' : null);
        // the whole list is open: the row at the edge begins right below it
        if (open && at > 0) rows[at].style.marginTop = innerHeight - y(rows[at]) + 4 + 'px';
        if (cut > 0) rows.slice(cut).forEach((el) => put(el, 'later', ''));
        if (!wide || !steps) return;
        const top = y(E.under), end = top + E.under.offsetHeight;
        if (end < innerHeight && end + steps.offsetHeight + 16 > innerHeight) E.under.style.minHeight = innerHeight - top + 'px';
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

    // ---- the 3D view in the place of the drawing, and the playback of the product in the strip ------------------------
    function paintTwin(three) {
        const twin = safe(() => mt.twin, null), box = q('.mt-play'), large = q('#mt-twin-large'), foot = q('.mt-twin-foot');
        if (three && twin) {
            const keep = [q('.mt-tagline', E.text), q('.mt-title h2', E.text), q('#mt-band .mt-band-ic'), q('#mt-band .mt-band-text'), q('#mt-band-act'), foot, E.past, E.acts].filter((el) => el && el.offsetParent);
            safe(() => twin.setAvoid(keep));
            // the 3D view paints the same states as the names here, "Working again" too
            Object.keys(E.state).forEach((id) => safe(() => twin.setSign(id, E.state[id])));
            if (E.near !== (E.focus || '')) { E.near = E.focus || ''; safe(() => twin.focus(E.focus || null)); }
        } else E.near = undefined;
        if (box && large && foot) { const home = large.open ? foot : E.strip; if (box.parentElement !== home) home.append(box); }
        // a past moment: a dashed frame around the room and a plain sentence, so nobody reads it as now
        const p = three ? safe(() => mt.play, null) : null;
        put(E.room, 'past', p ? '' : null);
        E.past.hidden = !p;
        if (p) { const text = Number.isFinite(p.t) ? 'You are looking at ' + (Date.now() - p.t > DAY - HOUR ? safe(() => mtPlayClock(p.t), clock(p.t)) : clock(p.t)) : 'Reading the saved moments'; if (q('b', E.past).textContent !== text) q('b', E.past).textContent = text; } else if (!E.asks) E.want = null;
    }

    // ---- the server PC: the readings that the page shows on its map --------------------------------------------------
    function paintPc() {
        const NAME = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', disk: 'Disk' };
        write(q('.rm-pc-row', E.pc), Object.keys(NAME).map((k) => {
            const b = q('#mt-map .mt-hw[data-k="' + k + '"] b'), n = b ? parseInt(b.dataset.v || b.textContent, 10) : NaN, known = Number.isFinite(n);
            const s = !known ? null : n >= 95 ? 'fault' : n >= 85 ? 'look' : null;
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
    // long before or long after this script comes, so it looks at once, at every change of the page, and twice a second
    // until the room stands. One step that fails is written to the console and stops no other step
    const step = (fn) => { try { return fn(); } catch (error) { console.error('room:', error); return undefined; } };
    function start() {
        const dot = q('#mt-status'), page = q('#maintenance-page');
        E.scene = document.createElement('div');
        step(hush);
        new MutationObserver(hush).observe(document.head, { childList: true });
        if (dot) new MutationObserver(() => step(paintStates)).observe(dot, { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'hidden'] });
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
        let watch = null, timer = 0;
        const look = () => {
            if (!step(build)) return;
            if (watch) watch.disconnect();
            clearInterval(timer);
            step(paint);
        };
        watch = new MutationObserver(look);
        watch.observe(page || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        timer = setInterval(look, 500);
        look();
    }
    window.roomLook = { paint: () => paint(), isCut, E };
    start();
})();
// <Jun Kai end>
