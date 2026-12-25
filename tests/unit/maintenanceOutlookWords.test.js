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
const box = { mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500, sessionStorage: { getItem: () => box.role }, role: 'system_admin' };
const words = vm.runInNewContext(`${src}\n;({ mtlVisitors, mtlService, mtlDisk, mtlOutlook, mtlSignoff, mtlRoomState, mtlWin, mtlOpenRows });`, box, { filename: 'maintenanceTimeline.js' });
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
    const dates = { fullAt: '2026-12-26T04:00:00Z', earliestAt: '2026-12-24T04:00:00Z', latestAt: '2026-12-29T04:00:00Z' };
    const base = { ...dates, spanDays: 8, totalGb: 240, freeGb: 40, usedGb: 200, gbPerDay: 4, readyDays: 6, aheadDays: 14 };
    const filling = words.mtlDisk({ ...base, state: 'filling', days: 10, daysLow: 8, daysHigh: 13 });
    assert.match(filling, /Between <b>8 and 13 days<\/b>/);
    assert.match(filling, /This estimate has not been checked against what the disk did later\./);
    assert.match(filling, /The range is a rough spread, .* It is not a probability\./);
    const open = words.mtlDisk({ ...base, state: 'filling', days: 10, daysLow: 8, daysHigh: null });
    assert.match(open, /Not before <b>8 days<\/b>, .* too uneven to give a latest day\./);
    assert.match(open, /not a probability/);
    const far = words.mtlDisk({ ...base, state: 'far', days: 40, daysLow: 30, daysHigh: 60 });
    assert.match(far, /Not expected to fill within 14 days\..*About <b>40 days<\/b> left \(30 to 60\)\./);
    assert.match(far, /not a probability/);
    const exact = words.mtlDisk({ ...base, state: 'far', days: 40, daysLow: 40, daysHigh: 40 });
    assert.match(exact, /About <b>40 days<\/b> left\./);
    assert.ok(!/Rough range/.test(exact), 'no range, so none is named');
    const rising = words.mtlSignoff({ state: 'rising', n: 40, msPerDay: 30, lowPerDay: 10, highPerDay: 50, aheadDays: 14, inAhead: 900, tried: 5, lineMiss: 20, flatMiss: 40 });
    assert.match(rising.more, /10 ms to 50 ms a day \(a rough spread, not a probability\)/);
    for (const html of [filling, open, far, exact, rising.more]) assert.ok(!/most likely/i.test(html), html);
});

const FILLING = { state: 'filling', days: 10, daysLow: 8, daysHigh: 13, fullAt: '2026-12-26T04:00:00Z', earliestAt: '2026-12-24T04:00:00Z', latestAt: '2026-12-29T04:00:00Z', spanDays: 8, totalGb: 240, freeGb: 40, usedGb: 200, gbPerDay: 4, aheadDays: 14 };

test('a disk that fills up soon names the step that really helps', () => {
    const next = (role, data) => { box.role = role; words.mtlRoomState.data = data; const html = words.mtlDisk(FILLING); box.role = 'system_admin'; words.mtlRoomState.data = null; return html; };
    const button = /data-act="outlook-archive">Review archive options<\/button>/, it = /An archive now would free nothing\. Ask IT to free space on the server PC\./;
    for (const data of [null, { state: 'busy' }, { state: 'unknown' }, { state: 'ready', deleteAfter: true, freedBytes: 5e8 }, { state: 'ready', deleteAfter: true, freedBytes: null }]) {
        assert.match(next('system_admin', data), button, JSON.stringify(data));
        assert.ok(!/free nothing/.test(next('system_admin', data)), JSON.stringify(data));
    }
    // only the settings are in the way: their page is the next step, and the card says why
    for (const data of [{ state: 'off' }, { state: 'ready', deleteAfter: false, freedBytes: -2e6 }, { state: 'ready', deleteAfter: false, freedBytes: null }]) {
        assert.match(next('system_admin', data), /With the current Archive settings an archive would free nothing\.<\/span><button/, JSON.stringify(data));
        assert.match(next('system_admin', data), button);
    }
    for (const data of [{ state: 'none' }, { state: 'ready', deleteAfter: true, freedBytes: 0 }, { state: 'ready', deleteAfter: true, freedBytes: -2e6 }]) {
        assert.match(next('system_admin', data), it, JSON.stringify(data));
        assert.ok(!button.test(next('system_admin', data)));
    }
    const admin = next('admin', null);
    assert.match(admin, /Tell a System Admin, so that space can be freed in time\./);
    assert.ok(!button.test(admin), 'the Archive page is for System Admins');
    for (const state of ['far', 'steady', 'learning']) assert.ok(!/outlook-archive|Tell a System Admin|data-s="warn"/.test(words.mtlDisk({ ...FILLING, state, days: 40, daysLow: 30, daysHigh: 60 })), state);
});

