// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// npm run db:rotate-key (database/rotate-encryption-key.js) writes backend/data/key-rotation/pending.key before it changes
// the database and removes it only after backend/.env holds the new key. A file that is still there means a run stopped
// half way: the database may already use the new key while the servers still start with the old one, so returning
// visitors are not matched and emails read as unreadable. The tool finishes the job when it is run again.
// Only the file's existence is checked here; the key in it is never read.
const fs = require('fs');
const path = require('path');

const PENDING_FILE = path.join(__dirname, '..', 'data', 'key-rotation', 'pending.key');
const MESSAGE = 'A key rotation did not finish. Stop the kiosk and run npm run db:rotate-key again to finish it.';

function unfinished(file = PENDING_FILE) {
    try {
        fs.statSync(file);
        return true;
    } catch (error) {
        return error.code !== 'ENOENT';
    }
}

module.exports = { unfinished, PENDING_FILE, MESSAGE };
// <Jun Kai end>
