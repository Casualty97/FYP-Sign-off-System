// Owner: Role 3, Jun Kai.
// Unit tests for what the "fixed" and "database answering again" emails say (backend/features/aiops/faultMail.js). One
// kiosk is played minute by minute with the real incident engine, the real detectors, the real fixer and the real
// checks after a fix, over the memory store and a fake clock, so the events have the exact shapes the app writes. The
// kiosk start, its answers and the mail service are fakes: nothing is started and no email leaves the PC.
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
const { createFaultMail, howFixed, endingOf } = require('../../backend/features/aiops/faultMail');

const MINUTE = 60 * 1000;
const START = Date.parse('2026-12-23T01:00:00.000Z'); // 9:00 am in Singapore
const iso = (t) => new Date(t).toISOString();
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };

// up: whether the kiosk server answers. pathDown: a visitor path step that fails. mode: ask, delayed or auto
function kiosk({ mode = 'ask', automation = 'on', conf = {}, verify = true, up = true } = {}) {
    const w = { t: START, up, pathDown: null, pathState: 'down', runs: [], pathRuns: [], sent: [], probes: 0, dieAtProbe: null, wallOk: true, start: null, off: [], minute: 0, quiet: false, dbError: null, lose: () => false };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'faultwords-'));
    // lose: a write to the timeline that fails, by event type
    const plain = incidents.memoryStore();
    const store = { ...plain, addEvent: async (id, type, detail, at) => { if (w.lose(type, detail)) throw new Error('Connection lost'); return plain.addEvent(id, type, detail, at); } };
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
        noteAttempt: (at) => { last = at; },
        automation: () => automation,
        verifiers: verify ? { 'start-kiosk': verifier } : {}
    });
    const mail = createFaultMail({
        store, now, settings: current,
        stateFile: () => path.join(folder, 'fault-mail.json'), recipientsFile: () => path.join(folder, 'fault-mail-recipients.json'),
        recipients: async () => { if (w.dbError) throw w.dbError; return ['a@example.com']; }, ready: async () => true,
        send: async (message) => { w.sent.push(message); return { success: true }; }, linkBase: () => ''
    });
    // one minute of the server: a health check and a path check every 5 minutes, then the check of the detection, the
    // fixes and the emails, in the order engine.js runs them
    async function minute() {
        w.t = START + (w.minute++) * MINUTE;
        if ((w.minute - 1) % 5 === 0) {
            w.runs.push({ at: w.t, results: [{ key: 'kiosk', status: w.up ? 'ok' : 'down', summary: w.up ? 'Reachable' : 'Not reachable' }, { key: 'database', status: 'ok', latencyMs: 2 }] });
            w.pathRuns.push({ at: iso(w.t), steps: ['start', 'db', 'questions', 'save'].map((key) => ({ key, state: key === w.pathDown ? w.pathState : 'ok', summary: '' })) });
        }
        w.t += 1000;
        await engine.tick();
        await fixer.sweep();
        await flush();
        await mail.sweep();
    }
    const run = async (minutes) => { for (let i = 0; i < minutes; i++) await minute(); };
    const real = async () => (await store.list({ status: 'all', limit: 50 }))[0];
    const mails = (word) => w.sent.filter((m) => m.subject.startsWith(word));
    // the story of the last email that says an incident closed
    const closing = () => { const list = w.sent.filter((m) => /^(Fixed|Closed):/.test(m.subject)); return list[list.length - 1] || null; };
    const types = async (id) => (await store.events(id)).map((e) => e.type);
    return { w, store, engine, fixer, mail, run, real, mails, closing, types };
}

// the kiosk server goes down and its incident opens (2 health checks in a row, 5 minutes apart)
async function wentDown(k) {
    await k.run(3);
    k.w.up = false;
    await k.run(8);
    const row = await k.real();
    assert.equal(row.fingerprint, 'services:down:kiosk');
    assert.equal(k.mails('Fault').length, 1);
    return row;
}

test('a start whose own checks failed is not called a fix, and the admin who repaired it is named with the note', async () => {
    const k = kiosk({ mode: 'auto' });
    k.w.dieAtProbe = 3; // one check before the start, then one good round, then the kiosk server is gone again
    const row = await wentDown(k);
    await k.run(60);
    const checked = (await k.store.events(row.id)).filter((e) => e.type === 'fix-verified');
    assert.equal(checked[0].detail.ok, false, 'the check after the first start failed');
    k.w.up = true;
    await k.run(6); // the next health check sees it, so the alarm does not open it again
    await k.engine.resolve(row.id, 'jane', 'the power cable of the network switch was loose');
    await k.run(15);
    const { text } = k.closing();
    assert.ok(!/fixed it by itself|and worked|it worked/i.test(text), text);
    assert.match(text, /the app ran the fix "Start the kiosk server" by itself, but the checks right after it failed/);
    assert.match(text, /jane marked it as fixed\. Their note: "the power cable of the network switch was loose"/);
    assert.ok(text.indexOf('the checks right after it failed') < text.indexOf('jane marked it as fixed'), 'in the order it happened');
});

