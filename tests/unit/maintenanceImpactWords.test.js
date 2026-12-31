// Owner: Role 3, Jun Kai.
// Unit tests for the words of the impact receipt (frontend/admin/js/maintenanceImpact.js): section 3 "What visitors
// met" and the proof from visitors in section 2. They word the server's counts only, never a guess of missed visitors.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceImpact.js'), 'utf8');
const words = vm.runInThisContext(`${src}\nmaintenanceImpact;`, { filename: 'maintenanceImpact.js' });

const MIN = 60 * 1000;
const ctx = { test: false, short: (s) => Math.round(s / 60) + ' min', clock: (ms) => new Date(ms).toISOString().slice(11, 16) };
const T = Date.parse('2026-12-14T16:10:00.000Z');
const base = (over = {}) => ({ open: false, cut: false, visitors: 'ok', journeysCut: false,
    during: { received: 0, saved: 0, limit: 0, failed: 0, emailsSent: 0, emailsFailed: 0, slowestMs: null },
    opening: { openMs: 60 * MIN, closedMs: 0, unknownMs: 0, tabletsMin: 2, tabletsMax: 2, tabletsKnown: 2 }, after: null, ...over });

test('a quiet incident says that the records show none, and never turns it into missed visitors', () => {
    const out = words.during(base(), ctx);
    assert.equal(out.lead, 'The records show no visitor sign off that came in or was saved while this incident was open.');
    assert.deepEqual(out.soft, [words.QUIET]);
    assert.ok(out.lines.includes('The kiosk was meant to be open the whole time. 2 of 2 known devices had the feedback page open.'));
    assert.ok(!JSON.stringify(out).match(/missed|lost \d|would have/i));
});

test('the counts are worded with what happened to each sign off', () => {
    const out = words.during(base({ during: { received: 5, saved: 2, limit: 1, failed: 2, emailsSent: 2, emailsFailed: 1, slowestMs: 8400 } }), ctx);
    assert.equal(out.lead, '2 of 5 sign offs sent while this incident was open were saved.');
    const errors = (saved, answeredError) => words.during(base({ during: { ...base().during, received: saved, saved, answeredError } }), ctx).lines[0];
    assert.match(errors(3, 2), /^2 of the saved ones got an error as the answer after the save\. No thank you email is recorded for them, and/);
    assert.match(errors(3, 1), /^1 of the saved ones got .* is recorded for it, and/);
    // staff sent the email of some of them later
    const after = (answeredError, more) => words.during(base({ during: { ...base().during, received: 9, saved: 9, answeredError, ...more } }), ctx).lines[0].split(' after the save. ')[1];
    const THINK = 'may think it was not saved or may have sent it again.';
    assert.deepEqual([after(1, { answeredLater: 1 }), after(2, { answeredLater: 2 })], ['Its thank you email went out later.', 'Their thank you emails went out later.']);
    assert.deepEqual([after(1, { answeredUnread: 1 }), after(2, { answeredUnread: 2 })], Array(2).fill('Whether a thank you email went out later is not known, and the visitor ' + THINK));
    assert.equal(after(3, { answeredLater: 2 }), 'For 2 the thank you email went out later and for 1 none is recorded. A visitor without one ' + THINK);
    assert.equal(after(6, { answeredLater: 3, answeredUnread: 1 }), 'For 3 the thank you email went out later, for 2 none is recorded and for 1 it is not known. A visitor without one ' + THINK);
    const failed = (emailsFailed, emailsLater, emailsUnknown = 0) => words.during(base({ during: { ...base().during, received: 9, saved: 9, emailsSent: 4, emailsFailed, emailsLater, emailsUnknown } }), ctx).lines[0];
    assert.deepEqual([failed(1, 1), failed(3, 3), failed(3, 1, 2)], ['Thank you emails: 4 sent, 1 failed. The failed one went out later.', 'Thank you emails: 4 sent, 3 failed. The failed ones went out later.', 'Thank you emails: 4 sent, 3 failed, 2 with no result recorded. 1 of the failed ones went out later.']);
    assert.equal(out.lines[0], '2 sign offs failed: the save went wrong, or the visitor left the screen before it went through.');
    assert.match(out.lines[1], /^1 sign off was stopped by the daily limit/);
    assert.equal(out.lines[2], 'Thank you emails: 2 sent, 1 failed.');
    assert.equal(out.lines[3], 'The slowest saved sign off took 8.4 s on the server.');
    assert.deepEqual(out.soft, []);
});

