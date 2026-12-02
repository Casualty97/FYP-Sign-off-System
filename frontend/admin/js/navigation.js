// Owner: shared. Previous team: Nick (2).
// Part 18/30 of the admin page: page navigation and Bluetooth asset page (load order in admin.html).
// ==================== 17. NAVIGATION & PAGE MANAGEMENT ====================

let bluetoothAssetData = [];
let assetScannerData = null;
let assetPollTimer = null;
let assetRequestInFlight = false;
let assetPageEpoch = 0;
let assetSettingsSaved = null;
let assetSettingsDirty = false;
let assetSettingsSaving = false;
let assetAlertAudio;
let assetAlarmLoop;
let alarmingAssetIds = new Set();
let monitoredAssetIds = new Set();
let monitoringStarted = 0;

function resetAssetMonitoring() {
    monitoredAssetIds.clear();
    monitoringStarted = performance.now();
    clearAssetAlert();
}
const ASSET_SETTINGS_PRESETS = {
    strict: { threshold: -60, timeoutSeconds: 3 },
    balanced: { threshold: -75, timeoutSeconds: 5 },
    tolerant: { threshold: -85, timeoutSeconds: 10 }
};

function getAssetElements() {
    return {
        grid: document.getElementById('asset-grid'),
        totalCount: document.getElementById('asset-total-count'),
        detectedCount: document.getElementById('asset-detected-count'),
        offlineCount: document.getElementById('asset-offline-count'),
        scannerStatus: document.getElementById('asset-scanner-status')
    };
}

function getAssetSettingsElements() {
    return {
        form: document.getElementById('asset-settings-form'),
        threshold: document.getElementById('asset-settings-threshold'),
        timeout: document.getElementById('asset-settings-timeout'),
        alertEnabled: document.getElementById('asset-alert-enabled'),
        preset: document.getElementById('asset-settings-preset'),
        save: document.getElementById('asset-settings-save'),
        undo: document.getElementById('asset-settings-undo'),
        message: document.getElementById('asset-settings-message'),
        summary: document.getElementById('asset-settings-summary')
    };
}

function setAssetSettingsMessage(message, isError = false) {
    const element = getAssetSettingsElements().message;
    if (element) {
        element.textContent = message;
        element.classList.toggle('is-error', isError);
    }
}

function updateAssetSettingsControls() {
    const elements = getAssetSettingsElements();
    const disabled = !assetSettingsSaved || assetSettingsSaving;
    for (const input of [elements.threshold, elements.timeout, elements.preset, elements.alertEnabled]) if (input) input.disabled = disabled;
    if (elements.save) {
        elements.save.disabled = disabled || !assetSettingsDirty;
        elements.save.textContent = assetSettingsSaving ? 'Saving...' : 'Save settings';
    }
    if (elements.undo) elements.undo.disabled = disabled || !assetSettingsDirty;
}

function resetAssetSettingsForm(clearMessage = true) {
    const elements = getAssetSettingsElements();
    if (!assetSettingsSaved || !elements.form || assetSettingsSaving) return;
    elements.threshold.value = assetSettingsSaved.threshold;
    elements.timeout.value = assetSettingsSaved.timeoutSeconds;
    elements.alertEnabled.checked = assetSettingsSaved.alertEnabled === true;
    const matched = Object.keys(ASSET_SETTINGS_PRESETS).find(key => {
        const preset = ASSET_SETTINGS_PRESETS[key];
        return preset.threshold === assetSettingsSaved.threshold && preset.timeoutSeconds === assetSettingsSaved.timeoutSeconds;
    });
    elements.preset.value = matched || 'custom';
    assetSettingsDirty = false;
    if (clearMessage) setAssetSettingsMessage('Edits discarded. The saved settings are shown.');
    updateAssetSettingsControls();
}

function renderAssetSettings(settings) {
    const elements = getAssetSettingsElements();
    if (!elements.form || !settings) return;
    const firstLoad = !assetSettingsSaved;
    assetSettingsSaved = settings;
    elements.summary.textContent = `${settings.threshold} dBm / ${settings.timeoutSeconds}s`;
    if (!assetSettingsDirty && !assetSettingsSaving) resetAssetSettingsForm(false);
    if (firstLoad || settings.warning) setAssetSettingsMessage(settings.warning || '', !!settings.warning);
    updateAssetSettingsControls();
}

