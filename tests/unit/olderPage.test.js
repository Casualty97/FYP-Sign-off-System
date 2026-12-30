// Owner: Role 3, Jun Kai.
// An admin page that was opened some time ago never undoes what somebody else saved since. The real routes, the real settings
// files in a temp folder and the real scripts of the pages. MySQL and the document are stand ins. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

for (const name of ['log', 'warn', 'debug', 'error', 'info']) console[name] = () => {};
const FRONTEND = path.join(__dirname, '../../frontend');
fs.fsyncSync = () => {}; // the many saves here need not reach the disk itself
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'older-page-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);

// every statement is kept; world.answer(sql, params) gives its rows, { changes } or an error
const world = { asked: [], answer: () => undefined };
function database(sql, params, done) {
    const callback = typeof params === 'function' ? params : done, values = typeof params === 'function' ? [] : params;
    world.asked.push([sql.replace(/\s+/g, ' ').trim(), values]);
    const given = world.answer(sql, values), error = given instanceof Error ? given : null;
    setImmediate(() => callback && callback.call({ changes: given?.changes ?? 1, lastID: 9 }, error, error ? undefined : given ?? []));
}
const first = (sql, params, done) => database(sql, params, function (error, rows) { (done || params).call(this, error, Array.isArray(rows) ? rows[0] : rows); });
const promised = { query: async () => [[]] };
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { all: database, get: first, run: database, query: database, pool: { getConnection: (done) => done(null, { stream: {}, release() {}, query: (sql, params, then) => then(null, []) }), query: database, promise: () => promised, on() {} }, sidePool: () => ({ promise: () => promised }), onNewPool() {} } };
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
const features = (name) => require(`../../backend/features/${name}`);
const routes = features('admin/routes'), archive = features('archive/visitorRoutes'), detection = features('aiops/routes'), hardware = features('hardware/routes'), pledges = features('pledgeboard/routes');
const { changedMeanwhile } = require('../../backend/core/olderPage');

function send(router, method, url, body = {}, name = 'ben') {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: url, body: JSON.parse(JSON.stringify(body)), query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: { user: { id: 1, username: name, role: 'system_admin' } }, get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: JSON.parse(JSON.stringify(value)) }); } };
        router.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
