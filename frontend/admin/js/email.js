// Owner: Role 3, Jun Kai. Previous team: none marked.
// Part 25/30 of the admin page: email settings and badge email templates (load order in admin.html).
// ==================== 28. EMAIL MANAGEMENT ====================
// Dynamic SMTP fields + load/save/test

// <Jun Kai start>
function setEmailStatus(type, message) {
  const el = document.getElementById('email-status');
  if (!el) return;
  const tone = type === 'success' ? 'ok' : type === 'error' ? 'down' : 'info';
  el.innerHTML = `<span class="ui-pill ui-pill-${tone}"><span class="ui-dot"></span>${escapeHtmlSafe(message)}</span>`;
}

const EMAIL_PROVIDERS = { gmail: 'Gmail', outlook: 'Outlook (Office 365)', custom: 'Custom SMTP' };
// the fields of each provider, and what staff read about them
const EMAIL_FIELDS = {
  gmail: { user: ['gmail-user', 'Gmail address'], pass: ['gmail-pass', 'Gmail app password'] },
  outlook: { user: ['outlook-user', 'Outlook address'], pass: ['outlook-pass', 'Outlook password'] },
  custom: { host: ['smtp-host', 'SMTP host'], port: ['smtp-port', 'SMTP port'], secure: ['smtp-secure', 'Connection'], user: ['smtp-user', 'SMTP username'], pass: ['smtp-pass', 'SMTP password'] }
};
let emailSeen = null; // the account as the server gave it to this page: { config, sign, by, problem }. null while it is read, and when it could not be read
let emailLoading = null; // the load that is on its way: Reset during it waits for the same answer, so none can come late
const EMAIL_ASK_MS = 60000; // the kiosk gives the mail server 15 seconds, so after a minute no answer comes any more
let emailTyped = new Map(); // what was typed for each account and is not saved, also for one that is not chosen now: { field id: value }

const emailProviderOf = (cfg) => String(cfg.provider || 'gmail').toLowerCase();
// without the blanks around it, as a save sends it: a file that was written by hand can hold some, and that is no change of this page
const emailSavedText = (cfg, provider, part) => { const text = String(cfg[provider]?.[part] ?? (part === 'secure' ? false : '')); return part === 'pass' ? text : text.trim(); };
const emailSavedSender = (cfg) => String(cfg.senderEmail ?? '').trim();
const emailFieldsOf = (provider) => Object.entries(EMAIL_FIELDS[provider]).map(([part, [id]]) => [part, document.getElementById(id)]);

// Notes what was typed into the fields on the form
function emailKeep(provider) {
  for (const [part, field] of emailFieldsOf(provider)) {
    const typed = part === 'pass' ? field.value : field.value.trim();
    if (typed === emailSavedText(emailSeen?.config || {}, provider, part)) emailTyped.delete(field.id); else emailTyped.set(field.id, field.value);
  }
}

// Fills the fields on the form with the saved account, which is no change, and then with what was typed there
function emailFill(provider) {
  for (const [part, field] of emailFieldsOf(provider)) {
    field.value = emailSavedText(emailSeen?.config || {}, provider, part);
    unsavedTake(field);
    if (emailTyped.has(field.id)) field.value = emailTyped.get(field.id);
  }
}

// The choice of another provider: the fields of the one before go away, and choosing it again brings back what was typed there
function renderEmailFields() {
  const before = Object.keys(EMAIL_FIELDS).find((provider) => emailFieldsOf(provider)[0][1]);
  if (before) {
    emailKeep(before);
    emailFieldsOf(before).forEach(([, field]) => unsavedTake(field)); // a field that is not on the form is no change of this page
  }
  const provider = document.getElementById('email-provider').value;
  emailDraw(provider);
  emailFill(provider);
}

// What was typed is given up, also for a provider that is not chosen now
function emailGiveUp() {
  const provider = document.getElementById('email-provider').value;
  emailTyped.clear();
  emailDraw(provider);
  emailFill(provider);
}

