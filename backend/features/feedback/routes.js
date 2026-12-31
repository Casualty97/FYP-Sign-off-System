// Owner: Role 1, Zihan. Previous team: Preti (23), Nick (23), Caeden (9), XY (Xuanyang) (3), Nadhirah (2), Bernissa (2).
// ============================================================
// FEEDBACKROUTES.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
//
// DONE BY XY - FEEDBACK ROUTES BADGE, EMAIL AND PLEDGE AI SUMMARY
//  - Adds badge context into the combined thank-you/photo email.
//  - Supports the thank-you page social sharing state based on combined email queue status.
//  - Saves feedback submissions with long-term retention.
//  - Passes visit summary context into thank-you emails, including topic, retention, badge and tree leaf message.
//  - Adds the same visit summary context when retrying failed thank-you emails.
//  - Added pledge sentiment detection so negative pledges enter admin review while neutral/positive pledges auto-approve. (DONE BY XY)
//  - Uses school-safe rules + local AI pledge sentiment flow without requiring a personal online API key. (DONE BY XY)
//
// CAEDEN CHANGE SUMMARY (DONE BY CAEDEN)
// ============================================================
// - Added admin-configurable feature flag checks for thank-you email sending. (DONE BY CAEDEN)
// - Added centralized validation rule enforcement for feedback submissions. (DONE BY CAEDEN)
//
// FIND COMMAND
//   rg -n "DONE BY CAEDEN|CAEDEN CHANGE SUMMARY" frontend backend
// 
// 1. DEPENDENCIES & CONFIGURATION
//    const express                    - Express framework import (DONE BY PRETI)
//    const router                     - Express router instance (DONE BY PRETI)
//    const path                       - Path utilities (DONE BY PRETI)
//    const fs                         - File system operations (DONE BY PRETI)
//    const db                         - Database connection (DONE BY PRETI)
//    const emailService               - Email service utilities (DONE BY NADH)
//    const auth                       - Authentication and encryption utilities (DONE BY PRETI)
//
// 2. DIRECTORY SETUP
//    const uploadsDir                 - Upload directory for photos (DONE BY PRETI)
//    const processedDir               - Directory for processed photos (DONE BY PRETI)
//
// 3. QUESTION MANAGEMENT ROUTES
//    router.get('/questions'          - Get active questions for feedback form (DONE BY PRETI)
//
// 4. PHOTO UPLOAD ROUTES
//    router.post('/save-photo'        - Upload and save raw photo (DONE BY PRETI)
//    router.post('/save-processed-photo' - Save processed photo with overlay (DONE BY PRETI)
//
// 5. FEEDBACK SUBMISSION ROUTES
//    router.post('/submit-feedback'   - Submit complete feedback with retention and email (DONE BY PRETI)
//    router.post('/send-email'        - Send email endpoint (manual) (DONE BY PRETI)
//    router.post('/feedback/:id/retry-email' - Retry sending email for feedback entry (DONE BY PRETI)
//    router.post('/test-email'        - Test email endpoint (DONE BY PRETI)
//
// 6. DATABASE OPERATIONS
//    function isValidEmail()          - Validate email format (DONE BY PRETI)
//    function saveFeedbackToDatabase() - Save feedback to database with encrypted email (DONE BY PRETI)
//    function saveFeedbackRecord()    - Save feedback record (nested function) (DONE BY PRETI)
//    function saveQuestionAnswers()   - Save question answers (nested function) (DONE BY PRETI)
//
// 7. OVERLAY MANAGEMENT ROUTES
//    router.get('/overlays'           - Get all available overlay themes (DONE BY PRETI)
//
// 8. FORM UI CONFIGURATION
//    router.get('/form-ui'            - Get form UI settings (DONE BY NADH)
//
// 9. UTILITY ENDPOINTS
//    router.get('/'                   - Root endpoint for feedback routes (DONE BY PRETI)
//    router.get('/countdown-timer'    - Get countdown timer setting for photo capture (DONE BY BERNISSA)


const express = require('express');
const router = express.Router();
const path = require('path');
const paths = require('../../core/paths');
const fs = require('fs');
const db = require('../../core/db'); // Import database connection
const emailService = require('../email/service');
const mailAccount = require('../email/state'); // <Jun Kai/>
const mailWhy = require('../email/mailWhy'); // <Jun Kai/> why an email did not go out
const { canArrive } = require('../email/address'); // <Jun Kai/>
const auth = require('../../core/auth');
const traceContext = require('../../core/traceContext'); // <Jun Kai/>
const { forLog, emailForLog } = require('../../core/log'); // <Jun Kai/> no line breaks from requests, emails masked
const requestLimit = require('../../core/requestLimit'); // <Jun Kai/> request limits per address
const answerLimit = require('../../core/answerLimit'); // <Jun Kai/> how long a sign off waits for MySQL
const { plainName, insideUploads, isPngOrJpeg, isPicture, pageMadeMb } = require('../../core/photoFiles'); // <Jun Kai/> photo names from the kiosk are plain file names only
const parametersConfigStore = require('../parameters/store');
const { validateFeedbackSubmission } = require('./validationRules');
const { analyzePledgeSentiment } = require('./pledgeSentiment');
const lostFoundStore = require('../lostFound/store'); // changes made by nick
// <Jun Kai start>
const saveGate = require('../archive/saveGate');
const { enqueueFeedbackSubmission } = require('./submissionQueue');
const { isVipTabletSubmission } = require('./vipTablet');
const deletedCounts = require('../archive/deletedCounts');
const uploadsGate = require('../../core/uploadsGate'); // /uploads asks for a sign-in; a browser may still open the photos it just made
const emailLookup = require('./emailLookup'); // only the rows whose email hash matches are decrypted (migration 019)
const formUiFile = require('../../core/settingsFile').open('form-ui.json'); // the start screen texts
const formInput = require('./formInput'); // checks what the public forms sent before anything else reads it
const photoOwner = require('./photoOwner'); // a sign off may only name this visitor's own photos
const recentSignOff = require('./recentSignOff'); // the visitor passport is only for the device of a recent sign off
const openSignOffs = require('./openSignOffs'); // the sign offs whose save nobody could check yet, so a second tap is not saved twice
const boomerangLimits = require('./boomerangLimits'); // what a frame may be, and how many boomerangs are made at a time
const crypto = require('crypto');
const photoCode = () => crypto.randomBytes(8).toString('hex'); // so nobody can work out the name of a visitor's photo
const UNREADABLE = 'The photo could not be read. Please go back and take or upload a new one, or continue without a photo.'; // the visitor reads this at Submit
// <Jun Kai end>

function normalizeRetentionSelection(retention) {
    const normalized = String(retention || '').toLowerCase();

    if (normalized === '7days' || normalized === '7day') {
        return 'temporary';
    }

    if (normalized === 'indefinite') {
        return 'longterm';
    }

    return normalized;
}

const PASSPORT_TOPIC_LABELS = {
    'climate-change': 'Climate Champion',
    'renewable-energy': 'Renewable Innovator',
    'sustainable-living': 'Sustainable Living Advocate',
    'ocean-conservation': 'Ocean Guardian',
    'ethical-governance': 'Governance Guardian',
    'community-impact': 'Social Champion'
};

const PLEDGE_TOPIC_KEYS = new Set(Object.keys(PASSPORT_TOPIC_LABELS));

function normalizePledgeTopics(userData = {}) {
    const rawTopics = Array.isArray(userData.pledgeTopics)
        ? userData.pledgeTopics
        : (typeof userData.pledgeTopic === 'string' ? userData.pledgeTopic.split(',') : []);

    return [...new Set(rawTopics
        .map(topic => String(topic || '').trim())
        .filter(topic => PLEDGE_TOPIC_KEYS.has(topic)))];
}

function parseFeedbackMetadata(metadata) {
    if (!metadata || typeof metadata !== 'string') return {};
    try {
        return Object(JSON.parse(metadata)); // <Jun Kai/> a damaged one can hold the word null
    } catch {
        return {};
    }
}

function normalizePassportText(value) {
    return String(value || '').trim();
}