const forget = (name) => Object.assign(require('../../backend/core/settingsFile').open(name).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
const PARAMS = 'parametersConfig.json';
const read = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
const clean = () => {
    for (const name of fs.readdirSync(DIR)) fs.rmSync(at(name), { recursive: true, force: true });
    for (const name of [PARAMS, 'form-ui.json', 'badgeEmailTemplates.json', 'visitor-archive-settings.json', features('aiops/settings').FILE_NAME, features('hardware/settings').FILE_NAME]) forget(name);
    world.asked = [];
    world.answer = () => undefined;
};
const REFUSED = /^This was changed somewhere else after the page was opened, so your change was not saved\. Load the page again \(F5\)/;

test('only a setting that is something else now is refused, and never one that both chose the same', () => {
    const ask = (body, stored) => { let said = null; const res = { status(code) { said = { code }; return res; }, json(value) { Object.assign(said, value); } }; return [changedMeanwhile(res, body, stored), said]; };
    const stored = { a: { x: 1, y: [1, { z: 2 }], gone: undefined }, b: 'now' };
    for (const [body, changed] of [
        [undefined, []], [{ b: 'mine' }, []], [{ b: 'mine', seen: {} }, []],
        [{ b: 'mine', seen: { b: 'now' } }, []], [{ b: 'now', seen: { b: 'old' } }, []], [{ b: 'mine', seen: { b: 'old' } }, ['b']],
        [{ a: { x: 5 }, seen: { 'a.x': 1 } }, []], [{ a: { x: 5 }, seen: { 'a.x': 2 } }, ['a.x']], [{ a: { x: 5 }, seen: { 'a.x': '1' } }, ['a.x']],
        [{ a: { y: [] }, seen: { 'a.y': [1, { z: 2 }] } }, []], [{ a: { y: [] }, seen: { 'a.y': [1, { z: 3 }] } }, ['a.y']],
        [{ a: { gone: 1 }, seen: { 'a.gone': null } }, []], [{ c: { d: 1 }, seen: { 'c.d': null } }, []], [{ c: { d: 1 }, seen: { 'c.d': 0 } }, ['c.d']]
    ]) {
        const [refused, said] = ask(body, stored);
        assert.deepEqual([refused, said?.code, said?.changed], changed.length ? [true, 409, changed] : [false, undefined, undefined], JSON.stringify(body));
        if (refused) assert.match(said.error, REFUSED);
    }
    assert.deepEqual(ask({ b: 'mine', seen: { b: 'old' } }, stored)[1].now, { b: 'now' });
    assert.equal(ask({ b: 'mine' }, undefined)[0], false, 'no file yet');
});

// ---- Kiosk Settings
const settingsNow = async () => (await send(routes, 'GET', '/parameters')).body.parameters;

test('a save of one kiosk setting leaves every other one as it was, for every setting there is', async () => {
    clean();
    const start = await settingsNow();
    await send(routes, 'PUT', '/parameters', { campaignSettings: { title: 'Ours' }, feedbackMessages: { thankYouTitle: 'Bye' } });
    const before = await settingsNow();
    assert.deepEqual(before, { ...start, campaignSettings: { ...start.campaignSettings, title: 'Ours' }, feedbackMessages: { ...start.feedbackMessages, thankYouTitle: 'Bye' } });
    assert.ok(before.campaignSettings.pledgeExamples.length, 'something that could get lost');
    let tried = 0;
    for (const group of Object.keys(before)) {
        for (const key of Object.keys(before[group])) {
            const answer = await send(routes, 'PUT', '/parameters', { [group]: { [key]: before[group][key] }, seen: { [`${group}.${key}`]: before[group][key] } });
            assert.equal(answer.status, 200, `${group}.${key}: ${answer.body.error}`);
            assert.deepEqual(await settingsNow(), before, `${group}.${key}`);
            tried++;
        }
    }
    assert.ok(tried > 100, `${tried} settings tried`);
});

test('Kiosk Settings: what somebody else saved stays, and the same setting is refused with the values of now', async () => {
    clean();
    const opened = await settingsNow();
    await send(routes, 'PUT', '/parameters', { archiveSettings: { archiveAfterDays: 30 } }, 'anna');
    const other = await send(routes, 'PUT', '/parameters', { feedbackMessages: { thankYouTitle: 'Bye' }, seen: { 'feedbackMessages.thankYouTitle': opened.feedbackMessages.thankYouTitle } });
    assert.equal(other.status, 200);
    assert.deepEqual([other.body.parameters.archiveSettings.archiveAfterDays, other.body.parameters.feedbackMessages.thankYouTitle], [30, 'Bye']);
    const empty = await send(routes, 'PUT', '/parameters', { feedbackMessages: { thankYouFooter: '' } });
    assert.equal(empty.body.parameters.feedbackMessages.thankYouFooter, opened.feedbackMessages.thankYouFooter, 'an empty text becomes the built in one');
    assert.deepEqual(empty.body.parameters, await settingsNow(), 'the answer is what the page would load');
    const bytes = fs.readFileSync(at(PARAMS));
    const same = await send(routes, 'PUT', '/parameters', { archiveSettings: { archiveAfterDays: 7 }, seen: { 'archiveSettings.archiveAfterDays': opened.archiveSettings.archiveAfterDays } });
    assert.deepEqual([same.status, same.body.changed, same.body.now, same.body.parameters], [409, ['archiveSettings.archiveAfterDays'], { 'archiveSettings.archiveAfterDays': 30 }, await settingsNow()]);
    assert.deepEqual(fs.readFileSync(at(PARAMS)), bytes, 'nothing was written');
});

test('Kiosk Settings: a new kiosk without a file and a damaged file can be saved, but never with a part of the settings', async () => {
    clean();
    const opened = await settingsNow();
    assert.equal(fs.existsSync(at(PARAMS)), false);
    assert.equal((await send(routes, 'PUT', '/parameters', { feedbackMessages: { thankYouTitle: 'Bye' }, seen: { 'feedbackMessages.thankYouTitle': opened.feedbackMessages.thankYouTitle } })).status, 200);
    const whole = await settingsNow();
    assert.equal(whole.feedbackMessages.thankYouTitle, 'Bye');
    const groups = features('parameters/store').KIOSK_SETTINGS_PAGE;
    fs.writeFileSync(at(PARAMS), '{"cut');
    forget(PARAMS); // the server was started again, so it does not know the settings from before the trouble
    // one setting of every group: each group is there, and still it is only a part
    const parts = Object.fromEntries(groups.map((group) => [group, {}]));
    const part = await send(routes, 'PUT', '/parameters', { ...parts, seen: { 'archiveSettings.archiveAfterDays': 90 } });
    assert.deepEqual([part.status, part.body.changed], [409, undefined]);
    assert.match(part.body.error, /^Nothing was saved\. /);
    assert.equal(fs.readFileSync(at(PARAMS), 'utf8'), '{"cut');
    const all = await send(routes, 'PUT', '/parameters', Object.fromEntries(groups.map((group) => [group, whole[group]])));
    assert.equal(all.status, 200, all.body.error);
    assert.equal(read(PARAMS).feedbackMessages.thankYouTitle, 'Bye');
});

// The page itself: Kiosk Settings with the fields that admin.html really has
const html = fs.readFileSync(path.join(FRONTEND, 'admin/admin.html'), 'utf8');
const labels = new Map([...html.matchAll(/<label[^>]*for="([^"]+)"[^>]*>([^<]*)/g)].reverse().map(([, id, text]) => [id, text]));
const steps = [...html.matchAll(/data-pa-group="[^"]*"[^>]*data-pa-name="([^"]*)"/g)].map((match) => [match.index, match[1]]);
function openSettings(more = {}) {
    const start = html.indexOf('id="parameter-adjustment-page"'), end = html.indexOf('</main>', start) > 0 ? html.indexOf('</main>', start) : html.length;
    const tree = html.indexOf('id="tree-adjustment-page"'), treeEnd = html.indexOf(' class="page"', tree + 60);
    const step = (index) => (steps.filter(([from]) => from > start && from < index).pop() || [])[1];
    const control = (match, i) => {
        const get = (name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(match[0]) || [])[1];
        let text = get('type') === 'radio' ? get('value') : '';
        const group = { dataset: { paName: step(match.index) } };
        const label = labels.get(get('id'));
        const own = { id: get('id') || '', name: get('name'), type: get('type') || match[1], checked: false, dataset: {}, style: {}, labels: label === undefined ? [] : [{ textContent: label }], i, addEventListener() {}, getAttribute: () => null, setAttribute() {},
            classList: { toggle() {}, add() {}, remove() {} }, closest: (what) => (what === '[data-pa-group]' && group.dataset.paName ? group : null), events: 0, dispatchEvent() { own.events++; },
            get value() { return text; }, set value(next) { text = String(next ?? ''); } };
        return own;
    };
    const all = [...html.matchAll(/<(input|select|textarea)\b[^>]*>/g)].map((match, i) => [match.index, control(match, i)]);
    const page = all.filter(([index, own]) => index > start && index < end && own.closest('[data-pa-group]')).map(([, own]) => own);
    const treePage = all.filter(([index]) => index > tree && index < treeEnd).map(([, own]) => own);
    const fields = new Map(all.filter(([, own]) => own.id).map(([, own]) => [own.id, own]));
    const made = {};
    const plain = (id) => (made[id] ||= { id, hidden: true, innerHTML: '', textContent: '', dataset: {}, classList: { toggle() {} }, addEventListener() {}, querySelectorAll: () => [], setAttribute() {}, removeAttribute() {} });
    const document = {
        createElement: () => { const box = {}; Object.defineProperty(box, 'textContent', { set(text) { box.innerHTML = String(text); } }); return box; },
        getElementById: (id) => fields.get(id) || (['pa-problem', 'treeadj-problem', 'parameter-status'].includes(id) ? plain(id) : null), addEventListener() {},
        querySelectorAll: (selector) => (selector.startsWith('#parameter-adjustment-page [data-pa-group] :is(') ? [...page, ...treePage.filter((own) => own.id && selector.includes(', #tree-adjustment-page :is(') && !(selector.includes(':not([id^="tree3d-"])') && own.id.startsWith('tree3d-')))] : selector.startsWith('#tree-adjustment-page input') ? treePage : []),
        querySelector(selector) {
            const [, name, value] = selector.match(/^input\[name="([^"]+)"\](?:\[value="([^"]+)"\]|:checked)$/) || [];
            const radios = all.map(([, own]) => own).filter((own) => own.name === name && own.type === 'radio');
            const found = radios.find((radio) => (value ? radio.value === value : radio.checked));
            if (found && value) for (const radio of radios) radio.checked = false;
            return found || null;
        }
    };
    const sent = [];
    const fetch = async (url, options = {}) => {
        const answer = await (more.fetch || ((...what) => send(routes, ...what)))(options.method || 'GET', url.replace('/api/admin', ''), options.body ? JSON.parse(options.body) : {});
        if (options.method) sent.push(JSON.parse(options.body));
        return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    };
    const ctx = vm.createContext({ document, fetch, window: { addEventListener() {} }, console, Event: class { constructor(type) { this.type = type; } }, setTimeout: () => 0, clearTimeout() {}, loadAvailableLeafImages() {}, loadAvailableVipLeafImages() {} });
    for (const name of ['core.js', 'uiKit.js', 'kioskPreview.js', 'email.js', 'parameters.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js', name), 'utf8'), ctx, { filename: name });
    Object.assign(ctx, { escapeHtmlSafe: String, unsavedOpen: 'parameter-adjustment', unsavedDrop() {} }); // unsaved.js has tests of its own
    const asked = [];
    ctx.uiKeepWhich = async (rows) => { asked.push(JSON.parse(JSON.stringify(rows))); return more.pick ? more.pick(rows) : rows.map(() => false); };
    return { ctx, fields, sent, asked, made, set: (id, value) => { fields.get(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value; }, load: () => ctx.loadParameters(), save: () => ctx.saveParameters(), says: () => (made['parameter-status'] || {}).innerHTML || '' };
}
const DAYS = 'archive-archiveAfterDays', TITLE = 'param-thankYouTitle';
const anna = (group, key, value) => send(routes, 'PUT', '/parameters', { [group]: { [key]: value } }, 'anna');

test('the page sends only what was changed on it, and nothing when nothing was changed', async () => {
    clean();
    const opened = await settingsNow();
    const page = openSettings();
    await page.load();
    await anna('archiveSettings', 'archiveAfterDays', 30);
    await page.save();
    assert.deepEqual(page.sent, [], 'no change: nothing goes out');
    assert.match(page.says(), /Nothing was saved, because there is no change on this page\./);
    page.set(TITLE, `  ${opened.feedbackMessages.thankYouTitle} `);
    await page.save();
    assert.deepEqual([page.sent, page.fields.get(TITLE).value], [[], opened.feedbackMessages.thankYouTitle], 'spaces are no change, and the page does not go on calling them one');
    page.set(TITLE, 'Bye');
    await page.save();
    assert.deepEqual(page.sent, [{ feedbackMessages: { thankYouTitle: 'Bye' }, seen: { 'feedbackMessages.thankYouTitle': opened.feedbackMessages.thankYouTitle } }]);
    assert.match(page.says(), /saved successfully/);
    assert.deepEqual([(await settingsNow()).archiveSettings.archiveAfterDays, page.fields.get(DAYS).value], [30, '30'], 'what somebody else saved stays, and the page shows it now');
    page.set(TITLE, 'Bye now');
    await page.save();
    assert.equal(page.sent[1].seen['feedbackMessages.thankYouTitle'], 'Bye', 'the next save starts from what is saved now');
});

test('both changed the same kiosk setting: the page asks, and saves what was chosen', async () => {
    for (const [mine, days] of [[false, 30], [true, 90]]) {
        clean();
        await anna('archiveSettings', 'archiveAfterDays', 60);
        const page = openSettings({ pick: (rows) => rows.map(() => mine) });
        page.fields.get(DAYS).options = [['30', ' 1 month '], ['60', '2 months'], ['90', '3 months']].map(([value, textContent]) => ({ value, textContent }));
        await page.load();
        page.set(DAYS, '90');
        page.set(TITLE, 'Bye');
        await anna('archiveSettings', 'archiveAfterDays', 30);
        await anna('feedbackMessages', 'thankYouMessage', 'From Anna');
        await page.save();
        assert.equal(page.asked.length, 1);
        assert.deepEqual(page.asked[0].map(({ before, now, mine: yours }) => [before, now, yours]), [['2 months', '1 month', '3 months']], 'only the setting that both changed, in the words of its list');
        assert.match(page.asked[0][0].name, /, /, 'step and label');
        const now = await settingsNow();
        assert.deepEqual([now.archiveSettings.archiveAfterDays, now.feedbackMessages.thankYouTitle, now.feedbackMessages.thankYouMessage], [days, 'Bye', 'From Anna']);
        assert.match(page.says(), /saved successfully/);
    }
});

test('Go back leaves the changes on the page and saves nothing, and the next save asks again', async () => {
    clean();
    await anna('archiveSettings', 'archiveAfterDays', 60);
    const page = openSettings({ pick: () => null });
    await page.load();
    page.set(DAYS, '90');
    page.set(TITLE, 'Bye');
    await anna('archiveSettings', 'archiveAfterDays', 30);
    await anna('feedbackMessages', 'thankYouMessage', 'From Anna');
    const bytes = fs.readFileSync(at(PARAMS));
    for (const time of [1, 2]) {
        await page.save();
        assert.equal(page.asked.length, time);
        assert.deepEqual([page.asked[time - 1][0].before, page.asked[time - 1][0].now], ['60', '30']);
        assert.match(page.says(), /Nothing was saved\. Your changes are still on this page\./);
        assert.deepEqual([page.fields.get(DAYS).value, page.fields.get(TITLE).value], ['90', 'Bye']);
        assert.notEqual(page.fields.get('param-thankYouMessage').value, 'From Anna', 'the page is as it was before the question');
        assert.deepEqual(fs.readFileSync(at(PARAMS)), bytes);
    }
});

test('a third admin who saves while the question is open is not undone either', async () => {
    clean();
    await anna('archiveSettings', 'archiveAfterDays', 60);
    let third = 0;
    const page = openSettings({ pick: async (rows) => { if (!third++) await anna('archiveSettings', 'archiveAfterDays', 15); return rows.map(() => true); } });
    await page.load();
    page.set(DAYS, '90');
    await anna('archiveSettings', 'archiveAfterDays', 30);
    await page.save();
    assert.deepEqual(page.asked.map(([row]) => [row.before, row.now, row.mine]), [['60', '30', '90'], ['30', '15', '90']]);
    assert.equal((await settingsNow()).archiveSettings.archiveAfterDays, 90);
    // somebody who saves again every time: the page stops, says so and writes nothing
    clean();
    await anna('archiveSettings', 'archiveAfterDays', 60);
    const days = [60, 15, 180, 365, 60, 15, 180, 365];
    let day = 0;
    const stubborn = openSettings({ pick: async (rows) => { day = days.shift(); await anna('archiveSettings', 'archiveAfterDays', day); return rows.map(() => true); } });
    await stubborn.load();
    stubborn.set(DAYS, '90');
    await anna('archiveSettings', 'archiveAfterDays', 30);
    await stubborn.save();
    assert.equal((await settingsNow()).archiveSettings.archiveAfterDays, day);
    assert.ok(stubborn.asked.length <= 4, `${stubborn.asked.length} questions`);
    assert.match(stubborn.says(), /This was changed somewhere else/);
});

test('a damaged settings file is saved with every setting of the page, as before', async () => {
    clean();
    const page = openSettings();
    fs.writeFileSync(at(PARAMS), '{"cut');
    forget(PARAMS);
    await page.load();
    assert.equal(page.made['pa-problem'].hidden, false);
    page.set(TITLE, 'Bye');
    await page.save();
    assert.equal(page.sent[0].seen, undefined);
    assert.ok(features('parameters/store').KIOSK_SETTINGS_PAGE.every((group) => page.sent[0][group]));
    assert.equal(read(PARAMS).feedbackMessages.thankYouTitle, 'Bye');
});

test('a double click on Save saves once, and never before the question is answered', async () => {
    clean();
    let answer;
    const page = openSettings({ pick: () => new Promise((done) => { answer = done; }) });
    const asked = async () => { for (let i = 0; i < 5000 && !answer; i++) await new Promise((done) => setImmediate(done)); assert.ok(answer, 'the page asks'); };
    await page.load();
    await anna('feedbackMessages', 'thankYouTitle', 'Anna');
    page.set(TITLE, 'Ben');
    const saves = [page.save(), page.save()];
    await asked();
    assert.deepEqual([page.sent.length, read(PARAMS).feedbackMessages.thankYouTitle], [1, 'Anna'], 'nothing is saved while it asks');
    answer(null);
    await Promise.all(saves);
    assert.deepEqual([page.sent.length, page.asked.length, read(PARAMS).feedbackMessages.thankYouTitle, page.fields.get(TITLE).value], [1, 1, 'Anna', 'Ben']);
    const again = page.save();
    answer = null;
    await asked();
    answer([true]);
    await again;
    assert.equal(read(PARAMS).feedbackMessages.thankYouTitle, 'Ben', 'and the next click saves');
});

test('a file that is damaged after the page was opened is written new with every setting of the page', async () => {
    clean();
    await anna('contentSettings', 'temporaryRetentionDays', 44);
    const page = openSettings();
    await page.load();
    fs.writeFileSync(at(PARAMS), '{"cut');
    forget(PARAMS); // the server was started again
    page.set(TITLE, 'Ben');
    await page.save();
    const saved = read(PARAMS);
    assert.deepEqual([page.sent.length, saved.feedbackMessages.thankYouTitle, saved.contentSettings.temporaryRetentionDays], [2, 'Ben', 44]);
});

test('a file with one value that cannot be used is not written new by a page that was opened before', async () => {
    clean();
    await anna('archiveSettings', 'archiveAfterDays', 30);
    const page = openSettings();
    await page.load();
    await anna('feedbackMessages', 'thankYouTitle', 'Anna');
    const file = read(PARAMS);
    file.archiveSettings.autoArchiveEnabled = 'yes';
    fs.writeFileSync(at(PARAMS), JSON.stringify(file));
    forget(PARAMS); // the server was started again
    page.set(DAYS, '90');
    await page.save();
    assert.deepEqual([page.sent.length, read(PARAMS)], [1, file]);
    assert.match(page.says(), /Nothing was saved\. The kiosk settings file/);
    assert.equal(page.fields.get(DAYS).value, '90');
    await page.load(); // F5: the page says what is wrong, and its save writes the file new
    assert.equal(page.made['pa-problem'].hidden, false);
    page.set(DAYS, '90');
    await page.save();
    assert.deepEqual([read(PARAMS).feedbackMessages.thankYouTitle, read(PARAMS).archiveSettings.archiveAfterDays, typeof read(PARAMS).archiveSettings.autoArchiveEnabled], ['Anna', 90, 'boolean']);
});

test('what is typed while a save is on its way stays, and the next save takes it', async () => {
    clean();
    let typed = 'Ben again';
    const page = openSettings({ fetch: async (...what) => { if (what[0] === 'PUT' && typed) { page.set(TITLE, typed); typed = ''; } return send(routes, ...what); } });
    await page.load();
    page.set(TITLE, 'Ben');
    page.set(DAYS, '30');
    await page.save();
    assert.deepEqual([read(PARAMS).feedbackMessages.thankYouTitle, page.fields.get(TITLE).value, page.fields.get(DAYS).value], ['Ben', 'Ben again', '30']);
    await page.save();
    assert.deepEqual([read(PARAMS).feedbackMessages.thankYouTitle, page.asked, page.sent[1]], ['Ben again', [], { feedbackMessages: { thankYouTitle: 'Ben again' }, seen: { 'feedbackMessages.thankYouTitle': 'Ben' } }]);
});

test('typed while a save is on its way: a setting that somebody else saved is asked about, and the answer is saved', async () => {
    for (const pick of [true, false, null]) {
        clean();
        let typed = { [TITLE]: 'Ben', 'campaign-pulseGoal': '50' };
        const page = openSettings({ pick: (rows) => (pick === null ? null : rows.map(() => pick)), fetch: async (...what) => { if (what[0] === 'PUT') { for (const [id, value] of Object.entries(typed)) page.set(id, value); typed = {}; } return send(routes, ...what); } });
        await page.load();
        await anna('feedbackMessages', 'thankYouTitle', 'Anna');
        page.set('campaign-pulseGoal', '2.6'); // the server makes 3 of it: nobody else changed that one
        await page.save();
        assert.deepEqual(page.asked.map((rows) => rows.map((row) => [row.now, row.mine])), [[['Anna', 'Ben']]]);
        const now = read(PARAMS);
        assert.deepEqual([now.feedbackMessages.thankYouTitle, now.campaignSettings.pulseGoal, page.sent.length], pick ? ['Ben', 50, 2] : ['Anna', 3, 1]);
        assert.deepEqual([page.fields.get(TITLE).value, page.fields.get('campaign-pulseGoal').value], [pick === false ? 'Anna' : 'Ben', '50'], 'what was typed stays');
        assert.match(page.says(), /saved successfully/);
        await page.save(); // the next click takes the rest, and asks again after Go back
        assert.deepEqual([page.asked.length, read(PARAMS).feedbackMessages.thankYouTitle, page.fields.get('campaign-pulseGoal').value], pick === null ? [2, 'Anna', '50'] : [1, pick ? 'Ben' : 'Anna', '50']);
        assert.equal(read(PARAMS).campaignSettings.pulseGoal, pick === null ? 3 : 50);
    }
});

test('a number that cannot be right is refused with its name, and it stays in its field until it is put right', async () => {
    clean();
    await anna('contentSettings', 'temporaryRetentionDays', 30);
    const page = openSettings(), days = 'param-temporaryRetentionDays';
    await page.load();
    page.set(TITLE, 'Ben');
    for (const typed of ['0', '', '400', '2.6']) {
        page.set(days, typed);
        await page.save();
        assert.match(page.says(), /"Temporary retention \(days\)" has to be a whole number from 1 to 365/, typed);
        assert.deepEqual([page.fields.get(days).value, read(PARAMS).contentSettings.temporaryRetentionDays, page.fields.get(TITLE).value, read(PARAMS).feedbackMessages.thankYouTitle === 'Ben'], [typed, 30, 'Ben', false], 'nothing was saved, and what was typed is still there');
    }
    page.set(days, '45');
    await page.save();
    assert.deepEqual([read(PARAMS).contentSettings.temporaryRetentionDays, read(PARAMS).feedbackMessages.thankYouTitle], [45, 'Ben']);
});

test('Save without a change shows what is saved now', async () => {
    clean();
    const page = openSettings();
    await page.load();
    await anna('feedbackMessages', 'thankYouTitle', 'Anna');
    await page.save();
    assert.deepEqual([page.sent, page.fields.get(TITLE).value, read(PARAMS).feedbackMessages.thankYouTitle], [[], 'Anna', 'Anna']);
});

test('the leaf size is one slider that is saved in two places: a save makes them equal again', async () => {
    clean();
    await anna('badgeLeafStyles', 'leafScale', 1.5);
    const page = openSettings();
    await page.load();
    assert.equal(page.fields.get('param-sharedLeafScale').value, '1', 'the slider shows the other place');
    await page.save();
    assert.deepEqual([page.sent, read(PARAMS).badgeLeafStyles.leafScale], [[{ badgeLeafStyles: { leafScale: 1 }, seen: { 'badgeLeafStyles.leafScale': 1.5 } }], 1]);
    await page.save();
    assert.equal(page.sent.length, 1, 'and then there is nothing to save');
});

// Save changes of Tree Settings on that page, with the groups that have a change (treeAdjPending is a stand in)
function treeSave(page, groups) {
    const source = fs.readFileSync(path.join(FRONTEND, 'admin/js/treeAdjustment.js'), 'utf8').split('\r\n').join('\n');
    const part = (start) => source.slice(source.indexOf(start), source.indexOf('\n}\n', source.indexOf(start)) + 3);
    vm.runInContext(`let treeAdjSaving = false; const folds = []; const treeAdjEl = (id) => document.getElementById(id); ${source.match(/const TREEADJ_TWINS = [^;]+;/)[0]}
        const field3d = (id) => Number(treeAdjEl('tree3d-' + id).value);
        const TREE = [{ id: 'leafPic', run: async () => populateParameterForm((await (await fetch('/api/admin/parameters')).json()).parameters) }, { id: 'canopy', run: () => saveParameters() },
            { id: 'visual3d', run: () => fetch('/api/admin/parameters/treeParameters', { method: 'PUT', body: JSON.stringify({ leafFallThreshold: field3d('maxVisibleLeaves'), leafShowcaseSeconds: field3d('leafShowcaseSeconds') }) }) }];
        const treeAdjPending = () => ({ groups: TREE.filter((group) => ${JSON.stringify(groups)}.includes(group.id)), folds }); const treeAdjFileIsBack = async () => null, treeAdjFileNote = async () => {}, treeAdjReadSaved = async () => {};
        const treeAdjShowBar = () => {}, treeAdjChangeMap = () => ({}), treeAdjNamed = () => [];
        ${['function treeAdjSnapshot(', 'function treeAdjRestore(', 'async function treeAdjSaveAll('].map(part).join('\n')}`, page.ctx);
    return () => page.ctx.treeAdjSaveAll();
}

test('Tree Settings: its save never puts back what somebody else saved, also not with a second click', async () => {
    const WIDTH = 'param-ovalWidth', OPACITY = 'param-leafOpacity', SCENE = 'tree3d-camHeight';
    for (const [name, first, width, pick, want] of [['another setting', false, null, null, [900, 0.5]], ['after a save that fills the form again', true, null, null, [900, 0.5]],
        ['the same setting, and what is saved stays', false, '700', false, [900, 0.5]], ['the same setting, and mine is picked', false, '700', true, [700, 0.5]]]) {
        clean();
        let fills = () => {};
        const page = openSettings({ pick: (rows) => rows.map(() => pick), fetch: async (...what) => { if (what[0] === 'PUT') fills(); return send(routes, ...what); } });
        await page.load();
        const other = page.fields.get(SCENE) || [...page.fields.values()].find((field) => field.id.startsWith('tree3d-') && field.type === 'number' && !/threshold|maxVisible|Showcase/.test(field.id));
        const save = treeSave(page, first ? ['leafPic', 'canopy'] : ['canopy']);
        await anna('treeParameters', 'ovalWidth', 900);
        await anna('treeParameters', 'vipLeafDisplayScale', 1.7); // a field of another card
        page.set(OPACITY, '0.5');
        if (width) page.set(WIDTH, width);
        other.value = '7'; // a change of another card, that its own save did not take
        fills = () => { other.value = '3'; }; // its own script fills that card again in the middle
        for (const click of [1, 2]) {
            await save();
            const { ovalWidth, leafOpacity, vipLeafDisplayScale } = read(PARAMS).treeParameters;
            assert.deepEqual([ovalWidth, leafOpacity, page.fields.get(WIDTH).value, page.fields.get(OPACITY).value, other.value], [...want, ...want.map(String), '7'], `${name}, click ${click}`);
            assert.deepEqual([vipLeafDisplayScale, page.fields.get('param-vipLeafDisplayScale').value], [1.7, '1.7'], `${name}, the other card, click ${click}`);
        }
        assert.equal(page.asked.length, width ? 1 : 0, name);
    }
});

test('Tree Settings: a setting that stands in the cards of both trees follows the answer too, and Go back saves none of them', async () => {
    const LEAVES = ['param-leafFallThreshold', 'tree3d-maxVisibleLeaves'], SECONDS = ['param-leafShowcaseSeconds', 'tree3d-leafShowcaseSeconds'];
    for (const [name, twins, typed, pick, leaves, seconds, asked] of [
        ['only another setting was changed here', [], null, false, 80, 25, null],
        ['both changed the leaves, and what is saved stays', LEAVES, '50', false, 80, 25, 'Maximum Visible Leaves'], ['both changed the leaves, and mine is picked', LEAVES, '50', true, 50, 25, 'Maximum Visible Leaves'],
        ['both changed the seconds, and what is saved stays', SECONDS, '5', false, 80, 25, 'Time at the Bottom Middle (seconds)'], ['both changed the seconds, and mine is picked', SECONDS, '5', true, 80, 5, 'Time at the Bottom Middle (seconds)'],
        ['Go back', LEAVES, '50', null, 80, 25, 'Maximum Visible Leaves']]) {
        clean();
        await anna('treeParameters', 'leafFallThreshold', 15);
        await anna('treeParameters', 'leafShowcaseSeconds', 12);
        const page = openSettings({ pick: (rows) => (pick === null ? null : rows.map(() => pick)) });
        await page.load();
        page.set(LEAVES[1], '15'); // the 3D form is filled by a script of its own
        const save = treeSave(page, ['canopy', 'visual3d']);
        await anna('treeParameters', 'leafFallThreshold', 80);
        await anna('treeParameters', 'leafShowcaseSeconds', 25);
        page.set('param-leafOpacity', '0.5');
        for (const id of twins) page.set(id, typed);
        await save();
        const now = read(PARAMS).treeParameters, shown = (ids) => ids.map((id) => page.fields.get(id).value);
        assert.deepEqual([now.leafFallThreshold, now.leafShowcaseSeconds], [leaves, seconds], name);
        assert.deepEqual(page.asked.map((rows) => rows.map((row) => row.name.split(', ').pop())), asked ? [[asked]] : [], `${name}: one question`);
        assert.equal(now.leafOpacity === 0.5, pick !== null, name);
        if (pick === null) assert.deepEqual([shown(LEAVES), page.sent.length], [['50', '50'], 1], 'the typed value stays, and the 3D save is not sent');
        else assert.deepEqual([shown(LEAVES), shown(SECONDS)], [[String(leaves), String(leaves)], [String(seconds), String(seconds)]], name);
    }
});

// Two or three fields can hold one setting: a time with its unit, and Screen size with its width and height
const LIGHT = ['param-tintDurationHours', 'param-tintDurationUnit'], SIZE = ['param-screenPreset', 'param-screenWidth', 'param-screenHeight'];
const shows = (page, ids) => ids.map((id) => page.fields.get(id).value).join(' ');
const typeInto = (page, ids, values) => ids.forEach((id, i) => { if (values[i] !== null) page.set(id, values[i]); });

test('Tree Settings: a time and its unit are one setting, so both changed it means one question and never a mix', async () => {
    for (const [other, typed, pick, asked, hours, shown] of [
        [2, ['60', 'minutes'], false, ['2 hours', '60 minutes'], 2, '2 hours'], [2, ['60', 'minutes'], true, ['2 hours', '60 minutes'], 1, '1 hours'],
        [1.5, ['2', null], false, ['90 minutes', '2 hours'], 1.5, '90 minutes'], [1.5, ['2', null], true, ['90 minutes', '2 hours'], 2, '2 hours'],
        [2, [null, 'minutes'], false, ['2 hours', '24 minutes'], 2, '2 hours'], [2, [null, 'minutes'], true, ['2 hours', '24 minutes'], 0.4, '24 minutes'],
        [2, ['60', 'minutes'], null, ['2 hours', '60 minutes'], 2, '60 minutes'], [1, ['60', 'minutes'], true, ['1 hours', '60 minutes'], 1, '1 hours']]) {
        clean();
        const page = openSettings({ pick: (rows) => (pick === null ? null : rows.map(() => pick)) }), name = `${other} h somewhere else, ${typed} here, picked ${pick}`;
        await page.load();
        assert.equal(shows(page, LIGHT), '24 hours');
        await anna('badgeLeafStyles', 'tintDurationHours', other);
        typeInto(page, LIGHT, typed);
        await page.save();
        assert.deepEqual(page.asked.map((rows) => rows.map((row) => [row.name, row.before, row.now, row.mine])), other === 1 ? [] : [[['A leaf stays light for', '24 hours', ...asked]]], name);
        assert.deepEqual([read(PARAMS).badgeLeafStyles.tintDurationHours, shows(page, LIGHT)], [hours, shown], name);
    }
    for (const [typed, light] of [['', [['2 hours', '']]], ['2', []]]) { // an emptied number is nothing, and not a unit alone. The same time on both sides needs no question
        clean();
        const page = openSettings();
        await page.load();
        for (const [group, key, value] of [['badgeLeafStyles', 'tintDurationHours', 2], ['feedbackMessages', 'thankYouTitle', 'Anna']]) await anna(group, key, value);
        typeInto(page, [...LIGHT, TITLE], [typed, null, 'Ben']);
        await page.save();
        assert.deepEqual(page.asked.map((rows) => rows.map((row) => [row.now, row.mine])), [[['Anna', 'Ben'], ...light]], `typed "${typed}"`);
        assert.deepEqual([read(PARAMS).badgeLeafStyles.tintDurationHours, shows(page, LIGHT)], [2, '2 hours'], `typed "${typed}"`);
    }
});

test('Tree Settings: a number or a unit that is changed again while the save runs keeps the other half', async () => {
    for (const [start, typed, again, first, want, hours] of [
        [24, ['60', 'minutes'], [null, 'hours'], 1, '60 hours', 60], [24, ['120', 'minutes'], [null, 'hours'], 2, '120 hours', 120],
        [24, ['60', 'minutes'], ['90', null], 1, '90 minutes', 1.5], [60, [null, 'minutes'], ['5', null], 1, '5 minutes', 0.083]]) {
        clean();
        await anna('badgeLeafStyles', 'tintDurationHours', start);
        let then = again;
        const page = openSettings({ fetch: async (...what) => { if (what[0] === 'PUT' && then) { typeInto(page, LIGHT, then); then = null; } return send(routes, ...what); } });
        await page.load();
        typeInto(page, LIGHT, typed);
        await page.save();
        assert.deepEqual([read(PARAMS).badgeLeafStyles.tintDurationHours, shows(page, LIGHT)], [first, want], `${start} hours, ${typed}, then ${again}`);
        await page.save();
        assert.deepEqual([read(PARAMS).badgeLeafStyles.tintDurationHours, page.asked], [hours, []], `${start} hours, ${typed}, then ${again}`);
    }
});

test('Tree Settings: Screen size is one setting with its width and height', async () => {
    const source = fs.readFileSync(path.join(FRONTEND, 'admin/js/tree.js'), 'utf8').split('\r\n').join('\n'), named = (width, height) => `Custom width and height ${width} × ${height}`;
    const custom = (width, height) => ({ preset: 'custom', width, height }), auto = { preset: 'auto', width: null, height: null }, WIDE = [null, '16', null], FIT = ['auto', null, null], AUTO = 'Auto: fit the screen';
    for (const [other, typed, pick, asked, size, shown] of [
        [custom(7, 2), WIDE, false, [named(7, 2), named(16, 3)], custom(7, 2), 'custom 7 2'], [custom(7, 2), WIDE, true, [named(7, 2), named(16, 3)], custom(16, 3), 'custom 16 3'],
        [auto, WIDE, true, [AUTO, named(16, 3)], custom(16, 3), 'custom 16 3'], [auto, WIDE, null, [AUTO, named(16, 3)], auto, 'custom 16 3'],
        [custom(7, 2), FIT, false, [named(7, 2), AUTO], custom(7, 2), 'custom 7 2'], [custom(7, 2), FIT, true, [named(7, 2), AUTO], auto, 'auto']]) {
        clean();
        await anna('treeParameters', 'screenSize', custom(4, 3));
        const page = openSettings({ pick: (rows) => (pick === null ? null : rows.map(() => pick)) }), name = `${JSON.stringify(other)} somewhere else, ${typed} here, picked ${pick}`;
        vm.runInContext(source.slice(source.indexOf('const SCREEN_SIZE_PRESETS'), source.indexOf("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { updateScreenSizeFields")), page.ctx);
        page.fields.get(SIZE[0]).options = vm.runInContext('SCREEN_SIZE_PRESETS.map(([value, textContent]) => ({ value, textContent }))', page.ctx);
        await page.load();
        await anna('treeParameters', 'screenSize', other);
        typeInto(page, SIZE, typed);
        await page.save();
        assert.deepEqual(page.asked.map((rows) => rows.map((row) => [row.name, row.before, row.now, row.mine])), [[['Screen size', named(4, 3), ...asked]]], name);
        assert.deepEqual([read(PARAMS).treeParameters.screenSize, shows(page, shown === 'auto' ? SIZE.slice(0, 1) : SIZE)], [size, shown], name);
    }
});

test('Tree Settings: a wall that somebody switched back stays, also when this page switched it before', async () => {
    const source = fs.readFileSync(path.join(FRONTEND, 'admin/js/treeAdjustment.js'), 'utf8').split('\r\n').join('\n'), start = source.indexOf('async function treeAdjShowOnWall(');
    for (const both of [false, true]) {
        clean();
        await anna('treeParameters', 'treeDisplayMode', '2d');
        const page = openSettings();
        await page.load();
        const said = [];
        Object.assign(page.ctx, { showNotification: (text) => said.push(text), treeAdjMode: () => '3d', treeAdjFileIsBack: async () => null, treeAdjFileNote: async () => {}, treeAdjReadSaved: async () => {}, treeAdjRenderWall() {}, treeAdjEl: (id) => page.fields.get(id) });
        vm.runInContext(`uiConfirm = async () => true; ${source.slice(start, source.indexOf('\n}\n', start) + 3)}`, page.ctx);
        await page.ctx.treeAdjShowOnWall();
        assert.deepEqual([said, read(PARAMS).treeParameters.treeDisplayMode, page.sent.length], [['The wall now shows the 3D tree.'], '3d', 1]);
        await anna('treeParameters', 'treeDisplayMode', '2d');
        if (both) await anna('treeParameters', 'leafOpacity', 0.8);
        page.set('param-leafOpacity', '0.5');
        await page.save();
        assert.deepEqual([read(PARAMS).treeParameters.treeDisplayMode, page.asked.length], ['2d', both ? 1 : 0]);
        vm.runInContext('parameterForm = parameterLoaded = {}', page.ctx); // the settings could not be loaded: the wall switches all the same
        await page.ctx.treeAdjShowOnWall();
        assert.deepEqual([said.length, said[1], read(PARAMS).treeParameters.treeDisplayMode], [2, said[0], '3d']);
    }
});

test('the list of what was changed has the values that the server gave, and null for one it did not give', () => {
    const { ctx } = openSettings();
    const list = ctx.uiOnlyChanged({ days: '60', title: 'A', on: true }, { days: '30', title: 'A', on: false, extra: 1 }, { days: 60, title: 'A', on: true });
    assert.deepEqual(JSON.parse(JSON.stringify(list)), { days: '30', on: false, extra: 1, seen: { days: 60, on: true, extra: null } });
});

test('the question shows the values as text, and what is saved stays picked', async () => {
    const page = openSettings();
    const picks = [false, true];
    const box = { querySelector: (selector) => ({ checked: picks[Number(/clash-(\d+)/.exec(selector)[1])] && selector.includes('value="mine"') }) };
    page.ctx.document.createElement = () => box;
    page.ctx.escapeHtmlSafe = (value) => String(value).replaceAll('<', '&lt;');
    vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js/uiKit.js'), 'utf8').match(/async function uiKeepWhich[^]*?\r?\n\}\r?\n/)[0], page.ctx);
    let shown = null;
    page.ctx.uiConfirm = async (options) => { shown = options; return true; };
    const rows = [{ name: 'Title <b>', before: '<i>', now: '', mine: '<img src=x>' }, { name: 'Days', before: 60, now: 30, mine: 0 }];
    assert.deepEqual([...await page.ctx.uiKeepWhich(rows)], [false, true]);
    assert.equal(shown.content, box);
    assert.deepEqual([shown.confirmText, shown.cancelText], ['Save these choices', 'Go back']);
    assert.doesNotMatch(box.innerHTML, /<i>|<img|Title <b>/);
    assert.match(box.innerHTML, /Before: <b>&lt;i><\/b>[^]*Keep what is saved now: nothing[^]*Save yours: <b>&lt;img src=x><\/b>[^]*Before: <b>60<\/b>[^]*saved now: <b>30<\/b>[^]*Save yours: <b>0<\/b>/);
    assert.deepEqual([...box.innerHTML.matchAll(/value="(\w+)"( checked)?/g)].map((m) => [m[1], !!m[2]]), [['now', true], ['mine', false], ['now', true], ['mine', false]]);
    page.ctx.uiConfirm = async () => false;
    assert.equal(await page.ctx.uiKeepWhich(rows), null);
});

// ---- Users
const MEI = { id: 5, username: 'mei', full_name: 'Mei Tan', email: 'mei@example.com', role: 'IT_staff' };
function accounts(row, { taken = false, changes = 1 } = {}) {
    world.asked = [];
    world.answer = (sql, params) => {
        if (/^\s*UPDATE admin_users SET/.test(sql)) return { changes };
        if (/SELECT \* FROM admin_users WHERE id/.test(sql)) return [{ ...row }];
        if (/SELECT id FROM admin_users WHERE (username|email)/.test(sql)) return taken ? [{ id: 8 }] : [];
        return /admin_users/.test(sql) ? [{ id: 1, username: params[0], role: 'system_admin' }] : undefined;
    };
}
const update = () => world.asked.find(([sql]) => sql.startsWith('UPDATE admin_users SET'));

test('Users: a save of a name never touches the role, and a field that somebody else changed is refused', async () => {
    clean();
    accounts({ ...MEI, role: 'IT_admin' }); // the role was IT_staff when the window was opened
    const name = await send(routes, 'PUT', '/users/5', { full_name: 'Mei Lin', seen: { full_name: 'Mei Tan' } });
    assert.equal(name.status, 200, name.body.error);
    assert.deepEqual(update(), ['UPDATE admin_users SET full_name = ? WHERE id = ? AND full_name <=> ?', ['Mei Lin', '5', 'Mei Tan']]);
    for (const [body, now] of [[{ role: 'system_admin', seen: { role: 'IT_staff' } }, { role: 'IT_admin' }], [{ full_name: 'X', seen: { full_name: 'Mei' } }, { full_name: 'Mei Tan' }],
        [{ username: 'mei2', seen: { username: 'meili' } }, { username: 'mei' }], [{ email: 'new@example.com', seen: { email: 'old@example.com' } }, { email: 'mei@example.com' }]]) {
        accounts({ ...MEI, role: 'IT_admin' });
        const answer = await send(routes, 'PUT', '/users/5', body);
        assert.deepEqual([answer.status, answer.body.now, update()], [409, now, undefined], JSON.stringify(body));
        assert.match(answer.body.error, REFUSED);
    }
    accounts({ ...MEI, full_name: null, email: null, role: null }); // the list shows the username and IT Staff for these
    const old = await send(routes, 'PUT', '/users/5', { full_name: 'Mei', email: 'mei@example.com', role: 'IT_admin', seen: { full_name: 'mei', email: '', role: 'IT_staff' } });
    assert.equal(old.status, 200, old.body.error);
    assert.deepEqual(update()[1], ['Mei', 'IT_admin', 'mei@example.com', '5', null, null, null], 'compared with what is stored');
});

test('Users: a change in the middle of a save is not undone, and a password is checked with the name of now', async () => {
    clean();
    accounts(MEI, { changes: 0 });
    const late = await send(routes, 'PUT', '/users/5', { full_name: 'Mei Lin', seen: { full_name: 'Mei Tan' } });
    assert.deepEqual([late.status, late.body.success], [409, undefined]);
    assert.match(late.body.error, /this account was changed somewhere else just now\. Load the page again \(F5\), then make your change once more\./);
    accounts({ ...MEI, username: 'longusername' });
    const password = await send(routes, 'PUT', '/users/5', { password: 'longusername', seen: {} });
    assert.deepEqual([password.status, update()], [400, undefined], 'the user name as the password is refused, though the page did not send the name');
    accounts({ ...MEI, username: 'systemadmin', role: 'system_admin' });
    const root = await send(routes, 'PUT', '/users/5', { full_name: 'Root', seen: { full_name: 'Mei Tan' } }, 'systemadmin');
    assert.equal(root.status, 200, root.body.error);
    for (const body of [{ role: 'IT_staff', seen: { role: 'system_admin' } }, { username: 'boss', seen: { username: 'systemadmin' } }]) assert.equal((await send(routes, 'PUT', '/users/5', body, 'systemadmin')).status, 403);
});

test('Users: the window sends only what was changed in it', async () => {
    const values = { 'edit-username': 'mei', 'edit-full-name': 'Mei Lin', 'edit-email': 'mei@example.com', 'edit-user-password': '' }, notes = [], sent = [];
    const nothing = () => ({ value: '', style: {}, dataset: {}, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, textContent: '' });
    const made = {};
    let role = 'IT_staff', closed = 0;
    const ctx = vm.createContext({ console, sessionStorage: { getItem: () => 'system_admin', setItem() {} }, showNotification: (text) => notes.push(text), escapeHtml: String, setTimeout: () => 0,
        document: { addEventListener() {}, getElementById: (id) => (id in values ? Object.assign(made[id] ||= nothing(), { value: values[id] }) : (made[id] ||= nothing())), querySelector: () => ({ value: role, addEventListener() {} }), querySelectorAll: () => [] },
        window: { addEventListener() {} }, fetch: async (url, options) => { if (options?.method) sent.push(JSON.parse(options.body)); return { ok: true, status: 200, json: async () => ({ success: true, users: [] }) }; } });
    for (const name of ['uiKit.js', 'users.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js', name), 'utf8'), ctx, { filename: name });
    Object.assign(ctx, { usersOpenDialog() {}, usersCloseDialog() { closed++; }, closeEditUserModal() { closed++; }, loadUserManagementData() {} });
    const save = async () => { ctx.editUser(5, 'mei', 'IT_staff', 'Mei Tan', 'mei@example.com'); await ctx.handleEditUser({ preventDefault() {} }, 5); };
    await save();
    assert.deepEqual(sent.pop(), { full_name: 'Mei Lin', seen: { full_name: 'Mei Tan' } });
    role = 'IT_admin';
    values['edit-full-name'] = 'Mei Tan';
    await save();
    assert.deepEqual(sent.pop(), { role: 'IT_admin', seen: { role: 'IT_staff' } });
    role = 'IT_staff';
    closed = 0;
    await save();
    assert.deepEqual([sent, notes.pop()], [[], 'Nothing was changed.']);
    assert.ok(closed);
    values['edit-user-password'] = 'a new long one';
    await save();
    assert.deepEqual(sent.pop(), { password: 'a new long one', seen: {} });
});

// ---- Lost & Found
test('Lost & Found: a status only moves from the one that the page showed', async () => {
    clean();
    const row = { id: 3, status: 'resolved', at: '2026-12-26T02:00:00.000Z', who: 'anna' };
    const reports = (changes, now) => { world.asked = []; world.answer = (sql) => (/^\s*UPDATE lost_found_reports/.test(sql) ? { changes } : /FROM lost_found_reports r WHERE/.test(sql) ? (now ? [now] : []) : undefined); };
    const written = () => world.asked.filter(([sql]) => sql.startsWith('INSERT INTO audit_logs')).map(([, values]) => values[0]);
    const move = (body) => send(routes, 'PATCH', '/lost-found-reports/3/status', body);
    reports(0, row);
    const late = await move({ status: 'reviewed', from: 'new' });
    assert.deepEqual([late.status, late.body.now, written()], [409, row, []]);
    const [sql, values] = world.asked.find(([text]) => text.startsWith('UPDATE lost_found_reports'));
    assert.match(sql, /WHERE id = \? AND status = \?$/);
    assert.deepEqual(values, ['reviewed', 3, 'new']);
    reports(0, null);
    assert.equal((await move({ status: 'reviewed', from: 'new' })).status, 404, 'no such report');
    for (const [from, status, action] of [['new', 'reviewed', 'EDIT_LOST_FOUND_REPORT'], ['reviewed', 'resolved', 'EDIT_LOST_FOUND_REPORT'], ['resolved', 'reviewed', 'REOPEN_LOST_FOUND_REPORT']]) {
        reports(1);
        assert.equal((await move({ status, from })).status, 200);
        assert.deepEqual(written(), [action]);
    }
    for (const from of [undefined, 'Resolved', 'resolved ', 'resolved', { x: 1 }, 'gone']) {
        reports(1);
        const answer = await move({ status: 'resolved', from });
        assert.deepEqual([answer.status, world.asked.some(([text]) => text.startsWith('UPDATE')), written()], [400, false, []], String(from));
        assert.match(answer.body.error, /^Load the page again \(F5\)/);
    }
});

test('Lost & Found: the page says who was first, opens a report again, and shows the open ones on top', async () => {
    const made = {}, element = (id) => (made[id] ||= { textContent: '', innerHTML: '', value: '', classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} });
    const sent = [];
    let answer = { ok: true, status: 200, body: { success: true } };
    const report = (id, status, day) => ({ id, status, tracking_code: `LF-${id}`, report_type: 'lost', item_description: '', created_at: `2026-12-${day}T00:00:00Z` });
    const ctx = vm.createContext({ console, setTimeout() {}, clearTimeout() {}, sessionStorage: { getItem: () => 'system_admin' }, escapeHtml: String, uiIcon: () => '', nickUsageAnalytics: null, allLostFoundReports: [], filteredLostFoundReports: [],
        document: { getElementById: element, querySelectorAll: () => [], querySelector: () => ({ value: '' }) }, fetch: async (url, options) => { sent.push(JSON.parse(options.body)); return { ok: answer.ok, status: answer.status, json: async () => answer.body }; } });
    vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js/lostFound.js'), 'utf8'), ctx);
    let loaded = 0;
    const said = [], toasts = [];
    ctx.showNotification = (text) => toasts.push(text);
    const list = [report(4, 'resolved', 24), report(3, 'new', 23), report(2, 'reviewed', 22), report(1, 'new', 21)];
    vm.runInContext(`lostFoundLoaded = true; allLostFoundReports = ${JSON.stringify(list)}`, ctx);
    ctx.filterLostFoundReports();
    assert.deepEqual([...ctx.filteredLostFoundReports].map((row) => row.id), [3, 2, 1, 4]);
    vm.runInContext('lostFoundOldestFirst = true', ctx);
    ctx.filterLostFoundReports();
    assert.deepEqual([...ctx.filteredLostFoundReports].map((row) => row.id), [1, 2, 3, 4]);
    ctx.loadLostFoundReports = async () => { loaded++; };
    ctx.lostFoundSay = (text, bad) => said.push([text, !!bad]);
    await ctx.updateLostFoundReportStatus(4, 'reviewed');
    assert.deepEqual([sent.pop(), said.pop()], [{ status: 'reviewed', from: 'resolved' }, ['Opened LF-4 again. It is reviewed now.', false]]);
    await ctx.updateLostFoundReportStatus(2, 'resolved');
    assert.deepEqual([sent.pop(), said.pop()], [{ status: 'resolved', from: 'reviewed' }, ['Marked LF-2 as resolved.', false]]);
    loaded = 0;
    for (const [who, text] of [['anna', /^Nothing was changed: LF-3 is resolved now, marked by anna on 26 Dec, .*\.$/], [null, /^Nothing was changed: LF-3 is resolved now\.$/]]) {
        answer = { ok: false, status: 409, body: { success: false, error: 'x', now: { status: 'resolved', at: '2026-12-26T02:00:00.000Z', who } } };
        await ctx.updateLostFoundReportStatus(3, 'reviewed');
        const [line, bad] = said.pop();
        assert.match(line, text);
        assert.deepEqual([bad, toasts.pop()], [true, line], 'also where it is seen from every row');
    }
    assert.equal(loaded, 2, 'the row is loaded again');
    assert.match(ctx.lostFoundNextStep(list[0], 'resolved', 'LF-4'), /data-lf-id="4" data-lf-status="reviewed" aria-label="Open LF-4 again">Open again<\/button>/);
});

