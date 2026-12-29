// Owner: Role 3, Jun Kai.
// Unit tests for the top of the incident file: the short answer (what happened, is it over, what visitors met, what to do)
// says no more than the parts below it and the panel, and the folded evidence says on its own line what is inside.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { incidentPage } = require('./helpers/incidentPage');

process.env.TZ = 'Asia/Singapore';
const NOW = Date.parse('2026-12-23T02:00:00Z'), MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').split('&quot;').join('"').trim();
const row = (more = {}) => ({ id: 7, status: 'open', detector: 'services', kind: 'slow', subject: 'database', severity: 'warn', title: 'Database slow: 760 ms', opened_at: iso(NOW - 60 * MIN), last_seen_at: iso(NOW - 2 * MIN), evidence: {}, occurrences: 3, look: 'found', ...more });
const guidance = { seen: [{ key: 'pool', title: 'Requests waited for a free database connection.' }], steps: [{ text: 'Find out what used the database.' }] };

// the four lines as { name: text }, and the raw HTML
function short(inc, extra = {}, role = 'system_admin') {
    const page = incidentPage(NOW);
    page.set({ inc, extra, sessionStorage: { getItem: () => role } });
    page.run('incidentsList = [inc]; incidentsLoadedAt = Date.now(); mi.fileId = "7";');
    const html = page.run('miFileShort("7", inc, extra, miEnding(inc))');
    return { html, page, ...Object.fromEntries([...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, name, text]) => [name, words(text)])) };
}

