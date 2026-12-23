// Owner: Role 3, Jun Kai.
// Unit tests for the emails about the database not answering, from the failed checks to the mail: the real check
// (backend/features/aiops/engine.js), the real outage counter (outage.js) and the real fault emails (faultMail.js) with
// a fake clock, a fake database and a fake mail service. One outage gives one "Fault" email and one "answering again"
// email, and the second one only goes out once a query has succeeded.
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
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });
const failed = (message, code, more) => Object.assign(new Error(message), { code }, more);
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };

// One admin server on a fake PC, a check a minute. w.dbError fails every query, w.storeError only those of the incident
// tables, w.takes is how long the next of those takes, w.mailReady says whether the mail account works. restart() is a new
// server on the same files and tables.
function kiosk({ conf: changes = {}, services = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-outage-mail-'));
    const file = (name) => path.join(dir, name);
    const w = { now: START, dbError: null, storeError: null, mailReady: true, takes: 0, sent: [], queries: 0 };
    const conf = { ...structuredClone(settings.DEFAULTS), faultEmails: true, ...changes };
    conf.detectors.services.enabled = services;
    const memory = incidents.memoryStore();
    const store = new Proxy(memory, {
        get: (target, key) => (typeof target[key] !== 'function' ? target[key] : (...args) => {
            w.queries++;
            w.now += w.takes;
            w.takes = 0;
            const error = w.dbError || w.storeError;
            return error ? Promise.reject(error) : target[key](...args);
        })
    });
    let mail = null;
    const server = () => createRunner({
        db: () => ({ all: (sql, params, done) => { w.queries++; return w.dbError ? done(w.dbError) : done(null, []); } }),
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
                recipients: async () => { w.queries++; if (w.dbError) throw w.dbError; return ['admin@example.com']; },
                ready: async () => { if (w.readyError) { w.readyError = false; throw new Error('the mail account could not be read'); } return w.mailReady; },
                send: async (message) => { if (w.hold && message.subject.startsWith('Fixed')) await w.hold; w.sent.push({ at: w.now, subject: message.subject, text: message.text }); if (w.onSend) w.onSend(); return { success: true }; }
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
        subjects: (start) => w.sent.filter((m) => m.subject.startsWith(start)),
        outage: () => JSON.parse(fs.readFileSync(file('outage.json'), 'utf8')),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
    };
    return k;
}

// the checks log their failures; a test has no use for them
async function quietly(k, work) {
    const saved = { warn: console.warn, log: console.log, error: console.error };
    console.warn = console.log = console.error = () => {};
    try { return await work(k); } finally { Object.assign(console, saved); k.cleanup(); }
}
const story = (k) => k.w.sent.map((m) => [m.subject, (m.text.match(/not answering from .*\./) || m.text.match(/since .*?\(Singapore time\)\./) || [''])[0]]);

test('40 minutes without the database give one email when it stops and one when it answers, whatever is switched on', async () => {
    for (const [name, options] of [['the Services detector on', {}], ['the Services detector off', { services: false }]]) {
        await quietly(kiosk(options), async (k) => {
            await k.run(8);
            k.w.dbError = refused();
            await k.run(40); // 9:09 to 9:48
            assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering'], `${name}: while it is down`);
            assert.equal(k.outage().current.since, START + 9 * MINUTE, `${name}: still the same outage`);
            assert.equal(k.outage().current.failures, 40);
            k.w.dbError = null;
            await k.run(30);
            assert.deepEqual(story(k), [
                ['Fault: Database not answering', 'since 23 Dec 2026, 9:09 am (Singapore time).'],
                ['Fixed: Database answering again', 'not answering from 23 Dec 2026, 9:09 am to 23 Dec 2026, 9:49 am (Singapore time), 40 minutes.']
            ], name);
        });
    }
});

test('the detection switched off in the middle of an outage: still one outage, and its end is a query that succeeded', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(10);
        k.conf.enabled = false;
        await k.run(30);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering']);
        // the PC sleeps for an hour and the database is still not answering: no new fault email while the detection is off
        k.w.now += HOUR;
        await k.run(15);
        assert.equal(k.outage().current.failures, 15, 'the hour of sleep split the outage');
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering']);
        k.w.dbError = null;
        await k.run(3);
        assert.equal(k.subjects('Fault').length, 1);
        assert.equal(k.subjects('Fixed').length, 2);
        assert.match(k.subjects('Fixed')[0].text, /The first check that failed was at 23 Dec 2026, 9:09 am and the last one at 23 Dec 2026, 9:48 am \(Singapore time\)\. When it came back after that is not known\./);
        assert.deepEqual(await k.store.list({ status: 'all' }), [], 'nothing is saved while the detection is off');
    });
});

