// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page says happens next with the fix of an open incident (miNext in
// maintenanceIncidents.js). Every state the server can send goes through the two real routes and the real page, and the
// real fixer then runs on from the same moment, so the words are held against what really happens.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryStore } = require('../../backend/features/aiops/incidents');
const { createFixer } = require('../../backend/features/aiops/fixes');
const settings = require('../../backend/features/aiops/settings');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const routes = incidentRoutes();
const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
const MIN = 60000;
const at = (minute) => new Date(START + minute * MIN).toISOString();
const clock = (minute) => `9:${String(minute).padStart(2, '0')} am`;
const LABEL = 'Start the kiosk server';

const pages = {}; // one page for each time it is opened

// Runs of the fix that did not help, as they stand on the timeline: by itself, or approved by jane. back: the incident came back at 9:05
const RUNS = { none: [], one: [[4, true]], two: [[2, true], [13, true]], approved: [[17, false]], back: [[1, true], [3, true]] };

// The page at 9:18 (or another minute) for one state, and when a run by itself really starts after that: the fixer is asked every minute for
// the next 40 minutes while the kiosk server stays down (null: never)
async function play({ mode, automation, offer = true, runs = 'none', status = 'open', enabled = true, wanted = true, lastStart = 0, failed = true, checks = '', unread = false, test: isTest = false }, now = 18) {
    const conf = { ...settings.DEFAULTS, enabled, offerFixes: offer, fixes: { 'start-kiosk': mode }, fixDelayMinutes: 25 };
    const store = memoryStore();
    const id = await store.insert({ fingerprint: `${isTest ? 'test:' : ''}services:down:kiosk`, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1, verdict: null, status, opened_at: at(0), last_seen_at: at(now) });
    await store.addEvent(id, 'opened', {}, at(0));
    for (const [minute, automatic] of RUNS[runs]) {
        await store.addEvent(id, 'fix', { fix: 'start-kiosk', by: automatic ? 'automatic' : 'jane', automatic, test: false, dryRun: false, attempt: `a${minute}` }, at(minute));
        await store.addEvent(id, 'fix-done', { fix: 'start-kiosk', ok: !failed || !!checks, message: failed && !checks ? 'Failed to start server' : 'Server started successfully', attempt: `a${minute}` }, at(minute));
        if (checks) await store.addEvent(id, 'fix-verified', { fix: 'start-kiosk', ok: false, action: true, service: checks === 'wall', wall: false, attempt: `a${minute}` }, at(minute));
    }
    if (runs === 'back') await store.addEvent(id, 'reopened', {}, at(5));
    const realNow = Date.now, before = process.env.KIOSK_AUTOMATION;
    Object.assign(routes.engine, { conf, fixer: null, kioskWanted: () => wanted });
    routes.control.lastStartAttempt = () => (lastStart ? START + lastStart * MIN : 0);
    process.env.KIOSK_AUTOMATION = automation;
    Date.now = () => START + now * MIN;
    try {
        const read = unread ? { ...store, events: async () => { throw new Error('Connection lost'); } } : store;
        const row = (await routes.list(read))[0], card = await routes.card(store, id);
        const page = (pages[now] = pages[now] || incidentPage(Date.now())), said = page.show(row, card);
        let minute = now, ran = null;
        const fixer = createFixer({ store, settings: () => conf, now: () => new Date(START + minute * MIN), automation: () => automation, allowAuto: () => wanted, lastAttempt: routes.control.lastStartAttempt,
            stillNeeded: { 'start-kiosk': async () => checks !== 'wall' || !RUNS[runs].length || runs === 'back' }, // that one asks whether the kiosk server runs
            actions: { 'start-kiosk': async () => { ran = minute; return { success: false, error: 'Failed to start server' }; } } });
        const warn = console.warn;
        console.warn = () => {};
        try {
            // the checks, and with them the fixer, stand still while the anomaly detection is switched off
            for (; enabled && ran === null && minute < now + 40; minute++) { await fixer.sweep(); await new Promise((done) => setImmediate(done)); }
        } finally { console.warn = warn; }
        return { row, card, page, said, ran };
    } finally {
        Date.now = realNow;
        if (before === undefined) delete process.env.KIOSK_AUTOMATION;
        else process.env.KIOSK_AUTOMATION = before;
    }
}
// what a text promises: the minute a run by itself starts, or null when it names none
const promised = (text, now) => (/runs by itself at the next check/.test(text) ? now : /runs by itself not before 9:(\d\d) am/.test(text) ? Number(text.match(/not before 9:(\d\d) am/)[1]) : null);

