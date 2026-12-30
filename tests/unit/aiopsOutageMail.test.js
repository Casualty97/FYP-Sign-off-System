// Owner: Role 3, Jun Kai.
// Unit tests for the emails about the database not answering, from the failed checks to the mail: the real check
// (backend/features/aiops/engine.js), the real outage counter (outage.js) and the real fault emails (faultMail.js) with
// a fake clock, a fake database and a fake mail service. The "Fault" email goes out at most once an hour, and the last
// one once the database has answered again for 10 minutes.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const { createRunner } = require('../../backend/features/aiops/engine');
const { createOutage } = require('../../backend/features/aiops/outage');
const { createRestarts } = require('../../backend/features/aiops/starterRestarts');
const { createPutBacks } = require('../../backend/features/aiops/updatePutBacks');
const { createFaultMail } = require('../../backend/features/aiops/faultMail');
const { createDatabaseWatch } = require('../../backend/features/maintenance/databaseWatch');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
const failed = (message, code, more) => Object.assign(new Error(message), { code }, more);
const refused = () => failed('connect ECONNREFUSED 127.0.0.1:3306', 'ECONNREFUSED');
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };
const clock = (at) => new Date(at).toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' });
const day = (time) => `23 Dec 2026, ${time}`;
const FAULT = 'Fault: Database not answering';
const BACK = 'Database answering again';
const back = (time) => `${BACK} (it was down from ${day(time)})`;