// ---- the other pages
test('Pledgeboard Review: a decision that somebody else took since is not turned around', async () => {
    clean();
    const pledge = (status) => { world.asked = []; world.answer = (sql) => (/^\s*SELECT comment AS pledge, metadata FROM feedback/.test(sql) ? [{ pledge: 'I hate this', metadata: JSON.stringify({ pledgeSentiment: 'negative', ...(status && { pledgeStatus: status }) }) }] : undefined); };
    const decide = (status, seen) => send(pledges, 'PUT', '/admin/pledges/7/status', { status, seen: { status: seen } });
    for (const [stored, seen, status, code] of [['rejected', 'pending', 'approved', 409], [null, 'pending', 'approved', 200], ['rejected', 'rejected', 'approved', 200], ['approved', 'pending', 'approved', 200]]) {
        pledge(stored);
        const answer = await decide(status, seen);
        assert.equal(answer.status, code, `${stored} ${seen}`);
        assert.equal(world.asked.some(([sql]) => sql.startsWith('UPDATE feedback')), code === 200);
        if (code === 409) assert.deepEqual([answer.body.now, REFUSED.test(answer.body.error)], [{ status: stored }, true]);
    }
    // a pledge from before the tone was stored: the list works it out from the words, and so does the save
    const { formatPledgeRow } = pledges, row = { pledge: 'I hate this stupid kiosk', metadata: '{}' };
    const shown = formatPledgeRow(row).moderation_status;
    assert.equal(shown, 'pending');
    world.answer = (sql) => (/^\s*SELECT .*metadata FROM feedback/.test(sql) ? [/comment AS pledge/.test(sql) ? row : { metadata: row.metadata }] : undefined);
    assert.equal((await decide('approved', shown)).status, 200);
});

