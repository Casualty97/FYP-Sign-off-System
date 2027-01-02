// Owner: Role 3, Jun Kai.
// Unit tests for a sign off that was saved while its answer got lost on the way to the tablet (feedback/openSignOffs.js): the
// second tap on Submit gets the answer of the first one. The page gives every stay on the last check a mark of its own
// (nextVisitor.js), and only that mark says that it is the same sign off. The sign offs go through the real route, middleware
// and recorder; MySQL is a stand in that counts the saved sign offs of an email like the real one.
// Run: npm run test:unit
// <Jun Kai start>
const { it, after } = require('node:test');
const test = (name, work) => it(name, { timeout: 120000 }, work); // a wait without an end fails instead of going on
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (...args) => { said.push(args.map(String).join(' ')); };

const TABLET = '192.168.50.77';
const EMAIL = 'siti@example.com';
const LIMIT = 'A sign off with this email address is saved today already. If it is yours, you are done. If not, go back and use your own email address.';
const { SAVED_FIRST } = require('../../backend/features/feedback/openSignOffs');
const RECORD = /^SELECT (metadata|email_sent, photo_path)/;
const newMark = () => crypto.randomBytes(16).toString('hex');

const kiosks = [];
after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });

// limit: sign offs a day for one email. kiosk.table is what submission_traces would hold, told how often the walls were told,
// before the visitors who were here already
function open({ limit = 1, tracing = true, needsName = true } = {}) {
    const kiosk = create({ settings: (config) => { Object.assign(config.validationRules, { dailySubmissionLimitPerEmail: limit, nameRequired: needsName, emailRequired: needsName }); } });
    kiosks.push(kiosk);
    Object.assign(kiosk, { table: [], numbers: [], told: 0, before: 0, reads: 0, unreadable: false });
    require.cache[require.resolve('../../backend/features/tree/routes.js')].exports.nudgeTreeScreens = () => { kiosk.told++; };
    kiosk.answer = (sql, params) => {
        if (/SUM\(record_count\)/.test(sql)) return [{ count: kiosk.before + kiosk.records.size }];
        if (/FROM users/.test(sql)) return kiosk.records.size ? [{ id: 7, name: 'Siti', email_encrypted: kiosk.auth.encryptEmail(EMAIL), visit_count: 1 }] : [];
        if (/COUNT\(\*\) AS count/.test(sql)) return [{ count: kiosk.records.size }];
        if (RECORD.test(sql)) { kiosk.reads++; if (kiosk.unreadable) return Object.assign(new Error('gone'), { code: 'ECONNRESET' }); }
        if (/SELECT f\.\*, u\.name/.test(sql)) return kiosk.records.has(Number(params[0])) ? [recordOf(kiosk, Number(params[0]))] : [];
        if (/^SELECT metadata FROM feedback/.test(sql)) return kiosk.records.has(params[0]) ? [{ metadata: kiosk.metadata.get(params[0]) }] : [];
        return undefined;
    };
    const store = {
        addTrace: async (row) => { kiosk.numbers.push({ outcome: row.outcome, visit: row.visit }); kiosk.table.push([row.outcome, row.feedbackId, row.emailState]); },
        setEmail: async ({ feedbackId }, email) => { const row = kiosk.table.find(([, id]) => id === feedbackId); if (row) row[2] = email.state; },
        savedLate: async (row) => { kiosk.table = kiosk.table.filter(([, id]) => id !== null); await store.addTrace(row); }
    };
    kiosk.recorder = require('../../backend/features/trace/submissionTrace').createTracer(store, { tracingOn: () => tracing }).watchSubmissions('main');
    return kiosk;
}
// what the email of a first try is made from
function recordOf(kiosk, id) {
    const metadata = kiosk.metadata.get(id);
    return { id, ...kiosk.records.get(id), comment: JSON.parse(metadata).pledge, metadata, created_at: new Date(), name: 'Siti', email_encrypted: kiosk.auth.encryptEmail(EMAIL) };
}
async function tap(kiosk, signOffMark, { ip = TABLET, visitMark, visitBefore, theme, ...more } = {}) {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { ip, body: { signOffMark, visitMark, visitBefore, theme, userData: { name: 'Siti', email: EMAIL, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, answers: { 1: '5', 2: 'the tree' }, ...more } } });
    await settle(60);
    return answer;
}
const refused = ({ status, body }) => assert.deepEqual([status, body.errors?.[0].message], [429, LIMIT]);
const savedFirst = ({ status, body }, why) => assert.deepEqual([status, body], [409, { success: false, message: SAVED_FIRST }], why);
const counts = (kiosk) => [kiosk.commits, kiosk.mails.length, kiosk.told];

test('the second tap of a saved sign off gets the answer of the first one: same number, same badge, one row, one leaf, one email', async () => {
    const kiosk = open(), mark = newMark();
    kiosk.before = 4098;
    const first = await tap(kiosk, mark); // this answer never reached the tablet
    kiosk.before = 4120; // others signed off meanwhile
    for (const again of [await tap(kiosk, mark), await tap(kiosk, mark)]) {
        assert.equal(again.status, 200);
        const { submittedAt, ...data } = again.body.data, { submittedAt: then, ...same } = first.body.data;
        assert.ok(submittedAt >= then);
        assert.deepEqual([data, data.visitorNumber, data.emailQueued], [same, 4099, true]);
    }
    assert.deepEqual([counts(kiosk), kiosk.table], [[1, 1, 1], [['saved', [...kiosk.records.keys()][0], 'sent']]]);
});

