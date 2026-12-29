// Owner: Role 3, Jun Kai.
// Unit tests for the truth of a saved sign off: once the database has confirmed the save, nothing that comes after it may
// turn it into "not saved", for the visitor, in the row of the live twin, on the Recent feedback card or in the impact of
// an incident. The sign offs go through the real route, middleware and recorder; MySQL is a stand in.
// Run: npm run test:unit
// <Jun Kai start>
const { it, after } = require('node:test');
const test = (name, work) => it(name, { timeout: 120000 }, work); // a wait without an end fails instead of going on
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { create, request, settle } = require('./helpers/kioskRoutes');

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (...args) => { said.push(args.map(String).join(' ')); };

const TABLET = '192.168.50.77';
const EMAIL = 'siti@example.com';
const ROOT = path.join(__dirname, '../..');

// the Recent feedback card and the journey sheet, as the admin page loads them
const page = vm.createContext({
    sessionStorage: { getItem: () => null },
    console, window: {}, document: { getElementById: () => null },
    miEsc: String, miMs: (v) => (v ? new Date(v).getTime() : null), miStamp: () => 'today', miClock: () => 'now', uiIcon: () => '',
    maintenanceTwinPlan: { usual: () => null }
});
for (const name of ['signOffWords', 'maintenanceSubmissions']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/admin/js/' + name + '.js'), 'utf8'), page);
// "What visitors met" of the incident file
const words = vm.runInThisContext(`${fs.readFileSync(path.join(ROOT, 'frontend/admin/js/maintenanceImpact.js'), 'utf8')};maintenanceImpact;`);

// the two lines about the leaf and the email that the server sends with the row, a while after the sign off. The feedback
// itself is still there, the rest cannot be read
async function nowOf(row, since = 60000) {
    const { RECORD_SQL, RESENT_SQL, now } = require('../../backend/features/trace/signOffNow');
    const at = +new Date(row.committed_at || row.received_at);
    const run = async (sql) => { if (sql === RESENT_SQL) return []; if (sql !== RECORD_SQL) throw new Error('down'); return [{ id: row.feedback_id, is_active: 1, comment: '', created_at: new Date(at), email_sent_at: null }]; };
    return now({ ...row, received_at: new Date(at), committed_at: row.committed_at ? new Date(at) : null }, { run, now: () => at + since, settings: { read: () => ({}) }, wall: () => ({ state: 'off' }), systemAdmin: true });
}

const kiosks = [];
after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });

// a kiosk with the recorder in front. table is what submission_traces would hold, told how often the walls were told
function open(options = {}) {
    const kiosk = create(options);
    kiosks.push(kiosk);
    kiosk.table = [];
    kiosk.told = 0;
    require.cache[path.join(ROOT, 'backend/features/tree/routes.js')].exports.nudgeTreeScreens = () => { kiosk.told++; };
    const add = async (r) => {
        kiosk.table.push({
            id: kiosk.table.length + 1, feedback_id: r.feedbackId, server: r.server, received_at: r.receivedAt, line_ms: r.lineMs, gate_ms: r.gateMs,
            save_ms: r.saveMs, reply_ms: r.replyMs, committed_at: r.committedAt, outcome: r.outcome, waited_behind: r.waitedBehind, email_state: r.emailState, email_ms: r.emailMs
        });
    };
    const store = {
        addTrace: add,
        setEmail: async (key, email) => { const row = kiosk.table.find((r) => r.feedback_id === key.feedbackId); if (row) Object.assign(row, { email_state: email.state, email_ms: email.ms }); },
        savedLate: async (row) => { kiosk.table = kiosk.table.filter((r) => r.feedback_id !== null); await add(row); }
    };
    if (options.store) Object.assign(store, options.store);
    kiosk.store = store;
    const record = require('../../backend/features/trace/submissionTrace').createTracer(store, { tracingOn: () => options.tracing !== false, goneWaitMs: options.goneWaitMs || 60000 }).watchSubmissions('main');
    kiosk.recorder = (req, res, next) => { kiosk.res = res; kiosk.leave = () => res.emit('close'); record(req, res, next); }; // leave: the visitor's screen goes away
    // emailed_at: null, the saved feedback tells of no email that went out later
    kiosk.impact = (emailed_at = null) => require('../../backend/features/maintenance/impact').countJourneys(kiosk.table.map((r) => ({ ...r, emailed_at })));
    return kiosk;
}
const form = (kiosk, more = {}) => {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    return { userData: { name: 'Siti', email: EMAIL, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, ...more } };
};
async function signOff(kiosk, { ip = TABLET, session, ...more } = {}) {
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { ip, session, body: form(kiosk, more) });
    await settle(60);
    return answer;
}
// waits for something that has to come, and fails when it does not
async function until(check) {
    for (let i = 0; i < 400; i++) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`waited too long for ${check}`);
}
const passport = async (kiosk, ip = TABLET) => (await request(kiosk, 'POST', '/api/feedback/visitor-passport', { ip, body: { email: EMAIL } })).body.passport;
const noAddresses = (t) => t.mock.method(os, 'networkInterfaces', () => { throw new Error('uv_interface_addresses failed'); });
const card = (kiosk) => kiosk.table.map((row) => page.rfOutcome(row).short);

test('a normal sign off is saved, answered, told to the walls and emailed', async () => {
    const kiosk = open();
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length], [1, 1, 1]);
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.feedback_id !== null, r.email_state]), [['saved', true, 'sent']]);
    assert.ok(kiosk.queries.every(({ sql }) => !/^SELECT email_sent, photo_path/.test(sql)), 'only a second tap reads its record before the email');
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [1, 0]);
});

test('a sign off that fails before the save is confirmed is not saved, and everything says so', async () => {
    const kiosk = open({ answer: (sql) => (/^\s*INSERT INTO feedback /i.test(sql) ? new Error('Data too long') : undefined) });
    assert.equal((await signOff(kiosk)).status, 500);
    assert.deepEqual([kiosk.commits, kiosk.rollbacks, kiosk.told, kiosk.mails.length], [0, 1, 0, 0]);
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.feedback_id]), [['error', null]]);
    assert.deepEqual(card(kiosk), ['Not saved because the server hit an error']);
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [0, 1]);
});

test('when the addresses of the PC cannot be read after the save, the visitor still gets the answer, the email and the leaf', async (t) => {
    const kiosk = open();
    noAddresses(t);
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length], [1, 1, 1]);
    assert.equal(kiosk.table[0].outcome, 'saved');
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [1, 0]);
});

test('a row that has a feedback id is never shown or counted as not saved, whatever the answer was', () => {
    const row = { id: 1, outcome: 'error', feedback_id: 43, line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, email_state: null };
    assert.equal(page.rfOutcome(row).saved, true);
    assert.doesNotMatch(page.rfOutcome(row).short, /not saved/i);
    const counts = require('../../backend/features/maintenance/impact').countJourneys([row]);
    assert.deepEqual([counts.saved, counts.failed], [1, 0]);
});

// ---- after the commit ----

// makes one line of the route throw: the console line that starts with these words
const breakLine = (t, words) => {
    const { debug } = console;
    const mend = () => { console.debug = debug; };
    console.debug = (text) => { if (String(text).includes(words)) throw new Error('broken on purpose'); };
    t.after(mend);
    return mend;
};

test('a fault between the save and the answer: the visitor is told that it is saved and not to send it again', async (t) => {
    const kiosk = open();
    breakLine(t, 'Feedback submitted');
    const { status, body } = await signOff(kiosk);
    assert.equal(status, 500);
    assert.equal(kiosk.commits, 1);
    assert.match(body.message, /^Your feedback is saved, so please do not send it again/);
    assert.doesNotMatch(JSON.stringify(body), /could not be saved|could not be submitted|try again/i);
    const [row] = kiosk.table;
    assert.deepEqual([row.outcome, row.feedback_id !== null, row.email_state], ['error', true, null]);
    assert.deepEqual(card(kiosk), ['Saved, but the server answered with an error']);
    const c = kiosk.impact();
    assert.deepEqual([c.saved, c.answeredError, c.failed, c.unknown], [1, 1, 0, 0]);
});

test('a fault after the answer went out changes nothing for the visitor, and the row stays saved', async (t) => {
    const kiosk = open();
    const loose = [];
    const onLoose = (error) => loose.push(error.message);
    process.on('unhandledRejection', onLoose);
    t.after(() => process.off('unhandledRejection', onLoose));
    breakLine(t, 'response sent in');
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual(loose, []);
    assert.equal(kiosk.table[0].outcome, 'saved');
    assert.equal(kiosk.table[0].email_state, 'queued', 'the answer promised an email that nobody started');
});

test('the passport is an extra: a device that cannot be remembered or looked up never throws, and opens nothing', () => {
    const recent = require('../../backend/features/feedback/recentSignOff');
    const req = { method: 'POST', socket: { remoteAddress: TABLET } };
    let answered = null;
    const res = { json(body) { answered = body; } };
    recent.watch(req, res, () => {});
    const body = { success: true, data: { email: { toString() { throw new Error('no text'); } } } };
    res.json(body);
    assert.equal(answered, body);
    const other = 'nobody.else@example.com';
    assert.equal(recent.signedOffHere(req, other), false);
    recent.watch(req, res, () => {});
    res.json({ success: true, data: { email: other } });
    assert.equal(recent.signedOffHere(req, other), true);
    assert.equal(recent.signedOffHere({ get socket() { throw new Error('no socket'); } }, EMAIL), false);
});

test('without the addresses of the PC the passport stays with the device that signed off', async (t) => {
    const kiosk = open({ answer: (sql) => (/FROM users/.test(sql) && /email_encrypted IS NOT NULL/.test(sql) ? [{ id: 7, name: 'Siti', email_encrypted: kiosk.auth.encryptEmail(EMAIL), visit_count: 2 }] : undefined) });
    const mock = noAddresses(t);
    for (const ip of [TABLET, '192.168.50.5']) assert.equal((await signOff(kiosk, { ip })).status, 200);
    assert.ok(await passport(kiosk), 'the tablet itself');
    assert.equal(await passport(kiosk, '192.168.50.78'), null, 'another device');
    mock.mock.restore();
    t.mock.method(os, 'networkInterfaces', () => ({ made: [{ address: '192.168.50.5', family: 'IPv4', internal: false }] }));
    assert.equal(await passport(kiosk, '192.168.50.5'), null, 'an address of the PC that was not known as one then');
    assert.equal(await passport(kiosk, '127.0.0.1'), null);
});

