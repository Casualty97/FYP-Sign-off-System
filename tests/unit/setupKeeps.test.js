// Owner: Role 3, Jun Kai.
// The setup scripts never delete the records of a kiosk by accident (scripts/setup), and uninstall -RemoveData never deletes an
// archive zip (scripts/install/setup.js). The real scripts run as programs of their own; only MySQL is a stand in, so no
// database can be reached. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const { emptyFolder, dataRemoval } = require('../../scripts/install/setup');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-keeps-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// Loaded before the script: MySQL with the tables of WORLD ({ table: rows, or null when it cannot be counted })
const STAND_IN = path.join(DIR, 'stand-in.js');
fs.writeFileSync(STAND_IN, `
const Module = require('module'), fs = require('fs');
const world = JSON.parse(process.env.WORLD), said = (line) => fs.appendFileSync(process.env.SAID, line + '\\n');
const wrong = (code) => Object.assign(new Error(code), { code });
function rows(sql, values = []) {
    const text = sql.replace(/\\s+/g, ' ').trim();
    said(text);
    const table = /FROM (\\w+)/.exec(text)?.[1];
    if (world.fails === text) throw wrong('ER_MADE_UP');
    if (/information_schema/.test(text)) return Object.keys(world.tables).map((name) => ({ name }));
    if (/COUNT\\(\\*\\) AS n FROM \\?\\?/.test(text)) { if (world.tables[values[1]] === null) throw wrong('ER_CRASHED'); return [{ n: world.tables[values[1]] }]; }
    if (/^SELECT COUNT/.test(text)) return [{ [/as (\\w+)/i.exec(text)[1]]: world.tables[table] ?? 0 }];
    if (/^DELETE/.test(text)) { if (!migrated && !(table in world.tables)) throw wrong('ER_NO_SUCH_TABLE'); return { affectedRows: world.tables[table] }; }
    if (/^SHOW VARIABLES/.test(text)) return [{ Value: 'ON' }];
    return /^(SHOW|DESCRIBE)/.test(text) ? [{ Field: 'x' }] : {};
}
const connection = (options) => { said('connect ' + options.host + ' ' + options.port + ' ' + options.database); return {
    query(sql, values, done) {
        const last = [values, done].find((one) => typeof one === 'function');
        const answer = (async () => rows(sql, Array.isArray(values) ? values : []))();
        if (last) answer.then((result) => last(null, result), last); else return answer.then((result) => [result]);
    },
    promise() { return { query: this.query }; }, connect(done) { setImmediate(done, null); }, end: () => Promise.resolve()
}; };
const load = Module._load;
Module._load = function (name, ...rest) {
    if (name === 'mysql2') return { createConnection: connection };
    if (name === 'mysql2/promise') return { createConnection: async (options) => connection(options) };
    if (name === 'dotenv') return { config() {} };
    return load.call(this, name, ...rest);
};
let migrated = false;
require('child_process').spawnSync = () => { said('migrate'); migrated = true; return { status: 0 }; };
`);

// runs a script and types the answers, each when its question is there; null closes the input
function run(script, tables, answers, { env = {}, fails } = {}) {
    const said = path.join(DIR, 'said.txt');
    fs.writeFileSync(said, '');
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ['--require', STAND_IN, path.join(ROOT, 'scripts/setup', script)], { env: { PATH: process.env.PATH, WORLD: JSON.stringify({ tables, fails }), SAID: said, ...env } });
        let out = '', seen = 0;
        const read = (chunk) => {
            out += chunk;
            if (!answers.length || !/(root password: |to stop: )$/.test(out.slice(seen))) return;
            seen = out.length;
            const answer = answers.shift();
            if (answer === null) child.stdin.end(); else child.stdin.write(`${answer}\n`);
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('exit', (code) => resolve({ code, out, asked: fs.readFileSync(said, 'utf8').trim().split('\n') }));
    });
}
const changes = (asked) => asked.filter((sql) => !/^(SELECT|SHOW|DESCRIBE|connect)/.test(sql));
const KIOSK = { feedback: 120, users: 98, lost_found_reports: 1, admin_users: 3, questions: 5, visitor_archives: null };

test('a second setup says what the database holds, and only its name typed again lets it go on', async () => {
    for (const word of ['', 'yes', 'DP_KIOSK_DB', 'dp_kiosk', null]) {
        const { code, out, asked } = await run('Datastore_Assembly.js', KIOSK, ['', word]);
        assert.deepEqual([code, changes(asked)], [1, []], `"${word}" changes nothing, not even the login of the kiosk`);
        assert.match(out, /holds 120 sign offs, 98 visitors, 1 lost and found report, lines in the archive history \(it is not known how many\), 3 admin accounts\./);
        assert.match(out, /npm run db:migrate/);
        assert.match(out, /Stopped\. Nothing was changed\./);
    }
    const { code, asked } = await run('Datastore_Assembly.js', KIOSK, ['', 'dp_kiosk_db']);
    assert.equal(code, 0);
    assert.deepEqual([changes(asked)[0], asked.includes('migrate')], ['DROP DATABASE dp_kiosk_db', true], 'the whole database goes, with its list of migrations, so nothing stays half');
});

