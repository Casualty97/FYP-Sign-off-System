// Owner: Role 3, Jun Kai.
// Which tries belong to one sign off. A visitor whose save failed taps Submit again, and each tap is a row of its own in
// submission_traces. Its column visit gives every tap of one visitor the same number until one of them is saved, so 3
// visitors who tapped 5 times count as 3 sign offs. The next sign off of that visitor gets a new number.
// The number is the start time of this server and a counter. It says nothing about the visitor, no page shows it, and it goes
// with its row after 30 days, or when the saved sign off is deleted (forgetDeleted in traceStore.js).
// The same visitor means the same mark: the page makes one when it shows its start page and keeps it until it goes back there
// (visitMark in nextVisitor.js). Without a mark, from a page that was open before the marks came, it means the same email and
// name, and a form without one of them gets no number.
// A number ends with "?" when it can be of a visitor who has one already:
// - another mark with the same email or name as a sign off that is not saved yet: a page that was loaded again, a second
//   tablet, or a family.
// - the same mark with another email and another name at once: somebody else can go on with a page that was left open.
// - one that was saved in the last 30 minutes had this mark, email or name: the answer can have been lost on its way to the
//   tablet, so the visitor taps again.
// - the form has no name and no email. This one ends with "??", because a later number without a "?" can be of that visitor too.
// Another mark with the same email and the same name counts as the same visitor for who was saved later, as the save itself counts
// one email of a day. Its number then names the first one of that visitor: "15=12?" is number 15, and its visitor has number 12.
// To know a visitor again only hashes are kept, in memory, with a key made new at each start: until the sign off is saved, for
// a day at most, and 30 minutes after that. There are 500 places for sign offs that are not saved, and one address gets 100 of
// them at most, so that a device that sends form after form cannot take the places of the tablets. Without a place a tap has
// no number. Making one takes some microseconds.
// <Jun Kai start>
const crypto = require('crypto');

const KEPT_MS = 24 * 60 * 60 * 1000;
const MAX_OPEN = 500;
const MAX_OF_ONE = 100;
// The page waits 10 minutes for an answer and then goes back to its start (INACTIVITY_TIMEOUT in frontend/feedback/js/core.js).
// After an error the form stays for 10 more, so a tap can come 20 minutes after the save. Each touch gives the form more time
const SAVED_MS = 30 * 60 * 1000;
const MAX_SAVED = 1000;
const small = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const shares = (entry, visitor) => [...visitor.typed].some((hash) => entry.typed.has(hash));
const knows = (entry, visitor) => [...visitor.typed].every((hash) => entry.typed.has(hash));
// the first number of a visitor: "run-12" for "run-15=12?" and for "run-12?"
const firstOf = (visit) => visit.replace(/\d+=/, '').replace(/\?+$/, '');

function createVisits({ keptMs = KEPT_MS, max = MAX_OPEN, maxOfOne = MAX_OF_ONE, savedMs = SAVED_MS, maxSaved = MAX_SAVED, started = Date.now(), now = () => performance.now() } = {}) {
    const key = crypto.randomBytes(32), open = new Set(), saved = new Set(), run = started.toString(36);
    let last = 0, unsureUntil = 0;
    const hash = (...parts) => crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64');

    function keep(list, entry, ms) {
        entry.timer = setTimeout(forget, ms, list, entry);
        if (entry.timer.unref) entry.timer.unref();
        list.add(entry);
    }
    function forget(list, entry) {
        clearTimeout(entry.timer);
        list.delete(entry);
    }

    // The sign off of this visitor that is not saved yet, or a new one, or null. visitor: { id, typed, from }: the hash that says
    // who it is, those of the email and the name, and the one of the address. A correction stays in its sign off. When what is new in
    // it belongs to another one too, these two can be one visitor, so its number has to end with "?"
    function entryOf(visitor) {
        let own = null, twin = null, maybe = now() < unsureUntil, ofOne = 0;
        for (const entry of open) {
            const same = entry.id === visitor.id;
            if (same && knows(entry, visitor)) return entry;
            if (same && !own && (!entry.typed.size || shares(entry, visitor))) own = entry;
            else if (same || shares(entry, visitor)) maybe = true;
            if (!same && !twin && visitor.typed.size === 2 && knows(entry, visitor)) twin = entry;
            if (entry.from === visitor.from) ofOne += 1;
        }
        for (const before of saved) if (before.id === visitor.id || shares(before, visitor)) maybe = true;
        if (own && (!maybe || own.visit.endsWith('?'))) {
            for (const typed of visitor.typed) own.typed.add(typed);
            return own;
        }
        if (open.size >= max || ofOne >= maxOfOne) return null;
        const names = twin ? `=${firstOf(twin.visit).split('-')[1]}` : '';
        const entry = { ...visitor, visit: `${run}-${last += 1}${names}${!visitor.typed.size ? '??' : maybe ? '?' : ''}` };
        keep(open, entry, keptMs);
        return entry;
    }

    // A saved one is kept with or without a number. When there is no place, every new number ends with "?" until it would have gone
    function remember({ id, typed }) {
        if (saved.size >= maxSaved) unsureUntil = now() + savedMs;
        else if (id || typed.size) keep(saved, { id, typed }, savedMs);
    }

    // For one tap. form: what the page sent, address: of the connection. Gives { visit, saved() }: the number or null, and what to
    // call once this tap is saved. A fault goes to report, and the tap then has no number
    function tap(form, report = () => {}, address = null) {
        const visitor = { id: null, typed: new Set(), from: null };
        let entry = null, over = false;
        try {
            const { userData, visitMark } = form, { email, name } = userData || {}, mail = small(email), called = small(name);
            if (mail) visitor.typed.add(hash('email', mail));
            if (called) visitor.typed.add(hash('name', called));
            visitor.from = hash('address', String(address));
            if (visitMark) visitor.id = hash('mark', visitMark);
            else if (mail && called) visitor.id = hash('both', mail, called);
            if (visitor.id) entry = entryOf(visitor);
        } catch (error) { report(error); }
        return {
            visit: entry && entry.visit,
            saved() {
                if (over) return;
                over = true;
                if (entry) forget(open, entry);
                remember(entry || visitor);
            }
        };
    }

    return { tap, size: () => open.size };
}

module.exports = { createVisits, firstOf, KEPT_MS, MAX_OPEN, MAX_OF_ONE, SAVED_MS, MAX_SAVED };
// <Jun Kai end>
