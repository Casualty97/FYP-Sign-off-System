// Owner: Role 3, Jun Kai.
// The last word of a CI run (jobs ci-summary and scan-summary in ci.yml). GitHub hands over how each job ended. A job that
// was skipped is only fine when the change did not need it, and that is worked out here from the kind of run and the
// areas the job "changes" found. So a job that is skipped by mistake, cancelled or missing turns the check red.
//   node .github/scripts/ci-summary.js required   the jobs that can stop a merge (the only required check)
//   node .github/scripts/ci-summary.js scans      the two scans that cannot stop a merge
// Reads NEEDS (toJSON(needs)), EVENT, ACTOR, REF, SCOPE and, for the state of the scans, RUN_ID, RUN_ATTEMPT and GITHUB_TOKEN.
// <Jun Kai start>
const fs = require('fs');
const crypto = require('crypto');

const always = () => true;
const area = (name) => (run) => run.event !== 'pull_request' || run.areas[name] === 'true';
// The installer jobs may also be left out of a run by hand on a branch, when no changed file is in their list. Only a run by
// hand has a scope
const byHandOnBranch = (run) => run.scope === 'change' && String(run.ref).startsWith('refs/heads/') && run.ref !== 'refs/heads/main';
const installer = [(run) => !(run.event === 'pull_request' || byHandOnBranch(run)) || run.areas.install === 'true', 'the change does not touch the installer'];
// Every job of ci.yml and when it has to run, with the reason that is shown when it does not
const JOBS = {
    required: {
        changes: [always],
        'pr-rules': [(run) => run.event === 'pull_request' && run.actor !== 'dependabot[bot]', 'only for a pull request of a person'],
        'secret-scan': [always], static: [always], unit: [always], 'unit-windows': [always], smoke: [always],
        'dependency-audit': [always],
        'installer-checks': installer, package: installer, 'power-cut': installer, 'put-back': installer,
    },
    scans: { changes: [always], 'code-scan': [always], 'app-scan': [area('backend'), 'the change does not touch the servers'] },
};

// state in words, and whether it may count as fine
function judge(expected, result, why) {
    if (!result) return ['missing: the job is not in the list GitHub handed over', false];
    if (result === 'success') return ['passed', true];
    if (result === 'skipped') return expected ? ['SKIPPED BY SURPRISE: it had to run for this change', false] : [`skipped on purpose: ${why}`, true];
    if (result === 'failure') return ['failed', false];
    return [`did not finish (${result})`, false];
}

// The parts of the unit tests: each one says which files it ran and which files there are. The parts of the three long
// install tests say the same about their sections (tests/install/parts.ps1)
function unitParts(outputs, title = 'Unit tests', system = 'linux', what = 'test file') {
    const problems = [], parts = [];
    for (const [key, value] of Object.entries(outputs || {})) {
        if (!/^part\d+$/.test(key)) continue;
        try { parts.push(JSON.parse(value)); } catch (e) { problems.push(`${key} left no readable record`); }
    }
    const total = parts.length ? parts[0].of : 0, files = parts.flatMap((part) => part.files);
    for (let i = 1; i <= total; i++) if (parts.filter((part) => part.part === i).length !== 1) problems.push(`part ${i} of ${total} left no record`);
    if (!parts.length) problems.push('no part left a record');
    if (parts.some((part) => part.of !== total || part.all !== parts[0].all)) problems.push(`the parts did not see the same ${what}s`);
    if (parts.some((part) => part.system !== system)) problems.push(`a part did not run on ${system}`);
    for (const part of parts) if (!(part.tests > 0)) problems.push(`part ${part.part} did not check anything`);
    if (new Set(files).size !== files.length) problems.push(`a ${what} ran in more than one part`);
    if (parts.length && crypto.createHash('sha256').update([...files].sort().join('\n')).digest('hex') !== parts[0].all) problems.push(`the parts ran ${files.length} ${what}s and there are ${parts[0].found}`);
    const sum = (key) => parts.reduce((n, part) => n + part[key], 0);
    return { all: parts.length ? parts[0].all : '', problems: problems.map((problem) => `${title}: ${problem}`), line: parts.length ? `${title}: ${files.length} of ${parts[0].found} ${what}s ran in ${parts.length} part(s), ${sum('tests')} tests, ${sum('passed')} passed, ${sum('skipped')} skipped.` : '' };
}

