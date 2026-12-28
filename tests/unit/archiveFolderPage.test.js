// Owner: Role 3, Jun Kai.
// Unit tests for the archive folder on the Visitor Data Archive page: what it says about the folder, what Check folder sends,
// and what a save tells. Ready is only for a folder the server has really written into. Also for archive files on a drive that
// did not answer, here and on the Dashboard. The page scripts (visitorArchive.js and dashboardWidgets.js in frontend/admin/js)
// run here as they are, with a stand-in for the page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8');

const API = '/api/admin/visitor-archive';
const OVERVIEW = `GET ${API}/overview`, SETTINGS = `PUT ${API}/settings`, CHECK = `POST ${API}/folder-check`;
const GB = 1024 ** 3;
const AT = '2026-12-26T09:08:00.000Z'; // 5:08 pm in Singapore
const ROOM = '12 GB free of 100 GB.';
const REFUSED = 'The server cannot write into D:\\Archives (EPERM). Choose another folder. Nothing was saved';

// What the server says about a folder. writable is true, as Windows says it for every folder that is there
const look = (folder, more) => ({ path: folder || 'C:\\kiosk\\archives', isDefault: !folder, exists: true, writable: true, willCreate: false, freeBytes: 12 * GB, totalBytes: 100 * GB, problem: null, ...more });
const missing = { exists: false, writable: false, willCreate: true };
const saved = (folder, more) => look(folder, { saved: true, testedAt: AT, ...more });
// a typed folder: the server only asks its drive
const typed = (folder, more) => ({ path: folder, isDefault: false, drive: folder.slice(0, 3), exists: null, writable: null, willCreate: null, freeBytes: 12 * GB, totalBytes: 100 * GB, problem: null, ...more });
const settingsWith = (folder) => ({
    feedback: { enabled: true, keep: { amount: 12, unit: 'months' } }, lostFound: { enabled: true, keep: { amount: 12, unit: 'months' }, onlyResolved: false },
    includePhotos: true, deleteAfterArchive: true, leaves: 'keep', folder, keepFiles: { amount: 0, unit: 'years' },
    automatic: { enabled: false, frequency: 'monthly', dayOfMonth: 1, weekday: 1, everyDays: 30, time: '', enabledAt: null }
});
const overview = (folder, report = saved(folder), more) => ({ success: true, settings: settingsWith(folder), folder: report, running: null, totals: { runs: 0 }, ...more });

