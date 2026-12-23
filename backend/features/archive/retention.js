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
//    function isExpired()                 - Calculate if data has expired based on Singapore timezone (DONE BY PRETI)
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
const { insideUploads, plainName } = require('../../core/photoFiles'); // <Jun Kai/> stored photo paths stay inside the uploads folder
const { deletePhoto } = require('./photoDelete'); // <Jun Kai/>
const parametersConfigStore = require('../parameters/store');

const TEMPORARY_RETENTION_VALUES = new Set(['temporary', '7days', '7day']);
const LONGTERM_RETENTION_VALUES = new Set(['longterm', 'indefinite']);

function getTemporaryRetentionDays() {
    const config = parametersConfigStore.readParametersConfig();
    const days = Number(config.contentSettings?.temporaryRetentionDays);
    return Number.isFinite(days) && days > 0 ? Math.round(days) : 7;
}

function isTemporaryRetention(retentionPeriod) {
    return TEMPORARY_RETENTION_VALUES.has(String(retentionPeriod || '').toLowerCase());
}

function getTemporaryRetentionLabel() {
    const days = getTemporaryRetentionDays();
    return `${days} ${days === 1 ? 'day' : 'days'}`;
}

// =================== 2. CORE CLEANUP FUNCTIONS =================== 
// Calculate if data has expired based on Singapore timezone
function isExpired(createdAt, retentionPeriod, feedbackId) {
    const normalizedRetention = String(retentionPeriod || '').toLowerCase();

    if (LONGTERM_RETENTION_VALUES.has(normalizedRetention)) {
        return false;
    }

    if (isTemporaryRetention(normalizedRetention)) {
        const retentionDays = getTemporaryRetentionDays();
        const created = new Date(createdAt);

        // Current time in Singapore timezone (UTC+8)
        const now = new Date();
        const singaporeOffset = 8 * 60; // minutes
        const localOffset = now.getTimezoneOffset();
        const singaporeTime = new Date(
            now.getTime() + (singaporeOffset + localOffset) * 60000
        );

        // Calculate days difference
        const daysDifference = Math.floor(
            (singaporeTime - created) / (1000 * 60 * 60 * 24)
        );

        console.debug(
            `📅 Checking: ID ${feedbackId ?? 'N/A'}, ` +
            `Created: ${created.toLocaleDateString()}, Days old: ${daysDifference}, Retention: ${retentionDays} days`
        );

        return daysDifference >= retentionDays;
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

// The two photos of a sign off, each with its own column and its own folder
const PHOTOS = [{ column: 'photo_path', folder: 'photos' }, { column: 'processed_photo_path', folder: 'processed' }];

// The path in the record is only cleared when the file is gone: deleted now, or not there any more. A file that cannot be
// deleted (another program has it open, for example) keeps its path, so the next run finds it there and tries again.
async function deletePhotoFile(feedback, { column, folder }, result) {
    const stored = feedback[column];
    if (!stored) return;
    const file = insideUploads(plainName(stored) ? `${folder}/${plainName(stored)}` : stored);
    const problem = file ? await deletePhoto(file) : 'outside the uploads folder';
    if (problem) {
        result.stuck.push({ id: feedback.id, problem });
        return;
    }
    // counted here: both servers can clean at the same moment, and only one of them finds the path still there
    result.photos += await change(`UPDATE feedback SET ${column} = NULL WHERE id = ? AND ${column} = ?`, [feedback.id, stored]);
}

// Clear encrypted email for user with no longterm feedback
async function clearEmail(feedback, result) {
    const [longterm] = await ask(`
        SELECT COUNT(*) AS count
        FROM feedback
        WHERE user_id = ?
          AND LOWER(data_retention) IN ('longterm', 'indefinite')
          AND is_active = 1
    `, [feedback.user_id]);
    if (longterm.count > 0) return;
    result.emails += await change('UPDATE users SET email_encrypted = NULL WHERE id = ? AND email_encrypted IS NOT NULL', [feedback.user_id]);
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What this run did, and what it could not do. The lines name no visitor and no file, because a file name holds the name
function printResult({ photos, emails, stuck, failed }) {
    const cleared = [photos && count(photos, 'photo'), emails && count(emails, 'email address', 'email addresses')].filter(Boolean);
    if (cleared.length) console.log(`🧹 Retention cleanup: ${cleared.join(' and ')} of expired sign offs cleared`);
    if (stuck.length) {
        const ids = [...new Set(stuck.map((photo) => photo.id))];
        const reasons = [...new Set(stuck.map((photo) => photo.problem))].join(', ');
        console.warn(`⚠️ Retention cleanup: ${count(stuck.length, 'photo')} could not be deleted (${reasons}). The path stays in the record and the next run tries again. Feedback id ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ' and more' : ''}`);
    }
    if (failed.length) console.error(`❌ Retention cleanup: ${count(failed.length, 'step')} stopped with an error, the first one: ${failed[0]}. The next run tries again.`);
}

// Main cleanup function removes expired emails and photos
async function cleanupExpiredData() {
    const result = { photos: 0, emails: 0, stuck: [], failed: [] };
    // a photo or an email that fails never keeps the others from being cleaned
    const step = async (work) => { try { await work(); } catch (error) { result.failed.push(error.message); } };

    await step(async () => {
        // Query feedback entries with temporary retention. Legacy rows may still use 7days/7day.
        const rows = await ask(`
            SELECT f.id, f.user_id, f.photo_path, f.processed_photo_path, f.data_retention, f.created_at, u.email_encrypted
            FROM feedback f
            JOIN users u ON f.user_id = u.id
            WHERE LOWER(f.data_retention) IN ('temporary', '7days', '7day')
              AND f.is_active = 1
        `, []);
        const expired = rows.filter((feedback) => isExpired(feedback.created_at, feedback.data_retention, feedback.id));
        console.debug(`🧹 Retention cleanup: ${count(rows.length, 'temporary sign off')} (kept ${getTemporaryRetentionLabel()}), ${expired.length} expired`);
        for (const feedback of expired) {
            for (const photo of PHOTOS) await step(() => deletePhotoFile(feedback, photo, result));
            if (feedback.email_encrypted) await step(() => clearEmail(feedback, result));
        }
    });
    printResult(result);
}
// <Jun Kai end>

// Cleanup audit logs older than 1 year
function cleanupAuditLogs() {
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

    // Run feedback cleanup 5 seconds after server starts
    setTimeout(() => {
        console.debug('🔄 Running initial feedback cleanup on server startup...');
        cleanupExpiredData();
    }, 5000);

    // Run audit log cleanup 10 seconds after server starts
    setTimeout(() => {
        console.debug('🔄 Running initial audit log cleanup on server startup...');
        cleanupAuditLogs();
    }, 10000);

    // Run feedback cleanup every 6 hours
    setInterval(() => {
        console.debug('🔄 Running scheduled feedback cleanup (6-hour interval)...');
        cleanupExpiredData();
    }, 6 * 60 * 60 * 1000);

    // Run audit log cleanup every 24 hours
    setInterval(() => {
        console.debug('🔄 Running scheduled audit log cleanup (24-hour interval)...');
        cleanupAuditLogs();
    }, 24 * 60 * 60 * 1000);
}

// Manual cleanup function triggered by admin
function runManualCleanup() {
    console.log('\n🔧 Manual cleanup triggered by admin');
    cleanupExpiredData();
    
    // Run audit log cleanup after feedback cleanup
    setTimeout(() => {
        cleanupAuditLogs();
    }, 2000);
}

// =================== 4. MODULE EXPORTS =================== 
module.exports = {
    initializeCleanup,
    runManualCleanup,
    cleanupExpiredData,
    cleanupAuditLogs
};
