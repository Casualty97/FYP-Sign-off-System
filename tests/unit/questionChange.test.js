// Owner: Role 3, Jun Kai.
// Unit tests for a changed question (backend/features/admin/questionChange.js, the sign off in feedback/routes.js and the
// Edit card in frontend/admin/js/questions.js): an old answer keeps the question it was given to. The real routes run on a
// small table in memory. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create, request } = require('./helpers/kioskRoutes');

const ADMIN = { user: { id: 1, username: 'mei', role: 'system_admin' } };
const table = { questions: [], options: [], answers: [], role: 'system_admin', fail: null, between: null, log: [] };
const byId = (id) => table.questions.find((q) => q.id === Number(id));
// what the database says to a statement of the question routes and of the sign off
function answer(sql, p) {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (table.fail && table.fail.test(s)) return Object.assign(new Error('told to fail'), { code: 'ER_X' });
    if (/^SELECT \* FROM admin_users WHERE username/.test(s)) return [{ id: 1, username: p[0], role: table.role }];
    if (/questions|question_options|feedback_answers/.test(s)) table.log.push(s);
    if (/^SELECT \* FROM questions WHERE id = \?/.test(s)) return byId(p[0]) ? [{ ...byId(p[0]) }] : [];
    const answered = (id) => table.answers.filter((a) => id === undefined || a.question_id === Number(id)).length;
    if (/^SELECT q\.\*, EXISTS .*feedback_answers.* FOR UPDATE$/.test(s) && table.between) table.between(); // what somebody else saved while this waited for the row
    if (/^SELECT q\.\*, EXISTS .*feedback_answers.* FOR UPDATE$/.test(s)) return byId(p[0]) ? [{ ...byId(p[0]), answered: answered(/WHERE question_id = q\.id/.test(s) ? p[0] : undefined) ? 1 : 0 }] : [];
    if (/^SELECT id, question_type FROM questions/.test(s)) return table.questions.filter((q) => !/is_active = 1/.test(s) || q.is_active).map((q) => ({ ...q }));
    const insert = /^INSERT INTO questions \(([^)]*)\)/.exec(s);
    if (insert) {
        const id = Math.max(0, ...table.questions.map((q) => q.id)) + 1;
        table.questions.push({ id, ...Object.fromEntries(insert[1].split(', ').map((name, i) => [name, p[i]])) });
        return { insertId: id, affectedRows: 1 };
    }
    const copy = /^INSERT INTO question_options \((.*?)\) SELECT (.*?) FROM question_options WHERE question_id = \?( ORDER BY id)?$/.exec(s);
    if (copy) { // rows without an order come in any order
        const from = table.options.filter((o) => o.question_id === p[1]).sort((a, b) => (copy[3] ? a.id - b.id : b.id - a.id)), names = copy[1].split(', ');
        table.options.push(...from.map((o, i) => ({ id: 100 * p[0] + i, ...Object.fromEntries(copy[2].split(', ').map((column, at) => [names[at], column === '?' ? p[0] : o[column]])) })));
        return { affectedRows: from.length };
    }
    if (/^INSERT INTO feedback_answers/.test(s)) { table.answers.push({ question_id: p[1], answer_value: p[2] }); return { insertId: 1, affectedRows: 1 }; }
    if (/^UPDATE questions SET is_active = 0/.test(s)) { byId(p[0]).is_active = 0; return { affectedRows: 1 }; }
    const update = /^UPDATE questions SET (.*) WHERE id = \?$/.exec(s);
    if (update) { update[1].split(', ').forEach((part, i) => { byId(p[p.length - 1])[part.split(' ')[0]] = p[i]; }); return { affectedRows: 1 }; }
    if (/^DELETE FROM questions WHERE id/.test(s)) { table.questions = table.questions.filter((q) => q.id !== Number(p[0])); return { affectedRows: 1 }; }
    return undefined;
}

const kiosk = create({ answer });
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(() => kiosk.remove());
const errors = [];
for (const say of ['log', 'debug']) console[say] = () => {};
console.error = (...words) => errors.push(words);

const OLD = 'Would you come back?', NEW = 'Was anything broken today?';
test.beforeEach(() => {
    Object.assign(table, { role: 'system_admin', fail: null, between: null, log: [], answers: [{ question_id: 7, answer_value: 'Yes, definitely' }, { question_id: 8, answer_value: 'The wall' }] });
    table.questions = [
        { id: 7, question_text: OLD, question_type: 'text', display_order: 2, is_required: 1, is_active: 1 },
        { id: 8, question_text: 'Which part did you like?', question_type: 'choice', display_order: 3, is_required: 0, is_active: 1 }
    ];
    table.options = [{ id: 41, question_id: 8, option_label: 'The wall', display_order: 1 }, { id: 42, question_id: 8, option_label: 'The games', display_order: 1 }];
});
const fields = ({ question_text, display_order, is_required, is_active }) => ({ question_text, display_order, is_required, is_active });
const seenOf = (id) => fields(byId(id));
const put = async (id, change, seen = seenOf(id), session = ADMIN) => request(kiosk, 'PUT', `/api/admin/questions/${id}`, { body: { ...fields(byId(id) || {}), ...change, seen }, session });
const remove = (id, seen) => request(kiosk, 'DELETE', `/api/admin/questions/${id}`, { body: { seen }, session: ADMIN });
const line = (id) => { const q = byId(id); return q && [q.question_text, q.question_type, q.display_order, Number(q.is_required), Number(q.is_active)]; };

