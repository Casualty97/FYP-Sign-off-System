// Owner: Role 3, Jun Kai.
// Unit tests for what the last email about a fault says (backend/features/aiops/faultMail.js). One kiosk is played
// minute by minute with the real incident engine, the real detectors, the real fixer and the real checks after a fix,
// over the memory store and a fake clock, so the events have the exact shapes the app writes. The kiosk start, its
// answers and the mail service are fakes: nothing is started and no email leaves the PC.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const fixes = require('../../backend/features/aiops/fixes');
const verifyFix = require('../../backend/features/aiops/verifyFix');
const { createFaultMail, endingOf } = require('../../backend/features/aiops/faultMail');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const MINUTE = 60 * 1000;
const START = Date.parse('2026-12-23T01:00:00.000Z'); // 9:00 am in Singapore
const iso = (t) => new Date(t).toISOString();
const at = (minute) => iso(START + minute * MINUTE);
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };

// w.up: whether the kiosk server answers. pathDown: a visitor path step that fails. dieAtProbe: the kiosk server is gone
// at that check of a fix. quiet: closed hours. lose: a write to the timeline that fails. mode: ask, delayed or auto
function kiosk({ mode = 'ask', automation = 'on', conf = {} } = {}) {
    const w = { t: START, up: true, pathDown: null, pathState: 'down', runs: [], pathRuns: [], sent: [], probes: 0, dieAtProbe: null, wallOk: true, start: null, off: [], minute: 0, quiet: false, mailReady: true, lose: () => false };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'faultwords-'));
    const plain = incidents.memoryStore();
    const store = { ...plain, addEvent: async (id, type, detail, when) => { if (w.lose(type, detail)) throw new Error('Connection lost'); return plain.addEvent(id, type, detail, when); } };
    const now = () => new Date(w.t);
    const current = () => ({
        ...settings.DEFAULTS, faultEmails: true, fixes: { 'start-kiosk': mode }, ...conf,
        detectors: Object.fromEntries(settings.DETECTORS.map((d) => [d.key, { enabled: ['services', 'path'].includes(d.key) && !w.off.includes(d.key), sensitivity: 3 }]))
    });
    const engine = incidents.createEngine({
        store, now, settings: current,
        load: async () => ({ now: w.t, quiet: w.quiet, health: { runs: w.runs, everySeconds: 300 }, path: { runs: w.pathRuns, intervalSeconds: 300, lastRunAt: w.pathRuns.length ? w.pathRuns[w.pathRuns.length - 1].at : null } })
    });
    const step = (ok) => ({ state: ok ? 'ok' : 'down', ms: 5, summary: '' });
    const verifier = verifyFix.createVerifier({
        now: () => w.t,
        wait: async (ms) => { w.t += ms; },
        probe: async () => {
            w.probes++;
            if (w.dieAtProbe && w.probes >= w.dieAtProbe) w.up = false;
            return { at: iso(w.t), steps: w.up ? { status: step(true), page: step(w.wallOk), settings: step(true), leaves: step(true), tree: step(true) } : { status: step(false) } };
        }
    });
    let last = 0;
    const fixer = fixes.createFixer({
        store, now, settings: current,
        actions: { 'start-kiosk': async () => { w.t += 5000; if (w.start) return w.start(); w.up = true; return { success: true, message: 'Server started successfully' }; } },
        stillNeeded: { 'start-kiosk': async () => !w.up },
        lastAttempt: () => last,
        noteAttempt: (when) => { last = when; },
        automation: () => automation,
        verifiers: { 'start-kiosk': verifier }
    });
    const mail = createFaultMail({
        store, now, settings: current,
        stateFile: () => path.join(folder, 'fault-mail.json'), recipientsFile: () => path.join(folder, 'fault-mail-recipients.json'),
        recipients: async () => ['a@example.com'], ready: async () => w.mailReady,
        // the newest round with the kiosk server in it, and the runs of the visitor path check, as the app hands them in
        health: () => ({ latest: (key) => { const run = w.runs[w.runs.length - 1]; const found = run && run.results.find((r) => r.key === key); return found ? { ...found, at: iso(run.at) } : null; }, maxAgeMs: () => 11 * MINUTE }),
        pathRuns: () => ({ runs: w.pathRuns, intervalSeconds: 300 }),
        send: async (message) => { w.sent.push(message); return { success: true }; }, linkBase: () => ''
    });
    // one minute of the server: a health check and a path check every 5 minutes, then the check of the detection, the
    // fixes and the emails, in the order engine.js runs them
    async function minute() {
        w.t = START + (w.minute++) * MINUTE;
        if ((w.minute - 1) % 5 === 0) {
            w.runs.push({ at: w.t, results: [{ key: 'kiosk', status: w.up ? 'ok' : 'down', summary: w.up ? 'Reachable' : 'Not reachable' }, { key: 'database', status: 'ok', latencyMs: 2 }] });
            w.pathRuns.push({ at: iso(w.t), steps: ['start', 'db', 'questions', 'save'].map((key) => ({ key, state: key === w.pathDown ? w.pathState : 'ok', summary: key === w.pathDown && w.pathState === 'warn' ? 'The feedback form has no questions to show' : '' })) });
        }
        w.t += 1000;
        await engine.tick().catch((error) => { if (error.message !== 'Connection lost') throw error; });
        await fixer.sweep();
        await flush();
        await mail.sweep();
    }
    const k = {
        w, store, engine,
        run: async (minutes) => { for (let i = 0; i < minutes; i++) await minute(); },
        row: async () => (await store.list({ status: 'all', limit: 50 }))[0],
        // the kiosk server goes down and its incident opens at 9:10 am (2 health checks in a row, 5 minutes apart)
        async down() {
            await k.run(3);
            w.up = false;
            await k.run(8);
            assert.deepEqual([(await k.row()).fingerprint, k.mails('Fault').length], ['services:down:kiosk', 1]);
            return (await k.row()).id;
        },
        approve: async (id) => { await fixer.run(id, 'start-kiosk', 'jane'); await flush(); },
        mails: (word) => w.sent.filter((m) => m.subject.startsWith(word)),
        checked: async (id) => (await store.events(id)).filter((e) => e.type.startsWith('fix-')).map((e) => [e.type, e.detail.ok]),
        // the last email that says an incident closed: its first word, the line with the times and the story
        said() {
            const mail = w.sent.filter((m) => /^(Fixed|Closed):/.test(m.subject)).pop();
            assert.ok(mail, 'a closing email went out');
            const lines = mail.text.split('\n\n').slice(0, -1);
            assert.match(lines[0], /: the incident is closed\.$/);
            assert.doesNotMatch(mail.text, /jane|omar/, 'no login name in an email');
            if (mail.subject.startsWith('Fixed')) assert.doesNotMatch(mail.text, /The app (cannot say|does not know)/, 'the subject and the text agree');
            const times = (line) => /^It (was found|came back|closed and came back) /.test(line);
            return { subject: mail.subject.split(':')[0], times: lines.slice(1).filter(times), story: lines.slice(1).filter((line) => !times(line)) };
        }
    };
    return k;
}
// a write that fails is logged by the fixer; a test has no use for it
const quietly = async (job) => { const keep = console.warn; console.warn = () => {}; try { return await job(); } finally { console.warn = keep; } };

