// Owner: Role 3, Jun Kai.
// The kinds of incident, beside "Database slow", that have a step by step help, and what their help has in common. The
// presses, the locks, the limits and the saved steps are those of guide.js. The help for a slow database keeps its own
// rules (guideRules.js). A kind in this list is a small file with
//   key, ANSWERS       its name, and its questions with their answers
//   fits(incident)     whether it is about this incident
//   offered(state)     whether the help shows for an incident nobody has used it on yet
//   look(...)          the read only checks of one press, run one after another. Gives the facts, which are saved
//   valid(facts)       whether saved facts can be used
//   waitAfter(facts)   how long the next look has to wait, in ms
//   endOf(facts)       the one code a look ended at, for the list of steps
//   judge(state)       what the saved facts and answers say, worked out again each time and never saved:
//                      { seen, causes, next, question, result }. question: { key, had }, had is an answer that said
//                      "could not check". All of it is codes and times, and the page has the words
// Every cause has what speaks for it, what speaks against it and what could not be read. "Could not be read" never
// counts as one of the other two. An answer of staff belongs to the look before it: after the next look it is asked again
// if it still matters. The unit tests are in tests/unit/guideKinds.test.js.
// <Jun Kai start>
const { timeOf } = require('../aiops/episodes');
const { isTest } = require('../aiops/fixes');

const KINDS = [];
const VERSION = 1;
const DID = ['start', 'recheck', 'answer'];
// refusals beside those of guide.js. The page words them by their code too
const REFUSALS = {
    soon: [409, 'A check ran a moment ago. Try again when the button is free.'],
    over: [409, 'This incident is closed, so nothing is checked for it any more.']
};

const kindFor = (incident) => (incident && !isTest(incident) && incident.verdict !== 'false-alarm' ? KINDS.find((kind) => kind.fits(incident)) || null : null);
const kindOf = (key) => KINDS.find((kind) => kind.key === key) || null;
const isAnswer = (kind, key, answer) => Object.hasOwn(kind.ANSWERS, key) && kind.ANSWERS[key].includes(answer);
// whether any kind has this answer, before the incident is read
const known = (key, answer) => KINDS.some((kind) => isAnswer(kind, key, answer));

// what one saved step holds
const detailOf = (kind, opening, did, { facts = null, answer = null }) => ({ v: VERSION, kind: kind.key, opening, did, facts, answer });

// The saved steps of one opening, in the order they were saved. looks: the facts of each look, the newest last. answers:
// what staff said since the newest look. others and unread: as in guideRules.stateOf(). null without a list of events
function stateOf(kind, events, opening) {
    if (!Array.isArray(events)) return null;
    const state = { steps: [], looks: [], answers: {}, others: {}, unread: 0 };
    for (const event of events.filter((e) => e && e.type === 'guide').sort((a, b) => Number(a.id) - Number(b.id))) {
        const d = event.detail || {}, own = timeOf(d.opening);
        if (own !== null && own !== timeOf(opening)) { state.others[own] = (state.others[own] || 0) + 1; continue; }
        const answer = d.answer && isAnswer(kind, d.answer.key, d.answer.answer) ? { key: d.answer.key, answer: d.answer.answer } : null;
        const whole = own !== null && d.v === VERSION && d.kind === kind.key && DID.includes(d.did) && (d.did === 'answer' ? answer !== null : Boolean(d.facts) && kind.valid(d.facts));
        if (!whole) {
            // an answer after a look that cannot be read would be taken for one about the look before it
            state.unread += 1;
            state.answers = {};
            continue;
        }
        const look = d.did === 'answer' ? null : d.facts;
        state.steps.push({ at: timeOf(event.at), did: d.did, facts: look, answer });
        if (look) {
            state.looks.push(look);
            state.answers = {};
        } else state.answers[answer.key] = answer.answer;
    }
    return state;
}

// What the page draws, without the parts that guide.js adds. now, closed, incident, events, opening: of this moment
function judge(kind, state, world) {
    if (!state.looks.length) return { seen: null, causes: [], next: world.closed ? null : { code: 'start' }, question: null, result: null };
    const out = kind.judge({ ...world, looks: state.looks, answers: state.answers });
    // after the closing nothing is offered any more
    return world.closed ? { ...out, next: null, question: null } : out;
}

module.exports = { KINDS, VERSION, REFUSALS, kindFor, kindOf, isAnswer, known, detailOf, stateOf, judge };
// <Jun Kai end>
