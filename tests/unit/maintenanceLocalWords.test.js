// Owner: Role 3, Jun Kai.
// Unit tests for the "Database not reachable" panel of the Maintenance page (frontend/admin/js/maintenanceLocal.js), for
// the part of maintenance.js that asks its route, and for the places of the page that must not say "none" about a list
// that could not be read. The page scripts run here as they are, with stand-ins for the page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const read = (name) => fs.readFileSync(path.join(ADMIN, 'js', name), 'utf8');
const ml = vm.runInThisContext(`${read('maintenanceLocal.js')}\nmaintenanceLocal;`, { filename: 'maintenanceLocal.js' });
// the page's own escape helper, cut out of its file (analysis.js) so the tests use the real one
const escapeHtml = vm.runInThisContext(`(${/function escapeHtml\(text\) \{[\s\S]*?\n\}/.exec(read('analysis.js'))[0]})`);

const AT = '2026-12-05T06:00:00.000Z';
const before = (ms) => new Date(Date.parse(AT) - ms).toISOString();
const MIN = 60000;
const server = (more) => Object.assign({ key: 'admin', name: 'Admin server', state: 'read', at: before(20000), ageMs: 20000, late: false, spanMs: 30000,
    cpu: 12.4, memoryMb: 180.2, loopP99Ms: 20, loopMaxMs: 45, poolWaits: 0 }, more);
const NAMES = ['Incidents: the list, their history and their files', 'Sign offs and the recent feedback'];
// an answer of GET /api/admin/maintenance/local while the database refuses the connection
function down({ database, live, preserved = null, servers } = {}) {
    return {
        at: AT,
        live: Object.assign({
            everyMs: 30000, windowMs: 30 * MIN,
            servers: servers || [server(), server({ key: 'kiosk', name: 'Kiosk server', cpu: 3, memoryMb: 90, loopMaxMs: 12, poolWaits: 3 })],
            path: { state: 'down', note: null, checking: false, checkedAt: before(2 * MIN),
                steps: [{ key: 'start', label: 'Start screen', state: 'ok' }, { key: 'db', label: 'Database', state: 'down' }, { key: 'questions', label: 'Questions', state: 'skipped' }] },
            kiosk: { answers: true, open: true, checkedAt: before(4 * MIN), stale: false }
        }, live),
        database: Object.assign({ answers: false, reason: 'ECONNREFUSED', ms: 4, checkedAt: before(1000), waitMs: 1500, lastAnsweredAt: before(5 * MIN), lastAnsweredFrom: 'path' }, database),
        unavailable: NAMES.map((name, i) => ({ key: 'k' + i, name })),
        preserved
    };
}
const up = () => down({ database: { answers: true, reason: null } });
const part = (local, key, opts) => ml.view(local, opts).parts.find((p) => p.key === key);
const nowLines = (local, opts) => part(local, 'now', opts).lines;

test('the panel shows only while the route says that the database is not answering', () => {
    for (const local of [null, undefined, 'down', [], {}, { database: null }, { database: {} }, { database: { answers: null } }, { database: { answers: 0 } }, up()]) {
        assert.equal(ml.shows(local), false);
        assert.equal(ml.view(local), null);
        assert.equal(ml.html(ml.view(local), escapeHtml), '');
    }
    assert.equal(ml.shows(down()), true);
    assert.equal(ml.view(down()).title, 'Database not reachable');
    assert.equal(ml.TITLE, 'Database not reachable');
});

test('the route is asked only while a sign of a database fault is on the page', () => {
    const fine = () => ({ week: { runs: 3 }, line: [], disk: {}, outlook: {}, lastRun: { steps: [{ key: 'db', state: 'ok' }, { key: 'questions', state: 'ok' }] } });
    for (const calm of [undefined, null, {}, { overview: fine() }, { local: up(), overview: fine() }, { overview: null }, { overviewWaitMs: 4000 }, { overviewWaitMs: 0 },
        { incidentsError: null }, { incidentsError: '' }]) assert.equal(ml.hint(calm), false, JSON.stringify(calm));
    assert.equal(ml.hint({ local: down(), overview: fine() }), true, 'the last answer says the database is not answering');
    assert.equal(ml.hint({ incidentsError: 'Could not list the incidents', overview: fine() }), true, 'the list of incidents could not be read');
    assert.equal(ml.hint({ overviewFailed: true }), true, 'the overview request failed');
    assert.equal(ml.hint({ overviewWaitMs: 4001, overview: fine() }), true, 'the overview request has been waiting');
    assert.equal(ml.SLOW_OVERVIEW_MS, 4000);
    // the overview sends null for the parts it reads from the database when those reads failed
    assert.equal(ml.hint({ overview: Object.assign(fine(), { week: null, line: null }) }), true);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { week: null }) }), false);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { line: null }) }), false);
    // the last path check saw the database fail
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: { steps: [{ key: 'db', state: 'down' }] } }) }), true);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: { steps: [{ key: 'db', state: 'warn' }, { key: 'questions', state: 'down' }, null] } }) }), false);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: null }) }), false);
    // a last run with no list of steps is no sign
    for (const lastRun of [{}, { steps: 'db' }, { steps: null }]) assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun }) }), false, JSON.stringify(lastRun));
});

test('how often the route is asked: every 9 s while the database is not answering or was not asked yet, every 30 s once it answers', () => {
    assert.deepEqual([ml.ASK_EVERY_MS, ml.ASK_CALM_MS], [9000, 30000]);
    for (const local of [null, down(), { database: { answers: null } }, {}, { database: null }, { database: 'up' }]) {
        assert.equal(ml.due(local, 8999), false);
        assert.equal(ml.due(local, 9000), true);
    }
    assert.equal(ml.due(up(), 9000), false);
    assert.equal(ml.due(up(), 29999), false);
    assert.equal(ml.due(up(), 30000), true);
    // a time that cannot be worked out never blocks the question
    assert.equal(ml.due(down(), NaN), true);
});

test('the panel ends only on an answer that says the database answers again', () => {
    assert.equal(ml.cameBack(down(), up()), true);
    for (const [was, is] of [[null, up()], [up(), up()], [down(), down()], [down(), null], [down(), {}], [down(), { database: { answers: null } }], [down(), { database: { answers: 'true' } }]]) {
        assert.equal(ml.cameBack(was, is), false);
    }
});

test('the band never says all working while the database is not answering, and an open fault keeps its own sentence', () => {
    const ok = { s: 'ok', base: 'ok', pill: 'All working', icon: 'check', text: 'Everything a visitor needs is working.', sub: 'Checked 2 min ago.' };
    const said = { text: 'Everything a visitor needs is working again.', sub: 'Fixed by itself.', pill: '' };
    assert.deepEqual(ml.band(ok, said, down()), { s: 'warn', icon: 'alert', pill: 'Needs a look', dot: 'Database not answering', text: 'The database is not answering.', lead: 'The last visitor path check passed.' });
    // a check that is running keeps the state of the run before it
    assert.equal(ml.band({ s: 'checking', base: 'ok' }, said, down()).lead, 'The last visitor path check passed.');
    // the amber pill of an open incident of another kind stays
    assert.equal(ml.band(ok, { text: ok.text, sub: '', pill: 'Fault open' }, down()).pill, 'Fault open');
    // any other state keeps its own headline as the small line
    const closed = ml.band({ s: 'meant', base: 'meant' }, { text: 'The kiosk is closed now.', sub: '' }, down());
    assert.deepEqual([closed.text, closed.lead], ['The database is not answering.', 'The kiosk is closed now.']);
    assert.equal(ml.band({ s: 'off' }, {}, down()).lead, '');
    for (const v of [{ s: 'fault', base: 'fault' }, { s: 'checking', base: 'fault' }, { s: 'fault' }, { s: 'fixing', base: 'fixing' }, { s: 'fault', base: 'fixing' }]) assert.equal(ml.band(v, said, down()), null);
    for (const local of [null, up(), {}]) assert.equal(ml.band(ok, said, local), null);
    assert.equal(ml.band(null, said, down()), null);
    assert.equal(ml.band(ok, null, down()), null);
});

