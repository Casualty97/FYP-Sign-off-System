// Owner: Role 3, Jun Kai.
// Unit tests for the advice in plain words that follows what the readings from inside the kiosk servers found
// (backend/features/maintenance/staffGuidance.js): which group each finding goes to, which steps the staff get, what is
// said when readings are missing or the findings are broken, and that nothing in it can be run. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { guidanceFor } = require('../../backend/features/maintenance/staffGuidance');
const { diagnose } = require('../../backend/features/maintenance/serverDiagnosis');

const ROOT = path.join(__dirname, '..', '..');
const sourceOf = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const TITLES = {
    pool: 'Requests waited for a free database connection', blocked: 'A server was blocked and could not answer',
    busy: "A server used a full core's worth of CPU over a reading", restart: 'A server started or restarted',
    memoryShare: "The kiosk servers held a quarter or more of the PC's memory", cpuShare: "The kiosk servers used a quarter or more of the PC's CPU in a reading", heap: 'A server was close to its own memory limit'
};
const GROUPS = { memory: ['memoryShare', 'heap'], cpu: ['cpuShare', 'busy'], requests: ['pool', 'blocked', 'busy', 'restart'] };
const FOR = 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).';
const AGAINST = 'The longest delay was 0.0 s (admin server). A blocked server shows 1.0 s or more.';
const UNSURE = 'The longest delay was 0.9 s (admin server). The delay figure can read a block up to 150 ms short, so a block of 1.0 s is not ruled out.';
const HOLE = 'No readings from the kiosk server were kept for this time.';

// one cause as serverDiagnosis.js gives it: the sentences decide the verdict there, so the same rule is used here
function cause(key, verdict, more = {}) {
    const lists = verdict === 'seen' ? { for: [FOR] } : verdict === 'not known' ? { unknown: [UNSURE] }
        : verdict === 'not seen' ? { against: [AGAINST] } : { against: [AGAINST], unknown: [UNSURE] };
    return { key, title: TITLES[key], for: [], against: [], unknown: [], ...lists, verdict, ...more };
}
// a whole diagnosis of one kind of incident; verdictOf gives the verdict of each cause it checks ('not seen' when left out)
function found(group, verdictOf = {}, more = {}) {
    return {
        used: true, group, reopened: false, started: '2026-12-17T04:00:00.000Z', from: '2026-12-17T03:50:00.000Z', to: '2026-12-17T04:02:00.000Z',
        readings: { admin: 25, kiosk: 25 }, complete: true, unknown: [], causes: GROUPS[group].map((key) => cause(key, verdictOf[key] || 'not seen')), ...more
    };
}
const keysOf = (list) => list.map((item) => item.key);
const stepFor = (out, key) => out.steps.filter((s) => s.key === key).map((s) => s.text).join(' ');
const lastStep = (out) => out.steps[out.steps.length - 1];
// every sentence this file wrote itself (the evidence is passed through as the diagnosis wrote it)
const ownText = (out) => [out.note, ...out.possible.map((p) => p.text), ...out.unknown.flatMap((u) => [u.text, u.check]), ...out.steps.map((s) => s.text)].filter(Boolean);
function allKeys(value, into = new Set()) {
    if (Array.isArray(value)) value.forEach((v) => allKeys(v, into));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { into.add(k); allKeys(v, into); }
    return into;
}

// the same readings as tests/unit/serverDiagnosis.test.js: one line every 30 s from 10 minutes before to 2 minutes after
const OPENED = '2026-12-17T04:00:00.000Z'; // 12:00 pm in Singapore
const O = Date.parse(OPENED);
const NOW = O + 60 * 60 * 1000;
const STARTED = '2026-12-17T01:00:00.000Z';
const slowDb = { detector: 'services', kind: 'slow', subject: 'database', opened_at: OPENED };
const memorySpike = { detector: 'spike', kind: 'high', subject: 'memory', opened_at: OPENED };
const cpuSpike = { detector: 'spike', kind: 'high', subject: 'cpu', opened_at: OPENED };
function series({ pid = 10, change = () => ({}) } = {}) {
    const out = [];
    for (let s = -600; s <= 120; s += 30) {
        const line = {
            at: new Date(O + s * 1000).toISOString(), pid, started: STARTED, cpu: 5, rssMb: 200, heapMb: 60, heapLimitMb: 4096,
            loopP99Ms: 2, loopMaxMs: 10, pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 },
            mono: O + s * 1000 - Date.parse(STARTED), spanMs: 30000, watched: ['main'], ...change(s)
        };
        if (!('cpuMs' in line)) line.cpuMs = Math.round(line.cpu * 300);
        out.push(line);
    }
    return out;
}
const quiet = () => ({ admin: series(), kiosk: series({ pid: 20 }) });

test('a cause the readings show goes to "seen" with its own sentences, and gets its own step', () => {
    for (const [group, keys] of Object.entries(GROUPS)) for (const key of keys) {
        const out = guidanceFor(found(group, { [key]: 'seen' }));
        assert.equal(out.state, 'read');
        assert.deepEqual(out.seen, [{ key, title: TITLES[key], evidence: [FOR] }], key);
        assert.deepEqual(keysOf(out.against).sort(), keys.filter((k) => k !== key).sort(), key);
        assert.equal(out.steps.filter((s) => s.key === key).length, 1, key);
        // with a cause shown, the closing "nothing was found" step is not given
        assert.equal(out.steps.some((s) => s.key === null), false, key);
    }
});

