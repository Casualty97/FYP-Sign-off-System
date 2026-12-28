// Owner: Role 3, Jun Kai.
// How many sign offs stand behind the tries of a stretch. Every tap on Submit is a row of submission_traces, so one visitor
// whose save failed five times is five rows. The number in the column visit (visitNumbers.js) ties them together until one is
// saved. Only the incident file asks for it (maintenance/impact.js), and it sends the counts and never a number.
// <Jun Kai start>
const { saveState } = require('./saveState');

const VISITS_SQL = 'SELECT id, server, visit FROM submission_traces WHERE received_at BETWEEN ? AND ? AND visit IS NOT NULL';

// Gives each row its number, with the name of its server in front, because two servers that started in the same millisecond give
// the same ones. Without the column, or when it cannot be read, no row has one
async function addVisits(rows, run) {
    if (!rows.length) return;
    const times = rows.map((r) => r.t).sort((a, b) => a - b);
    const visits = new Map((await run(VISITS_SQL, [new Date(times[0]), new Date(times.at(-1))])).map((r) => [r.id, `${r.server} ${r.visit}`]));
    for (const r of rows) r.visit = visits.get(r.id) || null;
}

const runOf = (visit) => visit.split('-')[0];

// { tries, signOffs, sure }. A saved try ends its sign off, so two saved ones are two, also of one person who came twice.
// sure: signOffs is the number itself. Otherwise it is the most there can be: a try without a number, one that ends with "?"
// (a corrected name or email) and one of another start or server can be of a visitor who is counted already, as long as one
// is not saved. waiting: tries that the server knows of and that are not in the rows. others: there are saved ones without a row
function tally(rows, { waiting = 0, others = false } = {}) {
    const saves = new Map();
    let single = 0, loose = waiting;
    for (const r of rows) {
        const saved = saveState(r) === 'saved' ? 1 : 0;
        if (r.visit) saves.set(r.visit, (saves.get(r.visit) || 0) + saved);
        else if (saved) single += 1;
        else loose += 1;
    }
    const visits = [...saves.keys()], open = loose + visits.filter((visit) => !saves.get(visit)).length;
    const signOffs = single + loose + visits.reduce((sum, visit) => sum + Math.max(1, saves.get(visit)), 0);
    const apart = !others && !single && !loose && !visits.some((visit) => visit.endsWith('?')) && new Set(visits.map(runOf)).size === 1;
    return { tries: rows.length + waiting, signOffs, sure: !open || (signOffs === 1 && !others) || apart };
}

// whether every try is a sign off of its own for sure, so the two words mean the same
const each = ({ tries, signOffs, sure }) => sure && signOffs === tries;

module.exports = { addVisits, tally, each, VISITS_SQL };
// <Jun Kai end>
