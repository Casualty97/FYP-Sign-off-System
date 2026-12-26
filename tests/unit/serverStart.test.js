// Owner: Role 3, Jun Kai.
// Unit tests for what happens around a start after the PC was off: the database check waits for a MySQL that is not
// answering yet, the scheduler records the switch to on hours and leaves the first kiosk start to startAll.js, the
// History list stays in time order, and startAll.js leaves a note that says why it stopped.
// MySQL, the kiosk programs and the timers are stand-ins. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-start-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Loads backend/core/db.js in its own process with a stand-in for mysql2. answers: what each try to connect gets, as
// [code, how often]; after the last one the connection works. Waits are cut to 1 ms. jump: how many ms both clocks move at
// every look (a PC that sleeps, a clock that is set). hold: a timer of its own keeps the process going, as an open port does
function startDb({ answers, jump = 0, hold = true }) {
    const script = `
        const Module = require('module');
        const answers = ${JSON.stringify(answers)}.flatMap(([code, times]) => Array(times).fill(code));
        let tries = 0;
        const holding = ${hold} && setInterval(() => {}, 1000);
        const pool = {
            on() {},
            getConnection(callback) {
                const code = answers[tries++];
                if (code) return callback(Object.assign(new Error('stand-in ' + code), { code }));
                clearInterval(holding);
                callback(null, { release() {} });
            },
            promise() { return {}; }
        };
        const load = Module._load;
        Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
        const realTimeout = setTimeout;
        global.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms >= 1000 ? 1 : ms, ...args);
        let moved = 0;
        const [date, steady] = [Date.now(), performance.now()];
        Date.now = () => date + (moved += ${jump});
        performance.now = () => steady + (moved += Math.max(0, ${jump}));
        const db = require(${JSON.stringify(path.join(ROOT, 'backend', 'core', 'db.js'))});
        console.log('AT FIRST ' + db.reached());
        process.on('exit', (exitCode) => console.log('TRIES ' + tries + ' EXIT ' + exitCode + ' REACHED ' + db.reached()));
    `;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    const match = /TRIES (\d+) EXIT (\d+) REACHED (\w+)/.exec(result.stdout || '');
    const text = `${result.stdout}${result.stderr}`;
    return { tries: match && Number(match[1]), exitCode: match && Number(match[2]), reached: match && match[3], text, lines: (words) => text.split('\n').filter((line) => line.includes(words)).length };
}
const AWAY = 'ECONNREFUSED', LOGIN = 'ER_ACCESS_DENIED_ERROR';

test('a MySQL that does not answer is waited for however long it takes, with a quiet log', () => {
    const run = startDb({ answers: [[AWAY, 480]] }); // 40 minutes of tries, 5 seconds apart
    assert.deepEqual([run.tries, run.exitCode, run.reached], [481, 0, 'true'], run.text.slice(-400));
    assert.match(run.text, /AT FIRST false/, 'the database only counts as reached once it took a connection');
    assert.equal(run.lines('Error connecting'), 3, 'only the first tries are errors');
    assert.equal(run.lines('Still waiting for MySQL (stand-in ECONNREFUSED). Please check'), 40, 'then one line about every minute');
    assert.equal(run.lines('Connected to MySQL database'), 1);
    assert.match(run.text, /Connected to MySQL database: \S+ \(it answered less than a minute after this server started\)/);
});

test('a PC that slept or a clock that was set at any look changes nothing: the wait is never counted in time', () => {
    for (const jump of [11 * 60000, -11 * 60000]) {
        const run = startDb({ answers: [[AWAY, 20], ['ETIMEDOUT', 20]], jump });
        assert.deepEqual([run.tries, run.exitCode], [41, 0], run.text.slice(-400));
    }
    assert.match(startDb({ answers: [[AWAY, 1]], jump: 11 * 60000 }).text, /it answered \d+ min after this server started/);
});

