// Owner: Role 3, Jun Kai.
// Unit tests for what the pages say about the tone of the visitors' words: Feedback Reports and the Dashboard notice.
// The real routes run with a stand in for the database, and with a stand in for the model of an AI mode.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { contentSettings } = require('../../backend/config/defaults/parametersConfig.json');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

const LEARN = 'What did you learn today?', VISIT = 'How was your visit?';
const preset = (id) => contentSettings.pledgePresets.find((one) => one.id === id).text;
let answers = [], pledges = [], waiting = false;
const now = () => new Date().toISOString();
const kiosk = create({ answer: (sql) => {
    if (/'Pledge' AS source/.test(sql)) return [...answers.map(([question, text]) => ({ text, question, source: 'Answer', created_at: now() })), ...pledges.map((text) => ({ text, question: 'Visitor pledge', source: 'Pledge', created_at: now() }))];
    // the Dashboard: the same rows, counted by the database. A pledge waits on the Pledgeboard only when it is marked as negative
    if (/AS photos/.test(sql)) return [{ feedback: pledges.length, pledges: pledges.length, photos: pledges.length }];
    if (/f\.comment AS pledge, /.test(sql)) return pledges.map((pledge) => ({ pledge, metadata: waiting ? '{"pledgeStatus":"pending","pledgeSentiment":"negative"}' : '{}' }));
    if (/MD5\(fa\.answer_value\)/.test(sql)) return answers.map(([question, text]) => ({ text, question, thisWeek: 1, n: 1, open: 1 }));
    return undefined;
} });
const paths = require('../../backend/core/paths');
paths.CACHE = path.join(kiosk.folder, 'cache'); // the answers of the stand in model are kept there and not in the real cache
// the Dashboard also looks at the photo folders, so the test has its own and never depends on the ones of the computer
paths.ASSETS = path.join(kiosk.folder, 'assets');
for (const folder of [path.join(paths.UPLOADS, 'photos'), path.join(paths.UPLOADS, 'processed'), ...['DesktopOverlay', 'MobileOverlay'].map((name) => path.join(paths.ASSETS, 'overlays', name))]) fs.mkdirSync(folder, { recursive: true });
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
const aiSettings = require('../../backend/features/aiSettings/store'), models = require('../../backend/features/admin/feedbackModels');
test.after(async () => { await settle(); kiosk.remove(); });

const get = async (url) => (await request(kiosk, 'GET', url, { session: { user: { id: 5, username: 'staff', role: 'IT_staff' } } })).body;
const report = (mode = 'rule-based') => get(`/api/admin/feedback-insight-summary?mode=${mode}`);
const alerts = async () => (await get('/api/admin/intervention-alerts')).alerts;
const tones = async () => Object.fromEntries((await report()).analyzedItems.map((item) => [item.text, item.sentiment]));
const visit = (...texts) => texts.map((text) => [VISIT, text]);

test('the pledges of the kiosk say nothing about the visit', async () => {
    pledges = contentSettings.pledgePresets.map((one) => one.text);
    answers = [];
    let got = await report();
    assert.deepEqual(got.sentiment, { positive: 0, neutral: 0, negative: 0, total: 0 });
    assert.equal(got.insights.summary.text, 'There are no written responses to analyse yet.');
    assert.equal(got.insights.summary.pledgesLeftOut, 15);
    assert.deepEqual(got.insights.topConcerns, []);
    pledges = Array(6).fill(preset('soc-help'));
    answers = visit('It was fun', 'The kiosk is slow');
    got = await report();
    assert.deepEqual(got.sentiment, { positive: 1, neutral: 0, negative: 1, total: 2 });
    assert.deepEqual(got.insights.topConcerns.map((one) => [one.label, one.count]), [['Performance or technical reliability', 1]]);
    assert.ok(got.analyzedItems.every((item) => item.source === 'Answer'));
});

