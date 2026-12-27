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

// mute: the statement that gets no answer; tells: gives a held answer later; slow(text): the answer comes so many ms later;
// asked: every statement
function open({ answerMs = 80, againMs = 30, signOffCommitMs = 80 } = {}) {
    const mysql = { mute: null, times: Infinity, tells: [], asked: [], users: [], saved: true };
    const kiosk = create({ mysql: memoryMysql((sql, tell) => {
        const text = sql.replace(/\s+/g, ' ').trim();
        mysql.asked.push(text);
        if (mysql.mute && mysql.mute.test(text) && mysql.times-- > 0) { mysql.tells.push(tell); return 'silent'; }
        const ms = mysql.slow?.(text);
        if (ms) { setTimeout(() => tell(mysql.rows(text)), ms); return 'silent'; }
        return mysql.rows(text);
    }) });
    mysql.rows = (text) => {
        if (/^SELECT metadata FROM feedback/.test(text)) { // the question how a COMMIT ended
            const insert = mysql.asked.findLast((asked) => asked.startsWith('INSERT INTO feedback ('));
            return mysql.saved ? [{ metadata: JSON.stringify({ saveId: insert.match(/saveId[^a-z0-9]+([a-z0-9-]+)/)[1] }) }] : [];
        }
        if (/question_type FROM questions/.test(text)) return [{ id: 2, question_type: 'text' }];
        if (/COUNT\(/.test(text)) return [{ n: 3, count: 0 }];
        if (/FROM users/.test(text)) return mysql.users;
        return /^(SELECT|SHOW)/i.test(text) ? [] : null;
    };
    kiosks.push(kiosk);
    Object.assign(require('../../backend/core/answerLimit').LIMITS, { answerMs, againMs, signOffCommitMs });
    let n = 0;
    kiosk.mysql = mysql;
    kiosk.signOff = async () => {
        const from = performance.now();
        const [preset] = kiosk.config.contentSettings.pledgePresets;
        const userData = { name: 'Siti', email: `siti${n++}@example.com`, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, answers: { 2: 'Good' } };
        const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
        return { ...answer, ms: performance.now() - from };
    };
    kiosk.count = (what) => mysql.asked.filter((text) => what.test(text)).length;
    return kiosk;
}
const COMMIT = /^COMMIT/i;

test('no answer to one question of a sign off: this visitor is told to try again, nothing is committed, and the next one is saved', async () => {
    for (const [name, mute] of [
        ['the row of the gate', /^INSERT INTO visitor_save_gate/],
        ['whether a delete runs', /^SELECT 1 FROM visitor_save_gate/],
        ['the visitors with this email', /^SELECT id, name, email_encrypted/],
        ['the start of the transaction', /^START TRANSACTION/],
        ['the visitor', /^SELECT \* FROM users/],
        ['the new visitor', /^INSERT INTO users/],
        ['the sign off', /^INSERT INTO feedback \(/],
        ['an answer', /^INSERT INTO feedback_answers/]
    ]) {
        const kiosk = open();
        Object.assign(kiosk.mysql, { mute, times: 1 });
        const { status, text, hung } = await kiosk.signOff();
        assert.deepEqual([hung, status, kiosk.count(COMMIT), kiosk.mysql.tells.length], [undefined, 500, 0, 1], name + ' ' + text);
        assert.match(text, /could not be submitted/, name);
        assert.equal((await kiosk.signOff()).status, 200, name);
        await settle();
        assert.deepEqual([kiosk.count(COMMIT), kiosk.mails.length], [1, 1], name);
    }
});

test('no answer to the count for the visitor number: the sign off is saved without a number, as after an error', async () => {
    const kiosk = open();
    Object.assign(kiosk.mysql, { mute: /^SELECT .*COUNT\(.*deleted_record_counts/, times: 1 });
    const { status, body } = await kiosk.signOff();
    assert.deepEqual([status, body.data.visitorNumber, kiosk.count(COMMIT), kiosk.mysql.tells.length], [200, null, 1, 1]);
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

test('the people behind do not wait the whole time each, and the first answer that comes ends the short time', async () => {
    const kiosk = open({ answerMs: 1000, againMs: 100 });
    kiosk.mysql.mute = /^INSERT INTO visitor_save_gate/;
    const taps = await Promise.all([kiosk.signOff(), kiosk.signOff(), kiosk.signOff()]);
    assert.deepEqual(taps.map((tap) => tap.status), [500, 500, 500]);
    assert.ok(taps[0].ms >= 1000 && taps[2].ms >= 1200 && taps[2].ms < 2000, taps.map((tap) => Math.round(tap.ms)).join(' ')); // three whole times are 3000
    // the rows of the gate come late: each is taken out again, or a delete of staff would wait for a save that is over
    kiosk.mysql.mute = null;
    const before = kiosk.count(/^DELETE FROM visitor_save_gate/);
    for (const tell of kiosk.mysql.tells) tell();
    await settle();
    assert.equal(kiosk.count(/^DELETE FROM visitor_save_gate/), before + 3);
    // and MySQL that is slow again later gets the whole time
    Object.assign(kiosk.mysql, { mute: /^SELECT id, name, email_encrypted/, times: 1, tells: [] });
    const slow = kiosk.signOff();
    await wait(400);
    kiosk.mysql.tells[0]([]);
    assert.equal((await slow).status, 200);
});

test('no answer to the ROLLBACK after a write that failed: the visitor is told so, and the next one is saved', async () => {
    const kiosk = open();
    const rows = kiosk.mysql.rows;
    kiosk.mysql.rows = (text) => (/^INSERT INTO feedback \(/.test(text) ? { code: 1406, message: 'Data too long' } : rows(text));
    kiosk.mysql.mute = /^ROLLBACK/;
    assert.equal((await kiosk.signOff()).status, 500);
    Object.assign(kiosk.mysql, { mute: null, rows });
    assert.equal((await kiosk.signOff()).status, 200);
    assert.equal(kiosk.count(COMMIT), 1);
});

test('no free connection: the work ends before anything is sent, and the connection that comes later is free for others', async () => {
    const kiosk = open();
    const { withTransaction, pool } = require('../../backend/core/db');
    const taken = await Promise.all(Array.from({ length: 10 }, () => new Promise((resolve) => { pool.getConnection((error, connection) => resolve(connection)); })));
    let ends = 0;
    const error = await new Promise((resolve) => { withTransaction(() => assert.fail('the work began'), (e) => { ends++; resolve(e); }); });
    assert.deepEqual([error.code, error.message], ['ETIMEDOUT', 'MySQL gave no answer within 0.08 seconds']);
    for (const connection of taken) connection.release();
    await settle();
    assert.equal(kiosk.count(/^START TRANSACTION/), 0);
    const again = await Promise.all(Array.from({ length: 10 }, () => new Promise((resolve) => { pool.getConnection((e, connection) => resolve(connection)); })));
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

test('a MySQL that is only slow: one long wait does not make the time short for everybody after it', async () => {
    const kiosk = open({ answerMs: 600, againMs: 60 });
    let gates = 0;
    kiosk.mysql.slow = (text) => /^INSERT INTO visitor_save_gate/.test(text) && gates++ === 0 ? 900 : /^(INSERT|UPDATE|DELETE)/.test(text) && 120; // longer than the short time
    const taps = [], from = performance.now();
    while (taps.at(-1) !== 200 && performance.now() - from < 4000) taps.push((await kiosk.signOff()).status);
    assert.deepEqual([taps[0], taps.at(-1)], [500, 200], taps.join(' '));
    assert.equal((await kiosk.signOff()).status, 200);
});
// <Jun Kai end>