test('the same case from the events alone: a failed check after the start, closed by an admin an hour later', () => {
    const row = { id: 5, opened_at: '2026-12-23T01:00:00.000Z', resolved_by: 'jane', resolve_note: 'the power cable of the network switch was loose' };
    const text = howFixed(row, [
        { at: '2026-12-23T01:00:00.000Z', type: 'opened', detail: {} },
        { at: '2026-12-23T01:05:00.000Z', type: 'fix', detail: { fix: 'start-kiosk', by: 'automatic', automatic: true, attempt: 'a1' } },
        { at: '2026-12-23T01:05:30.000Z', type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, attempt: 'a1' } },
        { at: '2026-12-23T01:06:20.000Z', type: 'fix-verified', detail: { fix: 'start-kiosk', ok: false, action: true, service: false, wall: false, attempt: 'a1' } },
        { at: '2026-12-23T02:10:00.000Z', type: 'resolved', detail: { by: 'jane', note: 'the power cable of the network switch was loose' } }
    ], '2026-12-23T01:00:00.000Z');
    assert.ok(!/and worked/.test(text), text);
    assert.match(text, /the checks right after it failed/);
    assert.match(text, /jane marked it as fixed\. Their note:/);
});

test('an incident that closed with no fix does not say that nobody did anything', async () => {
    const k = kiosk();
    await wentDown(k);
    k.w.up = true; // somebody restarted it by hand, which the app cannot see
    await k.run(30);
    const { subject, text } = k.closing();
    assert.match(subject, /^Fixed: Kiosk server down/);
    assert.ok(!/fixed itself|nobody had to/i.test(text), text);
    assert.match(text, /The app does not know whether somebody did something on the PC/);
});

// the parts of the last closing email: subject, the time line (after a line about coming back) and the story
function said(k) {
    const mail = k.closing();
    assert.ok(mail, 'a closing email went out');
    const lines = mail.text.split('\n\n').slice(0, -1);
    assert.match(lines[0], /: the incident is closed\.$/);
    return { subject: mail.subject.split(':')[0], times: lines.slice(1).filter((l) => /^It (was found|came back|closed and came back) /.test(l)), story: lines.slice(1).filter((l) => !/^It (was found|came back|closed and came back) /.test(l)) };
}
const UNKNOWN = 'The app does not know whether somebody did something on the PC. Please check that the kiosk works.';
const quietly = async (job) => { const keep = console.warn; console.warn = () => {}; try { return await job(); } finally { console.warn = keep; } };

test('a fix the app started whose checks passed: said as such, and the incident closed as soon as the alarm was quiet', async () => {
    const k = kiosk({ mode: 'auto' });
    await wentDown(k);
    await k.run(30);
    const out = said(k);
    assert.deepEqual(out, {
        subject: 'Fixed',
        times: ['It was found at 23 Dec 2026, 9:10 am and the incident closed at 23 Dec 2026, 9:24 am (Singapore time), 14 minutes later. It has stayed closed for 10 minutes.'],
        story: ['At 9:10 am the app ran the fix "Start the kiosk server" by itself, and the checks right after it found the kiosk server working.',
            'The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself, 14 minutes after the fix ran.']
    });
});

test('a fix the app started whose checks failed, then a quiet closing: the fix gets no credit', async () => {
    const k = kiosk({ mode: 'auto' });
    k.w.dieAtProbe = 3;
    await wentDown(k);
    k.w.dieAtProbe = null;
    k.w.up = true; // somebody started it again on the PC
    await k.run(30);
    assert.deepEqual(said(k).story, [
        'At 9:10 am the app ran the fix "Start the kiosk server" by itself, but the checks right after it failed: the kiosk server did not answer every time.',
        `The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself, 14 minutes after the fix ran. The app cannot say that the fix ended the fault. ${UNKNOWN}`
    ]);
});

test('the checks after a fix that found the server up but its wall page down say which of the two it was', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    k.w.wallOk = false;
    await k.fixer.run(row.id, 'start-kiosk', 'jane');
    await k.run(30);
    const out = said(k);
    assert.match(out.story[0], /^At 9:10 am jane approved the fix "Start the kiosk server", but the checks right after it failed: the kiosk server answered, but its wall page or the data for it did not load\.$/);
    assert.equal(out.subject, 'Closed', 'the wall may still be dark');
    assert.match(out.story[1], /The alarm only asks whether the kiosk server answers, so please look at the wall screen\.$/);
});