const FIX = 'the fix "Start the kiosk server"';
const AUTO = `At 9:10 am the app ran ${FIX} by itself`;
const JANE = `At 9:10 am an admin approved ${FIX}`;
const PASSED = ', and the checks right after it found the kiosk server working.';
const FAILED = ', but the checks right after it failed: the kiosk server did not answer every time.';
const UNKNOWN = 'The app does not know whether somebody did something on the PC. Please check that the kiosk works.';
const CANNOT = ` The app cannot say that the fix ended the fault. ${UNKNOWN}`;
const NOBODY_KNOWS = `The app cannot say what ended the fault. ${UNKNOWN}`;
const NONE = `No fix was run from this incident. ${NOBODY_KNOWS}`;
const LOST = (closed) => `The incident closed at ${closed}. Why it closed is not recorded. The app cannot say what ended the fault. Please check that the kiosk works.`;
const quiet = (seen, span) => `The alarm was last on at ${seen}. It stayed quiet after that, so the incident closed by itself${span ? `, ${span} after the fix ran` : ''}.`;

// [what happens, the kiosk, how it is played, the first word of the subject, what the email says]
const ENDINGS = [
    ['a fix the app started whose checks passed', { mode: 'auto' }, async (k) => { await k.down(); await k.run(30); }, 'Fixed', [`${AUTO}${PASSED}`, quiet('9:14 am', '14 minutes')]],
    ['a fix an admin approved', {}, async (k) => { await k.approve(await k.down()); await k.run(30); }, 'Fixed', [`${JANE}${PASSED}`, quiet('9:14 am', '14 minutes')]],
    ['a longer quiet time in the settings gives the fix longer', { mode: 'auto', conf: { clearAfterMinutes: 30 } }, async (k) => { await k.down(); await k.run(50); }, 'Fixed', [`${AUTO}${PASSED}`, quiet('9:14 am', '34 minutes')]],
    ['a fix whose checks failed, then somebody starts it on the PC', { mode: 'auto' }, async (k) => {
        k.w.dieAtProbe = 3; // one check before the start, then one good round, then the kiosk server is gone again
        await k.down();
        k.w.dieAtProbe = null;
        k.w.up = true;
        await k.run(30);
    }, 'Closed', [`${AUTO}${FAILED}`, `${quiet('9:14 am', '14 minutes')}${CANNOT}`]],
    ['the same, repaired by an admin an hour later: named with the note, and the fix is not called a success', { mode: 'auto' }, async (k) => {
        k.w.dieAtProbe = 3;
        const id = await k.down();
        await k.run(60);
        k.w.up = true;
        await k.run(6); // the next health check sees it, so the alarm does not open it again
        await k.engine.resolve(id, 'jane', 'the power cable of the network switch was loose');
        await k.run(15);
    }, 'Fixed', [`${AUTO}${FAILED}`, `${AUTO.replace('9:10', '9:20')}${FAILED}`, 'At 10:16 am an admin marked it as fixed. Their note: "the power cable of the network switch was loose"']],
    ['a server that answers while its wall page does not load: not called fixed, because the alarm does not look at the wall', {}, async (k) => {
        const id = await k.down();
        k.w.wallOk = false;
        await k.approve(id);
        await k.run(30);
    }, 'Closed', [`${JANE}, but the checks right after it failed: the kiosk server answered, but its wall page or the data for it did not load.`,
        `${quiet('9:14 am', '14 minutes')}${CANNOT.replace('Please check that the kiosk works.', 'The alarm only asks whether the kiosk server answers, so please look at the wall screen.')}`]],
    ['a check after the fix that could not be written down', { mode: 'auto' }, async (k) => { k.w.lose = (type) => type === 'fix-verified'; await k.down(); await k.run(30); }, 'Closed',
        [`${AUTO}. The start went through, but no clear result of the checks after it is recorded, so it is not known whether the kiosk server stayed up.`, `${quiet('9:14 am', '14 minutes')}${CANNOT}`]],
    ['a start whose good answer was written down as a failed one: its checks passed, but it may have found the server running', { mode: 'auto' }, async (k) => {
        k.w.lose = (type, detail) => type === 'fix-done' && detail.ok === true;
        const id = await k.down();
        await k.run(30);
        assert.deepEqual(await k.checked(id), [['fix-done', false], ['fix-verified', true]]);
    }, 'Closed', [`${AUTO}${PASSED}`, `${quiet('9:14 am', '14 minutes')}${CANNOT}`]],
    ['a start that failed', { mode: 'auto' }, async (k) => {
        k.w.start = () => ({ success: false, error: 'Kiosk server did not become reachable within 30 seconds of the start command' });
        await k.down();
        k.w.up = true;
        await k.run(30);
    }, 'Closed', [`${AUTO}, but the start is recorded as failed: Kiosk server did not become reachable within 30 seconds of the start command.`, `${quiet('9:14 am', '14 minutes')}${CANNOT}`]],
    ['a start that never answered, because the admin server stopped in the middle of it', { mode: 'auto' }, async (k) => { k.w.start = () => new Promise(() => {}); await k.down(); k.w.up = true; await k.run(30); }, 'Closed',
        [`${AUTO}, but no clear result of the start is recorded, so it is not known whether it helped.`, `${quiet('9:14 am', '14 minutes')}${CANNOT}`]],
    ['a start that found the kiosk server running already', {}, async (k) => {
        const id = await k.down();
        k.w.up = true; // it came back before jane pressed Approve
        k.w.start = () => ({ success: true, message: 'Server is already running' });
        await k.approve(id);
        await k.run(30);
    }, 'Closed', [`${JANE}, but the kiosk server was already running, so nothing was started. The checks right after that found it working.`, `${quiet('9:14 am', '14 minutes').replace('the fix ran', 'it was found running')} ${NOBODY_KNOWS}`]],
    ['a start by itself that found it running, and the checks after that failed', { mode: 'auto' }, async (k) => {
        k.w.start = () => { k.w.up = true; k.w.dieAtProbe = 3; return { success: true, message: 'Server is already running' }; };
        await k.down();
        k.w.dieAtProbe = null;
        k.w.up = true;
        await k.run(30);
    }, 'Closed', [`At 9:10 am the app was about to run ${FIX} by itself, but the kiosk server was already running, so nothing was started. The checks right after that failed: the kiosk server did not answer every time.`, `${quiet('9:14 am', '14 minutes').replace('the fix ran', 'it was found running')} ${NOBODY_KNOWS}`]],
    ['a fix that worked, but the kiosk server fell over again and somebody started it on the PC', {}, async (k) => {
        const id = await k.down();
        await k.approve(id);
        await k.run(3);
        k.w.up = false;
        await k.run(50);
        k.w.up = true;
        await k.run(30);
        assert.deepEqual(await k.checked(id), [['fix-done', true], ['fix-verified', true]]);
    }, 'Closed', [`${JANE}${PASSED}`, `${quiet('10:04 am', '1 hour 4 min')}${CANNOT}`]],
    ['no fix, the kiosk server', {}, async (k) => { await k.down(); k.w.up = true; await k.run(30); }, 'Closed', [`${quiet('9:14 am')} ${NONE}`]],
    ['no fix, a visitor path step', {}, async (k) => { await k.run(3); k.w.pathDown = 'start'; await k.run(8); k.w.pathDown = null; await k.run(30); }, 'Closed', [`${quiet('9:14 am')} ${NONE}`]],
    ['a dry run is not a fix that ran', { mode: 'auto', automation: 'dry-run' }, async (k) => {
        const id = await k.down();
        k.w.up = true;
        await k.run(30);
        assert.ok((await k.store.events(id)).some((e) => e.type === 'fix'), 'the dry run is on the timeline');
    }, 'Closed', [`${quiet('9:14 am')} ${NONE}`]],
    ['a fault that lasts over closing time: the hours in which nothing looked are not called quiet', {}, async (k) => {
        await k.down();
        k.w.quiet = true; // closed hours from 9:11 am
        await k.run(600);
        k.w.up = true;
        await k.run(20);
        k.w.quiet = false;
        await k.run(12);
    }, 'Closed', [`The alarm was last on at 9:10 am. After that the app did not look at this alarm for a while (for example closed hours, or the PC was off). When it looked again the alarm was off, so the incident closed by itself. ${NONE}`]],
    ['an admin who closes it after a fix that ran', {}, async (k) => {
        const id = await k.down();
        await k.approve(id);
        await k.run(6);
        await k.engine.resolve(id, 'omar', 'replaced the power cable');
        await k.run(12);
    }, 'Fixed', [`${JANE}${PASSED}`, 'At 9:16 am an admin marked it as fixed. Their note: "replaced the power cable"']],
    ['a false alarm', {}, async (k) => { await k.engine.setVerdict(await k.down(), 'false-alarm', 'jane'); await k.run(12); }, 'Closed', ['At 9:10 am an admin marked it as a false alarm, so the incident closed.']],
    ['a false alarm marked after it had closed by itself', {}, async (k) => {
        const id = await k.down();
        k.w.up = true;
        await k.run(15);
        assert.equal((await k.row()).status, 'resolved');
        await k.engine.setVerdict(id, 'false-alarm', 'omar');
        await k.run(12);
    }, 'Closed', [`${quiet('9:14 am')} ${NONE}`, 'At 9:25 am an admin marked it as a false alarm.']],
    ['a false alarm mark that was taken back: nobody said it was fixed', {}, async (k) => {
        const id = await k.down();
        k.w.up = true;
        await k.run(5);
        await k.engine.setVerdict(id, 'false-alarm', 'jane');
        await k.engine.setVerdict(id, 'correct', 'jane');
        await k.run(12);
    }, 'Closed', ['At 9:15 am an admin marked it as a false alarm, so the incident closed. That mark was changed later.']],
    ['a fix that is told as the end of the fault, and a false alarm mark after that', {}, async (k) => { const id = await k.down(); await k.approve(id); await k.run(15); await k.engine.setVerdict(id, 'false-alarm', 'omar'); await k.run(12); }, 'Closed',
        [`${JANE}${PASSED}`, quiet('9:14 am', '14 minutes'), 'At 9:25 am an admin marked it as a false alarm.']],
    ['a detector that was switched off', {}, async (k) => { await k.down(); k.w.off.push('services'); await k.run(12); }, 'Closed',
        ['Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone. Please check that the kiosk works.']],
    // the write of the 'resolved' event fails after the row was saved. Why the app closed it is then not known
    ['the event of a closing by the app is lost, after a fix whose checks passed', { mode: 'auto' }, async (k) => { await k.down(); k.w.lose = (type) => type === 'resolved'; await k.run(30); }, 'Closed', [`${AUTO}${PASSED}`, LOST('9:24 am')]],
    ['the event of a closing by the app is lost, without a fix', {}, async (k) => { await k.down(); k.w.up = true; k.w.lose = (type) => type === 'resolved'; await k.run(30); }, 'Closed', [LOST('9:24 am')]],
    ['the event of a closing by the app is lost, for a detector that was switched off', {}, async (k) => { await k.down(); k.w.off.push('services'); k.w.lose = (type) => type === 'resolved'; await k.run(75); }, 'Closed', [LOST('9:11 am')]]
];
// the same for a person: the row still says who closed it, but not that it was marked as fixed once another mark is there
for (const [name, close, subject, story] of [
    ['an admin', (k, id) => k.engine.resolve(id, 'jane', 'restarted it'), 'Fixed', ['At 9:15 am an admin marked it as fixed. Their note: "restarted it"']],
    ['a false alarm', (k, id) => k.engine.setVerdict(id, 'false-alarm', 'jane'), 'Closed', ['At 9:15 am an admin marked it as a false alarm, so the incident closed.']],
    ['an admin, and another one marks it as a false alarm later', (k, id) => k.engine.resolve(id, 'jane', null), 'Closed', ['At 9:15 am an admin closed the incident.', 'At 9:17 am an admin marked it as a false alarm.'], true]
]) {
    ENDINGS.push([`the event of the closing is lost: ${name}`, {}, async (k) => {
        const id = await k.down();
        k.w.up = true;
        await k.run(5);
        k.w.lose = (type) => type === 'resolved';
        await assert.rejects(close(k, id));
        k.w.lose = () => false;
        await k.run(2);
        if (story.length > 1) await k.engine.setVerdict(id, 'false-alarm', 'omar');
        await k.run(12);
    }, subject, story]);
}
for (const [name, options, play, subject, story] of ENDINGS) {
    test(`what the last email says: ${name}`, () => quietly(async () => {
        const k = kiosk(options);
        await play(k);
        const { subject: word, story: lines } = k.said();
        assert.deepEqual([word, ...lines], [subject, ...story]);
    }));
}

