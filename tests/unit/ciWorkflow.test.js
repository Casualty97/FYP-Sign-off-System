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
const crypto = require('crypto');
const { JOBS, byHandOnBranch } = require('../../.github/scripts/ci-summary');
const { readPages } = require('../../.github/scripts/scan-pages');
const { makeCopy, removeCopy } = require('../../scripts/load-lab/parts');

const FOLDER = path.join(__dirname, '..', '..', '.github', 'workflows');
const linesOf = (name) => fs.readFileSync(path.join(FOLDER, name), 'utf8').split(/\r?\n/);

// A step, or the lines under "with:", can carry a mark (&name) and stand in another place as *name. Both places get the lines here
function unfold(lines) {
    const all = [...lines], marked = {};
    for (let i = 0; i < all.length; i++) {
        const [, start, kind, name] = /^( {6}- | {8}with: )([&*])([\w-]+)$/.exec(all[i]) || [];
        if (!name) continue;
        const end = all.findIndex((line, at) => at > i && line.trim() && line.search(/\S/) <= start.search(/\S/));
        if (kind === '&') marked[name] = all.slice(i + 1, end < 0 ? all.length : end);
        assert.ok(marked[name], `*${name} stands for nothing`);
        const [first, ...rest] = marked[name], step = start.endsWith('- ');
        all.splice(i, kind === '&' ? marked[name].length + 1 : 1, ...(step ? [start + first.trim(), ...rest] : ['        with:', first, ...rest]));
    }
    return all;
}

// The jobs of a workflow file: { name: { lines, needs, condition } }. Comments are left out
function readJobs(lines = linesOf('ci.yml')) {
    const jobs = {};
    let job = null;
    for (const line of unfold(lines.slice(lines.indexOf('jobs:') + 1).filter((one) => !/^\s*#/.test(one)))) {
        const start = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/.exec(line);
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
// the same for every workflow file: [file, name of the job, job, its steps]
const everyJob = () => fs.readdirSync(FOLDER).flatMap((file) => Object.entries(readJobs(linesOf(file))).map(([name, job]) => [file, name, job, stepsOf(name, { [name]: job })]));
const isCheckout = (step) => step.some((line) => /^uses: actions\/checkout@/.test(line));

// Works out an "if:" of the workflow for one kind of run. Only the few words these conditions use are known here
function runs(condition, { event, actor, areas, ref, scope }) {
    if (!condition) return true;
    const words = condition.match(/'[^']*'|[A-Za-z_][\w.-]*|&&|\|\||==|!=|[()]|\S/g).map((word) => {
        const known = { 'github.event_name': event, 'github.actor': actor, 'github.ref': ref, 'inputs.scope': scope, 'needs.changes.outputs.backend': areas.backend, 'needs.changes.outputs.install': areas.install };
        if (word in known) return String(JSON.stringify(known[word]));
        assert.match(word, /^('[^']*'|&&|\|\||==|!=|[()!,]|startsWith)$/, `the condition uses "${word}", which this test does not know`);
        return word === '==' ? '===' : word === '!=' ? '!==' : word;
    });
    return new Function('startsWith', `return ${words.join(' ')};`)((text, start) => text.startsWith(start));
}

const INSTALLER = ['installer-checks', 'package', 'power-cut', 'put-back'];
// Every kind of run, and whether it may leave out the installer jobs when no changed file can reach them
const KINDS = [
    [{ event: 'pull_request', ref: 'refs/pull/7/merge', scope: '' }, true],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/fix/a', scope: 'change' }, true],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/main-2', scope: 'change' }, true],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/fix/a', scope: 'everything' }, false],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/fix/a', scope: '' }, false],
    [{ event: 'workflow_dispatch', ref: 'refs/heads/main', scope: 'change' }, false],
    [{ event: 'workflow_dispatch', ref: 'refs/tags/build-1', scope: 'change' }, false],
    [{ event: 'push', ref: 'refs/heads/main', scope: '' }, false],
    [{ event: 'schedule', ref: 'refs/heads/main', scope: '' }, false],
];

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
        for (const [kind, less] of KINDS) for (const actor of ['a-person', 'dependabot[bot]']) for (const backend of ['true', 'false', '']) for (const install of ['true', 'false', '']) {
            const run = { ...kind, actor, areas: { backend, install } };
            assert.equal(runs(jobs[name].condition, run), expects(run), `${name}: ${JSON.stringify(run)}`);
            // written down a second time here, because the workflow and the script could be wrong in the same way
            const mayBeLeftOut = name === 'pr-rules' || (INSTALLER.includes(name) ? less : name === 'app-scan' && kind.event === 'pull_request');
            if (!mayBeLeftOut) assert.equal(expects(run), true, `${name} has to run: ${JSON.stringify(run)}`);
            compared++;
        }
    }
    assert.ok(compared > 2000, `${compared} compared`);
    for (const [kind, less] of KINDS) assert.equal(byHandOnBranch(kind), less && kind.event !== 'pull_request', JSON.stringify(kind));
    assert.ok(jobs['ci-summary'].lines.includes('          REF: ${{ github.ref }}') && jobs['ci-summary'].lines.includes('          SCOPE: ${{ inputs.scope }}'));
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