function emailDraw(provider) {
  const container = document.getElementById('email-fields');

  if (provider === 'gmail') {
    container.innerHTML = `
      <div class="ui-form-grid">
        <div class="ui-field">
          <label class="ui-label" for="gmail-user">Gmail address</label>
          <input class="ui-input" id="gmail-user" type="email" placeholder="yourname@gmail.com" autocomplete="off">
        </div>
        <div class="ui-field">
          <label class="ui-label" for="gmail-pass">Gmail App Password</label>
          <input class="ui-input" id="gmail-pass" type="password" placeholder="16 letters, no spaces" autocomplete="new-password">
          <span class="ui-help">Made under Google Account, Security, App passwords. Gmail refuses the normal account password.</span>
        </div>
      </div>`;
  } else if (provider === 'outlook') {
    container.innerHTML = `
      <div class="ui-form-grid">
        <div class="ui-field">
          <label class="ui-label" for="outlook-user">Outlook address</label>
          <input class="ui-input" id="outlook-user" type="email" placeholder="yourname@company.com" autocomplete="off">
        </div>
        <div class="ui-field">
          <label class="ui-label" for="outlook-pass">Outlook password</label>
          <input class="ui-input" id="outlook-pass" type="password" placeholder="Account password" autocomplete="new-password">
        </div>
      </div>`;
  } else {
    container.innerHTML = `
      <div class="ui-form-grid">
        <div class="ui-field">
          <label class="ui-label" for="smtp-host">SMTP host</label>
          <input class="ui-input" id="smtp-host" type="text" placeholder="smtp.yourdomain.com" autocomplete="off">
        </div>
        <div class="ui-field">
          <label class="ui-label" for="smtp-port">SMTP port</label>
          <input class="ui-input" id="smtp-port" type="number" placeholder="587" autocomplete="off">
        </div>
        <div class="ui-field">
          <label class="ui-label" for="smtp-secure">Connection</label>
          <select class="ui-select" id="smtp-secure">
            <option value="false">STARTTLS (usually port 587)</option>
            <option value="true">SSL (usually port 465)</option>
          </select>
        </div>
        <div class="ui-field">
          <label class="ui-label" for="smtp-user">SMTP username</label>
          <input class="ui-input" id="smtp-user" type="text" placeholder="Username" autocomplete="off">
        </div>
        <div class="ui-field">
          <label class="ui-label" for="smtp-pass">SMTP password</label>
          <input class="ui-input" id="smtp-pass" type="password" placeholder="Password" autocomplete="new-password">
        </div>
      </div>`;
  }
}
// <Jun Kai end>

// <Jun Kai start>
// What stands in the form now, as a save sends it
function emailForm() {
  const provider = document.getElementById('email-provider').value;
  const form = { provider, senderEmail: document.getElementById('sender-email').value.trim(), gmail: {}, outlook: {}, custom: {} };
  for (const [part, { value }] of emailFieldsOf(provider)) {
    form[provider][part] = part === 'pass' ? value : part === 'port' ? Number(value || 587) : part === 'secure' ? value === 'true' : value.trim();
  }
  return form;
}

// 'SMTP host: now ..., before ...' for each part that is another one now; form: what stands in the form now. unread: the page
// had no values before. A password is never told
function emailDifferences(was, now, form, unread) {
  const rows = [['Provider', (c) => c.provider, (value) => EMAIL_PROVIDERS[value] || 'none'], ['Sender address', (c) => c.senderEmail]];
  for (const [provider, parts] of Object.entries(EMAIL_FIELDS)) for (const [part, [, label]] of Object.entries(parts)) {
    rows.push([label, (c) => c[provider]?.[part], { pass: (value) => (value ? 'saved' : 'none'), secure: (value) => (value === 'true' ? 'SSL' : 'STARTTLS') }[part], part === 'pass', provider]);
  }
  const list = rows.flatMap(([label, get, say = (value) => value || 'empty', secret, provider = form.provider]) => {
    const [before, value, mine] = [was, now, form].map((c) => String(get(c) ?? '').trim()), own = provider === form.provider && mine !== value && !(secret && !mine); // an empty password field keeps the saved one
    // the page is not told whether a saved password is another one now
    if (value === before) return secret && own && value ? [`${label}: it may be another one now. Yours stays in the form.`] : [];
    return [`${label}: now ${say(value)}${unread ? '' : `, before ${say(before)}`}.${own ? ` Yours stays in the form${secret ? '' : `: ${say(mine)}`}.` : ''}`];
  });
  return list.length ? list.join('\n') : 'Every part that can be shown is the same. The password may be another one now.';
}

