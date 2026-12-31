// Owner: Role 3, Jun Kai. The page itself is Role 1, Zihan: the calls into this file are marked <Jun Kai/>.
// Nothing of one visitor reaches the next one (load order in feedback.html: after the parts of the page, before heartbeat.js).
// <Jun Kai start>

// ==================== THE NEXT VISITOR ====================
// The texts that say who was here (chosen pledge, last check, thank you page). Each visit writes them again.
const VISITOR_TEXTS = '#pledge-preview-category, #pledge-preview-text, #pledge-preview-focus, #confirm-pledge, #confirm-name, #confirm-email, #confirm-questions, #confirm-theme, #thankyou-message, #visitor-milestone-panel, '
    + '#celebration-badge-name, #celebration-keepsake-copy, #celebration-tree-leaves, #passport-title, #journey-passport small, #passport-summary, '
    + '#passport-collected-badges, #passport-recent-visits';

// Every way back to the start page ends in showLandingPages() (flowPages.js), which calls this first. form.reset() alone
// leaves the hidden inputs, everything outside a form, the pictures, the texts and the choices kept in variables.
// The language and the bear's voice stay: they belong to the screen, not to a visitor.
function clearVisitor() {
    if (document.body.classList.contains('submitting-feedback')) endSending(); // the sign off never got an answer
    window.visitMark = newMark();
    window.visitBefore = undefined;
    keepVisit(false);
    leaveCamera();
    stopBoomerangPreview();
    userData = { selectedFaceAccessory: 'none' };
    photoData = null;
    boomerangFrames = [];
    clearRestorableBoomerang();
    setupKeepsakeDownload({});
    captureMode = 'photo';
    selectedFaceAccessory = 'none';
    updateCaptureModeButtons();
    updateFaceAccessoryButtons();
    resetBackgroundSelection();
    if (isMirrored) toggleMirror();
    setBeautyFilterSetting('medium');
    const { beautyFilterEnabled: beautyOn, beautyFilterStrength: strength } = kioskParameters.photoSettings || {};
    setBeautyFilterSetting(getFeatureFlags().beautyFilterEnabled === false || beautyOn === false ? 'off' : strength);

    document.querySelectorAll('form').forEach((form) => form.reset());
    document.querySelectorAll('#questions-container input[type="hidden"], #pledge-topic').forEach((input) => { input.value = ''; });
    document.querySelectorAll('.selected').forEach((element) => element.classList.remove('selected'));
    clearValidationMessages();
    clearLostFoundPhoto();
    sessionStorage.removeItem(LOST_FOUND_PROGRESS_KEY); // a copy of the answers, written when Lost & Found opens
    document.querySelectorAll(VISITOR_TEXTS).forEach((element) => element.replaceChildren());

    emptyUploadPage();
    document.getElementById('video').srcObject = null; // it still shows the last camera picture
    document.getElementById('photo-canvas').width = 0;
    document.getElementById('celebration-photo').removeAttribute('src');
    // a new element: a preview that is still being drawn goes into the old one
    const preview = document.getElementById('preview-photo');
    const empty = preview.cloneNode();
    empty.removeAttribute('src');
    preview.replaceWith(empty);
    selectFirstFrame();
}

// The last check without its "Submitting...", for a visitor who left before the answer came.
const submitButton = document.querySelector('#confirmation-page .consent-button');
let submitButtonContent = ''; // kept by finalSubmit() (navigation.js)
function endSending() {
    submitButton.innerHTML = submitButtonContent;
    submitButton.disabled = false;
    document.body.classList.remove('submitting-feedback');
}

let uploadAsk = 0; // the newest photo that was picked: the check of an older one says nothing any more
function emptyUploadPage() {
    uploadAsk += 1;
    document.getElementById('photo-input').value = '';
    document.getElementById('photo-preview').style.display = 'none';
    document.getElementById('uploaded-photo-preview').removeAttribute('src');
    document.getElementById('upload-continue-btn').disabled = true;
    updateFaceDetectionStatus('Upload a photo to run face detection.', 'info', 'upload-face-detection-status');
}

