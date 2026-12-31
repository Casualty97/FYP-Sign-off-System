// Owner: Role 3, Jun Kai.
// The sign offs whose COMMIT got no answer and that nobody could check in time (core/commitCheck.js). The visitor was told
// so, and may tap Submit again. Each tap makes the server look again for up to 5 s, and only the answer of this look counts,
// because staff can delete a sign off meanwhile. Still not known: nothing is saved. Found saved: it gets the answer and the
// visitor number of the first one, and the first of these taps the thank you email too. Found not saved: it is saved.
// Without a name and a photo it can be somebody else, who reads that it is saved already and is not thanked.
// Only two hashes, that number, the id of the feedback and its trace are kept, in memory. The key of the hashes is made new
// at every start. An entry ends when it is found not saved, when the looking ends (after about 15 minutes, or later while
// MySQL still holds the row), or 15 minutes after it was found saved, so two taps at the same moment and a third one all get
// the same thank you. Each entry needs a save that nobody could check for 5 s, and saves go one at a time, so in these 30
// minutes there are about 400 at most. With an hour in which every commit breaks and no question gets an answer the looking
// takes longer, because the questions wait for each other: about 540 entries. Both are less than 2 MB.
//
// A sign off that was saved like every other one is known for 15 minutes too, because its answer can get lost on the way to
// the tablet. Here only the mark counts that the page makes when the last check opens (nextVisitor.js): nothing can be changed
// while it stays open, so the same mark is the same sign off, also without a name. The words are compared all the same.
// Another person with the same email has another mark. 1000 are kept at most, less than 3 MB, and the oldest one goes first.
//
// A visitor who goes Back and comes to the last check again has a new mark there. The mark of the visit stays the same from the start
// page until the page goes back to it. A page that is loaded again in between makes a new one and sends the old one too, as visitBefore
// (nextVisitor.js). So the same visit of the same visitor does not save a second time: it reads that the first one is saved.
// Somebody else can go on with a page that was left open. It is the same visitor only when the email and the name are both there and
// both the same. When one is missing, only the same raw photo shows it, and without a photo nothing does. When it is not sure, the sign
// off is saved: staff can delete a record too many, but a visitor who is thanked and not saved is lost.
// The thank you page comes only when the record itself shows that nothing was changed: the same words, the same spelling of the name,
// the same picture and the same frame. Otherwise the page would thank for something that is not saved (SAVED_FIRST).
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const { plainName, insideUploads } = require('../../core/photoFiles');
const traceContext = require('../../core/traceContext');
const { answerText } = require('./formInput');

const KEPT_MS = 15 * 60 * 1000;
const MAX_SAVED = 1000;
const WAITS = { again: [1000, 5000, 15000], staff: 1000 }; // ms until the record of a second tap is read again: after an error, and while staff send
const key = crypto.randomBytes(32);
const open = new Map(); // hash of the visitor -> { words, visitorNumber, trace, commit, thanked }, commit from commitCheck.js follow()
const saved = new Map(); // mark of the page -> the same for a save that was confirmed, words with the email and the name
const visits = new Map(); // mark of the visit -> its newest entry in saved