// The server did not take a save, because the account is another one than this page had read. newer: the account of now. The form takes
// its values and keeps what was typed, and only a second press of Save saves it
async function emailAccountOlder({ error, ...newer }) {
  const unread = emailSeen.problem, was = emailSeen.config, now = newer.config, form = emailForm(), own = form.provider;
  const select = document.getElementById('email-provider'), sender = document.getElementById('sender-email');
  emailKeep(own);
  // the own provider stays when it was chosen here, or when something is typed for it. A newer one shows nothing that was typed for it
  // and given up before
  const typed = own !== emailProviderOf(was) || emailFieldsOf(own).some(([, { id }]) => emailTyped.has(id)), chosen = typed ? own : emailProviderOf(now);
  emailSeen = newer;
  if (chosen !== own) {
    emailDraw(chosen);
    emailFieldsOf(chosen).forEach(([, { id }]) => emailTyped.delete(id));
  }
  for (const [field, value, mine] of [[select, emailProviderOf(now), chosen], [sender, emailSavedSender(now), form.senderEmail === emailSavedSender(was) ? emailSavedSender(now) : sender.value]]) {
    field.value = value;
    unsavedTake(field);
    field.value = mine;
  }
  emailFill(chosen);
  setEmailStatus('error', error);
  loadEmailHealth();
  loadEmailPreview();
  const when = newer.by && new Date(newer.by.at), today = when && when.toDateString() === new Date().toDateString();
  const who = unread ? 'The saved account could not be read when this page was opened. It can be read again now.' : when ? `${newer.by.who} saved the mail account last, ${today ? '' : `on ${when.toLocaleDateString('en-SG', { day: 'numeric', month: 'short' })} `}at ${when.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' })}, after this page had read it.` : 'The mail account was changed after this page had read it. Who changed it is not known.';
  const others = Object.keys(EMAIL_FIELDS).filter((one) => one !== chosen && Object.values(EMAIL_FIELDS[one]).some(([id]) => emailTyped.has(id))).map((one) => EMAIL_PROVIDERS[one]);
  const kept = others.length ? `\n\nWhat was typed for ${others.join(' and ')} is not saved either. It is there again when you choose it.` : '';
  await uiAlert({ title: unread ? 'Not saved: this page did not have the account' : 'Not saved: the mail account was changed', message: `${who}\n\n${emailDifferences(was, now, emailForm(), unread)}${kept}\n\nThe form has the newer values and keeps what you changed. Save again when it is right.` });
}

// The saved settings did not come: the fields hold nothing of them, so they cannot be saved, and the status and the preview
// say for themselves what they know
function emailConfigUnread(why) {
  emailSeen = null;
  setEmailStatus('error', `The saved settings could not be read: ${String(why).replace(/[.]$/, '')}. Press Reset to try again.`);
  document.getElementById('email-form').inert = false;
  document.getElementById('email-save').disabled = true;
  loadEmailHealth();
  loadEmailPreview();
}
// <Jun Kai end>

async function loadEmailConfig() {
  // <Jun Kai start>
  if (emailSaving) { // the save reads the account again when it ends, and its line stays until then
    emailAgain = true;
    return;
  }
  await (emailLoading ??= emailRead().finally(() => { emailLoading = null; }));
}

async function emailRead() {
  // nothing can be typed or saved until the account is there
  [emailTyped, emailSeen] = [new Map(), null];
  document.getElementById('email-form').inert = document.getElementById('email-save').disabled = true;
  // <Jun Kai end>
  try {
    setEmailStatus('info', 'Loading email settings...');

    const res = await fetch('/api/admin/email-config', {
        credentials: 'include',
        signal: AbortSignal.timeout(EMAIL_ASK_MS) // <Jun Kai/>
    });
    const data = await res.json();

    if (!res.ok || !data.success) {
      emailConfigUnread(data.error || 'no answer'); // <Jun Kai/>
      return;
    }

    const cfg = data.config || {};

    // <Jun Kai start>
    emailSeen = { config: cfg, sign: data.sign, by: data.by, problem: data.problem };
    document.getElementById('email-provider').value = emailProviderOf(cfg);
    document.getElementById('sender-email').value = emailSavedSender(cfg);
    emailDraw(emailProviderOf(cfg)); // unsaved.js puts back what was typed since the page asked
    for (const [part, field] of emailFieldsOf(emailProviderOf(cfg))) field.value = emailSavedText(cfg, emailProviderOf(cfg), part);
    // <Jun Kai end>

    setEmailStatus(data.problem ? 'error' : 'success', data.problem || 'Settings loaded'); // <Jun Kai/>
    document.getElementById('email-form').inert = document.getElementById('email-save').disabled = false; // <Jun Kai/>
    loadEmailHealth();
    loadEmailPreview();
  } catch (err) {
    console.error(err);
    emailConfigUnread('no answer from the server'); // <Jun Kai/>
  }
}