test('a reopened incident is worded from its reopening', () => {
    const reopenedAt = new Date(T).toISOString();
    const counts = { received: 3, saved: 3, limit: 0, failed: 0, emailsSent: 0, emailsFailed: 0, slowestMs: null };
    assert.equal(words.during(base({ reopenedAt, during: counts }), ctx).lead, '3 of 3 sign offs sent from its reopening at 16:10 to its end were saved.');
    assert.equal(words.during(base({ reopenedAt, open: true }), ctx).lead, 'The records show no visitor sign off that came in or was saved since it reopened at 16:10.');
    assert.equal(words.during(base({ reopenedAt, cut: true }), ctx).lead, 'The records show no visitor sign off that came in or was saved in the first day after it reopened at 16:10.');
});

test('a slowest time with a stage missing is worded as "at least"', () => {
    const out = words.during(base({ during: { received: 1, saved: 1, limit: 0, failed: 0, emailsSent: 0, emailsFailed: 0, slowestMs: 3030, slowestAtLeast: true } }), ctx);
    assert.equal(out.lines[0], 'The slowest saved sign off took at least 3.0 s on the server (one of its steps was not timed).');
});

test('a read cut at its row limit says "at least", and a day long incident says only its first day counts', () => {
    const out = words.during(base({ cut: true, journeysCut: true, during: { received: 2000, saved: 2000, limit: 0, failed: 0, emailsSent: 0, emailsFailed: 0, slowestMs: 100 } }), ctx);
    assert.match(out.lead, /^At least 2000 of 2000 sign offs sent in the first day of this incident were saved\.$/);
    assert.ok(out.soft.some((s) => /first day is counted/.test(s)));
});

test('open and closed time, and a changing tablet count, are worded from the snapshots', () => {
    assert.equal(words.opening({ openMs: 30 * MIN, closedMs: 30 * MIN, unknownMs: 0, tabletsMin: 1, tabletsMax: 2, tabletsKnown: 2 }, ctx),
        'The kiosk was meant to be open for 30 min and closed for 30 min. Between 1 and 2 of 2 known devices had the feedback page open.');
    assert.equal(words.opening({ openMs: 0, closedMs: 60 * MIN, unknownMs: 0, tabletsMin: null, tabletsMax: null, tabletsKnown: null }, ctx), 'The kiosk was closed the whole time.');
    assert.equal(words.opening({ openMs: 20 * MIN, closedMs: 0, unknownMs: 40 * MIN, tabletsMin: 1, tabletsMax: 1, tabletsKnown: 1 }, ctx),
        'The kiosk was meant to be open for 20 min, and it is not recorded for 40 min. 1 of 1 known device had the feedback page open.');
    assert.equal(words.opening(null, ctx), 'Whether the kiosk was meant to be open then is not recorded.');
});

test('parts that are not recorded say so instead of showing zero', () => {
    assert.match(words.during(base({ visitors: 'old', during: null }), ctx).lead, /not kept any more/);
    assert.match(words.during(base({ visitors: 'before', during: null }), ctx).lead, /^No sign off records go back to this time/);
    assert.match(words.during(base({ visitors: 'unread', during: null }), ctx).lead, /could not be read/);
    assert.match(words.during(null, ctx).lead, /could not be read/);
    assert.equal(words.during(base(), { ...ctx, test: true }), null);
});

