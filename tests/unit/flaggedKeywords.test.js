// Owner: Role 3, Jun Kai.
// Unit tests for the flagged word check that hides feedback from the wall (backend/features/analysis/flagged.js) and for
// the search for whole words (names in wordRules.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeFlaggedFeedbackText, isFeedbackFlagged } = require('../../backend/features/analysis/flagged');
const { names } = require('../../backend/features/analysis/wordRules');

const found = (text) => analyzeFlaggedFeedbackText(text).matchedKeywords;

test('a word only counts as a whole word, in any case', () => {
    assert.deepEqual(found('So BAD!'), ['bad']);
    assert.deepEqual(found('not bad, worst-case'), ['worst']);
    assert.deepEqual(found('bad, worst-case'), ['bad', 'worst']);
    assert.deepEqual(found('my badge'), []);
    assert.deepEqual(found('bad1 1bad'), []);
    assert.deepEqual(found('x_bad'), ['bad']);
    assert.deepEqual(found('onerror stupidity'), []);
    assert.deepEqual(found('(error) FAILED'), ['error', 'failed']);
});

test('empty text and empty words never match', () => {
    for (const value of ['', '   ', null, undefined, 0]) {
        assert.deepEqual(analyzeFlaggedFeedbackText(value), { flagged: false, matchedKeywords: [], text: '' });
    }
    assert.equal(names('bad, really', ['', '   ']), false);
});

test('spaces are tidied and a word list with spaces matches the phrase', () => {
    assert.deepEqual(analyzeFlaggedFeedbackText('  so \n\t BAD  day '), { flagged: true, matchedKeywords: ['bad'], text: 'so BAD day' });
    const which = (text, list) => list.filter((word) => names(text, [word]));
    assert.deepEqual(which('A bad day', ['bad day', 'good day']), ['bad day']);
    assert.deepEqual(which('c++ and a.b', ['c++', 'a.b', 'x|y']), ['c++', 'a.b']);
    assert.deepEqual(which('axb', ['a.b']), []);
    assert.deepEqual(which('Climate change, more information and a photograph', ['hang', 'form', 'photo', 'climate']), ['climate']);
    assert.deepEqual(which('two photos, it crashed and was laggy', ['photo', 'crash', 'lag', 'queue']), ['photo', 'crash', 'lag']);
});

test('the same word list gives the same answer when it is used many times', () => {
    const list = ['Rubbish', 'awful day'];
    for (let i = 0; i < 3; i++) {
        assert.equal(names('an awful day', list), true);
        assert.equal(names('RUBBISH', list), true);
        assert.equal(names('fine', list), false);
        assert.deepEqual(found('RUBBISH, an awful  day'), ['rubbish', 'awful']);
    }
});

test('feedback is flagged when its comment or one of its answers has a word', () => {
    assert.equal(isFeedbackFlagged(['Great tour', 'useless']), true);
    assert.equal(isFeedbackFlagged(['Great tour', null]), false);
    assert.equal(isFeedbackFlagged('terrible'), true);
});
// <Jun Kai end>
