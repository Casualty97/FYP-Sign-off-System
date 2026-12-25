// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The maintenance window recommendation (maintenance/windows.js). Every call gets its rows, policies, archive runs
// and disk forecast, so no real setting or database is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-windows-'));
process.env.SCHEDULE_CONFIG_PATH = path.join(DIR, 'kiosk-schedules.json');
const windows = require('../../backend/features/maintenance/windows');
const policies = require('../../backend/features/serverControl/policies');
const openState = require('../../backend/features/serverControl/openState');

const ZONE = process.env.TZ;
test.after(() => {
    fs.rmSync(DIR, { recursive: true, force: true });
    if (ZONE === undefined) delete process.env.TZ;
    else process.env.TZ = ZONE;
});

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SGT = 8 * HOUR;
// Thursday 17 Dec 2026, 10:30 in Singapore
const NOW = Date.UTC(2026, 11, 17, 2, 30);
const sgHourOf = (ms) => Math.floor((ms + SGT) / HOUR) % 24;
const AUTO = { env: {}, readMode: () => 'auto', readClosed: () => null };
const policy = (over = {}) => ({
    id: 1, schedule_name: 'Every day', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: '08:00', end_time: '23:00', ...over
});

// 9 days of health rounds every 15 minutes with the snapshot saved beside each. open(ms) says whether the kiosk was
// meant to be open then; watched(ms) false leaves the PC off (no round); down(ms) marks the round down
function history({ open = () => true, watched = () => true, down = () => false, signoffs = () => 3 } = {}) {
    const rounds = [];
    const snaps = [];
    const times = [];
    const start = Math.floor(NOW / HOUR) * HOUR - 9 * DAY;
    for (let t = start; t < NOW; t += 15 * 60 * 1000) {
        if (!watched(t)) continue;
        rounds.push({ t, down: down(t) });
        const meant = open(t);
        snaps.push({ at: new Date(t + 400), meant_open: meant === null ? null : meant ? 1 : 0 });
    }
    for (let h = start; h < NOW; h += HOUR) {
        for (let i = 0; i < signoffs(h); i++) times.push(new Date(h + (i + 1) * 60 * 1000));
    }
    return { rounds, snaps, times };
}
const evidenceOf = (rows) => windows.evidenceByHour({ ...rows, now: NOW });
const hourOfSlot = (slot) => sgHourOf(Date.parse(slot.start));

test('hours the kiosk was meant to be closed are never taken as quiet, though nobody signed off then', () => {
    // closed every night 22:00 to 08:00, the kiosk server kept running and nothing was down
    const closedHour = (h) => h >= 22 || h < 8;
    const rows = history({
        open: (t) => !closedHour(sgHourOf(t)),
        signoffs: (h) => (closedHour(sgHourOf(h)) ? 0 : sgHourOf(h) === 15 ? 1 : 6)
    });
    const evidence = evidenceOf(rows);
    for (let h = 0; h < 24; h++) {
        if (closedHour(h)) assert.equal(evidence[h].length, 0, `closed hour ${h} gives no evidence`);
        else assert.ok(evidence[h].length >= 8, `open hour ${h} has ${evidence[h].length} days`);
    }
    // a plain count per hour of the day reads the closed hours as the quietest, 0 sign offs: the wrong answer
    const naive = Array.from({ length: 24 }, () => 0);
    for (const t of rows.times) naive[sgHourOf(t.getTime())]++;
    assert.equal(naive.indexOf(Math.min(...naive)), 0);
    const answer = windows.recommend({ now: NOW, hours: 1, list: null, evidence, archiveRuns: [], archiveOn: false, disk: null });
    assert.equal(hourOfSlot(answer.quiet[0]), 15, `quiet at ${answer.quiet[0].start}`);
    assert.equal(answer.quiet[0].score, 1);
    for (const q of answer.quiet) assert.ok(!closedHour(hourOfSlot(q)), `${q.start} is a closed hour`);
    assert.ok(answer.notEnough.slots > 0, 'the closed hours are left unranked');
    assert.equal(answer.notEnough.fewestDays, 0);
    assert.equal(answer.quiet[0].fill, null, 'no policy is in force, so no Stop policy is offered');
});

