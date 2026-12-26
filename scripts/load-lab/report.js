// <Jun Kai start> turns the load lab's result files into one page (docs/benchmarks/load-lab.md)
// Usage: npm run load:lab:report            every result in backend/data/load-lab
//        npm run load:lab:report -- a.json  only the given result files
const fs = require('fs');
const path = require('path');
const { MIN_P50_SAMPLES, MIN_P95_SAMPLES, acrossRepeats } = require('./lab');
const { rowsLine } = require('./steady');

const ROOT = path.join(__dirname, '..', '..');
const RESULTS = path.join(ROOT, 'backend', 'data', 'load-lab');
const OUT = path.join(ROOT, 'docs', 'benchmarks', 'load-lab.md');

const sec = (ms) => (ms === null || ms === undefined ? '-' : `${(ms / 1000).toFixed(1)} s`);
// a figure is only shown with enough numbers behind it. The count decides, not the stored figure: older result
// files kept a p95 from 20 numbers on, which is now too few.
const figure = (spread, key, min) => {
    if (!spread) return '-';
    const n = Number.isFinite(spread.n) ? spread.n : null;
    if (n === 0) return '-';
    if (n !== null && n < min) return `too few samples (${n})`;
    return sec(spread[key]);
};
const p50 = (spread) => figure(spread, 'p50', MIN_P50_SAMPLES);
const p95 = (spread) => figure(spread, 'p95', MIN_P95_SAMPLES);

function headerLines(h) {
    if (!h) return ['- Measured on: not recorded (this result is older than the run header)'];
    const lines = [
        `- Code: commit ${h.commit ? h.commit.slice(0, 12) : 'unknown'}${h.uncommittedChanges ? ' with uncommitted changes' : ''}`,
        `- PC: ${h.cpu || 'unknown CPU'}, ${h.cores} cores, ${h.memoryGb} GB memory, ${h.os}`,
        `- Software: Node ${h.node}, MySQL ${h.mysql || 'unknown'}`,
    ];
    const d = h.database;
    if (d) lines.push(`- MySQL settings: buffer pool ${d.bufferPoolMb ?? '-'} MB, innodb_flush_log_at_trx_commit ${d.flushLogAtCommit ?? '-'}, max_connections ${d.maxConnections ?? '-'}`);
    return lines;
}

function workloadLines(r) {
    const s = r.settings;
    if (!s) return [`- Visitors per tablet in each step: ${r.perTablet ?? '-'}`];
    const lines = [
        `- Workload: steps of ${s.steps.join(', ')} tablets, ${s.visitorsPerTablet} visitors per tablet, ${s.repeat === 1 ? 'run once' : `the whole list run ${s.repeat} times`}, no pause between a tablet's visitors (think time ${s.thinkTimeMs} ms), ${s.pauseBetweenStepsMs / 1000} s between steps`,
        `- Limits: a request waits up to ${s.requestTimeoutMs / 1000} s, the wall up to ${s.leafWaitMs / 1000} s; the climb stops above ${Math.round(s.stopFailShare * 100)}% failed or a p95 over ${s.stopP95Ms / 1000} s`,
    ];
    if (r.dbPoolLimit !== undefined) lines.push(`- Server database connections: at most ${r.dbPoolLimit ?? 'unknown'} at once`);
    const files = Object.entries(r.settingsFiles || {});
    if (files.length) lines.push(`- Settings files (first 12 characters of each file's SHA-256): ${files.map(([name, hash]) => `${name} ${hash}`).join(', ')}`);
    return lines;
}

const rowOf = (s, { repeatCell = null, tablets = s.tablets } = {}) => `| ${repeatCell !== null ? `${repeatCell} | ` : ''}${tablets} | ${s.signedOff}/${s.visitors} | ${s.failed} | ${s.perMinute} | ${p50(s.ms.total)} | ${p95(s.ms.total)} | ${p95(s.server.lineMs)} | ${p95(s.server.saveMs)} | ${p95(s.leafMs)} | ${s.peak.cpuPercent}% |`;

