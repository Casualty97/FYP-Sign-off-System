// Owner: Role 3, Jun Kai.
// Unit tests for which Windows service runs the kiosk's database (health/mysqlService.js) and where the answer is used:
// the database help steps and the System Health hint. PowerShell is faked before the file loads, so no test runs one.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

const spawned = [];
require('node:child_process').execFile = (file, args, options, done) => { spawned.push({ file, args, options }); setImmediate(() => done(null, spawnOutput)); };
let spawnOutput = '';
// checks.js loads db.js, which connects at once; a stand-in keeps this test away from every database
const dbPath = require.resolve('../../backend/core/db');
let dbAnswer = (cb) => cb(new Error('connect ECONNREFUSED'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { get: (sql, params, cb) => dbAnswer(cb) } };
const mysqlService = require('../../backend/features/health/mysqlService');
const playbooks = require('../../backend/features/aiops/playbooks');

const EXE = '"C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqld.exe" --defaults-file="C:\\x\\my.ini" MySQL84';
const MYSQL84 = { Name: 'MySQL84', DisplayName: 'MySQL84', PathName: EXE, ProcessId: 5336 };
const KIOSK = { Name: 'RPXKioskMySQL', DisplayName: 'RP Xperience Centre Kiosk database', PathName: '"C:\\Kiosk\\mysql\\bin\\mysqld.exe" --defaults-file="C:\\Kiosk\\my.ini" RPXKioskMySQL', ProcessId: 900 };
const T0 = 1796123280000;
const PROGRAMS = [
    { ProcessId: 5336, ParentProcessId: 1724, Started: T0 }, { ProcessId: 7288, ParentProcessId: 5336, Started: T0 + 800 },
    { ProcessId: 900, ParentProcessId: 1724, Started: T0 + 100 }, { ProcessId: 901, ParentProcessId: 900, Started: T0 + 900 }
];
const on = (pid, LocalAddress = '::') => ({ LocalAddress, OwningProcess: pid });
const HERE = { port: 3307, addresses: ['0.0.0.0', '::', '127.0.0.1', '::1'] };
const out = (services, listeners, programs = PROGRAMS) => JSON.stringify({ services, listeners, programs });
const good = async () => ({ ok: 1 });
const bad = async () => { throw new Error('Access denied'); };
const answerOf = (stdout, error = null, stillAnswers = good) => mysqlService.lookup({ stillAnswers, platform: 'win32', db: HERE, exec: (script, done) => done(error, stdout) });
const plain = (s) => ({ name: s.Name, display: s.DisplayName });
const found = (...services) => ({ kind: 'found', services: services.map(plain) });
const SERVICE = { kind: 'service', name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const DEV = { kind: 'service', name: 'MySQL84', display: 'MySQL84' };
const ELSEWHERE = { kind: 'elsewhere', host: '192.168.1.9' };
const incident = (kind) => ({ detector: 'services', kind, subject: 'database', title: 't', detail: {} });
const steps = (kind, mysql) => playbooks.helpFor(incident(kind), null, { mysql }).steps.map((s) => s.text);
const reset = (values = {}) => Object.assign(mysqlService._state, { answer: { kind: 'unknown' }, at: 0, doubted: false }, values);

test('the kiosk\'s service is the one whose mysqld.exe listens on the kiosk\'s port, whatever it is called', async () => {
    assert.deepEqual(await answerOf(out([MYSQL84, KIOSK], [on(901)])), SERVICE, 'the second mysqld.exe that the service starts');
    assert.deepEqual(await answerOf(out([MYSQL84, KIOSK], [on(7288)])), DEV, 'a development copy next to an installed kiosk');
    assert.deepEqual(await answerOf(out([MYSQL84, KIOSK], [on(900)])), SERVICE, 'the program of the service itself');
    assert.deepEqual(await answerOf(out([KIOSK, MYSQL84], [on(901, '::'), on(901, '0.0.0.0')])), SERVICE, 'one program on two addresses');
});

test('a service is not named as the kiosk\'s when the port does not prove it', async () => {
    assert.deepEqual(await answerOf(out([KIOSK], [])), found(KIOSK), 'nothing listens: the database is down');
    assert.deepEqual(await answerOf(out([MYSQL84, KIOSK], [])), found(MYSQL84, KIOSK));
    assert.deepEqual(await answerOf(out([], [])), { kind: 'none' });
    assert.deepEqual(await answerOf(out([MYSQL84], [on(4444)])), found(MYSQL84), 'another program than mysqld.exe listens');
    assert.deepEqual(await answerOf(out([MYSQL84, KIOSK], [on(7288, '::'), on(901, '127.0.0.1')])), found(MYSQL84, KIOSK), 'two programs on the port');
    assert.deepEqual(await answerOf(out([KIOSK], [on(901, '192.168.1.20')])), found(KIOSK), 'an address the kiosk does not use');
    // the parent id of the listening program was used again by a service that started later, or its start is not known
    const reused = PROGRAMS.map((p) => (p.ProcessId === 900 ? { ...p, Started: T0 + 5000 } : p));
    assert.deepEqual(await answerOf(out([KIOSK], [on(901)], reused)), found(KIOSK));
    const same = PROGRAMS.map((p) => (p.ProcessId === 900 ? { ...p, Started: T0 + 900 } : p));
    assert.deepEqual(await answerOf(out([KIOSK], [on(901)], same)), SERVICE, 'started in the same moment');
    for (const blind of [PROGRAMS.map((p) => (p.ProcessId === 900 ? { ...p, Started: null } : p)), PROGRAMS.map((p) => (p.ProcessId === 901 ? { ...p, Started: null } : p)), PROGRAMS.filter((p) => p.ProcessId !== 900)]) {
        assert.deepEqual(await answerOf(out([KIOSK], [on(901)], blind)), found(KIOSK));
    }
});

test('the database must still answer when the lookup is done, or nothing is proven', async () => {
    const running = out([MYSQL84, KIOSK], [on(901)]);
    assert.deepEqual(await answerOf(running, null, bad), found(MYSQL84, KIOSK), 'the database stopped answering during the lookup');
    let asked = 0;
    const count = async () => { asked++; };
    await answerOf(out([KIOSK], []), null, count);
    assert.equal(asked, 0, 'nothing to prove, so the database is not asked');
    const order = [];
    await mysqlService.lookup({ platform: 'win32', db: HERE, stillAnswers: async () => { order.push('asked'); }, exec: (script, done) => setImmediate(() => { order.push('looked'); done(null, running); }) });
    assert.deepEqual(order, ['looked', 'asked'], 'asked after the lookup, not before');
});

test('a mysqld.exe that no listed service started proves nothing', async () => {
    const own = [...PROGRAMS, { ProcessId: 50, ParentProcessId: 40, Started: T0 }];
    assert.deepEqual(await answerOf(out([MYSQL84], [on(50)], own)), found(MYSQL84));
    assert.deepEqual(await answerOf(out([], [on(50)], own)), { kind: 'none' });
    // the service started, or was restarted, between the first list and the second
    assert.deepEqual(await answerOf(out([{ ...KIOSK, ProcessId: 0 }], [on(901)])), found(KIOSK));
    // a stopped service has process id 0, and so can a program whose parent is not known
    const orphan = [{ ProcessId: 50, ParentProcessId: 0, Started: T0 }, { ProcessId: 0, ParentProcessId: 0, Started: T0 - 1 }];
    assert.deepEqual(await answerOf(out([{ ...MYSQL84, ProcessId: 0 }], [on(50)], orphan)), found(MYSQL84));
});

test('only a service that runs mysqld.exe itself counts', () => {
    for (const path of [EXE, 'C:\\mysql\\bin\\mysqld.exe MySQL', 'C:\\Program Files\\MySQL\\bin\\mysqld.exe', '"C:\\a b\\MYSQLD.EXE"', 'mysqld.exe --console']) {
        assert.equal(mysqlService.runsMysqld(path), true, path);
    }
    for (const path of ['"C:\\tools\\mysqld_exporter.exe" --port 9104', 'C:\\tools\\mysqld_exporter.exe', 'C:\\tools\\watch.exe C:\\mysql\\bin\\mysqld.exe', '"C:\\mysqld.exe tools\\run.exe" -x', 'C:\\bin\\notmysqld.exe', '', null]) {
        assert.equal(mysqlService.runsMysqld(path), false, String(path));
    }
    const exporter = { Name: 'mysqld_exporter', DisplayName: 'mysqld_exporter', PathName: 'C:\\tools\\mysqld_exporter.exe', ProcessId: 77 };
    assert.deepEqual(mysqlService.parse(out([exporter, KIOSK], [])).services.map((s) => s.name), ['RPXKioskMySQL']);
});

test('a failed, odd or non Windows lookup says unknown, and the lookup never throws', async () => {
    const usable = out([KIOSK], [on(901)]);
    assert.deepEqual(await answerOf(usable, new Error('timed out')), { kind: 'unknown' });
    assert.deepEqual(await answerOf(`\uFEFF${usable}\r\n`), SERVICE, 'PowerShell may put a byte order mark in front');
    const one = JSON.parse(usable);
    for (const odd of ['', 'not json', 'null', '[]', '5', JSON.stringify({ ...one, listeners: undefined }), JSON.stringify({ ...one, programs: null }), JSON.stringify({ ...one, services: 'x' }),
        JSON.stringify({ ...one, services: [null] }), JSON.stringify({ ...one, listeners: [null] }), JSON.stringify({ ...one, services: [{ ...KIOSK, Name: '' }] })]) {
        assert.deepEqual(await answerOf(odd), { kind: 'unknown' }, odd.slice(0, 60));
    }
    let ran = 0;
    const exec = (script, done) => { ran++; done(null, usable); };
    assert.deepEqual(await mysqlService.lookup({ platform: 'linux', db: HERE, exec }), { kind: 'unknown' });
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: null, exec }), { kind: 'unknown' }, 'no usable port');
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: { port: 3306, addresses: null }, exec }), { kind: 'unknown' }, 'the host is not this PC');
    assert.equal(ran, 0, 'no PowerShell for any of them');
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: HERE, exec: () => { throw new Error('spawn EPERM'); } }), { kind: 'unknown' });
});

