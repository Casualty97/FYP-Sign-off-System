// Owner: Role 3, Jun Kai.
// Faults of the visitor path check: a step a visitor needs that keeps failing becomes a finding. The anomaly detection
// turns the findings into incidents (detector 'path' in aiops/detectors.js) and the Maintenance page lists them.
// Pure functions with no clock, database or network, unit-tested in tests/unit/maintenanceDetector.test.js.
// <Jun Kai start>
const { clock: sgtTime } = require('../../core/clock');
const { MISSING_TABLE, NO_QUESTIONS } = require('./probes');
const { PHOTO_FAILED } = require('./saveCheck');

// failed runs in a row, and seconds from the first to the last of them, per sensitivity level. High (4) takes 2 runs
// with any gap, so a Check again right after a failed run confirms the fault; Very high (5) alarms at the first one
const STREAK = { 1: 4, 2: 3, 3: 2, 4: 2, 5: 1 };
const SPAN = { 1: 180, 2: 120, 3: 60, 4: 0, 5: 0 };
const DEFAULT_EVERY_SECONDS = 300;
const STALE_GRACE_MS = 30 * 1000;
const HEALTH_SLACK_MS = 60 * 1000;        // a health run that began just after the path run still saw the same database
const HEALTH_MAX_AGE_MS = 15 * 60 * 1000; // an older health run says nothing about the database at that path run

// mail is left out on purpose: the Maintenance page shows it, but it never opens an incident
const RULES = {
    start: {
        title: 'Kiosk start screen not loading',
        what: 'The kiosk start screen (/feedback on this server)',
        means: 'Visitors may see an error instead of the start screen.'
    },
    questions: {
        title: 'Feedback questions not loading',
        what: 'The feedback questions',
        means: 'Visitors may not be able to answer the feedback form.',
        warn: { states: ['warn', 'down'], only: NO_QUESTIONS, title: 'Feedback questions not showing', means: 'The form opens but has no questions to answer.' }
    },
    db: {
        title: 'Feedback may not be saved',
        what: 'The database test (save a row and read it back)',
        means: 'Feedback a visitor sends may not be saved.',
        warn: { states: ['warn'], only: MISSING_TABLE, title: 'Database table missing: run npm run db:migrate', means: 'The check table is missing, so the database part of the check cannot run. Run npm run db:migrate in the project folder.' }
    },
    // any other warning here (the settings turn the test sign off down, or it was not undone) shows on the page only
    save: {
        title: 'Sign offs may not be saved',
        what: 'The save check (a test sign off saved through the real save code, then undone)',
        means: 'A visitor who signs off may get an error.',
        warn: { states: ['warn'], only: PHOTO_FAILED, title: 'Photos cannot be saved', means: 'A visitor with a photo cannot finish the sign off. Without a photo it works.' }
    }
};

// The page on the wall (wallPresence.js) is no step of the check: visitors sign off on the tablets without it. A warning
// at every sensitivity, because the limit comes from how often the page asks, not from a choice. No minutes in the title:
// they would be old as soon as they are saved
const WALL = 'path:fault:wall';
function wallFinding(wall) {
    const at = toMs(wall.lastAt), tree = wall.kind === '3d' ? '3D tree' : '2D tree';
    return {
        step: 'wall',
        severity: 'warn',
        title: 'Wall screen stopped loading its leaves',
        explanation: `The ${tree} page on the wall last loaded its leaves at ${sgtTime(at)} (Singapore time). While it runs it does so at least every 2 minutes, and the kiosk server worked after that. So the page stopped, or it did not get its leaves. It can be closed or frozen, show an earlier year, or be open at the address of the admin server, which does not record it. A sign off does not need it.`,
        evidence: { step: 'wall', state: 'silent', kind: wall.kind, since: new Date(at).toISOString(), summary: `No wall page has loaded its leaves since ${sgtTime(at)}` }
    };
}
// what an open incident of the wall does: a page that has run for 10 minutes closes it, silent and not seen since the opening
// keep it, and while the kiosk is closed, the answer is not known or the page only just started nothing is decided. A wall
// that is not watched any more (nobody uses it, no hours, no tree, switched off) lets it close too
function addWall(wall, { findings, held, still, unread }) {
    const state = wall && wall.state;
    if (state === 'silent') findings.push(wallFinding(wall));
    else if (state === 'not-seen') still.push(WALL);
    else if (['off', 'unused', 'no-tree', 'no-hours'].includes(state)) unread.push(WALL);
    else if (state !== 'running' || wall.young) held.push(WALL);
}

const level = (s) => Math.min(5, Math.max(1, Math.round(Number(s) || 3)));
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text);
function toMs(t) {
    if (t instanceof Date) return t.getTime();
    if (typeof t === 'number') return t;
    return Date.parse(t);
}

// the health check already reported the database down when the path run at `at` failed: the health run with a
// database result closest before that path run (or a minute after it). The newest health run is not enough: after
// an outage it says the database is up again while the path runs from the outage still fail. No `at`: the newest
function healthDbDown(health, at) {
    const runs = Array.isArray(health) ? health : (health && Array.isArray(health.runs) ? health.runs : []);
    const timed = Number.isFinite(at);
    for (let i = runs.length - 1; i >= 0; i--) {
        const runAt = runs[i] ? toMs(runs[i].at) : NaN;
        if (timed && !(runAt <= at + HEALTH_SLACK_MS)) continue;
        const db = runs[i] && Array.isArray(runs[i].results) ? runs[i].results.find((r) => r && r.key === 'database') : null;
        if (!db) continue;
        return timed && at - runAt > HEALTH_MAX_AGE_MS ? false : db.status === 'down';
    }
    return false;
}

