// Owner: Role 3, Jun Kai.
// The newest sign offs of visitors in every place of the admin pages that speaks of them: the band of Maintenance, the button
// in the header, the top of the Dashboard, the card of the Sign off step, the Database box, the cards of other faults, the
// card of an Operating Hours change and the Forecasts row about the sign off time. Every answer the server can give (realSaves.js) goes through every mix of opening state,
// tablets, mail, kiosk server and open incidents. The real rows, codes and page scripts run here, with stand ins for the browser.
// What is expected stands in this file as words and colours, never as a call to the code that makes them.
// Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { read, count } = require('../../backend/features/maintenance/realSaves');
const { decide } = require('../../backend/features/maintenance/readiness');
const { tabletsCheck } = require('./helpers/readiness');

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.parse('2026-12-15T06:00:00Z'); // 2 pm in Singapore
const iso = (ms) => new Date(ms).toISOString();
const PAGE = path.join(__dirname, '../../frontend/admin/js');
const script = (name) => fs.readFileSync(path.join(PAGE, `${name}.js`), 'utf8').split('\r\n').join('\n');

// ---- the answers, made from rows of the table by the real read. text: what every place has to say, warns: a warning while the kiosk is open.
// head, came: how the same is said as the headline and the line under it, when nothing else is wrong
const row = (outcome, ago) => ({ outcome, feedback_id: outcome === 'saved' ? 7 : null, save_ms: 12, received_at: new Date(NOW - ago * MIN) });
const SAVED = row('saved', 90), failed = (n, outcome = 'error') => [...Array.from({ length: n }, (_, i) => row(outcome, 5 * (i + 1))), SAVED];
// taps: the visitor of each tap that failed, the newest one first (trace/visitNumbers.js)
const tapped = (...taps) => [...taps.map((who, i) => ({ ...row('error', 5 * (i + 1)), server: 'main', visit: `mjq1x2ab-${who}` })), SAVED];
const ANSWERS = {
    'the newest one is saved': { rows: [row('saved', 5), ...failed(3)] },
    'no sign off at all': { rows: [] },
    'one was not saved': { rows: failed(1), n: 1, head: 'The newest sign off was not saved.', came: 'It was at 1:55 pm.', text: 'The newest sign off at 1:55 pm was not saved.' },
    'two were not saved': { rows: failed(2), n: 2, head: 'The newest 2 sign offs were not saved.', came: 'The last one was at 1:55 pm.', text: 'The newest 2 sign offs were not saved, the last one at 1:55 pm.' },
    'nobody saw the end of one': { rows: failed(1, 'save_unknown'), n: 1, head: 'The newest sign off has no save on record.', came: 'It was at 1:55 pm.', text: 'The newest sign off at 1:55 pm has no save on record.' },
    'four in an outage that the check saw': { rows: failed(4), n: 4, head: 'The newest 4 sign offs were not saved.', came: 'The last one was at 1:55 pm.', faults: [{ from: NOW - HOUR, to: NOW }], text: 'The newest 4 sign offs were not saved, the last one at 1:55 pm.' },
    'one visitor tapped four times': { rows: tapped(7, 7, 7, 7), n: 1, head: 'The newest sign off was not saved in 4 tries.', came: 'The last try was at 1:55 pm.', text: 'The newest sign off was not saved in 4 tries, the last one at 1:55 pm.' },
    'three visitors in five taps': { rows: tapped(9, 8, 7, 8, 7), n: 3, since: '1:35 pm', short: '3 not saved', warns: 'the newest 3 visitors could not sign off', text: 'The newest 3 visitors could not sign off, the last try at 1:55 pm.' },
    'three were not saved': { rows: failed(3), n: 3, short: '3 not saved', warns: 'the newest 3 sign offs were not saved', text: 'The newest 3 sign offs were not saved, the last one at 1:55 pm.' },
    'nobody saw the end of three': { rows: failed(3, 'save_unknown'), n: 3, short: '3 not on record', warns: 'the newest 3 sign offs have no save on record', text: 'The newest 3 sign offs have no save on record, the last one at 1:55 pm.' },
    'an earlier read of three': { rows: failed(3), n: 3, readAt: iso(NOW - 4 * MIN), short: '3 not saved', warns: 'the newest 3 sign offs were not saved', text: 'The newest 3 sign offs were not saved, the last one at 1:55 pm. This was last read at 1:56 pm.' },
    'not read': { got: { state: 'unread', why: 'read' }, text: 'The newest sign offs could not be read.' },
    'one waits in memory': { rows: failed(0), held: 1, text: 'It is not on record yet if the newest sign off was saved.' },
    'the clock was set back': { rows: [row('saved', -20)], text: 'The clock of the server PC was set back, so the newest sign offs are not known.' },
    'the clean up took them': { rows: [], alone: 40, text: 'No sign off was saved in the last 30 days.' },
    'recording is off': { got: { state: 'off' }, text: 'The server keeps no record of sign offs.' }
};
async function answers() {
    for (const a of Object.values(ANSWERS)) {
        const got = a.got || await read({ run: async () => a.rows, savedAlone: async () => ({ rows: a.alone ? [{ id: 1, t: NOW - a.alone * DAY }] : [], cut: null }), held: () => a.held || 0, now: NOW });
        a.saves = { ...count(got, a.faults), ...(a.readAt ? { readAt: a.readAt } : {}) };
    }
}

