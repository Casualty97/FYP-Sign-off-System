// Owner: Role 3, Jun Kai.
// Unit tests for the last word of a CI run (.github/scripts/ci-summary.js) and for the proof that every unit test file ran
// (tests/run-unit.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { JOBS, review, unitParts, describeScans } = require('../../.github/scripts/ci-summary');
const runUnit = require('../run-unit');
delete process.env.TEST_FILES; // who runs these tests with it set gets the same answers

const FILES = ['a.test.js', 'b.test.js', 'c.test.js'];
const part = (index, files, more = {}) => JSON.stringify({ part: index, of: 2, found: 3, all: runUnit.digest(FILES), files, tests: files.length * 2, passed: files.length * 2, skipped: 0, system: 'linux', ...more });
const WINDOWS = { system: 'win32' };
const LONG = ['package', 'put-back', 'power-cut']; // the install tests that run in parts
// a pull request of a person that changed the servers and not the installer, with every job as it should be
function goodRun(change = {}) {
    const needs = {};
    for (const name of Object.keys(JOBS.required)) needs[name] = { result: 'success', outputs: {} };
    needs.changes.outputs = { backend: 'true', install: 'false' };
    needs.unit.outputs = { part1: part(1, ['a.test.js', 'c.test.js']), part2: part(2, ['b.test.js']) };
    needs['unit-windows'].outputs = { part1: part(1, ['a.test.js', 'c.test.js'], WINDOWS), part2: part(2, ['b.test.js'], WINDOWS) };
    for (const name of LONG) needs[name].outputs = { part1: part(1, ['a.test.js', 'c.test.js'], WINDOWS), part2: part(2, ['b.test.js'], WINDOWS) };
    needs.smoke.outputs = { Linux: 'done', Windows: 'done' };
    needs.package.result = needs['installer-checks'].result = needs['power-cut'].result = needs['put-back'].result = 'skipped';
    for (const [name, value] of Object.entries(change)) if (value === null) delete needs[name]; else needs[name] = { ...needs[name], ...value };
    return needs;
}
const INSTALLER = Object.fromEntries(['package', 'installer-checks', 'power-cut', 'put-back'].map((name) => [name, { result: 'success' }]));
const PR = { event: 'pull_request', actor: 'a-person' };
const problemsOf = (change, run = PR) => review('required', goodRun(change), run).problems;

test('a run where every job that had to run passed is fine, and a skip on purpose says why', () => {
    const { problems, rows, units } = review('required', goodRun(), PR);
    assert.deepEqual(problems, []);
    assert.equal(Object.fromEntries(rows).package, 'skipped on purpose: the change does not touch the installer');
    assert.deepEqual(units, ['Linux', 'Windows'].map((system) => `Unit tests on ${system}: 3 of 3 test files ran in 2 part(s), 6 tests, 6 passed, 0 skipped.`));
});

test('every single job that fails, is cancelled, is missing or is skipped by surprise is a problem', () => {
    const all = { backend: 'true', install: 'true' }, base = { changes: { outputs: all }, ...INSTALLER };
    assert.deepEqual(problemsOf(base), []);
    let tried = 0;
    for (const name of Object.keys(JOBS.required)) for (const [change, says] of [[{ result: 'failure' }, /failed/], [{ result: 'cancelled' }, /did not finish/], [{ result: 'skipped' }, /SKIPPED BY SURPRISE/], [{ result: '' }, /missing/], [null, /missing/]]) {
        const found = problemsOf({ ...base, [name]: change && { ...base[name], ...change } });
        assert.ok(found.some((problem) => problem.startsWith(`${name}: `) && says.test(problem)), `${name} ${JSON.stringify(change)}: ${found}`);
        tried++;
    }
    assert.equal(tried, Object.keys(JOBS.required).length * 5);
});