test('a check after the fix with no result, or one that cannot be read, is not known and never a success', async () => {
    const k = kiosk({ mode: 'auto' });
    k.w.lose = (type) => type === 'fix-verified'; // the timeline could not be written, or the server restarted
    await quietly(() => wentDown(k));
    await k.run(30);
    const out = said(k).story;
    assert.equal(out[0], 'At 9:10 am the app ran the fix "Start the kiosk server" by itself. The start went through, but no clear result of the checks after it is recorded, so it is not known whether the kiosk server stayed up.');
    assert.match(out[1], /The app cannot say that the fix ended the fault\./);
    const at = (minute) => iso(START + minute * MINUTE);
    for (const detail of [null, 'broken', {}, { ok: 'true' }, { ok: 1 }, { ok: null }, { fix: 'start-kiosk', attempt: 'a1', wall: true }]) {
        const text = howFixed({ resolved_by: 'auto', last_seen_at: at(6) }, [
            { id: 1, at: at(0), type: 'opened', detail: {} },
            { id: 2, at: at(5), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, attempt: 'a1' } },
            { id: 3, at: at(5.5), type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, message: 'Server started successfully', attempt: 'a1' } },
            { id: 4, at: at(7), type: 'fix-verified', detail },
            { id: 5, at: at(17), type: 'resolved', detail: { auto: true } }
        ], at(0));
        assert.match(text, /so it is not known whether the kiosk server stayed up/, JSON.stringify(detail));
        assert.match(text, /cannot say that the fix ended the fault/, JSON.stringify(detail));
    }
});

test('a fix an admin approved names the admin and what the checks found', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    await k.fixer.run(row.id, 'start-kiosk', 'jane');
    await k.run(30);
    const out = said(k);
    assert.equal(out.subject, 'Fixed');
    assert.deepEqual(out.story, [
        'At 9:10 am jane approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working.',
        'The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself, 14 minutes after the fix ran.'
    ]);
});

test('a start that failed, one that never answered and one that found the server already running', async () => {
    const failed = kiosk({ mode: 'auto' });
    failed.w.start = () => ({ success: false, error: 'Kiosk server did not become reachable within 30 seconds of the start command' });
    await wentDown(failed);
    failed.w.up = true;
    await failed.run(30);
    assert.equal(said(failed).story[0], 'At 9:10 am the app ran the fix "Start the kiosk server" by itself, but the start is recorded as failed: Kiosk server did not become reachable within 30 seconds of the start command.');
    assert.match(said(failed).story[1], /The app cannot say that the fix ended the fault\./);

    const silent = kiosk({ mode: 'auto' });
    silent.w.start = () => new Promise(() => {}); // the admin server stopped in the middle of the start
    await wentDown(silent);
    silent.w.up = true;
    await silent.run(30);
    assert.equal(said(silent).story[0], 'At 9:10 am the app ran the fix "Start the kiosk server" by itself, but no clear result of the start is recorded, so it is not known whether it helped.');

    const running = kiosk();
    const row = await wentDown(running);
    running.w.up = true; // it came back before jane pressed Approve
    running.w.start = () => ({ success: true, message: 'Server is already running' });
    await running.fixer.run(row.id, 'start-kiosk', 'jane');
    await running.run(30);
    assert.equal(said(running).story[0], 'At 9:10 am jane approved the fix "Start the kiosk server", but the kiosk server was already running, so nothing was started. The checks right after that found it working.');
    assert.match(said(running).story[1], /The app cannot say that the fix ended the fault\./);
    const control = fs.readFileSync(path.join(__dirname, '../../backend/features/serverControl/control.js'), 'utf8');
    assert.ok(control.includes("message: 'Server is already running'"), 'the start still reports it with these words');
});

test('an incident that closed long after a fix does not credit it, and says how long after', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    await k.fixer.run(row.id, 'start-kiosk', 'jane'); // the start worked and its checks passed
    await k.run(3);
    k.w.up = false; // then the kiosk server fell over again
    await k.run(50);
    k.w.up = true; // and somebody started it on the PC
    await k.run(30);
    assert.deepEqual((await k.store.events(row.id)).filter((e) => e.type === 'fix-verified').map((e) => e.detail.ok), [true]);
    assert.deepEqual(said(k).story, [
        'At 9:10 am jane approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working.',
        `The alarm was last on at 10:04 am. It stayed quiet after that, so the incident closed by itself, 1 hour 4 min after the fix ran. The app cannot say that the fix ended the fault. ${UNKNOWN}`
    ]);
});

test('a fix whose kiosk server was down again at the next health check gets no credit, whenever it was approved', async () => {
    // approved in the last minute before the 9:15 health check, the times cannot tell it from a fix that held: the
    // email then says when the alarm was last on, so it still claims nothing that is not recorded
    for (const [wait, dies, says] of [
        [1, true, /^The alarm was last on at 9:19 am\. It stayed quiet .* The app cannot say that the fix ended the fault\./], [4, true, /^The alarm was last on at 9:19 am\. It stayed quiet after that/],
        [1, false, /^The alarm was last on at 9:14 am\. It stayed quiet after that, so the incident closed by itself, 13 minutes after the fix ran\.$/], [4, false, /^The alarm was last on at 9:14 am\. .*, 10 minutes after the fix ran\.$/]
    ]) {
        const k = kiosk();
        const row = await wentDown(k);
        await k.run(wait);
        await k.fixer.run(row.id, 'start-kiosk', 'jane');
        await flush(); // its checks pass
        if (dies) { k.w.up = false; await k.run(5 - wait); k.w.up = true; } // down again at the 9:15 health check
        await k.run(40);
        assert.match(said(k).story[1], says, `approved ${wait} minutes after the health check`);
    }
});

