// Owner: Role 3, Jun Kai.
// Unit tests for the impact receipt of an incident (backend/features/maintenance/impact.js): the stretch it covers,
// the submissions counted during it, the open and closed time from the snapshots, the first saved sign off and the
// first passed path check after it, and the parts that were not recorded. Every test passes its own "now".
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const impact = require('../../backend/features/maintenance/impact');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// 11:30 pm on 14 Dec in Singapore (UTC+8), so an incident of an hour from here crosses midnight there
const T0 = Date.parse('2026-12-14T15:30:00.000Z');

const row = (t, outcome, extra = {}) => ({ t, outcome, feedback_id: outcome === 'saved' ? 1 : null, email_state: null,
    line_ms: 10, gate_ms: 20, save_ms: 30, reply_ms: 40, ...extra });
const snap = (t, open, online = 2) => ({ t, open, tablets: { online, known: 2, stands: [] } });
// a passed walk whose save step ran its test sign off at testedAt
const passed = (t, testedAt) => ({ t, state: 'ok', steps: [{ key: 'save', state: 'ok', testedAt: new Date(testedAt).toISOString() }] });

test('the stretch runs from opened to resolved, and an open incident runs to now', () => {
    const now = T0 + 3 * HOUR;
    const closed = impact.windowOf({ opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() }, now);
    assert.equal(closed.from, T0);
    assert.equal(closed.to, T0 + HOUR);
    assert.equal(closed.open, false);
    assert.equal(closed.cut, false);
    assert.equal(closed.afterTo, T0 + 2 * HOUR);
    const open = impact.windowOf({ opened_at: new Date(T0).toISOString(), resolved_at: null }, now);
    assert.equal(open.to, now);
    assert.equal(open.open, true);
    assert.equal(open.afterTo, null);
    assert.equal(impact.windowOf({ opened_at: null }, now), null);
});

test('the hour after a recent end stops at now', () => {
    const now = T0 + HOUR + 10 * MIN;
    const w = impact.windowOf({ opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() }, now);
    assert.equal(w.afterTo, now);
});

test('an incident longer than a day is counted over its first day only', () => {
    const now = T0 + 3 * DAY;
    const w = impact.windowOf({ opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 2 * DAY).toISOString() }, now);
    assert.equal(w.to, T0 + DAY);
    assert.equal(w.realTo, T0 + 2 * DAY);
    assert.equal(w.cut, true);
    assert.equal(w.afterTo, T0 + 2 * DAY + HOUR);
});

test('submissions are counted by what happened to them', () => {
    const c = impact.countJourneys([
        row(T0, 'saved', { email_state: 'sent' }),
        row(T0, 'saved', { email_state: 'failed', save_ms: 5000 }),
        row(T0, 'client_gone', { feedback_id: 9 }),
        row(T0, 'client_gone'),
        row(T0, 'error'),
        row(T0, 'daily_limit')
    ]);
    assert.deepEqual(c, { received: 6, saved: 3, late: 0, answeredError: 0, limit: 1, failed: 2, unknown: 0, emailsSent: 1, emailsFailed: 1, emailsLater: 0, emailsUnread: 1, emailsUnknown: 1, answeredLater: 0, answeredUnread: 0, slowestMs: 5070, slowestAtLeast: false });
    assert.deepEqual(impact.countJourneys([]), { received: 0, saved: 0, late: 0, answeredError: 0, limit: 0, failed: 0, unknown: 0, emailsSent: 0, emailsFailed: 0, emailsLater: 0, emailsUnknown: 0, answeredLater: 0, answeredUnread: 0, slowestMs: null, slowestAtLeast: false });
    // an email that went out later. null: none did, missing: not known
    const at = new Date(T0 + HOUR), saved = (outcome, more) => row(T0, outcome, { feedback_id: 9, ...more });
    assert.deepEqual(((c) => [c.emailsFailed, c.emailsLater, c.emailsGone, c.emailsUnread])(impact.countJourneys([saved('saved', { email_state: 'failed', no_record: true }), saved('saved', { email_state: 'failed' })])), [2, 0, 1, 1], 'a record that is gone is not one that could not be read');
    const later = impact.countJourneys([saved('error', { emailed_at: at }), saved('error', { emailed_at: null }), saved('error'), saved('saved', { email_state: 'failed', emailed_at: at }), saved('saved', { email_state: 'failed', emailed_at: null }), saved('client_gone', { emailed_at: at }), saved('client_gone', { emailed_at: null })]);
    assert.deepEqual([later.answeredError, later.answeredLater, later.answeredUnread, later.emailsFailed, later.emailsLater, later.emailsSent, later.emailsUnknown, later.emailsUnread], [3, 1, 1, 2, 1, 1, 1, undefined]);
});