test('the Database box of the map is not left green while the database is not answering', () => {
    const box = (s, line) => ({ database: { s, line, title: 'old' }, admin: { s: 'ok', line: 'Answering', title: '' } });
    for (const s of ['ok', 'idle']) {
        const nodes = box(s, 'Saving works');
        ml.tone(nodes, down());
        assert.deepEqual(nodes.database, { s: 'warn', line: 'Not answering', title: 'The database did not answer the last time the admin server asked it' });
        assert.deepEqual(nodes.admin, { s: 'ok', line: 'Answering', title: '' });
    }
    // a box that already shows a fault or an open incident keeps its own words
    for (const s of ['fail', 'warn']) {
        const nodes = box(s, 'Fault open');
        ml.tone(nodes, down());
        assert.deepEqual(nodes.database, { s, line: 'Fault open', title: 'old' });
    }
    for (const local of [null, up(), {}]) {
        const nodes = box('ok', 'Saving works');
        ml.tone(nodes, local);
        assert.deepEqual(nodes.database, { s: 'ok', line: 'Saving works', title: 'old' });
    }
    for (const nodes of [null, {}, { database: null }]) assert.doesNotThrow(() => ml.tone(nodes, down()));
});

test('why the database is not answering is said in fixed words, with a plain error code and never an error text', () => {
    const lead = (database) => ml.view(down({ database })).lead;
    assert.deepEqual(lead({}), ['The database refused the connection. Checked just now.', 'It was last seen answering 5 min ago, by the visitor path check.']);
    assert.equal(lead({ reason: 'no-answer-in-time' })[0], 'The database did not answer within 1.5 seconds. Checked just now.');
    assert.equal(lead({ reason: 'no-answer-in-time', waitMs: 1000 })[0], 'The database did not answer within 1 second. Checked just now.');
    for (const waitMs of [null, 0, -5, '1500']) assert.equal(lead({ reason: 'no-answer-in-time', waitMs })[0], 'The database did not answer within the short wait. Checked just now.');
    assert.equal(lead({ reason: 'ETIMEDOUT' })[0], 'The connection to the database timed out. Checked just now.');
    assert.equal(lead({ reason: 'ER_ACCESS_DENIED_ERROR' })[0], 'The database answered with an error (ER_ACCESS_DENIED_ERROR). Checked just now.');
    assert.equal(lead({ reason: 'PROTOCOL_CONNECTION_LOST' })[0], 'The connection to the database failed (PROTOCOL_CONNECTION_LOST). Checked just now.');
    for (const reason of ['error', null, undefined, 7, 'connect ECONNREFUSED 127.0.0.1:3306', 'ER_<b>', 'Access denied for user \'x\'@\'localhost\'', 'E'.repeat(41)]) {
        assert.equal(lead({ reason })[0], 'The connection to the database failed. Checked just now.');
    }
    assert.equal(lead({ checkedAt: null })[0], 'The database refused the connection.');
    assert.equal(lead({ lastAnsweredFrom: 'health' })[1], 'It was last seen answering 5 min ago, by a System Health check.');
    assert.equal(lead({ lastAnsweredFrom: 'ping' })[1], 'It was last seen answering 5 min ago, by this page\'s own check.');
    assert.equal(lead({ lastAnsweredFrom: '<b>' })[1], 'It was last seen answering 5 min ago.');
    for (const lastAnsweredAt of [null, '', 'soon', 5]) assert.equal(lead({ lastAnsweredAt })[1], 'It has not been seen answering since the admin server started.');
});

test('the panel has three separate parts with plain names, and says what cannot be changed now', () => {
    const panel = ml.view(down());
    assert.deepEqual(panel.parts.map((p) => [p.key, p.head]), [['now', 'What the servers show now'], ['saved', 'Saved evidence'], ['unread', 'Cannot be read until the database is back']]);
    assert.deepEqual(part(down(), 'now').lines, [
        'Admin server: reading from 20 s ago: CPU 12% of one core, memory 180 MB, longest pause 45 ms, no request waited for a database connection.',
        'Kiosk server: reading from 20 s ago: CPU 3% of one core, memory 90 MB, longest pause 12 ms, 3 requests waited for a database connection.',
        'Visitor path check: last ran 2 min ago. Start screen: passed. Database: failed. Questions: not checked.',
        'Kiosk server check: it answered 4 min ago.'
    ]);
    assert.deepEqual(part(down(), 'unread').list, NAMES);
    assert.equal(panel.old, '');
    assert.deepEqual(panel.changes, [
        'Changes that are saved in the database cannot be made now: acknowledging, resolving or marking an incident, asking the advisor, approving a fix and raising a test incident fail with an error, or wait without an answer while the database hangs.',
        'Check now still runs, but its result is not saved to the 7 day record.',
        'Detection settings, and Undo or Keep of an Operating Hours change (System Admin only), are kept in files, so they still save, but without their line in the audit log.',
        'Starting the kiosk server on the Operating Hours page (System Admin only) does not need the database.',
        'Restarting the app signs every admin out, and signing in again needs the database.'
    ]);
    // a list of names that did not come still says that something cannot be read
    for (const unavailable of [undefined, null, [], [null, { name: '' }, { key: 'x' }]]) {
        assert.deepEqual(part(Object.assign(down(), { unavailable }), 'unread').list, ['What is saved in the database cannot be read.']);
    }
});

test('a figure that was not measured is said and never shown as 0', () => {
    const line = nowLines(down({ servers: [server({ cpu: null, memoryMb: undefined, loopMaxMs: '45', poolWaits: null })] }))[0];
    assert.equal(line, 'Admin server: reading from 20 s ago: CPU not measured, memory not measured, longest pause not measured, waits for a database connection not measured.');
    assert.doesNotMatch(line, /\b0\b/);
    for (const poolWaits of [-1, 1.5, NaN, '3']) assert.match(nowLines(down({ servers: [server({ poolWaits })] }))[0], /waits for a database connection not measured\.$/);
    assert.match(nowLines(down({ servers: [server({ poolWaits: 1 })] }))[0], /, 1 request waited for a database connection\.$/);
    assert.match(nowLines(down({ servers: [server({ cpu: 0, memoryMb: 0, loopMaxMs: 0 })] }))[0], /CPU 0% of one core, memory 0 MB, longest pause 0 ms,/);
});

test('no reading, a reading that could not be read and a late reading never read as a server that is fine', () => {
    const first = (change, live) => nowLines(down({ servers: [server(change)], live }))[0];
    assert.equal(first({ state: 'none', cpu: 12 }), 'Admin server: no reading in the past 30 min.');
    assert.equal(first({ state: 'none' }, { windowMs: null }), 'Admin server: no reading in the past 30 min.');
    for (const state of ['unreadable', 'weird', undefined]) assert.equal(first({ state, cpu: 12 }), 'Admin server: its readings could not be read.');
    assert.equal(first({ late: true, ageMs: 5 * MIN }),
        'Admin server: no reading for 5 min (one is due every 30 s), so this may not be how it is now. The last one: CPU 12% of one core, memory 180 MB, longest pause 45 ms, no request waited for a database connection.');
    assert.match(first({ late: true, ageMs: null }), /^Admin server: no reading for a time that is not known \(one is due every 30 s\)/);
    assert.match(first({ ageMs: null }), /^Admin server: reading from at a time that is not known: /);
    assert.match(first({ name: '' }), /^A server: reading from 20 s ago/);
    for (const servers of [[], [null, 'x']]) assert.equal(nowLines(down({ servers }))[0], 'The server readings could not be read.');
    const bare = Object.assign(down(), { live: null });
    assert.deepEqual(part(bare, 'now').lines, ['The server readings could not be read.', 'Visitor path check: could not be read.', 'Kiosk server check: could not be read.']);
});