test('the PowerShell call only reads, asks for the kiosk\'s port, and is stopped after 30 s', async () => {
    spawned.length = 0;
    spawnOutput = out([KIOSK], [on(901)]);
    assert.deepEqual(await mysqlService.lookup({ stillAnswers: good, platform: 'win32', db: HERE }), SERVICE);
    assert.equal(spawned.length, 1);
    const { file, args, options } = spawned[0];
    assert.equal(file, 'powershell.exe');
    assert.deepEqual([options.timeout, options.windowsHide], [30000, true]);
    const script = args[args.length - 1];
    assert.match(script, /^\$ErrorActionPreference = 'Stop'; /, 'a failed query must end in an error, not print empty lists');
    assert.match(script, /\[Console\]::OutputEncoding = \[Text\.Encoding\]::UTF8/, 'a display name with special letters stays readable');
    assert.match(script, /Win32_Service \| Where-Object \{ \$_\.PathName -like '\*mysqld\*' \} \| Select-Object Name, DisplayName, PathName, ProcessId\)/);
    assert.match(script, /Get-NetTCPConnection -State Listen \| Where-Object \{ \$_\.LocalPort -eq 3307 \} \| Select-Object LocalAddress, OwningProcess\)/);
    assert.match(script, /Win32_Process \| Where-Object \{ \$_\.Name -eq 'mysqld\.exe' \} \| Select-Object ProcessId, ParentProcessId, @\{ n = 'Started'/);
    assert.match(script, /services = \$services; listeners = \$listeners; programs = \$programs/);
    assert.doesNotMatch(script, /\b(?:Start|Stop|Restart|Set|Remove|New|Invoke|Suspend)-(?!Sleep)\w+/);
});

