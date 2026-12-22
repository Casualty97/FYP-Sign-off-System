// Owner: Role 3, Jun Kai.
// Unit tests for the contract check that every admin route asks for a sign-in (tests/contracts/signInCheck.js). It reads
// the real servers and routers here, each time with one hole added in memory, and has to find it. No file is changed.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const signInCheck = require('../contracts/signInCheck');

const ROOT = path.resolve(__dirname, '..', '..');
const readReal = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const FILES = [];
(function walk(dir) {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(file);
        else if (entry.name.endsWith('.js')) FILES.push(file);
    }
})('backend');

// the check with some files replaced or added: { 'backend/x.js': (text) => new text }
function check(changes = {}) {
    const read = (file) => (changes[file] ? changes[file](FILES.includes(file) ? readReal(file) : '') : readReal(file));
    return signInCheck({ read, files: [...new Set([...FILES, ...Object.keys(changes)])] });
}
const append = (more) => (text) => `${text}\n${more}\n`;
const ADMIN = 'backend/features/admin/routes.js', SERVER = 'backend/server.js', HEALTH = 'backend/features/health/routes.js';
const RESET = 'backend/features/passwordReset/routes.js', NEW = 'backend/features/newOne/routes.js';
const NEW_ROUTER = "const router = express.Router();\nrouter.get('/list', (req, res) => res.json([]));\nmodule.exports = router;";
const load = (file) => ['require', `('${file}')`].join(''); // in two pieces: another contract check looks for the file of every require in the tests
const MOUNT_NEW = `const newRoutes = ${load('./features/newOne/routes')};\napp.use('/api/admin/new-one', newRoutes);`;
const swap = (from, to) => (text) => { assert.equal(text.split(from).length, 2, `once in the file: ${from}`); return text.replace(from, () => to); };

test('the routes of today all ask for a sign-in, and the check says how many it read', () => {
    const found = check();
    assert.deepEqual([...found], []);
    const [, routes, files, open] = /^(\d+) admin routes in (\d+) files ask for a sign-in first, (\d+) are open on purpose$/.exec(found.note).map(Number);
    assert.ok(routes > 150 && files > 10 && open > 0, `a check that reads almost nothing proves nothing: ${found.note}`);
});

