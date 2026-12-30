// Owner: Role 3, Jun Kai.
// Sign offs per day in Singapore, for the numbers and curves of the Dashboard. One rule for all of them: a sign off counts
// on the day it was made, also after its feedback was archived, and after it was deleted (deleted_record_counts holds how
// many of a day were). It is the rule of the kiosk's visitor number. Nothing here says that a person was in the centre.
// <Jun Kai start>
const db = require('../../core/db');

const DAY_MS = 86400000, SGT_MS = 8 * 3600000;
const HAS_PLEDGE = "comment IS NOT NULL AND TRIM(comment) != ''";
const LIVE = `SELECT DATE_FORMAT(CONVERT_TZ(created_at, '+00:00', '+08:00'), '%Y-%m-%d') AS day, COUNT(*) AS feedback, SUM(${HAS_PLEDGE}) AS pledges
    FROM feedback WHERE is_active = 1 AND created_at >= ? AND created_at < ? GROUP BY day`;
const DELETED = `SELECT DATE_FORMAT(record_day, '%Y-%m-%d') AS day, SUM(IF(kind = 'feedback', record_count, 0)) AS feedback, SUM(IF(kind = 'pledge', record_count, 0)) AS pledges
    FROM deleted_record_counts WHERE kind IN ('feedback', 'pledge') AND record_day >= ? AND record_day <= ? GROUP BY day`;

// The last days up to today, oldest first: { date, feedback, pledges }. One question reads both tables, so a sign off that
// is deleted at that moment counts once. It throws when the database does not answer: a day is never 0 for that
async function lastDays(days, now = Date.now()) {
    const today = Math.floor((now + SGT_MS) / DAY_MS) * DAY_MS;
    const list = Array.from({ length: days }, (_, i) => ({ date: new Date(today - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10), feedback: 0, pledges: 0 }));
    const bounds = [new Date(today - (days - 1) * DAY_MS - SGT_MS), new Date(today + DAY_MS - SGT_MS)];
    const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
    const rows = await ask(`${LIVE} UNION ALL ${DELETED}`, [...bounds, list[0].date, list.at(-1).date]).catch((error) => {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
        return ask(LIVE, bounds); // before migration 005 no record can be deleted, so none is missing
    });
    const byDate = new Map(list.map((day) => [day.date, day]));
    for (const row of rows) {
        const day = byDate.get(row.day);
        if (!day) continue;
        day.feedback += Number(row.feedback);
        day.pledges += Number(row.pledges);
    }
    return list;
}

// The two lines of a day under a curve: "Fri" and "Dec 26"
const label = (date) => [{ weekday: 'short' }, { month: 'short', day: 'numeric' }].map((part) => new Date(date).toLocaleDateString('en-US', { timeZone: 'UTC', ...part })).join('\n');

// How many of yesterday's were made up to this time of day, to compare today with. null when that cannot be said: the question
// failed, or feedback of yesterday was deleted, because of that only the day is kept and not the time
const SO_FAR = 'SELECT COUNT(*) AS n FROM feedback WHERE is_active = 1 AND created_at >= ? AND created_at < ?';
const GONE = "SELECT COALESCE(SUM(record_count), 0) FROM deleted_record_counts WHERE kind = 'feedback' AND record_day = ?";
async function yesterdayByNow(now = Date.now()) {
    const start = Math.floor((now + SGT_MS) / DAY_MS) * DAY_MS - DAY_MS, bounds = [new Date(start - SGT_MS), new Date(now - DAY_MS)];
    const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0][0];
    try {
        const row = await ask(`SELECT (${SO_FAR}) AS n, (${GONE}) AS gone`, [...bounds, new Date(start).toISOString().slice(0, 10)]).catch((error) => {
            if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
            return ask(SO_FAR, bounds);
        });
        return Number(row.gone || 0) > 0 ? null : Number(row.n);
    } catch (error) {
        console.error('⚠️ Could not count the sign offs of yesterday up to this time:', error.message);
        return null; // the numbers of today do not wait for a comparison
    }
}

// what the question gives, or null when it takes longer than this
async function inTime(question, ms) {
    let timer;
    const late = new Promise((done) => { timer = setTimeout(done, ms, null); });
    try { return await Promise.race([question, late]); } finally { clearTimeout(timer); }
}

// Today, this week from Monday on, and this month. Yesterday whole and up to this time of day, for which the others wait 1.5 s at most
async function totals(now = Date.now(), wait = 1500) {
    const list = await lastDays(31, now), today = list.at(-1);
    const sum = (days) => days.reduce((n, day) => n + day.feedback, 0);
    const sinceMonday = (new Date(today.date).getUTCDay() + 6) % 7 + 1;
    return { yesterday: list.at(-2).feedback, yesterdayByNow: await inTime(yesterdayByNow(now), wait), today: today.feedback, week: sum(list.slice(-sinceMonday)), month: sum(list.filter((day) => day.date.slice(0, 7) === today.date.slice(0, 7))) };
}

module.exports = { lastDays, totals, label };
// <Jun Kai end>