// One admin server on a fake PC, a check a minute. w.dbError fails every query, w.storeError only those of the incident
// tables, w.takes is how long the next of those takes, w.mailReady says whether the mail account works. restart() is a new
// server on the same files and tables, hold(word) keeps emails with that first word on their way until it is released.
function kiosk({ conf: changes = {}, services = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-outage-mail-'));
    const file = (name) => path.join(dir, name);
    const w = { now: START, dbError: null, storeError: null, addressError: null, mailReady: true, readyError: false, takes: 0, held: null, asked: 0, sent: [] };
    const conf = { ...structuredClone(settings.DEFAULTS), faultEmails: true, ...changes };
    conf.detectors.services.enabled = services;
    const memory = incidents.memoryStore();
    const store = new Proxy(memory, {
        get: (target, key) => (typeof target[key] !== 'function' ? target[key] : (...args) => {
            w.now += w.takes;
            w.takes = 0;
            const error = w.dbError || w.storeError;
            return error ? Promise.reject(error) : target[key](...args);
        })
    });
    let mail = null;
    const server = () => createRunner({
        db: () => ({ all: (sql, params, done) => (w.dbError ? done(w.dbError) : done(null, [])) }),
        store: () => store,
        recorder: () => ({ start() {}, runs: () => [], latest: () => null, getStatus: () => ({}) }),
        hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
        control: () => ({ readModeConfig: () => ({ mode: 'manual', kioskClosed: null }), readSchedulesConfig: () => ({ schedules: [] }) }),
        env: () => ({}), tabletNames: () => ({ all: () => ({}) }), settings: () => conf, audit: () => {}, files: () => [],
        outage: () => createOutage({ file: file('outage.json') }), restarts: () => createRestarts({ file: file('restarts.json') }),
        putBacks: () => createPutBacks({ file: file('putBacks.json') }), programmes: async () => [], localAiOn: () => false,
        advisor: () => ({ sweep: async () => 0, getStatus: () => ({}) }), fixer: () => ({ sweep: async () => 0 }), maintenance: () => ({ runs: [], outage: w.watch ? w.watch.outage() : null }),
        now: () => new Date(w.now),
        faultMail: (theStore, current) => {
            mail = createFaultMail({
                store: theStore, settings: current, now: () => new Date(w.now),
                stateFile: () => file('mail.json'), recipientsFile: () => file('recipients.json'),
                recipients: async () => { w.asked++; if (w.onAsk) w.onAsk(); if (w.dbError || w.addressError) throw w.dbError || w.addressError; return ['admin@example.com']; },
                ready: async () => { if (w.readyError) { w.readyError = false; throw new Error('the mail account could not be read'); } return w.mailReady; },
                send: async ({ subject, text }) => {
                    if (w.held && subject.startsWith(w.held.word)) await w.held.released;
                    if (w.refuse) return { success: false };
                    w.sent.push({ at: w.now, subject, lines: text.split('\n\n').slice(0, -1) });
                    return { success: true };
                }
            });
            return mail;
        }
    });
    let runner = server();
    const k = {
        w, conf, store: memory, file,
        mail: () => mail,
        restart() { runner = server(); },
        async run(minutes) {
            for (let i = 0; i < minutes; i++) {
                w.now += MINUTE;
                await runner.runNow().catch(() => {});
                await settle();
            }
        },
        // The same with the real question of databaseWatch.js beside the checks. away(ms since now) says whether the database is away.
        // The path check of this kiosk fails whenever the question tells it that the database is away
        async watched(minutes, away) {
            const from = w.now, end = from + minutes * MINUTE, look = async () => { w.dbError = away(w.now - from) ? refused() : null; await settle(); };
            let next = null, check = from + MINUTE;
            const watch = w.watch = createDatabaseWatch({
                ask: async () => (away(w.now - from) ? { answers: false, reason: 'ECONNREFUSED' } : { answers: true, ms: 3 }), now: () => w.now, clock: () => w.now, chance: () => 0.5,
                onDown: () => { if (away(w.now - from)) watch.pathFailed(); }, onBack: () => runner.runNow({ extra: true }).catch(() => {}), onAnswer: () => (runner.lookAgain() || Promise.resolve()).catch(() => {}),
                timers: { setTimeout: (run, ms) => { next = { run, at: w.now + ms }; return {}; }, clearTimeout() {} }
            });
            watch.start();
            while (Math.min(next.at, check) <= end) {
                w.now = Math.min(next.at, check);
                await look();
                if (w.now === check) { check += MINUTE; await runner.runNow().catch(() => {}); } else await next.run();
                await settle();
            }
            watch.stop();
            Object.assign(w, { now: end, dbError: null });
        },
        // that many failed checks; the next one after them finds the database answering
        async down(minutes) { w.dbError = refused(); await k.run(minutes); w.dbError = null; },
        hold(word) { let release; w.held = { word, released: new Promise((resolve) => { release = resolve; }) }; return async () => { w.held = null; release(); await settle(); }; },
        log: () => w.sent.map((m) => `${clock(m.at)} ${m.subject}`),
        backs: () => w.sent.filter((m) => m.subject.startsWith(BACK)),
        saved: () => JSON.parse(fs.readFileSync(file('mail.json'), 'utf8')),
        outage: () => JSON.parse(fs.readFileSync(file('outage.json'), 'utf8')),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
    };
    return k;
}

// a kiosk that has run until 9:08 am; the checks log their failures, and a test has no use for them
async function play(options, work) {
    const saved = { warn: console.warn, log: console.log, error: console.error };
    console.warn = console.log = console.error = () => {};
    const k = kiosk(options);
    try { await k.run(8); return await work(k); } finally { Object.assign(console, saved); k.cleanup(); }
}

test('90 minutes without the database: one email when it stops and one when it has answered for 10 minutes, whatever is switched on', async () => {
    for (const services of [true, false]) {
        await play({ services }, async (k) => {
            const { asked } = k.w;
            await k.down(90); // 9:09 to 10:38
            assert.deepEqual([k.outage().current.since, k.outage().current.failures], [START + 9 * MINUTE, 90], 'still the same outage');
            await k.run(10);
            assert.equal(k.w.asked, asked, 'nothing is asked before the last email is due');
            await k.run(20);
            assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `10:49 am ${back('9:09 am')}`], `Services detector on: ${services}`);
            assert.match(k.w.sent[0].lines[1], /has not reached the MySQL database since 23 Dec 2026, 9:09 am \(Singapore time\)\./);
            assert.deepEqual(k.w.sent[1].lines, [
                'The database is answering again.',
                `It was not answering from ${day('9:09 am')} to ${day('10:39 am')} (Singapore time), 1 hour 30 min.`,
                'The app has no fix that starts the database, so it cannot say what brought it back. It does not know whether somebody did something on the PC. Please check that the kiosk works.'
            ]);
        });
    }
    const { FIXES } = require('../../backend/features/aiops/fixes');
    assert.equal(Object.values(FIXES).some((fix) => fix.appliesTo({ detector: 'services', kind: 'down', subject: 'database' })), false, 'there is still no fix for the database');
});

// a pause of the checks: the PC sleeps for that long, or the admin server is off and then started again
const paused = (k, minutes, restart) => { k.w.now += (minutes - 1) * MINUTE; if (restart) k.restart(); };
const PAUSE = '(for example the PC slept or the admin server was off)';

