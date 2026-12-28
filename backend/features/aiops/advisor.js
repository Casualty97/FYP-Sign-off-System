// Owner: Role 3, Jun Kai.
// AIOps part 2, the advisor. For an open incident it asks the local LLM (Ollama, JSON mode) for the likely causes and
// ONE next step from a fixed list, using only that incident's own evidence: its numbers, its timeline and up to three
// earlier resolved incidents of the same kind that no admin marked "False alarm" or "Not useful" (how the advice
// learns from the verdicts). It
// never runs anything: the step is a suggestion for the admin. When Ollama is off, too slow or answers nonsense,
// rule-based advice is given instead. Each answer is kept as an 'advice' event on the incident's timeline.
// Its own switch (advisor.enabled) in the incident settings; Anomaly detection off does not touch it. With Local AI
// models off (localAi) it never asks Ollama and gives the rule-based advice.
// <Jun Kai/> The switches only decide whether Ollama may be asked, read right before the call and again when the answer
// comes back; rule advice is written whatever they say.
// <Jun Kai start>
const { shapeOf, hoursText, levelsText, riseSpan } = require('./detectors');
const { pathCase } = require('./playbooks');
const mailAccount = require('../email/state');

const ACTIONS = {
    none: 'Nothing to do yet: keep an eye on it',
    // the key is kept because saved incidents use it; the busy program may be the kiosk, its database or a backup
    'close-heavy-apps': 'Look at which programs use the most CPU or memory on the server PC, and ask IT about any you do not know',
    'restart-kiosk-server': 'Restart the kiosk server (Operating Hours page)',
    'check-mysql': 'Check that the MySQL service is running (Windows Services)',
    'free-disk-space': 'Free disk space on the server PC (old files, the recycle bin, other programs)',
    'run-archive-now': 'Archive old visitor records and their photos (Visitor Data Archive page)',
    'check-mail-login': 'Check the mail account (Mail Account page)',
    'check-tablet': 'Check the tablet: power, Wi-Fi and the kiosk page',
    'review-server-log': 'Read the server log lines around the error (logs folder)',
    'check-visitor-path': 'Test the failed step of the visitor path again (Maintenance & Diagnostics page) and read the server log'
};
const LIKELIHOOD = ['high', 'medium', 'low'];
const MAX = { summary: 400, cause: 200, why: 300, causes: 3, examples: 3, points: 12, events: 12, text: 300 };
const TIMEOUT_MS = 120 * 1000;      // a 3B model on a CPU can take a minute
const AGAIN_AFTER_MS = 30 * 1000;   // "Ask again" for one incident at most this often
const WATCH_MS = 2 * 1000;          // <Jun Kai/> how often a running question checks that AI is still allowed
const ADVISED = new Set(['opened', 'reopened', 'severity']); // events after which an incident needs (new) advice
const LOCAL_AI_OFF = 'AI is switched off on the AI Settings page'; // <Jun Kai/>
// <Jun Kai start>
const ADVISOR_OFF = 'The AI adviser is switched off';
const OFF_DURING = 'AI was switched off while the model was answering, so its answer was not used';
// <Jun Kai end>

const cut = (value, max) => String(value === null || value === undefined ? '' : value).slice(0, max);

// The incident's evidence without the long point list: numbers, short texts and the last values of the line
function evidenceOf(incident) {
    const evidence = incident && incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {};
    const out = {};
    for (const [key, value] of Object.entries(evidence)) {
        if (key === 'points') continue;
        if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
        else if (typeof value === 'string') out[key] = cut(value, MAX.text);
        else if (Array.isArray(value)) out[key] = value.slice(0, 10).map((v) => (v && typeof v === 'object' ? cut(JSON.stringify(v), MAX.text) : cut(v, MAX.text)));
    }
    if (Array.isArray(evidence.points)) {
        const values = evidence.points.map((p) => (p && typeof p.v === 'number' ? p.v : null)).filter((v) => v !== null);
        if (values.length) out.lastValues = values.slice(-MAX.points);
    }
    return out;
}

