// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What the live twin view of the Maintenance page shows. It turns the same data as the flat map (the visitor path
// check, System Health, the open incidents and the wall screens) into one plain model, and twin/maintenanceTwin.js
// only draws that model. The rules live here, apart from the 3D scene, so the unit tests can check each of them.
const maintenanceTwinPlan = (() => {
    // the map's states in the scene's words: green, amber, red, or graphite for no signal
    const TONE = { ok: 'ok', warn: 'warn', fail: 'bad', idle: 'off', closed: 'off' };
    const tone = (s) => TONE[s] || 'off';
    // a wall screen counts as open while it asked for the leaves in the last 200 seconds (AWAY_MS in wallWatch.js)
    const WALL_AWAY_MS = 200 * 1000;
    const STANDS = 3;

    // "40 s ago", "5 min ago", "3 h ago", "2 d ago"
    function ago(seconds) {
        const s = Math.max(0, Math.round(Number(seconds) || 0));
        if (s < 90) return s + ' s ago';
        if (s < 3600) return Math.floor(s / 60) + ' min ago';
        if (s < 86400) return Math.floor(s / 3600) + ' h ago';
        return Math.floor(s / 86400) + ' d ago';
    }

    // a battery reading counts only as a whole number from 0 to 100
    function battery(d) {
        const b = d.battery_level;
        if (b === null || b === undefined || b === '') return null;
        const n = Number(b);
        return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
    }

    const part = (node) => ({ s: tone(node && node.s), sub: (node && node.line) || '', ...(node && node.gone ? { hidden: true } : {}) });

    // "Closed now", or "Closed, opens 8:00 am" from the line of the map's Kiosk server box
    function closedText(node) {
        const line = node && node.line;
        if (!line || line === 'Closed now') return 'Closed now';
        return 'Closed, ' + line.charAt(0).toLowerCase() + line.slice(1);
    }

    // The three stands show the tablets that report, online ones first, in the server's order (by name), so a name never
    // jumps between stands. A stand with no tablet keeps its place, faded. While the kiosk is closed a tablet may be
    // switched off, so every stand turns graphite then.
    function standList(check) {
        const devices = check && check.detail && Array.isArray(check.detail.devices) ? check.detail.devices.filter((d) => d && typeof d === 'object') : [];
        return devices.slice().sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));
    }
    function stands(check, closed, closedSub) {
        const out = {}, list = standList(check);
        for (let i = 0; i < STANDS; i++) {
            const key = 't' + (i + 1), d = list[i];
            if (!d) { out[key] = { s: 'off', title: 'Tablet ' + (i + 1), em: '', sub: '', hidden: true }; continue; }
            const v = { s: 'ok', title: String(d.name || d.label || d.device_id || 'Tablet ' + (i + 1)), em: '', sub: '', hidden: false };
            const b = battery(d), secs = d.seconds_ago === null || d.seconds_ago === undefined ? NaN : Number(d.seconds_ago);
            if (closed) Object.assign(v, { s: 'off', sub: closedSub });
            else if (d.online) v.sub = b === null ? 'Online' : 'Online · ' + b + '%' + (d.charging === true || Number(d.charging) === 1 ? ' charging' : '');
            // amber like the map's "None online": the server cannot tell a fault from a tablet that was switched off
            else Object.assign(v, { s: 'warn', sub: Number.isFinite(secs) ? 'Last seen ' + ago(secs) : 'Offline' });
            out[key] = v;
        }
        if (!list.length) out.t1 = { s: 'off', title: 'Tablets', em: '', sub: check ? 'No tablet has reported yet' : 'Not checked', hidden: false };
        // the tablets without a stand: the ones still reporting apart from the ones that went quiet, because the server
        // keeps every tablet it ever saw and a count of both together reads like tablets that are working
        const rest = list.slice(STANDS), on = rest.filter((d) => d.online).length, off = rest.length - on;
        if (rest.length) out['t' + STANDS].em = on && off ? '+' + on + ' more, ' + off + ' offline' : on ? '+' + on + ' more' : '+' + off + ' offline';
        return out;
    }

    // Step 1 asks this server for the start screen. The map's Admin server box already counts it, so the colour comes
    // from that box and only the words name the start screen. When the page cannot read the check at all, the admin
    // server is the one not answering. That is no proof of a fault: the network of the person who reads can be down too.
    function admin(node, chips, failed) {
        if (failed) return { s: 'off', sub: 'Not answering' };
        const out = part(node);
        const start = chips.find((c) => c && c.key === 'start');
        if (start && (start.s === 'fail' || start.s === 'warn')) {
            const st = maintenanceVerdict.STEP.start;
            out.sub = 'Start screen: ' + (start.s === 'fail' ? st.down : st.look);
        }
        return out;
    }

    // The kiosk server on port 3003 serves the wall screens and the pledgeboard. Its box follows the System Health check,
    // and an open "Kiosk server down" fault turns it red with the same words as the map.
    function kioskServer(check, down) {
        let s = 'off', sub = 'Not checked';
        if (check && check.status === 'ok') { s = 'ok'; sub = 'Running'; }
        else if (check && check.status === 'down') { s = 'bad'; sub = 'Not running'; }
        else if (check && check.status === 'warn') { s = 'warn'; sub = 'Needs a look'; }
        if (down && s !== 'bad') { s = 'bad'; sub = 'Fault open'; }
        return { s, sub };
    }

    // the wall whose screen asked for the leaves last, when the setting of the walls is not known
    function fresher(walls) {
        const at = (kind) => { const w = walls && walls[kind]; const ms = w ? Date.parse(w.last_load_at) : NaN; return Number.isFinite(ms) ? ms : -1; };
        const a = at('2d'), b = at('3d');
        if (a < 0 && b < 0) return '';
        return b > a ? '3d' : '2d';
    }

    // Only one tree can open on the walls (Display 2D/3D Tree), so the label names that page and follows its screen.
    function wall(node, walls, display, loaded, now, kioskBad) {
        const kind = display === '2d' || display === '3d' ? display : fresher(walls);
        const em = kind === '3d' ? '/3dTree' : '/tree';
        if (kioskBad) return { s: 'warn', em, sub: 'Kiosk server down' };
        if (node && (node.s === 'warn' || node.s === 'fail')) return { s: tone(node.s), em, sub: node.line || '' };
        if (!loaded) return { s: 'off', em, sub: 'Checking the wall screens…' };
        const screen = kind && walls ? walls[kind] : null;
        const last = screen ? Date.parse(screen.last_load_at) : NaN;
        if (Number.isFinite(last) && now - last <= WALL_AWAY_MS) return { s: 'ok', em, sub: 'Screen open' };
        if (Number.isFinite(last)) return { s: 'off', em, sub: 'No screen since ' + maintenanceVerdict.when(last, now) };
        return { s: 'off', em, sub: 'No screen seen yet' };
    }

    // o: the overview (null when it could not be read), nodes: the map's boxes after the open incidents coloured them,
    // chips: the step chips, health: the System Health checks, walls and display: from the Recent feedback card,
    // now: the server's clock, kiosk: what the verdict knows about the kiosk server ('down', 'back' or ''); without it the
    // mark of the status counts. last: the last answer of System Health, for the names of the tablets while health is empty.
    // silent: the server gives the page no answer
    function model({ o = null, nodes = {}, chips = [], health = null, last = null, walls = null, display = '', wallsLoaded = false, now = Date.now(), failed = false, silent = false, kiosk: known } = {}) {
        const checks = {};
        (Array.isArray(health) ? health : []).forEach((c) => { if (c && c.key) checks[c.key] = c; });
        const n = nodes || {};
        const closed = !!(n.kiosk && n.kiosk.s === 'closed');
        const kiosk = silent ? part(n.kiosk) : kioskServer(checks.kiosk, known === undefined ? !!(o && o.kioskDown && !o.kioskDown.gone) : known === 'down');
        // The rails to the screens are cut only while the kiosk server is really not running: the check found it down,
        // or no check answered and its fault is open. The fault stays open for a while after the server is back, until
        // the readings stay normal and it closes itself, and the screens work again in that time.
        const running = !!checks.kiosk && (checks.kiosk.status === 'ok' || checks.kiosk.status === 'warn');
        const kioskBad = kiosk.s === 'bad' && !running;
        // the screens the kiosk server serves, from the lines of the one table (maintenanceDependencies.js)
        const lost = new Set(kioskBad ? maintenanceDependencies.unwatchedUsers('kiosk') : []);
        const names = checks.tablets ? null : (Array.isArray(last) ? last : []).find((c) => c && c.key === 'tablets');
        const parts = Object.assign(stands(checks.tablets || names, closed, closedText(n.kiosk)), {
            admin: admin(n.admin, !silent && Array.isArray(chips) ? chips : [], failed),
            kiosk,
            db: Object.assign(part(n.database), { em: 'MySQL' }),
            ai: part(n.ai),
            archive: part(n.archive),
            // the server PC shows its load. It has words only when something is wrong with it, for example photos that cannot be saved
            hw: ['warn', 'fail'].includes(n.pc && n.pc.s) ? { s: tone(n.pc.s), sub: n.pc.line === 'Photos fail' ? n.pc.line : 'Needs a look' } : { s: 'off', sub: '' },
            email: part(n.email),
            // both screens come from the kiosk server, so they cannot load while it is down
            pledge: lost.has('pledge') ? { s: 'warn', sub: 'Kiosk server down' } : part(n.pledge),
            tree: wall(n.tree, walls, display, wallsLoaded, now, lost.has('tree'))
        });
        // tablets that only an older answer names keep their stands, with the map's words and nothing about how they are
        if (names && !closed) {
            ['t1', 't2', 't3'].filter((id) => !parts[id].hidden).forEach((id) => Object.assign(parts[id], { s: 'off', sub: part(n.tablets).sub }));
            parts['t' + STANDS].em = '';
        }
        if (silent) Object.assign(parts.tree, part(n.tree));
        return { parts, cut: kioskBad };
    }

    // The line of names and values each label gets in the larger view, where there is room for it: { part: [[name, value]] }.
    // Only what a check, a reading or a tablet really said; a value that is missing leaves its name out. o and health are
    // the ones of model(), healthAt is when that round of checks ran (a saved check of the playback carries its own time),
    // live the last reading of the server PC
    function details({ o = null, health = null, healthAt = null, live = null, walls = null, display = '', now = Date.now() } = {}) {
        const out = {}, checks = {};
        const say = (id, name, value) => { if (value) (out[id] = out[id] || []).push([name, value]); };
        const clock = (t) => { const at = typeof t === 'number' ? t : Date.parse(t); return Number.isFinite(at) ? maintenanceVerdict.when(at, now) : ''; };
        const ms = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) + ' ms' : '');
        const gb = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? (v < 100 ? v.toFixed(1) : String(Math.round(v))) + ' GB' : '');
        (Array.isArray(health) ? health : []).forEach((c) => { if (c && c.key) checks[c.key] = c; });
        // how long a part took to answer: a saved check only kept it in its sentence ("Reachable, 22 ms")
        const took = (c) => (c.status !== 'ok' && c.status !== 'warn' ? '' : ms(c.latencyMs) || ((/(\d+ ms)$/.exec(c.summary || '') || [])[1] || ''));
        const run = o && o.lastRun, step = (key) => (run && Array.isArray(run.steps) ? run.steps : []).find((s) => s && s.key === key && (s.state === 'ok' || s.state === 'warn')) || {};
        say('admin', 'Start screen', ms(step('start').ms));
        if (run) say('admin', 'Checked', clock(run.at));
        for (const [id, key] of [['kiosk', 'kiosk'], ['db', 'database'], ['ai', 'ollama'], ['email', 'email']]) {
            const c = checks[key];
            if (!c || c.status === 'off' || c.status === 'unknown' || (key === 'email' && c.detail && !c.detail.sender)) continue;
            say(id, 'Answer', took(c));
            if (key === 'database') say(id, 'Test save', ms(step('save').ms));
            // the mail login is only tried every 30 minutes, and an answer kept from before does not say when it was
            if (!c.cached) say(id, 'Checked', clock(c.checkedAt || healthAt));
        }
        if (o && o.kioskDown && !o.kioskDown.gone) say('kiosk', 'Down since', clock(o.kioskDown.since));
        standList(checks.tablets).slice(0, STANDS).forEach((d, i) => say('t' + (i + 1), 'Last heartbeat', clock(d.last_seen)));
        const mem = live && live.memory, disk = live && live.disk;
        if (mem && mem.totalMb > 0) say('hw', 'Memory used', gb(mem.usedMb / 1024) && gb(mem.usedMb / 1024) + ' of ' + gb(mem.totalMb / 1024));
        say('hw', 'Disk free', disk && disk.totalGb > 0 ? gb(disk.totalGb - disk.usedGb) : (/^([\d.]+ GB) free/.exec((checks.disk && checks.disk.summary) || '') || [])[1]);
        const kind = display === '2d' || display === '3d' ? display : fresher(walls), screen = kind && walls ? walls[kind] : null;
        if (screen) say('tree', 'Leaves loaded', clock(screen.last_load_at));
        return out;
    }

    // New feedback is drawn as a dot that runs from the server that took it to the database. The server writes the
    // timing row after it has answered the visitor's screen, so a dot always replays what already happened. It is drawn
    // slower than real so the eye can follow it, and its chip keeps the real time of each step. The first time the
    // server knows of a submission is when it arrives, so a dot starts at the server and never at a tablet.
    const DOTS = 3;              // dots on screen at once
    const DOT_GAP_MS = 400;      // between the dots of one batch
    const DOT_FRESH_MS = 60000;  // older feedback is not replayed, for example a list that comes back after a failed load
    const WAIT_MIN_MS = 20;      // a wait shorter than this is not drawn, so a quiet server shows no waits
    const SLOWER = 8;            // a step is drawn this many times slower than real, inside the limits of its kind
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const END_TONE = { ok: 'ok', person: 'warn', bad: 'bad' };

    // A step the journey judged slower than usual (only known once its usual times were loaded) is drawn amber and says so
    const SLOW_TEXT = ' · slower than usual';
    const stepTone = (s) => (s && s.slow ? 'warn' : 'go');
    const stepText = (s) => (s.slow ? s.text + SLOW_TEXT : s.text);

    // The steps of one dot. item.stages holds the line, the gate, the save and the reply, each as { ms, text, slow }, and
    // item.end how it ended ({ kind, saved, text } from the journey). Only a save that went through runs to the database.
    // The reply is only a step of the chip: the twin draws no line back to the tablets, because the server cannot see
    // the answer arrive there. after holds what came next (the email and the walls) when it was already recorded.
    function dotRun(item) {
        const stages = Array.isArray(item.stages) ? item.stages : [];
        const ms = (s) => (s && Number.isFinite(s.ms) && s.ms >= 0 ? s.ms : null);
        const end = item.end || {};
        const save = stages[2], reply = stages[3];
        const toDb = end.saved === true && ms(save) !== null;
        const steps = [];
        const wait = (s) => { if (ms(s) !== null && ms(s) >= WAIT_MIN_MS) steps.push({ move: false, ms: clamp(ms(s) * SLOWER, 450, 2000), text: stepText(s), tone: stepTone(s) }); };
        stages.slice(0, 2).forEach(wait);
        if (toDb) steps.push({ move: true, ms: clamp(ms(save) * SLOWER, 900, 2600), text: stepText(save), tone: stepTone(save) });
        else wait(save);
        if (toDb && ms(reply) !== null) steps.push({ move: false, ms: clamp(ms(reply) * SLOWER, 450, 1200), text: stepText(reply), tone: stepTone(reply) });
        const from = item.server === 'kiosk' ? 'kiosk' : 'admin';
        return {
            id: String(item.id),
            from,
            steps,
            end: { at: toDb ? 'db' : 'server', tone: END_TONE[end.kind] || 'off', text: end.text || 'Not known' },
            after: legs(item, null)
        };
    }

    // What came after the save, as the server recorded it: the thank you email and the wall screens loading the leaf.
    // item.email is { state: 'sent' | 'failed' | 'going' | '', text, slow } ('going' only at a past moment, see asOf) and item.walls a list of { kind: '2d' | '3d', text,
    // slow } for the walls that were timed. The email is sent by the server that took the feedback, so a sent email from
    // the admin server runs along its email link; the kiosk server has no link to the email part, so its email is only a
    // ring on that part. A failed email never reached the email part, so it is a red ring on the server instead.
    // A wall leg runs from the database back through the kiosk server to the walls, the way the walls load the leaves.
    function stageKeys(item) {
        const keys = new Set();
        const em = item.email || {};
        if (em.state === 'sent' || em.state === 'failed') keys.add('email');
        (Array.isArray(item.walls) ? item.walls : []).forEach((w) => { if (w && (w.kind === '2d' || w.kind === '3d')) keys.add('wall' + w.kind); });
        return keys;
    }
    function legs(item, had) {
        const seen = had instanceof Set ? had : new Set();
        const from = item.server === 'kiosk' ? 'kiosk' : 'admin';
        const out = [];
        const em = item.email || {};
        if (['sent', 'failed', 'going'].includes(em.state) && !seen.has('email')) {
            const sent = em.state === 'sent';
            out.push({ kind: 'email', from, via: sent && from === 'admin' ? 'adminEmail' : null, at: sent ? 'email' : from,
                tone: em.state === 'failed' ? 'bad' : stepTone(em), text: stepText(em) });
        }
        const walls = (Array.isArray(item.walls) ? item.walls : []).filter((w) => w && (w.kind === '2d' || w.kind === '3d') && !seen.has('wall' + w.kind));
        if (walls.length) {
            // both walls share one link and one part, so they are drawn as one leg
            out.push({ kind: 'wall', from, tone: walls.some((w) => w.slow) ? 'warn' : 'go', text: walls.map(stepText).join(', ') });
        }
        return out;
    }

    // The email and wall times are written into a row after the row itself, so the page compares each list with the one
    // before. prev maps each feedback to the steps already seen (null on the first load: everything is only noted, so
    // a page that opens replays nothing). A row the page has not seen before is only noted too, because its dot already
    // carries what it has. Returns the new map and, for the newest DOTS rows that gained a step, the legs to draw.
    function stages(prev, items) {
        const seen = new Map();
        const plays = [];
        (Array.isArray(items) ? items : []).forEach((it) => {
            if (!it || it.id === null || it.id === undefined) return;
            const id = String(it.id);
            seen.set(id, stageKeys(it));
            if (!(prev instanceof Map) || !prev.has(id)) return;
            const l = legs(it, prev.get(id));
            if (l.length) plays.push({ id, receivedAt: it.receivedAt, legs: l });
        });
        plays.sort((a, b) => (a.receivedAt || 0) - (b.receivedAt || 0));
        return { seen, plays: plays.slice(-DOTS) };
    }

    // the legs as events for the twin's play(): one feedback after another, and the email before the walls. A feedback
    // whose dot is still running (ids holds the feedback of each dot) waits a little, so its legs come after the dot
    const LEG_GAP_MS = 1200;
    const DOT_BUSY_MS = 2500;
    function stageEvents(plays, { ids = [] } = {}) {
        const busy = Array.isArray(ids) ? ids : [];
        const out = [];
        (Array.isArray(plays) ? plays : []).forEach((p, i) => {
            const base = i * DOT_GAP_MS + (busy.includes(p.id) ? DOT_BUSY_MS : 0);
            p.legs.forEach((leg, j) => out.push({ kind: 'leg', id: p.id, leg, delay: base + j * LEG_GAP_MS }));
        });
        return out;
    }

    // Which slot each new dot takes: a free one first, then the one whose dot started longest ago (that dot ends at
    // once). busy holds the start time of the dot in each slot, or null for a free slot.
    function dotSlots(busy, n) {
        const key = (i) => (Number.isFinite(busy[i]) ? busy[i] : -Infinity);
        return [...Array(DOTS).keys()].sort((a, b) => key(a) - key(b) || a - b).slice(0, Math.min(n, DOTS));
    }

    // the dots for the feedback that just arrived: only what arrived in the last minute by the server's clock, and at
    // most the newest three, played oldest first
    // ids holds the feedback each slot's dot shows: a feedback that already has a dot (a replay) gets no second one
    function signoffs(items, { now, busy = [], ids = [] } = {}) {
        const shown = Array.isArray(ids) ? ids : [];
        const recent = (Array.isArray(items) ? items : [])
            .filter((it) => it && Number.isFinite(it.receivedAt) && Math.abs(now - it.receivedAt) <= DOT_FRESH_MS)
            .filter((it) => !shown.includes(String(it.id)))
            .sort((a, b) => a.receivedAt - b.receivedAt)
            .slice(-DOTS);
        const slots = dotSlots(Array.isArray(busy) ? busy : [], recent.length);
        return recent.map((it, i) => Object.assign(dotRun(it), { slot: slots[i], delay: i * DOT_GAP_MS }));
    }

    // one past feedback that the admin asked to see again from its journey: the same dot with its real step times, at
    // any age, in the slot a new dot would take, or in the slot of a dot that already shows the same feedback (ids holds
    // the feedback of each slot), so asking twice never shows two dots of one feedback. label is the chip's first text
    // instead of "New feedback".
    function replay(item, { busy = [], ids = [], label = '' } = {}) {
        if (!item || item.id === null || item.id === undefined) return [];
        const same = (Array.isArray(ids) ? ids : []).indexOf(String(item.id));
        const slot = same >= 0 && same < DOTS ? same : dotSlots(Array.isArray(busy) ? busy : [], 1)[0];
        return [Object.assign(dotRun(item), { slot, delay: 0, label: String(label || '') })];
    }

    // One feedback as far as it had come at a past moment: only the parts that had ended by then (at, from rfDotItem), so
    // the same moment reads the same later on. A part without a time is left out. The answer had not gone out by then when
    // one of its times is later, or when the visitor's screen left and nobody ever got one. slow is left out: it is only known
    // for a feedback whose journey somebody opened, and the same moment has to read the same for everybody
    const MAIL_TRY_MS = 630 * 1000; // no try of the email lasts longer (EMAIL_TRY_MS in email/service.js)
    function asOf(item, until) {
        const by = (at) => Number.isFinite(at) && at <= until, after = (at) => Number.isFinite(at) && at > until;
        const end = item.end || {}, em = item.email || {};
        const stages = (item.stages || []).map((s) => ({ ...s, slow: false, ms: by(s.at) ? s.ms : null }));
        const waiting = item.left || after(item.savedAt) || (item.stages || []).some((s) => after(s.at));
        const sending = by(em.from) && (em.state ? after(em.at) : em.due && until - em.from < MAIL_TRY_MS);
        return {
            ...item, stages,
            end: by(end.at) ? end : by(item.savedAt) ? { kind: 'ok', saved: true, text: 'Saved' } : { kind: '', saved: null, text: waiting ? 'No answer by then' : 'When it ended is not recorded' },
            email: by(em.at) ? { ...em, slow: false } : sending ? { state: 'going', text: 'Email on its way' } : { state: '' },
            walls: (item.walls || []).filter((w) => w && by(w.at)).map((w) => ({ ...w, slow: false }))
        };
    }

    // the feedback of one saved moment in the playback: the same dots, the last three received, oldest first, one slot
    // each, the playback having stopped every other dot. label(item) gives each chip's first text. until: that moment
    function past(items, label, until) {
        const list = (Array.isArray(items) ? items : []).filter((it) => it && it.id !== null && it.id !== undefined).slice(-DOTS);
        return list.map((it, i) => Object.assign(dotRun(Number.isFinite(until) ? asOf(it, until) : it), { slot: i, delay: i * DOT_GAP_MS, label: String(typeof label === 'function' ? label(it) : label || '') }));
    }

    // The coloured lines of the live twin move only on real events. events() compares what the page has now with what
    // was already played (seen) and returns the new events: a path check walk when the last walk time changed, a health
    // check when its check time changed (one line to each part it really asked), and a heartbeat for each tablet whose
    // last report moved on by at least BEAT_STEP_MS (seconds_ago is rounded, so smaller moves are not new reports).
    // seen null means the view just opened: the newest events play once, one after another, so the view shows motion
    // at once. Heartbeats after a health check play at their real place inside the minute between the two checks.
    const BEAT_STEP_MS = 30000;
    const HEALTH_LEG = { database: 'adminDb', kiosk: 'adminKiosk', email: 'adminEmail' };
    const RAN = { ok: 'graphite', warn: 'amber', down: 'red' };
    const STEP_KEY = { ok: 'violet', warn: 'amber', down: 'red' };
    function events(seen, { run = null, checkedAt = null, checks = null } = {}) {
        const first = !seen;
        const was = seen || { run: null, health: null, beats: {} };
        const next = { run: was.run, health: was.health, beats: Object.assign({}, was.beats) };
        const list = [];
        let t = 0;
        const runAt = run && run.at ? String(run.at) : null;
        if (runAt && runAt !== was.run) {
            next.run = runAt;
            const steps = (Array.isArray(run.steps) ? run.steps : [])
                .filter((s) => s && STEP_KEY[s.state])
                .map((s) => ({ key: String(s.key), tone: STEP_KEY[s.state] }));
            if (steps.length) { list.push({ kind: 'path', delay: 0, steps }); t = first ? 2800 : 0; }
        }
        const at = Date.parse(checkedAt);
        if (Number.isFinite(at) && String(checkedAt) !== was.health) {
            const prev = Date.parse(was.health);
            next.health = String(checkedAt);
            const byKey = {};
            (Array.isArray(checks) ? checks : []).forEach((c) => { if (c && c.key) byKey[c.key] = c; });
            const legs = Object.keys(HEALTH_LEG).filter((k) => byKey[k] && RAN[byKey[k].status]).map((k) => ({ path: HEALTH_LEG[k], tone: RAN[byKey[k].status] }));
            if (legs.length) list.push({ kind: 'health', delay: t, legs });
            const tab = byKey.tablets;
            const devices = tab && tab.detail && Array.isArray(tab.detail.devices) ? tab.detail.devices.filter((d) => d && typeof d === 'object') : [];
            // the same order as the stands: online first, so a beat lands on the stand that shows its tablet
            const order = devices.slice().sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));
            const span = Number.isFinite(prev) ? Math.max(0, Math.min(60000, at - prev)) : 0;
            let n = 0;
            order.forEach((d, i) => {
                const secs = Number(d.seconds_ago), id = String(d.device_id || '');
                if (!id || !d.online || d.seconds_ago === null || d.seconds_ago === undefined || !Number.isFinite(secs)) return;
                const beat = at - secs * 1000, last = was.beats[id];
                if (Number.isFinite(last) && beat - last < BEAT_STEP_MS) return;
                next.beats[id] = beat;
                const stand = 't' + Math.min(i + 1, STANDS);
                const real = first || !Number.isFinite(prev) ? 0 : Math.max(0, Math.min(span, beat - prev));
                list.push({ kind: 'beat', stand, delay: Math.max(t + 900 + n * 350, real) });
                n++;
            });
        }
        return { seen: next, list };
    }

    // One step of one submission against the same step of the submissions before it (GET /api/admin/twin/usual).
    // step is { n, median, p90, floor } for that step and min the past times needed. The answer's state:
    //   'none'  the step has no time
    //   'few'   fewer than min past times, so what is usual is not known yet
    //   'slow'  slower than 9 in 10 of the past times AND at least floor ms over the median
    //   'usual' anything else
    // diff is ms over (or under, below 0) the median. The longest step is not judged here: it can be quite usual.
    function usual(ms, step, min) {
        if (!Number.isFinite(ms) || ms < 0) return { state: 'none' };
        const n = step && Number.isFinite(step.n) ? step.n : 0;
        const known = step && n >= min && Number.isFinite(step.median) && Number.isFinite(step.p90);
        if (!known) return { state: 'few', n, min };
        const diff = ms - step.median;
        const floor = Number.isFinite(step.floor) ? step.floor : 0;
        return { state: ms > step.p90 && diff >= floor ? 'slow' : 'usual', n, median: step.median, p90: step.p90, diff };
    }

    return { model, details, ago, signoffs, replay, past, stages, stageEvents, events, usual, WALL_AWAY_MS };
})();
// <Jun Kai end>