test('a saved sign off with a stage time missing only gives "at least" its total', () => {
    // the visitor left before the reply: the save went through, the reply time is not known
    const gone = row(T0, 'client_gone', { feedback_id: 9, save_ms: 3000, reply_ms: null });
    const partial = impact.countJourneys([row(T0, 'saved'), gone]);
    assert.equal(partial.slowestMs, 3030);
    assert.equal(partial.slowestAtLeast, true);
    // a slower complete row wins, and its total is exact
    const complete = impact.countJourneys([row(T0, 'saved', { save_ms: 4000 }), gone]);
    assert.equal(complete.slowestMs, 4070);
    assert.equal(complete.slowestAtLeast, false);
    // a tie goes to the complete row
    const tie = impact.countJourneys([gone, row(T0, 'saved', { save_ms: 2960 })]);
    assert.equal(tie.slowestMs, 3030);
    assert.equal(tie.slowestAtLeast, false);
});

test('open and closed time come from the snapshot in force, across midnight in Singapore', () => {
    const o = impact.openingOf([snap(T0 - 20 * MIN, true, 2), snap(T0 + 30 * MIN, false, 1), snap(T0 + 90 * MIN, true, 2)], T0, T0 + HOUR, 2 * HOUR);
    assert.equal(o.openMs, 30 * MIN);
    assert.equal(o.closedMs, 30 * MIN);
    assert.equal(o.unknownMs, 0);
    assert.equal(o.tabletsMin, 1);
    assert.equal(o.tabletsMax, 2);
    assert.equal(o.tabletsKnown, 2);
});

test('time before the first snapshot, or with no opening state, is unknown', () => {
    const o = impact.openingOf([snap(T0 + 15 * MIN, null), snap(T0 + 45 * MIN, true)], T0, T0 + HOUR, 2 * HOUR);
    assert.equal(o.unknownMs, 45 * MIN);
    assert.equal(o.openMs, 15 * MIN);
});

test('the receipt counts only the stretch and finds the first saved sign off and passed check after it', () => {
    const now = T0 + 3 * HOUR;
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const w = impact.windowOf(inc, now);
    const data = {
        journeys: [
            row(T0 - 5 * MIN, 'saved'),
            row(T0 + 10 * MIN, 'error'),
            row(T0 + 20 * MIN, 'saved', { email_state: 'sent' }),
            row(T0 + HOUR + 2 * MIN, 'error'),
            row(T0 + HOUR + 6 * MIN, 'saved', { email_state: 'sent' }),
            row(T0 + HOUR + 9 * MIN, 'saved')
        ],
        walks: [{ t: T0 + 30 * MIN, state: 'ok' }, { t: T0 + HOUR + 3 * MIN, state: 'down' }, passed(T0 + HOUR + 8 * MIN, T0 + HOUR + 8 * MIN)],
        snaps: [snap(T0 - 10 * MIN, true)]
    };
    // one snapshot taken every hour, so the one before the stretch holds for all of it
    const r = impact.receipt(inc, data, w, now, T0 - DAY, { snapEveryMs: HOUR });
    assert.equal(r.visitors, 'ok');
    assert.equal(r.during.received, 2);
    assert.equal(r.during.saved, 1);
    assert.equal(r.during.failed, 1);
    assert.equal(r.during.emailsSent, 1);
    assert.equal(r.opening.openMs, HOUR);
    assert.equal(r.after.failedBefore, 1);
    assert.equal(r.after.firstSignOff.afterMs, 6 * MIN);
    assert.equal(r.after.firstSignOff.email, 'sent');
    assert.equal(r.after.firstPassedCheck.afterMs, 8 * MIN);
    assert.equal(r.after.walksKnown, true);
});

test('after an incident a check with only a mail problem has passed, as in the line of the Timeline', () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() }, now = T0 + 3 * HOUR;
    const walk = (minutes, state, mail, save = 'ok') => ({ ...passed(T0 + HOUR + minutes * MIN, T0 + HOUR + minutes * MIN), state,
        steps: [['start', 'ok'], ['db', 'ok'], ['questions', 'ok'], ['save', save], ['mail', mail]].map(([key, is]) => ({ key, state: is, testedAt: key === 'save' ? new Date(T0 + HOUR + minutes * MIN).toISOString() : undefined })) });
    const after = (one, walks) => impact.receipt(one, { journeys: [], walks, snaps: [] }, impact.windowOf(one, now), now, T0 - DAY).after.firstPassedCheck;
    assert.equal(after(inc, [walk(3, 'warn', 'ok', 'warn'), walk(8, 'warn', 'warn')]).afterMs, 8 * MIN);
    assert.equal(after(inc, [walk(3, 'warn', 'ok', 'warn')]), null, 'a photo folder that needs a look is no pass');
    assert.equal(after(inc, [{ ...walk(3, 'down', 'warn', 'down') }]), null);
    assert.equal(after({ ...inc, detector: 'services', kind: 'down', subject: 'database' }, [walk(8, 'warn', 'warn')]).afterMs, 8 * MIN);
    // after a problem with email itself, a check that still found it does not say that it is over
    const mail = { ...inc, detector: 'services', kind: 'down', subject: 'email' };
    assert.equal(after(mail, [walk(8, 'warn', 'warn')]), null);
    assert.equal(after(mail, [walk(8, 'warn', 'warn'), walk(13, 'ok', 'ok')]).afterMs, 13 * MIN);
});

test('an open incident has no after part', () => {
    const now = T0 + HOUR;
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: null };
    const r = impact.receipt(inc, { journeys: [], walks: [], snaps: [] }, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(r.open, true);
    assert.equal(r.after, null);
    assert.equal(r.during.received, 0);
    assert.equal(r.opening, null);
});

