// Owner: Role 3, Jun Kai.
// Unit tests for .github/scripts/scan-pages.js: only a scan that ended without any answer (no report, and a code other than
// 0 to 2) is done once more. A stand in takes the place of docker, and scan-report.js reads what the script left behind,
// so each case shows what the CI run would say.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { readPages, scanPages, opens } = require('../../.github/scripts/scan-pages');

const REPORT = path.join(__dirname, '..', '..', '.github', 'scripts', 'scan-report.js');
const PAGES = ['one', 'two', 'three', 'four'].map((name, i) => `${name}=http://localhost:${4000 + i}/${name}`).join('\n');
// The stand in: plan.json says for each start of a page [code, with a report, its words], and calls.txt keeps what was asked of it
const STAND_IN = `
const fs = require('fs'), path = require('path');
const [plan, calls, what, ...args] = process.argv.slice(2), box = args[args.indexOf('--name') + 1];
const note = (text) => fs.appendFileSync(calls, text + '\\n');
if (what === 'run') {
    const own = args[args.indexOf('-v') + 1].replace(/:\\/zap\\/wrk:rw$/, ''), url = args[args.indexOf('-t') + 1], file = args[args.indexOf('-J') + 1], name = file.replace('.json', '');
    const all = fs.readFileSync(calls, 'utf8').split('\\n'), [code, report, words] = (JSON.parse(fs.readFileSync(plan, 'utf8'))[name] || [[0, true]])[all.filter((line) => line === 'run ' + name).length];
    const running = all.filter((line) => line.startsWith('run ')).length - all.filter((line) => line.startsWith('end ')).length;
    note('run ' + name); note('all of ' + name + ': ' + args.join(' ').replace(own, 'OWN')); note('with ' + running + ' others: ' + box);
    const site = new URL(url).origin;
    setTimeout(() => {
        if (report && report !== 'html') fs.writeFileSync(path.join(own, file), JSON.stringify({ created: new Date().toISOString(), insights: [{ site, key: 'insight.endpoint.total', statistic: '5' }], site: [{ '@name': site, alerts: report === 'findings' ? [{ pluginid: '1', name: 'Header not set', riskcode: '2', instances: [{ uri: url }] }] : [] }], made: box }));
        if (report) fs.writeFileSync(path.join(own, name + '.html'), '<html>');
        console.log(words || (report ? 'Total of 5 URLs' : 'Failed to access summary file /home/zap/zap_out.json'));
        note('end ' + name);
        process.exit(code);
    }, 150);
} else if (what === 'cp') { note('cp ' + args[0]); fs.writeFileSync(args[1], Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\\n') + '\\n'); }
else if (what === 'inspect') console.log('{"ExitCode":3,"OOMKilled":false}');
else note(what + ' ' + args.at(-1));
`;