// ---- the page
function pageWith() {
    const made = {};
    const element = () => ({ innerHTML: '', textContent: '', hidden: false, title: '', dataset: {}, style: { setProperty() {} }, attrs: {}, classList: { add() {}, remove() {}, toggle() {}, contains: (c) => c === 'active' },
        matches: () => false, contains: () => false, addEventListener() {}, append() {}, focus() {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute() { return null; }, querySelector() { return (this.inner = this.inner || element()); }, querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0 }) });
    const byId = (id) => (made[id] = made[id] || element()), any = () => new Proxy({}, { get: (all, key) => (all[key] = all[key] || element()) });
    const context = vm.createContext({
        console, AbortController, performance, URL, clock: { now: NOW }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, uiIcon: (name) => name, location: { hash: '' }, answers: {},
        window: { innerWidth: 1600, innerHeight: 900, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
        sessionStorage: { getItem: () => 'system_admin' }, localStorage: { getItem: () => null, setItem() {} },
        document: { activeElement: null, body: { appendChild() {} }, addEventListener() {}, createElement: element, getElementById: (id) => byId(id), querySelector: () => null, querySelectorAll: () => [] },
        fetch: async (url) => ({ ok: true, status: 200, json: async () => (url.includes('incidents') ? { success: true, incidents: context.answers.incidents } : { success: true, alerts: context.answers.alerts }) }),
        maintenanceDependencies: require('../../backend/features/maintenance/dependencies')
    });
    const run = (code) => vm.runInContext(code, context);
    run('Date = class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } };');
    // the same few times are written again and again, which took half of the run
    run('{ const write = Date.prototype.toLocaleTimeString, kept = new Map(); Date.prototype.toLocaleTimeString = function (...how) { const key = +this + JSON.stringify(how); if (!kept.has(key)) kept.set(key, write.apply(this, how)); return kept.get(key); }; }');
    run(script('analysis').slice(script('analysis').indexOf('function escapeHtml')).split('\n}')[0] + '\n} escapeHtmlSafe = escapeHtml;');
    for (const name of ['dashboardWidgets', 'incidents', 'maintenanceVerdict', 'maintenanceLocal', 'maintenance', 'maintenanceImpact', 'maintenanceInvestigation', 'maintenanceIncidents', 'maintenanceTimeline']) vm.runInContext(script(name), context, { filename: `${name}.js` });
    // what the page paints beside these places, and the loading
    run(`incidentsFetch = () => new Promise(() => {}); incidentsStatus = {};
        miPaintAll = mtPaintTimeline = mtPaintReliability = mtPaintLive = mtTwinRepaint = mtLocalPaint = miPolicyLoad = miAutoShow = miPolicyAutoShow = mtLayout = mtlWinLoad = mtlRoomLoad = () => {}; mt.built = mt.loaded = true;`);
    Object.assign(context, { any, element });
    // the card of an Operating Hours change: its parts are only listed, and the page gets its own writers back
    run(`mi.policy.change = { id: 1, who: 'a', summary: 'b', at: '2026-12-15T05:00:00Z' };
        written = (view) => { const was = [miPanelParts, miText, miSet], card = { dataset: {}, classList: { remove() {} } }; let html = ''; miPanelParts = () => ({}); miText = () => {}; miSet = (el, text) => { html += text; };
            view(card); [miPanelParts, miText, miSet] = was; return { html, tone: card.dataset.tone }; };
        policyCard = () => written(miPolicyView).html; stepPanel = () => { mi.step = 'save'; const panel = written(miStepView); mi.step = null; return panel; };`);
    run(`mt.el = { band: element(), when: element(), step: any(), stepLine: any(), node: any(), line: any(), edge: any() };`);
    return { context, run, byId };
}
const plain = (html) => String(html).replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').replace(/&#39;/g, "'").trim();