test('each cause that is seen gets the step written for it', () => {
    const step = (group, key) => stepFor(guidanceFor(found(group, { [key]: 'seen' })), key);
    assert.match(step('requests', 'blocked'), /^A server stopped answering for a moment\. Find out what the server named in that finding was doing at the time it gives, for example an archive run, a data export or a large upload\.$/);
    assert.match(step('requests', 'pool'), /what used the database at that time.*If a database incident opened at about the same time, read the advice in the panel of the database incident too\.$/);
    assert.match(step('requests', 'busy'), /what the kiosk was doing at that time: many sign offs at once, or a data export/);
    assert.match(step('requests', 'restart'), /^A server started again at the time that finding gives\. Find out why: a crash, an update, or a person restarting it\.$/);
    // a start that this incident's own fix made is not something to find out, only why the server had stopped
    const byFix = (value) => { const servers = found('requests', { restart: 'seen' }); servers.causes.find((c) => c.key === 'restart').byFix = value; return stepFor(guidanceFor(servers), 'restart'); };
    assert.equal(byFix(true), 'The kiosk server started again because the fix of this incident started it. Find out why it had stopped before that: a crash, an update, or a person stopping it.');
    for (const other of [false, 'yes', 1, null]) assert.equal(byFix(other), step('requests', 'restart'), String(other));
    // other programs are only named when neither server's memory went up
    const trend = (value) => { const servers = found('memory', { memoryShare: 'seen' }); servers.causes.find((c) => c.key === 'memoryShare').trend = value; return stepFor(guidanceFor(servers), 'memoryShare'); };
    const base = trend(undefined);
    assert.doesNotMatch(base, /another program|went up/);
    assert.equal(trend('flat'), `${base} Neither server's memory went up in these readings, so look for another program that took more memory at that time too.`);
    assert.equal(trend('rose'), `${base} Start with the server whose memory that finding says went up the most.`);
    for (const other of ['Flat', 'toString', true, 1, null]) assert.equal(trend(other), base, String(other));
    // and a block that was over before the first bad database check is no work either
    const early = (value) => { const servers = found('requests', { blocked: 'seen' }); servers.causes.find((c) => c.key === 'blocked').early = value; return stepFor(guidanceFor(servers), 'blocked'); };
    assert.equal(early(true), 'The server had stopped answering and was back before the first slow or failed database check of this incident, so that finding does not explain it. Look at the possible explanations listed here.');
    for (const other of [false, 'yes', 1, null]) assert.equal(early(other), step('requests', 'blocked'), String(other));
    assert.match(step('cpu', 'cpuShare'), /the kiosk's own work added to the load. Find out what the kiosk was doing at that time/);
    assert.match(step('memory', 'memoryShare'), /the kiosk's own work added to the load. Find out what the kiosk was doing at that time/);
});

test('the full core step says only what a reading measured: one server, one core, not the whole PC and not the cause', () => {
    const step = stepFor(guidanceFor(found('requests', { busy: 'seen' })), 'busy');
    assert.match(step, /^A server named in that finding used about a full core's worth of CPU over a reading, all its threads together\. /);
    assert.match(step, /Node\.js runs a server's JavaScript on one thread, so a server near a full core can answer slowly even when the PC has idle cores\./);
    assert.match(step, /The reading alone does not show how busy the whole PC was, or that this caused the incident\./);
    assert.match(step, /Find out what the kiosk was doing at that time: many sign offs at once, or a data export\.$/);
    // no CPU text of this advice may say a server or the PC was kept fully busy
    for (const group of Object.keys(GROUPS)) {
        const all = Object.fromEntries(GROUPS[group].map((key) => [key, 'seen']));
        for (const text of ownText(guidanceFor(found(group, all)))) assert.doesNotMatch(text, /fully busy|ran out of CPU/i, text);
    }
});

const CHANGES = 'Look in part 1 of this incident file, "What changed in the 30 minutes before", for an admin action (a changed setting, an archive run, an upload) or an error from the server logs. ' +
    'Part 1 is a short list of the 30 minutes before this incident last opened, and it leaves out data exports and some downloads: the Audit Logs page, which a System Admin can open, lists those.';
const LOG = 'Check the server log (logs folder) around that time for a restart, a stop or an error. The History on the Operating Hours page says when the kiosk stopped and started, and why.';
const ADVICE = 'For what to do next, read the advice box in the panel of this incident on the Maintenance & Diagnostics page. ' +
    'If the incident is still open and the box has no advice yet, press the button in it.';

test('where to look is a step of its own, given once however many causes share it: the server log for a restart, the list of changes for the rest', () => {
    const steps = (group, verdictOf) => guidanceFor(found(group, verdictOf)).steps;
    assert.deepEqual(steps('requests', { restart: 'seen' }), [{ key: 'restart', text: stepFor(guidanceFor(found('requests', { restart: 'seen' })), 'restart') }, { key: 'log', text: LOG }]);
    for (const [group, key] of [['requests', 'blocked'], ['requests', 'pool'], ['requests', 'busy'], ['cpu', 'cpuShare'], ['memory', 'memoryShare']]) {
        assert.deepEqual(steps(group, { [key]: 'seen' }).filter((s) => s.key === 'changes'), [{ key: 'changes', text: CHANGES }], key);
        assert.equal(steps(group, { [key]: 'seen' }).some((s) => s.key === 'log'), false, key);
    }
    // a server close to its memory limit asks for neither
    assert.deepEqual(keysOf(steps('memory', { heap: 'seen' })), ['heap', 'memoryShare']);
    const all = steps('requests', { pool: 'seen', blocked: 'seen', busy: 'seen', restart: 'seen' });
    assert.equal(all.filter((s) => s.text === CHANGES).length, 1);
    assert.equal(all.filter((s) => s.text === LOG).length, 1);
    // no step of a cause repeats where to look
    for (const s of all.filter((x) => !['log', 'changes'].includes(x.key))) assert.doesNotMatch(s.text, /part 1|Part 1|logs folder|Audit Logs|Operating Hours/, s.key);
});

test('part 1 of the incident file is only named for what it holds: exports and downloads are sent to the Audit Logs page', () => {
    // part 1 leaves these out (NOISE in incidentFile.js), so no sentence may send the staff there for them
    const noise = sourceOf('backend/features/maintenance/incidentFile.js').match(/const NOISE = \[(.+)\];/)[1];
    assert.match(noise, /'DOWNLOAD_', 'DATA_EXPORT_'/);
    for (const out of everyAnswer()) for (const text of ownText(out)) for (const s of text.split(/(?<=[.?!])\s+/)) {
        if (!/part 1/i.test(s)) continue;
        // the only sentence with both says that part 1 leaves them out
        if (/export|download/.test(s)) assert.match(s, /^Part 1 is a short list of the 30 minutes before this incident last opened, and it leaves out data exports and some downloads: the Audit Logs page/, s);
    }
    assert.equal(CHANGES.includes('for an admin action (a changed setting, an archive run, an upload) or an error from the server logs'), true);
    // the names are the ones the admin page shows, and its Audit Logs link is one only a System Admin gets
    const html = sourceOf('frontend/admin/admin.html');
    assert.match(html, /<a href="#" onclick="showPage\('audit'\)" class="nav-item" data-admin-only>(?:(?!<\/a>)[\s\S])*<span class="nav-label">Audit Logs<\/span>/);
    assert.ok(sourceOf('frontend/admin/js/maintenanceIncidents.js').includes('<h4><i>1</i>What changed in the 30 minutes before'));
});

test('part 1 and the findings are both about the last time the incident opened, so an incident that opened again gets the same step', () => {
    for (const reopened of [true, false, undefined, null, 'true', 1, {}]) {
        const out = guidanceFor(found('requests', { blocked: 'seen', pool: 'not known' }, { reopened }));
        assert.equal(stepFor(out, 'changes'), CHANGES, String(reopened));
        assert.equal(out.unknown.find((u) => u.key === 'pool').check, CHANGES, String(reopened));
    }
    // the route gives part 1 the latest start, the one the findings are read around (tests/unit/incidentStart.test.js runs it)
    assert.match(sourceOf('backend/features/maintenance/incidentFile.js'), /const BEFORE_MS = 30 \* 60 \* 1000;/);
});

test('a server close to its memory limit: the step names the real restart button and says this advice does not press it', () => {
    const text = stepFor(guidanceFor(found('memory', { heap: 'seen' })), 'heap');
    assert.match(text, /^The server named in that finding was close to its own memory limit\. This advice restarts nothing by itself\. If it keeps happening/);
    // the way to restart is the one the adviser gives (RESTART_APP in playbooks.js), with the switch back to Automatic.
    // This sentence names the System Admin itself, so it leaves out the mark behind the page
    const way = sourceOf('backend/features/aiops/playbooks.js').match(/const RESTART_APP = 'restart the app at a quiet time: ([^']+)';/)[1].split('**').join('').replace(' (System Admin only)', '');
    assert.equal(way, 'Operating Hours in the sidebar, switch to Manual, press Restart application, then switch back to Automatic');
    assert.equal(text.includes(`A System Admin can do it by hand: ${way}.`), true, text);
    assert.match(text, /It restarts the whole kiosk application, so choose a time when no visitor is using the kiosk/);
});

test('a full core and a large share of the CPU seen together give one step, not two that say the same', () => {
    const out = guidanceFor(found('cpu', { cpuShare: 'seen', busy: 'seen' }));
    assert.deepEqual(keysOf(out.seen), ['cpuShare', 'busy']);
    assert.deepEqual(keysOf(out.steps), ['cpuShare', 'changes']);
    // without the share, the full core keeps its own step
    assert.deepEqual(keysOf(guidanceFor(found('cpu', { busy: 'seen' })).steps), ['busy', 'changes', 'cpuShare']);
});

test('steps come in a fixed order, a restart first, and where to look after the causes', () => {
    const out = guidanceFor(found('requests', { pool: 'seen', blocked: 'seen', busy: 'seen', restart: 'seen' }));
    assert.deepEqual(keysOf(out.steps), ['restart', 'blocked', 'pool', 'busy', 'log', 'changes']);
});

test('"not seen" with every reading kept goes to "against" as firm; "not seen in the readings kept" is marked limited', () => {
    const firm = guidanceFor(found('requests'));
    assert.deepEqual(firm.seen, []);
    assert.deepEqual(firm.unknown, []);
    assert.deepEqual(firm.against, ['restart', 'blocked', 'pool', 'busy'].map((key) => ({ key, title: TITLES[key], evidence: [AGAINST], limited: false, mixed: false })));
    const weak = guidanceFor(found('requests', { blocked: 'not seen in the readings kept' }));
    assert.deepEqual(weak.against.find((a) => a.key === 'blocked'), { key: 'blocked', title: TITLES.blocked, evidence: [AGAINST], limited: true, mixed: false });
    assert.equal(weak.against.filter((a) => a.limited).length, 1);
});

test('a "not seen" verdict is not firm when readings were missing, or when the list of missing readings is not there', () => {
    const holes = guidanceFor(found('requests', {}, { unknown: [HOLE], complete: false }));
    assert.equal(holes.against.every((a) => a.limited), true);
    assert.deepEqual(holes.unknown, [{ key: null, text: 'Some readings from inside the servers are missing or cannot be used for this time.', why: [HOLE], check: holes.unknown[0].check }]);
    assert.match(holes.unknown[0].check, /Check the server log \(logs folder\) around that time for a restart, a stop or an error/);
    for (const gone of [undefined, null, 'none', 0]) {
        const out = guidanceFor(found('requests', {}, { unknown: gone }));
        assert.equal(out.against.every((a) => a.limited), true, String(gone));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not say whether any readings were missing for this time.'], String(gone));
    }
    // a cause with its own unsure sentence is not firm either, even if its verdict says so
    const unsure = guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => cause(key, 'not seen', key === 'pool' ? { unknown: [UNSURE] } : {})) }));
    assert.deepEqual(unsure.against.filter((a) => a.limited).map((a) => a.key), ['pool']);
});

const NONE_SHOWN = 'The readings show none of the causes';
const CLOCK = "The PC's clock moved by as much as 42 s against the servers' own timers, so a reading saved up to 42 s before or after this time may belong to it. " +
    'The readings were not read that far out, so what such a reading shows is not known.';
const SAVED_AGAIN = 'A reading from the admin server at 12:00 pm was saved again with different figures, so none of the copies is used.';

test('a clock that moved is the only thing missing, and it names no server: nothing is firm and "none of the causes" is never said', () => {
    for (const group of Object.keys(GROUPS)) for (const verdict of ['not seen', 'not seen in the readings kept']) {
        const name = `${group} ${verdict}`;
        // the cause sentences are as sure as they can be, so only the line about the clock holds the advice back
        const causes = GROUPS[group].map((key) => cause(key, verdict, { unknown: [] }));
        const out = guidanceFor(found(group, {}, { complete: false, unknown: [CLOCK], causes }));
        assert.deepEqual(keysOf(out.against).sort(), [...GROUPS[group]].sort(), name);
        assert.equal(out.against.every((a) => a.limited === true), true, name);
        assert.deepEqual(out.seen, [], name);
        assert.deepEqual(out.unknown.map((u) => u.why), [[CLOCK]], name);
        assert.match(out.unknown[0].check, /Check the server log \(logs folder\)/, name);
        assert.equal(out.steps.some((s) => s.text.startsWith(NONE_SHOWN)), false, name);
        assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, name);
        assert.match(lastStep(out).text, /a cause inside them is not ruled out/, name);
    }
    // the line alone decides it: a flag that wrongly says every reading was kept changes nothing
    const flagged = guidanceFor(found('requests', {}, { complete: true, unknown: [CLOCK] }));
    assert.equal(flagged.against.length, 4);
    assert.equal(flagged.against.some((a) => !a.limited), false);
    assert.equal(lastStep(flagged).text.startsWith(NONE_SHOWN), false);
    // without the line the same findings are firm, so it is the line that held them back
    const whole = guidanceFor(found('requests'));
    assert.equal(whole.against.every((a) => a.limited === false), true);
    assert.equal(lastStep(whole).text.startsWith(NONE_SHOWN), true);
});

test('a reading that was saved twice with different figures is not used: every cause stays limited and the line is given as the reason', () => {
    for (const own of [{}, { unknown: [] }]) {
        const causes = GROUPS.requests.map((key) => cause(key, 'not seen in the readings kept', own));
        const out = guidanceFor(found('requests', {}, { complete: false, unknown: [SAVED_AGAIN], causes }));
        assert.deepEqual(keysOf(out.against), ['restart', 'blocked', 'pool', 'busy']);
        assert.equal(out.against.filter((a) => a.limited === false).length, 0);
        assert.equal(out.against.find((a) => a.key === 'blocked').limited, true);
        assert.equal(out.unknown.some((u) => u.why.includes(SAVED_AGAIN)), true);
        assert.equal(lastStep(out).text.startsWith(NONE_SHOWN), false);
        assert.match(lastStep(out).text, /^The readings cannot say for certain/);
        assert.equal(ownText(out).some((text) => /ruled out/.test(text) && !/not ruled out/.test(text)), false);
    }
});

test('a "not seen" verdict is not firm unless the findings say themselves that every reading was kept, even with nothing listed as missing', () => {
    for (const complete of [false, undefined, null, 'true', 1, 0]) {
        const name = String(complete);
        const out = guidanceFor(found('requests', {}, { complete }));
        assert.equal(out.against.length, 4, name);
        assert.equal(out.against.every((a) => a.limited === true), true, name);
        assert.equal(lastStep(out).text.startsWith(NONE_SHOWN), false, name);
        assert.match(lastStep(out).text, /a cause inside them is not ruled out/, name);
        // a CPU incident: the step about other programs stays a check, and another program stays only possible
        const cpu = guidanceFor(found('cpu', {}, { complete }));
        assert.equal(cpu.against.length === 2 && cpu.against.every((a) => a.limited === true), true, name);
        assert.match(stepFor(cpu, 'cpuShare'), /^In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU\. .* so this is not certain\./, name);
        assert.equal(cpu.possible.length, 1, name);
    }
    // the same findings with the flag set are firm, so it is the flag that held them back
    const whole = guidanceFor(found('cpu'));
    assert.equal(whole.against.length === 2 && whole.against.every((a) => a.limited === false), true);
    assert.match(stepFor(whole, 'cpuShare'), /^The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest\./);
    assert.deepEqual(whole.possible, []);
});

