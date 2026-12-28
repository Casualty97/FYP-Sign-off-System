// Owner: Role 3, Jun Kai.
// Unit tests for the step-by-step help on the incident panel (backend/features/aiops/playbooks.js) and the busiest
// programmes list (processes.js) that one of its steps shows. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const playbooks = require('../../backend/features/aiops/playbooks');
const advisor = require('../../backend/features/aiops/advisor');
const processes = require('../../backend/features/aiops/processes');

const incident = (detector, kind, subject = null, evidence = {}) => ({ detector, kind, subject, evidence });
const CLIMB = { shape: 'climb', hours: 12 }; // a rise that goes on: only then the restart and the archive fit
const texts = (steps) => steps.map((s) => s.text).join('\n');

test('each detector only shows help that fits it; anything else from the advisor falls back to the default', () => {
    assert.deepEqual(playbooks.allowedFor(incident('spike', 'high', 'cpu')), ['close-heavy-apps', 'none']);
    assert.deepEqual(playbooks.allowedFor(incident('drift', 'rising', 'disk', CLIMB)), ['run-archive-now', 'free-disk-space']);
    assert.deepEqual(playbooks.allowedFor(incident('services', 'down', 'database')), ['check-mysql']);
    assert.equal(playbooks.chooseAction(incident('disk', 'filling'), { action: 'restart-kiosk-server' }), 'free-disk-space');
    assert.equal(playbooks.chooseAction(incident('disk', 'filling'), { action: 'run-archive-now' }), 'run-archive-now');
    assert.equal(playbooks.chooseAction(incident('tablets', 'offline', 't1'), null), 'check-tablet');
    assert.equal(playbooks.chooseAction(incident('test', 'sample'), { action: 'check-mysql' }), 'none');
});

test('a CPU spike says how to open Task Manager and leaves room for the busiest programmes', () => {
    const help = playbooks.helpFor(incident('spike', 'high', 'cpu'), { action: 'close-heavy-apps' });
    assert.equal(help.fix, null);
    assert.equal(help.fallback, null);
    assert.match(help.steps[0].text, /\[\[Ctrl\]\] \+ \[\[Shift\]\] \+ \[\[Esc\]\]/);
    assert.match(texts(help.steps), /\*\*CPU\*\* column/);
    const live = help.steps.find((s) => s.live);
    assert.equal(live.live, 'cpu');
    assert.match(live.text, /\{busiest\}/);
    const careful = help.steps.find((s) => /Do not end a programme you do not recognise/.test(s.text));
    assert.match(careful.text, /Leave \*\*Node\.js\*\*, \*\*MySQL\*\* and \*\*Ollama\*\* running/, 'the warning sits in its own step, so it stays when the live step is left out');
    assert.equal(careful.live, undefined);
});

test('with the Local AI models switch off the steps no longer say to keep Ollama running', () => {
    const endTask = (help) => help.steps.find((s) => /Do not end a programme you do not recognise/.test(s.text)).text;
    const off = playbooks.helpFor(incident('spike', 'high', 'cpu'), null, { localAi: false });
    assert.match(endTask(off), /Leave \*\*Node\.js\*\* and \*\*MySQL\*\* running: the kiosk runs on Node\.js, with MySQL as its database\./);
    assert.doesNotMatch(endTask(off), /Ollama/);
    const creep = playbooks.helpFor(incident('drift', 'rising', 'memory', CLIMB), { action: 'restart-kiosk-server' }, { localAi: false });
    assert.doesNotMatch(texts(creep.steps), /Ollama/);
    assert.match(texts(playbooks.helpFor(incident('drift', 'rising', 'memory', CLIMB), { action: 'restart-kiosk-server' }).steps), /\*\*MySQL\*\* and \*\*Ollama\*\* running/, 'on by default');
});

test('memory and GPU get their own column; the GPU has no live list', () => {
    const memory = playbooks.helpFor(incident('spike', 'high', 'memory'), null);
    assert.equal(memory.steps.find((s) => s.live).live, 'memory');
    const gpu = playbooks.helpFor(incident('spike', 'high', 'gpu'), null);
    assert.match(texts(gpu.steps), /\*\*GPU\*\* column/);
    assert.equal(gpu.steps.some((s) => s.live), false);
    const creep = playbooks.helpFor(incident('drift', 'rising', 'memory', CLIMB), { action: 'restart-kiosk-server' });
    assert.equal(creep.steps.find((s) => s.live).live, 'memory');
    assert.match(texts(creep.steps), /Restart application/);
});