// The page script in a small page of its own. answers: what each request gets, a list for one after the other
function openPage(answers = {}) {
    const page = { sent: [], toasts: [], said: [], parts: {}, focused: null };
    const part = (id) => {
        if (page.parts[id]) return page.parts[id];
        const classes = new Set(), attributes = {};
        const el = {
            id, attributes, textContent: '', innerHTML: '', value: '', type: 'text', checked: false, hidden: /^va-(problem|savebar)$/.test(id), disabled: false, dataset: { bound: '1' }, firstElementChild: null, rows: [],
            options: ['12:months', '0:years', 'custom'].map((value) => ({ value })),
            classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name), toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
            setAttribute(name, value) { attributes[name] = value; }, removeAttribute(name) { delete attributes[name]; },
            contains: (other) => id === 'va-settings-fields' && !!other, querySelectorAll: () => [part('va-folder'), part('va-lostfound-resolved')],
            dispatchEvent(event) { page.ctx.vaFormChanged({ type: event.type, target: el }); },
            focus() { page.focused = id; }, closest: () => null // no field here is a custom number
        };
        page.parts[id] = el;
        el.parentElement = id.endsWith('-parent') ? null : part(`${id}-parent`);
        return el;
    };
    page.part = part;
    const all = { [`GET ${API}/runs`]: { success: true, runs: [] }, [`GET ${API}/unused-photos`]: { success: true, state: 'none', count: 0 }, [`POST ${API}/settings/review`]: { success: true, warnings: [] }, ...answers };
    const fetch = async (url, { method, body }) => {
        const key = `${method} ${url.split('?')[0]}`;
        page.sent.push(body ? [key, JSON.parse(body)] : [key]);
        let answer = all[key];
        if (Array.isArray(answer)) answer = answer.length > 1 ? answer.shift() : answer[0];
        if (typeof answer === 'function') answer = await answer();
        if (answer instanceof Error) throw answer;
        const { status = 200, ...data } = JSON.parse(JSON.stringify(answer));
        return { ok: status < 400, status, json: async () => data };
    };
    part('va-lostfound-resolved').type = 'checkbox';
    page.ctx = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { debug() {}, log() {}, warn() {}, error() {} }, fetch, setTimeout: () => 0, clearTimeout() {},
        sessionStorage: { getItem: () => 'junkai' }, showNotification: (text, kind) => page.toasts.push([kind, text]), Event: class { constructor(type) { this.type = type; } },
        uiPill: (tone, word) => `${tone} ${word}`, uiIcon: () => '', escapeHtmlSafe: String, uiFileIsBack: async () => null,
        uiFileProblem: (id, problem) => Object.assign(part(id), { textContent: problem || '', hidden: !problem }),
        document: { activeElement: null, getElementById: part, querySelector: () => null, querySelectorAll: () => [] }
    });
    vm.runInContext(source, page.ctx, { filename: 'visitorArchive.js' });
    page.ctx.vaAnnounce = (text) => page.said.push(text);
    page.status = () => [part('va-folder-status-pill').innerHTML, part('va-folder-status-text').textContent];
    page.asked = (key) => page.sent.filter(([asked]) => asked === key).map(([, body]) => body);
    page.settle = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };
    page.do = async (name) => { page.ctx[name](); await page.settle(); };
    page.load = () => page.do('vaLoad');
    page.type = (folder) => {
        part('va-folder').value = folder;
        page.ctx.vaFormChanged({ type: 'input', target: part('va-folder') });
    };
    return page;
}
// the page after it was opened with this folder saved
async function opened(folder, answers = {}, report = undefined, more = {}) {
    const page = openPage({ [OVERVIEW]: overview(folder, report, more), ...answers });
    await page.load();
    return page;
}
const statusOf = (folder) => {
    const page = openPage();
    page.ctx.vaRenderFolderStatus(folder);
    return page.status();
};
const NOT_CHECKED = ['muted Not checked', 'Press Check folder to see how much room is free. The folder is tested when you save.'];
const READY = ['ok Ready', `The server last wrote a file here on 26 Dec 2026, 5:08 pm. ${ROOM}`];
const DRIVE = (letter) => ['info Not tested yet', `The drive ${letter}:\\ is there. ${ROOM} The folder is tested when you save.`];
const FOUND = ['info Found', `The folder is there. ${ROOM} It is tested when you save.`];

