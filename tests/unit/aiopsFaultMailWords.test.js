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
const { createFaultMail, howFixed } = require('../../backend/features/aiops/faultMail');

const MINUTE = 60 * 1000;
const START = Date.parse('2026-12-23T01:00:00.000Z'); // 9:00 am in Singapore
const iso = (t) => new Date(t).toISOString();
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)); };

// up: whether the kiosk server answers. pathDown: a visitor path step that fails. mode: ask, delayed or auto
function kiosk({ mode = 'ask', automation = 'on', conf = {}, verify = true, up = true } = {}) {
    const w = { t: START, up, pathDown: null, runs: [], pathRuns: [], sent: [], probes: 0, dieAtProbe: null, wallOk: true, start: null, off: [], minute: 0 };
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'faultwords-'));
    const store = incidents.memoryStore();
    const now = () => new Date(w.t);
    const current = () => ({
        ...settings.DEFAULTS, quietHours: false, faultEmails: true, fixes: { 'start-kiosk': mode }, ...conf,
        detectors: Object.fromEntries(settings.DETECTORS.map((d) => [d.key, { enabled: ['services', 'path'].includes(d.key) && !w.off.includes(d.key), sensitivity: 3 }]))
    });
    const engine = incidents.createEngine({
        store, now, settings: current,
        load: async () => ({ now: w.t, health: { runs: w.runs, everySeconds: 300 }, path: { runs: w.pathRuns, intervalSeconds: 300, lastRunAt: w.pathRuns.length ? w.pathRuns[w.pathRuns.length - 1].at : null } })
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
        recipients: async () => ['a@example.com'], ready: async () => true,
        send: async (message) => { w.sent.push(message); return { success: true }; }, linkBase: () => ''
    });
    // one minute of the server: a health check and a path check every 5 minutes, then the check of the detection, the
    // fixes and the emails, in the order engine.js runs them
    async function minute() {
        w.t = START + (w.minute++) * MINUTE;
        if ((w.minute - 1) % 5 === 0) {
            w.runs.push({ at: w.t, results: [{ key: 'kiosk', status: w.up ? 'ok' : 'down', summary: w.up ? 'Reachable' : 'Not reachable' }, { key: 'database', status: 'ok', latencyMs: 2 }] });
            w.pathRuns.push({ at: iso(w.t), steps: ['start', 'db', 'questions', 'save'].map((key) => ({ key, state: key === w.pathDown ? 'down' : 'ok', summary: '' })) });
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
// <Jun Kai end>
