// Owner: Role 3, Jun Kai.
// Every route that can change something, with the row it leaves in Audit Logs or the reason why it leaves none. The real
// routers are loaded with a stand in for the database. A new route fails here until it is in one of the three places:
//   ACTIONS in backend/core/auditActions.js   the row is written from outside, when the answer says that it worked
//   OWN below                                 the route writes the row itself
//   NONE below                                no row, with the reason
// docs/features/audit.md says the same in words. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-audit-routes-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
require('../../backend/core/paths').dataFile = (name) => path.join(HOME, name); // no settings of this PC
const nothing = () => {};
const pool = { on() {}, query: nothing, promise: () => ({ query: async () => [[]] }), getConnection: nothing };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: {
    pool, get: nothing, all: nothing, run: nothing, query: nothing, withTransaction: nothing, sidePool: () => pool, pools: () => [], onNewPool: nothing
} };
const { ACTIONS } = require('../../backend/core/auditActions');

const VISITOR = 'a visitor does it, nobody is signed in';
const CHECK = 'only asks or checks something, nothing is changed';
const DEAD = 'no route: the address stands in a comment of the file only';

const NONE = {
    'POST /api/feedback/save-photo': VISITOR,
    'POST /api/feedback/save-processed-photo': VISITOR,
    'POST /api/feedback/lost-found': VISITOR,
    'POST /api/feedback/submit-feedback': VISITOR,
    'POST /api/feedback/visitor-passport': VISITOR,
    'POST /api/pledgeboard/like/:feedbackId': VISITOR,
    'DELETE /api/pledgeboard/unlike/:feedbackId': VISITOR,
    'POST /api/health/heartbeat': 'a tablet reports itself, nobody is signed in',
    'POST /api/admin/keep-alive': 'the page says that its admin is still there',
    'POST /api/admin/translate': CHECK,
    'POST /api/admin/verify-photo-access': CHECK,
    'POST /api/admin/archive/preview-deletion': CHECK,
    'POST /api/admin/server-schedules/check': CHECK,
    'POST /api/admin/visitor-archive/settings/review': CHECK,
    'POST /api/admin/visitor-archive/folder-check': CHECK,
    'POST /api/admin/visitor-archive/preview': CHECK,
    'POST /api/admin/visitor-archive/copies': CHECK,
    'POST /api/admin/visitor-archive/runs/:id/verify': CHECK,
    'POST /api/admin/aiops/settings/review': CHECK,
    'POST /api/admin/aiops/incidents/:id/advice': CHECK,
    'POST /api/admin/aiops/run-now': 'the same check that runs by itself every minute',
    'POST /api/admin/maintenance/check-now': 'the same check that runs by itself every few minutes',
    'POST /api/admin/password-reset/check-link': CHECK,
    'PUT /api/admin/parameters/*rest': 'refuses a save while the saved settings cannot be read, the route behind it does the work',
    'POST /api/admin/parameters/*rest': 'refuses a save while the saved settings cannot be read, the route behind it does the work',
    'DELETE /api/admin/parameters/*rest': 'refuses a save while the saved settings cannot be read, the route behind it does the work',
    'POST /api/admin/decrypt-emails': DEAD,
    'POST /api/admin/parameters/reset': DEAD
};

