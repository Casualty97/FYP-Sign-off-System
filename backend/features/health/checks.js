// Owner: Role 3, Jun Kai.
// Health checks behind the admin System Health page. Every check answers
// { key, label, status: ok | warn | down | unknown | off, summary, detail, latencyMs } and never throws. off: switched
// off on purpose (Ollama while the Local AI models switch is off), never a problem.
const os = require('os');
const fs = require('fs');
const http = require('http');
const https = require('https');
const db = require('../../core/db');
const paths = require('../../core/paths');
const serverControl = require('../serverControl/control');
const scheduler = require('../serverControl/scheduler');
const emailService = require('../email/service');
const { FAULTS } = require('../email/mailFault'); // <Jun Kai/>
const { emailConfigMark } = require('../email/configStore'); // <Jun Kai/>
const mailAccount = require('../email/state'); // <Jun Kai/>
// <Jun Kai start>
const tabletNames = require('./tabletNames');
const keyCheck = require('../../core/keyCheck');
// the alert lines of each part (Hardware page, Alert lines) and when a tablet counts as offline (Tablets, Offline after)
const hardwareSettings = require('../hardware/settings');
const aiopsSettings = require('../aiops/settings');
const healthSettings = require('./settings');
const tabletWindowSeconds = () => healthSettings.read().tabletOfflineMinutes * 60;
// <Jun Kai end>

const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const EMAIL_CACHE_MS = 5 * 60 * 1000; // an SMTP verify talks to Gmail, so keep the result for a while

const query = (fn, sql, params) => new Promise((resolve, reject) => db[fn](sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
const withTimeout = (promise, ms, label) => Promise.race([
    promise,
    // timedOut marks the limit of this file itself, so a caller can tell it from an error of the database // <Jun Kai/>
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error(`${label} timed out after ${ms} ms`), { timedOut: true })), ms)) // <Jun Kai/>
]);
async function timed(fn) {
    const started = process.hrtime.bigint();
    const value = await fn();
    return { value, ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6) };
}

function getJson(url, ms) {
    return new Promise((resolve, reject) => {
        const lib = url.startsWith('https') ? https : http;
        const req = lib.get(url, { timeout: ms }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => {
                try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
                catch { resolve({ status: res.statusCode, body: null }); }
            });
        });
        req.on('timeout', () => req.destroy(new Error(`timed out after ${ms} ms`)));
        req.on('error', reject);
    });
}

function formatUptime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    return h ? `${h}h ${m}m` : `${m}m`;
}

// ---------------------------------------------------------------- the checks
// <Jun Kai start>
// keySample false: the line about the email key is left out, with the sample of stored emails that it can take. That
// sample can need 5 s more, and a caller that only reads the status and the time has no use for it (maintenance/guide.js)
async function checkDatabase({ keySample = true } = {}) {
    // <Jun Kai end>
    const base = { key: 'database', label: 'MySQL database' };
    try {
        const { value, ms } = await timed(() => withTimeout(query('get', 'SELECT VERSION() AS version, DATABASE() AS name', []), 5000, 'MySQL'));
        // <Jun Kai start>
        // the database answers now, so the service on its port can be proven, when it still answers after the lookup
        const mysql = require('./mysqlService');
        mysql.refresh(() => withTimeout(query('get', 'SELECT 1 AS ok', []), 5000, 'MySQL'));
        // a missing or broken email key, a key rotation that stopped half way, and stored emails the key cannot open are
        // shown as warnings on this card; the status stays the database's own, because the incident engine and the
        // reliability numbers read it as "the database answers"
        const warnings = keySample ? await keyCheck.cardLines().catch(() => []) : [];
        return { ...base, status: ms > 1000 ? 'warn' : 'ok', summary: `MySQL ${value.version} answered in ${ms} ms`, detail: { database: value.name, host: process.env.DB_HOST || 'localhost', ...(warnings.length ? { warnings } : {}) }, latencyMs: ms };
        // <Jun Kai end>
    } catch (error) {
        // <Jun Kai start> the hint uses the last lookup; no new one starts now, but the next good check looks at once
        const mysql = require('./mysqlService');
        mysql.refresh();
        // The statement of this check waited: its 5 seconds ran out, or the read guard did not send it after another
        // one that waits (core/readGuard.js, the reason held). The guard then asks a question on a connection of its
        // own. An answer means the database runs, and only the connections of the app are busy or wait for a lock:
        // that is a warning, and the incident engine does not read it as a failed check.
        const waited = error.timedOut === true || error.held === true;
        if (waited && typeof db.answers === 'function' && await db.answers().catch(() => false)) {
            return { ...base, status: 'warn', summary: 'Answers, but the connections of the app are busy or wait for a lock', detail: { error: error.message, held: true }, latencyMs: null };
        }
        // The summary says what was measured. The 5 seconds of this check ran out, or the read guard had already found
        // that the database does not answer: both are no answer in time, and the database may still be running. Only
        // a connection that failed is "not reachable".
        const noAnswer = waited || error.code === 'ETIMEDOUT';
        const summary = error.timedOut === true ? 'No answer within 5 seconds' : noAnswer ? 'No answer' : 'Not reachable';
        return { ...base, status: 'down', summary, detail: { error: error.message, hint: mysql.hint(), ...(noAnswer ? { noAnswer: true } : {}) }, latencyMs: null };
        // <Jun Kai end>
    }
}