test('a clock that was set back during the outage does not end it, and the email gives no length', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(5);
        k.w.now -= HOUR; // 8:13 am: the outage began "later" than now, and an incident with such times is not saved
        await k.run(10);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering']);
        k.w.dbError = null;
        await k.run(2);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering', 'Fixed: Database answering again']);
        assert.match(k.w.sent[1].text, /The first check that failed was at 23 Dec 2026, 9:09 am \(Singapore time\)\. The PC's clock went back after that, so how long it was not answering is not known\./);
        assert.doesNotMatch(k.w.sent[1].text, /not answering from/);
    });
});

test('only an answer of the database ends an outage: an error MySQL sends is one, also while a table stays broken', async () => {
    for (const [ends, error] of [
        [true, failed("Table 'incidents' doesn't exist", 'ER_NO_SUCH_TABLE', { sqlState: '42S02' })],
        [true, failed("Table 'incidents' doesn't exist in engine", 'ER_NO_SUCH_TABLE_IN_ENGINE', { sqlState: '42S02' })],
        [false, failed('Access denied for user', 'ER_ACCESS_DENIED_ERROR', { sqlState: '28000', fatal: true })],
        [false, failed('something odd')]
    ]) {
        await quietly(kiosk(), async (k) => {
            await k.run(8);
            k.w.dbError = refused();
            await k.run(5);
            k.w.dbError = null;
            k.w.storeError = error;
            await k.run(20);
            assert.equal(k.subjects('Fixed').length, ends ? 1 : 0, error.message);
            // an outage that cannot be saved is dropped, so the checks go on
            assert.equal(k.outage().current === null, ends, error.message);
        });
    }
});

test('an answer that took 20 minutes: the email does not say that the database answered when the question was asked', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(5); // 9:09 to 9:13
        k.w.dbError = null;
        k.w.takes = 20 * MINUTE;
        await k.run(15);
        assert.match(k.subjects('Fixed')[0].text, /was at 23 Dec 2026, 9:09 am and the last one at 23 Dec 2026, 9:13 am \(Singapore time\)\. When it came back after that is not known\./);
    });
});

test('the answering again email waits for the mail account like the other fault emails, also over a restart, and goes out once', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(10); // 9:09 to 9:18
        k.w.mailReady = false;
        k.w.dbError = null;
        await k.run(20);
        assert.equal(k.subjects('Fixed').length, 0);
        k.restart();
        await k.run(5);
        assert.equal(k.subjects('Fixed').length, 0);
        k.w.mailReady = true;
        await k.run(1);
        assert.deepEqual(k.subjects('Fixed').map((m) => m.subject), ['Fixed: Database answering again (sent late)']);
        assert.match(k.subjects('Fixed')[0].text, /not answering from 23 Dec 2026, 9:09 am to 23 Dec 2026, 9:19 am \(Singapore time\), 10 minutes\./);
        await k.run(5);
        k.restart();
        await k.run(5);
        assert.equal(k.w.sent.length, 2, 'nothing is sent twice');
    });
});

test('the answering again email is dropped after a day, like the other fault emails, and not one check sooner', async () => {
    for (const [minutes, wanted] of [[24 * 60, 1], [24 * 60 + 1, 0]]) {
        await quietly(kiosk(), async (k) => {
            await k.run(8);
            k.w.dbError = refused();
            await k.run(3);
            k.w.mailReady = false;
            k.w.dbError = null;
            await k.run(1); // due now
            k.w.now += (minutes - 1) * MINUTE;
            k.w.mailReady = true;
            await k.run(2);
            assert.equal(k.subjects('Fixed').length, wanted, `${minutes} minutes after it was due`);
            assert.deepEqual(JSON.parse(fs.readFileSync(k.file('mail.json'), 'utf8')).backs, []);
        });
    }
});

test('two outages while the mail account does not work: each one gets its own email, the older one first', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(5); // 9:09 to 9:13
        k.w.mailReady = false;
        k.w.dbError = null;
        await k.run(6);
        k.w.dbError = refused();
        await k.run(5); // 9:20 to 9:24
        k.w.dbError = null;
        await k.run(3);
        k.w.mailReady = true;
        await k.run(3);
        // the second one says when it was down in its subject, because its first email never went out
        assert.deepEqual(story(k), [
            ['Fault: Database not answering', 'since 23 Dec 2026, 9:09 am (Singapore time).'],
            ['Fixed: Database answering again (sent late)', 'not answering from 23 Dec 2026, 9:09 am to 23 Dec 2026, 9:14 am (Singapore time), 5 minutes.'],
            ['Fixed: Database answering again (it was down from 23 Dec 2026, 9:20 am)', 'not answering from 23 Dec 2026, 9:20 am to 23 Dec 2026, 9:25 am (Singapore time), 5 minutes.']
        ]);
    });
});

test('an email that waits from an earlier outage never makes the next outage send its first email twice', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(3);
        k.w.mailReady = false;
        k.w.dbError = null;
        await k.run(3);
        k.w.mailReady = true;
        k.w.dbError = refused();
        await k.run(4);
        k.w.dbError = null;
        await k.run(3);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering', 'Fault: Database not answering', 'Fixed: Database answering again (sent late)', 'Fixed: Database answering again']);
    });
});