test('a wall that cannot be told and an email that fails leave the sign off saved', async () => {
    const kiosk = open();
    require.cache[path.join(ROOT, 'backend/features/tree/routes.js')].exports.nudgeTreeScreens = () => { throw new Error('no screens'); };
    kiosk.mails.push = () => { throw new Error('mail server down'); };
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.table[0].outcome, kiosk.table[0].email_state], ['saved', 'failed']);
    const c = kiosk.impact();
    assert.deepEqual([c.saved, c.failed, c.emailsSent, c.emailsFailed, c.emailsUnknown], [1, 0, 0, 1, 0]);
});

test('an email that was due and never ended is not known, and one that was not due is none', async () => {
    const kiosk = open({ settings: (config) => { config.featureFlags = { ...config.featureFlags, thankYouEmailEnabled: false, badgeEmailEnabled: false }; } });
    await signOff(kiosk);
    assert.equal(kiosk.table[0].email_state, 'none');
    const line = async (email_state, since) => (await nowOf({ feedback_id: 1, outcome: 'saved', committed_at: 1500, email_state, email_ms: null }, since)).email.text;
    assert.equal(await line('none'), 'None was due. The visitor gave no email address, the thank you email is switched off, or no mail account was set up.');
    assert.equal(await line('queued', 1000), 'On its way to the mail server.');
    assert.equal(await line('queued', 629000), 'On its way to the mail server. The end of the try is not recorded yet.');
    assert.equal(await line('queued', 632000), 'One was due, but whether it was sent is not recorded.');
    assert.equal(await line(null, 1000), 'Nothing is recorded about it yet.');
    assert.equal(await line(null), 'Nothing is recorded about it, so it is not known whether one was sent.');
    assert.match(await line('sent'), /^The mail server took it\. /);
    const c = require('../../backend/features/maintenance/impact').countJourneys([{ outcome: 'saved', feedback_id: 1, email_state: 'queued' }]);
    assert.deepEqual([c.emailsSent, c.emailsFailed, c.emailsUnknown], [0, 0, 1]);
    const { countJourneys } = require('../../backend/features/maintenance/impact');
    const unknown = (row) => countJourneys([row]).emailsUnknown;
    assert.equal(unknown({ outcome: 'saved', feedback_id: 1, email_state: null }), 1, 'saved, and nothing was recorded');
    assert.equal(unknown({ outcome: 'error', feedback_id: 1, email_state: null }), 0, 'after an error answer no email was started');
    assert.equal(unknown({ outcome: 'saved', feedback_id: 1, email_state: 'none' }), 0);
    assert.equal(unknown({ outcome: 'error', feedback_id: null, email_state: null }), 0, 'nothing was saved');
});

// ---- the commit itself ----

const lost = () => Object.assign(new Error('Connection lost: The server closed the connection.'), { fatal: true, code: 'PROTOCOL_CONNECTION_LOST' });

// the connection breaks at the commit once. there(): what a question about that row finds, by default that MySQL is away
function cut(kiosk, there) {
    kiosk.onCommit = (answer) => { kiosk.onCommit = null; answer(lost()); };
    kiosk.look = there;
}
const GONE = /could not check whether your feedback was saved\. Please tell a staff member/;
const HERE = (id, metadata) => [{ metadata }], NONE = () => [];
const rows = (kiosk) => kiosk.table.map((r) => [r.outcome, r.feedback_id, r.email_state]);
const store = () => require('../../backend/features/trace/traceStore');
const sheet = (kiosk) => page.rfSheet(kiosk.table[0]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('no answer to the commit, and the row is found: everything goes on as after a normal save', async () => {
    const kiosk = open();
    cut(kiosk, HERE);
    const { status, body } = await signOff(kiosk);
    assert.deepEqual([status, body.success, body.data.emailQueued], [200, true, true]);
    const { feedback_id: id } = kiosk.table[0];
    assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length, kiosk.looks], [1, 1, 1, [id]]);
    assert.deepEqual([rows(kiosk), card(kiosk)], [[['saved', id, 'sent']], ['Saved']]);
});

test('no answer to the commit, and there is no such row: not saved, and the visitor may try again', async () => {
    const kiosk = open();
    cut(kiosk, NONE);
    const { status, body } = await signOff(kiosk);
    assert.deepEqual([status, /Please try again/.test(body.message)], [500, true]);
    assert.deepEqual([rows(kiosk), kiosk.mails.length, kiosk.told], [[['error', null, null]], 0, 0]);
    assert.equal((await signOff(kiosk)).status, 200, 'the second try is saved');
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.impact().saved, kiosk.impact().failed], [2, 1, 1, 1]);
});

test('while the first try is not known a second tap saves nothing and never reads "try again"', async (t) => {
    const kiosk = open(), printed = [];
    t.mock.method(console, 'log', (line) => { printed.push(String(line)); });
    cut(kiosk);
    const from = Date.now();
    const both = [signOff(kiosk), signOff(kiosk, { ip: '192.168.50.78', name: ' SITI ', email: 'Siti@Example.com', answers: { 2: 'changed meanwhile' } })];
    for (const { status, body } of await Promise.all(both)) {
        assert.equal(status, 500);
        assert.match(body.message, GONE);
        assert.match(body.error, /not known/);
    }
    assert.match((await signOff(kiosk)).body.message, GONE);
    assert.equal((await signOff(kiosk, { name: 'Lim' })).status, 200, 'another visitor, here with the same email');
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.table.length], [2, 1, 1]);
    assert.equal(printed.filter((line) => /Saved feedback with ID/.test(line)).length, 1, 'the terminal says saved only after the commit');
    assert.equal(store().unrecorded(from, Date.now()), 1, 'counted as not recorded while the server still looks');
    // MySQL stays away for longer than the server looks: an hour goes by
    const { now } = performance;
    t.mock.method(performance, 'now', () => now.call(performance) + 3600000);
    await until(() => kiosk.table.length === 2);
    assert.deepEqual(rows(kiosk)[1], ['save_unknown', null, null]);
    assert.deepEqual([card(kiosk)[1], page.rfOutcome(kiosk.table[1]).saved, store().unrecorded(from, Date.now())], ['The database did not confirm the save', null, 0]);
    const c = kiosk.impact();
    assert.deepEqual([c.received, c.saved, c.failed, c.unknown], [2, 1, 0, 1]);
    assert.equal((await signOff(kiosk)).status, 200, 'nothing is remembered after that');
});

test('found saved after the visitor was told that it is not known: one row, and a second tap gets its answer and its one email', async () => {
    const kiosk = open();
    cut(kiosk);
    const before = Date.now();
    assert.match((await signOff(kiosk)).body.message, GONE);
    const told = Date.now();
    assert.deepEqual([kiosk.table, kiosk.mails, kiosk.told], [[], [], 0]);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    const id = kiosk.looks[0];
    assert.deepEqual([rows(kiosk), card(kiosk)], [[['error', id, null]], ['Saved, but the server answered with an error']]);
    assert.ok(kiosk.table[0].committed_at >= before && kiosk.table[0].committed_at <= told - 35, 'the time of the commit, not of the answer to the visitor');
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().answeredError], [1, 1]);
    const again = await signOff(kiosk);
    assert.deepEqual([again.status, kiosk.commits, kiosk.mails.length, kiosk.told], [200, 1, 1, 1]);
    assert.deepEqual(rows(kiosk), [['error', id, 'sent']], 'no row of its own');
    const c = kiosk.impact();
    assert.deepEqual([c.received, c.saved, c.answeredError, c.emailsSent, c.emailsUnknown], [1, 1, 0, 1, 0]);
    assert.ok(kiosk.queries.some((q) => /SET email_sent = 1/.test(q.sql) && q.params[0] === id));
    const third = await signOff(kiosk);
    assert.deepEqual([third.status, third.body.data.emailQueued, third.body.data.visitorNumber], [200, true, again.body.data.visitorNumber], 'a third tap reads the same');
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.told, rows(kiosk)], [1, 1, 1, [['error', id, 'sent']]], 'nothing is saved or sent again');
});

test('two second taps at the same moment: both are thanked, one row, one email', async () => {
    const kiosk = open();
    noRounds();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    const both = await Promise.all([signOff(kiosk), signOff(kiosk, { ip: '192.168.50.78' })]);
    assert.deepEqual(both.map(({ status, body }) => [status, body.data?.visitorNumber]), [[200, 1], [200, 1]]);
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.told, rows(kiosk)], [1, 1, 1, [['error', kiosk.looks[0], 'sent']]]);
    kiosk.look = NONE;
    assert.equal((await signOff(kiosk)).status, 200);
    assert.equal(kiosk.commits, 2, 'staff deleted it after the thank you: this tap is saved');
});

test('each tap counts only the answer to its own question, never an older one', async () => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    kiosk.look = null;
    assert.match((await signOff(kiosk)).body.message, GONE, 'found saved, but MySQL is away now, and staff may have deleted it');
    kiosk.look = HERE;
    assert.equal((await signOff(kiosk)).status, 200);
    kiosk.look = null;
    assert.match((await signOff(kiosk)).body.message, GONE, 'also after the thank you');
    assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, 1]);
    // an entry that came while this tap waited in the line is not the one it asked about
    const { askAgain, remember, firstTry } = require('../../backend/features/feedback/openSignOffs'), tap = { name: 'Lim', email: 'lim@example.com' };
    const commit = (feedbackId) => ({ later: { feedbackId, look: async () => 'saved', end: new Promise(() => {}) } });
    remember(tap, commit(7));
    const asked = await askAgain(tap);
    assert.equal(firstTry(tap, asked).feedbackId, 7);
    remember(tap, commit(8));
    assert.throws(() => firstTry(tap, asked), { commitUnknown: true });
    assert.throws(() => firstTry(tap, undefined), { commitUnknown: true });
    // and one that ends while this tap waits in the line still gives its answer, or the tap is saved a second time
    const late = { name: 'Tan', email: 'tan@example.com' };
    let end;
    remember(late, { later: { feedbackId: 9, look: async () => 'saved', end: new Promise((resolve) => { end = resolve; }) } });
    const before = await askAgain(late);
    end(null);
    await settle();
    assert.equal(firstTry(late, undefined), null, 'it is forgotten');
    assert.equal(firstTry(late, before).feedbackId, 9);
});

