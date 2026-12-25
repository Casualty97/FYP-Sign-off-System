// Owner: Role 3, Jun Kai.
// Unit tests for the one next step that the panel "Database not reachable" gives
// (backend/features/maintenance/guideDatabaseDown.js) and for its words on the page (frontend/admin/js/maintenanceLocal.js).
// Every fact is made up here: no database, no service and no drive of this PC is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createDatabaseDown, stepFor, stateIn, CODES, NO_ROOM_BYTES, JUST_ON_MS, BOOTING_MS } = require('../../backend/features/maintenance/guideDatabaseDown');
const { createLocalView } = require('../../backend/features/maintenance/localView');

const ctx = vm.createContext({});
vm.runInContext('var window = globalThis;', ctx);
const page = vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceLocal.js'), 'utf8') + '\nmaintenanceLocal;', ctx);

const HOUR = 60 * 60 * 1000, GB = 1024 ** 3;
const MINE = { kind: 'service', name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const code = (more) => stepFor({ reason: 'ECONNREFUSED', mysql: MINE, state: 'stopped', upMs: 50 * HOUR, freeBytes: 80 * GB, ...more }).code;

test('a start is only named when Windows says that the proven service is stopped', () => {
    assert.equal(code(), 'start-service');
    for (const reason of ['no-answer-in-time', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET']) {
        // a closed port at the network address of this PC answers too late to be called refused. A connection that opened
        // and was cut shows that another program listens there
        assert.equal(code({ reason }), ['no-answer-in-time', 'ETIMEDOUT'].includes(reason) ? 'start-service' : 'other-mysql', reason);
        for (const state of ['running', null]) assert.equal(code({ reason, state }), 'no-answer', `${reason} ${state}`);
    }
    assert.equal(code({ state: 'running' }), 'running');
    assert.equal(code({ state: null }), 'look-service', 'a state that could not be read is never "stopped": staff look at it first');
    // the state of a service that may belong to another program is not used, whatever it says
    for (const mysql of [{ kind: 'found', services: [] }, { kind: 'none' }, { kind: 'unknown' }, null, undefined, 'service']) {
        const step = stepFor({ reason: 'ECONNREFUSED', mysql, state: 'stopped', upMs: 50 * HOUR, freeBytes: 80 * GB });
        assert.deepEqual([step.code, step.service, step.state], ['not-proven', null, null]);
    }
});

test('a PC that has just come on gets its time before a start is named', () => {
    assert.equal(code({ upMs: BOOTING_MS - 1 }), 'starting');
    assert.equal(code({ upMs: BOOTING_MS }), 'start-service');
    assert.equal(code({ state: 'running', upMs: JUST_ON_MS - 1 }), 'starting');
    assert.equal(code({ state: 'running', upMs: JUST_ON_MS }), 'running');
    assert.equal(code({ state: null, upMs: JUST_ON_MS - 1 }), 'starting');
    assert.equal(code({ state: 'starting' }), 'starting');
    for (const upMs of [null, undefined, NaN, -5, '10']) assert.equal(code({ upMs }), 'start-service', 'a time that is not known holds nothing back');
});

test('a database that answers with an error never has to be started', () => {
    // each of them with a full drive: the answer of the database counts more
    const said = (reason) => code({ reason, state: 'running', freeBytes: 0 });
    for (const reason of ['ER_ACCESS_DENIED_ERROR', 'ER_NOT_SUPPORTED_AUTH_MODE']) assert.equal(said(reason), 'login', reason);
    assert.equal(said('ER_HOST_IS_BLOCKED'), 'error', 'too many broken connections, not a changed login');
    assert.equal(said('ER_BAD_DB_ERROR'), 'missing');
    for (const reason of ['ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS']) assert.equal(said(reason), 'connections', reason);
    assert.equal(said('ER_SERVER_SHUTDOWN'), 'stopping');
    for (const reason of ['ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ER_CON_COUNT_ERROR', 'ER_UNKNOWN_ERROR']) {
        assert.equal(code({ reason }), 'other-mysql', `${reason}: the service of the kiosk is stopped, so another MySQL said it`);
        assert.equal(code({ reason, state: 'stopping' }), 'stopping', reason);
    }
    assert.deepEqual(stepFor({ reason: 'ER_BAD_DB_ERROR', mysql: MINE }).unread, ['service'], 'the room on the drive was not needed');
});

test('a full drive, a stop on purpose and another PC each come before a start', () => {
    assert.equal(code({ state: 'running', freeBytes: NO_ROOM_BYTES - 1 }), 'no-room');
    assert.equal(code({ state: 'running', freeBytes: NO_ROOM_BYTES }), 'running');
    // MySQL may keep its data on another drive, so a full one does not hide the start. The panel names it next to it
    const both = stepFor({ reason: 'ECONNREFUSED', mysql: MINE, state: 'stopped', upMs: 50 * HOUR, freeBytes: NO_ROOM_BYTES - 1 });
    assert.deepEqual([both.code, both.lowRoom], ['start-service', true]);
    assert.match(stepOf(local(both)).soft.join(' '), /has only 500 MB left\. A full drive can be the reason/);
    assert.equal(code({ state: 'stopping', freeBytes: 0 }), 'stopping');
    const far = stepFor({ reason: 'ECONNREFUSED', mysql: { kind: 'elsewhere', host: '10.0.0.8' }, state: 'stopped', upMs: 1, freeBytes: 0 });
    assert.deepEqual([far.code, far.unread], ['other-pc', []], 'the drive and the clock of this PC say nothing about that one');
    for (const reason of ['EHOSTUNREACH', null, undefined, '', 7, {}]) assert.equal(code({ reason, state: 'running' }), 'other');
});

test('what could not be read is named', () => {
    const step = stepFor({ reason: 'ECONNREFUSED', mysql: MINE, state: null, upMs: 50 * HOUR, freeBytes: null });
    assert.deepEqual([step.code, step.unread], ['look-service', ['service', 'room']]);
});

test('the state of a service is read from its number and its word together', () => {
    const answer = (line) => `\r\nSERVICE_NAME: MySQL84 \r\n        TYPE               : 10  WIN32_OWN_PROCESS  \r\n        ${line}\r\n        WIN32_EXIT_CODE    : 0  (0x0)\r\n`;
    assert.equal(stateIn(answer('STATE              : 4  RUNNING ')), 'running');
    assert.equal(stateIn(answer('STATE              : 1  STOPPED ')), 'stopped');
    assert.equal(stateIn(answer('STATUS             : 2  START_PENDING ')), 'starting', 'the name of the line is another one in other languages');
    assert.equal(stateIn(answer('STATE              : 3  STOP_PENDING ')), 'stopping');
    for (const text of [answer('STATE : 7  PAUSED'), answer(''), '[SC] EnumQueryServicesStatus:OpenService FAILED 1060:', '', null, undefined]) assert.equal(stateIn(text), null);
});

const readers = (more) => ({ mysql: () => MINE, hint: () => 'Ask IT', state: async () => 'stopped', upMs: () => 50 * HOUR, free: async () => 80 * GB, readMs: 40, ...more });
const REFUSED = { answers: false, reason: 'ECONNREFUSED' };

test('readers that fail, hang or are slow leave a step that says so, and nothing is read while the database answers', async () => {
    let asked = 0;
    const calm = createDatabaseDown(readers({ state: async () => { asked++; return 'stopped'; }, free: async () => { asked++; return 1; } }));
    for (const db of [null, undefined, { answers: true }, { answers: null }]) assert.equal(await calm.forPing(db), null);
    assert.equal(asked, 0);
    const bad = () => { throw new Error('no'); };
    const broken = await createDatabaseDown(readers({ mysql: bad, hint: bad, state: bad, upMs: bad, free: bad })).forPing(REFUSED);
    assert.deepEqual([broken.code, broken.hint, broken.service], ['not-proven', null, null]);
    const never = () => new Promise(() => {});
    const started = performance.now();
    const hung = await createDatabaseDown(readers({ state: never, free: never })).forPing(REFUSED);
    assert.deepEqual([hung.code, hung.unread], ['look-service', ['service', 'room']]);
    assert.ok(performance.now() - started < 1500, 'both reads end with the one time limit');
});

test('a reader that hangs is not asked a second time while it is out', async () => {
    let asked = 0;
    const down = createDatabaseDown(readers({ state: () => { asked++; return new Promise(() => {}); } }));
    await Promise.all([down.forPing(REFUSED), down.forPing(REFUSED)]);
    await down.forPing(REFUSED);
    assert.equal(asked, 1);
});

const NOW = '2026-12-26T02:00:00.000Z';
const esc = (text) => String(text).split('&').join('&amp;').split('<').join('&lt;');
const local = (step, db) => ({ at: NOW, live: { servers: [] }, database: { answers: false, reason: 'ECONNREFUSED', waitMs: 1500, checkedAt: NOW, step, ...db }, unavailable: [], preserved: null });
const stepOf = (l, opts) => page.view(l, opts).parts.find((x) => x.key === 'step');

test('every code has words on the page, and only the start of a proven service tells staff to start something', () => {
    for (const one of CODES) {
        const step = stepOf(local({ code: one, service: MINE, state: null, upMs: 60000, freeBytes: 200 * 1048576, unread: ['service'], hint: 'The hint of System Health' }));
        assert.ok(step && step.title && step.how, one);
        const text = [step.title, step.how, step.dont, ...step.soft].join(' ');
        assert.ok(!/undefined|null|NaN/.test(text), text);
        assert.equal(/choose Start/.test(text), ['start-service', 'look-service'].includes(one), one);
        assert.ok(!(/choose Start/.test(text) && /Leave the start to IT|Do not start/.test(text)), `${one}: never both orders in one box`);
        assert.match(step.tell, /Tell visitors who wait: "The kiosk cannot save sign offs right now\./);
        // without a refusal the server can still have a connection that works, so nobody is sent away
        for (const reason of ['ER_CON_COUNT_ERROR', 'no-answer-in-time', null]) assert.match(stepOf(local({ code: one, freeBytes: 200 * 1048576 }, { reason })).tell, /may not be saved right now/);
        assert.ok(/Could not be read: what Windows says about the MySQL service\./.test(text), one);
    }
    const start = stepOf(local(stepFor({ reason: 'ECONNREFUSED', mysql: MINE, state: 'stopped', upMs: 50 * HOUR, freeBytes: 80 * GB })));
    assert.match(start.how, /Find RP Xperience Centre Kiosk database \(RPXKioskMySQL\), right click it and choose Start\./);
    assert.deepEqual([...start.soft].slice(0, 1), ['Windows says that RP Xperience Centre Kiosk database (RPXKioskMySQL) is stopped.']);
});

test('the panel names no service it does not know, says one thing about a stop, and asks for a stop on purpose first', () => {
    const text = (given) => { const s = stepOf(local(stepFor({ mysql: MINE, state: 'stopped', upMs: 50 * HOUR, freeBytes: 80 * GB, ...given }), { reason: given.reason })); return [s.title, s.how, s.dont, ...s.soft].join(' '); };
    assert.doesNotMatch(text({ reason: 'ETIMEDOUT', mysql: { kind: 'none' } }), /Tell IT that the kiosk uses/);
    assert.match(text({ reason: 'ETIMEDOUT', state: 'running' }), /Tell IT that the kiosk uses RP Xperience/);
    assert.doesNotMatch(text({ reason: 'ER_SERVER_SHUTDOWN', state: 'running' }), /is running/);
    assert.match(text({ reason: 'ER_SERVER_SHUTDOWN', state: 'stopping' }), /is being stopped\./);
    for (const state of ['stopped', null]) assert.match(text({ reason: 'ECONNREFUSED', state }), /If somebody from IT is working on this PC, ask them first\..* open the kiosk page again on each tablet/);
});

test('no step stands on the page when the answer is old, unknown, or the database comes and goes', () => {
    const l = local({ code: 'start-service', service: MINE, state: 'stopped', unread: [] });
    assert.ok(stepOf(l));
    assert.equal(stepOf(l, { passedMs: 10 * 60 * 1000 }), undefined, 'an old answer does not say what to do now');
    assert.equal(stepOf(l, { mode: 'mixed' }), undefined);
    for (const step of [undefined, null, [], {}, { code: 'constructor' }, { code: 'no-room', freeBytes: null }]) assert.equal(stepOf(local(step)), undefined);
    const html = page.html(page.view(local({ code: 'other-pc', service: null, hint: 'at <img src=x>', unread: [] })), esc);
    assert.ok(html.includes('at &lt;img src=x>') && !html.includes('<img'));
});

test('the answer of the route has the step only while the database does not answer', async () => {
    const pool = (error) => () => ({ getConnection: (done) => done(error, error ? null : { destroy() {}, query: (sql, cb) => cb(null) }) });
    const given = { readWindow: async () => ({ admin: [], kiosk: [] }), dir: __dirname, path: () => null, pathRuns: () => [], kiosk: () => null, healthRuns: () => [], saved: async () => ({}), audit: () => null };
    const refused = Object.assign(new Error('x'), { code: 'ECONNREFUSED' });
    const down = await createLocalView({ ...given, pool: pool(refused), step: createDatabaseDown(readers()).forPing }).build();
    assert.equal(down.database.step.code, 'start-service');
    const broken = await createLocalView({ ...given, pool: pool(refused), step: () => { throw new Error('no'); } }).build();
    assert.deepEqual([broken.database.answers, 'step' in broken.database], [false, false]);
    const up = await createLocalView({ ...given, pool: pool(null), step: () => assert.fail('not asked') }).build();
    assert.deepEqual([up.database.answers, 'step' in up.database], [true, false]);
});
// <Jun Kai end>
