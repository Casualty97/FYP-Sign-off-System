// Owner: Role 3, Jun Kai.
// Unit tests for the truth of a saved sign off: once the database has confirmed the save, nothing that comes after it may
// turn it into "not saved", for the visitor, in the row of the live twin, on the Recent feedback card or in the impact of
// an incident. The sign offs go through the real route, middleware and recorder; MySQL is a stand in.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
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

// the two lines about the leaf and the email that the server sends with the row, a while after the sign off. The feedback
// itself is still there, the rest cannot be read
async function nowOf(row, since = 60000) {
    const { RECORD_SQL, RESENT_SQL, now } = require('../../backend/features/trace/signOffNow');
    const at = +new Date(row.committed_at || row.received_at);
    const run = async (sql) => { if (sql === RESENT_SQL) return []; if (sql !== RECORD_SQL) throw new Error('down'); return [{ id: row.feedback_id, is_active: 1, comment: '', created_at: new Date(at), email_sent_at: null }]; };
    return now({ ...row, received_at: new Date(at), committed_at: row.committed_at ? new Date(at) : null }, { run, now: () => at + since, settings: { read: () => ({}) }, wall: () => ({ state: 'off' }), systemAdmin: true });
}

const kiosks = [];
test.after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });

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
    const record = require('../../backend/features/trace/submissionTrace').createTracer(store, { tracingOn: () => options.tracing !== false, goneWaitMs: options.goneWaitMs || 60000 }).watchSubmissions('main');
    kiosk.recorder = (req, res, next) => { kiosk.res = res; kiosk.leave = () => res.emit('close'); record(req, res, next); }; // leave: the visitor's screen goes away
    kiosk.impact = () => require('../../backend/features/maintenance/impact').countJourneys(kiosk.table);
    return kiosk;
}
const form = (kiosk, more = {}) => {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    return { userData: { name: 'Siti', email: EMAIL, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, ...more } };
};
async function signOff(kiosk, { ip = TABLET, ...more } = {}) {
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { ip, body: form(kiosk, more) });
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
    console.debug = (text) => { if (String(text).includes(words)) throw new Error('broken on purpose'); };
    t.after(() => { console.debug = debug; });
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
    assert.equal(await line('none'), 'None was due. The visitor gave no email address, or the thank you email is switched off.');
    assert.equal(await line('queued', 1000), 'On its way to the mail server.');
    assert.equal(await line('queued', 269000), 'On its way to the mail server. The end of the try is not recorded yet.');
    assert.equal(await line('queued', 272000), 'One was due, but whether it was sent is not recorded.');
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