// the server looks by itself only once in a long time, so what is found out is found by the tap of the visitor
const noRounds = () => Object.assign(require('../../backend/core/commitCheck').LIMITS.later, { forMs: 1e6, everyMs: 1e6 });

test('a second tap asks MySQL itself: right after MySQL is back it gets the answer, and the row of the first one is written', async () => {
    const kiosk = open();
    noRounds();
    cut(kiosk);
    assert.match((await signOff(kiosk)).body.message, GONE);
    assert.match((await signOff(kiosk)).body.message, GONE, 'MySQL is still away');
    kiosk.look = HERE;
    const asked = kiosk.looks.length;
    assert.equal((await signOff(kiosk)).status, 200);
    assert.equal(kiosk.looks.length, asked + 1, 'one question, before the line of saves and not again in it');
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.told, rows(kiosk)], [1, 1, 1, [['error', kiosk.looks[0], 'sent']]]);

    const none = open();
    noRounds();
    cut(none);
    await signOff(none);
    none.look = NONE;
    assert.equal((await signOff(none)).status, 200);
    assert.deepEqual([none.commits, none.mails.length, rows(none)], [2, 1, [['error', null, null], ['saved', none.table[1].feedback_id, 'sent']]]);
});

test('a tap right after the first thank you is thanked too, although the record is locked while its email is noted', async () => {
    const kiosk = open();
    noRounds();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    assert.equal((await signOff(kiosk)).status, 200);
    await until(() => kiosk.queries.some((q) => /SET email_sent = 1/.test(q.sql)));
    const locked = Object.assign(new Error('Statement aborted because lock(s) could not be acquired immediately and NOWAIT is set.'), { errno: 3572, sqlState: 'HY000' });
    const asked = kiosk.looks.length;
    kiosk.look = (id, metadata) => (kiosk.looks.length <= asked + 2 ? locked : HERE(id, metadata));
    const again = await signOff(kiosk);
    assert.deepEqual([again.status, again.body.data?.visitorNumber, kiosk.looks.length - asked], [200, 1, 3], 'asked until the lock is gone');
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.told, rows(kiosk)], [1, 1, 1, [['error', kiosk.looks[0], 'sent']]]);
});

test('while a second tap waits for a MySQL that says nothing, the line of saves goes on without it', async () => {
    const kiosk = open(), order = [];
    noRounds();
    cut(kiosk);
    await signOff(kiosk);
    let end;
    kiosk.look = (id, metadata, callback) => { end = () => callback(lost()); return null; };
    const second = signOff(kiosk).then(({ status }) => { order.push('second tap'); return status; });
    await until(() => end);
    assert.equal((await signOff(kiosk, { name: 'Lim', email: 'lim@example.com' })).status, 200);
    order.push('another visitor');
    // that question breaks off, and the tap asks once more
    const asked = kiosk.looks.length;
    kiosk.look = HERE;
    end();
    assert.deepEqual([await second, order, kiosk.looks.length - asked, kiosk.commits], [200, ['another visitor', 'second tap'], 1, 2]);
});

test('the visitor number of a second tap is the number of the first try, also when others signed off in between', async () => {
    const kiosk = open();
    let saved = 4098;
    kiosk.answer = (sql) => (/SUM\(record_count\)/.test(sql) ? [{ count: saved }] : undefined);
    const number = async (more) => { const { body } = await signOff(kiosk, more); saved++; return body.data?.visitorNumber; };
    cut(kiosk);
    assert.equal(await number(), undefined);
    assert.deepEqual([await number({ name: 'Lim', email: 'lim@example.com' }), await number({ name: 'Tan', email: 'tan@example.com' })], [4100, 4101]);
    kiosk.look = HERE;
    assert.equal(await number(), 4099);
    // a number that could not be read is left out, and the page then takes it from the tree. A null would be visitor 0 there,
    // with the popup of every 50th visitor
    const none = open({ answer: (sql) => (/SUM\(record_count\)/.test(sql) ? Object.assign(new Error('gone'), { code: 'ECONNRESET' }) : undefined) });
    cut(none);
    await signOff(none);
    none.look = HERE;
    const { status, body } = await signOff(none);
    assert.deepEqual([status, 'visitorNumber' in body.data, none.commits], [200, false, 1]);
});

test('nobody is forgotten, however many sign offs are open at the same time', async () => {
    const kiosk = open(), MANY = 24;
    noRounds();
    for (let i = 0; i < MANY; i++) {
        cut(kiosk);
        assert.match((await signOff(kiosk, { name: 'V' + i })).body.message, GONE);
    }
    for (let i = 0; i < MANY; i++) assert.match((await signOff(kiosk, { name: 'V' + i })).body.message, GONE);
    kiosk.look = HERE;
    for (let i = 0; i < MANY; i++) assert.equal((await signOff(kiosk, { name: 'V' + i })).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.mails.length, rows(kiosk).every(([outcome, id, mail]) => outcome === 'error' && id && mail === 'sent')], [MANY, MANY, true]);
});

test('found saved, and the visitor sends other words: a sign off of its own, never lost behind the first', async () => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    assert.equal((await signOff(kiosk, { answers: { 2: 'something else' } })).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.mails.length], [2, 1]);
});

test('a photo that the visitor took out, or added, makes it another sign off: nobody is thanked for a version that is not saved', async () => {
    const session = { ownUploads: ['photos/one.png', 'photos/two.png', 'processed/one.gif'] };
    const WITH = { session, photoSkipped: false, photoId: 'one.png' }, WITHOUT = { session, photoId: null, processedPhotoId: null };
    // the page sends its photo again before every tap, so the same photo has a new name each time
    for (const [first, second, commits] of [[WITH, WITHOUT, 2], [WITHOUT, WITH, 2], [WITH, { ...WITH, photoId: 'two.png' }, 1], [WITH, { ...WITH, photoId: null, processedPhotoId: 'one.gif' }, 1]]) {
        const kiosk = open();
        cut(kiosk);
        assert.match((await signOff(kiosk, first)).body.message, GONE);
        kiosk.look = HERE;
        assert.equal((await signOff(kiosk, second)).status, 200);
        const photos = kiosk.queries.filter(({ sql }) => /^INSERT INTO feedback \(/.test(sql)).map(({ params }) => Boolean(params[3] || params[4]));
        assert.deepEqual([kiosk.commits, photos], [commits, commits === 2 ? [Boolean(first.photoId), Boolean(second.photoId)] : [true]]);
    }
});

test('found saved, and staff deleted it before the second tap: the tap is saved, and nobody is thanked for nothing', async () => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    kiosk.look = NONE;
    assert.equal((await signOff(kiosk)).status, 200);
    assert.equal(kiosk.commits, 2);
});

test('every save has a mark of its own in its row, also when the form sends one', async () => {
    const kiosk = open();
    for (const name of ['Tan', 'Lim']) assert.equal((await signOff(kiosk, { name, email: name + '@example.com', saveId: 'from the form' })).status, 200);
    const marks = [...kiosk.metadata.values()].map((metadata) => JSON.parse(metadata).saveId);
    assert.ok(marks.length === 2 && marks[0] !== marks[1] && marks.every((mark) => /^[0-9a-f-]{36}$/.test(mark)), marks.join(' '));
});

test('found not saved after the visitor was told that it is not known: the next tap is saved', async () => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = NONE;
    await until(() => kiosk.table.length);
    assert.deepEqual([rows(kiosk), card(kiosk)], [[['error', null, null]], ['Not saved because the server hit an error']]);
    assert.match(sheet(kiosk), /The server sent it an error: the save failed, or could not be checked at that moment\./, 'the visitor read "could not check"');
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.impact().saved, kiosk.impact().failed], [2, 1, 1, 1]);
    // the same when the next visitor got the id of the first one, after a crash of MySQL
    const crash = open();
    cut(crash);
    await signOff(crash);
    crash.look = () => [{ metadata: JSON.stringify({ saveId: 'of the next visitor', pledge: 'I pledge' }) }];
    assert.deepEqual([(await signOff(crash)).status, crash.commits, rows(crash)[0]], [200, 2, ['error', null, null]]);
    // also in the moment between the answer and the end of the entry
    const { askAgain, remember, firstTry } = require('../../backend/features/feedback/openSignOffs'), tap = { name: 'Lim', email: 'lim@example.com' };
    remember(tap, { later: { feedbackId: 7, look: async () => 'not-saved', end: new Promise(() => {}) } });
    assert.equal(firstTry(tap, await askAgain(tap)), null);
});

test('the email of a second tap carries the photo of the record, not the one that the page saved again', async () => {
    const session = { ownUploads: ['photos/one.png', 'photos/two.png', 'processed/one.gif', 'processed/two.gif'] };
    for (const [first, second, mailed] of [
        [{ photoId: 'one.png' }, { photoId: 'two.png' }, 'one.png'],
        [{ photoId: 'one.png', processedPhotoId: 'one.gif' }, { photoId: 'two.png', processedPhotoId: 'two.gif' }, 'one.gif'],
        [{ photoId: 'one.png' }, { photoId: 'two.png', processedPhotoId: 'two.gif' }, 'one.png']
    ]) {
        const kiosk = open();
        for (const file of session.ownUploads) {
            fs.mkdirSync(path.join(kiosk.uploads, path.dirname(file)), { recursive: true });
            fs.writeFileSync(path.join(kiosk.uploads, file), 'the picture ' + file); // another photo, and with an email and a name still the same visitor
        }
        cut(kiosk);
        await signOff(kiosk, { session, photoSkipped: false, ...first });
        kiosk.look = HERE;
        assert.equal((await signOff(kiosk, { session, photoSkipped: false, ...second })).status, 200);
        assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, 1]);
        assert.ok(JSON.stringify(kiosk.mails[0]).includes(mailed), mailed);
    }
});

