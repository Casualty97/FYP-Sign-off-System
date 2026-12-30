// Owner: Role 3, Jun Kai.
// One visitor who taps Submit four times while nothing is saved is one visitor, and not four: in the band and the button of
// Maintenance, on the Dashboard and on the sheet of the next visitor (backend/features/maintenance/realSaves.js). The numbers come
// from the real code that gives them (trace/visitNumbers.js), and the statements run in SQLite. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const { read, count, others } = require('../../backend/features/maintenance/realSaves');
const { createVisits } = require('../../backend/features/trace/visitNumbers');

const SEC = 1000, MIN = 60 * SEC, NOW = Date.parse('2026-12-15T06:00:00Z'); // 2 pm in Singapore
const iso = (ms) => new Date(ms).toISOString();
const script = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', `${name}.js`), 'utf8');
// the lines and the short words of the sheet about the others, without the rest of the sheet
const sheet = script('signOffPast').replace('return { momentOf,', () => 'return { othersLine, othersShort, momentOf,');
const page = vm.createContext({ console, document: { getElementById: () => null, querySelector: () => null }, window: {}, maintenanceTwinPlan: {}, maintenanceDependencies: require('../../backend/features/maintenance/dependencies') });
vm.runInContext(`${['maintenanceVerdict', 'maintenancePlayback', 'maintenanceSubmissions'].map(script).join('\n')}\n${sheet}\n;globalThis.mv = maintenanceVerdict; globalThis.past = signOffPast;`, page);

// The kiosk of a test. tap('mei') is one press on Submit, a minute after the one before, and gives its row
function kiosk({ server = 'main', started = Date.parse('2026-12-15T01:00:00Z') } = {}) {
    const visits = createVisits({ started }), marks = new Map();
    return (who, end = 'error', { mark = who, name = who, email = `${who}@example.com` } = {}) => {
        if (!marks.has(mark)) marks.set(mark, `mark-${marks.size}`);
        const tap = visits.tap({ visitMark: marks.get(mark), userData: { name, email } });
        if (end === 'saved') tap.saved();
        return { server, visit: tap.visit, outcome: end, feedback_id: end === 'saved' ? 7 : null, save_ms: end === 'client_gone' ? null : 40 };
    };
}
// rows: oldest first, one a minute, the newest one a minute ago
const timed = (rows, last = NOW - MIN) => rows.map((row, i) => ({ line_ms: 1, gate_ms: 1, committed_at: null, ...row, t: row.t ?? last - (rows.length - 1 - i) * MIN }));
function table(rows, { column = true } = {}) {
    const db = new DatabaseSync(':memory:'), names = ['server', 'received_at', 'outcome', 'feedback_id', 'line_ms', 'gate_ms', 'save_ms', 'committed_at', ...(column ? ['visit'] : [])];
    db.exec(`CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, ${names.join(', ')})`);
    const add = db.prepare(`INSERT INTO submission_traces (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`);
    for (const row of rows) add.run(...names.map((name) => (name === 'received_at' ? iso(row.t) : row[name] ?? null)));
    const asked = [];
    return { asked, run: async (sql, params = []) => {
        asked.push(sql);
        if (!column && /\bvisit\b/.test(sql)) throw Object.assign(new Error("Unknown column 'visit'"), { code: 'ER_BAD_FIELD_ERROR' });
        return db.prepare(sql).all(...params.map((p) => (p instanceof Date ? iso(+p) : p)));
    } };
}
async function newest(rows, { faults = [], held = () => 0, seen, ...more } = {}) {
    const got = await read({ run: table(timed(rows), more).run, savedAlone: async () => ({ rows: [], cut: null }), held, now: NOW });
    if (seen) for (const row of got.missed) row.seen = seen;
    const saves = count(got, faults);
    return { got, saves, said: page.mv.signOffs({ readiness: { saves } }, NOW) };
}
const words = async (rows, more) => (({ said }) => [said.text, said.short, said.card, said.warns])(await newest(rows, more));