// <Jun Kai/> only what the thank you page shows (navigation.js, renderVisitorPassportHistory): no name, no email and
// nothing the page does not use. Of the stamps the page only shows how many there are
function buildVisitorPassport(users, feedbackRows) {
    const safeUsers = Array.isArray(users) ? users : [];
    const safeRows = Array.isArray(feedbackRows) ? feedbackRows : [];
    const badgeMap = new Map();
    const topics = new Set();
    let pledgeCount = 0;
    let photoCount = 0;
    let keepsakeCount = 0;

    safeRows.forEach((row) => {
        const metadata = parseFeedbackMetadata(row.metadata);
        const pledgeText = normalizePassportText(row.comment || metadata.pledge);
        const rowTopics = normalizePledgeTopics({
            pledgeTopic: metadata.pledgeTopic || '',
            pledgeTopics: metadata.pledgeTopics || []
        });
        const rowBadges = rowTopics.length > 0
            ? rowTopics.map(topic => ({
                badge: emailService.getBadgeSummary({ pledge: pledgeText, pledgeTopic: topic })
            }))
            : [{
                badge: emailService.getBadgeSummary({ pledge: pledgeText, pledgeTopic: '' })
            }];

        if (pledgeText) pledgeCount += 1;
        if (row.photo_path || row.processed_photo_path) photoCount += 1;
        if (Number(row.email_sent || 0) > 0 || row.processed_photo_path) keepsakeCount += 1;
        rowTopics.forEach(topic => topics.add(topic));

        rowBadges.forEach(({ badge }) => { // <Jun Kai/>
            if (!badgeMap.has(badge.badgeKey)) {
                badgeMap.set(badge.badgeKey, {
                    key: badge.badgeKey,
                    name: badge.badgeName,
                    color: badge.badgeColor,
                    count: 0,
                    latestAt: row.created_at
                });
            }

            const badgeEntry = badgeMap.get(badge.badgeKey);
            badgeEntry.count += 1;
            if (!badgeEntry.latestAt || new Date(row.created_at) > new Date(badgeEntry.latestAt)) {
                badgeEntry.latestAt = row.created_at;
            }
        });
    });

    const feedbackCount = safeRows.length;
    const visitCount = Math.max(
        feedbackCount,
        safeUsers.reduce((sum, user) => sum + (Number(user.visit_count) || 0), 0)
    );
    const stamps = []; // <Jun Kai/> only their keys

    if (feedbackCount > 0) {
        stamps.push({ key: 'feedback' });
    }
    if (pledgeCount > 0) {
        stamps.push({ key: 'pledge' });
    }
    if (photoCount > 0 || keepsakeCount > 0) {
        stamps.push({ key: 'keepsake' });
    }
    if (visitCount >= 2 || feedbackCount >= 2) {
        stamps.push({ key: 'repeat' });
    }
    if (topics.size >= 2) {
        stamps.push({ key: 'explorer' });
    }

    return {
        visitCount,
        feedbackCount,
        stamps,
        badges: Array.from(badgeMap.values())
            .sort((a, b) => b.count - a.count || new Date(b.latestAt) - new Date(a.latestAt))
            .map(({ latestAt, ...badge }) => badge), // <Jun Kai/>
        recentVisits: safeRows.slice(-5).reverse().map((row) => {
            const metadata = parseFeedbackMetadata(row.metadata);
            const pledgeText = normalizePassportText(row.comment || metadata.pledge);
            const rowTopics = normalizePledgeTopics({
                pledgeTopic: metadata.pledgeTopic || '',
                pledgeTopics: metadata.pledgeTopics || []
            });
            const rowBadges = emailService.getBadgeSummaries({
                pledge: pledgeText,
                pledgeTopic: metadata.pledgeTopic || '',
                pledgeTopics: rowTopics
            });
            const primaryBadge = rowBadges[0] || emailService.getBadgeSummary({
                pledge: pledgeText,
                pledgeTopic: metadata.pledgeTopic || ''
            });
            const topicLabels = rowTopics.map(topic => PASSPORT_TOPIC_LABELS[topic]).filter(Boolean);
            return {
                createdAt: row.created_at,
                badgeKey: primaryBadge.badgeKey,
                badgeName: rowBadges.map(badge => badge.badgeName).join(', ') || primaryBadge.badgeName,
                topicLabel: topicLabels.join(', ') || 'General ESG feedback',
                pledgeSnippet: pledgeText.length > 90 ? `${pledgeText.slice(0, 87)}...` : pledgeText
            };
        })
    };
}
const sharp = require('sharp');

// ==================== 1. DIRECTORY SETUP ====================
// Ensure upload directories exist
const uploadsDir = path.join(paths.UPLOADS, 'photos');
const processedDir = path.join(paths.UPLOADS, 'processed');
// <Jun Kai/> the page shows it above its Submit button, and the answers and the pledge are still there
const PHOTO_NOT_SAVED = 'Your photo could not be saved, but your answers are still here. Go back and continue without a photo, or ask a staff member.'; // <Jun Kai/>
const lostFoundUploadsDir = path.join(paths.UPLOADS, 'lost-found'); // Lost & Found item photos (DONE BY NICK)
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    console.log('Created uploads directory:', uploadsDir);
}
if (!fs.existsSync(processedDir)) {
    fs.mkdirSync(processedDir, { recursive: true });
    console.log('Created processed directory:', processedDir);
}
if (!fs.existsSync(lostFoundUploadsDir)) { // Lost & Found item photo upload directory (DONE BY NICK)
    fs.mkdirSync(lostFoundUploadsDir, { recursive: true });
    console.log('Created Lost & Found uploads directory:', lostFoundUploadsDir);
}

function parsePhotoDataUrl(photo, fallbackMime = 'image/png') { // changes made by nick
    const match = String(photo || '').match(/^data:(image\/(?:png|gif|jpeg|webp));base64,(.+)$/);
    if (!match) {
        return {
            mimeType: fallbackMime,
            extension: fallbackMime === 'image/gif' ? 'gif' : fallbackMime === 'image/jpeg' ? 'jpg' : fallbackMime === 'image/webp' ? 'webp' : 'png',
            base64Data: String(photo || '').replace(/^data:image\/png;base64,/, '')
        };
    }

    const mimeType = match[1];
    return {
        mimeType,
        extension: mimeType === 'image/gif' ? 'gif' : mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png',
        base64Data: match[2]
    };
}

function sanitizeLostFoundPhotoName(name) { // Lost & Found photo filename cleanup (DONE BY NICK)
    return String(name || 'item-photo')
        .slice(0, 200) // <Jun Kai/> the patterns below get slow on a very long name; only 48 characters are kept anyway
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-z0-9_-]+/gi, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'item-photo';
}

async function saveLostFoundItemPhoto(report) { // Optional Lost & Found item photo upload (DONE BY NICK)
    const photoDataUrl = report.itemPhotoDataUrl || report.photoDataUrl || report.photo;
    if (!photoDataUrl) return {};

    const parsedPhoto = parsePhotoDataUrl(photoDataUrl);
    const allowedMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    if (!allowedMimeTypes.has(parsedPhoto.mimeType)) {
        throw new Error('Lost & Found item photo must be PNG, JPEG, GIF, or WebP.');
    }

    const photoBuffer = Buffer.from(parsedPhoto.base64Data, 'base64');
    const maxBytes = 4 * 1024 * 1024;
    if (photoBuffer.length > maxBytes) {
        throw new Error('Lost & Found item photo must be 4MB or smaller.');
    }
    if (!isPicture(photoBuffer)) { // <Jun Kai/> words or an empty value were saved as a .png that nothing can open
        throw new Error('Lost & Found item photo could not be read.');
    }

    const safeBaseName = sanitizeLostFoundPhotoName(report.itemPhotoName || report.photoName);
    const filename = `${safeBaseName}_${Date.now()}.${parsedPhoto.extension}`;
    const filepath = path.join(lostFoundUploadsDir, filename);
    await fs.promises.writeFile(filepath, photoBuffer, { flush: true }); // <Jun Kai/>

    return {
        itemPhotoPath: `/uploads/lost-found/${filename}`,
        itemPhotoOriginalName: String(report.itemPhotoName || report.photoName || filename).slice(0, 255)
    };
}

function parseBoomerangFrameDataUrl(frame) { // Backend GIF frame parser - changes made by nick
    const parsedFrame = parsePhotoDataUrl(frame);
    if (!['image/png', 'image/jpeg'].includes(parsedFrame.mimeType)) {
        throw new Error('Boomerang frames must be PNG or JPEG images.');
    }

    return Buffer.from(parsedFrame.base64Data, 'base64');
}

async function buildBoomerangGifBuffer(frameDataUrls, delayMs) { // Backend animated GIF generation - changes made by nick
    if (!Array.isArray(frameDataUrls) || frameDataUrls.length < 2) {
        throw new Error('At least two boomerang frames are required.');
    }

    const safeDelayMs = Math.max(40, Math.min(300, Number(delayMs) || 90));
    const selectedFrames = frameDataUrls.slice(0, 24).map(parseBoomerangFrameDataUrl);
    // <Jun Kai start> one after the other, so a boomerang never takes more than one thread, and a frame that is refused ends it
    const normalizedFrames = [];
    for (const frameBuffer of selectedFrames) normalizedFrames.push(await boomerangLimits.readFrame(frameBuffer));
    // <Jun Kai end>

    return sharp(normalizedFrames, { join: { animated: true } })
        .gif({
            delay: normalizedFrames.map(() => safeDelayMs),
            loop: 0,
            colours: 256,
            dither: 1,
            effort: 4, // <Jun Kai/> it was 7: five times the work for a picture that looks the same
            reuse: false,
            interFrameMaxError: 0,
            keepDuplicateFrames: true
        })
        .toBuffer();
}

