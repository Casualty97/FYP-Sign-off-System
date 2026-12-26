// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Pictures that staff upload for the kiosk (leaf, gold leaf, backgrounds, photo frames). They are written straight into the
// folder that the pages read and the lists show. A picture that cannot be written whole, or whose setting cannot be saved,
// must not stay there: an empty file stood in the list of leaf pictures and could be chosen for the whole tree.
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const paths = require('../../core/paths');
const parametersConfigStore = require('../parameters/store');

// Deletes a picture, and only one below the folder of the pictures
function drop(file) {
    const full = path.resolve(file);
    if (!full.startsWith(path.resolve(paths.ASSETS) + path.sep)) return;
    try { fs.unlinkSync(full); } catch { /* it was not made, or another program has it open */ }
}

// A disk storage of multer that waits until the picture is really on the disk and removes one that it could not write whole
function pictureStorage(options) {
    const storage = multer.diskStorage({ ...options, flush: true });
    const write = storage._handleFile;
    storage._handleFile = function (req, file, done) {
        write.call(this, req, file, (error, info) => {
            if (error && file.path) drop(file.path);
            done(error, info);
        });
    };
    return storage;
}

// Saves the settings that name the new picture. When that fails nothing names it, so it is removed again
function saveWithPicture(config, picture) {
    let saved = false;
    try { saved = parametersConfigStore.writeParametersConfig(config); } finally { if (!saved) drop(picture.path); }
    return saved;
}

// an empty file from an upload that failed before is no picture to choose
const hasContent = (...file) => { try { return fs.statSync(path.join(...file)).size > 0; } catch { return false; } };

// The sentence for staff when an upload was refused. An error of Windows is a code such as ENOSPC, any other one is a sentence
function whyRefused(error) {
    if (error.code === 'ENOSPC') return 'The file could not be saved, because the disk is full.';
    return error.syscall ? 'The file could not be saved, because Windows did not allow it. Try again in a minute.' : error.message;
}

module.exports = { pictureStorage, saveWithPicture, hasContent, whyRefused };
// <Jun Kai end>
