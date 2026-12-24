// Owner: Role 3, Jun Kai.
// Photos in uploads/photos and uploads/processed that belong to no sign off. The kiosk saves the photos just before the
// sign off, so they stay behind when that sign off does not go through. Nothing here deletes by itself: the Visitor Data
// Archive page shows how many there are and a system administrator decides. A deleted photo cannot be brought back, so a
// photo counts as used whenever something about it is not sure.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { deletePhoto } = require('./photoDelete');

const WAIT_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH = 1000;

// The end of every name the two photo routes give (feedback/routes.js): the time, in newer names also 16 random characters,
// and the kind of picture. It tells one photo from another, and it holds nothing about the visitor, whose name comes first.
const END = /(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)(?:_[0-9a-f]{16})?\.(?:png|jpg|gif|webp)/;
const LAST = new RegExp(`_${END.source}$`);
const EVERY = new RegExp(END.source, 'gi');
// what stands before it: the visitor and the device, for a framed photo also the theme
const FRONT = { photos: /^\w+_[\w-]+$/, processed: /^\w+_[\w-]+_[\w-]+_processed$/ };

// Every column that can hold the name of such a photo: a column that is missing here makes its photos deletable.
// feedback_progress is the kiosk's copy of a sign off that was not finished yet when a visitor reported something lost
const USED_IN = {
    feedback: ['photo_path', 'processed_photo_path', 'metadata'],
    lost_found_reports: ['item_photo_path', 'feedback_progress']
};

// Behind the name of a photo while the records are asked about it for the last time. going: the ones of a delete that runs now
const ASIDE = '.removing';
const going = new Set();
const TRIES = 3;

const refuse = (status, message) => Object.assign(new Error(message), { status });
const codeOf = (error) => error.code || error.name; // never the message: it can hold a path with the visitor's name
const folderOf = (photo) => path.join(paths.UPLOADS, photo.folder);
const fileOf = (photo) => path.join(folderOf(photo), photo.name);
const textOf = (value) => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value));

// { end, at } of a name the kiosk gives, null for every other name. 30 February is no day, so that name is not the kiosk's
function readName(folder, name) {
    const last = LAST.exec(name);
    if (!last || !FRONT[folder].test(name.slice(0, last.index))) return null;
    const at = Date.parse(last[1].replace(/T(\d\d)-(\d\d)-(\d\d)-/, 'T$1:$2:$3.'));
    if (!Number.isFinite(at) || new Date(at).toISOString().replace(/[:.]/g, '-') !== last[1]) return null;
    return { end: name.slice(last.index + 1), at };
}

// A link in its place could lead anywhere on this PC
async function mustBeFolder(folder) {
    const stat = await fs.promises.lstat(folder);
    if (!stat.isDirectory()) throw Object.assign(new Error('not a normal folder'), { code: 'NOT_A_FOLDER' });
}

// null when the file has its new name, otherwise the code of the error
async function rename(from, to) {
    for (let attempt = 1; ; attempt++) {
        try { await fs.promises.rename(from, to); return null; } catch (error) {
            if (attempt === TRIES) return codeOf(error);
        }
        await new Promise((resolve) => setTimeout(resolve, 100)); // a virus scanner may be reading it
    }
}

// The own name of a photo that was set aside by a server that stopped in the middle of a delete: it gets that name back and
// counts like the others. null while a delete is busy with it
async function ownNameBack(folder, name) {
    if (!readName(folder, name) || going.has(name)) return null;
    const file = fileOf({ folder, name });
    await rename(file + ASIDE, file); // still held: then no file has this name, so it does not count this time
    return name;
}

