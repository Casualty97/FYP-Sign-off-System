// Owner: Role 3, Jun Kai.
// Unit tests for the Needs you card of the Dashboard (frontend/admin/js/dashboardWidgets.js): open incidents come first, a
// list that could not be read is said, and "nothing" is only said when both lists were read. Also for numbers that could
// not be read again. The real file runs here with a fake page.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const diskAnswer = require('./helpers/diskAnswer');

const FILE = path.join(__dirname, '../../frontend/admin/js/dashboardWidgets.js');
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').trim();

// answers: { incidents, alerts, kiosk, series, overview }; a missing one is a request that fails
async function dashboard(answers) {
    const drawn = [];
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance,
        escapeHtmlSafe: esc, uiIcon: () => '', incidentAgoText: () => '5 min ago',
        // a stand in for the letters of a browser: 6.3 px each in a title, 6.8 in the word on the right, a Chinese one 13 px. The last three are the Kiosk card's
        document: { body: {}, createElement: () => ({ getContext: () => answers.canvas === false ? null : ({ measureText(text) { const px = { '600 13px Inter': 6.3, '650 12px Inter': 6.8, '400 12.5px Inter': 6.1, '750 30px Inter': 16, '750 20px Inter': 10.7 }[this.font]; return { width: [...text].reduce((sum, c) => sum + (c > '\u2e80' ? 13 : px), 0) }; } }) }) },
        getComputedStyle: () => ({ fontFamily: 'Inter' }),
        fetch: async (url) => {
            const key = url.includes('/aiops/incidents') ? 'incidents' : url.includes('intervention') ? 'alerts' : url.includes('server/status') ? 'kiosk' : url.includes('maintenance/overview') ? 'overview' : 'series';
            if (!answers[key]) throw new Error('no answer');
            return { ok: true, status: 200, json: async () => ({ success: true, [key]: answers[key], ...(Array.isArray(answers[key]) || key === 'overview' ? {} : answers[key]) }) };
        }
    });
    vm.runInContext(`${fs.readFileSync(FILE, 'utf8')}\nthis.widgets = dashboardWidgets;`, context);
    const { widgets } = context;
    widgets.onChange((name) => drawn.push(name));
    const load = (type, quiet) => widgets.load(widgets.needsOf({ type, size: 'M' }), !!quiet, quiet);
    return { widgets, answers, drawn, load, html: (type, size = 'M') => widgets.html({ type, size }, { w: 400, h: 500 }, 'Card') };
}
const incident = (more) => ({ id: 1, title: 'Kiosk server down', severity: 'critical', status: 'open', opened_at: '2026-12-23T01:00:00Z', look: 'found', ...more });
const ALERT = { id: 'pledges', severity: 'high', title: 'Few pledges', message: 'Only 2 today' };
const NONE = 'No open incident and no alert';
async function needs(answers) {
    const page = await dashboard(answers);
    await page.load('needs');
    const html = page.html('needs');
    return { text: words(html), titles: [...html.matchAll(/<strong title="([^"]*)">/g)].map((m) => m[1]), dots: [...html.matchAll(/<i class="is-(\w+)"/g)].map((m) => m[1]), count: page.widgets.needsCount() };
}

test('open incidents stand first, the worst on top, and they count', async () => {
    const said = await needs({ incidents: [incident({ title: 'CPU high', severity: 'warn' }), incident()], alerts: [ALERT] });
    assert.deepEqual(said.titles, ['Kiosk server down', 'CPU high', 'Few pledges']);
    assert.deepEqual([said.dots, said.count], [['red', 'amber', 'red'], 3]);
    assert.ok(!said.text.includes(NONE));
});

const EMAILS = { id: 'visitor-emails-left', severity: 'medium', title: '5 visitor emails did not go out', message: 'Open the list and send each one again.', open: 'emails-left', calm: false };
test('visitor emails that did not go out have a row with a button, they count, and the line under the title leads to them', async () => {
    const page = await dashboard({ incidents: [], alerts: [EMAILS, { ...ALERT, severity: 'medium' }] });
    await page.load('needs');
    const html = page.html('needs');
    assert.match(html, /<strong title="5 visitor emails did not go out">.*?<button type="button" class="ui-link" data-open-incident="emails-left" aria-label="Open 5 visitor emails did not go out">Open<\/button>/);
    assert.ok(!words(html.split('Few pledges')[0]).includes('Medium'), 'the button stands where the level was');
    assert.match(words(html), /Few pledges Only 2 today Medium/);
    assert.equal(page.widgets.needsCount(), 2);
    const { tone, text, sub, id } = page.widgets.answer();
    assert.deepEqual([tone, text, sub, id], ['warn', EMAILS.title, EMAILS.message + ' 1 more thing needs you.', 'emails-left']);
    const other = await dashboard({ incidents: [], alerts: [ALERT, EMAILS] });
    await other.load('needs');
    assert.equal(other.widgets.answer().id, undefined, 'another alert on top has no button, as before');
});

test('while the database is away the outage stands first, and the row about the emails says that they could not be checked', async () => {
    const left = await require('../../backend/features/trace/emailsLeft').note({ run: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); }, saved: async () => new Map(), now: () => 0 });
    const row = { ...EMAILS, title: left.title, message: left.text, calm: left.calm }, away = incident({ id: 4, title: 'Database down' });
    assert.deepEqual([row.title, row.calm], ['The visitor emails could not be checked', false]);
    const comes = { s: 'warn', text: 'Visitors may not be able to sign off: the database comes and goes.', sub: 'It answers now.' };
    for (const [incidents, first] of [[[away], 'Database down'], [[], comes.text]]) {
        const page = await dashboard({ incidents, alerts: [row] });
        page.widgets.signOff(comes);
        await page.load('needs');
        const html = page.html('needs'), titles = [...html.matchAll(/<strong title="([^"]*)">/g)].map((m) => m[1]);
        assert.deepEqual([page.widgets.answer().text, titles.at(-1), titles.length], [first, row.title, incidents.length + 1]);
        assert.ok(!html.includes(NONE));
    }
    // no list at all is no "none" either
    const none = await needs({ incidents: null, alerts: null });
    assert.match(none.text, /could not be read/);
    assert.ok(!none.text.includes(NONE));
});

