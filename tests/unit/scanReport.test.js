// Owner: Role 3, Jun Kai.
// Unit tests for .github/scripts/scan-report.js: a scan result that is missing, damaged, double, old or not finished must
// never read as a scan that found nothing. Each case is a folder with made up result files and a run of the real program.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PROGRAM = path.join(__dirname, '..', '..', '.github', 'scripts', 'scan-report.js');
const PAGES = { 'admin-login': 'https://localhost:3000/admin', 'admin-feedback': 'https://localhost:3000/feedback/', 'admin-pledgeboard': 'https://localhost:3000/pledgeboard/', 'admin-tree': 'https://localhost:3000/tree/', 'kiosk-feedback': 'http://localhost:3003/feedback' };
const STARTED = Date.parse('2026-12-25T10:48:00Z');

// files: { name: text or an object that is written as JSON }. Gives the exit code and the printed words
function run(mode, files, { target = '', more = [], env = {} } = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-scan-'));
    try {
        for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), typeof value === 'string' ? value : JSON.stringify(value));
        const r = spawnSync(process.execPath, [PROGRAM, mode, path.join(folder, target), ...more], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', ...env } });
        return { code: r.status, words: r.stdout + r.stderr };
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}
const isDone = (r, words) => { assert.equal(r.code, 0, r.words); assert.match(r.words, words); assert.doesNotMatch(r.words, /not complete|::error::/); };
const isNotDone = (r, words) => { assert.equal(r.code, 1, r.words); assert.match(r.words, /State: not complete/); assert.match(r.words, words); assert.doesNotMatch(r.words, /State: completed/); };

// ---------------------------------------------------------------- the running servers
// the parts of a real ZAP 2.17.1 report that the program reads
function zapReport(name, { alerts = [{ pluginid: '10038', name: 'Header not set', riskcode: '2', cweid: '693', instances: [{ uri: PAGES[name] }] }], opened = '41', created = '2026-12-25T10:49:41.944541232Z' } = {}) {
    const site = new URL(PAGES[name]).origin;
    return { '@programName': 'ZAP', '@version': '2.17.1', created, insights: [{ site: '', key: 'insight.log.error', statistic: '1' }, { site, key: 'insight.endpoint.total', statistic: opened }], site: [{ '@name': site, alerts }], made: name };
}
function zapFiles(names = Object.keys(PAGES), change = {}) {
    const files = { started: String(STARTED) };
    for (const name of names) { files[`${name}.json`] = zapReport(name); files[`${name}.exit`] = '0\n'; files[`${name}.html`] = '<html>'; }
    Object.assign(files, change);
    for (const [name, value] of Object.entries(files)) if (value === null) delete files[name];
    return files;
}
const zap = (files, pages = PAGES) => run('zap', files, { env: { ZAP_PAGES: Object.entries(pages).map(([name, url]) => `${name}=${url}`).join('\n') + '\n' } });

test('five new reports for the five pages are a finished scan, with or without findings', () => {
    isDone(zap(zapFiles()), /5 page\(s\) expected, 5 scanned to the end, 1 kind\(s\) of finding: 1 medium[\s\S]*State: completed with findings/);
    const clean = zapFiles();
    for (const name of Object.keys(PAGES)) clean[`${name}.json`] = zapReport(name, { alerts: [] });
    isDone(zap(clean), /5 scanned to the end, 0 kind\(s\) of finding[\s\S]*State: completed, nothing found/);
});

test('none, one or four of the five reports are not a finished scan, and the pages without one are named', () => {
    const names = Object.keys(PAGES);
    isNotDone(zap({}), /admin-login: no usable report: there is no such file[\s\S]*kiosk-feedback: no usable report/);
    isNotDone(zap({ started: String(STARTED) }), /5 page\(s\) expected, 0 scanned to the end/);
    isNotDone(zap(zapFiles(names.slice(0, 1))), /1 scanned to the end[\s\S]*- admin-feedback: the scan failed to run \(it did not get to its end\)/);
    for (const left of names) isNotDone(zap(zapFiles(names.filter((name) => name !== left))), new RegExp(`4 scanned to the end[\\s\\S]*- ${left}: no usable report`));
});

