// Owner: Role 3, Jun Kai.
// The kiosk's first screen, shown small on Kiosk Settings (step 1), Start Screen Text and Feedback QR Code.
// It is the real kiosk page (/feedback/?preview=1) in a frame that is as large as this browser window and is then
// shrunk to the width of its card. So the picture is what the kiosk address shows on this device, QR code included,
// and it cannot drift from the real page the way a redrawn sketch does. The page knows it is a preview
// (feedback/js/config.js isKioskPreview): it sends no heartbeat, shows no closed screen and has no idle reset, and
// nothing in it can be clicked. Values that are not saved yet are handed to the page's showKioskPreviewDraft().
// A frame only holds the page while its admin page is open.
// <Jun Kai start>
const KIOSK_PREVIEW_ADDRESS = '/feedback/?preview=1';
const KIOSK_PREVIEW_RETRY_MS = 5000;
const kioskPreviews = new Map(); // id of the screen element -> its parts and state

function kioskPreviewGet(id) {
    if (kioskPreviews.has(id)) return kioskPreviews.get(id);
    const screen = document.getElementById(id);
    if (!screen) return null;

    const view = document.createElement('div');
    view.className = 'kp-view';
    const frame = document.createElement('iframe');
    frame.className = 'kp-frame';
    frame.title = "The kiosk's first screen, shown small";
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('inert', '');
    frame.src = 'about:blank';
    const note = document.createElement('div');
    note.className = 'kp-note';
    note.textContent = 'Loading the kiosk page';
    view.append(frame, note);
    screen.replaceChildren(view);

    const preview = { id, screen, view, frame, note, caption: document.getElementById(id + '-size'), draft: {}, open: false, ready: false, retry: 0 };
    kioskPreviews.set(id, preview);
    frame.addEventListener('load', () => kioskPreviewLoaded(preview));

    // The frame holds the page only while its admin page (and, on Kiosk Settings, its step) is shown. Those are shown
    // and hidden through a class or the hidden attribute of an element above the preview, so these are watched.
    const check = () => {
        if (screen.offsetParent === null) kioskPreviewClose(preview);
        else kioskPreviewOpen(preview);
    };
    if ('MutationObserver' in window) {
        const watcher = new MutationObserver(check);
        for (let above = screen.parentElement; above && above !== document.body; above = above.parentElement) {
            watcher.observe(above, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
        }
    }
    if ('ResizeObserver' in window) new ResizeObserver(() => kioskPreviewFit(preview)).observe(view);
    check();
    return preview;
}

// the frame gets the size of this browser window, and is shrunk until that fits the width of the card
function kioskPreviewFit(preview) {
    const room = preview.view.clientWidth;
    if (!room) return;
    const width = Math.max(320, window.innerWidth);
    const height = Math.max(320, window.innerHeight);
    const scale = room / width;
    preview.frame.style.width = `${width}px`;
    preview.frame.style.height = `${height}px`;
    preview.frame.style.transform = `scale(${scale})`;
    preview.view.style.height = `${Math.round(height * scale)}px`;
    if (preview.caption) {
        const text = `The real kiosk page at the size of this browser window, ${width} × ${height}, shown small.`;
        if (preview.caption.firstChild?.nodeValue !== text + ' ') {
            const link = document.createElement('a');
            link.className = 'ui-link';
            link.href = '/feedback';
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'Open the kiosk page';
            preview.caption.replaceChildren(text + ' ', link);
        }
    }
}

// The frame goes to an address with location.replace: setting src would add a step to the browser's Back button
// every time the page is loaded or let go.
function kioskPreviewGo(preview, address) {
    try { preview.frame.contentWindow.location.replace(address); } catch { preview.frame.src = address; }
}

function kioskPreviewOpen(preview) {
    if (preview.open) return;
    preview.open = true;
    kioskPreviewFit(preview);
    preview.note.textContent = 'Loading the kiosk page';
    kioskPreviewGo(preview, KIOSK_PREVIEW_ADDRESS);
}

function kioskPreviewClose(preview) {
    if (!preview.open) return;
    preview.open = false;
    preview.ready = false;
    clearTimeout(preview.retry);
    delete preview.screen.dataset.state;
    kioskPreviewGo(preview, 'about:blank');
}

// the kiosk page is in the frame: hand it the unsaved values. A frame that holds the browser's own error page
// instead (the server was restarting) is loaded again after a few seconds, while its admin page is still open.
function kioskPreviewLoaded(preview) {
    if (!preview.open) return;
    let page = null;
    try { page = preview.frame.contentWindow; } catch { page = null; }
    let ours = false;
    try { ours = Boolean(page) && page.location.href !== 'about:blank' && typeof page.showKioskPreviewDraft === 'function'; } catch { ours = false; }
    if (!ours) {
        let blank = false;
        try { blank = page.location.href === 'about:blank'; } catch { blank = false; }
        if (blank) return; // the empty frame before the page is asked for
        preview.ready = false;
        delete preview.screen.dataset.state;
        preview.note.textContent = 'The kiosk page did not load. Trying again in a moment.';
        clearTimeout(preview.retry);
        preview.retry = setTimeout(() => { if (preview.open) kioskPreviewGo(preview, KIOSK_PREVIEW_ADDRESS); }, KIOSK_PREVIEW_RETRY_MS);
        return;
    }
    preview.ready = true;
    kioskPreviewSend(preview);
}

function kioskPreviewSend(preview) {
    if (!preview.ready) return;
    let sent = null;
    try { sent = preview.frame.contentWindow.showKioskPreviewDraft(preview.draft); } catch { sent = null; }
    // shown only once the values are in, so the saved look never flashes before the unsaved one
    Promise.resolve(sent).catch(() => {}).then(() => { if (preview.ready) preview.screen.dataset.state = 'ready'; });
}

// The values that are not saved yet, for one preview. A part that is left out stays as it was:
//   { landingTitle, landingSubtitle, background, showLandingPageQRCode, layout: { ... } }
function kioskPreviewDraft(id, draft) {
    const preview = kioskPreviewGet(id);
    if (!preview) return;
    Object.assign(preview.draft, draft);
    kioskPreviewSend(preview);
}

let kioskPreviewResize = 0;
window.addEventListener('resize', () => {
    clearTimeout(kioskPreviewResize);
    kioskPreviewResize = setTimeout(() => kioskPreviews.forEach((preview) => { if (preview.open) kioskPreviewFit(preview); }), 120);
});

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.kp-screen[id]').forEach((screen) => kioskPreviewGet(screen.id));
});
// <Jun Kai end>