// What the recorded history says about incidents of this kind (the investigation of maintenance/evidence.js), cut
// down for the model. The statistics pick the patterns and count them; the model only puts them into words
function historyOf(report) {
    // skipped: the history was not read (the database was slow, investigation.js), so the model gets no history part
    if (!report || typeof report !== 'object' || !report.state || report.state === 'skipped') return null;
    // the counts are per grouped episode, not per incident (evidence.js episodesOf), and the model is told so
    const out = {
        checked: report.state, episodesOfThisKind: report.episodes, incidentsInThem: report.incidents,
        episodeMeans: `incidents of this kind within ${Number(report.groupMinutes) || 30} minutes of each other count as one episode`, normalMoments: report.normal
    };
    if (report.state === 'not-enough-history') {
        const need = report.need || {};
        return { ...out, note: `Too little history to look for patterns yet (it needs ${need.episodes} episodes and ${need.normal} normal moments).` };
    }
    const share = (part) => (part ? `${part.yes} of ${part.yes + part.no}` : 'not counted');
    // only a condition seen more often before these incidents that was there at this one too may be a possible cause.
    // A less often one, one that was missing here and one not recorded here are only counted
    const found = (Array.isArray(report.factors) ? report.factors : []).filter((f) => f && f.finding);
    // a control that failed or could not be made leaves no pattern to offer (reportFor already demotes them; this
    // keeps a report from anywhere else to the same rule)
    const c = report.control;
    const distrusted = Boolean(c) && c.trusted !== true;
    const fits = distrusted ? [] : found.filter((f) => f.more !== false && f.here === true);
    // the checks behind each pattern go along too, so the model can tell a strong pattern from a weak one
    const partOf = (p) => ({ beforeEpisodes: share(p && p.incidents), atNormalMoments: share(p && p.normal) });
    out.patterns = fits.slice(0, MAX.causes).map((f) => ({
        key: f.key,
        condition: cut(f.text, MAX.text),
        direction: 'more often before incidents',
        beforeEpisodes: share(f.all && f.all.incidents),
        atNormalMoments: share(f.all && f.all.normal),
        olderPart: partOf(f.older),
        newerPart: partOf(f.newer),
        chance: typeof f.p === 'number' ? Number(f.p.toPrecision(2)) : null,
        timeOfDayCheck: f.guard && f.guard.result ? f.guard.result : 'not-checked'
    }));
    out.otherPatterns = found.length - fits.length;
    if (typeof report.tests === 'number') out.conditionsCompared = report.tests;
    if (c && typeof c.ran === 'number') out.control = { shuffledRuns: c.ran, runsThatFoundAPattern: c.runsWithAPass, trusted: c.trusted };
    return out;
}

// the rules for the history part of the prompt; only sent when there is a history check
const HISTORY_RULES = [
    'history: what the recorded history shows about incidents of this kind. It was counted, not guessed. Each entry in',
    'history.patterns is a condition that came before these incidents more often than at normal moments, in both the older',
    'and the newer part of the history, and that was there at this incident too. It does not prove that the condition causes',
    'the incident. You may give it as a possible cause, with its two counts (for example "seen before 11 of 18 episodes,',
    'against 88 of 2747 normal moments"). The counts are per episode, not per incident: history.episodeMeans says which',
    'incidents count as one episode. Never name any other condition from the history as a cause. When checked is not',
    '"findings" or history.patterns is empty, do not claim the history shows a cause.',
    'Each pattern also carries its checks: olderPart and newerPart are the same two counts in each half of the history,',
    'chance is how likely a split this uneven is by luck (smaller is stronger; it already passed a limit made stricter for',
    'conditionsCompared conditions), and timeOfDayCheck "holds" means it still shows inside each part of the day with',
    'enough history ("not-checked" means that check is missing, so call the pattern weak). history.control is the same',
    'counting on random moments at the same times of day; patterns are only sent when it passed. Conditions that only',
    'look like a pattern so far are never sent. Use these checks only to say how strong a pattern is,',
    'never to add a cause, and copy numbers exactly.'
];