// route: the actions in the text of its handler, or [file, actions] when another file writes them
const OWN = {
    'PUT /api/admin/sign-in-settings': ['ADMIN_IDLE_SIGNOUT_UPDATE'],
    'POST /api/admin/login': ['LOGIN', 'LOGIN_FAILED', 'LOGIN_LOCKED'],
    'POST /api/admin/logout-audit': ['LOGOUT'],
    'POST /api/admin/verify-password': ['PASSWORD_VERIFY_FAILED'],
    'POST /api/admin/password-reset/request': ['features/passwordReset/service.js', ['PASSWORD_RESET_REQUESTED']],
    'POST /api/admin/password-reset/verify-code': ['features/passwordReset/service.js', ['PASSWORD_RESET_CODE_WRONG']],
    'POST /api/admin/password-reset/complete': ['features/passwordReset/service.js', ['PASSWORD_RESET_DONE']],
    'PUT /api/admin/health/settings': ['HEALTH_SETTINGS_UPDATE'],
    'PUT /api/admin/hardware/alert-lines': ['HARDWARE_ALERT_LINES_UPDATE'],
    'PUT /api/admin/visitor-archive/settings': ['VISITOR_ARCHIVE_SETTINGS'],
    'POST /api/admin/visitor-archive/runs': ['features/archive/visitorRunner.js', ['VISITOR_ARCHIVE_RUN']], // when the run ends
    'POST /api/admin/visitor-archive/unlock': ['VISITOR_ARCHIVE_UNLOCK'],
    'POST /api/admin/visitor-archive/runs/:id/decrypt': ['VISITOR_ARCHIVE_DECRYPT'],
    'DELETE /api/admin/visitor-archive/runs/:id/file': ['VISITOR_ARCHIVE_DELETE_FILE', 'VISITOR_ARCHIVE_FILE_GONE'],
    'DELETE /api/admin/visitor-archive/unused-photos': ['VISITOR_ARCHIVE_DELETE_PHOTOS_STARTED', 'VISITOR_ARCHIVE_DELETE_PHOTOS'],
    'POST /api/admin/aiops/incidents/:id/acknowledge': ['features/aiops/incidents.js', ['AIOPS_INCIDENT_ACKNOWLEDGE']],
    'POST /api/admin/aiops/incidents/:id/resolve': ['features/aiops/incidents.js', ['AIOPS_INCIDENT_RESOLVE']],
    'POST /api/admin/aiops/incidents/:id/verdict': ['features/aiops/incidents.js', ['AIOPS_INCIDENT_VERDICT']],
    'POST /api/admin/aiops/incidents/:id/fix': ['features/aiops/fixes.js', ['AIOPS_INCIDENT_FIX']],
    'POST /api/admin/aiops/test-incident': ['features/aiops/incidents.js', ['AIOPS_TEST_INCIDENT']],
    'PUT /api/admin/aiops/settings': ['AIOPS_SETTINGS_UPDATE', 'AIOPS_FIXES_ON', 'AIOPS_FIXES_OFF', 'AIOPS_LOCAL_AI_ON', 'AIOPS_LOCAL_AI_OFF'],
    'POST /api/admin/maintenance/guide/:id/checks': ['features/maintenance/routes.js', ['AIOPS_INCIDENT_GUIDE_CHECKS']],
    'POST /api/admin/maintenance/guide/:id/answer': ['features/maintenance/routes.js', ['AIOPS_INCIDENT_GUIDE_ANSWER']],
    'POST /api/admin/maintenance/guide/:id/recheck': ['features/maintenance/routes.js', ['AIOPS_INCIDENT_GUIDE_RECHECK']],
    'POST /api/admin/maintenance/policy-change/:id/undo': ['UNDO_POLICY_CHANGE'],
    'POST /api/admin/maintenance/policy-change/:id/keep': ['KEEP_POLICY_CHANGE'],
    'POST /api/admin/lost-found-reports/:id/contact': ['VIEW_LOST_FOUND_CONTACT'],
    'POST /api/admin/lost-found-reports/export.csv': ['features/admin/routes.js', ['DOWNLOAD_LOST_FOUND_CSV']],
    'PATCH /api/admin/lost-found-reports/:id/status': ['EDIT_LOST_FOUND_REPORT', 'REOPEN_LOST_FOUND_REPORT'],
    'DELETE /api/admin/feedback/:id': ['DELETE_FEEDBACK', 'DELETE_FEEDBACK_DENIED'],
    'POST /api/admin/archive/delete-selected': ['DELETE_ARCHIVE_SELECTED', 'DELETE_ARCHIVE_FAILED'],
    'POST /api/admin/archive/delete-by-date': ['DELETE_ARCHIVE_BY_DATE', 'DELETE_ARCHIVE_BY_DATE_FAILED'],
    'POST /api/admin/decrypt-email': ['VIEW_ENCRYPTED_EMAIL', 'DECRYPT_EMAIL_DENIED'],
    'POST /api/admin/download-excel': ['DOWNLOAD_EXCEL'],
    'POST /api/admin/download-archive-excel': ['DOWNLOAD_ARCHIVE_EXCEL'],
    'POST /api/admin/download-photos': ['DOWNLOAD_PHOTOS'],
    'POST /api/admin/data-export/unlock': ['DATA_EXPORT_UNLOCKED', 'DATA_EXPORT_UNLOCK_FAILED', 'DATA_EXPORT_UNLOCK_DENIED'],
    'POST /api/admin/saved-themes': ['SAVE_THEME'],
    'PUT /api/admin/saved-themes/:id/activate': ['ACTIVATE_THEME'],
    'POST /api/admin/saved-themes/deactivate-all': ['DEACTIVATE_ALL_THEMES'],
    'PUT /api/admin/saved-themes/:id': ['UPDATE_THEME'],
    'DELETE /api/admin/saved-themes/:id': ['DELETE_THEME'],
    'POST /api/admin/vips': ['ADD_VIP'],
    'DELETE /api/admin/vips/:name': ['DELETE_VIP'],
    'PUT /api/admin/form-ui': ['FORM_UI_UPDATED'],
    'PUT /api/admin/ai-settings': ['AI_SETTING_ON', 'AI_SETTING_OFF'],
    'PUT /api/admin/parameters': ['PARAMETERS_UPDATED'],
    'PUT /api/admin/parameters/:category': ['PARAMETERS_UPDATED'],
    'PUT /api/admin/parameters/treeParameters': ['PARAMETER_TREE_UPDATED'],
    'POST /api/admin/parameters/background': ['PARAMETER_BACKGROUND_UPLOADED'],
    'POST /api/admin/parameters/leaf': ['PARAMETER_LEAF_UPLOADED'],
    'POST /api/admin/parameters/leaf/revert': ['PARAMETER_LEAF_REVERTED'],
    'POST /api/admin/parameters/leaf/select': ['PARAMETER_LEAF_SELECTED'],
    'POST /api/admin/parameters/vip-leaf': ['PARAMETER_VIP_LEAF_UPLOADED'],
    'POST /api/admin/parameters/vip-leaf/revert': ['PARAMETER_VIP_LEAF_REVERTED'],
    'POST /api/admin/parameters/vip-leaf/select': ['PARAMETER_VIP_LEAF_SELECTED'],
    'POST /api/admin/parameters/tree-background/select': ['PARAMETER_TREE_BACKGROUND_SELECTED'],
    'POST /api/admin/parameters/tree-background/upload': ['PARAMETER_TREE_BACKGROUND_UPLOADED'],
    'POST /api/admin/parameters/tree3d-music/upload': ['PARAMETER_TREE3D_MUSIC_UPLOADED'],
    'DELETE /api/admin/parameters/tree3d-music/:filename': ['PARAMETER_TREE3D_MUSIC_DELETED'],
    'POST /api/admin/parameters/tree-style-capture': ['PARAMETER_TREE_STYLE_CAPTURED'],
    'POST /api/admin/retention-cleanup/run': ['RETENTION_CLEANUP_RUN'],
    'PUT /api/admin/email-config': ['EMAIL_CONFIG_UPDATED'],
    'PUT /api/admin/badge-email-templates': ['BADGE_EMAIL_TEMPLATES_UPDATED']
};

