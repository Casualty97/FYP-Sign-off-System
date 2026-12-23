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

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
const failed = (message, code, more) => Object.assign(new Error(message), { code }, more);
const refused = () => failed('connect ECONNREFUSED 127.0.0.1:3306', 'ECONNREFUSED');
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };
const clock = (at) => new Date(at).toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' });
const day = (time) => `23 Dec 2026, ${time}`;
const FAULT = 'Fault: Database not answering';
const BACK = 'Fixed: Database answering again';
const back = (time) => `${BACK} (it was down from ${day(time)})`;

// One admin server on a fake PC, a check a minute. w.dbError fails every query, w.storeError only those of the incident
// tables, w.takes is how long the next of those takes, w.mailReady says whether the mail account works. restart() is a new
// server on the same files and tables, hold(word) keeps emails with that first word on their way until it is released.
function kiosk({ conf: changes = {}, services = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-outage-mail-'));
    const file = (name) => path.join(dir, name);
    const w = { now: START, dbError: null, storeError: null, addressError: null, mailReady: true, readyError: false, takes: 0, held: null, sent: [] };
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
        advisor: () => ({ sweep: async () => 0, getStatus: () => ({}) }), fixer: () => ({ sweep: async () => 0 }),
        now: () => new Date(w.now),
        faultMail: (theStore, current) => {
            mail = createFaultMail({
                store: theStore, settings: current, now: () => new Date(w.now),
                stateFile: () => file('mail.json'), recipientsFile: () => file('recipients.json'),
                recipients: async () => { if (w.dbError || w.addressError) throw w.dbError || w.addressError; return ['admin@example.com']; },
                ready: async () => { if (w.readyError) { w.readyError = false; throw new Error('the mail account could not be read'); } return w.mailReady; },
                send: async ({ subject, text }) => {
                    if (w.held && subject.startsWith(w.held.word)) await w.held.released;
                    w.sent.push({ at: w.now, subject, lines: text.split('\n\n').slice(0, -1) });
                    if (w.onSend) w.onSend();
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
            await k.down(90); // 9:09 to 10:38
            assert.deepEqual([k.outage().current.since, k.outage().current.failures], [START + 9 * MINUTE, 90], 'still the same outage');
            await k.run(30);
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

test('an outage within the hour is only mailed when it still lasts at the end of the hour', async () => {
    const first = [`9:10 am ${FAULT}`, `9:21 am ${back('9:09 am')}`];
    for (const [minutes, more] of [[20, []], [21, [`10:10 am ${FAULT}`, `10:21 am ${back('9:50 am')}`]]]) {
        await play({}, async (k) => {
            await k.down(2);
            await k.run(39);
            k.restart(); // the hour is kept over a restart
            await k.down(minutes); // from 9:50
            await k.run(90);
            assert.deepEqual(k.log(), [...first, ...more], `${minutes} minutes`);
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

test('while the mail account does not work: what each outage gets once it works again', async () => {
    const late = ' (sent late)';
    for (const [name, gap, minutes, wanted] of [
        ['a second one more than an hour later has its own email, the older one first', 70, 5, [back('9:09 am') + late, back('10:21 am') + late]],
        ['one that was over before the hour joins the email that waits', 20, 5, [`${BACK} (it was down 2 times since ${day('9:09 am')})${late}`]],
        ['one that lasted over the end of the hour is told, although its first email was held at first', 20, 45, [back('9:09 am') + late, back('9:31 am') + late]]
    ]) {
        await play({}, async (k) => {
            await k.down(2); // 9:09 and 9:10, mailed
            k.w.mailReady = false;
            await k.run(gap);
            await k.down(minutes);
            k.restart();
            await k.run(20);
            assert.equal(k.w.sent.length, 1, name);
            k.w.mailReady = true;
            await k.run(3);
            k.restart();
            await k.run(3);
            assert.deepEqual(k.w.sent.slice(1).map((m) => m.subject), wanted, name);
        });
    }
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
        const release = k.hold('Fixed');
        await k.run(12); // on its way since 10:19
        await k.down(5); // from 10:21
        assert.equal(k.w.sent.length, 1);
        k.w.dbError = refused();
        await release();
        await k.down(1);
        await k.run(12);
        assert.deepEqual(k.w.sent.map((m) => m.subject), [FAULT, back('9:09 am'), FAULT, back('10:21 am')]);
    });
    // two outages that end at the same answer, because the PC slept in between, while an email is on its way
    await play({}, async (k) => {
        await k.down(5);
        const release = k.hold('Fixed');
        await k.run(77); // until 10:30
        await k.down(3);
        k.w.now += 2 * HOUR;
        await k.down(8); // right after it wakes up, 5 minutes of failed checks do not count
        await k.run(1);
        await release();
        await k.run(12);
        assert.deepEqual(k.backs().map((m) => m.subject), [back('9:09 am'), back('10:31 am'), back('12:34 pm')]);
        assert.equal(k.backs()[1].lines[1], `The first check that failed was at ${day('10:31 am')} and the last one at ${day('10:33 am')} (Singapore time). When it came back after that is not known.`);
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
        await play({}, async (k) => {
            await k.down(5);
            k.w.storeError = error;
            await k.run(20);
            assert.equal(k.backs().length, ends ? 1 : 0, error.message);
            // an outage that cannot be saved is dropped, so the checks go on
            assert.equal(k.outage().current === null, ends, error.message);
        });
    }
    // the same for the address list, which is read right before the last email: with an answer the saved list is used
    for (const [answers, error] of [[true, failed('Unknown column', 'ER_BAD_FIELD_ERROR', { sqlState: '42S22' })], [false, failed('something odd')], [false, refused()]]) {
        await play({}, async (k) => {
            await k.down(5);
            k.w.addressError = error;
            await k.run(20);
            assert.equal(k.backs().length, answers ? 1 : 0, error.message);
        });
    }
});

test('an answer that took 20 minutes: the email does not say that the database answered when the question was asked', async () => {
    await play({}, async (k) => {
        await k.down(5); // 9:09 to 9:13
        k.w.takes = 20 * MINUTE;
        await k.run(15);
        assert.equal(k.backs()[0].lines[1], `The first check that failed was at ${day('9:09 am')} and the last one at ${day('9:13 am')} (Singapore time). When it came back after that is not known.`);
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

test('damaged emails in the state file are left out, and switching the fault emails off forgets the ones that wait', async () => {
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
        assert.deepEqual(await load([null, 'x', {}, { ...good, until: 'soon' }, { ...good, dueAt: null }, { since: good.since }, good]), [counted]);
        assert.deepEqual(await load('none'), []);
        assert.deepEqual(await load([{ ...good, first: 'x' }]), [`${BACK} (it was down 3 times since ${day('8:00 am')}) (sent late)`]);
        assert.deepEqual(await load([{ ...good, times: 'x', endKnown: undefined }]), [`${back('8:00 am')} (sent late)`]);
        assert.match(k.w.sent[0].lines[1], /When it came back after that is not known\./, 'an end that is not marked as known is not known');

        for (const primed of [true, false]) {
            k.conf.faultEmails = false;
            await load([good], { primed });
            k.conf.faultEmails = true;
            await k.run(1);
            assert.deepEqual(k.w.sent, [], `primed: ${primed}`);
        }
        // switched off while the first of two goes out: the second one is not sent
        k.w.onSend = () => { k.conf.faultEmails = false; };
        assert.deepEqual(await load([good, { ...good, since: START }]), [counted]);
    });
});

test('at most 5 last emails wait, and the same outage is never told twice', async () => {
    await play({}, async (k) => {
        const record = (hour) => ({ since: START - hour * HOUR, lastFailedAt: START - hour * HOUR, until: START - hour * HOUR + MINUTE, endKnown: true });
        for (let hour = 8; hour > 0; hour--) for (let twice = 0; twice < 2; twice++) k.mail().outageBack(record(hour));
        assert.deepEqual(k.saved().backs.map((one) => [(START - one.since) / HOUR, one.times]), [[5, 1], [4, 1], [3, 1], [2, 1], [1, 1]]);
        await k.run(11);
        assert.equal(k.w.sent.length, 5);
    });
    await play({}, async (k) => {
        await k.down(1);
        await k.run(15);
        assert.deepEqual([k.w.sent, k.outage()], [[], { current: null, finished: [] }], 'one failed check is no outage');
    });
});
// <Jun Kai end>
