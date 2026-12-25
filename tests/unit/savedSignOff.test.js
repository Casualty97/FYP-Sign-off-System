// Owner: Role 3, Jun Kai.
// Unit tests for the truth of a saved sign off: once the database has confirmed the save, nothing that comes after it may
// turn it into "not saved", for the visitor, in the row of the live twin, on the Recent feedback card or in the impact of
// an incident. The sign offs go through the real route, middleware and recorder; MySQL is a stand in.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { create, request, settle } = require('./helpers/kioskRoutes');

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (...args) => { said.push(args.map(String).join(' ')); };

const TABLET = '192.168.50.77';
const EMAIL = 'siti@example.com';
const ROOT = path.join(__dirname, '../..');

// the Recent feedback card and the journey sheet, as the admin page loads them
const page = vm.createContext({
    console, window: {}, document: { getElementById: () => null },
    miEsc: String, miMs: (v) => (v ? new Date(v).getTime() : null), miStamp: () => 'today', miClock: () => 'now', uiIcon: () => '',
    maintenanceTwinPlan: { usual: () => null }
});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/admin/js/maintenanceSubmissions.js'), 'utf8'), page);

const kiosks = [];
test.after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });

// a kiosk with the recorder in front. table is what submission_traces would hold, told how often the walls were told
function open(options = {}) {
    const kiosk = create(options);
    kiosks.push(kiosk);
    kiosk.table = [];
    kiosk.told = 0;
    require.cache[path.join(ROOT, 'backend/features/tree/routes.js')].exports.nudgeTreeScreens = () => { kiosk.told++; };
    const add = async (r) => {
        kiosk.table.push({
            id: kiosk.table.length + 1, feedback_id: r.feedbackId, server: r.server, received_at: r.receivedAt, line_ms: r.lineMs, gate_ms: r.gateMs,
            save_ms: r.saveMs, reply_ms: r.replyMs, committed_at: r.committedAt, outcome: r.outcome, waited_behind: r.waitedBehind, email_state: r.emailState, email_ms: r.emailMs
        });
    };
    const store = {
        addTrace: add,
        setEmail: async (key, email) => { const row = kiosk.table.find((r) => r.feedback_id === key.feedbackId); if (row) Object.assign(row, { email_state: email.state, email_ms: email.ms }); },
        savedLate: async (row) => { kiosk.table = kiosk.table.filter((r) => r.feedback_id !== null); await add(row); }
    };
    kiosk.recorder = require('../../backend/features/trace/submissionTrace').createTracer(store, { tracingOn: () => true, goneWaitMs: options.goneWaitMs || 60000 }).watchSubmissions('main');
    kiosk.impact = () => require('../../backend/features/maintenance/impact').countJourneys(kiosk.table);
    return kiosk;
}
const form = (kiosk, more = {}) => {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    return { userData: { name: 'Siti', email: EMAIL, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, ...more } };
};
async function signOff(kiosk, { ip = TABLET, ...more } = {}) {
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { ip, body: form(kiosk, more) });
    await settle(60);
    return answer;
}
const passport = async (kiosk, ip = TABLET) => (await request(kiosk, 'POST', '/api/feedback/visitor-passport', { ip, body: { email: EMAIL } })).body.passport;
const noAddresses = (t) => t.mock.method(os, 'networkInterfaces', () => { throw new Error('uv_interface_addresses failed'); });
const card = (kiosk) => kiosk.table.map((row) => page.rfOutcome(row).short);

test('a normal sign off is saved, answered, told to the walls and emailed', async () => {
    const kiosk = open();
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length], [1, 1, 1]);
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.feedback_id !== null, r.email_state]), [['saved', true, 'sent']]);
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [1, 0]);
});

test('a sign off that fails before the save is confirmed is not saved, and everything says so', async () => {
    const kiosk = open({ answer: (sql) => (/^\s*INSERT INTO feedback /i.test(sql) ? new Error('Data too long') : undefined) });
    assert.equal((await signOff(kiosk)).status, 500);
    assert.deepEqual([kiosk.commits, kiosk.rollbacks, kiosk.told, kiosk.mails.length], [0, 1, 0, 0]);
    assert.deepEqual(kiosk.table.map((r) => [r.outcome, r.feedback_id]), [['error', null]]);
    assert.deepEqual(card(kiosk), ['Not saved because the server hit an error']);
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [0, 1]);
});

test('when the addresses of the PC cannot be read after the save, the visitor still gets the answer, the email and the leaf', async (t) => {
    const kiosk = open();
    noAddresses(t);
    assert.equal((await signOff(kiosk)).status, 200);
    assert.deepEqual([kiosk.commits, kiosk.told, kiosk.mails.length], [1, 1, 1]);
    assert.equal(kiosk.table[0].outcome, 'saved');
    assert.deepEqual([kiosk.impact().saved, kiosk.impact().failed], [1, 0]);
});

test('a row that has a feedback id is never shown or counted as not saved, whatever the answer was', () => {
    const row = { id: 1, outcome: 'error', feedback_id: 43, line_ms: 1, gate_ms: 1, save_ms: 20, reply_ms: 2, email_state: null };
    assert.equal(page.rfOutcome(row).saved, true);
    assert.doesNotMatch(page.rfOutcome(row).short, /not saved/i);
    const counts = require('../../backend/features/maintenance/impact').countJourneys([row]);
    assert.deepEqual([counts.saved, counts.failed], [1, 0]);
});
// <Jun Kai end>
