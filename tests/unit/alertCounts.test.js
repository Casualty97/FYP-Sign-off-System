// Owner: Role 3, Jun Kai.
// Unit tests for the alerts of the Dashboard and the numbers behind them (backend/features/admin/alertCounts.js and
// getInterventionAlerts in routes.js): whole weeks are compared, a pledge waits when the Pledgeboard says so, and a photo
// step that is switched off gives no alert. A stand in pool holds the sign offs. Loading the whole route file of the
// admin pages starts its jobs, so only the alerts part runs here, with simple word rules. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let signOffs = [], asked = [], fail = () => null; // { at, comment, metadata, photo_path, archive_status, answers }
const VISIT = 'How was your visit?', LEARN = 'What did you learn today?';
function counted(texts, monday) { // what GROUP BY gives: each answer to a question once a week
    const groups = new Map();
    for (const { text, question, row } of texts) {
        const key = `${row.at >= monday} ${question} ${text}`, group = groups.get(key) || { text, question, thisWeek: row.at >= monday ? 1 : 0, n: 0, open: 0 };
        group.n += 1;
        group.open += row.archive_status === 'archived' ? 0 : 1;
        groups.set(key, group);
    }
    return [...groups.values()].map((group) => ({ ...group, open: String(group.open) }));
}
const pool = { on() {}, getConnection() {}, promise: () => ({ query: async (sql, params) => {
    asked.push(sql);
    const code = fail(asked.length);
    if (code) throw Object.assign(new Error('stand in'), { code });
    const active = signOffs.filter((row) => row.is_active !== 0 || !/f\.is_active = 1/.test(sql)), since = (from) => active.filter((row) => row.at >= from), pledge = (row) => (/TRIM\(f\.comment\) != ''/.test(sql) ? (row.comment || '').trim() : row.comment || '') !== '';
    if (/AS photos/.test(sql)) {
        const today = since(params[0]), sum = (rule) => (today.length ? String(today.filter(rule).length) : null);
        return [[{ feedback: today.length, pledges: sum(pledge), photos: sum((row) => row.photo_path || (/f\.processed_photo_path IS NOT NULL/.test(sql) && row.processed_photo_path)) }]];
    }
    if (/MD5\(fa\.answer_value\)/.test(sql)) return [counted(since(params[1]).flatMap((row) => (row.answers || []).map((text) => ({ text, question: row.question || VISIT, row }))), params[0])];
    assert.match(sql, /archive_status = 'not_archived'/);
    return [active.filter((row) => row.archive_status !== 'archived' && pledge(row) && !(row.metadata || '').includes('"pledgeStatus":"approved"')).map((row) => ({ pledge: row.comment, metadata: row.metadata || null }))];
} }) };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const alertCounts = require('../../backend/features/admin/alertCounts');
Module._load = load;

const source = fs.readFileSync(path.resolve(__dirname, '../../backend/features/admin/routes.js'), 'utf8').replace(/\r\n/g, '\n');
const part = (from, to) => { const start = source.indexOf(from); assert.ok(start > 0, from); return source.slice(start, source.indexOf(to, start)); };
const { judge, names } = require('../../backend/features/analysis/wordRules');
let health = null, campaign = {}, route = null, emails = async () => null; // emails: what trace/emailsLeft.js says
new Function('router', 'auth', 'require', 'resolveHealthDetails', 'parametersConfigStore', 'normalizeInsightText', 'judge', 'names',
    part("\nrouter.get('/intervention-alerts'", '// RP Xperience Centre Journey Passport dashboard summary') + part('\nfunction isUsefulInsightText(', '\nfunction countKeywordHits(') + part('\nconst asksForReview = ', '\nfunction buildSuggestedActions(') + part('\nfunction buildInterventionAlert(', '// AI Insight Summary for admin feedback analysis'))(
    { get: (url, ...handlers) => { route = handlers.at(-1); } }, {}, (name) => (name === './alertCounts' ? alertCounts : { note: () => emails() }), () => health, { readParametersConfig: () => ({ campaignSettings: campaign }) },
    (value) => String(value || '').replace(/\s+/g, ' ').trim(), judge, names);
const answer = () => new Promise((resolve) => { const res = { code: 200, status(code) { res.code = code; return res; }, json: (body) => resolve({ status: res.code, body }) }; route({ query: {} }, res); });
const alerts = async () => { const { status, body } = await answer(); assert.equal(status, 200); return body.alerts; };
const ids = async () => (await alerts()).map((alert) => `${alert.severity} ${alert.id}`);

const at = (text) => new Date(text + '+08:00');
const add = (n, day, more = {}) => { for (let i = 0; i < n; i++) signOffs.push({ at: at(`${day}T10:00:00`), comment: 'I will walk to school', metadata: '{"pledgeStatus":"approved"}', photo_path: 'x.jpg', answers: ['5', 'Solar panels follow the sun'], ...more }); };
const FOOD = { answers: ['5', 'I learned about food waste'] };
const everyDay = (from, to, rule) => { for (let day = from; day <= to; day++) rule(`2026-12-${day}`); };
const CAMERA = { ok: true, cameraCaptureEnabled: true }, STORAGE = { ok: true };

