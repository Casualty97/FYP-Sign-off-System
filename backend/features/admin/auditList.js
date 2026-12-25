// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The audit log as the Audit Logs page and the Dashboard read it. The page used to load the newest 10,000 entries and to
// search, sort and count those, so with more in the log an older entry was never found and "Oldest first" was not the
// oldest. Now the database filters, sorts and counts the whole log, and the page gets the 50 entries it shows.
//
// GET /api/admin/audit-logs?limit&offset&order=desc|asc&search&action&user&target&ip&from&to   (from and to: Singapore days)
// With list=1 (the page) the answer also has: all, the entries in the whole log; days, how many entries each day on this
// page has under these filters; dayBefore, the day of the entry just before this page; users, the names for the filter;
// and upTo, the newest entry of this moment. The page sends upTo along when it turns a page, so an entry that is written
// meanwhile does not push the last entry of one page onto the next.
const db = require('../../core/db');
const { auditKind } = require('../maintenance/evidence');
const { auditSentence } = require('../../../frontend/admin/js/audit');

const SCAN = 5000; // entries one question of the search reads
const NEWEST = 2147483647; // the largest id the table can have

// Which actions each choice of the Action filter holds. An action can be in two of them: DELETE_ARCHIVE_SELECTED is a delete
// and is about the archive. The words of a new action (ADD_, EDIT_, DOWNLOAD_) put it in its group without a change here.
const setting = (action) => auditKind(action) === 'setting';
const ACTIONS = {
    LOGIN: (a) => /LOGIN/.test(a),
    LOGOUT: (a) => /LOGOUT/.test(a),
    DELETE: (a) => /DELETE|EXPIRE|CLEANUP/.test(a),
    ADD: (a) => /ADD_|^SAVE_|^CREATE_|^RESTORE_|UPLOADED/.test(a),
    EDIT: (a) => /EDIT_|UPDATE|^RENAME_|^VIEW_LAYOUT_/.test(a) || (setting(a) && !ACTIONS.ADD(a) && !ACTIONS.DELETE(a)),
    DOWNLOAD: (a) => /DOWNLOAD|EXPORT/.test(a) && !/UNLOCK/.test(a), // DATA_EXPORT_UNLOCKED is a password, not a file
    VIEW: (a) => /^VIEW_|DECRYPT/.test(a) && !/^VIEW_LAYOUT_/.test(a), // VIEW_LAYOUT_HEALTH is a changed page layout
    ARCHIVE: (a) => /ARCHIVE/.test(a) && !/NOT_ARCHIVED/.test(a)
};
const actionsOf = (group, names) => names.filter((name) => ACTIONS[group](name));

const ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const wrong = (message) => Object.assign(new Error(message), { status: 400 });

