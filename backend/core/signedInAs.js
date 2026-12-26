// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A browser holds one sign in for all its tabs. When a second tab signs in as somebody else, the first tab keeps showing the
// old name, but everything it asks for is done, and written into the Audit Logs, under the new one. So
//  - each answer to a signed in admin says whose sign in it was (X-Signed-In-As: id.role.name);
//  - a page that changes something says which account it was opened for (X-Page-Account: id). When that is another one,
//    nothing is done. Reading goes on, because the answer tells the page, and so does everything that needs no sign in:
//    signing in and out (a sign out always ends the sign in the browser holds) and a password reset.
// The status is 412, because 409 has a meaning of its own on several pages ("already a VIP", "an archive is running").
// The page half is frontend/admin/js/signedInAs.js. A request without the header (a script, a page of an older version) is
// served as before: this protects from a mix up and is no check of rights, those stay where they are.
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const NO_SIGN_IN = /^\/admin\/(login|logout-audit|password-reset)(\/|$)/i;
const word = (value) => encodeURIComponent(String(value).toWellFormed());

function watch(req, res, next) {
    const user = req.session && req.session.user;
    if (!user) return next();
    res.setHeader('X-Signed-In-As', `${user.id}.${word(user.role)}.${word(user.username)}`);
    const page = req.get('X-Page-Account');
    if (page === undefined || page === String(user.id) || READS.has(req.method) || NO_SIGN_IN.test(req.path)) return next();
    res.status(412).json({ success: false, error: `Nothing was changed: this browser is now signed in as ${user.username}.` });
}

module.exports = { watch };
// <Jun Kai end>