test('a kiosk that is down leads with the fix when one is on offer, and the log steps come after', () => {
    const down = incident('services', 'down', 'kiosk');
    const withFix = playbooks.helpFor(down, null, { fixKey: 'start-kiosk' });
    assert.equal(withFix.fix, 'start-kiosk');
    assert.deepEqual(withFix.steps, []);
    assert.equal(withFix.fallback.title, 'If it does not come back');
    assert.match(texts(withFix.fallback.steps), /app-events-kiosk\.jsonl/);

    const noFix = playbooks.helpFor(down, null, { fixKey: null });
    assert.equal(noFix.fix, null);
    assert.match(texts(noFix.steps), /\*\*Start kiosk\*\*/);
    assert.match(texts(noFix.fallback.steps), /app-events-kiosk\.jsonl/);

    const fixesOff = playbooks.helpFor(down, null, { fixKey: 'start-kiosk', fixesOn: false });
    assert.equal(fixesOff.fix, null);
});

test('the steps name the real things: the tablet, the log file, MySQL', () => {
    assert.match(texts(playbooks.helpFor(incident('tablets', 'offline', 't1', { name: 'Entrance' }), null).steps), /tablet \*\*Entrance\*\*/);
    assert.match(texts(playbooks.helpFor(incident('tablets', 'all-offline'), null).steps), /Wi-Fi router/);
    assert.match(texts(playbooks.helpFor(incident('logs', 'burst', null, { process: 'kiosk' }), null).steps), /app-events-kiosk\.jsonl/);
    assert.match(texts(playbooks.helpFor(incident('logs', 'burst', null, { process: 'server' }), null).steps), /app-events-server\.jsonl/);
    // no lookup in a test, so both service names are given, each with where it is used
    assert.match(texts(playbooks.helpFor(incident('services', 'down', 'database'), null).steps), /RP Xperience Centre Kiosk database \(RPXKioskMySQL\) on an installed kiosk, MySQL84 on a development PC/);
    assert.match(texts(playbooks.helpFor(incident('services', 'slow', 'database'), null).steps), /mysqld/);
});

// every incident kind the help knows, for the checks that go through all of them
const ALL_CASES = [
    incident('spike', 'high', 'cpu'), incident('spike', 'high', 'memory'), incident('spike', 'high', 'gpu'), incident('timeOfDay', 'high', 'cpu'),
    incident('drift', 'rising', 'memory'), incident('drift', 'rising', 'disk'), incident('disk', 'filling'), incident('disk', 'full'),
    incident('services', 'down', 'kiosk'), incident('services', 'down', 'database'), incident('services', 'slow', 'database'),
    incident('services', 'down', 'email'), incident('services', 'down', 'other'), incident('tablets', 'offline', 't1'),
    incident('tablets', 'all-offline'), incident('logs', 'burst'), incident('logs', 'new'), incident('test', 'sample'),
    incident('drift', 'rising', 'memory', CLIMB), incident('drift', 'rising', 'disk', CLIMB), incident('drift', 'rising', 'disk', { shape: 'step', riseFrom: '08:10', riseTo: '08:30 on 16 Dec' }),
    ...['start', 'db', 'questions', 'save', 'other'].flatMap((step) => ['down', 'warn'].map((state) => incident('path', 'fault', step, { state })))
];
test('the steps send nobody to the wrong server, the wrong log file or a cause that was not measured', () => {
    // the tablets use the main server, never the kiosk server
    assert.doesNotMatch(texts(playbooks.helpFor(incident('tablets', 'all-offline'), null).steps), /Kiosk server|Operating Hours/);
    // a burst counts the errors of both servers together
    assert.match(texts(playbooks.helpFor(incident('logs', 'burst', null, { value: 40 }), null).steps), /app-events-server\.jsonl\*\*, and then \*\*app-events-kiosk\.jsonl/);
    for (const one of [incident('disk', 'full'), incident('disk', 'filling'), incident('drift', 'rising', 'disk', CLIMB)]) {
        for (const action of playbooks.allowedFor(one)) {
            const all = texts(playbooks.helpFor(one, { action }).steps);
            assert.doesNotMatch(all, /most space/);
            if (/Archive/.test(all)) assert.match(all, /only when its folder is on another drive[^]*ask the team first/);
        }
    }
    // a start can fail although the server answers: then only its data does not load
    const after = playbooks.helpFor(incident('services', 'down', 'kiosk'), null, { fixKey: 'start-kiosk' }).fallback.steps;
    assert.doesNotMatch(texts(after), /why the kiosk server stopped|until the kiosk answers/);
    assert.ok(after.filter((s) => !s.team).every((s) => !/jsonl|Notepad/.test(s.text)) && after.some((s) => s.team && /jsonl/.test(s.text)));
});