test('the band and the panel say the same about the next run by itself, and it is what the fixer then does', async () => {
    let states = 0;
    const seen = new Set();
    for (const mode of ['ask', 'delayed', 'auto']) for (const automation of ['on', 'off', 'dry-run']) for (const runs of Object.keys(RUNS)) for (const status of ['open', 'acknowledged'])
        for (const more of [{}, { failed: false }, { checks: 'server' }, { checks: 'wall' }, { offer: false }, { enabled: false }, { wanted: false }, { lastStart: 17 }, { test: true }]) {
            const state = { mode, automation, runs, status, ...more }, now = more.failed === false ? 35 : 18;
            const { row, card, page, said, ran } = await play(state, now), name = JSON.stringify(state);
            states++;
            // the list reads the timeline only for a fix that may run by itself
            if (row.fix && (more.test || automation !== 'on' || mode === 'ask')) assert.equal(row.fix.limits, null);
            // a start that went through and did not fail its checks is still being looked at, so neither place names a next run yet
            const due = row.fix && row.fix.state === 'started' && !row.fix.check ? null : ran;
            const none = page.show(row, { ...card, fix: null });
            for (const [which, view] of [['with the story of the incident', said], ['before that story is loaded', { ...none, panel: said.panel, fix: said.fix }]]) {
                // a fix that is not on offer, and a test incident, have no sentence of their own in the band
                const band = view.band ? view.band[0] : '';
                if (!more.test) assert.equal(promised(band, now), due, `${name}, the band ${which}: ${band}`);
                assert.equal(promised(view.fix, now), due, `${name}, the panel: ${view.fix}`);
                assert.ok(band.length <= 200, `two lines at most: ${band}`);
                seen.add(band);
            }
            // the short words of the list and of the head of the file never say that it only waits for approval then
            for (const text of [said.feed, said.file]) assert.ok(due === null || !text.includes('waits for approval'), text);
            if (row.fix && row.fix.state === 'offer') assert.ok(said.feed.endsWith(due === null ? `The fix "${LABEL}" waits for approval.` : `The fix "${LABEL}" is set to run by itself.`), said.feed);
        }
    assert.equal(states, 3 * 3 * 5 * 2 * 9);
    for (const words of [
        `The fix "${LABEL}" waits for a System Admin to approve it.`,
        `The fix "${LABEL}" runs by itself at the next check, if the kiosk server still does not answer.`,
        `If nobody approves it, the fix "${LABEL}" runs by itself not before ${clock(25)}.`,
        `The fix "${LABEL}" ran by itself 2 times and the incident is still open, so it waits for a System Admin now.`,
        `The fix "${LABEL}" does not run by itself now, because the incident was acknowledged. A System Admin can approve it.`,
        `The fix "${LABEL}" does not run by itself while anomaly detection is switched off. A System Admin can approve it.`,
        `The fix "${LABEL}" does not run by itself while Operating Hours keep the kiosk closed or cannot be read. A System Admin can approve it.`,
        `The fix "${LABEL}": the start is recorded as failed. This one needs a person.`,
        `The fix "${LABEL}": the start is recorded as failed. If nobody approves it, it runs by itself not before ${clock(22)}.`,
        'Found at 9:00 am. This one needs a person.'
    ]) assert.ok(seen.has(words), `${words}\nnot in:\n${[...seen].join('\n')}`);
});

test('a story from before the last runs gives way to the newer row, and what could not be read is not promised', async () => {
    const auto = { mode: 'auto', automation: 'on', failed: false };
    const old = await play({ ...auto, runs: 'none' }, 35), used = await play({ ...auto, runs: 'two' }, 35);
    assert.match(old.said.band[0], /runs by itself at the next check/);
    // the panel was closed, so nothing read the story again while the two runs went by
    const late = used.page.show(used.row, { ...old.card, incident: used.card.incident }, true);
    assert.equal(late.band[0], `The fix "${LABEL}" ran by itself 2 times and the incident is still open, so it waits for a System Admin now.`);
    assert.ok(late.fix.includes('It ran by itself 2 times and the incident is still open') && late.fix.includes('How this fix works'), late.fix);
    const lost = await play({ ...auto, unread: true }), band = lost.page.show(lost.row, { ...lost.card, fix: null }, true).band[0];
    assert.equal(lost.row.fix.limits, null, 'the rest of the list still comes');
    assert.ok(lost.said.feed.endsWith(`The fix "${LABEL}" is ready.`), lost.said.feed);
    assert.equal(band, `Whether the fix "${LABEL}" still runs by itself could not be read. A System Admin can approve it.`);
});

test('at the very minute a run by itself is due, it is told as the next check', async () => {
    const { said, ran } = await play({ mode: 'delayed', automation: 'on' }, 25);
    assert.equal(ran, 25);
    for (const text of [said.band[0], said.fix]) assert.match(text, /runs by itself at the next check/);
});

test('what the older story knows about a run stays while the row tells the same run, and goes with the next one', async () => {
    const { row, card, page, said } = await play({ mode: 'auto', automation: 'on', runs: 'one' });
    assert.match(said.fix, /Failed to start server\. What to try next Look at the wall screen.* For the technical team Open the logs folder .* It runs by itself at the next check, if the kiosk server still does not answer\./);
    assert.equal(page.show(row, card, true).fix, said.fix);
    const later = page.show({ ...row, fix: { ...row.fix, at: at(17) }, fixRun: { ...row.fixRun, at: at(17) } }, card, true).fix;
    assert.ok(later.startsWith('Fix ran by itself The start is recorded as failed. The fix &quot;Start the kiosk server&quot; ran at 9:17 am. What to try next'), later);
    const omar = { ...row.fixRun, at: at(17), by: 'omar', automatic: false };
    assert.match(page.show({ ...row, fix: { ...row.fix, at: at(17) }, fixRun: omar }, card, true).fix, /^Approved by omar The start is recorded as failed\./);
});

test('a dry run leaves the fix waiting for an approval, with its button', async () => {
    const { said } = await play({ mode: 'auto', automation: 'dry-run' });
    assert.match(said.fix, /^Start the kiosk server Fixes need approval, so it waits for you\. Approve and start/);
});
// <Jun Kai end>
