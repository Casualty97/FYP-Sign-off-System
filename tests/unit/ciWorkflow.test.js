// Owner: Role 3, Jun Kai.
// Checks on the text of the workflow files (.github/workflows): a program that CI downloads is compared with a written
// down SHA-256 before anything unpacks or runs it, no job can be left out or skipped without ci-summary seeing it, and the
// words of ci-summary name the jobs it does not count.
// The files hold the login of the test database, so a failed check names the place and never prints the line.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JOBS } = require('../../.github/scripts/ci-summary');

const FOLDER = path.join(__dirname, '..', '..', '.github', 'workflows');
const linesOf = (name) => fs.readFileSync(path.join(FOLDER, name), 'utf8').split(/\r?\n/);

// The jobs of ci.yml: { name: { lines, needs, condition } }. Comments are left out
function readJobs(lines = linesOf('ci.yml')) {
    const jobs = {};
    let job = null;
    for (const line of lines.slice(lines.indexOf('jobs:') + 1)) {
        if (/^\s*#/.test(line)) continue;
        const start = /^ {2}([a-z-]+):$/.exec(line);
        if (start) { job = jobs[start[1]] = { lines: [], needs: [], condition: '' }; continue; }
        if (!job) continue;
        job.lines.push(line);
        const needs = /^ {4}needs: (.*?)(?: #.*)?$/.exec(line), condition = /^ {4}if: (.*?)(?: #.*)?$/.exec(line);
        if (needs) { assert.match(needs[1], /^\[[a-z-]+(, [a-z-]+)*\]$/, 'needs has to be a list on one line'); job.needs = needs[1].slice(1, -1).split(', '); }
        if (condition) job.condition = condition[1].replace(/^\$\{\{ (.*) \}\}$/, '$1');
    }
    return jobs;
}
const jobs = readJobs();

// Works out an "if:" of the workflow for one kind of run. Only the few words these conditions use are known here
function runs(condition, { event, actor, areas }) {
    if (!condition) return true;
    const words = condition.match(/'[^']*'|[A-Za-z_][\w.-]*|&&|\|\||==|!=|[()]|\S/g).map((word) => {
        const known = { 'github.event_name': event, 'github.actor': actor, 'needs.changes.outputs.backend': areas.backend, 'needs.changes.outputs.install': areas.install };
        if (word in known) return JSON.stringify(known[word]);
        assert.match(word, /^('[^']*'|&&|\|\||==|!=|[()])$/, `the condition uses "${word}", which this test does not know`);
        return word === '==' ? '===' : word === '!=' ? '!==' : word;
    });
    return new Function(`return ${words.join(' ')};`)();
}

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

test('every job of ci.yml is looked at by ci-summary or by scan-summary, and the script has a rule for each of them', () => {
    assert.ok(Object.keys(jobs).length > 10, 'the jobs were not read correctly');
    assert.deepEqual([...jobs['ci-summary'].needs].sort(), Object.keys(JOBS.required).sort());
    assert.deepEqual([...jobs['scan-summary'].needs].sort(), Object.keys(JOBS.scans).sort());
    const seen = new Set([...jobs['ci-summary'].needs, ...jobs['scan-summary'].needs, 'ci-summary', 'scan-summary']);
    assert.deepEqual(Object.keys(jobs).filter((name) => !seen.has(name)), []);
    for (const name of ['ci-summary', 'scan-summary']) {
        // with any other condition GitHub skips the summary itself when a job failed, and a skipped check counts as passed
        assert.equal(jobs[name].condition, '!cancelled()', name);
        assert.ok(jobs[name].lines.some((line) => line.trim() === `run: node .github/scripts/ci-summary.js ${name === 'ci-summary' ? 'required' : 'scans'}`), name);
        for (const env of ['NEEDS: ${{ toJSON(needs) }}', 'EVENT: ${{ github.event_name }}', 'ACTOR: ${{ github.actor }}']) assert.ok(jobs[name].lines.some((line) => line.trim() === env), `${name}: ${env}`);
    }
});

test('the condition of each job and the rule of the summary agree for every kind of run', () => {
    let compared = 0;
    for (const [name, [expects]] of [...Object.entries(JOBS.required), ...Object.entries(JOBS.scans)]) {
        for (const event of ['pull_request', 'push', 'workflow_dispatch']) for (const actor of ['a-person', 'dependabot[bot]']) for (const backend of ['true', 'false']) for (const install of ['true', 'false']) {
            const run = { event, actor, areas: { backend, install } };
            assert.equal(runs(jobs[name].condition, run), expects(run), `${name}: ${JSON.stringify(run)}`);
            compared++;
        }
    }
    assert.ok(compared > 200, `${compared} compared`);
    assert.throws(() => runs("always() && needs.static.result == 'success'", { event: 'push', actor: 'x', areas: {} }), /does not know/);
});

test('a job only asks about the result of jobs it waits for: any other answer is empty and would skip it without a word', () => {
    let asked = 0;
    for (const [name, job] of Object.entries(jobs)) for (const line of job.lines) for (const [, other] of line.matchAll(/\bneeds\.([a-z-]+)/g)) {
        asked++;
        assert.ok(job.needs.includes(other), `${name} asks about ${other} and does not wait for it`);
    }
    assert.ok(asked >= 4, `${asked} questions found`);
    for (const [name, job] of Object.entries(jobs)) for (const other of job.needs) assert.ok(jobs[other], `${name} waits for ${other}, which is no job`);
});

test('nothing in ci.yml lets a failed step pass, except the first try of the MySQL setup, which is done again', () => {
    const found = Object.entries(jobs).flatMap(([name, job]) => job.lines.map((line, i) => [name, job.lines[i - 3], line]).filter(([, , line]) => /continue-on-error/.test(line)));
    assert.equal(found.length, 1);
    assert.equal(found[0][0], 'smoke');
    assert.equal(found[0][1].trim(), '- id: mysql-first-try');
    assert.ok(jobs.smoke.lines.some((line) => line.trim() === "- if: steps.mysql-first-try.outcome == 'failure'"));
});

test('the unit tests run in parts that together are the whole, and every part passes on what it ran', () => {
    for (const name of ['unit', 'unit-windows']) {
        const lines = jobs[name].lines.map((line) => line.trim());
        const parts = JSON.parse(lines.find((line) => line.startsWith('part: ')).slice(6));
        assert.deepEqual(parts, parts.map((_, i) => i + 1));
        assert.ok(lines.includes('fail-fast: false'));
        assert.deepEqual(lines.filter((line) => /^part\d+: /.test(line)), parts.map((n) => `part${n}: \${{ steps.tests.outputs.part${n} }}`));
        assert.ok(lines.includes('id: tests'));
        // the number of parts comes from the matrix, so it cannot be another one than the parts there are
        assert.ok(lines.includes('run: npm run test:unit -- --part ${{ matrix.part }}/${{ strategy.job-total }}'));
    }
    assert.ok(jobs['unit-windows'].lines.some((line) => line.trim() === 'runs-on: windows-latest'));
    assert.equal(require('../../package.json').scripts['test:unit'], 'node tests/run-unit.js');
});

test('the smoke test says on each system that it got through all its steps', () => {
    const lines = jobs.smoke.lines.map((line) => line.trim());
    for (const system of ['Linux', 'Windows']) assert.ok(lines.includes(`${system}: \${{ steps.end.outputs.${system} }}`), system);
    const end = lines.indexOf('id: end');
    assert.ok(end > 0 && lines[end + 2] === 'run: echo "$RUNNER_OS=done" >> "$GITHUB_OUTPUT"');
    // only the upload of the log comes after it, and it has no condition of its own
    assert.deepEqual(lines.slice(end).filter((line) => line.startsWith('- ')), ['- uses: actions/upload-artifact@v7']);
    assert.ok(!lines.slice(end - 1, end + 3).some((line) => line.startsWith('if:')));
});

test('the page scan works through the same list of pages that its report expects', () => {
    const lines = jobs['app-scan'].lines, start = lines.indexOf('      ZAP_PAGES: |');
    const pages = lines.slice(start + 1).filter((line, i, rest) => rest.slice(0, i + 1).every((one) => /^ {8}\S/.test(one))).map((line) => line.trim());
    assert.deepEqual(pages.map((page) => page.split('=')[0]), ['admin-login', 'admin-feedback', 'admin-pledgeboard', 'admin-tree', 'kiosk-feedback']);
    assert.ok(lines.some((line) => /^ +(echo "\$ZAP_PAGES" \||done <<< "\$ZAP_PAGES"$)/.test(line)), 'the scan step does not read ZAP_PAGES');
    assert.ok(lines.some((line) => line.trim() === 'run: node .github/scripts/scan-report.js zap zap'));
});

test('the last words of ci-summary name exactly the jobs it does not count', () => {
    const notCounted = Object.keys(jobs).filter((name) => !name.endsWith('-summary') && !jobs['ci-summary'].needs.includes(name));
    const words = fs.readFileSync(path.join(FOLDER, '..', 'scripts', 'ci-summary.js'), 'utf8').split(/\r?\n/).filter((line) => line.includes('Not part of this check')).join(' ');
    assert.deepEqual(Object.keys(jobs).filter((name) => words.includes(name)).sort(), notCounted.sort());
    assert.ok(notCounted.length > 0);
});
// <Jun Kai end>