test('a part that could not be read, or is older than its rows are kept, is not recorded', () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const unread = impact.receipt(inc, { journeys: null, walks: [], snaps: null }, impact.windowOf(inc, T0 + 2 * HOUR), T0 + 2 * HOUR, T0 - DAY);
    assert.equal(unread.visitors, 'unread');
    assert.equal(unread.during, null);
    assert.equal(unread.after.failedBefore, null);
    assert.equal(unread.after.firstSignOff, null);
    // 10 days later: the submissions are still kept, the snapshots and the path check walks are not
    const later = T0 + 10 * DAY;
    const old = impact.receipt(inc, { journeys: [row(T0 + 5 * MIN, 'saved')], walks: [{ t: T0 + HOUR + MIN, state: 'ok' }], snaps: [snap(T0, true)] }, impact.windowOf(inc, later), later, T0 - DAY);
    assert.equal(old.during.saved, 1);
    assert.equal(old.opening, null);
    assert.equal(old.after.walksKnown, false);
    assert.equal(old.after.firstPassedCheck, null);
    // 40 days later nothing about the visitors is kept either
    const gone = T0 + 40 * DAY;
    const lost = impact.receipt(inc, { journeys: [row(T0 + 5 * MIN, 'saved')], walks: [], snaps: [] }, impact.windowOf(inc, gone), gone, T0 + 20 * DAY);
    assert.equal(lost.visitors, 'old');
    assert.equal(lost.during, null);
});

test('a stretch from before the oldest sign off record is not counted as "nobody signed off"', () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const now = T0 + 2 * DAY;
    const before = impact.receipt(inc, { journeys: [], walks: [], snaps: [] }, impact.windowOf(inc, now), now, T0 + DAY);
    assert.equal(before.visitors, 'before');
    assert.equal(before.during, null);
    // no row at all: nothing tells a quiet kiosk from one that did not record yet
    assert.equal(impact.receipt(inc, { journeys: [], walks: [], snaps: [] }, impact.windowOf(inc, now), now, null).visitors, 'before');
    assert.equal(impact.visitorsState([], T0 - MIN, T0, now), 'ok');
    assert.equal(impact.visitorsState([], T0, T0, now), 'ok');
});

// an incidents row as playback.load gives it
const outage = (from, to, subject = 'database') => ({ id: 90, detector: 'services', kind: 'down', subject, severity: 'critical', openedAt: from, closedAt: to });

test('a database outage is "not recorded", never "nobody signed off", and the first sign off after it is still the proof', () => {
    // written when the database answered again: opened at the start of the outage, already resolved
    const inc = { detector: 'services', kind: 'down', subject: 'database', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 20 * MIN).toISOString() };
    const now = T0 + 3 * HOUR;
    const data = { journeys: [row(T0 + 25 * MIN, 'saved')], walks: [], snaps: [], health: [], incidents: [outage(T0, T0 + 20 * MIN)] };
    const r = impact.receipt(inc, data, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(r.visitors, 'unrecorded');
    assert.equal(r.unrecordedWhy, 'database');
    assert.equal(r.during, null);
    assert.equal(r.after.signOffsKnown, true);
    assert.equal(r.after.firstSignOff.afterMs, 5 * MIN);
    // the incident row alone is enough, even when the read did not return it
    assert.equal(impact.receipt(inc, { ...data, incidents: [] }, impact.windowOf(inc, now), now, T0 - DAY).visitors, 'unrecorded');
});

test('rows that were written after a database outage are counted, and there may have been more', () => {
    const inc = { detector: 'services', kind: 'down', subject: 'database', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 20 * MIN).toISOString() };
    const now = T0 + 3 * HOUR, win = impact.windowOf(inc, now);
    const data = { journeys: [row(T0 + 2 * MIN, 'error'), row(T0 + 3 * MIN, 'error', { feedback_id: 9 })], walks: [], snaps: [], health: [], incidents: [] };
    const r = impact.receipt(inc, data, win, now, T0 - DAY);
    assert.deepEqual([r.visitors, r.unrecordedWhy, r.databaseDown, r.notRecorded], ['ok', null, true, 0]);
    assert.deepEqual([r.during.received, r.during.saved, r.during.failed], [2, 1, 1]);
    const quiet = impact.receipt({ ...inc, subject: 'kiosk' }, data, win, now, T0 - DAY);
    assert.deepEqual([quiet.visitors, quiet.databaseDown], ['ok', false]);
});

test('the incident file asks the recorder of this server for the sign offs that are not in the table', async () => {
    const { rowFor } = require('../../backend/features/trace/traceStore');
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    rowFor(new Date(T0 + MIN)); // its end is still looked for
    const load = async () => ({ journeys: [], walks: [], snaps: [], health: [], incidents: [] });
    const r = await impact.forIncident(inc, { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, snapEvery: () => 300000, now: T0 + 3 * HOUR });
    assert.deepEqual([r.visitors, r.during.received, r.notRecorded], ['ok', 0, 1]);
});

