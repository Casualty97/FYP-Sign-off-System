// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Saves a changed question. An answer only holds the id of its question, so new words in the same row would also stand
// above the answers that were given to the old ones. A new wording is therefore a new question with the same type and
// options, and the old one is turned off and keeps its answers, also when nobody has answered yet: a visitor can have the
// form open. Only when staff say that it is the same question in better words are the words of the row changed.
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

// done: { status, error } is a refusal, any other error comes from the database
function answerNo(res, done) {
    if (!done.status) console.error('❌ Error changing a question:', done);
    const { status = 500, error = done.commitUnknown ? 'It is not known whether this was saved. Load the page again to see.' : 'Database error: ' + done.message, now } = done;
    res.status(status).json({ success: false, error, now });
}

const ask = (from, kind, sql, params) => new Promise((resolve, reject) => {
    from[kind](sql, params, function (error, row) { if (error) reject(error); else resolve(kind === 'run' ? this : row); });
});

async function change(tx, id, body, text) {
    const row = await ask(tx, 'get', 'SELECT * FROM questions WHERE id = ? FOR UPDATE', [id]); // a second admin waits here
    const no = refusal(row, body.seen);
    if (no) throw no;
    if (body.options !== undefined || (body.question_type !== undefined && body.question_type !== row.question_type)) {
        throw { status: 400, error: 'The type and the options of a question cannot be changed. Add a new question instead.' };
    }
    const values = [text, body.display_order || 0, body.is_required ? 1 : 0, body.is_active ? 1 : 0];
    if (body.same_question === true || plain(text) === plain(row.question_text)) {
        await ask(tx, 'run', 'UPDATE questions SET question_text = ?, display_order = ?, is_required = ?, is_active = ? WHERE id = ?', [...values, row.id]);
        return { questionId: row.id, replaced: false, reworded: plain(text) !== plain(row.question_text) };
    }
    const { lastID } = await ask(tx, 'run', 'INSERT INTO questions (question_text, display_order, is_required, is_active, question_type) VALUES (?, ?, ?, ?, ?)', [...values, row.question_type]);
    await ask(tx, 'run', 'INSERT INTO question_options (question_id, option_label, display_order) SELECT ?, option_label, display_order FROM question_options WHERE question_id = ? ORDER BY id', [lastID, row.id]);
    await ask(tx, 'run', 'UPDATE questions SET is_active = 0 WHERE id = ?', [row.id]);
    return { questionId: lastID, replaced: true };
}

// PUT /questions/:id with { question_text, display_order, is_required, is_active, seen, same_question }
function save(req, res) {
    const body = req.body || {}, text = typeof body.question_text === 'string' ? body.question_text.trim() : '';
    if (!text) return answerNo(res, { status: 400, error: 'Question text is required' });
    db.withTransaction((tx, finish) => { change(tx, req.params.id, body, text).then((done) => finish(null, done), finish); }, (error, done) => {
        if (error) return answerNo(res, error);
        res.json({ success: true, message: done.replaced ? 'Saved as a new question, the old one is turned off' : 'Question updated successfully', changes: 1, ...done });
    });
}

// In front of Delete: an older page does not delete what somebody else has changed since
function sameAsSeen(req, res, next) {
    ask(db, 'get', 'SELECT * FROM questions WHERE id = ?', [req.params.id]).then((row) => {
        const no = refusal(row, (req.body || {}).seen);
        if (no) answerNo(res, no); else next();
    }).catch((error) => answerNo(res, error));
}

// The same look again where the question is really deleted, now with the row locked: a save or an answer can come in between
const untouched = (req, work) => (tx, finish) => {
    ask(tx, 'get', 'SELECT q.*, EXISTS (SELECT 1 FROM feedback_answers WHERE question_id = q.id) AS answered FROM questions q WHERE q.id = ? FOR UPDATE', [req.params.id]).then((row) => {
        const no = refusal(row, req.body.seen) || (row.answered ? { status: 409, error: 'A visitor has just answered it. Press Delete again to turn it off.' } : null);
        if (no) finish(no); else work(tx, finish);
    }).catch(finish);
};

module.exports = { save, sameAsSeen, untouched, answerNo };
// <Jun Kai end>