test('the disk card shows its figure and bar only when both are known, and its details only after a click', () => {
    const html = words.mtlDisk(FILLING);
    assert.match(html, /<b>40\.0 GB<\/b> free on the disk<\/p><div class="mt-fc-bar" role="img" aria-label="83 % of the disk is used"><i style="width:83%">/);
    assert.match(html, /aria-expanded="false" aria-controls="mt-out-disk">Show details<\/button>.*id="mt-out-disk" hidden>/);
    words.mtlOpenRows.add('disk');
    assert.match(words.mtlDisk(FILLING), /aria-expanded="true" aria-controls="mt-out-disk">Hide details<\/button>.*id="mt-out-disk">/);
    words.mtlOpenRows.delete('disk');
    for (const less of [{ state: 'learning', readyDays: 6, recorded: 2 }, { ...FILLING, totalGb: null }, { ...FILLING, state: 'gone' }, null]) assert.ok(!/mt-fc-big|mt-fc-bar/.test(words.mtlDisk(less)), JSON.stringify(less));
    assert.match(words.mtlDisk({ ...FILLING, state: 'gone' }), /The disk forecast is not available\./, 'a state the page does not know is no forecast');
    assert.match(words.mtlDisk({ ...FILLING, days: 0.4, daysLow: 0, daysHigh: 1 }), /The disk may be full within a day\./);
    assert.match(words.mtlDisk({ ...FILLING, daysLow: 10, daysHigh: 10 }), /<span>Around <b>Thu 24 Dec<\/b>\.<\/span>/, 'a range of one day is one day');
    // an answer with holes: no made-up figure stands in for the missing one
    for (const state of ['filling', 'far', 'old']) assert.match(words.mtlDisk({ ...FILLING, state, days: null }), /The disk forecast is not available\./, state);
    const holes = words.mtlDisk({ ...FILLING, usedGb: null, gbPerDay: null, spanDays: null });
    assert.deepEqual(holes.match(/<dt>.*?<\/dt>/g), ['<dt>Time left</dt>', '<dt>Rough range</dt>']);
    assert.ok(!/0 GB/.test(holes), holes);
    assert.match(words.mtlDisk({ ...FILLING, state: 'steady', netGb: null }), /The disk is not growing\.<\/p><\/div>/, 'no reason is made up');
    assert.match(words.mtlDisk({ ...FILLING, state: 'steady', netGb: 0, spanDays: null }), /Used space stayed the same\./);
});

