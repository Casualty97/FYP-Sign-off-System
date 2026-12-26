// Owner: Role 3, Jun Kai.
// Unit tests for the flagged word check on submissions (backend/features/analysis/flagged.js): a visitor who takes one of
// the pledges that the kiosk suggests gets a leaf on the tree and is not on the flagged list of Feedback Reports, the list
// and the tree agree, and a word in the name is on the list but hides nothing. The real routes run with a stand in for
// the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { contentSettings } = require('../../backend/config/defaults/parametersConfig.json');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

const LITTER = 'I pledge to bin my litter and pick up at least 5 pieces of rubbish near drains or waterways every week this month.';
const year = new Date().getFullYear();
const submission = (id, comment, answer = null, name = `Visitor ${id}`) => ({ feedback_id: id, name, visit_count: 1, user_created_at: `${year}-03-01T00:00:00.000Z`, created_at: `${year}-03-01T00:00:00.000Z`, comment, data_retention: 'longterm', metadata: '{}', answer_values: answer });

let submissions = [];
const kiosk = create({ answer: (sql) => {
    // the list of Feedback Reports: one row per text; the year list and the leaves: one row per submission
    if (/'Comment' AS source/.test(sql)) return submissions.flatMap((s) => [['Comment', s.comment], ['Answer', s.answer_values], ...(/'Name', 'Visitor name'/.test(sql) ? [['Name', s.name]] : [])].filter(([, text]) => text).map(([source, text]) => ({ feedback_id: s.feedback_id, name: s.name, date: `${year}-03-01 08:00:00`, text, source, question: 'q' })));
    if (/GROUP_CONCAT\(answer_value/.test(sql)) return submissions;
    return undefined;
} });
// the helper puts a stand in there for the tests of the sign off; here it is the real one
delete require.cache[require.resolve('../../backend/features/tree/routes')];
const tree = require('../../backend/features/tree/routes');
tree.setDatabase(require('../../backend/core/db'));
kiosk.app.use('/api/tree', tree.router);
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(async () => { await settle(); kiosk.remove(); });

const get = async (url) => (await request(kiosk, 'GET', url, { session: { user: { id: 5, username: 'staff', role: 'IT_staff' } } })).body;
const leaves = async () => (await get('/api/tree')).map((leaf) => leaf.name).sort();
const flagged = async () => (await get('/api/admin/flagged-feedback')).flagged.map((item) => [item.name, item.source, item.matchedKeywords.join(' ')]);

test('every pledge that the kiosk suggests gets a leaf and none is on the flagged list', async () => {
    const presets = contentSettings.pledgePresets.map((preset) => preset.text);
    assert.ok(presets.includes(LITTER), 'the suggestion with the word rubbish is one of them');
    submissions = presets.map((text, i) => submission(i + 1, text));
    assert.equal((await leaves()).length, presets.length);
    assert.deepEqual((await get('/api/tree/years')).years.map((one) => one.year), [year]);
    assert.deepEqual(await flagged(), []);
});

test('the word rubbish in an answer and a bad word in a pledge still hide the submission', async () => {
    submissions = [submission(1, LITTER), submission(2, LITTER, 'This kiosk is rubbish'), submission(3, 'You idiot, pick up your rubbish'), submission(4, null, 'Fine'), submission(5, 'I pledge to walk.', 'An error')];
    assert.deepEqual(await leaves(), ['Visitor 1', 'Visitor 4']);
    assert.deepEqual(await flagged(), [['Visitor 2', 'Answer', 'rubbish'], ['Visitor 3', 'Comment', 'idiot'], ['Visitor 5', 'Answer', 'error']]);
});

test('an answer about the environment or with "not" keeps its leaf, on the tree and on the list alike', async () => {
    submissions = [
        submission(1, LITTER, '5 Climate change is a big problem and we can all help Climate Change'), submission(2, LITTER, 'I learned that plastic is a threat to marine life'),
        submission(3, LITTER, 'Not bad at all'), submission(4, LITTER, 'You are a threat to the world'), submission(5, LITTER, 'not stupid')
    ];
    assert.deepEqual(await leaves(), ['Visitor 1', 'Visitor 2', 'Visitor 3']);
    assert.deepEqual(await flagged(), [['Visitor 4', 'Answer', 'threat'], ['Visitor 5', 'Answer', 'stupid']]);
});

test('a flagged word in a name is on the list, hides nothing from the tree and is not counted as hidden', async () => {
    submissions = [submission(1, LITTER, 'Fine', 'Stupid Idiot'), submission(2, LITTER, 'so bad', 'Dumb'), submission(3, LITTER, 'Fine', 'Badar Hatem')];
    assert.deepEqual(await leaves(), ['Badar Hatem', 'Stupid Idiot']);
    assert.deepEqual(await flagged(), [['Stupid Idiot', 'Name', 'stupid idiot'], ['Dumb', 'Answer', 'bad'], ['Dumb', 'Name', 'dumb']]);
    const { flaggedCount, feedbackCount } = await get('/api/admin/flagged-feedback');
    assert.deepEqual([flaggedCount, feedbackCount], [1, 1], 'only the submission with the bad answer is hidden');
});
// <Jun Kai end>
