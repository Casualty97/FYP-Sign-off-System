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
function setup({ on = true, ready = true, emails = ['a@example.com', 'b@example.com'], dir } = {}) {
    const world = { t: START, on, detection: true, ready, emails, sent: [], dbDown: false, check: 'ok', checkedAt: null };
    const folder = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'faultmail-'));
    const store = incidents.memoryStore();
    const checkedAt = () => iso(world.checkedAt || world.t);
    const make = () => createFaultMail({
        store,
        settings: () => ({ faultEmails: world.on, enabled: world.detection }),
        now: () => new Date(world.t),
        health: () => ({ latest: () => (world.check ? { status: world.check, at: checkedAt() } : null), maxAgeMs: () => 11 * MINUTE }),
        pathRuns: () => ({ runs: world.check ? [{ at: checkedAt(), steps: [{ key: 'start', state: world.check }] }] : [], intervalSeconds: 300 }),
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
    assert.deepEqual(s.subjects(), ['Fault: Kiosk server down (2 checks in a row)', 'Fixed: Kiosk server down (2 checks in a row)']);
    assert.match(s.world.sent[1].text, /No fix was run from this incident since it came back\. The app does not know whether somebody did something on the PC\./);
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
    await s.mail.sweep();
    assert.deepEqual(s.subjects().map((x) => x.split(':')[0]), ['Fault', 'Fixed', 'Fault']);
    assert.match(s.world.sent[2].text, /The email of 9 Dec 2026, 10:12 am said that the incident of this fault was closed\. The fault is open again\./);
});

test('who fixed it: an approved fix names the admin and the fix; a test or dry run fix does not count', async () => {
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
    assert.match(s.world.sent[1].text, /admin1 approved the fix "Start the kiosk server"\. The start went through, but no clear result of the checks after it is recorded/);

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
    assert.match(t.world.sent[1].text, /admin2 marked it as fixed\. Their note: "restarted the PC"/);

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
    await s.mail.sweep();
    const again = s.make();
    await again.sweep();
    s.later(1);
    await again.sweep();
    assert.equal(s.world.sent.length, 1);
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
    assert.match(s.world.sent[1].subject, /^Fixed: Database answering again \(it was down from /);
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
// <Jun Kai end>