test('the path check line and the kiosk server check line say how old they are, and an old kiosk check does not repeat its result', () => {
    const lines = (live) => nowLines(down({ live })).slice(-2);
    const steps = [{ key: 'start', label: 'Start screen', state: 'ok' }, { key: 'save', state: 'warn' }, { state: 'new' }, null];
    assert.equal(lines({ path: { checkedAt: before(2 * MIN), checking: true, steps } })[0],
        'Visitor path check: last ran 2 min ago. Start screen: passed. save: needs a look. A step: not known. A check is running now.');
    assert.equal(lines({ path: { checkedAt: before(2 * MIN), steps: null } })[0], 'Visitor path check: last ran 2 min ago.');
    assert.equal(lines({ path: { checkedAt: null, steps } })[0], 'Visitor path check: it has not run since the admin server started.');
    assert.equal(lines({ path: { checkedAt: null, checking: true } })[0], 'Visitor path check: it has not run since the admin server started. A check is running now.');
    assert.equal(lines({ path: null })[0], 'Visitor path check: could not be read.');
    assert.equal(lines({ kiosk: { answers: false, open: true, checkedAt: before(4 * MIN), stale: false } })[1], 'Kiosk server check: it did not answer 4 min ago.');
    const old = lines({ kiosk: { answers: null, open: true, checkedAt: before(50 * MIN), stale: true } })[1];
    assert.equal(old, 'Kiosk server check: the last one ran 50 min ago, which is too old to show how the kiosk server is now.');
    assert.doesNotMatch(old, /answer/);
    assert.equal(lines({ kiosk: { answers: null, checkedAt: null, stale: true } })[1], 'Kiosk server check: the last one has no time that can be read, which is too old to show how the kiosk server is now.');
    assert.equal(lines({ kiosk: { answers: null, checkedAt: null, stale: false } })[1], 'Kiosk server check: no result to show.');
    assert.equal(lines({ kiosk: null })[1], 'Kiosk server check: could not be read.');
    // a result with no time that can be read is not given an age
    for (const checkedAt of [null, undefined, 'x']) {
        assert.equal(lines({ kiosk: { answers: true, open: true, checkedAt, stale: false } })[1], 'Kiosk server check: it answered at a time that is not known.');
    }
});

test('every age is counted from the server clock plus the time since the answer reached the page', () => {
    const later = ml.view(down(), { passedMs: MIN });
    assert.equal(later.lead[0], 'The database refused the connection. Checked 1 min ago.');
    assert.equal(later.lead[1], 'It was last seen answering 6 min ago, by the visitor path check.');
    assert.match(later.parts[0].lines[0], /^Admin server: reading from 1 min ago: /);
    assert.match(later.parts[0].lines[2], /^Visitor path check: last ran 3 min ago\./);
    assert.equal(later.parts[0].lines[3], 'Kiosk server check: it answered 5 min ago.');
    // an answer that the page could not replace says so once it is older than 30 s
    assert.equal(ml.OLD_AFTER_MS, 30000);
    assert.equal(ml.view(down(), { passedMs: 30000 }).old, '');
    assert.equal(ml.view(down(), { passedMs: 30001 }).old, 'This panel could not be updated for 30 s. The page keeps trying.');
    assert.equal(ml.view(down(), { passedMs: 125000 }).old, 'This panel could not be updated for 2 min. The page keeps trying.');
    for (const passedMs of [undefined, null, -5000, NaN, '60000']) assert.equal(ml.view(down(), { passedMs }).lead[0], 'The database refused the connection. Checked just now.');
    // a time after the server's own clock, or a clock that cannot be read, is not turned into an age
    const ahead = new Date(Date.parse(AT) + MIN).toISOString();
    assert.equal(ml.view(down({ database: { checkedAt: ahead } })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
    assert.equal(ml.view(down({ database: { checkedAt: ahead } }), { passedMs: 3 * MIN }).lead[0], 'The database refused the connection. Checked at a time that is not known.',
        'the time the answer has been on the page does not turn it into an age either');
    assert.equal(ml.view(Object.assign(down(), { at: 'now' })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
    // a time before 1970 is a number below 0, and with no readable clock it is still not turned into an age
    assert.equal(ml.view(Object.assign(down({ database: { checkedAt: '1960-01-01T00:00:00.000Z' } }), { at: 'now' })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
});

test('a length of time is rounded down and an unknown one stays unknown', () => {
    const table = [[0, 'under 10 s'], [9999, 'under 10 s'], [10000, '10 s'], [59999, '50 s'], [60000, '1 min'], [3599999, '59 min'], [3600000, '1 h'], [172799999, '47 h'], [172800000, '2 days']];
    for (const [ms, words] of table) assert.equal(ml.span(ms), words);
    for (const ms of [-1, null, undefined, NaN, Infinity, '5000']) assert.equal(ml.span(ms), null);
});

// ---- saved evidence ----

const copy = (more) => Object.assign({ incidentId: 41, detector: 'services', kind: 'down', subject: 'kiosk', openedAt: before(20 * MIN), episodeStart: before(25 * MIN),
    state: 'final', capturedAt: before(15 * MIN), finalisedAt: before(10 * MIN), rulesVersion: 4, readingsAvailable: true, linesLeftOut: 0, complete: true,
    causes: [{ key: 'database', verdict: 'seen' }, { key: 'disk', verdict: 'not seen' }] }, more);
const folder = (more) => Object.assign({ readable: true, total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: 4 }, more);
const savedPart = (preserved, opts) => part(down({ preserved }), 'saved', opts);
const NOT_NOTHING = 'This does not mean that nothing was saved.';
const NOT_KNOWN = 'It is not known whether older copies were removed to stay within the storage limits.';
const EMPTY_FOLDER = 'An empty folder does not show that no fault happened.';

test('the one reader of the saved evidence tells an empty slot, a folder that could not be read and a list apart', () => {
    for (const none of [null, undefined]) assert.deepEqual(ml.saved(none), { state: 'slot' });
    // rulesNow is set even when the folder could not be read, and every other key is null then
    const unread = { readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: 4 };
    for (const bad of [unread, { readable: false }, {}, { readable: 'true', total: 0, shown: [] }, { readable: 1, total: 0, shown: [] }, { total: 0, shown: [] }, 'none', [], 0, false]) {
        assert.deepEqual(ml.saved(bad), { state: 'unreadable' });
    }
    for (const odd of [{ total: null }, { total: -1 }, { total: 1.5 }, { total: '0' }, { shown: null }, { shown: {} }, { total: undefined }]) assert.deepEqual(ml.saved(folder(odd)), { state: 'unknown' });
    // a folder that does not exist yet: readable, with nothing in it
    assert.deepEqual(ml.saved(folder()), { state: 'empty', total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: '4' });
    // 0 in total is empty only when nothing else says that copies are there
    for (const some of [{ unreadable: 2 }, { more: 3 }, { shown: [copy()] }]) assert.equal(ml.saved(folder(some)).state, 'list');
    assert.equal(ml.saved(folder({ unreadable: null, more: undefined })).state, 'empty');
    const full = ml.saved(folder({ total: 12, shown: [copy(), 'x', null], more: 7, unreadable: 3, evicted: { removed: 2, complete: false } }));
    assert.deepEqual([full.state, full.total, full.more, full.unreadable, full.rulesNow, full.shown.length], ['list', 12, 7, 3, '4', 1]);
    assert.deepEqual(full.evicted, { removed: 2, complete: false });
    // an entry that is itself a list is not a copy
    assert.equal(ml.saved(folder({ total: 2, shown: [[], copy()] })).shown.length, 1);
    assert.deepEqual(full.shown[0], { id: '41', detector: 'services', kind: 'down', subject: 'kiosk', openedAt: Date.parse(before(20 * MIN)), episodeStart: Date.parse(before(25 * MIN)), state: 'final',
        capturedAt: Date.parse(before(15 * MIN)), finalisedAt: Date.parse(before(10 * MIN)), rulesVersion: '4', readings: true, leftOut: 0, complete: true,
        causes: [{ key: 'database', verdict: 'seen' }, { key: 'disk', verdict: 'not seen' }] });
});

test('the reader takes the count of removed copies only from the key removed, and a field it cannot read stays unknown', () => {
    assert.equal(ml.saved(folder({ evicted: null })).evicted, null);
    // an older name of the key is not read as a count
    for (const evicted of [{ count: 3, complete: true }, { removed: -1, complete: true }, { removed: '2', complete: true }, { removed: 1.5 }, 3, 'none', []]) assert.equal(ml.saved(folder({ evicted })).evicted, null);
    // the list of removed copies counts as complete only when it says so
    for (const complete of [undefined, null, false, 'true', 1]) assert.deepEqual(ml.saved(folder({ evicted: { removed: 0, complete } })).evicted, { removed: 0, complete: false });
    for (const [field, value] of [['more', -1], ['more', '7'], ['unreadable', 2.5], ['unreadable', null]]) assert.equal(ml.saved(folder({ total: 3, [field]: value }))[field], null);
    assert.equal(ml.saved(folder({ rulesNow: undefined })).rulesNow, '');
    const odd = ml.saved(folder({ total: 1, shown: [copy({ incidentId: null, state: 'draft', readingsAvailable: 'yes', complete: 1, linesLeftOut: -2, causes: 'database', rulesVersion: null, openedAt: 'x', finalisedAt: null })] })).shown[0];
    assert.deepEqual([odd.id, odd.state, odd.readings, odd.complete, odd.leftOut, odd.causes, odd.rulesVersion, odd.openedAt, odd.finalisedAt], ['', 'unknown', null, null, null, null, '', null, null]);
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ causes: [{ key: 'disk' }, { verdict: 'seen' }] })] })).shown[0].causes, [{ key: 'disk', verdict: '' }, { key: '', verdict: 'seen' }]);
    // one entry that is no cause makes the whole list unreadable
    for (const causes of [[{ key: 'disk' }, null, 'x', { verdict: 'seen' }], [null], ['x'], [[]]]) assert.equal(ml.saved(folder({ total: 1, shown: [copy({ causes })] })).shown[0].causes, null, JSON.stringify(causes));
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ causes: [] })] })).shown[0].causes, []);
});

