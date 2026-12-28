// Owner: Role 3, Jun Kai.
// What visitors typed is also stored beside the answers of the AI reports (cacheStore.js: a file, a table and memory). These
// tests delete records in the three ways of the Feedback page and look whether their words are gone from there too. The real
// code runs, the database is a small SQLite file (helpers/archiveDb.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { archiveDb, errorOf } = require('./helpers/archiveDb');
const { create, request, settle } = require('./helpers/kioskRoutes');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'deleted-answers-'));
const db = archiveDb(folder);
// the only two statements of the store that SQLite does not know
const { query } = db.pool.promise();
let noAnswer = null; // MySQL did the INSERT, but its answer got lost
let held = null; // an INSERT that is still open: nobody else sees its rows before this ends
db.pool.promise = () => ({ query: async (sql, params) => {
    if (/CREATE TABLE IF NOT EXISTS/.test(sql)) return [[]];
    if (!/^\s*INSERT INTO feedback_analysis_cache/.test(sql)) return query(sql, params);
    if (held) await held;
    for (const row of params[0]) db.exec(`INSERT OR REPLACE INTO feedback_analysis_cache VALUES (${row.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(', ')})`);
    if (noAnswer) throw noAnswer;
    return [{}];
} });
const stub = (file, exports) => { const name = require.resolve(file); require.cache[name] = { id: name, filename: name, loaded: true, exports, children: [], paths: [] }; };
stub('../../backend/core/db', db);
const paths = require('../../backend/core/paths');
paths.CACHE = path.join(folder, 'cache');
paths.dataFile = (name) => path.join(folder, name);
const FILE = path.join(paths.CACHE, 'feedback-analysis-cache.json');
for (const name of ['log', 'warn', 'debug']) console[name] = () => {};
const store = require('../../backend/features/analysis/cacheStore');
const deletedCounts = require('../../backend/features/archive/deletedCounts');
test.after(() => { db.end(); fs.rmSync(folder, { recursive: true, force: true }); });

const RUDE = 'My  teacher Mei\nwas rude', LONG = 'The queue was long';
const answered = (text) => ({ mode: 'qwen', modelName: 'qwen2.5:3b', text, sentiment: 'negative' });
const inFile = () => Object.values(JSON.parse(fs.readFileSync(FILE, 'utf8')).entries).map((entry) => entry.normalizedText).sort();
const inTable = () => db.rows('SELECT normalized_text AS text FROM feedback_analysis_cache').map((row) => row.text).sort();
const served = async (text) => (await store.getMany('qwen', 'qwen2.5:3b', [text])).size;
const remove = (ids) => new Promise((resolve, reject) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [ids], (error, count, gone, notCleared) => (error ? reject(error) : resolve([count, notCleared]))); });

// two visitors, and the store holds what both typed: in the file, in the table and in memory
async function fresh(mode = 'both') {
    db.exec('DELETE FROM feedback; DELETE FROM users; DELETE FROM feedback_analysis_cache');
    fs.rmSync(paths.CACHE, { recursive: true, force: true });
    store.setStorageMode('both');
    await store.reloadCache();
    for (const [id, pledge, answer] of [[1, 'Less plastic for Mei', RUDE], [2, 'More trees', LONG]]) {
        db.add('users', { id, name: `Visitor ${id}` });
        db.add('feedback', { id, user_id: id, comment: pledge, created_at: '2026-01-01 00:00:00' });
        db.add('feedback_answers', { feedback_id: id, question_id: 2, answer_value: answer });
    }
    await store.saveMany(['Less plastic for Mei', RUDE, 'More trees', LONG].map(answered));
    if (mode !== 'both') { store.setStorageMode(mode); await store.reloadCache(); }
    assert.deepEqual([inFile().length, inTable().length], [4, 4]);
}
const holdDelete = (t, held, code = 'EBUSY') => { const rm = fs.unlinkSync; t.mock.method(fs, 'unlinkSync', (file) => { if (file === FILE && held()) throw errorOf(code); return rm(file); }); };
const OTHERS = ['more trees', 'the queue was long'];