// what the table has no room for: the slowest 1%, the first and last third of the step, and the whole PC
function stepLine(s, name) {
    if (!s.tail || !s.overTime || !s.pc) return `${name}: the slowest 1%, both thirds and the load of the whole PC were not recorded (an older result).`;
    const { first, last } = s.overTime;
    const unit = (value, text) => (value === null || value === undefined ? 'not known' : `${value}${text}`);
    return [
        `${name}: ${s.tail.p99 === null ? `too few sign offs (${s.tail.n}) for a slowest 1%, the slowest one took ${sec(s.tail.max)}` : `the slowest 1% took ${sec(s.tail.p99)} or longer, the slowest one ${sec(s.tail.max)}`}.`,
        first.p50 === null || last.p50 === null ? `Too few sign offs to compare the first third (${first.n}) with the last (${last.n}).` : `A typical sign off took ${sec(first.p50)} in the first third and ${sec(last.p50)} in the last third.`,
        `The main server used ${unit(first.memoryMb, ' MB')}, then ${unit(last.memoryMb, ' MB')} (highest ${unit(s.peak.rssMb, ' MB')}).`,
        `The whole PC was typically ${unit(s.pc.cpuTypical, '% busy')}, at most ${unit(s.pc.cpuPeak, '%')}, with at least ${unit(s.pc.freeMbLowest, ' MB')} of memory free.`,
    ].join(' ');
}

function runSection(r) {
    const lines = [`## Run ${r.run} (${r.startedAt})`, ''];
    lines.push(...headerLines(r.header));
    lines.push(`- Database: ${r.database}, main server on port ${r.port}${r.kioskPort ? `, kiosk server (wall) on port ${r.kioskPort}` : ''}`);
    lines.push(...workloadLines(r), '');
    if (r.error) {
        lines.push(`This run failed before it finished: ${r.error.split('\n')[0]}`, '');
    }
    if (r.warmUp) lines.push(`Warm up, left out of the numbers below: ${r.warmUp.signedOff} of ${r.warmUp.visitors} visitors signed off on 1 tablet${r.warmUp.failed ? `, ${r.warmUp.failed} failed` : ''}.`, '');
    if (r.steps && r.steps.length) {
        const withRepeat = r.steps.some((s) => Number.isInteger(s.repeat)) && (r.settings ? r.settings.repeat > 1 : true);
        lines.push(`| ${withRepeat ? 'Repeat | ' : ''}Tablets | Signed off | Failed | Per minute | Sign off p50 | Sign off p95 | Save line p95 | Database save p95 | Wall p95 | Peak CPU |`);
        lines.push(`| ${withRepeat ? '--- | ' : ''}--- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
        for (const s of r.steps) lines.push(rowOf(s, { repeatCell: withRepeat ? s.repeat : null }));
        if (r.recovery) lines.push(rowOf(r.recovery, withRepeat ? { repeatCell: 'recovery' } : { tablets: `${r.recovery.tablets} (recovery)` }));
        lines.push('');
        for (const s of r.steps) lines.push(`- ${stepLine(s, `${Number.isInteger(s.repeat) && r.settings && r.settings.repeat > 1 ? `Repeat ${s.repeat}, at` : 'At'} ${s.tablets} tablet${s.tablets === 1 ? '' : 's'}`)}`);
        lines.push(`- ${rowsLine(r.rows)}`, '');
        const repeated = acrossRepeats(r.steps);
        if (repeated.length) {
            lines.push('Across repeats (all sign offs of the same step size pooled):', '');
            lines.push('| Tablets | Repeats | Per minute, lowest to highest | Sign off p50 | Sign off p95 |');
            lines.push('| --- | --- | --- | --- | --- |');
            for (const g of repeated) lines.push(`| ${g.tablets} | ${g.repeats} | ${g.perMinute.low} to ${g.perMinute.high} | ${p50(g.total)} | ${p95(g.total)} |`);
            lines.push('');
        }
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
        '- A few warm up visitors go first and are left out, because the first sign offs after a start meet cold caches and new database connections.',
        '- A wall screen watches the kiosk server\'s live events. The wall time runs from the sign off\'s reply to the moment the visitor\'s name is in the tree; the kiosk server checks the database every 2 s, so up to 2 s of it is that check.',
        `- A p50 (the typical time) is only given when a step had at least ${MIN_P50_SAMPLES} numbers, and a p95 (the time that 95% of sign offs stay under) only with at least ${MIN_P95_SAMPLES}. With fewer the table says "too few samples" and how many there were. Older results that kept a p95 from fewer numbers are shown the same way.`,
        '- With repeats the whole list of steps runs again, and the spread of the sign offs a minute between repeats shows how much of a difference between two runs can be chance.',
        '- The recovery step runs the first step\'s load again 10 s after the last step and is shown next to it, not as part of the climb.',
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
