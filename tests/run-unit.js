// Owner: Role 3, Jun Kai.
// Runs the unit tests and proves that nothing was left out.
//   node tests/run-unit.js              every test file (npm run test:unit)
//   node tests/run-unit.js --part 1/2   one of two parts, the way CI runs them on two runners at the same time
// TEST_FILES=2 in front of it sets by hand how many files run at the same time.
// Node finds the test files and deals them out to the parts by itself (--test-shard), so a new file needs no list. This
// script looks for the files a second time on its own. A file that did not run, has no test or only skipped its tests
// fails the run (skipped tests only in CI). In CI each part passes on what it ran, and .github/scripts/ci-summary.js checks that the parts together
// are all files.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
// a file that hangs is ended and named after this time, or the job would only stop at its own limit and name nothing
const FILE_LIMIT_MS = 5 * 60000;
// when many files hang, for example because of a module they share, a whole part is stopped before the job is
const PART_LIMIT_MS = 8 * 60000;
const relative = (file) => path.relative(path.join(ROOT, 'tests', 'unit'), file).split(path.sep).join('/');

function findTests(dir = path.join(ROOT, 'tests', 'unit')) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? findTests(full) : entry.name.endsWith('.test.js') ? [relative(full)] : [];
    }).sort();
}
// a file with tests under another name would never run, and nobody would miss it
function misnamed(dir = path.join(ROOT, 'tests', 'unit')) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return misnamed(full);
        return /\.[cm]?[jt]s$/.test(entry.name) && !entry.name.endsWith('.test.js') && /(require\(|import\(|from |import )['"]node:test['"]/.test(fs.readFileSync(full, 'utf8')) ? [relative(full)] : [];
    });
}
const digest = (files) => crypto.createHash('sha256').update([...files].sort().join('\n')).digest('hex');

// The runner also loads this file as a reporter: one line per finished test file, one per failed test
async function* reporter(source) {
    for await (const { type, data } of source) {
        if (type === 'test:summary' && data.file) yield `${JSON.stringify({ file: relative(data.file), counts: data.counts, ms: Math.round(data.duration_ms) })}\n`;
        // a file without a test passes under its own name and gets no summary
        if (type === 'test:pass' && data.nesting === 0 && path.resolve(ROOT, data.name) === path.resolve(data.file || '')) yield `${JSON.stringify({ empty: relative(data.file) })}\n`;
        // Node counts the tests of a skipped group nowhere, so the group itself is counted
        if (type === 'test:pass' && data.skip !== undefined && data.details?.type === 'suite') yield `${JSON.stringify({ skippedGroup: data.name, in: data.file ? relative(data.file) : '' })}\n`;
        if (type === 'test:fail' && data.todo === undefined) yield `${JSON.stringify({ failed: data.name, in: data.file ? relative(data.file) : '', late: data.details?.error?.failureType === 'testTimeoutFailure' })}\n`;
    }
}

// What the lines of the reporter prove. part: { index, total }. strict: a file that skipped all its tests is a problem. In
// CI it is, and on a PC, where a program such as Python can be missing, it is only said
function check(found, lines, part, strict = true) {
    const files = lines.filter((line) => line.file), problems = [], notes = [];
    const names = files.map((line) => line.file), sum = (key) => files.reduce((n, line) => n + line.counts[key], 0);
    if (!found.length) problems.push('no test file was found');
    if (new Set(names).size !== names.length) problems.push('a test file ran twice');
    const skips = ({ file, counts }) => counts.skipped > 0 || lines.some((line) => 'skippedGroup' in line && line.in === file);
    for (const line of files) if (line.counts.tests <= line.counts.skipped + line.counts.todo) (strict || !skips(line) ? problems : notes).push(`${line.file} ran no test`);
    for (const { empty } of lines) if (empty) problems.push(`${empty} ran no test`);
    for (const name of names) if (!found.includes(name)) problems.push(`${name} ran and is no known test file`);
    if (part.total === 1) for (const name of found) if (!names.includes(name)) problems.push(`${name} did not run`);
    if (part.total > 1 && !names.length) problems.push('this part ran no test file');
    return { problems, notes, result: { system: process.platform, part: part.index, of: part.total, found: found.length, all: digest(found), files: names, tests: sum('tests'), passed: sum('passed'), skipped: sum('skipped') + sum('todo') + lines.filter((line) => 'skippedGroup' in line).length } };
}

