// Owner: Role 3, Jun Kai.
// The visitor emails that did not go out and still have to be sent again (backend/features/trace/emailsLeft.js), its route and the
// words for the Dashboard. The real SQL runs on a small SQLite database in memory. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'America/New_York';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const dbPath = require.resolve('../../backend/core/db');
let countOf = async () => ({ n: 0 });
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: async () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); } }) }), get: (sql, params, done) => countOf(sql).then((row) => done(null, row), done) } };
const emailsLeft = require('../../backend/features/trace/emailsLeft');
const { emailNow } = require('../../backend/features/trace/signOffNow');
const { EMAIL_TRY_MS } = require('../../backend/features/email/service');
const mailWhy = require('../../backend/features/email/mailWhy');

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.parse('2026-12-29T02:00:00Z'); // 10:00 am in Singapore
const SENT = 'RESEND_VISITOR_EMAIL', TRIED = 'RESEND_VISITOR_EMAIL_FAILED', LOST = 'RESEND_VISITOR_EMAIL_UNSURE';
// signOffs: { ago, state, why, ms, user, record: more of the record or null, tries: [[action, ago]] }. The first is number 1. others: other records
function world(signOffs, { others = [], fail = null, noWords = false } = {}) {
    const lite = new DatabaseSync(':memory:'), asked = [];
    lite.exec(`CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, feedback_id INTEGER, server TEXT, source TEXT, received_at INTEGER, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER, reply_ms INTEGER, committed_at INTEGER, outcome TEXT, error_code TEXT, waited_behind INTEGER, email_state TEXT, email_ms INTEGER, wall2d_ms INTEGER, wall3d_ms INTEGER, wall2d_at INTEGER, wall3d_at INTEGER${noWords ? '' : ', email_why TEXT'});
        CREATE TABLE feedback (id INTEGER PRIMARY KEY, user_id INTEGER, created_at INTEGER, is_active INTEGER, email_sent INTEGER, email_sent_at INTEGER);
        CREATE TABLE users (id INTEGER PRIMARY KEY, email_encrypted TEXT); CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, action TEXT, target_id INTEGER, created_at INTEGER)`);
    const put = (table, row) => lite.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
    signOffs.forEach(({ ago, state = 'failed', why = 'refused', ms = 900, stored = 'x', record = {}, tries = [], trace = {} }, i) => {
        const id = i + 1, at = NOW - ago;
        put('submission_traces', { id, feedback_id: id, server: 'kiosk', received_at: at, committed_at: at + 50, outcome: 'saved', email_state: state, email_ms: ms, ...(noWords ? {} : { email_why: why }), ...trace });
        put('users', { id, email_encrypted: stored });
        if (record) put('feedback', { id, user_id: id, created_at: at, is_active: 1, email_sent: 0, email_sent_at: null, ...record });
        for (const [action, before] of tries) put('audit_logs', { action, target_id: id, created_at: NOW - before });
    });
    others.forEach((ago, i) => put('feedback', { id: 9000 + i, user_id: 1, created_at: NOW - ago, is_active: 1, email_sent: 1, email_sent_at: NOW - ago }));
    const run = async (sql, params) => {
        asked.push(sql);
        if (fail && fail.test(sql)) throw Object.assign(new Error('a text'), { code: 'ER_LOCK_WAIT_TIMEOUT' });
        if (noWords && /email_why/.test(sql)) throw Object.assign(new Error('no column'), { code: 'ER_BAD_FIELD_ERROR' });
        const flat = []; let i = 0;
        const text = sql.replace(/\?/g, () => { const v = params[i++]; const all = Array.isArray(v) ? v : [v]; flat.push(...all.map((one) => (typeof one === 'string' ? one : Number(one)))); return all.map(() => '?').join(', '); });
        return lite.prepare(text.replace(/TIMESTAMPDIFF\(MICROSECOND, (\w+), (\w+)\) DIV 1000/g, '$2 - $1')).all(...flat).map((line) => Object.fromEntries(Object.entries(line).map(([k, v]) => [k, v !== null && /(^|_)at$/.test(k) ? new Date(v) : v])));
    };
    return { asked, given: { run, saved: run, now: () => NOW, stop: async () => null, tested: () => 0, recording: () => true } };
}
const ids = async (signOffs, more) => (await emailsLeft.list(world(signOffs, more).given)).traces.map((t) => t.feedback_id);
const left = async (one, more) => { const { traces: [row] } = await emailsLeft.list(world([one], more).given); return row ? row.left : null; };