test('one outage in which the checks paused: one "Fault" email, and a last one that counts one outage and gives no length', async () => {
    const story = (...more) => `The first check that failed was at ${day('9:09 am')} (Singapore time). ${more.join(' ')}`;
    const between = (from, to) => `Between ${day(from)} and ${day(to)} the checks paused ${PAUSE}, and after that it still did not answer.`;
    const stillDown = `The checks paused 2 times after that ${PAUSE}, and each time they went on it still did not answer.`;
    const again = (time) => `It answered again at ${day(time)}.`;
    for (const [name, work, at, wanted] of [
        ['a sleep', async (k) => { paused(k, 8); await k.down(15); }, '9:45 am', story(between('9:12 am', '9:20 am'), again('9:35 am'))],
        ['a server that was off', async (k) => { paused(k, 8, true); await k.down(15); await k.run(3); k.restart(); }, '9:45 am', story(between('9:12 am', '9:20 am'), again('9:35 am'))],
        ['over the hour in which a "Fault" email holds the next one', async (k) => { paused(k, 120); await k.down(90); }, '12:52 pm', story(between('9:12 am', '11:12 am'), again('12:42 pm'))],
        ['two pauses', async (k) => { paused(k, 8); await k.down(7); paused(k, 10); await k.down(7); }, '9:53 am', story(stillDown, again('9:43 am'))],
        ['a pause before the answer too', async (k) => { paused(k, 8); await k.down(7); paused(k, 10); }, '9:46 am', story(between('9:12 am', '9:20 am'), `The last failed check on record was at ${day('9:26 am')}. When it came back after that is not known.`)],
        ['a short time awake between two pauses is not on record', async (k) => { paused(k, 8); await k.down(3); paused(k, 18); await k.down(7); }, '9:57 am', story(between('9:12 am', '9:40 am'), again('9:47 am'))],
        ['and neither is one before the answer', async (k) => { paused(k, 8); await k.down(4); }, '9:34 am', `The first check that failed was at ${day('9:09 am')} and the last one on record at ${day('9:12 am')} (Singapore time). When it came back after that is not known.`],
        ['the clock went back in the pause', async (k) => { k.w.now -= 60 * MINUTE; await k.down(12); }, '8:35 am', `The first check that failed was at ${day('9:09 am')} (Singapore time). The PC's clock went back after that, so how long it was not answering is not known.`]
    ]) {
        await play({}, async (k) => {
            await k.down(4); // 9:09 to 9:12
            await work(k);
            await k.run(30);
            assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `${at} ${back('9:09 am')}`], name);
            assert.equal(k.w.sent[1].lines[1], wanted, name);
        });
    }
});

test('a database that answered between two outages: they stay two, also when nobody saw when the first one ended', async () => {
    for (const [name, work] of [
        ['a later outage', async () => {}],
        ['the state file of an older version', async (k) => {
            const saved = k.saved();
            delete saved.backs[0].heardAt;
            fs.writeFileSync(k.file('mail.json'), JSON.stringify(saved));
            k.restart();
            await k.run(1);
        }],
        ...[60, 10].map((minutes) => [`the clock is set back ${minutes} minutes before the second one`, async (k) => { k.w.now -= minutes * MINUTE; k.restart(); await k.run(1); }])
    ]) {
        await play({}, async (k) => {
            await k.down(4); // 9:09 to 9:12
            paused(k, 20);
            await k.run(2); // it answers at 9:32
            await work(k);
            await k.down(7);
            const from = k.w.now - 6 * MINUTE;
            await k.run(30);
            assert.deepEqual(k.backs().map((m) => m.subject), [`${BACK} (it was down 2 times since ${day('9:09 am')})`], name);
            assert.equal(k.backs()[0].lines[1], `It was not answering from ${day(clock(from))} to ${day(clock(from + 7 * MINUTE))} (Singapore time), 7 minutes. The checks counted 2 outages since ${day('9:09 am')}, and this was the last one.`, name);
        });
    }
    // the end of the first one was seen, and right after it the clock went back: the second one seems to begin before it
    await play({}, async (k) => {
        await k.down(4); // 9:09 to 9:12
        await k.run(1);
        k.w.now -= HOUR;
        await k.down(60); // from 8:14
        await k.run(30);
        assert.deepEqual(k.backs().map((m) => m.subject), [`${BACK} (it was down 2 times since ${day('9:09 am')})`]);
    });
    // a check that was only held (core/readGuard.js) found the database answering, so no pause is told between the two
    await play({}, async (k) => {
        await k.down(4); // 9:09 to 9:12
        k.w.dbError = failed('stand in: a table is locked', undefined, { held: true });
        await k.run(2); // 9:13 and 9:14
        await k.down(4); // 9:15 to 9:18
        await k.run(30);
        assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `9:29 am ${BACK} (it was down 2 times since ${day('9:09 am')})`]);
        assert.equal(k.w.sent[1].lines[1], `It was not answering from ${day('9:15 am')} to ${day('9:19 am')} (Singapore time), 4 minutes. The checks counted 2 outages since ${day('9:09 am')}, and this was the last one.`);
    });
    // an outage that was over joins one with a pause: 2 outages, and the last one has the pause
    await play({}, async (k) => {
        await k.down(3); // 9:09 to 9:11
        await k.run(2);
        await k.down(4); // 9:14 to 9:17
        paused(k, 8);
        await k.down(7); // 9:25 to 9:31
        await k.run(20);
        assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `9:42 am ${BACK} (it was down 2 times since ${day('9:09 am')})`]);
        assert.match(k.w.sent[1].lines[1], /^The first check that failed was at 23 Dec 2026, 9:14 am .* It answered again at 23 Dec 2026, 9:32 am\. The checks counted 2 outages since 23 Dec 2026, 9:09 am, and this was the last one\.$/);
    });
});

