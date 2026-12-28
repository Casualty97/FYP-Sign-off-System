// Owner: Role 3, Jun Kai.
// The sentence under the title of a slow sign off (slowSay in frontend/admin/js/signOffWords.js): which step held most of the
// time. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = vm.createContext({
    console, window: {}, document: { getElementById: () => null, querySelector: () => null }, sessionStorage: { getItem: () => 'admin' }, uiIcon: () => '',
    maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), miEsc: String, miStamp: () => 'then', miClock: () => 'now', miMs: (v) => (v ? Date.parse(v) : null)
});
for (const name of ['maintenanceTwinPlan', 'signOffWords', 'maintenanceSubmissions']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name + '.js'), 'utf8'), page, { filename: name + '.js' });
vm.runInContext('globalThis.rf = rf', page);

const often = (median, n = 60) => ({ n, median, p90: median * 3 }), USUAL = { state: 'ok', data: { min: 20, steps: { line: often(1), gate: often(2), save: often(24), reply: often(5) } } };
const rowOf = ([line, gate, save, reply], more) => ({ id: 9, feedback_id: 41, outcome: 'saved', received_at: '2026-12-18T02:30:00Z', committed_at: null, line_ms: line, gate_ms: gate, save_ms: save, reply_ms: reply, email_state: 'none', ...more });
const LEFT = { outcome: 'client_gone', feedback_id: null }, NOT = { feedback_id: null };
const SAVE = [2, 1, 4190, 7], LINE = [4645, 1, 110, 3], IN_LINE = '4.6 s of the 4.8 s was the wait in line, usually 1 ms.';
// name, the four steps, what else the row says, the sentence, and the usual times when they are others
const CASES = [
    ['one slow save', SAVE, {}, 'The save took 4.2 s, usually 24 ms.'],
    ['a slow disk: another step of 1 s or more has a sentence of its own', [2, 2016, 2175, 0], {}, '2.2 s of the 4.2 s was the save, usually 24 ms. The save gate took 2.0 s, usually 2 ms.'],
    ['one of 999 ms has none', [2, 999, 3000, 0], {}, '3.0 s of the 4.0 s was the save, usually 24 ms.'],
    ['four steps slow alike', [1002, 1001, 1022, 1006], {}, 'No single step took most of the 4.0 s: the save 1.0 s, the reply 1.0 s, the wait in line 1.0 s and the save gate 1.0 s.'],
    ['exactly half is not most of it, and a short step is not listed', [2000, 0, 2000, 0], {}, 'No single step took most of the 4.0 s: the wait in line 2.0 s and the save 2.0 s.'],
    ['a step of exactly 500 ms is listed', [1500, 500, 1400, 600], {}, 'No single step took most of the 4.0 s: the wait in line 1.5 s, the save 1.4 s, the reply 600 ms and the save gate 500 ms.'],
    ['one of 499 ms is not', [1500, 499, 1400, 601], {}, 'No single step took most of the 4.0 s: the wait in line 1.5 s, the save 1.4 s and the reply 601 ms.'],
    ['a slow reply', [1, 1, 40, 3900], {}, 'The reply took 3.9 s, usually 5 ms.'],
    ['a class before it', LINE, { waited_behind: 39 }, IN_LINE + ' 39 other forms had their turn in that time.'],
    ['one before it', LINE, { waited_behind: 1 }, IN_LINE + ' 1 other form had its turn in that time.'],
    ['more than a thousand before it', LINE, { waited_behind: 12345 }, IN_LINE + ' 12,345 other forms had their turn in that time.'],
    ['nobody before it', LINE, { waited_behind: 0 }, IN_LINE + ' No other save was ahead of it.'],
    ['how many were before it is not recorded', LINE, { waited_behind: null }, IN_LINE],
    ['the forms before it belong to a wait that was most of the time', SAVE, { waited_behind: 3 }, 'The save took 4.2 s, usually 24 ms.'],
    ['less than 3 s', [2, 1, 2996, 0], {}, ''],
    ['3 s', [2, 1, 2997, 0], {}, 'The save took 3.0 s, usually 24 ms.'],
    // what a usual time needs
    ['too few past times', SAVE, {}, 'The save took 4.2 s.', { state: 'ok', data: { min: 20, steps: { save: often(24, 19) } } }],
    ['the server says how many it needs', SAVE, {}, 'The save took 4.2 s.', { state: 'ok', data: { min: 61, steps: { save: often(24) } } }],
    ['the server does not say how many, so it is 20', SAVE, {}, 'The save took 4.2 s, usually 24 ms.', { state: 'ok', data: { steps: { save: often(24, 20) } } }],
    ['the usual times are still loading', SAVE, {}, 'The save took 4.2 s.', { state: 'loading' }],
    ['they could not be loaded', SAVE, {}, 'The save took 4.2 s.', { state: 'failed' }],
    ['nobody asked for them yet', SAVE, {}, 'The save took 4.2 s.', null],
    // the endings of saveState.js: what the save step did, and what was not recorded
    ['saved late', [0, 14, 38000, null], { outcome: 'saved_late' }, 'The save took 38 s, usually 24 ms.'],
    ['saved, and the visitor had left', [0, 14, 38000, null], { outcome: 'client_gone' }, 'The save took 38 s, usually 24 ms.'],
    ['saved, then an error', SAVE, { outcome: 'error' }, 'The save took 4.2 s.'],
    ['an error, not saved', [11, 30, 10014, 0], { ...NOT, outcome: 'error' }, 'The try to save took 10 s.'],
    ['an error whose answer was slow', [1, 1, 40, 3900], { ...NOT, outcome: 'error' }, 'The reply took 3.9 s.'],
    ['the daily limit', [2, 1, 4000, 3], { ...NOT, outcome: 'daily_limit' }, 'The check of the daily limit took 4.0 s.'],
    ['not known whether saved', SAVE, { ...NOT, outcome: 'save_unknown' }, 'The try to save took 4.2 s.'],
    ['the visitor left, not saved', [0, 14, 38000, null], LEFT, 'The try to save took 38 s.'],
    ['the visitor left, and nobody saw the end of the save', [3200, 1, null, null], LEFT, 'The wait in line took 3.2 s, usually 1 ms. How long the save took is not recorded.'],
    ['the same with a short wait: the save went on for a minute at least', [2, 1, null, null], LEFT, 'How long the save took is not recorded.'],
    ['the visitor left, and the record ends at the gate', [3200, null, null, null], LEFT, 'The wait in line took 3.2 s, usually 1 ms. How long it waited at the save gate is not recorded.'],
    ['the same with a short wait: a gate that failed at once looks the same, so it is not called slow', [2, null, null, null], LEFT, ''],
    ['the visitor left, and nothing was recorded', [null, null, null, null], LEFT, ''],
    ['saved, and one step has no time', [null, 1, 4000, 5], {}, 'The save took 4.0 s, usually 24 ms. No turn in the line of saves is recorded.'],
    ['the same and quick', [null, 1, 40, 5], {}, '']
];
for (const [name, steps, more, want, usual = USUAL] of CASES) test(`a slow sign off: ${name}`, () => assert.equal(page.slowSay(rowOf(steps, more), usual), want));