test('the kiosk\'s host and port are read the way the database connection reads them', () => {
    const pc = { networkInterfaces: () => ({ WiFi: [{ address: 'fe80::1' }, { address: '192.168.1.20' }] }), hostname: () => 'KIOSK-PC' };
    const at = (env) => mysqlService.target(env, pc);
    const local = ['0.0.0.0', '::', '127.0.0.1', '::1'];
    assert.deepEqual(at({}), { host: 'localhost', port: 3306, addresses: local });
    assert.deepEqual(at({ DB_HOST: ' LocalHost ', DB_PORT: '3307' }), { host: 'localhost', port: 3307, addresses: local });
    assert.deepEqual(at({ DB_HOST: '127.0.0.1', DB_PORT: 'x' }), { host: '127.0.0.1', port: 3306, addresses: ['0.0.0.0', '::', '127.0.0.1'] });
    assert.deepEqual(at({ DB_HOST: '::1' }).addresses, ['0.0.0.0', '::', '::1']);
    assert.deepEqual(at({ DB_HOST: '127.0.0.2' }).addresses, ['0.0.0.0', '::', '127.0.0.2'], 'every 127 address is this PC');
    assert.deepEqual(at({ DB_HOST: '192.168.1.20' }).addresses, ['0.0.0.0', '::', '192.168.1.20'], 'this PC by its network address');
    assert.deepEqual(at({ DB_HOST: 'Kiosk-PC' }).addresses, ['0.0.0.0', '::', 'fe80::1', '192.168.1.20'], 'this PC by its name');
    for (const host of ['Kiosk-PC.local', 'kiosk-pc.school.example']) assert.equal(at({ DB_HOST: host }), null, `${host} can be this PC or another one`);
    for (const host of ['192.168.1.9', 'db.school.example', 'kiosk-pc2', '127.0.0.1.example']) assert.deepEqual(at({ DB_HOST: host, DB_PORT: '3307' }), { host, port: 3307, addresses: null });
    for (const port of ['70000', '-1', '3306.5']) assert.equal(at({ DB_PORT: port }), null, port);
    // the health check calls this while the database answers, so it may never throw
    const broken = { networkInterfaces: () => { throw new Error('no access'); } };
    assert.equal(mysqlService.target({ DB_HOST: 'db.school.example' }, broken), null);
    assert.deepEqual(mysqlService.target({}, broken).addresses, local);
});