test('the "Fault" email of an outage in which the checks paused names its first failed check, and the next outage names its own', async () => {
    const since = (mail) => mail.lines[1].match(/since (.*?) \(Singapore time\)/)[1];
    await play({}, async (k) => {
        k.w.mailReady = false;
        await k.down(4); // 9:09 to 9:12
        paused(k, 8, true);
        k.w.mailReady = true;
        await k.down(7);
        assert.deepEqual([k.log(), since(k.w.sent[0])], [[`9:24 am ${FAULT}`], day('9:09 am')]);
    });
    // it began within an hour of the last email, and went on more than an hour after it
    await play({}, async (k) => {
        await k.down(3);
        await k.run(20); // mailed at 9:22
        k.w.mailReady = false;
        await k.down(4); // from 9:32
        paused(k, 120);
        k.w.mailReady = true;
        await k.down(8);
        assert.equal(since(k.w.sent[2]), day('9:32 am'));
        assert.equal(k.w.sent[2].lines[2], `The email of ${day('9:22 am')} said that the database was answering again. It has stopped again.`);
    });
    // an outage within an hour of the last "Fault" email, which waits for the end of that hour over a restart
    await play({}, async (k) => {
        await k.down(3); // 9:09 to 9:11
        await k.run(2);
        await k.down(4); // 9:14 to 9:17
        paused(k, 20, true);
        await k.down(60);
        assert.deepEqual([k.log(), since(k.w.sent[1])], [[`9:10 am ${FAULT}`, `10:10 am ${FAULT}`], day('9:14 am')]);
    });
    // the database answered while the fault emails were off, and is down again when they are switched on
    await play({}, async (k) => {
        await k.down(4);
        k.conf.faultEmails = false;
        await k.run(70);
        await k.down(1); // 10:23
        k.conf.faultEmails = true;
        await k.down(3);
        assert.deepEqual([k.log(), since(k.w.sent[1])], [[`9:10 am ${FAULT}`, `10:24 am ${FAULT}`], day('10:23 am')]);
    });
    // the state file of an older version, whose last outage has its last email
    await play({}, async (k) => {
        fs.writeFileSync(k.file('mail.json'), JSON.stringify({ ...k.saved(), outage: { since: START - 5 * HOUR, down: true, back: true, again: false }, ended: { 'services:down:database': START - 4 * HOUR } }));
        k.restart();
        await k.down(8); // from 9:09
        assert.equal(since(k.w.sent[0]), day('9:09 am'));
    });
    // the count of the outage is lost in the pause, so its end is never told. The database answered, so the next one is new
    await play({}, async (k) => {
        await k.down(4);
        fs.rmSync(k.file('outage.json'));
        paused(k, 8, true);
        await k.run(60);
        k.restart();
        await k.down(8); // from 10:20
        assert.deepEqual([k.log(), since(k.w.sent[1])], [[`9:10 am ${FAULT}`, `10:24 am ${FAULT}`], day('10:20 am')]);
    });
});

test('an outage soon after the last email is mailed as soon as it counts, and its own last email waits for a quiet hour', async () => {
    const first = [`9:10 am ${FAULT}`, `9:21 am ${back('9:09 am')}`];
    // a restart keeps what was sent. After one an outage counts from its 5th minute on
    for (const [restart, minutes, counted, over] of [[false, 2, '9:51 am', '10:52 am'], [false, 20, '9:51 am', '11:10 am'], [true, 20, '9:54 am', '11:10 am']]) {
        await play({}, async (k) => {
            await k.down(2);
            await k.run(39);
            if (restart) k.restart();
            await k.down(minutes); // from 9:50
            await k.run(90);
            assert.deepEqual(k.log(), [...first, `${counted} ${FAULT}`, `${over} ${back('9:50 am')}`], `${minutes} minutes`);
            assert.equal(k.w.sent[2].lines[2], `The email of ${day('9:21 am')} said that the database was answering again. It has stopped again.`);
            assert.match(k.w.sent[2].lines[3], /once it has answered again for about an hour\.$/);
            assert.match(k.w.sent[0].lines[2], /once it has answered again for about 10 minutes\.$/);
        });
    }
});