test('on main every job has to run, whatever changed', () => {
    const main = { event: 'push', actor: 'a-person' }, found = problemsOf({ 'pr-rules': { result: 'skipped' } }, main);
    assert.deepEqual(found.map((problem) => problem.split(':')[0]).sort(), ['installer-checks', 'package', 'power-cut', 'put-back']);
    assert.deepEqual(problemsOf({ 'pr-rules': { result: 'skipped' }, ...INSTALLER, changes: { outputs: {} } }, main), []);
});

test('a run by hand on a branch needs what its files can reach, and every other run by hand needs everything', () => {
    const skipped = { 'pr-rules': { result: 'skipped' } }, hand = { event: 'workflow_dispatch', actor: 'a-person', ref: 'refs/heads/fix/a', scope: 'change' };
    assert.deepEqual(problemsOf(skipped, hand), []);
    const reached = problemsOf({ ...skipped, changes: { outputs: { backend: 'true', install: 'true' } } }, hand);
    assert.deepEqual(reached.map((problem) => problem.split(':')[0]).sort(), ['installer-checks', 'package', 'power-cut', 'put-back']);
    // on main, on a tag, with "everything", and when the workflow did not say what the run is, nothing may be left out
    for (const change of [{ ref: 'refs/heads/main' }, { ref: 'refs/tags/build-1' }, { scope: 'everything' }, { scope: '' }, { scope: undefined }, { ref: undefined }]) {
        assert.equal(problemsOf(skipped, { ...hand, ...change }).filter((problem) => /SKIPPED BY SURPRISE/.test(problem)).length, 4, JSON.stringify(change));
    }
    assert.match(problemsOf({ ...skipped, changes: { outputs: {} } }, hand).join(), /"install" changed/);
    assert.match(problemsOf({ ...skipped, changes: { result: 'failure', outputs: {} } }, hand).join(), /changes: failed/);
    assert.match(problemsOf({ ...skipped, unit: { result: 'failure' } }, hand).join(), /unit: failed/);
});

test('the pull request rules may only be skipped for Dependabot', () => {
    assert.deepEqual(problemsOf({ 'pr-rules': { result: 'skipped' } }, { event: 'pull_request', actor: 'dependabot[bot]' }), []);
    assert.equal(problemsOf({ 'pr-rules': { result: 'skipped' } }).length, 1);
});

test('when nobody knows what changed, or a job has no rule, the run is not fine', () => {
    assert.match(problemsOf({ changes: { outputs: {} } }).join(), /"backend" changed.*"install" changed/);
    assert.match(problemsOf({ changes: { outputs: { backend: 'true' } } }).join(), /"install" changed/);
    assert.match(problemsOf({ extra: { result: 'success' } }).join(), /extra: this script has no rule/);
    assert.match(problemsOf({}, {}).join(), /the kind of run is not known/);
});

test('one green result for the smoke test is not enough: each system it had to run on must have reached the end', () => {
    assert.match(problemsOf({ smoke: { outputs: { Linux: 'done' } } }).join(), /did not reach its end on Windows/);
    assert.match(problemsOf({ smoke: { outputs: { Windows: 'done' } } }).join(), /did not reach its end on Linux/);
    // a change of the pages only runs it on Linux, and the unit tests on both all the same
    const pages = { changes: { outputs: { backend: 'false', install: 'false' } }, smoke: { outputs: { Linux: 'done' } } };
    assert.deepEqual(problemsOf(pages), []);
    assert.match(problemsOf({ ...pages, 'unit-windows': { result: 'skipped', outputs: {} } }).join(), /unit-windows: SKIPPED BY SURPRISE/);
});