// the incident file counts sign offs with the number of the visitor (trace/visitNumbers.js, trace/visitors.js)
test('a second tap that gets the first answer is no second visitor, and one that is refused can be the same one', async () => {
    const { tally } = require('../../backend/features/trace/visitors');
    for (const visitMark of [newMark(), undefined]) {
        const kiosk = open(), mark = newMark(), ends = () => kiosk.numbers.map(({ outcome, visit }) => `${outcome} ${visit.split('-')[1]}`);
        kiosk.onCommit = (answer) => { kiosk.records.clear(); answer(Object.assign(new Error('full'), { code: 'ER_DISK_FULL', errno: 1021, sqlState: 'HY000' })); };
        await tap(kiosk, mark, { visitMark }); await tap(kiosk, mark, { visitMark });
        kiosk.onCommit = null;
        assert.equal((await tap(kiosk, mark, { visitMark })).status, 200); // saved, and this answer never reached the tablet
        assert.equal((await tap(kiosk, mark, { visitMark })).status, 200);
        assert.deepEqual([ends(), tally(kiosk.numbers)], [['error 1', 'error 1', 'saved 1'], { tries: 3, signOffs: 1, sure: true }]);
        // the page was loaded again, so its marks are new
        refused(await tap(kiosk, newMark(), { visitMark: visitMark && newMark() }));
        assert.deepEqual([ends()[3], tally(kiosk.numbers)], ['daily_limit 2?', { tries: 4, signOffs: 2, sure: false }]);
    }
});

test('the mark of the visit ties the tries together, and an odd one counts as none', async () => {
    const kiosk = open({ needsName: false }), numbers = () => kiosk.numbers.splice(0).map(({ visit }) => visit && visit.split('-')[1]);
    kiosk.onCommit = (answer) => { kiosk.records.clear(); answer(Object.assign(new Error('full'), { code: 'ER_DISK_FULL', errno: 1021, sqlState: 'HY000' })); };
    const visitMark = newMark();
    for (const more of [{ name: '', email: '' }, { name: 'Siti', email: '' }, {}]) await tap(kiosk, newMark(), { visitMark, ...more });
    assert.deepEqual(numbers(), ['1??', '1??', '1??']);
    for (const odd of ['', 'x', 'A'.repeat(32), newMark() + '0', [newMark()], { a: 1 }, 7, null, true, '__proto__']) await tap(kiosk, newMark(), { visitMark: odd, name: 'Ali', email: '' });
    assert.deepEqual(numbers(), Array(10).fill(null));
});

test('only the mark says that it is the same sign off: another person with the same email, name and words is refused as before', async () => {
    const kiosk = open(), mark = newMark();
    await tap(kiosk, mark);
    refused(await tap(kiosk, newMark()));
    refused(await tap(kiosk, undefined)); // a page that was loaded before this change
    refused(await tap(kiosk, newMark(), { name: 'Ali' }));
    // the same mark with other words is no second tap either, and nobody is thanked for words that are not saved
    refused(await tap(kiosk, mark, { name: 'Ali' }));
    refused(await tap(kiosk, mark, { answers: { 1: '1', 2: 'the tree' } }));
    refused(await tap(kiosk, mark, { photoSkipped: false, photoId: 'a photo of somebody.png', answers: { 1: '4' } }));
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
    const other = await tap(kiosk, mark, { email: 'ali@example.com', name: 'Ali' });
    assert.deepEqual([other.status, other.body.data.visitorNumber, kiosk.commits], [200, 2, 2], 'another email is a sign off of its own');
    assert.equal((await tap(open({ limit: 0 }), mark)).status, 200);
    const free = open({ limit: 0 });
    for (const email of [EMAIL, 'ali@example.com']) assert.equal((await tap(free, mark, { email })).status, 200);
    assert.equal(free.commits, 2, 'the email alone makes it another one too');
});

test('the same person on a second tablet never gets the answer of the first save, and neither does another person with this email', async () => {
    for (const [limit, status] of [[1, 429], [0, 200]]) {
        const kiosk = open({ limit }), mark = newMark(), second = newMark(), third = newMark();
        const first = await tap(kiosk, mark);
        const others = [await tap(kiosk, second, { ip: '192.168.50.78' }), await tap(kiosk, third, { ip: '192.168.50.79', name: 'Ali' })];
        assert.deepEqual(others.map((answer) => [answer.status, answer.body.data?.visitorNumber]), limit ? [[status, undefined], [status, undefined]] : [[status, 2], [status, 3]]);
        assert.deepEqual(counts(kiosk), limit ? [1, 1, 1] : [3, 3, 3]);
        const again = await tap(kiosk, mark);
        assert.deepEqual([again.status, again.body.data.visitorNumber, kiosk.commits], [200, first.body.data.visitorNumber, limit ? 1 : 3]);
    }
});

test('a mark that is no text never costs the sign off', async () => {
    for (const mark of [{ toString: 1 }, [newMark()], 7, null, true]) {
        const kiosk = open();
        assert.equal((await tap(kiosk, mark)).status, 200, JSON.stringify(mark));
        refused(await tap(kiosk, mark));
    }
});

test('a mark that the page cannot have made is none', async () => {
    const kiosk = open();
    for (const odd of ['', 'x', 'A'.repeat(32), newMark() + '0', [newMark()], { a: 1 }, 7, null, true, '__proto__']) {
        kiosk.records.clear();
        const { commits } = kiosk;
        assert.equal((await tap(kiosk, odd)).status, 200);
        refused(await tap(kiosk, odd));
        assert.equal(kiosk.commits, commits + 1);
    }
});

