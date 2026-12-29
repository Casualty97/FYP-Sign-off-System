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

test('a round counts until the next one, at most two checks long, and a gap is not watched', () => {
    const segments = rel.timeline([{ t: 0, down: false }, { t: 5 * MIN, down: true }, { t: 100 * MIN, down: false }]);
    assert.deepEqual(segments, [
        { from: 0, to: 5 * MIN, down: false, open: null },
        { from: 5 * MIN, to: 15 * MIN, down: true, open: null },
        { from: 100 * MIN, to: 110 * MIN, down: false, open: null }
    ]);
    assert.deepEqual(rel.sumIn(segments, 0, 200 * MIN), { watched: 25 * MIN, down: 10 * MIN });
    assert.deepEqual(rel.sumIn(segments, 10 * MIN, 105 * MIN), { watched: 10 * MIN, down: 5 * MIN }, 'cut at both ends');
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

test('the times of an outage: only an incident that was written afterwards, or is told since when, has a beginning', () => {
    const ep = { openedAt: 10, resolvedAt: 30, startedAt: null, past: false, reason: 'database-back', stretches: null };
    for (const [more, times] of [[{}, [[10, 30]]], [{ startedAt: 4 }, [[4, 30]]], [{ startedAt: 12 }, [[10, 30]]], [{ past: true, reason: null, startedAt: 4 }, [[10, 30]]],
        [{ reason: 'gone' }, []], [{ stretches: [[11, 12]] }, [[11, 12]]], [{ stretches: [] }, []]]) assert.deepEqual(rel.awayTimes({ ...ep, ...more }), times, JSON.stringify(more));
});

test('a database that came and went is down only in the times it did not answer', () => {
    const row = { id: 5, fingerprint: 'services:down:database', detector: 'services', evidence: { since: at(20).toISOString() } }, away = [[+at(20), +at(21)], [+at(23), +at(25)]];
    for (const past of [true, false]) {
        const events = new Map([[5, [{ id: 1, at: at(past ? 20 : 22), type: 'opened', detail: { past } }, { id: 2, at: at(30), type: 'resolved', detail: { auto: true, reason: 'database-back', stretches: away } }]]]);
        assert.deepEqual(rel.outagesOf([row], events).map((o) => [(o.from - T0) / MIN, (o.to - T0) / MIN]), [[20, 21], [23, 25]]);
    }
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
    assert.equal(row.detect_seconds, (25 + 10) * 60, '25 minutes before the PC went off (the last round counts 10) plus 10 after it came back');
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
    assert.equal(day.watched_seconds, 600 * 60 + 5 * 60, 'the last round counts 10 minutes');
    assert.equal(day.down_seconds, 10 * 60);
    assert.equal(day.uptime_pct, 98.347, '595 of 605 minutes');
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

test('a frozen day is counted again when one of its episodes resolved after the day was stored', () => {
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const day = '2026-12-05';
    const open = 4 * 24 * 60 + 60;
    const incident = { id: 1, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', severity: 'critical', evidence: '{}', verdict: null };
    const opened = { id: 1, incident_id: 1, at: at(open), type: 'opened', detail: '{}' };
    const resolved = { id: 2, incident_id: 1, at: at(open + 30), type: 'resolved', detail: '{"auto":true}' };
    // stored while the episode was still open: no resolve time and no recover time
    const saved = [{ event_id: 1, incident_id: 1, day, rules_version: rel.RULES_VERSION, detector: 'services', kind: 'down', severity: 'critical',
        fault: 1, past: 0, false_alarm: 0, started_at: null, opened_at: at(open), resolved_at: null, detect_seconds: null, recover_seconds: null }];
    const pass = (events, stored = saved) => rel.compute({ nowMs, keep, healthRows: roundsRows(open - 60, open + 120), incidents: [incident], events,
        paths: [], saved: stored, storedDays: new Set([day]) });
    const still = pass([opened]);
    assert.equal(still.days.some((d) => d.day === day), false, 'the path checks of the day are pruned, so the day is frozen');
    assert.deepEqual(still.recount, [], 'still open: nothing counted changed');
    const late = pass([opened, resolved]);
    assert.equal(late.episodes.find((e) => e.event_id === 1).recover_seconds, 1800);
    assert.equal(late.days.some((d) => d.day === day), false, 'the health and path parts of the frozen day stay as stored');
    assert.equal(late.recount.length, 1, 'the late resolve is counted on its frozen day');
    const row = late.recount[0];
    assert.deepEqual([row.day, row.faults_opened, row.recover_n, row.recover_sum_seconds, row.recover_max_seconds], [day, 1, 1, 1800, 1800]);
    // the row as the database gives it back (numbers as strings) is the same episode, so it is not counted again
    const back = [{ ...saved[0], resolved_at: at(open + 30), recover_seconds: '1800', fault: '1', false_alarm: '0' }];
    assert.deepEqual(pass([opened, resolved], back).recount, [], 'stored the same: no recount');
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

const roundsAt = (mins) => mins.flatMap((m) => [{ at: at(m), check_key: 'kiosk', status: 'ok' }, { at: at(m), check_key: 'database', status: 'ok' }]);

test('with a health check every hour a round counts for two hours, so a day of rounds is watched all day', () => {
    const mins = [];
    for (let m = 0; m < 1440; m += 60) mins.push(m);
    const out = rel.compute({ nowMs: T0 + 1.5 * DAY, keep, healthRows: roundsAt(mins), incidents: [], events: [], paths: [], saved: [], storedDays: new Set() });
    const day = out.days.find((d) => d.day === '2026-12-01');
    assert.deepEqual([day.health_rounds, day.watched_seconds, day.uptime_pct], [24, 24 * 3600, 100], 'not 24 times 15 minutes');
    const missed = rel.timeline(mins.filter((m) => m !== 300).map((m) => ({ t: m * MIN })));
    assert.equal(rel.sumIn(missed, 0, DAY).watched, DAY, 'one missed hourly round is still watched time');
});

test('the spacing of the rounds around a round decides how long it counts, not the interval set today', () => {
    // a round every minute, then the PC is off for two hours
    const mins = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 130, 131, 132];
    const segments = rel.timeline(mins.map((m) => ({ t: m * MIN })));
    assert.deepEqual(rel.sumIn(segments, 9 * MIN, 130 * MIN), { watched: 2 * MIN, down: 0 }, 'the two hours are not bridged');
    assert.deepEqual(rel.roundCaps(mins.map((m) => m * MIN)).slice(0, 3), [2 * MIN, 2 * MIN, 2 * MIN], 'two checks');
    // a few checks started by hand within seconds do not shrink a round to seconds
    assert.deepEqual(rel.roundCaps([0, 2000, 4000, 6000]), [2 * MIN, 2 * MIN, 2 * MIN, 2 * MIN]);
    // five minute rounds of the past keep their 10 minutes after the interval is set to an hour
    const mixed = [0, 5, 10, 15, 20, 25, 30, 90, 150, 210, 270, 330, 390];
    const caps = rel.roundCaps(mixed.map((m) => m * MIN));
    assert.equal(caps[1], 10 * MIN);
    assert.equal(caps[mixed.length - 1], 120 * MIN, 'the hourly rounds count two hours');
    assert.equal(rel.roundCaps([0])[0], 10 * MIN, 'a lone round');
    assert.equal(rel.roundCaps([0, 5 * DAY, 10 * DAY])[1], rel.MAX_ROUND_GAP_MS, 'never more than two hours');
});

test('a stop is never counted as up for longer than two checks', () => {
    // the admin server stops for some minutes and comes back; nobody knows whether the kiosk was up in between
    const upIn = (every, stop) => {
        const before = Array.from({ length: 30 }, (_, i) => i * every), back = before[29] + stop;
        const segments = rel.timeline([...before, ...Array.from({ length: 30 }, (_, i) => back + i * every)].map((m) => ({ t: m * MIN })));
        return rel.sumIn(segments, before[29] * MIN, back * MIN).watched / MIN;
    };
    assert.deepEqual([upIn(1, 14), upIn(5, 14), upIn(5, 30), upIn(15, 40)], [2, 10, 10, 30]);
    assert.deepEqual([upIn(1, 2), upIn(5, 10)], [2, 10], 'one missed check is still bridged');
});

test('a false alarm verdict marks only the last episode of an incident', () => {
    const incident = { id: 1, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', severity: 'critical', verdict: 'false-alarm', evidence: '{}' };
    const events = [
        { id: 1, incident_id: 1, at: at(60), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(90), type: 'resolved', detail: '{"auto":true}' },
        { id: 3, incident_id: 1, at: at(200), type: 'reopened', detail: '{}' },
        { id: 4, incident_id: 1, at: at(230), type: 'resolved', detail: '{}' }
    ];
    const out = rel.compute({ nowMs: T0 + 1.5 * DAY, keep, healthRows: roundsRows(0, 600), incidents: [incident], events, paths: [], saved: [], storedDays: new Set() });
    const byEvent = new Map(out.episodes.map((e) => [e.event_id, e]));
    assert.deepEqual([byEvent.get(1).false_alarm, byEvent.get(3).false_alarm], [0, 1], 'the first episode was a real fault');
    const day = out.days.find((d) => d.day === '2026-12-01');
    assert.deepEqual([day.faults_opened, day.false_alarms, day.recover_n], [1, 1, 1]);
});

test('closed time comes from the snapshot saved with each round, and an unknown opening state is never closed', () => {
    // closed until minute 300, open after; one down round in each part
    const snaps = [];
    for (let m = 0; m < 600; m += 5) snaps.push({ at: new Date(T0 + m * MIN + 400), meant_open: m >= 300 ? 1 : 0 });
    const run = (snapRows, healthRows = roundsRows(0, 600, [100, 400])) => rel.compute({ nowMs: T0 + 1.5 * DAY, keep, healthRows,
        incidents: [], events: [], paths: [], snaps: snapRows, saved: [], storedDays: new Set() }).days.find((d) => d.day === '2026-12-01');
    const day = run(snaps);
    assert.deepEqual([day.watched_seconds, day.down_seconds, day.closed_watched_seconds, day.closed_down_seconds], [605 * 60, 600, 300 * 60, 300]);
    const shown = rel.dayOut({ ...day, rules_version: rel.RULES_VERSION });
    assert.equal(shown.open_uptime_pct, 98.361, '300 of 305 open minutes');
    assert.equal(shown.uptime_pct, 98.347, 'all of the day: 595 of 605 minutes');
    assert.equal(run(snaps.filter((_, i) => i !== 10)).closed_watched_seconds, null, 'one round without a snapshot');
    assert.equal(run(snaps.map((s, i) => (i === 10 ? { ...s, meant_open: null } : s))).closed_down_seconds, null, 'opening state not read then');
    assert.equal(run([]).closed_watched_seconds, null, 'snapshots pruned');
    assert.equal(rel.dayOut({ ...run([]), rules_version: rel.RULES_VERSION }).open_uptime_pct, null);
    const notWatched = run([], []);
    assert.deepEqual([notWatched.watched_seconds, notWatched.closed_watched_seconds], [0, 0], 'nothing watched, nothing unknown');
});

test('a database outage takes the opening state of the rounds around it only when they agree', () => {
    const rounds = [{ t: 0, open: false }, { t: 5 * MIN, open: false }, { t: 30 * MIN, open: false }, { t: 35 * MIN, open: true }];
    const quiet = rel.timeline(rounds, [{ from: 10 * MIN, to: 30 * MIN }]);
    assert.deepEqual(rel.closedIn(quiet, 0, 40 * MIN), { watched: 35 * MIN, down: 20 * MIN, unknown: 0 });
    const across = rel.timeline(rounds, [{ from: 10 * MIN, to: 35 * MIN }]);
    assert.equal(rel.closedIn(across, 0, 50 * MIN).unknown, 25 * MIN, 'closed before, open after: not known');
    const matched = rel.withOpen([{ t: 0 }, { t: 5 * MIN }], [{ at: new Date(5 * MIN + 1400), meant_open: 1 }]);
    assert.deepEqual(matched.map((r) => r.open), [null, true], 'matched within 1.5 s of its round');
});

test('rules version 4: stored rows of older rules are kept as facts, marked, and never half counted again', () => {
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const open = dayMin('2026-12-15') + 240;
    const incident = { id: 1, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', severity: 'critical', evidence: '{}' };
    const events = [
        { id: 1, incident_id: 1, at: at(open), type: 'opened', detail: '{}' },
        { id: 2, incident_id: 1, at: at(open + 30), type: 'resolved', detail: '{"auto":true}' }
    ];
    const saved = [{ event_id: 1, incident_id: 1, day: '2026-12-15', rules_version: 1, detector: 'services', kind: 'down', severity: 'critical',
        fault: 1, past: 0, false_alarm: 0, started_at: null, opened_at: at(open), resolved_at: at(open + 30), detect_seconds: null, recover_seconds: 1800 }];
    // only the rounds from 05:00 on are kept, so the episode at 04:00 can no longer be measured
    const out = rel.compute({ nowMs, keep, healthRows: roundsRows(dayMin('2026-12-15') + 300, dayMin('2026-12-20')), incidents: [incident], events,
        paths: [], saved, storedDays: new Set() });
    assert.deepEqual(out.episodes.map((e) => e.event_id), [], 'the version 1 episode is not measured again on missing rounds');
    assert.equal(out.days.find((d) => d.day === '2026-12-15').faults_opened, 1, 'but it is still counted on its day');
    assert.equal(out.days[0].rules_version, 4);

    // a frozen day stored by an older version is not recounted with the episode counts of this one
    const day = '2026-12-05';
    const at5 = dayMin(day) + 60;
    const ev5 = [{ id: 1, incident_id: 1, at: at(at5), type: 'opened', detail: '{}' }, { id: 2, incident_id: 1, at: at(at5 + 30), type: 'resolved', detail: '{}' }];
    const saved5 = [{ ...saved[0], day, opened_at: at(at5), resolved_at: at(at5 + 30), rules_version: rel.RULES_VERSION }];
    const pass = (versions) => rel.compute({ nowMs, keep, healthRows: roundsRows(at5 - 60, at5 + 120), incidents: [{ ...incident, verdict: 'false-alarm' }],
        events: ev5, paths: [], saved: saved5, storedDays: new Set([day]), storedVersions: versions });
    assert.equal(pass(new Map([[day, 4]])).recount.length, 1, 'a version 4 day is recounted');
    for (const old of [1, 2, 3]) assert.deepEqual(pass(new Map([[day, old]])).recount, [], `a version ${old} day stays as stored`);

    assert.deepEqual([1, 2, 3, 4].map((version) => rel.dayOut({ day, rules_version: version, watched_seconds: 100 }).older_rules), [true, true, true, false]);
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

test('a round whose result is not known stays a round, but never counts as up', () => {
    const rounds = rel.roundsOf([
        { at: at(0), check_key: 'kiosk', status: 'ok' }, { at: at(0), check_key: 'database', status: 'warn' },
        { at: at(5), check_key: 'kiosk', status: 'unknown' }, { at: at(5), check_key: 'database', status: 'ok' },
        { at: at(10), check_key: 'kiosk', status: 'ok' },
        { at: at(15), check_key: 'kiosk', status: 'warn' }, { at: at(15), check_key: 'database', status: 'ok' },
        { at: at(20), check_key: 'kiosk', status: 'unknown' }, { at: at(20), check_key: 'database', status: 'down' }
    ]);
    assert.deepEqual(rounds.map((r) => [(r.t - T0) / MIN, r.down, r.known !== false]),
        [[0, false, true], [5, false, false], [10, false, false], [15, false, true], [20, true, true]],
        'a warn is up, an unknown kiosk status or a missing database row is not known, and a down is always known');
});

test('the time of a not known round is neither watched nor closed, and the round before it is not stretched over it', () => {
    const segments = rel.timeline([{ t: 0, down: false, open: false }, { t: 5 * MIN, down: false, open: false, known: false },
        { t: 10 * MIN, down: false, open: false }]);
    assert.deepEqual(rel.sumIn(segments, 0, 60 * MIN), { watched: 15 * MIN, down: 0 }, 'minutes 0 to 5 and 10 to 20');
    assert.equal(rel.unknownIn(segments, 0, 60 * MIN), 5 * MIN);
    assert.deepEqual(rel.closedIn(segments, 0, 60 * MIN), { watched: 15 * MIN, down: 0, unknown: 0 });
});

test('after an update that changes the rules, all 7 days of the card are worked out by the new ones', () => {
    // the first run after the start, just after and just before midnight UTC
    for (const nowMs of [Date.parse('2026-12-28T00:02:00Z'), Date.parse('2026-12-28T23:58:00Z')]) {
        const day = (i) => new Date(nowMs - i * DAY).toISOString().slice(0, 10), days = Array.from({ length: 12 }, (_, i) => day(i + 1));
        const out = rel.compute({ nowMs, keep, healthRows: roundsRows(0, 600), incidents: [], events: [], paths: [], saved: [], storedDays: new Set(days), storedVersions: new Map(days.map((d) => [d, 3])) });
        assert.deepEqual([1, 2, 3, 4, 5, 6, 7].filter((i) => !out.days.some((d) => d.day === day(i) && d.rules_version === rel.RULES_VERSION)), []);
    }
});

test('a day stores its not known time and the path checks that needed a look or left a step out, and a mail problem is neither', () => {
    // round 100 has no database row and round 200 a kiosk row that is neither ok, warn nor down
    const healthRows = roundsRows(0, 600)
        .filter((r) => !(r.check_key === 'database' && +r.at === +at(100)))
        .map((r) => (r.check_key === 'kiosk' && +r.at === +at(200) ? { ...r, status: 'unknown' } : r));
    // the counts of 11 Dec 2026 on the real kiosk (11 timed checks, 1 needed a look, 1 down), one from before the test sign
    // off was a step, and of the others some with a mail login that is not set up, was not checked lately or does not work
    const steps = (mail = 'ok', questions = 'ok') => `start:ok,db:ok,questions:${questions},save:ok,mail:${mail}`;
    const paths = Array.from({ length: 11 }, (_, i) => ({ at: at(10 + i * 30), state: 'ok', steps: steps() }));
    paths[3] = { ...paths[3], state: 'warn', steps: steps('ok', 'warn') };
    paths[5] = { ...paths[5], state: 'down', steps: steps('ok', 'down') };
    paths[7] = { ...paths[7], steps: steps().replace('save:ok,', '') };
    for (const i of [0, 1, 2]) paths[i] = { ...paths[i], steps: steps('unknown') };
    for (const i of [8, 9]) paths[i] = { ...paths[i], state: 'warn', steps: steps('warn') };
    const day = rel.compute({ nowMs: T0 + 1.5 * DAY, keep, healthRows, incidents: [], events: [], paths, saved: [], storedDays: new Set() })
        .days.find((d) => d.day === '2026-12-01');
    assert.equal(day.health_rounds, 120, 'the not known rounds still count as rounds');
    assert.equal(day.unknown_seconds, 10 * 60, 'two rounds of 5 minutes');
    assert.equal(day.watched_seconds, 605 * 60 - 10 * 60, 'their time is not watched');
    assert.equal(day.uptime_pct, 100, 'and not counted as up either');
    assert.deepEqual([day.path_checks, day.path_down, day.path_warn, day.path_unknown, day.path_uptime_pct], [11, 1, 1, 1, 90.909]);
    assert.equal(rel.dayOut({ ...day, rules_version: rel.RULES_VERSION }).path_full_pass, 8);
    const before024 = rel.dayOut({ day: '2026-12-01', rules_version: rel.RULES_VERSION, path_checks: 11, path_down: 0, path_uptime_pct: '100.000' });
    assert.equal(before024.path_full_pass, null, 'a day stored before migration 024 cannot say how many passed in full');
});
// <Jun Kai end>