test('the database check starts the lookups in the background, only when one is due', async () => {
    let clock = T0, calls = 0, finish;
    const exec = (script, done) => { calls++; finish = done; };
    const check = (stillAnswers, live = true) => mysqlService.refresh(stillAnswers, { now: () => clock, live, exec, platform: 'win32', db: HERE });
    const answer = async (...given) => { finish(...given); await new Promise((r) => setImmediate(r)); return mysqlService.current(HERE); };
    const HOUR = 60 * 60 * 1000, RETRY = 4 * 60 * 1000;
    reset();
    mysqlService.refresh(good, { exec, platform: 'win32', db: HERE });
    assert.equal(calls, 0, 'tests and scripts never look up for real');
    check(good); check(good);
    assert.equal(calls, 1, 'not again while the first one runs');
    assert.deepEqual(mysqlService.current(HERE), { kind: 'unknown' }, 'nothing waits for it');
    assert.deepEqual(await answer(null, out([KIOSK], [on(901)])), SERVICE);
    // proven and the database answers: looked up again after exactly an hour
    clock += HOUR - 1; check(good); assert.equal(calls, 1);
    clock += 1; check(good); assert.equal(calls, 2);
    assert.deepEqual(await answer(new Error('timed out')), SERVICE, 'a lookup that fails does not take a proven name away');
    // the database is down: no lookup, and the first good check looks at once, before the hour is over
    for (let i = 0; i < 5; i++) { clock += 5 * 60 * 1000; check(); }
    assert.equal(calls, 2);
    assert.deepEqual(mysqlService.current(HERE), SERVICE);
    clock += 60 * 1000; check(good); assert.equal(calls, 3);
    assert.deepEqual(await answer(null, out([MYSQL84], [])), found(MYSQL84), 'the proven service is no longer on this PC');
    // not confirmed: after exactly 4 minutes
    clock += RETRY - 1; check(good); assert.equal(calls, 3);
    clock += 1; check(good); assert.equal(calls, 4);
    assert.deepEqual(await answer(null, out([], [])), { kind: 'none' });
    // no MySQL service at all: after an hour
    clock += HOUR - 1; check(good); assert.equal(calls, 4);
    clock += 1; check(good); assert.equal(calls, 5);
    assert.deepEqual(await answer(null, out([MYSQL84], [on(7288)])), DEV);
    clock -= 24 * HOUR; check(good);
    assert.equal(calls, 6, 'a clock that was set back does not stop the lookups');
    await answer(new Error('timed out'));
    reset();
});