test('a cause that is not known goes to "unknown" with why and the check that would help', () => {
    // causes that share a place to look get the very same check, so the incident file can give it once
    const same = (text) => ({ test: (check) => check === text });
    const checks = {
        pool: same(CHANGES),
        blocked: same(CHANGES),
        busy: same(CHANGES),
        restart: same(LOG),
        memoryShare: /^Look first at the line "Busiest programmes by memory when it opened" above the findings, when this incident file has it: .* Then open Task Manager on the server PC and sort by Memory, which shows what holds the memory now and may differ from the time of the incident\.$/,
        cpuShare: /^Look first at the line "Busiest programmes by CPU when it opened" above the findings, when this incident file has it: .* Then open Task Manager on the server PC and sort by CPU, which shows what uses the CPU now and may differ from the time of the incident\.$/,
        heap: /No other record holds this. If the incident opens again, its new readings may show it/
    };
    for (const [group, keys] of Object.entries(GROUPS)) for (const key of keys) {
        const out = guidanceFor(found(group, { [key]: 'not known' }));
        assert.deepEqual(keysOf(out.unknown), [key]);
        assert.match(out.unknown[0].text, /^The readings cannot say (whether|how much) /, key);
        assert.deepEqual(out.unknown[0].why, [UNSURE], key);
        assert.equal(checks[key].test(out.unknown[0].check), true, `${key}: ${out.unknown[0].check}`);
        assert.equal(keysOf(out.seen).includes(key) || keysOf(out.against).includes(key), false, key);
    }
});

test('the saved line of the busiest programmes is named the way the incident file writes it, with the kiosk programmes under their real names', () => {
    const page = sourceOf('frontend/admin/js/maintenanceIncidents.js');
    assert.equal(page.includes("const by = d.by === 'memory' ? 'by memory' : 'by CPU';"), true);
    assert.equal(page.includes("'<p class=\"mt-gap mt-inv-progs\"><b>Busiest programmes ' + by + ' when it opened:</b> '"), true);
    // the line comes before the findings and the advice in the readings part
    assert.equal(page.includes('body + miFileProgrammes(data, extra) + miFileServers(extra) + miFileGuidance(extra)'), true);
    // processes.js names the kiosk's own programmes like this in that line
    const names = sourceOf('backend/features/aiops/processes.js');
    for (const part of ["NODE_KIOSK = 'Node.js (the kiosk)'", "NODE_OTHER = 'Node.js (not identified as the kiosk)'", "node: 'Node.js'", "mysqld: 'MySQL'", "ollama: 'Ollama'", "ollama: 'the local AI'"]) assert.equal(names.includes(part), true, part);
    // a name alone never makes Node.js the kiosk: only a process id match does
    assert.equal(names.includes("node: 'the kiosk'"), false);
    const firm = stepFor(guidanceFor(found('cpu')), 'cpuShare');
    assert.match(firm, /so other programs on the server PC used the rest\. That can be the kiosk's own database \(MySQL\) or the local AI \(Ollama\), or a program that is not part of the kiosk, such as Windows Update, a virus scan or a browser left open\. Look first at the line "Busiest programmes by CPU when it opened" above the findings, when this incident file has it: it names the programs that were busiest at that moment, where "Node\.js \(the kiosk\)" means the kiosk's own servers and the program that started them, matched by process id and start time, and any other Node\.js entry may or may not be the kiosk, because other programs can run on Node\.js too\. Then open Task Manager/);
    for (const out of [guidanceFor(found('cpu')), guidanceFor(found('memory'))]) {
        for (const text of ownText(out)) assert.doesNotMatch(text, /Node\.js in it is the kiosk/, text);
    }
    // the possible "another program" line of a CPU or a memory incident names them too
    for (const out of [guidanceFor(found('memory')), guidanceFor(found('cpu', { cpuShare: 'not seen in the readings kept' }))]) {
        assert.match(out.possible[0].text, /, the database program \(MySQL\) or the local AI \(Ollama\)\. /, out.possible[0].text);
    }
    // the line is pointed at before Task Manager, which only shows the present
    for (const out of everyAnswer()) for (const text of ownText(out)) {
        if (!text.includes('Task Manager')) continue;
        assert.match(text, /Look first at the line "Busiest programmes by (CPU|memory) when it opened" above the findings, when this incident file has it: .* Then open Task Manager on the server PC/, text);
    }
});

test('a verdict that its own sentences do not back is not known, whatever it says', () => {
    const one = (more) => guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'not seen', more) : cause(key, 'not seen'))) }));
    const sortOf = (out) => (keysOf(out.seen).includes('blocked') ? 'seen' : keysOf(out.against).includes('blocked') ? 'against' : keysOf(out.unknown).includes('blocked') ? 'unknown' : 'gone');
    // "seen" with no sentence for it, or with a list that is not a list
    assert.equal(sortOf(one({ verdict: 'seen' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: 'The admin server could not answer.' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: [null, 7, '', '   ', {}] })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: [FOR] })), 'seen');
    // "not seen" with a sentence for it, or with none against it
    assert.equal(sortOf(one({ for: [FOR] })), 'unknown');
    assert.equal(sortOf(one({ against: [] })), 'unknown');
    assert.equal(sortOf(one({ against: 'nothing' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'not seen in the readings kept', against: [] })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'not seen in the readings kept', for: [FOR] })), 'unknown');
    // a verdict this file does not know, a missing one, and one of the wrong type
    for (const verdict of ['ruled out', 'SEEN', '', undefined, null, 1, true, ['seen']]) assert.equal(sortOf(one({ verdict })), 'unknown', String(verdict));
    assert.equal(sortOf(one({ verdict: 'ruled out', for: [FOR], against: [] })), 'unknown');
});

test('"not seen" needs real lists of sentences for and unsure: a list that is missing or holds anything else is not read as empty', () => {
    const sortIn = (out) => (keysOf(out.seen).includes('blocked') ? 'seen' : keysOf(out.unknown).includes('blocked') ? 'unknown'
        : out.against.find((a) => a.key === 'blocked').limited ? 'limited' : 'against');
    const one = (blocked) => guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? blocked : cause(key, 'not seen'))) }));
    const bare = { key: 'blocked', title: TITLES.blocked, against: [AGAINST] };
    for (const verdict of ['not seen', 'not seen in the readings kept']) {
        const good = one({ ...bare, verdict, for: [], unknown: [] });
        assert.equal(sortIn(good), verdict === 'not seen' ? 'against' : 'limited', verdict);
        // what stands where the sentences for the cause should be
        for (const bad of ['The admin server could not answer.', [{ text: FOR }], [7], [null], [[FOR]], { 0: FOR }, 7, true, null, undefined]) {
            const out = one({ ...bare, verdict, for: bad, unknown: [] });
            assert.equal(sortIn(out), 'unknown', `${verdict}, for: ${JSON.stringify(bad)}`);
            assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, JSON.stringify(bad));
            assert.equal(JSON.stringify(out).includes('none of the causes'), false, JSON.stringify(bad));
        }
        // and where the unsure sentences should be
        for (const bad of [UNSURE, [{ text: UNSURE }], [7], [null], [[UNSURE]], { 0: UNSURE }, 7, true, null, undefined]) {
            const out = one({ ...bare, verdict, for: [], unknown: bad });
            assert.equal(sortIn(out), 'unknown', `${verdict}, unknown: ${JSON.stringify(bad)}`);
            assert.equal(JSON.stringify(out).includes('none of the causes'), false, JSON.stringify(bad));
        }
        // a cause with no such lists at all
        assert.equal(sortIn(one({ ...bare, verdict })), 'unknown', verdict);
    }
});

test('the kind of incident must be the word itself: a list or an object holding it is not a kind this advice knows', () => {
    const causes = GROUPS.requests.map((key) => cause(key, 'not seen'));
    const firm = guidanceFor({ used: true, group: 'requests', complete: true, unknown: [], causes });
    assert.deepEqual(firm.unknown, []);
    assert.equal(firm.possible.length > 0, true);
    for (const group of [['requests'], [['requests']], { toString: () => 'requests' }, new String('requests')]) {
        const out = guidanceFor({ used: true, group, complete: true, unknown: [], causes });
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.'], JSON.stringify(group));
        assert.deepEqual(out.possible, [], JSON.stringify(group));
        assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, JSON.stringify(group));
    }
});

test('a cause this file does not know is left out, and broken entries do not stop the rest', () => {
    const causes = [null, undefined, 7, 'blocked', [], { key: 'aliens', title: 'Aliens', for: [FOR], against: [], unknown: [], verdict: 'seen' },
        { key: 'constructor', for: [FOR], verdict: 'seen' }, { title: 'No key', for: [FOR], verdict: 'seen' }, cause('blocked', 'seen'), cause('pool', 'not seen')];
    const out = guidanceFor(found('requests', {}, { causes }));
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(keysOf(out.against), ['pool']);
    assert.equal(JSON.stringify(out).includes('Aliens'), false);
    // the two causes of this kind of incident that are missing were not checked, and that is said. So is what was left out.
    assert.deepEqual(out.unknown.map((u) => [u.key, u.text]), [
        ['restart', 'These findings do not say whether a server started or restarted, so it was not checked.'],
        ['busy', "These findings do not say whether a server used a full core's worth of CPU, so it was not checked."],
        [null, 'These findings hold something this advice has no rule for, so it is left out of this advice.']
    ]);
    assert.equal(out.unknown[2].check, 'Read it in the list "Inside the admin and kiosk servers" in this incident file.');
});

test('a cause given as a list with the fields of a cause on it is not a cause: it is left out, and that is said', () => {
    const asList = Object.assign([], { key: 'blocked', title: TITLES.blocked, for: [FOR], against: [], unknown: [], verdict: 'seen' });
    const out = guidanceFor(found('requests', {}, { causes: [asList, cause('pool', 'not seen'), cause('busy', 'not seen'), cause('restart', 'not seen')] }));
    assert.deepEqual(out.seen, []);
    assert.deepEqual(out.unknown.map((u) => [u.key, u.text]), [
        ['blocked', 'These findings do not say whether a server was blocked and could not answer, so it was not checked.'],
        [null, 'These findings hold something this advice has no rule for, so it is left out of this advice.']
    ]);
    assert.equal(out.steps.some((s) => s.key === 'blocked'), false);
});

test('a cause this file has no rule for may be one the readings showed, so "none seen" is never said over it', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    assert.match(lastStep(guidanceFor(found('requests', {}, { causes: firm }))).text, /^The readings show none of the causes they check/);
    for (const extra of [{ key: 'gpuHot', title: 'The GPU was hot', for: [FOR], against: [], unknown: [], verdict: 'seen' }, { key: 'gpuHot', verdict: 'not seen', against: [AGAINST] }, null, 7, 'pool', []]) {
        const out = guidanceFor(found('requests', {}, { causes: [...firm, extra] }));
        assert.deepEqual(out.seen, [], JSON.stringify(extra));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings hold something this advice has no rule for, so it is left out of this advice.'], JSON.stringify(extra));
        assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, JSON.stringify(extra));
    }
});

test('a cause of another kind of incident counts too: one that is only "not seen in the readings kept" keeps "none seen" from being said', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    const weak = guidanceFor(found('requests', {}, { causes: [...firm, cause('heap', 'not seen in the readings kept')] }));
    assert.deepEqual(weak.unknown, []);
    assert.match(lastStep(weak).text, /^The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment/);
    // firmly not seen, it changes nothing
    assert.match(lastStep(guidanceFor(found('requests', {}, { causes: [...firm, cause('heap', 'not seen')] }))).text, /^The readings show none of the causes they check/);
});

