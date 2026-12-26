// Owner: Role 3, Jun Kai. Previous team: Yu Kang (12).
// Part 10/30 of the admin page: feedback sentiment analysis (load order in admin.html).
// ==================== Feedback Sentiment Analysis ====================

// Switch between feedback report tabs
function switchFeedbackTab(tabId) {

    // Hide all contents
    document.querySelectorAll('.feedback-tab-content').forEach(content => {
        content.classList.remove('active');
    });

    // Remove active from buttons
    document.querySelectorAll('.feedback-tab').forEach(btn => {
        btn.classList.remove('active');
    });

    // Show selected tab
    document.getElementById(tabId).classList.add('active');

    // Activate clicked button
    event.currentTarget.classList.add('active');
}


// Escape HTML to prevent XSS
function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}


// <Jun Kai start> the list shows the newest five until somebody asks for all, so the analysis under it stays within reach
const FLAGGED_FOLD = 5;
let flaggedFolded = true;

function foldFlagged() {
    const rows = [...document.querySelectorAll('#flagged-feedback-table-body tr[data-feedback-id]')], foot = document.getElementById('flagged-foot');
    rows.forEach((row, i) => { row.hidden = flaggedFolded && i >= FLAGGED_FOLD; });
    if (!foot) return;
    foot.hidden = rows.length <= FLAGGED_FOLD;
    const button = document.getElementById('flagged-more');
    document.getElementById('flagged-more-text').textContent = flaggedFolded ? `Showing the ${FLAGGED_FOLD} newest of ${rows.length} submissions.` : `Showing all ${rows.length} submissions.`;
    button.textContent = flaggedFolded ? `Show all ${rows.length} submissions` : 'Show fewer';
    button.setAttribute('aria-expanded', String(!flaggedFolded));
}

function flaggedMoreClick() {
    flaggedFolded = !flaggedFolded;
    foldFlagged();
    // folded again the page is much shorter: the button stays in view
    document.getElementById('flagged-more').scrollIntoView({ block: 'nearest' });
}
// <Jun Kai end>

async function loadFlaggedFeedback() {
    const tbody = document.getElementById('flagged-feedback-table-body');
    const summary = document.getElementById('flagged-feedback-summary');

    if (!tbody) return;
    prepareFeedbackReportsPage(); // <Jun Kai/>

    tbody.innerHTML = '<tr><td colspan="6" class="fr-empty">Loading flagged feedback...</td></tr>'; // <Jun Kai/>
    const old = document.getElementById('flagged-count'); // <Jun Kai/> the number of the last load goes with its rows
    if (old) old.hidden = true; // <Jun Kai/>

    try {
        const response = await fetch('/api/admin/flagged-feedback', {
            credentials: 'include',
            headers: {
                'x-username': sessionStorage.getItem('loggedUser')
            }
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || 'Failed to load flagged feedback');
        }

        renderFlaggedFeedback(data.flagged || [], data.feedbackCount || 0); // <Jun Kai/> it also writes the summary and the count
    } catch (error) {
        console.error('Error loading flagged feedback:', error);
        // <Jun Kai start>
        tbody.innerHTML = `<tr><td colspan="6" class="fr-empty is-error">Unable to load flagged feedback<br><small>${escapeHtmlSafe(error.message)}</small></td></tr>`;
        const count = document.getElementById('flagged-count');
        if (count) count.hidden = true;
        foldFlagged();
        // <Jun Kai end>

        if (summary) {
            summary.textContent = 'Flagged feedback could not be loaded. Check the server logs if this repeats.';
        }
    }
}