function review(group, needs, run) {
    const problems = [], rows = [], changes = needs.changes || {};
    run = { ...run, areas: changes.outputs || {} };
    if (!run.event) problems.push('the kind of run is not known');
    // without the changed areas nobody can say which jobs had to run
    for (const name of run.event === 'pull_request' ? ['backend', 'install'] : byHandOnBranch(run) ? ['install'] : []) if (!['true', 'false'].includes(run.areas[name])) problems.push(`the job changes did not say whether the area "${name}" changed`);
    for (const [name, [expects, why]] of Object.entries(JOBS[group])) {
        const [state, fine] = judge(expects(run), (needs[name] || {}).result, why);
        rows.push([name, state]);
        if (!fine) problems.push(`${name}: ${state}`);
    }
    for (const name of Object.keys(needs)) if (!JOBS[group][name]) problems.push(`${name}: this script has no rule for the job, so nobody knows whether it had to run`);
    const units = [], lists = new Set();
    if (group === 'required') {
        // the smoke test runs on Linux and, when the servers changed, on Windows too: one result stands for both
        if ((needs.smoke || {}).result === 'success') for (const system of ['Linux', ...(area('backend')(run) ? ['Windows'] : [])]) if (((needs.smoke || {}).outputs || {})[system] !== 'done') problems.push(`smoke: it did not reach its end on ${system}`);
        for (const [name, title, system] of [['unit', 'Unit tests on Linux', 'linux'], ['unit-windows', 'Unit tests on Windows', 'win32']]) {
            if ((needs[name] || {}).result !== 'success') continue;
            const { problems: missing, line, all } = unitParts(needs[name].outputs, title, system);
            problems.push(...missing);
            if (line) { units.push(line); lists.add(all); }
        }
        if (lists.size > 1) problems.push('Linux and Windows did not see the same test files');
        for (const [name, title, what] of [['package', 'Life of an install', 'section'], ['put-back', 'Updates that fail in the database', 'section'], ['power-cut', 'Power cuts during an update', 'piece']]) {
            if ((needs[name] || {}).result !== 'success') continue;
            const { problems: missing, line } = unitParts(needs[name].outputs, title, 'win32', what);
            problems.push(...missing);
            if (line) units.push(line);
        }
    }
    return { rows, problems, units };
}

// What GitHub knows about the scans at this moment. It is only shown and decides nothing
async function scanStates(run) {
    try {
        const r = await fetch(`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.RUN_ID}/attempts/${process.env.RUN_ATTEMPT}/jobs?per_page=100`,
            { headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return describeScans((await r.json()).jobs, run);
    } catch (e) { return [`The state of code-scan (CodeQL) and app-scan (ZAP) could not be read (${e.message}).`]; }
}
function describeScans(jobs, run) {
    return ['code-scan', 'app-scan'].flatMap((name) => {
        const [expects, why] = JOBS.scans[name], own = jobs.filter((job) => job.name === name || job.name.startsWith(`${name} (`));
        if (!own.length) return [`${name}: not started yet`];
        return own.map((job) => `${job.name}: ${job.status === 'completed' ? judge(expects(run), job.conclusion, why)[0] : 'not finished yet'}`);
    });
}

async function main() {
    const group = process.argv[2];
    if (!JOBS[group]) { console.error('usage: ci-summary.js required|scans'); process.exit(2); }
    const needs = JSON.parse(process.env.NEEDS || '{}'), run = { event: process.env.EVENT, actor: process.env.ACTOR, ref: process.env.REF, scope: process.env.SCOPE };
    const { rows, problems, units } = review(group, needs, run), lines = [];
    lines.push(group === 'required' ? '### Required checks' : '### Scans that are not part of the required check', '', '| Job | State |', '| --- | --- |', ...rows.map(([name, state]) => `| ${name} | ${state} |`), '');
    if (group === 'required' && byHandOnBranch(run)) lines.push('This run by hand had the scope "change": like a pull request, it leaves the installer jobs out when no changed file is in their list. The push to main runs them always.', '');
    if (units.length) lines.push(...units.map((line) => `- ${line}`), '');
    if (problems.length) lines.push('**Not passed:**', '', ...problems.map((problem) => `- ${problem}`), '');
    else lines.push(group === 'required' ? 'Every job that can stop a merge passed, or was not needed for this change.' : 'Both scans did their work, or were not needed for this change. What they found stands in their own summaries.', '');
    if (group === 'required') {
        lines.push('Not part of this check: code-scan (CodeQL) and app-scan (ZAP). A merge does not wait for them, so read their result yourself. When this was written:', '');
        lines.push(...(await scanStates({ ...run, areas: (needs.changes || {}).outputs || {} })).map((line) => `- ${line}`), '');
    }
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
    for (const problem of problems) console.log(`::error::${problem}`);
    process.exitCode = problems.length ? 1 : 0;
}

module.exports = { JOBS, review, unitParts, describeScans, byHandOnBranch };
if (require.main === module) main();
// <Jun Kai end>
