// Owner: Role 3, Jun Kai.
// Unit tests for the permanent deletions: they never call a deletion that worked a failure, never the other way round, and
// say so when nobody can tell. Also the note of the window that deletes an archive file. The real routes and the real page
// scripts run here, with a stand in for MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, errorOf, lost, fasterClock } = require('./helpers/archiveDb');
const FASTER = 50; // 15 seconds of asking are 0.3 here: room for several questions on a busy PC too
const wait = fasterClock(FASTER);
for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const { create, request, settle } = require('./helpers/kioskRoutes');
const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');

const HASH = require('bcrypt').hashSync('made up', 4);
const STAFF = { user: { id: 1, username: 'staff', role: 'system_admin' } };
const UNKNOWN = 'It is not known whether the records were deleted, because the database did not answer. Load the page again to see whether they are still there.';
const WAYS = {
    DELETE_FEEDBACK: ['DELETE', '/api/admin/feedback/1', { password: 'made up' }],
    DELETE_ARCHIVE_SELECTED: ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [1], password: 'made up' }],
    DELETE_ARCHIVE_BY_DATE: ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2026-09-30', password: 'made up' }]
};

// One deletion. commit: how the COMMIT ends. look: what the question "is it still there?" gets afterwards
async function deletion(action, { commit = null, look = () => [], fail = () => null } = {}) {
    const feedback = { id: 1, user_id: 7, name: 'Mei', is_active: 1, archive_status: 'archived', data_retention: 'longterm', photo_path: 'photos/Mei_1.png', processed_photo_path: null, comment: 'x', created_at: new Date('2020-01-01T00:00:00Z') };
    const looks = [];
    let broke = null; // when the COMMIT lost its answer, in the time of the code
    const kiosk = create({ answer(sql) {
        const text = sql.replace(/\s+/g, ' ').trim();
        const error = fail(text);
        if (error) return error;
        if (/LIMIT 1 FOR SHARE NOWAIT$/.test(text)) { looks.push(text); return look(looks.length); }
        if (/visitor_save_gate/.test(text) && /^SELECT/.test(text)) return [];
        if (/^SELECT role FROM admin_users/.test(text)) return [{ role: 'system_admin' }];
        if (/^SELECT password_hash FROM admin_users/.test(text)) return [{ password_hash: HASH }];
        if (/^SELECT \w+ AS path, id, created_at FROM/.test(text)) return []; // no other record shows the photo
        if (/^SELECT .* FROM feedback/.test(text) && !/COUNT/.test(text)) return [feedback];
        if (/^SELECT id FROM users WHERE id IN/.test(text)) return [{ id: 7 }];
        if (/^SELECT id, COALESCE\(created_at, last_visit\)/.test(text)) return [{ id: 7, created_at: feedback.created_at }];
        if (/^SELECT name FROM vip_management/.test(text) || /^SELECT f\.id, f\.data_retention/.test(text) || /FROM feedback_answers/.test(text)) return [];
        return undefined;
    } });
    fs.mkdirSync(path.join(kiosk.uploads, 'photos'), { recursive: true });
    fs.writeFileSync(path.join(kiosk.uploads, 'photos', 'Mei_1.png'), 'photo');
    const paths = require('../../backend/core/paths');
    paths.DATA = path.join(kiosk.folder, 'data');
    if (commit) kiosk.onCommit = (answer) => { kiosk.onCommit = null; broke = performance.now(); answer(commit); };
    kiosk.auth.loginUser = (username, typed, done) => done(null, { id: 1, username, role: 'system_admin' });
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    const [method, url, body] = WAYS[action];
    const answer = await request(kiosk, method, url, { session: structuredClone(STAFF), body, waitMs: 8000 * FASTER });
    const answered = performance.now();
    await settle();
    const notes = path.join(paths.DATA, 'photos-to-delete');
    const asked = kiosk.queries.map(({ sql }) => sql);
    const result = {
        status: answer.status, success: answer.body.success, error: answer.body.error, looks, askedFor: answered - broke,
        photo: fs.existsSync(path.join(kiosk.uploads, 'photos', 'Mei_1.png')), noted: fs.existsSync(notes) ? fs.readdirSync(notes).length : 0,
        audit: kiosk.queries.filter(({ sql }) => /^INSERT INTO audit_logs/.test(sql)).map(({ params }) => `${params[0]} ${params[2]} ${params[3]}`), asked
    };
    kiosk.remove();
    return result;
}

