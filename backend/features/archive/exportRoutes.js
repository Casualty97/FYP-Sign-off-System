// Owner: Role 3, Jun Kai. Previous team: Preti (24).
// ============================================================
// DATAEXPORTROUTES.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
// 
// 1. IMPORTS & CONFIGURATION
//    const express                    - Express framework (DONE BY PRETI)
//    const router                     - Router instance (DONE BY PRETI)
//    const auth                       - Authentication module (DONE BY PRETI)
//    const db                         - Database module (DONE BY PRETI)
//    const fs                         - File system module (DONE BY PRETI)
//    const path                       - Path module (DONE BY PRETI)
//    const archiver                   - ZIP archive library (DONE BY PRETI)
//
// 2. MIDDLEWARE FUNCTIONS
//    function requireDataExportUnlocked() - Check if data export session is unlocked (DONE BY PRETI)
//
// 3. SESSION UNLOCK ROUTES
//    router.post('/unlock'            - Verify password and unlock data export for 30 minutes (DONE BY PRETI)
//
// 4. FEEDBACK EXPORT ROUTES
//    router.get('/feedback/full'      - Export all feedback data (CSV) (DONE BY PRETI)
//    router.get('/feedback/not-archived' - Export not_archived feedback data (CSV) (DONE BY PRETI)
//    router.get('/feedback/archived'  - Export archived feedback data (CSV) (DONE BY PRETI)
//
// 5. PHOTO EXPORT ROUTES
//    router.get('/photos/all'         - Export all photos as ZIP (DONE BY PRETI)
//    router.get('/photos/not-archived' - Export not_archived photos as ZIP (DONE BY PRETI)
//    router.get('/photos/archived'    - Export archived photos as ZIP (DONE BY PRETI)
//
// 6. AUDIT LOG EXPORT ROUTES
//    router.get('/audit-log'          - Export audit logs as CSV (DONE BY PRETI)
//
// 7. HELPER FUNCTIONS - EMAIL DECRYPTION
//    function decryptEmailsInFeedback() - Decrypt all encrypted emails in feedback array (DONE BY PRETI)
//
// 8. HELPER FUNCTIONS - DATA RETRIEVAL
//    function getFeedbackData()       - Get feedback data with archive filter (DONE BY PRETI)
//
// 9. HELPER FUNCTIONS - EXCEL GENERATION
//    async function generateFeedbackExcel() - Generate Excel/CSV file from feedback data (DONE BY PRETI)
//
// 10. HELPER FUNCTIONS - PHOTO EXPORT
//     async function exportPhotos()   - Export photos as ZIP archive (DONE BY PRETI)
//
// 11. UTILITY FUNCTIONS
//     function getTimestamp()         - Get current timestamp for filenames (DONE BY PRETI)
//
// 12. MODULE EXPORTS
//     module.exports = router         - Export router (DONE BY PRETI)
//
// ============================================================

const express = require('express');
const router = express.Router();
const auth = require('../../core/auth');
const { toCsv, listToCsv } = require('../../core/csv'); // <Jun Kai/> 0 is kept, dates in Singapore time, no formulas, opens right in Excel
const db = require('../../core/db');
const { logAudit, watchDownload } = require('../../core/audit'); // <Jun Kai/> the row waits on this PC while the database is down
const { pipeline, Readable } = require('stream'); // <Jun Kai/>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const loginLimit = require('../../core/loginLimit'); // <Jun Kai/> tells a wrong password from one that nobody could check
const requestLimit = require('../../core/requestLimit'); // <Jun Kai/> request limits per address
const { toSgtDay, toSgtDateTime } = require('./visitorSchedule'); // <Jun Kai/> the day and the time in Singapore
const { insideUploads } = require('../../core/photoFiles'); // <Jun Kai/> stored photo paths stay inside the uploads folder
const { createZipArchive } = require('../../core/zip');
// <Jun Kai start>
const { formatPledgeRow } = require('../pledgeboard/routes'); // the status of a pledge as the pledge board shows it
const { isFeedbackFlagged } = require('../analysis/flagged'); // the check that Pulse and the tree use
const { pdfText, widthOf } = require('./pdfText');
const { topicsOf, appendAndWait } = require('./visitorWriter');
// <Jun Kai end>

const { readPledgeTopics } = require('../pledgeboard/topics'); // <Jun Kai/>
const parametersConfigStore = require('../parameters/store'); // <Jun Kai/> the campaign goal of the school impact report

// ==================== 2. MIDDLEWARE FUNCTIONS ====================

