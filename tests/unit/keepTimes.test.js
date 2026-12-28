// Owner: Role 3, Jun Kai.
// Nothing is deleted or put away by a time that nobody chose: a lost kiosk settings file (backend/core/settingsFile.js), the
// clean up of temporary sign offs (archive/retention.js) and the archive update (admin/routes.js). The files lie in a temp
// folder and the database is a small one in memory. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { memoryDb } = require('./memoryDb');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};
const db = memoryDb();
db.exec("ALTER TABLE feedback ADD COLUMN archive_status TEXT DEFAULT 'not_archived'");
const pool = db.pool.promise();
db.pool = { promise: () => pool, on() {} };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { ...db, sidePool: () => db.pool } };

const paths = require('../../backend/core/paths');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-times-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const NAME = 'parametersConfig.json', FILE = path.join(folder, NAME), NOTE = `${FILE}.copied`;
Object.assign(paths, { UPLOADS: path.join(folder, 'uploads'), dataFile: (name) => path.join(folder, name) });
const BUILT_IN = fs.readFileSync(path.join(__dirname, '../../backend/config/defaults', NAME));

const DAY = 24 * 3600 * 1000;
const { sumOf } = require('../../backend/core/jsonFile');
const settingsFile = require('../../backend/core/settingsFile');
const store = require('../../backend/features/parameters/store');
const retention = require('../../backend/features/archive/retention');
const routes = require('../../backend/features/admin/routes');
const { entry } = settingsFile.open(NAME);
const newServer = () => Object.assign(entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
const DAYS = (days) => ({ ...JSON.parse(BUILT_IN), contentSettings: { ...JSON.parse(BUILT_IN).contentSettings, temporaryRetentionDays: days } });
const ALL = () => JSON.parse(JSON.stringify(store.readParametersConfig()));

// what paths.js leaves when it copies the built in file: a kiosk that ran before, or a new one
function copied(ranBefore, at = Date.now()) {
    newServer();
    fs.writeFileSync(FILE, BUILT_IN);
    fs.writeFileSync(NOTE, JSON.stringify({ at, sum: sumOf(BUILT_IN), ranBefore }));
}
function saved(settings) {
    newServer();
    fs.rmSync(NOTE, { force: true });
    fs.writeFileSync(FILE, JSON.stringify(settings));
}
function signOff(id, days, more = {}) {
    db.add('users', { id, name: 'Mei Lin', email_encrypted: 'secret' });
    db.add('feedback', { id, user_id: id, data_retention: 'temporary', photo_path: `photos/${id}.png`, created_at: Date.now() - days * DAY, ...more });
    fs.writeFileSync(path.join(paths.UPLOADS, `photos/${id}.png`), 'photo');
}
const photos = () => fs.readdirSync(path.join(paths.UPLOADS, 'photos')).map((name) => parseInt(name, 10)).sort((a, b) => a - b);
const archivedIds = async () => (await pool.query("SELECT id FROM feedback WHERE archive_status = 'archived' ORDER BY id"))[0].map((row) => row.id);

function send(method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: { user: { id: 1, username: 'jo', role: 'system_admin' } }, sessionID: 's', get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: value }); return res; } };
        routes.handle(req, res, (error) => reject(error || new Error('no route')));
    });
}

test.beforeEach(() => {
    db.clear();
    fs.rmSync(paths.UPLOADS, { recursive: true, force: true });
    fs.mkdirSync(path.join(paths.UPLOADS, 'photos'), { recursive: true });
});