function markAssetSettingsDirty(event) {
    const elements = getAssetSettingsElements();
    if (event?.target === elements.preset) return;
    if (assetSettingsSaving || !assetSettingsSaved) return;
    assetSettingsDirty = true;
    if (event?.target !== elements.alertEnabled) elements.preset.value = 'custom';
    setAssetSettingsMessage('Unsaved changes. Click Save settings to apply them.');
    updateAssetSettingsControls();
}

function applyAssetSettingsPreset() {
    const elements = getAssetSettingsElements();
    const key = elements.preset.value;
    const preset = ASSET_SETTINGS_PRESETS[key];
    if (!preset || assetSettingsSaving || !assetSettingsSaved) return;
    elements.threshold.value = preset.threshold;
    elements.timeout.value = preset.timeoutSeconds;
    markAssetSettingsDirty();
    elements.preset.value = key;
}

async function saveAssetSettings(event) {
    event.preventDefault();
    const elements = getAssetSettingsElements();
    if (assetSettingsSaving || !assetSettingsSaved || !assetSettingsDirty || !elements.form.reportValidity()) return;
    const payload = {
        threshold: Number(elements.threshold.value), timeoutSeconds: Number(elements.timeout.value),
        alertEnabled: elements.alertEnabled.checked
    };
    if (payload.alertEnabled) enableAssetAlertSound();
    assetSettingsSaving = true;
    assetPageEpoch++; // Ignore an older asset poll that finishes after this save.
    updateAssetSettingsControls();
    setAssetSettingsMessage('Saving settings...');
    try {
        const data = await fetchAssetJson('/api/admin/assets/settings', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
        });
        if (payload.alertEnabled && data.settings?.alertEnabled !== true) {
            throw new Error('The alert setting was not saved. Restart the app and try again.');
        }
        if (assetSettingsSaved.alertEnabled !== data.settings.alertEnabled) resetAssetMonitoring();
        assetSettingsSaved = data.settings;
        assetScannerData = data.scanner;
        assetSettingsDirty = false;
        assetSettingsSaving = false;
        renderAssetSettings(data.settings);
        renderBluetoothAssets();
        setAssetSettingsMessage('Settings saved and applied. They will also be used after a restart.');
        loadAssetData(true);
    } catch (error) {
        setAssetSettingsMessage(error.message || 'Settings could not be saved. Your edits are still available.', true);
    } finally {
        assetSettingsSaving = false;
        updateAssetSettingsControls();
    }
}

function escapeAssetHtml(value) {
    if (typeof window.escapeHtml === 'function') {
        return window.escapeHtml(value);
    }

    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function formatAssetDate(value) {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleString('en-SG', { timeZone: 'Asia/Singapore' });
}

async function fetchAssetJson(url, options = {}) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
}

function playAssetAlertBeep() {
    if (assetAlertAudio?.state !== 'running') return;
    const now = assetAlertAudio.currentTime;
    const oscillator = assetAlertAudio.createOscillator();
    const volume = assetAlertAudio.createGain();
    oscillator.frequency.value = 880;
    volume.gain.setValueAtTime(0.12, now);
    volume.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    oscillator.connect(volume).connect(assetAlertAudio.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.25);
}

function syncAssetAlarmSound() {
    const unlock = document.getElementById('asset-alarm-unlock');
    const ready = assetAlertAudio?.state === 'running';
    unlock.hidden = ready;
    if (!alarmingAssetIds.size || !ready) {
        if (assetAlarmLoop) {
            assetAlarmLoop.stop();
            assetAlarmLoop.disconnect();
            assetAlarmLoop = null;
        }
        return;
    }
    if (assetAlarmLoop) return;
    // One short tone followed by silence. The audio clock repeats it independently of polling.
    const rate = assetAlertAudio.sampleRate;
    const buffer = assetAlertAudio.createBuffer(1, rate, rate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < rate * 0.35; i++) {
        const seconds = i / rate;
        const envelope = Math.min(1, seconds / 0.012, (0.35 - seconds) / 0.025);
        samples[i] = 0.22 * envelope * Math.sin(2 * Math.PI * 880 * seconds);
    }
    assetAlarmLoop = assetAlertAudio.createBufferSource();
    assetAlarmLoop.buffer = buffer;
    assetAlarmLoop.loop = true;
    assetAlarmLoop.connect(assetAlertAudio.destination);
    assetAlarmLoop.start();
}

