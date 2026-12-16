// Owner: Role 3, Jun Kai.
// Unit tests for the check before a save of the anomaly detection settings: the changes and the warnings.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const settings = require('../../backend/features/aiops/settings');
const outlook = require('../../backend/features/maintenance/outlook');
const { review, PATH_SLOW_SECONDS, FORECAST_HOURS } = require('../../backend/features/aiops/settingsReview');

const clone = (value) => JSON.parse(JSON.stringify(value));
const before = () => clone(settings.DEFAULTS);
// the same checked object the PUT would save, built from the defaults so the real settings file is never read
const after = (changes, previous = before()) => {
    const result = settings.validate(changes, previous);
    assert.equal(result.error, undefined);
    return result.settings;
};
const fields = (list) => list.map((x) => x.field);

test('the retention warning follows the forecast minimum in outlook.js', () => {
    assert.equal(FORECAST_HOURS, outlook.MIN_SERVICE_HOURS);
});

test('the path warning starts at 30 minutes, inside the allowed range', () => {
    assert.equal(PATH_SLOW_SECONDS, 1800);
    const [min, max] = settings.LIMITS.pathCheckEverySeconds;
    assert.ok(min < PATH_SLOW_SECONDS && PATH_SLOW_SECONDS <= max);
});

test('saving the defaults again changes nothing and warns about nothing', () => {
    assert.deepEqual(review(before(), after({})), { changes: [], warnings: [] });
});

test('a plain change is listed with the drawer words, before and after, and gives no warning', () => {
    const { changes, warnings } = review(before(), after({ intervalSeconds: 120 }));
    assert.deepEqual(changes, [{ field: 'intervalSeconds', label: 'Check every', before: '1 min', after: '2 min' }]);
    assert.deepEqual(warnings, []);
});

test('switching anomaly detection off warns that no incident opens', () => {
    const { changes, warnings } = review(before(), after({ enabled: false }));
    assert.deepEqual(fields(warnings), ['enabled']);
    assert.match(warnings[0].text, /no new incident opens/);
    assert.match(warnings[0].text, /Health results are still recorded/);
    assert.deepEqual(changes[0], { field: 'enabled', label: 'Anomaly detection', before: 'On', after: 'Off' });
});

test('the path check warns from 30 minutes, not just below', () => {
    assert.deepEqual(fields(review(before(), after({ pathCheckEverySeconds: PATH_SLOW_SECONDS - 60 })).warnings), []);
    const { warnings } = review(before(), after({ pathCheckEverySeconds: PATH_SLOW_SECONDS }));
    assert.deepEqual(fields(warnings), ['pathCheckEverySeconds']);
    assert.match(warnings[0].text, /up to 30 min/);
});

test('keeping health results under 2 days warns about the forecast, 2 days does not', () => {
    assert.deepEqual(fields(review(before(), after({ retentionDays: 2 })).warnings), []);
    const { warnings } = review(before(), after({ retentionDays: 1 }));
    assert.deepEqual(fields(warnings), ['retentionDays']);
    assert.match(warnings[0].text, /needs 48 hours/);
});

test('a risky value saved earlier does not warn again when something else changes', () => {
    const saved = after({ enabled: false, pathCheckEverySeconds: 3600, retentionDays: 1 });
    const { changes, warnings } = review(saved, after({ intervalSeconds: 120 }, saved));
    assert.deepEqual(warnings, []);
    assert.deepEqual(fields(changes), ['intervalSeconds']);
});

test('moving from one risky value to another warns again', () => {
    const saved = after({ pathCheckEverySeconds: 1800 });
    assert.deepEqual(fields(review(saved, after({ pathCheckEverySeconds: 3600 }, saved)).warnings), ['pathCheckEverySeconds']);
});

test('switching detection back on gives no warning', () => {
    const saved = after({ enabled: false });
    assert.deepEqual(review(saved, after({ enabled: true }, saved)).warnings, []);
});

test('detector, fix and advisor changes are listed by name', () => {
    const d = settings.DETECTORS[0];
    const fixKey = Object.keys(before().fixes)[0];
    const { changes } = review(before(), after({ detectors: { [d.key]: { sensitivity: 5 } }, fixes: { [fixKey]: 'auto' }, advisor: { enabled: false } }));
    assert.deepEqual(fields(changes).sort(), ['advisor.enabled', `detectors.${d.key}.sensitivity`, `fixes.${fixKey}`].sort());
    const level = changes.find((c) => c.field === `detectors.${d.key}.sensitivity`);
    assert.equal(level.label, `${d.label} level`);
    assert.equal(level.after, '5');
});
// <Jun Kai end>
