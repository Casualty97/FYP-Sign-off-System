// Owner: Role 3, Jun Kai. <Jun Kai start>
// The order of the incident file: first what happened, then what could explain it. The list of changes stands folded under a
// line that says what is in it, and a sentence that names a part names the right one.
// Run: npm run test:unit
const test = require('node:test');
const assert = require('node:assert/strict');
const { incidentPage } = require('./helpers/incidentPage');
const { historyOf, withHistory } = require('../../backend/features/aiops/advisor');
const { FACTORS } = require('../../backend/features/maintenance/evidence');
const { guidanceFor } = require('../../backend/features/maintenance/staffGuidance');
const LOOK = incidentPage(0).run('maintenanceInvestigation.LOOK');

process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const T = Date.parse('2026-12-23T02:00:00Z'), MIN = 60000, iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/ +/g, ' ').trim();
const INC = { id: 7, status: 'resolved', detector: 'services', kind: 'slow', subject: 'database', severity: 'warn', title: 'Database slow: 760 ms', opened_at: iso(T), last_seen_at: iso(T), resolved_at: iso(T + 9 * MIN), resolved_by: 'auto', closing: { reason: 'quiet' }, evidence: {}, occurrences: 1, look: null };
const action = (n) => ({ at: iso(T - n * MIN), text: 'Save theme by staff' + n, tag: 'Admin actions' }), line = (n) => ({ at: iso(T - n * MIN), text: 'slow answer ' + n, tag: 'Server logs' });
const FILE = { from: iso(T - 30 * MIN), to: iso(T), changes: [action(9), action(5), action(2)], leftOut: {}, notKept: {}, waiting: { readable: true, damaged: 0, unread: 0, only: false }, logs: { from: null, until: null, missing: [], unread: [] }, allSince: 1, reading: { at: iso(T), cpu: 12, memory: 40, gpu: 1, disk: 60 }, impact: null };

