// Owner: Role 3, Jun Kai.
// Unit tests for the sign-out after no activity setting (backend/core/idleSignOut.js). The login and audit modules are
// stand-ins, so no database is opened; read() gets the stored values handed in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
stub('../../backend/core/auth', { requireAuth: (req, res, next) => next(), requireAdmin: (req, res, next) => next() });
stub('../../backend/core/audit', { logAudit: () => {} });
const paths = require('../../backend/core/paths');
const idle = require('../../backend/core/idleSignOut');

test('with no settings file the page signs out after 30 minutes, as before', () => {
    assert.deepEqual(idle.read({}), { idleMinutes: 30 });
    assert.deepEqual(idle.DEFAULTS, { idleMinutes: 30 });
    const file = JSON.parse(fs.readFileSync(path.join(paths.DEFAULTS, idle.FILE_NAME), 'utf8'));
    assert.deepEqual(file, idle.DEFAULTS, 'the committed defaults file is DEFAULTS');
});

test('read keeps 0 (never), clamps a hand-edited number to 5 minutes to 8 hours and repairs anything else', () => {
    assert.equal(idle.read({ idleMinutes: 0 }).idleMinutes, 0);
    assert.equal(idle.read({ idleMinutes: 3 }).idleMinutes, 5);
    assert.equal(idle.read({ idleMinutes: 999 }).idleMinutes, 480);
    assert.equal(idle.read({ idleMinutes: 'soon' }).idleMinutes, 30);
    assert.equal(idle.read(null).idleMinutes, 30);
    assert.equal(idle.read([]).idleMinutes, 30);
});

test('validate takes never (0) or whole minutes from 5 to 480, and names the field otherwise', () => {
    for (const ok of [0, 5, 30, 480]) assert.deepEqual(idle.validate({ idleMinutes: ok }), { settings: { idleMinutes: ok } });
    assert.deepEqual(idle.validate({ idleMinutes: '15' }), { settings: { idleMinutes: 15 } });
    for (const bad of [4, 481, 2.5, -1, 'x', null, undefined]) {
        assert.deepEqual(idle.validate({ idleMinutes: bad }), { error: 'Choose never (0) or a whole number of minutes from 5 to 480.', field: 'idleMinutes' }, String(bad));
    }
    assert.equal(idle.validate('30').field, '');
    assert.equal(idle.validate([]).field, '');
});

test('an open Dashboard refreshes until 30 seconds before core.js signs out, also with "Keep me signed in"', () => {
    const js = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8'), core = js('core.js'), board = js('dashboardBoard.js');
    const take = (text, name) => new RegExp(`^( *)function ${name}\\([^]*?\\n\\1\\}`, 'm').exec(text)[0], EVERY = Number(/const EVERY = (\d+)/.exec(board)[1]);
    const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, NOW = Date.UTC(2027, 0, 1), stay = {}, nothing = () => {};
    const page = vm.createContext({ EVERY, Date: { now: () => page.now, parse: Date.parse }, sessionStorage: { getItem: (key) => stay[key] || null }, localStorage: { getItem: () => null }, ADMIN_ACTIVITY_KEY: 'a', adminIdleLoadedAt: Infinity,
        sessionWarningShown: false, adminIdleWarnMs: () => 2 * MIN, showSessionWarningModal: nothing, closeSessionWarningModal: nothing, handleSessionTimeout: () => { page.out = true; } });
    vm.runInContext([take(core, 'adminLatestActivity'), take(core, 'adminRememberedUntil'), take(core, 'checkSessionTimeout'), take(board, 'signOutSoon')].join('\n'), page);
    // [the 1 day of "Keep me signed in" ends in, the last touch was before, minutes without activity, no refresh now]
    for (const [day, touch, minutes, held] of [
        [null, 10 * MIN, 30, false], [null, 30 * MIN - 30 * SEC, 30, false], [null, 30 * MIN - 29 * SEC, 30, true], [null, 9 * HOUR, 30, true], [null, 9 * HOUR, 0, false],
        [10 * HOUR, 9 * HOUR, 30, false], [30 * SEC, 9 * HOUR, 30, false], [29 * SEC, 9 * HOUR, 30, true], [-SEC, 9 * HOUR, 30, true], [29 * SEC, MIN, 30, false], [-SEC, MIN, 30, false]
    ]) {
        Object.assign(stay, { loggedUser: 'somebody', rememberedUntil: day === null ? '' : new Date(NOW + day).toISOString() });
        Object.assign(page, { now: NOW, out: false, adminIdleMs: minutes * MIN, lastActivityTime: NOW - touch });
        const soon = page.signOutSoon(), of = JSON.stringify([day, touch, minutes]);
        page.now = NOW + EVERY - 1;
        page.checkSessionTimeout();
        assert.deepEqual([soon, page.out], [held, held], of);
    }
});
// <Jun Kai end>