test('four taps of one visitor are one sign off that was not saved, and no warning', async () => {
    const tap = kiosk(), rows = [tap('ann', 'saved'), ...['mei', 'mei', 'mei', 'mei'].map((who) => tap(who))];
    const { saves, said } = await newest(rows);
    assert.deepEqual([saves.n, saves.tries, saves.visitors, saves.warns, saves.first, saves.last], [1, 4, false, false, iso(NOW - 4 * MIN), iso(NOW - MIN)]);
    assert.deepEqual([said.text, said.head, said.came, said.short, said.card], ['The newest sign off was not saved in 4 tries, the last one at 1:59 pm.', 'The newest sign off was not saved in 4 tries.', 'The last try was at 1:59 pm.', 'Newest sign off not saved', 'Newest not saved']);
    // one tap is told as before
    assert.equal((await words([tap('ann', 'saved'), tap('bob')]))[0], 'The newest sign off at 1:59 pm was not saved.');
});

test('three visitors who could not sign off are three, however often each of them tapped', async () => {
    const tap = kiosk(), two = ['mei', 'bob', 'mei', 'bob', 'mei'].map((who) => tap(who));
    assert.deepEqual(await words([tap('ann', 'saved'), ...two]), ['The newest 2 visitors could not sign off, the last try at 1:59 pm.', 'Newest 2 visitors not saved', '2 not saved', false]);
    assert.deepEqual(await words([...two, tap('cho')]), ['The newest 3 visitors could not sign off, the last try at 1:59 pm.', 'Newest 3 visitors not saved', '3 not saved', true]);
    const once = kiosk();
    assert.deepEqual(await words(['a', 'b', 'c'].map((who) => once(who))), ['The newest 3 visitors could not sign off, the last one at 1:59 pm.', 'Newest 3 visitors not saved', '3 not saved', true]);
});

test('a visitor who was saved in the end is not one of them, and neither is a second tap that came in after the saved one', async () => {
    const tap = kiosk();
    const rows = [tap('mei'), tap('mei'), tap('mei', 'saved')];
    assert.equal((await newest(rows)).saves.state, 'saved');
    assert.equal((await words([...rows, tap('bob')]))[0], 'The newest sign off at 1:59 pm was not saved.');
    // two taps on their way at once: both have the number, the first one is saved and the second one fails
    const [first, second] = [tap('cho'), tap('cho')], saved = { ...first, outcome: 'saved', feedback_id: 8 };
    const { saves } = await newest([saved, second]);
    assert.deepEqual([saves.state, saves.n, saves.again], ['saved', 0, null]);
    const both = await newest([saved, second, tap('dan')]);
    assert.deepEqual([both.saves.n, both.said.text, both.saves.again.saved], [1, 'The newest sign off at 1:59 pm was not saved.', false], 'the second tap is no other sign off that failed before a saved one');
    // a try before the saved one did fail
    const tried = await newest([tap('eve'), tap('eve', 'saved')]);
    assert.deepEqual([tried.saves.state, tried.saves.again.to, tried.saves.failedAt], ['saved', NOW - 2 * MIN, NOW - 2 * MIN]);
});

test('a number that can be of a visitor who is counted already never makes the sentence say visitors', async () => {
    const tap = kiosk();
    // the page was loaded again: the same name and email with another mark, so number 2 names number 1
    const rows = [tap('mei'), tap('mei', 'error', { mark: 'second page' })];
    assert.match(rows[1].visit, /-2=1\?$/);
    assert.deepEqual(await words(rows), ['The newest 2 sign offs were not saved, the last one at 1:59 pm.', 'Newest 2 sign offs not saved', '2 not saved', false]);
    // no name and no email
    const nameless = [tap('bob'), tap('x', 'error', { name: '', email: '' })];
    assert.match(nameless[1].visit, /\?\?$/);
    assert.match((await words(nameless))[0], /^The newest 2 sign offs were not saved/);
    // one with a number and one without
    assert.match((await words([tap('cho'), { ...tap('dan'), visit: null }]))[0], /^The newest 2 sign offs were not saved/);
});

test('after a restart, and on the other server, the same number is not the same visitor', async () => {
    const before = kiosk(), after = kiosk({ started: Date.parse('2026-12-15T05:50:00Z') }), other = kiosk({ server: 'kiosk' });
    // mei tapped before and after the restart, so she has two numbers and nobody knows that
    assert.deepEqual(await words([before('mei'), after('mei')]), ['The newest 2 sign offs were not saved, the last one at 1:59 pm.', 'Newest 2 sign offs not saved', '2 not saved', false]);
    const [a, b] = [before('bob'), other('cho')];
    assert.deepEqual([(await newest([{ ...a, visit: 'k1-7' }, { ...b, visit: 'k1-7' }])).saves].map((s) => [s.n, s.visitors]), [[2, false]]);
});