// The photo frame a fresh page starts with (loadOverlayOptions in overlays.js): the one of the settings, or the first one.
// It is picked the same way a visitor picks it, so the frame on the screen is always the frame that is saved.
function selectFirstFrame() {
    const frames = Array.from(document.querySelectorAll('.theme-option'));
    const chosen = kioskParameters.visualAssets?.defaultOverlayTheme;
    (frames.find((frame) => frame.dataset.themeId === chosen) || frames[0])?.onclick();
}

// When the answer of the server gets lost on the way, the visitor taps Submit again, and the server knows by this mark that
// it is the same sign off (feedback/openSignOffs.js). Each page that opens gets a new one: while the last check stays open
// nothing of the sign off can change, and who goes Back can change it. It is random and says nothing about the visitor.
const newMark = () => (window.crypto ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('') : undefined);

// A second mark stays the same from the start page until the page goes back there (clearVisitor), so the server can count five
// tries of one visitor as one (trace/visitNumbers.js), and a visitor who goes Back after a lost answer is not saved twice.
// From the last check until the answer that the sign off is saved, this tab keeps the mark too. A page that is loaded again in between
// can be in front of the next visitor, so it makes a new mark, and sends the old one apart (visitBefore): the server only looks with it
// whether this visitor is saved already. Two loads send the first one of them. It is only this random mark, and it goes with the tab.
const VISIT_KEY = 'visitMark';
function keepVisit(on) {
    try {
        if (on) sessionStorage.setItem(VISIT_KEY, window.visitBefore || window.visitMark); else sessionStorage.removeItem(VISIT_KEY);
    } catch { /* a browser that keeps nothing: a page that is loaded again is a new visit */ }
}
function keptVisit() {
    try { return /^[0-9a-f]{32}$/.exec(sessionStorage.getItem(VISIT_KEY))?.[0]; } catch { return undefined; }
}
window.visitBefore = keptVisit();
window.visitMark = newMark();

// showFlowPage() (flowPages.js) calls this before it opens a page.
function pageOpens(pageId) {
    // a framed photo that the page before still makes finds nobody (`mine` in overlays.js); finalSubmit() goes on after its page
    if (pageId !== 'thankyou-page') userData = { ...userData };
    window.signOffMark = newMark();
    if (pageId === 'confirmation-page' && window.visitMark) keepVisit(true);
    leaveCamera(); // the camera page opens it again by itself
    // "Continue Without a Photo": a photo that was picked before, or is still being checked, is not sent
    if (pageId === 'confirmation-page' && userData.photoSkipped) emptyUploadPage();
    if (pageId === 'details-page' && performance.now() - questionsAskedAt > QUESTIONS_PAUSE_MS) askForQuestions();
}

// An answer that comes when its visitor is gone reaches nobody: the step that waits for it does not go on.
function endsWith(name, owner) {
    const step = window[name];
    window[name] = (...given) => new Promise((resolve, reject) => {
        const mine = owner();
        step(...given).then((answer) => { if (owner() === mine) resolve(answer); }, (error) => { if (owner() === mine) reject(error); });
    });
}
['loadCountdownTimer', 'ensureFaceDetectionReady', 'detectFaceInCurrentFrame', 'getCurrentFaceAccessoryLandmarks', 'waitForBackgroundIfNeeded', 'wait']
    .forEach((name) => endsWith(name, () => stream)); // the steps of the camera page: `stream` is one stay on it
endsWith('detectFaceInImageData', () => uploadAsk);

// The camera app of a tablet can hand over its photo after the page went back to the start: that photo is nobody's.
document.addEventListener('change', (event) => {
    if (event.target.id !== 'photo-input' || activeFlowPageId === 'file-upload-page') return;
    event.stopPropagation(); // before handlePhotoUpload() hears of it
    event.target.value = '';
}, true);

