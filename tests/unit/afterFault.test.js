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
    return { band: v.text + ' | ' + words(v.sub), pill: v.pill, header: v.chip, tag: words(page.parts['mt-f-tag'].innerHTML) + ' (' + p.fault.dataset.tone + ')', means: words(page.run('miEffectHtml(miEffectRows(incidentsList[0], false))')),
        next: [part('k'), part('q'), part('why')].filter(Boolean).join(' | '), body: words(body), known: body.includes('mt-known'), activity: page.run('miFeedRows()[0].kind') + ': ' + words(page.run('miFeedWhen(miFeedRows()[0])')), menu: p.menu() };
}
const mark = (gone) => ({ kioskDown: { id: 7, since: iso(NOW - 25 * MIN), gone } });
const questions = (more) => row({ detector: 'path', kind: 'fault', subject: 'questions', severity: 'critical', title: 'The questions do not load', ...more });
const GOES = 'Nothing to do: the newest check did not find the fault any more.', CLOSES = GOES + ' The incident closes by itself once it has stayed away for 10 min.';

// one row for each state: the incident, what the server knows, and what each sign says then
const STATES = {
    'there now': [cpu(), {}, { pill: 'Fault open', tag: 'Fault found (amber)', known: true, activity: 'bad: Open since 9:35 am', menu: '1 amber' }],
    'over': [cpu({ look: 'gone' }), {}, { pill: 'Fault is over', tag: 'Fault is over (grey)', body: CLOSES, known: false, activity: 'over: Found 9:35 am. The newest check did not find it any more', menu: 'none' }],
    'not checked lately': [cpu(OLD), {}, { pill: 'Incident open', tag: 'Not checked lately (grey)', known: true, activity: 'look: Open since 9:35 am. Last found at 8:30 am, not checked lately', menu: '1 amber' }],
    'closed': [cpu(CLOSED), {}, { pill: 'Ready', tag: 'Closed (green)', known: true, activity: 'ok: Ended 9:58 am, closed by itself after 23 min', menu: 'none' }],
    'kiosk server there now': [kiosk(), { ...mark(false), ...health(false) }, { pill: 'Fault found', header: 'Fault: kiosk server', tag: 'Fault found (red)', known: true, activity: 'bad: Open since 9:35 am. The fix "Start the kiosk server" waits for approval', menu: '1 red' }],
    'kiosk server over': [kiosk({ look: 'gone' }), { ...mark(true), ...health(true) }, { pill: 'Checks passed', header: 'Kiosk server is back up', tag: 'Fault is over (grey)', body: CLOSES, known: false, activity: 'over: Found 9:35 am. The newest check did not find it any more', menu: 'none' }],
    'kiosk server fixed': [kiosk({ fix: FIXED }), { ...mark(false), ...health(true) }, { pill: 'Checks passed', header: 'Kiosk server is back up', tag: 'Fix ran, checks passed (grey)', next: 'What happened', known: false, activity: 'over: Found 9:35 am. The checks after the fix passed', menu: 'none' }],
    'kiosk server not checked lately': [kiosk(OLD), health(null, { stale: true }), { pill: 'Incident open', tag: 'Not checked lately (grey)', known: true, menu: '1 amber' }],
    // it was over, and then no check of the server came any more: not known, also after a fix whose checks passed
    'kiosk server over, then not checked': [kiosk({ look: 'gone' }), { ...mark(true), ...health(null, { stale: true, checkedAt: iso(NOW - 20 * MIN) }) }, { pill: 'Incident open', tag: 'Not checked lately (grey)', known: true, menu: '1 amber' }],
    'kiosk server fixed, then not checked': [kiosk({ fix: FIXED }), { ...mark(false), ...health(null, { stale: true, checkedAt: iso(NOW - 20 * MIN) }) }, { pill: 'Incident open', tag: 'Not checked lately (grey)', known: true, menu: '1 amber' }],
    // nobody looks for the fault, but System Health saw the server answer: over, and nothing says when it closes
    'kiosk server answers, nobody looks': [kiosk(OLD), health(true), { pill: 'Fault is over', tag: 'Fault is over (grey)', body: GOES, known: false, menu: 'none' }],
    // the look from before did not find it, and the newest check of System Health got no answer
    'kiosk server down again': [kiosk({ look: 'gone' }), { ...mark(false), ...health(false) }, { pill: 'Fault found', header: 'Fault: kiosk server', tag: 'Fault found (red)', known: true, menu: '1 red' }],
    'kiosk server, its fix runs': [kiosk({ look: 'gone', fix: { ...OFFER, state: 'running' } }), { ...mark(true), ...health(true) }, { pill: 'Fixing', header: 'Fault: kiosk server', tag: 'Fault found (red)', next: 'Being fixed', known: true, activity: 'bad: Open since 9:35 am. The fix "Start the kiosk server" is running', menu: '1 red' }],
    // the server answers after the fix, but its wall page does not load: a person has to look
    'kiosk server, no wall page': [kiosk({ look: 'gone', fix: { ...FIXED, check: { ...FIXED.check, state: 'not-verified', wall: false } } }), { ...mark(true), ...health(true) }, { header: 'Fault: kiosk server', tag: 'Fault found (red)', known: true, menu: '1 red' }],
    // a fix that failed, and then the server was started by hand
    'kiosk server over after a fix that failed': [kiosk({ look: 'gone', fix: { ...FIXED, state: 'failed', found: 'start' } }), { ...mark(true), ...health(true) }, { pill: 'Checks passed', tag: 'Fault is over (grey)', body: CLOSES, known: false, menu: 'none' }],
    // the questions load again, but a tablet that showed none keeps its empty page until somebody opens it again
    'questions over': [questions({ look: 'gone' }), {}, { pill: 'Fault is over', tag: 'Fault is over (grey)', next: 'Your next step | Look at each tablet | Open the kiosk page again on each tablet where the questions are missing. The newest check did not find the fault any more. When it stays that way, the incident closes by itself.', known: false, menu: '1 amber' }],
    'all tablets, one reports again': [row({ detector: 'tablets', kind: 'all-offline', title: 'All tablets offline', look: 'gone' }), {}, { tag: 'Fault is over (grey)', body: CLOSES + ' At least one tablet reports again. Each one that is still silent has an incident of its own.', known: false, menu: 'none' }],
    'a test': [cpu({ test: true, look: null }), {}, { pill: 'Test incident', tag: 'Test incident (amber)', known: true, menu: '1 amber' }]
};