test('an hour the PC was off or something was down is not evidence', () => {
    const rows = history({
        watched: (t) => sgHourOf(t) !== 13,
        down: (t) => sgHourOf(t) === 14,
        signoffs: (h) => ([13, 14].includes(sgHourOf(h)) ? 0 : sgHourOf(h) === 16 ? 2 : 5)
    });
    const evidence = evidenceOf(rows);
    assert.equal(evidence[13].length, 0, 'PC off');
    assert.equal(evidence[14].length, 0, 'down');
    assert.ok(evidence[16].length >= 8);
    const answer = windows.recommend({ now: NOW, hours: 1, list: null, evidence, archiveRuns: [], archiveOn: false, disk: null });
    assert.equal(hourOfSlot(answer.quiet[0]), 16);
});

test('an hour watched under 45 minutes or with no known open state is not evidence', () => {
    // hour 11: only the round on the hour, which counts 30 minutes. hour 12: no snapshot answer (meant_open null)
    const rows = history({
        watched: (t) => sgHourOf(t) !== 11 || (t % HOUR) < 15 * 60 * 1000,
        open: (t) => (sgHourOf(t) === 12 ? null : true)
    });
    const evidence = evidenceOf(rows);
    assert.equal(evidence[11].length, 0);
    assert.equal(evidence[12].length, 0);
    assert.ok(evidence[10].length >= 8);
    assert.equal(windows.evidenceByHour({ ...rows, snaps: null, now: NOW }).every((l) => l.length === 0), true);
});

test('the earliest closed slot is closed in openState from its first to its last millisecond, in any time zone', () => {
    for (const zone of ['UTC', 'Asia/Singapore', 'Asia/Kolkata']) {
        process.env.TZ = zone;
        const now = new Date(2026, 11, 17, 10, 30).getTime(); // 10:30 on this machine's clock
        const list = [
            policy({ id: 2, schedule_name: 'Lunch clean', action: 'stop', start_time: '13:00', end_time: '15:00' }),
            policy()
        ];
        const work = (at) => openState.work({ ...AUTO, now: new Date(at), readPolicies: () => list });
        for (const hours of [1, 2, 4]) {
            const answer = windows.recommend({ now, hours, list, evidence: null, archiveRuns: [], archiveOn: false, disk: null });
            const c = answer.closed;
            assert.ok(c, `${zone} ${hours} h has a closed slot`);
            const from = Date.parse(c.start);
            const to = Date.parse(c.end);
            assert.equal(to - from, hours * HOUR);
            for (const at of [from, (from + to) / 2, to - 1]) assert.equal(work(at).open, false, `${zone} ${hours} h open at ${new Date(at).toISOString()}`);
            if (hours === 4) {
                // no 4 hour stretch fits in the lunch Stop: the first one is after the Active policy ends at 23:00,
                // across midnight
                assert.equal(c.from, '23:00', zone);
                assert.equal(c.to, '03:00', zone);
                assert.equal(c.closedBy, null);
            } else {
                assert.equal(c.from, '13:00', zone);
                assert.equal(c.closedBy, 'Lunch clean');
            }
            // the hour before it is open somewhere, so it is the earliest
            assert.equal(work(from - HOUR).open, true, `${zone} ${hours} h`);
            assert.equal(answer.checks.openState, 'unknown');
            assert.deepEqual(answer.quiet, [], 'no open state history: nothing is ranked as quiet');
        }
    }
    process.env.TZ = 'Asia/Singapore';
});