test('the parts of the unit tests have to be the whole', () => {
    const of = (part1, part2, more = {}) => unitParts({ part1, part2, ...more }).problems.join();
    assert.equal(of(part(1, ['a.test.js', 'c.test.js']), part(2, ['b.test.js'])), '');
    assert.match(of(part(1, ['a.test.js']), part(2, ['b.test.js'])), /ran 2 test files and there are 3/);
    assert.match(of(part(1, FILES), part(2, ['b.test.js'])), /more than one part/);
    assert.match(of(part(1, ['a.test.js', 'b.test.js']), part(2, ['other.test.js'])), /ran 3 test files/);
    assert.match(of(part(1, ['a.test.js', 'c.test.js']), ''), /part2 .* no readable record.*part 2 of 2/);
    assert.match(unitParts({ part1: part(1, FILES) }).problems.join(), /part 2 of 2 left no record/);
    assert.match(of(part(1, FILES), part(1, [])), /part 1 of 2.*part 2 of 2/);
    assert.match(of(part(1, ['a.test.js', 'c.test.js']), part(2, ['b.test.js'], { all: 'x' })), /did not see the same test files/);
    assert.match(of(part(1, ['a.test.js', 'c.test.js']), part(2, ['b.test.js'], { of: 3 })), /did not see the same test files/);
    assert.match(unitParts({}).problems.join(), /no part/);
    assert.match(unitParts(undefined).problems.join(), /no part/);
});

test('a part that is missing on Windows is seen although every part on Linux ran', () => {
    assert.match(problemsOf({ 'unit-windows': { outputs: { part1: part(1, ['a.test.js', 'c.test.js'], WINDOWS) } } }).join(), /^Unit tests on Windows: part 2 of 2 left no record/);
    // the records of Linux do not stand for Windows, and both have to know the same files
    assert.deepEqual(problemsOf({ 'unit-windows': { outputs: goodRun().unit.outputs } }), ['Unit tests on Windows: a part did not run on win32']);
    const other = ['a.test.js', 'b.test.js'], own = { ...WINDOWS, found: 2, all: runUnit.digest(other) };
    assert.deepEqual(problemsOf({ 'unit-windows': { outputs: { part1: part(1, ['a.test.js'], own), part2: part(2, ['b.test.js'], own) } } }), ['Linux and Windows did not see the same test files']);
    assert.match(problemsOf({ unit: { outputs: {} } }).join(), /^Unit tests on Linux: no part left a record$/);
});

test('the scans have their own look, and a scan that was skipped by mistake is a problem there', () => {
    const needs = (code, app, backend = 'true') => ({ changes: { result: 'success', outputs: { backend, install: 'false' } }, 'code-scan': { result: code }, 'app-scan': { result: app } });
    assert.deepEqual(review('scans', needs('success', 'success'), PR).problems, []);
    assert.deepEqual(review('scans', needs('success', 'skipped', 'false'), PR).problems, []);
    assert.match(review('scans', needs('success', 'skipped'), PR).problems.join(), /app-scan: SKIPPED BY SURPRISE/);
    assert.match(review('scans', needs('failure', 'success'), PR).problems.join(), /code-scan: failed/);
    const job = (name, status, conclusion = null) => ({ name, status, conclusion }), run = { ...PR, areas: { backend: 'true' } };
    assert.deepEqual(describeScans([job('code-scan (actions)', 'completed', 'success'), job('code-scan (javascript-typescript)', 'in_progress'), job('app-scan', 'completed', 'skipped')], run),
        ['code-scan (actions): passed', 'code-scan (javascript-typescript): not finished yet', 'app-scan: SKIPPED BY SURPRISE: it had to run for this change']);
    assert.deepEqual(describeScans([job('app-scan', 'completed', 'failure')], run), ['code-scan: not started yet', 'app-scan: failed']);
});

test('the program itself ends red or green, and says that the scans could not be read when GitHub does not answer', () => {
    const run = (needs, group = 'required') => {
        const env = { ...process.env, NEEDS: typeof needs === 'string' ? needs : JSON.stringify(needs), EVENT: 'pull_request', ACTOR: 'a-person', GITHUB_API_URL: 'http://127.0.0.1:1', GITHUB_STEP_SUMMARY: '' };
        const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '.github', 'scripts', 'ci-summary.js'), group], { encoding: 'utf8', env });
        return [r.status, r.stdout];
    };
    const [good, words] = run(goodRun());
    assert.equal(good, 0, words);
    assert.match(words, /Not part of this check: code-scan \(CodeQL\) and app-scan \(ZAP\)[\s\S]*could not be read/);
    const [bad, why] = run(goodRun({ static: { result: 'skipped' } }));
    assert.equal(bad, 1);
    assert.match(why, /::error::static: SKIPPED BY SURPRISE/);
    assert.notEqual(run('not a list')[0], 0);
    assert.notEqual(run('{}')[0], 0);
    assert.notEqual(run(goodRun(), 'other')[0], 0);
});

