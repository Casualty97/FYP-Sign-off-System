// Owner: Role 3, Jun Kai.
// How many sign offs stand behind the tries of a stretch. Every tap on Submit is a row of submission_traces, so one visitor
// whose save failed five times is five rows. The number in the column visit (visitNumbers.js) ties them together until one is
// saved. Only the incident file asks for it (maintenance/impact.js), and it sends the counts and never a number.
// <Jun Kai start>
const { saveState } = require('./saveState');
const { firstOf } = require('./visitNumbers');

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
const countOf = (visit) => parseInt(visit.split('-')[1], 10);

// { tries, signOffs, sure }. A saved try ends its sign off, so two saved ones are two, also of one person who came twice.
// sure: signOffs is the number itself. Otherwise it is the most there can be: a try without a number, one that ends with "?"
// (visitNumbers.js) and one of another start or server can be of a visitor who is counted already, as long as one is not saved. waiting: tries that the server knows of and that are not in the rows. others: there are saved ones without a row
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

// Of the sign offs in rows that were not saved there: { sure, most }, how many were saved later. after: the saved tries from after
// the rows. Sure is one with the same number, and one whose number names the same first one (firstOf in visitNumbers.js): the same
// name and email count as the same visitor. most: also the ones that can be of a visitor who is left. Those are the ones of
// others (saved without a row), without a number or with "?", of another start or server, and every one when a try in rows has no
// number or waits to be written. One left with "??" can be behind each of them, and one with "?" can have an earlier number:
// two pages were open, and the visitor went back to the first
function savedLater(rows, after, { others = 0, waiting = 0 } = {}) {
    const done = new Set(rows.filter((r) => saveState(r) === 'saved').map((r) => r.visit)), failed = rows.filter((r) => saveState(r) !== 'saved');
    const open = new Set(failed.map((r) => r.visit).filter((visit) => visit && !done.has(visit))), nameless = waiting + failed.filter((r) => !r.visit).length;
    const firsts = new Map([...open].reverse().map((one) => [firstOf(one), one])), among = (visit) => visit && (open.has(visit) ? visit : firsts.get(firstOf(visit)));
    const found = new Set(after.map((r) => among(r.visit)).filter(Boolean)), left = [...open].filter((one) => !found.has(one));
    const runs = new Set(left.map(runOf)), unnamed = left.some((one) => one.endsWith('??')), newest = left.reduce((most, one) => (one.endsWith('?') ? Math.max(most, countOf(one)) : most), 0);
    const canBe = (visit) => nameless || !visit || visit.endsWith('?') || unnamed || runs.size > 1 || !runs.has(runOf(visit)) || countOf(visit) < newest;
    const maybe = others + after.filter(({ visit }) => !among(visit) && canBe(visit)).length;
    return { sure: found.size, most: found.size + Math.min(maybe, left.length + nameless) };
}

// whether every try is a sign off of its own for sure, so the two words mean the same
const each = ({ tries, signOffs, sure }) => sure && signOffs === tries;

module.exports = { addVisits, tally, savedLater, each, VISITS_SQL };
// <Jun Kai end>
