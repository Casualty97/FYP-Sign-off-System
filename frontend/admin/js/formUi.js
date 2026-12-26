// Owner: Role 1, Zihan. Previous team: none marked.
// Part 24/30 of the admin page: feedback form text and layout (load order in admin.html).
// ===================== 27. FORM MANAGEMENT =====================
// Configure feedback form UI (background, landing title, subtitle)

// <Jun Kai start> a status pill under the page title; loading messages show nothing
function setFormPill(id, message, type) {
  const status = document.getElementById(id);
  if (!status) return;
  if (type === 'info' || /loaded/i.test(message)) { status.innerHTML = ''; return; }
  status.innerHTML = uiPill(type === 'success' ? 'ok' : 'down', message);
}

function setFormStatus(message, type = 'info') {
  setFormPill('fm-status', message, type);
}

// Both previews are the real kiosk page, small (kioskPreview.js). The page reads the saved settings itself; the values
// in the fields that are not saved yet are handed to it here. An empty title or subtitle shows the kiosk's own text.
function renderFormUiPreview() {
  const title = document.getElementById('fm-title');
  const subtitle = document.getElementById('fm-subtitle');
  const background = document.getElementById('fm-bg');
  if (!title || !subtitle) return;
  kioskPreviewDraft('fm-preview', { landingTitle: title.value, landingSubtitle: subtitle.value, background: background ? background.value : '' });
}

// the Feedback QR Code preview follows the switch before it is saved
function renderLandingQrPreview() {
  const toggle = document.getElementById('qr-code-toggle');
  const caption = document.getElementById('qr-preview-caption');
  if (!toggle) return;
  kioskPreviewDraft('qr-preview', { showLandingPageQRCode: toggle.checked });
  if (caption) {
    caption.textContent = toggle.checked
      ? 'The QR code is on. A visitor scans it to fill in the form on their own phone.'
      : 'No QR code. Visitors fill in the form on the kiosk itself.';
  }
}
// <Jun Kai end>

let formUiLoaded = {}; // <Jun Kai/> as the server gave them
async function loadFormUISettings() {
  try {
    setFormStatus('Loading form settings…', 'info');

    const res = await fetch('/api/admin/form-ui');
    const cfg = await res.json();

    formUiLoaded = cfg; // <Jun Kai/>
    const filled = unsavedFill('form-management'); // <Jun Kai/> what was typed while it loaded stays (unsaved.js)
    document.getElementById('fm-bg').value = cfg.background || '';
    document.getElementById('fm-title').value = cfg.landingTitle || '';
    document.getElementById('fm-subtitle').value = cfg.landingSubtitle || '';
    filled(); // <Jun Kai/>
    uiFileProblem('fm-problem', cfg.problem); // <Jun Kai/>
    renderFormUiPreview(); // <Jun Kai/> setting .value fires no input event

    setFormStatus('Settings loaded', 'success'); // <Jun Kai/> clears the pill
  } catch (err) {
    console.error(err);
    setFormStatus('Failed to load settings', 'error');
  }
}

