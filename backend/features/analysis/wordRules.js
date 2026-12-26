// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What a visitor's words say, worked out with plain rules: no library, no AI. The tone on Feedback Reports, the notice on
// the Dashboard and the flagged words (flagged.js) all ask judge(). It knows the words listed here and nothing else, so
// "neutral" also means "does not know": a neutral answer is better than a wrong one.
const set = (words) => new Set(words.trim().split(/\s+/));

// Every word stands with its usual endings and its common typing mistakes, so nothing is found inside another word.
// good, bad: about the visit, whatever else the sentence speaks of. goodOf, badOf: only when the sentence does not speak of
// the environment or of a lesson. so: an opinion that is neither good nor bad. needs: a complaint only after "not". hardOf, insult: "not" never takes them back.
const WORDS = {
    good: `fun enjoy enjoys enjoyed enjoying enjoyable interesting intresting intersting excellent amazing amazin amazng awesome awsome wonderful
        fantastic superb outstanding brilliant impressed impressive informative insightful engaging entertaining cool cute lovely loved liked shiok inspiring
        inspired satisfied recommend recommended recomend exciting excited fascinating memorable delighted wow yay thanks thx tq bagus seronok menarik
        👍 👏 😀 😃 😄 😁 😆 😊 🙂 😍 🥰 🤩 😎 🥳 🎉 💯 ❤ 💚 💙 💛`,
    goodOf: `good gud great nice best perfect beautiful happy glad love loves loving clean clear clearly easy helpful helpfull useful usefull friendly freindly
        smooth smoothly pleasant comfortable`,
    so: 'ok okay okie alright fine average',
    bad: `boring borring bored annoying annoyed annoy confusing confussing disappoint disappoints disappointed disappointing
        disappointment dissapointed dissapointing disapointed disapointing frustrated frustrating frustration crash crashes crashed crashing useless lag lags
        lagged lagging laggy glitch glitches glitchy unfriendly unhelpful unclear unhappy uncomfortable uninteresting unpleasant unresponsive rude lousy
        sucks sucked lame meh tiring noisy blur blurry upset mediocre regret dislike dislikes disliked shouted scolded sian bosan 👎 😡 😠 🤬 🤮 😒 🙁 ☹`,
    badOf: `bad badly poor poorly problem problems terrible terribly terible horrible horribly horible awful worst broken rubbish error errors fail fails failed
        failing failure failures complaint complaints complain complains complained complaining issue issues worse difficult dirty messy ugly angry sad slow
        slowly missing hang hangs hanged hanging hung froze frozen freezing jam jammed confused complicated stuck crowded overcrowded smelly ignored jialat teruk`,
    hardOf: 'hate hates hated hating threat threats violence violent offensive inappropriate',
    insult: `idiot idiots idiotic stupid stupidly stupidest dumb dumber dumbest pathetic hateful moron morons bastard bastards bitch bitches asshole assholes
        fuck fucks fucked fucker fucking shit shitty retard retarded`,
    needs: `work works worked working load loads loading respond responds responding scan open submit print connect type press click find hear see read
        understand worth help helps helped care explain explained told`
};
// Fixed phrases, read before single words, the longest first
const PHRASES = {
    good: `not bad|not too bad|not so bad|not that bad|isnt that bad|wasnt that bad|not half bad|not too shabby|no complaint|no complaints|nothing to complain|well organised|
        well organized|cant wait|cannot wait|can not wait|cant complain|cannot complain|well done|good job|great job|good work|great work|nice work|thumbs up|couldnt be better|
        could not be better|cant be better|cannot be better|would recommend|definitely recommend|highly recommend|better than i|better than expected|worth it|
        worth the|worth a|keep it up|come again|coming back|will come back|will be back|visit again|learned a lot|learnt a lot|learned alot|learnt alot|learned so much|
        learnt so much|thank you|thank u`,
    goodOf: 'i like|we like|really like|would love',
    bad: `waste of time|waste of money|waste my time|waste our time|wasted my time|wasted our time|wasting my time|wasting our time|dont waste my time|dont waste your time|
        dont waste your money|cant wait to go home|cant wait to leave|out of order|fed up|long wait|long queue|long queues|long line|keep loading|keeps loading|kept loading|
        expected better|expected more|expecting more|dont like|didnt like|do not like|did not like|buang masa|cant be worse|couldnt be worse|cant get worse|cannot get worse`,
    badOf: 'hard to|difficult to|hard for|difficult for|not enough|no use|for nothing|never again|could be better|can be better|should be better|could have been better|should have been better',
    insult: 'shut up|kill you|kill u|kill yourself|beat you up|beat u up|punch you|stab you|burn you|burn this place|burn it down|bomb this place',
    none: `not only|not just|no doubt|no thanks|no thank you|problem solving|my best|our best|best friend|eco friendly|environmentally friendly|recommend adding|recommend having|recommend to have|would love to have|would love to see|even better if|
        hard work|hard to say|trial and error|good morning|good afternoon|good evening|good night|good day|good luck|good habit|good habits|cool down|slow down|hang out|hang your|
        clean up|clean energy|clean water|clean air`
};
const TOO = set('long small big loud quiet dark bright cold hot fast slow much many crowded hard easy difficult expensive few early late');