test('a longer quiet time in the settings gives the fix longer', async () => {
    const k = kiosk({ mode: 'auto', conf: { clearAfterMinutes: 30 } });
    await wentDown(k);
    await k.run(50);
    assert.equal(said(k).story[1], 'The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself, 34 minutes after the fix ran.');
});

test('the credit follows the times: too late, before the fix, or a clock that was set back give none', () => {
    const at = (minute) => iso(START + minute * MINUTE);
    const story = ({ closed, seen = 6, ids = true, conf }) => {
        const events = [
            { at: at(0), type: 'opened', detail: {} },
            { at: at(5), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, attempt: 'a1' } },
            { at: at(5.5), type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, attempt: 'a1' } },
            { at: at(6.5), type: 'fix-verified', detail: { fix: 'start-kiosk', ok: true, service: true, wall: true, attempt: 'a1' } },
            { at: at(closed), type: 'resolved', detail: { auto: true } }
        ].map((e, i) => (ids ? { id: i + 1, ...e } : e));
        return howFixed({ resolved_by: 'auto', last_seen_at: Number.isNaN(seen) ? null : at(seen) }, events, at(0), conf);
    };
    const credited = /closed by itself, [^.]* after the fix ran\.$/;
    assert.match(story({ closed: 23 }), credited, '18 minutes: 5 for the health check, 10 quiet, 3 to spare');
    assert.doesNotMatch(story({ closed: 23.5 }), credited);
    assert.match(story({ closed: 125 }), /closed by itself, 2 hours after the fix ran\. The app cannot say that the fix ended the fault/);
    assert.match(story({ closed: 60, conf: { healthEverySeconds: 1800, clearAfterMinutes: 30, intervalSeconds: 60 } }), credited, 'slower settings give it longer');
    assert.doesNotMatch(story({ closed: 23, conf: { healthEverySeconds: 60, clearAfterMinutes: 1, intervalSeconds: 60 } }), credited, 'and faster ones less');
    assert.doesNotMatch(story({ closed: 13, seen: 2 }), credited, 'the alarm was quiet before the fix ran');
    assert.doesNotMatch(story({ closed: 19, seen: NaN }), credited, 'when the alarm was last on is not recorded');
    const back = story({ closed: -30 });
    assert.doesNotMatch(back, credited);
    assert.doesNotMatch(back, /after the fix ran|NaN|-\d/, 'no made up time when the clock was set back');
    assert.match(back, /jane approved the fix/, 'the event order still finds the fix');
});

test('no fix: a quiet closing says only that, for the kiosk server and for a visitor path step', async () => {
    const k = kiosk();
    await wentDown(k);
    k.w.up = true;
    await k.run(30);
    assert.deepEqual(said(k).story, [`The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself. No fix was run from this incident. ${UNKNOWN}`]);

    const p = kiosk();
    await p.run(3);
    p.w.pathDown = 'start';
    await p.run(8);
    p.w.pathDown = null;
    await p.run(30);
    const out = said(p);
    assert.equal(out.subject, 'Fixed');
    assert.deepEqual(out.story, [`The alarm was last on at 9:14 am. It stayed quiet after that, so the incident closed by itself. No fix was run from this incident. ${UNKNOWN}`]);
});

test('a fault that lasts over closing time: the email does not call the hours in which nothing looked quiet', async () => {
    const k = kiosk();
    await wentDown(k);
    k.w.quiet = true; // closed hours from 9:11 am: the alarm is not looked at
    await k.run(600);
    k.w.up = true;
    await k.run(20);
    k.w.quiet = false;
    await k.run(12);
    assert.deepEqual(said(k).story, [`The alarm was last on at 9:10 am. After that the app did not look at this alarm for a while (for example closed hours, or the PC was off). When it looked again the alarm was off, so the incident closed by itself. No fix was run from this incident. ${UNKNOWN}`]);
});

test('a dry run or a run on a test incident is not a fix that ran', async () => {
    const k = kiosk({ mode: 'auto', automation: 'dry-run' });
    const row = await wentDown(k);
    k.w.up = true;
    await k.run(30);
    assert.ok((await k.types(row.id)).includes('fix'), 'the dry run is on the timeline');
    assert.match(said(k).story[0], /No fix was run from this incident\./);
});

test('an admin who closes it is named with the note, after the fix that ran before it', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    await k.fixer.run(row.id, 'start-kiosk', 'jane');
    await k.run(6);
    await k.engine.resolve(row.id, 'omar', 'replaced the power cable');
    await k.run(12);
    const out = said(k);
    assert.equal(out.subject, 'Fixed');
    assert.deepEqual(out.story, [
        'At 9:10 am jane approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working.',
        'At 9:16 am omar marked it as fixed. Their note: "replaced the power cable"'
    ]);
});

