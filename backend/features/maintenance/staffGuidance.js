// Owner: Role 3, Jun Kai.
// Turns what the readings from inside the admin and kiosk servers found for one incident (the object that
// serverDiagnosis.js gives) into advice in plain words for the centre staff: what the readings confirm, what is possible
// but not confirmed, what they point away from, what cannot be told and which check would help, and what to do next.
// Fixed rules only: it reads no setting, asks no AI and starts nothing. It gives sentences to read, never anything a
// fix could be run from.
// <Jun Kai start>
const { isTest } = require('../aiops/fixes');

const MAX_LINES = 8;
const MAX_CHARS = 600;

// the causes this file knows, in the order their steps are listed
const KEYS = ['restart', 'blocked', 'pool', 'heap', 'cpuShare', 'memoryShare', 'busy'];
// the causes serverDiagnosis.js checks for each kind of incident: one that is missing was not checked
const EXPECTED = { memory: ['memoryShare', 'heap'], cpu: ['cpuShare', 'busy'], requests: ['pool', 'blocked', 'busy', 'restart'] };

const TITLES = {
    pool: 'Requests waited for a free database connection',
    blocked: 'A server was blocked and could not answer',
    busy: "A server used a full core's worth of CPU over a reading",
    restart: 'A server started or restarted',
    memoryShare: 'The kiosk servers used the memory',
    cpuShare: 'The kiosk servers used the CPU',
    heap: 'A server was close to its own memory limit'
};

const ASK = {
    pool: 'whether requests had to wait for a free database connection',
    blocked: 'whether a server was blocked and could not answer',
    busy: "whether a server used a full core's worth of CPU",
    restart: 'whether a server started or restarted',
    memoryShare: "how much of the PC's memory the two kiosk servers used",
    cpuShare: "how much of the PC's CPU the two kiosk servers used",
    heap: 'whether a server was close to its own memory limit'
};

const PART_1 = 'part 1 of this incident file, "What changed in the 30 minutes before"';
const HISTORY = 'The History on the Operating Hours page says when the kiosk stopped and started, and why.';
const TASK_MANAGER = 'Task Manager shows what is running now, which may differ from the time of the incident.';
const ADVICE_BOX = 'follow the advice shown with this incident';

// the check that would help when the readings cannot answer
const CHECKS = {
    pool: `Look in ${PART_1}, for a database error or a large job just before it (a data export, an archive run).`,
    blocked: `Look in ${PART_1}, for an admin action or an error just before it (a data export, an archive run, a large upload).`,
    busy: `Look in ${PART_1}, for a large job just before it (a data export, an archive run).`,
    restart: `Check the server log (logs folder) for a start or a restart at that time. ${HISTORY}`,
    memoryShare: `Open Task Manager on the server PC and sort by Memory to see which program uses the most. ${TASK_MANAGER}`,
    cpuShare: `Open Task Manager on the server PC and sort by CPU to see which program uses the most. ${TASK_MANAGER}`,
    heap: 'No other record holds this. If the incident opens again, its new readings may show it.',
    other: `Check the server log (logs folder) around that time for a restart, a stop or an error. ${HISTORY}`
};

// explanations the readings from inside the two servers do not measure, so they can neither show them nor rule them out
const POSSIBLE = {
    memory: [
        'Another program on the server PC used memory at the same time, for example a browser with many tabs, Windows Update, a virus scan or the database program (MySQL). ' +
        'The readings from inside the two kiosk servers do not measure other programs.'
    ],
    cpu: [
        'Another program on the server PC used the CPU at the same time, for example Windows Update, a virus scan, a browser left open or the database program (MySQL). ' +
        'The readings from inside the two kiosk servers do not measure other programs.'
    ],
    requests: [
        'The database program (MySQL) was slow or not running by itself. The readings from inside the two kiosk servers do not measure MySQL.',
        'The server PC as a whole was held up: another program kept it busy, it was short of memory, or it went to sleep.',
        'Something these readings do not cover, such as a wrong setting, a missing file or the network.'
    ]
};

// what the staff can do when the readings show a cause. "That finding" is the line with the same name in the list.
const STEPS = {
    restart: 'A server started or restarted at the time that finding gives. Check the server log (logs folder) around that time for the reason: ' +
        `a crash, an update, or a person restarting it. ${HISTORY}`,
    blocked: 'A server stopped answering for a moment. Find out what the server named in that finding was doing at the time it gives: ' +
        `look in ${PART_1}, for an admin action or an error around then (a data export, an archive run, a large upload).`,
    pool: 'Requests had to queue for the database. Find out what used the database at that time: a large data export, an archive run, or many visitors saving at once. ' +
        `Part 1 of this incident file lists the admin actions before it. If a database incident opened at about the same time, ${ADVICE_BOX} too.`,
    heap: 'The server named in that finding was close to its own memory limit. This advice restarts nothing by itself. ' +
        'If it keeps happening, restarting the kiosk application frees that memory: a System Admin can do it by hand with the Restart application button on the Operating Hours page, ' +
        'which only works in Manual mode. It restarts the whole kiosk application, so choose a time when no visitor is using the kiosk.',
    cpuShare: "The two kiosk servers used a large part of the PC's CPU, so the kiosk's own work added to the load. " +
        `Find out what the kiosk was doing at that time: many sign offs at once, a data export or an archive run. Part 1 of this incident file lists the admin actions before it.`,
    memoryShare: "The two kiosk servers held a large part of the PC's memory, so the kiosk's own work added to the load. " +
        `Find out what the kiosk was doing at that time: a data export, an archive run or many photos at once. Part 1 of this incident file lists the admin actions before it.`,
    busy: 'A server was kept fully busy. Find out what the kiosk was doing at that time: many sign offs at once, or a data export. ' +
        'Part 1 of this incident file lists the admin actions before it.'
};