test('an open incident: what happened, that it is still open, what visitors met and where the next step is', () => {
    const said = short(row(), { file: { guidance, impact: null } });
    assert.equal(said['What happened'], 'Saving feedback is slower than usual. The readings show: Requests waited for a free database connection. That does not prove the cause.');
    assert.equal(said['Is it over'], 'Still open. The kiosk keeps checking, and what it finds is added to this file.');
    // the first sentence of part 3 stands here alone
    const impact = { open: true, visitors: 'ok', during: { received: 0, saved: 0 }, both: { saved: 1, sent: 1, alone: 1, fresh: 0, pairs: 0, early: 0, cut: false } }, met = short(row(), { file: { guidance, impact } });
    assert.equal(met['What visitors met'], '1 visitor sign off was saved since this incident opened.');
    assert.ok(met.page.run('miFileImpact(extra, inc)').includes('<b>' + met['What visitors met'] + '</b>'));
    assert.equal(said['What to do'], 'Show the next step');
    assert.match(said.html, /ui-btn-primary" data-act="to-panel" data-inc="7"/);
    const none = (state) => short(row(), { file: { guidance: { state, seen: [], steps: [] }, impact: null } })['What happened'];
    assert.equal(none('read'), 'Saving feedback is slower than usual. The readings name no cause, so it is not known.');
    assert.equal(none('unread'), 'Saving feedback is slower than usual.', 'readings that could not be read name nothing');
    // the file is not there yet, or could not be read: that is said and nothing is made up
    assert.equal(short(row())['What visitors met'], 'Counting the sign offs.');
    assert.equal(short(row(), { error: true })['What visitors met'], 'It could not be read.');
    assert.equal(short(row())['What happened'], 'Saving feedback is slower than usual.');
});

test('a fault that the newest check no longer finds, or that nobody looked for, is not told as there now', () => {
    const gone = short(row({ look: 'gone' }));
    assert.equal(gone['What happened'], 'Saving feedback was slower than usual.');
    assert.equal(gone['Is it over'], 'Not found any more. The newest check did not find the fault any more. When it stays that way, the incident closes by itself.');
    assert.equal(gone['What to do'], 'Nothing now.');
    const old = short(row({ look: 'old', last_seen_at: iso(NOW - 90 * MIN) }));
    assert.equal(old['Is it over'], 'Not checked lately. It was last found at 8:30 am and has not been checked lately, so whether the fault is still there is not known.');
    assert.equal(old['What to do'], 'Show the next step');
    // "How it ended" further down says the same, not that the kiosk keeps checking
    assert.doesNotMatch(gone.page.run('miEnding(inc)[2]') + old.page.run('miEnding(inc)[2]'), /keeps checking/);
});

test('a closed incident says how many emails of that time are still missing, and where to send them', () => {
    const DAY = 24 * 60 * MIN, done = (ago) => ({ status: 'resolved', opened_at: iso(NOW - ago - 60 * MIN), resolved_at: iso(NOW - ago), resolved_by: 'auto', look: null, closing: { reason: 'quiet' } });
    const to = (more, during, ago = 30 * MIN) => short(row({ ...done(ago), ...more }), { file: { guidance: { state: 'read', seen: [], steps: [] }, impact: { visitors: 'ok', open: false, from: iso(NOW - ago - 60 * MIN), during: { received: 9, saved: 9, ...during } } } })['What to do'];
    const LIST = ' The ones that can still be sent stand under "Needs you" on the Dashboard.', ONE = ' If it can still be sent, it stands under "Needs you" on the Dashboard.', END = ' The fault needs nothing more.';
    assert.equal(to({}, { emailsFailed: 3, emailsLater: 1 }), '2 visitor emails failed then, and no later ones are on record.' + LIST + END);
    assert.equal(to({}, { emailsFailed: 1, emailsLater: 0 }), '1 visitor email failed then, and no later one is on record.' + ONE + END);
    // all of them went out later, none failed, and one with no result may not have been due
    for (const during of [{ emailsFailed: 2, emailsLater: 2 }, { emailsFailed: 0, emailsLater: 0 }, { emailsUnknown: 4 }]) assert.equal(to({}, during), 'Nothing now.');
    // the record of one was deleted since: nobody waits for that email
    assert.equal(to({}, { emailsFailed: 2, emailsLater: 0, emailsGone: 1 }), '1 visitor email failed then, and no later one is on record.' + ONE + END);
    assert.equal(to({}, { emailsFailed: 1, emailsLater: 0, emailsGone: 1 }), 'Nothing now.');
    // whether one went out later was not read: no number then
    assert.equal(to({}, { emailsFailed: 3, emailsLater: 0, emailsUnread: 1 }), 'Whether the visitor emails that failed then went out later could not be read.' + END);
    // the list goes back 7 days, so all emails of the incident are in it only when it opened in that time
    assert.equal(to({}, { emailsFailed: 2, emailsLater: 0 }, 7 * DAY - 61 * MIN), '2 visitor emails failed then, and no later ones are on record.' + LIST + END);
    assert.equal(to({}, { emailsFailed: 2, emailsLater: 0 }, 7 * DAY - 60 * MIN), '2 visitor emails failed then, and no later ones are on record.' + END);
    // one that opened again: its emails are counted from then on, and so are the 7 days
    assert.equal(to({ opened_at: iso(NOW - 9 * DAY) }, { emailsFailed: 2, emailsLater: 0 }), '2 visitor emails failed then, and no later ones are on record.' + LIST + END);
    assert.equal(to({ detector: 'test' }, { emailsFailed: 2, emailsLater: 0 }), 'Nothing now.');
    // over, but not closed yet: the same
    assert.equal(short(row({ look: 'gone' }), { file: { guidance, impact: { visitors: 'ok', open: true, from: iso(NOW - 60 * MIN), during: { received: 9, saved: 9, emailsFailed: 1, emailsLater: 0 } } } })['What to do'], '1 visitor email failed then, and no later one is on record.' + ONE + END);
    // the counts are not there yet, or could not be read: nothing is said about emails
    for (const extra of [{}, { error: true }, { file: { guidance, impact: null } }]) assert.doesNotMatch(short(row(done(30 * MIN)), extra)['What to do'], /email/);
});

test('a closed incident, a false alarm and a test incident', () => {
    const done = { status: 'resolved', resolved_at: iso(NOW - 30 * MIN), resolved_by: 'auto', look: null, closing: { reason: 'quiet' } };
    const closed = short(row(done), { file: { guidance, impact: null } });
    assert.match(closed['Is it over'], /^Closed/);
    assert.equal(closed['What to do'], 'Nothing now. To find the cause, see "What you can do" in part 5.');
    assert.equal(short(row(done))['What to do'], 'Nothing now.');
    const no = short(row({ ...done, verdict: 'false-alarm', verdict_by: 'jane', verdict_at: iso(NOW - 20 * MIN) }), { file: { guidance, impact: null } });
    assert.match(no['Is it over'], /^False alarm\./);
    assert.equal(no['What to do'], 'Nothing now.');
    const made = short(row({ test: true, look: null }));
    assert.equal(made['Is it over'], 'Still open. This is a test incident, so nothing checks for it.');
    assert.equal(made['What visitors met'], undefined);
});

test('a fix that waits is named for the person who can approve it, and one that runs asks for nothing', () => {
    const fix = (state) => ({ key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', state, at: iso(NOW - MIN) });
    const kiosk = (state, more) => row({ kind: 'down', subject: 'kiosk', severity: 'critical', fix: fix(state), ...more });
    assert.equal(short(kiosk('offer'))['What to do'], 'Show the fix to approve');
    assert.equal(short(kiosk('offer'), {}, 'staff')['What to do'], 'Show the next step');
    assert.equal(short(kiosk('running'))['What to do'], 'Nothing now. The fix is running or being checked.');
    assert.equal(short(kiosk('offer', { look: 'gone' }))['What to do'], 'Nothing now.');
});

test('texts from outside are escaped, and a fold says what is inside without opening it', () => {
    const said = short(row({ title: '<img src=x>' }), { file: { guidance: { seen: [{ title: '<img src=x>' }] }, impact: null } });
    assert.ok(!said.html.includes('<img'));
    const { page } = said;
    page.set({ file: { servers: { used: true, started: iso(NOW - 60 * MIN), from: iso(NOW - 70 * MIN), to: iso(NOW - 58 * MIN), readings: { admin: 20, kiosk: 20 }, unknown: [], causes: ['seen', 'not seen', 'not seen', 'not known'].map((verdict, i) => ({ key: 'k' + i, title: 'T' + i, verdict, for: [], against: [], unknown: [] })) } } });
    assert.match(page.run('miFileServers({ file })'), /^<details class="mt-fold" data-k="7:servers"><summary data-act="fold" data-h="servers"><b>Inside the admin and kiosk servers<\/b><span>1 seen, 2 not seen, 1 not known<\/span><\/summary>/);
    // no reading at all is not "nothing seen"
    page.run('file.servers.readings = { admin: 0, kiosk: 0 }; file.evidence = null;');
    assert.match(page.run('miFileServers({ file })'), /<span>no readings kept<\/span>/);
});
// <Jun Kai end>
