// Owner: Role 3, Jun Kai.
// Unit tests for the fault emails (backend/features/aiops/faultMail.js): the memory store, a fake clock, fake senders and
// state files in a temporary folder, so no real email is ever sent. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const { createFaultMail, isFault } = require('../../backend/features/aiops/faultMail');

const START = Date.parse('2026-12-09T02:00:00Z');
const MINUTE = 60 * 1000;
const iso = (t) => new Date(t).toISOString();

const kioskDown = (over = {}) => ({
    fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open',
    title: 'Kiosk server down (2 checks in a row)', explanation: 'The kiosk server did not answer.', ...over
});

// world.check: what the newest health round and visitor path check found, null for none at all. They ran just now, or at
// world.checkedAt. A fault that opens is found by them, and one that closes is gone
function setup({ on = true, ready = true, emails = ['a@example.com', 'b@example.com'], dir, readings = true } = {}) {
    const world = { t: START, on, detection: true, ready, emails, sent: [], dbDown: false, check: 'ok', checkedAt: null };
    const folder = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'faultmail-'));
    const store = incidents.memoryStore();
    const checkedAt = () => iso(world.checkedAt || world.t);
    const make = () => createFaultMail({
        store,
        settings: () => ({ faultEmails: world.on, enabled: world.detection }),
        now: () => new Date(world.t),
        ...(readings ? {
            health: () => ({ latest: () => (world.check ? { status: world.check, at: checkedAt() } : null), maxAgeMs: () => 11 * MINUTE }),
            pathRuns: () => ({ runs: world.check ? [{ at: checkedAt(), steps: [{ key: 'start', state: world.check }] }] : [], intervalSeconds: 300 })
        } : {}),
        stateFile: () => path.join(folder, 'fault-mail.json'),
        recipientsFile: () => path.join(folder, 'fault-mail-recipients.json'),
        recipients: async () => { if (world.dbDown) throw new Error('ECONNREFUSED'); return world.emails; },
        ready: async () => world.ready,
        send: async (mail) => { world.sent.push(mail); return { success: true }; },
        linkBase: () => 'https://192.168.1.5:3000'
    });
    const mail = make();
    // a fault that opens now; returns its id
    async function open(over = {}) {
        world.check = 'down';
        const id = await store.insert({ ...kioskDown(over), opened_at: iso(world.t), last_seen_at: iso(world.t) });
        await store.addEvent(id, 'opened', { severity: 'critical' }, iso(world.t));
        return id;
    }
    async function resolve(id, detail = { auto: true }, fields = {}) {
        world.check = 'ok';
        await store.update(id, { status: 'resolved', resolved_at: iso(world.t), resolved_by: detail.by || 'auto', resolve_note: detail.note || null, ...fields });
        await store.addEvent(id, 'resolved', detail, iso(world.t));
    }
    async function reopen(id) {
        world.check = 'down';
        await store.update(id, { status: 'open', resolved_at: null, resolved_by: null, acknowledged_at: null });
        await store.addEvent(id, 'reopened', { severity: 'critical' }, iso(world.t));
    }
    const subjects = () => world.sent.map((m) => m.subject);
    return { world, folder, store, mail, make, open, resolve, reopen, subjects, later: (minutes) => { world.t += minutes * MINUTE; } };
}

// the first sweep only records: a fault already open when the switch was turned on is never mailed
async function primed(s) {
    await s.mail.sweep();
    s.world.sent.length = 0;
}

test('which incidents are faults: kiosk down and Very high path steps, never warnings, the mail login or tests', () => {
    assert.equal(isFault(kioskDown()), true);
    assert.equal(isFault({ detector: 'path', kind: 'start', severity: 'critical', fingerprint: 'path:start:-' }), true);
    assert.equal(isFault({ detector: 'path', kind: 'start', severity: 'warn', fingerprint: 'path:start:-' }), false);
    assert.equal(isFault({ detector: 'spike', kind: 'high', subject: 'memory', severity: 'critical', fingerprint: 'spike:high:memory' }), false);
    assert.equal(isFault({ detector: 'services', kind: 'down', subject: 'email', severity: 'warn', fingerprint: 'services:down:email' }), false);
    assert.equal(isFault({ detector: 'services', kind: 'down', subject: 'database', severity: 'critical', fingerprint: 'services:down:database' }), false);
    assert.equal(isFault(kioskDown({ fingerprint: 'test:services:down:kiosk' })), false);
});

test('the switch starts off, and a hand-edited file needs exactly true to turn it on', () => {
    assert.equal(settings.DEFAULTS.faultEmails, false);
    assert.equal(settings.repair({}).faultEmails, false);
    assert.equal(settings.repair({ faultEmails: 'yes' }).faultEmails, false);
    assert.equal(settings.repair({ faultEmails: true }).faultEmails, true);
    assert.equal(settings.repair({}).offerFixes, true); // the switches that start on stay on
});

test('switched off: nothing is sent and nothing waits', async () => {
    const s = setup({ on: false });
    await s.open();
    await s.mail.sweep();
    s.later(60);
    await s.mail.sweep();
    assert.deepEqual(s.world.sent, []);
});