test('an answer that is too old is not kept: a newer lookup started, or the database check failed since', async () => {
    let clock = T0;
    const ends = [];
    const check = (stillAnswers) => mysqlService.refresh(stillAnswers, { now: () => clock, live: true, exec: (script, done) => ends.push(done), platform: 'win32', db: HERE });
    const tick = () => new Promise((r) => setImmediate(r));
    reset();
    check(good); clock += 30 * 60 * 1000; check(good);
    ends[1](null, out([MYSQL84, KIOSK], [on(901)])); await tick();
    ends[0](null, out([MYSQL84, KIOSK], [on(7288)])); await tick();
    assert.deepEqual(mysqlService.current(HERE), SERVICE, 'the newer lookup ended first');
    reset();
    check(good); check();
    ends[2](null, out([KIOSK], [on(901)])); await tick();
    assert.deepEqual(mysqlService.current(HERE), { kind: 'unknown' });
    reset();
});

test('a host that is not this PC is named as the settings have it, whatever was looked up before', () => {
    reset({ answer: SERVICE });
    assert.deepEqual(mysqlService.current({ host: '192.168.1.9', port: 3306, addresses: null }), ELSEWHERE);
    assert.equal(mysqlService.current({ host: 'a**b[[c', port: 3306, addresses: null }).host, 'a b c');
    assert.equal(mysqlService.current(null), SERVICE, 'this PC could not be read, so nothing is said about the host');
    reset();
});

test('what a later lookup may change about a proven service', () => {
    const none = { kind: 'none' }, unknown = { kind: 'unknown' };
    assert.equal(mysqlService.next(SERVICE, unknown), SERVICE);
    assert.deepEqual(mysqlService.next(SERVICE, found(MYSQL84, KIOSK)), SERVICE);
    for (const later of [none, found(MYSQL84), DEV]) assert.equal(mysqlService.next(SERVICE, later), later);
    assert.deepEqual(mysqlService.next(SERVICE, found({ ...KIOSK, DisplayName: 'Kiosk data' })), { ...SERVICE, display: 'Kiosk data' }, 'the name that Services lists now');
    for (const later of [none, unknown, SERVICE]) assert.equal(mysqlService.next(found(MYSQL84), later), later, 'nothing was proven before');
});

