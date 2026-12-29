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
const SENT = 'RESEND_VISITOR_EMAIL', TRIED = 'RESEND_VISITOR_EMAIL_FAILED';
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
    return { asked, given: { run, saved: run, now: () => NOW, stop: async () => null, recording: () => true } };
}
const ids = async (signOffs, more) => (await emailsLeft.list(world(signOffs, more).given)).traces.map((t) => t.feedback_id);
const left = async (one, more) => { const { traces: [row] } = await emailsLeft.list(world([one], more).given); return row ? row.left : null; };

test('five sign offs while the mail server refused the login stay in the list after the mail works again, newest first', async () => {
    const five = [5, 4, 3, 2, 1].map((h) => ({ ago: h * HOUR })), w = world([...five, { ago: 30 * MIN, state: 'sent', why: null, record: { email_sent: 1, email_sent_at: NOW - 30 * MIN } }]);
    const answer = await emailsLeft.list(w.given);
    assert.deepEqual([answer.traces.map((t) => t.feedback_id), answer.count, answer.ask, answer.stop, answer.off, answer.days], [[5, 4, 3, 2, 1], 5, 0, null, false, 7]);
    assert.deepEqual(answer.traces[0].left, { do: 'send', text: 'The mail server refused the login.', tried: null, waits: false });
    assert.deepEqual(await emailsLeft.note(w.given), { title: '5 visitor emails did not go out', text: 'Open the list and send each one again. The kiosk does not do it by itself.', action: 'Press "Open" beside it in "Needs you" on this page.', metric: '5 left', calm: false });
    for (const sql of w.asked) assert.ok(!/SELECT[^(]*email_encrypted[^(]*FROM/.test(sql), 'the address itself is never read');
});

test('who is in the list and who is not', async () => {
    const at = 2 * HOUR, more = { others: [HOUR] }; // another email went out an hour ago
    for (const [name, one, expected] of [
        ['an email went out later', { record: { email_sent: 1, email_sent_at: NOW - HOUR } }, null], ['the record says sent, without a time', { record: { email_sent: 1 } }, null], ['only its time is there', { record: { email_sent_at: NOW - HOUR } }, null],
        ['only the Audit Logs know that it went out', { tries: [[TRIED, 90 * MIN], [SENT, HOUR]] }, null], ['deleted', { record: null }, null], ['switched off by an admin', { record: { is_active: 0 } }, null], ['no address is stored', { stored: '' }, null], ['the address was taken away', { stored: null }, null],
        ['the number belongs to another sign off now', { record: { created_at: NOW - 10 * MIN } }, null], ['the first email went out', { state: 'sent', why: null }, null], ['none was due', { state: 'none', why: null }, null], ['both were switched off then', { state: 'none', why: 'off' }, null], ['nothing is recorded about it', { state: null, why: null }, null],
        ['the kiosk found that it is no address', { why: 'own' }, null], ['the address was refused and others go out', { why: 'address' }, null],
        ['staff tried and the reason is not kept', { tries: [[TRIED, HOUR]] }, 'send'], ['staff tried again to an address that was refused', { why: 'address', tries: [[TRIED, HOUR]] }, 'send'], ['the same for one that is none', { why: 'own', tries: [[TRIED, HOUR]] }, 'send'],
        ['the answer was lost', { why: 'unsure' }, 'ask'], ['its end is not recorded', { state: 'queued', why: null, ms: null }, 'ask'], ['staff tried after a lost answer', { why: 'unsure', tries: [[TRIED, HOUR]] }, null], ['staff tried after an end that is not recorded', { state: 'queued', why: null, ms: null, tries: [[TRIED, HOUR]] }, null],
        ['a try that is older than this sign off is about another one', { why: 'unsure', tries: [[TRIED, 3 * HOUR]] }, 'ask'], ['the same for one that went out', { tries: [[SENT, 3 * HOUR]] }, 'send'],
        ['held back by the kiosk', { why: 'limit', ms: 0 }, 'send'], ['why is not known', { why: null }, 'send'], ['a word that this version does not know', { why: 'strange' }, 'send'], ...mailWhy.WORDS.filter((w) => !['off', 'unsure', 'address', 'own'].includes(w)).map((why) => [why, { why }, 'send'])
    ]) assert.equal((await left({ ago: at, ...one }, more))?.do ?? null, expected, name);
    assert.equal((await left({ ago: at, why: 'address' })).do, 'send', 'no other email went out since, so the mail server may refuse everybody');
    assert.equal((await left({ ago: at, why: 'address' }, { others: [3 * HOUR] })).do, 'send', 'nor does one from before it say anything');
});

test('seven days, and an email that can still be on its way is not in the list', async () => {
    assert.deepEqual(await ids([{ ago: 7 * DAY + MIN }, { ago: 7 * DAY - MIN }, { ago: 0 }, { ago: -MIN }]), [3, 2]);
    assert.deepEqual(await ids([{ ago: EMAIL_TRY_MS - 5000, state: 'queued', why: null, ms: null }, { ago: EMAIL_TRY_MS + 5000, state: 'queued', why: null, ms: null }]), [2]);
});

test('each row says why, what staff tried last, and whether it has to wait', async () => {
    const two = { ago: 2 * HOUR };
    assert.deepEqual(await left({ ...two, tries: [[TRIED, HOUR], [TRIED, 5 * MIN], [TRIED, 30 * MIN]] }), { do: 'send', text: 'The mail server refused the login.', tried: NOW - 5 * MIN, waits: false });
    assert.equal((await left({ ...two, why: null, ms: 0 })).text, 'The kiosk held it back itself.');
    assert.equal((await left({ ...two, why: null })).text, 'Why is not recorded.');
    assert.equal((await left(two, { noWords: true })).text, 'Why is not recorded.', 'before migration 029');
    assert.equal((await left({ ...two, state: 'queued', why: 'refused', ms: null })).text, 'Whether it was sent is not recorded.');
    const waits = async (why, ago) => (await left({ ago, why })).waits;
    assert.deepEqual([await waits('later', 59 * MIN), await waits('later', 61 * MIN), await waits('day', 9 * HOUR), await waits('day', 11 * HOUR), await waits('refused', MIN)], [true, false, true, false, false], 'an hour, and the end of the day in Singapore');
    const at = (text) => Date.parse(text), day = (text) => emailsLeft.freeFrom('day', at(text));
    assert.deepEqual([day('2026-12-28T15:59:00Z'), day('2026-12-28T16:01:00Z'), emailsLeft.freeFrom('refused', NOW)], [at('2026-12-28T16:00:00Z'), at('2026-12-29T16:00:00Z'), 0], 'a minute before and after midnight in Singapore');
});

test('a sign off with two rows is counted once, by the newest one, and the answer holds 100 rows and the whole count', async () => {
    assert.deepEqual(await ids([{ ago: 2 * HOUR }, { ago: HOUR, record: null, trace: { feedback_id: 1, committed_at: NOW - 2 * HOUR } }]), [1]);
    const answer = await emailsLeft.list(world(Array.from({ length: 1234 }, (_, i) => ({ ago: HOUR + i * 1000, why: i % 2 ? 'refused' : 'unsure' }))).given);
    assert.deepEqual([answer.traces.length, answer.count, answer.ask], [100, 1234, 617]);
    assert.equal((await emailsLeft.note(world(Array.from({ length: 1234 }, (_, i) => ({ ago: HOUR + i * 1000 }))).given)).title, '1,234 visitor emails did not go out');
});

test('the words for the Dashboard', async () => {
    const say = async (signOffs, stop = null) => { const { title, text, calm } = await emailsLeft.note({ ...world(signOffs).given, stop: async () => stop }); return [title, text, calm]; };
    const sent = { ago: HOUR }, lost = { ago: HOUR, why: 'unsure' }, OPEN = 'The kiosk does not do it by itself.';
    assert.deepEqual(await say([sent]), ['1 visitor email did not go out', `Open the list and send it again. ${OPEN}`, false]);
    assert.deepEqual(await say([lost]), ['A visitor email may not have gone out', 'Ask the visitor first. It can be there already.', false]);
    assert.deepEqual(await say([lost, lost]), ['2 visitor emails may not have gone out', 'Ask the visitors first. Each one can be there already.', false]);
    assert.deepEqual(await say([lost, sent, sent]), ['3 visitor emails did not go out, or may not have', `Open the list and send each one again. ${OPEN}`, false]);
    assert.deepEqual(await say([sent, sent], 'Cannot log in to the mail server'), ['2 visitor emails did not go out', 'They have to wait. Cannot log in to the mail server.', true]);
    assert.deepEqual(await say([sent], 'Mail is not set up'), ['1 visitor email did not go out', 'It has to wait. Mail is not set up.', true]);
    const wait = { ago: 10 * MIN, why: 'later' };
    assert.deepEqual(await say([wait, wait]), ['2 visitor emails did not go out', 'They have to wait. The mail server asked to try again later.', true]);
    assert.equal((await say([wait, sent]))[2], false, 'one of them can be sent now');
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
    assert.equal(await emailsLeft.stopNow(), null);
    assert.ok(asked.mock.calls[0].arguments[0].maxAgeMs > MIN && asked.mock.calls[0].arguments[0].maxAgeMs < DAY, 'an old answer of the mail check says nothing');
    for (const [code, fault, words, stop] of [['refused', true, 'Cannot log in to the mail server', true], ['unreachable', true, 'Cannot reach', true], ['gone', true, 'The saved mail account is gone', true], ['not-set-up', false, 'Mail is not set up', true], ['not-sent', true, 'The login works, but', false], ['not-checked', false, 'Not checked yet', false], ['too-old', false, 'Not checked recently', false]]) {
        Object.assign(mail, { code, fault, words });
        assert.equal(await emailsLeft.stopNow(), stop ? words : null, code);
    }
    Object.assign(mail, { code: 'ready', fault: false });
    countOf = async () => ({ n: 449 }); assert.equal(await emailsLeft.stopNow(), null);
    countOf = async () => ({ n: 450 }); assert.equal(await emailsLeft.stopNow(), 'The limit of the kiosk for visitor emails is reached');
    countOf = async () => ({ n: 0 });
    flags.thankYouEmailEnabled = false; assert.equal(await emailsLeft.stopNow(), null, 'the badge email still goes out');
    flags.badgeEmailEnabled = false; assert.equal(await emailsLeft.stopNow(), 'Both visitor emails are switched off in Kiosk Settings');
});

test('every row of the list has its button in the sheet of the sign off, and what the sheet offers but the list leaves out is written down here', async () => {
    const leftOut = new Set();
    for (const state of ['failed', 'queued', 'none', 'sent', null]) for (const why of [null, ...mailWhy.WORDS]) for (const tried of [null, HOUR]) {
        if (why && state !== 'failed') continue;
        const row = await left({ ago: 2 * HOUR, state, why, tries: tried ? [[TRIED, tried]] : [] }, { others: [90 * MIN] });
        const sheet = emailNow({ id: `x ${state} ${why}`, now: NOW, saved: 'saved', outcome: 'saved', savedAt: NOW - 2 * HOUR, record: { state: 'here', page: 'Feedback' }, systemAdmin: true, email: { state, ms: 900, why, sentAt: null, tried: tried && NOW - tried, stored: true } });
        if (row) assert.equal(sheet.again, true, `${state} ${why} ${tried}`);
        else if (sheet.again) leftOut.add(`${state} ${why}${tried ? ' tried' : ''}`);
        if (row && row.do === 'ask') assert.equal(sheet.next, mailWhy.next('unsure'), 'both say to ask first');
    }
    assert.deepEqual([...leftOut].sort(), ['failed address', 'failed own', 'failed unsure tried', 'null null', 'null null tried', 'queued null tried']);
});
// <Jun Kai end>