async function checkOllama() {
    const base = { key: 'ollama', label: 'Local AI (Ollama)' };
    // <Jun Kai start> nothing in the app uses Ollama (AI Settings page: the advisor and the Feedback Reports modes are off), so it is not even asked
    if (!aiopsSettings.localAiOn()) {
        return { ...base, status: 'off', summary: 'Switched off on the AI Settings page', detail: { url: OLLAMA_URL, hint: 'The incident advisor and the Feedback Reports AI modes are switched off on the AI Settings page.' }, latencyMs: null };
    }
    // <Jun Kai end>
    try {
        const { value, ms } = await timed(() => withTimeout(getJson(`${OLLAMA_URL}/api/tags`, 4000), 4000, 'Ollama'));
        const models = Array.isArray(value.body && value.body.models) ? value.body.models.map((m) => m.name) : [];
        if (value.status !== 200) return { ...base, status: 'down', summary: `Answered HTTP ${value.status}`, detail: { url: OLLAMA_URL }, latencyMs: ms };
        return {
            ...base,
            status: models.length ? 'ok' : 'warn',
            summary: models.length ? `${models.length} model${models.length === 1 ? '' : 's'} ready, ${ms} ms` : 'Running but no model is pulled',
            detail: { url: OLLAMA_URL, models, hint: models.length ? null : 'Run "ollama pull qwen2.5:3b" (or the model chosen in Feedback Reports)' },
            latencyMs: ms
        };
    } catch (error) {
        return { ...base, status: 'down', summary: 'Not running', detail: { url: OLLAMA_URL, error: error.message, hint: 'Start Ollama; the qwen, gemma and localgpt analysis modes need it' }, latencyMs: null };
    }
}

async function checkDisk() {
    const base = { key: 'disk', label: 'Disk space' };
    try {
        const stats = await fs.promises.statfs(paths.ROOT);
        const total = stats.blocks * stats.bsize;
        const free = stats.bavail * stats.bsize;
        const usedPercent = total ? Math.round((1 - free / total) * 100) : 0;
        const gb = (n) => (n / 1024 ** 3).toFixed(1);
        return {
            ...base,
            // <Jun Kai start> the Disk alert line of the Hardware page (85 / 95 unless changed there)
            status: hardwareSettings.alertTone(usedPercent, hardwareSettings.readAlerts().disk),
            // <Jun Kai end>
            summary: `${gb(free)} GB free of ${gb(total)} GB (${usedPercent}% used)`,
            detail: { path: paths.ROOT, freeBytes: free, totalBytes: total, usedPercent },
            latencyMs: null
        };
    } catch (error) {
        return { ...base, status: 'unknown', summary: 'Could not read the disk', detail: { error: error.message }, latencyMs: null };
    }
}

