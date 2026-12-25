// Owner: Role 3, Jun Kai.
// Unit tests for what the incident file says under "Inside the admin and kiosk servers" about the saved copies of the
// readings (miFileServers() and the miSrv functions in frontend/admin/js/maintenanceIncidents.js). The page script
// runs here as it is, next to the two page scripts it needs. No browser, no server. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const ctx = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), incidentText: String });
vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
// the page's own escaper, from analysis.js
vm.runInContext(read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0], ctx, { filename: 'analysis.js' });
const page = vm.runInContext(`${read('maintenanceIncidents.js')}\n({ miFileServers, miSrvBody, miSrvSaved, miSrvWhy, miSrvOthers, miClock, miStamp });`, ctx, { filename: 'maintenanceIncidents.js' });

const MIN = 60000;
const DAY = 24 * 60 * MIN;
// an incident that opened ten days ago, so the readings of that time are no longer kept
const START = Date.now() - 10 * DAY;
const iso = (ms) => new Date(ms).toISOString();
// the words of a piece of the page, without its tags
const words = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

const CAUSE = { key: 'restart', title: 'A server restarted', verdict: 'not seen', for: [], against: ['No restart in the readings.'], unknown: [] };
// what serverDiagnosis.diagnose() gives for one start: n readings from each server
function diagnosisOf(n, more = {}) {
    return {
        used: true, group: 'services', reopened: false, started: iso(START), from: iso(START - 10 * MIN), to: iso(START + 2 * MIN),
        readings: { admin: n, kiosk: n }, complete: n > 0, unknown: [], causes: n > 0 ? [CAUSE] : [{ ...CAUSE, verdict: 'not known', against: [] }], ...more
    };
}
// one saved copy as incidentEvidence.forIncident() gives it
function copyOf(n, more = {}) {
    return {
        episodeStart: iso(START), state: 'final', capturedAt: iso(START + 4 * MIN), finalisedAt: iso(START + 4 * MIN), rulesVersion: 1,
        readingsAvailable: n > 0, readingsState: { admin: n > 0 ? 'read' : 'none', kiosk: n > 0 ? 'read' : 'none' }, linesLeftOut: false, diagnosis: diagnosisOf(n), ...more
    };
}
const evidenceOf = (more = {}) => ({ episodes: [], removed: [], removedListComplete: true, maxAgeDays: 365, readingsKeptDays: 3, rulesNow: 1, ...more });
// the part of the incident file for an incident whose readings are no longer kept
const fileOf = (evidence, servers = diagnosisOf(0)) => page.miFileServers({ file: { servers, evidence } });

test('a file that was too large to be a copy is said as that, never as a copy removed for the storage limit', () => {
    const at = iso(START + DAY);
    const removed = [{ episodeStart: iso(START), at, why: 'size' }];
    const main = words(fileOf(evidenceOf({ removed })));
    assert.equal(main.includes(`The file saved for this time was larger than a saved copy can be, so it was removed on ${page.miStamp(at)} without being read.`), true, main);
    assert.equal(main.includes('storage limit'), false, main);
    assert.equal(main.includes('A copy of these readings was saved'), false, main);

    // for another time: a file that was never read cannot show that this incident opened then, so that time is not listed
    const earlier = [{ episodeStart: iso(START - DAY), at, why: 'size', matched: false }];
    const other = words(fileOf(evidenceOf({ removed: earlier, episodes: [copyOf(27)] }), diagnosisOf(0, { reopened: true })));
    assert.equal(other.includes('larger than a saved copy can be'), false, other);
    assert.equal(other.includes('A file removed for another time that could not show which incident it belonged to is not listed.'), true, other);
    assert.equal(other.includes('The saved copy was removed'), false, other);

    // a copy that really was removed keeps its own reason
    const limit = words(fileOf(evidenceOf({ removed: [{ episodeStart: iso(START), at, why: 'limit', matched: true }] })));
    assert.equal(limit.includes(`A copy of these readings was saved. It was removed on ${page.miStamp(at)} to stay within the storage limit.`), true, limit);
    const age = words(fileOf(evidenceOf({ removed: [{ episodeStart: iso(START), at, why: 'age', matched: true }] })));
    assert.equal(age.includes(`A copy of these readings was saved. It was removed on ${page.miStamp(at)} because saved copies are kept for 365 days.`), true, age);
});