test('emails that have to wait are told in grey and count for nobody', async () => {
    const calm = { ...EMAILS, severity: 'low', calm: true, message: 'They have to wait. Cannot log in to the mail server.' };
    const said = await needs({ incidents: [incident()], alerts: [calm] });
    assert.deepEqual([said.titles, said.dots, said.count], [['Kiosk server down', EMAILS.title], ['red', 'soft'], 1]);
    const alone = await dashboard({ incidents: [], alerts: [calm] });
    await alone.load('needs');
    assert.deepEqual([alone.widgets.needsCount(), alone.widgets.answer().id, alone.widgets.answer().tone], [0, undefined, 'calm']);
    assert.match(words(alone.html('needs')), /^Card 5 visitor emails did not go out They have to wait\. Cannot log in to the mail server\. Open$/);
    assert.deepEqual((await needs({ incidents: [], alerts: [{ ...ALERT, severity: 'low' }] })).titles, [], 'another low alert stays out, as before');
});

const FOOD = { id: 'food-waste-complaints', severity: 'low', calm: true, title: 'More answers about food this week', message: '4 answers in 5 days.', suggestedAction: 'Read them on the Feedback page.', metric: '4 this week', brief: '4 answers about food to read', open: 'feedback:food' };
test('answers that somebody should read are a grey row with "Open", and nothing beside them says that there is no alert', async () => {
    const OK = { s: 'ok', text: 'Visitors can sign off.', sub: '2 tablets are online.' }, calm = { ...EMAILS, severity: 'low', calm: true, message: 'They have to wait. Mail is not set up.', brief: '5 visitor emails did not go out. They have to wait' };
    const said = async (incidents, alerts, path = OK) => { const page = await dashboard({ incidents, alerts }); if (path) page.widgets.signOff(path); await page.load('needs'); const { tone, text, sub, id } = page.widgets.answer(); return { line: [tone, text, sub, id], card: page.html('needs'), list: page.html('alerts', 'L'), count: page.widgets.needsCount() }; };
    const food = await said([], [FOOD]);
    assert.deepEqual(food.line, ['ok', 'Visitors can sign off.', 'No open incident. 4 answers about food to read.', undefined]);
    assert.match(food.card, /<i class="is-soft".*<strong title="More answers about food this week">.*<button type="button" class="ui-link" data-open-incident="feedback:food" aria-label="Open More answers about food this week">Open<\/button>/);
    assert.deepEqual((await said([], [calm])).line, ['ok', 'Visitors can sign off.', 'No open incident. 5 visitor emails did not go out. They have to wait.', undefined]);
    assert.equal((await said([], [calm, FOOD])).line[2], 'No open incident. 5 visitor emails did not go out. They have to wait. 4 answers about food to read.');
    assert.equal((await said([incident({ look: 'gone' })], [FOOD])).line[2], 'No open incident. 4 answers about food to read. The incidents that are still listed are being handled or were not found any more.');
    assert.deepEqual((await said([], [FOOD], null)).line.slice(0, 2), ['calm', 'No open incident. 4 answers about food to read.']);
    assert.equal((await said([], [{ ...calm, brief: undefined }])).line[2], 'No open incident. 5 visitor emails did not go out.', 'an answer without these words');
    // the count of Needs you, the tag of the alerts and the line name the same: nobody has to do something now, and what there is stands there
    const tag = (html) => /wg-tag is-(\w+)">([^<]*)/.exec(html).slice(1);
    for (const [alerts, count, words] of [[[FOOD], 0, ['green', '1 low']], [[calm, FOOD], 0, ['green', '2 low']], [[ALERT, calm, FOOD], 1, ['red', '1 active']], [[{ ...FOOD, severity: 'medium', calm: false }, calm], 1, ['amber', '1 active']]]) {
        const all = await said([], alerts);
        assert.deepEqual([all.count, tag(all.list)], [count, words], words[1]);
        for (const html of [all.line.join(' '), all.card, all.list]) assert.doesNotMatch(html, /no alert|No urgent|nothing has to be done/i);
        assert.equal(all.list.split('is-soft').length - 1, alerts.filter((a) => a.calm).length, 'grey, not green, in the list of the alerts too');
    }
});