// Every photo that was made more than 7 days ago, by the time in its name
async function olderPhotos(now) {
    const older = [];
    for (const folder of Object.keys(FRONT)) {
        await mustBeFolder(folderOf({ folder }));
        for (const entry of await fs.promises.readdir(folderOf({ folder }), { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const name = entry.name.endsWith(ASIDE) ? await ownNameBack(folder, entry.name.slice(0, -ASIDE.length)) : entry.name;
            const read = name && readName(folder, name);
            if (read && now - read.at > WAIT_MS) older.push({ folder, name, ...read });
        }
    }
    return older;
}

// The end of every photo name in the database
async function endsInUse(query) {
    const ends = new Set();
    for (const [table, columns] of Object.entries(USED_IN)) {
        let id = 0;
        let rows;
        do {
            rows = await query(`SELECT id, ${columns.join(', ')} FROM ${table} WHERE id > ? ORDER BY id LIMIT ${BATCH}`, [id]);
            for (const row of rows) {
                for (const column of columns) for (const [end] of textOf(row[column]).matchAll(EVERY)) ends.add(end.toLowerCase());
                id = row.id;
            }
        } while (rows.length === BATCH);
    }
    return ends;
}

async function isUsed(query, photo) {
    for (const [table, columns] of Object.entries(USED_IN)) {
        const rows = await query(`SELECT id FROM ${table} WHERE ${columns.map((column) => `${column} LIKE ?`).join(' OR ')} LIMIT 1`, columns.map(() => `%${photo.end}%`));
        if (rows.length) return true;
    }
    return false;
}

// The size of the photo, null when it was written or put here in the last 7 days: photos that were just copied to this PC
// may be waiting for their database
async function sizeIfOld(photo, now) {
    const stat = await fs.promises.lstat(fileOf(photo));
    return now - Math.max(stat.mtimeMs, stat.birthtimeMs) > WAIT_MS ? stat.size : null;
}

// Throws when a folder or the database cannot be read: then nothing is known about any photo
async function scan(query) {
    const now = Date.now();
    const older = await olderPhotos(now);
    const ends = older.length ? await endsInUse(query) : new Set();
    const unused = older.filter((photo) => !ends.has(photo.end.toLowerCase()));
    // measured against the older photos and not against all of them: after a week with many visitors the new photos would
    // hide that the database knows none of the older ones
    if (unused.length * 2 > older.length) return { state: 'tooMany', count: unused.length, older: older.length, photos: [] };
    const photos = [];
    for (const photo of unused) {
        try {
            const size = await sizeIfOld(photo, now);
            if (size !== null) photos.push({ ...photo, size });
        } catch (error) {
            if (error.code === 'ENOENT') await mustBeFolder(folderOf(photo)); // only gone when its folder is still there
            else photos.push({ ...photo, size: 0 }); // it is there, only its size cannot be read
        }
    }
    if (!photos.length) return { state: 'none', count: 0, photos };
    const times = photos.map((photo) => photo.at).sort((a, b) => a - b);
    return {
        state: 'some', count: photos.length, bytes: photos.reduce((sum, photo) => sum + photo.size, 0),
        oldest: new Date(times[0]).toISOString(), newest: new Date(times[times.length - 1]).toISOString(), photos
    };
}

// For the page: numbers only, never a name
async function count(query) {
    try {
        const found = await scan(query);
        delete found.photos;
        return found;
    } catch (error) {
        console.error(`Photos that belong to no sign off could not be counted (${codeOf(error)})`);
        return { state: 'unknown' };
    }
}

// null when it is gone, 'kept' when it may not go any more, otherwise the code of the error. Throws when the database does not answer
async function removeOne(query, askAgain, photo) {
    if (await isUsed(query, photo)) return 'kept';
    try {
        await mustBeFolder(folderOf(photo));
        if (await sizeIfOld(photo, Date.now()) === null) return 'kept';
    } catch (error) {
        if (error.code !== 'ENOENT') return codeOf(error);
    }
    going.add(photo.name);
    try { return await setAsideAndDelete(askAgain, photo); } finally { going.delete(photo.name); }
}

// A record can name the photo right after the question about it. So the photo gets another name first, and the records are
// asked again. A record that was written before that is found, and the photo gets its own name back. A record that comes later
// finds no photo, the same as if it came a day later
async function setAsideAndDelete(askAgain, photo) {
    const file = fileOf(photo);
    const held = await rename(file, file + ASIDE);
    if (held) return held === 'ENOENT' && fs.existsSync(folderOf(photo)) ? null : held; // gone already, when its folder is there
    let outcome = 'kept';
    let back = null;
    try {
        if (!await isUsed(askAgain, photo)) outcome = await deletePhoto(file + ASIDE);
    } finally {
        if (outcome !== null) back = await rename(file + ASIDE, file); // when this fails too, the next count gives it its name back
    }
    return back || outcome;
}

async function removeNow(query, askAgain, shown, begin) {
    let found;
    try { found = await scan(query); } catch (error) {
        throw refuse(503, `It could not be checked which photos belong to a submission (${codeOf(error)}). Nothing was deleted. Try again later.`);
    }
    if (found.state === 'tooMany') throw refuse(409, 'More than half of the older photos belong to no submission now, so nothing was deleted. Close this window: the line on the page says why that can be.');
    if (!found.count) throw refuse(404, 'There are no such photos any more. Nothing was deleted.');
    if (found.count > shown) throw refuse(409, `There are ${found.count} such photos now, not ${shown}. Nothing was deleted. Close this window and look at the new number first.`);
    begin(found.count);
    // failed: could not be deleted (code says why), kept: in use now or changed lately, left: not tried any more (stopped says why)
    const result = { total: found.count, deleted: 0, failed: 0, code: null, kept: 0, left: 0, stopped: null };
    for (const [index, photo] of found.photos.entries()) {
        let outcome;
        try { outcome = await removeOne(query, askAgain, photo); } catch (error) {
            // without an answer about this photo nothing more may go
            result.left = found.count - index;
            result.stopped = codeOf(error);
            break;
        }
        if (outcome === null) result.deleted++;
        else if (outcome === 'kept') result.kept++;
        else { result.failed++; result.code = outcome; }
    }
    const why = [result.code, result.stopped].filter(Boolean).join(', ');
    console.log(`Photos that belong to no sign off: ${result.deleted} deleted, ${result.total - result.deleted} not deleted${why && ` (${why})`}`);
    return result;
}

let removing = false;

// shown: the number the administrator saw and agreed to. begin(count) runs right before the first photo goes. askAgain is the
// query for the last question about a photo: it should see the rows of a save that is still open too
async function remove(query, shown, begin = () => {}, askAgain = query) {
    if (removing) throw refuse(409, 'These photos are being deleted already. Wait until that has finished.');
    removing = true;
    try { return await removeNow(query, askAgain, shown, begin); } finally { removing = false; }
}

module.exports = { count, remove, USED_IN };
// <Jun Kai end>
