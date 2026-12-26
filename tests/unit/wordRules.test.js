// Owner: Role 3, Jun Kai.
// Unit tests for the word rules (backend/features/analysis/wordRules.js): the tone, the reason for it, and that no word
// of the older list of flagged words is lost. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, names } = require('../../backend/features/analysis/wordRules');
const { FLAGGED_FEEDBACK_KEYWORDS, analyzeFlaggedFeedbackText, analyzeFlaggedPledge, isFeedbackFlagged } = require('../../backend/features/analysis/flagged');
const { sentences, QUESTIONS } = require('./helpers/visitorSentences');
const { contentSettings } = require('../../backend/config/defaults/parametersConfig.json');

const LEARN = QUESTIONS.L, VISIT = QUESTIONS.E;
const flaggedWords = (text) => analyzeFlaggedFeedbackText(text).matchedKeywords;
const says = (text, question = VISIT) => { const { tone, words } = judge(text, question); return [tone, words.join(', ')]; };
// every line: the text, its tone, the words that made it, and the question when it is not "How was your visit?"
const check = (cases) => { for (const [text, tone, words, question] of cases) assert.deepEqual(says(text, question), [tone, words], text); };

test('whole words with their endings, never a word inside another word', () => check([
    ['It was fun', 'positive', 'fun'], ['We enjoyed it', 'positive', 'enjoyed'], ['The screen crashed twice and I got angry', 'negative', 'crashed, angry'],
    ['I got my badge', 'neutral', ''], ['I will use less tissue paper', 'neutral', ''], ['The staff was unfriendly', 'negative', 'unfriendly'],
    ['sooooo boringgg', 'negative', 'boring'], ['gooood', 'positive', 'good'], ['👍👍', 'positive', '👍'], ['It’s great', 'positive', 'great'], ['I didn’t enjoy it', 'negative', 'didnt enjoy'],
    ['the talk was too long', 'negative', 'too long'], ['too good', 'positive', 'good'], ['too many good games', 'positive', 'good'], ['asdfghjkl', 'neutral', ''], ['it was ok', 'neutral', 'ok'], ['the food was not ok', 'negative', 'not ok'], ['fine dust is in the air', 'neutral', '', LEARN], ['ok but boring', 'negative', 'boring'], ['', 'neutral', ''], [null, 'neutral', '']
]));

test('"not" turns a good word round and takes a bad word back', () => check([
    ['It was not good', 'negative', 'not good'], ['didn\'t enjoy it', 'negative', 'didnt enjoy'], ['No fun at all', 'negative', 'no fun'],
    ['I do not think the staff was helpful', 'negative', 'not think the staff was helpful'], ['no one was friendly', 'negative', 'nobody was friendly'],
    ['The kiosk did not crash', 'neutral', ''], ['It was never boring', 'neutral', ''], ['It was never nice', 'neutral', ''], ['I did not bring grandma along yesterday great tour', 'positive', 'great'], ['we got through without any error', 'neutral', ''],
    ['I did not see any problem', 'neutral', ''], ['the camera did not work', 'negative', 'not work'], ['the camera works', 'neutral', ''],
    // it reaches only its own part of the sentence, and only a few words
    ['No, it was good', 'positive', 'good'], ['not slow but boring', 'negative', 'boring'], ['did not sit down in the nice chair', 'neutral', ''],
    ['no it was good', 'neutral', ''], ['do not go there again because it is bad', 'negative', 'bad'],
    // without a comma: "not really" is an answer of its own
    ['not really it was terrible', 'negative', 'terrible'], ['not sure it was good', 'neutral', ''], ['i do not think it was good', 'negative', 'not think it was good']
]));

test('"not" about something else turns nothing', () => check([
    ['I did not expect it to be this good', 'positive', 'good'], ['Not only fun', 'positive', 'fun'], ['Never had so much fun', 'positive', 'fun'],
    ['never had such a terrible day', 'negative', 'terrible'], ['isn\'t it awful', 'negative', 'awful'], ['can\'t be more disappointed', 'negative', 'disappointed'],
    ['cannot recommend this place enough', 'positive', 'recommend'], ['could not have enjoyed it more', 'positive', 'enjoyed'], ['did not enjoy it more', 'negative', 'not enjoy'],
    ['none of us enjoyed it', 'negative', 'none of us enjoyed'], ['cannot find anything to complain', 'neutral', ''], ['less fun', 'neutral', ''],
    ['would be nice to have chairs', 'neutral', ''], ['please make it more fun', 'neutral', ''], ['I thought it would be boring', 'neutral', '']
]));

test('fixed phrases are read before the single words', () => check([
    ['Not bad at all', 'positive', 'not bad'], ['no not bad', 'positive', 'not bad'], ['can\'t wait to come back', 'positive', 'cant wait'], ['No complaints', 'positive', 'no complaints'],
    ['no problem', 'neutral', ''], ['waste of time', 'negative', 'waste of time'], ['It could be better', 'negative', 'could be better'],
    ['worth it', 'positive', 'worth it'], ['not worth it', 'negative', 'not worth it'], ['good morning', 'neutral', ''], ['It is hard to use', 'negative', 'hard to']
]));

