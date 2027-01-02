// Owner: Role 3, Jun Kai.
// Unit tests for the number that the tries of one sign off share (backend/features/trace/visitNumbers.js, submissionTrace.js,
// traceStore.js and archive/deletedCounts.js): who gets the same number, which forms get one at all, that a fault or a table
// without the column loses no journey, and that it goes with a deleted sign off. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// a database that only notes what it is asked
const asked = []; let answer = () => [];
const file = require.resolve('../../backend/core/db');
require.cache[file] = Object.assign(new module.constructor(file), { filename: file, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: async (sql, params) => { asked.push([sql.replace(/\s+/g, ' '), params]); return [answer(sql)]; } }) }) } });
const { createVisits, firstOf, KEPT_MS, MAX_OPEN, MAX_OF_ONE, SAVED_MS, MAX_SAVED } = require('../../backend/features/trace/visitNumbers');
const { createTracer } = require('../../backend/features/trace/submissionTrace');
const { store, forgetVisits, forgetDeleted } = require('../../backend/features/trace/traceStore');
const twinFeed = require('../../backend/features/trace/twinFeed');

const ann = { name: 'Ann Lee', email: 'ann@example.com' }, ben = { name: 'Ben Tan', email: 'ben@example.com' };
const START = Date.parse('2026-12-29T01:00:00.000Z'), RUN = START.toString(36);
const make = (more) => createVisits({ started: START, ...more });
// without a mark: a page that was open before the marks came. With one: marked('a', ann)
const tap = (visits, userData, ...more) => visits.tap({ userData }, ...more), numbers = (visits, ...given) => given.map((userData) => tap(visits, userData).visit);
const marked = (visits, ...given) => given.map(([visitMark, userData]) => visits.tap({ visitMark, userData }, assert.fail).visit.split('-')[1]);

test('every tap of one visitor gets the same number until one is saved, and a tap after that a new one that can be the same visitor', () => {
    const visits = make();
    const [first, second, other] = [tap(visits, ann), tap(visits, { name: '  ann LEE ', email: 'ANN@example.com ' }), tap(visits, ben)];
    assert.deepEqual([first.visit, second.visit, other.visit], [`${RUN}-1`, `${RUN}-1`, `${RUN}-2`]);
    second.saved();
    assert.equal(second.visit, `${RUN}-1`, 'its own row still gets the number');
    // the answer of the save can have been lost, so this can be the second tap of one sign off
    assert.deepEqual(numbers(visits, ann, ben), [`${RUN}-3?`, `${RUN}-2`]);
    assert.equal(visits.size(), 2);
});

test('a corrected name or email, and a family with one email, get a number that says "can be the same"', () => {
    const visits = make();
    assert.deepEqual(numbers(visits, ann, { ...ann, name: 'Anne Lee' }, { ...ann, email: 'ann@example.org' }, { ...ann, name: 'Anne Lee' }), [`${RUN}-1`, `${RUN}-2?`, `${RUN}-3?`, `${RUN}-2?`]);
    // nothing in common: nobody can know, so it is another sign off
    assert.deepEqual(numbers(visits, { name: 'Anna', email: 'anna@example.org' }), [`${RUN}-4`]);
    // the first one is saved already: the next one of a family, or the same visitor who got no answer and corrected the name
    for (const next of [{ ...ann, name: 'Tim Lee' }, { ...ann, email: 'ann@example.org' }]) {
        const family = make(); tap(family, ann).saved();
        assert.deepEqual(numbers(family, next, ben), [`${RUN}-2?`, `${RUN}-3`]);
    }
    // two who type the same thing count as one, as in the save
    assert.deepEqual(numbers(make(), ann, { ...ann }), [`${RUN}-1`, `${RUN}-1`]);
});