const NEEDS = { state: 'skipped', summary: 'This step needs the database' };
const PATHS = {
    'the check passed': {}, 'the mail login fails': { mail: { state: 'warn', summary: 'Could not log in' } }, 'photos fail': { save: { state: 'warn', summary: 'A photo could not be saved', detail: { photo: 'EACCES' } } },
    'the test sign off fails': { save: { state: 'down', summary: 'No answer in time' } }, 'the database fails': { db: { state: 'down', summary: 'No answer' }, questions: NEEDS, save: NEEDS },
    'a check is running': { run: { checking: true } }, 'no check yet': { run: { state: 'unknown', note: 'The first check has not run yet', lastRun: null } }, 'the last check is too old': { run: { state: 'unknown' }, at: NOW - HOUR }, 'the clock is behind the last check': { at: NOW + 20 * MIN }
};
// where the card of the Sign off step shows a fault of its own, and where no check speaks about it
const OWN = { 'photos fail': 'warn', 'the test sign off fails': 'fail' }, FAULT = ['the test sign off fails', 'the database fails'], BLANK = ['no check yet', 'the last check is too old'];
const OPEN = { open: { open: true }, 'closed by the hours': { open: false, opensAt: iso(NOW + 19 * HOUR) }, 'closed by an admin': { open: false, byAdmin: true }, 'opening not known': { open: null } };
const TABLETS = { online: [20], none: [2 * DAY / 1000] };
const incident = (id, more) => ({ id, severity: 'critical', status: 'open', look: 'found', opened_at: iso(NOW - HOUR), last_seen_at: iso(NOW - MIN), signOff: false, evidence: {}, ...more });
const KIOSK = incident(1, { detector: 'services', kind: 'down', subject: 'kiosk', title: 'Kiosk server down (2 checks in a row)' });
const CPU = incident(2, { detector: 'spike', kind: 'high', subject: 'cpu', severity: 'warn', title: 'CPU at 97 %' }), DISK = incident(3, { detector: 'disk', kind: 'filling', severity: 'warn', signOff: true, title: 'Disk full in 14 days' });
const TABLET = incident(6, { detector: 'tablets', kind: 'offline', subject: 'Lobby', evidence: { name: 'Lobby' }, title: 'Lobby is offline' }), SLOW = incident(7, { detector: 'services', kind: 'slow', subject: 'database', title: 'Database slow' });
const stepFault = (subject, state) => incident(4, { detector: 'path', kind: 'fault', subject, evidence: { state }, title: subject + ' (3 checks in a row)' });
const FAULT_OF = { 'the check passed': [stepFault('questions', 'down')], 'the mail login fails': [stepFault('mail', 'warn')], 'photos fail': [stepFault('save', 'warn')], 'the test sign off fails': [stepFault('save', 'down')], 'the database fails': [stepFault('db', 'down')] };
// answers: what the newest check of the kiosk server found, null: that check is too old
const SERVER = {
    'the kiosk server works': { answers: true }, 'the kiosk server is down': { answers: false, incident: KIOSK }, 'it is down without an incident': { answers: false },
    'it is back up': { answers: true, incident: { ...KIOSK, look: 'gone' } }, 'its check is too old': { answers: null }
};
const OTHERS = { 'nothing else': [[], []], 'the wall screen stopped': [[], []], 'an alert': [[], [{ id: 'x', severity: 'high', title: 'Few pledges', message: 'Only 2 today.' }]], 'the CPU is high': [[CPU], []], 'the disk fills up': [[DISK], []],
    'the CPU is fine again': [[{ ...CPU, look: 'gone' }], []], 'a save fault is over': [[{ ...stepFault('save', 'down'), signOff: true, look: 'gone' }], []],
    'a fault that just ended': [[], [], [{ ...stepFault('save'), id: 5, status: 'resolved', look: null, resolved_at: iso(NOW - 3 * MIN), closing: { reason: 'quiet' } }]] };

