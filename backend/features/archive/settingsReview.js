// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Warnings for Visitor Data Archive settings that are allowed but risky, shown before the save (POST
// /api/admin/visitor-archive/settings/review) and sent back with it (PUT .../settings). Only a value this save changes
// is warned about, so a setting saved earlier does not ask again. Nothing here saves or refuses anything.
//  - A keep period under 30 days with "delete the records" on: each archive run takes almost all sign off history
//    out of the database.
//  - An automatic archive time inside the opening hours that the Operating Hours policies set. The scheduler starts a
//    due run at its next 15 minute tick, so the scheduled time and 15 minutes after it are both checked.
const schedule = require('./visitorSchedule');
const openState = require('../serverControl/openState');
const { EVIDENCE_DAYS } = require('../maintenance/outlook');

const KEEP_SHORT_DAYS = 30;
const TICK_MINUTES = 15;        // visitorScheduler.js TICK_MS
const RUNS_CHECKED = 8;         // the next runs looked at, within RUNS_DAYS
const RUNS_DAYS = 35;
const DAY_MS = 24 * 60 * 60 * 1000;

const TYPES = [
    // two forecasts read the feedback of these days, so only a shorter keep period takes days away from them
    { key: 'feedback', label: 'Feedback', what: 'feedback', alsoUnder: EVIDENCE_DAYS, also: ` The forecasts "Sign offs at this hour" and "Maintenance window" on Maintenance and Diagnostics look at the past ${EVIDENCE_DAYS - 1} days of feedback, so they then have fewer days to work with.` },
    { key: 'lostFound', label: 'Lost & found', what: 'lost and found reports' }
];

// the keep period in days, or null for months and years (never under 28 days)
function keepDays(keep) {
    if (!keep) return null;
    if (keep.unit === 'days') return Number(keep.amount);
    if (keep.unit === 'weeks') return Number(keep.amount) * 7;
    return null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function shortKeep(settings, type) {
    const part = settings && settings[type.key];
    if (!settings || !settings.deleteAfterArchive || !part || !part.enabled) return null;
    const days = keepDays(part.keep);
    return days !== null && days < KEEP_SHORT_DAYS ? days : null;
}

function keepWarnings(before, after) {
    const out = [];
    for (const type of TYPES) {
        const days = shortKeep(after, type);
        if (days === null) continue;
        const was = shortKeep(before, type);
        if (was !== null && was <= days) continue;
        out.push({
            field: `${type.key}.keep`,
            text: `${type.label} kept ${plural(days, 'day')}, then archived and deleted: each archive run takes ${type.what} older than ${plural(days, 'day')} out of the database (the archive file keeps them), so admin lists and charts then cover only about the last ${plural(days, 'day')}.${days < type.alsoUnder ? type.also : ''}`
        });
    }
    return out;
}

const SCHEDULE_KEYS = ['enabled', 'frequency', 'dayOfMonth', 'weekday', 'everyDays', 'time'];

function scheduleChanged(before, after) {
    const a = (after && after.automatic) || {};
    const b = (before && before.automatic) || {};
    if (!a.enabled) return false;
    if (!b.enabled) return true;
    return SCHEDULE_KEYS.some((key) => a[key] !== b[key]);
}

// the next automatic runs as the scheduler works them out (visitorSchedule.js)
function nextRuns(auto, state, now) {
    const runs = [];
    let at = schedule.nextDueAt(auto, state, now);
    const end = now.getTime() + RUNS_DAYS * DAY_MS;
    while (at && runs.length < RUNS_CHECKED && at.getTime() <= end) {
        runs.push(at);
        at = auto.frequency === 'custom' ? new Date(at.getTime() + auto.everyDays * DAY_MS) : schedule.nextScheduledAt(auto, at);
    }
    return runs;
}

function timeWarnings(before, after, { now, state, readPolicyList }) {
    if (!scheduleChanged(before, after)) return [];
    let list;
    try {
        list = readPolicyList();
    } catch {
        return [{ field: 'automatic.time', text: 'Could not check the automatic archive time against Operating Hours, because the policies could not be read.' }];
    }
    if (!list) return []; // the policies do not set opening hours here, so there is nothing to compare with
    const isOpen = (t) => openState.work({ now: t, readMode: () => 'auto', readPolicies: () => list, readClosed: () => false, env: { KIOSK_AUTOMATION: 'on' } }).open;
    const runs = nextRuns(after.automatic, state || {}, now);
    const inside = runs.filter((at) => isOpen(at) || isOpen(new Date(at.getTime() + TICK_MINUTES * 60 * 1000)));
    if (!inside.length) return [];
    const first = schedule.toSgtDateTime(inside[0]).slice(0, 16);
    const count = runs.length > 1 ? ` (${inside.length} of the next ${runs.length} runs)` : '';
    return [{
        field: 'automatic.time',
        text: `Automatic archive while the kiosk is open: the run at ${first}${count} falls inside the opening hours set on Operating Hours. Visitor saves still go first, but sign offs can be slower while the archive runs.`
    }];
}

function knownPolicies() {
    if (!openState.hoursKnown()) throw new Error('the operating hours are not known');
    return openState.policiesInForce();
}

// before and after are full settings objects (after = validate(...).settings)
function review(before, after, { now = new Date(), state = {}, readPolicyList = knownPolicies } = {}) {
    return { warnings: [...keepWarnings(before || {}, after || {}), ...timeWarnings(before || {}, after || {}, { now, state, readPolicyList })] };
}

module.exports = { review, nextRuns, keepDays, KEEP_SHORT_DAYS, TICK_MINUTES };
// <Jun Kai end>
