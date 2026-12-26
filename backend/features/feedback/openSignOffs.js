// Owner: Role 3, Jun Kai.
// The sign offs whose COMMIT got no answer and that nobody could check in time (core/commitCheck.js). The visitor was told
// so, and may tap Submit again. That tap makes the server ask MySQL once more. Still not known: nothing is saved. Found
// saved: it gets the answer, the visitor number and the thank you email of the first one, which had none. Found not saved:
// it is saved.
// Only two hashes, that number, the id of the feedback and its trace are kept, in memory. The key of the hashes is made new
// at every start. An entry ends when it is found not saved, after about 15 minutes of looking, or 15 minutes after it was
// found saved. Each one needs a save that nobody could check for 5 s, and saves go one at a time, so in these 30 minutes
// there are about 400 at most, a little over 1 MB. With an hour in which every commit breaks and no question gets an
// answer the looking takes longer, because the questions wait for each other: 541 entries, about 1.5 MB.
// <Jun Kai start>
const crypto = require('crypto');
const traceContext = require('../../core/traceContext');
const { plain } = require('../../core/requestAddress');
const { answerText } = require('./formInput');

const KEPT_MS = 15 * 60 * 1000;
const key = crypto.randomBytes(32);
const open = new Map(); // hash of the visitor -> { words, visitorNumber, trace, commit }, commit from commitCheck.js follow()

const hash = (parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');
const small = (value) => String(value || '').trim().toLowerCase();

// The visitor is the email and the name, as in the save. Without an email only the same words on the same device count
function hashesOf({ email, name, pledge, answers, q1, q2, q3 }, req) {
    const words = hash([pledge, ...[q1, q2, q3, ...Object.entries(answers || {}).flat()].map((value) => answerText(value))]);
    return { words, visitor: hash(small(email) ? [small(email), small(name)] : [small(name), plain(req.socket.remoteAddress), words]) };
}

// Asks MySQL now, when the first try of this visitor is not known. Called before the line of saves, so that nobody else
// waits for the answer
async function askAgain(userData, req) {
    if (open.size) await open.get(hashesOf(userData, req).visitor)?.commit.look();
}

// Called in the line of saves, before anything is saved. Null for a sign off that is new. Throws commitUnknown while the
// first try is not known. Gives the first try once, when it is saved and these are the same words
function firstTry(userData, req) {
    if (!open.size) return null;
    const { visitor, words } = hashesOf(userData, req);
    const entry = open.get(visitor);
    if (!entry) return null;
    const { answer, feedbackId } = entry.commit;
    if (answer === 'not-saved' || (answer === 'saved' && entry.words !== words)) return null;
    traceContext.note(traceContext.current(), 'same_again', entry.trace);
    if (!answer) throw Object.assign(new Error('It is still not known whether the first try of this sign off was saved'), { commitUnknown: true });
    open.delete(visitor);
    return { feedbackId, visitorNumber: entry.visitorNumber };
}

// error: from withTransaction (core/db.js). A visitor number that could not be read is left out: null would be visitor 0
function remember(userData, req, error) {
    if (!error.later) return;
    const { visitor, words } = hashesOf(userData, req);
    const entry = { words, visitorNumber: userData.visitorNumber ?? undefined, trace: traceContext.current(), commit: error.later };
    const forget = () => { if (open.get(visitor) === entry) open.delete(visitor); };
    open.set(visitor, entry);
    error.later.end.then((answer) => { if (answer === 'saved') setTimeout(forget, KEPT_MS).unref(); else forget(); });
}

module.exports = { askAgain, firstTry, remember, KEPT_MS };
// <Jun Kai end>
