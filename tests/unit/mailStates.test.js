// Owner: Role 3, Jun Kai.
// Unit tests for the one state of the mail account (backend/features/email/state.js): in each of nine states every page and
// the incident say the same. All is real but the database and the mail library (helpers/kioskRoutes.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const real = (file) => require(path.join(ROOT, 'backend/features', file)); // of the kiosk that was made last
const SHIPPED = read('backend/config/defaults/emailConfig.json'); // what a new kiosk starts with
const account = (user) => JSON.stringify({ provider: 'custom', custom: { host: 'mail.example.test', port: 587, user, pass: 'made up' } });
const ACCOUNT = account('first'), CUT = ACCOUNT.slice(0, 50);
const refuse = async () => { throw Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 }); };
const MINUTE = 60 * 1000, MORNING = Date.parse('2026-12-28T01:00:00Z'), LOST = [{ lost: 1 }, { lost: 1 }, { lost: 1 }];
const wentOut = (sql) => (/FROM feedback WHERE email_sent_at/.test(sql) ? [{ found: 1 }] : undefined);

// a server that starts with this mail account file. sent: an email went out in the last 30 days. emails: how the newest ones ended
function start(t, { file, verify, sent, emails = [] }) {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: MORNING });
    const kiosk = create({ answer: (sql, params) => (/FROM submission_traces t/.test(sql) ? (Object.assign(kiosk, { sql, asked: params }).emails) : /AS went$/.test(sql) ? (kiosk.went instanceof Error ? kiosk.went : [{ went: kiosk.went > +params[0] && kiosk.went <= +params[1] ? 1 : 0 }]) : sent ? wentOut(sql) : undefined) });
    t.after(() => kiosk.remove());
    const at = path.join(kiosk.folder, 'data', 'emailConfig.json');
    Object.assign(kiosk, { verify, emails });
    kiosk.write = (text) => (text === null ? fs.rmSync(at) : fs.writeFileSync(at, text));
    kiosk.write(file);
    real('email/service').initEmailService();
    kiosk.app.use('/api/admin/email', real('email/adminRoutes'));
    const db = require('../../backend/core/db'); // without its round(), which needs a real connection
    kiosk.recorder = real('aiops/healthRecorder').createRecorder({ checks: () => ({ ...real('health/checks'), runAll: async () => ({ checkedAt: new Date().toISOString(), checks: [] }) }), db: () => ({ run: db.run, all: db.all }) });
    kiosk.maintenance = () => real('maintenance/runner').mail();
    return kiosk;
}
async function mailPage(kiosk, query = '') {
    const { status } = (await request(kiosk, 'GET', `/api/admin/email/status${query}`, { session: { user: { id: 1, role: 'system_admin' } } })).body;
    const page = vm.createContext({ console, document: { getElementById: () => null }, emailAgo: () => 'today', setEmailHeld() {}, setEmailHealth: (...args) => { page.said = args; }, fetch: async () => ({ ok: true, json: async () => ({ success: true, status }) }) });
    await vm.runInContext(`${/async function loadEmailHealth[\s\S]*?\n\}/.exec(read('frontend/admin/js/email.js'))[0]}\nloadEmailHealth(${query.length > 0});`, page);
    return { status, code: status.state.code, tone: page.said[0], line: page.said[1], next: page.said[2] };
}

