// Owner: Role 3, Jun Kai.
// The lists of the Feedback page and the Archived Feedback page. A part of the list that could not be read is an error,
// never a submission that says "No typed feedback": the server asks for all answers in a few questions and gives the whole
// list or an error, and the page says "Loading" or what went wrong, whatever is typed in its search meanwhile.
// The real module runs on a stand in pool and the real page scripts on a stand in page. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the lists hold Singapore times, and the pages run on PCs there
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');

let asked = [];
let answer = () => [];
let sure = () => [{ sure_after: 1800000000 }]; // the time from which a rating is sure. It is asked first, and only it may fail
const pool = { on() {}, getConnection() {}, promise: () => ({ query: async (sql, params) => { if (/schema_migrations/.test(sql)) return [await sure(sql)]; asked.push({ sql, params }); return [await answer(sql, params, asked.length)]; } }) };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const { list } = require('../../backend/features/admin/feedbackList');
Module._load = load;

const plain = (sql) => sql.replace(/\s+/g, ' ').trim();
const isList = (sql) => /JOIN users u/.test(sql);
const reply = (id, text) => ({ feedback_id: id, question_id: text === null ? null : 2, question_text: 'What did you learn?', question_type: 'text', answer_value: text, option_label: null });
async function ask(archived) {
    asked = [];
    const answers = [];
    const res = { code: 200, status(code) { res.code = code; return res; }, json(body) { answers.push({ status: res.code, body }); } };
    await list(archived)({}, res);
    assert.equal(answers.length, 1, 'one answer');
    return answers[0];
}

test('the answers of 2500 submissions come from 3 questions, each at its own submission and in its own order', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: 2500 - i, name: 'Visitor' }));
    answer = (sql, params) => (isList(sql) ? rows : params[0].flatMap((id) => (id % 2 ? [reply(id, `first ${id}`), reply(id, `second ${id}`)] : [reply(id, null)])));
    const { status, body } = await ask(false);
    assert.deepEqual([status, asked.length], [200, 4]);
    assert.deepEqual(asked.slice(1).map(({ params }) => params[0].length), [1000, 1000, 500]);
    assert.deepEqual(body.feedback.map((f) => f.id), rows.map((f) => f.id), 'the order of the list');
    assert.deepEqual(body.feedback[1], { id: 2499, name: 'Visitor', question_answers: ['first 2499', 'second 2499'].map((text) => ({ question_text: 'What did you learn?', question_type: 'text', answer_value: text, option_label: null })) });
    assert.deepEqual(body.feedback[0].question_answers, [], 'no answer in the database: an empty list, and no made up one');
});

test('a part that cannot be read makes the whole load an error with one line in the log, also at the last question', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1 }));
    for (const archived of [false, true]) for (const code of ['PROTOCOL_CONNECTION_LOST', 'ER_LOCK_WAIT_TIMEOUT']) for (let bad = 1; bad <= 4; bad += 1) {
        answer = (sql, params, number) => { if (number === bad) throw Object.assign(new Error('stand in'), { code }); return isList(sql) ? rows : params[0].map((id) => reply(id, 'typed')); };
        log.mock.resetCalls();
        const { status, body } = await ask(archived);
        assert.deepEqual([status, body.success, 'feedback' in body, log.mock.callCount(), asked.length], [500, false, false, 1, bad], `${archived ? 'archive' : 'feedback'}, ${code} at question ${bad}`);
    }
});

test('a submission that is deleted between the two questions is left out, and no submission asks nothing more', async () => {
    answer = (sql) => (isList(sql) ? [{ id: 1 }, { id: 2 }] : [reply(2, 'typed')]);
    assert.deepEqual((await ask(false)).body.feedback.map((f) => f.id), [2]);
    answer = () => [];
    assert.deepEqual([(await ask(true)).body.feedback, asked.length], [[], 1]);
});