test('the tile of the archive says the same as its page: when it does not work it counts no days', async () => {
    const { wordsOf } = require('../../backend/features/archive/automaticState'), day = 24 * 3600 * 1000, since = '2026-12-18T10:05:00.000Z';
    const tile = async (state, why, more) => {
        const page = await dashboard({ series: { automatic: { enabled: true, nextDueAt: new Date(Date.now() + 3.5 * day).toISOString(), state, ...wordsOf(state, since, why), ...more }, totals: { files: 2, bytes: 2048 } } });
        await page.load('archive');
        return words(page.html('archive', 'S'));
    };
    assert.equal(await tile('failed', 'x'), 'Card Not working since 18 Dec 2026, 6:05 pm');
    assert.equal(await tile('overdue', 'x'), 'Card Overdue since 18 Dec 2026, 6:05 pm');
    assert.equal(await tile('running', ''), 'Card Running since 18 Dec 2026, 6:05 pm');
    assert.equal(await tile('blocked'), 'Card Not ready the archive folder has a problem');
    assert.equal(await tile('unknown', 'x'), 'Card Not known it could not be read');
    assert.equal(await tile('waiting', ''), 'Card 4 days to the next archive');
    assert.equal(await tile('off', '', { enabled: false }), 'Card Switched off automatic archiving');
});

test('"Open" beside automatic archiving opens its page, and only for who may open it', () => {
    const board = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/dashboardBoard.js'), 'utf8').replace(/\r\n/g, '\n');
    const opened = [], context = vm.createContext({ openPage: (key) => opened.push(key), openIncidentsPage: (id) => opened.push('incident ' + id), showFeedbackOfWeek: (word) => opened.push('feedback ' + word) });
    vm.runInContext(/    function openNeed\(id\) \{\n[^]*?\n    \}\n/.exec(board)[0], context);
    for (const id of ['page:visitor-archive', 'feedback:food', 'emails-left', '7']) context.openNeed(id);
    assert.deepEqual(opened, ['visitor-archive', 'feedback food', 'incident emails-left', 'incident 7']);
});

test('slow numbers whose last load failed are due at the next refresh, not 5 minutes later', async () => {
    const page = await dashboard({}), age = () => page.widgets.age('overview');
    assert.equal(age(), Infinity, 'never loaded');
    await page.widgets.load(['overview'], true);
    assert.equal(age(), Infinity, 'the first load failed');
    page.answers.overview = { disk: {} };
    await page.widgets.load(['overview'], true, true);
    assert.ok(age() < 5000, 'loaded: due in 5 minutes');
    delete page.answers.overview;
    await page.widgets.load(['overview'], true, true);
    assert.equal(age(), Infinity, 'the numbers on the tile are old ones');
});