test('a database that comes and goes: a "Fault" email an hour, and one last email that counts the outages', async () => {
    await play({}, async (k) => {
        for (let i = 0; i < 30; i++) { await k.down(2); await k.run(1); } // the last one from 10:36 to 10:38
        await k.run(4);
        k.restart();
        await k.run(30);
        assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `10:10 am ${FAULT}`, `10:48 am ${BACK} (it was down 30 times since ${day('9:09 am')})`]);
        assert.equal(k.w.sent[2].lines[1], `It was not answering from ${day('10:36 am')} to ${day('10:38 am')} (Singapore time), 2 minutes. The checks counted 30 outages since ${day('9:09 am')}, and this was the last one.`);
    });
});

test('a database that is away at every regular check for 10 minutes and for 4 hours: one "Fault" email, a last one with the real beginning, and an incident with the whole length', async () => {
    for (const [minutes, until, length] of [[10, '9:18 am', '10 minutes'], [240, '1:08 pm', '4 hours']]) {
        await play({}, async (k) => {
            const from = 55000, end = from + minutes * MINUTE; // 6 seconds away and 4 seconds back, from 5 seconds before a check on
            await k.watched(minutes + 25, (ms) => ms >= from && ms < end && (ms - from) % 10000 < 6000);
            assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, `${BACK} (it was down from ${day('9:08 am')})`], `${minutes} minutes`);
            assert.match(k.w.sent[0].lines[1], /has not reached the MySQL database since 23 Dec 2026, 9:08 am /);
            assert.equal(k.w.sent[1].lines[1], `It was not answering from ${day('9:08 am')} to ${day(until)} (Singapore time), ${length}.`);
            const rows = await k.store.list({ status: 'all' });
            assert.deepEqual(rows.map((row) => [row.title, row.status, row.evidence.times > minutes * 5.7]), [[`Database came and went for ${length}`, 'resolved', true]]);
        });
    }
});

test('while the mail account does not work: what each outage gets once it works again', async () => {
    const late = ' (sent late)';
    const both = `${BACK} (it was down 2 times since ${day('9:09 am')})`;
    for (const [name, gap, minutes, wait, wanted] of [
        ['a second one more than an hour later joins the email that waits', 70, 5, 20, [both + late]],
        ['so does one that was over before the hour', 20, 5, 20, [both + late]],
        ['and one that lasted over the end of the hour', 20, 45, 20, [both + late]],
        ['the 10 minutes start again with the last outage', 70, 5, 6, [both]]
    ]) {
        await play({}, async (k) => {
            await k.down(2); // 9:09 and 9:10, mailed
            k.w.mailReady = false;
            await k.run(gap);
            await k.down(minutes);
            if (wait > 10) k.restart(); // joined with and without a restart
            await k.run(wait);
            k.w.mailReady = true;
            await k.run(3);
            assert.equal(k.w.sent.length, wait < 10 ? 1 : 2, name);
            k.restart();
            await k.run(3);
            assert.deepEqual(k.w.sent.slice(1).map((m) => m.subject), wanted, name);
        });
    }
});

test('a first email that could not go out is tried at every check and goes out once, also over a restart', async () => {
    await play({}, async (k) => {
        k.w.mailReady = false;
        await k.down(5);
        k.w.mailReady = true;
        await k.down(5);
        k.restart();
        await k.down(80); // the hour is over in it, and it is the same outage
        await k.run(15);
        assert.deepEqual(k.log(), [`9:14 am ${FAULT}`, `10:49 am ${back('9:09 am')}`]);
    });
});

test('the last email is dropped after a day, and not one check sooner', async () => {
    for (const [minutes, wanted] of [[24 * 60, 1], [24 * 60 + 1, 0]]) {
        await play({}, async (k) => {
            await k.down(3);
            k.w.mailReady = false;
            await k.run(11); // due now
            k.w.now += (minutes - 1) * MINUTE;
            k.w.mailReady = true;
            await k.run(2);
            assert.equal(k.backs().length, wanted, `${minutes} minutes after it was due`);
            assert.deepEqual(k.saved().backs, []);
            await k.down(8); // the checks give MySQL 5 minutes after the jump
            assert.equal(/said that the database was answering again/.test(k.w.sent[k.w.sent.length - 1].lines.join(' ')), wanted === 1, 'only an email that went out is named');
        });
    }
});