test('two answers for one cause are not used, and it is listed once as not known', () => {
    const out = guidanceFor(found('requests', {}, { causes: [cause('blocked', 'seen'), cause('blocked', 'not seen'), cause('pool', 'not seen'), cause('busy', 'not seen'), cause('restart', 'not seen')] }));
    assert.deepEqual(out.seen, []);
    assert.equal(keysOf(out.against).includes('blocked'), false);
    assert.deepEqual(out.unknown, [{ key: 'blocked', text: 'These findings give more than one answer on whether a server was blocked and could not answer, so none of them is used.', why: [], check: out.unknown[0].check }]);
    assert.equal(out.steps.some((s) => s.key === 'blocked'), false);
});

test('findings with no cause this file knows say that no advice can be drawn, never that all is well', () => {
    for (const causes of [[], undefined, null, 'none', [{ key: 'other', verdict: 'seen', for: [FOR] }]]) {
        for (const group of ['requests', 'weather', undefined, 'constructor']) {
            const out = guidanceFor({ used: true, group, complete: true, unknown: [], causes });
            assert.equal(out.state, 'read');
            assert.deepEqual([out.seen, out.against], [[], []]);
            assert.equal(out.unknown.length > 0, true, JSON.stringify([causes, group]));
            assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/);
            if (group !== 'requests') {
                assert.deepEqual(out.possible, []);
                assert.match(out.unknown[0].text, /name no cause this advice knows, so no advice can be drawn from them. That is not a sign that nothing was wrong/);
            }
        }
    }
    // with no cause to speak of, the missing kind of incident is not added as a second thing that cannot be told
    for (const group of ['weather', undefined, ['requests']]) {
        const out = guidanceFor({ used: true, group, complete: true, unknown: [], causes: [] });
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings name no cause this advice knows, so no advice can be drawn from them. That is not a sign that nothing was wrong.'], JSON.stringify(group));
        assert.equal(JSON.stringify(out).includes('do not name a kind of incident'), false, JSON.stringify(group));
    }
});

test('possible explanations are the ones the readings do not measure, per kind of incident, with no order of chance', () => {
    assert.equal(guidanceFor(found('memory')).possible.length, 1);
    assert.match(guidanceFor(found('memory')).possible[0].text, /^Another program on the server PC used memory at the same time.*do not measure other programs\.$/);
    const weakCpu = found('cpu', { cpuShare: 'not seen in the readings kept' });
    assert.equal(guidanceFor(weakCpu).possible.length, 1);
    assert.match(guidanceFor(weakCpu).possible[0].text, /^Another program on the server PC used the CPU at the same time.*do not measure other programs\.$/);
    assert.deepEqual(guidanceFor(found('requests')).possible.map((p) => p.text.split('.')[0]), [
        'The database program (MySQL) was slow or not running by itself', 'The server PC as a whole was held up: another program kept it busy, it was short of memory, or it went to sleep',
        'Something these readings do not cover, such as a wrong setting, a missing file or the network'
    ]);
    // they stay possible when a cause is seen: a share the two servers held does not say what the other programs did
    assert.deepEqual(guidanceFor(found('cpu', { cpuShare: 'seen' })).possible, guidanceFor(weakCpu).possible);
    assert.deepEqual(guidanceFor(found('cpu', { cpuShare: 'not known' })).possible, guidanceFor(weakCpu).possible);
    assert.deepEqual(guidanceFor(found('requests', { blocked: 'seen', restart: 'not known' })).possible, guidanceFor(found('requests')).possible);
    for (const out of [guidanceFor(found('memory')), guidanceFor(weakCpu), guidanceFor(found('requests'))]) {
        for (const p of out.possible) assert.deepEqual(Object.keys(p), ['text']);
    }
});

test('once the readings firmly show the two servers used little of the CPU, other programs are no longer listed as only possible', () => {
    const out = guidanceFor(found('cpu'));
    assert.deepEqual(out.possible, []);
    assert.match(out.steps[0].text, /so other programs on the server PC used the rest/);
    // the last step then does not point at a list that is empty
    assert.equal(lastStep(out).text, `The readings show none of the causes they check inside the two kiosk servers. That does not mean nothing was wrong, only that the cause was not found there. ${ADVICE}`);
    assert.equal(lastStep(guidanceFor(found('requests'))).text.endsWith(`only that the cause was not found there. Look at the possible explanations listed here. ${ADVICE}`), true);
    assert.equal(lastStep(guidanceFor(found('cpu', { busy: 'not seen in the readings kept' }))).text.endsWith(`is not ruled out. ${ADVICE}`), true);
    assert.equal(lastStep(guidanceFor(found('memory'))).text.endsWith(`only that the cause was not found there. Look at the possible explanations listed here. ${ADVICE}`), true);
});

test('the advice is sent to the advice box, which has one button with AI off and with AI on, and names no AI that may be off', () => {
    const page = sourceOf('frontend/admin/js/maintenanceIncidents.js');
    for (const part of ["'<b>' + (fromAi ? 'AI adviser' : 'Advice from rules') + '</b>'", '<button type="button" class="mt-btn" data-act="ask">Get advice from the rules</button>',
        '<button type="button" class="mt-btn" data-act="ask">Ask the AI adviser</button>', "miLinkedHtml(inc) + miAdviserHtml(inc) + '</div>' + guide.all"]) assert.equal(page.includes(part), true, part);
    // a closed incident with no advice gets no button, which is why the sentence only speaks of an open one
    assert.match(page, /else if \(done\) inner = '<p class="mt-soft">No advice was given for this one\.<\/p>';\r?\n\s*\/\/ AI off or not running: the built in rules still answer\r?\n\s*else if \(!on\) inner = /);
    assert.equal(sourceOf('frontend/admin/admin.html').includes('<span class="nav-label">Maintenance &amp; Diagnostics</span>'), true);
    assert.doesNotMatch(ADVICE, /\bAI\b/);
    // every closing step ends on it, and so does the note of a kind that does not use the readings. Nothing says "the advice shown with this incident".
    for (const out of everyAnswer()) {
        if (out.steps.some((s) => s.key === null) && out.state === 'read') assert.equal(lastStep(out).text.endsWith(` ${ADVICE}`), true, lastStep(out).text);
        for (const text of ownText(out)) assert.equal(text.includes('advice shown with this incident'), false, text);
    }
    assert.equal(guidanceFor({ used: false }).note, `The readings from inside the servers are not used for this kind of incident, so no advice is drawn from them. ${ADVICE}`);
});

test('the step about other programs is only given for an incident about the CPU or the memory of the PC', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    for (const verdict of ['not seen', 'not seen in the readings kept']) {
        for (const group of ['requests', 'memory', 'weather', undefined]) {
            const out = guidanceFor(found('requests', {}, { group, causes: [...firm, cause('cpuShare', verdict)] }));
            assert.equal(stepFor(out, 'cpuShare'), '', `${verdict} ${group}`);
            assert.equal(JSON.stringify(out.steps).includes('Task Manager'), false, `${verdict} ${group}`);
        }
        for (const group of ['requests', 'cpu', 'weather', undefined]) {
            const out = guidanceFor(found('requests', {}, { group, causes: [...firm, cause('memoryShare', verdict)] }));
            assert.equal(stepFor(out, 'memoryShare'), '', `${verdict} ${group}`);
        }
    }
});