test('a removal note is said as a copy of this incident only when it names this incident', () => {
    const at = iso(START + DAY);
    const note = (start, matched) => ({ episodeStart: iso(start), at, why: 'limit', matched });
    // the time shown: a note that cannot say whose copy it was is not said as this one's
    const main = words(fileOf(evidenceOf({ removed: [note(START, false)] })));
    assert.equal(main.includes(`A file saved for this time could not be read when it was removed on ${page.miStamp(at)} to stay within the storage limit. So it is not known whether it was a copy of these readings.`), true, main);
    assert.equal(main.includes('A copy of these readings was saved'), false, main);
    // a note without the field is not taken as a match either
    assert.equal(words(fileOf(evidenceOf({ removed: [{ ...note(START), matched: undefined }] }))).includes('A copy of these readings was saved'), false);

    // other times: only the notes of this incident are listed as times it opened
    const reopened = diagnosisOf(0, { reopened: true });
    const both = words(fileOf(evidenceOf({ removed: [note(START - 2 * DAY, true), note(START - DAY, false)] }), reopened));
    assert.equal(both.includes(`${page.miClock(iso(START - 2 * DAY))} The saved copy was removed on ${page.miStamp(at)} to stay within the storage limit.`), true, both);
    assert.equal(both.includes(page.miClock(iso(START - DAY))), false, both);
    assert.equal(both.includes('A file removed for another time that could not show which incident it belonged to is not listed.'), true, both);
    const only = words(fileOf(evidenceOf({ removed: [note(START - DAY, false)] }), reopened));
    assert.equal(only.includes('No copy of the readings was saved for the earlier times it opened. A file removed for another time that could not show which incident it belonged to is not listed.'), true, only);
    // an incident that opened once says nothing about other times
    assert.equal(words(fileOf(evidenceOf({ removed: [note(START - DAY, false)] }))).includes('another time'), false);
});

test('an incident with no copy says that no copy was saved, and every cause stays Not known', () => {
    const none = 'The readings of that time are no longer kept (they are deleted after 3 days) and no copy of them was saved.';
    const main = words(fileOf(evidenceOf()));
    assert.equal(main.includes(none), true, main);
    assert.equal(main.includes('Not known A server restarted'), true, main);
    for (const word of ['Not seen', 'Seen A', 'nothing found', 'No fault']) assert.equal(main.includes(word), false, `${word}: ${main}`);
    // with notes of removed copies lost, it says that a copy may have been saved and removed since
    const lost = words(fileOf(evidenceOf({ removedListComplete: false })));
    assert.equal(lost.includes(none + ' The list of removed copies is not complete, so a copy may have been saved and removed since.'), true, lost);
    // the readings of that time are still kept: nothing is said about a copy
    const recent = Date.now() - DAY;
    const kept = words(fileOf(evidenceOf(), diagnosisOf(0, { started: iso(recent) })));
    assert.equal(kept.includes('no copy'), false, kept);
    // a copy removed for its age says so, with the days copies are kept
    const at = iso(START + DAY);
    const aged = words(fileOf(evidenceOf({ removed: [{ episodeStart: iso(START), at, why: 'age', matched: true }], maxAgeDays: 365 })));
    assert.equal(aged.includes(`A copy of these readings was saved. It was removed on ${page.miStamp(at)} because saved copies are kept for 365 days.`), true, aged);
});