function renderFlaggedFeedback(items, feedbackCount) {
    const tbody = document.getElementById('flagged-feedback-table-body');
    if (!tbody) return;

    // <Jun Kai start> the red count next to the title and one sentence under it
    const count = document.getElementById('flagged-count');
    const summary = document.getElementById('flagged-feedback-summary');
    if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="fr-empty">No flagged feedback. Archived submissions are not checked here.</td></tr>';
        if (count) count.hidden = true;
        foldFlagged();
        if (summary) summary.textContent = 'The answers, the pledges and the names are checked. A flagged answer or pledge normally hides the submission from the tree page, also after it is archived. A name hides nothing.';
        return;
    }
    // <Jun Kai end>

    // Aggregate items by feedback_id so we display one row per feedback entry.
    const grouped = {};
    items.forEach(item => {
        const id = item.feedback_id || 'unknown';
        if (!grouped[id]) {
            grouped[id] = {
                feedback_id: id,
                name: item.name || 'Anonymous',
                date: item.date || '-',
                matchedKeywords: [],
                answers: [],
                comment: '',
                inName: false // <Jun Kai/>
            };
        }

        // collect keywords
        if (Array.isArray(item.matchedKeywords)) {
            grouped[id].matchedKeywords.push(...item.matchedKeywords);
        }

        // distinguish answer vs comment
        if ((item.source || '').toLowerCase() === 'answer') {
            if (item.text) grouped[id].answers.push(item.text);
        } else if (item.source === 'Name') { // <Jun Kai/> the name has its own column
            grouped[id].inName = true;
        } else {
            // treat other sources (including Comment) as pledge/comment text
            if (item.text) grouped[id].comment = grouped[id].comment ? grouped[id].comment + ' ' + item.text : item.text;
        }
    });

    // <Jun Kai start> one row per submission: where the flagged words were (feedback, pledge or both), the words as tags,
    // and "none" for a text that was not flagged
    const none = '<span class="fr-none">none</span>';
    // the newest first: a higher id was saved later
    const rows = Object.values(grouped).sort((a, b) => (Number(b.feedback_id) || 0) - (Number(a.feedback_id) || 0)).map(entry => {
        const uniqueKeywords = Array.from(new Set(entry.matchedKeywords || []));
        const keywordBadges = uniqueKeywords.map(k => `<span class="ui-tag is-amber">${escapeHtmlSafe(k)}</span>`).join('');
        const feedbackText = (entry.answers || []).join('; ');
        const pledgeText = entry.comment || '';
        const texts = [feedbackText && 'feedback', pledgeText && 'pledge'].filter(Boolean);
        const source = !texts.length ? 'In the name' : [...texts, ...(entry.inName ? ['name'] : [])].join(' and ').replace(/^./, (first) => first.toUpperCase());

        return `
            <tr data-feedback-id="${escapeHtmlSafe(entry.feedback_id)}">
                <td class="fr-date">${escapeHtmlSafe(formatFlaggedDate(entry.date))}</td>
                <td>${escapeHtmlSafe(entry.name)}</td>
                <td>${source}</td>
                <td><div class="flagged-keyword-list">${keywordBadges}</div></td>
                <td class="flagged-feedback-text">${feedbackText ? escapeHtmlSafe(feedbackText) : none}</td>
                <td class="flagged-pledge-text">${pledgeText ? escapeHtmlSafe(pledgeText) : none}</td>
            </tr>
        `;
    }).join('');

    tbody.innerHTML = rows;
    foldFlagged();

    const submissions = Object.keys(grouped).length;
    if (count) {
        count.textContent = String(submissions);
        count.hidden = false;
    }
    if (summary) {
        // a name stands on the tree, so it is never said to be hidden
        const hidden = Object.values(grouped).filter((entry) => entry.answers.length || entry.comment).length;
        const named = Object.values(grouped).filter((entry) => entry.inName).length, texts = items.length - named;
        summary.textContent = [
            texts && `${texts} flagged text${texts === 1 ? '' : 's'} in ${hidden} submission${hidden === 1 ? '' : 's'}. A flagged answer or pledge normally hides the submission from the tree page.`,
            named && `In ${named} submission${named === 1 ? '' : 's'} the name holds a flagged word. A name hides nothing from the tree page.`
        ].filter(Boolean).join(' ');
    }
    // <Jun Kai end>
}

// <Jun Kai start>
// The modes that run an AI model (Xenova on this server, Qwen, Gemma and LocalGPT through Ollama) follow the Local AI
// Reports AI modes switch of the AI Settings page. They are only offered while the page knows that they are on (the server
// refuses them otherwise). With one mode left there is nothing to pick, so the switch and the AI cache button go too. Run
// when Feedback Reports opens (navigation.js).
const ANALYSIS_MODEL_MODES = ['xenova', 'qwen', 'gemma', 'localgpt'];
async function refreshAnalysisModes() {
    const select = document.getElementById('analysis-mode');
    if (!select) return;
    let localAi = false;
    try {
        const response = await fetch('/api/admin/ai-settings', { cache: 'no-store' }); // <Jun Kai/> the AI Settings page
        const data = await response.json();
        if (response.ok && data.success && data.effective) localAi = data.effective.reportModels === true;
    } catch {
        // not known: only the rule-based analysis, which always works
    }
    for (const option of select.options) {
        if (ANALYSIS_MODEL_MODES.includes(option.value)) option.disabled = !localAi;
    }
    if (!localAi && ANALYSIS_MODEL_MODES.includes(select.value)) {
        select.value = 'rule-based';
        updateAnalysisTitle();
    }
    if (!localAi) closeAiCachePanel();
    document.getElementById('ai-cache-open').hidden = !localAi;
    renderAnalysisModes();
}