test('a slow mail server: no email goes out twice, and never an older "answering again" after a newer "not answering"', async () => {
    await play({}, async (k) => {
        const release = k.hold('Fault');
        await k.down(4);
        await k.run(12); // the last email is due, but the first one is still on its way
        assert.deepEqual(k.log(), []);
        await release();
        await k.run(2);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, back('9:09 am')]);
    });
    await play({}, async (k) => {
        await k.down(60); // 9:09 to 10:08
        const release = k.hold('Database');
        await k.run(12); // on its way since 10:19
        await k.down(5); // from 10:21
        assert.equal(k.w.sent.length, 1);
        k.w.dbError = refused();
        await release();
        await k.down(1);
        await k.run(62); // it stopped again before the older email arrived, so the next last one waits for an hour
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, back('9:09 am'), FAULT, back('10:21 am')]);
    });
});

test('an outage that ends while an older last email is on its way gets its own, 10 minutes later, also when the older one fails', async () => {
    await play({}, async (k) => {
        await k.down(60); // 9:09 to 10:08
        let release = k.hold('Database');
        await k.run(12); // on its way since 10:19
        await k.down(3); // from 10:21
        await k.run(1);
        k.w.refuse = true; // the older one does not reach anybody
        await release();
        await k.run(15);
        k.w.refuse = false;
        release = k.hold('Database');
        await k.run(1); // both are due now, and a third outage ends while the older one is on its way
        await k.down(3); // from 10:41
        await release();
        assert.equal(k.backs().length, 1, 'the newer one does not go out in it');
        await k.run(12);
        assert.deepEqual(k.backs().map((m) => m.subject), [`${back('9:09 am')} (sent late)`, `${BACK} (it was down 2 times since ${day('10:21 am')})`]);
    });
    // the older one goes out before the checks know that the newer outage is over
    await play({}, async (k) => {
        await k.down(60); // 9:09 to 10:08
        await k.run(3);
        const { asked } = k.w;
        await k.down(10); // 10:12 to 10:21, mailed at 10:13
        assert.equal(k.w.asked, asked, 'a database that is down is not asked');
        k.w.storeError = failed('something odd'); // proves nothing, but the address list can be read
        await k.run(5);
        assert.deepEqual(k.backs().map((m) => m.subject), [back('9:09 am')]);
        k.w.storeError = null;
        await k.run(46);
        assert.deepEqual(k.backs().map((m) => m.subject), [back('9:09 am')], 'two emails in this hour, and the third is kept for a new outage');
        await k.run(2); // the first of them went out at 10:13
        assert.deepEqual(k.backs().map((m) => m.subject), [back('9:09 am'), back('10:12 am')]);
    });
});

test('with the detection switched off: no new "Fault" email, the end of a mailed outage is told, and only while the database answers', async () => {
    await play({}, async (k) => {
        await k.down(10);
        k.conf.enabled = false;
        await k.down(30);
        assert.equal(k.outage().current.failures, 40, 'the same outage');
        await k.run(5);
        await k.down(7); // nothing counts this one, and the last email falls due in it
        assert.deepEqual(k.log(), [`9:10 am ${FAULT}`]);
        await k.run(1);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, back('9:09 am')]);
        assert.deepEqual(await k.store.list({ status: 'all' }), [], 'nothing is saved while the detection is off');
    });
    await play({}, async (k) => {
        k.w.mailReady = false;
        await k.down(5);
        k.conf.enabled = false;
        k.w.mailReady = true;
        await k.down(5);
        assert.deepEqual([k.outage().current.failures, k.w.sent], [10, []]);
    });
    await play({ conf: { enabled: false } }, async (k) => {
        await k.down(90); // the hourly clean up fails in it, which is one failed check and no outage
        await k.run(15);
        assert.deepEqual([k.w.sent, k.outage()], [[], { current: null, finished: [] }]);
    });
});

test('a clock that is set back: in the outage no length is given, in the wait the 10 minutes start again, and the hour holds nothing', async () => {
    await play({}, async (k) => {
        await k.down(5);
        k.w.now -= HOUR; // 8:13 am
        await k.down(10);
        await k.run(15);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, back('9:09 am')]);
        assert.equal(k.w.sent[1].lines[1], `The first check that failed was at ${day('9:09 am')} (Singapore time). The PC's clock went back after that, so how long it was not answering is not known.`);
    });
    await play({}, async (k) => {
        await k.down(3);
        await k.run(5);
        k.w.now -= 3 * HOUR; // 6:16 am
        k.restart();
        await k.run(14);
        await k.down(3); // from 6:31
        assert.deepEqual(k.log(), [`9:10 am ${FAULT}`, `6:27 am ${back('9:09 am')}`, `6:32 am ${FAULT}`]);
    });
});

