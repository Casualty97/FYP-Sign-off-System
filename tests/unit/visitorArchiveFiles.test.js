// Owner: Role 3, Jun Kai.
// Unit tests for the count of archive files on the Visitor Data Archive page: a file the database lists as kept and that
// is not on the disk any more is never counted as kept. The database is a stand in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'va-files-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));
// before the archive is loaded: never the settings of this PC, and never a real database
require('../../backend/core/paths').dataFile = (name) => path.join(TMP, 'settings', name);
const dbFile = require.resolve('../../backend/core/db');
const archives = [];
const listed = () => archives.filter((row) => row.file_state === 'present');
const query = async (sql) => {
    if (/COUNT\(\*\) AS runs/.test(sql)) return [{ runs: archives.length, files: listed().length, bytes: listed().reduce((sum, row) => sum + row.file_size, 0) }];
    if (/FROM visitor_archives WHERE file_state = 'present'/.test(sql)) return listed();
    if (/FROM visitor_archives/.test(sql)) return archives.slice(-1);
    if (/COUNT\(\*\) AS n/.test(sql)) return [{ n: 0, oldest: null, visitors: 0, photos: 0 }];
    return [];
};
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query, pool: { promise: () => ({ query: async (sql) => [await query(sql)] }) } } };
const runner = require('../../backend/features/archive/visitorRunner');

const row = (id, name, extra = {}) => ({ id, status: 'done', delete_records: 1, started_at: new Date(), finished_at: new Date(), folder: TMP, file_name: name, file_size: 1000 * id, file_state: 'present', ...extra });

const page = vm.createContext({});
const source = fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8').replace(/\r\n/g, '\n');
const part = (start, end) => { const from = source.indexOf(start); assert.ok(from >= 0, start); return source.slice(from, source.indexOf(end, from) + end.length); };
vm.runInContext([part('const vaNum = ', ';\n'), part('const vaPlural = ', ';\n'), part('function vaBytes(', '\n}'), part('function vaHistoryTotals(', '\n}')].join('\n'), page);

test('a file that is gone from the disk is not counted as kept, and is named on its own', async () => {
    fs.writeFileSync(path.join(TMP, 'one.zip'), 'x');
    archives.push(row(1, 'one.zip'), row(2, 'gone.zip'), row(3, 'expired.zip', { file_state: 'expired' }), row(4, null, { status: 'failed' }));
    const { totals, presentFiles } = await runner.overview();
    assert.deepEqual(totals, { runs: 4, files: 1, bytes: 1000, missing: 2 }, 'one is there, one was deleted by hand and one has no name');
    assert.equal(presentFiles.length, 3);
    assert.ok(!presentFiles.some((file) => 'folder' in file || 'file_name' in file), 'the page is not sent the folder and the name of every file');
    assert.equal(page.vaHistoryTotals(totals), '4 archives · 1 file kept (1000 B) · 2 files not found on the disk');
});

test('the line over the history in every state', () => {
    const line = (totals) => page.vaHistoryTotals(totals);
    assert.equal(line({}), '');
    assert.equal(line({ runs: 2, files: 2, bytes: 2048, missing: 0 }), '2 archives · 2 files kept (2.0 KB)');
    assert.equal(line({ runs: 2, files: 0, bytes: 0, missing: 0 }), '2 archives · no files kept');
    assert.equal(line({ runs: 1, files: 0, bytes: 0, missing: 1 }), '1 archive · no files kept · 1 file not found on the disk');
    assert.match(source, /vaSetText\('va-history-totals', vaHistoryTotals\(totals\)\);/);
});
// <Jun Kai end>
