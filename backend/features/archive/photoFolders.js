// Owner: Role 3, Jun Kai.
// Whether a folder of photos is the one that the photos were saved in. A kiosk that was moved or installed again without its photos, or
// one whose folder somebody renamed, gets a new empty folder from the server, and then every older photo looks as if somebody had
// deleted it. So an archive that deletes asks staff first when most photos of a folder are missing. The tests are in
// tests/unit/photosThatStay.test.js.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { AWAY, COLUMNS, placesOf, findPhoto, namedPhotos } = require('./photoPlace');

// Most: more than half of the photos, and at least so many. A few photos are missing on many kiosks, because somebody deleted them by hand
const AT_LEAST = 6;
const isMost = ({ gone, all }) => gone >= AT_LEAST && gone * 2 > all;
const MINUTE = 60 * 1000; // a photo is saved a moment before its record, and the time of a record has whole seconds
const lower = (name) => name.toLowerCase();

// When this folder was made, and the names of the files in it
async function readFolder(dir) {
    return { made: (await fs.promises.stat(dir)).birthtimeMs, names: new Set((await fs.promises.readdir(dir)).map(lower)) };
}

// A photo of this folder is looked up in the names, because the disk needs seconds to answer for each of 20,000. Any other place is asked
async function isThere(photo, dir, names) {
    const { places } = placesOf(photo), own = (place) => path.dirname(place) === dir;
    if (places.some((place) => own(place) && names.has(lower(path.basename(place))))) return true;
    return !places.every(own) && (await findPhoto(photo, 1)).state !== 'gone';
}

// The folders that may not be the right ones. missing: the photos that an archive should copy and that are surely not there
// ({ id, column, path, at }, at: the time of the record). lost: { folder, photos, gone, all, made } of each such folder. photos: how many
// of this archive are missing, gone and all: of the photos that all records name there. made: the folder is newer than photos of this
// archive, and most photos from before it are missing. It is null when most of all its photos are missing, whatever their time is.
// unread: the missing photos of a folder that does not show its files, so nobody knows whether they are missing
async function lostFolders(query, missing, read = readFolder) {
    const lost = [], unread = [];
    for (const [column, [, folder]] of Object.entries(COLUMNS)) {
        const mine = missing.filter((photo) => photo.column === column), dir = path.join(paths.UPLOADS, folder);
        if (!mine.length) continue;
        let made, names;
        try { ({ made, names } = await read(dir)); } catch (error) {
            unread.push(...mine.map(({ at, ...photo }) => ({ ...photo, why: error.code === 'ENOENT' ? AWAY : error.code || 'unknown error', folder })));
            continue;
        }
        const isOlder = (at) => made - new Date(at).getTime() > MINUTE;
        const every = { gone: 0, all: 0 }, older = { gone: 0, all: 0 };
        for await (const rows of namedPhotos(query, column)) {
            for (const row of rows) {
                const gone = !await isThere({ column, path: row.path }, dir, names);
                for (const count of isOlder(row.created_at) ? [every, older] : [every]) { count.all++; if (gone) count.gone++; }
            }
        }
        const isNew = isMost(older) && mine.some(({ at }) => isOlder(at));
        if (isNew || isMost(every)) lost.push({ folder, photos: mine.length, ...every, made: isNew ? new Date(made).toISOString() : null });
    }
    return { lost, unread };
}

const dayOf = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' });
// '' or the sentence for staff: what is missing, why that is strange, and what to do. The photos are copied, because the new folder can
// already hold newer ones, and they would go with it when somebody puts the old folder in its place
function lostText(lost) {
    if (!lost.length) return '';
    const one = lost.length === 1, add = (what) => lost.reduce((total, folder) => total + folder[what], 0), photos = add('photos'), sum = (what) => add(what).toLocaleString('en-US');
    const names = lost.map(({ folder }) => `uploads/${folder}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
    const strange = lost.every(({ made }) => made)
        ? `${one ? 'This folder was' : 'These folders were'} made new on ${[...new Set(lost.map(({ made }) => dayOf(made)))].join(' and ')}, after photos had been saved`
        : `Of all photos in the records, ${sum('gone')} of ${sum('all')} are missing there`;
    return `${photos === 1 ? '1 photo is' : `${photos.toLocaleString('en-US')} photos are`} not in the ${one ? 'folder' : 'folders'} ${names}. ${strange}, so the right ${one ? 'folder' : 'folders'} may be somewhere else. Copy the photos of the right ${one ? 'folder into this one' : 'folders into these'}, then check again.`;
}
// for the history and the tile of the automatic archive, which cannot ask
const CONFIRM = 'When the photos are really gone, confirm that in the window of Archive now.';

module.exports = { AT_LEAST, lostFolders, lostText, CONFIRM };
// <Jun Kai end>