// The status line at the top (12 Nov 2026 design): can the kiosk send email, how many went out, the last test
function emailAgo(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' });
}

function setEmailHealth(tone, line, sub, counts, time) {
  const card = document.getElementById('email-health');
  if (!card) return;
  card.className = `ui-card health-status health-status-${tone}`;
  const mark = document.getElementById('email-health-mark');
  if (mark) mark.innerHTML = uiIcon({ ok: 'check', warn: 'alert', down: 'cross', muted: 'mail' }[tone] || 'mail', 22);
  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('email-health-line', line);
  set('email-health-sub', sub);
  set('email-health-time', time || '');
  const box = document.getElementById('email-health-counts');
  if (box) box.innerHTML = (counts || []).map(([n, word]) => `<span><b>${escapeHtmlSafe(String(n))}</b>${escapeHtmlSafe(word)}</span>`).join('');
}

// <Jun Kai start>
// The line about visitor emails that a limit held back (backend/features/email/heldBack.js), or '' when there were none
function emailHeldText(held) {
  if (!held) return '';
  if (!held.known) return 'Visitor emails held back in the last 24 hours: not known, because a log of the kiosk cannot be read.';
  const first = held.firstAt ? `the first line in the kiosk's log (${emailAgo(held.firstAt)})` : 'the kiosk\'s log was made';
  if (!held.n) return held.atLeast ? `No visitor email was held back since ${first}.` : '';
  const why = [];
  if (held.reasons.limit) why.push('The kiosk reached its limit of visitor emails for 24 hours.');
  if (held.reasons.share) why.push(`One device may use half of the visitor emails (${held.oneDevice} in 24 hours), and one reached that. A tablet of the centre with more sign offs needs a name under System Health, Tablets. Devices behind one router address count as one.`);
  const one = held.n === 1;
  return `${held.atLeast ? 'At least' : 'In the last 24 hours'} ${held.n} visitor ${one ? 'email was' : 'emails were'} not sent${held.atLeast ? ' in the last 24 hours' : ''}, the last one ${emailAgo(held.lastAt)}. ${why.join(' ')} The sign offs are saved.${held.firstAt ? ` Nothing is known from before ${first}.` : ''}`;
}

function setEmailHeld(held) {
  const el = document.getElementById('email-health-held');
  if (!el) return;
  el.textContent = emailHeldText(held);
  el.hidden = !el.textContent;
}
// <Jun Kai end>

