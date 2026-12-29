// Owner: Role 3, Jun Kai.
// The answer on top of the journey sheet (frontend/admin/js/signOffWords.js): one title and at most one next action at the top. Every
// case goes the whole way: facts, the two lines of the server (signOffNow.js), and what the real sheet then shows.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { leafNow, emailNow } = require('../../backend/features/trace/signOffNow');

const source = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const NOW = Date.parse('2026-12-25T02:19:20.000Z'), SEC = 1000, MIN = 60 * SEC, DAY = 1440 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const mt = { overview: { wall: {} } };
const parts = Object.fromEntries(['mt-journey-in', 'mt-journey-say'].map((id) => [id, { innerHTML: '', textContent: '', contains: () => false }]));
const page = vm.createContext({
    console, mt, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), AbortSignal, AbortController, setTimeout: () => 0, incidentsFetch: () => new Promise(() => {}), clearTimeout, window: {}, document: { getElementById: (id) => parts[id] || null, querySelector: () => null }, sessionStorage: { getItem: () => page.role }, role: 'system_admin', history: {}, location: {},
    miEsc: String, miMs: (v) => (v ? Date.parse(v) : null), miStamp: () => 'then', miClock: () => 'now', uiIcon: () => '', maintenanceTwinPlan: { usual: () => null, stages: () => ({ plays: [] }) }
});
for (const name of ['maintenanceVerdict', 'signOffWords', 'maintenanceSubmissions', 'maintenanceSignOff']) {
    const file = 'frontend/admin/js/' + name + '.js';
    if (fs.existsSync(path.join(__dirname, '../..', file))) vm.runInContext(source(file), page, { filename: file });
}
const rf = vm.runInContext('rf', page);

// a sign off of 17 minutes ago whose leaf is on the wall and whose email went out. row: what its own row says differently
const facts = ({ row, ...more } = {}) => {
    const savedAt = more.savedAt || NOW - 17 * MIN;
    return { now: NOW, saved: 'saved', outcome: 'saved', from: savedAt, savedAt, record: { state: 'here', createdAt: savedAt, page: 'Feedback' }, drawn: true, place: 'shown', year: 2026, treeYear: 2026, max: 15, bare: false,
        loaded: { kind: '3d', at: savedAt + 6 * SEC }, restsAt: savedAt + 33 * SEC, wall: wall('running', 0.6), systemAdmin: true, ...more, email: { state: 'sent', ms: 4100, sentAt: savedAt + 5 * SEC, stored: true, ...more.email } };
};
const wall = (state, before) => ({ state, lastAt: before === null ? null : iso(NOW - before * MIN) });
const rowOf = (f, row) => ({
    id: 9, feedback_id: f.saved === 'saved' ? 7 : null, server: 'main', outcome: f.outcome, received_at: iso(f.from), committed_at: f.saved === 'saved' ? iso(f.savedAt) : null, line_ms: 1, gate_ms: 1, save_ms: f.saved === 'unknown' && f.outcome === 'client_gone' ? null : 45,
    reply_ms: ['client_gone', 'saved_late'].includes(f.outcome) ? null : 5, email_state: f.email.state, email_ms: f.email.ms, wall2d_ms: null, wall3d_ms: f.loaded ? f.loaded.at - f.savedAt : null, ...row
});
// what the sheet says: the title, the next action and the links in the lines, with "|" between them
function told(more = {}) {
    const f = facts(more), row = rowOf(f, more.row);
    Object.assign(rf, { openId: '9', openTrace: row, at: NOW, atLocal: Date.now(), now: { leaf: leafNow(f), email: emailNow(f), read: Date.now(), at: NOW, ...more.read } });
    return top(page.rfSheet(row));
}
function top(html) {
    const part = (from) => [...html.matchAll(from)].map((m) => words(m[1])).join(' + ');
    return [part(/<h3 id="mt-journey-title"[^>]*>(.*?)<\/h3>/g), part(/<div class="rf-do">(.*?)<\/div>/g), part(/<button[^>]*class="ui-link"[^>]*>(.*?)<\/button>/g)].filter(Boolean).join(' | ');
}

const LOOK = " | Look at the wall screen. Its page may be closed, frozen, showing an earlier year, or opened at the admin server's address.", TELL = ' | Tell the visitor that the sign off is saved.', SEARCH = ' | Look on the Feedback page Look there for the sign off before this one. It has the same email, and the name can be another one.';
const none = { state: null, ms: null, sentAt: null }, failed = { state: 'failed', ms: 9000, sentAt: null }, not = { saved: 'not-saved', loaded: null, email: none };