test('staff sent the email before the visitor tapped again: thanked, and no second email', async () => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    kiosk.records.get(kiosk.looks[0]).email_sent = 1;
    const again = await signOff(kiosk);
    assert.deepEqual([again.status, kiosk.commits, kiosk.told, kiosk.mails.length], [200, 1, 1, 0]);
});

// a second tap that found its first try saved, and the button "Send the email" of staff for the same record
async function secondTap(prepare = () => {}, options = {}) {
    const kiosk = open(options);
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    const [id] = kiosk.looks;
    kiosk.record = (sql) => (/^\s*SELECT f\.\*, u\.name/.test(sql) ? [{ id, name: 'Siti', email_encrypted: kiosk.auth.encryptEmail(EMAIL), created_at: new Date(), metadata: '{}' }] : undefined);
    kiosk.answer = kiosk.record;
    kiosk.press = () => request(kiosk, 'POST', `/api/feedback/feedback/${id}/retry-email`, { body: {}, session: { user: { id: 1, username: 'staff', role: 'IT_staff' } } });
    Object.assign(require('../../backend/features/feedback/openSignOffs').WAITS, { again: [5, 5], staff: 5 });
    await prepare(kiosk);
    assert.equal((await signOff(kiosk)).status, 200);
    return kiosk;
}

test('a second tap while staff are sending the email waits for the end of that: none after one that went out, and one after one that did not', async () => {
    const { emailIsDue, WAITS } = require('../../backend/features/feedback/openSignOffs');
    const before = { ...WAITS };
    WAITS.staff = 5;
    for (const [sent, due] of [[1, false], [0, true]]) {
        const record = { email_sent: 0, photo_path: null, processed_photo_path: null }, sending = new Map([[7, false], [8, true]]);
        let end;
        const answer = emailIsDue(7, {}, (sql, [id], callback) => callback(null, id === 7 ? record : null), sending).then((is) => { end = is; });
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(end, undefined, 'it waits');
        record.email_sent = sent;
        sending.delete(7);
        await answer;
        assert.deepEqual([end, sending.has(7)], [due, due]);
    }
    assert.equal(await emailIsDue(7, {}, (sql, values, callback) => callback(null, null), new Map()), false, 'the record is gone');
    assert.equal(await emailIsDue(7, {}, (sql, values, callback) => callback(null, { email_sent: 0 }), new Map([[7, true]])), false, 'theirs went out, and MySQL could not write that down');
    Object.assign(WAITS, before);
});

test('the record cannot be read before the email of a second tap: it is asked again, and then staff can send it', async () => {
    let fails = 2;
    const once = await secondTap((kiosk) => { kiosk.answer = (sql) => (/^SELECT email_sent, photo_path/.test(sql) && fails-- > 0 ? new Error('Connection lost') : kiosk.record(sql)); });
    await until(() => once.table[0].email_state === 'sent');
    assert.equal(once.mails.length, 1);

    const never = await secondTap((kiosk) => { kiosk.answer = (sql) => (/^SELECT email_sent, photo_path/.test(sql) ? new Error('Connection lost') : kiosk.record(sql)); });
    await until(() => never.table[0].email_state === 'failed');
    assert.deepEqual([never.told, never.mails.length, never.table[0].email_ms], [1, 0, 0], '0 ms: the mail server had no part in it');
    assert.deepEqual([(await never.press()).status, never.mails.length], [200, 1]);
});

test('staff press "Send the email" while the email of a second tap is on its way: refused until it has ended, however long that takes', async () => {
    for (const works of [true, false]) {
        let end;
        const kiosk = await secondTap((k) => { k.mailing = () => new Promise((resolve, reject) => { end = works ? resolve : () => reject(new Error('421 busy')); }); });
        await until(() => end);
        kiosk.table[0].email_state = null; // a kiosk whose rows cannot be written
        const pressed = await kiosk.press();
        assert.deepEqual([pressed.status, pressed.body.refused, kiosk.mails.length], [409, true, 1]);
        kiosk.mailing = null;
        end();
        await settle();
        kiosk.table[0].email_state = null;
        assert.deepEqual([(await kiosk.press()).status, kiosk.mails.length], works ? [409, 1] : [200, 2], 'after one that went out not for 2 minutes, after one that failed at once');
    }
});

test('the email of a second tap is waited for as long as it takes, and 2 minutes more', async (t) => {
    let end;
    const kiosk = await secondTap((k) => { k.mailing = () => new Promise((resolve) => { end = resolve; }); });
    await until(() => end);
    kiosk.mailing = null;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const wait = async (ms) => { t.mock.timers.tick(ms); for (let i = 0; i < 50; i++) await new Promise(setImmediate); };
    await wait(3 * 60000);
    const status = async () => { kiosk.table[0].email_state = null; return (await kiosk.press()).status; }; // a kiosk whose rows cannot be written
    assert.equal(await status(), 409, 'still on its way after 3 minutes');
    end();
    await wait(0);
    await wait(119999);
    assert.equal(await status(), 409);
    await wait(1);
    assert.equal(await status(), 200);
});

test('staff sent the email and MySQL could not write that down: the second tap right after it sends none', async () => {
    const kiosk = await secondTap(async (k) => {
        k.answer = (sql) => (/SET email_sent = 1/.test(sql) ? new Error('Connection lost') : k.record(sql));
        assert.deepEqual([(await k.press()).status, k.mails.length], [200, 1]);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual([kiosk.mails.length, kiosk.queries.filter(({ sql }) => /^SELECT email_sent, photo_path/.test(sql)).length], [1, 1], 'and it does not wait to send one later');
});

test('the first email of a normal sign off fails while staff are sending one: a second press is still refused', async () => {
    const kiosk = open();
    const ends = [];
    kiosk.mailing = () => new Promise((resolve, reject) => { ends.push(() => reject(new Error('421 busy'))); });
    assert.equal((await signOff(kiosk)).status, 200);
    await until(() => ends.length === 1);
    kiosk.table[0].email_state = null; // a kiosk whose rows cannot be written
    const id = kiosk.table[0].feedback_id;
    kiosk.answer = (sql) => (/^\s*SELECT f\.\*, u\.name/.test(sql) ? [{ id, name: 'Siti', email_encrypted: kiosk.auth.encryptEmail(EMAIL), created_at: new Date(), metadata: '{}' }] : undefined);
    const press = () => request(kiosk, 'POST', `/api/feedback/feedback/${id}/retry-email`, { body: {}, session: { user: { id: 1, username: 'staff', role: 'IT_staff' } } });
    const first = press();
    await until(() => ends.length === 2);
    ends[0]();
    await settle();
    kiosk.table[0].email_state = null;
    assert.equal((await press()).status, 409);
    ends[1]();
    await first;
    assert.equal(kiosk.mails.length, 2);
});

test('a second tap while the emails are switched off: nothing is asked, and once they are switched on nothing refuses staff', async () => {
    const kiosk = await secondTap(() => {}, { settings: (config) => { config.featureFlags = { ...config.featureFlags, thankYouEmailEnabled: false, badgeEmailEnabled: false }; } });
    assert.deepEqual([kiosk.told, kiosk.mails.length, kiosk.queries.filter(({ sql }) => /^SELECT email_sent, photo_path/.test(sql)).length], [1, 0, 0]);
    Object.assign(kiosk.config.featureFlags, { thankYouEmailEnabled: true });
    assert.deepEqual([(await kiosk.press()).status, kiosk.mails.length], [200, 1]);
});

test('no name or no email, and a photo: the same picture is the same visitor, another one is somebody else, and everybody who is thanked has a row', async () => {
    // the page saves the raw photo again at every tap, and the framed one too when the visitor went back and forward
    const files = { 'photos/raw1.png': 'mine', 'photos/raw2.png': 'mine', 'photos/raw3.png': 'other', 'processed/frame1.png': 'framed', 'processed/frame2.png': 'framed', 'processed/frame3.png': 'framed other' };
    const [first, again, other] = [1, 2, 3].map((n) => ({ photoId: `raw${n}.png`, processedPhotoId: `frame${n}.png` }));
    for (const who of [{ name: '' }, { email: '' }, { name: ' ', email: ' ' }]) {
        const kiosk = open({ settings: (config) => { config.validationRules = { ...config.validationRules, emailRequired: false, nameRequired: false }; } });
        for (const [file, text] of Object.entries(files)) {
            fs.mkdirSync(path.join(kiosk.uploads, path.dirname(file)), { recursive: true });
            fs.writeFileSync(path.join(kiosk.uploads, file), text);
        }
        const tap = (photo) => signOff(kiosk, { session: { ownUploads: Object.keys(files) }, photoSkipped: false, ...who, ...photo });
        cut(kiosk);
        assert.match((await tap(first)).body.message, GONE);
        assert.match((await tap(again)).body.message, GONE);
        assert.equal(kiosk.commits, 1);
        assert.equal((await tap(other)).status, 200, 'somebody else does not wait for the first one');
        assert.equal(kiosk.commits, 2);
        kiosk.look = HERE;
        await until(() => kiosk.table.length === 2);
        const thanked = await tap(again);
        assert.deepEqual([thanked.status, thanked.body.success, kiosk.commits], [200, true, 2], 'thanked, and not saved again');
        assert.equal((await tap(other)).status, 200);
        assert.equal(kiosk.commits, 3, 'that one was never unknown, so nothing is remembered of it');
        assert.equal(kiosk.mails.length, 'email' in who ? 0 : 3);
    }
});

test('no name, and the photo is gone from the disk: nobody is thanked for somebody else. A normal sign off reads no photo', async (t) => {
    const kiosk = open({ settings: (config) => { config.validationRules = { ...config.validationRules, nameRequired: false }; } });
    const reads = t.mock.method(fs, 'readFileSync');
    assert.equal((await signOff(kiosk, { name: '', email: 'mei@example.com', session: { ownUploads: ['photos/raw1.png'] }, photoSkipped: false, photoId: 'raw1.png' })).status, 200);
    assert.equal(reads.mock.calls.filter(({ arguments: [file] }) => /raw1\.png/.test(String(file))).length, 0);
    const tap = () => signOff(kiosk, { name: '', session: { ownUploads: ['photos/raw1.png'] }, photoSkipped: false, photoId: 'raw1.png' });
    cut(kiosk);
    assert.match((await tap()).body.message, GONE);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    assert.deepEqual([(await tap()).status, kiosk.commits], [409, 2]);
});

test('without an email nobody is taken for an earlier visitor, or the next one with the same choices is thanked and not saved', async () => {
    for (const visitor of [{ email: '', name: '' }, { email: ' ', name: 'Siti' }]) {
        const kiosk = open({ settings: (config) => { config.validationRules = { ...config.validationRules, emailRequired: false, nameRequired: false }; } });
        cut(kiosk);
        assert.match((await signOff(kiosk, visitor)).body.message, GONE);
        assert.equal((await signOff(kiosk, visitor)).status, 200, 'the next visitor, while the first one is not known');
        kiosk.look = HERE;
        await until(() => kiosk.table.length === 2);
        assert.equal((await signOff(kiosk, visitor)).status, 200, 'and after the first one was found saved');
        assert.deepEqual([kiosk.commits, kiosk.impact().saved], [3, 3], 'a row for everybody who was thanked, and one for the first');
    }
});

test('names not required, and three visitors with the same email and answers: nobody is thanked for the sign off of another one, and with a name each one is saved', async () => {
    for (const name of ['', ' ', undefined]) {
        const kiosk = open({ settings: (config) => { config.validationRules = { ...config.validationRules, nameRequired: false }; } });
        cut(kiosk);
        assert.match((await signOff(kiosk, { name })).body.message, GONE);
        assert.match((await signOff(kiosk, { name })).body.message, GONE, 'while the first one is not known');
        assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, 0]);
        kiosk.look = HERE;
        await until(() => kiosk.table.length);
        for (let i = 0; i < 2; i++) {
            const { status, body } = await signOff(kiosk, { name });
            assert.deepEqual([status, body], [409, { success: false, message: 'This email address and these answers are saved already. If you sent them, you are done. If somebody else did, go back, use your own email address and submit again.' }]);
        }
        // the email belongs to the record, so it goes out once
        assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length, kiosk.impact().saved], [1, 1, 1, 1]);
        for (const own of [{ name, email: 'own@example.com' }, { name: 'Ben' }]) assert.equal((await signOff(kiosk, own)).status, 200);
        assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.impact().saved], [3, 3, 3]);
    }
});