test('two taps at the same moment, and one that comes while the first is still being saved: one row, one email, both are thanked', async () => {
    const kiosk = open(), mark = newMark();
    let commit;
    kiosk.onCommit = (answer) => { commit = answer; };
    const taps = [tap(kiosk, mark), tap(kiosk, mark)];
    await settle(60);
    taps.push(tap(kiosk, mark));
    await settle(60);
    commit();
    const answers = await Promise.all(taps);
    assert.deepEqual(answers.map(({ status, body }) => [status, body.data?.visitorNumber]), [[200, 1], [200, 1], [200, 1]]);
    assert.deepEqual([counts(kiosk), kiosk.table.length], [[1, 1, 1], 1]);
});

test('a first tap that was not saved: the second one is saved, and only once', async () => {
    const kiosk = open(), mark = newMark();
    kiosk.onCommit = (answer) => { kiosk.onCommit = null; kiosk.records.clear(); answer(Object.assign(new Error('full'), { code: 'ER_DISK_FULL', errno: 1021, sqlState: 'HY000' })); };
    assert.equal((await tap(kiosk, mark)).status, 500);
    assert.deepEqual([kiosk.mails.length, kiosk.told], [0, 0]);
    for (let i = 0; i < 2; i++) assert.equal((await tap(kiosk, mark)).status, 200);
    assert.deepEqual([savedFeedback(kiosk).length - 1, kiosk.mails.length, kiosk.told], [1, 1, 1]);
});

test('staff deleted the sign off before the second tap: nobody is thanked for it, the tap is saved', async () => {
    const kiosk = open(), mark = newMark();
    await tap(kiosk, mark);
    kiosk.records.clear();
    const { status, body } = await tap(kiosk, mark);
    assert.deepEqual([status, body.success, counts(kiosk)], [200, true, [2, 2, 2]]);
    assert.equal((await tap(kiosk, mark)).status, 200);
    assert.deepEqual(counts(kiosk), [2, 2, 2], 'from now on the new one is the first');
});

// one commit without an answer, and MySQL is away until the visitor has read that nobody could check
const loseCommit = async (kiosk, ...given) => {
    kiosk.onCommit = (answer) => { kiosk.onCommit = null; answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })); };
    kiosk.away = true;
    kiosk.look = () => new Error('connect ECONNREFUSED');
    assert.match((await tap(kiosk, ...given)).body.message, /could not check/);
    kiosk.away = false;
    kiosk.look = (id, metadata) => [{ metadata }];
};

test('staff deleted the sign off, and nobody could check the save of the second tap: the third one gets its thank you', async () => {
    for (const limit of [1, 0]) {
        const kiosk = open({ limit }), mark = newMark();
        await tap(kiosk, mark);
        kiosk.records.clear();
        await loseCommit(kiosk, mark);
        for (const { status } of await Promise.all([tap(kiosk, mark), tap(kiosk, mark)])) assert.equal(status, 200);
        assert.deepEqual([kiosk.records.size, counts(kiosk)], [1, [2, 2, 2]], `limit ${limit}`);
    }
});

test('the table was emptied and its numbers start again: the record of somebody else is not the one of the first tap', async () => {
    const kiosk = open({ limit: 0 }), mark = newMark();
    await tap(kiosk, mark);
    const [id] = kiosk.records.keys();
    kiosk.metadata.set(id, JSON.stringify({ saveId: crypto.randomUUID() })); // the visitor who has this number now
    assert.deepEqual([(await tap(kiosk, mark)).status, kiosk.commits], [200, 2]);
    // staff changed the record meanwhile, and MySQL or a script wrote it with spaces
    const latest = [...kiosk.records.keys()].pop();
    kiosk.metadata.set(latest, JSON.stringify({ ...JSON.parse(kiosk.metadata.get(latest)), pledgeStatus: 'approved' }, null, 2));
    assert.deepEqual([(await tap(kiosk, mark)).status, kiosk.commits], [200, 2]);
});

test('staff switch the emails on or off between the two taps: the second answer promises what the first one did', async () => {
    for (const [first, then] of [[false, true], [true, false]]) {
        const kiosk = open(), mark = newMark(), flags = kiosk.config.featureFlags;
        const emails = (on) => Object.assign(flags, { thankYouEmailEnabled: on, badgeEmailEnabled: on });
        emails(first);
        const one = await tap(kiosk, mark);
        assert.equal(one.body.data.emailQueued, first);
        const row = JSON.stringify(kiosk.table);
        emails(then);
        const { submittedAt, ...data } = (await tap(kiosk, mark)).body.data, { submittedAt: before, ...same } = one.body.data;
        assert.ok(submittedAt >= before);
        assert.deepEqual([data, kiosk.mails.length, JSON.stringify(kiosk.table)], [same, first ? 1 : 0, row]);
        emails(true);
    }
});

test('the record cannot be read: the visitor reads that it could not be checked, never "saved" and never "try again"', async () => {
    const kiosk = open(), mark = newMark();
    await tap(kiosk, mark);
    kiosk.unreadable = true;
    const { status, body } = await tap(kiosk, mark);
    assert.deepEqual([status, body.message], [500, 'The kiosk could not check whether your feedback was saved. Please tell a staff member before you send it again.']);
    assert.deepEqual([counts(kiosk), kiosk.table.length], [[1, 1, 1], 1]);
    kiosk.unreadable = false;
    assert.equal((await tap(kiosk, mark)).status, 200);
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
});