test('the lists hold what is not deleted, the newest first, and the answers in the order of the questions', async () => {
    answer = (sql) => (isList(sql) ? [{ id: 1 }] : [reply(1, 'typed')]);
    await ask(false);
    const [list, answers] = asked.map(({ sql }) => plain(sql));
    assert.match(list, /CONVERT_TZ\(f\.created_at, '\+00:00', '\+08:00'\)/);
    assert.match(list, /WHERE f\.is_active = 1 AND f\.archive_status = \? ORDER BY f\.created_at DESC, f\.id$/);
    // which option an answer names is tested on a real table in archiveTruth.test.js
    assert.match(answers, /LEFT JOIN question_options qo ON q\.question_type = 'choice' .* WHERE f\.id IN \(\?\) ORDER BY f\.id, q\.display_order, fa\.id$/);
});

test('only the Feedback page gets the notes of the admins, and each page only its own submissions', async () => {
    answer = () => [];
    for (const [archived, notes, kind] of [[false, true, 'not_archived'], [true, false, 'archived']]) {
        await ask(archived);
        assert.deepEqual([/admin_notes/.test(asked[0].sql), asked[0].params], [notes, [1800000000, kind]]);
    }
});

test('a rating is sure only after the time that the database gives, and without that time none is, while the list still loads', async (t) => {
    const before = sure, warn = t.mock.method(console, 'warn', () => {});
    let sql = '';
    answer = (text, params) => (isList(text) ? [{ id: 1, rating_sure: params[0] === null ? 0 : 1 }] : [reply(1, 'typed')]);
    try {
        // the migration is not there, its row has no time, the table cannot be read
        for (const [gives, time, warned] of [[() => [], null, 0], [() => [{ sure_after: null }], null, 0], [() => { throw new Error('stand in'); }, null, 1], [(text) => { sql = plain(text); return [{ sure_after: 1766800000 }]; }, 1766800000, 0]]) for (const archived of [false, true]) {
            sure = gives;
            warn.mock.resetCalls();
            const { status, body } = await ask(archived);
            assert.deepEqual([status, asked[0].params[0], body.feedback[0].rating_sure, warn.mock.callCount()], [200, time, time === null ? 0 : 1, warned]);
        }
    } finally { sure = before; }
    // both times are moments and no texts, and a sign off without a time is not sure
    assert.match(plain(asked[0].sql), /COALESCE\(UNIX_TIMESTAMP\(f\.created_at\) > \?, 0\) AS rating_sure/);
    const name = /m\.name = '([^']+)'/.exec(sql)[1];
    assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'database', 'migrations', name)), `${name} is a migration`);

    // the statement itself on small databases, where a time is its number of seconds
    const REPAIR = Date.parse('2026-12-26T23:15:41+08:00') / 1000, DAY = 86400, at = REPAIR + 5 * DAY;
    const from = ({ time = at, first = time - 20, accounts = [[1, time - 30]], signOffs = [] }) => {
        const lite = new DatabaseSync(':memory:');
        lite.function('UNIX_TIMESTAMP', (value) => value);
        lite.exec('CREATE TABLE schema_migrations (name TEXT, applied_at INTEGER); CREATE TABLE admin_users (id INTEGER, created_at INTEGER); CREATE TABLE feedback (created_at INTEGER)');
        for (const [table, rows] of [['schema_migrations', [['001_device_heartbeats.sql', first], [name, time]]], ['admin_users', accounts], ['feedback', signOffs.map((one) => [one])]]) {
            for (const row of rows) lite.prepare(`INSERT INTO ${table} VALUES (${row.map(() => '?').join()})`).run(...row);
        }
        const row = lite.prepare(sql).get();
        return row.sure_after === null ? null : row.sure_after - time;
    };
    for (const [world, gives, words] of [
        [{}, 0, 'a new installation'],
        [{ signOffs: [at + 1] }, 0, 'and its first visitor'],
        [{ first: at - 600, accounts: [[1, at - 600]] }, 0, 'an installation of ten minutes'],
        [{ first: at - 601 }, DAY, 'the first migration is older'],
        [{ accounts: [[1, at - 601]] }, DAY, 'an old kiosk that took every migration in one go, also when its old sign offs are gone'],
        [{ accounts: [[2, at - 30]] }, DAY, 'the first account is gone'],
        [{ accounts: [[1, null]] }, DAY, 'the first account has no time'],
        [{ accounts: [[1, at + 1]] }, DAY, 'the first account was made again later'],
        [{ signOffs: [at, at + 5] }, DAY, 'a sign off in the second of 027'],
        [{ signOffs: [at - 90 * DAY] }, DAY, 'old sign offs in a new database'],
        [{ time: REPAIR, first: 0 }, DAY, 'a kiosk in use, and the moment of the repair'],
        [{ time: REPAIR - 1, first: 0 }, null, 'a time before the repair is a wrong clock'],
        [{ time: REPAIR - 500 * DAY }, 0, 'a new installation needs no right clock']
    ]) assert.equal(from(world), gives, words);
});