function statusOf({ change, open, ages, saves, server: { answers, incident: down }, wall, incidents }) {
    const steps = ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 5, summary: 'fine', detail: key === 'start' ? { opensAt: null, byAdmin: false, ...open } : null, ...change[key] }));
    const state = ['down', 'warn'].find((bad) => steps.some((step) => step.state === bad)) || 'ok';
    const status = { state, note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: { at: iso(change.at || NOW - 2 * MIN), trigger: 'timer', state, steps }, ...change.run };
    const hours = open.open ? { since: NOW - 5 * HOUR, opened: true } : null;
    return { ...status, readiness: JSON.parse(JSON.stringify(decide({ status, open, hours, tablets: tabletsCheck(ages), saves, now: NOW }))),
        kioskDown: down ? { id: 1, since: iso(NOW - HOUR), gone: down.look === 'gone' } : null, openFaults: incidents.filter((i) => i.signOff).length, wall, kioskQuiet: null,
        kioskServer: { answers, open: open.open, checkedAt: iso(NOW - (answers === null ? HOUR : MIN)), stale: answers === null } };
}

test('every place says the same about the newest sign offs, whatever else is going on', async (t) => {
    await answers();
    const { context, run, byId } = pageWith(), seen = {}, tally = (name) => { seen[name] = (seen[name] || 0) + 1; };
    let mixes = 0;
    for (const [other, [more, alerts, ended = []]] of Object.entries(OTHERS)) for (const server of Object.keys(SERVER)) {
        const incidents = [SERVER[server].incident, ...more].filter(Boolean), alone = other === 'nothing else' && server === 'the kiosk server works';
        const wall = other === 'the wall screen stopped' ? { state: 'silent', lastAt: iso(NOW - 12 * MIN) } : { state: 'off' };
        context.incidents = [...incidents, ...ended];
        context.answers = { incidents: context.incidents, alerts };
        run('incidentsList = incidents; incidentsLoadedAt = clock.now; incidentsError = null;');
        await run('dashboardWidgets.load(["incidents", "alerts"], true)');
        for (const [checked, change] of Object.entries(PATHS)) for (const [opening, open] of Object.entries(OPEN)) for (const [tabs, ages] of Object.entries(TABLETS)) {
            // beside another fact that needs a look, only the checks that gave an answer, or this runs for a minute
            if (other !== 'nothing else' && (change.run || change.at || FAULT.includes(checked))) continue;
            if (other === 'a save fault is over' && OWN[checked]) continue; // the step still needs a look, so its fault is not over
            const own = OWN[checked], fault = FAULT.includes(checked), blank = BLANK.includes(checked);
            let fine = null;
            for (const [name, a] of Object.entries(ANSWERS)) {
                mixes += 1;
                context.status = statusOf({ change, open, ages, saves: a.saves, server: SERVER[server], wall, incidents });
                run('mt.overview = status; mt.failed = false; mt.checking = false; mt.stateReadAt = clock.now; mt.health = []; mt.subHtml = null; mtPaint();');
                const at = [name, checked, opening, tabs, server, other].join(', '), box = run('mt.el.node.database'), button = byId('mt-band-act');
                const said = {
                    band: { tone: run('mt.el.band.dataset.s'), head: byId('mt-verdict').textContent, line: plain(byId('mt-verdict-sub').innerHTML) },
                    header: { tone: byId('mt-status').dataset.s, head: byId('mt-status-word').textContent, line: byId('mt-status-tip').textContent },
                    dashboard: (({ tone, text, sub, id }) => ({ tone, head: text, line: sub, button: id !== undefined }))(run('dashboardWidgets.answer()')),
                    step: { tone: run('mt.el.step.save.dataset.s'), head: run('mt.el.stepLine.save.textContent'), line: run('mtStepCards().find((c) => c.key === "save").title') },
                    map: { tone: box.dataset.s, head: run('mt.el.line.database.textContent'), line: box.title }
                };
                // the Dashboard and the header on another page, where only the status was read
                run('mtPaintDot(maintenanceVerdict.verdict(status, {}))');
                const away = { dashboard: run('dashboardWidgets.answer()'), tip: byId('mt-status-tip').textContent };
                // the cards of faults: the lines after what the fault itself means. Nothing in them depends on another fault
                const rows = (alone ? [KIOSK, CPU, TABLET, SLOW, ...(FAULT_OF[checked] || [])] : []).map((inc) => { context.inc = inc; return run('miEffectRows(inc)').map(([tone, text]) => ({ tone, text })); });
                const cards = rows.flatMap((list) => list.slice(1)), means = rows.map((list) => list[0].text).join(' ');
                // the cards of the kiosk server and of the CPU speak of the checks only when the steps of a sign off passed. Email is none of them
                for (const list of rows.slice(0, 2)) assert.equal(/The latest sign off checks passed\./.test(list.map((c) => c.text)), !own && !['the database fails', 'no check yet'].includes(checked) && !(a.warns && open.open !== false), at);
                const hours = [...(alone ? run('policyCard()') : '').matchAll(/<li class="is-(\w+)">.*?<span>(.*?)<\/span>/g)].map((m) => ({ tone: m[1], text: plain(m[2]) })).filter((c) => /sign off/i.test(c.text));
                cards.push(...hours);
                // the panel behind the card of the step
                const panel = run('stepPanel()'), told = plain(panel.html);
                const speaks = !own && !blank && checked !== 'the database fails';
                if (speaks) assert.deepEqual([panel.tone, /^(Check passed|Needs a look)/.exec(told)[1]], !a.text ? ['green', 'Check passed'] : a.warns && open.open !== false ? ['amber', 'Needs a look'] : ['grey', 'Check passed'], at);
                if (a.text && speaks) assert.equal(told.split(a.text).length, 2, at + ': the panel of the step says: ' + told);
                const all = Object.values(said).flatMap((p) => [p.head, p.line]).concat(away.dashboard.text, away.dashboard.sub, away.tip, means, cards.map((c) => c.text)).join(' | ');
                assert.doesNotMatch(all, /undefined|null|NaN|Invalid|\. \.|\.\./, at);
                // the row under Forecasts tells of them only while the band warns
                const row = plain(run('mtPaintAhead({ ...status, disk: null, outlook: { signoff: { state: "steady", n: 60, median: 400, p90: 800, leftOut: 4 } } }); document.getElementById("mt-ahead").innerHTML').split('data-k="signoff"')[1].slice(1));
                assert.ok(row.startsWith(!a.warns || open.open === false ? 'Sign off time is steady' : a.short === '3 not saved' ? 'Sign offs not saved the newest 3' : 'No save on record newest 3 sign offs'), at + row);
                const sees = (p) => p.head + ' ' + p.line, isOpen = open.open !== false, warns = !!a.warns && isOpen, times = (text) => text.split(a.text).length - 1 + (a.head ? text.split(a.head + ' ' + a.came).length - 1 : 0);
                // the first of the three came at 1:45 pm, the last one at 1:55 pm
                if (warns) assert.ok(row.includes(`Since ${a.since || '1:45 pm'} no sign off has a save on record.`), at + row);

                if (!a.text) {
                    // saved, or nothing on record: no word about it, and green is green
                    assert.doesNotMatch(all, /newest (\d+ )?sign off|not saved|no record|not on record|last 30 days/i, at);
                    if (name === 'no sign off at all') assert.deepEqual(said, fine, at + ': the check alone speaks');
                    fine = said;
                    if (own === 'warn' && alone) for (const text of [said.band.head, means]) assert.match(text, /Without one it works/, at);
                    if (checked === 'the check passed' && open.open && tabs === 'online' && !incidents.length && server === 'the kiosk server works' && wall.state === 'off' && !ended.length) {
                        assert.deepEqual([said.band.tone, said.header.tone, said.step.tone, said.map.tone, said.band.head], ['ok', 'ok', 'ok', 'ok', 'Visitors can sign off.'], at);
                        if (!alerts.length) assert.equal(said.dashboard.tone, 'ok', at);
                        tally('green everywhere');
                    }
                    continue;
                }
                // the sentence that it works is never there, and nothing that speaks of it is green
                assert.doesNotMatch(all, /Visitors can sign off|Without one it work/, at);
                for (const place of ['band', 'header', 'dashboard']) assert.notEqual(said[place].tone, 'ok', `${at}: the ${place} is green`);
                assert.notEqual(said.step.tone, 'ok', at + ': the card of the step is green');
                for (const card of cards) assert.ok(card.tone !== 'ok' || !/passed|saving a sign off/.test(card.text), `${at}: ${card.text}`);
                // beside an incident the Dashboard says that the checks passed as well, and how many tablets there are stands in Maintenance
                if (['The sign off checks passed.', a.head].includes(said.band.head) && !alerts.length) assert.ok(sees(said.dashboard).includes('The sign off checks passed.') && !/tablet|Checked/.test(sees(said.dashboard)), `${at}: the Dashboard says: ${sees(said.dashboard)}`);
                if (!alerts.length || warns) assert.ok(said.dashboard.button, at + ': the Dashboard leads to Maintenance');
                if (ended.length && said.band.tone === 'off') assert.doesNotMatch(said.band.line, /online|Checked/, at + ': one line, also with how the last fault ended');
                // every place names it once. "Not known" needs no second word beside a step that failed, or "It is not known if visitors can sign off"
                const inHead = warns && !fault, unknown = !a.n && (fault || blank || (checked === 'the clock is behind the last check' && isOpen));
                if (unknown && !fault) assert.match(sees(said.band), /It is not known if visitors can sign off/, at);
                for (const [place, text] of [['band', sees(said.band)], ['Dashboard', sees(said.dashboard)], ['Dashboard on another page', away.dashboard.text + ' ' + away.dashboard.sub]]) {
                    if (!inHead) assert.equal(times(text), unknown ? 0 : 1, `${at}: the ${place} says: ${text}`);
                    else assert.equal(text.toLowerCase().split(a.warns).length - 1, 1, `${at}: the ${place} says: ${text}`);
                }
                // One or two are the headline when a kiosk with a saved one is fine, as in the header button, and never beside a fact that needs a look.
                // Under it stands when they came, then what the checks say. The Dashboard has the same order while nothing else needs somebody
                if (a.head) {
                    const rest = (line, fact) => assert.ok(line.startsWith(a.came + ' ' + fact), at + ': ' + line);
                    assert.equal(said.band.head === a.head, fine.header.tone === 'ok', `${at}: the headline is: ${said.band.head}`);
                    if (said.band.head === a.head) {
                        tally('the headline');
                        assert.equal(said.header.head, a.n === 1 && a.head.includes('no save') ? 'No save on record' : a.head.replace(/^The n/, 'N').replace(/ (was|were) not saved( in \d tries)?\.$/, ' not saved'), at);
                        assert.ok(said.header.line.startsWith(a.head + ' ' + a.came + ' Click to open'), at + ': ' + said.header.line);
                        rest(said.band.line, ended.length ? 'The sign off checks pass again. Incident closed' : 'The sign off checks passed.');
                    }
                    const top = /^(Visitors can sign off|The sign off checks passed)\.$/.test(fine.dashboard.head);
                    assert.equal(said.dashboard.head === a.head, top, `${at}: the Dashboard says: ${sees(said.dashboard)}`);
                    if (top) tally('the headline of the Dashboard'), rest(said.dashboard.line, 'The sign off checks passed. No open incident and no alert.');
                }
                // the small line belongs to the headline: when that names another fact, the sign offs come after everything about it
                const own1 = /^(The sign off checks passed|It is not known if visitors can sign off.*|The kiosk is closed by .*)\.$/.test(said.band.head);
                if (times(said.band.line)) tally(own1 ? 'first in the line' : 'last in the line'), assert.ok(own1 ? said.band.line.startsWith(a.text) : said.band.line.endsWith(a.text), `${at}: the band says: ${sees(said.band)}`);
                if (['warn', 'fault', 'fixing'].includes(run('dashboardWidgets.answer() && maintenanceVerdict.verdict(status, {}).s')) && !incidents.length && !alerts.length && times(said.dashboard.line)) assert.ok(said.dashboard.line.endsWith(a.text), `${at}: the Dashboard says: ${sees(said.dashboard)}`);
                if (said.dashboard.head === 'Few pledges' && times(said.dashboard.line)) tally('after the words of an alert'), assert.ok(said.dashboard.line.startsWith('Only 2 today. ' + a.text), at);
                if (!inHead) for (const tip of [said.header.line, away.tip]) assert.equal(times(tip), unknown ? 0 : 1, `${at}: the header says: ${tip}`);
                if (speaks || own === 'warn' || (warns && !own)) assert.equal(times(said.step.line), 1, `${at}: the step says: ${said.step.line}`);
                // the cards of the kiosk server, of the CPU, of a tablet, of a slow database and of the step that fails. The one of the database says that the save is not checked
                for (const list of rows) assert.equal(times(list.map((c) => c.text).join(' ')), checked === 'the database fails' && list === rows[4] && !a.n ? 0 : 1, at + ': ' + list.map((c) => c.text));
                if (alone && ['the check passed', 'a check is running'].includes(checked)) assert.deepEqual([hours.length, times(hours[0].text)], [1, 1], at + ': the card of the Operating Hours change');

                if (warns && fault) {
                    tally('a warning beside a step that failed');
                    assert.deepEqual([said.band.tone, said.band.head, said.step.tone], ['fault', fine.band.head, own || 'warn'], at);
                } else if (warns) {
                    tally('a warning');
                    assert.match(said.band.head, new RegExp('^Visitors may not be able to sign off: ' + a.warns), at);
                    assert.equal(said.dashboard.head, said.band.head, at);
                    // what ends it
                    for (const place of ['band', 'dashboard']) assert.match(said[place].line, /Sign off once on a tablet: a saved one ends this warning\./, at);
                    if (!own) assert.match(said.step.line, /Sign off once on a tablet: a saved one ends this warning\./, at);
                    for (const place of ['band', 'header', 'dashboard']) assert.ok(['warn', 'fault'].includes(said[place].tone), `${at}: ${place} ${said[place].tone}`);
                    assert.match(said.header.head, a.since ? /^Newest 3 visitors not saved$/ : /^(Newest 3 sign offs not saved|No save on record)$/, at);
                    if (!own) assert.deepEqual([said.step.tone, said.step.head], ['warn', a.short], at);
                    if (!own && checked !== 'no check yet') assert.deepEqual([said.map.tone, said.map.head, said.map.line], ['warn', a.short, a.text + ' The database answered its own check, so this does not show that the database is the reason.'], at);
                    if (!own) assert.equal(button.textContent, 'View the sign offs', at);
                    for (const list of rows) assert.equal(list.find((c) => times(c.text)).tone, 'bad', at);
                } else {
                    // told, and no alarm: the colours are the ones of a kiosk that is fine, only green is grey
                    tally(a.n ? 'told without a warning' : 'not known');
                    const calm = (tone, grey) => (tone === 'ok' ? grey : tone);
                    assert.equal(said.band.tone, calm(fine.band.tone, 'off'), at);
                    assert.equal(said.header.tone, calm(fine.header.tone, 'off'), at);
                    assert.equal(said.dashboard.tone, calm(fine.dashboard.tone, 'calm'), at);
                    assert.equal(said.step.tone, calm(fine.step.tone, 'idle'), at);
                    assert.deepEqual([said.map.tone, said.map.head], [fine.map.tone, fine.map.head], at + ': the box speaks of the database only');
                    assert.ok(cards.every((c) => c.tone !== 'bad'), at);
                    if (said.band.tone === 'off' && a.n && !incidents.length) tally('with the button to the list'), assert.deepEqual([button.hidden, button.textContent], [false, 'View the sign offs'], at);
                }
                // a fault that is over needs nobody: the pill says it, no sentence, and the button leads to the sign offs
                if (incidents.length && incidents.every((i) => i.look === 'gone') && server === 'the kiosk server works' && said.band.tone === 'off' && !byId('mt-pill').hidden) {
                    tally('beside a fault that is over');
                    assert.equal(byId('mt-pill-word').textContent, 'Fault is over', at);
                    assert.doesNotMatch(said.band.line, /last fault/, at);
                    if (a.n && isOpen) assert.equal(button.textContent, 'View the sign offs', at);
                }
                if (!isOpen && a.n) tally('told while the kiosk is closed');
            }
        }
    }
    // while the server does not answer, a card does not repeat what an older answer said
    context.inc = CPU;
    assert.deepEqual([run('miEffectRows(inc).length'), run('mt.failed = true; miEffectRows(inc).length')], [2, 1]);
    // a test incident stands beside any of these answers, so it does not say that nothing is wrong
    assert.equal(run('miEffect({ test: true })[0]'), 'This is a test incident. It reports no fault.');
    t.diagnostic(`${mixes} mixes: ${Object.entries(seen).map(([name, n]) => `${n} ${name}`).join(', ')}`);
    assert.equal(Object.keys(seen).length, 13);
});