test('a report about another address, or without its list of findings, does not count', () => {
    const other = 'https://localhost:9999', bad = (change) => { const report = zapReport('admin-tree'); change(report); isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': report })), /admin-tree: its report does not show that https:\/\/localhost:3000 was opened/); };
    bad((report) => { report.site[0]['@name'] = other; });
    bad((report) => { report.insights[1].site = other; });
    bad((report) => { delete report.site[0].alerts; });
});

test('an empty, damaged, double, old or foreign report does not count', () => {
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': '' })), /admin-tree: no usable report: it is damaged/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': JSON.stringify(zapReport('admin-tree')).slice(0, 200) })), /admin-tree: no usable report: it is damaged/);
    for (const empty of ['', 'null', '[]', '{}', '""']) isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': empty })), /- admin-tree: /);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': zapReport('admin-feedback') })), /admin-tree: its report is a copy of the one of admin-feedback/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': zapReport('admin-tree', { created: '2026-12-25T10:47:59Z' }) })), /admin-tree: its report was not made in this run/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': zapReport('admin-tree', { created: null }) })), /admin-tree: its report was not made in this run \(made at an unknown time/);
    isNotDone(zap(zapFiles(undefined, { started: null })), /the time the scans started was not written down/);
    // a report of the wrong server, and one of a server that never answered
    isNotDone(zap(zapFiles(undefined, { 'kiosk-feedback.json': { ...zapReport('admin-tree'), made: 'x' } })), /kiosk-feedback: its report does not show that http:\/\/localhost:3003 was opened/);
    for (const site of [[], undefined]) isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': { ...zapReport('admin-tree'), site } })), /admin-tree: its report does not show/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': zapReport('admin-tree', { opened: '0' }) })), /admin-tree: its report does not show/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': zapReport('admin-tree', { opened: '0' }) })), /admin-tree: its report does not show/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.json': { ...zapReport('admin-tree'), insights: [] } })), /admin-tree: its report does not show/);
});

test('a scan that ended with an error does not count, even when it left a report', () => {
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.exit': '3\n' })), /admin-tree: the scan failed to run \(ZAP ended with code 3\)/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.exit': null })), /admin-tree: the scan failed to run \(it did not get to its end\)/);
});

test('a second try is named, and only a first try without an answer may have one', () => {
    isDone(zap(zapFiles(undefined, { 'admin-tree.first': '3\n' })), /admin-tree \| \S+ \| completed with findings \(second try\)[\s\S]*- admin-tree: the first try gave no report \(ZAP ended with code 3\)/);
    isNotDone(zap(zapFiles(undefined, { 'admin-tree.first': '3\n', 'admin-tree.exit': '3\n', 'admin-tree.json': null })), /failed to run \(second try\)[\s\S]*- admin-tree: the scan failed to run twice \(ZAP ended with code 3\)/);
    for (const code of ['0', '1', '2']) isNotDone(zap(zapFiles(undefined, { 'admin-tree.first': `${code}\n` })), new RegExp(`admin-tree: it was scanned again although its first try had ended with code ${code}`));
});

test('the list of pages decides: no list, or a report for a page that is not on it, is not a finished scan', () => {
    isNotDone(zap(zapFiles(), {}), /ZAP_PAGES names no page/);
    isNotDone(zap(zapFiles(undefined, { 'another.json': zapReport('admin-tree', { opened: '7' }) })), /another\.json is a report nobody asked for/);
});

// ---------------------------------------------------------------- the project's own code
const sarif = (results = [], rules = 23) => ({ runs: [{ tool: { driver: { name: 'CodeQL' }, extensions: [{ name: 'codeql/x', rules: Array.from({ length: rules }, (_, i) => ({ id: `r${i}`, properties: { 'security-severity': '7.5' }, shortDescription: { text: `Rule ${i}` } })) }] }, results }] });
const hit = { ruleId: 'r1', locations: [{ physicalLocation: { artifactLocation: { uri: 'backend/x.js' }, region: { startLine: 4 } } }] };

test('one CodeQL result with rules is a finished scan, with or without findings', () => {
    isDone(run('codeql', { 'actions.sarif': sarif() }), /23 rules, 0 finding\(s\)[\s\S]*completed, nothing found/);
    isDone(run('codeql', { 'javascript.sarif': sarif([hit]) }), /1 finding\(s\): 1 high[\s\S]*completed with findings/);
});