test('every state of the folder has its own words', () => {
    for (const [folder, pill, words] of [
        [null, ...NOT_CHECKED],
        [{ checking: true }, 'muted Checking', 'Checking the folder can take a few seconds.'],
        [saved('D:\\Archives', { problem: 'D:\\Archives did not answer within 5 seconds' }), 'down Problem', 'D:\\Archives did not answer within 5 seconds.'],
        [saved('D:\\Archives'), ...READY],
        [saved(''), 'ok Ready', `Default folder. The server last wrote a file here on 26 Dec 2026, 5:08 pm. ${ROOM}`],
        [saved('D:\\Archives', { testedAt: null }), 'muted Not tested yet', `The folder is there. ${ROOM} Press Check folder to test it.`],
        [saved('', { testedAt: null }), 'muted Not tested yet', `Default folder. The folder is there. ${ROOM} Press Check folder to test it.`],
        [saved('D:\\Archives', { ...missing, testedAt: null }), 'muted Not tested yet', `The folder is not there yet. ${ROOM} Press Check folder to test it.`],
        // it was tested, and somebody deleted it after that
        [saved('D:\\Archives', missing), 'muted Not tested yet', `The folder is not there any more. ${ROOM} Press Check folder to test it.`],
        [typed('D:\\Archives'), ...DRIVE('D')],
        [typed('D:\\Archives', { freeBytes: null, totalBytes: null }), 'info Not tested yet', 'It is not known how much room is free on the drive D:\\. The folder is tested when you save.'],
        [typed('D:\\Archives', { problem: 'The drive D:\\ cannot be reached (EIO).' }), 'down Problem', 'The drive D:\\ cannot be reached (EIO).'],
        [look('D:\\Archives'), ...FOUND],
        [look('D:\\Archives', missing), 'info Will be created', `The folder is not there yet. ${ROOM} It is tested when you save.`],
        [look(''), 'info Found', `Default folder. The folder is there. ${ROOM} It is tested when you save.`],
        // the free room is not known: nothing is said about it, and never "0 B"
        [saved('D:\\Archives', { freeBytes: null, totalBytes: null }), 'ok Ready', 'The server last wrote a file here on 26 Dec 2026, 5:08 pm.'],
        [look('D:\\Archives', { freeBytes: null, totalBytes: null }), 'info Found', 'The folder is there. It is tested when you save.']
    ]) assert.deepEqual(statusOf(folder), [pill, words], JSON.stringify(folder));
});

test('Ready is only for a saved folder that is there, was written into and has no problem', () => {
    let ready = 0;
    for (const isSaved of [true, false, undefined]) for (const exists of [true, false]) for (const testedAt of [AT, null, undefined]) for (const problem of ['It refuses files.', null]) for (const writable of [true, false]) {
        const [pill, words] = statusOf(look('D:\\Archives', { saved: isSaved, exists, writable, willCreate: !exists, testedAt, problem }));
        const proven = isSaved === true && exists && !!testedAt && !problem;
        assert.equal(pill === 'ok Ready', proven, `${pill} ${words}`);
        assert.equal(pill.startsWith('ok '), proven, 'no other green pill');
        if (!proven) assert.doesNotMatch(`${pill} ${words}`, /ready|writable|last wrote/i);
        if (!isSaved && !problem) assert.match(words, /\. It is tested when you save\.$/);
        ready += proven;
    }
    assert.equal(ready, 2);
    assert.doesNotMatch(source, /\bwritable\b/i, 'the page does not use the answer that Windows gives for every folder');
});

test('opening the page only asks, and says when the server last wrote into the saved folder', async () => {
    const page = await opened('D:\\Archives');
    assert.deepEqual(page.status(), READY);
    assert.deepEqual([page.part('va-folder-value').textContent, page.part('va-folder-hint').textContent], ['12 GB free', 'D:\\Archives']);
    assert.deepEqual(page.sent.filter(([key]) => !key.startsWith('GET ')), [], 'no test is started');
    assert.deepEqual((await opened('', {}, saved('', { testedAt: null }))).status(), ['muted Not tested yet', `Default folder. The folder is there. ${ROOM} Press Check folder to test it.`]);
});

test('a typed folder is not tested yet, and never Ready', async () => {
    const page = await opened('D:\\Archives', { [CHECK]: [{ success: true, folder: typed('E:\\Refuses') }, { success: true, folder: look('') }] });
    page.type('E:\\Refuses ');
    assert.deepEqual(page.status(), NOT_CHECKED);
    await page.do('vaCheckFolder');
    assert.deepEqual(page.asked(CHECK), [{ folder: 'E:\\Refuses' }]);
    assert.deepEqual(page.status(), DRIVE('E'));
    await page.load();
    assert.deepEqual(page.status(), DRIVE('E'), 'a refresh keeps the answer');
    page.type('D:\\Archives');
    assert.deepEqual(page.status(), READY, 'the saved one is typed again');
    page.type('E:\\Refuses');
    assert.deepEqual(page.status(), DRIVE('E'));
    // the default folder is not the saved one here
    await page.do('vaUseDefaultFolder');
    assert.deepEqual(page.asked(CHECK)[1], { folder: '' });
    assert.deepEqual(page.status(), ['info Found', `Default folder. The folder is there. ${ROOM} It is tested when you save.`]);
    assert.equal(page.asked(OVERVIEW).length, 2, 'a look changes nothing, so the page is not loaded again');
});