test('new words are a new question, and the old one keeps its words, its answers and is turned off', async () => {
    const { status, body } = await put(7, { question_text: `  ${NEW} ` });
    assert.deepEqual([status, body.success, body.replaced, body.questionId, body.changes], [200, true, true, 9, 1]);
    assert.deepEqual(line(7), [OLD, 'text', 2, 1, 0]);
    assert.deepEqual(line(9), [NEW, 'text', 2, 1, 1], 'the place, the type and Required of the old one');
    assert.deepEqual(table.answers.map((a) => a.question_id), [7, 8], 'no answer moves');
    assert.ok(table.log.some((s) => /FROM questions WHERE id = \? FOR UPDATE$/.test(s)), 'a second save at the same moment waits');
});

test('it is a new question too when nobody has answered yet, because a visitor can have the form open', async () => {
    table.answers = [];
    assert.equal((await put(7, { question_text: NEW })).body.replaced, true);
    assert.deepEqual([line(7)[0], line(7)[4]], [OLD, 0]);
});

test('the new question of a choice has a copy of the options, and the old options stay', async () => {
    const { body } = await put(8, { question_text: 'Which part was boring?', display_order: 5, is_required: 1 });
    assert.deepEqual(line(body.questionId), ['Which part was boring?', 'choice', 5, 1, 1]);
    const labels = (id) => table.options.filter((o) => o.question_id === id).sort((a, b) => a.display_order - b.display_order || a.id - b.id).map((o) => `${o.display_order} ${o.option_label}`);
    assert.deepEqual(labels(body.questionId), ['1 The wall', '1 The games'], 'two options with the same number stay in their place');
    assert.deepEqual(labels(8), ['1 The wall', '1 The games']);
});

test('the same question in better words changes the words of the row, only when the page says so', async () => {
    const { body } = await put(7, { question_text: 'Would you come back again?', same_question: true });
    assert.deepEqual([body.replaced, body.reworded, body.questionId, table.questions.length, line(7)[0], line(7)[4]], [false, true, 7, 2, 'Would you come back again?', 1]);
    for (const same_question of ['true', 1, 'false', {}, null]) {
        const before = table.questions.length;
        assert.equal((await put(8, { question_text: `Other words ${before}`, same_question })).body.replaced, true, JSON.stringify(same_question));
        byId(8).is_active = 1;
    }
});

test('the order, Required and Active change in place, and so does a space more', async () => {
    const { body } = await put(7, { question_text: 'Would  you\ncome back? ', display_order: 9, is_required: 0, is_active: 0 });
    assert.deepEqual([body.replaced, body.reworded, table.questions.length], [false, false, 2]);
    assert.deepEqual(line(7).slice(1), ['text', 9, 0, 0]);
    assert.equal((await put(7, { question_text: 'would you come back?' })).body.replaced, true, 'another letter is another wording');
});

test('the type and the options of a question are not changed, and nobody is told that they were', async () => {
    for (const change of [{ question_type: 'rating' }, { options: [{ option_label: 'Yes' }] }, { question_type: 'rating', question_text: NEW }]) {
        const { status, body } = await put(7, change);
        assert.deepEqual([status, body.success, /type and the options/.test(body.error), table.questions.length], [400, false, true, 2]);
    }
    assert.equal((await put(7, { question_type: 'text' })).status, 200, 'the type that it has');
    for (const question_text of ['', '  \n ', undefined, null, 5]) assert.equal((await put(7, { question_text })).status, 400);
    assert.deepEqual(line(7), [OLD, 'text', 2, 1, 1]);
});

test('an older page changes and deletes nothing, and hears what is saved now', async () => {
    const seen = seenOf(7);
    assert.equal((await put(7, { is_required: 0 })).status, 200); // the first admin
    for (const later of [await put(7, { question_text: NEW }, seen), await put(7, { question_text: NEW, same_question: true }, seen), await remove(7, seen)]) {
        assert.deepEqual([later.status, later.body.success, later.body.now], [409, false, { question_text: OLD, display_order: 2, is_required: false, is_active: true }]);
    }
    for (const [key, value] of [['question_text', 'x'], ['display_order', 1], ['is_active', 0]]) assert.equal((await put(7, {}, { ...seenOf(7), [key]: value })).status, 409, key);
    for (const nothing of [null, 'older', 0]) {
        assert.match((await put(7, { question_text: NEW }, nothing)).body.error, /older than the last update/);
        assert.equal((await remove(7, nothing)).status, 409);
    }
    assert.deepEqual([line(7), table.questions.length], [[OLD, 'text', 2, 0, 1], 2]);
});