test('a fault between the save and the answer: the second tap gets the thank you page, and the email that the first one did not send', async (t) => {
    const kiosk = open(), mark = newMark(), { debug } = console;
    t.after(() => { console.debug = debug; });
    console.debug = (text) => { if (String(text).includes('Feedback submitted')) throw new Error('broken on purpose'); };
    assert.match((await tap(kiosk, mark)).body.message, /^Your feedback is saved, so please do not send it again/);
    assert.deepEqual(counts(kiosk), [1, 0, 0]);
    console.debug = debug;
    for (let i = 0; i < 2; i++) assert.equal((await tap(kiosk, mark)).status, 200);
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
});

test('the first one got no answer and no email, and then something is changed: its email goes out once, and not when it is switched off or the record is gone', async (t) => {
    const { debug } = console, change = { answers: { 1: '1' } };
    t.after(() => { console.debug = debug; });
    for (const [why, before, mails] of [['on', () => {}, 1], ['off', (kiosk) => Object.assign(kiosk.config.featureFlags, { thankYouEmailEnabled: false, badgeEmailEnabled: false }), 0], ['sent by staff', (kiosk) => kiosk.records.forEach((record) => { record.email_sent = 1; }), 0]]) {
        const kiosk = open(), visitMark = newMark();
        console.debug = (text) => { if (String(text).includes('Feedback submitted')) throw new Error('broken on purpose'); };
        assert.match((await tap(kiosk, newMark(), { visitMark })).body.message, /^Your feedback is saved/);
        console.debug = debug;
        before(kiosk);
        for (let i = 0; i < 2; i++) savedFirst(await tap(kiosk, newMark(), { visitMark, ...change }), why);
        assert.deepEqual([kiosk.commits, kiosk.mails.length], [1, mails], why);
        Object.assign(kiosk.config.featureFlags, { thankYouEmailEnabled: true, badgeEmailEnabled: true });
    }
});

test('without the memory for a second tap the sign off is saved and answered like before', async (t) => {
    const kiosk = open(), mark = newMark();
    let broken = null;
    kiosk.onCommit = (answer) => { broken = t.mock.method(crypto, 'createHmac', () => { throw new Error('broken on purpose'); }); answer(); setImmediate(() => setImmediate(() => broken.mock.restore())); };
    const { status, body } = await tap(kiosk, mark);
    assert.ok(broken.mock.callCount() > 0, 'the fault was there');
    assert.deepEqual([status, body.success, counts(kiosk)], [200, true, [1, 1, 1]]);
    kiosk.onCommit = null;
    refused(await tap(kiosk, mark));
});

test('without a name or an email the mark is enough: one row, and the thank you page', async () => {
    for (const more of [{ name: '' }, { email: '' }, { name: '', email: '' }]) {
        const kiosk = open({ limit: 0, needsName: false }), mark = newMark();
        const first = await tap(kiosk, mark, more);
        assert.equal(first.status, 200, JSON.stringify(first.body));
        const again = await tap(kiosk, mark, more);
        assert.deepEqual([again.status, again.body.data?.visitorNumber, kiosk.commits], [200, 1, 1], JSON.stringify(more));
        assert.equal((await tap(kiosk, newMark(), more)).status, 200);
        assert.equal(kiosk.commits, 2, 'the next visitor with the same choices is saved');
    }
});

test('it is forgotten after 15 minutes, and 1000 are kept at most: then a second tap reads what it read before', async (t) => {
    const plain = setTimeout, ends = [];
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => (ms === 15 * 60 * 1000 ? { unref() { ends.push(work); } } : plain(work, ms, ...rest)));
    const kiosk = open(), mark = newMark();
    await tap(kiosk, mark);
    for (const end of ends.splice(0)) end();
    refused(await tap(kiosk, mark));

    const many = open({ limit: 0 }), openSignOffs = require('../../backend/features/feedback/openSignOffs'), oldest = newMark(), second = newMark();
    await tap(many, oldest);
    await tap(many, second);
    for (let i = 0; i < 999; i++) openSignOffs.keep({ name: 'V' + i }, newMark(), { feedbackId: 1000 + i });
    assert.equal((await tap(many, second)).status, 200);
    assert.equal(many.commits, 2, 'the newest 1000 are still known');
    await tap(many, oldest);
    assert.equal(many.commits, 3, 'the oldest one had to go');
    // an old end takes nothing newer with it: the same mark, saved again after staff deleted the first one
    many.records.clear();
    const old = ends.slice();
    await tap(many, oldest);
    assert.equal(many.commits, 4);
    for (const end of old) end();
    await tap(many, oldest);
    assert.equal(many.commits, 4);
});

test('a sign off that had to go before its 15 minutes leaves nothing behind that waits for their end', async (t) => {
    const plain = setTimeout, stop = clearTimeout, waiting = new Set();
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => { if (ms !== 15 * 60 * 1000) return plain(work, ms, ...rest); const timer = { unref() {} }; waiting.add(timer); return timer; });
    t.mock.method(global, 'clearTimeout', (timer) => (waiting.delete(timer) ? undefined : stop(timer)));
    open();
    const openSignOffs = require('../../backend/features/feedback/openSignOffs');
    for (let i = 0; i < 1500; i++) openSignOffs.keep({ name: 'V' + i }, newMark(), { feedbackId: 1000 + i });
    assert.equal(waiting.size, 1000);
});

