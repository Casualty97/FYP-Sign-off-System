// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What a boomerang may cost the server. Making one keeps a thread busy for seconds. A server has four of them, and reading
// the files of every page needs them too, so with four boomerangs at once everybody else waited until they were done.
const sharp = require('sharp');
const { isPngOrJpeg, tooManyParts } = require('../../core/photoFiles');

const FRAME_PIXELS = 500000; // of one frame. The page sends 480 x 270 or 360 x 450, so this is three times what it needs
const AT_ONCE = 2;

// One frame as a PNG, turned the right way up. Only a real PNG or JPEG is given to sharp, whatever the sender called it
async function readFrame(bytes) {
    if (!isPngOrJpeg(bytes) || tooManyParts(bytes)) throw new Error('Boomerang frames must be PNG or JPEG images.');
    return sharp(bytes, { limitInputPixels: FRAME_PIXELS }).rotate().png().toBuffer();
}

let making = 0;
const line = []; // the ones that wait, the first one first

// Runs make() when it is its turn and gives its result. Waiting has no time limit: a visitor still gets their boomerang
async function inTurn(make) {
    if (making < AT_ONCE) making++;
    else await new Promise((start) => line.push(start));
    try {
        return await make();
    } finally {
        if (line.length) line.shift()(); // the next one takes over this place
        else making--;
    }
}

module.exports = { readFrame, inTurn };
// <Jun Kai end>
