// Owner: Role 3, Jun Kai.
// Unit tests for who gets the visitor passport of an email (backend/features/feedback/recentSignOff.js and the route
// POST /visitor-passport), what is in it, and that the thank you page still shows all of it. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { createBrowser, openPage } = require('./helpers/kioskPage');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const HERE = '192.168.50.77';
const ELSEWHERE = '192.168.50.78';
const EMAIL = 'siti@example.com';
const OTHER = 'other@example.com';
const OLD = [
    ['2026-11-02T02:00:00.000Z', 'I will cycle to school', { pledgeTopics: ['climate-change'] }],
    ['2026-12-01T02:00:00.000Z', 'I will bring my own bottle', { pledgeTopics: ['sustainable-living'] }]
];
const NOBODY = { success: true, passport: null, message: 'No previous passport records found for this email yet.' };

const kiosks = [];
test.after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });
// the visitors with these two emails came twice before
function kioskWithHistory() {
    const kiosk = create({
        answer: (sql) => {
            if (/FROM users/.test(sql) && /email_encrypted IS NOT NULL/.test(sql)) return [EMAIL, OTHER].map((email, i) => ({ id: 7 + i, name: 'Siti Nurhaliza', email_encrypted: kiosk.auth.encryptEmail(email), visit_count: 2, created_at: OLD[0][0], last_visit: OLD[1][0] }));
            if (/f\.processed_photo_path,[\s\S]*FROM feedback f/.test(sql)) return OLD.map(([created_at, comment, metadata], i) => ({ id: i + 1, user_id: 7, name: 'Siti Nurhaliza', comment, metadata: JSON.stringify(metadata), photo_path: 'a.png', processed_photo_path: null, email_sent: 1, created_at }));
            return undefined;
        }
    });
    kiosks.push(kiosk);
    return kiosk;
}
const ask = async (kiosk, ip, email = EMAIL) => (await request(kiosk, 'POST', '/api/feedback/visitor-passport', { ip, body: { email } })).body;
async function signOff(kiosk, ip, { email = EMAIL, url = '/api/feedback/submit-feedback', ...more } = {}) {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const answer = await request(kiosk, 'POST', url, { ip, body: { userData: { name: 'Siti', email, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, ...more } } });
    await settle();
    return answer.status;
}
const lookups = (kiosk) => kiosk.queries.filter(({ sql }) => /SELECT id, .*FROM users/.test(sql) && /email_encrypted/.test(sql) && /email_encrypted IS NOT NULL/.test(sql)).length;

test('the passport of an email is only for the device that just signed off with it', async () => {
    const kiosk = kioskWithHistory();
    assert.deepEqual(await ask(kiosk, HERE), NOBODY, 'nobody signed off yet');
    assert.equal(lookups(kiosk), 0, 'and the database is not asked');
    assert.equal(await signOff(kiosk, HERE), 200);
    const before = lookups(kiosk); // the sign off looks the visitor up too
    assert.deepEqual(await ask(kiosk, ELSEWHERE), NOBODY, 'another device');
    assert.deepEqual(await ask(kiosk, HERE, OTHER), NOBODY, 'the email of another visitor');
    assert.equal(lookups(kiosk), before);
    const { passport } = await ask(kiosk, HERE);
    assert.equal(lookups(kiosk), before + 1);
    assert.deepEqual([passport.visitCount, passport.feedbackCount], [2, 2]);
    assert.ok((await ask(kiosk, `::ffff:${HERE}`, ' Siti@Example.com ')).passport, 'the same device and email, written in another way');
    assert.equal(await signOff(kiosk, ELSEWHERE, { url: '/api/feedback/Submit-Feedback/', email: ' SITI@example.com' }), 200);
    assert.ok((await ask(kiosk, ELSEWHERE)).passport);
});

test('every address of the PC itself is one device', async (t) => {
    const kiosk = kioskWithHistory();
    t.mock.method(require('os'), 'networkInterfaces', () => ({ made: [{ address: '192.168.50.5', family: 'IPv4', internal: false }] }));
    assert.equal(await signOff(kiosk, '127.0.0.1'), 200);
    for (const address of ['::1', '::ffff:127.0.0.1', '192.168.50.5']) assert.ok((await ask(kiosk, address)).passport, address);
    assert.deepEqual(await ask(kiosk, HERE), NOBODY);
});

test('what is kept of a sign off is not the email address, and another start keeps something else', (t) => {
    const file = require.resolve('../../backend/features/feedback/recentSignOff');
    const kept = [];
    const set = Map.prototype.set;
    for (let start = 0; start < 2; start++) {
        delete require.cache[file];
        const { watch } = require(file);
        const spy = t.mock.method(Map.prototype, 'set', function (key, value) { if (typeof key === 'string') kept.push(key); return set.call(this, key, value); });
        const res = { json() {} };
        watch({ method: 'POST', socket: { remoteAddress: HERE } }, res, () => {});
        res.json({ success: true, data: { email: EMAIL } });
        spy.mock.restore();
    }
    assert.equal(kept.length, 2);
    for (const key of kept) assert.match(key, /^[A-Za-z0-9+/]{43}=$/);
    // the whole address: three characters such as 192 are also in a random text now and then
    for (const plain of [EMAIL, HERE]) for (const as of ['utf8', 'base64']) assert.ok(kept.every((key) => !Buffer.from(key, as).toString('latin1').toLowerCase().includes(plain.toLowerCase())), `${plain} as ${as}`);
    assert.notEqual(kept[0], kept[1]);
});