test('a database that does not answer now is told first, and the sign offs beside it', async () => {
    await answers();
    const { run, byId, context } = pageWith(), base = { ages: [20], server: SERVER['the kiosk server works'], wall: { state: 'off' }, incidents: [] };
    await run('incidentsList = []; incidentsLoadedAt = clock.now; incidentsError = null; answers = { incidents: [], alerts: [] }; dashboardWidgets.load(["incidents", "alerts"], true)');
    for (const [mode, answersNow, head] of [['down', false, 'Not reachable'], ['mixed', false, 'Comes and goes'], ['partial', true, 'Parts not read'], ['back', true, 'Answers again']]) for (const open of Object.values(OPEN)) for (const [name, a] of Object.entries(ANSWERS)) for (const change of a.warns ? [{}, PATHS['no check yet']] : [{}]) {
        context.status = statusOf({ ...base, change, open, saves: a.saves });
        context.local = { database: { answers: answersNow, kind: answersNow ? null : 'unreachable', reason: null, checkedAt: iso(NOW - 5000), ms: 5, reuseMs: 3000 }, steps: [], evidence: null };
        run(`maintenanceLocal.judge = () => '${mode}'; mt.local = local; mt.overview = status; mt.failed = mt.checking = false; mt.stateReadAt = clock.now; mt.health = []; mt.subHtml = null; mtPaint();`);
        const at = [name, mode, JSON.stringify(open)].join(', '), box = run('mt.el.node.database'), top = run('dashboardWidgets.answer()'), band = byId('mt-verdict').textContent + ' ' + plain(byId('mt-verdict-sub').innerHTML);
        // the box and the steps speak of the database, and no line starts with "They came" without its sentence
        assert.deepEqual([box.dataset.s, run('mt.el.line.database.textContent'), run('mt.el.stepLine.save.textContent'), byId('mt-status').dataset.s], ['warn', head, 'Not known now', 'warn'], at);
        assert.match(top.text, /database/i, at);
        for (const text of [band, top.text + ' ' + top.sub]) {
            assert.doesNotMatch(text, /Visitors can sign off/, at);
            if (a.text) assert.equal(text.split(a.text).length - 1 || (text.toLowerCase().includes(a.warns) && /They came from/.test(text) ? 1 : 0), 1, at + ': ' + text);
        }
        if (a.text) assert.doesNotMatch(top.sub, /They came/, at);
        if (a.text) assert.equal(byId('mt-status-tip').textContent.split(a.text).length, 2, at + ': the header');
    }
});