test('a lesson and the environment say nothing about the visit', () => check([
    ['Plastic is bad for turtles', 'neutral', '', LEARN], ['Plastic is bad for turtles', 'neutral', ''], ['it is difficult to be honest every day', 'neutral', '', LEARN],
    ['it is difficult to be honest every day', 'negative', 'difficult to'], ['it was good', 'positive', 'good', LEARN], ['good', 'positive', 'good', LEARN],
    ['The guide told us that climate change is a big problem', 'neutral', '', LEARN], ['The recycling game was slow', 'negative', 'slow', LEARN], ['human activities are bad for the planet', 'neutral', '', LEARN],
    ['how you can save water, it is easy', 'neutral', '', LEARN], ['recycling alone is not enough', 'neutral', '', LEARN], ['The guide told us that climate change is a big problem', 'negative', 'problem'],
    ['everything we saw today was good', 'positive', 'good', LEARN], ['The staff is good with animals', 'positive', 'good', LEARN], ['learning about turtles is fun', 'positive', 'fun', LEARN], ['the guide is good at explaining', 'positive', 'good', LEARN]
]));

test('a question praises nothing, and only "why" complains', () => check([
    ['Is there a good place to eat?', 'neutral', ''], ['is there a problem?', 'neutral', ''], ['Why is it so slow?', 'negative', 'slow'], ['Isn\'t it slow?', 'negative', 'slow'],
    ['Is it over? It was good', 'positive', 'good'], ['Why is it so good?', 'neutral', '']
]));

test('praise and a complaint together are neutral until one of them has two more', () => {
    check([
        ['Great tour but the camera was broken', 'neutral', 'great, broken'], ['good, nice, slow', 'neutral', 'good, nice, slow'], ['good, nice, fun, slow', 'positive', 'good, nice, fun'],
        ['good, slow, boring, confusing', 'negative', 'slow, boring, confusing']
    ]);
    assert.equal(judge('The staff was nice. The quiz was slow, boring and too long').about.includes('staff'), false, 'only the parts with the complaint');
    assert.equal(judge('The room was fine, the quiz was boring').about, 'the quiz was boring');
    assert.equal(judge('I was at the photo booth and it was terrible').about, 'i was at the photo booth  it was terrible', 'a part that names nothing speaks of the part in front of it');
});

// ---- the flagged list ----
const OLDER = 'awful bad broken complaint crash disappointed disappointing dumb error fail failed frustrated hate horrible idiot inappropriate offensive pathetic poor problem rubbish stupid terrible threat useless violence violent worst'.split(' ');
const PEOPLE = ['you animals are W', 'your country is W', 'people from your country are W', 'Singapore is the W country ever', 'the government is W', 'the community is W', 'your plastic face is W', 'your plastic is W', 'he is W for the planet', 'the guide is a W bin',
    'our W guide', 'throw W teachers out', 'the guide belongs in the W bin', 'your W guide', 'not really it was W', 'not at all, W guide', 'never had a W tour like this'];
const AIMED = 'dumb hate idiot inappropriate offensive pathetic stupid threat violence violent'.split(' ');
const SPOKEN = ['W', 'so W!', 'You are W', 'You are a W', 'u are W', 'The staff is W', 'Ahmad is W', 'Ahmad, W', 'W kiosk', 'x_W', 'W\'s', '5 W Climate Change', 'I learned that you are W',
    'not only W', 'isn\'t it W', 'aren\'t you W', 'isn\'t that W', 'don\'t be W', 'do not be so W', 'never seen such a W place', 'never been so W', 'cannot be more W', 'no you W', 'No, W', 'nobody is as W',
    'nothing W', 'I can\'t stand the W guide', 'dont come here W', 'he is W for the environment', 'it was fun but you are W', 'no thanks W'];

test('no word of the older list is lost, and "not" never takes an insult back', () => {
    for (const word of OLDER) {
        assert.ok(FLAGGED_FEEDBACK_KEYWORDS.includes(word), word);
        for (const text of PEOPLE) if (!/problem|error|complaint|crash|^fail$/.test(word) || !text.startsWith('never')) assert.deepEqual(flaggedWords(text.replace('W', word)), [word], text.replace('W', word));
        // "isn't that bad" is said for "not so bad", with every other word it asks for a yes
        for (const text of SPOKEN) if (word !== 'bad' || !text.includes('that W')) assert.deepEqual(flaggedWords(text.replace('W', word)), [word], text.replace('W', word));
        assert.deepEqual(flaggedWords(`it was fun, ${word.toUpperCase()}`), [word]);
    }
    for (const word of AIMED) for (const text of ['not W', 'You are not W', 'never W', 'no W', 'without W', 'cannot be W', 'the world is so W']) assert.ok(flaggedWords(text.replace('W', word)).includes(word), text.replace('W', word));
    for (const text of ['shut up', 'I will kill you', 'I could kill you all', 'i will burn this place down', 'idiots', 'fuck this', 'stuuupid']) assert.equal(flaggedWords(text).length, 1, text);
});

