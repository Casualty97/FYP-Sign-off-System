// Owner: Role 3, Jun Kai.
// Unit tests for the number that the tries of one sign off share (backend/features/trace/visitNumbers.js, submissionTrace.js,
// traceStore.js and archive/deletedCounts.js): who gets the same number, that nobody waits for it, that a fault or a table
// without the column loses no journey, and that it goes with a deleted sign off. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// a folder of its own for the photos, and a database that only notes what it is asked
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'visit-numbers-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
require('../../backend/core/paths').UPLOADS = home;
const asked = []; let answer = () => [];
const file = require.resolve('../../backend/core/db');
require.cache[file] = Object.assign(new module.constructor(file), { filename: file, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: async (sql, params) => { asked.push([sql.replace(/\s+/g, ' '), params]); return [answer(sql)]; } }) }) } });
const { createVisits, KEPT_MS, MAX_OPEN } = require('../../backend/features/trace/visitNumbers');
const { createTracer } = require('../../backend/features/trace/submissionTrace');
const { Readable } = require('node:stream');
const { store, forgetVisits } = require('../../backend/features/trace/traceStore');
const twinFeed = require('../../backend/features/trace/twinFeed');

const ann = { name: 'Ann Lee', email: 'ann@example.com' }, ben = { name: 'Ben Tan', email: 'ben@example.com' };
const START = Date.parse('2026-12-29T01:00:00.000Z'), RUN = START.toString(36);
const make = (more) => createVisits({ started: START, ...more });
const numbers = (visits, ...given) => given.map((userData) => visits.tap(userData).visit());

test('every tap of one visitor gets the same number until one is saved, and the next sign off gets a new one', () => {
    const visits = make();
    const [first, second, other] = [visits.tap(ann), visits.tap({ name: '  ann LEE ', email: 'ANN@example.com ' }), visits.tap(ben)];
    assert.deepEqual([first.visit(), second.visit(), other.visit()], [`${RUN}-1`, `${RUN}-1`, `${RUN}-2`]);
    second.saved();
    assert.equal(second.visit(), `${RUN}-1`, 'its own row still gets the number');
    assert.deepEqual(numbers(visits, ann, ben), [`${RUN}-3`, `${RUN}-2`]);
    assert.equal(visits.size(), 2);
});

test('a corrected name or email, and a family with one email, get a number that says "can be the same"', () => {
    const visits = make();
    assert.deepEqual(numbers(visits, ann, { ...ann, name: 'Anne Lee' }, { ...ann, email: 'ann@example.org' }, { ...ann, name: 'Anne Lee' }), [`${RUN}-1`, `${RUN}-2?`, `${RUN}-3?`, `${RUN}-2?`]);
    // nothing in common: nobody can know, so it is another sign off
    assert.deepEqual(numbers(visits, { name: 'Anna', email: 'anna@example.org' }), [`${RUN}-4`]);
    // the first of a family is saved already: the next one is somebody else
    const family = make(), mother = family.tap(ann); mother.saved();
    assert.deepEqual(numbers(family, { ...ann, name: 'Tim Lee' }), [`${RUN}-1`.replace('-1', '-2')]);
    // two who type the same thing count as one, as in the save
    assert.deepEqual(numbers(make(), ann, { ...ann }), [`${RUN}-1`, `${RUN}-1`]);
});