// The same histories on the Maintenance page, which the email links to: how it calls the ending, and its sentence. It
// says "with an automatic fix" or "with an approved fix" only when the email leaves out "The app cannot say that the fix ended the fault" (one rule
// for both, quietEnd in fixRuns.js), and else that nobody knows what ended the fault.
const RAN = 'The kiosk ran the fix by itself at 9:10 am';
const APPROVED = 'jane approved the fix at 9:10 am';
const GOOD = ', and the checks right after it found the kiosk server working. ';
const BAD = ', but the checks right after it failed. ';
const off = (seen, closed) => `The alarm was last on at ${seen}. At ${closed} it was off, so the incident closed by itself.`;
const OFF = off('9:14 am', '9:24 am');
const CAUSE = ' The app cannot say what ended the fault.';
const NO_FIX = ` No fix was run from this incident.${CAUSE}`;
const PAGE = {
    'a fix the app started whose checks passed': ['Closed after 14 min, with an automatic fix', RAN + GOOD + OFF],
    'a fix an admin approved': ['Closed after 14 min, with an approved fix', APPROVED + GOOD + OFF],
    'a longer quiet time in the settings gives the fix longer': ['Closed after 34 min, with an automatic fix', RAN + GOOD + off('9:14 am', '9:44 am')],
    'a fix whose checks failed, then somebody starts it on the PC': ['Closed after 14 min', RAN + BAD + OFF + CAUSE],
    'the same, repaired by an admin an hour later: named with the note, and the fix is not called a success': ['Closed by jane after 66 min', `${RAN.replace('9:10', '9:20')}${BAD}jane marked it as fixed at 10:16 am.`],
    'a server that answers while its wall page does not load: not called fixed, because the alarm does not look at the wall': ['Closed after 14 min', APPROVED + BAD + OFF + CAUSE],
    'a check after the fix that could not be written down': ['Closed after 14 min', `${RAN}, but no clear result is recorded, so it is not known whether it helped. ${OFF}${CAUSE}`],
    'a start whose good answer was written down as a failed one: its checks passed, but it may have found the server running': ['Closed after 14 min', RAN + GOOD + OFF + CAUSE],
    'a start that failed': ['Closed after 14 min', `${RAN}, but the start is recorded as failed. ${OFF}${CAUSE}`],
    'a start that never answered, because the admin server stopped in the middle of it': ['Closed after 14 min', `${RAN}, but no clear result is recorded, so it is not known whether it helped. ${OFF}${CAUSE}`],
    'a start that found the kiosk server running already': ['Closed after 14 min', `${APPROVED}, but the kiosk server was already running, so nothing was started. ${OFF}${CAUSE}`],
    'a start by itself that found it running, and the checks after that failed': ['Closed after 14 min', `${RAN}, but the kiosk server was already running, so nothing was started. ${OFF}${CAUSE}`],
    'a fix that worked, but the kiosk server fell over again and somebody started it on the PC': ['Closed after 64 min', APPROVED + GOOD + off('10:04 am', '10:14 am') + CAUSE],
    'no fix, the kiosk server': ['Closed by itself after 14 min', OFF + NO_FIX],
    'no fix, a visitor path step': ['Closed by itself after 14 min', OFF + NO_FIX],
    'a dry run is not a fix that ran': ['Closed by itself after 14 min', OFF + NO_FIX],
    'a fault that lasts over closing time: the hours in which nothing looked are not called quiet': ['Closed by itself after 10 h', off('9:10 am', '7:31 pm') + NO_FIX],
    'an admin who closes it after a fix that ran': ['Closed by omar after 6 min', `${APPROVED}${GOOD}omar marked it as fixed at 9:16 am.`],
    'a false alarm': ['False alarm', 'jane marked it as a false alarm at 9:10 am, so the incident closed.'],
    'a false alarm marked after it had closed by itself': ['False alarm', `${OFF}${NO_FIX} omar marked it as a false alarm at 9:25 am.`],
    'a false alarm mark that was taken back: nobody said it was fixed': ['Closed by jane after 5 min', 'jane marked it as a false alarm at 9:15 am, so the incident closed. That mark was changed later.'],
    'a fix that is told as the end of the fault, and a false alarm mark after that': ['False alarm', `${APPROVED}${GOOD}${OFF} omar marked it as a false alarm at 9:25 am.`],
    'a detector that was switched off': ['Closed after 60 s', 'Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone.'],
    'the event of a closing by the app is lost, after a fix whose checks passed': ['Closed after 14 min', `${RAN}${GOOD}The incident closed at 9:24 am. Why it closed is not recorded.`],
    'the event of a closing by the app is lost, without a fix': ['Closed after 14 min', 'The incident closed at 9:24 am. Why it closed is not recorded.'],
    'the event of a closing by the app is lost, for a detector that was switched off': ['Closed after 60 s', 'The incident closed at 9:11 am. Why it closed is not recorded.'],
    'the event of the closing is lost: an admin': ['Closed by jane after 5 min', 'jane marked it as fixed at 9:15 am.'],
    'the event of the closing is lost: a false alarm': ['False alarm', 'jane marked it as a false alarm at 9:15 am, so the incident closed.'],
    'the event of the closing is lost: an admin, and another one marks it as a false alarm later': ['False alarm', 'jane closed this incident at 9:15 am. omar marked it as a false alarm at 9:17 am.']
};
const routes = incidentRoutes();
for (const [name, options, play] of ENDINGS) {
    test(`what the page says about the same incident: ${name}`, () => quietly(async () => {
        const k = kiosk(options);
        await play(k);
        const { id } = await k.row();
        routes.engine.conf = options.conf || {}; // the page gets the settings of this kiosk, like its emails
        const row = (await routes.list(k.store)).find((i) => i.id === id), card = await routes.card(k.store, id);
        const page = incidentPage(k.w.t);
        const said = page.show(row, card);
        const [title, sentence] = PAGE[name];
        assert.deepEqual([said.title, said.sentence], [title, sentence]);
        // every other place on the page tells the same ending, and an incident that is only in the card (a link in an
        // email to an old one) reads like one of the list
        assert.deepEqual({ ...page.show(card.incident, card), week: said.week }, said);
        const passed = / with (an automatic|an approved|a) fix$/.test(title), by = (title.match(/^Closed by (jane|omar)/) || [])[1];
        assert.equal(k.said().subject === 'Fixed', passed || (!!by && sentence.includes('marked it as fixed')), 'the email says "Fixed" only where the page names what ended the fault');
        const short = title === 'False alarm' ? ['False alarm', 'a false alarm'] : passed ? ['Fix ran, checks passed', 'a fix ran and its checks passed'] : ['Closed', by ? `closed by ${by}` : 'the incident closed'];
        assert.deepEqual([said.tag, said.last, said.week], [...short, passed && options.mode === 'auto' ? '1 problem closed after an automatic fix or restart.' : '']);
        // green only for an ending with no person in it: no fix was started at all, or a fix by itself is told as what ended the fault
        const itself = passed ? options.mode === 'auto' : title.startsWith('Closed by itself');
        assert.deepEqual([said.kind, said.box], [itself ? 'itself' : 'person', itself || passed ? 'done' : '']);
        // the dot of the fix on the timeline: none while its result is not known, or when no record says that its start went through
        assert.equal(said.dot, sentence.includes('failed') ? 'red' : sentence.includes(GOOD) && !name.includes('written down as a failed one') ? 'green' : '');
        for (const text of [said.file, said.feed, said.tip]) assert.ok(text.includes(`${title}.`), text);
        assert.equal(said.band.startsWith(`${title.replace('Closed', 'Incident closed')}.`), title !== 'False alarm', said.band);
        if (title !== 'False alarm') for (const text of [said.file, said.panel]) assert.ok(text.includes(`${title}. ${sentence}`), text);
        assert.doesNotMatch(Object.values(said).join(' '), /fixed (by itself|after)|working again|works again|saw it working|did not help|did not work/i);
    }));
}

