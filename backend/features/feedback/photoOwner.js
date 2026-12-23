// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A sign off names the photos it belongs to, and those photos are saved with it and mailed to the address in the form. The
// name comes from the request, so without a check anybody could name another visitor's photo and have it mailed to himself.
// A name is this visitor's when
//  - this browser's session made the file (uploadsGate.remember), or
//  - the file was written in the last hour and no sign off uses it yet. The kiosk page saves the raw and the framed photo
//    at the same moment, so a new browser gets two sessions, keeps only the last one, and one photo is in neither of its own.
// Any other name counts as no photo: the sign off itself is always saved.
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const uploadsGate = require('../../core/uploadsGate');

const FRESH_MS = 60 * 60 * 1000;
const FOLDERS = { photoId: 'photos', processedPhotoId: 'processed' };
const SAVED_NAME = /^[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/; // the names the two photo routes make, so never a path

const madeHere = (req, file) => Boolean(req.session && Array.isArray(req.session.ownUploads) && req.session.ownUploads.includes(file));

// Any sign off counts, an archived one too
const inUse = (db, file) => new Promise((resolve, reject) => {
    db.get('SELECT id FROM feedback WHERE photo_path = ? OR processed_photo_path = ? LIMIT 1', [file, file], (error, row) => (error ? reject(error) : resolve(Boolean(row))));
});

// The file time is read at once and not in the background: making a boomerang fills the queue for file work, and the sign
// off of another visitor would wait behind it (up to 9 seconds were measured with four at a time)
async function isNew(db, folder, name) {
    if (!SAVED_NAME.test(name)) return false;
    let written;
    try {
        written = fs.statSync(path.join(paths.UPLOADS, folder, name)).mtimeMs;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
    if (Math.abs(Date.now() - written) > FRESH_MS) return false;
    return !(await inUse(db, `${folder}/${name}`));
}

// Leaves the photo names in userData that are this visitor's and empties the others. The log never holds a name: a file
// name starts with the name of the visitor who made it
async function keepOwnPhotos(req, userData, db) {
    let refused = 0;
    for (const [key, folder] of Object.entries(FOLDERS)) {
        const name = userData[key];
        if (!name || madeHere(req, `${folder}/${name}`)) continue;
        let own = false;
        try {
            own = await isNew(db, folder, name);
        } catch (error) {
            // not known counts as not this visitor's: the sign off is kept without the photo, and nobody else's photo leaves
            console.error('A photo of a sign off could not be checked and was left out:', error.code || error.name);
        }
        if (own) {
            uploadsGate.remember(req, `${folder}/${name}`); // for a second try of the same sign off, when the first answer got lost
            continue;
        }
        userData[key] = null;
        refused++;
    }
    if (refused > 0) console.log(`Sign off without ${refused === 1 ? 'one photo' : 'its photos'}: the photo name was not accepted`);
}

module.exports = { keepOwnPhotos, FRESH_MS };
// <Jun Kai end>
