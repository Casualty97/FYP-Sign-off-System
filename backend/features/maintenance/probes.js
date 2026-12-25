// Owner: Role 3, Jun Kai.
// The steps of the visitor path check (runner.js): what a visitor's kiosk needs, tried the way the kiosk uses it.
// Each step answers { state: ok | warn | down | unknown, ms, summary, detail }. A step never throws.
// <Jun Kai start>
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const STEP_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 512 * 1024;
const MISSING_TABLE = 'Table maintenance_probe is missing: run npm run db:migrate';
const NO_QUESTIONS = 'The feedback form has no questions to show';

const result = (state, ms, summary, detail = null) => ({ state, ms, summary, detail });

// The server asks itself, on its own address. A server bound to every address is asked on 127.0.0.1.
function selfHost(bindHost) {
    return !bindHost || bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost;
}

// GET on this server. With https only this server's own certificate is accepted (the same certificate, compared by
// its fingerprint), so the check never switches certificate checks off and never trusts another server.
function makeRequester({ port, host, cert, timeoutMs = STEP_TIMEOUT_MS }) {
    const lib = cert ? https : http;
    const ownPrint = cert ? new crypto.X509Certificate(cert).fingerprint256 : null;
    const tls = cert ? {
        ca: cert,
        servername: 'localhost',
        checkServerIdentity: (name, peer) => (peer && peer.fingerprint256 === ownPrint ? undefined : new Error('the answer did not come with this server\'s own certificate'))
    } : {};
    return (path, accept) => new Promise((resolve, reject) => {
        const req = lib.get({ host: selfHost(host), port, path, agent: false, headers: { accept, 'user-agent': 'kiosk-path-check' }, ...tls }, (res) => {
            const chunks = [];
            let size = 0;
            res.on('data', (chunk) => {
                size += chunk.length;
                if (size <= MAX_BODY_BYTES) chunks.push(chunk);
            });
            res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), location: res.headers.location || null, body: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
        });
        req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error(`no answer in ${timeoutMs / 1000} s`), { code: 'TIMEOUT' })));
        req.on('error', reject);
    });
}

// a redirect is followed once, like a browser does, but only to a path on this same server (the host is dropped)
const REDIRECTS = [301, 302, 303, 307, 308];
async function getPage(request, path) {
    const first = await request(path, 'text/html');
    if (!REDIRECTS.includes(first.status) || !first.location) return first;
    const next = new URL(first.location, 'http://this-server');
    return request(next.pathname + next.search, 'text/html');
}

const elapsed = (start) => Math.round(Number(process.hrtime.bigint() - start) / 1e6);
const TLS_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/;
function requestFailed(error, start) {
    const code = error.code || '';
    if (TLS_CODES.test(code) || /certificate/.test(error.message)) {
        return result('warn', elapsed(start), `The server's own certificate failed the check (${code || error.message})`);
    }
    return result('down', elapsed(start), code === 'TIMEOUT' ? error.message : `No answer: ${code || error.message}`);
}

// A System Health result (healthRecorder.latest, with at) older than maxAgeMs, or with no readable time, does not show
// the state now. With no maxAgeMs the age is not checked (the runner always gives one).
function tooOld(check, maxAgeMs, now) {
    if (!Number.isFinite(maxAgeMs)) return false;
    const at = Date.parse(check.at);
    return !Number.isFinite(at) || (Number.isFinite(now) ? now : Date.now()) - at > maxAgeMs;
}
const NOT_RECENT = 'Not checked recently', NOT_YET = 'Not checked yet', MAIL_NOT_SET_UP = 'Mail is not set up';