test('Photo Timer takes 0 to 30 seconds, and a theme ID that two admins add at once gets a sentence', async () => {
    clean();
    for (const [seconds, status] of [[0, 200], [30, 200], [31, 400], [3600, 400], [-1, 400], [2.5, 400]]) {
        const answer = await send(routes, 'PUT', '/countdown-management', { countdown_seconds: seconds });
        assert.equal(answer.status, status, String(seconds));
        if (status === 400) assert.equal(answer.body.error, 'Enter a whole number from 0 to 30.');
    }
    const field = { value: '', dataset: { originalValue: '3' }, classList: { add() {}, remove() {}, toggle() {} } }, button = { disabled: true };
    const ctx = vm.createContext({ console, document: { addEventListener() {}, getElementById: (id) => ({ 'timer-countdown-seconds': field, 'save-timer-countdown-btn': button })[id] || null, querySelectorAll: () => [] }, window: {} });
    vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js/countdown.js'), 'utf8'), ctx);
    for (const [typed, off] of [['30', false], ['31', true], ['3600', true], ['0', false], ['3', true]]) {
        field.value = typed;
        ctx.validateTimerCountdown();
        assert.equal(button.disabled, off, typed);
    }
    assert.match(fs.readFileSync(path.join(__dirname, '../../backend/features/admin/routes.js'), 'utf8'), /err\.code === 'ER_DUP_ENTRY'\) return res\.status\(400\)\.json\(\{ error: 'Another overlay already uses this theme ID\. Choose a different one\.' \}\)/);
});