test('the program itself knows a run by hand on a branch from every other run by hand', () => {
    const run = (ref, scope, change = {}) => {
        const env = { ...process.env, NEEDS: JSON.stringify(goodRun({ 'pr-rules': { result: 'skipped' }, ...change })), EVENT: 'workflow_dispatch', ACTOR: 'a-person', REF: ref, SCOPE: scope, GITHUB_API_URL: 'http://127.0.0.1:1', GITHUB_STEP_SUMMARY: '' };
        const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '.github', 'scripts', 'ci-summary.js'), 'required'], { encoding: 'utf8', env });
        return { red: r.status, note: /This run by hand had the scope "change"/.test(r.stdout), surprises: (r.stdout.match(/^::error::.*SKIPPED BY SURPRISE/gm) || []).length };
    };
    const narrow = ['refs/heads/fix/a', 'change'];
    assert.deepEqual(run(...narrow), { red: 0, note: true, surprises: 0 });
    // a failed job stays red in it, and so does an installer job that was left out although its list was touched
    assert.deepEqual(run(...narrow, { unit: { result: 'failure' } }), { red: 1, note: true, surprises: 0 });
    assert.deepEqual(run(...narrow, { changes: { outputs: { backend: 'true', install: 'true' } } }), { red: 1, note: true, surprises: 4 });
    for (const other of [['refs/heads/main', 'change'], ['refs/tags/build-1', 'change'], ['refs/heads/fix/a', 'everything'], ['refs/heads/fix/a', '']]) assert.deepEqual(run(...other), { red: 1, note: false, surprises: 4 }, other.join());
});

test('a run of the unit tests is only whole when every file ran and every file ran a test', () => {
    const line = (file, tests = 2) => ({ file, counts: { tests, passed: tests, skipped: 0, todo: 0 }, ms: 5 }), whole = { index: 1, total: 1 };
    const of = (lines, p = whole, found = FILES) => runUnit.check(found, lines, p).problems.join();
    assert.equal(of(FILES.map((file) => line(file))), '');
    assert.match(of([line('a.test.js'), line('b.test.js')]), /c\.test\.js did not run/);
    assert.match(of([...FILES.map((file) => line(file)), line('a.test.js')]), /ran twice/);
    assert.match(of([line('a.test.js'), line('b.test.js'), line('c.test.js', 0)]), /c\.test\.js ran no test/);
    assert.match(of([line('a.test.js'), line('b.test.js'), { empty: 'c.test.js' }], { index: 1, total: 2 }), /^c\.test\.js ran no test$/);
    // skipped tests are no tests that ran
    const skips = (skipped, todo) => ({ file: 'c.test.js', counts: { tests: 2, passed: 0, skipped, todo } });
    assert.match(of([line('a.test.js'), line('b.test.js'), skips(2, 0)]), /c\.test\.js ran no test/);
    assert.match(of([line('a.test.js'), line('b.test.js'), skips(1, 1)]), /c\.test\.js ran no test/);
    assert.equal(of([line('a.test.js'), line('b.test.js'), skips(1, 0)]), '');
    assert.match(of([...FILES.map((file) => line(file)), line('d.test.js')]), /d\.test\.js ran and is no known/);
    assert.match(of([], { index: 2, total: 2 }), /this part ran no test file/);
    assert.match(of([], whole, []), /no test file was found/);
    // one part cannot know whether the others ran the rest: it passes on its names for that
    const one = runUnit.check(FILES, [line('b.test.js')], { index: 2, total: 2 });
    assert.deepEqual([one.problems, one.result.files, one.result.found], [[], ['b.test.js'], 3]);
    assert.equal(unitParts({ part1: JSON.stringify(runUnit.check(FILES, [line('a.test.js'), line('c.test.js')], { index: 1, total: 2 }).result), part2: JSON.stringify(one.result) }, 'x', process.platform).problems.length, 0);
    // on a PC a file that skipped all its tests is only said, a file without a test never is fine
    const onPc = (last) => { const { problems, notes } = runUnit.check(FILES, [line('a.test.js'), line('b.test.js'), last], whole, false); return [problems.length, notes.length]; };
    assert.deepEqual([onPc(skips(2, 0)), onPc(line('c.test.js', 0))], [[0, 1], [1, 0]]);
    assert.equal(runUnit.check(FILES, [...FILES.map((file) => line(file)), { skippedGroup: 'x' }], whole).result.skipped, 1);
});