test('the file shows the saved copy only when it holds more readings than are still kept, and says which one it shows', () => {
    const copy = copyOf(27);
    const saved = `Saved on ${page.miStamp(iso(START + 4 * MIN))} from the readings of that time.`;
    const lead = (n) => `From ${page.miClock(iso(START - 10 * MIN))} to ${page.miClock(iso(START + 2 * MIN))} the admin server kept ${n} reading${n === 1 ? '' : 's'} and the kiosk server ${n} (one every 30 s).`;
    // fewer readings kept than the copy holds: the copy, with the line that says when it was saved
    const old = words(fileOf(evidenceOf({ episodes: [copy] }), diagnosisOf(5)));
    assert.equal(old.includes(saved) && old.includes(lead(27)), true, old);
    // as many or more readings kept: the live result, and nothing about the copy
    for (const n of [27, 30]) {
        const live = words(fileOf(evidenceOf({ episodes: [copy] }), diagnosisOf(n)));
        assert.equal(live.includes(lead(n)) && !live.includes('Saved on'), true, live);
    }
    assert.equal(words(fileOf(evidenceOf(), diagnosisOf(1))).includes(lead(1)), true);
    // a copy of another start is not shown in place of this one
    const other = words(fileOf(evidenceOf({ episodes: [{ ...copy, episodeStart: iso(START - DAY) }] }), diagnosisOf(5)));
    const shown = other.split('Other times it opened')[0];
    assert.equal(shown.includes(lead(5)) && !shown.includes('Saved on') && other.includes('Other times it opened'), true, other);
    // the rules a copy was judged by, and the start of an incident that opened again
    const rules = (rulesVersion) => words(fileOf(evidenceOf({ episodes: [copyOf(27, { rulesVersion })] }), diagnosisOf(5)));
    assert.equal(rules(0).includes('The rules it was judged by have changed since then.'), true);
    assert.equal(rules(1).includes('The rules it was judged by'), false);
    const again = words(fileOf(evidenceOf(), diagnosisOf(27, { reopened: true })));
    assert.equal(again.includes(`It opened again at ${page.miClock(iso(START))}, so these are the minutes around that latest start.`), true, again);
    assert.equal(again.includes('Seen means the readings show it in these minutes. It does not prove it caused the incident.'), true, again);
});

test('the file says plainly when the readings or the saved copies cannot be read, or are not used', () => {
    assert.equal(page.miFileServers({ error: true, file: { servers: diagnosisOf(27) } }), '');
    assert.equal(page.miFileServers({}), '');
    assert.equal(page.miFileServers({ file: {} }), '');
    assert.equal(words(page.miFileServers({ file: { servers: { used: false, test: true } } })), 'Inside the admin and kiosk servers This is a test incident, so the real readings from inside the servers are not shown for it.');
    assert.equal(words(page.miFileServers({ file: { servers: { used: false } } })), 'Inside the admin and kiosk servers The readings from inside the servers are not used for this kind of incident.');
    // the readings cannot be read: the saved copies are still listed, under their own heading
    const unread = words(page.miFileServers({ file: { servers: null, evidence: evidenceOf({ episodes: [copyOf(27)] }) } }));
    assert.equal(unread.includes('The readings from inside the servers could not be read. Saved copies of the readings'), true, unread);
    assert.equal(unread.includes(`${page.miClock(iso(START))} 1 not seen`), true, unread);
    // the saved copies cannot be read: said once, also for an incident that opened again
    const gone = words(fileOf(null, diagnosisOf(0, { reopened: true })));
    assert.equal(gone.split('could not be read').length - 1, 1, gone);
    assert.equal(gone.includes('The saved copies of the readings could not be read.'), true, gone);
    const kept = words(fileOf(null, diagnosisOf(27, { reopened: true })));
    assert.equal(kept.includes('The saved copies of the readings for the earlier times it opened could not be read.'), true, kept);
    assert.equal(words(fileOf(null, diagnosisOf(27))).includes('could not be read'), false);
    // no copies sent at all (an older server): nothing is said about copies
    const none = words(fileOf(undefined, diagnosisOf(0, { reopened: true })));
    assert.equal(/cop(y|ies)/.test(none), false, none);
});

