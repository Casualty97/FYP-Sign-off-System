// Owner: Role 3, Jun Kai. Previous team: Yu Kang (2).
// - Flagged feedback analysis:
//   * Added keyword-based flagging for potential issues (e.g. "bad", "worst", "disappointed") (Done by Yu Kang)
//   * Admin dashboard highlights flagged feedback for review (Done by Yu Kang)

const FLAGGED_FEEDBACK_KEYWORDS = [
    'awful',
    'bad',
    'broken',
    'complaint',
    'crash',
    'disappointed',
    'disappointing',
    'dumb',
    'error',
    'fail',
    'failed',
    'frustrated',
    'hate',
    'horrible',
    'idiot',
    'inappropriate',
    'offensive',
    'pathetic',
    'poor',
    'problem',
    'rubbish',
    'stupid',
    'terrible',
    'threat',
    'useless',
    'violence',
    'violent',
    'worst'
];

// <Jun Kai start> in a pledge "rubbish" is what a visitor picks up: one of the pledges that the kiosk suggests says so
// (pledgePresets in backend/config/defaults/parametersConfig.json). In an answer the word is still a complaint.
const PLEDGE_KEYWORDS = FLAGGED_FEEDBACK_KEYWORDS.filter((word) => word !== 'rubbish');
// <Jun Kai end>

function normalizeFlaggedText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// <Jun Kai start>
// The wall page asks for every feedback row every few seconds, so each word's pattern is built once
// and kept here, instead of again for every word of every row. Same matches as before.
const compiledKeywords = new Map();

function compileKeyword(keyword) {
    let compiled = compiledKeywords.get(keyword);
    if (compiled) return compiled;
    const normalizedKeyword = normalizeFlaggedText(keyword).toLowerCase();
    compiled = {
        normalizedKeyword,
        pattern: normalizedKeyword && !normalizedKeyword.includes(' ')
            ? new RegExp(`(^|[^a-z0-9])${escapeRegExp(normalizedKeyword)}([^a-z0-9]|$)`, 'i')
            : null
    };
    if (compiledKeywords.size >= 500) compiledKeywords.clear();
    compiledKeywords.set(keyword, compiled);
    return compiled;
}

// lowerText is already normalized and lower case
function keywordMatches(lowerText, keyword) {
    const { normalizedKeyword, pattern } = compileKeyword(keyword);

    if (!lowerText || !normalizedKeyword) {
        return false;
    }

    if (!pattern) {
        return lowerText.includes(normalizedKeyword);
    }

    return pattern.test(lowerText);
}

function getFlaggedKeywordMatches(text, keywords = FLAGGED_FEEDBACK_KEYWORDS) {
    const normalizedText = normalizeFlaggedText(text);
    if (!normalizedText) return [];

    const lowerText = normalizedText.toLowerCase();
    return keywords.filter(keyword => keywordMatches(lowerText, keyword));
}
// <Jun Kai end>

function analyzeFlaggedFeedbackText(text, keywords = FLAGGED_FEEDBACK_KEYWORDS) {
    const normalizedText = normalizeFlaggedText(text);
    const matchedKeywords = getFlaggedKeywordMatches(normalizedText, keywords);

    return {
        flagged: matchedKeywords.length > 0,
        matchedKeywords,
        text: normalizedText
    };
}

// <Jun Kai start>
const analyzeFlaggedPledge = (text) => analyzeFlaggedFeedbackText(text, PLEDGE_KEYWORDS);

// one submission: its pledge first, then its answers
function isFeedbackFlagged(textValues) {
    const [pledge, ...answers] = Array.isArray(textValues) ? textValues : [textValues];
    return analyzeFlaggedPledge(pledge).flagged || answers.some((text) => analyzeFlaggedFeedbackText(text).flagged);
}
// <Jun Kai end>

module.exports = {
    FLAGGED_FEEDBACK_KEYWORDS,
    analyzeFlaggedFeedbackText,
    analyzeFlaggedPledge, // <Jun Kai/>
    getFlaggedKeywordMatches,
    isFeedbackFlagged,
    normalizeFlaggedText
};