const ON = '. The admin server can still send for now', NEXT = '. A System Admin has to enter it again on the Mail Account page';
// how the server came to it, the code, the status and words of System Health, the step on Maintenance, the colour of the Mail Account page, the incident
const STATES = {
    'never entered': [{ file: SHIPPED }, 'not-set-up', 'off', 'Mail is not set up', 'Mail is not set up', 'muted', null],
    'the file holds nothing': [{ file: '{}' }, 'not-set-up', 'off', 'Mail is not set up', 'Mail is not set up', 'muted', null],
    'a user and no password': [{ file: '{"provider":"gmail","gmail":{"user":"made-up"}}' }, 'incomplete', 'down', 'The saved mail account is not complete', `The saved mail account is not complete${NEXT}`, 'down', 'The saved mail account is not complete'],
    'damaged before the start': [{ file: CUT }, 'unreadable', 'down', 'The saved mail account cannot be read', `The saved mail account cannot be read${NEXT}`, 'down', 'The saved mail account cannot be read'],
    'damaged while the server runs': [{ file: ACCOUNT, then: CUT }, 'unreadable', 'warn', `The saved mail account cannot be read${ON}`, `The saved mail account cannot be read${NEXT}`, 'warn', null],
    'the login works': [{ file: ACCOUNT }, 'ready', 'ok', 'Ready to send', 'Ready to send', 'ok', null],
    'the login works and no email goes out': [{ file: ACCOUNT, emails: LOST }, 'not-sent', 'warn', 'The login works, but the newest visitor emails were not sent', 'The login works, but the newest visitor emails were not sent. A System Admin can press Send test on the Mail Account page', 'warn', null],
    'the login is refused': [{ file: ACCOUNT, verify: refuse }, 'refused', 'down', 'Cannot log in to the mail server', 'Not ready: Cannot log in to the mail server', 'down', 'Mail login failing (3 checks in a row)'],
    'the account got lost': [{ file: SHIPPED, sent: true }, 'gone', 'down', 'The saved mail account is gone', `The saved mail account is gone${NEXT}`, 'down', 'The saved mail account is gone']
};

test('in each of the nine states every page and the incident say the same', async (t) => {
    for (const [name, [how, code, status, words, step, tone, title]] of Object.entries(STATES)) {
        const kiosk = start(t, how);
        if (how.then) kiosk.write(how.then);
        for (let round = 0; round < 7; round++) { await kiosk.recorder.runNow(); t.mock.timers.tick(5 * MINUTE); }
        const recorded = kiosk.recorder.latest('email'), page = await mailPage(kiosk), check = await real('health/checks').checkEmail();
        const incidents = real('aiops/detectors').detectServices({ runs: kiosk.recorder.runs(), before: [], now: Date.now(), sensitivity: 3, quiet: true, everySeconds: 300 });
        assert.deepEqual([check.detail.code, page.code, real('email/state').current().code, recorded.detail.code], Array(4).fill(code), name);
        assert.deepEqual([check.status, check.summary.replace(/: custom login works, \d+ ms$/, ''), kiosk.maintenance().summary, page.line, page.tone], [status, words, step, words.split('. ')[0], tone], name);
        assert.deepEqual([recorded.status, recorded.summary], [status === 'off' ? 'unknown' : status, check.summary.replace(/\d+ ms$/, recorded.summary.match(/\d+ ms$/)?.[0])], `${name}: the row that is saved`);
        assert.equal(real('email/state').ofRow(recorded).code, code, `${name}: and it is read back as the same`);
        assert.deepEqual([real('passwordReset/mailer').notSetUp(), await real('passwordReset/mailer').ready()], [code === 'not-set-up', ['ok', 'warn'].includes(status)], `${name}: a new password by email`);
        assert.deepEqual(incidents.map((i) => i.title), title ? [title] : [], name);
        assert.equal(/not set up|undefined|null/i.test(page.next + (title ? incidents[0].explanation : '')), false, name);
        if (!title) continue;
        assert.equal(incidents[0].fingerprint, 'services:down:email', name);
        const help = real('aiops/playbooks').helpFor(incidents[0], null).steps.map((s) => s.text).join('\n'), advice = real('aiops/advisor').ruleAdvice(incidents[0]);
        assert.equal(/enter the account again and press \*\*Save\*\*/.test(help), code !== 'refused', name);
        assert.deepEqual([/copy of the damaged file/.test(help), /False alarm.*30 days at most/.test(help), /closes by itself later, about 15 minutes after/.test(help)], [code === 'unreadable', code === 'gone', true], name);
        assert.deepEqual([`${check.detail.error} ${check.detail.hint}`.split('Mail Account page').length, /^A System Admin has to/.test(check.detail.hint)], [2, ['gone', 'incomplete'].includes(code)], `${name}: the card names the page once`);
        if (code !== 'refused') assert.deepEqual([/could not reach/.test(incidents[0].explanation), advice.summary, advice.action], [false, `${title}.`, 'check-mail-login'], name);
    }
});