test('a kiosk server incident words its proof by the kiosk server or a wall screen, and the tablets apart', () => {
    const counts = { received: 3, saved: 2, limit: 0, failed: 1, emailsSent: 0, emailsFailed: 0, slowestMs: null };
    const out = words.during(base({ server: 'kiosk', tabletsSaved: 2, during: counts }), ctx);
    assert.ok(out.lines.includes('The feedback page kept working: 2 sign offs were saved through the main server, which does not need the kiosk server.'));
    const after = (firstSignOff) => ({ end: new Date(T).toISOString(), lookedMs: 60 * MIN, walksKnown: false, failedBefore: 0, signOffsKnown: true, firstSignOff, firstPassedCheck: null });
    assert.deepEqual(words.recovery(base({ server: 'kiosk', after: after({ at: new Date(T + 4 * MIN).toISOString(), afterMs: 4 * MIN, email: 'sent', via: 'wall' }) }), ctx),
        ['A visitor\'s leaf reached a wall screen 4 min after it ended (16:14). The wall screens load their leaves from the kiosk server.']);
    assert.deepEqual(words.recovery(base({ server: 'kiosk', after: after({ at: new Date(T + 9 * MIN).toISOString(), afterMs: 9 * MIN, email: null, via: 'kiosk' }) }), ctx),
        ['The first sign off through the kiosk server was saved 9 min after it ended (16:19).']);
    assert.deepEqual(words.recovery(base({ server: 'kiosk', after: after(null) }), ctx),
        ['The records show no sign off saved through the kiosk server and no new leaf on a wall screen in the hour after it ended.']);
});

test('sign offs that this server knows of and could not record are said with their number, never "no visitor"', () => {
    const none = base().during, look = "To check one, search the visitor's name on the Feedback page.";
    const one = words.during(base({ notRecorded: 1 }), ctx);
    assert.equal(one.lead, 'The one sign off sent while this incident was open is not known to be saved.');
    assert.equal(one.lines[0], '1 sign off is not in the records, so this file cannot say whether it was saved. ' + look);
    assert.deepEqual(one.soft, []);
    const two = words.during(base({ notRecorded: 2, during: { ...none, received: 3, saved: 2, failed: 1 } }), ctx);
    assert.equal(two.lead, 'At least 2 of 5 sign offs sent while this incident was open were saved.');
    assert.equal(two.lines[0], '2 sign offs are not in the records, so this file cannot say whether they were saved. ' + look);
    const both = words.during(base({ notRecorded: 2, during: { ...none, received: 1, unknown: 1 } }), ctx);
    assert.equal(both.lead, 'None of the 3 sign offs sent while this incident was open is known to be saved.');
    assert.equal(both.lines.join(' ').split(look).length, 2, 'where to look is said once');
    // rows can be lost while the database is down, and the first lines of the file show this sentence alone
    const only = 'The database was down in this time, so only the sign offs that the server knows of are counted: ', were = ' sent while this incident was open ';
    const down = (during, more) => words.during(base({ databaseDown: true, during: { ...none, ...during }, ...more }), ctx).lead;
    assert.equal(down({ received: 4, saved: 4 }), only + '4 of 4 sign offs' + were + 'were saved.');
    assert.equal(down({ received: 2, failed: 2 }), only + '0 of 2 sign offs' + were + 'were saved.');
    assert.equal(down({ received: 3, saved: 2 }, { notRecorded: 2 }), only + 'at least 2 of 5 sign offs' + were + 'were saved.');
    assert.equal(down({ received: 1, unknown: 1 }), only + 'the one sign off' + were + 'is not known to be saved.');
    assert.equal(down({ received: 1, unknown: 1 }, { notRecorded: 2 }), only + 'none of the 3 sign offs' + were + 'is known to be saved.');
    assert.match(words.during(base(), ctx).lead, /^The records show no visitor sign off that came in or was saved/);
});

