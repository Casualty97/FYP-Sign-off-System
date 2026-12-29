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

// Until 26 December 2026 the kiosk page could send the rating of the visitor before. Migration 027 came after that repair, so
// its time in this database says from when a rating is sure. A kiosk page that was open during the update keeps its old
// script until it loads itself again, so one day more is not sure. Only a database that shows that it was new at 027 needs no
// such day: its first migration and its first account are at most ten minutes older, and no sign off came before. No clean
// up deletes that account, so a kiosk whose old sign offs are gone still shows that it was in use. Without it the day counts.
// On a kiosk in use a time of 027 before that repair (1798298141) comes from a wrong clock, and then no rating is sure.
const SURE_SQL = `
    SELECT CASE
        WHEN UNIX_TIMESTAMP(m.applied_at) - UNIX_TIMESTAMP((SELECT MIN(applied_at) FROM schema_migrations)) <= 600
            AND UNIX_TIMESTAMP(m.applied_at) - UNIX_TIMESTAMP((SELECT created_at FROM admin_users WHERE id = 1)) BETWEEN 0 AND 600
            AND NOT EXISTS (SELECT 1 FROM feedback WHERE created_at <= m.applied_at) THEN UNIX_TIMESTAMP(m.applied_at)
        WHEN UNIX_TIMESTAMP(m.applied_at) >= 1798298141 THEN UNIX_TIMESTAMP(m.applied_at) + 86400
        END AS sure_after
    FROM schema_migrations m
    WHERE m.name = '027_users_email_lookup_valid.sql'`;

// DATE_FORMAT gives the Singapore time as text, so every page shows the same time. The id keeps two submissions of one second in the same order on every load
// rating_sure compares two moments (UNIX_TIMESTAMP), so no time zone can move it. Without a time to compare with it is 0
const listSql = (archived) => `
    SELECT f.id, u.name, u.email_encrypted, u.visit_count AS visits, f.comment AS pledge, f.data_retention,
        f.photo_path, f.processed_photo_path, COALESCE(UNIX_TIMESTAMP(f.created_at) > ?, 0) AS rating_sure,
        DATE_FORMAT(CONVERT_TZ(f.created_at, '+00:00', '+08:00'), '%Y-%m-%d %H:%i:%s') AS date${archived ? '' : ',\n        f.admin_notes'}
    FROM feedback f
    JOIN users u ON f.user_id = u.id
    WHERE f.is_active = 1 AND f.archive_status = ?
    ORDER BY f.created_at DESC, f.id`;

// The option of that question whose number is the whole answer (LIKE compares every character), unless an option is called
// just that, because the kiosk saves the words of the option
const CHOICE_JOIN = `LEFT JOIN question_options qo ON q.question_type = 'choice' AND qo.question_id = fa.question_id AND fa.answer_value LIKE qo.id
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

const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];

// The one part that may fail without failing the list: every rating is then "not sure", which is true
async function sureAfter() {
    try {
        return (await ask(SURE_SQL))[0]?.sure_after ?? null;
    } catch (error) {
        console.warn('The time from which a rating is sure could not be read, so every rating shows as not sure:', error.message);
        return null;
    }
}

async function readList(archived) {
    const rows = await ask(listSql(archived), [await sureAfter(), archived ? 'archived' : 'not_archived']);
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