// ==================== 2. QUESTION MANAGEMENT ROUTES ====================
// Get active questions for feedback form
router.get('/questions', (req, res) => {
    console.debug('📋 Fetching active questions for feedback form...');
    
    const query = `
        SELECT 
            q.id,
            q.question_text,
            q.question_type,
            q.is_required,
            q.display_order,
            q.is_active,
            qo.id as option_id,
            qo.option_label,
            qo.display_order as option_order
        FROM questions q
        LEFT JOIN question_options qo ON q.id = qo.question_id
        WHERE q.is_active = 1
        ORDER BY q.display_order ASC, qo.display_order ASC
    `;
    
    db.all(query, [], (err, rows) => {
        if (err) {
            console.error('❌ Error fetching questions:', err);
            return res.json({
                success: true,
                questions: []
            });
        }
        
        // Group questions and their options
        const questionsMap = new Map();
        
        rows.forEach(row => {
            if (!questionsMap.has(row.id)) {
                questionsMap.set(row.id, {
                    id: row.id,
                    question_text: row.question_text,
                    question_type: row.question_type,
                    is_required: row.is_required === 1,
                    display_order: row.display_order,
                    is_active: row.is_active === 1,
                    options: []
                });
            }
            
            // Add option if it exists (for choice questions)
            if (row.option_id && row.option_label) {
                const question = questionsMap.get(row.id);
                question.options.push({
                    id: row.option_id,
                    option_label: row.option_label,
                    display_order: row.option_order
                });
            }
        });
        
        const questions = Array.from(questionsMap.values());
        
        console.debug(`✅ Found ${questions.length} active questions for feedback form`);
        
        res.json({
            success: true,
            questions: questions
        });
    });
});

// ==================== 3. PHOTO UPLOAD ROUTES ====================
// Upload and save raw photo
router.post('/save-photo', requestLimit.kioskForms, (req, res) => {
    try {
        const { photo, userName, device } = formInput.cleanPhotoForm(req.body); // <Jun Kai/>
        // Enforce capture feature flags and photo size validation before saving raw photos (DONE BY CAEDEN)
        const { featureFlags, validationRules } = parametersConfigStore.readParametersConfig();
        const captureEnabled = device === 'mobile'
            ? featureFlags.photoUploadEnabled !== false
            : featureFlags.cameraCaptureEnabled !== false;

        if (!captureEnabled) {
            return res.status(403).json({ error: 'Photo capture is disabled by feature flag' });
        }
        
        if (!photo) {
            return res.status(400).json({ error: 'No photo data provided' });
        }

        // Convert base64 to buffer - changes made by nick
        const parsedPhoto = parsePhotoDataUrl(photo);
        const buffer = Buffer.from(parsedPhoto.base64Data, 'base64');
        if (!isPngOrJpeg(buffer)) return res.status(400).json({ error: UNREADABLE }); // <Jun Kai/> the page sends PNG only
        // <Jun Kai start>
        const maxMb = pageMadeMb(validationRules);
        if (buffer.length > maxMb * 1024 * 1024) return res.status(400).json({ error: `Photo exceeds ${maxMb}MB limit` });
        // <Jun Kai end>

        // Generate filename with user name, device, and timestamp
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const safeUserName = userName ? userName.replace(/[^a-zA-Z0-9]/g, '_') : 'anonymous';
        // <Jun Kai start> only letters, digits, - and _ from the request reach the file name, so it cannot leave the folder
        const safeDevice = String(device || 'device').replace(/[^a-zA-Z0-9_-]/g, '_');
        const filename = `${safeUserName}_${safeDevice}_${timestamp}_${photoCode()}.${parsedPhoto.extension}`;
        // <Jun Kai end>
        const filepath = insideUploads(`photos/${filename}`); // <Jun Kai/> never a path out of the uploads folder

        // Save the file
        fs.mkdirSync(uploadsDir, { recursive: true }); // <Jun Kai/> somebody can have deleted the folder since the start
        fs.writeFileSync(filepath, buffer, { flush: true }); // <Jun Kai/> on the disk before the sign off is saved: a power cut must not leave a row with an empty photo

        console.debug(`Photo saved (${buffer.length} bytes)`); // <Jun Kai/> its name holds the name of the visitor
        uploadsGate.remember(req, `photos/${filename}`); // <Jun Kai/> for the photo download on the thank-you page
        
        res.json({ 
            success: true, 
            message: 'Photo saved successfully',
            filename: filename,
            photoId: filename,
            device: device
        });
    } catch (error) {
        console.error('Error saving photo:', error);
        res.status(500).json({ error: PHOTO_NOT_SAVED }); // <Jun Kai/>
    }
});

// Save processed photo with overlay
router.post('/save-processed-photo', requestLimit.kioskForms, async (req, res) => {
    try {
        const { photo, boomerangFrames, boomerangFrameDelayMs, userName, device, theme, captureMode, expectedFormat } = formInput.cleanPhotoForm(req.body); // <Jun Kai/>
        // Enforce capture feature flags and photo size validation before saving processed photos (DONE BY CAEDEN)
        const { featureFlags, validationRules } = parametersConfigStore.readParametersConfig();
        const captureEnabled = device === 'mobile'
            ? featureFlags.photoUploadEnabled !== false
            : featureFlags.cameraCaptureEnabled !== false;

        if (!captureEnabled) {
            return res.status(403).json({ error: 'Photo processing is disabled by feature flag' });
        }
        
        const requiresGif = captureMode === 'boomerang' || expectedFormat === 'gif'; // changes made by nick
        if (!photo && !requiresGif) {
            return res.status(400).json({ error: 'No processed photo data provided' });
        }
        // <Jun Kai start> a boomerang without frames and without a picture was saved as an empty file
        if (!photo && !boomerangFrames) return res.status(400).json({ error: 'No processed photo data provided' });
        // <Jun Kai end>

        const configuredMaxBytes = (Number(validationRules.maxPhotoFileSizeMb) || 5) * 1024 * 1024;
        let buffer;
        let extension;
        let mimeType;

        if (requiresGif) {
            if (Array.isArray(boomerangFrames) && boomerangFrames.length >= 2) {
                buffer = await boomerangLimits.inTurn(() => buildBoomerangGifBuffer(boomerangFrames, boomerangFrameDelayMs)); // <Jun Kai/>
                extension = 'gif';
                mimeType = 'image/gif';
            } else {
                // <Jun Kai start> the page sends the frames. A finished GIF from anywhere else can take very long to read
                return res.status(400).json({ error: 'The boomerang could not be read. Please go back and take it again.' });
                // <Jun Kai end>
            }
        } else {
            // Convert base64 to buffer for normal processed PNG/JPEG photos - changes made by nick
            const parsedPhoto = parsePhotoDataUrl(photo);
            buffer = Buffer.from(parsedPhoto.base64Data, 'base64');
            if (!isPngOrJpeg(buffer)) return res.status(400).json({ error: UNREADABLE }); // <Jun Kai/>
            extension = parsedPhoto.extension;
            mimeType = parsedPhoto.mimeType;
        }

        const maxBytes = mimeType === 'image/gif'
            ? Math.max(configuredMaxBytes, 15 * 1024 * 1024)
            : pageMadeMb(validationRules) * 1024 * 1024; // <Jun Kai/> Allow email-friendly animated boomerang GIFs - changes made by nick
        if (buffer.length > maxBytes) {
            const limitMb = Math.round(maxBytes / (1024 * 1024));
            return res.status(400).json({ error: `Processed photo exceeds ${limitMb}MB limit` });
        }

        // Generate filename for processed photo
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const safeUserName = userName ? userName.replace(/[^a-zA-Z0-9]/g, '_') : 'anonymous';
        // <Jun Kai start> only letters, digits, - and _ from the request reach the file name, so it cannot leave the folder
        const safeDevice = String(device || 'device').replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeTheme = String(theme || 'theme').replace(/[^a-zA-Z0-9_-]/g, '_');
        const filename = `${safeUserName}_${safeDevice}_${safeTheme}_processed_${timestamp}_${photoCode()}.${extension}`;
        // <Jun Kai end>
        const filepath = insideUploads(`processed/${filename}`); // <Jun Kai/>

        // Save the processed file
        fs.mkdirSync(processedDir, { recursive: true }); // <Jun Kai/>
        fs.writeFileSync(filepath, buffer, { flush: true }); // <Jun Kai/>

        console.debug(`Processed photo saved (${buffer.length} bytes)`); // <Jun Kai/>
        uploadsGate.remember(req, `processed/${filename}`); // <Jun Kai/>
        
        res.json({ 
            success: true, 
            message: 'Processed photo saved successfully',
            filename: filename,
            processedPhotoId: filename,
            device: device,
            theme: theme
        });
    } catch (error) {
        console.error('Error saving processed photo:', error);
        res.status(500).json({ error: PHOTO_NOT_SAVED }); // <Jun Kai/>
    }
});

