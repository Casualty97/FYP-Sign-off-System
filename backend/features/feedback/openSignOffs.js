// Owner: Role 3, Jun Kai.
// The sign offs whose COMMIT got no answer and that nobody could check in time (core/commitCheck.js). The visitor was told
// so, and may tap Submit again. While the server still looks for the end, that second tap is not saved. Found saved: the
// second tap gets the answer and the thank you email of the first one, which had none. Found not saved: it is saved.
// Only two hashes, the id of the feedback and its trace are kept, in memory. The key of the hashes is made new at every
// start. An entry ends with the look (15 minutes at most), and a saved one 15 minutes after it was found.
// <Jun Kai start>
const crypto = require('crypto');
const traceContext = require('../../core/traceContext');
const { plain } = require('../../core/requestAddress');
const { answerText } = require('./formInput');

const KEPT_MS = 15 * 60 * 1000;
const key = crypto.randomBytes(32);
const open = new Map(); // hash of the visitor -> { words, feedbackId, saved, trace }

const hash = (parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');
const small = (value) => String(value || '').trim().toLowerCase();

// The visitor is the email and the name, as in the save. Without an email only the same words on the same device count
function hashesOf({ email, name, pledge, answers, q1, q2, q3 }, req) {
    const words = hash([pledge, ...[q1, q2, q3, ...Object.entries(answers || {}).flat()].map((value) => answerText(value))]);
    return { words, visitor: hash(small(email) ? [small(email), small(name)] : [small(name), plain(req.socket?.remoteAddress), words]) };
}

// Called in the line of saves, before anything is saved. Null for a sign off that is new. Throws commitUnknown while the
// first try is not known. Gives { feedbackId } once, when the first try is saved and these are the same words
function firstTry(userData, req) {
    if (!open.size) return null;
    const { visitor, words } = hashesOf(userData, req);
    const entry = open.get(visitor);
    if (!entry || (entry.saved && entry.words !== words)) return null;
    traceContext.note(traceContext.current(), 'same_again', entry.trace);
    if (!entry.saved) throw Object.assign(new Error('It is still not known whether the first try of this sign off was saved'), { commitUnknown: true });
    open.delete(visitor);
    return { feedbackId: entry.feedbackId };
}

// error: from withTransaction (core/db.js). Its later tells how the commit ended, once that is known
function remember(userData, req, error) {
    if (!error.later) return;
    const { visitor, words } = hashesOf(userData, req);
    const entry = { words, feedbackId: error.later.feedbackId, saved: false, trace: traceContext.current() };
    const forget = () => { if (open.get(visitor) === entry) open.delete(visitor); };
    open.set(visitor, entry);
    error.later.end.then((answer) => {
        entry.saved = answer === 'saved';
        if (entry.saved) setTimeout(forget, KEPT_MS).unref(); else forget();
    });
}

module.exports = { firstTry, remember, KEPT_MS };
// <Jun Kai end>
