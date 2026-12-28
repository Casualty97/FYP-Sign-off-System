// Owner: Role 3, Jun Kai. Previous team: Preti (10), XY (Xuanyang) (8).
// ============================================================
// XY CHANGE SUMMARY (DONE BY XY)
// ============================================================
//
// 1. ADMIN-CONFIGURABLE TEMPORARY RETENTION
//    parametersConfigStore            - Read contentSettings from shared parameter config (DONE BY XY)
//    getTemporaryRetentionDays        - Use admin-configured retention days instead of hardcoded 7 days (DONE BY XY)
//    isExpired                        - Expire temporary feedback after configured number of days (DONE BY XY)
//    TEMPORARY_RETENTION_VALUES       - Support temporary, 7days and 7day legacy cleanup values (DONE BY XY)
//    LONGTERM_RETENTION_VALUES        - Preserve emails for longterm and indefinite consent records (DONE BY XY)
//    cleanupExpiredData logs          - Show configured temporary retention duration in cleanup logs (DONE BY XY)
//
// FIND COMMAND
//    rg -n "XY CHANGE SUMMARY|DONE BY XY" frontend backend
// ============================================================
//
// ============================================================
// DATARETENTIONCLEANUP.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
// 
// 1. IMPORTS & DEPENDENCIES
//    const db                             - Database module (DONE BY PRETI)
//    const fs                             - File system module (DONE BY PRETI)
//    const path                           - Path module (DONE BY PRETI)
//
// 2. CORE CLEANUP FUNCTIONS
//    function isExpired()                 - Calculate if data has expired (DONE BY PRETI), by the time that really passed (Jun Kai)
//    function deletePhotoFile()           - Delete photo files from filesystem (DONE BY PRETI), the path goes only when the file is gone (Jun Kai)
//    function cleanupExpiredData()        - Main cleanup function - removes expired emails and photos (DONE BY PRETI), one step after the other (Jun Kai)
//    function cleanupAuditLogs()          - Cleanup audit logs older than 1 year (DONE BY PRETI)
//
// 3. INITIALIZATION & SCHEDULING
//    function initializeCleanup()         - Initialize cleanup system with scheduled intervals (DONE BY PRETI)
//    function runManualCleanup()          - Manual cleanup function (DONE BY PRETI)
//
// 4. MODULE EXPORTS
//    module.exports                       - Export cleanup functions (DONE BY PRETI)
//
// ============================================================

// =================== 1. IMPORTS & DEPENDENCIES =================== 
const db = require('../../core/db');
const fs = require('fs');
const path = require('path');
const settingsFile = require('../../core/settingsFile').open('parametersConfig.json'); // <Jun Kai/> the number of days is in it
const { insideUploads, plainName } = require('../../core/photoFiles'); // <Jun Kai/> stored photo paths stay inside the uploads folder
const { deletePhoto, tryAgain } = require('./photoDelete'); // <Jun Kai/>
const { forgetVisits } = require('../trace/traceStore'); // <Jun Kai/>
const { comesBack, errorText } = require('../../core/dbErrors'); // <Jun Kai/>
const { untilAnswered, AGAIN_MS } = require('../../core/untilAnswered'); // <Jun Kai/>
const clockCheck = require('../../core/clockCheck'); // <Jun Kai/>

const TEMPORARY_RETENTION_VALUES = new Set(['temporary', '7days', '7day']);
const LONGTERM_RETENTION_VALUES = new Set(['longterm', 'indefinite']);
// <Jun Kai start>
const DAY_MS = 24 * 60 * 60 * 1000;
const hasDate = (value) => value !== null && !Number.isNaN(new Date(value).getTime());
// <Jun Kai end>

function getTemporaryRetentionDays() {
    // <Jun Kai start>
    // null: the settings file cannot be used now (damaged, held by another program, or removed while this server runs), or
    // the number of days in it is none.
    // The settings store answers with older settings or its built in 7 days then, and a visitor who was promised 30 days
    // would lose the photo after 7. The file is read only once here: it can become unreadable between two reads.
    const config = settingsFile.lastGood();
    if (!['ok', 'wrong', 'missing'].includes(settingsFile.state())) return null; // missing: a new kiosk
    if (settingsFile.wrong().some((place) => 'contentSettings.temporaryRetentionDays'.startsWith(place))) return null;
    // <Jun Kai end>
    const days = Number(config?.contentSettings?.temporaryRetentionDays);
    return Number.isFinite(days) && days > 0 ? Math.max(1, Math.round(days)) : 7; // <Jun Kai/> 0.4 typed into the file is a day, not "at once"
}