test('a repair counts for every page at once, without the next check of the recorder', async (t) => {
    const kiosk = start(t, { file: ACCOUNT, verify: refuse });
    await kiosk.recorder.runNow();
    assert.equal(kiosk.maintenance().summary, 'Not ready: Cannot log in to the mail server');
    kiosk.verify = null;
    t.mock.timers.tick(MINUTE);
    assert.equal((await mailPage(kiosk)).line, 'Cannot log in to the mail server', 'the answer of the last 5 minutes');
    assert.equal((await mailPage(kiosk, '?refresh=1')).line, 'Ready to send');
    assert.equal(kiosk.maintenance().summary, 'Ready to send');
    kiosk.verify = refuse; // the next round takes in what a page saw, and does not ask again itself
    const round = async () => (await kiosk.recorder.runNow()).results.find((r) => r.key === 'email')?.status;
    const still = () => real('aiops/detectors').runAll({ now: Date.now(), health: { runs: kiosk.recorder.runs(), before: [], everySeconds: 300 } }, { detectors: { services: { enabled: true, sensitivity: 3 } } }).still;
    const pageSees = (verify) => { t.mock.timers.tick(MINUTE); kiosk.verify = verify; return mailPage(kiosk, '?refresh=1'); };
    assert.deepEqual([await round(), await round(), still()], ['ok', undefined, []], 'once');
    kiosk.verify = null;
    assert.deepEqual([t.mock.timers.tick(5 * MINUTE), await round()], [undefined, 'ok'], 'a login of its own, and the next one is due in 30 minutes');
    assert.deepEqual([(await pageSees(refuse)).code, still(), await round(), await round(), still()], ['refused', ['services:down:email'], 'down', undefined, ['services:down:email']], 'it fails again, so its incident does not close');
    await pageSees(() => Promise.reject(Object.assign(new Error('late'), { code: 'ETIMEDOUT' })));
    assert.deepEqual([await round(), await round(), kiosk.recorder.latest('email').summary], ['down', undefined, 'Cannot reach the mail server'], 'another fault has other steps');
    assert.deepEqual([t.mock.timers.tick(5 * MINUTE), await round()], [undefined, 'down'], 'and a login of its own soon after');
    kiosk.write(account('second'));
    kiosk.verify = null;
    assert.equal(kiosk.maintenance().summary, 'Not checked yet', 'a login of an older account never counts for a new one');
    kiosk.write(CUT);
    assert.equal(kiosk.maintenance().summary, `The saved mail account cannot be read${NEXT}`, 'at once, and not yet whether a login still works');
    assert.equal((await mailPage(kiosk, '?refresh=1')).next.split('. ')[0], ON.slice(2), '"Check again" asks for a damaged file too');
    kiosk.write(account('third')); // a login is no proof for ever, and a clock that was set back does not make it younger
    await real('health/checks').checkEmail();
    const { current } = real('email/state'), at = Date.now(), limit = 41 * MINUTE;
    t.mock.timers.tick(limit);
    assert.equal(kiosk.maintenance().summary, 'Ready to send');
    t.mock.timers.tick(1000);
    assert.equal(kiosk.maintenance().summary, 'Not checked recently');
    t.mock.timers.setTime(at - 60 * MINUTE);
    assert.equal((await real('health/checks').checkEmail()).cached, undefined, 'an answer from later than now is not kept');
    t.mock.timers.setTime(at);
    await real('health/checks').checkEmail(true);
    assert.deepEqual([limit, limit + 1000, -limit - 1000].map((ms) => current({ maxAgeMs: limit, now: at + ms }).code), ['ready', 'too-old', 'too-old']);
    kiosk.verify = refuse;
    real('email/state').forget(); // as after a test email, else the answer of the last minute counts
    await real('health/checks').checkEmail(true);
    assert.deepEqual([limit, limit + 1000].map((ms) => { const { code, fault, status } = current({ maxAgeMs: limit, now: at + ms }); return [code, fault, status]; }), [['refused', true, 'down'], ['too-old', false, 'unknown']]);
    kiosk.write('{}');
    await real('health/checks').checkEmail();
    assert.equal(current({ maxAgeMs: limit, now: at + 5 * limit }).code, 'not-set-up', 'whatever its age');
});