test('a deleted record leaves none of its words with the AI reports, in every storage mode', async () => {
    for (const mode of ['both', 'json', 'database']) {
        await fresh(mode);
        assert.deepEqual(await remove([1]), [1, '']);
        assert.deepEqual([inFile(), inTable()], [OTHERS, OTHERS], mode);
        assert.deepEqual([await served(RUDE), await served(LONG)], [0, 1]);
        // switching the storage copies one store into the other: nothing comes back
        store.setStorageMode('both');
        await store.reloadCache();
        assert.deepEqual([inFile(), inTable()], [OTHERS, OTHERS], `${mode}, then both`);
    }
});

test('the words are gone before the records are, so a server that stops in between leaves none', async () => {
    await fresh();
    let seen;
    db.onCommit = (commit) => { seen = inFile(); commit(); seen.push(...inTable()); };
    assert.deepEqual(await remove([1]), [1, ''], 'the answer of the commit was lost, and the records are gone');
    assert.deepEqual(seen, [...OTHERS, ...OTHERS]);
    // the records stay: then the table keeps its rows too
    await fresh();
    db.onCommit = 'lost before';
    await assert.rejects(remove([1]), { nothingDeleted: true });
    assert.deepEqual([db.rows('SELECT id FROM feedback').length, inTable().length], [2, 4]);
});

test('an analysis that read the records before the deletion does not store them again', async () => {
    await fresh();
    const before = performance.now();
    let between;
    db.onCommit = (commit) => { between = performance.now(); commit(); };
    await remove([1]);
    for (const readAt of [before, between]) {
        await store.saveMany([RUDE, LONG].map(answered), readAt);
        assert.deepEqual([inFile(), inTable(), await served(RUDE)], [OTHERS, OTHERS, 0]);
    }
    // the next visitor may write the same words
    await store.saveMany([answered(RUDE)], performance.now());
    assert.deepEqual([inFile().length, inTable().length, await served(RUDE)], [3, 3, 1]);
    await store.reloadCache();
    assert.equal(await served(RUDE), 1);
});

test('a load that still reads the old rows of the table does not bring the words back', async () => {
    for (const mode of ['both', 'database']) {
        await fresh(mode);
        await store.purgeTexts([RUDE], async () => [{}]); // the transaction of the deletion is still open, so others see the rows
        await store.reloadCache();
        assert.deepEqual([await served(RUDE), await served(LONG), inFile().includes('my teacher mei was rude')], [0, 1, false], mode);
    }
});

test('a file that is held is tried again, and when it stays held the answer says so', async (t) => {
    await fresh();
    const write = fs.writeFileSync;
    let held = 2, tries = 0;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (file === FILE && ++tries <= held) throw errorOf('EBUSY'); return write(file, ...rest); });
    assert.deepEqual(await remove([1]), [1, '']);
    assert.deepEqual([inFile(), inTable()], [OTHERS, OTHERS]);

    await fresh();
    [held, tries] = [Infinity, 0];
    assert.deepEqual(await remove([1]), [1, 'EBUSY'], 'the records go all the same');
    assert.deepEqual([db.rows('SELECT id FROM feedback').length, inTable(), await served(RUDE)], [1, OTHERS, 0]);
    // the file still has them. This server never reads them back, and its next save writes them out of the file
    held = 0;
    await store.reloadCache();
    assert.deepEqual([inFile(), await served(RUDE)], [OTHERS, 0]);
    assert.match(store.notClearedText('EBUSY'), /could not be cleared \(EBUSY\)\. They may still be in the file feedback-analysis-cache\.json in the folder backend\/cache/);
    assert.equal(store.notClearedText(''), '');
});

// a server that starts new knows only what is in the file and in the table
async function restarted(work) {
    const name = require.resolve('../../backend/features/analysis/cacheStore'), before = require.cache[name];
    delete require.cache[name];
    try { return await work(require(name)); } finally { require.cache[name] = before; }
}