for (const action of Object.keys(WAYS)) {
    const type = action === 'DELETE_FEEDBACK' ? 'feedback' : 'archived_feedback';
    test(`${action}: the answer says what became of the records`, async () => {
        const fine = await deletion(action);
        assert.deepEqual([fine.status, fine.success, fine.photo, fine.audit, fine.looks.length], [200, true, false, [`${action} ${type} 1`], 0], 'without a fault nobody has to look');
        // the visitor goes in the same transaction: one commit, and the visitor's row before it
        assert.equal(fine.asked.filter((sql) => /^DELETE FROM (feedback|users) WHERE/.test(sql)).length, 2);
        assert.match(fine.asked.find((sql) => /^SELECT id FROM users WHERE id IN/.test(sql)), action === 'DELETE_FEEDBACK'
            ? /NOT EXISTS \(SELECT 1 FROM feedback WHERE user_id = users\.id FOR SHARE\) FOR UPDATE$/
            : /NOT EXISTS \(SELECT 1 FROM feedback WHERE user_id = users\.id AND is_active = 1 FOR SHARE\) FOR UPDATE$/);

        const went = await deletion(action, { commit: Object.assign(lost()) });
        assert.deepEqual([went.status, went.success, went.photo, went.audit], [200, true, false, [`${action} ${type} 1`]], 'the answer was lost, and the record is gone');
        assert.match(went.looks[0], /^SELECT id FROM feedback WHERE id IN \(\?\) LIMIT 1 FOR SHARE NOWAIT$/);

        // the old transaction still holds the row twice, then it is over
        const open = await deletion(action, { commit: lost(), look: (n) => (n < 3 ? errorOf('ER_LOCK_NOWAIT') : []) });
        assert.deepEqual([open.status, open.looks.length], [200, 3]);

        const stayed = await deletion(action, { commit: lost(), look: () => [{ id: 1 }] });
        assert.deepEqual([stayed.status, stayed.success, stayed.error, stayed.photo, stayed.noted, stayed.audit],
            [503, false, 'The connection to the database broke, so nothing was deleted. Try again.', true, 0, []]);

        const unread = await deletion(action, { commit: lost(), look: () => errorOf('ECONNREFUSED') });
        assert.deepEqual([unread.status, unread.success, unread.error, unread.audit], [500, false, UNKNOWN, [`${action} ${type}:not known if deleted 1`]]);
        assert.deepEqual([unread.photo, unread.noted], [true, 1], 'the photo stays until it is known, and the clean up looks again');
        // how many questions fit in depends on how busy the PC is; how long it goes on asking does not
        assert.ok(unread.looks.length > 1 && unread.askedFor > 15000, `${unread.looks.length} looks in ${Math.round(unread.askedFor)} ms`);

        // an answer of MySQL is known: nothing was deleted, and nobody has to look
        const refused = await deletion(action, { commit: errorOf('ER_ERROR_DURING_COMMIT', { sqlState: 'HY000' }) });
        assert.deepEqual([refused.status, refused.success, refused.looks.length, refused.photo, refused.audit], [500, undefined, 0, true, []].map((v, n) => (n === 1 && action !== 'DELETE_FEEDBACK' ? false : v)));
        // the visitor could not be deleted: then the record stays too, and no answer says that all went well
        const half = await deletion(action, { fail: (sql) => (/^DELETE FROM users/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT', { sqlState: 'HY000' }) : null) });
        assert.deepEqual([half.status, half.photo, half.audit], [500, true, []]);
    });
}

test('the audit page does not say "deleted" when that is not known', () => {
    const { auditSentence } = require('../../frontend/admin/js/audit');
    const say = (action, type, id) => auditSentence({ action, target_type: type, target_id: id }).text;
    assert.equal(say('DELETE_FEEDBACK', 'feedback:not known if deleted', 5), 'tried to delete feedback #5, not known if deleted');
    assert.equal(say('DELETE_ARCHIVE_SELECTED', 'archived_feedback:not known if deleted', 3), 'tried to delete 3 selected archived records, not known if deleted');
    assert.equal(say('DELETE_FEEDBACK', 'feedback', 5), 'deleted feedback #5');
    assert.equal(say('DELETE_FEEDBACK', 'feedback:1 photo not deleted (EBUSY)', 5), 'deleted feedback #5, 1 photo not deleted (EBUSY)');
});

test('the delete window of the Feedback page passes on what the server knows', async () => {
    const context = vm.createContext({ console: { log() {}, error() {} }, document: { querySelector: () => null }, sessionStorage: { getItem: () => 'staff' } });
    vm.runInContext(script('feedbackDeletion.js'), context);
    const answer = async (fetched) => { context.fetch = fetched; return context.performFeedbackDeletion(5); };
    const says = (status, body) => async () => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new SyntaxError('no JSON'); return body; } });
    assert.equal(await answer(says(200, { success: true })), null);
    assert.equal(await answer(says(500, { success: false, error: UNKNOWN })), UNKNOWN, 'without "could not be deleted" in front of it');
    assert.equal(await answer(says(500)), 'The server answered with status 500. Load the page again to see whether the feedback is still there.');
    assert.equal(await answer(async () => { throw new TypeError('Failed to fetch'); }), 'It is not known whether the feedback was deleted, because the server did not answer. Load the page again to see whether it is still there.');
});

