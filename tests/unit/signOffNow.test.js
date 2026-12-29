// Owner: Role 3, Jun Kai.
// Where the leaf of a sign off is now and what became of its email (backend/features/trace/signOffNow.js): the rules one by
// one, every ending of a sign off with every state of the wall and of the email, the reads that fail one at a time, and the
// real route of the tree on the same rows. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { create, request, settle } = require('./helpers/kioskRoutes');
const signOffNow = require('../../backend/features/trace/signOffNow');
const { EMAIL_TRY_MS } = require('../../backend/features/email/service');
const { noResend, sameSignOff, recordNow, drawn, placeOf, roomSince, restAt, leafNow, emailNow, now } = signOffNow;

const source = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const NOW = Date.parse('2026-12-25T02:19:20.000Z'), SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const date = (ms) => new Date(ms);

test('whether the record is still there, and what is known when it is not', () => {
    const R = NOW - 60 * MIN, slow = { feedback_id: 7, received_at: date(R), committed_at: date(R + 38 * SEC) };
    const none = { row: undefined, kept: undefined, deletions: [], bulk: [], runs: [] }, row = (ms, more) => ({ row: { created_at: date(ms), is_active: 1, ...more } });
    const kept = (ms) => ({ kept: { created_at: date(ms), archived_at: date(NOW) } });
    const cases = [
        ['a save that waited 38 s: its record began 1 s after the arrival', row(R + SEC), 'here'],
        ['sent again: the record is from the first time', row(R - 15 * MIN), 'here'],
        ['the end of the save and the whole seconds of the record', row(R + 40 * SEC), 'here'],
        ['the same number, but the record is from after this save', row(R + 40001), 'gone'],
        ['a record that is switched off', row(R, { is_active: 0 }), 'off'],
        ['the record is gone, its leaf was kept', kept(R), 'archived true'],
        ['a kept leaf of an older sign off with the same number', kept(R - DAY), 'gone'],
        ['a kept leaf whose number another record has now is not drawn', { ...kept(R), ...row(NOW) }, 'archived false'],
        ['a record from the day before is of an older copy of the table', row(R - DAY), 'gone'],
        ['a second try comes within the day', row(R - DAY + SEC), 'here'],
        ['a record without a date', { row: { created_at: null, is_active: 1 } }, 'here'],
        ['a kept leaf of a younger one', kept(R + 41 * SEC), 'gone'],
        ['an admin deleted it', { deletions: [NOW] }, 'deleted'],
        ['a deletion from before this save belongs to an older record', { deletions: [R + 35 * SEC] }, 'gone'],
        ['archived feedback was deleted in one go, which only says how many', { bulk: [NOW], runs: [{ finishedAt: NOW, before: NOW }] }, 'gone bulk'],
        ['such a deletion from before this save', { bulk: [R + 35 * SEC] }, 'gone'],
        ['an archive run took everything of that time', { runs: [{ finishedAt: NOW, before: NOW - SEC }] }, 'archived false'],
        ['gone, and only the single deletions could not be read', { deletions: null, bulk: [NOW] }, 'gone unread'],
        ['gone, and only the deletions in one go could not be read', { bulk: null, runs: [{ finishedAt: NOW, before: NOW }] }, 'gone unread'],
        ['an archive run that only took older ones', { runs: [{ finishedAt: NOW, before: R + 39 * SEC }] }, 'gone'],
        ['an archive run from before this save', { runs: [{ finishedAt: R, before: NOW }] }, 'gone'],
        ['deleted by hand first, then an archive run', { deletions: [NOW - MIN], runs: [{ finishedAt: NOW, before: NOW }] }, 'deleted'],
        ['the record could not be read', { row: null }, 'unread'],
        ['gone, and the audit log could not be read', { deletions: null, bulk: null, runs: [{ finishedAt: NOW, before: NOW }] }, 'gone unread'],
        ['gone, and the archive runs could not be read', { runs: null, bulk: [NOW] }, 'gone unread'],
        ['gone, and the kept leaves could not be read', { kept: null }, 'gone unread'],
        ['deleted, and the kept leaves could not be read', { kept: null, deletions: [NOW] }, 'deleted']
    ];
    for (const [name, rows, want] of cases) {
        const got = recordNow(slow, { ...none, ...rows });
        assert.equal([got.state, got.leafKept, got.why].filter((x) => x !== undefined && x !== '').join(' '), want, name);
    }
    assert.equal(recordNow({ ...slow, feedback_id: null }, none).state, 'no-number');
    assert.equal(recordNow({ ...slow, committed_at: null }, { ...none, ...row(R + SEC) }).state, 'here', 'the time of the save was not recorded');
    assert.equal(sameSignOff({ committed_at: null }, { created_at: date(NOW) }), true);
});

test('the place on the tree: the newest leaves only, and not known while it depends on a text that was cut', () => {
    const leaf = (n, sure = true) => ({ id: n, createdAt: NOW + n * SEC, sure }), all = Array.from({ length: 40 }, (_, i) => leaf(40 - i));
    const cases = [
        ['the newest one', leaf(40), all, 15, 'shown'], ['the 15th newest', leaf(26), all, 15, 'shown'], ['the 16th newest', leaf(25), all, 15, 'made-room'],
        ['14 leaves on a tree for 15', leaf(1), all.slice(-14), 15, 'shown'], ['exactly 15 leaves', leaf(1), all.slice(-15), 15, 'shown'],
        ['exactly 15 leaves, and an older one that was not among them', leaf(0), all.slice(-15), 15, 'made-room'],
        ['the same second: the lower number is the older leaf', { id: 25, createdAt: leaf(26).createdAt }, all, 15, 'made-room'], ['the same second, a higher number', { id: 27, createdAt: leaf(26).createdAt }, all, 15, 'shown'],
        ['the number of leaves was lowered to 1', leaf(39), all, 1, 'made-room'], ['no leaf at all', leaf(1), [], 15, 'shown'],
        ['14 sure ones are newer, and one that the tree may leave out', leaf(25), all.map((l) => leaf(l.id, l.id !== 30)), 15, 'unsure'],
        ['15 sure ones are newer', leaf(24), all.map((l) => leaf(l.id, l.id !== 30)), 15, 'made-room'], ['still among them, even with that one', leaf(26), all.map((l) => leaf(l.id, l.id !== 30)), 15, 'shown']
    ];
    for (const [name, one, leaves, max, want] of cases) assert.equal(placeOf(one, leaves, max), want, name);
    // only the newest were read, and too few of them have a leaf
    const few = all.slice(0, 5), until = leaf(30).createdAt;
    assert.deepEqual([leaf(38), leaf(31), leaf(30), leaf(2)].map((one) => placeOf(one, few, 15, until)), ['shown', 'shown', 'unsure', 'unsure']);
    assert.equal(placeOf(leaf(2), all.slice(0, 15), 15, until), 'made-room', 'enough of them have one');
    // it made room when the 15th newer one came
    assert.deepEqual([leaf(25), leaf(10), leaf(26)].map((one) => roomSince(one, all, 15)), [leaf(40).createdAt, leaf(25).createdAt, null]);
});

test('a new leaf hangs on the tree when the ones before it had their turn at the bottom of the wall, for as long as the staff set', () => {
    const leaf = (n, before) => ({ id: n, createdAt: NOW - before * SEC, sure: true }), own = leaf(50, 0), set = (seconds, floatMs = 7200) => ({ holdMs: seconds * SEC, floatMs });
    const rests = (kind, leaves, settings) => (restAt(own, { kind, at: NOW + SEC }, [own, ...leaves], settings) - NOW) / SEC;
    const ten = Array.from({ length: 10 }, (_, i) => leaf(49 - i, (i + 1) * 10));
    const cases = [
        ['2d', [], set(12), 22], ['3d', [], set(12), 26.9], ['2d', [], set(0), 10], ['2d', [], set(30), 40], ['3d', [], set(12, 20000), 41.9],
        ['2d', ten, set(12), 167], ['3d', ten, set(12), 201.9], ['2d', ten, set(30), 365],
        ['2d', [leaf(49, 3600), leaf(48, 7200)], set(12), 22], ['2d', [leaf(49, 195), leaf(51, -1)], set(12), 30.5]
    ];
    for (const [kind, leaves, settings, want] of cases) assert.equal(Math.round(rests(kind, leaves, settings) * 10) / 10, want, JSON.stringify([kind, leaves.length, settings]));
    // the walls plan it so
    const flat = (file) => source(file).replace(/\s+/g, ' '), two = flat('frontend/tree/tree.js'), three = flat('frontend/3dTree/feedback-leaves.js');
    for (const text of ['LANDING_STAGE_CLEAR_MS = 2500;', ': Math.round(5600 + random() * 900);', 'this.landingStageFreeAt = now + delay + hold + LANDING_STAGE_CLEAR_MS;', 'this.leafShowcaseMs = 12000;', 'Math.min(30, Math.max(0, showcaseSeconds)) * 1000;']) assert.ok(two.includes(text), text);
    for (const text of ['BATCH_SPREAD_MS = 2500;', 'STAGE_CLEAR_MS = 3000;', 'FLOAT_MS = 7200;', 'SHOWCASE_MS = 12000;', 'stageFreeAt = batch.appearAt + batch.showcase + BATCH_SPREAD_MS + STAGE_CLEAR_MS;', 'duration: float * (1 + random() * 0.17),', 'within(settings.leafFloatMs, FLOAT_MS, 2000, 20000)', 'SHOWCASE_MS, 0, 30000)']) assert.ok(three.includes(text), text);
});

test('a word in answers that the tree reads only in part is never told as a fact', () => {
    const texts = (all, limit = 1024) => ({ all_answers: all, answer_values: all.join(' ').slice(0, limit) }), long = 'We walked. '.repeat(120);
    const cases = [
        ['I pledge to walk.', undefined, true], ['I pledge to walk.', texts(['Fine', '5']), true], ['I pledge to walk.', texts(['An error']), false], ['You idiot', undefined, false], [null, undefined, true],
        ['I pledge to walk.', texts([long, 'An error']), null], ['I pledge to walk.', texts(['An error', long]), null], ['I pledge to walk.', texts([long, 'Fine']), true], ['You idiot', texts([long, 'Fine']), false]
    ];
    for (const [pledge, answers, want] of cases) assert.equal(drawn(pledge, answers), want, JSON.stringify([pledge, answers && answers.all_answers.map((a) => a.length)]));
});

// a sign off of 17 minutes ago whose leaf is on the wall
const T = NOW - 17 * MIN;
let rowId = 1000; // each one is another row
const facts = (more) => ({ id: rowId += 1, now: NOW, saved: 'saved', outcome: 'saved', from: T, savedAt: T, record: { state: 'here', createdAt: T, page: 'Feedback' }, drawn: true, place: 'shown', year: 2026, treeYear: 2026, max: 15, bare: false,
    loaded: { kind: '3d', at: T + 6 * SEC }, wall: { state: 'running', lastAt: date(NOW - 40 * SEC).toISOString() }, email: { state: 'sent', ms: 4100, sentAt: T + 5 * SEC }, systemAdmin: true, ...more });
const wall = (state, before) => ({ wall: { state, lastAt: before === null ? null : date(NOW - before * MIN).toISOString() } });
const young = (before) => ({ wall: { ...wall('running', before).wall, young: true } });
const said = (more) => { const { key, text } = leafNow(facts(more)); return `${key}: ${text}`; };