const NOT = set('not dont doesnt didnt isnt arent wasnt werent cant cannot couldnt wont wouldnt shouldnt havent hasnt hadnt aint nor neither none nothing nobody hardly barely tak tidak no');
const TAKES = set('never without zero'); // these take a word back and turn nothing: "never had a problem", "never nice" is not said
const ASKS = set('isnt arent wasnt werent'), ASKED = set('it this they he she you u we'); // "isn't it awful" asks for a yes
const DEGREE = set('a the any very really so real big major single more further technical serious');
// may stand between "not" and its word
const FILLERS = set(`${[...DEGREE].join(' ')} an that this too quite at all as be been being is are was were am it its have has had having get got feel felt find found even
    particularly super extremely actually exactly entirely completely always to seem seems of my our us much think user i will`);
const NOUNS = set('problem problems error errors complaint complaints crash crashes failure failures');
// after these "not" is about something else: "I did not expect it to be this good"
const STOPS = set('expect expected expecting believe know knew realise realize realised realized imagine only just doubt wonder thought');
// a wish is no praise: "it would be nice if", "please make it more fun"
const WISHES = set('would could should wish hope if need needs please make more less');
const BREAKS = set('but because although though however except cos coz yet while until and');

// what a lesson speaks of, what a visit speaks of, and which of those words a lesson uses as well
const TOPICS = set(`climate environment environmental earth planet world globe global ocean oceans sea seas river rivers marine fish turtle turtles animal animals wildlife bird
    birds nature forest forests trees plants coral plastic plastics bag bags bottle bottles straw straws pollution carbon emission emissions co2 greenhouse warming temperature
    energy electricity solar waste litter littering trash recycle recycled recycling compost landfill country countries singapore society community poverty health drought flood
    floods haze air water soil oil fuel fossil future humans humanity economy fashion cars car vehicles sustainable sustainability conservation deforestation species ecosystem
    government governments`);
const VISIT = set(`kiosk kiosks screen screens touchscreen button buttons camera photo photos picture pictures printer qr app website tablet wifi tour tours visit trip guide guides
    staff speaker talk booth booths exhibit exhibits exhibition display displays game games quiz robot video videos activity activities place centre center room queue toilet toilets
    lift aircon sound music instructions service experience event tree you u`);
const ALSO_LESSON = set('you u activity activities aircon lift tree place');
const VISITED = set('was were had really super quite here overall everything today');
// a flagged word may speak of these: what does harm, and what is harmed. People and countries are not here, they can be insulted
const CAUSES = set('pollution plastic plastics haze warming waste litter littering carbon emissions deforestation drought floods fashion oil coal cars beef meat');
const NATURE = set('environment environmental climate global pollution plastic waste ocean oceans planet earth sea marine nature turtles animals');

const PLAIN = new Map(), STARTS = new Map(); // word -> kind; first word -> its phrases, the longest first
for (const [kind, list] of Object.entries(WORDS)) for (const word of set(list)) PLAIN.set(word, kind);
for (const [kind, list] of Object.entries(PHRASES)) for (const phrase of list.split('|')) {
    const parts = phrase.trim().split(' ');
    STARTS.set(parts[0], [...(STARTS.get(parts[0]) || []), { parts, kind }].sort((a, b) => b.parts.length - a.parts.length));
}
const known = (word) => [PLAIN, STARTS, NOT, TAKES, FILLERS].some((list) => list.has(word));

// Words, the signs of the lists, and where a part of a sentence ends
const SIGNS = [...PLAIN.keys()].filter((word) => /[^a-z0-9]/.test(word)).join('|');
const PIECES = new RegExp(`([a-z0-9]+(?:'(?:t|s|m|d|re|ve|ll))?(?![a-z0-9])|[a-z0-9]+)|(${SIGNS})|[.,;:!?()\\n]+|\\s[-\\u2013\\u2014]+\\s`, 'gu');
function readWord(raw) {
    const word = raw.replace(/'(s|m|d|re|ve|ll)$/, '').replace(/'/g, '');
    if (!/([a-z])\1\1/.test(word) || known(word)) return word;
    return [word.replace(/([a-z])\1{2,}/g, '$1$1'), word.replace(/([a-z])\1{2,}/g, '$1')].find(known) || word; // "gooood"
}

