// Owner: Role 3, Jun Kai.
// Unit tests for the word check of a pledge (detectPledgeSentimentRule in backend/features/feedback/pledgeSentiment.js),
// which decides without AI whether a pledge waits for approval on the pledge board. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { detectPledgeSentimentRule, getModerationStatus } = require('../../backend/features/feedback/pledgeSentiment');
const { contentSettings } = require('../../backend/config/defaults/parametersConfig.json');

const status = (text) => getModerationStatus(detectPledgeSentimentRule(text).sentiment);

test('nobody waits for approval because of a pledge that the kiosk suggests', () => {
    const presets = contentSettings.pledgePresets.map((preset) => preset.text);
    assert.ok(presets.some((text) => /whenever/.test(text)), 'one of the suggestions holds the word whenever');
    assert.deepEqual(presets.filter((text) => status(text) !== 'approved'), []);
});

test('a bad word inside another word is no complaint', () => {
    for (const text of ['Switch off lights whenever I go', 'No soap with phosphate', 'A bus trip to Hyderabad', 'An unbroken streak of walks']) {
        assert.equal(status(text), 'approved', text);
    }
});

test('a complaint still waits for approval, also with an ending and next to a sign', () => {
    for (const text of ['I will never do this', 'NEVER!', '"never"', '1never', '_never', 'I hated it', 'So many problems', 'A wasteful day', 'This is rubbish.', "I can't do it", 'It is not going to work', 'whenever I come it is boring']) {
        assert.equal(status(text), 'pending', text);
    }
});
// <Jun Kai end>
