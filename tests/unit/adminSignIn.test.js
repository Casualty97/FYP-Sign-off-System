// Owner: Role 3, Jun Kai.
// Unit tests that every route of the admin page asks for a sign-in before anything else runs, except the open ones in
// the list below. The real routers are loaded with a stand in for the database, and their routes are read from Express
// itself, so it does not matter how a route is written. The two servers cannot be loaded here (they read .env, make a
// certificate and start to listen), so their own lines are read as text: each line with "app" in it has to be one of
// the shapes that this file knows. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');

// open on purpose, each with its reason
const OPEN = {
    'POST /api/admin/login': 'the sign-in itself',
    'POST /api/admin/logout-audit': 'has to work after the session ended, to end "keep me signed in" on that browser',
    'GET /api/admin/remember': 'tells the sign-in page whether this browser is still signed in, and nothing else without a session',
    'GET /api/admin/recovery-view': 'has its own check: only on the kiosk PC, with a link that ends after a few minutes',
    'POST /api/admin/password-reset/request': 'for an admin who cannot sign in',
    'POST /api/admin/password-reset/verify-code': 'for an admin who cannot sign in',
    'POST /api/admin/password-reset/check-link': 'for an admin who cannot sign in',
    'POST /api/admin/password-reset/complete': 'for an admin who cannot sign in'
};

// ---------------------------------------------------------------- loading the routers
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-admin-routes-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
require('../../backend/core/paths').dataFile = (name) => path.join(HOME, name); // no settings of this PC
const nothing = () => {};
const pool = { on() {}, query: nothing, promise: () => ({ query: async () => [[]] }), getConnection: nothing };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: {
    pool, get: nothing, all: nothing, run: nothing, query: nothing, withTransaction: nothing, sidePool: () => pool, pools: () => [], onNewPool: nothing
} };

const auth = require('../../backend/core/auth');
const GUARDS = [auth.requireAuth, auth.requireAdmin];
const exportRoutes = require('../../backend/features/archive/exportRoutes');
// the export routes have a guard of their own; openRoutes.test.js shows that it asks for the sign-in and the unlock
const isGuard = (router, handle) => GUARDS.includes(handle) || (router === exportRoutes && handle.name === 'requireDataExportUnlocked');
// put in front of the routes of a file, and they answer nothing themselves
const { middleware: policyChanges } = require('../../backend/features/serverControl/policyChanges');
const { watch: signOffs } = require('../../backend/features/feedback/recentSignOff');
const goesOn = (handle) => [policyChanges, signOffs].includes(handle) || String(handle) === "(req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }";

