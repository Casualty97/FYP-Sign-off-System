// Owner: Role 3, Jun Kai.
// Unit tests for a burst of errors: its facts (backend/features/maintenance/burst.js) with stand ins, each row of the table alone, each state of the mail
// account, and the number of logins. burstRules.test.js has the model of the whole way. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test'), assert = require('node:assert/strict'); process.env.TZ = 'America/New_York'; // the sentences have the time of Singapore, whatever the PC says
const { createBurst, SENT_SQL, FAILED_SQL, TRIES_SQL } = require('../../backend/features/maintenance/burst'), { WORDS, ofRow } = require('../../backend/features/email/state');
const NOW = Date.parse('2026-12-28T06:00:00Z'), BURST = { detector: 'logs', kind: 'burst', status: 'open', evidence: { value: 9, top: [{ template: 'Error details: x', count: 9, part: 'email' }] } }; // 2:00 pm
const slow = [{ id: 5, fingerprint: 'services:slow:database' }], down = [{ id: 6, fingerprint: 'services:down:email' }], fail = () => { throw Object.assign(new Error('a secret'), { code: 'EACCES' }); }, oops = () => { throw new Error('a secret'); }, hang = () => new Promise(() => {});
const LINES = { login: ['Error details: x', 'EAUTH'], email: ['Error details: x', 'EMESSAGE'], bare: ['Thank-you email failed: x'], none: ['x'], drop: ['Error details: x', 'ECONNECTION'], plain: ['❌ Error details: Error: Failed to render'], alert: ['Error sending email: x', 'EENVELOPE'], staff: ['❌ Error sending Lost & Found alert email: x'], room: ['x', 'ENOSPC'], mysql: ['x', 'ER_DISK_FULL'], db: ['x', 'PROTOCOL_CONNECTION_LOST'], column: ['x', 'ER_BAD_FIELD_ERROR'] };
// lines: { kind: [how many, minutes ago] }. Every other time is in minutes ago too, and a function is asked in place of a value. over: readers to replace
function kiosk(lines, { at: now = NOW, mail = 'ready', login = 1, ms = 12, free = 212 * 1024 ** 3, open = [], sent = [], failed = [], tries = [], tested = null } = {}, over = {}) {
    const ago = (m) => new Date(now - m * 60000), asked = [], ask = (name, value) => async (...params) => { asked.push([name, ...params]); return typeof value === 'function' ? value() : value; }, [first, last = first] = sent === fail ? [] : sent;
    const events = Object.entries(lines).flatMap(([kind, [count, m]]) => Array.from({ length: count }, (_, i) => ({ at: new Date(ago(m) - i).toISOString(), level: 'error', message: LINES[kind][0], code: LINES[kind][1] })));
    const burst = createBurst({ readMs: 60, now: () => now, opened: () => ago(20), events: () => events, traced: () => true, login: ask('login', hang), ping: ask('db', ms), free: ask('free', free), open: ask('open', open),
        test: () => tested && { ok: tested[0], at: ago(tested[1]) }, mail: () => (mail === fail ? fail() : { ...ofRow({ status: 'warn', summary: WORDS[mail] }), at: ago(login) }),
        rows: (sql, params) => ask(...(sql === SENT_SQL ? ['sent', sent === fail ? fail : [{ first: first && ago(first), last: last && ago(last) }]] : sql === FAILED_SQL ? ['failed', failed] : ['tries', tries === oops ? oops : tries.map((m) => ({ id: 812, at: ago(m + 0.01), settled: 0 }))]))(params), ...over });
    return { asked, ask: (incident = BURST) => burst.forIncident(incident, []) };
}
const LEFT = (n) => [{ id: 812, n }], OLD = { login: [9, 3] }, BAD = '(the read failed with EACCES)', list = (some) => some.map((one) => `${one.what} (${one.why || one.fact})`).join(', ');
const show = (a) => `${a.row} ${a.step.button ? a.step.button.kind : 'none'}: ${a.found} ${a.step.text} WHY: ${a.reason} OTHERS: ${a.others.map((o) => `${o.count} ${o.part}: ${o.found}`).join(', ')} OUT: ${list(a.ruledOut)} NOT KNOWN: ${list(a.notKnown)}. SHOWN: ${a.shown.map((s) => `${s.what} ${s.proven}`).join(', ')} STEPS ${a.step.steps} AFTER ${a.step.after && a.step.after.text} LINES ${a.lines.kinds.map((k) => `${k.count} ${k.part}`)}`;
for (const [words, lines, given, over] of [ // row, button: what was found, the step and more. | : later in the answer
    ['1 none: | Look whether a drive of the server PC is still full', { room: [3, 4] }], ['1 disk: The drive of the kiosk is full: 212 MB free. Free some space on this drive | STEPS disk', { none: [3, 1] }, { free: 212 * 1024 ** 2 }], ['1 none: | could not be read. Find', { room: [3, 4] }, { free: fail }],
    ['1 none: An error of 1:59 pm says | has 212.0 GB free. Find the drive of the server PC that is full, and | STEPS drive', { room: [3, 1] }], ['2 mail: | Open the Mail Account page. WHY: The mail server refused the login', { login: [9, 1] }, { mail: 'refused', sent: [2], login: 3 }],
    ['1 none: The database said at 1:56 pm that it has no space. | NOT KNOWN: What 9 of the errors mean (a technician has to read them), Which drive is full (the', { mysql: [3, 4], none: [9, 1] }], ['2 mail: ', OLD, { mail: 'gone', sent: [0.5] }], ['2 none: | Wait an hour, and then check', OLD, { mail: 'later' }], ['2 none: | Look whether the server PC has internet, with the steps below.', OLD, { mail: 'unreachable' }], ['2 none: | Compare the date and the time', OLD, { mail: 'certificate' }], ['4 mail: | The newest visitor emails were not sent. Press "Send test"', OLD, { mail: 'not-sent', sent: [2] }],
    ['2 incident: 38 of 41 errors are about the email: Cannot log in to the mail server. Open the incident of the email.', { login: [38, 1], none: [3, 1] }, { mail: 'refused', open: down }], ['2 mail: ', OLD, { mail: 'refused', sent: [2] }],
    ['3 file: Some emails go out, others do not: 4 did not go out. Give the error lines to the technical team.', { email: [9, 4] }, { sent: [15, 3], tries: [4], failed: LEFT(4) }], ['3 file: | AFTER The other 3 may go out now: send them again too. After the technical team has answered, open sign off 812', { email: [9, 4] }, { sent: [15, 3], tries: [4], failed: LEFT(4) }], ['5 none: ', { email: [9, 4] }, { sent: [15, 3], tries: [4], login: 20 }], ['3 file: | AFTER The other 4 may', { login: [9, 9], email: [1, 1] }, { sent: [15, 3], tries: [1, 9], failed: LEFT(5) }],
    ['4 signoff: An email went out again at 1:58 pm. 19 visitor emails did not go out. Open sign off 812 and press "Send the email again". Then do the same for the other 18: this panel names them one by one.', OLD, { sent: [2], failed: LEFT(19) }], ['4 none: A test email went out at 1:58 pm. No failed visitor email of this incident is left. Nothing to repair.', OLD, { tested: [true, 2] }],
    // an email to staff failed by itself: only a test email shows whether they go out
    ['4 mail: An email went out again at 1:59 pm. An email to staff did not go out at 1:57 pm. Press "Send test"', { staff: [1, 3], email: [1, 3] }, { sent: [15, 1] }], ['4 none: | Nothing', { staff: [1, 3], email: [1, 3] }, { sent: [15, 1], tested: [true, 2] }],
    ['4 none: | Nothing', { staff: [1, 3], login: [1, 3] }, { sent: [15, 1] }], ['4 none: | Nothing', { staff: [1, 3], email: [1, 3] }, { sent: [2, 1] }],
    // the newest line that says why decides, for a try the one of the minute before it, and three connections that ended are no login fault
    ['6 file: ', { login: [9, 4], plain: [1, 1] }], ['7 ', { login: [9, 4], plain: [1, 5] }], ['6 file: ', { login: [9, 4], alert: [1, 1] }], ['3 file: | sign off 812 was sent again and failed at 1:58 pm', { login: [9, 4] }, { sent: [15, 3], tries: [1] }], ['7 ', { login: [9, 4] }, { tries: [4, 4, 4] }],
    ['7 ', { drop: [9, 4] }, { tries: [4, 4] }], ['6 file: | the email of sign off 812 | itself fails false', { drop: [9, 4] }, { tries: [4, 4, 4] }],
    ['7 mail: | WHY: All 9 errors are about the email. An email went out at 1:58 pm. The newest error is from a time that is not known', {}, { mail: 'refused', login: 3, sent: [2] }], ['10 file: | LINES 9 database,3 email', { db: [9, 1], email: [3, 8] }], ['10 file: | LINES 9 database,3 email', { db: [9, 1], email: [3, 4] }],
    ['5 none: The email is checked again in about a minute. Wait', { login: [9, 0.5] }, {}, { login: async () => {} }], ['9 none: | Nothing', { db: [9, 3], login: [9, -70] }, {}, { opened: () => new Date(NOW + 3600000) }],
    ['4 none: | Whether others did not go out could not be read.', OLD, { sent: [2], failed: fail }], ['5 none: ', OLD, { login: -30 }], ['6 file: The mail server accepts the login of the kiosk, but an email did not go out. Give the error lines', { email: [9, 1] }], ['6 file: | but 4 visitor emails did not go out.', { email: [9, 1] }, { failed: LEFT(4) }],
    ['5 none: The email is being checked now. Wait a moment. | kiosk is full (212.0 GB free at 2:00 pm), The database is slow now (It answered in 12 ms at 2:00 pm) NOT', { login: [9, 0.5] }], ['6 file: ', { email: [9, 4] }, { mail: 'not-sent' }],
    ['6 file: | but the email of sign off 812 did not go out.', { email: [9, 4] }, { tries: [4] }], ['7 mail: ', OLD, { tested: [true, -5] }], ['7 signoff: | Open sign off 812', { login: [9, 4] }, { tested: [false, 4], failed: LEFT(4) }],
    ['7 mail: The mail server accepts the login of the kiosk. Whether emails go out is not known. Press "Send test" on the Mail Account page. | refuses the login now (The login to the mail server worked at 1:59 pm) NOT KNOWN: What 2 of the errors mean', { login: [9, 3], none: [2, 3] }],
    ['7 mail: | on the drive of the kiosk (no answer came within 0 seconds)', OLD, { free: hang }], ['7 none: | (the recording of sign offs is switched off).', OLD, {}, { traced: () => false }], ['null mail: | could not be read.', OLD, { mail: fail }],
    ['7 mail: | from a time that is not known, and whether a visitor email has gone out since is not known. | When the newest errors came (the log has no', { login: [9, -30] }, { sent: [2] }], ['null health: | could not be read.', { db: [9, 4] }, { ms: fail }],
    ['7 mail: | WHY: All 9 errors are about the email. The login to the mail server worked at 11:59 pm on 28 Dec. The newest error is from 11:58 pm on 28 Dec, and no visitor email has gone out since.', { login: [9, 5] }, { at: Date.parse('2026-12-28T16:03:00Z'), login: 4 }],
    [`7 none: | Look for the newest | since is not known. | drive of the kiosk ${BAD}| incidents are open ${BAD}| an email went out ${BAD}| did not go out ${BAD}| sent again (the read failed).`, OLD, { free: fail, open: fail, sent: fail, failed: fail, tries: oops }],
    ['8 health: | it gave no answer within | If it stays slow, look on the Maintenance page for an incident about the database', { db: [9, 1] }, { ms: hang }], ['8 incident: | Open the incident of the slow database.', { db: [38, 1], none: [3, 1] }, { open: slow }], ['9 none: | Press "Check again".', { db: [9, 2] }, { free: fail }],
    ['8 health: All 9 errors are about the database, and it is slow: it answered in 500 ms at 2:00 pm. Open System Health | NOT KNOWN: Whether the slow database causes the errors (other | SHOWN: The errors come from a slow database false', { db: [9, 1] }, { ms: 500 }], ['11 file: All 9 errors are about a missing table or column in the database. Give the | WHY: An update of the database that was not finished can give | NOT KNOWN: Whether an update is the cause (other | not complete false', { column: [9, 4] }],
    ['9 none: The database answers again, in 499 ms at 2:00 pm. Nothing to repair. | NOT KNOWN: Why the database had these errors (the', { db: [9, 2] }, { ms: 499 }], ['10 file: The database answers, but its errors go on. Give the | so it is not slow.', { db: [10, 1] }], ['1 none: | Look whether | OTHERS: 10 database: The database answers, but', { db: [10, 1], room: [9, 4] }],
    ['12 file: The kiosk does not know what 40 of 41 errors are about. Give the', { none: [40, 1], login: [1, 3] }], [`12 file: The newest error is about the email. ${WORDS['not-set-up']}.`, { login: [1, 3] }, { mail: 'not-set-up' }],
    ['12 file: The kiosk does not know what 1 of 9 errors is about.', { none: [1, 3], db: [8, 3] }], ['12 file: | OTHERS:  OUT', { none: [9, 1], email: [9, 30], room: [9, -30] }], ['12 file: | OTHERS: 0 email: Earlier errors are about the email: Cannot', { none: [9, 1], email: [9, 22] }, { mail: 'refused' }]
]) test(`row ${words}`, async () => { const said = show(await kiosk(lines, given, over).ask()); assert.ok(!/secret/.test(said) && words.split('| ').every((part, i) => (i ? said.includes(part) : said.startsWith(part))), said); });
test('for every state of the mail account the answer says what the Mail Account page says, and never the opposite', async () => {
    for (const mail of Object.keys(WORDS)) for (const half of ['login', 'email']) for (const m of [0.5, 3]) for (const given of [{}, { failed: LEFT(4) }, { failed: LEFT(4), sent: [15], tries: [3] }]) {
        const { row, found, step } = await kiosk({ [half]: [9, m] }, { mail, ...given }).ask(), page = Object.values(WORDS).filter((words) => found.includes(words));
        const own = mail === 'not-set-up' ? 12 : mail !== 'not-sent' && ofRow({ status: 'warn', summary: WORDS[mail] }).fault ? 2 : null; // these rows have the words of the page, and playbooks.js takes the steps from them
        assert.ok(!step.done && (own ? row === own && page.includes(WORDS[mail]) && ofRow({ status: 'down', summary: found }).code === mail : !page.length && !/annot|refused/.test(found) && (mail !== 'not-sent' || row === 5 || /not (go out|sent)/.test(found))), `${mail}, ${half}: row ${row}, ${found}`);
    }
});
test('ten panels make one read and one login, and an hour of refused emails with an open panel about 12 logins', async () => {
    let read = 0; // the lines are worked out once for all of them
    const k = kiosk({ login: [9, 0.5] }, {}, { events: () => { read++; return [{ at: new Date(NOW - 30000).toISOString(), level: 'error', message: LINES.login[0], code: 'EAUTH' }]; } }), all = await Promise.all(Array.from({ length: 10 }, () => k.ask()));
    assert.deepEqual([read, all.every((a) => a.row === 5 && a.checking), k.asked.map(([name]) => name).sort()], [1, true, ['db', 'failed', 'free', 'login', 'open', 'sent', 'tries']]);
    const twice = kiosk(OLD); await twice.ask({ ...BURST, opened_at: new Date(NOW - 80 * 60000) }); // the errors that opened the incident are older than it, and one that opened again has emails of its first time too
    for (const [one, m] of [[k, 25], [twice, 85]]) assert.deepEqual(one.asked.find(([name]) => name === 'failed')[1], [new Date(NOW - m * 60000), new Date(NOW)]);
    for (const given of [[{ none: [9, 1] }, { login: 9 }], [{ login: [9, 1] }, { mail: 'not-set-up', login: 9 }], [{ bare: [9, 0.5] }]]) { const one = kiosk(...given); await one.ask(); assert.ok(one.asked.every(([name]) => name !== 'login')); }
    for (const [kind, code] of [['email', 'ready'], ['login', 'refused']]) {
        let t = NOW, kept = 0, logins = 0; const rows = new Set(), line = (one, i) => ({ at: new Date(t - i).toISOString(), level: 'error', message: LINES[one][0], code: LINES[one][1] }), mail = () => ({ ...ofRow({ status: 'warn', summary: WORDS[code] }), at: kept });
        const hour = kiosk({}, {}, { now: () => ++t, events: () => ['bare', kind].map(line), mail, login: async () => { kept = ++t; logins++; } });
        for (; t < NOW + 3600000; t += 5000) rows.add((await hour.ask()).row);
        assert.ok(logins >= 11 && logins <= 13 && !rows.has(5), `${logins} logins, rows ${[...rows]}`); // a login that ends during the reads counts at once
    }
});
test('the error lines are the ones of this moment, not of the last check a minute ago', async () => {
    const asked = [], none = async () => [], burst = createBurst({ now: () => NOW, opened: () => new Date(NOW - 20 * 60000), rows: none, ping: async () => 12, free: async () => 1e12, open: none, test: () => null, mail: () => ({ code: 'ready', at: NOW }), traced: () => true });
    require('../../backend/features/aiops/engine').logs = (...given) => { asked.push(given); return []; };
    assert.deepEqual([(await burst.forIncident(BURST, [])).row, asked], [7, [[1, true]]]);
});
test('GET /incidents/:id sends the answer as burst, and the steps of the help come from it', async () => {
    const { store } = require('../../backend/features/aiops/engine'), incident = { ...BURST, id: 5, fingerprint: 'logs:burst:-', opened_at: new Date(NOW) }, burst = { row: 7, step: { text: 'Look here.' } };
    Object.assign(store, { get: async () => incident, events: async () => [] }); require('../../backend/features/maintenance/burst').forIncident = async (one) => (one === incident ? burst : null);
    const { route } = require('../../backend/features/aiops/routes').stack.find((layer) => layer.route?.path === '/incidents/:id' && layer.route.methods.get), ask = () => new Promise((json) => { route.stack.at(-1).handle({ params: { id: '5' } }, { json, status: () => ({ json }) }); }), sent = await ask();
    assert.deepEqual([sent.burst, sent.help?.steps], [burst, [{ text: 'Look here.' }]], JSON.stringify(sent).slice(0, 300));
    incident.fingerprint = 'test:logs:burst'; assert.deepEqual((await ask()).burst, null, 'a test incident has no real answer');
});
test('the questions to the database keep every condition', () => { // each one was tried on MySQL 8 by hand. Here is no database
    for (const part of ['MIN(email_sent_at) AS first', 'MAX(email_sent_at) AS last', 'email_sent = 1 AND email_sent_at BETWEEN ? AND ?']) assert.ok(SENT_SQL.includes(part), part);
    for (const part of ['ON f.id = t.feedback_id', 'ON u.id = f.user_id', 't.received_at BETWEEN ? AND ?', "t.email_state = 'failed'", 't.email_ms > 0', 'f.email_sent = 0', 'f.is_active = 1', "u.email_encrypted != ''", 'ORDER BY t.received_at DESC, t.id DESC LIMIT 1']) assert.ok(FAILED_SQL.includes(part), part);
    for (const part of ['ON f.id = a.target_id', 'f.email_sent = 1 OR f.is_active = 0 AS settled', "a.action = 'RESEND_VISITOR_EMAIL_FAILED'", 'a.created_at BETWEEN ? AND ?', 'ORDER BY a.created_at DESC']) assert.ok(TRIES_SQL.includes(part), part);
});
test('a closed incident has its saved kinds and no step, and another kind of incident no answer', async () => {
    const k = kiosk({ none: [9, 1] }), { main, step, lines } = await k.ask({ ...BURST, status: 'resolved' }), others = [await k.ask({ ...BURST, kind: 'new' }), await k.ask({ ...BURST, detector: 'disk' }), await kiosk({}, {}, { opened: fail }).ask()];
    assert.deepEqual([main, step, lines.kinds.length, k.asked, others], ['email', null, 1, [], [null, null, null]]);
});
// <Jun Kai end>