test('a slow sign off: every sentence fits the numbers of its row, for 20,000 made up rows', () => {
    let seed = 7, said = 0, most = 0, shares = 0;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const NAMES = ['the wait in line', 'the save gate', 'the save', 'the reply'];
    for (let i = 0; i < 20000; i += 1) {
        const steps = NAMES.map(() => Math.round(Math.exp(9 * random()))), total = steps.reduce((a, b) => a + b, 0), text = page.slowSay(rowOf(steps, { waited_behind: 2 }), USUAL), top = steps.indexOf(Math.max(...steps));
        assert.equal(text === '', total < 3000, String(steps));
        if (!text) continue;
        said += 1;
        // with the same two figures it would read "4.2 s of the 4.2 s", so then only one of them is there
        const share = /^(.*) of the (.*) was (the [a-z ]+), usually/.exec(text), whole = /^T(he [a-z ]+) took (.*?), usually/.exec(text), one = share ? share[3] : whole ? 't' + whole[1] : null;
        assert.equal(one, steps[top] * 2 > total ? NAMES[top] : null, text);
        if (one) assert.equal(!!share, page.rfDur(steps[top]) !== page.rfDur(total), text);
        if (share) assert.notEqual(share[1], share[2]);
        shares += share ? 1 : 0;
        most += one ? 1 : 0;
        const others = steps.filter((ms, k) => ms >= 1000 && k !== top).length;
        if (one) assert.equal(text.split(' took ').length - 1, others + (share ? 0 : 1), text);
    }
    assert.ok(said > 5000 && most > 3000 && said > most && shares > 500 && most > shares + 500, `${said} said, ${most} with one step, ${shares} of them with a share`);
});

test('the sentence stands once, between the title and the lines of the email and the leaf, and only for a slow one', () => {
    const sheet = (steps, usual) => { page.rf.openId = '9'; page.rf.usual.set('9', usual); return page.rfSheet(rowOf(steps)); }, html = sheet(SAVE, USUAL).replace(/\s/g, ' '), LINE_OF = '<div class="mt-file-meta">The save took 4.2 s, usually 24 ms.</div>';
    assert.deepEqual([html.split(LINE_OF).length, html.indexOf(LINE_OF) > html.indexOf('mt-journey-title'), html.indexOf(LINE_OF) < html.indexOf('<em>Email')], [2, true, true]);
    assert.deepEqual([sheet([2, 1, 40, 7], USUAL).split('mt-file-meta').length, sheet(SAVE, USUAL).split('mt-file-meta').length], [2, 3]);
});

test('the four steps say why a slow gate can be the database, and who had a turn while it waited', () => {
    const steps = (list, more) => { page.rf.usual.set('9', USUAL); return page.rfServer(rowOf(list, more), 0).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '); }, WHY = 'Waited while the archive clean up had its turn. The gate also writes its own row, so a slow database makes the gate slow too';
    assert.deepEqual([steps([2, 2016, 2175, 0]).includes(WHY), steps(SAVE).includes('The gate also writes')], [true, false]);
    const line = (n) => /(No other|[\d,]+ other)[^.]*\./.exec(steps(LINE, { waited_behind: n }))?.[0];
    assert.deepEqual([line(0), line(1), line(2), line(12345), line(null)], ['No other save was ahead of it in the line.', '1 other form had its turn while it waited.', '2 other forms had their turn while it waited.', '12,345 other forms had their turn while it waited.', undefined]);
});
// <Jun Kai end>