test('sign offs that this server could not record are counted, in the stretch they came in', () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const now = T0 + 3 * HOUR, win = impact.windowOf(inc, now);
    const read = (times, more = {}, journeys = []) => impact.receipt({ ...inc, ...more }, { journeys, walks: [], snaps: [], health: [], incidents: [] }, win, now, T0 - DAY,
        { missing: (from, to) => times.filter((t) => t >= from && t <= to).length });
    const during = read([T0 + MIN, T0 + 2 * MIN, T0 - MIN]);
    assert.deepEqual([during.visitors, during.notRecorded, during.after.signOffsKnown], ['ok', 2, true]);
    const outage = read([T0 + MIN], { detector: 'services', kind: 'down', subject: 'database' });
    assert.deepEqual([outage.visitors, outage.notRecorded, outage.databaseDown], ['ok', 1, true]);
    const after = read([win.to + MIN]);
    assert.deepEqual([after.notRecorded, after.after.signOffsKnown, after.after.failedBefore], [0, false, null], 'none is said to be saved after the end');
    assert.equal(read([win.to]).after.signOffsKnown, true);
    // a proof stays when a later one is not in the records, but one that came before it may be the first
    const proof = [row(win.to + 5 * MIN, 'saved')];
    assert.deepEqual([4, 6].map((min) => read([win.to + min * MIN], {}, proof).after.signOffsKnown), [false, true]);
});