test('the tries of one mark are one visitor, whatever is corrected step by step, and also without a name', () => {
    const visits = make(), typo = { name: 'An Lee', email: 'ann@exampel.com' };
    // the name first, then the email, and the first version once more
    assert.deepEqual(marked(visits, ['a', typo], ['a', { ...typo, name: ann.name }], ['a', ann], ['a', typo]), ['1', '1', '1', '1']);
    // first nothing, then only a name, then both
    assert.deepEqual(marked(visits, ['b', {}], ['b', { name: ben.name }], ['b', ben], ['b', {}]), ['2??', '2??', '2??', '2??']);
    assert.deepEqual(marked(make(), ['c', {}], ['d', {}], ['c', null]), ['1??', '2??', '1??'], 'nobody can know whether two without a name are two');
});

test('another mark with the same name or email can be the same visitor or somebody else, and never one for certain', () => {
    const visits = make();
    // two who type the same, a page that was loaded again, a family
    assert.deepEqual(marked(visits, ['a', ann], ['b', ann], ['a', ann], ['b', ann], ['c', { ...ann, name: 'Tim Lee' }], ['d', ben]), ['1', '2=1?', '1', '2=1?', '3?', '4']);
    // a page from before the marks
    assert.deepEqual([...numbers(visits, ann), ...numbers(visits, ann)], [`${RUN}-5=1?`, `${RUN}-5=1?`]);
    // what a visitor typed before the correction counts too
    const typo = { ...ann, email: 'ann@exampel.com' }, other = make();
    assert.deepEqual(marked(other, ['a', typo], ['a', ann], ['b', { name: 'Anne', email: typo.email }], ['c', { name: 'Tim', email: ann.email }]), ['1', '1', '2?', '3?']);
});

test('another mark with the same name and the same email names the first number of that visitor', () => {
    const visits = make();
    // three pages: each one names the first, and the first says nothing of the others
    assert.deepEqual(marked(visits, ['a', ann], ['b', { name: ' ANN lee', email: ann.email }], ['c', ann], ['a', ann]), ['1', '2=1?', '3=1?', '1']);
    // the first one is saved, and its other pages are still open
    visits.tap({ visitMark: 'a', userData: ann }).saved();
    assert.deepEqual(marked(visits, ['d', ann], ['e', { ...ann, name: 'Tim Lee' }], ['f', { name: ann.name }], ['g', {}]), ['4=1?', '5?', '6?', '7??'], 'only both together');
    // a second page that got the same email only later has its number already. The next page still names the first one
    assert.deepEqual(marked(make(), ['a', ann], ['b', { ...ann, email: 'an@example.com' }], ['b', ann], ['c', ann]), ['1', '2?', '2?', '3=1?']);
    // a visitor who is saved everywhere is not open any more, so nobody is named
    const saved = make(); saved.tap({ visitMark: 'a', userData: ann }).saved();
    assert.deepEqual(marked(saved, ['b', ann]), ['2?']);
    // the first one had no name at its first try, and corrected its email
    const late = make(); marked(late, ['a', {}], ['a', { ...ann, email: 'ann@exampel.com' }], ['a', ann]);
    assert.deepEqual([...marked(late, ['b', ann]), ...['x-12', 'x-12?', 'x-12??', 'x-15=12?', 'x1-9=1?'].map(firstOf)], ['2=1?', 'x-12', 'x-12', 'x-12', 'x-12', 'x1-1']);
});