test('a file that was held does not bring the words back after a restart', async (t) => {
    let held = false;
    const write = fs.writeFileSync, NOTE = `${FILE}.held`;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (file === FILE && held) throw errorOf('EBUSY'); return write(file, ...rest); });
    holdDelete(t, () => held);
    for (const mode of ['both', 'json', 'database']) {
        await fresh(mode);
        held = true;
        assert.deepEqual(await remove([1]), [1, 'EBUSY']);
        assert.equal(fs.readFileSync(NOTE, 'utf8'), '', 'the note holds no words');
        await restarted(async (next) => {
            await next.ensureReady().catch((error) => assert.equal(mode, 'both', error.message)); // that mode writes the file at once, so it tries again later
            assert.equal((await next.getMany('qwen', 'qwen2.5:3b', [RUDE]).catch(() => new Map())).size, 0, `${mode}, held after the start too`);
        });
        held = false;
        await restarted(async (next) => {
            await next.ensureReady();
            assert.equal(fs.existsSync(NOTE) || (fs.existsSync(FILE) && inFile().includes('my teacher mei was rude')), false, `${mode}: the start throws the old file away`);
            next.setStorageMode('both');
            await next.reloadCache();
            assert.deepEqual([inTable(), inFile().filter((text) => !OTHERS.includes(text)), fs.existsSync(NOTE)], [OTHERS, [], false], `${mode}, let go`);
        });
    }
    // no restart: the next save writes the words out of the file, and the note goes
    await fresh('both');
    held = true;
    await remove([1]);
    held = false;
    await store.saveMany([answered(LONG)]);
    assert.deepEqual([inFile(), fs.existsSync(NOTE)], [OTHERS, false]);
    // database mode filters the file itself. With the note nobody knows whose words are in it, so the whole file goes
    await fresh('database');
    held = true;
    await remove([1]);
    held = false;
    assert.deepEqual(await remove([2]), [1, '']);
    assert.deepEqual([fs.existsSync(FILE), fs.existsSync(NOTE), inTable()], [false, false, []]);
});

// how an older version left it: the records went, and nobody cleared what they typed
const goneBefore = (id) => db.exec(`DELETE FROM feedback_answers WHERE feedback_id = ${id}; DELETE FROM feedback WHERE id = ${id}`);
const places = () => [inFile(), inTable()];

test('words that a deletion of an older version left go at the start of the server, in every storage mode', async (t) => {
    for (const mode of ['both', 'json', 'database']) {
        await fresh(mode);
        db.exec('UPDATE feedback SET is_active = 0 WHERE id = 2'); // hidden is not deleted
        goneBefore(1);
        assert.deepEqual(places().map((words) => words.length), [4, 4], 'they are still there');
        await restarted(async (next) => {
            assert.deepEqual([await next.dropOrphans(), places()], [2, [OTHERS, OTHERS]], mode);
            assert.equal((await next.getMany('qwen', 'qwen2.5:3b', [LONG])).size, 1, `${mode}: the answer of a record that exists is still used`);
            goneBefore(2);
            assert.deepEqual([await next.dropOrphans(), places()], [0, [OTHERS, OTHERS]], 'once for each start');
        });
    }
    // no words of deleted records: nothing is written, and an unused store stays unused
    await fresh();
    let wrote = 0;
    const write = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', (...all) => { wrote++; return write(...all); });
    await restarted(async (next) => assert.deepEqual([await next.dropOrphans(), wrote, places().map((words) => words.length)], [0, 0, [4, 4]]));
    fs.rmSync(paths.CACHE, { recursive: true });
    db.exec('DELETE FROM feedback_analysis_cache');
    await restarted(async (next) => assert.deepEqual([await next.dropOrphans(), fs.existsSync(paths.CACHE)], [0, false]));
});

test('the words of deleted records cannot be cleared at the start: the file is held, damaged, or the database is silent', async (t) => {
    let held = true;
    const write = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (file === FILE && held) throw errorOf('EBUSY'); return write(file, ...rest); });
    holdDelete(t, () => held);
    held = false;
    await fresh();
    goneBefore(1);
    await restarted(async (next) => {
        held = true;
        await assert.rejects(next.dropOrphans(), { code: 'EBUSY' });
        await assert.rejects(next.dropOrphans(), { code: 'EBUSY' }, 'the next look, still held');
        held = false;
        await next.dropOrphans();
        assert.deepEqual([fs.existsSync(FILE) ? inFile() : [], inTable()], [[], OTHERS], 'the file goes as a whole');
    });
    await fresh();
    goneBefore(1);
    await restarted(async (next) => {
        db.before = (sql) => (/FROM feedback UNION/.test(sql) ? errorOf('ECONNRESET') : null);
        await assert.rejects(next.dropOrphans(), { code: 'ECONNRESET' });
        assert.deepEqual(places().map((words) => words.length), [4, 4], 'nothing goes while nobody knows which records are there');
        db.before = () => null;
        assert.deepEqual([await next.dropOrphans(), places()], [2, [OTHERS, OTHERS]]);
    });
    await fresh('database');
    fs.writeFileSync(FILE, '{"entries": {"a": {"normalizedText": "my teacher mei');
    await restarted(async (next) => assert.deepEqual([await next.dropOrphans(), fs.existsSync(FILE), inTable().length], [0, false, 4], 'nobody can read it, so nobody knows whose words are in it'));
});