// Each of these pages is opened, somebody else saves, and the page saves. load gives what the page keeps, body what it sends
const FILES = [
    { name: 'form-ui.json', router: routes, url: '/form-ui', load: (got) => got, saved: (got) => got.landingTitle,
        body: (seen, title) => ({ background: '', landingTitle: title, landingSubtitle: '', showLandingPageQRCode: false, ...(seen && { seen: { background: seen.background, landingTitle: seen.landingTitle, landingSubtitle: seen.landingSubtitle } }) }) },
    { name: 'badgeEmailTemplates.json', router: routes, url: '/badge-email-templates', load: (got) => got.templates, saved: (got) => got.templates['feedback-completer'].subject,
        body: (seen, subject, now) => ({ templates: { ...now, 'feedback-completer': { ...now['feedback-completer'], subject }, ...(seen && { seen }) } }) },
    { name: 'visitor-archive-settings.json', router: archive, url: '/settings', view: () => ({ settings: features('archive/visitorSettings').read() }), load: (got) => got.settings, saved: (got) => got.settings.folder,
        body: (seen, folder, now) => ({ ...now, folder, ...(seen && { seen }) }) }
];

test('Start Screen Text, Badge Emails and Visitor Data Archive: a save on an older page is refused, a damaged file is not', async () => {
    for (const { name, router, url, view, load, saved, body } of FILES) {
        clean();
        const [ours, annas, bens] = name.startsWith('visitor') ? ['a', 'b', 'c'].map((folder) => { fs.mkdirSync(at(folder)); return at(folder); }) : ['Ours', 'From Anna', 'From Ben'];
        const get = async () => (view ? view() : (await send(router, 'GET', url)).body);
        const put = (value, seen, now) => send(router, 'PUT', url, body(seen, value, now));
        const fresh = load(await get());
        const newKiosk = await put(ours, fresh, fresh);
        assert.equal(newKiosk.status, 200, `${name}: a new kiosk has no file, ${newKiosk.body.error}`);
        const opened = load(await get());
        assert.equal((await put(annas, null, opened)).status, 200);
        const bytes = fs.readFileSync(at(name));
        const late = await put(bens, opened, opened);
        assert.deepEqual([late.status, REFUSED.test(late.body.error)], [409, true], name);
        assert.deepEqual(fs.readFileSync(at(name)), bytes, name);
        const now = load(await get());
        assert.equal((await put(bens, now, now)).status, 200);
        assert.equal(saved(await get()), bens);
        fs.writeFileSync(at(name), '{"cut');
        forget(name);
        await get();
        const rescue = await put(bens, now, now);
        assert.equal(rescue.status, 200, `${name}: a page from before the trouble can still save its settings, ${rescue.body.error}`);
        assert.equal(saved(await get()), bens);
    }
});