test('a fault open when the emails start is recorded, not mailed; a new fault mails every admin once, with a link', async () => {
    const s = setup();
    const old = await s.open();
    await s.mail.sweep();
    assert.equal(s.world.sent.length, 0);
    s.later(1);
    const id = await s.open({ fingerprint: 'path:start:-', detector: 'path', kind: 'start', subject: null, title: 'Start screen not loading' });
    await s.mail.sweep();
    await s.mail.sweep();
    assert.deepEqual(s.world.sent.map((m) => m.to), ['a@example.com', 'b@example.com']);
    assert.equal(s.world.sent[0].subject, 'Fault: Start screen not loading');
    assert.match(s.world.sent[0].text, new RegExp(`#incident=${id}`));
    assert.match(s.world.sent[0].html, /Open the Maintenance page/);
    const events = await s.store.events(id);
    assert.deepEqual(events.filter((e) => e.type === 'email').map((e) => e.detail), [{ kind: 'found', count: 2, late: false }]);
    assert.ok(!JSON.stringify(events).includes('@example.com'), 'the timeline never holds addresses');
    // the old fault never mails, and neither does its fix
    s.later(1);
    await s.resolve(old);
    s.later(15);
    await s.mail.sweep();
    assert.equal(s.world.sent.filter((m) => m.subject.includes('Kiosk')).length, 0);
});

test('a fault recorded at the start that closes and opens again before the next check is mailed as a new fault', async () => {
    const s = setup({ emails: ['a@example.com'] });
    const id = await s.open();
    await primed(s); // open when the emails started: recorded, not mailed
    s.later(1);
    await s.resolve(id, { by: 'admin', note: null });
    s.later(0.2);
    await s.reopen(id); // closed and back between two checks
    await s.mail.sweep();
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row)']);
});

test('a reminder after 30 minutes when it is still open, once; none when it was acknowledged', async () => {
    const s = setup();
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.later(29);
    await s.mail.sweep();
    assert.deepEqual(s.subjects().filter((x) => x.startsWith('Still')), []);
    s.later(2);
    await s.mail.sweep();
    s.later(30);
    await s.mail.sweep();
    assert.equal(s.subjects().filter((x) => x.startsWith('Still open')).length, 2); // one email to each of the two admins
    assert.match(s.world.sent.find((m) => m.subject.startsWith('Still')).text, /This fault is still open 31 minutes after it was found\./);

    const t = setup();
    await primed(t);
    const other = await t.open();
    await t.mail.sweep();
    await t.store.update(other, { acknowledged_at: iso(t.world.t), acknowledged_by: 'admin1' });
    t.later(45);
    await t.mail.sweep();
    assert.equal(t.subjects().filter((x) => x.startsWith('Still')).length, 0);
    assert.ok(id);
});

test('fixed: sent once it stayed fixed for 10 minutes; back inside the 10 minutes sends nothing new', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.later(5);
    await s.resolve(id);
    s.later(9);
    await s.mail.sweep();
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row)']);
    await s.reopen(id); // back after 9 minutes: the same fault, no new found email
    await s.mail.sweep();
    s.later(3);
    await s.resolve(id);
    s.later(10);
    await s.mail.sweep();
    await s.mail.sweep();
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row)', 'Closed: Kiosk server down (2 checks in a row)']);
    assert.match(s.world.sent[1].text, /No fix was run from this incident since it came back\. The app cannot say what ended the fault\. The app does not know whether somebody did something on the PC\./);
});

test('no admin with an email: one warning in the terminal, kept waiting, sent once an address is added', async () => {
    const s = setup({ emails: [] });
    await primed(s);
    await s.open();
    const warnings = [];
    const keep = console.warn;
    console.warn = (text) => warnings.push(String(text));
    try {
        await s.mail.sweep();
        await s.mail.sweep();
    } finally { console.warn = keep; }
    assert.equal(warnings.filter((w) => /no active admin has an email address/.test(w)).length, 1);
    assert.equal(s.world.sent.length, 0);
    s.world.emails = ['a@example.com'];
    await s.mail.sweep();
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row)']);
});

test('fixed: the minutes it was down match the two times printed in the email', async () => {
    const s = setup({ emails: ['a@example.com'] });
    s.world.t = Math.floor(s.world.t / MINUTE) * MINUTE + 2000; // found at hh:mm:02
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.world.t += 3 * MINUTE + 38000; // fixed at hh:mm+3:40, which rounds to 4 minutes
    await s.resolve(id);
    s.later(10);
    await s.mail.sweep();
    assert.match(s.world.sent[1].text, / 3 minutes later\./);
});

test('back after the fixed email: a new fault, mailed at once, also within an hour of the last found email', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.later(2);
    await s.resolve(id);
    s.later(10);
    await s.mail.sweep(); // fixed at minute 12
    s.later(3);
    await s.reopen(id); // minute 15: a new episode
    s.later(6); // its email was due at once, so after 6 minutes without a check it is late
    await s.mail.sweep();
    assert.deepEqual(s.subjects().map((x) => x.replace(/Kiosk .* row\)/, '-')), ['Fault: -', 'Closed: -', 'Fault: - (sent late)']);
    assert.match(s.world.sent[2].text, /The email of 9 Dec 2026, 10:12 am said that the incident of this fault was closed\. The fault is open again\./);
});

