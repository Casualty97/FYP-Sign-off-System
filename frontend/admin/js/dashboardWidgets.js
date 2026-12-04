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
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // what a widget's frame takes of its height: the padding, the title row and the border
    const CHROME = 64;
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    // the server counts its days in Singapore time, so "today" and "this month" are taken there too
    const sgtNow = () => new Date(Date.now() + 8 * 3600 * 1000);

    // ---------- the numbers ----------
    // One entry per request. A widget names the entries it needs; an entry is loaded when a widget on the board or in
    // the gallery needs it, and again on Refresh.
    const trend = (range) => ({ url: '/api/admin/visitor-trends?range=' + range, pick: (d) => d.data });
    const SOURCES = {
        stats: { url: '/api/admin/dashboard', pick: (d) => d.stats },
        feedback: { url: '/api/admin/feedback-stats', pick: (d) => d.stats },
        days: { url: '/api/admin/leaf-pledge-trends?days=6', pick: (d) => d.data },
        alerts: { url: '/api/admin/intervention-alerts', pick: (d) => d.alerts },
        passport: { url: '/api/admin/journey-passport', pick: (d) => d.passport },
        kiosk: { url: '/api/admin/server/status', pick: (d) => d },
        // the database check answers 500 with the reason when the database is down: an answer, not a failed load
        database: { url: '/api/test-db', pick: (d) => d, anyStatus: true },
        'trends:week': trend('week'),
        'trends:month': trend('month'),
        'trends:year': trend('year')
    };
    const held = {}; // name -> { status: 'loading' | 'ok' | 'error', value, pending }
    let changed = () => {};

    async function request(name) {
        const source = SOURCES[name];
        const response = await fetch(source.url, { cache: 'no-store' });
        const data = await response.json();
        if (!source.anyStatus && (!response.ok || !data.success)) throw new Error(data.error || 'HTTP ' + response.status);
        const value = source.pick(data);
        if (value === undefined || value === null) throw new Error('the answer holds no data');
        return value;
    }

    // Loads the named entries that are not loaded yet, or all of them again with again = true. The board is told as
    // each one arrives. While an entry loads again, the widgets keep showing the numbers they have.
    function load(names, again) {
        const jobs = [];
        new Set(names).forEach((name) => {
            if (!SOURCES[name]) return;
            const entry = held[name] || (held[name] = { status: 'loading', value: null, pending: null });
            if (!entry.pending && (again || entry.status !== 'ok')) {
                entry.pending = request(name).then((value) => {
                    entry.status = 'ok';
                    entry.value = value;
                }, (error) => {
                    console.error('Dashboard: could not load ' + name + ':', error);
                    entry.status = 'error';
                    entry.value = null;
                }).then(() => {
                    entry.pending = null;
                    changed(name);
                });
            }
            if (entry.pending) jobs.push(entry.pending);
        });
        return Promise.all(jobs);
    }

    const got = (name) => held[name] || { status: 'loading', value: null };
    // '' when every named entry is loaded, else 'loading' or 'error'
    function waiting(...names) {
        const all = names.map(got);
        return all.some((e) => e.status === 'error') ? 'error' : all.some((e) => e.status !== 'ok') ? 'loading' : '';
    }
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

    // A line over its soft area with a dot on the last point (2 or more numbers). last: the last number is written
    // beside the dot.
    function line(vals, top, last) {
        const pts = points(vals, top || Math.max(1, Math.max.apply(null, vals))), d = pathOf(pts), end = pts[pts.length - 1];
        return '<div class="wg-chart">' + svg('<path class="wg-area" d="' + d + ' L100 100 L0 100 Z"/>', 'wg-area-svg') +
            svg('<path class="wg-stroke" d="' + d + '" vector-effect="non-scaling-stroke"/>') +
            '<b class="wg-end" style="left:' + f1(end[0]) + '%;top:' + f1(end[1]) + '%"></b>' +
            (last ? '<span class="wg-last" style="top:' + f1(end[1]) + '%">' + num(vals[vals.length - 1]) + '</span>' : '') + '</div>';
    }
    // a round number at or above the highest value, for the top line of a chart
    const niceTop = (raw) => [2, 4, 10, 20, 40, 60, 80, 100, 160, 200, 300, 400, 600, 800, 1000].find((step) => step >= raw) || Math.ceil(raw / 500) * 500;
    const gridLines = (top) => '<i class="wg-grid" style="top:8%"><span>' + num(top) + '</span></i><i class="wg-grid" style="top:53%"><span>' + num(top / 2) + '</span></i><i class="wg-grid" style="top:98%"></i>';

    // rows: [label, first number, second number or undefined]. labels: the label under each bar. nums: the number on
    // each bar.
    function bars(rows, labels, nums) {
        const top = Math.max(1, Math.max.apply(null, rows.map((r) => Math.max(r[1], r[2] || 0)))) * (nums ? 1.14 : 1);
        const bar = (v, wait) => '<i style="height:' + f1((v / top) * 100) + '%;animation-delay:' + wait + 'ms">' + (nums ? '<u>' + num(v) + '</u>' : '') + '</i>';
        return '<div class="wg-bars">' + rows.map((r, i) => '<div><div class="wg-pair">' + bar(r[1], i * 40) + (r[2] === undefined ? '' : bar(r[2], i * 40 + 30)) + '</div>' +
            (labels ? '<span>' + esc(r[0]) + '</span>' : '') + '</div>').join('') + '</div>';
    }
    // a ring filled to a share (0 to 100), with text in the middle
    function ring(share, mid) {
        const around = 2 * Math.PI * 43;
        return '<div class="wg-rings"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="wg-ring-bg" cx="50" cy="50" r="43" stroke-width="9"/>' +
            (share > 0 ? '<circle class="wg-ring-fg" cx="50" cy="50" r="43" stroke-width="9" stroke-dasharray="' + f1(around) + '" stroke-dashoffset="' + f1(around * (1 - share / 100)) + '" transform="rotate(-90 50 50)"/>' : '') +
            '</svg><div class="wg-rings-mid">' + mid + '</div></div>';
    }
    // rows: [label, colour name, value]; plain: no dot, the value takes the colour
    const legend = (rows, plain) => '<div class="wg-legend' + (plain ? ' is-plain' : '') + '">' + rows.map((r) => '<div class="is-' + r[1] + '"><i></i><span>' + esc(r[0]) + '</span><b>' + esc(r[2]) + '</b></div>').join('') + '</div>';
    const value = (v) => '<div class="wg-value" data-count="' + count(v) + '">' + num(v) + '</div>';
    // a number with a note: the drawing goes under them on a small widget and beside them on a medium one
    function stat(size, head, note, drawing) {
        const lead = head + '<div class="wg-note">' + note + '</div>';
        if (size === 'S') return lead + (drawing ? '<div class="wg-fill">' + drawing + '</div>' : '');
        return '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col"><div class="wg-fill is-first">' + (drawing || '') + '</div></div></div>';
    }
    // One row of a list: a dot, a title over one or two lines, and a few words on the right. A text that is cut
    // short shows whole when the pointer rests on it.
    const item = (tone, title, sub, side, more) => '<div class="wg-item"><i class="is-' + tone + '" aria-hidden="true"></i><div><strong title="' + esc(title) + '">' + esc(title) + '</strong><span title="' + esc(sub) + '">' + esc(sub) + '</span>' +
        (more ? '<span class="wg-item-more" title="' + esc(more) + '">' + esc(more) + '</span>' : '') + '</div>' + (side ? '<em>' + esc(side) + '</em>' : '') + '</div>';
    const rowsThatFit = (box, rowHeight, used) => Math.max(1, Math.floor((box.h - CHROME - (used || 0)) / rowHeight));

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
    const dayRows = (data) => (data.labels || []).map((label, i) => ({ day: String(label).split('\n')[0], leaves: count((data.leafData || [])[i]), pledges: count((data.pledgeData || [])[i]) }));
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
    // the alerts that need staff, the most urgent first: the list of the Needs you card
    function needsList() {
        const order = { high: 0, medium: 1 };
        return allAlerts().filter((a) => a.id !== 'monitoring-normal' && severity(a) !== 'low').sort((a, b) => (order[severity(a)] ?? 2) - (order[severity(b)] ?? 2));
    }
    // how many alerts need staff, or null while that is not known
    const needsCount = () => (got('alerts').status === 'ok' ? needsList().length : null);
    // what earns each stamp of the Journey Passport
    const STAMP_HINTS = {
        firstFeedback: 'sent feedback', firstPledge: 'made a pledge', photoKeepsake: 'took a photo or got the keepsake email',
        likedPledge: 'got a like on a pledge', repeatVisitor: 'came back again', topicExplorer: 'pledged on 2 or more topics'
    };
    const ACTIONS = [['message', 'View Feedback', 'feedback-data'], ['tree', 'Digital Tree', 'digital-tree'], ['clipboard', 'Pledgeboard', 'pledgeboard'],
        ['download', 'Export Data', 'data-export'], ['help', 'Questions', 'questions'], ['users', 'Users', 'users']];
    let dailyKind = 'bar'; // Bar or Line on the large Daily leaves and pledges widget; like before, it is not saved

    // leaves and pledges of each day as two lines, with the numbers of each day under its name
    function twoLines(rows) {
        const top = niceTop(Math.max.apply(null, rows.map((r) => Math.max(r.leaves, r.pledges))));
        const one = (key, second) => {
            const pts = points(rows.map((r) => r[key]), top);
            return svg('<path class="wg-stroke' + second + '" d="' + curve(pts) + '" vector-effect="non-scaling-stroke"/>') +
                pts.map((p) => '<b class="wg-point' + second + '" style="left:' + f1(p[0]) + '%;top:' + f1(p[1]) + '%"></b>').join('');
        };
        return '<div class="wg-plot">' + gridLines(top) + '<div class="wg-chart" role="img" aria-label="Leaves and pledges per day">' + one('pledges', ' is-second') + one('leaves', '') + '</div></div>' +
            '<div class="wg-xs is-days">' + rows.map((r) => '<span>' + esc(r.day) + '<b>' + num(r.leaves) + '</b><b class="is-second">' + num(r.pledges) + '</b></span>').join('') + '</div>';
    }
    // Leaves and Pledges: the total of the last 6 days over one bar per day
    function daysTotal(it, totalKey, rowKey) {
        const state = waiting('days');
        if (state) return instead(state, 'The leaves and pledges');
        const data = got('days').value;
        return stat(it.size, value(data[totalKey]), 'last 6 days', bars(dayRows(data).map((r) => [r.day, r[rowKey]])));
    }

    // ---------- the widgets ----------
    // page: the admin page a click on the widget opens ('' when it belongs to the Dashboard itself).
    // needs: the entries of SOURCES it shows. end: what stands at the right of its title. render: its body.
    const TYPES = {
        today: {
            icon: 'message', tone: 'blue', page: 'feedback-data', needs: () => ['stats', 'trends:week'],
            render: (it) => {
                const state = waiting('stats');
                if (state) return instead(state, 'The feedback numbers');
                const today = count(got('stats').value.feedbackToday);
                // The line is the last 7 days, which end with today. The note compares its last two days, today and
                // yesterday. Without those daily numbers the widget shows the number alone.
                const week = got('trends:week').status === 'ok' ? trendValues(got('trends:week').value) : [];
                let note = 'feedback';
                if (week.length >= 2) {
                    const more = week[week.length - 1] - week[week.length - 2];
                    note = more > 0 ? '<b class="wg-up">▲ ' + num(more) + '</b> more than yesterday' : more < 0 ? '<b class="wg-down">▼ ' + num(-more) + '</b> fewer than yesterday' : 'the same as yesterday';
                }
                return stat(it.size, value(today), note, week.length >= 2 ? line(week) : '');
            }
        },
        month: {
            icon: 'calendar', tone: 'blue', page: 'feedback-data', needs: () => ['stats', 'trends:month'],
            render: (it) => {
                const state = waiting('stats');
                if (state) return instead(state, 'The feedback numbers');
                const stats = got('stats').value, now = sgtNow();
                // the last 30 days end with today: the days of this month are the last ones of them
                const days = got('trends:month').status === 'ok' ? trendValues(got('trends:month').value).slice(-now.getUTCDate()) : [];
                return stat(it.size, value(stats.feedbackThisMonth ?? stats.feedbackSubmissions), 'feedback in ' + MONTHS[now.getUTCMonth()], days.length >= 2 ? line(days) : '');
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
                return '<div class="wg-plot" role="img" aria-label="Feedback per day">' + gridLines(niceTop(Math.max.apply(null, vals))) + line(vals, niceTop(Math.max.apply(null, vals)), true) +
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
                const drawing = ring(total ? (withEmail / total) * 100 : 0, '<strong>' + num(total) + '</strong><span>submissions</span>');
                if (it.size === 'S') return '<div class="wg-row is-centre">' + drawing + '</div>';
                return '<div class="wg-row">' + drawing + legend([['With email', 'tone', num(withEmail)], ['Without email', 'well', num(without)]]) + '</div>';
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
                return '<div class="wg-stats">' + [[holders, 'Visitors'], [stats.withEmail, 'Left an email'], [stats.withPhoto, 'Took a photo'], [stats.longterm, 'Kept long term']]
                    .map((s) => '<div><strong data-count="' + count(s[0]) + '">' + num(s[0]) + '</strong><span>' + s[1] + '</span></div>').join('') + '</div>';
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
                const bar = (label, hint, n) => '<div title="' + esc(label + (hint ? ': ' + hint : '') + ', ' + num(n) + ' of ' + num(holders) + ' visitors') + '"><span>' + esc(label) + '</span><u><i style="width:' + f1(Math.min(100, (n / holders) * 100)) + '%"></i></u><b>' + num(n) + '</b></div>';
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
                    return '<tr title="' + esc(more) + '"><td>' + esc(v.name || 'Anonymous visitor') + '</td><td>' + esc(shortDate(v.lastSeen)) + '</td><td>' + num(v.stampCount) + ' of ' + max + '</td></tr>';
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
                if (it.size !== 'L') return '<div class="wg-fill is-first">' + bars(rows.map((r) => [r.day, r.leaves, r.pledges]), true) + '</div>';
                // large: the number of each day on its bar (or under its name with lines), and the colour key under the chart
                const key = '<div class="wg-key is-under"><span><i></i>Leaves</span><span><i></i>Pledges</span></div>';
                if (dailyKind === 'line' && rows.length >= 2) return twoLines(rows) + key;
                return '<div class="wg-fill is-first">' + bars(rows.map((r) => [r.day, r.leaves, r.pledges]), true, true) + '</div>' + key;
            }
        },
        kiosk: {
            icon: 'monitor', tone: 'orange', page: 'server-schedule', needs: () => ['kiosk'],
            render: (it) => {
                const entry = got('kiosk');
                if (entry.status === 'loading') return say('Checking...');
                let word = 'Unknown', note = 'the status could not be read', dot = 'off', rows = '';
                if (entry.status === 'ok') {
                    // what the kiosk screens show: the kiosk server keeps running in off hours and after Close kiosk,
                    // while the kiosk page shows its closed screen (kiosk: the kiosk pages' own answer)
                    const running = Boolean(entry.value.kiosk_running), kiosk = entry.value.kiosk || { open: running }, open = running && Boolean(kiosk.open);
                    const closed = kiosk.byAdmin ? 'closed by an admin until Start kiosk'
                        : kiosk.opensAt ? 'closed in off hours, opens ' + new Date(kiosk.opensAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
                        : kiosk.closedBy ? 'closed by the Stop policy "' + kiosk.closedBy + '"'
                        : 'closed, and no policy opens it again';
                    word = !running ? 'Stopped' : open ? 'Open' : 'Closed';
                    note = !running ? 'the kiosk server is not answering' : open ? 'the kiosk page is open' : closed;
                    dot = open ? 'on' : running ? 'off' : 'down';
                    rows = legend([['Kiosk server', running ? 'green' : 'red', running ? 'Online' : 'Offline'], ['Kiosk page', open ? 'green' : 'soft', open ? 'Open' : 'Closed']]);
                }
                const lead = '<div class="wg-value is-word"><i class="wg-dot is-' + dot + '"></i>' + word + '</div><div class="wg-note">' + esc(note) + '</div>';
                return it.size === 'S' || !rows ? lead : '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col">' + rows + '</div></div>';
            }
        },
        needs: {
            icon: 'bell', tone: 'orange', page: '', needs: () => ['alerts'],
            end: () => (needsCount() ? '<span class="wg-count">' + needsCount() + '</span>' : ''),
            render: (it, box) => {
                const state = got('alerts').status;
                if (state === 'loading') return say('Checking...');
                if (state === 'error') return say('The alerts could not be loaded', 'error');
                const list = needsList();
                if (!list.length) return say('Nothing needs you right now', 'ok');
                // a large widget has room for a title of two lines
                const roomy = it.size === 'L';
                return '<div class="wg-list' + (roomy ? ' is-roomy' : '') + '">' + list.slice(0, rowsThatFit(box, roomy ? 66 : 49, -2)).map((a) => item(DOT[severity(a)] || 'amber', a.title || 'Alert', a.message || '', LEVEL[severity(a)] || '')).join('') + '</div>';
            }
        },
        alerts: {
            icon: 'alert', tone: 'orange', page: '', needs: () => ['alerts'],
            end: () => {
                if (got('alerts').status !== 'ok') return '';
                const active = allAlerts().filter((a) => severity(a) !== 'low' || a.id !== 'monitoring-normal');
                const tone = active.some((a) => severity(a) === 'high') ? 'red' : active.length ? 'amber' : 'green';
                return '<span class="wg-tag is-' + tone + '">' + (active.length ? active.length + ' active' : 'No urgent alerts') + '</span>';
            },
            render: (it, box) => {
                const state = got('alerts').status;
                if (state === 'loading') return say('Checking...');
                if (state === 'error') return say('The intervention alerts could not be loaded. Press Refresh to try again.', 'error');
                const all = allAlerts();
                if (!all.length) return say('No intervention alerts available yet.');
                // a large widget also shows what to do about each alert, as long as every alert still fits
                const room = box.h - CHROME + 2, full = it.size === 'L' && all.length * 79 <= room;
                return '<div class="wg-list">' + all.slice(0, full ? all.length : Math.max(1, Math.floor(room / 49))).map((a) => item(DOT[severity(a)] || 'green', a.title || 'Intervention alert',
                    (LEVEL[severity(a)] || 'Low') + ' · ' + (a.message || ''), a.metric || '', full ? a.suggestedAction || '' : '')).join('') + '</div>';
            }
        },
        status: {
            icon: 'server', tone: 'orange', page: 'health', needs: () => ['kiosk', 'database'],
            render: (it) => {
                const kiosk = got('kiosk'), database = got('database');
                if (kiosk.status === 'loading' || database.status === 'loading') return say('Checking...');
                const kioskOk = kiosk.status === 'ok' && Boolean(kiosk.value.kiosk_running);
                const databaseOk = database.status === 'ok' && String(database.value.message || '').includes('working');
                const rows = legend([['Kiosk server', kioskOk ? 'green' : 'red', kiosk.status === 'error' ? 'Error' : kioskOk ? 'Online' : 'Offline'],
                    ['Database', databaseOk ? 'green' : 'red', database.status === 'error' ? 'Disconnected' : databaseOk ? 'Connected' : 'Error']], it.size === 'S');
                const lead = '<div class="wg-value is-text">' + (kioskOk && databaseOk ? 'All systems working' : 'Something needs a look') + '</div>';
                return it.size === 'S' ? lead + rows : '<div class="wg-row"><div class="wg-col is-lead">' + lead + '</div><div class="wg-col">' + rows + '</div></div>';
            }
        },
        actions: {
            icon: 'zap', tone: 'blue', page: '', needs: () => [],
            render: (it) => {
                const small = it.size === 'S';
                return '<div class="wg-acts' + (small ? ' is-small' : '') + '">' + ACTIONS.slice(0, small ? 4 : 6).map((a) => '<button type="button" data-go="' + a[2] + '" aria-label="' + a[1] + '" title="' + a[1] + '">' +
                    icon(a[0], small ? 20 : 18) + (small ? '' : '<span>' + a[1] + '</span>') + '</button>').join('') + '</div>';
            }
        }
    };

    // The inside of one widget: the title row and the body. it: { type, size, range }, box: its size on the board
    // in pixels, name: its name from the server's list of widgets.
    function html(it, box, name) {
        const T = TYPES[it.type];
        let end = '', body;
        try {
            end = T.end ? T.end(it) : '';
            body = T.render(it, box);
        } catch (error) {
            console.error('Dashboard: could not draw the ' + it.type + ' widget:', error);
            body = say('This widget could not be drawn.', 'error');
        }
        return '<div class="wg-top"><span class="wg-glyph">' + icon(T.icon, 15) + '</span><span class="wg-label" title="' + esc(name) + '">' + esc(name) + '</span>' + (end ?'<span class="wg-top-end">' + end + '</span>' : '') + '</div><div class="wg-body">' + body + '</div>';
    }

    // the big numbers count up from 0 when they arrive
    function countUp(root) {
        if (reduce) return;
        root.querySelectorAll('[data-count]').forEach((el) => {
            const end = Number(el.dataset.count), node = el.firstChild, start = performance.now();
            if (!end || !node) return;
            (function tick(now) {
                const k = Math.min(1, (now - start) / 750);
                node.nodeValue = Math.round(end * (1 - Math.pow(1 - k, 3))).toLocaleString();
                if (k < 1) requestAnimationFrame(tick);
            }(start));
        });
    }

    return {
        types: TYPES, html: html, load: load, countUp: countUp, needsCount: needsCount, rangeOf: rangeOf,
        needsOf: (it) => (TYPES[it.type] ? TYPES[it.type].needs(it) : []),
        onChange: (fn) => { changed = fn; },
        setDailyKind: (kind) => { if (kind === 'bar' || kind === 'line') dailyKind = kind; }
    };
}());
// <Jun Kai end>
