// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What a visitor's words say, worked out with plain rules: no library, no AI. The tone on Feedback Reports, the notice on
// the Dashboard and the list of flagged words (flagged.js) all ask judge(). It knows the words listed here and nothing
// else, so "neutral" also means "does not know": a neutral answer is better than a wrong one.
const set = (words) => new Set(words.trim().split(/\s+/));

// Every word stands with its usual endings and its common typing mistakes, so nothing is found inside another word.
// good, bad: about the visit, whatever else the sentence speaks of. goodOf, badOf: about the visit only when the sentence
// does not speak of the environment or of a lesson. needs: a complaint only after "not". A star: also a flagged word.
// hardOf and insult: flagged words that nothing takes back.
const WORDS = {
    good: `fun enjoy enjoys enjoyed enjoying enjoyable interesting intresting intersting excellent amazing amazin amazng awesome awsome
        wonderful fantastic superb outstanding brilliant impressed impressive informative insightful engaging entertaining cool cute
        lovely loved liked shiok inspiring inspired satisfied recommend recommended recomend exciting excited fascinating memorable
        delighted wow yay thanks thx tq bagus seronok menarik 👍 👏 😀 😃 😄 😁 😆 😊 🙂 😍 🥰 🤩 😎 🥳 🎉 💯 ❤ 💚 💙 💛`,
    goodOf: `good gud great nice best perfect beautiful happy glad love loves loving clean clear clearly easy helpful helpfull useful
        usefull friendly freindly smooth smoothly pleasant comfortable`,
    bad: `boring borring bored annoying annoyed annoy confusing confussing confused complicated *disappoint *disappoints *disappointed
        *disappointing *disappointment *dissapointed *dissapointing *disapointed *disapointing *frustrated *frustrating *frustration
        *crash *crashes *crashed *crashing *useless lag lags lagged lagging laggy glitch glitches glitchy stuck unfriendly unhelpful
        unclear unhappy uncomfortable uninteresting unpleasant unresponsive rude lousy sucks sucked lame meh tiring noisy crowded
        overcrowded smelly blur blurry upset mediocre regret dislike dislikes disliked ignored shouted scolded sian jialat teruk bosan 👎 😡 😠 🤬 🤮 😒 🙁 ☹`,
    badOf: `*bad *badly *poor *poorly *problem *problems *terrible *terribly *terible *horrible *horribly *horible *awful *worst *broken
        *rubbish *error *errors *fail *fails *failed *failing *failure *failures *complaint *complaints complain complains complained
        complaining issue issues worse difficult dirty messy ugly angry sad slow slowly missing hang hangs hanged hanging hung froze
        frozen freezing jam jammed`,
    hardOf: 'hate hates hated hating threat threats violence violent offensive inappropriate',
    insult: `idiot idiots idiotic stupid stupidly stupidest dumb dumber dumbest pathetic hateful moron morons bastard bastards bitch
        bitches asshole assholes fuck fucks fucked fucker fucking shit shitty retard retarded`,
    needs: `work works worked working load loads loading respond responds responding scan open submit print connect type press click find
        hear see read understand like worth help helps helped care explain explained told`
};

// Fixed phrases, read before single words, the longest first
const PHRASES = {
    good: `not bad|not too bad|not so bad|not that bad|isnt that bad|wasnt that bad|not half bad|not too shabby|no complaint|no complaints|cant wait|cannot wait|can not wait|
        cant complain|cannot complain|well done|good job|great job|good work|great work|nice work|thumbs up|couldnt be better|could not be better|
        cant be better|cannot be better|would recommend|definitely recommend|highly recommend|better than i|better than expected|even better|
        much better|worth it|worth the|worth a|keep it up|come again|coming back|will come back|will be back|visit again|learned a lot|learnt a lot|learned alot|learnt alot|learned so much|learnt so much|thank you|thank u`,
    goodOf: 'i like|we like|really like|would love',
    bad: `waste of time|waste of money|waste my time|waste our time|wasted my time|wasted our time|wasting my time|wasting our time|
        dont waste my time|dont waste your time|dont waste your money|never again|out of order|fed up|not enough|no use|for nothing|could be better|
        can be better|should be better|could have been better|should have been better|long wait|long queue|long queues|long line|keep loading|
        keeps loading|kept loading|expected better|expected more|expecting more|buang masa|cant be worse|couldnt be worse|cant get worse|cannot get worse`,
    badOf: 'hard to|difficult to|hard for|difficult for',
    insult: 'shut up|kill you|kill u|kill yourself|beat you up|beat u up|punch you|stab you',
    none: `not only|not just|no doubt|no thanks|no thank you|problem solving|solve problem|solve problems|solve the problem|solving problems|
        solving the problem|my best|our best|best friend|eco friendly|environmentally friendly|hard work|hard to say|trial and error|good morning|
        good afternoon|good evening|good night|good day|good luck|good habit|good habits|cool down|slow down|hang out|hang your|clean up|
        clean energy|clean water|clean air|can kill you|could kill you`
};
const TOO = set('long short small big loud quiet dark bright cold hot fast slow much many crowded hard easy difficult expensive few early late');

