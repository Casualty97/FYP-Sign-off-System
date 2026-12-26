// <Jun Kai start>
// Turns the raw output of the checks in ci.yml into a short list in the run summary.
//   node .github/scripts/scan-report.js audit  npm-audit.json      packages (npm audit): a high or critical finding fails
//   node .github/scripts/scan-report.js codeql <folder>            the project's code (one CodeQL .sarif file): listed only
//   node .github/scripts/scan-report.js zap    <folder>            the running servers (one OWASP ZAP report for each page in
//                                                                  ZAP_PAGES): listed only
//   node .github/scripts/scan-report.js eslint <file> <exit code>  ESLint: an error fails, warnings are listed
// "Listed only" is about the findings. A result that is missing, damaged, double, old or not finished always fails, because
// a scan that did not look is not a scan that found nothing.
const fs = require('fs');
const path = require('path');

const [mode, target, extra] = process.argv.slice(2);
const lines = [];
const say = (line = '') => { lines.push(line); console.log(line); };
const cell = (text) => String(text ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
function finish(code) {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
    process.exit(code);
}
// The last word on a check: it is done (with or without findings), or its result cannot be trusted and the job fails
function done(findings, code = 0) {
    say(`\nState: ${findings ? 'completed with findings' : 'completed, nothing found'}.`);
    finish(code);
}
function notDone(what, problems) {
    say('\nState: not complete, so this result does not count as a check.');
    for (const problem of problems) { say(`- ${problem}`); console.log(`::error::${what}: ${problem}`); }
    finish(1);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { unreadable: e.code === 'ENOENT' ? 'there is no such file' : `it is damaged (${e.message})` }; } };
const listFiles = (folder, end) => { try { return fs.readdirSync(folder).filter((f) => f.endsWith(end)).sort(); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };

function audit(file) {
    const report = readJson(file), known = report && report.metadata;
    say('### Package scan (npm audit)');
    // no answer from the registry is not the same as "nothing found", so the job fails
    if (!known) return notDone('npm audit', [`npm audit gave no result: ${cell(report && (report.unreadable || (report.error && (report.error.summary || report.error.code))) || 'unknown error')}`]);
    const checked = known.dependencies && known.dependencies.total;
    if (!known.vulnerabilities || !Number.isInteger(known.vulnerabilities.total)) return notDone('npm audit', ['the answer holds no count of the vulnerabilities']);
    if (!(checked > 0)) return notDone('npm audit', ['no package was compared with the list of known vulnerabilities']);
    const order = ['critical', 'high', 'moderate', 'low', 'info'];
    const found = Object.values(report.vulnerabilities || {}).sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.name.localeCompare(b.name));
    const count = report.metadata.vulnerabilities;
    const blocking = (count.critical || 0) + (count.high || 0);
    say(`${checked} packages checked, ${count.total} package(s) with a known vulnerability: ${count.critical || 0} critical, ${count.high || 0} high, ${count.moderate || 0} moderate, ${count.low || 0} low.`);
    if (found.length) {
        say();
        say('| Package | Severity | In package.json | Comes in through | Fix |');
        say('| --- | --- | --- | --- | --- |');
        for (const v of found) {
            const through = [...new Set((v.via || []).map((x) => (typeof x === 'string' ? x : x.title)))].slice(0, 3).join('; ');
            const fix = v.fixAvailable === true ? 'npm audit fix' : v.fixAvailable && v.fixAvailable.name ? `${v.fixAvailable.name}@${v.fixAvailable.version}${v.fixAvailable.isSemVerMajor ? ' (major version)' : ''}` : 'no fixed version yet';
            say(`| ${cell(v.name)} | ${v.severity} | ${v.isDirect ? 'yes' : 'no'} | ${cell(through)} | ${cell(fix)} |`);
            if (v.severity === 'critical' || v.severity === 'high') console.log(`::error::${v.name}: ${v.severity} severity vulnerability (${through}). Fix: ${fix}`);
            else console.log(`::warning::${v.name}: ${v.severity} severity vulnerability (${through}). Fix: ${fix}`);
        }
    }
    if (blocking) say('\nA high or critical finding fails this check. Run `npm audit fix` in the project folder, test, and commit package.json and package-lock.json.');
    done(count.total, blocking ? 1 : 0);
}

