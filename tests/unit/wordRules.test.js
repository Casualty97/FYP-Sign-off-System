// Owner: Role 3, Jun Kai.
// Unit tests for the word rules (backend/features/analysis/wordRules.js): the tone, the reason for it, and that no word
// of the older list of flagged words is lost. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, flaggedWords, FLAGGED_WORDS } = require('../../backend/features/analysis/wordRules');
const { analyzeFlaggedPledge, isFeedbackFlagged } = require('../../backend/features/analysis/flagged');
const { sentences, QUESTIONS } = require('./helpers/visitorSentences');
const { contentSettings } = require('../../backend/config/defaults/parametersConfig.json');

const LEARN = QUESTIONS.L, VISIT = QUESTIONS.E;
const says = (text, question = VISIT) => { const { tone, words } = judge(text, question); return [tone, words.join(', ')]; };
// every line: the text, its tone, the words that made it, and the question when it is not "How was your visit?"
const check = (cases) => { for (const [text, tone, words, question] of cases) assert.deepEqual(says(text, question), [tone, words], text); };

test('whole words with their endings, never a word inside another word', () => check([
    ['It was fun', 'positive', 'fun'], ['We enjoyed it', 'positive', 'enjoyed'], ['The screen crashed twice and I got angry', 'negative', 'crashed, angry'],
    ['I got my badge', 'neutral', ''], ['I will use less tissue paper', 'neutral', ''], ['The staff was unfriendly', 'negative', 'unfriendly'],
    ['sooooo boringgg', 'negative', 'boring'], ['gooood', 'positive', 'good'], ['👍👍', 'positive', '👍'], ['It’s great', 'positive', 'great'],
    ['the talk was too long', 'negative', 'too long'], ['too good', 'positive', 'good'], ['asdfghjkl', 'neutral', ''], ['', 'neutral', ''], [null, 'neutral', '']
]));

test('"not" turns a good word round and takes a bad word back', () => check([
    ['It was not good', 'negative', 'not good'], ['didn\'t enjoy it', 'negative', 'didnt enjoy'], ['No fun at all', 'negative', 'no fun'],
    ['I do not think the staff was helpful', 'negative', 'not think the staff was helpful'], ['no one was friendly', 'negative', 'nobody was friendly'],
    ['The kiosk did not crash', 'neutral', ''], ['It was never boring', 'neutral', ''], ['we got through without any error', 'neutral', ''],
    ['I did not see any problem', 'neutral', ''], ['the camera did not work', 'negative', 'not work'], ['the camera works', 'neutral', ''],
    // it reaches only its own part of the sentence, and only a few words
    ['No, it was good', 'positive', 'good'], ['not slow but boring', 'negative', 'boring'], ['did not sit down in the nice chair', 'neutral', ''],
    ['no it was good', 'neutral', ''], ['do not go there again because it is bad', 'negative', 'bad']
]));

test('"not" about something else turns nothing', () => check([
    ['I did not expect it to be this good', 'positive', 'good'], ['Not only fun', 'positive', 'fun'], ['Never had so much fun', 'positive', 'fun'],
    ['never had such a terrible day', 'negative', 'terrible'], ['isn\'t it awful', 'negative', 'awful'], ['can\'t be more disappointed', 'negative', 'disappointed'],
    ['would be nice to have chairs', 'neutral', ''], ['please make it more fun', 'neutral', ''], ['I thought it would be boring', 'neutral', '']
]));

test('fixed phrases are read before the single words', () => check([
    ['Not bad at all', 'positive', 'not bad'], ['can\'t wait to come back', 'positive', 'cant wait'], ['No complaints', 'positive', 'no complaints'],
    ['no problem', 'neutral', ''], ['waste of time', 'negative', 'waste of time'], ['It could be better', 'negative', 'could be better'],
    ['worth it', 'positive', 'worth it'], ['not worth it', 'negative', 'not worth it'], ['good morning', 'neutral', ''], ['It is hard to use', 'negative', 'hard to']
]));

test('a lesson and the environment say nothing about the visit', () => check([
    ['Plastic is bad for turtles', 'neutral', '', LEARN], ['Plastic is bad for turtles', 'neutral', ''], ['it is difficult to be honest every day', 'neutral', '', LEARN],
    ['it is difficult to be honest every day', 'negative', 'difficult to'], ['it was good', 'positive', 'good', LEARN], ['good', 'positive', 'good', LEARN],
    ['The staff is good with animals', 'positive', 'good', LEARN], ['learning about turtles is fun', 'positive', 'fun', LEARN], ['the guide is good at explaining', 'positive', 'good', LEARN]
]));

test('a question praises nothing, and only "why" complains', () => check([
    ['Is there a good place to eat?', 'neutral', ''], ['is there a problem?', 'neutral', ''], ['Why is it so slow?', 'negative', 'slow'], ['Isn\'t it slow?', 'negative', 'slow'],
    ['Is it over? It was good', 'positive', 'good']
]));