test('another incident that overlaps a database outage, or database down rounds inside it, is not counted either', () => {
    const inc = { detector: 'services', kind: 'down', subject: 'kiosk', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const now = T0 + 3 * HOUR;
    const w = impact.windowOf(inc, now);
    const quiet = { journeys: [], walks: [], snaps: [], health: [], incidents: [] };
    assert.equal(impact.receipt(inc, quiet, w, now, T0 - DAY).visitors, 'ok');
    const overlap = impact.receipt(inc, { ...quiet, incidents: [outage(T0 + 40 * MIN, T0 + 50 * MIN)] }, w, now, T0 - DAY);
    assert.equal(overlap.visitors, 'unrecorded');
    assert.equal(overlap.during, null);
    const rounds = impact.receipt(inc, { ...quiet, health: [{ key: 'database', t: T0 + 10 * MIN, status: 'down', summary: 'Not reachable' }] }, w, now, T0 - DAY);
    assert.equal(rounds.visitors, 'unrecorded');
    assert.equal(rounds.unrecordedWhy, 'database');
    // other checks down, a database round outside the stretch, or an outage of another service change nothing
    const other = impact.receipt(inc, { ...quiet,
        health: [{ key: 'kiosk', t: T0 + 10 * MIN, status: 'down' }, { key: 'database', t: T0 - 10 * MIN, status: 'down' }, { key: 'database', t: T0 + 10 * MIN, status: 'ok' }],
        incidents: [outage(T0 - 2 * HOUR, T0 - HOUR), outage(T0, T0 + HOUR, 'kiosk')] }, w, now, T0 - DAY);
    assert.equal(other.visitors, 'ok');
    assert.equal(other.unrecordedWhy, null);
    assert.equal(other.during.received, 0);
    // a reopened outage counts only in the stretches it was open: resolved before this incident, reopened after it
    const gap = { ...outage(T0 - 2 * HOUR, null), spans: [[T0 - 2 * HOUR, T0 - HOUR], [T0 + 170 * MIN, null]] };
    const between = impact.receipt(inc, { ...quiet, incidents: [gap] }, w, now, T0 - DAY);
    assert.equal(between.visitors, 'ok');
    assert.equal(between.unrecordedWhy, null);
    const inside = { ...gap, spans: [[T0 - 2 * HOUR, T0 - HOUR], [T0 + 30 * MIN, T0 + 40 * MIN]] };
    assert.equal(impact.receipt(inc, { ...quiet, incidents: [inside] }, w, now, T0 - DAY).unrecordedWhy, 'database');
});

test('a database outage in the hour after the end leaves the first sign off after it not known', () => {
    const inc = { detector: 'path', kind: 'step', subject: 'save', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const now = T0 + 3 * HOUR;
    const data = { journeys: [row(T0 + HOUR + 30 * MIN, 'saved')], walks: [], snaps: [], health: [], incidents: [outage(T0 + HOUR + 5 * MIN, T0 + HOUR + 15 * MIN)] };
    const r = impact.receipt(inc, data, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(r.visitors, 'ok');
    assert.equal(r.after.signOffsKnown, false);
    assert.equal(r.after.firstSignOff, null);
    assert.equal(r.after.failedBefore, null);
});

test('with sign off timing switched off, a stretch with no rows is "not recorded"', () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const now = T0 + 3 * HOUR;
    const w = impact.windowOf(inc, now);
    const off = impact.receipt(inc, { journeys: [], walks: [], snaps: [] }, w, now, T0 - DAY, { tracing: false });
    assert.equal(off.visitors, 'unrecorded');
    assert.equal(off.unrecordedWhy, 'off');
    assert.equal(off.during, null);
    assert.equal(off.after.signOffsKnown, false);
    // rows in the stretch were recorded while it was still on
    const rows = impact.receipt(inc, { journeys: [row(T0 + 5 * MIN, 'saved')], walks: [], snaps: [] }, w, now, T0 - DAY, { tracing: false });
    assert.equal(rows.visitors, 'ok');
    assert.equal(rows.during.saved, 1);
});

test('for a kiosk server incident only the kiosk server or a wall screen is proof, and tablet sign offs show the tablets kept working', () => {
    const kiosk = { detector: 'services', kind: 'down', subject: 'kiosk', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const end = T0 + HOUR;
    const now = T0 + 3 * HOUR;
    const at = (t) => new Date(t).toISOString();
    const data = {
        journeys: [
            row(T0 + 10 * MIN, 'saved', { server: 'main' }),
            row(T0 + 20 * MIN, 'saved', { server: 'main' }),
            row(T0 + 30 * MIN, 'error', { server: 'main' }),
            row(end + MIN, 'error', { server: 'main' }),
            row(end + MIN, 'error', { server: 'kiosk' }),
            // tablets save through the main server: no word about the kiosk server
            row(end + 2 * MIN, 'saved', { server: 'main', committed_at: at(end + 2 * MIN) }),
            // its leaf reached the 3D wall 30 s after the save: the walls load their leaves from the kiosk server
            row(end + 4 * MIN, 'saved', { server: 'main', committed_at: at(end + 4 * MIN), wall2d_ms: null, wall3d_ms: 30000 }),
            row(end + 9 * MIN, 'saved', { server: 'kiosk', committed_at: at(end + 9 * MIN) })
        ],
        walls: [], walks: [], snaps: [], health: [], incidents: []
    };
    const r = impact.receipt(kiosk, data, impact.windowOf(kiosk, now), now, T0 - DAY);
    assert.equal(r.server, 'kiosk');
    assert.equal(r.during.received, 3);
    assert.equal(r.tabletsSaved, 2);
    assert.equal(r.after.firstSignOff.via, 'wall');
    assert.equal(r.after.firstSignOff.afterMs, 4 * MIN + 30000);
    // only the kiosk server's own failed sign off counts before the proof
    assert.equal(r.after.failedBefore, 1);
    // without a wall screen, the sign off through the kiosk server is the proof
    const noWall = { ...data, journeys: data.journeys.filter((j) => !j.wall3d_ms) };
    const k = impact.receipt(kiosk, noWall, impact.windowOf(kiosk, now), now, T0 - DAY);
    assert.equal(k.after.firstSignOff.via, 'kiosk');
    assert.equal(k.after.firstSignOff.afterMs, 9 * MIN);
    // tablet sign offs only: no proof for the kiosk server
    const tablets = { ...data, journeys: data.journeys.filter((j) => j.server === 'main' && !j.wall3d_ms) };
    assert.equal(impact.receipt(kiosk, tablets, impact.windowOf(kiosk, now), now, T0 - DAY).after.firstSignOff, null);
    // any other incident keeps the first saved sign off from either server
    const other = impact.receipt({ ...kiosk, detector: 'path', kind: 'step', subject: 'save' }, data, impact.windowOf(kiosk, now), now, T0 - DAY);
    assert.equal(other.server, null);
    assert.equal(other.tabletsSaved, null);
    assert.equal(other.after.firstSignOff.via, null);
    assert.equal(other.after.firstSignOff.afterMs, 2 * MIN);
    assert.equal(other.after.failedBefore, 2);
});

test('forIncident reads the incident and the hour after once, and a long incident reads its last hour apart', async () => {
    const calls = [];
    const load = async (from, to) => { calls.push([from, to]); return { journeys: [], walks: [], snaps: [] }; };
    const oldest = async () => T0 - DAY;
    const now = T0 + 5 * DAY;
    const r = await impact.forIncident({ opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() }, { load, oldest, now });
    assert.equal(r.visitors, 'ok');
    assert.deepEqual(calls, [[T0 - 16 * MIN, T0 + 2 * HOUR]], 'from 16 minutes earlier, for a save that hung');
    calls.length = 0;
    await impact.forIncident({ opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 2 * DAY).toISOString() }, { load, oldest, now });
    assert.deepEqual(calls, [[T0 - 16 * MIN, T0 + DAY], [T0 + 2 * DAY - 16 * MIN, T0 + 2 * DAY + HOUR]]);
});

test('a main server that started again in an outage of the database took the waiting tries with it, and the receipt says when', async () => {
    const times = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() }, now = T0 + 3 * HOUR;
    const DOWN = { ...times, detector: 'services', kind: 'down', subject: 'database' }, SAVE = { ...times, detector: 'path', kind: 'down', subject: 'save' }, KIOSK = { ...times, detector: 'services', kind: 'down', subject: 'kiosk' };
    const asked = [], started = async (from, to) => { asked.push([from, to]); return T0 + 20 * MIN; };
    const get = async (incident, { journeys = [], again = started, health = [] } = {}) => (await impact.forIncident(incident, { load: async () => ({ journeys, walks: [], snaps: [], health }), oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, missing: () => 0, now, started: again })).startedAgain;
    const at = new Date(T0 + 20 * MIN).toISOString();
    assert.equal(await get(DOWN), at);
    assert.deepEqual(asked, [[T0, T0 + HOUR]]);
    assert.equal(await get(DOWN, { journeys: [row(T0 + 30 * MIN, 'error')] }), at, 'the tries before the start are missing all the same');
    assert.equal(await get(SAVE), at);
    assert.equal(await get(KIOSK, { health: [{ key: 'database', status: 'down', t: T0 + 5 * MIN }] }), at, 'the database was down in another incident');
    // the table took every row of these, so a start of the server lost nothing
    assert.equal(await get(SAVE, { journeys: [row(T0 + 30 * MIN, 'error')] }), null);
    assert.equal(await get(KIOSK), null);
    // no start in it, and starts that could not be read
    assert.equal(await get(DOWN, { again: async () => null }), null);
    assert.equal(await get(DOWN, { again: async () => { throw new Error('held'); } }), null);
});

test('when the main server started again comes from its own readings and from this process', async (t) => {
    const readings = require('../../backend/features/aiops/serverReadings'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'started-again-')), was = readings._state.dir;
    readings._state.dir = dir;
    t.after(() => { readings._state.dir = was; fs.rmSync(dir, { recursive: true, force: true }); });
    const line = (at, started) => JSON.stringify({ at: new Date(at).toISOString(), started: new Date(started).toISOString() }) + '\n';
    const file = (server, ...lines) => fs.writeFileSync(path.join(dir, `${server}-2026-12-14.jsonl`), lines.join(''));
    assert.equal(await impact.mainStartedIn(T0, T0 + HOUR), null, 'nothing was written down');
    // it ran before the outage. The kiosk server saves no sign offs of the tablets
    file('admin', line(T0 + MIN, T0 - DAY));
    file('kiosk', line(T0 + 21 * MIN, T0 + 20 * MIN));
    assert.equal(await impact.mainStartedIn(T0, T0 + HOUR), null);
    // the first reading of the new one can come after the end
    file('admin', line(T0 + MIN, T0 - DAY), line(T0 + 10 * MIN, T0 + 9 * MIN), line(T0 + HOUR + MIN, T0 + 59 * MIN));
    assert.equal(await impact.mainStartedIn(T0, T0 + HOUR), T0 + 59 * MIN);
    assert.equal(await impact.mainStartedIn(T0, T0 + 30 * MIN), T0 + 9 * MIN);
    // this process started in it, and has written no reading yet
    const now = Date.now(), here = now - process.uptime() * 1000;
    assert.ok(Math.abs((await impact.mainStartedIn(here - HOUR, now)) - here) < 1000);
});