test('the Visitors widget says which number counts people and which count sign offs', async () => {
    // 1 visitor who came twice: 1 person, 2 sign offs with an email
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance, escapeHtmlSafe: esc, uiIcon: () => '',
        fetch: async (url) => ({ ok: true, status: 200, json: async () => ({ success: true, ...(url.includes('journey-passport') ? { passport: { summary: { passportHolders: 1 } } } : { stats: { withEmail: 2, withPhoto: 0, longterm: 2 } }) }) })
    });
    vm.runInContext(`${fs.readFileSync(FILE, 'utf8')}\nthis.widgets = dashboardWidgets;`, context);
    const said = async (size) => { await context.widgets.load(context.widgets.needsOf({ type: 'visitors', size }), false); return words(context.widgets.html({ type: 'visitors', size }, { w: 400, h: 200 }, 'Visitors')); };
    assert.match(await said('M'), /1 Visitors with feedback 2 Sign offs with an email 0 Sign offs with a photo 2 Sign offs kept long term/);
    assert.match(await said('S'), /1 who left feedback/);
});

test('a Dashboard left open over midnight draws its widgets once more, so no words of the day before stay', async () => {
    let now = Date.UTC(2026, 11, 31, 15, 47), asked = 0, told = []; // 11:47 pm in Singapore
    class Clock extends Date { constructor(...of) { super(...(of.length ? of : [now])); } static now() { return now; } }
    const answer = { success: true, logs: [{ action: 'LOGIN', created_at: '2026-12-31T15:47:00Z' }], automatic: { enabled: true, nextDueAt: '2027-01-02T16:00:00Z' }, kiosk_running: true };
    const page = vm.createContext({ Date: Clock, window: { matchMedia: () => ({ matches: true }) }, console, performance, escapeHtmlSafe: esc, uiIcon: () => '',
        fetch: async () => { asked += 1; return { ok: true, status: 200, json: async () => answer }; } });
    vm.runInContext(`${fs.readFileSync(FILE, 'utf8')}\nthis.widgets = dashboardWidgets;`, page);
    page.widgets.onChange((name, quiet) => told.push(`${name} ${quiet}`));
    const names = ['kiosk', 'audit', 'archive'], midnight = Date.UTC(2026, 11, 31, 16);
    const quiet = async (at) => { now = at; told = []; await page.widgets.load(names, true, true); return told; };
    await page.widgets.load(names);
    assert.deepEqual(await quiet(midnight - 1), [], 'the same answer on the same day');
    assert.deepEqual(await quiet(midnight), ['kiosk true', 'audit true', 'archive true'], 'the same answer on a new day, and quiet, so nothing counts up');
    assert.match(words(page.widgets.html({ type: 'audit', size: 'M' }, { w: 400, h: 500 }, 'Audit log')), /31 Dec$/);
    assert.deepEqual([...await quiet(midnight + 30000), ...await quiet(midnight + 9 * 3600000)], [], 'once a day');
    assert.equal((await quiet(midnight - 60000)).length, names.length, 'the clock of the PC was set back to the day before');
    assert.equal(asked, 6 * names.length);
});

