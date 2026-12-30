// Owner: Role 3, Jun Kai.
// Unit tests for the fault panel of a burst of errors (frontend/admin/js/maintenanceBurst.js): the words of every row of the table as the
// real rules and the real page write them, a fact that is missing, who sees which button, and when the panel asks again. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { answerFor } = require('../../backend/features/maintenance/burstRules'), { helpFor } = require('../../backend/features/aiops/playbooks');
const { ofRow, WORDS } = require('../../backend/features/email/state'), { incidentPage } = require('./helpers/incidentPage');
const read = (name) => fs.readFileSync(path.join(__dirname, `../../frontend/admin/js/${name}.js`), 'utf8'), [ASK, CHECK_NOW] = ['function mtAsk', 'async function mtCheckNow'].map((name) => new RegExp(`${name}[^]*?\\n}`).exec(read('maintenance'))[0]);
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const NOW = Date.parse('2026-12-28T06:00:00Z'), MIN = 60000, iso = (t) => new Date(t).toISOString(); // 2:00 pm in Singapore
const ROW = { id: 12, detector: 'logs', kind: 'burst', status: 'open', severity: 'critical', title: '41 server errors in 5 minutes', opened_at: iso(NOW - 20 * MIN), last_seen_at: iso(NOW), evidence: {}, occurrences: 1, look: '' };
const kind = (part, count, m, more) => ({ line: `A line about ${part || 'nothing known'}`, count, part, at: NOW - m * MIN, code: null, ...more });
const words = (html) => html.replace(/<small/g, ' <small').replace(/<\/(?:p|li|summary|small|button|a|h\d)>/g, ' | ').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/ +/g, ' ').replace(/(?: \|)+/g, ' |').trim();

// the answer of the rules for these kinds of lines. mail: the state of the mail account, read 1 minute ago. A sign off was saved 2 minutes ago
const SAVED = { state: 'saved', n: 0, warns: false, savedAt: NOW - 2 * MIN, failedAt: null, trial: {} };
function answer(kinds, { mail = 'ready', half = 'login', login = 1, ...facts } = {}) {
    const total = kinds.reduce((n, k) => n + k.count, 0), about = kinds.find((k) => k.part === 'email');
    return JSON.parse(JSON.stringify(answerFor({ now: NOW, closed: false, checking: false, sent: { first: null, again: null, last: null }, address: [], run: { at: null, faults: [] }, failed: { count: 0, sure: 0, newest: null }, tries: [], tests: [], saves: SAVED, test: null, db: { ms: 12, at: NOW }, free: 212 * 1024 ** 3, open: { mail: null, database: null, disk: null },
        email: { ...ofRow({ status: 'warn', summary: WORDS[mail] }), at: NOW - login * MIN, seenAt: NOW - login * MIN }, lines: { total, from: NOW - 5 * MIN, to: NOW, kinds, email: about ? { at: about.at, line: about.line, half, code: about.code } : null, failedLoginAt: null }, ...facts })));
}
// The page of the Maintenance with this answer in the open fault panel. asked: what it asks the server for, opens or plans (ms)
function pageOf({ role = 'system_admin', ai = false } = {}) {
    const page = incidentPage(NOW), asked = [], at = { now: 100000 };
    page.set({ asked, performance: { now: () => at.now }, setTimeout: (run, ms) => asked.push(ms), showPage: (name) => { asked.push(name); }, loadIncidentDetail: (id) => { asked.push(`incident ${id}`); }, loadIncidents: () => { asked.push('list'); },
        mtCheckNow: async () => { asked.push('path'); }, mtPaint() {}, incidentsFetch: (url) => { asked.push(url); return url.includes('/status') ? Promise.resolve({}) : new Promise(() => {}); }, sessionStorage: { getItem: () => role }, location: { hash: '' } });
    page.run(ASK + read('maintenanceBurst') + `;incidentsAdvisorOn = ${ai};`);
    const cards = new Map(), card = (burst, row) => cards.get(burst) || cards.set(burst, { incident: row, events: [], burst, help: helpFor(row, null, { burst }), started: row.opened_at }).get(burst); // the same answer is the same object, as on the page
    const draw = (burst, row = ROW) => { page.show(row, card(burst, row)); return words(page.parts['mt-f-body'].innerHTML); };
    const press = async (act, inc) => { asked.length = 0; page.set({ el: { dataset: { act, inc } } }); const taken = page.run("mi.faultId = '12'; maintenanceBurst.press('12', el)"); await new Promise(setImmediate); return [taken, ...asked]; };
    return { page, asked, at, draw, press, html: () => page.parts['mt-f-body'].innerHTML };
}
const mail = (count, m, more) => kind('email', count, m, more), db = (count, m) => kind('database', count, m), OTHER = kind(null, 3, 1), FAILED = { failed: { count: 4, sure: 4, newest: 812, fails: [812, 811, 810, 700] } }, GB = 1024 ** 3;
const TEAM = 'Give the error lines to the technical team.', FILE = 'data-act="file">Open the incident file', SEND = 'Open sign off 812 and press "Send the email again".', SIGN_OFF = 'data-act="burst-signoff" data-inc="812">Open sign off 812', NOTHING = 'Nothing to repair.';
const out = (first, last = first) => ({ sent: { first: NOW - first * MIN, again: NOW - last * MIN, last: NOW - last * MIN } }), WORKED = 'You see that it worked when', UNSAVED_FACTS = { ...SAVED, savedAt: NOW - 4 * MIN }, ON = { ...SAVED, goes: 'test' }, UNSAVED = answer([db(38, 3)], { saves: UNSAVED_FACTS });