test('a part takes one test file for each core, and every run ends a file that hangs long before the job ends', () => {
    const [whole, one] = [{ index: 1, total: 1 }, { index: 2, total: 3 }].map((p) => runUnit.nodeArgs(p, 'out.jsonl', 4));
    const value = (args, name) => args.filter((arg) => arg.startsWith(`--test-${name}=`)).map((arg) => arg.split('=')[1]);
    assert.deepEqual([value(one, 'shard'), value(one, 'concurrency')], [['2/3'], ['4']]);
    assert.deepEqual([value(whole, 'shard'), value(whole, 'concurrency')], [[], ['4']]);
    for (const args of [whole, one]) assert.deepEqual([value(args, 'timeout'), args.at(-1), args.slice(0, 2)], [['300000'], 'tests/unit/**/*.test.js', ['--require', './tests/unit/consoleToStderr.js']]);
});

test('a whole run takes four files on a small PC and half of the cores on a big one, and TEST_FILES sets it by hand', () => {
    const [whole, one] = [{ index: 1, total: 1 }, { index: 1, total: 2 }];
    assert.deepEqual([1, 2, 4, 8, 9, 22].map((cores) => runUnit.filesAtOnce(whole, cores)), [4, 4, 4, 4, 5, 11]);
    assert.deepEqual([1, 2, 4, 22].map((cores) => runUnit.filesAtOnce(one, cores)), [1, 2, 4, 22], 'a runner of CI has nothing else to do');
    assert.deepEqual([whole, one].map((part) => runUnit.filesAtOnce(part, 22, '2')), [2, 2]);
    assert.equal(runUnit.filesAtOnce(whole, 22, ''), 11);
    process.env.TEST_FILES = '3';
    try { assert.ok(runUnit.nodeArgs(whole, 'out.jsonl', 22).includes('--test-concurrency=3')); } finally { delete process.env.TEST_FILES; }
    for (const wrong of ['0', '-1', 'two', '1.5', '100', '3 4']) assert.throws(() => runUnit.filesAtOnce(whole, 22, wrong), /TEST_FILES has to be a number from 1 to 99/, wrong);
});