test('the delete window of the archive list does not call a lost answer a refusal', async () => {
    const parts = {};
    const part = (id) => (parts[id] ||= { id, value: '', checked: false, hidden: true, textContent: '', disabled: false, listeners: {}, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {}, focus() {}, select() {},
        addEventListener(type, work) { this.listeners[type] = work; } });
    const dialog = { ...part('dialog'), querySelector: (what) => part(what), querySelectorAll: () => [], showModal() {}, close() {}, remove() {} };
    const context = vm.createContext({ console, setTimeout: () => 0, sessionStorage: { getItem: () => 'staff' }, escapeHtmlSafe: String, uiIcon: () => '',
        document: { createElement: () => dialog, body: { appendChild() {} }, activeElement: null, querySelector: () => null, getElementById: () => null, contains: () => false } });
    context.window = context;
    vm.runInContext(script('archiveDeletion.js'), context);
    const modal = context.showDeletionConfirmationModal(3, 'selected');
    const box = part('#archive-delete-error');
    for (const one of Object.values(parts)) { one.checked = true; one.value = 'made up'; }
    const submit = Object.values(parts).map((one) => one.listeners.submit).find(Boolean) || dialog.listeners.submit;
    for (const [error, shown] of [
        [new TypeError('Failed to fetch'), 'It is not known whether the records were deleted, because the server did not answer. Load the page again to see whether they are still there.'],
        [new Error('That password is not right.'), 'That password is not right.'], [new Error(UNKNOWN), UNKNOWN]
    ]) {
        // the page's own TypeError, as the browser throws it
        modal.onconfirm = async () => { throw error instanceof TypeError ? vm.runInContext('new TypeError("Failed to fetch")', context) : error; };
        await submit({ preventDefault() {} });
        assert.deepEqual([box.hidden, box.textContent], [false, shown]);
    }
});

test('an answer without words, or one that was cut off, is not told as "not deleted"', async () => {
    for (const work of ['deleteSelectedArchive', 'bulkDeleteByDate']) {
        for (const status of [200, 500]) {
            const modal = {};
            const context = vm.createContext({ console: { log() {}, error() {} }, sessionStorage: { getItem: () => 'staff' }, showNotification() {}, modal, archiveCopies: async () => '',
                document: { querySelectorAll: () => [{ value: '5' }], getElementById: () => ({ value: '2026-09-30', textContent: '3' }) },
                fetch: async () => ({ ok: status < 400, status, json: async () => { throw new SyntaxError('cut off'); } }) });
            vm.runInContext(`${script('archiveDeletion.js')}\nshowDeletionConfirmationModal = () => modal;`, context);
            await context[work]();
            await assert.rejects(modal.onconfirm('made up'), { message: `The server answered with status ${status}. Load the page again to see whether the records are still there.` });
        }
    }
});