test('the answer under the title names the worst thing, whatever is on the board, and never says all is well on half an answer', async () => {
    const quiet = [{ id: 'monitoring-normal', severity: 'low', title: 'All normal' }];
    const OK = { s: 'ok', text: 'Visitors can sign off.', sub: '2 tablets are online.' };
    const said = async (answers, path) => { const page = await dashboard(answers); if (path) page.widgets.signOff(path); await page.load('needs'); const a = page.widgets.answer(); return [a.tone, a.text, a.sub, a.id]; };
    assert.deepEqual(await said({ incidents: [incident({ id: 7, title: 'CPU high', severity: 'warn' }), incident({ id: 9 })], alerts: [ALERT] }), ['fault', 'Kiosk server down', 'Open incident, opened 5 min ago. 2 more things need you.', 9]);
    assert.deepEqual(await said({ incidents: [incident({ id: 7, title: 'CPU high', severity: 'warn' })] }), ['warn', 'CPU high', 'Open incident, opened 5 min ago. The alerts could not be read.', 7]);
    assert.deepEqual(await said({ incidents: [], alerts: [ALERT] }), ['warn', 'Few pledges', 'Only 2 today', undefined]);
    // green needs both lists and a passed sign off check
    assert.deepEqual(await said({ incidents: [], alerts: quiet }), ['calm', NONE + '.', 'Reading the last sign off check.', undefined]);
    assert.deepEqual(await said({ incidents: [], alerts: quiet }, OK), ['ok', 'Visitors can sign off.', NONE + '.', undefined]);
    assert.deepEqual((await said({ incidents: [incident({ look: 'gone' })], alerts: quiet }, OK)).slice(0, 3), ['ok', 'Visitors can sign off.', NONE + '. What is still listed is being handled or was not found any more.']);
    assert.deepEqual(await said({ incidents: [], alerts: quiet }, { s: 'meant', text: 'The kiosk is closed.', sub: 'x' }), ['calm', 'The kiosk is closed.', NONE + '.', undefined]);
    assert.deepEqual(await said({ incidents: [], alerts: quiet }, { s: 'off', text: 'Some checks gave no answer.', sub: 'Saving a sign off could not be checked. Press Check now to check again.' }), ['calm', 'Some checks gave no answer.', 'Saving a sign off could not be checked. ' + NONE + '.', '']);
    // a failed check that is no incident yet
    const DOWN = { s: 'fault', text: 'Visitors cannot sign off.', sub: 'Not confirmed yet.' };
    assert.deepEqual(await said({ incidents: [], alerts: [ALERT] }, DOWN), ['fault', 'Visitors cannot sign off.', 'Not confirmed yet. 1 more thing needs you.', '']);
    assert.equal((await said({ incidents: [], alerts: quiet }, { ...DOWN, s: 'warn' }))[0], 'warn');
    assert.deepEqual((await said({ incidents: [incident({ id: 9 })], alerts: [ALERT] }, OK)).slice(1), ['Kiosk server down', 'Visitors can sign off. Open incident, opened 5 min ago. 1 more thing needs you.', 9]);
    // with the newest sign offs told as well the line stays one line: since when the incident is open stands in the card Needs you
    assert.equal((await said({ incidents: [incident({ id: 9 })], alerts: [ALERT] }, { s: 'off', grey: true, text: 'The sign off checks passed.', sub: '', real: 'The newest sign offs could not be read.' }))[2], 'The sign off checks passed. The newest sign offs could not be read. 1 more thing needs you.');
    // one or two that were not saved: the headline while nothing else needs somebody, and one sentence beside an incident or an alert
    const TWO = { s: 'off', grey: true, text: 'The newest 2 sign offs were not saved.', sub: '2 tablets are online.', real: 'The newest 2 sign offs were not saved, the last one at 1:55 pm.', came: 'The last one was at 1:55 pm.', checks: 'The sign off checks passed.' };
    assert.deepEqual(await said({ incidents: [], alerts: quiet }, TWO), ['calm', TWO.text, 'The last one was at 1:55 pm. The sign off checks passed. No open incident and no alert.', '']);
    assert.deepEqual((await said({ incidents: [incident({ id: 9 })], alerts: quiet }, TWO)).slice(1, 3), ['Kiosk server down', 'The sign off checks passed. ' + TWO.real]);
    assert.equal((await said({ incidents: [], alerts: [ALERT] }, TWO))[2], 'Only 2 today ' + TWO.real);
    // real sign offs that are not saved stand before the worst incident
    const UNSAVED = { s: 'warn', text: 'Visitors may not be able to sign off: the newest 3 sign offs were not saved.', sub: 'They came from 1:50 pm to 1:55 pm.', unsaved: true };
    assert.deepEqual(await said({ incidents: [incident({ id: 9 })], alerts: [ALERT] }, UNSAVED), ['warn', UNSAVED.text, UNSAVED.sub + ' 2 more things need you.', '']);
    assert.deepEqual((await said({ incidents: [incident({ id: 9 })], alerts: quiet }, { ...UNSAVED, unsaved: false })).slice(1), ['Kiosk server down', UNSAVED.text + ' Open incident, opened 5 min ago.', 9]);
    assert.equal((await said({ incidents: [incident({ id: 9 })], alerts: quiet }, { ...UNSAVED, s: 'meant' }))[1], 'Kiosk server down', 'a closed kiosk is no fault');
    assert.equal((await said({ incidents: [incident()], alerts: quiet }, { s: 'off', text: 'Some checks gave no answer.', sub: '' }))[2], 'Open incident, opened 5 min ago.');
    assert.equal((await said({ alerts: quiet }, OK))[2], 'Visitors can sign off. Press Refresh to try again.');
    assert.deepEqual((await said({ alerts: quiet })).slice(0, 2), ['warn', 'The incidents could not be read.']);
    assert.deepEqual((await said({ incidents: [] })).slice(0, 2), ['warn', 'The alerts could not be read.']);
    const page = await dashboard({ incidents: [], alerts: quiet });
    assert.equal(page.widgets.answer().text, 'Checking what needs you', 'before the first answer');
    await page.load('needs');
    page.widgets.signOff(OK);
    assert.ok(page.drawn.includes('signOff'), 'the board draws the sentence again');
    assert.equal(page.widgets.answer().tone, 'ok');
    page.answers.incidents = page.answers.alerts = null;
    await page.load('needs', true);
    assert.equal(page.widgets.answer().tone, 'calm', 'an old "none" is not green');
    assert.match(page.widgets.answer().sub, /^No open incident and no alert\. These are from .*, newer ones could not be read\.$/);
});