function codeql(folder) {
    const files = listFiles(folder, '.sarif'), problems = [];
    say('### Code scan (CodeQL)');
    // each run of the job scans one language and writes one file
    if (files.length !== 1) return notDone('CodeQL', [files.length ? `one result file is expected and there are ${files.length}: ${files.join(', ')}` : 'no result file was written']);
    const rows = [];
    let ruleCount = 0;
    for (const file of files) {
        const report = readJson(path.join(folder, file)), runs = report && Array.isArray(report.runs) ? report.runs : [];
        if (!runs.length) problems.push(`${file} holds no scan: ${(report && report.unreadable) || 'the list of runs is empty'}`);
        for (const run of runs) {
            const rules = new Map();
            if (!run || !run.tool || !run.tool.driver || !Array.isArray(run.results)) { problems.push(`${file} holds a scan without a list of results`); continue; }
            if ((run.invocations || []).some((one) => one && one.executionSuccessful === false)) problems.push(`${file} says that the scan did not run to its end`);
            for (const part of [run.tool.driver, ...(run.tool.extensions || [])]) for (const rule of part.rules || []) rules.set(rule.id, rule);
            ruleCount += rules.size;
            for (const result of run.results) {
                const rule = rules.get(result.ruleId) || {};
                const where = ((result.locations || [])[0] || {}).physicalLocation || {};
                rows.push({
                    score: Number((rule.properties || {})['security-severity'] || 0), rule: result.ruleId,
                    title: (rule.shortDescription || {}).text || result.ruleId,
                    place: `${(where.artifactLocation || {}).uri || '?'}:${(where.region || {}).startLine || '?'}`,
                });
            }
        }
    }
    if (!problems.length && !ruleCount) problems.push('the scan names no rule, so nothing was looked for');
    if (problems.length) return notDone('CodeQL', problems);
    const level = (score) => (score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : score > 0 ? 'low' : 'note');
    const tally = {};
    for (const row of rows) tally[level(row.score)] = (tally[level(row.score)] || 0) + 1;
    say(`${ruleCount} rules, ${rows.length} finding(s)${rows.length ? ': ' + ['critical', 'high', 'medium', 'low', 'note'].filter((k) => tally[k]).map((k) => `${tally[k]} ${k}`).join(', ') : ''}. The full list with the code path of each one is in the repository's Security tab, under Code scanning.`);
    if (rows.length) {
        const byRule = new Map();
        for (const row of rows) { if (!byRule.has(row.rule)) byRule.set(row.rule, { ...row, places: [] }); byRule.get(row.rule).places.push(row.place); }
        say();
        say('| Severity | Rule | What it means | Count | Where (first 4) |');
        say('| --- | --- | --- | --- | --- |');
        for (const r of [...byRule.values()].sort((a, b) => b.score - a.score || b.places.length - a.places.length)) {
            say(`| ${level(r.score)}${r.score ? ` (${r.score})` : ''} | ${cell(r.rule)} | ${cell(r.title)} | ${r.places.length} | ${cell(r.places.slice(0, 4).join(', '))} |`);
        }
    }
    done(rows.length);
}