test('every fault that goes away by itself is waited for: taken connections, a stop, a network that is not up yet', () => {
    for (const code of ['ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_SERVER_SHUTDOWN', 'PROTOCOL_CONNECTION_LOST', 'ENETDOWN', 'ECONNABORTED', 'EPIPE', 'ER_USER_LIMIT_REACHED',
        'ER_OUT_OF_RESOURCES', 'ER_CANT_CREATE_THREAD', 'ER_SERVER_OFFLINE_MODE', 'EADDRNOTAVAIL', 'ENOBUFS', 'EMFILE']) {
        const run = startDb({ answers: [[code, 30]] });
        assert.deepEqual([run.tries, run.exitCode], [31, 0], code + run.text.slice(-400));
    }
});

test('a fault that somebody has to repair ends the server after 6 tries in a row, with what to check', () => {
    for (const code of [LOGIN, 'ER_BAD_DB_ERROR', 'ER_HOST_NOT_PRIVILEGED']) {
        const run = startDb({ answers: [[code, 1000]] });
        assert.deepEqual([run.tries, run.exitCode, run.reached], [6, 1, 'false'], run.text.slice(-400));
        assert.match(run.text, /attempt 6\/6/);
        assert.match(run.text, /Please check:\n {3}1\. MySQL Server is running/);
    }
});

test('the 6 tries begin when MySQL answers, and begin again when it went away in between', () => {
    let run = startDb({ answers: [[AWAY, 40], [LOGIN, 1000]] });
    assert.deepEqual([run.tries, run.exitCode], [46, 1], 'a wrong login after a long wait still gets its 6 tries, and then ends the server');
    run = startDb({ answers: [[LOGIN, 5], [AWAY, 1], [LOGIN, 5], ['ER_CON_COUNT_ERROR', 1], [LOGIN, 5]] });
    assert.deepEqual([run.tries, run.exitCode], [18, 0], 'tries from before MySQL went away do not count');
    // a MySQL that changes between the two kinds of fault for a long time: 5 and 3 lines, one more for the 12th wait, and the last try
    run = startDb({ answers: [...Array(20).fill([[LOGIN, 5], [AWAY, 1]]).flat(), [LOGIN, 6]] });
    assert.deepEqual([run.tries, run.exitCode], [126, 1]);
    assert.deepEqual([run.lines('Error connecting'), run.lines('Still waiting'), run.lines('attempt 6/6'), run.lines('Please check:')], [9, 1, 1, 1], run.text.slice(-900));
});

test('a script that only loads db.js can end while MySQL does not answer', () => {
    const run = startDb({ answers: [[AWAY, 1000]], hold: false });
    assert.deepEqual([run.tries, run.exitCode, run.reached], [1, 0, 'false'], run.text.slice(-400));
});

test('a side pool keeps the shared settings and takes the options of its own pool on top', () => {
    // only the settings named here leave the child process, never the whole options with the login
    const script = `
        const Module = require('module');
        const made = [];
        const pool = { on() {}, getConnection(callback) { callback(null, { release() {} }); }, promise() { return {}; } };
        const load = Module._load;
        Module._load = function (request, ...rest) {
            return request === 'mysql2' ? { createPool: (options) => { made.push(options); return pool; } } : load.call(this, request, ...rest);
        };
        const db = require(${JSON.stringify(path.join(ROOT, 'backend', 'core', 'db.js'))});
        db.sidePool('quick', 1, { connectTimeout: 1000, waitForConnections: false });
        db.sidePool('plain', 2);
        db.sidePool('quick', 3, { connectTimeout: 9 });
        const pick = (o) => [o.connectionLimit, o.connectTimeout, o.waitForConnections, o.host === made[0].host, o.database === made[0].database, o.user === made[0].user];
        console.log('POOLS ' + JSON.stringify(made.map(pick)));
    `;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    const match = /POOLS (.*)/.exec(result.stdout || '');
    assert.ok(match, 'the child process printed its pools');
    const [main, quick, plain, ...more] = JSON.parse(match[1]);
    assert.deepEqual(main, [10, 30000, true, true, true, true]);
    assert.deepEqual(quick, [1, 1000, false, true, true, true], 'the quick pool gets its own connect wait and does not queue');
    assert.deepEqual(plain, [2, 30000, true, true, true, true], 'a pool without options of its own keeps the shared ones');
    assert.equal(more.length, 0, 'a pool name asked for again gets the pool made the first time');
});