test('a login that works does not prove that emails go out, only an email that went out does', async (t) => {
    const kiosk = start(t, { file: ACCOUNT }), DAYS = 30 * 24 * 60 * MINUTE, { recordTest } = real('email/adminRoutes'), { current } = real('email/state');
    const page = async (emails, verify = null) => { t.mock.timers.tick(16 * MINUTE); Object.assign(kiosk, { emails, verify }); const { code, next } = await mailPage(kiosk, '?refresh=1'); return [code, next.replace(/^Sending as .* ms\)\. ?/, ''), Date.now() - kiosk.asked[0], Date.now() - kiosk.asked[1]]; };
    const AMBER = ['not-sent', 'Press Send test to see whether the mail server takes an email.', DAYS, 0], ready = (hint) => ['ready', hint, DAYS, 0], sent = { lost: 0 };
    for (const some of [LOST.slice(1), [LOST[0], sent, LOST[2]]]) assert.deepEqual([await page(some), await page([sent, ...some.slice(1)])], [ready('The newest visitor email was not sent.'), ready('')]);
    assert.deepEqual(await page(new Error('Table is locked')), ready('Whether the newest visitor emails went out could not be read.'));
    assert.deepEqual([(await page(LOST, refuse))[0], await page(LOST), (await page(new Error('Table is locked')))[0]], ['refused', AMBER, 'not-sent'], 'a repaired login is no email, and a silent database takes no fault away');
    assert.deepEqual([recordTest(false), current().code, (await page(LOST)).slice(1, 3)], [undefined, 'not-sent', [`${AMBER[1]} The last test failed too.`, DAYS]]);
    assert.deepEqual([recordTest(true), current().code, t.mock.timers.tick(MINUTE)], [undefined, 'not-checked', undefined], 'the page asks again');
    for (const later of [0, 1, 2]) assert.deepEqual([(await page([]))[2], recordTest(false)], [(16 * later + 17) * MINUTE, undefined], `only what came after the test that went out, also with ${later} that failed since`);
    assert.deepEqual([t.mock.timers.setTime(MORNING - MINUTE), (await page([]))[2]], [undefined, DAYS], 'a test from a clock that was ahead');
    assert.equal(kiosk.sql.replace(/\s+/g, ' '), "SELECT /*+ MAX_EXECUTION_TIME(2000) */ t.email_state = 'failed' AND f.email_sent_at IS NULL AS lost, COALESCE(t.committed_at, t.received_at) + INTERVAL t.email_ms * 1000 MICROSECOND AS ended FROM submission_traces t LEFT JOIN feedback f ON f.id = t.feedback_id WHERE t.email_state IN ('sent', 'failed') AND t.email_ms > 0 AND t.received_at BETWEEN ? AND ? ORDER BY t.received_at DESC, t.id DESC LIMIT 3");
});

// the newest three failed, and staff sent an older one again: it went out, so the mail server takes emails
test('an email that went out after the newest failed one ends "not sent" for every page, without a new login', async (t) => {
    let logins = 0; const ended = new Date(MORNING - 5 * MINUTE), emails = LOST.map((row, i) => ({ ...row, ended: new Date(+ended - i * MINUTE) })), kiosk = Object.assign(start(t, { file: ACCOUNT, emails, verify: async () => { logins++; } }), { went: +ended - MINUTE }), { checkEmail, lookAgain } = real('health/checks'), { current } = real('email/state'); const minutes = (iso) => (Date.parse(iso) - MORNING) / MINUTE, now = () => { const { code, at, seenAt } = current(); return [code, minutes(at), minutes(seenAt), logins]; }, { mailStep } = real('maintenance/runner');
    assert.deepEqual([(await checkEmail(true)).detail.code, now()], ['not-sent', ['not-sent', 0, 0, 1]], 'the one before the newest failed one proves nothing');
    kiosk.went = MORNING + MINUTE / 2; t.mock.timers.tick(MINUTE / 4); await lookAgain(); assert.deepEqual(now(), ['not-sent', 0, 0.25, 1], 'a time still to come'); t.mock.timers.tick(MINUTE / 2); kiosk.went = new Error('Table is locked'); await lookAgain(); assert.deepEqual(now(), ['not-sent', 0, 0.25, 1], 'a database without an answer takes no fault away, and nobody has looked then');
    kiosk.went = MORNING + MINUTE / 2; assert.deepEqual([(await mailStep()).summary, now(), kiosk.maintenance().state], ['Ready to send', ['ready', 0, 0.75, 1], 'ok'], 'the visitor path check asks the database itself');
    assert.deepEqual([(await mailPage(kiosk, '?refresh=1')).line, (await checkEmail(true)).summary.replace(/\d+ ms/, 'x'), logins], ['Ready to send', 'Ready to send: custom login works, x', 1]);
    Object.assign(kiosk, { went: null }); assert.deepEqual([(await mailPage(kiosk)).code, now()], ['not-sent', ['not-sent', 0, 0.75, 1]], 'and the other way round: three that failed since'); kiosk.went = MORNING + MINUTE; t.mock.timers.tick(MINUTE); assert.deepEqual([(await checkEmail(true)).status, Date.parse(current().nextAt) - Date.now()], ['ok', 5 * MINUTE], 'the login gave the same answer again'); kiosk.verify = refuse; t.mock.timers.tick(5 * MINUTE); await checkEmail(true); await lookAgain(); assert.equal(current().code, 'refused', 'a login that fails is no question for the database'); });