const NOT = set(`not dont doesnt didnt isnt arent wasnt werent cant cannot couldnt wont wouldnt shouldnt havent hasnt hadnt aint nor neither
    nothing nobody tak tidak no`);
const TAKES = set('never without zero'); // these take a word back and turn nothing: "never had a problem", "never nice" is not said
// "isn't it awful" asks for a yes
const ASKS = set('isnt arent wasnt werent'), ASKED = set('it this they he she you u we');
const DEGREE = set('a the any very really so real big major single more further technical serious');
// may stand between "not" and its word
const FILLERS = set(`${[...DEGREE].join(' ')} an that this too quite at all as be been being is are was were am it its have has had having get
    got feel felt find found even particularly super extremely actually exactly entirely completely always to seem seems of my our much think user i will`);
const NOUNS = set('problem problems error errors complaint complaints crash crashes failure failures');
// after these "not" is about something else: "I did not expect it to be this good"
const STOPS = set('expect expected expecting believe know knew realise realize realised realized imagine only just doubt wonder thought');
// a wish is no praise: "it would be nice if", "please make it more fun"
const WISHES = set('would could should wish hope if need needs please make more');
const BREAKS = set('but because although though however except cos coz yet while until and');

// what a lesson speaks of, and what a visit speaks of
const TOPICS = set(`climate environment environmental earth planet world globe global ocean oceans sea seas river rivers marine fish turtle
    turtles animal animals wildlife bird birds nature forest forests trees plants coral plastic plastics bag bags bottle bottles straw straws
    pollution carbon emission emissions co2 greenhouse warming temperature energy electricity solar waste litter littering trash recycle
    recycled recycling compost landfill country countries singapore society community poverty health drought flood floods haze air water soil
    oil fuel fossil future humans humanity economy fashion cars car vehicles sustainable sustainability conservation deforestation species
    ecosystem government governments`);
const VISIT = set(`kiosk kiosks screen screens touchscreen button buttons camera photo photos picture pictures printer qr app website tablet wifi
    tour tours visit trip guide guides staff speaker talk booth booths exhibit exhibits exhibition display displays game games quiz robot video
    videos activity activities place centre center room queue toilet toilets lift aircon sound music instructions service experience event tree
    you u`);
const VISITED = set('was were had very really so super quite here overall everything today');
const PEOPLE = set('country countries community communities people families children nation nations areas villages air soil water');
const SORTING = set('sort sorting throw throwing reduce reducing pick picking separate recycle bin my our their less up');

const PLAIN = new Map(), STARTS = new Map(); // word -> { kind, mild }; first word -> its phrases, the longest first
for (const [kind, list] of Object.entries(WORDS)) for (const word of set(list)) PLAIN.set(word.replace('*', ''), { kind, mild: word[0] === '*' });
for (const [kind, list] of Object.entries(PHRASES)) {
    for (const phrase of list.split('|')) { const parts = phrase.trim().split(' '); STARTS.set(parts[0], [...(STARTS.get(parts[0]) || []), { parts, kind }]); }
}
for (const list of STARTS.values()) list.sort((a, b) => b.parts.length - a.parts.length);
const known = (word) => [PLAIN, STARTS, NOT, TAKES, FILLERS].some((list) => list.has(word));