test('the true reason why a leaf is not on the wall, each as it would happen', () => {
    const own = null, room = { place: 'made-room' }, NO_TREE = 'no-tree: The saved layout of the wall has no tree for this leaf. A wall page that is still open keeps its tree until it is opened again.';
    const cases = [
        [{}, 'on-tree: On the tree. The 3D wall loaded it at 10:02 am, 6.0 s after the save. It is among the newest 15 leaves, and the wall last asked for them at 10:18 am.'],
        // a wall page that was opened after the save: its first list is not noted leaf by leaf
        [{ loaded: own }, 'not-seen: It is among the newest 15 leaves, and the wall last asked for them at 10:18 am. Whether it got this one is not recorded.'],
        // still at the bottom of the wall
        ...[{}, { ...young(0.6) }].map((more) => [{ restsAt: NOW + 1, ...more }, 'landing: The 3D wall loaded it at 10:02 am, 6.0 s after the save. New leaves first show at the bottom of the wall, one after the other, and then fly to the tree.']),
        [{ restsAt: NOW }, 'on-tree: On the tree. The 3D wall loaded it at 10:02 am, 6.0 s after the save. It is among the newest 15 leaves, and the wall last asked for them at 10:18 am.'],
        [{ restsAt: NOW + 1, place: 'unsure' }, 'place-unread: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether it is on the tree now is not known.'],
        // somebody opened a wall page for some seconds
        [young(3), 'wall-unsure: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether a wall page runs now is not known.'],
        [{ loaded: own, ...young(3) }, 'wall-unsure: A wall loaded its leaves after the save. Whether this one was among them is not recorded. Whether a wall page runs now is not known.'],
        [{ loaded: own, from: NOW - 20 * SEC, savedAt: NOW - 20 * SEC, ...young(0.6) }, 'wall-unsure: It is ready. The wall last loaded its leaves at 10:18 am, before this sign off. Whether a wall page runs now is not known.'],
        // the wall has not loaded the leaf yet that takes its place
        [{ ...room, roomAt: NOW - 39 * SEC }, 'room-soon: The 3D wall loaded it at 10:02 am, 6.0 s after the save. The tree shows the newest 15 leaves, and newer ones came after this one, so it makes room as soon as the wall has loaded them.'],
        [{ ...room, roomAt: NOW - 40 * SEC }, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. The 3D wall loaded it at 10:02 am, 6.0 s after the save.'],
        [{ ...room, roomAt: NOW - 39 * SEC, loaded: own }, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. A wall loaded its leaves after the save. Whether this one was among them is not recorded.'],
        [{ max: 1 }, 'on-tree: On the tree. The 3D wall loaded it at 10:02 am, 6.0 s after the save. It is the newest leaf, and the wall last asked for them at 10:18 am.'],
        [room, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. The 3D wall loaded it at 10:02 am, 6.0 s after the save.'],
        [{ drawn: false }, 'flagged: Not on the tree. Its text has a word from the word list of the kiosk, and the tree leaves such sign offs out.'],
        [{ drawn: 'cut', loaded: own }, 'text-cut: Not known. Its answers hold a word from the word list of the kiosk. They are so long that the tree may not read as far as that word.'],
        [{ bare: true }, 'bare: Not on the tree, because the growth stage of the tree is 0. That is a bare trunk without leaves.'],
        [{ hidden: true }, 'hidden: Not on the wall, because "Show a leaf for each feedback on the 3D tree" is switched off in the tree settings.'],
        ...['unused', 'closed', 'running'].map((state) => [{ noTree: true, loaded: own, ...wall(state, 5) }, NO_TREE]),
        [{ record: { state: 'here', createdAt: 0 } }, 'no-date: Not on the tree, because its record has no date.'],
        // a wall that came later has all leaves of the year and shows the newest: this one was perhaps never on it
        [{ loaded: own, ...room }, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. A wall loaded its leaves after the save. Whether this one was among them is not recorded.'],
        [{ loaded: own, ...room, ...wall('silent', 14) }, 'wall-away: A wall loaded its leaves after the save. Whether this one was among them is not recorded. The wall has not loaded its leaves since 10:05 am, so its page may be closed or frozen.'],
        // a covered window asks every 3 minutes, and the watch looks once a minute
        [wall('running', 4.2), 'on-tree: On the tree. The 3D wall loaded it at 10:02 am, 6.0 s after the save. It is among the newest 15 leaves, and the wall last asked for them at 10:15 am.'],
        // its time is known, the row of the wall is not there
        [wall('unused', null), 'wall-unsure: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether a wall page runs now is not known.'],
        // the clock was an hour ahead at the save
        [{ loaded: own, savedAt: NOW + 55 * MIN, from: NOW + 55 * MIN }, 'wall-unread: It is ready. When a wall last loaded its leaves is not known, because the clock of the server was put back since then.'],
        // a wall had it in that hour and stopped since: that load is no sign that it runs now
        [{ savedAt: NOW + 55 * MIN, from: NOW + 55 * MIN, loaded: { kind: '3d', at: NOW + 55 * MIN + 6 * SEC }, ...wall('running', 5) }, 'wall-late: The 3D wall loaded it at 11:14 am, 6.0 s after the save. The wall asks for its leaves every few minutes, but the last time that is recorded was at 10:14 am. Whether a wall page runs now is not known.'],
        [wall('no-tree', 12), NO_TREE],
        [{ year: 2025 }, 'last-year: Not on the wall, which shows the leaves of 2026. It is on the tree of 2025, which the Year Review of the wall can show.'],
        // a wall that stopped comes before the newer leaves, because none of them reaches it
        [{ ...wall('silent', 14), ...room }, 'wall-away: The 3D wall loaded it at 10:02 am, 6.0 s after the save. The wall has not loaded its leaves since 10:05 am, so its page may be closed or frozen.'],
        [wall('running', 5), 'wall-late: The 3D wall loaded it at 10:02 am, 6.0 s after the save. The wall asks for its leaves every few minutes, but the last time that is recorded was at 10:14 am. Whether a wall page runs now is not known.'],
        [wall('waiting', 12), 'wall-late: The 3D wall loaded it at 10:02 am, 6.0 s after the save. The wall asks for its leaves every few minutes, but the last time that is recorded was at 10:07 am. Whether a wall page runs now is not known.'],
        [{ ...wall('unused', null), loaded: { kind: '3d', at: NOW - 8 * DAY }, savedAt: NOW - 8 * DAY - 6 * SEC }, 'wall-away: The 3D wall loaded it on 17 Dec, 10:19 am, 6.0 s after the save. No wall page has loaded its leaves in the last 7 days.'],
        [wall('closed', 12), 'was-on: The 3D wall loaded it at 10:02 am, 6.0 s after the save. The kiosk is closed now, so the wall may be off.'],
        [wall('off', null), 'wall-unsure: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether a wall page runs now is not known.'],
        // no wall has it
        [{ loaded: own, ...wall('silent', 30) }, 'wall-behind: It is ready for the wall, but no wall load of it is recorded. The wall last loaded its leaves at 9:49 am, before this sign off.'],
        [{ loaded: own, ...wall('silent', 30), ...room }, 'wall-missed: Not on the tree, and no wall load of it is recorded. The wall last loaded its leaves at 9:49 am, before this sign off. The tree shows the newest 15 leaves, and newer ones came after this one.'],
        [{ loaded: own, ...wall('closed', 24 * 60) }, 'wall-behind: It is ready for the wall, but no wall load of it is recorded. The wall last loaded its leaves on 24 Dec, 10:19 am, before this sign off. The kiosk is closed now.'],
        [{ loaded: own, ...wall('unused', null) }, 'wall-behind: It is ready for the wall, but no wall load of it is recorded. No wall page has loaded its leaves in the last 7 days.'],
        [{ loaded: own, ...wall('off', null) }, 'wall-unread: It is ready. When a wall last loaded its leaves is not recorded, because the recording is switched off.'],
        [{ loaded: own, ...wall('unread', null) }, 'wall-unread: It is ready. When a wall last loaded its leaves could not be read.'],
        [{ loaded: own, ...wall('unread', null), ...room }, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. Whether a wall showed it is not known.'],
        [{ loaded: own, ...wall('waiting', null) }, 'wall-unread: It is ready. When a wall last loaded its leaves is not known yet.'],
        [{ loaded: own, from: NOW - 20 * SEC, savedAt: NOW - 20 * SEC, ...wall('running', 0.6) }, 'wall-soon: It is ready. The wall asks for new leaves every few minutes.'],
        // whether newer ones have its place, or the tree shows any, is not known: then nobody can say that it comes
        ...[[{ place: null }, 'could not be read'], [{ bare: null }, 'could not be read'], [{ place: 'unsure' }, 'is not known']].map(([more, why]) => [{ loaded: own, from: NOW - 20 * SEC, savedAt: NOW - 20 * SEC, ...wall('running', 0.6), ...more }, `place-unread: Whether it is on the tree now ${why}. The wall asks for new leaves every few minutes.`]),
        [{ loaded: own, from: NOW - 150 * SEC, savedAt: NOW - 150 * SEC, ...wall('running', 3) }, 'wall-soon: It is ready. The wall asks for new leaves every few minutes.'],
        [{ loaded: own, from: NOW - 255 * SEC, savedAt: NOW - 255 * SEC, ...wall('running', 4.3) }, 'wall-behind: It is ready for the wall, but no wall load of it is recorded. The wall last loaded its leaves at 10:15 am, before this sign off.'],
        // a sign off of 20 s ago waits for the next question of the wall only while one is due
        ...[[wall('closed', 0.6), 'wall-behind: It is ready for the wall, but no wall load of it is recorded. The wall last loaded its leaves at 10:18 am, before this sign off. The kiosk is closed now.'],
            [wall('running', 4.3), 'wall-behind: It is ready for the wall, but no wall load of it is recorded. The wall last loaded its leaves at 10:15 am, before this sign off.'],
            [{ ...wall('running', 0.6), ...room }, 'wall-missed: Not on the tree, and no wall load of it is recorded. The wall last loaded its leaves at 10:18 am, before this sign off. The tree shows the newest 15 leaves, and newer ones came after this one.']
        ].map(([more, want]) => [{ loaded: own, from: NOW - 20 * SEC, savedAt: NOW - 20 * SEC, ...more }, want]),
        // the record
        [{ record: { state: 'deleted', at: NOW - 7 * MIN } }, 'deleted: Gone. An admin deleted this sign off at 10:12 am.'],
        [{ record: { state: 'archived', leafKept: false, at: NOW - 5 * DAY } }, 'archived: Gone. The archive run of 20 Dec took the older sign offs out of the database, and the tree has no leaf of this one.'],
        [{ record: { state: 'archived', leafKept: true, at: NOW - 5 * DAY }, ...room }, 'made-room: Not on the tree now. The tree shows the newest 15 leaves, and newer ones came after this one. The 3D wall loaded it at 10:02 am, 6.0 s after the save. Its record was archived on 20 Dec, and its leaf was kept.'],
        [{ record: { state: 'gone', why: 'bulk', at: NOW - 5 * DAY } }, 'gone: Its record is not in the database any more. Archived feedback was deleted on 20 Dec, and this one may be among it.'],
        [{ record: { state: 'gone', why: 'unread' } }, 'gone: Its record is not in the database any more. Why could not be read just now.'],
        [{ record: { state: 'gone', why: '' } }, 'gone: Its record is not in the database any more. Why is not recorded.'],
        [{ record: { state: 'off' } }, 'off: Not on the tree, because its record is switched off in the database.'],
        [{ record: { state: 'no-number' } }, 'no-number: Not known, because the number of its feedback was not recorded.'],
        // what could not be read
        [{ record: { state: 'unread' } }, 'unread: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether it is on the tree now could not be read.'],
        [{ record: { state: 'unread' }, loaded: own }, 'unread: Whether it is on the tree now could not be read.'],
        [{ drawn: null, loaded: own }, 'unread: Whether it is on the tree now could not be read.'],
        ...[{ drawn: null }, { place: null }, { bare: null }].map((more) => [more, 'place-unread: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether it is on the tree now could not be read.']),
        [{ place: 'unsure' }, 'place-unread: The 3D wall loaded it at 10:02 am, 6.0 s after the save. Whether it is on the tree now is not known.'],
        [{ place: null, loaded: own, ...wall('silent', 30) }, 'wall-behind: No wall load of it is recorded. The wall last loaded its leaves at 9:49 am, before this sign off. Whether it is on the tree now could not be read.'],
        // nothing was saved, or nobody knows
        [{ saved: 'not-saved', outcome: 'error' }, 'not-saved: There is no leaf, because this sign off was not saved.'],
        [{ saved: 'not-saved', outcome: 'daily_limit' }, 'not-saved: There is no leaf, because this sign off was not saved. Its email address had reached the daily limit.'],
        [{ saved: 'unknown', outcome: 'save_unknown' }, 'not-known: Not known, because it is not known whether this sign off was saved.']
    ];
    for (const [more, want] of cases) assert.equal(said(more), want);
});

test('a wall that had the leaf before the server knew of the save is told with its time, never with 0 or less', () => {
    // the database had it at once, the server heard of it 88 s later
    const saved = T + 88 * SEC;
    for (const at of [saved - 88 * SEC, saved - 1, saved]) {
        const leaf = leafNow(facts({ savedAt: saved, loaded: { kind: '2d', at } }));
        assert.match(leaf.text, /^On the tree\. The 2D wall loaded it at 10:0[23] am\. It is among/);
        assert.equal(leaf.took, undefined, 'and nothing is compared with the usual time');
    }
    assert.deepEqual(leafNow(facts({ savedAt: saved, loaded: { kind: '2d', at: saved + 1 } })).took, { kind: '2d', ms: 1 });
    // a wall that was off that day
    const later = leafNow(facts({ loaded: { kind: '2d', at: T + 61 * MIN }, now: T + 62 * MIN, ...wall('running', -45) }));
    assert.match(later.text, /The 2D wall loaded it at 11:03 am\. It is/);
    // a list from between the arrival and the end of the save can be with or without the leaf
    const early = facts({ from: T, savedAt: saved, loaded: null, now: saved + 5 * MIN, wall: { state: 'closed', lastAt: date(T + 40 * SEC).toISOString() } });
    assert.match(leafNow(early).text, /The wall last loaded its leaves at 10:03 am, at about the time of the save\./);
    assert.match(leafNow({ ...early, wall: { state: 'closed', lastAt: date(saved + 2000).toISOString() } }).key, /wall-behind/);
    assert.match(leafNow({ ...early, wall: { state: 'closed', lastAt: date(saved + 2001).toISOString() } }).key, /was-on/);
});

test('why the email did not go out is read with the sign off, and a read that failed is not "not known"', async () => {
    const failed = trace({ email_state: 'failed', email_ms: 4000 }), of = async (journeys, spoil) => { const run = answers({ rows: rowsOf(), journeys }, spoil), { email } = await now(failed, { run }); return [email.why, email.text.split('. ').slice(0, 2).join('. '), run.asked.filter((part) => part === 'journey').length]; };
    assert.deepEqual(await of([{ id: 9, email_why: 'refused' }]), ['refused', 'It did not go out. The mail server refused the login', 1]);
    assert.deepEqual(await of([{ id: 9, email_why: null }]), [undefined, 'Nothing confirmed that it was sent. The try ended after 4.0 s.', 1]);
    assert.deepEqual(await of([], { journey: () => { throw Object.assign(new Error('x'), { code: 'ER_BAD_FIELD_ERROR' }); } }), [undefined, 'Nothing confirmed that it was sent. The try ended after 4.0 s.', 1], 'before the migration');
    assert.match((await of([], { journey: () => { throw new Error('x'); } }))[1], /^Nothing confirmed that it was sent\. The try ended after 4\.0 s/);
    const run = answers({ rows: rowsOf() }, { journey: () => { throw new Error('x'); } });
    assert.match((await now(failed, { run })).email.text, /Why could not be read\./);
    const quiet = answers({ rows: rowsOf() });
    await now(trace(), { run: quiet });
    assert.equal(quiet.asked.includes('journey'), false, 'an email that went out asks for no reason');
});

test('what became of the email', () => {
    const mail = (email, more) => { const { key, text } = emailNow(facts({ ...more, email: { state: null, ms: null, sentAt: null, ...email } })); return `${key}: ${text}`; };
    const check = ' If it did not arrive, the visitor can look in the spam folder, and you can check the address on the Feedback page.', gone = { record: { state: 'gone', why: '' } }, unread = { record: { state: 'unread' } };
    const quick = ' One that ends this soon can also be held back by the limit that the kiosk has for visitor emails.';
    const cases = [
        [{ state: 'sent', ms: 4100, sentAt: T + 5 * SEC }, {}, 'sent: The mail server took it after 4.1 s.' + check],
        [{ state: 'sent', ms: null }, {}, 'sent: The mail server took it.' + check],
        [{ state: 'sent', ms: null }, { record: { state: 'here', page: 'Archived Feedback' } }, 'sent: The mail server took it. If it did not arrive, the visitor can look in the spam folder, and you can check the address on the Archived Feedback page.'],
        // the page that sends an email again can send it to another address
        [{ state: 'none', sentAt: T + 9 * MIN }, {}, 'later: None was due at the save, but the mail server took one for it at 10:11 am.'],
        ...[unread, gone, { record: { state: 'deleted', at: NOW } }, { record: { state: 'off' } }].map((more) => [{ state: 'sent', ms: null }, more, 'sent: The mail server took it. If it did not arrive, the visitor can look in the spam folder.']),
        // the kiosk holds an email back within some ms (visitorLimit.js)
        [{ state: 'failed', ms: 0 }, {}, 'failed: The kiosk held it back itself. Why is not recorded.'],
        [{ state: 'failed', ms: 999 }, {}, 'failed: Nothing confirmed that it was sent. The try ended after 999 ms.' + quick],
        [{ state: 'failed', ms: 1000 }, {}, 'failed: Nothing confirmed that it was sent. The try ended after 1.0 s.'],
        [{ state: 'failed', ms: null }, {}, 'failed: Nothing confirmed that it was sent.'],
        // the clock was put back since the save, by a little and by an hour: the try can still run
        ...[1, 30, 55 * 60].map((s) => [{ state: 'queued' }, { savedAt: NOW + s * SEC }, 'on-its-way: On its way to the mail server.' + (s > 2 ? ' The end of the try is not recorded yet.' : '')]),
        [{ state: 'failed', ms: 12000, tried: NOW - 2 * MIN }, gone, 'failed: Nothing confirmed that it was sent. The try ended after 12 s. Staff tried to send it at 10:17 am, but nothing confirmed that it went out. Whether one was sent later is not known.'],
        [{ state: 'failed', ms: 12000, tried: null }, gone, 'failed: Nothing confirmed that it was sent. The try ended after 12 s. Whether staff sent it again could not be read.'],
        [{ state: 'sent', ms: 4100, sentAt: T + 9 * MIN }, {}, 'later: The mail server last took one at 10:11 am.' + check],
        [{ state: 'failed', ms: 12000, sentAt: T - 2 * DAY }, {}, 'later: The mail server last took one on 23 Dec, 10:02 am.' + check],
        [{ state: null, sentAt: T + SEC }, { outcome: 'error' }, 'later: The mail server last took one at 10:02 am.' + check],
        [{ state: 'failed', ms: 12000 }, {}, 'failed: Nothing confirmed that it was sent. The try ended after 12 s.'],
        [{ state: 'failed', ms: 12000 }, unread, 'failed: Nothing confirmed that it was sent. The try ended after 12 s. Whether one was sent later could not be read.'],
        [{ state: 'failed', ms: 12000 }, gone, 'failed: Nothing confirmed that it was sent. The try ended after 12 s. Whether one was sent later is not known.'],
        [{ state: 'none' }, {}, 'none: None was due. The visitor gave no email address, the thank you email is switched off, or no mail account was set up.'],
        [{ state: 'queued' }, { savedAt: NOW - 20 * MIN }, 'queued: One was due, but whether it was sent is not recorded.'],
        [{ state: 'queued' }, { savedAt: NOW - 29 * SEC }, 'on-its-way: On its way to the mail server.'],
        ...[30, 629].map((s) => [{ state: 'queued' }, { savedAt: NOW - s * SEC }, 'on-its-way: On its way to the mail server. The end of the try is not recorded yet.']),
        // the server was started again since staff tried, so the wait after a second tap begins once more
        [{ state: 'queued', tried: NOW - 2 * MIN }, { outcome: 'error', savedAt: NOW - 30 * MIN }, 'on-its-way: On its way to the mail server. The end of the try is not recorded yet. Staff tried to send it at 10:17 am, but nothing confirmed that it went out.'],
        [{ state: 'queued' }, { savedAt: NOW - 630 * SEC }, 'queued: One was due, but whether it was sent is not recorded.'],
        [{ state: 'something new' }, { savedAt: NOW - 29 * SEC }, 'not-recorded: Nothing is recorded about it, so it is not known whether one was sent.'],
        [{}, { savedAt: NOW - 29 * SEC }, 'not-yet: Nothing is recorded about it yet.'],
        [{}, { savedAt: NOW + 5 * SEC }, 'not-recorded: Nothing is recorded about it, so it is not known whether one was sent.'],
        [{}, { savedAt: NOW - 30 * SEC }, 'not-recorded: Nothing is recorded about it, so it is not known whether one was sent.'],
        [{ state: 'something new' }, {}, 'not-recorded: Nothing is recorded about it, so it is not known whether one was sent.'],
        [{}, { outcome: 'error' }, 'not-started: None is recorded. The server answered this sign off with an error. After that an email goes out only when the visitor sends the same again or staff send it.'],
        [{}, { outcome: 'save_unknown', saved: 'unknown', ...unread }, 'not-started: None was sent, because the visitor was not told that the feedback is saved.'],
        [{}, { outcome: 'error', saved: 'not-saved' }, 'not-saved: None was due, because this sign off was not saved.'],
        [{}, { outcome: 'daily_limit', saved: 'not-saved' }, 'not-saved: None was due, because this sign off was not saved. Its email address had reached the daily limit.']
    ];
    for (const [email, more, want] of cases) assert.equal(mail(email, more), want);
    assert.match(mail({ state: 'sent', ms: 4100 }, { systemAdmin: false }), /or a system admin can check the address on the Feedback page\.$/);
});

// every state that wallPresence.js can answer with, and the last load that goes with it (minutes before now)
const WALLS = { running: [0.6, 5], silent: [11, 40], 'not-seen': [17 * 60], brief: [30], waiting: [null, 20], closed: [5, 17 * 60], 'no-hours': [12], 'no-tree': [14], unused: [null, 8 * 24 * 60], off: [null], unread: [null, 30] };
const ENDINGS = [['saved', 'saved'], ['saved', 'saved_late'], ['saved', 'client_gone'], ['saved', 'error'], ['not-saved', 'error'], ['not-saved', 'daily_limit'], ['not-saved', 'client_gone'], ['unknown', 'save_unknown'], ['unknown', 'client_gone'], ['saved', null]];

test('no ending, no state of the wall and no part that is missing makes a line say more than is known', () => {
    const states = [...source('backend/features/maintenance/wallPresence.js').matchAll(/out\((?:open === false \? )?'([a-z-]+)'(?: : '([a-z-]+)')?/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
    assert.deepEqual([...new Set([...states, 'waiting'])].sort(), Object.keys(WALLS).sort(), 'a new state of the wall needs a line here');
    const recorder = source('backend/features/trace/submissionTrace.js');
    const outcomes = [...recorder.slice(recorder.indexOf('function outcomeFor'), recorder.indexOf('function createTracer')).matchAll(/(?:return|outcome =) '([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...new Set([...outcomes, 'saved_late'])].sort(), [...new Set(ENDINGS.map(([, outcome]) => outcome).filter(Boolean))].sort(), 'a new ending needs a line here');
    const RECORDS = [{ state: 'here', createdAt: T, page: 'Feedback' }, { state: 'off' }, { state: 'archived', leafKept: true, at: NOW - MIN }, { state: 'archived', leafKept: false, at: NOW - MIN }, { state: 'deleted', at: NOW - MIN }, { state: 'gone', why: '' }, { state: 'gone', why: 'bulk', at: NOW - MIN }, { state: 'unread' }, { state: 'no-number' }];
    const texts = new Set(), keys = new Set();
    let count = 0;
    // the leaf line looks at the ending only to say why nothing was saved
    const leafEndings = ENDINGS.filter(([saved], i) => saved !== 'saved' || i === 0);
    for (const [saved, outcome] of leafEndings) for (const record of RECORDS) for (const is of [true, false, 'cut', null]) for (const year of [2026, 2025]) for (const place of ['shown', 'made-room', 'unsure', null]) for (const [bare, hidden] of [[false, false], [true, false], [null, false], [false, true]])
        for (const savedAt of [NOW - 20 * SEC, NOW - 13 * MIN, NOW - 30 * DAY]) for (const own of [null, -88 * SEC, 6 * SEC]) for (const [state, times, isYoung] of [...Object.entries(WALLS), ['running', [0.6, 5], true]]) for (const before of times) {
            if ((saved !== 'saved' || !['here', 'archived'].includes(record.state)) && (state !== 'running' || year === 2025)) continue;
            count += 1;
            const f = facts({ saved, outcome, record, drawn: is, year, place, bare, hidden, from: savedAt - 90 * SEC, savedAt, loaded: own === null ? null : { kind: '3d', at: savedAt + own }, restsAt: savedAt + (own || 0) + 27 * SEC, ...(isYoung ? young(before) : wall(state, before)) });
            const { key, ok, text } = leafNow(f), where = JSON.stringify([outcome, record.state, is, year, place, bare, hidden, own, state, before, text]);
            texts.add(text);
            keys.add(key);
            const load = before === null ? null : NOW - before * MIN, there = saved === 'saved' && (record.state === 'here' || record.leafKept === true);
            const asked = Math.max(load || 0, own === null ? 0 : savedAt + own), has = own !== null || load > savedAt + 2000;
            const proven = there && savedAt <= NOW && (is === true || (is === 'cut' && own !== null)) && year === 2026 && place === 'shown' && bare === false && !hidden && state === 'running' && NOW - asked <= 255 * SEC && own !== null && NOW - savedAt - own >= 27 * SEC && !isYoung;
            assert.equal(ok === true || /^On the tree/.test(text), proven, where);
            if (/wall loaded it (at|on)/.test(text)) assert.notEqual(own, null, where);
            if (/first show at the bottom/.test(text)) assert.ok(own !== null && NOW - savedAt - own < 27 * SEC, where);
            if (/newer ones came/.test(text)) assert.equal(place, 'made-room', where);
            if (/could not be read/.test(text)) assert.ok(record.state === 'unread' || is === null || !place || bare === null || state === 'unread', where);
            if (there && is === true && year === 2026 && bare !== true && !hidden && has && ['silent', 'not-seen', 'unused'].includes(state)) assert.match(text, state === 'unused' && own !== null && NOW - savedAt - own < 7 * DAY ? /Whether a wall page runs now|Whether it is on the tree now|newer ones came|the last time that is recorded/ : /The wall has not loaded its leaves since|No wall page has loaded/, where);
        }
    for (const [saved, outcome] of ENDINGS) for (const record of RECORDS) for (const state of ['sent', 'failed', 'queued', 'none', null]) for (const ms of [null, 0, 4100]) for (const sentAt of [null, T + 5 * SEC, NOW]) for (const systemAdmin of [true, false]) for (const savedAt of [T, NOW - 5 * SEC]) {
        const { key, text } = emailNow(facts({ saved, outcome, record, email: { state, ms, sentAt }, systemAdmin, savedAt }));
        texts.add(text);
        keys.add(key);
        if (/mail server (last )?took/.test(text)) assert.ok(saved !== 'not-saved' && (state === 'sent' || sentAt !== null), text);
    }
    for (const text of texts) {
        assert.doesNotMatch(text, /[\u2013\u2014]| - |undefined|NaN|null|\[object|Infinity|Invalid|[^\d]0 ms|-\d|^[^A-Z]/, text);
        for (const sentence of text.split(/(?<=[.:])\s/)) assert.ok(sentence.split(' ').length <= 26, sentence);
    }
    assert.ok(count > 25000 && keys.size === 36, `${count} cases, ${keys.size} different answers`);
});

// ---- the reads, with rows as the tables hold them

const LITTER = 'I pledge to bin my litter.';
const trace = (more) => ({ id: 9, feedback_id: 25, outcome: 'saved', received_at: date(T - 50), committed_at: date(T), save_ms: 40, email_state: 'sent', email_ms: 4000, wall2d_at: null, wall3d_at: date(T + 4000), ...more });
const rowsOf = (n = 40) => Array.from({ length: n }, (_, i) => ({ id: i + 1, is_active: 1, comment: LITTER, answers: ['Fine', '5'], archive_status: 'not_archived', created_at: date(T + (i - 24) * MIN), email_sent_at: null }));
// as MySQL: a row has only the columns that the question names, and a column that the table does not have is an error
const ADDRESS = "EXISTS (SELECT 1 FROM users u WHERE u.id = feedback.user_id AND u.email_encrypted != '')"; // is an address stored
const only = (text, rows, sql = text.replace(ADDRESS, 'address')) => rows.map(({ address = 1, ...rest }) => ({ address, ...rest })).map((row) => Object.fromEntries(sql.slice(7, sql.search(/\sFROM\s/)).split(/,\s*(?![^(]*\))/).map((column) => {
    const [, from, name] = /^(?:al\.)?(.+?)(?: AS (\w+))?$/.exec(column.trim());
    const value = /^GROUP_CONCAT/.test(from) ? row.answers.join(' ').slice(0, 1024) : /^JSON_ARRAYAGG/.test(from) ? row.answers : row[from];
    if (value === undefined) throw new Error('Unknown column ' + from);
    return [name || from, value];
})));
const EMPTY = { kept: [], audit: [], runs: [] };
function answers(tables, spoil = {}) {
    const t = { ...EMPTY, ...tables }, newest = (list) => [...list].sort((a, b) => b.created_at - a.created_at || (b.id ?? b.feedback_id) - (a.id ?? a.feedback_id));
    // each filter and each order only works when the text of the question has it, so a condition that is lost turns a test red
    const run = async (sql, params) => {
        const has = (text) => sql.replace(/\s+/g, ' ').includes(text), when = (text, keep) => (has(text) ? keep : () => true);
        const part = /submission_traces/.test(sql) ? 'journey' : /GROUP_CONCAT/.test(sql) ? (params[0].length === 1 ? 'texts' : 'their texts') : /RESEND_/.test(sql) ? 'resent' : /audit_logs/.test(sql) ? 'audit' : /visitor_archives/.test(sql) ? 'runs'
            : /FROM archived_leaves WHERE/.test(sql) ? 'kept' : /archived_leaves/.test(sql) ? 'kept leaves' : /WHERE id = \?/.test(sql) ? 'record' : 'newest';
        run.asked.push(part);
        assert.equal(sql.split('?').length - 1, params.length, 'a value for each question mark: ' + sql);
        if (spoil[part]) return spoil[part]();
        if (part === 'journey') return t.journeys;
        if (part === 'record') return only(sql, t.rows.filter((r) => r.id === params[0]));
        if (part === 'texts' || part === 'their texts') return only(sql, t.rows.filter((r) => params[0].includes(r.id) && r.answers.length).map((r) => ({ ...r, feedback_id: r.id })));
        const from = when('created_at >= ?', (r) => r.created_at >= params[0]), to = when('created_at < ?', (r) => r.created_at < params[1]);
        const sorted = (list, id) => (has(`created_at DESC, ${id} DESC`) ? newest(list) : list);
        if (part === 'newest') return only(sql, sorted(t.rows.filter(from).filter(to).filter(when('is_active = 1', (r) => r.is_active === 1)), 'id').slice(0, params[2]));
        if (part === 'kept leaves') return only(sql, sorted(t.kept.filter(from).filter(to).filter(when('NOT EXISTS (SELECT 1 FROM feedback f WHERE f.id = al.feedback_id)', (k) => !t.rows.some((r) => r.id === k.feedback_id))), 'al.feedback_id').slice(0, params[2]));
        if (part === 'kept') return only(sql, t.kept.filter((k) => k.feedback_id === params[0]));
        if (part === 'audit') return only(sql, t.audit.filter(from).filter((a) => has(`'${a.action}'`) || !has('action IN (')).filter(when("(action != 'DELETE_FEEDBACK' OR target_id = ?)", (a) => a.action !== 'DELETE_FEEDBACK' || a.target_id === params[1])));
        if (part === 'resent') return only(sql, t.audit.filter(from).filter((a) => has(`'${a.action}'`)).filter(when('target_id = ?', (a) => a.target_id === params[1])));
        const done = (r) => ['failed', 'cleaning'].every((s) => r.status !== s || !has("status = 'done'")) && (!has('finished_at >= ?') || r.finished_at >= params[0]);
        return only(sql, t.runs.filter(when('delete_records = 1', (r) => r.delete_records !== 0)).filter((r) => done(r) || (has("OR status = 'cleaning')") && r.status === 'cleaning')));
    };
    run.asked = [];
    return run;
}
const settings = (tree = {}, count = async () => 40) => ({ read: () => ({ leafFallThreshold: 15, treeStage: 4, ...tree }), count });
const RUNNING = { state: 'running', lastAt: date(NOW - 40 * SEC).toISOString() };
const ask = (run, more = {}) => now(more.trace || trace(), { run, now: () => NOW, wall: () => RUNNING, settings: settings(), ...more });

test('the reads together: a leaf on the tree, one that made room, one that the word list stops, one of the archive', async () => {
    const run = answers({ rows: rowsOf(39) });
    let is = await ask(run);
    assert.equal(is.leaf.text, 'On the tree. The 3D wall loaded it at 10:02 am, 4.0 s after the save. It is among the newest 15 leaves, and the wall last asked for them at 10:18 am.');
    assert.match(is.email.text, /^The mail server took it after 4\.0 s\. .* or a system admin can/);
    assert.deepEqual(run.asked.sort(), ['kept leaves', 'newest', 'record', 'texts', 'their texts'], 'the archive and the audit log are only asked when the record is gone');
    const key = async (tables, more) => (await ask(answers(tables), more)).leaf.key;
    assert.equal(await key({ rows: rowsOf(40) }), 'made-room', '15 newer ones');
    const more = rowsOf(40);
    more[39].answers = ['An error'];
    assert.equal(await key({ rows: more }), 'on-tree', 'one of the 15 newer ones has no leaf');
    more[39] = { ...more[39], answers: ['Fine'], is_active: 0 };
    assert.equal(await key({ rows: more }), 'on-tree', 'one of them is switched off');
    assert.equal(await key({ rows: rowsOf(39), kept: [{ feedback_id: 900, created_at: date(T + 30 * SEC) }] }), 'made-room', 'a newer leaf that the archive kept counts too');
    assert.equal(await key({ rows: rowsOf(39), kept: [{ feedback_id: 3, created_at: date(T + 30 * SEC) }] }), 'on-tree', 'but not twice');
    const many = Array.from({ length: 20 }, (_, i) => ({ feedback_id: 800 + i, created_at: date(T - 9 * DAY + i) }));
    assert.equal(await key({ rows: rowsOf(39), kept: [...many, { feedback_id: 900, created_at: date(T + 30 * SEC) }] }), 'made-room', 'also behind many older ones');
    // the year begins in Singapore before the clock of a server in UTC says so: those leaves are for the next tree
    const next = date(Date.UTC(2026, 11, 31, 16));
    assert.equal(await key({ rows: [...rowsOf(39), { ...rowsOf(1)[0], id: 700, created_at: next }], kept: [{ feedback_id: 900, created_at: next }] }), 'on-tree');
    assert.equal(await key({ rows: rowsOf(39) }, { settings: settings({ leafFallThreshold: 14 }) }), 'made-room');
    for (const max of [0.4, -3]) assert.match((await ask(answers({ rows: rowsOf(25) }), { settings: settings({ leafFallThreshold: max }) })).leaf.text, /It is the newest leaf, and/, 'the tree shows at least one leaf');
    is = await ask(answers({ rows: rowsOf(39) }), { trace: trace({ wall2d_at: date(T + 9000) }) });
    assert.match(is.leaf.text, /The 3D wall loaded it at 10:02 am, 4\.0 s after the save/, 'the wall that had it first');
    const bad = rowsOf(39);
    bad[24].answers = ['This was so bad', '5'];
    is = await ask(answers({ rows: bad }));
    assert.equal(is.leaf.key, 'flagged');
    assert.doesNotMatch(JSON.stringify(is.leaf) + JSON.stringify(is.email), /so bad|litter|"bad"/, 'which word it was stays on the server');
    const old = rowsOf(39).filter((r) => r.id !== 25), kept = [{ feedback_id: 25, created_at: date(T), archived_at: date(NOW - 2 * DAY) }];
    is = await ask(answers({ rows: old, kept }));
    assert.match(is.leaf.text, /^On the tree\. .* Its record was archived on 23 Dec, and its leaf was kept\.$/);
    is = await ask(answers({ rows: old, audit: [{ action: 'DELETE_FEEDBACK', target_id: 25, created_at: date(NOW - MIN) }] }));
    assert.equal(is.leaf.text, 'Gone. An admin deleted this sign off at 10:18 am.');
    assert.equal(await key({ rows: old, audit: [{ action: 'DELETE_FEEDBACK', target_id: 26, created_at: date(NOW - MIN) }] }), 'gone');
    is = await ask(answers({ rows: old, audit: [{ action: 'DELETE_ARCHIVE_BY_DATE', target_id: null, created_at: date(NOW - MIN) }] }));
    assert.match(is.leaf.text, /Archived feedback was deleted on 25 Dec, and this one may be among it/);
    assert.equal(await key({ rows: old, runs: [{ finished_at: date(NOW - MIN), feedback_before: date(NOW - 2 * MIN) }] }), 'archived');
    // sent again after the first time was saved: a wall that asked in between can have had the leaf
    const first = rowsOf(39);
    first[24].created_at = date(T - 2 * MIN - 30 * SEC);
    is = await ask(answers({ rows: first }), { trace: trace({ wall3d_at: null }), wall: () => ({ state: 'closed', lastAt: date(T - 90 * SEC).toISOString() }) });
    assert.match(is.leaf.text, /The wall last loaded its leaves at 10:00 am, at about the time of the save\./);
    // the wall loaded it 13 s ago, or the other wall did. The leaf that takes its place is not on the wall yet
    const just = (settings_, more) => ask(answers({ rows: rowsOf(39) }), { trace: trace({ wall3d_at: date(NOW - 13 * SEC), ...more }), settings: settings(settings_) });
    assert.deepEqual([(await just({ leafShowcaseSeconds: 0, leafFloatMs: 2000 })).leaf.key, (await just({ leafShowcaseSeconds: 12 })).leaf.key, (await just({ leafShowcaseSeconds: 0, leafFloatMs: 20000 })).leaf.key, (await just({})).leaf.key, (await just({ leafFloatMs: 2000 })).leaf.key,
        (await just({ leafShowcaseSeconds: 90, leafFloatMs: 2000 }, { wall3d_at: date(NOW - 60 * SEC) })).leaf.key, (await just({ leafShowcaseSeconds: -20, leafFloatMs: 2000 }, { wall3d_at: date(NOW - 5 * SEC) })).leaf.key],
    ['on-tree', 'landing', 'landing', 'landing', 'landing', 'on-tree', 'landing'], 'a setting that is missing or out of its range counts as the wall counts it');
    assert.equal((await just({}, { wall2d_at: date(T + 9000) })).leaf.key, 'landing');
    const newer = rowsOf(41);
    newer[37].answers = ['We walked. '.repeat(120), 'An error'];
    newer[40].created_at = date(NOW - 20 * SEC);
    assert.equal(await key({ rows: newer }), 'room-soon', 'the 15th that surely has a leaf came after the wall asked');
    const inArchive = rowsOf(39);
    inArchive[24].archive_status = 'archived';
    assert.match((await ask(answers({ rows: inArchive }))).email.text, /on the Archived Feedback page\.$/);
    // the page that lists the record, for the link of its number
    const off = rowsOf(39), pageOf = async (rows) => (await ask(answers({ rows }))).page;
    off[24].is_active = 0;
    assert.deepEqual([await pageOf(rowsOf(39)), await pageOf(inArchive), await pageOf(off), await pageOf(rowsOf(24))], ['Feedback', 'Archived Feedback', '', '']);
    // another record has the number now, and its email is not the one of this sign off
    const other = rowsOf(39);
    other[24] = { ...other[24], created_at: date(NOW - 2 * MIN), email_sent_at: date(NOW - MIN) };
    is = await ask(answers({ rows: other }), { trace: trace({ email_state: 'failed' }) });
    assert.deepEqual([is.leaf.key, is.email.key, is.page], ['gone', 'failed', ''], 'and no link leads to the other visitor');
    // runs that took nothing: one that only made a file, one that failed, and other things in the audit log
    const took = { finished_at: date(NOW - MIN), feedback_before: date(NOW - 2 * MIN) };
    assert.equal(await key({ rows: old, runs: [{ ...took, finished_at: null, status: 'cleaning' }] }), 'archived', 'this one still deletes the photos');
    for (const no of [{ delete_records: 0 }, { status: 'failed' }, { status: 'cleaning', finished_at: null, feedback_before: date(T - MIN) }]) assert.equal(await key({ rows: old, runs: [{ ...took, ...no }] }), 'gone');
    is = await ask(answers({ rows: old, audit: [{ action: 'LOGIN_SUCCESS', target_id: 25, created_at: date(NOW - MIN) }] }));
    assert.match(is.leaf.text, /Why is not recorded\.$/);
    // the audit log and the runs are only read from the time of the save on
    const read = [], tables = answers({ rows: old });
    await ask((sql, params) => { read.push([sql, params[0]]); return tables(sql, params); });
    for (const part of [/audit_logs WHERE .* AND created_at >= \? AND/s, /visitor_archives\s+WHERE .* AND finished_at >= \?/]) assert.equal(+read.find(([sql]) => part.test(sql))[1], T - 2000);
    // the email went out later
    const again = rowsOf(39);
    again[24].email_sent_at = date(NOW - MIN);
    assert.equal((await ask(answers({ rows: again }), { trace: trace({ email_state: 'failed' }), systemAdmin: true })).email.key, 'later');
});

test('the growth stage: the saved one, or in Auto the one that the number of leaves gives, and all are counted only when the newest do not tell', async () => {
    let counted = 0;
    const auto = (count, stage1 = 5) => settings({ treeStageMode: 'auto', treeStage: 0, leafThresholds: { stage1 } }, async () => { counted += 1; return count(); }), never = auto(async () => 0);
    const leaf = async (rows, tree, more) => (await ask(answers({ rows, ...more }), { settings: tree })).leaf;
    assert.equal((await leaf(rowsOf(39), settings({ treeStage: 0 }))).key, 'bare');
    // ids 21 to 25: five leaves are the first stage
    const five = rowsOf(25).slice(-5), with_ = (answers) => five.map((row, i) => (i ? row : { ...row, answers }));
    assert.equal((await leaf(five, never)).key, 'on-tree');
    assert.equal((await leaf(five.slice(1), never)).key, 'bare');
    assert.equal((await leaf(five.slice(1), never, { kept: [{ feedback_id: 900, created_at: date(T - DAY) }] })).key, 'bare', 'the stage does not count the leaves of the archive');
    assert.equal((await leaf(with_(['An error']), never)).key, 'bare', 'a sign off that the tree leaves out does not count');
    assert.equal((await leaf([...five.slice(1), { ...five[0], created_at: date(Date.UTC(2025, 11, 31, 15, 59)) }], never)).key, 'bare', 'and one of the year before neither');
    assert.equal(counted, 0);
    // one of the five may have a leaf or not, and more leaves than were read
    const cut = with_(['We walked. '.repeat(120), 'An error']);
    assert.equal((await leaf(cut, auto(async () => 4))).key, 'bare');
    assert.equal((await leaf(cut, auto(async () => 5))).key, 'on-tree');
    assert.equal((await leaf(rowsOf(130), auto(async () => 199, 200))).key, 'bare');
    assert.equal((await leaf(rowsOf(130), auto(async () => 200, 200))).key, 'made-room');
    assert.equal(counted, 4);
    // the count fails: the saved stage is not told as the present one
    assert.match((await leaf(cut, auto(async () => { throw new Error('down'); }))).text, /Whether it is on the tree now could not be read\.$/);
    // the newest leaves could not be read: a database in trouble is not asked for all of them
    counted = 0;
    const down = await ask(answers({ rows: five }, { newest: () => { throw new Error('down'); } }), { settings: never });
    assert.match(down.leaf.text, /Whether it is on the tree now could not be read\.$/);
    assert.equal(counted, 0);
});

test('the 3D tree without leaves is only a reason while the walls show the 3D tree', async () => {
    const at = (file) => require.resolve('../../backend/features/parameters/' + file), files = [at('store'), at('treeDisplay')], was = files.map((file) => require.cache[file]);
    let config = {};
    delete require.cache[files[1]];
    require.cache[files[0]] = { id: files[0], filename: files[0], loaded: true, exports: { readParametersConfig: () => config } };
    try {
        for (const [mode, leaves, key] of [['3d', false, 'hidden'], ['3d', true, 'on-tree'], ['3d', undefined, 'on-tree'], ['2d', false, 'on-tree']]) {
            config = { treeParameters: { treeDisplayMode: mode, treeStage: 4 }, tree3dParameters: { showFeedbackLeaves: leaves } };
            assert.equal((await ask(answers({ rows: rowsOf(39) }), { settings: { ...signOffNow.treeSettings, count: async () => 40 } })).leaf.key, key, mode + ' ' + leaves);
        }
        // a layout of the 2D wall without a tree is told whatever the wall does
        for (const [mode, kind, key] of [['2d', 'text', 'no-tree'], ['2d', 'tree', 'on-tree'], ['3d', 'text', 'on-tree']]) {
            config = { treeParameters: { treeDisplayMode: mode, treeStage: 4 }, layoutSettings: { wallItems: [{ kind }] } };
            assert.equal((await ask(answers({ rows: rowsOf(39) }), { settings: signOffNow.treeSettings })).leaf.key, key, mode + ' ' + kind);
        }
        config = {};
        assert.deepEqual(signOffNow.treeSettings.read(), { leafFloatMs: undefined, hidden: false, noTree: false });
    } finally {
        files.forEach((file, i) => { if (was[i]) require.cache[file] = was[i]; else delete require.cache[file]; });
    }
});

test('the year of the leaf and of the tree in Singapore, from its first second to its last', async () => {
    const zone = process.env.TZ, newYear = Date.UTC(2026, 11, 31, 16);
    try {
        process.env.TZ = 'Asia/Singapore'; // as the PC of the kiosk
        assert.equal(new Date(newYear).getFullYear(), 2027, 'this computer can change its zone');
        for (const [saved, later, key] of [[0, MIN, 'on-tree'], [7 * HOUR, 7.9 * HOUR, 'on-tree'], [-SEC, MIN, 'last-year'], [-HOUR, -MIN, 'on-tree']]) {
            const at = newYear + later, created = date(newYear + saved);
            const { leaf } = await now(trace({ received_at: created, committed_at: created, wall3d_at: date(+created + SEC) }), { run: answers({ rows: [{ ...rowsOf(1)[0], id: 25, created_at: created }] }), now: () => at, settings: settings(), wall: () => ({ state: 'running', lastAt: date(at - SEC).toISOString() }) });
            assert.equal(leaf.key, key, leaf.text);
        }
    } finally {
        if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
});

test('the leaves are counted over the connections of the saves: only one count is out, however many sheets ask', async (t) => {
    const path = require.resolve('../../backend/features/tree/routes'), was = require.cache[path], ends = [], { count } = signOffNow.treeSettings;
    require.cache[path] = { id: path, filename: path, loaded: true, exports: { countLiveTreeLeaves: () => new Promise((resolve) => { ends.push(resolve); }) } };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const spin = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
    try {
        for (let i = 0; i < 10; i += 1) {
            const asked = Promise.allSettled([count(), count()]);
            await spin();
            t.mock.timers.tick(3000);
            assert.deepEqual((await asked).map((a) => a.status), ['rejected', 'rejected']);
        }
        assert.equal(ends.length, 1);
        ends[0](7);
        await spin();
        const asked = count();
        await spin();
        ends[1](0);
        assert.equal(await asked, 0, 'an empty tree is an answer');
    } finally {
        if (was) require.cache[path] = was; else delete require.cache[path];
    }
});

test('what became of the email that staff sent again: from its record or the Audit Logs, also after the page was loaded again', async () => {
    const FAILED = 'Nothing confirmed that it was sent. The try ended after 4.0 s.', BACK = ' Staff tried to send it at 10:17 am, but nothing confirmed that it went out.';
    const press = (min, action = 'RESEND_VISITOR_EMAIL_FAILED', target_id = 25) => ({ action, target_id, created_at: date(NOW - min * MIN) }), rows = rowsOf(39);
    const email = async (audit, more = {}, spoil, own = rows) => { const run = answers({ rows: own, audit }, spoil), is = (await ask(run, { trace: trace({ email_state: 'failed', ...more }) })).email; return [is.key, is.text, is.tried, run.asked.includes('resent')]; };
    assert.deepEqual(await email([]), ['failed', FAILED, undefined, true]);
    assert.deepEqual(await email([press(9), press(2)]), ['failed', FAILED + BACK, NOW - 2 * MIN, true], 'the last try');
    assert.deepEqual(await email([press(2, undefined, 26), press(18)]), ['failed', FAILED, undefined, true], 'the try of another sign off, and one from before this save');
    // the answer to a try of staff was lost: the visitor can have that email, so it is asked for first, also after a later try that surely failed
    const LOST = 'RESEND_VISITOR_EMAIL_UNSURE', NEXT = 'First ask the visitor whether the email arrived', full = async (audit, more) => { const { key, ok, text, tried, next = '' } = (await ask(answers({ rows, audit }), { trace: trace({ email_state: 'failed', ...more }) })).email; return [key, ok, text, tried, next.includes(NEXT)]; };
    assert.deepEqual(await full([press(9), press(2, LOST)]), ['unsure', null, FAILED + ' Staff sent it at 10:17 am, but the answer of the mail server was lost.', NOW - 2 * MIN, true]);
    assert.deepEqual(await full([press(9, LOST), press(2)]), ['unsure', null, FAILED + BACK, NOW - 2 * MIN, true]);
    assert.equal((await full([press(9, LOST), press(2, 'RESEND_VISITOR_EMAIL')]))[0], 'later', 'the next one went out');
    // it went out, but the record could not be written: the Audit Logs still know it
    assert.equal((await email([press(2, 'RESEND_VISITOR_EMAIL'), press(1)]))[1].slice(0, 42), 'The mail server last took one at 10:17 am.');
    // the record and the Audit Logs: the newer one is told
    const written = rows.map((r) => (r.id === 25 ? { ...r, email_sent_at: date(NOW - MIN) } : r));
    assert.match((await email([press(5, 'RESEND_VISITOR_EMAIL')], {}, {}, written))[1], /^The mail server last took one at 10:18 am\./);
    assert.deepEqual(await email([], {}, { resent: () => { throw new Error('down'); } }), ['failed', FAILED + ' Whether staff sent it again could not be read.', null, true], 'not read is not the same as nobody');
    assert.deepEqual(await email([press(2)], { email_state: null, outcome: 'error' }), ['not-started', 'None is recorded. The server answered this sign off with an error. After that an email goes out only when the visitor sends the same again or staff send it.' + BACK, NOW - 2 * MIN, true]);
    assert.deepEqual(await email([press(2)], { email_state: null, outcome: 'save_unknown' }), ['not-started', 'None was sent, because the visitor was not told that the feedback is saved.' + BACK, NOW - 2 * MIN, true]);
    assert.deepEqual(await email([], { email_state: null }), ['not-recorded', 'Nothing is recorded about it, so it is not known whether one was sent.', undefined, true]);
    for (const email_state of ['sent', 'none']) assert.equal((await email([press(2)], { email_state }))[3], false, 'nobody can send that one again from here');
    // a number that another sign off has now: its emails say nothing about this one
    assert.doesNotMatch((await email([press(2)], {}, {}, rows.map((r) => (r.id === 25 ? { ...r, created_at: date(NOW - 3 * MIN) } : r))))[1], /Staff/);
});

test('an email that staff sent again is still known after the record is gone, but not when another sign off has its number', async () => {
    const again = (action) => ({ action, target_id: 25, created_at: date(NOW - 2 * MIN) }), sent = again('RESEND_VISITOR_EMAIL'), without = rowsOf(39).filter((r) => r.id !== 25);
    const kept = [{ feedback_id: 25, created_at: date(T), archived_at: date(NOW - MIN) }], deleted = { action: 'DELETE_FEEDBACK', target_id: 25, created_at: date(NOW - MIN) }, run = [{ status: 'done', finished_at: date(NOW - MIN), feedback_before: date(NOW - 5 * MIN) }];
    const email = async (tables, spoil) => { const { leaf, email: is } = await ask(answers({ rows: without, ...tables }, spoil), { trace: trace({ email_state: 'failed' }) }); return [leaf.key, is.key, is.text, !!is.again]; };
    const TOOK = 'The mail server last took one at 10:17 am. If it did not arrive, the visitor can look in the spam folder.', FAILED = 'Nothing confirmed that it was sent. The try ended after 4.0 s.';
    assert.deepEqual(await email({ audit: [sent], kept }), ['on-tree', 'later', TOOK, false], 'archived, with its leaf');
    assert.deepEqual(await email({ audit: [sent], runs: run }), ['archived', 'later', TOOK, false], 'archived without it');
    assert.deepEqual(await email({ audit: [sent, deleted] }), ['deleted', 'later', TOOK, false]);
    assert.deepEqual(await email({ audit: [again('RESEND_VISITOR_EMAIL_FAILED')], runs: run }), ['archived', 'failed', FAILED + ' Staff tried to send it at 10:17 am, but nothing confirmed that it went out. Whether one was sent later is not known.', false]);
    assert.deepEqual(await email({ audit: [sent], runs: run }, { resent: () => { throw new Error('down'); } }), ['archived', 'failed', FAILED + ' Whether staff sent it again could not be read.', false]);
    const other = [...without, { ...without[0], id: 25, created_at: date(NOW - 3 * MIN) }];
    assert.deepEqual((await email({ audit: [sent], rows: other })).slice(0, 3), ['gone', 'failed', FAILED + ' Whether one was sent later is not known.']);
    assert.deepEqual((await email({ audit: [sent] }, { record: () => { throw new Error('down'); } })).slice(0, 3), ['unread', 'failed', FAILED + ' Whether one was sent later could not be read.']);
});

test('"Send the email again" is refused while the first try can run, and when one went out already', async (t) => {
    const record = { id: 25, created_at: date(T), email_sent_at: null }, first = (email_state, savedMs, more) => ({ id: savedMs, outcome: 'saved', email_state, received_at: date(savedMs - SEC), committed_at: date(savedMs), ...more });
    const says = async (trace, { audit = [], own = {}, ...more } = {}) => {
        const asked = [], run = async (sql, params) => { asked.push(params); const columns = /SELECT (.*) FROM submission_traces WHERE feedback_id = \?/.exec(sql); return columns ? (trace ? [Object.fromEntries(columns[1].split(', ').map((name) => [name, trace[name]]))] : []) : audit.map(([action, ms]) => ({ action, created_at: date(ms) })); };
        const stop = await noResend({ ...record, ...own }, { run, now: () => NOW, ...more });
        assert.ok(asked.every((params) => params.at(-1) === 25), JSON.stringify(asked));
        return stop && stop.join(' ');
    };
    const RUNS = '409 The first try may still be running', young = { own: { created_at: date(NOW - MIN) } };
    assert.equal(await says(first('queued', NOW - MIN), young), RUNS);
    const limit = (ms) => says(first('queued', NOW - ms), { own: { created_at: date(NOW - ms) } });
    assert.deepEqual([await limit(EMAIL_TRY_MS - 1), await limit(EMAIL_TRY_MS)], [RUNS, null], 'a try whose end was lost does not keep the button away for ever');
    assert.equal(await says(first('queued', NOW + 30 * SEC), { own: { created_at: date(NOW + 30 * SEC) } }), RUNS, 'the clock was put back');
    // the clock was put back since: how old the save is cannot be told, so the time counts from the first look, by the timer of the program
    const real = performance.now.bind(performance);
    let later = 0;
    t.mock.method(performance, 'now', () => real() + later);
    for (const ahead of [3 * SEC, 10 * MIN, 24 * 60 * MIN]) {
        later = 0;
        assert.equal(await limit(-ahead), RUNS, 'it can have been saved just now');
        later = EMAIL_TRY_MS - SEC;
        assert.equal(await limit(-ahead), RUNS);
        later = EMAIL_TRY_MS + SEC;
        assert.equal(await limit(-ahead), null, 'nobody waits for the clock to catch up');
    }
    const row = { id: 5, email_state: 'queued', received_at: date(NOW + MIN), committed_at: date(NOW + MIN) }, own = { created_at: date(NOW + MIN) };
    later = 0;
    assert.equal(await says(row, { own }), RUNS);
    later = EMAIL_TRY_MS + SEC;
    assert.equal(await says(row, { own, now: () => NOW + 2 * MIN }), null, 'and not once more after it has caught up');
    // the visitor was told that it is not known, and tapped again 25 minutes later: only then the email began
    // after a refresh its screen counts as left, and the server can still find the save and send the email with the second tap
    for (const outcome of ['error', 'save_unknown', 'client_gone', 'saved_late']) {
        const tap = (min) => says(first('queued', NOW - min * MIN - later, { outcome }), { own: { created_at: date(NOW - min * MIN - later) } });
        later = 0;
        assert.deepEqual([await tap(25), await tap(50), await tap(51)], [RUNS, RUNS, null], outcome);
        later = 0;
        const row9 = first('queued', NOW - 25 * MIN, { outcome, id: outcome }), own9 = { created_at: date(NOW - 25 * MIN) };
        assert.equal(await says(row9, { own: own9 }), RUNS);
        later = EMAIL_TRY_MS + SEC;
        assert.equal(await says(row9, { own: own9 }), null);
    }
    // the feedback table was emptied, its numbers start again, and the next sign off takes over the row that somebody had looked at
    later = 0;
    const taken = (min) => says(first('queued', NOW - min * MIN, { outcome: 'error', id: 12 }), { own: { created_at: date(NOW - min * MIN) } });
    assert.equal(await taken(20), RUNS);
    later = EMAIL_TRY_MS + SEC;
    assert.deepEqual([await taken(20), await taken(1)], [null, RUNS], 'its own time counts from its own first look');
    assert.equal(await limit(25 * MIN), null, 'one that was told goes by the time of its save');
    const seen = (id) => emailNow(facts({ id: `${id} ${NOW + MIN}`, savedAt: NOW + MIN, email: { state: 'queued', ms: null, sentAt: null } })).key;
    assert.deepEqual([seen(5), seen(6)], ['queued', 'on-its-way'], 'the page offers the button when the server would send it');
    const tapped = (outcome) => emailNow(facts({ outcome, savedAt: NOW - 25 * MIN, email: { state: 'queued', ms: null, sentAt: null } })).key;
    assert.deepEqual([tapped('error'), tapped('saved')], ['on-its-way', 'queued']);
    const read = async (id) => (await ask(answers({ rows: rowsOf(39) }), { trace: trace({ ...row, id }) })).email.key;
    assert.deepEqual([await read(5), await read(7)], ['queued', 'on-its-way'], 'each row has its own time');
    assert.equal(await says(first('queued', NOW - 4 * MIN), young), null, 'a row of an older sign off with this number');
    assert.equal(await says(first('queued', NOW - MIN, { committed_at: null }), young), RUNS, 'without the time of the save its arrival counts');
    for (const state of ['failed', 'none', null]) assert.equal(await says(first(state, NOW - MIN), young), null, String(state));
    assert.equal(await says(null), null, 'the recording was off, or the row is older than 30 days');
    // the feedback table was emptied, and its numbers start again: what staff sent to an older visitor says nothing about this one
    const since = (ms) => noResend({ id: 7, created_at: date(T), email_sent_at: null }, { now: () => T + 60 * MIN, run: async (sql, [from]) => (/audit_logs/.test(sql) ? [{ action: 'RESEND_VISITOR_EMAIL', created_at: date(ms) }].filter((r) => r.created_at >= from) : []) });
    assert.deepEqual([await since(T - 3 * 24 * 60 * MIN), (await since(T + MIN))[0]], [null, 409]);
    // any that went out by now was sent by somebody else, or the first one came late
    const TOOK = '409 The mail server already took one at 10:16 am', went = NOW - 3 * MIN;
    assert.deepEqual([await says(null), await says(null, { own: { email_sent_at: date(went) } })], [null, TOOK]);
    assert.deepEqual([await says(null, { audit: [['RESEND_VISITOR_EMAIL', went]] }), await says(null, { audit: [['RESEND_VISITOR_EMAIL_FAILED', went]] })], [TOOK, null], 'its record could not be written, and a try that failed');
    const ended = first('sent', NOW - MIN), took = 'The mail server already took one';
    assert.deepEqual([await says(ended, young), await says(ended, { own: { created_at: date(went), email_sent_at: date(went) } }), await says(first('sent', NOW - 4 * MIN), young)],
        ['409 ' + took, TOOK, null], 'the first try says that it was sent, and its time could not be written');
    await assert.rejects(noResend(record, { run: async (sql) => { if (/audit_logs/.test(sql)) throw new Error('down'); return []; } }), /down/);
});

test('only a wall that is known to have stopped sends somebody to look at it', () => {
    const look = (more) => { const { key, look: go } = leafNow(facts(more)); return key + ' ' + !!go; }, own = { loaded: null }, room = { place: 'made-room', roomAt: NOW - 5 * MIN };
    const old = { savedAt: NOW - 9 * DAY, loaded: { kind: '3d', at: NOW - 8 * DAY } };
    for (const state of ['silent', 'not-seen', 'unused']) assert.deepEqual([look({ ...old, ...wall(state, 30) }), look({ ...own, ...wall(state, 30) }), look({ ...own, ...room, ...wall(state, 30) })], ['wall-away true', 'wall-behind true', 'wall-missed true'], state);
    for (const [state, min] of [['closed', 30], ['waiting', 30], ['no-hours', 30], ['brief', 30], ['running', 19]]) assert.deepEqual([look({ ...own, ...wall(state, min) }), look({ ...own, ...room, ...wall(state, min) })], ['wall-behind false', 'wall-missed false'], state);
});

test('Feedback Reports is only named when it has a row of this sign off with the word', async () => {
    const listed = async (more) => { const { leaf } = await ask(answers({ rows: rowsOf(39).map((r) => (r.id === 25 ? { ...r, ...more } : r)) })); return [leaf.key, leaf.listed]; };
    assert.deepEqual(await listed({ comment: 'This is terrible.' }), ['flagged', true]);
    assert.deepEqual(await listed({ answers: ['Fine', 'terrible'] }), ['flagged', true]);
    assert.deepEqual(await listed({ comment: 'This is terrible.', archive_status: 'archived' }), ['flagged', undefined], 'that page leaves archived ones out');
    assert.deepEqual(await listed({ answers: ['we shut', 'up the shop'] }), ['flagged', undefined], 'the tree joins the answers, that page reads each one alone');
    assert.deepEqual(await listed({}), ['on-tree', undefined]);
});

const line = (run, more = {}) => signOffNow.treeLine({ run, now: () => NOW, wall: () => RUNNING, settings: settings(), ...more });
test('the line about the newest leaves: each thing it can say, and nothing when a part is not sure', async (t) => {
    const rows = rowsOf(40), run = answers({ rows }), NEWEST = 'The tree has room for the newest 15 leaves. The oldest of them now is from 10:03 am.';
    assert.equal(await line(run), NEWEST);
    assert.deepEqual([...run.asked].sort(), ['kept leaves', 'newest', 'their texts'], 'it never reads the whole tree');
    const say = (more, tables = { rows }, spoil) => line(answers(tables, spoil), more), at = (state, min) => ({ wall: () => wall(state, min).wall }), few = { rows: rowsOf(40).slice(0, 14) };
    const cases = [
        [{ settings: settings({ noTree: true }) }, 'The saved layout of the wall has no tree.'], [at('no-tree', 1), 'The saved layout of the wall has no tree.'],
        [{ settings: settings({ hidden: true }) }, 'The wall shows no leaves, because "Show a leaf for each feedback on the 3D tree" is switched off in the tree settings.'],
        [{ settings: settings({ treeStage: 0 }) }, 'The tree shows no leaves now, because its growth stage is 0.'],
        [at('unused', null), 'No wall page has loaded its leaves in the last 7 days.'],
        [at('silent', 20), 'The wall has not loaded its leaves since 9:59 am, so its page may be closed or frozen.'], [at('not-seen', 20), 'The wall has not loaded its leaves since 9:59 am, so its page may be closed or frozen.'],
        // it is about the saved leaves, so it stays true while the kiosk is closed. Else it is only said while a wall is known to ask for them
        [at('closed', 20), NEWEST], [at('running', 4), NEWEST], ...[at('running', 5), at('waiting', 20), at('no-hours', 20), at('brief', 20), at('off', null), at('unread', null)].map((one) => [one, null, 'whether a wall runs is not known']),
        [{ settings: settings({ leafFallThreshold: 2 }) }, null], [{ settings: settings({ leafFallThreshold: 3 }) }, 'The tree has room for the newest 3 leaves. The oldest of them now is from 10:15 am.'],
        [{ now: () => NOW - 2 * HOUR }, null, 'the clock of the server was put back']
    ];
    for (const [more, want, why] of cases) assert.equal(await say(more), want, why || want);
    assert.equal(await say({}, few), 'The tree still has room, so it keeps every leaf of this year.');
    assert.equal(await say({}, { rows: [] }), 'The tree has no leaf of this year.');
    // 14 leaves were found, and older ones were not read
    const found = (until) => signOffNow.treeText({ now: NOW, max: 15, bare: false, leaves: { list: few.rows.map((r) => ({ id: r.id, createdAt: +r.created_at, sure: true })), until }, ...wall('running', 1) });
    assert.deepEqual([found(0), found(NOW - HOUR)], ['The tree still has room, so it keeps every leaf of this year.', null]);
    // one reading serves everybody who asks within 2 seconds
    let tick = 1000;
    const clock = t.mock.method(performance, 'now', () => tick), again = answers({ rows }), readings = async (ms) => { tick += ms; await line(again); return again.asked.filter((part) => part === 'newest').length; };
    assert.deepEqual([await readings(0), await readings(1999), await readings(1)], [1, 1, 2]);
    clock.mock.restore();
    // in Auto the stage comes from the number of leaves. Where only a count of the whole tree could tell it, nothing is said
    const auto = { settings: settings({ treeStageMode: 'auto', leafThresholds: { stage1: 10, stage2: 20, stage3: 30, stage4: 40 } }, () => { throw new Error('counted'); }) };
    assert.equal(await say(auto), NEWEST);
    assert.equal(await say(auto, { rows: rowsOf(120).map((r) => ({ ...r, comment: 'terrible', created_at: date(NOW - r.id * SEC) })) }), null);
    // on 1 January the stage is 0 because the year has no leaf, and not because somebody changed it
    const BARE = 'The tree shows no leaves now, because its growth stage is 0.', four = rowsOf(4), lastYear = four.map((r) => ({ ...r, created_at: date(Date.UTC(2025, 11, 31, 15, 59)) }));
    for (const none of [[], lastYear, four.map((r) => ({ ...r, comment: 'terrible' }))]) assert.equal(await say(auto, { rows: none }), 'The tree has no leaf of this year.');
    assert.deepEqual([await say(auto, { rows: four }), await say({ settings: settings({ treeStage: 0 }) }, { rows: [] })], [BARE, BARE], 'too few leaves, and a stage that was chosen');
    assert.equal(await say({ ...auto, now: () => NOW - 2 * HOUR }), null, 'the clock of the server was put back');
    // 25 leaves are enough for the place of the newest 15, but not to know the stage
    const half = rowsOf(120).map((r) => ({ ...r, comment: r.id > 25 ? 'terrible' : LITTER, created_at: date(NOW - r.id * SEC) }));
    assert.equal(await say({ settings: { ...auto.settings, read: () => ({ ...auto.settings.read(), leafThresholds: { stage1: 30, stage2: 40, stage3: 50, stage4: 60 } }) } }, { rows: half }), null);
    assert.match(await say({}, { rows: half }), /^The tree has room for the newest 15 leaves\./);
    for (const part of ['newest', 'their texts', 'kept leaves']) await assert.rejects(say({}, { rows }, { [part]: () => { throw new Error('down'); } }), /down/, part);
});

test('the line about the newest leaves agrees with the line of every single leaf', async () => {
    const LONG = 'fine '.repeat(220) + 'terrible', words = ['Fine', 'terrible', LONG], kinds = new Set();
    let seed = 7, told = 0, compared = 0;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 160; round++) {
        const max = 3 + random(5), spread = 1 + random(4), many = round % 4 === 0, bad = random(3) * 3, size = many ? 100 + random(40) : random(60); // many: more than one reading takes
        const rows = rowsOf(size).map((r) => ({ ...r, created_at: date(NOW - (1 + random(40 * spread)) * 10 * SEC), answers: [many ? words[random(40) ? 1 : 0] : random(10) < bad ? words[1 + random(2)] : words[0]] }));
        const kept = Array.from({ length: random(many ? 20 : 6) }, (_, i) => ({ feedback_id: 900 + i, created_at: date(NOW - (1 + random(80 * spread)) * 10 * SEC), archived_at: date(NOW - SEC) }));
        const tables = { rows, kept }, own = settings({ leafFallThreshold: max }), text = await line(answers(tables), { settings: own });
        const all = [...rows.filter((r) => r.answers[0] !== 'terrible'), ...kept].sort((a, b) => b.created_at - a.created_at || (b.id ?? b.feedback_id) - (a.id ?? a.feedback_id));
        kinds.add(text === null ? 'nothing' : text.split(/[ .,]/).slice(0, 4).join(' '));
        if (text === null) continue;
        // what the wall shows, worked out from the whole tables
        if (/no leaf/.test(text)) assert.equal(all.length, 0);
        if (/still has room/.test(text)) assert.ok(all.length > 0 && all.length < max, String(all.length));
        if (!/^The tree has room/.test(text)) continue;
        told += 1;
        const oldest = all[max - 1];
        assert.equal(text, `The tree has room for the newest ${max} leaves. The oldest of them now is from ${/from (.*)\.$/.exec(text)[1]}.`);
        assert.equal(/from (.*)\.$/.exec(text)[1], new Date(oldest.created_at).toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit', hour12: true }), JSON.stringify([round, max]));
        for (const i of [max - 1, max]) { // the last one that has room, and the first one that has none
            const one = all[i];
            if (!one || one.feedback_id || one.answers[0] !== 'Fine') continue;
            compared += 1;
            const is = (await ask(answers(tables), { settings: own, trace: trace({ feedback_id: one.id, received_at: one.created_at, committed_at: one.created_at, wall3d_at: date(+one.created_at + 5 * SEC) }) })).leaf;
            assert.equal(['made-room', 'room-soon'].includes(is.key), i >= max, JSON.stringify([round, i, max, is.text]));
        }
    }
    assert.ok(told > 40 && compared > 40 && kinds.size === 4, JSON.stringify([told, compared, [...kinds]]));
});

test('each part that cannot be read costs only its own sentence, also when the database hangs', async (t) => {
    const down = () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }, hang = () => new Promise(() => {});
    const LOADED = 'The 3D wall loaded it at 10:02 am, 4.0 s after the save. ', gone = rowsOf(39).filter((r) => r.id !== 25), failed = trace({ email_state: 'failed' });
    const cases = [
        ['record', rowsOf(39), LOADED + 'Whether it is on the tree now could not be read.', /later could not be read\.$/],
        ['texts', rowsOf(39), LOADED + 'Whether it is on the tree now could not be read.', /ended after 4\.0 s\.$/],
        ['newest', rowsOf(39), LOADED + 'Whether it is on the tree now could not be read.', /ended after 4\.0 s\.$/],
        ['their texts', rowsOf(39), LOADED + 'Whether it is on the tree now could not be read.', /ended after 4\.0 s\.$/],
        ['kept leaves', rowsOf(39), LOADED + 'Whether it is on the tree now could not be read.', /ended after 4\.0 s\.$/],
        ['kept', gone, 'Its record is not in the database any more. Why could not be read just now.', /later is not known\.$/],
        ['audit', gone, 'Its record is not in the database any more. Why could not be read just now.', /later is not known\.$/],
        ['runs', gone, 'Its record is not in the database any more. Why could not be read just now.', /later is not known\.$/]
    ];
    const told = [];
    for (const [part, rows, leaf, email] of cases) {
        const is = await ask(answers({ rows }, { [part]: down }), { trace: failed, failed: (error) => told.push(error.code) });
        assert.equal(is.leaf.text, leaf, part);
        assert.match(is.email.text, email, part);
    }
    assert.deepEqual(told, cases.map(() => 'ECONNREFUSED'), 'each is told in the log of the server');
    for (const more of [{ settings: { read: down, count: down } }, { wall: down }]) assert.match((await ask(answers({ rows: rowsOf(39) }), more)).leaf.text, /(could not be read|Whether a wall page runs now is not known)\.$/);
    // all of them hang: one wait for all, and never a longer one
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const [part, rows, leaf] of cases) {
        let is = null;
        const asked = ask(answers({ rows }, { [part]: hang }), { trace: failed }).then((x) => { is = x; });
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(2999);
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        assert.equal(is, null, part);
        t.mock.timers.tick(1);
        await asked;
        assert.equal(is.leaf.text, leaf, part);
    }
    // why the record is gone does not wait for the other parts
    for (const slow of ['texts', 'newest', 'kept leaves']) {
        let is = null;
        const asked = ask(answers({ rows: gone, audit: [{ action: 'DELETE_FEEDBACK', target_id: 25, created_at: date(NOW - MIN) }] }, { [slow]: hang })).then((x) => { is = x; });
        for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(3000);
        await asked;
        assert.equal(is.leaf.text, 'Gone. An admin deleted this sign off at 10:18 am.', slow);
    }
    t.mock.timers.reset();
    // more than 100 of the newest have no leaf: every read worked, and the ones after them were not read
    const many = [...rowsOf(25), ...Array.from({ length: 120 }, (_, i) => ({ ...rowsOf(1)[0], id: 100 + i, answers: ['An error'], created_at: date(T + MIN + i) }))];
    assert.match((await ask(answers({ rows: many }))).leaf.text, /Whether it is on the tree now is not known\.$/);
    assert.equal((await ask(answers({ rows: many.slice(0, 120) }))).leaf.key, 'on-tree', 'all of them were read');
    // the pledge alone can be enough, whatever the answers are
    const word = rowsOf(39);
    word[24].comment = 'You idiot';
    assert.equal((await ask(answers({ rows: word }, { texts: down }))).leaf.key, 'flagged');
    // nothing was saved: nothing is asked
    const none = answers({ rows: [] });
    await ask(none, { trace: trace({ feedback_id: null, outcome: 'error', committed_at: null, wall3d_at: null }) });
    assert.deepEqual(none.asked, []);
});

test('the list of the real tree route and the leaf line agree on the same rows', async () => {
    const year = new Date().getFullYear(), start = Date.UTC(year, 5, 1), words = ['Fine', 'An error', 'Not bad at all', 'so bad', 'Plastic is a threat to marine life'];
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, is_active: 1, comment: i % 13 === 5 ? 'You idiot' : LITTER, answers: i % 3 ? [words[i % 5]] : [], archive_status: 'not_archived', created_at: date(start + Math.floor(i / 2) * SEC), email_sent_at: null }));
    // the newest ones: switched off, of the year before, with a word that the tree does not read any more, and a record that the archive took
    const newest = (id, more) => ({ ...rows[0], id, created_at: date(start + HOUR), ...more }), took = newest(64);
    rows.push(newest(61, { is_active: 0 }), newest(62, { created_at: date(Date.UTC(year - 1, 11, 31, 15, 59, 59)) }), newest(63, { answers: ['We walked. '.repeat(120), 'An error'] }));
    const kept = [{ feedback_id: 64, created_at: took.created_at, label: 'Visitor', badge_key: 'feedback-completer', badge_keys: null, is_vip: 0, archive_id: null, archived_at: date(start + DAY) }];
    const inYear = (r) => r.created_at >= Date.UTC(year - 1, 11, 31, 16);
    const kiosk = create({ answer: (sql) => (/GROUP_CONCAT\(answer_value/.test(sql) ? rows.filter((r) => (!/f\.is_active = 1/.test(sql) || r.is_active) && (!/YEAR\(/.test(sql) || inYear(r))).map((r) => ({ ...r, feedback_id: r.id, name: `V ${r.id}`, visit_count: 1, metadata: null, data_retention: 'longterm', answer_values: r.answers.join(' ').slice(0, 1024) || null })) : /FROM archived_leaves/.test(sql) ? kept : undefined) });
    delete require.cache[require.resolve('../../backend/features/tree/routes')];
    const tree = require('../../backend/features/tree/routes');
    tree.setDatabase(require('../../backend/core/db'));
    kiosk.app.use('/api/tree', tree.router);
    try {
        const list = (await request(kiosk, 'GET', '/api/tree', {})).body.map((leaf) => leaf.id), shown = new Set(list.slice(-15));
        assert.ok(list.length > 30 && list.length < 50, `${list.length} of 64 have a leaf`);
        const keys = { flagged: 0, 'made-room': 0, 'on-tree': 0, off: 0, 'last-year': 0 }, at = start + DAY;
        for (const r of [...rows, took]) {
            // a wall notes the leaves that the route gave it. The place of the 16th newest depends on the cut one
            const { leaf } = await now(trace({ feedback_id: r.id, received_at: r.created_at, committed_at: r.created_at, wall3d_at: list.includes(r.id) ? date(+r.created_at + 4000) : null }), { run: answers({ rows, kept }), now: () => at, settings: settings(), wall: () => ({ state: 'running', lastAt: date(at - SEC).toISOString() }) });
            assert.equal(leaf.key, shown.has(r.id) ? 'on-tree' : r.id === list.at(-16) ? 'place-unread' : list.includes(r.id) ? 'made-room' : { 61: 'off', 62: 'last-year' }[r.id] || 'flagged', `sign off ${r.id}`);
            keys[leaf.key] += 1;
        }
        assert.equal(keys['on-tree'], 15);
        assert.ok(shown.has(63) && shown.has(64), 'the cut one and the kept one hang there');
    } finally {
        await settle();
        kiosk.remove();
    }
    // the two pages on the wall take the newest ones of that list, and join the answers as the question here does
    const flat = (text) => text.replace(/\s+/g, ' ');
    assert.match(flat(source('frontend/tree/tree.js')), /getLeafCycleState\(\) \{ const threshold = Math\.max\(1, Number\(this\.leafFallThreshold\) \|\| 15\);.*const overflowCount = Math\.max\(0, visitors\.length - threshold\);.*const retainedVisitors = visitors\.slice\(overflowCount\);/);
    assert.match(flat(source('frontend/3dTree/feedback-leaves.js')), /Math\.max\(1, Number\(settings\.tree2d\.leafFallThreshold\) \|\| 15\) : keys\.length; const newest = new Set\(keys\.slice\(-max\)\);/);
    const joined = "GROUP_CONCAT(answer_value SEPARATOR ' ') AS answer_values", where = "FROM feedback_answers WHERE answer_value IS NOT NULL AND TRIM(answer_value) != ''";
    for (const text of [source('backend/features/tree/routes.js'), signOffNow.TEXTS_SQL]) assert.ok(flat(text).includes(joined) && flat(text).includes(where));
});
// <Jun Kai end>
