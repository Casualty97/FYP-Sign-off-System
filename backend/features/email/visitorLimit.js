// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A limit on the emails to visitors: at most 450 in any 24 hours, all devices together. The sign off form is open to
// everyone on the network and writes to the address that was typed in, so without a limit one device could make the
// centre's mail account send to strangers all day. Gmail stops an account for up to a day after 500 emails. The fault
// emails and password resets of the admins use the same account and do not come through here: the other 50 are for them.
const { performance } = require('perf_hooks');

const MAX_EMAILS = 450;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATABASE_MS = 2000; // the longest wait for the count, and for a sign off to say that its email went out

// The sign offs say which emails went out, so both servers count the same and a restart does not start at zero. An email
// goes out right after its sign off is saved, so the index on created_at finds the rows without reading the whole table.
const COUNT = `SELECT COUNT(*) AS n FROM feedback
    WHERE created_at >= NOW() - INTERVAL 25 HOUR AND email_sent_at BETWEEN NOW() - INTERVAL 24 HOUR AND NOW()`;

// The reason comes first, because the title of an incident shows only the start of this text. The sign off route prints it
// as an error, but nothing is broken, so it is kept as a warning and opens no incident about server errors.
const STOPPED = `The kiosk reached its own limit for visitor emails (${MAX_EMAILS} in 24 hours), so this email was not sent`;
require('../../core/log').onPurpose.add(STOPPED);

const onTheWay = []; // the emails this server is sending now, in the order they came; the other server does not see them
const sent = []; // when each email of this server went out in the last 24 hours, oldest first
let countFails = false;
let saidAt = null;

// the visitor emails of the last 24 hours in the database, or 0 when it does not say: then the list above decides
async function countInDatabase() {
    let timer;
    try {
        const row = await Promise.race([
            new Promise((resolve, reject) => require('../../core/db').get(COUNT, [], (error, found) => (error ? reject(error) : resolve(found)))),
            new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${DATABASE_MS / 1000} seconds`)), DATABASE_MS); })
        ]);
        const n = Number.parseInt(row && row.n, 10);
        if (Number.isNaN(n)) throw new Error('the answer is not a number');
        countFails = false;
        return n;
    } catch (error) {
        if (!countFails) console.warn(`⚠️ The visitor emails of the last 24 hours could not be counted (${error.message}). Until a count works again, the limit of ${MAX_EMAILS} counts only the emails this server sent since its start`);
        countFails = true;
        return 0;
    } finally {
        clearTimeout(timer);
    }
}

// All visitor emails of the last 24 hours. The list of this server fills the gaps of the database: a sign off that was
// deleted, and one whose row does not say yet that its email went out a moment ago.
function sentInADay(inDatabase) {
    const now = performance.now(); // a change of the PC's clock does not touch it
    while (sent.length && now - sent[0] >= DAY_MS) sent.shift();
    const justNow = sent.filter((at) => now - at < DATABASE_MS).length;
    return Math.max(sent.length, inDatabase + justNow);
}

function sayPaused() {
    const now = performance.now();
    if (saidAt !== null && now - saidAt < DAY_MS) return; // one line a day, not one per email
    saidAt = now;
    console.log(`⚠️ Emails to visitors are paused: the kiosk reached its own limit of ${MAX_EMAILS} in 24 hours. Sign offs are still saved, and emails to admins still go out. If the centre did not have that many visitors, someone may be using the form to send emails: look at the newest sign offs`);
}

// Sends one visitor email. When the limit is reached it answers like an email that failed
async function send(sendEmail) {
    const place = {};
    onTheWay.push(place); // before the first wait, so emails of the same moment see each other
    try {
        const inDatabase = await countInDatabase();
        // both numbers in one step: an email that ends between two steps would be in neither
        if (sentInADay(inDatabase) + onTheWay.indexOf(place) >= MAX_EMAILS) {
            sayPaused();
            return { success: false, error: STOPPED };
        }
        const result = await sendEmail();
        if (result && result.success) sent.push(performance.now());
        return result;
    } finally {
        onTheWay.splice(onTheWay.indexOf(place), 1);
    }
}

module.exports = { send, STOPPED };
// <Jun Kai end>