test('who fixed it: an approved fix names the fix and no login name; a test or dry run fix does not count', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.later(1);
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', by: 'admin1', automatic: false, test: false, dryRun: true }, iso(s.world.t));
    await s.store.addEvent(id, 'fix-done', { fix: 'start-kiosk', ok: true, message: 'dry run' }, iso(s.world.t));
    s.later(1);
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', by: 'admin1', automatic: false, test: false, dryRun: false }, iso(s.world.t));
    await s.store.addEvent(id, 'fix-done', { fix: 'start-kiosk', ok: true, message: 'started' }, iso(s.world.t));
    s.later(1);
    await s.resolve(id);
    s.later(10);
    await s.mail.sweep();
    assert.match(s.world.sent[1].text, / an admin approved the fix "Start the kiosk server"\. The start went through, but no clear result of the checks after it is recorded/);

    const t = setup({ emails: ['a@example.com'] });
    await primed(t);
    const other = await t.open();
    await t.mail.sweep();
    await t.store.addEvent(other, 'fix', { fix: 'start-kiosk', by: 'system', automatic: true, test: true }, iso(t.world.t));
    await t.store.addEvent(other, 'fix-done', { fix: 'start-kiosk', ok: true }, iso(t.world.t));
    t.later(1);
    await t.resolve(other, { by: 'admin2', note: 'restarted the PC' });
    t.later(10);
    await t.mail.sweep();
    assert.match(t.world.sent[1].text, / an admin marked it as fixed\. Their note: "restarted the PC"/);

    const u = setup({ emails: ['a@example.com'] });
    await primed(u);
    const auto = await u.open();
    await u.mail.sweep();
    await u.store.addEvent(auto, 'fix', { fix: 'start-kiosk', by: 'system', automatic: true }, iso(u.world.t));
    await u.store.addEvent(auto, 'fix-done', { fix: 'start-kiosk', ok: true }, iso(u.world.t));
    u.later(1);
    await u.resolve(auto);
    u.later(10);
    await u.mail.sweep();
    assert.match(u.world.sent[1].text, /the app ran the fix "Start the kiosk server" by itself\. The start went through, but no clear result of the checks after it is recorded/);
});

test('held while mail is not set up: tried again at the next check and marked sent late; a fixed fault is not mailed late', async () => {
    const s = setup({ ready: false, emails: ['a@example.com'] });
    await primed(s);
    const id = await s.open();
    await s.mail.sweep();
    s.later(6);
    await s.mail.sweep();
    assert.equal(s.world.sent.length, 0);
    s.world.ready = true;
    await s.mail.sweep();
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row) (sent late)']);
    assert.deepEqual((await s.store.events(id)).filter((e) => e.type === 'email').map((e) => e.detail.late), [true]);

    const t = setup({ ready: false, emails: ['a@example.com'] });
    await primed(t);
    const gone = await t.open();
    await t.mail.sweep();
    t.later(3);
    await t.resolve(gone);
    t.world.ready = true;
    t.later(20);
    await t.mail.sweep();
    assert.deepEqual(t.world.sent, []); // never found by email, so no fixed email either
});

test('a restart sends nothing twice: what was sent is kept in the state file', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    await s.open();
    await Promise.all([s.mail.sweep(), s.mail.sweep()]); // a second check while the first one still sends
    const again = s.make();
    await again.sweep();
    s.later(1);
    await again.sweep();
    assert.equal(s.world.sent.length, 1);

    // the server stops right after an email went out, before that is on the timeline: the next one knows of it
    const t = await playing();
    const id = await t.open();
    const { addEvent } = t.store;
    t.store.addEvent = (row, type, ...rest) => (type === 'email' ? new Promise(() => {}) : addEvent(row, type, ...rest));
    const twoServers = async (minutes) => {
        t.later(minutes);
        for (const server of [t.make(), t.make()]) { server.sweep(); for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); }
    };
    await twoServers(0);
    await twoServers(30);
    await t.resolve(id);
    await twoServers(30);
    assert.deepEqual(t.words(), ['Fault', 'Still open', 'Fixed']);
});

test('the test outbox: emails go into the file and never to the mail server, even when the file cannot be written', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    const box = path.join(s.folder, 'outbox.jsonl');
    const was = process.env.MAINTENANCE_TEST_OUTBOX;
    try {
        process.env.MAINTENANCE_TEST_OUTBOX = box;
        await s.open();
        await s.mail.sweep();
        const lines = fs.readFileSync(box, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        assert.deepEqual(lines.map((l) => [l.kind, l.to]), [['fault-found', 'a@example.com']]);
        assert.equal(s.world.sent.length, 0);
        process.env.MAINTENANCE_TEST_OUTBOX = s.folder; // a folder: the write fails
        s.later(1);
        await s.open({ fingerprint: 'path:start:-', detector: 'path', kind: 'start', subject: null, title: 'Start screen not loading' });
        await s.mail.sweep();
        assert.equal(s.world.sent.length, 0);
    } finally {
        if (was === undefined) delete process.env.MAINTENANCE_TEST_OUTBOX; else process.env.MAINTENANCE_TEST_OUTBOX = was;
    }
});

test('the database outage: down from the saved address list while the database is down, once; back once, 10 minutes after the end', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s); // writes the address file
    s.world.dbDown = true;
    const outage = { since: s.world.t, lastFailedAt: s.world.t, failures: 2, afterGrace: 1 };
    await s.mail.outageDown(outage);
    await s.mail.outageDown(outage);
    assert.deepEqual(s.world.sent.map((m) => [m.to, m.subject]), [['a@example.com', 'Fault: Database not answering']]);
    s.world.dbDown = false;
    s.later(7);
    const record = { ...outage, until: s.world.t };
    for (const wait of [9, 1, 10]) {
        s.mail.outageBack(record);
        s.later(wait);
        await s.mail.sweep();
        assert.equal(s.world.sent.length, wait === 9 ? 1 : 2);
    }
    assert.match(s.world.sent[1].subject, /^Database answering again \(it was down from /);
    assert.match(s.world.sent[1].text, /, 7 minutes\./);
});