test('a burst has the step of the part its errors come from, and the log files are only for the technical team', () => {
    const help = (burst, advice = null) => playbooks.helpFor(incident('logs', 'burst'), advice, { burst }).steps, main = (text, more) => ({ row: 7, step: { text, ...more } });
    assert.deepEqual(help(main('Look.', { admin: true, after: { text: 'Then send it.' } }), { action: 'check-mysql' }).map((s) => s.text), ['Look. (System Admin only)', 'Then send it.'], 'no advice changes the step');
    assert.match(texts(help(main('', { steps: 'disk' }))), /Empty the Recycle Bin.*the drive the kiosk is on.*Archive/s);
    assert.match(texts(help(main('', { steps: 'drive' }))), /^(?!.*(?:Archive|the kiosk is on)).*look for a drive that is nearly full.*choose that drive/s, 'another drive can be the full one');
    assert.match(texts(help({ ...main('', { steps: 'mail' }), found: '3 of 4 errors are about the email: Cannot reach the mail server.' })), /Leave the password as it is/);
    const [first, ...files] = help({ ...main('Give the lines.'), row: 12 });
    assert.deepEqual([first.text, files.length, files.every((s) => s.team)], ['Give the lines.', 4, true]);
    assert.deepEqual([help({ row: null, step: null }), texts(playbooks.helpFor(incident('logs', 'burst', null, { test: true }), null).steps)], [[], 'This is a test, so there is no error to look for. For a real one the part that fails and one next step stand here.']);
});

const everyStep = () => ALL_CASES.flatMap((one) => [true, false].flatMap((localAi) => playbooks.allowedFor(one).flatMap((action) => {
    const help = playbooks.helpFor(one, { action }, { localAi });
    return help.steps.concat(help.fallback ? help.fallback.steps : []).map((s) => s.text);
})));

test('no step and no advice says that a sign off works: the newest ones of visitors can fail while the check passes', () => {
    const wall = playbooks.helpFor(incident('path', 'fault', 'wall', { state: 'silent' }), null).steps.map((s) => s.text), advice = ALL_CASES.map((one) => advisor.ruleAdvice(one).summary);
    assert.ok(wall.length > 3 && advice.every(Boolean));
    for (const text of [...everyStep(), ...wall, ...advice]) assert.doesNotMatch(text, /sign off as usual|can (still )?sign off|sign offs? .*\bworks?\b/i, text);
    // "can go on" only after a sign off that somebody did just then
    for (const text of [...everyStep(), ...wall].filter((one) => /can go on/.test(one))) assert.match(text, /^Do one sign off on a tablet yourself .*If it ends with the thank you page/, text);
});

