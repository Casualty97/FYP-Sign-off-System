// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Checks for photo file names and stored photo paths. The kiosk sends the name of the photo it saved, and that name
// was used as it came: a name like "../../backend/.env" pointed outside the uploads folder, so that file could be
// attached to the thank you email, put in a photo download or deleted when the record was deleted or expired.
const path = require('path');
const paths = require('./paths');

// A plain file name, or null: no folder part (/ or \), no "..", no drive letter or ":" and not empty.
function plainName(name) {
    if (typeof name !== 'string') return null;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 255 || /[\\/:\0]/.test(trimmed) || trimmed.includes('..')) return null;
    return trimmed;
}

// The full path of a stored upload ("photos/x.png", "processed/x.png") when it stays inside the uploads folder,
// otherwise null. It joins the same way as before, so every path that worked still gives the same file.
function insideUploads(relative, root = paths.UPLOADS) {
    if (typeof relative !== 'string' || !relative.trim()) return null;
    const base = path.resolve(root);
    const full = path.resolve(path.join(base, relative));
    return full.startsWith(base + path.sep) ? full : null;
}

// What the first bytes say a picture is. Its name and the label of the sender prove nothing: sharp, the library that reads the
// pictures, goes by the bytes too.
const isPngOrJpeg = (bytes) => /^(89504e470d0a1a0a|ffd8ff)/.test(bytes.toString('hex', 0, 8));
const isGif = (bytes) => /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6)); // what the server makes of a boomerang

// Each pass of a JPEG and each picture of a GIF takes time again. They all start with the same two bytes, which turn up by
// chance too, so the limits are far above what a photo (normally 1 to 14 passes) and a boomerang (up to 24 pictures) have
function tooManyParts(bytes) {
    if (bytes[0] === 0x89) return false; // a PNG has no parts
    const [start, most] = isGif(bytes) ? [Buffer.from('002c', 'hex'), 10000] : [Buffer.from('ffda', 'hex'), 200];
    let parts = 0;
    for (let at = bytes.indexOf(start); at >= 0; at = bytes.indexOf(start, at + 2)) if (++parts > most) return true;
    return false;
}

// one of the four kinds a Lost & Found report may bring, by its first bytes
const isPicture = (bytes) => isPngOrJpeg(bytes) || isGif(bytes) || (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP');

// The most MB that a picture of the visitor page may have. The page takes a photo file up to the size in Kiosk Settings and
// sends PNGs that it makes of it, and those can be larger than the file: 4.7 MB became 6.2 MB, so Submit refused a photo that
// the page had accepted. Twice the setting has room for all of them: 8.4 MB is the most that the page can make (1600 x 1600
// with every pixel random), and the setting is never below 5 (features/parameters/visitorPage.js).
const pageMadeMb = (rules) => 2 * (Number(rules.maxPhotoFileSizeMb) || 5);

module.exports = { plainName, insideUploads, isPngOrJpeg, isGif, isPicture, tooManyParts, pageMadeMb };
// <Jun Kai end>
