// Owner: Role 3, Jun Kai.
// Before a sign off is deleted on Feedback or Archived Feedback: which archive files can still hold it, or an earlier one of
// the same visitor? Such a file stays as it is, with the name, the email, the pledge and the photos in it. Nobody opens the zips
// for this question: it goes by the dates, so the answer is "can be in", never "is in". A file counts when the archive took
// sign offs from the time of the first visit of these visitors, and when the file is there now. On a drive that is not
// connected, or that gives no answer, it is not known.
// Not covered: a visitor whose record was deleted with an archive and who came again later has a new record, with a new first visit.
// The tests are in tests/unit/keptCopies.test.js.
// <Jun Kai start>
const path = require('path');
const folderTest = require('./folderTest');
const { LEFT } = require('./leftFiles');

const ACTIVE = ['running', 'deleting', 'cleaning'];
const FIRST = 'SELECT MIN(LEAST(f.created_at, COALESCE(u.created_at, f.created_at))) AS first_at FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE';
const FILES = `SELECT folder, file_name, status, file_state FROM visitor_archives
    WHERE feedback_before > ? AND folder IS NOT NULL AND file_name IS NOT NULL AND (file_state IN ('present', '${LEFT}') OR status IN (?))`;

// which: { ids } or { before }, a day in Singapore as in the deletion by date. Gives { known, unknown }: the folders of the
// files, one for each file
async function find(query, { ids, before }) {
    const [{ first_at: first }] = ids ? await query(`${FIRST} f.id IN (?)`, [ids])
        : await query(`${FIRST} f.archive_status = 'archived' AND f.is_active = 1 AND f.created_at < CONVERT_TZ(?, '+08:00', '+00:00')`, [before]);
    if (!first) return { known: [], unknown: [] };
    const rows = await query(FILES, [first, ACTIVE]);
    const finished = rows.filter((row) => row.file_state === 'present');
    const there = await folderTest.filesThere(finished.map((row) => path.join(row.folder, row.file_name)));
    const known = [], unknown = rows.filter((row) => !finished.includes(row)).map((row) => row.folder); // being written now, or perhaps left over
    for (const [i, { folder }] of finished.entries()) {
        if (there[i]) known.push(folder);
        // no such file in a folder that is there: somebody deleted it. Without the folder it can be on a drive in a drawer
        else if (there[i] === null || !await folderTest.folderThere(folder).catch(() => false)) unknown.push(folder);
    }
    return { known, unknown };
}

function foldersText(folders) {
    const names = [...new Set(folders)];
    if (names.length < 3) return names.join(' and ');
    return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more ${names.length === 3 ? 'folder' : 'folders'}`;
}

// The sentence for the question, or '' when no archive file can hold it. withFolders: only a system administrator sees the
// page with the archive files, so another one gets the name of that page
function sentence({ known, unknown }, { many = false, withFolders = false } = {}) {
    const who = many ? 'these visitors' : 'this visitor';
    const files = (list, more = '') => `${list.length}${more} archive ${list.length === 1 ? 'file' : 'files'} ${withFolders ? `in ${foldersText(list)}` : 'of the Visitor Data Archive page'}`;
    return [
        known.length && `T${who.slice(1)} can also be in ${files(known)}, and nothing is deleted there.`,
        unknown.length && `It could not be checked whether ${who} ${many ? 'are' : 'is'} also in ${files(unknown, known.length ? ' more' : '')}.`
    ].filter(Boolean).join(' ');
}

module.exports = { find, sentence };
// <Jun Kai end>