// After a reload or a Back the browser would fill in again what the visitor before had typed.
document.querySelectorAll('form, #photo-input').forEach((element) => { element.autocomplete = 'off'; });

// ==================== THE CAMERA ====================
let cameraAsk = 0; // one more with every page that opens, so an older request for the camera is known

// The camera and everything that waits for it ends with the camera page.
function leaveCamera() {
    cameraAsk += 1;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
    document.getElementById('countdown-overlay').style.display = 'none';
    document.getElementById('capture-btn').disabled = false;
    document.getElementById('camera-container').classList.remove('boomerang-capturing');
    if (faceDetectionReady) updateFaceDetectionStatus('Face detection ready.', 'success');
}

// initializeCamera() (photo.js) opens the camera with this. A camera that opens after its visitor has left the page is
// closed again, and nobody hears of it.
async function openCamera(constraints) {
    if (selectedFaceAccessory === 'none') document.getElementById('face-filter-selector').scrollLeft = 0; // the visitor before may have moved the row
    const mine = cameraAsk;
    let opened = null;
    try {
        opened = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
        if (mine === cameraAsk) throw error;
    }
    if (mine === cameraAsk) return opened;
    opened?.getTracks().forEach((track) => track.stop());
    return new Promise(() => {});
}

// ==================== QUESTIONS THAT COULD NOT BE LOADED ====================
// The page asks again: after 10 seconds, then with a pause that doubles up to 2 minutes, and when the next visitor starts.
// Every pause has a random part, so 40 tablets do not press a server that is coming back all at once.
const QUESTIONS_PAUSE_MS = 10000;
const QUESTIONS_LONGEST_PAUSE_MS = 120000;
const loadQuestionsOnce = loadFeedbackQuestions; // questions.js
const questionsButton = document.querySelector('#feedback-page .consent-button');
const questionsButtonContent = questionsButton.innerHTML; // showNoQuestionsMessage() writes over it
let questionsPause = QUESTIONS_PAUSE_MS;
let questionsAskedAt = 0; // counted from the load of the page, so a clock that is set changes nothing
let questionsAsking = false;
let questionsTimer = null;

const hasQuestions = () => Boolean(document.querySelector('#questions-container .question-group'));

async function askForQuestions() {
    // never twice at once: the second answer would draw the questions again and wipe what a visitor has answered
    if (questionsAsking || hasQuestions()) return;
    clearTimeout(questionsTimer);
    questionsAsking = true;
    questionsAskedAt = performance.now();
    await loadQuestionsOnce();
    questionsAsking = false;
    if (!hasQuestions()) {
        questionsTimer = setTimeout(askForQuestions, questionsPause * (0.75 + Math.random() / 2));
        questionsPause = Math.min(questionsPause * 2, QUESTIONS_LONGEST_PAUSE_MS);
        return;
    }
    questionsButton.innerHTML = questionsButtonContent;
    questionsButton.disabled = false;
    setText('continue-to-pledge-text', translations[currentLanguage].continueToPledge);
}
window.loadFeedbackQuestions = askForQuestions;

// ==================== THE THANK YOU PAGE ====================
// finalSubmit() (navigation.js) calls this when the sign off is saved: the page goes back to the start by itself like
// every other page, with the same warning. It speaks of a photo only when the email has one (the server attaches the framed
// one, else the raw one) and of an email only when the server sends one.
function signOffSent(submissionData) {
    keepVisit(false);
    startInactivityTimer();
    const photo = userData.processedPhotoId || userData.photoId;
    document.getElementById('email-sent-title').style.display = photo ? '' : 'none';
    document.querySelector('.success-notice').style.display = submissionData.emailQueued ? '' : 'none';
}

// The browser's Back from the pledge board can bring this page back as it was left, with its timers stopped.
window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    if (activeFlowPageId === 'thankyou-page') submitAnother();
    else startInactivityTimer();
});
// <Jun Kai end>