test('a lost settings file: the copy of the built in one gets a note, and a new kiosk gets one that says it is new', (t) => {
    // a copy of the modules in another place, so backend/data is never touched
    const top = path.join(folder, 'kiosk'), data = path.join(top, 'backend/data');
    for (const part of ['core', 'config/defaults', 'data']) fs.mkdirSync(path.join(top, 'backend', part), { recursive: true });
    for (const part of ['core/paths.js', 'core/jsonFile.js', `config/defaults/${NAME}`, 'config/defaults/tablet-names.json']) fs.copyFileSync(path.join(__dirname, '../../backend', part), path.join(top, 'backend', part));
    const { dataFile } = require(path.join(top, 'backend/core/paths'));
    const stat = fs.statSync;
    let minutes;
    t.mock.method(fs, 'statSync', (file, ...rest) => (minutes && path.basename(String(file)) === 'form-ui.json' ? { birthtimeMs: Date.now() - process.uptime() * 1000 - minutes * 60000 } : stat(file, ...rest)));
    for (const [age, ranBefore] of [[61, true], [59, false], [undefined, false]]) {
        minutes = age;
        for (const name of fs.readdirSync(data)) fs.rmSync(path.join(data, name));
        for (const name of [NAME, 'tablet-names.json']) dataFile(name);
        assert.deepEqual(fs.readFileSync(path.join(data, NAME)), BUILT_IN);
        assert.deepEqual(fs.readdirSync(data).filter((name) => name.endsWith('.copied')), [`${NAME}.copied`], 'only a file with a keep time has a note');
        const note = JSON.parse(fs.readFileSync(path.join(data, `${NAME}.copied`)));
        assert.deepEqual([note.sum, note.ranBefore, Math.abs(Date.now() - note.at) < 5000], [sumOf(BUILT_IN), ranBefore, true]);
    }
});

test('the built in file in the place of a lost one is told, deletes nothing, and a whole save or a backup puts it right', async () => {
    signOff(1, 20);
    copied(true);
    await retention.cleanupExpiredData();
    assert.deepEqual([photos(), db.row('users', 1).email_encrypted], [[1], 'secret'], 'nobody chose these 7 days');
    const { problem, builtIn, held } = store.readNote();
    assert.deepEqual([builtIn, held], [true, false]);
    assert.match(problem, /^The kiosk settings file \(parametersConfig\.json\) was lost, and the built in one was copied in its place\. .*deletes no photo and no email meanwhile\. Put it back from a backup, or open Kiosk Settings, check every setting and save there\.$/);
    assert.deepEqual(settingsFile.problems().filter((one) => one.name === NAME).map((one) => one.text), [problem], 'System Health says it too');

    // a save of only a part would save the built in number too
    const part = await send('PUT', '/parameters', { feedbackMessages: { thankYouTitle: 'Bye' }, seen: { 'feedbackMessages.thankYouTitle': ALL().feedbackMessages.thankYouTitle } });
    assert.deepEqual([part.status, part.body.builtIn], [409, true]);
    await retention.cleanupExpiredData();
    assert.deepEqual(photos(), [1]);

    const all = ALL();
    all.contentSettings.temporaryRetentionDays = 30;
    assert.equal((await send('PUT', '/parameters', all)).status, 200);
    assert.deepEqual([store.readNote().problem, fs.existsSync(NOTE)], [null, false]);
    signOff(2, 31);
    await retention.cleanupExpiredData();
    assert.deepEqual(photos(), [1], '30 days count now');

    // the file from a backup
    copied(true);
    fs.writeFileSync(FILE, JSON.stringify(DAYS(10)));
    await retention.cleanupExpiredData();
    assert.deepEqual([photos(), store.readNote().problem], [[], null]);
});

test('a save that is taken back leaves the lost file lost', () => {
    copied(true);
    store.readParametersConfig();
    const undo = settingsFile.open(NAME).save(DAYS(30));
    assert.equal(store.readNote().problem, null);
    undo();
    store.readParametersConfig();
    assert.equal(store.readNote().builtIn, true);
});