test('after a start of the main server in the outage nobody can say that no sign off came in', () => {
    const none = base().during, startedAgain = new Date(T + 5 * MIN).toISOString(), span = ' while this incident was open';
    const LOST = ' main server started again at 16:15, so how many visitors tried to sign off' + span + ' could not be read. A try that was still running then, or had just ended, can be missing.';
    const db = words.during(base({ visitors: 'unrecorded', unrecordedWhy: 'database', during: null, both: { sent: 0, saved: 0, alone: 0, early: 0 }, startedAgain }), ctx);
    assert.equal(db.lead, 'The database was down in this time, and the' + LOST);
    assert.equal(db.lines[0], 'The records show no saved visitor sign off' + span + '.', 'what the records do say');
    assert.equal(db.lines.join(' ').includes('started again'), false, 'said once');
    assert.equal(words.during(base({ startedAgain }), ctx).lead, 'The' + LOST);
    // a few that came after the start are on record
    const some = words.during(base({ databaseDown: true, startedAgain, during: { ...none, received: 1, failed: 1 } }), ctx);
    assert.equal(some.lead, 'The database was down in this time, so only the sign offs that the server knows of are counted: 0 of 1 sign off sent' + span + ' were saved.');
    assert.ok(some.lines.includes('The main server started again at 16:15. A try that was still running then, or had just ended, can be missing. So there can be more tries than this file says.'));
    assert.ok(!/started again/.test(JSON.stringify(words.during(base({ databaseDown: true, during: { ...none, received: 1, failed: 1 } }), ctx))));
});

test('sign offs that could not be recorded are said so, with no number', () => {
    const db = words.during(base({ visitors: 'unrecorded', unrecordedWhy: 'database', during: null }), ctx);
    assert.equal(db.lead, 'Sign offs could not be recorded in this time, because the database was down. What visitors met is not known.');
    assert.ok(!/\d/.test(db.lead));
    assert.deepEqual(db.soft, []);
    const off = words.during(base({ visitors: 'unrecorded', unrecordedWhy: 'off', during: null }), ctx);
    assert.equal(off.lead, 'Sign offs are not being recorded, because sign off timing is switched off (SIGNOFF_TRACE). What visitors met is not known.');
    // the first sign off after a database outage is still the proof that it works again
    const after = { end: new Date(T).toISOString(), lookedMs: 60 * MIN, walksKnown: false, failedBefore: 0, signOffsKnown: true,
        firstSignOff: { at: new Date(T + 5 * MIN).toISOString(), afterMs: 5 * MIN, email: null }, firstPassedCheck: null };
    assert.deepEqual(words.recovery(base({ visitors: 'unrecorded', unrecordedWhy: 'database', during: null, after }), ctx),
        ['The first visitor sign off was saved 5 min after it ended (16:15).']);
    assert.deepEqual(words.recovery(base({ after: { ...after, signOffsKnown: false, firstSignOff: null, failedBefore: null } }), ctx), []);
});

test('the proof after the end names the first saved sign off, its email and the first passed path check', () => {
    const after = { end: new Date(T).toISOString(), lookedMs: 60 * MIN, walksKnown: true, failedBefore: 1,
        firstSignOff: { at: new Date(T + 6 * MIN).toISOString(), afterMs: 6 * MIN, email: 'sent' },
        firstPassedCheck: { at: new Date(T + 4 * MIN).toISOString(), afterMs: 4 * MIN } };
    assert.deepEqual(words.recovery(base({ after }), ctx), [
        'The first visitor sign off was saved 6 min after it ended (16:16), and the thank you email was sent. 1 sign off failed before it.',
        'The visitor path check passed 4 min after it ended (16:14).'
    ]);
});