// Feedback Reports A: the five modes as one switch. The hidden select stays the source of truth, so the analysis and
// refreshAnalysisModes (which turns the AI modes off) work as before; the switch only mirrors it.
function renderAnalysisModes() {
    const select = document.getElementById('analysis-mode');
    const box = document.getElementById('fr-modes');
    if (!select || !box) return;
    const modes = [...select.options].filter((option) => !option.disabled);
    box.hidden = modes.length < 2;
    box.innerHTML = modes.map((option) => `
        <button type="button" role="radio" data-mode="${escapeHtmlSafe(option.value)}" aria-checked="${option.value === select.value}"
            >${escapeHtmlSafe(option.textContent)}</button>`).join('');
}

let feedbackReportsReady = false;
function prepareFeedbackReportsPage() {
    if (feedbackReportsReady) return;
    feedbackReportsReady = true;
    document.querySelectorAll('#feedback-report-page [data-fb-icon]').forEach((slot) => {
        slot.innerHTML = uiIcon(slot.dataset.fbIcon, slot.tagName === 'BUTTON' ? 18 : 15);
    });
    renderAnalysisModes();
    document.getElementById('fr-modes').addEventListener('click', (event) => {
        const button = event.target.closest('button[data-mode]');
        if (!button) return;
        document.getElementById('analysis-mode').value = button.dataset.mode;
        updateAnalysisTitle();
        renderAnalysisModes();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || document.getElementById('ai-cache-panel').hidden) return;
        if (document.querySelector('dialog[open]')) return; // <Jun Kai/> a kit window above the panel closes first
        closeAiCachePanel();
    });
}

function openAiCachePanel() {
    const panel = document.getElementById('ai-cache-panel');
    panel.hidden = false;
    document.getElementById('feedback-report-page').classList.add('ui-has-sidepanel');
    document.getElementById('ai-cache-title').focus({ preventScroll: true });
    loadCacheStorageMode();
}

function closeAiCachePanel() {
    const panel = document.getElementById('ai-cache-panel');
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    document.getElementById('feedback-report-page').classList.remove('ui-has-sidepanel');
    document.getElementById('ai-cache-open').focus({ preventScroll: true });
}