test('a sign off that was refused or could not be saved opens no passport', async () => {
    const kiosk = kioskWithHistory();
    assert.equal(await signOff(kiosk, HERE, { name: ['a list'] }), 400);
    assert.deepEqual(await ask(kiosk, HERE), NOBODY);
    const { answer } = kiosk;
    kiosk.answer = (sql, params) => (/^\s*INSERT INTO feedback/i.test(sql) ? new Error('Data too long') : answer(sql, params));
    assert.equal(await signOff(kiosk, HERE), 500);
    assert.deepEqual(await ask(kiosk, HERE), NOBODY);
});

test('after 15 minutes the device is forgotten, and a new sign off starts the time again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const file = require.resolve('../../backend/features/feedback/recentSignOff');
    delete require.cache[file];
    const recent = require('../../backend/features/feedback/recentSignOff');
    const req = { method: 'POST', socket: { remoteAddress: HERE } };
    const saved = (body = { success: true, data: { email: EMAIL } }) => { const res = { json: (value) => value }; let passed = 0; recent.watch(req, res, () => passed++); assert.equal(passed, 1); return res.json(body); };
    assert.deepEqual(saved(), { success: true, data: { email: EMAIL } }, 'the answer of the route is not changed');
    t.mock.timers.tick(recent.KEPT_MS - 1);
    assert.equal(recent.signedOffHere(req, EMAIL), true);
    saved();
    t.mock.timers.tick(recent.KEPT_MS - 1);
    assert.equal(recent.signedOffHere(req, EMAIL), true);
    t.mock.timers.tick(1);
    assert.equal(recent.signedOffHere(req, EMAIL), false);
    assert.equal(recent.KEPT_MS, 15 * 60 * 1000);
    for (const body of [{ success: false, data: { email: EMAIL } }, { success: true }, { success: true, data: {} }, null]) saved(body);
    assert.equal(recent.signedOffHere(req, EMAIL), false);
});

test('a waiting time of 15 minutes does not keep a server from stopping', async () => {
    const file = path.join(__dirname, '../../backend/features/feedback/recentSignOff');
    const code = `const r = require(${JSON.stringify(file)}); const res = { json() {} }; r.watch({ method: 'POST', socket: {} }, res, () => {}); res.json({ success: true, data: { email: 'a@b.c' } });`;
    const { status } = require('child_process').spawnSync(process.execPath, ['-e', code], { timeout: 20000 });
    assert.equal(status, 0);
});

test('the passport holds no name, no email and only what the page uses, and the thank you page shows all of it', async () => {
    const kiosk = kioskWithHistory();
    const page = openPage(kiosk, createBrowser(kiosk, { ip: HERE }));
    page.details('Siti Tan', EMAIL);
    page.feedback([{ id: 1, type: 'rating', answer: '5' }]);
    page.pledge([kiosk.config.contentSettings.pledgePresets[0]], { skipPhoto: true });
    const data = await page.submit();
    await settle();
    const answer = await ask(kiosk, HERE);
    assert.doesNotMatch(JSON.stringify(answer), /siti|nurhaliza|@/i);
    const { passport } = answer;
    assert.deepEqual([Object.keys(answer), Object.keys(passport)], [['success', 'passport'], ['visitCount', 'feedbackCount', 'stamps', 'badges', 'recentVisits']]);
    assert.deepEqual(passport.stamps, [{ key: 'feedback' }, { key: 'pledge' }, { key: 'keepsake' }, { key: 'repeat' }, { key: 'explorer' }]);
    for (const badge of passport.badges) assert.deepEqual(Object.keys(badge), ['key', 'name', 'color', 'count']);
    for (const visit of passport.recentVisits) assert.deepEqual(Object.keys(visit), ['createdAt', 'badgeKey', 'badgeName', 'topicLabel', 'pledgeSnippet']);
    const shown = page.passport(passport, data);
    assert.equal(shown.title, 'Siti Tan\'s RP Xperience Centre passport', 'the name the visitor typed');
    assert.deepEqual(shown.summary, ['3', 'Visits', '3', 'Feedback stamps', String(shown.badges.length / 2), 'Badges collected', '5', 'Milestones']);
    for (const badge of passport.badges) assert.ok(shown.badges.includes(badge.name) && shown.colours.includes(badge.color));
    assert.deepEqual([shown.visits.length, shown.visits[0]], [12, 'This visit']);
    for (const text of ['I will cycle to school', 'I will bring my own bottle', ...passport.recentVisits.flatMap((visit) => [visit.badgeName, visit.topicLabel])]) assert.ok(shown.visits.includes(text), text);
    assert.ok(!shown.visits.some((text) => /undefined|NaN|Invalid/.test(text)));
});

test('the page reads no field that the passport no longer has, except the name with its own fallback', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/feedback/js/navigation.js'), 'utf8');
    const render = /function renderVisitorPassportHistory[\s\S]*?\n\}/.exec(source)[0];
    assert.deepEqual([...new Set([...render.matchAll(/passport\.(\w+)/g)].map((m) => m[1]))].sort(), ['badges', 'feedbackCount', 'holderName', 'recentVisits', 'stamps', 'visitCount']);
    assert.match(render, /passport\.holderName \|\| userData\.name/);
});
// <Jun Kai end>