test('only an answer of the database ends an outage: an error MySQL sends is one, also while a table stays broken', async () => {
    for (const [ends, error] of [
        [true, failed("Table 'incidents' doesn't exist", 'ER_NO_SUCH_TABLE', { sqlState: '42S02' })],
        [true, failed("Table 'incidents' doesn't exist in engine", 'ER_NO_SUCH_TABLE_IN_ENGINE', { sqlState: '42S02' })],
        [false, failed('Access denied for user', 'ER_ACCESS_DENIED_ERROR', { sqlState: '28000', fatal: true })],
        [false, failed('something odd')]
    ]) {
        for (const services of [true, false]) {
            await play({ services }, async (k) => {
                await k.down(5);
                k.w.storeError = error;
                await k.run(20);
                // an outage that cannot be saved is dropped, so the checks go on
                const { current } = k.outage();
                assert.deepEqual([k.backs().length, current && current.since], ends ? [1, null] : [0, START + 9 * MINUTE], error.message);
            });
        }
    }
    // the same for the address list, which is read right before the last email: with an answer the saved list is used
    for (const [answers, error] of [
        [true, failed('Unknown column', 'ER_BAD_FIELD_ERROR', { sqlState: '42S22' })], [false, failed('something odd')], [false, refused()],
        [false, failed('Server shutdown in progress', 'ER_SERVER_SHUTDOWN', { sqlState: '08S01', fatal: true })]
    ]) {
        await play({}, async (k) => {
            await k.down(5);
            k.w.addressError = error;
            const said = [];
            console.warn = (line) => said.push(line);
            await k.run(20);
            assert.deepEqual([k.backs().length, said], [answers ? 1 : 0, []], error.message);
        });
    }
});

test('an answer that took 20 minutes: the email does not say that the database answered when the question was asked', async () => {
    await play({}, async (k) => {
        await k.down(5); // 9:09 to 9:13
        k.w.takes = 20 * MINUTE;
        await k.run(15);
        assert.equal(k.backs()[0].lines[1], `The first check that failed was at ${day('9:09 am')} and the last one on record at ${day('9:13 am')} (Singapore time). When it came back after that is not known.`);
    });
});

test('a last email that cannot be tried never holds the email of another fault, and is tried again', async () => {
    await play({}, async (k) => {
        await k.down(3);
        await k.run(10);
        const at = new Date(k.w.now + MINUTE).toISOString();
        const id = await k.store.insert({ fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, status: 'open', opened_at: at, last_seen_at: at, occurrences: 1 });
        await k.store.addEvent(id, 'opened', {}, at);
        k.w.readyError = true; // the first question about the mail account fails
        await k.run(1);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, 'Fault: Kiosk server down']);
        await k.run(1);
        assert.equal(k.backs().length, 1);
    });
});

test('damaged emails in the state file are left out, and the ones that wait go out after the fault emails are switched on again', async () => {
    await play({}, async (k) => {
        const saved = k.saved();
        const good = { since: START - HOUR, until: START - HOUR + 5 * MINUTE, endKnown: true, dueAt: START, first: START - 2 * HOUR, times: 3 };
        const load = async (backs, more = {}) => {
            fs.writeFileSync(k.file('mail.json'), JSON.stringify({ ...saved, backs, ...more }));
            k.w.sent = [];
            k.restart();
            await k.run(1);
            return k.w.sent.map((m) => m.subject);
        };
        const counted = `${BACK} (it was down 3 times since ${day('7:00 am')}) (sent late)`;
        assert.deepEqual(await load([null, 'x', {}, ...Object.keys(good).filter((key) => key !== 'endKnown').map((key) => ({ ...good, [key]: 'x' })), ...['x', [null], [[1]], [[1, 'x']]].map((pauses) => ({ ...good, pauses })), good]), [counted]);
        assert.deepEqual(k.saved().backs, [], 'the damaged ones do not stay in the list');
        await load('none');
        await k.down(8); // 5 minutes after a start do not count
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT], 'a damaged list does not stop the emails');
        await k.run(1);
        await load([{ ...good, endKnown: undefined }]);
        assert.match(k.w.sent[0].lines[1], /When it came back after that is not known\./, 'an end that is not marked as known is not known');

        for (const primed of [true, false]) {
            k.conf.faultEmails = false;
            await load([good], { primed });
            assert.deepEqual(k.w.sent, [], `primed: ${primed}`);
            k.conf.faultEmails = true;
            await k.run(1);
            assert.deepEqual(k.w.sent.map((m) => m.subject), [counted], `primed: ${primed}`);
        }
    });
});

