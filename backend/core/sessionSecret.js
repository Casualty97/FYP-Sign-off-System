// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The admin and kiosk servers sign their session cookies with SESSION_SECRET. Without one in backend/.env they used
// a fixed string that is in the public repository, so anyone could sign a cookie that the servers would accept.
// ensure() fills process.env.SESSION_SECRET instead: from backend/data/session-secret (not in git), made with a new
// random value the first time. Both servers start together (startAll.js), so the file is created with the "wx" flag
// and the loser of a race reads the winner's value, and both servers end up with the same secret.
// The password reset hashes (features/passwordReset/tokens.js) read the same variable.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '..', 'data', 'session-secret');
const MIN_LENGTH = 32;

function readSecret(file) {
    const value = fs.readFileSync(file, 'utf8').trim();
    return value.length >= MIN_LENGTH ? value : null;
}

function ensure({ env = process.env, file = FILE, random = () => crypto.randomBytes(32).toString('hex') } = {}) {
    if (env.SESSION_SECRET) {
        // still used (changing it would sign everyone out), but a short typed one is easy to guess; never print it
        if (env.SESSION_SECRET.length < MIN_LENGTH) console.warn(`⚠️  SESSION_SECRET is shorter than ${MIN_LENGTH} characters, so session cookies are easier to forge. Set a long random value in backend/.env.`);
        return 'env';
    }
    try {
        const saved = readSecret(file);
        if (saved) {
            env.SESSION_SECRET = saved;
            return 'file';
        }
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`⚠️  Could not read ${file}: ${error.message}`);
    }
    const value = random();
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${value}\n`, { flag: 'wx', mode: 0o600 });
        env.SESSION_SECRET = value;
        return 'new';
    } catch (error) {
        try {
            if (error.code === 'EEXIST') {
                // the other server may have created the file and not written it yet: wait up to 2 s for its value
                let saved = readSecret(file);
                for (let i = 0; !saved && i < 20; i++) {
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
                    saved = readSecret(file);
                }
                // still empty or cut short (a crash while it was written): replaced, then read back
                if (!saved) {
                    fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
                    saved = readSecret(file);
                }
                if (saved) {
                    env.SESSION_SECRET = saved;
                    return 'file';
                }
            }
        } catch (retryError) {
            error = retryError;
        }
        // still never the public string: this run gets its own value, so sign ins only last until the next restart
        console.warn(`⚠️  Could not save a session secret (${error.message}); sign ins end when this server restarts.`);
        env.SESSION_SECRET = value;
        return 'memory';
    }
}

module.exports = { ensure, FILE };
// <Jun Kai end>
