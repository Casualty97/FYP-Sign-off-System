// Owner: shared. Previous team: Nick (8).
// Lost and found report storage - changes made by nick
const db = require('../../core/db');
const auth = require('../../core/auth'); // <Jun Kai/> encryptEmail / decryptEmail for the contact
const contactColumns = require('./contact'); // <Jun Kai/>

const VALID_TYPES = new Set(['lost', 'found']);
const VALID_STATUSES = new Set(['new', 'reviewed', 'resolved']);

function trimTo(value, maxLength) {
    return String(value || '').trim().slice(0, maxLength);
}

function getTrackingCodeForId(id) { // Lost & Found tracking code helper (DONE BY NICK)
    const numericId = Number(id) || 0;
    return `LF-${String(numericId).padStart(5, '0')}`;
}

function ignoreDuplicateColumn(err) { // Lost & Found schema migration helper (DONE BY NICK)
    if (!err) return true;
    const message = String(err.message || '').toLowerCase();
    return message.includes('duplicate column') ||
        message.includes('duplicate column name') ||
        message.includes('er_dup_fieldname');
}

function ensureLostFoundColumns(callback) { // Extended Lost & Found fields for tracking/photo support (DONE BY NICK)
    const migrations = [
        `ALTER TABLE lost_found_reports ADD COLUMN tracking_code VARCHAR(32)`,
        `ALTER TABLE lost_found_reports ADD COLUMN item_photo_path VARCHAR(500)`,
        `ALTER TABLE lost_found_reports ADD COLUMN item_photo_original_name VARCHAR(255)`,
        // <Jun Kai/> the encrypted contact (migration 010 adds the same column; a server that has not run it yet adds it here)
        `ALTER TABLE lost_found_reports ADD COLUMN contact_info_encrypted TEXT NULL AFTER contact_info`
    ];

    let index = 0;
    function runNext() {
        if (index >= migrations.length) {
            callback(null);
            return;
        }

        db.run(migrations[index], [], (err) => {
            if (err && !ignoreDuplicateColumn(err)) {
                callback(err);
                return;
            }
            index += 1;
            runNext();
        });
    }

    runNext();
}

// changes made by nick
function ensureLostFoundTable(callback) {
    const query = `
        CREATE TABLE IF NOT EXISTS lost_found_reports (
            id INT AUTO_INCREMENT PRIMARY KEY,
            tracking_code VARCHAR(32),
            report_type VARCHAR(20) NOT NULL,
            item_description VARCHAR(255) NOT NULL,
            location_text VARCHAR(255) NOT NULL,
            contact_info VARCHAR(255) NOT NULL,
            details TEXT,
            item_photo_path VARCHAR(500),
            item_photo_original_name VARCHAR(255),
            current_page VARCHAR(120),
            feedback_progress TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'new',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_lost_found_status (status),
            INDEX idx_lost_found_created_at (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `;

    db.run(query, [], (err) => {
        if (err) return callback(err);
        ensureLostFoundColumns(callback);
    });
}