test('praise and a complaint together are neutral until one of them has two more', () => {
    check([
        ['Great tour but the camera was broken', 'neutral', 'great, broken'], ['good, nice, slow', 'neutral', 'good, nice, slow'], ['good, nice, fun, slow', 'positive', 'good, nice, fun'],
        ['good, slow, boring, confusing', 'negative', 'slow, boring, confusing']
    ]);
    assert.equal(judge('The staff was nice. The quiz was slow, boring and too long').about.includes('staff'), false, 'only the parts with the complaint');
    assert.equal(judge('The staff was slow').about, 'the staff was slow');
});

// ---- the flagged list ----
const OLDER = 'awful bad broken complaint crash disappointed disappointing dumb error fail failed frustrated hate horrible idiot inappropriate offensive pathetic poor problem rubbish stupid terrible threat useless violence violent worst'.split(' ');
const AIMED = 'dumb hate idiot inappropriate offensive pathetic stupid threat violence violent'.split(' ');
const SPOKEN = ['W', 'so W!', 'You are W', 'You are a W', 'u are W', 'The staff is W', 'Ahmad is W', 'Ahmad, W', 'W kiosk', 'x_W', 'W\'s', '5 W Climate Change', 'I learned that you are W',
    'not only W', 'isn\'t it W', 'aren\'t you W', 'isn\'t that W', 'don\'t be W', 'do not be so W', 'never seen such a W place', 'never been so W', 'cannot be more W', 'no you W', 'No, W', 'nobody is as W',
    'nothing W', 'I can\'t stand the W guide', 'dont come here W', 'he is W for the environment', 'it was fun but you are W', 'no thanks W'];

test('no word of the older list is lost, and "not" never takes an insult back', () => {
    for (const word of OLDER) {
        assert.ok(FLAGGED_WORDS.includes(word), word);
        // "isn't that bad" is said for "not so bad", with every other word it asks for a yes
        for (const text of SPOKEN) if (word !== 'bad' || !text.includes('that W')) assert.deepEqual(flaggedWords(text.replace('W', word)), [word], text.replace('W', word));
        assert.deepEqual(flaggedWords(`it was fun, ${word.toUpperCase()}`), [word]);
    }
    for (const word of AIMED) for (const text of ['not W', 'You are not W', 'never W', 'no W', 'without W', 'cannot be W', 'the world is so W']) assert.equal(flaggedWords(text.replace('W', word)).includes(word), word !== 'threat' || !/world/.test(text), text.replace('W', word));
    for (const text of ['shut up', 'I will kill you', 'idiots', 'fuck this']) assert.equal(flaggedWords(text).length, 1, text);
});

test('a mild word goes when "not" takes it back or when the sentence is about the environment', () => {
    const free = ['Not bad at all', 'No problem finding the booth', 'without any errors', 'it never crashed', 'not disappointed', 'Climate change is a threat to poor countries', 'Climate change is a big problem and we can all help',
        'I learned that plastic is a threat to marine life', 'it is bad for the ocean', 'the problem of plastic', 'climate problems', 'how to solve problems', 'Governments fail to act on climate change', 'how to sort my rubbish', 'the rubbish bin', 'trial and error'];
    for (const text of free) assert.deepEqual(flaggedWords(text), [], text);
    const kept = { 'You are a threat to the world': 'threat', 'Ahmad is a threat to the environment': 'threat', 'he is bad for the planet': 'bad', 'a poor guide': 'poor', 'this kiosk is rubbish': 'rubbish', 'it is bad for my back': 'bad', 'cant be worst': 'worst', 'No bad service': 'bad' };
    for (const [text, word] of Object.entries(kept)) assert.deepEqual(flaggedWords(text), [word], text);
    assert.deepEqual(flaggedWords('crashed twice, many problems, errors'), ['crashed', 'problems', 'errors']);
    assert.deepEqual(analyzeFlaggedPledge('pick up rubbish, idiot').matchedKeywords, ['idiot']);
});

test('the list and the tree agree: the tree gets the same answers as one text, without the questions', () => {
    const topics = ['Climate Change', 'Renewable Energy', 'Sustainable Living', 'Ocean Conservation'], pledge = contentSettings.pledgePresets[3].text;
    for (const { text, question } of sentences) {
        assert.deepEqual(judge(text, question).flagged, judge(text).flagged, text);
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
    assert.deepEqual(read.filter((one) => one.aimed && !one.got.flagged.length), []);
    assert.deepEqual(read.filter((one) => /positive|neutral/.test(one.tone) && one.got.flagged.length).map((one) => one.text), ['No bad words to say, just great', 'Broken glass cannot go in the blue bin', 'violence is never the answer']);
});

test('a very long answer takes no time and other values do no harm', () => {
    const began = process.hrtime.bigint();
    for (const word of ['bad ', 'good ', 'is bad ', 'not ', '😍', 'a', 'kill ', '? ']) judge(word.repeat(Math.ceil(65536 / word.length)), LEARN);
    assert.ok(Number(process.hrtime.bigint() - began) / 1e6 < 3000, 'eight texts of 64 KB'); // one part of a sentence that is read again for each word takes 10 s
    for (const value of [undefined, null, 0, 5, ['bad'], {}, true]) assert.equal(typeof judge(value).tone, 'string');
    assert.deepEqual([flaggedWords(null), flaggedWords(undefined), flaggedWords('')], [[], [], []]);
});
// <Jun Kai end>