async function enableAssetAlertSound() {
    const status = document.getElementById('asset-alert-sound-status');
    try {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!assetAlertAudio) {
            assetAlertAudio = new Audio();
            assetAlertAudio.onstatechange = syncAssetAlarmSound;
        }
        await assetAlertAudio.resume();
        if (assetAlertAudio.state !== 'running') throw new Error('Audio is unavailable');
        syncAssetAlarmSound();
        status.textContent = 'Sound is enabled in this tab.';
        return true;
    } catch {
        status.textContent = 'Could not play the test beep. Check your browser audio settings.';
    }
}

async function testAssetAlertSound() {
    if (await enableAssetAlertSound()) playAssetAlertBeep();
}

function clearAssetAlert() {
    alarmingAssetIds.clear();
    syncAssetAlarmSound();
    const dialog = document.getElementById('asset-range-alert');
    if (dialog.open) dialog.close();
}

function updateAssetAlerts(pollStarted) {
    const status = document.getElementById('asset-monitoring-status');
    if (!assetSettingsSaved?.alertEnabled) {
        resetAssetMonitoring();
        status.textContent = '';
        return;
    }
    // An unavailable scanner cannot confirm a new departure or a return.
    if (assetScannerData?.status !== 'running') {
        status.textContent = 'Waiting for the Bluetooth scanner.';
        return;
    }
    // signalAgeMs comes from the scanner clock. Comparing durations also works on remote admin laptops.
    const elapsed = pollStarted - monitoringStarted;
    const active = bluetoothAssetData.filter(asset => ['nearby', 'weak_signal', 'recovering', 'not_detected'].includes(asset.status));
    monitoredAssetIds = new Set(active.filter(asset => monitoredAssetIds.has(asset.bluetoothId) ||
        (asset.readingFresh && Number.isFinite(asset.signalAgeMs) && asset.signalAgeMs <= elapsed)
    ).map(asset => asset.bluetoothId));
    status.textContent = monitoredAssetIds.size
        ? `Monitoring ${monitoredAssetIds.size} of ${active.length} registered devices.`
        : 'Waiting for a fresh Bluetooth signal. Start your advertiser to arm the alarm.';
    const missing = active.filter(asset => monitoredAssetIds.has(asset.bluetoothId) && (
        asset.status === 'weak_signal' || (asset.status === 'recovering' && alarmingAssetIds.has(asset.bluetoothId))
    ));
    if (!missing.length) {
        clearAssetAlert();
        return;
    }
    alarmingAssetIds = new Set(missing.map(asset => asset.bluetoothId));
    const devices = document.getElementById('asset-range-devices');
    const message = missing.map(asset => {
        const reason = asset.status === 'weak_signal'
            ? `below threshold (${asset.rssi} dBm)`
            : `waiting for stable signal (${asset.rssi} dBm)`;
        return `${asset.name || asset.bluetoothId} — ${reason}`;
    }).join('\n');
    if (devices.textContent !== message) devices.textContent = message;
    const dialog = document.getElementById('asset-range-alert');
    if (!dialog.open) dialog.showModal();
    syncAssetAlarmSound();
}