// "21 Nov, 9:58 am" for a date the browser can read; anything else is shown as it came
function formatFlaggedDate(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return value || '-';
    return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${date.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' })}`;
}
// <Jun Kai end>

// Update feedback analysis title based on selected mode (Done by Yu Kang)
function updateAnalysisTitle() {
    const select = document.getElementById('analysis-mode');
    const title = document.getElementById('feedback-analysis-header');

    if (!select || !title) return;

    const selectedText =
        select.options[select.selectedIndex].text;

    title.textContent =
        `Feedback analysis (${selectedText})`; // <Jun Kai/> the new page's sentence case
}

// Done by Yu Kang
// Analyze and display all feedback answer values
async function analyzeFeedbackDataLegacy() {
    const resultsContainer = document.getElementById('feedback-analysis-results');
    const output = document.getElementById('feedback-analysis-output');

    if (!resultsContainer || !output) {
        return;
    }

    resultsContainer.style.display = 'block';
    output.innerHTML = `
        <div style="padding: 20px; color: #64748b; text-align: center;">
            Analyzing feedback sentiment...
        </div>
    `;

    try {
        const response = await fetch('/api/admin/feedback-insight-summary', {
            headers: {
                'x-username': sessionStorage.getItem('loggedUser')
            }
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error(data.error || 'Failed to analyze feedback');
        }

        const { positive, neutral, negative, total } = data.sentiment;
        
        output.innerHTML = `
            <div style="display: flex; gap: 30px; align-items: center;">
                <div style="flex: 1; position: relative; height: 300px;">
                    <canvas id="sentimentChart"></canvas>
                </div>
                <div style="flex: 0.6; padding: 20px; background: #f8fafc; border-radius: 8px;">
                    <div style="margin-bottom: 15px; font-size: 14px;">
                        <div style="color: #475569; margin-bottom: 12px;">
                            <strong style="color: #10b981;">✓ Positive:</strong> ${positive} (${total > 0 ? ((positive/total)*100).toFixed(1) : 0}%)
                        </div>
                        <div style="color: #475569; margin-bottom: 12px;">
                            <strong style="color: #f59e0b;">◆ Neutral:</strong> ${neutral} (${total > 0 ? ((neutral/total)*100).toFixed(1) : 0}%)
                        </div>
                        <div style="color: #475569;">
                            <strong style="color: #ef4444;">✗ Negative:</strong> ${negative} (${total > 0 ? ((negative/total)*100).toFixed(1) : 0}%)
                        </div>
                    </div>
                    <div style="border-top: 1px solid #e2e8f0; padding-top: 12px; font-size: 13px; color: #64748b;">
                        <strong>Total answers analyzed:</strong> ${total}
                    </div>
                </div>
            </div>
        `;

        // Create sentiment chart
        //setTimeout(() => createSentimentChart(positive, neutral, negative), 100);
        requestAnimationFrame(() => {
            createSentimentChart(positive, neutral, negative);
        });
        
    } catch (error) {
        console.error('Error analyzing feedback sentiment:', error);
        output.innerHTML = `
            <div style="padding: 20px; color: #ef4444; text-align: center;">
                Error analyzing feedback sentiment<br>
                <small>${escapeHtml(error.message)}</small>
            </div>
        `;
    }
}

// Render AI Insight Summary category cards (Done by Yu Kang)
// <Jun Kai start> tone is a class of the page ("is-negative", "is-positive") instead of an inline colour
function renderInsightPanel(title, items, tone, emptyText) {
    const content = items.length
        ? items.map(item => `
            <div class="fr-panel-item">
                <div class="fr-panel-row">
                    <strong>${escapeHtml(item.label)}</strong>
                    <span class="fr-panel-count">${Number(item.count || 0)}</span>
                </div>
                ${(item.examples || []).map(example => `<blockquote>${escapeHtml(example.text)}</blockquote>`).join('')}
            </div>
        `).join('')
        : `<p class="fr-panel-empty">${escapeHtml(emptyText)}</p>`;

    return `
        <section class="fr-panel ${tone}">
            <h4>${escapeHtml(title)}</h4>
            ${content}
        </section>
    `;
}
// <Jun Kai end>

// Render AI Insight Summary suggested admin action cards (Done by Yu Kang)
function renderActionPanel(title, items) {
    // <Jun Kai start> styled by the page's classes
    const content = items.length
        ? items.map(item => `
            <div class="fr-panel-item">
                <div class="fr-panel-row">
                    <strong>${escapeHtml(item.title)}</strong>
                    <span class="ui-tag is-blue">${escapeHtml(item.priority || 'Medium')}</span>
                </div>
                <p>${escapeHtml(item.action)}</p>
            </div>
        `).join('')
        : '<p class="fr-panel-empty">No action needed yet.</p>';

    return `
        <section class="fr-panel is-action">
            <h4>${escapeHtml(title)}</h4>
            ${content}
        </section>
    `;
    // <Jun Kai end>
}

function getFeedbackInsightsBySentiment(sentiment) {
    const items = Array.isArray(window.latestFeedbackInsightItems) ? window.latestFeedbackInsightItems : [];
    return items.filter(item => String(item.sentiment || '').toLowerCase() === sentiment);
}

// <Jun Kai start> closes the insights window; now=true removes it at once (a new one is about to open)
function closeFeedbackInsightsModal(now = false) {
    const modal = document.getElementById('feedback-insights-modal');
    if (!modal) return;
    if (now) modal.remove();
    else closeKitViewer(modal);
}
// <Jun Kai end>

// Filter feedback items by date range (Done by Yu Kang)
function filterFeedbackItemsByDate(items, fromDate, toDate) {
    return items.filter(item => {
        if (!item.date) return false;

        const itemDate = new Date(item.date);

        if (fromDate) {
            const start = new Date(fromDate);
            start.setHours(0, 0, 0, 0);

            if (itemDate < start) return false;
        }

        if (toDate) {
            const end = new Date(toDate);
            end.setHours(23, 59, 59, 999);

            if (itemDate > end) return false;
        }

        return true;
    });
}

// Open modal to view feedback insights by sentiment (Done by Yu Kang)
// <Jun Kai start> rebuilt as a kit window: the date filter on top, each item as plain text (visitor words never become
// HTML), the count in a status pill under the title; Escape or Close closes it
function openFeedbackInsightsModal(sentiment) {
    const normalizedSentiment = String(sentiment || '').toLowerCase();
    const items = getFeedbackInsightsBySentiment(normalizedSentiment);
    const titleMap = { positive: 'Positive feedback', neutral: 'Neutral feedback', negative: 'Negative feedback' };
    const toneMap = { positive: 'ok', neutral: 'warn', negative: 'down' };

    closeFeedbackInsightsModal(true);
    const { dialog, body } = openKitViewer({ className: 'insights-popup', title: titleMap[normalizedSentiment] || 'Feedback', wide: true });
    dialog.id = 'feedback-insights-modal';
    const head = dialog.querySelector('.va-dialog-head > div');
    const count = document.createElement('div');
    count.className = 'va-dialog-sub kit-insight-count';
    head.appendChild(count);
    const showCount = (n) => { count.innerHTML = uiPill(toneMap[normalizedSentiment] || 'muted', `${n} ${n === 1 ? 'item' : 'items'}`); };

    const filter = document.createElement('div');
    filter.className = 'kit-insight-filter';
    filter.innerHTML = `
        <div class="ui-field"><label class="ui-label" for="feedbackDateFrom">From</label><input type="date" id="feedbackDateFrom" class="ui-input"></div>
        <div class="ui-field"><label class="ui-label" for="feedbackDateTo">To</label><input type="date" id="feedbackDateTo" class="ui-input"></div>
        <button type="button" id="applyFeedbackDateFilter" class="ui-btn ui-btn-primary">Apply</button>
        <button type="button" id="clearFeedbackDateFilter" class="ui-btn ui-btn-secondary">Clear</button>`;
    const list = document.createElement('div');
    list.id = 'feedbackModalContent';
    list.className = 'kit-insight-list';
    body.append(filter, list);

    const renderItems = (shown) => {
        list.replaceChildren();
        if (!shown.length) {
            const empty = document.createElement('p');
            empty.className = 'kit-viewer-empty';
            empty.textContent = items.length ? 'No feedback in these dates.' : `No ${normalizedSentiment} feedback was found for the selected analysis window.`;
            list.appendChild(empty);
        }
        shown.forEach((item) => {
            const row = document.createElement('article');
            row.className = 'kit-insight';
            const top = document.createElement('div');
            top.className = 'kit-insight-head';
            const source = document.createElement('strong');
            source.textContent = item.source || 'Feedback';
            const date = document.createElement('span');
            date.className = 'kit-insight-date';
            date.textContent = item.date || '';
            top.append(source, date);
            row.appendChild(top);
            if (item.question) {
                const question = document.createElement('p');
                question.className = 'kit-insight-q';
                question.textContent = item.question;
                row.appendChild(question);
            }
            const text = document.createElement('p');
            text.className = 'kit-insight-text';
            text.textContent = item.text || '';
            row.appendChild(text);
            if (item.words && item.words.length) { // the rules say why, an AI engine does not
                const why = document.createElement('div');
                why.className = 'kit-insight-date';
                why.textContent = `Because of: ${item.words.join(', ')}`;
                row.appendChild(why);
            }
            list.appendChild(row);
        });
        showCount(shown.length);
    };

    filter.querySelector('#applyFeedbackDateFilter').addEventListener('click', () => {
        renderItems(filterFeedbackItemsByDate(items, filter.querySelector('#feedbackDateFrom').value, filter.querySelector('#feedbackDateTo').value));
    });
    filter.querySelector('#clearFeedbackDateFilter').addEventListener('click', () => {
        filter.querySelector('#feedbackDateFrom').value = '';
        filter.querySelector('#feedbackDateTo').value = '';
        renderItems(items);
    });
    renderItems(items);
}
// <Jun Kai end>

// Analyze feedback into AI Insight Summary (Done by Yu Kang)
let feedbackAnalysisAbortController = null;
let feedbackAnalysisRunId = 0;

async function analyzeFeedbackData() {
     updateAnalysisTitle();

    const resultsContainer = document.getElementById('feedback-analysis-results');
    const output = document.getElementById('feedback-analysis-output');
    const analyzeButton = document.getElementById('analyze-feedback-btn');

    if (!resultsContainer || !output) return;

    if (feedbackAnalysisAbortController) {
        feedbackAnalysisAbortController.abort();
    }

    const runId = ++feedbackAnalysisRunId;
    const controller = new AbortController();
    feedbackAnalysisAbortController = controller;

    resultsContainer.style.display = 'block';
    output.innerHTML = '<div class="fr-wait">Analyzing feedback insights...</div>'; // <Jun Kai/>
    document.getElementById('fr-analysis-sub').textContent = ''; // <Jun Kai/> the count of an older result must not stand over a failed one
    if (analyzeButton) {
        analyzeButton.disabled = true;
        analyzeButton.dataset.originalText = analyzeButton.dataset.originalText || analyzeButton.textContent;
        analyzeButton.textContent = 'Analyzing...';
    }

    try {
        const analysisMode = document.getElementById('analysis-mode')?.value || 'rule-based';

        const response = await fetch(`/api/admin/feedback-insight-summary?mode=${encodeURIComponent(analysisMode)}`, {
            signal: controller.signal,
            credentials: 'include',
            headers: {
                'x-username': sessionStorage.getItem('loggedUser')
            }
        });

        const data = await response.json();
        if (!response.ok || !data.success) {
            // <Jun Kai start> the AI modes were switched off since the page opened: the list catches up
            if (data.localAiOff) refreshAnalysisModes();
            // <Jun Kai end>
            throw new Error(data.error || 'Failed to analyze feedback');
        }

        const { positive = 0, neutral = 0, negative = 0, total = 0 } = data.sentiment || {};
        const insights = data.insights || {};
        const summary = insights.summary || {}; // <Jun Kai/> the sentences come from the server (analysis/summary.js)
        const analyzedItems = Array.isArray(data.analyzedItems) ? data.analyzedItems : [];

        // Extract timeline data (expects data.timeline = array of { date, positive, neutral, negative })
        let timeline = Array.isArray(data.timeline) ? data.timeline : [];
        if (timeline.length === 0 && analyzedItems.length > 0) {
            timeline = buildTimelineFromItems(analyzedItems);
        }
        console.log('📊 Timeline for line chart:', timeline);

        // <Jun Kai start> the same parts as before, styled by the page's classes (light and dark) instead of inline colours
        const modeLabel = document.getElementById('analysis-mode')?.selectedOptions[0]?.textContent || 'Rule-based';
        const sub = document.getElementById('fr-analysis-sub');
        const read = summary.answersRead || total;
        if (sub) sub.textContent = `${modeLabel} result, ${read} text response${read === 1 ? '' : 's'} analysed`;
        output.innerHTML = `
            <div class="fr-result-top">
                <div class="fr-chart">
                    <canvas id="sentimentChart"></canvas>
                </div>

                <div class="fr-summary">
                    <h4>Summary</h4>
                    <div class="fr-sentiments">
                        <button type="button" class="is-positive" onclick="openFeedbackInsightsModal('positive')">Positive ${positive}</button>
                        <button type="button" class="is-neutral" onclick="openFeedbackInsightsModal('neutral')">Neutral ${neutral}</button>
                        <button type="button" class="is-negative" onclick="openFeedbackInsightsModal('negative')">Negative ${negative}</button>
                    </div>
                    <!--<div style=" 
                        display: inline-block;
                        margin-bottom: 12px;
                        padding: 6px 10px;
                        background: #e2e8f0;
                        border-radius: 999px;
                        font-size: 12px;
                        font-weight: 600;
                        color: #334155;
                    ">
                        Analysis Engine: ${escapeHtml((data.mode || 'rule-based').toUpperCase())}
                    </div> -->

                    <p class="fr-summary-text">${escapeHtml(summary.text || '')}</p>
                    <div class="fr-shares">
                        <div><strong class="is-positive">Positive</strong> ${positive} (${total > 0 ? ((positive / total) * 100).toFixed(1) : 0}%)</div>
                        <div><strong class="is-neutral">Neutral</strong> ${neutral} (${total > 0 ? ((neutral / total) * 100).toFixed(1) : 0}%)</div>
                        <div><strong class="is-negative">Negative</strong> ${negative} (${total > 0 ? ((negative / total) * 100).toFixed(1) : 0}%)</div>
                    </div>
                    <div class="fr-facts">
                        <span>${summary.answersRead > total ? `<strong>Answers read:</strong> ${Number(summary.answersRead)}, an opinion about the visit was found in ${total}` : `<strong>Text responses analysed:</strong> ${total}`}</span>
                        <span><strong>Period:</strong> ${escapeHtml(summary.period || '')}</span>
                        <span><strong>Pledges left out:</strong> ${Number(summary.pledgesLeftOut || 0)}, a pledge says nothing about the visit</span>
                    </div>
                </div>
            </div>

            <div class="fr-panels">
                ${renderInsightPanel('Top concerns', insights.topConcerns || [], 'is-negative', 'No common concern was found.')}
                ${renderInsightPanel('Top compliments', insights.topCompliments || [], 'is-positive', 'No common compliment was found.')}
                ${renderActionPanel('Suggested admin actions', insights.suggestedActions || [])}
            </div>

            <div class="fr-trend">
                <div class="fr-trend-head">
                    <div>
                        <h4 id="feedbackDemographicsHeading">Text responses over time (all time)</h4>
                        <p class="fr-sub">Each point counts the text responses of one day that hold an opinion. One visitor can give several. Archived feedback is not counted.</p>
                    </div>
                    <div class="fr-ranges" id="timeRangeButtons" role="group" aria-label="Range">
                        <button type="button" class="btn-range" data-range="weekly">Weekly</button>
                        <button type="button" class="btn-range" data-range="monthly">Monthly</button>
                        <button type="button" class="btn-range" data-range="yearly">Yearly</button>
                        <button type="button" class="btn-range active" data-range="all">All time</button>
                    </div>
                </div>
                <div class="fr-trend-chart">
                    <canvas id="sentimentLineChart"></canvas>
                </div>
            </div>
        `;
        // <Jun Kai end>

        setTimeout(() => {
            createSentimentChart(positive, neutral, negative); 
            window.latestFeedbackInsightItems = analyzedItems;

            // --- Handle range button --- 
            const buttons = document.querySelectorAll('.btn-range');
            const defaultRange = 'all';

            // Function to update chart and active state
            function setRange(range) {
                window.currentTimeRange = range;
                updateLineChartForRange(range);
            }

            buttons.forEach(btn => {
                btn.addEventListener('click', function() {
                    // Remove all active class
                    buttons.forEach(b => b.classList.remove('active'));
                    this.classList.add('active');
                    setRange(this.dataset.range);
                })
            });

            const defaultBtn = document.querySelector(`.btn-range[data-range="all"]`);
            if (defaultBtn) defaultBtn.classList.add('active');
            setRange(defaultRange);
        }, 100);

    } catch (error) {
        if (error.name === 'AbortError') {
            return;
        }

        console.error('Error analyzing feedback insights:', error);
        output.innerHTML = `<div class="fr-wait is-error">Error analyzing feedback insights<br><small>${escapeHtml(error.message)}</small></div>`; // <Jun Kai/>
    } finally {
        if (feedbackAnalysisAbortController === controller) {
            feedbackAnalysisAbortController = null;
        }

        if (analyzeButton && feedbackAnalysisRunId === runId) {
            analyzeButton.disabled = false;
            analyzeButton.textContent = analyzeButton.dataset.originalText || 'Analyze Feedback';
        }
    }
}

// Create sentiment analysis line chart (added by Yu Kang)
function createSentimentLineChart(timelineData) {
    const canvas = document.getElementById('sentimentLineChart');
    if (!canvas) {
        console.warn('Line chart canvas not found');
        return;
    }
    if (typeof Chart === 'undefined') {
        uiGraphMissing(canvas, 'Positive, Neutral and Negative in the summary open the texts with their dates.'); // <Jun Kai/>
        return;
    }

    // Destroy existing instance
    if (window.sentimentLineChartInstance) {
        window.sentimentLineChartInstance.destroy();
    }

    // If no timeline data, show a placeholder
    if (!timelineData || timelineData.length === 0) {
        const ctx = canvas.getContext('2d');
        window.sentimentLineChartInstance = new Chart(ctx, {
            type: 'line',
            data: {
                labels: ['No data'],
                datasets: [
                    { label: 'Positive', data: [0], borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.1)' },
                    { label: 'Neutral', data: [0], borderColor: '#f59e0b', backgroundColor: 'rgba(245,158,11,0.1)' },
                    { label: 'Negative', data: [0], borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,0.1)' }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: { y: { min: 0, ticks: { precision: 0 } } }, // <Jun Kai/> nothing to count is 0, not a scale down to -1
                plugins: {
                    legend: { position: 'top' }
                }
            }
        });
        return;
    }

    // Extract labels (dates) and data series
    const labels = timelineData.map(item => item.date);
    const positiveData = timelineData.map(item => item.positive || 0);
    const neutralData = timelineData.map(item => item.neutral || 0);
    const negativeData = timelineData.map(item => item.negative || 0);

    const ctx = canvas.getContext('2d');
    // <Jun Kai/> monotone: a plain curve dips under 0 beside a day without feedback
    window.sentimentLineChartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Positive',
                    data: positiveData,
                    borderColor: '#10b981',
                    backgroundColor: 'rgba(16, 185, 129, 0.05)',
                    cubicInterpolationMode: 'monotone',
                    fill: true
                },
                {
                    label: 'Neutral',
                    data: neutralData,
                    borderColor: '#f59e0b',
                    backgroundColor: 'rgba(245, 158, 11, 0.05)',
                    cubicInterpolationMode: 'monotone',
                    fill: true
                },
                {
                    label: 'Negative',
                    data: negativeData,
                    borderColor: '#ef4444',
                    backgroundColor: 'rgba(239, 68, 68, 0.05)',
                    cubicInterpolationMode: 'monotone',
                    fill: true
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'top',
                    labels: { usePointStyle: true }
                },
                tooltip: {
                    mode: 'index',
                    intersect: false
                }
            },
            scales: {
                x: {
                    display: true,
                    title: { display: true, text: 'Date' },
                    ticks: { maxTicksLimit: 15 }
                },
                y: {
                    display: true,
                    title: { display: true, text: 'With an opinion' }, // <Jun Kai/>
                    ticks: { precision: 0 }, // <Jun Kai/>
                    beginAtZero: true
                }
            }
        }
    });
}