// changes made by nick
function createLostFoundReport(payload, callback) {
    const type = trimTo(payload.type, 20).toLowerCase();
    const item = trimTo(payload.item, 255);
    const location = trimTo(payload.location, 255);
    const contact = trimTo(payload.contact, 255);
    const details = trimTo(payload.details, 1000);
    const itemPhotoPath = trimTo(payload.itemPhotoPath, 500);
    const itemPhotoOriginalName = trimTo(payload.itemPhotoOriginalName, 255);
    const currentPage = trimTo(payload.currentPage || payload.activePageId, 120);
    const progress = payload.feedbackProgress
        ? JSON.stringify(payload.feedbackProgress).slice(0, 12000)
        : null;

    if (!VALID_TYPES.has(type)) {
        return callback(new Error('Report type must be lost or found.'));
    }

    if (!item || !location || !contact) {
        return callback(new Error('Item, location, and contact are required.'));
    }

    ensureLostFoundTable((tableErr) => {
        if (tableErr) return callback(tableErr);

        // <Jun Kai start> the contact is saved encrypted (like visitor emails); contact_info stays empty
        let stored;
        try {
            stored = contactColumns.encryptedColumns(contact, auth.encryptEmail);
        } catch (encryptErr) {
            return callback(encryptErr);
        }
        const query = `
            INSERT INTO lost_found_reports
                (report_type, item_description, location_text, contact_info, contact_info_encrypted, details, item_photo_path, item_photo_original_name, current_page, feedback_progress)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        db.run(query, [type, item, location, stored.contact_info, stored.contact_info_encrypted, details, itemPhotoPath || null, itemPhotoOriginalName || null, currentPage, progress], function(insertErr) {
            if (insertErr) return callback(insertErr);
            // <Jun Kai end>
            const id = this.lastID;
            const trackingCode = getTrackingCodeForId(id);
            db.run(
                'UPDATE lost_found_reports SET tracking_code = ? WHERE id = ?',
                [trackingCode, id],
                (trackingErr) => {
                    if (trackingErr) return callback(trackingErr);
                    callback(null, {
                        id,
                        trackingCode,
                        report: {
                            id,
                            tracking_code: trackingCode,
                            report_type: type,
                            item_description: item,
                            location_text: location,
                            details,
                            item_photo_path: itemPhotoPath || null,
                            item_photo_original_name: itemPhotoOriginalName || null,
                            current_page: currentPage,
                            status: 'new'
                        }
                    });
                }
            );
        });
    });
}

// <Jun Kai/> the page gets every report that is not resolved, whatever its age, and the newest RESOLVED_LISTED resolved
// ones, with the numbers of all of them: a plain limit dropped the oldest open reports first. The file gets every report.
// Neither reads feedback_progress, the kiosk answers saved with a report, which can hold the name and email of the visitor
const RESOLVED_LISTED = 500;
const ON_THE_PAGE = `status <> 'resolved' OR id IN (SELECT id FROM (SELECT id FROM lost_found_reports
    WHERE status = 'resolved' ORDER BY created_at DESC, id DESC LIMIT ${RESOLVED_LISTED}) AS newest)`;

// changes made by nick
function listLostFoundReports(callback, { every = false } = {}) {
    ensureLostFoundTable((tableErr) => {
        if (tableErr) return callback(tableErr);

        // <Jun Kai/>
        const list = (counts) => db.all(`
            SELECT
                id,
                COALESCE(tracking_code, CONCAT('LF-', LPAD(id, 5, '0'))) AS tracking_code,
                report_type,
                item_description,
                location_text,
                contact_info,
                contact_info_encrypted,
                details,
                item_photo_path,
                item_photo_original_name,
                current_page,
                status,
                created_at,
                updated_at
            FROM lost_found_reports
            WHERE ${every ? '1 = 1' : ON_THE_PAGE}
            ORDER BY created_at DESC, id DESC
        `, [], (err, rows) => callback(err, rows, counts)); // <Jun Kai/>
        // <Jun Kai/> counted first: a report that is resolved between the two questions is then never named as left out
        return every ? list() : countLostFoundReports((err, counts) => (err ? callback(err) : list(counts)));
    });
}

// <Jun Kai start> how many reports there are, and how many with a photo, of each status and type
function countLostFoundReports(callback) {
    ensureLostFoundTable((tableErr) => {
        if (tableErr) return callback(tableErr);
        db.all(`SELECT status, report_type, COUNT(*) AS reports, COUNT(NULLIF(item_photo_path, '')) AS photos
            FROM lost_found_reports GROUP BY status, report_type`, [], callback);
    });
}
// <Jun Kai end>

// changes made by nick
function updateLostFoundReportStatus(id, status, from, callback) {
    const numericId = Number.parseInt(id, 10);
    const normalizedStatus = trimTo(status, 20).toLowerCase();

    if (!Number.isInteger(numericId) || numericId <= 0) {
        return callback(new Error('Invalid report id.'));
    }

    if (!VALID_STATUSES.has(normalizedStatus)) {
        return callback(new Error('Status must be new, reviewed, or resolved.'));
    }

    if (!VALID_STATUSES.has(from) || from === normalizedStatus) return callback(new Error('Load the page again (F5), then click once more.')); // <Jun Kai/> an old page sends no from

    ensureLostFoundTable((tableErr) => {
        if (tableErr) return callback(tableErr);

        db.run(`
            UPDATE lost_found_reports
            SET status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = ?
        `, [normalizedStatus, numericId, from], function(updateErr) { // <Jun Kai/>
            if (updateErr) return callback(updateErr);
            // <Jun Kai start> somebody else was first: what it is now, and who did that when the Audit Logs have it already
            if (this.changes) return callback(null, { changes: this.changes });
            db.get(`
                SELECT r.status, r.updated_at AS at, (SELECT a.admin_username FROM audit_logs a WHERE a.target_type = 'lost_found_report' AND a.target_id = r.id
                    AND a.action IN ('EDIT_LOST_FOUND_REPORT', 'REOPEN_LOST_FOUND_REPORT') AND a.created_at >= r.updated_at - INTERVAL 1 SECOND ORDER BY a.id DESC LIMIT 1) AS who
                FROM lost_found_reports r WHERE r.id = ?
            `, [numericId], (err, now) => callback(err, { changes: 0, now }));
            // <Jun Kai end>
        });
    });
}

// <Jun Kai start> the plain contact of one report (decrypted, or the plain value of a row from before the change)
function getLostFoundContact(id, callback) {
    ensureLostFoundTable((tableErr) => {
        if (tableErr) return callback(tableErr);
        db.get('SELECT id, contact_info, contact_info_encrypted FROM lost_found_reports WHERE id = ?', [id], (err, row) => {
            if (err) return callback(err);
            if (!row) return callback(null, undefined);
            try {
                callback(null, contactColumns.revealContact(row, auth.decryptEmail));
            } catch (decryptErr) {
                callback(decryptErr);
            }
        });
    });
}
// <Jun Kai end>

module.exports = {
    createLostFoundReport,
    listLostFoundReports,
    countLostFoundReports, // <Jun Kai/>
    updateLostFoundReportStatus,
    getTrackingCodeForId,
    getLostFoundContact // <Jun Kai/>
};
