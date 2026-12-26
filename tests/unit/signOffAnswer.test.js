// Owner: Role 3, Jun Kai.
// The answer on top of the journey sheet (frontend/admin/js/signOffWords.js): one title and at most one next action. Every
// case goes the whole way: facts, the two lines of the server (signOffNow.js), and what the real sheet then shows.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { leafNow, emailNow } = require('../../backend/features/trace/signOffNow');

const source = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const NOW = Date.parse('2026-12-25T02:19:20.000Z'), SEC = 1000, MIN = 60 * SEC, DAY = 1440 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const mt = { overview: { wall: {} } };
const page = vm.createContext({
    console, mt, window: {}, document: { getElementById: () => null }, sessionStorage: { getItem: () => 'system_admin' }, history: {}, location: {},
    miEsc: String, miMs: (v) => (v ? Date.parse(v) : null), miStamp: () => 'then', miClock: () => 'now', uiIcon: () => '', maintenanceTwinPlan: { usual: () => null }
});
for (const name of ['signOffWords', 'maintenanceSubmissions', 'maintenanceSignOff']) {
    const file = 'frontend/admin/js/' + name + '.js';
    if (fs.existsSync(path.join(__dirname, '../..', file))) vm.runInContext(source(file), page, { filename: file });
}
const rf = vm.runInContext('rf', page);

// a sign off of 17 minutes ago whose leaf is on the wall and whose email went out. row: what its own row says differently
const facts = ({ row, ...more } = {}) => {
    const savedAt = more.savedAt || NOW - 17 * MIN;
    return { now: NOW, saved: 'saved', outcome: 'saved', from: savedAt, savedAt, record: { state: 'here', createdAt: savedAt, page: 'Feedback' }, drawn: true, place: 'shown', year: 2026, treeYear: 2026, max: 15, bare: false,
        loaded: { kind: '3d', at: savedAt + 6 * SEC }, restsAt: savedAt + 33 * SEC, wall: wall('running', 0.6), systemAdmin: true, ...more, email: { state: 'sent', ms: 4100, sentAt: savedAt + 5 * SEC, stored: true, ...more.email } };
};
const wall = (state, before) => ({ state, lastAt: before === null ? null : iso(NOW - before * MIN) });
const rowOf = (f, row) => ({
    id: 9, feedback_id: f.saved === 'saved' ? 7 : null, server: 'main', outcome: f.outcome, received_at: iso(f.from), committed_at: f.saved === 'saved' ? iso(f.savedAt) : null, line_ms: 1, gate_ms: 1, save_ms: f.saved === 'unknown' && f.outcome === 'client_gone' ? null : 45,
    reply_ms: ['client_gone', 'saved_late'].includes(f.outcome) ? null : 5, email_state: f.email.state, email_ms: f.email.ms, wall2d_ms: null, wall3d_ms: f.loaded ? f.loaded.at - f.savedAt : null, ...row
});
// what the sheet says: the title, the next action and the links in the lines, with "|" between them
function told(more = {}) {
    const f = facts(more), row = rowOf(f, more.row);
    Object.assign(rf, { openId: '9', openTrace: row, at: NOW, atLocal: Date.now(), now: { leaf: leafNow(f), email: emailNow(f), read: Date.now(), at: NOW } });
    const html = page.rfSheet(row), part = (from) => [...html.matchAll(from)].map((m) => words(m[1])).join(' + ');
    return [part(/<h3 id="mt-journey-title"[^>]*>(.*?)<\/h3>/g), part(/<div class="rf-do">(.*?)<\/div>/g), part(/<button[^>]*class="ui-link"[^>]*>(.*?)<\/button>/g)].filter(Boolean).join(' | ');
}

const LOOK = " | Look at the wall screen. Its page may be closed, frozen, showing an earlier year, or opened at the admin server's address.", TELL = ' | Tell the visitor that the sign off is saved.', SEARCH = ' | Look on the Feedback page The sign off before this one is there, under the name of the visitor.';
const none = { state: null, ms: null, sentAt: null }, failed = { state: 'failed', ms: 9000, sentAt: null }, not = { saved: 'not-saved', loaded: null, email: none };

test('thirteen sign offs that an earlier version of the answer got wrong', () => {
    const recent = { savedAt: NOW - 20 * SEC, loaded: { kind: '3d', at: NOW - 14 * SEC }, wall: wall('running', 0.35), email: { sentAt: NOW - 15 * SEC } };
    const cases = [
        ['the wall got the leaf at 10:02 and died at 10:03, every AI switch is off', { wall: wall('silent', 16) }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['the same, and 20 newer sign offs came since', { wall: wall('silent', 16), place: 'made-room' }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['two sign offs 6 s apart: its own time is written, the last load of the list is older', { ...recent, restsAt: NOW - SEC }, 'Saved, on the tree and emailed'],
        ['the display was changed to 2D while the 3D wall had it', { loaded: { kind: '3d', at: NOW - 16 * MIN }, wall: wall('silent', 16) }, 'Saved, but the wall is not loading its leaves now' + LOOK],
        ['the last wall page ran for less than 10 minutes', { wall: wall('brief', 16) }, 'Saved, but the wall may have stopped' + LOOK],
        ['the watch cannot prove yet that the wall stopped', { wall: wall('waiting', 16) }, 'Saved, but the wall may have stopped' + LOOK],
        ['the server has just started, so nothing is known about the wall yet', { wall: wall('waiting', null) }, 'Saved and emailed'],
        ['the database had not confirmed the save, and it was saved after all', { outcome: 'save_unknown', email: none }, 'Saved, but the visitor was told that it is not known' + TELL + ' | Send it'],
        ['the visitor gave up during a slow save', { outcome: 'client_gone', from: NOW - 17 * MIN - 38 * SEC }, "Saved after 38 s, but the visitor's screen left first" + TELL],
        ['the server failed right after the save, so no email went out', { outcome: 'error', email: none }, 'Saved, but the server answered with an error' + TELL + ' | Send it'],
        ['the second try of a visitor whose first one was saved', { ...not, outcome: 'daily_limit' }, 'Not saved, because this email had already signed off today' + SEARCH],
        ['the same, read two days later', { ...not, outcome: 'daily_limit', savedAt: NOW - 2 * DAY }, 'Not saved, because this email had already signed off that day' + SEARCH],
        ['the wall is behind and the email failed: the line of the email keeps its link', { loaded: null, wall: wall('silent', 20), email: failed, fault: 412 }, 'Saved, but the wall has not loaded the leaf yet | See how to fix the wall | Send it again']
    ];
    for (const [name, { fault, ...more }, want] of cases) {
        mt.overview.wall.incidentId = fault;
        assert.equal(told(more), want, name);
    }
    mt.overview.wall.incidentId = null;
});
// <Jun Kai end>