function wholeNumber(value, otherwise, least, most) {
    const number = parseInt(value, 10);
    return Number.isNaN(number) ? otherwise : Math.min(most, Math.max(least, number));
}
const text = (value) => (typeof value === 'string' ? value.trim() : '');
// midnight in Singapore at the start of a day, or of the day after it
function dayStart(value, after = 0) {
    const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00+08:00`) : NaN;
    if (Number.isNaN(at)) throw wrong('That date is not a day of the calendar');
    return new Date(at + after * 86400000);
}
const dayOf = (at) => new Date(at + 8 * 3600000).toISOString().slice(0, 10);

// The filters as one condition. Everything a person typed goes along as a value, and INSTR and LEFT know no wildcards
async function condition(query, upTo) {
    const parts = ['id <= ?'], values = [upTo];
    const add = (sql, ...more) => { parts.push(sql); values.push(...more); };
    if (text(query.action)) {
        if (!Object.hasOwn(ACTIONS, query.action)) throw wrong('That action is not on the list');
        const names = actionsOf(query.action, (await ask('SELECT DISTINCT action FROM audit_logs', [])).map((row) => row.action));
        if (names.length) add('action IN (?)', names); else add('FALSE');
    }
    if (text(query.user)) add('admin_username = ?', query.user);
    const target = text(query.target);
    if (target) add('(target_type = ? OR LEFT(target_type, CHAR_LENGTH(?)) = ?)', target, `${target}:`, `${target}:`); // "visitor_archive:settings" too
    if (text(query.ip)) add('INSTR(ip_address, ?) > 0', text(query.ip));
    if (text(query.from)) add('created_at >= ?', dayStart(query.from));
    if (text(query.to)) add('created_at < ?', dayStart(query.to, 1));
    return { sql: parts.join(' AND '), values, any: parts.length > 1 };
}

// The time as text, as a page in English shows it: "26/12/2026, 5:49:07 pm" and "12/26/2026, 5:49:07 PM"
const CLOCKS = ['en-SG', 'en-US'].map((locale) => new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Singapore', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }));
const plain = (value) => String(value).toLowerCase().replace(/\s/g, ' '); // some clocks write a narrow space before "pm"
// What the page shows of an entry, and its target. Not the browser: no row shows it, and "143" is in "Chrome/143" too
function holds(entry, word) {
    const columns = [entry.admin_username, entry.action, entry.target_type, entry.target_id, entry.ip_address, auditSentence(entry).text];
    return columns.some((value) => value !== null && value !== undefined && plain(value).includes(word))
        || (entry.created_at && CLOCKS.some((clock) => plain(clock.format(entry.created_at)).includes(word)));
}

// The typed search also looks in the sentence that the page writes for an entry ("signed in"), which no column holds. So
// it reads every entry the other filters leave, a block at a time, and keeps only the number and the time of a match.
// It stops when nobody waits for the answer any more: a search that is typed on sends the next one.
async function search(where, word, down, left) {
    const found = [];
    for (let after = 0; ;) {
        const block = await ask(`SELECT id, admin_username, action, target_type, target_id, ip_address, created_at
            FROM audit_logs WHERE ${where.sql} AND id > ? ORDER BY id LIMIT ${SCAN}`, [...where.values, after]);
        if (left()) return null;
        for (const entry of block) if (holds(entry, word)) found.push({ id: entry.id, at: entry.created_at ? entry.created_at.getTime() : 0 });
        if (block.length < SCAN) break;
        after = block.at(-1).id;
    }
    return found.sort((a, b) => (down ? b.at - a.at || b.id - a.id : a.at - b.at || a.id - b.id));
}

async function readLog(query, left) {
    const limit = wholeNumber(query.limit, 100, 1, 10000), offset = wholeNumber(query.offset, 0, 0, NEWEST);
    if (query.order && !['asc', 'desc'].includes(query.order)) throw wrong('The order is asc or desc');
    const down = query.order !== 'asc', way = down ? 'DESC' : 'ASC';
    const [{ everything, newest }] = await ask('SELECT COUNT(*) AS everything, MAX(id) AS newest FROM audit_logs WHERE id <= ?', [wholeNumber(query.upTo, NEWEST, 0, NEWEST)]);
    const where = await condition(query, newest || 0);
    const skip = Math.max(0, offset - 1), take = limit + (offset - skip); // one more in front, for the day before this page
    const word = plain(text(query.search));
    let rows, total, found = null;
    if (word) {
        found = await search(where, word, down, left);
        if (!found) return null;
        total = found.length;
        const ids = found.slice(skip, skip + take).map((entry) => entry.id);
        const byId = new Map((ids.length ? await ask('SELECT * FROM audit_logs WHERE id IN (?)', [ids]) : []).map((row) => [row.id, row]));
        rows = ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
    } else {
        // by id too: a delete can start and end in the same second
        rows = await ask(`SELECT * FROM audit_logs WHERE ${where.sql} ORDER BY created_at ${way}, id ${way} LIMIT ? OFFSET ?`, [...where.values, take, skip]);
        total = where.any ? (await ask(`SELECT COUNT(*) AS total FROM audit_logs WHERE ${where.sql}`, where.values))[0].total : everything;
    }
    const before = offset > skip ? rows.shift() : null;
    const answer = { success: true, logs: rows, total, limit, offset };
    if (query.list !== '1') return answer;

    const times = rows.filter((row) => row.created_at).map((row) => row.created_at.getTime());
    const days = {};
    if (times.length) {
        const first = dayStart(dayOf(Math.min(...times))), end = dayStart(dayOf(Math.max(...times)), 1);
        if (found) for (const { at } of found) { if (at >= first && at < end) days[dayOf(at)] = (days[dayOf(at)] || 0) + 1; }
        else for (const row of await ask(`SELECT DATE_FORMAT(CONVERT_TZ(created_at, '+00:00', '+08:00'), '%Y-%m-%d') AS day, COUNT(*) AS entries
            FROM audit_logs WHERE ${where.sql} AND created_at >= ? AND created_at < ? GROUP BY day`, [...where.values, first, end])) days[row.day] = row.entries;
    }
    const users = (await ask('SELECT DISTINCT admin_username AS name FROM audit_logs', [])).map((row) => row.name).filter(Boolean).sort();
    return { ...answer, all: everything, upTo: newest || 0, days, dayBefore: before && before.created_at ? dayOf(before.created_at.getTime()) : null, users };
}

async function handler(req, res) {
    let gone = false;
    res.on('close', () => { gone = true; });
    try {
        const answer = await readLog(req.query, () => gone);
        if (answer) res.json(answer);
    } catch (error) {
        if (error.status === 400) return res.status(400).json({ success: false, error: error.message });
        console.error('❌ Error fetching audit logs:', error);
        res.status(500).json({ success: false, error: 'The database did not give the audit log' });
    }
}

module.exports = { handler, actionsOf, GROUPS: Object.keys(ACTIONS) };
// <Jun Kai end>
