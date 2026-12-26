// Owner: Role 3, Jun Kai.
// What a save of the anomaly detection settings changes, read before it is saved: one "before -> after" line per
// changed value, and a warning for a value that is allowed but leaves the kiosk less watched. Nothing here saves or
// refuses anything: the PUT keeps its own checks (settings.validate), and the page asks the admin to confirm.
// <Jun Kai start>
const { DETECTORS } = require('./settings');
const { FIXES, modeLabel } = require('./fixes');

// a visitor path check this far apart lets a broken start screen, question or save go unnoticed for half an hour
const PATH_SLOW_SECONDS = 30 * 60;
// the database and kiosk speed forecast on Maintenance needs this many hours of health results (outlook.js
// MIN_SERVICE_HOURS, pinned by the test), so keeping fewer days means it never becomes ready
const FORECAST_HOURS = 48;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const seconds = (v) => (v % 3600 === 0 ? `${v / 3600} h` : v % 60 === 0 ? `${v / 60} min` : `${v} s`);
const minutes = (v) => (v % 60 === 0 && v >= 60 ? `${v / 60} h` : `${v} min`);
const days = (v) => plural(v, 'day');
const onOff = (v) => (v ? 'On' : 'Off');
const named = (v) => v || 'nobody';

// the drawer's own words for each value, in the drawer's order
const FIELDS = [
    ['enabled', 'Anomaly detection', onOff],
    ['pathCheckEverySeconds', 'Check the visitor path every', seconds],
    ['intervalSeconds', 'Check every', seconds],
    ['healthEverySeconds', 'Run the health checks every', seconds],
    ['retentionDays', 'Keep health results', days],
    ['keepIncidentsDays', 'Keep resolved incidents', days],
    ['quietHours', 'Quiet hours', onOff],
    ['learnFromVerdicts', 'Learn from your answers', onOff],
    ['learnStreak', 'Answers in a row for one step', (v) => plural(v, 'answer')],
    ['learnMaxSteps', 'At most, below your level', (v) => plural(v, 'step')],
    ['learnWindowDays', 'Count answers from the last', days],
    ['cooldownMinutes', 'Open the old incident again if it comes back within', (v) => (v === 0 ? 'Never' : minutes(v))],
    ['clearAfterMinutes', 'Close an incident once it has been normal for', minutes],
    ['offerFixes', 'Offer fixes on incidents', onOff],
    ['faultEmails', 'Email every admin about faults', onOff],
    ['itName', 'Who to call', named],
    ['itReach', 'Phone or how to reach them', (v) => v || 'none'],
    ['fixDelayMinutes', '"Ask, then automatic" waits for an approval for', minutes],
    ['localAi', 'Local AI models', onOff]
];

function changesOf(before, after) {
    const out = [];
    const add = (field, label, from, to) => { if (from !== to) out.push({ field, label, before: from, after: to }); };
    for (const [key, label, show] of FIELDS) {
        if (before[key] !== after[key]) add(key, label, show(before[key]), show(after[key]));
    }
    const a = before.advisor || {};
    const b = after.advisor || {};
    add('advisor.enabled', 'Advisor', onOff(a.enabled), onOff(b.enabled));
    add('advisor.model', 'Advisor model', String(a.model || ''), String(b.model || ''));
    for (const d of DETECTORS) {
        const x = (before.detectors || {})[d.key] || {};
        const y = (after.detectors || {})[d.key] || {};
        add(`detectors.${d.key}.enabled`, `${d.label} detector`, onOff(x.enabled), onOff(y.enabled));
        add(`detectors.${d.key}.sensitivity`, `${d.label} level`, String(x.sensitivity), String(y.sensitivity));
    }
    for (const key of Object.keys(FIXES)) {
        const from = (before.fixes || {})[key];
        const to = (after.fixes || {})[key];
        if (from !== to) add(`fixes.${key}`, FIXES[key].label, modeLabel(from, before), modeLabel(to, after));
    }
    return out;
}

// only a value this save changes is warned about, so a setting saved earlier does not ask again on every save
function warningsOf(before, after) {
    const out = [];
    if (before.enabled !== false && after.enabled === false) {
        out.push({ field: 'enabled', text: 'Anomaly detection off: nothing is checked and no new incident opens, also when a visitor path step fails, so no fix runs by itself and no new fault email goes out until it is on again. Health results are still recorded.' });
    }
    const path = after.pathCheckEverySeconds;
    if (path !== before.pathCheckEverySeconds && path >= PATH_SLOW_SECONDS) {
        out.push({ field: 'pathCheckEverySeconds', text: `Visitor path checked every ${seconds(path)}: a start screen, question or save that stops working can go unnoticed for up to ${seconds(path)}.` });
    }
    const keep = after.retentionDays;
    if (keep !== before.retentionDays && keep * 24 < FORECAST_HOURS) {
        out.push({ field: 'retentionDays', text: `Health results kept ${days(keep)}: the database and kiosk speed forecast on Maintenance needs ${FORECAST_HOURS} hours of them, so it never becomes ready, and Playback has no health results older than ${days(keep)}.` });
    }
    return out;
}

// before: the saved settings; after: the checked settings this save would write (settings.validate(...).settings)
function review(before, after) {
    return { changes: changesOf(before || {}, after || {}), warnings: warningsOf(before || {}, after || {}) };
}

module.exports = { review, PATH_SLOW_SECONDS, FORECAST_HOURS, FIELDS };
// <Jun Kai end>