test('forecasts that are still collecting data share one row, and one that needs attention stands in view', () => {
    const wait = { signoff: { state: 'learning', need: 30, needDays: 5, spanDays: 30, n: 3, days: 1 }, visitors: { state: 'learning', needDays: 5, need: 30, days: 2, n: 7, spanDays: 8 }, service: { state: 'learning', checks: {} } };
    const steady = { state: 'steady', n: 40, median: 812, low: 700, high: 900 };
    const rising = { state: 'rising', n: 40, msPerDay: 30, lowPerDay: 10, highPerDay: 50, aheadDays: 14, inAhead: 900, tried: 5, lineMiss: 20, flatMiss: 40 };
    // the rows in view: [name, value]. The ones behind the shared row are inside its own part
    const view = (outlook, soon = false) => words.mtlOutlook(outlook, soon).split('<div class="mt-out-row"').slice(1).map((r) => [/<strong>(.*?)<\/strong>/.exec(r)[1], /mt-out-val[^>]*>(.*?)<\/span>/.exec(r)[1], /data-k="(.*?)"/.exec(r)[1]]);
    const upTo = (rows) => { const at = rows.findIndex((r) => r[2] === 'rest'); return [rows.slice(0, at + 1).map((r) => r.slice(0, 2)), rows.slice(at + 1).map((r) => r[2])]; };
    box.role = 'admin';
    // the maintenance window says when the server PC can be worked on, so it stands in view, also while it is being read
    assert.deepEqual(upTo(view(wait)), [[['Maintenance window', 'checking'], ['3 forecasts are still collecting data', '']], ['signoff', 'visitors', 'service']]);
    assert.deepEqual(upTo(view({ ...wait, signoff: steady })), [[['Sign off time is steady', 'about 0.8 seconds'], ['Maintenance window', 'checking'], ['2 forecasts are still collecting data', '']], ['visitors', 'service']]);
    assert.deepEqual(upTo(view({ ...wait, signoff: rising }))[0][0], ['Sign off gets slower', 'by 30 ms a day']);
    assert.match(words.mtlOutlook({ ...wait, signoff: rising }), /mt-out-val is-warn">by 30 ms a day/);
    words.mtlWin.data = { hours: words.mtlWin.hours, windows: [], checks: { openState: 'checked' } };
    assert.deepEqual(upTo(view(wait))[0], [['4 forecasts are still collecting data', '']]);
    const names = (soon = false) => upTo(view(wait, soon))[0].map((r) => r[0]);
    words.mtlWin.data = { hours: words.mtlWin.hours, checks: { openState: 'checked' }, closed: { start: '2026-12-26T10:00:00Z', end: '2026-12-26T12:00:00Z' } };
    assert.deepEqual(names(), ['Maintenance window', '3 forecasts are still collecting data'], 'a time the kiosk is closed anyway');
    words.mtlWin.data = { hours: words.mtlWin.hours, checks: { openState: 'checked' }, quiet: [{ start: '2026-12-26T01:00:00Z', end: '2026-12-26T03:00:00Z', score: 1, hours: [{ closed: false }, { closed: false }] }] };
    assert.deepEqual(names(), ['Maintenance window', '3 forecasts are still collecting data'], 'a quiet time is ranked, so this one does not wait');
    words.mtlWin.data = null;
    // no outlook at all: no made-up row of it, and a single row that is left needs no shared one
    assert.deepEqual(view(null), [['Maintenance window', 'checking', 'window']]);
    box.role = 'system_admin';
    assert.deepEqual(upTo(view(wait, true))[0], [['Maintenance window', 'checking'], ['Archive and disk space', 'checking'], ['3 forecasts are still collecting data', '']], 'what an archive frees stands in view while the disk fills up');
    assert.deepEqual(upTo(view(wait, false))[1].includes('room'), true);
    // an archive that would take more room than it gives back is a warning, so it stands in view on every day
    words.mtlRoomState.data = { state: 'ready', deleteAfter: true, photosFreedBytes: 0, zipBytes: 3e8, sameDrive: true, freedBytes: -3e8, counts: { feedback: 2 }, keep: {} };
    const room = names();
    words.mtlRoomState.data = null;
    assert.deepEqual(room, ['Maintenance window', 'Archive and disk space', '3 forecasts are still collecting data']);
});
// <Jun Kai end>