test('only a first try may fail without ending its job, and the step after it does the same thing again', () => {
    const tries = [], others = [];
    let said = 0;
    for (const [file, name, job, steps] of everyJob()) {
        said += job.lines.filter((line) => line.includes('continue-on-error')).length;
        steps.forEach((step, i) => {
            if (!step.includes('continue-on-error: true')) return;
            const id = (step.find((line) => line.startsWith('id: ')) || '').slice(4);
            if (!id.endsWith('-first-try')) { others.push(`${file} ${name}: ${step.find((line) => line.startsWith('name: '))}`); return; }
            tries.push(`${file} ${name}: ${id}`);
            assert.deepEqual(steps[i + 1], [`if: steps.${id}.outcome == 'failure'`, ...step.filter((line) => !/^(id|if|continue-on-error): /.test(line))], `${file} ${name}: the step after ${id} is not its second try`);
        });
    }
    assert.deepEqual(tries.sort(), ['capacity.yml capacity: checkout-first-try', 'capacity.yml long-run: checkout-first-try',
        'ci.yml installer-checks: checkout-first-try', 'ci.yml package: checkout-first-try', 'ci.yml power-cut: checkout-first-try', 'ci.yml put-back: checkout-first-try',
        'ci.yml smoke: checkout-first-try', 'ci.yml smoke: mysql-first-try', 'ci.yml unit-windows: checkout-first-try', 'release.yml build: checkout-first-try']);
    // neither of these two can stop a merge: the hourly upload of the long run, and the weekly look that opens an issue
    assert.deepEqual(others.sort(), [...Array(6).fill('capacity.yml long-run: name: Keep the rows so far'),
        'maintenance.yml audit-and-links: name: Check that every pinned CDN file still exists', 'maintenance.yml audit-and-links: name: npm audit (high and critical)']);
    assert.equal(said, tries.length + others.length, 'continue-on-error stands in another place too');
});

test('git can freeze on Windows, so every checkout there has a time limit and one second try', () => {
    const found = [], rules = (step) => step.filter((line) => /^(id|if|timeout-minutes|continue-on-error): /.test(line));
    for (const [file, name, job, steps] of everyJob()) {
        if (job.lines.includes('    runs-on: ubuntu-latest')) continue;
        found.push(`${file} ${name}`);
        assert.deepEqual(steps.filter(isCheckout).map(rules), [['id: checkout-first-try', 'timeout-minutes: 3', 'continue-on-error: true'], ["if: steps.checkout-first-try.outcome == 'failure'", 'timeout-minutes: 3']], `${file} ${name}`);
    }
    assert.deepEqual(found.sort(), ['capacity.yml capacity', 'capacity.yml long-run', 'ci.yml installer-checks', 'ci.yml package', 'ci.yml power-cut', 'ci.yml put-back', 'ci.yml smoke', 'ci.yml unit-windows', 'release.yml build']);
});