test('the window of a permanent deletion offers to save the records first, and its tick asks for nothing untrue', async () => {
    const parts = {}, listeners = {};
    const part = (name) => (parts[name] ||= { textContent: '', checked: false, value: '', focus() {}, addEventListener(what, work) { listeners[name + what] = work; } });
    const dialog = { setAttribute() {}, querySelector: part, querySelectorAll: () => [], addEventListener() {}, showModal() {}, classList: { contains: () => false } };
    const context = vm.createContext({ console, setTimeout, sessionStorage: { getItem: () => 'staff' },
        document: { getElementById: () => null, createElement: () => dialog, body: { appendChild() {} }, querySelectorAll: () => [], addEventListener() {} } });
    vm.runInContext(script('archiveDeletion.js'), context);
    let sent = 0;
    context.showDeletionConfirmationModal(2, 'selected').onconfirm = () => { sent++; };
    assert.match(dialog.innerHTML, /Save the records first on <button [^>]*data-close onclick="[^"]*showPage\('visitor-archive'\)">Visitor Data Archive<\/button> if they may be needed later\./);
    assert.match(dialog.innerHTML, /<span>I have a copy, or no copy is needed<\/span>/);
    part('#delete-password').value = 'made up';
    await listeners.formsubmit({ preventDefault() {} });
    assert.deepEqual([sent, part('#archive-delete-error').textContent], [0, 'Tick the box to confirm that you have a copy, or that no copy is needed.']);
    part('#backup-confirm').checked = true;
    dialog.open = false;
    await listeners.formsubmit({ preventDefault() {} });
    assert.equal(sent, 1);
});

// ---- the window that deletes an archive file ----

function archivePage(answers) {
    const parts = {};
    const part = (id) => (parts[id] ||= { id, value: '', textContent: '', hidden: false, disabled: false, className: '', dataset: {}, open: false, parentElement: { classes: new Set(), classList: { toggle(name, on) { if (on) parts[id].parentElement.classes.add(name); else parts[id].parentElement.classes.delete(name); } } },
        classList: { toggle(name, on) { parts[id].warn = on; }, add() {}, remove() {} }, setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [] });
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, escapeHtmlSafe: String, showNotification() {},
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [] },
        uiFileProblem() {},
        fetch: (url) => new Promise((resolve, reject) => { answers.push({ url, give: (body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }), fail: () => reject(new TypeError('Failed to fetch')) }); })
    });
    vm.runInContext(script('visitorArchive.js'), context);
    for (const name of ['vaOpenDialog', 'vaPasswordReset', 'vaAnnounce']) context[name] = () => {};
    vm.runInContext("vaRuns = [1, 2].map((id) => ({ id, status: 'done', deleteRecords: true, file: { name: `a${id}.zip` } }))", context);
    return { context, part };
}

test('the delete window asks the database before it lets a file go', async () => {
    const answers = [];
    const { context, part } = archivePage(answers);
    const [note, button] = [part('va-delete-warn'), part('va-delete-submit')];
    const seen = () => [note.textContent, note.warn, button.disabled];
    const settled = () => wait(5);
    const ONLY = 'so this file may be the only copy left.';
    const cases = [
        [(a) => a.give({ success: true, total: 3, there: 3 }), 'The records in this file are still in the database. Photos and emails were not checked.', false],
        [(a) => a.give({ success: true, total: 3, there: 0 }), `The records in this file are not in the database any more, ${ONLY}`, true],
        [(a) => a.give({ success: true, total: 3, there: 1 }), 'Only 1 of the 3 records in this file is still in the database, so this file may be the only copy of the rest.', true],
        [(a) => a.give({ success: true, total: 3, there: 2 }), 'Only 2 of the 3 records in this file are still in the database, so this file may be the only copy of the rest.', true],
        [(a) => a.give({ success: false, error: 'x' }, 500), 'It could not be checked whether the records in this file are still in the database. This file may be the only copy left.', true],
        [(a) => a.fail(), 'It could not be checked whether the records in this file are still in the database. This file may be the only copy left.', true]
    ];
    for (const [answer, text, warn] of cases) {
        context.vaOpenDelete(1);
        assert.deepEqual([note.textContent, button.disabled], ['Checking whether the records in this file are still in the database. One moment.', true]);
        const one = answers.pop();
        assert.equal(one.url, '/api/admin/visitor-archive/runs/1/copies');
        answer(one);
        await settled();
        assert.deepEqual(seen(), [text, warn, false]);
    }
    // a slow answer for a window that shows another file by now
    context.vaOpenDelete(1);
    context.vaOpenDelete(2);
    answers[0].give({ success: true, total: 3, there: 3 });
    await settled();
    assert.deepEqual([note.textContent, button.disabled], ['Checking whether the records in this file are still in the database. One moment.', true]);
    answers[1].give({ success: true, total: 1, there: 0 });
    await settled();
    assert.deepEqual(seen(), [`The records in this file are not in the database any more, ${ONLY}`, true, false]);
});

