// Owner: Role 3, Jun Kai. Previous team: none marked.
// Part 17/30 of the admin page: feedback deletion (load order in admin.html).
// ==================== 16. FEEDBACK DELETION ====================

let currentDeleteSource = 'feedback';
let deletePhotoNote = ''; // <Jun Kai/> the server's sentence when a photo of the deleted feedback is still there

// <Jun Kai start>
// The sentence about archive files that can still hold these visitors, for the question before a delete (keptCopies.js). '' when
// there is none. which: { ids } or { before }. The window opens with it, so it is not waited for long
const COPIES_MS = 1500;
let deleteTurn = 0; // the newest press of a Delete button
async function archiveCopies(which) {
    try {
        const response = await fetch('/api/admin/visitor-archive/copies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(which), signal: AbortSignal.timeout(COPIES_MS) });
        const { text } = await response.json();
        if (typeof text === 'string') return text;
    } catch (error) { console.debug('Archive files not checked:', error.message); }
    return 'It could not be checked whether an archive file holds a copy too.';
}
// <Jun Kai end>

// Delete feedback with password verification
async function deleteFeedback(feedbackId) {
    currentDeleteFeedbackId = feedbackId;
    currentDeleteSource = 'feedback';
    await showDeletePasswordModal(); // <Jun Kai/> await
}

// Delete archived feedback (same modal, refreshes the archive table afterwards)
async function deleteArchiveFeedback(feedbackId) {
    currentDeleteFeedbackId = feedbackId;
    currentDeleteSource = 'archive';
    await showDeletePasswordModal(); // <Jun Kai/> await
}

// <Jun Kai start> The delete check in the kit look (26 Nov 2026): one password field in a kit dialog. The password is
// checked and the feedback deleted while the window stays open, so a wrong password or a failed delete shows under
// the field for another try. The list moves on only after the window has closed, and it follows what the delete
// itself did (Cancel and Escape also wait for a running check in uiPrompt, so nothing is lost either way).
async function showDeletePasswordModal() {
    const feedbackId = currentDeleteFeedbackId;
    const source = currentDeleteSource;
    const turn = deleteTurn += 1, copies = await archiveCopies({ ids: [Number(feedbackId)] });
    if (turn !== deleteTurn) return; // pressed again meanwhile: one window, for the last press
    let deleted = false;
    let vipConfirmed = false; // this window has said that the record is the leaf of a VIP
    let running = Promise.resolve();
    const ask = showPasswordPrompt(`Delete feedback ${feedbackId}?\n\nIt is removed for good and cannot be undone. ${copies && `${copies} `}Enter your password to confirm.`, {
        label: 'Your password',
        confirmText: 'Delete feedback',
        danger: true,
        rootClass: 'delete-access-modal',
        check: (password) => {
            if (deleted) return null; // a second Enter while the window closes deletes nothing again
            running = verifyDeleteAccess(password, feedbackId, vipConfirmed).then((problem) => {
                if (!problem) deleted = true;
                else if (problem.ask) vipConfirmed = true;
                return problem;
            });
            return running;
        }
    });
    const dialog = document.querySelector('dialog.delete-access-modal[open]');
    ask.then(() => dialogClosed(dialog)).then(() => running.catch(() => null)).then(() => {
        if (currentDeleteFeedbackId === feedbackId) currentDeleteFeedbackId = null;
        if (!deleted) return;
        if (source === 'archive') archiveDeleted(feedbackId, deletePhotoNote); else feedbackDeleted(feedbackId, deletePhotoNote);
    });
}

// Verify the password, then delete: resolves with nothing when the feedback is gone, or with the reason it is not
async function verifyDeleteAccess(password, feedbackId = currentDeleteFeedbackId, vipConfirmed = false) {
    if (!sessionStorage.getItem('loggedUser')) return 'Your session has ended. Sign in again.';
    const response = await fetch('/api/admin/verify-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
    });
    const data = await response.json().catch(() => ({}));
    if (!data.success) return data.error || 'That password is not right. Try again.';
    return performFeedbackDeletion(feedbackId, password, vipConfirmed);
}

// Perform the actual feedback deletion: nothing when it worked, else the reason, or the question about a VIP leaf (uiPrompt's ask)
async function performFeedbackDeletion(feedbackId, password, vipConfirmed = false) {
    console.log('🗑️ Deleting feedback ID:', feedbackId);
    try {
        const response = await fetch(`/api/admin/feedback/${feedbackId}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(vipConfirmed ? { password, vipConfirmed } : { password }) // the server checks it again before it deletes
        });
        const data = await response.json().catch(() => ({}));
        if (data.vipLeaf) return { ask: data.error, confirmText: 'Delete the VIP leaf' };
        if (!response.ok || !data.success) return data.error || `The server answered with status ${response.status}. Load the page again to see whether the feedback is still there.`;
        deletePhotoNote = data.photoNote || '';
        return null;
    } catch (error) {
        console.error('Error deleting feedback:', error);
        return 'It is not known whether the feedback was deleted, because the server did not answer. Load the page again to see whether it is still there.';
    }
}

// Close delete modal (its own Cancel button, so the kit dialog closes the usual way)
function closeDeleteModal() {
    const modal = document.querySelector('dialog.delete-access-modal[open]');
    if (modal) modal.querySelector('[data-ui-cancel]').click();
    currentDeleteFeedbackId = null;
}
// <Jun Kai end>