// What the model is told: who it helps, the answer shape, the step list, and the incident as JSON. Only the
// incident's own data goes in (no visitor records); everything stays on this PC (Ollama runs locally).
// history: the shape historyOf() gives, or null
function buildPrompt(incident, events = [], examples = [], history = null) {
    const steps = Object.entries(ACTIONS).map(([key, text]) => `- ${key}: ${text}`).join('\n');
    const system = [
        'You help the administrator of a visitor sign-off kiosk at a polytechnic: a Node.js server and a kiosk server on one',
        'Windows PC that hibernates at night, a MySQL database, and tablets that show the kiosk page. Statistical detectors',
        'found the incident below. Answer with JSON only, in exactly this shape:',
        '{"summary": "...", "causes": [{"cause": "...", "likelihood": "high|medium|low"}], "action": "...", "why": "..."}',
        'summary: one or two plain sentences on what is happening. causes: at most 3 likely reasons for the problem, the most',
        'likely first; a cause is never one of the steps below.',
        'action: exactly one key from this list:',
        steps,
        'why: one sentence on why that step comes first. Use only the facts given. Do not invent numbers, names or events.',
        'Never tell anyone to close, end or stop a program or a service: the busy one may be the kiosk, its database or a backup.',
        'Plain English for a non-technical admin, no markdown.',
        ...(history ? HISTORY_RULES : [])
    ].join('\n');
    const facts = {
        incident: {
            detector: incident.detector, kind: incident.kind, subject: incident.subject, severity: incident.severity,
            status: incident.status, title: cut(incident.title, MAX.text), explanation: cut(incident.explanation, 600),
            openedAt: incident.opened_at, lastSeenAt: incident.last_seen_at, occurrences: incident.occurrences,
            evidence: evidenceOf(incident)
        },
        timeline: (Array.isArray(events) ? events : []).filter((e) => e && e.type !== 'advice' && e.type !== 'guide').slice(-MAX.events)
            .map((e) => ({ at: e.at, type: e.type })),
        earlierIncidents: (Array.isArray(examples) ? examples : []).slice(0, MAX.examples).map((e) => ({
            title: cut(e.title, MAX.text), resolvedAt: e.resolved_at, resolvedBy: e.resolved_by === 'auto' ? 'closed automatically, cause not recorded' : 'by an admin',
            note: e.resolve_note ? cut(e.resolve_note, MAX.text) : null
        })),
        ...(history ? { history } : {})
    };
    return { system, user: JSON.stringify(facts) };
}

// small models sometimes copy a step from the list into the causes ("close-heavy-apps: Close programs ...")
const STEP_TEXTS = Object.values(ACTIONS).map((t) => t.toLowerCase());
function isStep(text) {
    const lower = String(text).trim().toLowerCase();
    return Object.keys(ACTIONS).some((key) => lower === key || lower.startsWith(`${key}:`) || lower.startsWith(`${key} `)) || STEP_TEXTS.some((t) => lower.endsWith(t));
}

// The evidence ranks, the model only explains: a cause may stay "high" only when it names a pattern the history check
// found (history.patterns); any other "high" is lowered to "medium". Causes that name a pattern come first.
const plainOf = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/ +/g, ' ').trim();
const MIN_MATCH = 12;
function namesPattern(cause, history) {
    const text = plainOf(cause);
    const patterns = history && Array.isArray(history.patterns) ? history.patterns : [];
    return patterns.some((p) => {
        const condition = plainOf(p && p.condition);
        if (condition.length < MIN_MATCH || text.length < MIN_MATCH) return false;
        // a cause inside the pattern must carry most of it, so a common fragment ("in the half hour before") is no match
        return text.includes(condition) || (condition.includes(text) && text.length * 3 >= condition.length * 2);
    });
}
function capLikelihood(advice, history) {
    if (!advice || !Array.isArray(advice.causes)) return advice;
    const causes = advice.causes.map((c) => {
        const fits = namesPattern(c.cause, history);
        return { cause: c, fits, likelihood: c.likelihood === 'high' && !fits ? 'medium' : c.likelihood };
    });
    const ordered = causes.filter((c) => c.fits).concat(causes.filter((c) => !c.fits));
    return { ...advice, causes: ordered.map((c) => ({ ...c.cause, likelihood: c.likelihood })) };
}