test('no proof yet is worded as "so far" while the hour after the end has not passed', () => {
    const after = { end: new Date(T).toISOString(), lookedMs: 20 * MIN, walksKnown: true, failedBefore: 0, firstSignOff: null, firstPassedCheck: null };
    assert.deepEqual(words.recovery(base({ after }), ctx), [
        'The records show no saved visitor sign off in the 20 min after it ended so far.',
        'The visitor path check did not pass in the 20 min after it ended so far.'
    ]);
    // the sign offs not recorded and the path checks not kept: nothing is claimed
    assert.deepEqual(words.recovery(base({ visitors: 'old', after: { ...after, walksKnown: false } }), ctx), []);
    assert.deepEqual(words.recovery(base({ open: true }), ctx), []);
    assert.deepEqual(words.recovery(null, ctx), []);
});

test('an incident that closed less than a minute ago says "yet" instead of "in the 0 s"', () => {
    const after = { end: new Date(T).toISOString(), lookedMs: 20 * 1000, walksKnown: true, failedBefore: 0, firstSignOff: null, firstPassedCheck: null };
    assert.deepEqual(words.recovery(base({ after }), ctx), [
        'The records show no saved visitor sign off yet since it ended.',
        'The visitor path check has not passed since it ended yet.'
    ]);
});
test('a save that ended late is worded apart from the failed ones', () => {
    const out = words.during(base({ during: { received: 3, saved: 2, late: 1, limit: 0, failed: 1, emailsSent: 0, emailsFailed: 0, slowestMs: null } }), ctx);
    assert.equal(out.lead, '2 of 3 sign offs sent while this incident was open were saved.');
    assert.equal(out.lines[0], "1 sign off was saved late: the save ended over a minute after the visitor's screen had left.");
    assert.equal(out.lines[1], '1 sign off failed: the save went wrong, or the visitor left the screen before it went through.');
});

test('the time with no tablet count is said, and only then', () => {
    const o = { openMs: 60 * MIN, closedMs: 0, unknownMs: 0, tabletsMin: 2, tabletsMax: 2, tabletsKnown: 2 };
    assert.equal(words.opening({ ...o, tabletsUnknownMs: 0 }, ctx), 'The kiosk was meant to be open the whole time. 2 of 2 known devices had the feedback page open.');
    assert.equal(words.opening({ ...o, tabletsUnknownMs: 25 * MIN }, ctx),
        'The kiosk was meant to be open the whole time. 2 of 2 known devices had the feedback page open. Whether a device had it open is not known for 25 min.');
    assert.equal(words.opening({ ...o, tabletsMin: null, tabletsMax: null, tabletsKnown: null, tabletsUnknownMs: 60 * MIN }, ctx),
        'The kiosk was meant to be open the whole time. Whether a device had the feedback page open is not recorded.');
});

test('a passed check that reused a save test from before the end is not worded as proof', () => {
    const after = (over) => ({ end: new Date(T).toISOString(), lookedMs: 60 * MIN, walksKnown: true, failedBefore: 0, signOffsKnown: false, firstSignOff: null, firstPassedCheck: null, ...over });
    const old = { at: new Date(T + 4 * MIN).toISOString(), afterMs: 4 * MIN, testedAt: new Date(T - 30 * MIN).toISOString() };
    assert.deepEqual(words.recovery(base({ after: after({ firstPassedOldSave: old }) }), ctx),
        ['The visitor path check passed 4 min after it ended (16:14), but it reused a save test from 15:40, before the end, so it is not new proof that saving works after the end.']);
    assert.deepEqual(words.recovery(base({ after: after({ firstPassedOldSave: { ...old, testedAt: null } }) }), ctx),
        ['The visitor path check passed 4 min after it ended (16:14), but when its save test ran was not recorded, so it is not new proof that saving works after the end.']);
    const fresh = { at: new Date(T + 30 * MIN).toISOString(), afterMs: 30 * MIN };
    assert.deepEqual(words.recovery(base({ after: after({ firstPassedOldSave: old, firstPassedCheck: fresh }) }), ctx), ['The visitor path check passed 30 min after it ended (16:40).']);
});

// <Jun Kai end>