// ==================== 4. FEEDBACK SUBMISSION ROUTES ====================
// Save a Lost & Found report without interrupting feedback progress - changes made by nick
// <Jun Kai start>
// an error of the disk or of the database has a code, or the mark "fatal", and names folders of the server or the address
// of the database. It is only printed here; the other errors were written for the visitor
const forVisitor = (err, plain) => (err.code || err.fatal ? plain : err.message);
// <Jun Kai end>
router.post('/lost-found', requestLimit.kioskForms, async (req, res) => {
    const body = req.body || {};
    const report = body.report || body;
    // <Jun Kai start>
    const problem = formInput.lostFoundProblem(report, body.feedbackProgress);
    if (problem) return res.status(400).json({ success: false, error: problem });
    // <Jun Kai end>

    let itemPhoto = {};
    try {
        itemPhoto = await saveLostFoundItemPhoto(report); // Store optional item photo before creating report (DONE BY NICK)
    } catch (photoError) {
        console.error('Error saving Lost & Found item photo:', photoError);
        return res.status(400).json({ success: false, error: forVisitor(photoError, 'The photo of the item could not be saved. Please try again, or send the report without it.') }); // <Jun Kai/>
    }

    lostFoundStore.createLostFoundReport({
        type: report.type,
        item: report.item,
        location: report.location,
        contact: report.contact,
        details: report.details,
        itemPhotoPath: itemPhoto.itemPhotoPath,
        itemPhotoOriginalName: itemPhoto.itemPhotoOriginalName,
        currentPage: report.activePageId || report.currentPage,
        feedbackProgress: body.feedbackProgress
    }, (err, result) => {
        if (err) {
            console.error('Error saving Lost & Found report:', err);
            return res.status(400).json({ success: false, error: forVisitor(err, 'The report could not be saved. Please try again, or tell a staff member.') }); // <Jun Kai/>
        }

        if (typeof emailService.sendLostFoundAlertEmail === 'function') { // Staff notification for new Lost & Found report (DONE BY NICK)
            setImmediate(() => {
                emailService.sendLostFoundAlertEmail(result.report).catch((emailError) => {
                    console.warn('Lost & Found alert email was not sent:', emailError.message);
                });
            });
        }

        res.json({
            success: true,
            reportId: result.id,
            trackingCode: result.trackingCode,
            itemPhotoPath: itemPhoto.itemPhotoPath || null,
            message: `Lost & Found report saved. Tracking code: ${result.trackingCode}.`
        });
    });
});

router.use('/submit-feedback', recentSignOff.watch); // <Jun Kai/> who may see the visitor passport of this email
// Submit complete feedback with retention and email
router.post('/submit-feedback', requestLimit.kioskForms, async (req, res) => {
    const startTime = Date.now();
    const requestBody = req.body || {};
    // <Jun Kai start> before anything else looks at a value: a list or an object where text is expected could end the whole
    // server later, inside a database callback, and a very long email makes the email pattern slow enough to hold it up
    const refused = formInput.cleanSignOff(requestBody);
    if (refused.length > 0) return res.status(400).json({ success: false, message: 'Feedback validation failed', errors: refused });
    // <Jun Kai end>
    const userData = requestBody.userData || {};
    const device = requestBody.device || 'unknown';
    const theme = requestBody.theme || 'unknown';
    requestBody.retention = 'longterm';
    const retention = requestBody.retention;
    let savedId = null; // <Jun Kai/> the id of the feedback, once the database has confirmed that it is saved
    
    try {
        const normalizedRetention = normalizeRetentionSelection(retention);
        // Centralized feature flag and validation rule enforcement for feedback submission (DONE BY CAEDEN)
        const parameterConfig = parametersConfigStore.readParametersConfig();
        const featureFlags = parameterConfig.featureFlags || {};
        const validationRules = parameterConfig.validationRules || {};
        const { pledgePresets = [], allowMultiplePledges = false } = parameterConfig.contentSettings || {};
        const validation = validateFeedbackSubmission(requestBody, validationRules, featureFlags, pledgePresets, allowMultiplePledges === true);

        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                message: 'Feedback validation failed',
                errors: validation.errors
            });
        }

        // <Jun Kai start> after the rules above, so a photo name that is not accepted never costs the visitor the sign off
        await photoOwner.keepOwnPhotos(req, userData, db);
        // <Jun Kai end>

        // The pledge is always required, so topics are always read from the submission (zihan)
        const normalizedPledgeTopics = normalizePledgeTopics(userData);
        userData.pledgeTopics = normalizedPledgeTopics;
        userData.pledgeTopic = normalizedPledgeTopics[0] || '';

        const badgeSummaries = emailService.getBadgeSummaries(userData);
        const badgeSummary = badgeSummaries[0] || emailService.getBadgeSummary(userData);

        // Use the connection address, never an address or VIP flag supplied by the form.
        const vipTablet = isVipTabletSubmission(parameterConfig.contentSettings?.vipTabletIp, req.socket.remoteAddress);
        const asked = await openSignOffs.askAgain(userData, requestBody.signOffMark, db.getInTime, requestBody); // <Jun Kai/> a second tap: is the first try saved?
        const { dailyLimitCheck, visitorNumber, result } = await enqueueFeedbackSubmission(async () => {
            // <Jun Kai start> a second tap: it stops here while the first try is not known, and when that one was found
            // saved after all, this answer, this visitor number and this email belong to it
            const firstTry = openSignOffs.firstTry(userData, asked, requestBody.signOffMark, requestBody);
            if (firstTry) return { dailyLimitCheck: { allowed: true }, visitorNumber: firstTry.visitorNumber, result: firstTry };
            // <Jun Kai end>
            const saveDone = await saveGate.enterSave();
            try {
                const dailyLimitCheck = await checkDailySubmissionLimit(userData.email, validationRules);
                if (!dailyLimitCheck.allowed) return { dailyLimitCheck };

                const visitorNumber = await getActiveFeedbackCountForVisitorNumber();
                userData.visitorNumber = visitorNumber; // <Jun Kai/> kept for a second tap (openSignOffs.js)
                const result = await new Promise((resolve, reject) => {
                    db.withTransaction(
                        (tx, finish) => saveFeedbackToDatabase(tx, userData, device, theme, normalizedRetention, vipTablet, finish),
                        (error, saved) => error ? reject(error) : resolve(saved)
                    );
                });
                openSignOffs.keep(userData, requestBody.signOffMark, result, requestBody); // <Jun Kai/> its answer can get lost on the way to the tablet
                return { dailyLimitCheck, visitorNumber, result };
            } finally {
                saveDone();
            }
        });
        // <Jun Kai start>
        // printed after the commit: a line that says "saved" before it can be about a lost feedback
        if (result) {
            savedId = result.feedbackId;
            if (!result.changed) console.log(`✅ Saved feedback with ID: ${forLog(savedId)}, Retention: ${forLog(normalizedRetention)}, Pledge: ${userData.pledge ? 'Yes (' + forLog(userData.pledge.length) + ' chars)' : 'No'}`);
        }
        // <Jun Kai end>

        if (!dailyLimitCheck.allowed) {
            const one = dailyLimitCheck.usedToday === 1; // <Jun Kai/>
            return res.status(429).json({
                success: false,
                message: `Daily feedback limit reached for this email. You can submit ${dailyLimitCheck.limit} feedback form${dailyLimitCheck.limit === 1 ? '' : 's'} per day.`,
                errors: [{
                    field: 'email',
                    // <Jun Kai/> it can be the visitor whose first answer got lost, so it says that the sign off is saved
                    message: `${one ? 'A sign off' : `${dailyLimitCheck.usedToday} sign offs`} with this email address ${one ? 'is' : 'are'} saved today already. If ${one ? 'it is' : 'they are'} yours, you are done. If not, go back and use your own email address.`
                }],
                dailyLimit: dailyLimitCheck
            });
        }
        
        console.debug('📝 Feedback submitted:', { // <Jun Kai/> never the name of the visitor
            email: userData.email ? emailForLog(userData.email) : '', // <Jun Kai/> never the full address in the terminal
            device: device,
            theme: theme,
            retention: normalizedRetention
        });

        const responseData = {
            success: true, 
            message: 'Feedback submitted successfully',
            data: {
                userName: userData.name,
                email: userData.email,
                device: device,
                theme: theme,
                retention: normalizedRetention,
                submittedAt: new Date().toISOString(),
                emailQueued: false,
                badgeKey: badgeSummary.badgeKey,
                badgeName: badgeSummaries.map(badge => badge.badgeName).join(', ') || badgeSummary.badgeName,
                badgeColor: badgeSummary.badgeColor,
                badgeKeys: badgeSummaries.map(badge => badge.badgeKey),
                badges: badgeSummaries,
                visitorNumber
            }
        };
        
        // Check if the combined visitor email should be queued. Photo is optional; badge/passport details still send without it.
        const shouldQueueEmail = isValidEmail(userData.email) &&
            mailAccount.ofFile() !== 'not-set-up' && // <Jun Kai/> every other state is tried: this server can still hold the login that worked last
            (featureFlags.thankYouEmailEnabled !== false || featureFlags.badgeEmailEnabled !== false);
        
        if (shouldQueueEmail) {
            responseData.data.emailQueued = true;
            responseData.data.emailQueuedMessage = 'Combined thank-you and visitor passport email will be sent shortly';
            responseData.data.combinedEmailQueued = true;
        }
        
        // <Jun Kai start> a second tap with something changed, or without a name: what is saved can be other words, or the sign off
        // of somebody else. The first one is saved, and nobody is thanked for what is not
        if (result.changed || result.anybody) {
            if (!result.entry.thanked) result.entry.trace?.answered(responseData); // the row of the first try still learns whether an email is due
            res.status(409);
            Object.assign(responseData, { success: false, message: result.changed ? openSignOffs.SAVED_FIRST : openSignOffs.ALREADY_SAVED });
            delete responseData.data;
        }
        // <Jun Kai end>
        if (!openSignOffs.firstThanks(result, responseData)) return res.json(responseData); // <Jun Kai/> one more tap: the walls and the email are done
        // The save is committed before the kiosk shows success.
        res.json(responseData);
        console.debug(`✅ Feedback saved and response sent in ${Date.now() - startTime}ms`);
        try {
            require('../tree/routes').nudgeTreeScreens();
        } catch (error) {
            console.warn('Tree screens not told of the new feedback:', error.message);
        }
        if (result.entry && (!shouldQueueEmail || !await openSignOffs.emailIsDue(result.feedbackId, userData, db.getInTime, sendingAgain))) return; // <Jun Kai/> a second tap: staff can have sent it
        if (result.changed) return void emailOfFirst(result.feedbackId); // <Jun Kai/> this tap holds other words than the record

        // Send combined visitor email AFTER database is committed.
        if (shouldQueueEmail && result && result.feedbackId) {
            const photoToSend = plainName(userData.processedPhotoId) || plainName(userData.photoId) || null; // <Jun Kai/> never a path out of the uploads folder

            console.debug(`📧 Starting thank-you email for ${emailForLog(userData.email)}...`); // <Jun Kai/>

            setImmediate(async () => {
                let wentOut = false; // <Jun Kai/>
                try {
                    const emailResult = await emailService.sendThankYouEmail(
                        userData.name,
                        userData.email,
                        photoToSend,
                        userData.pledge || '',
                        {
                            visitDate: new Date().toISOString(),
                            pledgeTopic: userData.pledgeTopic || '',
                            pledgeTopics: userData.pledgeTopics || [],
                            retention: normalizedRetention,
                            includeBadge: featureFlags.badgeEmailEnabled !== false,
                            badgeKey: badgeSummary.badgeKey,
                            badgeName: badgeSummary.badgeName,
                            badgeNames: badgeSummaries.map(badge => badge.badgeName).join(', '),
                            badgeColor: badgeSummary.badgeColor,
                            badgeKeys: badgeSummaries.map(badge => badge.badgeKey),
                            badges: badgeSummaries,
                            treeLeafMessage: 'Your virtual leaf has been added to the RP Xperience Centre digital tree.'
                        }
                    );
                    wentOut = emailResult.success; // <Jun Kai/>

                    if (emailResult.success) {
                        console.log(`✅ Thank-you email sent to ${emailForLog(userData.email)}`); // <Jun Kai/>

                        // Update email flag (separate query, non-blocking)
                        db.run(
                            'UPDATE feedback SET email_sent = 1, email_sent_at = CURRENT_TIMESTAMP WHERE id = ?',
                            [result.feedbackId],
                            function(err) {
                                if (err) {
                                    console.error(`⚠️ Email flag update failed:`, err.message);
                                } else {
                                    console.debug(`✅ Email flag updated for feedback ${result.feedbackId}`);
                                }
                            }
                        );
                    } else {
                        console.error(`❌ Thank-you email failed:`, emailResult.error);
                    }
                } catch (emailError) {
                    console.error(`❌ Thank-you email exception:`, emailError.message);
                } finally {
                    if (result.entry) againIn(result.feedbackId, wentOut); // <Jun Kai/> a second tap: from now on staff can send it
                }
            });
        }
    } catch (error) {
        console.error('❌ Error in submit-feedback:', error);
        if (res.headersSent) return; // <Jun Kai/> the visitor has the answer already, and a second one cannot be sent
        if (error?.commitUnknown) openSignOffs.remember(userData, error, requestBody); // <Jun Kai/> before the next save of the line starts
        const errorResponseTime = Date.now() - startTime;
        console.log(`⚠️ Error response sent in ${errorResponseTime}ms`);
        
        // <Jun Kai start> "try again" only when nothing was saved, or the visitor is saved twice. The page shows the message
        const [message, reason] = savedId
            ? ['Your feedback is saved, so please do not send it again. The kiosk could not show the last page.', 'The feedback is saved, but the answer could not be finished.']
            : error?.commitUnknown
                ? ['The kiosk could not check whether your feedback was saved. Please tell a staff member before you send it again.', 'It is not known whether the feedback was saved.']
                : ['Feedback could not be submitted. Please try again.', 'The feedback could not be saved.'];
        res.status(500).json({ success: false, message, error: reason }); // the error itself is only printed above
        // <Jun Kai end>
    }
});