// ---- the page: the real scripts of both pages on a stand in page

const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
function openPage(key, side = null) {
    const elements = {};
    const el = (id) => (elements[id] ||= { id, value: '', textContent: '', innerHTML: '', style: {}, classList: { toggle() {}, add() {}, remove() {}, contains: (name) => name === 'active' && !elements.left }, querySelector: () => null, focus() {} });
    const calls = [], notes = [];
    const context = vm.createContext({
        console: { log() {}, error() {}, debug() {} }, setTimeout: () => 0, clearTimeout() {}, sessionStorage: { getItem: () => 'system_admin' },
        document: { getElementById: (id) => (id === `${key}-panel` ? side : /^archive-delete-panel$/.test(id) ? { hidden: true } : el(id)), querySelectorAll: () => [], querySelector: () => null, addEventListener() {} },
        fetch: (url) => new Promise((resolve, reject) => calls.push({ url, answer: (body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }), fail: () => reject(new TypeError('Failed to fetch')) })),
        showNotification: (text) => notes.push(text), adminAiAllows: () => false, formatAnswer: (text) => text, closeArchiveDeletePanel() {}, compareValues: () => 0,
        escapeHtmlSafe: (text) => String(text), uiIcon: () => '', updateEncryptionButtons() {}, updateArchiveEncryptionButtons() {}, updateArchiveSelectionCount() {}, deleteFeedback() {}
    });
    context.window = context;
    vm.runInContext(`let allFeedbackData = [], filteredFeedbackData = [], feedbackCurrentPage = 1, allArchiveData = [], filteredArchiveData = [], archiveCurrentPage = 1;
        let decryptedEmailMap = {}, isAnyEmailDecrypted = false, encryptedFeedbackIds = [], decryptedArchiveEmailMap = {}, isAnyArchiveEmailDecrypted = false, encryptedArchiveIds = [];
        const feedbackItemsPerPage = 25, archiveItemsPerPage = 25;\n${script('submissionList.js')}\n${script('feedback.js')}\n${script('archive.js')}\n${script('feedbackFilters.js')}`, context, { filename: 'pages.js' });
    const table = () => el(`${key}-table-body`).innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const run = key === 'feedback' ? 'loadFeedbackData()' : 'loadArchiveData()', filter = key === 'feedback' ? 'filterFeedbackData()' : 'filterArchiveData()';
    return {
        calls, notes, table, el, left: (away) => { elements.left = away; }, load: () => vm.runInContext(run, context), info: () => el(`${key}-page-info`).textContent, note: () => el(`${key}-loading`).textContent, said: () => el(`${key}-status`).textContent, run: (code) => vm.runInContext(code, context),
        type: (word) => { el(`${key}-search-input`).value = word; vm.runInContext(filter, context); }
    };
}
const many = Array.from({ length: 60 }, (_, i) => ({ id: 160 - i, name: `Visitor ${160 - i}`, pledge: '', visits: 1, date: `2026-12-02 10:${String(59 - i % 60).padStart(2, '0')}:07`, question_answers: [] }));
// the ids of the rows on the table, in their order, and the one that is marked
const rowsOf = (page, key) => [...page.el(`${key}-table-body`).innerHTML.matchAll(/<tr data-feedback-id="(\d+)"[^>]*?( class="is-open")?>/g)].map((m) => Number(m[1]) * (m[2] ? -1 : 1));
test('"Open" beside a topic on the Dashboard lists the answers of this week with that word, whatever was filtered before', async () => {
    const page = openPage('feedback'), day = (ago) => new Date(Date.now() + 8 * 3600000 - ago * 86400000).toISOString().slice(0, 10) + ' 00:00:01', opened = [];
    page.el('feedback-data-page');
    page.run('window').showPage = (name) => opened.push(name);
    const row = (id, text, ago = 0) => ({ id, name: 'Visitor', visits: 1, date: day(ago), question_answers: [{ question_type: 'text', answer_value: text }] });
    const loading = page.load(); page.calls[0].answer({ success: true, feedback: [row(1, 'There was a cockroach in my FOOD'), row(2, 'Nice tour'), row(3, 'food', 8)] }); await loading;
    page.el('feedback-filter-visits').value = '15';
    page.run("showFeedbackOfWeek('food')");
    assert.deepEqual([opened, rowsOf(page, 'feedback'), page.el('feedback-search-input').value], [['feedback-data'], [1], 'food']);
    page.run("showFeedbackOfWeek('')");
    assert.deepEqual(rowsOf(page, 'feedback'), [1, 2], 'without a word all of this week');
    page.left(true); // the page did not open, so its filters stay
    page.run("showFeedbackOfWeek('food')");
    assert.equal(page.el('feedback-search-input').value, '');
});
const some = [{ id: 1, name: 'Ada', pledge: 'Walk to school', date: '2026-12-01 10:00:00', question_answers: [] }];

