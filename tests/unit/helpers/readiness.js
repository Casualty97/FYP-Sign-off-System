// Owner: Role 3, Jun Kai.
// Gives a made up status of the path check the readiness the server would send with it (maintenance/readiness.js), so the
// page tests read the real codes.
// <Jun Kai start>
const { decide } = require('../../../backend/features/maintenance/readiness');

// a Tablets check as checks.js answers it. ages: how many seconds ago each tablet reported
const tabletsCheck = (ages, onlineWindowSeconds = 180) => ({ key: 'tablets',
    detail: { onlineWindowSeconds, devices: ages.map((age, i) => ({ device_id: `t${i}`, seconds_ago: age, online: age <= onlineWindowSeconds })) } });

// the newest real sign offs were read, and nothing is wrong with them (realSaves.js)
const SAVES = { state: 'read', n: 0 };

function withReadiness(status, { now, ages = [20, 40], tablets = tabletsCheck(ages), hours = null, saves = SAVES }) {
    const start = status.lastRun && status.lastRun.steps.find((step) => step.key === 'start');
    const open = start && start.detail ? start.detail : { open: true };
    return Object.assign(status, { readiness: decide({ status, open, hours, tablets, saves, now }) });
}

module.exports = { withReadiness, tabletsCheck, SAVES };
// <Jun Kai end>