test('saved evidence that cannot be shown or read never reads as nothing saved', () => {
    assert.deepEqual(savedPart(null), { key: 'saved', head: 'Saved evidence', lines: ['No saved evidence can be shown yet.'], items: [], soft: [NOT_NOTHING] });
    assert.deepEqual(savedPart({ readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: 4 }),
        { key: 'saved', head: 'Saved evidence', lines: ['The folder of saved evidence could not be read.'], items: [], soft: [NOT_NOTHING] });
    assert.deepEqual(savedPart(folder({ total: null })), { key: 'saved', head: 'Saved evidence', lines: ['The list of saved evidence could not be shown.'], items: [], soft: [NOT_NOTHING] });
    for (const preserved of [null, { readable: false }, folder({ total: null }), folder({ shown: null })]) {
        assert.doesNotMatch(JSON.stringify(savedPart(preserved)), /No copy is saved|None were removed|holds/);
    }
});

test('an empty folder says that no copy is saved now, and never that nothing was ever saved when copies were removed', () => {
    assert.deepEqual(savedPart(folder()), { key: 'saved', head: 'Saved evidence', lines: ['No copy is saved in the evidence folder now.'], items: [],
        soft: ['None were removed to stay within the storage limits.', EMPTY_FOLDER] });
    assert.deepEqual(savedPart(folder({ evicted: { removed: 3, complete: true } })).soft, ['3 older copies were removed to stay within the storage limits.', EMPTY_FOLDER]);
    assert.deepEqual(savedPart(folder({ evicted: { removed: 1, complete: false } })).soft,
        ['At least 1 older copy was removed to stay within the storage limits. The list of removed copies is not complete.', EMPTY_FOLDER]);
    // a damaged list of removed copies gives 0 with complete false: 0 is not "none" then
    assert.deepEqual(savedPart(folder({ evicted: { removed: 0, complete: false } })).soft,
        ['The list of removed copies is not complete, so older copies may have been removed to stay within the storage limits.', EMPTY_FOLDER]);
    for (const evicted of [null, undefined, { count: 3, complete: true }]) assert.deepEqual(savedPart(folder({ evicted })).soft, [NOT_KNOWN, EMPTY_FOLDER]);
    for (const evicted of [{ removed: 3, complete: true }, { removed: 0, complete: false }, { removed: 0 }, null]) {
        assert.doesNotMatch(savedPart(folder({ evicted })).soft.join(' '), /None were removed/);
    }
    assert.deepEqual(savedPart(folder({ more: null, unreadable: undefined })).soft, ['How many of the newest copies could not be read is not known.', 'How many older copies were left out of this list is not known.',
        'None were removed to stay within the storage limits.', EMPTY_FOLDER]);
});

test('the count line names the copies that could not be read and the older ones that were not read', () => {
    const line = (more) => savedPart(folder(more)).lines;
    assert.deepEqual(line({ total: 12, shown: [copy(), copy({ incidentId: 40 })], more: 7, unreadable: 3 }),
        ['The evidence folder holds 12 saved copies. 2 are shown here. 3 of the newest copies could not be read. 7 older copies were not read for this list.']);
    assert.deepEqual(line({ total: 1, shown: [copy()] }), ['The evidence folder holds 1 saved copy.']);
    assert.deepEqual(line({ total: 4, shown: [copy()], more: 1, unreadable: 1 }), ['The evidence folder holds 4 saved copies. 1 is shown here. 1 of the newest copies could not be read. 1 older copy was not read for this list.']);
    assert.deepEqual(line({ total: 3, shown: [], unreadable: 3 }), ['The evidence folder holds 3 saved copies. None of them can be shown here. 3 of the newest copies could not be read.']);
    // copies are counted but none came with the list, and nothing else says why: that is never an empty folder
    assert.deepEqual(line({ total: 3 }), ['The evidence folder holds 3 saved copies. None of them can be shown here.']);
    assert.equal(ml.saved(folder({ total: 3 })).state, 'list');
    assert.doesNotMatch(JSON.stringify(savedPart(folder({ total: 3 }))), /No copy is saved|None were removed|An empty folder/);
    // a total that does not fit what came with it is not repeated
    assert.deepEqual(line({ total: 0, shown: [copy()] }), ['The number of saved copies could not be worked out.']);
    assert.deepEqual(line({ total: 1, shown: [copy(), copy()] }), ['The number of saved copies could not be worked out.']);
    assert.deepEqual(line({ total: 0, unreadable: 2 }), ['The number of saved copies could not be worked out. 2 of the newest copies could not be read.']);
    // a list with copies says nothing about removed copies when none were removed, and says it when some were
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()] })).soft, []);
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()], evicted: { removed: 2, complete: true } })).soft, ['2 older copies were removed to stay within the storage limits.']);
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()], evicted: null, more: null })).soft, ['How many older copies were left out of this list is not known.', NOT_KNOWN]);
});

test('a saved copy shows what kind of copy it is right in front of its causes, so a partial or incomplete one never reads as a clean result', () => {
    const item = (more, rulesNow = 4, opts) => savedPart(folder({ total: 1, shown: [copy(more)], rulesNow }), opts).items[0];
    assert.deepEqual(item(), { head: 'Incident 41: down, kiosk (found by services)', lines: [
        'Opened on 2026-12-05 05:40 UTC. This episode started on 2026-12-05 05:35 UTC. Saved on 2026-12-05 05:45 UTC, finished on 2026-12-05 05:50 UTC.',
        'Final copy, diagnosis complete, server readings saved with it. Causes: database: seen; disk: not seen. Rules version 4.'
    ] });
    const partial = item({ state: 'partial', complete: false, readingsAvailable: false, finalisedAt: null, linesLeftOut: 12, rulesVersion: 3,
        causes: [{ key: 'database', verdict: 'not seen in the readings kept' }, { key: 'disk', verdict: 'not known' }] });
    assert.equal(partial.lines[0], 'Opened on 2026-12-05 05:40 UTC. This episode started on 2026-12-05 05:35 UTC. Saved on 2026-12-05 05:45 UTC.');
    assert.equal(partial.lines[1], 'Partial copy (not the final one, so parts can be missing), diagnosis incomplete, no server readings saved with it. ' +
        'Causes: database: not seen in the readings kept; disk: not known. A cause that this copy does not show as seen is not ruled out. 12 lines were left out of this copy. ' +
        'Judged by rules version 3, not version 4 that is in use now.');
    // each thing that makes a copy less than whole brings the warning by itself, and so does a field that is missing
    const WARN = / A cause that this copy does not show as seen is not ruled out\./;
    assert.doesNotMatch(item().lines[1], WARN);
    for (const less of [{ state: 'partial' }, { complete: false }, { readingsAvailable: false }, { state: 'draft' }, { state: undefined }, { complete: undefined }, { readingsAvailable: undefined }]) {
        assert.match(item(less).lines[1], WARN, JSON.stringify(less));
    }
    assert.match(item({ state: 'draft' }).lines[1], /^A copy of a kind this page does not know, diagnosis complete, server readings saved with it\./);
    assert.match(item({ complete: undefined, readingsAvailable: 'yes' }).lines[1], /^Final copy, not known whether the diagnosis is complete, not known whether server readings were saved with it\./);
    assert.match(item({ linesLeftOut: 1 }).lines[1], / 1 line was left out of this copy\. Rules version 4\.$/);
    assert.match(item({ linesLeftOut: undefined }).lines[1], / Whether lines were left out of this copy is not known\. Rules version 4\.$/);
    // rules: an older version is named, a missing one is said, and with no version in use nothing is compared
    assert.match(item({ rulesVersion: 3 }).lines[1], / Judged by rules version 3, not version 4 that is in use now\.$/);
    assert.match(item({ rulesVersion: null }).lines[1], / Its rules version is not known\.$/);
    assert.match(item({ rulesVersion: 3 }, null).lines[1], / Rules version 3\.$/);
    assert.match(item({ causes: null }).lines[1], /\. Its causes could not be read\. /);
    assert.match(item({ causes: [] }).lines[1], /\. It names no cause\. /);
    assert.match(item({ causes: [{ key: '', verdict: '' }] }).lines[1], /\. Causes: a cause with no name: no verdict\. /);
    // a list of causes that holds an entry that is no cause is damaged as a whole: it never reads as no cause or as a shorter list
    for (const causes of [[null], ['database'], [[]], [{ key: 'database', verdict: 'seen' }, null]]) {
        const said = item({ causes }).lines[1];
        assert.match(said, /\. Its causes could not be read\. /, JSON.stringify(causes));
        assert.doesNotMatch(said, /It names no cause|Causes:/, JSON.stringify(causes));
    }
    // missing names and times are said, and the episode start is left out when it is the opening time
    assert.equal(item({ incidentId: null, detector: '', kind: '', subject: '' }).head, 'An incident');
    assert.equal(item({ kind: '', detector: '' }).head, 'Incident 41: kiosk');
    assert.equal(item({ openedAt: null, episodeStart: null, capturedAt: 'x', finalisedAt: null }).lines[0], 'Opened at a time that is not known. Saved at a time that is not known.');
    assert.equal(item({ episodeStart: before(20 * MIN), finalisedAt: null }).lines[0], 'Opened on 2026-12-05 05:40 UTC. Saved on 2026-12-05 05:45 UTC.');
    // the page gives its own clock words
    assert.equal(item({ finalisedAt: null, episodeStart: null }, 4, { when: (ms) => 'at T' + (Date.parse(AT) - ms) / MIN }).lines[0], 'Opened at T20. Saved at T15.');
});