test('the saved folder is tested by the server, and no path is sent', async () => {
    for (const folder of ['D:\\Archives', '']) {
        const before = overview(folder, saved(folder, { testedAt: null })), after = overview(folder);
        const page = await opened(folder, { [OVERVIEW]: [before, after], [CHECK]: { success: true, folder: saved(folder) } });
        assert.equal(page.status()[0], 'muted Not tested yet');
        await page.do(folder ? 'vaCheckFolder' : 'vaUseDefaultFolder');
        assert.deepEqual(page.asked(CHECK), [{ saved: true }]);
        assert.equal(page.status()[0], 'ok Ready');
        assert.equal(page.asked(OVERVIEW).length, 2, 'the page is loaded again');
        assert.equal(page.part('va-folder-check').disabled, false);
    }
});

test('a saved folder that refuses the test file is a problem, also on the tile', async () => {
    const refused = saved('D:\\Archives', { problem: 'The server cannot write into D:\\Archives (EPERM)' });
    let load;
    const page = await opened('D:\\Archives', { [OVERVIEW]: [overview('D:\\Archives'), () => new Promise((resolve) => { load = () => resolve(overview('D:\\Archives', refused)); })], [CHECK]: { success: true, folder: refused } });
    assert.deepEqual(page.status(), READY);
    await page.do('vaCheckFolder');
    const said = ['down Problem', 'The server cannot write into D:\\Archives (EPERM).'];
    assert.deepEqual(page.status(), said, 'before the page is loaded again');
    page.type('D:\\Arch');
    page.type('D:\\Archives');
    assert.deepEqual(page.status(), said, 'the answer is kept');
    load();
    await page.settle();
    assert.deepEqual([page.status(), page.part('va-folder-value').textContent], [said, 'Not usable']);
});

test('a refresh while the folder is tested does not bring back Ready', async () => {
    let answer;
    const page = await opened('D:\\Archives', { [CHECK]: () => new Promise((resolve) => { answer = resolve; }) });
    await page.do('vaCheckFolder');
    assert.deepEqual([page.status()[0], page.part('va-folder-check').disabled], ['muted Checking', true]);
    await page.load();
    assert.equal(page.status()[0], 'muted Checking');
    answer({ success: true, folder: saved('D:\\Archives', { problem: 'It refuses files.' }) });
    await page.settle();
    assert.equal(page.part('va-folder-check').disabled, false);
});

test('a check that gets no answer says so, and the next refresh knows the saved folder again', async () => {
    const page = await opened('D:\\Archives', { [CHECK]: [new Error('offline'), { status: 503, success: false, error: 'The archive settings file could not be opened just now.' }] });
    await page.do('vaCheckFolder');
    assert.deepEqual(page.status(), ['down Problem', 'Could not check the folder: The server did not answer. Check that it is running.']);
    assert.equal(vm.runInContext('vaData.folder.path', page.ctx), 'D:\\Archives', 'the Archive window still shows where the file goes');
    await page.load();
    assert.deepEqual(page.status(), READY);
    await page.do('vaCheckFolder');
    assert.deepEqual(page.status(), ['down Problem', 'Could not check the folder: The archive settings file could not be opened just now.']);
    page.type('E:\\New');
    await page.do('vaCheckFolder');
    await page.load();
    assert.equal(page.status()[0], 'down Problem', 'nothing else is known about a typed one');
});

// types a folder and saves it
async function saveFolder(page, folder) {
    page.type(folder);
    await page.do('vaSaveSettings');
}