test('one admin the mail server refuses: the others are not emailed again every minute, and the timeline counts who got it', async () => {
    const s = setup();
    const send = async (mail) => { s.world.sent.push(mail); return { success: mail.to !== 'b@example.com' }; };
    const mail = createFaultMail({
        store: s.store, settings: () => ({ faultEmails: true }), now: () => new Date(s.world.t),
        stateFile: () => path.join(s.folder, 'fault-mail.json'), recipientsFile: () => path.join(s.folder, 'fault-mail-recipients.json'),
        recipients: async () => s.world.emails, ready: async () => true, send, linkBase: () => ''
    });
    await mail.sweep();
    const id = await s.open();
    await mail.sweep();
    s.later(1);
    await mail.sweep();
    assert.equal(s.world.sent.length, 2);
    assert.deepEqual((await s.store.events(id)).filter((e) => e.type === 'email').map((e) => e.detail.count), [1]);
    assert.ok(!s.world.sent[0].text.includes('Open the Maintenance page:'), 'no link when the address is not known');
});

test('titles and notes are escaped in the HTML email', async () => {
    const s = setup({ emails: ['a@example.com'] });
    await primed(s);
    await s.open({ title: 'Kiosk <b>down</b>' });
    await s.mail.sweep();
    assert.ok(!s.world.sent[0].html.includes('<b>down</b>'));
    assert.ok(s.world.sent[0].html.includes('&lt;b&gt;down&lt;/b&gt;'));
});

// one admin and a check every minute, and an incident is closed by an admin who marks it as fixed, unless a test says
// otherwise. words(): the first word of every email so far
async function playing(options = {}) {
    const s = setup({ emails: ['a@example.com'], ...options });
    await primed(s);
    const { resolve } = s;
    s.resolve = (id, detail = { by: 'jane' }, fields) => resolve(id, detail, fields);
    s.words = () => s.subjects().map((x) => x.split(':')[0]);
    s.run = async (minutes) => { for (let i = 0; i < minutes; i++) { s.later(1); await s.mail.sweep(); } };
    s.last = () => s.world.sent[s.world.sent.length - 1];
    s.saved = () => JSON.parse(fs.readFileSync(path.join(s.folder, 'fault-mail.json'), 'utf8'));
    return s;
}
const START_STEP = { fingerprint: 'path:fault:start', detector: 'path', kind: 'fault', subject: 'start', title: 'Kiosk start screen not loading' };
const CANNOT_SAY = 'so the app cannot say that the fault is gone.';

test('"Fixed" goes out only when the newest check finds the fault gone; without one it waits an hour and then says "Closed"', async () => {
    const kiosk = 'The newest check of the kiosk server, at';
    const step = 'The newest visitor path check, at';
    const none = (what) => `The app has no recent ${what}, so it cannot say whether the fault is gone.`;
    // an admin marked it as fixed, or its alarm stayed quiet: that one waits for the check too, but nobody knows what ended it
    for (const [closing, gone] of [[{ by: 'jane' }, 'Fixed'], [{ auto: true }, 'Closed']]) for (const [name, fault, check, minutesOld, wanted] of [
        ['the kiosk server answers', {}, 'ok', 0, ['Fixed', `${kiosk} 9 Dec 2026, 10:16 am, got an answer.`]],
        ['a check that is 11 minutes old still counts', {}, 'ok', 11, ['Fixed', `${kiosk} 9 Dec 2026, 10:05 am, got an answer.`]],
        ['an older one does not', {}, 'ok', 12, ['Closed', none('check of the kiosk server')]],
        ['a check from before the PC clock was set back', {}, 'ok', -5, ['Closed', none('check of the kiosk server')]],
        ['no check since the server started', {}, null, 0, ['Closed', none('check of the kiosk server')]],
        ['it is down again', {}, 'down', 0, ['Closed', `${kiosk} 9 Dec 2026, 11:16 am, got no answer, ${CANNOT_SAY}`]],
        ['the start screen loads', START_STEP, 'ok', 0, ['Fixed', `${step} 9 Dec 2026, 10:16 am, found this step working.`]],
        ['a visitor path check that is 11 minutes old still counts', START_STEP, 'ok', 11, ['Fixed', `${step} 9 Dec 2026, 10:05 am, found this step working.`]],
        ['a visitor path check that is too old', START_STEP, 'ok', 12, ['Closed', none('visitor path check of this step')]],
        ['the start screen fails again', START_STEP, 'down', 0, ['Closed', `${step} 9 Dec 2026, 11:16 am, did not find this step working, ${CANNOT_SAY}`]],
        ['a step that shows a warning', START_STEP, 'warn', 0, ['Closed', `${step} 9 Dec 2026, 11:16 am, gave a warning for this step, ${CANNOT_SAY}`]],
        ['a step that was not checked, because an earlier one failed', START_STEP, 'skipped', 0, ['Closed', none('visitor path check of this step')]]
    ]) {
        const s = await playing();
        const id = await s.open(fault);
        await s.run(1); // 10:01
        s.later(5);
        await s.resolve(id, closing); // 10:06
        for (let i = 0; i < 80 && s.world.sent.length < 2; i++) {
            s.world.check = check;
            s.world.checkedAt = s.world.t + (1 - minutesOld) * MINUTE;
            await s.run(1);
        }
        assert.deepEqual(s.words(), ['Fault', wanted[0] === 'Fixed' ? gone : 'Closed'], name);
        assert.equal(s.world.t - START, (wanted[0] === 'Fixed' ? 16 : 76) * MINUTE, name);
        assert.ok(s.last().text.includes(wanted[1]), `${name}: ${s.last().text}`);
        assert.equal(s.last().subject.endsWith('(sent late)'), wanted[0] === 'Closed', name);
        assert.ok(!/stayed closed since/.test(s.last().text), 'nothing is claimed about the time after the check');
    }
    // the check says so again after a while: then it is "Fixed"
    const s = await playing();
    const id = await s.open();
    await s.run(1);
    await s.resolve(id);
    s.world.check = 'down';
    await s.run(30);
    assert.deepEqual(s.words(), ['Fault']);
    s.world.check = 'ok';
    await s.run(1);
    assert.equal(s.last().subject, 'Fixed: Kiosk server down (2 checks in a row) (sent late)');
});

