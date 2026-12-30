// Owner: Role 3, Jun Kai.
// Unit tests for the whole answer of a burst of errors, field by field (backend/features/maintenance/burstRules.js), and for the reads around it
// (burst.js, health/checks.js and core/log.js). The rows of the table: burst.test.js, the whole way: burstRules.test.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { answerFor } = require('../../backend/features/maintenance/burstRules'), { createBurst, SENT_SQL, FAILED_SQL, TRIES_SQL } = require('../../backend/features/maintenance/burst');
const { ofRow, WORDS } = require('../../backend/features/email/state');
const MIN = 60000, NOW = Date.parse('2026-12-28T06:00:00Z'), GB = 1024 ** 3, ago = (m) => NOW - m * MIN; // 2:00 pm in Singapore
const kind = (part, count, m, code = null) => ({ line: `about ${part}`, count, part, at: ago(m), code });
// the facts: lines of these kinds, a login that worked a minute ago, a quick database, room on the drive and nothing else open
// and a sign off that was saved 2 minutes ago
const SAVED = { state: 'saved', n: 0, warns: false, savedAt: ago(2), failedAt: null, shut: false, trial: { state: null, at: null, savedAt: null } }, ON = { ...SAVED, goes: 'test' };
function answer(kinds, { mail = 'ready', login = 1, half = 'login', first, last = first, left = 0, staffAt = 0, ...facts } = {}) {
    const about = kinds.find((k) => k.part === 'email'), total = kinds.reduce((n, k) => n + k.count, 0), outs = [first, last].filter(Boolean).map(ago);
    return answerFor({ now: NOW, closed: false, checking: false, running: false, tries: [], tests: [], saves: SAVED, test: null, db: { ms: 12, at: ago(0) }, free: 212 * GB, open: { mail: null, database: null, disk: null }, sent: { first: outs[0] ?? null, again: outs.find((t) => t > about?.at) ?? null, last: outs[1] ?? null }, address: [], noneTaken: false, run: { at: null, faults: [] },
        failed: { count: left, sure: left, newest: left ? 812 : null, ids: [812, 811, 810, 809].slice(0, left), fails: [812, 811, 810, 809].slice(0, left), waits: null, way: null }, email: mail.why ? mail : { ...ofRow({ status: 'warn', summary: WORDS[mail] }), at: ago(login), seenAt: ago(login) },
        lines: { total, from: ago(5), to: NOW, kinds, email: about ? { at: about.at, line: about.line, half, code: about.code, staffAt } : null, failedLoginAt: null }, ...facts });
}
const mail = (count, m, code) => kind('email', count, m, code), db = (count, m) => kind('database', count, m), none = (count) => kind(null, count, 1), what = (list) => list.map((one) => one.what);
const test812 = (m, half = 'email', id = 812) => ({ id, at: ago(m), half });