test('a reopened incident is counted from its reopening, not across the healthy time before it', async () => {
    const inc = { id: 7, opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 4 * HOUR).toISOString() };
    const events = async (id) => {
        assert.equal(id, 7);
        return [
            { type: 'opened', at: new Date(T0).toISOString() },
            { type: 'resolved', at: new Date(T0 + HOUR).toISOString() },
            { type: 'reopened', at: new Date(T0 + 3 * HOUR).toISOString() },
            { type: 'seen', at: new Date(T0 + 3 * HOUR + 10 * MIN).toISOString() }
        ];
    };
    const calls = [];
    const load = async (from, to) => {
        calls.push([from, to]);
        // one sign off in the first episode, one in the healthy gap, one after the reopening
        return { journeys: [row(T0 + 30 * MIN, 'error'), row(T0 + 2 * HOUR, 'saved'), row(T0 + 3 * HOUR + 30 * MIN, 'saved')], walks: [], snaps: [] };
    };
    const now = T0 + 6 * HOUR;
    const r = await impact.forIncident(inc, { load, oldest: async () => T0 - DAY, events, now });
    assert.deepEqual(calls, [[T0 + 3 * HOUR - 16 * MIN, T0 + 5 * HOUR]]);
    assert.equal(r.from, new Date(T0 + 3 * HOUR).toISOString());
    assert.equal(r.reopenedAt, new Date(T0 + 3 * HOUR).toISOString());
    assert.equal(r.during.received, 1);
    assert.equal(r.during.saved, 1);
    // never reopened: no reopenedAt, the start stays opened_at
    const once = await impact.forIncident(inc, { load: async () => ({ journeys: [], walks: [], snaps: [] }), oldest: async () => T0 - DAY, events: async () => [{ type: 'opened', at: inc.opened_at }], now });
    assert.equal(once.from, new Date(T0).toISOString());
    assert.equal(once.reopenedAt, null);
    // a reopening outside the incident's own times is not trusted
    const w = impact.windowOf(inc, now, T0 + 5 * HOUR);
    assert.equal(w.from, T0);
    assert.equal(w.reopened, false);
});

test('the incident events that cannot be read give no receipt instead of counting both episodes', async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
        const inc = { id: 7, opened_at: new Date(T0).toISOString(), resolved_at: null };
        const r = await impact.forIncident(inc, { load: async () => ({ journeys: [], walks: [], snaps: [] }), oldest: async () => T0, events: async () => { throw new Error('db down'); }, now: T0 + HOUR });
        assert.equal(r, null);
    } finally {
        console.error = quiet;
    }
});

