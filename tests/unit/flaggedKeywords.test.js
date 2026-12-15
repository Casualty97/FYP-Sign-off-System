// Owner: Role 3, Jun Kai.
// Unit tests for the flagged word check that hides feedback from the wall (backend/features/analysis/flagged.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    analyzeFlaggedFeedbackText,
    getFlaggedKeywordMatches,
    isFeedbackFlagged
} = require('../../backend/features/analysis/flagged');

test('a word only counts as a whole word, in any case', () => {
    assert.deepEqual(getFlaggedKeywordMatches('So BAD!'), ['bad']);
    assert.deepEqual(getFlaggedKeywordMatches('not bad, worst-case'), ['bad', 'worst']);
    assert.deepEqual(getFlaggedKeywordMatches('my badge'), []);
    assert.deepEqual(getFlaggedKeywordMatches('bad1 1bad'), []);
    assert.deepEqual(getFlaggedKeywordMatches('x_bad'), ['bad']);
    assert.deepEqual(getFlaggedKeywordMatches('onerror stupidity'), []);
    assert.deepEqual(getFlaggedKeywordMatches('(error) FAILED'), ['error', 'failed']);
});

test('empty text and empty words never match', () => {
    for (const value of ['', '   ', null, undefined, 0]) {
        assert.deepEqual(analyzeFlaggedFeedbackText(value), { flagged: false, matchedKeywords: [], text: '' });
    }
    assert.deepEqual(getFlaggedKeywordMatches('bad', ['', '   ']), []);
});

test('spaces are tidied and a word list with spaces matches the phrase', () => {
    assert.deepEqual(analyzeFlaggedFeedbackText('  so \n\t BAD  day '), { flagged: true, matchedKeywords: ['bad'], text: 'so BAD day' });
    assert.deepEqual(getFlaggedKeywordMatches('A  bad   day', ['bad day', 'good day']), ['bad day']);
    assert.deepEqual(getFlaggedKeywordMatches('c++ and a.b', ['c++', 'a.b', 'x|y']), ['c++', 'a.b']);
    assert.deepEqual(getFlaggedKeywordMatches('axb', ['a.b']), []);
});

test('the same word list gives the same answer when it is used many times', () => {
    const list = ['Rubbish', 'awful day'];
    for (let i = 0; i < 3; i++) {
        assert.deepEqual(getFlaggedKeywordMatches('RUBBISH, an awful  day', list), ['Rubbish', 'awful day']);
        assert.deepEqual(getFlaggedKeywordMatches('fine', list), []);
    }
});

test('feedback is flagged when its comment or one of its answers has a word', () => {
    assert.equal(isFeedbackFlagged(['Great tour', 'useless']), true);
    assert.equal(isFeedbackFlagged(['Great tour', null]), false);
    assert.equal(isFeedbackFlagged('terrible'), true);
});
// <Jun Kai end>