// the routes that Express really has, each with the text of its handlers
const live = new Map();
{
    const text = read('backend/server.js');
    const names = {};
    for (const [, name, file] of text.matchAll(/const (\w+) = require\('(\.[^']+)'\)/g)) names[name] = [file];
    for (const [, list, file] of text.matchAll(/const \{([^}]*)\} = require\('(\.[^']+)'\)/g)) {
        for (const [key, name = key] of list.split(',').map((item) => item.trim().split(/\s*:\s*/))) names[name] = [file, key];
    }
    for (const [, address, name] of text.matchAll(/^app\.use\('([^']+)', (\w+)\);/gm)) {
        const [file, key] = names[name] || [];
        const found = file && require(path.join(ROOT, 'backend', file));
        const router = found && (key ? found[key] : found);
        for (const { route } of (router && router.stack) || []) {
            for (const part of route ? [route.path].flat() : []) {
                for (const method of Object.keys(route.methods).filter((m) => m !== 'get')) {
                    const at = `${method.toUpperCase()} ${address}${part === '/' ? '' : part}`;
                    live.set(at, (live.get(at) || '') + route.stack.map((step) => String(step.handle)).join('\n'));
                }
            }
        }
    }
}
// what tests/contracts/run.js found in the files, the routes of the kiosk server included
const listed = new Set([...read('tests/contracts/routes.snapshot.txt').matchAll(/^(POST|PUT|PATCH|DELETE|ALL)\s+(\S+)/gm)].map(([, method, address]) => `${method} ${address}`));
const places = [NONE, OWN, ACTIONS].map((table) => Object.keys(table));

test('every route that can change something leaves a row in Audit Logs, or has a reason here why not', () => {
    assert.ok(live.size > 100 && listed.size > 100, `a check that reads almost nothing proves nothing: ${live.size} and ${listed.size} routes`);
    const all = [...new Set([...live.keys(), ...listed])].sort();
    const known = new Set(places.flat());
    assert.deepEqual(all.filter((route) => !known.has(route)), [], 'routes with no row in Audit Logs and no reason: put each one in ACTIONS, OWN or NONE');
    assert.deepEqual([...known].filter((route) => !all.includes(route)), [], 'these are in a table, but there is no such route');
    assert.equal(places.flat().length, known.size, 'a route in two tables would leave two rows');
    assert.deepEqual(Object.keys(NONE).filter((route) => NONE[route] === DEAD).filter((route) => live.has(route)), []);
    assert.deepEqual(places.slice(1).flat().filter((route) => !live.has(route)), []);
});