test('the other times it opened are listed in time order, each with its verdicts in short', () => {
    const at = (ms, n, more = {}) => copyOf(n, { episodeStart: iso(ms), diagnosis: diagnosisOf(n, { started: iso(ms), causes: [CAUSE, { ...CAUSE, key: 'busy', verdict: 'seen', for: ['A server was busy.'] }] }), ...more });
    const removedAt = iso(START + DAY);
    const ev = evidenceOf({
        episodes: [at(START - DAY, 27), at(START - 3 * DAY, 0, { readingsAvailable: false }), { episodeStart: iso(START - 2 * DAY), unreadable: true }, at(START, 27)],
        removed: [{ episodeStart: iso(START - 4 * DAY), at: removedAt, why: 'limit', matched: true }]
    });
    const html = fileOf(ev, diagnosisOf(0, { reopened: true }));
    const text = words(html);
    const times = [4, 3, 2, 1].map((d) => page.miClock(iso(START - d * DAY)));
    const where = times.map((time) => text.indexOf(time));
    assert.equal(where.every((n, i) => n > 0 && (i === 0 || n > where[i - 1])), true, text);
    assert.equal(text.includes('Other times it opened A copy of the readings is saved each time the incident opens, while those readings are still kept. A time that is not listed here has no saved copy.'), true, text);
    assert.equal(text.includes(`${times[0]} The saved copy was removed on ${page.miStamp(removedAt)} to stay within the storage limit.`), true, text);
    assert.equal(text.includes(`${times[1]} no readings of that time were on disk when the copy was made`), true, text);
    assert.equal(text.includes(`${times[2]} The saved copy could not be read.`), true, text);
    assert.equal(text.includes(`${times[3]} 1 seen, 1 not seen`), true, text);
    // a copy marked as not readable is never drawn, even when it still holds a result
    const marked = words(fileOf(evidenceOf({ episodes: [at(START - 2 * DAY, 27, { unreadable: true }), at(START, 27)] }), diagnosisOf(0, { reopened: true })));
    assert.equal(marked.includes(`${times[2]} The saved copy could not be read.`), true, marked);
    assert.equal(marked.includes(`${times[2]} 1 seen`), false, marked);
    // a click opens the copy's own result, and the start shown above is not listed again
    assert.equal(html.includes(`<details class="mt-srv-ep" data-k="${START - DAY}">`), true, html);
    assert.equal(text.includes('A server was busy.'), true, text);
    assert.equal(html.includes(`data-k="${START}"`), false, html);
    // the same incident without the earlier times
    assert.equal(words(fileOf(evidenceOf(), diagnosisOf(0, { reopened: true }))).includes('No copy of the readings was saved for the earlier times it opened.'), true);
});

test('text from a saved copy is shown as text, never as markup', () => {
    const mark = '<img src=x onerror=alert(1)>';
    const cause = { ...CAUSE, title: mark, for: [mark], against: [mark], unknown: [mark], verdict: 'seen' };
    const copy = copyOf(27, { diagnosis: diagnosisOf(27, { causes: [cause], unknown: [mark], from: mark }) });
    const earlier = { ...copy, episodeStart: iso(START - DAY) };
    const html = fileOf(evidenceOf({ episodes: [copy, earlier] }), diagnosisOf(5, { reopened: true }));
    assert.equal(html.includes('<img'), false, html);
    assert.equal(html.includes('&lt;img src=x onerror=alert(1)&gt;'), true, html);
});