test('the Dashboard asks for a review because of answers, never because of pledges', async () => {
    pledges = [...Array(10).fill(preset('env-litter')), ...Array(10).fill(preset('soc-help')), ...Array(10).fill(preset('env-food'))];
    answers = visit('It was fun', 'good', 'nice');
    assert.deepEqual((await alerts()).map((one) => one.id), ['monitoring-normal']);
    answers = visit('It was not good', 'The staff were unfriendly', 'The kiosk was unhelpful', 'It was unclear', 'I am unhappy');
    const [notice] = await alerts();
    assert.equal(notice.id, 'negative-feedback-spike');
    assert.match(notice.message, /^5 of 5 opinions are negative this week \(answers read: 5\)/);
    // the same words on both pages: the question counts there too
    pledges = [];
    answers = [[LEARN, 'Plastic is bad for turtles'], [LEARN, 'Food waste is a problem in Singapore'], [LEARN, 'it is difficult to recycle styrofoam']];
    assert.deepEqual((await alerts()).map((one) => one.id), []);
    assert.equal((await report()).sentiment.negative, 0);
    answers = Array(3).fill([LEARN, 'it is difficult to be honest every day']);
    assert.deepEqual((await alerts()).map((one) => one.id), []);
    answers = visit(...Array(3).fill('it is difficult to be honest every day'));
    assert.equal((await alerts())[0].title, 'Negative feedback needs review');
});

test('a notice about waiting pledges speaks of pledges, not of a concern that nobody named', async (t) => {
    t.after(() => { waiting = false; });
    waiting = true;
    pledges = [preset('env-litter'), preset('soc-help')];
    answers = visit(...Array(5).fill('It was slow'), ...Array(20).fill('It was fun'));
    assert.deepEqual((await alerts()).map((one) => [one.title, one.severity]), [['Pledges wait for a decision', 'medium']], 'five of 25 are not many');
    answers = visit('It was fun');
    let [notice] = await alerts();
    assert.deepEqual([notice.title, notice.message], ['Pledges wait for a decision', '0 of 1 opinions are negative this week (answers read: 1). Pledges waiting for a decision: 2.']);
    assert.deepEqual([notice.suggestedAction, notice.metric], ['Open the Pledgeboard page and approve or reject the pledges that wait.', '2 waiting']);
    answers = visit('It was slow', 'The staff were rude', 'It was boring');
    [notice] = await alerts();
    assert.deepEqual([notice.title, notice.message, notice.metric], ['Negative feedback needs review', '3 of 3 opinions are negative this week (answers read: 3). Pledges waiting for a decision: 2.', '3 negative']);
    assert.match(notice.suggestedAction, /repeated concern/);
});

test('a word counts as a whole word, and "not" is heard', async () => {
    answers = visit('I got my badge and a photo', 'The staff were unfriendly', 'It was not good', 'Not bad at all', 'No problem finding the booth, great staff', 'It was good');
    assert.deepEqual(await tones(), {
        'The staff were unfriendly': 'negative', 'It was not good': 'negative',
        'Not bad at all': 'positive', 'No problem finding the booth, great staff': 'positive', 'It was good': 'positive'
    });
});

// said also when ten visitors tapped 1 of 5, so it only speaks of what was read
const NOTHING = 'No common concern in the words of the answers';

test('only an answer with an opinion counts, and the page says how many answers were read', async () => {
    const TOPIC = 'Which topic interested you most?', STARS = 'How would you rate your experience?';
    // ten visitors answer everything; the ones without a complaint write what they learned
    const ten = (unhappy) => Array.from({ length: 10 }, (_, i) => [[STARS, '1'], [LEARN, i < unhappy ? 'the queue was too long and the screen crashed' : 'how turtles find their beach'], [TOPIC, 'Climate Change']]).flat();
    pledges = Array(10).fill(preset('env-litter'));
    answers = ten(2);
    assert.deepEqual((await alerts()).map((one) => one.id), ['monitoring-normal']);
    answers = ten(3);
    assert.deepEqual((await alerts()).map((one) => [one.title, one.message]), [['Negative feedback needs review', '3 of 3 opinions are negative this week (answers read: 20). Pledges waiting for a decision: 0.']]);
    answers = ten(10);
    let got = await report();
    assert.deepEqual(got.sentiment, { positive: 0, neutral: 0, negative: 10, total: 10 });
    assert.match(got.insights.summary.text, /^All 10 opinions are negative\./);
    assert.equal(got.insights.summary.answersRead, 20);
    assert.equal(got.insights.suggestedActions[0].title, 'Many negative answers');
    // three words without a topic: the Dashboard asks for a review, so the report does too
    answers = ten(0).concat(visit('It was awful', 'awful', 'so awful'));
    assert.equal((await alerts())[0].title, 'Negative feedback needs review');
    assert.deepEqual((await report()).insights.suggestedActions.map((one) => [one.title, one.action.slice(0, 40)]), [['Many negative answers', '3 of 3 counted responses are negative. R']]);
    answers = visit('It was awful', 'awful', 'so awful', ...Array(8).fill('It was fun'));
    assert.equal((await report()).insights.suggestedActions[0].title, NOTHING);
    // nothing written: no opinion is made up from topics, stars and pledges
    answers = ten(0);
    got = await report();
    assert.deepEqual([got.sentiment.total, got.analyzedItems.length, got.insights.summary.tone], [0, 0, 'none']);
    assert.equal(got.insights.suggestedActions[0].title, NOTHING);
    assert.equal(got.insights.summary.text, 'No opinion about the visit was found in the 20 answers.');
    assert.match(got.insights.summary.period, /20\d\d, without archived feedback$/);
});