test('a failed read gives no receipt instead of breaking the incident file', async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
        const r = await impact.forIncident({ opened_at: new Date(T0).toISOString(), resolved_at: null }, { load: async () => { throw new Error('db down'); }, oldest: async () => T0, now: T0 + HOUR });
        assert.equal(r, null);
    } finally {
        console.error = quiet;
    }
});

test('a save that ended after the recorder stopped waiting counts as saved late, and is not the proof after the end', () => {
    const c = impact.countJourneys([row(T0, 'saved'), row(T0, 'saved_late', { feedback_id: 7, save_ms: 70000, reply_ms: null }), row(T0, 'client_gone')]);
    assert.equal(c.saved, 2);
    assert.equal(c.late, 1);
    assert.equal(c.failed, 1, 'only the save that never went through failed');
    const now = T0 + 3 * HOUR;
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const data = { journeys: [row(T0 + HOUR + 2 * MIN, 'saved_late', { feedback_id: 7 }), row(T0 + HOUR + 9 * MIN, 'saved')], walks: [], snaps: [] };
    const r = impact.receipt(inc, data, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(r.after.firstSignOff.afterMs, 9 * MIN, 'a save that hung for over a minute does not show the kiosk works again');
    assert.equal(r.after.failedBefore, 0);
});

test('a snapshot holds for two snapshot periods only, then the time is not recorded', () => {
    // snapshots every 5 minutes: the one 30 minutes before the stretch is too old to say anything about it
    const stale = impact.openingOf([snap(T0 - 30 * MIN, true, 1)], T0, T0 + HOUR, 10 * MIN);
    assert.equal(stale.openMs, 0);
    assert.equal(stale.unknownMs, HOUR);
    assert.equal(stale.tabletsMin, null, 'a snapshot that is too old gives no tablet count');
    assert.equal(stale.tabletsUnknownMs, HOUR);
    // the snapshots stopped at 20 minutes in: open until 30 minutes in, then not recorded
    const stopped = impact.openingOf([snap(T0 - 5 * MIN, true), snap(T0 + 5 * MIN, true), snap(T0 + 15 * MIN, true), snap(T0 + 20 * MIN, true)], T0, T0 + HOUR, 10 * MIN);
    assert.equal(stopped.openMs, 30 * MIN);
    assert.equal(stopped.unknownMs, 30 * MIN);
    assert.equal(stopped.tabletsUnknownMs, 30 * MIN);
    // the receipt uses two of its snapshot periods
    const now = T0 + 3 * HOUR;
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const data = { journeys: [], walks: [], snaps: [snap(T0 - 30 * MIN, true)] };
    assert.equal(impact.receipt(inc, data, impact.windowOf(inc, now), now, T0 - DAY).opening.unknownMs, HOUR);
    assert.equal(impact.receipt(inc, data, impact.windowOf(inc, now), now, T0 - DAY, { snapEveryMs: HOUR }).opening.openMs, HOUR);
});

test('the time with no tablet count is told apart', () => {
    const o = impact.openingOf([snap(T0 - MIN, true), { t: T0 + 20 * MIN, open: true, tablets: null }, snap(T0 + 45 * MIN, true, 1)], T0, T0 + HOUR, 2 * HOUR);
    assert.equal(o.openMs, HOUR);
    assert.equal(o.tabletsUnknownMs, 25 * MIN);
    assert.equal(o.tabletsMin, 1);
    assert.equal(o.tabletsMax, 2);
});

test('the incident file reads the snapshot period from the health round setting', async () => {
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const load = async () => ({ journeys: [], walks: [], snaps: [snap(T0 - 30 * MIN, true)] });
    const opts = { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, now: T0 + 3 * HOUR };
    assert.equal((await impact.forIncident(inc, { ...opts, snapEvery: () => HOUR })).opening.openMs, HOUR);
    assert.equal((await impact.forIncident(inc, { ...opts, snapEvery: () => 5 * MIN })).opening.unknownMs, HOUR);
});

// a read of the stretch that keeps the 5 oldest sign offs only, the way playback.load keeps the 2000 oldest
const keepsFive = (all, calls = []) => async (from, to) => {
    calls.push([from, to]);
    const found = all.filter((r) => r.t >= from && r.t <= to).sort((a, b) => a.t - b.t), journeys = found.slice(0, 5);
    const health = [{ t: T0 + 3 * HOUR - MIN, key: 'mysql', status: 'ok' }].filter((h) => h.t >= from && h.t <= to);
    return { journeys, journeysCut: journeys.length === 5 ? journeys[4].t : null, walks: [], health, snaps: [], incidents: [] };
};
let timed;
const busy = (all, calls) => impact.forIncident({ detector: 'hardware', kind: 'cpu', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 3 * HOUR).toISOString() },
    { load: keepsFive(all, calls), oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, snapEvery: () => 10 * MIN, now: T0 + 5 * HOUR, timing: async (...told) => { timed = told; return null; } });
const many = (count, from, every, extra) => Array.from({ length: count }, (_, i) => row(from + i * every, 'saved', { id: from + i, feedback_id: i + 1, committed_at: new Date(from + i * every).toISOString(), ...extra }));

