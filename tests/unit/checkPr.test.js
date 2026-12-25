// Owner: Role 3, Jun Kai.
// Unit tests for the rules of a pull request (.github/scripts/check-pr.js) of its title and its files. The
// answer of GitHub is made here, nothing goes over the network. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', '.github', 'scripts', 'check-pr.js');
function check(answers, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pr-'));
    try {
        fs.writeFileSync(path.join(dir, 'github.js'), `const answers = ${JSON.stringify(answers)};
            global.setTimeout = (done) => { setImmediate(done); };
            global.fetch = async () => { const files = answers.length > 1 ? answers.shift() : answers[0]; return Array.isArray(files) ? { ok: true, status: 200, json: async () => files } : { ok: false, status: files, json: async () => ({}) }; };`);
        const run = spawnSync(process.execPath, ['--require', path.join(dir, 'github.js'), SCRIPT], { encoding: 'utf8', timeout: 20000,
            env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, PR_TITLE: 'fix(ci): a title that fits', PR_NUMBER: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'a/b', ...env } });
        return { code: run.status, text: run.stdout + run.stderr };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const file = (filename) => ({ filename, status: 'modified', additions: 1, deletions: 0, patch: '' });

test('a pull request whose files cannot be listed is not called fine', () => {
    const refused = check([403]);
    assert.equal(refused.code, 1, refused.text);
    assert.match(refused.text, /could not list the files of the pull request \(HTTP 403\), so the rules for files and size were not checked/);
});

test('without the number of the pull request or the access to GitHub the check is not called fine', () => {
    for (const env of [{ PR_NUMBER: '' }, { GITHUB_TOKEN: '' }]) assert.match(check([[file('docs/a.md')]], env).text, /1 problem\(s\)/);
});

test('the files after the first hundred and renamed files are looked at, and every forbidden path has an example here', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => file(`docs/${i}.md`));
    assert.match(check([hundred, [file('backend/.env')]]).text, /101 files[\s\S]*1 problem/);
    assert.equal(check([[{ ...file('backend/.env'), status: 'renamed' }]]).code, 1);
    assert.equal(check([[{ ...file('backend/.env'), status: 'removed' }]]).code, 0);
    const examples = ['uploads/a.jpg', 'a.log', 'logs/a.txt', 'backend/.env', 'backend/.env.local', 'backend/certs/a.pem', 'backend/cache/a.json', 'backend/data/a.json', 'a/node_modules/b.js'];
    assert.equal(examples.length, require('../../.github/scripts/never-commit').length);
    for (const name of examples) assert.match(check([[file(name)]]).text, /must not be committed/, name);
});

test('one short fault of GitHub gets a second try, and the rules then see the files', () => {
    const fine = check([502, [file('docs/a.md')]]);
    assert.equal(fine.code, 0, fine.text);
    const bad = check([502, [file('backend/.env')]]);
    assert.equal(bad.code, 1, bad.text);
    assert.doesNotMatch(bad.text, /could not list/);
});

test('each rule of the title and of the files names what is wrong', () => {
    const says = (expected, files, env) => { const run = check([files], env); assert.equal(run.code, 1, run.text); assert.match(run.text, expected); };
    const fine = [file('docs/a.md')];
    says(/must look like/, fine, { PR_TITLE: 'Fixed the archive page' });
    says(/type "wish" is not one of/, fine, { PR_TITLE: 'wish(ci): a title that fits' });
    says(/scope "nowhere" is not one of/, fine, { PR_TITLE: 'fix(nowhere): a title that fits' });
    says(/too short/, fine, { PR_TITLE: 'fix(ci): short' });
    says(/must not be committed/, [file('backend/.env')]);
    const big = [{ ...file('docs/a.md'), additions: 1000, deletions: 501 }], routes = [file('tests/contracts/routes.snapshot.txt')];
    says(/1501 changed lines/, big);
    says(/the route table changed but no test changed/, routes);
    assert.equal(check([big], { PR_LABELS: 'big-change' }).code, 0);
    assert.equal(check([[{ ...big[0], deletions: 500 }]]).code, 0, '1500 lines are allowed');
    assert.equal(check([[...routes, file('tests/smoke.js')]]).code, 0);
});
// <Jun Kai end>
