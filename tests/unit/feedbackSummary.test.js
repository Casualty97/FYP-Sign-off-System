// Owner: Role 3, Jun Kai.
// <Jun Kai start> The summary on Feedback Reports: the tone, the topics and the period are only what the answers show.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { feedbackSummary, manyNegative } = require('../../backend/features/analysis/summary');

const split = (positive, neutral, negative) => ({ positive, neutral, negative, total: positive + neutral + negative });
const summary = (sentiment, { concerns = [], compliments = [], items = [] } = {}) => feedbackSummary(items, sentiment, concerns, compliments);
const topic = (label, n) => ({ label, count: n });

test('the tone counts neutral answers, and a tie is not neutral', () => {
    const cases = [
        [split(1, 99, 0), 'neutral', 'Most responses are neutral (99 of 100).'],
        [split(50, 0, 50), 'mixed', 'The responses are mixed: 50 positive, 0 neutral and 50 negative.'],
        [split(6, 4, 0), 'positive', 'Most responses are positive (6 of 10).'],
        [split(5, 5, 0), 'mixed', 'The responses are mixed: 5 positive, 5 neutral and 0 negative.'],
        [split(4, 3, 3), 'mixed', 'The responses are mixed: 4 positive, 3 neutral and 3 negative.'],
        [split(2, 1, 4), 'negative', 'Most responses are negative (4 of 7).'],
        [split(0, 0, 12), 'negative', 'All 12 responses are negative.'],
        [split(4, 0, 0), 'few', 'Only 4 responses, too few to speak of an overall tone.'],
        [split(5, 0, 0), 'positive', 'All 5 responses are positive.'],
        [split(0, 1, 0), 'few', 'Only 1 response, too few to speak of an overall tone.']
    ];
    for (const [sentiment, tone, text] of cases) {
        const got = summary(sentiment);
        assert.equal(got.tone, tone, JSON.stringify(sentiment));
        assert.equal(got.text, `${text} No common concern was found. No common compliment was found.`);
    }
});

test('without answers there is one sentence and no word about topics', () => {
    for (const nothing of [split(0, 0, 0), {}, null, undefined]) {
        assert.deepEqual([summary(nothing).tone, summary(nothing).text], ['none', 'There are no written responses to analyse yet.']);
    }
});

test('a topic is common when two answers name it, and a tie names all of them', () => {
    const text = (concerns, compliments) => summary(split(0, 20, 0), { concerns, compliments }).text.replace('All 20 responses are neutral. ', '');
    assert.equal(text([topic('Content clarity', 1)], []), 'No common concern was found. No common compliment was found.');
    assert.equal(text([topic('Content clarity', 2), topic('Experience engagement', 1)], [topic('Clear and useful content', 12)]),
        'Named most often as a concern: content clarity (2 responses). Praised most often: clear and useful content (12 responses).');
    assert.equal(text([topic('Content clarity', 3), topic('Experience engagement', 3), topic('Facilities', 3), topic('Other', 2)], []),
        'Named most often as a concern: content clarity, experience engagement and facilities (3 responses each). No common compliment was found.');
});

test('the period is the one of the answers that were read, in Singapore days', () => {
    const period = (...dates) => summary(split(0, 9, 0), { items: dates.map((date) => ({ date })) }).period;
    assert.equal(period('2026-12-25T01:00:00Z', '2026-11-12T03:00:00Z', '2026-12-01T03:00:00Z'), '12 Nov 2026 to 25 Dec 2026, without archived feedback');
    assert.equal(period('2026-12-24T16:30:00Z', new Date('2026-12-25T08:00:00Z')), '25 Dec 2026, without archived feedback'); // 12:30 am in Singapore
    assert.equal(period(null, 'no date', undefined), 'Feedback that is not archived');
    assert.equal(period(null, '2026-12-25T01:00:00Z'), '25 Dec 2026, without archived feedback'); // a missing date is not 1970
    assert.equal(period(), 'Feedback that is not archived');
});

test('when some answers hold no opinion the sentence speaks of opinions', () => {
    const read = (n, sentiment) => feedbackSummary([], sentiment, [], [], 0, Array(n).fill({})).text;
    assert.match(read(40, split(1, 2, 9)), /^Most opinions are negative \(9 of 12\)\./);
    assert.match(read(40, split(0, 0, 1)), /^Only 1 opinion, too few/);
    assert.match(read(40, split(4, 2, 4)), /^The opinions are mixed:/);
    assert.equal(read(40, split(0, 0, 0)), 'No opinion about the visit was found in the 40 answers.');
    assert.equal(read(1, split(0, 0, 0)), 'No opinion about the visit was found in the one answer.');
    assert.match(read(12, split(1, 2, 9)), /^Most responses are negative/);
});