test('without a name or an email the photo decides, and without it there is no number', async () => {
    const names = ['a1.png', 'a2.png', 'b.png'], id = (i) => names[i];
    fs.mkdirSync(path.join(home, 'photos'), { recursive: true });
    names.forEach((name, i) => fs.writeFileSync(path.join(home, 'photos', name), i === 2 ? 'another picture' : 'the same picture'));
    const visits = make(), of = async (userData) => { const tap = visits.tap(userData, assert.fail); assert.equal(tap.visit(), null); await tap.ready; return tap; };
    const [first, again, other] = [await of({ name: 'Ann Lee', photoId: id(0) }), await of({ name: 'Ann Lee', photoId: id(1) }), await of({ photoId: id(2) })];
    assert.deepEqual([first.visit(), again.visit(), other.visit()], [`${RUN}-1`, `${RUN}-1`, `${RUN}-2`]);
    // saved before the photo was read: the next one is new all the same
    const quick = visits.tap({ photoId: id(2) }, assert.fail); quick.saved(); await quick.ready;
    assert.equal(quick.visit(), `${RUN}-2`);
    assert.equal((await of({ photoId: id(2) })).visit(), `${RUN}-3`);
    for (const userData of [null, undefined, {}, { name: 'Ann Lee' }, { email: 'ann@example.com' }, { name: ' ', email: 'ann@example.com' }, { name: ['Ann'], email: { a: 1 } }]) assert.deepEqual([visits.tap(userData, assert.fail).visit(), visits.tap(userData, assert.fail).ready], [null, null], JSON.stringify(userData));
    // two without a name have nothing in common by that
    assert.deepEqual([(await of({ email: 'x@example.com', photoId: id(0) })).visit(), (await of({ email: 'y@example.com', photoId: id(2) })).visit()], [`${RUN}-1`, `${RUN}-3`]);
    const empty = make(), two = [empty.tap({ email: 'x@example.com', photoId: id(0) }), empty.tap({ email: 'y@example.com', photoId: id(2) })];
    await two[0].ready; await two[1].ready;
    assert.ok(two.every((tap) => /-\d$/.test(tap.visit())), two.map((tap) => tap.visit()).join());
    // a photo that is not there, and a name that leads out of the folder
    const faults = [];
    fs.writeFileSync(path.join(home, 'outside.png'), 'x');
    for (const photoId of ['not-there.png', '../outside.png', {}]) { const tap = visits.tap({ photoId }, (error) => faults.push(error.code || error.message)); await tap.ready; assert.equal(tap.visit(), null); }
    assert.equal(faults[0], 'ENOENT');
});

test('a photo that cannot be read in time costs the number and not the row', async (t) => {
    const hangs = t.mock.method(fs, 'createReadStream', () => new Readable({ read() {} })), awake = setTimeout(() => {}, 5000);
    const stuck = createVisits({ readMs: 20 }).tap({ photoId: 'a.png' }, assert.fail);
    await stuck.ready; clearTimeout(awake);
    assert.deepEqual([stuck.visit(), hangs.mock.callCount()], [null, 1]);
});

test('what is kept to know a visitor again ends after a day, holds 500 at most, and is no name, email or lasting mark', (t) => {
    assert.deepEqual([KEPT_MS, MAX_OPEN], [24 * 60 * 60 * 1000, 500]);
    // a saved one leaves nothing behind that waits for the end of the day
    const cleared = t.mock.method(globalThis, 'clearTimeout'), once = make().tap(ann); once.saved();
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
    assert.ok(`${Date.now().toString(36)}-99999999?`.length <= 20, 'the column holds 20 characters');
});

const steps = (trace, ...names) => { for (const [step, detail] of names) trace.mark(step, detail); };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
function recorder(visits, more = {}) {
    const rows = [], lates = [];
    const tracer = createTracer({ addTrace: async (row) => { rows.push(row); }, savedLate: async (row) => { lates.push(row); }, setEmail: async () => {}, ...more }, { tracingOn: () => true, visits });
    const send = (userData, id, status = id ? 200 : 500) => { const trace = tracer.newTrace('main', 'mobile', userData); steps(trace, ['line_left'], ['gate_passed'], ...(id ? [['committed', { feedbackId: id }]] : []), ['released'], ['replied']); trace.finish(status, false); return trace; };
    return { rows, lates, tracer, send };
}

test('the rows of a visitor whose save failed three times carry one number, and the one after the save another', async () => {
    const { rows, send } = recorder(make());
    send(ann); send(ben); send(ann); send(ann, 7); send(ann, null, 429); send(null);
    await settle();
    assert.deepEqual(rows.map((row) => [row.visit, row.outcome]), [[`${RUN}-1`, 'error'], [`${RUN}-2`, 'error'], [`${RUN}-1`, 'error'], [`${RUN}-1`, 'saved'], [`${RUN}-3`, 'daily_limit'], [null, 'error']]);
});

