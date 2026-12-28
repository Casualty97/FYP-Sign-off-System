// Owner: Role 3, Jun Kai.
// What an archive with the Archive page's current settings would change on the disk that the Maintenance page
// forecasts (the project drive, hardware/collect.js), from measured sizes: the photo files a run would delete and the
// zip it would write there. Deleted database rows give no disk space back at once (MySQL keeps the size of its files),
// so they count as nothing. It only reads: it never starts or plans a run. Statistics only, no AI.
// room() is unit-tested in tests/unit/maintenanceArchiveRoom.test.js.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const predict = require('./predict');
const forecast = require('../hardware/forecast');

const GB = 1024 * 1024 * 1024;
const CACHE_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// the photo folder walk stops here, so a huge folder cannot hold the request
const MAX_FILES = 50000;

const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const keepOf = (part) => (part && part.enabled ? { amount: part.keep.amount, unit: part.keep.unit } : null);

// settings: the Archive settings (archive/visitorSettings.read()); preview: archive/visitorRunner.preview() for them, or
// null when it could not be read; sameDrive: true or false when the archive folder is or is not on the project drive,
// null when that could not be told; uploads: { bytes, files, capped } of the whole photo folder, or null; disk: the
// disk forecast (predict.diskOutlook) or null. Numbers only, the page writes the words.
// state: off (no record type is switched on), unknown (the preview could not be read), none (no record is old enough),
// ready (the sizes below are measured). fullAt and fullAfterAt are the full dates before and after, counted from the
// newest disk reading (diskMeasuredAt); atNow counts daysNow and daysAfter from now each time the answer is given out
function room({ settings, preview, sameDrive, uploads, disk }) {
    const s = settings || {};
    const keepFiles = s.keepFiles && Number(s.keepFiles.amount) > 0 ? { amount: s.keepFiles.amount, unit: s.keepFiles.unit } : null;
    const base = {
        keep: { feedback: keepOf(s.feedback), lostFound: keepOf(s.lostFound) },
        deleteAfter: s.deleteAfterArchive === true,
        includePhotos: s.includePhotos !== false,
        sameDrive: typeof sameDrive === 'boolean' ? sameDrive : null,
        keepFiles,
        uploadsBytes: uploads && Number.isFinite(uploads.bytes) ? uploads.bytes : null,
        uploadsCapped: !!(uploads && uploads.capped),
        diskState: disk && disk.state ? disk.state : null,
        diskMeasuredAt: (disk && disk.measuredAt) || null,
        daysNow: predict.daysWithExtra(disk, 0),
        fullAt: fullWith(disk, 0)
    };
    if (!base.keep.feedback && !base.keep.lostFound) return { ...base, state: 'off' };
    if (!preview || !preview.counts) return { ...base, state: 'unknown' };
    const c = preview.counts;
    const records = count(c.feedback) + count(c.lostFound);
    if (!records) return { ...base, state: 'none', records: 0 };
    // a run deletes the photo files only when it deletes the records; a photo another kept row still uses stays,
    // so this is the most it can free
    const photoBytes = count(preview.photoBytes);
    const zipBytes = count(preview.estimatedBytes);
    const photosFreed = base.deleteAfter ? photoBytes : 0;
    const zipHere = base.sameDrive === true ? zipBytes : base.sameDrive === false ? 0 : null;
    const freedBytes = zipHere === null ? null : photosFreed - zipHere;
    return {
        ...base,
        state: 'ready',
        records,
        counts: { feedback: count(c.feedback), lostFound: count(c.lostFound), photos: count(c.photos) },
        oldest: preview.oldest || null,
        photoBytes,
        zipBytes,
        photosFreedBytes: photosFreed,
        freedBytes,
        daysAfter: freedBytes === null ? null : predict.daysWithExtra(disk, freedBytes / GB),
        fullAfterAt: freedBytes === null ? null : fullWith(disk, freedBytes / GB)
    };
}

const fullWith = (disk, extraGb) => forecast.dateAfter(disk && disk.measuredAt, predict.daysWithExtra(disk, extraGb));

