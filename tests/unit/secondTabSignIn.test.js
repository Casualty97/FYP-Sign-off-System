// Owner: Role 3, Jun Kai.
// Unit tests for a page of the admin whose session ended while another tab of the same browser signs in: the page goes to
// the login page and leaves the new session alone. The real functions of frontend/admin/js/core.js run against a stand in
// of the server and of the two storages. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CORE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/core.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => { const at = CORE.indexOf(from), end = CORE.indexOf(to, at); assert.ok(at >= 0 && end > at, `core.js still has ${from}`); return CORE.slice(at, end + to.length); };
const WATCH = cut('const originalFetch = window.fetch;', '\n};\n');
const LOGOUT = cut('function handleLogout() {', '\n}\n');

// The browser has one cookie for all its tabs. session: what it names on the server
function tab(session) {
    const page = { reloads: 0, notes: [], hint: 'until tomorrow', audit: [], server: { session } };
    const store = { loggedUser: 'staff' };
    const answer = (status, body) => ({ status, ok: status < 300, clone: () => answer(status, body), json: async () => body });
    const window = {
        fetch: async (url) => {
            if (url === '/api/admin/logout-audit') { page.audit.push(page.server.session); page.server.session = null; return answer(200, { success: true }); }
            const seen = page.server.session; // the cookie leaves the browser with the question
            await page.slow;
            return seen ? answer(200, { success: true }) : answer(401, { error: page.error || 'Authentication required' });
        },
        location: { reload: () => { page.reloads++; }, pathname: '/admin', search: '' }
    };
    const localNotes = { getItem: () => page.notes.at(-1) || null, setItem: (key, text) => page.notes.push(text), removeItem: () => {} };
    const ctx = vm.createContext({
        window, adminOtherAccount: null, location: { hash: '#hardware', pathname: '/admin', search: '' }, history: { replaceState: () => {} }, localStorage: localNotes, ADMIN_SIGNOUT_NOTE_KEY: 'note',
        sessionStorage: { getItem: (key) => store[key] || null, clear: () => { delete store.loggedUser; } }, console: { log: () => {} }, setTimeout: (run) => { page.later = run; },
        adminSignOutNote: (text) => page.notes.push(text), clearAdminRememberHint: () => { page.hint = null; }, fetch: (...args) => window.fetch(...args)
    });
    vm.runInContext(`${WATCH}\n${LOGOUT}`, ctx);
    page.ask = async () => { await window.fetch('/api/admin/stats'); await new Promise(setImmediate); };
    page.signOut = () => vm.runInContext('handleLogout()', ctx);
    page.browserIsNow = (id) => { ctx.adminOtherAccount = id; };
    return page;
}

test('a page whose session ended goes to the login page and does not end the session of a new sign in', async () => {
    const page = tab(null);
    await page.ask();
    page.server.session = 'the new one'; // the other tab signs in before this page has signed itself out
    page.later();
    assert.equal(page.reloads, 1, 'the login page');
    assert.deepEqual(page.notes, ['Your session ended. Please sign in again.']);
    assert.equal(page.server.session, 'the new one');
    assert.deepEqual(page.audit, [], 'the server is not asked to sign anybody out');
    assert.equal(page.hint, 'until tomorrow', 'the 1 day sign in of the new session stays, the login page asks the server about it');
});

test('the Logout button still ends the session on the server and forgets the 1 day sign in', async () => {
    const page = tab('mine');
    await page.ask();
    assert.equal(page.later, undefined, 'a session that works is not signed out');
    page.signOut();
    assert.deepEqual(page.audit, ['mine']);
    assert.equal(page.server.session, null);
    assert.equal(page.hint, null);
    assert.equal(page.reloads, 1);
});

test('Logout on a page of another account leaves the sign in the browser holds now', async () => {
    const page = tab('of ben');
    page.browserIsNow('9'); // signedInAs.js saw it
    page.signOut();
    assert.deepEqual([page.audit, page.server.session, page.hint, page.reloads], [[], 'of ben', 'until tomorrow', 1]);
});

test('a refusal with another reason, such as a wrong unlock, signs nobody out', async () => {
    const page = tab(null);
    page.error = 'Wrong unlock';
    await page.ask();
    assert.equal(page.later, undefined);
    assert.equal(page.reloads, 0);
});
// <Jun Kai end>