test('a proven service loses its proof when the database answers while another program holds its port, and only then', async () => {
    const HOUR = 60 * 60 * 1000;
    const hand = [...PROGRAMS, { ProcessId: 50, ParentProcessId: 40, Started: T0 }]; // a mysqld.exe that no service started
    const stopped = { ...KIOSK, ProcessId: 0 };
    let clock = T0;
    const check = async (stdout, stillAnswers = good) => {
        mysqlService.refresh(stillAnswers, { now: () => clock, live: true, exec: (script, done) => done(null, stdout), platform: 'win32', db: HERE });
        await new Promise((r) => setImmediate(r));
        clock += HOUR;
        return mysqlService.current(HERE);
    };
    // two lookups in a row that find the same
    const later = async (stdout, stillAnswers) => { reset(); assert.deepEqual(await check(out([MYSQL84, KIOSK], [on(901)])), SERVICE); await check(stdout, stillAnswers); return check(stdout, stillAnswers); };
    const both = found(MYSQL84, KIOSK);
    assert.deepEqual(await later(out([MYSQL84, stopped], [on(50)], hand)), both, 'the service is stopped and a mysqld.exe started by hand answers');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(4444)])), both, 'the service runs, another program than mysqld.exe holds the port');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(50)], hand)), both, 'the service runs, another mysqld.exe holds the port');
    assert.deepEqual(await later(out([MYSQL84, stopped], [on(50)], [{ ProcessId: 50, ParentProcessId: null, Started: T0 }])), both, 'a stopped service has no program, so the one on the port is not its own');
    assert.deepEqual(await later(out([MYSQL84], [on(50)], hand)), found(MYSQL84), 'the service is not on this PC any more');
    // and it can be proven again
    assert.deepEqual(await check(out([MYSQL84, KIOSK], [on(901)])), SERVICE);
    // nothing of this rules the service out
    assert.deepEqual(await later(out([MYSQL84, stopped], [on(50)], hand), bad), SERVICE, 'the database did not answer after the lookup');
    assert.deepEqual(await later(out([MYSQL84, stopped], [])), SERVICE, 'nothing listens, so the lists are of a moment of a restart');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(50, '::'), on(901, '127.0.0.1')], hand)), SERVICE, 'two programs on the port, one of them the service\'s');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(50, '192.168.1.20')], hand)), SERVICE, 'an address the kiosk does not use');
    const noTimes = PROGRAMS.map((p) => ({ ...p, Started: null }));
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(901)], noTimes)), SERVICE, 'its own second mysqld.exe, with no start times to prove it');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(900)], [])), SERVICE, 'its own program, which the list of programs missed');
    assert.deepEqual(await later(out([MYSQL84, KIOSK], [on(901)], PROGRAMS.map((p) => ({ ...p, ParentProcessId: null })))), SERVICE, 'a mysqld.exe whose parent is not known');
    reset();
});

test('one lookup alone does not rule a proven service out, and the next one comes after 4 minutes', async () => {
    const MIN = 60 * 1000, proven = out([MYSQL84, KIOSK], [on(901)]);
    // the service restarted between the list of services (its old process) and the list of listeners (its new one)
    const restarted = out([MYSQL84, KIOSK], [on(951)], [...PROGRAMS, { ProcessId: 950, ParentProcessId: 40, Started: T0 }, { ProcessId: 951, ParentProcessId: 950, Started: T0 }]);
    let clock = T0, calls = 0;
    const after = async (minutes, stdout, stillAnswers = good) => {
        clock += minutes * MIN;
        mysqlService.refresh(stillAnswers, { now: () => clock, live: true, exec: (script, done) => { calls++; done(stdout ? null : new Error('timed out'), stdout); }, platform: 'win32', db: HERE });
        await new Promise((r) => setImmediate(r));
        return mysqlService.current(HERE);
    };
    const run = async (...steps) => { reset(); calls = 0; const seen = []; for (const step of steps) seen.push(await after(...step)); return [seen.at(-1).kind, calls]; };
    assert.deepEqual(await run([0, proven], [60, restarted]), ['service', 2]);
    assert.deepEqual(await run([0, proven], [60, restarted], [3, restarted]), ['service', 2], 'not looked at again yet');
    assert.deepEqual(await run([0, proven], [60, restarted], [4, restarted]), ['found', 3]);
    // proven again in between, or lists that do not say it: the next one is a first one again, and an hour later
    for (const between of [proven, out([MYSQL84, KIOSK], [])]) assert.deepEqual(await run([0, proven], [60, restarted], [4, between], [4, restarted], [56, restarted]), ['service', 4]);
    // a lookup that failed says nothing, so the doubt stays
    assert.deepEqual(await run([0, proven], [60, restarted], [4, null], [4, restarted]), ['found', 4]);
    assert.deepEqual(await run([0, proven], [60, null], [4, restarted]), ['service', 2], 'without a doubt a failed one is not repeated early');
    reset();
});

