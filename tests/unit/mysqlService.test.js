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
const answerOf = (stdout, error = null) => mysqlService.lookup({ platform: 'win32', db: HERE, exec: (script, done) => done(error, stdout) });
const found = (...services) => ({ kind: 'found', services: services.map((s) => ({ name: s.Name, display: s.DisplayName })) });
const SERVICE = { kind: 'service', name: 'RPXKioskMySQL', display: 'RP Xperience Centre Kiosk database' };
const DEV = { kind: 'service', name: 'MySQL84', display: 'MySQL84' };
const incident = (kind) => ({ detector: 'services', kind, subject: 'database', title: 't', detail: {} });
const steps = (kind, mysql) => playbooks.helpFor(incident(kind), null, { mysql }).steps.map((s) => s.text);
const reset = (values = {}) => Object.assign(mysqlService._state, { answer: { kind: 'unknown' }, sure: false, at: 0, running: false }, values);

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
    assert.deepEqual(await answerOf(out([KIOSK], [on(901)], reused)), { kind: 'program' });
    const same = PROGRAMS.map((p) => (p.ProcessId === 900 ? { ...p, Started: T0 + 900 } : p));
    assert.deepEqual(await answerOf(out([KIOSK], [on(901)], same)), SERVICE, 'started in the same moment');
    for (const blind of [PROGRAMS.map((p) => (p.ProcessId === 900 ? { ...p, Started: null } : p)), PROGRAMS.map((p) => (p.ProcessId === 901 ? { ...p, Started: null } : p)), PROGRAMS.filter((p) => p.ProcessId !== 900)]) {
        assert.deepEqual(await answerOf(out([KIOSK], [on(901)], blind)), found(KIOSK));
    }
});

test('an install without a service is told apart from somebody else\'s MySQL service', async () => {
    const own = [...PROGRAMS, { ProcessId: 50, ParentProcessId: 40, Started: T0 }];
    assert.deepEqual(await answerOf(out([MYSQL84], [on(50)], own)), { kind: 'program' });
    assert.deepEqual(await answerOf(out([], [on(50)], own)), { kind: 'program' });
    // a stopped service has process id 0, and so can a program whose parent is not known
    const orphan = [{ ProcessId: 50, ParentProcessId: 0, Started: T0 }];
    assert.deepEqual(await answerOf(out([{ ...MYSQL84, ProcessId: 0 }], [on(50)], orphan)), { kind: 'program' });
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
    const good = out([KIOSK], [on(901)]);
    assert.deepEqual(await answerOf(good, new Error('timed out')), { kind: 'unknown' });
    const one = JSON.parse(good);
    for (const odd of ['', 'not json', 'null', '[]', '5', JSON.stringify({ ...one, listeners: undefined }), JSON.stringify({ ...one, programs: null }), JSON.stringify({ ...one, services: 'x' }),
        JSON.stringify({ ...one, services: [null] }), JSON.stringify({ ...one, listeners: [null] }), JSON.stringify({ ...one, programs: [5] }), JSON.stringify({ ...one, services: [{ ...KIOSK, Name: '' }] })]) {
        assert.equal(mysqlService.parse(odd), null, odd.slice(0, 60));
        assert.deepEqual(await answerOf(odd), { kind: 'unknown' }, odd.slice(0, 60));
    }
    let ran = 0;
    const exec = (script, done) => { ran++; done(null, good); };
    assert.deepEqual(await mysqlService.lookup({ platform: 'linux', db: HERE, exec }), { kind: 'unknown' });
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: null, exec }), { kind: 'unknown' }, 'no usable port');
    assert.equal(ran, 0, 'no PowerShell for either');
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: HERE, exec: () => { throw new Error('spawn EPERM'); } }), { kind: 'unknown' });
});

test('the PowerShell call only reads, asks for the kiosk\'s port, and is stopped after 30 s', async () => {
    spawned.length = 0;
    spawnOutput = out([KIOSK], [on(901)]);
    assert.deepEqual(await mysqlService.lookup({ platform: 'win32', db: HERE }), SERVICE);
    assert.equal(spawned.length, 1);
    const { file, args, options } = spawned[0];
    assert.equal(file, 'powershell.exe');
    assert.deepEqual([options.timeout, options.windowsHide], [30000, true]);
    const script = args[args.length - 1];
    assert.match(script, /^\$ErrorActionPreference = 'Stop'; /, 'a failed query must end in an error, not print empty lists');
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
    assert.deepEqual(at({}), { port: 3306, addresses: local });
    assert.deepEqual(at({ DB_HOST: ' LocalHost ', DB_PORT: '3307' }), { port: 3307, addresses: local });
    assert.deepEqual(at({ DB_HOST: '127.0.0.1', DB_PORT: 'x' }), { port: 3306, addresses: ['0.0.0.0', '::', '127.0.0.1'] });
    assert.deepEqual(at({ DB_HOST: '192.168.1.20' }).addresses, ['0.0.0.0', '::', '192.168.1.20'], 'this PC by its network address');
    assert.deepEqual(at({ DB_HOST: 'kiosk-pc' }).addresses, ['0.0.0.0', '::'], 'this PC by its name');
    for (const host of ['192.168.1.9', 'db.school.example']) assert.deepEqual(at({ DB_HOST: host, DB_PORT: '3307' }), { port: 3307, addresses: null });
    for (const port of ['70000', '-1', '3306.5']) assert.equal(at({ DB_PORT: port }), null, port);
    // the health check calls this while the database answers, so it may never throw
    const broken = { networkInterfaces: () => { throw new Error('no access'); } };
    assert.equal(mysqlService.target({ DB_HOST: 'db.school.example' }, broken), null);
    assert.deepEqual(mysqlService.target({}, broken), { port: 3306, addresses: local });
});

