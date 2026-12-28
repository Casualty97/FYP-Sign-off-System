// Owner: Role 3, Jun Kai. <Jun Kai start>
// A fault that is over while its incident is still open: every sign on the page and in the menu tells the same story, for each
// state an incident can be in. It runs the page's own scripts with stand ins for the parts of the page they write to.
// Run: npm run test:unit
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { touchesSignOff } = require('../../backend/features/aiops/incidents');
const { incidentPage } = require('./helpers/incidentPage');
const { withReadiness } = require('./helpers/readiness');

process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC

const NOW = Date.parse('2026-12-22T02:00:00Z'), MIN = 60000;
const iso = (ms) => new Date(ms).toISOString(), plain = (value) => JSON.parse(JSON.stringify(value));
const PAGE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (name) => new RegExp('function ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0];
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();

const overview = (more = {}, change = {}) => withReadiness({ state: 'ok', alarms: 'on', faults: [], week: null, nextAt: iso(NOW + 3 * MIN), ...more,
    lastRun: { at: iso(NOW - 2 * MIN), state: 'ok', steps: ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, state: 'ok', ms: 12, summary: 'works', detail: key === 'questions' ? { count: 3 } : null, ...change[key] })) } }, { now: NOW, ages: [20, 40] });
const row = (more) => {
    const inc = { id: 7, kind: 'down', subject: null, severity: 'warn', status: 'open', occurrences: 2, opened_at: iso(NOW - 25 * MIN), last_seen_at: iso(NOW - MIN), resolved_at: null, resolved_by: null, verdict: null, evidence: {}, test: false, look: 'found', ...more };
    return { ...inc, signOff: touchesSignOff(inc) };
};
const ADVICE = { source: 'rules', at: iso(NOW - 20 * MIN), summary: 'The CPU is busy.', causes: [{ cause: 'A program was opened on the server PC', likelihood: 'medium' }] };
const cpu = (more) => row({ detector: 'spike', kind: 'high', subject: 'cpu', title: 'CPU higher than usual: 84%', evidence: { metric: 'cpu', value: 84 }, advice: ADVICE, ...more });
const kiosk = (more) => row({ detector: 'services', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down (2 checks in a row)', fix: OFFER, ...more });
const OFFER = { key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', state: 'offer' };
const FIXED = { ...OFFER, state: 'started', at: iso(NOW - 6 * MIN), minutes: 15, check: { state: 'verified', action: true, service: true, wall: true, rounds: 3, wanted: 3, path: null, at: iso(NOW - 5 * MIN) } };
const UNPROVEN = { ...FIXED, check: { ...FIXED.check, state: 'not-verified', service: false, wall: false, at: iso(NOW - 30000) } };
const OLD = { look: 'old', last_seen_at: iso(NOW - 90 * MIN) }, CLOSED = { status: 'resolved', look: null, resolved_at: iso(NOW - 2 * MIN), resolved_by: 'auto', closing: { reason: 'quiet' }, fix: null };
const health = (answers, more) => ({ kioskServer: { answers, open: true, checkedAt: iso(NOW - MIN), stale: false, ...more } });

// a badge that keeps what is written to it
function badgeOf() {
    const classes = new Set();
    return { hidden: true, textContent: '', label: '', classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) }, setAttribute(name, value) { this.label = value; } };
}
function pageOf(incidents, o = overview(), status = { enabled: true, clearAfterMinutes: 10 }) {
    const page = incidentPage(NOW), badge = page.parts['incidents-nav-badge'] = badgeOf(), fault = page.parts['mt-fault'], here = page.parts['maintenance-page'] = badgeOf();
    here.classList.toggle('active', true);
    fault.classList = badgeOf().classList;
    page.run(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceLocal.js'), 'utf8') + '\n' + ['mtVerdict', 'mtPaintBandAct'].map(cut).join('\n'));
    page.set({ o, incidents, status });
    page.run('mt.overview = o; mt.loaded = true; mt.health = []; mt.localMode = null; incidentsList = incidents; incidentsStatus = status; incidentsLoadedAt = Date.now(); mi.html = new WeakMap(); mtIncidentsRepaint = () => {}; incidentsDetail.clear(); loadIncidentDetail = () => {}; miAutoShow = miPolicyLoad = () => {};');
    const counts = { open: incidents.filter((i) => i.status === 'open').length, critical: incidents.filter((i) => i.status === 'open' && i.severity === 'critical').length };
    const show = (next) => {
        if (next) { page.set({ next }); page.run('incidentsList = [next]'); }
        page.run("mi.faultId = '7'; incidentsDetail.set('7', { data: { incident: incidentsList[0], fix: incidentsList[0].fix && { label: incidentsList[0].fix.label, status: incidentsList[0].fix } } }); miFaultView(document.getElementById('mt-fault'));");
        return page.parts['mt-f-body'].innerHTML;
    };
    return { page, badge, fault, counts, show, menu: () => { page.set({ counts }); page.run('renderIncidentsBadge({ ...status, counts }, incidentsList)'); return badge.hidden ? 'none' : badge.textContent + (badge.classList.contains('is-critical') ? ' red' : ' amber'); } };
}
// what each sign says
function signs(inc, o) {
    const p = pageOf([inc], o), { page } = p, body = p.show(), v = plain(page.run('(() => { const v = mtVerdict(), said = mtBandExtra(v); return { text: said.text, sub: said.sub, pill: said.pill || v.pill, chip: v.dot || v.pill }; })()'));
    const part = (name) => (new RegExp(`<p class="mt-go-${name}">(.*?)</p>`).exec(body) || [])[1];
    return { band: v.text + ' | ' + words(v.sub), pill: v.pill, header: v.chip, tag: words(page.parts['mt-f-tag'].innerHTML) + ' (' + p.fault.dataset.tone + ')',
        next: [part('k'), part('q'), part('why')].filter(Boolean).join(' | ') || words(body), body: words(body), known: body.includes('mt-known'), activity: page.run('miFeedRows().find((r) => String(r.id) === "7").kind') + ': ' + words(page.run('miFeedWhen(miFeedRows().find((r) => String(r.id) === "7"))')), menu: p.menu() };
}
const mark = (gone) => ({ kioskDown: { id: 7, since: iso(NOW - 25 * MIN), gone } });
const LONG_AGO = health(null, { stale: true, checkedAt: iso(NOW - 20 * MIN) });
const questions = (more) => row({ detector: 'path', kind: 'fault', subject: 'questions', severity: 'critical', title: 'The questions do not load', ...more });
const GOES = 'Nothing to do for this fault: the newest check did not find it any more.', CLOSES = GOES + ' The incident closes by itself once it has stayed away for 10 min.';
// what the fault meant for visitors stands first in the small panel
const PC = 'CPU use on the server PC was higher than usual. ', WALL = 'The wall screen on the server PC could not load its pages. ', TABLET = 'Visitors at a tablet may not have been able to give feedback. ', FORM = 'The feedback form showed no questions. ';
const CAN = 'Visitors can sign off. | ', DOWN = 'Visitors can sign off, but the kiosk server does not answer. | ', BACK = 'Visitors can sign off, and the kiosk server is back up. | ', SEEN = '2 tablets are online. Checked 2 min ago.';
const MISSED = 'The newest check did not find the last fault any more. ', UNREAD = (at) => `The last fault was found at ${at} and has not been checked lately. `, SERVER = ' The kiosk server was last checked 20 min ago, so its state now is not known.';
const ALL_WELL = 'Visitors can sign off', RED = 'Fault: kiosk server', IS_BACK = 'Kiosk server is back up', PERSON = 'Your next step | A person has to look at this one | No fix can run for this one, so a person has to do it.', START = 'Your next step | Start the kiosk server | Fixes need approval, so it waits for you.';
const OVER = 'Fault is over (grey)', UNKNOWN = 'Not checked lately (grey)', NOW_THERE = 'Fault found (red)', AGAIN = 'Open the kiosk page again on each tablet where the questions are missing.';

// every state an incident can be in: the incident, what the server knows, and then what each sign says:
// the sentence of the band, its pill, the header button, the tag of the panel, its next step or its one sentence, the right
// column ("What was found"), the row in Recent activity, and the number in the menu
const STATES = {
    'there now': [cpu(), {}, CAN + SEEN, 'Fault open', ALL_WELL, 'Fault found (amber)', PERSON, true, 'bad: Open since 9:35 am', '1 amber'],
    'over': [cpu({ look: 'gone' }), {}, CAN + MISSED + SEEN, 'Fault is over', ALL_WELL, OVER, PC + CLOSES, false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    'not checked lately': [cpu(OLD), {}, CAN + UNREAD('8:30 am') + SEEN, 'Incident open', ALL_WELL, UNKNOWN, PERSON, true, 'look: Open since 9:35 am. Last found at 8:30 am, not checked lately', '1 amber'],
    'closed': [cpu(CLOSED), {}, CAN + SEEN, 'Ready', ALL_WELL, 'Closed (green)', 'How it ended', true, 'ok: Ended 9:58 am, closed by itself after 23 min', 'none'],
    'kiosk server there now': [kiosk(), { ...mark(false), ...health(false) }, DOWN + 'The fix "Start the kiosk server" waits for a System Admin to approve it.', 'Fault found', RED, NOW_THERE, START, true, 'bad: Open since 9:35 am. The fix "Start the kiosk server" waits for approval', '1 red'],
    'kiosk server over': [kiosk({ look: 'gone' }), { ...mark(true), ...health(true) }, BACK + 'The newest check found it working. Its incident closes when it stays that way.', 'Checks passed', IS_BACK, OVER, WALL + CLOSES, false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    'kiosk server fixed': [kiosk({ fix: FIXED }), { ...mark(false), ...health(true) }, BACK + 'The fix "Start the kiosk server" worked: the kiosk server answers and serves the wall page and its data (checked 3 times). Proof: level 3 of 5, no test sign off was tried after it.', 'Checks passed', IS_BACK, 'Fix ran, checks passed (grey)', 'What happened', false, 'over: Found 9:35 am. The checks after the fix passed', 'none'],
    // it was over, and then no check of the server came any more: not known, also after a fix whose checks passed
    'kiosk server not checked lately': [kiosk(OLD), LONG_AGO, CAN + UNREAD('8:30 am') + SEEN + SERVER, 'Incident open', ALL_WELL, UNKNOWN, START, true, 'look: Open since 9:35 am. Last found at 8:30 am, not checked lately', '1 amber'],
    'kiosk server over, then not checked': [kiosk({ look: 'gone', last_seen_at: iso(NOW - 24 * MIN) }), { ...mark(true), ...LONG_AGO }, CAN + UNREAD('9:36 am') + SEEN + SERVER, 'Incident open', ALL_WELL, UNKNOWN, START, true, 'look: Open since 9:35 am. Last found at 9:36 am, not checked lately', '1 amber'],
    'kiosk server fixed, then not checked': [kiosk({ fix: FIXED, last_seen_at: iso(NOW - 24 * MIN) }), { ...mark(false), ...LONG_AGO }, CAN + UNREAD('9:36 am') + SEEN + SERVER, 'Incident open', ALL_WELL, UNKNOWN, 'What happened', true, 'look: Open since 9:35 am. Last found at 9:36 am, not checked lately', '1 amber'],
    // nobody looks for the fault, but System Health saw the server answer: over, and nothing says when it closes
    'kiosk server answers, nobody looks': [kiosk(OLD), health(true), CAN + MISSED + SEEN, 'Fault is over', ALL_WELL, OVER, WALL + GOES, false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    // the look from before did not find it, and the newest check of System Health got no answer
    'kiosk server down again': [kiosk({ look: 'gone' }), { ...mark(false), ...health(false) }, DOWN + 'The fix "Start the kiosk server" waits for a System Admin to approve it.', 'Fault found', RED, NOW_THERE, START, true, 'bad: Open since 9:35 am. The fix "Start the kiosk server" waits for approval', '1 red'],
    'kiosk server, its fix runs': [kiosk({ look: 'gone', fix: { ...OFFER, state: 'running' } }), { ...mark(true), ...health(true) }, DOWN + 'The fix "Start the kiosk server" is running, about 30 seconds.', 'Fixing', RED, NOW_THERE, 'Being fixed', true, 'bad: Open since 9:35 am. The fix "Start the kiosk server" is running', '1 red'],
    // the server answers after the fix, but its wall page does not load: a person has to look
    'kiosk server, no wall page': [kiosk({ look: 'gone', fix: { ...FIXED, check: { ...FIXED.check, state: 'not-verified', wall: false } } }), { ...mark(true), ...health(true) }, 'Visitors can sign off, but the wall page does not load from the kiosk server. | The fix "Start the kiosk server" started. The kiosk server answers, but the wall page or its data does not load from it. This one needs a person.', 'Fault found', RED, NOW_THERE, 'What happened', true, 'bad: Open since 9:35 am', '1 red'],
    // a fix that failed, and then the server was started by hand
    // the checks after its fix failed later than the newest check of System Health. The next one that passes counts again
    'kiosk server, the checks after its fix failed': [kiosk({ look: 'gone', fix: UNPROVEN }), { ...mark(true), ...health(true) }, DOWN + 'The fix "Start the kiosk server" started. The kiosk server did not answer every time. This one needs a person.', 'Fault found', RED, NOW_THERE, 'What happened', true, 'bad: Open since 9:35 am', '1 red'],
    'kiosk server over after checks that failed': [kiosk({ look: 'gone', fix: UNPROVEN }), { ...mark(true), ...health(true, { checkedAt: iso(NOW - 10000) }) }, BACK + 'The newest check found it working. Its incident closes when it stays that way.', 'Checks passed', IS_BACK, OVER, WALL + CLOSES, false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    'kiosk server over after a fix that failed': [kiosk({ look: 'gone', fix: { ...FIXED, state: 'failed', found: 'start' } }), { ...mark(true), ...health(true) }, BACK + 'The newest check found it working. Its incident closes when it stays that way.', 'Checks passed', IS_BACK, OVER, WALL + CLOSES, false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    // the questions load again, but a tablet that showed none keeps its empty page until somebody opens it again
    'questions over': [questions({ look: 'gone' }), {}, CAN + MISSED + AGAIN + ' ' + SEEN, 'Fault is over', ALL_WELL, OVER, `Your next step | Look at each tablet | ${AGAIN} The newest check did not find the fault any more. When it stays that way, the incident closes by itself.`, false, 'over: Found 9:35 am. The newest check did not find it any more', '1 amber'],
    'all tablets, one reports again': [row({ detector: 'tablets', kind: 'all-offline', title: 'All tablets offline', look: 'gone' }), {}, CAN + MISSED + SEEN, 'Fault is over', ALL_WELL, OVER, TABLET + CLOSES + ' At least one tablet reports again. Each one that is still silent has an incident of its own.', false, 'over: Found 9:35 am. The newest check did not find it any more', 'none'],
    'a test': [cpu({ test: true, look: null }), {}, CAN + SEEN, 'Test incident', ALL_WELL, 'Test incident (amber)', PERSON, true, 'test: Open since 9:35 am', '1 amber']
};

test('every sign says the same in every state of an incident', () => {
    for (const [name, [inc, o, band, pill, header, tag, next, known, activity, menu]] of Object.entries(STATES)) {
        const said = signs(inc, overview(o));
        assert.deepEqual(said, { band, pill, header, tag, next, known, activity, menu, body: said.body }, name);
        // whatever the state: what needs nobody has no number and no old causes, and nothing over is called open
        if (menu === 'none' && inc.status === 'open') assert.doesNotMatch([pill, activity, said.body].join(' '), /\bopen\b|Open since|Flagged|Possible|Approve|Try again/, name);
        if (/^(Fault is over|Fix ran)/.test(tag)) assert.ok([PC, WALL, TABLET, FORM].some((x) => said.body.startsWith(x)), name + ': ' + said.body);
        if (/Fault found|Not checked lately/.test(tag)) assert.notEqual(menu, 'none', name);
        assert.equal(/ red$/.test(menu), /\(red\)/.test(tag), name + ': red in the menu is red in the panel');
    }
});

test('a server that answered the checks after its fix without its wall page, and then stopped again', () => {
    const wall = { ...FIXED, check: { ...FIXED.check, state: 'not-verified', wall: false } }, it = (answers) => signs(kiosk({ fix: wall }), { ...mark(false), ...health(answers) });
    const down = it(false), up = it(true);
    assert.match(down.band, /The kiosk server answered the checks after the fix "Start the kiosk server", but the check at 9:59 am got no answer again\./);
    assert.match(down.body, /The kiosk server stopped answering again\. It answered the checks after the fix "Start the kiosk server" at 9:55 am\. The check at 9:59 am got no answer from it\./);
    assert.doesNotMatch(down.band + down.body, /the wall page or its data does not load|passed/);
    assert.match(up.band + up.body, /The kiosk server answers, but the wall page or its data does not load from it\./);
    const passed = signs(kiosk({ fix: FIXED }), { ...mark(false), ...health(false) });
    assert.match(passed.band, /The checks after the fix "Start the kiosk server" passed, but the check at 9:59 am got no answer again\./);
    assert.match(passed.body, /The checks after the fix "Start the kiosk server" had passed at 9:55 am\./);
    // one that did not answer those checks either has not stopped again
    const never = signs(kiosk({ fix: { ...UNPROVEN, check: { ...UNPROVEN.check, at: iso(NOW - 5 * MIN) } } }), { ...mark(false), ...health(false) });
    assert.match(never.band + never.body, /The kiosk server did not answer every time\./);
    assert.doesNotMatch(never.band + never.body, /again\.|answered the checks/);
});

test('a step that the newest check could not try is not over, and the page counts with the list it has just read', async () => {
    const of = (state) => pageOf([questions({ look: 'gone' })], overview({}, { questions: { state } })).page.run('miOver(incidentsList[0])');
    assert.deepEqual(['ok', 'skipped', 'unknown', 'down', 'warn'].map(of), ['gone', 'old', 'old', '', '']);
    const p = pageOf([]);
    p.page.set({ answer: async (url) => (/status$/.test(url) ? { status: { enabled: true, counts: { open: 2, critical: 0 } } } : { incidents: [cpu({ look: 'gone' }), cpu({ id: 8 })] }) });
    p.page.run('incidentsFetch = answer; renderIncidents = () => {};');
    await p.page.run('loadIncidents(true)');
    assert.equal(p.badge.textContent, '1');
});

test('of the faults that are over, the one that still needs somebody comes first, and the sentence counts only those', () => {
    const tablets = questions({ id: 7, look: 'gone', opened_at: iso(NOW - 30 * MIN) }), save = row({ id: 8, detector: 'path', kind: 'fault', subject: 'save', severity: 'critical', title: 'Sign offs cannot be saved', look: 'gone', opened_at: iso(NOW - 20 * MIN) });
    const order = (...list) => plain(pageOf(list).page.run('miOpen().map((i) => i.id)'));
    assert.deepEqual([order(save, tablets), order(tablets, save)], [[7, 8], [7, 8]]);
    assert.deepEqual(order(save, tablets, cpu({ id: 9, test: true }), cpu({ id: 10 })), [10, 7, 8, 9]);
    const slow = (id, more) => row({ id, detector: 'tablets', kind: 'offline', subject: 't' + id, title: 'Tablet ' + id + ' is offline', ...more }), more = (...list) => (/\d+ more incidents? .*?\./.exec(plain(pageOf([slow(7), ...list]).page.run('mtOpenFault()')).sub) || [''])[0];
    assert.deepEqual([more(slow(8), slow(9), slow(10), save), more(slow(8), save), more(save), more({ ...tablets, id: 11 })], ['3 more incidents need a look.', '1 more incident needs a look.', '', '1 more incident needs a look.']);
});

test('beside another sentence the pill does not call a fault open that is over', () => {
    const silent = { ...overview(), readiness: withReadiness(overview(), { now: NOW, ages: [4560, 4580] }).readiness };
    const pill = (...list) => pageOf(list, silent).page.run('mtBandExtra(mtVerdict()).pill');
    assert.deepEqual([pill(cpu({ look: 'gone' })), pill(cpu(OLD)), pill(cpu({ look: 'gone' }), cpu({ id: 8, ...OLD }))], ['Fault is over', 'Incident open', 'Incident open']);
});

test('what is not over has its next step, and no box about tablets', () => {
    const p = pageOf([kiosk({ look: 'gone', fix: UNPROVEN })], overview({ ...mark(true), ...health(true) }));
    assert.equal(p.page.run('miBandFix(incidentsList[0])'), null);
    // the step by step help of a slow database is in use, and the story of the incident is not read yet
    assert.doesNotMatch(p.show(row({ detector: 'services', kind: 'slow', subject: 'database', title: 'Database slow', look: 'gone', regularCheck: { since: iso(NOW - MIN), was: 'quick' } })), /Look at each tablet|Nothing to do/);
});

test('the line under the title says how often and when the fault was last found once it is over', () => {
    const sub = (inc) => { const p = pageOf([inc]); p.show(inc); return p.page.parts['mt-f-sub'].textContent; }, many = { occurrences: 1284, last_seen_at: iso(NOW - 9 * MIN) };
    assert.deepEqual([sub(cpu({ ...many, look: 'gone' })), sub(cpu(many)), sub(cpu({ ...many, look: 'gone', occurrences: 1 })), sub(cpu({ ...many, look: 'gone', last_seen_at: null }))],
        ['Found at 9:35 am, seen 1,284 times, last at 9:51 am.', 'Found at 9:35 am, seen 1,284 times.', 'Found at 9:35 am.', 'Found at 9:35 am, seen 1,284 times.']);
});

test('without the setting of the server the sentence gives no minutes', () => {
    const p = pageOf([cpu({ look: 'gone' })], overview(), {});
    assert.equal(words(p.show()), PC + GOES + ' The incident closes by itself when it stays that way.');
});

test('the number counts what needs somebody, and is never hidden by an answer that did not come', () => {
    const list = [cpu({ look: 'gone' }), cpu({ id: 8, ...OLD }), kiosk({ id: 9, look: 'gone', status: 'acknowledged' }), cpu({ id: 10 })], p = pageOf(list);
    assert.equal(p.menu(), '2 amber');
    assert.equal(p.badge.label, '2 incidents need a look');
    p.page.run('renderIncidentsBadge({ ...status, counts }, null)');
    assert.equal(p.badge.textContent, '3', 'the list could not be read, so all the open ones of the count');
    p.page.run('renderIncidentsBadge(null, null)');
    assert.deepEqual([p.badge.hidden, p.badge.textContent], [false, '?']);
    p.page.run('renderIncidentsBadge({ enabled: false, counts }, incidentsList)');
    assert.equal(p.badge.hidden, true, 'nothing closes by itself while the detection is off');
});

test('the minute timer reads the open incidents only while there are some', async () => {
    const asked = async (counts, list) => {
        const p = pageOf([]), urls = [];
        p.page.set({ answer: async (url) => { urls.push(url); if (/status$/.test(url)) return { status: { ...{ enabled: true }, counts } }; if (!list) throw new Error('no answer'); return { incidents: list }; } });
        p.page.run('incidentsFetch = answer; sessionStorage = { getItem: () => "x" }; setInterval = () => 1;');
        await p.page.run('refreshIncidentsBadge(true)');
        return [urls.length, p.badge.hidden ? 'none' : p.badge.textContent];
    };
    assert.deepEqual(await asked({ open: 0 }, []), [1, 'none']);
    assert.deepEqual(await asked({ open: 2, critical: 1 }, [cpu({ look: 'gone' }), cpu({ id: 8 })]), [2, '1']);
    assert.deepEqual(await asked({ open: 2, critical: 1 }, null), [2, '2']);
    // the summary on System Health reads both: a list that is missing in the answer is not an empty one
    const p = pageOf([]);
    p.page.set({ answer: async (url) => (/status$/.test(url) ? { status: { enabled: true, counts: { open: 2, critical: 0 } } } : {}) });
    p.page.run('incidentsFetch = answer;');
    await p.page.run('incidentsQuick()');
    assert.equal(p.badge.textContent, '2');
});

test('on the other pages the number goes with the header button there', () => {
    const off = (inc, header, o) => { const p = pageOf([inc], o); p.page.parts['maintenance-page'].classList.toggle('active', false); p.page.set({ header }); p.page.run('mt.header = header && { readAt: Date.now() - 60000, ...header }'); return p.menu(); };
    // the checks after a fix passed, and the newest look is from before
    assert.equal(off(kiosk({ fix: FIXED }), { ...mark(false), ...health(true) }), 'none');
    assert.equal(off(kiosk({ look: 'gone', fix: FIXED }), { ...mark(true), ...health(true) }), 'none');
    assert.equal(off(kiosk({ look: 'gone' }), { ...mark(false), ...health(false) }), '1 red', 'it went down again after that look');
    assert.equal(off(kiosk({ look: 'gone', fix: FIXED }), { ...mark(false), ...health(false) }), '1 red', 'and again after its fix');
    assert.equal(off(kiosk({ fix: FIXED }), { ...mark(false), ...LONG_AGO }, overview(health(true))), '1 amber', 'nobody has checked it since');
    // the overview is from the last visit of the page. When the newest answer did not come, it does not count any more
    const kept = overview(health(true));
    assert.deepEqual([off(kiosk(OLD), null, kept), off(kiosk(OLD), health(true), kept), off(kiosk(OLD), { ...health(true), readAt: NOW - 3 * MIN }, kept)], ['1 amber', 'none', '1 amber']);
    // a step that failed again goes by the check the header button knows, not by the one of the last visit
    const run = (state) => ({ lastRun: { at: iso(NOW - MIN), steps: [{ key: 'save', state }] } }), save = questions({ subject: 'save', title: 'Sign offs may not be saved', look: 'gone' });
    assert.deepEqual([off(save, run('down'), overview(run('ok'))), off(save, run('ok'), overview(run('down')))], ['1 red', 'none']);
});

test('a kiosk server that was not checked lately says nothing about another fault', () => {
    const s = signs(cpu({ look: 'gone' }), overview(LONG_AGO));
    assert.deepEqual([s.tag, s.menu, signs(kiosk({ look: 'gone' }), overview(LONG_AGO)).tag], [OVER, 'none', UNKNOWN]);
});

test('a panel that gets small while somebody is there moves nothing, and gives the place back when nobody is', () => {
    const p = pageOf([kiosk()], overview(health(true))), { page, fault } = p, gone = kiosk({ look: 'gone' }), small = () => fault.classList.contains('is-over');
    let clock = NOW;
    // the links stand under what was found, and higher without it
    const foot = page.parts['mt-f-foot'];
    Object.defineProperty(foot, 'offsetTop', { get: () => (page.parts['mt-f-body'].innerHTML.includes('mt-known') ? 330 : 150) });
    const place = () => [fault.style.minHeight || '', foot.style.transform || '', small()];
    const wait = (ms) => { clock += ms; page.set({ clock: { now: clock } }); };
    Object.assign(fault, { offsetHeight: 420, hidden: false });
    page.run('mi.moved = Date.now()');
    assert.match(p.show(), /data-act="approve"/);
    p.show();
    assert.deepEqual(place(), ['', '', false], 'a whole panel that is painted again keeps no height');
    const body = p.show(gone);
    assert.deepEqual(place(), ['420px', 'translateY(180px)', false], 'the links under it stay where they were');
    assert.doesNotMatch(body, /<button|mt-known/, 'and nothing else in it can be pressed');
    fault.offsetHeight = 421;
    wait(19000);
    p.show(gone);
    assert.deepEqual(place(), ['420px', 'translateY(180px)', false]);
    wait(2000);
    p.show(gone);
    assert.deepEqual(place(), ['', '', true], 'nobody moved, pressed or typed for 20 seconds');
    page.run('mi.moved = Date.now()');
    p.show(gone);
    assert.deepEqual(place(), ['', '', true], 'and it does not grow again');
    // it closes while it is shown: still one sentence
    wait(5 * MIN);
    const closed = { ...gone, ...CLOSED, resolved_at: iso(clock) };
    assert.match(words(p.show(closed)), /^The wall screen on the server PC could not load its pages\. Closed by itself after 30 min\. .*The app cannot say what ended the fault\.$/);
    assert.deepEqual([small(), fault.dataset.tone], [true, 'green']);
    assert.match(words(p.show({ ...closed, verdict: 'false-alarm', verdict_by: 'Jun Kai', verdict_at: closed.resolved_at })), /^(?!.*(The wall|The alarm said))/, 'a false alarm did not happen, and its one sentence says who marked it');
    p.show(closed);
    page.run('mi.pop = true');
    assert.match(p.show(closed), /How it ended.*mt-known/, 'opened from the list it is as before');
    page.run('mi.pop = false');
    // there again: everything is back at once, also while the small one was held
    p.show(gone);
    assert.match(p.show(kiosk()), /data-act="approve".*mt-known/);
    page.run('mi.moved = Date.now()');
    p.show(gone);
    assert.equal(fault.style.minHeight, '421px');
    assert.match(p.show(kiosk()), /data-act="approve".*mt-known/);
    assert.deepEqual(place(), ['', '', false]);
});

test('nobody there, another incident or a panel that just opened: no place is kept', () => {
    const after = (change, id = '7') => {
        const p = pageOf([kiosk()], overview(health(true)));
        Object.assign(p.fault, { offsetHeight: 420, hidden: false });
        p.page.run('mi.moved = Date.now()');
        p.show();
        p.page.run(change);
        p.show(kiosk({ look: 'gone', id: Number(id) }));
        return p.fault.style.minHeight;
    };
    assert.deepEqual([after(''), after('mi.moved = 0'), after('mi.pop = true'), after('document.getElementById("mt-fault").hidden = true'), after('mi.view.key = "8"')], ['420px', '', '', '', '']);
});

test('a small panel that closes keeps what it showed, and only its own', () => {
    const p = pageOf([kiosk()], overview(health(true))), { page, fault } = p, small = () => fault.classList.contains('is-over');
    page.run('mi.moved = 0');
    assert.match(p.show(kiosk({ look: 'gone', fix: FIXED })), /mt-go-k/, 'a fix ran, so its box stands there');
    assert.match(p.show(kiosk({ ...CLOSED, fix: FIXED })), /mt-go-k/);
    assert.equal(small(), true);
    page.run('mi.view.key = "8"');
    assert.match(p.show(kiosk({ ...CLOSED, fix: FIXED })), /mt-known/, 'the small one was of another incident');
    assert.equal(small(), false);
});

test('a panel about something else gives the kept place back', () => {
    const held = () => {
        const p = pageOf([kiosk()], overview(health(true)));
        Object.assign(p.fault, { offsetHeight: 420, hidden: false });
        p.page.run('mi.moved = Date.now()');
        p.show();
        p.show(kiosk({ look: 'gone' }));
        assert.equal(p.fault.style.minHeight, '420px');
        return p;
    };
    let p = held();
    p.page.run("mi.faultId = '99'; miFaultView(document.getElementById('mt-fault'))");
    assert.equal(p.fault.style.minHeight, '', 'an incident that is not in the list');
    p = held();
    p.page.run("document.querySelectorAll = () => []; miShell = () => document.getElementById('mt-fault'); miHoldMap = miStepView = miPlaceArrow = () => {}; mi.faultId = null; mi.step = 'save'; miPaintPanel()");
    assert.equal(p.fault.style.minHeight, '', 'a step');
});

test('somebody is there who moves, presses, turns the wheel or types', () => {
    const { page } = pageOf([kiosk()]), heard = {};
    for (const id of ['mt-side', 'mt-band', 'mt-shade', 'mt-path', 'mt-steps']) page.parts[id] = page.parts['mt-fault'];
    page.set({ heard });
    page.run('document.addEventListener = (kind, act, how) => { if (how && how.passive) (heard[kind] = heard[kind] || []).push(act); }; window.addEventListener = () => {}; mi.bound = false; miBind();');
    assert.deepEqual(Object.keys(heard).sort(), ['keydown', 'pointerdown', 'pointermove', 'wheel']);
    for (const [kind, acts] of Object.entries(heard)) {
        page.run('mi.moved = 0');
        acts.forEach((act) => act({}));
        assert.equal(page.run('mi.moved'), NOW, kind);
    }
});

test('the keyboard stays in a panel whose button is gone', () => {
    const p = pageOf([kiosk()], overview(health(true))), { page, fault } = p, button = {};
    Object.assign(fault, { offsetHeight: 420, hidden: false, contains: (el) => el === button || el === fault });
    const at = (el) => { page.set({ el }); page.run('document.activeElement = el'); };
    fault.focus = () => at(fault);
    p.show();
    at(button);
    fault.contains = (el) => el === fault || (el === button && !fault.classList.contains('is-over'));
    p.show(kiosk({ look: 'gone' }));
    assert.equal(page.run('document.activeElement'), fault);
    at(null);
    p.show(kiosk());
    p.show(kiosk({ look: 'gone' }));
    assert.equal(page.run('document.activeElement'), null, 'a keyboard that was somewhere else stays there');
});

// <Jun Kai end>