function renderBluetoothAssets() {
    const { grid, totalCount, detectedCount, offlineCount, scannerStatus } = getAssetElements();
    if (!grid) return;

    if (scannerStatus) {
        const scanner = assetScannerData;
        scannerStatus.textContent = scanner
            ? `${scanner.message} Signal threshold: ${scanner.threshold} dBm. Detection timeout: ${scanner.timeoutMs / 1000}s.`
            : 'Scanner status is unavailable.';
    }
    const total = bluetoothAssetData.length;
    const detected = bluetoothAssetData.filter((asset) => asset.isDetected).length;
    const offline = Math.max(total - detected, 0);

    if (totalCount) totalCount.textContent = String(total);
    if (detectedCount) detectedCount.textContent = String(detected);
    if (offlineCount) offlineCount.textContent = String(offline);

    if (!total) {
        grid.innerHTML = `
            <div class="asset-empty-state">
                <strong>No Bluetooth assets yet</strong>
                Add the first Bluetooth ID to start building your asset registry.
            </div>
        `;
        return;
    }

    grid.innerHTML = bluetoothAssetData.map((asset) => {
        const name = escapeAssetHtml(asset.name || asset.bluetoothId);
        const bluetoothId = escapeAssetHtml(asset.bluetoothId || '-');
        const category = escapeAssetHtml(asset.category || '-');
        const location = escapeAssetHtml(asset.location || '-');
        const notes = escapeAssetHtml(asset.notes || '-');
        const lastSeen = asset.lastSeen ? formatAssetDate(asset.lastSeen) : 'Never detected';
        const statusClass = asset.isDetected ? 'detected' : 'offline';
        const statusText = ({
            nearby: 'Detected Nearby', weak_signal: 'Below signal threshold',
            recovering: 'Waiting for stable signal',
            not_detected: 'Not Detected', scanner_unavailable: 'Scanner unavailable',
            unsupported_id: 'Register a service UUID', inactive: 'Inactive'
        })[asset.status] || 'Unknown';
        const rssiText = Number.isFinite(asset.rssi)
            ? `${asset.rssi} dBm${asset.readingFresh ? '' : ' (last reading)'}` : 'No reading';
        const signalAge = Number.isFinite(asset.signalAgeMs) ? `${(asset.signalAgeMs / 1000).toFixed(1)}s` : 'No reading';
        const safeBluetoothId = String(asset.bluetoothId || '').replace(/'/g, "\\'");

        return `
            <article class="asset-card">
                <div class="asset-card-header">
                    <div>
                        <div class="asset-card-title">${name}</div>
                        <div class="asset-card-subtitle">Bluetooth ID: ${bluetoothId}</div>
                    </div>
                    <span class="asset-status-pill ${statusClass}">${statusText}</span>
                </div>

                <div class="asset-details">
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Category</span>
                        <span class="asset-detail-value">${category}</span>
                    </div>
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Location</span>
                        <span class="asset-detail-value">${location}</span>
                    </div>
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Notes</span>
                        <span class="asset-detail-value">${notes}</span>
                    </div>
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Signal strength</span>
                        <span class="asset-detail-value">${rssiText}</span>
                    </div>
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Time since last signal</span>
                        <span class="asset-detail-value">${signalAge}</span>
                    </div>
                    <div class="asset-detail-row">
                        <span class="asset-detail-label">Last Seen</span>
                        <span class="asset-detail-value">${lastSeen}</span>
                    </div>
                </div>

                <div class="asset-card-actions">
                    <button class="btn-secondary" onclick="showAddAssetModal('${safeBluetoothId}')">Edit</button>
                    <button class="btn-warning" onclick="deleteAsset('${safeBluetoothId}')">Delete</button>
                </div>
            </article>
        `;
    }).join('');
}

async function loadAssetData(quiet = false) {
    const { grid, scannerStatus, totalCount, detectedCount, offlineCount } = getAssetElements();
    if (!grid || assetRequestInFlight || assetSettingsSaving) return;
    assetRequestInFlight = true;
    const epoch = assetPageEpoch;
    const pollStarted = performance.now();
    if (!quiet) grid.innerHTML = '<div class="asset-empty-state">Loading assets...</div>';
    try {
        const data = await fetchAssetJson('/api/admin/assets');
        if (epoch !== assetPageEpoch) return;
        bluetoothAssetData = Array.isArray(data.assets) ? data.assets : [];
        assetScannerData = data.scanner || null;
        renderAssetSettings(data.settings);
        renderBluetoothAssets();
        updateAssetAlerts(pollStarted);
    } catch (error) {
        if (epoch !== assetPageEpoch) return;
        console.error('Asset load error:', error);
        if (scannerStatus) scannerStatus.textContent = 'Live status unavailable. Check the server is running.';
        for (const count of [totalCount, detectedCount, offlineCount]) if (count) count.textContent = '-';
        grid.innerHTML = '<div class="asset-empty-state"><strong>Could not refresh asset status</strong>Check the server and your admin session. Retrying automatically while this page is open.</div>';
    } finally {
        assetRequestInFlight = false;
    }
}

function stopAssetPolling() {
    clearInterval(assetPollTimer);
    assetPollTimer = null;
    assetPageEpoch++;
    resetAssetMonitoring();
}

document.getElementById('asset-range-alert').addEventListener('cancel', event => event.preventDefault());

function startAssetPolling() {
    stopAssetPolling();
    if (navigator.userActivation?.isActive) enableAssetAlertSound();
    loadAssetData();
    assetPollTimer = setInterval(() => {
        const page = document.getElementById('asset-page');
        if (page?.classList.contains('active') && (!document.hidden || assetSettingsSaved?.alertEnabled)) loadAssetData(true);
    }, 500);
}

function refreshAssetData() {
    loadAssetData();
}

function closeAssetModal() {
    const modal = document.getElementById('asset-modal');
    if (modal) modal.remove();
}

function showAddAssetModal(defaultBluetoothId = '') {
    closeAssetModal();

    const modal = document.createElement('div');
    modal.id = 'asset-modal';
    modal.className = 'asset-modal';
    modal.innerHTML = `
        <div class="asset-modal-panel">
            <div class="asset-modal-header">
                <div>
                    <h3>${defaultBluetoothId ? 'Edit Asset' : 'Add Bluetooth Asset'}</h3>
                    <p>${defaultBluetoothId ? 'Update the asset details for this Bluetooth ID.' : 'Enter the unique 128-bit service UUID advertised by this asset. Each tracked asset needs its own UUID.'}</p>
                </div>
                <button type="button" class="asset-modal-close" onclick="closeAssetModal()">×</button>
            </div>

            <form id="asset-form">
                <div class="asset-form-grid">
                    <div class="full-span">
                        <label for="asset-bluetooth-id">Advertised service UUID</label>
                        <input id="asset-bluetooth-id" name="bluetoothId" type="text" placeholder="7b9e1001-4c6a-4f52-9a83-28b176db1020" value="${escapeAssetHtml(defaultBluetoothId)}" ${defaultBluetoothId ? 'readonly' : ''} required>
                    </div>
                    <div>
                        <label for="asset-name">Asset Name</label>
                        <input id="asset-name" name="name" type="text" placeholder="Main Kiosk Tablet">
                    </div>
                    <div>
                        <label for="asset-category">Category</label>
                        <input id="asset-category" name="category" type="text" placeholder="Tablet / Tag / Sensor">
                    </div>
                    <div>
                        <label for="asset-location">Location</label>
                        <input id="asset-location" name="location" type="text" placeholder="Level 3, ESG Centre">
                    </div>
                    <div class="full-span">
                        <label for="asset-notes">Notes</label>
                        <textarea id="asset-notes" name="notes" placeholder="Any extra info for the asset."></textarea>
                    </div>
                </div>

                <div class="asset-form-actions">
                    <button type="button" class="btn-secondary" onclick="closeAssetModal()">Cancel</button>
                    <button type="submit" class="btn-primary">Save Asset</button>
                </div>
            </form>
        </div>
    `;

    document.body.appendChild(modal);

    if (defaultBluetoothId) {
        const current = bluetoothAssetData.find((asset) => asset.bluetoothId === defaultBluetoothId.toUpperCase());
        if (current) {
            document.getElementById('asset-name').value = current.name || '';
            document.getElementById('asset-category').value = current.category || '';
            document.getElementById('asset-location').value = current.location || '';
            document.getElementById('asset-notes').value = current.notes || '';
        }
    }

    document.getElementById('asset-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        const payload = Object.fromEntries(formData.entries());

        try {
            await fetchAssetJson('/api/admin/assets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            closeAssetModal();
            await loadAssetData();
            showNotification('Asset saved successfully', 'success');
        } catch (error) {
            console.error('Asset save error:', error);
            showNotification(error.message || 'Failed to save asset', 'error');
        }
    });
}

async function deleteAsset(bluetoothId) {
    if (!bluetoothId) return;
    const confirmed = confirm(`Delete the asset with Bluetooth ID "${bluetoothId}"?`);
    if (!confirmed) return;

    try {
        await fetchAssetJson(`/api/admin/assets/${encodeURIComponent(bluetoothId)}`, {
            method: 'DELETE'
        });
        await loadAssetData();
        showNotification('Asset deleted successfully', 'success');
    } catch (error) {
        console.error('Asset delete error:', error);
        showNotification(error.message || 'Failed to delete asset', 'error');
    }
}

// Show page with role-based access control
function showPage(pageName) {

    const userRole = sessionStorage.getItem('userRole');
    
    // Check if user is trying to access admin pages without system_admin role
    const adminPages = ['overlay', 'users', 'audit', 'questions', 'archive', 'lost-found', 'data-export', 'badge-email-templates', 'parameter-adjustment', 'asset']; // changes made by nick
    // <Jun Kai start>
    adminPages.push('visitor-archive');
    // <Jun Kai end>
    if (adminPages.includes(pageName) && userRole !== 'system_admin') {
        alert('Access denied. System Administrator privileges required.');
        return;
    }
    
    stopAssetPolling();

    // Special handling for data export page
    if (pageName === 'data-export') {
        if (!initDataExportPage()) {
            return;
        }
    }
    
    // Hide all pages
    document.querySelectorAll('.page').forEach(page => {
        page.classList.remove('active');
    });
    
    // Remove active class from all nav items
    document.querySelectorAll('.nav-item').forEach(item => {
        item.classList.remove('active');
    });
    
    // Show selected page
    document.getElementById(pageName + '-page').classList.add('active');
    
    // Highlight the sidebar item (dashboard quick actions are not inside a .nav-item)
    const clickedNav = event && event.target && event.target.closest ? event.target.closest('.nav-item') : null;
    const navItem = clickedNav || document.querySelector(`.nav-item[onclick*="showPage('${pageName}')"]`);
    if (navItem) navItem.classList.add('active');
    
    // Load data for specific pages
    if (pageName === 'dashboard') {
        loadDashboardData();
    } else if (pageName === 'feedback-data') {
        loadFeedbackData();
    } else if (pageName === 'feedback-report') {
        loadFlaggedFeedback();
        loadVisitorTrendsData();
        loadCacheStorageMode();
    } else if (pageName === 'digital-tree') {
        loadDigitalTreeData();
    } else if (pageName === 'health') {
        loadHealth();
        startHealthPolling();
    // <Jun Kai start>
    } else if (pageName === 'hardware') {
        loadHardware();
        startHardwarePolling();
    } else if (pageName === 'visitor-archive') {
        vaLoad();
        vaStartPolling();
    // <Jun Kai end>
    } else if (pageName === 'tree-adjustment') {
        initTreeStageMode();
        loadTreeStageSelection();
        loadTreeTitleSettings();
        updateAutoStagePreview();
    } else if (pageName === 'pledgeboard') {
        loadAdminPledgeboard();
    } else if (pageName === 'overlay') {
        loadOverlayData();
    } else if (pageName === 'asset') {
        startAssetPolling();
    } else if (pageName === 'users') {
        loadUserManagementData();
    } else if (pageName === 'questions') {
        loadQuestionManagementData();
    } else if (pageName === 'audit') {
        loadAuditLogs();
    // changes made by nick
    } else if (pageName === 'lost-found') {
        loadLostFoundReports();
    } else if (pageName === 'archive') {
        loadArchiveData();
        initializeDeletionControls();
    } else if (pageName === 'theme-settings') {
        initThemeSettings();
    } else if (pageName === 'timer-countdown') {
        loadTimerCountdownSetting();
    } else if (pageName === 'server-schedule') {
        loadSchedules();
        loadServerMode();
        checkServerStatus();
        loadAutomationStatus();
        startServerStatusPolling();
    } else if (pageName === 'form-management') {
    loadFormUISettings();
    } else if (pageName === 'Feedback-page-QR') {
    loadLandingPageQR();
    } else if (pageName === 'email-management') {
    loadEmailConfig();
    } else if (pageName === 'badge-email-templates') {
    loadBadgeEmailTemplates();
    } else if (pageName === 'parameter-adjustment') {
    loadParameters();
    } else if (pageName === 'vip') {
    loadVipManagementData();
    }
    
    
}

function openPulsePage() {
    window.location.href = '/pulse';
}

// Initialize archive page
function initializeArchivePage() {
    loadArchiveData();
    initializeDeletionControls();
}


window.addEventListener('pagehide', stopAssetPolling);