test('two admins who reword the same question make one new one, and the second is told', async () => {
    const seen = seenOf(7);
    const both = [await put(7, { question_text: NEW }, seen), await put(7, { question_text: 'Third words' }, seen)];
    assert.deepEqual([both.map((r) => r.status), table.questions.length, both[1].body.now.is_active], [[200, 409], 3, false]);
});

test('a question that is gone is not saved and not called saved', async () => {
    const seen = seenOf(7);
    table.answers = [];
    assert.equal((await remove(7, seen)).status, 200);
    for (const later of [await put(7, { question_text: NEW }, seen), await remove(7, seen)]) assert.deepEqual([later.status, later.body.success], [404, false]);
    assert.equal(table.questions.length, 1);
});

test('what somebody else does just before the Delete is not deleted with it', async () => {
    table.answers = [];
    const seen = seenOf(7), before = kiosk.rollbacks;
    table.between = () => { byId(7).question_text = 'Would you visit us again?'; }; // a colleague saves
    const late = await remove(7, seen);
    assert.deepEqual([late.status, late.body.success, late.body.now.question_text, line(7)[0]], [409, false, 'Would you visit us again?', 'Would you visit us again?']);
    table.between = () => { table.answers.push({ question_id: 7, answer_value: 'Yes' }); }; // a visitor signs off
    const answered = await remove(7, seenOf(7));
    assert.deepEqual([answered.status, line(7)[4], table.answers.length], [200, 0, 1]);
    assert.match(answered.body.message, /deactivated/, 'the page says that it is only turned off');
    assert.equal(answered.body.turnedOff, true, 'the audit log says it too');
    // the same when it had answers before, which was the way without a second look
    byId(7).is_active = 1;
    const words = seenOf(7);
    table.between = () => { byId(7).question_text = NEW; };
    const other = await remove(7, words);
    assert.deepEqual([other.status, other.body.now.question_text, line(7)[4]], [409, NEW, 1], 'one of the two is told');
    assert.equal(kiosk.rollbacks - before, 2);
    table.between = null;
    table.answers = [{ question_id: 8, answer_value: 'The wall' }]; // an answer to another question keeps nobody
    const gone = await remove(7, seenOf(7));
    assert.deepEqual([gone.status, gone.body.turnedOff, byId(7)], [200, undefined, undefined]);
});

test('a save that fails in the middle is rolled back and says so', async () => {
    for (const step of [/^SELECT \* FROM questions/, /^INSERT INTO questions/, /^INSERT INTO question_options/, /^UPDATE questions SET is_active = 0/]) {
        const before = [kiosk.commits, kiosk.rollbacks];
        table.fail = step;
        const { status, body } = await put(8, { question_text: NEW });
        assert.deepEqual([status, body.success, kiosk.commits - before[0], kiosk.rollbacks - before[1]], [500, false, 0, 1], String(step));
        table.fail = null;
    }
    const { answers } = table;
    for (const [step, given] of [[/^SELECT q\.\*/, []], [/^DELETE FROM question_options/, []], [/^DELETE FROM questions/, []], [/^UPDATE questions SET is_active = 0/, answers]]) { // the steps of a Delete
        Object.assign(table, { fail: step, answers: given });
        const before = [kiosk.commits, kiosk.rollbacks];
        assert.equal((await remove(7, seenOf(7))).status, 500, 'could not be read is not "gone"');
        assert.deepEqual([kiosk.commits - before[0], kiosk.rollbacks - before[1]], [0, 1], `nothing stays locked: ${step}`);
    }
    table.fail = null;
    table.role = 'IT_staff';
    assert.equal((await put(7, { question_text: NEW })).status, 403, 'an account that was lowered since the sign in');
    assert.deepEqual(line(7), [OLD, 'text', 2, 1, 1]);
});

test('only a fault of the database is printed, and a save or a Delete that may have worked is not called failed', async (t) => {
    errors.length = 0;
    await put(7, { question_type: 'rating' });
    await put(7, { question_text: NEW }, { ...seenOf(7), is_active: 0 });
    await remove(7, null);
    assert.equal(errors.length, 0, 'a refusal is no fault');
    table.fail = /^UPDATE questions/;
    assert.equal((await put(7, { display_order: 4 })).body.error, 'Database error: told to fail');
    assert.equal(errors.length, 1);
    table.fail = null;
    const told = {};
    require('../../backend/features/admin/questionChange').answerNo({ status: (code) => ({ json: (body) => Object.assign(told, body, { code }) }) }, Object.assign(new Error('Connection lost'), { commitUnknown: true }));
    assert.deepEqual([told.code, told.error], [500, 'It is not known whether this was saved. Load the page again to see.']);
    t.mock.method(require('../../backend/core/db'), 'withTransaction', (work, done) => done(Object.assign(new Error('Connection lost'), { commitUnknown: true })));
    const { body } = await remove(7, seenOf(7));
    assert.deepEqual([body.error, body.unknown], ['It is not known whether this was deleted. Load the page again to see.', true]);
    const added = await request(kiosk, 'POST', '/api/admin/questions', { body: { question_text: 'New?', question_type: 'text' }, session: ADMIN });
    assert.deepEqual([added.status, added.body.error, added.body.unknown], [500, 'It is not known whether this was added. Load the page again to see.', true]);
});