test('there never was a file: a folder that cannot be written is no reason to warn', async (t) => {
    await fresh();
    fs.rmSync(FILE);
    const write = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (String(file).startsWith(paths.CACHE)) throw errorOf('EACCES'); return write(file, ...rest); });
    assert.deepEqual(await remove([1]), [1, '']);
    // a folder that nobody can look into is one
    t.mock.method(fs, 'statSync', () => { throw errorOf('EACCES'); });
    assert.deepEqual(await remove([2]), [1, 'EACCES']);
});

test('a report that saves other answers does not hold up a deletion, and what it stored in the same moment goes too', async () => {
    await fresh();
    const seen = [];
    db.before = (sql) => { if (/^DELETE FROM feedback_analysis_cache/.test(sql)) seen.push(sql); return null; };
    db.onCommit = (commit) => { commit(); db.exec("INSERT INTO feedback_analysis_cache (cache_key, normalized_text) VALUES ('late', 'my teacher mei was rude')"); };
    assert.deepEqual(await remove([1]), [1, '']);
    db.before = () => null;
    assert.deepEqual([inTable(), seen.length > 1, seen.every((sql) => /WHERE cache_key IN/.test(sql))], [OTHERS, true, true], 'only the own rows are locked');
});

test('a record is deleted while the INSERT of a report is still open: its words do not stay in the table', async () => {
    for (const mode of ['both', 'database']) {
        await fresh(mode);
        db.exec('DELETE FROM feedback_analysis_cache');
        let commit;
        held = new Promise((resolve) => { commit = resolve; });
        const saving = store.saveMany([RUDE, LONG].map(answered));
        await settle();
        assert.deepEqual(await remove([1]), [1, ''], 'the deletion does not wait for the report');
        // the connection is lost once in between: it is tried again
        let lost = 1;
        db.before = (sql) => (/^DELETE FROM feedback_analysis_cache/.test(sql) && lost-- > 0 ? errorOf('PROTOCOL_CONNECTION_LOST') : null);
        held = null;
        commit();
        await saving;
        db.before = () => null;
        assert.deepEqual([inTable(), await served(RUDE), lost < 1], [['the queue was long'], 0, true], mode);
    }
});

test('the connection breaks right after the INSERT of a report: the words of a deleted record do not stay in the table', async () => {
    await fresh('database');
    db.exec('DELETE FROM feedback_analysis_cache');
    let answer;
    held = new Promise((resolve) => { answer = resolve; });
    const saving = store.saveMany([RUDE, LONG].map(answered));
    await settle();
    assert.deepEqual(await remove([1]), [1, '']);
    held = null;
    noAnswer = errorOf('ECONNRESET', { fatal: true });
    const { warn } = console, said = [];
    console.warn = (...words) => said.push(words.join(' '));
    answer();
    await saving;
    console.warn = warn;
    noAnswer = null;
    assert.deepEqual(inTable(), ['the queue was long']);
    assert.match(said.join(), /write skipped.*ECONNRESET/, 'the log still names the fault');
});

test('the same words written again after the deletion are stored', async () => {
    await fresh('database');
    let answer;
    held = new Promise((resolve) => { answer = resolve; });
    await remove([1]);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const saving = store.saveMany([answered(RUDE)], performance.now()); // another visitor wrote them, and the report read them just now
    answer();
    held = null;
    await saving;
    assert.deepEqual(inTable(), ['more trees', 'my teacher mei was rude', 'the queue was long']);
});