// Check if data export is unlocked in session
function requireDataExportUnlocked(req, res, next) {
    console.debug('🔍 Data Export Middleware Check:');
    console.debug('   - Session exists:', !!req.session);
    console.debug('   - Session.user exists:', !!req.session?.user);
    console.debug('   - User role:', req.session?.user?.role);
    console.debug('   - Export unlocked:', req.session?.data_export_unlocked);
    console.debug('   - Unlock time:', req.session?.data_export_unlock_time);
    
    if (!req.session || !req.session.user) {
        console.debug('❌ Authentication failed: No session or user');
        return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }
    
    // Check if user has system_admin role
    if (req.session.user.role !== 'system_admin') {
        console.debug('❌ Authorization failed: User role is', req.session.user.role);
        return res.status(403).json({ error: 'System Administrator privileges required' });
    }
    
    // Check session unlock (with 30 min timeout)
    if (req.session.data_export_unlocked) {
        const unlockTime = new Date(req.session.data_export_unlock_time);
        const now = new Date();
        const minutesPassed = (now - unlockTime) / (1000 * 60);
        
        console.debug('   - Minutes since unlock:', minutesPassed.toFixed(2));
        
        if (minutesPassed < 30) {
            console.debug('✅ Data export access granted');
            return next();
        }
        
        console.debug('❌ Session expired:', minutesPassed.toFixed(2), 'minutes passed');
    } else {
        console.debug('❌ Data export not unlocked');
    }
    
    return res.status(401).json({ error: 'Data export session expired. Please unlock again.' });
}

// ==================== 3. SESSION UNLOCK ROUTES ====================


