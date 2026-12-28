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
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const { plainName, insideUploads } = require('../../core/photoFiles');
const traceContext = require('../../core/traceContext');
const { answerText } = require('./formInput');

const KEPT_MS = 15 * 60 * 1000;
const WAITS = { again: [1000, 5000, 15000], staff: 1000 }; // ms until the record of a second tap is read again: after an error, and while staff send
const key = crypto.randomBytes(32);
const open = new Map(); // hash of the visitor -> { words, visitorNumber, trace, commit, thanked }, commit from commitCheck.js follow()

const hash = (parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');
const small = (value) => String(value || '').trim().toLowerCase();

// While a name or an email is missing, the picture says that it is the same visitor. The page saves the raw photo again at
// every tap, under a new name but with the same content. A framed photo is made new when the visitor goes back and forward
function pictureOf({ photoId }) {
    const file = plainName(photoId) && insideUploads(`photos/${plainName(photoId)}`);
    try { return file ? crypto.createHmac('sha256', key).update(fs.readFileSync(file)).digest('base64') : ''; } catch { return ''; }
}

// The visitor is the email and the name, as in the save. sure: nobody else can have the same. The words also say whether there
// is a photo: a visitor who took it out must not read that this version is saved. Its name says nothing
function hashesOf(userData) {
    const { email, name, pledge, answers, q1, q2, q3, photoId, processedPhotoId } = userData;
    const words = hash([Boolean(photoId || processedPhotoId), pledge, ...[q1, q2, q3, ...Object.entries(answers || {}).flat()].map((value) => answerText(value))]);
    const both = Boolean(small(email) && small(name)), picture = both ? '' : pictureOf(userData);
    return { words, visitor: hash([small(email), small(name), picture]), sure: both || Boolean(picture) };
}

// Looks now how the first try of this visitor ended. Called before the line of saves, so that nobody else waits for
// the answer. Gives { entry, answer } for firstTry(), or null when there is no first try
async function askAgain(userData) {
    const entry = open.size ? open.get(hashesOf(userData).visitor) : null;
    return entry ? { entry, answer: await entry.commit.look() } : null;
}

// Without a name and a photo it can come from somebody else with the same email, a family for example, and nothing says so.
// It is not saved twice and nobody is thanked for the sign off of another one: the visitor reads what is true for both.
// Another email and not a name: with the normal limit of 1 a day for each email, a name would only lead to "try again tomorrow"
const ALREADY_SAVED = 'This email address and these answers are saved already. If you sent them, you are done. If somebody else did, go back, use your own email address and submit again.';

// Called in the line of saves, before anything is saved, with what askAgain() gave. Null for a sign off that is new. Gives
// the first try when it is saved and these are the same words. Throws commitUnknown while it is not known, also for an entry
// that is younger than the question
function firstTry(userData, asked) {
    if (!open.size && !asked) return null;
    const { visitor, words, sure } = hashesOf(userData);
    const entry = open.get(visitor) || asked?.entry; // it can end while this tap waits in the line
    if (!entry) return null;
    const answer = entry === asked?.entry ? asked.answer : null;
    if (answer === 'not-saved' || (answer === 'saved' && entry.words !== words)) return null;
    traceContext.note(traceContext.current(), 'same_again', entry.trace);
    if (!answer) throw Object.assign(new Error('It is still not known whether the first try of this sign off was saved'), { commitUnknown: true });
    return { feedbackId: entry.commit.feedbackId, visitorNumber: entry.visitorNumber, entry, anybody: !sure };
}

// True for the first answer that says "saved": only that one tells the walls and sends the email
function firstThanks({ entry }) {
    if (entry?.thanked) return false;
    if (entry) entry.thanked = true;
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
        get('SELECT email_sent, photo_path, processed_photo_path FROM feedback WHERE id = ?', [id], (error, row) => (error ? reject(error) : resolve({ row })));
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
function remember(userData, error) {
    if (!error.later) return;
    const { visitor, words, sure } = hashesOf(userData);
    if (!sure && !small(userData.email)) return;
    const entry = { words, visitorNumber: userData.visitorNumber ?? undefined, trace: traceContext.current(), commit: error.later };
    const forget = () => { if (open.get(visitor) === entry) open.delete(visitor); };
    open.set(visitor, entry);
    error.later.end.then((answer) => { if (answer === 'saved') setTimeout(forget, KEPT_MS).unref(); else forget(); });
}

module.exports = { ALREADY_SAVED, WAITS, askAgain, firstTry, firstThanks, emailIsDue, remember };
// <Jun Kai end>