const UNREAD = 'unreadable';
test('readings that could not be read when the copy was made are never said as readings that were not on disk', () => {
    const stamp = page.miStamp(iso(START + 4 * MIN));
    const cases = [
        [{ admin: UNREAD, kiosk: UNREAD }, 'the readings of the admin server and the kiosk server could not be read when the copy was made'],
        [{ admin: UNREAD, kiosk: 'none' }, 'the readings of the admin server could not be read when the copy was made and no readings of the other server were on disk then'],
        [{ admin: 'none', kiosk: UNREAD }, 'the readings of the kiosk server could not be read when the copy was made and no readings of the other server were on disk then'],
        [{ admin: 'none', kiosk: 'none' }, 'no readings of that time were on disk when the copy was made']
    ];
    for (const [readingsState, why] of cases) {
        // the copy of the time shown holds no readings, and the readings of that time are no longer kept
        const main = words(fileOf(evidenceOf({ episodes: [copyOf(0, { readingsState })] })));
        assert.equal(main.includes(`A copy was saved on ${stamp}, but ${why}, so nothing is known about these minutes.`), true, main);
        const unread = Object.values(readingsState).includes(UNREAD);
        assert.equal(main.includes('could not be read when the copy was made'), unread, main);
        assert.equal(main.includes('no readings of that time were on disk'), !unread, main);

        // the same copy under "Other times it opened": in its one line and in its notes
        const earlier = copyOf(0, { episodeStart: iso(START - DAY), readingsState, diagnosis: diagnosisOf(0, { started: iso(START - DAY) }) });
        const other = words(fileOf(evidenceOf({ episodes: [earlier] }), diagnosisOf(0, { reopened: true })));
        assert.equal(other.includes(`${why.charAt(0).toUpperCase()}${why.slice(1)}, so it shows nothing about these minutes.`), true, other);
        assert.equal(other.split(why).length - 1, 1, other);
        assert.equal(other.includes('no readings of that time were on disk'), !unread, other);
    }
});

test('a copy that holds readings says which server could not be read when it was made', () => {
    const note = (server) => `The readings of ${server} could not be read when the copy was made, so readings that this copy does not hold may still have been on disk.`;
    const shown = (readingsState) => words(fileOf(evidenceOf({ episodes: [copyOf(23, { readingsState })] })));
    assert.equal(shown({ admin: UNREAD, kiosk: 'read' }).includes(note('the admin server')), true);
    assert.equal(shown({ admin: 'read', kiosk: UNREAD }).includes(note('the kiosk server')), true);
    assert.equal(shown({ admin: UNREAD, kiosk: UNREAD }).includes(note('the admin server and the kiosk server')), true);
    assert.equal(shown({ admin: 'read', kiosk: 'read' }).includes('could not be read'), false);
    assert.equal(shown({ admin: 'read', kiosk: 'none' }).includes('could not be read'), false);
});

test('a copy that is not closed says so with the time it was last updated, and never why', () => {
    const updated = iso(START + MIN);
    const open = { state: 'partial', finalisedAt: null, capturedAt: updated };
    const line = `This copy of the readings of that time has not been closed yet. It was last updated on ${page.miStamp(updated)}.`;
    const never = ['stopped saving', 'still being saved', 'Saved on', 'partial'];
    // an incident of ten days ago and one of a minute ago: the words are the same, the page does not guess from the age
    for (const start of [START, Date.now() - MIN]) {
        const at = { episodeStart: iso(start), diagnosis: diagnosisOf(23, { started: iso(start) }) };
        const main = words(fileOf(evidenceOf({ episodes: [copyOf(23, { ...open, ...at })] }), diagnosisOf(0, { started: iso(start) })));
        assert.equal(main.includes(line), true, main);
        for (const word of never) assert.equal(main.includes(word), false, `${word}: ${main}`);
    }
    // a closed copy says when it was saved
    const closed = words(fileOf(evidenceOf({ episodes: [copyOf(23)] })));
    assert.equal(closed.includes(`Saved on ${page.miStamp(iso(START + 4 * MIN))} from the readings of that time.`), true, closed);
    assert.equal(closed.includes('not been closed'), false, closed);

    // under "Other times it opened": in its one line and in its notes
    const earlier = copyOf(23, { ...open, episodeStart: iso(START - DAY), diagnosis: diagnosisOf(23, { started: iso(START - DAY) }) });
    const html = fileOf(evidenceOf({ episodes: [earlier] }), diagnosisOf(0, { reopened: true }));
    assert.equal(html.includes(' 1 not seen, not closed yet</summary>'), true, html);
    assert.equal(words(html).includes(line), true, words(html));
    for (const word of never) assert.equal(words(html).includes(word), false, `${word}: ${words(html)}`);

    // a copy with no readings that is not closed is not said as "saved"
    const empty = words(fileOf(evidenceOf({ episodes: [copyOf(0, open)] })));
    assert.equal(empty.includes(`A copy that has not been closed yet was last updated on ${page.miStamp(updated)}, but no readings of that time were on disk when the copy was made, so nothing is known about these minutes.`), true, empty);
    assert.equal(empty.includes('A copy was saved'), false, empty);
});

