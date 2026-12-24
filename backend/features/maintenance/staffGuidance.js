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
const MAX_TITLE = 120;

// the causes this file knows, in the order their steps are listed
const KEYS = ['restart', 'blocked', 'pool', 'heap', 'cpuShare', 'memoryShare', 'busy'];
// the causes serverDiagnosis.js checks for each kind of incident: one that is missing was not checked
const EXPECTED = { memory: ['memoryShare', 'heap'], cpu: ['cpuShare', 'busy'], requests: ['pool', 'blocked', 'busy', 'restart'] };

const TITLES = {
    pool: 'Requests waited for a free database connection',
    blocked: 'A server was blocked and could not answer',
    busy: "A server used a full core's worth of CPU over a reading",
    restart: 'A server started or restarted',
    memoryShare: "The kiosk servers held a quarter or more of the PC's memory",
    cpuShare: "The kiosk servers used a quarter or more of the PC's CPU in a reading",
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

// Where to look is written once and shared, so the incident file never gives the same check twice.
// Part 1 of the incident file lists admin actions and server log errors, but leaves out exports and some downloads
// (NOISE in incidentFile.js), so those are sent to the Audit Logs page.
const CHANGES = 'Look in part 1 of this incident file, "What changed in the 30 minutes before", for an admin action (a changed setting, an archive run, an upload) ' +
    'or an error from the server logs. Part 1 is a short list of the 30 minutes before this incident last opened, and it leaves out data exports and some downloads: ' +
    'the Audit Logs page, which a System Admin can open, lists those.';
const LOG = 'Check the server log (logs folder) around that time for a restart, a stop or an error. ' +
    'The History on the Operating Hours page says when the kiosk stopped and started, and why.';
// the programmes saved when a CPU or memory incident opened are drawn above the findings, under the names processes.js
// gives them. Only "Node.js (the kiosk)" was matched by process id; a list saved before that check says plain "Node.js"
const SAVED = (by) => `Look first at the line "Busiest programmes ${by} when it opened" above the findings, when this incident file has it: ` +
    'it names the programs that were busiest at that moment, where "Node.js (the kiosk)" means the kiosk\'s own servers and the program that started them, matched by process id and start time, ' +
    'and any other Node.js entry may or may not be the kiosk, because other programs can run on Node.js too.';
const TASK_CPU = 'Then open Task Manager on the server PC and sort by CPU, which shows what uses the CPU now and may differ from the time of the incident.';
const TASK_MEMORY = 'Then open Task Manager on the server PC and sort by Memory, which shows what holds the memory now and may differ from the time of the incident.';
// the adviser box in the incident's panel on the Maintenance page: its two names and its two buttons, with AI off and with AI on
const ADVICE = 'For what to do next, read the box "Advice from rules" or "AI adviser" in the panel of this incident on the Maintenance & Diagnostics page. ' +
    'If the incident is still open and the box has no advice yet, press "Get advice from the rules" or "Ask the AI adviser" in it.';

// the check that would help when the readings cannot answer
const CHECKS = {
    pool: CHANGES,
    blocked: CHANGES,
    busy: CHANGES,
    restart: LOG,
    memoryShare: `${SAVED('by memory')} ${TASK_MEMORY}`,
    cpuShare: `${SAVED('by CPU')} ${TASK_CPU}`,
    heap: 'No other record holds this. If the incident opens again, its new readings may show it.',
    other: LOG
};
// when one of these is seen, its step asks what the kiosk was doing, and the list of changes is where to look
const FROM_CHANGES = ['blocked', 'pool', 'cpuShare', 'memoryShare', 'busy'];

// explanations the readings from inside the two servers do not measure, so they can neither show them nor rule them out
const POSSIBLE = {
    memory: [
        'Another program on the server PC used memory at the same time, for example a browser with many tabs, Windows Update, a virus scan, the database program (MySQL) or the local AI (Ollama). ' +
        'The readings from inside the two kiosk servers do not measure other programs.'
    ],
    cpu: [
        'Another program on the server PC used the CPU at the same time, for example Windows Update, a virus scan, a browser left open, the database program (MySQL) or the local AI (Ollama). ' +
        'The readings from inside the two kiosk servers do not measure other programs.'
    ],
    requests: [
        'The database program (MySQL) was slow or not running by itself. The readings from inside the two kiosk servers do not measure MySQL.',
        'The server PC as a whole was held up: another program kept it busy, it was short of memory, or it went to sleep.',
        'Something these readings do not cover, such as a wrong setting, a missing file or the network.'
    ]
};

// what the staff can do when the readings show a cause. "That finding" is the line with the same name in the list.
// Where to look for it (the server log, the list of changes) is a step of its own, given once after these.
const STEPS = {
    restart: 'A server started again at the time that finding gives. Find out why: a crash, an update, or a person restarting it.',
    byFix: 'The kiosk server started again because the fix of this incident started it. Find out why it had stopped before that: a crash, an update, or a person stopping it.',
    blocked: 'A server stopped answering for a moment. Find out what the server named in that finding was doing at the time it gives, ' +
        'for example an archive run, a data export or a large upload.',
    early: 'The server had stopped answering and was back before the first slow or failed database check of this incident, so that finding does not explain it. ' +
        'Look at the possible explanations listed here.',
    pool: 'Requests had to queue for the database. Find out what used the database at that time: an archive run, a large data export, or many visitors saving at once. ' +
        'If a database incident opened at about the same time, read the advice in the panel of the database incident too.',
    // the same way as RESTART_APP in aiops/playbooks.js, back to Automatic included
    heap: 'The server named in that finding was close to its own memory limit. This advice restarts nothing by itself. ' +
        'If it keeps happening, restarting the kiosk application frees that memory. A System Admin can do it by hand: ' +
        'Operating Hours in the sidebar, switch to Manual, press Restart application, then switch back to Automatic. ' +
        'It restarts the whole kiosk application, so choose a time when no visitor is using the kiosk.',
    cpuShare: "The two kiosk servers used a large part of the PC's CPU, so the kiosk's own work added to the load. " +
        'Find out what the kiosk was doing at that time: many sign offs at once, a data export or an archive run.',
    memoryShare: "The two kiosk servers held a large part of the PC's memory, so the kiosk's own work added to the load. " +
        'Find out what the kiosk was doing at that time: a data export, an archive run or many photos at once.',
    // the finding is CPU time of one server process over one reading, so the step says no more than that
    busy: "A server named in that finding used about a full core's worth of CPU over a reading, all its threads together. " +
        "Node.js runs a server's JavaScript on one thread, so a server near a full core can answer slowly even when the PC has idle cores. " +
        'The reading alone does not show how busy the whole PC was, or that this caused the incident. ' +
        'Find out what the kiosk was doing at that time: many sign offs at once, or a data export.'
};

// what the memory step adds: other programs are only named when neither server's memory went up
const TREND = {
    flat: " Neither server's memory went up in these readings, so look for another program that took more memory at that time too.",
    rose: ' Start with the server whose memory that finding says went up.'
};

// the other programs can be the kiosk's own database or local AI, which are not the two kiosk servers
const PROGRAMS = "That can be the kiosk's own database (MySQL) or the local AI (Ollama), or a program that is not part of the kiosk, " +
    'such as Windows Update, a virus scan or a browser left open.';
const OTHER_CPU = "The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest. " +
    `${PROGRAMS} ${SAVED('by CPU')} ${TASK_CPU}`;
const OTHER_CPU_CHECK = "In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU. Some readings are missing or unsure, so this is not certain. " +
    `Check whether another program used the CPU. ${SAVED('by CPU')} ${TASK_CPU}`;
const OTHER_MEMORY_CHECK = "In the readings that were kept, the two kiosk servers held only a small part of the PC's memory. Memory is read once per reading, so a rise between two readings would not show. " +
    `Check whether another program held the memory. ${SAVED('by memory')} ${TASK_MEMORY}`;

const NONE_SEEN = 'The readings show none of the causes they check inside the two kiosk servers. That does not mean nothing was wrong, only that the cause was not found there.';
const NOT_RULED_OUT = 'The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment, so a cause inside them is not ruled out.';
const CANNOT_TELL = 'The readings cannot say for certain what happened inside the two kiosk servers in these minutes, so a cause inside them is not ruled out. ' +
    'Do the checks listed here for what cannot be told.';
// the last step only points at the possible explanations when some are listed
const LOOK_AT_POSSIBLE = 'Look at the possible explanations listed here.';

const NO_RULE = 'These findings hold something this advice has no rule for, so it is left out of this advice.';
const NO_RULE_CHECK = 'Read it in the list "Inside the admin and kiosk servers" in this incident file.';
const NO_KIND = 'These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.';

// said for every kind of findings that cannot be used. The incident file itself says when the readings could not be read.
const UNREAD = 'This advice had no findings it could use, so it says nothing about what caused this incident. That is not a sign that nothing was wrong.';
const UNREAD_CHECK = 'Open this incident file again in a few minutes. If the advice still has no findings to use, check the server log (logs folder) for an error about the readings.';
const NOTES = {
    test: 'This is a test incident, so no advice is drawn from the real readings for it.',
    unused: `The readings from inside the servers are not used for this kind of incident, so no advice is drawn from them. ${ADVICE}`
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// a real list of sentences: anything else in its place cannot be trusted to be empty
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
// a long text is cut at the end of a word, with three dots to show that it goes on
function cut(v, max) {
    const text = typeof v === 'string' ? v.trim() : '';
    if (text.length <= max) return text;
    const head = text.slice(0, max - 3);
    const space = text[max - 3] === ' ' ? head.length : head.lastIndexOf(' ');
    return `${(space > 0 ? head.slice(0, space) : head).trimEnd()}...`;
}
const sentence = (v) => cut(v, MAX_CHARS);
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
    // a list that is missing or holds something that is not a sentence cannot be read as "nothing for it" or "nothing unsure"
    if (!strings(cause.for) || !strings(cause.unknown)) return 'unknown';
    // "not seen" is only firm when no reading was missing and nothing about this cause was unsure
    if (cause.verdict === 'not seen') return whole && !unknownLines.length ? 'against' : 'limited';
    return cause.verdict === 'not seen in the readings kept' ? 'limited' : 'unknown';
}

function read(diagnosis) {
    const out = empty('read');
    // the kind of incident must be the plain word itself: a list holding the word is not one
    const group = typeof diagnosis.group === 'string' && Object.prototype.hasOwnProperty.call(EXPECTED, diagnosis.group) ? diagnosis.group : null;
    const given = Array.isArray(diagnosis.causes) ? diagnosis.causes : [];
    const causes = given.filter((c) => isObject(c) && KEYS.includes(c.key));
    // the list of what is missing in the readings: without it nobody can say the readings were whole
    const holes = Array.isArray(diagnosis.unknown) ? diagnosis.unknown : null;
    // whole only when the findings say so themselves and list nothing as missing
    const whole = diagnosis.complete === true && holes !== null && holes.length === 0;
    const sorts = new Map();
    // the name the findings give, tidied and kept short, or the name this file knows when they give none
    const titleOf = (cause) => cut(cause.title, MAX_TITLE) || TITLES[cause.key];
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
        const [cause] = causes.filter((c) => c.key === key);
        const text = key === 'restart' && cause.byFix === true ? STEPS.byFix : key === 'blocked' && cause.early === true ? STEPS.early : STEPS[key];
        out.steps.push({ key, text: text + ((key === 'memoryShare' && Object.hasOwn(TREND, String(cause.trend)) && TREND[cause.trend]) || '') });
    }
    // where to look for what those steps ask is given once, however many causes share it
    if (is('restart', 'seen')) out.steps.push({ key: 'log', text: LOG });
    if (FROM_CHANGES.some((key) => is(key, 'seen'))) out.steps.push({ key: 'changes', text: CHANGES });
    // little of it was the two servers': look at the other programs. This is only said for an incident about the PC's CPU
    // or memory, where something did use it, and only a firm CPU finding may say the other programs used the rest.
    if (shown) out.steps.push({ key: 'cpuShare', text: OTHER_CPU });
    else if (group === 'cpu' && is('cpuShare', 'limited')) out.steps.push({ key: 'cpuShare', text: OTHER_CPU_CHECK });
    if (group === 'memory' && (is('memoryShare', 'against') || is('memoryShare', 'limited'))) out.steps.push({ key: 'memoryShare', text: OTHER_MEMORY_CHECK });
    if (!out.seen.length) {
        // with anything not known the step says so. Otherwise every cause here was not seen, and that is only called
        // firm when none of them was only "not seen in the readings kept" (which also needs the readings to be whole).
        const firm = [...sorts.values()].every((sort) => sort === 'against');
        const none = `${firm ? NONE_SEEN : NOT_RULED_OUT}${out.possible.length ? ` ${LOOK_AT_POSSIBLE}` : ''}`;
        out.steps.push({ key: null, text: `${out.unknown.length ? CANNOT_TELL : none} ${ADVICE}` });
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
