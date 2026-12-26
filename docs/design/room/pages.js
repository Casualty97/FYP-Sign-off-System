// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The look "room" on every page but Maintenance. The Dashboard gets a lower room over its board, with the numbers of its
// own tiles at the places they come from, and its counts per day become bars. The Hardware graph gets calm lines. This
// script asks the server nothing: a number the page does not have is left out, one it could not read says "Not known".
(() => {
    if (window.roomPages) return;
    const q = (sel, root) => (root || document).querySelector(sel), qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const put = (el, key, value) => { if (value === null || value === undefined || value === false) { if (key in el.dataset) delete el.dataset[key]; } else if (el.dataset[key] !== String(value)) el.dataset[key] = value; };
    const safe = (fn, other) => { try { const v = fn(); return v === undefined ? other : v; } catch { return other; } };
    const mark = (state) => '<i class="room-mark" data-mark="' + state + '" aria-hidden="true"></i>';
    const isDark = () => document.documentElement.dataset.theme === 'dark';
    const R = {};

    // ---- dark mode -------------------------------------------------------------------------------------------------
    // The dark colours of the product are built by its own script when dark mode is switched on. A page that only got the
    // attribute has light boxes with pale text, so the product is asked to do its part first
    const darkStyles = () => { if (isDark() && !q('#admin-dark-styles')) safe(() => adminApplyScheme('dark')); };

    // ---- the room over the board ------------------------------------------------------------------------------------
    // the walls get nothing when one of these parts is down
    const LOST = { kiosk: ['tree', 'pledge'], database: ['tree', 'pledge'] };
    const FACTS = [['tablets', 'today'], ['tablets', 'online'], ['pc', 'cpu'], ['pc', 'memory'], ['pc', 'gpu'], ['pc', 'disk'], ['tree', 'leaves'], ['pledge', 'pledges']];
    const PAGES = { today: 'feedback-data', cpu: 'hardware', memory: 'hardware', gpu: 'hardware', disk: 'hardware', leaves: 'digital-tree', pledges: 'pledgeboard' };

    function build() {
        const page = q('#dashboard-page'), head = page && q('.wg-header', page), answer = q('#wg-answer');
        if (R.room || !head || !answer || !q('#wg-board') || typeof roomScene !== 'object') return;
        R.room = make('<section class="pg-room is-first" id="pg-room" aria-label="The centre now"><div class="pg-scene" aria-hidden="true"></div><span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span><div class="pg-facts" role="group" aria-label="Numbers of the tiles below"></div></section>');
        [R.scene, R.sign, R.facts] = Array.from(R.room.children);
        R.scene.innerHTML = safe(() => roomScene.svg(), '');
        page.prepend(R.room);
        R.scene.before(head, answer);
        answer.prepend(make(mark('unknown')));
        R.facts.innerHTML = ['tablets', 'pc', 'tree', 'pledge'].map((at) => '<div class="pg-spot" data-at="' + at + '">' + FACTS.filter((f) => f[0] === at).map((f) => '<a href="#" data-fact="' + f[1] + '" hidden></a>').join('') + '</div>').join('');
        R.facts.addEventListener('click', (event) => {
            const a = event.target.closest('a');
            if (!a) return;
            event.preventDefault();
            if (a.dataset.fact === 'online') showHealthTablets(); else showPage(PAGES[a.dataset.fact]);
        });
        const again = () => { cancelAnimationFrame(R.frame); R.frame = requestAnimationFrame(paint); };
        const see = { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'data-mark', 'data-count', 'hidden', 'class'] };
        const watch = new MutationObserver(again);
        [answer, q('#mt-status'), q('#dashboard-updated')].forEach((el) => el && watch.observe(el, see));
        watch.observe(page, { attributes: true, attributeFilter: ['class'] });
        new MutationObserver(() => { dress(q('#wg-board')); again(); }).observe(q('#wg-board'), { childList: true, subtree: true });
        new MutationObserver(() => dress(q('#wg-tiles'))).observe(q('#wg-tiles'), { childList: true });
        new ResizeObserver(again).observe(R.room);
        // the minute check of the header knows how many tablets report. It tells the Dashboard, and this listens too
        const tell = safe(() => dashboardWidgets.signOff);
        if (tell) dashboardWidgets.signOff = (said) => { R.said = said; tell(said); again(); };
        // the numbers stand still when they arrive
        safe(() => { dashboardWidgets.countUp = () => {}; });
        dress(q('#wg-board'));
        paint();
    }

    // which part of the picture the fault of the answer is about: the incident says it, else the tile of the kiosk
    function faultPart() {
        const id = (q('#wg-answer button') || { dataset: {} }).dataset.incident;
        const all = [...safe(() => incidentsList, []), ...safe(() => incidentsQuickData.open, [])], inc = id && all.find((i) => i && String(i.id) === id);
        if (inc) return safe(() => miPartOf(inc), null);
        return q('#wg-board .wg[data-type="kiosk"] .wg-dot.is-down') ? 'kiosk' : null;
    }
    // the same parts as on Maintenance, by its own rule: no AI part while the AI is off, or while the page has not asked yet
    const aiGone = () => safe(() => !mt.health || !!maintenanceVerdict.nodes(mt.failed ? null : mt.overview, mt.health).ai.gone, true);
    const MARK = { ok: 'ok', warn: 'look', fault: 'fault' };
    function paint() {
        if (!R.room || !R.room.offsetParent) return;
        const answer = q('#wg-answer'), s = answer.dataset.s, dot = (q('#mt-status') || { dataset: {} }).dataset.mark;
        // "calm" is more than one state: a check that still runs, a kiosk that is closed, or nothing known
        put(answer, 'mark', MARK[s] || (/^Checking/.test(q('strong', answer).textContent) ? 'check' : dot === 'closed' ? 'closed' : 'unknown'));
        put(answer.firstElementChild, 'mark', answer.dataset.mark);
        const bad = s === 'fault' ? faultPart() : null, lost = LOST[bad] || [], tablets = tabletsOnline(), list = safe(() => mt.health.find((c) => c.key === 'tablets').detail.devices.length, null);
        const noAi = aiGone(), expect = Object.fromEntries(lost.map((id) => [id, 'expect']));
        qa('.rs-part', R.scene).forEach((el) => {
            const id = el.dataset.part;
            el.classList.toggle('is-dark', id === bad || lost.includes(id));
            el.classList.toggle('is-dim', !!bad && id !== bad);
            if (id === 'ai') el.toggleAttribute('hidden', noAi);
            if (id !== 'tablets') return;
            put(el, 'online', Math.min(3, tablets || 0));
            // a stand for each tablet the page knows: the list of the health check, else the ones that report. A dark third
            // stand beside "2 tablets online" would claim a silent tablet that nobody knows about
            put(el, 'known', list === null && !tablets ? null : Math.max(list || 0, tablets || 0));
        });
        qa('.rs-rail', R.scene).forEach((el) => {
            const edge = safe(() => maintenanceDependencies.EDGES.find((e) => e.key === el.dataset.e), null);
            // the rule of the Maintenance room: only the lines of the broken part itself are cut, its neighbours still send
            el.classList.toggle('is-cut', !!edge && !!bad && safe(() => roomLook.isCut(edge, expect, bad), false));
            el.toggleAttribute('hidden', !!edge && edge.key === 'ia' && noAi);
            el.classList.toggle('is-dim', !!bad);
        });
        R.bad = bad;
        paintFacts(tablets);
        place();
        if (R.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => R.room.classList.remove('is-first')));
    }

    // ---- the numbers in the room: read from the tiles, so both always say the same ------------------------------------
    const tile = (type) => q('#wg-board .wg[data-type="' + type + '"]');
    // undefined: the page does not have the number. null: it could not be read
    const unread = (type) => { const el = tile(type); return el && q('.wg-state.is-error', el) ? null : undefined; };
    function today(type) {
        const el = tile(type), n = el && q('.wg-value[data-count]', el);
        return n ? Number(n.dataset.count) : unread(type);
    }
    // the last bar of a tile, when its day is today
    function lastDay(type, word) {
        const now = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Singapore' });
        for (const from of [type, 'daily']) {
            const el = tile(from), all = el ? qa('.wg-bars > div[data-tip]', el) : [], [text, day = ''] = all.length ? all[all.length - 1].dataset.tip.split('|') : [''];
            const m = new RegExp('([\\d,]+) ' + word).exec(text);
            if (m && day.endsWith(now)) return Number(m[1].replace(/,/g, ''));
        }
        return unread(type);
    }
    function tabletsOnline() {
        const o = safe(() => mt.overview, null), t = o && o.readiness && o.lastRun && o.readiness.runAt === o.lastRun.at ? o.readiness.tablets : null;
        if (t && Date.now() - mt.stateReadAt < 180000) return t.state === 'online' ? t.online : 0;
        const m = R.said && /(\d+) tablets? (?:is|are) online/.exec(R.said.sub);
        return m ? Number(m[1]) : undefined;
    }
    function reading(key) {
        const el = tile('hardware'), num = el && q('.hw-key-' + key + ' .wg-hw-num', el);
        if (num) return { v: q('.wg-hw-none', num) ? null : parseInt(num.textContent, 10), s: num.parentElement.dataset.s };
        return { v: unread('hardware') };
    }
    function paintFacts(tablets) {
        const many = (n, one, more) => (n === 1 ? one : more), NAME = { cpu: 'CPU', memory: 'Memory', gpu: 'GPU', disk: 'Disk' };
        const value = (n, unit) => (n === null ? '<b data-none>Not known</b>' : '<b>' + n.toLocaleString() + (unit || '') + '</b>');
        const show = (key, n, html) => {
            const a = q('[data-fact="' + key + '"]', R.facts), text = n === undefined ? '' : html(n);
            a.hidden = !text;
            if (a.rmHtml !== text) { a.rmHtml = text; a.innerHTML = text; }
        };
        show('today', today('today'), (n) => value(n) + ' ' + many(n, 'sign off', 'sign offs') + ' today');
        show('online', tablets, (n) => value(n) + ' ' + many(n, 'tablet', 'tablets') + ' online');
        Object.keys(NAME).forEach((k) => { const r = reading(k); show(k, r.v, (n) => NAME[k] + ' ' + (r.s === 'warn' ? mark('look') : r.s === 'down' ? mark('fault') : '') + value(n, '%')); });
        show('leaves', lastDay('leaves', 'lea(?:f|ves)'), (n) => value(n) + ' new ' + many(n, 'leaf', 'leaves') + ' today');
        show('pledges', lastDay('pledges', 'pledges?'), (n) => value(n) + ' ' + many(n, 'pledge', 'pledges') + ' today');
    }

    // too little room beside a long answer: the picture goes under it, as on a phone
    function place() {
        const w = R.room.clientWidth, text = q('#wg-answer > div'), key = [w, text.textContent, R.bad, q('#wg-head-actions').childElementCount].join('|');
        if (!w) return;
        if (R.key !== key) {
            const cam = (w >= 900 && camera(w, true)) || camera(w, false);
            if (!cam) return;
            Object.assign(R, { key, cam });
        }
        const cam = R.cam, h = R.scene.clientHeight, wide = 'wide' in R.room.dataset;
        q('.rs-cam', R.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
        const box = (id) => roomScene.box(cam, id), move = (at, x, y) => { q('[data-at="' + at + '"]', R.facts).style.transform = wide ? 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)' : ''; };
        const t = box('tablets'), pc = box('pc'), tree = box('tree'), pledge = box('pledge');
        move('tablets', Math.max(32, t.x - 148), t.y + t.h - 60);
        move('pc', pc.x, h - 34);
        move('tree', tree.x + tree.w + 16, tree.y + tree.h / 2 - 6);
        move('pledge', pledge.x + pledge.w + 16, pledge.y + pledge.h / 2 - 24);
        const sign = R.bad ? safe(() => roomScene.sign(cam, R.bad), null) : null;
        R.sign.hidden = !sign;
        if (sign) R.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y + R.scene.offsetTop) + 'px)';
    }

    // the camera keeps out of the answer and leaves air at both sides for the numbers. On a narrow page they stand under it
    function camera(w, wide) {
        put(R.room, 'wide', wide ? '' : null);
        const h = R.scene.clientHeight, room = R.room.getBoundingClientRect(), l = wide ? 176 : 0, r = wide ? 172 : 0, range = document.createRange(), text = q('#wg-answer > div');
        if (!h) return null;
        range.selectNodeContents(text);
        const to = (box, right = box.right, left = room.left) => ({ l: left - room.left - l, t: 0, r: right - room.left - l, b: box.bottom - room.top });
        const next = q('#wg-answer .ui-btn'), acts = q('#wg-head-actions').getBoundingClientRect();
        const keepOut = wide ? [to(text.getBoundingClientRect(), Math.max(...Array.from(range.getClientRects(), (b) => b.right), room.left)), to(next.getBoundingClientRect()), to(acts, room.right, acts.left)] : null;
        const cam = safe(() => roomScene.fit({ w: w - l - r, h: h - (wide ? 34 : 0), keepOut, sizes: null }), null);
        if (!cam || (wide && cam.k < 0.36)) return null;
        cam.x += l;
        return cam;
    }

    // ---- the head of Hardware: a low piece of the same room with the server PC alone, cut by its lower edge ------------
    const PC = ['pc', 'admin', 'kiosk', 'database', 'archive'];
    function buildLow() {
        const page = q('#hardware-page'), head = page && q('.ui-page-header', page);
        if (R.low || !head || typeof roomScene !== 'object') return;
        const low = R.low = make('<section class="pg-room pg-low is-first" aria-label="Hardware"><div class="pg-scene" aria-hidden="true">' + safe(() => roomScene.svg(), '') + '</div></section>');
        // only the PC and what runs on it: no screens, no lines that would leave the picture
        qa('.rs-part', low).forEach((el) => { el.toggleAttribute('hidden', !PC.includes(el.dataset.part)); });
        qa('.rs-rail', low).forEach((el) => el.toggleAttribute('hidden', !['ad', 'da'].includes(el.dataset.e)));
        qa('.rs-spill', low).forEach((el) => el.setAttribute('hidden', ''));
        page.prepend(low);
        low.prepend(head);
        // "Last" belongs to the ranges, also when the row breaks
        const word = q('#hardware-range-word'), ranges = q('#hardware-range-wrap');
        if (word && ranges) { const row = make('<div class="pg-last"></div>'); word.before(row); row.append(word, ranges); }
        const see = new ResizeObserver(() => { cancelAnimationFrame(R.lowFrame); R.lowFrame = requestAnimationFrame(placeLow); });
        [low, head.lastElementChild].forEach((el) => see.observe(el));
    }
    function placeLow() {
        const low = R.low, w = low.clientWidth, cam0 = { x: 0, y: 0, k: 1 };
        if (!w) return;
        put(low, 'wide', w >= 900 ? '' : null);
        const box = (id) => roomScene.box(cam0, id), left0 = low.getBoundingClientRect().left, range = document.createRange(), pc = box('pc'), db = box('database');
        range.selectNodeContents(q('.ui-page-header > div', low));
        const words = Math.max(0, ...Array.from(range.getClientRects(), (b) => b.right)) - left0, acts = q('.ui-page-header', low).lastElementChild.getBoundingClientRect().left - left0;
        // beside the words. Where a tower would stand behind the state and the buttons, the PC goes under them
        let left = words + 40, k = Math.min(1, (w - 32 - left) / pc.w), top = left + (db.x + db.w - pc.x) * k > acts - 20 ? 68 : 24;
        if (w < 900 || k < 0.6) {
            put(low, 'wide', null);
            k = Math.min(1, (w - 32) / pc.w); left = (w - pc.w * k) / 2; top = 4;
        }
        const high = Math.min(...PC.map((id) => box(id).y));
        qa('.rs-part[data-part="ai"], .rs-rail[data-e="ia"]', low).forEach((el) => el.toggleAttribute('hidden', aiGone()));
        q('.rs-cam', low).style.transform = 'translate(' + (left - pc.x * k).toFixed(1) + 'px,' + (top - high * k).toFixed(1) + 'px) scale(' + k.toFixed(4) + ')';
        requestAnimationFrame(() => low.classList.remove('is-first'));
    }

    // ---- the charts of the board: a count per day is a bar from zero, everything else a straight line -----------------
    const DAYS = ['today', 'month', 'trends'];
    function dress(root) {
        qa('.wg-chart', root).forEach((chart) => {
            if (chart.rmDone) return;
            chart.rmDone = true;
            const type = chart.closest('[data-type]')?.dataset.type, vals = chart.dataset.vals ? chart.dataset.vals.split(',').map(Number) : [];
            if (DAYS.includes(type) && vals.length > 1) return days(chart, vals);
            qa('.wg-stroke', chart).forEach((path) => {
                // only the points stay of each curve: M x y C a b c d x y
                const n = path.getAttribute('d').match(/-?[\d.]+/g).map(Number), pts = [n.slice(0, 2)];
                if (!/C/.test(path.getAttribute('d'))) return;
                for (let i = 2; i + 5 < n.length; i += 6) pts.push(n.slice(i + 4, i + 6));
                path.setAttribute('d', 'M' + pts.map((p) => p.join(' ')).join(' L'));
            });
        });
        // the ring of the breakdown becomes one bar with the same two parts
        qa('.wg-rings', root).forEach((ring) => {
            if (q('.pg-share', ring)) return;
            const arc = q('.wg-ring-fg', ring), share = arc ? 100 - (Number(arc.getAttribute('stroke-dashoffset')) / Number(arc.getAttribute('stroke-dasharray'))) * 100 : 0;
            ring.append(make('<span class="pg-share" aria-hidden="true"' + (arc ? '' : ' data-none') + '><i style="width:' + share.toFixed(1) + '%"></i></span>'));
        });
    }
    function days(chart, vals) {
        const n = vals.length, high = Math.max(...vals), at = (v) => ((v / (high || 1)) * 90).toFixed(2) + '%';
        chart.classList.add('pg-days');
        chart.classList.toggle('is-year', n > 62);
        chart.closest('.wg-body').style.setProperty('--n', n);
        qa('svg', chart).forEach((el) => el.remove());
        chart.insertAdjacentHTML('afterbegin', vals.map((v, i) => '<i class="pg-bar' + (i === n - 1 ? ' is-last' : '') + '" style="--x:' + ((i / (n - 1)) * 100).toFixed(2) + '%;height:' + at(v) + '"></i>').join(''));
        const plot = chart.closest('.wg-plot'), xs = q('.wg-xs', chart.closest('.wg-body'));
        if (xs && xs.children.length === n) xs.classList.add('pg-each');
        // the days stand over the bars: the lower edge of a large tile is often under the edge of the window
        if (xs && plot) { xs.classList.add('pg-over'); plot.before(xs); }
        if (!plot || !high) return;
        // one quiet line for the highest day, and the last number over its own bar
        plot.insertAdjacentHTML('afterbegin', '<i class="pg-top" style="height:' + at(high) + '"><span>Highest day ' + high.toLocaleString() + '</span></i>');
        const last = q('.wg-last', chart);
        if (last) last.style.cssText = 'top:auto;bottom:calc(2% + ' + at(vals[n - 1]) + ')';
    }

    // ---- the graphs of Hardware and Feedback Reports ------------------------------------------------------------------
    const PART = { light: { cpu: '#1f6fd0', memory: '#0f8a71', gpu: '#a0408f', disk: '#33463d' }, dark: { cpu: '#6ba6ff', memory: '#3cc9a7', gpu: '#d58bc9', disk: '#c3d2c9' } };
    const ink = () => (isDark() ? { text: '#e9f1ec', muted: '#a6b8ae', grid: 'rgba(163, 181, 170, 0.2)', card: '#14231c', none: 'rgba(163, 181, 170, 0.05)', count: '#c4ee83' } : { text: '#16271f', muted: '#50625a', grid: 'rgba(22, 39, 31, 0.12)', card: '#ffffff', none: 'rgba(16, 57, 45, 0.03)', count: '#10392d' });
    const font = (weight = 400) => weight + ' 12px ' + getComputedStyle(document.body).fontFamily;
    const lastOf = (set) => { const d = (set && set.data) || []; for (let i = d.length - 1; i >= 0; i--) if (d[i] && Number.isFinite(d[i].y)) return d[i]; return null; };
    function hardware() {
        if (typeof hardwareGuidePlugin !== 'object') return;
        const calm = (chart) => {
            // the product may still be drawing its lines in. That movement would carry every point back to its old place after
            // our change, outside of the graph, so it ends first
            chart.stop();
            const o = chart.options, c = ink();
            chart.data.datasets.forEach((d) => { d.tension = 0; if (!d.isBand) { d.borderWidth = 2; d.pointHoverBorderColor = c.card; } });
            o.scales.x.ticks.font = o.scales.y.ticks.font = { size: 12 };
            o.scales.x.border.color = c.grid;
            o.scales.y.ticks.stepSize = 50;
            o.layout.padding.right = chart.$hardwareKey === 'all' ? 116 : 52;
        };
        const paintAll = () => {
            Object.assign(HARDWARE_COLORS, PART[isDark() ? 'dark' : 'light']);
            Object.values(hardwareCharts).forEach(calm);
        };
        const config = window.hardwareChartConfig, render = window.renderHardwareSeries;
        // the product has a fixed grey for the disk in dark mode; the line takes the colour of its square beside the name
        const colour = (key) => PART[isDark() ? 'dark' : 'light'][key], own = window.hardwarePaint;
        window.hardwarePaint = (sets, key) => { own(sets, key); sets.slice(0, 2).forEach((d) => { d.borderColor = d.pointHoverBackgroundColor = colour(key); }); sets.slice(2).forEach((d) => { d.backgroundColor = colour(key) + '1f'; }); };
        window.hardwareTheme = ink;
        window.hardwareChartConfig = (key) => { Object.assign(HARDWARE_COLORS, PART[isDark() ? 'dark' : 'light']); return config(key); };
        window.renderHardwareSeries = (data) => { paintAll(); render(data); };
        // where nothing was measured the ground is a little darker; the two alert lines are thin and say their number once
        hardwareGuidePlugin.beforeDatasetsDraw = (chart) => {
            const { ctx, chartArea: a, scales } = chart, c = ink();
            if (!a || !scales.x || !scales.y) return;
            ctx.save();
            ctx.fillStyle = c.none;
            (chart.$hardwareSpans || []).forEach(([from, to]) => {
                const l = Math.max(a.left, scales.x.getPixelForValue(from)), r = Math.min(a.right, scales.x.getPixelForValue(to));
                if (r - l < 3) return;
                ctx.fillRect(l, a.top, r - l, a.bottom - a.top);
                if (r - l < 160) return;
                ctx.save(); ctx.fillStyle = c.muted; ctx.font = font(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText('No samples', (l + r) / 2, (a.top + a.bottom) / 2 + 22); ctx.restore();
            });
            ctx.font = font();
            ctx.textBaseline = 'middle';
            const lines = hardwareLinesFor(chart), legend = q('#hardware-page .hw-legend');
            // the two lines say their limit. The legend says it only when they are not drawn, because the parts have different ones
            if (legend) put(legend, 'told', lines.length > 1 ? '' : null);
            lines.forEach(([value, color, label]) => {
                const y = Math.round(scales.y.getPixelForValue(value)) + 0.5, w = ctx.measureText(label).width;
                ctx.globalAlpha = 0.6; ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
                ctx.beginPath(); ctx.moveTo(a.left + w + 14, y); ctx.lineTo(a.right, y); ctx.stroke();
                ctx.globalAlpha = 1; ctx.fillStyle = c.muted; ctx.textAlign = 'left';
                ctx.fillText(label, a.left + 6, y);
            });
            ctx.restore();
        };
        // the name and the last value of each line stand at its end, spread apart when they would touch
        const ends = (chart, keys) => {
            const { ctx, chartArea: a, scales } = chart, c = ink();
            if (!a || !scales.y) return;
            const all = keys.map((key, i) => {
                const [own, ahead] = chart.data.datasets.slice(i * 4, i * 4 + 2), last = lastOf(own), end = lastOf(ahead) || last;
                return end && { key, y: Math.min(a.bottom - 6, Math.max(a.top + 6, scales.y.getPixelForValue(end.y))), text: end === last ? Math.round(end.y) + '%' : '' };
            }).filter(Boolean).sort((p, r) => p.y - r.y);
            for (let i = 1; i < all.length; i++) all[i].y = Math.max(all[i].y, all[i - 1].y + 18);
            const over = all.length ? all[all.length - 1].y - (a.bottom - 6) : 0;
            if (over > 0) { all[all.length - 1].y -= over; for (let i = all.length - 2; i >= 0; i--) all[i].y = Math.min(all[i].y, all[i + 1].y - 18); }
            ctx.save();
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            all.forEach(({ key, y, text }) => {
                let x = a.right + 10;
                if (keys.length > 1) {
                    ctx.fillStyle = colour(key); ctx.fillRect(x, y - 1, 10, 2.5);
                    ctx.fillStyle = c.text; ctx.font = font(600); ctx.fillText(HARDWARE_NAMES[key], x + 16, y);
                    x += 20 + ctx.measureText(HARDWARE_NAMES[key]).width;
                }
                ctx.fillStyle = c.text; ctx.font = font(keys.length > 1 ? 400 : 600); ctx.fillText(text, x, y);
            });
            ctx.restore();
        };
        hardwareEndLabelPlugin.afterDatasetsDraw = (chart) => ends(chart, HARDWARE_METRICS);
        hardwareGuidePlugin.afterDatasetsDraw = (chart) => { if (chart.$hardwareKey !== 'all') ends(chart, [chart.$hardwareKey]); };
        // graphs that were drawn before this script came
        R.graphs = () => {
            paintAll();
            Object.values(hardwareCharts).forEach((chart) => {
                const keys = chart.$hardwareKey === 'all' ? HARDWARE_METRICS : [chart.$hardwareKey], c = ink(), s = chart.options.scales;
                keys.forEach((key, i) => hardwarePaint(chart.data.datasets.slice(i * 4, i * 4 + 4), key));
                chart.$hardwareTheme = c;
                s.x.ticks.color = s.y.ticks.color = c.muted; s.y.grid.color = c.grid;
                chart.update('none');
            });
        };
        R.graphs();
    }
    function reports() {
        const own = window.createVisitorTrendsChart;
        if (typeof own !== 'function') return;
        const bars = () => {
            const chart = safe(() => visitorTrendsChart, null), c = ink();
            if (!chart) return;
            chart.stop();
            chart.config.type = 'bar';
            Object.assign(chart.data.datasets[0], { backgroundColor: c.count, borderWidth: 0, maxBarThickness: 40, categoryPercentage: 0.8, barPercentage: 0.75 });
            chart.options.plugins.legend.display = false;
            Object.assign(chart.options.scales.y.grid, { color: c.grid });
            chart.options.scales.y.ticks.maxTicksLimit = 3;
            ['x', 'y'].forEach((k) => { chart.options.scales[k].ticks.color = c.muted; chart.options.scales[k].ticks.font = { size: 12 }; });
            chart.update('none');
        };
        window.createVisitorTrendsChart = (labels, data) => { own(labels, data); bars(); };
        R.bars = bars;
        bars();
    }

    // ---- a grey pill of the product is more than one state: its word tells which --------------------------------------
    function pills() {
        qa('.page.active .ui-pill-muted').forEach((el) => {
            const text = el.textContent.trim();
            put(el, 'mark', !q('.ui-dot', el) ? null : /\boff\b|stopped|paused|disabled/i.test(text) ? 'off' : /closed/i.test(text) ? 'closed' : 'unknown');
        });
    }

    function start() {
        darkStyles();
        safe(hardware);
        safe(reports);
        build();
        buildLow();
        pills();
        const main = q('.page-content');
        if (main) new MutationObserver(() => { cancelAnimationFrame(R.next); R.next = requestAnimationFrame(pills); }).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        window.addEventListener('admin-color-scheme', () => { if (R.graphs) safe(R.graphs); if (R.bars) safe(R.bars); });
        new MutationObserver(darkStyles).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    window.roomPages = { R, paint };
    start();
})();
// <Jun Kai end>