test('a second tap without a name: the row of the first try knows whether an email was due', async () => {
    for (const [off, state] of [[true, 'none'], [false, 'sent']]) {
        const kiosk = open({ settings: (config) => {
            config.validationRules = { ...config.validationRules, nameRequired: false };
            if (off) config.featureFlags = { ...config.featureFlags, thankYouEmailEnabled: false, badgeEmailEnabled: false };
        } });
        cut(kiosk);
        await signOff(kiosk, { name: '' });
        kiosk.look = HERE;
        await until(() => kiosk.table.length);
        assert.deepEqual(rows(kiosk)[0][2], null);
        assert.equal((await signOff(kiosk, { name: '' })).status, 409);
        await until(() => kiosk.table[0].email_state !== null && kiosk.table[0].email_state !== 'queued');
        assert.deepEqual([rows(kiosk)[0][2], kiosk.table.length, kiosk.mails.length], [state, 1, off ? 0 : 1]);
    }
});

test('a visitor who left before anybody could check: found saved later, and never "the server answered"', async () => {
    const kiosk = open();
    cut(kiosk);
    const { onCommit } = kiosk;
    kiosk.onCommit = (answer) => { kiosk.leave(); onCommit(answer); };
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    assert.deepEqual([rows(kiosk), card(kiosk)], [[['client_gone', kiosk.looks[0], null]], ["Saved, but the visitor's screen left first"]]);
    assert.match(sheet(kiosk), /Its connection ended before the answer had gone out, so it probably did not show one\./);
    assert.doesNotMatch(sheet(kiosk), /The server sent/);
    // the recorder had stopped waiting for this one before the connection broke, so its row is in already
    const late = open({ goneWaitMs: 5 });
    let go;
    late.look = HERE;
    late.onCommit = (answer) => { late.leave(); go = answer; };
    const sent = signOff(late);
    await until(() => late.table.length);
    late.look = null;
    go(lost());
    await sent;
    assert.deepEqual(rows(late), [['client_gone', null, null]]);
    late.look = HERE;
    await until(() => late.table[0].feedback_id);
    assert.deepEqual([rows(late), late.commits], [[['saved_late', late.looks[0], null]], 1]);
    // and when nothing was saved, that row stays as it is
    const none = open({ goneWaitMs: 5 });
    none.look = NONE;
    none.onCommit = (answer) => { none.leave(); go = answer; };
    const second = signOff(none);
    await until(() => none.table.length);
    none.look = null;
    go(lost());
    await second;
    none.look = NONE;
    const asked = none.looks.length;
    await until(() => none.looks.length > asked);
    await settle();
    assert.deepEqual(rows(none), [['client_gone', null, null]]);
});

test('the email that a second tap is due stands in the row of the first one, also when it never starts', async (t) => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    breakLine(t, 'response sent in');
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([rows(kiosk).map(([outcome, , mail]) => [outcome, mail]), kiosk.impact().emailsUnknown], [[['error', 'queued']], 1]);
});

test('a second tap whose last page cannot be made says that it is saved, never "try again", and the next one gets the email', async (t) => {
    const kiosk = open();
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    const mend = breakLine(t, 'Feedback submitted');
    assert.match((await signOff(kiosk)).body.message, /^Your feedback is saved, so please do not send it again/);
    assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, 0]);
    mend();
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, 1]);
});

test('a sign off that was found saved is forgotten after 15 minutes, and takes nothing newer with it', async (t) => {
    const plain = setTimeout, ends = []; // the ends of the 15 minutes, which come when this test calls them
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => (ms === 15 * 60 * 1000 ? { unref() { ends.push(work); } } : plain(work, ms, ...rest)));
    const found = async () => {
        const kiosk = open();
        cut(kiosk);
        await signOff(kiosk);
        kiosk.look = HERE;
        await until(() => kiosk.table.length);
        return kiosk;
    };
    const old = await found();
    ends.pop()();
    assert.equal((await signOff(old)).status, 200);
    assert.equal(old.commits, 2, 'a sign off of its own');

    const kiosk = await found();
    const other = { answers: { 2: 'something else' } }, [first] = kiosk.looks;
    cut(kiosk, (id, metadata) => (id === first ? [{ metadata }] : lost())); // MySQL knows the first one, and not yet the second
    kiosk.away = true;
    assert.match((await signOff(kiosk, other)).body.message, GONE);
    assert.equal(kiosk.commits, 2);
    ends.pop()();
    assert.match((await signOff(kiosk, other)).body.message, GONE);
    assert.equal(kiosk.commits, 2);
});

test('with the recorder off a second tap is still not saved twice', async () => {
    const kiosk = open({ tracing: false });
    cut(kiosk);
    await signOff(kiosk);
    assert.match((await signOff(kiosk)).body.message, GONE);
    kiosk.look = HERE;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.mails.length, kiosk.table.length], [1, 1, 0]);
});

// ---- a row that could not be written ----

test('a second write that hangs counts as not in the records until it is in', async () => {
    open();
    const { rowFor, unrecorded } = store();
    const at = new Date(), write = rowFor(at), count = () => unrecorded(at.getTime(), at.getTime());
    assert.equal(count(), 1);
    await write(async () => {});
    assert.equal(count(), 0);
    let end;
    const second = write(() => new Promise((resolve) => { end = resolve; }));
    assert.equal(count(), 1);
    end();
    await second;
    assert.equal(count(), 0);
    // a note that only adds to a row leaves the sign off in the records, and a row after it counts again
    const note = write(() => new Promise((resolve) => { end = resolve; }), true);
    assert.equal(count(), 0);
    end();
    await note;
    write(() => new Promise(() => {}));
    assert.equal(count(), 1);
});

test('a row whose write fails is kept and written once, and its email comes after it', async () => {
    let fails = 1;
    const seen = [];
    const kiosk = open();
    const { addTrace } = kiosk.store;
    kiosk.store.addTrace = async (row, again) => { seen.push(again); if (fails-- > 0) throw new Error('a short fault'); return addTrace(row); };
    const from = Date.now();
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.table.length, store().unrecorded(from, Date.now())], [0, 1]);
    await Promise.all([store().tryAgain(), store().tryAgain()]);
    await settle();
    assert.deepEqual([rows(kiosk).map(([outcome, , mail]) => [outcome, mail]), seen], [[['saved', 'sent']], [false, true]]);
    await store().tryAgain();
    assert.deepEqual([kiosk.table.length, store().unrecorded(from, Date.now())], [1, 0]);
});