// 1. The start screen: the kiosk page itself (/feedback, which the static files answer with a redirect to /feedback/). The detail says whether the schedule has the kiosk open now and what
// the System Health check last saw of the kiosk server (:3003), with when it saw it
async function startScreen({ request, openState, kioskCheck, maxAgeMs, now }) {
    const start = process.hrtime.bigint();
    let answer;
    try {
        answer = await getPage(request, '/feedback');
    } catch (error) {
        return requestFailed(error, start);
    }
    const ms = elapsed(start);
    let open = null;
    try { open = openState(); } catch { open = null; }
    const kiosk = !kioskCheck ? null
        : tooOld(kioskCheck, maxAgeMs, now) ? { state: 'unknown', summary: NOT_RECENT, at: kioskCheck.at || null }
            : { state: kioskCheck.status, summary: kioskCheck.summary, at: kioskCheck.at || null };
    const detail = { open: open ? open.open !== false : null, opensAt: open ? open.opensAt || null : null, byAdmin: !!(open && open.byAdmin), kiosk };
    if (answer.status !== 200) return result('down', ms, `The start screen answered ${answer.status}`, detail);
    if (!/text\/html/i.test(answer.type)) return result('down', ms, 'The start screen did not answer with a page', detail);
    return result('ok', ms, 'The start screen loads', detail);
}

// 2. The database: write a random token into maintenance_probe, read it back and delete it (no feedback table is
// touched). Rows left behind by a run that stopped halfway go after an hour.
function query(pool, sql, values, timeoutMs) {
    return new Promise((resolve, reject) => {
        pool.query({ sql, values, timeout: timeoutMs }, (err, rows) => (err ? reject(err) : resolve(rows)));
    });
}

async function database({ pool, timeoutMs = STEP_TIMEOUT_MS }) {
    const start = process.hrtime.bigint();
    const token = crypto.randomBytes(16).toString('hex');
    try {
        await query(pool, 'INSERT INTO maintenance_probe (token, created_at) VALUES (?, UTC_TIMESTAMP())', [token], timeoutMs);
        const rows = await query(pool, 'SELECT token FROM maintenance_probe WHERE token = ?', [token], timeoutMs);
        await query(pool, 'DELETE FROM maintenance_probe WHERE token = ? OR created_at < UTC_TIMESTAMP() - INTERVAL 1 HOUR', [token], timeoutMs);
        const ms = elapsed(start);
        if (!Array.isArray(rows) || !rows.length || rows[0].token !== token) return result('down', ms, 'The database saved a test row but could not read it back');
        return result('ok', ms, 'The database saves and reads');
    } catch (error) {
        const ms = elapsed(start);
        if (error.code === 'ER_NO_SUCH_TABLE') return result('warn', ms, MISSING_TABLE);
        if (error.code === 'PROTOCOL_SEQUENCE_TIMEOUT') return result('down', ms, `The database gave no answer in ${timeoutMs / 1000} s`);
        return result('down', ms, `The database did not answer: ${error.code || error.message}`);
    }
}

// 3. The questions of the feedback form. The route answers an empty list when the database fails, so an empty list
// is a warning, not a pass
async function questions({ request }) {
    const start = process.hrtime.bigint();
    let answer;
    try {
        answer = await request('/api/feedback/questions', 'application/json');
    } catch (error) {
        return requestFailed(error, start);
    }
    const ms = elapsed(start);
    if (answer.status !== 200) return result('down', ms, `The questions answered ${answer.status}`);
    let list;
    try { list = JSON.parse(answer.body).questions; } catch { list = null; }
    if (!Array.isArray(list)) return result('down', ms, 'The questions did not come back as a list');
    if (!list.length) return result('warn', ms, NO_QUESTIONS, { count: 0 });
    return result('ok', ms, `${list.length} question${list.length === 1 ? '' : 's'} load`, { count: list.length });
}

// 4. Mail: what the System Health mail check last saw (it logs in every 30 minutes). No time and no login of its own.
// A result older than maxAgeMs (the 30 minutes plus two health rounds and a minute) is not shown as ready or failing.
function mail({ emailCheck, maxAgeMs, now }) {
    if (!emailCheck) return result('unknown', null, NOT_YET);
    if (emailCheck.status === 'unknown') return result('unknown', null, MAIL_NOT_SET_UP);
    if (tooOld(emailCheck, maxAgeMs, now)) return result('unknown', null, NOT_RECENT);
    if (emailCheck.status === 'ok') return result('ok', null, 'Ready to send');
    return result('warn', null, `Not ready: ${emailCheck.summary || 'the mail login failed'}`);
}

module.exports = { makeRequester, selfHost, startScreen, database, questions, mail, STEP_TIMEOUT_MS, MISSING_TABLE, NO_QUESTIONS, NOT_RECENT, NOT_YET, MAIL_NOT_SET_UP };
// <Jun Kai end>