test('on the server the newest check comes from its own health rounds and its own visitor path check', async (t) => {
    const rounds = require('../../backend/features/aiops/healthRecorder');
    const pathCheck = require('../../backend/features/maintenance/runner');
    for (const [fault, down, wanted] of [[{}, 'kiosk', /The newest check of the kiosk server, at .* am, got an answer\./], [START_STEP, 'start', /The newest visitor path check, at .* am, found this step working\./]]) {
        const s = await playing({ readings: false });
        const state = { bad: true };
        const now = () => s.world.t;
        const answer = async (key) => ({ state: key === down && state.bad ? 'down' : 'ok', ms: 5, summary: key, detail: null });
        const recorder = rounds.createRecorder({
            checks: () => ({ runAll: async () => ({ checks: [{ key: 'kiosk', status: state.bad ? 'down' : 'ok', summary: '', latencyMs: 5 }] }), checkEmail: async () => null }),
            db: () => ({ run: (sql, params, callback) => callback(null) }), now
        });
        const runner = pathCheck.createRunner({ steps: Object.fromEntries(['start', 'db', 'questions', 'save', 'mail'].map((key) => [key, () => answer(key)])), now, firstRunDelayMs: 0 });
        t.mock.method(rounds, 'latest', recorder.latest);
        t.mock.method(rounds, 'maxAgeMs', recorder.maxAgeMs);
        t.mock.method(pathCheck, 'pathInput', runner.pathInput);
        const measure = async () => { await recorder.runNow(); await runner.runNow({ trigger: 'timer' }); };
        const id = await s.open(fault);
        await measure();
        await s.run(1);
        await s.resolve(id);
        await measure(); // still down
        await s.run(12);
        assert.deepEqual(s.words(), ['Fault'], down);
        state.bad = false;
        await measure();
        await s.run(1);
        assert.deepEqual(s.words(), ['Fault', 'Fixed'], down);
        assert.match(s.last().text, wanted);
    }
});

test('the PC slept or the server was off while the last email waited: the next check still gets its hour', async () => {
    for (const [name, minutes, restart] of [['sleep', 180, false], ['off', 180, true], ['off for a short time', 65, true]]) {
        const s = await playing();
        const id = await s.open();
        await s.run(1);
        await s.resolve(id);
        await s.run(5);
        s.world.checkedAt = s.world.t;
        s.later(minutes);
        if (restart) { s.mail.sweep = s.make().sweep; s.world.check = null; } // the health rounds of the new process start empty
        await s.run(4);
        assert.deepEqual(s.words(), ['Fault'], `${name}: nothing before a check of now`);
        s.world.check = 'ok';
        s.world.checkedAt = null;
        await s.run(1);
        assert.deepEqual(s.words(), ['Fault', 'Fixed'], name);
    }
    // no check comes: an hour after the wake, also when the clock is set back after it. Checks every 10 minutes are not a sleep
    for (const [every, clock] of [[1, 0], [10, 0], [1, -100]]) {
        const s = await playing();
        const id = await s.open();
        await s.run(1);
        await s.resolve(id);
        s.world.check = null;
        s.later(180);
        await s.mail.sweep();
        s.later(clock);
        for (let i = 0; i <= 50 / every; i++) { await s.mail.sweep(); s.later(every); }
        assert.deepEqual(s.words(), ['Fault']);
        for (let i = 0; i <= 10 / every; i++) { await s.mail.sweep(); s.later(every); }
        assert.deepEqual(s.words(), ['Fault', 'Closed'], `a check every ${every} minutes, clock ${clock}`);
    }
});

test('a closing that does not say that the fault is gone waits for no check and is never "Fixed"', async () => {
    const falseAlarm = { verdict: 'false-alarm', verdict_by: 'jane' };
    for (const check of ['down', 'ok']) for (const [name, detail, fields, wall] of [
        ['a false alarm', { by: 'jane', reason: 'false-alarm' }, falseAlarm],
        ['a false alarm mark that was changed later', { by: 'jane', reason: 'false-alarm' }, { verdict: 'correct', verdict_by: 'jane' }],
        ['a false alarm mark on an incident that closed by itself', { auto: true }, falseAlarm],
        ['a check that was switched off', { auto: true, reason: 'detector-off' }, {}],
        ['a wall page that did not load after the fix', { auto: true }, {}, true]
    ]) {
        const s = await playing();
        const id = await s.open();
        await s.run(1);
        if (wall) for (const [type, more] of [['fix', { by: 'jane' }], ['fix-done', { ok: true }], ['fix-verified', { ok: false, service: true, wall: false }]]) await s.store.addEvent(id, type, { fix: 'start-kiosk', attempt: 'a', ...more }, iso(s.world.t));
        await s.resolve(id, detail, fields.verdict ? { ...fields, verdict_at: iso(s.world.t) } : fields);
        s.world.check = check;
        await s.run(10);
        assert.deepEqual(s.words(), ['Fault', 'Closed'], `${name}, the newest check: ${check}`);
        assert.match(s.last().text, check === 'ok' ? /, got an answer\./ : /got no answer, so the app cannot say that the fault is gone\./);
    }
});

