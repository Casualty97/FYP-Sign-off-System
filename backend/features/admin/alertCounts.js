// Owner: Role 3, Jun Kai.
// The numbers behind the alerts of the Dashboard. The database counts all of them, so a busy week is compared with the
// whole week before it. (The alerts used to read the newest 800 answers, which ended in the middle of last week from about
// 27 visitors a day on, so nearly every topic seemed to grow.) The alerts themselves are in routes.js.
// <Jun Kai start>
const db = require('../../core/db');
const { formatPledgeRow } = require('../pledgeboard/routes');

const DAY_MS = 86400000, SGT_MS = 8 * 3600000;
const HAS_PLEDGE = "f.comment IS NOT NULL AND TRIM(f.comment) != ''";
// Each different answer to a question once, with how often it was written and how many of those are not archived. Weeks begin
// on Monday. A pledge is no answer: it says nothing about the visit
const TEXTS = `SELECT ANY_VALUE(fa.answer_value) AS text, ANY_VALUE(q.question_text) AS question, f.created_at >= ? AS thisWeek, COUNT(*) AS n, SUM(f.archive_status = 'not_archived') AS open
    FROM feedback f JOIN feedback_answers fa ON fa.feedback_id = f.id LEFT JOIN questions q ON q.id = fa.question_id
    WHERE f.is_active = 1 AND f.created_at >= ? AND fa.answer_value IS NOT NULL AND TRIM(fa.answer_value) != '' GROUP BY thisWeek, fa.question_id, MD5(fa.answer_value)`;

// { today: { feedback, pledges, photos }, texts: [{ text, question, thisWeek, n, open }], waiting }. It throws when a question fails
async function read(now = Date.now()) {
    const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
    const today = Math.floor((now + SGT_MS) / DAY_MS) * DAY_MS, monday = today - (new Date(today).getUTCDay() + 6) % 7 * DAY_MS;
    const start = (day) => new Date(day - SGT_MS); // midnight in Singapore
    const [day] = await ask(`SELECT COUNT(*) AS feedback, SUM(${HAS_PLEDGE}) AS pledges, SUM(f.photo_path IS NOT NULL OR f.processed_photo_path IS NOT NULL) AS photos
        FROM feedback f WHERE f.is_active = 1 AND f.created_at >= ?`, [start(today)]);
    const texts = await ask(TEXTS, [start(monday), start(monday - 7 * DAY_MS)]);
    // The Pledgeboard decides which pledge waits, however old it is. One that is marked as approved never does
    const maybe = await ask(`SELECT f.comment AS pledge, f.metadata FROM feedback f WHERE f.is_active = 1 AND f.archive_status = 'not_archived'
        AND ${HAS_PLEDGE} AND (f.metadata IS NULL OR f.metadata NOT LIKE '%"pledgeStatus":"approved"%')`, []);
    return {
        today: { feedback: Number(day.feedback), pledges: Number(day.pledges), photos: Number(day.photos) },
        texts: texts.map(({ text, question, thisWeek, n, open }) => ({ text, question, thisWeek: Number(thisWeek) === 1, n: Number(n), open: Number(open) })),
        waiting: maybe.filter((row) => formatPledgeRow(row).moderation_status === 'pending').length
    };
}

module.exports = { read };
// <Jun Kai end>
