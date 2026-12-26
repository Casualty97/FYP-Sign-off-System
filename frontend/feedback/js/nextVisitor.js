// Owner: Role 3, Jun Kai. The page itself is Role 1, Zihan: the calls into this file are marked <Jun Kai/>.
// Nothing of one visitor reaches the next one (load order in feedback.html: after the parts of the page, before heartbeat.js).
// <Jun Kai start>

// ==================== THE NEXT VISITOR ====================
// The texts that say who was here (last check and thank you page). Each visit writes them again.
const VISITOR_TEXTS = '#confirm-pledge, #confirm-name, #confirm-email, #confirm-questions, #confirm-theme, #thankyou-message, #visitor-milestone-panel, '
    + '#celebration-badge-name, #celebration-keepsake-copy, #celebration-tree-leaves, #passport-title, #journey-passport small, #passport-summary, '
    + '#passport-collected-badges, #passport-recent-visits';

// Every way back to the start page ends in showLandingPages() (flowPages.js), which calls this first. form.reset() alone
// leaves the hidden inputs, everything outside a form, the pictures, the texts and the choices kept in variables.
// The language and the bear's voice stay: they belong to the screen, not to a visitor.
function clearVisitor() {
    userData = { selectedFaceAccessory: 'none' };
    captureMode = 'photo';
    selectedFaceAccessory = 'none';
    updateCaptureModeButtons();
    updateFaceAccessoryButtons();
    resetBackgroundSelection();
    if (isMirrored) toggleMirror();
    setBeautyFilterSetting('medium');
    applyParameterOverrides(); // the beauty filter of the settings, when they name one

    document.querySelectorAll('form').forEach((form) => form.reset());
    document.querySelectorAll('#questions-container input[type="hidden"], #pledge-topic').forEach((input) => { input.value = ''; });
    document.querySelectorAll('.selected').forEach((element) => element.classList.remove('selected'));
    clearValidationMessages();
    document.querySelectorAll(VISITOR_TEXTS).forEach((element) => element.replaceChildren());
}

// After a reload or a Back the browser would fill in again what the visitor before had typed.
document.querySelectorAll('form, #photo-input').forEach((element) => { element.autocomplete = 'off'; });

// The browser's Back from the pledge board can bring this page back as it was left, with its timers stopped.
window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    if (activeFlowPageId === 'thankyou-page') submitAnother();
    else startInactivityTimer();
});
// <Jun Kai end>
