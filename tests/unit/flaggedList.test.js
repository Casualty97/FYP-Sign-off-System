// Owner: Role 3, Jun Kai.
// Unit tests for the list of flagged feedback on Feedback Reports (frontend/admin/js/analysis.js): the newest
// submissions first, five rows until somebody asks for all. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/analysis.js'), 'utf8').replace(/\r\n/g, '\n');

// the page code with a stand in for the few parts of the page it writes to; answer: what the server says next
function flaggedPage() {
    const parts = {};
    const part = (id) => (parts[id] = parts[id] || { id, hidden: false, textContent: '', attributes: {}, scrolled: 0, setAttribute(name, value) { this.attributes[name] = value; }, scrollIntoView(how) { this.scrolled++; this.how = how; } });
    let rows = [];
    const table = part('flagged-feedback-table-body');
    Object.defineProperty(table, 'innerHTML', { get: () => table.html, set: (html) => { table.html = html; rows = [...html.matchAll(/<tr data-feedback-id="([^"]*)">/g)].map((m) => ({ id: m[1], hidden: false })); } });
    const page = vm.createContext({
        document: { getElementById: part, querySelectorAll: (selector) => { assert.equal(selector, '#flagged-feedback-table-body tr[data-feedback-id]'); return rows; } },
        sessionStorage: { getItem: () => 'staff' }, console: { error() {} }, prepareFeedbackReportsPage() {}, formatFlaggedDate: String,
        escapeHtmlSafe: (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
        fetch: async () => { if (!page.answer) throw new Error('no answer'); return { ok: true, json: async () => page.answer }; }
    });
    const code = [/const FLAGGED_FOLD = .*\nlet flaggedFolded = .*/, /function foldFlagged[\s\S]*?\n\}/, /function flaggedMoreClick[\s\S]*?\n\}/, /async function loadFlaggedFeedback[\s\S]*?\n\}/, /function renderFlaggedFeedback[\s\S]*?\n\}/].map((find) => find.exec(source)[0]);
    vm.runInContext(code.join('\n'), page);
    page.load = async (ids) => { page.answer = ids && { success: true, flagged: ids.map((id) => ({ feedback_id: id, name: `Visitor ${id}`, date: '2026-12-01', source: 'Comment', text: 'a text', matchedKeywords: ['bad'] })), feedbackCount: ids.length }; await page.loadFlaggedFeedback(); };
    page.seen = () => rows.filter((row) => !row.hidden).map((row) => Number(row.id));
    page.part = part;
    return page;
}
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('the flagged list starts with the five newest submissions and one button opens the rest', async () => {
    const page = flaggedPage();
    await page.load(upTo(12));
    assert.deepEqual(page.seen(), [12, 11, 10, 9, 8]);
    const foot = page.part('flagged-foot'), text = page.part('flagged-more-text'), button = page.part('flagged-more');
    assert.deepEqual([foot.hidden, text.textContent, button.textContent, button.attributes['aria-expanded']], [false, 'Showing the 5 newest of 12 submissions.', 'Show all 12 submissions', 'false']);
    assert.equal(page.part('flagged-count').textContent, '12', 'the count beside the title is the count of all');
    page.flaggedMoreClick();
    assert.deepEqual(page.seen(), upTo(12).reverse());
    assert.deepEqual([foot.hidden, text.textContent, button.textContent, button.attributes['aria-expanded']], [false, 'Showing all 12 submissions.', 'Show fewer', 'true']);
    page.flaggedMoreClick();
    assert.deepEqual(page.seen(), [12, 11, 10, 9, 8]);
    assert.equal(button.scrolled, 2, 'the button stays in view when the list gets shorter');
});

test('Refresh keeps an open list open, and the order goes by the number and not by its first digit', async () => {
    const page = flaggedPage();
    await page.load([9, 100, 20, 3, 11, 7]);
    assert.deepEqual(page.seen(), [100, 20, 11, 9, 7]);
    page.flaggedMoreClick();
    await page.load([9, 100, 20, 3, 11, 7, 101]);
    assert.deepEqual(page.seen(), [101, 100, 20, 11, 9, 7, 3]);
    assert.equal(page.part('flagged-more-text').textContent, 'Showing all 7 submissions.');
});

test('a list of five or fewer, an empty one and one that could not be loaded have no button', async () => {
    const page = flaggedPage();
    for (const count of [5, 1, 0]) {
        await page.load(upTo(12));
        assert.equal(page.part('flagged-foot').hidden, false, 'the list before it was longer');
        await page.load(upTo(count));
        assert.equal(page.part('flagged-foot').hidden, true, `${count} rows`);
        assert.equal(page.seen().length, count);
    }
    await page.load(upTo(6));
    assert.equal(page.part('flagged-foot').hidden, false);
    await page.load(null);
    assert.equal(page.part('flagged-foot').hidden, true, 'after an error');
    assert.match(page.part('flagged-feedback-table-body').innerHTML, /Unable to load flagged feedback/);
});

test('one submission with several flagged texts is one row', async () => {
    const page = flaggedPage();
    page.answer = { success: true, feedbackCount: 1, flagged: [{ feedback_id: 4, source: 'Answer', text: 'so <bad>', matchedKeywords: ['bad'] }, { feedback_id: 4, source: 'Comment', text: 'an error', matchedKeywords: ['error', 'bad'] }] };
    await page.loadFlaggedFeedback();
    assert.deepEqual(page.seen(), [4]);
    const html = page.part('flagged-feedback-table-body').innerHTML;
    assert.match(html, /<td>Feedback and pledge<\/td>/);
    assert.equal(html.match(/is-amber/g).length, 2, 'each word once');
    assert.ok(html.includes('so &lt;bad>'));
    assert.equal(page.part('flagged-feedback-summary').textContent, '2 flagged texts in 1 submission. A flagged answer or pledge normally hides the submission from the tree page.');
});

test('the page never says that nothing is hidden: the tree still hides an archived submission that this list leaves out', async () => {
    const page = flaggedPage();
    await page.load([]);
    const said = page.part('flagged-feedback-table-body').innerHTML + page.part('flagged-feedback-summary').textContent;
    assert.match(said, /Archived submissions are not checked here/);
    assert.match(said, /normally hides the submission from the tree page, also after it is archived/);
    assert.doesNotMatch(said, /Nothing is hidden/);
});

test('a word in the name reads "In the name" and is never said to be hidden from the tree', async () => {
    const page = flaggedPage(), name = (id) => ({ feedback_id: id, name: '<b>Idiot</b>', source: 'Name', text: '<b>Idiot</b>', matchedKeywords: ['idiot'] });
    const load = async (flagged) => { page.answer = { success: true, flagged }; await page.loadFlaggedFeedback(); return [page.part('flagged-feedback-table-body').innerHTML, page.part('flagged-feedback-summary').textContent]; };
    let [html, summary] = await load([name(4)]);
    assert.match(html, /<td>In the name<\/td>/);
    assert.equal(html.includes('<b>'), false);
    assert.equal(summary, 'In 1 submission the name holds a flagged word. A name hides nothing from the tree page.');
    [html, summary] = await load([name(4), { feedback_id: 4, source: 'Answer', text: 'so bad', matchedKeywords: ['bad'] }, name(5)]);
    assert.deepEqual(page.seen(), [5, 4]);
    assert.match(html, /<td>Feedback and name<\/td>/);
    assert.equal(summary, '1 flagged text in 1 submission. A flagged answer or pledge normally hides the submission from the tree page. In 2 submissions the name holds a flagged word. A name hides nothing from the tree page.');
});
// <Jun Kai end>