test('a first setup asks nothing more, and tables that nobody knows are not nothing', async () => {
    const first = await run('Datastore_Assembly.js', {}, ['']);
    assert.equal(first.code, 0);
    assert.ok(!first.asked.some((sql) => /^DROP DATABASE/.test(sql)));
    assert.ok(!/to stop:/.test(first.out));
    const other = await run('Datastore_Assembly.js', { something: 4 }, ['', '']);
    assert.deepEqual([other.code, changes(other.asked)], [1, []]);
    assert.match(other.out, /holds tables, but none that this script knows/);
});

const TESTS = { users: 2, feedback: 3, audit_logs: 4, pledge_likes: 5, lost_found_reports: 7, submission_traces: 1, visitor_archives: 2, admin_users: 1, incidents: 1 };
const PLACE = { DB_HOST: '127.0.0.1', DB_PORT: '3307', DB_NAME: 'dp_kiosk_test' };

test('the script that empties the database uses the port of the settings, names the database and wants its name', async () => {
    for (const word of ['yes', '', 'dp_kiosk_db', null]) {
        const { asked, out } = await run('Purge_Actuator.js', TESTS, [word], { env: PLACE });
        assert.deepEqual([asked[0], changes(asked)], ['connect 127.0.0.1 3307 dp_kiosk_test', []], `"${word}"`);
        assert.match(out, /dp_kiosk_test on 127\.0\.0\.1, port 3307/);
        assert.match(out, /Cancelled\. No data was deleted\./);
    }
    assert.equal((await run('Purge_Actuator.js', TESTS, ['']))?.asked[0], 'connect localhost 3306 dp_kiosk_db');
});

test('after emptying it says what is still there, and what could not be cleared', async () => {
    const { code, out, asked } = await run('Purge_Actuator.js', TESTS, ['dp_kiosk_test'], { env: PLACE });
    assert.equal(code, 0);
    assert.equal(changes(asked).filter((sql) => /^DELETE/.test(sql)).length, 10);
    assert.match(out, /Still there: 7 lost and found reports, 1 trace of a sign off, 2 lines in the archive history, 1 admin account, \d+ files in uploads\/photos and uploads\/processed, the archive zips\./);
    assert.ok(!/ALL DATA CLEARED|now empty/.test(out));
    const part = await run('Purge_Actuator.js', TESTS, ['dp_kiosk_test'], { env: PLACE, fails: 'DELETE FROM incidents' });
    assert.equal(part.code, 1);
    assert.match(part.out, /Not cleared: incidents\. Run this script again\./);
    for (const table of ['pledge_likes', 'audit_logs', 'feedback', 'users']) {
        const stopped = await run('Purge_Actuator.js', TESTS, ['dp_kiosk_test'], { env: PLACE, fails: `DELETE FROM ${table}` });
        assert.equal(stopped.code, 1, table);
        assert.ok(!/are deleted\./.test(stopped.out), table);
    }
});

test('removing the data of a kiosk keeps every archive zip, wherever the archive folder was', () => {
    const data = path.join(DIR, 'data');
    const files = ['parametersConfig.json', 'archives/visitor-archive-2026-01-01-0900.zip', 'key-rotation/old-key-1.txt', 'my zips/2026/visitor-archive-2026-02-01-0900.zip', 'my zips/2026/visitor-archive-2026-02-01-0900.zip.sha256',
        'my zips/2026/visitor-archive-2026-03-01-0900.zip.partial', 'my zips/list.txt', 'RENAMED.ZIP', 'pending-audit/1.json', 'my zips/key-rotation/x.txt'];
    for (const name of files) { fs.mkdirSync(path.dirname(path.join(data, name)), { recursive: true }); fs.writeFileSync(path.join(data, name), 'x'); }
    const outside = path.join(DIR, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'mine.txt'), 'x');
    fs.symlinkSync(outside, path.join(data, 'link'), 'junction');
    const here = () => fs.readdirSync(data, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => path.relative(data, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
    const { keep } = dataRemoval(['backend/data'])[0];
    const folders = [data, path.join(data, 'my zips/2026')].sort();
    const before = here();
    assert.deepEqual([emptyFolder(data, keep, false).sort(), here()], [folders, before], 'a dry run only looks');
    assert.deepEqual(emptyFolder(data, keep).sort(), folders);
    assert.deepEqual(here(), ['RENAMED.ZIP', 'archives/visitor-archive-2026-01-01-0900.zip', 'key-rotation/old-key-1.txt', 'my zips/2026/visitor-archive-2026-02-01-0900.zip', 'my zips/2026/visitor-archive-2026-02-01-0900.zip.sha256']);
    assert.deepEqual(fs.readdirSync(data).sort(), ['RENAMED.ZIP', 'archives', 'key-rotation', 'my zips'], 'empty folders go');
    assert.ok(fs.existsSync(path.join(outside, 'mine.txt')), 'what a link points to is not in this folder');
});
// <Jun Kai end>
