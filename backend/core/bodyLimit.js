// Owner: Role 3, Jun Kai.
// How both web servers read the body of a request (JSON or a form). It is read before the route and the sign-in are
// known, so its size has to be limited by the address alone: 1 MB, and 50 MB only for the routes that get pictures as
// text. File uploads (multipart) are not read here, they have their own limits in backend/features/admin/routes.js.
// <Jun Kai start>
const express = require('express');
const { forLog } = require('./log');

const SMALL_BYTES = 1024 * 1024;
const LARGE_BYTES = 50 * 1024 * 1024;

// A page that starts sending pictures inside its JSON needs its route in this list.
const LARGE_ROUTES = [
    '/api/feedback/save-photo', // the photo of the visitor
    '/api/feedback/save-processed-photo', // the photo with its frame, or up to 24 pictures of a boomerang
    '/api/feedback/lost-found', // the photo of the item, and the feedback so far with the pictures above
    '/api/admin/parameters/tree-style-capture' // two pictures of the tree, 3840 by 1080
];

const TOO_LARGE_PICTURE = 'Upload is too large. Please retake the photo or use a smaller image. Limit: 50mb.';
const TOO_LARGE = 'This is too much to send at once. The limit is 1 MB.';
const UNREADABLE = 'The server could not read what was sent. Reload the page and try again.';

// Only errors of the readers below get here. The answer is a fixed text: the error itself holds what was sent and
// folders of the server.
function answerBodyError(err, req, res, next) {
    const status = Number(err && err.status);
    if (!(status >= 400 && status < 500)) return next(err);
    const address = forLog(req.path).replace(/(\/vips\/).+/i, '$1...'); // the name of a VIP is a part of the address
    console.warn(`⚠️ ${req.method} ${address}: the body was refused (${status}, ${err.type || 'not readable'})`);
    const tooLarge = err.limit === LARGE_BYTES ? TOO_LARGE_PICTURE : TOO_LARGE;
    res.status(status).json({ success: false, error: err.type === 'entity.too.large' ? tooLarge : UNREADABLE });
}

// Express finds the large routes itself, so capitals and a slash at the end count the same way as for the real route.
// A body that the first reader has read is skipped by the others.
function apply(app) {
    app.post(LARGE_ROUTES, express.json({ limit: LARGE_BYTES }));
    app.use(express.json({ limit: SMALL_BYTES }));
    app.use(express.urlencoded({ extended: true, limit: SMALL_BYTES }));
    app.use(answerBodyError);
}

module.exports = { apply, LARGE_ROUTES, SMALL_BYTES, LARGE_BYTES };
// <Jun Kai end>
