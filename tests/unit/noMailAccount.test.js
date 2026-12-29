// Owner: Role 3, Jun Kai.
// Unit tests for a kiosk that nobody gave a mail account, which is a normal kiosk: 40 sign offs through the real route
// promise no email, write no error line and open no incident, and the page of the visitors is told that emails are off. The
// database and the mail library are stand ins (helpers/kioskRoutes.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { detectLogs, detectServices, SEVERITY_ORDER } = require('../../backend/features/aiops/detectors');
const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const BACKEND = path.join(__dirname, '..', '..', 'backend');
const SHIPPED = fs.readFileSync(path.join(BACKEND, 'config/defaults/emailConfig.json'), 'utf8'); // what a new kiosk starts with
const ACCOUNT = JSON.stringify({ provider: 'custom', custom: { host: 'mail.example.test', port: 587, user: 'made-up', pass: 'made up' } });
const REFUSED = () => { throw Object.assign(new Error('Invalid login: 535 5.7.8 not accepted'), { code: 'EAUTH', responseCode: 535 }); };

function kioskWith(file, options) {
    const kiosk = create(options);
    test.after(() => kiosk.remove());
    kiosk.mailFile = path.join(kiosk.folder, 'data', 'emailConfig.json');
    fs.writeFileSync(kiosk.mailFile, file);
    return kiosk;
}
async function signOff(kiosk, n = 0) {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Ann', email: `ann${n}@example.com`, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
    const { status, body } = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
    assert.deepEqual([status, body.success], [200, true]);
    await settle();
    return body.data;
}