test('an email that takes minutes to go out does not make the next outage send its first email twice', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(3);
        let release;
        k.w.hold = new Promise((resolve) => { release = resolve; });
        k.w.dbError = null;
        await k.run(1);
        k.w.dbError = refused();
        await k.run(3);
        assert.equal(k.subjects('Fault').length, 2);
        release();
        await k.run(3);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering', 'Fault: Database not answering', 'Fixed: Database answering again']);
    });
});

test('an outage email that cannot be tried never holds the email of another fault, and is tried again', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(3);
        k.w.mailReady = false;
        k.w.dbError = null;
        await k.run(1);
        const at = new Date(k.w.now + MINUTE).toISOString();
        const id = await k.store.insert({ fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, status: 'open', opened_at: at, last_seen_at: at, occurrences: 1 });
        await k.store.addEvent(id, 'opened', {}, at);
        k.w.mailReady = true;
        k.w.readyError = true; // the first question about the mail account fails
        await k.run(1);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fault: Database not answering', 'Fault: Kiosk server down']);
        await k.run(1);
        assert.equal(k.subjects('Fixed: Database answering again').length, 1);
    });
});

test('waiting outage emails in a damaged state file are left out, and switching the emails off forgets them', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(2);
        const saved = JSON.parse(fs.readFileSync(k.file('mail.json'), 'utf8'));
        const good = { since: START - HOUR, until: START - HOUR + 5 * MINUTE, endKnown: true, down: true, dueAt: START };
        const write = (backs) => fs.writeFileSync(k.file('mail.json'), JSON.stringify({ ...saved, backs }));
        write([null, 'x', {}, { ...good, until: 'soon' }, { ...good, dueAt: null }, { since: good.since }, good]);
        k.restart();
        await k.run(1);
        assert.deepEqual(k.w.sent.map((m) => m.subject), ['Fixed: Database answering again']);
        write('none');
        k.restart();
        await k.run(1);
        assert.equal(k.w.sent.length, 1);
        // an end that is not marked as known is not known
        write([{ ...good, endKnown: undefined }]);
        k.restart();
        await k.run(1);
        assert.match(k.w.sent[1].text, /When it came back after that is not known\./);

        for (const primed of [true, false]) {
            fs.writeFileSync(k.file('mail.json'), JSON.stringify({ ...saved, primed, episodes: {}, backs: [good] }));
            k.conf.faultEmails = false;
            k.restart();
            await k.run(1);
            k.conf.faultEmails = true;
            await k.run(1);
            assert.equal(k.w.sent.length, 2, `primed: ${primed}`);
        }
    });
});

test('the check and the sweep after it never send the same email twice, and a switch off stops the ones still waiting', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(2);
        const outage = (minute) => ({ since: START + minute * MINUTE, until: START + (minute + 5) * MINUTE, endKnown: true });
        assert.deepEqual(await Promise.all([k.mail().outageBack(outage(-60)), k.mail().sweep(), k.mail().sweep(), k.mail().outageBack(outage(-60))]).then((all) => [all[0], all[3]]), [true, false]);
        assert.equal(k.w.sent.length, 1);

        k.w.mailReady = false;
        await k.mail().outageBack(outage(-40));
        k.w.mailReady = true;
        k.w.onSend = () => { k.conf.faultEmails = false; };
        assert.equal(await k.mail().outageBack(outage(-20)), false);
        assert.equal(k.w.sent.length, 2, 'the older one went out, then the emails were switched off');
    });
});

test('with the detection off from the start nothing is checked, so nothing is mailed about the database', async () => {
    await quietly(kiosk({ conf: { enabled: false } }), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(90); // the hourly clean up fails in it, which is one failed check and no outage
        k.w.dbError = null;
        await k.run(5);
        assert.deepEqual(k.w.sent, []);
        assert.deepEqual(k.outage(), { current: null, finished: [] });
    });
});

test('the 5 newest outages wait at most', async () => {
    await quietly(kiosk(), async (k) => {
        await k.run(2);
        k.w.mailReady = false;
        for (let hour = 8; hour > 0; hour--) await k.mail().outageBack({ since: START - hour * HOUR, until: START - hour * HOUR + MINUTE, endKnown: true });
        assert.deepEqual(JSON.parse(fs.readFileSync(k.file('mail.json'), 'utf8')).backs.map((back) => (START - back.since) / HOUR), [5, 4, 3, 2, 1]);
        k.w.mailReady = true;
        await k.run(2);
        assert.equal(k.w.sent.length, 5);
    });
});

test('one failed check is no outage: nothing is asked or said for it', async () => {
    await quietly(kiosk({ services: false }), async (k) => {
        await k.run(8);
        k.w.dbError = refused();
        await k.run(1);
        k.w.dbError = null;
        await k.run(2);
        assert.deepEqual(k.w.sent, []);
        assert.deepEqual(k.outage(), { current: null, finished: [] });
    });
});
// <Jun Kai end>