function readPart(args) {
    if (!args.length) return { index: 1, total: 1 };
    const [index, total] = (args.length === 2 && args[0] === '--part' && /^[1-9]\d?\/[1-9]\d?$/.test(args[1]) ? args[1] : '0/0').split('/').map(Number);
    if (!index || index > total) throw new Error('usage: node tests/run-unit.js [--part 1/2]');
    return { index, total };
}

// How many test files run at the same time. A runner of CI has nothing else to do, so a part takes one file for each core.
// On a PC Node would take all cores but one: a single file where there are two cores, and nearly the whole PC where there
// are many. Most files wait more than they work, so a small PC takes more files than cores, and a big one half of its cores
const MIN_FILES = 4;
function filesAtOnce(part, cores, byHand = process.env.TEST_FILES) {
    if (byHand && !/^[1-9]\d?$/.test(byHand)) throw new Error('TEST_FILES has to be a number from 1 to 99');
    if (byHand) return Number(byHand);
    return part.total > 1 ? cores : Math.max(MIN_FILES, Math.ceil(cores / 2));
}

// the arguments for Node; out: the file for the reporter
const nodeArgs = (part, out, cores = os.availableParallelism()) => ['--require', './tests/unit/consoleToStderr.js', '--test',
    `--test-timeout=${FILE_LIMIT_MS}`,
    `--test-concurrency=${filesAtOnce(part, cores)}`,
    ...(part.total > 1 ? [`--test-shard=${part.index}/${part.total}`] : []),
    `--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout',
    '--test-reporter=./tests/run-unit.js', `--test-reporter-destination=${out}`, 'tests/unit/**/*.test.js'];

function main() {
    const part = readPart(process.argv.slice(2)), found = findTests();
    // on a PC other programs go first: the person who works on it, and the kiosk that may run on it. The test files take this over
    const low = os.constants.priority.PRIORITY_BELOW_NORMAL;
    if (part.total === 1 && os.getPriority() < low) try { os.setPriority(low); } catch { /* then it runs like any other program */ }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-unit-')), out = path.join(folder, 'report.jsonl');
    let run, lines = [], broken = null;
    try {
        run = spawnSync(process.execPath, nodeArgs(part, out), { cwd: ROOT, stdio: 'inherit', ...(part.total > 1 ? { timeout: PART_LIMIT_MS, killSignal: 'SIGKILL' } : {}) });
        try { lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch (e) { broken = e.message; }
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }

    const { problems, notes, result } = check(found, lines, part, Boolean(process.env.CI));
    for (const name of misnamed()) problems.push(`${name} holds tests and its name does not end in .test.js, so they never run`);
    if (broken) problems.unshift(`the report of the test run could not be read: ${broken}`);
    const failed = lines.filter((line) => 'failed' in line);
    if (run.error) problems.unshift(`the run did not end by itself (${run.error.code})`);
    if (failed.length && run.status === 0) problems.push('a group of tests failed, and Node counts that nowhere');
    const say = (text) => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`); };
    say(`Unit tests, part ${part.index} of ${part.total}: ${result.files.length} of ${found.length} test files, ${result.tests} tests, ${result.passed} passed, ${result.skipped} skipped.`);
    for (const line of failed) say(`failed: ${line.in}: ${line.failed}${line.late ? ' (it did not end in time)' : ''}`);
    for (const note of notes) say(`only skipped here, and CI does not allow that: ${note}`);
    for (const problem of problems) say(`not complete: ${problem}`);
    if (run.status === 0 && !problems.length && process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `part${part.index}=${JSON.stringify(result)}\n`);
    process.exit(run.status || (run.status === null || problems.length ? 1 : 0));
}

module.exports = reporter;
Object.assign(module.exports, { check, digest, filesAtOnce, findTests, misnamed, nodeArgs, readPart });
if (require.main === module) main();
// <Jun Kai end>