// ---------------------------------------------------------------- reading the routes
// /api/admin/... and the admin part of another feature, such as /api/pledgeboard/admin/topics. Express takes capitals as
// the same address. An address with a part for any text in one of these places could be an admin address too
const isAdmin = (address) => /^\/api\/([^/]+\/)?admin(\/|$)/i.test(address) || /^\/(api\/([^/]+\/)?)?[^/]*[:*{(]/.test(address);

// the routes of one router: { routes: [{ name, asks }], odd: [what cannot be read] }
function routesOf(router, address) {
    const routes = [], odd = [];
    let allAsk = false;
    if (Object.keys(router.params).length) odd.push(`${address}: router.param runs before the sign-in`);
    for (const { route, handle, slash } of router.stack) {
        if (!route) {
            if (GUARDS.includes(handle)) allAsk = allAsk || slash; // slash: for every address of this router, not for a part
            else if (!goesOn(handle)) odd.push(`${address}: router.use(${handle.name}) could answer without a sign-in`);
            continue;
        }
        for (const part of [route.path].flat()) {
            if (typeof part !== 'string') { odd.push(`${address}: the path ${part} is not a text`); continue; }
            for (const method of Object.keys(route.methods)) {
                const first = route.stack.find((step) => !step.method || step.method === method).handle;
                const name = `${method === '_all' ? 'ALL' : method.toUpperCase()} ${address}${part === '/' ? '' : part}`;
                routes.push({ name, asks: allAsk || isGuard(router, first) });
            }
        }
    }
    return { routes, odd };
}

// In the lines of a server below, load( stands for require(: a contract check looks for the file of every require in the tests
const asWritten = (text) => text.replaceAll('load(', 'require(');
// the lines of a server with "app" in them that answer no admin address
const KNOWN_LINES = [
    'const app = express();', "load('./core/securityHeaders').apply(app);", "load('./core/bodyLimit').apply(app);",
    "app.use(rateLimit(load('./core/requestLimit').EVERY_REQUEST));", 'app.use(session({', "app.use(['/api/admin', '/api/pledgeboard/admin'], readGuard);",
    "app.use(['/api/tree', '/api/parameters'], (req, res, next) => (req.session.user ? readGuard(req, res, next) : next()));", 'app.use(adminSessions.dropEnded);',
    "app.use(['/api/admin', '/api/pledgeboard/admin'], load('./features/archive/oneDeletion').watch);", // only notes the time
    "app.use(['/api/admin', '/api/pledgeboard/admin'], load('./core/requestFaults').watch);",
    "app.use(load('./core/pageGates').middleware(paths.FRONTEND));", 'app.use(express.static(paths.FRONTEND));',
    "app.use('/api/admin', rememberRestore);", "app.use('/api/pledgeboard/admin', rememberRestore);",
    "app.use('/api', load('./core/signedInAs').watch);", "app.use(load('./core/auditActions').watch);",
    "app.use('/api/feedback', submissionTrace.watchSubmissions('main'));",
    "app.use('/api/feedback', load('./features/trace/submissionTrace').watchSubmissions('kiosk'));",
    "app.use('/api/feedback', load('./core/requestAddress').watch);",
    'server = https.createServer(sslOptions, app);', 'server = http.createServer(app);', 'const server = http.createServer(app);'
].map(asWritten);
// what a server mounts: { mounts: [[address, router]], odd: [lines that cannot be read] }
function readServer(text) {
    const names = {};
    for (const [, name, file] of text.matchAll(/const (\w+) = require\('(\.[^']+)'\)/g)) names[name] = [file];
    for (const [, list, file] of text.matchAll(/const \{([^}]*)\} = require\('(\.[^']+)'\)/g)) {
        for (const [key, name = key] of list.split(',').map((item) => item.trim().split(/\s*:\s*/))) names[name] = [file, key];
    }
    const routerOf = (what) => {
        const [file, key] = names[what] || /^require\('(\.[^']+)'\)$/.exec(what)?.slice(1) || [];
        const found = file && require(path.join(ROOT, 'backend', file));
        const router = key ? found[key] : found;
        return router && router.stack ? router : null;
    };
    const mounts = [], odd = [];
    const lines = text.replace(/\(\n\s*/g, '(').split('\n').map((line) => line.trim().replace(/(^|\s+)\/\/ .*$/, ''));
    for (const line of lines) {
        const uses = line.match(/\bapp\b/g);
        if (!uses || KNOWN_LINES.includes(line)) continue;
        const [, address, what] = /^app\.use\('([^']+)', ([^;]+)\);$/.exec(line) || [];
        const router = what && routerOf(what);
        if (router) { mounts.push([address, router]); continue; }
        if (address && !address.startsWith('/api') && address !== '/') continue; // pictures and files
        const [, list] = /^app\.(?:get|post|put|patch|delete|all)\(('[^']*'|\[(?:'[^']*'(?:, )?)+\]),/.exec(line) || [];
        if (list && uses.length === 1 && !list.match(/[^']+(?=')/g).some(isAdmin)) continue;
        odd.push(line);
    }
    return { mounts, odd };
}

// ---------------------------------------------------------------- the real routes
const SERVERS = ['backend/server.js', 'backend/kioskServer.js'].map((file) => ({ file, ...readServer(read(file)) }));
const REAL = SERVERS.flatMap(({ mounts }) => mounts.map(([address, router]) => routesOf(router, address)));
const ADMIN_ROUTES = REAL.flatMap(({ routes }) => routes).filter(({ name }) => isAdmin(name.split(' ')[1]));

