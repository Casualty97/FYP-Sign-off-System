// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What is recorded about how an incident ended: the fixes that ran on it (the start, its answer, and the check after it)
// and how it closed. The fault emails (faultMail.js) and the Maintenance page (through routes.js) both read it here, so
// they go by the same rules.
const fixes = require('./fixes');

const detailOf = (event) => (event && event.detail) || {};
const ms = (value) => (value ? new Date(value).getTime() : NaN);

// the events in the order they were written: the ids only go up, so a changed PC clock cannot move them
const inOrder = (events) => events.slice().sort((a, b) => a.id - b.id);

// Every run of a fix in these events, each with what is recorded about it. check is 'passed' or 'failed' only when the
// check after that run says so, else 'unknown'; started is null when no result of the start is recorded, or two that
// differ. The attempt id ties the events of one run together, and events without one count for the run they follow.
function allRuns(mine) {
    const runs = [];
    mine.forEach((event, i) => {
        const fix = detailOf(event);
        if (event.type !== 'fix') return;
        const next = mine.findIndex((other, j) => j > i && other.type === 'fix');
        const about = (type) => mine.filter((other, j) => {
            if (other.type !== type || j < i) return false;
            const attempt = detailOf(other).attempt;
            return fix.attempt && attempt ? attempt === fix.attempt : next < 0 || j < next;
        });
        const answers = about('fix-done');
        const results = answers.map(detailOf);
        const checks = about('fix-verified').map(detailOf);
        const all = (list, ok) => list.length > 0 && list.every((d) => d.ok === ok);
        const bad = checks.find((d) => d.ok === false);
        const started = all(results, true) ? true : all(results, false) ? false : null;
        const message = String((results[results.length - 1] || {}).message || '').replace(/\.$/, '');
        runs.push({
            at: event.at, by: fix.by || null, automatic: fix.automatic === true,
            test: !!fix.test, dryRun: !!fix.dryRun, done: answers[answers.length - 1] || null,
            label: (fixes.FIXES[fix.fix] || {}).label || fix.fix,
            started, message,
            check: bad ? 'failed' : all(checks, true) ? 'passed' : 'unknown',
            answered: bad ? bad.service : null,
            // the start found the kiosk server running and counts that as a good start (serverControl/control.js)
            nothing: /already running/i.test(message)
        });
    });
    return runs;
}

// the real runs: a test or a dry run started nothing
const fixRuns = (mine) => allRuns(mine).filter((run) => !run.test && !run.dryRun);

// The newest fix of an incident for the page, from its newest 'fix', 'fix-done', 'fix-verified' and 'reopened' events, or
// null when none was started.
// began    when it began, the time the fault emails name
// at       when its start answered, or when it began while no answer is recorded
// label    the name of the fix, or null when the event of its beginning is lost
// ok       the start itself went through, null while no answer is recorded. It says nothing about what came after it.
// check    what the check after it found (fixes.fixCheck), or null when none ran
// proof    what is recorded about the newest run: 'passed' or 'failed' (the check after it, or a start that failed),
//          'nothing' (the server was already running, so nothing was started), 'unknown' (no clear result), or null
//          for a test or a dry run. Only 'passed' backs the words "the fix worked".
// earlier  it ran before the incident last opened again, so it says nothing about how the incident ended
function fixRun({ fix = null, done = null, verified = null, reopened = null } = {}) {
    const began = fix || done;
    if (!began) return null;
    const run = allRuns(inOrder([fix, done, verified].filter(Boolean)))[0];
    // the newest answer can still be the one of an older run
    const answer = run ? run.done : done;
    const { label, by, automatic, test, dryRun } = run || { label: null, by: null, automatic: false, test: !!detailOf(done).test, dryRun: !!detailOf(done).dryRun };
    return {
        began: began.at, at: (answer || began).at, label, ok: answer ? !!detailOf(answer).ok : null, by, automatic, test, dryRun,
        check: fixes.fixCheck(answer || began, verified),
        proof: test || dryRun ? null : !run ? 'unknown' : run.nothing ? 'nothing' : run.check === 'unknown' && run.started === false ? 'failed' : run.check,
        earlier: !!reopened && Number(began.id) < Number(reopened.id)
    };
}

// Whether an admin closed the incident by marking it as a false alarm. closing: its 'resolved' event, or nothing when that
// could not be written, because the row is saved first. The mark that closes an incident has the same time as the closing
// (incidents.js), so the row can still tell it.
const closedAsFalseAlarm = (row, closing) => detailOf(closing).reason === 'false-alarm' ||
    (!closing && row.verdict === 'false-alarm' && ms(row.verdict_at) === ms(row.resolved_at));

// How an incident closed, from its row and its newest 'resolved' and 'reopened' events, or null while it is open.
// reason   'quiet' (its alarm stayed off), 'test' (a test incident, which closes after 10 minutes), 'person' (an admin
//          marked it as fixed), 'false-alarm', the reason on the event ('detector-off', 'database-back' and so on), or null
//          when it is not recorded for this closing. The event of an earlier closing has another time than the row.
// from     when the opening that ended there began
function closingOf(row, { resolved = null, reopened = null } = {}) {
    if (!row || row.status !== 'resolved') return null;
    const closing = resolved && ms(resolved.at) === ms(row.resolved_at) ? resolved : null;
    const { auto, by, reason } = detailOf(closing);
    const person = !!row.resolved_by && row.resolved_by !== 'auto';
    // without the event only an incident that was never marked was closed by hand for sure
    const plain = person ? (by || !row.verdict ? 'person' : null) : !auto ? null : fixes.isTest(row) ? 'test' : 'quiet';
    return { reason: closedAsFalseAlarm(row, closing) ? 'false-alarm' : reason || plain, from: reopened ? reopened.at : row.opened_at };
}

module.exports = { fixRuns, fixRun, closedAsFalseAlarm, closingOf, inOrder, detailOf };
// <Jun Kai end>
