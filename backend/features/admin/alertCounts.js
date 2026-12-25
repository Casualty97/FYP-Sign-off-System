// Owner: Role 3, Jun Kai.
// The numbers behind the alerts of the Dashboard. The database counts all of them, so a busy week is compared with the
// whole week before it. (The alerts used to read the newest 800 answers, which ended in the middle of last week from about
// 27 visitors a day on, so nearly every topic seemed to grow.) The alerts themselves are in routes.js.
// <Jun Kai start>
const db = require('../../core/db');
const { formatPledgeRow } = require('../pledgeboard/routes');

const DAY_MS = 86400000, SGT_MS = 8 * 3600000;
const HAS_PLEDGE = "f.comment IS NOT NULL AND TRIM(f.comment) != ''";
// Each different text once, with how often it was written and how many of those are not archived. Weeks begin on Monday
const TEXTS = (text, from, more) => `SELECT ANY_VALUE(${text}) AS text, f.created_at >= ? AS thisWeek, COUNT(*) AS n, SUM(f.archive_status = 'not_archived') AS open
    FROM ${from} WHERE f.is_active = 1 AND f.created_at >= ? AND ${more} GROUP BY thisWeek, MD5(${text})`;

// { today: { feedback, pledges, photos }, texts: [{ text, thisWeek, n, open }], waiting }. It throws when a question fails
async function read(now = Date.now()) {
    const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
    const today = Math.floor((now + SGT_MS) / DAY_MS) * DAY_MS, monday = today - (new Date(today).getUTCDay() + 6) % 7 * DAY_MS;
    const start = (day) => new Date(day - SGT_MS); // midnight in Singapore
    const [day] = await ask(`SELECT COUNT(*) AS feedback, SUM(${HAS_PLEDGE}) AS pledges, SUM(f.photo_path IS NOT NULL OR f.processed_photo_path IS NOT NULL) AS photos
        FROM feedback f WHERE f.is_active = 1 AND f.created_at >= ?`, [start(today)]);
    const weeks = [start(monday), start(monday - 7 * DAY_MS)];
    const texts = [...await ask(TEXTS('f.comment', 'feedback f', HAS_PLEDGE), weeks),
        ...await ask(TEXTS('fa.answer_value', 'feedback f JOIN feedback_answers fa ON fa.feedback_id = f.id', "fa.answer_value IS NOT NULL AND TRIM(fa.answer_value) != ''"), weeks)];
    // The Pledgeboard decides which pledge waits, however old it is. One that is marked as approved never does
    const maybe = await ask(`SELECT f.comment AS pledge, f.metadata FROM feedback f WHERE f.is_active = 1 AND f.archive_status = 'not_archived'
        AND ${HAS_PLEDGE} AND (f.metadata IS NULL OR f.metadata NOT LIKE '%"pledgeStatus":"approved"%')`, []);
    return {
        today: { feedback: Number(day.feedback), pledges: Number(day.pledges), photos: Number(day.photos) },
        texts: texts.map(({ text, thisWeek, n, open }) => ({ text, thisWeek: Number(thisWeek) === 1, n: Number(n), open: Number(open) })),
        waiting: maybe.filter((row) => formatPledgeRow(row).moderation_status === 'pending').length
    };
}

module.exports = { read };
// <Jun Kai end>
