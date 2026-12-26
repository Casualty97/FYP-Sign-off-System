// Owner: Role 3, Jun Kai.
// <Jun Kai start> The summary on Feedback Reports, in plain sentences. Fixed rules, the same for every analysis mode:
// fewer than TOO_FEW responses have no overall tone, a tone needs more than half of all responses, everything else is mixed.
// A topic counts as common when at least two responses name it. The numbers are always told, no score is made up.
const TOO_FEW = 5;
const MANY_NEGATIVE = 0.35;

const DAY = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric' });
const count = (value) => Math.max(0, Math.floor(Number(value) || 0));
const responses = (n, what = 'response') => `${n} ${what}${n === 1 ? '' : 's'}`;
const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

// read: how many answers were read. When no opinion was found in some of them, the sentence speaks of opinions
function toneOf(sentiment, read) {
    const [positive, neutral, negative] = ['positive', 'neutral', 'negative'].map((key) => count(sentiment && sentiment[key]));
    const total = positive + neutral + negative;
    const what = read > total ? 'opinion' : 'response';
    if (total === 0 && read > 0) return { tone: 'none', text: `No opinion about the visit was found in the ${read === 1 ? 'one answer' : `${read} answers`}.` };
    if (total === 0) return { tone: 'none', text: 'There are no written responses to analyse yet.' };
    if (total < TOO_FEW) return { tone: 'few', text: `Only ${responses(total, what)}, too few to speak of an overall tone.` };
    const most = Object.entries({ positive, neutral, negative }).find(([, n]) => n > total / 2);
    if (!most) return { tone: 'mixed', text: `The ${what}s are mixed: ${positive} positive, ${neutral} neutral and ${negative} negative.` };
    const [tone, n] = most;
    return { tone, text: n === total ? `All ${total} ${what}s are ${tone}.` : `Most ${what}s are ${tone} (${n} of ${total}).` };
}

// topics come sorted, the most named one first
function topicText(topics, { most, none }) {
    const top = topics.length ? count(topics[0].count) : 0;
    if (top < 2) return none;
    const names = topics.filter((topic) => count(topic.count) === top).map((topic) => String(topic.label).toLowerCase());
    return `${most}: ${list(names)} (${responses(top)}${names.length > 1 ? ' each' : ''}).`;
}

// which feedback was read: archived and deleted records are never part of it
function periodOf(items) {
    let from = Infinity, to = -Infinity;
    for (const item of items) {
        const at = item && item.date ? new Date(item.date).getTime() : NaN;
        if (Number.isFinite(at)) { from = Math.min(from, at); to = Math.max(to, at); }
    }
    if (!Number.isFinite(from)) return 'Feedback that is not archived';
    const [first, last] = [DAY.format(from), DAY.format(to)];
    return `${first === last ? first : `${first} to ${last}`}, without archived feedback`;
}

// pledgesLeftOut: a pledge says nothing about the visit, the page only tells how many are not in these numbers
function feedbackSummary(items, sentiment, concerns, compliments, pledgesLeftOut = 0, answers = items) {
    const { tone, text } = toneOf(sentiment, answers.length);
    const topics = tone === 'none' ? [] : [
        topicText(concerns, { most: 'Named most often as a concern', none: 'No common concern was found.' }),
        topicText(compliments, { most: 'Praised most often', none: 'No common compliment was found.' })
    ];
    return { tone, text: [text, ...topics].join(' '), period: periodOf(answers), pledgesLeftOut, answersRead: answers.length };
}

// true when the share of negative responses alone is worth a suggested action
const manyNegative = (sentiment) => count(sentiment.total) >= TOO_FEW && count(sentiment.negative) / count(sentiment.total) >= MANY_NEGATIVE;

module.exports = { feedbackSummary, manyNegative, TOO_FEW, MANY_NEGATIVE };
// <Jun Kai end>