test('nothing is only said when both lists were read and are empty', async () => {
    const quiet = [{ id: 'monitoring-normal', severity: 'low', title: 'All normal' }];
    assert.ok((await needs({ incidents: [], alerts: quiet })).text.includes(NONE));
    for (const [answers, words] of [[{ alerts: quiet }, 'The incidents could not be read'], [{ incidents: [] }, 'The alerts could not be read'], [{}, 'The incidents and the alerts could not be read']]) {
        const said = await needs(answers);
        assert.ok(said.text.includes(words) && !said.text.includes(NONE), said.text);
    }
    // what was read is still shown, under the line about what was not
    const half = await needs({ alerts: [ALERT] });
    assert.deepEqual([half.titles, half.count], [['The incidents could not be read', 'Few pledges'], 1]);
    assert.equal((await needs({})).count, null);
});

test('an incident that is handled or not found any more is told below the rest and does not count, a test is left out', async () => {
    const said = await needs({ incidents: [incident({ status: 'acknowledged', acknowledged_by: 'jane', title: 'Handled' }), incident({ look: 'gone', title: 'Gone' }), incident({ test: true, title: 'Made up' })], alerts: [ALERT] });
    assert.deepEqual([said.titles, said.count], [['Few pledges', 'Handled', 'Gone'], 1]);
    assert.match(said.text, /Being handled by jane.*Not found any more by the newest check/);
    // an incident nobody looked for lately still needs somebody
    assert.equal((await needs({ incidents: [incident({ look: 'old' })], alerts: [] })).count, 1);
});

test('numbers that could not be read again say from when they are, until the next good answer', async () => {
    const page = await dashboard({ incidents: [], alerts: [] });
    await page.load('needs');
    assert.doesNotMatch(page.html('needs'), /could not be read/);
    page.drawn.length = 0;
    const kept = page.answers.incidents;
    page.answers.incidents = null;
    await page.load('needs', true);
    assert.deepEqual(page.drawn, ['incidents'], 'drawn again once');
    assert.match(page.html('needs'), /<span class="wg-tag is-amber" title="The newest numbers could not be read">From \d/);
    await page.load('needs', true);
    assert.deepEqual(page.drawn, ['incidents'], 'and not at every failure');
    page.answers.incidents = kept;
    await page.load('needs', true);
    assert.deepEqual(page.drawn, ['incidents', 'incidents'], 'the same numbers as before still take the mark away');
    assert.doesNotMatch(page.html('needs'), /From \d/);
});

test('a change of the database reads the lists at once, and the next round comes a whole interval after it', () => {
    const board = fs.readFileSync(path.join(path.dirname(FILE), 'dashboardBoard.js'), 'utf8').replace(/\r\n/g, '\n');
    const part = (start, end) => { const from = board.indexOf(start), to = board.indexOf(end, from); assert.ok(from > 0 && to > from, start); return board.slice(from, to + end.length); };
    const run = (ready, visibilityState) => {
        const did = [];
        const { again } = new Function('ready', 'document', 'tick', 'setInterval', 'clearInterval', 'EVERY', 'W', `let poll = 7;
            ${part('    function restartPoll() {', '\n    }')}\n${part('    const again = () => { if (ready', '};')}\nreturn { again };`)(
            ready, { visibilityState }, () => did.push('read'), (fn, ms) => { did.push('every ' + ms); return 8; }, (id) => did.push('no ' + id), 30000, { signedOut: () => false });
        again();
        return did;
    };
    assert.deepEqual(run(true, 'visible'), ['read', 'no 7', 'every 30000']);
    assert.deepEqual([run(false, 'visible'), run(true, 'hidden')], [[], []]);
});

test('"nothing" has no green dot while one of its lists could not be read again', async () => {
    const page = await dashboard({ incidents: [], alerts: [] });
    await page.load('needs');
    assert.match(page.html('needs'), /is-ok/);
    for (const key of ['incidents', 'alerts']) {
        const kept = page.answers[key];
        delete page.answers[key];
        await page.load('needs', true);
        assert.doesNotMatch(page.html('needs'), /is-ok/, key);
        assert.match(page.html('needs'), new RegExp('>From \\d.*' + NONE), key);
        page.answers[key] = kept;
        await page.load('needs', true);
        assert.match(page.html('needs'), /is-ok/, key);
    }
});