function checkKiosk() {
    const base = { key: 'kiosk', label: 'Kiosk server (:3003)' };
    return new Promise((resolve) => {
        const started = Date.now();
        serverControl.resolveKioskStatus((result) => {
            const ms = Date.now() - started;
            resolve(result.running
                ? { ...base, status: 'ok', summary: `Reachable, ${ms} ms`, detail: { status: result.status, source: result.source }, latencyMs: ms }
                : { ...base, status: 'down', summary: 'Not reachable', detail: { status: result.status, source: result.source, hint: 'Start it from Operating Hours or check logs/' }, latencyMs: ms });
        });
    });
}

// <Jun Kai start>
// A server that starts without the mail account file gets a new one with nothing in it (core/paths.js), so only the database
// can tell a lost account from one that was never entered: an email went out in the last 30 days, or a login worked. An
// archive deletes sign offs, so the first question alone is not enough
// MySQL ends a question after 2 seconds itself: while a table is locked they would pile up and take every connection
const HAD_ACCOUNT = ['SELECT /*+ MAX_EXECUTION_TIME(2000) */ 1 AS found FROM feedback WHERE email_sent_at >= NOW() - INTERVAL 30 DAY LIMIT 1',
    "SELECT /*+ MAX_EXECUTION_TIME(2000) */ 1 AS found FROM health_check_results WHERE check_key = 'email' AND status = 'ok' AND checked_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY LIMIT 1"];
const { WORDS } = mailAccount;
const notChecked = (hint, error) => ({ status: 'unknown', summary: WORDS['not-checked'], detail: { code: 'not-checked', hint, ...(error ? { error } : {}) } });
const ENTER = 'A System Admin has to enter the account again on the Mail Account page';
async function neverOrLost() {
    const answers = await Promise.all(HAD_ACCOUNT.map((sql) => withTimeout(query('all', sql, []), 2000, 'MySQL').then((rows) => rows.length > 0, (error) => error.message)));
    if (answers.includes(true)) return { status: 'down', summary: WORDS.gone, detail: { code: 'gone', hint: ENTER } };
    const error = answers.find((answer) => answer !== false);
    return error === undefined ? { status: 'off', summary: WORDS['not-set-up'], detail: { code: 'not-set-up' } } : notChecked('The database did not say whether a mail account got lost', error);
}

// file: what ofFile() says. A server may still hold the login it read before the file broke, and then nothing fails here yet
async function tryLogin(file) {
    const { value, ms } = await timed(() => withTimeout(emailService.checkEmailService(), 15000, 'SMTP check'))
        .catch((error) => ({ value: { fault: 'unreachable', sender: 'the saved account', error: error.message }, ms: null })); // no answer in 15 s
    const works = value.available && value.verified, broken = file === 'set' ? null : file, { sender, service: provider } = value;
    if (works && broken) return { status: 'warn', summary: `${WORDS[broken]}. The admin server can still send for now`, detail: { code: broken, provider, sender, hint: ENTER }, latencyMs: ms };
    if (works) return { status: 'ok', summary: `${WORDS.ready}: ${provider || 'SMTP'} login works, ${ms} ms`, detail: { code: 'ready', provider, sender }, latencyMs: ms };
    const code = broken || (Object.hasOwn(FAULTS, value.fault) ? value.fault : 'other');
    return { status: 'down', summary: WORDS[code], detail: { code, sender, error: value.error || 'verification failed', hint: /Mail Account page/.test(value.error) ? null : broken ? ENTER : 'Check the Mail Account page' }, latencyMs: ms };
}

// A login that works does not prove that emails go out. Only one that went out does, to a visitor or as the last test
const NEWEST_EMAILS = `SELECT /*+ MAX_EXECUTION_TIME(2000) */ t.email_state = 'failed' AND f.email_sent_at IS NULL AS lost, COALESCE(t.committed_at, t.received_at) + INTERVAL t.email_ms * 1000 MICROSECOND AS ended FROM submission_traces t
    LEFT JOIN feedback f ON f.id = t.feedback_id WHERE t.email_state IN ('sent', 'failed') AND t.email_ms > 0 AND t.received_at BETWEEN ? AND ? ORDER BY t.received_at DESC, t.id DESC LIMIT 3`; // 0 ms: the kiosk held it back itself