test('the summary tells how many pledges are not in its numbers', () => {
    assert.equal(feedbackSummary([], split(0, 3, 0), [], [], 2).pledgesLeftOut, 2);
    assert.equal(summary(split(0, 3, 0)).pledgesLeftOut, 0);
});

test('many negative answers: from 35 in 100, and never for a handful', () => {
    assert.equal(manyNegative(split(0, 65, 35)), true);
    assert.equal(manyNegative(split(0, 66, 34)), false);
    assert.equal(manyNegative(split(0, 0, 4)), false);
    assert.equal(manyNegative(split(3, 0, 2)), true);
    assert.equal(manyNegative({}), false);
});

test('the page shows the sentences of the server and works out no tone of its own', async () => {
    const elements = {};
    const element = (id) => (elements[id] ||= { id, style: {}, dataset: {}, textContent: '', innerHTML: '', value: 'rule-based', selectedIndex: 0, options: [{ text: 'Rule-based', textContent: 'Rule-based' }], selectedOptions: [{ textContent: 'Rule-based' }], addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
    const answer = { success: true, sentiment: split(1, 99, 0), analyzedItems: [], insights: { summary: { tone: 'neutral', text: 'Most responses are <neutral> (99 of 100).', period: '12 Nov 2026 to 25 Dec 2026, without archived feedback', pledgesLeftOut: 7 }, topConcerns: [], topCompliments: [], suggestedActions: [] } };
    const page = vm.createContext({
        console: { log() {}, error() {}, warn() {} }, AbortController, setTimeout: () => 0, clearTimeout() {}, encodeURIComponent,
        sessionStorage: { getItem: () => '' }, localStorage: { getItem: () => null },
        escapeHtml: (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        document: { getElementById: element, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} },
        fetch: async () => ({ ok: true, json: async () => answer })
    });
    page.window = page;
    page.addEventListener = () => {};
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/analysis.js'), 'utf8'), page, { filename: 'analysis.js' });
    await page.analyzeFeedbackData();
    const html = elements['feedback-analysis-output'].innerHTML;
    assert.match(html, /Most responses are &lt;neutral&gt; \(99 of 100\)\./);
    assert.match(html, /<strong>Period:<\/strong> 12 Nov 2026 to 25 Dec 2026, without archived feedback/);
    assert.match(html, /<strong>Pledges left out:<\/strong> 7, a pledge says nothing about the visit</);
    assert.match(html, /<strong>Text responses analysed:<\/strong> 100</);
    answer.insights.summary.answersRead = 240;
    await page.analyzeFeedbackData();
    assert.match(elements['feedback-analysis-output'].innerHTML, /<strong>Answers read:<\/strong> 240, an opinion about the visit was found in 100</);
    assert.equal(elements['fr-analysis-sub'].textContent, 'Rule-based result, 240 text responses analysed');
    answer.sentiment = split(0, 0, 0);
    await page.analyzeFeedbackData();
    assert.match(elements['feedback-analysis-output'].innerHTML, /Negative<\/strong> 0 \(0%\)<[^]*240, an opinion about the visit was found in 0</);
    assert.match(html, /<h4>Summary<\/h4>/);
    assert.doesNotMatch(html, /overall tone|All time<\/span>|AI insight|undefined|repeated/);
});

test('the list of responses shows the words that made the tone, and nothing for an answer without them', () => {
    const element = () => ({ children: [], textContent: '', append(...list) { this.children.push(...list); }, appendChild(one) { this.children.push(one); }, replaceChildren(...list) { this.children = list; }, querySelector: () => element(), addEventListener() {} });
    const body = element(), said = (one) => [one.textContent, ...one.children.flatMap(said)].filter(Boolean);
    const page = vm.createContext({ console, document: { createElement: element, getElementById: () => null, addEventListener() {} }, addEventListener() {}, uiPill: () => '', openKitViewer: () => ({ dialog: { querySelector: element }, body }) });
    page.window = page;
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/analysis.js'), 'utf8'), page, { filename: 'analysis.js' });
    page.latestFeedbackInsightItems = [{ sentiment: 'negative', source: 'Answer', text: 'not good <b>', words: ['not good', 'slow'] }, { sentiment: 'negative', source: 'Answer', text: 'read by an engine' }, { sentiment: 'negative', source: 'Answer', text: 'none', words: [] }];
    page.openFeedbackInsightsModal('negative');
    assert.deepEqual(said(body), ['Answer', 'not good <b>', 'Because of: not good, slow', 'Answer', 'read by an engine', 'Answer', 'none']);
});
// <Jun Kai end>