test('a copy whose readings of a server end before its minutes end says plainly that it does not cover that end', () => {
    const end = iso(START + MIN);
    const line = (server) => `The last reading of ${server} in this copy is from ${page.miClock(end)}, before these minutes end at ${page.miClock(iso(START + 2 * MIN))}, so this copy does not show what ${server} did after that.`;
    const shown = (readingsEnd, more = {}) => words(fileOf(evidenceOf({ episodes: [copyOf(23, { readingsEnd, ...more })] })));
    const after = iso(START + 3 * MIN);
    assert.equal(shown({ admin: end, kiosk: after }).includes(line('the admin server')), true);
    assert.equal(shown({ admin: end, kiosk: after }).includes('the kiosk server in this copy'), false);
    assert.equal(shown({ admin: after, kiosk: end }).includes(line('the kiosk server')), true);
    const both = shown({ admin: end, kiosk: end });
    assert.equal(both.includes(line('the admin server')) && both.includes(line('the kiosk server')), true, both);
    // a last reading at or after the end, none at all, or a copy saved before the field was kept: nothing is said
    for (const readingsEnd of [{ admin: iso(START + 2 * MIN), kiosk: after }, { admin: null, kiosk: null }, undefined]) {
        assert.equal(shown(readingsEnd).includes('The last reading'), false, JSON.stringify(readingsEnd));
    }
    // a server whose readings could not be read is said that way, not by its last reading
    assert.equal(shown({ admin: end, kiosk: after }, { readingsState: { admin: UNREAD, kiosk: 'read' } }).includes('The last reading'), false);

    // the same under "Other times it opened"
    const earlier = copyOf(23, { episodeStart: iso(START - DAY), readingsEnd: { admin: iso(START - DAY + MIN), kiosk: iso(START - DAY + 3 * MIN) }, diagnosis: diagnosisOf(23, { started: iso(START - DAY), to: iso(START - DAY + 2 * MIN) }) });
    const other = words(fileOf(evidenceOf({ episodes: [earlier] }), diagnosisOf(0, { reopened: true })));
    assert.equal(other.includes(`The last reading of the admin server in this copy is from ${page.miClock(iso(START - DAY + MIN))}`), true, other);
});

test('a saved copy whose result the page cannot draw is said as one that could not be read, and the file still draws', () => {
    const cause = (more) => ({ causes: [{ ...CAUSE, ...more }] });
    const bad = [
        { causes: [null] }, { causes: [5] }, { causes: ['restart'] }, { causes: [{}] }, { causes: 'restart' }, cause({ verdict: 'maybe' }),
        cause({ verdict: 'toString' }), cause({ title: 7 }), cause({ for: 'a sentence' }), cause({ against: [null] }), cause({ unknown: [{}] }),
        { unknown: 'a sentence' }, { unknown: [5] }
    ];
    const unread = 'A copy of these readings was saved, but the saved copy could not be read.';
    for (const more of bad) {
        const copy = copyOf(27, { diagnosis: diagnosisOf(27, more) });
        const main = words(fileOf(evidenceOf({ episodes: [copy] })));
        assert.equal(main.includes(unread), true, `${JSON.stringify(more)}: ${main}`);
        assert.equal(main.includes('Saved on'), false, main);
        // under "Other times it opened"
        const other = words(fileOf(evidenceOf({ episodes: [{ ...copy, episodeStart: iso(START - DAY) }] }), diagnosisOf(0, { reopened: true })));
        assert.equal(other.includes(`${page.miClock(iso(START - DAY))} The saved copy could not be read.`), true, `${JSON.stringify(more)}: ${other}`);
    }
    // a copy without a result, and lists that hold something that is not a copy or a note
    assert.equal(words(fileOf(evidenceOf({ episodes: [copyOf(27, { diagnosis: null })] }))).includes(unread), true);
    const odd = words(fileOf(evidenceOf({ episodes: [null, 5, copyOf(27)], removed: [null, 'limit'] })));
    assert.equal(odd.includes(`Saved on ${page.miStamp(iso(START + 4 * MIN))} from the readings of that time.`), true, odd);
    // a whole copy is drawn as it is
    const whole = words(fileOf(evidenceOf({ episodes: [copyOf(27)] })));
    assert.equal(whole.includes('Not seen A server restarted No restart in the readings.'), true, whole);
});

