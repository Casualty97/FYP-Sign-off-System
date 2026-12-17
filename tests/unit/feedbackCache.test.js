// Owner: Role 3, Jun Kai.
// The Feedback Reports answer cache (backend/features/analysis/cacheStore.js) after the cache key version went to 2:
// an answer cached under version 1 is not served and is removed from the file and the table when the cache loads, a
// fresh answer replaces any other copy of the same comment for the same model instead of adding a second one, and only
// one of the three answers is ever stored. The database module and the cache folder are fakes, so nothing here touches
// a real database or the checkout's cache file.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-cache-'));
const queries = [];
let failDeletes = false;
const fakeDb = {
    pool: {
        promise: () => ({
            query: async (sql, params) => {
                const text = String(sql).replace(/\s+/g, ' ').trim();
                queries.push({ sql: text, params });
                if (failDeletes && text.startsWith('DELETE')) throw new Error('database unavailable');
                return [[]];
            }
        })
    }
};
// put the fakes in the module cache first, so the store never loads the real database or paths modules
function stub(relative, exports) {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
stub('../../backend/core/db', fakeDb);
stub('../../backend/core/paths', { CACHE: dir });
const store = require('../../backend/features/analysis/cacheStore');

const oldKey = (mode, model, text) => crypto.createHash('sha256').update([1, mode, model, text].join('|')).digest('hex');
const oldEntry = (mode, modelName, text, sentiment, cacheKey = oldKey(mode, modelName, text)) => ({
    cacheKey, mode, modelName, normalizedText: text, sourceText: text, sentiment,
    hitCount: 3, analyzedAt: '2026-11-01 10:00:00', lastUsedAt: '2026-11-02 10:00:00'
});
const cacheFile = path.join(dir, 'feedback-analysis-cache.json');
const entriesInFile = () => Object.values(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).entries);
const seedFile = (entries) => fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, entries: Object.fromEntries(entries.map((e) => [e.cacheKey, e])) }));
const deletesOf = () => queries.filter((q) => q.sql.startsWith('DELETE FROM feedback_analysis_cache WHERE cache_key IN'));

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('answers cached under version 1 are dropped on load and never served, and a fresh answer replaces the other copy', async () => {
    const seeded = [
        oldEntry('qwen', 'qwen2.5:3b', 'great day', 'neutral'), // could be a failed call counted as neutral
        oldEntry('gemma', 'gemma2:2b', 'great day', 'positive'), // another model's copy of the same comment
        oldEntry('qwen', 'qwen2.5:3b', 'long queue', 'negative'), // a comment nobody asked about again
        oldEntry('qwen', 'qwen2.5:3b', 'great day', 'neutral', 'a-key-of-no-known-version') // kept: not a version 1 key
    ];
    seedFile(seeded);

    assert.notEqual(store.buildCacheKey('qwen', 'qwen2.5:3b', 'great day'), seeded[0].cacheKey, 'the key version changed');
    const before = await store.getMany('qwen', 'qwen2.5:3b', ['Great day', 'long queue']);
    assert.equal(before.size, 0, 'no version 1 answer is served');
    assert.deepEqual(entriesInFile().map((e) => e.cacheKey), [seeded[3].cacheKey], 'loading removes the version 1 entries from the file, and only those');
    assert.deepEqual(deletesOf().map((q) => q.params), [[seeded.slice(0, 3).map((e) => e.cacheKey)]], 'and from the table, by their keys only');

    queries.length = 0;
    await store.saveMany([
        { mode: 'qwen', modelName: 'qwen2.5:3b', text: 'Great day', sentiment: 'positive' },
        { mode: 'qwen', modelName: 'qwen2.5:3b', text: 'so so', sentiment: undefined },
        { mode: 'qwen', modelName: 'qwen2.5:3b', text: 'meh', sentiment: 'mixed' }
    ]);

    const after = entriesInFile();
    const qwenGreat = after.filter((e) => e.mode === 'qwen' && e.normalizedText === 'great day');
    assert.equal(qwenGreat.length, 1, 'one copy of the comment for this model, not two');
    assert.equal(qwenGreat[0].sentiment, 'positive');
    assert.equal(qwenGreat[0].cacheKey, store.buildCacheKey('qwen', 'qwen2.5:3b', 'great day'));
    assert.ok(!after.some((e) => ['so so', 'meh'].includes(e.normalizedText)), 'a missing or unknown answer is never stored');
    assert.equal(after.length, 1);

    assert.deepEqual(deletesOf().map((q) => q.params), [[[seeded[3].cacheKey]]], 'the replaced row is removed from the table by its key only');
    const insert = queries.find((q) => q.sql.startsWith('INSERT INTO feedback_analysis_cache'));
    assert.deepEqual(insert.params[0].map((row) => [row[3], row[5]]), [['great day', 'positive']]);

    // the next start keeps the answer saved under the current version and has nothing to remove
    queries.length = 0;
    await store.reloadCache();
    assert.equal(deletesOf().length, 0);
    const hits = await store.getMany('qwen', 'qwen2.5:3b', ['great day']);
    assert.equal(hits.get('great day').sentiment, 'positive');
    assert.ok(!Object.keys(require.cache).some((file) => /[\\/]mysql2[\\/]/.test(file)), 'the real database driver was never loaded');
});

test('a failed table delete does not stop the cache from loading', async () => {
    seedFile([oldEntry('gemma', 'gemma2:2b', 'nice staff', 'positive')]);
    failDeletes = true;
    try {
        assert.equal(await store.reloadCache(), 'both');
    } finally {
        failDeletes = false;
    }
    assert.equal(deletesOf().length > 0, true, 'the delete was tried');
    assert.deepEqual(entriesInFile(), [], 'the file copy is still removed');
    assert.equal((await store.getMany('gemma', 'gemma2:2b', ['nice staff'])).size, 0);
});
// <Jun Kai end>