// row: the step, the main button, what was found, and how staff see that it worked
for (const [row, burst, step, button, found, worked] of [
    [1, answer([mail(38, 1)], { free: GB / 5 }), 'Free some space on this drive with the steps below.', 'data-act="hardware">Open Hardware', 'The drive of the kiosk is full: 204 MB free.', `${WORKED} the card "Disk space"`],
    [1, answer([kind('room', 3, 4)]), 'Look whether a drive of the server PC is still full, with the steps below.', null, 'An error of 1:56 pm says that a drive has no space. The drive of the kiosk has 212.0 GB free.', 'The kiosk cannot check by itself'],
    [2, answer([mail(38, 1), OTHER], { mail: 'refused', open: { mail: 7 } }), 'Open the incident of the email.', 'data-act="open-inc" data-inc="7">Open that incident', '38 of 41 errors are about the email: Cannot log in to the mail server.', `${WORKED} a visitor email goes out.`],
    [2, answer([mail(38, 1)], { mail: 'unreachable' }), 'Look whether the server PC has internet. | The steps are below.', null, 'All 38 errors are about the email: Cannot reach the mail server.', WORKED],
    [3, answer([mail(9, 4)], { half: 'email', ...FAILED, ...out(15, 3), tries: [{ id: 812, at: NOW - 4 * MIN, half: 'email' }] }), TEAM, FILE, 'Some emails go out, others do not: 4 did not go out.', WORKED],
    [4, answer([mail(9, 4)], { ...FAILED, ...out(2) }), SEND, SIGN_OFF, 'An email went out again at 1:58 pm. 4 visitor emails did not go out.', `${WORKED} no failed visitor email is left.`],
    [5, answer([mail(9, 4)], { login: 20, checking: true }), 'Wait a moment.', null, 'The email is checked again in about a minute.', 'The answer comes here by itself.'],
    [5, answer([mail(9, 4)], { login: 20, checking: true, running: true }), 'Wait a moment.', null, 'The email is being checked now.', 'The answer comes here by itself in less than a minute.'],
    [6, answer([mail(9, 1, { code: 'EMESSAGE 552' })], { half: 'email', ...FAILED }), TEAM, FILE, 'The mail server accepts the login of the kiosk, but 4 visitor emails did not go out.', WORKED],
    [4, answer([mail(9, 1)], { half: 'email', ...out(0.5), address: [{ id: 812, at: NOW - MIN, saved: NOW - 2 * MIN, own: false, sure: true }] }), 'Look on the Feedback page whether the email address of the sign off of ', SIGN_OFF, '1 visitor email did not go out: its address was not accepted.', 'This incident closes by itself'],
    [7, answer([mail(9, 4)], FAILED), SEND, SIGN_OFF, 'The mail server accepts the login of the kiosk. Whether emails go out is not known.', WORKED],
    [8, answer([db(38, 1), OTHER], { open: { database: 5 } }), 'Open the incident of the slow database.', 'data-act="open-inc" data-inc="5">Open that incident', '38 of 41 errors are about the database, and an open incident says that it is slow.', WORKED],
    [8, answer([db(38, 1)], { db: { ms: 900, at: NOW } }), 'Open System Health and look at the card "MySQL database".', 'data-act="burst-health">Open System Health', 'it answered in 900 ms at 2:00 pm.', 'It is over when the database answers in less than 500 ms again.'],
    [9, answer([db(38, 3)]), NOTHING, null, 'The database answers again, and a sign off was saved at 1:58 pm.', 'The newest is from 1:57 pm, and no new one came. The database answered in 12 ms at 2:00 pm. | This incident closes by itself when no new errors come.'],
    [9, UNSAVED, 'Press "Check again".', 'data-act="again">Check again', 'The database answers, but no sign off was saved since its newest error.', 'You see that it worked when a sign off is saved.'],
    [10, answer([db(38, 1)], { saves: ON }), TEAM, FILE, 'The database answers, but its errors go on.', 'The kiosk cannot check by itself whether it is repaired.'],
    [11, answer([kind('update', 38, 1)]), TEAM, FILE, 'All 38 errors are about a missing table or column in the database.', 'The kiosk cannot check by itself'],
    [12, answer([OTHER]), TEAM, FILE, 'The kiosk does not know what these 3 errors are about.', 'The kiosk cannot check by itself whether it is repaired. This incident closes when no new errors come, but that does not prove a repair.']
]) test(`row ${row}: ${found}`, () => {
    const { draw, html } = pageOf(), text = draw(burst), todo = html().split('<div class="mt-known">')[0], main = todo.match(/<button[^>]* is-main"[^>]*>[^<]*/g) || [];
    assert.equal(burst.row, row);
    assert.ok(text.includes(`Your next step | ${step}`) && text.includes('Why: ') && text.includes(`What was found | ${found}`.slice(0, 17)) && text.includes(found) && text.includes(worked), text);
    assert.deepEqual([main.length, !button || main[0].endsWith(button)], [button ? 1 : 0, true], String(main));
    assert.equal(html().split('data-act="again"').length, 2, 'the button "Check again" stands there once, in every row');
    assert.ok(/The error lines/.test(text) && text.includes('Something that is not in this list stays possible.') && !/undefined|null|NaN|%|likely/.test(text), text);
    assert.equal(/<div class="mt-flag is-past">/.test(html()), step === NOTHING, 'no red mark beside good news');
    assert.equal(text.includes('Checked at'), row !== 5, 'a check that still runs has no time');
    assert.equal(/Notepad/.test(text), row === 12); // the log files are only for the technical team
});
test('what follows a step, the newest line and the lists of steps stand in the panel too', () => {
    const { draw, html } = pageOf(), has = (burst, ...parts) => { const text = draw(burst); for (const part of parts) assert.ok(text.includes(part), `${part}: ${text}`); };
    has(answer([mail(9, 4)], { ...FAILED, ...out(2) }), 'press "Send the email again". | Then do the same for the other 3: this panel names them one by one. | Why: ', 'The error linesall the same |', 'Ruled out The drive of the kiosk is full 212.0 GB free');
    has(answer([OTHER, db(9, 3)]), 'The newest line: A line about nothing known |', 'The error lines2 different texts |', 'a sign off was saved at 1:58 pm. Nothing to repair. |');
    has(answer([mail(38, 1), OTHER, db(2, 1)], { mail: 'refused', saves: ON }), 'Not known: what 3 of the errors mean. A technician has to read them. After your next step: give the error lines to the technical team. They are in the incident file, which you can print.', 'its errors go on. After your next step: give the error lines');
    const both = pageOf(); assert.match(both.draw(answer([db(38, 1), OTHER], { saves: ON })), /Not known: what 3 of the errors mean\. A technician has to read them\. Your next step is the right one for this too\. \| Not known/); assert.deepEqual(['technical team', 'data-act="file"'].map((part) => both.html().split('<details')[0].split(part).length), [2, 2], 'the same step is not said twice');
    has(answer([kind(null, 1, 1)]), 'The error lines1 error |');
    const once = pageOf(); assert.ok(!once.draw(answer([mail(38, 1), OTHER], { mail: 'refused' })).includes('The kiosk does not know'), 'the lines of no part are named once');
    assert.match(once.html(), /which you can print\.<\/small><button[^>]*data-act="file"/);
    has(answer([kind('room', 3, 1)]), 'look for a drive that is nearly full');
    has(answer([mail(38, 1)], { mail: 'refused' }), 'Only that person should make a new password.');
    has(answer([mail(9, 1, { code: 'EMESSAGE 552' })], { half: 'email', ...FAILED }), 'After the technical team has answered, open sign off 812 and press "Send the email again". | Open sign off 812 |');
    has(answer([mail(9, 1, { code: 'EMESSAGE 552' })], { half: 'email' }), 'After the technical team has answered, a System Admin presses "Send test" on the Mail Account page. | You see');
    assert.doesNotMatch(html(), /burst-signoff/);
});
test('a step for a System Admin says so to everybody else, and they get no button that they cannot use', () => {
    const [send, mailSteps] = [answer([mail(9, 4)]), answer([mail(38, 1), OTHER], { mail: 'refused' })];
    for (const [role, text] of [['system_admin', 'Your next step | Press "Send test" on the Mail Account page.'], ['admin', 'Your next step | Ask a System Admin to press "Send test" on the Mail Account page.']]) {
        const { draw, html } = pageOf({ role });
        assert.equal(draw(answer([OTHER, mail(1, 4)])).includes('After your next step: ask a System Admin to press "Send test"'), role === 'admin', 'the same for the other parts');
        assert.deepEqual([draw(send).includes(text), html().includes('burst-mail'), draw(mailSteps).includes(role === 'admin' ? 'Ask a System Admin to open the Mail Account page.' : 'Open the Mail Account page.'), html().includes('burst-mail')], [true, role !== 'admin', true, role !== 'admin'], role);
        for (const mail of ['refused', 'gone', 'other']) assert.deepEqual([draw(answer([kind('email', 38, 1)], { mail })).split(/Open (?:<b>)?Mail Account/).length - 1, /On that page, (?:press|enter)/.test(draw(answer([kind('email', 38, 1)], { mail })))], [1, role !== 'admin'], `${mail}: said once, by the button or by the step`);
        assert.equal(draw(send).split(/What was found/)[1].split(/What is ruled out/)[0].match(/whether emails go out/gi).length, 1);
    }
});
test('a fact that could not be read is named with its reason, and what only fits is not called proven', () => {
    const { draw, html } = pageOf(), text = draw(answer([db(38, 3)], { free: { why: 'the read failed with EACCES' }, db: { ms: 900, at: NOW } }));
    assert.match(text, /Not known: how much is free on the drive of the kiosk\. ?The read failed with EACCES\./);
    assert.match(text, /Points to it The errors come from a slow database ?The kiosk asked a question: it answered in 900 ms at 2:00 pm\. This is not proven/);
    assert.match(html(), /<li data-v="unknown">.*Not known: how much/);
    assert.doesNotMatch(text, /Ruled out The drive|Shown The errors come/);
    assert.match(draw(answer([db(38, 3)], { free: { why: 'the read failed' } })), /Your next step \| Press "Check again"\./);
});
test('the rules have answered already, so only the local AI adds a box, and it changes no step', () => {
    const burst = answer([OTHER]), off = pageOf().draw(burst), on = pageOf({ ai: true }).draw(burst);
    const rules = (more) => ({ ...ROW, ...more, advice: { source: 'rules', summary: 'x', causes: [{ cause: 'The database was away' }], ...more } }), asks = (row) => /AI adviser(?!.*The database was away).*?(There is no answer).*Ask the AI adviser/.exec(pageOf({ ai: true }).draw(burst, row))?.[1];
    assert.deepEqual([asks(rules()), asks(rules({ fallbackReason: 'x' }))], ['There is no answer', 'There is no answer'], 'the general causes of the rules stay hidden with the AI on too');
    assert.doesNotMatch(pageOf({ ai: true }).draw(answer([OTHER], { closed: true }), rules({ status: 'resolved', resolved_at: iso(NOW - MIN) })), /adviser|away/);
    assert.match(pageOf().draw(burst, { ...ROW, advice: { source: 'llm', summary: 'words', causes: [] } }), /AI/, 'an advice that was saved stays');
    assert.deepEqual([/Get advice from the rules|Advice from rules/.test(off), /AI adviser/.test(on), on.startsWith(off.split(' | For the')[0])], [false, true, true]);
});
test('a closed incident shows its error lines and no next step, and an older server gets the steps it sends', () => {
    const closed = { ...ROW, status: 'resolved', resolved_at: iso(NOW - MIN), resolved_by: 'auto' }, text = pageOf().draw(answer([mail(38, 1)], { closed: true }), closed);
    assert.match(text, /How it ended.*The error lines \| 1:59 pm ?A line about email ?38 times/);
    assert.doesNotMatch(text, /Your next step|Check again|Ruled out/);
    const { page, draw, asked } = pageOf(); // it does not ask again, and while it is read it promises no step
    draw(answer([mail(38, 1)], { closed: true }), closed);
    assert.deepEqual([asked.filter(Number), page.run("incidentsDetail.clear(); mi.seen.clear(); maintenanceBurst.parts('12', null)")], [[], null]);
    assert.match(pageOf().draw(undefined), /Your next step.*Notepad.*Flagged/);
});

test('the errors can stop while a step is left, and then nobody reads "Nothing to do"', () => {
    const gone = { ...ROW, look: 'gone' }, { page, draw } = pageOf(), short = (burst) => { draw(burst, gone); page.set({ row: gone }); return words(page.run("miFileShort('12', row, {}, ['', '', ''])")); };
    const waits = answer([mail(9, 4)], { ...FAILED, ...out(2) }), nothing = answer([db(38, 3)]);
    assert.match(draw(waits, gone), /When it stays that way, the incident closes|The incident closes by itself.*Your next step \| Open sign off 812/);
    assert.match(short(waits), /What to do ?Show the next step/);
    assert.match(draw(nothing, gone), /^[^|]*\| Nothing to do for this fault/);
    assert.match(short(nothing), /What to do ?Nothing now\./);
    // "Nothing to do" is asked for again every minute too, because the next check can find a fault that had left no line yet
    const other = pageOf(), { asked, at } = other, ticks = () => asked.filter(Number).at(-1);
    other.draw(nothing, gone); assert.equal(ticks(), 60000);
    at.now += 30000; other.draw(nothing, gone); assert.equal(ticks(), 30000, 'a repaint does not start the minute again');
    assert.match(other.draw(answer([db(38, 3)], { run: { at: NOW, faults: [{ id: 'email', name: 'Email' }] } }), gone), /Your next step \| Begin with the fault at the top/);
    asked.length = 0; other.draw(answer([db(38, 3)], { closed: true }), { ...gone, status: 'resolved', resolved_at: ROW.last_seen_at }); assert.equal(ticks(), undefined, 'a closed one is not');
    // before the answer is there, and when it could not be read
    page.run("incidentsDetail.clear(); mi.seen.clear(); mi.faultId = '12'"); page.set({ row: gone });
    assert.deepEqual([page.run('miIsOver(row)'), words(page.run("maintenanceBurst.parts('12', null).next"))], [false, 'Your next step | Reading the incident. |']);
    assert.equal(page.run('miAdviserHtml(row)'), '', 'the box of the rules does not come and go');
    page.run("incidentsDetail.set('12', { error: 'x' })");
    assert.match(page.run("maintenanceBurst.parts('12', null).next"), /could not be read\. Reload the page/);
    page.run("mi.faultId = '13'");
    assert.equal(page.run('miIsOver(row)'), true, 'only the panel that is open');
    for (const more of [{ test: true }, { detector: 'cpu' }, { kind: 'new' }]) { page.set({ row: { ...gone, ...more } }); assert.equal(page.run("mi.faultId = '12'; maintenanceBurst.left(row, null)"), false); }
});

test('a line stays text, also with HTML in it', () => {
    const { page, draw, html } = pageOf();
    draw(answer([kind(null, 3, 1, { line: '<img src=x onerror=alert(1)>' })]));
    assert.ok(!html().includes('<img') && html().includes('&lt;img src=x onerror=alert(1)&gt;'));
    // the incident file has the same lines, each with its part, and no list when there are none
    const file = (burst) => { page.set({ data: { burst } }); return page.run('maintenanceBurst.file(data)'); };
    assert.equal(words(file(answer([kind(null, 3, 1, { line: '<b>x</b>' }), mail(9, 1, { code: 'EAUTH 535' })]))), 'The error lines | 1:59 pm&lt;b&gt;x&lt;/b&gt; 3 times, of no part that the kiosk knows | 1:59 pmA line about email 9 times, about the email, code EAUTH 535 |');
    assert.match(words(file(answer(Array.from({ length: 32 }, () => OTHER)))), /\| And 2 more different texts\. \|$/); assert.match(draw(answer(Array.from({ length: 31 }, () => OTHER))), /The error lines31 different texts \|.*And 1 more different text\. \|/);
    assert.deepEqual([file(undefined), file(answer([], { free: 1 }))], ['', '']);
    page.set({ row: ROW, data: { burst: answer([mail(9, 1)]) } });
    assert.match(words(page.run('miFileChanges({}, row, data)')), /The error lines \| 1:59 pmA line about email 9 times, about the email/);
    const guess = (source, burst) => { page.set({ row: { ...ROW, advice: { source, summary: 'x', causes: [{ cause: 'The database was away' }] } }, data: { burst } }); return /The database was away|No likely cause/.test(page.run('miFileChanges({}, row, data)')); };
    assert.deepEqual([guess('rules', answer([OTHER])), guess('llm', answer([OTHER])), guess('rules')], [false, true, true], 'the general causes of the rules could say something else than the answer');
});

test('while the email is checked again the panel keeps its row and asks every 3 seconds, for 20 at most', () => {
    const { draw, asked, at } = pageOf(), before = answer([mail(9, 4)], FAILED), during = answer([mail(9, 4)], { ...FAILED, login: 20, checking: true }), seen = [], AGAIN = 'The email is being checked again.';
    const see = (burst, seconds) => { at.now += seconds * 1000; asked.length = 0; const text = draw(burst); seen.push([/Your next step \| ([^|]*?)[ .]/.exec(text)[1], text.includes(AGAIN), asked.filter(Number).at(-1)]); };
    see(before, 0); see({ ...during }, 30); see({ ...during }, 3); see({ ...during }, 17); see(before, 3); see(before, 40);
    assert.deepEqual(seen, [['Open', false, 60000], ['Open', true, 3000], ['Open', true, 3000], ['Wait', false, 60000], ['Open', false, 60000], ['Open', false, 20000]]);
    const opened = pageOf();
    assert.match(opened.draw(during), /Your next step \| Wait a moment/, 'a panel that was just opened has no row to keep');
    at.now += 3000;
    assert.doesNotMatch(opened.draw({ ...during }), /checked again\. \|/, 'and shows its own words while it waits');
    const refused = answer([mail(9, 4)], { mail: 'refused' }), all = pageOf(), first = all.draw(refused); // the list of steps stays too
    assert.equal(all.draw({ ...during }).replace(`${AGAIN} | `, ''), first);
    assert.match(all.draw(answer([db(38, 1), mail(9, 4)], { login: 20, checking: true, saves: ON })), /Your next step \| Give the error lines.*being checked again/, 'a new row is shown at once');
    draw(answer([mail(38, 1)], { closed: true })); assert.match(draw({ ...during }), /Your next step \| Wait a moment\. \| Why: /, 'nor has an incident that was closed and opened again');
    draw(answer([mail(9, 4)], out(2))); at.now += 3000; assert.match(draw({ ...during }), /Your next step \| Wait a moment\. \| Why: (?!.*Nothing to repair)/, 'one more email failed: "Nothing to repair" is no step to keep');
    draw(before); at.now += 50000;
    assert.match(draw({ ...during }), /Your next step \| Wait a moment/, 'nor has one that was closed for a while');
});

test('an answer that cannot be read again says so, gives no old step, and is asked for every 10 seconds', async () => {
    const { page, draw, asked, at, html, press } = pageOf(), burst = answer([db(38, 3), mail(1, 4)], out(2)), waits = answer([mail(9, 4)], FAILED), real = incidentPage(NOW), ends = [], late = (ms, times) => page.run(`incidentsDetail.set('12', { ...incidentsDetail.get('12'), late: ${times}, lateAt: ${ms} }); miFaultView(document.getElementById('mt-fault'))`);
    draw(waits); const good = html(); late(at.now, 1); assert.deepEqual([html() === good, asked.at(-1)], [true, 10000], 'one failed read changes nothing for the reader');
    draw({ ...waits }); await press('again'); late(at.now, 1); assert.match(words(html()), /Your next step \| Wait a moment\. \| If/, 'somebody who pressed the button hears it at once');
    draw({ ...waits }); late(at.now, 1); assert.match(words(html()), /Your next step \| Open/); late(at.now, 2); assert.match(words(html()), /Your next step \| Wait a moment\. \| If/); assert.match(draw(burst), /Your next step \| Nothing to repair/);
    asked.length = 0; at.now += 7000; late(at.now - 3000, 1); // but "Nothing to repair" goes at once
    assert.match(words(html()), /Your next step \| Wait a moment\. \| If the top.*Why: This incident could not be read again since [^|]*pm, so its step.*What was found \| The database answers again/);
    assert.deepEqual([/Nothing to repair/.test(html()), /mt-flag is-past/.test(html()), asked.filter(Number).at(-1)], [false, true, 7000]);
    assert.match(draw({ ...burst }), /Your next step \| Nothing to repair/, 'a new answer ends it');
    draw(answer([mail(38, 1), OTHER], { mail: 'refused' })); late(at.now, 2); assert.ok(/mt-flag is-past/.test(html()) && !/After your next step|burst-mail|data-act="file"/.test(html()), 'an old answer has no red mark and no step at all');
    // the page itself: a request that hangs is given up, and the story that was read before stays
    real.set({ performance: { now: () => 5 }, AbortSignal: Object.assign(function () {}, { timeout: (ms) => ms }), incidentsFetch: (url, { signal }) => new Promise((done, stop) => { ends.push([() => stop(new Error('No answer in time')), signal]); }) });
    real.run("incidentsDetail.set('12', { data: 1 })"); const [again, first] = [real.run("loadIncidentDetail('12')"), real.run("loadIncidentDetail('13')")];
    assert.deepEqual(ends.map(([, ms]) => ms), [30000, 30000]); ends.forEach(([run]) => run()); await Promise.all([again, first]);
    assert.equal(real.run("JSON.stringify([incidentsDetail.get('12'), incidentsDetail.get('13'), incidentsDetailLoading.size])"), '[{"data":1,"late":1,"lateAt":5},{"error":"No answer in time"},0]'); real.run("loadIncidentDetail('12')"); ends.at(-1)[0](); await new Promise(setImmediate); assert.equal(real.run("incidentsDetail.get('12').late"), 2);
});

test('"Check again" runs the check of the visitor path, asks the mail server when the email has errors, and reads the incident again', async () => {
    const { draw, press, page, asked, at, html } = pageOf();
    draw(answer([mail(9, 4), OTHER], FAILED));
    assert.deepEqual(await press('again'), [true, 30000, '/api/admin/email/status?refresh=1', 'path', 'list', 'incident 12'], 'the mail server has 30 seconds to answer, and the check of the visitor path takes in its answer');
    draw(answer([OTHER, db(9, 1)]));
    assert.deepEqual([await press('again'), await press('burst-health'), await press('burst-mail'), await press('file')], [[true, 'path', 'list', 'incident 12'], [true, 'health'], [true, 'email-management'], [false]]);
    assert.deepEqual([await press('burst-signoff', '812'), page.run('location.hash')], [[true], '#signoff=812']);
    // the page calls it for every press, and when it is time it asks only for a panel that is open
    page.run("mi.faultId = '12'; el.dataset.act = 'burst-health'; miAct({ target: { closest: () => el } })"); assert.ok(asked.includes('health'));
    const timer = []; page.set({ setTimeout: (run, ms) => ms === 60000 && timer.push(run), mtOpen: true }); page.run("document.getElementById = ((was) => (id) => (id === 'maintenance-page' ? { classList: { contains: () => mtOpen } } : was(id)))(document.getElementById)"); draw(answer([OTHER], { free: 5e12 })); page.run("mi.faultId = '12'"); asked.length = 0;
    timer.at(-1)(); page.set({ mtOpen: false }); timer.at(-1)(); page.set({ mtOpen: true }); page.run("mi.faultId = '13'"); timer.at(-1)();
    assert.deepEqual(asked, ['incident 12']); page.set({ mtOpen: false });
    draw(answer([OTHER, mail(1, 4)])); assert.ok((await press('again')).includes('/api/admin/email/status?refresh=1'), 'also when the email is not the biggest part');
    draw(answer([OTHER])); page.run('mt.checking = true');
    assert.deepEqual([await press('again'), /\| Checking \|/.test(draw(answer([OTHER])))], [[true], true], 'the check of the visitor path runs already'); page.run('mt.checking = false');
    // when the sheet of the sign off closes, the keyboard goes back into the panel
    const later = [], went = [], sheet = { addEventListener: (name, run) => later.push(name, run) };
    page.set({ sheet, went, setTimeout: (run) => run() });
    page.run("document.getElementById = ((was) => (id) => (id === 'mt-journey' ? sheet : was(id)))(document.getElementById); document.activeElement = document.body; document.querySelector = (q) => ({ focus: () => went.push(q) });");
    await press('burst-signoff', '812');
    assert.deepEqual([later[0], later[1](), went], ['close', undefined, ['#mt-fault .mt-btn']]);
    page.run('document.activeElement = {}'); later[1]();
    assert.equal(went.length, 1, 'a reader who went on is left alone');
    let ended; // the mail server is slow: the button waits for its answer too
    draw(answer([mail(9, 4)], FAILED)); page.set({ setTimeout() {}, incidentsFetch: (url) => new Promise((done) => { if (url.includes('/status')) ended = done; }) });
    await press('again');
    assert.match(draw(answer([mail(9, 4)], FAILED)), /\| Checking \|/);
    assert.deepEqual(await press('again'), [true], 'a second press asks nothing');
    page.set({ mtPaint: () => asked.push('paint') }); assert.match(draw(UNSAVED), /Your next step \| Press "Check again"\. \|.*\| Checking \|/); assert.match(html(), /class="mt-btn is-main" data-act="again" aria-disabled="true">Checking/, 'the button of the step waits too');
    ended(); await new Promise(setImmediate);
    assert.match(draw(answer([mail(9, 4)], FAILED)), /\| Check again \|/); page.set({ incidentsFetch: async () => { throw new Error('away'); } });
    assert.deepEqual(await press('again'), [true, 'paint', 'path', 'paint', 'list', 'incident 12'], 'the page shows at once that it checks, and a mail server that cannot be asked does not stop the rest'); page.set({ mtPaint() {} });
    const both = answer([OTHER, db(1, 3)], { saves: UNSAVED_FACTS }); draw(both); assert.deepEqual([both.others[0].step, html().split('data-act="again"').length], ['Press "Check again".', 2], 'also when another part asks for it'); const twice = { ...UNSAVED, others: both.others }; assert.match(draw(twice), /Your next step \| Press "Check again".*Your next step is the right one for this too\./, 'and nobody is asked for it twice');
    draw(UNSAVED); at.now += 1; page.run("incidentsDetail.set('12', { ...incidentsDetail.get('12'), late: 2, lateAt: 1 }); miFaultView(document.getElementById('mt-fault'))"); assert.equal(html().split('data-act="again"').length, 2, 'an old answer has no step, so the button stands beside what was found');
    draw(undefined);
    assert.deepEqual(await press('again'), [false], 'an older server: as before');
    asked.length = 0; for (const burst of [undefined, answer([OTHER])]) { draw(burst); page.run("mi.faultId = '12'; maintenanceBurst.sent(); maintenanceBurst.sent()"); await new Promise(setImmediate); }
    assert.deepEqual(asked.filter((one) => !Number(one)), ['path', 'list', 'incident 12'], 'an email that was sent again: the same check, once, and nothing for an older server');
    draw(answer([mail(9, 4)], { closed: true })); asked.length = 0; page.run('maintenanceBurst.sent()'); await new Promise(setImmediate); assert.deepEqual(asked, [], 'nor for a closed incident');
    // "Check now" at the top: an answer from before it can say "Begin with the fault at the top of this page." when that fault is over
    page.run(`${CHECK_NOW}; MT_NODES = {}; mt.busy = {}; mtLoad = refreshMaintenanceDot = () => {}; mtAsk = async () => ({ status: {} });`); draw(UNSAVED); asked.length = 0; await page.run('mtCheckNow()');
    assert.deepEqual(asked, ['list', 'incident 12'], 'the panel follows the band'); await press('again'); assert.deepEqual(asked.filter((one) => /incident/.test(one)), ['incident 12'], 'once');
});
// <Jun Kai end>