// name of the hole, the changed files, what the check has to say
for (const [name, changes, says] of [
    ['a new route without a sign-in in the big router', { [ADMIN]: append("router.get('/open', (req, res) => res.json({}));") }, /admin\/routes\.js:\d+ GET \/api\/admin\/open answers without a sign-in/],
    ['a new route without a sign-in in a smaller router', { [HEALTH]: append("router.post('/open', async (req, res) => res.json({}));") }, /health\/routes\.js:\d+ POST \/api\/admin\/health\/open answers without a sign-in/],
    ['a route that lost its sign-in', { [HEALTH]: swap("router.put('/settings', auth.requireAdmin, ", "router.put('/settings', ") }, /PUT \/api\/admin\/health\/settings answers without a sign-in/],
    ['a sign-in that comes after an upload', { [ADMIN]: append("router.post('/late', upload.single('file'), auth.requireAdmin, (req, res) => res.json({}));") }, /POST \/api\/admin\/late answers without a sign-in/],
    ['a route written inside a function', { [RESET]: swap("    router.post('/request',", "    router.post('/extra', (req, res) => res.json({}));\n    router.post('/request',") }, /POST \/api\/admin\/password-reset\/extra answers without a sign-in/],
    ['the guard of the export file used in another file', { [HEALTH]: append("router.get('/open', requireDataExportUnlocked, (req, res) => res.json({}));") }, /GET \/api\/admin\/health\/open answers without a sign-in/],
    ['an admin route in the pledgeboard router', { 'backend/features/pledgeboard/routes.js': append("router.get('/admin/open', (req, res) => res.json({}));") }, /GET \/api\/pledgeboard\/admin\/open answers without a sign-in/],
    ['an admin route in a router of the visitor pages', { 'backend/features/pulse/routes.js': append("router.get('/admin/open', (req, res) => res.json({}));") }, /GET \/api\/pulse\/admin\/open answers without a sign-in/],
    ['a new router file', { [NEW]: () => NEW_ROUTER, [SERVER]: append(MOUNT_NEW) }, /newOne\/routes\.js:2 GET \/api\/admin\/new-one\/list answers without a sign-in/],
    ['a new router file mounted in one line', { [NEW]: () => NEW_ROUTER, 'backend/kioskServer.js': append(`app.use('/api/admin/new-one', ${load('./features/newOne/routes')});`) }, /newOne\/routes\.js:2 GET \/api\/admin\/new-one\/list answers without a sign-in/],
    ['a new router file under another router', { [NEW]: () => NEW_ROUTER, [ADMIN]: append(`router.use('/new-one', auth.requireAuth, ${load('../newOne/routes')});`) }, /newOne\/routes\.js: it makes a router, but neither server mounts it/],
    ['a mount this check cannot read', { [SERVER]: append("app.use('/api/admin/new-one', (req, res) => res.json({}));") }, /server\.js:\d+ app\.use\('\/api\/admin\/new-one'.* cannot be read by this check/],
    ['a mount of a file that is not a router', { [NEW]: () => 'module.exports = (req, res) => res.json({});', [SERVER]: append(MOUNT_NEW) }, /server\.js:\d+ app\.use\('\/api\/admin\/new-one', newRoutes\) cannot be read by this check/],
    ['a handler of several lines mounted there', { [SERVER]: append("app.use('/api/admin/new-one', (req, res) => {\n    res.json({});\n});") }, /server\.js:\d+ app\.use\('\/api\/admin\/new-one'.* cannot be read by this check/],
    ['a handler of several lines hidden in router.use', { [ADMIN]: append("router.use('/open', (req, res) => {\n    res.json({});\n});") }, /router\.use\('\/open', \.\.\.\) can answer without a sign-in/],
    ['a list of addresses', { [SERVER]: append("app.use(['/api/admin/a', '/api/b'], healthRoutes);") }, /app\.use with a list of addresses cannot be read/],
    ['a handler hidden in router.use', { [ADMIN]: append("router.use('/open', (req, res) => res.json({}));") }, /router\.use\('\/open', \.\.\.\) can answer without a sign-in/],
    ['a route on the server itself', { [SERVER]: append("app.get('/api/admin/open', (req, res) => res.json({}));") }, /server\.js:\d+ GET \/api\/admin\/open answers without a sign-in/],
    ['a list of paths in one route', { [HEALTH]: append("router.get(['/a', '/b'], (req, res) => res.json({}));") }, /health\/routes\.js: 9 routes but 8 could be read/],
    ['router.route', { [HEALTH]: append("router.route('/a').get((req, res) => res.json({}));") }, /health\/routes\.js: 9 routes but 8 could be read/],
    ['a second router in the same file', { [HEALTH]: append("const more = express.Router();\nmore.get('/a', (req, res) => res.json({}));\nrouter.use('/more', more);") }, /health\/routes\.js: this check reads one router per file/],
    ['a router with another name', { [NEW]: () => NEW_ROUTER.replaceAll('router', 'mine'), [SERVER]: append(MOUNT_NEW) }, /newOne\/routes\.js: 0 routes but 0 could be read/],
    ['an open route that now has a sign-in', { [ADMIN]: swap("router.post('/logout-audit', ", "router.post('/logout-audit', auth.requireAuth, ") }, /POST \/api\/admin\/logout-audit has a sign-in check now/],
    ['an open route that is gone', { [ADMIN]: swap("router.post('/logout-audit', ", "router.post('/logout-audit-2', auth.requireAuth, ") }, /POST \/api\/admin\/logout-audit is on the open list .* but is not a route any more/]
]) {
    test(`it finds ${name}`, () => {
        const found = [...check(changes)];
        assert.ok(found.some((line) => says.test(line)), `${says} in ${JSON.stringify(found, null, 1)}`);
    });
}

test('comments are not routes, and a comment sign inside an address hides nothing', () => {
    assert.deepEqual([...check({ [HEALTH]: append("// router.get('/a', x)\n/*router.get('/b', (req, res) => {\n});*/") })], []);
    const found = [...check({ [HEALTH]: append("const all = '/*';\nrouter.get('/open', (req, res) => res.json({})); // to the end */") })];
    assert.match(found.join('\n'), /GET \/api\/admin\/health\/open answers without a sign-in/);
});
// <Jun Kai end>