test('every admin route asks for a sign-in first, except the open ones in the list', () => {
    const open = new Set(ADMIN_ROUTES.filter(({ asks }) => !asks).map(({ name }) => name));
    assert.deepEqual([...open].sort(), Object.keys(OPEN).sort(), 'put auth.requireAuth (any admin role) or auth.requireAdmin (system admin) right after the path');
    assert.deepEqual(REAL.flatMap(({ odd }) => odd), []);
    assert.ok(ADMIN_ROUTES.length > 150, `a check that reads almost nothing proves nothing: ${ADMIN_ROUTES.length} routes`);
});

test('every line of the two servers that could answer an admin address is one this file can read', () => {
    for (const { file, odd, mounts } of SERVERS) {
        assert.deepEqual(odd, [], `${file}: mount one router there, the way the other lines do`);
        assert.ok(mounts.length >= 5, `${file}: ${mounts.length} routers`);
    }
});

// ---------------------------------------------------------------- the ways to write a hole
const h = (req, res) => res.json({});
const { requireAuth, requireAdmin } = auth;
const requireDataExportUnlocked = (req, res, next) => next();
const complaints = (write) => {
    const router = express.Router();
    write(router);
    const { routes, odd } = routesOf(router, '/api/admin/new');
    return [...routes.filter(({ asks }) => !asks).map(({ name }) => name), ...odd];
};
for (const [name, write, says] of [
    ['a route without a sign-in', (r) => r.get('/open', h), 'GET /api/admin/new/open'],
    ['the method in brackets', (r) => r['get']('/open', h), 'GET /api/admin/new/open'],
    ['the address of the router itself', (r) => r.post('/', h), 'POST /api/admin/new'],
    ['a second route on the same line', (r) => r.get('/a', requireAuth, h).get('/open', h), 'GET /api/admin/new/open'],
    ['router.all', (r) => r.all('/open', h), 'ALL /api/admin/new/open'],
    ['router.route', (r) => r.route('/open').get(h), 'GET /api/admin/new/open'],
    ['a second method on one route', (r) => r.route('/open').get(requireAuth, h).post(h), 'POST /api/admin/new/open'],
    ['a sign-in that comes too late on one route', (r) => r.route('/open').get(h).all(requireAuth), 'GET /api/admin/new/open'],
    ['a list of paths', (r) => r.get(['/a', '/open'], h), 'GET /api/admin/new/open'],
    ['a path that is a pattern', (r) => r.get(/open/, requireAuth, h), 'the path /open/ is not a text'],
    ['a sign-in after an upload', (r) => r.post('/open', h, requireAdmin), 'POST /api/admin/new/open'],
    ['a sign-in that is written but not used', (r) => r.get('/open', requireAuth && h), 'GET /api/admin/new/open'],
    ['a sign-in inside another function', (r) => r.get('/open', (req, res, next) => requireAuth(req, res, next)), 'GET /api/admin/new/open'],
    ['the guard of the export routes in another file', (r) => r.get('/open', requireDataExportUnlocked, h), 'GET /api/admin/new/open'],
    ['a handler for every address', (r) => r.use(h), 'router.use(h) could answer'],
    ['a handler for a part of the addresses', (r) => r.use('/open', h), 'router.use(h) could answer'],
    ['a router inside the router', (r) => r.use('/more', express.Router().get('/open', h)), 'router.use(router) could answer'],
    ['a handler that runs for a part of the path', (r) => { r.param('id', h); r.get('/:id', requireAuth, h); }, 'router.param runs before'],
    ['a sign-in for the whole file, but below the route', (r) => { r.get('/open', h); r.use(requireAuth); }, 'GET /api/admin/new/open'],
    ['a sign-in for another part of the file', (r) => { r.use('/a', requireAuth); r.get('/open', h); }, 'GET /api/admin/new/open']
]) {
    test(`a router: it finds ${name}`, () => {
        const found = complaints(write);
        assert.ok(found.some((line) => line.includes(says)), `found: ${found.join('; ') || 'nothing'}`);
    });
}

test('an address counts as an admin address when Express could answer one with it', () => {
    for (const address of ['/api/admin', '/api/Admin/new', '/api/pulse/admin/list', '/:any', '/api/:area/list', '/api/*rest', '/api/pulse/:part/list',
        '/api/pulse/*rest', '/api/pulse{/:part}/list']) assert.equal(isAdmin(address), true, address);
    for (const address of ['/api/pulse', '/api/pulse/list/:id', '/api/pulse/administration', '/admin', '/assets/:name']) assert.equal(isAdmin(address), false, address);
});