// ---- what goes into the page ----

test('every text of the panel goes through the escape helper it is given, and with no helper nothing is written', () => {
    const preserved = folder({ total: 5, shown: [copy(), copy({ state: 'partial', linesLeftOut: 2 })], more: null, unreadable: 1, evicted: { removed: 1, complete: false } });
    for (const local of [down(), down({ preserved }), down({ preserved: folder() }), down({ preserved: { readable: false } })]) {
        const panel = ml.view(local, { passedMs: 2 * MIN });
        const texts = [];
        const html = ml.html(panel, (text) => { texts.push(String(text)); return '{{' + (texts.length - 1) + '}}'; });
        // with the escaped texts taken out, only the fixed tags are left: no text and no value sits outside the helper
        const tags = html.replace(/\{\{\d+\}\}/g, '').match(/<[^>]*>/g);
        assert.equal(html.replace(/\{\{\d+\}\}/g, '').replace(/<[^>]*>/g, ''), '');
        for (const tag of tags) assert.match(tag, /^<\/?(div|h3|h4|p|ul|li|strong|span)( class="[a-z -]+")?>$/, tag);
        // and every line of the panel was handed to it
        const all = [panel.title, ...panel.lead, panel.old, 'Changes', ...panel.changes];
        for (const p of panel.parts) all.push(p.head, ...(p.lines || []), ...(p.list || []), ...(p.soft || []), ...(p.items || []).flatMap((item) => [item.head, ...item.lines]));
        assert.deepEqual(texts.slice().sort(), all.filter(Boolean).sort());
    }
    const panel = ml.view(down());
    for (const none of [undefined, null, 'escapeHtml', {}]) assert.equal(ml.html(panel, none), '');
    assert.equal(ml.html(null, escapeHtml), '');
    // a panel that is up to date writes no empty line in the place of the "could not be updated" line
    const handed = [];
    const written = ml.html(panel, (text) => { handed.push(String(text)); return escapeHtml(text); });
    assert.equal(panel.old, '');
    assert.ok(handed.every(Boolean), 'no empty text is handed over');
    assert.doesNotMatch(written, /<(p|li|span|h3|h4|strong)( class="[a-z -]+")?><\/\1>/);
});