// the login was refused, the mail server was repaired, and emails went out again: the pages said for more than 5 minutes that the login fails
test('an email that went out after a failed login ends its pause with a new login, and only once while the login keeps failing', async (t) => {
    let at = [], went = null; const kiosk = start(t, { file: ACCOUNT }), { checkEmail } = real('health/checks'), { current, forget } = real('email/state'), { mailStep } = real('maintenance/runner'), login = (answer) => { kiosk.verify = async () => { at.push(Date.now()); return answer(); }; }, wait = (seconds) => { t.mock.timers.tick(seconds * 1000); kiosk.went = went === 'now' ? Date.now() : went; };
    for (const ask of [() => checkEmail(true), () => checkEmail(), mailStep, () => mailPage(kiosk), () => mailPage(kiosk, '?refresh=1')]) { forget(); at = []; login(refuse); await checkEmail(true); went = at[0]; wait(10); await ask(); login(() => true); await ask(); assert.deepEqual([at.length, current().code], [1, 'refused'], 'no email went out after it'); went = Date.now(); wait(1); await Promise.all([ask(), ask()]); assert.deepEqual([at.length, current().code], [2, 'ready'], String(ask)); }
    forget(); at = []; went = 'now'; login(refuse); const from = Date.now(); while (Date.now() < from + 60 * MINUTE) { await Promise.all([checkEmail(true), mailStep(), mailPage(kiosk)]); wait(30); } assert.deepEqual(at.map((time) => (time - from) / MINUTE), [0, 0.5, 5.5, 20.5, 35.5, 50.5], 'the other server sends all the time, and the pauses count on');
    // the band has the login that failed, an email went out after it, and the one early login is used up: "Check again" changes nothing, a test email does
    forget(); at = []; login(refuse); let run = null; const check = async () => { const mail = await mailStep(), now = new Date().toISOString(); run = { at: now, steps: [{ key: 'save', state: 'ok', detail: { testedAt: now } }, { key: 'mail', ...mail }] }; }, begin = Date.now(), burst = real('maintenance/burst').createBurst({ opened: () => new Date(begin), events: () => [{ at: new Date(begin).toISOString(), level: 'error', message: 'Error saving feedback: x', code: 'ER_LOCK_WAIT_TIMEOUT' }], open: async () => [], ping: async () => 9, free: async () => 1e12, run: () => run, rows: async (sql) => (/AS first/.test(sql) ? [{ first: new Date(went), again: new Date(went), last: new Date(went) }] : []), saves: async () => ({ state: 'saved', n: 0, warns: false, savedAt: null, failedAt: null }) }), says = async () => [(await burst.forIncident({ detector: 'logs', kind: 'burst', status: 'open' }, [])).step.text, run.steps[1].summary, at.length];
    await checkEmail(true); wait(10); went = Date.now(); wait(10); await check(); wait(10); went = Date.now(); wait(10); await check(); const stays = ['Press "Send test" on the Mail Account page.', 'Not ready: Cannot log in to the mail server', 2]; assert.deepEqual([await says(), await check(), await says()], [stays, undefined, stays]); login(() => true); wait(10); real('email/adminRoutes').recordTest(true); await mailPage(kiosk); assert.deepEqual([await says(), wait(10), await check(), await says()], [['Press "Check again".', stays[1], 3], undefined, undefined, ['Nothing to repair.', 'Ready to send', 3]], 'the page of the test email asks for its state at once, and that makes the login'); // sendTestEmail in email.js
    forget(); login(refuse); await checkEmail(true); wait(1); login(() => new Promise(() => {})); const step = mailStep(); await settle(3); t.mock.timers.tick(5000); assert.equal((await step).summary, 'Not ready: Cannot log in to the mail server', 'a login that hangs does not hold the check of the visitor path'); });