test('Visitor Data Archive: somebody who saves while the folder is checked is not undone', async (t) => {
    clean();
    const settings = features('archive/visitorSettings'), files = features('archive/visitorFiles');
    settings.write(settings.read());
    const opened = settings.read();
    t.mock.method(files, 'folderRealProblem', async () => { settings.write({ ...opened, includePhotos: !opened.includePhotos }); return null; });
    const late = await send(archive, 'PUT', '/settings', { ...opened, leaves: opened.leaves, seen: opened });
    assert.equal(late.status, 409);
    assert.equal(settings.read().includePhotos, !opened.includePhotos);
});

test('Visitor Data Archive: a refused save does not ask for the password first', async (t) => {
    clean();
    const settings = features('archive/visitorSettings'), runner = features('archive/visitorRunner');
    settings.write(settings.read());
    const opened = settings.read();
    settings.write({ ...opened, includePhotos: !opened.includePhotos });
    let asked = 0;
    t.mock.method(runner, 'filesToExpire', async () => (asked++ % 2 ? [{ id: 4, file_size: 10 }] : []));
    const save = (seen) => send(archive, 'PUT', '/settings', { ...opened, keepFiles: { amount: 1, unit: 'months' }, seen });
    const late = await save(opened);
    assert.deepEqual([late.status, late.body.expiring, late.body.changed], [409, undefined, ['includePhotos']]);
    assert.deepEqual((await save(settings.read())).body.expiring, { count: 1, bytes: 10 }, 'and without a clash it does ask');
});

