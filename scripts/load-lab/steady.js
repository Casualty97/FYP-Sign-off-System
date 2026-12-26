// Owner: Role 3, Jun Kai.
// What a longer load lab run has to show besides its speed: that every accepted sign off is in the database exactly
// once, that the times and the memory do not climb while the load stays the same, how slow the slowest 1% was, and
// whether the whole PC was busy (then the numbers show the limit of that PC). No database and no server here, so the
// unit tests can run it.
// <Jun Kai start>
const { percentile, MIN_P50_SAMPLES } = require('./lab');

const MIN_P99_SAMPLES = 500; // the same rule as the p95 at 100: five slower ones stand above it

// the slowest 1% of a round, or null with how many there were
function tail(totals) {
    const n = totals.filter(Number.isFinite).length;
    return { n, p99: n >= MIN_P99_SAMPLES ? percentile(totals, 0.99) : null, max: percentile(totals, 1) };
}

// The first and the last third of a round next to each other, by when a sign off was accepted (doneAt). A round where both are alike held its speed.
function overTime({ visitors, samples, startedAt, endedAt }) {
    const third = (endedAt - startedAt) / 3;
    const part = (from, to) => {
        const times = visitors.filter((v) => v.doneAt >= from && v.doneAt <= to).map((v) => v.ms.total);
        const memory = samples.filter((s) => s.t >= from && s.t <= to && Number.isFinite(s.rssMb)).map((s) => s.rssMb);
        return { n: times.length, p50: times.length >= MIN_P50_SAMPLES ? percentile(times, 0.5) : null, memoryMb: percentile(memory, 0.5) };
    };
    return { first: part(startedAt, startedAt + third), last: part(endedAt - third, endedAt) };
}

// The answers the tablets got against the rows in the database. visitors: every visitor of the run ({ ok, name });
// rows: one for each feedback row of the run ({ name, feedbackId, answers, photos }), a visitor without one has no
// feedbackId. answersSent is how many answers each visitor sent.
function rowsCheck({ visitors, rows, answersSent }) {
    const saved = new Map();
    for (const r of rows) if (r.feedbackId) saved.set(r.name, [...(saved.get(r.name) || []), r]);
    const known = new Set(visitors.map((v) => v.name));
    const accepted = visitors.filter((v) => v.ok);
    const count = (list, test) => list.filter(test).length;
    const out = {
        accepted: accepted.length,
        rows: rows.filter((r) => r.feedbackId).length,
        lost: count(accepted, (v) => !saved.has(v.name)),
        double: count([...saved.values()], (list) => list.length > 1),
        incomplete: count([...saved.values()].flat(), (r) => Number(r.answers) !== answersSent || !Number(r.photos)),
        strangers: count([...saved.keys()], (name) => !known.has(name)),
        // saved although the tablet got an error or no answer: no row is wrong, but that visitor was told it failed
        savedButNotTold: count(visitors, (v) => !v.ok && saved.has(v.name)),
    };
    out.ok = out.accepted > 0 && !out.lost && !out.double && !out.incomplete && !out.strangers;
    return out;
}

// one sentence for the terminal and the report. A check that did not run never reads as a pass
function rowsLine(check) {
    if (!check) return 'Rows against answers: not checked, because the run stopped before the end.';
    if (check.error) return `Rows against answers: could not be read (${check.error}).`;
    if (!check.accepted) return 'Rows against answers: no sign off was accepted, so there is nothing to compare.';
    const line = `Rows against answers: ${check.accepted} sign offs were accepted and ${check.rows} feedback rows are in the database. Lost ${check.lost}, saved twice ${check.double}, incomplete ${check.incomplete}, unknown ${check.strangers}.`;
    return check.savedButNotTold ? `${line} ${check.savedButNotTold} more were saved although the tablet was not told so.` : line;
}

// How busy the whole PC was between two readings of os.cpus(), in percent of all cores together
function cpuShare(before, after) {
    const sum = (cpus) => cpus.reduce((t, c) => {
        const all = Object.values(c.times).reduce((a, b) => a + b, 0);
        return { all: t.all + all, idle: t.idle + c.times.idle };
    }, { all: 0, idle: 0 });
    const a = sum(before);
    const b = sum(after);
    const all = b.all - a.all;
    return all > 0 ? Math.round((1 - (b.idle - a.idle) / all) * 1000) / 10 : null;
}

// the readings of the whole PC during one round: typical and highest processor use, and the least free memory
function pcLoad(readings, from, to) {
    const own = readings.filter((r) => r.t >= from && r.t <= to);
    const cpu = own.map((r) => r.cpu).filter(Number.isFinite);
    const free = own.map((r) => r.freeMb).filter(Number.isFinite);
    return { readings: own.length, cpuTypical: percentile(cpu, 0.5), cpuPeak: percentile(cpu, 1), freeMbLowest: percentile(free, 0) };
}

module.exports = { MIN_P99_SAMPLES, tail, overTime, rowsCheck, rowsLine, cpuShare, pcLoad };
// <Jun Kai end>