test('little of the CPU was the two servers: only a firm finding says other programs used the rest', () => {
    const firm = stepFor(guidanceFor(found('cpu')), 'cpuShare');
    assert.match(firm, /^The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest\. That can be the kiosk's own database \(MySQL\) or the local AI \(Ollama\), or a program that is not part of the kiosk/);
    assert.match(firm, /Then open Task Manager on the server PC and sort by CPU, which shows what uses the CPU now and may differ from the time of the incident\.$/);
    for (const weak of [found('cpu', { cpuShare: 'not seen in the readings kept' }), found('cpu', {}, { unknown: [HOLE] }), found('cpu', {}, { unknown: undefined })]) {
        const text = stepFor(guidanceFor(weak), 'cpuShare');
        assert.match(text, /^In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU\. Some readings are missing or unsure, so this is not certain\. Check whether another program used the CPU\. Look first at the line "Busiest programmes by CPU when it opened"/);
        assert.equal(text.includes('used the rest'), false);
    }
    // not known, or seen: no "other programs" step at all
    assert.equal(stepFor(guidanceFor(found('cpu', { cpuShare: 'not known' })), 'cpuShare'), '');
    assert.equal(stepFor(guidanceFor(found('cpu', { cpuShare: 'seen' })), 'cpuShare').includes('Task Manager'), false);
});

test('little of the memory was the two servers: always worded as a check, because memory is only read once per reading', () => {
    for (const verdict of ['not seen', 'not seen in the readings kept']) {
        const text = stepFor(guidanceFor(found('memory', { memoryShare: verdict })), 'memoryShare');
        assert.match(text, /^In the readings that were kept, the two kiosk servers held only a small part of the PC's memory\. Memory is read once per reading, so a rise between two readings would not show\. Check whether another program held the memory\. Look first at the line "Busiest programmes by memory when it opened".* Then open Task Manager on the server PC and sort by Memory/);
        assert.equal(text.includes('used the rest'), false);
    }
    assert.equal(stepFor(guidanceFor(found('memory', { memoryShare: 'not known' })), 'memoryShare'), '');
});

test('nothing seen: the last step says what that does and does not mean, and never that there was no fault', () => {
    // every cause of this kind checked and firmly not seen
    assert.match(lastStep(guidanceFor(found('requests'))).text, /^The readings show none of the causes they check inside the two kiosk servers\. That does not mean nothing was wrong, only that the cause was not found there\./);
    // only seen in the readings kept, the readings not complete, a cause of this kind not checked, or a kind this file does not know
    const open = /^The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment, so a cause inside them is not ruled out\./;
    assert.match(lastStep(guidanceFor(found('requests', { pool: 'not seen in the readings kept' }))).text, open);
    for (const complete of [false, undefined, null, 'true', 1]) assert.match(lastStep(guidanceFor(found('requests', {}, { complete }))).text, open, String(complete));
    // anything not known, a kind of incident this file does not know among it
    const cannot = `The readings cannot say for certain what happened inside the two kiosk servers in these minutes, so a cause inside them is not ruled out. Do the checks listed here for what cannot be told. ${ADVICE}`;
    for (const group of ['weather', undefined, null, 'constructor', 7]) {
        const out = guidanceFor(found('requests', {}, { group }));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.'], String(group));
        assert.equal(lastStep(out).text, cannot, String(group));
    }
    assert.equal(lastStep(guidanceFor(found('requests', { restart: 'not known' }))).text, cannot);
    assert.equal(lastStep(guidanceFor(found('requests', {}, { unknown: [HOLE] }))).text, cannot);
    assert.equal(lastStep(guidanceFor(found('requests', {}, { causes: [cause('pool', 'not seen'), cause('blocked', 'not seen'), cause('busy', 'not seen')] }))).text, cannot);
    assert.equal(lastStep(guidanceFor(found('requests', { pool: 'not known', blocked: 'not known', busy: 'not known', restart: 'not known' }, { unknown: [HOLE], complete: false }))).text, cannot);
});

test('readings that could not be read: said as such with a check, never as nothing wrong', () => {
    // a list is never findings, even one that carries the fields of findings
    const list = Object.assign([], { used: true, causes: [cause('blocked', 'seen')] });
    for (const broken of [null, undefined, 'used', 0, 7, true, [], [{ used: true }], list, {}, { causes: 'none' }, { used: 'yes' }]) {
        const out = guidanceFor(broken);
        assert.equal(out.state, 'unread', JSON.stringify(broken));
        // the same answer covers readings that could not be read and findings in a form that cannot be used, so it claims neither
        assert.equal(out.note, 'This advice had no findings it could use, so it says nothing about what caused this incident. That is not a sign that nothing was wrong.');
        assert.deepEqual([out.seen, out.possible, out.against], [[], [], []]);
        assert.deepEqual(out.unknown.map((u) => [u.text, u.check]), [[out.note, 'Open this incident file again in a few minutes. If the advice still has no findings to use, check the server log (logs folder) for an error about the readings.']]);
        assert.deepEqual(out.steps, [{ key: null, text: out.unknown[0].check }]);
    }
});

test('findings that throw when they are read still give the "could not be read" answer', () => {
    const throwing = { get used() { throw new Error('broken'); } };
    assert.equal(guidanceFor(throwing).state, 'unread');
    const inside = found('requests');
    Object.defineProperty(inside.causes[1], 'verdict', { get() { throw new Error('broken'); } });
    assert.equal(guidanceFor(inside).state, 'unread');
    const list = found('requests');
    Object.defineProperty(list, 'unknown', { get() { throw new Error('broken'); } });
    assert.deepEqual(guidanceFor(list), guidanceFor(null));
});

test('a test incident and a kind that does not use the readings get a note and no advice', () => {
    const test1 = guidanceFor({ used: false, test: true });
    assert.deepEqual(test1, { state: 'test', note: 'This is a test incident, so no advice is drawn from the real readings for it.', seen: [], possible: [], against: [], unknown: [], steps: [] });
    // the test mark wins over everything else in the object
    assert.deepEqual(guidanceFor({ ...found('requests', { blocked: 'seen' }), test: true }), test1);
    const unused = guidanceFor({ used: false });
    assert.equal(unused.state, 'unused');
    assert.match(unused.note, /^The readings from inside the servers are not used for this kind of incident, so no advice is drawn from them\./);
    assert.deepEqual([unused.seen, unused.possible, unused.against, unused.unknown, unused.steps], [[], [], [], [], []]);
    // "not used" is believed even when causes came with it
    assert.equal(guidanceFor({ ...found('requests', { blocked: 'seen' }), used: false }).state, 'unused');
});

test('a test incident never gets advice from real findings, whatever the findings object says', () => {
    const real = found('requests', { blocked: 'seen' });
    for (const incident of [{ fingerprint: 'test:services:database', detector: 'services' }, { detector: 'test', kind: 'sample' }]) {
        assert.equal(guidanceFor(real, incident).state, 'test', JSON.stringify(incident));
        assert.equal(guidanceFor(null, incident).state, 'test');
    }
});

test('the advice needs only the findings: the incident changes nothing unless it is a test', () => {
    for (const d of [found('requests', { blocked: 'seen' }), found('cpu'), found('memory', { heap: 'not known' }), null, { used: false }]) {
        const alone = guidanceFor(d);
        for (const incident of [undefined, null, {}, slowDb, { ...cpuSpike, id: 12, status: 'open', advice: { action: 'close-heavy-apps' } }, 'text', 7]) {
            assert.deepEqual(guidanceFor(d, incident), alone);
        }
    }
});

test('findings saved in an older form are read as far as they go, and what they lack is said', () => {
    // no group, no complete flag, no list of missing readings, and a marker this file does not know
    const old = { rulesVersion: 1, used: true, causes: [cause('blocked', 'seen'), cause('pool', 'not seen')] };
    const out = guidanceFor(old);
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(out.against.map((a) => [a.key, a.limited]), [['pool', true]]);
    assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not say whether any readings were missing for this time.',
        'These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.']);
    assert.deepEqual(out.possible, []);
    assert.deepEqual(keysOf(out.steps), ['blocked', 'changes']);
    // no "used" flag at all, only the causes
    assert.deepEqual(guidanceFor({ causes: old.causes }), out);
    // a cause without a title gets this file's own
    const bare = guidanceFor({ used: true, causes: [{ key: 'heap', for: [FOR], verdict: 'seen' }, { key: 'restart', title: 42, for: [], against: [AGAINST], unknown: [], verdict: 'not seen' }] });
    assert.deepEqual(bare.seen, [{ key: 'heap', title: TITLES.heap, evidence: [FOR] }]);
    assert.equal(bare.against[0].title, TITLES.restart);
    // the same Not seen without its lists of sentences for and unsure cannot be told, so it is never read as firm
    const listless = guidanceFor({ used: true, causes: [{ key: 'heap', for: [FOR], verdict: 'seen' }, { key: 'restart', title: 42, against: [AGAINST], verdict: 'not seen' }] });
    assert.deepEqual(listless.against, []);
    assert.equal(keysOf(listless.unknown).includes('restart'), true, JSON.stringify(listless.unknown));
});

test('the name of a cause is tidied: spaces around it go, a very long one is cut, and a blank one becomes the name this advice knows', () => {
    const named = (title, verdict = 'seen') => guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? { ...cause(key, verdict), title } : cause(key, 'not seen'))) }));
    // every one of these is no name at all
    for (const title of ['', ' ', '   ', '\t\n', undefined, null, 42, true, ['A server was blocked'], { text: 'A server was blocked' }]) {
        assert.equal(named(title).seen[0].title, TITLES.blocked, JSON.stringify(title));
        assert.equal(named(title, 'not seen').against.find((a) => a.key === 'blocked').title, TITLES.blocked, JSON.stringify(title));
    }
    assert.equal(named('  The admin server was blocked \n').seen[0].title, 'The admin server was blocked');
    assert.equal(named('  The admin server was blocked \n', 'not seen in the readings kept').against.find((a) => a.key === 'blocked').title, 'The admin server was blocked');
    // 120 characters is the longest name kept whole
    const words = (n) => Array.from({ length: n }, () => 'word').join(' ');
    const fits = words(24);
    assert.equal(fits.length, 119);
    assert.equal(named(fits).seen[0].title, fits);
    assert.equal(named(`${fits}s`).seen[0].title, `${fits}s`);
    const long = named(words(60)).seen[0].title;
    assert.equal(long, `${words(23)}...`);
    assert.equal(long.length <= 120, true, String(long.length));
    // a name with no space in it is still cut, and the mixed line beside a seen cause gets the same name
    assert.equal(named('x'.repeat(500)).seen[0].title, `${'x'.repeat(117)}...`);
    const mixed = guidanceFor(found('requests', {}, { causes: [{ ...cause('blocked', 'seen', { against: [AGAINST] }), title: `  ${words(60)}  ` }] }));
    assert.deepEqual([mixed.seen[0].title, mixed.against[0].title], [`${words(23)}...`, `${words(23)}...`]);
});

test('readings against a cause that others showed are kept beside it, marked as mixed', () => {
    const out = guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { against: [AGAINST] }) : cause(key, 'not seen'))) }));
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(out.against.find((a) => a.key === 'blocked'), { key: 'blocked', title: TITLES.blocked, evidence: [AGAINST], limited: true, mixed: true });
    assert.equal(out.against.filter((a) => a.mixed).length, 1);
});