test('a save that worked says that a test file was written, and shows the folder at once', async () => {
    const answer = (more) => ({ success: true, settings: settingsWith('E:\\New'), warnings: [], folder: saved('E:\\New', { testedNow: true }), ...more });
    for (const [more, text] of [
        [{}, 'Archive settings saved. A test file was written into the archive folder.'],
        [{ expired: { count: 1 } }, 'Archive settings saved. 1 archive file deleted. A test file was written into the archive folder.'],
        [{ expired: { count: 1200 } }, 'Archive settings saved. 1,200 archive files deleted. A test file was written into the archive folder.'],
        // a server from before this change says nothing about the folder, so neither does the page
        [{ folder: undefined }, 'Archive settings saved.'],
        [{ folder: saved('E:\\New', { testedNow: false }) }, 'Archive settings saved.'],
        // a wrong letter in the name would make a new folder, so the message says that one was made and where
        [{ folder: saved('E:\\New', { testedNow: true, made: true }) }, 'Archive settings saved. The archive folder was not there, so the server made it: E:\\New'],
        [{ folder: saved('E:\\New', { testedNow: true, made: false }) }, 'Archive settings saved. A test file was written into the archive folder.']
    ]) {
        const page = await opened('D:\\Archives', { [SETTINGS]: answer(more), [OVERVIEW]: [overview('D:\\Archives'), () => new Promise(() => {})] });
        await saveFolder(page, 'E:\\New');
        assert.equal(page.asked(SETTINGS)[0].folder, 'E:\\New');
        assert.deepEqual([page.toasts, page.said.at(-1)], [[['success', text]], text]);
        assert.deepEqual(page.status(), more.folder === undefined && 'folder' in more ? NOT_CHECKED : READY, 'also when the refresh is slow');
        assert.equal(page.part('va-folder').value, 'E:\\New');
    }
});

test('settings that are kept while the same folder refuses the test file are no green success', async () => {
    const report = saved('D:\\Archives', { problem: 'The server cannot write into D:\\Archives (EPERM). Choose another folder' });
    for (const [expired, middle, made] of [[undefined, ''], [{ count: 3 }, ' 3 archive files deleted.'], [undefined, '', true]]) {
        const page = await opened('D:\\Archives', { [SETTINGS]: { success: true, settings: settingsWith('D:\\Archives'), warnings: [], expired, folder: { ...report, made } }, [OVERVIEW]: [overview('D:\\Archives'), overview('D:\\Archives', report)] });
        page.part('va-lostfound-resolved').checked = true;
        await page.do('vaSaveSettings');
        const text = `Archive settings saved.${middle} The archive folder has a problem, see Storage.`;
        assert.deepEqual([page.toasts, page.said.at(-1)], [[['warning', text]], text]);
        assert.deepEqual(page.status(), ['down Problem', 'The server cannot write into D:\\Archives (EPERM). Choose another folder.']);
    }
});

test('settings that are kept while the server could not test the folder: the message says why, and the last test still counts', async () => {
    const why = 'The folder could not be tested, because the database did not answer. Try again in a minute.', report = saved('D:\\Archives');
    const page = await opened('D:\\Archives', { [SETTINGS]: { success: true, settings: settingsWith('D:\\Archives'), warnings: [], folder: { ...report, testedNow: false, notTested: why } }, [OVERVIEW]: [overview('D:\\Archives'), overview('D:\\Archives', report)] });
    page.part('va-lostfound-resolved').checked = true;
    await page.do('vaSaveSettings');
    const text = `Archive settings saved. ${why}`;
    assert.deepEqual([page.toasts, page.said.at(-1)], [[['warning', text]], text]);
});