// The model's answer, checked: at most 3 causes, an action from the list (anything else becomes "none"), texts cut
// to size, and no "high" for a cause the history did not find (capLikelihood). null when it is not usable advice.
function parseAdvice(raw, history = null) {
    let data = raw;
    if (typeof raw === 'string') {
        try { data = JSON.parse(raw); } catch { return null; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, MAX.summary) : '';
    const causes = (Array.isArray(data.causes) ? data.causes : []).map((c) => {
        const text = typeof c === 'string' ? c : c && typeof c.cause === 'string' ? c.cause : '';
        const level = c && typeof c.likelihood === 'string' ? c.likelihood.trim().toLowerCase() : '';
        return text.trim() ? { cause: text.trim().slice(0, MAX.cause), likelihood: LIKELIHOOD.includes(level) ? level : 'medium' } : null;
    }).filter(Boolean).filter((c) => !isStep(c.cause)).slice(0, MAX.causes);
    if (!summary && !causes.length) return null;
    const key = typeof data.action === 'string' ? data.action.trim() : '';
    const action = Object.hasOwn(ACTIONS, key) ? key : 'none';
    return capLikelihood({ summary, causes, action, why: typeof data.why === 'string' ? data.why.trim().slice(0, MAX.why) : '' }, history);
}

// The rule-based advice with the history's possible causes put first, with both counts (historyOf keeps only the
// conditions seen more often before these incidents that were there at this one)
function withHistory(advice, history) {
    const fits = history && Array.isArray(history.patterns) ? history.patterns : [];
    if (!fits.length) return advice;
    // the condition is cut, never the counts or "a pattern, not proof"
    const causes = fits.map((p) => {
        const tail = `${FROM_HISTORY}${p.beforeEpisodes} episodes, against ${p.atNormalMoments} normal moments). A pattern, not proof`;
        return { cause: cut(p.condition, Math.max(20, MAX.cause - tail.length)) + tail, likelihood: 'medium' };
    });
    return { ...advice, causes: [...causes, ...advice.causes].slice(0, MAX.causes) };
}

// <Jun Kai/> Rule advice saved before the rules stopped saying "high" is shown with the same bar: "medium" at most.
// The rules had nothing for a visitor path fault before and told staff that it needs no action, which was wrong, so
// that saved advice is shown as what it was: no advice
const NO_ACTION_BEFORE = 'This incident needs no action yet.';
const FROM_HISTORY = ': seen more often before incidents like this ('; // a cause that withHistory put first
// incident: the incident this advice belongs to. The words of a rise change while it is open (a climb looks like a jump
// at first), so the rules' advice for one is worked out from its evidence of now, and only what its history found stays
function shownAdvice(detail, incident = null) {
    if (!detail || detail.source !== 'rules' || !Array.isArray(detail.causes)) return detail;
    // the answer of the mail check can change while its incident is open too
    if (incident && (incident.detector === 'drift' || (incident.detector === 'services' && incident.subject === 'email'))) {
        const advice = ruleAdvice(incident);
        const found = detail.causes.filter((c) => c && String(c.cause).includes(FROM_HISTORY));
        return { ...detail, ...advice, causes: [...found, ...advice.causes].slice(0, MAX.causes), actionText: ACTIONS[advice.action] };
    }
    if (detail.summary === NO_ACTION_BEFORE) return { ...detail, summary: 'The built in rules had no advice for this kind of incident at that time.', causes: detail.causes.filter((c) => c && c.cause !== 'A short-lived change'), why: '' };
    return { ...detail, causes: detail.causes.map((c) => (c && c.likelihood === 'high' ? { ...c, likelihood: 'medium' } : c)) };
}

// Advice without the model, from the detector and kind. Its causes are common causes of that kind of incident and
// none of them was checked against this one, so none is "high" ("Most likely"): the same bar as the model's answer,
// where only a pattern the history found may rank a cause high. A cause is "medium" ("Possible") or "low". Where the
// incident's own check says what failed (evidence.summary), the summary follows it.
function savedEvidence(incident) {
    let evidence = incident && incident.evidence;
    if (typeof evidence === 'string') { try { evidence = JSON.parse(evidence); } catch { evidence = null; } }
    return evidence && typeof evidence === 'object' ? evidence : {};
}
const checkSaid = (incident) => String(savedEvidence(incident).summary || '');

// A visitor path fault: what the failed step showed (runner.js, probes.js, saveCheck.js), by step and by down or warning
const PATH_WHY = 'Trying the step again shows whether it still fails.';
const PATH_ADVICE = {
    start: ['The check could not load the start screen of the kiosk.', [['A page or a file of the start screen is missing or cannot be read'], ['The admin server is too busy to answer in time']]],
    db: ['The check could not save a test row in the database and read it back.', [['The database stopped, or does not answer in time'], ['The disk of the server PC is full']]],
    'db:warn': ['The table that the database check writes to is missing, so this step cannot run.', [['The database changes of an update have not been run yet']]],
    questions: ['The check could not load the questions of the feedback form.', [['The admin server or the database did not answer in time'], ['An error in the part of the server that reads the questions']]],
    'questions:warn': ['The feedback form gets an empty list of questions.', [['Every question is switched off or deleted'], ['The questions could not be read from the database']]],
    save: ['The check could not save a test sign off.', [['The database refused a part of the save, or took too long'], ['A table or a column is missing after an update', 'low']]],
    'save:warn': ['The check could not write a file into the folders of the photos. The test sign off itself, without a photo, was saved.', [['The disk of the server PC is full'], ['The kiosk may not write into the folder']]],
    wall: ['The page on the wall stopped loading its leaves. A sign off does not need it.', [['The browser on the wall was closed, or its page is frozen'], ['The page shows an earlier year, or was opened at the address of the admin server']]]
};
function pathAdvice(incident) {
    const known = pathCase(incident);
    return Object.hasOwn(PATH_ADVICE, known) ? PATH_ADVICE[known] : ['A step that visitors need failed its check.', [['The admin server or the database did not answer in time']]];
}

// Memory or disk use that rose: only a climb that goes on may be told as one, with the time from the incident
// The evidence of memory is saved again only when the level goes up, so every summary says for which time it holds
function riseAdvice(advice, incident, subject) {
    const disk = subject === 'disk', name = disk ? 'Disk' : 'Memory', shape = shapeOf(incident);
    const { before, after, hours, ...times } = savedEvidence(incident);
    const span = riseSpan(times);
    if (shape === 'climb') {
        const rising = `${name} use had been rising${Number.isFinite(hours) ? ` for ${hoursText(hours)}` : ''}`;
        const summary = span ? `At ${span[1]}, ${rising.toLowerCase()}.` : `${rising} when these readings were taken.`;
        return disk
            ? advice('run-archive-now', summary, [['Visitor photos and records piling up']], 'An archive frees space without losing records.')
            : advice('restart-kiosk-server', summary, [['A program slowly holding more memory'], ['Many browser tabs or apps left open']], 'A restart gives the memory back if the kiosk server is the one holding it.');
    }
    let summary = `${name} use went up earlier.`;
    if (['step', 'jumps', 'unsure'].includes(shape) && span && Number.isFinite(before) && Number.isFinite(after)) {
        const [low, high] = levelsText(before, after);
        summary = `${name} use went up ${shape === 'step' ? 'suddenly ' : ''}from about ${low} to ${high}${shape === 'jumps' ? ' in more than one jump' : ''} between ${span[0]} and ${span[1]}.`;
    }
    // a rise that may still be a climb gets the cause of a climb as well
    const either = !['step', 'jumps', 'level'].includes(shape);
    return disk
        ? advice('free-disk-space', summary, [['A large file was copied or downloaded'], ['A backup, an export, an archive or an update wrote files'], ...(either ? [['Visitor photos and records piling up']] : [])], 'What was written at that time shows what takes the space.')
        : advice('close-heavy-apps', summary, [['A program was opened on the server PC, or has started a large task'], ['The kiosk had a large task of its own, for example an archive run or a data export'], ...(either ? [['A program slowly holding more memory']] : [])], 'Which program holds the memory shows where to look.');
}
function ruleAdvice(incident) {
    const detector = incident && incident.detector;
    const kind = String((incident && incident.kind) || '');
    const subject = String((incident && incident.subject) || '');
    const advice = (action, summary, causes, why) => ({ summary, causes: causes.map(([cause, low]) => ({ cause, likelihood: low === 'low' ? 'low' : 'medium' })), action, why });
    const said = checkSaid(incident);
    if (detector === 'disk') {
        return kind === 'full'
            ? advice('free-disk-space', 'The disk of the server PC is almost full.', [['Visitor photos and old files have piled up'], ['Other programs or downloads on the same drive']], 'With a full disk the database and the photo uploads start to fail.')
            : advice('run-archive-now', 'The disk is filling up at a steady rate.', [['Visitor photos are added every day'], ['Log or temporary files growing', 'low']], 'An archive moves old visitor records and their photos off the server.');
    }
    if (detector === 'services') {
        if (subject === 'database') {
            return kind === 'slow'
                ? advice('check-mysql', 'The database answers slowly.', [['Another program keeps the PC busy or short of memory'], ['Many saves or a large read at the same moment']], 'Every save waits for the database, so visitors wait longer.')
                : advice('check-mysql', 'The database does not answer.', [['The MySQL service stopped or is starting up'], ['The PC is short of memory or disk']], 'Nothing on the kiosk works without the database.');
        }
        if (subject === 'kiosk') return advice('restart-kiosk-server', 'The kiosk server does not answer.', [['The kiosk server process stopped or hung'], ['Another program took its port', 'low']], 'The wall screens cannot load their pages while it is down. The tablets do not use this server.');
        if (subject === 'email') {
            const { code, words } = mailAccount.ofRow({ status: 'down', summary: said });
            const FILE = {
                gone: [['The settings file of the mail account was deleted, or replaced by a new one'], ['Somebody took the account out on purpose']],
                unreadable: [['The PC lost power or its disk was full while the account was saved'], ['The settings file was changed by hand']],
                incomplete: [['The settings file was changed by hand, and a part of the login is missing']] };
            if (FILE[code]) return advice('check-mail-login', `${words}.`, FILE[code], 'Thank-you emails are not sent until the account is entered again.');
            // checks.js words a refused login and an unreachable server differently, so the summary says which one
            if (/log in/i.test(said)) return advice('check-mail-login', 'The mail account cannot log in.', [['The password or app password changed'], ['The mail provider blocked or locked the account']], 'Thank-you emails are not sent while the login fails.');
            if (/reach/i.test(said)) return advice('check-mail-login', 'The mail server cannot be reached.', [['No internet connection on the server PC'], ['The mail server address or port is wrong or blocked']], 'Thank-you emails are not sent while the mail server cannot be reached.');
            if (/later/i.test(said)) return advice('check-mail-login', 'The mail server asks to try again later.', [['Too many sign ins or emails in a short time'], ['The mail provider has a problem of its own']], 'Thank-you emails are not sent meanwhile.');
            if (/certificate/i.test(said)) return advice('check-mail-login', 'The certificate of the mail server is not accepted.', [['The date or the time of the server PC is wrong'], ['The mail provider changed its certificate']], 'Thank-you emails are not sent while the certificate is not accepted.');
            return advice('check-mail-login', 'The mail check keeps failing.', [['The password or app password changed'], ['No internet connection']], 'Thank-you emails are not sent while the mail check fails.');
        }
        return advice('review-server-log', 'A service check keeps failing.', [['The service stopped']], 'The log shows what failed.');
    }
    if (detector === 'tablets') return advice('check-tablet', kind === 'all-offline' ? 'None of the named tablets is reporting.' : 'A named tablet stopped reporting.', kind === 'all-offline' ? [['The Wi-Fi or the network is down'], ['The server PC changed its address']] : [['The tablet is off, asleep or out of battery'], ['It lost the Wi-Fi'], ['The kiosk page was closed']], 'A tablet that does not report cannot take sign-offs.');
    if (detector === 'logs') return advice('review-server-log', kind === 'burst' ? 'The server is writing many errors at once.' : 'The server wrote a kind of error it never wrote before.', [['A feature failing again and again'], ['The database or a file was not reachable for a moment']], 'The log lines say which part failed.');
    if (detector === 'path') return advice('check-visitor-path', ...pathAdvice(incident), subject === 'wall' ? 'A person has to look at the page on the wall.' : PATH_WHY);
    if (detector === 'drift') return riseAdvice(advice, incident, subject);
    const { baselineKind, since } = savedEvidence(incident);
    if (detector === 'timeOfDay' && baselineKind === 'climb') return advice('close-heavy-apps', `Memory use has climbed since ${since}.`, [['A program slowly holding more memory'], ['The PC needs more memory now than it did then', 'low']], 'Which program holds the memory shows where to look.');
    if (detector === 'spike' || detector === 'timeOfDay') return advice('close-heavy-apps', 'The PC is much busier than usual.', [['Another program running on the server PC'], ['Windows updates or a virus scan'], ['Many visitors at once', 'low']], 'A busy PC makes the kiosk slow for visitors.');
    if (detector === 'test') return advice('none', 'This is a test incident, so it needs no action.', [['Its numbers are made up']], 'It closes by itself.');
    // a kind nobody wrote rules for: nothing is known about it, so it never reads as "nothing to do"
    return advice('none', 'The built in rules do not know this kind of incident, so they cannot say what to do. Ask the team.', [], '');
}

// One question to Ollama's /api/chat in JSON mode; resolves to the parsed advice or throws
// <Jun Kai/> signal: aborts the question early (AI switched off while the model is answering)
async function askOllama({ url, model, prompt, history = null, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, signal = null }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    try {
        const response = await fetchImpl(`${url}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, stream: false, format: 'json', options: { temperature: 0.2 }, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }] }),
            signal: controller.signal
        });
        if (!response.ok) throw new Error(`Ollama answered HTTP ${response.status}${response.status === 404 ? ` (is the model ${model} pulled?)` : ''}`);
        const body = await response.json();
        const advice = parseAdvice(body && body.message ? body.message.content : null, history);
        if (!advice) throw new Error('the model did not answer in the expected shape');
        return advice;
    } catch (error) {
        if (signal && signal.aborted) throw new Error(OFF_DURING);
        throw error.name === 'AbortError' ? new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`) : error;
    } finally {
        clearTimeout(timer);
    }
}

// The queue around it: one incident at a time (Ollama is slow on a CPU), never the same incident twice at once.
// store: the incident store; settings(): the aiops settings; ask(): askOllama (a fake in the tests); history(incident):
// the incident file's investigation for it, or null (no history check unless one is given).
function createAdvisor({ store, settings, history = null, url = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''), ask = askOllama, now = () => Date.now(), aiAllOn = () => require('../aiSettings/store').allOn(), watchMs = WATCH_MS }) {
    const queue = [];
    const askedAt = new Map(); // incident id -> ms of the last question, for "Ask again"
    const state = { busy: null, lastError: null, lastAt: null, lastSource: null, done: 0 };
    const conf = () => {
        const current = settings() || {};
        const advisor = current.advisor || {};
        // <Jun Kai/> localAi: the old switch (kept for old settings files) and the AI Settings switch for all AI features
        const on = advisor.enabled === true, localAi = current.localAi !== false && aiAllOn();
        // mayAsk: whether Ollama may be asked right now
        return { on, localAi, mayAsk: on && localAi, model: advisor.model || 'qwen2.5:3b' };
    };

    async function adviseOne(id) {
        const incident = await store.get(id);
        if (!incident || incident.status === 'resolved') return null;
        const events = await store.events(id);
        const examples = await store.examples(incident.detector, MAX.examples, incident.id);
        let report = null;
        if (history) {
            try { report = await history(incident); } catch (failure) { console.warn(`[aiops] history for incident ${id} could not be read: ${failure.message}`); }
        }
        const facts = historyOf(report);
        const { model, localAi, on } = conf();
        const started = now();
        let advice;
        let source = 'llm';
        let error = null;
        // <Jun Kai start> a switch turned off while the model answers stops the question within watchMs, not after up to 120 s
        const stop = new AbortController();
        const watch = setInterval(() => { if (!conf().mayAsk) stop.abort(); }, watchMs);
        if (watch.unref) watch.unref();
        // <Jun Kai end>
        try {
            // Local AI models or the adviser off: Ollama is not asked at all
            if (!localAi) throw new Error(LOCAL_AI_OFF);
            if (!on) throw new Error(ADVISOR_OFF);
            // capped here too, so every model answer is held to the history whatever asked the model
            const answer = capLikelihood(await ask({ url, model, prompt: buildPrompt(incident, events, examples, facts), history: facts, signal: stop.signal }), facts);
            // a switch turned off during the call (up to 120 s): the answer is dropped and the rules answer instead
            if (!conf().mayAsk) throw new Error(OFF_DURING);
            advice = answer;
        } catch (failure) {
            error = stop.signal.aborted ? OFF_DURING : failure.message;
            advice = withHistory(ruleAdvice(incident), facts);
            source = 'rules';
        } finally {
            clearInterval(watch);
        }
        const detail = { source, model: source === 'llm' ? model : null, ...advice, actionText: ACTIONS[advice.action] || ACTIONS.none, seconds: Math.round((now() - started) / 100) / 10, ...(error ? { fallbackReason: cut(error, 200) } : {}), ...(localAi ? {} : { localAiOff: true }), ...(on ? {} : { advisorOff: true }), ...(error === OFF_DURING ? { offDuring: true } : {}), ...(facts ? { historyChecked: facts.checked } : {}) };
        await store.addEvent(id, 'advice', detail, new Date(now()).toISOString());
        state.lastAt = new Date(now()).toISOString();
        state.lastSource = source;
        state.lastError = error;
        state.done++;
        return detail;
    }

    async function drain() {
        if (state.busy !== null) return;
        while (queue.length) {
            const id = queue.shift();
            state.busy = id;
            try { await adviseOne(id); }
            catch (error) { state.lastError = error.message; console.warn(`[aiops] advice for incident ${id} failed: ${error.message}`); }
            finally { state.busy = null; }
        }
    }

    // queue one incident; force: the admin pressed "Ask again" (at most every 30 s per incident)
    function request(id, { force = false } = {}) {
        const key = Number(id);
        if (queue.includes(key) || state.busy === key) return { queued: true, reason: 'already' };
        const last = askedAt.get(key) || 0;
        if (force && now() - last < AGAIN_AFTER_MS) return { queued: false, reason: 'soon' };
        askedAt.set(key, now());
        queue.push(key);
        drain();
        return { queued: true };
    }

    // after every check: an open incident whose newest open / reopen / severity step has no advice after it gets one
    async function sweep() {
        let added = 0;
        for (const incident of await store.listOpen()) {
            const events = await store.events(incident.id);
            const lastStep = events.reduce((at, e) => (ADVISED.has(e.type) ? Math.max(at, Date.parse(e.at) || 0) : at), 0);
            const lastAdvice = events.reduce((at, e) => (e.type === 'advice' ? Math.max(at, Date.parse(e.at) || 0) : at), 0);
            if (lastStep && lastAdvice < lastStep && request(incident.id).queued) added++;
        }
        return added;
    }

    const isBusy = (id) => state.busy === Number(id) || queue.includes(Number(id));
    const getStatus = () => ({ ...conf(), url, busy: state.busy, queued: queue.length, lastAt: state.lastAt, lastSource: state.lastSource, lastError: state.lastError, done: state.done });

    return { request, sweep, isBusy, getStatus, drain };
}

module.exports = { ACTIONS, LIKELIHOOD, TIMEOUT_MS, AGAIN_AFTER_MS, WATCH_MS, LOCAL_AI_OFF, ADVISOR_OFF, OFF_DURING, evidenceOf, historyOf, buildPrompt, parseAdvice, capLikelihood, ruleAdvice, withHistory, shownAdvice, askOllama, createAdvisor };
// <Jun Kai end>