// ---------------------------------------------------------------- the scheduler, with a stand-in for control.js
function loadScheduler(control) {
    const controlPath = require.resolve('../../backend/features/serverControl/control');
    const schedulerPath = require.resolve('../../backend/features/serverControl/scheduler');
    delete require.cache[schedulerPath];
    require.cache[controlPath] = { id: controlPath, filename: controlPath, loaded: true, exports: control };
    const scheduler = require('../../backend/features/serverControl/scheduler');
    delete require.cache[controlPath];
    delete require.cache[schedulerPath];
    return scheduler;
}

function fakeControl(over = {}) {
    const calls = { events: [], kioskStarts: 0, attempts: [] };
    let last = 0;
    return {
        calls,
        START_GAP_MS: 5 * 60 * 1000,
        readSchedulesConfig: () => ({ schedules: over.policies }),
        readAutomation: () => ({ events: calls.events, lastHibernateKey: null }),
        readModeConfig: () => ({ mode: over.mode ? over.mode() : 'auto' }),
        setLastHibernateKey() {},
        recordEvent: (type, detail, dryRun) => calls.events.push({ at: new Date().toISOString(), type, detail, dryRun: !!dryRun }),
        byTime: (events) => events,
        resolveKioskStatus: (callback) => callback({ running: over.kioskUp === undefined ? true : over.kioskUp }),
        startKiosk: (callback) => { calls.kioskStarts++; callback({ success: true, message: 'Server started successfully' }); },
        noteStartAttempt: (at = Date.now()) => { last = at; calls.attempts.push(at); },
        lastStartAttempt: () => last
    };
}

// every day 08:00 to 18:00
const HOURS = { id: 1, is_active: true, action: 'active', schedule_type: 'daily', start_time: '08:00', end_time: '18:00', schedule_name: 'Opening hours' };
const at = (h, m = 0) => new Date(2026, 10, 18, h, m);

test('the scheduler records the switch to on hours once, and never on the first check after a start', () => {
    const control = fakeControl({ policies: [HOURS] });
    const scheduler = loadScheduler(control);
    scheduler.tick(at(9));
    assert.deepEqual(control.calls.events, [], 'the first check after a start is not a switch, even in on hours');
    scheduler.tick(at(19));
    scheduler.tick(at(19, 1));
    assert.deepEqual(control.calls.events.map((e) => e.type), ['off'], 'the switch to off hours is recorded once, as before');
    scheduler.tick(at(8));
    scheduler.tick(at(8, 1));
    scheduler.tick(at(8, 2));
    assert.deepEqual(control.calls.events.slice(1).map((e) => [e.type, e.detail]), [['on', 'on hours started: "Opening hours" is in force']], 'one line for the switch to on hours, none for the minutes after');
});

test('manual mode pauses the policies: no on-hours line while it is on, and none for the switch back', () => {
    let mode = 'manual';
    const control = fakeControl({ policies: [HOURS], mode: () => mode });
    const scheduler = loadScheduler(control);
    scheduler.tick(at(7));
    scheduler.tick(at(8));
    assert.deepEqual(control.calls.events, [], 'manual mode: nothing is recorded for the policies');
    mode = 'auto';
    scheduler.tick(at(8, 1));
    assert.deepEqual(control.calls.events, [], 'on hours had begun before the switch to automatic mode');
});