test('the slow delete of one file does not free the button of the window for another file', async () => {
    const answers = [];
    const { context, part } = archivePage(answers);
    const button = part('va-delete-submit');
    for (const name of ['vaReplaceRun', 'vaCloseDialog', 'vaPasswordError']) context[name] = () => {};
    context.vaOpenDelete(1);
    answers.pop().give({ success: true, total: 3, there: 3 });
    await wait(5);
    part('va-delete-password').value = 'made up';
    context.vaSubmitDelete({ preventDefault() {} });
    const slow = answers.pop();
    assert.equal(slow.url, '/api/admin/visitor-archive/runs/1/file');
    context.vaOpenDelete(2);
    slow.give({ success: true, run: { id: 1 } });
    await wait(5);
    assert.deepEqual([part('va-delete-warn').textContent, button.disabled], ['Checking whether the records in this file are still in the database. One moment.', true]);
    answers.pop().give({ success: true, total: 3, there: 0 });
    await wait(5);
    assert.equal(button.disabled, false);
    // and in its own window the button comes back, so staff can try again
    part('va-delete-password').value = 'made up';
    context.vaSubmitDelete({ preventDefault() {} });
    assert.equal(button.disabled, true);
    answers.pop().give({ success: false, error: 'x' }, 500);
    await wait(5);
    assert.equal(button.disabled, false);
});

test('the result of a run that nobody has ended yet does not say "Finished"', () => {
    const { context, part } = archivePage([]);
    Object.assign(context, { uiPill: () => '', vaSetArchiveMode() {} });
    context.vaShowResult({ id: 1, status: 'interrupted', error: 'x' });
    assert.equal(part('va-archive-sub').textContent, 'Not finished yet.');
    context.vaShowResult({ id: 1, status: 'done', finishedAt: '2026-12-24T04:00:00.000Z' });
    assert.equal(part('va-archive-sub').textContent, `Finished ${context.vaDateTime('2026-12-24T04:00:00.000Z')}.`);
});

test('a shorter "Keep archive files" does not call the records safe because the archive kept them', () => {
    const { context } = archivePage([]);
    const text = (files) => { context.files = files; return vm.runInContext('vaExpiringFiles = () => files; vaExpiringRecordsText({})', context); };
    assert.equal(text([]), '');
    assert.equal(text([{ recordsDeleted: false }]), ' Some of their records may not be in the database any more.');
    assert.equal(text([{ recordsDeleted: true }, { recordsDeleted: false }]), ' Some of their records may not be in the database any more.');
    assert.equal(text([{ recordsDeleted: true }]), ' Their records are no longer in the database.');
});

test('the tile of the automatic archive says since when it does not work', () => {
    const { context, part } = archivePage([]);
    const tile = (automatic) => {
        context.data = { settings: { automatic: { frequency: 'daily' } }, automatic, due: {}, folder: {}, totals: {}, encryption: {} };
        vm.runInContext('vaData = data; vaRenderSummary();', context);
        return [part('va-auto-hint').textContent, part('va-auto-value').parentElement.classes.has('is-problem')];
    };
    const [since, next] = ['2026-12-24T04:00:00.000Z', new Date(Date.now() + 5 * 3600 * 1000).toISOString()];
    const time = (value) => context.vaDateTime(value);
    // the words are the ones of the server, the Dashboard says the same (automaticState.test.js)
    const { wordsOf } = require('../../backend/features/archive/automaticState');
    const is = (state, why) => ({ enabled: true, nextDueAt: next, state, ...wordsOf(state, since, why) });
    assert.deepEqual(tile(is('failed', 'the database did not answer')), [`Not working since ${time(since)}. The database did not answer. Next: ${time(next)}`, true]);
    assert.deepEqual(tile(is('blocked')), [`The archive folder has a problem, so the next archive cannot start. Next: ${time(next)}`, true]);
    assert.deepEqual(tile(is('running', '')), [`An archive is running since ${time(since)}. Next: ${time(next)}`, false]);
    assert.deepEqual(tile(is('overdue', 'x.')), [`Overdue since ${time(since)}. x.`, true], 'no next time, because this one did not begin');
    assert.deepEqual(tile(is('unknown', 'x.')), ['Not known. x.', true]);
    assert.deepEqual(tile(is('waiting', '')), [`Next: ${time(next)}`, false]);
    assert.deepEqual(tile({ ...is('off', ''), enabled: false }), ['Switched off', false]);
    // it is due already: the server says "now" then, and looks every 15 minutes
    assert.deepEqual(tile({ enabled: true, nextDueAt: new Date().toISOString() }), ['Next: within 15 minutes', false]);
});