// ZAP_PAGES holds one "name=address" a line, the same list scan-pages.js works through. Next to <name>.json it leaves
// <name>.exit (how ZAP ended), <name>.first (how its first try ended, when that gave no answer and the page was scanned once
// more) and, once before the first scan, the file "started" (the time in milliseconds).
function zap(folder) {
    const pages = (process.env.ZAP_PAGES || '').split('\n').map((line) => /^\s*([a-z0-9-]+)=(https?:\/\/\S+)\s*$/.exec(line)).filter(Boolean).map(([, name, url]) => ({ name, url }));
    const text = (file) => { try { return fs.readFileSync(path.join(folder, file), 'utf8').trim(); } catch (e) { return ''; } };
    const started = Number(text('started')), files = listFiles(folder, '.json'), problems = [], seen = new Map(), rows = [];
    say('### Scan of the running servers (OWASP ZAP baseline)');
    if (!pages.length) problems.push('ZAP_PAGES names no page, so nobody knows which reports to expect');
    if (!(started > 0)) problems.push('the time the scans started was not written down, so an old report could not be told from a new one');
    const alerts = new Map(), risk = ['info', 'low', 'medium', 'high'], again = [];
    for (const { name, url } of pages) {
        const file = `${name}.json`, before = problems.length, raw = text(file), exit = text(`${name}.exit`), first = text(`${name}.first`), report = readJson(path.join(folder, file)) || {};
        if (exit !== '0') problems.push(`${name}: the scan failed to run${first ? ' twice' : ''} (${exit ? `ZAP ended with code ${cell(exit)}` : 'it did not get to its end'})`);
        if (first) again.push(`${name}: the first try gave no report (ZAP ended with code ${cell(first)}), so the page was scanned a second time.`);
        // these codes are an answer, and scanning until the answer is a better one is no check
        if (['0', '1', '2'].includes(first)) problems.push(`${name}: it was scanned again although its first try had ended with code ${first}`);
        const tried = first ? ' (second try)' : '', site = Array.isArray(report.site) ? report.site.find((s) => s && s['@name'] === new URL(url).origin) : null;
        const opened = (Array.isArray(report.insights) ? report.insights : []).find((i) => i && i.key === 'insight.endpoint.total' && i.site === new URL(url).origin);
        const count = Number(opened && opened.statistic);
        if (report.unreadable) problems.push(`${name}: no usable report: ${report.unreadable}`);
        else if (seen.has(raw)) problems.push(`${name}: its report is a copy of the one of ${seen.get(raw)}`);
        else if (!(Date.parse(report.created) >= started)) problems.push(`${name}: its report was not made in this run (made ${cell(report.created) || 'at an unknown time'})`);
        else if (!site || !Array.isArray(site.alerts) || !(count > 0)) problems.push(`${name}: its report does not show that ${new URL(url).origin} was opened`);
        seen.set(raw, name);
        if (problems.length > before) { rows.push(`| ${name} | ${url} | ${report.unreadable ? 'failed to run' : 'not complete'}${tried} | | |`); continue; }
        rows.push(`| ${name} | ${url} | ${site.alerts.length ? 'completed with findings' : 'completed, nothing found'}${tried} | ${count} | ${site.alerts.length} |`);
        for (const alert of site.alerts) {
            const key = `${alert.pluginid}|${alert.name}`;
            if (!alerts.has(key)) alerts.set(key, { name: alert.name, risk: Number(alert.riskcode), cwe: alert.cweid, urls: new Set(), fix: alert.solution });
            for (const hit of alert.instances || []) alerts.get(key).urls.add(hit.uri);
        }
    }
    for (const file of files) if (!pages.some((page) => file === `${page.name}.json`)) problems.push(`${file} is a report nobody asked for`);
    if (rows.length) say(['| Page | Address | State | Addresses opened | Kinds of finding |', '| --- | --- | --- | --- | --- |', ...rows, ''].join('\n'));
    for (const text of again) { say(`- ${text}`); console.log(`::warning::${text}`); }
    if (again.length) say('What ZAP wrote in the first try stands in the log of the step before and in the download.\n');
    const list = [...alerts.values()].sort((a, b) => b.risk - a.risk || a.name.localeCompare(b.name));
    const tally = list.reduce((t, a) => { t[risk[a.risk]] = (t[risk[a.risk]] || 0) + 1; return t; }, {});
    say(`${rows.length} page(s) expected, ${rows.filter((row) => row.includes('| completed')).length} scanned to the end, ${list.length} kind(s) of finding${list.length ? ': ' + ['high', 'medium', 'low', 'info'].filter((k) => tally[k]).map((k) => `${tally[k]} ${k}`).join(', ') : ''}. The full reports are in the run's "zap-reports" download.`);
    if (list.length) {
        say();
        say('| Risk | Finding | CWE | Addresses hit | Example |');
        say('| --- | --- | --- | --- | --- |');
        for (const a of list) say(`| ${risk[a.risk]} | ${cell(a.name)} | ${a.cwe && a.cwe !== '-1' ? a.cwe : ''} | ${a.urls.size} | ${cell([...a.urls][0] || '')} |`);
    }
    if (problems.length) return notDone('ZAP', problems);
    done(list.length);
}

// ESLint ends with 0 (no error) or 1 (errors). Every other code means that it stopped before it had looked at the files
function eslint(file, code) {
    const report = readJson(file);
    say('### ESLint');
    if (!['0', '1'].includes(code)) return notDone('ESLint', [`it failed to run (exit code ${cell(code) || 'unknown'})`]);
    if (!Array.isArray(report) || !report.length) return notDone('ESLint', [`no usable report: ${report && report.unreadable ? report.unreadable : 'it names no file'}`]);
    let errors = 0, warnings = 0;
    const byRule = {};
    for (const one of report) for (const m of one.messages) {
        if (m.severity === 2) { errors++; console.log(`::error file=${one.filePath},line=${m.line}::${m.ruleId}: ${m.message}`); } else { warnings++; byRule[m.ruleId] = (byRule[m.ruleId] || 0) + 1; }
    }
    say(`${report.length} files checked, ${errors} error(s), ${warnings} warning(s).\n`);
    for (const [rule, n] of Object.entries(byRule)) say(`- ${rule}: ${n}`);
    done(errors + warnings, errors || code === '1' ? 1 : 0);
}

if (mode === 'audit') audit(target);
else if (mode === 'codeql') codeql(target);
else if (mode === 'zap') zap(target);
else if (mode === 'eslint') eslint(target, extra);
else { console.error('usage: scan-report.js audit|codeql|zap|eslint <file or folder>'); process.exit(2); }
// <Jun Kai end>