test('a false alarm is closed, not fixed', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    await k.engine.setVerdict(row.id, 'false-alarm', 'jane');
    await k.run(12);
    assert.deepEqual([said(k).subject, said(k).story], ['Closed', ['At 9:10 am jane marked it as a false alarm, so the incident closed.']]);

    // marked after it had closed by itself: both, in that order
    const later = kiosk();
    const other = await wentDown(later);
    later.w.up = true;
    await later.run(15);
    assert.equal((await later.real()).status, 'resolved');
    await later.engine.setVerdict(other.id, 'false-alarm', 'omar');
    await later.run(12);
    assert.equal(said(later).subject, 'Closed');
    assert.match(said(later).story[0], /^The alarm was last on at 9:14 am\./);
    assert.equal(said(later).story[1], 'At 9:25 am omar marked it as a false alarm.');

    // marked, but the server stopped before the incident was closed: it closed by itself later, so the mark comes first
    const at = (minute) => iso(START + minute * MINUTE);
    const first = howFixed({ resolved_by: 'auto', verdict: 'false-alarm', verdict_by: 'omar', verdict_at: at(5) }, [
        { id: 1, at: at(0), type: 'opened', detail: {} }, { id: 2, at: at(5), type: 'verdict', detail: { by: 'omar', verdict: 'false-alarm' } }, { id: 3, at: at(30), type: 'resolved', detail: { auto: true } }
    ], at(0));
    assert.match(first, /^At 9:05 am omar marked it as a false alarm\. The alarm stayed quiet, so the incident closed by itself\./);

    // the mark was taken back before the email: nobody said it was fixed, and it is not a false alarm any more
    const changed = kiosk();
    const third = await wentDown(changed);
    changed.w.up = true;
    await changed.run(5);
    await changed.engine.setVerdict(third.id, 'false-alarm', 'jane');
    await changed.engine.setVerdict(third.id, 'correct', 'jane');
    await changed.run(12);
    assert.deepEqual([said(changed).subject, said(changed).story], ['Closed', ['At 9:15 am jane marked it as a false alarm, so the incident closed. That mark was changed later.']]);
});

test('a detector that was switched off closes the incident, and the email does not call that fixed', async () => {
    const k = kiosk();
    await wentDown(k);
    k.w.off.push('services');
    await k.run(12);
    const out = said(k);
    assert.equal(out.subject, 'Closed');
    assert.deepEqual(out.story, ['Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone. Please check that the kiosk works.']);
});

test('a fault that comes back inside the 10 minutes: the email covers the last time and says so', async () => {
    const k = kiosk({ mode: 'auto' });
    const row = await wentDown(k); // the first start worked
    k.w.start = () => new Promise(() => {});
    await k.run(14); // closed at 9:24
    assert.equal((await k.real()).status, 'resolved');
    k.w.up = false;
    await k.run(8); // open again, as the same incident
    assert.equal((await k.real()).id, row.id);
    k.w.up = true;
    await k.run(30);
    assert.equal(k.mails('Fault').length, 1);
    const out = said(k);
    assert.equal(out.times[0], 'It closed and came back once after the first email. This email is about the last time.');
    assert.match(out.times[1], /^It came back at 23 Dec 2026, 9:30 am and the incident closed at /);
    assert.ok(!out.story.join(' ').includes('9:10 am'), 'the fix of the first time is not told as the fix of the last one');

    // and with no fix the second time
    const quiet = howFixed({ resolved_by: 'auto' }, [
        { id: 1, at: iso(START), type: 'opened', detail: {} }, { id: 2, at: iso(START + MINUTE), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', attempt: 'a' } },
        { id: 3, at: iso(START + 15 * MINUTE), type: 'resolved', detail: { auto: true } }, { id: 4, at: iso(START + 20 * MINUTE), type: 'reopened', detail: {} },
        { id: 5, at: iso(START + 40 * MINUTE), type: 'resolved', detail: { auto: true } }
    ], iso(START + 20 * MINUTE));
    assert.equal(quiet, `The alarm stayed quiet, so the incident closed by itself. No fix was run from this incident since it came back. ${UNKNOWN}`);
});

test('a fault that comes back after its closing email is a new one: found, not came back', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    k.w.up = true;
    await k.run(34); // closed at 9:24, mailed at 9:34
    assert.equal(k.mails('Fixed').length, 1);
    k.w.up = false;
    await k.run(40); // the same incident opens again, and its email waits until an hour after the first one
    assert.equal((await k.real()).id, row.id);
    assert.equal(k.mails('Fault').length, 2);
    k.w.up = true;
    await k.run(30);
    assert.equal(k.mails('Fixed').length, 2);
    assert.equal(said(k).times.length, 1);
    assert.match(said(k).times[0], /^It was found at 23 Dec 2026, 9:50 am and the incident closed at /);
    assert.match(said(k).story[0], /No fix was run from this incident since it came back\./);
});