test('a value that holds HTML reaches the page as text', () => {
    const bad = '<script>alert(1)</script>', attr = '"><img src=x onerror=alert(1)>', quote = '\'onmouseover=\'alert(1)';
    const local = down({
        servers: [server({ name: bad }), server({ name: attr, state: 'none' }), server({ name: quote, state: 'unreadable' })],
        live: { path: { checkedAt: before(MIN), steps: [{ key: bad, label: attr, state: 'ok' }, { key: quote, state: bad }] } },
        database: { reason: bad, lastAnsweredFrom: bad },
        preserved: folder({ total: 1, rulesNow: bad, shown: [copy({ incidentId: bad, detector: attr, kind: quote, subject: bad, rulesVersion: attr, causes: [{ key: bad, verdict: attr }, { key: quote, verdict: bad }] })] })
    });
    local.unavailable = [{ key: 'x', name: bad }, { key: 'y', name: attr }];
    const html = ml.html(ml.view(local, { when: () => bad }), escapeHtml);
    assert.doesNotMatch(html, /<(script|img)|onerror=alert\(1\)>|'onmouseover/);
    assert.doesNotMatch(html.replace(/<\/?(div|h3|h4|p|ul|li|strong|span)( class="[a-z -]+")?>/g, ''), /[<>"']/);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(html.includes('&#39;onmouseover=&#39;alert(1)'));
    // the reason is never the text that came: only fixed words or a plain code
    assert.ok(html.includes('<p>The connection to the database failed. Checked just now.</p>'));
});

test('the page loads the panel script before the page script, the panel starts hidden, and the page gives it its escape helper', () => {
    const page = fs.readFileSync(path.join(ADMIN, 'admin.html'), 'utf8');
    const at = (text) => { const i = page.indexOf(text); assert.notEqual(i, -1, text); return i; };
    assert.ok(at('<script src="/admin/js/maintenanceLocal.js"></script>') < at('<script src="/admin/js/maintenance.js"></script>'));
    assert.match(page, /<section class="mt-card mt-local" id="mt-local" aria-label="Database not reachable" tabindex="0" hidden><\/section>/);
    assert.ok(at('id="mt-band"') < at('id="mt-local"'));
    const script = read('maintenance.js');
    assert.ok(script.includes('maintenanceLocal.html(maintenanceLocal.view(mt.local, { passedMs: Date.now() - mt.localAt, when }), escapeHtml)'));
    assert.ok(script.includes('box.hidden = !html;'));
});

// ---- asking the route ----

// mtLocalSync() of maintenance.js, cut out of its file and run with stand-ins for the page around it
const SYNC = /async function mtLocalSync\(\) \{[\s\S]*?\n\}/.exec(read('maintenance.js'))[0];
function pageThatAsks(answers) {
    const page = { t: 1000000, asked: [], loads: [], paints: 0, panelPaints: 0, open: true, user: 'admin', waiting: [] };
    class Clock extends Date { static now() { return page.t; } }
    const ctx = vm.createContext({
        Date: Clock,
        mt: { built: true, local: null, localAt: 0, localAsked: 0, localBusy: false, overview: null, failed: false, overviewSince: 0 },
        // page.gone: the Maintenance page is not in the document at all
        document: { getElementById: (id) => (id === 'maintenance-page' && !page.gone ? { classList: { contains: (name) => name === 'active' && page.open } } : null) },
        sessionStorage: { getItem: (key) => (key === 'loggedUser' ? page.user : null) },
        incidentsError: null,
        incidentsFetch: (url) => { page.asked.push(url); return new Promise((resolve, reject) => { page.waiting.push({ resolve, reject }); }); },
        mtLoad: (source) => { page.loads.push('load ' + source); },
        loadIncidents: (force) => { page.loads.push('incidents ' + force); },
        mtPaint: () => { page.paints += 1; },
        mtLocalPaint: () => { page.panelPaints += 1; }
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(SYNC, ctx, { filename: 'maintenance.js' });
    page.ctx = ctx;
    page.mt = ctx.mt;
    page.sync = () => vm.runInContext('mtLocalSync()', ctx);
    // whether the panel would show for the answer the page holds now
    page.shows = () => vm.runInContext('maintenanceLocal.shows(mt.local)', ctx);
    // the next waiting request gets its answer
    page.answer = async (run, local) => { page.waiting.shift().resolve({ success: true, local }); await run; };
    page.fail = async (run, status) => { page.waiting.shift().reject(Object.assign(new Error('failed'), { status })); await run; };
    return page;
}

test('with no sign of a database fault the page never asks the route', async () => {
    const page = pageThatAsks();
    page.mt.overview = { week: {}, line: [], lastRun: { steps: [{ key: 'db', state: 'ok' }] } };
    await page.sync();
    page.t += 60000;
    await page.sync();
    assert.deepEqual(page.asked, []);
    assert.equal(page.paints, 0);
});

test('with a sign the page asks the one route, one request at a time, and not again before 9 s have passed', async () => {
    const page = pageThatAsks();
    page.ctx.incidentsError = 'Could not list the incidents';
    const first = page.sync();
    assert.deepEqual(page.asked, ['/api/admin/maintenance/local']);
    assert.equal(page.mt.localBusy, true);
    // a second round while the first request is still out sends nothing, however long it takes
    page.t += 20000;
    await page.sync();
    assert.equal(page.asked.length, 1);
    await page.answer(first, down());
    assert.equal(page.mt.localBusy, false);
    assert.equal(page.shows(), true);
    assert.equal(page.mt.localAt, page.t);
    assert.equal(page.paints, 1);
    assert.deepEqual(page.loads, []);
    // the time is counted from the moment of asking
    page.t = 1000000 + 8999;
    await page.sync();
    assert.equal(page.asked.length, 1);
    page.t = 1000000 + 9000;
    const second = page.sync();
    assert.equal(page.asked.length, 2);
    await page.answer(second, down());
    assert.deepEqual(page.loads, []);
});

test('the page does not ask while another page is open, while signed out or before the Maintenance page is built', async () => {
    for (const change of [(p) => { p.open = false; }, (p) => { p.user = null; }, (p) => { p.mt.built = false; }, (p) => { p.mt.localBusy = true; }, (p) => { p.gone = true; }]) {
        const page = pageThatAsks();
        page.ctx.incidentsError = 'Could not list the incidents';
        change(page);
        await page.sync();
        assert.deepEqual(page.asked, []);
    }
});

test('once the database answers again the panel ends, the overview and the incidents are asked once, and the route is asked less often', async () => {
    const page = pageThatAsks();
    page.ctx.incidentsError = 'Could not list the incidents';
    await page.answer(page.sync(), down());
    page.t += 9000;
    await page.answer(page.sync(), up());
    assert.equal(page.shows(), false);
    assert.deepEqual(page.loads, ['load overview', 'incidents true']);
    assert.equal(page.paints, 2);
    // the sign is still on the page: the next question waits 30 s, and a second good answer reloads nothing
    page.t += 29999;
    await page.sync();
    assert.equal(page.asked.length, 2);
    page.t += 1;
    await page.answer(page.sync(), up());
    assert.equal(page.asked.length, 3);
    assert.deepEqual(page.loads, ['load overview', 'incidents true']);
    // the sign is gone: no more questions
    page.ctx.incidentsError = null;
    page.t += 600000;
    await page.sync();
    assert.equal(page.asked.length, 3);
});

test('an answer that says the database answers, with no panel before it, reloads nothing', async () => {
    const page = pageThatAsks();
    page.mt.failed = true;
    await page.answer(page.sync(), up());
    assert.deepEqual(page.loads, []);
    assert.equal(page.shows(), false);
});

test('a request to the route that fails keeps the last answer, and the page waits 9 s before it asks again', async () => {
    const page = pageThatAsks();
    page.ctx.incidentsError = 'Could not list the incidents';
    await page.answer(page.sync(), down());
    const answer = page.mt.local, cameAt = page.mt.localAt;
    page.t += 9000;
    await page.fail(page.sync(), 500);
    assert.equal(page.mt.local, answer);
    assert.equal(page.mt.localAt, cameAt, 'the age of the kept answer goes on counting from when it came');
    assert.equal(page.mt.localBusy, false);
    assert.deepEqual(page.loads, []);
    page.t += 8999;
    await page.sync();
    assert.equal(page.asked.length, 2);
    page.t += 1;
    page.sync();
    assert.equal(page.asked.length, 3);
});

test('an answer that says signed out clears the panel and leaves the page to the sign in screen', async () => {
    const page = pageThatAsks();
    page.ctx.incidentsError = 'Could not list the incidents';
    await page.answer(page.sync(), down());
    const paints = page.paints;
    page.t += 9000;
    await page.fail(page.sync(), 401);
    assert.equal(page.mt.local, null);
    assert.equal(page.mt.localBusy, false);
    assert.equal(page.paints, paints, 'the whole page is not painted again for an admin who is signed out');
    assert.equal(page.panelPaints, 1);
    assert.deepEqual(page.loads, []);
});

// ---- "none" about a list that could not be read ----

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${read('maintenanceVerdict.js')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });
const NOW = Date.parse('2026-12-05T06:00:00Z');
const okSteps = () => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 20, summary: '', detail: key === 'start' ? { open: true, opensAt: null } : undefined }));
const overview = (more) => Object.assign({ state: 'ok', note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: new Date(NOW + 3 * MIN).toISOString(),
    lastRun: { at: new Date(NOW - 2 * MIN).toISOString(), trigger: 'timer', state: 'ok', steps: okSteps() } }, more);
const kioskSilent = { kioskServer: { answers: false, open: true, checkedAt: new Date(NOW - 4 * MIN).toISOString(), stale: false } };

// the incident part of the page (maintenanceIncidents.js) with stand-ins for the page parts it writes to
function incidentsPage(panel = true) {
    const el = () => ({ innerHTML: '', textContent: '', hidden: false, dataset: {}, classList: { remove() {}, add() {}, toggle() {} }, contains: () => false, querySelector: () => null, querySelectorAll: () => [] });
    const parts = { 'mt-feed-list': el(), 'mt-f-tag': el(), 'mt-f-title': el(), 'mt-f-sub': el(), 'mt-f-body': el(), 'mt-f-foot': el() };
    const page = { parts, on: false };
    const ctx = vm.createContext({
        document: { activeElement: null, getElementById: (id) => (page.on ? parts[id] || null : null) },
        maintenanceDependencies: globalThis.maintenanceDependencies, incidentText: String, escapeHtml,
        incidentsList: [], incidentsError: null, incidentsLoadedAt: 0, incidentsDetail: new Map(),
        incidentIsOpen: (incident) => incident.status === 'open' || incident.status === 'acknowledged', INCIDENT_RANK: { critical: 0, warn: 1, info: 2 },
        MT_NODES: { database: { name: 'Database', steps: ['db', 'questions', 'save'] } },
        mt: { failed: false, overview: null, health: [], checking: false, local: null }
    });
    vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    if (panel) vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    // the script binds itself to the page only when the page parts are there, so it loads with none
    vm.runInContext(read('maintenanceIncidents.js'), ctx, { filename: 'maintenanceIncidents.js' });
    page.on = true;
    page.ctx = ctx;
    page.run = (code) => vm.runInContext(code, ctx);
    return page;
}
const kioskIncident = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: new Date(Date.now() - 10 * MIN).toISOString() };
const LOST = 'Could not list the incidents';

test('before the first load and after a failed load, the page never works out that no kiosk incident is open', () => {
    const page = incidentsPage();
    assert.equal(page.run('mtKioskDown()'), undefined, 'nothing was read yet');
    page.ctx.incidentsLoadedAt = Date.now();
    assert.equal(page.run('miListStale()'), false);
    assert.equal(page.run('mtKioskDown()'), null, 'a list that was read and holds none says none');
    page.ctx.incidentsError = LOST;
    assert.equal(page.run('miListStale()'), true);
    assert.equal(page.run('mtKioskDown()'), undefined, 'a list that could not be read again cannot say none');
    // an incident that the older list holds is still shown
    page.ctx.incidentsList = [kioskIncident];
    assert.equal(page.run('mtKioskDown()').id, 7);
    page.ctx.incidentsList = [Object.assign({}, kioskIncident, { test: true })];
    assert.equal(page.run('mtKioskDown()'), undefined);
    page.ctx.incidentsError = null;
    assert.equal(page.run('mtKioskDown()'), null);
});

