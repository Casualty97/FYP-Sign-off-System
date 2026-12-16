// Owner: Role 3, Jun Kai.
// Unit tests for the reliability rules (backend/features/aiops/reliability.js): watched time, uptime, time to detect,
// time to recover and which days are worked out again. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const rel = require('../../backend/features/aiops/reliability');

const MIN = 60000;
const DAY = 86400000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (min) => new Date(T0 + min * MIN);
const keep = { healthDays: 30, pathDays: 8, incidentDays: 90 };

// health rows of one round every 5 minutes between two minute marks, the kiosk and database checks each
const roundsRows = (fromMin, toMin, downAt = []) => {
    const rows = [];
    for (let m = fromMin; m < toMin; m += 5) {
        rows.push({ at: at(m), check_key: 'kiosk', status: 'ok' });
        rows.push({ at: at(m), check_key: 'database', status: downAt.includes(m) ? 'down' : 'ok' });
    }
    return rows;
};

test('a round counts until the next one, at most 15 minutes, and a gap is not watched', () => {
    const segments = rel.timeline([{ t: 0, down: false }, { t: 5 * MIN, down: true }, { t: 100 * MIN, down: false }]);
    assert.deepEqual(segments, [
        { from: 0, to: 5 * MIN, down: false },
        { from: 5 * MIN, to: 20 * MIN, down: true },
        { from: 100 * MIN, to: 115 * MIN, down: false }
    ]);
    assert.deepEqual(rel.sumIn(segments, 0, 200 * MIN), { watched: 35 * MIN, down: 15 * MIN });
    assert.deepEqual(rel.sumIn(segments, 10 * MIN, 105 * MIN), { watched: 15 * MIN, down: 10 * MIN }, 'cut at both ends');
});

test('a round needs a kiosk row and is down when the kiosk or the database check said down', () => {
    const rounds = rel.roundsOf([
        { at: at(0), check_key: 'kiosk', status: 'ok' }, { at: at(0), check_key: 'database', status: 'down' },
        { at: at(5), check_key: 'database', status: 'ok' },
        { at: at(10), check_key: 'kiosk', status: 'down' }, { at: at(10), check_key: 'server', status: 'down' },
        { at: at(15), check_key: 'kiosk', status: 'ok' }, { at: at(15), check_key: 'server', status: 'down' }
    ]);
    assert.deepEqual(rounds.map((r) => [(r.t - T0) / MIN, r.down]), [[0, true], [10, true], [15, false]], 'the server tone never counts as down');
});

test('a database outage cuts in as down time even with no rounds in it', () => {
    const segments = rel.timeline([{ t: 0, down: false }, { t: 5 * MIN, down: false }], [{ from: 8 * MIN, to: 60 * MIN }]);
    assert.deepEqual(rel.sumIn(segments, 0, DAY), { watched: 60 * MIN, down: 52 * MIN });
});

test('outages come from past outage episodes and from an open outage resolved as database-back', () => {
    const outage = { id: 5, fingerprint: 'services:down:database', detector: 'services', evidence: { since: at(40).toISOString() } };
    const slow = { id: 6, fingerprint: 'services:slow:database', detector: 'services', evidence: {} };
    const events = new Map([
        [5, [
            { id: 1, at: at(0), type: 'opened', detail: { past: true } }, { id: 2, at: at(10), type: 'resolved', detail: { auto: true } },
            { id: 3, at: at(45), type: 'reopened', detail: {} }, { id: 4, at: at(70), type: 'resolved', detail: { auto: true, reason: 'database-back' } }
        ]],
        [6, [{ id: 5, at: at(0), type: 'opened', detail: { past: true } }, { id: 6, at: at(10), type: 'resolved', detail: {} }]]
    ]);
    assert.deepEqual(rel.outagesOf([outage, slow], events).map((o) => [(o.from - T0) / MIN, (o.to - T0) / MIN]), [[0, 10], [40, 70]]);
});