test('only the admin server looks for real', () => {
    for (const main of ['C:\\Kiosk\\app\\backend\\server.js', '/srv/kiosk/backend/server.js']) assert.equal(mysqlService.isServer(main), true, main);
    for (const main of ['C:\\Kiosk\\app\\startAll.js', 'C:\\Kiosk\\app\\tests\\unit\\mysqlService.test.js', '/srv/kiosk/xbackend/server.js', '/srv/kiosk/backend/server.js.bak', undefined]) {
        assert.equal(mysqlService.isServer(main), false, String(main));
    }
});

const SHOWN = '**RP Xperience Centre Kiosk database** (RPXKioskMySQL)';
const ANSWERS = [SERVICE, DEV, ELSEWHERE, { kind: 'none' }, { kind: 'unknown' }, found(MYSQL84), found(MYSQL84, KIOSK)];

test('the steps name the proven service the way the Services window lists it, and say what to do when it runs already', () => {
    assert.deepEqual(steps('down', SERVICE), ['Press the [[Windows]] key, type **Services** and open it.', `Find ${SHOWN} in the list: it runs the kiosk's database.`,
        'If its status is not **Running**, right-click it and choose **Start**.', 'Press **Check now** in **System Health**: the card **MySQL database** shows at once whether it answers. This incident closes by itself some minutes later.',
        'If it is **Running** and the card still shows a problem, ask IT to restart it.',
        'If it will not start, open **Event Viewer**, **Windows Logs**, **Application**, look for MySQL errors and tell the team.']);
    assert.equal(steps('down', DEV)[1], "Find **MySQL84** in the list: it runs the kiosk's database.");
    assert.equal(steps('slow', SERVICE)[3], `If it stays slow for an hour, restart MySQL by hand at a quiet time: **Services**, right-click ${SHOWN}, **Restart**.`);
});

test('without proof the step is the hint, and no step tells staff to start or restart a MySQL service themselves', () => {
    for (const mysql of ANSWERS.slice(2)) {
        const down = steps('down', mysql), slow = steps('slow', mysql), label = JSON.stringify(mysql);
        assert.deepEqual(down, [`${mysqlService.hint(mysql)}.`, 'Press **Check now** in **System Health**: the card **MySQL database** shows at once whether it answers. This incident closes by itself some minutes later.'], label);
        assert.match(down[0], /[Aa]sk IT|[Cc]heck with IT/, label);
        assert.doesNotMatch(down[0], /choose Start|right-click/, label);
        assert.equal(slow[slow.length - 1], "If it stays slow for an hour, ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.", label);
    }
    // a slow database does answer, so its address is right
    assert.equal(steps('slow', ELSEWHERE)[0], "The kiosk's database is at 192.168.1.9, not on this PC. Ask IT what is using the CPU and the disk on the PC with this address.");
    assert.doesNotMatch(steps('slow', ELSEWHERE).join('\n'), /Task Manager|mysqld/, 'this PC cannot show it');
});