test('an incident that closed and came back between two checks of the emails is told from its last opening', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    k.w.start = () => ({ success: false, error: 'Failed to start server' });
    await k.fixer.run(row.id, 'start-kiosk', 'jane');
    await flush();
    await k.engine.resolve(row.id, 'jane', 'looked fine');
    k.w.t += 1000;
    await k.engine.tick(); // still down: open again at once
    k.w.up = true;
    k.w.t += 1000;
    await k.engine.resolve(row.id, 'omar', 'started it on the PC');
    k.w.runs.push({ at: k.w.t, results: [{ key: 'kiosk', status: 'ok' }] });
    await k.run(14);
    const out = said(k);
    assert.deepEqual(out.story, ['At 9:10 am omar marked it as fixed. Their note: "started it on the PC"']);
    assert.match(out.times[0], /^It closed and came back once/);
});

test('the same fault open again as a new incident: the email says so and does not call it fixed', async () => {
    const k = kiosk({ conf: { cooldownMinutes: 0 } }); // no cooldown: a fault that comes back opens a new incident
    const row = await wentDown(k);
    await k.engine.resolve(row.id, 'jane', 'restarted the PC'); // but it is still down
    await k.run(12);
    const open = (await k.store.listOpen())[0];
    assert.notEqual(open.id, row.id);
    const out = said(k);
    assert.equal(out.subject, 'Closed');
    assert.ok(out.times[0].endsWith(`The same fault is open again now, as incident ${open.id}.`), out.times[0]);

    // also when it came back as a warning: the questions load again, but there are none
    const p = kiosk({ conf: { cooldownMinutes: 0 } });
    await p.run(3);
    p.w.pathDown = 'questions';
    await p.run(8);
    const first = await p.real();
    assert.equal(first.severity, 'critical');
    p.w.pathState = 'warn';
    await p.run(5);
    await p.engine.resolve(first.id, 'jane', null);
    await p.run(12);
    const warning = (await p.store.listOpen())[0];
    assert.equal(warning.severity, 'warn');
    assert.equal(said(p).subject, 'Closed');
    assert.ok(said(p).times[0].endsWith(`The same fault is open again now, as incident ${warning.id}.`), said(p).times[0]);
});

test('events that are missing: the row still says who closed it, and an empty timeline is said', async () => {
    const k = kiosk();
    const row = await wentDown(k);
    k.w.up = true;
    await k.run(5);
    k.w.lose = (type) => type === 'resolved';
    await assert.rejects(k.engine.resolve(row.id, 'jane', 'restarted it')); // the row was saved, its event was not
    k.w.lose = () => false;
    await k.run(12);
    assert.deepEqual(said(k).story, ['At 9:15 am jane marked it as fixed. Their note: "restarted it"']);

    const f = kiosk();
    const fRow = await wentDown(f);
    f.w.up = true;
    await f.run(5);
    f.w.lose = (type) => type === 'resolved';
    await assert.rejects(f.engine.setVerdict(fRow.id, 'false-alarm', 'jane'));
    f.w.lose = () => false;
    await f.run(12);
    assert.deepEqual([said(f).subject, said(f).story], ['Closed', ['At 9:15 am jane marked it as a false alarm, so the incident closed.']]);

    const m = kiosk();
    const mRow = await wentDown(m);
    m.w.up = true;
    await m.run(15);
    m.w.lose = (type) => type === 'verdict';
    await assert.rejects(m.engine.setVerdict(mRow.id, 'false-alarm', 'jane'));
    m.w.lose = () => false;
    await m.run(12);
    assert.equal(said(m).subject, 'Closed');
    assert.equal(said(m).story[1], 'At 9:25 am jane marked it as a false alarm.');

    const at = iso(START);
    assert.equal(endingOf({ resolved_by: null, resolved_at: at }, [], at).fixed, false);
    assert.equal(howFixed({ resolved_by: 'auto', resolved_at: at }, [], at), 'The alarm stayed quiet, so the incident closed by itself. Its timeline is empty, so the app cannot say what was done about it.');
    assert.equal(howFixed({ resolved_by: null, resolved_at: at }, [], at), 'It is not recorded who or what closed the incident.');
    assert.match(howFixed({ resolved_by: 'auto' }, [{ id: 1, at, type: 'opened', detail: {} }, { id: 2, at, type: 'fix', detail: null }, { id: 3, at, type: 'resolved', detail: { auto: true } }], at),
        /^A fix ran at 9:00 am, but its details cannot be read, so it is not known what it did\. .*cannot say that the fix ended the fault/);
});

