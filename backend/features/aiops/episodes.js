// Owner: Role 3, Jun Kai.
// Incident episodes, worked out the same way for every part of the admin screen. There are two kinds, kept apart:
// - An actual episode is one stretch when an incident was really open, rebuilt from its opened, reopened and resolved
//   events (actualEpisodes). A reopen keeps the same incident row with its first opening time and only its last
//   closing time, so the row alone shows a reopened incident open through the hours it was resolved.
// - A grouped episode is a deliberate grouping of incidents of one kind that follow each other closely, made only for
//   the statistics of the incident file (maintenance/evidence.js). It says nothing about how long anything was down.
// Used by aiops/reliability.js, aiops/faultMail.js, maintenance/playback.js, maintenance/impact.js and
// maintenance/evidence.js. No requires, so any of them can load it. Unit-tested in tests/unit/aiopsEpisodes.test.js.
// <Jun Kai start>
const OPENS = ['opened', 'reopened'];

// a Date, a date string or a time in ms -> ms, or null when it is not a real time
function timeOf(value) {
    if (value === null || value === undefined || value === '') return null;
    const t = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(t) ? t : null;
}

// an event's time: at as the incident store gives it, or t in ms as the playback reads it
const eventTime = (event) => timeOf(event.at !== undefined ? event.at : event.t);
const hasId = (event) => event.id !== null && event.id !== undefined && event.id !== '' && Number.isFinite(Number(event.id));

// events: the incident's events (other types are left out). closedAt: the incident row's closing time, or null.
// The rule:
// 1. The events are taken in the order they were written (by event id; by time when an event has no id). Each opened
//    or reopened event starts a stretch and the next resolved event ends it. aiops/incidents.js only resolves an open
//    incident and only reopens a resolved one, and it writes a past outage or restart as a reopened and a resolved
//    event together, so this pairs each opening with its own closing. A resolved event with nothing open is left out,
//    and an opening while a stretch is open joins that stretch (its own resolved event was never written).
// 2. A stretch with no resolved event ends at closedAt when the row is closed at or after its start; otherwise it is
//    still open (end null).
// 3. Stretches that overlap in time are one episode. A past outage is written when the database answers again, so its
//    start can fall before the end of the stretch written before it.
// Returns the episodes oldest first: { start, end, startEvent, endEvent }, times in ms, with the raw events that start
// and end each one (endEvent null when no resolved event ends it).
function actualEpisodes(events, closedAt = null) {
    const list = (events || []).filter((e) => e && (OPENS.includes(e.type) || e.type === 'resolved') && eventTime(e) !== null);
    const byId = list.every(hasId);
    const written = list.map((event, i) => ({ event, i }))
        .sort((a, b) => (byId ? Number(a.event.id) - Number(b.event.id) : eventTime(a.event) - eventTime(b.event)) || a.i - b.i)
        .map((x) => x.event);
    const stretches = [];
    let open = null;
    for (const event of written) {
        if (OPENS.includes(event.type)) {
            if (!open) open = { start: eventTime(event), end: null, startEvent: event, endEvent: null };
        } else if (open) {
            open.end = Math.max(open.start, eventTime(event));
            open.endEvent = event;
            stretches.push(open);
            open = null;
        }
    }
    if (open) {
        const closed = timeOf(closedAt);
        if (closed !== null && closed >= open.start) open.end = closed;
        stretches.push(open);
    }
    stretches.sort((a, b) => a.start - b.start);
    const out = [];
    for (const s of stretches) {
        const last = out[out.length - 1];
        if (last && (last.end === null || s.start < last.end)) {
            if (last.end !== null && (s.end === null || s.end > last.end)) {
                last.end = s.end;
                last.endEvent = s.endEvent;
            }
        } else out.push({ ...s });
    }
    return out;
}

// The time the incident's latest episode started, exactly as its event gave it (the fault email keeps this value as
// the episode's name, so it must come back in the same form every time), or null when no event opened it
function latestStart(events) {
    const list = actualEpisodes(events);
    if (!list.length) return null;
    const event = list[list.length - 1].startEvent;
    return event.at !== undefined ? event.at : event.t;
}

// items, in the order given: { start, end } with times in ms (end null while still open). An item joins the group
// before it when it starts at most gapMs after that group's end (the latest end in it, or its latest start when that
// is later), so a second alarm that opens while the first is still open joins it. Returns the groups: { start, end,
// items }, start being the first item's start and end the latest end (Infinity while one is still open).
function groupEpisodes(items, gapMs) {
    const out = [];
    for (const item of items || []) {
        const end = item.end === null || item.end === undefined ? Infinity : Math.max(item.start, item.end);
        const last = out[out.length - 1];
        if (last && item.start - last.end <= gapMs) {
            last.items.push(item);
            last.end = Math.max(last.end, end);
        } else out.push({ start: item.start, end, items: [item] });
    }
    return out;
}

module.exports = { actualEpisodes, latestStart, groupEpisodes, timeOf };
// <Jun Kai end>