test('the 15 minutes end while a second tap waits in the line of saves: it still gets the answer of the first one', async (t) => {
    const plain = setTimeout, ends = [];
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => (ms === 15 * 60 * 1000 ? { unref() { ends.push(work); } } : plain(work, ms, ...rest)));
    const kiosk = open({ limit: 0 }), mark = newMark();
    await tap(kiosk, mark);
    let commit;
    kiosk.onCommit = (answer) => { commit = answer; };
    const other = tap(kiosk, newMark(), { name: 'Lim', email: 'lim@example.com' });
    await settle(60);
    const again = tap(kiosk, mark);
    await settle(60);
    for (const end of ends) end();
    commit();
    await other;
    const { status, body } = await again;
    assert.deepEqual([status, body.data.visitorNumber, kiosk.commits], [200, 1, 2]);
});

test('a sign off with other words after one that could not be checked: its second tap gets its own answer', async () => {
    const kiosk = open({ limit: 0 }), mark = newMark(), other = { answers: { 2: 'something else' } };
    await loseCommit(kiosk, newMark());
    const second = await tap(kiosk, mark, other);
    assert.deepEqual([second.status, second.body.data.visitorNumber, kiosk.commits], [200, 2, 2]);
    kiosk.look = null; // MySQL answers no question about the first one any more
    const again = await tap(kiosk, mark, other);
    assert.deepEqual([again.status, again.body.data?.visitorNumber, kiosk.commits], [200, 2, 2]);
});

// ---- the visitor went Back and came to the last check again: a new mark there, and the mark of the visit stays ----

test('the same visit goes Back and submits again: it gets the thank you page of the first one, and nothing is saved twice', async () => {
    for (const limit of [1, 3, 0]) {
        const kiosk = open({ limit }), visitMark = newMark();
        const first = await tap(kiosk, newMark(), { visitMark }); // this answer never reached the tablet
        kiosk.before = 20; // others signed off meanwhile
        for (const again of [await tap(kiosk, newMark(), { visitMark }), await tap(kiosk, newMark(), { visitMark, name: ' Siti ' })]) {
            const same = { ...first.body.data, submittedAt: again.body.data.submittedAt, userName: again.body.data.userName };
            assert.deepEqual([again.status, again.body.data, same.visitorNumber, same.emailQueued], [200, same, 1, true], `limit ${limit}`);
        }
        assert.deepEqual([counts(kiosk), kiosk.table.length, kiosk.numbers.length], [[1, 1, 1], 1, 1], `limit ${limit}`);
    }
});

test('the same visit changed something after Back: it reads that the first one is saved and the change is not', async () => {
    assert.equal(SAVED_FIRST, 'Your sign off is saved already. If you changed something after that, the change is not saved. You are done and do not need to send it again.');
    assert.doesNotMatch(SAVED_FIRST + LIMIT, /tomorrow|try again/i);
    for (const limit of [1, 3, 0]) for (const more of [{ pledge: null }, { answers: { 1: '1', 2: 'the tree' } }, { answers: {} }]) {
        const kiosk = open({ limit }), visitMark = newMark(), other = kiosk.config.contentSettings.pledgePresets[1];
        await tap(kiosk, newMark(), { visitMark });
        const change = 'pledge' in more ? { pledge: other.text, pledgeTopic: other.topic } : more, mark = newMark();
        for (let i = 0; i < 2; i++) savedFirst(await tap(kiosk, mark, { visitMark, ...change }), JSON.stringify([limit, more]));
        assert.deepEqual([counts(kiosk), kiosk.table.length, kiosk.numbers.length], [[1, 1, 1], 1, 1], 'no second record, leaf, email or row');
        assert.equal((await tap(kiosk, newMark(), { visitMark })).status, 200, 'and with the words of the first one again it is thanked');
    }
});

test('somebody else who goes on with a page that was left open is no second tap, and neither is the same person who comes back', async () => {
    const kiosk = open(), visitMark = newMark();
    await tap(kiosk, newMark(), { visitMark });
    refused(await tap(kiosk, newMark(), { visitMark, name: 'Ali' })); // a family with one email
    refused(await tap(kiosk, newMark(), { visitMark: newMark() })); // the same person comes back later
    refused(await tap(kiosk, newMark()));
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
    assert.equal((await tap(kiosk, newMark(), { visitMark, name: 'Ali', email: 'ali@example.com' })).body.data.visitorNumber, 2);
    assert.equal((await tap(kiosk, newMark(), { visitMark, email: 'siti@rp.edu.sg' })).body.data.visitorNumber, 3, 'a corrected email gets its email');
    const free = open({ limit: 0 }), mark = newMark();
    await tap(free, newMark(), { visitMark: mark });
    for (const more of [{ visitMark: mark, name: 'Ali' }, { visitMark: newMark() }, {}]) assert.equal((await tap(free, newMark(), more)).status, 200);
    assert.deepEqual(counts(free), [4, 4, 4]);
});