test('the quiet slot fill saves as a Stop policy that closes exactly that slot, across midnight too', () => {
    for (const zone of ['UTC', 'Asia/Singapore', 'Asia/Kolkata']) {
        process.env.TZ = zone;
        const now = new Date(2026, 11, 17, 10, 30).getTime();
        const list = [policy({ start_time: '08:00', end_time: '03:00' })]; // open overnight until 03:00
        const late = [new Date(2026, 11, 17, 23).getTime(), new Date(2026, 11, 18, 0).getTime()].map(sgHourOf);
        const evidence = Array.from({ length: 24 }, (_, h) => Array(6).fill(late.includes(h) ? 0 : 4));
        const answer = windows.recommend({ now, hours: 2, list, evidence, archiveRuns: [], archiveOn: false, disk: null });
        const q = answer.quiet[0];
        assert.equal(q.from, '23:00', zone);
        assert.equal(q.to, '01:00', zone);
        assert.equal(q.date, '2026-12-17', zone);
        assert.deepEqual(q.fill, { schedule_name: 'Maintenance window', action: 'stop', schedule_type: 'specific_date', specific_date: '2026-12-17', start_time: '23:00', end_time: '01:00' });
        const saved = policies.normalize(q.fill);
        assert.equal(saved.error, undefined);
        const after = policies.place(list, { ...saved.policy, id: 9 }).list;
        const work = (l, at) => openState.work({ ...AUTO, now: new Date(at), readPolicies: () => l });
        const from = Date.parse(q.start);
        const to = Date.parse(q.end);
        for (const at of [from, (from + to) / 2, to - 1]) {
            assert.equal(work(list, at).open, true, `${zone} open before the change`);
            assert.equal(work(after, at).open, false, `${zone} closed after the change`);
        }
        assert.equal(work(after, from - 1).open, true, zone);
        assert.equal(work(after, to).open, true, zone);
        const days = policies.preview(after, new Date(from), 2).days;
        const stops = days.map((d) => d.segments.filter((s) => s.name === 'Maintenance window').map((s) => `${s.from}-${s.to} ${s.on}`));
        assert.deepEqual(stops, [['23:00-24:00 false'], ['00:00-01:00 false']], `${zone} the week preview shows the Stop`);
    }
    process.env.TZ = 'Asia/Singapore';
});

test('with weekday hours only, the weekend counts as closed and needs no history', () => {
    process.env.TZ = 'Asia/Singapore';
    // Thursday 17 Dec 2026 10:30; open Monday to Friday 09:00 to 18:00 (2 = Monday ... 6 = Friday)
    const list = [policy({ schedule_type: 'weekly', days_of_week: '2,3,4,5,6', start_time: '09:00', end_time: '18:00' })];
    const evidence = Array.from({ length: 24 }, (_, h) => (h >= 9 && h < 18 ? Array(6).fill(h === 17 ? 1 : 3) : []));
    const answer = windows.recommend({ now: NOW, hours: 4, list, evidence, archiveRuns: [], archiveOn: false, disk: null });
    assert.equal(answer.closed.from, '18:00');
    assert.equal(answer.closed.date, '2026-12-17');
    // a slot that starts at 17:00 has one open hour (1 sign off) and three closed ones (0)
    assert.equal(answer.quiet[0].from, '17:00');
    assert.equal(answer.quiet[0].score, 1);
    assert.deepEqual(answer.quiet[0].hours.map((h) => h.closed), [false, true, true, true]);
    assert.ok(answer.quiet.every((q) => q.date !== '2026-12-19' && q.date !== '2026-12-20'), 'a weekend slot is fully closed, not quiet');
});

