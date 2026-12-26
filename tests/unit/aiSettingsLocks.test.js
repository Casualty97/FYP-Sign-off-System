// Owner: Role 3, Jun Kai.
// Unit tests for the AI Settings page while another program holds one of its two files, ai-settings.json or
// aiops-settings.json, and does not share it. On Windows, where the kiosk runs, a second process really holds the file.
// Elsewhere no program can keep a file from the others, so there reading and replacing it fails in the same way inside this
// test. The real stores on a temp folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-settings-locks-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR }); // before the stores open their files

const settingsFile = require('../../backend/core/settingsFile');
const aiops = require('../../backend/features/aiops/settings');
const { createStore } = require('../../backend/features/aiSettings/store');
const { saveRoute } = require('../../backend/features/aiSettings/saveRoute');

const OWN = 'ai-settings.json';
const SMALL = 'ai-settings-off.json';
const DETECT = aiops.FILE_NAME;
const FEATURES = ['incidentAdvisor', 'reportModels', 'pledgeCheck', 'translate'];
const ALL_ON = { all: true, reportModels: true, pledgeCheck: true, translate: true };
// what the centre saved: none of these is a built in value
const DETECTION = { ...aiops.DEFAULTS, faultEmails: true, keepIncidentsDays: 365, retentionDays: 77, advisor: { ...aiops.DEFAULTS.advisor, enabled: true } };

