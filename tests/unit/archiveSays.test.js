// Owner: Role 3, Jun Kai.
// Unit tests for the words around the Visitor Data Archive: what the audit log says about the records of an archive, how many
// files a save of the settings deletes, and what the page says when no answer came. Also the words of the audit log for a
// question that was turned off, and how long a sign off is kept. The real routes run on a small SQLite file
// (helpers/archiveDb.js), the real page scripts run in a stand in for the browser. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { request } = require('./helpers/kioskRoutes');
const wait = fasterClock(100);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-says-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner');
const router = require('../../backend/features/archive/visitorRoutes');
const { auditSentence } = require('../../frontend/admin/js/audit');
const app = require('express')().use(require('express').json()).use((req, res, next) => { req.session = req.socket.testSession; req.sessionID = String(req.session.visits); next(); }).use('/api', router);
test.after(() => db.end());

const PASSWORD = 'a made up one', WHEN = '2020-06-10 03:00:00', DAY = 86400000;
db.exec('CREATE TABLE admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER)');
db.add('admin_users', { id: 1, password_hash: PASSWORD, is_active: 1 });
const settingsFile = () => paths.dataFile('visitor-archive-settings.json');
const MINE = { ...settings, folder: ZIPS, keepFiles: { amount: 2, unit: 'years' } };

function fresh() {
    db.comeBack();
    db.before = () => null;
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM audit_logs');
    for (const dir of [ZIPS, paths.DATA]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
    fs.writeFileSync(settingsFile(), JSON.stringify(MINE));
    db.add('users', { id: 1, name: 'Visitor 1', created_at: WHEN, last_visit: WHEN });
    db.add('feedback', { id: 1, user_id: 1, comment: 'pledge 1', metadata: '{}', created_at: WHEN });
}
let visits = 0;
const ask = (method, url, body) => { visits++; return request({ app }, method, `/api${url}`, { body, session: { user: { id: 1, username: 'staff', role: 'system_admin' }, visits }, waitMs: 6000000 }); };
const settled = async () => { for (const end = Date.now() + 8000; runner.isBusy(); await wait(5)) if (Date.now() > end) throw new Error('the run did not end'); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const audits = () => db.rows('SELECT action, target_type, target_id FROM audit_logs ORDER BY rowid');

test('the audit log says whether an archive deleted the records or kept them', async () => {
    const START = { password: PASSWORD, types: ['feedback'], feedbackBefore: '2021-01-01' };
    fresh();
    const kept = (await ask('POST', '/runs', { ...START, deleteAfter: false })).body.runId;
    await settled();
    const gone = (await ask('POST', '/runs', { ...START, deleteAfter: true })).body.runId;
    await settled();
    db.add('users', { id: 2, name: 'Visitor 2', created_at: WHEN, last_visit: WHEN });
    db.add('feedback', { id: 2, user_id: 2, comment: 'pledge 2', metadata: '{}', created_at: WHEN });
    const alone = await runner.startRun({ trigger: 'automatic', criteria: { types: ['feedback'], feedbackBefore: new Date('2021-01-01'), includePhotos: true }, deleteAfter: true, folder: ZIPS });
    await settled();
    assert.deepEqual(audits().map(({ action, target_type: type, target_id: id }) => [action, type, id]), [
        ['VISITOR_ARCHIVE_RUN', 'visitor_archive:records kept', kept], ['VISITOR_ARCHIVE_RUN', 'visitor_archive:records deleted', gone], ['VISITOR_ARCHIVE_AUTO', 'visitor_archive:records deleted', alone]
    ]);
    assert.deepEqual(audits().map((line) => auditSentence(line).text), [
        `made a visitor archive (run #${kept}), records kept`, `made a visitor archive (run #${gone}), records deleted`, `made a visitor archive by itself (run #${alone}), records deleted`]);
});

// archive files that were made so many days ago
const SUM = 'ab'.repeat(32); // the checksum file beside a zip says to which line of the history it belongs
function files(...ages) {
    fresh();
    for (const [n, days] of ages.entries()) {
        const at = new Date(Date.now() - days * DAY).toISOString().slice(0, 19).replace('T', ' ');
        fs.writeFileSync(path.join(ZIPS, `made-up-${n}.zip`), 'zip');
        fs.writeFileSync(path.join(ZIPS, `made-up-${n}.zip.sha256`), `${SUM}  made-up-${n}.zip\n`);
        db.add('visitor_archives', { id: n + 1, started_at: at, finished_at: at, trigger_type: 'manual', status: 'done', stage: 'finished', folder: ZIPS, file_name: `made-up-${n}.zip`, file_size: 3, file_sha256: SUM, file_state: 'present' });
    }
}
const zips = () => fs.readdirSync(ZIPS).filter((name) => name.endsWith('.zip'));
const shorter = { ...MINE, keepFiles: { amount: 1, unit: 'years' } };
const save = async (body) => ask('PUT', '/settings', { ...body, seen: MINE });

test('the question before a shorter keep time counts every file that this save deletes', async () => {
    files(1000, 900, 500, 10); // two are due already, the scheduler has not come yet
    const asked = await save(shorter);
    assert.deepEqual([asked.status, asked.body.expiring.count, asked.body.expiring.bytes], [409, 3, 9]);
    assert.match(asked.body.error, /^Saving this deletes 3 archive files /);
    assert.equal(zips().length, 4, 'nothing goes before the password');
    const saved = await save({ ...shorter, password: PASSWORD });
    assert.deepEqual([saved.status, saved.body.expired, zips()], [200, { count: 3, bytes: 9 }, ['made-up-3.zip']]);

    // the settings are saved, and then the database is away: that is no "could not save", because the files go later
    files(1000, 900, 500, 10);
    db.before = (sql) => (/FROM visitor_archives/.test(sql) && JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).keepFiles.amount === 1 ? Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }) : null);
    const later = await save({ ...shorter, password: PASSWORD });
    assert.deepEqual([later.status, later.body.success, later.body.expired, zips().length], [200, true, { count: 0, bytes: 0, left: 3 }, 4]);
    await assert.rejects(runner.expireFiles(shorter.keepFiles), /Connection lost/, 'the timer writes the fault into its own log');

    // meanwhile somebody else saved a longer keep time: nobody deletes the files later, so nobody says it
    files(1000, 900, 500, 10);
    db.before = (sql) => {
        if (!/FROM visitor_archives/.test(sql) || JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).keepFiles.amount !== 1) return null;
        fs.writeFileSync(settingsFile(), JSON.stringify({ ...MINE, keepFiles: { amount: 9, unit: 'years' } }));
        return Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
    };
    assert.deepEqual((await save({ ...shorter, password: PASSWORD })).body.expired, { count: 0, bytes: 0 });

    // no file goes because of this save, so nobody is asked: the two that are due go by themselves
    files(1000, 900, 10);
    assert.equal((await save(shorter)).status, 200);
});