function isTemporaryRetention(retentionPeriod) {
    return TEMPORARY_RETENTION_VALUES.has(String(retentionPeriod || '').toLowerCase());
}

function getTemporaryRetentionLabel() {
    const days = getTemporaryRetentionDays();
    if (days === null) return 'not known now'; // <Jun Kai/>
    return `${days} ${days === 1 ? 'day' : 'days'}`;
}

// =================== 2. CORE CLEANUP FUNCTIONS =================== 
// Calculate if data has expired
function isExpired(createdAt, retentionPeriod, retentionDays, now) {
    const normalizedRetention = String(retentionPeriod || '').toLowerCase();

    if (LONGTERM_RETENTION_VALUES.has(normalizedRetention)) {
        return false;
    }

    if (isTemporaryRetention(normalizedRetention)) {
        // <Jun Kai start>
        // Both times are absolute, so the time zone of the PC does not matter. Without a usable date nobody knows how old it
        // is, and a photo deleted by mistake cannot be brought back: it never expires by itself.
        return hasDate(createdAt) && now - new Date(createdAt).getTime() >= retentionDays * DAY_MS;
        // <Jun Kai end>
    }

    return false;
}

// Delete photo files from filesystem
// <Jun Kai start>
const ask = (sql, params) => new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
});
const change = (sql, params) => new Promise((resolve, reject) => {
    db.run(sql, params, function (error) { if (error) reject(error); else resolve(this.changes); });
});

// The two photos of a sign off: the column of the path, the folder, and the place of the name in the metadata
const PHOTOS = [
    { column: 'photo_path', folder: 'photos', inMetadata: 'photoId' },
    { column: 'processed_photo_path', folder: 'processed', inMetadata: 'processedPhotoId' }
];

function metadataOf(feedback) {
    try { return JSON.parse(feedback.metadata) || {}; } catch { return {}; }
}

const isThere = (file) => fs.promises.lstat(file).then(() => true, (error) => error.code !== 'ENOENT');

// Whether another sign off that is not expired still shows this photo, for example because the form was sent twice
async function isShownElsewhere(id, file, isOver) {
    const name = `%${path.basename(file)}`;
    const others = await ask('SELECT data_retention, created_at FROM feedback WHERE id <> ? AND (photo_path LIKE ? OR processed_photo_path LIKE ?)', [id, name, name]);
    return !others.every(isOver);
}

// The path in the record is only cleared when the file is gone: deleted now, or not there any more. A file that cannot be
// deleted (another program has it open, for example) keeps its path, so the next run finds it there and tries again.
// An earlier version cleared the path in that case too: such a photo is still found by its name in the metadata.
async function deletePhotoFile(feedback, { column, folder, inMetadata }, isOver, result) {
    const stored = feedback[column];
    const name = stored || plainName(metadataOf(feedback)[inMetadata]);
    if (!name) return;
    const file = insideUploads(plainName(name) ? `${folder}/${plainName(name)}` : name);
    const wasThere = file && await isThere(file);
    if (!stored && !wasThere) return;
    if (wasThere && await isShownElsewhere(feedback.id, file, isOver)) return;
    const problem = file ? await deletePhoto(file) : 'outside the uploads folder';
    if (problem) {
        result.stuck.push({ id: feedback.id, problem });
        return;
    }
    // counted here: both servers can clean at the same moment, and only one of them finds the path still there
    result.photos += stored ? await change(`UPDATE feedback SET ${column} = NULL WHERE id = ? AND ${column} = ?`, [feedback.id, stored]) : 1;
}