test('the first automatic kiosk start waits 90 seconds: startAll.js starts the kiosk server at the same moment', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: at(9).getTime() });
    const control = fakeControl({ policies: [HOURS], kioskUp: false });
    const scheduler = loadScheduler(control);
    const saved = process.env.KIOSK_AUTOMATION;
    process.env.KIOSK_AUTOMATION = 'on';
    try {
        scheduler.start();
    } finally {
        if (saved === undefined) delete process.env.KIOSK_AUTOMATION; else process.env.KIOSK_AUTOMATION = saved;
    }
    assert.equal(scheduler.STARTUP_GRACE_MS, 90 * 1000);
    assert.equal(control.calls.attempts.length, 1, 'start() marks the moment the kiosk server was started by startAll.js');
    t.mock.timers.tick(5000);     // the first check, 5 seconds after the start
    assert.equal(control.calls.kioskStarts, 0, 'the kiosk server does not answer yet, but it is not started a second time');
    t.mock.timers.tick(60000);    // the check at 65 seconds
    assert.equal(control.calls.kioskStarts, 0);
    t.mock.timers.tick(60000);    // the check at 125 seconds: the 90 seconds are over
    assert.equal(control.calls.kioskStarts, 1, 'a kiosk server that is still down after 90 seconds is started');
    assert.deepEqual(control.calls.events.map((e) => e.type), ['start', 'start-ok']);
});

test('the History list is kept in time order, also when a stop is written down later with its own time', () => {
    const control = require('../../backend/features/serverControl/control');
    const events = [
        { at: '2026-11-18T00:01:00.000Z', type: 'started' },
        { at: '2026-11-17T15:00:00.000Z', type: 'stopped' },      // written at the next start, with the time it happened
        { at: '2026-11-18T00:01:00.000Z', type: 'recovery' },     // the same moment as the start: stays after it
        { at: 'not a time', type: 'old-line' }
    ];
    assert.deepEqual(control.byTime(events).map((e) => e.type), ['old-line', 'stopped', 'started', 'recovery']);
    assert.equal(control.MAX_EVENTS, 500);
});

// ---------------------------------------------------------------- startAll.js, with stand-ins for the two servers
// Runs startAll.js in its own process. child_process.spawn gives back stand-in servers, and the stop note goes to a
// temp file. `act` is run once both servers are "started"; the wait before a restart only ends when `act` calls
// global.runTimers().
function runStartAll(act, args = []) {
    const noteFile = path.join(tmp, `note-${Math.random().toString(16).slice(2)}.json`);
    const script = `
        const { EventEmitter } = require('events');
        const childProcess = require('child_process');
        const servers = [];
        childProcess.spawn = (command, argv, options) => {
            const server = new EventEmitter();
            server.script = argv[0]; server.args = argv.slice(1); server.killed = false;
            server.kill = () => { server.killed = true; return true; };
            // a message of a server only arrives over the channel that startAll.js asks for
            const hear = server.on;
            server.on = (name, fn) => (name === 'message' && !options.stdio.includes('ipc') ? server : hear.call(server, name, fn));
            servers.push(server);
            return server;
        };
        // the note and the kiosk server's process id file go to temp files, and no real process is ever looked up
        const starter = require(${JSON.stringify(path.join(ROOT, 'backend', 'core', 'starter.js'))});
        const create = starter.createStarter;
        const waits = [];
        global.runTimers = () => waits.splice(0).forEach((wait) => wait.fn());
        const timers = {
            set: (fn, ms) => { const wait = { fn, ms }; waits.push(wait); return wait; },
            clear: (wait) => { if (waits.includes(wait)) waits.splice(waits.indexOf(wait), 1); }
        };
        starter.createStarter = (options) => create({ ...options, timers, noteFile: ${JSON.stringify(noteFile)}, pidFile: ${JSON.stringify(`${noteFile}.pid`)}, lookup: (target, callback) => callback(new Error('no lookup in this test')) });
        process.argv = [process.argv[0], ${JSON.stringify(path.join(ROOT, 'startAll.js'))}, ...${JSON.stringify(args)}];
        require(${JSON.stringify(path.join(ROOT, 'startAll.js'))});
        (${act.toString()})(servers);
        console.log('RESULT ' + JSON.stringify({ scripts: servers.map((s) => require('path').basename(s.script)), killed: servers.map((s) => s.killed), args: servers.map((s) => s.args) }));
        process.exit(0);
    `;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    const match = /RESULT (.+)/.exec(result.stdout || '');
    let note = null;
    try { note = JSON.parse(fs.readFileSync(noteFile, 'utf8')); } catch { /* no note */ }
    return { result: match ? JSON.parse(match[1]) : null, note, text: `${result.stdout}${result.stderr}` };
}