test('the list of incidents says of each open one what the newest check found, and nothing of a closed one', () => quietly(async () => {
    const k = kiosk(), id = await k.down(), before = routes.engine.lookOf, asked = [];
    routes.engine.lookOf = (row) => { asked.push(row.id); return 'old'; };
    try {
        assert.equal((await routes.list(k.store)).find((row) => row.id === id).look, 'old');
        await k.store.update(id, { status: 'resolved', resolved_at: new Date(k.w.t).toISOString(), resolved_by: 'auto' });
        assert.equal((await routes.list(k.store)).find((row) => row.id === id).look, null);
        assert.deepEqual(asked, [id]);
    } finally {
        routes.engine.lookOf = before;
    }
}));

test('an incident that came back: the page shows when it first opened, so its length says "after it came back" in every place', () => quietly(async () => {
    for (const [fixAgain, title, how] of [[false, 'Closed by itself 14 min after it came back', 'The alarm was last on at 9:44 am.'], [true, 'Closed 14 min after it came back, with an approved fix', 'jane approved the fix at 9:40 am']]) {
        const k = kiosk();
        const id = await k.down();
        await k.approve(id); // jane's fix is good, so the incident closes at 9:24
        await k.run(20);
        k.w.up = false;
        await k.run(10); // open again at 9:40, as the same incident
        if (fixAgain) await k.approve(id);
        else k.w.up = true; // somebody starts it on the PC
        await k.run(30);
        const said = incidentPage(k.w.t).show((await routes.list(k.store))[0], await routes.card(k.store, id));
        assert.deepEqual([said.title, said.sentence.slice(0, how.length)], [title, how]);
        for (const text of [said.file, said.tip]) assert.ok(text.includes('23 Dec 2026, 9:10 am'), text);
        for (const text of [said.file, said.feed, said.tip, said.band.replace('Incident closed', 'Closed')]) assert.ok(text.includes(`${title}.`), text);
        // it came back after its last email, so it was mailed again. The next last email waits until it has stayed closed for an hour
        assert.deepEqual([k.mails('Fault').length, k.mails('Fixed').length], [2, 1]);
    }
}));