test('episodes run from opened or reopened to the next resolved, and the evidence start goes to the last one only', () => {
    const incident = { id: 1, detector: 'services', evidence: { since: at(100).toISOString() } };
    const events = [
        { id: 10, at: at(0), type: 'opened', detail: {} },
        { id: 11, at: at(20), type: 'resolved', detail: { auto: true } },
        { id: 12, at: at(120), type: 'reopened', detail: {} },
        { id: 13, at: at(150), type: 'resolved', detail: { reason: 'false-alarm' } },
        { id: 14, at: at(200), type: 'reopened', detail: {} }
    ];
    const eps = rel.episodesOf(incident, events);
    assert.deepEqual(eps.map((e) => [e.eventId, e.resolvedAt && (e.resolvedAt - T0) / MIN, e.falseAlarm]), [[10, 20, false], [12, 150, true], [14, null, false]]);
    assert.equal(eps[2].startedAt, null, 'since (100) is before the episode before ended (150), so it is not this episode\'s start');
    const two = rel.episodesOf(incident, events.slice(0, 3));
    assert.equal(two[1].startedAt, T0 + 100 * MIN, 'since between the last resolve and the reopen is the start');
    assert.equal(rel.episodesOf({ ...incident, evidence: { since: at(500).toISOString() } }, events.slice(0, 1))[0].startedAt, null, 'a start after the opening is ignored');
});

test('detect and recover are watched time, and past or false alarm episodes have neither', () => {
    const segments = rel.timeline(rel.roundsOf([...roundsRows(0, 30), ...roundsRows(600, 700)]));
    const incident = { id: 7, detector: 'services', kind: 'down', severity: 'warn' };
    const ep = { eventId: 70, openedAt: T0 + 610 * MIN, resolvedAt: T0 + 640 * MIN, past: false, falseAlarm: false, startedAt: T0 + 10 * MIN };
    const row = rel.episodeRow(incident, ep, segments);
    assert.equal(row.detect_seconds, (30 + 10) * 60, '30 minutes before the PC went off (the last round counts 15) plus 10 after it came back');
    assert.equal(row.recover_seconds, 30 * 60);
    assert.equal(row.fault, 1);
    assert.equal(row.day, '2026-12-01');
    assert.equal(rel.episodeRow(incident, { ...ep, past: true }, segments).recover_seconds, null);
    assert.equal(rel.episodeRow(incident, { ...ep, falseAlarm: true }, segments).detect_seconds, null);
    assert.equal(rel.episodeRow({ ...incident, detector: 'spike' }, ep, segments).fault, 0, 'usage patterns are warnings');
});

test('a whole pass: uptime, path uptime and the fault times of one day, test incidents left out', () => {
    const nowMs = T0 + 1.5 * DAY;
    const incidents = [
        { id: 1, fingerprint: 'services:slow:database', detector: 'services', kind: 'slow', severity: 'warn', evidence: JSON.stringify({ since: at(55).toISOString() }) },
        { id: 2, fingerprint: 'spike:cpu', detector: 'spike', kind: 'cpu', severity: 'warn', evidence: '{}' },
        { id: 3, fingerprint: 'test:sample:x', detector: 'test', kind: 'sample', severity: 'info', evidence: '{}' }
    ];
    const events = [
        { id: 1, incident_id: 1, at: at(60), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(90), type: 'resolved', detail: '{"auto":true}' },
        { id: 3, incident_id: 2, at: at(200), type: 'opened', detail: '{}' },
        { id: 4, incident_id: 3, at: at(300), type: 'opened', detail: '{}' }
    ];
    const paths = [{ at: at(10), state: 'ok' }, { at: at(20), state: 'down' }, { at: at(30), state: 'ok' }, { at: at(40), state: 'ok' }];
    const out = rel.compute({ nowMs, keep, healthRows: roundsRows(0, 600, [100, 105]), incidents, events, paths, saved: [], storedDays: new Set() });
    assert.deepEqual(out.episodes.map((e) => e.event_id), [1, 3], 'the test incident is left out');
    const day = out.days.find((d) => d.day === '2026-12-01');
    assert.equal(day.health_rounds, 120);
    assert.equal(day.watched_seconds, 600 * 60 + 10 * 60, 'the last round counts 15 minutes');
    assert.equal(day.down_seconds, 10 * 60);
    assert.equal(day.uptime_pct, 98.361, '600 of 610 minutes');
    assert.deepEqual([day.path_checks, day.path_down, day.path_uptime_pct], [4, 1, 75]);
    assert.deepEqual([day.faults_opened, day.warnings_opened], [1, 1]);
    assert.deepEqual([day.detect_n, day.detect_sum_seconds, day.recover_n, day.recover_max_seconds], [1, 300, 1, 1800]);
});