test('startAll.js: Ctrl+C and a closed window leave their own stop note, and both servers are stopped', () => {
    const ctrlC = runStartAll(() => process.emit('SIGINT'));
    assert.deepEqual(ctrlC.result, { scripts: ['server.js', 'kioskServer.js'], killed: [true, true], args: [[], []] }, ctrlC.text.slice(-400));
    assert.equal(ctrlC.note.reason, 'ctrl-c');
    const closed = runStartAll(() => process.emit('SIGHUP'));
    assert.deepEqual([closed.result.killed, closed.note.reason], [[true, true], 'window-closed'], closed.text.slice(-400));
});

test('startAll.js: a kiosk server that ends by itself leaves the admin server running, and nothing is noted yet', () => {
    const run = runStartAll((servers) => { servers[1].emit('message', 'answers'); servers[1].emit('exit', 1, null); });
    assert.deepEqual(run.result.killed, [false, false], run.text.slice(-400));
    assert.equal(run.note, null, 'the programs did not stop, so there is no stop note');
    assert.match(run.text, /Process ended: backend[\\/]kioskServer\.js \(code 1\)\. The admin server keeps running\./);
    // one that ends before it says that it answers is started again, whatever the admin server said
    const never = runStartAll((servers) => { servers[0].emit('message', 'answers'); servers[1].emit('exit', 1, null); global.runTimers(); });
    assert.deepEqual([never.result.scripts, never.result.killed], [['server.js', 'kioskServer.js', 'kioskServer.js'], [false, false, false]], never.text.slice(-400));
    // and the real kiosk server says it once its port is open
    const source = fs.readFileSync(path.join(ROOT, 'backend', 'kioskServer.js'), 'utf8');
    assert.match(source, /server\.listen\(PORT, host, \(\) => \{[^}]*\}[^}]*process\.send\('answers', \(\) => \{\}\);/);
    // a Ctrl+C later still stops the admin server and leaves its own reason
    const later = runStartAll((servers) => { servers[1].emit('exit', 1, null); process.emit('SIGINT'); });
    assert.deepEqual([later.result.killed[0], later.note.reason], [true, 'ctrl-c'], later.text.slice(-400));
});

test('startAll.js: an admin server that ends by itself is named in the note and started again; exit code 0 stops both', () => {
    const run = runStartAll((servers) => servers[0].emit('exit', 1, null));
    assert.deepEqual(run.result.killed, [false, false], `the kiosk server keeps running while startAll.js waits: ${run.text.slice(-400)}`);
    assert.deepEqual([run.note.reason, run.note.detail], ['child-exit', 'backend/server.js ended (code 1).']);
    assert.match(run.text, /Process ended: backend[\\/]server\.js \(code 1\)\. Starting it again in 3 seconds\./);
    const zero = runStartAll((servers) => servers[0].emit('exit', 0, null));
    assert.deepEqual(zero.result.killed, [false, true], zero.text.slice(-400));
    assert.match(zero.note.detail, /^backend\/server\.js ended \(code 0\), so startAll\.js stopped the other server too\.$/);
    // the Ctrl+C that follows a server's own end does not replace the first reason
    const both = runStartAll((servers) => { servers[0].emit('exit', 0, null); process.emit('SIGINT'); });
    assert.equal(both.note.reason, 'child-exit');
});

