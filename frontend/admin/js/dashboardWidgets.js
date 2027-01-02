// Owner: Role 3, Jun Kai.
// What each widget of the Dashboard board shows: one draw function per widget type, and the loading of their numbers
// from the routes the Dashboard used before it became a board. The board itself (places, dragging, the gallery,
// saving) is dashboardBoard.js. Every text that comes from the server goes through esc() before it is put in the page.
// <Jun Kai start>
const dashboardWidgets = (function () {
    'use strict';
    const esc = (value) => escapeHtmlSafe(value);
    const count = (value) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };
    const num = (value) => count(value).toLocaleString();
    const f1 = (n) => (Math.round(n * 10) / 10).toString();
    const icon = (name, size) => uiIcon(name, size || 16);
    // what a widget's frame takes of its height: the padding, the title row and the border
    const CHROME = 64;
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    // the server counts its days in Singapore time, so "today" and "this month" are taken there too
    const sgtNow = () => new Date(Date.now() + 8 * 3600 * 1000);
    const sgtDay = (ms) => Math.floor((ms + 8 * 3600 * 1000) / 86400000);

    // ---------- the numbers ----------
    // One entry per request. A widget names the entries it needs; an entry is loaded when a widget on the board or in
    // the gallery needs it, again on Refresh, and quietly every 30 seconds while the board is on screen (dashboardBoard.js).
    const trend = (range) => ({ url: '/api/admin/visitor-trends?range=' + range, pick: (d) => d.data });
    const SOURCES = {
        stats: { url: '/api/admin/dashboard', pick: (d) => d.stats },
        feedback: { url: '/api/admin/feedback-stats', pick: (d) => d.stats },
        days: { url: '/api/admin/leaf-pledge-trends?days=6', pick: (d) => d.data },
        alerts: { url: '/api/admin/intervention-alerts', pick: (d) => d.alerts },
        passport: { url: '/api/admin/journey-passport', pick: (d) => d.passport },
        kiosk: { url: '/api/admin/server/status', pick: (d) => d, wait: 8000 },
        overview: { url: '/api/admin/maintenance/overview', pick: (d) => d.overview },
        // the database check answers 500 with the reason when the database is down: an answer, not a failed load
        database: { url: '/api/test-db', pick: (d) => d, anyStatus: true },
        'trends:week': trend('week'),
        'trends:month': trend('month'),
        'trends:year': trend('year'),
        // the Monitoring and Data widgets read the routes of their own pages
        hwLive: { url: '/api/admin/hardware/live', pick: (d) => d.live },
        hwLines: { url: '/api/admin/hardware/settings', pick: (d) => d.alerts },
        hwHour: { url: '/api/admin/hardware/series?range=1h', pick: (d) => d },
        hwSeries: { url: '/api/admin/hardware/series?range=30d', pick: (d) => d },
        incidents: { url: '/api/admin/aiops/incidents?status=open&limit=200', pick: (d) => d.incidents },
        incidentsClosed: { url: '/api/admin/aiops/incidents?status=resolved&limit=1', pick: (d) => d.incidents },
        health: { url: '/api/admin/health/history', pick: (d) => d },
        healthLayout: { url: '/api/admin/health/layout', pick: (d) => d },
        archive: { url: '/api/admin/visitor-archive/overview', pick: (d) => d },
        audit: { url: '/api/admin/audit-logs?limit=8', pick: (d) => d.logs }
    };
    // A request without an answer is given up after this time, or after its own wait. Then its old numbers say that they are old,
    // and the next round asks again. Without it a server that hangs left the whole board as it was
    const WAIT_MS = 20000;
    // name -> { status: 'loading' | 'ok' | 'error', value, pending, at: when it last came back, failed: the last try failed,
    // silent: the last try got no answer from the server }
    const held = {};
    let serverSilent = false;
    let changed = () => {};
    let signOff = null; // what the header button says about the sign off checks ({ s, text, sub, real, came, checks, grey, unsaved }, maintenance.js mtPaintDot), null before its first answer
    let signedOut = false;

    // The newest request tells whether the server answers. When that changes, the button in the header asks at once too, so it does
    // not say something else than the widgets until its next round
    function heard(entry, silent) {
        entry.silent = silent;
        if (silent === serverSilent) return;
        serverSilent = silent;
        if (typeof refreshMaintenanceDot === 'function') refreshMaintenanceDot(true);
    }

    async function request(name) {
        const source = SOURCES[name], entry = held[name];
        // an old browser without this has no limit and waits like before
        const signal = typeof AbortSignal === 'function' && AbortSignal.timeout ? AbortSignal.timeout(source.wait || WAIT_MS) : undefined;
        let response, data, whole = false;
        try {
            response = await fetch(source.url, { cache: 'no-store', signal });
            if (response.status !== 401) data = await response.json();
            whole = true;
        } catch (error) {
            whole = !!response && error.name === 'SyntaxError'; // it came to its end and is no JSON
            throw error;
        } finally {
            // an answer that breaks off half way is none, like on the Maintenance page
            heard(entry, !whole);
        }
        // the session is gone: core.js takes the page back to the sign in, and the board stops asking
        if (response.status === 401) { signedOut = true; throw new Error('signed out'); }
        if (!source.anyStatus && (!response.ok || !data.success)) throw new Error(data.error || 'HTTP ' + response.status);
        const value = source.pick(data);
        if (value === undefined || value === null) throw new Error('the answer holds no data');
        return value;
    }

    // Loads the named entries that are not loaded yet, or all of them again with again = true. The board is told as
    // each one arrives. While an entry loads again, the widgets keep showing the numbers they have. A quiet load (the
    // refresh every 30 seconds) keeps the last numbers when it fails, and tells the board only about numbers that
    // changed, and once on a new day, because some widgets write words like "today" or "tomorrow". Resolves to false when one of the loads failed.
    function load(names, again, quiet) {
        const jobs = [];
        new Set(names).forEach((name) => {
            if (!SOURCES[name]) return;
            const entry = held[name] || (held[name] = { status: 'loading', value: null, pending: null, at: 0, good: 0, failed: false, silent: false });
            if (!entry.pending && (again || entry.status !== 'ok')) {
                const wasSilent = entry.silent;
                entry.pending = request(name).then((value) => {
                    const same = quiet && entry.status === 'ok' && !entry.failed && sgtDay(entry.good) === sgtDay(Date.now()) && JSON.stringify(value) === JSON.stringify(entry.value);
                    entry.status = 'ok';
                    entry.value = value;
                    entry.failed = false;
                    entry.good = Date.now();
                    return !same;
                }, (error) => {
                    (quiet ? console.debug : console.error)('Dashboard: could not load ' + name + ':', error);
                    const first = !entry.failed || entry.silent !== wasSilent;
                    entry.failed = true;
                    // a quiet load keeps the last numbers, which then say from when they are, or the sentence that they could not be loaded
                    if (quiet && entry.status !== 'loading') return first && entry.status === 'ok';
                    entry.status = 'error';
                    entry.value = null;
                    return true;
                }).then((tell) => {
                    entry.pending = null;
                    entry.at = Date.now();
                    if (tell) changed(name, quiet);
                    return !entry.failed;
                });
            }
            if (entry.pending) jobs.push(entry.pending);
        });
        return Promise.all(jobs).then((done) => done.every(Boolean));
    }

    const got = (name) => held[name] || { status: 'loading', value: null };
    // '' when every named entry is loaded, else 'loading' or 'error'
    function waiting(...names) {
        const all = names.map(got);
        return all.some((e) => e.status === 'error') ? 'error' : all.some((e) => e.status !== 'ok') ? 'loading' : '';
    }
    // The newest numbers could not be read: the time of the oldest ones still shown, or '' when every entry is new
    const oldSince = (names) => names.map((name) => held[name]).filter((e) => e && e.status === 'ok' && e.failed && e.good).map((e) => e.good).sort((a, b) => a - b)[0] || 0;
    // the server gave no answer: what it said before is not how things are now
    const silent = (name) => got(name).status !== 'loading' && got(name).silent === true;
    const say = (text, kind) => '<p class="wg-state' + (kind ? ' is-' + kind : '') + '">' + esc(text) + '</p>';
    // the sentence a widget shows while its numbers load, or when they could not be read
    const instead = (state, what) => (state === 'error' ? say(what + ' could not be loaded. Press Refresh to try again.', 'error') : say('Loading...'));

    // ---------- small drawings ----------
    function curve(pts) {
        let d = 'M' + f1(pts[0][0]) + ' ' + f1(pts[0][1]);
        const lim = (y) => Math.max(0, Math.min(100, y));
        for (let i = 0; i < pts.length - 1; i++) {
            const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
            d += ' C' + f1(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f1(lim(p1[1] + (p2[1] - p0[1]) / 6)) + ' ' + f1(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f1(lim(p2[1] - (p3[1] - p1[1]) / 6)) + ' ' + f1(p2[0]) + ' ' + f1(p2[1]);
        }
        return d;
    }
    // the points of a row of numbers inside a 100 by 100 box, the highest value (top) near the upper edge
    const points = (vals, top) => vals.map((v, i) => [(i / (vals.length - 1)) * 100, 98 - (v / top) * 90]);
    // a year is 365 points: joined with straight lines, a curve through that many would only smear them
    const pathOf = (pts) => (pts.length > 45 ? 'M' + pts.map((p) => f1(p[0]) + ' ' + f1(p[1])).join(' L') : curve(pts));
    const svg = (inner, cls) => '<svg' + (cls ? ' class="' + cls + '"' : '') + ' viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' + inner + '</svg>';

    // The words of each point of a chart ("12 feedback|Fri, Dec 4"): the board shows the ones of the point nearest the
    // pointer (dashboardBoard.js). vals and top place the ring on that point; without them only the guide line shows.
    const tipsOf = (tips, vals, top) => ' data-tips="' + esc(JSON.stringify(tips)) + '"' + (vals ? ' data-vals="' + vals.join(',') + '" data-top="' + top + '"' : '');
    const guide = (dot) => '<i class="wg-guide"></i>' + (dot ? '<b class="wg-hit"></b>' : '');
    // A line over its soft area with a dot on the last point (2 or more numbers). last: the last number is written
    // beside the dot. tips: the words of each point.
    function line(vals, top, last, tips) {
        const high = top || Math.max(1, Math.max.apply(null, vals)), pts = points(vals, high), d = pathOf(pts), end = pts[pts.length - 1];
        return '<div class="wg-chart"' + (tips ? tipsOf(tips, vals, high) : '') + '>' + svg('<path class="wg-area" d="' + d + ' L100 100 L0 100 Z"/>', 'wg-area-svg') +
            svg('<path class="wg-stroke" d="' + d + '" vector-effect="non-scaling-stroke"/>') +
            '<b class="wg-end" style="left:' + f1(end[0]) + '%;top:' + f1(end[1]) + '%"></b>' +
            (last ? '<span class="wg-last" style="top:' + f1(end[1]) + '%">' + num(vals[vals.length - 1]) + '</span>' : '') + (tips ? guide(true) : '') + '</div>';
    }
    // a round number at or above the highest value, for the top line of a chart
    const niceTop = (raw) => [2, 4, 10, 20, 40, 60, 80, 100, 160, 200, 300, 400, 600, 800, 1000].find((step) => step >= raw) || Math.ceil(raw / 500) * 500;
    const gridLines = (top) => '<i class="wg-grid" style="top:8%"><span>' + num(top) + '</span></i><i class="wg-grid" style="top:53%"><span>' + num(top / 2) + '</span></i><i class="wg-grid" style="top:98%"></i>';

    const tipAttr = (text) => (text ? ' data-tip="' + esc(text) + '"' : '');
    // rows: [label, first number, second number or undefined, the words of its tip]. labels: the label under each bar.
    // nums: the number on each bar.
    function bars(rows, labels, nums) {
        const top = Math.max(1, Math.max.apply(null, rows.map((r) => Math.max(r[1], r[2] || 0)))) * (nums ? 1.14 : 1);
        const bar = (v, wait) => '<i style="height:' + f1((v / top) * 100) + '%;animation-delay:' + wait + 'ms">' + (nums ? '<u>' + num(v) + '</u>' : '') + '</i>';
        return '<div class="wg-bars">' + rows.map((r, i) => '<div' + tipAttr(r[3]) + '><div class="wg-pair">' + bar(r[1], i * 40) + (r[2] === undefined ? '' : bar(r[2], i * 40 + 30)) + '</div>' +
            (labels ? '<span>' + esc(r[0]) + '</span>' : '') + '</div>').join('') + '</div>';
    }
    // a ring filled to a share (0 to 100), with text in the middle. tips: the words of the filled part and of the rest.
    function ring(share, mid, tips) {
        const around = 2 * Math.PI * 43, [full, rest] = tips || [];
        return '<div class="wg-rings"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="wg-ring-bg" cx="50" cy="50" r="43" stroke-width="9"' + tipAttr(rest) + '/>' +
            (share > 0 ? '<circle class="wg-ring-fg" cx="50" cy="50" r="43" stroke-width="9" stroke-dasharray="' + f1(around) + '" stroke-dashoffset="' + f1(around * (1 - share / 100)) + '" transform="rotate(-90 50 50)"' + tipAttr(full) + '/>' : '') +
            '</svg><div class="wg-rings-mid">' + mid + '</div></div>';
    }
    // rows: [label, colour name, value, the words of its tip]; plain: no dot, the value takes the colour
    const legend = (rows, plain) => '<div class="wg-legend' + (plain ? ' is-plain' : '') + '">' + rows.map((r) => '<div class="is-' + r[1] + '"' + tipAttr(r[3]) + '><i></i><span>' + esc(r[0]) + '</span><b>' + esc(r[2]) + '</b></div>').join('') + '</div>';
    // how many percent of all, by the rule of the Reliability card (maintenanceReliability.js): a share that is not whole never says 100% or 0%
    const share = (n, all) => maintenanceReliability.pct(all ? Math.min(100, (n / all) * 100) : 0);
    // unit: a small word after the number, like "days"
    const value = (v, unit) => '<div class="wg-value">' + num(v) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div>';
    // a word in the place of the number; a long one is drawn smaller so it fits a small widget
    const word = (text) => '<div class="wg-value ' + (String(text).length > 7 ? 'is-text' : 'is-word') + '">' + esc(text) + '</div>';
    // A number with a note: the drawing goes under them on a small widget and beside them on a medium one. more: a
    // line under the note on a medium widget. low: the widget has no room for three texts, so that line goes under the drawing.
    function stat(size, head, note, drawing, more, low) {
        const lead = head + '<div class="wg-note">' + note + '</div>';
        if (size === 'S') return lead + (drawing ? '<div class="wg-fill">' + drawing + '</div>' : '');
        const last = more ? '<div class="wg-note">' + more + '</div>' : '';
        return '<div class="wg-row"><div class="wg-col is-lead">' + lead + (low ? '' : last) + '</div><div class="wg-col"><div class="wg-fill is-first">' + (drawing || '') + '</div>' + (low ? last : '') + '</div></div>';
    }
    // One row of a list: a dot (none without a tone), a title over one or two lines, and a few words on the right. A
    // text that is cut short shows whole when the pointer rests on it. tag: a small label before the second line.
    // incident: the id of an incident, for a button that opens it.
    const item = (tone, title, sub, side, more, tag, incident) => '<div class="wg-item">' + (tone ? '<i class="is-' + tone + '" aria-hidden="true"></i>' : '') + '<div><strong title="' + esc(title) + '">' + esc(title) + '</strong><span title="' + esc(sub) + '">' + (tag || '') + esc(sub) + '</span>' +
        (more ? '<span class="wg-item-more" title="' + esc(more) + '">' + esc(more) + '</span>' : '') + '</div>' + (side ? '<em>' + esc(side) + '</em>' : '') +
        (incident ? '<button type="button" class="ui-link" data-open-incident="' + esc(incident) + '" aria-label="Open ' + esc(title) + '">Open</button>' : '') + '</div>';
    const rowsThatFit = (box, rowHeight, used) => Math.max(1, Math.floor((box.h - CHROME - (used || 0)) / rowHeight));
    // How wide a text is drawn. Letters differ too much in width to count them. font: its weight and size (.wg-item in admin.css)
    let pen = null;
    function textWidth(text, font) {
        if (!pen) pen = document.createElement('canvas').getContext('2d');
        if (!pen) return text.length * 7.2; // a browser can refuse the canvas: too wide is better than cut
        pen.font = font + ' ' + getComputedStyle(document.body).fontFamily;
        return pen.measureText(text).width;
    }
    // the first of these notes that fits whole into this width and height. A name longer than the whole line never fits
    function noteThatFits(notes, width, height) {
        const font = '400 12.5px', space = textWidth(' ', font);
        return notes.find((note) => {
            const wide = note.split(' ').map((part) => textWidth(part, font));
            let lines = 1, used = 0;
            wide.forEach((w) => { if (used && used + space + w > width) { lines += 1; used = w; } else used += (used ? space : 0) + w; });
            return lines * 17 <= height && Math.max(...wide) <= width;
        });
    }
    // A number and the first of these notes that stands whole under it, in two lines at most, so that the line of the days keeps its room.
    // Down to 2 px above the edge of the card: in the narrowest one two lines only have room under a smaller number. A bold part of a
    // note takes up to 3 px more
    function numberAndNote(it, box, n, notes) {
        const wide = (box.w - 34) * (it.size === 'S' ? 1 : 0.42) - 3, fits = (number) => noteThatFits(notes, wide, Math.min(34, box.h - 57 - number));
        const under = fits(41), note = under || fits(31);
        return [under || !note ? value(n) : '<div class="wg-value is-word">' + num(n) + '</div>', note];
    }
    // The rows of Needs you. In a large card (roomy) a title may take two lines, which makes only its own row higher. The count in the
    // title says how many need somebody, so a line says how many of them have no row. A lower card says it when that costs no row
    function needsRows(box, rows, roomy) {
        // what the edges, the dot and the word on the right leave for the title
        const free = (r) => box.w - 52 - (r.button ? 10 + textWidth(r.button, '600 13px') : r.side ? 10 + textWidth(r.side, '650 12px') : 0);
        const high = rows.map((r) => (roomy && textWidth(r.title, '600 13px') > free(r) ? 66 : 49)), room = box.h - CHROME + 3; // the last row has no gap, the first no line above it
        const fit = (space) => { let n = 0; while (n < rows.length && (space -= high[n]) >= 0) n++; return n; };
        const most = Math.max(1, fit(room)), beside = fit(room - 24), waiting = (from) => rows.slice(from).filter((r) => !r.calm).length;
        const told = waiting(most) > 0 && (roomy || beside === most), shown = told ? beside : most, rest = told ? waiting(shown) : 0;
        return rows.slice(0, shown).map((r) => r.html).join('') + (rest ? '<div class="wg-note">' + rest + ' more ' + (rest === 1 ? 'needs' : 'need') + ' you, not shown here</div>' : '');
    }

    // ---------- reading the answers ----------
    const trendValues = (data) => (data.feedbackData || []).map(count);
    // The server labels a day "Fri\nDec 4". A week shows the weekdays, a month five dates, a year seven months.
    function trendLabels(labels, range) {
        const parts = labels.map((label) => String(label).split('\n'));
        if (range === 'week') return parts.map((p) => p[0]);
        const date = (p) => (range === 'year' ? String(p[1] || p[0]).split(' ')[0] : p[1] || p[0]);
        const picks = range === 'month' ? 5 : 7, n = parts.length;
        if (n <= picks) return parts.map(date);
        return Array.from({ length: picks }, (_, i) => date(parts[Math.round((i * (n - 1)) / (picks - 1))]));
    }
    // "Fri\nDec 4" as "Fri, Dec 4", for a tip
    const dayLabel = (label) => String(label || '').replace(/\n/g, ', ');
    const many = (n, one, more) => num(n) + ' ' + (count(n) === 1 ? one : more);
    // the tip of each day of a feedback trend
    const trendTips = (data) => trendValues(data).map((v, i) => num(v) + ' feedback|' + dayLabel((data.labels || [])[i]));
    // a chart in words, for somebody who hears the page: a week says every day, a longer time its sum, its highest and its newest day
    function trendWords(data) {
        const vals = trendValues(data), at = (i) => dayLabel((data.labels || [])[i]);
        if (vals.length <= 7) return 'Feedback per day: ' + vals.map((v, i) => at(i) + ': ' + num(v)).join('; ');
        const sum = vals.reduce((a, b) => a + b, 0), high = Math.max.apply(null, vals), days = vals.filter((v) => v === high).length;
        return 'Feedback per day, last ' + vals.length + ' days: ' + num(sum) + ' in total' + (high ? ', the highest ' + num(high) + (days === 1 ? ' on ' + at(vals.indexOf(high)) : ' on ' + days + ' days') : '') + ', the newest day ' + num(vals[vals.length - 1]);
    }
    const dayRows = (data) => (data.labels || []).map((label, i) => ({ day: String(label).split('\n')[0], date: dayLabel(label), leaves: count((data.leafData || [])[i]), pledges: count((data.pledgeData || [])[i]) }));
    const bothTip = (r) => many(r.leaves, 'leaf', 'leaves') + ', ' + many(r.pledges, 'pledge', 'pledges') + '|' + r.date;
    const RANGES = [['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
    // a medium Feedback trends widget has no period buttons and shows the week
    const rangeOf = (it) => (it.size !== 'M' && RANGES.some((r) => r[0] === it.range) ? it.range : 'week');
    const shortDate = (when) => {
        const date = when ? new Date(when) : null;
        return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date';
    };
    const severity = (alert) => String(alert.severity || 'low').toLowerCase();
    const DOT = { high: 'red', medium: 'amber', low: 'green' };
    const LEVEL = { high: 'High', medium: 'Medium', low: 'Low' };
    const allAlerts = () => (Array.isArray(got('alerts').value) ? got('alerts').value.filter(Boolean) : []);
    // The open incidents for the Needs you card, the worst first. One that somebody handles, or that the newest check did not find
    // any more, is told but needs nobody now. A test incident is left out
    function needsIncidents() {
        const order = { critical: 0, warn: 1 }, list = (Array.isArray(got('incidents').value) ? got('incidents').value : []).filter((i) => i && !i.test && i.status !== 'resolved');
        const over = (i) => (typeof incidentIsOver === 'function' ? incidentIsOver(i) : i.look === 'gone'), calm = (i) => i.status === 'acknowledged' || over(i);
        return list.map((i) => ({ id: i.id, calm: calm(i), rank: order[i.severity] ?? 2, tone: calm(i) ? 'soft' : INCIDENT_DOT[i.severity] || 'soft', title: plainText(i.title) || 'Incident',
            sub: over(i) ? 'Not found any more by the newest check' : i.status === 'acknowledged' ? 'Being handled' + (i.acknowledged_by ? ' by ' + i.acknowledged_by : '') : 'Open incident, opened ' + ago(i.opened_at) }))
            .sort((a, b) => a.calm - b.calm || a.rank - b.rank);
    }
    // the alerts that need staff, the most urgent first. all: also the calm ones, which are told but ask for nobody now
    function needsList(all) {
        const order = { high: 0, medium: 1 };
        return allAlerts().filter((a) => a.id !== 'monitoring-normal' && (a.calm ? all : severity(a) !== 'low')).sort((a, b) => (order[severity(a)] ?? 2) - (order[severity(b)] ?? 2));
    }
    // how many incidents and alerts need staff, or null while neither is known
    const needsCount = () => ([got('alerts'), got('incidents')].some((e) => e.status === 'ok') ? needsIncidents().filter((i) => !i.calm).length + needsList().length : null);
    // The answer under the title of the Dashboard, on every board: the worst thing that needs staff, or that there is none. Both
    // lists have to be read before it says none, and numbers from an earlier look say from when they are
    function answer() {
        const [inc, al] = [got('incidents').status, got('alerts').status];
        if (inc === 'loading' || al === 'loading') return { tone: 'calm', text: 'Checking what needs you', sub: 'Reading the open incidents and alerts.' };
        const unread = inc !== 'error' ? (al === 'error' ? 'The alerts could not be read.' : '') : al === 'error' ? 'The incidents and the alerts could not be read.' : 'The incidents could not be read.';
        const since = oldSince(['incidents', 'alerts']), old = since ? ' These are from ' + clock(since) + ', newer ones could not be read.' : '';
        const incidents = needsIncidents().filter((i) => !i.calm), alerts = needsList(), p = signOff, bad = !!p && ['warn', 'fault', 'fixing'].includes(p.s);
        // real sign offs that are not saved come before any incident, like in the headline of Maintenance
        const first = bad && (p.unsaved || !incidents.length);
        const more = incidents.length + alerts.length - (first ? 0 : 1);
        const also = (more > 0 ? ' ' + more + ' more ' + (more === 1 ? 'thing needs' : 'things need') + ' you.' : '') + (unread ? ' ' + unread : '') + old;
        const real = p && p.real ? p.real + ' ' : ''; // the newest sign offs of visitors, when the sentence does not say it: not saved, or not known
        const can = (p && (p.s !== 'off' || p.grey) ? (p.checks || p.text) + ' ' : '') + real; // whether visitors can sign off, when the checks know it
        if (incidents.length && !first) return { tone: incidents[0].rank ? 'warn' : 'fault', text: incidents[0].title, sub: (real ? can.trim() : can + incidents[0].sub + '.') + also, id: incidents[0].id };
        if (first) return { tone: p.s === 'fault' ? 'fault' : 'warn', text: p.text, sub: ([p.sub, p.real].filter(Boolean).join(' ') + also).trim(), id: '' };
        if (alerts.length) return { tone: 'warn', text: alerts[0].title || 'Alert', sub: [alerts[0].message, p && p.real].filter(Boolean).join(' ') + also, ...(alerts[0].open ? { id: alerts[0].open } : {}) };
        if (unread) return { tone: 'warn', text: unread, sub: can + 'Press Refresh to try again.' };
        // a calm alert needs nobody now, but it stands in the lists below, so it is named here and the line never says "no alert"
        const calm = needsList(true).filter((a) => a.calm).map((a) => ' ' + (a.brief || a.title || 'Alert') + '.').join('');
        const none = (calm ? 'No open incident.' + calm : 'No open incident and no alert.') + (old || (!needsIncidents().length ? '' : (calm ? ' The incidents that are still listed are' : ' What is still listed is') + ' being handled or ' + (calm ? 'were' : 'was') + ' not found any more.'));
        if (!p) return { tone: 'calm', text: none, sub: 'Reading the last sign off check.' };
        // not known is never green, and Maintenance says what to do about it
        if (p.s === 'off') return { tone: 'calm', text: p.text, sub: (p.came ? p.came + ' ' + p.checks + ' ' : real) + (p.grey ? '' : p.sub.replace(' Press Check now to check again.', '') + ' ') + none, id: '' };
        return { tone: old || p.s !== 'ok' ? 'calm' : 'ok', text: p.text, sub: real + none, ...(real ? { id: '' } : {}) };
    }
    // what earns each stamp of the Journey Passport
    const STAMP_HINTS = {
        firstFeedback: 'sent feedback', firstPledge: 'made a pledge', photoKeepsake: 'took a photo or got the keepsake email',
        likedPledge: 'got a like on a pledge', repeatVisitor: 'came back again', topicExplorer: 'pledged on 2 or more topics'
    };
    const ACTIONS = [['message', 'View Feedback', 'feedback-data'], ['tree', 'Tree Leaves', 'digital-tree'], ['clipboard', 'Pledgeboard', 'pledgeboard'],
        ['download', 'Data Export', 'data-export'], ['help', 'Questions', 'questions'], ['users', 'Users', 'users'],
        ['check', 'System Health', 'health'], ['activity', 'Incidents', 'incidents'], ['cpu', 'Hardware', 'hardware']];
    // the board tells which pages this admin may open, so Quick actions shows no button that would do nothing
    let mayOpen = () => true;
    let dailyKind = 'bar'; // Bar or Line on the large Daily leaves and pledges widget; like before, it is not saved

    // leaves and pledges of each day as two lines, with the numbers of each day under its name
    function twoLines(rows) {
        const top = niceTop(Math.max.apply(null, rows.map((r) => Math.max(r.leaves, r.pledges))));
        const one = (key, second) => {
            const pts = points(rows.map((r) => r[key]), top);
            return svg('<path class="wg-stroke' + second + '" d="' + curve(pts) + '" vector-effect="non-scaling-stroke"/>') +
                pts.map((p) => '<b class="wg-point' + second + '" style="left:' + f1(p[0]) + '%;top:' + f1(p[1]) + '%"></b>').join('');
        };
        return '<div class="wg-plot">' + gridLines(top) + '<div class="wg-chart" role="img" aria-label="Leaves and pledges per day: ' + esc(rows.map((r) => r.date + ': ' + bothTip(r).split('|')[0]).join('; ')) + '"' + tipsOf(rows.map(bothTip)) + '>' + one('pledges', ' is-second') + one('leaves', '') + guide(false) + '</div></div>' +
            '<div class="wg-xs is-days">' + rows.map((r) => '<span>' + esc(r.day) + '<b>' + num(r.leaves) + '</b><b class="is-second">' + num(r.pledges) + '</b></span>').join('') + '</div>';
    }
    // Leaves and Pledges: the total of the last 6 days over one bar per day
    function daysTotal(it, totalKey, rowKey) {
        const state = waiting('days');
        if (state) return instead(state, 'The leaves and pledges');
        const data = got('days').value, one = rowKey === 'leaves' ? 'leaf' : 'pledge';
        return stat(it.size, value(data[totalKey]), 'last 6 days', bars(dayRows(data).map((r) => [r.day, r[rowKey], undefined, many(r[rowKey], one, rowKey) + '|' + r.date])));
    }

    // ---------- Monitoring and Data ----------
    // the parts of the Hardware page in its order: key, name, the words in a tip. Their colours are the Hardware
    // page's own classes (admin.css .hw-key-* and .hw-c-*)
    const HW_PARTS = [['cpu', 'CPU', 'CPU, the processor'], ['memory', 'Memory', 'Memory'], ['gpu', 'GPU', 'GPU, the graphics chip'], ['disk', 'Disk', 'Disk']];
    const HW_WORDS = { ok: 'Normal', warn: 'High', down: 'Critical', none: 'No reading' };
    // the sign of a tile that has no room for its word: an empty triangle for High, a full one for Critical, so the two differ in grey too
    const hwSign = (level) => (level !== 'warn' && level !== 'down' ? '' : '<svg class="wg-hw-sign is-' + level + '" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.3 13 12.6H1Z"/><path d="M7 5.2v3.4M7 10.6v.1"/></svg>');
    const percent = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null);
    const gb = (mb) => (count(mb) / 1024).toFixed(1);
    // each part's reading (null: no reading), its level by the alert lines of the Hardware page, and the line under it
    function hwParts(live) {
        const lines = got('hwLines').status === 'ok' && got('hwLines').value ? got('hwLines').value : {};
        const gpu = live.gpu && percent(live.gpu.percent) !== null ? live.gpu : null;
        const now = { cpu: percent(live.cpu), memory: live.memory ? percent(live.memory.percent) : null, gpu: gpu ? percent(gpu.percent) : null, disk: live.disk ? percent(live.disk.percent) : null };
        const notes = {
            memory: live.memory ? gb(live.memory.usedMb) + ' of ' + gb(live.memory.totalMb) + ' GB in use' : '',
            gpu: !gpu ? 'No GPU reading on this PC' : gpu.memoryUsedMb ? gb(gpu.memoryUsedMb) + ' GB' + (gpu.memoryTotalMb ? ' of ' + gb(gpu.memoryTotalMb) + ' GB' : '') + ' memory in use' : '',
            disk: live.disk ? live.disk.usedGb + ' of ' + live.disk.totalGb + ' GB used on the project drive' : ''
        };
        // the same in the few words that fit on a tile; the whole sentence stands in its tip
        const brief = {
            memory: live.memory ? gb(live.memory.usedMb) + ' of ' + gb(live.memory.totalMb) + ' GB' : '',
            gpu: gpu && gpu.memoryUsedMb ? gb(gpu.memoryUsedMb) + ' GB memory' : '',
            disk: live.disk ? live.disk.usedGb + ' of ' + live.disk.totalGb + ' GB' : ''
        };
        return HW_PARTS.map(([key, name, tip]) => {
            const v = now[key], line = lines[key] || { warn: 85, critical: 95 };
            return { key, name, tip, v, note: notes[key] || '', brief: brief[key] || '', level: v === null ? 'none' : v >= line.critical ? 'down' : v >= line.warn ? 'warn' : 'ok' };
        });
    }
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' });
    // "5 min ago" in the words of the incidents list
    const ago = (iso) => (typeof incidentAgoText === 'function' ? incidentAgoText(iso, Date.now()) : shortDate(iso));
    const plainText = (text) => (typeof incidentText === 'function' ? incidentText(text) : String(text || ''));
    const INCIDENT_DOT = { critical: 'red', warn: 'amber' };
    const INCIDENT_WORD = { critical: 'Fault', warn: 'Needs a look', info: 'Info' };
    const incidentTag = (incident) => (incident.test ? '<b class="inc-tag-test">Test</b>' : '');
    const HEALTH_WORDS = { o: 'Healthy', w: 'Needs a look', d: 'Down', u: 'Unknown', '-': 'Not checked' };
    const HEALTH_RANK = { '-': 0, u: 1, o: 2, w: 3, d: 4 };
    const worse = (a, b) => ((HEALTH_RANK[b] || 0) > (HEALTH_RANK[a] || 0) ? b : a);
    // The checks this admin shows on the System Health page (the ones they removed there are left out here too), each
    // with a letter per half hour of the last 24 hours, oldest first
    function healthChecks(history) {
        const layout = got('healthLayout').status === 'ok' ? got('healthLayout').value : {};
        const hidden = Array.isArray(layout.hidden) ? layout.hidden : [];
        const options = Array.isArray(layout.options) ? layout.options.filter((o) => o && o.key) : [];
        const labels = {};
        options.forEach((o) => { labels[o.key] = o.label || o.key; });
        return Object.keys(history.checks || {}).filter((key) => !hidden.includes(key) && (!options.length || labels[key]))
            .map((key) => ({ key, label: labels[key] || key, blocks: String(history.checks[key] || '') }));
    }
    // n blocks over the last 24 hours, each with the worst result of any check in it and the words of its tip
    function healthBlocks(history, checks, n) {
        const slots = count(history.slots) || 48, slotMs = count(history.slotMs) || 1800000, from = count(history.from), k = Math.max(1, Math.round(slots / n));
        const blocks = [];
        for (let s = 0; s < slots; s += k) {
            const end = Math.min(slots, s + k), names = { d: [], w: [], u: [] };
            let worst = '-';
            checks.forEach((c) => {
                let mine = '-';
                for (let j = s; j < end; j++) mine = worse(mine, c.blocks.charAt(j) || '-');
                worst = worse(worst, mine);
                if (names[mine]) names[mine].push(c.label);
            });
            const head = names[worst] ? HEALTH_WORDS[worst] + ': ' + names[worst].join(', ') : HEALTH_WORDS[worst] + (worst === 'o' && names.u.length ? ', unknown: ' + names.u.join(', ') : '');
            blocks.push({ tone: worst === '-' ? 'n' : worst, tip: head + '|' + (names[worst] ? 'the worst result from ' : '') + clock(from + s * slotMs) + ' to ' + clock(from + end * slotMs) });
        }
        return blocks;
    }
    // the strip in words: how many blocks of each kind, then the newest times at which a check was down or needed a look, in the
    // words of System Health (health.js) and from early to late like there. Checks with the same times stand together
    function healthWords(blocks, n, history, checks) {
        const kinds = ['o', 'w', 'd', 'u', 'n'].map((tone) => [blocks.filter((b) => b.tone === tone).length, HEALTH_WORDS[tone === 'n' ? '-' : tone].toLowerCase()]).filter((kind) => kind[0]);
        const times = new Map(), now = Date.now();
        checks.forEach((c) => ((history.stretches || {})[c.key] || { list: [] }).list.forEach((one) => {
            if (one.state === 'u' || typeof healthStretchWords !== 'function') return;
            const when = healthStretchWords(one, now, one.still), key = one.state + when;
            if (times.has(key)) times.get(key).names.push(c.label); else times.set(key, { state: one.state, names: [c.label], when, to: one.to });
        }));
        const newest = [...times.values()].sort((a, b) => b.to - a.to);
        return 'Health checks over the last 24 hours, the worst result of each ' + (n > 24 ? 'half hour' : 'hour') + ': ' + kinds.map((kind) => kind[0] + ' ' + (kind[0] > 1 ? kind[1].replace('needs', 'need') : kind[1])).join(', ') +
            newest.slice(0, 4).reverse().map((t) => '. ' + HEALTH_WORDS[t.state] + ' ' + t.when + ': ' + t.names.join(', ')).join('') + (newest.length > 4 ? '. More on the System Health page' : '');
    }
    function bytes(n) {
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let v = count(n), i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
        return (i === 0 || v >= 10 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
    }
    // an audit event's time: the time for today, else the date (Singapore time, like the Audit Logs page)
    function auditWhen(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        const day = (d) => d.toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore' });
        return day(date) === day(new Date()) ? date.toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' })
            : date.toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short' });
    }
    const capital = (text) => String(text).charAt(0).toUpperCase() + String(text).slice(1);

    // ---------- the widgets ----------
    // page: the admin page a click on the widget opens ('' when it belongs to the Dashboard itself).
    // needs: the entries of SOURCES it shows. end: what stands at the right of its title. render: its body.
    const TYPES = {
        today: {
            icon: 'message', tone: 'blue', page: 'feedback-data', needs: () => ['stats', 'trends:week'],
            render: (it, box) => {
                const state = waiting('stats');
                if (state) return instead(state, 'The feedback numbers');
                const stats = got('stats').value, today = count(stats.feedbackToday);
                // The line is the last 7 days, which end with today. Without those daily numbers the widget shows no line
                const weekData = got('trends:week').status === 'ok' ? got('trends:week').value : null, week = weekData ? trendValues(weekData) : [];
                // The day is not over, so the note compares it with yesterday up to the same time of day. When the server could not
                // count that, or yesterday had no feedback at all, nothing is compared
                const byNow = stats.feedbackYesterdayByNow, more = today - byNow;
                const notes = !today && stats.kioskNotOpenedYet === true ? ['the kiosk has not opened yet today', 'not opened yet today']
                    : !Number.isInteger(byNow) ? [] : stats.feedbackYesterday === 0 ? ['feedback, none yesterday']
                    : [(more > 0 ? '▲ ' + num(more) + ' more than' : more < 0 ? '▼ ' + num(-more) + ' fewer than' : 'the same as') + ' by this time yesterday', num(byNow) + ' by now yesterday'];
                const [head, fitting] = numberAndNote(it, box, today, notes);
                const note = (fitting || 'feedback').replace(/^([▲▼]) [\d,]+/, (n, way) => '<b class="wg-' + (way === '▲' ? 'up' : 'down') + '">' + n + '</b>');
                return stat(it.size, head, note, week.length >= 2 ? line(week, 0, false, trendTips(weekData)) : '');
            }
        },
        month: {
            icon: 'calendar', tone: 'blue', page: 'feedback-data', needs: () => ['stats', 'trends:month'],
            render: (it, box) => {
                const state = waiting('stats');
                if (state) return instead(state, 'The feedback numbers');
                const stats = got('stats').value, now = sgtNow(), said = 'feedback in ' + MONTHS[now.getUTCMonth()];
                // the last 30 days end with today: the days of this month are the last ones of them
                const monthData = got('trends:month').status === 'ok' ? got('trends:month').value : null;
                const days = monthData ? trendValues(monthData).slice(-now.getUTCDate()) : [];
                const [head, note] = numberAndNote(it, box, stats.feedbackThisMonth ?? stats.feedbackSubmissions, [said]);
                return stat(it.size, head, note || said, days.length >= 2 ? line(days, 0, false, trendTips(monthData).slice(-days.length)) : '');
            }
        },
        trends: {
            icon: 'trend', tone: 'blue', page: 'feedback-data', needs: (it) => ['trends:' + rangeOf(it)],
            end: (it) => (it.size === 'M' ? '' : '<span class="wg-seg" role="group" aria-label="Period">' + RANGES.map((r) => '<button type="button" data-range="' + r[0] + '" aria-pressed="' + (rangeOf(it) === r[0]) + '"' +
                (rangeOf(it) === r[0] ? ' class="is-on"' : '') + '>' + r[1] + '</button>').join('') + '</span>'),
            render: (it) => {
                const range = rangeOf(it), state = waiting('trends:' + range);
                if (state) return instead(state, 'The feedback trend');
                const data = got('trends:' + range).value, vals = trendValues(data);
                if (vals.length < 2) return say('No feedback to show yet.');
                return '<div class="wg-plot" role="img" aria-label="' + esc(trendWords(data)) + '">' + gridLines(niceTop(Math.max.apply(null, vals))) + line(vals, niceTop(Math.max.apply(null, vals)), true, trendTips(data)) +
                    (vals.some((v) => v > 0) ? '' : '<p class="wg-state is-over">No feedback in this period.</p>') + '</div>' +
                    '<div class="wg-xs">' + trendLabels(data.labels || [], range).map((label) => '<span>' + esc(label) + '</span>').join('') + '</div>';
            }
        },
        breakdown: {
            icon: 'pie', tone: 'blue', page: 'feedback-data', needs: () => ['feedback'],
            render: (it) => {
                const state = waiting('feedback');
                if (state) return instead(state, 'The feedback breakdown');
                const stats = got('feedback').value, withEmail = count(stats.withEmail), without = count(stats.withoutEmail), total = withEmail + without;
                // retention.js empties the email of a temporary sign off after its days, so "without" is not only who left none
                const tips = [num(withEmail) + ' with email, ' + share(withEmail, total) + '|Feedback whose email address is still kept', num(without) + ' without email, ' + share(without, total) + '|No email address was left, or it was deleted at the end of its keep time'];
                const drawing = ring(total ? (withEmail / total) * 100 : 0, '<strong>' + num(total) + '</strong><span>submissions</span>', tips);
                if (it.size === 'S') return '<div class="wg-row is-centre">' + drawing + '</div>';
                return '<div class="wg-row">' + drawing + legend([['With email', 'tone', num(withEmail), tips[0]], ['Without email', 'well', num(without), tips[1]]]) + '</div>';
            }
        },
        visitors: {
            icon: 'users', tone: 'blue', page: 'feedback-data', needs: (it) => (it.size === 'S' ? ['passport'] : ['passport', 'feedback']),
            render: (it) => {
                const state = it.size === 'S' ? waiting('passport') : waiting('passport', 'feedback');
                if (state) return instead(state, 'The visitor numbers');
                const holders = (got('passport').value.summary || {}).passportHolders;
                if (it.size === 'S') return stat('S', value(holders), 'who left feedback');
                const stats = got('feedback').value;
                // the first number counts people, the others sign offs: somebody who came twice is one visitor with two sign offs
                return '<div class="wg-stats">' + [[holders, 'Visitors with feedback'], [stats.withEmail, 'Sign offs with an email'], [stats.withPhoto, 'Sign offs with a photo'], [stats.longterm, 'Sign offs kept long term']]
                    .map((s) => '<div><strong>' + num(s[0]) + '</strong><span>' + s[1] + '</span></div>').join('') + '</div>';
            }
        },
        passport: {
            icon: 'stamp', tone: 'blue', page: '', needs: () => ['passport'],
            end: () => {
                const summary = got('passport').status === 'ok' ? got('passport').value.summary || {} : {};
                return count(summary.passportHolders) ? '<span class="wg-aside">' + esc(Number(summary.averageStamps || 0).toLocaleString()) + ' of ' + (count(summary.maxStamps) || 12) + ' on average</span>' : '';
            },
            render: (it, box) => {
                const state = waiting('passport');
                if (state) return instead(state, 'The Journey Passport');
                const passport = got('passport').value, holders = count((passport.summary || {}).passportHolders);
                if (!holders) return say("No visitor has a stamp yet. The first stamp comes with a visitor's first feedback.");
                // one bar per stamp: how many of the visitors have it
                const bar = (label, hint, n) => '<div' + tipAttr(num(n) + ' of ' + num(holders) + ' visitors, ' + share(n, holders) + '|' + label + (hint ? ': ' + hint : '')) + '><span>' + esc(label) + '</span><u><i style="width:' + f1(Math.min(100, (n / holders) * 100)) + '%"></i></u><b>' + num(n) + '</b></div>';
                const stamps = (passport.stampBreakdown || []).map((s) => bar(s.label || 'Stamp', STAMP_HINTS[s.key] || '', count(s.count)));
                if (it.size === 'M') return '<div class="wg-hbar">' + stamps.slice(0, rowsThatFit(box, 26, -9)).join('') + '</div>';
                const topics = (passport.topicBreakdown || []).map((t) => bar(t.label || 'Topic', String(t.topic || '').replace(/-/g, ' '), count(t.count)));
                // the milestones first, then as many pledge topics as there is room for (the topics with the most visitors come first)
                const room = Math.max(0, Math.floor((box.h - CHROME - stamps.length * 22 - 25) / 22));
                return '<div class="wg-hbar is-tight">' + stamps.join('') + '</div>' + (room && topics.length ? '<h4 class="wg-sub">Pledge topics</h4><div class="wg-hbar is-tight">' + topics.slice(0, room).join('') + '</div>' : '');
            }
        },
        stamps: {
            icon: 'award', tone: 'blue', page: '', needs: () => ['passport'],
            render: (it, box) => {
                const state = waiting('passport');
                if (state) return instead(state, 'The visitors with the most stamps');
                const passport = got('passport').value, max = count((passport.summary || {}).maxStamps) || 12;
                const top = Array.isArray(passport.topPassports) ? passport.topPassports.filter(Boolean) : [];
                if (!top.length) return say('No visitors yet.');
                return '<table class="wg-table"><thead><tr><th scope="col">Visitor</th><th scope="col">Last seen</th><th scope="col">Stamps</th></tr></thead><tbody>' + top.slice(0, rowsThatFit(box, 32, 20)).map((v) => {
                    const names = [...(v.stamps || []), ...(v.topicBadges || [])].map((s) => s && s.label).filter(Boolean).join(', ');
                    const more = (names ? names + '. ' : '') + num(v.feedbackCount) + ' feedback, ' + num(v.pledgeCount) + ' pledges, ' + num(v.likedPledgeCount) + ' likes';
                    return '<tr' + tipAttr(num(v.stampCount) + ' of ' + max + ' stamps|' + more) + '><td>' + esc(v.name || 'Anonymous visitor') + '</td><td>' + esc(shortDate(v.lastSeen)) + '</td><td>' + num(v.stampCount) + ' of ' + max + '</td></tr>';
                }).join('') + '</tbody></table>';
            }
        },
        leaves: { icon: 'leaf', tone: 'green', page: 'digital-tree', needs: () => ['days'], render: (it) => daysTotal(it, 'totalLeaves', 'leaves') },
        pledges: { icon: 'heart', tone: 'green', page: 'pledgeboard', needs: () => ['days'], render: (it) => daysTotal(it, 'totalPledges', 'pledges') },
        daily: {
            icon: 'chart', tone: 'green', page: 'digital-tree', needs: () => ['days'],
            end: (it) => (it.size === 'L' ? '<span class="wg-seg" role="group" aria-label="Chart type">' + [['bar', 'Bar'], ['line', 'Line']].map((k) => '<button type="button" data-kind="' + k[0] + '" aria-pressed="' + (dailyKind === k[0]) + '"' +
                (dailyKind === k[0] ? ' class="is-on"' : '') + '>' + k[1] + '</button>').join('') + '</span>' : '<span class="wg-key"><span><i></i>Leaves</span><span><i></i>Pledges</span></span>'),
            render: (it) => {
                const state = waiting('days');
                if (state) return instead(state, 'The leaves and pledges');
                const rows = dayRows(got('days').value);
                if (!rows.length || !rows.some((r) => r.leaves || r.pledges)) return say('No leaves or pledges in the last 6 days.');
                const pairs = rows.map((r) => [r.day, r.leaves, r.pledges, bothTip(r)]);
                if (it.size !== 'L') return '<div class="wg-fill is-first">' + bars(pairs, true) + '</div>';
                // large: the number of each day on its bar (or under its name with lines), and the colour key under the chart
                const key = '<div class="wg-key is-under"><span><i></i>Leaves</span><span><i></i>Pledges</span></div>';
                if (dailyKind === 'line' && rows.length >= 2) return twoLines(rows) + key;
                return '<div class="wg-fill is-first">' + bars(pairs, true, true) + '</div>' + key;
            }
        },
        kiosk: {
            icon: 'monitor', tone: 'orange', page: 'server-schedule', needs: () => ['kiosk'], tellsSilence: true,
            render: (it, box) => {
                const entry = got('kiosk');
                if (entry.status === 'loading') return say('Checking...');
                // notes: the whole sentence first, then shorter ones for a card that has no room for it
                let word = 'Not known', notes = ['the status could not be read', 'status not read'], dot = 'off', rows = '';
                if (entry.status === 'ok') {
                    // what the kiosk screens show: the kiosk server keeps running in off hours and after Close kiosk,
                    // while the kiosk page shows its closed screen (kiosk: the kiosk pages' own answer)
                    const running = Boolean(entry.value.kiosk_running), kiosk = entry.value.kiosk || { open: running }, open = running && Boolean(kiosk.open);
                    // like on Operating Hours: a day has its date. The time stays on one line
                    const at = kiosk.opensAt ? formatPlannedTime(kiosk.opensAt).replace(/^To/, 'to').replace(/ (?=[ap]m$)/, '\u00a0') : '', cut = at.lastIndexOf(' ');
                    const closed = kiosk.byAdmin ? 'closed by an admin until Start kiosk'
                        : kiosk.opensAt ? 'closed in off hours, opens ' + at
                        : kiosk.closedBy ? 'closed by the Stop policy "' + kiosk.closedBy + '", and no policy opens it again'
                        : 'closed, and no policy opens it again';
                    word = !running ? 'Stopped' : open ? 'Open' : 'Closed';
                    // both are told: a planned closing does not explain a kiosk server that is down
                    const down = 'the kiosk server is not answering';
                    // in the narrowest card "Closed" stands above them already, so the last ones do not say it again, and one has the time first
                    notes = !running ? (kiosk.open === false ? [down + ', and the kiosk is ' + closed] : []).concat(down, 'no answer')
                        : open ? ['the kiosk page is open']
                        : [closed].concat(kiosk.byAdmin ? 'by an admin' : kiosk.opensAt ? ['opens ' + at, 'until ' + at.slice(cut + 1) + ' ' + at.slice(0, cut), 'in off hours'] : [kiosk.closedBy ? 'closed, and no policy opens it again' : [], 'no policy opens it again'].flat());
                    dot = open ? 'on' : running ? 'off' : 'down';
                    rows = legend([['Kiosk server', running ? 'green' : 'red', running ? 'Online' : 'Offline'], ['Kiosk page', open ? 'green' : 'soft', open ? 'Open' : 'Closed']]);
                }
                if (silent('kiosk')) {
                    const none = 'the server gave no answer';
                    notes = (entry.status === 'ok' ? [none + ', the kiosk was ' + word.toLowerCase() + ' at ' + clock(entry.good).replace(' ', '\u00a0')] : []).concat(none, 'no answer'); // the time stays on one line
                    word = 'Not known';
                    dot = 'off';
                    rows = '';
                }
                // in a small card the word gets smaller when it would not stand on one line with its dot
                const whole = 17 + textWidth(word, '750 30px'), wide = box.w - 34, long = it.size === 'S' && whole > wide;
                // under the word, down to 6 px above the edge of the card
                const high = box.h - CHROME + 3 - (!long ? 31 : 14 + textWidth(word, '750 20px') > wide ? 48 : 24);
                const lead = (note) => '<div class="wg-value ' + (long ? 'is-text' : 'is-word') + '"><i class="wg-dot is-' + dot + '"></i>' + word + '</div><div class="wg-note"' + (note === notes[0] ? '' : ' title="' + esc(notes[0]) + '"') + '>' + esc(note) + '</div>';
                // the two states stand beside the sentence only while the whole sentence fits there. Without them it has the width of the card.
                // The letters of the word stand 0.6 px closer than they are measured
                if (it.size !== 'S' && rows && noteThatFits([notes[0]], Math.max(wide * 0.42, whole - 0.6 * word.length), high)) {
                    return '<div class="wg-row"><div class="wg-col is-lead">' + lead(notes[0]) + '</div><div class="wg-col">' + rows + '</div></div>';
                }
                return lead(noteThatFits(notes, wide, high) || notes[notes.length - 1]);
            }
        },
        needs: {
            icon: 'bell', tone: 'orange', page: '', needs: () => ['incidents', 'alerts'],
            end: () => (needsCount() ? '<span class="wg-count">' + needsCount() + '</span>' : ''),
            render: (it, box) => {
                const states = [got('incidents').status, got('alerts').status];
                if (states.includes('loading')) return say('Checking...');
                // a list that could not be read is said first: without it nothing here says that all is well
                const unread = states[0] !== 'error' ? (states[1] === 'error' ? 'The alerts could not be read' : '') : states[1] === 'error' ? 'The incidents and the alerts could not be read' : 'The incidents could not be read';
                const incidents = needsIncidents(), list = needsList(true);
                if (!incidents.length && !list.length) return unread ? say(unread + '. Press Refresh to try again.', 'error') : say('No open incident and no alert', oldSince(['incidents', 'alerts']) ? '' : 'ok'); // how it was then is no green dot now
                // a large widget has room for a title of two lines
                const roomy = it.size === 'L';
                const rows = incidents.map((i) => ({ calm: i.calm, button: 'Open', title: i.title, html: item(i.tone, i.title, i.sub, '', '', '', i.id) }))
                    .concat(list.map((a) => {
                        const side = a.open ? '' : LEVEL[severity(a)] || ''; // open: a button like the one of an incident (openIncidentsPage) stands there instead
                        return { calm: !!a.calm, side: side, button: a.open && 'Open', title: a.title || 'Alert', html: item(a.calm ? 'soft' : DOT[severity(a)] || 'amber', a.title || 'Alert', a.message || '', side, '', '', a.open) };
                    }));
                // what somebody handles already stands below everything that waits
                rows.sort((a, b) => a.calm - b.calm);
                const drawn = (unread ? [{ calm: true, title: unread, html: item('soft', unread, 'Press Refresh to try again') }] : []).concat(rows);
                return '<div class="wg-list' + (roomy ? ' is-roomy' : '') + '">' + needsRows(box, drawn, roomy) + '</div>';
            }
        },
        alerts: {
            icon: 'alert', tone: 'orange', page: '', needs: () => ['alerts'],
            end: () => {
                if (got('alerts').status !== 'ok') return '';
                // the same count as in "Needs you". A calm one is not active, but "no urgent alerts" would sound like nothing is there
                const active = needsList(), low = needsList(true).length;
                const tone = active.some((a) => severity(a) === 'high') ? 'red' : active.length ? 'amber' : 'green';
                return '<span class="wg-tag is-' + tone + '">' + (active.length ? active.length + ' active' : low ? low + ' low' : 'No urgent alerts') + '</span>';
            },
            render: (it, box) => {
                const state = got('alerts').status;
                if (state === 'loading') return say('Checking...');
                if (state === 'error') return say('The intervention alerts could not be loaded. Press Refresh to try again.', 'error');
                const all = allAlerts();
                if (!all.length) return say('No intervention alerts available yet.');
                // a large widget also shows what to do about each alert, as long as every alert still fits
                const room = box.h - CHROME + 2, full = it.size === 'L' && all.length * 79 <= room;
                return '<div class="wg-list">' + all.slice(0, full ? all.length : Math.max(1, Math.floor(room / 49))).map((a) => item(a.calm ? 'soft' : DOT[severity(a)] || 'green', a.title || 'Intervention alert',
                    (LEVEL[severity(a)] || 'Low') + ' · ' + (a.message || ''), a.metric || '', full ? a.suggestedAction || '' : '')).join('') + '</div>';
            }
        },
        status: {
            icon: 'server', tone: 'orange', page: 'health', needs: () => ['kiosk', 'database'], tellsSilence: true,
            render: (it) => {
                const kiosk = got('kiosk'), database = got('database');
                if (kiosk.status === 'loading' || database.status === 'loading') return say('Checking...');
                const kioskOk = kiosk.status === 'ok' && Boolean(kiosk.value.kiosk_running);
                const databaseOk = database.status === 'ok' && String(database.value.message || '').includes('working');
                const noKiosk = silent('kiosk'), noDatabase = silent('database');
                const rows = legend([['Kiosk server', noKiosk ? 'soft' : kioskOk ? 'green' : 'red', noKiosk ? 'Not known' : kiosk.status === 'error' ? 'Error' : kioskOk ? 'Online' : 'Offline'],
                    ['Database', noDatabase ? 'soft' : databaseOk ? 'green' : 'red', noDatabase ? 'Not known' : database.status === 'error' ? 'Disconnected' : databaseOk ? 'Connected' : 'Error']], it.size === 'S');
                const lead = '<div class="wg-value is-text">' + (noKiosk && noDatabase ? 'The server gave no answer' : noKiosk || noDatabase ? 'Something is not known' : kioskOk && databaseOk ? 'Both are working' : 'Something needs a look') + '</div>';
                return it.size === 'S' ? lead + rows : '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col">' + rows + '</div></div>';
            }
        },
        // the live readings of the Hardware page: a tile for each part in its colour, with a bar on a medium widget and
        // the last hour as a line on a large one
        hardware: {
            icon: 'cpu', tone: 'graphite', page: 'hardware', needs: (it) => (it.size === 'L' ? ['hwLive', 'hwLines', 'hwHour'] : ['hwLive', 'hwLines']),
            render: (it) => {
                const state = waiting('hwLive');
                if (state) return instead(state, 'The hardware readings');
                const hour = it.size === 'L' && got('hwHour').status === 'ok' ? (got('hwHour').value.points || []) : [];
                return '<div class="wg-hw wg-hw-' + it.size + '">' + hwParts(got('hwLive').value).map((p) => {
                    const n = p.v === null ? null : Math.round(p.v);
                    const read = hour.filter((pt) => typeof pt[p.key] === 'number'), past = read.map((pt) => pt[p.key]);
                    const note = p.key === 'cpu' ? (past.length ? 'Peak ' + Math.round(Math.max.apply(null, past)) + '% in the last hour' : '') : p.note;
                    const brief = p.key === 'cpu' ? (past.length ? 'Peak last hour ' + Math.round(Math.max.apply(null, past)) + '%' : '') : p.brief;
                    const tip = (n === null ? 'No reading' : n + '% in use · ' + HW_WORDS[p.level]) + '|' + p.tip + (note ? ', ' + note : '');
                    let tile = '<div class="wg-hw-tile hw-key-' + p.key + '" data-s="' + p.level + '" data-tip="' + esc(tip) + '"><div class="wg-hw-top"><span class="wg-hw-name">' + p.name + '</span>' +
                        (it.size === 'L' ? '<span class="wg-hw-pill">' + HW_WORDS[p.level] + '</span>' : it.size === 'M' ? '<i class="wg-hw-dot" aria-hidden="true"></i>' : '') + '</div>' +
                        (it.size === 'L' || n === null ? '' : '<span class="wg-hw-word is-' + p.level + '">' + HW_WORDS[p.level] + '</span>') +
                        '<div class="wg-hw-num hw-key-value' + (n > 99 ? ' is-full' : '') + '">' + (n === null ? '<span class="wg-hw-none">No reading</span>' : n + '<small>%</small>' + (it.size === 'L' ? '' : hwSign(p.level))) + '</div>';
                    if (it.size !== 'S') tile += '<div class="wg-hw-bar"><u class="hw-c-' + p.key + '" style="width:' + (n || 0) + '%"></u></div>';
                    if (it.size === 'L') {
                        const top = Math.min(100, Math.max(10, Math.max.apply(null, past.concat(0)) * 1.25));
                        const tips = read.map((pt) => Math.round(pt[p.key]) + '% in use|' + p.name + ' at ' + clock(pt.t));
                        tile += '<div class="wg-hw-spark hw-key-value">' + (past.length >= 2 ? line(past, top, false, tips) : '') + '</div><div class="wg-hw-note">' + esc(brief || HW_WORDS[p.level]) + '</div>';
                    }
                    return tile + '</div>';
                }).join('') + '</div>';
            }
        },
        // how long until the project drive is full: disk.left, in the words every page has from the server (backend maintenance/predict.js)
        forecast: {
            icon: 'disk', tone: 'graphite', page: 'hardware', needs: () => ['hwSeries'],
            render: (it, box) => {
                const state = waiting('hwSeries');
                if (state) return instead(state, 'The disk forecast');
                const series = got('hwSeries').value, forecast = series.forecast || {}, disk = forecast.disk;
                if (!disk || !disk.left) {
                    // the same wait as the Hardware and Maintenance pages: a full date only once the readings span diskWait.readyDays
                    if (disk || !forecast.diskWait) return say('The disk readings could not be read just now.');
                    const wait = forecast.diskWait, need = count(wait.readyDays) || 6;
                    const have = Math.min(need, Math.max(0, Math.floor(count(wait.recordedDays) || 0))), more = Math.max(1, need - have);
                    return say('Forecast not ready: needs ' + more + ' more ' + (more === 1 ? 'day' : 'days') + ' of disk readings (' + have + ' of ' + need + ' recorded).');
                }
                const left = disk.left, time = !['none', 'over', 'due'].includes(left.kind), up = left.text.charAt(0).toUpperCase() + left.text.slice(1);
                // an estimate from readings more than a day old says when the disk was last read (disk.stale, forecast.ageOf on the server)
                const old = disk.stale ? 'last read ' + shortDate(disk.measuredAt) : '';
                const head = left.n === null ? word(up) : value(left.n, left.unit);
                const free = count(disk.totalGb) ? Math.max(0, count(disk.totalGb) - count(disk.lastUsedGb)).toFixed(0) + ' of ' + count(disk.totalGb).toFixed(0) + ' GB free' : '';
                const read = (series.points || []).filter((p) => typeof p.disk === 'number'), used = read.map((p) => p.disk);
                const tips = read.map((p) => Math.round(p.disk) + '% used|' + shortDate(p.t) + ', ' + clock(p.t));
                // the rough range of the estimate always stands beside it, or at what speed it is. A copy that is over is named on
                // the Hardware and Maintenance pages, this card has no room for it
                const range = !time ? '' : left.range ? ' (' + (left.unit === 'days' ? left.range.replace(/ days$/, '') : left.range) + ')' : left.kind === 'days' ? '' : ' ' + left.brief;
                return stat(it.size, head, (left.kind === 'none' ? 'the disk is not filling up' : left.kind === 'over' ? 'the estimated full date is over' : left.kind === 'due' ? 'the estimated full date is here' : 'until the disk is full') + range + (old ? ', ' + old : ''), used.length >= 2 ? line(used, 100, false, tips) : '', old ? '' : esc(free), box.h < 156); // lower than that the third text is cut or touches the edge
            }
        },
        // the open incidents, the worst first, and the last one that closed. A closed incident is not always a fixed one
        // (a false alarm, a detector that was switched off), so its row says closed and has a plain dot. The closing time of a
        // database outage whose end nobody saw (closing.endKnown false) is its last failed check
        incidents: {
            icon: 'activity', tone: 'graphite', page: 'incidents', needs: (it) => (it.size === 'S' ? ['incidents'] : ['incidents', 'incidentsClosed']),
            render: (it, box) => {
                const state = waiting('incidents');
                if (state) return instead(state, 'The incidents');
                const order = { critical: 0, warn: 1 };
                const open = (got('incidents').value || []).filter(Boolean).sort((a, b) => (order[a.severity] ?? 2) - (order[b.severity] ?? 2));
                const lead = value(open.length) + '<div class="wg-note">' + (open.length === 1 ? 'open incident' : 'open incidents') + '</div>';
                if (it.size === 'S') return lead;
                const closed = got('incidentsClosed').status === 'ok' ? (got('incidentsClosed').value || []).filter(Boolean)[0] : null;
                // a click on a row opens that incident, a click beside it the page
                const row = (i, html) => html.replace('<div class="wg-item">', () => '<div class="wg-item" data-open-incident="' + esc(i.id) + '">');
                const rows = open.map((i) => row(i, item(INCIDENT_DOT[i.severity] || 'soft', plainText(i.title) || 'Incident', (INCIDENT_WORD[i.severity] || 'Info') + ' · ' + (i.acknowledged_by ? 'handled by ' + i.acknowledged_by : ago(i.opened_at)), '', '', incidentTag(i))));
                const ended = closed && closed.closing && closed.closing.endKnown === false ? 'last failed check' : 'closed';
                if (closed) rows.push(row(closed, item('soft', plainText(closed.title) || 'Incident', (closed.verdict === 'false-alarm' ? 'False alarm, ' + ended : ended[0].toUpperCase() + ended.slice(1)) + ' ' + ago(closed.resolved_at), '', '', incidentTag(closed))));
                const list = rows.length ? '<div class="wg-list">' + rows.slice(0, rowsThatFit(box, 49, -2)).join('') + '</div>' : say('No incidents yet.');
                return '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col">' + list + '</div></div>';
            }
        },
        // The checks of the System Health page over the last 24 hours, half an hour a block. It leaves out the checks
        // this admin removed from that page. A block keeps the worst result of its half hour, so a fault of a few minutes counts
        // here until the next block, while System Health shows the newest check
        health: {
            icon: 'check', tone: 'graphite', page: 'health', needs: () => ['health', 'healthLayout'],
            render: (it, box) => {
                const state = waiting('health');
                if (state) return instead(state, 'The health history');
                if (got('healthLayout').status === 'loading') return say('Loading...');
                const data = got('health').value;
                if (!data.history) return say(data.missing || 'Run npm run db:migrate to keep a 24 hour history of the checks.');
                const checks = healthChecks(data.history);
                // the newest result of each check in the last 4 half hours: an older one does not say how it is now
                const latest = checks.map((c) => c.blocks.slice(-4).replace(/-/g, '').slice(-1)).filter((l) => l && 'owd'.includes(l)), without = checks.length - latest.length, troubled = latest.filter((l) => l !== 'o').length;
                if (!latest.length) return say('No check gave a result lately.');
                // an hour a block when half hours would be thinner than 4 pixels
                const wide = it.size === 'M' && ((box.w - 32) * 0.6) / 48 >= 4;
                const blocks = healthBlocks(data.history, checks, wide ? 48 : 24);
                const strip = '<div class="wg-strip" role="img" aria-label="' + esc(healthWords(blocks, wide ? 48 : 24, data.history, checks)) + '">' + blocks
                    .map((b) => '<i class="health-h-' + b.tone + '" data-tip="' + esc(b.tip) + '"></i>').join('') + '</div>';
                const lead = value(latest.filter((l) => l === 'o').length, 'of ' + latest.length) + '<div class="wg-note">checks passing' + (troubled ? ', ' + troubled + (troubled === 1 ? ' needs' : ' need') + ' a look' : '') + (without ? ', ' + without + ' more gave no result' : '') + '</div>';
                if (it.size === 'S') return lead + '<div class="wg-fill is-strip">' + strip + '</div>';
                return '<div class="wg-row is-health"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col"><div class="wg-note">Last 24 hours</div><div class="wg-fill is-strip">' + strip + '</div>' +
                    '<div class="wg-day-x"><span>24 h ago</span><span>now</span></div></div></div>';
            }
        },
        // when the next automatic archive of old visitor data runs, and what the archives hold. word and note: when it runs now, does not
        // work, is overdue or is not known, in the words of the server (automaticState.js)
        archive: {
            icon: 'archive', tone: 'violet', page: 'visitor-archive', needs: () => ['archive'],
            render: (it) => {
                const state = waiting('archive');
                if (state) return instead(state, 'The visitor data archive');
                const data = got('archive').value, auto = data.automatic || {}, totals = data.totals || {}, due = Date.parse(auto.nextDueAt || '');
                const days = Number.isNaN(due) ? null : Math.max(0, Math.ceil((due - Date.now()) / 86400000));
                const head = auto.word ? word(auto.word) : !auto.enabled ? word('Switched off') : days === null ? word('Not planned') : days === 0 ? word('Today') : value(days, days === 1 ? 'day' : 'days');
                const lead = head + '<div class="wg-note">' + (auto.word ? esc(auto.note) : !auto.enabled ? 'automatic archiving' : days === null ? 'no next archive yet' : auto.waitsForClock ? 'to the next archive, at the earliest' : days === 0 ? 'the next archive is due' : 'to the next archive') + '</div>';
                if (it.size === 'S') return lead;
                // files on a drive that did not answer are not counted as kept, so 0 or their size would not be true then
                const files = (n, what) => '<div><strong>' + num(n) + '</strong><span>' + (n === 1 ? 'file' : 'files') + what + '</span></div>', kept = count(totals.files), unchecked = count(totals.unchecked);
                return '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col"><div class="wg-stats is-one">' + (kept || !unchecked ? files(kept, ' kept') : '') +
                    (unchecked ? files(unchecked, ' not checked') : '<div><strong>' + esc(bytes(totals.bytes)) + '</strong><span>on the disk</span></div>') + '</div></div></div>';
            }
        },
        // the latest events of the Audit Logs page, in the sentences of that page
        audit: {
            icon: 'clock', tone: 'violet', page: 'audit', needs: () => ['audit'],
            render: (it, box) => {
                const state = waiting('audit');
                if (state) return instead(state, 'The audit log');
                const logs = (got('audit').value || []).filter(Boolean);
                if (!logs.length) return say('No audit events yet.');
                const what = (log) => {
                    const sentence = typeof auditSentence === 'function' ? auditSentence(log) : null;
                    return sentence && sentence.known && sentence.text ? capital(sentence.text) : String(log.action || 'Event').replace(/_/g, ' ');
                };
                return '<div class="wg-list">' + logs.slice(0, Math.min(it.size === 'L' ? 5 : 3, rowsThatFit(box, 49, -2)))
                    .map((log) => item('', what(log), log.admin_username || 'unknown', auditWhen(log.created_at))).join('') + '</div>';
            }
        },
        actions: {
            icon: 'zap', tone: 'blue', page: '', needs: () => [],
            render: (it) => {
                const small = it.size === 'S';
                return '<div class="wg-acts' + (small ? ' is-small' : '') + '">' + ACTIONS.filter((a) => mayOpen(a[2])).slice(0, small ? 4 : 6).map((a) => '<button type="button" data-go="' + a[2] + '" aria-label="' + a[1] + '" title="' + a[1] + '">' +
                    icon(a[0], small ? 20 : 18) + (small ? '' : '<span>' + a[1] + '</span>') + '</button>').join('') + '</div>';
            }
        }
    };

    // The inside of one widget: the title row and the body. it: { type, size, range }, box: its size on the board
    // in pixels, name: its name from the server's list of widgets.
    function html(it, box, name) {
        const T = TYPES[it.type];
        let end = '', body, under = ''; // <Jun Kai/>
        try {
            end = T.end ? T.end(it) : '';
            // a widget that says by itself that nothing is known shows no time of old numbers
            const since = T.tellsSilence && T.needs(it).some(silent) ? 0 : oldSince(T.needs(it));
            if (since) end = '<span class="wg-tag is-amber" title="The newest numbers could not be read">From ' + clock(since) + '</span>';
            // <Jun Kai start>
            // beside this time a small card has no room for its name, so the time stands under the name there. In a narrower
            // card the icon stands small beside the name, and in the narrowest it has no room at all
            if (since && box.w < 250) under = ' is-under' + (box.w < 141 ? ' is-bare' : box.w < 171 ? ' is-small' : '');
            // <Jun Kai end>
            body = T.render(it, box);
        } catch (error) {
            console.error('Dashboard: could not draw the ' + it.type + ' widget:', error);
            body = say('This widget could not be drawn.', 'error');
        }
        return '<div class="wg-top' + under + '"><span class="wg-glyph">' + icon(T.icon, 15) + '</span><span class="wg-label" title="' + esc(name) + '">' + esc(name) + '</span>' + (end ?'<span class="wg-top-end">' + end + '</span>' : '') + '</div><div class="wg-body">' + body + '</div>';
    }

    return {
        types: TYPES, html: html, load: load, needsCount: needsCount, answer: answer, rangeOf: rangeOf,
        needsOf: (it) => (TYPES[it.type] ? TYPES[it.type].needs(it) : []),
        // whether everything a widget shows has been answered, also with an error
        answered: (it) => TYPES[it.type].needs(it).every((name) => got(name).status !== 'loading'),
        onChange: (fn) => { changed = fn; },
        signOff: (said) => { signOff = said; changed('signOff', true); },
        // how long ago an entry last came back, and whether a load was answered 401. Infinity before its first load and
        // after a failed one, so the slow numbers are asked for again at the next refresh and not 5 minutes later
        age: (name) => (held[name] && held[name].at && !held[name].failed ? Date.now() - held[name].at : Infinity),
        signedOut: () => signedOut,
        setDailyKind: (kind) => { if (kind === 'bar' || kind === 'line') dailyKind = kind; },
        setMayOpen: (fn) => { mayOpen = fn; }
    };
}());
// <Jun Kai end>
