// Owner: Role 3, Jun Kai.
// The word that says why the email of a sign off did not go out (email/mailWhy.js), in submission_traces.email_why (migration 029).
// It has statements of its own, so a missing column or a slow write only costs the word, and never the row or the state of the email.
// <Jun Kai start>
const { wordOf } = require('../email/mailWhy');
const KEEP_SQL = 'UPDATE submission_traces SET email_why = ? WHERE feedback_id = ? AND received_at = ?';
const READ_SQL = 'SELECT id, email_why FROM submission_traces WHERE id IN (?)';

// only an email that failed, or one that was switched off after it was due, has a word. A feedback number can be given again after the table
// was emptied, and the row keeps what a new one does not write. So one without a word takes the old word away
const hasWord = ({ state, why }) => state === 'failed' || (state === 'none' && why === 'off');
const keep = (query, key, email) => (key.feedbackId && ['failed', 'none'].includes(email.state) ? query(KEEP_SQL, [hasWord(email) ? wordOf(email.why) : null, key.feedbackId, key.receivedAt]) : Promise.resolve());

// the words of these rows of submission_traces (id, email_state): a Map from the id to the word, or to null when it is not known. Before
// migration 029 no word is known. A read that failed is an error
async function read(run, rows) {
    const asked = rows.filter((row) => ['failed', 'none'].includes(row.email_state));
    if (!asked.length) return new Map();
    const found = await Promise.resolve(run(READ_SQL, [asked.map((row) => row.id)])).catch((error) => { if (error.code === 'ER_BAD_FIELD_ERROR') return []; throw error; });
    const words = new Map((found || []).map((row) => [row.id, wordOf(row.email_why)]));
    return new Map(asked.map((row) => [row.id, hasWord({ state: row.email_state, why: words.get(row.id) }) ? words.get(row.id) ?? null : null]));
}
module.exports = { keep, read, KEEP_SQL, READ_SQL };
// <Jun Kai end>