const put = (name, value) => fs.writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value));
const saved = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
const working = (store) => FEATURES.filter((key) => store.on(key));
let clock = 1e12;
const now = () => clock;
// a server that has just started: it has read neither file yet
function start() {
    Object.assign(settingsFile.open(DETECT).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
    return createStore({ now });
}
function clear() {
    for (const name of fs.readdirSync(DIR)) fs.rmSync(at(name), { recursive: true, force: true });
}
const quiet = (t) => { for (const level of ['error', 'warn', 'log']) t.mock.method(console, level, () => {}); };

const HOLDER = `
const [file, ms] = process.argv.slice(1);
require('fs').openSync(file, 0x10000000); // open it, and share it with nobody
process.stdout.write('held');
if (Number(ms)) setTimeout(() => process.exit(), Number(ms)); else process.stdin.on('end', () => process.exit()).resume();
`;
// gives the function that ends it. ms: it ends by itself after that time
async function hold(t, name, ms = 0) {
    if (process.platform === 'win32') {
        const child = spawn(process.execPath, ['-e', HOLDER, at(name), String(ms)], { stdio: ['pipe', 'pipe', 'inherit'] });
        const gone = new Promise((resolve) => child.on('exit', resolve));
        await new Promise((resolve) => child.stdout.once('data', resolve));
        return async () => { child.stdin.end(); await gone; };
    }
    const end = ms ? Date.now() + ms : Infinity;
    const fails = [['readFileSync', 0], ['renameSync', 1]].map(([call, place]) => {
        const real = fs[call];
        return t.mock.method(fs, call, (...args) => {
            if (args[place] === at(name) && Date.now() < end) throw Object.assign(new Error('EBUSY: resource busy or locked (test)'), { code: 'EBUSY' });
            return real(...args);
        });
    });
    return async () => fails.forEach((fail) => fail.mock.restore());
}
async function whileHeld(t, name, work) {
    const letGo = await hold(t, name);
    // the check stands inside the try: a holder that nobody ends would keep this test file running for ever
    try {
        assert.throws(() => fs.readFileSync(at(name)), { code: 'EBUSY' }, 'the file is really held (on Windows not from Git Bash as administrator: there a held file can be read)');
        await work();
    } finally { await letGo(); }
}

function press(store, body) {
    const rows = [];
    const out = { status: 200, rows };
    const res = { status: (code) => { out.status = code; return res; }, json: (answer) => { out.body = answer; return res; } };
    saveRoute({ aiSettings: store, logAudit: (action, who, type) => rows.push([action, type]) })({ body, session: { user: { username: 'tester' } } }, res);
    return out;
}

test('a switch that is refused because ai-settings.json is held stays as it is saved, in the answer and in both servers', async (t) => {
    quiet(t);
    clear();
    put(OWN, ALL_ON);
    put(DETECT, DETECTION);
    const [admin, kiosk] = [start(), createStore({ now })];
    assert.deepEqual([working(admin), working(kiosk)], [FEATURES, FEATURES]);
    await whileHeld(t, OWN, () => {
        for (const key of ['translate', 'pledgeCheck']) {
            const out = press(admin, { [key]: false });
            assert.deepEqual([out.status, out.body.changed, out.rows], [500, [], []], key);
            assert.match(out.body.error, /^Could not save the AI settings, so nothing was changed\. The AI settings file \(ai-settings\.json\) cannot be opened right now/);
            assert.deepEqual([out.body.settings[key], out.body.settings.all, out.body.unreadable], [true, true, undefined], 'the server knows what is saved, and says so');
            assert.deepEqual([working(admin), working(kiosk)], [FEATURES, FEATURES]);
        }
    });
    assert.deepEqual([working(admin), working(kiosk), saved(OWN)], [FEATURES, FEATURES, ALL_ON]);
});

test('a server that starts while ai-settings.json is held says that it cannot read the switches, and all AI can be switched off', async (t) => {
    quiet(t);
    clear();
    put(OWN, ALL_ON);
    put(DETECT, DETECTION);
    const kiosk = createStore({ now });
    assert.deepEqual(working(kiosk), FEATURES);
    const admin = start();
    await whileHeld(t, OWN, () => {
        const page = admin.status();
        assert.deepEqual([page.settings.all, page.unreadable, page.offAgain, page.held], [false, true, true, undefined]);
        assert.match(page.fileNote, /^The AI settings file \(ai-settings\.json\) cannot be opened right now, so this page cannot show the saved switches\./);
        assert.doesNotMatch(page.fileNote, /new file/, 'nothing is saved over a file that is only held');
        const off = press(admin, { all: false });
        assert.deepEqual([off.status, off.body.held.by, off.body.offAgain, off.body.fileNote, off.rows], [200, 'file', undefined, undefined, [['AI_SETTING_OFF', 'ai_settings:all']]]);
        assert.deepEqual([working(admin), working(kiosk)], [[], []]);
    });
    assert.deepEqual([working(admin), working(kiosk), working(start())], [[], [], []], 'it stays off when the other program lets go');
});

test('while the detection settings file is held, a server that never read it takes no change of the advisor, and all AI off works', async (t) => {
    quiet(t);
    for (const advisor of [true, false]) {
        clear();
        put(OWN, ALL_ON);
        const detection = { ...DETECTION, advisor: { ...DETECTION.advisor, enabled: advisor } };
        put(DETECT, detection);
        const admin = start();
        await whileHeld(t, DETECT, () => {
            for (const value of [false, true]) {
                const out = press(admin, { incidentAdvisor: value });
                assert.deepEqual([out.status, out.body.changed, out.rows], [500, [], []], `saved ${advisor}, asked ${value}`);
                assert.match(out.body.error, /^Could not save the AI settings, so nothing was changed\. The detection settings file \(aiops-settings\.json\) could not be opened just now\..* Try again in a minute\.$/);
            }
            assert.match(admin.status().problem, /^The detection settings file \(aiops-settings\.json\) could not be opened just now\. .* The switch of the Incident advisor is in that file, so it shows off and cannot be changed here until the file can be used\.$/);
            assert.equal(press(admin, { translate: false }).status, 200, 'the other switches do not need that file');
            assert.deepEqual([press(admin, { all: false }).status, working(admin)], [200, []]);
        });
        assert.deepEqual(saved(DETECT), detection);
        assert.equal(admin.saved().incidentAdvisor, advisor, 'the switch is what it was');
        assert.equal(admin.status().problem, undefined);
    }
});

test('all AI does not go on while nobody can know whether the advisor would start with it', async (t) => {
    quiet(t);
    clear();
    put(OWN, { ...ALL_ON, all: false });
    put(DETECT, DETECTION);
    const admin = start();
    await whileHeld(t, DETECT, () => {
        const out = press(admin, { all: true });
        assert.deepEqual([out.status, out.body.changed, out.rows, working(admin)], [500, [], [], []]);
        assert.match(out.body.error, /so nothing was changed\. The detection settings file \(aiops-settings\.json\) cannot be opened right now, so the server cannot see whether the Incident advisor is switched on\. Try again in a minute\.$/);
        for (const value of [false, true]) assert.equal(press(admin, { translate: value }).status, 200, 'no feature starts with this switch');
    });
    assert.deepEqual([saved(OWN).all, working(admin)], [false, []]);
    assert.deepEqual([press(admin, { all: true }).status, working(admin)], [200, FEATURES]);
    // a server that read the file before knows it
    press(admin, { all: false });
    await whileHeld(t, DETECT, () => assert.deepEqual([press(admin, { all: true }).status, working(admin)], [200, FEATURES]));
});

test('a detection settings file that is held for a moment during a save never gets built in settings', async (t) => {
    quiet(t);
    for (const ms of [1, 25, 60, 150]) {
        for (const [own, body] of [[ALL_ON, { incidentAdvisor: false }], [{ ...ALL_ON, all: false }, { all: true, incidentAdvisor: false }], [null, { incidentAdvisor: true }]]) {
            clear();
            if (own) put(OWN, own);
            put(DETECT, DETECTION);
            const admin = start();
            const letGo = await hold(t, DETECT, ms);
            const { status } = press(admin, body);
            await letGo();
            const { advisor, ...rest } = saved(DETECT);
            const { advisor: before, ...others } = DETECTION;
            const where = `${ms} ms, ${JSON.stringify(body)}`;
            assert.deepEqual([rest, advisor.model], [others, before.model], where);
            if (own) assert.equal(advisor.enabled, status === 200 ? body.incidentAdvisor : true, `${where}: the answer ${status} is true`);
        }
    }
});

test('a detection settings file that can be opened again in the middle of a save never makes an answer untrue', (t) => {
    quiet(t);
    const real = fs.readFileSync;
    for (const body of [{ incidentAdvisor: false }, { incidentAdvisor: true }, { all: true, incidentAdvisor: false }]) {
        for (let fails = 0; fails < 10; fails++) {
            clear();
            put(OWN, { ...ALL_ON, all: !body.all });
            put(DETECT, DETECTION);
            const admin = start();
            let left = fails; // so many readings of the file fail, and the next one works
            const held = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
                if (file === at(DETECT) && left-- > 0) throw Object.assign(new Error('EBUSY (test)'), { code: 'EBUSY' });
                return real(file, ...rest);
            });
            const { status, rows } = press(admin, body);
            held.mock.restore();
            const enabled = status === 200 ? body.incidentAdvisor : true;
            const where = `${fails} fail, ${JSON.stringify(body)}, ${status}`;
            assert.deepEqual(saved(DETECT), { ...DETECTION, advisor: { ...DETECTION.advisor, enabled } }, where);
            assert.deepEqual(rows.filter(([, type]) => type.endsWith('incidentAdvisor')), enabled ? [] : [['AI_SETTING_OFF', 'ai_settings:incidentAdvisor']], where);
        }
    }
});

test('a PC without ai-settings.json gets it only once the detection settings can be read, and they stay as they were', async (t) => {
    quiet(t);
    clear();
    put(DETECT, DETECTION);
    const admin = start();
    await whileHeld(t, DETECT, () => {
        assert.deepEqual([working(admin), fs.existsSync(at(OWN))], [[], false]);
        const off = press(admin, { all: false });
        assert.deepEqual([off.status, off.body.held.by, fs.existsSync(at(OWN))], [200, 'file', false]);
        assert.match(off.body.held.text, /^Every AI feature is off, and stays off after a restart: there is no AI settings file .*the detection settings file \(aiops-settings\.json\)/);
        assert.doesNotMatch(off.body.held.text, /free space|ai-settings\.json\./, 'it names the file that is in the way');
    });
    clock += 60000;
    assert.deepEqual([working(admin), saved(OWN).all, fs.existsSync(at(SMALL))], [[], false, true]);
    assert.deepEqual(saved(DETECT), { ...DETECTION, localAi: true, advisor: { ...DETECTION.advisor, enabled: false } });
    assert.equal(admin.status().held, undefined, 'the settings file says off itself now');
});
// <Jun Kai end>