test('no step tells staff to end a programme in Task Manager: the busy one may be a backup, an export or the kiosk itself', () => {
    // the adviser's steps are what the model reads and repeats in its own words, so they may not even mention closing
    for (const text of Object.values(advisor.ACTIONS)) assert.doesNotMatch(text, /\b(?:clos|end|kill|quit|terminat|stop)(?:e|ing|ed)?\b/i, text);
    for (const text of everyStep().concat(Object.values(advisor.ACTIONS))) {
        assert.doesNotMatch(text, /End task|End process|\bkill\b/i, text);
        assert.doesNotMatch(text, /programme you do not need and choose/i, text);
    }
    const careful = texts(playbooks.helpFor(incident('spike', 'high', 'cpu'), null).steps);
    assert.match(careful, /Do not end a programme you do not recognise\. A programme you know is not needed, for example a game or a video left open, can be closed the normal way\. For anything else, ask IT\./);
    const creep = texts(playbooks.helpFor(incident('drift', 'rising', 'memory', CLIMB), { action: 'restart-kiosk-server' }).steps);
    assert.match(creep, /If another programme keeps growing, do not end it unless you know it is not needed/);
    assert.match(creep, /Leave \*\*Node\.js\*\*, \*\*MySQL\*\* and \*\*Ollama\*\* running\./);
    assert.match(texts(playbooks.helpFor(incident('drift', 'rising', 'memory', CLIMB), null, { localAi: false }).steps), /Leave \*\*Node\.js\*\* and \*\*MySQL\*\* running\./);
    assert.match(creep, /ask IT/);
    // Task Manager cannot tell which Node.js is the kiosk, so the restart step needs the list's own check by process id
    assert.doesNotMatch(creep, /If \*\*Node\.js\*\* is at the top/);
    assert.match(creep, /If the busiest list names \*\*Node\.js \(the kiosk\)\*\* at the top/);
    const slow = texts(playbooks.helpFor(incident('services', 'slow', 'database'), null).steps);
    assert.match(slow, /A programme using the disk heavily may be a backup, an export or an archive run, so do not end it\./);
    assert.match(slow, /\*\*Visitor Data Archive\*\*/);
    assert.match(slow, /ask IT for the backup times/);
});

test('a wall page that stopped has its own steps, and nothing in them is about visitors who wait', () => {
    const { steps } = playbooks.helpFor({ detector: 'path', kind: 'fault', subject: 'wall', evidence: { step: 'wall', state: 'silent', summary: 'x' } }, null);
    assert.equal(steps[0].means, true);
    assert.match(steps[0].text, /^The page on the wall does not load its leaves/);
    assert.equal(steps.filter((s) => !s.means && !s.team).length, 3);
    assert.ok(steps.some((s) => s.text.includes('localhost:3003/tree')));
    assert.ok(!steps.some((s) => s.tell), 'nobody waits for the wall');
});

test('every step of every help is well formed: text, even bold marks, closed keys, no unknown placeholders', () => {
    for (const one of ALL_CASES) {
        for (const action of playbooks.allowedFor(one)) {
            const help = playbooks.helpFor(one, { action });
            const all = help.steps.concat(help.fallback ? help.fallback.steps : []);
            assert.ok(all.length > 0, `${one.detector}/${action} has steps`);
            for (const s of all) {
                assert.ok(typeof s.text === 'string' && s.text.trim(), 'a step has text');
                assert.equal((s.text.match(/\*\*/g) || []).length % 2, 0, `bold marks pair up: ${s.text}`);
                assert.equal((s.text.match(/\[\[/g) || []).length, (s.text.match(/\]\]/g) || []).length, `keys close: ${s.text}`);
                assert.equal(s.text.replace('{busiest}', '').includes('{'), false, `no unknown placeholder: ${s.text}`);
                if (s.text.includes('{busiest}')) assert.ok(['cpu', 'memory'].includes(s.live), 'a live step says which list it needs');
            }
        }
    }
});