// Clear encrypted email of a visitor whose sign offs are all expired. A long term one, or a temporary one that still has
// days left, keeps it. last_visit = last_visit: else MySQL sets it to now, and the archive would count this as a visit.
async function clearEmail(feedback, isOver, result) {
    const signOffs = await ask('SELECT data_retention, created_at FROM feedback WHERE user_id = ? AND is_active = 1', [feedback.user_id]);
    if (!signOffs.every(isOver)) return;
    result.emails += await change('UPDATE users SET email_encrypted = NULL, last_visit = last_visit WHERE id = ? AND email_encrypted IS NOT NULL', [feedback.user_id]);
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const idsOf = (rows) => {
    const ids = [...new Set(rows.map((row) => row.id))];
    return `Feedback id ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ` and ${ids.length - 10} more` : ''}`;
};

// What this run did, and what it could not do. The lines name no visitor and no file, because a file name holds the name
function printResult({ photos, emails, undated, stuck, failed, away, again }) {
    const cleared = [photos && count(photos, 'photo'), emails && count(emails, 'email address', 'email addresses')].filter(Boolean);
    if (cleared.length) console.log(`🧹 Retention cleanup: ${cleared.join(' and ')} of expired sign offs cleared`);
    // the photos that still stay were told when their record was deleted, and not again at every run
    if (again.deleted) console.log(`🧹 Retention cleanup: ${count(again.deleted, 'photo')} of deleted records, which could not be deleted before, ${again.deleted === 1 ? 'is' : 'are'} gone now`);
    if (again.left) console.debug(`🧹 Retention cleanup: ${count(again.left, 'photo')} of deleted records still cannot be deleted`);
    if (stuck.length) {
        const reasons = [...new Set(stuck.map((photo) => photo.problem))].join(', ');
        console.warn(`⚠️ Retention cleanup: ${count(stuck.length, 'photo')} could not be deleted (${reasons}). The path stays in the record and the next run tries again. ${idsOf(stuck)}`);
    }
    if (undated.length) console.warn(`⚠️ Retention cleanup: ${count(undated.length, 'temporary sign off')} ${undated.length === 1 ? 'has' : 'have'} no date, so nobody knows when ${undated.length === 1 ? 'it expires and it is' : 'they expire and they are'} never cleaned. ${idsOf(undated)}`);
    // a database that does not answer is told by db.js and System Health, not once more at every try
    if (failed.length) (away ? console.debug : console.error)(`❌ Retention cleanup: ${count(failed.length, 'step')} stopped with an error, the first one: ${failed[0]}. The next run tries again.`);
}

// Main cleanup function removes expired emails and photos
// Gives back the error when the database did not answer, so that the run of a start is done again (core/untilAnswered.js)
async function cleanupExpiredData() {
    const result = { photos: 0, emails: 0, undated: [], stuck: [], failed: [], away: null, again: { deleted: 0, left: 0 } };
    // a photo or an email that fails never keeps the others from being cleaned
    const step = async (work) => { try { await work(); } catch (error) { result.failed.push(error.message); if (comesBack(error)) result.away = error; } };

    await step(async () => {
        const days = getTemporaryRetentionDays(); // once per run, so the whole run goes by the same number
        if (days === null) {
            console.warn('⚠️ Retention cleanup: nothing was cleaned, because the number of days could not be read from the kiosk settings file (parametersConfig.json). The next run tries again.');
            return;
        }
        const now = Date.now();
        const isOver = (row) => isExpired(row.created_at, row.data_retention, days, now);

        // Query feedback entries with temporary retention. Legacy rows may still use 7days/7day.
        const rows = await ask(`
            SELECT f.id, f.user_id, f.metadata, f.photo_path, f.processed_photo_path, f.data_retention, f.created_at, u.email_encrypted
            FROM feedback f
            JOIN users u ON f.user_id = u.id
            WHERE LOWER(f.data_retention) IN ('temporary', '7days', '7day')
              AND f.is_active = 1
        `, []);
        result.undated = rows.filter((feedback) => !hasDate(feedback.created_at));
        const expired = rows.filter(isOver);
        console.debug(`🧹 Retention cleanup: ${count(rows.length, 'temporary sign off')} (kept ${count(days, 'day')}), ${expired.length} expired`);
        // the number that ties a sign off to its earlier tries (trace/visitNumbers.js) goes as well
        if (expired.length) await step(() => forgetVisits({ all: ask, run: change }, expired.map((feedback) => feedback.id)));
        for (const feedback of expired) {
            for (const photo of PHOTOS) await step(() => deletePhotoFile(feedback, photo, isOver, result));
            if (feedback.email_encrypted) await step(() => clearEmail(feedback, isOver, result));
        }
    });
    await step(async () => { result.again = await tryAgain(ask); }); // needs no number of days, so the settings file does not matter
    printResult(result);
    return result.away;
}
// <Jun Kai end>

// Cleanup audit logs older than 1 year
function cleanupAuditLogs(done = () => {}) { // <Jun Kai/> done(error): the database did not answer, so the run is done again
    console.debug('\n🗂️  ============================================');
    console.debug('   AUDIT LOG CLEANUP STARTED (1 YEAR RETENTION)');
    console.debug('   Time:', new Date().toLocaleString('en-SG', { timeZone: 'Asia/Singapore' }));
    console.debug('============================================');

    console.debug(`📅 Deleting audit logs older than 1 year (using MySQL NOW())`);

    // Count how many logs will be deleted using MySQL's native date functions
    const countQuery = `
        SELECT COUNT(*) as count
        FROM audit_logs
        WHERE created_at < DATE_SUB(NOW(), INTERVAL 1 YEAR)
    `;

    db.get(countQuery, [], (countErr, countResult) => {
        if (comesBack(countErr)) return done(countErr); // <Jun Kai/>
        if (countErr) {
            console.error('❌ Error counting audit logs:', countErr.message);
            return;
        }

        const logsToDelete = countResult ? countResult.count : 0;

        if (logsToDelete === 0) {
            console.debug('📋 No audit logs older than 1 year found');
            console.debug('============================================\n');
            return;
        }

        console.debug(`\n🗑️  Found ${logsToDelete} audit logs older than 1 year`);

        // Delete old audit logs using MySQL's native date calculation
        const deleteQuery = `
            DELETE FROM audit_logs
            WHERE created_at < DATE_SUB(NOW(), INTERVAL 1 YEAR)
        `;

        db.run(deleteQuery, [], function(deleteErr) {
            if (comesBack(deleteErr)) return done(deleteErr); // <Jun Kai/>
            if (deleteErr) {
                console.error('❌ Error deleting audit logs:', deleteErr.message);
                return;
            }

            console.log(`✅ Successfully deleted ${this.changes} audit log entries`);
            console.debug('============================================\n');
        });
    });
}

// =================== 3. INITIALIZATION & SCHEDULING =================== 
// Initialize cleanup system with scheduled intervals
function initializeCleanup() {
    console.debug('\n🚀 ============================================');
    console.debug('   DATA RETENTION CLEANUP SYSTEM');
    console.debug('============================================');
    console.debug('⏰ Cleanup Schedule:');
    console.debug(`   FEEDBACK (temporary retention: ${getTemporaryRetentionLabel()}):`);
    console.debug('     1. On server startup (in 5 seconds)');
    console.debug('     2. Every 6 hours while running');
    console.debug('   AUDIT LOGS (1-year retention):');
    console.debug('     1. On server startup (in 10 seconds)');
    console.debug('     2. Every 24 hours while running');
    console.debug('   3. Manual trigger via admin panel');
    console.debug('============================================\n');

    // <Jun Kai start> a run that meets a database that does not answer, or a clock that is not sure, is done again every minute
    const cleanFeedback = untilAnswered(cleanupExpiredData, AGAIN_MS, clockCheck.waitMs);
    const cleanAuditLogs = untilAnswered(() => new Promise((resolve) => { cleanupAuditLogs(resolve); }), AGAIN_MS, clockCheck.waitMs);
    // <Jun Kai end>

    // Run feedback cleanup 5 seconds after server starts
    setTimeout(() => {
        console.debug('🔄 Running initial feedback cleanup on server startup...');
        cleanFeedback();
    }, 5000);

    // Run audit log cleanup 10 seconds after server starts
    setTimeout(() => {
        console.debug('🔄 Running initial audit log cleanup on server startup...');
        cleanAuditLogs();
    }, 10000);

    // Run feedback cleanup every 6 hours
    setInterval(() => {
        console.debug('🔄 Running scheduled feedback cleanup (6-hour interval)...');
        cleanFeedback();
    }, 6 * 60 * 60 * 1000);

    // Run audit log cleanup every 24 hours
    setInterval(() => {
        console.debug('🔄 Running scheduled audit log cleanup (24-hour interval)...');
        cleanAuditLogs();
    }, 24 * 60 * 60 * 1000);
}

// Manual cleanup function triggered by admin
function runManualCleanup() {
    console.log('\n🔧 Manual cleanup triggered by admin');
    // <Jun Kai start> somebody waits for this run and is sent to the log, so a database that does not answer is told here
    const notDone = (error) => { if (error) console.error('❌ Manual cleanup: the database did not answer, so it could not be finished:', errorText(error)); };
    cleanupExpiredData().then(notDone);
    
    // Run audit log cleanup after feedback cleanup
    setTimeout(() => {
        cleanupAuditLogs(notDone);
    }, 2000);
    // <Jun Kai end>
}

// =================== 4. MODULE EXPORTS =================== 
module.exports = {
    initializeCleanup,
    runManualCleanup,
    cleanupExpiredData,
    cleanupAuditLogs
};
