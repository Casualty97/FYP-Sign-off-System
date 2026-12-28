// Owner: Role 3, Jun Kai.
// Unit tests for what the centre saved while a settings file is broken: the kiosk settings, the archive settings, the
// detection settings, the sign in time, the hardware settings and the minutes until a tablet counts as offline. A running server goes on with the settings it read last, a word is never read as
// on or off, no archive runs with settings that nobody saved, and the page of each setting says what is wrong. The real
// stores and routes on a temp folder, with a stand-in database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const BACKEND = path.join(__dirname, '../../backend');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-kept-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const asked = [];
const answer = (sql, params, done) => {
    asked.push(String(sql));
    if (typeof params === 'function') done = params;
    if (done) done.call({ changes: 1 }, null, []);
};
const rows = async (sql) => { asked.push(String(sql)); return [/COUNT\(/.test(sql) ? [{ n: 0, visitors: 0 }] : []]; };
stub('../../backend/core/db', { all: answer, get: answer, run: answer, query: answer, pool: { getConnection: (done) => done(null, { stream: {}, release() {}, query: (sql, params, then) => then(null, []) }), query: answer, promise: () => ({ query: rows }), on() {} }, sidePool: () => ({ promise: () => ({ query: rows }) }), onNewPool() {} });
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });

const settingsFile = require('../../backend/core/settingsFile');
const parameters = require('../../backend/features/parameters/store');
const aiSettings = require('../../backend/features/aiSettings/store');
const archive = require('../../backend/features/archive/visitorSettings');
const aiops = require('../../backend/features/aiops/settings');
const idle = require('../../backend/core/idleSignOut');
const runner = require('../../backend/features/archive/visitorRunner');
const scheduler = require('../../backend/features/archive/visitorScheduler');
const archiveRoutes = require('../../backend/features/archive/visitorRoutes');
const aiopsRoutes = require('../../backend/features/aiops/routes');
const adminRoutes = require('../../backend/features/admin/routes');
const engine = require('../../backend/features/aiops/engine');
const hardware = require('../../backend/features/hardware/settings');
const sampler = require('../../backend/features/hardware/sampler');
const samplerDb = require('../../backend/core/db');
const clockCheck = require('../../backend/core/clockCheck');
const hardwareRoutes = require('../../backend/features/hardware/routes');
const health = require('../../backend/features/health/settings');
const healthRoutes = require('../../backend/features/health/routes');
const healthChecks = require('../../backend/features/health/checks');

const copy = (value) => JSON.parse(JSON.stringify(value));
const KINDS = { empty: '', 'cut in half': null, 'not JSON': 'hello', 'a list': '[1, 2]', null: 'null', zeros: '\0'.repeat(200) };
const ARCHIVE = { ...copy(archive.DEFAULTS), feedback: { enabled: true, keep: { amount: 36, unit: 'months' } }, deleteAfterArchive: false, includePhotos: false };
const DETECTION = { ...copy(aiops.DEFAULTS), enabled: false, offerFixes: false, faultEmails: true, quietHours: false, retentionDays: 77 };
// each file: ours is what the centre saved, read() what the server goes by, and page() what the admin page is told
const STORES = [
    {
        name: 'parametersConfig.json', ours: { featureFlags: { thankYouEmailEnabled: false, badgeEmailEnabled: false, photoUploadEnabled: false }, validationRules: { nameMaxLength: 40 } },
        read: () => { const p = parameters.readParametersConfig(); return [p.featureFlags.thankYouEmailEnabled, p.featureFlags.badgeEmailEnabled, p.featureFlags.photoUploadEnabled, p.validationRules.nameMaxLength]; },
        saved: [false, false, false, 40], builtIn: [true, true, true, 80], page: () => send(adminRoutes, 'GET', '/parameters'),
        put: () => send(adminRoutes, 'PUT', '/parameters/validationRules', { nameMaxLength: 41 }), wrong: { contentSettings: { temporaryRetentionDays: 'a month' } }
    },
    {
        name: archive.FILE_NAME, ours: ARCHIVE, read: () => archive.read(), saved: ARCHIVE, builtIn: archive.DEFAULTS,
        page: () => send(archiveRoutes, 'GET', '/overview'), put: () => send(archiveRoutes, 'PUT', '/settings', { includePhotos: true })
    },
    {
        name: aiops.FILE_NAME, ours: DETECTION, read: () => aiops.read(), saved: DETECTION, builtIn: aiops.DEFAULTS,
        page: () => send(aiopsRoutes, 'GET', '/settings'), put: () => send(aiopsRoutes, 'PUT', '/settings', { retentionDays: 78 }), wrong: { retentionDays: 'a year' }
    },
    {
        name: idle.FILE_NAME, ours: { idleMinutes: 5 }, read: () => idle.read().idleMinutes, saved: 5, builtIn: 30,
        page: () => send(idle.router, 'GET', '/'), put: () => send(idle.router, 'PUT', '/', { idleMinutes: 10 })
    },
    {
        name: hardware.FILE_NAME, ours: { intervalSeconds: 60, retentionDays: 90, forecastHours: 24, alerts: { disk: { warn: 70, critical: 80 } } },
        read: () => [hardware.read().retentionDays, hardware.readAlerts().disk.warn, hardware.readAlerts().cpu.warn], saved: [90, 70, 85], builtIn: [30, 85, 85],
        page: () => send(hardwareRoutes, 'GET', '/settings'), put: () => send(hardwareRoutes, 'PUT', '/settings', { intervalSeconds: 60, retentionDays: 91, forecastHours: 24, alerts: { disk: { warn: 70, critical: 80 } } })
    },
    {
        name: health.FILE_NAME, ours: { tabletOfflineMinutes: 15 }, read: () => health.read().tabletOfflineMinutes, saved: 15, builtIn: 3,
        page: () => send(healthRoutes, 'GET', '/settings'), put: () => send(healthRoutes, 'PUT', '/settings', { tabletOfflineMinutes: 10 })
    }
];
const [PARAMS, VISITORS, DETECT, IDLE, HARD, HEALTH] = STORES;
const entryOf = (name) => settingsFile.open(name).entry;
// a server that has just started: it has read nothing yet
const restart = () => { for (const { name } of STORES) Object.assign(entryOf(name), { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false }); };
const clear = () => { for (const file of fs.readdirSync(DIR)) fs.rmSync(at(file), { recursive: true, force: true }); restart(); };
const put = (store, value = store.ours) => fs.writeFileSync(at(store.name), typeof value === 'string' ? value : JSON.stringify(value));
const copies = () => fs.readdirSync(DIR).filter((name) => /\.(damaged|good)-/.test(name));

const session = { user: { id: 1, username: 'tester', role: 'system_admin' } };
function send(router, method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body, query: {}, headers: { 'user-agent': 'unit test' }, ip: '127.0.0.1', connection: {}, sessionID: 'one', session, get() { return undefined; } };
        const res = {
            statusCode: 200, headersSent: false, set() { return res; }, setHeader() {}, getHeader() {},
            status(code) { res.statusCode = code; return res; },
            json(value) { resolve({ status: res.statusCode, body: copy(value) }); return res; },
            send(value) { return res.json(value); }
        };
        router.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
let lines = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = (...args) => lines.push(args.map(String).join(' '));
// another program holds this file from now on; gives the function that lets it go
function hold(t, store) {
    const real = fs.readFileSync;
    const holding = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (String(file) === at(store.name)) throw Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY' });
        return real(file, ...rest);
    });
    return () => holding.mock.restore();
}
// the ways in which a server that has just started can find a file it cannot go by
const COLD = {
    'cut off': (store) => put(store, '{"cut'), 'one wrong value': (store) => put(store, { ...store.ours, ...store.wrong }),
    held: (store, t) => { put(store); return hold(t, store); }, deleted: (store) => { put(store, '{"cut'); store.read(); fs.rmSync(at(store.name)); }
};
const bytesOf = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : null);
const LAST = 'The kiosk goes on with the settings it read last';