test('a kiosk server incident that a person closed: the sign off that was not saved stays the headline, and the line tells how it ended', async () => {
    await answers();
    const { context, run, byId } = pageWith(), one = ANSWERS['one was not saved'];
    context.incidents = [{ ...KIOSK, status: 'resolved', look: null, resolved_at: iso(NOW - 3 * MIN), resolved_by: 'mei', closing: { reason: 'person' } }];
    context.status = statusOf({ change: PATHS['the check passed'], open: OPEN.open, ages: TABLETS.online, saves: one.saves, server: SERVER['the kiosk server works'], wall: { state: 'off' }, incidents: [] });
    run('incidentsList = incidents; incidentsLoadedAt = clock.now; incidentsError = null; mt.overview = status; mt.failed = false; mt.checking = false; mt.stateReadAt = clock.now; mt.health = []; mt.subHtml = null; mtPaint();');
    assert.deepEqual([byId('mt-verdict').textContent, plain(byId('mt-verdict-sub').innerHTML)], [one.head, one.came + ' The sign off checks passed. Incident closed by mei after 57 min.']);
    // not known, and the headline speaks of the checks: the sentence about the sign offs stands right after it
    context.other = statusOf({ change: PATHS['the check passed'], open: OPEN.open, ages: TABLETS.online, saves: ANSWERS['not read'].saves, server: SERVER['the kiosk server works'], wall: { state: 'off' }, incidents: [] });
    run('mt.overview = other; mt.subHtml = null; mtPaint();');
    assert.deepEqual([byId('mt-verdict').textContent, plain(byId('mt-verdict-sub').innerHTML)], ['The sign off checks passed.', 'The newest sign offs could not be read. Incident closed by mei after 57 min.']);
    run('mt.overview = status;');
    // marked as a false alarm: that is said about the fault, never about the sign off
    Object.assign(context.incidents[0], { verdict: 'false-alarm', verdict_by: 'mei', verdict_at: iso(NOW - 3 * MIN) });
    run('incidentsList = incidents; mt.subHtml = null; mtPaint();');
    assert.deepEqual([byId('mt-verdict').textContent, plain(byId('mt-verdict-sub').innerHTML)], [one.head, one.came + ' The latest check passed. The last fault was marked as a false alarm by mei. 1 tablet is online. Checked 2 min ago.']);
    context.incidents[0].verdict = null;
    // the checks closed it: that the server answers again stands in the same place
    context.incidents[0].closing.reason = 'quiet';
    run('incidentsList = incidents; mt.subHtml = null; mtPaint();');
    assert.deepEqual([byId('mt-verdict').textContent, /^It was at 1:55 pm\. The kiosk server answers again\. Incident closed/.test(plain(byId('mt-verdict-sub').innerHTML))], [one.head, true]);
});
// <Jun Kai end>