// Words, the signs of the lists, and '.' where a part of a sentence ends
const SIGNS = [...PLAIN.keys()].filter((word) => /[^a-z0-9]/.test(word)).join('|');
const PARTS = new RegExp(`([a-z0-9]+(?:'(?:t|s|m|d|re|ve|ll))?(?![a-z0-9])|[a-z0-9]+)|(${SIGNS})|[.,;:!?()\\n]+|\\s[-\\u2013\\u2014]+\\s`, 'gu');
function readWord(raw) {
    const word = raw.replace(/'(s|m|d|re|ve|ll)$/, '').replace("'", '');
    if (!/([a-z])\1\1/.test(word) || known(word)) return word;
    return [word.replace(/([a-z])\1{2,}/g, '$1$1'), word.replace(/([a-z])\1{2,}/g, '$1')].find(known) || word; // "gooood"
}

// The "not" or the wish in front of the word at i. near: it surely belongs to that word, because only filler words stand
// between them, or "any" does ("did not see any problem"). Not near and good: nobody can tell, so the word does not count
function before(words, i, good) {
    let far = 0, any = false, so = false;
    for (let k = i - 1; k >= 0 && far <= 3; k--) {
        const word = words[k];
        if (word === '.' || BREAKS.has(word) || STOPS.has(word)) return null;
        if (word === 'never' && so) return null; // "never had so much fun"
        if (word === 'no') return { word, at: k, near: words.slice(k + 1, i).every((one) => DEGREE.has(one)), turns: true };
        const next = words[k + 1], asks = ASKS.has(word) && (ASKED.has(next) || (next === 'that' && !good));
        if (asks || (next === 'be' && (word === 'dont' || (word === 'not' && words[k - 1] === 'do')))) return null; // "don't be useless" is said to somebody
        if (NOT.has(word)) return { word, at: k, near: far === 0 || any, turns: true };
        if (TAKES.has(word)) return { word, at: k, near: far === 0 };
        if (far === 0 && (good ? WISHES.has(word) : word === 'would')) return { word, at: k, wish: true };
        if (word === 'any' && far === 0 && !good) any = true;
        if (word === 'so' || word === 'such' || word === 'this') so = true;
        // "can't be more disappointed" takes nothing back
        if (word === 'more' ? !good && words[k - 1] !== 'no' : !FILLERS.has(word) && !(good && VISIT.has(word))) far++;
    }
    return null;
}

// "No" and "nothing" can also be the whole answer in front of this one, so they take back little: "no errors"
const takesBack = (not, word) => !/^no(thing|body)$/.test(not) && (NOUNS.has(word) || !/^(no|zero)$/.test(not)) && !(word === 'worst' && /^c/.test(not));

// A flagged word in a sentence about the environment: "climate change is a big problem", "it is bad for the ocean", "poor countries".
// Only the words next to it are looked at, and not the question, because the tree gets all answers of a visitor as one text
function ofTheWorld(words, i) {
    const word = words[i];
    if (word === 'rubbish') return SORTING.has(words[i - 1]) || words[i + 1] === 'bin';
    if (word === 'poor' && PEOPLE.has(words[i + 1])) return true;
    if (!/^(bad|poor|problems?|threats?|worst|terrible|horrible|awful|fail)$/.test(word)) return false;
    const world = (one) => /^(environment(al)?|global|climate|pollution|plastic|waste|ocean|planet|earth)$/.test(one);
    if (/^(problem|threat)/.test(word) && world(words[i - 1])) return true;
    if (/^problem/.test(word) && /^(of|with)$/.test(words[i + 1]) && words.slice(i + 2, i + 5).some(world)) return true;
    let k = i - 1;
    while (k > 0 && (DEGREE.has(words[k]) || /^(an|such|huge|also|still|growing|of|our)$/.test(words[k]))) k--;
    if (word === 'fail') k = i;
    else if (!/^(is|are|be|become|becoming)$/.test(words[k])) return false;
    const subject = words[k - 1];
    if (TOPICS.has(subject) || (subject === 'change' && words[k - 2] === 'climate')) return true;
    return /^(it|that|this)$/.test(subject) && word !== 'threat' && /^(for|to)$/.test(words[i + 1]) && words.slice(i + 2, i + 5).some((one) => TOPICS.has(one));
}

/**
 * What the words of one text say. question: the question it answers, when it is known.
 * tone: positive, neutral or negative. words: the words that made the tone. about: the parts of the text they stand in.
 * flagged: the words for the flagged list; the question never changes them.
 */
function judge(text, question = '') {
    const words = [], from = [], hits = [], flagged = [], raw = String(text ?? '').replace(/[\u2018\u2019]/g, "'").toLowerCase();
    for (const part of raw.matchAll(PARTS)) {
        const word = part[1] ? readWord(part[1]) : part[2] || '.';
        if (word === 'one' && words[words.length - 1] === 'no') { words[words.length - 1] = 'nobody'; continue; }
        words.push(word);
        from.push(part.index);
    }
    for (let at = 0, end; at < words.length; at = end) {
        const phrase = STARTS.has(words[at]) && STARTS.get(words[at]).find(({ parts }) => parts.every((word, n) => words[at + n] === word));
        const tooMuch = !phrase && words[at] === 'too' && TOO.has(words[at + 1]) && !/^good/.test(PLAIN.get(words[at + 2])?.kind);
        const { kind, mild } = phrase || (tooMuch ? { kind: 'badOf' } : PLAIN.get(words[at]) || {});
        end = at + (phrase ? phrase.parts.length : tooMuch ? 2 : 1);
        if (!kind || kind === 'none') continue;
        const good = /^good/.test(kind), not = phrase && NOT.has(words[at]) ? null : before(words, at, good);
        const near = !!not && !!not.near, label = words.slice(at, end).join(' ');
        const hard = kind === 'insult' || kind === 'hardOf';
        if ((hard && !(/^threat/.test(label) && ofTheWorld(words, at))) || (mild && !(near && takesBack(not.word, label)) && !ofTheWorld(words, at))) flagged.push(label);
        // "I can't see any problem": the "not" belongs to the problem and no longer to "see"
        if (!good && near && hits.length && hits[hits.length - 1].not === not.at) hits.pop();
        const value = kind === 'needs' ? (near && not.turns ? -1 : 0) : good ? (!not ? 1 : near && not.turns ? -1 : 0) : near || (not && not.wish) ? 0 : -1;
        if (value) hits.push({ value, at, not: near ? not.at : -1, of: /Of$|needs/.test(kind), label: near ? words.slice(not.at, end).join(' ') : label });
    }
    return hits.length ? { ...weigh(words, from, raw, hits, /learn|discover|take ?away/i.test(question)), flagged } : { tone: 'neutral', words: [], about: '', flagged };
}

// The tone out of the good and the bad words, after the ones that do not speak of the visit are taken out
function weigh(words, from, raw, hits, lesson) {
    const ends = (word) => word === undefined || word === '.' || BREAKS.has(word);
    let part = { last: -1 }; // the part of the sentence that is being read; a long one is read once
    const read = (at) => {
        let first = at, last = at;
        while (!ends(words[first - 1])) first--;
        while (!ends(words[last + 1])) last++;
        const list = words.slice(first, last + 1), next = from[last + 1] ?? raw.length, has = (one) => list.some((word) => one.has(word));
        const visit = has(VISIT) || (!has(TOPICS) && (!lesson || words.length <= 3 || has(VISITED)));
        return { last, text: raw.slice(from[first], next), visit, question: /^\s*[!?.]*\?/.test(raw.slice(next)), asksWhy: list[0] === 'why' || ASKS.has(list[0]) };
    };
    const kept = hits.filter((hit) => {
        if (hit.at > part.last) part = read(hit.at);
        hit.part = part.text;
        return (!part.question || (hit.value < 0 && part.asksWhy)) && (!hit.of || part.visit);
    });
    const good = kept.filter((hit) => hit.value > 0), bad = kept.filter((hit) => hit.value < 0);
    // both kinds: one of them needs two more than the other
    const more = (a, b) => a.length > (b.length && b.length + 1), tone = more(good, bad) ? 'positive' : more(bad, good) ? 'negative' : 'neutral';
    const made = { positive: good, negative: bad, neutral: kept }[tone];
    const about = good.length && bad.length ? [...new Set(made.map((hit) => hit.part))].join(' ') : raw;
    return { tone, words: [...new Set(made.map((hit) => hit.label))], about };
}

// Whether a text names one of the words or phrases, whole and with their usual endings. The patterns are built once
const patterns = new Map();
function names(text, list) {
    return list.some((word) => {
        if (!word.trim()) return false;
        if (!patterns.has(word)) {
            if (patterns.size >= 500) patterns.clear();
            patterns.set(word, new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es|d|ed|ing|er|est|gy)?(?![a-z0-9])`, 'i'));
        }
        return patterns.get(word).test(text);
    });
}

// The words for the flagged list alone. The tree asks for every leaf every few seconds, and most texts hold none of them
const FLAGGED_WORDS = [...PLAIN].filter(([, { kind, mild }]) => mild || kind === 'hardOf' || kind === 'insult').map(([word]) => word);
const MAYBE = new RegExp(`${FLAGGED_WORDS.join('|')}|${PHRASES.insult.replace(/ /g, '[^a-z0-9]+')}|([a-z])\\1\\1`, 'i');
const flaggedWords = (text) => (text && MAYBE.test(text) ? [...new Set(judge(text).flagged)] : []);

module.exports = { judge, names, flaggedWords, FLAGGED_WORDS };
// <Jun Kai end>