test('current() answers at once, looks up in the background only in a kiosk server, and asks again when it is due', async () => {
    let clock = T0, calls = 0, finish;
    const exec = (script, done) => { calls++; finish = done; };
    const ask = (live = true) => mysqlService.current({ now: () => clock, live, exec, platform: 'win32', db: HERE });
    const answer = async (...given) => { finish(...given); await new Promise((r) => setImmediate(r)); };
    reset();
    assert.deepEqual(mysqlService.current({ exec, platform: 'win32', db: HERE }), { kind: 'unknown' }, 'tests and scripts never look up for real');
    assert.equal(calls, 0);
    assert.deepEqual(ask(), { kind: 'unknown' }, 'the first call does not wait');
    ask();
    assert.equal(calls, 1, 'one lookup at a time');
    await answer(null, out([KIOSK], [on(901)]));
    assert.deepEqual(ask(false), SERVICE);
    // proven: checked again after exactly an hour
    clock += 60 * 60 * 1000 - 1; ask(); assert.equal(calls, 1);
    clock += 1; ask(); assert.equal(calls, 2);
    await answer(new Error('timed out'));
    assert.deepEqual(ask(false), SERVICE, 'a lookup that fails does not take a proven name away');
    // not proven this time: again after exactly 5 minutes
    clock += 5 * 60 * 1000 - 1; ask(); assert.equal(calls, 2);
    clock += 1; ask(); assert.equal(calls, 3);
    await answer(null, out([MYSQL84, KIOSK], []));
    assert.deepEqual(ask(false), SERVICE, 'with the database down nothing listens, and the proven name stays');
    clock -= 24 * 60 * 60 * 1000; ask();
    assert.equal(calls, 4, 'a clock that was set back does not stop the lookups');
    await answer(null, out([MYSQL84], []));
    assert.deepEqual(ask(false), found(MYSQL84), 'the proven service is no longer on this PC');
    // a database on another PC needs no lookup
    clock += 60 * 60 * 1000;
    assert.deepEqual(mysqlService.current({ now: () => clock, live: true, exec, platform: 'win32', db: { port: 3306, addresses: null } }), { kind: 'elsewhere' });
    assert.equal(calls, 4);
    reset();
});

test('what a later lookup may change about a proven answer', () => {
    const program = { kind: 'program' }, none = { kind: 'none' }, unknown = { kind: 'unknown' };
    for (const later of [none, unknown, found(MYSQL84)]) assert.equal(mysqlService.next(program, later), program);
    for (const later of [unknown, found(MYSQL84, KIOSK)]) assert.equal(mysqlService.next(SERVICE, later), SERVICE);
    for (const later of [none, found(MYSQL84), DEV, program]) assert.equal(mysqlService.next(SERVICE, later), later);
    for (const later of [none, unknown, SERVICE]) assert.equal(mysqlService.next(found(MYSQL84), later), later, 'nothing was proven before');
});

test('only the admin server and the kiosk server count as a kiosk server', () => {
    for (const main of ['C:\\Kiosk\\app\\backend\\server.js', 'C:\\Kiosk\\app\\backend\\kioskServer.js', '/srv/kiosk/backend/server.js', '/srv/kiosk/backend/kioskServer.js']) {
        assert.equal(mysqlService.isServer(main), true, main);
    }
    for (const main of ['C:\\Kiosk\\app\\startAll.js', 'C:\\Kiosk\\app\\tests\\unit\\mysqlService.test.js', '/srv/kiosk/xbackend/server.js', '/srv/kiosk/backend/server.js.bak', undefined]) {
        assert.equal(mysqlService.isServer(main), false, String(main));
    }
});

const SHOWN = '**RP Xperience Centre Kiosk database** (RPXKioskMySQL)';
const ANSWERS = [SERVICE, DEV, { kind: 'program' }, { kind: 'elsewhere' }, { kind: 'none' }, { kind: 'unknown' }, found(MYSQL84), found(MYSQL84, KIOSK)];

test('the steps name the proven service the way the Services window lists it', () => {
    assert.equal(steps('down', SERVICE)[1], `Find ${SHOWN} in the list: it runs the kiosk's database.`);
    assert.equal(steps('down', DEV)[1], "Find **MySQL84** in the list: it runs the kiosk's database.");
    assert.equal(steps('down', SERVICE)[2], 'If its status is not **Running**, right-click it and choose **Start**.');
    assert.equal(steps('slow', SERVICE)[3], `If it stays slow for an hour, restart MySQL by hand at a quiet time: **Services**, right-click ${SHOWN}, **Restart**.`);
});