test('how many errors are about a part is said in words that fit the number', () => {
    const amount = (...kinds) => answer(kinds, { mail: 'refused' }).reason.replace(/^.*?, and /, '');
    assert.deepEqual([amount(mail(9, 1)), amount(mail(9, 1), db(1, 1)), amount(mail(8, 1), db(2, 1)), amount(mail(5, 1), db(4, 1), none(1)), amount(mail(1, 1), db(1, 4), none(1))],
        ['all errors are about the email.', 'nearly all errors are about the email.', 'most errors are about the email.', '5 of 10 errors are about the email.', '1 of 3 errors is about the email.']);
    assert.match(answer([db(3, 4)], { mail: 'refused', lines: { total: 3, from: ago(4), to: ago(4), kinds: [db(3, 4)], earlier: [mail(9, 9)], email: { at: ago(9), line: 'x', half: 'login', code: null, staffAt: 0 }, failedLoginAt: null } }).reason, /, and earlier errors are about the email\.$/, 'nothing is left to do about the newer lines');
    const earlier = answer([none(1)], { mail: 'refused', lines: { total: 1, from: ago(1), to: ago(1), kinds: [none(1)], email: { at: ago(9), line: 'x', half: 'login', code: null, staffAt: 0 }, failedLoginAt: null } });
    assert.deepEqual([earlier.others[0].found.split(':')[0], earlier.found], ['Earlier errors are about the email', 'The kiosk does not know what the newest error is about.']);
});
test('the answer of a refused login, with everything in it', () => {
    const { lines, ...rest } = answer([mail(5, 3, 'EAUTH 535'), db(5, 1), none(1)], { mail: 'refused', login: 2, saves: ON });
    assert.equal(lines.kinds.length, 3);
    assert.deepEqual(rest, {
        closed: false, row: 2, main: 'email', found: '5 of 11 errors are about the email: Cannot log in to the mail server.', line: null, readAt: new Date(ago(2)).toISOString(), checking: false,
        step: { text: 'Open the Mail Account page.', button: { kind: 'mail', id: null, label: 'Open Mail Account' }, admin: true, steps: 'mail', done: false, after: null },
        reason: 'The mail server refused the login at 1:58 pm, and 5 of 11 errors are about the email.', works: 'You see that it worked when a visitor email goes out.',
        others: [{ part: 'database', count: 5, row: 10, found: 'The database answers, but its errors go on.', step: 'Give the error lines to the technical team. They are in the incident file, which you can print.', admin: false, button: { kind: 'file', id: null, label: 'Open the incident file' } },
            { part: null, count: 1, row: 12, found: 'The kiosk does not know what 1 of 11 errors is about.', step: 'Give the error lines to the technical team. They are in the incident file, which you can print.', admin: false, button: { kind: 'file', id: null, label: 'Open the incident file' } }],
        shown: [{ what: 'The mail server refused the login at 1:58 pm', fact: '5 of 11 errors are about the email', proven: true }, { what: 'The database answers', fact: 'The kiosk asked a question: it answered in 12 ms at 2:00 pm', proven: true }],
        ruledOut: [{ what: 'The drive of the kiosk is full', fact: '212.0 GB free at 2:00 pm' }], notKnown: [{ what: 'What 1 of the errors means', why: 'a technician has to read them' }]
    });
    assert.equal(answer([mail(5, 3)], { mail: 'unreadable' }).reason, `${WORDS.unreadable}, and all errors are about the email.`);
});
test('the words about emails follow what went out and what did not', () => {
    const say = (kinds, given) => { const { row, found, reason, works, step } = answer(kinds, given); return [row, found, reason, works, step.text]; }, OLD = [mail(9, 4)], FRESH = [mail(9, 1, 'EMESSAGE 552')], SENT = 'An email went out again at 1:58 pm.';
    assert.deepEqual(say(OLD, { first: 2, left: 2 }), [4, `${SENT} 2 visitor emails did not go out.`, 'All 9 errors are about the email. An email went out after the newest error (1:56 pm). Emails that failed are not sent again by themselves.',
        'You see that it worked when no failed visitor email is left.', 'Open sign off 812 and press "Send the email again". Then do the same for the other one: this panel names it next.']);
    assert.match(say(OLD, { first: 2, left: 5 })[4], /the other 4: this panel names them one by one\.$/);
    assert.match(say(OLD, { first: 2, left: 1 }).join(' '), /1 visitor email did not go out.*again"\.$/);
    assert.deepEqual([say(OLD, { first: 2 })[2], say(OLD, { first: 2 })[4]], ['All 9 errors are about the email. An email went out after the newest error (1:56 pm).', 'Nothing to repair.']);
    const page = (code) => ({ ...ofRow({ status: 'warn', summary: WORDS[code] }), at: ago(1), seenAt: ago(1) }); assert.deepEqual(['not-sent', 'ready'].map((code) => say(OLD, { email: page(code), first: 0.5 })[4]), ['Press "Check again".', 'Nothing to repair.'], 'the band says "not sent" until the mail check has seen the email that went out');
    assert.match(say(OLD, { mail: 'not-sent', first: 2 })[4], /Send test/);
    assert.deepEqual([{ first: 2 }, { mail: 'not-sent' }, {}].map((given) => say(FRESH, { half: 'email', ...given })[1].split('but ')[1]), ['the newest email did not go out.', 'the newest visitor emails did not go out.', 'an email did not go out.']);
    assert.deepEqual([{ why: 'x' }, { count: 0, newest: null }].map((failed) => say(OLD, { failed })[3]), ['You see that it worked when a visitor email goes out.', 'You see that it worked when the test email goes out.']);
    const reason = (failedLoginAt) => answer([mail(9, 4)], { login: failedLoginAt ? 5 : 9, lines: { total: 9, from: ago(5), to: NOW, kinds: [mail(9, 4)], email: { at: ago(4), line: 'x', half: 'login', code: null, staffAt: 0 }, failedLoginAt } }).reason;
    assert.deepEqual([reason(ago(4)), reason(null)], ['The newest one about the login to the mail server came after the last login that worked.', 'The last answer of the mail check is too old.'].map((text) => `All 9 errors are about the email. ${text}`));
    const odd = answer([mail(9, 4)], { half: 'email', first: 5, last: 5, left: 1, tries: [test812(3)] }), again = answer([mail(9, 4)], { first: 2 });
    assert.deepEqual([odd.works, what(odd.notKnown), what(again.notKnown), again.works], ['You see that it worked when the email of sign off 812 goes out.', ['Why the email of sign off 812 does not go out'], ['Why emails failed before'], 'This incident closes by itself when no new errors come.']);
    const some = (left, ...more) => answer([mail(9, 4)], { half: 'email', first: 5, last: 5, left, tries: [test812(3), ...more] }).step.after.text;
    assert.deepEqual([some(4, test812(4, 'login', 7), test812(4, 'login', 8)), some(4, test812(4, 'email', 811))].map((text) => text.slice(0, 11)), ['The other 3', 'The other 2'], 'a try that failed at the login is worth another one');
    assert.deepEqual([some(3), some(2), some(1)].map((text) => text.replace(/ ?After the technical team has answered, open sign off 812 and press "Send the email again"\.$/, '')), ['The other 2 may go out now: send them again too.', 'The other one may go out now: send it again too.', '']);
});
test('the newest try decides which email is named, and a test email that went out is no failure', () => {
    const OLD = [mail(9, 4, 'EMESSAGE 552')], found = (given) => { const a = answer(OLD, { half: 'email', left: 4, ...given }); return [a.row, a.found, a.step.after && a.step.after.id]; };
    assert.deepEqual(found({ tries: [test812(3)], test: { ok: false, at: ago(1) } }), [6, 'The mail server accepts the login of the kiosk, but the test email did not go out.', 812]);
    assert.deepEqual(found({ tries: [test812(1, 'email', 700), test812(3)], test: { ok: false, at: ago(2) } }), [6, 'The mail server accepts the login of the kiosk, but the email of sign off 700 did not go out.', 700]);
    assert.equal(found({ test: { ok: true, at: ago(2) } })[0], 7);
});
test('who can do a step, which line belongs to it, and when its fact was read', () => {
    const of = (...given) => { const { step, line, readAt, shown } = answer(...given); return [step.admin, line, readAt, shown.map((s) => s.proven)]; }, at = (m) => new Date(ago(m)).toISOString();
    assert.deepEqual(of([mail(9, 4)]), [true, null, at(1), [true]]);
    assert.deepEqual(of([mail(9, 4)], { mail: { why: 'x' } }), [true, null, at(0), []]);
    assert.deepEqual(of([mail(9, 1)], { half: 'email' }), [false, 'about email', at(1), [false]], 'an email without a code is not proven to fail by itself');
    assert.deepEqual(of([mail(9, 1, 'EMESSAGE 552')], { half: 'email' }), [false, 'about email', at(1), [true]]);
    assert.equal(answer([none(9), mail(1, 4)]).others[0].admin, true);
    assert.equal(answer([db(9, 1), mail(1, 4)], { mail: 'unreachable' }).others[0].step, 'Look whether the server PC has internet.', 'no steps stand below a line of the list');
    assert.deepEqual([of([mail(9, 1)], { half: 'email', login: 3 })[2], of([mail(9, 3)], { login: 4 })[2]], [at(1), at(3)], 'a line that is newer than the login decides');
});
test('ruled out is only what a fact speaks against, and nothing that could not be read', () => {
    const out = (given, kinds = [none(3), mail(1, 4)]) => what(answer(kinds, given).ruledOut).map((text) => text.split(' ')[1]), BAD = { why: 'the read failed' };
    assert.deepEqual([out({}), out({ free: BAD }), out({ open: BAD }), out({ open: { database: 5 } }), out({ db: { ms: 500, at: NOW } }), out({ mail: 'refused' }), out({ login: 9 }), out({}, [none(3)])],
        [['drive', 'database', 'mail'], ['database', 'mail'], ['drive', 'mail'], ['drive', 'mail'], ['drive', 'mail'], ['drive', 'database'], ['drive', 'database'], ['drive', 'database']]);
    assert.equal(answer([none(3)], { open: { disk: 7 } }).ruledOut[0].fact, '212.0 GB free at 2:00 pm. An incident about this drive is open, but it is not full');
    // "Nothing to repair" says how fresh its look at the email is, because an email that stopped after that has left no line yet
    const EMAIL = 'Whether the email works now', seen = (kinds, more) => answer(kinds, more).notKnown.find((n) => n.what === EMAIL)?.why;
    assert.deepEqual([seen([db(5, 3)], { login: 13 }), seen([db(5, 3)], { login: 13, first: 4 }), seen([db(5, 3)], { login: 3, mail: 'refused' }), seen([db(5, 3)], { mail: 'not-checked' })],
        ['the login to the mail server worked at 1:47 pm, and this panel looks again every minute', 'an email went out at 1:56 pm, and this panel looks again every minute', 'the last login to the mail server failed at 1:57 pm, and this panel looks again every minute', 'the kiosk has not logged in to the mail server lately, and this panel looks again every minute']);
    assert.deepEqual([seen([db(5, 1), none(4)], { saves: ON }), seen([db(5, 3)], { off: true }), seen([db(5, 3)], { mail: 'not-set-up' }), seen([db(5, 3)], { mail: BAD }), seen([db(5, 3), mail(1, 9)], { first: 4 })], Array(5).fill(undefined));
    assert.deepEqual(what(answer([db(5, 1), none(4)], { free: BAD, saves: ON }).notKnown), ['What 4 of the errors mean', 'Why the errors of the database go on', 'How much is free on the drive of the kiosk']);
});
test('no lines give no step, and a part whose lines are over is only named while something is left', () => {
    const [empty, closed] = [answer([]), answer([], { closed: true })];
    assert.deepEqual([empty.step, empty.main, closed.step, closed.main, answer([db(2, 1), none(3)], { closed: true }).main], [null, null, null, null, null]);
    const earlier = (given) => answer([none(3)], { ...given, lines: { total: 3, from: ago(1), to: ago(1), kinds: [none(3)], earlier: [mail(2, 9)], email: { at: ago(9), line: 'x', half: 'login', code: null, staffAt: 0 }, failedLoginAt: null } });
    const many = answer(Array.from({ length: 35 }, () => none(1)), { mail: 'refused' }).lines;
    assert.deepEqual([many.total, many.kinds.length, many.more], [35, 30, 5], 'a flood of different texts does not fill the page');
    assert.deepEqual([answer([...Array.from({ length: 35 }, () => none(2)), kind('update', 1, 1)]).lines].map(({ kinds, more }) => [kinds.length, kinds.at(-1).part, more]), [[31, 'update', 5]], 'the biggest text of each part stays');
    assert.deepEqual([earlier({ first: 2 }), earlier({ first: 2, left: 3 })].map((a) => [a.others.length, a.lines.kinds.length]), [[0, 1], [1, 2]]);
});

// ---- the reads
test('the log keeps the code of what was printed, whatever kind of thing it was', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burst-codes-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); t.mock.method(console, 'error', () => {});
    const capture = require('../../backend/core/log').captureEvents('server', { dir }), LINES = [[{ code: 'EAUTH' }], [Object.assign(new Error('x'), { fatal: true }), { code: 'EAUTH' }], ['ER_NO_SUCH_TABLE'], ['EACCES'], ['ADMIN']];
    try { for (const line of LINES) console.error('Saving failed:', ...line); } finally { capture.stop(); }
    assert.deepEqual(fs.readFileSync(capture.file, 'utf8').trim().split('\n').map((line) => { const { code, fatal } = JSON.parse(line); return [code, fatal]; }), [['EAUTH', undefined], [undefined, true], ['ER_NO_SUCH_TABLE', undefined], ['EACCES', undefined], [undefined, undefined]]);
});
const EVENT = (level, message, m, code) => ({ at: new Date(ago(m)).toISOString(), level, message, code });
function reads(events, over = {}) {
    const asked = [], ask = (name, value) => async (...given) => { asked.push([name, ...given]); return value; };
    const burst = createBurst({ now: () => NOW, opened: () => new Date(ago(20)), events: () => events, traced: () => true, login: ask('login'), ping: ask('ping', 12), free: ask('free', 212 * GB), open: ask('open', []), test: () => null, mail: () => ({ ...ofRow({ status: 'warn', summary: WORDS.ready }), at: ago(1) }),
        rows: (sql, params) => ask(sql === SENT_SQL ? 'sent' : sql === FAILED_SQL ? 'failed' : 'tries', [])(params), ...over });
    return { asked, ask: (evidence = {}) => burst.forIncident({ id: 1, detector: 'logs', kind: 'burst', status: 'open', evidence }, []) };
}
test('only errors count, a saved kind of an older version gets its part, and the disk incident is found', async () => {
    const one = await reads([EVENT('error', 'x', 1), EVENT('warn', 'Error details: x', 1, 'EAUTH')]).ask();
    assert.deepEqual([one.lines.total, one.others], [1, []]);
    assert.equal((await reads([]).ask({ value: 4, top: [{ template: 'Error details: x', count: 4 }] })).main, 'email');
    for (const fingerprint of ['disk:full:-', 'disk:filling:-']) assert.match((await reads([EVENT('error', 'x', 1)], { open: async () => [{ id: 7, fingerprint }] }).ask()).ruledOut[0].fact, /An incident about this drive is open/);
});
test('the database is asked about emails only when lines are about the email, and for the time of this incident', async () => {
    const quiet = reads([EVENT('error', 'x', 1)]), mails = reads([EVENT('error', 'Error details: x', 1, 'EAUTH')]), span = (m) => [new Date(ago(m)), new Date(NOW)];
    await quiet.ask(); await mails.ask();
    assert.deepEqual(quiet.asked.map(([name]) => name).sort(), ['free', 'open', 'ping']);
    assert.deepEqual(Object.fromEntries(mails.asked.filter(([, given]) => given)), { sent: [span(1)[0], span(1)[0], ...span(25)], failed: [span(35.5)[0], ...span(25).reverse(), span(35.5)[0]], tries: span(25) });
});
test('an incident that opened again still knows the emails of its first time', async () => {
    const events = [EVENT('error', 'x', 3, 'PROTOCOL_CONNECTION_LOST'), EVENT('error', 'Error details: x', 70, 'EAUTH')], asked = {}, rows = async (sql, params) => ((asked[sql] = params), sql === SENT_SQL ? [{ first: null, last: new Date(ago(60)) }] : sql === FAILED_SQL ? [812, 811].map((id) => ({ id, feedback_id: id, email_state: 'failed', outcome: 'saved', server: 'main', received_at: new Date(ago(70)), committed_at: null })) : []);
    const burst = createBurst({ now: () => NOW, events: () => events, traced: () => true, login: async () => {}, ping: async () => 12, free: async () => GB, open: async () => [], test: () => null, mail: () => ({ ...ofRow({ status: 'warn', summary: WORDS.ready }), at: ago(1) }), rows, saves: async () => SAVED, run: () => null, shut: () => false });
    const said = await burst.forIncident({ id: 1, detector: 'logs', kind: 'burst', status: 'open', evidence: {}, opened_at: new Date(ago(75)) }, [['opened', 75], ['resolved', 50], ['reopened', 9]].map(([type, m], id) => ({ id, type, at: new Date(ago(m)).toISOString() })));
    assert.deepEqual([said.row, said.step.text.slice(0, 17), said.others[0].part], [4, 'Open sign off 812', 'database']);
    assert.deepEqual([asked[SENT_SQL], asked[FAILED_SQL], asked[TRIES_SQL]].map((params) => params.map((t) => (NOW - t) / MIN)), [[9, 70, 80, 0], [90.5, 0, 80, 90.5], [80, 0]], 'that others went out says something only since it opened again');
    // a try of the first time is none of this time, but when its answer was lost the visitor can have the email
    for (const [lost, words, row = 4, out = 50] of [[1, /^Ask the visitor of sign off 812 whether the email arrived/], [0, /^Open sign off 812 and press "Send the email again"\./], [0, /^Open sign off 812 and press "Send the email again"\. That shows/, 7, null]]) {
        const before = createBurst({ now: () => NOW, events: () => [...events, EVENT('error', 'Error details: x', 55, 'EMESSAGE')], traced: () => true, login: async () => {}, ping: async () => 12, free: async () => GB, open: async () => [], test: () => null, mail: () => ({ ...ofRow({ status: 'warn', summary: WORDS.ready }), at: ago(1) }), saves: async () => SAVED, run: () => null, shut: () => false,
            rows: async (sql, params) => (sql === TRIES_SQL ? [{ id: 812, at: new Date(ago(55)), settled: 0, lost }] : sql === SENT_SQL ? [{ first: null, last: out && new Date(ago(out)) }] : (await rows(sql, params)).slice(0, 1)) });
        const now = await before.forIncident({ id: 1, detector: 'logs', kind: 'burst', status: 'open', evidence: {}, opened_at: new Date(ago(75)) }, [['opened', 75], ['resolved', 50], ['reopened', 9]].map(([type, m], id) => ({ id, type, at: new Date(ago(m)).toISOString() })));
        assert.match(now.step.text, words);
        assert.equal(now.row, row);
    }
    const gone = (left) => answer([db(9, 3)], { mail: 'not-set-up', left, lines: { total: 9, from: ago(3), to: ago(3), kinds: [db(9, 3)], email: { at: ago(70), line: 'x', half: 'login', code: null, staffAt: 0 }, failedLoginAt: null } });
    assert.deepEqual([gone(0).step.text, gone(2).step.text.slice(0, 4)], ['Nothing to repair.', 'Open'], 'no mail account and no email that waits');
});
test('each try is judged by its own line, not by a newer one', async () => {
    const lines = [EVENT('error', 'Error details: x', 1, 'EMESSAGE'), EVENT('error', 'Error details: x', 4, 'EAUTH')], rows = async (sql) => (sql === SENT_SQL ? [{ first: new Date(ago(9)), last: new Date(ago(9)) }] : sql === FAILED_SQL ? [] : [{ id: 812, at: new Date(ago(4)), settled: 0 }]);
    assert.equal((await reads(lines, { rows }).ask()).row, 6);
});
test('the email counts as being checked while a login runs and while one is due, and a login that fails stops nothing', async () => {
    const line = [EVENT('error', 'Error details: x', 1, 'EAUTH')], state = (at) => ({ ...ofRow({ status: 'warn', summary: WORDS.ready }), at });
    let kept = ago(9);
    const runs = reads(line, { mail: () => state(kept), login: () => { kept = NOW; return new Promise(() => {}); } }), due = reads(line, { mail: () => state(ago(9)), login: async () => { throw new Error('x'); } });
    assert.deepEqual([(await runs.ask()).checking, (await due.ask()).checking, (await reads(line, { mail: () => state(NOW) }).ask()).checking], [true, true, false]);
});
test('a read that never ends is given up after 3 seconds', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let answer = null;
    reads([EVENT('error', 'x', 1)], { free: () => new Promise(() => {}) }).ask().then((a) => { answer = a; });
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
    await settle(); t.mock.timers.tick(2900); await settle();
    const early = answer; t.mock.timers.tick(200); await settle();
    assert.deepEqual([early, answer.notKnown.at(-1)], [null, { what: 'How much is free on the drive of the kiosk', why: 'no answer came within 3 seconds' }]);
});
// <Jun Kai end>