// the advice under the findings is made on the server (staffGuidance.js) from the result shownFor() picks, so the page
// and shownFor() must pick the same one in every case
test('the server picks the same result as the page draws, the saved copy or the readings still kept', () => {
    const { shownFor } = require('../../backend/features/maintenance/incidentEvidence');
    const copy = copyOf(27);
    const later = iso(START + DAY);
    const withCause = (more) => copyOf(27, { diagnosis: diagnosisOf(27, { causes: [{ ...CAUSE, ...more }] }) });
    // each case: the readings still kept, the saved copies, and which one is shown
    const cases = {
        'readings gone, copy kept': [diagnosisOf(0), evidenceOf({ episodes: [copy] }), 'copy'],
        'fewer readings kept than the copy holds': [diagnosisOf(5), evidenceOf({ episodes: [copy] }), 'copy'],
        'as many readings kept': [diagnosisOf(27), evidenceOf({ episodes: [copy] }), 'live'],
        'more readings kept': [diagnosisOf(30), evidenceOf({ episodes: [copy] }), 'live'],
        'one server only in the copy': [diagnosisOf(5), evidenceOf({ episodes: [copyOf(27, { diagnosis: diagnosisOf(27, { readings: { admin: 11, kiosk: 0 } }) })] }), 'copy'],
        'a count in the copy that is not a number': [diagnosisOf(5), evidenceOf({ episodes: [copyOf(27, { diagnosis: diagnosisOf(27, { readings: { admin: 27, kiosk: 'lots' } }) })] }), 'copy'],
        'something in the list that is not a copy': [diagnosisOf(5), evidenceOf({ episodes: [null, 5, copy] }), 'copy'],
        'copy of another start': [diagnosisOf(0), evidenceOf({ episodes: [{ ...copy, episodeStart: iso(START - DAY) }] }), 'live'],
        'copy that could not be read': [diagnosisOf(0), evidenceOf({ episodes: [{ episodeStart: iso(START), unreadable: true }] }), 'live'],
        'copy marked unreadable that still has a result': [diagnosisOf(0), evidenceOf({ episodes: [{ ...copy, unreadable: true }] }), 'live'],
        'copy with a verdict the page does not know': [diagnosisOf(0), evidenceOf({ episodes: [withCause({ verdict: 'maybe' })] }), 'live'],
        'copy with a cause without a name': [diagnosisOf(0), evidenceOf({ episodes: [withCause({ title: 5 })] }), 'live'],
        'copy whose sentences for a cause are not a list': [diagnosisOf(0), evidenceOf({ episodes: [withCause({ for: 'x' })] }), 'live'],
        'copy whose sentences against a cause are not a list': [diagnosisOf(0), evidenceOf({ episodes: [withCause({ against: 'x' })] }), 'live'],
        'copy whose unsure sentences of a cause are not a list': [diagnosisOf(0), evidenceOf({ episodes: [withCause({ unknown: 'x' })] }), 'live'],
        'copy whose list of what is missing is not a list': [diagnosisOf(0), evidenceOf({ episodes: [copyOf(27, { diagnosis: diagnosisOf(27, { unknown: 'none' }) })] }), 'live'],
        'copy whose causes are not a list': [diagnosisOf(0), evidenceOf({ episodes: [copyOf(27, { diagnosis: diagnosisOf(27, { causes: 'none' }) })] }), 'live'],
        'copy with a cause that is not an object': [diagnosisOf(0), evidenceOf({ episodes: [copyOf(27, { diagnosis: diagnosisOf(27, { causes: [null] }) })] }), 'live'],
        'copy without a result': [diagnosisOf(0), evidenceOf({ episodes: [copyOf(27, { diagnosis: null })] }), 'live'],
        'copies that cannot be read': [diagnosisOf(0), null, 'live'],
        'no list of copies': [diagnosisOf(0), undefined, 'live'],
        'a list of copies that is not a list': [diagnosisOf(0), evidenceOf({ episodes: null }), 'live'],
        'opened again later than the copy': [diagnosisOf(0, { reopened: true, started: later }), evidenceOf({ episodes: [copy] }), 'live'],
        'copy of the latest start of a reopened incident': [diagnosisOf(0, { reopened: true, started: later }), evidenceOf({ episodes: [copyOf(27, { episodeStart: later })] }), 'copy'],
        'start that is not a time': [diagnosisOf(0, { started: 'soon' }), evidenceOf({ episodes: [copy] }), 'live'],
        'readings still kept without their counts': [diagnosisOf(0, { readings: undefined }), evidenceOf({ episodes: [copy] }), 'copy']
    };
    // the page's own count of one server's readings: anything that is not a number is 0
    const n = (d, server) => (d.readings && Number.isFinite(Number(d.readings[server])) ? Number(d.readings[server]) : 0);
    for (const [name, [servers, evidence, expected]] of Object.entries(cases)) {
        const shown = shownFor(servers, evidence);
        // the result drawn at the top, before the list of the other saved copies (under one of two headings)
        const main = words(page.miFileServers({ file: { servers, evidence } })).split(/Other times it opened|Saved copies of the readings/)[0];
        const fromCopy = shown !== servers;
        assert.equal(fromCopy, expected === 'copy', name);
        assert.equal(main.includes(`the admin server kept ${n(shown, 'admin')} reading`) && main.includes(`the kiosk server ${n(shown, 'kiosk')} (one`), true, `${name}: ${main}`);
        assert.equal(main.includes('Saved on'), fromCopy, `${name}: ${main}`);
    }
    // the results the page shows without readings: nothing is picked in their place
    for (const servers of [null, undefined, diagnosisOf(0, { test: true }), diagnosisOf(0, { used: false })]) assert.equal(shownFor(servers, evidenceOf({ episodes: [copy] })), servers);
});

