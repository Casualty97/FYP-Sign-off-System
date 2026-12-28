// Owner: Role 3, Jun Kai.
// Which tries belong to one sign off. A visitor whose save failed taps Submit again, and each tap is a row of its own in
// submission_traces. Its column visit gives every tap of one visitor the same number until one of them is saved, so 3
// visitors who tapped 5 times count as 3 sign offs. The next sign off of that visitor gets a new number.
// The number is the start time of this server and a counter. It says nothing about the visitor, no page shows it, and it goes
// with its row after 30 days, or at once when the saved sign off is deleted (forgetVisits in traceStore.js).
// The same visitor means the same email and name, as in the save (feedback/openSignOffs.js). When one of them is missing, the
// raw photo decides, and without it there is no number. A tap that shares only the email or only the name with a sign off
// that is not saved yet can be the same visitor who corrected a letter, or the next one of a family: its number ends with "?".
// To know a visitor again only hashes are kept, in memory, with a key made new at each start: until the sign off is saved, for
// a day at most, and for 500 sign offs at most. When all 500 places are taken a new one gets no number.
// Nobody waits for a number: the name and the email take some microseconds, and the photo is read beside the save. The row of the
// tap waits for the photo 5 seconds at most, so a drive that hangs costs the number and not the row.
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const { plainName, insideUploads } = require('../../core/photoFiles');

const KEPT_MS = 24 * 60 * 60 * 1000;
const MAX_OPEN = 500;
const READ_MS = 5000;
const small = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function createVisits({ keptMs = KEPT_MS, max = MAX_OPEN, readMs = READ_MS, started = Date.now() } = {}) {
    const key = crypto.randomBytes(32), open = new Set(), run = started.toString(36);
    let last = 0;
    const hash = (...parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');

    async function pictureOf(photoId) {
        const file = plainName(photoId) && insideUploads(`photos/${plainName(photoId)}`);
        if (!file) return null;
        const sum = crypto.createHmac('sha256', key);
        for await (const part of fs.createReadStream(file)) sum.update(part);
        return sum.digest('base64');
    }

    const late = () => new Promise((resolve) => { const timer = setTimeout(resolve, readMs); if (timer.unref) timer.unref(); });

    function forget(entry) {
        clearTimeout(entry.timer);
        open.delete(entry);
    }

    // The sign off of these hashes that is not saved yet, or a new one. who: the visitor for sure. email, name: hashes, or null
    function entryOf(who, email, name) {
        let maybe = false;
        for (const entry of open) {
            if (entry.who === who) return entry;
            if ((email && entry.email === email) || (name && entry.name === name)) maybe = true;
        }
        if (open.size >= max) return null;
        const entry = { who, email, name, visit: `${run}-${last += 1}${maybe ? '?' : ''}`, timer: null };
        entry.timer = setTimeout(forget, keptMs, entry);
        if (entry.timer.unref) entry.timer.unref();
        open.add(entry);
        return entry;
    }

    // For one tap. Gives { visit(), ready, saved() }: the number or null, a promise while the photo is read (else null), and what
    // to call once this tap is saved. A fault goes to report, and the tap then has no number
    function tap(userData, report = () => {}) {
        let entry = null, over = false, ready = null;
        const found = (value) => { entry = value; if (entry && over) forget(entry); };
        try {
            const { email, name, photoId } = userData || {}, mail = small(email), called = small(name);
            const parts = [mail && hash('email', mail), called && hash('name', called)];
            if (mail && called) found(entryOf(hash(mail, called), ...parts));
            else if (photoId) ready = Promise.race([pictureOf(photoId).then((picture) => found(picture && entryOf(picture, ...parts))).catch(report), late()]);
        } catch (error) { report(error); }
        return {
            visit: () => (entry ? entry.visit : null),
            ready,
            saved() { over = true; if (entry) forget(entry); }
        };
    }

    return { tap, size: () => open.size };
}

module.exports = { createVisits, KEPT_MS, MAX_OPEN };
// <Jun Kai end>