// Send email endpoint (manual)
router.post('/send-email', auth.requireAuth, async (req, res) => { // <Jun Kai/> signed-in admins only: it sends mail to any address
    try {
        const { name, email, photoFilename, pledgeText } = req.body;
        
        if (!name || !email) {
            return res.status(400).json({
                success: false,
                error: 'Missing required fields: name or email'
            });
        }
        
        console.log(`📧 Manual email request for ${emailForLog(email)} ${photoFilename ? 'with' : 'without'} a photo`); // <Jun Kai/> the name of the file holds the name of the visitor

        const result = await emailService.sendEmailAndUpdateFlag(
        db,
        name,
        email,
        photoFilename,
        pledgeText || ''
        );

        if (result.success) {
            res.json({
                success: true,
                message: 'Email sent successfully',
                data: result
            });
        } else {
            res.status(500).json({
                success: false,
                error: 'Failed to send email',
                details: result.error
            });
        }
        
    } catch (error) {
        console.error('Error sending email:', error);
        res.status(500).json({
            success: false,
            error: 'Internal server error',
            details: error.message
        });
    }
});

// <Jun Kai start> the thank you email as the record has it, for "Send the email again" and for a first try (emailOfFirst)
const RECORD_SQL = `
        SELECT f.*, u.name, u.email_encrypted 
        FROM feedback f 
        JOIN users u ON f.user_id = u.id 
        WHERE f.id = ?
    `;
async function emailOfRecord(feedback, email) {
    // <Jun Kai end>
    const photoFilename = feedback.processed_photo_path 
        ? feedback.processed_photo_path.split('/').pop()
        : feedback.photo_path ? feedback.photo_path.split('/').pop() : null;

    let metadata = {};
    try {
        metadata = feedback.metadata ? Object(JSON.parse(feedback.metadata)) : {}; // <Jun Kai/> a damaged one can hold the word null
    } catch {
        metadata = {};
    }

    const retryPledgeTopics = normalizePledgeTopics({
        pledgeTopic: metadata.pledgeTopic || '',
        pledgeTopics: metadata.pledgeTopics || []
    });
    const retryBadges = emailService.getBadgeSummaries({
        pledge: feedback.comment || metadata.pledge || '',
        pledgeTopic: metadata.pledgeTopic || '',
        pledgeTopics: retryPledgeTopics
    });
    const retryBadgeSummary = retryBadges[0] || emailService.getBadgeSummary({
        pledge: feedback.comment || metadata.pledge || '',
        pledgeTopic: metadata.pledgeTopic || ''
    });
    const parameterConfig = parametersConfigStore.readParametersConfig();
    const retryFeatureFlags = parameterConfig.featureFlags || {};

    return emailService.sendThankYouEmail(
        feedback.name,
        email,
        photoFilename,
        feedback.comment || metadata.pledge || '',
        {
            visitDate: feedback.created_at,
            pledgeTopic: metadata.pledgeTopic || '',
            pledgeTopics: retryPledgeTopics,
            retention: feedback.data_retention || metadata.retention || '',
            includeBadge: retryFeatureFlags.badgeEmailEnabled !== false,
            badgeKey: retryBadgeSummary.badgeKey,
            badgeName: retryBadgeSummary.badgeName,
            badgeNames: retryBadges.map(badge => badge.badgeName).join(', '),
            badgeColor: retryBadgeSummary.badgeColor,
            badgeKeys: retryBadges.map(badge => badge.badgeKey),
            badges: retryBadges,
            treeLeafMessage: 'Your virtual leaf has been added to the RP Xperience Centre digital tree.'
        }
    );
}

// <Jun Kai start>
// The visitor sent the same sign off again with something changed, and the first one never got its email. Staff cannot send it meanwhile (sendingAgain)
async function emailOfFirst(id) {
    let wentOut = false;
    try {
        const feedback = await new Promise((resolve, reject) => db.get(RECORD_SQL, [id], (error, row) => (row ? resolve(row) : reject(error || new Error('the record is gone')))));
        const answer = await emailOfRecord(feedback, auth.decryptEmail(feedback.email_encrypted));
        wentOut = answer.success;
        if (wentOut) db.run('UPDATE feedback SET email_sent = 1, email_sent_at = CURRENT_TIMESTAMP WHERE id = ?', [id], (error) => { if (error) console.error('⚠️ Email flag update failed:', error.code || error.name); });
        else console.error('❌ Thank-you email failed:', answer.error);
    } catch (error) {
        console.error('❌ The thank you of a first try could not be made from its record:', error.code || error.name);
        const trace = traceContext.current();
        traceContext.note(trace, 'email_start');
        traceContext.note(trace, 'email_done', { success: false, refused: true }); // refused: not a fault of the mail server
    } finally { againIn(id, wentOut); }
}
// <Jun Kai end>