test('the unit tests and the long install tests run in parts that together are the whole, and every part passes on what it ran', () => {
    for (const [name, step, command] of [['unit', 'tests', 'run: npm run test:unit -- --part'], ['unit-windows', 'tests', 'run: npm run test:unit -- --part'], ['power-cut', 'cuts', '.\\tests\\install\\power-cut.test.ps1 -Part'],
        ['package', 'flow', '.\\tests\\install\\package-flow.ps1 -Dist C:\\rpkb\\dist -Part'], ['put-back', 'back', '.\\tests\\install\\put-back.ps1 -Dist C:\\rpkb\\dist -Part']]) {
        const lines = jobs[name].lines.map((line) => line.trim());
        const parts = JSON.parse(lines.find((line) => line.startsWith('part: ')).slice(6));
        assert.deepEqual(parts, parts.map((_, i) => i + 1));
        assert.ok(lines.includes('fail-fast: false'));
        assert.deepEqual(lines.filter((line) => /^part\d+: /.test(line)), parts.map((n) => `part${n}: \${{ steps.${step}.outputs.part${n} }}`));
        assert.ok(lines.includes(`id: ${step}`));
        // the number of parts comes from the matrix, so it cannot be another one than the parts there are
        assert.ok(lines.includes(`${command} \${{ matrix.part }}/\${{ strategy.job-total }}`));
    }
    assert.ok(jobs['unit-windows'].lines.some((line) => line.trim() === 'runs-on: windows-latest'));
    assert.equal(require('../../package.json').scripts['test:unit'], 'node tests/run-unit.js');
});

test('a download that stands still is given up only where the checkout step tries it again', () => {
    let full = 0, sparse = 0;
    for (const name of Object.keys(jobs)) for (const step of stepsOf(name).filter(isCheckout)) {
        const gives = step.some((line) => /^env: \{ GIT_HTTP_LOW_SPEED_LIMIT: '1000', GIT_HTTP_LOW_SPEED_TIME: '30' \}/.test(line)), part = step.some((line) => line.startsWith('sparse-checkout: '));
        if (part) sparse++; else full++;
        assert.equal(gives, !part, name);
    }
    assert.deepEqual({ full, sparse }, { full: 10, sparse: 12 });
    const head = linesOf('ci.yml').slice(0, linesOf('ci.yml').indexOf('jobs:')), everyLine = [...head, ...Object.values(jobs).flatMap((job) => job.lines)];
    assert.equal(everyLine.filter((line) => line.includes('GIT_HTTP_LOW_SPEED_TIME:')).length, full, 'nowhere else, because a setting for a whole job reaches a sparse checkout too');
});

test('two runners of one job never upload their files under the same name, because GitHub refuses the second one', () => {
    let looked = 0;
    for (const [name, job] of Object.entries(jobs)) if (job.lines.some((line) => /^ {6}matrix:/.test(line))) for (const step of stepsOf(name).filter((lines) => /^uses: actions\/upload-artifact@/.test(lines[0]))) {
        looked++;
        assert.match(step.find((line) => line.startsWith('name: ')) || '', /\$\{\{ (matrix\.part|runner\.os) \}\}/, name);
    }
    assert.equal(looked, 3);
});

test('the smoke test says on each system that it got through all its steps', () => {
    const lines = jobs.smoke.lines.map((line) => line.trim());
    for (const system of ['Linux', 'Windows']) assert.ok(lines.includes(`${system}: \${{ steps.end.outputs.${system} }}`), system);
    const end = lines.indexOf('id: end');
    assert.ok(end > 0 && lines[end + 2] === 'run: echo "$RUNNER_OS=done" >> "$GITHUB_OUTPUT"');
    // only the upload of the log comes after it, and it has no condition of its own
    assert.deepEqual(lines.slice(end).filter((line) => line.startsWith('- ')).map((line) => line.replace(/@.*/, '')), ['- uses: actions/upload-artifact']);
    assert.ok(!lines.slice(end - 1, end + 3).some((line) => line.startsWith('if:')));
});

test('the page scan works through the same list of pages that its report expects', () => {
    const lines = jobs['app-scan'].lines, start = lines.indexOf('      ZAP_PAGES: |');
    const pages = lines.slice(start + 1).filter((line, i, rest) => rest.slice(0, i + 1).every((one) => /^ {8}\S/.test(one))).map((line) => line.trim());
    assert.deepEqual(pages.map((page) => page.split('=')[0]), ['admin-login', 'admin-feedback', 'admin-pledgeboard', 'admin-tree', 'kiosk-feedback']);
    // both scripts read ZAP_PAGES themselves
    assert.deepEqual(readPages(pages.join('\n')).map(({ name, url }) => `${name}=${url}`), pages);
    assert.ok(lines.some((line) => line.trim() === 'node .github/scripts/scan-pages.js zap zap-work'), 'the scan step does not scan them');
    assert.ok(lines.some((line) => line.trim() === 'run: node .github/scripts/scan-report.js zap zap'));
});