test('the notes about the email of a second tap are tried again like the row, and until then no page says that none was sent', async () => {
    let away = false;
    const kiosk = open(), { setEmail } = kiosk.store, from = Date.now();
    kiosk.store.setEmail = async (...note) => { if (away) throw new Error('the connection broke'); return setEmail(...note); };
    cut(kiosk);
    await signOff(kiosk);
    kiosk.look = HERE;
    await until(() => kiosk.table.length);
    away = true;
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.mails.length, rows(kiosk)], [1, [['error', kiosk.looks[0], null]]], 'the email went out, and nothing says so yet');
    assert.equal(store().unrecorded(from, Date.now()), 0, 'the sign off itself is in the records');
    const line = (await nowOf(kiosk.table[0])).email.text, during = (later) => words.during(
        { visitors: 'ok', during: kiosk.impact(later), open: true }, { short: String, clock: String }).lines.join(' ');
    assert.equal(line, 'None is recorded. The server answered this sign off with an error. After that an email goes out only when the visitor sends the same again or staff send it.');
    assert.match(during(), /^It got an error as the answer after the save\. No thank you email is recorded for it, and the visitor may think/);
    assert.match(during(new Date()), /after the save\. Its thank you email went out later\./, 'the saved feedback says so, also before the row does');
    await store().tryAgain();
    await settle();
    assert.equal(rows(kiosk)[0][2], null, 'MySQL is still away');
    away = false;
    await store().tryAgain();
    await settle();
    assert.deepEqual([rows(kiosk), kiosk.table[0].email_ms >= 0], [[['error', kiosk.looks[0], 'sent']], true]);
    assert.match(during(), /^Thank you emails: 1 sent\./);
});

test('a newer row for the same sign off is written after the old one, whose write is still on its way', async () => {
    const write = open() && store().rowFor(new Date(5));
    const done = [];
    let go;
    write(async () => { await new Promise((resolve) => { go = resolve; }); done.push('old'); });
    const newer = write(async (again) => { done.push(['newer', again]); });
    await settle();
    assert.deepEqual(done, []);
    go();
    assert.deepEqual([await newer, done, store().unrecorded(5, 5)], [true, ['old', ['newer', true]], 0]);
});

test('the rows that wait are tried again by themselves after 5 seconds, also when the last one found no place', async (t) => {
    const { rowFor, unrecorded, MAX_WAITING } = open() && store();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let away = true;
    const write = async () => { if (away) throw new Error('away'); };
    const own = () => unrecorded(5000, 5999);
    for (let i = 0; i < MAX_WAITING; i++) rowFor(new Date(5000 + i))(write);
    await settle();
    let go;
    rowFor(new Date(5999))(() => new Promise((resolve) => { go = resolve; }));
    t.mock.timers.tick(5000);
    await settle();
    go(); // while this write was on its way there was no place for the one that failed
    await settle();
    away = false;
    t.mock.timers.tick(4999);
    await settle();
    assert.equal(own(), MAX_WAITING);
    t.mock.timers.tick(1);
    await settle(MAX_WAITING);
    assert.equal(own(), 1, 'only the lost one is left');
});

test('one row that MySQL never takes does not hold up the others, and the memory has a limit', async () => {
    const { rowFor, tryAgain, unrecorded, MAX_WAITING } = open() && store();
    const at = (ms) => new Date(ms), done = [];
    let away = true;
    const bad = rowFor(at(1))(async () => { throw new Error('never'); });
    const good = [2, 3, 4].map((ms) => rowFor(at(ms))(async () => { if (away) throw new Error('away'); done.push(ms); }));
    await settle();
    assert.equal(unrecorded(1, 4), 4);
    away = false;
    await tryAgain();
    assert.deepEqual([done, unrecorded(1, 4)], [[], 4], 'the bad one was first, and a round ends at the first failure');
    await tryAgain();
    assert.deepEqual([done, unrecorded(1, 4), await Promise.all(good)], [[2, 3, 4], 1, [true, true, true]]);
    let last;
    for (let i = 0; i < MAX_WAITING + 5; i++) {
        last = rowFor(at(1000 + i))(async () => { throw new Error('away'); });
        await settle(1);
    }
    assert.equal(await last, false, 'no place left');
    assert.deepEqual([unrecorded(1000, 9999), unrecorded(1, 1)], [MAX_WAITING + 5, 1], 'the ones without a place are still counted');
    for (let i = 0; i < 1000; i++) rowFor(at(9000))(async () => { throw new Error('away'); });
    await settle(1100);
    assert.equal(unrecorded(1, 9999), MAX_WAITING + 1000, 'that list has a limit too');
    assert.equal(await rowFor(at(20000))(async () => { throw new Error('away'); }, true), false);
    assert.equal(unrecorded(20000, 20000), 0, 'a note without a place is lost, and its sign off is still in the records');
    void bad;
});

test('a commit that the database refused is not saved', async () => {
    const kiosk = open();
    kiosk.onCommit = (answer) => answer(Object.assign(new Error('Got error 28 during COMMIT'), { errno: 1180, sqlState: 'HY000' }));
    const { body } = await signOff(kiosk);
    assert.match(body.message, /Please try again/);
    assert.deepEqual([kiosk.table[0].outcome, kiosk.impact().failed, kiosk.impact().unknown], ['error', 1, 0]);
});

// ---- the visitor's screen ----

test('a visitor who leaves during the save, and an answer that is cut off: saved, and never "the server answered"', async () => {
    const kiosk = open();
    kiosk.onCommit = (answer) => { kiosk.leave(); answer(); };
    await signOff(kiosk);
    kiosk.onCommit = null;
    // the walls are told right after the answer was handed over, before it has gone out
    require.cache[path.join(ROOT, 'backend/features/tree/routes.js')].exports.nudgeTreeScreens = () => {
        Object.defineProperty(kiosk.res, 'writableFinished', { get: () => false }); // the stand in connection is never slow
        assert.equal(kiosk.res.writableEnded, true);
        kiosk.leave();
    };
    await signOff(kiosk);
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.feedback_id !== null, r.reply_ms, r.email_state]), [['client_gone', true, null, 'sent'], ['client_gone', true, null, 'sent']]);
    assert.deepEqual(card(kiosk), Array(2).fill("Saved, but the visitor's screen left first"));
    for (const row of kiosk.table) assert.doesNotMatch(page.rfSheet(row), /The server sent/);
});

test('a visitor who left while the save was still going on: not known, and saved late once it ends', async () => {
    const kiosk = open({ goneWaitMs: 5 });
    let go;
    kiosk.onCommit = (answer) => { kiosk.leave(); go = answer; };
    const sent = signOff(kiosk);
    await until(() => kiosk.table.length);
    assert.deepEqual([kiosk.table[0].outcome, kiosk.table[0].feedback_id], ['client_gone', null]);
    assert.deepEqual([kiosk.impact().failed, kiosk.impact().unknown], [0, 1]);
    assert.deepEqual(card(kiosk), ["The visitor's screen left before the save finished"]);
    const states = [];
    const watched = kiosk.table;
    go();
    await sent;
    assert.equal(kiosk.table.length, 1);
    assert.notEqual(kiosk.table, watched);
    states.push(kiosk.table[0].outcome, kiosk.table[0].email_state);
    assert.deepEqual(states, ['saved_late', 'sent']);
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().late, kiosk.impact().unknown], [1, 1, 0]);
});

test('a visitor who left and nothing was saved: not saved, not "not known"', async () => {
    const kiosk = open({ answer: (sql) => { if (/^\s*INSERT INTO feedback /i.test(sql)) { kiosk.leave(); return new Error('Data too long'); } return undefined; } });
    await signOff(kiosk);
    assert.deepEqual([kiosk.table[0].outcome, kiosk.table[0].feedback_id], ['client_gone', null]);
    assert.deepEqual(card(kiosk), ["Not saved, and the visitor's screen left first"]);
    assert.deepEqual([kiosk.impact().failed, kiosk.impact().unknown], [1, 0]);
});

test('a visitor who left while waiting in the line of saves still gets a row, and it is put right when the save ends', async () => {
    const kiosk = open({ goneWaitMs: 5 });
    let go;
    kiosk.onCommit = (answer) => { kiosk.onCommit = null; go = answer; };
    const first = signOff(kiosk);
    await until(() => go);
    const second = signOff(kiosk, { ip: '192.168.50.78', email: 'lim@example.com' });
    await settle();
    kiosk.leave();
    await until(() => kiosk.table.length);
    assert.deepEqual([kiosk.table[0].outcome, kiosk.table[0].line_ms], ['client_gone', null]);
    assert.deepEqual([kiosk.impact().received, kiosk.impact().unknown], [1, 1]);
    go();
    await Promise.all([first, second]);
    const late = kiosk.table.find((r) => r.outcome === 'saved_late');
    assert.ok(late.feedback_id && Number.isInteger(late.line_ms) && Number.isInteger(late.gate_ms), 'the late row holds the steps that came later');
    assert.equal(late.waited_behind, 1);
    assert.deepEqual([kiosk.table.length, kiosk.impact().saved, kiosk.commits], [2, 2, 2]);
});

test('an open journey goes on with the row of the late save', () => {
    const rf = vm.runInContext('rf', page), row = (id, outcome, more) => ({ id, outcome, server: 'main', received_at: '2026-12-01T02:00:00.000Z', ...more });
    const list = (...rows) => { rf.traces = new Map(rows.map((t) => [String(t.id), t])); };
    try {
        rf.openId = '7';
        rf.openTrace = row(7, 'client_gone');
        list(row(9, 'saved_late', { server: 'kiosk' }), row(10, 'saved_late', { received_at: '2026-12-01T02:00:01.000Z' }), row(11, 'saved'));
        assert.equal(page.rfOpenRow().id, 7, 'another sign off is never shown in its place');
        list(row(12, 'saved_late'));
        assert.deepEqual([page.rfOpenRow().id, rf.openId], [12, '12']);
        rf.openTrace = null;
        rf.openId = '99';
        assert.equal(page.rfOpenRow(), null);
    } finally {
        rf.openId = null;
        rf.openTrace = null;
        rf.traces = new Map();
    }
});

test('a late save is recorded although the first write of its row failed', async () => {
    let failed = 0;
    const kiosk = open({ goneWaitMs: 5, store: { addTrace: async () => { failed++; throw new Error('a short fault'); } } });
    let go;
    kiosk.onCommit = (answer) => { kiosk.leave(); go = answer; };
    const sent = signOff(kiosk);
    await until(() => failed);
    go();
    await sent;
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.email_state]), [['saved_late', 'sent']]);
});

