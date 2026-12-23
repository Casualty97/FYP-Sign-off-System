// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What the timeline of an incident records about the fixes that ran on it: the start, its answer, and the check after
// it. The fault emails (faultMail.js) and the incident list (routes.js) both read it here, so they go by the same rules.
const fixes = require('./fixes');

const detailOf = (event) => (event && event.detail && typeof event.detail === 'object' ? event.detail : {});

const haveIds = (events) => events.every((event) => event.id !== null && Number.isFinite(Number(event.id)));

// the events in the order they were written. A changed PC clock cannot move them, because the ids only go up; events
// without one keep the order they came in
function inOrder(events) {
    return haveIds(events) ? events.slice().sort((a, b) => Number(a.id) - Number(b.id)) : events;
}

// The real runs of a fix in these events, each with what is recorded about it. A test or a dry run started nothing.
// check is 'passed' or 'failed' only when the check after that run says so, else 'unknown'; started is null when no
// result of the start is recorded, or two that differ. The attempt id ties the events of one run together, and events
// without one count for the run they follow.
function fixRuns(mine) {
    const runs = [];
    mine.forEach((event, i) => {
        const fix = detailOf(event);
        if (event.type !== 'fix' || fix.test || fix.dryRun) return;
        const next = mine.findIndex((other, j) => j > i && other.type === 'fix');
        const about = (type) => mine.filter((other, j) => {
            if (other.type !== type || j < i) return false;
            const attempt = detailOf(other).attempt;
            return fix.attempt && attempt ? attempt === fix.attempt : next < 0 || j < next;
        }).map(detailOf);
        const results = about('fix-done');
        const checks = about('fix-verified');
        const all = (list, ok) => list.length > 0 && list.every((d) => d.ok === ok);
        const bad = checks.find((d) => d.ok === false);
        const started = all(results, true) ? true : all(results, false) ? false : null;
        const message = String((results[results.length - 1] || {}).message || '').trim().replace(/\.$/, '').slice(0, 200);
        runs.push({
            at: event.at, by: fix.by || null, automatic: fix.automatic === true, readable: !!fix.fix,
            label: (fixes.FIXES[fix.fix] || {}).label || fix.fix,
            started, message,
            check: bad ? 'failed' : all(checks, true) ? 'passed' : 'unknown',
            answered: bad ? bad.service : null,
            // the start found the kiosk server running and counts that as a good start (serverControl/control.js)
            nothing: started === true && /already running/i.test(message)
        });
    });
    return runs;
}

// The newest fix of an incident for the list and the incident card, from its newest 'fix', 'fix-done', 'fix-verified'
// and 'reopened' events, or null when no fix has an answer.
// ok       the start itself went through, as on every incident saved so far. It says nothing about what came after it.
// check    what the check after it found (fixes.fixCheck), or null when none ran
// proof    what is recorded about the newest run: 'passed' or 'failed' (the check after it, or a start that failed),
//          'nothing' (the server was already running, so nothing was started), 'unknown' (no clear result, or
//          details that cannot be read), or null for a test or a dry run. Only 'passed' backs the words "the fix worked".
// earlier  it ran before the incident last opened again, so it says nothing about how the incident ended
function fixRun({ fix = null, done = null, verified = null, reopened = null } = {}) {
    if (!done) return null;
    const by = detailOf(fix);
    const answer = detailOf(done);
    const events = inOrder([fix, done, verified, reopened].filter(Boolean));
    const run = fixRuns(events)[0];
    const began = fix || done;
    const before = (a, b) => (haveIds([a, b]) ? Number(a.id) < Number(b.id) : Date.parse(a.at) < Date.parse(b.at));
    return {
        at: done.at, ok: !!answer.ok, by: by.by || null, automatic: !!by.automatic, test: !!answer.test, dryRun: !!answer.dryRun,
        check: fixes.fixCheck(done, verified),
        proof: answer.test || answer.dryRun ? null : !run || !run.readable ? 'unknown' : run.nothing ? 'nothing' : run.check === 'unknown' && run.started === false ? 'failed' : run.check,
        earlier: !!reopened && before(began, reopened)
    };
}

module.exports = { fixRuns, fixRun, inOrder, detailOf };
// <Jun Kai end>