const wentSince = (from, now = Date.now()) => withTimeout(query('all', 'SELECT /*+ MAX_EXECUTION_TIME(2000) */ EXISTS (SELECT 1 FROM feedback WHERE email_sent_at > ? AND email_sent_at <= ?) AS went', [new Date(from), new Date(now)]), 2000, 'MySQL').then((rows) => Boolean(rows[0]?.went), () => null); // null: the database did not say. Staff can send an older email again: any that went out after a failed one shows that the mail server takes them
async function sendsToo(answer, before) {
    const now = Date.now(), test = require('../email/adminRoutes').lastTest(), went = Date.parse(test?.ok ? test.at : test?.sentAt), tested = went <= now ? went : 0;
    const rows = await withTimeout(query('all', NEWEST_EMAILS, [new Date(Math.max(tested, now - 30 * 24 * 60 * 60 * 1000)), new Date(now)]), 2000, 'MySQL').catch(() => null);
    const failed = rows?.length === 3 && rows.every((row) => row.lost), since = failed && await wentSince(Math.max(...rows.map((row) => new Date(row.ended).getTime())), now);
    const lost = failed ? !since : !rows && before?.code === 'not-sent'; answer = { ...answer, seen: Boolean(rows && since !== null) }; // seen: the database said all of it
    if (lost) return { ...answer, status: 'warn', summary: WORDS['not-sent'], detail: { ...answer.detail, code: 'not-sent', hint: 'A System Admin can press "Send test" on the Mail Account page to see whether the mail server takes an email' } };
    const hint = !rows ? 'Whether the newest visitor emails went out could not be read' : rows[0]?.lost ? 'The newest visitor email was not sent' : null;
    return hint ? { ...answer, detail: { ...answer.detail, hint } } : answer;
}

// What is kept of an answer. The emails end "not sent", or begin it, without a login: lookAgain asks the database alone, for every page that gets a kept answer and for the visitor path check
const keptOf = ({ seen, ...answer }, at) => ({ code: answer.detail.code, status: answer.status, words: answer.status === 'ok' ? WORDS.ready : answer.summary, check: { key: 'email', label: 'Email (SMTP)', latencyMs: null, ...answer }, ...(seen && { seenAt: at }) });
async function lookAgain(kept = mailAccount.newestCheck(), at = Date.now()) { if (kept?.login) return Object.assign(kept, keptOf(await sendsToo(kept.login, kept), at));
    // After a login that failed an email of a visitor can go out all the same: then the mail server may work again, and a new login tells it at once. It ends a pause only once (early in email/state.js), because the other server can still send all the time while this login keeps failing
    const pause = mailAccount.nextLogin(kept), went = kept && Object.hasOwn(FAULTS, kept.code) && !(pause && kept.early) && await wentSince(kept.at);
    if (went && mailAccount.newestCheck() === kept) await loginNow(kept, false, Boolean(pause)); return went ? mailAccount.newestCheck() || kept : kept; } let running = null; // running: a login that has not ended yet

let started = 0;
async function checkEmail(force = false, background = false, lost = 0) {
    const kept = mailAccount.newestCheck();
    // nextAt: while it waits (nextLogin in email/state.js, there also lost) also a forced call gets the last answer
    const nextAt = mailAccount.nextLogin(kept, Date.now(), lost); if (nextAt || (!force && kept && Math.abs(Date.now() - kept.at) < EMAIL_CACHE_MS)) { const seen = await lookAgain(kept); return seen === kept ? { ...seen.check, cached: true, nextAt } : seen.check; }
    return loginNow(kept, background, false, Boolean(mailAccount.nextLogin(kept)));
}
// Calls at the same moment share one login. An account that changed, or a test email that went out, asks for a new one
async function loginNow(kept, background, early = false, lost = false) {
    const test = require('../email/adminRoutes').lastTest(), about = [emailConfigMark(), test?.ok ? test.at : test?.sentAt].join(' ');
    if (running?.about === about && running.kept === kept) return running.answer;
    const own = running = { about, kept, answer: newCheck(kept, background, early, lost) }; return own.answer.finally(() => { if (running === own) running = null; });
}
async function newCheck(kept, background, early, lost) {
    const mark = emailConfigMark(), file = mailAccount.ofFile(), at = Date.now(), nr = ++started;
    let answer = file === 'not-set-up' ? await neverOrLost() : await tryLogin(file);
    const login = answer.status === 'ok' ? answer : null; if (login) answer = await sendsToo(login, kept);
    if (emailConfigMark() !== mark) answer = notChecked('The mail account was changed during this check, so press the button again');
    const own = keptOf(answer, at), { code, check } = own;
    // "not checked" is no answer: the next one who asks gets a new check
    if (code !== 'not-checked') mailAccount.keep({ mark, file, nr, at, login, background, early, lost, ...own });
    const newer = mailAccount.newestCheck(); // a check that began after this one has ended first
    return newer && newer.nr > nr ? { ...newer.check, cached: true } : check;
}
// <Jun Kai end>

