// Owner: Role 3, Jun Kai.
// The archive update of Kiosk Settings: which sign offs move from Feedback to Archived Feedback, and the move. The daily automatic archive
// and the button "Run archive update now" (admin/routes.js) use the same rule. The button says first what moves, and moves only that.
// No record is deleted here, and no route moves one back. The tests are in tests/unit/archiveUpdate.test.js.
// <Jun Kai start>
const db = require('../../core/db');
const settingsFile = require('../../core/settingsFile').open('parametersConfig.json');
const store = require('../parameters/store');
const { patient } = require('./runLock');

const AT_ONCE = 1000; // ids in one statement
const refuse = (message, status = 409, more = {}) => Object.assign(new Error(message), { status, ...more });
const ask = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows))));
const iso = (time) => (time === undefined ? null : new Date(time).toISOString());
const chunks = (list) => Array.from({ length: Math.ceil(list.length / AT_ONCE) }, (_, i) => list.slice(i * AT_ONCE, (i + 1) * AT_ONCE));

// The saved settings. While they cannot be read, or one of them cannot be used, other ones stand in their place: 3 months for a saved
// year would empty the Feedback page. So nothing moves then
function savedRule(normalize) {
    const config = store.readParametersConfig();
    if (['damaged', 'unreadable', 'gone'].includes(settingsFile.state()) || settingsFile.wrong().some((place) => `${place}.`.startsWith('archiveSettings.'))) {
        throw refuse(`No record was moved, because the archive settings are not sure. ${store.readNote().problem}`);
    }
    try {
        const saved = normalize(config.archiveSettings || {});
        return { archiveAfterDays: saved.archiveAfterDays || 90, keepRecentFeedbackCount: saved.keepRecentFeedbackCount || 0, automatic: saved.autoArchiveEnabled === true };
    } catch (error) { throw refuse(`No record was moved, because a saved archive setting cannot be used. ${error.message}.`); }
}

// Which records of Feedback move by this rule. "Keep the latest" 10: the newest 10 stay, however old they are, and all others move. Without
// that number the age decides, by the clock of MySQL. A record without a usable date stays, because nobody knows how old it is
async function whatMoves({ archiveAfterDays, keepRecentFeedbackCount }) {
    const rows = (await ask(`SELECT id, created_at, created_at < DATE_SUB(NOW(), INTERVAL ${archiveAfterDays} DAY) AS is_old FROM feedback
        WHERE is_active = 1 AND archive_status = 'not_archived' ORDER BY created_at DESC, id DESC`))
        .map(({ id, created_at, is_old }) => ({ id, at: created_at === null ? NaN : new Date(created_at).getTime(), old: Number(is_old) === 1 }));
    const dated = rows.filter(({ at }) => !Number.isNaN(at));
    const moves = keepRecentFeedbackCount > 0 ? dated.slice(keepRecentFeedbackCount) : dated.filter(({ old }) => old);
    return {
        ids: moves.map(({ id }) => id),
        facts: { moving: moves.length, from: iso(moves.at(-1)?.at), to: iso(moves[0]?.at), archiveAfterDays, keepRecentFeedbackCount },
        staying: rows.length - moves.length, younger: moves.filter(({ old }) => !old).length
    };
}

// What the window says before anything happens
async function look(normalize) {
    const rule = savedRule(normalize), { facts, staying, younger } = await whatMoves(rule);
    return { ...facts, staying, younger, automatic: rule.automatic };
}

// Moves these records in one transaction, or none of them. When the commit gets no answer, the database is asked what became of it
async function move(ids, exact) {
    try {
        return await new Promise((resolve, reject) => {
            db.withTransaction(async (tx, finish) => {
                try {
                    let moved = 0;
                    for (const part of chunks(ids)) {
                        moved += await new Promise((ok, fail) => tx.run("UPDATE feedback SET archive_status = 'archived' WHERE id IN (?) AND is_active = 1 AND archive_status = 'not_archived'", [part],
                            function (error) { if (error) fail(error); else ok(this.changes); }));
                    }
                    if (exact && moved !== ids.length) throw countAgain(); // one of them was deleted or moved since it was counted
                    finish(null, moved);
                } catch (error) { finish(error); }
            }, (error, moved) => (error ? reject(error) : resolve(moved)));
        });
    } catch (error) {
        if (!error.commitUnknown) throw error;
        // 15 seconds in all, however many records it were
        const there = await patient(async () => {
            let count = 0;
            for (const part of chunks(ids)) count += Number((await ask("SELECT COUNT(*) AS n FROM feedback WHERE id IN (?) AND archive_status = 'archived'", [part]))[0].n);
            return count;
        }, 15 * 1000, 500).catch(() => NaN);
        if (there === ids.length) return there;
        throw refuse('It is not known whether the records moved, because the database did not answer. Look at Archived Feedback before you run it again.', 503);
    }
}

const countAgain = () => refuse('No record was moved, because the records or the settings changed since they were counted.', 409, { changed: true });

// By hand. shown: what the window said (the facts of look), and only exactly that moves
async function runByHand(normalize, shown) {
    if (!shown || typeof shown !== 'object') throw refuse('This page is older than the last update of the kiosk, so no record was moved. Load it again (F5), then press the button once more.', 400);
    const { ids, facts, staying } = await whatMoves(savedRule(normalize));
    if (Object.keys(facts).some((name) => shown[name] !== facts[name])) throw countAgain();
    return { archivedNow: ids.length ? await move(ids, true) : 0, staying };
}

// The daily automatic archive: nobody agreed to a number, so it moves what the rule says at this moment
async function runByItself(normalize) {
    const rule = savedRule(normalize), { ids } = await whatMoves(rule);
    return { ...rule, archivedNow: ids.length ? await move(ids, false) : 0 };
}

module.exports = { look, runByHand, runByItself };
// <Jun Kai end>