test.beforeEach((t) => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-26T17:30:00').getTime() }); // Saturday, the week began on 21 December
    signOffs = []; asked = []; fail = () => null; emails = async () => null; health = { camera: CAMERA, storage: STORAGE }; campaign = {};
});

test('visitor emails that did not go out are an alert, first of its level, and only one that can be done now asks for somebody', async () => {
    const left = { title: '5 visitor emails did not go out', text: 'Open the list.', action: 'Send them.', metric: '5 left', calm: false };
    emails = async () => left;
    add(4, '2026-12-26', { comment: '' });
    assert.deepEqual(await ids(), ['high low-pledge-rate-today', 'medium visitor-emails-left']);
    const { calm, open, title, message, suggestedAction, metric } = (await alerts())[1];
    assert.deepEqual({ calm, open, title, message, suggestedAction, metric }, { calm: false, open: 'emails-left', title: left.title, message: left.text, suggestedAction: left.action, metric: left.metric });
    signOffs = []; add(4, '2026-12-26');
    left.calm = true;
    assert.deepEqual([await ids(), (await alerts())[0].calm], [['low visitor-emails-left'], true], 'and nothing says that all is well');
    Object.assign(left, { calm: false, unread: true });
    assert.deepEqual([await ids(), (await alerts())[0].open], [['medium visitor-emails-left'], undefined], 'nothing to open when it could not be read');
});

test('with the same visitors every day no topic grows, however busy the centre is', async () => {
    for (const perDay of [20, 30, 60, 300]) {
        signOffs = [];
        everyDay(12, 26, (day) => { add(5, day, FOOD); add(perDay - 5, day); });
        assert.deepEqual(await ids(), ['low monitoring-normal'], `${perDay} visitors a day`);
    }
    assert.ok(asked.every((sql) => !/LIMIT/.test(sql)), 'no question stops at a number of rows');
});

test('a topic that did grow is told with the numbers of both whole weeks', async () => {
    add(1, '2026-12-13', FOOD); // the Sunday before last week
    add(2, '2026-12-14', FOOD); add(2, '2026-12-20', { ...FOOD, at: at('2026-12-20T23:59:59'), archive_status: 'archived' });
    add(5, '2026-12-21', { ...FOOD, at: at('2026-12-21T00:00:00') });
    assert.deepEqual(await ids(), [], 'one short of half as many again');
    add(1, '2026-12-26', FOOD);
    const [alert] = await alerts();
    assert.deepEqual([alert.severity, alert.title, alert.message], ['high', 'Food waste comments increased this week', '6 campaign-related concern(s) were detected this week, compared with 4 last week.']);
    campaign = { enabled: true, title: 'Solar', focusKeywords: ['solar'] };
    add(2, '2026-12-22');
    assert.equal((await alerts())[0].title, 'Solar comments increased this week');
});

test('a pledge waits when the Pledgeboard says so, however old it is', async () => {
    const bad = (metadata, more) => add(1, '2026-09-01', { comment: 'I hate this', metadata: metadata && JSON.stringify(metadata), ...more });
    for (let i = 0; i < 5; i++) add(1, '2026-12-24', { metadata: '{"pledgeStatus":"pending"}' }); // friendly: the Pledgeboard shows these as approved
    bad({ pledgeSentiment: 'negative', pledgeStatus: 'approved' }); bad({ pledgeSentiment: 'negative', pledgeStatus: 'rejected' });
    bad({ pledgeSentiment: 'negative', pledgeStatus: 'pending' }, { archive_status: 'archived' }); bad({ pledgeSentiment: 'negative', pledgeStatus: 'pending' }, { is_active: 0 });
    bad({ pledgeSentiment: 'negative', pledgeStatus: 'pending' });
    assert.equal((await alertCounts.read()).waiting, 1);
    assert.deepEqual(await ids(), []);
    bad({ pledgeSentiment: 'negative' });
    const [alert, ...others] = await alerts();
    assert.deepEqual([others.length, alert.severity, alert.title, alert.message], [0, 'medium', 'Pledges wait for a decision', '0 of 0 opinions are negative this week (answers read: 5). Pledges waiting for a decision: 2.']);
    bad({ pledgeSentiment: 'negative' }); bad({ pledgeSentiment: 'negative' });
    assert.deepEqual(await ids(), ['high negative-feedback-spike']);
});

test('negative answers of this week that are not archived ask for a review, and the question counts', async () => {
    add(3, '2026-12-22', { answers: ['The floor was dirty', 'ok'] }); add(4, '2026-12-19', { answers: ['The floor was dirty'] });
    const [alert, ...others] = await alerts();
    assert.deepEqual([others.length, alert.id, alert.severity, alert.message], [0, 'negative-feedback-spike', 'medium', '3 of 6 opinions are negative this week (answers read: 6). Pledges waiting for a decision: 0.']);
    add(7, '2026-12-22', { answers: ['The floor was dirty'], comment: null, archive_status: 'archived' });
    assert.match((await alerts())[0].message, /^3 of 6 opinions are negative this week \(answers read: 6\)/);
    add(5, '2026-12-23', { answers: ['ok'] });
    assert.deepEqual(await ids(), [], '3 of 11 are less than 30%');
    signOffs.splice(-5); signOffs[0].archive_status = 'archived';
    assert.deepEqual(await ids(), []);
    signOffs = []; add(4, '2026-12-22', { answers: ['It is difficult to be honest every day'], question: LEARN });
    assert.deepEqual(await ids(), [], 'a lesson, no complaint');
    signOffs.forEach((row) => { row.question = VISIT; });
    assert.deepEqual(await ids(), ['medium negative-feedback-spike']);
});