// A tablet can be left while an answer is on its way. Who is thanked or told "saved already" must be the one who is saved, so
// when it is not sure that it is the same person, it is saved: staff can delete a record too many
test('without a name or an email only the same picture says that it is the same visitor: everybody else is saved', async () => {
    const other = { answers: { 1: '2' } }, one = { photo: 'one' };
    for (const who of [{ name: '', email: '' }, { name: 'Ali', email: '' }, { name: '' }]) for (const [first, then, reads] of [
        [{}, {}, 'saved'], [{}, other, 'saved'], [one, one, 'the first'], [one, { ...one, ...other }, 'told'],
        [one, { photo: 'two' }, 'saved'], [one, {}, 'saved'], [{}, one, 'saved'], [one, { ...one, name: 'Mei', email: '' }, 'saved'], [one, { ...one, name: 'Mei', email: 'mei@example.com' }, 'saved']
    ]) for (const again of ['Back', 'loaded again']) {
        const kiosk = open({ limit: 0, needsName: false }), visitMark = newMark(), why = JSON.stringify([who, first, then, again]);
        const send = ({ photo: content, ...given }, marks) => tap(kiosk, newMark(), { ...marks, theme: 'nature', ...who, ...given, ...(content ? { photoId: photo(kiosk, content), photoSkipped: false } : {}) });
        assert.equal((await send(first, { visitMark })).status, 200, why);
        const answer = await send(then, again === 'Back' ? { visitMark } : { visitMark: newMark(), visitBefore: visitMark });
        if (reads === 'told') savedFirst(answer, why); else assert.deepEqual([answer.status, answer.body.data?.visitorNumber], [200, reads === 'saved' ? 2 : 1], why);
        assert.deepEqual(counts(kiosk).slice(0, 1), [reads === 'saved' ? 2 : 1], why);
    }
});

test('a name or an email that is missing at one of the two is somebody else', async () => {
    for (const [first, then] of [[{ email: '' }, {}], [{}, { email: '' }], [{ name: '' }, {}], [{}, { name: '' }]]) {
        const kiosk = open({ limit: 0, needsName: false }), visitMark = newMark();
        await tap(kiosk, newMark(), { visitMark, ...first });
        assert.deepEqual([(await tap(kiosk, newMark(), { visitMark, ...then })).status, kiosk.commits], [200, 2], JSON.stringify([first, then]));
    }
});

test('the page only thanks with the name that is saved: the same name in another spelling is a change', async () => {
    const kiosk = open({ limit: 0 }), visitMark = newMark();
    await tap(kiosk, newMark(), { visitMark, name: 'siti tan' });
    for (const more of [{ name: 'Siti Tan' }, { name: 'siti tan', email: 'SITI@example.com' }]) savedFirst(await tap(kiosk, newMark(), { visitMark, ...more }), JSON.stringify(more));
    assert.equal((await tap(kiosk, newMark(), { visitMark, name: 'siti tan' })).body.data.userName, 'siti tan');
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
    // also when nobody could check the first one, and the page has no mark of the visit
    for (const marks of [{ visitMark: newMark() }, {}]) {
        const lost = open({ limit: 0 });
        await loseCommit(lost, newMark(), { ...marks, name: 'siti tan' });
        savedFirst(await tap(lost, newMark(), { ...marks, name: 'Siti Tan' }));
        assert.equal((await tap(lost, newMark(), { ...marks, name: 'siti tan' })).status, 200);
        assert.equal(lost.commits, 1);
    }
});

test('a page that was loaded again: the mark from before only finds the sign off, and the number of the visitor never sees it', async () => {
    for (const limit of [1, 2, 0]) {
        const kiosk = open({ limit }), visitBefore = newMark(), more = () => ({ visitMark: newMark(), visitBefore }), visits = () => kiosk.numbers.map(({ visit }) => visit.split('-')[1]);
        await tap(kiosk, newMark(), { visitMark: visitBefore });
        assert.deepEqual([(await tap(kiosk, newMark(), more())).status, (await tap(kiosk, newMark(), more())).body.data?.visitorNumber], [200, 1], `limit ${limit}`);
        savedFirst(await tap(kiosk, newMark(), { ...more(), answers: { 1: '1' } }));
        assert.deepEqual([counts(kiosk), visits()], [[1, 1, 1], ['1']], `limit ${limit}`);
        // the next visitor on this page has the same first name
        assert.equal((await tap(kiosk, newMark(), { ...more(), email: 'siti.lim@example.com' })).body.data?.visitorNumber, 2, `limit ${limit}`);
        assert.match(visits()[1], /^2/);
    }
    for (const odd of ['x', 'A'.repeat(32), 7]) {
        const kiosk = open({ limit: 0 });
        for (let i = 0; i < 2; i++) assert.equal((await tap(kiosk, newMark(), { visitMark: newMark(), visitBefore: odd })).status, 200);
        assert.equal(kiosk.commits, 2, 'an odd mark counts as none');
    }
});

// the page saves the raw photo again at every tap, under a new name
function photo(kiosk, content) {
    const name = `siti_${crypto.randomBytes(6).toString('hex')}.png`;
    fs.mkdirSync(path.join(kiosk.uploads, 'photos'), { recursive: true });
    fs.writeFileSync(path.join(kiosk.uploads, 'photos', name), content);
    return name;
}
test('another picture or another frame after Back is a change, and the same picture under a new name is none', async () => {
    const looks = { captureMode: 'photo', selectedFaceAccessory: 'none', beautyFilterStrength: 'medium' };
    for (const [content, change, same] of [['one', {}, true], ['two', {}, false], ['one', { theme: 'ocean' }, false], ['one', { selectedFaceAccessory: 'cap' }, false], ['one', { beautyFilterStrength: 'off' }, false], ['one', { captureMode: 'boomerang' }, false], ['gone', {}, false]]) {
        const kiosk = open(), visitMark = newMark(), send = (photoId, more = {}) => tap(kiosk, newMark(), { visitMark, theme: 'nature', photoSkipped: false, photoId, ...looks, ...more });
        const first = photo(kiosk, 'one');
        assert.equal((await send(first)).status, 200);
        if (content === 'gone') fs.rmSync(path.join(kiosk.uploads, 'photos', first)); // a picture that cannot be read shows nothing
        const again = await send(photo(kiosk, content === 'gone' ? 'one' : content), change);
        if (same) assert.deepEqual([again.status, again.body.data.visitorNumber], [200, 1]); else savedFirst(again, JSON.stringify([content, change]));
        assert.deepEqual(counts(kiosk), [1, 1, 1]);
    }
});