// The "not" or the wish in front of the word at i, at most 12 words back. near: it belongs to that word, because only filler
// words stand between them, or "any" does ("did not see any problem"). Not near and good: nobody can tell, so it does not count
function before(words, i, good) {
    let far = 0, any = false, so = false, apart = false;
    for (let k = i - 1; k >= 0 && far <= 3 && i - k <= 12; k--) {
        const word = words[k], next = words[k + 1];
        if (word === '.' || BREAKS.has(word) || STOPS.has(word) || (word === 'never' && so)) return null; // "never had so much fun"
        if (word === 'no') return { word, at: k, near: words.slice(k + 1, i).every((one) => DEGREE.has(one)), turns: true };
        const asks = ASKS.has(word) && (ASKED.has(next) || (next === 'that' && !good));
        if (asks || (next === 'be' && (word === 'dont' || (word === 'not' && words[k - 1] === 'do')))) return null; // "don't be useless" is said to somebody
        if (NOT.has(word)) return { word, at: k, near: !apart && (far === 0 || any), turns: true };
        if (TAKES.has(word)) return { word, at: k, near: !apart && far === 0 };
        if (far === 0 && (good ? WISHES.has(word) : word === 'would')) return { word, at: k, wish: true };
        if (/^any(thing)?$/.test(word) && far === 0 && !good) any = true;
        if (word === 'so' || word === 'such' || word === 'this') so = true;
        // "not really it was terrible": the "not" is an answer of its own
        if (/^(it|this|that|they|he|she|you|we|i)$/.test(word) && /^(is|was|are|were|am)$/.test(next) && !/^(think|feel|felt|find|found|say|said)$/.test(words[k - 1])) apart = true;
        // "can't be more disappointed" takes nothing back
        if (word === 'more' ? !good && words[k - 1] !== 'no' : !FILLERS.has(word) && !(good && VISIT.has(word))) far++;
    }
    return null;
}

// For the flagged list. "No" and "nothing" can also be the whole answer in front of this one, so they take back little: "no errors",
// and "never had a horrible tour like this" takes nothing back
const takesBack = (not, word, next) => !/^no(thing|body|ne)$/.test(not) && (NOUNS.has(word) || !(/^(no|zero)$/.test(not) || (not === 'never' && !next))) && !(word === 'worst' && /^c/.test(not));

// A flagged word in a sentence about the environment: "climate change is a big problem", "it is bad for the ocean", "poor countries"
function ofTheWorld(words, i) {
    const [two, last, word, next] = [words[i - 2], words[i - 1], words[i], words[i + 1]];
    const sorts = (one) => /^(sort|throw|reduc|pick|separat|recycl)/.test(one), nature = () => words.slice(i + 2, i + 5).some((one) => NATURE.has(one));
    if (word === 'rubbish') return (sorts(last) || (/^(up|away|my|our|their|the|less)$/.test(last) && sorts(two))) && (!next || /^([.]|properly|correctly|and|in|into|from|at|on)$/.test(next));
    if (word === 'poor') return /^(countries|communities|nations)$/.test(next) || words[i + 2] === 'quality';
    if (/^problem/.test(word) && ((next === 'of' && nature()) || (word === 'problems' && /^solv/.test(last === 'many' ? two : last)))) return true;
    if (!/^(bad|problems?|threats?|worst|terrible|horrible|awful)$/.test(word)) return false;
    if (/^(problem|threat)/.test(word) && NATURE.has(last)) return true;
    let k = i - 1;
    while (k > 0 && (DEGREE.has(words[k]) || /^(an|such|huge|also|still|growing|of|our)$/.test(words[k]))) k--;
    const subject = words[k - 1], owner = words[k - 2];
    if (!/^(is|are|be|become|becoming)$/.test(words[k]) || /^(your|ur)$/.test(owner)) return false;
    if (CAUSES.has(subject) || (subject === 'change' && owner === 'climate')) return true;
    return /^(it|that|this)$/.test(subject) && !/^threat/.test(word) && /^(for|to)$/.test(next) && nature();
}

// The words of a text, and for every word its part of the sentence. topic: a topic stands nearer to the word than the visit does
function read(raw, lesson) {
    const words = [], places = [];
    let part = null, open = false, topic = false;
    for (const piece of raw.matchAll(PIECES)) {
        const word = piece[1] ? readWord(piece[1]) : piece[2] || '.';
        if (word === 'one' && words[words.length - 1] === 'no') { words[words.length - 1] = 'nobody'; continue; }
        if (word === '.' || BREAKS.has(word)) {
            if (open) Object.assign(part, { to: piece.index, question: piece[0].includes('?') });
            open = topic = false;
        } else {
            if (!open) part = { from: piece.index, to: raw.length, first: word, last: part };
            open = true;
            if (VISIT.has(word) && !(lesson && ALSO_LESSON.has(word))) { part.visit = true; topic = false; }
            if (TOPICS.has(word)) part.topic = topic = true;
            if (VISITED.has(word)) part.visited = true;
        }
        words.push(word);
        places.push({ part, topic });
    }
    return { words, places };
}

