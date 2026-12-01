// Owner: Role 3, Jun Kai.
// The kiosk's first screen, shown small on Kiosk Settings (step 1), Start Screen Text and Feedback QR Code.
// It is the real kiosk page (/feedback/?preview=1) in a frame that is as large as this browser window and is then
// shrunk to the width of its card. So the picture is what the kiosk address shows on this device, QR code included,
// and it cannot drift from the real page the way a redrawn sketch does. The page knows it is a preview
// (feedback/js/config.js isKioskPreview): it sends no heartbeat, shows no closed screen and has no idle reset, and
// nothing in it can be clicked. Values that are not saved yet are handed to the page's showKioskPreviewDraft().
// A click on a preview opens the whole page full size in a window, with the same unsaved values; the X, Esc or a click
// beside the window closes it. A frame only holds the page while its admin page (or the window) is open.
// <Jun Kai start>
const KIOSK_PREVIEW_ADDRESS = '/feedback/?preview=1';
const KIOSK_PREVIEW_RETRY_MS = 5000;
const KIOSK_PREVIEW_EXPAND_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>';
const kioskPreviews = new Map(); // id of the screen element -> its parts and state
let kioskBig = null;             // the full size window, made the first time a preview is clicked

// a frame with the "loading" note over it; the frame can never be clicked or focused
function kioskPreviewParts() {
    const view = document.createElement('div');
    view.className = 'kp-view';
    const frame = document.createElement('iframe');
    frame.className = 'kp-frame';
    frame.title = "The kiosk's first screen";
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('inert', '');
    frame.src = 'about:blank';
    const note = document.createElement('div');
    note.className = 'kp-note';
    note.textContent = 'Loading the kiosk page';
    view.append(frame, note);
    return { view, frame, note };
}

function kioskPreviewGet(id) {
    if (kioskPreviews.has(id)) return kioskPreviews.get(id);
    const screen = document.getElementById(id);
    if (!screen) return null;

    const { view, frame, note } = kioskPreviewParts();
    const hint = document.createElement('span');
    hint.className = 'kp-hint';
    hint.setAttribute('aria-hidden', 'true');
    hint.innerHTML = `${KIOSK_PREVIEW_EXPAND_ICON}View full size`;
    screen.replaceChildren(view, hint);
    screen.setAttribute('role', 'button');
    screen.setAttribute('aria-label', 'View the whole kiosk page full size');
    screen.tabIndex = 0;

    const preview = { id, screen, view, frame, note, caption: document.getElementById(id + '-size'), draft: {}, open: false, ready: false, retry: 0 };
    kioskPreviews.set(id, preview);
    frame.addEventListener('load', () => kioskPreviewLoaded(preview));
    screen.addEventListener('click', () => kioskPreviewEnlarge(preview));
    screen.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        kioskPreviewEnlarge(preview);
    });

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

// the size the kiosk page is drawn at: this browser window
function kioskPreviewSize() {
    return { width: Math.max(320, window.innerWidth), height: Math.max(320, window.innerHeight) };
}

function kioskPreviewScale(preview, scale) {
    const { width, height } = kioskPreviewSize();
    preview.scale = scale;
    preview.frame.style.width = `${width}px`;
    preview.frame.style.height = `${height}px`;
    preview.frame.style.transform = `scale(${scale})`;
    return { width, height };
}

// a line of text, then a link that opens the real kiosk page in a new tab
function kioskPreviewAbout(target, text) {
    if (!target || target.dataset.text === text) return;
    target.dataset.text = text;
    const link = document.createElement('a');
    link.className = 'ui-link';
    link.href = '/feedback';
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open the kiosk page';
    target.replaceChildren(text + ' ', link);
}

// a small preview: the frame is shrunk until the window's width fits the width of the card
function kioskPreviewFit(preview) {
    const room = preview.view.clientWidth;
    if (!room) return;
    const { width, height } = kioskPreviewScale(preview, room / kioskPreviewSize().width);
    preview.view.style.height = `${Math.round(height * preview.scale)}px`;
    kioskPreviewAbout(preview.caption, `The real kiosk page at the size of this browser window, ${width} × ${height}, shown small. Click it to see the whole page full size.`);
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
// instead (the server was restarting) is loaded again after a few seconds, while it is still open.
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
    Promise.resolve(sent).catch(() => {}).then(() => {
        if (!preview.ready) return;
        preview.screen.dataset.state = 'ready';
        if (preview === kioskBig) kioskBigAbout();
    });
}

// The values that are not saved yet, for one preview. A part that is left out stays as it was:
//   { landingTitle, landingSubtitle, background, showLandingPageQRCode, layout: { ... } }
function kioskPreviewDraft(id, draft) {
    const preview = kioskPreviewGet(id);
    if (!preview) return;
    Object.assign(preview.draft, draft);
    kioskPreviewSend(preview);
}