test('many texts at once: one look at the table, and only their rows go', async () => {
    await fresh();
    const many = Array.from({ length: 1201 }, (_, i) => `Answer number ${i}`);
    await store.saveMany(many.map(answered));
    const asked = [];
    db.before = (sql) => { if (/feedback_analysis_cache/.test(sql)) asked.push(sql.split(' ')[0] + (/normalized_text IN/.test(sql) ? ' some' : '')); return null; };
    assert.equal(await store.purgeTexts([...many, RUDE, 'Less plastic for Mei']), 1203);
    db.before = () => null;
    assert.deepEqual([inTable(), inFile(), asked], [OTHERS, OTHERS, ['SELECT', 'DELETE', 'DELETE', 'DELETE']]);
    asked.length = 0;
    db.before = (sql) => { if (/^SELECT.*feedback_analysis_cache/.test(sql)) asked.push(/normalized_text IN/.test(sql)); return null; };
    await store.purgeTexts([LONG]);
    db.before = () => null;
    assert.deepEqual([inTable(), asked], [['more trees'], [true]], 'a small deletion does not read the whole table');
});

test('an older file that comes back does not bring the words back', async () => {
    await fresh('json');
    const older = fs.readFileSync(FILE);
    await remove([1]);
    fs.writeFileSync(FILE, older);
    await store.reloadCache();
    assert.deepEqual([await served(RUDE), await served(LONG)], [0, 1]);
});

test('the store is loaded before the transaction, so a deletion never holds one connection and waits for another', async () => {
    await fresh();
    store.setStorageMode('both'); // it has to load again
    const order = [];
    db.before = (sql) => { order.push(/analysis_mode/.test(sql) ? 'load' : /FROM feedback WHERE .* FOR UPDATE/.test(sql) ? 'lock' : ''); return null; };
    await remove([1]);
    db.before = () => null;
    assert.deepEqual([...new Set(order.filter(Boolean))], ['load', 'lock']);
});

test('the hidden sign offs of a visitor who goes too leave no words either', async () => {
    await fresh();
    db.add('feedback', { id: 3, user_id: 1, comment: 'Hidden words', is_active: 0, created_at: '2026-01-01 00:00:00' });
    await store.saveMany([answered('Hidden words')]);
    await new Promise((resolve, reject) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [[1]], (error) => (error ? reject(error) : resolve()), 'NOT EXISTS (SELECT 1 FROM feedback WHERE user_id = users.id AND is_active = 1)'); });
    assert.deepEqual([db.rows('SELECT id FROM users').map((row) => row.id), inFile(), inTable()], [[2], OTHERS, OTHERS]);
});

test('a damaged file that no mode can use goes, and a database without the table is no fault', async () => {
    await fresh('database');
    fs.writeFileSync(FILE, `{"entries": {"a": {"normalizedText": "${'my teacher mei was rude'}"`);
    db.before = (sql) => (/^DELETE FROM feedback_analysis_cache/.test(sql) ? errorOf('ER_NO_SUCH_TABLE') : null);
    assert.deepEqual(await remove([1]), [1, '']);
    assert.equal(fs.existsSync(FILE), false);
    // any other fault of the table: neither goes
    await fresh();
    db.before = (sql) => (/^DELETE FROM feedback_analysis_cache/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    await assert.rejects(remove([1]), { code: 'ER_LOCK_WAIT_TIMEOUT' });
    db.before = () => null;
    assert.deepEqual([db.rows('SELECT id FROM feedback').length, inTable().length], [2, 4]);
});

test('a load that failed is tried again, and no deletion waits for it', async (t) => {
    await fresh();
    const write = fs.writeFileSync;
    let held = true;
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (file === FILE && held) throw errorOf('EACCES'); return write(file, ...rest); });
    holdDelete(t, () => held, 'EACCES');
    await assert.rejects(store.reloadCache(), { code: 'EACCES' });
    assert.deepEqual(await remove([1]), [1, 'EACCES']);
    held = false;
    await store.ensureReady();
    assert.deepEqual([inFile(), inTable()], [OTHERS, OTHERS]);
});

// ---- the routes of the Feedback page ----

const STAFF = { user: { id: 1, username: 'staff', role: 'system_admin' } };
const HASH = require('bcrypt').hashSync('made up', 4);

