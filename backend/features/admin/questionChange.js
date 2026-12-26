// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Saves a changed question. An answer only holds the id of its question, so new words in the same row would also stand
// above the answers that were given to the old ones. A changed wording is therefore a new question, with the type and the
// options of the old one, and the old one is turned off and keeps its answers. That also counts when nobody has answered
// yet: a visitor can have the form open at this moment. Only when staff say that it is the same question in better words
// are the words of the row changed.
// The page sends what it had read (seen), so an older page never takes back what somebody else changed.
const db = require('../../core/db');

const OLD_PAGE = 'This page is older than the last update of the kiosk, so nothing was changed. Load it again (F5), then make the change once more.';

const plain = (text) => String(text ?? '').replace(/\s+/g, ' ').trim(); // one more space or line break asks nothing else
const fieldsOf = (q) => ({ question_text: String(q.question_text ?? ''), display_order: Number(q.display_order) || 0, is_required: Boolean(q.is_required), is_active: Boolean(q.is_active) });

// Why the change is refused, or null. row: the question as it is saved now, seen: as the page had read it
function refusal(row, seen) {
    if (!row) return { status: 404, error: 'This question was deleted in the meantime, so nothing was saved.' };
    if (!seen || typeof seen !== 'object') return { status: 409, error: OLD_PAGE };
    const now = fieldsOf(row);
    if (JSON.stringify(now) === JSON.stringify(fieldsOf(seen))) return null;
    return { status: 409, error: 'This question was changed in the meantime, so nothing was saved.', now };
}

const answerWith = (res, { status, ...body }) => res.status(status).json({ success: false, ...body });

// tx.get and tx.run as promises. A run gives { lastID, changes }
const ask = (tx, kind, sql, params) => new Promise((resolve, reject) => {
    tx[kind](sql, params, function (error, row) { if (error) reject(error); else resolve(kind === 'run' ? this : row); });
});

async function change(tx, id, body, text) {
    const row = await ask(tx, 'get', 'SELECT * FROM questions WHERE id = ? FOR UPDATE', [id]); // a second admin waits here
    const no = refusal(row, body.seen);
    if (no) return no;
    if (body.options !== undefined || (body.question_type !== undefined && body.question_type !== row.question_type)) {
        return { status: 400, error: 'The type and the options of a question cannot be changed. Add a new question instead.' };
    }
    const values = [text, body.display_order || 0, body.is_required ? 1 : 0, body.is_active ? 1 : 0];
    if (body.same_question === true || plain(text) === plain(row.question_text)) {
        await ask(tx, 'run', 'UPDATE questions SET question_text = ?, display_order = ?, is_required = ?, is_active = ? WHERE id = ?', [...values, row.id]);
        return { questionId: row.id, replaced: false };
    }
    const { lastID } = await ask(tx, 'run', 'INSERT INTO questions (question_text, display_order, is_required, is_active, question_type) VALUES (?, ?, ?, ?, ?)', [...values, row.question_type]);
    await ask(tx, 'run', 'INSERT INTO question_options (question_id, option_label, display_order) SELECT ?, option_label, display_order FROM question_options WHERE question_id = ? ORDER BY id', [lastID, row.id]);
    await ask(tx, 'run', 'UPDATE questions SET is_active = 0 WHERE id = ?', [row.id]);
    return { questionId: lastID, replaced: true };
}

// PUT /questions/:id with { question_text, display_order, is_required, is_active, seen, same_question }
function save(req, res) {
    const body = req.body || {}, text = typeof body.question_text === 'string' ? body.question_text.trim() : '';
    if (!text) return answerWith(res, { status: 400, error: 'Question text is required' });
    db.withTransaction((tx, finish) => { change(tx, req.params.id, body, text).then((done) => finish(null, done), finish); }, (error, done) => {
        if (error) {
            console.error('❌ Error updating question:', error);
            return answerWith(res, { status: 500, error: 'Database error: ' + error.message });
        }
        if (done.status) return answerWith(res, done);
        res.json({ success: true, message: done.replaced ? 'Saved as a new question, the old one is turned off' : 'Question updated successfully', changes: 1, ...done });
    });
}

// In front of Delete: an older page does not delete what somebody else has changed since
function sameAsSeen(req, res, next) {
    db.get('SELECT * FROM questions WHERE id = ?', [req.params.id], (error, row) => {
        if (error) {
            console.error('❌ Error reading the question:', error);
            return answerWith(res, { status: 500, error: 'Database error: ' + error.message });
        }
        const no = refusal(row, (req.body || {}).seen);
        if (no) return answerWith(res, no);
        next();
    });
}

module.exports = { save, sameAsSeen };
// <Jun Kai end>