// the raw photo of both taps was left out (photoOwner.js), so nothing says that the framed one is of the same picture
test('without the raw photo nothing shows that the picture is the same', async () => {
    const kiosk = open(), visitMark = newMark(), framed = () => {
        const name = photo(kiosk, 'one');
        fs.mkdirSync(path.join(kiosk.uploads, 'processed'), { recursive: true });
        fs.renameSync(path.join(kiosk.uploads, 'photos', name), path.join(kiosk.uploads, 'processed', name));
        return { visitMark, theme: 'nature', photoSkipped: false, processedPhotoId: name };
    };
    assert.equal((await tap(kiosk, newMark(), framed())).status, 200);
    savedFirst(await tap(kiosk, newMark(), framed()));
    assert.deepEqual(counts(kiosk), [1, 1, 1]);
});

test('the same visit: staff deleted the first one, the record cannot be read, or 15 minutes are over', async (t) => {
    const deleted = open(), visitMark = newMark();
    await tap(deleted, newMark(), { visitMark });
    deleted.records.clear();
    assert.equal((await tap(deleted, newMark(), { visitMark, answers: { 1: '2' } })).status, 200, 'it is saved now');
    assert.deepEqual(counts(deleted), [2, 2, 2]);
    savedFirst(await tap(deleted, newMark(), { visitMark })); // from now on the new one is the first

    const unread = open();
    await tap(unread, newMark(), { visitMark });
    unread.unreadable = true;
    for (const more of [{}, { answers: { 1: '2' } }]) assert.match((await tap(unread, newMark(), { visitMark, ...more })).body.message, /^The kiosk could not check whether your feedback was saved/);
    assert.deepEqual(counts(unread), [1, 1, 1]);

    const plain = setTimeout, ends = [];
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => (ms === 15 * 60 * 1000 ? { unref() { ends.push(work); } } : plain(work, ms, ...rest)));
    const late = open();
    await tap(late, newMark(), { visitMark });
    for (const end of ends) end();
    refused(await tap(late, newMark(), { visitMark }));
});

test('the same visit submits again while its first one is still being saved: one record, and it is told', async () => {
    const kiosk = open({ limit: 0 }), visitMark = newMark();
    let commit;
    kiosk.onCommit = (answer) => { commit = answer; };
    const first = tap(kiosk, newMark(), { visitMark });
    await settle(60);
    const second = tap(kiosk, newMark(), { visitMark });
    await settle(60);
    commit();
    assert.equal((await first).status, 200);
    savedFirst(await second); // nothing was compared, so it reads what is true for both
    assert.deepEqual([counts(kiosk), kiosk.table.length], [[1, 1, 1], 1]);
});

test('nobody could check the first one, and the visitor goes Back and changes it: once it is found saved, the visitor is told, and the first one gets its email', async () => {
    for (const limit of [1, 0]) {
        const kiosk = open({ limit }), visitMark = newMark(), [one, two] = kiosk.config.contentSettings.pledgePresets, change = { pledge: two.text, pledgeTopic: two.topic };
        await loseCommit(kiosk, newMark(), { visitMark });
        for (let i = 0; i < 2; i++) savedFirst(await tap(kiosk, newMark(), { visitMark, ...change }), `limit ${limit}`);
        assert.deepEqual([counts(kiosk), kiosk.table.map(([, id, email]) => [id, email])], [[1, 1, 1], [[[...kiosk.records.keys()][0], 'sent']]]);
        const [mail] = kiosk.mails, holds = ({ text }) => JSON.stringify([mail.text, mail.html]).includes(text);
        assert.deepEqual([mail.to, holds(one), holds(two)], [EMAIL, true, false], 'it is the email of what is saved, not of the change');
        assert.equal((await tap(kiosk, newMark(), { visitMark })).status, 200, 'the same words get the thank you page');
        assert.deepEqual(counts(kiosk), [1, 1, 1], 'and the email goes out once');
        if (limit) refused(await tap(kiosk, newMark(), { visitMark: newMark(), ...change })); else assert.equal((await tap(kiosk, newMark(), { visitMark: newMark(), ...change })).status, 200);
    }
});

test('the email of a first try that is made from its record: staff cannot send it meanwhile, and one that cannot be made is told', async () => {
    const change = { answers: { 1: '1' } }, start = async () => {
        const kiosk = open(), visitMark = newMark();
        await loseCommit(kiosk, newMark(), { visitMark });
        const [id] = kiosk.records.keys(), press = () => request(kiosk, 'POST', `/api/feedback/feedback/${id}/retry-email`, { body: {}, session: { user: { id: 1, username: 'staff', role: 'IT_staff' } } });
        return { kiosk, press, tell: async () => savedFirst(await tap(kiosk, newMark(), { visitMark, ...change })) };
    };
    for (const fails of [true, false]) {
        const { kiosk, press, tell } = await start();
        let end;
        kiosk.mailing = () => new Promise((resolve, reject) => { end = fails ? () => reject(new Error('421 busy')) : resolve; });
        await tell();
        assert.deepEqual([(await press()).status, kiosk.mails.length, kiosk.table[0][2]], [409, 1, 'queued'], 'it is on its way, and the row of the first one says so');
        kiosk.mailing = null;
        end();
        await settle(60);
        assert.deepEqual([kiosk.table[0][2], kiosk.queries.some(({ sql, params }) => /^UPDATE feedback SET email_sent = 1/.test(sql) && params[0] === kiosk.table[0][1])], [fails ? 'failed' : 'sent', !fails]);
        assert.deepEqual([(await press()).status, kiosk.mails.length], fails ? [200, 2] : [409, 1]);
    }
    const { kiosk, press, tell } = await start(), { answer } = kiosk;
    kiosk.answer = (sql, params) => (/SELECT f\.\*, u\.name/.test(sql) ? Object.assign(new Error('gone'), { code: 'ECONNRESET' }) : answer(sql, params));
    await tell();
    assert.deepEqual([kiosk.mails.length, kiosk.table[0][2]], [0, 'failed']);
    kiosk.answer = answer;
    assert.deepEqual([(await press()).status, kiosk.mails.length], [200, 1], 'staff can send it');
});