test('a router: every right way to ask for the sign-in is accepted', () => {
    for (const write of [
        (r) => r.get('/a', requireAuth, h), (r) => r.get('/a', requireAuth, requireAdmin, h), (r) => r.get('/a', [requireAdmin, h]),
        (r) => r.route('/a').all(requireAuth).get(h).post(h), (r) => r.get(['/a', '/b'], requireAdmin, h),
        (r) => { r.use(requireAuth); r.get('/a', h); r.route('/b').put(h); }, (r) => { r.use('/a', requireAuth); r.get('/a', requireAuth, h); },
        (r) => { r.use(policyChanges); r.post('/a', requireAuth, h); }
    ]) assert.deepEqual(complaints(write), [], String(write));
});

for (const [name, line] of [
    ['a route', "app.get('/api/admin/open', (req, res) => res.json({}));"],
    ['capitals', "app.get('/api/Admin/open', (req, res) => res.json({}));"],
    ['the admin part of another feature', "app.post('/api/pulse/admin/open', (req, res) => res.json({}));"],
    ['a list of addresses', "app.get(['/a', '/api/admin/open'], (req, res) => res.json({}));"],
    ['a list with a name in it', "app.get(['/a', PATH], (req, res) => res.json({}));"],
    ['an address for any text', "app.get('/api/:area/open', (req, res) => res.json({}));"],
    ['every address', "app.all('/*rest', (req, res) => res.json({}));"],
    ['an address in a name', 'app.get(PATH, (req, res) => res.json({}));'],
    ['an address in other quotes', 'app.get(`/api/admin/open`, (req, res) => res.json({}));'],
    ['the method in brackets', "app['get']('/api/admin/open', (req, res) => res.json({}));"],
    ['app.route', "app.route('/api/admin/open').get((req, res) => res.json({}));"],
    ['a second route on the line', "app.get('/a', h); app.get('/api/admin/open', h);"],
    ['a second route after a router', "app.use('/api/pulse', pulseRoutes); app.get('/api/admin/open', h);"],
    ['a handler for every address', 'app.use((req, res) => res.json({}));'],
    ['a handler on the next line', 'app.use(\n    (req, res) => res.json({}));'],
    ['a handler for all of /api', "app.use('/api', (req, res) => res.json({}));"],
    ['a handler for the root', "app.use('/', (req, res) => res.json({}));"],
    ['a handler for an admin address', "app.use('/api/admin/open', openHandler);"],
    ['a file that is not a router', "app.use('/api/admin/open', load('./core/localPc'));"],
    ['app under another name', 'const other = app;'],
    ['app given to another file', "load('./features/newOne/routes').addTo(app);"]
]) {
    test(`a server: it finds ${name}`, () => {
        const { odd, mounts } = readServer(asWritten(`const pulseRoutes = load('./features/pulse/routes');\napp.use('/api/pulse', pulseRoutes);\n${line}\n`));
        assert.equal(odd.length, 1, `found: ${odd.join('; ') || 'nothing'}`);
        assert.equal(mounts.length, 1);
    });
}

test('a server: the usual lines are read, with the router behind each name', () => {
    const { odd, mounts } = readServer(asWritten([
        "const { router: rememberRoutes } = load('./core/rememberMe');",
        "app.use('/api/admin/remember', rememberRoutes); // a comment",
        "app.use('/api/pulse', load('./features/pulse/routes'));",
        "// app.get('/api/admin/open', h);",
        "app.use('/assets', express.static(paths.ASSETS));",
        "app.get(['/admin', '/admin/'], (req, res) => {",
        "app.get('/', (req, res) => {"
    ].join('\n')));
    assert.deepEqual(odd, []);
    assert.deepEqual(mounts, [
        ['/api/admin/remember', require('../../backend/core/rememberMe').router], ['/api/pulse', require('../../backend/features/pulse/routes')]
    ]);
});
// <Jun Kai end>
