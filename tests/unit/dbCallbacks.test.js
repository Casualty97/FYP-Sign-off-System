// Owner: Role 3, Jun Kai.
// The helpers of backend/core/db.js (query, get, all, run) hand their answer to a callback. Code that waits for one with
// await gets an error at once, and when the database then does not answer, nobody hears the error of that query and the
// whole server ends. Two archive routes did it. Code that wants to wait uses db.pool.promise(). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const BACKEND = path.join(__dirname, '..', '..', 'backend');
const waitsIn = (text) => text.split('\n').flatMap((line, i) => (/\bawait\s+db\.(query|get|all|run)\(/.test(line) ? [i + 1] : []));

test('no backend code waits for a callback helper of the database as if it were a promise', () => {
    assert.deepEqual(waitsIn('const rows = [];\nconst [admins] = await db.query(\n);\nawait db.pool.promise().query(sql);'), [2]);
    const found = [];
    let files = 0;
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === 'data') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!entry.name.endsWith('.js')) continue;
            files++;
            for (const line of waitsIn(fs.readFileSync(full, 'utf8'))) found.push(`${path.relative(BACKEND, full)}:${line}`);
        }
    };
    walk(BACKEND);
    assert.ok(files > 50, `${files} files were read`);
    assert.deepEqual(found, []);
});
// <Jun Kai end>