async function run(plan, { docker, answers = () => true, pages = PAGES } = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-pages-')), file = (name) => path.join(folder, name), said = [];
    try {
        fs.writeFileSync(file('docker.js'), STAND_IN); fs.writeFileSync(file('plan.json'), JSON.stringify(plan)); fs.writeFileSync(file('calls.txt'), '');
        const reports = file('zap');
        await scanPages({ pages: readPages(pages), reports, work: file('work'), docker: docker || [process.execPath, file('docker.js'), file('plan.json'), file('calls.txt')], say: (text) => said.push(text), ...(answers && { answers }) });
        const r = spawnSync(process.execPath, [REPORT, 'zap', reports], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', ZAP_PAGES: PAGES } });
        const calls = fs.readFileSync(file('calls.txt'), 'utf8').split('\n').filter(Boolean);
        return { code: r.status, words: r.stdout, said: said.join('\n'), calls, starts: (name) => calls.filter((line) => line === `run ${name}`).length, row: (name) => r.stdout.split('\n').find((line) => line.startsWith(`| ${name} |`)), left: fs.readdirSync(reports).sort() };
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

test('four pages that give an answer at once are scanned once each, at most three at a time', async () => {
    const r = await run({});
    assert.equal(r.code, 0, r.words);
    for (const name of ['one', 'two', 'three', 'four']) { assert.equal(r.starts(name), 1, name); assert.match(r.row(name), /\| completed, nothing found \| 5 \| 0 \|$/); }
    assert.doesNotMatch(r.words + r.said, /second|first try|::group::/);
    assert.deepEqual(r.left, ['four', 'one', 'started', 'three', 'two'].flatMap((name) => (name === 'started' ? [name] : [`${name}.exit`, `${name}.html`, `${name}.json`])).sort());
    const others = r.calls.map((line) => /^with (\d+) others/.exec(line)).filter(Boolean).map(([, n]) => Number(n));
    assert.ok(others.length === 4 && Math.max(...others) <= 2, `${others}`);
    // the scan itself: every word of this command decides what is looked at
    assert.ok(r.calls.includes('all of two: --name zap-two --user root --network host -v OWN:/zap/wrk:rw ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t http://localhost:4001/two -m 2 -I -J two.json -r two.html'), r.calls.join('\n'));
    // every container is taken away again
    assert.equal(r.calls.filter((line) => line.startsWith('rm ')).length, 4);
});

test('a page whose scan ended without an answer is scanned once more, alone, and the table says so', async () => {
    const r = await run({ two: [[3, false], [0, 'findings']] });
    assert.equal(r.code, 0, r.words);
    assert.deepEqual(['one', 'two', 'three', 'four'].map(r.starts), [1, 2, 1, 1]);
    assert.match(r.row('two'), /\| completed with findings \(second try\) \| 5 \| 1 \|$/);
    assert.match(r.row('one'), /\| completed, nothing found \| 5 \| 0 \|$/);
    assert.match(r.words, /- two: the first try gave no report \(ZAP ended with code 3\), so the page was scanned a second time\./);
    assert.match(r.words, /^::warning::two: the first try gave no report/m);
    assert.match(r.words, /4 page\(s\) expected, 4 scanned to the end/);
    assert.ok(r.calls.at(-1) === 'rm zap-two-second-try' && r.calls.includes('with 0 others: zap-two-second-try'), r.calls.join('\n'));
    // the log of the first try is taken out of the container before that is thrown away, and its last 40 lines are shown
    assert.ok(r.calls.indexOf('cp zap-two:/root/.ZAP/zap.log') < r.calls.indexOf('rm zap-two') && r.calls.includes('cp zap-two:/root/.ZAP/zap.log'), r.calls.join('\n'));
    assert.match(r.said, /::group::two: the last 40 lines of zap\.log\nline 21\n[\s\S]*line 60\n::endgroup::/);
    assert.match(r.said, /two: the first try gave no report \(code 3\), so this page is scanned once more/);
});

test('a page that gives no answer twice stays red, and nobody tries a third time', async () => {
    const r = await run({ two: [[3, false], [3, false], [0, true]], four: [[137, false], [0, true]] });
    assert.equal(r.code, 1);
    assert.deepEqual(['one', 'two', 'three', 'four'].map(r.starts), [1, 2, 1, 2]);
    assert.match(r.row('two'), /\| failed to run \(second try\) \|/);
    assert.match(r.words, /::error::ZAP: two: the scan failed to run twice \(ZAP ended with code 3\)/);
    // a container that was killed from outside gave no answer either
    assert.match(r.row('four'), /\| completed, nothing found \(second try\) \|/);
    assert.match(r.words, /4 page\(s\) expected, 3 scanned to the end/);
});

test('a page that did not open for ZAP is red and gets no second try, also when it opens again later', async () => {
    const list = 'Automation plan failures:\n\tJob spider failed to access URL http://localhost:4001/two status code returned : 502 expected 200';
    const r = await run({ two: [[3, false, list], [0, true]] });
    assert.equal(r.code, 1);
    assert.deepEqual(['one', 'two', 'three', 'four'].map(r.starts), [1, 1, 1, 1]);
    assert.match(r.said, /two: ended with code 3 after \d+ s, without a report, and ZAP says itself what went wrong/);
    assert.match(r.row('two'), /\| failed to run \| \| \|$/);
});

test('nothing of the first try passes for a result of the second one', async () => {
    // a warning in the list of ZAP is not the reason why it stopped, so this first try has no answer
    const r = await run({ two: [[3, 'html', 'Automation plan warnings:'], [3, false]] });
    assert.equal(r.code, 1);
    assert.equal(r.starts('two'), 2);
    assert.deepEqual(r.left.filter((name) => name.startsWith('two.')), ['two.exit', 'two.first']);
});

test('a page that does not open any more is not scanned again, and stays red', async () => {
    const asked = [], r = await run({ two: [[3, false], [0, true]], three: [[3, false], [0, true]] }, { answers: (url) => { asked.push(url); return !url.endsWith('/two'); } });
    assert.equal(r.code, 1);
    assert.deepEqual(['one', 'two', 'three', 'four'].map(r.starts), [1, 1, 2, 1]);
    assert.deepEqual(asked.sort(), ['http://localhost:4001/two', 'http://localhost:4002/three']);
    assert.match(r.said, /::error::two: the first try gave no report \(code 3\) and the page does not answer any more, so it is not scanned again/);
    assert.match(r.row('two'), /\| failed to run \| \| \|$/);
    assert.match(r.row('three'), /\(second try\)/);
});

test('the page itself is asked before a second try: an error page and a closed port are no answer', async () => {
    const server = spawn(process.execPath, ['-e', "const s = require('http').createServer((q, a) => { a.statusCode = q.url === '/good' ? 200 : 500; a.end('x'); }).listen(0, '127.0.0.1', () => console.log(s.address().port))"], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
        const at = `http://127.0.0.1:${Number(await new Promise((ok) => { server.stdout.once('data', ok); }))}`;
        assert.deepEqual([opens(`${at}/good`), opens(`${at}/broken`)], [true, false]);
        const again = [[3, false], [0, true]], r = await run({ one: again, two: again }, { answers: null, pages: `one=${at}/good\ntwo=${at}/broken` });
        assert.deepEqual([r.starts('one'), r.starts('two')], [2, 1]);
        const gone = new Promise((ok) => { server.once('exit', ok); });
        server.kill();
        await gone;
        assert.equal(opens(`${at}/good`), false);
    } finally { server.kill(); }
});

test('an answer is never asked for a second time: the codes 0 to 2, and every scan with a report', async () => {
    const r = await run({ one: [[1, 'findings'], [0, true]], two: [[2, false], [0, true]], three: [[3, 'findings'], [0, true]], four: [[0, false], [0, true]] });
    assert.equal(r.code, 1);
    assert.deepEqual(['one', 'two', 'three', 'four'].map(r.starts), [1, 1, 1, 1]);
    for (const [name, code] of [['one', 1], ['two', 2], ['three', 3]]) assert.match(r.words, new RegExp(`- ${name}: the scan failed to run \\(ZAP ended with code ${code}\\)`));
    assert.match(r.words, /- four: no usable report: there is no such file/);
    assert.doesNotMatch(r.words, /second try|first try/);
});

test('without docker every page is red after its second try, and the script itself comes to its end', async () => {
    const r = await run({}, { docker: [path.join(os.tmpdir(), 'there-is-no-such-program')] });
    assert.equal(r.code, 1);
    assert.match(r.words, /4 page\(s\) expected, 0 scanned to the end/);
    assert.match(r.words, /one: the scan failed to run twice \(ZAP ended with code ENOENT\)/);
    assert.match(r.said, /\(there is no log\)/);
});

test('the program itself wants its two folders and at least one page', () => {
    const start = (args, ZAP_PAGES) => spawnSync(process.execPath, [path.join(path.dirname(REPORT), 'scan-pages.js'), ...args], { encoding: 'utf8', cwd: os.tmpdir(), env: { ...process.env, ZAP_PAGES } });
    for (const [args, pages] of [[[], PAGES], [['zap'], PAGES], [['zap', 'work'], ''], [['zap', 'work'], 'no page']]) { const r = start(args, pages); assert.equal(r.status, 2); assert.match(r.stderr, /^usage:/); }
    assert.deepEqual(readPages(' a=http://x/ \n\nB=http://y/\nb=ftp://z\nc=https://localhost:3000/admin\n'), [{ name: 'a', url: 'http://x/' }, { name: 'c', url: 'https://localhost:3000/admin' }]);
});
// <Jun Kai end>
