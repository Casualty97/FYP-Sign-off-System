// Owner: Role 3, Jun Kai.
// Which email was signed off from which device in the last 15 minutes. The thank you page asks for the visitor passport
// right after the sign off, so only that device gets the passport of that email (POST /visitor-passport in routes.js).
// Only a hash of the email and the address of the connection is kept, in memory. The hash needs a key that is made new at
// every start and is never written anywhere. After 15 minutes, or when the server stops, nothing is left.
// This is an extra: the sign off is saved before it. When a device cannot be remembered or looked up, the passport is not
// shown to anybody, and the visitor still gets the answer that the sign off is saved.
// <Jun Kai start>
const crypto = require('crypto');
const { plain } = require('../../core/requestAddress');
const { isOwnAddress } = require('../../core/localPc');

const KEPT_MS = 15 * 60 * 1000;
const key = crypto.randomBytes(32);
const recent = new Map(); // hash -> the timer that forgets it

function hashOf(req, email) {
    const address = plain(req.socket?.remoteAddress);
    // the PC has several addresses of its own, and a browser on it may take another one for the next request
    const text = JSON.stringify([isOwnAddress(address) ? 'this PC' : address, String(email).trim().toLowerCase()]);
    return crypto.createHmac('sha256', key).update(text).digest('base64');
}

function remember(req, email) {
    const hash = hashOf(req, email);
    clearTimeout(recent.get(hash));
    const timer = setTimeout(() => recent.delete(hash), KEPT_MS);
    timer.unref(); // a waiting timer does not keep the server from stopping
    recent.set(hash, timer);
}

let warned = false;
function attempt(step) {
    try {
        return step();
    } catch (error) {
        if (!warned) console.warn(`The device of a sign off could not be remembered (${error.message}), so the visitor passport is not shown there. The sign off itself is saved.`);
        warned = true;
        return false;
    }
}

// Mounted before the sign off route: remembers the email once the route says that the sign off is saved
function watch(req, res, next) {
    if (req.method !== 'POST') return next();
    const json = res.json;
    res.json = function (body) {
        attempt(() => { if (body?.success === true && body.data?.email) remember(req, body.data.email); });
        return json.call(this, body);
    };
    next();
}

const signedOffHere = (req, email) => attempt(() => recent.has(hashOf(req, email)));

module.exports = { watch, signedOffHere, KEPT_MS };
// <Jun Kai end>
