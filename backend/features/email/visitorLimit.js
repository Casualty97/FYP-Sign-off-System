// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A limit on the emails to visitors: at most 450 in any 24 hours, all devices together. The sign off form is open to
// everyone on the network and writes to the address that was typed in, so without a limit one device could make the
// centre's mail account send to strangers all day. Gmail stops an account for up to a day after 500 emails. The Lost & Found
// form is open too, and each report sends an email to the centre itself: at most 10 in 24 hours for each of the two servers.
// The fault emails and password resets of the admins use the same account and do not come through here: the other 30 are
// for them.
// One address gets at most half of the 450 (overShare below), so one phone cannot use up the emails of all visitors.
const { performance } = require('perf_hooks');
const requestAddress = require('../../core/requestAddress');
const { isOwnAddress } = require('../../core/localPc');
const heldBack = require('./heldBack');

const MAX_EMAILS = 450;
const ONE_ADDRESS = Math.floor(MAX_EMAILS / 2); // the PC itself, the VIP tablet and a tablet with a name have no such share
const TABLET_SEEN_MIN = 10; // a named tablet reports every minute, so its address counts as its own for so long
const MAX_REPORTS = 10; // emails about Lost & Found reports, for each server
const DAY_MS = 24 * 60 * 60 * 1000;
const DATABASE_MS = 2000; // the longest wait for the count, and for a sign off to say that its email went out

// The sign offs say which emails went out, so both servers count the same and a restart does not start at zero. An email
// goes out right after its sign off is saved, so the index on created_at finds the rows without reading the whole table.
const COUNT = `SELECT COUNT(*) AS n FROM feedback
    WHERE created_at >= NOW() - INTERVAL 25 HOUR AND email_sent_at BETWEEN NOW() - INTERVAL 24 HOUR AND NOW()`;

// The reason comes first, because the title of an incident shows only the start of this text. The sign off route prints it
// as an error, but nothing is broken, so it is kept as a warning and opens no incident about server errors.
const STOPPED = `The kiosk reached its own limit for visitor emails (${MAX_EMAILS} in 24 hours), so this email was not sent`;
const SHARE_STOPPED = `This device used its half of the visitor emails (${ONE_ADDRESS} in 24 hours), so this email was not sent`;
for (const text of [STOPPED, SHARE_STOPPED]) require('../../core/log').onPurpose.add(text);

const onTheWay = []; // the emails this server is sending now, in the order they came; the other server does not see them
// Each email this server sent in the last 24 hours, oldest first: { at, address }. The address is null for the PC itself
// and for an email with no sign off behind it. Only in memory: a restart starts the shares again, not the 450.
const sent = [];
const reports = []; // the same for the emails about Lost & Found reports
let counted = { n: 0, at: -Infinity }; // the last count of the database that worked, and when
const KEPT_MS = 60 * 60 * 1000; // for so long it stands in for counts that fail
let countFails = false;
const saidAt = {}; // when the terminal last said that the emails of one kind are paused