test('the band does not say that no incident is open for a silent kiosk server when the list could not be read', () => {
    const read1 = mv.verdict(overview(kioskSilent), { now: NOW, kiosk: null });
    assert.equal(read1.sub, 'The tablets still work. No incident is open for it. Checked 4 min ago.');
    const lost = mv.verdict(overview(kioskSilent), { now: NOW, kiosk: undefined, kioskUnread: true });
    assert.deepEqual([lost.s, lost.text], ['warn', 'The kiosk server is not answering.']);
    assert.equal(lost.sub, 'The tablets still work. Whether an incident is open for it could not be read just now. Checked 4 min ago.');
    // the mark of the status route counts again while the list cannot be read
    const marked = Object.assign(overview(kioskSilent), { kioskDown: { id: 7, since: new Date(NOW - 10 * MIN).toISOString() } });
    assert.equal(mv.verdict(marked, { now: NOW, kiosk: undefined, kioskUnread: true }).s, 'fault');
    assert.notEqual(mv.verdict(marked, { now: NOW, kiosk: null }).s, 'fault');
    // a reason that is known stays
    assert.match(mv.verdict(overview(Object.assign({ alarms: 'detection-off' }, kioskSilent)), { now: NOW, kioskUnread: true }).sub, /Anomaly detection is off, so no incident opens\./);
    // and the page hands over what it knows about the list
    assert.ok(read('maintenance.js').includes('const kioskUnread = typeof miListStale === \'function\' && miListStale();'));
    assert.ok(read('maintenance.js').includes('checking: mt.checking, kiosk, kioskUnread }'));
});

test('the feed says that it could not be read, not that nothing happened yet, when the list could not be read', () => {
    const page = incidentsPage();
    const feed = page.parts['mt-feed-list'];
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mtPaintFeed()');
    assert.equal(feed.innerHTML, '<p class="mt-soft">Nothing yet. What the kiosk finds and fixes by itself shows here.</p>');
    page.ctx.incidentsError = LOST;
    page.run('mtPaintFeed()');
    assert.equal(feed.innerHTML, '<p class="mt-soft">Could not be read just now.</p>');
});

test('the panel of a map box says that its past faults could not be read, not that there were none, and does not call a silent database working', () => {
    const page = incidentsPage();
    const body = page.parts['mt-f-body'], tag = page.parts['mt-f-tag'];
    const fault = { dataset: {}, classList: { remove() {} } };
    page.ctx.fault = fault;
    page.ctx.mt.overview = overview();
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mi.part = "database"; miPartView(fault)');
    assert.ok(body.innerHTML.includes('<p class="mt-soft">No faults in the past 7 days.</p>'));
    assert.ok(body.innerHTML.includes('<b>Nothing flagged.</b> It works as usual.'));
    assert.equal(tag.innerHTML, '<i></i>Nothing flagged');
    page.ctx.incidentsError = LOST;
    page.run('miPartView(fault)');
    assert.ok(body.innerHTML.includes('<p class="mt-soft">Its faults of the past 7 days could not be read just now.</p>'));
    assert.ok(!body.innerHTML.includes('No faults in the past 7 days.'));
    // the route says that the database is not answering, while the last path check still shows it passed
    page.ctx.mt.local = down();
    page.run('miPartView(fault)');
    assert.ok(!body.innerHTML.includes('It works as usual.'));
    assert.ok(body.innerHTML.includes('<b>Flagged:</b> not answering, the database did not answer the last time the admin server asked it'));
    assert.equal(tag.innerHTML, '<i></i>Flagged');
    assert.equal(fault.dataset.tone, 'amber');
});

test('the panel of a map box still opens on a page that did not load the panel script', () => {
    const page = incidentsPage(false);
    assert.equal(page.run('typeof maintenanceLocal'), 'undefined');
    page.ctx.fault = { dataset: {}, classList: { remove() {} } };
    page.ctx.mt.overview = overview();
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mi.part = "database"; miPartView(fault)');
    assert.ok(page.parts['mt-f-body'].innerHTML.includes('<b>Nothing flagged.</b> It works as usual.'));
    assert.equal(page.parts['mt-f-tag'].innerHTML, '<i></i>Nothing flagged');
});

// ---- the page around the panel ----

const PAGE = read('maintenance.js');
// one top level function of maintenance.js, as it is written there
const cut = (name) => new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0];
// an overview whose last path check ran 2 minutes before the real clock, so the page's own clock words fit
const freshRun = (state = 'ok', steps = okSteps()) => overview({ state, nextRunAt: new Date(Date.now() + 3 * MIN).toISOString(),
    lastRun: { at: new Date(Date.now() - 2 * MIN).toISOString(), trigger: 'timer', state, steps } });

test('the band of a silent kiosk server can be worked out when the page hands over no options', () => {
    const silent = { kioskServer: { answers: false, open: true, checkedAt: new Date(Date.now() - 4 * MIN).toISOString(), stale: false } };
    const said = mv.verdict(Object.assign(freshRun(), silent));
    assert.deepEqual([said.s, said.text], ['warn', 'The kiosk server is not answering.']);
    assert.match(said.sub, /^The tablets still work\. No incident is open for it\. Checked 4 min ago\.$/);
});