test('without proof no step tells staff to start or restart a MySQL service before IT was asked', () => {
    for (const mysql of ANSWERS.slice(2)) {
        const down = steps('down', mysql), slow = steps('slow', mysql), label = JSON.stringify(mysql);
        for (const text of [...down, ...slow]) {
            if (/choose \*\*Start\*\*/.test(text)) assert.match(text, /^Once IT has confirmed which service is the kiosk's: /, label);
            assert.doesNotMatch(text, /\*\*Restart\*\*|restart MySQL by hand/, label);
        }
        assert.match(down.join('\n'), /[Aa]sk IT|[Cc]heck with IT/, label);
        assert.match(slow[slow.length - 1], /ask IT to restart the kiosk's database at a quiet time/, label);
    }
    // where no service can be the kiosk's, the Services window is not opened at all
    for (const kind of ['program', 'elsewhere', 'none']) assert.doesNotMatch(steps('down', { kind }).join('\n'), /\*\*Services\*\*|\*\*Start\*\*/, kind);
    assert.match(steps('down', { kind: 'program' })[0], /ran without a Windows service.*Do not start another MySQL service/);
    assert.match(steps('down', { kind: 'elsewhere' })[0], /database on another PC/);
    assert.match(steps('slow', { kind: 'elsewhere' })[0], /database on another PC/);
    assert.equal(steps('down', found(MYSQL84))[1], 'This PC has one MySQL service: **MySQL84**. It is not confirmed that the kiosk uses it, so check with IT before you start or restart one.');
    assert.equal(steps('down', found(MYSQL84, KIOSK))[1], `This PC has these MySQL services: **MySQL84**, ${SHOWN}. It is not confirmed that the kiosk uses one of them, so check with IT before you start or restart one.`);
    assert.equal(steps('down', { kind: 'unknown' })[1], `The kiosk's MySQL service is not confirmed yet. It is usually ${SHOWN} on an installed kiosk, **MySQL84** on a development PC. Check with IT before you start or restart one.`);
    assert.match(steps('slow', found(MYSQL84))[3], /not confirmed that the kiosk uses it, so do not restart it yourself\.$/);
    assert.match(steps('slow', found(MYSQL84, KIOSK))[3], /not confirmed that the kiosk uses one of them, so do not restart one yourself\.$/);
});

test('every database step and hint is well formed, also with odd service names', async () => {
    const odd = { Name: 'My**SQL$1', DisplayName: 'My [[SQL]] {busiest} <b>\u0007x', PathName: 'C:\\m\\mysqld.exe', ProcessId: 5336 };
    const named = await answerOf(out([odd], [on(7288)]));
    assert.deepEqual(named, { kind: 'service', name: 'My SQL$1', display: 'My SQL busiest b x' });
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
    assert.equal(mysqlService.hint(SERVICE), 'Check that the Windows service RP Xperience Centre Kiosk database (RPXKioskMySQL) is running');
    assert.equal(mysqlService.hint(DEV), 'Check that the Windows service MySQL84 is running');
    assert.equal(mysqlService.hint({ kind: 'unknown' }), "The kiosk's MySQL service is not confirmed yet. It is usually RP Xperience Centre Kiosk database (RPXKioskMySQL) on an installed kiosk, MySQL84 on a development PC. Check with IT before you start or restart one");
    assert.equal(mysqlService.hint(found(MYSQL84)), 'MySQL services on this PC: MySQL84. It is not confirmed that the kiosk uses it. Check with IT before you start or restart one');
    assert.match(mysqlService.hint(found(MYSQL84, KIOSK)), /MySQL84, RP Xperience Centre Kiosk database \(RPXKioskMySQL\)\. It is not confirmed that the kiosk uses one of them/);
    assert.match(mysqlService.hint({ kind: 'program' }), /ran without a Windows service when it last answered\. Ask IT/);
    assert.match(mysqlService.hint({ kind: 'elsewhere' }), /database on another PC\. Check with IT/);
    assert.match(mysqlService.hint({ kind: 'none' }), /^No MySQL service was found on this PC\. Ask IT/);
});

test('the database check asks for the lookup while the database answers, and shows the kept service once it is down', async () => {
    const checks = require('../../backend/features/health/checks');
    const real = mysqlService.current;
    let asked = 0;
    mysqlService.current = () => { asked++; return SERVICE; };
    try {
        dbAnswer = (cb) => cb(null, { version: '8.4.0', name: 'test_db' });
        const up = await checks.checkDatabase();
        assert.equal(up.status, 'ok');
        assert.equal(asked, 1);
    } finally { mysqlService.current = real; }
    dbAnswer = (cb) => cb(new Error('connect ECONNREFUSED'));
    reset({ answer: SERVICE });
    const down = await checks.checkDatabase();
    assert.deepEqual([down.status, down.detail.hint], ['down', mysqlService.hint(SERVICE)]);
    assert.match(steps('down')[1], /RPXKioskMySQL/, 'the steps read the same answer');
    reset();
});
// <Jun Kai end>
