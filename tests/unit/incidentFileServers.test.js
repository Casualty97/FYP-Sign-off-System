// Owner: Role 3, Jun Kai.
// Unit tests for what the incident file says under "Inside the admin and kiosk servers" about the saved copies of the
// readings (miFileServers() and the miSrv functions in frontend/admin/js/maintenanceIncidents.js). The page script
// runs here as it is, next to the two page scripts it needs. No browser, no server. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const ctx = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), incidentText: String });
vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
// the page's own escaper, from analysis.js
vm.runInContext(read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0], ctx, { filename: 'analysis.js' });
const page = vm.runInContext(`${read('maintenanceIncidents.js')}\n({ miFileServers, miSrvBody, miSrvSaved, miSrvWhy, miSrvOthers, miClock, miStamp });`, ctx, { filename: 'maintenanceIncidents.js' });

const MIN = 60000;
const DAY = 24 * 60 * MIN;
// an incident that opened ten days ago, so the readings of that time are no longer kept
const START = Date.now() - 10 * DAY;
const iso = (ms) => new Date(ms).toISOString();
// the words of a piece of the page, without its tags
const words = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

const CAUSE = { key: 'restart', title: 'A server restarted', verdict: 'not seen', for: [], against: ['No restart in the readings.'], unknown: [] };
// what serverDiagnosis.diagnose() gives for one start: n readings from each server
function diagnosisOf(n, more = {}) {
    return {
        used: true, group: 'services', reopened: false, started: iso(START), from: iso(START - 10 * MIN), to: iso(START + 2 * MIN),
        readings: { admin: n, kiosk: n }, complete: n > 0, unknown: [], causes: n > 0 ? [CAUSE] : [{ ...CAUSE, verdict: 'not known', against: [] }], ...more
    };
}
// one saved copy as incidentEvidence.forIncident() gives it
function copyOf(n, more = {}) {
    return {
        episodeStart: iso(START), state: 'final', capturedAt: iso(START + 4 * MIN), finalisedAt: iso(START + 4 * MIN), rulesVersion: 1,
        readingsAvailable: n > 0, linesLeftOut: false, diagnosis: diagnosisOf(n), ...more
    };
}
const evidenceOf = (more = {}) => ({ episodes: [], removed: [], removedListComplete: true, maxAgeDays: 365, readingsKeptDays: 3, rulesNow: 1, ...more });
// the part of the incident file for an incident whose readings are no longer kept
const fileOf = (evidence, servers = diagnosisOf(0)) => page.miFileServers({ file: { servers, evidence } });

test('a file that was too large to be a copy is said as that, never as a copy removed for the storage limit', () => {
    const at = iso(START + DAY);
    const removed = [{ episodeStart: iso(START), at, why: 'size' }];
    const main = words(fileOf(evidenceOf({ removed })));
    assert.equal(main.includes(`The file saved for this time was larger than a saved copy can be, so it was removed on ${page.miStamp(at)} without being read.`), true, main);
    assert.equal(main.includes('storage limit'), false, main);
    assert.equal(main.includes('A copy of these readings was saved'), false, main);

    // the same for another time it opened
    const earlier = [{ episodeStart: iso(START - DAY), at, why: 'size' }];
    const other = words(fileOf(evidenceOf({ removed: earlier, episodes: [copyOf(27)] }), diagnosisOf(0, { reopened: true })));
    assert.equal(other.includes(`The file saved for this time was larger than a saved copy can be, so it was removed on ${page.miStamp(at)} without being read.`), true, other);
    assert.equal(other.includes('The saved copy was removed'), false, other);

    // a copy that really was removed keeps its own reason
    const limit = words(fileOf(evidenceOf({ removed: [{ episodeStart: iso(START), at, why: 'limit' }] })));
    assert.equal(limit.includes(`A copy of these readings was saved. It was removed on ${page.miStamp(at)} to stay within the storage limit.`), true, limit);
    const age = words(fileOf(evidenceOf({ removed: [{ episodeStart: iso(START), at, why: 'age' }] })));
    assert.equal(age.includes(`A copy of these readings was saved. It was removed on ${page.miStamp(at)} because saved copies are kept for 365 days.`), true, age);
});
// <Jun Kai end>