test('an account that changes while a login runs gets no answer of the old one, and a slow login does not hide a newer one', async (t) => {
    const kiosk = start(t, { file: ACCOUNT }), { checkEmail } = real('health/checks'), { current } = real('email/state');
    const held = () => { let end; kiosk.verify = () => new Promise((resolve, reject) => { end = { resolve, reject }; }); return () => end; };
    let end = held();
    const slow = checkEmail(true);
    await settle(3);
    kiosk.write(account('second'));
    end().resolve();
    const answer = await slow;
    assert.deepEqual([answer.status, answer.summary, answer.detail.code, answer.detail.sender, current().code], ['unknown', 'Not checked yet', 'not-checked', undefined, 'not-checked']);
    kiosk.write(account('first'));
    end = held();
    const asked = mailPage(kiosk, '?refresh=1');
    await settle(3);
    kiosk.write(account('second'));
    end().resolve();
    const { line, status } = await asked;
    assert.deepEqual([line, status.sender, status.login.status], ['Not checked yet', 'second', 'unknown'], 'the address of the new account; login.status is for a page from before the update');
    end = held();
    const first = checkEmail(true);
    await settle(3);
    kiosk.verify = null;
    real('email/adminRoutes').recordTest(true); // a test email went out meanwhile, so the next call does not wait for the slow login
    assert.equal((await checkEmail(true)).status, 'ok');
    end().reject(Object.assign(new Error('late'), { code: 'ETIMEDOUT' }));
    assert.deepEqual([(await first).status, (await first).cached, current().code], ['ok', true, 'ready'], 'the check that began last, on every page');
    const open = fs.readFileSync, hold = t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (/emailConfig\.json$/.test(file)) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return open(file, ...rest); });
    kiosk.write(account('third'));
    assert.equal((await checkEmail(true)).detail.code, 'unreadable');
    hold.mock.restore();
    assert.equal(current().code, 'not-checked', 'another program held the file, and that ends without a new one');
});

test('many checks make few logins: calls at the same moment share one, and a forced one within a minute gets its answer', async (t) => {
    let logins = 0; const ends = [], kiosk = start(t, { file: ACCOUNT, verify: async () => { logins++; } }), { checkEmail } = real('health/checks'); const ask = async (...forced) => { logins = 0; return [(await Promise.all(forced.map((force) => checkEmail(force)))).map((check) => Boolean(check.cached)), logins]; };
    assert.deepEqual([await ask(true, true, false), t.mock.timers.tick(MINUTE - 1), await ask(true, true), t.mock.timers.tick(1), await ask(true, true)], [[[false, false, false], 1], undefined, [[true, true], 0], undefined, [[false, false], 1]]);
    t.mock.timers.tick(5000); assert.deepEqual([kiosk.write(account('second')), await ask(true), real('email/state').forget(), await ask(true), await ask(true)], [undefined, [[false], 1], undefined, [[false], 1], [[true], 0]], 'another account, and a test email that went out'); const { next, status } = await mailPage(kiosk, '?refresh=1'), from = new Date(Math.ceil(Date.parse(status.state.nextAt) / MINUTE) * MINUTE).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' }); assert.ok(next.endsWith(`Login checked today. No new login was made, because many in a short time can lock the account. The next one is possible from ${from}. When the mail server works again, Send test shows it at once.`), next); assert.doesNotMatch((await mailPage(kiosk)).next, /No new login/, 'only to somebody who pressed the button');
    kiosk.verify = () => new Promise((resolve) => { ends.push(resolve); }); const asked = [t.mock.timers.tick(MINUTE), checkEmail(true), checkEmail(true), real('email/state').forget(), checkEmail(true), kiosk.write(account('third')), checkEmail(true)]; await settle(3).then(() => ends.forEach((end) => end())); assert.deepEqual([ends.length, (await Promise.all(asked)).at(-1).detail.sender], [3, 'third'], 'the same while a login runs'); });