test('a planned closing is told beside a kiosk server that does not answer', async () => {
    const page = await dashboard({ kiosk: { kiosk_running: false, kiosk: { open: false, byAdmin: true } } });
    await page.load('kiosk');
    assert.match(words(page.html('kiosk')), /Stopped the kiosk server is not answering, and the kiosk is closed by an admin until Start kiosk/);
    page.answers.kiosk = { kiosk_running: false, kiosk: { open: true } };
    await page.load('kiosk', true);
    assert.match(words(page.html('kiosk')), /the kiosk server is not answering Kiosk server/);
});

test('the disk date has the rough range of the same answer, and asks nobody else for it', async () => {
    const far = { days: 187, daysLow: 176, daysHigh: 264, totalGb: 475, lastUsedGb: 260, freeGb: 215, gbPerDay: 1.1 };
    const text = async (disk) => {
        const page = await dashboard({ series: { points: [], forecast: { disk: diskAnswer({ ...far, ...disk }) } }, overview: { disk: { days: 90, daysLow: 80, daysHigh: 100 } } });
        await page.load('forecast');
        return words(page.html('forecast', 'S'));
    };
    assert.match(await text({}), /187 days until the disk is full \(176 to 264\)/);
    assert.match(await text({ daysHigh: null }), /187 days until the disk is full \(not before 176\)/);
    assert.match(await text({ stale: true, measuredAt: '2026-12-01T00:00:00Z' }), /187 days until the disk is full \(176 to 264\), last read 1 Dec 2026/);
});

// a window of 960 or 1024 px: five things are open and the card has no room for five high rows
const FIVE = ['Kiosk server down', '14 server errors in 5 minutes'].map((title, i) => incident({ id: i + 1, title, severity: i ? 'warn' : 'critical' }));
const ALERTS = [['a', 'high', 'Repeated concerns in feedback'], ['b', 'medium', 'Low pledge engagement'], ['c', 'medium', 'Uploads may fail']].map(([id, severity, title]) => ({ id, severity, title, message: 'Today' }));
const card = (page, w, size = 'L', h = size === 'L' ? w : 137) => { const html = page.widgets.html({ type: 'needs', size }, { w, h }, 'Needs you'); return { rows: html.split('class="wg-item"').length - 1, count: Number(/wg-count">(\d+)</.exec(html)[1]), said: (/wg-note">([^<]*)</.exec(html) || [])[1] }; };

test('the rows and the last line of a large Needs you add up to its count in every window', async () => {
    const page = await dashboard({ incidents: FIVE, alerts: ALERTS });
    await page.load('needs');
    assert.deepEqual(card(page, 289), { rows: 4, count: 5, said: '1 more needs you, not shown here' }, 'at 960 px');
    for (const w of [311, 337, 362, 407, 522]) assert.deepEqual(card(page, w), { rows: 5, count: 5, said: undefined }, 'a card of ' + w + ' px');
    // a low card has room for one row and the line. A little higher it has room for two rows, and keeps them
    assert.deepEqual(card(page, 289, 'M'), { rows: 1, count: 5, said: '4 more need you, not shown here' });
    assert.deepEqual(card(page, 250, 'M', 120), { rows: 1, count: 5, said: undefined }, 'no room for the line, so it is not cut');
    assert.equal(card(page, 250, 'M', 100).rows, 1, 'the worst one always shows');
    assert.deepEqual(card(page, 362, 'M', 173), { rows: 2, count: 5, said: undefined });
    page.answers.alerts = ALERTS.slice(0, 2);
    await page.load('needs', true);
    assert.deepEqual(card(page, 289), { rows: 4, count: 4, said: undefined });
});

test('a row about emails that have to wait counts in no line, and the room for its button is kept', async () => {
    const calm = { ...EMAILS, severity: 'low', calm: true };
    const page = await dashboard({ incidents: FIVE, alerts: [...ALERTS.slice(0, 2), calm] });
    await page.load('needs');
    assert.deepEqual(card(page, 289), { rows: 4, count: 4, said: undefined }, 'only the grey row is not shown, and it needs nobody');
    // a row with a title that just fits needs a second line for it once the button stands beside it
    const wide = (more) => ({ ...EMAILS, title: '1284 visitor emails did not go out', ...more });
    page.answers.incidents = [];
    page.answers.alerts = [1, 2, 3, 4, 5].map((n) => wide({ id: 'x' + n }));
    await page.load('needs', true);
    assert.deepEqual([270, 300, 311].map((w) => card(page, w, 'L', 300).rows), [3, 3, 4], 'without the room for the button it says 4 at 270 px and cuts the last one');
});