// the page, with a stand in for the browser. reply(url, method): { status, data }, null for a lost connection, 'cut' for a broken answer
function page(reply) {
    const parts = {}, notes = [], opened = [];
    const part = (id) => (parts[id] ||= { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, checked: true, className: '', dataset: {}, open: true, style: {}, scrollIntoView() { this.seen = true; },
        classList: { toggle() {}, add() {}, remove() {}, contains: (name) => name === 'active' }, setAttribute() {}, removeAttribute() {}, focus() {}, select() {}, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, closest: () => null });
    const context = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, escapeHtmlSafe: String, showNotification: (text, kind) => notes.push(`${kind}: ${text}`), uiFileProblem() {}, sessionStorage: { getItem: () => 'system_admin' }, uiPill: (kind, text) => text, uiIcon: () => '', uiAlert: ({ title, message }) => notes.push(`error: ${title}. ${message}`),
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null, addEventListener() {} },
        fetch: async (url, { method }) => {
            const answer = reply(url.split('/visitor-archive')[1], method);
            if (!answer) throw new TypeError('Failed to fetch');
            if (answer === 'cut') return { ok: true, status: 202, json: async () => { throw new SyntaxError('cut'); } };
            return { ok: answer.status < 400, status: answer.status, json: async () => answer.data };
        } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8'), context);
    Object.assign(context, { vaAnnounce() {}, vaPasswordReset() {}, vaRunUpdateSubmit() {}, vaFillForm() {}, vaPreviewNumbers: () => ({ any: true }), vaShowLive: (id) => opened.push(id), vaArchiveDialogShown: () => context.shown, shown: true, loads: 0 });
    context.vaLoad = async () => { context.loads++; vm.runInContext(`vaData = { settings: {}, running: ${context.running ? '{ runId: 7 }' : 'null'} }`, context); };
    vm.runInContext("vaData = { settings: {} }; vaPreviewData = { criteria: { types: ['feedback'] }, counts: {} };", context);
    part('va-run-password').value = 'made up';
    return { context, part, notes, opened, start: () => context.vaStartRun({ preventDefault() {} }) };
}
const UNKNOWN = 'It is not known whether the archive started, because the server did not answer. Look at the list of archives before you start it again.';

