// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A MySQL that takes a question and never answers it (it hangs, or it cannot write). Sign offs are saved one at a time, so
// one that waits without an end keeps everybody behind it waiting too. The real routes, the real driver, and the MySQL in
// memory of helpers/memoryMysql.js. The times of the kiosk itself are tested in commitUnknown.test.js.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { memoryMysql } = require('./helpers/memoryMysql');

const kiosks = [];
after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// mute: the statement that gets no answer, times: how often; tells: gives a held answer later; hangs: the connections with a
// statement that MySQL is still busy with; slow(text): the answer comes so many ms later; users: the rows of the visitors; saved: whether the row of a sign
// off is there ('locked': MySQL has not ended its COMMIT yet); asked: every statement
function open(limits = {}) {
    const mysql = { mute: null, times: Infinity, tells: [], hangs: new Set(), asked: [], users: [], saved: true };
    const kiosk = create({ mysql: memoryMysql((sql, tell, id) => {
        const text = sql.replace(/\s+/g, ' ').trim();
        mysql.asked.push(text);
        if (mysql.mute?.test(text) && mysql.times-- > 0) { mysql.tells.push(tell); mysql.hangs.add(id); return 'silent'; }
        const ms = mysql.slow?.(text);
        if (ms) { setTimeout(() => tell(mysql.rows(text)), ms); return 'silent'; }
        return mysql.rows(text);
    }) });
    mysql.rows = (text) => {
        if (/^SELECT metadata FROM feedback/.test(text)) { // the question how a COMMIT ended
            if (mysql.saved === 'locked') return { code: 3572, message: 'could not be acquired immediately and NOWAIT is set' };
            const insert = mysql.asked.findLast((asked) => asked.startsWith('INSERT INTO feedback ('));
            return mysql.saved ? [{ metadata: JSON.stringify({ saveId: insert.match(/saveId[^a-z0-9]+([a-z0-9-]+)/)[1] }) }] : [];
        }
        if (/^SELECT email_sent, photo_path/.test(text)) return [{ email_sent: 0, photo_path: null, processed_photo_path: null }]; // the record before the email of a second tap
        if (/PROCESSLIST/.test(text)) return [...mysql.hangs].filter((id) => text.match(/IN \((.*)\)/)[1].split(', ').includes(String(id))).map((id) => ({ id }));
        if (/question_type FROM questions/.test(text)) return [{ id: 2, question_type: 'text' }];
        if (/COUNT\(/.test(text)) return [{ n: 3, count: 0 }];
        if (/FROM users/.test(text)) return mysql.users;
        return /^(SELECT|SHOW)/i.test(text) ? [] : null;
    };
    kiosks.push(kiosk);
    Object.assign(require('../../backend/core/answerLimit').LIMITS, { answerMs: 80, gateMs: 80, commitMs: 80, otherCommitMs: 60000, ...limits });
    let n = 0;
    kiosk.mysql = mysql;
    kiosk.signOff = async (who = n++) => {
        const from = performance.now();
        const [preset] = kiosk.config.contentSettings.pledgePresets;
        const userData = { name: 'Siti', email: `siti${who}@example.com`, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, answers: { 2: 'Good' } };
        const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
        return { ...answer, ms: performance.now() - from };
    };
    kiosk.count = (what) => mysql.asked.filter((text) => what.test(text)).length;
    return kiosk;
}
const COMMIT = /^COMMIT/i;
const GATE = /^INSERT INTO visitor_save_gate/;

test('no answer to one question of a sign off: this visitor is told to try again, nothing is committed, and the next one is saved', async () => {
    for (const [name, mute] of [
        ['the visitors with this email', /^SELECT id, name, email_encrypted/],
        ['how often this visitor was here today', /^SELECT COUNT.* FROM feedback WHERE user_id IN/],
        ['the start of the transaction', /^START TRANSACTION/],
        ['the visitor', /^SELECT \* FROM users/],
        ['the new visitor', /^INSERT INTO users/],
        ['the sign off', /^INSERT INTO feedback \(/],
        ['an answer', /^INSERT INTO feedback_answers/]
    ]) {
        const kiosk = open();
        const users = name.startsWith('how often') ? [{ id: 9, name: 'Siti', email_encrypted: kiosk.auth.encryptEmail('siti0@example.com'), visit_count: 1 }] : [];
        Object.assign(kiosk.mysql, { mute, times: 1, users });
        const { status, text, hung } = await kiosk.signOff();
        assert.deepEqual([hung, status, kiosk.count(COMMIT), kiosk.mysql.tells.length], [undefined, 500, 0, 1], name + ' ' + text);
        assert.match(text, /could not be submitted/, name);
        // the answer comes after all: nothing more is sent on that connection, or a sign off that was told "try again" is saved
        try { kiosk.mysql.tells[0](name === 'the start of the transaction' ? null : []); } catch { /* the connection is closed */ }
        await settle();
        assert.equal(kiosk.count(COMMIT), 0, name);
        assert.equal((await kiosk.signOff()).status, 200, name);
        await settle();
        assert.deepEqual([kiosk.count(COMMIT), kiosk.mails.length], [1, 1], name);
    }
});

test('no answer to what a sign off can do without: it is saved', async () => {
    for (const [name, mute, number] of [
        ['the row of the gate', GATE, 1],
        ['whether a delete runs', /^SELECT 1 FROM visitor_save_gate/, 1],
        ['the count for the visitor number', /^SELECT .*COUNT\(.*deleted_record_counts/, null]
    ]) {
        const kiosk = open();
        Object.assign(kiosk.mysql, { mute, times: 1 });
        const { status, body, text } = await kiosk.signOff();
        assert.deepEqual([status, body.data?.visitorNumber, kiosk.count(COMMIT), kiosk.mysql.tells.length], [200, number, 1, 1], name + ' ' + text);
    }
});

test('no answer to the COMMIT: the server looks, thanks the visitor whose row is there and tells the other one to try again', async () => {
    for (const saved of [true, false]) {
        const kiosk = open();
        Object.assign(kiosk.mysql, { mute: COMMIT, times: 1, saved });
        const first = await kiosk.signOff();
        assert.deepEqual([first.status, kiosk.count(/^SELECT metadata FROM feedback/)], [saved ? 200 : 500, 1], first.text);
        assert.equal((await kiosk.signOff()).status, 200);
        await settle();
        assert.equal(kiosk.mails.length, saved ? 2 : 1);
    }
});

test('the gate gives no answer: while that question hangs in MySQL nobody else asks it, so only one visitor waits', async () => {
    const kiosk = open({ gateMs: 500 });
    kiosk.mysql.mute = GATE;
    const taps = [];
    for (let i = 0; i < 5; i++) taps.push(await kiosk.signOff());
    assert.deepEqual(taps.map((tap) => tap.status), [200, 200, 200, 200, 200]);
    assert.ok(taps[0].ms >= 500 && taps.slice(1).every((tap) => tap.ms < 500), taps.map((tap) => Math.round(tap.ms)).join(' '));
    assert.equal(kiosk.count(GATE), 1);
    assert.match(kiosk.mysql.asked.findLast((text) => /PROCESSLIST/.test(text)), new RegExp(`COMMAND = 'Query' AND ID IN \\(0, ${[...kiosk.mysql.hangs]}\\)$`), 'only the closed connection counts, while a statement runs on it, and no other work that takes long');
    kiosk.mysql.mute = null;
    kiosk.mysql.hangs.clear(); // MySQL can write again
    const before = kiosk.count(/PROCESSLIST/);
    for (let i = 0; i < 3; i++) await kiosk.signOff();
    assert.deepEqual([kiosk.count(GATE), kiosk.count(/PROCESSLIST/) - before], [3, 1], 'the first of these three hears that nothing hangs, and the two after it ask the gate again');
});

test('saves whose row of the gate cannot be taken out do not use up the three connections of the gate', async () => {
    const kiosk = open({ otherCommitMs: 80 });
    Object.assign(kiosk.mysql, { mute: /^DELETE FROM visitor_save_gate/, times: 3 });
    for (let i = 0; i < 3; i++) { await kiosk.signOff(); kiosk.mysql.hangs.clear(); }
    await wait(300);
    assert.equal(kiosk.mysql.tells.length, 3);
    assert.equal(await require('../../backend/features/archive/saveGate').deleteStep(async (checkpoint) => { await checkpoint(); return 'deleted'; }), 'deleted');
});

test('a visitor number without its table: the count that is asked instead has a limit too', async () => {
    const kiosk = open();
    const rows = kiosk.mysql.rows;
    kiosk.mysql.rows = (text) => (/deleted_record_counts/.test(text) ? { code: 1146, message: 'no such table' } : rows(text));
    kiosk.mysql.mute = /^SELECT COUNT.* AS count FROM feedback/;
    const { status, body, hung } = await kiosk.signOff();
    assert.deepEqual([hung, status, body.data.visitorNumber, kiosk.mysql.tells.length], [undefined, 200, null, 2]);
});

test('no answer to the ROLLBACK after a write or a COMMIT that MySQL refused: the visitor is told so, and the next one is saved', async () => {
    for (const refused of ['INSERT INTO feedback (', 'COMMIT']) {
        const kiosk = open();
        const rows = kiosk.mysql.rows;
        kiosk.mysql.rows = (text) => (text.startsWith(refused) ? { code: 1180, message: 'Got error 28' } : rows(text));
        kiosk.mysql.mute = /^ROLLBACK/;
        const { status, hung, text } = await kiosk.signOff();
        assert.deepEqual([status, hung], [500, undefined], refused);
        assert.match(text, /could not be submitted/);
        Object.assign(kiosk.mysql, { mute: null, rows });
        assert.equal((await kiosk.signOff()).status, 200, refused);
    }
});

test('a COMMIT that hangs longer than the 15 minutes of looking: the same sign off, sent again, is still not saved twice', async () => {
    const kiosk = open();
    require('../../backend/core/commitCheck').LIMITS.later.forMs = 100;
    Object.assign(kiosk.mysql, { mute: COMMIT, times: 1, saved: 'locked' });
    assert.match((await kiosk.signOff('a')).text, /could not check/);
    await wait(600);
    Object.assign(kiosk.mysql, { mute: /^SELECT metadata/, times: 1 }); // and one of its questions gets no answer
    const asked = kiosk.count(/^SELECT metadata/);
    while (kiosk.count(/^SELECT metadata/) < asked + 4) await wait(5);
    assert.match((await kiosk.signOff('a')).text, /could not check/);
    assert.equal(kiosk.count(/^INSERT INTO feedback \(/), 1);
    kiosk.mysql.saved = true;
    assert.equal((await kiosk.signOff('a')).status, 200);
    await settle();
    assert.deepEqual([kiosk.count(/^INSERT INTO feedback \(/), kiosk.mails.length], [1, 1]);
    // a MySQL that cannot be asked at all: then the looking ends, and the next tap is a sign off of its own
    Object.assign(kiosk.mysql, { mute: COMMIT, times: 1, saved: 'locked' });
    await kiosk.signOff('b');
    Object.assign(kiosk.mysql, { mute: /^SELECT metadata/, times: Infinity });
    await wait(900);
    kiosk.mysql.mute = null;
    assert.equal((await kiosk.signOff('b')).status, 200);
    assert.equal(kiosk.count(/^INSERT INTO feedback \(/), 3);
});

test('no answer when a second tap reads its record: the visitor is thanked at once, and after the limit no email goes out any more', async () => {
    const kiosk = open();
    Object.assign(kiosk.mysql, { mute: COMMIT, times: 1, saved: 'locked' });
    assert.match((await kiosk.signOff('a')).text, /could not check/);
    Object.assign(kiosk.mysql, { mute: /^SELECT email_sent, photo_path/, times: 1, saved: true });
    assert.equal((await kiosk.signOff('a')).status, 200);
    await wait(300);
    try { kiosk.mysql.tells.at(-1)([{ email_sent: 0, photo_path: null, processed_photo_path: null }]); } catch { /* the connection is closed */ }
    await settle();
    assert.deepEqual([kiosk.count(/^SELECT email_sent, photo_path/), kiosk.mails.length], [1, 0]);
    assert.equal((await kiosk.signOff('b')).status, 200);
    await settle();
    assert.equal(kiosk.mails.length, 1);
});

test('the count of visitors on the thank you page waits as long as before: nobody stands behind it', async () => {
    const kiosk = open();
    kiosk.mysql.slow = (text) => (/COUNT\(/.test(text) ? 300 : 0);
    const { body } = await request(kiosk, 'GET', '/api/feedback/visitor-count');
    assert.deepEqual([body.success, body.nextVisitorNumber], [true, 1]);
});

test('ten COMMITs hang in MySQL: the next sign off sends nothing and is not saved, until MySQL has ended one of them', async () => {
    const kiosk = open({ commitMs: 20 });
    Object.assign(kiosk.mysql, { mute: COMMIT, saved: 'locked' });
    const taps = [];
    for (let i = 0; i < 11; i++) taps.push((await kiosk.signOff()).text);
    assert.deepEqual(taps.map((text) => (/could not check/.test(text) ? 'not known' : /Please try again/.test(text) ? 'not saved' : text)), [...Array(10).fill('not known'), 'not saved']);
    assert.deepEqual([kiosk.count(COMMIT), kiosk.count(/^START TRANSACTION/)], [10, 10]);
    kiosk.mysql.mute = null;
    kiosk.mysql.hangs.delete([...kiosk.mysql.hangs][3]);
    assert.equal((await kiosk.signOff()).status, 200);
});

test('ten statements hang behind a lock: nothing more is sent, so MySQL keeps connections for everybody else', async () => {
    const kiosk = open({ answerMs: 30 });
    kiosk.mysql.mute = /^INSERT INTO users/;
    for (let i = 0; i < 14; i++) assert.match((await kiosk.signOff()).text, /Please try again/);
    assert.equal(kiosk.mysql.tells.length, 10);
});

test('MySQL does not say how many statements hang: a refusal stops nobody and is told once, and without an answer no COMMIT is sent', async (t) => {
    const kiosk = open();
    Object.assign(kiosk.mysql, { mute: COMMIT, times: 1 });
    await kiosk.signOff();
    const rows = kiosk.mysql.rows;
    kiosk.mysql.rows = (text) => (/PROCESSLIST/.test(text) ? { code: 1227, message: 'Access denied' } : rows(text));
    const log = t.mock.method(console, 'error', () => {}).mock;
    for (let i = 0; i < 3; i++) assert.equal((await kiosk.signOff()).status, 200);
    Object.assign(kiosk.mysql, { mute: /PROCESSLIST/, times: Infinity });
    const { status, text } = await kiosk.signOff();
    assert.deepEqual([status, /Please try again/.test(text), kiosk.count(COMMIT)], [500, true, 4]);
    assert.equal(log.calls.filter(({ arguments: [line] }) => /refuses the question which closed/.test(line)).length, 1);
});

test('no free connection: the work ends before anything is sent, and the connection that comes later is free for others', async () => {
    const kiosk = open();
    const { withTransaction, pool } = require('../../backend/core/db');
    const all = () => Promise.all(Array.from({ length: 10 }, () => new Promise((resolve) => { pool.getConnection((error, connection) => resolve(connection)); })));
    const taken = await all();
    let ends = 0;
    const error = await new Promise((resolve) => { withTransaction(() => assert.fail('the work began'), (e) => { ends++; resolve(e); }); });
    assert.deepEqual([error.code, error.message], ['ETIMEDOUT', 'MySQL gave no answer within 0.08 seconds']);
    for (const connection of taken) connection.release();
    await settle();
    assert.equal(kiosk.count(/^START TRANSACTION/), 0);
    assert.equal(require('../../backend/core/answerLimit').wasSilent(), true, 'this is a silence too, so the next sign off leaves the gate out');
    const again = await all();
    for (const connection of again) connection.release();
    assert.deepEqual([ends, again.filter(Boolean).length], [1, 10]);
});

test('other work may take as long as it needs for a statement: an archive that deletes many rows, or that waits for a lock', async () => {
    const kiosk = open();
    const { withTransaction } = require('../../backend/core/db');
    kiosk.mysql.mute = /^DELETE FROM feedback/;
    const done = new Promise((resolve) => {
        withTransaction((tx, finish) => tx.run('DELETE FROM feedback WHERE id = 1', [], function (error) { finish(error, this.changes); }), (error, changes) => resolve(error || changes));
    });
    await wait(400);
    kiosk.mysql.tells[0]();
    assert.equal(await done, 1);
});

test('an error in a callback of an admin page while MySQL is silent: one answer, one line in the log, nothing saved, and the connection does not stay taken', async (t) => {
    const log = t.mock.method(console, 'error', () => {}).mock;
    const oops = () => { throw new Error('in the middle'); };
    const insert = (then) => (tx, finish) => tx.run('INSERT INTO questions VALUES (1)', [], () => then(tx, finish));
    for (const [name, mute, work, status, commits] of [
        ['thrown at once, no answer to the ROLLBACK', /^ROLLBACK/, insert(oops), 500, 0],
        ['thrown later, no answer to the ROLLBACK', /^ROLLBACK/, insert(async () => { await null; oops(); }), 500, 0],
        ['no answer to the look for busy connections, so the work does not start', /PROCESSLIST/, insert(oops), 500, 0],
        ['thrown after the end, no answer to the COMMIT', COMMIT, insert((tx, finish) => { finish(null, 1); oops(); }), 500, 1],
        ['thrown in the last step, after a COMMIT without an answer', COMMIT, insert((tx, finish) => finish(null, 1)), 500, 1]
    ]) {
        const kiosk = open({ otherCommitMs: 80 });
        const faults = require('../../backend/core/requestFaults');
        const db = require('../../backend/core/db');
        const ends = [];
        kiosk.app.post('/page', faults.watch, (req, res) => db.withTransaction(work, (error) => {
            ends.push(error?.message);
            if (name.startsWith('thrown in the last step')) oops();
            if (!res.headersSent) res.status(error ? 500 : 200).json({ error: error?.message });
        }));
        const looks = /PROCESSLIST/.test(mute);
        if (looks) { // a silence before, so that MySQL is asked. Other work asks the same, so no such question is answered
            Object.assign(kiosk.mysql, { mute: COMMIT, times: 1 });
            await kiosk.signOff();
        }
        const before = kiosk.count(COMMIT);
        Object.assign(kiosk.mysql, { mute, times: looks ? Infinity : 1 });
        log.resetCalls();
        const answer = await request(kiosk, 'POST', '/page', { body: {} });
        await new Promise((resolve) => { setTimeout(resolve, 250); });
        const failed = log.calls.filter((call) => String(call.arguments[0]).includes('/page failed:'));
        assert.deepEqual([answer.hung, answer.status, ends.length, kiosk.count(COMMIT) - before], [undefined, status, 1, commits], `${name} ${answer.text}`);
        assert.equal(failed.length, looks ? 0 : 1, `${name}: ${failed.length} lines`);
        kiosk.mysql.mute = null;
        kiosk.mysql.hangs.clear();
        assert.equal((await kiosk.signOff()).status, 200, `${name}: the next sign off is saved`);
    }
});

test('other work that is taken back: a ROLLBACK without an answer does not keep it open for ever', async () => {
    const kiosk = open({ otherCommitMs: 80 });
    const { withTransaction } = require('../../backend/core/db');
    kiosk.mysql.mute = /^ROLLBACK/;
    const error = await new Promise((resolve) => { withTransaction((tx, finish) => finish(new Error('not today')), resolve); });
    assert.equal(error.message, 'not today');
});

test('an archive that asks the gate waits as long as before: only the questions of a sign off have a limit', async () => {
    const kiosk = open();
    kiosk.mysql.slow = (text) => (/visitor_save_gate/.test(text) ? 300 : 0);
    assert.equal(await require('../../backend/features/archive/saveGate').deleteStep(async (checkpoint) => { await checkpoint(); return 'deleted'; }), 'deleted');
});

test('a MySQL that is slow and answers: everybody is saved', async () => {
    const kiosk = open({ answerMs: 1000, gateMs: 1000, commitMs: 1000 });
    kiosk.mysql.slow = (text) => (/^(INSERT|UPDATE|DELETE|COMMIT)/.test(text) ? 200 : 0);
    const taps = await Promise.all([kiosk.signOff(), kiosk.signOff(), kiosk.signOff()]);
    assert.deepEqual(taps.map((tap) => tap.status), [200, 200, 200]);
});
// <Jun Kai end>