test('a fix whose kiosk server was down again at the next health check gets no credit, whenever it was approved', async () => {
    // approved in the last minute before the 9:15 health check, the times cannot tell it from a fix that held: the
    // email then says when the alarm was last on, so it still claims nothing that is not recorded
    for (const [wait, dies, story] of [[1, true, `${quiet('9:19 am', '18 minutes')}${CANNOT}`], [4, true, quiet('9:19 am', '15 minutes')], [1, false, quiet('9:14 am', '13 minutes')], [4, false, quiet('9:14 am', '10 minutes')]]) {
        const k = kiosk();
        const id = await k.down();
        await k.run(wait);
        k.w.t += 30 * 1000;
        await k.approve(id); // its checks pass
        if (dies) { k.w.up = false; await k.run(5 - wait); k.w.up = true; }
        await k.run(40);
        assert.equal(k.said().story[1], story, `approved ${wait} minutes after the health check`);
    }
});

test('the times of the last email, for a fault that closed once and for one that came back', async () => {
    const k = kiosk({ mode: 'auto' });
    const id = await k.down(); // the first start worked
    k.w.start = () => new Promise(() => {});
    await k.run(14); // closed at 9:24
    k.w.up = false;
    await k.run(8); // open again inside the 10 minutes, as the same incident
    k.w.up = true;
    await k.run(30);
    assert.deepEqual([(await k.row()).id, k.mails('Fault').length], [id, 1]);
    const { times, story } = k.said();
    assert.equal(times[0], 'It closed and came back once after the first email. This email is about the last time.');
    assert.match(times[1], /^It came back at 23 Dec 2026, 9:30 am and the incident closed at .* later\. The newest check of the kiosk server, at 23 Dec 2026, 9:50 am, got an answer\.$/);
    assert.ok(!story.join(' ').includes('9:10 am'), 'the fix of the first time is not told as the fix of the last one');

    // back after the closing email: a new fault, so it was found and did not come back
    const n = kiosk();
    await n.down();
    n.w.up = true;
    await n.run(34); // closed at 9:24, mailed at 9:34
    assert.deepEqual(n.said().times, ['It was found at 23 Dec 2026, 9:10 am and the incident closed at 23 Dec 2026, 9:24 am (Singapore time), 14 minutes later. The newest check of the kiosk server, at 23 Dec 2026, 9:30 am, got an answer.']);
    n.w.up = false;
    await n.run(40);
    n.w.up = true;
    await n.run(75); // it came back soon after the last email, so the next one waits until it has stayed closed for an hour
    assert.deepEqual([n.mails('Fault').length, n.mails('Closed').length, n.said().times.length], [2, 2, 1]);
    assert.match(n.said().times[0], /^It was found at 23 Dec 2026, 9:50 am and /);
    assert.match(n.said().story[0], /No fix was run from this incident since it came back\./);

    // closed and open again between two checks of the emails: told from its last opening
    const b = kiosk();
    const row = await b.down();
    b.w.start = () => ({ success: false, error: 'Failed to start server' });
    await b.approve(row);
    await b.engine.resolve(row, 'jane', 'looked fine');
    b.w.t += 1000;
    await b.engine.tick(); // still down: open again at once
    b.w.up = true;
    b.w.t += 1000;
    await b.engine.resolve(row, 'omar', 'started it on the PC');
    b.w.runs.push({ at: b.w.t, results: [{ key: 'kiosk', status: 'ok' }] });
    await b.run(14);
    assert.deepEqual(b.said().story, ['At 9:10 am an admin marked it as fixed. Their note: "started it on the PC"']);
    assert.match(b.said().times[0], /^It closed and came back once/);
});

