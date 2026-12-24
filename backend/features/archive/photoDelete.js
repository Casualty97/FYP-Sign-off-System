// Owner: Role 3, Jun Kai.
// Deletes one photo file and says whether it is really gone. Used by the retention clean up and by the photos that belong
// to no sign off, because in both a photo that is still there must never be counted as deleted.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');

const TRIES = 3;
const WAIT_MS = 100;

// null when the file is gone: deleted now, or not there any more. Otherwise the code of the error, and the file may still
// be there. The code is all that is passed on, because the text of the error holds the path with the visitor's name.
async function deletePhoto(file) {
    for (let attempt = 1; ; attempt++) {
        let code;
        try { await fs.promises.unlink(file); return null; } catch (error) { code = error.code || 'unknown error'; }
        // when the whole folder is missing (a drive that is not connected), nobody knows whether the photo is gone
        if (code === 'ENOENT') return fs.existsSync(path.dirname(file)) ? null : code;
        if (attempt === TRIES) return code;
        // the other server may be deleting the same photo right now, or a virus scanner is reading it
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
}

module.exports = { deletePhoto };
// <Jun Kai end>