test('the column holds the longest number there can be, and one that is too long costs the number and not the row', async () => {
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'database', name), 'utf8'), widths = [/visit VARCHAR\((\d+)\)/, /`visit` varchar\((\d+)\)/].map((form, i) => Number(read(['migrations/028_submission_traces_visit.sql', 'schema.snapshot.sql'][i]).match(form)[1]));
    // a clock that is centuries ahead, and as many sign offs as a counter can count
    const run = Date.parse('3000-01-01').toString(36), most = Number.MAX_SAFE_INTEGER, visits = createVisits({ started: Date.parse('3000-01-01') });
    assert.deepEqual(['a', 'b'].map((visitMark) => visits.tap({ visitMark, userData: ann }).visit), [`${run}-1`, `${run}-2=1?`]);
    assert.deepEqual([`${run}-${most}=${most}?`.length, ...widths], [44, 48, 48]);
    asked.length = 0; answer = (sql) => { if (/visit/.test(sql)) throw Object.assign(new Error("Data too long for column 'visit' at row 1"), { code: 'ER_DATA_TOO_LONG' }); return []; };
    await store.addTrace({ feedbackId: 5, server: 'main', source: 'mobile', receivedAt: new Date(START), outcome: 'saved', visit: 'x'.repeat(60) });
    assert.deepEqual(asked.map(([sql]) => /visit/.test(sql)), [true, false]);
    // another value that is too long is still a fault
    answer = () => { throw Object.assign(new Error("Data too long for column 'outcome' at row 1"), { code: 'ER_DATA_TOO_LONG' }); };
    await assert.rejects(store.addTrace({ feedbackId: 5, server: 'main', receivedAt: new Date(START), outcome: 'x', visit: null }), /outcome/);
    answer = () => [];
});

test('a correction that makes two visitors look like one gets a number that says so', () => {
    // Ann failed on one tablet, and then mistypes both on another one before she corrects them
    const visits = make(), typo = { name: 'An Lee', email: 'ann@exampel.com' };
    assert.deepEqual(marked(visits, ['a', ann], ['b', typo], ['b', { ...typo, name: ann.name }], ['b', ann], ['b', typo]), ['1', '2', '3?', '3?', '2']);
    // the same with one that is saved already
    const later = make(); later.tap({ visitMark: 'a', userData: ann }).saved();
    assert.deepEqual(marked(later, ['b', typo], ['b', { ...typo, name: ann.name }]), ['2', '3?']);
});

test('the same mark with another name and another email at once can be somebody who goes on with a page that was left open', () => {
    const visits = make();
    assert.deepEqual(marked(visits, ['a', ann], ['a', ben], ['a', ben], ['a', ann], ['a', {}]), ['1', '2?', '2?', '1', '1']);
    // a third version that has something of both
    assert.deepEqual(marked(visits, ['a', { name: ann.name, email: ben.email }]), ['3?']);
});

test('after the save the same mark gets a new number that says "can be the same", whatever the form says now', () => {
    const visits = make(), save = (visitMark, userData) => visits.tap({ visitMark, userData }).saved();
    marked(visits, ['a', { ...ann, name: 'An Lee' }]); save('a', ann);
    assert.deepEqual(marked(visits, ['a', ben]), ['2?']);
    // the first name of the saved one is known too
    assert.deepEqual(marked(visits, ['b', { name: 'An Lee', email: 'other@example.com' }]), ['3?']);
    save('c', {});
    assert.deepEqual(marked(visits, ['c', { name: 'Cat Ho', email: 'cat@example.com' }]), ['5?']);
});

test('without a mark a form needs a name and an email, and a fault costs the number only', () => {
    const visits = make();
    for (const userData of [null, undefined, {}, { name: 'Ann Lee' }, { email: 'ann@example.com' }, { name: ' ', email: 'ann@example.com' }, { name: ['Ann'], email: { a: 1 } }]) assert.equal(tap(visits, userData, assert.fail).visit, null, JSON.stringify(userData));
    assert.equal(visits.tap({ visitMark: '', userData: { name: 'Ann Lee' } }).visit, null);
    // a saved one without a number is still known by its name
    tap(visits, { name: 'Ann Lee' }).saved(); tap(visits, {}).saved();
    assert.deepEqual(numbers(visits, ann, ben), [`${RUN}-1?`, `${RUN}-2`]);
    // two without an email have nothing in common by that
    assert.deepEqual(marked(visits, ['a', { name: 'Dan Ng' }], ['b', { name: 'Eve Ong' }]), ['3', '4']);
    const faults = [], broken = visits.tap({ get userData() { throw new Error('a fault'); } }, (error) => faults.push(error.message));
    broken.saved();
    assert.deepEqual([broken.visit, faults], [null, ['a fault']]);
});