// Retry sending email for feedback entry
// <Jun Kai start> signed-in admins only. "Send the email again" on the journey sheet (frontend/admin/js/maintenanceSignOff.js)
// refused: nothing was sent, and error is a sentence for staff. Without it nobody knows whether it was sent, and error is what
// the mail server said, which can hold the address of the visitor
const sendingAgain = new Map(); // the records whose email is on its way (false) or went out in the last 2 minutes (true), so a second press or a second PC does not send another one
const AGAIN_MS = 2 * 60 * 1000;
// the email of this record has ended: one that failed can be sent again at once
function againIn(id, wentOut) {
    if (!wentOut) return sendingAgain.delete(id);
    sendingAgain.set(id, true);
    return setTimeout(() => sendingAgain.delete(id), AGAIN_MS).unref();
}
router.post('/feedback/:id/retry-email', auth.requireAuth, async (req, res) => {
    const refuse = (status, why) => res.status(status).json({ success: false, refused: true, error: `${why}, so nothing was sent.` });
    // <Jun Kai end>
    const { id } = req.params;
    
    db.get(RECORD_SQL, [id], async (err, feedback) => { // <Jun Kai/>
        // <Jun Kai start>
        if (err) return refuse(500, 'The record could not be read');
        if (!feedback) return refuse(404, 'The record is not there any more');
        if (!feedback.email_encrypted) return refuse(400, 'No email address is stored');
        // <Jun Kai end>
        
        // Decrypt email for sending
        let email;
        try {
            email = auth.decryptEmail(feedback.email_encrypted);
        } catch (error) {
            console.error('❌ Failed to decrypt email:', error);
            return refuse(500, 'The stored address could not be read'); // <Jun Kai/>
        }
        // <Jun Kai start>
        if (sendingAgain.has(feedback.id)) return res.status(409).json({ success: false, refused: true, error: 'Another try is running, or one went out in the last 2 minutes, so it was not sent a second time.' });
        sendingAgain.set(feedback.id, false); // before the next wait, so a press at the same moment is refused
        const stop = await require('../trace/signOffNow').noResend(feedback).catch((error) => {
            console.error('❌ An email was not sent again, because the first try could not be read:', error.code || error.name);
            return [500, 'Whether an email went out already could not be read'];
        });
        if (stop) {
            sendingAgain.delete(feedback.id);
            return refuse(...stop);
        }
        let wentOut = false;
        // <Jun Kai end>
        
        try {
            const emailResult = await emailOfRecord(feedback, email); // <Jun Kai/>
            wentOut = emailResult.success; // <Jun Kai/>
            if (emailResult.success) {
                db.run(
                    'UPDATE feedback SET email_sent = 1, email_sent_at = CURRENT_TIMESTAMP WHERE id = ?',
                    [id],
                    (err) => {
                        res.json({
                            success: true,
                            emailSent: true,
                            flagUpdated: !err
                        });
                    }
                );
            } else {
                res.json({
                    success: false,
                    refused: Boolean(emailResult.refused || emailResult.switchedOff), // <Jun Kai/> the limit of the kiosk, or both emails are switched off
                    error: emailResult.refused || emailResult.switchedOff ? emailResult.error : 'Nothing confirmed that it was sent.', // <Jun Kai/> the words of the mail server can hold the address
                    why: emailResult.why || null, said: mailWhy.said(emailResult.why), next: mailWhy.next(emailResult.why, req.session?.user?.role === 'system_admin', feedback.archive_status === 'archived' ? 'Archived Feedback' : 'Feedback') // <Jun Kai/> one word of a fixed list, its sentence and what comes before the next try
                });
            }
        } catch (error) {
            console.error('❌ The email could not be sent again:', error.code || error.name); // <Jun Kai/> its text can hold the address
            res.status(500).json({
                success: false,
                error: 'The email could not be made.' // <Jun Kai/>
            });
        } finally {
            // <Jun Kai start>
            againIn(feedback.id, wentOut);
            // <Jun Kai end>
        }
    });
});

// Test email endpoint
// <Jun Kai start> signed-in admins only, and a POST: a GET could be started from a link on another site
router.post('/test-email', auth.requireAuth, async (req, res) => {
    try {
        const testEmail = (req.body && req.body.email) || 'test@example.com';
// <Jun Kai end>
        
        console.log('🧪 Testing email service...');
        
        const result = await emailService.testEmailService(testEmail);
        
        res.json({
            success: result.success,
            message: result.success ? 'Email service test completed' : 'Email service test failed',
            data: result
        });
        
    } catch (error) {
        console.error('Error testing email:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to test email service',
            details: error.message
        });
    }
});

// Visitor-facing passport mapped by submitted email address.
router.post('/visitor-passport', requestLimit.visitorLookup, (req, res) => {
    const email = formInput.text(req.body?.email).trim().toLowerCase(); // <Jun Kai/> anything that is not text is no email

    if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, error: 'Valid email is required' });
    }

    // <Jun Kai start> only for the device that signed off with this email in the last 15 minutes, as the thank you page does.
    // Everybody else gets the answer for an email without a passport, so it does not tell who has been here.
    const noPassport = { success: true, passport: null, message: 'No previous passport records found for this email yet.' };
    if (!recentSignOff.signedOffHere(req, email)) return res.json(noPassport);
    // <Jun Kai end>

    const lookup = emailLookup.where(email); // <Jun Kai/>
    db.all(
        // <Jun Kai/> no name and no dates
        `SELECT id, email_encrypted, visit_count
         FROM users
         WHERE email_encrypted IS NOT NULL
           AND email_encrypted != ''${lookup.sql}`,
        lookup.params,
        (userErr, users) => {
            if (userErr) {
                console.error('Visitor passport user lookup failed:', userErr);
                return res.status(500).json({ success: false, error: 'Failed to load visitor passport' });
            }

            const matchingUsers = (users || []).filter((user) => {
                const decrypted = auth.tryDecryptEmail
                    ? auth.tryDecryptEmail(user.email_encrypted)
                    : (() => {
                        try {
                            return auth.decryptEmail(user.email_encrypted);
                        } catch {
                            return null;
                        }
                    })();
                return decrypted && decrypted.toLowerCase() === email;
            });

            if (matchingUsers.length === 0) {
                return res.json(noPassport); // <Jun Kai/>
            }

            const userIds = matchingUsers.map(user => user.id);
            const placeholders = userIds.map(() => '?').join(',');
            db.all(
                `
                SELECT
                    f.id,
                    f.comment,
                    f.metadata,
                    f.photo_path,
                    f.processed_photo_path,
                    f.email_sent,
                    f.created_at
                FROM feedback f
                WHERE f.user_id IN (${placeholders})
                  AND f.is_active = 1
                  AND f.archive_status = 'not_archived'
                ORDER BY f.created_at ASC, f.id ASC
                `,
                userIds,
                (feedbackErr, rows) => {
                    if (feedbackErr) {
                        console.error('Visitor passport feedback lookup failed:', feedbackErr);
                        return res.status(500).json({ success: false, error: 'Failed to load visitor passport' });
                    }

                    return res.json({
                        success: true,
                        passport: buildVisitorPassport(matchingUsers, rows || []) // <Jun Kai/>
                    });
                }
            );
        }
    );
});

// ==================== 5. DATABASE OPERATIONS ====================

// Validate email format
function isValidEmail(email) {
    if (!email || typeof email !== 'string') return false;
    if (email.length > 254) return false; // <Jun Kai/> no real email is longer, and a very long one makes the pattern slow
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return canArrive(email) && emailRegex.test(email); // <Jun Kai/> canArrive, first because the pattern is slow on a very long text
}

// Count active feedback rows to estimate the current visitor number - changes made by nick
// <Jun Kai/> get: a sign off asks with a limit, because visitors stand in line behind it
function getActiveFeedbackCountForVisitorNumber(get = db.getInTime) {
    return new Promise((resolve) => {
        // <Jun Kai start>
        // live feedback plus the feedback that archives and deletes removed, read in one statement (deletedCounts.js), so a
        // delete never hands a visitor number out twice; without the deleted_record_counts table it falls back to the count below
        get(deletedCounts.VISITOR_NUMBER_SQL, [], (totalErr, totalRow) => {
            const total = Number(totalRow?.count);
            if (!totalErr && Number.isFinite(total)) return resolve(total + 1);
            if (totalErr && !['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(totalErr.code)) return resolve(null);
        // <Jun Kai end>
        get('SELECT COUNT(*) AS count FROM feedback WHERE is_active = 1', [], (err, row) => { // <Jun Kai/>
            if (err) {
                get('SELECT COUNT(*) AS count FROM feedback', [], (fallbackErr, fallbackRow) => { // <Jun Kai/>
                    if (fallbackErr) {
                        console.warn('Visitor number count unavailable:', fallbackErr.message);
                        resolve(null);
                        return;
                    }

                    const fallbackCount = Number(fallbackRow?.count);
                    resolve(Number.isFinite(fallbackCount) ? fallbackCount + 1 : null);
                });
                return;
            }

            const count = Number(row?.count);
            resolve(Number.isFinite(count) ? count + 1 : null);
        });
        // <Jun Kai start>
        });
        // <Jun Kai end>
    });
}

function dbAllAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.allInTime(sql, params, (err, rows) => { // <Jun Kai/> with a limit, visitors stand in line behind this
            if (err) reject(err);
            else resolve(rows || []);
        });
    });
}

function dbGetAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.getInTime(sql, params, (err, row) => { // <Jun Kai/>
            if (err) reject(err);
            else resolve(row || null);
        });
    });
}

function getDailySubmissionLimit(validationRules = {}) {
    const configuredLimit = Number(validationRules.dailySubmissionLimitPerEmail ?? 1);
    if (!Number.isFinite(configuredLimit)) return 1;
    return Math.max(0, Math.floor(configuredLimit));
}

async function findUsersByEmail(email) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) return [];

    const lookup = emailLookup.where(normalizedEmail); // <Jun Kai/>
    const users = await dbAllAsync(
        `SELECT id, name, email_encrypted, visit_count, created_at, last_visit
         FROM users
         WHERE email_encrypted IS NOT NULL
           AND email_encrypted != ''${lookup.sql}`,
        lookup.params
    );

    return users.filter((user) => {
        const decrypted = auth.tryDecryptEmail
            ? auth.tryDecryptEmail(user.email_encrypted)
            : (() => {
                try {
                    return auth.decryptEmail(user.email_encrypted);
                } catch {
                    return null;
                }
            })();

        return decrypted && decrypted.toLowerCase() === normalizedEmail;
    });
}

async function checkDailySubmissionLimit(email, validationRules = {}) {
    const limit = getDailySubmissionLimit(validationRules);
    const normalizedEmail = String(email || '').trim().toLowerCase();

    if (limit <= 0 || !isValidEmail(normalizedEmail)) {
        return { allowed: true, limit, usedToday: 0 };
    }

    const matchingUsers = await findUsersByEmail(normalizedEmail);
    if (matchingUsers.length === 0) {
        return { allowed: true, limit, usedToday: 0 };
    }

    const userIds = matchingUsers.map(user => user.id);
    const placeholders = userIds.map(() => '?').join(',');
    const row = await dbGetAsync(
        `
        SELECT COUNT(*) AS count
        FROM feedback
        WHERE user_id IN (${placeholders})
          AND is_active = 1
          AND (archive_status = 'not_archived' OR archive_status IS NULL)
          AND DATE(CONVERT_TZ(created_at, '+00:00', '+08:00')) = DATE(CONVERT_TZ(NOW(), '+00:00', '+08:00'))
        `,
        userIds
    );
    const usedToday = Number(row?.count || 0);

    return {
        allowed: usedToday < limit,
        limit,
        usedToday
    };
}