test('sentences are kept once, cut when very long, and at most 8 per finding', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Reading ${i} was late.`);
    const out = guidanceFor(found('requests', {}, {
        unknown: [...many, ...many],
        causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { for: [FOR, FOR, ` ${FOR} `, 'x'.repeat(5000), ...many] }) : cause(key, 'not known', { unknown: many })))
    }));
    // a sentence with no space to cut at is cut where the room ends, with three dots, and stays within 600 characters
    assert.deepEqual(out.seen[0].evidence, [FOR, `${'x'.repeat(597)}...`, ...many.slice(0, 6)]);
    for (const u of out.unknown) assert.deepEqual(u.why, many.slice(0, 8));
});

test('a very long sentence is cut at the end of a word, with three dots to show it goes on', () => {
    const evidenceOf = (text) => guidanceFor(found('requests', {}, { causes: [cause('blocked', 'seen', { for: [text] })] })).seen[0].evidence[0];
    const words = (n) => Array.from({ length: n }, () => 'word').join(' ');
    // 600 characters is the longest sentence kept whole
    const fits = `${words(119)} ends.`;
    assert.equal(fits.length, 600);
    assert.equal(evidenceOf(fits), fits);
    assert.equal(evidenceOf(`  ${fits}  `), fits);
    const cutText = evidenceOf(`${fits} More words follow here.`);
    assert.equal(cutText, `${words(119)}...`);
    assert.equal(cutText.length <= 600, true, String(cutText.length));
    // the cut never falls inside a word, wherever the room ends
    for (let extra = 1; extra < 12; extra++) {
        const text = evidenceOf(`${'y'.repeat(extra)} ${words(200)}`);
        assert.equal(text.length <= 600 && text.length > 590, true, `${extra}: ${text.length}`);
        assert.match(text, /^y+ (word )*word\.\.\.$/, String(extra));
    }
    // the word that ends exactly where the room ends is kept whole
    const exact = `${'a'.repeat(596)} bcd`;
    assert.equal(evidenceOf(`${'a'.repeat(593)} bcd efgh ijkl`), `${'a'.repeat(593)} bcd...`);
    assert.equal(evidenceOf(exact), exact);
    // two spaces where the cut falls: none of them is left in front of the dots
    assert.equal(evidenceOf(`${'a'.repeat(590)}  ${'b'.repeat(30)}`), `${'a'.repeat(590)}...`);
    assert.equal(evidenceOf(`${'a'.repeat(596)}  bcd`), `${'a'.repeat(596)}...`);
    // no space at all: a hard cut, still with the dots
    assert.equal(evidenceOf('z'.repeat(601)), `${'z'.repeat(597)}...`);
    // the missing readings and the unsure sentences are cut the same way
    const out = guidanceFor(found('requests', { restart: 'not known' }, { unknown: [`${fits} More words follow here.`], causes: GROUPS.requests.map((key) => cause(key, 'not known', { unknown: [`${fits} More words follow here.`] })) }));
    for (const u of out.unknown) assert.deepEqual(u.why, [`${words(119)}...`], String(u.key));
});

test('the findings are not changed, and the advice is plain data', () => {
    const d = found('requests', { blocked: 'seen', restart: 'not known' }, { unknown: [HOLE] });
    const before = JSON.stringify(d);
    const out = guidanceFor(Object.freeze(d));
    assert.equal(JSON.stringify(d), before);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
    assert.deepEqual(Object.keys(out), ['state', 'note', 'seen', 'possible', 'against', 'unknown', 'steps']);
});

// every kind of findings this file can be given, for the wording checks below
function everyFinding() {
    const verdicts = ['seen', 'not seen', 'not seen in the readings kept', 'not known'];
    const out = [null, { used: false, test: true }, { used: false }, { used: true }, found('requests', {}, { unknown: undefined }),
        found('requests', {}, { group: 'weather' }), found('requests', {}, { causes: [...found('requests').causes, { key: 'other', verdict: 'seen', for: [FOR] }] })];
    for (const [group, keys] of Object.entries(GROUPS)) {
        for (const key of keys) for (const verdict of verdicts) {
            out.push(found(group, { [key]: verdict }), found(group, { [key]: verdict }, { unknown: [HOLE], complete: false }), found(group, { [key]: verdict }, { reopened: true }));
        }
        for (const verdict of verdicts) out.push(found(group, Object.fromEntries(keys.map((key) => [key, verdict]))));
        out.push(found(group, {}, { causes: [cause(keys[0], 'seen'), cause(keys[0], 'not seen')] }));
        // a cause that is seen while some of its readings say the opposite, and every cause this file knows in one answer
        out.push(found(group, {}, { causes: keys.map((key) => cause(key, 'seen', { against: [AGAINST] })) }));
        for (const verdict of verdicts) out.push(found(group, {}, { causes: Object.keys(TITLES).map((key) => cause(key, verdict)) }));
    }
    return out;
}
// every kind of answer this file can give
const everyAnswer = () => everyFinding().map((findings) => guidanceFor(findings));

test('no sentence says there was no fault, gives a chance as a number, or ranks one cause over another', () => {
    const answers = everyAnswer();
    const sentences = [...new Set(answers.flatMap(ownText))];
    assert.equal(sentences.length > 40, true, String(sentences.length));
    for (const text of sentences) {
        assert.equal(/no fault|nothing (is|was) wrong|all clear|working normally|no problem/i.test(text.replace(/That is not a sign that nothing was wrong|That does not mean nothing was wrong/g, '')), false, text);
        assert.equal(text.includes('%'), false, text);
        assert.equal(/\d/.test(text.replace(/part 1|Part 1|30 minutes/g, '')), false, text);
        assert.equal(/likel|probab|chance|risk|odds|percent|confiden|most of|mainly|certainly|caused by|(is|was) the cause/i.test(text), false, text);
        assert.equal([8211, 8212].some((code) => text.includes(String.fromCharCode(code))), false, text);
    }
    // wherever nothing was found, the sentence that says so also says what that does not mean
    for (const text of sentences) if (/show none of the causes/.test(text)) assert.match(text, /does not mean nothing was wrong|is not ruled out/, text);
});

test('nothing in the advice can be run: no action, fix or playbook, and no figure of how likely a cause is', () => {
    const allowed = ['state', 'note', 'seen', 'possible', 'against', 'unknown', 'steps', 'key', 'title', 'evidence', 'limited', 'mixed', 'text', 'why', 'check'];
    const hostile = found('requests', { blocked: 'seen' }, { action: 'restart-kiosk-server', fix: 'start-kiosk', playbook: 'restart', likelihood: 'high' });
    hostile.causes[1] = { ...hostile.causes[1], action: 'restart-kiosk-server', fix: { key: 'start-kiosk' }, likelihood: 'high', run: true };
    for (const out of [...everyAnswer(), guidanceFor(hostile, { advice: { action: 'restart-kiosk-server', causes: [{ cause: 'x', likelihood: 'high' }] } })]) {
        for (const key of allKeys(out)) assert.equal(allowed.includes(key), true, key);
        assert.equal(/restart-kiosk-server|start-kiosk|close-heavy-apps|check-mysql|review-server-log/.test(JSON.stringify(out)), false);
        for (const step of out.steps) assert.deepEqual(Object.keys(step), ['key', 'text']);
    }
});

test('real findings, a slow database with the admin server blocked: seen with its time, the rest against, one step', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    const out = guidanceFor(diagnose(slowDb, readings, NOW), slowDb);
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.equal(out.seen[0].evidence[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    assert.deepEqual(out.against.map((a) => [a.key, a.limited]), [['restart', false], ['pool', false], ['busy', false]]);
    assert.deepEqual(out.unknown, []);
    assert.deepEqual(keysOf(out.steps), ['blocked', 'changes']);
    assert.equal(out.possible.length, 3);
});

test('real findings, quiet servers: a database incident finds nothing inside them, and that is not called an all clear', () => {
    const out = guidanceFor(diagnose(slowDb, quiet(), NOW));
    assert.deepEqual([out.seen, out.unknown], [[], []]);
    assert.equal(out.against.length, 4);
    assert.equal(out.against.some((a) => a.limited), false);
    assert.deepEqual(keysOf(out.steps), [null]);
    assert.match(out.steps[0].text, /^The readings show none of the causes they check inside the two kiosk servers\. That does not mean nothing was wrong/);
});

test('real findings, quiet servers: a CPU incident points at other programs, a memory incident only asks to check them', () => {
    const cpu = guidanceFor(diagnose(cpuSpike, quiet(), NOW));
    assert.deepEqual(cpu.against.map((a) => [a.key, a.limited]), [['cpuShare', false], ['busy', false]]);
    assert.match(cpu.steps[0].text, /so other programs on the server PC used the rest/);
    assert.deepEqual([cpu.possible, cpu.unknown], [[], []]);
    const memory = guidanceFor(diagnose(memorySpike, quiet(), NOW));
    assert.deepEqual(memory.against.map((a) => [a.key, a.limited]), [['heap', true], ['memoryShare', true]]);
    assert.match(memory.steps[0].text, /^In the readings that were kept, the two kiosk servers held only a small part of the PC's memory/);
    assert.match(lastStep(memory).text, /is not ruled out/);
    assert.equal(JSON.stringify(memory).includes('used the rest'), false);
});

test('real findings, no readings kept at all: every cause is not known, with its check, and nothing reads as fine', () => {
    const out = guidanceFor(diagnose(slowDb, { admin: [], kiosk: [] }, NOW));
    assert.deepEqual([out.seen, out.against], [[], []]);
    assert.deepEqual(keysOf(out.unknown), ['restart', 'blocked', 'pool', 'busy', null]);
    for (const u of out.unknown) assert.equal(typeof u.check === 'string' && u.check.length > 20, true);
    assert.equal(out.unknown[4].why.length > 0, true);
    assert.deepEqual(keysOf(out.steps), [null]);
    assert.match(out.steps[0].text, /^The readings cannot say for certain what happened inside the two kiosk servers/);
    // a server whose file could not be read is no different
    const unreadable = guidanceFor(diagnose(slowDb, { admin: null, kiosk: series({ pid: 20 }) }, NOW));
    assert.deepEqual(unreadable.seen, []);
    assert.equal(unreadable.against.every((a) => a.limited), true);
    assert.match(lastStep(unreadable).text, /^The readings cannot say for certain/);
});

test('real findings of a test incident and of a kind that does not use the readings', () => {
    const made = { ...slowDb, fingerprint: 'test:services:database' };
    assert.equal(guidanceFor(diagnose(made, quiet(), NOW), made).state, 'test');
    const disk = { detector: 'disk', kind: 'low', opened_at: OPENED };
    assert.equal(guidanceFor(diagnose(disk, quiet(), NOW), disk).state, 'unused');
});

// the incident file's own code (frontend/admin/js/maintenanceIncidents.js) without the page: miBind() is left out, and
// the escaper is the page's own, from analysis.js
function incidentFilePage(more = {}) {
    const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', name), 'utf8');
    const page = vm.createContext({ console, ...more });
    vm.runInContext(read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0], page, { filename: 'analysis.js' });
    const source = read('maintenanceIncidents.js').split(/\r?\n/).filter((line) => line.trim() !== 'miBind();').join('\n');
    return vm.runInContext(`${source}\n({ miFileGuidance, miFileReads, miFileServers });`, page, { filename: 'maintenanceIncidents.js' });
}
const shown = (guidance) => incidentFilePage().miFileGuidance({ file: { guidance } });
const count = (html, part) => html.split(part).length - 1;
// what is left of the block once the few tags it may use are taken out: any other tag, a button or a link among them, stays
// the fold around the findings only opens and closes them, so its own tags are taken out too
const FOLD_TAGS = /<details class="mt-fold" data-k="null:points">|<summary data-act="fold" data-h="points">|<\/?b>|<\/summary>|<\/details>/g;
const withoutItsTags = (html) => html.replace(FOLD_TAGS, '').replace(/<\/?(div|h5|ul|ol|li|span|small|p)( (class|data-v)="[a-z -]*")*>/g, '');
const FOLD = (says) => `<details class="mt-fold" data-k="null:points"><summary data-act="fold" data-h="points"><b>What the readings point to</b><span>${says}</span></summary>`;
const NOTE = 'This advice follows fixed rules on the findings above. It does not use AI and it starts nothing by itself.';

test('the incident file shows the advice in its four groups, each with its own tag, and the steps as a numbered list', () => {
    const html = shown(guidanceFor(found('requests', { blocked: 'seen', restart: 'not known', pool: 'not seen in the readings kept' })));
    assert.equal(html.startsWith(FOLD('1 confirmed, 3 possible, 1 could not be checked') + '<ul class="mt-inv-list mt-srv-list">'), true, html.slice(0, 220));
    // only the name of a confirmed cause: its sentences are in the findings right above
    assert.equal(html.includes('<li data-v="seen"><span class="mt-inv-here">Confirmed by the readings</span>A server was blocked and could not answer</li>'), true);
    assert.equal(html.includes(FOR), false);
    assert.equal(count(html, '<li><span class="mt-inv-here">Possible, not confirmed</span>'), 3);
    assert.equal(html.includes('<li><span class="mt-inv-here">Possible, not confirmed</span>The database program (MySQL) was slow or not running by itself.'), true);
    assert.equal(html.includes('<li data-v="not-seen-in-the-readings-kept"><span class="mt-inv-here">Not seen in the readings kept</span>Requests waited for a free database connection</li>'), true);
    assert.equal(html.includes('<li data-v="not-seen"><span class="mt-inv-here">Unlikely</span>A server used a full core&#39;s worth of CPU over a reading</li>'), true);
    assert.equal(html.includes('<li data-v="not-known"><span class="mt-inv-here">Could not be checked</span>The readings cannot say whether a server started or restarted.' +
        `<small>To find out: ${LOG}</small></li>`), true);
    // the steps stand below the fold, so they are in sight without opening it
    assert.equal(html.includes('</details><div class="mt-srv mt-guide"><h5>What you can do</h5><ol class="mt-inv-list"><li>A server stopped answering for a moment.'), true);
    assert.equal(count(html, '<ol'), 1);
    assert.equal(html.includes(`</ul><p class="mt-soft mt-inv-note">${NOTE} Confirmed is what the findings above mark as Seen: the readings show it, which is not proof that it caused the incident.</p></details>`), true, html);
    assert.equal(html.endsWith('</ol></div>'), true, html.slice(-200));
    // confirmed first, then possible, then what the readings point away from, then what cannot be told, then the steps
    const places = ['Confirmed by the readings', 'Possible, not confirmed', 'Not seen in the readings kept', 'Unlikely', 'Could not be checked', 'What you can do'].map((part) => html.indexOf(part));
    assert.deepEqual(places, [...places].sort((a, b) => a - b));
    assert.equal(places.includes(-1), false);
});

test('the incident file leaves out a group that has nothing, and only speaks of "confirmed" when something is', () => {
    const cpu = shown(guidanceFor(found('cpu')));
    for (const tag of ['Confirmed', 'Possible, not confirmed', 'Could not be checked', 'Not seen in the readings kept', 'mark as Seen']) assert.equal(cpu.includes(tag), false, tag);
    assert.equal(count(cpu, '<span class="mt-inv-here">Unlikely</span>'), 2);
    assert.equal(count(cpu.slice(cpu.indexOf('<ol')), '<li>'), 2);
    assert.equal(cpu.includes(`<p class="mt-soft mt-inv-note">${NOTE}</p></details>`), true);
    // steps alone, or groups alone, still make a block
    assert.equal(shown({ steps: [{ key: null, text: 'Check the server log.' }] }),
        `<div class="mt-srv mt-guide"><h5>What you can do</h5><ol class="mt-inv-list"><li>Check the server log.</li></ol><p class="mt-soft mt-inv-note">${NOTE}</p></div>`);
    assert.equal(shown({ possible: [{ text: 'Another program.' }] }),
        `${FOLD('1 possible')}<ul class="mt-inv-list mt-srv-list"><li><span class="mt-inv-here">Possible, not confirmed</span>Another program.</li></ul><p class="mt-soft mt-inv-note">${NOTE}</p></details>`);
});

test('a cause the readings show while some of them point away is one line in the incident file, and the readings that point away are still said', () => {
    const line = (v, tag, text) => `<li data-v="${v}"><span class="mt-inv-here">${tag}</span>${text}</li>`;
    const answer = guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { against: [AGAINST] }) : cause(key, 'not seen'))) }));
    // the advice itself still keeps the two apart
    assert.deepEqual([keysOf(answer.seen), answer.against.filter((a) => a.mixed).map((a) => a.key)], [['blocked'], ['blocked']]);
    const mixed = shown(answer);
    assert.equal(mixed.includes(line('seen', 'Confirmed, but some readings speak against it', 'A server was blocked and could not answer')), true, mixed);
    assert.equal(count(mixed, 'A server was blocked and could not answer'), 1);
    assert.equal(mixed.includes('<span class="mt-inv-here">Some readings speak against it</span>'), false);
    assert.equal(mixed.includes('<span class="mt-inv-here">Confirmed by the readings</span>'), false);
    // a cause that is plainly seen keeps the plain tag, next to one that is mixed
    const two = shown({ seen: [{ key: 'blocked', title: 'One' }, { key: 'pool', title: 'Two' }], against: [{ key: 'pool', title: 'Two', limited: true, mixed: true }, { key: 'busy', title: 'Three', limited: false, mixed: false }] });
    assert.equal(two.includes(line('seen', 'Confirmed by the readings', 'One') + line('seen', 'Confirmed, but some readings speak against it', 'Two') + line('not-seen', 'Unlikely', 'Three')), true, two);
    // readings against the same cause that are not marked as mixed do not change what "confirmed" says
    const plainAgainst = shown({ seen: [{ key: 'pool', title: 'Two' }], against: [{ key: 'pool', title: 'Two', limited: true, mixed: false }] });
    assert.equal(plainAgainst.includes(line('seen', 'Confirmed by the readings', 'Two') + line('not-seen-in-the-readings-kept', 'Not seen in the readings kept', 'Two')), true, plainAgainst);
    // mixed readings with no confirmed cause of that key to join keep a line of their own, so they are never lost
    const alone = shown({ seen: [{ key: 'blocked', title: 'One' }], against: [{ key: 'pool', title: 'Two', limited: true, mixed: true }] });
    assert.equal(alone.includes(line('seen', 'Confirmed by the readings', 'One') + line('not-seen-in-the-readings-kept', 'Some readings speak against it', 'Two')), true, alone);
    // a key that is missing, empty or not a word joins nothing
    for (const key of [undefined, null, '', 7, true]) {
        const loose = shown({ seen: [{ key, title: 'One' }], against: [{ key, title: 'Two', limited: true, mixed: true }] });
        assert.equal(loose.includes(line('seen', 'Confirmed by the readings', 'One') + line('not-seen-in-the-readings-kept', 'Some readings speak against it', 'Two')), true, `${JSON.stringify(key)}: ${loose}`);
    }
});

test('the incident file only calls a finding firm when the advice itself says it is: anything else is "not seen in the readings kept"', () => {
    const tagOf = (item) => shown({ against: [{ key: 'pool', title: 'Requests waited', ...item }] }).match(/<li data-v="([a-z-]+)"><span class="mt-inv-here">([^<]+)<\/span>Requests waited<\/li>/).slice(1);
    assert.deepEqual(tagOf({ limited: false }), ['not-seen', 'Unlikely']);
    assert.deepEqual(tagOf({ limited: false, mixed: false }), ['not-seen', 'Unlikely']);
    // no word on it at all is not a firm finding
    assert.deepEqual(tagOf({}), ['not-seen-in-the-readings-kept', 'Not seen in the readings kept']);
    for (const limited of [true, undefined, null, 0, '', 'false', 'no', 1, {}, []]) assert.deepEqual(tagOf({ limited }), ['not-seen-in-the-readings-kept', 'Not seen in the readings kept'], JSON.stringify(limited));
    assert.deepEqual(tagOf({ limited: false, mixed: true }), ['not-seen-in-the-readings-kept', 'Some readings speak against it']);
});

test('the incident file gives each check once: what cannot be told and shares a check is one line, and a check that is also a step is not printed', () => {
    const line = (text, check) => `<li data-v="not-known"><span class="mt-inv-here">Could not be checked</span>${text}${check ? `<small>To find out: ${check}</small>` : ''}</li>`;
    const html = shown({
        unknown: [{ key: 'pool', text: 'One.', check: 'Look here.' }, { key: 'restart', text: 'Two.', check: 'Look there.' }, { key: 'blocked', text: 'Three.', check: 'Look here.' }, { key: null, text: 'Four.' },
            { key: null, text: 'Five.', check: 'Look here, too.' }, { key: 'busy', text: 'Six.', check: 'Do this.' }, { key: null, text: 'Seven.' }, { key: null, text: 'Eight.', check: 'Look there.' }],
        steps: [{ key: null, text: 'Do this.' }]
    });
    // the same check: one line, in the place of the first. A check that only looks alike, and no check at all, stay apart.
    assert.equal(html.includes(line('One. Three.', 'Look here.') + line('Two. Eight.', 'Look there.') + line('Four.') + line('Five.', 'Look here, too.') + line('Six.') + line('Seven.') + '</ul>'), true, html);
    assert.equal(count(html, 'Do this.'), 1);
    assert.equal(count(html, '<small>'), 3);
    // an entry with no text adds no stray space to the line it shares
    const gaps = shown({ unknown: [{ key: null, text: '', check: 'Look here.' }, { key: null, text: 'Two.', check: 'Look here.' }, { key: null, check: 'Look here.' }, { key: null, text: 'Four.', check: 'Look here.' }] });
    assert.equal(gaps.includes(line('Two. Four.', 'Look here.') + '</ul>'), true, gaps);
    // the real advice: with no readings at all, the three causes that share the list of changes are one line, and so are the two that share the server log
    const none = guidanceFor(diagnose(slowDb, { admin: [], kiosk: [] }, NOW));
    assert.deepEqual(none.unknown.map((u) => u.check), [LOG, CHANGES, CHANGES, CHANGES, LOG]);
    const real = shown(none);
    const changes = CHANGES.split('"').join('&quot;');
    assert.deepEqual([count(real, '<li data-v="not-known">'), count(real, '<small>To find out: '), count(real, changes), count(real, LOG)], [2, 2, 1, 1]);
    assert.equal(real.includes('The readings cannot say whether a server was blocked and could not answer. The readings cannot say whether requests had to wait for a free database connection. ' +
        `The readings cannot say whether a server used a full core&#39;s worth of CPU.<small>To find out: ${changes}</small></li>`), true, real);
    // a restart that is seen has the server log as a step, so missing readings beside it do not print it again
    const both = shown(guidanceFor(found('requests', { restart: 'seen' }, { unknown: [HOLE], complete: false })));
    assert.equal(count(both, LOG), 1);
    assert.equal(both.includes(`<li>${LOG}</li>`), true);
    assert.equal(both.includes('Some readings from inside the servers are missing or cannot be used for this time.</li>'), true, both);
});

