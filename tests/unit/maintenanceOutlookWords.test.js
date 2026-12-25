// Owner: Role 3, Jun Kai.
// Unit tests for the words of the outlook rows in the Predicted box (frontend/admin/js/maintenanceTimeline.js):
// the sign offs of this hour are worded as sign offs that were recorded, never as visitors a stop would turn away,
// the answer time range is only called more than the usual range when its replay beat the hour before, and the disk
// and sign off time ranges are called a rough spread, never "most likely".
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceTimeline.js'), 'utf8');
// the page loads incidents.js before this file, and the timeline reads its INCIDENTS_LIST_LIMIT
const box = { mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500 };
const words = vm.runInNewContext(`${src}\n;({ mtlVisitors, mtlService, mtlPred, mtlSignoff });`, box, { filename: 'maintenanceTimeline.js' });
const text = (row) => `${row.name} ${row.value} ${row.more}`;

test('sign offs at this hour: counts recorded sign offs and never says what a stop would cost', () => {
    const busy = words.mtlVisitors({ state: 'ready', hour: 10, usual: 4, low: 2, high: 6, busiestHour: 14, busiestUsual: 7, watchedDays: 7, spanDays: 8 });
    assert.equal(busy.name, 'Sign offs at this hour');
    assert.equal(busy.value, 'about 4');
    assert.match(busy.more, /About 4 sign offs were recorded from 10 to 11 am on past days the kiosk was open then \(2 to 6\)\. Counted on 7 of the past 8 days\./);
    assert.match(busy.more, /Busiest: 2 to 3 pm\./);
    assert.match(busy.more, /A closed hour, an hour with no saved opening state \(kept 8 days\), no health checks or the kiosk down is left out/);
    const one = words.mtlVisitors({ state: 'ready', hour: 10, usual: 1, low: 1, high: 1, watchedDays: 5 });
    assert.match(one.more, /About 1 sign off was recorded from 10 to 11 am on past days the kiosk was open then\. Counted on 5 of the past 8 days\./);
    const quiet = words.mtlVisitors({ state: 'ready', hour: 3, usual: 0, low: 0, high: 0, watchedDays: 6 });
    assert.equal(quiet.value, 'none usually');
    assert.match(quiet.more, /Usually no sign off was recorded from 3 to 4 am on past days the kiosk was open then\./);
    const bare = words.mtlVisitors({ state: 'ready', hour: 10, usual: 4, low: 4, high: 4 });
    assert.ok(!/Counted on/.test(bare.more), 'no day count given, none said');
    const learning = words.mtlVisitors({ state: 'learning', needDays: 5, need: 30, days: 2, n: 7, spanDays: 8 });
    assert.equal(learning.value, 'not ready yet');
    assert.match(learning.more, /Known after 30 sign offs on at least 5 of the past 8 days\. 2 days and 7 sign offs so far\./);
    const unwatched = words.mtlVisitors({ state: 'unwatched', hour: 12, needDays: 5, watchedDays: 4, spanDays: 8 });
    assert.equal(unwatched.value, 'too few days');
    assert.match(unwatched.more, /Only past hours when the kiosk was meant to be open and the health checks watched it with the kiosk up count\. 12 to 1 pm had that on only 4 of the past 8 days, and 5 are needed\./);
    assert.ok(!/about|none usually|\d+ sign offs? (was|were) recorded/i.test(unwatched.more), 'no count when too few days were open and watched');
    const closed = words.mtlVisitors({ state: 'closed', hour: 22, byAdmin: false });
    assert.equal(closed.value, 'closed now');
    assert.match(closed.more, /The kiosk is closed now \(the Operating Hours keep it closed\), so no sign offs are expected at this hour\./);
    const shut = words.mtlVisitors({ state: 'closed', hour: 10, byAdmin: true });
    assert.match(shut.more, /\(an admin closed it\)/);
    assert.ok(!/about|none usually|\d+ sign offs? (was|were) recorded/i.test(closed.more + shut.more), 'no count while closed');
    for (const row of [busy, one, quiet, bare, learning, unwatched, closed, shut]) {
        assert.ok(!/visitor|turn|stop|quiet time/i.test(text(row)), text(row));
    }
});

const check = (over) => ({ hours: 168, low: 10, usual: 14, high: 18, held: 140, tried: 160, compared: 159, usualMiss: 2, lastMiss: 3, beats: true, ...over });