test('only finished days with all their health rounds kept are worked out, and pruned stored days stay as they are', () => {
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const fresh = rel.daysToWork(nowMs, keep, new Set());
    assert.equal(fresh[fresh.length - 1].day, '2026-12-19', 'today is not finished');
    assert.equal(fresh[0].day, '2026-11-21', 'the first day whose round before midnight is still kept');
    assert.equal(fresh.find((d) => d.day === '2026-12-13').pathWhole, true);
    assert.equal(fresh.find((d) => d.day === '2026-12-12').pathWhole, false, 'path checks older than 8 days are being pruned');
    const stored = rel.daysToWork(nowMs, keep, new Set(['2026-12-12', '2026-12-13']));
    assert.equal(stored.some((d) => d.day === '2026-12-12'), false, 'frozen');
    assert.equal(stored.some((d) => d.day === '2026-12-13'), true, 'still whole, so worked out again');
    const row = rel.dayRow('2026-12-11', { health: { rounds: [], segments: [] }, path: null, episodes: null });
    assert.deepEqual([row.uptime_pct, row.path_checks, row.faults_opened], [null, null, null], 'missing parts are NULL, never zero');
});

test('a day that was not watched at all has no uptime instead of 100 %', () => {
    const row = rel.dayRow('2026-12-01', { health: { rounds: [], segments: [] }, path: [], episodes: [] });
    assert.deepEqual([row.watched_seconds, row.uptime_pct, row.path_uptime_pct, row.faults_opened], [0, null, null, 0]);
});

test('a false alarm is counted on its own, never as a fault or a warning', () => {
    const episodes = [
        { fault: 1, false_alarm: 0, detect_seconds: 60, recover_seconds: 120 },
        { fault: 1, false_alarm: 1, detect_seconds: null, recover_seconds: null },
        { fault: 0, false_alarm: 0, detect_seconds: null, recover_seconds: null },
        { fault: 0, false_alarm: 1, detect_seconds: null, recover_seconds: null }
    ];
    const row = rel.dayRow('2026-12-01', { health: null, path: null, episodes });
    assert.deepEqual([row.faults_opened, row.warnings_opened, row.false_alarms], [1, 1, 2]);
    assert.deepEqual([row.detect_n, row.recover_n], [1, 1]);
    const one = rel.dayRow('2026-12-01', { health: null, path: null, episodes: episodes.slice(0, 2) });
    assert.deepEqual([one.faults_opened, one.false_alarms], [1, 1], 'one real fault and one false alarm');
    const gone = rel.dayRow('2026-12-01', { health: null, path: null, episodes: null });
    assert.equal(gone.false_alarms, null, 'no incidents kept for the day: NULL, never zero');
});