test('startAll.js: Ctrl+C prints plain lines and exits cleanly, even when the kiosk server ends first', () => {
    // the kiosk server has no Ctrl+C handler, so Windows ends it with 0xC000013A, sometimes before startAll.js sees
    // its own Ctrl+C
    const early = runStartAll((servers) => {
        servers[1].emit('exit', 3221225786, null);
        process.emit('SIGINT');
        servers[0].emit('exit', 0, null);
        console.log('EXITCODE ' + process.exitCode);
    });
    assert.equal(early.result.killed[0], true, `server.js is stopped too: ${early.text.slice(-400)}`);
    assert.equal(early.note.reason, 'ctrl-c', 'the History list says Ctrl+C, not that a server ended by itself');
    assert.match(early.text, /Stopping both servers\.\.\.\r?\nStopped backend[\\/]kioskServer\.js\r?\nStopped backend[\\/]server\.js/);
    assert.doesNotMatch(early.text, /Process ended|3221225786/);
    assert.match(early.text, /EXITCODE 0/);
    // a closed window ends the kiosk server with the same exit code: the note says the window was closed
    const closed = runStartAll((servers) => {
        servers[1].emit('exit', 3221225786, null);
        process.emit('SIGHUP');
        servers[0].emit('exit', 0, null);
    });
    assert.equal(closed.note.reason, 'window-closed', closed.text.slice(-400));
    assert.doesNotMatch(closed.text, /Process ended/);
    // the usual order: startAll.js sees Ctrl+C first and stops both servers
    const usual = runStartAll((servers) => {
        process.emit('SIGINT');
        servers[0].emit('exit', null, 'SIGTERM');
        servers[1].emit('exit', null, 'SIGTERM');
        console.log('EXITCODE ' + process.exitCode);
    });
    assert.match(usual.text, /Stopped backend[\\/]server\.js\r?\nStopped backend[\\/]kioskServer\.js/);
    assert.doesNotMatch(usual.text, /Process ended|SIGTERM/);
    assert.match(usual.text, /EXITCODE 0/);
    // an admin server that ends again right after its restart is not started a third time: startAll.js stops the
    // kiosk server too, shows the exit code and gives a failing exit code
    const crash = runStartAll((servers) => {
        servers[0].emit('exit', 1, null);
        global.runTimers();
        servers[2].emit('exit', 1, null);
        console.log('EXITCODE ' + process.exitCode);
    });
    assert.deepEqual(crash.result.scripts, ['server.js', 'kioskServer.js', 'server.js'], crash.text.slice(-600));
    assert.deepEqual(crash.result.killed, [false, true, false]);
    assert.match(crash.text, /Starting backend[\\/]server\.js again\./);
    assert.match(crash.text, /Process ended: backend[\\/]server\.js \(code 1\)\. It is not started again, because it ended within 60 seconds of its start 2 times in a row\. Stopping the kiosk server too\./);
    assert.match(crash.text, /EXITCODE 1/);
    assert.deepEqual([crash.note.reason, crash.note.restart], ['child-exit', null]);
    assert.equal(crash.note.after, 'startAll.js started it again once, then stopped both servers, because it ended within 60 seconds of its start 2 times in a row.');
});

test('startAll.js --logon tells the servers that Windows sign-in started them', () => {
    assert.deepEqual(runStartAll(() => {}, ['--logon']).result.args, [['--logon'], ['--logon']], 'both servers get --logon');
    const shortcut = fs.readFileSync(path.join(ROOT, 'scripts', 'install', 'install.ps1'), 'utf8');
    assert.match(shortcut, /\$link\.Arguments = "\/k title RP Xperience Centre Kiosk server & `"\$node`" `"\$start`" --logon"/, 'the logon shortcut of install.cmd passes --logon');
});
// <Jun Kai end>