for (const key of ['feedback', 'archive']) {
    test(`${key} page: a link to one submission opens its page of the table, its row and its panel, and never another visitor`, async () => {
        const part = { scrollTop: 0, contains: () => false }, side = { hidden: true, innerHTML: '', contains: () => false, querySelector: (q) => (q === '.ui-sidepanel-body' ? part : null) };
        const page = openPage(key, side), view = `${key}View`, head = () => (side.hidden ? null : /<h3[^>]*>([^<]*)<\/h3>\s*<p>([^<]*)<\/p>/.exec(side.innerHTML).slice(1));
        const load = async (want, body, status) => { if (want) page.run(`${view}.want = ${want}`); const done = page.load(); page.calls.at(-1).answer(body || { success: true, feedback: many }, status); await done; };
        await load(120);
        assert.deepEqual([rowsOf(page, key).length, rowsOf(page, key).filter((id) => id < 0), page.info()], [25, [-120], 'Showing 26 to 50 of 60']);
        assert.equal(head()[0], 'Visitor 120');
        assert.match(head()[1], /^Feedback 120, 0?2 Dec 2026, 10:19:07 am$/i);
        assert.deepEqual([page.notes.length, page.run(`${view}.want`)], [0, null], 'only once');
        // another one is asked for: the panel of the first one is closed while the list loads
        page.run(`${view}.want = 101`);
        const done = page.load();
        assert.equal(side.hidden, true);
        page.calls.at(-1).answer({ success: true, feedback: many }); await done;
        assert.deepEqual([head()[0], page.info()], ['Visitor 101', 'Showing 51 to 60 of 60']);
        // the search leaves it out: it is cleared, and the page says so
        page.type('visitor 15');
        await load(101);
        assert.deepEqual([head()[0], page.el(`${key}-search-input`).value, page.notes.splice(0)], ['Visitor 101', '', ['The search and the filters were cleared, because they left out feedback 101.']]);
        // a search that has it stays
        page.type('visitor 10');
        await load(103);
        assert.deepEqual([head()[0], page.el(`${key}-search-input`).value, page.notes.length], ['Visitor 103', 'visitor 10', 0]);
        page.type('');
        // it is not there any more, also when its panel was open: no visitor is open then, and the page says what is known
        await load(103, { success: true, feedback: many.filter(({ id }) => id !== 103) });
        assert.deepEqual([side.hidden, rowsOf(page, key).length, page.notes.splice(0)], [true, 25, [`There is no feedback 103 on this page now. It may have been ${key === 'archive' ? '' : 'archived or '}deleted.`]]);
        // the list could not be read: nothing is said about the submission, and "Try again" still opens it
        await load(104, { success: false, error: 'No' }, 500);
        assert.deepEqual([side.hidden, page.notes.length, page.run(`${view}.want`)], [true, 0, null]);
        page.type('x'); page.type('');
        const again = /onclick="([^"]*)">Try again/.exec(page.el(`${key}-table-body`).innerHTML)[1];
        page.run(again);
        page.calls.at(-1).answer({ success: true, feedback: many }); await new Promise(setImmediate);
        assert.equal(head()[0], 'Visitor 104');
        // a load without a link after that opens nothing by itself
        page.run(`${view}.close(false)`);
        await load(0);
        assert.equal(side.hidden, true);
        // two loads at the same time: the link counts for the one that is shown
        page.run(`${view}.want = 105`);
        const first = page.load(), second = page.load();
        page.calls.at(-2).answer({ success: true, feedback: many }); page.calls.at(-1).answer({ success: true, feedback: many });
        await first; await second;
        assert.equal(head()[0], 'Visitor 105');
        // somebody opens a row of the last load while the list loads for the link: that one stays
        page.run(`${view}.want = 120`);
        const slow = page.load();
        page.run(`${view}.open(104)`);
        page.calls.at(-1).answer({ success: true, feedback: many }); await slow;
        assert.deepEqual([head()[0], page.notes.length], ['Visitor 104', 0]);
        // the page was left before the answer: nothing is opened or said on the next one
        page.run(`${view}.close(false); ${view}.want = 9`); page.left(true);
        await load(0);
        page.run(`${view}.want = 120`);
        await load(0);
        assert.deepEqual([side.hidden, page.notes.length, page.run(`${view}.want`)], [true, 0, null]);
        page.left(false);
    });

    test(`${key} page: the search takes the number of a submission, which comes first and is shown`, async () => {
        const page = openPage(key), all = [{ id: 15, name: 'Ada', visits: 1, date: '2026-12-02 09:00:01', question_answers: [] }, { id: 7, name: 'Ben', visits: 15, date: '2026-12-02 09:00:02', question_answers: [] }, { id: 150, name: 'Cho', visits: 1, date: '2026-12-02 09:00:03', question_answers: [] }].reverse();
        const done = page.load(); page.calls[0].answer({ success: true, feedback: all }); await done;
        assert.ok(!page.table().includes('Feedback 1'), 'today as before');
        page.type('15');
        assert.deepEqual(rowsOf(page, key), [15, 7], 'its number first, then the texts with 15');
        assert.equal(page.table().match(/Feedback 15\b/g).length, 1);
        assert.match(page.el(`${key}-table-body`).innerHTML, /title="Feedback 15, 0?2 Dec 2026, 0?9:00:01 am"/i);
        for (const typed of ['sign off 15', 'Sign Off 15', 'feedback 15', 'submission 15', 'number 15', 'no. 15', '#15', ' 15 ', 'signoff 015', 'sign-off 15', 'feedback no 15', 'id 15', 'sign off #15']) { page.type(typed); assert.equal(rowsOf(page, key)[0], 15, typed); }
        for (const typed of ['sign off 16', 'walk 15', '15 a', '0', '#']) { page.type(typed); assert.ok(!page.table().includes('Feedback 15'), typed); }
        page.run(`document.getElementById('${key}-filter-visits').value = '3'`);
        page.type('15');
        assert.deepEqual(rowsOf(page, key), [], 'the other filters count for the number too');
    });

    test(`${key} page: before the first answer it says Loading, also while somebody types in the search`, async () => {
        const page = openPage(key);
        const done = page.load();
        for (const word of ['', 'walk', '']) { page.type(word); assert.deepEqual([page.table(), page.info()], ['Loading the list', 'Loading'], `"${word}" typed`); }
        page.type('walk');
        page.calls[0].answer({ success: true, feedback: some });
        await done;
        assert.match(page.table(), /Ada/);
        assert.equal(page.info(), 'Showing 1 to 1 of 1');
    });

    test(`${key} page: a load that failed says so until a load works, and never shows the rows of an older load`, async () => {
        const page = openPage(key);
        let done = page.load(); page.calls[0].answer({ success: true, feedback: some }); await done;
        for (const [how, words] of [[(call) => call.answer({ success: false, error: 'The database did not give the whole list' }, 500), /The database did not give the whole list\. Try again/],
            [(call) => call.fail(), /the server does not answer\. Try again/], [(call) => call.answer({ success: true }), /the server answered with status 200\. Try again/]]) {
            done = page.load(); how(page.calls.at(-1)); await done;
            for (const word of ['', 'walk', 'nobody', '']) {
                page.type(word);
                assert.match(page.table(), words);
                assert.doesNotMatch(page.table(), /Ada|No submission|No feedback|No archived/);
                assert.equal(page.info(), 'Not loaded');
            }
        }
        done = page.load(); page.calls.at(-1).answer({ success: true, feedback: [] }); await done;
        assert.match(page.table(), /^No(thing is archived| feedback) yet/, 'read, and there is none');
        assert.equal(page.info(), 'Nothing to show');
    });

    test(`${key} page: a second load says that the rows are of the last one, and the newest load wins`, async () => {
        const page = openPage(key);
        const first = page.load(); page.calls[0].answer({ success: true, feedback: some }); await first;
        const slow = page.load(), fast = page.load();
        assert.match(page.note(), /from the last load/);
        assert.match(page.table(), /Ada/);
        page.type('nobody');
        assert.deepEqual([page.table(), page.info()], ['Loading the list', 'Loading'], 'nothing in the last load matches: the new one may');
        page.type('');
        page.calls[2].answer({ success: true, feedback: [{ ...some[0], name: 'Grace' }] }); await fast;
        assert.equal(page.note(), '');
        page.calls[1].answer({ success: false, error: 'late' }, 500); await slow;
        assert.match(page.table(), /Grace/);
    });

    test(`${key} page: what a delete said stays while the list loads again, and the deleted submission does not come back`, async () => {
        const page = openPage(key), two = [...some, { ...some[0], id: 2, name: 'Grace' }], photo = '1 photo could not be deleted: photos/raw/visitor_2.png';
        let done = page.load(); page.calls[0].answer({ success: true, feedback: two }); await done;
        done = page.load();
        page.run(`${key}View.deleted(2, '${photo}')`);
        const result = `Deleted the submission of Grace. ${photo}`;
        assert.deepEqual([page.said(), page.note() !== ''], [result, true]);
        page.calls[1].answer({ success: true, feedback: two }); await done; // read before the delete
        assert.deepEqual([page.said(), page.note(), /Grace/.test(page.table()), page.info()], [result, '', false, 'Showing 1 to 1 of 1']);
        done = page.load(); page.calls[2].answer({ success: false }, 500); await done;
        assert.equal(page.said(), result, 'the name of the photo stands nowhere else');
    });

    test(`${key} page: the list comes again and the reader stays on the page, or on the last one that is left`, async () => {
        const page = openPage(key), many = (n) => Array.from({ length: n }, (_, i) => ({ ...some[0], id: i + 1, name: `V${i + 1}.` })), at = key === 'feedback' ? 'feedbackCurrentPage' : 'archiveCurrentPage';
        let done = page.load(); page.calls[0].answer({ success: true, feedback: many(60) }); await done;
        assert.equal(page.info(), 'Showing 1 to 25 of 60');
        for (const [left, info] of [[60, 'Showing 51 to 60 of 60'], [30, 'Showing 26 to 30 of 30'], [3, 'Showing 1 to 3 of 3'], [0, 'Nothing to show']]) {
            page.run(`${at} = 3`);
            done = page.load(); page.calls.at(-1).answer({ success: true, feedback: many(left) }); await done;
            assert.equal(page.info(), info);
        }
        page.run(`${at} = 3`); page.type('');
        assert.equal(page.run(at), 1, 'a new search still begins on page 1');
    });

    test(`${key} page: after Try again, and after a slow answer, the keyboard is still in the list or in the open panel`, async () => {
        const page = openPage(key), body = page.el(`${key}-table-body`), doc = page.run('document'), focused = [];
        const thing = (name, more) => ({ name, focus: () => { focused.push(name); doc.activeElement = more?.stays; }, closest: () => null, ...more });
        const again = thing('Try again'), row = (id) => thing(`row ${id}`, { dataset: { feedbackId: String(id) }, closest() { return this; } });
        body.contains = (one) => [again, two, first].includes(one); const two = row(2), first = row(1);
        body.querySelector = () => first; doc.querySelector = (q) => (/"2"/.test(q) ? two : null);
        for (const [on, want] of [[again, ['row 1']], [two, ['row 2']], [thing('search box'), []], [null, []]]) {
            focused.length = 0; doc.activeElement = on;
            const done = page.load(); page.calls.at(-1).answer({ success: true, feedback: some }); await done;
            assert.deepEqual(focused, want, on?.name);
        }
    });

    test(`${key} page: Try again on a table without rows goes away while the list loads, and the keyboard comes back to the list`, async () => {
        const page = openPage(key), body = page.el(`${key}-table-body`), doc = page.run('document'), again = {}, row = { focus: () => { doc.activeElement = row; } };
        doc.body = {}; body.contains = (one) => one === again; body.querySelector = () => row;
        for (const [moved, end] of [[doc.body, row], [again.other = {}, again.other]]) {
            let done = page.load(); page.calls.at(-1).answer({ success: false }, 500); await done;
            doc.activeElement = again; done = page.load();
            doc.activeElement = moved; // the button is gone, or the person went on to something else
            page.calls.at(-1).answer({ success: true, feedback: some }); await done;
            assert.equal(doc.activeElement, end);
        }
    });

    test(`${key} page: opened emails are closed by a new load`, async () => {
        const page = openPage(key), map = key === 'feedback' ? 'decryptedEmailMap' : 'decryptedArchiveEmailMap';
        page.run(`${map} = { 1: 'ada@example.com' }`);
        const done = page.load(); page.calls[0].answer({ success: true, feedback: some }); await done;
        assert.equal(page.run(`Object.keys(${map}).length`), 0);
    });

    test(`${key} page: a rating stands there as a rating and never as typed feedback, and says when it is not sure`, async () => {
        const side = { hidden: true, innerHTML: '', contains: () => false, querySelector: () => ({ scrollTop: 0 }) }, page = openPage(key, side);
        page.run("escapeHtmlSafe = (text) => String(text).split('<').join('&lt;')");
        const words = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const [rate, text, topic, old] = ['rating', 'text', 'choice', null].map((question_type) => (answer_value) => ({ question_text: 'Q', question_type, answer_value, option_label: null }));
        const show = async (question_answers, rating_sure) => {
            const done = page.load();
            page.calls.at(-1).answer({ success: true, feedback: [{ ...some[0], question_answers, rating_sure }] }); await done;
            page.run(`${key}View.open(1)`);
            const [typed, answers] = [/Typed feedback<\/h4>([^]*?)<\/section>/, /Questions and answers<\/h4>([^]*?)<\/section>/].map((part) => words(part.exec(side.innerHTML)[1]));
            const [, why, cell] = /col-typed"( title="An older kiosk page [^"]*")?>([^]*?)<\/td>/.exec(page.el(`${key}-table-body`).innerHTML);
            return { row: words(cell), why: Boolean(why), typed, answers };
        };
        for (const [answers, sure, row, typed] of [
            // the panel says what was typed under Typed feedback, and everything else under its question
            [[rate('4')], 1, 'Rated 4 of 5 1 answer', 'No typed feedback'],
            [[text('4')], 1, '4 1 answer', '4'], // a visitor typed it
            [[rate('1'), text('Fun')], 1, 'Fun 2 answers, rated 1 of 5', 'Fun'],
            [[rate('4'), topic('Energy')], 1, 'Energy 2 answers, rated 4 of 5', 'No typed feedback'],
            [[topic('Energy')], 1, 'Energy 1 answer', 'No typed feedback'],
            [[text(' '), topic('Energy')], 1, 'Energy 2 answers', 'No typed feedback'],
            [[text('Fun'), topic('Energy')], 1, 'Fun 2 answers', 'Fun'],
            [[rate('5'), rate('2')], 1, 'Lowest rating 2 of 5 2 answers', 'No typed feedback'],
            [[rate('5'), rate('2'), text('Fun')], 1, 'Fun 3 answers, lowest rating 2 of 5', 'Fun'],
            [[rate('7')], 1, 'Rated 7 1 answer', 'No typed feedback'], // the kiosk has no such button: no end of a scale is made up
            [[rate('4<b>')], 1, 'Rated 4&lt;b> 1 answer', 'No typed feedback'],
            [[rate('4<b>'), text('Fun')], 1, 'Fun 2 answers, rated 4&lt;b>', 'Fun'],
            [[rate('7'), rate('2')], 1, '2 ratings 2 answers', 'No typed feedback'],
            [[old('4')], 1, '4 1 answer', 'No typed feedback'], // nothing says that it is a rating
            [[rate('')], 1, 'No typed feedback 1 answer', 'No typed feedback'],
            [[], 0, 'No typed feedback', 'No typed feedback'],
            [[rate('4')], 0, 'Rated 4 of 5? 1 answer', 'No typed feedback'],
            [[rate('4'), rate('2')], 0, 'Lowest rating 2 of 5? 2 answers', 'No typed feedback'],
            [[rate('7'), rate('2')], 0, '2 ratings 2 answers', 'No typed feedback'],
            [[rate('1'), text('Fun')], 0, 'Fun 2 answers, rated 1 of 5?', 'Fun']
        ]) {
            const seen = await show(answers, sure);
            assert.deepEqual([seen.row, seen.typed, /not sure/.test(seen.answers), seen.why], [row, typed, !sure && answers.some((one) => one.question_type === 'rating'), /\?/.test(row)], JSON.stringify(answers));
        }
        assert.equal((await show([rate('1'), text('Fun')], 1)).answers, 'Q Rated 1 of 5 Q Fun');
        assert.equal((await show([rate('1'), text('Fun')], 0)).answers, 'Q Rated 1 of 5 (not sure) An older kiosk page could send the rating of the visitor before, and nothing shows that this sign off came from a newer page. Q Fun');
        assert.equal((await show([rate('4<b>')], 1)).answers, 'Q Rated 4&lt;b>');
        assert.equal((await show([rate(''), rate(' ')], 0)).answers, 'Q No answer Q No answer');
        // a server that says nothing about it, or something else than yes
        for (const sure of [undefined, null, 0, '0', '', 'yes']) assert.equal((await show([rate('4')], sure)).row, 'Rated 4 of 5? 1 answer', String(sure));
    });

    test(`${key} page: the search finds a rating as the list says it, and a number finds what it always found`, async () => {
        const page = openPage(key), [rate, text] = ['rating', 'text'].map((question_type) => (answer_value) => ({ question_text: 'Q', question_type, answer_value, option_label: null }));
        const feedback = [['Ada', 1, rate('1')], ['Ben', 0, rate('1'), text('Fun')], ['Cy', 0, rate('5'), rate('2')], ['Dee', 1, text('5')], ['Eve', 1, rate('10')], ['Ted', 1, text('Nothing')], ['Fay', 1, rate('7'), rate('2')]]
            .map(([name, rating_sure, ...question_answers], i) => ({ id: 101 + i, name, rating_sure, question_answers, pledge: '', date: '2026-12-02 08:00:00' }));
        const done = page.load(); page.calls.at(-1).answer({ success: true, feedback }); await done;
        for (const [word, names] of [
            ['rated 1', 'Ada Ben'], ['Rated 1 of 5', 'Ada Ben'], ['1 of 5', 'Ada Ben'], ['Rated 1 of 5?', 'Ben'], ['rated 1?', 'Ben'], ['rated 10', 'Eve'], ['rated 5', ''], ['rated', 'Ada Ben Eve'],
            ['Lowest rating 2 of 5?', 'Cy'], ['lowest', 'Cy'], ['2 ratings', 'Fay'],
            ['ted', 'Ted'], ['rat', ''], ['nothing?', ''], ['fun', 'Ben'], // a part of a word is no rating
            ['5', 'Cy Dee'], ['10', 'Eve'], ['7', 'Fay'], ['5?', ''], ['1 5', ''], ['3', '']
        ]) {
            page.type(word);
            assert.equal([...page.el(`${key}-table-body`).innerHTML.matchAll(/<b title="([^"]+)">/g)].map((one) => one[1]).join(' '), names, word);
        }
    });
}

test('"of 5" is the end of the buttons on the page of the visitor', () => {
    const buttons = /\[([\d, ]+)\]\.map\(star/.exec(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'feedback', 'js', 'questions.js'), 'utf8'))[1].split(',').map(Number);
    const page = openPage('feedback'), says = (value) => page.run(`submissionRated('${value}')`);
    assert.deepEqual(buttons.map(says), buttons.map((value) => `${value} of ${buttons.at(-1)}`));
    assert.deepEqual([buttons[0] - 1, buttons.at(-1) + 1].map(says), [String(buttons[0] - 1), String(buttons.at(-1) + 1)]);
});
// <Jun Kai end>
