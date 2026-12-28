// Owner: Role 3, Jun Kai. <Jun Kai start>
// The five steps of a sign off at the top of the Maintenance page: what an open incident and a database that does not work
// say about them, the panel a click opens, the line about the past week, and the short list of what happened. It runs the
// page's own scripts with stand-ins for the parts of the page they write to.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const playbooks = require('../../backend/features/aiops/playbooks');
const { incidentPage } = require('./helpers/incidentPage');

process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC

const NOW = Date.parse('2026-12-22T02:00:00Z'), MIN = 60000, DAY = 24 * 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').trim();
const PAGE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8');
const cards = ['mtStepCards', 'mtVerdict'].map((name) => new RegExp('function ' + name + '\\(\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0]).join('\n');

const passed = [['start', 'The start screen loads'], ['db', 'The database saves and reads'], ['questions', '3 questions load'], ['save', 'A test sign off was saved and undone'], ['mail', 'Ready to send']];
const overview = (more = {}, change = {}) => ({ state: 'ok', alarms: 'on', faults: [], week: null, lastRun: { at: iso(NOW - 2 * MIN), state: 'ok',
    steps: passed.map(([key, summary]) => ({ key, state: 'ok', ms: 12, summary, detail: key === 'questions' ? { count: 3 } : null, ...change[key] })) }, ...more });
let nextId = 0;
const incident = (more) => ({ id: ++nextId, detector: 'path', kind: 'down', subject: 'questions', severity: 'critical', status: 'open', title: 'Feedback questions not loading (2 checks in a row)', occurrences: 2,
    opened_at: iso(NOW - 10 * MIN), last_seen_at: iso(NOW - MIN), resolved_at: null, resolved_by: null, verdict: null, evidence: {}, ...more });
const slowDatabase = (more) => incident({ detector: 'services', kind: 'slow', subject: 'database', severity: 'warning', title: 'Database slow: 1,240 ms, usually 12 ms', ...more });
const closed = (ago, more) => incident({ status: 'resolved', resolved_by: 'auto', opened_at: iso(NOW - ago - 13 * MIN), last_seen_at: iso(NOW - ago - 5 * MIN), resolved_at: iso(NOW - ago), ...more });

// the page of a System Admin with this overview, these incidents and these health checks
function pageOf({ o = overview(), incidents = [], health = [] } = {}) {
    const page = incidentPage(NOW);
    page.run(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceLocal.js'), 'utf8') + '\n' + cards);
    page.set({ o, incidents, health });
    page.run('mt.overview = o; mt.health = health; mt.localMode = null; incidentsList = incidents; incidentsLoadedAt = Date.now(); mi.html = new WeakMap(); mtIncidentsRepaint = () => {}; incidentsDetail.clear(); loadIncidentDetail = () => {};');
    return page;
}
const step = (page, key) => page.run('mtStepCards()').find((c) => c.key === key);

test('an open incident colours its step, and a test incident colours none', () => {
    const page = pageOf({ incidents: [incident()] });
    assert.deepEqual([step(page, 'questions').s, step(page, 'questions').text, step(page, 'save').s], ['fail', 'Fault open', 'ok']);
    assert.equal(step(pageOf({ incidents: [incident({ test: true })] }), 'questions').s, 'ok');
    assert.equal(step(pageOf({ incidents: [closed(5 * MIN)] }), 'questions').s, 'ok', 'a closed one says nothing about now');
    // the check itself failed: its own words stay
    const failed = overview({ state: 'down' }, { questions: { state: 'down', ms: null, summary: 'The questions route answered 500' } });
    assert.equal(step(pageOf({ o: failed, incidents: [incident()] }), 'questions').text, 'Not loading');
    // two incidents of one step: the worse one counts, in any order
    const both = [slowDatabase(), incident({ subject: 'db', title: 'Sign offs cannot be saved' })];
    for (const list of [both, [...both].reverse()]) assert.equal(step(pageOf({ incidents: list }), 'db').s, 'fail');
});

test('a slow database shows the time of its last health check, and no old time as if it were now', () => {
    const slow = (health) => { const c = step(pageOf({ incidents: [slowDatabase()], health }), 'db'); return [c.s, c.text]; };
    assert.deepEqual(slow([{ key: 'database', status: 'warn', latencyMs: 1240 }]), ['warn', 'Slow: 1.24 s']);
    // an incident about something else than slow answers
    assert.equal(step(pageOf({ incidents: [slowDatabase({ kind: 'down' })], health: [{ key: 'database', status: 'warn', latencyMs: 1240 }] }), 'db').text, 'Fault open');
    // the newest check was quick again, had no time, or there is none
    for (const health of [[{ key: 'database', status: 'ok', latencyMs: 11 }], [{ key: 'database', status: 'warn' }], [{ key: 'server', status: 'warn', latencyMs: 900 }], [], null]) {
        assert.deepEqual(slow(health), ['warn', 'Fault open'], JSON.stringify(health));
    }
});

test('while the database does not work, Saving says so and the steps that need it claim nothing', () => {
    // an answer of the outage panel, and the overview from the last check before the database stopped
    const answer = (more) => ({ at: iso(NOW), live: { everyMs: 30000, windowMs: 30 * MIN, servers: [], path: null, kiosk: null }, unavailable: [], preserved: null,
        database: { answers: false, reason: 'ECONNREFUSED', ms: 4, checkedAt: iso(NOW - 1000), waitMs: 1500, lastAnsweredAt: iso(NOW - 5 * MIN), lastAnsweredFrom: 'path', ...more } });
    const steps = (local, o) => { const page = pageOf({ o }); page.set({ local }); page.run('mt.local = local; mt.localMode = maintenanceLocal.shows(local) ? "down" : null'); return Array.from(page.run('mtStepCards()'), (c) => [c.key, c.s, c.text]); };
    const down = steps(answer());
    const box = (() => { const page = pageOf(); page.set({ local: answer() }); return page.run("(() => { const nodes = { database: { s: 'ok', line: 'Running', title: '' } }; maintenanceLocal.tone(nodes, local, 'down'); return nodes.database; })()"); })();
    assert.equal(box.s, 'warn', 'the Database box of the map');
    assert.deepEqual(down, [['start', 'ok', 'Opens'], ['questions', 'idle', 'Not known now'], ['save', 'idle', 'Not known now'], ['db', 'warn', box.line], ['mail', 'ok', 'Ready to send']]);
    // a step whose own check failed stays red
    const failed = steps(answer(), overview({ state: 'down' }, { questions: { state: 'down', ms: null, summary: 'No answer in 5 s' } }));
    assert.deepEqual(failed[1], ['questions', 'fail', 'Not loading']);
    // the panel of each step can be painted meanwhile, in every state the database can be in and before the first check
    for (const mode of [null, 'down', 'mixed', 'partial', 'back']) for (const o of [overview(), null, overview({ lastRun: null }), overview({}, { mail: { summary: '', ms: null } })]) {
        const page = pageOf({ o });
        page.set({ local: answer(), mode });
        page.run('mt.local = local; mt.localMode = mode');
        for (const key of ['start', 'questions', 'save', 'db', 'mail']) {
            page.run(`mi.step = '${key}'; miStepView(document.getElementById('mt-fault'))`);
            assert.match(words(page.parts['mt-f-body'].innerHTML), /^What this step checks [A-Z].+?\. Check again/, key + ' ' + mode);
            assert.doesNotMatch(words(page.parts['mt-f-body'].innerHTML), /undefined|null|\.\.|\. ,/, key + ' ' + mode);
        }
    }
    // the database answers, or nobody asked it: the last check counts
    for (const local of [answer({ answers: true, reason: null }), null]) assert.deepEqual(steps(local).map((c) => c[1]), ['ok', 'ok', 'ok', 'ok', 'ok']);
});

test('a click on a step opens its incident, the policy that closed the kiosk, or what its check saw', () => {
    const page = pageOf({ incidents: [slowDatabase()] }), open = () => page.run('[mi.faultId, mi.part, mi.step, mi.policyOn, miPanelStep()]');
    const id = String(page.run('incidents[0].id'));
    page.run("mi.part = 'kiosk'; miShowStep('mail')");
    assert.deepEqual([...open()], [null, null, 'mail', false, 'mail']);
    page.run("miShowStep('db')");
    assert.deepEqual([...open()], [id, null, null, false, 'db'], 'its open incident');
    page.run("miShowStep('db')");
    assert.deepEqual([...open()], [null, null, null, false, null], 'a second click closes it');
    // a change of the hours that closed the kiosk. Once an admin kept it, the step shows its check again
    page.run("mi.policy.change = { id: 4, kept: false }; miShowStep('start')");
    assert.deepEqual([...open()], [null, null, null, true, 'start']);
    page.run("miShowStep('start'); mi.policy.change.kept = true; miShowStep('start')");
    assert.deepEqual([...open()], [null, null, 'start', false, 'start']);
    page.run("mi.policy.change.kept = false; miShowStep('mail')");
    assert.deepEqual([...open()], [null, null, 'mail', false, 'mail'], 'the change of the hours belongs to the start screen only');
    // a test incident does not stand in the way, and a step nobody knows opens nothing
    const other = pageOf({ incidents: [slowDatabase({ test: true })] });
    other.run("miShowStep('db')");
    assert.equal(other.run('mi.step'), 'db');
    other.run("miShowStep('constructor'); miShowStep('nothing')");
    assert.equal(other.run('mi.step'), 'db');
});

test('a wall that stopped has its own words in the panel, and nobody is told that the kiosk has a problem', () => {
    const wall = (more) => incident({ kind: 'fault', subject: 'wall', severity: 'warn', title: 'Wall screen stopped loading its leaves', evidence: { step: 'wall', state: 'silent', summary: 'No wall page has loaded its leaves since 09:48' }, ...more });
    const row = wall(), { top, left, right, html } = panelOf(row, { help: playbooks.helpFor(row, null) });
    assert.equal(top, 'The page on the wall does not load its leaves. Visitors do not need it to sign off.');
    assert.match(left, /^Your next step Go to the wall screen and open http:\/\/localhost:3003\/tree in its browser again\./);
    assert.doesNotMatch(left, /Tell visitors|may get stuck/);
    assert.equal((/<ol class="inc-steps">([\s\S]*?)<\/ol>/.exec(html)[1].match(/<li>/g) || []).length, 3);
    assert.match(html, /<summary>For the technical team<\/summary>/);
    assert.match(right, /^What was found Flagged: wall screen, no wall page has loaded its leaves since 09:48 Check again/);
    // a click on the Tree wall box shows what the box says, not that nobody watches it
    const box = (state) => {
        const page = pageOf({ o: overview({ wall: { state, kind: '3d', lastAt: iso(NOW - 12 * MIN), incidentId: null, quiet: null } }) });
        page.run("MT_NODES.tree = { name: 'Tree wall', about: '' }; mi.part = 'tree'; miPartView(document.getElementById('mt-fault'))");
        return [words(page.parts['mt-f-tag'].innerHTML), words(page.parts['mt-f-body'].innerHTML)];
    };
    assert.equal(box('unread')[0], 'Could not be read');
    assert.match(box('unread')[1], /Could not be read\. It could not be read when a wall page last loaded its leaves\./);
    assert.doesNotMatch(box('brief')[1], /Not monitored/);
    // the tiles of the incident
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/incidents.js'), 'utf8');
    const facts = vm.runInContext(source + '\nincidentFacts;', vm.createContext({ document: { addEventListener() {} }, window: {}, console }));
    assert.deepEqual([facts(row)[0].label, facts(row)[0].value], ['Wall screen', 'Leaves not loading']);
    // and it belongs to that box
    assert.equal(pageOf({ incidents: [row] }).run('miPartOf(incidents[0])'), 'tree');
});

test('the map keeps its height while the words about one of its boxes stand under it', () => {
    const page = pageOf(), map = page.parts['mt-map'];
    map.offsetHeight = 420;
    const hold = (on, height) => { map.offsetHeight = height; page.run('miHoldMap(' + on + ')'); return map.style.minHeight; };
    // the first height counts, also when the page paints again while the words are open
    assert.deepEqual([hold(true, 420), hold(true, 300), hold(false, 300), hold(true, 380)], ['420px', '420px', '', '380px']);
});

test('the panel of a step says what it checks, what the check saw and the last fault of that step only', () => {
    const say = (page, key) => { page.run(`mi.step = '${key}'; miStepView(document.getElementById('mt-fault'))`); return { tag: words(page.parts['mt-f-tag'].innerHTML), title: page.parts['mt-f-title'].textContent, sub: page.parts['mt-f-sub'].textContent, body: words(page.parts['mt-f-body'].innerHTML), foot: words(page.parts['mt-f-foot'].innerHTML), tone: page.parts['mt-fault'].dataset.tone }; };
    const fine = say(pageOf({ incidents: [closed(DAY), closed(DAY / 2, { subject: 'save', title: 'Feedback cannot be saved' })] }), 'questions');
    assert.deepEqual([fine.tone, fine.tag, fine.title, fine.sub, fine.foot], ['green', 'Check passed', 'Questions', 'Last checked at 9:58 am.', '']);
    assert.match(fine.body, /^What this step checks The kiosk loads the questions of the feedback form, .* They come from the database\. 3 questions load, 12 ms\. Check again Last fault: Feedback questions not loading \(2 checks in a row\), ended Mon 10:00 am, the incident closed\.$/);
    assert.doesNotMatch(fine.body, /cannot be saved/);
    // a failed check, a step that was not tried, and an answer that did not come
    const failed = pageOf({ o: overview({ state: 'down' }, { questions: { state: 'down', ms: null, summary: 'No answer in 5 s' }, save: { state: 'skipped', ms: null, summary: 'Not checked: needs questions' } }) });
    assert.deepEqual([say(failed, 'questions').tone, say(failed, 'questions').tag, say(failed, 'save').tag], ['red', 'Check failed', 'Not checked']);
    assert.match(say(failed, 'questions').body, /Not loading\. No answer in 5 s\. Check again/);
    assert.match(say(failed, 'save').body, /Not tried\. Not checked: needs questions\. Check again/);
    failed.run('mt.failed = true');
    const lost = say(failed, 'questions');
    assert.deepEqual([lost.tone, lost.tag, lost.sub], ['grey', 'Not checked', '']);
    assert.match(lost.body, /Not known\. The page has no new answer from the server\./);
    // closed by the Operating Hours: the way to that page
    const shut = pageOf({ o: overview({ readiness: { open: false, byAdmin: false } }) });
    assert.deepEqual([say(shut, 'start').tag, say(shut, 'start').foot, say(shut, 'mail').tag, say(shut, 'mail').foot, say(pageOf(), 'start').foot], ['Closed', 'Open Operating Hours', 'Check passed', '', '']);
});

// the fault panel of one incident with the detail the server sends for it: the line under the title, the left and the right
function panelOf(row, data, error) {
    const page = pageOf({ incidents: [row] });
    page.set({ id: String(row.id), data, error });
    page.run("if (data || error) incidentsDetail.set(id, data ? { data } : { error }); mi.faultId = id; miFaultView(document.getElementById('mt-fault'))");
    return Object.assign(sides(page), { page });
}
function sides(page) {
    const [top, rest = ''] = page.parts['mt-f-body'].innerHTML.split('<div class="mt-todo">'), [left, right = ''] = rest.split('</div><div class="mt-known">');
    return { top: words(top), left: words(left), right: words(right), html: page.parts['mt-f-body'].innerHTML };
}

test('the fault panel has what it means on top, one next step on the left and what was found on the right', () => {
    const row = incident({ evidence: { state: 'down', summary: 'The questions answered 500', runs: 2 } });
    const { top, left, right, html } = panelOf(row, { help: playbooks.helpFor(row, null) });
    assert.equal(top, 'The feedback form shows no questions.');
    // the list begins with something to do: what visitors meet stands on top already
    assert.match(left, /^Your next step Tell visitors who wait Press Skip Feedback on the page without questions: the pledge comes next\.[^<]* Press Check again on this incident/);
    // the log file is there, folded away under the three steps
    assert.equal((/<ol class="inc-steps">([\s\S]*?)<\/ol>/.exec(html)[1].match(/<li>/g) || []).length, 3);
    assert.match(html, /<details class="mt-proc inc-team"><summary>For the technical team<\/summary><ul>(?:(?!<\/ul>)[\s\S])*app-events-server\.jsonl/);
    assert.doesNotMatch(left, /Visitors may not be able to answer the feedback form/);
    assert.match(right, /^What was found Flagged: questions, the questions answered 500, 2 failed checks in a row Check again/);
    assert.equal(html.split('mt-go-k').length - 1, 1);
    // the mail and the incident file have no such line above their list, so they still get that sentence
    assert.equal(playbooks.helpFor(row, null).steps[0].text, 'Visitors may not be able to answer the feedback form.');
    const start = incident({ subject: 'start', title: 'Kiosk start screen not loading (2 checks in a row)' });
    assert.match(panelOf(start, { help: playbooks.helpFor(start, null) }).left, /^Your next step Tell visitors who wait The kiosk has a problem [^<]* Open the kiosk page on one tablet/);
    // no advice yet is one line with its button, and advice gets its box
    assert.match(html, /<div class="mt-adv is-ask">/);
    assert.match(panelOf(incident({ advice: { source: 'rules', at: iso(NOW - MIN), summary: 'Look at the disk.', likelyCauses: [] } }), {}).html, /<div class="mt-adv">/);
    // the flagged line of a closed incident is no fault of now, so its dot is grey and there is nothing to check again
    const over = panelOf(closed(DAY), { help: null });
    assert.match(over.html, /<div class="mt-flag is-past">/);
    assert.doesNotMatch(html, /is-past/);
    assert.doesNotMatch(over.right, /Check again/);
});

test('while the detail of an incident is read the panel does not say that no fix can run', () => {
    const row = incident(), wait = panelOf(row, null), lost = panelOf(row, null, 'No answer');
    assert.equal(wait.left, 'Your next step Reading the incident.');
    assert.equal(lost.left, 'Your next step The details of this incident could not be read. Reload the page to try again.');
    assert.equal(panelOf(row, {}).left, 'Your next step A person has to look at this one No fix can run for this one, so a person has to do it.');
    assert.equal(panelOf(row, { fixKind: true }).left, 'Your next step A person has to look at this one Fixes are switched off, so nothing starts by itself. A System Admin can switch them on in Detection settings.');
});

test('only the checks after a real start say that something is being fixed', () => {
    const page = pageOf(), topic = (fix) => { page.set({ fix }); return page.run("miFixTopic({ status: 'open' }, fix)"); }, check = { state: 'checking' };
    assert.deepEqual([{ state: 'started', check }, { state: 'started', test: true, check }, { state: 'started', dryRun: true, check }, { state: 'running' }].map(topic), ['Being fixed', 'What happened', 'What happened', 'Being fixed']);
});

test('a kiosk that was closed in opening hours asks whether that was on purpose, and only a System Admin gets the buttons', () => {
    const card = (more = {}, role = 'system_admin', doing = null) => {
        const page = pageOf();
        page.set({ change: { id: 4, at: iso(NOW - 9 * MIN), who: 'jane', summary: 'switched the kiosk to closed', kept: null, ...more }, role, doing });
        page.run("sessionStorage = { getItem: () => role }; mi.policy.change = change; mi.policy.doing = doing; miPolicyView(document.getElementById('mt-fault'))");
        return sides(page);
    };
    const asked = card();
    assert.equal(asked.left, 'Your next step Was the kiosk closed on purpose? If nobody meant to close it, restore the previous settings and the kiosk opens again. Restore previous settings Keep it closed');
    assert.match(asked.right, /^What was found Changed: jane switched the kiosk to closed in Operating Hours/);
    assert.match(asked.html, /data-act="policy-undo" data-id="4">Restore previous settings<\/button><button type="button" class="mt-btn" data-act="policy-keep" data-id="4">Keep it closed</);
    const staff = card({}, 'admin');
    assert.equal(staff.left, 'Your next step A System Admin can restore the previous settings or keep the kiosk closed.');
    assert.doesNotMatch(staff.html, /<button/);
    assert.match(card({ kept: { by: 'jane', at: iso(NOW - MIN) } }).left, /^What happened Kept by jane/);
    assert.match(card({}, 'system_admin', 'undo').left, /^Being restored Restoring the previous settings/);
    // once it was put back there is no change left to name, so the right side has no heading over nothing
    const page = pageOf();
    page.set({ undone: { at: iso(NOW - MIN), who: 'jane' } });
    page.run("mi.policy.change = null; mi.policy.undone = undone; miPolicyView(document.getElementById('mt-fault'))");
    assert.match(sides(page).left, /^What happened Previous settings restored .* by jane/);
    assert.equal(sides(page).right, '');
});

test('the line about the past 7 days counts what the server counted, and nothing it did not say', () => {
    const line = (week, incidents = [], failed = false) => { const page = pageOf({ o: overview({ week }), incidents }); page.run('mt.failed = ' + failed + '; mtPaintWeek()'); const part = page.parts['mt-week']; assert.equal(part.hidden, !part.textContent); return part.textContent; };
    const from = iso(NOW - 7 * DAY);
    assert.equal(line({ from, passed: 740, checks: 748 }), '740 of 748 sign off checks passed in the past 7 days.');
    assert.equal(line({ from, passed: 2016, checks: 2016 }), 'All 2,016 sign off checks passed in the past 7 days.');
    assert.equal(line({ from, passed: 0, checks: 3 }), '0 of 3 sign off checks passed in the past 7 days.');
    // a mail login that does not work stops no sign off, and it is the reason why the timeline is amber
    assert.equal(line({ from, passed: 2015, checks: 2015, mail: 1652 }), 'All 2,015 sign off checks passed in the past 7 days. Email needed a look 1,652 times.');
    assert.equal(line({ from, passed: 2006, checks: 2015, mail: 1 }), '2,006 of 2,015 sign off checks passed in the past 7 days. Email needed a look once.');
    assert.equal(line({ from, passed: 3, checks: 3, mail: 3 }), 'All 3 sign off checks passed in the past 7 days. Email needed a look 3 times.');
    // the note of the Reliability card asks the same question
    const asked = (week, failed) => { const page = pageOf({ o: overview({ week }) }); page.run('mt.failed = ' + failed); return page.run('mtWeekMail()'); };
    assert.deepEqual([asked({ from, passed: 3, checks: 3, mail: 2 }, false), asked({ from, passed: 3, checks: 3, mail: 2 }, true), asked(null, false)], [2, 0, 0]);
    for (const mail of [0, undefined, null, 'x', 4, -1]) assert.equal(line({ from, passed: 3, checks: 3, mail }), 'All 3 sign off checks passed in the past 7 days.');
    // no answer from the server now, no check yet, no numbers, and numbers that cannot be right
    assert.equal(line({ from, passed: 740, checks: 748 }, [], true), '');
    for (const week of [null, { from }, { from, passed: 0, checks: 0 }, { from, passed: 5 }, { from, passed: 9, checks: 8 }, { from, passed: 'x', checks: 'y' }]) assert.equal(line(week), '', JSON.stringify(week));
    // a problem that an automatic restart ended counts, and only then: not one of a test, a false alarm, a restart that did
    // not last or a problem that ended without one
    const all = { from, passed: 8, checks: 8 }, alone = 'All 8 sign off checks passed in the past 7 days.';
    const restarted = (more) => closed(DAY, { detector: 'services', kind: 'restarted', subject: 'admin', evidence: { held: true }, ...more });
    assert.equal(line(all, [restarted()]), alone + ' 1 problem closed after an automatic fix or restart.');
    assert.equal(line(all, [restarted(), restarted()]), alone + ' 2 problems closed after an automatic fix or restart.');
    for (const other of [restarted({ test: true }), restarted({ verdict: 'false-alarm' }), restarted({ evidence: { held: false } }), restarted({ resolved_at: iso(NOW - 8 * DAY) }), closed(DAY)]) assert.equal(line(all, [other]), alone);
});

test('Recent activity shows the three newest rows, and See all the rest', () => {
    const page = pageOf({ incidents: [1, 2, 3, 4, 5].map((n) => closed(n * DAY)) }), list = page.parts['mt-feed-list'], all = page.parts['mt-feed-all'];
    const rows = () => list.innerHTML.split('class="mt-row"').length + list.innerHTML.split('class="mt-row is-new"').length - 2;
    page.run('mtPaintFeed()');
    assert.deepEqual([rows(), all.hidden], [3, false]);
    page.run('miFeedAll()');
    assert.deepEqual([rows() > 3, all.hidden, list.tabIndex], [true, true, -1]);
    page.run('mtPaintFeed()');
    assert.equal(rows() > 3, true, 'and it stays that way when the page paints again');
    const few = pageOf({ incidents: [closed(DAY)] });
    few.run('mtPaintFeed()');
    assert.equal(few.parts['mt-feed-all'].hidden, true, 'nothing more to show');
});

test('an open incident stands on top of Recent activity, and a passed check only shows while nothing is open', () => {
    const rows = (given) => JSON.parse(pageOf(given).run('JSON.stringify(miFeedRows().map((r) => [r.kind, r.title]))'));
    const over = closed(5 * MIN, { closing: { reason: 'quiet' } }), fine = ['ok', 'All 5 checks passed'], done = ['ok', 'Feedback questions not loading (2 checks in a row)'];
    assert.deepEqual(rows({ incidents: [over] }), [fine, done]);
    assert.deepEqual(rows({ incidents: [over, slowDatabase()] }), [['bad', 'Database slow: 1,240 ms, usually 12 ms'], done], 'opened before the other one closed');
    assert.deepEqual(rows({ incidents: [slowDatabase({ test: true })] }), [fine, ['test', 'Test: Database slow: 1,240 ms, usually 12 ms']], 'a test incident never looks like a fault');
    // a check that failed: its own row until its incident is in the list
    const down = (faults) => overview({ state: 'down', faults }, { questions: { state: 'down', summary: 'No answer in 5 s' } });
    const own = incident();
    assert.deepEqual(rows({ o: down([{ step: 'questions', severity: 'critical' }]), incidents: [over] }), [['bad', 'Check failed: Questions'], done]);
    assert.deepEqual(rows({ o: down([{ step: 'questions', severity: 'critical', incidentId: own.id }]), incidents: [over, own] }), [['bad', own.title], done]);
    assert.deepEqual(rows({ o: down([{ step: 'questions', severity: 'critical' }]), incidents: [slowDatabase()] }).map(([kind]) => kind), ['bad', 'bad'], 'another open incident does not hide it');
    assert.deepEqual(rows({ o: overview({}, { mail: { state: 'warn', summary: 'Not ready' } }) }), [['look', 'Needs a look: Email']]);
    const part = pageOf({ o: overview({}, { save: { state: 'skipped' }, db: { state: 'unknown' } }) }).run('miFeedRows()')[0];
    assert.deepEqual([part.title, part.how], ['3 of 5 checks passed', 'The rest could not be checked.']);
});

test('a row of Recent activity says when and how it ended, or since when it is open, and opens its file', () => {
    const page = pageOf({ incidents: [slowDatabase(), closed(20 * MIN, { closing: { reason: 'quiet' } }), closed(3 * DAY, { resolved_by: 'jane' })] }), list = page.parts['mt-feed-list'];
    page.run('mtPaintFeed()');
    const [open, itself, person] = list.innerHTML.split('<button').slice(1);
    assert.equal(words('<button' + open), 'Database slow: 1,240 ms, usually 12 ms Open since 9:50 am');
    assert.match(words('<button' + itself), /2 checks in a row\) Ended 9:40 am, closed by itself after 13 min$/);
    assert.match(words('<button' + person), / Ended Sat 10:00 am, closed by jane after 13 min$/);
    // a restart is one moment, and nobody saw the end of an outage that was only noticed later
    const word = (more) => pageOf({ incidents: [closed(5 * MIN, more)] }).run('miEndedAt(incidentsList[0])');
    assert.deepEqual([word({ kind: 'restarted', subject: 'server', detector: 'services' }), word({ closing: { reason: 'database-back', endKnown: false } }), word({ verdict: 'false-alarm' })], ['', 'Last failed check ', 'Ended ']);
    for (const row of [open, itself, person]) assert.match(row, /data-act="file" data-inc="\d+" title="Open the incident file"/);
    const check = pageOf();
    check.run('mtPaintFeed()');
    assert.equal(words(check.parts['mt-feed-list'].innerHTML), 'All 5 checks passed 9:58 am');
    assert.ok(!check.parts['mt-feed-list'].innerHTML.includes('<button'), 'a check has no file to open');
});

test('False alarm asks first, because it closes the incident', async () => {
    const page = pageOf({ incidents: [incident({ id: 7 })] });
    page.run('did = []; asked = []; answer = false; incidentAction = (id, what, el, body) => did.push([id, what, body.verdict]); uiConfirm = async (options) => { asked.push(options); return answer; }; onPage = true; mi.faultId = "7";');
    page.set({ showNotification: (text) => page.run('did').push(text) });
    page.parts['maintenance-page'] = { classList: { contains: () => page.run('onPage') } };
    await page.run('miAskFalse(7, null)');
    assert.match(page.run('asked[0].message'), /^"[^"]+", found .+[.]\nMarks this as a false alarm and closes it[.]/, 'it says which incident');
    assert.equal(page.run('did.length'), 0);
    await page.run('answer = true; miAskFalse(7, null)');
    assert.equal(page.run('JSON.stringify(did)'), '[[7,"verdict","false-alarm"]]');
    // Back opened the panel of another incident while the question was there, or closed it, or led to another page
    for (const change of ['mi.faultId = "8"', 'mi.faultId = null', 'onPage = false']) {
        page.run('did = []; mi.faultId = "7"; onPage = true; uiConfirm = async (options) => { asked.push(options); ' + change + '; return true; };');
        await page.run('miAskFalse(7, null)');
        assert.deepEqual([page.run('asked.at(-1).still()'), page.run('did.join()')], [false, 'Nothing was changed, because the page does not show this incident any more.'], change);
    }
});

test('Recent feedback shows the three newest, See all the rest, and an empty week is one line', () => {
    const page = pageOf(), list = page.parts['mt-sign-list'], all = page.parts['mt-sign-all'];
    page.run(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceSubmissions.js'), 'utf8'));
    const load = (n) => page.run(`rf.loaded = true; rf.order = Array.from({ length: ${n} }, (_, i) => 't' + i); rf.order.forEach((id, i) => rf.traces.set(id, { id, received_at: new Date(${NOW} - i * 60000).toISOString(), outcome: i ? 'saved' : 'error', line_ms: 1, gate_ms: 0, save_ms: 40, reply_ms: 5 })); rfPaint();`);
    const rows = () => list.innerHTML.split('data-trace=').length - 1;
    load(0);
    assert.deepEqual([words(list.innerHTML), all.hidden], ['No feedback in the past 7 days yet.', true]);
    load(5);
    assert.deepEqual([rows(), all.hidden], [3, false]);
    assert.match(words(list.innerHTML), /^10:00 am Not saved because the server hit an error 46 ms 9:59 am Saved 46 ms 9:58 am Saved 46 ms$/);
    page.run('rfAll()');
    assert.deepEqual([rows(), all.hidden, list.tabIndex], [5, true, -1]);
    load(3);
    assert.equal(all.hidden, true);
});

test('a list that is painted again gives the focus back to the same row', () => {
    const page = pageOf(), asked = [];
    page.run('miSet').call(null, { contains: () => true, querySelector: (q) => { asked.push(q); return null; }, querySelectorAll: () => [] }, 'a');
    assert.deepEqual(asked, ['details.mt-proc[open]'], 'nothing had the focus');
    page.run(`document.activeElement = { dataset: { act: 'file', inc: '12' } }`);
    page.run('miSet').call(null, { contains: () => true, querySelector: (q) => { asked.push(q); return null; }, querySelectorAll: () => [] }, 'a');
    assert.equal(asked.pop(), '[data-act="file"][data-inc="12"]');
    // the three lengths of the maintenance window share one action, so the length says which button it was
    page.run(`document.activeElement = { dataset: { act: 'win-h', h: '4' } }`);
    page.run('miSet').call(null, { contains: () => true, querySelector: (q) => { asked.push(q); return null; }, querySelectorAll: () => [] }, 'a');
    assert.equal(asked.pop(), '[data-act="win-h"][data-h="4"]');
});
// <Jun Kai end>