test('a saved visitor is known for 30 minutes, which is longer than the page can keep the form without a touch', (t) => {
    const page = fs.readFileSync(path.join(__dirname, '../../frontend/feedback/js/core.js'), 'utf8').match(/const INACTIVITY_TIMEOUT = (\d+) \* 60 \* 1000;/);
    assert.ok(page, 'the limit of the page has another form now');
    assert.ok(SAVED_MS > 2 * Number(page[1]) * 60 * 1000, 'the page waits so long for an answer, and shows the form so long after an error: SAVED_MS in visitNumbers.js has to be longer than both together');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const visits = make(), after = (ms, userData) => { t.mock.timers.tick(ms); return numbers(visits, userData)[0].split('-')[1]; };
    tap(visits, ann).saved(); tap(visits, ben).saved();
    assert.equal(after(SAVED_MS - 1000, ann), '3?');
    // the second tap was refused, so a third one is the same sign off, also when it comes later
    assert.equal(after(1000, ann), '3?');
    assert.equal(after(0, ben), '4', 'half an hour after the save it is a new sign off');
    // only one that is saved ends its number, and once
    const one = tap(visits, ben); one.saved(); one.saved();
    assert.equal(after(SAVED_MS, { ...ben, name: 'Bea Tan' }), '5');
});

test('a saved sign off is known without a number of its own, and when no more can be kept every new number says so', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let clock = 0;
    const visits = make({ max: 1, maxSaved: 2, now: () => clock }), after = (...given) => numbers(visits, ...given).map((visit) => visit && visit.split('-')[1]);
    const first = tap(visits, ben), full = tap(visits, ann);
    assert.equal(full.visit, null, 'the list is full');
    full.saved(); first.saved();
    assert.deepEqual(after(ann), ['2?']);
    tap(visits, ann).saved(); // the third one finds no place
    const cat = { name: 'Cat Ho', email: 'cat@example.com' };
    assert.deepEqual(after(cat), ['3?']);
    tap(visits, cat).saved();
    clock += SAVED_MS; t.mock.timers.tick(SAVED_MS);
    assert.deepEqual(after({ name: 'Dan Ng', email: 'dan@example.com' }), ['4']);
});

test('one save takes one place', () => {
    const visits = make({ maxSaved: 2 }), first = tap(visits, ann);
    first.saved(); first.saved(); tap(visits, ben).saved();
    assert.deepEqual(numbers(visits, { name: 'Cat Ho', email: 'cat@example.com' }), [`${RUN}-3`], 'there was room for both');
});

test('one address takes 100 of the 500 places at most, so the tablets keep theirs', () => {
    const visits = make(), send = (i, address) => tap(visits, { name: `Name ${i}`, email: `n${i}@example.com` }, assert.fail, address).visit;
    const flood = [...Array(600)].map((_, i) => send(i, '10.0.0.9'));
    assert.deepEqual([flood.filter(Boolean).length, visits.size(), flood[100]], [MAX_OF_ONE, MAX_OF_ONE, null]);
    assert.equal(send(3, '10.0.0.9'), flood[3], 'the known ones keep their number');
    for (let tablet = 1; tablet <= 4; tablet++) assert.ok([...Array(100)].every((_, i) => send(tablet * 1000 + i, `10.0.0.${tablet}`)), `tablet ${tablet}`);
    assert.deepEqual([visits.size(), send(9999, '10.0.0.5')], [MAX_OPEN, null]);
    // taps without an address count as one
    const none = make({ maxOfOne: 1 });
    assert.deepEqual(numbers(none, ann, ben), [`${RUN}-1`, null]);
});

