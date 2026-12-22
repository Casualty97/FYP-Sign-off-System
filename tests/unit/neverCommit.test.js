// Owner: Role 3, Jun Kai.
// Unit tests for the list of files that never go into the repo (.github/scripts/never-commit.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const NEVER = require('../../.github/scripts/never-commit');

const kind = (file) => (NEVER.find(([re]) => re.test(file)) || [])[1];

test('files that belong to one PC are named, wherever they are', () => {
    for (const [file, what] of [
        ['uploads/photos/visitor.jpg', 'visitor photos'],
        ['uploads/lost-found/item.png', 'visitor photos'],
        ['uploads/photo.gitkeep.jpg', 'visitor photos'],
        ['logs/2026-12-23.txt', 'log files'],
        ['backend/server.log', 'log files'],
        ['backend/.env', 'the real .env'],
        ['backend/.env.backup', '.env variants'],
        ['backend/certs/key.pem', 'certificates'],
        ['backend/cache/analysis.json', 'the analysis cache'],
        ['node_modules/express/index.js', 'node_modules']
    ]) assert.equal(kind(file), what, file);
    assert.match(kind('backend/data/ai-settings.json'), /^runtime settings/);
});

test('placeholders, the example settings and normal code are allowed', () => {
    for (const file of ['uploads/photos/.gitkeep', 'uploads/processed/.gitkeep', 'backend/.env.example', 'backend/config/defaults/ai-settings.json',
        'backend/core/uploadsGate.js', 'docs/features/backlog.md', 'tests/unit/photoFiles.test.js']) assert.equal(kind(file), undefined, file);
});
// <Jun Kai end>
