// Owner: Role 3, Jun Kai.
// What an archive would change on the forecast disk (backend/features/maintenance/archiveRoom.js) and the full date
// with more or less free space (predict.leftWith). Every reader is passed in, so no real setting, database or
// archive folder is read. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const paths = require('../../backend/core/paths');
const { diskOutlook, atNow, leftWith } = require('../../backend/features/maintenance/predict');
const { room, onProjectDrive, uploadsSize, reader, CACHE_MS } = require('../../backend/features/maintenance/archiveRoom');

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
// one point an hour, growing perDay GB a day from start
const hourly = (days, start, perDay) => Array.from({ length: days * 24 + 1 }, (_, i) => ({ t: T0 + i * HOUR, v: Math.round((start + (perDay * i) / 24) * 100) / 100 }));
const NOW = T0 + 10 * 24 * HOUR;
const diskOf = (points, total) => atNow(diskOutlook(points, total, NOW), NOW);
const FILLING = diskOf(hourly(10, 80, 1), 100);
const FAR = diskOf(hourly(10, 20, 0.5), 500);
const LEARNING = diskOf(hourly(3, 80, 1), 100);
const STEADY = diskOf(hourly(10, 80, 0), 100);
const daysWithExtra = (disk, extraGb) => { const left = leftWith(disk, extraGb, NOW); return left && left.days; };
const roomNow = (given) => room({ ...given, now: NOW });

const SETTINGS = {
    feedback: { enabled: true, keep: { amount: 12, unit: 'months' } },
    lostFound: { enabled: true, keep: { amount: 6, unit: 'months' } },
    includePhotos: true,
    deleteAfterArchive: true,
    keepFiles: { amount: 0, unit: 'years' },
    folder: ''
};
const PREVIEW = { counts: { feedback: 40, lostFound: 2, photos: 30 }, photoBytes: 3 * GB, estimatedBytes: 1 * GB, oldest: '2025-01-02T00:00:00.000Z' };

test('the full date with extra space matches the disk forecast and moves the right way', () => {
    assert.equal(FILLING.state, 'filling');
    assert.equal(daysWithExtra(FILLING, 0), FILLING.days);
    assert.equal(daysWithExtra(FAR, 0), FAR.days);
    assert.ok(daysWithExtra(FILLING, 5) > FILLING.days);
    assert.ok(daysWithExtra(FILLING, -5) < FILLING.days);
    assert.equal(daysWithExtra(FILLING, -1000), 0);
    assert.equal(daysWithExtra(LEARNING, 1), null);
    assert.equal(daysWithExtra(STEADY, 1), null);
    assert.equal(daysWithExtra(null, 1), null);
    assert.equal(daysWithExtra(FILLING, NaN), null);
});

test('the full date with no extra space matches a wobbly disk forecast', () => {
    const wobbly = diskOf(Array.from({ length: 12 * 24 + 1 }, (_, i) => ({ t: T0 + i * HOUR, v: Math.round((61.3 + (0.137 * i) / 24 + 0.4 * Math.sin(i * 1.7) + 0.6 * (Math.floor(i / 24) % 2 ? 1 : -1)) * 10) / 10 })), 118.7);
    assert.ok(['filling', 'far'].includes(wobbly.state), wobbly.state);
    assert.equal(daysWithExtra(wobbly, 0), wobbly.days);
    assert.equal(leftWith(wobbly, 0, NOW).text, wobbly.left.text);
});

test('while something fills the disk now, the freed space counts at that speed', () => {
    // 2 GB an hour for the last 5 hours with 20 GB free
    const run = diskOf(hourly(10, 60, 0).map((p, i) => ({ ...p, v: 70 + 2 * Math.max(0, i - 235) })), 100);
    assert.equal(run.left.kind, 'now');
    const [none, more, less] = [0, 10, -10].map((gb) => leftWith(run, gb, NOW));
    assert.equal(none.text, run.left.text);
    const hours = (left) => (Date.parse(left.at) - NOW) / HOUR, speed = run.left.gbPerDay / 24;
    assert.ok(Math.abs(hours(more) - hours(none) - 10 / speed) < 0.1 && Math.abs(hours(none) - hours(less) - 10 / speed) < 0.1, JSON.stringify([none, more, less]));
    assert.deepEqual([none.days, more.days], [null, null], 'hours, not days');
});