function cpuTimes() {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
        for (const value of Object.values(cpu.times)) total += value;
        idle += cpu.times.idle;
    }
    return { idle, total };
}

async function checkServer() {
    const before = cpuTimes();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const after = cpuTimes();
    const busy = after.total - before.total;
    const cpuPercent = busy ? Math.round((1 - (after.idle - before.idle) / busy) * 100) : 0;
    const totalMem = os.totalmem();
    const memoryPercent = Math.round((1 - os.freemem() / totalMem) * 100);
    const rss = process.memoryUsage().rss;
    const alerts = hardwareSettings.readAlerts(); // <Jun Kai/>
    return {
        key: 'server',
        label: 'Server PC',
        // <Jun Kai start>
        // the CPU and Memory alert lines of the Hardware page (85 / 95 unless changed there); the worse of the two
        status: hardwareSettings.worstTone(hardwareSettings.alertTone(cpuPercent, alerts.cpu), hardwareSettings.alertTone(memoryPercent, alerts.memory)),
        summary: `CPU ${cpuPercent}%, memory ${memoryPercent}%`,
        // <Jun Kai end>
        detail: {
            // <Jun Kai start>
            uptime: formatUptime(os.uptime()),
            // <Jun Kai end>
            hostname: os.hostname(),
            platform: `${os.type()} ${os.release()}`,
            node: process.version,
            cpuPercent,
            cpuCount: os.cpus().length,
            memoryPercent,
            memoryTotalGb: (totalMem / 1024 ** 3).toFixed(1),
            processMemoryMb: Math.round(rss / 1024 ** 2),
            processUptime: formatUptime(process.uptime()),
            localTime: new Date().toLocaleString('en-SG', { hour12: false }),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
        },
        latencyMs: null
    };
}

// <Jun Kai start>
const { MAX_DEVICES } = require('./heartbeatLimit');
const SHOWN_DEVICES = 50;
let heartbeatTableWarned = false;
async function checkTablets() {
    const base = { key: 'tablets', label: 'Tablets' };
    try {
        const rows = await query('all', `
            SELECT device_id, label, page, user_agent, ip, first_seen, last_seen, battery_level, charging,
                   TIMESTAMPDIFF(SECOND, last_seen, NOW()) AS seconds_ago
            FROM device_heartbeats
            ORDER BY last_seen DESC
            LIMIT ${MAX_DEVICES}`, []);
        const names = tabletNames.all();
        const windowSeconds = tabletWindowSeconds(); // <Jun Kai/> Offline after, on the Tablets list (3 minutes by default)
        // named tablets come first, so the cut only takes devices without a name: the phones of visitors report here too, and
        // they must not push a silent tablet off the list
        const all = tabletNames.sortDevices(rows.map((r) => ({ ...r, name: names[r.device_id] || null, online: r.seconds_ago <= windowSeconds }))), devices = all.slice(0, SHOWN_DEVICES);
        const online = all.filter((d) => d.online), named = all.filter((d) => d.name), namedOnline = named.filter((d) => d.online).length;
        let status = 'ok';
        let summary = `${online.length} online of ${all.length} known`;
        if (!devices.length) { status = 'unknown'; summary = 'No tablet has reported yet'; }
        else if (named.length) { // a phone that is online says nothing about the tablets
            const others = online.length - namedOnline;
            summary = (namedOnline ? `${namedOnline} of ${named.length} named ${named.length === 1 ? 'tablet' : 'tablets'} online` : named.length === 1 ? `The named tablet has not reported in the last ${windowSeconds / 60} minutes` : `None of the ${named.length} named tablets reported in the last ${windowSeconds / 60} minutes`)
                + (others ? `, ${namedOnline ? 'and ' : ''}${others} other ${others === 1 ? 'device' : 'devices'}${namedOnline ? '' : ' did'}` : '');
            if (!namedOnline) status = 'warn';
        }
        else if (!online.length) { status = 'warn'; summary = `None of the ${all.length} known tablets reported in the last ${windowSeconds / 60} minutes`; }
        return { ...base, status, summary, detail: { devices, onlineWindowSeconds: windowSeconds }, latencyMs: null };
    } catch (error) {
        if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
            if (!heartbeatTableWarned) { heartbeatTableWarned = true; console.warn('⚠️ Tablet heartbeat schema needs updating: run npm run db:migrate'); }
            return { ...base, status: 'unknown', summary: 'Tablet heartbeat schema needs updating: run npm run db:migrate', detail: { devices: [] }, latencyMs: null };
        }
        return { ...base, status: 'unknown', summary: 'Could not read the heartbeats', detail: { devices: [], error: error.message }, latencyMs: null };
    }
}
// <Jun Kai end>