for (const store of STORES) {
    test(`${store.name}: a running server goes on with what the centre saved, and the page says what is wrong`, async (t) => {
        for (const [kind, text] of Object.entries(KINDS)) {
            clear();
            put(store);
            assert.deepEqual(store.read(), store.saved, 'the good file');
            assert.deepEqual([(await store.page()).body.problem, (await store.page()).body.held], [null, false], 'no note for a good file');
            const good = fs.readFileSync(at(store.name), 'utf8');
            put(store, text ?? good.slice(0, Math.floor(good.length / 2)));
            for (let i = 0; i < 3; i++) assert.deepEqual(store.read(), store.saved, kind);
            const { status, body } = await store.page();
            assert.equal(status, 200);
            assert.ok(body.problem.includes(`(${store.name}) could not be read: it is cut off or damaged. ${LAST}. After a restart it uses the built in ones.`), body.problem);
            if (store === VISITORS) assert.equal(body.builtIn, false, 'the page shows the settings read last');
            put(store);
            assert.equal((await store.page()).body.problem, null, 'the note goes when the file is good again');
        }
        fs.rmSync(at(store.name));
        assert.deepEqual(store.read(), store.saved, 'removed');
        assert.ok((await store.page()).body.problem.includes(`is not there any more. ${LAST}.`));
        put(store);
        store.read();
        const letGo = hold(t, store);
        assert.deepEqual(store.read(), store.saved, 'held by another program');
        const { problem, held } = (await store.page()).body;
        letGo();
        assert.equal(held, true);
        assert.ok(problem.includes(`could not be opened just now. ${LAST} until it opens again.`), problem);
        assert.deepEqual(copies(), [], 'reading makes no copy');
    });

    test(`${store.name}: after a restart with a broken file the built in settings are used, and the page says so`, async (t) => {
        for (const [kind, text] of Object.entries(KINDS)) {
            clear();
            put(store, text ?? '{"cut": ');
            assert.deepEqual(store.read(), store.builtIn, kind);
            const { problem } = (await store.page()).body;
            assert.match(problem, /could not be read: it is cut off or damaged\. The (built in .* (is|are) in use|server only has the built in archive settings)\./);
            assert.ok(!problem.includes('read last'), problem);
        }
        clear();
        put(store);
        const letGo = hold(t, store);
        assert.deepEqual(store.read(), store.builtIn, 'held');
        assert.match((await store.page()).body.problem, /The (built in .* (is|are) in use|server only has the built in archive settings) until it opens again\./);
        letGo();
        assert.deepEqual(store.read(), store.saved, 'read as soon as it opens');
    });

    test(`${store.name}: a broken file that somebody deletes is missed, also when this server never had a good one`, async (t) => {
        for (const broken of ['damaged', 'held']) {
            clear();
            put(store, broken === 'held' ? store.ours : '{"cut');
            const letGo = broken === 'held' ? hold(t, store) : () => {};
            store.read();
            letGo();
            fs.rmSync(at(store.name));
            for (let i = 0; i < 2; i++) {
                assert.deepEqual(store.read(), store.builtIn);
                assert.match((await store.page()).body.problem, /is not there any more\. The .*built in .* (Save|Choose) .* to make a new file\.$/, broken);
            }
            if (store === VISITORS) assert.ok(archive.forRun().problem);
        }
        clear();
        store.read();
        assert.deepEqual([store.read(), (await store.page()).body.problem], [store.builtIn, null], 'a new kiosk');
    });

    test(`${store.name}: a save over a held file is refused with the reason, and one over a damaged file keeps a copy`, async (t) => {
        clear();
        put(store);
        store.read();
        const old = fs.readFileSync(at(store.name));
        const letGo = hold(t, store);
        const refused = await store.put();
        letGo();
        assert.equal(refused.status, 500);
        assert.match(refused.body.error, /^The .* file could not be saved, because another program has it open\. Try again in a minute\.$/);
        assert.deepEqual(fs.readFileSync(at(store.name)), old);
        put(store, '{"cut');
        assert.equal((await store.put()).status, 200);
        assert.equal(copies().length, 1);
        assert.equal(fs.readFileSync(at(copies()[0]), 'utf8'), '{"cut');
        assert.equal((await store.page()).body.problem, null, 'the new file is good');
        put(store, '{"cut again');
        const after = store.read();
        assert.notDeepEqual(after, store.saved);
        assert.notDeepEqual(after, store.builtIn, 'what was saved last, also when nothing read the file in between');
    });
}

test('a file that breaks before anything used it still has settings to go on with: it is read when the server starts', () => {
    const code = `const fs = require('fs'); const [, backend, dir, then] = process.argv;
        Object.assign(require(backend + '/core/paths'), { dataFile: (name) => dir + '/' + name, DATA: dir });
        console.error = console.warn = () => {};
        require(backend + '/core/settingsFile').problems(); // System Health looked first, before the rules of each file are known
        const readers = { 'parametersConfig.json': ['/features/parameters/store', (m) => { const p = m.readParametersConfig(); return p.featureFlags.photoUploadEnabled === 'false' ? 'a word' : p.validationRules.nameMaxLength; }], 'visitor-archive-settings.json': ['/features/archive/visitorSettings', (m) => { const s = m.read(); return typeof s.includePhotos === 'boolean' ? s.feedback.keep.amount : 'a word'; }],
            'aiops-settings.json': ['/features/aiops/settings', (m) => m.read().retentionDays], 'sign-in-settings.json': ['/core/idleSignOut', (m) => m.read().idleMinutes] };
        const out = {};
        for (const [name, [file, show]] of Object.entries(readers)) {
            const loaded = require(backend + file);
            if (then === 'cut') fs.writeFileSync(dir + '/' + name, '{"cut'); else fs.rmSync(dir + '/' + name);
            out[name] = show(loaded);
            if (then === 'deleted') out[name] = require(backend + '/core/settingsFile').open(name).state();
        }
        process.stdout.write(JSON.stringify(out)); process.reallyExit(0);`;
    const start = (then = 'cut') => JSON.parse(spawnSync(process.execPath, ['-e', code, BACKEND, DIR, then], { encoding: 'utf8', env: { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'dp_kiosk_db_citest' } }).stdout);
    clear();
    for (const store of STORES) put(store);
    assert.deepEqual(Object.values(start()), [40, 36, 77, 5]);
    // a word in every place where a switch belongs: the server starts, and the rest of the file counts
    const words = (value) => (typeof value === 'boolean' ? String(value) : value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, words(v)])) : value);
    for (const store of STORES) put(store, words(store.ours));
    assert.deepEqual(Object.values(start()), [40, 36, 77, 5]);
    // the file was broken when the server started and deleted before anything used it
    for (const store of STORES) put(store, '{"cut');
    assert.deepEqual(Object.values(start('deleted')), ['gone', 'gone', 'gone', 'gone']);
});

// every switch of a file: the places where these settings hold true or false
const switchesOf = (value, before = '') => Object.entries(value).flatMap(([key, part]) => (typeof part === 'boolean' ? [before + key] : part && typeof part === 'object' && !Array.isArray(part) ? switchesOf(part, `${before}${key}.`) : []));

test('a switch is on only for true and off only for false; anything else is told, and never read as on or off', () => {
    const cases = [[PARAMS, () => parameters.readParametersConfig()], [VISITORS, () => archive.read()], [DETECT, () => aiops.read()]];
    let checked = 0;
    for (const [store, read] of cases) {
        clear();
        put(store, '{"cut');
        const base = copy(read()); // the built in settings
        for (const [nr, place] of switchesOf(base).entries()) {
            const keys = place.split('.');
            const last = keys.pop();
            const holder = (value) => keys.reduce((part, key) => part[key], value);
            const builtIn = holder(base)[last];
            for (const wrong of nr ? ['true', 'false'] : ['true', 'false', 'on', '', 0, 1, null, [], {}]) {
                clear();
                const saved = copy(base);
                holder(saved)[last] = !builtIn;
                put(store, saved);
                read();
                const broken = copy(saved);
                holder(broken)[last] = wrong;
                put(store, broken);
                assert.equal(holder(read())[last], !builtIn, `${store.name} ${place} ${JSON.stringify(wrong)}: the one read last`);
                assert.equal(settingsFile.open(store.name).state(), 'wrong');
                assert.ok(settingsFile.open(store.name).trouble().includes(`has no usable value for ${place}. The kiosk goes on with the value it read last. After a restart it uses the built in one.`), settingsFile.open(store.name).trouble());
                restart();
                for (let i = 0; i < 3; i++) assert.equal(holder(read())[last], builtIn, `${store.name} ${place} ${JSON.stringify(wrong)}: the built in one after a restart`);
                assert.ok(settingsFile.open(store.name).trouble().includes(`has no usable value for ${place}. The built in value is used for it.`));
                checked++;
            }
            clear();
            for (const value of [true, false]) {
                const good = copy(base);
                holder(good)[last] = value;
                put(store, good);
                assert.equal(holder(read())[last], value);
                assert.equal(settingsFile.open(store.name).state(), 'ok');
            }
        }
    }
    assert.ok(checked > 120, `${checked} wrong values were tried`);
});

test('only the value that cannot be used is replaced: the rest of the file counts as it was saved', () => {
    clear();
    put(PARAMS, { ...PARAMS.ours, featureFlags: { ...PARAMS.ours.featureFlags, photoUploadEnabled: 'false' }, treeParameters: { treeStage: 3 } });
    const read = parameters.readParametersConfig();
    assert.deepEqual([read.featureFlags.thankYouEmailEnabled, read.validationRules.nameMaxLength, read.treeParameters.treeStage, read.featureFlags.photoUploadEnabled], [false, 40, 3, true]);
    // a number saved as text is no switch, so it counts as before
    put(PARAMS, { ...PARAMS.ours, validationRules: { nameMaxLength: '40' } });
    assert.equal(parameters.readParametersConfig().validationRules.nameMaxLength, '40');
    assert.equal(parameters.readNote().problem, null);
    // a switch that only the default file has
    put(PARAMS, { ...PARAMS.ours, treeParameters: { treeTitleBox: { showTitleBox: 'false' } } });
    parameters.readParametersConfig();
    assert.match(parameters.readNote().problem, /has no usable value for treeParameters\.treeTitleBox\.showTitleBox\./);
    // a whole group that is no group
    for (const group of [null, [], 7, 'off']) {
        put(PARAMS, { ...PARAMS.ours, featureFlags: group });
        assert.equal(parameters.readParametersConfig().featureFlags.thankYouEmailEnabled, false, 'the group read last');
        assert.match(parameters.readNote().problem, /has no usable value for featureFlags\./);
    }
    // the same for a number, a model and the mode of a fix
    const tuned = { ...DETECTION, intervalSeconds: 120, detectors: { ...DETECTION.detectors, spike: { enabled: false, sensitivity: 5 } }, advisor: { ...DETECTION.advisor, enabled: true, model: 'other:8b' }, fixes: { ...DETECTION.fixes, 'start-kiosk': 'auto' } };
    for (const broken of [{ detectors: 'off' }, { detectors: { ...tuned.detectors, spike: 'off' } }, { detectors: null }, { detectors: { ...tuned.detectors, spike: { enabled: false, sensitivity: 'high' } } }, { advisor: true }, { advisor: [] },
        { advisor: { ...tuned.advisor, model: 'no such; model' } }, { intervalSeconds: 'often' }, { fixes: { ...tuned.fixes, 'start-kiosk': 'always' } }, { fixes: 'off' }]) {
        put(DETECT, tuned);
        aiops.read();
        put(DETECT, { ...tuned, ...broken });
        assert.deepEqual(aiops.read(), tuned, JSON.stringify(broken));
        assert.match(aiops.note().problem, /has no usable value for /);
    }
    restart();
    assert.equal(parameters.readParametersConfig().validationRules.nameMaxLength, 40);
    assert.match(parameters.readNote().problem, /has no usable value for featureFlags\. The built in value is used for it\./);
    // the built in group was never saved by anybody, so none of its values is called the one read last
    put(PARAMS, { ...PARAMS.ours, featureFlags: { ...PARAMS.ours.featureFlags, photoUploadEnabled: 'false' } });
    assert.equal(parameters.readParametersConfig().featureFlags.photoUploadEnabled, true);
    assert.match(parameters.readNote().problem, /has no usable value for featureFlags\.photoUploadEnabled\. The built in value is used for it\./);
    // a change to what was read never changes the built in settings
    restart();
    put(PARAMS, { ...PARAMS.ours, archiveSettings: 'off' });
    parameters.readParametersConfig().archiveSettings.autoArchiveEnabled = true;
    assert.equal(parameters.readParametersConfig().archiveSettings.autoArchiveEnabled, false);
});

