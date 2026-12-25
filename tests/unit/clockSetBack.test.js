// Owner: Role 3, Jun Kai.
// Answers that are kept for some minutes, after the clock of the PC was set back: an answer from a time still to come
// has an unknown age, so it is read again (outlook.js, archiveRoom.js, signOffTimes.js, usualTimes.js). The same for
// the disk forecast and the Hardware page is in forecastDates.test.js, for the test save in maintenanceSaveCheck.test.js.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const HOUR = 3600000;
const T0 = Date.parse('2026-12-20T02:00:00.000Z');
const feature = (name) => path.join(__dirname, '../../backend/features', name);

// the walls' feed opens the database, so usualTimes.js gets a stand in for it before it is loaded
const feed = require.resolve(feature('trace/twinFeed'));
const sent = [];
const pageQuery = async (sql, params) => { sent.push(params); return []; };
const kept = require.cache[feed];
require.cache[feed] = { id: feed, filename: feed, loaded: true, exports: { pageQuery } };
const usualTimes = require(feature('trace/usualTimes'));
if (kept) require.cache[feed] = kept; else delete require.cache[feed];

const { outlooker } = require(feature('maintenance/outlook'));
const { reader } = require(feature('maintenance/archiveRoom'));
const signOffTimes = require(feature('maintenance/signOffTimes'));

// asks at the start, half a minute later (kept) and with the clock a day back (read again)
async function reads(ask) {
    const out = [];
    for (const ms of [0, 30000, -24 * HOUR]) out.push(await ask(T0 + ms));
    return out;
}

test('the sign off outlook and the archive room are read again', async () => {
    let now = 0, n = 0;
    const outlook = outlooker({ clock: () => now, waitMs: 1000, read: async () => ({ n: ++n }) });
    assert.deepEqual(await reads(async (t) => { now = t; return (await outlook()).n; }), [1, 1, 2]);

    let looked = 0;
    const part = { enabled: true, keep: { amount: 12, unit: 'months' } };
    const room = reader({
        readSettings: () => ({ feedback: part, lostFound: part, deleteAfterArchive: true, folder: '' }), criteriaOf: () => ({ types: ['feedback'] }),
        runPreview: async () => { looked++; return { counts: { feedback: 4 }, photoBytes: 1, estimatedBytes: 1 }; },
        defaultFolder: () => path.join(__dirname, '../..'), diskNow: async () => null, uploads: async () => null, busy: () => false, clock: () => now
    });
    assert.deepEqual(await reads(async (t) => { now = t; await room(); return looked; }), [1, 1, 2]);
});

test('the usual step times are read again, for the journey sheet and for the incident file', async () => {
    assert.deepEqual(await reads(async (t) => { await usualTimes.usualTimes(undefined, { now: () => t }); return sent.length; }), [1, 1, 2]);
    assert.ok(sent[1][0].getTime() < T0, 'and up to the time it is now');

    signOffTimes.forget();
    let usual = 0;
    const win = { from: T0 - 3 * 24 * HOUR, to: T0 - 3 * 24 * HOUR + HOUR };
    const journeys = Array.from({ length: 5 }, (_, i) => ({ t: win.from + i * 60000, outcome: 'saved', feedback_id: i, line_ms: 1, gate_ms: 1, save_ms: 900, reply_ms: 1 }));
    const step = { n: 40, median: 40, p90: 60, floor: 25 };
    await reads((now) => signOffTimes.forStretch({}, { visitors: 'ok' }, { journeys, health: [] }, win,
        { now, dbCheck: () => null, readUsual: async () => { usual++; return { steps: { line: step, gate: step, save: step, reply: step } }; }, archivesIn: async () => [] }));
    assert.equal(usual, 2);
    signOffTimes.forget();
});
// <Jun Kai end>