test('only a form that reaches the line of saves gets a number, once, and the recorder keeps nothing of it', async () => {
    const visits = make(), { rows, tracer } = recorder(visits);
    let reads = 0; const form = () => ({ get userData() { reads += 1; return ann; } });
    // turned away: a bad form, too many forms, a second tap that gets the answer of the first one
    for (const status of [400, 429]) tracer.newTrace('main', 't', form()).finish(status, false);
    const second = tracer.newTrace('main', 't', form()); second.mark('same_again', { answered() {} }); second.finish(200, false);
    await settle();
    assert.deepEqual([reads, visits.size(), rows.length], [0, 0, 0]);
    // it is made when the form leaves the line, so what the page sends later changes nothing
    const saved = tracer.newTrace('main', 't', form());
    steps(saved, ['line_left']); assert.deepEqual([reads, visits.size()], [1, 1]);
    steps(saved, ['gate_passed'], ['committed', { feedbackId: 7 }], ['released'], ['replied']); saved.finish(200, false); await settle();
    assert.deepEqual([reads, visits.size(), rows.at(-1).visit], [1, 0, `${RUN}-1`]);
    // an error before the line, and a visitor who left while the form was waiting in it: both have a row, and so a number
    tracer.newTrace('main', 't', { userData: ben }).finish(500, false);
    const gone = tracer.newTrace('main', 't', { userData: ben }); gone.finish(null, true); await settle();
    assert.deepEqual(rows.slice(-2).map((row) => [row.outcome, row.visit]), [['error', `${RUN}-2`], ['client_gone', `${RUN}-2`]]);
    steps(gone, ['line_left'], ['committed', { feedbackId: 8 }]);
    assert.equal(visits.size(), 0);
});

test('the number gets the form and the address of the connection, and a request without one is recorded all the same', async () => {
    const given = [], rows = [], visits = { tap: (form, report, address) => { given.push([form.userData.name, address]); return { visit: null, saved() {} }; } };
    const tracer = createTracer({ addTrace: async (row) => { rows.push(row.outcome); } }, { tracingOn: () => true, visits });
    for (const socket of [{ remoteAddress: '::ffff:10.0.0.7' }, { remoteAddress: 'fe80::1%4' }, {}, undefined]) {
        const ends = {}, res = { statusCode: 500, json() {}, end() {}, on: (name, step) => { ends[name] = step; } };
        await new Promise((done) => { tracer.watchSubmissions('main')({ method: 'POST', path: '/submit-feedback', body: { userData: ann }, headers: {}, socket }, res, done); });
        ends.finish(); await settle();
    }
    assert.deepEqual([given, rows], [['10.0.0.7', 'fe80::1', '', ''].map((address) => ['Ann Lee', address]), ['error', 'error', 'error', 'error']]);
});

test('what is kept to know a visitor again ends after a day, holds 500 at most, and is no name, email or lasting mark', (t) => {
    assert.deepEqual([KEPT_MS, MAX_OPEN, MAX_OF_ONE, SAVED_MS, MAX_SAVED], [24 * 60 * 60 * 1000, 500, 100, 30 * 60 * 1000, 1000]);
    // a saved one leaves nothing behind that waits for the end of the day
    const cleared = t.mock.method(globalThis, 'clearTimeout'); tap(make(), ann).saved();
    assert.equal(cleared.mock.callCount(), 1);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const visits = make({ max: 2 });
    numbers(visits, ann);
    t.mock.timers.tick(KEPT_MS - 1000);
    // full: a new one gets no number instead of the place of another one, and the known ones keep theirs
    assert.deepEqual(numbers(visits, ben, { name: 'Cat', email: 'cat@example.com' }, ann), [`${RUN}-2`, null, `${RUN}-1`]);
    t.mock.timers.tick(1000);
    assert.equal(visits.size(), 1, 'a day after its first tap, also when nobody taps any more');
    assert.deepEqual(numbers(visits, ann), [`${RUN}-3`]);
    // the number of a server that starts again says that it is of another run
    assert.deepEqual(numbers(createVisits({ started: START + 5000 }), ann), [`${(START + 5000).toString(36)}-1`]);
});