test('no, two, damaged or empty CodeQL results are not a finished scan', () => {
    isNotDone(run('codeql', {}), /no result file was written/);
    isNotDone(run('codeql', {}, { target: 'nothing-here' }), /no result file was written/);
    isNotDone(run('codeql', { 'a.sarif': sarif(), 'b.sarif': sarif() }), /one result file is expected and there are 2/);
    isNotDone(run('codeql', { 'a.sarif': '{"runs": [' }), /a\.sarif holds no scan: it is damaged/);
    for (const empty of ['null', '{}', '{"runs":[]}']) isNotDone(run('codeql', { 'a.sarif': empty }), /holds no scan/);
    isNotDone(run('codeql', { 'a.sarif': { runs: [{ tool: { driver: { name: 'CodeQL' } } }] } }), /without a list of results/);
    isNotDone(run('codeql', { 'a.sarif': { runs: [{}] } }), /without a list of results/);
    isNotDone(run('codeql', { 'a.sarif': sarif([], 0) }), /names no rule/);
    const stopped = sarif();
    stopped.runs[0].invocations = [{ executionSuccessful: false }];
    isNotDone(run('codeql', { 'a.sarif': stopped }), /did not run to its end/);
});

// ---------------------------------------------------------------- the packages
const auditAnswer = (count = {}, total = 292, vulnerabilities = {}) => ({ vulnerabilities, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0, ...count }, dependencies: { prod: total, total } } });
const audit = (text) => run('audit', { 'npm-audit.json': text }, { target: 'npm-audit.json' });

test('the package scan fails on a high finding and on every answer that does not prove that it looked', () => {
    isDone(audit(auditAnswer()), /292 packages checked, 0 package\(s\)[\s\S]*completed, nothing found/);
    isDone(audit(auditAnswer({ low: 1, total: 1 }, 292, { x: { name: 'x', severity: 'low', via: ['y'], isDirect: false } })), /completed with findings/);
    assert.equal(audit(auditAnswer({ critical: 1, total: 1 }, 292, { x: { name: 'x', severity: 'critical', via: [], isDirect: true } })).code, 1);
    const high = audit(auditAnswer({ high: 1, total: 1 }, 292, { x: { name: 'x', severity: 'high', via: [], isDirect: true } }));
    assert.equal(high.code, 1);
    assert.match(high.words, /::error::x: high severity[\s\S]*State: completed with findings/);
    isNotDone(run('audit', {}, { target: 'npm-audit.json' }), /there is no such file/);
    isNotDone(audit(''), /it is damaged/);
    isNotDone(audit({ error: { summary: 'registry is down' } }), /registry is down/);
    isNotDone(audit('null'), /unknown error/);
    isNotDone(audit({ metadata: {} }), /no count of the vulnerabilities/);
    isNotDone(audit(auditAnswer({}, 0)), /no package was compared/);
});

// ---------------------------------------------------------------- ESLint
const lint = (value, code) => run('eslint', value === null ? {} : { 'r.json': value }, { target: 'r.json', more: code === null ? [] : [code] });

test('an ESLint error is red whatever the exit code says, and so is the exit code of an error', () => {
    const file = (severity) => [{ filePath: 'a.js', messages: [{ severity, ruleId: 'x', line: 1, message: 'y' }] }];
    assert.deepEqual([lint(file(2), '0').code, lint(file(1), '1').code, lint(file(1), '0').code], [1, 1, 0]);
});
const oneFile = (...messages) => ({ filePath: '/x/a.js', messages });

test('ESLint fails on an error, lists warnings, and fails when it stopped early or looked at nothing', () => {
    isDone(lint([oneFile()], '0'), /1 files checked, 0 error\(s\), 0 warning\(s\)[\s\S]*completed, nothing found/);
    isDone(lint([oneFile({ severity: 1, ruleId: 'no-unused-vars', message: 'x', line: 1 })], '0'), /- no-unused-vars: 1[\s\S]*completed with findings/);
    const bad = lint([oneFile({ severity: 2, ruleId: 'no-undef', message: 'x is not defined', line: 7 })], '1');
    assert.equal(bad.code, 1);
    assert.match(bad.words, /::error file=\/x\/a\.js,line=7::no-undef: x is not defined/);
    // the exit code of ESLint counts as well, whatever the report says
    assert.equal(lint([oneFile()], '1').code, 1);
    isNotDone(lint([oneFile()], '2'), /failed to run \(exit code 2\)/);
    isNotDone(lint([oneFile()], null), /failed to run \(exit code unknown\)/);
    isNotDone(lint([], '0'), /it names no file/);
    isNotDone(lint(null, '0'), /there is no such file/);
    isNotDone(lint('[{', '0'), /it is damaged/);
});

test('a word that is no check is refused', () => {
    assert.equal(run('other', {}).code, 2);
});
// <Jun Kai end>