test('a frozen day is counted again when a verdict of one of its episodes changed', () => {
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const day = '2026-12-05';
    const open = 4 * 24 * 60 + 60;
    const incident = { id: 1, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', severity: 'critical', evidence: '{}' };
    const events = [
        { id: 1, incident_id: 1, at: at(open), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(open + 30), type: 'resolved', detail: '{"auto":true}' }
    ];
    const saved = [{ event_id: 1, incident_id: 1, day, rules_version: rel.RULES_VERSION, detector: 'services', kind: 'down', severity: 'critical',
        fault: 1, past: 0, false_alarm: 0, started_at: null, opened_at: at(open), resolved_at: at(open + 30), detect_seconds: null, recover_seconds: 1800 }];
    const pass = (verdict) => rel.compute({ nowMs, keep, healthRows: roundsRows(open - 60, open + 120), incidents: [{ ...incident, verdict }], events,
        paths: [], saved, storedDays: new Set([day]) });
    const same = pass(null);
    assert.equal(same.days.some((d) => d.day === day), false, 'the path checks of the day are pruned, so the day is frozen');
    assert.deepEqual(same.recount, [], 'no verdict changed');
    const marked = pass('false-alarm');
    assert.equal(marked.episodes.find((e) => e.event_id === 1).false_alarm, 1);
    assert.equal(marked.days.some((d) => d.day === day), false, 'the health and path parts of the frozen day stay as stored');
    assert.equal(marked.recount.length, 1);
    const row = marked.recount[0];
    assert.deepEqual([row.day, row.faults_opened, row.warnings_opened, row.false_alarms, row.recover_n], [day, 0, 0, 1, 0]);
    assert.equal(row.uptime_pct, undefined, 'only the incident counts are written again');
    const old = rel.compute({ nowMs, keep: { ...keep, incidentDays: 10 }, healthRows: roundsRows(open - 60, open + 120),
        incidents: [{ ...incident, verdict: 'false-alarm' }], events, paths: [], saved, storedDays: new Set([day]) });
    assert.deepEqual(old.recount, [], 'the incidents of the day are being pruned, so the day stays as stored');
});

const dayMin = (day) => (Date.parse(`${day}T00:00:00Z`) - T0) / MIN;

test('after retentionDays was raised, a stored day and a stored episode whose rounds are gone stay as stored', () => {
    // retentionDays was 3 until now and is 30 now, so only the rounds of the last 3 days are kept
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const open = dayMin('2026-12-15') + 60;
    const incident = { id: 1, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', severity: 'critical', evidence: '{}' };
    const events = [
        { id: 1, incident_id: 1, at: at(open), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(open + 30), type: 'resolved', detail: '{"auto":true}' }
    ];
    const saved = [{ event_id: 1, incident_id: 1, day: '2026-12-15', rules_version: rel.RULES_VERSION, detector: 'services', kind: 'down', severity: 'critical',
        fault: 1, past: 0, false_alarm: 0, started_at: null, opened_at: at(open), resolved_at: at(open + 30), detect_seconds: null, recover_seconds: 1800 }];
    const out = rel.compute({ nowMs, keep, healthRows: roundsRows(dayMin('2026-12-17') + 600, dayMin('2026-12-20') + 600), incidents: [incident], events,
        paths: [], saved, storedDays: new Set(['2026-12-15', '2026-12-18']), storedRounds: new Map([['2026-12-15', 288], ['2026-12-18', 288]]) });
    assert.equal(out.days.some((d) => d.day === '2026-12-15'), false, 'its 288 rounds are gone, so the stored numbers stay');
    assert.deepEqual(out.episodes.map((e) => e.event_id), [], 'the stored recover time (1800 s) is not measured again on no rounds');
    assert.equal(out.days.find((d) => d.day === '2026-12-18').health_rounds, 288, 'a stored day with all its rounds is still worked out again');
    assert.equal(out.days.find((d) => d.day === '2026-12-14').watched_seconds, 0, 'a day that was never stored is still worked out, as a day not watched');
});

test('a reopen keeps the detect time and the outage start stored for the episode before it', () => {
    const nowMs = T0 + 1.5 * DAY;
    const outage = { id: 1, fingerprint: 'services:down:database', detector: 'services', kind: 'down', severity: 'critical' };
    const first = [
        { id: 1, incident_id: 1, at: at(300), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(320), type: 'resolved', detail: '{"auto":true,"reason":"database-back"}' }
    ];
    const pass1 = rel.compute({ nowMs, keep, healthRows: roundsRows(0, 600), incidents: [{ ...outage, evidence: JSON.stringify({ since: at(280).toISOString() }) }],
        events: first, paths: [], saved: [], storedDays: new Set() });
    assert.equal(pass1.episodes[0].detect_seconds, 20 * 60);
    assert.equal(pass1.days.find((d) => d.day === '2026-12-01').down_seconds, 40 * 60, 'down from the since (280) to the database answering (320)');

    // the outage comes back: the evidence now names the start of the new episode
    const again = [...first,
        { id: 3, incident_id: 1, at: at(400), type: 'reopened', detail: '{}' },
        { id: 4, incident_id: 1, at: at(420), type: 'resolved', detail: '{"auto":true,"reason":"database-back"}' }];
    const pass2 = rel.compute({ nowMs, keep, healthRows: roundsRows(0, 600), incidents: [{ ...outage, evidence: JSON.stringify({ since: at(390).toISOString() }) }],
        events: again, paths: [], saved: pass1.episodes, storedDays: new Set(pass1.days.map((d) => d.day)) });
    const byEvent = new Map(pass2.episodes.map((e) => [e.event_id, e]));
    assert.equal(byEvent.get(1).detect_seconds, 20 * 60, 'the first episode keeps its 20 minutes');
    assert.equal(byEvent.get(1).started_at.getTime(), at(280).getTime());
    assert.equal(byEvent.get(3).detect_seconds, 10 * 60);
    assert.equal(pass2.days.find((d) => d.day === '2026-12-01').down_seconds, (40 + 30) * 60, 'both outages from their own since');
});

test('with a health check every hour a round counts for two hours, so a day of rounds is watched all day', () => {
    const hourly = [];
    for (let m = 0; m < 1440; m += 60) hourly.push({ at: at(m), check_key: 'kiosk', status: 'ok' }, { at: at(m), check_key: 'database', status: 'ok' });
    const out = rel.compute({ nowMs: T0 + 1.5 * DAY, keep: { ...keep, roundGapMs: rel.roundGap(3600) }, healthRows: hourly, incidents: [], events: [], paths: [],
        saved: [], storedDays: new Set() });
    const day = out.days.find((d) => d.day === '2026-12-01');
    assert.deepEqual([day.health_rounds, day.watched_seconds, day.uptime_pct], [24, 24 * 3600, 100], 'not 24 times 15 minutes');
    assert.equal(rel.roundGap(3600), 2 * 60 * MIN);
    assert.equal(rel.roundGap(300), 15 * MIN, 'the default 300 s keeps the 15 minutes it always had');
    assert.equal(rel.roundGap(undefined), 15 * MIN);
});

test('each day in the API says how much of it was watched, so a day with missing rounds shows as such', () => {
    const half = rel.dayOut({ day: '2026-12-01', watched_seconds: 43200, uptime_pct: '99.500', path_uptime_pct: null });
    assert.deepEqual([half.coverage_pct, half.uptime_pct, half.path_uptime_pct], [50, 99.5, null]);
    assert.equal(rel.dayOut({ day: '2026-12-02', watched_seconds: 86400, uptime_pct: '100.000', path_uptime_pct: '100.000' }).coverage_pct, 100);
    assert.equal(rel.dayOut({ day: '2026-12-03', watched_seconds: 0, uptime_pct: null, path_uptime_pct: null }).coverage_pct, 0, 'not watched at all');
    assert.equal(rel.dayOut({ day: '2026-12-04', watched_seconds: null, uptime_pct: null, path_uptime_pct: null }).coverage_pct, null, 'health part not known');
});

test('a database without migration 021 counts as not migrated yet, like a missing table', () => {
    assert.equal(rel.notMigrated({ code: 'ER_BAD_FIELD_ERROR' }), true);
    assert.equal(rel.notMigrated({ code: 'ER_NO_SUCH_TABLE' }), true);
    assert.equal(rel.notMigrated({ code: 'ER_ACCESS_DENIED_ERROR' }), false);
});
// <Jun Kai end>