const steps = (trace, ...names) => { for (const [step, detail] of names) trace.mark(step, detail); };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
function recorder(visits, more = {}) {
    const rows = [], lates = [];
    const tracer = createTracer({ addTrace: async (row) => { rows.push(row); }, savedLate: async (row) => { lates.push(row); }, setEmail: async () => {}, ...more }, { tracingOn: () => true, visits });
    const send = (userData, id, status = id ? 200 : 500) => { const trace = tracer.newTrace('main', 'mobile', { userData }); steps(trace, ['line_left'], ['gate_passed'], ...(id ? [['committed', { feedbackId: id }]] : []), ['released'], ['replied']); trace.finish(status, false); return trace; };
    return { rows, lates, tracer, send };
}

test('the rows of a visitor whose save failed three times carry one number, and the one after the save another', async () => {
    const { rows, send } = recorder(make());
    send(ann); send(ben); send(ann); send(ann, 7); send(ann, null, 429); send(null);
    await settle();
    assert.deepEqual(rows.map((row) => [row.visit, row.outcome]), [[`${RUN}-1`, 'error'], [`${RUN}-2`, 'error'], [`${RUN}-1`, 'error'], [`${RUN}-1`, 'saved'], [`${RUN}-3?`, 'daily_limit'], [null, 'error']]);
});

test('a save that ends late, or whose commit is only found later, ends its number as well', async () => {
    const visits = make(), { rows, lates, tracer } = recorder(visits);
    const gone = tracer.newTrace('main', 'mobile', { userData: ann });
    steps(gone, ['line_left'], ['gate_passed']); gone.finish(null, true); await settle();
    gone.mark('committed', { feedbackId: 9 }); await settle();
    assert.deepEqual([rows.map((row) => [row.visit, row.outcome]), lates.map((row) => [row.visit, row.outcome])], [[[`${RUN}-1`, 'client_gone']], [[`${RUN}-1`, 'saved_late']]]);
    let ended; const unknown = tracer.newTrace('main', 'mobile', { userData: ann });
    steps(unknown, ['line_left'], ['gate_passed'], ['commit_unknown', { feedbackId: 10, waitedMs: 5, end: new Promise((resolve) => { ended = resolve; }) }], ['released'], ['replied']);
    unknown.finish(500, false);
    assert.equal(tap(visits, ann).visit, `${RUN}-2?`, 'not known yet: it is the same sign off');
    ended('saved'); await settle();
    assert.equal(tap(visits, ann).visit, `${RUN}-3?`);
    assert.equal(rows[1].visit, `${RUN}-2?`);
});

test('no journey is lost without a number', async () => {
    const real = createVisits(), broken = recorder({ tap: (form, report) => real.tap({ get userData() { throw new Error('a fault while the number is made'); } }, report) });
    broken.send(ann, 7); await settle();
    assert.deepEqual(broken.rows.map((row) => [row.visit, row.outcome, row.feedbackId]), [[null, 'saved', 7]]);
});

test('a table without the column keeps every journey, and another fault is still one', async () => {
    asked.length = 0;
    const row = { feedbackId: 5, server: 'main', source: 'mobile', receivedAt: new Date(START), outcome: 'saved', visit: `${RUN}-1` };
    await store.addTrace(row);
    assert.equal(asked.length, 1, 'one statement, as before');
    assert.match(asked[0][0], /email_ms, visit\).*visit = added\.visit$/); assert.equal(asked[0][1].at(-1), `${RUN}-1`);
    answer = (sql) => { if (/visit/.test(sql)) throw Object.assign(new Error("Unknown column 'visit' in 'field list'"), { code: 'ER_BAD_FIELD_ERROR' }); return []; };
    await store.addTrace(row);
    assert.equal(asked.length, 3); assert.doesNotMatch(asked[2][0], /visit/);
    for (const [sql, params] of asked) assert.equal((sql.match(/\?/g) || []).length, params.length);
    // why its email did not go out is still kept, that is another column
    asked.length = 0;
    await store.addTrace({ ...row, emailState: 'failed', emailWhy: 'address' }); await settle();
    assert.deepEqual(asked.map(([sql]) => (/email_why/.test(sql) ? 'why' : /visit/.test(sql) ? 'with' : 'without')), ['with', 'without', 'why']);
    asked.length = 0;
    answer = () => { throw Object.assign(new Error('gone'), { code: 'ECONNREFUSED' }); };
    await assert.rejects(store.addTrace(row), /gone/); assert.equal(asked.length, 1);
});