test('a save that ends late, or whose commit is only found later, ends its number as well', async () => {
    const visits = make(), { rows, lates, tracer } = recorder(visits);
    const gone = tracer.newTrace('main', 'mobile', ann);
    steps(gone, ['line_left'], ['gate_passed']); gone.finish(null, true); await settle();
    gone.mark('committed', { feedbackId: 9 }); await settle();
    assert.deepEqual([rows.map((row) => [row.visit, row.outcome]), lates.map((row) => [row.visit, row.outcome])], [[[`${RUN}-1`, 'client_gone']], [[`${RUN}-1`, 'saved_late']]]);
    let ended; const unknown = tracer.newTrace('main', 'mobile', ann);
    steps(unknown, ['line_left'], ['gate_passed'], ['commit_unknown', { feedbackId: 10, waitedMs: 5, end: new Promise((resolve) => { ended = resolve; }) }], ['released'], ['replied']);
    unknown.finish(500, false);
    assert.equal(visits.tap(ann).visit(), `${RUN}-2`, 'not known yet: it is the same sign off');
    ended('saved'); await settle();
    assert.equal(visits.tap(ann).visit(), `${RUN}-3`);
    assert.equal(rows[1].visit, `${RUN}-2`);
});

test('no journey waits for a number or is lost without one', async () => {
    let read; const slow = { visit: () => 'x-1', ready: new Promise((resolve) => { read = resolve; }), saved() {} };
    const waiting = recorder({ tap: () => slow });
    waiting.send({ photoId: 'a.png' }, 7); await settle();
    assert.equal(waiting.rows.length, 0, 'the row waits for the photo, and the answer is out');
    read(); await settle();
    assert.equal(waiting.rows[0].visit, 'x-1');
    const real = createVisits(), broken = recorder({ tap: (userData, report) => real.tap({ get email() { throw new Error('a fault while the number is made'); } }, report) });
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

test('a deleted sign off takes its number off all its tries, and a database without the column deletes as before', async () => {
    const said = [], tx = { all: async (sql, params) => { said.push([sql, params]); return [{ visit: 'a-1' }, { visit: 'a-2?' }]; }, run: async (sql, params) => { said.push([sql, params]); } };
    await forgetVisits(tx, [7, 8]);
    assert.match(said[0][0], /feedback_id IN \(\?\)/); assert.deepEqual(said[0][1], [[7, 8]]);
    assert.match(said[1][0], /^UPDATE submission_traces SET visit = NULL WHERE visit IN \(\?\)$/); assert.deepEqual(said[1][1], [['a-1', 'a-2?']]);
    said.length = 0; await forgetVisits({ ...tx, all: async () => [] }, [7]); assert.equal(said.length, 0);
    const fails = (code) => forgetVisits({ all: async () => { throw Object.assign(new Error(code), { code }); } }, [7]);
    await fails('ER_BAD_FIELD_ERROR'); await fails('ER_NO_SUCH_TABLE'); await assert.rejects(fails('ER_LOCK_DEADLOCK'));
});

test('no list, sheet or playback asks for the number', () => {
    for (const [name, sql] of Object.entries(twinFeed)) if (/_SQL$/.test(name)) assert.doesNotMatch(sql, /\bvisit\b|SELECT \*/, name);
    // a page only gets what a server file reads, and only the recorder knows the number
    const root = path.join(__dirname, '..', '..', 'backend', 'features'), code = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const readers = fs.readdirSync(root, { recursive: true }).filter((name) => /\.js$/.test(name) && /submission_traces/.test(code(name)));
    assert.ok(readers.length > 8, readers.join());
    assert.deepEqual(readers.filter((name) => /\bvisit\b/.test(code(name))).map((name) => path.basename(name)).sort(), ['traceStore.js', 'visitors.js']);
    // the reader of the incident file, which sends counts (visitorsOfIncident.test.js)
    const asks = fs.readdirSync(root, { recursive: true }).filter((name) => /\.js$/.test(name) && /addVisits/.test(code(name)));
    assert.deepEqual(asks.map((name) => path.basename(name)).sort(), ['impact.js', 'visitors.js']);
});
// <Jun Kai end>