test('a save that lost against another one says so, and nothing looks saved', async () => {
    const lost = 'Somebody else changed the archive settings while the folder was tested. Those are kept, and nothing of yours was saved. Load the page again (F5) to see them.';
    const busy = 'Another save of the archive settings is being tested just now, so this one was not saved. Try again in a few seconds.';
    for (const [answer, asked, toasts] of [[{ changed: [], error: lost }, [{ title: 'Nothing was saved', message: lost }], []], [{ error: busy }, [], [['error', `Could not save the settings: ${busy}`]]]]) {
        const page = await opened('C:\\Old', { [SETTINGS]: { status: 409, success: false, ...answer } }), boxes = [];
        page.ctx.uiAlert = (box) => boxes.push({ ...box });
        await saveFolder(page, 'E:\\New');
        assert.deepEqual([boxes, page.toasts, page.part('va-folder').value, page.part('va-savebar').hidden, vm.runInContext('vaData.settings.folder', page.ctx)], [asked, toasts, 'E:\\New', false, 'C:\\Old']);
    }
});

test('a save of which only the folder stayed: the page shows what is saved now, says it in a box and keeps the words in Storage', async () => {
    const STAYS = 'The server refused this folder but could not put the old one back, so this one is saved now.';
    const folder = { ...saved('E:\\New'), testedAt: null, problem: STAYS, failed: true };
    const page = await opened('C:\\Old', { [SETTINGS]: { status: 500, success: false, title: 'Only the new folder was saved', error: 'Your other changes are not.', settings: settingsWith('E:\\New'), folder }, [OVERVIEW]: [overview('C:\\Old'), overview('E:\\New', folder)] }), boxes = [];
    page.ctx.uiAlert = (box) => boxes.push({ ...box });
    await saveFolder(page, 'E:\\New');
    assert.deepEqual([boxes, page.toasts], [[{ title: 'Only the new folder was saved', message: 'Your other changes are not.' }], []]);
    for (let n = 0; n < 2; n++) {
        assert.deepEqual([page.part('va-folder').value, page.part('va-savebar').hidden, vm.runInContext('vaData.settings.folder', page.ctx), page.status()[1]], ['E:\\New', true, 'E:\\New', STAYS]);
        await page.load();
    }
});

test('a save without an answer: the page does not claim that nothing was saved', async () => {
    const page = await opened('C:\\Old', { [SETTINGS]: new Error('offline') }), boxes = [];
    page.ctx.uiAlert = (box) => boxes.push({ ...box });
    await saveFolder(page, 'E:\\New');
    assert.deepEqual([boxes, page.toasts], [[{ title: 'It is not known what is saved', message: 'The server did not answer, so your changes may or may not be saved. When it runs again, load the page (F5) and look at the settings.' }], []]);
});

test('a refused folder stays in the box with the reason, through every refresh', async () => {
    const page = await opened('C:\\Old', { [CHECK]: { success: true, folder: typed('D:\\Archives') }, [SETTINGS]: { status: 400, success: false, field: 'folder', error: REFUSED } });
    page.type('D:\\Archives');
    await page.do('vaCheckFolder');
    assert.deepEqual(page.status(), DRIVE('D'));
    await page.do('vaSaveSettings');
    const stays = () => assert.deepEqual([page.part('va-folder').value, page.status()], ['D:\\Archives', ['down Problem', `${REFUSED}.`]]);
    stays();
    assert.deepEqual([page.focused, page.part('va-folder').attributes['aria-invalid'], page.part('va-savebar').hidden, page.toasts], ['va-folder', 'true', false, []]);
    for (let i = 0; i < 3; i++) await page.load();
    stays();
    page.type('D:\\Arch');
    assert.deepEqual(page.status(), NOT_CHECKED);
    page.type('D:\\Archives');
    stays();
    await page.do('vaDiscardSettings');
    assert.deepEqual([page.part('va-folder').value, page.status(), page.part('va-savebar').hidden], ['C:\\Old', READY, true], 'Discard goes back to the folder that is saved');
});