test('a sign off at the end of its keep time takes its number off all its tries, and a database without the column is cleaned as before', async () => {
    // 5 names 2, and 7 names somebody who stays
    const said = [], tx = { all: async (sql, params) => { said.push([sql, params]); return /=/.test(sql) && /LIKE/.test(sql) ? [{ visit: 'a-5=2?' }, { visit: 'a-7=6?' }] : [{ visit: 'a-1' }, { visit: 'a-2?' }]; }, run: async (sql, params) => { said.push([sql, params]); } };
    await forgetVisits(tx, [7, 8]);
    assert.match(said[0][0], /feedback_id IN \(\?\)/); assert.deepEqual(said[0][1], [[7, 8]]);
    assert.match(said[2][0], /^UPDATE submission_traces SET visit = NULL WHERE visit IN \(\?\)$/); assert.deepEqual(said[2][1], [['a-1', 'a-1?', 'a-1??', 'a-2', 'a-2?', 'a-2??', 'a-5=2?']]);
    said.length = 0; await forgetVisits({ ...tx, all: async () => [] }, [7]); assert.equal(said.length, 0);
    const fails = (code) => forgetVisits({ all: async () => { throw Object.assign(new Error(code), { code }); } }, [7]);
    await fails('ER_BAD_FIELD_ERROR'); await fails('ER_NO_SUCH_TABLE'); await assert.rejects(fails('ER_LOCK_DEADLOCK'));
});

