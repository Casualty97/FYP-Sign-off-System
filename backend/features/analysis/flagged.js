// Owner: Role 3, Jun Kai. Previous team: Yu Kang (2).
// - Flagged feedback analysis:
//   * Added keyword-based flagging for potential issues (e.g. "bad", "worst", "disappointed") (Done by Yu Kang)
//   * Admin dashboard highlights flagged feedback for review (Done by Yu Kang)

// <Jun Kai start>
// The words and the rules around them ("not bad", "a threat to poor countries") stand in wordRules.js. The question is never
// used here, because the tree asks without it: the list and the tree have to give the same answer.
const { flaggedWords, FLAGGED_WORDS: FLAGGED_FEEDBACK_KEYWORDS } = require('./wordRules');

function normalizeFlaggedText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

const answer = (text, matchedKeywords) => ({ flagged: matchedKeywords.length > 0, matchedKeywords, text: normalizeFlaggedText(text) });
const analyzeFlaggedFeedbackText = (text) => answer(text, flaggedWords(text));

// in a pledge "rubbish" is what a visitor picks up: one of the pledges that the kiosk suggests says so
// (pledgePresets in backend/config/defaults/parametersConfig.json). In an answer the word is still a complaint.
const analyzeFlaggedPledge = (text) => answer(text, flaggedWords(text).filter((word) => word !== 'rubbish'));

// one submission: its pledge first, then its answers
function isFeedbackFlagged(textValues) {
    const [pledge, ...answers] = Array.isArray(textValues) ? textValues : [textValues];
    return analyzeFlaggedPledge(pledge).flagged || answers.some((text) => analyzeFlaggedFeedbackText(text).flagged);
}

module.exports = {
    FLAGGED_FEEDBACK_KEYWORDS,
    analyzeFlaggedFeedbackText,
    analyzeFlaggedPledge,
    isFeedbackFlagged,
    normalizeFlaggedText
};
// <Jun Kai end>