// one sign off every 30 s, an open incident that asks every 5 s, and a mail server that takes the login and drops every email: 59 logins in an hour, and "Wait a moment." all the time. The same with one that refuses the login: "Wait a moment." in the last minute of every 15
for (const [code, answer, steps, most] of [['ECONNECTION', async () => {}, [0, 12, 24, 204, 216, 396, 408, 588, 600], 1], ['EAUTH', refuse, [0, 61, 122, 302, 482, 662], 0]]) test(`with the same answer again the next login waits 1, 5 and then 15 minutes, and an incident never waits for one that does not come: ${code}`, async (t) => {
    const at = [], kiosk = start(t, { file: ACCOUNT, verify: async () => { at.push((Date.now() - MORNING) / MINUTE); return answer(); } }), { checkEmail } = real('health/checks'), { current, forget } = real('email/state'), lines = [], step = 5000; const burst = real('maintenance/burst').createBurst({ opened: () => new Date(MORNING - MINUTE), events: () => lines, open: async () => [], test: () => null, traced: () => true, ping: async () => 9, free: async () => 1e12, rows: async (sql) => (/AS first/.test(sql) ? [{}] : []) }); let waits = 0, longest = 0;
    for (const end = MORNING + 60 * MINUTE; Date.now() < end; t.mock.timers.tick(step)) { if ((Date.now() - MORNING) % 30000 === 0) lines.push({ at: new Date().toISOString(), level: 'error', message: 'Error details: x', code }); const { row } = await burst.forIncident({ detector: 'logs', kind: 'burst', status: 'open' }, []); await settle(3); longest = Math.max(longest, waits = row === 5 ? waits + 1 : 0); }
    assert.deepEqual([at, longest], [steps.map((n) => (n * step) / MINUTE), most]); if (answer === refuse) return;
    const next = () => (Date.parse(current().nextAt) - Date.now()) / MINUTE, ask = async (minutes, ...how) => { t.mock.timers.tick(minutes * MINUTE); const { cached = false, nextAt } = await checkEmail(...how); return [cached, nextAt === (cached ? current().nextAt : undefined), next()]; };
    assert.deepEqual([await ask(0, true), await ask(4, false), await ask(1, true)], [[true, true, 5], [true, true, 1], [false, true, 15]], 'for every page'); kiosk.verify = refuse; assert.deepEqual([await ask(15, true), await ask(1, true)], [[false, true, 1], [false, true, 5]], 'another answer starts with a minute again');
    assert.deepEqual([await ask(5, true, true), await ask(5, true, true), await ask(5, true), await ask(16, true)], [[false, true, 5], [false, true, 5], [false, true, 15], [false, true, 1]], 'the checks in the background do not count, and a quiet time ends it'); assert.deepEqual([await ask(1, true), forget(), await ask(0, true), kiosk.write(account('second')), await ask(0, true)], [[false, true, 5], undefined, [false, true, 1], undefined, [false, true, 1]], 'a test email that went out, and another account'); t.mock.timers.setTime(Date.now() - 60 * MINUTE); assert.deepEqual([current().nextAt, await ask(0, true)], [null, [false, true, 1]], 'a clock that was set back'); });
test('the wait after logins that worked ends for one login when an email loses its connection, and a server that cannot be reached never makes it longer', async (t) => {
    const kiosk = start(t, { file: ACCOUNT }), { checkEmail } = real('health/checks'), { current, nextLogin } = real('email/state'), lines = [], at = [], late = () => new Promise((resolve, reject) => { setTimeout(() => reject(Object.assign(new Error('late'), { code: 'ETIMEDOUT' })), 8000); }), login = (answer) => { kiosk.verify = async () => { at.push((Date.now() - MORNING) / 1000); return answer(); }; }; const burst = real('maintenance/burst').createBurst({ opened: () => new Date(MORNING), events: () => lines, open: async () => [], test: () => null, traced: () => true, ping: async () => 9, free: async () => 1e12, rows: async (sql) => (/AS first/.test(sql) ? [{}] : []) });
    const says = []; for (const wait of [0, 61, 307]) { t.mock.timers.tick(wait * 1000); login(() => true); await checkEmail(true); }
    t.mock.timers.tick(21000); login(late); lines.push({ at: new Date().toISOString(), level: 'error', message: 'Error details: x', code: 'ECONNECTION' }); for (let s = 0; s < 1200 && !/internet/.test(says.at(-1)); s += 5) { t.mock.timers.tick(5000); await settle(3); says.push((await burst.forIncident({ detector: 'logs', kind: 'burst', status: 'open' }, [])).step.text); await settle(3); }
    assert.deepEqual([says.length * 5, says.at(-2), at], [50, 'Wait a moment.', [0, 61, 368, 429]], 'a minute after the last login, and not 15');
    const later = async () => { t.mock.timers.tick(MINUTE); const asked = checkEmail(true); await settle(3); t.mock.timers.tick(8000); return (await asked).cached; }; assert.deepEqual([await later(), await later(), await later(), login(() => true), await later(), current().code], [undefined, undefined, undefined, undefined, undefined, 'ready'], 'a repair shows after a minute too');
    assert.equal(nextLogin({ at: MORNING, again: 2 }, MORNING + 2 * MINUTE, MORNING - 1), new Date(MORNING + 15 * MINUTE).toISOString(), 'a line from before the login ends no wait'); });