test('every database step and hint is well formed, also with odd service names', async () => {
    const odd = { Name: 'My**SQL$1', DisplayName: 'My [[SQL]] {busiest} <b>\u0007x', PathName: 'C:\\m\\mysqld.exe', ProcessId: 5336 };
    const named = await answerOf(out([odd], [on(7288)]));
    assert.deepEqual([named.kind, named.name, named.display], ['service', 'My SQL$1', 'My SQL busiest b x']);
    assert.equal((await answerOf(out([{ ...odd, DisplayName: null }], [on(7288)]))).display, 'My SQL$1', 'no display name: the service name');
    for (const mysql of [...ANSWERS, named]) {
        for (const text of [...steps('down', mysql), ...steps('slow', mysql), mysqlService.hint(mysql)]) {
            assert.equal((text.match(/\*\*/g) || []).length % 2, 0, text);
            assert.doesNotMatch(text, /undefined|null|\[object|[{}<>\u2013\u2014]/, text);
        }
        assert.doesNotMatch(mysqlService.hint(mysql), /\*|\.$/, 'a hint is plain text');
    }
});

test('the System Health hint follows the same rule', () => {
    assert.equal(mysqlService.hint(SERVICE), 'Press the Windows key, type Services and find RP Xperience Centre Kiosk database (RPXKioskMySQL). If its status is not Running, right-click it and choose Start');
    assert.match(mysqlService.hint(DEV), /find MySQL84\. If its status/);
    assert.equal(mysqlService.hint({ kind: 'unknown' }), "The kiosk's MySQL service is not confirmed yet. It is usually RP Xperience Centre Kiosk database (RPXKioskMySQL) on an installed kiosk, MySQL84 on a development PC. Check with IT before you start or restart one");
    assert.equal(mysqlService.hint(found(MYSQL84)), 'MySQL services on this PC: MySQL84. It is not confirmed that the kiosk uses it. Check with IT before you start or restart one');
    assert.match(mysqlService.hint(found(MYSQL84, KIOSK)), /MySQL84, RP Xperience Centre Kiosk database \(RPXKioskMySQL\)\. It is not confirmed that the kiosk uses one of them/);
    assert.equal(mysqlService.hint(ELSEWHERE), "The kiosk's settings point to a database at 192.168.1.9, which does not match an address or the name of this PC right now. Check with IT that this is the right address, that the PC with this address is on and connected to the network, and that MySQL is running there");
    assert.equal(mysqlService.hint({ kind: 'none' }), "No MySQL service was found on this PC. Ask IT how the kiosk's database is started, and to start it again");
});

test('only a good database check hands over a way to ask again, and a failed one shows the kept service', async (t) => {
    const checks = require('../../backend/features/health/checks');
    const real = mysqlService.refresh;
    const given = [];
    mysqlService.refresh = (stillAnswers) => { given.push(stillAnswers); };
    const DOWN = (cb) => cb(new Error('connect ECONNREFUSED'));
    try {
        dbAnswer = (cb) => cb(null, { version: '8.4.0', name: 'test_db' });
        assert.equal((await checks.checkDatabase()).status, 'ok');
        assert.equal(given.length, 1);
        await given[0]();
        dbAnswer = DOWN;
        await assert.rejects(given[0](), /ECONNREFUSED/, 'it asks the kiosk\'s own database');
        // a database that hangs counts as no answer after 5 s
        dbAnswer = () => {};
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let said = 'waiting';
        const asked = given[0]().catch((error) => { said = error.message; });
        t.mock.timers.tick(4999); await new Promise((r) => setImmediate(r));
        assert.equal(said, 'waiting');
        t.mock.timers.tick(1); await asked;
        assert.equal(said, 'MySQL timed out after 5000 ms');
        t.mock.timers.reset();
        dbAnswer = DOWN;
        reset({ answer: SERVICE });
        const down = await checks.checkDatabase();
        assert.deepEqual([down.status, down.detail.hint, given.length, given[1]], ['down', mysqlService.hint(SERVICE), 2, undefined]);
        assert.match(steps('down')[1], /RPXKioskMySQL/, 'the steps read the same answer');
    } finally { mysqlService.refresh = real; }
    reset();
});
// <Jun Kai end>
