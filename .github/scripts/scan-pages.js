// Owner: Role 3, Jun Kai.
// Scans each page of ZAP_PAGES ("name=address", one on a line) with OWASP ZAP, three at a time (job app-scan in ci.yml).
//   node .github/scripts/scan-pages.js <folder for the reports> <folder for the work>
// For each page it leaves <name>.json, <name>.html and <name>.exit (the code ZAP ended with), which scan-report.js reads.
// Now and then ZAP stops without a word: code 3, no report, and the other pages are fine. Such a page is scanned once more,
// alone, after the others, and <name>.first keeps the code of its first try. Everything else is an answer about the page and
// never gets a second try: the codes 0 to 2, a report (<name>.json), and ZAP's own list of what went wrong, which it writes
// when the page did not open. A page that does not open after the first round is not scanned again either.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IMAGE = 'ghcr.io/zaproxy/zaproxy:stable';
const AT_A_TIME = 3;
const LOG_LINES = 40;
const ITS_OWN_LIST = 'Automation plan failures';

const readPages = (text) => String(text || '').split('\n').map((line) => /^\s*([a-z0-9-]+)=(https?:\/\/\S+)\s*$/.exec(line)).filter(Boolean).map(([, name, url]) => ({ name, url }));

// One scan in a folder of its own, because ZAP writes its plan (zap.yaml) next to the report.
// -m 2: the search for links may take up to 2 minutes, so a scan that shares the runner is not cut short
function scan({ name, url }, own, box, docker) {
    fs.mkdirSync(own, { recursive: true });
    fs.chmodSync(own, 0o777);
    const out = fs.openSync(path.join(own, 'output.log'), 'w'), from = Date.now();
    const args = ['run', '--name', box, '--user', 'root', '--network', 'host', '-v', `${path.resolve(own)}:/zap/wrk:rw`, IMAGE,
        'zap-baseline.py', '-t', url, '-m', '2', '-I', '-J', `${name}.json`, '-r', `${name}.html`];
    return new Promise((done) => {
        const end = (code) => { fs.closeSync(out); done({ code, seconds: Math.round((Date.now() - from) / 1000), report: fs.existsSync(path.join(own, `${name}.json`)), list: fs.readFileSync(path.join(own, 'output.log'), 'utf8').includes(ITS_OWN_LIST) }); };
        const run = spawn(docker[0], [...docker.slice(1), ...args], { stdio: ['ignore', out, out] });
        run.once('error', (e) => end(e.code));
        run.once('exit', (code, signal) => end(code ?? signal));
    });
}

// What ZAP wrote for itself is inside the container and goes with it, so it is taken out first
function showLog(name, own, box, docker, say) {
    const ask = (...args) => spawnSync(docker[0], [...docker.slice(1), ...args], { encoding: 'utf8' });
    const file = path.join(own, 'zap.log');
    say(`${name}: the container ended with ${(ask('inspect', '--format', '{{json .State}}', box).stdout || 'no known state').trim()}`);
    ask('cp', `${box}:/root/.ZAP/zap.log`, file);
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n') : ['(there is no log)'];
    say([`::group::${name}: the last ${LOG_LINES} lines of zap.log`, ...lines.slice(-LOG_LINES), '::endgroup::'].join('\n'));
}

// the same question ci.yml asks each page before the first scan
const opens = (url) => spawnSync('curl', ['-skfL', '--max-time', '20', '-o', os.devNull, url]).status === 0;

async function scanPages({ pages, reports, work, docker = ['docker'], say = console.log, answers = opens }) {
    const noAnswer = ({ code, report, list }) => ![0, 1, 2].includes(code) && !report && !list;
    const once = async (page, title) => {
        const own = path.join(work, title), box = `zap-${title}`;
        const result = await scan(page, own, box, docker);
        say(`${title}: ended with code ${result.code} after ${result.seconds} s, ${result.report ? 'with' : 'without'} a report${result.list ? ', and ZAP says itself what went wrong' : ''}`);
        if (noAnswer(result)) showLog(page.name, own, box, docker, say);
        spawnSync(docker[0], [...docker.slice(1), 'rm', '--force', box], { stdio: 'ignore' });
        for (const end of ['json', 'html']) if (fs.existsSync(path.join(own, `${page.name}.${end}`))) fs.renameSync(path.join(own, `${page.name}.${end}`), path.join(reports, `${page.name}.${end}`));
        fs.writeFileSync(path.join(reports, `${page.name}.exit`), `${result.code}\n`);
        return result;
    };
    fs.mkdirSync(reports, { recursive: true });
    fs.writeFileSync(path.join(reports, 'started'), String(Date.now()));
    const waiting = [...pages], again = [];
    await Promise.all(Array.from({ length: AT_A_TIME }, async () => {
        for (let page = waiting.shift(); page; page = waiting.shift()) {
            const result = await once(page, page.name);
            if (noAnswer(result)) again.push([page, result]);
        }
    }));
    for (const [page, first] of again) {
        if (!answers(page.url)) { say(`::error::${page.name}: the first try gave no report (code ${first.code}) and the page does not answer any more, so it is not scanned again`); continue; }
        say(`${page.name}: the first try gave no report (code ${first.code}), so this page is scanned once more`);
        fs.writeFileSync(path.join(reports, `${page.name}.first`), `${first.code}\n`);
        // nothing of the first try may pass for a result of the second one
        for (const end of ['exit', 'html']) fs.rmSync(path.join(reports, `${page.name}.${end}`), { force: true });
        await once(page, `${page.name}-second-try`);
    }
}

module.exports = { readPages, scanPages, opens };
if (require.main === module) {
    const [reports, work] = process.argv.slice(2), pages = readPages(process.env.ZAP_PAGES);
    if (!reports || !work || !pages.length) { console.error('usage: ZAP_PAGES="name=address" scan-pages.js <folder for the reports> <folder for the work>'); process.exit(2); }
    scanPages({ pages, reports, work });
}
// <Jun Kai end>
