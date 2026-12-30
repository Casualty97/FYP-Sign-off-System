// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The admin pages ask the server only for what somebody sees: Feedback Reports has no graph, so it asks for no trend.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8').replace(/\r\n/g, '\n');

test('Feedback Reports asks for no trend, and nothing of its old graph is left', () => {
    const page = /pageName === 'feedback-report'\) \{\n([\s\S]*?)\n {4}\} else if/.exec(read('js', 'navigation.js'))[1];
    assert.match(page, /loadFlaggedFeedback\(\);/);
    assert.match(page, /loadCacheStorageMode\(\);/);
    const calls = [...page.matchAll(/\b(\w+)\(/g)].map((m) => m[1]).filter((name) => /trend|chart/i.test(name));
    assert.deepEqual(calls, []);
    assert.doesNotMatch(read('js', 'dashboard.js'), /visitor-trends|VisitorTrends|currentChartRange|dashboardChartColors/);
    assert.doesNotMatch(read('admin.html'), /feedbackTrendChart|updateChartRange/);
});
// <Jun Kai end>