test('the emails are switched off while the first one is on its way, and something is changed: the row still says what was promised', async () => {
    const kiosk = open(), visitMark = newMark(), { featureFlags } = kiosk.config;
    let end;
    kiosk.mailing = () => new Promise((resolve) => { end = resolve; });
    await tap(kiosk, newMark(), { visitMark });
    Object.assign(featureFlags, { thankYouEmailEnabled: false, badgeEmailEnabled: false });
    savedFirst(await tap(kiosk, newMark(), { visitMark, answers: { 1: '1' } }));
    assert.equal(kiosk.table[0][2], 'queued');
    Object.assign(featureFlags, { thankYouEmailEnabled: true, badgeEmailEnabled: true });
    end();
    await settle(60);
    assert.deepEqual([kiosk.table[0][2], kiosk.mails.length], ['sent', 1]);
});

test('with an email and a name: while the first one is not known, other words of another visit are not saved either', async () => {
    const kiosk = open({ limit: 0 });
    await loseCommit(kiosk, newMark(), { visitMark: newMark() });
    Object.assign(kiosk, { away: true, look: () => new Error('connect ECONNREFUSED') });
    assert.match((await tap(kiosk, newMark(), { visitMark: newMark(), answers: { 1: '1' } })).body.message, /could not check/);
    assert.equal(kiosk.commits, 1);
});

test('one email for a family, no names and no photo, and nobody could check the first one: other answers are of somebody else and are saved', async () => {
    for (const found of [true, false]) {
        const kiosk = open({ limit: 0, needsName: false }), visitMark = newMark(), more = { visitMark, name: '' };
        await loseCommit(kiosk, newMark(), more);
        if (!found) Object.assign(kiosk, { away: true, look: () => new Error('connect ECONNREFUSED') });
        const answer = await tap(kiosk, newMark(), { ...more, answers: { 1: '1' } });
        assert.deepEqual([answer.status, kiosk.commits], [200, 2], found ? 'the first one is found saved' : 'it is still not known');
    }
});

test('a visit leaves nothing behind when its entry goes', () => {
    open({ limit: 0 });
    const openSignOffs = require('../../backend/features/feedback/openSignOffs'), from = [], visitor = (i) => ({ name: 'V' + i, email: `v${i}@example.com` });
    for (let i = 0; i < 1001; i++) { from.push({ visitMark: newMark() }); openSignOffs.keep(visitor(i), newMark(), { feedbackId: 1000 + i }, from[i]); }
    const known = (i) => Boolean(openSignOffs.firstTry(visitor(i), null, newMark(), from[i]));
    assert.deepEqual([known(0), known(1), known(1000)], [false, true, true]);
    // somebody else went on with the page of the first one: the end of the first entry leaves the newer one
    from[1000] = from[1];
    openSignOffs.keep(visitor(1000), newMark(), { feedbackId: 3000 }, from[1]);
    openSignOffs.keep(visitor(2000), newMark(), { feedbackId: 3001 }, { visitMark: newMark() });
    assert.deepEqual([known(1), known(1000)], [false, true]);
});

test('the marks are written nowhere, and the recorder does not matter', async () => {
    for (const tracing of [false, true]) {
        const kiosk = open({ tracing }), mark = newMark(), visitMark = newMark(), answers = [], rows = [];
        said.length = 0;
        for (let i = 0; i < 2; i++) answers.push(await tap(kiosk, mark, { visitMark }));
        rows.push(...kiosk.numbers);
        assert.deepEqual([answers.map(({ status }) => status), counts(kiosk), rows.length], [[200, 200], [1, 1, 1], tracing ? 1 : 0]);
        // a form that is refused is answered with what is wrong with it
        answers.push(await tap(kiosk, newMark(), { visitMark, name: 'x'.repeat(5000) }));
        assert.equal(answers[2].status, 400);
        const written = JSON.stringify([said, answers.map(({ body }) => body), rows, kiosk.queries, kiosk.mails.map(({ subject, text, html }) => [subject, text, html]), [...kiosk.metadata.values()]]);
        assert.ok(written.includes('Siti') && !written.includes(mark) && !written.includes(visitMark));
        assert.ok(!/signOffMark|visitMark/.test(written));
    }
});

test('a normal sign off asks MySQL nothing more than before', async () => {
    const kiosk = open(), mark = newMark();
    await tap(kiosk, mark);
    assert.equal(kiosk.reads, 0);
    const before = kiosk.queries.length;
    await tap(kiosk, mark);
    assert.deepEqual([kiosk.reads, kiosk.queries.slice(before).filter(({ sql }) => /^(INSERT|UPDATE|DELETE)/.test(sql))], [1, []]);
});
// <Jun Kai end>
