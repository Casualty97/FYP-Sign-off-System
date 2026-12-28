// Owner: Role 3, Jun Kai. Previous team: Yu Kang (2).
// - Flagged feedback analysis:
//   * Added keyword-based flagging for potential issues (e.g. "bad", "worst", "disappointed") (Done by Yu Kang)
//   * Admin dashboard highlights flagged feedback for review (Done by Yu Kang)

const { judge } = require('./wordRules'); // <Jun Kai/>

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

// <Jun Kai start>
// A word counts with its endings ("crashed", "idiots"). These are typing mistakes, and insults and threats that the list lacks
const MORE_WORDS = ['terribl', 'terible', 'horribl', 'horible', 'disappoint', 'dissapoint', 'disapoint', 'frustrat', 'moron', 'bastard', 'bitch', 'asshole', 'fuck', 'shit', 'retard',
    'shut up', 'kill', 'beat', 'punch', 'stab', 'burn', 'bomb'];
// The tree asks for every leaf every few seconds and most texts hold none of the words, so they get this quick look only
const MAYBE = new RegExp(`${[...FLAGGED_FEEDBACK_KEYWORDS, ...MORE_WORDS].join('|').replace('shut up', 'shut')}|([a-z])\\1\\1`, 'i');

// "not bad" and "plastic is a threat to turtles" are left out by the rules of wordRules.js. The question is not used,
// because the tree gets all answers of a visitor as one text without the questions
function getFlaggedKeywordMatches(text, keywords) {
    if (!text) return [];
    const plain = String(text).normalize('NFKC').replace(/[\p{Cf}\0]/gu, ''); // a letter that nobody sees, or a wide one, does not hide a word
    if (!MAYBE.test(plain)) return [];
    return judge(plain).standing.filter((word) => [...keywords, ...MORE_WORDS].some((start) => word.startsWith(start)));
}
// <Jun Kai end>

function analyzeFlaggedFeedbackText(text, keywords = FLAGGED_FEEDBACK_KEYWORDS) {
    const normalizedText = normalizeFlaggedText(text);
    const matchedKeywords = getFlaggedKeywordMatches(text, keywords); // <Jun Kai/>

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
    // yes or no is enough here: the tree asks for every leaf, so no text is made ready to be shown
    const flagged = (text, keywords) => getFlaggedKeywordMatches(text, keywords).length > 0;
    return flagged(pledge, PLEDGE_KEYWORDS) || answers.some((text) => flagged(text, FLAGGED_FEEDBACK_KEYWORDS));
}
// <Jun Kai end>

module.exports = {
    FLAGGED_FEEDBACK_KEYWORDS,
    analyzeFlaggedFeedbackText,
    analyzeFlaggedPledge, // <Jun Kai/>
    isFeedbackFlagged,
    normalizeFlaggedText
};