// Build timeline data from analyzed items if timeline is not provided (Done by Yu Kang)
// <Jun Kai/> from and to: the first and the last day of the chart (YYYY-MM-DD), else those of the items
function buildTimelineFromItems(items, from = '', to = todaySGT()) {
    const dateMap = {};

    items.forEach(item => {
        // Use item.date (from backend) or fallback to item.created_at
        const dateStr = item.date || item.created_at || '';
        if (!dateStr) return;

        // Extract date part (YYYY-MM-DD)
        const parsed = new Date(dateStr);
        const date = Number.isNaN(parsed.getTime())
            ? (dateStr.split('T')[0] || dateStr.split(' ')[0])
            : parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
        if (!date) return;

        if (!dateMap[date]) {
            dateMap[date] = { positive: 0, neutral: 0, negative: 0 };
        }

        const sentiment = (item.sentiment || '').toLowerCase();
        if (sentiment === 'positive') dateMap[date].positive += 1;
        else if (sentiment === 'neutral') dateMap[date].neutral += 1;
        else if (sentiment === 'negative') dateMap[date].negative += 1;
    });

    // <Jun Kai start> every day stands in the chart, one without feedback as 0: 2 and 30 November used to stand side by
    // side like two days in a row. It begins with the oldest text that was read, because older feedback is archived, not 0
    const days = Object.keys(dateMap).filter((date) => /^\d{4}-\d\d-\d\d$/.test(date)).sort();
    const timeline = [];
    if (days.length) for (let day = Date.parse(days[0] > from ? days[0] : from); day <= Date.parse(to); day += 86400000) {
        const date = new Date(day).toISOString().slice(0, 10);
        timeline.push({ date, ...(dateMap[date] || { positive: 0, neutral: 0, negative: 0 }) });
    }
    return timeline;
    // <Jun Kai end>
}