async function saveFormUISettings() {
  try {
    setFormStatus('Saving changes…', 'info');
    // <Jun Kai start>
    const back = await uiFileIsBack('fm-problem', '/api/admin/form-ui', loadFormUISettings);
    if (back) return setFormStatus(back, 'error');
    // <Jun Kai end>

    const currentRes = await fetch('/api/admin/form-ui');
    const currentCfg = await currentRes.json();
    if (currentCfg.held) throw Object.assign(new Error('File held'), { answer: UI_FILE_HELD }); // <Jun Kai/> its QR switch is the built in one

    const saved = unsavedSent(); // <Jun Kai/>
    const payload = {
      background: document.getElementById('fm-bg').value,
      landingTitle: document.getElementById('fm-title').value,
      landingSubtitle: document.getElementById('fm-subtitle').value,
      showLandingPageQRCode: Boolean(currentCfg.showLandingPageQRCode)
    };
    payload.seen = { background: formUiLoaded.background, landingTitle: formUiLoaded.landingTitle, landingSubtitle: formUiLoaded.landingSubtitle }; // <Jun Kai/>

    const res = await fetch('/api/admin/form-ui', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();

    if (!res.ok || !data.success) {
      throw Object.assign(new Error('Save failed'), { answer: data.error }); // <Jun Kai/>
    }

    uiFileProblem('fm-problem', null); // <Jun Kai/>
    formUiLoaded = data.saved; // <Jun Kai/>
    saved(); // <Jun Kai/>
    setFormStatus('Changes saved', 'success'); // <Jun Kai/>
  } catch (err) {
    console.error(err);
    setFormStatus(err.answer || 'Failed to save changes', 'error'); // <Jun Kai/> what the server said, when it did
  }
}

async function loadLandingPageQR() {
  try {
    const res = await fetch('/api/admin/form-ui');
    const cfg = await res.json();
    const toggle = document.getElementById('qr-code-toggle');
    const filled = unsavedFill('Feedback-page-QR'); // <Jun Kai/>

    if (toggle) {
      toggle.checked = Boolean(cfg.showLandingPageQRCode);
    }
    filled(); // <Jun Kai/>
    uiFileProblem('landing-qr-problem', cfg.problem); // <Jun Kai/>
    renderLandingQrPreview(); // <Jun Kai/> the preview, as setting .checked fires no change event

    setFormPill('landing-qr-status', 'QR setting loaded', 'success'); // <Jun Kai/> clears the pill
  } catch (error) {
    console.error('Failed to load landing page QR setting:', error);
    setFormPill('landing-qr-status', 'Failed to load the QR setting', 'error'); // <Jun Kai/>
    renderLandingQrPreview(); // <Jun Kai/>
  }
}

async function saveLandingPageQR() {
  try {
    const res = await fetch('/api/admin/form-ui');
    const cfg = await res.json();
    const toggle = document.getElementById('qr-code-toggle');
    const showLandingPageQRCode = Boolean(toggle && toggle.checked);
    const saved = unsavedSent(); // <Jun Kai/>
    if (cfg.held) throw Object.assign(new Error('File held'), { answer: UI_FILE_HELD }); // <Jun Kai/> its title is the built in one

    const payload = {
      background: typeof cfg.background === 'string' ? cfg.background : '',
      landingTitle: typeof cfg.landingTitle === 'string' ? cfg.landingTitle : '',
      landingSubtitle: typeof cfg.landingSubtitle === 'string' ? cfg.landingSubtitle : '',
      showLandingPageQRCode
    };

    const saveRes = await fetch('/api/admin/form-ui', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await saveRes.json();
    if (!saveRes.ok || !data.success) {
      throw Object.assign(new Error('Save failed'), { answer: data.error }); // <Jun Kai/>
    }
    uiFileProblem('landing-qr-problem', null); // <Jun Kai/>
    saved(); // <Jun Kai/>

    // <Jun Kai/> pills instead of the old status line
    setFormPill('landing-qr-status', showLandingPageQRCode ? 'Saved: the QR code shows on the start screen' : 'Saved: the QR code is hidden', 'success');
  } catch (error) {
    console.error('Failed to save landing page QR setting:', error);
    setFormPill('landing-qr-status', error.answer || 'Failed to save the QR setting', 'error'); // <Jun Kai/>
  }
}

function setCacheStorageStatus(type, message) {
  const el = document.getElementById('ai-cache-storage-status');
  if (!el) return;

  el.textContent = message;
  el.className = 'fm-status';
  if (type === 'success') {
    el.classList.add('fm-status--success');
  } else if (type === 'error') {
    el.classList.add('fm-status--error');
  } else {
    el.classList.add('fm-status--info');
  }
}

async function loadCacheStorageMode() {
  try {
    const res = await fetch('/api/admin/feedback-analysis-cache-storage');
    const data = await res.json();

    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to load cache storage mode');
    }

    const select = document.getElementById('ai-cache-storage-mode');
    const filled = unsavedFill('feedback-report'); // <Jun Kai/>
    if (select) {
      select.value = data.storageMode || 'both';
    }
    filled(); // <Jun Kai/>

    setCacheStorageStatus('info', `Current storage mode: ${data.storageMode || 'both'}`);
  } catch (error) {
    console.error('Failed to load cache storage mode:', error);
    setCacheStorageStatus('error', 'Failed to load cache storage mode');
  }
}

async function saveCacheStorageMode() {
  try {
    const select = document.getElementById('ai-cache-storage-mode');
    const storageMode = select ? select.value : 'both';
    const saved = unsavedSent(); // <Jun Kai/>

    const res = await fetch('/api/admin/feedback-analysis-cache-storage', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storageMode })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Failed to save cache storage mode');
    }

    saved(); // <Jun Kai/>
    setCacheStorageStatus('success', `Cache storage updated to ${data.storageMode}`);
  } catch (error) {
    console.error('Failed to save cache storage mode:', error);
    setCacheStorageStatus('error', 'Failed to save cache storage mode');
  }
}