test('a form that was open during the change signs off, and its answers stand under the question on its screen', async () => {
    const { body } = await put(7, { question_text: NEW });
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const signOff = (answers) => request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { device: 'kiosk', theme: 'nature', retention: 'longterm', userData: { name: 'Mei Lin', email: 'mei@example.test', pledge: preset.text, pledgePresetIds: [preset.id], pledgeTopics: [preset.topic], photoSkipped: true, answers } } });
    table.answers = [];
    table.log = [];
    const old = await signOff({ 7: 'Yes, I would love to', 8: 'The games' });
    assert.deepEqual([old.status, table.answers], [200, [{ question_id: 7, answer_value: 'Yes, I would love to' }, { question_id: 8, answer_value: 'The games' }]]);
    assert.ok(table.log.some((s) => /^SELECT id, question_type FROM questions LOCK IN SHARE MODE$/.test(s)), 'a Delete waits until the answers are saved');
    table.answers = [];
    assert.equal((await signOff({ [body.questionId]: 'No', 99: 'a question that is not there' })).status, 200);
    assert.deepEqual(table.answers, [{ question_id: body.questionId, answer_value: 'No' }]);
});

// ---------------------------------------------------------------- the Edit card
const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/questions.js'), 'utf8').replace(/\r\n/g, '\n');
const one = (name) => new RegExp(`const ${name} = [\\s\\S]*?;( //[^\\n]*)?\\n`).exec(source)[0];
const pick = (name) => { const found = new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`).exec(source); assert.ok(found, name); return found[0]; };
// the page code on stand ins for the few parts it reads; server: the list the page loads next, reply: the answer to a save
function editCard(saved) {
    const parts = {};
    const part = (id) => (parts[id] = parts[id] || { id, hidden: true, checked: false, value: '', style: {}, dataset: id === 'edit-question-form' ? { questionId: '7' } : {}, isConnected: true, textContent: '', focus() {}, scrollIntoView() {}, setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; } });
    Object.defineProperty(part('edit-wording-new'), 'checked', { get: () => !part('edit-wording-same').checked, set: (on) => { if (on) part('edit-wording-same').checked = false; } }); // two radios
    const page = vm.createContext({
        document: { getElementById: (id) => (id === 'edit-question-form' && !page.open ? null : part(id)) }, sessionStorage: { getItem: () => 'mei' }, console: { error() {} },
        open: true, sent: [], told: [], loads: 0, previews: 0, part, window: { questionsDataMap: new Map([[7, saved]]) },
        renderQuestionPreview() { page.previews++; }, closeEditQuestionModal() { page.open = false; }, setQuestionStatus: (type, text) => page.told.push([type, text]),
        loadQuestionManagementData: async () => { page.loads++; if (page.during) page.during(); return !page.unread; },
        fetch: async (url, options) => { page.sent.push(JSON.parse(options.body)); await page.wait; return { status: page.reply.status || 200, json: async () => page.reply }; }
    });
    vm.runInContext([/const questionSeen = .*\nlet questionEditSeen = null;/.exec(source)[0], ...['questionsSaving', 'questionCardIsOpen', 'questionEditValues', 'questionNews', 'QUESTION_NOTE'].map(one), ...['questionEditIsDirty', 'fillQuestionEdit', 'sameQuestionField', 'showWordingChoice', 'questionChangedMeanwhile', 'showQuestionCardHint', 'handleEditQuestion'].map(pick)].join('\n'), page);
    page.saved = saved;
    vm.runInContext('questionEditSeen = questionSeen(saved); fillQuestionEdit(questionEditSeen);', page);
    page.type = (text) => { part('edit-question-text').value = text; page.showWordingChoice(); };
    page.values = () => plain(vm.runInContext('questionEditValues()', page));
    page.save = () => page.handleEditQuestion({ preventDefault() {}, target: part('edit-question-form') }, 7);
    return page;
}
const SAVED = { id: 7, question_text: OLD, display_order: 2, is_required: 1, is_active: 1 };
const plain = (value) => JSON.parse(JSON.stringify(value)); // from the page's own world

test('the choice stands on the card as soon as the words differ, and the default keeps the old answers', async () => {
    const page = editCard(SAVED), choice = page.part('edit-question-wording'), note = page.part('edit-question-note');
    const shown = () => [choice.hidden, note.textContent, page.questionEditIsDirty()], ask = 'You changed the text. How should it be saved?';
    assert.deepEqual(shown(), [true, '', false]);
    page.type(`${OLD} `);
    assert.deepEqual(shown(), [true, '', true], 'a space is typed work too, but no other wording');
    page.type(NEW);
    assert.deepEqual(shown(), [false, ask, true]);
    note.textContent = 'read out once';
    page.type(`${NEW}?`);
    assert.equal(note.textContent, 'read out once', 'a screen reader does not hear it again with every letter');
    page.part('edit-wording-same').checked = true;
    page.type(OLD);
    assert.deepEqual(shown(), [true, 'When you change the text, you choose here what happens to the answers given so far.', false]);
    page.type(NEW);
    assert.deepEqual([choice.hidden, page.part('edit-wording-new').checked], [false, true], 'the next new text starts at the first choice');
    for (const [id, key, value] of [['edit-display-order', 'value', '3'], ['edit-is-required', 'value', '0'], ['edit-is-active', 'checked', false]]) {
        const other = editCard(SAVED);
        other.part(id)[key] = value;
        assert.equal(other.questionEditIsDirty(), true, id);
    }
    page.reply = { success: true, replaced: true };
    await page.save();
    assert.deepEqual(plain(page.sent), [{ question_text: NEW, display_order: 2, is_required: true, is_active: true, same_question: false, seen: { question_text: OLD, display_order: 2, is_required: true, is_active: true } }]);
    assert.deepEqual(plain(page.told), [['success', 'Saved as a new question. The old one is turned off and keeps its answers. Tablets show it after their page is loaded again.']]);
});

test('the second choice is sent only while it is on the card, and each save says what it did', async () => {
    const page = editCard(SAVED);
    page.type('Would you come back again?');
    page.part('edit-wording-same').checked = true;
    page.reply = { success: true, replaced: false };
    await page.save();
    page.open = true;
    page.type(OLD);
    page.part('edit-display-order').value = '4';
    await page.save();
    assert.deepEqual(page.sent.map((s) => [s.same_question, s.display_order]), [[true, 2], [false, 4]]);
    page.open = true;
    page.type(NEW);
    page.part('edit-wording-same').checked = false;
    page.part('edit-is-active').checked = false;
    page.reply = { success: true, replaced: true };
    await page.save();
    assert.deepEqual(page.told.map((t) => t[1]), [
        'Question saved. The answers given so far show the new text too. Tablets show it after their page is loaded again.',
        'Question saved. Tablets show it after their page is loaded again.',
        'Saved as a new question. The old one is turned off and keeps its answers. The new question is turned off.'
    ]);
});

test('the card is drawn with the first choice picked, and it follows every key', () => {
    const page = editCard(SAVED), slot = {}, heard = [];
    for (const name of ['prepareQuestionsPage', 'editQuestion']) vm.runInContext(pick(name), page);
    Object.assign(page, { open: false, questionsPageReady: false, formatQuestionType: String, questionsEscape: String, questionCardBlocks: () => false });
    page.sessionStorage.getItem = () => 'system_admin';
    page.document.querySelector = () => ({ querySelector: () => slot, classList: { add() {} } });
    page.document.querySelectorAll = () => [];
    page.part('edit-question-text').setSelectionRange = () => {};
    page.editQuestion(7, OLD, 'text', 1, 2, 1, []);
    const radios = slot.innerHTML.match(/<input type="radio"[^>]*>/g);
    assert.deepEqual(radios.map((r) => [/id="([^"]*)"/.exec(r)[1], / checked/.test(r)]), [['edit-wording-new', true], ['edit-wording-same', false]]);
    assert.match(slot.innerHTML, /id="edit-question-wording"[^>]* role="radiogroup" aria-labelledby="edit-question-note" hidden>/);
    assert.match(slot.innerHTML, /id="edit-question-note"[^>]* aria-live="polite">/);
    const results = slot.innerHTML.split('id="edit-wording-').slice(1).map((part) => part.replace(/<[^>]*>/g, '|').replace(/[|\s]+/g, ' '));
    assert.match(results[0], /^new" checked> As a new question The answers given so far stay under the old text\. The old question is turned off\. /);
    assert.match(results[1], /^same"> As the same question in better words The answers given so far will show the new text too, and reports judge them by it\. /);
    page.part('questions-page').addEventListener = (type, listener) => { if (type === 'input') heard.push(listener); };
    page.open = true;
    page.prepareQuestionsPage();
    page.part('edit-question-text').value = NEW;
    heard.forEach((listener) => listener({ target: { getAttribute: () => null } }));
    assert.equal(page.part('edit-question-wording').hidden, false);
});

test('while a Save is on its way its card is locked: no second Save, no Cancel, no letter', async () => {
    const page = editCard(SAVED), listeners = [], form = page.part('edit-question-form');
    vm.runInContext(pick('prepareQuestionsPage'), page);
    Object.assign(page, { questionsPageReady: false });
    page.document.querySelectorAll = () => [];
    page.part('questions-page').addEventListener = (type, listener, capture) => { if (capture === true) listeners.push([type, listener]); };
    page.prepareQuestionsPage();
    const held = (type, more = {}, inside = form) => {
        const event = { type, target: { closest: (what) => (what === '#edit-question-form' ? inside : null) }, stopped: 0, preventDefault() { event.stopped++; }, stopPropagation() { event.stopped++; }, ...more };
        listeners.filter(([name]) => name === type).forEach(([, listener]) => listener(event));
        return event.stopped === 2;
    };
    const tries = () => [held('click'), held('mousedown'), held('keydown', { key: 'a' }), held('beforeinput')];
    assert.deepEqual(tries(), [false, false, false, false], 'before the Save');
    let go;
    page.wait = new Promise((resolve) => { go = resolve; });
    page.reply = { success: false, error: 'Database error: x' };
    const saving = page.save();
    assert.deepEqual([tries(), form['aria-busy'], page.questionEditIsDirty()], [[true, true, true, true], 'true', true], 'no other card takes its place either');
    assert.deepEqual([held('keydown', { key: 'Tab' }), held('click', {}, null)], [false, false], 'the keyboard can leave, and the rest of the page works');
    assert.deepEqual([held('keydown', { key: 'F5' }), held('keydown', { key: 'r', ctrlKey: true }), held('keydown', { key: 'c', metaKey: true })], [false, false, false], 'the page can be loaded again, and the text can be copied');
    assert.deepEqual([held('click', { ctrlKey: true }), held('beforeinput', { ctrlKey: true }), held('keydown', { key: 'F' })], [true, true, true], 'a click with Ctrl and a paste stay locked');
    page.showQuestionCardHint('edit-question-error', 'edit-question-text', 'Save or cancel the question you are editing before editing another question.');
    assert.match(page.part('edit-question-error').textContent, /^This question is still being saved\. Wait a moment, or load the page again \(F5\)/, 'Save and Cancel do nothing now');
    form.dataset.questionId = '8';
    assert.equal(held('click'), false, 'the card of another question is not locked');
    form.dataset.questionId = '7';
    go();
    await saving;
    assert.deepEqual([tries(), form['aria-busy'], page.questionEditIsDirty()], [[false, false, false, false], undefined, false]);
    assert.equal(page.part('edit-question-error').textContent, 'Database error: x');
    page.showQuestionCardHint('edit-question-error', 'edit-question-text', 'Save or cancel the question you are editing before editing another question.');
    assert.match(page.part('edit-question-error').textContent, /^Save or cancel/);
});

test('a slow answer never lands on the card of another question, and it is told all the same', async () => {
    const now = { question_text: OLD, display_order: 2, is_required: false, is_active: true };
    for (const [reply, told, leave] of [
        [{ status: 409, success: false, now }, `The change of "${OLD}" was not saved. This question was changed in the meantime: it is optional now.`, 'cancel'],
        [{ status: 409, success: false, now }, `The change of "${OLD}" was not saved. This question was changed in the meantime: it is optional now.`, 'other'],
        [{ status: 500, success: false, error: 'Database error: x' }, `Load this page again to see whether the change of "${OLD}" was saved. Database error: x`, 'other'],
        [{ success: true, replaced: true }, 'Saved as a new question. The old one is turned off and keeps its answers. Tablets show it after their page is loaded again.', 'other']
    ]) {
        const page = editCard(SAVED), form = page.part('edit-question-form');
        let go;
        page.wait = new Promise((resolve) => { go = resolve; });
        page.type(NEW);
        page.reply = reply;
        const saving = page.save();
        if (leave === 'cancel') page.open = false;
        else {
            form.dataset.questionId = '8';
            page.part('edit-question-text').value = 'typed for question 8';
        }
        page.part('edit-question-error').isConnected = false;
        go();
        await saving;
        assert.deepEqual([page.told.map((t) => t[1]), page.open, page.part('edit-question-text').value], [[told], leave === 'other', leave === 'other' ? 'typed for question 8' : NEW]);
        form.dataset.questionId = '7';
    }
});

test('a Save whose answer was lost is not made twice: the page finds the text in the list', async () => {
    const page = editCard(SAVED);
    page.type(NEW);
    page.during = () => { page.window.questionsDataMap = new Map([[7, { ...SAVED, is_active: 0 }], [9, { ...SAVED, id: 9, question_text: ` ${NEW}` }]]); };
    page.reply = { status: 409, success: false, now: { question_text: OLD, display_order: 2, is_required: true, is_active: false } };
    await page.save();
    assert.equal(page.part('edit-question-error').textContent, 'Nothing was saved. This question was changed in the meantime: it is turned off now and may have a new question in its place. Another question in the list has your text already, so press Cancel.');
    const again = async (change, list) => {
        const card = editCard(SAVED);
        change(card);
        card.during = () => { card.window.questionsDataMap = new Map(list.map((q) => [q.id, q])); };
        card.reply = page.reply;
        await card.save();
        return /has your text already/.test(card.part('edit-question-error').textContent);
    };
    const twin = { ...SAVED, id: 9, question_text: NEW }, off = { ...twin, is_active: 0 }, types = (card) => card.type(NEW), typesOff = (card) => { card.type(NEW); card.part('edit-is-active').checked = false; };
    assert.deepEqual([await again(types, [SAVED, off]), await again(typesOff, [SAVED, off])], [false, true], 'a question that is turned off is only the same as one that is saved turned off');
    assert.equal(await again((card) => { card.part('edit-is-required').value = '0'; }, [SAVED, { ...SAVED, id: 9 }]), false, 'the text was not changed');
    assert.equal(await again(types, [{ ...SAVED, question_text: NEW }]), false, 'the question itself is no other question');
    const lost = editCard(SAVED);
    lost.type(NEW);
    lost.unread = true;
    lost.reply = { success: true, replaced: true };
    await lost.save();
    assert.equal(lost.told.length, 0, 'the list could not be read, and that message stays');
});

test('somebody else was first: nothing typed is lost, what was not touched shows what is saved, and the page says what changed', async () => {
    const page = editCard(SAVED), now = { question_text: 'Will you visit us again?', display_order: 5, is_required: false, is_active: false };
    page.part('edit-display-order').value = '3';
    page.reply = { status: 409, success: false, error: 'x', now };
    page.during = () => { page.part('edit-question-text').value = 'typed while the list was loading'; };
    const previews = page.previews;
    await page.save();
    assert.deepEqual([page.values(), page.previews > previews], [{ ...now, question_text: 'typed while the list was loading', display_order: 3 }, true]);
    page.during = null;
    page.type(now.question_text);
    assert.equal(page.part('edit-question-error').textContent, 'Nothing was saved. This question was changed in the meantime: it says "Will you visit us again?" now, its display order is 5 now, it is optional now, it is turned off now and may have a new question in its place. Check the card and save again, or press Cancel to leave the question as it is now.');
    assert.deepEqual([page.loads, page.open, page.part('edit-question-wording').hidden], [1, true, true]);
    page.reply = { success: true, replaced: false };
    await page.save();
    assert.deepEqual(plain(page.sent[1]), { ...now, display_order: 3, same_question: false, seen: now }, 'the next save knows what is saved');
});

test('a question that was deleted meanwhile keeps the typed words on the card, and Cancel loads the list', async () => {
    const page = editCard(SAVED);
    page.type(NEW);
    page.reply = { status: 404, success: false, error: 'This question was deleted in the meantime, so nothing was saved.' };
    await page.save();
    assert.deepEqual([page.part('edit-question-error').textContent, page.part('edit-question-form').dataset.gone, page.part('edit-question-text').value, page.told.length], [page.reply.error, '1', NEW, 0]);
    // and when it goes away between the answer and the new list
    const late = editCard(SAVED);
    late.type(NEW);
    late.during = () => { late.open = false; };
    late.reply = { status: 409, success: false, now: { ...late.values(), question_text: 'x' } };
    await late.save();
    assert.deepEqual(plain(late.told), [['error', `The change of "${OLD}" was not saved. This question was changed in the meantime: it says "x" now.`]]);
});

test('a list that is loaded again keeps what was typed and still knows what the card was opened with', async () => {
    const page = editCard(SAVED), other = { ...SAVED, is_required: 0, display_order: 6 };
    vm.runInContext([pick('updateQuestionManagementTable'), 'function editQuestionById(id) { questionEditSeen = questionSeen(window.questionsDataMap.get(id)); document.getElementById("edit-question-wording").hidden = true; fillQuestionEdit(questionEditSeen); document.getElementById("edit-wording-same").checked = false; }'].join('\n'), page);
    Object.assign(page, { window: { questionsDataMap: new Map() }, questionRowHtml: () => '' });
    Object.assign(page.document, { activeElement: { blur() {} }, scrollingElement: { scrollTop: 0 } });
    page.part('edit-question-form').contains = () => true;
    page.updateQuestionManagementTable([other]);
    assert.deepEqual([page.values().display_order, page.values().is_required], [6, false], 'nothing typed: the card shows what is saved now');
    page.type(NEW);
    page.part('edit-wording-same').checked = true;
    page.updateQuestionManagementTable([{ ...other, is_required: 1 }]);
    assert.deepEqual([page.values().question_text, page.values().is_required, page.part('edit-question-wording').hidden, page.part('edit-wording-same').checked], [NEW, false, false, true]);
    page.reply = { status: 409, success: false, now: { ...page.values(), question_text: OLD, is_required: true } };
    await page.save();
    assert.equal(page.sent[0].seen.is_required, false, 'the save says what the card was opened with, so the server can refuse it');
});

test('a new question whose answer got lost is looked for in the list before it is sent again', async () => {
    const page = editCard(SAVED), text = (value) => { page.part('question-text').value = value; }, press = () => page.handleAddQuestion({ preventDefault() {} });
    vm.runInContext([one('QUESTION_LOST'), /let questionLost = null, questionAdding = false;/.exec(source)[0], pick('lostQuestionIsThere'), pick('closeAddQuestionModal'), pick('handleAddQuestion')].join('\n'), page);
    page.part('questions-page').classList = { contains: () => true };
    page.part('question-type').value = 'text';
    const added = { id: 8, question_text: 'New?', question_type: 'text' }, list = (...rows) => { page.window.questionsDataMap = new Map([SAVED, ...rows].map((q) => [q.id, q])); };
    const error = page.part('question-error'), LOST = 'It is not known whether the question was added, because no answer came back. Press Add question again: the page looks at the list first, so it does not stand there twice.';
    const news = () => [page.sent.splice(0).map((q) => q.question_text), page.loads, page.told.splice(0), error.style.display === 'none' ? '' : error.textContent];
    for (const reply of [null, { status: 500, success: false, error: 'It is not known.', unknown: true }]) {
        page.loads = 0;
        list();
        text('New?');
        page.reply = reply;
        await press();
        assert.deepEqual(news(), [['New?'], 0, [], LOST]);
        page.unread = true;
        await press();
        assert.deepEqual(news(), [[], 1, [], LOST], 'nothing is sent while the list cannot be read');
        page.unread = false;
        page.during = () => list(added);
        text('New words?');
        await press();
        assert.deepEqual(news(), [[], 3, [['success', 'The question "New?" was added at the first press.']], ''], 'it was saved: found, not sent again');
        page.during = null;
    }
    list({ ...added, id: 6, question_type: 'rating' });
    text('New?');
    page.reply = null;
    await press();
    page.during = () => list({ ...added, id: 6, question_type: 'rating' }, { ...added, id: 9, question_type: 'rating' }, { ...added, id: 10, question_text: 'Other?' }); // the same words with another type, and other words
    page.reply = { success: true };
    page.sent.length = 0;
    await press();
    assert.deepEqual([page.sent.length, page.told.pop()], [1, ['success', 'Question added.']], 'it was not saved: sent again');
    list(added); // the same question stood in the list before: only one that is new counts
    page.during = null;
    page.reply = null;
    await press();
    page.reply = { success: false, error: 'Option 1 has no label' };
    page.sent.length = 0;
    await press();
    assert.equal(page.sent.length, 1, 'the one from before is not the one that got lost');
    page.loads = 0;
    page.sent.length = 0;
    await press();
    assert.deepEqual([page.sent.length, page.loads, error.textContent], [1, 0, 'Option 1 has no label'], 'the server said what became of it: nothing to look for');
    page.reply = null;
    await press();
    await page.closeAddQuestionModal();
    page.loads = 0;
    page.sent.length = 0;
    page.reply = { success: true };
    let open;
    page.wait = new Promise((resolve) => { open = resolve; });
    const both = [press(), press()]; // a double click, on a card that was closed and opened again
    open();
    await Promise.all(both);
    assert.deepEqual([page.sent.length, page.loads], [1, 1], 'one question, and only the load after it');
});

test('Delete sends what the list showed, and a refused one says why under the new list', async () => {
    const page = editCard(SAVED), seen = { question_text: OLD, display_order: 2, is_required: true, is_active: true };
    vm.runInContext(pick('deleteQuestion'), page);
    Object.assign(page, { open: false, window: { questionsDataMap: new Map([[7, SAVED]]) }, uiConfirm: async ({ message }) => { page.asked = message; page.window.questionsDataMap.set(7, { ...SAVED, question_text: 'loaded while the window was open' }); return true; } });
    page.sessionStorage.getItem = () => 'system_admin';
    for (const [reply, told, loads] of [
        [{ status: 409, success: false, now: { ...seen, question_text: NEW } }, `Not deleted. This question was changed in the meantime: it says "${NEW}" now.`, 1],
        [{ status: 404, success: false }, 'This question was already deleted.', 2],
        [{ status: 500, success: false, error: 'Database error: x' }, 'The question was not deleted: Database error: x', 2],
        [{ status: 500, success: false, error: 'It is not known.', unknown: true }, 'It is not known.', 2],
        [null, 'It is not known whether the question was deleted, because the server did not answer. Load the page again to see whether it is still there.', 2],
        [{ success: true, message: 'Question deactivated. Historical answers preserved.' }, 'The question already has answers, so it was turned off instead of deleted. Its answers are kept.', 3]
    ]) {
        page.reply = reply;
        page.window.questionsDataMap.set(7, SAVED);
        await page.deleteQuestion(7);
        assert.match(page.asked, /turned off instead.*If nobody has, it is gone, and a tablet that still has it on its form cannot save an answer to it\.$/);
        assert.deepEqual([page.told.pop()[1], page.loads, plain(page.sent.pop())], [told, loads, { seen }]);
    }
});

test('a refusal is brought into view, because its line stands above the whole list', () => {
    const page = editCard(SAVED), line = page.part('questions-status');
    let shown = 0;
    line.scrollIntoView = () => { shown += 1; };
    vm.runInContext(`function uiPill(tone, text) { return tone + ': ' + text; }\n${pick('setQuestionStatus')}`, page);
    page.setQuestionStatus('success', 'Question saved.');
    assert.deepEqual([line.innerHTML, shown], ['ok: Question saved.', 0]);
    page.setQuestionStatus('error', 'Not deleted.');
    assert.deepEqual([line.innerHTML, shown], ['down: Not deleted.', 1]);
});

test('Cancel loads the list again only after the question turned out to be gone', () => {
    const page = editCard(SAVED), form = page.part('edit-question-form');
    vm.runInContext(pick('closeEditQuestionModal'), page);
    Object.assign(form, { closest: () => null, parentElement: {} });
    page.closeEditQuestionModal();
    assert.equal(page.loads, 0);
    form.dataset.gone = '1';
    page.closeEditQuestionModal();
    assert.equal(page.loads, 1);
});
// <Jun Kai end>
