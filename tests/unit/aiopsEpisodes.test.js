// Owner: Role 3, Jun Kai.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { actualEpisodes, latestStart, groupEpisodes, timeOf } = require('../../backend/features/aiops/episodes');
const reliability = require('../../backend/features/aiops/reliability');
const playback = require('../../backend/features/maintenance/playback');
const faultMail = require('../../backend/features/aiops/faultMail');

const MIN = 60 * 1000;
const T = Date.parse('2026-12-01T02:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ev = (id, type, ms, detail) => ({ id, type, at: iso(ms), ...(detail ? { detail } : {}) });
const spans = (list) => list.map((ep) => [ep.start, ep.end]);

test('each opening is paired with its own resolve, oldest episode first', () => {
    const events = [ev(1, 'opened', T), ev(2, 'resolved', T + 10 * MIN), ev(3, 'reopened', T + 60 * MIN), ev(4, 'resolved', T + 75 * MIN)];
    const out = actualEpisodes(events);
    assert.deepEqual(spans(out), [[T, T + 10 * MIN], [T + 60 * MIN, T + 75 * MIN]]);
    assert.deepEqual(out.map((ep) => [ep.startEvent.id, ep.endEvent.id]), [[1, 2], [3, 4]]);
    assert.deepEqual(actualEpisodes([]), []);
    assert.deepEqual(actualEpisodes(null), []);
});

test('an opening while a stretch is open joins it, and a resolve with nothing open is left out', () => {
    const joined = actualEpisodes([ev(1, 'opened', T), ev(2, 'reopened', T + 5 * MIN), ev(3, 'resolved', T + 9 * MIN)]);
    assert.deepEqual(spans(joined), [[T, T + 9 * MIN]]);
    assert.equal(joined[0].startEvent.id, 1, 'the first opening names the episode');
    const stray = actualEpisodes([ev(1, 'resolved', T - 5 * MIN), ev(2, 'opened', T), ev(3, 'resolved', T + 4 * MIN), ev(4, 'resolved', T + 8 * MIN)]);
    assert.deepEqual(spans(stray), [[T, T + 4 * MIN]], 'neither stray resolve starts or stretches an episode');
});

test('a last opening with no resolve ends at the row closing time, or stays open', () => {
    const events = [ev(1, 'opened', T), ev(2, 'resolved', T + 5 * MIN), ev(3, 'reopened', T + 30 * MIN)];
    assert.deepEqual(spans(actualEpisodes(events, T + 50 * MIN)), [[T, T + 5 * MIN], [T + 30 * MIN, T + 50 * MIN]]);
    assert.deepEqual(spans(actualEpisodes(events, iso(T + 50 * MIN))), [[T, T + 5 * MIN], [T + 30 * MIN, T + 50 * MIN]], 'a date string works too');
    assert.equal(actualEpisodes(events, T + 10 * MIN)[1].end, null, 'a closing time before its start does not close it');
    assert.equal(actualEpisodes(events)[1].end, null);
    assert.equal(actualEpisodes(events, T + 50 * MIN)[1].endEvent, null, 'no resolve event ended it');
});

test('a past outage written later that overlaps the stretch before it is one episode', () => {
    // the database came back at T+40 and the past outage from T+20 to T+70 was written after the stretch T to T+40
    const events = [ev(1, 'opened', T), ev(2, 'resolved', T + 40 * MIN), ev(3, 'reopened', T + 20 * MIN, { past: true }), ev(4, 'resolved', T + 70 * MIN)];
    const out = actualEpisodes(events);
    assert.deepEqual(spans(out), [[T, T + 70 * MIN]]);
    assert.deepEqual([out[0].startEvent.id, out[0].endEvent.id], [1, 4]);
    const inside = actualEpisodes([ev(1, 'opened', T), ev(2, 'resolved', T + 40 * MIN), ev(3, 'reopened', T + 10 * MIN), ev(4, 'resolved', T + 20 * MIN)]);
    assert.deepEqual(spans(inside), [[T, T + 40 * MIN]], 'a stretch inside another does not shorten it');
    assert.equal(inside[0].endEvent.id, 2);
    const touching = actualEpisodes([ev(1, 'opened', T), ev(2, 'resolved', T + 10 * MIN), ev(3, 'reopened', T + 10 * MIN), ev(4, 'resolved', T + 20 * MIN)]);
    assert.equal(touching.length, 2, 'stretches that only touch stay two episodes');
});

test('events are taken in the order they were written, by id, and by time only when an id is missing', () => {
    // id order: a stretch T to T+30, then a past reopen T+10 to T+20 written later, inside it
    const events = [ev(1, 'opened', T), ev(2, 'resolved', T + 30 * MIN), ev(3, 'reopened', T + 10 * MIN), ev(4, 'resolved', T + 20 * MIN)];
    const shuffled = [events[3], events[1], events[2], events[0]];
    assert.deepEqual(spans(actualEpisodes(shuffled)), [[T, T + 30 * MIN]], 'the input order does not matter when every event has an id');
    // the same events with no ids can only be read in time order: opened, reopened (joins), resolved at T+20
    const noIds = events.map(({ id, ...rest }) => rest);
    assert.deepEqual(spans(actualEpisodes(noIds)), [[T, T + 20 * MIN]]);
    const oneMissing = events.map((e, i) => (i === 2 ? { ...e, id: null } : e));
    assert.deepEqual(spans(actualEpisodes(oneMissing)), [[T, T + 20 * MIN]], 'one missing id puts every event in time order');
});

test('events at the same moment keep the order they were written in', () => {
    const same = [ev(1, 'opened', T), ev(2, 'resolved', T)];
    assert.deepEqual(spans(actualEpisodes(same)), [[T, T]]);
    assert.deepEqual(spans(actualEpisodes([same[1], same[0]])), [[T, T]], 'by id, the resolve is still after the opening');
    const noIds = [{ type: 'opened', at: iso(T) }, { type: 'resolved', at: iso(T) }];
    assert.deepEqual(spans(actualEpisodes(noIds)), [[T, T]], 'with no ids, the input order breaks the tie');
    const backwards = actualEpisodes([ev(1, 'opened', T + 5 * MIN), ev(2, 'resolved', T)]);
    assert.deepEqual(spans(backwards), [[T + 5 * MIN, T + 5 * MIN]], 'a resolve stored before its opening never gives a negative length');
});

test('an event without a real time, and other event types, are left out', () => {
    const out = actualEpisodes([
        { id: 1, type: 'opened', at: 'not a date' }, ev(2, 'opened', T), { id: 3, type: 'note', at: iso(T + MIN) },
        { id: 4, type: 'resolved', at: null }, ev(5, 'resolved', T + 6 * MIN)
    ]);
    assert.deepEqual(spans(out), [[T, T + 6 * MIN]]);
    assert.equal(out[0].startEvent.id, 2);
    assert.deepEqual(spans(actualEpisodes([{ id: 1, type: 'opened', t: T }, { id: 2, type: 'resolved', t: T + MIN }])), [[T, T + MIN]], 'the playback form (t in ms) works too');
});

test('timeOf reads ms, dates and date strings, and gives null for anything else', () => {
    assert.equal(timeOf(T), T);
    assert.equal(timeOf(new Date(T)), T);
    assert.equal(timeOf(iso(T)), T);
    for (const bad of [null, undefined, '', 'soon', NaN, Infinity, new Date('x')]) assert.equal(timeOf(bad), null, String(bad));
});

test('latestStart gives the latest episode start exactly as its event stored it', () => {
    const events = [ev(1, 'opened', T), ev(2, 'resolved', T + 5 * MIN), ev(3, 'reopened', T + 30 * MIN)];
    assert.equal(latestStart(events), iso(T + 30 * MIN));
    const read = JSON.parse(JSON.stringify(events));
    assert.equal(latestStart(read), latestStart(events), 'the same value after a trip through JSON, so a saved name still matches');
    const asDate = events.map((e) => ({ ...e, at: new Date(e.at) }));
    assert.ok(latestStart(asDate) === asDate[2].at, 'a Date comes back as the same Date');
    assert.equal(latestStart([{ id: 1, type: 'opened', t: T }]), T);
    assert.equal(latestStart([]), null);
    assert.equal(latestStart([ev(1, 'resolved', T)]), null);
    // the past reopen merged into the first stretch is not a new episode, so the latest start stays the first opening
    assert.equal(latestStart([ev(1, 'opened', T), ev(2, 'resolved', T + 40 * MIN), ev(3, 'reopened', T + 20 * MIN), ev(4, 'resolved', T + 70 * MIN)]), iso(T));
});

test('grouped episodes join items within the gap, and an open item keeps the group open', () => {
    const gap = 30 * MIN;
    const items = [
        { start: T, end: T + 10 * MIN }, { start: T + 40 * MIN, end: T + 45 * MIN }, { start: T + 100 * MIN, end: T + 90 * MIN },
        { start: T + 200 * MIN, end: null }, { start: T + 900 * MIN, end: T + 905 * MIN }
    ];
    const out = groupEpisodes(items, gap);
    assert.deepEqual(out.map((g) => [g.start, g.end, g.items.length]), [
        [T, T + 45 * MIN, 2], [T + 100 * MIN, T + 100 * MIN, 1], [T + 200 * MIN, Infinity, 2]
    ], 'exactly 30 minutes joins, more does not; an end before the start counts as the start');
    assert.deepEqual(groupEpisodes([{ start: T, end: T + 10 * MIN }, { start: T + 40 * MIN + 1, end: T + 50 * MIN }], gap).length, 2);
    assert.deepEqual(groupEpisodes([], gap), []);
    assert.deepEqual(groupEpisodes(undefined, gap), []);
});

test('reliability, the timeline playback and the fault email read the same episodes from the same events', () => {
    const events = [
        ev(11, 'opened', T), ev(12, 'resolved', T + 40 * MIN), ev(13, 'reopened', T + 20 * MIN, { past: true }), ev(14, 'resolved', T + 70 * MIN),
        ev(15, 'resolved', T + 80 * MIN), ev(16, 'reopened', T + 120 * MIN), ev(17, 'reopened', T + 125 * MIN)
    ];
    const closedAt = T + 150 * MIN;
    const actual = actualEpisodes(events, closedAt);
    assert.deepEqual(spans(actual), [[T, T + 70 * MIN], [T + 120 * MIN, closedAt]]);
    const rel = reliability.episodesOf({ id: 1, verdict: null, evidence: {} }, events);
    assert.deepEqual(rel.map((ep) => [ep.eventId, ep.openedAt, ep.resolvedAt]), [[11, T, T + 70 * MIN], [16, T + 120 * MIN, null]],
        'reliability names each episode by its first event and leaves an unresolved one open');
    const playbackEvents = events.map((e) => ({ id: e.id, t: Date.parse(e.at), type: e.type }));
    assert.deepEqual(playback.spansOf(playbackEvents, closedAt), spans(actual));
    assert.equal(playback.spansOf([], closedAt), null, 'no events: the playback falls back to the row');
    assert.equal(faultMail.episodeStart({ opened_at: 'row' }, events), iso(T + 120 * MIN));
    assert.equal(faultMail.episodeStart({ opened_at: 'row' }, []), 'row', 'no opening event: the row opening time');
});
// <Jun Kai end>