test('without a number each try counts on its own, as before', async () => {
    const tap = kiosk(), rows = ['mei', 'mei', 'mei', 'mei'].map((who) => ({ ...tap(who), visit: null }));
    const today = ['The newest 4 sign offs were not saved, the last one at 1:59 pm.', 'Newest 4 sign offs not saved', '4 not saved', true];
    assert.deepEqual(await words(rows), today);
    // the table is older than the column
    assert.deepEqual(await words(['mei', 'mei', 'mei', 'mei'].map((who) => tap(who)), { column: false }), today);
    // any other error is no "each on its own"
    await assert.rejects(read({ run: async () => { throw Object.assign(new Error('gone'), { code: 'ECONNREFUSED' }); }, savedAlone: async () => ({ rows: [], cut: null }), now: NOW }), /gone/);
    let asked = 0;
    await assert.rejects(read({ run: async () => { if (!asked++) throw Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' }); return []; }, savedAlone: async () => ({ rows: [], cut: null }), now: NOW }), /lost/, 'it is not asked a second time');
});

test('an end that nobody saw: one unknown try is enough, and it counts once', async () => {
    const tap = kiosk(), rows = [tap('mei', 'client_gone'), tap('mei'), tap('mei', 'client_gone')];
    const { saves, said } = await newest(rows);
    assert.deepEqual([saves.n, saves.unknown, said.text], [1, 1, 'The newest sign off has no save on record in 3 tries, the last one at 1:59 pm.']);
    const two = await newest([...rows, tap('bob')]);
    assert.deepEqual([two.saves.n, two.saves.unknown, two.said.text], [2, 1, 'The newest 2 visitors have no save on record, the last try at 1:59 pm.']);
});

test('what makes a warning counts visitors too: the time of a fault that is over, and the journeys that wait in memory', async () => {
    const tap = kiosk(), rows = ['mei', 'mei', 'mei', 'bob', 'bob'].map((who) => tap(who));
    // the fault was over 90 seconds ago. The last tap of bob came after it, so all before it count again: these are two visitors
    const fault = [{ from: NOW - 20 * MIN, failed: NOW - 19 * MIN, to: NOW - 90 * SEC }];
    assert.equal((await newest(rows, { faults: fault })).saves.warns, false);
    assert.equal((await newest([tap('cho'), ...rows], { faults: fault })).saves.warns, true);
    // five taps of two visitors, and some journeys are not in the table yet: two are too few to say it all the same
    assert.equal((await newest(rows, { held: () => 1 })).saves.why, 'waiting');
    assert.equal((await newest([tap('cho'), ...rows], { held: () => 1 })).saves.n, 3);
});

// ---------------------------------------------------------------- the sheet of one sign off
const around = async (rows, own, { held = () => 0 } = {}) => {
    const made = timed(rows), mine = made[own], at = mine.t + 42;
    const got = await others({ run: table(made).run, own: { ...mine, received_at: new Date(mine.t) }, at, until: at + 60 * MIN, now: NOW + 24 * 60 * MIN, savedAlone: async () => ({ rows: [], cut: null }), held, recording: () => true });
    const line = (part) => Array.from(page.past.othersLine(got[part], part, mine.t), (l) => l.text), short = (part) => page.past.othersShort(got[part], part);
    return { ...got, lines: [line('before'), line('after')], short: [short('before'), short('after')] };
};

test('the sheet of the next visitor counts the one before it once', async () => {
    const tap = kiosk(), rows = ['mei', 'mei', 'mei', 'mei', 'bob'].map((who) => tap(who)), next = await around(rows, 4);
    assert.deepEqual([next.before.n, next.before.tries, next.before.warns, next.before.tried], [1, 4, false, null]);
    assert.deepEqual([next.lines, next.short], [[['The one before it, at 1:58 pm, was not saved.'], []], ['the sign off before it was not saved', '']]);
    // three visitors in a row with this one: that is the warning
    const three = await around([...rows.slice(0, 4), tap('cho'), rows[4]], 5);
    assert.deepEqual([three.before.n, three.before.visitors, three.before.warns, three.lines[0]], [2, true, true, ['The 2 visitors before it could not sign off, the last try at 1:58 pm.']]);
    // four taps of one visitor are too few to say it while journeys wait in memory, and three visitors are enough
    assert.equal((await around(rows, 4, { held: () => 1 })).before.why, 'waiting');
    assert.equal((await around([tap('eve'), tap('fay'), tap('gus'), tap('ben')], 3, { held: () => 1 })).before.n, 3);
    const after = await around([rows[4], ...rows.slice(0, 4), tap('dan')], 0);
    assert.deepEqual([after.after.n, after.after.warns, after.lines[1], after.short[1]], [2, true, ['2 other visitors could not sign off, the last try at 1:59 pm.'], '2 visitors could not sign off']);
});

test('after a restart one of the others can be the visitor of the sheet, so they are sign offs and not visitors', async () => {
    const old = kiosk(), tap = kiosk({ started: Date.parse('2026-12-15T05:30:00Z') });
    const first = await around([old('mei'), tap('bob'), tap('mei')], 0), last = await around([old('bob'), old('mei'), tap('mei')], 2);
    assert.deepEqual([first.after.n, first.after.visitors, first.lines[1]], [2, false, ['2 others were not saved, the last one at 1:59 pm.']]);
    assert.deepEqual([last.before.n, last.before.visitors, last.lines[0]], [2, false, ['The 2 sign offs before it were not saved, the last one at 1:58 pm.']]);
    // one start of the server: these are two others for certain, also when the one of the sheet was saved
    for (const end of ['error', 'saved']) assert.equal((await around([tap('ann', end), tap('dan'), tap('eve')], 0)).after.visitors, true, end);
});

test('the other tries of the same visitor are told as that, and not as other sign offs', async () => {
    const tap = kiosk(), rows = ['mei', 'mei', 'mei', 'mei'].map((who) => tap(who));
    const third = await around(rows, 2);
    assert.deepEqual([third.before.state, third.before.warns, third.before.tried.n, third.after.tried.n], ['saved', false, 2, 1]);
    assert.deepEqual(third.lines, [['2 earlier tries of this visitor were not saved, the last one at 1:57 pm.'], ['A later try of this visitor was not saved, at 1:59 pm.']]);
    assert.deepEqual(third.short, ['2 earlier tries of this visitor were not saved', 'a later try of this visitor was not saved']);
    // the last try was saved: the ones before it are told, and after it there is nothing
    const inTheEnd = [...rows.slice(0, 2), tap('mei', 'saved')], saved = await around(inTheEnd, 2);
    assert.deepEqual([saved.lines[0], saved.after.tried], [['2 earlier tries of this visitor were not saved, the last one at 1:58 pm.'], null]);
    // on the sheet of the first try, a visitor who was saved in the end has no later try that failed
    assert.deepEqual((await around(inTheEnd, 0)).lines[1], []);
    // another visitor in between
    const mixed = await around([tap('bob'), rows[0], rows[1]], 2);
    assert.deepEqual(mixed.lines[0], ['The one before it, at 1:57 pm, was not saved.', 'An earlier try of this visitor was not saved, at 1:58 pm.']);
});

test('no answer that goes to a page holds the number of a visit', async () => {
    const tap = kiosk(), rows = ['mei', 'mei', 'bob', 'cho'].map((who) => tap(who)), number = /visit"|k?[0-9a-z]+-\d+(=\d+\??)?"/;
    assert.match(JSON.stringify({ visit: rows[0].visit }), number, 'it would be found');
    const { saves } = await newest(rows), { before, after } = await around(rows, 1);
    for (const said of [saves, before, after]) assert.doesNotMatch(JSON.stringify(said), number);
    assert.deepEqual([saves.n, before.tried.n, after.n], [3, 1, 2]);
});

test('others who failed first and were saved within the hour are not told as not saved', async () => {
    const tap = kiosk(), own = tap('ann', 'saved');
    const got = await around([own, tap('bob'), tap('bob'), tap('bob', 'saved'), tap('cho')], 0);
    assert.deepEqual([got.after.n, got.lines[1]], [1, ['Another one was not saved.']]);
    // two were not saved. The one between them who was saved in the end does not make them three in a row
    const two = await around([own, tap('hal'), tap('ida'), tap('jon'), tap('hal', 'saved')], 0);
    assert.deepEqual([two.after.n, two.after.warns], [2, false]);
    // the second of two taps that were on their way at once came in after the saved one of the same visitor
    const [first, second] = [tap('kim'), tap('kim')];
    assert.equal((await around([{ ...first, outcome: 'saved', feedback_id: 9 }, second], 0)).after.tried, null);
});
// <Jun Kai end>
