// Owner: Role 3, Jun Kai.
// Which tries belong to one sign off. A visitor whose save failed taps Submit again, and each tap is a row of its own in
// submission_traces. Its column visit gives every tap of one visitor the same number until one of them is saved, so 3
// visitors who tapped 5 times count as 3 sign offs. The next sign off of that visitor gets a new number.
// The number is the start time of this server and a counter. It says nothing about the visitor, no page shows it, and it goes
// with its row after 30 days, or when the saved sign off is deleted (forgetDeleted in traceStore.js).
// The same visitor means the same email and name, as in the save (feedback/openSignOffs.js). When one of them is missing, the
// raw photo decides, and without it there is no number. A number ends with "?" when it can be of a visitor who has one already:
// - the tap shares only the email or only the name with a sign off that is not saved yet: a corrected letter, or a family.
// - it shares one of them, or both, with a sign off that was saved in the last 30 minutes: the answer can have been lost on
//   its way to the tablet, so the visitor taps again.
// - the form has no name and no email: a visitor who took a new photo is not to be told from the next one.
// To know a visitor again only hashes are kept, in memory, with a key made new at each start: until the sign off is saved, for
// a day at most, and 30 minutes after that. There are 500 places for sign offs that are not saved, and one address gets 100 of
// them at most, so that a device that sends form after form cannot take the places of the tablets. Without a place a tap has
// no number.
// Nobody waits for a number: the name and the email take some microseconds, and the photo is read beside the save. The row of the
// tap waits for the photo 5 seconds at most, so a drive that hangs costs the number and not the row.
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const { plainName, insideUploads } = require('../../core/photoFiles');

const KEPT_MS = 24 * 60 * 60 * 1000;
const MAX_OPEN = 500;
const MAX_OF_ONE = 100;
// The page waits 10 minutes for an answer and then goes back to its start (INACTIVITY_TIMEOUT in frontend/feedback/js/core.js).
// After an error the form stays for 10 more, so a tap can come 20 minutes after the save. Each touch gives the form more time
const SAVED_MS = 30 * 60 * 1000;
const MAX_SAVED = 1000;
const READ_MS = 5000;
const small = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const alike = (a, b) => Boolean((a.who && a.who === b.who) || (a.email && a.email === b.email) || (a.name && a.name === b.name));

function createVisits({ keptMs = KEPT_MS, max = MAX_OPEN, maxOfOne = MAX_OF_ONE, savedMs = SAVED_MS, maxSaved = MAX_SAVED, readMs = READ_MS, started = Date.now(), now = () => performance.now() } = {}) {
    const key = crypto.randomBytes(32), open = new Set(), saved = new Set(), run = started.toString(36);
    let last = 0, unsureUntil = 0;
    const hash = (...parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');

    async function pictureOf(photoId) {
        const file = plainName(photoId) && insideUploads(`photos/${plainName(photoId)}`);
        if (!file) return null;
        const sum = crypto.createHmac('sha256', key);
        for await (const part of fs.createReadStream(file)) sum.update(part);
        return sum.digest('base64');
    }

    const late = () => new Promise((resolve) => { const timer = setTimeout(resolve, readMs); if (timer.unref) timer.unref(); });

    function keep(list, entry, ms) {
        entry.timer = setTimeout(forget, ms, list, entry);
        if (entry.timer.unref) entry.timer.unref();
        list.add(entry);
    }
    function forget(list, entry) {
        clearTimeout(entry.timer);
        list.delete(entry);
    }

    // The sign off of this visitor that is not saved yet, or a new one. visitor: { who, email, name, from }, hashes or null
    function entryOf(visitor) {
        let maybe = (!visitor.email && !visitor.name) || now() < unsureUntil, ofOne = 0;
        for (const entry of open) {
            if (entry.who === visitor.who) return entry;
            if (alike(entry, visitor)) maybe = true;
            if (entry.from === visitor.from) ofOne += 1;
        }
        if (open.size >= max || ofOne >= maxOfOne) return null;
        for (const before of saved) if (before.visitor !== visitor && alike(before.visitor, visitor)) maybe = true;
        const entry = { ...visitor, visit: `${run}-${last += 1}${maybe ? '?' : ''}` };
        keep(open, entry, keptMs);
        return entry;
    }

    // A saved one is kept with or without a number. When there is no place, every new number ends with "?" until it would have gone
    function remember(visitor) {
        if (saved.size >= maxSaved) unsureUntil = now() + savedMs;
        else if (visitor.who || visitor.email || visitor.name) keep(saved, { visitor }, savedMs);
    }

    // For one tap. address: of the connection. Gives { visit(), ready, saved() }: the number or null, a promise while the photo is
    // read (else null), and what to call once this tap is saved. A fault goes to report, and the tap then has no number
    function tap(userData, report = () => {}, address = null) {
        const visitor = { who: null, email: null, name: null, from: null };
        let entry = null, over = false, ready = null;
        function found(who) {
            if (!who) return;
            visitor.who = who;
            entry = entryOf(visitor);
            if (entry && over) forget(open, entry);
        }
        try {
            const { email, name, photoId } = userData || {}, mail = small(email), called = small(name);
            Object.assign(visitor, { email: mail ? hash('email', mail) : null, name: called ? hash('name', called) : null, from: hash('address', String(address)) });
            if (mail && called) found(hash(mail, called));
            else if (photoId) ready = Promise.race([pictureOf(photoId).then(found).catch(report), late()]);
        } catch (error) { report(error); }
        return {
            visit: () => (entry ? entry.visit : null),
            ready,
            saved() {
                if (over) return;
                over = true;
                if (entry) forget(open, entry);
                remember(visitor);
            }
        };
    }

    return { tap, size: () => open.size };
}

module.exports = { createVisits, KEPT_MS, MAX_OPEN, MAX_OF_ONE, SAVED_MS, MAX_SAVED };
// <Jun Kai end>