test('the log and System Health name the value, never what the file holds, and say it once', () => {
    clear();
    put(VISITORS, { ...ARCHIVE, deleteAfterArchive: 'geheim', includePhotos: 'geheim', leaves: 'geheim', folder: 'geheim' });
    lines = [];
    for (let i = 0; i < 4; i++) archive.read();
    assert.deepEqual(lines, ['⚠️ visitor-archive-settings.json has no usable value for includePhotos, deleteAfterArchive, leaves and 1 more. The built in values are used for them, or the ones read last. No visitor archive starts, and no archive file is deleted for its age, before the file can be used again.']);
    const [problem, ...others] = settingsFile.problems();
    assert.deepEqual([problem.name, others], [VISITORS.name, []]);
    for (const text of [...lines, problem.text]) assert.doesNotMatch(text, /geheim|undefined|\bnull\b|[‐-―]/);
    archive.write({ ...ARCHIVE });
    assert.match(settingsFile.problems()[0].text, /was damaged\. A copy of it was kept on .* Check the settings on the Visitor Data Archive page/);
});

test('the note names up to 3 values, and how many more there are', () => {
    clear();
    const said = [];
    for (const wrong of [1, 2, 3, 4, 5]) {
        put(DETECT, { ...DETECTION, detectors: Object.fromEntries(aiops.DETECTORS.slice(0, wrong).map(({ key }) => [key, { enabled: 'x', sensitivity: 3 }])) });
        aiops.read();
        said.push(/has no usable value for (.*?)\. The/.exec(aiops.note().problem)[1]);
    }
    const [a, b, c] = aiops.DETECTORS.map(({ key }) => `detectors.${key}.enabled`);
    assert.deepEqual(said, [a, `${a} and ${b}`, `${a}, ${b} and ${c}`, `${a}, ${b}, ${c} and 1 more`, `${a}, ${b}, ${c} and 2 more`]);
});

test('0 days in the detection settings is no number of days', () => {
    for (const known of [false, true]) {
        for (const days of [0, '0', -1]) {
            clear();
            if (known) { put(DETECT); aiops.read(); }
            put(DETECT, { ...DETECTION, retentionDays: days });
            assert.equal(aiops.read().retentionDays, known ? 77 : 30);
            assert.match(aiops.note().problem, /has no usable value for retentionDays\./);
        }
    }
});

test('the note says which clean up waits, and only while it does', (t) => {
    const keeps = {
        [PARAMS.name]: [/ The clean up for "Temporary retention \(days\)" deletes no photo and no email meanwhile\. /, () => parameters.readNote().problem, { featureFlags: { photoUploadEnabled: 'false' } }],
        [DETECT.name]: [/ No health results and no old incidents are deleted meanwhile\. /, () => aiops.note().problem, null]
    };
    for (const store of [PARAMS, DETECT]) {
        const [says, note, other] = keeps[store.name];
        for (const known of [true, false]) {
            for (const [kind, breakIt] of Object.entries(COLD)) {
                clear();
                if (known) { put(store); store.read(); }
                const letGo = breakIt(store, t) || (() => {});
                store.read();
                letGo();
                assert.match(note(), says, `${store.name}, ${kind}`);
            }
            if (!other) continue;
            put(store, { ...store.ours, ...other });
            store.read();
            assert.ok(note().includes('has no usable value for featureFlags.photoUploadEnabled.'));
            assert.doesNotMatch(note(), says, 'the number of days is fine, so the clean up goes on');
        }
    }
    put(PARAMS, { ...PARAMS.ours, contentSettings: 'x' });
    PARAMS.read();
    assert.match(parameters.readNote().problem, keeps[PARAMS.name][0], 'the days are a part of what cannot be used');
});

test('a keep time that cannot be used is never read as a shorter one, and an amount never goes with another unit', () => {
    for (const keep of [{ amount: 36, unit: 'yeers' }, { amount: '3 years', unit: 'months' }, { amount: 999, unit: 'months' }, { amount: null, unit: 'years' }, { unit: 'years' }, { amount: 5 }, 'forever', null]) {
        clear();
        put(VISITORS);
        archive.read();
        put(VISITORS, { ...ARCHIVE, feedback: { enabled: true, keep } });
        assert.deepEqual(archive.read().feedback.keep, { amount: 36, unit: 'months' }, JSON.stringify(keep));
        assert.match(archive.note().problem, /has no usable value for feedback\.keep\./);
        assert.ok(archive.forRun().problem);
    }
    for (const broken of [{ feedback: undefined }, { feedback: 'off', lostFound: null }, { automatic: [] }]) {
        put(VISITORS);
        archive.read();
        put(VISITORS, { ...ARCHIVE, ...broken });
        assert.deepEqual(archive.read(), ARCHIVE, JSON.stringify(broken));
        assert.ok(archive.forRun().problem);
    }
    // a key that is gone is told too, except leaves, which the first saved files did not have
    const { keepFiles, ...gone } = ARCHIVE;
    put(VISITORS, gone);
    archive.read();
    assert.ok(archive.forRun().problem, keepFiles.unit);
    const { leaves, ...older } = ARCHIVE;
    put(VISITORS, older);
    assert.deepEqual([archive.forRun().problem, archive.read().leaves], [null, leaves]);
});

test('a time before the sign out that is no number never reads as 0, which means never', () => {
    for (const wrong of [null, '', ' ', false, true, [], [0], {}, 'never', undefined]) {
        clear();
        put(IDLE, { idleMinutes: 15 });
        idle.read();
        put(IDLE, { idleMinutes: wrong });
        assert.equal(idle.read().idleMinutes, 15, JSON.stringify(wrong));
        restart();
        assert.equal(idle.read().idleMinutes, 30, JSON.stringify(wrong));
        assert.match(settingsFile.open(IDLE.name).trouble(), /has no usable value for idleMinutes/);
    }
    for (const [good, minutes] of [[0, 0], ['20', 20], [7, 7]]) {
        put(IDLE, { idleMinutes: good });
        assert.deepEqual([idle.read().idleMinutes, settingsFile.open(IDLE.name).state()], [minutes, 'ok']);
    }
});

// what an archive run and the timer do with the settings file as it is now
const BROKEN = [
    ['damaged', () => put(VISITORS, '{"cut'), /could not be read, so no archive was started and nothing was deleted\. Check the settings on the Visitor Data Archive page and save them/],
    ['removed', () => fs.rmSync(at(VISITORS.name)), /could not be read, so no archive was started/],
    ['with a word for a switch', () => put(VISITORS, { ...ARCHIVE, deleteAfterArchive: 'false' }), /holds a value that cannot be used, so no archive was started and nothing was deleted\./],
    ['held', (t) => hold(t, VISITORS), /could not be opened just now, so no archive was started and nothing was deleted\. Try again in a minute\./]
];
const CRITERIA = { types: ['feedback'], feedbackBefore: new Date('2020-01-01'), lostFoundBefore: null, onlyResolved: false, includePhotos: true };

test('an archive started by hand is refused while its settings cannot be used, before the password and before any record is read', async (t) => {
    const body = { types: ['feedback'], feedbackBefore: '2020-01-01', password: 'made-up', deleteAfter: true };
    for (const readBefore of [true, false]) {
        for (const [kind, broken, words] of BROKEN) {
            clear();
            put(VISITORS);
            if (readBefore) archive.read();
            const letGo = broken(t);
            if (!readBefore) restart();
            asked.length = 0;
            const run = await send(archiveRoutes, 'POST', '/runs', body);
            assert.deepEqual([run.status, run.body.success], [503, false], kind);
            assert.match(run.body.error, words, kind);
            await assert.rejects(runner.startRun({ trigger: 'manual', criteria: CRITERIA, deleteAfter: true, folder: DIR }), (error) => error.status === 503 && words.test(error.message));
            assert.deepEqual([asked, runner.isBusy()], [[], false], `${kind}: no question to the database, and the next run is free to start`);
            if (letGo) letGo();
        }
    }
    clear();
    put(VISITORS);
    await assert.rejects(runner.startRun({ trigger: 'manual', criteria: CRITERIA, deleteAfter: true, folder: DIR }), { status: 400 }, 'with a good file the run goes on to look for records');
    assert.ok(asked.length > 0);
    assert.equal((await send(archiveRoutes, 'POST', '/runs', body)).status, 403, 'and the page is asked for the password');
});