test('a fault that comes back soon after its last email: "Fault" at once, and "Fixed" only after it has stayed closed for an hour', async () => {
    const s = await playing();
    const id = await s.open();
    await s.run(5);
    await s.resolve(id);
    await s.run(10); // minute 15
    assert.deepEqual(s.words(), ['Fault', 'Fixed']);
    const again = s.make(); // a restart in between forgets nothing
    s.mail.sweep = again.sweep;
    await s.run(59); // 59 minutes after it
    await s.reopen(id);
    await s.mail.sweep();
    assert.deepEqual(s.words(), ['Fault', 'Fixed', 'Fault']);
    assert.match(s.last().text, /You will get the next email about its end once it has stayed closed for an hour\./);
    await s.run(3);
    await s.resolve(id);
    await s.run(59);
    assert.equal(s.world.sent.length, 3);
    await s.run(1);
    assert.deepEqual(s.words(), ['Fault', 'Fixed', 'Fault', 'Fixed']);
    assert.equal(s.last().subject, 'Fixed: Kiosk server down (2 checks in a row)', 'not late: this is when it was due');
    // an hour or more after the last email it is a new fault, with the normal 10 minutes
    await s.run(60);
    await s.reopen(id);
    await s.run(1);
    assert.ok(!/The email of/.test(s.last().text), s.last().text);
    await s.resolve(id);
    await s.run(10);
    assert.deepEqual(s.words().slice(4), ['Fault', 'Fixed']);
    assert.equal(s.saved().sentAt['services:down:kiosk'].length, 2, 'only the emails of the last hour are kept');
});

test('at most 3 emails an hour about one fault: the last email and the reminder wait, never the "Fault" email', async () => {
    const s = await playing();
    const id = await s.open();
    await s.mail.sweep(); // minute 0
    await s.run(30); // the reminder
    await s.run(5);
    await s.resolve(id); // minute 35, so the last email is due at 45
    await s.run(24);
    assert.deepEqual(s.words(), ['Fault', 'Still open'], 'a third email now would leave no place for a new "Fault" email');
    await s.run(1); // minute 60: the first one is an hour old
    assert.deepEqual(s.subjects().slice(2), ['Fixed: Kiosk server down (2 checks in a row)']);
    await s.run(1);
    await s.reopen(id); // minute 61
    await s.mail.sweep();
    assert.deepEqual(s.words(), ['Fault', 'Still open', 'Fixed', 'Fault']);
    // three in the last hour, so a reminder has to wait. The first one was held back until minute 59 here
    const t = await playing();
    const other = await t.open();
    await t.mail.sweep();
    t.world.detection = false;
    await t.run(58);
    t.world.detection = true;
    await t.run(1); // minute 59
    await t.resolve(other);
    await t.run(10); // minute 69
    await t.reopen(other);
    await t.mail.sweep();
    assert.deepEqual(t.words(), ['Fault', 'Still open', 'Fixed', 'Fault']);
    await t.run(30); // minute 99: due, but the emails of 59, 69 and 69 are in the hour
    await t.run(19);
    assert.equal(t.world.sent.length, 4);
    await t.run(1); // minute 119
    assert.deepEqual(t.words().slice(4), ['Still open']);
    assert.match(t.last().text, /still open 50 minutes after it was found\./);
});

test('a fault that keeps coming back before its last email: one "Fault" email an hour, and a reminder only for an opening that lasts', async () => {
    const s = await playing();
    const id = await s.open();
    await s.mail.sweep();
    for (let i = 0; i < 4; i++) { // open for 6 minutes and closed for 8, so it is open at minute 30 and at minute 56
        await s.run(6);
        await s.resolve(id);
        await s.run(8);
        await s.reopen(id);
        await s.mail.sweep();
    }
    await s.run(3); // minute 59
    assert.deepEqual(s.words(), ['Fault'], 'open again for a few minutes is not "still open" for 30 minutes');
    await s.run(1);
    assert.deepEqual(s.words(), ['Fault', 'Fault']);
    assert.match(s.last().text, /It closed and came back 4 times since the first email about it\./);
    await s.run(10);
    assert.equal(s.world.sent.length, 2);
    await s.run(20); // it stays open now
    assert.deepEqual(s.words(), ['Fault', 'Fault', 'Still open']);
    assert.match(s.last().text, /still open 34 minutes after it was found\./);
    await s.run(60);
    assert.equal(s.world.sent.length, 3, 'the reminder named this opening, so there is no "Fault" email for it as well');
    await s.resolve(id);
    await s.run(10);
    assert.equal(s.words()[3], 'Fixed');
    assert.match(s.last().text, /It closed and came back 4 times after the first email\. This email is about the last time\./);

    // back for good at minute 10: the reminder at 40 says it, so no "Fault" email follows. Back again at minute 80, and
    // the "Fault" email about that has a reminder of its own, but no second one
    const t = await playing();
    const other = await t.open();
    await t.mail.sweep();
    await t.run(5);
    await t.resolve(other);
    await t.run(5);
    await t.reopen(other);
    await t.run(65); // minute 75
    assert.deepEqual(t.words(), ['Fault', 'Still open']);
    await t.resolve(other);
    await t.run(5);
    await t.reopen(other);
    await t.run(1);
    assert.deepEqual(t.words(), ['Fault', 'Still open', 'Fault']);
    await t.run(30);
    assert.deepEqual(t.words(), ['Fault', 'Still open', 'Fault', 'Still open']);
    await t.run(120);
    assert.equal(t.world.sent.length, 4);
    // the same with an incident that an admin acknowledged, so no reminder comes in between
    await t.resolve(other);
    await t.run(5);
    await t.reopen(other);
    await t.store.update(other, { acknowledged_at: iso(t.world.t) });
    await t.run(130);
    assert.deepEqual(t.words().slice(4), ['Fault']);
});