test('the same fault open again as a new incident: one last email for both, and a warning is told as a warning', async () => {
    const k = kiosk({ conf: { cooldownMinutes: 0 } }); // no cooldown: a fault that comes back opens a new incident
    await k.engine.resolve(await k.down(), 'jane', 'restarted the PC'); // but it is still down
    await k.run(12);
    assert.equal(k.w.sent.length, 1, 'nothing says that it is closed');
    await k.approve((await k.store.listOpen())[0].id);
    await k.run(60);
    assert.deepEqual([k.w.sent.length, k.said().subject, k.said().times.length], [2, 'Fixed', 2]);
    // it came back as a warning: the questions load again, but there are none
    const p = kiosk({ conf: { cooldownMinutes: 0 } });
    await p.run(3);
    p.w.pathDown = 'questions';
    await p.run(8);
    p.w.pathState = 'warn';
    await p.run(5);
    await p.engine.resolve((await p.row()).id, 'jane', null);
    await p.run(12);
    const [open] = await p.store.listOpen();
    assert.deepEqual([open.severity, p.said().subject], ['warn', 'Closed']);
    assert.ok(p.said().times[0].endsWith(`found something again: incident ${open.id} is open now, as a warning. There is no email about a warning.`), p.said().times[0]);
});

test('a last email that waits for the mail account is dropped after a day, and not one check sooner', async () => {
    for (const [minutes, wanted] of [[24 * 60, 1], [24 * 60 + 1, 0]]) {
        const k = kiosk();
        await k.down();
        k.w.up = true;
        await k.run(23); // closed at 9:24
        k.w.mailReady = false;
        await k.run(1); // due at 9:34
        k.w.minute += minutes - 1;
        k.w.runs.push({ at: START + k.w.minute * MINUTE, results: [{ key: 'kiosk', status: 'ok' }] }); // the health rounds went on
        k.w.mailReady = true;
        await k.run(1);
        assert.equal(k.mails('Closed').length, wanted, `${minutes} minutes after it was due`);
    }
});

// the words from the events alone. A run of a fix: its start, the answer and the check after it
const opened = { id: 1, at: at(0), type: 'opened', detail: {} };
const end = (minute, detail = { auto: true }) => ({ id: 99, at: at(minute), type: 'resolved', detail });
const fix = (id, minute, attempt, more = {}) => ({ id, at: at(minute), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, attempt, ...more } });
const done = (id, minute, attempt, ok = true) => ({ id, at: at(minute), type: 'fix-done', detail: { fix: 'start-kiosk', ok, attempt } });
const check = (id, minute, attempt, ok = true) => ({ id, at: at(minute), type: 'fix-verified', detail: { fix: 'start-kiosk', ok, service: ok, wall: ok, attempt } });
// the row carries the time of its closing, like the app saves it
const ending = (row, events, ...rest) => endingOf({ status: 'resolved', resolved_at: (events.filter((e) => e.type === 'resolved').pop() || {}).at, ...row }, events, ...rest);
const howFixed = (...input) => ending(...input).lines.join(' ');
const worked = (id, minute, more) => [fix(id, minute, `x${id}`, more), done(id + 1, minute, `x${id}`), check(id + 2, minute, `x${id}`)];

test('the fix is left without "cannot say" only when the times fit, and no time is made up when the clock was set back', () => {
    const story = ({ closed, seen = 6, conf }) => howFixed({ resolved_by: 'auto', last_seen_at: seen === null ? null : at(seen) }, [opened, ...worked(2, 5), end(closed)], at(0), conf);
    for (const [credit, input, why] of [
        [true, { closed: 19 }, '13 minutes after the alarm was last on: 10 quiet, 3 to spare'],
        [false, { closed: 19.5 }, 'closed later than that, so nothing looked at the alarm for a while'],
        [true, { closed: 15, seen: 9.9 }, 'the next health check found it working'],
        [false, { closed: 15, seen: 10 }, 'the alarm was still on at the health check after that'],
        [true, { closed: 60, seen: 28, conf: { healthEverySeconds: 1800, clearAfterMinutes: 30, intervalSeconds: 60 } }, 'slower settings give it longer'],
        [false, { closed: 23, conf: { healthEverySeconds: 60, clearAfterMinutes: 1, intervalSeconds: 60 } }, 'and faster ones less'],
        [true, { closed: 13, seen: 3 }, 'the last check with the alarm just before the approval'],
        [false, { closed: 13, seen: 2 }, 'the alarm was quiet before the fix ran'],
        [true, { closed: 23, conf: { intervalSeconds: 180 } }, 'and slower checks too'],
        [false, { closed: 19, seen: null }, 'when the alarm was last on is not recorded'],
        [false, { closed: 5.5 }, 'the alarm was last on after the closing: the clock was set back'],
        [false, { closed: -30 }, 'and here']
    ]) assert.equal(!story(input).includes('The app cannot say that the fix ended the fault.'), credit, why);
    assert.match(story({ closed: 125 }), /closed by itself, 2 hours after the fix ran\. The app cannot say/);
    assert.match(story({ closed: 5.5, seen: 5 }), /closed by itself, less than a minute after the fix ran\.$/);
    for (const [minutes, words] of [[47 * 60 + 59, '47 hours 59 min'], [48 * 60 + 59, '2 days'], [73 * 60, '3 days 1 hour'], [98 * 60, '4 days 2 hours']]) assert.ok(story({ closed: 5 + minutes }).includes(` ${words} after the fix ran`), words);
    const early = story({ closed: -30 });
    assert.match(early, /an admin approved the fix/, 'the event order still finds the fix');
    assert.doesNotMatch(early, /after the fix ran|NaN|-\d/);
});