test('the email of a late row: due first, then how it ended, also when the first of the two writes is slow', async () => {
    const written = [];
    const setEmail = async (key, email) => {
        if (email.state === 'queued') await new Promise((resolve) => setTimeout(resolve, 40));
        written.push([Number.isInteger(key.feedbackId), email.state]);
    };
    const kiosk = open({ goneWaitMs: 5, store: { setEmail } });
    let go;
    kiosk.onCommit = (answer) => { kiosk.leave(); go = answer; };
    const sent = signOff(kiosk);
    await until(() => kiosk.table.length);
    go();
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(written, [[true, 'queued'], [true, 'sent']]);
});

test('the recorder only reads an answer: one it cannot read still goes out, and one that says nothing of an email leaves it open', async () => {
    const answerWith = async (body) => {
        const kiosk = open();
        let sent = null, end = null;
        const res = { statusCode: 200, json(given) { sent = given; }, end() {}, on(name, step) { if (name === 'finish') end = step; } };
        const passed = await new Promise((resolve) => { kiosk.recorder({ method: 'POST', path: '/submit-feedback', body: {} }, res, () => resolve(true)); });
        res.json(body);
        end();
        await settle();
        assert.equal(passed && sent, body);
        return kiosk.table[0].email_state;
    };
    assert.equal(await answerWith({ success: true, get data() { throw new Error('no data'); } }), null);
    assert.equal(await answerWith({ success: true, data: {} }), null);
    assert.equal(await answerWith({ success: false, data: { emailQueued: true } }), null);
    assert.equal(await answerWith({ success: true, data: { emailQueued: true } }), 'queued');
});

test('a clock that is set back does not put saves ahead of a sign off that had none', () => {
    const rows = [];
    const clock = { t: 5000000 };
    const { createTracer } = require('../../backend/features/trace/submissionTrace');
    const tracer = createTracer({ addTrace: async (row) => { rows.push(row); } }, { now: () => clock.t, tracingOn: () => true });
    const run = () => { const trace = tracer.newTrace('main', null); for (const step of ['line_left', 'gate_passed', 'released', 'replied']) trace.mark(step); trace.finish(200, false); };
    run(); run();
    clock.t -= 3600000;
    run();
    assert.deepEqual(rows.map((row) => row.waitedBehind), [0, 0, 0]);
});

// ---- more than one ----

test('genuine sign offs one after another and at the same moment are all saved, each with its own id', async () => {
    const kiosk = open();
    await signOff(kiosk);
    await signOff(kiosk);
    const both = await Promise.all([signOff(kiosk, { ip: '192.168.50.81' }), signOff(kiosk, { ip: '192.168.50.82', email: 'lim@example.com' })]);
    assert.deepEqual(both.map((a) => a.status), [200, 200]);
    assert.equal(kiosk.commits, 4);
    assert.equal(new Set(kiosk.table.map((r) => r.feedback_id)).size, 4);
    assert.equal(kiosk.impact().saved, 4);
});

test('a sign off stopped by the daily limit is no failure', async () => {
    const kiosk = open({
        settings: (config) => { config.validationRules = { ...config.validationRules, dailySubmissionLimitPerEmail: 1 }; },
        answer: (sql) => (/FROM users/.test(sql) ? [{ id: 7, email_encrypted: kiosk.auth.encryptEmail(EMAIL), visit_count: 1 }] : /COUNT\(\*\) AS count/.test(sql) ? [{ count: 5 }] : undefined)
    });
    assert.equal((await signOff(kiosk)).status, 429);
    const { answer } = kiosk;
    kiosk.answer = (sql) => { if (/COUNT\(\*\) AS count/.test(sql)) kiosk.leave(); return answer(sql); };
    await signOff(kiosk); // this visitor leaves during the check
    assert.deepEqual([kiosk.impact().limit, kiosk.impact().failed], [2, 0]);
    const told = kiosk.table.map((row) => /The server sent it the answer that this email/.test(page.rfSheet(row)));
    assert.deepEqual(told, [true, false]);
});

// ---- without the database, without the recorder ----

test('a database that does not answer, a recorder that cannot write and a recorder that is off', async () => {
    const down = open({ answer: () => new Error('connect ECONNREFUSED') });
    assert.equal((await signOff(down)).status, 500);
    assert.equal(down.table[0].feedback_id, null);
    assert.equal(down.impact().saved, 0);
    const deaf = open({ store: { addTrace: async () => { throw new Error('no table'); } } });
    assert.equal((await signOff(deaf)).status, 200);
    assert.deepEqual([deaf.commits, deaf.told, deaf.mails.length], [1, 1, 1]);
    const off = open({ tracing: false });
    assert.equal((await signOff(off)).status, 200);
    assert.deepEqual([off.table.length, off.commits, off.mails.length], [0, 1, 1]);
});

// ---- what the pages say ----

test('the page and the server read every kind of row the same way', () => {
    const { saveState } = require('../../backend/features/trace/saveState');
    const seen = {};
    for (const outcome of ['saved', 'saved_late', 'error', 'daily_limit', 'client_gone', 'save_unknown', null, 'something new'])
        for (const feedback_id of [null, undefined, 43]) for (const line_ms of [null, 0]) for (const save_ms of [null, 0]) {
            const row = { outcome, feedback_id, line_ms, save_ms };
            const state = saveState(row);
            assert.equal(page.rfSaveState(row), state, JSON.stringify(row));
            assert.equal(page.rfOutcome(row).saved, { saved: true, 'not-saved': false, unknown: null }[state], JSON.stringify(row));
            if (feedback_id === 43) assert.equal(state, 'saved');
            seen[state] = (seen[state] || 0) + 1;
        }
    assert.deepEqual(Object.keys(seen).sort(), ['not-saved', 'saved', 'unknown']);
    assert.equal(saveState({ outcome: 'client_gone', feedback_id: null, line_ms: null, save_ms: null }), 'unknown', 'it still waited in the line');
});