test('the whole data folder is lost: a sign off that is older than the settings file tells it, and a new kiosk cleans as before', async () => {
    copied(false, Date.now() - 10 * DAY);
    signOff(1, 9);
    await retention.cleanupExpiredData();
    assert.deepEqual([photos(), store.readNote().problem], [[], null], 'a new kiosk: every visitor was promised the 7 days');

    signOff(2, 11);
    await retention.cleanupExpiredData();
    assert.deepEqual([photos(), store.readNote().builtIn], [[2], true]);
    newServer(); // after a restart as well, and for the other server
    await retention.cleanupExpiredData();
    store.readParametersConfig();
    assert.deepEqual([photos(), store.readNote().builtIn], [[2], true]);
});

test('the page and a save ask the database themselves, also before the first clean up after a start', async () => {
    const one = { feedbackMessages: { thankYouTitle: 'Bye' } }, old = Date.now() - 10 * DAY;
    copied(false, old);
    signOff(2, 11);
    assert.match((await send('GET', '/parameters')).body.problem, /was lost, and the built in one was copied in its place/);
    for (const [method, url, body] of [['PUT', '/parameters', one], ['PUT', '/parameters/tree-stage', { stage: 1 }], ['POST', '/parameters/reset', {}], ['DELETE', '/parameters/leaves/a.png', {}]]) {
        copied(false, old);
        const { status, body: { error, builtIn } } = await send(method, url, body);
        assert.deepEqual([status, builtIn], [409, true], url);
        assert.match(error, /^Nothing was saved\. .*was lost/);
        assert.ok(fs.existsSync(NOTE) && fs.readFileSync(FILE).equals(BUILT_IN), 'the built in settings are not called the chosen ones');
    }
    copied(false, old);
    db.before = (sql) => (/created_at < \?/.test(sql) ? new Error('made up') : null);
    const save = await send('PUT', '/parameters', one);
    assert.deepEqual([save.status, save.body.error, fs.existsSync(NOTE)], [503, 'Nothing was saved. It could not be checked whether the saved kiosk settings were lost. Try again in a minute.', true]);
    assert.equal((await send('GET', '/parameters')).status, 200, 'the page still opens');
    db.before = () => null;
    db.clear();
    signOff(1, 9);
    assert.deepEqual([(await send('GET', '/parameters')).body.problem, (await send('PUT', '/parameters', one)).status], [null, 200], 'a new kiosk saves as before');
});

test('it is not known whether the kiosk is new, or what the note says: nothing is deleted', async () => {
    copied(false, Date.now() - 10 * DAY);
    signOff(1, 9);
    db.before = (sql) => (/created_at < \?/.test(sql) ? new Error('made up') : null);
    await retention.cleanupExpiredData();
    assert.deepEqual(photos(), [1]);
    db.before = () => null;
    fs.writeFileSync(NOTE, '{"at');
    await retention.cleanupExpiredData();
    assert.deepEqual(photos(), [1]);
});

test('a server that read the saved settings goes on with them when the other server copied the built in file', async () => {
    saved(DAYS(30));
    store.readParametersConfig();
    fs.writeFileSync(FILE, BUILT_IN);
    fs.writeFileSync(NOTE, JSON.stringify({ at: Date.now(), sum: sumOf(BUILT_IN), ranBefore: true }));
    assert.equal(store.readParametersConfig().contentSettings.temporaryRetentionDays, 30);
    assert.equal(store.readNote().builtIn, false);
    signOff(1, 40);
    await retention.cleanupExpiredData();
    assert.deepEqual(photos(), [1], 'it says so and waits');
    assert.equal((await send('PUT', '/parameters', { feedbackMessages: { thankYouTitle: 'Bye' } })).status, 200);
    assert.equal(JSON.parse(fs.readFileSync(FILE)).contentSettings.temporaryRetentionDays, 30, 'its save brings the saved settings back');
});