test('the checks of one run never count for another, and two results that differ are not a success', () => {
    const ran = (minute) => `At 9:0${minute} am an admin approved ${FIX}`;
    const idle = (id, minute, more) => [fix(id, minute, `i${id}`, more), { ...done(id + 1, minute, `i${id}`), detail: { ok: true, attempt: `i${id}`, message: 'Server is already running' } }];
    const JOINED = 'the kiosk server was already being started, so this fix started nothing itself';
    const shared = (id, minute, attempt, more = {}) => ({ ...done(id, minute, attempt), detail: { ok: true, attempt, message: 'Server started successfully', joined: true, ...more } });
    const text = (...events) => howFixed({ resolved_by: 'auto', last_seen_at: at(12) }, [opened, ...events, end(20)], at(0));
    // times that fit: only a fix that started something itself ended the fault, and only a quiet closing that is recorded says so
    for (const [fixed, answer, closing] of [[true, done(3, 5, 'b'), end(19)], [false, shared(3, 5, 'b'), end(19)], [false, done(3, 5, 'b'), end(18)], [false, done(3, 5, 'b'), end(19, {})]]) {
        assert.equal(ending({ resolved_by: 'auto', last_seen_at: at(6), resolved_at: at(19) }, [opened, fix(2, 5, 'b'), answer, check(4, 6, 'b'), closing], at(0)).fixed, fixed);
    }
    for (const [starts, ...events] of [
        // the check of the first run arrives after the second run began
        [`${ran(1)}${PASSED} ${ran(7)}. The start went through, but no clear result`, fix(2, 1, 'a'), done(3, 1.5, 'a'), fix(4, 7, 'b'), check(5, 8, 'a'), done(6, 7.5, 'b')],
        // without attempt ids the events count for the run they follow
        [`${ran(1)}${FAILED} ${ran(7)}${PASSED}`, fix(2, 1), done(3, 1.5), check(4, 2, undefined, false), fix(5, 7), done(6, 7.5), check(7, 8)],
        [`${ran(1)}${PASSED} ${ran(7)}, but the checks right after it failed`, fix(2, 1), done(3, 1.5), check(4, 2), fix(5, 7), done(6, 7.5), check(7, 8, undefined, false)],
        [`${ran(7)}, but the checks right after it failed`, fix(2, 7, 'b'), done(3, 7.5, 'b'), check(4, 8, 'b'), check(5, 8, 'b', false)],
        [`${ran(7)}, but the checks right after it failed.`, fix(2, 7, 'b'), done(3, 7.5, 'b'), { ...check(4, 8, 'b'), detail: { ok: false, attempt: 'b' } }],
        [`${ran(7)}, but the start is recorded as failed: No answer. The alarm was last on`, fix(2, 7, 'b'), { ...done(3, 7.5, 'b'), detail: { ok: false, attempt: 'b', message: 'No answer.' } }],
        [`${ran(7)}, but no clear result of the start is recorded`, fix(2, 7, 'b'), done(3, 7.5, 'b'), done(4, 7.5, 'b', false)],
        [`${ran(7)}, but the kiosk server was already running, so nothing was started. The checks right after that failed: the kiosk server did not answer every time.`, fix(2, 7, 'b'), { ...done(3, 7.5, 'b'), detail: { ok: true, attempt: 'b', message: 'Server is already running' } }, check(4, 8, 'b', false)],
        // more than two runs: the last two, and how many there were
        [`A fix was asked for 3 times. 2 times the start failed or its result is not recorded. Once the start went through. These are the last 2 times. ${ran(5)}, but the start is recorded as failed. ${ran(7)}${PASSED}`, fix(2, 1, 'a'), done(3, 1, 'a', false), fix(4, 5, 'b'), done(5, 5, 'b', false), fix(6, 7, 'c'), done(7, 7, 'c'), check(8, 8, 'c')],
        // the ones that found the kiosk server running are not told as a fix that ran
        [`A fix was asked for 3 times. 3 times the kiosk server was already running, so nothing was started. These are the last 2 times. ${ran(5)}, but the kiosk server was already running, so nothing was started. ${ran(7)}, but`, ...idle(2, 1), ...idle(4, 5), ...idle(6, 7)],
        [`A fix was asked for 5 times. 2 times the start failed or its result is not recorded. Once the kiosk server was already running, so nothing was started. 2 times the start went through. These are the last 2 times. ${ran(5)}${PASSED} ${ran(7)}`,
            fix(2, 1, 'a'), done(3, 1, 'a', false), fix(4, 2, 'b'), ...idle(5, 3), fix(7, 5, 'd'), done(8, 5, 'd'), check(9, 6, 'd'), fix(10, 7, 'e'), done(11, 7, 'e')],
        // a start that something else had begun: the fix only got its answer
        [`${ran(7)}, but ${JOINED}. The checks right after that found it working. The alarm was last on at 9:12 am. It stayed quiet after that, so the incident closed by itself, 13 minutes after the fix was asked for. ${NOBODY_KNOWS}`, fix(2, 7, 'b'), shared(3, 7, 'b'), check(4, 8, 'b')],
        [`At 9:07 am the app was about to run ${FIX} by itself, but ${JOINED}. The alarm`, fix(2, 7, 'b', { by: null, automatic: true }), shared(3, 7, 'b')],
        [`At 9:07 am ${FIX} was asked for, but ${JOINED}. The checks right after that failed: the kiosk server did not answer every time. Who asked for it is not recorded. The alarm`, fix(2, 7, 'b', { by: null }), shared(3, 7, 'b'), check(4, 8, 'b', false)],
        [`${ran(7)}, but the start is recorded as failed: No answer. The alarm`, fix(2, 7, 'b'), shared(3, 7, 'b', { ok: false, message: 'No answer.' })],
        [`${ran(7)}${PASSED}`, fix(2, 7, 'b'), shared(3, 7, 'b', { joined: 'true' }), check(4, 8, 'b')],
        [`A fix was asked for 4 times. Once the start went through. 2 times ${JOINED}. Once the kiosk server was already running, so nothing was started. These are the last 2 times. ${ran(5)}, but ${JOINED}. ${ran(7)}, but the kiosk`,
            ...worked(2, 1), fix(5, 3, 'b'), shared(6, 3, 'b'), fix(7, 5, 'c'), shared(8, 5, 'c'), ...idle(9, 7)],
        // nobody is guessed, and a run by itself is no person
        [`At 9:07 am ${FIX} ran${PASSED} Who started it is not recorded. The alarm`, fix(2, 7, 'b', { by: undefined }), done(3, 7, 'b'), check(4, 8, 'b')],
        [`At 9:07 am ${FIX} was asked for, but the kiosk server was already running, so nothing was started. Who asked for it is not recorded. The alarm`, ...idle(2, 7, { by: null })],
        [`At 9:07 am the app ran ${FIX} by itself, but no clear result of the start is recorded, so it is not known whether it helped. The alarm`, fix(2, 7, 'b', { by: null, automatic: true })],
        [`At 9:07 am a fix (its name is not recorded) ran, but no clear result of the start is recorded, so it is not known whether it helped. Who started it is not recorded. The alarm`, { ...fix(2, 7), detail: null }],
        // the beginning of the run is missing: it is not told as no fix
        ...[done(3, 7, 'b'), check(3, 7, 'b')].map((left) => [`The alarm was last on at 9:12 am. It stayed quiet after that, so the incident closed by itself. At 9:07 am the result of a fix was recorded, but its beginning is not, so who started it is not known. ${NOBODY_KNOWS}`, left]),
        [`The alarm was last on at 9:12 am. It stayed quiet after that, so the incident closed by itself. ${NONE}`, { ...done(3, 7, 'b'), detail: { ok: true, dryRun: true } }],
        // the details of the check cannot be read
        ...[null, 'broken', {}, { ok: 'true' }, { ok: 1 }, { ok: null }, { fix: 'start-kiosk', attempt: 'b', wall: true }].map((detail) => [`${ran(7)}. The start went through, but no clear result`, fix(2, 7, 'b'), done(3, 7.5, 'b'), { ...check(4, 8, 'b'), detail }])
    ]) assert.equal(text(...events).slice(0, starts.length), starts);
});