test('once the readings are gone, the advice follows the saved copy the page shows, not the empty readings still kept', () => {
    const { shownFor } = require('../../backend/features/maintenance/incidentEvidence');
    const { guidanceFor } = require('../../backend/features/maintenance/staffGuidance');
    const advice = vm.runInContext('miFileGuidance', ctx);
    const pool = { key: 'pool', title: 'Waits for a database connection', verdict: 'seen', for: ['Requests waited 4 s for a connection.'], against: [], unknown: [] };
    const seen = diagnosisOf(27, { group: 'requests', causes: [pool] });
    const gone = diagnosisOf(0, { group: 'requests', unknown: ['No readings of these minutes are kept.'], causes: [{ ...pool, verdict: 'not known', for: [] }] });
    const evidence = evidenceOf({ episodes: [copyOf(27, { diagnosis: seen })] });
    const shownAdvice = (servers) => words(advice({ file: { servers, evidence, guidance: guidanceFor(shownFor(servers, evidence), null) } }));
    const confirmed = 'Confirmed by the readings Waits for a database connection';
    // the page shows the copy, where the cause is Seen, and the advice says the same
    assert.equal(words(page.miFileServers({ file: { servers: gone, evidence } })).includes('Seen Waits for a database connection'), true);
    const now = shownAdvice(gone);
    assert.equal(now.includes(confirmed), true, now);
    // the advice from the empty readings alone would have said it cannot be told
    const old = words(advice({ file: { servers: gone, evidence, guidance: guidanceFor(gone, null) } }));
    assert.equal(old.includes(confirmed), false, old);
    assert.equal(old.includes('Could not be checked'), true, old);
    // while the readings are still kept, the advice follows them
    assert.equal(shownAdvice(seen).includes(confirmed), true);
});
// <Jun Kai end>