test('the journey says what the server sent, not what the visitor saw', async () => {
    const base = { id: 1, received_at: 1000, committed_at: 1500, line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, email_state: 'sent', email_ms: 900 };
    const rf = vm.runInContext('rf', page);
    const text = async (more) => {
        const row = { ...base, ...more };
        rf.now = await nowOf(row);
        return page.rfSheet(row).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    };
    assert.match(await text({ outcome: 'saved', feedback_id: 43 }), /answer that the feedback is saved\. Whether the visitor saw it is not recorded\./);
    const error = await text({ outcome: 'error', feedback_id: 43, email_state: null });
    assert.match(error, /Feedback 43/);
    assert.match(error, /sent it an error after the save/);
    assert.match(error, /The server sent an error back to the visitor's screen/);
    assert.doesNotMatch(error, /was not saved/);
    const wrote = /wrote it to the database/;
    assert.match(await text({ outcome: 'saved', feedback_id: 43 }), wrote);
    for (const row of [{ outcome: 'error' }, { outcome: 'client_gone' }, { outcome: 'client_gone', save_ms: null }]) assert.doesNotMatch(await text({ ...row, feedback_id: null }), wrote);
    assert.doesNotMatch(await text({ outcome: 'saved', feedback_id: null }), /Feedback null/);
    assert.match(await text({ outcome: 'saved', feedback_id: 43, email_state: 'failed' }), /Email Nothing confirmed that it was sent\. The try ended after 900 ms\./);
    assert.match(await text({ outcome: 'error', feedback_id: null, committed_at: null }), /Email None was due, because this sign off was not saved\. Leaf There is no leaf, because this sign off was not saved\./);
    const unknown = await text({ outcome: 'save_unknown', feedback_id: null, committed_at: null, email_state: null });
    assert.match(unknown, /The database did not confirm the save/);
    assert.match(unknown, /Leaf Not known, because it is not known whether this sign off was saved\./);
    assert.match(unknown, /It is not known whether this was saved .*Look on the Feedback page .*If the name is listed there with a time near today, it was saved\./);
    assert.match(unknown, /Email None was sent, because the visitor was not told/);
    assert.match(error, /Email None is recorded\. The server answered this sign off with an error\. After that an email goes out only when the visitor sends the same again or staff send it\./);
    assert.doesNotMatch(error, /Look on the Feedback page/);
    assert.equal(page.rfOutcome({ outcome: 'save_unknown', feedback_id: null }).kind, 'person', 'not red like a lost feedback');
    assert.deepEqual([['saved', 'failed'], ['saved', 'sent'], ['error', 'failed']].map(([outcome, email]) => /data-kind="(\w+)".*<b>(.*)<\/b>/.exec(page.rfRow({ outcome, feedback_id: 7, email_state: email })).slice(1)), [['person', 'Saved, but the first email failed'], ['ok', 'Saved'], ['person', 'Saved, after a first answer that was an error']]);
    assert.doesNotMatch(unknown, /sign off was not saved|Feedback 43/);
    assert.match(await text({ outcome: 'save_unknown', feedback_id: null, reply_ms: null }), /Its connection ended before the answer had gone out/);
    rf.now = null;
});

test('the impact of an incident: a save answered with an error is no failure and no proof, and is named', () => {
    const impact = require('../../backend/features/maintenance/impact');
    const MIN = 60000, end = Date.parse('2026-12-20T04:00:00Z');
    const ctx = { test: false, clock: () => '12:00', at: () => 'at 12:00', short: (s) => Math.round(s / 60) + ' min' };
    const row = (t, outcome, more = {}) => ({ t, outcome, feedback_id: null, visit: `a-${t}`, server: 'main', line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, committed_at: new Date(t).toISOString(), wall2d_ms: null, wall3d_ms: null, ...more });
    const win = { from: end - 30 * MIN, to: end, realTo: end, open: false, cut: false, afterTo: end + 60 * MIN, reopened: false };
    const read = (journeys, incident = {}, more = {}) => impact.receipt(incident, { journeys, saved: { rows: [], cut: null }, walks: [], snaps: [] }, win, end + 120 * MIN, end - 100 * MIN, more);
    const saved = (t, more) => row(t, 'saved', { feedback_id: 50, ...more }), erred = (t, more) => row(t, 'error', { feedback_id: 43, emailed_at: null, ...more });

    const only = read([erred(end - 5 * MIN), row(end - 4 * MIN, 'save_unknown'), erred(end + 5 * MIN), row(end + 6 * MIN, 'saved_late', { feedback_id: 44 }), row(end + 7 * MIN, 'save_unknown')]);
    assert.deepEqual([only.after.firstSignOff, only.after.failedBefore, only.after.unknownBefore, only.after.savedOnlyBefore], [null, 0, 1, 2]);
    assert.match(words.recovery(only, ctx)[0], /^The records show no visitor sign off saved without a problem in the hour after it ended\. 2 sign offs were saved, but the visitor got an error or had left over a minute before\. For 1 sign off it is not known whether it was saved\.$/);
    const during = words.during(only, ctx);
    assert.match(during.lead, /^At least 1 of 2 sign offs/);
    const lead = (...rows) => words.during(read(rows), ctx).lead;
    const lost = (n) => row(end - n * MIN, 'save_unknown'), span = ' sent while this incident was open ';
    assert.equal(lead(lost(5)), 'The one sign off' + span + 'is not known to be saved.');
    assert.equal(lead(lost(5), lost(4)), 'None of the 2 sign offs' + span + 'is known to be saved.');
    assert.equal(lead(row(end - 5 * MIN, 'error')), '0 of 1 sign off' + span + 'were saved.');
    assert.equal(lead(saved(end - 5 * MIN), saved(end - 4 * MIN), lost(3)), 'At least 2 of 3 sign offs' + span + 'were saved.');
    assert.match(during.lines[0], /No thank you email is recorded for it/);
    assert.match(during.lines[1], /search the visitor's name on the Feedback page\.$/);
    assert.match(during.lines[0], /^It got an error as the answer after the save/);
    const two = read([erred(end - 5 * MIN), erred(end - 4 * MIN), row(end - 3 * MIN, 'error')]);
    assert.match(words.during(two, ctx).lines[0], /^All the saved ones got an error as the answer after the save/);
    assert.match(during.lines[1], /^For 1 sign off it is not known whether it was saved/);
    assert.ok(!during.lines.some((text) => /failed: the save went wrong/.test(text)));

    const limited = read([row(end + 5 * MIN, 'daily_limit'), saved(end + 9 * MIN)]);
    assert.deepEqual([limited.after.failedBefore, limited.after.savedOnlyBefore, limited.after.unknownBefore], [0, 0, 0]);
    assert.ok(!during.lines.some((text) => /Thank you emails/.test(text)), 'after an error answer no email was started');
    const open = words.during(read([saved(end - 5 * MIN)]), ctx);
    assert.ok(open.lines.includes('Thank you emails: 0 sent, 1 with no result recorded.'), open.lines.join());
    // a sign off that nobody could check is neither a saved one nor a lost one after the end as well
    const after = (n) => row(end + n * MIN, 'save_unknown');
    assert.match(words.recovery(read([after(5)]), ctx)[0], /^No visitor sign off is known to be saved in the hour after it ended\. For 1 sign off/);
    assert.match(words.recovery(read([after(5), saved(end + 9 * MIN)]), ctx)[0], /^A visitor sign off was saved 9 min after it ended \(12:00\)\. For 1 earlier sign off/);
    assert.match(words.recovery(read([row(end + 5 * MIN, 'error')]), ctx)[0], /^The records show no saved visitor sign off in the hour after it ended\. 1 sign off failed/);

    const then = read([erred(end + 5 * MIN), row(end + 6 * MIN, 'error'), saved(end + 9 * MIN), erred(end + 10 * MIN)]);
    assert.deepEqual([then.after.firstSignOff.afterMs, then.after.failedBefore, then.after.savedOnlyBefore], [9 * MIN, 1, 1]);
    assert.match(words.recovery(then, ctx)[0], /^A visitor sign off was saved 9 min after it ended \(12:00\)\. 1 sign off failed before it\. 1 earlier sign off was saved, but the visitor got an error or had left over a minute before\.$/);
    assert.equal(words.recovery(read([saved(end + 5 * MIN)]), ctx)[0], 'The first visitor sign off was saved 5 min after it ended (12:00).');

    // an outage nobody saw end only asks whether the database answered again, and a confirmed save shows that
    const unseen = read([erred(end + 5 * MIN)], {}, { endKnown: false });
    assert.equal(unseen.after.firstSignOff.afterMs, 5 * MIN);
    assert.equal(unseen.after.savedOnlyBefore, 0);

    // it came in during the incident and hung: the database confirmed it after the end
    const hung = read([saved(end - 2 * MIN, { committed_at: new Date(end + 2 * MIN).toISOString() }), saved(end - 3 * MIN)]);
    assert.equal(hung.after.firstSignOff.afterMs, 2 * MIN);
    assert.equal(words.recovery(hung, ctx)[0], 'The first visitor sign off was saved 2 min after it ended (12:00).');
    assert.equal(read([erred(end - 2 * MIN, { committed_at: new Date(end + 2 * MIN).toISOString() })]).after.savedOnlyBefore, 1);

    // nothing recorded is not nobody
    assert.equal(words.during(read([]), ctx).lead, 'The records show no visitor sign off that came in or was saved while this incident was open.');
    const going = impact.receipt({}, { journeys: [], walks: [], snaps: [] }, { ...win, open: true, afterTo: null }, end, end - 100 * MIN);
    assert.ok(words.during(going, ctx).soft.includes('A sign off that is still being saved is only recorded once it ends.'));
    assert.ok(!words.during(read([]), ctx).soft.some((text) => /still being saved/.test(text)));

    // a kiosk server incident: the leaf of such a save on a wall still shows that the kiosk server gave it out
    const kioskDown = { detector: 'services', kind: 'down', subject: 'kiosk' };
    const wall = read([erred(end + 5 * MIN, { server: 'kiosk', wall2d_ms: 2000 })], kioskDown);
    assert.equal(wall.after.firstSignOff.via, 'wall');
    assert.equal(wall.after.savedOnlyBefore, 0, 'it is the proof itself');
    const both = read([erred(end + 5 * MIN, { server: 'kiosk' }), saved(end + 8 * MIN, { server: 'kiosk' })], kioskDown);
    assert.match(words.recovery(both, ctx)[0], /^A sign off through the kiosk server was saved 8 min after it ended \(12:00\)\. 1 earlier sign off was saved, but/);
    const none = read([erred(end + 5 * MIN, { server: 'kiosk' })], kioskDown);
    assert.equal(none.after.firstSignOff, null);
    assert.match(words.recovery(none, ctx)[0], /^The records show no sign off saved through the kiosk server without a problem and no new leaf on a wall screen in the hour after it ended\. 1 sign off was saved, but the visitor got an error/);
    assert.match(words.recovery(read([], kioskDown), ctx)[0], /^The records show no sign off saved through the kiosk server and no new leaf on a wall screen in the hour after it ended\.$/);
    const cut = row(end + 5 * MIN, 'save_unknown', { server: 'kiosk' });
    assert.match(words.recovery(read([cut], kioskDown), ctx)[0], /^No sign off is known to be saved through the kiosk server or to have reached a wall screen in the hour after it ended[.] For 1 sign off/);
    assert.match(words.recovery(read([cut, saved(end + 8 * MIN, { server: 'kiosk' })], kioskDown), ctx)[0], /^A sign off through the kiosk server was saved 8 min after it ended/);
    // a leaf that a wall loaded later than the first proof, or after the hour, does not hide the save itself
    for (const [wall3d_ms, more, sentence] of [[9 * MIN, [saved(end + 2 * MIN, { server: 'kiosk' })], /^A sign off through the kiosk server was saved 2 min after it ended \(12:00\)\. 1 earlier sign off/],
        [70 * MIN, [], /^The records show no sign off saved through the kiosk server without a problem .* 1 sign off was saved, but/]]) {
        const slow = read([erred(end + MIN, { server: 'kiosk', wall3d_ms }), ...more], kioskDown);
        assert.equal(slow.after.savedOnlyBefore, 1);
        assert.match(words.recovery(slow, ctx)[0], sentence);
    }
    // "the tablets kept working" needs an answer too
    assert.equal(read([erred(end - 5 * MIN), saved(end - 4 * MIN)], kioskDown).tabletsSaved, 1);
});

test('a save that hung over the end of an incident is found, however long the incident was and also when it came in before it', async () => {
    const impact = require('../../backend/features/maintenance/impact');
    const MIN = 60000, end = Date.parse('2026-12-20T04:00:00Z');
    const table = [];
    const add = (receivedAt, savedAt) => table.push({ id: table.length + 1, t: receivedAt, received_at: new Date(receivedAt), committed_at: new Date(savedAt), outcome: 'saved', feedback_id: 50 + table.length, server: 'main', line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, email_state: 'sent' });
    // reads the rows of a stretch by the time they came in, like the real one
    const load = async (from, to) => ({ journeys: table.filter((r) => r.t >= from && r.t <= to), walks: [], snaps: [], health: [], incidents: [] });
    const receipt = (from) => impact.forIncident({ opened_at: new Date(from), resolved_at: new Date(end) }, { load, oldest: async () => end - 9000 * MIN, tracing: () => true, snapEvery: () => 5 * MIN, now: end + 120 * MIN });
    add(end - 2000, end + 3000);
    for (const minutes of [1 / 60, 10, 24 * 60, 24 * 60 + 3, 25 * 60]) {
        const read = await receipt(end - minutes * MIN);
        assert.equal(read.after.firstSignOff && read.after.firstSignOff.afterMs, 3000, `${minutes} minutes`);
    }
    // the stretches of a long incident overlap nowhere: each sign off counts once
    table.length = 0;
    const from = end - 24 * 60 * MIN - 3 * MIN;
    for (const at of [from - 1, from, from + 24 * 60 * MIN - 1, from + 24 * 60 * MIN, from + 24 * 60 * MIN + 1]) add(at, end + 5 * MIN);
    const long = await receipt(from);
    assert.deepEqual([long.cut, long.during.received], [true, 3]);
});
// <Jun Kai end>