test('a login that ends late does not hide the one that runs, and a test email that failed asks for no new one', async (t) => {
    const ends = [], kiosk = start(t, { file: ACCOUNT, verify: () => new Promise((resolve) => { ends.push(resolve); }) }), { checkEmail } = real('health/checks'), asked = [checkEmail(true)];
    await settle(3); kiosk.write(account('second')); asked.push(checkEmail(true)); await settle(3);
    ends[0](); await asked[0];
    asked.push(checkEmail(true)); real('email/adminRoutes').recordTest(false); asked.push(checkEmail(true)); await settle(3);
    assert.equal(ends.length, 2);
    ends.forEach((end) => end()); await Promise.all(asked);
});

test('a mail server that says nothing for 15 seconds is a fault', async (t) => {
    const kiosk = start(t, { file: ACCOUNT, verify: () => new Promise(() => {}) }), asked = real('health/checks').checkEmail();
    await settle(3);
    t.mock.timers.tick(15000);
    assert.deepEqual([(await asked).status, kiosk.maintenance().summary], ['down', 'Not ready: Cannot reach the mail server']);
});

test('words that were saved before are read as what they said then, and unknown with the words of a failed check was "not set up"', () => {
    const { ofRow, WORDS } = real('email/state');
    const rows = [['ok', 'gmail login works, 300 ms', 'ready'], ['ok', 'Ready to send', 'ready'],
        ['unknown', 'The mail check failed', 'not-set-up'], ['unknown', 'Cannot log in to the mail server', 'not-set-up'], ['unknown', '', 'not-set-up'], ['unknown', 'Mail is not set up', 'not-set-up'],
        ['unknown', 'Not checked recently', 'too-old'], ['unknown', 'Not checked yet', 'not-checked'],
        ['down', 'Could not log in', 'refused'], ['warn', 'Not ready: Cannot reach the mail server', 'unreachable'], ['down', undefined, 'other'], ['down', null, 'other']];
    for (const [status, summary, code] of rows) assert.equal(ofRow({ status, summary }).code, code, `${status} ${summary}`);
    for (const [code, words] of Object.entries(WORDS)) if (!['ready', 'not-set-up', 'not-checked', 'too-old'].includes(code)) assert.deepEqual(ofRow({ status: 'down', summary: words }), { code, fault: true, words });
    assert.equal(ofRow().code, 'other');
});

test('"not set up" is only said in the one list, and in places that have a reason for words of their own', () => {
    const OWN = {
        'backend/features/email/state.js': 'the one list',
        'backend/features/email/service.js': 'the log of a start, and the answer of an email that was not sent',
        'backend/features/passwordReset/service.js': 'a sentence for somebody who is not signed in, only after the code says so',
        'backend/features/trace/signOffNow.js': 'a past sign off: which of three reasons it was is not saved',
        'frontend/admin/js/health.js': 'the short word of the card and the heading, by the status "off"',
        'frontend/admin/js/maintenanceVerdict.js': 'the short words of the map, by the words of a saved run',
        'frontend/admin/js/maintenanceReliability.js': 'an example of a step whose result is not known, in past days'
    };
    const found = new Set();
    const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((entry) => {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return ['data', 'cache', 'certs', 'node_modules'].includes(entry.name) ? null : walk(file);
        if (/\.(js|html)$/.test(file) && read(file).split('\n').some((line) => !/^\s*(\/\/|\*)/.test(line) && /mail[^.]*\bnot set up|\bnot set up\b.*mail|No mail account/i.test(line))) found.add(file); // a comment is not on any page
    });
    ['backend', 'frontend/admin'].forEach(walk);
    assert.deepEqual([...found].sort(), Object.keys(OWN).sort());
});
// <Jun Kai end>