test('every sign says the same in every state of an incident', () => {
    for (const [name, [inc, o, wanted]] of Object.entries(STATES)) {
        const said = signs(inc, overview(o));
        assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((k) => [k, said[k]])), wanted, name);
        // whatever the state: what needs nobody has no number and no old causes, and nothing over is called open
        if (said.menu === 'none' && inc.status === 'open') assert.doesNotMatch([said.pill, said.activity, said.body].join(' '), /\bopen\b|Open since|Flagged|Possible|Approve|Try again/, name);
        if (/Fault found|Not checked lately/.test(said.tag)) assert.notEqual(said.menu, 'none', name);
        assert.equal(/ red$/.test(said.menu), /\(red\)/.test(said.tag), name + ': red in the menu is red in the panel');
    }
    const said = signs(questions({ look: 'gone' }), overview());
    assert.match(said.band, /did not find the last fault any more\. Open the kiosk page again on each tablet where the questions are missing\. 2 tablets/);
});

test('beside another sentence the pill does not call a fault open that is over', () => {
    const silent = { ...overview(), readiness: withReadiness(overview(), { now: NOW, ages: [4560, 4580] }).readiness };
    const pill = (...list) => pageOf(list, silent).page.run('mtBandExtra(mtVerdict()).pill');
    assert.deepEqual([pill(cpu({ look: 'gone' })), pill(cpu(OLD)), pill(cpu({ look: 'gone' }), cpu({ id: 8, ...OLD }))], ['Fault is over', 'Incident open', 'Incident open']);
});

test('without the setting of the server the sentence gives no minutes', () => {
    const p = pageOf([cpu({ look: 'gone' })], overview(), {});
    assert.equal(words(p.show()), GOES + ' The incident closes by itself when it stays that way.');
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
});

test('on the other pages the number goes with the header button there', () => {
    const off = (inc, header, o) => { const p = pageOf([inc], o); p.page.parts['maintenance-page'].classList.toggle('active', false); p.page.set({ header }); p.page.run('mt.header = header'); return p.menu(); };
    // the checks after a fix passed, and the newest look is from before: the header button still says fault
    assert.equal(off(kiosk({ fix: FIXED }), { ...mark(false), ...health(true) }), '1 red');
    assert.equal(off(kiosk({ look: 'gone', fix: FIXED }), { ...mark(true), ...health(true) }), 'none');
    assert.equal(off(kiosk({ look: 'gone' }), { ...mark(false), ...health(false) }), '1 red', 'it went down again after that look');
    // the overview is from the last visit of the page. When the newest answer did not come, it does not count any more
    const kept = overview(health(true));
    assert.deepEqual([off(kiosk(OLD), {}, kept), off(kiosk(OLD), health(true), kept), off(kiosk(OLD), null, undefined)], ['1 amber', 'none', '1 amber']);
});

test('a panel that gets small while somebody is there moves nothing, and gives the place back when nobody is', () => {
    const p = pageOf([kiosk()], overview(health(true))), { page, fault } = p, gone = kiosk({ look: 'gone' }), small = () => fault.classList.contains('is-over');
    let clock = NOW;
    const wait = (ms) => { clock += ms; page.set({ clock: { now: clock } }); };
    Object.assign(fault, { offsetHeight: 420, hidden: false });
    page.run('mi.moved = Date.now()');
    assert.match(p.show(), /data-act="approve"/);
    assert.deepEqual([fault.style.minHeight || '', small()], ['', false]);
    const body = p.show(gone);
    assert.deepEqual([fault.style.minHeight, small(), /<button/.test(body)], ['420px', true, false], 'nothing in it can be pressed by mistake');
    fault.offsetHeight = 421;
    wait(19000);
    p.show(gone);
    assert.equal(fault.style.minHeight, '420px');
    wait(2000);
    p.show(gone);
    assert.equal(fault.style.minHeight, '', 'nobody moved, pressed or typed for 20 seconds');
    page.run('mi.moved = Date.now()');
    p.show(gone);
    assert.equal(fault.style.minHeight, '', 'and it does not grow again');
    // it closes while it is shown: still one sentence
    wait(5 * MIN);
    const closed = { ...gone, ...CLOSED, resolved_at: iso(clock) };
    assert.match(words(p.show(closed)), /^Closed by itself after 30 min\. .*The app cannot say what ended the fault\.$/);
    assert.deepEqual([small(), fault.dataset.tone], [true, 'green']);
    page.run('mi.pop = true');
    assert.match(p.show(closed), /How it ended.*mt-known/, 'opened from the list it is as before');
    page.run('mi.pop = false');
    // there again: everything is back at once
    p.show(gone);
    assert.match(p.show(kiosk()), /data-act="approve".*mt-known/);
    assert.deepEqual([small(), fault.style.minHeight], [false, '']);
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