// an element that knows its folds: each starts as its HTML says, and turn() is a click of the reader
function foldsOf(el) {
    let html = '', folds = [];
    Object.defineProperty(el, 'innerHTML', { get: () => html, set(text) {
        html = text;
        folds = [...text.matchAll(/<details class="[^"]*" data-k="([^"]*)"( data-d)?( open)?>/g)].map(([, k, d, open]) => ({ dataset: d ? { k, d: '' } : { k }, open: !!open }));
    } });
    el.querySelectorAll = (what) => (what === 'details[data-k]' ? folds : []);
    const of = (name) => folds.find((f) => f.dataset.k === '7:' + name);
    return { open: (name) => of(name).open, turn: (name) => { of(name).open = !of(name).open; } };
}
function drawn(file = {}, inc = {}) {
    const page = incidentPage(T + 60 * MIN), el = page.parts['mt-file'], fold = foldsOf(el);
    const paint = (more = {}) => { page.show({ ...INC, ...inc }, { incident: { ...INC, ...inc }, started: iso(T), events: [], file: { ...FILE, ...file, ...more } }); return el.innerHTML; };
    const html = paint(), [, left, right] = html.split('<div class="mt-file-body">')[1].split(/<div>(?=<section|<p class="mt-soft mt-file-ep">)/);
    const parts = (piece) => [...piece.matchAll(/<h4><i>(\d)<\/i>(.*?)<\/h4>/g)].map(([, n, name]) => n + ' ' + name.replace(/ (before|at) \d.*$/, ''));
    const changes = html.split('<section class="mt-fsec">').find((s) => s.includes('</i>What changed'));
    return { page, el, html, fold, paint, left: parts(left), right: parts(right), changes, line: words((/<details class="mt-fold" data-k="7:changes".*?<summary[^>]*>(.*?)<\/summary>/.exec(changes) || ['', ''])[1]),
        inside: (/data-k="7:changes".*?<\/summary>(.*?)<\/details>/.exec(changes) || [])[1] || '', outside: words(changes.replace(/<details.*?<\/details>/g, '')) };
}

test('first what happened, then what could explain it', () => {
    const { left, right, html } = drawn();
    assert.deepEqual(left, ['1 What the kiosk did', '2 How it ended', '3 What visitors met']);
    assert.deepEqual(right.slice(0, 2), ['4 What changed in the 30 minutes', '5 The readings']);
    assert.match(right[2], /^6 What came before incidents like this$/);
    // the short answer stays on top
    assert.ok(html.indexOf('class="mt-short"') < html.indexOf('<i>1</i>'));
    // a test incident met no visitors: no number is missing
    for (const made of [drawn({}, { test: true }), drawn({}, { detector: 'test' })]) assert.deepEqual([...made.left, ...made.right], ['1 What the kiosk did', '2 How it ended', '3 What changed in the 30 minutes', '4 The readings']);
});

test('the list of changes is folded under a line that says what is in it', () => {
    const three = drawn();
    assert.equal(three.line, 'In this list 3 recorded actions');
    assert.equal(three.fold.open('changes'), false);
    assert.match(words(three.inside), /Save theme by staff9.*Save theme by staff5.*Save theme by staff2$/);
    assert.doesNotMatch(three.inside, /Admin actions/, 'the line says it once for all of them');
    const mixed = drawn({ changes: [action(9), line(5), line(2)] });
    assert.equal(mixed.line, 'In this list 1 recorded action and 2 different lines of the server logs');
    assert.equal(mixed.inside.match(/<small>(Admin actions|Server logs)<\/small>/g).length, 3, 'each row says which of the two it is');
    assert.equal(drawn({ changes: [action(3), action(2), line(1)] }).line, 'In this list 2 recorded actions and 1 line of the server logs');
    assert.equal(drawn({ changes: [line(2), line(1)] }).line, 'In this list 2 different lines of the server logs');
    // one row is as short as its line
    const one = drawn({ changes: [action(4)] });
    assert.deepEqual([one.line, one.inside], ['', '']);
    assert.match(one.outside, /Save theme by staff4 Admin actions/);
});

test('what could not be read or is not shown is said outside of the fold', () => {
    const part = drawn({ waiting: { readable: true, damaged: 2, unread: 0, only: false }, logs: { from: null, until: null, missing: [], unread: ['kiosk'] }, leftOut: { actions: 4, logs: 0 }, notKept: { logs: 14 } });
    for (const said of [/2 entries of this time are damaged and cannot be shown\./, /The log file of the kiosk server could not be read,/, /Only the newest 3 rows are shown, recorded actions first\. Not shown: 4 recorded actions\./, /The server log lines are kept for 14 days/]) assert.match(part.outside, said);
    const none = drawn({ changes: null });
    assert.equal(none.line, '');
    assert.match(none.outside, /What changed could not be read\./);
    assert.match(drawn({ changes: [] }).outside, /No changed setting and no logged error was found in these 30 minutes\./);
});

const COUNTS = { incidents: { yes: 9, no: 3 }, normal: { yes: 4, no: 36 } };
test('the list is open when the file itself sends the reader to it', () => {
    const steps = (...keys) => ({ guidance: { state: 'read', seen: [], steps: keys.map((key) => ({ key, text: key })) } });
    const factor = (more) => ({ investigation: { state: 'findings', factors: [{ key: 'admin', text: 'An admin changed a setting', finding: true, more: true, here: true, all: COUNTS, older: COUNTS, newer: COUNTS, ...more }], episodes: 12, normal: 40 } });
    const open = (file) => drawn(file).fold.open('changes');
    assert.deepEqual([open(steps('changes')), open(steps('log')), open(factor())], [true, false, true]);
    // not a pattern, a pattern of the quiet moments, or nothing of it at this incident
    assert.deepEqual([{ finding: false }, { more: false }, { here: false }, { here: null }, { key: 'cpu' }].map((more) => open(factor(more))), [false, false, false, false, false]);
    // the possible cause right under the list, in the words the adviser gives a pattern of the history
    const causeOf = (key) => withHistory({ causes: [{ cause: 'The disk is busy', likelihood: 'low' }] }, historyOf({ state: 'findings', episodes: 12, factors: [{ ...FACTORS.find((f) => f.key === key), finding: true, more: true, here: true, all: COUNTS }] }));
    const cause = (key) => drawn({}, { advice: causeOf(key) });
    assert.match(words(cause('admin').changes), /Possible A setting was changed in the half hour before: seen more often before incidents like this \(9 of 12 episodes/);
    assert.deepEqual(['admin', 'job', 'cpu'].map((key) => cause(key).fold.open('changes')), [true, true, false]);
    // the same cause in other words: rules of an older version, or a model
    for (const [text, want] of [['An admin changed a setting shortly before', true], ['Changed settings of the wall', true], ['An archive run kept the disk busy', true], ['The clean up of old rows', true], ['The disk is busy', false]]) assert.equal(drawn({}, { advice: { causes: [{ cause: text, likelihood: 'low' }] } }).fold.open('changes'), want, text);
    // a job that came before, a thing to check that names the part, and the lines that are the incident itself
    assert.equal(open(factor({ key: 'job' })), true);
    const unread = guidanceFor({ used: true, group: 'requests', started: iso(T), from: iso(T - 10 * MIN), to: iso(T), readings: { admin: 0, kiosk: 0 }, complete: false, unknown: [], causes: [{ key: 'pool', verdict: 'not known', for: [], against: [], unknown: ['The readings are not kept.'] }] }).unknown.map((u) => u.check), named = unread.filter((text) => /in part 4 /.test(text));
    assert.ok(named.length, 'the server still words such a check: ' + unread.join(' | '));
    assert.deepEqual([named[0], 'Look at the log'].map((check) => open({ guidance: { state: 'read', seen: [], steps: [], unknown: [{ text: 'x', check }] } })), [true, false]);
    assert.equal(drawn({ changes: [line(3), line(2)] }, { detector: 'logs', kind: 'errors', subject: 'admin' }).fold.open('changes'), true);
});

test('a fold stays the way the reader left it, also one that was open by itself', () => {
    const marked = { guidance: { state: 'read', seen: [], steps: [{ key: 'changes', text: 'x' }] } }, two = drawn(marked);
    assert.deepEqual([two.fold.open('changes'), two.fold.open('never')], [true, false]);
    two.fold.turn('changes');
    two.fold.turn('never');
    const before = two.html;
    assert.notEqual(two.paint({ changes: [action(9), action(5)] }), before, 'painted again');
    assert.deepEqual([two.fold.open('changes'), two.fold.open('never')], [false, true]);
    two.fold.turn('changes');
    two.paint();
    assert.equal(two.fold.open('changes'), true);
    // a fold that nobody touched follows the file
    const late = drawn();
    late.paint(marked);
    assert.equal(late.fold.open('changes'), true);
    late.paint();
    assert.equal(late.fold.open('changes'), false);
});

test('the paper has the whole list, and the screen is as before after it', () => {
    const { page, el, fold } = drawn(), asked = [];
    let done = null, open = null;
    Object.assign(page.run('document'), { documentElement: { classList: { add() {}, remove() {} } }, querySelectorAll: (what) => { asked.push(what); return el.querySelectorAll('details[data-k]').filter((f) => !f.open); } });
    Object.assign(page.run('window'), { addEventListener: (name, fn) => { done = fn; }, removeEventListener() {}, print() { open = fold.open('changes'); } });
    page.run('miPrint()');
    assert.deepEqual([asked, open], [['#mt-file details:not([open])'], true]);
    done();
    assert.equal(fold.open('changes'), false);
});

test('every sentence that names a part names the right one', () => {
    const { html } = drawn({ guidance: { state: 'read', seen: [], steps: [{ key: 'log', text: 'x' }] } });
    const number = (name) => new RegExp('<i>(\\d)</i>' + name).exec(html)[1];
    const [changes, reads] = [number('What changed'), number('The readings')];
    assert.match(words(html), new RegExp(`To find the cause, see "What you can do" in part ${reads}\\.`));
    assert.ok(html.split(`<i>${reads}</i>`)[1].split('<section')[0].includes('What you can do'));
    assert.match(LOOK.admin, new RegExp(`in section ${changes} `));
    for (const key of ['cpu', 'memory']) assert.match(LOOK[key], new RegExp(`in section ${reads} `));
    const step = guidanceFor({ used: true, group: 'requests', reopened: false, started: iso(T), from: iso(T - 10 * MIN), to: iso(T + 2 * MIN), readings: { admin: 25, kiosk: 25 }, complete: true, unknown: [], causes: [{ key: 'pool', title: 'Requests waited', for: ['x'], against: [], unknown: [], verdict: 'seen' }] }, INC).steps.find((s) => s.key === 'changes');
    assert.match(step.text, new RegExp(`^Look in part ${changes} of this incident file, "What changed in the 30 minutes before".* Part ${changes} is a short list`));
});
// <Jun Kai end>
