// Owner: Role 3, Jun Kai.
// Unit tests for the MySQL service name lookup (health/mysqlService.js) and where its answer is used: the database
// help steps and the System Health hint. The PowerShell call is always faked, so no test runs one. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

// checks.js loads db.js, which connects at once; a stand-in that always fails keeps this test away from every database
const dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { get: (sql, params, cb) => cb(new Error('connect ECONNREFUSED')) } };
const mysqlService = require('../../backend/features/health/mysqlService');
const playbooks = require('../../backend/features/aiops/playbooks');

const answerOf = (stdout, error = null) => mysqlService.lookup({ platform: 'win32', exec: (done) => done(error, stdout) });
const incident = (kind) => ({ detector: 'services', kind, subject: 'database', title: 't', detail: {} });
const texts = (help) => help.steps.map((s) => s.text).join('\n');

test('the lookup names one service, prefers RPXKioskMySQL among several, and says none or several plainly', async () => {
    assert.deepEqual(await answerOf('["MySQL84"]'), { kind: 'one', name: 'MySQL84' });
    assert.deepEqual(await answerOf('"MySQL84"'), { kind: 'one', name: 'MySQL84' }, 'a single name may come back without a list');
    assert.deepEqual(await answerOf('["MySQL84","RPXKioskMySQL"]'), { kind: 'one', name: 'RPXKioskMySQL' });
    assert.deepEqual(await answerOf('[]'), { kind: 'none' });
    assert.deepEqual(await answerOf(''), { kind: 'unknown' }, 'the script always prints a list, so no output is not "none"');
    assert.match(mysqlService.SCRIPT, /^\$ErrorActionPreference = 'Stop'; /, 'a failed service query must end in an error, not print []');
    assert.deepEqual(await answerOf('["MySQL80","MySQL84"]'), { kind: 'several', names: ['MySQL80', 'MySQL84'] });
    assert.deepEqual(await answerOf('["MySQL84","MySQL84"]'), { kind: 'one', name: 'MySQL84' }, 'the same name twice is one service');
});

test('a failed, odd or non Windows lookup gives no name at all, and the lookup never throws', async () => {
    assert.deepEqual(await answerOf('["MySQL84"]', new Error('timed out')), { kind: 'unknown' });
    assert.deepEqual(await answerOf('not json'), { kind: 'unknown' });
    assert.deepEqual(await answerOf('["My<b>SQL"]'), { kind: 'unknown' }, 'only plain service names are trusted');
    assert.deepEqual(await answerOf(JSON.stringify(Array.from({ length: 11 }, (_, i) => `S${i}`))), { kind: 'unknown' });
    let ran = 0;
    const found = (done) => { ran++; done(null, '["MySQL84"]'); };
    assert.deepEqual(await mysqlService.lookup({ platform: 'linux', exec: found }), { kind: 'unknown' });
    assert.equal(ran, 0, 'no PowerShell off Windows');
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', exec: () => { throw new Error('spawn EPERM'); } }), { kind: 'unknown' });
});

test('current() answers at once, looks up in the background only in a kiosk server, and keeps the answer', async () => {
    const state = mysqlService._state;
    Object.assign(state, { answer: { kind: 'unknown' }, at: 0, running: false });
    let calls = 0;
    let finish;
    const exec = (done) => { calls++; finish = () => done(null, '["RPXKioskMySQL"]'); };
    assert.deepEqual(mysqlService.current({ exec }), { kind: 'unknown' }, 'tests and scripts never look up for real');
    assert.equal(calls, 0);
    assert.deepEqual(mysqlService.current({ live: true, exec }), { kind: 'unknown' }, 'the first call does not wait');
    mysqlService.current({ live: true, exec });
    assert.equal(calls, 1, 'one lookup at a time');
    finish();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(mysqlService.current({ live: true, exec }), { kind: 'one', name: 'RPXKioskMySQL' });
    assert.equal(calls, 1, 'a found name is kept');
    Object.assign(state, { answer: { kind: 'unknown' }, at: 0, running: false });
});

test('only the admin server and the kiosk server count as a kiosk server', () => {
    for (const main of ['C:\\Kiosk\\app\\backend\\server.js', 'C:\\Kiosk\\app\\backend\\kioskServer.js', '/srv/kiosk/backend/server.js', '/srv/kiosk/backend/kioskServer.js']) {
        assert.equal(mysqlService.isServer(main), true, main);
    }
    for (const main of ['C:\\Kiosk\\app\\startAll.js', 'C:\\Kiosk\\app\\tests\\unit\\mysqlService.test.js', '/srv/kiosk/xbackend/server.js', '/srv/kiosk/backend/server.js.bak', undefined]) {
        assert.equal(mysqlService.isServer(main), false, String(main));
    }
});

test('the database steps and the System Health hint name the service from the lookup', async () => {
    const one = { kind: 'one', name: 'RPXKioskMySQL' };
    const down = texts(playbooks.helpFor(incident('down'), null, { mysql: one }));
    assert.match(down, /Find \*\*RPXKioskMySQL\*\* in the list\./);
    assert.doesNotMatch(down, /MySQL84/);
    const slow = texts(playbooks.helpFor(incident('slow'), null, { mysql: one }));
    assert.match(slow, /restart MySQL by hand at a quiet time: \*\*Services\*\*, right-click \*\*RPXKioskMySQL\*\*, \*\*Restart\*\*\./);
    assert.doesNotMatch(slow, /MySQL84/);
    // none or several: no service is named as the one to restart, and IT is asked
    for (const mysql of [{ kind: 'none' }, { kind: 'several', names: ['MySQL80', 'MySQL84'] }]) {
        const both = texts(playbooks.helpFor(incident('down'), null, { mysql })) + texts(playbooks.helpFor(incident('slow'), null, { mysql }));
        assert.match(both, /IT/, mysql.kind);
        assert.doesNotMatch(both, /right-click \*\*MySQL/, mysql.kind);
    }
    assert.match(texts(playbooks.helpFor(incident('down'), null, { mysql: { kind: 'several', names: ['MySQL80', 'MySQL84'] } })), /\*\*MySQL80\*\*, \*\*MySQL84\*\*/);
    // no answer yet: both names, each with where it is used
    const unsure = texts(playbooks.helpFor(incident('down'), null, { mysql: { kind: 'unknown' } }));
    assert.match(unsure, /\*\*RPXKioskMySQL\*\* on an installed kiosk, or \*\*MySQL84\*\* on a development PC/);
    // the System Health card, with the database not answering
    assert.equal(mysqlService.hint(one), 'Check that the RPXKioskMySQL service is running');
    assert.equal(mysqlService.hint({ kind: 'unknown' }), 'Check that the MySQL service is running: RPXKioskMySQL (installed kiosk) or MySQL84 (development PC)');
    assert.match(mysqlService.hint({ kind: 'none' }), /check with IT/);
    assert.match(mysqlService.hint({ kind: 'several', names: ['MySQL80', 'MySQL84'] }), /MySQL80, MySQL84.*check with IT/);
    const checks = require('../../backend/features/health/checks');
    const card = await checks.checkDatabase();
    assert.equal(card.status, 'down');
    assert.equal(card.detail.hint, 'Check that the MySQL service is running: RPXKioskMySQL (installed kiosk) or MySQL84 (development PC)');
});
// <Jun Kai end>