test('on the project drive the zip takes back what the deleted photos free', () => {
    const r = roomNow({ settings: SETTINGS, preview: PREVIEW, sameDrive: true, uploads: { bytes: 5 * GB, files: 90, capped: false }, disk: FILLING });
    assert.equal(r.state, 'ready');
    assert.equal(r.records, 42);
    assert.equal(r.photosFreedBytes, 3 * GB);
    assert.equal(r.freedBytes, 2 * GB);
    assert.deepEqual([r.leftNow.days, r.leftNow.text], [FILLING.days, FILLING.left.text]);
    assert.equal(r.leftAfter.days, daysWithExtra(FILLING, 2));
    assert.ok(r.leftAfter.days > r.leftNow.days);
    assert.deepEqual(r.keep, { feedback: { amount: 12, unit: 'months' }, lostFound: { amount: 6, unit: 'months' } });
    assert.equal(r.uploadsBytes, 5 * GB);
    assert.equal(r.keepFiles, null);
});

test('on another drive the whole photo size is freed', () => {
    const r = roomNow({ settings: SETTINGS, preview: PREVIEW, sameDrive: false, uploads: null, disk: FILLING });
    assert.equal(r.freedBytes, 3 * GB);
    assert.equal(r.uploadsBytes, null);
});

test('a zip bigger than the photos it deletes uses space on the project drive', () => {
    const preview = { ...PREVIEW, photoBytes: 10 * MB, estimatedBytes: 40 * MB };
    const r = roomNow({ settings: SETTINGS, preview, sameDrive: true, uploads: null, disk: FILLING });
    assert.equal(r.freedBytes, -30 * MB);
    assert.ok(r.leftAfter.days <= r.leftNow.days);
});

test('with delete after archive off nothing is deleted, and the zip only adds', () => {
    const settings = { ...SETTINGS, deleteAfterArchive: false };
    const here = roomNow({ settings, preview: PREVIEW, sameDrive: true, uploads: null, disk: FILLING });
    assert.equal(here.photosFreedBytes, 0);
    assert.equal(here.freedBytes, -1 * GB);
    const there = roomNow({ settings, preview: PREVIEW, sameDrive: false, uploads: null, disk: FILLING });
    assert.equal(there.freedBytes, 0);
});

test('photos switched off still delete the photo files, and the smaller zip is what stays', () => {
    const settings = { ...SETTINGS, includePhotos: false };
    const preview = { ...PREVIEW, estimatedBytes: 2 * MB };
    const r = roomNow({ settings, preview, sameDrive: true, uploads: null, disk: FILLING });
    assert.equal(r.includePhotos, false);
    assert.equal(r.freedBytes, 3 * GB - 2 * MB);
});

test('an unknown drive gives no freed size and no new date', () => {
    const r = roomNow({ settings: SETTINGS, preview: PREVIEW, sameDrive: null, uploads: null, disk: FILLING });
    assert.equal(r.state, 'ready');
    assert.equal(r.sameDrive, null);
    assert.equal(r.freedBytes, null);
    assert.equal(r.leftAfter, null);
});

test('no old records, no record types, an unread preview and a learning disk', () => {
    const none = roomNow({ settings: SETTINGS, preview: { counts: { feedback: 0, lostFound: 0 }, photoBytes: 0, estimatedBytes: 65536 }, sameDrive: true, uploads: null, disk: FILLING });
    assert.equal(none.state, 'none');
    assert.equal(none.records, 0);
    assert.equal(none.freedBytes, undefined);
    const off = roomNow({ settings: { ...SETTINGS, feedback: { ...SETTINGS.feedback, enabled: false }, lostFound: { ...SETTINGS.lostFound, enabled: false } }, preview: PREVIEW, sameDrive: true, uploads: null, disk: FILLING });
    assert.equal(off.state, 'off');
    assert.equal(roomNow({ settings: SETTINGS, preview: null, sameDrive: true, uploads: null, disk: FILLING }).state, 'unknown');
    const learning = roomNow({ settings: SETTINGS, preview: PREVIEW, sameDrive: true, uploads: null, disk: LEARNING });
    assert.equal(learning.freedBytes, 2 * GB);
    assert.deepEqual([learning.leftNow, learning.leftAfter], [null, null]);
    assert.equal(learning.diskState, 'learning');
    const kept = roomNow({ settings: { ...SETTINGS, keepFiles: { amount: 2, unit: 'years' } }, preview: PREVIEW, sameDrive: true, uploads: null, disk: null });
    assert.deepEqual(kept.keepFiles, { amount: 2, unit: 'years' });
    assert.equal(kept.diskState, null);
});