function kioskWith(rows) {
    const kiosk = create({ answer(sql) {
        const text = sql.replace(/\s+/g, ' ').trim();
        if (/visitor_save_gate/.test(text) && /^SELECT/.test(text)) return [];
        if (/^SELECT role FROM admin_users/.test(text)) return [{ role: 'system_admin' }];
        if (/^SELECT password_hash FROM admin_users/.test(text)) return [{ password_hash: HASH }];
        if (/'Visitor pledge' AS question/.test(text)) return rows;
        if (/^SELECT .* FROM feedback/.test(text) && !/COUNT|analysis_cache/.test(text)) return [{ id: 1, user_id: 7, name: 'Mei', comment: 'x', text: RUDE, is_active: 1, created_at: new Date('2020-01-01T00:00:00Z') }];
        if (/vip_management|^SELECT f\.id, f\.data_retention|FROM feedback_answers|^SELECT id FROM users/.test(text)) return [];
        return undefined;
    } });
    const own = require('../../backend/core/paths');
    own.DATA = path.join(kiosk.folder, 'data');
    own.CACHE = path.join(kiosk.folder, 'cache');
    kiosk.auth.loginUser = (username, typed, done) => done(null, { id: 1, username, role: 'system_admin' });
    kiosk.app.use('/api/admin', require('../../backend/features/archive/oneDeletion').watch, (req, res, next) => { kiosk.cameAt = req.cameAt; next(); });
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    kiosk.store = require('../../backend/features/analysis/cacheStore');
    return kiosk;
}

test('all three deletions of the page clear the words, and say it when their file could not be changed', async (t) => {
    for (const [method, url, body] of [
        ['DELETE', '/api/admin/feedback/1', { password: 'made up' }],
        ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [1], password: 'made up' }],
        ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2026-09-30', password: 'made up' }]
    ]) {
        for (const code of ['', 'EBUSY']) {
            const kiosk = kioskWith([]);
            const asked = [];
            kiosk.store.purgeTexts = async (texts) => { asked.push(...texts); if (code) throw Object.assign(new Error('held'), { code, cacheFile: true }); return 1; };
            let cameAt;
            const counts = require('../../backend/features/archive/deletedCounts'), { deleteWhere } = counts;
            counts.deleteWhere = (...all) => { cameAt = all[5]; return deleteWhere(...all); };
            const answer = await request(kiosk, method, url, { session: structuredClone(STAFF), body });
            await settle();
            assert.ok(cameAt > 0 && cameAt === kiosk.cameAt, `${url}: when the request came in`);
            assert.deepEqual([answer.status, answer.body.success, answer.body.photoNote], [200, true, kiosk.store.notClearedText(code)], `${url} ${code}`);
            assert.ok(asked.includes(RUDE), url);
            if (code) assert.ok(answer.body.message.includes(kiosk.store.notClearedText(code)), answer.body.message);
            kiosk.remove();
        }
    }
});

test('a report that was running while the record was deleted does not store its words', async () => {
    const kiosk = kioskWith([{ text: RUDE, question: 'How was it?', source: 'Answer', created_at: new Date() }, { text: LONG, question: 'How was it?', source: 'Answer', created_at: new Date() }]);
    require('../../backend/features/aiSettings/store').on = () => true;
    const models = require('../../backend/features/admin/feedbackModels');
    models.askOllama = async () => 'negative';
    models.analyseAll = async ({ items }) => {
        await kiosk.store.purgeTexts([RUDE]); // the deletion comes while the model thinks
        return { byText: new Map(items.map((item) => [item.normalizedText, 'negative'])), fresh: items.map(({ text }) => ({ text, sentiment: 'negative' })) };
    };
    const answer = await request(kiosk, 'GET', '/api/admin/feedback-insight-summary?mode=qwen', { session: structuredClone(STAFF) });
    assert.deepEqual([answer.status, answer.body.success], [200, true]);
    const stored = Object.values(JSON.parse(fs.readFileSync(path.join(kiosk.folder, 'cache', 'feedback-analysis-cache.json'), 'utf8')).entries).map((entry) => entry.normalizedText);
    assert.deepEqual(stored, ['the queue was long']);
    kiosk.remove();
});
// <Jun Kai end>