// ---- the archive update
const archive = (archiveSettings) => saved({ ...DAYS(7), archiveSettings: { autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 0, ...archiveSettings } });
const update = (body) => send('POST', '/archive/update-status', body);
// SQLite writes the time of the rule in another way
const inSqlite = (t) => {
    const query = pool.query, run = db.run;
    const words = (sql) => sql.replace(/DATE_SUB\(NOW\(\), INTERVAL (\d+) DAY\)/, (all, days) => String(Date.now() - days * DAY)).replace(/"(\w+)"/g, "'$1'");
    const mine = require.cache[dbFile].exports, { run: mineRun, get } = mine;
    pool.query = (sql, params) => query(words(sql), params);
    Object.assign(mine, { run: (sql, params, done) => run(words(sql), params, done), get: (sql, params, done) => get(words(sql), params, done) });
    t.after(() => { pool.query = query; Object.assign(mine, { run: mineRun, get }); });
};

test('"Keep the latest" keeps the newest ones, however old they are, and the window says before what goes and what stays', async (t) => {
    inSqlite(t);
    for (let id = 1; id <= 30; id++) signOff(id, 500 - id);
    signOff(31, 400, { is_active: 0 });
    archive({ keepRecentFeedbackCount: 10 });
    assert.deepEqual((await send('GET', '/archive/update-status')).body, { success: true, moving: 20, staying: 10, archiveAfterDays: 90, keepRecentFeedbackCount: 10 });
    assert.deepEqual(await archivedIds(), [], 'asking moves nothing');
    const { status, body } = await update({ shown: { archiveAfterDays: 90, keepRecentFeedbackCount: 10 } });
    assert.deepEqual([status, body.archivedNow, body.active], [200, 20, 10]);
    assert.deepEqual(await archivedIds(), Array.from({ length: 20 }, (_, i) => i + 1));
    assert.equal((await update()).body.archivedNow, 0, 'a second run moves nothing more');
});

test('without that number the age decides', async (t) => {
    inSqlite(t);
    for (const [id, days] of [[1, 366], [2, 364], [3, 91], [4, 1]]) signOff(id, days);
    archive({ archiveAfterDays: 365 });
    assert.deepEqual([(await send('GET', '/archive/update-status')).body.moving, (await update()).body.archivedNow, await archivedIds()], [1, 1, [1]]);
    archive({ archiveAfterDays: 90 });
    assert.deepEqual([(await update()).body.archivedNow, await archivedIds()], [2, [1, 2, 3]]);
});

test('settings that nobody chose, and settings that changed behind the window, move nothing', async (t) => {
    inSqlite(t);
    signOff(1, 200);
    const nothing = async (body, pattern) => {
        for (const answer of [await update(body), ...(body ? [] : [await send('GET', '/archive/update-status')])]) {
            assert.deepEqual([answer.status, answer.body.success], [409, false]);
            assert.match(answer.body.error, pattern);
        }
        assert.deepEqual(await archivedIds(), []);
    };
    copied(true);
    await nothing(undefined, /^No feedback was moved\. The kiosk settings file \(parametersConfig\.json\) was lost/);
    copied(false, Date.now() - 10 * DAY);
    await nothing(undefined, /was lost/);
    saved({});
    fs.writeFileSync(FILE, '{"cut');
    await nothing(undefined, /could not be read: it is cut off or damaged/);
    archive({ archiveAfterDays: 90 });
    await nothing({ shown: { archiveAfterDays: 365, keepRecentFeedbackCount: 0 } }, /the archive settings were changed just now/);
    await nothing({ shown: { archiveAfterDays: 90, keepRecentFeedbackCount: 5 } }, /the archive settings were changed just now/);
    archive({ archiveAfterDays: 7 }); // typed into the file by hand
    const answer = await update();
    assert.deepEqual([answer.status, answer.body.error, await archivedIds()], [400, 'Archive timing must be 15, 30, 60, 90, 180, or 365 days', []]);
    db.before = (sql) => (/COUNT/.test(sql) ? new Error('made up') : null);
    archive({ archiveAfterDays: 90 });
    const unknown = await send('GET', '/archive/update-status');
    assert.deepEqual([unknown.status, unknown.body.error], [500, 'It is not known what would move now, so nothing was moved. Try again in a minute.']);
});
// <Jun Kai end>
