// node measure/rules.js <part> <of> : takes one rule of the installer out at a time and runs the cases of
// tests/install/power-cut.test.ps1. A rule that is needed makes a case fail. Only for a measurement by hand
const fs = require('fs'); const path = require('path'); const os = require('os'); const { spawnSync } = require('child_process');
const chosen = ['control', 'an unreadable table hides a sign off', 'an unreadable table is nothing new', 'picture of the same name', 'half a picture counts as uploaded', 'way out names a file that is gone', 'export of half an uninstall', 'uninstall next to an unseen server', 'folder of somebody else is repaired', 'kiosk without its record', 'old version without its list', 'half a copy stays', 'the data file is asked for next to kept data', 'no copy: goes on', 'no copy, open: goes on', 'no copy: always stops', 'swap finished with a note', 'last rename not finished', 'no mark in the note', 'half app.old counts', 'half a picture', 'MySQL next to kept data', 'not closed is not told', 'first copy goes over', 'copy not named', 'uninstall on half a database', 'uploaded pictures deleted', 'damaged note ignored', 'version of the package in the record', 'opened import stays after an uninstall', 'check after a cut swap', 'import left in temp', 'removes everything next to a server', 'kept data needs a record']; // names, when not every rule has to run again
const list = require('./rules-list.js').filter((r) => !chosen.length || chosen.includes(r.name));
const [part, of] = process.argv.slice(2).map(Number);
const REPO = path.join(__dirname, '..');
const test = fs.readFileSync(path.join(REPO, 'tests/install/power-cut.test.ps1'), 'utf8').split('\r\n').join('\n');
const CASES = '    # ---- an update that fails by itself, and one that works'; const LOOPS = '    # ---- off after every operation, and off again';
const UNINST = '    # ---- the uninstall that keeps the data does not come'; const ALLGONE = '    # ---- the uninstall that removes everything is cut off';
const KEPT = '    # ---- a new install over the data that an uninstall kept'; const END = '    Test-That "the PC goes off after every operation';
function cut(t, from, to) { const i = t.indexOf(from); const j = t.indexOf(to); if (i < 0 || j < i) throw new Error(from); return t.slice(0, i) + t.slice(j); }
function only(what) {
    if (what === 'uninstall') return cut(cut(cut(test, CASES, LOOPS), LOOPS, UNINST), ALLGONE, END);
    if (what === 'updates') return cut(cut(test, CASES, LOOPS), UNINST, END);
    if (what === 'kept') return cut(test, CASES, KEPT);
    const loop = 'for ($c = 1; $c -le $count; $c++) {\n            if (-not (Test-Mine "install over kept';
    let t = cut(test, LOOPS, ALLGONE);
    if (!t.includes(loop)) throw new Error('loop');
    t = t.replace(loop, () => loop.replace('$c -le $count', '$c -le 0'));
    return cut(t, END, '} catch {\n    Write-Host "FAIL the test itself');
}
function run(rule, what) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-'));
    for (const d of ['scripts/install', 'tests/install']) fs.cpSync(path.join(REPO, d), path.join(dir, d), { recursive: true });
    const f = path.join(dir, 'scripts/install/package', rule.file);
    const t = fs.readFileSync(f, 'utf8').split('\r\n').join('\n');
    if (t.split(rule.from).length !== 2) return `NOT THERE ${rule.name}`;
    fs.writeFileSync(f, t.split(rule.from).join(rule.to).split('\n').join('\r\n'));
    fs.writeFileSync(path.join(dir, 'tests/install/r.ps1'), only(what).split('\n').join('\r\n'));
    const r = spawnSync('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'tests/install/r.ps1')], { encoding: 'utf8', maxBuffer: 1e9, timeout: 1500000 });
    const lines = `${r.stdout}`.split(/\r?\n/);
    const fails = lines.filter((l) => /^(FAIL|BAD)/.test(l) && !/, 0 bad, 0 visitors lost, 0 refused/.test(l));
    const ended = lines.some((l) => /^\d+ failure\(s\)/.test(l));
    return `${fails.length ? 'RED      ' : ended ? 'GREEN    ' : 'BROKEN   '} ${rule.name} (${what}): ${fails.length} fail, ${lines.filter((l) => /^ok/.test(l)).length} ok, first: ${(fails[0] || `${r.stderr}`).slice(0, 260)}`;
}
let bad = 0;
list.forEach((rule, i) => {
    if (i % of !== part - 1) return;
    const started = Date.now();
    let text = '';
    for (const what of rule.uninstalls ? ['kept', 'uninstall', 'updates'] : ['cases', 'kept', 'uninstall', 'updates']) { text = run(rule, what); if (!text.startsWith('GREEN')) break; }
    console.log(`${text}  [${Math.round((Date.now() - started) / 1000)} s]`);
    if (rule.name === 'control' ? !text.startsWith('GREEN') : !text.startsWith('RED')) bad += 1;
});
console.log(`${bad} rule(s) without a failing test, or not run`);
process.exit(bad ? 1 : 0);
