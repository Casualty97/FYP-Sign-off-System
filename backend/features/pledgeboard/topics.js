// Owner: Role 3, Jun Kai. Previous team: Xuanyang (the built in topics).
// The pledge topics: the list the staff saved (backend/data/pledge-topics.json), or the built in one when that file is
// missing, empty or cannot be read. Used by the pledge pages and by the school report.
// <Jun Kai start>
const topicsFile = require('../../core/settingsFile').open('pledge-topics.json');

const DEFAULT_PLEDGE_TOPICS = [
    { value: 'climate-change', label: 'Climate Change' },
    { value: 'renewable-energy', label: 'Renewable Energy' },
    { value: 'sustainable-living', label: 'Sustainable Living' },
    { value: 'ocean-conservation', label: 'Ocean Conservation' },
    { value: 'ethical-governance', label: 'Ethical Governance' },
    { value: 'community-impact', label: 'Community Impact' }
];

function readPledgeTopics() {
    const topics = topicsFile.read();
    return topics && topics.length > 0 ? topics : DEFAULT_PLEDGE_TOPICS;
}

module.exports = { readPledgeTopics, savePledgeTopics: topicsFile.save };
// <Jun Kai end>