const hash = (parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');
const typed = (value) => String(value || '').trim();
const small = (value) => typed(value).toLowerCase();

// While a name or an email is missing, the picture says that it is the same visitor. The page saves the raw photo again at
// every tap, under a new name but with the same content. A framed photo is made new when the visitor goes back and forward
function pictureOf({ photoId }) {
    const file = plainName(photoId) && insideUploads(`photos/${plainName(photoId)}`);
    try { return file ? crypto.createHmac('sha256', key).update(fs.readFileSync(file)).digest('base64') : ''; } catch { return ''; }
}

// The visitor is the email and the name, as in the save. sure: taken for the same visitor. The words also say whether there
// is a photo: a visitor who took it out must not read that this version is saved. Its name says nothing
const wordsOf = ({ pledge, answers, q1, q2, q3, photoId, processedPhotoId }) => hash([Boolean(photoId || processedPhotoId), pledge, ...[q1, q2, q3, ...Object.entries(answers || {}).flat()].map((value) => answerText(value))]);
function hashesOf(userData) {
    const { email, name } = userData, words = wordsOf(userData);
    const both = Boolean(small(email) && small(name)), picture = both ? '' : pictureOf(userData);
    return { words, visitor: hash([small(email), small(name), picture]), sure: both || Boolean(picture) };
}

const signOffOf = (userData) => hash([typed(userData.email), typed(userData.name), wordsOf(userData)]);
const visitOf = ({ visitMark, visitBefore }) => visitBefore || visitMark;

// The sign off with this mark that is saved already, when it has the same words
function savedWith(mark, userData) {
    const entry = saved.get(mark);
    return entry && entry.words === signOffOf(userData) ? entry : null;
}

// The sign off that this visitor has saved already in this visit. sure is part of what makes the hash, so it is the same for both
function savedIn(visit, userData) {
    const entry = visits.get(visit);
    return entry?.sure && entry.visitor === hashesOf(userData).visitor ? entry : null;
}

// Is this what the record of the first one holds? record: its metadata. A picture that cannot be read shows nothing
function sameAs(record, entry, userData, theme) {
    if (entry.words !== signOffOf(userData)) return false;
    if (!userData.photoId && !userData.processedPhotoId) return true;
    try {
        const picture = pictureOf(userData), before = JSON.parse(record), look = ['captureMode', 'selectedFaceAccessory', 'beautyFilterStrength'];
        return Boolean(picture) && picture === pictureOf(before) && before.theme === theme && look.every((key) => (before[key] || null) === (userData[key] || null));
    } catch { return false; }
}

function forget(entry) {
    clearTimeout(entry.end); // it would hold the entry until then
    if (saved.get(entry.mark) === entry) saved.delete(entry.mark);
    if (visits.get(entry.visit) === entry) visits.delete(entry.visit);
}

// Called in the line of saves, right after the save was confirmed. An extra like the passport (recentSignOff.js): when it
// fails, the sign off is saved and answered all the same, and a second tap reads what the daily limit says
// sent: what the page sent, for the marks of the visit
function keep(userData, mark, result, sent = {}) {
    if (!mark) return;
    try {
        const { visitor, sure } = hashesOf(userData), visit = visitOf(sent);
        const entry = { mark, visit, visitor, sure, words: signOffOf(userData), visitorNumber: userData.visitorNumber ?? undefined, trace: traceContext.current(), commit: { feedbackId: result.feedbackId }, saveId: result.saveId };
        saved.set(mark, entry);
        if (visit) visits.set(visit, entry);
        if (saved.size > MAX_SAVED) forget(saved.values().next().value);
        entry.end = setTimeout(() => forget(entry), KEPT_MS);
        entry.end.unref();
        result.kept = entry;
    } catch (error) { console.warn('A second tap of this sign off will not be known:', error.message); }
}

const RECORD_SQL = 'SELECT email_sent, photo_path, processed_photo_path FROM feedback WHERE id = ?';
const STILL_SQL = 'SELECT metadata FROM feedback WHERE id = ?'; // it holds the saveId: an emptied table gives the same numbers again

// Looks now how the first try of this visitor ended. Called before the line of saves, so that nobody else waits for
// the answer. Gives { entry, answer } for firstTry(), or null when there is no first try. One that was saved can only be
// gone because staff deleted it, and then this visitor can have tapped again since, without an answer of the COMMIT
// sent: what the page sent. same: the record shows that nothing was changed since the first one
async function askAgain(userData, mark, get, sent = {}) {
    const again = savedWith(mark, userData), before = again || savedIn(visitOf(sent), userData);
    if (before) {
        const [answer, record] = await new Promise((resolve) => { get(STILL_SQL, [before.commit.feedbackId], (error, row) => resolve(error ? [null] : String(row?.metadata).includes(before.saveId) ? ['saved', row.metadata] : ['not-saved'])); });
        if (answer !== 'not-saved') return { entry: before, before, answer, same: Boolean(again) || (answer === 'saved' && sameAs(record, before, userData, sent.theme)) };
        forget(before);
    }
    const entry = open.size ? open.get(hashesOf(userData).visitor) : null;
    return entry ? { entry, answer: await entry.commit.look() } : null;
}

// Without a name and a photo it can come from somebody else with the same email, a family for example, and nothing says so.
// It is not saved twice and nobody is thanked for the sign off of another one: the visitor reads what is true for both.
// Another email and not a name: with the normal limit of 1 a day for each email, a name would only lead to the sentence of that limit
const ALREADY_SAVED = 'This email address and these answers are saved already. If you sent them, you are done. If somebody else did, go back, use your own email address and submit again.';

// What a visitor reads whose visit has saved a sign off already and who can have changed something since. True for both
const SAVED_FIRST = 'Your sign off is saved already. If you changed something after that, the change is not saved. You are done and do not need to send it again.';

// Called in the line of saves, before anything is saved, with what askAgain() gave. Null for a sign off that is new. Gives
// the first try when it is saved and these are the same words, or when it is one of the same visit: then changed says that
// something can be different now, and the email of the first one is made from its record. Throws commitUnknown while it is not known, also for an entry that is younger than the question
function firstTry(userData, asked, mark, sent = {}) {
    const again = savedWith(mark, userData), same = Boolean(again || asked?.same); // one that was saved while this tap waited in the line was not compared
    const visit = visitOf(sent), before = again || asked?.before || savedIn(visit, userData); // the first two can end while this tap waits in the line
    if (!open.size && !asked && !before) return null;
    const { visitor, words, sure } = hashesOf(userData);
    const entry = before || open.get(visitor) || asked?.entry;
    if (!entry) return null;
    // one that was saved while this tap waited in the line needs no look
    const answer = entry === asked?.entry ? asked.answer : before ? 'saved' : null, other = !before && entry.words !== words;
    if (answer === 'not-saved') return null;
    // other words than a first try that nobody could check: a new sign off, or a change in the same visit
    if (other && !(sure && (!answer || (visit && entry.visit === visit)))) return null;
    const changed = before ? !same : other || (sure && entry.signOff !== signOffOf(userData));
    traceContext.note(traceContext.current(), 'same_again', entry.trace);
    if (!answer) throw Object.assign(new Error('It is still not known whether the first try of this sign off was saved'), { commitUnknown: true });
    return { feedbackId: entry.commit.feedbackId, visitorNumber: entry.visitorNumber, entry, changed, anybody: !sure && !before };
}

// True for the first answer that says "saved": only that one tells the walls and sends the email. A later one promises an
// email when that one did, because staff can switch the emails on or off meanwhile. kept: from keep()
function firstThanks({ entry, kept = entry }, { data }) {
    if (kept?.thanked) {
        if (data) Object.assign(data, kept.email);
        return false;
    }
    if (kept) Object.assign(kept, { thanked: true, email: data && { emailQueued: data.emailQueued, emailQueuedMessage: data.emailQueuedMessage, combinedEmailQueued: data.combinedEmailQueued } });
    return true;
}

// Whether the first of these taps sends the thank you email, asked after its answer went out. Not when staff have sent it or
// the record is gone. While staff are sending it this one waits, because their try can end without an email. sending: the ids
// of routes.js, each with whether its email went out, because MySQL can fail to write that down. True puts the id into
// sending, and routes.js takes it out when the email has ended. A record that stays
// unreadable is written down as an email that was not sent, so that staff can send it. The page saves the photo again at
// every tap, so the names in userData become those of the record
async function emailIsDue(id, userData, get, sending) {
    const read = () => new Promise((resolve, reject) => {
        get(RECORD_SQL, [id], (error, row) => (error ? reject(error) : resolve({ row })));
    });
    for (let errors = 0; ;) {
        const { row, error } = await read().catch((reason) => ({ error: reason }));
        if (error && errors === WAITS.again.length) {
            const trace = traceContext.current();
            traceContext.note(trace, 'email_start');
            traceContext.note(trace, 'email_done', { success: false, refused: true }); // refused: not a fault of the mail server
            throw error;
        }
        if (!error && (!row || Number(row.email_sent) || sending.get(id))) return false;
        if (!error && !sending.has(id)) {
            sending.set(id, false);
            const nameOf = (file) => (file ? file.split('/').pop() : null);
            Object.assign(userData, { photoId: nameOf(row.photo_path), processedPhotoId: nameOf(row.processed_photo_path) });
            return true;
        }
        const ms = error ? WAITS.again[errors++] : WAITS.staff;
        await new Promise((resolve) => { setTimeout(resolve, ms); });
    }
}

// error: from withTransaction (core/db.js). A visitor number that could not be read is left out: null would be visitor 0.
// Without an email and a photo nothing is kept: on a shared tablet two visitors can have the same name, or none, and tap the
// same choices, and the second one would be thanked for the sign off of the first
function remember(userData, error, sent = {}) {
    if (!error.later) return;
    const { visitor, words, sure } = hashesOf(userData);
    if (!sure && !small(userData.email)) return;
    const entry = { visit: visitOf(sent), words, signOff: signOffOf(userData), visitorNumber: userData.visitorNumber ?? undefined, trace: traceContext.current(), commit: error.later };
    const forget = () => { if (open.get(visitor) === entry) open.delete(visitor); };
    open.set(visitor, entry);
    error.later.end.then((answer) => { if (answer === 'saved') setTimeout(forget, KEPT_MS).unref(); else forget(); });
}

module.exports = { ALREADY_SAVED, SAVED_FIRST, WAITS, askAgain, firstTry, firstThanks, emailIsDue, keep, remember };
// <Jun Kai end>