test('titles of two lines never push a row out of the card, and what is handled already is not said to need somebody', async () => {
    const long = (more) => incident({ title: 'Memory went up from 41 % to 93 % between 9 am and 11 am', ...more });
    const page = await dashboard({ incidents: [1, 2, 3, 4, 5].map((id) => long({ id })), alerts: [] });
    await page.load('needs');
    // three rows of 66 px and the line of 24 px in 227 px
    assert.deepEqual(card(page, 289), { rows: 3, count: 5, said: '2 more need you, not shown here' });
    // a fourth row fits here only without the line, and then the count would say five beside four rows
    assert.deepEqual(card(page, 337), { rows: 3, count: 5, said: '2 more need you, not shown here' });
    assert.deepEqual(card(page, 362), { rows: 4, count: 5, said: '1 more needs you, not shown here' });
    assert.deepEqual(card(page, 362, 'M', 173), { rows: 2, count: 5, said: undefined }, 'in a medium card every title stays on one line');
    // the longer the word on the right, the less room for the title: one line or two
    for (const [severity, w, rows] of [['none', 260, 4], ['high', 260, 3], ['high', 283, 4], ['medium', 283, 3]]) {
        const other = await dashboard({ incidents: [], alerts: [1, 2, 3, 4, 5].map((id) => ({ id, severity, title: 'Repeated concerns in feedback', message: 'Today' })) });
        await other.load('needs');
        assert.equal(card(other, w, 'L', 283).rows, rows, severity + ' at ' + w);
    }
    page.answers.incidents = [1, 2, 3, 4, 5].map((id) => long({ id, status: id > 3 ? 'acknowledged' : 'open' }));
    await page.load('needs', true);
    assert.deepEqual(card(page, 289), { rows: 3, count: 3, said: undefined });
});

test('a title takes as many lines as its letters need, so no row is left out that has room and none is cut', async () => {
    const REAL = ['Kiosk server down (3 checks in a row)', 'Database not answering for 14 minutes', 'Disk use went up by 80 GB in 24 hours', 'CPU at 97 %, far above the usual 12 %', 'Tablet Front door offline for 2 hours'];
    const page = await dashboard({ incidents: REAL.map((title, id) => incident({ id, title })), alerts: [] });
    await page.load('needs');
    assert.deepEqual(card(page, 340), { rows: 5, count: 5, said: undefined }, 'a letter counted too wide made two lines of each');
    page.answers.incidents = [1, 2, 3, 4, 5].map((id) => incident({ id, title: '前台平板电脑一号前台平板电脑一号前台平板' })); // 20 wide letters
    await page.load('needs', true);
    assert.deepEqual(card(page, 340), { rows: 3, count: 5, said: '2 more need you, not shown here' }, 'wide letters counted too narrow cut the last row');
    // to the pixel: a title of 189 px beside "Open" of 25, and five rows of 49 px
    page.answers.incidents = [1, 2, 3, 4, 5].map((id) => incident({ id, title: 'x'.repeat(30) }));
    await page.load('needs', true);
    for (const [w, h, rows] of [[277, 306, 5], [276, 306, 3], [277, 305, 4]]) assert.equal(card(page, w, 'L', h).rows, rows, w + ' x ' + h);
});

test('a browser that gives no canvas still shows what needs somebody', async () => {
    const page = await dashboard({ canvas: false, incidents: FIVE, alerts: ALERTS });
    await page.load('needs');
    assert.deepEqual(card(page, 522), { rows: 5, count: 5, said: undefined });
    assert.deepEqual(card(page, 289), { rows: 3, count: 5, said: '2 more need you, not shown here' });
});

test('the free space of the Disk forecast stands under its line where the card is too low for three texts', async () => {
    const points = [{ t: 1, disk: 40 }, { t: 2, disk: 41 }];
    const page = await dashboard({ series: { points, forecast: { disk: diskAnswer({ days: 41, daysLow: 33, daysHigh: 58, totalGb: 504, lastUsedGb: 409 }) } } });
    await page.load('forecast');
    const [low, phone, high] = [[289, 137], [330, 157], [362, 173]].map(([w, h]) => page.widgets.html({ type: 'forecast', size: 'M' }, { w, h }, 'Disk forecast'));
    for (const html of [low, phone, high]) assert.equal(html.split('GB free').length, 2, 'said once');
    assert.ok(low.indexOf('GB free') > low.indexOf('wg-chart'), 'under the line');
    for (const html of [phone, high]) assert.ok(html.indexOf('GB free') < html.indexOf('wg-chart'), 'beside it, as before');
});
// <Jun Kai end>