test('a confirmed cause shows its name only: the sentences behind it stay in the findings above the advice', () => {
    const html = shown({ seen: [{ key: 'blocked', title: 'A server was blocked', evidence: ['The admin server could not answer.', 'Nor could the kiosk server.'] }] });
    assert.equal(html.includes('<li data-v="seen"><span class="mt-inv-here">Confirmed by the readings</span>A server was blocked</li>'), true, html);
    assert.equal(html.includes('could not answer') || html.includes('Nor could') || html.includes('<small>'), false);
    // the advice still carries them as data
    assert.deepEqual(guidanceFor(found('requests', { blocked: 'seen' })).seen[0].evidence, [FOR]);
    const mixedHtml = shown({ seen: [{ key: 'pool', title: 'Two', evidence: ['It waited.'] }], against: [{ key: 'pool', title: 'Two', evidence: ['It did not wait.'], limited: true, mixed: true }, { key: 'busy', title: 'Three', evidence: ['It was idle.'], limited: false }] });
    assert.equal(mixedHtml.includes('It waited') || mixedHtml.includes('It did not wait') || mixedHtml.includes('It was idle') || mixedHtml.includes('<small>'), false, mixedHtml);
});

test('the incident file adds no line under an item that has none: no check, no sentences', () => {
    const line = (v, tag, text) => `<li data-v="${v}"><span class="mt-inv-here">${tag}</span>${text}</li>`;
    // something that cannot be told with no check, or an empty one, gets no "Check:" line
    const told = shown({ unknown: [{ key: null, text: 'One thing.' }, { key: null, text: 'Another thing.', check: '' }, { key: null, text: 'A third thing.', check: null }] });
    assert.equal(told.includes(line('not-known', 'Could not be checked', 'One thing.') + line('not-known', 'Could not be checked', 'Another thing.') + line('not-known', 'Could not be checked', 'A third thing.')), true, told);
    assert.equal(told.includes('Check'), false);
    assert.equal(told.includes('undefined') || told.replace(FOLD_TAGS, '').includes('null'), false);
    // a confirmed cause whose sentences are missing, or are not a list, still shows its name
    const bare = shown({ seen: [{ key: 'blocked', title: 'A server was blocked' }, { key: 'pool', title: 'Requests waited', evidence: 'at noon' }, { key: 'heap', title: 'Close to its limit', evidence: null }] });
    assert.equal(bare.includes(line('seen', 'Confirmed by the readings', 'A server was blocked') + line('seen', 'Confirmed by the readings', 'Requests waited') + line('seen', 'Confirmed by the readings', 'Close to its limit')), true, bare);
    assert.equal(bare.includes('<small>'), false);
});