const PROGRAMS = 'for example Windows Update, a virus scan or a browser left open';
const OTHER_CPU = "The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest. " +
    `Open Task Manager on the server PC and sort by CPU to find the program (${PROGRAMS}). ${TASK_MANAGER}`;
const OTHER_CPU_CHECK = "In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU. Some readings are missing or unsure, so this is not certain. " +
    `Check Task Manager on the server PC, sorted by CPU, for another program that uses a lot (${PROGRAMS}). ${TASK_MANAGER}`;
const OTHER_MEMORY_CHECK = "In the readings that were kept, the two kiosk servers held only a small part of the PC's memory. Memory is read once per reading, so a rise between two readings would not show. " +
    `Check Task Manager on the server PC, sorted by Memory, for another program that holds a lot (${PROGRAMS}). ${TASK_MANAGER}`;

const NONE_SEEN = 'The readings show none of the causes they check inside the two kiosk servers. That does not mean nothing was wrong, only that the cause was not found there.';
const NOT_RULED_OUT = 'The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment, so a cause inside them is not ruled out.';
const CANNOT_TELL = 'The readings cannot say for certain what happened inside the two kiosk servers in these minutes, so a cause inside them is not ruled out. ' +
    `Do the checks listed here for what cannot be told, and ${ADVICE_BOX}.`;
// how the last step ends when nothing was seen: it only points at the possible explanations when some are listed
const LOOK_AT_POSSIBLE = `Look at the possible explanations listed here and ${ADVICE_BOX}.`;
const SEE_ADVICE = `For what to do next, ${ADVICE_BOX}.`;

const NO_RULE = 'These findings hold something this advice has no rule for, so it is left out of this advice.';
const NO_RULE_CHECK = 'Read it in the list "Inside the admin and kiosk servers" in this incident file.';
const NO_KIND = 'These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.';

const UNREAD = 'The readings from inside the servers could not be read, so they say nothing about what caused this incident. That is not a sign that nothing was wrong.';
const UNREAD_CHECK = 'Open this incident file again in a few minutes. If the readings still cannot be read, check the server log (logs folder) for an error about them.';
const NOTES = {
    test: 'This is a test incident, so no advice is drawn from the real readings for it.',
    unused: `The readings from inside the servers are not used for this kind of incident, so no advice is drawn from them. For what to do, ${ADVICE_BOX}.`
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sentence = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_CHARS) : '');
// only real sentences, each once, and never a long wall of them
const linesOf = (v) => [...new Set((Array.isArray(v) ? v : []).map(sentence).filter(Boolean))].slice(0, MAX_LINES);

const empty = (state, note = '') => ({ state, note, seen: [], possible: [], against: [], unknown: [], steps: [] });

function unread() {
    const out = empty('unread', UNREAD);
    out.unknown.push({ key: null, text: UNREAD, why: [], check: UNREAD_CHECK });
    out.steps.push({ key: null, text: UNREAD_CHECK });
    return out;
}

function stateOf(diagnosis, incident) {
    if (isTest(incident) || (isObject(diagnosis) && diagnosis.test === true)) return 'test';
    if (!isObject(diagnosis)) return 'unread';
    if (diagnosis.used === false) return 'unused';
    return diagnosis.used === true || Array.isArray(diagnosis.causes) ? 'read' : 'unread';
}

// where one cause belongs. A verdict only counts when its own sentences agree with it: "seen" needs a sentence for it,
// "not seen" needs one against it and none for it. Anything else is not known, whatever the verdict says.
function sortOf(cause, whole) {
    const [forLines, againstLines, unknownLines] = [linesOf(cause.for), linesOf(cause.against), linesOf(cause.unknown)];
    if (cause.verdict === 'seen' && forLines.length) return 'seen';
    if (forLines.length || !againstLines.length) return 'unknown';
    // "not seen" is only firm when no reading was missing and nothing about this cause was unsure
    if (cause.verdict === 'not seen') return whole && !unknownLines.length ? 'against' : 'limited';
    return cause.verdict === 'not seen in the readings kept' ? 'limited' : 'unknown';
}