test('the timer archives nothing and deletes no old archive file while the settings cannot be used, and goes on after that', async (t) => {
    const due = { ...copy(archive.DEFAULTS), keepFiles: { amount: 1, unit: 'months' }, automatic: { ...archive.DEFAULTS.automatic, enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' } };
    const did = [];
    t.mock.method(runner, 'ensureRecovered', async () => {});
    t.mock.method(runner, 'expireFiles', async (keep) => { did.push(`expire ${keep.amount} ${keep.unit}`); });
    t.mock.method(runner, 'preview', async () => { did.push('preview'); return { counts: { feedback: 1, lostFound: 0, visitors: 1 } }; });
    t.mock.method(runner, 'startRun', async () => { did.push('run'); });
    for (const readBefore of [true, false]) {
        for (const [kind, broken] of BROKEN) {
            clear();
            put(VISITORS, due);
            if (readBefore) archive.read();
            const letGo = broken(t);
            if (!readBefore) restart();
            did.length = 0;
            await scheduler.tick(new Date('2026-12-24T04:00:00.000Z'));
            assert.deepEqual([did, runner.readAutomationState().lastAutomaticResult], [[], undefined], kind);
            if (letGo) letGo();
            put(VISITORS, due);
            await scheduler.tick(new Date('2026-12-24T04:00:00.000Z'));
            assert.deepEqual(did, ['expire 1 months', 'preview', 'run'], `${kind}: the next tick after it`);
        }
    }
});

test('no health result and no old incident is deleted while the saved number of days cannot be read', async (t) => {
    const { createRecorder } = require('../../backend/features/aiops/healthRecorder');
    const { createRunner } = require('../../backend/features/aiops/engine');
    const HOUR = 60 * 60 * 1000;
    let clock = Date.parse('2026-12-24T04:00:00.000Z');
    const deleted = [];
    const recorder = createRecorder({
        checks: () => ({ runAll: async () => ({ checkedAt: new Date(clock).toISOString(), checks: [] }), checkEmail: async () => ({ key: 'email', status: 'ok' }), checkDatabase: async () => ({ key: 'database', status: 'ok' }) }),
        db: () => ({ run(sql, params, done) { if (sql.startsWith('DELETE')) deleted.push(['health', ...params]); done(null); } }), now: () => clock, getSettings: () => aiops.read()
    });
    const store = require('../../backend/features/aiops/incidents').memoryStore();
    store.prune = async (before) => { deleted.push(['incidents', Math.round((clock - before) / (24 * HOUR))]); };
    const runner = createRunner({
        db: () => ({ all: (sql, params, done) => done(null, []) }), store: () => store, now: () => new Date(clock), audit: () => {}, files: () => [at('events.jsonl')],
        recorder: () => ({ start() {}, runs: () => [], latest: () => null, getStatus: () => ({}) }), hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
        control: () => ({ readModeConfig: () => ({ mode: 'manual' }), readSchedulesConfig: () => ({ schedules: [] }) }), tabletNames: () => ({ all: () => ({}) }), pathCheck: null, history: null,
        restarts: () => require('../../backend/features/aiops/starterRestarts').createRestarts({ file: at('restarts.json') }),
        putBacks: () => require('../../backend/features/aiops/updatePutBacks').createPutBacks({ file: at('putbacks.json') }), outage: () => require('../../backend/features/aiops/outage').createOutage({ file: at('outage.json') })
    });
    const hourLater = async () => { clock += HOUR; deleted.length = 0; await recorder.runNow(); await runner.runNow(); return [...deleted]; };
    const saved = { ...DETECTION, retentionDays: 300, keepIncidentsDays: 365 };
    for (const [kind, broken] of [['damaged', () => put(DETECT, '{"cut')], ['a word for the days', () => put(DETECT, { ...saved, retentionDays: 'all', keepIncidentsDays: 'all' })],
        ['no days', () => put(DETECT, { ...saved, retentionDays: 0, keepIncidentsDays: -1 })], ['held', () => hold(t, DETECT)]]) {
        clear();
        put(DETECT, saved);
        assert.deepEqual(await hourLater(), [['health', 300], ['incidents', 365]], 'a good file');
        restart();
        const letGo = broken();
        assert.deepEqual(await hourLater(), [], kind);
        if (letGo) letGo();
        put(DETECT, saved);
        clock -= HOUR - 60000; // the next round, and not only an hour later
        assert.deepEqual(await hourLater(), [['health', 300], ['incidents', 365]], `${kind}: after it`);
    }
});

test('a switch on the AI Settings page never writes detection settings that nobody saved', async (t) => {
    const press = (changes) => send(adminRoutes, 'PUT', '/ai-settings', changes);
    const OWN = 'ai-settings.json';
    for (const own of [{ all: true, reportModels: false, pledgeCheck: true, translate: false }, null]) {
        for (const [kind, breakIt] of Object.entries(COLD)) {
            clear();
            if (own) fs.writeFileSync(at(OWN), JSON.stringify(own, null, 2));
            const letGo = breakIt(DETECT, t) || (() => {});
            const detection = () => (kind === 'held' ? null : bytesOf(DETECT.name)); // compared after it is let go
            const before = [bytesOf(OWN), detection()];
            const same = () => assert.deepEqual([bytesOf(OWN), detection()], before, kind);
            assert.equal(aiSettings.on('pledgeCheck'), Boolean(own), 'a pledge of a visitor asks this');
            same();
            const { status, body } = await press({ incidentAdvisor: true });
            assert.deepEqual([status, body.changed, body.settings.incidentAdvisor], [500, [], false], kind);
            assert.match(body.error, /^Could not save the AI settings, so nothing was changed\. The detection settings file \(aiops-settings\.json\) .*Saving only this change would also save built in values that nobody chose\. /);
            assert.match(body.error, kind === 'held' ? /Try again in a minute\.$/ : /Open Detection settings on Maintenance & Diagnostics, check every setting and save there first\.$/);
            same();
            const off = await press({ all: false });
            assert.deepEqual([off.status, Object.values(off.body.effective).some(Boolean)], [200, false], 'all AI off always works');
            assert.equal(detection(), before[1]);
            letGo();
            aiops.read();
            if (kind === 'held') assert.deepEqual(aiops.read(), DETECTION);
            else assert.ok(aiops.note().problem, 'the note stays, so nothing old is deleted');
            // saved on its own page, the file is good again
            assert.equal((await send(aiopsRoutes, 'PUT', '/settings', DETECTION)).status, 200);
            assert.equal((await press({ incidentAdvisor: true })).status, 200);
            assert.deepEqual(aiops.read(), { ...DETECTION, advisor: { ...DETECTION.advisor, enabled: true } });
        }
    }
    // a running server knows what the centre saved
    clear();
    put(DETECT);
    aiops.read();
    put(DETECT, '{"cut');
    assert.equal((await press({ incidentAdvisor: true })).status, 200);
    assert.deepEqual(aiops.read(), { ...DETECTION, advisor: { ...DETECTION.advisor, enabled: true } });
});

test('a save of only some kiosk settings never writes others that nobody saved', async (t) => {
    const parts = [['PUT', '/parameters', { layoutSettings: { wallItems: [] } }], ['PUT', '/parameters/layoutSettings', { landingTextScale: 1 }], ['PUT', '/parameters/treeParameters', { treeDisplayMode: '3d' }],
        ['POST', '/parameters/tree-background/select', { filename: 'a.png' }], ['POST', '/parameters/leaf', {}], ['DELETE', '/parameters/tree3d-music/a.mp3', {}]];
    for (const [kind, breakIt] of Object.entries(COLD)) {
        clear();
        const letGo = breakIt(PARAMS, t) || (() => {});
        const before = kind === 'held' ? null : bytesOf(PARAMS.name);
        for (const [method, url, body] of parts) {
            const answer = await send(adminRoutes, method, url, body);
            assert.equal(answer.status, 409, `${kind}: ${method} ${url}`);
            assert.match(answer.body.error, /^Nothing was saved\. The kiosk settings file \(parametersConfig\.json\) .*Saving only this change would also save built in values that nobody chose\. /);
            assert.match(answer.body.error, kind === 'held' ? /Try again in a minute\.$/ : /Open Kiosk Settings, check every setting and save there first\.$/);
        }
        assert.equal(kind === 'held' ? null : bytesOf(PARAMS.name), before, kind);
        assert.equal((await send(adminRoutes, 'POST', '/parameters/tree-style-capture', {})).status, 400, 'a picture is no setting');
        letGo();
        if (kind === 'held') continue;
        // the Kiosk Settings page sends every group it shows
        const { parameters: shown } = (await PARAMS.page()).body;
        assert.equal((await send(adminRoutes, 'PUT', '/parameters/layoutSettings', shown)).status, 409, 'an address that saves one group');
        assert.equal((await send(adminRoutes, 'PUT', '/parameters', shown)).status, 200, kind);
        assert.equal((await PARAMS.page()).body.problem, null);
        assert.equal((await send(adminRoutes, 'PUT', '/parameters/layoutSettings', { landingTextScale: 1 })).status, 200);
    }
    const form = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/parameters.js'), 'utf8').replace(/\r\n/g, '\n').split('function collectParameterForm() {')[1].split('\n}\n')[0];
    const groups = [...form.matchAll(/^ {8}(\w+): /gm)].map((found) => found[1]);
    assert.deepEqual([...parameters.KIOSK_SETTINGS_PAGE].sort(), groups.sort());
    // a running server knows what the centre saved
    clear();
    put(PARAMS);
    PARAMS.read();
    put(PARAMS, '{"cut');
    assert.equal((await send(adminRoutes, 'PUT', '/parameters', { layoutSettings: { landingTextScale: 1.5 } })).status, 200);
    assert.deepEqual([PARAMS.read(), parameters.readParametersConfig().layoutSettings.landingTextScale], [PARAMS.saved, 1.5]);
    // and a visitor or an ordinary admin learns nothing about the file
    restart();
    put(PARAMS, '{"cut');
    session.user.role = 'admin';
    const { status, body } = await send(adminRoutes, 'PUT', '/parameters', { layoutSettings: {} });
    session.user.role = 'system_admin';
    assert.deepEqual([status, body], [403, { error: 'Admin access required' }]);
});

test('the Maintenance page never plans with archive settings that nobody saved', async () => {
    const maintenance = require('../../backend/features/maintenance/routes');
    const checks = async () => (await send(maintenance, 'GET', '/windows')).body.windows;
    clear();
    put(VISITORS);
    assert.match(JSON.stringify(await checks()), /"archive":"off"/);
    put(VISITORS, '{"cut');
    const planned = JSON.stringify(await checks());
    assert.match(planned, /"archive":"unknown"/);
    assert.doesNotMatch(planned, /"archive":"off"/);
    const read = [];
    const room = require('../../backend/features/maintenance/archiveRoom').reader({ runPreview: async () => { read.push('preview'); return null; }, diskNow: async () => null, uploads: async () => null, busy: () => false });
    assert.equal(await room(), null);
    assert.deepEqual(read, []);
});

test('a file that was held keeps its settings through a save, without a copy; one that was changed meanwhile is never saved over unseen', async (t) => {
    clear();
    put(DETECT);
    aiops.read();
    const letGo = hold(t, DETECT);
    const shown = aiops.read();
    letGo();
    aiops.write({ ...shown, retentionDays: 78 });
    assert.deepEqual([aiops.read(), copies()], [{ ...DETECTION, retentionDays: 78 }, []]);
    // somebody puts another good file there while the page shows the settings read last
    put(DETECT, '{"cut');
    const older = aiops.read();
    put(DETECT, { ...DETECTION, retentionDays: 200 });
    assert.throws(() => aiops.write({ ...older, quietHours: true }), { forStaff: 'The detection settings file can be read again only now, so nothing was saved over it. Load the page again and check the settings, then save.' });
    assert.equal(aiops.read().retentionDays, 200);
    aiops.write({ ...older, quietHours: true });
    assert.equal(copies().filter((name) => name.includes('.good-')).length, 1, 'a page opened before that can still be saved, so the file it replaces is kept');
    assert.match(settingsFile.problems()[0].text, /could not be read for a while, so a page may have shown other settings\./);
});

test('after a restart with a held file, a save from the page of that moment is refused although one value of the file is wrong', (t) => {
    clear();
    put(DETECT, { ...DETECTION, enabled: 'false' });
    const letGo = hold(t, DETECT);
    const shown = aiops.read();
    assert.equal(shown.retentionDays, 30, 'the built in ones');
    letGo();
    assert.throws(() => aiops.write(shown), /can be read again only now/);
    assert.equal(aiops.read().retentionDays, 77);
    aiops.write(aiops.read());
    assert.equal(copies().filter((name) => name.includes('.damaged-')).length, 1, 'the file with the wrong value is kept');
    // somebody puts the wrong value right by hand while the page shows the built in one
    put(DETECT, { ...DETECTION, enabled: 'false' });
    restart();
    const before = aiops.read();
    put(DETECT, { ...DETECTION, retentionDays: 200 });
    assert.throws(() => aiops.write(before), /can be read again only now/);
    aiops.write(DETECTION);
    assert.deepEqual([aiops.read(), settingsFile.open(DETECT.name).state()], [DETECTION, 'ok']);
});

test('a save never makes a file the next read cannot use', async () => {
    clear();
    put(PARAMS);
    const old = fs.readFileSync(at(PARAMS.name));
    for (const url of ['/parameters/featureFlags', '/parameters']) {
        const flags = { thankYouEmailEnabled: 'false' };
        const { status, body } = await send(adminRoutes, 'PUT', url, url.endsWith('Flags') ? flags : { featureFlags: flags });
        assert.deepEqual([status, body.error], [500, 'The kiosk settings file could not be saved, because featureFlags.thankYouEmailEnabled would have no usable value.']);
    }
    assert.deepEqual([fs.readFileSync(at(PARAMS.name)), copies()], [old, []]);
});

test('a save that is taken back also takes back what the server goes on with', () => {
    clear();
    put(IDLE);
    idle.read();
    const undo = settingsFile.open(IDLE.name).save({ idleMinutes: 60 });
    undo();
    put(IDLE, '{"cut');
    assert.equal(idle.read().idleMinutes, 5);
    // the same for the settings a page may still show: a file that was put there meanwhile is copied before they are saved
    settingsFile.open(IDLE.name).save({ idleMinutes: 60 })();
    put(IDLE, { idleMinutes: 45 });
    idle.write({ idleMinutes: 10 });
    assert.deepEqual(copies().map((name) => fs.readFileSync(at(name), 'utf8')), ['{"idleMinutes":45}']);
    // a value that was only the built in one is that again after the save is taken back, and a saved one is not
    clear();
    const flags = (photoUploadEnabled) => ({ ...PARAMS.ours, featureFlags: { ...PARAMS.ours.featureFlags, photoUploadEnabled } });
    const now = () => [parameters.readParametersConfig().featureFlags.photoUploadEnabled, /The built in value is used for it/.test(parameters.readNote().problem)];
    put(PARAMS, flags('false'));
    assert.deepEqual(now(), [true, true]);
    settingsFile.open(PARAMS.name).save(flags(false))();
    assert.deepEqual(now(), [true, true]);
    settingsFile.open(PARAMS.name).save(flags(false));
    put(PARAMS, flags('false'));
    assert.deepEqual(now(), [false, false]);
});

test('a detection save that cannot also reset what was learned saves nothing', async (t) => {
    clear();
    put(DETECT);
    const learning = require('../../backend/features/aiops/learning');
    t.mock.method(learning, 'resetFor', () => { throw new Error('made up'); });
    const level5 = () => send(aiopsRoutes, 'PUT', '/settings', { ...aiops.read(), detectors: { spike: { sensitivity: 5 } } });
    const level = () => aiops.read().detectors.spike.sensitivity;
    assert.deepEqual([(await level5()).status, level(), bytesOf(DETECT.name)], [500, 3, JSON.stringify(DETECT.ours)]);
    // a file the server cannot go by is put back as it was, and not replaced by the settings in use
    for (const kind of ['cut off', 'one wrong value', 'deleted']) {
        clear();
        COLD[kind](DETECT);
        const before = bytesOf(DETECT.name);
        const { status, body } = await level5();
        assert.deepEqual([status, body.error, bytesOf(DETECT.name), copies(), level()], [500, 'Could not save the settings', before, [], 3], kind);
        assert.ok(aiops.note().problem, 'the note stays, so nothing old is deleted');
    }
    // the save cannot be taken back either: the answer says what the file holds now, and the kiosk goes by it
    clear();
    put(DETECT);
    aiops.read();
    const applied = t.mock.method(engine, 'applySettings', () => {});
    let stuck;
    learning.resetFor.mock.mockImplementation(() => {
        stuck = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY', syscall: 'rename' }); });
        throw new Error('made up');
    });
    asked.length = 0;
    const { status, body } = await level5();
    stuck.mock.restore();
    assert.deepEqual([status, body.error], [500, 'The detection settings file could not be put back to the one from before, because another program has it open. Try again in a minute. The new settings stay saved. The detectors you changed are still tuned by your earlier answers.']);
    assert.deepEqual([JSON.parse(bytesOf(DETECT.name)).detectors.spike.sensitivity, level(), applied.mock.calls.length, asked.filter((sql) => /audit_logs/.test(sql)).length > 0], [5, 5, 1, true]);
});

test('no thank you email goes out from a kiosk that switched them off, also while its settings file is damaged', async () => {
    const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');
    const signOff = async (flags, breakIt) => {
        const kiosk = create();
        const file = path.join(kiosk.folder, 'data', 'parametersConfig.json');
        const store = require('../../backend/features/parameters/store');
        store.updateCategory('featureFlags', flags);
        store.readParametersConfig = store.readPublicParametersConfig; // the real reader again: the helper hands out one fixed copy
        if (breakIt) fs.writeFileSync(file, '{"cut');
        const [preset] = kiosk.config.contentSettings.pledgePresets;
        const userData = { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
        const { status } = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
        await settle();
        kiosk.remove();
        return [status, savedFeedback(kiosk).length, kiosk.mails.length];
    };
    const off = { thankYouEmailEnabled: false, badgeEmailEnabled: false };
    assert.deepEqual(await signOff({ thankYouEmailEnabled: true }, true), [200, 1, 1], 'a kiosk that sends them still does');
    assert.deepEqual(await signOff(off, false), [200, 1, 0]);
    assert.deepEqual(await signOff(off, true), [200, 1, 0]);
});

// The page code itself: the functions of these files with a stand-in for the page, against the real routes
function openPage() {
    const js = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8').replace(/\r\n/g, '\n');
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    const elements = {};
    const element = () => ({ value: '', textContent: '', hidden: true, checked: false, disabled: false, dataset: {}, options: [], classList: { add() {}, remove() {}, toggle() {} }, add() {}, focus() {}, contains: () => false, setAttribute() {}, querySelectorAll: () => [] });
    const seen = { sent: [], windows: [], toasts: [], said: '' };
    const routers = { '/api/admin/sign-in-settings': idle.router, '/api/admin/aiops': aiopsRoutes, '/api/admin/visitor-archive': archiveRoutes, '/api/admin/hardware': hardwareRoutes };
    const page = vm.createContext({
        console: { error() {}, warn() {}, log() {}, debug() {} }, uiAlert: async (options) => { seen.windows.push(options.title); seen.said = options.message; }, showNotification: (text) => seen.toasts.push(text),
        sessionStorage: { getItem: () => 'system_admin' }, Option: function () {},
        document: { getElementById: (id) => (html.includes(`id="${id}"`) ? (elements[id] ??= element()) : null), querySelectorAll: () => [] },
        fetch: async (url, options = {}) => {
            if (options.method === 'PUT') seen.sent.push(url);
            const [mount, router] = Object.entries(routers).find(([start]) => url.startsWith(start));
            const { status, body } = await send(router, options.method || 'GET', url.slice(mount.length) || '/', options.body ? JSON.parse(options.body) : {});
            return { ok: status < 400, status, json: async () => body };
        }
    });
    const parts = (file, ...names) => names.map((name) => new RegExp(`^(?:async )?(?:function ${name}\\([\\s\\S]*?\\n\\}|const ${name} = [\\s\\S]*?;)$`, 'm').exec(js(file))[0]).join('\n');
    vm.runInContext(parts('uiKit.js', 'uiFileProblem', 'UI_FILE_HELD', 'uiFileIsBack'), page);
    return { elements, seen, parts, run: (code) => vm.runInContext(code, page) };
}
const noteOf = (elements, id) => (elements[id].hidden ? null : elements[id].textContent);

test('User Management tells that the sign in file is broken, and a time chosen from other settings is not saved over the real one', async (t) => {
    const { elements, seen, parts, run } = openPage();
    run(`let adminIdleMs = 0; ${parts('core.js', 'adminIdleWords', 'loadIdleSignOutCard', 'showIdleProblem', 'saveIdleSignOut')}`);
    clear();
    put(IDLE);
    await run('loadIdleSignOutCard()');
    assert.deepEqual([noteOf(elements, 'idle-problem'), elements['idle-minutes'].value, elements['idle-again'].hidden], [null, '5', true]);
    restart();
    put(IDLE, '{"cut');
    await run('loadIdleSignOutCard()');
    assert.match(noteOf(elements, 'idle-problem'), /^The sign in settings file \(sign-in-settings\.json\) could not be read: it is cut off or damaged\. The built in time before an admin is signed out is in use\./);
    assert.equal(elements['idle-minutes'].value, '30');
    put(IDLE);
    elements['idle-minutes'].value = '60';
    await run('saveIdleSignOut()');
    assert.deepEqual([seen.sent, elements['idle-minutes'].value, noteOf(elements, 'idle-problem'), idle.read().idleMinutes], [[], '5', null, 5]);
    put(IDLE, '{"cut');
    await run('loadIdleSignOutCard()');
    elements['idle-minutes'].value = '60';
    await run('saveIdleSignOut()');
    assert.deepEqual([seen.sent.length, noteOf(elements, 'idle-problem'), idle.read().idleMinutes], [1, null, 60], 'a save over a damaged file works and takes the note away');
    // the time shown is right, so there is nothing to choose: the button saves it again
    put(IDLE, '{"cut');
    await run('loadIdleSignOutCard()');
    assert.deepEqual([elements['idle-minutes'].value, elements['idle-again'].hidden], ['60', false]);
    await run('saveIdleSignOut()');
    assert.deepEqual([seen.sent.length, elements['idle-again'].hidden, noteOf(elements, 'idle-problem'), fs.readFileSync(at(IDLE.name), 'utf8')], [2, true, null, JSON.stringify({ idleMinutes: 60 }, null, 2)]);
    const letGo = hold(t, IDLE);
    await run('loadIdleSignOutCard()');
    letGo();
    assert.deepEqual([elements['idle-problem'].hidden, elements['idle-again'].hidden], [false, true], 'a held file cannot be saved');
});

const OTHER_PROBLEM = 'Nothing was saved. The settings file has another problem now. Read the note, check the settings and your change, then save again.';
test('the detection settings tell that their file is broken, and never save other settings over the real ones', async (t) => {
    const { elements, seen, parts, run } = openPage();
    run(`let incidentsSettingsBusy = false; let incidentsSettingsData = null; let incidentsDrawerDirty = false; let incidentsDrawerSnapshot = ''; let said = ''; let form = null; const INCIDENT_ADVANCED = [], INCIDENT_TEXTS = [];
        function incidentsIsAdmin() { return true; } async function incidentsLoadAiAll() {} function renderIncidentFixes() {} function renderIncidentDetectors() {} function incidentsSelectValue() {} function incidentDuration() {} function escapeHtmlSafe(x) { return x; }
        function readIncidentSettings() { return form; } function incidentsApplyFixesState() {} function incidentsAdvancedTexts() {} function incidentsAiState() {} function renderIncidentTestBox() {} async function fillIncidentAdvisorModels() {}
        function incidentsSettingsStatus(text) { said = text; } function incidentsSavedText() { return 'Saved'; } async function incidentsConfirmRisk() { return true; } function incidentsFieldControl() { return null; } function loadIncidents() {}
        async function incidentsFetch(url, options) { const response = await fetch(url, options); const data = await response.json(); if (!response.ok) throw new Error(data.error); return data; }
        ${parts('incidents.js', 'incidentsSaveButtonState', 'fillIncidentSettings', 'saveIncidentSettings')}`);
    const open = async () => { await run('fillIncidentSettings()'); run('form = JSON.parse(JSON.stringify(incidentsSettingsData.settings))'); };
    clear();
    put(DETECT);
    await open();
    assert.deepEqual([noteOf(elements, 'incidents-problem'), elements['incidents-settings-save'].disabled], [null, true], 'nothing to save');
    restart();
    put(DETECT, '{"cut');
    await open();
    assert.match(noteOf(elements, 'incidents-problem'), /^The detection settings file \(aiops-settings\.json\) could not be read: it is cut off or damaged\. The built in detection settings are in use\./);
    put(DETECT);
    await run('saveIncidentSettings()');
    assert.deepEqual([seen.sent, seen.windows, run('said'), noteOf(elements, 'incidents-problem')], [[], ['Nothing was saved'], 'Nothing was saved. This page now shows the saved settings, so make your change again.', null]);
    assert.deepEqual(aiops.read(), DETECTION);
    put(DETECT, '{"cut');
    await open();
    assert.equal(elements['incidents-settings-save'].disabled, false, 'nothing was changed, but only a save makes the file good again');
    await run('saveIncidentSettings()');
    assert.deepEqual([seen.sent.length, run('said'), noteOf(elements, 'incidents-problem'), elements['incidents-settings-save'].disabled], [1, 'Saved', null, true]);
    // the file can be read again but for one value: the page still holds the built in settings, so the first save sends nothing
    restart();
    put(DETECT, '{"cut');
    await open();
    put(DETECT, { ...DETECTION, enabled: 'false' });
    await run('saveIncidentSettings()');
    assert.deepEqual([seen.sent.length, run('incidentsSettingsData.settings.retentionDays')], [1, 77]);
    assert.equal(run('said'), OTHER_PROBLEM, 'one value is still the built in one, so these are not simply the saved settings');
    assert.ok(OTHER_PROBLEM.endsWith(` saved. ${seen.said}`), seen.said);
    assert.match(noteOf(elements, 'incidents-problem'), /has no usable value for enabled\./);
    run('form = JSON.parse(JSON.stringify(incidentsSettingsData.settings))');
    await run('saveIncidentSettings()');
    assert.deepEqual([seen.sent.length, aiops.read(), noteOf(elements, 'incidents-problem')], [2, { ...DETECTION, enabled: true }, null]);
    const letGo = hold(t, DETECT);
    await open();
    letGo();
    assert.deepEqual([elements['incidents-problem'].hidden, elements['incidents-settings-save'].disabled], [false, true], 'a held file cannot be saved');
    // it opens again and turns out to be damaged
    restart();
    put(DETECT, '{"cut');
    await run('saveIncidentSettings()');
    assert.deepEqual([seen.sent.length, run('said'), run('incidentsSettingsData.settings.retentionDays')], [2, OTHER_PROBLEM, 30]);
});

test('the Visitor Data Archive page tells that its file is broken, and never saves other settings over the real ones', async (t) => {
    const { elements, seen, parts, run } = openPage();
    run(`let vaData = null; let vaSaveConfirm = null; let vaFilledJson = ''; let vaFormSnapshot = ''; let form = null; let dirty = false; let vaFocused = '';
        function vaIsDirty() { return dirty; } function vaClearErrors() {} function vaPeriodText() { throw new Error('the cards need the whole page'); } function vaReadForm() { return { settings: form }; } async function vaConfirmRisk() { return true; }
        function vaFillForm(s) { form = JSON.parse(JSON.stringify(s)); vaFilledJson = JSON.stringify(s); vaFormSnapshot = 'filled'; dirty = false; vaUpdateDirty(); }
        function vaAnnounce() {} function vaRenderNextRun() {} function vaRenderExpiring() {} function vaEndConfirm() {} function vaRenderFormMeta() {} function vaSetText(id, text) { document.getElementById(id).textContent = text; }
        async function vaRequest(url, method, body) { const response = await fetch(url, { method, body: body && JSON.stringify(body) }); const data = await response.json(); if (!response.ok) throw new Error(data.error); return data; }
        async function vaLoad() { vaData = await vaRequest('/api/admin/visitor-archive/overview'); try { vaRenderSummary(); } catch { /* only the note is looked at */ } vaSyncForm(); }
        async function vaPutSettings(settings) { const data = await vaRequest('/api/admin/visitor-archive/settings', 'PUT', settings); vaData.settings = data.settings; vaFillForm(data.settings); await vaLoad(); }
        ${parts('visitorArchive.js', 'vaFileNote', 'vaFileNeedsSave', 'vaRenderSummary', 'vaSyncForm', 'vaUpdateDirty', 'vaSaveSettings', 'vaDiscardSettings')}`);
    const type = () => run('dirty = true; form.includePhotos = true');
    clear();
    put(VISITORS);
    await run('vaLoad()');
    assert.deepEqual([noteOf(elements, 'va-problem'), elements['va-savebar'].hidden], [null, true]);
    await run('vaSaveSettings()');
    assert.deepEqual(seen.sent, [], 'nothing was changed');
    // the page is opened while nobody knows the settings, something is changed, and the file is good again before the save
    // (or good but for one value)
    for (const [pollFirst, good] of [[false, true], [true, true], [false, false], [true, false]]) {
        run("vaFormSnapshot = ''; dirty = false");
        restart();
        put(VISITORS, '{"cut');
        await run('vaLoad()');
        assert.match(noteOf(elements, 'va-problem'), /could not be read: it is cut off or damaged\. The server only has the built in archive settings\. No visitor archive starts, and no archive file is deleted for its age, before the file can be used again\./);
        assert.equal(run('form.feedback.keep.amount'), 12);
        type();
        put(VISITORS, good ? ARCHIVE : { ...ARCHIVE, deleteAfterArchive: 'false' });
        seen.toasts.length = 0;
        if (pollFirst) await run('vaLoad()');
        else await run('vaSaveSettings()');
        assert.deepEqual([seen.sent, elements['va-problem'].hidden, run('form.feedback.keep.amount'), run('dirty')], [[], good, 36, false], 'the form holds the real settings now');
        if (!good) {
            assert.deepEqual([...seen.toasts], ['The server has other archive settings now. Read the note, check the settings, then make your change again.', ...(pollFirst ? [] : [OTHER_PROBLEM])]);
            continue;
        }
        assert.match(seen.toasts[0], /This page now shows the saved settings, so make your change again\./);
        assert.equal(elements['va-savebar'].hidden, true);
        assert.deepEqual(archive.read(), ARCHIVE);
    }
    // a running server knew the real settings: the change stays in the form until a save finds the file good again
    clear();
    put(VISITORS);
    run("vaFormSnapshot = ''; dirty = false");
    await run('vaLoad()');
    put(VISITORS, '{"cut');
    await run('vaLoad()');
    assert.match(noteOf(elements, 'va-problem'), /goes on with the settings it read last/);
    type();
    put(VISITORS);
    await run('vaLoad()');
    assert.deepEqual([noteOf(elements, 'va-problem'), run('dirty')], [null, true], 'the same settings: the change stays');
    put(VISITORS, { ...ARCHIVE, folder: 'D:\\\\Other' });
    await run('vaLoad()');
    assert.equal(run('dirty'), true, 'another admin saved, without any trouble: the change stays, as always');
    put(VISITORS, '{"cut');
    await run('vaLoad()');
    put(VISITORS);
    await run('vaSaveSettings()');
    assert.deepEqual([seen.sent, run('dirty'), run('form.includePhotos')], [[], false, false]);
    type();
    await run('vaSaveSettings()');
    assert.deepEqual([seen.sent.length, archive.read()], [1, { ...ARCHIVE, includePhotos: true }]);
    put(VISITORS, '{"cut');
    await run('vaLoad()');
    type();
    await run('vaSaveSettings()');
    assert.deepEqual([seen.sent.length, noteOf(elements, 'va-problem'), archive.forRun().problem], [2, null, null], 'a save over a damaged file works, and archives can run again');
    // the server starts again and finds the file broken: the form was filled before, so it still has the saved settings
    const saveBar = () => ['va-savebar', 'va-discard-btn'].map((id) => !elements[id].hidden);
    const shown = () => [run('form.feedback.keep.amount'), run('form.includePhotos'), run('dirty')];
    for (const changed of [true, false]) {
        clear();
        put(VISITORS);
        run("vaFormSnapshot = ''; dirty = false");
        await run('vaLoad()');
        if (changed) type();
        seen.toasts.length = seen.sent.length = 0;
        restart();
        put(VISITORS, '{"cut');
        for (let poll = 0; poll < 3; poll++) {
            await run('vaLoad()');
            assert.match(noteOf(elements, 'va-problem'), /The server only has the built in archive settings\./);
            assert.deepEqual([shown(), saveBar(), seen.toasts], [[36, changed, changed], [true, changed], []], 'neither the change nor the saved settings are lost');
        }
        if (changed) {
            elements['va-savebar'].contains = () => true;
            run("vaFocused = ''; document.getElementById('va-settings-title').focus = () => { vaFocused = 'title'; }; document.activeElement = document.getElementById('va-discard-btn')");
            run('vaDiscardSettings()');
            assert.deepEqual([shown(), saveBar(), run('vaFocused')], [[36, false, false], [true, false], 'title'], 'back to the saved settings, and not to the built in ones');
            elements['va-savebar'].contains = () => false;
            type();
        }
        await run('vaSaveSettings()');
        assert.deepEqual([seen.sent.length, archive.read(), saveBar()], [1, { ...ARCHIVE, includePhotos: changed }, [false, false]]);
    }
    // the same for a page that knew of the trouble: the first Save tells what is new, the form stays, and the next one saves it
    clear();
    put(VISITORS);
    archive.read();
    put(VISITORS, '{"cut');
    run("vaFormSnapshot = ''; dirty = false");
    await run('vaLoad()');
    type();
    restart();
    seen.toasts.length = seen.sent.length = 0;
    await run('vaSaveSettings()');
    assert.deepEqual([seen.sent, seen.toasts, shown()], [[], [OTHER_PROBLEM], [36, true, true]]);
    await run('vaSaveSettings()');
    assert.deepEqual([seen.sent.length, archive.read()], [1, { ...ARCHIVE, includePhotos: true }]);
    // the form of a running server is right, so there is nothing to change: Save is there all the same
    for (const broken of ['{"cut', { ...ARCHIVE, deleteAfterArchive: 'false' }]) {
        put(VISITORS);
        await run('vaLoad()');
        put(VISITORS, broken);
        await run('vaLoad()');
        assert.deepEqual([run('dirty'), saveBar(), elements['va-savebar-text'].textContent], [false, [true, false], 'Save these settings to make the settings file good again']);
        seen.sent.length = 0;
        await run('vaSaveSettings()');
        assert.deepEqual([seen.sent.length, archive.read(), archive.forRun().problem, elements['va-savebar'].hidden], [1, ARCHIVE, null, true]);
    }
    const letGo = hold(t, VISITORS);
    await run('vaLoad()');
    letGo();
    assert.deepEqual([elements['va-problem'].hidden, elements['va-savebar'].hidden], [false, true], 'a held file cannot be saved');
});

const LINES = { cpu: { warn: 80, critical: 90 } };
test('a save of the sampling or of the alert lines never writes the other half with values that nobody saved', async (t) => {
    const sampling = { intervalSeconds: 120, retentionDays: 60, forecastHours: 24 };
    const halves = [['/settings', sampling], ['/alert-lines', { alerts: LINES }]];
    for (const [kind, start] of Object.entries(COLD)) {
        if (kind === 'one wrong value') continue;
        for (const [url, body] of halves) {
            clear();
            const letGo = start(HARD, t);
            const refused = await send(hardwareRoutes, 'PUT', url, body);
            if (letGo) letGo();
            assert.deepEqual([refused.status, bytesOf(HARD.name), copies()], [409, { 'cut off': '{"cut', held: JSON.stringify(HARD.ours), deleted: null }[kind], []], `${kind} ${url}`);
            assert.match(refused.body.error, kind === 'held' ? /nobody chose\. Try again in a minute\.$/ : /nobody chose\. Open Settings on the Hardware page, check every setting and save there first\.$/);
        }
    }
    clear();
    put(HARD, '{"cut');
    asked.length = 0;
    const saved = await send(hardwareRoutes, 'PUT', '/settings', { ...sampling, alerts: LINES });
    assert.deepEqual([saved.body.whole, asked.filter((sql) => /INTO audit_logs/.test(sql)).length], [true, 0], 'core/auditActions.js reads whole for the one row of this save (auditActions.test.js)');
    assert.deepEqual([saved.status, saved.body.alerts.cpu, saved.body.alerts.disk, copies().length], [200, LINES.cpu, { warn: 85, critical: 95 }, 1], 'both together are the whole file');
    assert.equal((await send(hardwareRoutes, 'PUT', '/settings', { ...sampling, alerts: { cpu: { warn: 95, critical: 90 } } })).body.field, 'cpu.critical');
    for (const [url, body] of halves) {
        clear();
        put(HARD);
        hardware.read();
        put(HARD, '{"cut');
        assert.equal((await send(hardwareRoutes, 'PUT', url, body)).status, 200);
        assert.deepEqual([hardware.read().retentionDays, hardware.readAlerts().disk], [url === '/settings' ? 60 : 90, { warn: 70, critical: 80 }], 'a running server knows the other half');
    }
    for (const [alerts, place] of [[{ disk: { warn: 'x', critical: 80 } }, 'alerts\\.disk'], ['none', 'alerts'], [null, 'alerts']]) {
        clear();
        put(HARD);
        hardware.read();
        put(HARD, { ...HARD.ours, retentionDays: 60, alerts });
        assert.deepEqual([hardware.read().retentionDays, hardware.readAlerts().disk.warn], [60, 70], `${place} cannot be used`);
        assert.match(hardware.note().problem, new RegExp(`has no usable value for ${place}\\.`));
    }
    clear();
    put(HEALTH);
    health.read();
    put(HEALTH, { tabletOfflineMinutes: 'ten' });
    assert.equal(health.read().tabletOfflineMinutes, 15);
});

test('no hardware sample is deleted while the saved number of days cannot be read, and the saved one counts after that', async (t) => {
    let clock = Date.parse('2026-12-24T04:00:00.000Z');
    t.mock.method(Date, 'now', () => clock);
    t.mock.method(os, 'uptime', () => clock / 1000); // the PC counts on with the clock
    clockCheck.reset();
    const days = async () => {
        clock += 61 * 60 * 1000;
        const deleted = [];
        const run = t.mock.method(samplerDb, 'run', (sql, params, done) => { deleted.push([sql.slice(0, 28), ...params]); done(null, {}); });
        await sampler.prune();
        run.mock.restore();
        return deleted;
    };
    const DELETED = [['DELETE FROM hardware_samples', 90]];
    for (const [kind, broken] of [['damaged', () => put(HARD, '{"cut')], ['deleted', () => fs.rmSync(at(HARD.name))], ['held', () => hold(t, HARD)], ['a word', () => put(HARD, { ...HARD.ours, retentionDays: 'all' })],
        ['no days', () => put(HARD, { ...HARD.ours, retentionDays: 0 })], ['no number of days', () => put(HARD, { alerts: LINES })]]) {
        for (const warm of [true, false]) {
            clear();
            put(HARD);
            hardware.read();
            if (!warm) restart();
            if (!warm && kind === 'deleted') entryOf(HARD.name).seen = true;
            const letGo = broken();
            sampler.applySettings(hardware.read());
            assert.deepEqual(await days(), [], `${kind} ${warm}`);
            if (letGo) letGo();
            put(HARD);
            assert.deepEqual(await days(), DELETED, `${kind} ${warm}: the next clean up after it`);
            assert.equal(sampler.getStatus().retentionDays, 90);
        }
    }
    put(HARD, { ...HARD.ours, retentionDays: 45 });
    sampler.prune();
    assert.deepEqual(await days(), [['DELETE FROM hardware_samples', 45]]);
});

test('the Hardware page tells that its file is broken, and its Settings never save other settings over the real ones', async (t) => {
    const { elements, seen, parts, run } = openPage();
    run(`let hardwareSaved = null; let hardwareProblem = null; let hardwareAlerts = null; let hardwareDrawerBusy = false; let hardwareDrawerWaiting = false; let said = ''; let form = null; let formAlerts = null; let filled = 0; let closed = 0;
        const hardwareLastOverview = null; const hardwareCharts = {}; const HARDWARE_SETTING_FIELDS = { interval: { key: 'intervalSeconds' }, retention: { key: 'retentionDays' } };
        function hardwareIsSystemAdmin() { return true; } function hardwareDrawerStatus(text) { said = text; } function closeHardwareSettings() { closed++; } function loadHardware() {} function hardwarePartWords() {} function fillHardwareAlertRows() {}
        function hardwareFieldError() {} function readHardwareField(name) { return { value: form[HARDWARE_SETTING_FIELDS[name].key] }; } function readHardwareAlerts() { return { alerts: formAlerts }; } function hardwareAlertsDiffer(lines) { return JSON.stringify(formAlerts) !== JSON.stringify(lines); } let hardwareShown = {};
        function fillHardwareDrawer() { filled++; hardwareShown = { ...hardwareSaved, alerts: hardwareAlerts }; form = { ...hardwareSaved }; formAlerts = JSON.parse(JSON.stringify(hardwareAlerts)); uiFileProblem('hardware-drawer-problem', hardwareProblem); }
        ${parts('hardware.js', 'refillHardwareDrawer', 'saveHardwareSettings', 'hardwarePut', 'hardwareSaveAll')}`);
    clear();
    // the page itself: its line on top, and the drawer filled from the same answer
    const real = openPage();
    real.run(`let hardwareLimits = {}; let hardwareRetentionDays = 0; let hardwareIntervalSeconds = 0; let hardwareSaved = null; let hardwareProblem = null; let hardwareAlerts = null; let hardwareDrawerWaiting = false; const HARDWARE_SETTING_FIELDS = {};
        function hardwareSpell() { return ''; } function hardwareDrawerStatus() {} function hardwareDrawerChanged() {} function fillHardwareAlertRows() {} function hardwareIsSystemAdmin() { return true; }
${real.parts('hardware.js', 'fillHardwareDrawer')} ${real.parts('hardware.js', 'renderHardwareSettings').replace("getElementById('hardware-sampler-details')", "getElementById('')")}`);
    for (const [body, shown] of [['{"cut', true], [HARD.ours, false]]) {
        put(HARD, body);
        const overview = (await send(hardwareRoutes, 'GET', '/settings')).body;
        real.run(`renderHardwareSettings(${JSON.stringify(overview)}); fillHardwareDrawer();`);
        for (const id of ['hardware-problem', 'hardware-drawer-problem']) assert.equal(Boolean(noteOf(real.elements, id)), shown, id);
    }
    put(HARD);
    await run('refillHardwareDrawer()');
    await run('saveHardwareSettings()');
    assert.deepEqual([noteOf(elements, 'hardware-drawer-problem'), seen.sent, run('closed')], [null, [], 1], 'nothing to save');
    for (const warm of [true, false]) {
        seen.sent.length = seen.windows.length = 0;
        if (!warm) restart();
        put(HARD, '{"cut');
        await run('refillHardwareDrawer()');
        assert.match(noteOf(elements, 'hardware-drawer-problem'), /^The hardware settings file \(hardware-settings\.json\) could not be read: .* No hardware samples are deleted meanwhile\./);
        put(HARD);
        await run('saveHardwareSettings()');
        assert.deepEqual([seen.sent, seen.windows, run('said'), run('form.retentionDays')], [[], ['Nothing was saved'], 'Nothing was saved. This page now shows the saved settings, so make your change again.', 90]);
        put(HARD, '{"cut');
        await run('refillHardwareDrawer()');
        await run('saveHardwareSettings()');
        assert.deepEqual([seen.sent, HARD.read(), noteOf(elements, 'hardware-drawer-problem') === null, run('hardwareProblem')], [['/api/admin/hardware/settings'], HARD.saved, false, null], 'nothing was changed, but a save makes the file good again');
        assert.equal(hardware.note().problem, null);
    }
    restart();
    const letGo = hold(t, HARD);
    await run('refillHardwareDrawer()');
    await run('saveHardwareSettings()');
    letGo();
    assert.deepEqual([seen.sent.length, run('said')], [1, 'Nothing was saved, because the settings file cannot be opened just now. Try again in a minute.']);
});

test('the same minutes before a tablet counts as offline can be chosen again while their file is broken', async (t) => {
    t.mock.method(healthChecks, 'runAll', async () => ({ checks: [] }));
    const broken = async () => (await send(healthRoutes, 'GET', '/')).body.health.offlineAfterBroken;
    fs.writeFileSync(at('health-settings.json'), '{"tabletOfflineMinutes": 15}');
    const fine = await broken();
    fs.writeFileSync(at('health-settings.json'), '{"cut');
    assert.deepEqual([fine, await broken()], [false, true]);
    const js = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/health.js'), 'utf8').replace(/\r\n/g, '\n');
    const options = ['2', '3', '15'].map((value) => ({ value, text: `${value} min` }));
    const select = { dataset: {}, options, value: '3', add(option, place) { option.remove = () => options.splice(options.indexOf(option), 1); options.splice(place ?? options.length, 0, option); } };
    const page = vm.createContext({ document: { getElementById: () => select }, sessionStorage: { getItem: () => 'system_admin' }, Option: function (text, value) { Object.assign(this, { text, value }); }, healthLast: null, healthOfflineBusy: false, healthIsSystemAdmin: () => true });
    vm.runInContext(/^function renderHealthOfflineAfter[\s\S]*?\n\}$/m.exec(js)[0], page);
    const show = (offlineAfterBroken) => { Object.assign(page, { healthLast: { offlineAfterBroken } }); page.renderHealthOfflineAfter({ detail: { onlineWindowSeconds: 900 } }); return [select.value, options.map((o) => o.text).join(', ')]; };
    assert.deepEqual(show(false), ['15', '2 min, 3 min, 15 min']);
    for (let i = 0; i < 2; i++) assert.deepEqual(show(true), ['', '15 min, choose again, 2 min, 3 min, 15 min']);
    assert.deepEqual(show(false), ['15', '2 min, 3 min, 15 min']);
    const sent = [];
    Object.assign(page, { fetch: async (url, options) => { sent.push(options.body); return { ok: true, json: async () => ({ success: true }) }; }, showNotification() {}, loadHealth() {} });
    vm.runInContext(/^async function saveHealthOfflineAfter[\s\S]*?\n\}$/m.exec(js)[0], page);
    show(true);
    await page.saveHealthOfflineAfter();
    assert.deepEqual(sent, [], 'the first line is no choice');
    select.value = '15';
    await page.saveHealthOfflineAfter();
    assert.deepEqual(sent, ['{"tabletOfflineMinutes":15}']);
});
// <Jun Kai end>