test('the busiest programmes: grouped, named plainly, the kiosk\'s own marked keep, the idle counters never listed', () => {
    const rows = [
        { name: '_Total', cpu: 800, memoryBytes: 0 }, { name: 'Idle', cpu: 500, memoryBytes: 0 },
        { name: 'node', cpu: 300, memoryBytes: 900 * 1024 * 1024 }, { name: 'node#1', cpu: 100, memoryBytes: 0 },
        { name: 'chrome', cpu: 200, memoryBytes: 600 * 1024 * 1024 }, { name: 'chrome#1', cpu: 120, memoryBytes: 400 * 1024 * 1024 },
        { name: 'Teams', cpu: 80, memoryBytes: 700 * 1024 * 1024 }, { name: 'mysqld', cpu: 40, memoryBytes: 300 * 1024 * 1024 },
        { name: 'notepad', cpu: 2, memoryBytes: 20 * 1024 * 1024 }, { name: 'svchost#3', cpu: 1, memoryBytes: 30 * 1024 * 1024 }
    ];
    const cpu = processes.summarise(rows, 'cpu', 8);
    assert.deepEqual(cpu.map((p) => p.name), ['Node.js', 'Google Chrome', 'Microsoft Teams'], 'percent of the whole PC, busiest first, at most 3');
    assert.equal(cpu[0].cpu, 50, '(300 + 100) / 8 cores');
    // with no process ids to compare, the name alone does not make Node.js the kiosk
    assert.equal(cpu[0].keep, undefined, 'no pids known, so no claim that it is the kiosk');
    assert.equal(cpu[1].cpu, 40);
    assert.equal(cpu[1].keep, undefined);
    const memory = processes.summarise(rows, 'memory', 8);
    assert.deepEqual(memory.map((p) => p.name), ['Google Chrome', 'Node.js', 'Microsoft Teams']);
    assert.equal(memory[0].memoryMb, 1000);
    const ollama = processes.summarise([{ name: 'ollama', cpu: 0, memoryBytes: 200 * 1024 * 1024 }, { name: 'ollama_llama_server', cpu: 0, memoryBytes: 1800 * 1024 * 1024 }, { name: 'mysqld', cpu: 0, memoryBytes: 400 * 1024 * 1024 }], 'memory', 8);
    assert.deepEqual(ollama, [{ name: 'Ollama', cpu: 0, memoryMb: 2000, keep: 'the local AI' }, { name: 'MySQL', cpu: 0, memoryMb: 400, keep: "the kiosk's database" }], 'Ollama and its runner are one programme');
    assert.deepEqual(processes.withoutAiKeep(ollama), [{ name: 'Ollama', cpu: 0, memoryMb: 2000 }, { name: 'MySQL', cpu: 0, memoryMb: 400, keep: "the kiosk's database" }], 'Local AI models off: Ollama is a programme like any other');
    assert.deepEqual(processes.summarise([{ name: 'notepad', cpu: 4, memoryBytes: 10 }], 'cpu', 8), [], 'under 1 % is left out');
    assert.deepEqual(processes.summarise(null, 'cpu', 8), []);
    const windows = processes.summarise([{ name: 'svchost#4', cpu: 300, memoryBytes: 0 }, { name: 'WmiPrvSE', cpu: 200, memoryBytes: 0 }, { name: 'powershell', cpu: 150, memoryBytes: 0 }, { name: 'MsMpEng', cpu: 120, memoryBytes: 0 }, { name: 'zoom', cpu: 80, memoryBytes: 0 }], 'cpu', 8);
    assert.deepEqual(windows.map((p) => p.name), ['Zoom'], "Windows' own processes, the antivirus and this reading's own PowerShell are never listed");
    assert.equal(processes.friendly('msedge.exe'), 'Microsoft Edge');
    assert.equal(processes.friendly('SomeTool#2'), 'SomeTool');
});

test('what staff say to visitors fits the three errors a tablet can show', () => {
    const routes = require('fs').readFileSync(require.resolve('../../backend/features/feedback/routes.js'), 'utf8');
    for (const said of ['could not be submitted. Please try again.', 'is saved, so please do not send it again.', 'could not check whether your feedback was saved.']) assert.ok(routes.includes(said), said);
    for (const step of ['db', 'save']) {
        const steps = playbooks.helpFor(incident('path', 'down', step)).steps;
        assert.match(steps.find((s) => s.tell).text, /do what it says\. Only when it says \*\*Please try again\*\*/, step);
        assert.match(steps.find((s) => !s.means && !s.tell).text, /\*\*could not check\*\* the save, search the name of the visitor in \*\*Feedback\*\*/, step);
    }
    assert.match(playbooks.helpFor(incident('path', 'down', 'questions')).steps.find((s) => s.tell).text, /shows an error, do what it says/);
});

test('top() reads through the given reader and never throws on an empty answer', async () => {
    const list = await processes.top('memory', { reader: async () => [{ name: 'Code', cpu: 0, memoryBytes: 2048 * 1024 * 1024 }] });
    assert.deepEqual(list, [{ name: 'Visual Studio Code', cpu: 0, memoryMb: 2048 }]);
    assert.deepEqual(await processes.top('cpu', { reader: async () => [] }), []);
});
// <Jun Kai end>