test('the share is taken from the opinions, and an archived answer is in none of the three numbers', async () => {
    const say = (n, text, more) => add(n, '2026-12-22', { answers: [text], ...more });
    say(4, 'The floor was dirty'); say(1, 'The staff were rude'); say(2, 'It was fun'); say(1, 'ok'); say(12, 'Solar panels follow the sun');
    say(6, 'The floor was dirty', { archive_status: 'archived' }); say(5, 'It was fun', { archive_status: 'archived' }); say(9, 'Solar panels follow the sun', { archive_status: 'archived' });
    const [alert, ...others] = await alerts();
    assert.deepEqual([others.length, alert.severity, alert.title, alert.message, alert.metric],
        [0, 'high', 'Negative feedback needs review', '5 of 8 opinions are negative this week (answers read: 20). Pledges waiting for a decision: 0.', '5 negative']);
});

test('with the photo step switched off nobody is asked to look at the camera', async () => {
    add(10, '2026-12-26', { photo_path: null });
    health.camera = { ok: true, cameraCaptureEnabled: false, photoUploadEnabled: true };
    assert.deepEqual(await ids(), ['low monitoring-normal'], 'only a phone can send a photo then');
    signOffs = [];
    health.camera = { ok: false, cameraCaptureEnabled: false, message: 'Camera capture and photo upload are disabled in feature flags.' };
    assert.deepEqual(await ids(), [], 'not one visitor');
    add(10, '2026-12-26', { photo_path: null });
    assert.deepEqual(await ids(), ['low monitoring-normal']);
    health.storage = { ok: false, failing: 1, message: 'folders' };
    assert.deepEqual(await ids(), ['high camera-upload-risk'], 'a folder that cannot be written is told all the same');
    health = { camera: CAMERA, storage: STORAGE };
    const [alert] = await alerts();
    assert.deepEqual([alert.severity, alert.message], ['medium', '0 of 10 visitor(s) submitted a photo today.']);
});

test('metadata that was damaged by hand stops no alert', async () => {
    for (const metadata of ['null', '5', '[]', '{', '']) { add(1, '2026-09-01', { metadata }); add(1, '2026-09-01', { metadata, comment: 'I hate this' }); }
    const { status } = await answer(), { waiting } = await alertCounts.read();
    assert.deepEqual([status, waiting], [200, 5]);
});

test('spaces are no pledge and no answer, what was deleted counts nowhere, and a processed photo is a photo', async () => {
    add(1, '2026-12-26', { comment: '   ', photo_path: null, processed_photo_path: 'p.jpg' }); add(9, '2026-12-26', { is_active: 0 });
    const { today, texts, waiting } = await alertCounts.read();
    assert.deepEqual([today, texts.map(({ text, n }) => [text, n]), waiting], [{ feedback: 1, pledges: 0, photos: 1 }, [['5', 1], ['Solar panels follow the sun', 1]], 0]);
    const sql = asked.map((question) => question.replace(/\s+/g, ' '));
    assert.match(sql[1], /fa\.answer_value IS NOT NULL AND TRIM\(fa\.answer_value\) != '' GROUP BY thisWeek, fa\.question_id, MD5\(fa\.answer_value\)$/);
    assert.match(sql[1], /SUM\(f\.archive_status = 'not_archived'\) AS open/);
    assert.match(sql[2], /\(f\.metadata IS NULL OR f\.metadata NOT LIKE '%"pledgeStatus":"approved"%'\)/);
});

test('today begins at midnight in Singapore', async () => {
    add(1, '2026-12-25', { at: at('2026-12-25T23:59:59') }); add(2, '2026-12-26', { at: at('2026-12-26T00:00:00'), photo_path: null, comment: '  ' });
    assert.deepEqual((await alertCounts.read()).today, { feedback: 2, pledges: 0, photos: 0 });
    assert.equal((await alertCounts.read(at('2026-12-27T00:00:00').getTime())).today.feedback, 0);
});

test('a question that fails is an error with one line in the log, never "nothing needs you"', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    for (let bad = 1; bad <= 3; bad++) {
        asked = []; fail = (number) => number === bad && 'ER_LOCK_WAIT_TIMEOUT'; log.mock.resetCalls();
        const { status, body } = await answer();
        assert.deepEqual([status, body.success, 'alerts' in body, log.mock.callCount()], [500, false, false, 1], `question ${bad}`);
    }
    asked = []; fail = () => null; await answer();
    assert.equal(asked.length, 3, 'every question was tried');
});
// <Jun Kai end>
