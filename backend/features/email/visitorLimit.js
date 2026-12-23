// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A limit on the thank you emails to visitors, all devices together: at most 300 are started in any 60 minutes. The sign
// off form is open to everyone on the network and writes to the address that was typed in, so without a limit one device
// can make the centre's mail account send to hundreds of strangers, and the mail provider may then block the account.
// Every email that is started counts, also one that fails: a send that timed out may still have gone out.
// Emails to admins do not come through here. Kept in memory: each server counts its own, and a restart starts at zero.
const { performance } = require('perf_hooks');

const MAX_EMAILS = 300;
const WINDOW_MS = 60 * 60 * 1000;

// the reason comes first, because the title of an incident about failed emails shows only the start of this text
const STOPPED = `The kiosk reached its own limit for visitor emails (${MAX_EMAILS} in 60 minutes), so this email was not sent`;

const started = []; // when each email of the last 60 minutes was started, oldest first
let saidAt = null;

// true when a visitor email may be sent now. It has then taken its place
function takePlace() {
    const now = performance.now(); // a change of the PC's clock does not touch it
    while (started.length && now - started[0] >= WINDOW_MS) started.shift();
    if (started.length < MAX_EMAILS) {
        started.push(now);
        return true;
    }
    if (saidAt === null || now - saidAt >= WINDOW_MS) { // one line an hour, not one per email
        saidAt = now;
        const minutes = Math.ceil((started[0] + WINDOW_MS - now) / 60000);
        console.log(`⚠️ Thank you emails are paused: the kiosk started ${MAX_EMAILS} of them in the last 60 minutes, which is its own limit. The next one can go out in about ${minutes} minute${minutes === 1 ? '' : 's'}. If the centre did not have that many visitors, someone may be using the form to send emails: look at the newest sign offs`);
    }
    return false;
}

module.exports = { takePlace, STOPPED };
// <Jun Kai end>