// Counts the visitor emails of the last 24 hours in the database. When it does not say, the last count stays, or 0 when
// that is too old: then the list above decides
async function countInDatabase() {
    let timer;
    try {
        const row = await Promise.race([
            new Promise((resolve, reject) => require('../../core/db').get(COUNT, [], (error, found) => (error ? reject(error) : resolve(found)))),
            new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${DATABASE_MS / 1000} seconds`)), DATABASE_MS); })
        ]);
        const n = Number.parseInt(row.n, 10);
        if (Number.isNaN(n)) throw new Error('the answer is not a number');
        countFails = false;
        counted = { n, at: performance.now() };
    } catch (error) {
        if (!countFails) console.warn(`⚠️ The visitor emails of the last 24 hours could not be counted (${error.message}). Until a count works again, the limit of ${MAX_EMAILS} goes by the last count of the past hour and the emails this server sent`);
        countFails = true;
        if (performance.now() - counted.at > KEPT_MS) counted = { n: 0, at: -Infinity };
    } finally {
        clearTimeout(timer);
    }
}

// All visitor emails of the last 24 hours. The list of this server fills the gaps of the database: a sign off that was
// deleted, and one whose row did not say yet that its email went out when the database counted.
function sentInADay() {
    const now = performance.now(); // a change of the PC's clock does not touch it
    while (sent.length && now - sent[0].at >= DAY_MS) sent.shift();
    return Math.max(sent.length, counted.n + sent.filter(({ at }) => at > counted.at - DATABASE_MS).length);
}

// Whether the VIP tablet of the Kiosk Settings or a tablet with a name on the System Health page is at this address now.
// Every phone that opens the kiosk page reports there too, so only the name says which ones are the centre's.
async function isOwnTablet(address) {
    const { vipTabletIp } = require('../parameters/store').readParametersConfig().contentSettings || {};
    if (require('../feedback/vipTablet').isVipTabletSubmission(vipTabletIp, address)) return true;
    const ids = Object.keys(require('../health/tabletNames').all());
    if (!ids.length) return false;
    const sql = `SELECT ip FROM device_heartbeats
        WHERE device_id IN (${ids.map(() => '?').join(', ')}) AND last_seen >= NOW() - INTERVAL ${TABLET_SEEN_MIN} MINUTE`;
    let timer;
    try {
        const rows = await Promise.race([
            new Promise((resolve, reject) => require('../../core/db').all(sql, ids, (error, found) => (error ? reject(error) : resolve(found)))),
            new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('no answer')), DATABASE_MS); })
        ]);
        return rows.some(({ ip }) => requestAddress.plain(ip) === address);
    } finally {
        clearTimeout(timer);
    }
}

// Whether this address used its half. The tablets are asked for only then, so a normal email asks nothing. When they
// cannot be asked for the email goes out, and only the 450 hold.
async function overShare(place) {
    if (!place.address) return false;
    const now = performance.now();
    const before = [...sent.filter(({ at }) => now - at < DAY_MS), ...onTheWay.slice(0, onTheWay.indexOf(place))];
    if (before.filter(({ address }) => address === place.address).length < ONE_ADDRESS) return false;
    try { return !await isOwnTablet(place.address); } catch { return false; }
}

function sayPaused(kind, text) {
    const now = performance.now();
    if (now - saidAt[kind] < DAY_MS) return; // one line a day, not one per email
    saidAt[kind] = now;
    console.log(`⚠️ ${text}`);
}

// Sends the email about one Lost & Found report. The report is saved before and stays on the Lost & Found page of the admin
async function sendReport(sendEmail) {
    const now = performance.now();
    while (reports.length && now - reports[0] >= DAY_MS) reports.shift();
    if (reports.length >= MAX_REPORTS) {
        sayPaused('reports', `Emails about Lost & Found reports are paused: this server sent ${MAX_REPORTS} in 24 hours. The reports are still saved, see the Lost & Found page.`);
        return { success: false, error: `This server sent ${MAX_REPORTS} emails about Lost & Found reports in 24 hours, so this one was not sent` };
    }
    reports.push(now); // before the email goes, so reports of the same moment see each other
    const result = await sendEmail();
    if (!result.success) reports.splice(reports.indexOf(now), 1);
    return result;
}

// Sends one visitor email. When the limit or a share is reached it answers like an email that failed, with refused
async function send(sendEmail) {
    const address = requestAddress.take();
    const place = { address: address && !isOwnAddress(address) ? address : null };
    onTheWay.push(place); // before the first wait, so emails of the same moment see each other
    try {
        await countInDatabase();
        const over = await overShare(place);
        // both numbers in one step: an email that ends between two steps would be in neither
        if (sentInADay() + onTheWay.indexOf(place) >= MAX_EMAILS) {
            heldBack.note('limit');
            sayPaused('visitors', `Emails to visitors are paused: the kiosk reached its own limit of ${MAX_EMAILS} in 24 hours. Sign offs are still saved, and emails to admins still go out. If the centre did not have that many visitors, someone may be using the form to send emails: look at the newest sign offs`);
            return { success: false, refused: true, why: 'limit', error: STOPPED };
        }
        if (over) {
            heldBack.note('share');
            sayPaused('share', `One device used its half of the visitor emails (${ONE_ADDRESS} in 24 hours), so more emails from there are not sent. Sign offs are still saved, and other devices still send. If it is a tablet of the centre, give it a name under System Health, Tablets`);
            return { success: false, refused: true, why: 'share', error: SHARE_STOPPED };
        }
        const result = await sendEmail();
        if (result.success) sent.push({ at: performance.now(), address: place.address });
        return result;
    } finally {
        onTheWay.splice(onTheWay.indexOf(place), 1);
    }
}

// whether the next visitor email would be held back by the limit of all devices together
async function full() {
    await countInDatabase();
    return sentInADay() + onTheWay.length >= MAX_EMAILS;
}

module.exports = { send, sendReport, full, STOPPED, SHARE_STOPPED, MAX_EMAILS, ONE_ADDRESS };
// <Jun Kai end>