function checkAutomation() {
    const base = { key: 'automation', label: 'Schedules' };
    return new Promise((resolve) => {
        scheduler.getStatus((a) => {
            let status = 'ok';
            // <Jun Kai start>
            let summary = `${a.activeSchedules} enabled polic${a.activeSchedules === 1 ? 'y' : 'ies'}, AUTO mode`;
            if (!a.enabled) { status = 'unknown'; summary = 'Automation is off on this machine'; }
            else if (a.mode === 'unknown' || (a.mode === 'auto' && a.policiesUnknown)) { status = 'warn'; summary = `The ${a.mode === 'auto' ? 'policies are' : 'mode is'} not known (the file could not be read), so the kiosk page stays open`; }
            else if (a.mode !== 'auto') { status = 'warn'; summary = a.kiosk && a.kiosk.byAdmin ? 'Manual mode: the kiosk page is closed by an admin until Start kiosk' : 'Manual mode: policies are paused'; }
            else if (!a.activeSchedules) { status = 'warn'; summary = 'AUTO mode but no enabled policy'; }
            else if (!a.activePolicies) { status = 'warn'; summary = 'AUTO mode but no Active policy, so the kiosk never runs'; }
            else if (a.kiosk && a.kiosk.open === false && !a.kiosk.opensAt && !a.stoppedBy) { status = 'warn'; summary = 'AUTO mode but no enabled policy opens the kiosk again, so the kiosk page stays closed'; }
            // <Jun Kai end>
            resolve({
                ...base,
                status,
                summary,
                // <Jun Kai start>
                // manual mode pauses the policies: no planned stop or start
                detail: {
                    mode: a.mode,
                    nextStop: a.mode === 'auto' ? a.nextStop : null,
                    nextStart: a.mode === 'auto' ? a.nextStart : null,
                    // <Jun Kai end>
                    lastEvent: a.events && a.events[0] ? a.events[0] : null
                },
                latencyMs: null
            });
        });
    });
}

// <Jun Kai start>
// `skip`: the checks this admin removed from the page; they are not run at all
async function runAll({ refreshEmail = false, skip = [] } = {}) {
    const all = {
        database: checkDatabase, kiosk: checkKiosk, disk: checkDisk, server: checkServer,
        ollama: checkOllama, email: () => checkEmail(refreshEmail), tablets: checkTablets, automation: checkAutomation
    };
    const checks = await Promise.all(Object.keys(all).filter((key) => !skip.includes(key)).map((key) => all[key]()));
    // <Jun Kai end>
    const counts = { ok: 0, warn: 0, down: 0, unknown: 0 };
    for (const check of checks) counts[check.status] = (counts[check.status] || 0) + 1;
    return {
        checkedAt: new Date().toISOString(),
        overall: counts.down ? 'down' : counts.warn ? 'warn' : 'ok',
        counts,
        checks
    };
}

module.exports = { runAll, checkDatabase, checkOllama, checkDisk, checkKiosk, checkEmail, lookAgain, newestEmail: () => mailAccount.newestCheck()?.check, checkServer, checkTablets, checkAutomation, OLLAMA_URL, EMAIL_CACHE_MS };