// the kept answer at the time now: a disk forecast older than 3 days is not known (forecast.ageOf), like in windows.js
function atNow(value, now) {
    if (!value || !value.diskState || value.diskState === 'learning') return value;
    const { stale, usable } = forecast.ageOf({ measuredAt: value.diskMeasuredAt }, now);
    if (!usable) return { ...value, diskState: null, daysNow: null, daysAfter: null, fullAt: null, fullAfterAt: null };
    const left = (date) => forecast.daysUntil(date, value.diskMeasuredAt, now);
    return { ...value, diskStale: stale, daysNow: left(value.fullAt), daysAfter: left(value.fullAfterAt) };
}

async function nearestExisting(dir) {
    let current = dir;
    for (;;) {
        try {
            await fs.promises.stat(current);
            return current;
        } catch {
            const parent = path.dirname(current);
            if (parent === current) return null;
            current = parent;
        }
    }
}

// true when the archive folder (or the part of it that exists) is on the same volume as the project; null when unknown
async function onProjectDrive(folder, defaultFolder) {
    try {
        const target = path.resolve(typeof folder === 'string' && folder.trim() ? folder.trim() : defaultFolder);
        // in the lane of its drive, so a drive that hangs holds one thread of the server and not one more for this page
        const a = await require('../archive/folderTest').inTime(target, async () => { const dir = await nearestExisting(target); return dir && fs.promises.stat(dir); });
        const b = await fs.promises.stat(paths.ROOT);
        if (!a || !a.dev || !b.dev) return null;
        return a.dev === b.dev;
    } catch {
        return null;
    }
}

// the size of every file in the photo folder, stopping after MAX_FILES files
async function uploadsSize(root = paths.UPLOADS, max = MAX_FILES) {
    let bytes = 0;
    let files = 0;
    const stack = [root];
    while (stack.length) {
        const dir = stack.pop();
        let entries;
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch (error) {
            if (dir === root && error.code === 'ENOENT') return { bytes: 0, files: 0, capped: false };
            if (dir === root) throw error;
            continue;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) stack.push(full);
            else if (entry.isFile()) {
                if (files >= max) return { bytes, files, capped: true };
                const stat = await fs.promises.stat(full).catch(() => null);
                if (stat) { bytes += stat.size; files++; }
            }
        }
    }
    return { bytes, files, capped: false };
}

// The newest answer, read again at most every 10 minutes (a minute after a failure). The archive modules are loaded
// when first needed, the same way the windows route reads the archive settings.
function reader({
    readSettings = () => {
        const { settings, problem } = require('../archive/visitorSettings').forRun();
        if (problem) throw new Error(problem); // no sizes for settings that nobody saved
        return settings;
    },
    criteriaOf = (s) => require('../archive/visitorRunner').criteriaFromSettings(s),
    runPreview = (criteria) => require('../archive/visitorRunner').preview(criteria),
    defaultFolder = () => require('../archive/visitorFiles').DEFAULT_FOLDER,
    diskNow = () => predict.current(),
    uploads = () => uploadsSize(),
    busy = () => require('../archive/visitorRunner').isBusy(),
    clock = Date.now
} = {}) {
    let cache = { at: -Infinity, value: null };
    let running = null;
    async function load() {
        const settings = readSettings();
        const criteria = criteriaOf(settings);
        const [preview, sameDrive, size, disk] = await Promise.all([
            // a failed preview fails the whole read, so it is asked again after a minute
            criteria.types.length ? runPreview(criteria) : null,
            onProjectDrive(settings.folder, defaultFolder()),
            uploads().catch(() => null),
            diskNow().catch(() => null)
        ]);
        return { ...room({ settings, preview, sameDrive, uploads: size, disk }), measuredAt: new Date(clock()).toISOString() };
    }
    return async function current() {
        // nothing is read while an archive run is going on, and the sizes from before it are dropped, so the first
        // read after the run measures again
        if (busy()) {
            cache = { at: -Infinity, value: null };
            return { state: 'busy', measuredAt: new Date(clock()).toISOString() };
        }
        const kept = clock() - cache.at; // below 0: the clock was set back
        if (kept >= 0 && kept < CACHE_MS) return atNow(cache.value, clock());
        if (!running) {
            running = load()
                .then((value) => { if (!busy()) cache = { at: clock(), value }; return value; })
                .catch(() => { cache = { at: clock() - CACHE_MS + RETRY_MS, value: cache.value }; return cache.value; })
                .finally(() => { running = null; });
        }
        return atNow(await running, clock());
    };
}

const current = reader();

module.exports = { room, atNow, onProjectDrive, uploadsSize, reader, current, CACHE_MS, MAX_FILES };
// <Jun Kai end>