test('the checks of one run never count for another, and two results that differ are not a success', async () => {
    const at = (minute) => iso(START + minute * MINUTE);
    const run = (id, minute, attempt) => ({ id, at: at(minute), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, attempt } });
    const done = (id, minute, attempt, ok = true) => ({ id, at: at(minute), type: 'fix-done', detail: { fix: 'start-kiosk', ok, attempt } });
    const check = (id, minute, attempt, ok = true) => ({ id, at: at(minute), type: 'fix-verified', detail: { fix: 'start-kiosk', ok, service: ok, wall: ok, attempt } });
    const opened = { id: 1, at: at(0), type: 'opened', detail: {} };
    const end = { id: 99, at: at(20), type: 'resolved', detail: { auto: true } };
    const text = (events) => howFixed({ resolved_by: 'auto', last_seen_at: at(12) }, [opened, ...events, end], at(0));
    // the check of the first run arrives after the second run began
    const late = text([run(2, 1, 'a'), done(3, 1.5, 'a'), run(4, 7, 'b'), check(5, 8, 'a'), done(6, 7.5, 'b')]);
    assert.match(late, /^At 9:01 am jane approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working\. At 9:07 am jane approved the fix "Start the kiosk server"\. The start went through, but no clear result/);
    // without attempt ids the events count for the run they follow
    const old = text([run(2, 1), done(3, 1.5), check(4, 2, undefined, false), run(5, 7), done(6, 7.5), check(7, 8)]);
    assert.match(old, /^At 9:01 am .* but the checks right after it failed.* At 9:07 am .*, and the checks right after it found the kiosk server working\./);
    const other = text([run(2, 1), done(3, 1.5), check(4, 2), run(5, 7), done(6, 7.5), check(7, 8, undefined, false)]);
    assert.match(other, /^At 9:01 am [^.]*, and the checks right after it found the kiosk server working\. At 9:07 am [^.]* but the checks right after it failed/);
    assert.match(text([run(2, 7, 'b'), done(3, 7.5, 'b'), check(4, 8, 'b'), check(5, 8, 'b', false)]), /but the checks right after it failed/);
    assert.match(text([run(2, 7, 'b'), done(3, 7.5, 'b'), done(4, 7.5, 'b', false)]), /no clear result of the start is recorded/);
    // more than two runs: the last two, and how many there were
    const many = text([run(2, 1, 'a'), done(3, 1, 'a', false), run(4, 5, 'b'), done(5, 5, 'b', false), run(6, 7, 'c'), done(7, 7, 'c'), check(8, 8, 'c')]);
    assert.match(many, /^A fix ran 3 times\. These are the last 2 runs\. At 9:05 am .* At 9:07 am /);

    // the real fixer: the result of a good start could not be written, so it wrote a failed one; its checks still passed
    const k = kiosk({ mode: 'auto' });
    k.w.lose = (type, detail) => type === 'fix-done' && detail.ok === true;
    const row = await wentDown(k);
    await k.run(30);
    assert.deepEqual((await k.store.events(row.id)).filter((e) => e.type.startsWith('fix-')).map((e) => [e.type, e.detail.ok]), [['fix-done', false], ['fix-verified', true]]);
    assert.match(said(k).story[0], /and the checks right after it found the kiosk server working\.$/);
});

test('the events of the episode are found by the order they were written, and by time when the opening is missing', () => {
    const at = (minute) => iso(START + minute * MINUTE);
    const fix = (id, minute, more = {}) => [
        { id, at: at(minute), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, attempt: 'x' + id, ...more } },
        { id: id + 1, at: at(minute), type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, attempt: 'x' + id } },
        { id: id + 2, at: at(minute), type: 'fix-verified', detail: { fix: 'start-kiosk', ok: true, service: true, wall: true, attempt: 'x' + id } }
    ];
    // the PC clock was set back 30 minutes after the opening: the store hands the events out by time, so the opening is last
    const back = [...fix(2, -25), { id: 5, at: at(-10), type: 'resolved', detail: { auto: true } }, { id: 1, at: at(0), type: 'opened', detail: {} }];
    assert.match(howFixed({ resolved_by: 'auto', last_seen_at: at(-24) }, back, at(0)), /^At 8:35 am jane approved the fix "Start the kiosk server", and the checks right after it found the kiosk server working\./);
    // the event of the last opening was never written: a fix from hours before it is not told as a part of it
    const lost = [...fix(2, -300), { id: 9, at: at(15), type: 'resolved', detail: { auto: true } }];
    assert.equal(howFixed({ resolved_by: 'auto' }, lost, at(0)), `The alarm stayed quiet, so the incident closed by itself. No fix was run from this incident. ${UNKNOWN}`);
    const opened = { id: 1, at: at(0), type: 'opened', detail: {} };
    const end = { id: 9, at: at(15), type: 'resolved', detail: { auto: true } };
    assert.match(howFixed({ resolved_by: 'auto' }, [opened, ...fix(2, 1, { test: true }), end], at(0)), /No fix was run from this incident\./);
    assert.match(howFixed({ resolved_by: 'auto' }, [opened, ...fix(2, 14.9), end], at(0), { healthEverySeconds: 60, clearAfterMinutes: 1 }), /1 minute after the fix ran/);
    assert.match(howFixed({ resolved_by: 'auto', last_seen_at: at(4) }, [opened, ...fix(2, 15), end], at(0)), /closed by itself, less than a minute after the fix ran\. The app cannot say/);
});

