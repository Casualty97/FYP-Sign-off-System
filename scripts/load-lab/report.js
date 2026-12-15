// <Jun Kai start> turns the load lab's result files into one page (docs/benchmarks/load-lab.md)
// Usage: npm run load:lab:report            every result in backend/data/load-lab
//        npm run load:lab:report -- a.json  only the given result files
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const RESULTS = path.join(ROOT, 'backend', 'data', 'load-lab');
const OUT = path.join(ROOT, 'docs', 'benchmarks', 'load-lab.md');

const sec = (ms) => (ms === null || ms === undefined ? '-' : `${(ms / 1000).toFixed(1)} s`);
// a p95 is only shown with enough numbers behind it (the lab leaves it empty below 20)
const p95 = (spread) => (!spread ? '-' : spread.p95 === null || spread.p95 === undefined ? (spread.n ? `too few samples (${spread.n})` : '-') : sec(spread.p95));

function headerLines(h) {
    if (!h) return ['- Measured on: not recorded (this result is older than the run header)'];
    return [
        `- Code: commit ${h.commit ? h.commit.slice(0, 12) : 'unknown'}${h.uncommittedChanges ? ' with uncommitted changes' : ''}`,
        `- PC: ${h.cpu || 'unknown CPU'}, ${h.cores} cores, ${h.memoryGb} GB memory, ${h.os}`,
        `- Software: Node ${h.node}, MySQL ${h.mysql || 'unknown'}`,
    ];
}

function runSection(r) {
    const lines = [`## Run ${r.run} (${r.startedAt})`, ''];
    lines.push(...headerLines(r.header));
    lines.push(`- Database: ${r.database}, main server on port ${r.port}${r.kioskPort ? `, kiosk server (wall) on port ${r.kioskPort}` : ''}`);
    lines.push(`- Visitors per tablet in each step: ${r.perTablet ?? '-'}`, '');
    if (r.error) {
        lines.push(`This run failed before it finished: ${r.error.split('\n')[0]}`, '');
    }
    if (r.steps && r.steps.length) {
        lines.push('| Tablets | Signed off | Failed | Per minute | Sign off p50 | Sign off p95 | Save line p95 | Database save p95 | Wall p95 | Peak CPU |');
        lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
        for (const s of r.steps) {
            lines.push(`| ${s.tablets} | ${s.signedOff}/${s.visitors} | ${s.failed} | ${s.perMinute} | ${sec(s.ms.total.p50)} | ${p95(s.ms.total)} | ${p95(s.server.lineMs)} | ${p95(s.server.saveMs)} | ${p95(s.leafMs)} | ${s.peak.cpuPercent}% |`);
        }
        lines.push('');
    }
    if (r.verdict) lines.push(r.verdict, '');
    if (r.stoppedBecause) lines.push(r.stoppedBecause, '');
    if (r.mailRecorded !== undefined) lines.push(`Mail recorded and not sent: ${r.mailRecorded}. Connections blocked: ${(r.blockedConnections || []).length}.`, '');
    return lines;
}

function buildReport(results, { generatedAt = new Date().toISOString() } = {}) {
    const sorted = results.slice().sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    const lines = [
        '# Load lab results',
        '',
        `Made by npm run load:lab:report on ${generatedAt} from ${sorted.length} result file${sorted.length === 1 ? '' : 's'}.`,
        '',
        'These numbers describe this PC and this test database. They are not a capacity promise for the real kiosk.',
        '',
        '## How the numbers were measured',
        '',
        '- The lab copies the kiosk to a temporary folder and starts its main server and its kiosk server there, on their own ports, against a test database (never dp_kiosk_db).',
        '- Every tablet is a loop that signs off one made up visitor after another with no pause, so a step is the worst case, not a normal day.',
        '- A wall screen watches the kiosk server\'s live events. The wall time runs from the sign off\'s reply to the moment the visitor\'s name is in the tree; the kiosk server checks the database every 2 s, so up to 2 s of it is that check.',
        '- A p95 (the time that 95% of sign offs stay under) is only given when a step had at least 20 numbers. With fewer the table says "too few samples".',
        '- Mail is recorded to a file and never sent, and connections that leave the PC are blocked.',
        '',
    ];
    if (!sorted.length) lines.push('No result files were found. Run npm run load:lab first.', '');
    for (const r of sorted) lines.push(...runSection(r));
    return `${lines.join('\n').trimEnd()}\n`;
}

function readResults(files) {
    return files.map((file) => {
        try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { run: path.basename(file), startedAt: '', error: `could not read the result file (${e.message})` }; }
    });
}

if (require.main === module) {
    const given = process.argv.slice(2);
    let files = given.map((f) => path.resolve(f));
    if (!files.length) {
        try { files = fs.readdirSync(RESULTS).filter((f) => f.endsWith('.json')).map((f) => path.join(RESULTS, f)); } catch (e) {
            if (e.code !== 'ENOENT') throw e;
        }
    }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, buildReport(readResults(files)));
    console.log(`Wrote ${path.relative(ROOT, OUT)} from ${files.length} result file${files.length === 1 ? '' : 's'}.`);
}

module.exports = { buildReport };
// <Jun Kai end>