test('thirteen sign offs that an earlier version of the answer got wrong', () => {
    const recent = { savedAt: NOW - 20 * SEC, loaded: { kind: '3d', at: NOW - 14 * SEC }, wall: wall('running', 0.35), email: { sentAt: NOW - 15 * SEC } };
    const cases = [
        ['the wall got the leaf at 10:02 and died at 10:03, every AI switch is off', { wall: wall('silent', 16) }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['the same, and 20 newer sign offs came since', { wall: wall('silent', 16), place: 'made-room' }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['two sign offs 6 s apart: its own time is written, the last load of the list is older', { ...recent, restsAt: NOW - SEC }, 'Saved, on the tree and emailed'],
        ['the display was changed to 2D while the 3D wall had it', { loaded: { kind: '3d', at: NOW - 16 * MIN }, wall: wall('silent', 16) }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['the last wall page ran for less than 10 minutes', { wall: wall('brief', 16) }, 'Saved and emailed'],
        ['the watch cannot prove yet that the wall stopped', { wall: wall('waiting', 16) }, 'Saved and emailed'],
        ['the server has just started, so nothing is known about the wall yet', { wall: wall('waiting', null) }, 'Saved and emailed'],
        ['the database had not confirmed the save, and it was saved after all', { outcome: 'save_unknown', email: none }, 'Saved, but the visitor was told that it is not known' + TELL + ' | Send the email'],
        ['the visitor gave up during a slow save', { outcome: 'client_gone', from: NOW - 17 * MIN - 38 * SEC }, "Saved after 38 s, but the visitor's screen left first, and the email went out"],
        ['the server failed right after the save, so no email went out', { outcome: 'error', email: none }, 'Saved, but the server answered with an error | Send the email So the visitor knows that the sign off is saved.'],
        ['the second try of a visitor whose first one was saved', { ...not, outcome: 'daily_limit' }, 'Not saved, because this email had already signed off today' + SEARCH],
        ['the same, read two days later', { ...not, outcome: 'daily_limit', savedAt: NOW - 2 * DAY }, 'Not saved, because this email had already signed off that day' + SEARCH],
        ['the wall is behind and the email failed: the title names both, the button at the top is the email, and the help for the wall stands on the line of the leaf', { loaded: null, wall: wall('silent', 20), email: failed, fault: 412 }, 'Saved, but the wall has not loaded the leaf yet, and the email failed | Send the email again | See how to fix the wall']
    ];
    for (const [name, { fault, ...more }, want] of cases) {
        mt.overview.wall.incidentId = fault;
        assert.equal(told(more), want, name);
    }
    mt.overview.wall.incidentId = null;
});

test('every other end: the worst thing that is true comes first, and there is never more than one next action at the top', () => {
    const FIRST = ' First ask the visitor whether the email arrived, also in the spam folder. If you send it again without asking, it can arrive twice.'; // the end of the try is not on record
    const queued = { state: 'queued', ms: null, sentAt: null }, soon = { savedAt: NOW - 20 * SEC, restsAt: NOW + SEC, loaded: { kind: '3d', at: NOW - 14 * SEC } }, record = (state, more) => ({ record: { state, at: NOW - MIN, ...more } });
    const again = ' | Send the email again', tree = ' | Open Tree Settings', gone = { place: 'made-room', roomAt: NOW - 5 * MIN };
    const cases = [
        [{}, 'Saved, on the tree and emailed'], [{ email: { state: 'none', ms: null, sentAt: null } }, 'Saved and on the tree'], [{ email: none }, 'Saved and on the tree | Send the email'], [{ email: { ...none, tried: NOW - MIN } }, 'Saved and on the tree, but the email may not have gone out' + again], [{ email: { ...none, tried: null } }, 'Saved and on the tree' + again], [{ email: { ...failed, sentAt: NOW - MIN } }, 'Saved, on the tree and emailed'],
        [{ email: failed }, 'Saved and on the tree, but the email failed' + again], [{ email: { ...failed, stored: false } }, 'Saved and on the tree, but the email failed'], [{ email: queued }, 'Saved and on the tree, but the email may not have gone out' + again + FIRST],
        [{ ...gone, email: failed }, 'Saved, but the email failed' + again], [gone, 'Saved, and newer leaves have taken its place | Tell the visitor that the wall had loaded the leaf, and that newer ones took its place.'], [{ ...gone, loaded: null }, 'Saved, and newer leaves have taken its place'],
        [{ ...gone, roomAt: NOW - SEC }, 'Saved, and newer leaves are about to take its place'], [{ year: 2025 }, 'Saved, and its leaf is on the tree of 2025'], [record('archived', { leafKept: false }), 'Saved, and archived without its leaf'],
        [{ ...record('deleted'), email: failed }, 'Saved, and deleted later by an admin'], [record('gone', { why: '' }), 'Saved, but the record is gone'], [record('unread'), 'Saved, but where its leaf is could not be read'], [{ ...record('unread'), email: failed }, 'Saved, but where its leaf is could not be read'],
        [{ drawn: null, loaded: null, email: failed }, 'Saved, but the email failed' + again], [{ drawn: false }, 'Saved, but it gets no leaf on the tree'], [{ drawn: false, listed: true }, 'Saved, but it gets no leaf on the tree | Open Feedback Reports Its row near now shows which word was found. Older rows are under "Show all".'],
        [{ drawn: false, listed: true, savedAt: NOW - 2 * DAY }, 'Saved, but it gets no leaf on the tree | Open Feedback Reports Its row near then shows which word was found. Older rows are under "Show all".'], [record('off'), 'Saved, but it gets no leaf on the tree'],
        [{ bare: true }, 'Saved, but the tree shows no leaves now' + tree], [{ hidden: true, email: failed }, 'Saved, but the wall shows no leaves now, and the email failed' + again + tree], [{ noTree: true }, 'Saved, but the layout of the wall has no tree'],
        // the leaf needs nobody, so the lost email has the next action
        [{ loaded: null, wall: wall('closed', 20), email: failed }, 'Saved, but the wall has not loaded the leaf yet, and the email failed' + again], [{ noTree: true, email: { ...failed, stored: false } }, 'Saved, but the layout of the wall has no tree, and the email failed'], [{ loaded: null, wall: wall('waiting', 20) }, 'Saved, but the wall has not loaded the leaf yet'],
        [{ noTree: true, email: queued }, 'Saved, but the layout of the wall has no tree, and the email may not have gone out' + again + FIRST], [{ noTree: true, email: { ...none, tried: NOW - MIN } }, 'Saved, but the layout of the wall has no tree, and the email may not have gone out' + again], [{ noTree: true, email: none }, 'Saved, but the layout of the wall has no tree | Send the email'],
        [{ outcome: 'error', email: { ...none, stored: false } }, 'Saved, but the server answered with an error' + TELL], [{ wall: wall('running', 5) }, 'Saved and emailed'],
        [{ loaded: null, wall: wall('closed', 20) }, 'Saved, but the wall has not loaded the leaf yet'], [{ ...gone, loaded: null, wall: wall('silent', 20) }, 'Saved, but the wall has not loaded the leaf' + LOOK], [{ wall: wall('closed', 5) }, 'Saved and emailed'],
        [{ ...soon }, 'Saved, and its leaf is on the way'], ...[{ place: null }, { bare: null }].map((more) => [{ ...soon, loaded: null, wall: wall('running', 0.5), ...more }, 'Saved and emailed']), [{ ...soon, loaded: null, wall: wall('running', 0.5), email: queued }, 'Saved, and its leaf is on the way'], [{ ...soon, restsAt: NOW - SEC, email: queued }, 'Saved and on the tree, and the email is on its way'],
        [{ ...soon, restsAt: NOW - SEC, email: none }, 'Saved and on the tree'], [{ row: { save_ms: 40994 } }, 'Saved and on the tree, but the answer took 41 s'], [{ row: { save_ms: 2992 } }, 'Saved, on the tree and emailed'], [{ row: { save_ms: 2993 } }, 'Saved and on the tree, but the answer took 3.0 s'],
        [{ outcome: 'saved_late' }, "Saved late, after the visitor's screen had left, and the email went out"], [{ outcome: 'client_gone', from: NOW - 17 * MIN - 2999 }, "Saved, but the visitor's screen left first, and the email went out"], [{ ...not, outcome: 'client_gone' }, "Not saved, and the visitor's screen left first | Ask the visitor to sign off again, unless the name is on the Feedback page with a time near now."],
        [{ saved: 'unknown', outcome: 'client_gone', loaded: null, email: { ...none, stored: false } }, 'It is not known whether this was saved | Look on the Feedback page If the name is listed there with a time near now, it was saved.'],
        // a second tap that belongs to this sign off got the thank you page: the first answer was an error, and nobody has to tell the visitor
        [{ outcome: 'error', row: { save_ms: 5200 } }, 'Saved, on the tree and emailed'], [{ outcome: 'error', email: failed }, 'Saved and on the tree, but the email failed' + again], [{ outcome: 'error', email: { state: 'none', ms: null, sentAt: null } }, 'Saved and on the tree'],
        // staff sent the email of a sign off that nobody tapped again: the title says so, and nobody has to do it any more
        ...[['error', 'Saved, but the server answered with an error'], ['save_unknown', 'Saved, but the visitor was told that it is not known'], ['client_gone', "Saved, but the visitor's screen left first"], ['saved_late', "Saved late, after the visitor's screen had left"]]
            .map(([outcome, title]) => [{ outcome, email: { ...none, sentAt: NOW - MIN } }, title + ', and an email went out later']),
        // who has left can only be reached by email, so a lost one is named and can be sent again
        ...[['client_gone', "Saved, but the visitor's screen left first"], ['saved_late', "Saved late, after the visitor's screen had left"]].flatMap(([outcome, title]) => [
            [{ outcome, email: failed }, title + ', and the email failed' + again + ' So the visitor knows that the sign off is saved.'], [{ outcome, email: { ...failed, stored: false } }, title + ', and the email failed' + TELL], [{ outcome, email: queued }, title + TELL], [{ id: outcome, outcome, savedAt: NOW - 51 * MIN, email: queued }, title + again + FIRST],
            [{ outcome, email: none }, title + ' | Send the email So the visitor knows that the sign off is saved.'], [{ outcome, email: { ...none, stored: false } }, title + TELL], [{ outcome, email: { state: 'none', ms: null, sentAt: null } }, title + TELL]]),
        // the two lines are still being read, or could not be
        [{ read: { leaf: undefined, email: undefined } }, 'Saved'], [{ read: { leaf: undefined, email: undefined, failed: 'unread' } }, 'Saved, but its leaf and its email could not be read'], [{ ...not, outcome: 'error', read: { leaf: undefined, email: undefined } }, 'Not saved, because the server hit an error | Ask the visitor to sign off again, unless the name is on the Feedback page with a time near now.']
    ];
    for (const [more, want] of cases) assert.equal(told(more), want, JSON.stringify(more));
    page.role = 'admin'; // only a system admin can save there
    assert.deepEqual([told({ bare: true }), told({ hidden: true, email: failed })], ['Saved, but the tree shows no leaves now | Ask a system admin to change the tree settings.', 'Saved, but the wall shows no leaves now, and the email failed | Send the email again']);
    page.role = 'system_admin';
    mt.overview.state = 'down';
    assert.equal(told({ ...not, outcome: 'error' }), 'Not saved, because the server hit an error | See why visitors may not be able to sign off');
    assert.match(told({ ...not, outcome: 'error', savedAt: NOW - 5 * DAY }), /\| Ask the visitor to sign off again, unless the name is on the Feedback page with a time near then\.$/, 'the checks of today say nothing about that day');
    mt.overview.state = 'ok';
    // the same button while the newest sign offs of visitors are not saved, although the check passes
    mt.overview.readiness = { saves: { state: 'unsaved', n: 3, warns: true, last: iso(NOW) } };
    assert.equal(told({ ...not, outcome: 'error' }), 'Not saved, because the server hit an error | See why visitors may not be able to sign off');
    mt.overview.readiness.saves.warns = false;
    assert.match(told({ ...not, outcome: 'error' }), /\| Ask the visitor to sign off again/);
    // "today" is the day in Singapore, also at its first minute, when it is still the day before in UTC
    const at = (iso) => page.answerOf({ outcome: 'daily_limit', received_at: '2026-12-24T16:00:00.000Z' }, { leaf: { key: 'not-saved' }, now: Date.parse(iso) }).title.split(' ').slice(-2).join(' ');
    assert.deepEqual(['2026-12-25T15:59:59.000Z', '2026-12-25T16:00:00.000Z'].map(at), ['off today', 'that day']);
});

test('every key that the server can send has a title that says no more than its ok', () => {
    const server = source('backend/features/trace/signOffNow.js'), keys = (from, to) => [...server.slice(server.indexOf(from), server.indexOf(to)).matchAll(/say\('([a-z-]+)', (true|false|null)/g)].map(([, key, ok]) => ({ key, ok: JSON.parse(ok), text: '', year: 2025 }));
    const calls = (from, to) => server.slice(server.indexOf(from), server.indexOf(to)).split("say('").length - 1;
    const leaves = keys('function leafNow', 'function emailNow'), emails = keys('function emailNow', '// ---- the reads'), away = vm.runInContext('Object.keys(SO_AWAY)', page);
    assert.deepEqual([...new Set(leaves.filter((l) => l.ok === false).map((l) => l.key))].sort(), [...away].sort(), 'a new reason that keeps a leaf away needs its title');
    let count = 0;
    for (const leaf of leaves) for (const e of emails) for (const again of e.ok ? [undefined] : [undefined, true]) for (const outcome of ['saved', 'client_gone', 'error', 'save_unknown', 'saved_late', null]) for (const wallFault of [undefined, 412]) {
        const email = { ...e, again }, t = { outcome, feedback_id: 7, received_at: iso(NOW - MIN), committed_at: iso(NOW - MIN) }, { title, act, todo } = page.answerOf(t, { leaf, email, now: NOW, wallFault }), where = [title, leaf.key, email.key, outcome].join();
        count += 1;
        assert.doesNotMatch(title + todo, /undefined|null|NaN|[\u2013\u2014]| - |tomorrow| ,/, where);
        if (/on the tree(?! of)/.test(title) && !/no leaf/.test(title)) assert.equal(leaf.ok, true, where);
        if (/emailed/.test(title)) assert.equal(email.ok, true, where);
        if (leaf.ok === false) assert.match(title, /^Saved, but /, where);
        if (leaf.ok === false) assert.equal(/, and the email failed$/.test(title), email.ok === false, where);
        if (/email went out later/.test(title)) assert.ok(email.key === 'later' && !act && !todo, where);
        if (/the email went out/.test(title)) assert.ok(email.key === 'sent' && !act && !todo, where);
        if (leaf.ok !== false && email.ok === false && ['client_gone', 'saved_late'].includes(outcome) && /^Saved.*visitor's screen/.test(title)) assert.match(title, /, and the email failed$/, where);
        if (leaf.ok !== false && email.ok === false && ['saved', null].includes(outcome) && !/not saved|not known|gone|deleted|could not be read/i.test(title)) assert.match(title, /but the email failed$/, where);
        assert.ok(!(act && todo), where);
        assert.ok(!(act && act.to === 'resend') || again, where);
    }
    assert.deepEqual([leaves.length, emails.length], [calls('function leafNow', 'function emailNow'), calls('function emailNow', '// ---- the reads')], 'every answer of the server was read here');
    assert.ok(leaves.length > 25 && emails.length > 8 && count > 5000, [leaves.length, emails.length, count].join());
});

test('why the email did not go out decides what comes first: the button, the address, or a question to the visitor', () => {
    const mail = (why, more = {}) => told({ ...more, email: { ...failed, why } }), LOST = 'Saved and on the tree, but the email failed | ', LINK = ' | Send the email again', LOGIN = 'First look on the Mail Account page whether the login works now.';
    const SAME = 'Sending it again to the same address ends the same way. ';
    assert.deepEqual(['refused', 'address', 'own', 'unsure', null].map((why) => mail(why)), [
        LOST + 'Send the email again ' + LOGIN, LOST + 'Look on the Feedback page ' + SAME + 'Look on the Feedback page whether the address is right.' + LINK, LOST + 'Look on the Feedback page ' + SAME + 'Look on the Feedback page whether the address is right.' + LINK,
        'Saved and on the tree, but the email may not have gone out | First ask the visitor whether the email arrived, also in the spam folder. If you send it again without asking, it can arrive twice.' + LINK, LOST + 'Send the email again']);
    const ARCHIVE = 'Look on the Archived Feedback page ' + SAME + 'Look on the Archived Feedback page whether the address is right.' + LINK, archived = { record: { ...facts({}).record, page: 'Archived Feedback' } };
    assert.equal(mail('address', archived), LOST + ARCHIVE, 'the page that lists this sign off');
    assert.equal(page.rfSheet(rf.openTrace).includes('data-to="archive"'), true);
    page.role = 'admin';
    const plainAdmin = ['refused', 'address'].map((why) => mail(why, { systemAdmin: false }));
    page.role = 'system_admin';
    assert.deepEqual(plainAdmin, [LOST + 'Send the email again First ask a system admin whether the login on the Mail Account page works now.', LOST + SAME + 'Ask a system admin to look on the Feedback page whether the address is right.' + LINK]);
    // the leaf comes first, and the email is never hidden
    assert.match(mail('unsure', { bare: true }), /^Saved, but the tree shows no leaves now, and the email may not have gone out \| /);
    // what to do before it is sent again stands beside the link when the step is about the leaf, and once only
    const leaf = (why) => { mail(why, { bare: true }); return words(page.rfSheet(rf.openTrace)); }, times = (why, text) => leaf(why).split(text).length - 1;
    assert.deepEqual([times('unsure', 'First ask the visitor whether the email arrived'), times('later', 'Wait an hour after that try'), times('address', 'Sending it again to the same address ends the same way')], [1, 1, 1]);
    mail('unsure'); assert.equal(words(page.rfSheet(rf.openTrace)).split('First ask the visitor').length - 1, 1);
    // a visitor whose screen had left can only be reached by email
    assert.equal(mail('address', { outcome: 'client_gone' }), "Saved, but the visitor's screen left first, and the email failed | Look on the Feedback page " + SAME + 'Look on the Feedback page whether the address is right.' + LINK);
    assert.equal(mail('refused', { outcome: 'client_gone' }), "Saved, but the visitor's screen left first, and the email failed | Send the email again " + LOGIN);
    assert.match(mail('unsure', { outcome: 'client_gone' }), /, and the email may not have gone out \| First ask the visitor/);
    // nothing to send again: no step
    assert.equal(mail('address', { email: undefined, record: { state: 'gone', why: '' } }).includes('Send'), false);
});

test('an email that failed comes first, and what helps the leaf stands on the line of the leaf, once', () => {
    const both = (more) => { const title = told(more), html = page.rfSheet(rf.openTrace), at = html.indexOf('<em>Leaf</em>'); return [title, words(html.slice(0, at)), words(html.slice(at, html.indexOf('</li>', at)))]; };
    const behind = { loaded: null, wall: wall('silent', 20), email: failed }, LOOKS = LOOK.slice(3), was = page.role;
    mt.overview.wall.incidentId = undefined;
    let [title, above, leaf] = both(behind);
    assert.equal(title, 'Saved, but the wall has not loaded the leaf yet, and the email failed | Send the email again');
    assert.ok(!above.includes('Look at the wall') && leaf.endsWith(LOOKS), leaf);
    // the visitor is asked first, and the wall keeps its own line
    [title, above, leaf] = both({ ...behind, email: { ...failed, why: 'unsure' } });
    assert.match(title, /, and the email may not have gone out \| First ask the visitor whether the email arrived, .* \| Send the email again$/);
    assert.ok(!above.includes('Look at the wall') && leaf.endsWith(LOOKS), leaf);
    // a system admin gets the page that helps, with its reason, and another admin the sentence
    [title, , leaf] = both({ drawn: false, listed: true, email: failed });
    assert.equal(title, 'Saved, but it gets no leaf on the tree, and the email failed | Send the email again | Open Feedback Reports');
    assert.match(leaf, /Open Feedback Reports Its row near .* shows which word was found\./);
    page.role = 'admin';
    assert.ok(both({ hidden: true, email: failed })[2].endsWith('Ask a system admin to change the tree settings.'));
    // no email can be sent, or the email went out: the leaf keeps its place at the top
    assert.deepEqual([told({ ...behind, email: { ...failed, stored: false } }), told({ ...behind, email: {} })], ['Saved, but the wall has not loaded the leaf yet, and the email failed' + LOOK, 'Saved, but the wall has not loaded the leaf yet' + LOOK]);
    assert.ok(!both({ ...behind, email: {} })[2].includes('Look at the wall'), 'not twice');
    assert.equal(told({ ...behind, email: none }), 'Saved, but the wall has not loaded the leaf yet' + LOOK + ' | Send the email', 'nobody knows that an email is missing');
    page.role = was;
});

test('"Send the email again": one question, one email, and what became of it', async () => {
    const asked = [], posts = [], quiet = [], names = [];
    let say, answer, panel = 0;
    page.maintenanceBurst = { sent: () => { panel += 1; } }; // the fault panel under the sheet
    parts['mt-journey'] = { open: true, classList: { contains: () => false } };
    Object.assign(page, { rfAsk: (link) => { quiet.push(link); }, uiConfirm: (options) => { asked.push(options.message); names.push([options.title, options.confirmText]); return new Promise((resolve) => { say = resolve; }); }, fetch: (url, { method, signal }) => { posts.push(method + ' ' + url); assert.ok(signal instanceof AbortSignal, 'the page does not wait for ever'); return new Promise((resolve, reject) => { answer = (status, body) => (status ? resolve({ status, json: async () => body }) : reject(new Error('gone'))); }); } });
    const sheet = () => top(parts['mt-journey-in'].innerHTML), line = () => / Email (.*?) Leaf /.exec(words(parts['mt-journey-in'].innerHTML))[1];
    const LEFT = 'Saved and on the tree, but the email failed | Send the email again', TRY = 'Nothing confirmed that it was sent. The try ended after 9.0 s.';
    const press = async (status, body) => { rf.mails.clear(); told({ email: failed }); page.rfResend(); say(true); await settle(); answer(status, body); await settle(); };
    // pressed twice before the question is answered, and twice while it is sent
    told({ email: failed });
    page.rfResend(); page.rfResend();
    say(false);
    await settle();
    assert.deepEqual(names, [['Send the email again?', 'Send the email again']], 'the question and its button have the name of the button that was pressed');
    assert.deepEqual([asked, posts], [['The thank you email goes to the address that is stored for the sign off of then. The visitor may get it twice. Check the address first, on the Feedback or the Archived Feedback page.'], []], 'Cancel sends nothing');
    // nothing is on record: the first one is "Send the email", and after a try of this page it is the next one, also before the server has written it down
    const first = async (status, body) => { rf.mails.clear(); const before = told({ email: none }); page.rfResend(); say(true); await settle(); answer(status, body); await settle(); return [before, sheet()]; };
    for (const [status, body, title, label] of [[200, { success: false, why: 'refused', said: 'x' }, ', but the email may not have gone out', 'Send the email again'], [0, null, ', but the email may not have gone out', 'Send the email again'], [200, { success: false, refused: true, error: 'The limit.' }, '', 'Send the email']]) assert.deepEqual(await first(status, body), ['Saved and on the tree | Send the email', `Saved and on the tree${title} | ${label}`]);
    await first(200, { success: false, why: 'refused', said: 'x' });
    assert.deepEqual([told({ email: { ...none, sentAt: NOW } }), told({ email: { ...none, stored: false } })], ['Saved, on the tree and emailed', 'Saved and on the tree'], 'it went out from another PC, or no email can be sent any more');
    assert.deepEqual(names.splice(1), [1, 2, 3, 4].map(() => ['Send the email?', 'Send the email']));
    rf.mails.clear(); [asked, posts, quiet].forEach((list) => { list.length = 0; }); asked.push(''); panel = 0; told({ email: failed });
    page.role = 'admin';
    page.rfResend();
    assert.match(asked[1], /twice\. Ask a system admin to check the address first\.$/);
    say(true);
    await settle();
    page.rfResend();
    assert.deepEqual([asked.length, posts, sheet(), line(), panel], [2, ['POST /api/feedback/feedback/7/retry-email'], 'Saved and on the tree, but the email failed | Sending…', TRY + ' Sending it. This can take a few minutes when the mail server is slow.', 0]);
    assert.match(parts['mt-journey-in'].innerHTML, /data-rf="resend" aria-disabled="true">Sending/);
    // the answer comes while another sign off is open: that sheet says nothing about it, and the own one still knows
    const other = told({ row: { feedback_id: 8 }, email: failed }), mine = { email: failed };
    parts['mt-journey-say'].textContent = '';
    answer(200, { success: true, emailSent: true, flagUpdated: true });
    await settle();
    assert.deepEqual([sheet(), other, parts['mt-journey-say'].textContent, quiet, panel], [LEFT, LEFT, '', [], 1]);
    assert.deepEqual([told(mine), told({ email: { ...failed, sentAt: NOW } })], ['Saved, on the tree and emailed', 'Saved, on the tree and emailed'], 'before and after the server knows it');
    quiet.length = 0;
    await press(200, { success: true, flagUpdated: true });
    assert.deepEqual([sheet(), line(), quiet, parts['mt-journey-say'].textContent], ['Saved, on the tree and emailed', 'The mail server took it at now.', ['7'], 'The mail server took it at now.']);
    await press(200, { success: true, flagUpdated: false });
    assert.deepEqual([sheet(), line()], ['Saved, on the tree and emailed', 'The mail server took it at now. That could not be written into its record.'], 'no button for a second one');
    // the words of the mail server can hold the address, so only a sentence of the kiosk itself is shown
    const cases = [[200, { success: false, refused: true, error: 'The limit.' }, 'At now: The limit.'], [200, { success: false, error: 'x', why: null, said: null }, 'The try at now did not work. Nothing confirmed that it was sent.'], [200, { success: false, error: 'siti@example.test', why: 'no', said: 'The mail server did not accept this email.', next: null }, 'The try at now did not work. The mail server did not accept this email.'], [200, { success: false, error: '550 <siti@example.com> is unknown' }, 'The try at now did not work. Nothing confirmed that it was sent.'], [500, { success: false, error: 'siti@example.com' }, 'The try at now did not work. Nothing confirmed that it was sent.'],
        [0, null, 'The answer of the server did not arrive, so it is not known whether it was sent. Look here again in a few minutes.'], [412, { success: false, error: 'x' }, ''], [401, { success: false }, '']];
    for (const [status, body, want] of cases) {
        await press(status, body);
        assert.deepEqual([sheet(), line(), parts['mt-journey-say'].textContent], [LEFT, (TRY + ' ' + want).trim(), want], String(status));
        assert.doesNotMatch(parts['mt-journey-in'].innerHTML, /siti@/);
    }
    // the whole email was on its way: the visitor can have it, so nothing here pushes the next one. Also when the try is written down as a failed one
    const ASK = 'First ask the visitor whether the email arrived.', UNSURE = 'Saved and on the tree, but the email may not have gone out | ' + ASK + ' | Send the email again', TRIED = TRY + ' Staff tried to send it at 10:19 am, but nothing confirmed that it went out. ';
    await press(200, { success: false, error: 'x', why: 'unsure', said: 'Its answer did not come.', next: ASK });
    const show = (tried) => { rf.now.email = emailNow(facts({ email: { ...failed, tried } })); page.rfPaintSheet(); return [sheet(), line()]; };
    assert.deepEqual([[sheet(), line()], show(NOW), show(NOW)], [[UNSURE, TRY + ' Send the email again It is not known whether the try at now worked. Its answer did not come.'], ...[1, 2].map(() => [UNSURE, TRIED + 'Its answer did not come. Send the email again'])]);
    assert.deepEqual(show(NOW + 2 * MIN), [LEFT, TRIED.replace('10:19', '10:21').trim()], 'a try after it is another one');
    // another reason stays the same way, and what comes before the next try is about the newest one. Once the visitor can have an email, that stays first
    await press(200, { success: false, error: 'x', why: 'refused', said: 'The mail server refused the login.', next: 'Look at the login.' });
    assert.deepEqual([sheet(), show(NOW)], [LEFT + ' Look at the login.', [LEFT + ' Look at the login.', TRIED + 'The mail server refused the login.']]);
    rf.now.email = emailNow(facts({ email: { ...failed, why: 'unsure', tried: NOW } })); page.rfPaintSheet();
    assert.match(sheet(), /but the email may not have gone out \| First ask the visitor/);
    assert.match(line(), /The mail server refused the login\. Send the email again$/);
    rf.mails.clear(); told({ email: { ...failed, tried: NOW - 2 * MIN } }); page.rfResend(); say(true); await settle(); answer(200, { success: false, why: 'refused', said: 'The mail server refused the login.', next: 'Look at the login.' }); await settle();
    const role = page.role; page.role = 'system_admin';
    rf.now.email = emailNow(facts({ email: { ...failed, why: 'address', tried: NOW, lost: NOW } })); page.rfPaintSheet();
    assert.match(sheet(), /First ask the visitor whether the email arrived/);
    assert.doesNotMatch(sheet(), /Look on the Feedback page/, 'the answer to a try of staff was lost: the button must not say something else than its reason');
    page.role = role;
    rf.now.email = emailNow(facts({ email: { ...failed, stored: false } })); page.rfPaintSheet();
    assert.doesNotMatch(sheet() + line(), /Look at the login|Send/, 'nothing can be sent any more, so nothing comes before it');
    await press(200, { success: false, error: 'x', why: null, said: null, next: null });
    assert.deepEqual(show(NOW), [LEFT, TRIED.trim()], 'no reason is known: only what the server says');
    rf.mails.clear(); told({ email: { ...failed, why: 'refused' } }); page.rfResend(); say(true); await settle(); answer(200, { success: false, why: null }); await settle();
    assert.equal(sheet(), LEFT + ' First look on the Mail Account page whether the login works now.', 'what comes before it is still the one of the first try');
    // what the server says by now comes first: the failed try is in the Audit Logs, also after the page was loaded again
    const BACK = TRY + ' Staff tried to send it at 10:17 am, but nothing confirmed that it went out.', server = (tried) => { rf.now.email = emailNow(facts({ email: { ...failed, tried } })); page.rfPaintSheet(); return line(); };
    await press(200, { success: false, refused: false, error: 'x' });
    assert.deepEqual([server(NOW - 2 * MIN), sheet()], [BACK, LEFT]);
    rf.mails.clear();
    assert.equal(server(NOW - 2 * MIN), BACK);
    page.rfResend(); say(true); await settle(); answer(200, { success: false, refused: false }); await settle();
    assert.equal(line(), BACK + ' The try at now did not work. Nothing confirmed that it was sent.', 'the next try is not in it yet');
    assert.equal(server(NOW), BACK.replace('10:17', '10:19'));
    await press(200, { success: false, refused: true, error: 'The limit.' });
    assert.equal(server(null), TRY + ' Whether staff sent it again could not be read. At now: The limit.');
    // the address is gone: the button goes, and why nothing was sent stays
    rf.now.email = emailNow(facts({ email: { ...failed, stored: false } })); page.rfPaintSheet();
    assert.deepEqual([sheet(), line()], ['Saved and on the tree, but the email failed', TRY + ' At now: The limit.']);
    rf.now.email = emailNow(facts({ email: { ...failed, tried: NOW } })); page.rfPaintSheet();
    assert.doesNotMatch(line(), /The limit/, 'or once a newer try is written down');
    // the incident file under the sheet counts this email, so it is read again after every answer, and none is read when no file is open
    const read = []; const file = { sent: 5 }; Object.assign(page, { mi: { fileId: '412', files: new Map([['412', file]]) }, miLoadFile: (id) => { read.push(id); } });
    await press(200, { success: true, flagUpdated: true }); await press(200, { success: false, refused: true, error: 'x' }); await press(0, null);
    page.mi.fileId = null;
    await press(200, { success: true, flagUpdated: true });
    assert.deepEqual([read, file.sent], [['412', '412', '412'], 0], 'and a read that was on its way is from before');
    // the number was given again after the table was emptied: the new sign off has an email of its own
    await press(200, { success: true, flagUpdated: true });
    assert.equal(sheet(), 'Saved, on the tree and emailed');
    assert.equal(told({ row: { received_at: iso(NOW - 4 * MIN) }, email: failed }), LEFT);
    // somebody else sends it while the question is open
    told({ email: failed }); rf.mails.clear(); const before = posts.length;
    page.rfResend(); rf.now.email = emailNow(facts({ email: { ...failed, sentAt: NOW } })); say(true); await settle();
    assert.equal(posts.length, before);
    rf.now.email = emailNow(facts({ email: { ...failed, sentAt: NOW } })); page.rfPaintSheet();
    assert.doesNotMatch(line(), /The limit/, 'and it goes once the mail server took one');
    // a number and its unit stay on one line, in the title and in the lines
    for (const text of ['9.0 s', '10:19 am', '52 ms']) assert.ok(server(NOW) && parts['mt-journey-in'].innerHTML.includes(text.replace(' ', String.fromCharCode(160))) && !parts['mt-journey-in'].innerHTML.includes(text), text);
});

test('the question about the email goes with its sign off: another one in the sheet gets nothing', async () => {
    const asked = [], posts = [], notes = [], dropped = [];
    let say;
    Object.assign(page, { rfAsk() {}, uiConfirm: (options) => { asked.push(options); return new Promise((resolve) => { say = resolve; }); }, fetch: async (url) => { posts.push(url); return { status: 200, json: async () => ({ success: true, flagUpdated: true }) }; },
        showNotification: (...told) => { notes.push(told); }, uiDropQuestions: () => { dropped.push(asked.at(-1).still()); }, miStamp: (at) => 'day of ' + at });
    const added = [], sheet = parts['mt-journey'] = { open: true, closing: false, close() { this.open = false; }, append: (el) => { added.push(el); }, classList: { contains: (name) => name === 'is-closing' && sheet.closing, add() { sheet.closing = true; }, remove() {} } }, NOTE = ['Nothing was sent, because the page does not show this sign off any more.', 'warning'];
    const cases = [
        [() => {}, true], [() => { rf.asked = { quiet: true }; }, true, 'the sheet is read again by itself'],
        [() => { told({ row: { feedback_id: 8 }, email: failed }); }, false, 'Back opened another sign off'],
        [() => { told({ row: { received_at: iso(NOW - 40 * MIN) }, email: failed }); }, false, 'the number belongs to another one now'],
        [() => { rf.asked = { done: true, other: true }; }, false, 'and the sheet says so'], [() => { rf.asked = { quiet: false }; rf.openTrace = null; }, false, 'another one is still being read'],
        [() => { sheet.open = false; }, false, 'the sheet is closed'], [() => { sheet.closing = true; }, false, 'it is on its way out']
    ];
    page.document.querySelector = (selector) => (selector === '.notification' ? selector : null);
    for (const [change, sends, name] of cases) {
        Object.assign(rf, { asked: null }); Object.assign(sheet, { open: true, closing: false }); rf.mails.clear(); posts.length = notes.length = added.length = 0;
        told({ email: failed });
        page.rfResend();
        assert.deepEqual([asked.at(-1).still(), asked.at(-1).message.includes('the sign off of day of ' + iso(NOW - 17 * MIN) + '. ')], [true, true], 'it says which one');
        change();
        assert.equal(asked.at(-1).still(), sends, name);
        say(true);
        await settle();
        assert.deepEqual([posts, notes], sends ? [['/api/feedback/feedback/7/retry-email'], []] : [[], [NOTE]], name);
        assert.deepEqual(added, !sends && sheet.open ? ['.notification'] : [], 'over an open sheet, or nobody sees it');
    }
    // pressed while the sheet goes away: no question
    Object.assign(rf, { asked: null }); Object.assign(sheet, { open: true, closing: true });
    told({ email: failed });
    const before = asked.length;
    page.rfResend();
    assert.equal(asked.length, before);
    sheet.closing = false;
    // the sheet is left while the question is open: the question is told at once, before anything else looks for an open window
    Object.assign(rf, { asked: null }); sheet.open = true;
    told({ email: failed });
    page.rfLeave();
    assert.deepEqual([sheet.open, dropped], [false, [false]]);
    rf.leaving = false;
});

test('the next action goes where it says, and each sheet starts folded and says nothing about the one before it', () => {
    const went = [], note = (what) => () => { went.push(what); };
    Object.assign(page, { rfLeave: note('close'), showPage: (name) => { went.push(name); }, mtShowIncident: (id) => { went.push('fault ' + id); }, history: { replaceState: (state, title, to) => { if (to) went.push(to); }, pushState: (state, title, to) => { went.push('step ' + to); } }, location: { pathname: '', search: '' } });
    Object.assign(rf, { key: '41' });
    page.unsavedPlace = () => 3;
    Object.assign(parts, { 'mt-band': { scrollIntoView: note('top') }, 'mt-band-act': { focus: note('focus') }, 'mt-journey': { open: true, classList: { remove() {} } } });
    for (const to of [{ to: 'feedback-data' }, { to: 'fault', id: '412' }, { to: 'band' }]) page.rfGo(to);
    assert.deepEqual(went, ['close', 'feedback-data', '#signoff=41', 'step #incident=412', 'close', 'fault 412', 'close', '#maintenance', 'top', 'focus']);
    const row = rowOf(facts()), folded = () => /<details class="rf-steps">/.test(parts['mt-journey-in'].innerHTML);
    parts['mt-journey-say'].textContent = 'The mail server took it at now.';
    rf.steps = true;
    page.rfPaintSheet();
    assert.equal(folded(), false, 'an open fold stays open when the sheet is drawn again');
    page.rfShow('9', row, 'link');
    assert.deepEqual([folded(), parts['mt-journey-say'].textContent], [true, '']);
});

test('the line about the newest leaves is shown with the list, and goes when the list could not be read', () => {
    const line = parts['mt-sign-tree'] = { hidden: true, textContent: '' };
    parts['mt-sign-list'] = { innerHTML: '', contains: () => false, querySelector: () => null };
    const take = (tree, failed) => { page.rfTake({ at: iso(NOW), traces: [], tree }); Object.assign(rf, { loaded: true, failed }); page.rfPaint(); return [line.hidden, line.textContent]; };
    assert.deepEqual([take('The oldest is from 6:57.', false), take('The oldest is from 6:57.', true), take(null, false)], [[false, 'The oldest is from 6:57.'], [true, ''], [true, '']]);
});

test('the route that sends it again: what it refuses, one at a time, and never twice at once', async (t) => {
    const { create, request, settle: rest } = require('./helpers/kioskRoutes');
    let rows = [{ id: 7, name: 'Siti', email_encrypted: 'stored', comment: 'I pledge to walk.', metadata: null, created_at: iso(NOW) }], sent = 0, written, journey = [];
    const kiosk = create({ answer: (sql) => (/FROM submission_traces WHERE/.test(sql) ? journey : /RESEND_/.test(sql) ? [] : /u\.email_encrypted/.test(sql) ? rows : /SELECT COUNT/.test(sql) ? [{ n: sent }] : /UPDATE feedback SET email_sent/.test(sql) ? written : undefined) }), mails = kiosk.mails;
    kiosk.auth.decryptEmail = () => 'siti@example.com';
    const press = async () => { const { status, body } = await request(kiosk, 'POST', '/api/feedback/feedback/7/retry-email', { body: {}, session: { user: { id: 1, username: 'staff', role: 'admin' } } }); return [status, body.success, body.refused, body.error ?? body.flagUpdated]; };
    const errors = console.error, logs = console.log;
    const printed = [];
    console.error = console.log = (...all) => { printed.push(all.join(' ')); };
    try {
        const service = require('../../backend/features/email/service'), real = service.sendThankYouEmail;
        let end;
        service.sendThankYouEmail = () => new Promise((resolve) => { end = resolve; });
        const first = press();
        while (!end) await settle();
        const TWICE = [409, false, true, 'Another try is running, or one went out in the last 2 minutes, so it was not sent a second time.'];
        assert.deepEqual(await press(), TWICE);
        t.mock.timers.enable({ apis: ['setTimeout'] });
        end({ success: true });
        assert.deepEqual(await first, [200, true, undefined, true]);
        service.sendThankYouEmail = real;
        assert.deepEqual([await press(), mails.length], [TWICE, 0], 'a second PC whose question was still open');
        t.mock.timers.tick(119999);
        assert.deepEqual(await press(), TWICE);
        t.mock.timers.tick(1);
        written = new Error('no space');
        assert.deepEqual([await press(), mails.length], [[200, true, undefined, false], 1], 'and after 2 minutes it can be sent again');
        t.mock.timers.tick(120000);
        // the first email can run in the other server, and somebody else can have sent one long ago: only the database knows both
        const saved = new Date(Date.now() - 200 * SEC), had = rows;
        rows = [{ ...rows[0], created_at: saved, email_sent_at: new Date(NOW) }];
        journey = [{ id: 1, email_state: 'queued', received_at: saved, committed_at: saved }];
        assert.deepEqual(await press(), [409, false, true, 'The first try may still be running, so nothing was sent.']);
        journey = [];
        const [status, , refused, why] = await press();
        assert.deepEqual([status, refused, why.replace(/(at|on) .*,/, 'then,')], [409, true, 'The mail server already took one then, so nothing was sent.']);
        journey = new Error('down');
        assert.deepEqual(await press(), [500, false, true, 'Whether an email went out already could not be read, so nothing was sent.']);
        assert.equal(mails.length, 1);
        [journey, rows] = [[], [{ ...rows[0], email_sent_at: null }]];
        assert.deepEqual([(await press()).slice(0, 2), mails.length], [[200, true], 2], 'a refusal does not keep the next try away');
        [rows, mails.length] = [had, 1];
        t.mock.timers.tick(120000);
        t.mock.timers.reset();
        sent = 450;
        assert.deepEqual(await press(), [200, false, true, 'The kiosk reached its own limit for visitor emails (450 in 24 hours), so this email was not sent']);
        sent = 0;
        kiosk.mails = { push: () => { throw new Error('550 unknown'); } };
        assert.deepEqual(await press(), [200, false, false, 'Nothing confirmed that it was sent.'], 'never the words of the mail server');
        service.sendThankYouEmail = () => { throw new Error('siti@example.com'); };
        assert.deepEqual(await press(), [500, false, undefined, 'The email could not be made.']);
        assert.match(printed.at(-1), /The email could not be sent again: Error$/);
        assert.doesNotMatch(printed.join(), /siti@/);
        service.sendThankYouEmail = real;
        kiosk.mails = mails;
        Object.assign(kiosk.config.featureFlags, { thankYouEmailEnabled: false, badgeEmailEnabled: false });
        assert.deepEqual((await press()).slice(0, 3), [200, false, true]);
        kiosk.auth.decryptEmail = () => { throw new Error('no key'); };
        assert.deepEqual(await press(), [500, false, true, 'The stored address could not be read, so nothing was sent.']);
        rows = [{ ...rows[0], email_encrypted: null }];
        assert.deepEqual(await press(), [400, false, true, 'No email address is stored, so nothing was sent.']);
        rows = [];
        assert.deepEqual(await press(), [404, false, true, 'The record is not there any more, so nothing was sent.']);
        rows = new Error('down');
        assert.deepEqual(await press(), [500, false, true, 'The record could not be read, so nothing was sent.']);
        assert.equal(mails.length, 1);
    } finally {
        Object.assign(console, { error: errors, log: logs });
        await rest();
        kiosk.remove();
    }
});
// <Jun Kai end>