test('answer times: each check says how often its own range held', () => {
    const row = words.mtlService({ state: 'ready', days: 7, needHours: 48, checks: { database: check(), kiosk: check({ low: 5, high: 30, held: 150, tried: 160 }) } });
    assert.match(row.more, /Database: the range held for 140 of 160 hours, and /);
    assert.match(row.more, /Kiosk server: the range held for 150 of 160 hours, and /);
    assert.ok(!/held for 290/.test(row.more), 'the two checks are not added up');
    const fresh = words.mtlService({ state: 'ready', days: 7, checks: { database: check({ held: 0, tried: 0, compared: 0, beats: false, usualMiss: null, lastMiss: null }), kiosk: check() } });
    assert.match(fresh.more, /Database: no hour could be replayed yet\./);
});

test('answer times: a range is only a forecast when its middle guessed closer than the hour before', () => {
    const beat = words.mtlService({ state: 'ready', days: 7, checks: { database: check(), kiosk: check() } });
    assert.equal(beat.value, 'usually under 18 ms');
    assert.match(beat.more, /Database: the range held for 140 of 160 hours, and its middle guessed each hour clearly closer than the hour before it \(off by 2 ms against 3 ms\)\./);
    assert.ok(!/not a forecast/.test(beat.more));
    const lost = words.mtlService({ state: 'ready', days: 7, checks: { database: check({ beats: false, usualMiss: 4, lastMiss: 3 }), kiosk: check() } });
    assert.equal(lost.value, 'usual range under 18 ms');
    assert.match(lost.more, /This is the usual range, not a forecast\./);
    assert.match(lost.more, /Database: the range held for 140 of 160 hours, but its middle did not guess each hour clearly closer than the hour before it \(off by 4 ms against 3 ms\)\./);
    const few = words.mtlService({ state: 'ready', days: 7, needCompared: 48, checks: { database: check({ compared: 12, beats: false }), kiosk: check() } });
    assert.equal(few.value, 'usual range under 18 ms', 'too few compared hours is not a forecast');
    assert.match(few.more, /Database: the range held for 140 of 160 hours, but only 12 hours of the 48 needed could be compared with the hour before yet\./);
    const none = words.mtlService({ state: 'ready', days: 7, checks: { database: check({ compared: 0, beats: false, usualMiss: null, lastMiss: null }), kiosk: check() } });
    assert.equal(none.value, 'usual range under 18 ms');
    assert.match(none.more, /Database: the range held for 140 of 160 hours, but no hour could be compared with the hour before yet\./);
});

test('disk and sign off time ranges are a rough spread, never "most likely"', () => {
    const now = Date.UTC(2026, 11, 16, 4);
    const dates = { fullAt: '2026-12-26T04:00:00Z', earliestAt: '2026-12-24T04:00:00Z', latestAt: '2026-12-29T04:00:00Z' };
    const base = { ...dates, spanDays: 8, freeGb: 40, usedGb: 200, gbPerDay: 4, readyDays: 6, aheadDays: 14 };
    const filling = words.mtlPred({ ...base, state: 'filling', days: 10, daysLow: 8, daysHigh: 13 }, now);
    assert.match(filling, /With the day to day ups and downs seen so far: between <b>8 and 13 days<\/b>/);
    assert.match(filling, /It is not a probability, and it has not been checked against what the disk did later\./);
    const open = words.mtlPred({ ...base, state: 'filling', days: 10, daysLow: 8, daysHigh: null }, now);
    assert.match(open, /not before <b>8 days<\/b>/);
    assert.match(open, /not a probability/);
    const far = words.mtlPred({ ...base, state: 'far', days: 40, daysLow: 30, daysHigh: 60 }, now);
    assert.match(far, /Full in about <b>40 days<\/b>, with the day to day ups and downs seen so far between 30 and 60 days\./);
    assert.match(far, /not a probability/);
    const exact = words.mtlPred({ ...base, state: 'far', days: 40, daysLow: 40, daysHigh: 40 }, now);
    assert.ok(!/not a probability/.test(exact), 'no range, so no note about one');
    const rising = words.mtlSignoff({ state: 'rising', n: 40, msPerDay: 30, lowPerDay: 10, highPerDay: 50, aheadDays: 14, inAhead: 900, tried: 5, lineMiss: 20, flatMiss: 40 });
    assert.match(rising.more, /10 ms to 50 ms a day \(a rough spread, not a probability\)/);
    for (const html of [filling, open, far, exact, rising.more]) assert.ok(!/most likely/i.test(html), html);
});
// <Jun Kai end>