test('the project folder is on the project drive, and a folder still to be made counts by its nearest parent', async () => {
    assert.equal(await onProjectDrive('', paths.ROOT), true);
    assert.equal(await onProjectDrive(path.join(paths.ROOT, 'not-made-yet', 'archives'), paths.ROOT), true);
    assert.equal(await onProjectDrive(paths.ROOT, '/unused'), true);
});

test('the photo folder size counts nested files, stops at the cap and reads a missing folder as empty', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-room-'));
    try {
        fs.mkdirSync(path.join(dir, 'lost-found'));
        fs.writeFileSync(path.join(dir, 'a.png'), Buffer.alloc(1000));
        fs.writeFileSync(path.join(dir, 'b.png'), Buffer.alloc(500));
        fs.writeFileSync(path.join(dir, 'lost-found', 'c.png'), Buffer.alloc(250));
        assert.deepEqual(await uploadsSize(dir), { bytes: 1750, files: 3, capped: false });
        const capped = await uploadsSize(dir, 2);
        assert.equal(capped.files, 2);
        assert.equal(capped.capped, true);
        assert.deepEqual(await uploadsSize(path.join(dir, 'missing')), { bytes: 0, files: 0, capped: false });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the reader caches for 10 minutes, retries a failed preview after a minute and skips the preview when no type is on', async () => {
    let now = 0;
    let calls = 0;
    let fail = false;
    let seen = null;
    let running = false;
    const current = reader({
        readSettings: () => SETTINGS,
        criteriaOf: () => ({ types: ['feedback', 'lostFound'], feedbackBefore: 'x' }),
        runPreview: async (criteria) => { calls++; seen = criteria; if (fail) throw new Error('db down'); return PREVIEW; },
        defaultFolder: () => paths.ROOT,
        diskNow: async () => FILLING,
        uploads: async () => ({ bytes: 1, files: 1, capped: false }),
        busy: () => running,
        clock: () => now
    });
    const first = await current();
    assert.equal(first.state, 'ready');
    assert.equal(first.measuredAt, new Date(0).toISOString());
    assert.equal(first.sameDrive, true);
    assert.equal(seen.feedbackBefore, 'x');
    now += CACHE_MS - 1;
    await current();
    assert.equal(calls, 1);
    now += 2;
    fail = true;
    const kept = await current();
    assert.equal(calls, 2);
    assert.deepEqual(kept, first, 'a failed read keeps the last answer');
    now += 30 * 1000;
    await current();
    assert.equal(calls, 2, 'not asked again within the minute');
    now += 31 * 1000;
    fail = false;
    await current();
    assert.equal(calls, 3);

    // an archive run: nothing is read, and the first read after it measures again even inside the 10 minutes
    running = true;
    const during = await current();
    assert.equal(during.state, 'busy');
    assert.equal(calls, 3);
    running = false;
    now += 1000;
    await current();
    assert.equal(calls, 4);

    let asked = 0;
    const offReader = reader({
        readSettings: () => ({ ...SETTINGS, feedback: { ...SETTINGS.feedback, enabled: false }, lostFound: { ...SETTINGS.lostFound, enabled: false } }),
        criteriaOf: () => ({ types: [] }),
        runPreview: async () => { asked++; return PREVIEW; },
        defaultFolder: () => paths.ROOT,
        diskNow: async () => { throw new Error('no disk'); },
        uploads: async () => { throw new Error('no folder'); },
        busy: () => false,
        clock: () => 0
    });
    const off = await offReader();
    assert.equal(asked, 0);
    assert.equal(off.state, 'off');
    assert.equal(off.uploadsBytes, null);
    assert.equal(off.diskState, null);
});
// <Jun Kai end>