test('a route of OWN writes the rows named there, and no other route writes one itself', () => {
    const source = (file) => read(path.posix.join('backend', file));
    for (const [route, row] of Object.entries(OWN)) {
        const [text, actions] = Array.isArray(row[1]) ? [source(row[0]), row[1]] : [live.get(route), row];
        for (const action of actions) assert.ok(text.includes(`'${action}'`), `${route}: ${action}`);
        if (!Array.isArray(row[1])) assert.match(text, /\blogAudit\(/, route);
    }
    for (const route of [...places[0], ...places[2]]) assert.doesNotMatch(live.get(route) || '', /\blogAudit\(|INTO audit_logs/, `${route} writes a row itself`);
});

test('the rows from outside are watched in front of the first route of the admin page, once the sign in is known', () => {
    const places = ["app.use('/api/pledgeboard/admin', rememberRestore);", "/auditActions').watch);", "app.use('/api/admin/remember', rememberRoutes);"].map((line) => read('backend/server.js').indexOf(line));
    assert.ok(places[0] > 0 && places[0] < places[1] && places[1] < places[2], places.join(', '));
});

test('no address of ACTIONS fits another route too, which would get the row of the wrong action', () => {
    for (const route of Object.keys(ACTIONS)) {
        const fits = new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`, 'i');
        assert.deepEqual([...listed].filter((other) => fits.test(other)), [route]);
    }
});

test('nobody signs in on the kiosk server, so the routes that both servers have need no row there', () => {
    // sessions in its own memory (core/sessionStore.js) hold nobody who signed in on the main server. Any other store could
    assert.match(read('backend/core/sessionStore.js'), /const store = new session\.MemoryStore\(\);[\s\S]*return store;/);
    const kiosk = read('backend/kioskServer.js').replace(/\bstore: require\(\S+core\/sessionStore'\)\.create\(\),/, '');
    assert.match(kiosk, /features\/feedback\/routes/);
    assert.doesNotMatch(kiosk, /admin\/routes|rememberMe|session\.user\s*=|\bstore:/, 'then core/auditActions.js has to stand in front of its routes too');
});

test('the name in a sentence stays as it was typed, and is left out when the row has none', () => {
    const page = read('frontend/admin/js/audit.js');
    const { auditSentence: say, auditTone } = require('vm').runInNewContext(`(() => { ${page.slice(page.indexOf('const AUDIT_SENTENCES'), page.indexOf('function auditDate('))} return { auditSentence, auditTone }; })()`);
    const text = (action, target_type, target_id = null) => say({ action, target_type, target_id }).text;
    assert.equal(text('EDIT_POLICY', "policy:$& {id} constructor_2: a-b"), 'edited the operating hours policy "$& {id} constructor_2: a-b"');
    assert.equal(text('DELETE_POLICY', 'policy'), 'deleted the operating hours policy');
    assert.deepEqual([text('EDIT_QUESTION', 'question', 7), text('EDIT_QUESTION', 'question:new text is question 9', 7)], ['edited question #7', 'edited question #7 "new text is question 9"']);
    assert.equal(text('SAVE_ASSET', 'asset:AA:BB'), 'saved the Bluetooth asset "AA:BB"');
    assert.deepEqual([text('PLEDGE_TOPICS_UPDATED', 'pledge_topics', 5), text('PLEDGE_TOPICS_UPDATED', 'pledge_topics'), text('SERVER_MODE_UPDATED', 'server_mode:auto'), text('ADD_USER', 'user', 12), text('ADD_USER', 'user')],
        ['saved the 5 pledge topics', 'saved the pledge topics', 'switched the kiosk to auto mode', 'added a user #12', 'added a user']);
    assert.deepEqual(['VIEW_LAYOUT_HEALTH', 'VIEW_ENCRYPTED_EMAIL', 'EDIT_USER'].map(auditTone), ['blue', 'purple', 'blue'], 'a changed layout has the colour of a change');
});

test('every action has a sentence on the Audit Logs page and a kind for the Maintenance page', () => {
    const page = read('frontend/admin/js/audit.js');
    const SENTENCES = require('vm').runInNewContext(`(() => { ${/const AUDIT_SENTENCES = \{[^]*?\n\};/.exec(page)[0]} return AUDIT_SENTENCES; })()`);
    const { auditKind } = require('../../backend/features/maintenance/evidence');
    const actions = [...Object.values(OWN).map((row) => (Array.isArray(row[1]) ? row[1] : row)), ...Object.values(ACTIONS).map((entry) => entry.actions)].flat();
    assert.ok(actions.length > 100, `${actions.length} actions`);
    assert.deepEqual(actions.filter((action) => !SENTENCES[action]), [], 'write what it means in AUDIT_SENTENCES of frontend/admin/js/audit.js');
    assert.deepEqual(['VIEW_LAYOUT_DASHBOARD', 'VIEW_LAYOUT_HEALTH', 'SERVER_MODE_UPDATED', 'RESTART_SERVERS'].map(auditKind), ['other', 'other', 'setting', 'other']);
    assert.deepEqual(actions.filter((action) => auditKind(action) === 'unknown'), [], 'put it on a list in backend/features/maintenance/evidence.js');
});
// <Jun Kai end>