test('Detection settings: only what was changed is saved, and a part is never saved over a damaged file', async () => {
    clean();
    const settings = features('aiops/settings'), NAME = settings.FILE_NAME;
    const save = (body) => send(detection, 'PUT', '/settings', body);
    settings.write(settings.read());
    const opened = settings.read();
    assert.equal((await save({ quietHours: !opened.quietHours })).status, 200);
    assert.equal((await save({ retentionDays: 45, seen: { retentionDays: opened.retentionDays } })).status, 200);
    assert.deepEqual([settings.read().quietHours, settings.read().retentionDays], [!opened.quietHours, 45]);
    const late = await save({ retentionDays: 60, seen: { retentionDays: opened.retentionDays } });
    assert.deepEqual([late.status, late.body.now, settings.read().retentionDays], [409, { retentionDays: 45 }, 45]);
    fs.writeFileSync(at(NAME), '{"cut');
    forget(NAME);
    const part = await save({ quietHours: true, seen: { quietHours: settings.read().quietHours } });
    assert.equal(part.status >= 400, true, 'a part');
    assert.equal(fs.readFileSync(at(NAME), 'utf8'), '{"cut');
    assert.equal((await save({ ...settings.read(), retentionDays: 45 })).status, 200, 'every setting');
    assert.equal(settings.read().retentionDays, 45);
});