test('the start of an archive got no answer: the page says that it is not known, and shows the archive when it runs', async () => {
    for (const lost of [null, 'cut']) {
        const quiet = page(() => lost);
        await quiet.start();
        assert.deepEqual([quiet.part('va-run-error').textContent, quiet.part('va-run-error').hidden, quiet.context.loads, quiet.opened], [UNKNOWN, false, 1, []]);
        assert.equal(quiet.part('va-run-error').seen, true, 'it is brought into view');

        const runs = page(() => lost);
        runs.context.running = true;
        await runs.start();
        assert.deepEqual(runs.opened, [7]);

        const closed = page(() => lost);
        closed.context.shown = false;
        await closed.start();
        assert.deepEqual([closed.notes, closed.context.loads], [[`error: ${UNKNOWN}`], 1]);
    }
    const refused = page(() => ({ status: 503, data: { success: false, error: 'The drive is full.' } }));
    await refused.start();
    assert.deepEqual([refused.part('va-run-error').textContent, refused.context.loads], ['The drive is full.', 0], 'a server that answered no is a no');
});

test('the save of the settings got no answer: the page does not call it not saved', async () => {
    const saves = async (answer) => { const one = page(() => answer); await one.context.vaPutSettings({}, ''); return one.notes; };
    for (const lost of [null, 'cut']) {
        const notes = await saves(lost);
        assert.equal(notes.length, 1);
        assert.match(notes[0], /^error: It is not known .*the server did not answer.*[Ll]oad the page/i);
        assert.doesNotMatch(notes[0], /Could not save|Nothing was saved/);
    }
    assert.deepEqual(await saves({ status: 500, data: { success: false, error: 'The settings file could not be written.' } }), ['error: Could not save the settings: The settings file could not be written.']);
    assert.deepEqual(await saves({ status: 200, data: { success: true, settings: {}, expired: { count: 2, bytes: 5, left: 0 } } }), ['success: Archive settings saved. 2 archive files deleted.']);
    const some = { success: true, settings: {}, expired: { count: 2, bytes: 5, left: 1 } }, later = '1 archive file is not deleted yet. The server tries it again by itself.';
    assert.deepEqual(await saves({ status: 200, data: some }), [`warning: Archive settings saved. 2 archive files deleted. ${later}`]);
    assert.deepEqual(await saves({ status: 200, data: { ...some, folder: { problem: 'It is full.' } } }), [`warning: Archive settings saved. 2 archive files deleted. ${later} The archive folder has a problem, see Storage.`], 'one notice says both');
});

test('the line under the keep time, the question and the button name the same files', () => {
    const { context, part } = page(() => null);
    const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
    context.vaReadKeep = () => ({ value: shorter.keepFiles });
    const look = (...present) => {
        context.present = present;
        vm.runInContext(`vaData = { settings: { keepFiles: { amount: 2, unit: 'years' } }, presentFiles: present }; vaRenderExpiring();`, context);
        return [part('va-keep-files-expiring').textContent, vm.runInContext("vaExpiringRecordsText({ amount: 1, unit: 'years' })", context)];
    };
    const old = { finishedAt: ago(1000), size: 3, recordsDeleted: false }, due = { finishedAt: ago(900), size: 3, recordsDeleted: true }, now = { finishedAt: ago(500), size: 3, recordsDeleted: true }, young = { finishedAt: ago(10), size: 3, recordsDeleted: true };
    const [line, records] = look(old, due, now, young);
    assert.match(line, /^3 archive files are older than 1 year \(.*\)\. Saving deletes them for good\.$/);
    assert.equal(records, ' Some of their records may not be in the database any more.');
    assert.deepEqual(look(old, due, young), ['', ''], 'the ones that are due already go without this save');
});