test('one failed check is no outage, and an outage that ends while the address list is read joins the email', async () => {
    await play({}, async (k) => {
        await k.down(3); // 9:09 to 9:11
        await k.run(10);
        k.w.onAsk = () => { k.w.onAsk = null; k.mail().outageBack({ since: k.w.now, lastFailedAt: k.w.now, until: k.w.now }); }; // at 9:22
        await k.run(10);
        assert.equal(k.backs().length, 0);
        await k.run(1);
        assert.deepEqual(k.backs().map((m) => m.subject), [`${BACK} (it was down 2 times since ${day('9:09 am')})`]);
    });
    await play({}, async (k) => {
        await k.down(1);
        await k.run(15);
        assert.deepEqual([k.w.sent, k.outage()], [[], { current: null, finished: [] }]);
    });
});

test('an outage that comes back every 15 minutes: the newest email never says "Fixed" once a new outage counts, and at most 3 go out in an hour', async () => {
    await play({}, async (k) => {
        let wrong = 0;
        for (let i = 0; i < 20; i++) {
            await k.down(3);
            if (k.w.sent[k.w.sent.length - 1].subject !== FAULT) wrong++;
            await k.run(12);
        }
        assert.equal(wrong, 0, 'checks that failed while the newest email said "Fixed"');
        const at = k.w.sent.map((m) => m.at);
        assert.ok(at.every((from) => at.filter((t) => t >= from && t - from < HOUR).length <= 3), k.log().join(' | '));
        await k.run(60);
        const log = k.log();
        assert.deepEqual([log.length, log.slice(0, 4)], [8, [`9:10 am ${FAULT}`, `9:22 am ${back('9:09 am')}`, `9:25 am ${FAULT}`, `10:25 am ${FAULT}`]]);
        // 9:24 am to 1:54 pm: 19 outages, and every one is in the last email
        assert.equal(log[7], `2:57 pm ${BACK} (it was down 19 times since ${day('9:24 am')})`);
    });
});

test('fault emails switched off during an outage: its last email goes out once they are on again, and an outage nobody read about sends nothing', async () => {
    for (const [name, mailedFirst, wanted] of [['mailed before', true, [FAULT, `${back('9:09 am')} (sent late)`]], ['not mailed', false, []]]) {
        await play({}, async (k) => {
            k.conf.faultEmails = mailedFirst;
            await k.down(5);
            k.conf.faultEmails = false;
            await k.down(5);
            await k.run(20);
            await k.down(3); // while they are off, from 9:39
            await k.run(20);
            assert.equal(k.w.sent.length, mailedFirst ? 1 : 0, name);
            k.restart();
            k.conf.faultEmails = true;
            await k.run(5);
            const subjects = k.w.sent.map((m) => m.subject);
            assert.deepEqual(subjects, mailedFirst ? [FAULT, `${BACK} (it was down 2 times since ${day('9:09 am')}) (sent late)`] : wanted, name);
        });
    }
});

test('an older last email that goes out while a newer outage still runs: the next failed check mails the outage again', async () => {
    await play({}, async (k) => {
        await k.down(60); // 9:09 to 10:08
        await k.run(3);
        await k.down(10); // from 10:12, mailed at 10:13
        k.w.storeError = failed('something odd'); // proves nothing, but the address list can be read
        await k.run(2);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, FAULT, back('9:09 am')]);
        k.w.storeError = null;
        await k.down(5);
        assert.deepEqual(k.w.sent.slice(3).map((m) => m.subject), [FAULT], 'the same outage, but the newest email said that the database answers');
        assert.match(k.w.sent[3].lines[1], /has not reached the MySQL database since 23 Dec 2026, 10:12 am/);
        await k.run(75);
        assert.deepEqual(k.w.sent.slice(4).map((m) => m.subject), [back('10:12 am')]);
    });
});

test('a quiet hour stays an hour when another outage joins it, when the clock is set back and over a restart', async () => {
    for (const [name, change, wanted] of [
        ['nothing else', async () => {}, '10:26 am'],
        ['an outage that joins it, at 9:46 and 9:47', async (k) => { await k.down(2); k.restart(); }, '10:48 am'],
        ['the clock goes back 3 hours, to 6:45', async (k) => { k.w.now -= 3 * HOUR; }, '7:46 am']
    ]) {
        await play({}, async (k) => {
            await k.down(2);
            await k.run(12); // the last email at 9:21
            await k.down(3); // 9:23 to 9:25
            await k.run(20); // 9:45
            await change(k);
            await k.run(70);
            assert.deepEqual(k.backs().slice(1).map((m) => clock(m.at)), [wanted], name);
        });
    }
});
// <Jun Kai end>