/**
 * What the words of one text say. question: the question it answers, when it is known; only the tone uses it.
 * tone: positive, neutral or negative. words: the words that made the tone; without one no opinion was found. about: the parts of the text they stand in.
 * standing: the bad words that nothing in the text takes back, for the flagged list.
 */
function judge(text, question = '') {
    const raw = String(text ?? '').replace(/[\u2018\u2019]/g, "'").toLowerCase(), lesson = /learn|discover|take ?away/i.test(question);
    const { words, places } = read(raw, lesson), hits = [], standing = [];
    for (let at = 0, end; at < words.length; at = end) {
        const phrase = STARTS.get(words[at])?.find((one) => one.parts.every((word, n) => words[at + n] === word));
        const tooMuch = !phrase && words[at] === 'too' && TOO.has(words[at + 1]) && !/^good/.test(PLAIN.get(words[at + 2]));
        const kind = phrase ? phrase.kind : tooMuch ? 'badOf' : PLAIN.get(words[at]);
        end = at + (phrase ? phrase.parts.length : tooMuch ? 2 : 1);
        if (!kind || kind === 'none') continue;
        const good = /^(good|so)/.test(kind), not = phrase && NOT.has(words[at]) ? null : before(words, at, good), label = words.slice(at, end).join(' ');
        // "cannot recommend it enough", "could not have enjoyed it more"
        const most = good && !!not && (/^c/.test(not.word) || /^c(an|ould)$/.test(words[not.at - 1])) && words.slice(end, end + 3).some((one) => /^(enough|more)$/.test(one));
        const near = !!not && !!not.near && !most;
        const hard = kind === 'insult' || kind === 'hardOf'; // "not" takes none of these back
        if ((hard || (/^bad/.test(kind) && !(near && takesBack(not.word, label, not.at === at - 1)))) && !ofTheWorld(words, at)) standing.push(label);
        // "I can't see any problem": the "not" belongs to the problem and no longer to "see"
        if (!good && near && hits.length && hits[hits.length - 1].not === not.at) hits.pop();
        const value = kind === 'needs' ? (near && not.turns ? -1 : 0) : good ? (!not || most ? Number(kind !== 'so') : near && not.turns ? -1 : 0) : near || (not && not.wish) ? 0 : -1;
        if (value || (kind === 'so' && !not)) hits.push({ value, at, not: near ? not.at : -1, of: /Of$|needs|so/.test(kind), label: near ? words.slice(not.at, end).join(' ') : label });
    }
    // the words that speak of the visit; a question praises nothing, and only "why" complains
    const kept = hits.filter(({ at, value, of }) => {
        const { part, topic } = places[at], visit = part.visit ? !(lesson && topic) : !part.topic && (!lesson || words.length <= 3 || part.visited);
        return (!part.question || (value < 0 && (part.first === 'why' || ASKS.has(part.first)))) && (!of || visit);
    });
    const good = kept.filter((hit) => hit.value > 0), bad = kept.filter((hit) => hit.value < 0);
    // both kinds: one of them needs two more than the other
    const more = (a, b) => a.length > (b.length && b.length + 1), tone = more(good, bad) ? 'positive' : more(bad, good) ? 'negative' : 'neutral';
    const made = { positive: good, negative: bad, neutral: kept }[tone];
    // "I was at the photo booth and it was terrible": a part that names nothing speaks of the part in front of it
    const about = new Set(made.flatMap(({ at }) => { const { part } = places[at]; return part.visit || !part.last ? [part] : [part.last, part]; }));
    return { tone, words: [...new Set(made.map((hit) => hit.label))], about: [...about].map((part) => raw.slice(part.from, part.to)).join(' '), standing: [...new Set(standing)] };
}

// Whether a text names one of the words or phrases, whole or with an ending ("lagging", "slowly"). The patterns are built once
const patterns = new Map();
function names(text, list) {
    return list.some((word) => {
        if (!word.trim()) return false;
        if (!patterns.has(word)) {
            if (patterns.size >= 500) patterns.clear();
            const plain = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), double = /[a-z]$/.test(word) ? `${word.slice(-1)}?` : '';
            patterns.set(word, new RegExp(`(?<![a-z0-9])${plain}(s|es|t|${double}(d|ed|ing|er|est|y)|ly|able)?(?![a-z0-9])`, 'i'));
        }
        return patterns.get(word).test(text);
    });
}

module.exports = { judge, names };
// <Jun Kai end>
