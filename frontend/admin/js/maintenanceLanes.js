// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The CPU, Memory, GPU and Disk lanes of the Maintenance timeline (maintenanceTimeline.js draws them). The server sends one
// average and one peak per hour of the readings the Hardware page sampler saved (GET /api/admin/maintenance/resources).
// This file turns them into the shapes of a lane, finds the incidents that mark a lane as abnormal, and works out the
// stretch the playback loads for a moment the administrator clicked. An hour with no saved reading stays a gap.
const maintenanceLanes = (() => {
    const HOUR = 3600000;
    const DAY = 24 * HOUR;
    // the playback loads up to 24 hours of the last 8 days (backend/features/maintenance/playback.js)
    const PLAY_SPAN_MS = DAY;
    const PLAY_AGE_MS = 8 * DAY;
    // a little inside the server's 8 day edge, so a slow request is never refused for being a minute too old
    const PLAY_EDGE_MS = 5 * 60000;
    // the same order as the readings on the rest of the page
    const LANES = ['cpu', 'memory', 'gpu', 'disk'];
    const NAME = { cpu: 'CPU', memory: 'Memory', gpu: 'GPU', disk: 'Disk' };

    // the lane a CPU, memory, GPU or disk incident marks, or null. The detectors and their subjects are those of
    // backend/features/aiops/detectors.js: spikes and unusual hours for CPU, memory and GPU, slow growth for memory
    // and disk, and the disk filling up (no subject). Test incidents never mark a lane.
    function laneOf(inc) {
        if (!inc || inc.test) return null;
        const d = inc.detector, s = inc.subject;
        if (d === 'disk') return 'disk';
        if ((d === 'spike' || d === 'timeOfDay') && (s === 'cpu' || s === 'memory' || s === 'gpu')) return s;
        if (d === 'drift' && (s === 'memory' || s === 'disk')) return s;
        return null;
    }

    // the runs of hours that follow each other without a gap, for one lane
    function runs(hours, key) {
        const out = [];
        let run = null;
        (Array.isArray(hours) ? hours : []).forEach((h) => {
            if (!h || h[key] === null || h[key] === undefined || !Number.isFinite(h.t)) { run = null; return; }
            if (!run || h.t - run[run.length - 1].t !== HOUR) { run = []; out.push(run); }
            run.push(h);
        });
        return out;
    }

    // the path of one value as steps over the lane: x runs from 0 to 1000 across the timeline, y from 100 (0 %) to 0
    // (100 %). Each hour is one flat step, because one average stands for the whole hour; a gap ends the shape.
    // The hour that is still going ends at now, so nothing is drawn for time that has not passed yet.
    // area: closed shapes for filling, line: the top edge only
    function paths(hours, key, from, span, now) {
        const end = Number.isFinite(now) ? now : Infinity;
        const x = (t) => Math.max(0, Math.min(1000, ((t - from) / span) * 1000));
        const y = (v) => (100 - Math.max(0, Math.min(100, v))).toFixed(1);
        let area = '', line = '';
        runs(hours, key).forEach((run) => {
            let top = '';
            run.forEach((h) => {
                const l = x(h.t), r = x(Math.min(h.t + HOUR, end));
                if (r <= l) return;
                area += (top ? ` V${y(h[key])}` : `M${l.toFixed(2)} 100 V${y(h[key])}`) + ` H${r.toFixed(2)}`;
                top += (top ? ` V${y(h[key])}` : `M${l.toFixed(2)} ${y(h[key])}`) + ` H${r.toFixed(2)}`;
            });
            if (!top) return;
            area += ` V100 Z `;
            line += top + ' ';
        });
        return { area: area.trim(), line: line.trim() };
    }

    // the hour that holds a moment, or null when nothing was saved then
    function hourAt(hours, t) {
        const start = Math.floor(t / HOUR) * HOUR;
        return (Array.isArray(hours) ? hours : []).find((h) => h && h.t === start) || null;
    }

    // the abnormal stretches of one lane in [from, now], from the incidents: [{ a, b, inc }] oldest first
    function marks(list, lane, from, now, endOf) {
        return (Array.isArray(list) ? list : []).filter((inc) => laneOf(inc) === lane).map((inc) => {
            const open = Date.parse(inc.opened_at), end = endOf(inc, now);
            return { a: Math.max(open, from), b: Math.min(Number.isFinite(end) ? end : now, now), inc };
        }).filter((m) => Number.isFinite(m.a) && m.b > from && m.b >= m.a).sort((p, q) => p.a - q.a);
    }

    // the stretch of up to 24 hours the playback loads for a clicked moment: the moment in the middle where it can be,
    // never past now and never older than the server keeps. null when the moment cannot be played back
    function playWindow(at, now) {
        if (!Number.isFinite(at) || !Number.isFinite(now) || at > now) return null;
        const oldest = now - PLAY_AGE_MS + PLAY_EDGE_MS;
        if (at < oldest) return null;
        let to = Math.min(now, at + PLAY_SPAN_MS / 2);
        let from = to - PLAY_SPAN_MS;
        if (from < oldest) { from = oldest; to = Math.min(now, from + PLAY_SPAN_MS); }
        return { from: Math.floor(from), to: Math.floor(to) };
    }

    return { laneOf, runs, paths, hourAt, marks, playWindow, LANES, NAME, HOUR, PLAY_AGE_MS };
})();
// <Jun Kai end>