test('short answers count, so a few complaints among many "ok" are not all there is', async () => {
    pledges = [];
    answers = visit('bad', 'sad', 'meh', 'bad', 'bad', ...Array(20).fill('ok'), '5', 'yes', 'no', '');
    assert.deepEqual((await report()).sentiment, { positive: 0, neutral: 20, negative: 5, total: 25 });
    assert.deepEqual((await alerts()).map((one) => one.id), []);
});

test('"Climate change" names no fault of the kiosk, and the pledge "Waste less food" is no comment about food', async () => {
    answers = visit(...Array(3).fill('Climate change is a big problem and we can all help'));
    const { insights } = await report();
    assert.equal(JSON.stringify([insights.topConcerns, insights.suggestedActions]).includes('Performance'), false);
    answers = visit(...Array(3).fill('the mealworms and the foodie corner'));
    assert.deepEqual((await alerts()).map((one) => one.id), []);
    answers = visit('It was fun');
    pledges = Array(6).fill(preset('env-food'));
    assert.deepEqual((await alerts()).map((one) => one.id), ['monitoring-normal']);
    assert.deepEqual((await report()).insights.suggestedActions.map((one) => one.action), ['Only the words were read, not the ratings. A visitor who gave a low rating and wrote nothing is not counted here. The Feedback page shows the ratings.']);
});

test('the same words under two questions may have two tones', async () => {
    answers = [[VISIT, 'It is difficult to use'], [LEARN, 'It is difficult to use'], [VISIT, 'The room is good for groups'], [LEARN, 'Trees are good for the planet']];
    const got = await report();
    assert.deepEqual(got.analyzedItems.map((item) => [item.question, item.sentiment]), [[VISIT, 'negative'], [VISIT, 'positive']], 'a lesson holds no opinion about the visit');
    assert.equal(got.insights.summary.answersRead, 4);
});

test('the categories and their examples come from the words that made the tone', async () => {
    answers = visit('Great staff, friendly guide, nice photo, but the quiz was boring', 'The staff was nice. The quiz was boring, slow, confusing and too long', 'learn about climate change, boring', 'The information was clear');
    const { topConcerns, topCompliments, suggestedActions } = (await report()).insights;
    const labels = (list) => Object.fromEntries(list.map((one) => [one.label, one.count]));
    // "hang" is not in "change", "form" is not in "information", and praise for the staff is no concern about them
    assert.deepEqual(labels(topConcerns), { 'Experience engagement': 2, 'Performance or technical reliability': 1, 'Usability or navigation confusion': 1 });
    assert.deepEqual(labels(topCompliments), { 'Positive visitor experience': 1, 'Smooth kiosk interaction': 1, 'Clear and useful content': 1 });
    assert.deepEqual(suggestedActions.map((one) => one.title).sort(), Object.keys(labels(topConcerns)).sort());
});

test('with an AI engine only the pledges are left out', async () => {
    const asked = [], own = models.askOllama, on = aiSettings.on;
    models.askOllama = async ({ text }) => { asked.push(text); return /hopeless/.test(text) ? 'negative' : 'neutral'; };
    aiSettings.on = () => true;
    try {
        pledges = [preset('soc-help'), 'hopeless pledge'];
        answers = visit('hopeless information', 'It was not good');
        const got = await report('qwen');
        assert.deepEqual(asked, ['hopeless information', 'It was not good']);
        assert.deepEqual(got.sentiment, { positive: 0, neutral: 1, negative: 1, total: 2 });
        assert.equal(got.insights.summary.pledgesLeftOut, 2);
        // the engine's categories are found as before
        assert.deepEqual(got.insights.topConcerns.map((one) => one.label), ['Content clarity', 'Usability or navigation confusion']);
        pledges = [];
        answers = visit('hopeless 1', 'hopeless 2', 'hopeless 3');
        assert.equal((await report('qwen')).insights.suggestedActions[0].title, NOTHING);
    } finally { models.askOllama = own; aiSettings.on = on; }
});
// <Jun Kai end>