test('the copies of a file are counted by number and time, whatever the history says', async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-copies-'));
    const db = archiveDb(folder);
    t.after(() => db.end());
    const dbFile = require.resolve('../../backend/core/db');
    for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
    require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
    const writer = require('../../backend/features/archive/visitorWriter');
    const router = require('../../backend/features/archive/visitorRoutes');
    const app = require('express')().use((req, res, next) => { req.session = req.socket.testSession; next(); }).use('/api', router);
    const ask = (session = structuredClone(STAFF)) => request({ app }, 'GET', '/api/runs/3/copies', { session, waitMs: 8000 * FASTER });
    const when = '2020-06-10 03:00:00', iso = '2020-06-10T03:00:00.000Z';
    fs.writeFileSync(path.join(folder, 'a.zip'), 'zip');
    db.add('visitor_archives', { id: 3, status: 'done', delete_records: 1, folder, file_name: 'a.zip', file_state: 'present' });
    const signOff = (id) => ({ id, user_id: id, created_at: iso });
    let data;
    const holds = (next) => {
        data = next;
        db.exec(`UPDATE visitor_archives SET feedback_count = ${data.feedback.length}, lost_found_count = ${data.lostFound.length}, visitor_count = ${data.visitors.length}`);
    };
    t.mock.method(writer, 'readArchiveData', async () => { if (!data) throw new Error('damaged'); return data; });
    for (let id = 1; id <= 3; id++) { db.add('users', { id, created_at: when }); db.add('feedback', { id, user_id: id, created_at: when }); }

    holds({ feedback: [1, 2, 3].map(signOff), lostFound: [], visitors: [1, 2, 3].map((id) => ({ id, created_at: iso })) });
    assert.deepEqual((await ask()).body, { success: true, there: 3, total: 3 }, 'the history says they were deleted, but they are there');
    db.exec('DELETE FROM feedback WHERE id = 2');
    assert.deepEqual((await ask()).body, { success: true, there: 2, total: 3 });
    // the tables were emptied and the numbers given again: another record of the same number is no copy
    db.exec("UPDATE feedback SET created_at = '2026-12-01 03:00:00' WHERE id = 3");
    assert.deepEqual((await ask()).body, { success: true, there: 1, total: 3 });
    // a file with visitors who had no sign off, and one with a report of a lost item
    holds({ feedback: [], lostFound: [{ id: 9, created_at: iso }], visitors: [{ id: 1, created_at: iso }, { id: 8, created_at: iso }] });
    db.add('lost_found_reports', { id: 9, created_at: when });
    assert.deepEqual((await ask()).body, { success: true, there: 2, total: 3 });
    // a file that opens but has lost one of its lists: its records cannot be counted, so "still there" would be made up
    const whole = data;
    for (const list of ['feedback', 'lostFound', 'visitors']) {
        holds({ feedback: [signOff(1)], lostFound: whole.lostFound, visitors: whole.visitors });
        data = { ...data, [list]: [] };
        assert.equal((await ask()).status, 500, list);
    }
    holds({ feedback: Array.from({ length: 1200 }, (none, n) => signOff(n + 1)), lostFound: [], visitors: [] });
    assert.deepEqual((await ask()).body, { success: true, there: 1, total: 1200 }, 'in more than one question');
    data = null;
    assert.deepEqual([(await ask()).status, (await ask()).body.success], [500, false], 'nobody can tell');
    fs.rmSync(path.join(folder, 'a.zip'));
    assert.equal((await ask()).status, 404);
    assert.equal((await ask({})).status, 401);
    assert.equal((await ask({ user: { id: 2, username: 'other', role: 'viewer' } })).status, 403);
});

test('an older archive file shows an answer as the visitor gave it', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'features', 'archive', 'visitorRoutes.js'), 'utf8');
    const shown = vm.runInNewContext(/answers: \(f\.answers \|\| \[\]\)\.map\((.*)\),\r?\n/.exec(source)[1]);
    const answer = (value, text) => shown({ question_text: 'Why?', answer_value: value, answer_text: text }).answer;
    assert.deepEqual([answer('5 and a half', 'Under 18'), answer('5', 'Under 18'), answer('more', 'more'), answer(null, null), answer(undefined, 'kept')], ['5 and a half', 'Under 18', 'more', null, 'kept']);
});
// <Jun Kai end>