test('no answer to the commit is not known: not saved, not failed, and the visitor is not told to try again', async (t) => {
    const kiosk = open(), printed = [];
    t.mock.method(console, 'log', (line) => { printed.push(String(line)); });
    kiosk.onCommit = (answer) => answer(lost());
    const { status, body } = await signOff(kiosk);
    assert.equal(status, 500);
    assert.match(body.message, /could not check whether your feedback was saved\. Please tell a staff member/);
    assert.match(body.error, /not known/);
    assert.ok(!printed.some((line) => /Saved feedback/.test(line)), 'the terminal says saved only after the commit');
    assert.deepEqual([kiosk.table[0].outcome, kiosk.table[0].feedback_id], ['save_unknown', null]);
    assert.deepEqual(card(kiosk), ['The database did not confirm the save']);
    assert.equal(page.rfOutcome(kiosk.table[0]).saved, null);
    kiosk.onCommit = null;
    assert.equal((await signOff(kiosk)).status, 200, 'a later try goes through');
    assert.equal(printed.filter((line) => /Saved feedback with ID/.test(line)).length, 1);
    const c = kiosk.impact();
    assert.deepEqual([c.received, c.saved, c.failed, c.unknown], [2, 1, 0, 1]);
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
    const rf = vm.runInContext('rf', page), row = (id, outcome, more) => ({ id, outcome, server: 'main', received_at: 'x', ...more });
    const list = (...rows) => { rf.traces = new Map(rows.map((t) => [String(t.id), t])); };
    try {
        rf.openId = '7';
        rf.openTrace = row(7, 'client_gone');
        list(row(9, 'saved_late', { server: 'kiosk' }), row(10, 'saved_late', { received_at: 'y' }), row(11, 'saved'));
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
    assert.match(unknown, /broke before it confirmed the save/);
    assert.match(unknown, /Leaf Not known, because it is not known whether this sign off was saved\./);
    assert.match(unknown, /It is not known whether this was saved .*Look on the Feedback page .*If the name is listed there with a time near today, it was saved\./);
    assert.match(unknown, /Email None was sent, because the visitor was not told/);
    assert.match(error, /Email None was sent, because the server hit an error right after the save\./);
    assert.doesNotMatch(error, /Look on the Feedback page/);
    assert.equal(page.rfOutcome({ outcome: 'save_unknown', feedback_id: null }).kind, 'person', 'not red like a lost feedback');
    assert.doesNotMatch(unknown, /sign off was not saved|Feedback 43/);
    assert.match(await text({ outcome: 'save_unknown', feedback_id: null, reply_ms: null }), /Its connection ended before the answer had gone out/);
    rf.now = null;
});

test('the impact of an incident: a save answered with an error is no failure and no proof, and is named', () => {
    const impact = require('../../backend/features/maintenance/impact');
    const words = vm.runInThisContext(`${fs.readFileSync(path.join(ROOT, 'frontend/admin/js/maintenanceImpact.js'), 'utf8')};maintenanceImpact;`);
    const MIN = 60000, end = Date.parse('2026-12-20T04:00:00Z');
    const ctx = { test: false, clock: () => '12:00', at: () => 'at 12:00', short: (s) => Math.round(s / 60) + ' min' };
    const row = (t, outcome, more = {}) => ({ t, outcome, feedback_id: null, server: 'main', line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, committed_at: new Date(t).toISOString(), wall2d_ms: null, wall3d_ms: null, ...more });
    const win = { from: end - 30 * MIN, to: end, realTo: end, open: false, cut: false, afterTo: end + 60 * MIN, reopened: false };
    const read = (journeys, incident = {}, more = {}) => impact.receipt(incident, { journeys, walks: [], snaps: [] }, win, end + 120 * MIN, end - 100 * MIN, more);
    const saved = (t, more) => row(t, 'saved', { feedback_id: 50, ...more }), erred = (t, more) => row(t, 'error', { feedback_id: 43, ...more });

    const only = read([erred(end - 5 * MIN), row(end - 4 * MIN, 'save_unknown'), erred(end + 5 * MIN), row(end + 6 * MIN, 'saved_late', { feedback_id: 44 }), row(end + 7 * MIN, 'save_unknown')]);
    assert.deepEqual([only.after.firstSignOff, only.after.failedBefore, only.after.unknownBefore, only.after.savedOnlyBefore], [null, 0, 1, 2]);
    assert.match(words.recovery(only, ctx)[0], /^No visitor sign off was saved without a problem in the hour after it ended\. 2 sign offs were saved, but the visitor got an error or had left over a minute before\. For 1 sign off it is not known whether it was saved\.$/);
    const during = words.during(only, ctx);
    assert.match(during.lead, /^At least 1 of 2 sign offs/);
    const lead = (...rows) => words.during(read(rows), ctx).lead;
    const lost = (n) => row(end - n * MIN, 'save_unknown'), span = ' sent while this incident was open ';
    assert.equal(lead(lost(5)), 'The one sign off' + span + 'is not known to be saved.');
    assert.equal(lead(lost(5), lost(4)), 'None of the 2 sign offs' + span + 'is known to be saved.');
    assert.equal(lead(row(end - 5 * MIN, 'error')), '0 of 1 sign off' + span + 'were saved.');
    assert.equal(lead(saved(end - 5 * MIN), saved(end - 4 * MIN), lost(3)), 'At least 2 of 3 sign offs' + span + 'were saved.');
    assert.match(during.lines[0], /so no thank you email was sent/);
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
    assert.match(words.recovery(read([row(end + 5 * MIN, 'error')]), ctx)[0], /^No visitor sign off was saved in the hour after it ended\. 1 sign off failed/);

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
    assert.equal(words.during(read([]), ctx).lead, 'No visitor sign off was recorded while this incident was open.');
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
    assert.match(words.recovery(none, ctx)[0], /^No sign off went through the kiosk server without a problem or reached a wall screen in the hour after it ended\. 1 sign off was saved, but the visitor got an error/);
    assert.match(words.recovery(read([], kioskDown), ctx)[0], /^No sign off went through the kiosk server or reached a wall screen in the hour after it ended\.$/);
    const cut = row(end + 5 * MIN, 'save_unknown', { server: 'kiosk' });
    assert.match(words.recovery(read([cut], kioskDown), ctx)[0], /^No sign off is known to have gone through the kiosk server or reached a wall screen in the hour after it ended[.] For 1 sign off/);
    assert.match(words.recovery(read([cut, saved(end + 8 * MIN, { server: 'kiosk' })], kioskDown), ctx)[0], /^A sign off through the kiosk server was saved 8 min after it ended/);
    // a leaf that a wall loaded later than the first proof, or after the hour, does not hide the save itself
    for (const [wall3d_ms, more, sentence] of [[9 * MIN, [saved(end + 2 * MIN, { server: 'kiosk' })], /^A sign off through the kiosk server was saved 2 min after it ended \(12:00\)\. 1 earlier sign off/],
        [70 * MIN, [], /^No sign off went through the kiosk server without a problem .* 1 sign off was saved, but/]]) {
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