// mtPaint() of maintenance.js with stand-ins for the page parts it writes to and for the painters it calls
function pageThatPaints() {
    const el = () => { const e = { dataset: {}, textContent: '', innerHTML: '', title: '', said: {}, classList: { toggle() {} }, setAttribute(key, value) { e.said[key] = value; } }; return e; };
    const pair = () => Object.assign(el(), { firstChild: el(), lastChild: el() });
    const each = () => new Proxy({}, { get: (all, key) => all[key] || (all[key] = pair()) });
    const page = { ids: each(), icon: el(), dots: [], syncs: 0, panelPaints: 0 };
    page.el = { band: pair(), chip: each(), node: each(), line: each(), edge: each(), total: pair(), when: el() };
    const ctx = vm.createContext({
        maintenanceDependencies: globalThis.maintenanceDependencies, escapeHtml,
        document: { getElementById: (id) => page.ids[id] },
        mt: { built: true, loaded: true, failed: false, overview: freshRun(), health: [], checking: false, local: null, el: page.el, subHtml: null },
        MT_NODES: { database: { name: 'Database', steps: ['db', 'questions', 'save'] } }, MT_EDGE_STEPS: {},
        mtQ: () => page.icon, uiIcon: (name) => 'icon ' + name,
        mtPaintSteps() {}, mtPlaceChips() {}, mtPaintCaption() {}, mtPaintLive() {}, mtTwinRepaint() {},
        mtPaintDot: (v) => { page.dots.push(v); }, mtLocalPaint: () => { page.panelPaints += 1; }, mtLocalSync: () => { page.syncs += 1; }
    });
    vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(`${cut('mtVerdict')}\n${cut('mtPaint')}`, ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.paint = () => vm.runInContext('mtPaint()', ctx);
    page.give = (name, value) => { ctx[name] = value; };
    return page;
}

test('a band sentence that moves under the database sentence is written as text, never as HTML', () => {
    const page = pageThatPaints();
    // the sentence of an open incident, which the page normally writes as text, with the line under it that is already HTML
    page.give('mtBandExtra', () => ({ text: 'Open: <img src=x onerror=alert(1)> & more', sub: '<a href="#i">See it</a>' }));
    page.mt.failed = true;
    page.mt.local = down();
    page.paint();
    assert.equal(page.ids['mt-verdict'].textContent, 'The database is not answering.');
    assert.equal(page.ids['mt-verdict-sub'].innerHTML, 'Open: &lt;img src=x onerror=alert(1)&gt; &amp; more <a href="#i">See it</a>');
});

test('while the panel shows, the band, the header dot, the Database box and the live map say that the database is not answering', () => {
    const page = pageThatPaints();
    const box = () => [page.el.node.database.dataset.s, page.el.line.database.textContent];
    page.paint();
    assert.equal(page.el.band.dataset.s, 'ok');
    assert.equal(page.ids['mt-verdict'].textContent, 'Everything a visitor needs is working.');
    const fine = box();
    assert.equal(fine[0], 'ok');
    assert.equal(page.dots[0].s, 'ok');
    page.mt.local = down();
    page.paint();
    assert.equal(page.el.band.dataset.s, 'warn');
    assert.equal(page.icon.innerHTML, 'icon alert');
    assert.deepEqual([page.ids['mt-pill'].dataset.s, page.ids['mt-pill-word'].textContent], ['warn', 'Needs a look']);
    assert.equal(page.ids['mt-verdict'].textContent, 'The database is not answering.');
    assert.match(page.ids['mt-verdict-sub'].innerHTML, /^The last visitor path check passed\./);
    assert.deepEqual(box(), ['warn', 'Not answering']);
    assert.equal(page.el.node.database.said['aria-label'], 'Database: Not answering');
    assert.equal(page.mt.twinIn.nodes.database.s, 'warn', 'the live map gets the same box');
    const dot = page.dots[1];
    assert.deepEqual([dot.s, dot.base, dot.dot, dot.pill, dot.text], ['warn', 'warn', 'Database not answering', 'Needs a look', 'The database is not answering.']);
    // every paint brings the panel up to date and lets the page ask the route again when that is due
    assert.deepEqual([page.panelPaints, page.syncs], [2, 2]);
    // the database answers again: the page says what the path check says, as before
    page.mt.local = up();
    page.paint();
    assert.equal(page.el.band.dataset.s, 'ok');
    assert.equal(page.ids['mt-verdict'].textContent, 'Everything a visitor needs is working.');
    assert.deepEqual(box(), fine);
    assert.deepEqual([page.dots[2].s, page.dots[2].text], ['ok', 'Everything a visitor needs is working.']);
});

test('a fault that the path check found keeps its own sentence, colour and box while the panel shows', () => {
    const steps = okSteps().map((step) => (step.key === 'db' ? Object.assign(step, { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' }) : step));
    const said = (local) => {
        const page = pageThatPaints();
        page.mt.overview = freshRun('down', steps);
        page.mt.local = local;
        page.paint();
        return [page.el.band.dataset.s, page.ids['mt-verdict'].textContent, page.ids['mt-pill-word'].textContent, page.el.node.database.dataset.s, page.el.line.database.textContent, page.dots[0].s, page.dots[0].text];
    };
    const alone = said(null);
    assert.deepEqual([alone[0], alone[3], alone[5]], ['fault', 'fail', 'fault']);
    assert.deepEqual(said(down()), alone);
});

// mtLocalPaint() of maintenance.js with the real panel module and a stand-in for the panel's place on the page
function pageWithPanel() {
    const page = { t: 2000000, writes: 0, html: '' };
    class Clock extends Date { static now() { return page.t; } }
    page.box = { hidden: true, get innerHTML() { return page.html; }, set innerHTML(html) { page.html = html; page.writes += 1; } };
    const ctx = vm.createContext({
        Date: Clock, escapeHtml,
        // page.gone: the document has no place for the panel
        document: { getElementById: (id) => (id === 'mt-local' && !page.gone ? page.box : null) },
        mt: { local: null, localAt: 0, localHtml: '' },
        miAt: (iso) => 'at T ' + iso.slice(11, 16)
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(cut('mtLocalPaint'), ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.paint = () => vm.runInContext('mtLocalPaint()', ctx);
    return page;
}

test('the panel is on the page only while the route says not answering, with its ages counted on and the page\'s clock words', () => {
    const page = pageWithPanel();
    page.paint();
    assert.deepEqual([page.box.hidden, page.html, page.writes], [true, '', 0]);
    page.mt.local = down({ preserved: folder({ total: 1, shown: [copy({ finalisedAt: null, episodeStart: null })] }) });
    page.mt.localAt = page.t - MIN;
    page.paint();
    assert.equal(page.box.hidden, false);
    assert.ok(page.html.startsWith('<div class="mt-local-top"><h3>Database not reachable</h3><p>The database refused the connection. Checked 1 min ago.</p>'));
    assert.ok(page.html.includes('<span>Opened at T 05:40. Saved at T 05:45.</span>'));
    // the same words are not written to the page twice, and a later minute is
    page.paint();
    assert.equal(page.writes, 1);
    page.t += MIN;
    page.paint();
    assert.equal(page.writes, 2);
    assert.ok(page.html.includes('Checked 2 min ago.'));
    assert.ok(page.html.includes('<p class="mt-soft">This panel could not be updated for 2 min. The page keeps trying.</p>'));
    for (const local of [up(), null]) {
        page.mt.local = down();
        page.paint();
        assert.equal(page.box.hidden, false);
        page.mt.local = local;
        page.paint();
        assert.deepEqual([page.box.hidden, page.html], [true, '']);
    }
    // a document with no place for the panel is left alone
    const bare = pageWithPanel();
    bare.gone = true;
    bare.mt.local = down();
    bare.paint();
    assert.deepEqual([bare.writes, bare.box.hidden], [0, true]);
});

// mtLoad(), mtLocalSync() and the 5 s round of maintenance.js together, with a clock and requests that the test holds
function pageThatPolls() {
    const page = { t: 5000000, asked: [], waiting: {}, rounds: [], open: true, user: 'admin', paints: 0, panelPaints: 0 };
    class Clock extends Date { static now() { return page.t; } }
    const ctx = vm.createContext({
        Date: Clock, mtTimer: null, mtTick: 0,
        mt: { built: true, loaded: false, busy: {}, local: null, localAt: 0, localAsked: 0, localBusy: false, overview: null, failed: false, failText: '', overviewSince: 0 },
        setInterval: (run, ms) => { page.rounds.push({ run, ms }); return 1; },
        document: { getElementById: (id) => (id === 'maintenance-page' ? { classList: { contains: (name) => name === 'active' && page.open } } : null) },
        sessionStorage: { getItem: (key) => (key === 'loggedUser' ? page.user : null) },
        incidentsError: null,
        incidentsFetch: (url) => { page.asked.push(url); return new Promise((resolve, reject) => { page.waiting[url] = { resolve, reject }; }); },
        loadIncidents() {}, mtPaintLive() {},
        mtPaint: () => { page.paints += 1; }, mtLocalPaint: () => { page.panelPaints += 1; }
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(['mtLoad', 'mtLocalSync', 'startMaintenancePolling'].map(cut).join('\n'), ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.run = (code) => vm.runInContext(code, ctx);
    page.asks = (url) => page.asked.filter((asked) => asked === url).length;
    return page;
}
const OVERVIEW = '/api/admin/maintenance/overview', LOCAL = '/api/admin/maintenance/local';

test('an overview request that hangs is noticed by the 5 s round, and a second call does not start its waiting time again', async () => {
    const page = pageThatPolls();
    page.run('startMaintenancePolling()');
    assert.deepEqual(page.rounds.map((round) => round.ms), [5000]);
    const round = page.rounds[0].run;
    const load = page.run('mtLoad("overview")');
    assert.equal(page.mt.overviewSince, page.t);
    const since = page.t;
    // 4 s of waiting is not yet a sign
    page.t += 4000;
    round();
    assert.equal(page.asks(LOCAL), 0);
    assert.equal(page.panelPaints, 1, 'the round moves the ages in the panel on');
    // the second round asks the overview again, which joins the request that is still out
    page.t += 1000;
    round();
    assert.equal(page.asks(OVERVIEW), 1);
    assert.equal(page.mt.overviewSince, since);
    assert.equal(page.asks(LOCAL), 1, 'the hanging request is a sign, with no repaint in between');
    assert.equal(page.paints, 0);
    // the request ends: it no longer counts as waiting
    page.waiting[OVERVIEW].resolve({ success: true, overview: { week: {}, line: [] } });
    await load;
    assert.deepEqual([page.mt.overviewSince, page.mt.loaded, page.mt.failed], [0, true, false]);
});

test('an overview request that fails stops counting as waiting and becomes a sign of its own', async () => {
    const page = pageThatPolls();
    const load = page.run('mtLoad("overview")');
    page.waiting[OVERVIEW].reject(Object.assign(new Error('Could not load the overview'), { status: 500 }));
    await load;
    assert.deepEqual([page.mt.overviewSince, page.mt.loaded, page.mt.failed], [0, true, true]);
    page.run('startMaintenancePolling()');
    page.rounds[0].run();
    assert.equal(page.asks(LOCAL), 1);
});

test('the 5 s round asks nothing while another page is open or nobody is signed in', () => {
    for (const change of [(p) => { p.open = false; }, (p) => { p.user = null; }]) {
        const page = pageThatPolls();
        page.mt.failed = true;
        change(page);
        page.run('startMaintenancePolling()');
        page.rounds[0].run();
        assert.deepEqual([page.asked, page.panelPaints], [[], 0]);
    }
});
// <Jun Kai end>