test('an empty search in an archive says that the other tab was not searched', () => {
    const { context, part } = page(() => null);
    vm.runInContext('vaView.run = { counts: { feedback: 3, lostFound: 2 } }', context);
    const empty = (type, q) => { vm.runInContext(`Object.assign(vaView, { type: '${type}', q: '${q}', rows: [], total: 0 }); vaRenderRecords();`, context); return /class="ui-empty">([^<]*)</.exec(part('va-view-rows').innerHTML)[1]; };
    assert.equal(empty('feedback', 'umbrella'), 'No records match "umbrella" under Feedback. Look under Lost & found too.');
    assert.equal(empty('lostFound', 'Mei'), 'No records match "Mei" under Lost & found. Look under Feedback too.');
    assert.equal(empty('feedback', ''), 'This archive holds no feedback.');
    vm.runInContext('vaView.run = { counts: { feedback: 3, lostFound: 0 } }', context);
    assert.equal(empty('feedback', 'umbrella'), 'No records match "umbrella" under Feedback.', 'nothing is there to look at');
});

test('the page never advises to put an old key back, because the emails of today would not open then', () => {
    const { context } = page(() => null);
    const text = vm.runInContext('VA_KEY_ALERT', context);
    assert.doesNotMatch(text, /must be put back/);
    assert.match(text, /Keep the old key together with this archive\. Do not put it back on this server: the emails that are saved now would not open any more\.$/);
});

test('the audit log: a question that was turned off, and a download that failed', () => {
    const say = (action, type, id = null) => auditSentence({ action, target_type: type, target_id: id }).text;
    const { ACTIONS } = require('../../backend/core/auditActions');
    const line = (answer) => ACTIONS['DELETE /api/admin/questions/:id'].about({ params: { id: '8' }, answer });
    assert.equal(say('DELETE_QUESTION', ...line({ success: true, turnedOff: true })), 'turned off question #8, its answers are kept');
    assert.equal(say('DELETE_QUESTION', ...line({ success: true })), 'deleted question #8');
    assert.equal(say('DATA_EXPORT_FEEDBACK_FULL', 'data_export'), 'asked for all feedback');
    assert.equal(say('DATA_EXPORT_FEEDBACK_FULL_FAILED', 'data_export'), 'asked for all feedback, but the whole file did not go out');
    assert.equal(say('DATA_EXPORT_UNLOCK_FAILED'), 'typed a wrong password to unlock Data Export');
    assert.equal(say('VISITOR_ARCHIVE_DOWNLOAD_FAILED', 'visitor_archive', 8), 'downloaded visitor archive #8, but the whole file did not go out');
});

test('Kept: a temporary sign off is never shown or found as a long term one', () => {
    const context = vm.createContext({ document: { getElementById: () => null, querySelectorAll: () => [] }, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'submissionList.js'), 'utf8'), context);
    const badge = (kept) => context.submissionKeptBadge({ data_retention: kept }).replace(/<[^>]+>/g, '');
    assert.deepEqual(['temporary', 'Temporary', '7days', '7day', 'longterm', 'indefinite', null].map(badge), ['Temporary', 'Temporary', '7 days', '7 days', 'Long-term', 'Long-term', 'Long-term']);
    const read = (...names) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...names), 'utf8');
    assert.match(read('js', 'submissionList.js'), /<dt>Data retention<\/dt><dd>\$\{submissionKeptText\(feedback, 'Long-term use'\)\}<\/dd>/, 'the panel of a sign off');
    assert.deepEqual(read('admin.html').match(/<option value="7days">[^<]*/g), Array(2).fill('<option value="7days">Kept for a short time'), 'both filters');
    for (const name of ['feedback.js', 'archive.js']) {
        assert.match(read('js', name), /filterValue === '7days' \|\| filterValue === '7day'\) \{\s+matches = matches && submissionTemporary\(item\);/, name);
    }
});
// <Jun Kai end>