function read(diagnosis) {
    const out = empty('read');
    const group = Object.prototype.hasOwnProperty.call(EXPECTED, diagnosis.group) ? diagnosis.group : null;
    const given = Array.isArray(diagnosis.causes) ? diagnosis.causes : [];
    const causes = given.filter((c) => isObject(c) && KEYS.includes(c.key));
    // the list of what is missing in the readings: without it nobody can say the readings were whole
    const holes = Array.isArray(diagnosis.unknown) ? diagnosis.unknown : null;
    // whole only when the findings say so themselves and list nothing as missing
    const whole = diagnosis.complete === true && holes !== null && holes.length === 0;
    const sorts = new Map();
    const titleOf = (cause) => sentence(cause.title) || TITLES[cause.key];
    const notKnown = (key, text, why = []) => out.unknown.push({ key, text, why, check: CHECKS[key] });

    for (const key of KEYS) {
        const found = causes.filter((c) => c.key === key);
        if (!found.length) {
            if (group && EXPECTED[group].includes(key)) {
                sorts.set(key, 'unknown');
                notKnown(key, `These findings do not say ${ASK[key]}, so it was not checked.`);
            }
            continue;
        }
        // two answers for one cause cannot both be used, so neither is
        if (found.length > 1) {
            sorts.set(key, 'unknown');
            notKnown(key, `These findings give more than one answer on ${ASK[key]}, so none of them is used.`);
            continue;
        }
        const [cause] = found;
        const sort = sortOf(cause, whole);
        sorts.set(key, sort);
        if (sort === 'seen') {
            out.seen.push({ key, title: titleOf(cause), evidence: linesOf(cause.for) });
            // readings that speak against a cause the others showed are kept beside it, never dropped
            if (linesOf(cause.against).length) out.against.push({ key, title: titleOf(cause), evidence: linesOf(cause.against), limited: true, mixed: true });
        } else if (sort === 'unknown') notKnown(key, `The readings cannot say ${ASK[key]}.`, linesOf(cause.unknown));
        else out.against.push({ key, title: titleOf(cause), evidence: linesOf(cause.against), limited: sort === 'limited', mixed: false });
    }

    if (holes === null) out.unknown.push({ key: null, text: 'These findings do not say whether any readings were missing for this time.', why: [], check: CHECKS.other });
    else if (holes.length) out.unknown.push({ key: null, text: 'Some readings from inside the servers are missing or cannot be used for this time.', why: linesOf(holes), check: CHECKS.other });
    if (!sorts.size) out.unknown.push({ key: null, text: 'These findings name no cause this advice knows, so no advice can be drawn from them. That is not a sign that nothing was wrong.', why: [], check: CHECKS.other });
    // without the kind of incident nobody can say which causes should have been checked
    else if (!group) out.unknown.push({ key: null, text: NO_KIND, why: [], check: CHECKS.other });
    // a cause this file does not know may be one the readings showed, so leaving it out is said, never passed over
    if (given.length > causes.length) out.unknown.push({ key: null, text: NO_RULE, why: [], check: NO_RULE_CHECK });

    const is = (key, sort) => sorts.get(key) === sort;
    // other programs are what the readings do not measure. Once the readings firmly show the two servers used little of
    // the CPU, that is no longer only possible: the step below says it.
    const shown = group === 'cpu' && is('cpuShare', 'against');
    out.possible = (group && !shown ? POSSIBLE[group] : []).map((text) => ({ text }));

    for (const key of KEYS) {
        if (!is(key, 'seen')) continue;
        // a full core and a large share of the CPU lead to the same step, so it is given once
        if (key === 'busy' && is('cpuShare', 'seen')) continue;
        out.steps.push({ key, text: STEPS[key] });
    }
    // little of it was the two servers': look at the other programs. This is only said for an incident about the PC's CPU
    // or memory, where something did use it, and only a firm CPU finding may say the other programs used the rest.
    if (shown) out.steps.push({ key: 'cpuShare', text: OTHER_CPU });
    else if (group === 'cpu' && is('cpuShare', 'limited')) out.steps.push({ key: 'cpuShare', text: OTHER_CPU_CHECK });
    if (group === 'memory' && (is('memoryShare', 'against') || is('memoryShare', 'limited'))) out.steps.push({ key: 'memoryShare', text: OTHER_MEMORY_CHECK });
    if (!out.seen.length) {
        // with anything not known the step says so. Otherwise every cause here was not seen, and that is only called
        // firm when none of them was only "not seen in the readings kept" (which also needs the readings to be whole).
        const firm = [...sorts.values()].every((sort) => sort === 'against');
        const end = out.possible.length ? LOOK_AT_POSSIBLE : SEE_ADVICE;
        out.steps.push({ key: null, text: out.unknown.length ? CANNOT_TELL : `${firm ? NONE_SEEN : NOT_RULED_OUT} ${end}` });
    }
    return out;
}

// diagnosis: what serverDiagnosis.js found (or null when it could not be read). incident: only used to know a test incident.
function guidanceFor(diagnosis, incident = null) {
    try {
        const state = stateOf(diagnosis, incident);
        if (state === 'read') return read(diagnosis);
        return state === 'unread' ? unread() : empty(state, NOTES[state]);
    } catch {
        // findings that cannot even be looked at are treated as not read, so the incident file still opens
        return unread();
    }
}

module.exports = { guidanceFor };
// <Jun Kai end>