test('a file whose folder did not answer is not called missing', async () => {
    const run = (exists) => ({ id: 7, status: 'done', startedAt: AT, counts: { feedback: 3 }, file: { name: 'a.zip', size: 5, state: 'present', exists } });
    const page = openPage();
    const row = (exists) => page.ctx.vaRunRow(run(exists));
    assert.match(row(false), />File missing</);
    assert.match(row(false), / disabled>/);
    assert.match(row(null), />Not known if the file is there</);
    assert.doesNotMatch(row(null), /missing| disabled>/);
    assert.doesNotMatch(row(true), /missing|not known| disabled>/i);
    // a file that was not found is not worth keeping, an unknown one is
    for (const [exists, keeps] of [[null, true], [true, true], [false, false]]) {
        const other = openPage({ [`POST ${API}/runs/7/verify`]: { success: true, ok: false, problems: ['It could not be read.'], run: run(exists) } });
        other.ctx.vaVerify(7, other.part('button'));
        await other.settle();
        assert.equal(/Do not delete it\.$/.test(other.toasts[0][1]), keeps, String(exists));
    }
});

test('the tile says that the last test failed, not that the folder cannot be used', async () => {
    const sentence = 'On 26 Dec 2026, 2:10 am the server could not use the folder D:\\Archives: no permission. Press Check folder to test it again.';
    for (const [more, value] of [[{ problem: sentence, failed: true }, 'Last test failed'], [{ problem: 'The folder D:\\Archives did not answer within 5 seconds.' }, 'Not usable']]) {
        const page = await opened('D:\\Archives', {}, saved('D:\\Archives', more));
        assert.deepEqual(page.status(), ['down Problem', more.problem]);
        assert.deepEqual([page.part('va-folder-value').textContent, page.part('va-folder-hint').textContent, page.part('va-folder-fact').classList.contains('is-problem')], [value, more.problem, true]);
    }
});

// the number of archive files on the Dashboard, by the real script of its widgets
async function widget(totals) {
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '',
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, automatic: { enabled: false }, totals }) })
    });
    vm.runInContext(`${fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'dashboardWidgets.js'), 'utf8')}\nthis.widgets = dashboardWidgets;`, context);
    const it = { type: 'archive', size: 'M' };
    await context.widgets.load(context.widgets.needsOf(it));
    const html = context.widgets.html(it, { w: 400, h: 170 }, 'Archive');
    assert.equal(html.split('<div').length, html.split('</div>').length, 'every box is closed');
    return html.slice(html.indexOf('wg-stats')).replace(/^[^>]*>/, '').replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').trim();
}

test('files on a drive that did not answer are neither kept nor missing, on the page and on the Dashboard', async () => {
    const line = openPage().ctx.vaHistoryTotals;
    for (const [totals, words, tile] of [
        [{ runs: 3, files: 0, bytes: 0, missing: 0, unchecked: 12 }, '3 archives · 12 files could not be checked', '12 files not checked'],
        [{ runs: 1, files: 0, bytes: 0, missing: 0, unchecked: 1 }, '1 archive · 1 file could not be checked', '1 file not checked'],
        [{ runs: 20, files: 3, bytes: 5 * GB, missing: 2, unchecked: 12 }, '20 archives · 3 files kept (5.0 GB) · 2 files not found on the disk · 12 files could not be checked', '3 files kept 12 files not checked'],
        // when every file was looked at, everything is as before
        [{ runs: 2, files: 1, bytes: 5 * GB, missing: 0 }, '2 archives · 1 file kept (5.0 GB)', '1 file kept 5.0 GB on the disk'],
        [{ runs: 2, files: 0, bytes: 0, missing: 0 }, '2 archives · no files kept', '0 files kept 0 B on the disk']
    ]) assert.deepEqual([line(totals), await widget(totals)], [words, tile]);
});

test('the words are plain: no dashes and nothing half filled in', () => {
    const reports = [null, { checking: true }, saved(''), saved('D:\\Archives', { testedAt: null }), saved('', missing), look(''), look('D:\\Archives', missing), typed('D:\\Archives'), typed('D:\\Archives', { freeBytes: null })];
    for (const text of reports.map((report) => statusOf(report).join(' '))) assert.doesNotMatch(text, /[\u2010-\u2015]|\w-\w|undefined|NaN|null/, text);
});
// <Jun Kai end>
