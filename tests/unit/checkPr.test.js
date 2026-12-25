// Owner: Role 3, Jun Kai.
// Unit tests for the rules of a pull request (.github/scripts/check-pr.js) when the list of its files is needed. The
// answer of GitHub is made here, nothing goes over the network. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', '.github', 'scripts', 'check-pr.js');
function check(answers) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pr-'));
    try {
        fs.writeFileSync(path.join(dir, 'github.js'), `const answers = ${JSON.stringify(answers)};
            global.setTimeout = (done) => { setImmediate(done); };
            global.fetch = async () => { const files = answers.length > 1 ? answers.shift() : answers[0]; return Array.isArray(files) ? { ok: true, status: 200, json: async () => files } : { ok: false, status: files, json: async () => ({}) }; };`);
        const run = spawnSync(process.execPath, ['--require', path.join(dir, 'github.js'), SCRIPT], { encoding: 'utf8', timeout: 20000,
            env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, PR_TITLE: 'fix(ci): a title that fits', PR_NUMBER: '1', PR_LABELS: '[]', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'a/b' } });
        return { code: run.status, text: run.stdout + run.stderr };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const file = (filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, patch: '' });

test('a pull request whose files cannot be listed is not called fine', () => {
    const refused = check([403]);
    assert.equal(refused.code, 1, refused.text);
    assert.match(refused.text, /could not list the files of the pull request \(HTTP 403\), so the rules for files and size were not checked/);
});

test('one short fault of GitHub gets a second try, and the rules then see the files', () => {
    const fine = check([502, [file('docs/a.md')]]);
    assert.equal(fine.code, 0, fine.text);
    const bad = check([502, [file('backend/.env')]]);
    assert.equal(bad.code, 1, bad.text);
    assert.doesNotMatch(bad.text, /could not list/);
});
// <Jun Kai end>