test('times on another day carry their date, and an email that is late still says closed', async () => {
    const at = (minute) => iso(START + minute * MINUTE);
    const text = howFixed({ resolved_by: 'jane' }, [{ id: 1, at: at(0), type: 'opened', detail: {} }, { id: 2, at: at(24 * 60), type: 'resolved', detail: { by: 'jane', note: null } }], at(0));
    assert.equal(text, 'At 24 Dec 2026, 9:00 am jane marked it as fixed.');
});

test('the outage email says when the database did not answer, and that the app cannot say what brought it back', async () => {
    const { createOutage } = require('../../backend/features/aiops/outage');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'faultwords-')), 'outage.json');
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const gapMs = 5 * MINUTE;
    const outage = createOutage({ file });
    for (const minute of [0, 1, 2]) outage.failed(refused, { nowMs: START + minute * MINUTE, awakeSince: START - 60 * MINUTE, gapMs });
    const known = outage.ready({ nowMs: START + 3 * MINUTE, gapMs })[0];
    const slept = outage.ready({ nowMs: START + 600 * MINUTE, gapMs })[0];
    assert.deepEqual([known.endKnown, slept.endKnown], [true, false]);

    const k = kiosk();
    assert.equal(await k.mail.outageBack(known), true);
    const lines = k.w.sent[0].text.split('\n\n');
    assert.match(k.w.sent[0].subject, /^Fixed: Database answering again/);
    assert.deepEqual(lines.slice(0, 4), [
        'The database is answering again.',
        'It was not answering from 23 Dec 2026, 9:00 am to 23 Dec 2026, 9:03 am (Singapore time), 3 minutes.',
        'The app has no fix that starts the database, so it cannot say what brought it back. It does not know whether somebody did something on the PC.',
        'If the app could save the outage, it is on the Maintenance page as an incident.'
    ]);
    assert.equal(Object.values(fixes.FIXES).some((fix) => fix.appliesTo({ detector: 'services', kind: 'down', subject: 'database' })), false, 'there is still no fix for the database');

    const s = kiosk();
    assert.equal(await s.mail.outageBack(slept), true);
    assert.equal(s.w.sent[0].text.split('\n\n')[1], 'The first check that failed was at 23 Dec 2026, 9:00 am and the last one at 23 Dec 2026, 9:02 am (Singapore time). When it came back after that is not known.');
    assert.ok(!/minutes/.test(s.w.sent[0].text), 'no length when the end is not known');
});

test('the database answering again is only mailed while the database really answers, and is not lost', async () => {
    const record = { since: START, until: START + 5 * MINUTE, endKnown: true };
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const k = kiosk();
    await k.run(1); // the address file is written
    k.w.dbError = refused;
    assert.equal(await k.mail.outageBack(record), false);
    await k.mail.sweep();
    assert.deepEqual(k.w.sent, [], 'it does not answer now, so nobody is told that it does');
    k.w.dbError = null;
    await k.mail.sweep();
    await k.mail.sweep();
    assert.equal(k.w.sent.length, 1, 'mailed once, at the first check the database answers');
    assert.match(k.w.sent[0].subject, /^Fixed: Database answering again/);

    // one that waited goes out before a newer one, and switching the emails off drops what waits
    const conf = {};
    const n = kiosk({ conf });
    await n.run(1);
    n.w.dbError = refused;
    assert.equal(await n.mail.outageBack(record), false);
    n.w.dbError = null;
    assert.equal(await n.mail.outageBack({ since: START + 20 * MINUTE, until: START + 25 * MINUTE, endKnown: true }), true);
    await n.mail.sweep();
    assert.deepEqual(n.w.sent.map((m) => m.text.match(/not answering from .*? to .*?,.*?(?= \(Sing)/)[0]), ['not answering from 23 Dec 2026, 9:00 am to 23 Dec 2026, 9:05 am', 'not answering from 23 Dec 2026, 9:20 am to 23 Dec 2026, 9:25 am']);
    n.w.dbError = refused;
    await n.mail.outageBack({ since: START + 40 * MINUTE, until: START + 45 * MINUTE, endKnown: true });
    n.w.dbError = null;
    conf.faultEmails = false;
    await n.mail.sweep();
    conf.faultEmails = true;
    await n.mail.sweep();
    assert.equal(n.w.sent.length, 2);

    // an answer that is an error is still an answer: the saved address list is used
    const e = kiosk();
    await e.run(1);
    e.w.dbError = Object.assign(new Error('no such column'), { code: 'ER_BAD_FIELD_ERROR', sqlState: '42S22' });
    assert.equal(await e.mail.outageBack(record), true);
    assert.equal(e.w.sent.length, 1);
});

test('the words: no claim the app cannot prove, no dashes, and short enough to read', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../backend/features/aiops/faultMail.js'), 'utf8');
    const code = src.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.ok(!/fixed itself|by itself: nobody|nobody had to|and it worked|ran and worked|stayed fixed/i.test(code));
    assert.ok(!/[\u2013\u2014]/.test(src));
});
// <Jun Kai end>