test('a test file that hangs is ended, red and named, also when its tests passed', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-hang-'));
    try {
        const [file, out] = [path.join(folder, 'hangs.test.js'), path.join(folder, 'out.jsonl')];
        fs.writeFileSync(file, "require('node:test')('passes', () => { setInterval(() => {}, 1000); });");
        const args = runUnit.nodeArgs({ index: 1, total: 1 }, out).map((arg) => (arg.startsWith('--test-timeout=') ? '--test-timeout=3000' : arg));
        // without this name a test run inside a test run says nothing
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const run = spawnSync(process.execPath, [...args.slice(0, -1), file.split(path.sep).join('/')], { cwd: path.join(__dirname, '../..'), env, timeout: 60000 });
        const late = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.late);
        assert.equal(run.status, 1);
        assert.equal(late.length, 1);
        assert.match(late[0].failed, /hangs\.test\.js$/);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the program itself: a skipped group is counted, a file that only skips is red in CI and named on a PC, a wrong name is red', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-run-')), unit = path.join(folder, 'tests', 'unit');
    try {
        fs.mkdirSync(unit, { recursive: true });
        fs.copyFileSync(path.join(__dirname, '..', 'run-unit.js'), path.join(folder, 'tests', 'run-unit.js'));
        fs.copyFileSync(path.join(__dirname, 'consoleToStderr.js'), path.join(unit, 'consoleToStderr.js'));
        const record = path.join(folder, 'record'), left = () => { const text = fs.readFileSync(record, 'utf8'); fs.writeFileSync(record, ''); return text; };
        fs.writeFileSync(record, '');
        fs.mkdirSync(path.join(unit, 'more'));
        const put = (name, text) => fs.writeFileSync(path.join(unit, name), `const { test, describe } = require('node:test'); ${text}`);
        const run = (CI, ...args) => {
            const env = { ...process.env, CI, GITHUB_OUTPUT: record, GITHUB_STEP_SUMMARY: '' };
            delete env.NODE_TEST_CONTEXT;
            const r = spawnSync(process.execPath, [path.join(folder, 'tests', 'run-unit.js'), ...args], { encoding: 'utf8', env, timeout: 60000 });
            return [r.status, r.stdout.split('\n').filter((line) => /^(Unit tests|failed|not complete|only skipped)/.test(line)).join('\n')];
        };
        put('a.test.js', "test('fine', () => {}); describe('group', () => { test('fine too', () => {}); }); describe.skip('left out', () => { test('never', () => {}); });");
        assert.deepEqual(run('true'), [0, 'Unit tests, part 1 of 1: 1 of 1 test files, 2 tests, 2 passed, 1 skipped.']);
        assert.match(left(), /^part1=\{.*"files":\["a\.test\.js"\]/);
        // a file in a folder is found and run too, and a red run leaves no record
        put(path.join('more', 'd.test.js'), "test('wrong', () => { throw new Error('no'); });");
        assert.deepEqual(run('true'), [1, 'Unit tests, part 1 of 1: 2 of 2 test files, 3 tests, 2 passed, 1 skipped.\nfailed: more/d.test.js: wrong']);
        assert.equal(left(), '');
        put(path.join('more', 'd.test.js'), "test('right', () => {});");
        // Node ends with 0 for a group that breaks while its tests are listed
        put('b.test.js', "test('fine', () => {}); describe('group', () => { throw new Error('no such module'); });");
        const [broken, group] = run('');
        assert.equal(broken, 1);
        assert.match(group, /^failed: b\.test\.js: group$/m);
        put('b.test.js', "test('fine', () => {}); test('later', { todo: true }, () => { throw new Error('not yet'); });");
        assert.equal(run('true')[0], 0, 'a test that is still to do may fail');
        put('b.test.js', "describe.skip('all of it', () => { test('never', () => {}); });");
        assert.deepEqual([run('true')[0], run('')[0]], [1, 0], 'a file with only a skipped group is like one with only skipped tests');
        put('b.test.js', "test('needs Python', (t) => t.skip());");
        const [[red, why], [green, said]] = [run('true'), run('')];
        assert.deepEqual([red, green], [1, 0]);
        assert.match(why, /^not complete: b\.test\.js ran no test$/m);
        assert.match(said, /^only skipped here, and CI does not allow that: b\.test\.js ran no test$/m);
        // a run that is killed from outside, for example because the memory is used up, ends without an exit code on Linux
        left();
        put(path.join('more', 'd.test.js'), "test('kills the runner', (t, done) => { setTimeout(() => process.kill(process.ppid, 'SIGKILL'), 1500); setTimeout(done, 2500); });");
        assert.deepEqual([run('true', '--part', '1/2')[0], left()], [1, '']);
        put(path.join('more', 'd.test.js'), "test('right', () => {});");
        put('c.spec.js', "test('never runs', () => {});");
        const [wrong, name] = run('');
        assert.equal(wrong, 1);
        assert.match(name, /^not complete: c\.spec\.js holds tests/m);
        // a part that does not end is stopped by the script. The file ends by itself later, so nothing stays behind
        const program = path.join(folder, 'tests', 'run-unit.js'), text = fs.readFileSync(program, 'utf8'), short = text.replace('PART_LIMIT_MS = 8 * 60000', 'PART_LIMIT_MS = 3000');
        assert.notEqual(short, text);
        fs.writeFileSync(program, short);
        for (const file of ['a.test.js', 'b.test.js']) put(file, "test('takes too long', () => new Promise((done) => setTimeout(done, 12000)));");
        const [stopped, reason] = run('true', '--part', '1/2');
        assert.equal(stopped, 1);
        assert.match(reason, /^not complete: the run did not end by itself \(ETIMEDOUT\)$/m);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

// the test is PowerShell and writes its record itself, so the names and the hash have to be the ones this script expects
test('the parts of each long install test have to be the whole test', () => {
    const titles = { package: ['Life of an install', 'section'], 'put-back': ['Updates that fail in the database', 'section'], 'power-cut': ['Power cuts during an update', 'piece'] };
    for (const name of LONG) {
        const on = (parts) => problemsOf({ changes: { outputs: { backend: 'true', install: 'true' } }, ...INSTALLER, [name]: { result: 'success', ...parts } }), [title, what] = titles[name];
        assert.deepEqual(on({}), []);
        // a part whose test step was skipped is a green job, and only its missing record gives it away
        assert.deepEqual(on({ outputs: { part1: part(1, ['a.test.js', 'c.test.js'], WINDOWS), part2: '' } }), [`${title}: part2 left no readable record`, `${title}: part 2 of 2 left no record`, `${title}: the parts ran 2 ${what}s and there are 3`]);
        assert.match(on({ outputs: { part1: part(1, ['a.test.js', 'c.test.js'], WINDOWS) } }).join(), new RegExp(`^${title}: part 2 of 2 left no record`));
        assert.deepEqual(on({ outputs: { part1: part(1, ['a.test.js'], WINDOWS), part2: part(2, ['b.test.js'], WINDOWS) } }), [`${title}: the parts ran 2 ${what}s and there are 3`]);
        assert.deepEqual(on({ outputs: {} }), [`${title}: no part left a record`]);
        assert.deepEqual(on({ outputs: { part1: part(1, ['a.test.js', 'c.test.js'], { ...WINDOWS, tests: 0 }), part2: part(2, ['b.test.js'], WINDOWS) } }), [`${title}: part 1 did not check anything`]);
        assert.match(on({ outputs: goodRun().unit.outputs }).join(), /did not run on win32/);
    }
    assert.equal(review('required', goodRun({ changes: { outputs: { backend: 'true', install: 'true' } }, ...INSTALLER }), PR).units.length, 2 + LONG.length);
});

test('the search for test files finds this one, and only a real part is taken', () => {
    const found = runUnit.findTests(), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-names-'));
    try {
        for (const name of ['a.test.js', 'b.test.mjs', 'c.spec.js']) fs.writeFileSync(path.join(folder, name), "require('node:test');");
        fs.writeFileSync(path.join(folder, 'helper.js'), 'x');
        assert.deepEqual(runUnit.misnamed(folder).map((name) => path.basename(name)), ['b.test.mjs', 'c.spec.js']);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    assert.deepEqual(runUnit.misnamed(), []);
    assert.ok(found.includes(path.basename(__filename)) && found.length > 200, `${found.length} files`);
    assert.deepEqual(runUnit.readPart([]), { index: 1, total: 1 });
    assert.deepEqual(runUnit.readPart(['--part', '2/3']), { index: 2, total: 3 });
    for (const args of [['--part'], ['--part', '3/2'], ['--part', '0/2'], ['--part', '1'], ['--part', '1/'], ['--part', '1/2', 'x'], ['1/2']]) assert.throws(() => runUnit.readPart(args), /usage/, args.join(' '));
});
// <Jun Kai end>