test('after a delete every number without a sign off goes, and a locked table is asked again until it is done', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const turn = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
    const names = () => asked.splice(0).map(([sql, params]) => `${sql.split(' ')[0]} ${params.flat().length}`);
    asked.length = 0;
    let many = [...Array(501)].map((_, i) => ({ visit: `a-${i}` }));
    answer = (sql) => (/^SELECT/.test(sql) ? many.splice(0) : []);
    const first = forgetDeleted(); forgetDeleted(); forgetDeleted();
    await first;
    assert.match(asked[0][0], /^SELECT DISTINCT visit FROM submission_traces WHERE feedback_id IS NOT NULL AND NOT EXISTS \(SELECT 1 FROM feedback WHERE feedback\.id = submission_traces\.feedback_id\) AND visit IS NOT NULL$/);
    assert.deepEqual(names(), ['SELECT 0', 'SELECT 0', 'UPDATE 500', 'UPDATE 500', 'UPDATE 500', 'UPDATE 3', 'SELECT 0'], 'three deletes at one moment ask twice');
    // a delete that ends while it runs is looked at too
    let during = true;
    answer = () => { if (during) { during = false; forgetDeleted(); } return []; };
    await forgetDeleted();
    assert.deepEqual(names(), ['SELECT 0', 'SELECT 0']);
    // at whatever moment it ends, also while the run before it is just finishing
    for (let steps = 0; steps < 20; steps++) {
        let before = null;
        answer = () => {
            if (before === null) {
                let step = Promise.resolve();
                for (let i = 0; i < steps; i++) step = step.then(() => {});
                step.then(() => { before = asked.length; forgetDeleted(); });
                before = 0;
            }
            return [];
        };
        asked.length = 0; forgetDeleted(); await turn();
        assert.ok(asked.length > before && before > 0, `the delete ${steps} steps later was forgotten`);
    }
    names();
    // locked, and a minute later free again
    let locked = true;
    answer = (sql) => { if (/^UPDATE/.test(sql) && locked) throw Object.assign(new Error('locked'), { code: 'ER_LOCK_WAIT_TIMEOUT' }); return /^SELECT/.test(sql) && !/LIKE/.test(sql) ? [{ visit: 'a-1' }] : []; };
    await forgetDeleted();
    assert.deepEqual(names(), ['SELECT 0', 'SELECT 0', 'UPDATE 3']);
    t.mock.timers.tick(59000); await turn(); assert.deepEqual(names(), []);
    t.mock.timers.tick(1000); await turn(); assert.deepEqual(names(), ['SELECT 0', 'SELECT 0', 'UPDATE 3'], 'still locked');
    locked = false;
    t.mock.timers.tick(60000); await turn(); assert.deepEqual(names(), ['SELECT 0', 'SELECT 0', 'UPDATE 3']);
    t.mock.timers.tick(10 * 60000); await turn(); assert.deepEqual(names(), [], 'done');
    // three deletes while it is locked, and one after it: one more try, not three
    locked = true;
    for (let i = 0; i < 3; i++) { await forgetDeleted(); t.mock.timers.tick(5000); }
    names();
    t.mock.timers.tick(59000); await turn(); assert.deepEqual(names(), ['SELECT 0', 'SELECT 0', 'UPDATE 3']);
    locked = false;
    await forgetDeleted(); names();
    t.mock.timers.tick(10 * 60000); await turn(); assert.deepEqual(names(), [], 'the delete after it has done the work');
    // before migration 028 there is nothing to do, now or later
    answer = () => { throw Object.assign(new Error('no column'), { code: 'ER_BAD_FIELD_ERROR' }); };
    await forgetDeleted(); names();
    t.mock.timers.tick(10 * 60000); await turn(); assert.deepEqual(names(), []);
    answer = () => [];
});

test('each clean up also takes the numbers that a stopped server left over', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    asked.length = 0; answer = () => [];
    const stop = createTracer({ cleanUp: async () => {} }, { tracingOn: () => true }).startCleanup(3600000), turn = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
    const times = () => asked.splice(0).filter(([sql]) => /^SELECT DISTINCT visit .* NOT EXISTS/.test(sql)).length;
    t.mock.timers.tick(59000); await turn(); assert.equal(times(), 0);
    t.mock.timers.tick(1000); await turn(); assert.equal(times(), 1, 'a minute after the start');
    t.mock.timers.tick(3600000 - 60000); await turn(); assert.equal(times(), 1, 'and at each round');
    stop();
});

test('no list, sheet or playback asks for the number', () => {
    for (const [name, sql] of Object.entries(twinFeed)) if (/_SQL$/.test(name)) assert.doesNotMatch(sql, /\bvisit\b|SELECT \*/, name);
    // a page only gets what a server file reads, and only the recorder knows the number. realSaves.js counts by it and sends the counts
    // (oneVisitorCountsOnce.test.js: no answer holds a number)
    const root = path.join(__dirname, '..', '..', 'backend', 'features'), code = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const readers = fs.readdirSync(root, { recursive: true }).filter((name) => /\.js$/.test(name) && /submission_traces/.test(code(name)));
    assert.ok(readers.length > 8, readers.join());
    assert.deepEqual(readers.filter((name) => /\bvisit\b/.test(code(name))).map((name) => path.basename(name)).sort(), ['realSaves.js', 'traceStore.js', 'visitors.js']);
    // the reader of the incident file, which sends counts (visitorsOfIncident.test.js)
    const asks = fs.readdirSync(root, { recursive: true }).filter((name) => /\.js$/.test(name) && /addVisits/.test(code(name)));
    assert.deepEqual(asks.map((name) => path.basename(name)).sort(), ['impact.js', 'visitors.js']);
});
// <Jun Kai end>