test('the fault comes back as a new incident before the last email of the old one: one last email speaks for both', async () => {
    // the new one closed before its own email was due
    const s = await playing();
    const first = await s.open();
    await s.mail.sweep();
    await s.run(5);
    await s.resolve(first);
    await s.run(5);
    const second = await s.open({ title: 'Kiosk server down (3 checks in a row)' }); // minute 10
    await s.mail.sweep();
    await s.run(2);
    await s.resolve(second); // minute 12
    await s.run(9);
    assert.deepEqual(s.words(), ['Fault'], 'the older one does not say "Fixed" 9 minutes after the newer one closed');
    await s.run(1);
    assert.deepEqual(s.words(), ['Fault', 'Fixed']);
    assert.match(s.last().text, /It closed and came back once after the first email\. This email is about the last time\./);
    assert.match(s.last().text, new RegExp(`#incident=${second}`));
    await s.run(120);
    assert.equal(s.world.sent.length, 2, 'the older one gets no last email of its own');

    // the new one is mailed, because the hour is over: the older one, which waits for a quiet hour, is not told as closed
    const t = await playing();
    const one = await t.open();
    await t.mail.sweep();
    await t.resolve(one);
    await t.run(10); // "Fixed" at minute 10
    await t.reopen(one);
    await t.mail.sweep(); // "Fault" at once
    await t.run(20);
    await t.resolve(one); // minute 30, so its last email is due at minute 90
    await t.run(45);
    const two = await t.open(); // minute 75
    await t.run(1);
    assert.deepEqual(t.words(), ['Fault', 'Fixed', 'Fault', 'Fault']);
    assert.match(t.last().text, /It closed and came back once since the first email about it\./);
    await t.run(20);
    assert.equal(t.world.sent.length, 4);
    await t.resolve(two); // minute 96
    await t.run(59);
    assert.equal(t.world.sent.length, 4, 'the quiet hour of the fault still counts');
    await t.run(1);
    assert.equal(t.words()[4], 'Fixed');
});

test('a new incident of the same fault that no email named yet takes over the last email that is due', async () => {
    // it closes before its own "Fault" email
    const s = await playing();
    const first = await s.open();
    await s.mail.sweep();
    await s.run(44); // "Still open" at minute 30
    await s.resolve(first);
    await s.run(11);
    const second = await s.open(); // minute 55
    s.world.check = 'ok'; // the kiosk server works again, and its incident closes some minutes later
    await s.run(14); // the last email of the first one was due at minute 60
    assert.deepEqual(s.words(), ['Fault', 'Still open'], 'no email says that it is closed while it is open');
    assert.deepEqual(Object.keys(s.saved().episodes), [String(second)], 'a restart now loses nothing');
    await s.resolve(second);
    await s.run(130);
    assert.deepEqual(s.words(), ['Fault', 'Still open', 'Fixed']);
    assert.match(s.last().text, /It closed and came back once after the first email\. This email is about the last time\./);
    assert.match(s.last().text, new RegExp(`#incident=${second}`));

    // it is still there when the hour of the last "Fault" email is over: it is mailed then, and that is not late
    const t = await playing();
    const old = await t.open();
    await t.mail.sweep();
    await t.store.update(old, { acknowledged_at: iso(t.world.t) }); // so there is no reminder
    await t.run(31);
    await t.resolve(old);
    await t.open();
    await t.run(28);
    assert.equal(t.world.sent.length, 1);
    await t.run(1);
    assert.equal(t.subjects()[1], 'Fault: Kiosk server down (2 checks in a row)');
    assert.match(t.last().text, /It closed and came back once since the first email about it\./);

    // it opened while the emails were switched off
    const u = await playing();
    const mailed = await u.open();
    await u.run(1);
    await u.resolve(mailed);
    u.world.on = false;
    await u.run(1);
    const unseen = await u.open();
    await u.run(20);
    Object.assign(u.world, { on: true, check: 'ok' });
    await u.run(1);
    await u.resolve(unseen);
    await u.run(10);
    assert.deepEqual(u.words(), ['Fault', 'Fixed']);
});

test('the last email while the same fault is open again: never "Fixed", and a warning is not called the same fault', async () => {
    for (const warning of [true, false]) {
        const s = await playing();
        const old = await s.open(START_STEP);
        await s.mail.sweep();
        await s.resolve(old);
        const newer = await s.open(START_STEP);
        await s.run(1);
        if (warning) await s.store.update(newer, { severity: 'warn' }); // before its own email was due
        else { // each has a "Fault" email of its own, in a file from before one took over from the other
            const saved = s.saved();
            saved.episodes[newer].found = saved.episodes[old].found;
            fs.writeFileSync(path.join(s.folder, 'fault-mail.json'), JSON.stringify(saved));
            s.mail.sweep = s.make().sweep;
        }
        s.world.check = 'ok';
        await s.run(9);
        assert.deepEqual(s.words(), ['Fault', 'Closed']);
        assert.ok(s.last().text.includes(warning ? `The same check found something again: incident ${newer} is open now, as a warning. There is no email about a warning.` : `The same fault is open again now, as incident ${newer}.`), s.last().text);
    }
});