// Save feedback to database with encrypted email
function saveFeedbackToDatabase(tx, userData, device, theme, retention, vipTablet, callback) {
    console.debug('💾 Saving feedback with pledge and retention:', {
        hasEmail: !!userData.email, // <Jun Kai/> never the name or the words of the visitor
        retention: retention,
        pledgeLength: userData.pledge ? userData.pledge.length : 0
    });
    
    tx.answerWithin?.(answerLimit.LIMITS.answerMs); // <Jun Kai/> visitors stand in line behind this save
    // Find user by email
    // <Jun Kai start> without an email nobody is looked for, so MySQL is told to read nobody: every visitor was sent here for nothing
    const lookup = userData.email ? emailLookup.where(userData.email) : { sql: ' AND FALSE', params: [] };
    // <Jun Kai end>
    tx.all(`SELECT * FROM users WHERE email_encrypted IS NOT NULL${lookup.sql}`, lookup.params, (err, allUsers) => {
        if (err) {
            console.error('Error fetching users:', err);
            return callback(err);
        }
        
        // Try to find matching user by decrypting emails. A returning visitor is the same email AND the same
        // name: a different name typed with an email already used (a family or class sharing one email, or a
        // test) is its own visitor, so its leaf on the 2D and 3D trees, the pledge board and the admin lists
        // show the name typed on that form, not the first one. The passport and the daily limit still gather
        // every visitor with that email (findUsersByEmail). (Wei Jie)
        const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
        let user = null;
        if (userData.email) {
            for (const u of allUsers) {
                try {
                    // Quietly skip old undecryptable emails during duplicate lookup. (Done by Caeden)
                    const decryptedEmail = auth.tryDecryptEmail
                        ? auth.tryDecryptEmail(u.email_encrypted)
                        : auth.decryptEmail(u.email_encrypted);
                    if (decryptedEmail && decryptedEmail.toLowerCase() === userData.email.toLowerCase()
                        && sameName(u.name, userData.name)) {
                        user = u;
                        break;
                    }
                } catch (error) {
                    // Skip invalid encrypted emails
                    continue;
                }
            }
        }
        
        if (!user) {
            // Create new user with encrypted email
            let encryptedEmail = null;
            if (userData.email && isValidEmail(userData.email)) {
                try {
                    encryptedEmail = auth.encryptEmail(userData.email);
                    console.debug('🔒 Email encrypted for new user');
                } catch (error) {
                    console.error('❌ Email encryption failed:', error);
                    return callback(new Error('Email encryption failed'));
                }
            }
            
            tx.run(
                'INSERT INTO users (name, email_encrypted, visit_count, last_visit) VALUES (?, ?, 1, CURRENT_TIMESTAMP)',
                [userData.name, encryptedEmail],
                function(err) {
                    if (err) {
                        console.error('Error creating user:', err);
                        return callback(err);
                    }
                    const userId = this.lastID;
                    console.debug(`✅ Created new user with ID: ${userId}${encryptedEmail ? ' (email encrypted)' : ''}`);
                    saveFeedbackRecord(userId).catch(callback);
                }
            );
        } else {
            // Update existing user
            let updateQuery, params;
            let encryptedEmail = null;
            
            if (user.email_encrypted) {
                // User already has encrypted email
                updateQuery = 'UPDATE users SET visit_count = visit_count + 1, last_visit = CURRENT_TIMESTAMP WHERE id = ?';
                params = [user.id];
            } else if (userData.email && isValidEmail(userData.email)) {
                // Encrypt email for existing user
                try {
                    encryptedEmail = auth.encryptEmail(userData.email);
                    updateQuery = 'UPDATE users SET visit_count = visit_count + 1, last_visit = CURRENT_TIMESTAMP, email_encrypted = ? WHERE id = ?';
                    params = [encryptedEmail, user.id];
                    console.debug(`🔒 Encrypting email for existing user ${user.id}`);
                } catch (error) {
                    console.error('❌ Email encryption failed:', error);
                    return callback(new Error('Email encryption failed'));
                }
            } else {
                // No email to update
                updateQuery = 'UPDATE users SET visit_count = visit_count + 1, last_visit = CURRENT_TIMESTAMP WHERE id = ?';
                params = [user.id];
            }
            
            tx.run(updateQuery, params, (err) => {
                if (err) {
                    console.error('Error updating user:', err);
                    return callback(err);
                }
                console.debug(`✅ Updated user ${user.id}, visit count: ${user.visit_count + 1}${!user.email_encrypted && encryptedEmail ? ' (email encrypted)' : ''}`);
                saveFeedbackRecord(user.id).catch(callback);
            });
        }
    });

    // Save feedback record (nested)
    async function saveFeedbackRecord(userId) {
        let pledgeAnalysis;
        try {
            pledgeAnalysis = await analyzePledgeSentiment(userData.pledge);
        } catch (error) {
            console.warn('Pledge sentiment analysis failed, auto-approving as neutral:', error.message);
            pledgeAnalysis = { sentiment: 'neutral', moderationStatus: 'approved', source: 'fallback' };
        }

        const saveId = crypto.randomUUID(); // <Jun Kai/> a new one for every save, so commitCheck.js knows this row again
        const metadata = JSON.stringify({
            saveId, // <Jun Kai/>
            device: device,
            theme: theme,
            retention: retention,
            photoId: userData.photoId,
            processedPhotoId: userData.processedPhotoId,
            captureMode: userData.captureMode || null, // Nick photo/boomerang analytics metadata (DONE BY NICK)
            photoSkipped: userData.photoSkipped === true, // Optional photo flow analytics metadata (DONE BY NICK)
            selectedFaceAccessory: userData.selectedFaceAccessory || null, // Face filter analytics metadata (DONE BY NICK)
            beautyFilterStrength: userData.beautyFilterStrength || null, // Beauty filter analytics metadata (DONE BY NICK)
            boomerangQuality: userData.boomerangQuality || null, // Boomerang quality analytics metadata (DONE BY NICK)
            classGroup: userData.classGroup || null,
            likedFeedback: userData.q2,
            improvementFeedback: userData.q3,
            pledge: userData.pledge,
            pledgePresetIds: userData.pledgePresetIds,
            vipTablet,
            pledgeTopic: userData.pledgeTopic || null,
            pledgeTopics: Array.isArray(userData.pledgeTopics) ? userData.pledgeTopics : normalizePledgeTopics(userData),
            badgeKeys: emailService.determineBadgeKeys(userData),
            pledgeSentiment: pledgeAnalysis.sentiment,
            pledgeSentimentConfidence: pledgeAnalysis.confidence,
            pledgeSentimentSource: pledgeAnalysis.source,
            pledgeStatus: pledgeAnalysis.moderationStatus
        });
        
        // <Jun Kai start> a name with a folder part or ".." is not saved, so no later delete or download can leave the uploads folder
        let photoPath = plainName(userData.photoId) ? `photos/${plainName(userData.photoId)}` : null;
        let processedPhotoPath = plainName(userData.processedPhotoId) ? `processed/${plainName(userData.processedPhotoId)}` : null;
        // <Jun Kai end>
        
        tx.run(
            `INSERT INTO feedback (user_id, comment, metadata, photo_path, processed_photo_path, data_retention, created_at) 
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
            [userId, userData.pledge, metadata, photoPath, processedPhotoPath, retention],
            function(err) {
                if (err) {
                    console.error('Error saving feedback:', err);
                    return callback(err);
                }
                
                const feedbackId = this.lastID;
                console.debug(`Feedback ${forLog(feedbackId)} is written, but not committed yet`); // <Jun Kai/>
                console.debug(`Photo: ${photoPath ? 'yes' : 'no'}, processed photo: ${processedPhotoPath ? 'yes' : 'no'}`); // <Jun Kai/>
                
                saveQuestionAnswers(userId, feedbackId, userData, (error) => {
                    if (error) return callback(error);
                    console.debug(`📊 Feedback saved successfully - User: ${userId}, Feedback: ${feedbackId}`);
                    console.debug(`📝 Pledge: ${userData.pledge ? forLog(userData.pledge.length) + ' characters' : 'None'}`); // <Jun Kai/> never the words of a visitor
                    console.debug(`📅 Retention: ${retention}`);
                    callback(null, { userId, feedbackId, saveId }); // <Jun Kai/> saveId
                });
            }
        );
    }

    // Save question answers (nested)
    function saveQuestionAnswers(userId, feedbackId, userData, callback) {
        const getQuestionsQuery = 'SELECT id, question_type FROM questions LOCK IN SHARE MODE'; // <Jun Kai/> the turned off ones too: a form that was open while staff changed a question sends the old id. A Delete waits until the answers are saved
        console.debug('📝 Saving answers for feedback:', feedbackId);
        
        tx.all(getQuestionsQuery, [], (err, questions) => {
            if (err) return callback(err);
            if (questions.length === 0) return callback(null);
            
            console.debug(`📋 Saving ${questions.length} answers in parallel...`);
            
            const insertPromises = questions.map(question => {
                let answerValue = userData.answers?.[question.id] ?? userData[`q${question.id}`];
                answerValue = formInput.answerText(answerValue); // <Jun Kai/>
                
                if (answerValue !== undefined && answerValue !== null && answerValue !== '') {
                    return new Promise((resolve, reject) => {
                        tx.run(
                            'INSERT INTO feedback_answers (feedback_id, question_id, answer_value, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
                            [feedbackId, question.id, String(answerValue)],
                            (err) => {
                                if (err) {
                                    console.error(`❌ Q${question.id}:`, err.message);
                                    reject(err);
                                } else {
                                    console.debug(`✅ Q${question.id} saved`);
                                    resolve();
                                }
                            }
                        );
                    });
                }
                return Promise.resolve();
            });
            
            Promise.allSettled(insertPromises).then(results => {
                const failure = results.find(result => result.status === 'rejected');
                callback(failure ? failure.reason : null);
            });
        });
    };
};




// ==================== 6. OVERLAY MANAGEMENT ROUTES ====================
const OVERLAYS_FAILED = 'The overlays could not be loaded. Please try again.'; // <Jun Kai/> the error of the database is only printed
// Get all overlays for theme selection in feedback form
router.get('/overlays', (req, res) => {
    console.debug('🎨 Fetching overlay data for feedback form...');
    
    // First, check if the overlays table exists
    const tableCheckQuery = `
        SELECT TABLE_NAME AS name
        FROM information_schema.tables
        WHERE table_schema = DATABASE()
          AND table_name = 'overlays'
    `;
    
    db.get(tableCheckQuery, [], (err, table) => {
        if (err) {
            console.error('❌ Error checking overlays table:', err);
            return res.status(500).json({ 
                success: false,
                error: OVERLAYS_FAILED // <Jun Kai/>
            });
        }
        
        if (!table) {
            console.log('⚠️ Overlays table does not exist - using fallback');
            return res.json({
                success: true,
                overlays: [],
                message: 'Overlays table does not exist yet'
            });
        }
        
        // Table exists, now fetch the data
        const query = `
            SELECT 
                id,
                display_name,
                theme_id,
                desktop_filename,
                mobile_filename,
                display_order,
                created_at
            FROM overlays 
            ORDER BY display_order ASC
        `;
        
        db.all(query, [], (err, rows) => {
            if (err) {
                console.error('❌ Error fetching overlays:', err);
                return res.status(500).json({ 
                    success: false,
                    error: OVERLAYS_FAILED // <Jun Kai/>
                });
            }
            
            console.debug(`✅ Found ${rows.length} overlays for feedback form`);
            
            res.json({
                success: true,
                overlays: rows
            });
        });
    });
});

// ==================== 7. FORM UI CONFIGURATION ====================
// Get form UI configuration (public)
router.get('/form-ui', (req, res) => {
  // <Jun Kai/> nothing that can be read: the built in start screen, the same as on the admin page
  res.json(formUiFile.read() || {
    background: '',
    landingTitle: '',
    landingSubtitle: '',
    showLandingPageQRCode: false
  });
});

// ==================== 8. UTILITY ENDPOINTS ====================

// Live visitor count for the feedback start screen (DONE BY NICK)
router.get('/visitor-count', async (req, res) => {
    try {
        const nextVisitorNumber = await getActiveFeedbackCountForVisitorNumber(db.get); // <Jun Kai/> no limit, nobody waits behind this
        const totalVisitors = Number.isFinite(Number(nextVisitorNumber))
            ? Math.max(0, Number(nextVisitorNumber) - 1)
            : null;
        // <Jun Kai start>
        // every pledge ever made, archived and deleted ones included, for the thank-you page's pledge totals
        const totalPledges = await deletedCounts.allTimePledges();
        // <Jun Kai end>

        res.json({
            success: true,
            totalVisitors,
            nextVisitorNumber,
            // <Jun Kai start>
            totalPledges,
            // <Jun Kai end>
            updatedAt: new Date().toISOString()
        });
    } catch (error) {
        console.error('Error loading live visitor count:', error);
        res.status(500).json({ success: false, error: 'Unable to load visitor count' });
    }
});

// Root endpoint for feedback routes
router.get('/', (req, res) => {
    res.json({ 
        success: true,
        message: 'Feedback routes are working!',
        endpoints: {
            questions: 'GET /api/feedback/questions',
            submit: 'POST /api/feedback/submit-feedback',
            sendEmail: 'POST /api/feedback/send-email',
            testEmail: 'POST /api/feedback/test-email',
            getFeedback: 'GET /api/feedback/feedback',
            getArchive: 'GET /api/feedback/archive',
            updateArchiveStatus: 'POST /api/feedback/archive/update-status',
            archiveStats: 'GET /api/feedback/archive/stats',
            visitorCount: 'GET /api/feedback/visitor-count'
        }
    });
});

// Get countdown timer setting for photo capture (DONE BY BERNISSA)
router.get('/countdown-timer', (req, res) => {
    console.debug('⏱️ Fetching countdown timer setting for feedback form...');
    
    const query = `
        SELECT countdown_seconds
        FROM countdown_management
        WHERE id = 1
        LIMIT 1
    `;
    
    db.get(query, [], (err, row) => {
        if (err) {
            console.error('❌ Error fetching countdown timer:', err);
            return res.json({
                success: true,
                countdown_seconds: 3
            });
        }
        
        const seconds = row?.countdown_seconds;
        const safeSeconds = Number.isInteger(seconds) && seconds >= 0 ? seconds : 3;
        
        console.debug(`✅ Countdown timer setting: ${safeSeconds} seconds`);
        
        res.json({
            success: true,
            countdown_seconds: safeSeconds
        });
    });
});

// <Jun Kai start>
// the visitor path check saves a test sign off through this same save and rolls it back (maintenance/saveCheck.js)
router.saveFeedbackToDatabase = saveFeedbackToDatabase;
// <Jun Kai end>

module.exports = router;