// <Jun Kai start> The first day of a range in Singapore, or undefined for all time. The chart shows it whole, from midnight on
function rangeStart(range) {
    if (range === 'weekly') return formatDateToSGTString(new Date(Date.now() + SGT_OFFSET_MS - 7 * 86400000));
    return ['monthly', 'yearly'].includes(range) ? formatDateToSGTString(monthsAgoSGT(range === 'monthly' ? 1 : 12)) : undefined;
}
// <Jun Kai end>

// Update line chart based on selected time range (Done by Yu Kang)
function updateLineChartForRange(range) {
    const items = window.latestFeedbackInsightItems || [];
    if (items.length === 0) {
        createSentimentLineChart([]);
        return;
    }

    createSentimentLineChart(buildTimelineFromItems(items, rangeStart(range))); // <Jun Kai/>

    // Update the heading to show the current range
    const heading = document.getElementById('feedbackDemographicsHeading');
    if (heading) {
        // <Jun Kai/> it names what is counted: "Text responses over time (weekly)", "(all time)"
        heading.textContent = `Text responses over time (${range === 'all' ? 'all time' : range})`;
    }
}


// Create sentiment analysis doughnut chart (added by Yu Kang)
function createSentimentChart(positive, neutral, negative) {
    const canvas = document.getElementById('sentimentChart');
    if (!canvas) {
        console.error('❌ Sentiment chart canvas not found');
        return;
    }

    if (typeof Chart === 'undefined') {
        uiGraphMissing(canvas, 'The same numbers are in the summary.'); // <Jun Kai/>
        return;
    }

    const ctx = canvas.getContext('2d');

    positive = Number(positive) || 0;
    neutral = Number(neutral) || 0;
    negative = Number(negative) || 0;

    console.log('📊 Creating chart:', {
        positive,
        neutral,
        negative
    });


    // Destroy existing chart if any
    if (window.sentimentChartInstance) {
        window.sentimentChartInstance.destroy();
    }

    window.sentimentChartInstance = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: ['Positive', 'Neutral', 'Negative'],
            datasets: [{
                data: [positive, neutral, negative],
                backgroundColor: [
                    'rgba(16, 185, 129, 0.8)',
                    'rgba(245, 158, 11, 0.8)',
                    'rgba(239, 68, 68, 0.8)'
                ],
                borderColor: [
                    'rgb(16, 185, 129)',
                    'rgb(245, 158, 11)',
                    'rgb(239, 68, 68)'
                ],
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    display: true,
                    position: 'bottom',
                    labels: {
                        usePointStyle: true,
                        padding: 15,
                        font: {
                            size: 12,
                            weight: '500'
                        }
                    }
                },
                tooltip: {
                    backgroundColor: 'rgba(0, 0, 0, 0.8)',
                    padding: 12,
                    titleColor: '#fff',
                    titleFont: {
                        size: 13,
                        weight: 'bold'
                    },
                    bodyColor: '#fff',
                    bodyFont: {
                        size: 12
                    },
                    borderColor: 'rgba(255, 255, 255, 0.1)',
                    borderWidth: 1,
                    callbacks: {
                        label: function(context) {
                            const total = context.dataset.data.reduce((a, b) => a + b, 0);
                            const value = context.parsed || 0;
                            const percentage = total > 0 ? ((value / total) * 100).toFixed(1) : 0;
                            return context.label + ': ' + value + ' (' + percentage + ')%';
                        }
                    }
                }
            }
        }
    });

    console.log('✅ Sentiment chart created successfully');
}