test('Anomaly detection off: no "Fault" email and no reminder, because nobody looks whether the fault is still there', async () => {
    const s = await playing();
    await s.open();
    await s.mail.sweep();
    s.world.detection = false;
    await s.run(60);
    assert.deepEqual(s.words(), ['Fault']);
    s.world.detection = true;
    await s.run(1);
    assert.deepEqual(s.words(), ['Fault', 'Still open']);
    const t = await playing();
    t.world.ready = false;
    await t.open();
    await t.run(1);
    t.world.detection = false;
    t.world.ready = true;
    await t.run(5);
    assert.deepEqual(t.words(), []);
    t.world.detection = true;
    await t.run(1);
    assert.deepEqual(t.subjects(), ['Fault: Kiosk server down (2 checks in a row) (sent late)']);
});

test('a check that found it working: no email says that the fault is there, while its incident waits to close', async () => {
    const s = await playing();
    await s.open();
    await s.mail.sweep();
    s.world.check = 'ok';
    await s.run(40);
    assert.deepEqual(s.words(), ['Fault']);
    s.world.check = 'down';
    await s.run(1);
    assert.deepEqual(s.words(), ['Fault', 'Still open']);
});

test('switched off and on again: a mailed fault still gets its last email, and one that staff read as closed is mailed when it is back', async () => {
    const s = await playing();
    const id = await s.open();
    const step = await s.open(START_STEP);
    await s.run(1);
    s.world.on = false;
    await s.run(1);
    await s.resolve(id);
    await s.resolve(step);
    await s.run(1);
    const quiet = await s.open({ fingerprint: 'path:fault:save', detector: 'path', kind: 'fault', subject: 'save', title: 'Sign offs cannot be saved' });
    await s.run(60);
    assert.equal(s.world.sent.length, 2, 'nothing goes out while it is off');
    s.world.on = true;
    s.world.check = 'ok';
    await s.run(1);
    assert.deepEqual(s.subjects().slice(2), ['Fixed: Kiosk server down (2 checks in a row) (sent late)', 'Fixed: Kiosk start screen not loading (sent late)']);
    await s.resolve(quiet);
    await s.run(20);
    assert.equal(s.world.sent.length, 4, 'a fault that opened while it was off was never mailed');
    // off again, and the kiosk server is down when it is switched on: the newest email about it says "Fixed"
    s.world.on = false;
    await s.run(1);
    await s.reopen(id);
    await s.run(5);
    s.world.on = true;
    await s.run(1);
    assert.equal(s.subjects()[4], 'Fault: Kiosk server down (2 checks in a row) (sent late)');
    // a last email that is more than a day late is dropped, as always
    s.world.on = false;
    await s.resolve(id);
    await s.run(1);
    s.later(26 * 60);
    s.world.on = true;
    await s.run(2);
    assert.equal(s.world.sent.length, 5);
    assert.deepEqual(Object.values(s.saved().episodes).map((rec) => rec.fixed), ['dropped']);
});

test('damaged times in the state file are left out, and a file from before these times still holds the hour', async () => {
    const s = await playing();
    const id = await s.open();
    await s.run(1);
    await s.resolve(id);
    const file = path.join(s.folder, 'fault-mail.json');
    const fault = 'services:down:kiosk';
    for (const damaged of [{ ended: { [fault]: 'x' }, lastFound: { [fault]: null }, sentAt: { [fault]: 'x', other: null } }, { ended: 'x', sentAt: [], lastFound: null }]) {
        s.world.sent.length = 0;
        fs.writeFileSync(file, JSON.stringify({ ...s.saved(), ...damaged }));
        const again = s.make();
        s.mail.sweep = again.sweep;
        await s.reopen(id);
        await s.run(1);
        await s.resolve(id);
        await s.run(10);
        assert.deepEqual(s.words(), ['Fault', 'Fixed'], JSON.stringify(damaged));
    }
    for (const damaged of [{ ended: undefined, sentAt: undefined }, { ended: { [fault]: 'x' } }]) {
        s.world.sent.length = 0;
        fs.writeFileSync(file, JSON.stringify({ ...s.saved(), ...damaged })); // "Fault" 10 minutes ago, "Fixed" now
        s.mail.sweep = s.make().sweep;
        await s.reopen(id);
        await s.run(49);
        assert.deepEqual(s.words(), [], JSON.stringify(damaged));
        await s.run(1);
        assert.deepEqual(s.words(), ['Fault']);
        await s.resolve(id);
        await s.run(10);
        assert.deepEqual(s.words(), ['Fault', 'Fixed']);
    }
    // a damaged list of the last hour: the last email still waits for its check
    await s.run(60);
    await s.reopen(id);
    await s.run(1);
    await s.resolve(id);
    s.world.sent.length = 0;
    fs.writeFileSync(file, JSON.stringify({ ...s.saved(), sentAt: { [fault]: ['x', s.world.t] } }));
    s.mail.sweep = s.make().sweep;
    s.world.check = 'down';
    await s.run(20);
    assert.deepEqual(s.words(), []);
    // records that are no objects are left out, and the good one still gets its last email
    for (const outage of ['x', []]) {
        const t = await playing();
        const good = await t.open();
        await t.run(1);
        await t.resolve(good);
        const saved = t.saved();
        fs.writeFileSync(path.join(t.folder, 'fault-mail.json'), JSON.stringify({ ...saved, episodes: { ...saved.episodes, 12: null, 13: 'x', 14: 5, 15: [good] }, outage }));
        t.mail.sweep = t.make().sweep;
        await t.run(10);
        assert.deepEqual([t.words(), Object.keys(t.saved().episodes), t.saved().outage], [['Fault', 'Fixed'], [String(good)], null]);
    }
});
// <Jun Kai end>