test('Detection settings: after a save the window still knows what it shows, so the next save undoes nothing either', async () => {
    clean();
    const settings = features('aiops/settings'), source = fs.readFileSync(path.join(FRONTEND, 'admin/js/incidents.js'), 'utf8').split('\r\n').join('\n');
    settings.write({ ...settings.read(), advisor: { enabled: true, model: 'qwen2.5:3b' } });
    const said = [], form = settings.read(), box = { disabled: false, focus() {} };
    const ctx = vm.createContext({ console, form, said, confirmed: true, escapeHtmlSafe: String, document: { getElementById: () => box, querySelectorAll: () => [], addEventListener() {} }, window: { addEventListener() {} },
        incidentsFetch: async (url, options = {}) => { const answer = await send(detection, options.method || 'GET', url.replace('/api/admin/aiops', ''), options.body ? JSON.parse(options.body) : {}); if (answer.status >= 400) throw new Error(answer.body.error); return JSON.parse(JSON.stringify(answer.body)); } });
    const start = source.indexOf('async function saveIncidentSettings(');
    vm.runInContext(`${fs.readFileSync(path.join(FRONTEND, 'admin/js/uiKit.js'), 'utf8')}
        let incidentsSettingsBusy = false, incidentsDrawerDirty = false, incidentsSettingsData = { settings: JSON.parse(JSON.stringify(form)) }, incidentsDrawerSnapshot = JSON.stringify(form);
        const incidentsIsAdmin = () => true, readIncidentSettings = () => JSON.parse(JSON.stringify(form)), incidentsSettingsStatus = (text, tone) => said.push(tone === 'error' ? text : tone), incidentsConfirmRisk = async () => true, incidentsSavedText = () => 'Saved';
        const loadIncidents = () => {}, renderIncidentDetectors = (data) => { form.detectors = JSON.parse(JSON.stringify(data.settings.detectors)); }, incidentsFieldControl = () => null, fillIncidentSettings = async () => {}, incidentsSaveButtonState = () => {};
        uiFileIsBack = async () => null; uiFileProblem = () => {};
        ${source.slice(start, source.indexOf('\n}\n', start) + 3)}`, ctx);
    settings.write({ ...settings.read(), advisor: { enabled: false, model: 'qwen2.5:3b' }, detectors: { ...settings.read().detectors, spike: { enabled: true, sensitivity: 4 } } }); // somebody else
    form.intervalSeconds = 120;
    await ctx.saveIncidentSettings();
    assert.deepEqual([said.pop(), settings.read().intervalSeconds, settings.read().advisor.enabled], ['saved', 120, false]);
    form.advisor = { enabled: true, model: 'gemma2:2b' };
    await ctx.saveIncidentSettings();
    assert.match(said.pop(), REFUSED);
    assert.deepEqual(settings.read().advisor, { enabled: false, model: 'qwen2.5:3b' }, 'the other one switched the adviser off');
    form.advisor = { enabled: true, model: 'qwen2.5:3b' };
    form.intervalSeconds = 60;
    form.detectors.spike.sensitivity = 5; // the cards were drawn again, so they show what is saved
    await ctx.saveIncidentSettings();
    assert.deepEqual([said.pop(), settings.read().intervalSeconds, settings.read().detectors.spike.sensitivity], ['saved', 60, 5]);
    // the file is cut off and the server started again: the window writes every setting that it shows
    fs.writeFileSync(at(settings.FILE_NAME), '{"cut');
    forget(settings.FILE_NAME);
    form.intervalSeconds = 120;
    await ctx.saveIncidentSettings();
    assert.deepEqual([said.pop(), read(settings.FILE_NAME).intervalSeconds, read(settings.FILE_NAME).detectors.spike.sensitivity, read(settings.FILE_NAME).advisor], ['saved', 120, 5, { enabled: true, model: 'qwen2.5:3b' }]);
});

test('Hardware settings: only the changed parts are saved, and a line that somebody else moved is refused', async () => {
    clean();
    const settings = features('hardware/settings');
    settings.write(settings.read(), settings.readAlerts());
    const opened = settings.read(), lines = settings.readAlerts();
    const lineSave = (alerts) => send(hardware, 'PUT', '/alert-lines', { alerts });
    assert.equal((await lineSave({ ...lines, disk: { warn: 70, critical: 80 } })).status, 200);
    assert.equal((await lineSave({ cpu: { warn: 60, critical: 90 }, seen: { cpu: lines.cpu } })).status, 200);
    assert.deepEqual([settings.readAlerts().disk, settings.readAlerts().cpu], [{ warn: 70, critical: 80 }, { warn: 60, critical: 90 }]);
    const late = await lineSave({ disk: { warn: 50, critical: 95 }, seen: { disk: lines.disk } });
    assert.deepEqual([late.status, settings.readAlerts().disk], [409, { warn: 70, critical: 80 }]);
    const sampling = (body) => send(hardware, 'PUT', '/settings', body);
    assert.equal((await sampling({ ...opened, retentionDays: 45 })).status, 200);
    assert.equal((await sampling({ intervalSeconds: 120, seen: { intervalSeconds: opened.intervalSeconds } })).status, 200);
    assert.deepEqual([settings.read().intervalSeconds, settings.read().retentionDays], [120, 45]);
    assert.equal((await sampling({ retentionDays: 90, seen: { retentionDays: opened.retentionDays } })).status, 409);
    assert.equal(settings.read().retentionDays, 45);
});

test('Start Screen Text and Badge Emails can be saved twice in a row on one page', async () => {
    clean();
    const sent = [], boxes = {};
    const box = (id) => (boxes[id] ||= { id, value: '', hidden: true, innerHTML: '', textContent: '', dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [], querySelector: () => null });
    const ctx = vm.createContext({ console, setTimeout: () => 0, clearTimeout() {}, sessionStorage: { getItem: () => 'system_admin' }, window: { addEventListener() {} }, escapeHtmlSafe: String, kioskPreviewDraft() {},
        document: { getElementById: box, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, removeEventListener() {}, createElement: () => box('made') },
        fetch: async (url, options = {}) => { const answer = await send(routes, options.method || 'GET', url.replace('/api/admin', ''), options.body ? JSON.parse(options.body) : {}); if (options.method) sent.push(answer); return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }; } });
    for (const name of ['uiKit.js', 'formUi.js', 'email.js', 'unsaved.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js', name), 'utf8'), ctx, { filename: name });
    await ctx.loadFormUISettings();
    await send(routes, 'PUT', '/form-ui', { ...(await send(routes, 'GET', '/form-ui')).body, landingTitle: 'From Anna' });
    box('fm-title').value = 'Zero';
    await ctx.saveFormUISettings();
    assert.deepEqual([sent.pop().status, read('form-ui.json').landingTitle], [409, 'From Anna'], 'somebody else was first');
    await ctx.loadFormUISettings();
    for (const title of [' One ', 'Two', 'Three']) {
        box('fm-title').value = title;
        await ctx.saveFormUISettings();
        assert.equal(sent.pop().status, 200, title);
        assert.equal(read('form-ui.json').landingTitle, title.trim());
    }
    vm.runInContext("readCurrentBadgeTemplateForm = () => {}; renderBadgeTemplateForm = () => {}; populateBadgeTemplatePicker = () => {}; prepareBadgeEmailPage = () => {}; const subject = (text) => { badgeTemplateState.templates['feedback-completer'] = { ...badgeTemplateState.templates['feedback-completer'], subject: text }; };", ctx);
    await ctx.loadBadgeEmailTemplates();
    for (const text of [' One ', 'Two', 'Three']) {
        vm.runInContext(`subject('${text}')`, ctx);
        await ctx.saveBadgeEmailTemplates();
        assert.equal(sent.pop().status, 200, text);
        assert.equal(read('badgeEmailTemplates.json')['feedback-completer'].subject, text.trim());
    }
    const now = (await send(routes, 'GET', '/badge-email-templates')).body.templates;
    await send(routes, 'PUT', '/badge-email-templates', { templates: { ...now, 'feedback-completer': { ...now['feedback-completer'], subject: 'From Anna' } } });
    vm.runInContext("subject('Four')", ctx);
    await ctx.saveBadgeEmailTemplates();
    assert.equal(sent.pop().status, 409);
    assert.match(box('badge-template-status').innerHTML + box('badge-template-status').textContent, /This was changed somewhere else/);
});

test('the other pages say what they were opened with', () => {
    const page = (name) => fs.readFileSync(path.join(FRONTEND, 'admin/js', name), 'utf8');
    for (const [name, text] of [['pledgeboard.js', 'seen: { status: pledgeStatusOf('], ['visitorArchive.js', 'vaPutSettings({ ...result.settings, seen: JSON.parse(vaFilledJson) }'],
        ['incidents.js', 'uiOnlyChanged(JSON.parse(incidentsDrawerSnapshot), form, incidentsSettingsData.settings)'], ['hardware.js', 'uiOnlyChanged(hardwareShown.alerts, read.alerts)'], ['hardware.js', 'uiOnlyChanged(hardwareShown, sampling)'],
        ['formUi.js', 'payload.seen = { background: formUiLoaded.background'], ['email.js', 'seen: badgeTemplateState.loaded || {}']]) assert.ok(page(name).includes(text), `${name}: ${text}`);
});
// <Jun Kai end>