async function loadEmailHealth(refresh) {
  const button = document.getElementById('email-health-check');
  if (button) button.disabled = true;
  if (refresh) setEmailHealth('muted', 'Checking the mail account', 'Logging in to the mail server, this can take a few seconds.');
  try {
    const res = await fetch(`/api/admin/email/status${refresh ? '?refresh=1' : ''}`, { credentials: 'include', cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Status failed');
    const s = data.status;
    setEmailHeld(s.heldBack);
    const counts = [];
    if (s.sent7d !== null && s.sent7d !== undefined) counts.push([s.sent7d, 'sent in 7 days']);
    if (s.lastSentAt) counts.push([emailAgo(s.lastSentAt), 'last sent']);
    const time = s.lastTest ? `Last test ${emailAgo(s.lastTest.at)}: ${s.lastTest.ok ? 'sent' : 'failed'}` : 'No test sent yet';
    // the server decides the state and its words, the same on every page (backend/features/email/state.js). Only what to do next is written here
    const checked = s.login.cached ? `Login checked ${emailAgo(s.state.at)}` : `Login checked just now (${Number(s.login.latencyMs || 0).toLocaleString('en-SG')} ms)`;
    const [headline, ...more] = s.state.words.split('. ');
    const next = {
      'not-set-up': 'Pick a provider, enter the account and save, then send yourself a test.',
      'not-checked': `${s.login.hint || 'Click Check again to log in to the mail server'}.`,
      ready: `Sending as ${s.sender} through ${s.providerName}. ${checked}.${s.login.hint ? ` ${s.login.hint}.` : ''}`,
      'not-sent': `Press Send test to see whether the mail server takes an email.${s.lastTest && !s.lastTest.ok ? ' The last test failed too.' : ''}`,
      gone: 'Enter the account again below and save.',
      unreadable: s.problem || 'Enter the account again below and save.',
      incomplete: 'A part of the login is missing. Enter the account again below and save.',
      refused: 'The kiosk cannot send email. Check the account below, save, then Check again.'
    }[s.state.code] || 'The kiosk cannot send email just now. The login itself may be fine, so leave it as it is. If this goes on, the Maintenance & Diagnostics page says what to do.';
    setEmailHealth({ ok: 'ok', warn: 'warn', down: 'down' }[s.state.status] || 'muted', headline, [...more, next + (refresh && s.state.nextAt && s.login.cached ? ` No new login was made, because many in a short time can lock the account. The next one is possible from ${new Date(Date.parse(s.state.nextAt) + 59999).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' })}. When the mail server works again, Send test shows it at once.` : '')].join('. '), counts, time);
  } catch (err) {
    console.error(err);
    setEmailHeld(null);
    setEmailHealth('down', 'Status not available', `Could not check the mail account: ${err.message}`);
  } finally {
    if (button) button.disabled = false;
  }
}

let emailPreviewAsked = 0; // only the newest preview is drawn, whichever answer comes last
async function loadEmailPreview() {
  const asked = ++emailPreviewAsked;
  const frame = document.getElementById('email-preview-frame');
  const empty = document.getElementById('email-preview-empty');
  const meta = document.getElementById('email-preview-meta');
  if (!frame) return;
  try {
    const res = await fetch('/api/admin/email/preview', { credentials: 'include', cache: 'no-store' });
    const data = await res.json();
    if (asked !== emailPreviewAsked) return;
    if (!res.ok || !data.success) throw new Error(data.error || 'Preview failed');
    const p = data.preview;
    if (meta) meta.innerHTML = [['From', p.from], ['To', p.to], ['Subject', p.subject]].map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtmlSafe(v || '')}</dd></div>`).join('');
    // a new frame each time: a second text in the same frame would be a step of its own for Back, and end Forward
    const fresh = frame.cloneNode();
    fresh.srcdoc = p.html || '';
    fresh.hidden = false;
    frame.replaceWith(fresh);
    if (empty) empty.hidden = true;
  } catch (err) {
    if (asked !== emailPreviewAsked) return;
    console.error(err);
    frame.hidden = true;
    if (empty) { empty.hidden = false; empty.textContent = `The preview could not be built: ${err.message}`; }
  }
}

// <Jun Kai start>
let emailSaving = false, emailAgain = false; // again: the page was loaded again while a save was on its way
// While the mail server is asked nobody can type into the form: what stands there is what is saved
async function saveEmailConfig() {
  if (emailSaving || !emailSeen) return;
  const saved = unsavedSent(), form = emailForm(), box = document.getElementById('email-form');
  [emailSaving, emailAgain, box.inert] = [true, false, true];
  setEmailStatus('info', 'Checking the login with the mail server, this can take 15 seconds...');
  let data;
  try {
    const res = await fetch('/api/admin/email-config', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, seen: { config: emailSeen.config, sign: emailSeen.sign } }),
      signal: AbortSignal.timeout(EMAIL_ASK_MS)
    });
    data = await res.json();
  } catch (err) {
    console.error(err);
    data = { error: 'No answer came, so it is not known whether this was saved. Press Reset to see the saved account.' };
  }
  [emailSaving, box.inert] = [false, false];
  const left = unsavedOpen !== 'email-management', again = emailAgain; // then the form is another one
  if (!data.success) {
    const error = data.error || 'Save failed.';
    if (left || again) showNotification(error, 'error');
    else if (data.changed) return emailAccountOlder({ error, config: data.config, sign: data.sign, by: data.by });
    else setEmailStatus('error', error);
    if (again && !left) await loadEmailConfig();
    return;
  }
  if (left) return;
  if (again) {
    await loadEmailConfig();
    if (!emailSeen || emailSeen.problem) return; // the page says that the account could not be read
  } else {
    saved();
    emailSeen = { config: data.config, sign: data.sign, by: data.by };
    // the password that was just saved is no new one for the next save, which could put it back over the one of somebody else
    const pass = document.getElementById(EMAIL_FIELDS[form.provider].pass[0]);
    pass.value = emailSavedText(data.config, form.provider, 'pass');
    unsavedTake(pass);
  }
  setEmailStatus('success', data.message || 'Saved successfully.');
  loadEmailHealth(true);
  loadEmailPreview();
}
// <Jun Kai end>

async function sendTestEmail() {
  try {
    const to = document.getElementById('email-test-to')?.value.trim();
    if (!to) {
      setEmailStatus('error', 'Please enter a test email address.');
      return;
    }

    setEmailStatus('info', 'Sending test email...');

    const res = await fetch('/api/admin/email-config/test', {
      method: 'POST',
      credentials: 'include', 
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, seen: emailSeen ? { config: emailSeen.config, sign: emailSeen.sign } : undefined }) // <Jun Kai/> seen
    });

    const data = await res.json();
    const other = data.from === undefined ? '' : ` It used the account that is saved now${data.from && ` (${data.from})`}, which was changed after this page had read it. Press Reset to see it.`; // <Jun Kai/>
    if (!res.ok || !data.success) {
      setEmailStatus('error', (data.error || 'Test email failed.').replace(/[^.!?]$/, other ? '$&.' : '$&') + other); // <Jun Kai/> other
      loadEmailHealth();
      return;
    }

    setEmailStatus('success', 'Test email sent successfully.' + other); // <Jun Kai/> other
    loadEmailHealth();
  } catch (err) {
    console.error(err);
    setEmailStatus('error', 'Test email failed.');
    loadEmailHealth();
  }
}

// ==================== BADGE EMAIL TEMPLATE MANAGEMENT ====================

let badgeTemplateState = {
    badges: [],
    templates: {},
    selectedKey: ''
};

const DEFAULT_BADGE_EMAIL_BADGES = [
    { key: 'feedback-completer', name: 'Feedback Contributor', description: 'For completing the feedback form', color: '#10b981' },
    { key: 'climate-champion', name: 'Climate Champion', description: 'For pledges focused on climate action and lowering emissions', color: '#0ea5e9' },
    { key: 'renewable-innovator', name: 'Renewable Innovator', description: 'For clean energy and renewable pledges', color: '#f59e0b' },
    { key: 'sustainable-living-advocate', name: 'Sustainable Living Advocate', description: 'For sustainable lifestyle pledges', color: '#16a34a' },
    { key: 'ocean-guardian', name: 'Ocean Guardian', description: 'For ocean conservation pledges', color: '#0284c7' },
    { key: 'social-champion', name: 'Social Champion', description: 'For community and social impact pledges', color: '#ec4899' },
    { key: 'governance-guardian', name: 'Governance Guardian', description: 'For ethics and governance pledges', color: '#6366f1' }
];

const DEFAULT_BADGE_LEAF_COLORS = {
    'feedback-completer': '#4a7c59',
    'climate-champion': '#0f766e',
    'renewable-innovator': '#f59e0b',
    'sustainable-living-advocate': '#16a34a',
    'ocean-guardian': '#0284c7',
    'governance-guardian': '#7c3aed',
    'social-champion': '#d97706',
    'multi-pledge': '#8b5a2b' // a leaf colour only (no badge email): several pledge topics chosen
};

function escapeBadgeTemplateHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// <Jun Kai start> Badge Emails A: the status is a pill like on the other new pages, and a quiet "loaded" is not shown
function setBadgeTemplateStatus(type, message) {
    const el = document.getElementById('badge-template-status');
    if (!el) return;
    if (type === 'info' || (type === 'success' && /loaded/i.test(message))) { el.innerHTML = ''; return; }
    const tone = type === 'success' ? 'ok' : type === 'error' ? 'down' : 'info';
    el.innerHTML = `<span class="ui-pill ui-pill-${tone}"><span class="ui-dot"></span>${escapeBadgeTemplateHtml(message)}</span>`;
}

// the live email preview on the right, from what is in the fields now
function renderBadgeEmailPreview() {
    const subject = document.getElementById('badge-template-subject');
    if (!subject || !document.getElementById('be-preview')) return;
    const message = document.getElementById('badge-template-message').value.trim();
    const highlights = document.getElementById('badge-template-highlights').value.split('\n').map(line => line.trim()).filter(Boolean);
    document.getElementById('be-preview-subject').textContent = subject.value.trim() || 'No subject yet';
    document.getElementById('be-preview-message').textContent = message || 'No message yet.';
    document.getElementById('be-preview-highlights').innerHTML = highlights.map(line => `<li>${escapeBadgeTemplateHtml(line)}</li>`).join('');
    document.getElementById('be-preview-takeaways').hidden = highlights.length === 0;
}

let badgeEmailPageReady = false;
function prepareBadgeEmailPage() {
    if (badgeEmailPageReady) return;
    badgeEmailPageReady = true;
    ['badge-template-subject', 'badge-template-message', 'badge-template-highlights'].forEach((id) => {
        const field = document.getElementById(id);
        if (field) field.addEventListener('input', renderBadgeEmailPreview);
    });
    const list = document.getElementById('badge-template-badge-list');
    if (list) list.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-badge-key]');
        if (button) chooseBadgeEmailTemplate(button.dataset.badgeKey);
    });
}

// The texts of every badge stand behind one form. A part of one is changed when it differs from what this page got last
const badgeTemplateText = (template, part) => [template?.[part] || []].flat().map(line => line.replace(/\r\n/g, '\n').trim()).filter(Boolean).join('\n');
const badgeTemplateChanged = (mine, was) => ['subject', 'message', 'highlights'].filter(part => badgeTemplateText(mine, part) !== badgeTemplateText(was, part));
function badgeTemplatesChanged() {
    readCurrentBadgeTemplateForm();
    return badgeTemplateState.badges.filter(({ key }) => badgeTemplateChanged(badgeTemplateState.templates[key], badgeTemplateState.loaded?.[key]).length).map(({ name }) => name);
}
// The texts the server has now. What was typed since `before` stays, also in a badge that is not open
function takeBadgeTemplates(now, before) {
    readCurrentBadgeTemplateForm();
    const typed = badgeTemplateState.templates;
    Object.assign(badgeTemplateState, { loaded: { ...now }, templates: { ...now } });
    for (const key in typed) for (const part of badgeTemplateChanged(typed[key], before?.[key])) badgeTemplateState.templates[key] = { ...badgeTemplateState.templates[key], [part]: typed[key][part] };
}
// <Jun Kai end>

function readCurrentBadgeTemplateForm() {
    const key = badgeTemplateState.selectedKey;
    if (!key) return;

    badgeTemplateState.templates[key] = {
        subject: document.getElementById('badge-template-subject')?.value.trim() || '',
        message: document.getElementById('badge-template-message')?.value.trim() || '',
        highlights: (document.getElementById('badge-template-highlights')?.value || '')
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean)
    };
}

function renderBadgeTemplateForm(key) {
    const template = badgeTemplateState.templates[key] || {};
    // <Jun Kai/> only another text is written, so somebody who types in it goes on where they are
    for (const part of ['subject', 'message', 'highlights']) { const field = document.getElementById(`badge-template-${part}`), text = badgeTemplateText(template, part); if (field.value.trim() !== text) field.value = text; }
    renderBadgeTemplateBadgeList();
    // <Jun Kai start> the editor names the chosen badge, and the preview follows
    const badge = badgeTemplateState.badges.find(item => item.key === key) || {};
    const title = document.getElementById('be-editor-title');
    if (title) title.textContent = badge.name || 'Badge';
    const desc = document.getElementById('be-editor-desc');
    if (desc) desc.textContent = badge.description || '';
    renderBadgeEmailPreview();
    // <Jun Kai end>
}

function selectBadgeEmailTemplate() {
    readCurrentBadgeTemplateForm();
    const select = document.getElementById('badge-template-select');
    badgeTemplateState.selectedKey = select?.value || '';
    if (badgeTemplateState.selectedKey) {
        renderBadgeTemplateForm(badgeTemplateState.selectedKey);
    }
}

function renderBadgeTemplateBadgeList() {
    const list = document.getElementById('badge-template-badge-list');
    if (!list) return;

    // <Jun Kai start> one row per badge (colour dot, name, what it is for); the click is handled once in prepareBadgeEmailPage
    list.innerHTML = badgeTemplateState.badges.map(badge => {
        const isActive = badge.key === badgeTemplateState.selectedKey;
        return `
            <button type="button" role="listitem" class="be-badge${isActive ? ' is-active' : ''}" data-badge-key="${escapeBadgeTemplateHtml(badge.key)}"
                aria-current="${isActive ? 'true' : 'false'}" style="--badge-color:${escapeBadgeTemplateHtml(badge.color || '#10b981')}">
                <span class="be-badge-dot"></span>
                <span class="be-badge-text"><strong>${escapeBadgeTemplateHtml(badge.name)}</strong><small>${escapeBadgeTemplateHtml(badge.description || 'Badge reward')}</small></span>
            </button>
        `;
    }).join('');
    // <Jun Kai end>
}

function chooseBadgeEmailTemplate(key) {
    readCurrentBadgeTemplateForm();
    badgeTemplateState.selectedKey = key;
    const select = document.getElementById('badge-template-select');
    if (select) select.value = key;
    renderBadgeTemplateForm(key);
}

function populateBadgeTemplatePicker() {
    if (!badgeTemplateState.badges.length) {
        badgeTemplateState.badges = DEFAULT_BADGE_EMAIL_BADGES;
    }

    badgeTemplateState.selectedKey = badgeTemplateState.badges.some(badge => badge.key === badgeTemplateState.selectedKey)
        ? badgeTemplateState.selectedKey
        : badgeTemplateState.badges[0]?.key || '';

    const select = document.getElementById('badge-template-select');
    if (select) {
        select.innerHTML = badgeTemplateState.badges.map(badge => (
            `<option value="${escapeBadgeTemplateHtml(badge.key)}">${escapeBadgeTemplateHtml(badge.name)}</option>`
        )).join('');
        select.value = badgeTemplateState.selectedKey;
    }

    renderBadgeTemplateBadgeList();
}

async function loadBadgeEmailTemplates() {
    prepareBadgeEmailPage(); // <Jun Kai/>
    if (!badgeTemplateState.selectedKey) populateBadgeTemplatePicker(); // <Jun Kai/> what is typed before the answer belongs to a badge
    try {
        setBadgeTemplateStatus('info', 'Loading badge email templates...');
        const res = await fetch('/api/admin/badge-email-templates', { credentials: 'include' });
        const data = await res.json();

        if (!res.ok || !data.success) {
            badgeTemplateState.badges = DEFAULT_BADGE_EMAIL_BADGES;
            populateBadgeTemplatePicker();
            setBadgeTemplateStatus('error', data.error || 'Failed to load badge email templates.');
            return;
        }

        badgeTemplateState.badges = (data.badges && data.badges.length) ? data.badges : DEFAULT_BADGE_EMAIL_BADGES;
        takeBadgeTemplates(data.templates || {}, badgeTemplateState.loaded); // <Jun Kai/>
        uiFileProblem('be-problem', data.problem); // <Jun Kai/>
        populateBadgeTemplatePicker();

        if (badgeTemplateState.selectedKey) {
            renderBadgeTemplateForm(badgeTemplateState.selectedKey);
        }

        setBadgeTemplateStatus('success', 'Badge email templates loaded.');
    } catch (err) {
        console.error(err);
        badgeTemplateState.badges = DEFAULT_BADGE_EMAIL_BADGES;
        populateBadgeTemplatePicker();
        setBadgeTemplateStatus('error', 'Failed to load badge email templates.');
    }
}

async function saveBadgeEmailTemplates() {
    try {
        readCurrentBadgeTemplateForm();
        setBadgeTemplateStatus('info', 'Saving badge email templates...');
        // <Jun Kai start>
        const back = await uiFileIsBack('be-problem', '/api/admin/badge-email-templates', loadBadgeEmailTemplates);
        if (back) return setBadgeTemplateStatus('error', back);
        // <Jun Kai end>

        const sent = { ...badgeTemplateState.templates }, visit = unsavedSeen; // <Jun Kai/>
        const res = await fetch('/api/admin/badge-email-templates', {
            method: 'PUT',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ templates: { ...badgeTemplateState.templates, seen: badgeTemplateState.loaded || {} } }) // <Jun Kai/> seen
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
            setBadgeTemplateStatus('error', data.error || 'Failed to save badge email templates.');
            return;
        }

        takeBadgeTemplates(data.templates || sent, visit === unsavedSeen ? sent : badgeTemplateState.loaded); // <Jun Kai/> what was typed since the click stays, or since the page was opened again
        renderBadgeTemplateForm(badgeTemplateState.selectedKey); // <Jun Kai/> the server cuts a text that is too long
        uiFileProblem('be-problem', null); // <Jun Kai/>
        setBadgeTemplateStatus('success', data.message || 'Badge email templates saved.');
    } catch (err) {
        console.error(err);
        setBadgeTemplateStatus('error', 'Failed to save badge email templates.');
    }
}


