// Owner: Role 3, Jun Kai.
// Checks on the text of the workflow files (.github/workflows): a program that CI downloads is compared with a written
// down SHA-256 before anything unpacks or runs it, and the last words of ci-summary name the jobs it does not count.
// The files hold the login of the test database, so a failed check names the place and never prints the line.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const FOLDER = path.join(__dirname, '..', '..', '.github', 'workflows');
const linesOf = (name) => fs.readFileSync(path.join(FOLDER, name), 'utf8').split(/\r?\n/);

test('a program that a workflow downloads from a release is checked before anything uses it', () => {
    let downloads = 0;
    for (const name of fs.readdirSync(FOLDER)) {
        const lines = linesOf(name);
        lines.forEach((line, i) => {
            if (!/\b(curl|wget)\b.*\/releases\/download\//.test(line)) return;
            downloads++;
            const target = (/ -o (\S+)/.exec(line) || [])[1];
            assert.ok(target, `${name}:${i + 1} does not say into which file it downloads`);
            const firstUse = lines.slice(i + 1).find((next) => next.includes(target)) || '';
            const check = /^\s*echo "[0-9a-f]{64} {2}(\S+)" \| sha256sum --check --strict$/.exec(firstUse);
            assert.ok(check && check[1] === target, `${name}:${i + 1} downloads ${target}, and the first line that uses it does not check its SHA-256`);
        });
    }
    assert.ok(downloads > 0, 'no download was found, so nothing was checked');
});

test('the last words of ci-summary name exactly the jobs it does not count', () => {
    const lines = linesOf('ci.yml');
    const jobs = lines.slice(lines.indexOf('jobs:')).map((line) => /^ {2}([a-z-]+):$/.exec(line)).filter(Boolean).map((found) => found[1]);
    const summary = lines.slice(lines.indexOf('  ci-summary:'));
    const needs = summary.map((line) => /^ {4}needs: \[([^\]]+)\]/.exec(line)).find(Boolean)[1].split(',').map((job) => job.trim());
    assert.ok(needs.every((job) => jobs.includes(job)) && jobs.includes('ci-summary'), 'the jobs were not read correctly');
    const notCounted = jobs.filter((job) => job !== 'ci-summary' && !needs.includes(job));
    const words = summary.filter((line) => /^\s*echo "/.test(line) && !/RESULTS|::error::/.test(line)).join(' ');
    assert.deepEqual(jobs.filter((job) => words.includes(job)).sort(), notCounted.sort());
});
// <Jun Kai end>