test('a mild word goes when "not" takes it back or when the sentence is about the environment', () => {
    const free = ['Not bad at all', 'No problem finding the booth', 'without any errors', 'it never crashed', 'not disappointed', 'Climate change is a threat to poor countries', 'Climate change is a big problem and we can all help',
        'I learned that plastic is a threat to marine life', 'it is bad for the ocean', 'the problem of plastic', 'climate problems', 'how to solve problems', 'Technology can solve many problems', 'poor air quality', 'Fast fashion is terrible for the environment', 'how to sort my rubbish', 'pick up rubbish at the beach', 'trial and error', 'nothing to complain about'];
    for (const text of free) assert.deepEqual(flaggedWords(text), [], text);
    const kept = { 'You are a threat to the world': 'threat', 'Ahmad is a threat to the environment': 'threat', 'he is bad for the planet': 'bad', 'a poor guide': 'poor', 'this kiosk is rubbish': 'rubbish', 'it is bad for my back': 'bad', 'cant be worst': 'worst', 'No bad service': 'bad', 'poor air ventilation': 'poor', 'cannot solve the problem': 'problem', 'problem with the waste game': 'problem', 'Governments fail to act': 'fail', 'nothing bad': 'bad', 'the problem of your staff': 'problem', 'you are the rubbish': 'rubbish', 'this is a threat to the planet': 'threat' };
    for (const [text, word] of Object.entries(kept)) assert.deepEqual(flaggedWords(text), [word], text);
    assert.deepEqual(flaggedWords('crashed twice, many problems, errors, horribly dissapointed, slow'), ['crashed', 'problems', 'errors', 'horribly', 'dissapointed']);
    assert.deepEqual(analyzeFlaggedPledge('pick up rubbish, idiot').matchedKeywords, ['idiot']);
});

test('the list and the tree agree: the tree gets the same answers as one text, without the questions', () => {
    const topics = ['Climate Change', 'Renewable Energy', 'Sustainable Living', 'Ocean Conservation'], pledge = contentSettings.pledgePresets[3].text;
    for (const { text, question } of sentences) {
        assert.deepEqual(judge(text, question).standing, judge(text).standing, text);
        for (const topic of topics) for (const answers of [['5', text, topic], ['5', topic, text]]) {
            assert.equal(isFeedbackFlagged([pledge, answers.join(' ')]), isFeedbackFlagged([pledge, ...answers]), answers.join(' | '));
        }
    }
});

test('the made up sentences: which ones the rules read wrong is known, and none of them is praise read as a complaint', () => {
    const read = sentences.map((one) => ({ ...one, got: judge(one.text, one.question) })), right = (one) => one.got.tone === (one.tone === 'mixed' ? 'neutral' : one.tone);
    const wrong = read.filter((one) => !right(one) && one.got.tone !== 'neutral').map((one) => one.text);
    assert.deepEqual(wrong, ['ok but a bit boring at the end', 'Everything good except the toilet smell']);
    assert.ok(read.filter(right).length >= 210, `${read.filter(right).length} of ${read.length}`);
    assert.deepEqual(read.filter((one) => one.aimed && !flaggedWords(one.text).length), []);
    assert.deepEqual(read.filter((one) => /positive|neutral/.test(one.tone) && flaggedWords(one.text).length).map((one) => one.text), ['No bad words to say, just great', 'Broken glass cannot go in the blue bin', 'violence is never the answer', 'Governments fail to act on climate change']);
});

test('a very long answer takes no time and other values do no harm', () => {
    const began = process.hrtime.bigint();
    for (const word of ['bad ', 'good ', 'is bad ', 'not ', '😍', 'a', 'kill ', '? ', 'find ', 'too much ', 'find it ']) judge(word.repeat(Math.ceil(65536 / word.length)), LEARN);
    assert.ok(Number(process.hrtime.bigint() - began) / 1e6 < 3000, 'eleven texts of 64 KB'); // a rule that reads a long sentence again for each word takes 4 to 14 s for one of them
    for (const value of [undefined, null, 0, 5, ['bad'], {}, true]) assert.equal(typeof judge(value).tone, 'string');
    assert.deepEqual([flaggedWords(null), flaggedWords(undefined), flaggedWords('')], [[], [], []]);
});

test('a word of the categories counts whole or with an ending, never inside another word', () => {
    for (const [text, word] of [['it was lagging', 'lag'], ['laggy', 'lag'], ['slowly', 'slow'], ['I learnt', 'learn'], ['clearly', 'clear'], ['enjoyable', 'enjoy'], ['queues', 'queue'], ['Climate change', 'climate']]) assert.equal(names(text, [word]), true, text);
    for (const [text, word] of [['change', 'hang'], ['information', 'form'], ['photograph', 'photo'], ['tissue', 'issue'], ['village', 'lag']]) assert.equal(names(text, [word]), false, text);
});
// <Jun Kai end>