// ---------------------------------------------------------------- each check is still the whole check
// the steps of a job, each a list of its trimmed lines without the comments
function stepsOf(name, from = jobs) {
    const lines = from[name].lines, steps = [];
    for (const line of lines.slice(lines.indexOf('    steps:') + 1)) {
        if (/^ {6}- /.test(line)) steps.push([]);
        if (steps.length && line.trim()) steps.at(-1).push(line.trim().replace(/^- /, '').replace(/ # .*$/, ''));
    }
    return steps;
}

test('the checks run with their full command, in a step without a condition that could switch them off', () => {
    const EXIT = 'if ($LASTEXITCODE -ne 0) { exit 1 }';
    const CHECKS = [
        ['pr-rules', ['run: node .github/scripts/check-pr.js']],
        ['secret-scan', ['gitleaks git --redact --no-banner --exit-code 1 --config .gitleaks.toml --log-opts="--no-merges $BASE_SHA..$HEAD_SHA" .']],
        ['static', ['npx --no-install eslint . -f json -o eslint-report.json || code=$?', 'node .github/scripts/scan-report.js eslint eslint-report.json "$code"']],
        ['static', ['run: node tests/contracts/run.js']],
        ['smoke', ['node database/migrate.js status', 'node database/migrate.js up', 'node database/migrate.js check']],
        ['smoke', ['run: node tests/smoke.js --archive']],
        ['dependency-audit', ['node .github/scripts/scan-report.js audit npm-audit.json']],
        ['code-scan', ['run: node .github/scripts/scan-report.js codeql codeql-results']],
        ['installer-checks', ['.\\tests\\install\\kiosk-data.test.ps1', EXIT]],
        ['installer-checks', ['.\\tests\\install\\held-folder.test.ps1', EXIT]],
        ['installer-checks', ['.\\tests\\install\\installer-checks.test.ps1', EXIT]],
        ['power-cut', ['.\\tests\\install\\power-cut.test.ps1 -Part ${{ matrix.part }}/${{ strategy.job-total }}', EXIT]],
        ['app-scan', ['node .github/scripts/scan-pages.js zap zap-work']],
        ['package', ['run: node scripts/install/build-package.js --out C:\\rpkb']],
        ['package', ['.\\tests\\install\\package-flow.ps1 -Dist C:\\rpkb\\dist -Part ${{ matrix.part }}/${{ strategy.job-total }}', EXIT]],
        ['put-back', ['run: node scripts/install/build-package.js --out C:\\rpkb']],
        ['put-back', ['.\\tests\\install\\put-back.ps1 -Dist C:\\rpkb\\dist -Part ${{ matrix.part }}/${{ strategy.job-total }}', EXIT]],
        ['ci-summary', ['run: node .github/scripts/ci-summary.js required']],
        ['scan-summary', ['run: node .github/scripts/ci-summary.js scans']],
    ];
    for (const [name, commands] of CHECKS) {
        const step = stepsOf(name).find((lines) => lines.includes(commands[0]));
        assert.ok(step, `${name} does not run "${commands[0]}"`);
        assert.deepEqual(step.slice(step.indexOf(commands[0]), step.indexOf(commands[0]) + commands.length), commands, name);
        assert.ok(!step.some((line) => line.startsWith('if: ')), `${name}: the step of "${commands[0]}" has a condition`);
    }
    const zap = stepsOf('app-scan').find((lines) => lines.includes('run: node .github/scripts/scan-report.js zap zap'));
    assert.ok(zap && zap.includes('if: always()'), 'the answer of the page scan is read after a failed scan too');
});

test('a step with a condition, and a command that may fail, are only the ones listed here', () => {
    const list = (pattern) => Object.keys(jobs).flatMap((name) => stepsOf(name).flat().filter((line) => pattern.test(line)).map((line) => `${name}: ${line}`)).sort();
    assert.deepEqual(list(/^if: /), [
        'app-scan: if: always()', 'app-scan: if: always()',
        "ci-summary: if: contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')",
        "installer-checks: if: steps.checkout-first-try.outcome == 'failure'",
        'package: if: always()', 'package: if: failure()', 'package: if: failure()', "package: if: steps.checkout-first-try.outcome == 'failure'", "power-cut: if: steps.checkout-first-try.outcome == 'failure'",
        'put-back: if: failure()', 'put-back: if: failure()', "put-back: if: steps.checkout-first-try.outcome == 'failure'",
        'smoke: if: always()', "smoke: if: runner.os != 'Windows' || steps.win-mysql.outputs.started != 'true'",
        "smoke: if: runner.os == 'Windows'", "smoke: if: runner.os == 'Windows'", "smoke: if: steps.checkout-first-try.outcome == 'failure'", "smoke: if: steps.mysql-first-try.outcome == 'failure'",
        "unit-windows: if: steps.checkout-first-try.outcome == 'failure'",
    ]);
    assert.deepEqual(list(/\|\| (true|:|echo|exit 0)(\s|$)/), ['dependency-audit: npm audit --json > npm-audit.json || true']);
    assert.deepEqual([...new Set(list(/^node-version/).map((line) => line.split(': ').slice(1).join(': ')))], ['node-version-file: .nvmrc']);
    // another shell for a whole job could go on after a failed command
    assert.ok(!linesOf('ci.yml').some((line) => /^\s*defaults:/.test(line)));
    assert.deepEqual([...new Set(list(/^shell: /).map((line) => line.split(': ')[2]))].sort(), ['bash', 'powershell', 'pwsh']);
});

// The lists of paths in the job "changes"
const plain = (lines) => lines.filter((line) => !/^\s*#/.test(line)).map((line) => line.replace(/ # .*$/, ''));
const changes = plain(jobs.changes.lines).map((line) => line.trim());
function paths(area) {
    const rest = changes.slice(changes.lastIndexOf(`${area}:`) + 1), end = rest.findIndex((line) => !line.startsWith("- '"));
    return rest.slice(0, end < 0 ? rest.length : end).map((line) => line.slice(3, -1));
}

test('the workflow starts for every kind of change, and the two lists of paths are whole', () => {
    const lines = plain(linesOf('ci.yml')), at = lines.indexOf('on:');
    assert.deepEqual(lines.slice(at + 1, at + 7), ['  pull_request:', '    branches: [main]', '    types: [opened, synchronize, reopened, ready_for_review, edited, labeled, unlabeled]', '  push:', '    branches: [main]', '  workflow_dispatch:']);
    // a run by hand takes "change" when nobody chose anything, also when it is started without the page of GitHub
    assert.deepEqual(lines.slice(at + 7, at + 13).map((line) => line.trim().replace(/^description: .+/, 'description')), ['inputs:', 'scope:', 'description', 'type: choice', 'options: [change, everything]', 'default: change']);
    // without any changed file, or without a clear answer, the installer jobs run
    for (const line of ['backend: ${{ steps.filter.outputs.backend }}', "install: ${{ steps.filter.outputs.any == 'true' && steps.filter.outputs.install || 'true' }}"]) assert.ok(changes.includes(line), line);
    assert.deepEqual(paths('any'), ['**']);
    // the list belongs to the commit of the run, also when the branch has a newer one by now
    assert.ok(changes.includes("ref: ${{ github.event_name == 'workflow_dispatch' && github.sha || '' }}"));
    // the list of changed files is made with the rules of the action itself: one matching line is enough, against main
    assert.deepEqual(changes.slice(changes.indexOf('with:') + 1).filter((line) => /^[a-z-]+: /.test(line)).map((line) => line.split(': ')[0]), ['ref', 'filters', 'unknown']);
    // two runs of one commit with another scope, or on a branch and on a tag, do not cancel each other, and the list of runs shows the scope
    assert.ok(lines.includes('  group: ci-${{ github.event_name }}-${{ inputs.scope }}-${{ github.event.pull_request.number || github.sha }}-${{ github.ref }}'));
    assert.ok(lines.some((line) => line.startsWith('run-name: ') && line.includes("format('CI by hand on {0}, scope {1}', github.ref_name, inputs.scope)")));
    const missing = (area, wanted) => assert.deepEqual(wanted.filter((one) => !paths(area).includes(one)), [], area);
    missing('backend', ['backend/**', 'database/**', 'startAll.js', 'package.json', 'package-lock.json', '.nvmrc', 'tests/**', 'scripts/**', '.github/workflows/ci.yml', '.github/scripts/scan-report.js', '.github/scripts/ci-summary.js', '.github/scripts/scan-pages.js']);
    missing('install', ['scripts/install/**', 'tests/install/**', 'database/**', 'backend/core/db.js', 'backend/core/dbHost.js', 'package.json', 'package-lock.json', '.nvmrc', 'startAll.js', 'restart-app.bat', 'hibernate.bat', 'startup-monitor.bat', 'scripts/cert.js',
        'backend/features/assets/**', 'backend/features/maintenance/probes.js', '.github/workflows/ci.yml', '.github/workflows/release.yml']);
    for (const file of paths('install').map((one) => one.replace(/\/\*\*$/, ''))) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', file)), `${file} is not there any more`);
});

test('a file outside the areas that were looked at counts for both lists, so everything runs for it', () => {
    const known = /^- '!\{(.*)\}'$/.exec(changes[changes.indexOf('unknown: &unknown') + 1])[1].split(',');
    assert.deepEqual(known, ['frontend/**', 'backend/**', 'docs/**', 'tests/unit/**', 'tests/contracts/**', 'tests/smoke.js', 'scripts/load-lab/**', 'scripts/load-lab.js', '.github/CODEOWNERS', '.github/pull_request_template.md', '*.md']);
    for (const area of ['backend', 'install']) assert.equal(changes[changes.lastIndexOf(`${area}:`) + 1 + paths(area).length], '- *unknown', area);
    const isKnown = (file) => known.some((one) => (one.endsWith('/**') ? file.startsWith(one.slice(0, -2)) : one === '*.md' ? /^[^/]+\.md$/.test(file) : one === file));
    for (const file of ['assets/static/a.png', 'install.cmd', 'uninstall.cmd', 'new-folder/a.js', 'notes/README.md', '.gitattributes', 'tests/new.js', 'scripts/new.js', '.github/workflows/capacity.yml', '.github/scripts/check-pr.js', ...paths('install').filter((one) => !one.startsWith('backend/'))]) assert.ok(!isKnown(file), `${file} has to count as unknown`);
    for (const file of ['frontend/admin/admin.js', 'docs/a.md', 'README.md', 'tests/unit/a.test.js']) assert.ok(isKnown(file), file);
});

// The files that these programs load, and what those load. Only a require or import with the relative path written out is
// followed. A path that is put together, a file that is only read and a program that is started are not seen: they go into the list by hand
const ROOT = path.join(__dirname, '..', '..');
function loadedBy(start) {
    const from = new Map(start.map((file) => [file, 'the start'])), queue = [...start];
    for (let file = queue.shift(); file; file = queue.shift()) {
        for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/(?:require|import)\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
            const wanted = path.posix.join(path.posix.dirname(file), name), found = [wanted, `${wanted}.js`, `${wanted}.json`, `${wanted}/index.js`].find((one) => fs.statSync(path.join(ROOT, one), { throwIfNoEntry: false })?.isFile());
            if (!found || from.has(found)) continue;
            from.set(found, file);
            if (found.endsWith('.js')) queue.push(found);
        }
    }
    return from;
}

test('every file that a program of an install loads with a plain require stands in the installer list', () => {
    const inList = (file) => paths('install').some((one) => (one.endsWith('/**') ? file.startsWith(one.slice(0, -2)) : one === file));
    // the programs are the ones of the list itself
    const scripts = (folder) => fs.readdirSync(path.join(ROOT, folder), { recursive: true }).map((file) => `${folder}/${file.split(path.sep).join('/')}`).filter((file) => file.endsWith('.js'));
    const start = [...new Set([...paths('install').filter((one) => one.endsWith('.js')), ...['scripts/install', 'tests/install', 'database'].flatMap(scripts)])];
    const loaded = loadedBy(start);
    assert.deepEqual([...loaded].filter(([file]) => !inList(file)).map(([file, by]) => `${file} (loaded by ${by})`), [], 'add them to the list "install" of the job changes');
    assert.ok(start.length >= 15 && loaded.size > start.length, `${start.length} programs, ${loaded.size} files with what they load`);
    assert.ok(inList('backend/.env.example'), 'an install reads it');
});

test('the package holds every file that the two servers load with a plain require', () => {
    // most of these files are not in the installer list, so a run by hand and a pull request do not try them in an installed kiosk
    const files = [...loadedBy(['backend/server.js', 'backend/kioskServer.js']).keys()], packed = new Set(require('../../scripts/install/build-package').selectFiles(files));
    assert.deepEqual(files.filter((file) => !packed.has(file)), [], 'the build leaves them out, so the installed kiosk would not start');
    assert.ok(files.length > 150, `${files.length} files`);
});

test('the load lab copies every file that the two servers load, and its run on GitHub checks them out', () => {
    const files = [...loadedBy(['backend/server.js', 'backend/kioskServer.js']).keys()], copy = makeCopy();
    try {
        assert.deepEqual(files.filter((file) => !fs.existsSync(path.join(copy, file))), [], 'makeCopy in scripts/load-lab/parts.js leaves them out, so the server of the lab would not start');
    } finally { removeCopy(copy); }
    const checkout = stepsOf('capacity', readJobs(linesOf('capacity.yml'))).find(isCheckout), folders = checkout.slice(checkout.indexOf('sparse-checkout: |') + 1);
    assert.deepEqual(files.filter((file) => !folders.some((folder) => file.startsWith(`${folder}/`))), [], 'add their folder to the checkout of the job capacity');
});

// Every job, and the head of each file, with a fingerprint of all its lines except comments and the versions of the actions
// (an action that is pinned to a commit counts with it).
// The tests above know the known traps. This one makes sure that no other edit goes through without anybody looking:
// if it fails, check that the job still does its whole work, and then write down the new fingerprint.
const FINGERPRINTS = {
    'ci.yml': {
        'head': 'c97ba25f491b',
        'changes': '4941c9eca7d5',
        'pr-rules': 'c0b55568ab76',
        'secret-scan': '097c3b5b069e',
        'static': 'cc4099492bb0',
        'unit': '58a1401bd08f',
        'unit-windows': 'd39595572600',
        'smoke': '14c7551b4ada',
        'dependency-audit': 'a85d6434052f',
        'code-scan': '2c756f0f8aaa',
        'app-scan': 'a03cf3debc2d',
        'installer-checks': 'b780e7736873',
        'package': 'daaa561674f1',
        'power-cut': 'c407c959eaca',
        'put-back': 'fea2dfc9eace',
        'ci-summary': '9131219f81c7',
        'scan-summary': 'b08f647e51e7',
    },
    'release.yml': {
        'head': '5bbaa6d95c16',
        'build': '343aa34a5fc7',
    },
    'capacity.yml': {
        'head': 'e8c5b9717d69',
        'capacity': 'aa3e1038b428',
        'long-run': '7729a15cd36a',
    },
    'maintenance.yml': {
        'head': 'cd1211cea2ef',
        'audit-and-links': 'd06901bb82e4',
    },
};
test('no job of the CI, the release and the weekly run changes without a new fingerprint here', () => {
    const now = {};
    for (const name of Object.keys(FINGERPRINTS)) {
        let part = 'head';
        const parts = { head: [] };
        for (const line of linesOf(name)) {
            // after a line that ends with \ a comment or an empty line cuts the command in two, so there it counts
            if (/^\s*(#|$)/.test(line) && !/\\$/.test(parts[part].at(-1) || '')) continue;
            const start = 'jobs' in parts && /^ {2}([\w-]+):/.exec(line);
            if (line === 'jobs:') parts.jobs = [];
            if (start) parts[part = start[1]] = [];
            parts[part].push(line.replace(/^(\s*(?:- )?uses: \S+?)@v[\d.]+(?=\s|$)/, '$1'));
        }
        delete parts.jobs;
        now[name] = Object.fromEntries(Object.entries(parts).map(([key, lines]) => [key, crypto.createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12)]));
    }
    assert.deepEqual(now, FINGERPRINTS);
    assert.deepEqual(fs.readdirSync(FOLDER).sort(), Object.keys(FINGERPRINTS).sort(), 'every workflow file has its fingerprints');
});

test('the last words of ci-summary name exactly the jobs it does not count', () => {
    const notCounted = Object.keys(jobs).filter((name) => !name.endsWith('-summary') && !jobs['ci-summary'].needs.includes(name));
    const words = fs.readFileSync(path.join(FOLDER, '..', 'scripts', 'ci-summary.js'), 'utf8').split(/\r?\n/).filter((line) => line.includes('Not part of this check')).join(' ');
    assert.deepEqual(Object.keys(jobs).filter((name) => words.includes(name)).sort(), notCounted.sort());
    assert.ok(notCounted.length > 0);
});
// <Jun Kai end>