test('a busy incident fills the read before its end: the hour after is read apart, so its sign offs count', async () => {
    const calls = [], out = await busy([...many(9, T0, 10 * MIN), ...many(2, T0 + 3 * HOUR - 5 * MIN, MIN), ...many(1, T0 + 3 * HOUR + 4 * MIN, MIN)], calls);
    assert.equal(calls.length, 2);
    assert.equal(out.after.signOffsKnown, true);
    assert.equal(out.after.firstSignOff.afterMs, 4 * MIN);
    // the count during the incident stays "at least" what the first read kept
    assert.equal(out.journeysCut, true);
    assert.equal(out.during.saved, 5);
    // and the step times get the same rows once: no gap in the middle, no health round twice
    const [, , data, win] = timed;
    assert.equal(data.journeys.filter((r) => r.t <= win.to).length, 5);
    assert.equal(data.health.length, 1);
});
test('a sign off that both reads hold counts once, and a quiet incident is read once', async () => {
    const end = T0 + 3 * HOUR, calls = [];
    const failed = [1, 2, 3].map((i) => row(end + i * MIN, 'error', { id: 100 + i }));
    const out = await busy([...many(3, end - 60 * MIN, 10 * MIN), ...failed, ...many(1, end + 9 * MIN, MIN)], calls);
    assert.equal(calls.length, 2);
    assert.equal(out.after.failedBefore, 3);
    assert.equal(out.after.firstSignOff.afterMs, 9 * MIN);
    assert.equal(out.during.saved, 3);
    const quiet = [];
    assert.equal((await busy(many(4, T0, MIN), quiet)).after.signOffsKnown, true);
    assert.equal(quiet.length, 1);
});
test('a sign off that came in before the end and was saved after it is the proof, also after a full read', async () => {
    const end = T0 + 3 * HOUR;
    const hung = row(end - 2 * MIN, 'saved', { id: 7, committed_at: new Date(end + MIN).toISOString() });
    const out = await busy([...many(9, T0, 10 * MIN), hung]);
    assert.equal(out.after.firstSignOff.afterMs, MIN);
});
test('an hour after that is itself too busy to be read whole never says that nobody was saved', async () => {
    const end = T0 + 3 * HOUR;
    const errors = Array.from({ length: 8 }, (_, i) => row(end + (i + 1) * MIN, 'error', { id: 200 + i }));
    const out = await busy([...many(9, T0, 10 * MIN), ...errors, ...many(1, end + 20 * MIN, MIN)]);
    assert.equal(out.after.signOffsKnown, false);
    assert.equal(out.after.firstSignOff, null);
    assert.equal(out.after.failedBefore, null);
});

test('a busy hour after the end still names its first saved sign off', async () => {
    const out = await busy([...many(9, T0, 10 * MIN), ...many(9, T0 + 3 * HOUR + 2 * MIN, MIN)]);
    assert.equal(out.after.signOffsKnown, true);
    assert.equal(out.after.firstSignOff.afterMs, 2 * MIN);
});
test('an incident of two days takes the checks of the hour after from the second read', async () => {
    const end = T0 + 2 * DAY, checks = [passed(end + 5 * MIN, end + 5 * MIN)];
    const load = async (from, to) => ({ journeys: [], journeysCut: null, health: [], snaps: [], incidents: [], walks: checks.filter((w) => w.t >= from && w.t <= to) });
    const out = await impact.forIncident({ detector: 'hardware', kind: 'cpu', opened_at: new Date(T0).toISOString(), resolved_at: new Date(end).toISOString() },
        { load, oldest: async () => T0 - DAY, events: async () => [], tracing: () => true, snapEvery: () => 10 * MIN, now: end + 2 * HOUR, timing: null });
    assert.equal(out.after.firstPassedCheck.afterMs, 5 * MIN);
});

test('a passed check counts as proof only when its save test ran after the end', () => {
    const now = T0 + 3 * HOUR;
    const inc = { opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + HOUR).toISOString() };
    const end = T0 + HOUR;
    // the timer check 4 minutes after the end reused the save test from 10 minutes into the incident
    const walks = [passed(end + 4 * MIN, T0 + 10 * MIN), { t: end + 6 * MIN, state: 'ok', steps: [{ key: 'save', state: 'ok' }] }, passed(end + 30 * MIN, end + 30 * MIN)];
    const r = impact.receipt(inc, { journeys: [], walks, snaps: [] }, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(r.after.firstPassedCheck.afterMs, 30 * MIN);
    assert.deepEqual(r.after.firstPassedOldSave, { at: new Date(end + 4 * MIN).toISOString(), afterMs: 4 * MIN, testedAt: new Date(T0 + 10 * MIN).toISOString() });
    // only old ones: no proof, and the first old one is told
    const old = impact.receipt(inc, { journeys: [], walks: walks.slice(1, 2), snaps: [] }, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(old.after.firstPassedCheck, null);
    assert.deepEqual(old.after.firstPassedOldSave, { at: new Date(end + 6 * MIN).toISOString(), afterMs: 6 * MIN, testedAt: null });
    // a fresh pass first: nothing old to tell
    const fresh = impact.receipt(inc, { journeys: [], walks: walks.slice(2), snaps: [] }, impact.windowOf(inc, now), now, T0 - DAY);
    assert.equal(fresh.after.firstPassedOldSave, null);
});
// <Jun Kai end>