// POST /api/admin/data-export/unlock
// Verify password and unlock data export for 30 minutes
// <Jun Kai start> signed-in admins only, and the password of the signed-in admin. Without a sign-in this route was a
// password check for any account that anyone could try without the limit of the sign-in
router.post('/unlock', auth.requireAuth, requestLimit.passwordChecks, async (req, res) => {
    const { password } = req.body;
    const username = req.session.user.username;
// <Jun Kai end>
    
    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }
    
    try {
        // Verify credentials
        auth.loginUser(username, password, (err, user) => {
            if (loginLimit.notChecked(err, res)) return; // <Jun Kai/>
            if (err) {
                console.log('❌ Login failed for data export:', username, err.message);
                logAudit('DATA_EXPORT_UNLOCK_FAILED', username, null, null, req);
                return res.status(401).json({ error: 'Invalid password' });
            }
            
            console.debug('✅ Login successful for data export:', username, 'Role:', user.role);
            
            if (user.role !== 'system_admin') {
                logAudit('DATA_EXPORT_UNLOCK_DENIED', username, null, null, req);
                return res.status(403).json({ error: 'System Administrator privileges required' });
            }
            
            // Set session flags session should exist from express-session middleware
            if (!req.session) {
                console.error('❌ Session not available! Check express-session middleware configuration');
                return res.status(500).json({ error: 'Server configuration error: sessions not available' });
            }
            
            req.session.data_export_unlocked = true;
            req.session.data_export_unlock_time = new Date().toISOString();
            
            // Explicitly save session before responding
            req.session.save((saveErr) => {
                if (saveErr) {
                    console.error('❌ Failed to save session:', saveErr);
                    return res.status(500).json({ error: 'Failed to save session' });
                }
                
                console.debug('✅ Data export unlocked for:', username);
                console.debug('✅ Session saved successfully');
                logAudit('DATA_EXPORT_UNLOCKED', username, null, null, req);
                
                res.json({
                    success: true,
                    message: 'Data export unlocked for 30 minutes',
                    expiresIn: 30
                });
            });
        });
    } catch (error) {
        console.error('Error unlocking data export:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==================== 4. FEEDBACK EXPORT ROUTES ====================

// <Jun Kai start> the line of a download when it starts, and a second one when the whole file did not go out
function noteDownload(action, username, req, res) {
    logAudit(action, username, 'data_export', null, req);
    watchDownload(req, res, action, username, 'data_export');
}

// A big file goes in small pieces: Windows takes a text of any size at once, and then nobody sees that the browser left half way
function sendFile(res, body) {
    const whole = Buffer.from(body);
    if (whole.length <= 65536) return res.send(body);
    res.set({ 'Content-Type': res.get('Content-Type'), 'Content-Length': String(whole.length) }); // set() adds the charset, as send() did
    const pieces = Array.from({ length: Math.ceil(whole.length / 65536) }, (_, n) => whole.subarray(n * 65536, (n + 1) * 65536));
    pipeline(Readable.from(pieces), res, () => {}); // watchDownload writes the line of a cut
}
// <Jun Kai end>

// GET /api/admin/data-export/feedback/full
// Export all feedback (no archive filter) with DECRYPTED emails
router.get('/feedback/full', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_FEEDBACK_FULL', username, req, res); // <Jun Kai/>
    
    try {
        const data = await getFeedbackData(null);
        
        // DECRYPT EMAILS before generating Excel
        data.feedback = decryptEmailsInFeedback(data.feedback);
        
        const xlsx = await generateFeedbackExcel(data, 'Full Feedback Export');
        
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=feedback_full_' + getTimestamp() + '.csv');
        sendFile(res, xlsx); // <Jun Kai/>
        
        console.log(`✅ Exported ${data.feedback.length} records with decrypted emails`);
    } catch (error) {
        console.error('Error exporting full feedback:', error);
        res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// GET /api/admin/data-export/feedback/not-archived
// Export not_archived feedback only with DECRYPTED emails
router.get('/feedback/not-archived', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_FEEDBACK_NOT_ARCHIVED', username, req, res); // <Jun Kai/>
    
    try {
        const data = await getFeedbackData('not_archived');
        
        // DECRYPT EMAILS before generating Excel
        data.feedback = decryptEmailsInFeedback(data.feedback);
        
        const xlsx = await generateFeedbackExcel(data, 'Not Archived Feedback Export');
        
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=feedback_not_archived_' + getTimestamp() + '.csv');
        sendFile(res, xlsx); // <Jun Kai/>
        
        console.log(`✅ Exported ${data.feedback.length} records with decrypted emails`);
    } catch (error) {
        console.error('Error exporting not-archived feedback:', error);
        res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// GET /api/admin/data-export/feedback/archived
// Export archived feedback only with DECRYPTED emails
router.get('/feedback/archived', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_FEEDBACK_ARCHIVED', username, req, res); // <Jun Kai/>
    
    try {
        const data = await getFeedbackData('archived');
        
        // DECRYPT EMAILS before generating Excel
        data.feedback = decryptEmailsInFeedback(data.feedback);
        
        const xlsx = await generateFeedbackExcel(data, 'Archived Feedback Export');
        
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=feedback_archived_' + getTimestamp() + '.csv');
        sendFile(res, xlsx); // <Jun Kai/>
        
        console.log(`✅ Exported ${data.feedback.length} records with decrypted emails`);
    } catch (error) {
        console.error('Error exporting archived feedback:', error);
        res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// ==================== 5. PHOTO EXPORT ROUTES ====================

// GET /api/admin/data-export/photos/all
// Export all photos
router.get('/photos/all', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_PHOTOS_ALL', username, req, res); // <Jun Kai/>
    
    try {
        await exportPhotos(res, null, 'All photos', username);
    } catch (error) {
        console.error('Error exporting all photos:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// GET /api/admin/data-export/photos/not-archived
// Export photos for not_archived feedback
router.get('/photos/not-archived', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_PHOTOS_NOT_ARCHIVED', username, req, res); // <Jun Kai/>
    
    try {
        await exportPhotos(res, 'not_archived', 'Not archived photos', username);
    } catch (error) {
        console.error('Error exporting not-archived photos:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// GET /api/admin/data-export/photos/archived
// Export photos for archived feedback
router.get('/photos/archived', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_PHOTOS_ARCHIVED', username, req, res); // <Jun Kai/>
    
    try {
        await exportPhotos(res, 'archived', 'Archived photos', username);
    } catch (error) {
        console.error('Error exporting archived photos:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// ==================== 6. AUDIT LOG EXPORT ROUTES ====================

// GET /api/admin/data-export/audit-log
// Export audit logs
router.get('/audit-log', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_AUDIT_LOG', username, req, res); // <Jun Kai/>
    
    try {
        const query = 'SELECT * FROM audit_logs ORDER BY created_at DESC';
        
        db.all(query, [], (err, rows) => {
            if (err) {
                console.error('❌ Audit log export failed:', err);
                return res.status(500).json({ error: 'Failed to export audit logs' });
            }
            
            const csv = listToCsv(rows); // <Jun Kai/>
            
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename=audit_log_' + getTimestamp() + '.csv');
            sendFile(res, csv); // <Jun Kai/>
        });
    } catch (error) {
        console.error('Error exporting audit log:', error);
        res.status(500).json({ error: 'Export failed: ' + error.message });
    }
});

// ==================== 7. SCHOOL IMPACT REPORT ROUTES ====================

// GET /api/admin/data-export/school-impact/csv
// Export a school-friendly impact report with anonymized pledge samples.
router.get('/school-impact/csv', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_SCHOOL_IMPACT_CSV', username, req, res); // <Jun Kai/>

    try {
        const report = await buildSchoolImpactReport();
        const csv = generateSchoolImpactCSV(report);

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=school_impact_report_' + getTimestamp() + '.csv');
        sendFile(res, csv); // <Jun Kai/>
    } catch (error) {
        console.error('Error exporting school impact CSV:', error);
        res.status(500).json({ error: 'School impact report export failed: ' + error.message });
    }
});

// GET /api/admin/data-export/school-impact/pdf
// Export a compact PDF summary suitable for staff sharing and FYP evidence.
router.get('/school-impact/pdf', requireDataExportUnlocked, requestLimit.heavyWork, async (req, res) => {
    const username = req.session.user.username;
    noteDownload('DATA_EXPORT_SCHOOL_IMPACT_PDF', username, req, res); // <Jun Kai/>

    try {
        const report = await buildSchoolImpactReport();
        const pdf = await generateSchoolImpactPDF(report); // <Jun Kai/>

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename=school_impact_report_' + getTimestamp() + '.pdf');
        sendFile(res, pdf); // <Jun Kai/>
    } catch (error) {
        console.error('Error exporting school impact PDF:', error);
        res.status(500).json({ error: 'School impact report export failed: ' + error.message });
    }
});

function parseMetadata(metadata) {
    if (!metadata || typeof metadata !== 'string') return {};
    try {
        return Object(JSON.parse(metadata)); // <Jun Kai/> a damaged one can hold the word null
    } catch {
        return {};
    }
}

// <Jun Kai start>
// What staff decided about a pledge stands, and so does "waits for staff". The pledge board and Pulse show such a pledge again
// when its words read well, but a file that goes to a school does not print it
function pledgeStatusOf(row, pledge) {
    const saved = parseMetadata(row.metadata).pledgeStatus;
    return saved === 'rejected' || saved === 'pending' ? saved : formatPledgeRow({ ...row, pledge }).moderation_status;
}
// <Jun Kai end>

const NO_CLASS = 'Not provided'; // <Jun Kai/>
function getGroupFromMetadata(metadata) {
    const group = // <Jun Kai/>
        metadata.classGroup ||
        metadata.className ||
        metadata.schoolClass ||
        metadata.course ||
        metadata.department ||
        metadata.group;
    return typeof group === 'string' && group.trim() && !isFeedbackFlagged([group]) ? group.trim() : NO_CLASS; // <Jun Kai/> a damaged one can hold an object
}

function queryAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) return reject(err);
            resolve(rows || []);
        });
    });
}

// <Jun Kai start>
// The goal that staff set under Smart campaign mode in Kiosk Settings: { goal }, or { none } with the reason why there is
// nothing to measure against, so a built in goal is not printed as theirs while the settings cannot be read
function readCampaignGoal() {
    const { enabled, pulseGoal } = parametersConfigStore.readParametersConfig().campaignSettings;
    if (parametersConfigStore.readNote().builtIn) return { none: 'Not known, the kiosk settings could not be read' };
    if (enabled !== true) return { none: 'None, Smart campaign is off in Kiosk Settings' };
    return Number(pulseGoal) > 0 ? { goal: Number(pulseGoal) } : { none: 'None is set in Kiosk Settings' };
}
// <Jun Kai end>

async function buildSchoolImpactReport() {
    const topics = readPledgeTopics();
    const topicLabels = new Map(topics.map(topic => [topic.value, topic.label]));
    const { goal, none } = readCampaignGoal(); // <Jun Kai/>

    const rows = await queryAll(`
        SELECT
            f.id,
            u.name,
            f.comment,
            f.metadata,
            f.photo_path,
            f.processed_photo_path,
            f.data_retention,
            f.created_at,
            COALESCE(like_counts.like_count, 0) AS like_count
        FROM feedback f
        JOIN users u ON f.user_id = u.id
        LEFT JOIN (
            SELECT feedback_id, COUNT(*) AS like_count
            FROM pledge_likes
            GROUP BY feedback_id
        ) like_counts ON f.id = like_counts.feedback_id
        WHERE f.is_active = 1
          AND f.archive_status = 'not_archived'
        ORDER BY f.created_at DESC
    `);

    const report = {
        generatedAt: new Date().toISOString(),
        campaignGoal: goal ?? none, // <Jun Kai/>
        stats: {
            feedbackCount: rows.length,
            pledgeCount: 0,
            feedbackOnlyCount: 0,
            approvedPledges: 0,
            pendingPledges: 0,
            rejectedPledges: 0,
            flaggedPledges: 0, // <Jun Kai/>
            photoSubmissions: 0,
            pledgesThisMonth: 0,
            campaignProgressPercent: 'N/A' // <Jun Kai/>
        },
        topicBreakdown: [],
        classParticipation: [],
        samplePledges: []
    };

    const topicCounts = new Map();
    const classCounts = new Map();
    const monthOf = (date) => toSgtDay(date).slice(0, 7); // <Jun Kai/> in Singapore, whatever zone this PC is on
    const thisMonth = monthOf(new Date()); // <Jun Kai/>

    rows.forEach((row) => {
        const metadata = parseMetadata(row.metadata);
        const pledge = String(row.comment || '').trim();
        const hasPledge = Boolean(pledge) && metadata.pledgeSkipped !== true;
        const createdAt = row.created_at ? new Date(row.created_at) : null;

        if (row.photo_path || row.processed_photo_path) {
            report.stats.photoSubmissions++;
        }

        const groupName = getGroupFromMetadata(metadata);
        if (!classCounts.has(groupName)) {
            classCounts.set(groupName, {
                group: groupName,
                pledgeCount: 0,
                feedbackCount: 0,
                latestSubmission: row.created_at
            });
        }

        const group = classCounts.get(groupName);
        group.feedbackCount++;
        if (!group.latestSubmission || new Date(row.created_at) > new Date(group.latestSubmission)) {
            group.latestSubmission = row.created_at;
        }

        if (!hasPledge) {
            report.stats.feedbackOnlyCount++;
            return;
        }

        report.stats.pledgeCount++;
        // <Jun Kai start> a flagged pledge counts like on Pulse, but its text is never printed
        const status = pledgeStatusOf(row, pledge);
        const flagged = isFeedbackFlagged([pledge]);
        report.stats[status === 'approved' ? 'approvedPledges' : status === 'rejected' ? 'rejectedPledges' : 'pendingPledges']++;
        if (status === 'approved' && flagged) report.stats.flaggedPledges++;
        // <Jun Kai end>

        if (createdAt && !Number.isNaN(createdAt.getTime()) && monthOf(createdAt) === thisMonth) { // <Jun Kai/>
            report.stats.pledgesThisMonth++;
        }

        // <Jun Kai start> every topic of the pledge, not only the first one
        const topicNames = [...new Set(topicsOf(row.metadata).filter((topic) => topicLabels.has(topic) || !isFeedbackFlagged([topic])).map((topic) => String(topicLabels.get(topic) || topic)))];
        if (!topicNames.length) topicNames.push('Not Selected');
        for (const topic of topicNames) topicCounts.set(topic, (topicCounts.get(topic) || 0) + 1);
        // <Jun Kai end>

        group.pledgeCount++;

        if (status === 'approved' && !flagged && report.samplePledges.length < 10) { // <Jun Kai/>
            report.samplePledges.push({
                visitor: `Visitor ${report.samplePledges.length + 1}`,
                pledge,
                topic: topicNames.join(', '), // <Jun Kai/>
                submittedAt: row.created_at,
                likeCount: Number(row.like_count) || 0
            });
        }
    });

    if (goal) report.stats.campaignProgressPercent = Math.min(100, Math.round((report.stats.pledgesThisMonth / goal) * 100)); // <Jun Kai/>
    report.topicBreakdown = Array.from(topicCounts.entries())
        .map(([topic, count]) => ({ topic, count }))
        .sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));
    // <Jun Kai start> the kiosk pages ask for no class, so the part about classes is only there when somebody gave one. A list
    // that is cut says so in its title
    const classes = [...classCounts.keys()].some((name) => name !== NO_CLASS) ? Array.from(classCounts.values()) : [];
    report.classParticipation = classes
        .sort((a, b) => b.pledgeCount - a.pledgeCount || a.group.localeCompare(b.group))
        .slice(0, 12);
    const printable = report.stats.approvedPledges - report.stats.flaggedPledges;
    report.titles = {
        counted: 'This report counts the submissions that are in Feedback now. Archived and deleted ones are not counted.',
        topics: 'Common Topics (a pledge can have more than one)',
        classes: `Class/Course Participation${classes.length > 12 ? ` (the 12 with the most pledges of ${classes.length})` : ''}`,
        samples: `Anonymized Sample Pledges${printable > 10 ? ` (the newest 10 of ${printable})` : ''}`
    };
    // <Jun Kai end>

    return report;
}

function generateSchoolImpactCSV(report) {
    const rows = [
        ['School Impact Report'],
        ['Generated At', `${toSgtDateTime(new Date(report.generatedAt))} (Singapore time)`], // <Jun Kai/> the same day as in the name of the file
        [report.titles.counted], // <Jun Kai/>
        [],
        ['Summary Metric', 'Value'],
        ['Feedback Submissions', report.stats.feedbackCount],
        ['Feedback With Pledge Added', report.stats.pledgeCount],
        ['Feedback Without Pledge', report.stats.feedbackOnlyCount],
        ['Approved Pledges', report.stats.approvedPledges],
        ['Pending Pledges', report.stats.pendingPledges],
        ['Rejected Pledges', report.stats.rejectedPledges],
        ['Flagged Pledges (approved ones with a flagged word, never printed here)', report.stats.flaggedPledges], // <Jun Kai/>
        ['Photo Submissions', report.stats.photoSubmissions],
        ['Pledges This Month', report.stats.pledgesThisMonth],
        ['Campaign Goal', report.campaignGoal],
        ['Campaign Progress %', report.stats.campaignProgressPercent],
        [],
        [report.titles.topics, 'Pledge Count'], // <Jun Kai/>
        ...report.topicBreakdown.map(item => [item.topic, item.count]),
        [],
        // <Jun Kai start>
        ...(report.classParticipation.length ? [[report.titles.classes, 'Pledge Count', 'Feedback Count', 'Latest Submission'],
            ...report.classParticipation.map(item => [item.group, item.pledgeCount, item.feedbackCount, item.latestSubmission || 'N/A']), []] : []),
        [report.titles.samples, 'Topic', 'Submitted At', 'Likes'],
        // <Jun Kai end>
        ...report.samplePledges.map(item => [item.pledge, item.topic, item.submittedAt || 'N/A', item.likeCount])
    ];

    return toCsv(rows[0], rows.slice(1)); // <Jun Kai/>
}

function formatReportDate(value) {
    if (!value) return 'N/A';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('en-SG', { timeZone: 'Asia/Singapore' });
}

function addSectionLines(lines, title, rows) {
    lines.push(title);
    rows.forEach(row => lines.push(row));
    lines.push('');
}

function generateSchoolImpactPDF(report) {
    const lines = [];
    lines.push('School Impact Report');
    lines.push(`Generated: ${formatReportDate(report.generatedAt)}`, report.titles.counted); // <Jun Kai/>
    lines.push('');

    addSectionLines(lines, 'Summary', [
        `Feedback submissions: ${report.stats.feedbackCount}`,
        `Feedback with pledge added: ${report.stats.pledgeCount}`,
        `Feedback without pledge: ${report.stats.feedbackOnlyCount}`,
        `Approved pledges: ${report.stats.approvedPledges}`,
        // <Jun Kai start>
        `Flagged pledges: ${report.stats.flaggedPledges} (approved ones with a flagged word, never printed here)`,
        `Rejected pledges: ${report.stats.rejectedPledges}`,
        // <Jun Kai end>
        `Pending pledges: ${report.stats.pendingPledges}`,
        `Photo submissions: ${report.stats.photoSubmissions}`,
        // <Jun Kai start>
        typeof report.campaignGoal === 'number' ? `Campaign progress: ${report.stats.pledgesThisMonth}/${report.campaignGoal} pledges (${report.stats.campaignProgressPercent}%)`
            : `Pledges this month: ${report.stats.pledgesThisMonth}. Campaign goal: ${report.campaignGoal}`
        // <Jun Kai end>
    ]);

    addSectionLines(lines, report.titles.topics, report.topicBreakdown.length
        ? report.topicBreakdown.map(item => `${item.topic}: ${item.count}`)
        : ['No pledge topics recorded yet.']);

    // <Jun Kai start>
    if (report.classParticipation.length) addSectionLines(lines, report.titles.classes,
        report.classParticipation.map(item => `${item.group}: ${item.pledgeCount} pledges, latest ${formatReportDate(item.latestSubmission)}`));

    // <Jun Kai end>
    addSectionLines(lines, report.titles.samples, report.samplePledges.length // <Jun Kai/>
        ? report.samplePledges.map(item => `${item.visitor} (${item.topic}): ${item.pledge}`)
        : ['No approved pledges available for sampling.']);

    return createSimplePdf(lines);
}

function escapePdfText(value) {
    return String(value || '')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
}

// <Jun Kai/> by the width of the letters, so that no line runs off the page
function wrapPdfLine(line, maxWidth = 487) {
    const text = String(line || '');
    if (widthOf(text) <= maxWidth) return [text];

    const words = text.split(/\s+/);
    const lines = [];
    let current = '';

    words.forEach((word) => {
        const next = current ? `${current} ${word}` : word;
        if (widthOf(next) > maxWidth && current) {
            lines.push(current);
            current = word;
        } else {
            current = next;
        }
        // <Jun Kai start> one word that is wider than the page
        while (widthOf(current) > maxWidth) {
            let end = 1;
            while (widthOf(current.slice(0, end + 1)) <= maxWidth) end++;
            lines.push(current.slice(0, end));
            current = current.slice(end);
        }
        // <Jun Kai end>
    });

    if (current) lines.push(current);
    return lines;
}

async function createSimplePdf(lines) { // <Jun Kai/>
    const pageWidth = 595;
    const pageHeight = 842;
    const marginX = 54;
    const topY = 790;
    const lineHeight = 16;
    const bottomY = 54;
    const pages = [];
    let currentPage = [];
    let y = topY;

    const texts = []; // <Jun Kai/> the bytes of each line, or a picture of a text that the font of the PDF does not have
    for (const line of lines) texts.push(await pdfText(line)); // <Jun Kai/>
    texts.forEach((line) => {
        const wrapped = line.picture ? [''] : wrapPdfLine(line.text); // <Jun Kai/>
        const below = line.picture ? line.height - 9 : 0; // <Jun Kai/> how far a picture goes under the foot of its first line
        wrapped.forEach((wrappedLine) => {
            if (y - below < bottomY) { // <Jun Kai/>
                pages.push(currentPage);
                currentPage = [];
                y = topY;
            }
            currentPage.push({ ...line, text: wrappedLine, x: marginX, y: y - below }); // <Jun Kai/>
            y -= line.text === '' ? 10 : lineHeight + Math.max(0, below - 3); // <Jun Kai/>
        });
    });

    if (currentPage.length) pages.push(currentPage);

    const objects = [];
    const addObject = (content) => {
        objects.push(content);
        return objects.length;
    };

    const fontObjectId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // <Jun Kai/>
    const pageObjectIds = [];

    pages.forEach((pageLines) => {
        const pictures = pageLines.filter(line => line.picture); // <Jun Kai/>
        const content = [
            'BT',
            '/F1 10 Tf',
            '14 TL',
            ...pageLines.map(line => `1 0 0 1 ${line.x} ${line.y} Tm (${escapePdfText(line.text)}) Tj`),
            'ET',
            // <Jun Kai start>
            ...pictures.map((line, i) => `q ${line.width} 0 0 ${line.height} ${line.x} ${line.y} cm /P${i} Do Q`)
        ].join('\n');
        const pictureIds = pictures.map((line) => addObject(`<< /Type /XObject /Subtype /Image /Width ${line.pixels[0]} /Height ${line.pixels[1]} /ColorSpace /DeviceGray /BitsPerComponent 8 /Decode [1 0] /Filter /FlateDecode /Length ${line.picture.length} >>\nstream\n${line.picture}\nendstream`));
        const contentObjectId = addObject(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
        // <Jun Kai end>
        const pageObjectId = addObject(`<< /Type /Page /Parent 0 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontObjectId} 0 R >> /XObject << ${pictureIds.map((id, i) => `/P${i} ${id} 0 R`).join(' ')} >> >> /Contents ${contentObjectId} 0 R >>`);
        pageObjectIds.push(pageObjectId);
    });

    const pagesObjectId = addObject(`<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>`);
    pageObjectIds.forEach((id) => {
        objects[id - 1] = objects[id - 1].replace('/Parent 0 0 R', `/Parent ${pagesObjectId} 0 R`);
    });
    const catalogObjectId = addObject(`<< /Type /Catalog /Pages ${pagesObjectId} 0 R >>`);

    let pdf = '%PDF-1.4\n'; // <Jun Kai/> every character is one byte, so the length of the text is the place in the file
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });

    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += '0000000000 65535 f \n';
    offsets.slice(1).forEach(offset => {
        pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObjectId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

    return Buffer.from(pdf, 'latin1');
}

// ==================== 8. HELPER FUNCTIONS - EMAIL DECRYPTION ====================

// Decrypt emails in feedback array
function decryptEmailsInFeedback(feedbackArray) {
    return feedbackArray.map(feedback => {
        if (feedback.email_encrypted && feedback.email_encrypted.trim() !== '') {
            try {
                // Decrypt the email using auth.decryptEmail
                const decryptedEmail = auth.decryptEmail(feedback.email_encrypted);
                
                // Replace encrypted email with decrypted one
                return {
                    ...feedback,
                    email_encrypted: decryptedEmail, // Replace with decrypted
                    email: decryptedEmail // Also set email field
                };
            } catch (error) {
                console.error(`❌ Failed to decrypt email for feedback ${feedback.feedback_id}:`, error.message);
                // Keep encrypted if decryption fails
                return {
                    ...feedback,
                    email_encrypted: '[Decryption Failed]',
                    email: '[Decryption Failed]'
                };
            }
        } else {
            // No email or empty email
            return {
                ...feedback,
                email_encrypted: 'No email provided',
                email: 'No email provided'
            };
        }
    });
}

// ==================== 8. HELPER FUNCTIONS - DATA RETRIEVAL ====================

// Get feedback data with optional archive filter
function getFeedbackData(archiveFilter) {
    return new Promise((resolve, reject) => {
        let query = `
            SELECT 
                f.id as feedback_id,
                f.user_id,
                u.name as user_name,
                u.email_encrypted,
                u.visit_count,
                u.created_at as user_created,
                u.last_visit as user_last_visit,
                f.comment,
                f.metadata,
                f.photo_path,
                f.processed_photo_path,
                f.data_retention,
                f.email_sent,
                f.email_sent_at,
                f.admin_notes,
                f.is_active,
                f.archive_status,
                f.created_at as feedback_created
            FROM feedback f
            JOIN users u ON f.user_id = u.id
            WHERE f.is_active = 1
        `;
        
        if (archiveFilter) {
            query += ` AND f.archive_status = '${archiveFilter}'`;
        }
        
        query += ' ORDER BY f.created_at DESC';
        
        db.all(query, [], async (err, feedbackRows) => {
            if (err) {
                return reject(err);
            }
            
            // Get all questions
            const questionsQuery = 'SELECT * FROM questions ORDER BY display_order';
            db.all(questionsQuery, [], (err, questions) => {
                if (err) {
                    return reject(err);
                }
                
                // Get all answers
                const answersQuery = `
                    SELECT 
                        fa.feedback_id,
                        fa.question_id,
                        fa.answer_value,
                        q.question_text,
                        q.question_type
                    FROM feedback_answers fa
                    JOIN questions q ON fa.question_id = q.id
                `;
                
                db.all(answersQuery, [], (err, answers) => {
                    if (err) {
                        return reject(err);
                    }
                    
                    // Organize answers by feedback_id
                    const answersByFeedback = {};
                    answers.forEach(answer => {
                        if (!answersByFeedback[answer.feedback_id]) {
                            answersByFeedback[answer.feedback_id] = [];
                        }
                        answersByFeedback[answer.feedback_id].push(answer);
                    });
                    
                    resolve({
                        feedback: feedbackRows,
                        questions: questions,
                        answersByFeedback: answersByFeedback
                    });
                });
            });
        });
    });
}

// Generate Excel file from feedback data

async function generateFeedbackExcel(data, title) {
    // Convert to CSV 
    const rows = [];
    
    // Build headers
    const headers = [
        'Feedback ID',
        'User Name',
        'Email',
        'Visit Count',
        'Comment/Pledge',
        'Pledge Topics', 'Pledge Status', // <Jun Kai/>
        'Data Retention',
        'Photo Path',
        'Processed Photo Path',
        'Email Sent',
        'Email Sent At',
        'Admin Notes',
        'Archive Status',
        'Created At'
    ];
    
    // Add question headers
    data.questions.forEach(q => {
        headers.push(`Q: ${q.question_text}`);
    });
    
    rows.push(headers);
    
    
    data.feedback.forEach(f => {
        const row = [
            f.feedback_id,
            f.user_name,
            f.email_encrypted || 'No email provided', 
            f.visit_count,
            f.comment || 'N/A',
            topicsOf(f.metadata).join('; ') || 'N/A', f.comment ? pledgeStatusOf(f, f.comment) : 'N/A', // <Jun Kai/>
            f.data_retention,
            f.photo_path || 'N/A',
            f.processed_photo_path || 'N/A',
            f.email_sent ? 'Yes' : 'No',
            f.email_sent_at || 'N/A',
            f.admin_notes || 'N/A',
            f.archive_status,
            f.feedback_created
        ];
        
        
        const feedbackAnswers = data.answersByFeedback[f.feedback_id] || [];
        data.questions.forEach(q => {
            const answer = feedbackAnswers.find(a => a.question_id === q.id);
            row.push(answer ? answer.answer_value : 'N/A');
        });
        
        rows.push(row);
    });
    
    return toCsv(rows[0], rows.slice(1)); // <Jun Kai/>
}

// <Jun Kai start>
// Puts the photos of the rows into the zip, one after the other. Gives how many went in and which ones did not and why, so the
// readme tells what is in the zip and not what stands in the database
async function packPhotos(archive, rows) {
    const packed = { raw: 0, processed: 0 }, missing = [], inZip = new Map();
    for (const row of rows) {
        for (const [kind, stored] of [['raw', row.photo_path], ['processed', row.processed_photo_path]]) {
            if (!stored) continue;
            const file = insideUploads(stored, paths.UPLOADS); // null when the stored path leaves the uploads folder
            let name = `photos/${kind}/${path.basename(stored)}`;
            if (file && inZip.get(name) === file) continue; // two submissions with the same photo
            const photo = await (file ? fs.promises.readFile(file) : Promise.reject(new Error('it is not in the uploads folder'))).catch((error) => error);
            if (!Buffer.isBuffer(photo)) {
                const why = photo.code === 'ENOENT' ? 'the file is gone' : photo.code ? `the file could not be read (${photo.code})` : photo.message;
                missing.push(`- feedback ${row.id}, ${kind} photo ${path.basename(stored)}: ${why}`);
                continue;
            }
            if (inZip.has(name)) name = `photos/${kind}/${row.id}-${path.basename(stored)}`; // another photo with the same name
            await appendAndWait(archive, photo, { name });
            inZip.set(name, file);
            packed[kind]++;
        }
    }
    return { packed, missing };
}
// <Jun Kai end>

// Export photos as ZIP
async function exportPhotos(res, archiveFilter, exportName, username) {
    return new Promise((resolve, reject) => {
        // Get feedback with photo paths
        let query = `
            SELECT 
                f.id,
                f.photo_path,
                f.processed_photo_path,
                f.archive_status
            FROM feedback f
            WHERE f.is_active = 1
        `;
        
        if (archiveFilter) {
            query += ` AND f.archive_status = '${archiveFilter}'`;
        }
        
        db.all(query, [], async (err, feedbackRows) => {
            if (err) {
                return reject(err);
            }
            
            if (res.destroyed) return resolve(); // <Jun Kai/> the browser left while the database was asked
            // Create readme content
            const readme = ({ packed, missing }) => `Data Export: ${exportName}
Exported at: ${toSgtDateTime(new Date())} (Singapore time)
Exported by: ${username} (role: system_admin)

Source directories:
  - uploads/photos/ -> /photos/raw/
  - uploads/processed/ -> /photos/processed/

Filter applied:
  - archive_status: ${archiveFilter || 'all'}

Number of feedback records: ${feedbackRows.length}
Number of photo files (raw): ${packed.raw}
Number of photo files (processed): ${packed.processed}
Missing photos: ${missing.length}
${missing.join('\n')}

Notes:
- Contains personal/user data. Handle according to internal policies.
`;
            
            // Create ZIP archive
            const archive = createZipArchive({ zlib: { level: 9 } });
            
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename=photos_${archiveFilter || 'all'}_${getTimestamp()}.zip`);
            
            archive.on('error', (zipErr) => {
                console.error('❌ Photo ZIP export failed:', zipErr);
                res.destroy(zipErr);
                reject(zipErr);
            });
            res.on('finish', resolve);
            archive.pipe(res);
            // <Jun Kai start> the readme comes last, when it is known what is in the zip
            res.on('close', () => archive.destroy()); // a download that was stopped
            packPhotos(archive, feedbackRows).then((photos) => {
                archive.append(readme(photos), { name: 'readme.txt' });
                return archive.finalize();
            }).catch((error) => {
                if (res.destroyed) return resolve();
                res.destroy(); // half a zip never looks like a whole one
                reject(error);
            });
            // <Jun Kai end>
        });
    });
}

// <Jun Kai start>
// The day for the names of the files. In UTC it is still the day before until 8 am, on 1 January even the year before
function getTimestamp() {
    return toSgtDay(new Date());
}
// <Jun Kai end>

// ==================== 12. MODULE EXPORTS ====================

module.exports = router;
