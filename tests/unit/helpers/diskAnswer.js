// Owner: Role 3, Jun Kai. A disk forecast written by hand for a test of a page, with the time left in the server's own words
// (leftOf in backend/features/maintenance/predict.js), as every page gets it
// <Jun Kai start>
const { leftOf } = require('../../../backend/features/maintenance/predict');

module.exports = (disk, now = Date.parse('2026-12-16T04:00:00Z')) => {
    const full = { measuredAt: new Date(now).toISOString(), stale: false, usable: true, rateDays: 8, ...disk };
    return disk && disk.state !== 'learning' ? { ...full, left: leftOf(full, now) } : disk;
};
// <Jun Kai end>