// the runs at the end of the list in one of these states; skipped runs were already left out
function streakOf(list, states) {
    let first = null;
    let runs = 0;
    for (let i = list.length - 1; i >= 0 && states.includes(list[i].state); i--) {
        first = list[i];
        runs++;
    }
    return runs ? { runs, since: first.at, spanMs: list[list.length - 1].at - first.at } : null;
}

function finding(key, severity, title, means, streak, last) {
    const summary = cut(String(last.summary || ''), 140);
    const rule = RULES[key];
    const one = streak.runs === 1; // Very high: the first failed run
    return {
        step: key,
        severity,
        title: `${title} (${one ? '1 failed check' : `${streak.runs} checks in a row`})`,
        explanation: `${rule.what} failed the visitor path check ${one ? 'at' : `${streak.runs} times in a row since`} ${sgtTime(streak.since)} (Singapore time). ${means}${summary ? ` Last answer: ${summary}${last.photo ? ` (${last.photo})` : ''}` : ''}`,
        // value: an open incident takes the new title and facts when the count goes up (incidents.js mergeIncident)
        evidence: { step: key, state: last.state, runs: streak.runs, value: streak.runs, unit: one ? 'failed check' : 'checks in a row', since: new Date(streak.since).toISOString(), summary }
    };
}

// path: { runs (last 24 h, oldest first), intervalSeconds, lastRunAt, wall (wallPresence.js, only from the server) }; health: the health recorder's runs
function detectPath({ path, health, now, sensitivity } = {}) {
    const runs = path && Array.isArray(path.runs) ? path.runs : [];
    if (!runs.length) return { findings: [], state: 'no-data', note: 'No visitor path check runs yet', held: ['path:'] };
    const nowMs = Number.isFinite(toMs(now)) ? toMs(now) : Date.now();
    const every = Number(path.intervalSeconds) > 0 ? Number(path.intervalSeconds) : DEFAULT_EVERY_SECONDS;
    const lastAt = toMs(path.lastRunAt || runs[runs.length - 1].at);
    if (!Number.isFinite(lastAt) || nowMs - lastAt > 3 * every * 1000 + STALE_GRACE_MS) {
        return { findings: [], state: 'no-data', note: `The visitor path check has not run lately${Number.isFinite(lastAt) ? ` (last at ${sgtTime(lastAt)})` : ''}`, held: ['path:'] };
    }
    if (runs.length < 2) return { findings: [], state: 'learning', note: `Needs 2 visitor path check runs (has ${runs.length})`, held: ['path:'] };

    const s = level(sensitivity);
    const findings = [];
    const held = [];
    const still = [];  // the newest run failed again, which alone is no alarm: an open incident of that step is not over
    const unread = []; // left to another detector in this check
    for (const key of Object.keys(RULES)) {
        const rule = RULES[key];
        const list = [];
        for (const run of runs) {
            const step = run && Array.isArray(run.steps) ? run.steps.find((x) => x && x.key === key) : null;
            const at = run ? toMs(run.at) : NaN;
            if (!step || !Number.isFinite(at)) continue;
            // a warning about something else (the server's own certificate) does not say how this step is
            const other = rule.warn && step.state === 'warn' && step.summary !== rule.warn.only;
            list.push({ at, state: other ? 'other' : step.state, summary: step.summary, photo: step.detail && step.detail.photo });
        }
        if (!list.length) continue;
        const real = list.filter((x) => x.state !== 'skipped');
        const last = real[real.length - 1];
        if (!last) continue;
        // the database is already an incident of the health check when it is down; one problem, one incident
        if (key === 'db' && healthDbDown(health, last.at)) {
            unread.push('path:fault:db');
            continue;
        }
        const bad = ['down', 'other'].includes(last.state) || (rule.warn && rule.warn.states.includes(last.state));
        // not known this time, for example because an earlier step failed: keep what is open, decide on the next real run
        if (list[list.length - 1].state === 'skipped' || last.state === 'other') {
            if (bad) held.push(`path:fault:${key}`);
            continue;
        }
        const enough = (streak) => streak && streak.runs >= STREAK[s] && streak.spanMs >= SPAN[s] * 1000;
        const down = streakOf(real, ['down']);
        if (enough(down)) {
            findings.push(finding(key, 'critical', rule.title, rule.means, down, last));
            continue;
        }
        const warn = rule.warn ? streakOf(real, rule.warn.states) : null;
        if (enough(warn)) findings.push(finding(key, 'warn', rule.warn.title, rule.warn.means, warn, last));
        else if (bad) still.push(`path:fault:${key}`);
    }
    if (path.wall !== undefined) addWall(path.wall, { findings, held, still, unread });
    return { findings, state: 'ok', note: null, held, still, unread };
}

module.exports = { detectPath, STREAK, SPAN, RULES };
// <Jun Kai end>