test('a due archive run, or the disk filling up, rules a slot out', () => {
    const evidence = Array.from({ length: 24 }, () => Array(6).fill(2));
    const base = { now: NOW, hours: 1, list: null, evidence, disk: null };
    const first = windows.recommend({ ...base, archiveRuns: [], archiveOn: true });
    const firstStart = Date.parse(first.quiet[0].start);
    assert.equal(firstStart, Math.floor(NOW / HOUR) * HOUR + HOUR, 'all equal: the earliest wins');
    assert.equal(first.checks.archive, 'checked');
    // a run due 30 minutes into the second slot rules out that slot and the next one (it can still be running then)
    const run = new Date(firstStart + HOUR + 30 * 60 * 1000);
    const ruled = windows.recommend({ ...base, archiveRuns: [run], archiveOn: true, tickMs: 15 * 60 * 1000 });
    assert.equal(Date.parse(ruled.quiet[0].start), firstStart);
    assert.equal(Date.parse(ruled.quiet[1].start), firstStart + 3 * HOUR);
    assert.equal(ruled.blocked.archive, 2);
    // the disk is full in a day and a half: nothing that ends later is offered
    const day = (n) => new Date(NOW + n * DAY).toISOString();
    const disk = { state: 'filling', days: 2, daysLow: 1.5, measuredAt: day(0), fullAt: day(2), earliestAt: day(1.5) };
    const full = windows.recommend({ ...base, archiveRuns: [], archiveOn: true, disk, hours: 4 });
    assert.equal(full.checks.disk, 'checked');
    assert.equal(full.fullAt, new Date(NOW + 1.5 * DAY).toISOString());
    assert.ok(full.quiet.every((q) => Date.parse(q.end) <= NOW + 1.5 * DAY));
    assert.ok(full.blocked.disk > 0);
});

test('an input that could not be read is named in checks, never passed as no conflict', () => {
    const evidence = Array.from({ length: 24 }, () => Array(6).fill(2));
    const answer = windows.recommend({ now: NOW, hours: 2, list: null, evidence, archiveRuns: null, disk: { state: 'learning', days: null } });
    assert.equal(answer.checks.archive, 'unknown');
    assert.equal(answer.checks.disk, 'learning');
    assert.equal(answer.checks.policies, 'not-set');
    assert.equal(answer.quiet.length, 3, 'the slots are still ranked');
    assert.equal(windows.recommend({ now: NOW, hours: 2, list: null, evidence, archiveRuns: [], archiveOn: false, disk: null }).checks.archive, 'off');
    assert.equal(windows.recommend({ now: NOW, hours: 2, list: null, evidence: null, archiveRuns: [], disk: null }).checks.openState, 'unknown');
    assert.equal(windows.recommend({ now: NOW, hours: 3, list: null, evidence, archiveRuns: [], disk: null }).hours, 2, 'only 1, 2 or 4 hours');
});

test('too few days of history leaves a slot unranked and says how many days there are', () => {
    const evidence = Array.from({ length: 24 }, () => Array(3).fill(0));
    const answer = windows.recommend({ now: NOW, hours: 1, list: null, evidence, archiveRuns: [], disk: null });
    assert.deepEqual(answer.quiet, []);
    assert.equal(answer.notEnough.needDays, 5);
    assert.equal(answer.notEnough.fewestDays, 3);
});

test('loadRows reads with the given query; a snapshots table not there yet gives snaps null', async () => {
    const asked = [];
    const run = async (sql) => {
        asked.push(sql);
        if (sql.includes('maintenance_snapshots')) throw Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
        if (sql.includes('feedback')) return [{ created_at: new Date(NOW - HOUR) }];
        return [{ at: new Date(NOW - HOUR), check_key: 'kiosk', status: 'ok' }];
    };
    const rows = await windows.loadRows({ run, now: NOW });
    assert.equal(asked.length, 3);
    assert.equal(rows.snaps, null);
    assert.equal(rows.times.length, 1);
    assert.equal(rows.rounds.length, 1);
    await assert.rejects(windows.loadRows({ run: async () => { throw new Error('down'); }, now: NOW }));
});

test('an hour with a health round whose result is not known gives no evidence, like a closed hour', () => {
    const rows = history();
    rows.rounds = rows.rounds.map((r) => (sgHourOf(r.t) === 10 ? { ...r, known: false } : r));
    const evidence = evidenceOf(rows);
    assert.equal(evidence[10].length, 0, 'not known is never taken as a quiet, healthy hour');
    assert.ok(evidence[11].length >= 8, `the next hour still has ${evidence[11].length} days`);
});
// <Jun Kai end>