// ---------------------------------------------------------------- the full size window
function kioskBigGet() {
    if (kioskBig) return kioskBig;
    const dialog = document.createElement('dialog');
    dialog.className = 'va-dialog kp-dialog';
    dialog.setAttribute('aria-labelledby', 'kp-dialog-title');
    dialog.setAttribute('aria-describedby', 'kp-dialog-sub');
    dialog.innerHTML = '<div class="va-dialog-inner">'
        + '<div class="va-dialog-head"><div><h3 id="kp-dialog-title">How visitors see it</h3><div class="va-dialog-sub" id="kp-dialog-sub"></div></div>'
        + `<button type="button" class="ui-btn ui-btn-icon va-dialog-close" aria-label="Close" title="Close">${uiIcon('close', 18)}</button></div>`
        + '<div class="va-dialog-body kp-dialog-body"><div class="kp-screen kp-big" tabindex="0" aria-label="The kiosk page, full size. Scroll with the mouse wheel, by dragging or with the arrow keys."></div></div>'
        + '</div>';
    document.body.appendChild(dialog);

    const screen = dialog.querySelector('.kp-big');
    const { view, frame, note } = kioskPreviewParts();
    screen.replaceChildren(view);
    const big = { dialog, screen, view, frame, note, body: dialog.querySelector('.kp-dialog-body'), sub: dialog.querySelector('#kp-dialog-sub'), draft: {}, open: false, ready: false, retry: 0, scale: 1, opener: null };
    kioskBig = big;

    frame.addEventListener('load', () => kioskPreviewLoaded(big));
    dialog.querySelector('.va-dialog-close').addEventListener('click', kioskBigClose);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); kioskBigClose(); }); // Esc
    dialog.addEventListener('click', (event) => { if (event.target === dialog) kioskBigClose(); }); // a click beside the window
    dialog.addEventListener('close', () => {
        dialog.classList.remove('is-closing');
        big.open = false;
        big.ready = false;
        clearTimeout(big.retry);
        delete screen.dataset.state;
        kioskPreviewGo(big, 'about:blank');
        if (big.opener && big.opener.isConnected) big.opener.focus();
    });

    // the page cannot be touched, so the window scrolls it: mouse wheel, drag, or the keys
    screen.addEventListener('wheel', (event) => {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
        kioskBigScroll(event.deltaY * unit);
    }, { passive: false });
    let drag = null;
    screen.addEventListener('pointerdown', (event) => {
        drag = { y: event.clientY, id: event.pointerId };
        screen.setPointerCapture(event.pointerId);
    });
    screen.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.id) return;
        kioskBigScroll(drag.y - event.clientY);
        drag.y = event.clientY;
    });
    ['pointerup', 'pointercancel'].forEach((type) => screen.addEventListener(type, () => { drag = null; }));
    screen.addEventListener('keydown', (event) => {
        const page = view.clientHeight * 0.9;
        const steps = { ArrowDown: 40, ArrowUp: -40, PageDown: page, PageUp: -page, ' ': event.shiftKey ? -page : page, Home: -1e6, End: 1e6 };
        if (!(event.key in steps)) return;
        event.preventDefault();
        kioskBigScroll(steps[event.key]);
    });
    if ('ResizeObserver' in window) new ResizeObserver(() => kioskBigFit()).observe(big.body);
    return big;
}

function kioskBigScroll(dy) {
    if (!kioskBig || !kioskBig.ready) return;
    try { kioskBig.frame.contentWindow.scrollBy(0, dy / kioskBig.scale); } catch { /* the page is not ours (yet) */ }
}

// the whole window fits: the frame is shrunk until both its width and its height fit the window's body
function kioskBigFit() {
    const big = kioskBig;
    if (!big || !big.open) return;
    const style = getComputedStyle(big.body);
    const edge = getComputedStyle(big.screen); // a border of .kp-screen, if the stylesheet gives it one
    const edgeW = parseFloat(edge.borderLeftWidth) + parseFloat(edge.borderRightWidth);
    const edgeH = parseFloat(edge.borderTopWidth) + parseFloat(edge.borderBottomWidth);
    const roomW = big.body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - edgeW;
    const roomH = big.body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - edgeH;
    if (roomW <= 0 || roomH <= 0) return;
    const { width, height } = kioskPreviewSize();
    kioskPreviewScale(big, Math.min(1, roomW / width, roomH / height));
    big.view.style.width = `${Math.floor(width * big.scale)}px`;
    big.view.style.height = `${Math.floor(height * big.scale)}px`;
    kioskBigAbout();
}

// says whether the page is taller than the window, as on a laptop with the QR code on
function kioskBigAbout() {
    const big = kioskBig;
    if (!big) return;
    const { width, height } = kioskPreviewSize();
    let scrolls = false;
    try {
        const page = big.frame.contentDocument;
        scrolls = big.ready && page.documentElement.scrollHeight > big.frame.contentWindow.innerHeight + 2;
    } catch { scrolls = false; }
    if (scrolls) big.screen.dataset.scrolls = '1';
    else delete big.screen.dataset.scrolls;
    kioskPreviewAbout(big.sub, `The real kiosk page at the size of this browser window, ${width} × ${height}, with the changes that are not saved yet.`
        + (scrolls ? ' It is taller than the window: scroll to see the rest.' : ''));
}

function kioskPreviewEnlarge(preview) {
    const big = kioskBigGet();
    if (big.dialog.open) return;
    big.draft = { ...preview.draft };
    big.opener = preview.screen;
    big.ready = false;
    delete big.screen.dataset.state;
    delete big.screen.dataset.scrolls;
    big.note.textContent = 'Loading the kiosk page';
    big.dialog.classList.remove('is-closing');
    big.dialog.showModal();
    big.open = true;
    kioskBigFit();
    kioskPreviewGo(big, KIOSK_PREVIEW_ADDRESS);
    big.screen.focus();
}

function kioskBigClose() {
    const big = kioskBig;
    if (!big || !big.dialog.open || big.dialog.classList.contains('is-closing')) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { big.dialog.close(); return; }
    big.dialog.classList.add('is-closing');
    setTimeout(() => big.dialog.close(), 150);
}

let kioskPreviewResize = 0;
window.addEventListener('resize', () => {
    clearTimeout(kioskPreviewResize);
    kioskPreviewResize = setTimeout(() => {
        kioskPreviews.forEach((preview) => { if (preview.open) kioskPreviewFit(preview); });
        kioskBigFit();
    }, 120);
});

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.kp-screen[id]').forEach((screen) => kioskPreviewGet(screen.id));
});
// <Jun Kai end>
