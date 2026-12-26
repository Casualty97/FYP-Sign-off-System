// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The lists of the Feedback page and the Archived Feedback page: every submission with the visitor's answers.
//
// The answers of up to 1000 submissions come from one question. There used to be one question for each submission, so a
// list of 3700 asked the database 3700 times, and a database that went away in the middle gave a list whose rows said
// "No typed feedback" for answers that nobody had read. When any part cannot be read now, the page gets an error and the
// log one line.
const db = require('../../core/db');

const BLOCK = 1000; // submissions whose answers one question reads

// DATE_FORMAT gives the Singapore time as text, so every page shows the same time. The id keeps two submissions of one second in the same order on every load
const listSql = (archived) => `
    SELECT f.id, u.name, u.email_encrypted, u.visit_count AS visits, f.comment AS pledge, f.data_retention,
        f.photo_path, f.processed_photo_path,
        DATE_FORMAT(CONVERT_TZ(f.created_at, '+00:00', '+08:00'), '%Y-%m-%d %H:%i:%s') AS date${archived ? '' : ',\n        f.admin_notes'}
    FROM feedback f
    JOIN users u ON f.user_id = u.id
    WHERE f.is_active = 1 AND f.archive_status = ?
    ORDER BY f.created_at DESC, f.id`;

// The option that a choice answer names by its number. Only for an answer of digits alone and an option of that question,
// and not when an option is called just that, because the kiosk saves the words of the option
const CHOICE_JOIN = `LEFT JOIN question_options qo ON q.question_type = 'choice' AND fa.answer_value REGEXP '^[0-9]+$'
        AND qo.question_id = fa.question_id AND qo.id = fa.answer_value
        AND NOT EXISTS (SELECT 1 FROM question_options same WHERE same.question_id = fa.question_id AND same.option_label = fa.answer_value)`;

// Starts at the submission, so one without an answer gives a row too, and one that gives no row is gone from the database
const ANSWERS_SQL = `
    SELECT f.id AS feedback_id, q.id AS question_id, q.question_text, q.question_type, fa.answer_value, qo.option_label
    FROM feedback f
    LEFT JOIN feedback_answers fa ON fa.feedback_id = f.id
    LEFT JOIN questions q ON q.id = fa.question_id
    ${CHOICE_JOIN}
    WHERE f.id IN (?)
    ORDER BY f.id, q.display_order, fa.id`;

async function readList(archived) {
    const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
    const rows = await ask(listSql(archived), [archived ? 'archived' : 'not_archived']);
    const answers = new Map();
    for (let from = 0; from < rows.length; from += BLOCK) {
        for (const row of await ask(ANSWERS_SQL, [rows.slice(from, from + BLOCK).map((f) => f.id)])) {
            if (!answers.has(row.feedback_id)) answers.set(row.feedback_id, []);
            if (row.question_id === null) continue; // no answer, or the question was deleted since
            const { question_text, question_type, answer_value, option_label } = row;
            answers.get(row.feedback_id).push({ question_text, question_type, answer_value, option_label });
        }
    }
    // a submission that was deleted between the two questions is left out: its answers are gone, not empty
    return rows.filter((f) => answers.has(f.id)).map((f) => ({ ...f, question_answers: answers.get(f.id) }));
}

const list = (archived) => async (req, res) => {
    try {
        res.json({ success: true, feedback: await readList(archived) });
    } catch (error) {
        console.error(`❌ Error loading the ${archived ? 'archived feedback' : 'feedback'} list:`, error);
        res.status(500).json({ success: false, error: 'The database did not give the whole list' });
    }
};

module.exports = { list, CHOICE_JOIN };
// <Jun Kai end>
