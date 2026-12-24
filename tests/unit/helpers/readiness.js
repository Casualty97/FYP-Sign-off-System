// Owner: Role 3, Jun Kai.
// Gives a made up status of the path check the readiness the server would send with it (maintenance/readiness.js), so the
// page tests read the real codes.
// <Jun Kai start>
const { decide } = require('../../../backend/features/maintenance/readiness');

const MAX_AGE_MS = 11 * 60 * 1000; // healthRecorder.maxAgeMs with a round every 5 minutes
// a Tablets check as checks.js answers it. ages: how many seconds ago each tablet reported
const tabletsCheck = (ages, atMs, onlineWindowSeconds = 180) => ({ key: 'tablets', at: new Date(atMs).toISOString(),
    detail: { onlineWindowSeconds, devices: ages.map((age, i) => ({ device_id: `t${i}`, seconds_ago: age, online: age <= onlineWindowSeconds })) } });

function withReadiness(status, { now, ages = [20, 40], tablets = tabletsCheck(ages, now) }) {
    const start = status.lastRun && status.lastRun.steps.find((step) => step.key === 'start');
    const open = start && start.detail ? start.detail : { open: true };
    return Object.assign(status, { readiness: decide({ status, open, tablets, tabletsMaxAgeMs: MAX_AGE_MS, now }) });
}

module.exports = { withReadiness, tabletsCheck, MAX_AGE_MS };
// <Jun Kai end>