// 40 sign offs of one evening, and what the detection makes of their lines at each of its five settings
async function evening(file, mailServer) {
    const kiosk = kioskWith(file);
    if (mailServer) kiosk.mails.push = mailServer;
    const capture = require('../../backend/core/log').captureEvents('unit', { dir: kiosk.folder });
    const answers = [];
    for (let n = 0; n < 40; n++) answers.push(await signOff(kiosk, n));
    capture.stop();
    const lines = fs.readFileSync(capture.file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const now = Date.now();
    return {
        saved: savedFeedback(kiosk).length,
        promised: answers.filter((data) => data.emailQueued || data.combinedEmailQueued || data.emailQueuedMessage).length,
        errors: lines.filter((line) => line.level === 'error').length,
        warnings: lines.filter((line) => line.level === 'warn').length,
        // historyHours 100: a log that is old enough for the rule about a kind of line that was never there before
        incidents: [1, 2, 3, 4, 5].map((sensitivity) => detectLogs({ events: lines, now, sensitivity, known: [], historyHours: 100 }).anomalies),
        mails: kiosk.mails.length
    };
}

test('40 sign offs without a mail account: no promise, no error line and no incident at any setting', async () => {
    for (const file of [SHIPPED, '{}', '{"provider":"outlook"}']) {
        const { incidents, ...seen } = await evening(file);
        assert.deepEqual(seen, { saved: 40, promised: 0, errors: 0, warnings: 0, mails: 0 }, file.length);
        assert.deepEqual(incidents, [[], [], [], [], []]);
    }
});

test('40 sign offs with an account whose login is refused stay as loud as before', async () => {
    const seen = await evening(ACCOUNT, REFUSED);
    assert.deepEqual([seen.saved, seen.promised, seen.errors, seen.warnings], [40, 40, 120, 0]);
    for (const found of seen.incidents) {
        const [burst, ...more] = found.filter(({ kind }) => kind === 'burst');
        assert.deepEqual([burst.severity, burst.title, more.length], [SEVERITY_ORDER.at(-1), '120 server errors in 5 minutes', 0]);
    }
});

test('an account that is entered, damaged or deleted between two sign offs counts for the next one', async () => {
    const kiosk = kioskWith(SHIPPED);
    const next = async (change) => {
        change();
        const { emailQueued } = await signOff(kiosk);
        return [emailQueued, kiosk.mails.splice(0).length];
    };
    assert.deepEqual(await next(() => {}), [false, 0]);
    assert.deepEqual(await next(() => fs.writeFileSync(kiosk.mailFile, ACCOUNT)), [true, 1], 'without a restart');
    assert.deepEqual(await next(() => fs.writeFileSync(kiosk.mailFile, ACCOUNT.slice(0, 50))), [true, 1], 'this server still holds the login');
    assert.deepEqual(await next(() => fs.unlinkSync(kiosk.mailFile)), [true, 1]);
    assert.deepEqual(await next(() => fs.writeFileSync(kiosk.mailFile, SHIPPED)), [false, 0]);
    assert.deepEqual(await next(() => fs.unlinkSync(kiosk.mailFile)), [false, 0], 'a file without an account is no loss');
    assert.deepEqual(await next(() => fs.writeFileSync(kiosk.mailFile, ACCOUNT.slice(0, 50))), [true, 0], 'an account that was taken out never sends again');
    assert.deepEqual(await next(() => fs.writeFileSync(kiosk.mailFile, '{"provider":"gmail","gmail":{"user":"made-up"}}')), [true, 0], 'half an account is tried, and it is an error');
});

test('an email is only due with an account and with a switch that is on', async () => {
    for (const [file, photo, badge, due] of [[ACCOUNT, true, false, true], [ACCOUNT, false, true, true], [ACCOUNT, false, false, false], [SHIPPED, true, false, false], [SHIPPED, false, false, false]]) {
        const kiosk = kioskWith(file, { settings: (config) => { config.featureFlags = { ...config.featureFlags, thankYouEmailEnabled: photo, badgeEmailEnabled: badge }; } });
        assert.deepEqual([(await signOff(kiosk)).emailQueued, kiosk.mails.length], [due, due ? 1 : 0], `${file.length} ${photo} ${badge}`);
    }
});

test('"Send the email again" and "Send test" tell staff that no mail account is set up', async (t) => {
    const kiosk = kioskWith(SHIPPED, { answer: (sql) => (/email_encrypted FROM feedback f/.test(sql.replace(/\s+/g, ' ')) ? [{ id: 7, name: 'Ann', email_encrypted: kiosk.auth.encryptEmail('ann@example.com') }] : undefined) });
    const { body } = await request(kiosk, 'POST', '/api/feedback/feedback/7/retry-email', { session: { user: { id: 1, role: 'admin' } } });
    const says = { success: false, refused: true, why: 'account', error: 'The kiosk has no mail account, so no email was sent. It is entered on the Mail Account page.' };
    assert.deepEqual(body, { ...says, said: 'The kiosk had no working mail account.', next: 'First ask a system admin whether the login on the Mail Account page works now.' });
    const errors = t.mock.method(console, 'error', () => {}), test = () => require('../../backend/features/email/service').testEmailService('ann@example.com');
    assert.deepEqual([await test(), errors.mock.callCount()], [says, 0]);
    fs.writeFileSync(kiosk.mailFile, ACCOUNT.slice(0, 50));
    assert.equal((await test()).refused, undefined);
    assert.ok(errors.mock.callCount() > 0, 'a damaged file is still an error');
    const again = (await request(kiosk, 'POST', '/api/feedback/feedback/7/retry-email', { session: { user: { id: 1, role: 'system_admin' } } })).body;
    assert.deepEqual([again.success, again.refused, again.why, again.next], [false, false, 'account', 'First look on the Mail Account page whether the login works now.']);
});

test('GET /api/parameters of both servers says that emails are off, and the saved settings stay as they are', async () => {
    for (const file of ['server.js', 'kioskServer.js']) {
        const kiosk = kioskWith(SHIPPED);
        const store = require('../../backend/features/parameters/store');
        const code = fs.readFileSync(path.join(BACKEND, file), 'utf8').replaceAll('\r', '');
        const at = code.indexOf("app.get('/api/parameters'");
        let route;
        vm.runInNewContext(code.slice(at, code.indexOf('\n});', at) + 4), {
            app: { get: (address, handler) => { route = handler; } }, console, parametersConfigStore: store, withAutoTreeStage: async (parameters) => parameters, countLiveTreeLeaves() {},
            require: (name) => require(path.join(BACKEND, name))
        });
        const ask = async () => {
            let answer;
            await route({}, { json: (body) => { answer = body; }, status: () => assert.fail(file) });
            return answer.parameters.featureFlags;
        };
        const saved = structuredClone(store.readParametersConfig());
        assert.deepEqual([saved.featureFlags.thankYouEmailEnabled, saved.featureFlags.badgeEmailEnabled], [true, true]);
        assert.deepEqual(await ask(), { ...saved.featureFlags, thankYouEmailEnabled: false, badgeEmailEnabled: false }, file);
        assert.deepEqual(store.readParametersConfig(), saved, 'the settings the store keeps');
        fs.writeFileSync(kiosk.mailFile, ACCOUNT);
        assert.deepEqual(await ask(), saved.featureFlags, 'with an account the saved switches');
    }
});

// The real check of System Health, the real recorder and the real detection on a kiosk whose database gives these answers.
// Gives the results of the email in rounds of 5 minutes, and the incident that is open at the end
async function halfAnHour(t, file, answer) {
    t.mock.timers.enable({ apis: ['setTimeout'] }); // else the limits of the check hold this file for 15 seconds
    const kiosk = kioskWith(file, { answer });
    const { checkEmail } = require('../../backend/features/health/checks');
    const { createRecorder } = require('../../backend/features/aiops/healthRecorder');
    const db = require('../../backend/core/db'); // without its round(), which needs a real connection
    let clock = Date.parse('2026-12-26T01:00:00Z');
    const recorder = createRecorder({ checks: () => ({ runAll: async () => ({ checkedAt: new Date(clock).toISOString(), checks: [] }), checkEmail }), db: () => ({ run: db.run, all: db.all }), now: () => clock });
    const seen = [];
    for (let round = 0; round < 6; round++, clock += 5 * 60 * 1000) {
        const [email] = (await recorder.runNow()).results;
        seen.push(email ? email.status : '-');
    }
    const [incident] = detectServices({ runs: recorder.runs(), before: [], now: clock, sensitivity: 3, quiet: true, everySeconds: 300 });
    return { seen, incident, email: recorder.latest('email'), checkEmail, kiosk };
}
const SENT = /FROM feedback WHERE email_sent_at/, LOGGED_IN = /FROM health_check_results WHERE check_key = 'email'/;

test('a mail account that got lost is found within half an hour, by the emails or by the logins of the last 30 days', async (t) => {
    for (const trace of [SENT, LOGGED_IN]) {
        t.mock.timers.reset();
        const { seen, incident, email } = await halfAnHour(t, SHIPPED, (sql) => (trace.test(sql) ? [{ found: 1 }] : undefined));
        assert.deepEqual(seen, ['down', 'down', 'down', '-', '-', '-']);
        assert.deepEqual([email.summary, email.detail.code], ['The saved mail account is gone', 'gone']);
        assert.match(incident.explanation, /Last message: The saved mail account is gone$/);
    }
});

test('a kiosk that never had an account has nothing to watch', async (t) => {
    const { seen, incident, email } = await halfAnHour(t, SHIPPED);
    assert.deepEqual([seen, incident], [['unknown', '-', '-', '-', '-', '-'], undefined]);
    assert.equal(email.summary, 'Mail is not set up');
});

test('what the database is asked: the last 30 days, a login that worked, and 2 seconds at most also behind a locked table', async (t) => {
    const { kiosk } = await halfAnHour(t, SHIPPED), [sent, loggedIn] = [SENT, LOGGED_IN].map((asked) => kiosk.queries.find(({ sql }) => asked.test(sql)).sql);
    for (const sql of [sent, loggedIn]) assert.match(sql, /^SELECT \/\*\+ MAX_EXECUTION_TIME\(2000\) \*\/ 1 .* >= (NOW|UTC_TIMESTAMP)\(\) - INTERVAL 30 DAY LIMIT 1$/);
    assert.match(loggedIn, / AND status = 'ok' AND /, 'the rows of a kiosk without an account are "unknown"');
});

test('while the database does not say it, it is not known whether an account got lost, and each round asks again', async (t) => {
    let broken = true;
    const answer = (sql) => (!SENT.test(sql) && !LOGGED_IN.test(sql) ? undefined : broken && LOGGED_IN.test(sql) ? new Error('Table is locked') : []);
    const { seen, incident, email, checkEmail } = await halfAnHour(t, SHIPPED, answer);
    assert.deepEqual([seen, incident], [Array(6).fill('unknown'), undefined]);
    assert.deepEqual([email.summary, email.detail], ['Not checked yet', { code: 'not-checked', hint: 'The database did not say whether a mail account got lost', error: 'Table is locked' }]);
    broken = false;
    assert.equal((await checkEmail()).detail.code, 'not-set-up', 'the answer is not kept');
    // a database that never answers is waited for 2 seconds
    t.mock.method(require('../../backend/core/db'), 'all', () => {});
    const asked = checkEmail(true);
    t.mock.timers.tick(2000);
    assert.equal((await asked).detail.error, 'MySQL timed out after 2000 ms');
});

test('an account that is there is not asked about in the database', async (t) => {
    const { seen, kiosk } = await halfAnHour(t, ACCOUNT, (sql) => (SENT.test(sql) ? [{ found: 1 }] : undefined));
    assert.equal(seen[0], 'ok');
    assert.equal(kiosk.queries.some(({ sql }) => SENT.test(sql) || LOGGED_IN.test(sql)), false);
});
// <Jun Kai end>