test('the incident file shows no advice block for a test incident, a kind that does not use the readings, or a file that did not load', () => {
    const { miFileGuidance } = incidentFilePage();
    const real = guidanceFor(found('requests', { blocked: 'seen' }));
    assert.equal(miFileGuidance({ file: { guidance: real } }).includes('What the readings point to'), true);
    assert.equal(miFileGuidance({ file: { guidance: guidanceFor({ used: false, test: true }) } }), '');
    assert.equal(miFileGuidance({ file: { guidance: guidanceFor({ used: false }) } }), '');
    assert.equal(miFileGuidance({ error: true, file: { guidance: real } }), '');
    assert.equal(miFileGuidance({}), '');
    assert.equal(miFileGuidance({ file: {} }), '');
    for (const guidance of [null, undefined, '', 'text', 7, true, {}, [], { seen: 'yes', steps: 'restart' }, { seen: [null, 7, 'x'], steps: [null, { text: '' }, { key: 'blocked' }] }]) {
        assert.equal(miFileGuidance({ file: { guidance } }), '', JSON.stringify(guidance));
    }
});

test('readings that could not be read: the readings part of the incident file says so once, and the advice adds once that it had nothing to use', () => {
    const page = incidentFilePage({ maintenanceVerdict: { when: () => 'then' } });
    const part = (servers, guidance = guidanceFor(servers)) => page.miFileReads({ file: { reading: null, servers, guidance } }, { events: [] });
    // the whole readings part, not only the advice block: the findings above the advice already say "could not be read"
    const whole = part(null);
    assert.equal(count(whole, '<p class="mt-soft">The readings from inside the servers could not be read.</p>'), 1, whole);
    assert.equal(count(whole, 'could not be read'), 1, whole);
    assert.equal(count(whole.toLowerCase(), 'not be read'), 1, whole);
    const html = shown(guidanceFor(null));
    assert.equal(whole.endsWith(`${html}</section>`), true);
    assert.equal(count(html, '<li'), 2);
    assert.equal(html.includes('<li data-v="not-known"><span class="mt-inv-here">Could not be checked</span>This advice had no findings it could use, so it says nothing about what caused this incident. ' +
        'That is not a sign that nothing was wrong.</li>'), true);
    assert.equal(html.includes('<ol class="mt-inv-list"><li>Open this incident file again in a few minutes. If the advice still has no findings to use, check the server log (logs folder) for an error about the readings.</li></ol>'), true);
    // the check is the step, so it is not printed a second time under the line
    assert.equal(html.includes('To find out: ') || html.includes('<small>'), false);
    // whatever stands where the findings should be, each sentence of the advice is in the readings part once
    const throwing = { get used() { throw new Error('broken'); } };
    for (const [servers, guidance] of [[null], [{}], ['text'], [[]], [null, guidanceFor(throwing)], [null, guidanceFor(undefined)]]) {
        const made = part(servers, guidance);
        for (const sentence of ['This advice had no findings it could use, so it says nothing about what caused this incident.', 'That is not a sign that nothing was wrong.',
            'Open this incident file again in a few minutes.', 'If the advice still has no findings to use, check the server log (logs folder) for an error about the readings.']) {
            assert.equal(count(made, sentence), 1, `${JSON.stringify(servers)}: ${count(made, sentence)} times: ${sentence}`);
        }
        assert.equal(count(made, 'could not be read') <= 1, true, JSON.stringify(servers));
    }
});

test('the advice block is only text to read: no button, link or other tag, even when the text holds some', () => {
    const hostile = {
        seen: [{ key: 'blocked', title: '<img src=x onerror=alert(1)>', evidence: ['<script>alert(1)</script>', '"quoted" & \'single\''] }],
        possible: [{ text: '<b>bold</b>' }, { text: '"quoted" & \'single\'' }],
        against: [{ key: 'pool', title: '<a href="/api/admin/maintenance/fix">Run the fix</a>', limited: true }, { key: 'busy', title: '<i>x</i>', mixed: true }, { key: 'restart', title: '<u>x</u>' }],
        unknown: [{ key: null, text: '<button onclick="run()">Restart</button>', check: '<input type="submit">' }, { key: null, text: '<em>again</em>', check: '<input type="submit">' }],
        steps: [{ key: null, text: '<button data-fix="start-kiosk">Approve and start</button>' }]
    };
    const html = shown(hostile);
    assert.equal(/[<>]/.test(withoutItsTags(html)), false, withoutItsTags(html));
    assert.equal(html.includes('&lt;button data-fix=&quot;start-kiosk&quot;&gt;Approve and start&lt;/button&gt;'), true);
    assert.equal(html.includes('&quot;quoted&quot; &amp; &#39;single&#39;'), true);
    // the sentences behind the confirmed cause are not drawn at all, and the one check of the two lines is drawn once
    assert.equal(html.includes('script'), false);
    assert.equal(count(html, '<small>'), 1);
    assert.equal(html.includes('&lt;button onclick=&quot;run()&quot;&gt;Restart&lt;/button&gt; &lt;em&gt;again&lt;/em&gt;<small>To find out: &lt;input type=&quot;submit&quot;&gt;</small>'), true, html);
    // a finding that does not say it is firm is not shown as firm
    assert.equal(html.includes('<li data-v="not-seen-in-the-readings-kept"><span class="mt-inv-here">Not seen in the readings kept</span>&lt;u&gt;x&lt;/u&gt;</li>'), true);
    assert.equal(html.includes('<span class="mt-inv-here">Unlikely</span>'), false);
    // the check itself can fail: a real button in the block is found
    assert.equal(/[<>]/.test(withoutItsTags(html.replace('</ol>', '</ol><button>Run</button>'))), true);
    // and every answer the server can give is shown without one
    for (const out of everyAnswer()) {
        const block = shown(out);
        assert.equal(/[<>]/.test(withoutItsTags(block)), false, block);
        assert.equal(/<(button|a|input|form|select|textarea)\b|onclick|href=/i.test(block), false, block);
    }
});

test('the advice block sits right under the findings from inside the servers, in the readings part of the incident file', () => {
    // the findings above the block print clock times, which another page script words: a fixed word stands in for it here
    const page = incidentFilePage({ maintenanceVerdict: { when: () => 'then' } });
    const servers = found('requests', { blocked: 'seen' });
    const extra = { file: { reading: null, servers, guidance: guidanceFor(servers) } };
    const html = page.miFileReads(extra, { events: [] });
    const [findings, advice] = [page.miFileServers(extra), page.miFileGuidance(extra)];
    assert.equal(findings.includes('A server was blocked and could not answer'), true, findings);
    assert.equal(advice.startsWith(FOLD('1 confirmed, 3 possible')), true, advice.slice(0, 220));
    // the findings come first and the advice follows them with nothing in between, inside the readings part
    assert.equal(html.includes(findings + advice), true);
    assert.equal(html.startsWith('<section') && html.endsWith('</section>'), true);
    assert.equal(count(html, '<section'), 1);
    assert.equal(count(html, 'What the readings point to'), 1);
    // a test incident keeps what the findings say about it and gets no advice block
    const drill = { file: { reading: null, servers: { used: false, test: true }, guidance: guidanceFor({ used: false, test: true }) } };
    const made = page.miFileReads(drill, { events: [] });
    assert.equal(page.miFileServers(drill).includes('test incident'), true);
    assert.equal(made.includes(page.miFileServers(drill)), true);
    assert.equal(made.includes('mt-guide'), false);
});

// what a person reads in a piece of the incident file: the tags and the short labels of the lists taken out, with a bar between the pieces
const plain = (html) => html.replace(/<span class="mt-inv-here">[^<]*<\/span>/g, '|').replace(/<[^>]+>/g, '|')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const sentencesOf = (html) => plain(html).split('|').flatMap((piece) => piece.replace(/^To find out: /, '').split(/(?<=[.?!])\s+/)).map((s) => s.trim()).filter(Boolean);
// findings as serverDiagnosis.js really writes them, for a few kinds of incident
function realFindings() {
    const blocked = quiet();
    blocked.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    const gap = quiet();
    gap.kiosk = gap.kiosk.filter((line) => Date.parse(line.at) < O - 150000 || Date.parse(line.at) > O - 30000);
    return [diagnose(slowDb, blocked, NOW), diagnose(slowDb, quiet(), NOW), diagnose(slowDb, { admin: [], kiosk: [] }, NOW), diagnose(slowDb, gap, NOW),
        diagnose(slowDb, { admin: null, kiosk: series({ pid: 20 }) }, NOW), diagnose(cpuSpike, quiet(), NOW), diagnose(memorySpike, quiet(), NOW)];
}

test('the readings part of the incident file says nothing twice: every sentence of the advice is in it once, and a cause is named once in the advice', () => {
    const page = incidentFilePage({ maintenanceVerdict: { when: () => 'then' } });
    const names = Object.values(TITLES);
    let checked = 0;
    for (const servers of [...everyFinding(), ...realFindings()]) {
        const extra = { file: { reading: null, servers, guidance: guidanceFor(servers) } };
        const [whole, advice] = [plain(page.miFileReads(extra, { events: [] })), page.miFileGuidance(extra)];
        for (const sentence of sentencesOf(advice)) {
            if (names.includes(sentence)) continue;
            assert.equal(count(whole, sentence), 1, `${count(whole, sentence)} times: ${sentence}`);
            checked += 1;
        }
        // the name itself is there twice at the most: once in the list of findings and once in the advice
        for (const name of names) {
            assert.equal(count(plain(advice), name) <= 1, true, `${name} is in the advice ${count(plain(advice), name)} times`);
            assert.equal(count(whole, name) <= 2, true, `${name} is in the readings part ${count(whole, name)} times`);
        }
    }
    // 2129 sentences when this was written: the loop must not pass by checking almost nothing
    assert.equal(checked > 2000, true, String(checked));
});

test('the incident file route adds the advice from the findings it has just read, before it answers', () => {
    const source = fs.readFileSync(path.join(ROOT, 'backend', 'features', 'maintenance', 'routes.js'), 'utf8');
    const from = source.indexOf("router.get('/incident-file/:id'");
    const route = source.slice(from, source.indexOf('router.', from + 10));
    // the advice follows the result the page shows: the saved copy of the readings or the readings still kept (shownFor)
    const [read, saved, add, answer] = ['serverDiagnosis.forIncident(', 'incidentEvidence.forIncident(',
        'file.guidance = staffGuidance.guidanceFor(incidentEvidence.shownFor(file.servers, file.evidence), incident);', 'res.json({ success: true, file })'].map((part) => route.indexOf(part));
    assert.equal(from > 0 && read > 0 && saved > 0, true);
    assert.equal(add > read && add > saved && answer > add, true, JSON.stringify([read, saved, add, answer]));
});
// <Jun Kai end>
