// Owner: Role 3, Jun Kai.
// Unit tests for the limit on visitor emails through the real sign off route and the real backend/core/db.js
// (helpers/kioskRoutes.js: no server, no database and no real mail). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { detectLogs } = require('../../backend/features/aiops/detectors');
const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const COUNT = /^\s*SELECT COUNT\(\*\) AS n FROM feedback\s+WHERE created_at/;

// one sign off on a kiosk whose sign offs of the last 24 hours say that so many emails went out
async function signOff(alreadySent, mailServerFails) {
    const kiosk = create({ answer: (sql) => (COUNT.test(sql) ? [{ n: alreadySent }] : undefined) });
    test.after(() => kiosk.remove());
    if (mailServerFails) kiosk.mails.push = () => { throw new Error('Connection timed out'); };
    const capture = require('../../backend/core/log').captureEvents('unit', { dir: kiosk.folder });
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
    await settle();
    capture.stop();
    return {
        events: fs.readFileSync(capture.file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
        heldBack: require('../../backend/features/email/heldBack').lastDay({ files: [capture.file] }),
        answer, saved: savedFeedback(kiosk).length, mails: kiosk.mails.length,
        counts: kiosk.queries.filter((query) => COUNT.test(query.sql)).length,
        marked: kiosk.queries.filter((query) => /^UPDATE feedback SET email_sent = 1/.test(query.sql)).length
    };
}

test('the 450th visitor gets the email, and after that a sign off is saved as always but sends none', async () => {
    const last = await signOff(449);
    assert.equal(last.answer.status, 200);
    assert.deepEqual([last.saved, last.counts, last.mails, last.marked], [1, 1, 1, 1], 'saved, counted, sent and marked as sent');
    const over = await signOff(450);
    assert.deepEqual([over.answer.status, over.answer.body.success], [200, true]);
    assert.deepEqual([over.saved, over.counts, over.mails, over.marked], [1, 1, 0, 0], 'saved and counted, but not sent and not marked');
});

test('an email that the limit stopped is kept as a warning, so a busy day opens no incident about server errors', async () => {
    const { events: [held, stopped, ...more], heldBack } = await signOff(450);
    assert.deepEqual([held.level, held.message], ['info', '[visitor email held back] the daily limit of the kiosk'], 'the line the Email page counts');
    assert.deepEqual([heldBack.known, heldBack.n, heldBack.lastAt, heldBack.reasons], [true, 1, held.at, { limit: 1, share: 0 }]);
    assert.match(stopped.message, /^❌ Thank-you email failed: The kiosk reached its own limit for visitor emails/, 'the line of the sign off route');
    assert.equal(stopped.level, 'warn');
    assert.deepEqual(more, []);
    const failed = (await signOff(0, true)).events;
    assert.deepEqual(failed.map((event) => event.level), failed.map(() => 'error'), 'an email that really failed stays an error');
    assert.ok(failed.some((event) => event.message === '❌ Thank-you email failed: Connection timed out'));

    const now = Date.parse('2026-12-23T10:00:00Z');
    const found = (event) => detectLogs({
        events: Array.from({ length: 100 }, (_, i) => ({ ...event, at: new Date(now - i * 2000).toISOString() })), now, sensitivity: 3, known: [], historyHours: 100
    }).anomalies.map(({ kind, severity }) => [kind, severity]);
    assert.deepEqual(found(stopped), [['new', 'info']], '100 stopped emails in 5 minutes: one low note about a new warning');
    assert.deepEqual(found(held), [], 'and none about the lines for the Email page');
    assert.deepEqual(found(failed.at(-1))[0], ['burst', 'critical'], '100 failed emails in 5 minutes');
});

// a kiosk with these names of tablets, where dev-tablet-1 reported from 192.168.50.20
function kioskWithHalf(names) {
    const kiosk = create({ answer: (sql, params) => {
        if (/FROM device_heartbeats/.test(sql)) return params.includes('dev-tablet-1') ? [{ ip: '192.168.50.20' }] : [];
        return COUNT.test(sql) ? [{ n: 0 }] : undefined;
    } });
    test.after(() => kiosk.remove());
    fs.writeFileSync(path.join(kiosk.folder, 'data', 'tablet-names.json'), JSON.stringify({ names }));
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const { watch } = require('../../backend/core/requestAddress');
    const { send } = require('../../backend/features/email/visitorLimit');
    // the first 200 emails of an address, straight through the limit: the form takes 120 sign offs in 10 minutes
    const before = (address) => Promise.all(Array.from({ length: 200 }, () => new Promise((resolve) => {
        watch({ method: 'POST', path: '/submit-feedback', socket: { remoteAddress: address } }, {}, () => resolve(send(async () => ({ success: true }))));
    })));
    const from = async (ip, count, url = '/api/feedback/submit-feedback') => {
        const already = kiosk.mails.length;
        const answers = [];
        for (let n = 0; n < count; n++) {
            const userData = { name: 'Ann', email: `ann${n}@example.com`, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
            answers.push((await request(kiosk, 'POST', url, { ip, body: { userData } })).status);
            await settle();
        }
        return [answers.filter((status) => status === 200).length, kiosk.mails.length - already];
    };
    return { kiosk, before, from };
}

test('one phone gets half of the emails through the sign off route, and every sign off is saved', async () => {
    const { kiosk, before, from } = kioskWithHalf({ 'dev-tablet-1': 'Tablet 1' });
    await before('192.168.50.77');
    assert.deepEqual(await from('192.168.50.77', 5), [5, 5]);
    assert.deepEqual(await from('192.168.50.77', 15, '/api/feedback/Submit-Feedback/'), [15, 15], 'another way to write the address of the form');
    const capture = require('../../backend/core/log').captureEvents('unit', { dir: kiosk.folder });
    assert.deepEqual(await from('192.168.50.77', 15), [15, 5]);
    capture.stop();
    const levels = fs.readFileSync(capture.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).level);
    assert.deepEqual([levels.length, levels.filter((level) => level === 'error')], [20, []], 'two lines for each held back email, and no server error');
    assert.equal(savedFeedback(kiosk).length, 35);
});

test('a tablet gets more than half through the sign off route once it has a name', async () => {
    for (const [names, emails] of [[{}, 25], [{ 'dev-tablet-1': 'Tablet 1' }, 30]]) {
        const { before, from } = kioskWithHalf(names);
        await before('192.168.50.20');
        assert.deepEqual(await from('192.168.50.20', 30), [30, emails]);
    }
});

test('both servers keep the address of a sign off after they read its body and before the sign off route', () => {
    for (const file of ['server.js', 'kioskServer.js']) {
        const text = fs.readFileSync(path.join(__dirname, '../../backend', file), 'utf8');
        const places = ["/core/bodyLimit').apply(app);", "/core/requestAddress').watch);", "\napp.use('/api/feedback', feedbackRoutes);"].map((line) => text.replaceAll('\r', '').indexOf(line));
        assert.ok(places[0] > 0 && places[0] < places[1] && places[1] < places[2], `${file}: ${places}`);
    }
});

test('a real error is never kept as a warning because it holds the text of the limit', () => {
    const { STOPPED } = require('../../backend/features/email/visitorLimit');
    const kiosk = create({});
    test.after(() => kiosk.remove());
    const capture = require('../../backend/core/log').captureEvents('unit', { dir: kiosk.folder });
    for (const parts of [[STOPPED], [new Error(STOPPED)], ['Sending failed:', new Error(STOPPED)], [`${STOPPED}, and the disk is full`], [[STOPPED]], [{ error: STOPPED }]]) console.error(...parts);
    capture.stop();
    const levels = fs.readFileSync(capture.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).level);
    assert.deepEqual(levels, ['warn', 'error', 'error', 'error', 'error', 'error']);
});
// <Jun Kai end>