test('the events of one opening are found by the order they were written, and by time when the opening is missing', () => {
    const auto = { resolved_by: 'auto' };
    // the PC clock was set back 30 minutes after the opening: the store hands the events out by time, so the opening is last
    assert.match(howFixed({ ...auto, last_seen_at: at(-24) }, [...worked(2, -25), { ...end(-10), id: 5 }, opened], at(0)), /^At 8:35 am an admin approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working\./);
    // the event of the last opening was never written: a fix from hours before it is not told as a part of it
    assert.equal(howFixed(auto, [...worked(2, -300), end(15)], at(0)), `The alarm stayed quiet, so the incident closed by itself. ${NONE}`);
    assert.equal(howFixed(auto, [opened, ...worked(2, 1, { test: true }), end(15)], at(0)), `The alarm stayed quiet, so the incident closed by itself. ${NONE}`);
    assert.equal(howFixed({ ...auto, resolved_at: at(15) }, [], at(0)), LOST('9:15 am'));
    // the event of a closing before the last one does not count for it
    assert.equal(howFixed({ ...auto, resolved_at: at(40) }, [opened, end(15)], at(0)), LOST('9:40 am'));
    // each opening has its own events
    const twice = [opened, ...worked(2, 1), { ...end(15), id: 5 }, { id: 6, at: at(20), type: 'reopened', detail: {} }, end(40)];
    assert.equal(howFixed(auto, twice, at(20)), `The alarm stayed quiet, so the incident closed by itself. No fix was run from this incident since it came back. ${NOBODY_KNOWS}`);
    assert.match(howFixed(auto, twice, at(0)), /^At 9:01 am an admin approved the fix/);
    // the check of a fix from before the reopening came after it
    assert.match(howFixed(auto, [...twice.slice(0, -1), check(7, 21, 'x2'), end(40)], at(20)), / No fix was run from this incident since it came back\. /);
    // marked as a false alarm, but the server stopped before the incident was closed: it closed by itself later
    assert.match(howFixed({ ...auto, verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(5) }, [opened, end(30)], at(0)), /^At 9:05 am an admin marked it as a false alarm\. The alarm stayed quiet, so/);
    // closed by itself and marked in the same second: the event says what closed it
    assert.match(howFixed({ ...auto, verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(30), resolved_at: at(30) }, [opened, end(30)], at(0)), /^The alarm stayed quiet, so .* At 9:30 am an admin marked it as a false alarm\.$/);
    // the event of a reopening was never written: the last closing counts
    assert.equal(howFixed({ resolved_by: 'jane' }, [opened, { ...end(15), id: 5 }, end(40, { by: 'jane' })], at(0)), 'At 9:40 am an admin marked it as fixed.');
    assert.equal(howFixed(auto, [opened, { ...end(15), id: 5 }, end(40)], at(0)), `The alarm stayed quiet, so the incident closed by itself. ${NONE}`);
    // an admin closed it and it was marked later. Only without the event of the closing is it not known what the admin said
    for (const [verdict, detail, fixed, starts] of [['correct', { by: 'jane' }, true, 'At 9:15 am an admin marked it as fixed.'], ['false-alarm', { by: 'jane' }, false, 'At 9:15 am an admin marked it as fixed. At 9:20 am an admin marked it as a false alarm.'], ['correct', null, false, 'At 9:15 am an admin closed the incident.']]) {
        const told = ending({ resolved_by: 'jane', resolved_at: at(15), verdict, verdict_at: at(20) }, [opened, ...(detail ? [end(15, detail)] : [])], at(0));
        assert.deepEqual([told.fixed, told.lines.join(' ')], [fixed, starts]);
    }
    // a time on another day carries its date
    assert.equal(howFixed({ resolved_by: 'jane' }, [opened, end(24 * 60, { by: 'jane' })], at(0)), 'At 24 Dec 2026, 9:00 am an admin marked it as fixed.');
});

test('the saved steps of the step by step help change nothing in the last email', () => {
    // every kind of saved step, the restart of MySQL by hand included, behind each event of the incident
    const saved = (did, checks, more) => ({ v: 1, opening: at(0), did, asked: null, checks, reading: null, result: null, archive: null, waits: null, ...more });
    const steps = [saved('start', [{ key: 'archive', outcome: 'lead' }], { reading: { ms: 1240, failed: false } }), saved('retry', [{ key: 'pc', outcome: 'clear' }]),
        saved('answer', [{ key: 'restart', outcome: 'done', answer: 'done' }]), saved('recheck', [], { reading: { ms: 12, failed: false }, result: { result: 'better' } })];
    const between = (events) => events.flatMap((event, i) => [{ ...event, id: event.id * 100 }, ...steps.map((detail, n) => ({ id: event.id * 100 + n + 1, at: iso(Date.parse(event.at) + (n + 1) * 1000), type: 'guide', detail }))].slice(0, i === events.length - 1 ? 1 : 5));
    const auto = { resolved_by: 'auto', last_seen_at: at(6) };
    const stories = [
        [auto, [opened, end(19)]], [auto, [opened, ...worked(2, 5), end(19)]], [auto, [opened, fix(2, 5, 'a'), end(19)]], [auto, [opened, end(19, { auto: true, reason: 'detector-off' })]],
        [{ resolved_by: 'jane', resolve_note: 'restarted it' }, [opened, end(19, { by: 'jane' })]], [{ resolved_by: 'omar', verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(19) }, [opened, end(19, { by: 'omar', reason: 'false-alarm' })]],
        [auto, [opened, { ...end(3), id: 5 }, { id: 6, at: at(4), type: 'reopened', detail: {} }, end(19)], at(4)]
    ];
    const told = stories.map(([row, events, since = at(0)]) => {
        const with4 = between(events);
        assert.ok(with4.filter((event) => event.type === 'guide').length >= 4);
        assert.deepEqual(ending(row, with4, since), ending(row, events, since));
        return howFixed(row, with4, since);
    });
    assert.equal(new Set(told).size, stories.length, 'seven different endings');
});

test('the start still reports a running kiosk server with the words the email looks for, and the emails use no dashes', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '../../backend/features', file), 'utf8');
    assert.ok(read('serverControl/control.js').includes("message: 'Server is already running'"));
    assert.ok(!/[\u2013\u2014]/.test(read('aiops/faultMail.js')));
});
// <Jun Kai end>