test('five sign offs while the mail server refused the login stay in the list after the mail works again, newest first', async () => {
    const five = [5, 4, 3, 2, 1].map((h) => ({ ago: h * HOUR })), w = world([...five, { ago: 30 * MIN, state: 'sent', why: null, record: { email_sent: 1, email_sent_at: NOW - 30 * MIN } }]);
    const answer = await emailsLeft.list(w.given);
    assert.deepEqual([answer.traces.map((t) => t.feedback_id), answer.count, answer.ask, answer.stop, answer.off, answer.days], [[5, 4, 3, 2, 1], 5, 0, null, false, 7]);
    assert.deepEqual(answer.traces[0].left, { do: 'send', text: 'The mail server refused the login.', tried: null, lost: false, waits: null });
    assert.deepEqual(await emailsLeft.note(w.given), { title: '5 visitor emails did not go out', text: 'Open the list and send each one again.', action: 'Press "Open" beside it in "Needs you" on this page.', metric: '5 left', calm: false });
    for (const sql of w.asked) assert.ok(!/SELECT[^(]*email_encrypted[^(]*FROM/.test(sql), 'the address itself is never read');
});

test('who is in the list and who is not', async () => {
    const at = 2 * HOUR, more = { others: [HOUR] }; // another email went out an hour ago
    for (const [name, one, expected] of [
        ['an email went out later', { record: { email_sent: 1, email_sent_at: NOW - HOUR } }, null], ['the record says sent, without a time', { record: { email_sent: 1 } }, null], ['only its time is there', { record: { email_sent_at: NOW - HOUR } }, null],
        ['only the Audit Logs know that it went out', { tries: [[TRIED, 90 * MIN], [SENT, HOUR]] }, null], ['deleted', { record: null }, null], ['switched off by an admin', { record: { is_active: 0 } }, null], ['no address is stored', { stored: '' }, null], ['the address was taken away', { stored: null }, null],
        ['the number belongs to another sign off now', { record: { created_at: NOW - 10 * MIN } }, null], ['the first email went out', { state: 'sent', why: null }, null], ['none was due', { state: 'none', why: null }, null], ['both were switched off then', { state: 'none', why: 'off' }, null], ['nothing is recorded about it', { state: null, why: null }, null],
        ['the kiosk found that it is no address', { why: 'own' }, null], ['the address was refused and others go out', { why: 'address' }, null],
        ['staff tried and the reason is not kept', { tries: [[TRIED, HOUR]] }, 'send'], ['staff tried again to an address that was refused', { why: 'address', tries: [[TRIED, HOUR]] }, null], ['the same for one that is none', { why: 'own', tries: [[TRIED, HOUR]] }, null],
        ['the answer was lost', { why: 'unsure' }, 'ask'], ['its end is not recorded', { state: 'queued', why: null, ms: null }, 'ask'], ['staff tried after a lost answer, and it surely failed', { why: 'unsure', tries: [[TRIED, HOUR]] }, 'ask'], ['the same after an end that is not recorded', { state: 'queued', why: null, ms: null, tries: [[TRIED, HOUR]] }, 'ask'],
        ['the answer was lost twice', { why: 'unsure', tries: [[LOST, HOUR]] }, null], ['the same after an end that is not recorded', { state: 'queued', why: null, ms: null, tries: [[LOST, HOUR]] }, null], ['only the answer to staff was lost', { tries: [[LOST, HOUR]] }, 'ask'], ['and the one to the next try too', { tries: [[LOST, HOUR], [LOST, 30 * MIN]] }, null],
        ['after two lost answers one surely failed', { why: 'unsure', tries: [[LOST, HOUR], [TRIED, 30 * MIN]] }, 'ask'], ['a lost answer between two tries that failed', { tries: [[TRIED, HOUR], [LOST, 40 * MIN], [TRIED, 30 * MIN]] }, 'ask'],
        ['nothing was recorded at the save, and staff tried', { state: null, why: null, tries: [[TRIED, HOUR]] }, 'send'], ['the same, and then it went out', { state: null, why: null, tries: [[TRIED, HOUR], [SENT, 30 * MIN]] }, null], ['none was due then, so the sheet has no button for it', { state: 'none', why: 'off', tries: [[TRIED, HOUR]] }, null],
        ['a try that is older than this sign off is about another one', { why: 'unsure', tries: [[TRIED, 3 * HOUR]] }, 'ask'], ['the same for one that went out', { tries: [[SENT, 3 * HOUR]] }, 'send'],
        ['held back by the kiosk', { why: 'limit', ms: 0 }, 'send'], ['why is not known', { why: null }, 'send'], ['a word that this version does not know', { why: 'strange' }, 'send'], ...mailWhy.WORDS.filter((w) => !['off', 'unsure', 'address', 'own'].includes(w)).map((why) => [why, { why }, 'send'])
    ]) assert.equal((await left({ ago: at, ...one }, more))?.do ?? null, expected, name);
    assert.equal((await left({ ago: at, why: 'address' })).do, 'send', 'no other email went out since, so the mail server may refuse everybody');
    assert.equal((await left({ ago: at, why: 'address' }, { others: [3 * HOUR] })).do, 'send', 'nor does one from before it say anything');
    assert.equal((await left({ ago: at, why: 'address' }, { others: [-HOUR] })).do, 'send', 'nor one whose time is still to come, because the clock was set back');
    const tested = async (ago, one) => { const w = world([{ ago: at, why: 'address', ...one }]); return (await emailsLeft.list({ ...w.given, tested: () => NOW - ago })).count; };
    assert.deepEqual([await tested(HOUR), await tested(3 * HOUR)], [0, 1], 'a good test email after it says the same as an email of a visitor');
    assert.deepEqual([await tested(at - 5000, { ms: 9000 }), await tested(at - 11000, { ms: 9000 })], [1, 0], 'one that went out before this try ended says nothing about it');
    for (const outcome of ['error', 'save_unknown', 'client_gone', 'saved_late']) assert.deepEqual([await tested(at - 30 * MIN, { trace: { outcome } }), await tested(at - 41 * MIN, { trace: { outcome } })], [1, 0], 'the email can have been tried only at a second tap');
    // an email that staff sent for a sign off that is older than this list went out too
    assert.deepEqual([await ids([{ ago: at, why: 'address' }, { ago: 8 * DAY, record: { email_sent: 1, email_sent_at: NOW - HOUR }, tries: [[SENT, HOUR]] }]), await ids([{ ago: at, why: 'address' }, { ago: 8 * DAY, tries: [[SENT, 3 * HOUR]] }])], [[], [1]]);
    // the tries of one visitor say nothing about another one, and one in the second of the arrival counts
    assert.deepEqual((await emailsLeft.list(world([{ ago: at, tries: [[TRIED, HOUR]] }, { ago: HOUR, tries: [[SENT, 30 * MIN]] }, { ago: 90 * MIN }]).given)).traces.map((t) => [t.feedback_id, t.left.tried]), [[3, null], [1, NOW - HOUR]]);
    assert.deepEqual([await left({ ago: at, tries: [[SENT, at + 900]] }), (await left({ ago: at, tries: [[SENT, at + 1100]] })).do], [null, 'send']);
    const nobody = world([{ ago: HOUR, state: 'sent', why: null }]);
    await emailsLeft.list(nobody.given);
    assert.equal(nobody.asked.length, 1, 'with nobody left nothing else is read');
});

test('seven days, and an email that can still be on its way is not in the list', async () => {
    assert.deepEqual(await ids([{ ago: 7 * DAY + MIN }, { ago: 7 * DAY - MIN }, { ago: 0 }, { ago: -HOUR }, { ago: -DAY - MIN }]), [4, 3, 2], 'also one of a clock that was an hour ahead');
    assert.deepEqual(await ids([{ ago: EMAIL_TRY_MS - 5000, state: 'queued', why: null, ms: null }, { ago: EMAIL_TRY_MS + 5000, state: 'queued', why: null, ms: null }]), [2]);
});

test('each row says why, what staff tried last, and whether it has to wait', async () => {
    const two = { ago: 2 * HOUR };
    assert.deepEqual(await left({ ...two, tries: [[TRIED, HOUR], [TRIED, 5 * MIN], [TRIED, 30 * MIN]] }), { do: 'send', text: 'The mail server refused the login.', tried: NOW - 5 * MIN, lost: false, waits: null });
    assert.deepEqual([(await left({ ...two, tries: [[TRIED, HOUR], [LOST, 5 * MIN]] })).lost, (await left({ ...two, tries: [[LOST, HOUR], [TRIED, 5 * MIN]] })).lost], [true, false], 'the last one');
    assert.equal((await left({ ...two, state: null, why: null, tries: [[TRIED, HOUR]] })).text, 'Nothing is recorded about the first try.');
    assert.equal((await left({ ...two, why: null, ms: 0 })).text, 'The kiosk held it back itself.');
    assert.equal((await left({ ...two, why: null })).text, 'Why is not recorded.');
    assert.equal((await left(two, { noWords: true })).text, 'Why is not recorded.', 'before migration 029');
    assert.equal((await left({ ...two, state: 'queued', why: 'refused', ms: null })).text, 'Whether it was sent is not recorded.');
    const waits = async (why, ago) => !!(await left({ ago, why })).waits;
    assert.equal((await left({ ago: 59 * MIN, why: 'later' })).waits, NOW + MIN + 950, 'an hour after the try ended');
    assert.equal((await left({ ago: 59 * MIN, why: 'later', trace: { outcome: 'error' } })).waits, NOW + MIN + 950, 'and not longer for a second tap');
    assert.deepEqual([(await left({ ago: 50 * MIN, why: 'later', tries: [[LOST, 40 * MIN]] })).waits, (await left({ ago: 50 * MIN, why: 'later', tries: [[TRIED, 40 * MIN]] })).waits > NOW], [null, true], 'who is asked first has not to wait');
    assert.deepEqual([await waits('later', 59 * MIN), await waits('later', 61 * MIN), await waits('day', 9 * HOUR), await waits('day', 11 * HOUR), await waits('refused', MIN)], [true, false, true, false, false], 'an hour, and the end of the day in Singapore');
    const at = (text) => Date.parse(text), day = (text) => emailsLeft.freeFrom('day', at(text));
    assert.deepEqual([day('2026-12-28T15:59:00Z'), day('2026-12-28T16:01:00Z'), emailsLeft.freeFrom('refused', NOW)], [at('2026-12-28T16:00:00Z'), at('2026-12-29T16:00:00Z'), 0], 'a minute before and after midnight in Singapore');
});

test('a sign off with two rows is counted once, by the newest one, and the answer holds 100 rows and the whole count', async () => {
    assert.deepEqual(await ids([{ ago: 2 * HOUR }, { ago: HOUR, record: null, trace: { feedback_id: 1, committed_at: NOW - 2 * HOUR } }]), [1]);
    assert.deepEqual(await ids([{ ago: 2 * HOUR }, { ago: HOUR, why: 'own', record: null, trace: { feedback_id: 1, committed_at: NOW - 2 * HOUR } }]), [], 'nor does the older row come back when the newest one is settled');
    const answer = await emailsLeft.list(world(Array.from({ length: 1234 }, (_, i) => ({ ago: HOUR + i * 1000, why: i % 2 ? 'refused' : 'unsure' }))).given);
    assert.deepEqual([answer.traces.length, answer.count, answer.ask], [100, 1234, 617]);
    assert.equal((await emailsLeft.note(world(Array.from({ length: 1234 }, (_, i) => ({ ago: HOUR + i * 1000 }))).given)).title, '1,234 visitor emails did not go out');
});

test('the words for the Dashboard', async () => {
    const say = async (signOffs, stop = null) => { const { title, text, calm, brief } = await emailsLeft.note({ ...world(signOffs).given, stop: async () => stop }); assert.equal(brief, calm ? `${title}. ${text.split('.')[0]}` : undefined, 'the line under the title of the Dashboard: only while they have to wait'); return [title, text, calm]; };
    const sent = { ago: HOUR }, lost = { ago: HOUR, why: 'unsure' };
    assert.deepEqual(await say([sent]), ['1 visitor email did not go out', 'Open the list and send it again.', false]);
    assert.deepEqual(await say([lost]), ['A visitor email may not have gone out', 'Ask the visitor first. It can be there already.', false]);
    assert.deepEqual(await say([lost, lost]), ['2 visitor emails may not have gone out', 'Ask the visitors first. Each one can be there already.', false]);
    assert.deepEqual(await say([lost, sent, sent]), ['3 visitors may still be without their email', 'Open the list. It says which visitor to ask first.', false]);
    assert.deepEqual(await say([sent, sent], 'Cannot log in to the mail server'), ['2 visitor emails did not go out', 'They have to wait. Cannot log in to the mail server.', true]);
    assert.deepEqual(await say([sent], 'Mail is not set up'), ['1 visitor email did not go out', 'It has to wait. Mail is not set up.', true]);
    const wait = { ago: 10 * MIN, why: 'later' };
    assert.deepEqual(await say([wait, wait]), ['2 visitor emails did not go out', 'They have to wait. The mail server asked to try again later.', true]);
    assert.equal((await say([wait, sent]))[2], false, 'one of them can be sent now');
    assert.deepEqual(await say([{ ...wait, tries: [[LOST, 5 * MIN]] }]), ['A visitor email may not have gone out', 'Ask the visitor first. It can be there already.', false]);
    assert.equal((await emailsLeft.list(world([wait, wait]).given)).stop, 'The mail server asked to try again later', 'the list says the same as the row');
    let stops = 0;
    const none = { ...world([]).given, stop: async () => { stops += 1; return 'Mail is not set up'; } };
    assert.deepEqual([await emailsLeft.note(none), (await emailsLeft.list(none)).stop, stops], [null, null, 0], 'with nobody in the list nothing else is asked');
});

test('what cannot be read is said, never taken for none, and it never holds up the other alerts', async () => {
    const UNREAD = 'Whether some did not go out could not be read. Press Refresh to try again.';
    for (const fail of [/FROM submission_traces/, /FROM feedback/, /audit_logs/, /MAX\(email_sent_at\)/, /email_why/]) {
        const { given } = world([{ ago: HOUR }], { fail }), note = await emailsLeft.note(given);
        assert.deepEqual([note.text, note.calm, note.unread], [UNREAD, false, true], String(fail));
        await assert.rejects(emailsLeft.list(given), String(fail));
    }
    const began = performance.now(), slow = await emailsLeft.note({ ...world([{ ago: HOUR }]).given, stop: () => new Promise(() => {}), noteMs: 40 });
    assert.deepEqual([slow.unread, performance.now() - began < 1000], [true, true]);
    assert.equal((await emailsLeft.list({ ...world([]).given, recording: () => false })).off, true);
});

test('when no email can go out now: both switched off, a mail account that does not work, the limit. What is not known stops nothing', async (t) => {
    const flags = {}, mail = { code: 'ready', fault: false, words: 'Ready to send' };
    t.mock.method(require('../../backend/features/parameters/store'), 'readParametersConfig', () => ({ featureFlags: flags }));
    const asked = t.mock.method(require('../../backend/features/email/state'), 'current', () => mail);
    let file = 'set'; t.mock.method(require('../../backend/features/email/state'), 'ofFile', () => file);
    assert.equal(await emailsLeft.stopNow(), null);
    assert.ok(asked.mock.calls[0].arguments[0].maxAgeMs > MIN && asked.mock.calls[0].arguments[0].maxAgeMs < DAY, 'an old answer of the mail check says nothing');
    for (const [code, fault, words, stop] of [['refused', true, 'Cannot log in to the mail server', true], ['unreachable', true, 'Cannot reach', true], ['gone', true, 'The saved mail account is gone', true], ['not-sent', true, 'The login works, but', false], ['not-checked', false, 'Not checked yet', false], ['too-old', false, 'Not checked recently', false]]) {
        Object.assign(mail, { code, fault, words });
        assert.equal(await emailsLeft.stopNow(), stop ? words : null, code);
    }
    // the server holds a login that still works while the saved account is gone (health/checks.js)
    Object.assign(mail, { code: 'gone', fault: true, enter: true, words: 'The saved mail account is gone', status: 'warn' }); assert.equal(await emailsLeft.stopNow(), null);
    Object.assign(mail, { status: 'down' }); assert.equal(await emailsLeft.stopNow(), 'The saved mail account is gone');
    // an email that went out after the login that failed says that it works again
    Object.assign(mail, { code: 'refused', enter: false, words: 'Cannot log in to the mail server', at: new Date(NOW).toISOString() });
    assert.deepEqual([await emailsLeft.stopNow(NOW - 1), await emailsLeft.stopNow(NOW), await emailsLeft.stopNow(NOW + 1)], [mail.words, mail.words, null]);
    Object.assign(mail, { code: 'ready', fault: false });
    file = 'not-set-up'; assert.equal(await emailsLeft.stopNow(), 'Mail is not set up', 'also before the first mail check'); file = 'set';
    countOf = async () => ({ n: 449 }); assert.equal(await emailsLeft.stopNow(), null);
    countOf = async () => ({ n: 450 }); assert.equal(await emailsLeft.stopNow(), 'The limit of the kiosk for visitor emails is reached');
    countOf = async () => ({ n: 0 });
    // as the list asks it: with the newest email that went out, or the newest good test email
    let test = null; t.mock.method(require('../../backend/features/email/adminRoutes'), 'lastTest', () => test);
    const at = (ago) => new Date(NOW - ago).toISOString(), real = async (more) => { const { given } = world([{ ago: 3 * HOUR }], more); return (await emailsLeft.list({ ...given, stop: emailsLeft.stopNow, tested: emailsLeft.testAt })).stop; };
    // without anything given it asks the same ones
    const own = async () => { const { run, saved, now } = world([{ ago: 3 * HOUR }]).given; return (await emailsLeft.list({ run, saved, now })).stop; };
    Object.assign(mail, { code: 'refused', fault: true, enter: false, words: 'Cannot log in to the mail server', at: at(HOUR) });
    assert.deepEqual([await real(), await real({ others: [2 * HOUR] }), await real({ others: [30 * MIN] })], [mail.words, mail.words, null]);
    for (const [one, stop] of [[{ ok: true, at: at(30 * MIN) }, null], [{ ok: true, at: at(2 * HOUR) }, mail.words], [{ ok: false, at: at(30 * MIN) }, mail.words], [{ ok: false, at: at(10 * MIN), sentAt: at(30 * MIN) }, null], [{ ok: true, at: at(-HOUR) }, mail.words]]) { test = one; assert.deepEqual([await real(), await own()], [stop, stop], JSON.stringify(one)); }
    Object.assign(mail, { code: 'ready', fault: false });
    flags.thankYouEmailEnabled = false; assert.equal(await emailsLeft.stopNow(), null, 'the badge email still goes out');
    flags.badgeEmailEnabled = false; assert.equal(await emailsLeft.stopNow(), 'Both visitor emails are switched off in Kiosk Settings');
});

test('its route: signed in only, never from a cache, and an answer of its own when it cannot be read', async (t) => {
    const { route } = require('../../backend/features/trace/twinRoutes').stack.find((one) => one.route && one.route.path === '/emails-left');
    assert.deepEqual([route.stack[0].handle, route.stack.length], [require('../../backend/core/auth').requireAuth, 2]);
    const ask = async () => { const said = { status: 200 }, res = { set: (name, value) => { said[name] = value; }, status: (code) => { said.status = code; return res; }, json: (body) => { said.body = body; } }; await route.stack[1].handle({}, res); return said; };
    const listed = t.mock.method(emailsLeft, 'list', async () => ({ count: 0, traces: [] }));
    assert.deepEqual(await ask(), { status: 200, 'Cache-Control': 'no-store', body: { success: true, count: 0, traces: [] } });
    listed.mock.mockImplementation(async () => { throw Object.assign(new Error('a text'), { code: 'ECONNREFUSED' }); });
    assert.deepEqual(await ask(), { status: 500, 'Cache-Control': 'no-store', body: { success: false, error: 'The emails could not be read. Try again.' } });
});

test('every row of the list has its button in the sheet of the sign off, and what the sheet offers but the list leaves out is written down here', async () => {
    const leftOut = new Set();
    for (const state of ['failed', 'queued', 'none', 'sent', null]) for (const why of [null, ...mailWhy.WORDS]) for (const tried of [null, TRIED, LOST]) {
        if (why && state !== 'failed') continue;
        const row = await left({ ago: 2 * HOUR, state, why, tries: tried ? [[tried, HOUR]] : [] }, { others: [90 * MIN] });
        const sheet = emailNow({ id: `x ${state} ${why}`, now: NOW, saved: 'saved', outcome: 'saved', savedAt: NOW - 2 * HOUR, record: { state: 'here', page: 'Feedback' }, systemAdmin: true, email: { state, ms: 900, why, sentAt: null, tried: tried && NOW - HOUR, lost: tried === LOST ? NOW - HOUR : null, stored: true } });
        if (row) assert.equal(sheet.again, true, `${state} ${why} ${tried}`);
        else if (sheet.again) leftOut.add(`${state} ${why}${tried ? tried === LOST ? ' lost' : ' tried' : ''}`);
        if (row) assert.equal(row.do === 'ask', sheet.next === mailWhy.next('unsure'), 'both say to ask first, or none of them');
    }
    assert.deepEqual([...leftOut].sort(), ['failed address', 'failed address lost', 'failed address tried', 'failed own', 'failed own lost', 'failed own tried', 'failed unsure lost', 'null null', 'queued null lost']);
});
// <Jun Kai end>
