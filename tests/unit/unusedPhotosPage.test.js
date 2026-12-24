// Owner: Role 3, Jun Kai.
// Unit tests for the line about photos that belong to no submission on the Visitor Data Archive page: its words, when the
// page asks for it, and the delete dialog. The page script (frontend/admin/js/visitorArchive.js) runs here as it is, with
// a stand-in for the page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const source = fs.readFileSync(path.join(ADMIN, 'js', 'visitorArchive.js'), 'utf8');
const html = fs.readFileSync(path.join(ADMIN, 'admin.html'), 'utf8').replace(/\r\n/g, '\n');

const LINE = '/api/admin/visitor-archive/unused-photos';
const SOME = { success: true, state: 'some', count: 12, bytes: 35651584, oldest: '2026-11-02T17:30:00.000Z', newest: '2026-12-13T15:59:59.000Z' };
const RESULT = { success: true, total: 12, deleted: 12, failed: 0, code: null, kept: 0, left: 0, stopped: null };

// The page script in a small page of its own. answers: what each request gets, a list for one after the other
function openPage(answers = {}) {
    const page = { asked: [], toasts: [], focused: null, now: Date.parse('2026-12-23T04:00:00.000Z'), parts: {} };
    const part = (id) => {
        if (page.parts[id]) return page.parts[id];
        const classes = new Set(id === 'visitor-archive-page' ? ['active'] : []);
        const el = {
            id, textContent: '', value: '', hidden: /^va-unused(-error)?$/.test(id), disabled: false, open: false, dataset: {}, listeners: {}, firstElementChild: null,
            classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
            setAttribute() {}, removeAttribute() {}, select() {},
            focus() { page.focused = id; },
            addEventListener(name, run) { el.listeners[name] = run; },
            getClientRects: () => (el.hidden ? [] : [{}]),
            showModal() { el.open = true; },
            close() { el.open = false; el.listeners.close(); }
        };
        page.parts[id] = el;
        return el;
    };
    page.part = part;
    page.text = (id) => part(id).textContent;
    const fetch = async (url, { method, body }) => {
        const key = `${method} ${url.split('?')[0]}`;
        page.asked.push(body ? [key, JSON.parse(body)] : [key]);
        let answer = answers[key];
        if (Array.isArray(answer)) answer = answer.length > 1 ? answer.shift() : answer[0];
        if (typeof answer === 'function') answer = await answer();
        if (answer instanceof Error) throw answer;
        const { status = 200, ...data } = answer;
        return { ok: status < 400, status, json: async () => data };
    };
    class FakeDate extends Date {
        constructor(...given) { super(...(given.length ? given : [page.now])); }
        static now() { return page.now; }
    }
    page.ctx = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { debug() {}, log() {}, warn() {}, error() {} }, Date: FakeDate, fetch, setTimeout: () => 0, clearTimeout() {},
        sessionStorage: { getItem: () => 'junkai' }, showNotification: (text, kind) => page.toasts.push([kind, text]),
        document: { activeElement: null, getElementById: part, querySelector: () => null, querySelectorAll: () => [], contains: () => true }
    });
    vm.runInContext(source, page.ctx, { filename: 'visitorArchive.js' });
    // the other parts of the page are drawn from the overview and have nothing to do with the photos
    for (const name of ['vaBind', 'vaApplyLimits', 'vaArmViewLock', 'vaRenderSummary', 'vaSyncForm', 'vaRenderFormMeta', 'vaRenderHistory', 'vaCheckWatched', 'vaStartPolling']) page.ctx[name] = () => {};
    page.count = (key) => page.asked.filter(([asked]) => asked === key).length;
    page.settle = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };
    page.load = async (manual) => { page.ctx.vaLoad(manual); await page.settle(); };
    page.send = async (password) => {
        part('va-unused-password').value = password;
        page.ctx.vaSubmitUnused({ preventDefault() {} });
        await page.settle();
    };
    return page;
}
const OVERVIEW = 'GET /api/admin/visitor-archive/overview';
const withLine = (line, more) => ({ [OVERVIEW]: { success: true, running: null }, 'GET /api/admin/visitor-archive/runs': { success: true, runs: [] }, [`GET ${LINE}`]: line, ...more });
const words = (answer) => openPage().ctx.vaUnusedText(answer);

test('the line says how many, how large, since when and why', () => {
    assert.equal(words(SOME), '12 photos (34 MB) belong to no submission, the oldest from 3 Nov 2026. Usually the photo was saved, but the submission after it did not go through.');
    assert.equal(words({ ...SOME, count: 1, bytes: 1100000 }), '1 photo (1.0 MB) from 3 Nov 2026 belongs to no submission. Usually the photo was saved, but the submission after it did not go through.');
    assert.equal(words({ state: 'tooMany', count: 1400, older: 2000 }), '1,400 of 2,000 photos older than 7 days belong to no submission. That is more than half, so nothing can be deleted here: '
        + 'the kiosk may be using a wrong or older database. Check first that the Feedback page shows the submissions you expect, the newest ones too. If it does, or if the submissions were cleared on purpose, '
        + 'ask the person who looks after the kiosk PC. Do not delete files in the uploads folder yourself.');
    // a new kiosk: nothing is wrong, there is only little to compare with
    assert.equal(words({ state: 'tooMany', count: 1, older: 1 }), '1 of 1 photo older than 7 days belongs to no submission. There are too few photos yet to be sure, so nothing can be deleted here for now.');
    assert.match(words({ state: 'tooMany', count: 9, older: 9 }), /too few photos yet/);
    assert.match(words({ state: 'tooMany', count: 6, older: 10 }), /wrong or older database/);
    assert.equal(words({ state: 'busy' }), 'Photos that belong to no submission are counted after the archive has finished.');
    assert.equal(words({ state: 'none', count: 0 }), '');
});

test('only a clear "none" hides the line: every answer that is not understood says that it could not be checked', () => {
    for (const answer of [{ state: 'unknown' }, {}, { state: null }, { state: 'something new' }]) {
        assert.equal(words(answer), 'It could not be checked whether there are photos that belong to no submission. Press Refresh to try again.');
    }
});

test('what the delete did is told with every number that is not zero', () => {
    const { vaUnusedResult } = openPage().ctx;
    const tell = (more) => vaUnusedResult({ ...RESULT, ...more });
    assert.equal(tell(), '12 photos were deleted');
    assert.equal(tell({ total: 1, deleted: 1 }), '1 photo was deleted');
    assert.equal(tell({ deleted: 10, failed: 2, code: 'EBUSY' }), '10 photos were deleted. 2 could not be deleted (EBUSY), try again later');
    assert.equal(tell({ deleted: 9, kept: 1, left: 2, stopped: 'ECONNRESET' }), '9 photos were deleted. 1 was kept, because it is in use now or was changed lately. 2 were kept, because the database stopped answering');
    assert.equal(tell({ deleted: 0, kept: 2, failed: 9, code: 'EPERM', left: 1, stopped: 'ECONNRESET' }),
        'No photo was deleted. 9 could not be deleted (EPERM), try again later. 2 were kept, because they are in use now or were changed lately. 1 was kept, because the database stopped answering');
});

test('the line and its button are only there when such photos exist', async () => {
    const page = openPage(withLine(SOME));
    assert.equal(page.part('va-unused').hidden, true, 'before the first answer');
    await page.load();
    assert.deepEqual([page.part('va-unused').hidden, page.part('va-unused-btn').hidden], [false, false]);
    assert.match(page.text('va-unused-text'), /^12 photos/);
    for (const [line, hidden, button] of [
        [{ success: true, state: 'none', count: 0 }, true, true], [{ success: true, state: 'tooMany', count: 9, older: 10 }, false, true],
        [{ success: true, state: 'unknown' }, false, true], [{ status: 500, success: false, error: 'no' }, false, true], [new Error('offline'), false, true]
    ]) {
        const other = openPage(withLine(line));
        await other.load();
        assert.deepEqual([other.part('va-unused').hidden, other.part('va-unused-btn').hidden], [hidden, button], JSON.stringify(line));
        other.ctx.vaOpenUnused();
        assert.equal(other.part('va-unused-dialog').open, false, 'no dialog without photos that may go');
    }
});

test('the page asks when it opens, every 10 minutes, after Refresh and after an archive, not every 30 seconds', async () => {
    const overview = { success: true, running: null };
    const page = openPage(withLine(SOME, { [OVERVIEW]: () => ({ ...overview }) }));
    const line = `GET ${LINE}`;
    await page.load();
    assert.equal(page.count(line), 1);
    for (let i = 1; i < 20; i++) { page.now += 30000; await page.load(); }
    assert.equal(page.count(line), 1, 'after 9 and a half minutes');
    page.now += 30000;
    await page.load();
    assert.equal(page.count(line), 2, 'after 10 minutes');
    await page.load(true);
    assert.equal(page.count(line), 3, 'after Refresh');
    overview.running = { runId: 5 };
    await page.load();
    await page.load();
    assert.equal(page.count(line), 3, 'an archive runs');
    overview.running = null;
    await page.load();
    assert.equal(page.count(line), 4, 'it has finished');
    page.now -= 24 * 60 * 60 * 1000;
    await page.load();
    assert.equal(page.count(line), 5, 'the clock of the PC was set back');
});

test('a click on Refresh while the page is loading by itself still asks', async () => {
    let answer = null;
    const overview = { success: true, running: null };
    const page = openPage(withLine(SOME, { [OVERVIEW]: () => (answer === null ? overview : new Promise((resolve) => { answer = () => resolve(overview); })) }));
    await page.load();
    page.now += 30000;
    answer = false;
    await page.load(); // the overview of this round is not there yet
    await page.load(true);
    assert.equal(page.count(`GET ${LINE}`), 1);
    answer();
    await page.settle();
    assert.equal(page.count(`GET ${LINE}`), 2);
    answer();
    await page.settle();
    assert.equal(page.count(`GET ${LINE}`), 2, 'once, not with every load that was waiting');
});

test('a line that waits for the end of an archive asks again with the next round', async () => {
    const page = openPage(withLine([{ success: true, state: 'busy' }, { success: true, state: 'busy' }, SOME]));
    for (const said of [/^Photos that belong to no submission are counted after the archive/, /^Photos that belong/, /^12 photos/, /^12 photos/]) {
        await page.load();
        assert.match(page.text('va-unused-text'), said);
        page.now += 3000;
    }
    assert.equal(page.count(`GET ${LINE}`), 3);
});

test('the page draws only the newest answer when it is asked again in the meantime', async () => {
    const waiting = [];
    const page = openPage(withLine(() => new Promise((resolve) => { waiting.push(resolve); })));
    page.ctx.vaLoadUnused();
    page.ctx.vaLoadUnused();
    page.ctx.vaLoadUnused();
    await page.settle();
    assert.equal(waiting.length, 1, 'one question at a time');
    waiting[0](SOME);
    await page.settle();
    assert.equal(page.part('va-unused').hidden, true, 'the first answer is out of date');
    assert.equal(waiting.length, 2);
    waiting[1]({ success: true, state: 'none', count: 0 });
    await page.settle();
    assert.deepEqual([page.part('va-unused').hidden, waiting.length], [true, 2]);
});

test('the dialog shows the numbers, asks for the password and sends the number that was shown', async () => {
    const page = openPage(withLine([SOME, { ...SOME, count: 15 }, { success: true, state: 'none', count: 0 }], { [`DELETE ${LINE}`]: RESULT }));
    await page.load();
    page.ctx.document.activeElement = page.part('va-unused-btn');
    page.ctx.vaOpenUnused();
    assert.equal(page.part('va-unused-dialog').open, true);
    assert.deepEqual([page.text('va-unused-count'), page.text('va-unused-dates'), page.focused], ['12 photos, 34 MB', 'Saved between 3 Nov 2026 and 13 Dec 2026', 'va-unused-password']);
    await page.send('');
    assert.equal(page.text('va-unused-password-hint'), 'Enter your password.');
    assert.equal(page.count(`DELETE ${LINE}`), 0);
    // the line changes behind the open dialog, but the administrator agreed to 12
    page.ctx.vaLoadUnused();
    await page.settle();
    assert.match(page.text('va-unused-text'), /^15 photos/);
    await page.send('secret');
    assert.deepEqual(page.asked.filter(([key]) => key.startsWith('DELETE')), [[`DELETE ${LINE}`, { password: 'secret', count: 12 }]]);
    assert.deepEqual(page.toasts, [['success', '12 photos were deleted']]);
    assert.deepEqual([page.part('va-unused-dialog').open, page.part('va-unused').hidden, page.part('va-unused-password').value], [false, true, '']);
    assert.equal(page.focused, 'va-history-title', 'the button is gone, so the focus goes to the history');
    assert.equal(page.count(`GET ${LINE}`), 3, 'the line is asked for again');
});

test('the dates in the dialog are one date when all photos are from the same day in Singapore', async () => {
    const page = openPage(withLine({ ...SOME, count: 1, newest: '2026-11-03T15:59:59.000Z' }));
    await page.load();
    page.ctx.vaOpenUnused();
    assert.deepEqual([page.text('va-unused-count'), page.text('va-unused-dates')], ['1 photo, 34 MB', 'Saved on 3 Nov 2026']);
});

test('after a delete that left some photos the line stays, and the focus goes back to its button', async () => {
    const page = openPage(withLine([SOME, { ...SOME, count: 2 }], { [`DELETE ${LINE}`]: { ...RESULT, deleted: 10, failed: 2, code: 'EBUSY' } }));
    await page.load();
    page.ctx.document.activeElement = page.part('va-unused-btn');
    page.ctx.vaOpenUnused();
    await page.send('secret');
    assert.deepEqual(page.toasts, [['warning', '10 photos were deleted. 2 could not be deleted (EBUSY), try again later']]);
    assert.match(page.text('va-unused-text'), /^2 photos/);
    assert.deepEqual([page.part('va-unused').hidden, page.focused], [false, 'va-unused-btn']);
});

test('a refused delete says why inside the dialog, and only a wrong password goes to the password box', async () => {
    const refusals = [{ status: 403, success: false, error: 'Wrong password.', field: 'password' }, { status: 429, success: false, error: 'Too many attempts. Wait a minute.' },
        { status: 409, success: false, error: 'There are 15 such photos now, not 12. Nothing was deleted' }, RESULT];
    const page = openPage(withLine(SOME, { [`DELETE ${LINE}`]: refusals }));
    await page.load();
    page.ctx.vaOpenUnused();
    for (const said of ['Wrong password.', 'Too many attempts. Wait a minute.']) {
        await page.send('secret');
        assert.deepEqual([page.text('va-unused-password-hint'), page.part('va-unused-error').hidden, page.part('va-unused-dialog').open], [said, true, true]);
    }
    assert.equal(page.count(`GET ${LINE}`), 1);
    await page.send('secret');
    assert.deepEqual([page.text('va-unused-error'), page.part('va-unused-error').hidden], ['There are 15 such photos now, not 12. Nothing was deleted.', false]);
    assert.equal(page.count(`GET ${LINE}`), 2, 'the line gets the new number');
    assert.deepEqual([page.part('va-unused-submit').disabled, page.toasts], [false, []]);
    await page.send('secret');
    assert.deepEqual([page.part('va-unused-error').hidden, page.toasts.length], [true, 1]);
});

test('a dialog that is closed while the photos are being deleted still leads to the result', async () => {
    let finish;
    const page = openPage(withLine([SOME, { success: true, state: 'none', count: 0 }], { [`DELETE ${LINE}`]: () => new Promise((resolve) => { finish = () => resolve(RESULT); }) }));
    await page.load();
    page.ctx.vaOpenUnused();
    await page.send('secret');
    assert.deepEqual([page.part('va-unused-submit').disabled, page.text('va-unused-submit')], [true, 'Deleting...'], 'no second click, and the button says why');
    page.ctx.vaCloseDialog('va-unused-dialog');
    assert.equal(page.part('va-unused-password').value, '', 'a closed dialog keeps no password');
    finish();
    await page.settle();
    assert.deepEqual(page.toasts, [['success', '12 photos were deleted']]);
    assert.deepEqual([page.count(`GET ${LINE}`), page.part('va-unused').hidden, page.part('va-unused-submit').disabled], [2, true, false]);
    assert.equal(page.text('va-unused-submit'), 'Delete photos');
});

test('a delete that fails after its dialog was closed is told too', async () => {
    for (const refusal of [{ status: 503, success: false, error: 'It could not be checked. Nothing was deleted' }, { status: 403, success: false, error: 'Wrong password.', field: 'password' }]) {
        let finish;
        const page = openPage(withLine(SOME, { [`DELETE ${LINE}`]: () => new Promise((resolve) => { finish = () => resolve(refusal); }) }));
        await page.load();
        page.ctx.vaOpenUnused();
        await page.send('secret');
        page.ctx.vaCloseDialog('va-unused-dialog');
        finish();
        await page.settle();
        assert.deepEqual(page.toasts, [['error', refusal.error.replace(/\.?$/, '.')]]);
        assert.deepEqual([page.count(`GET ${LINE}`), page.part('va-unused-submit').disabled], [2, false]);
    }
});

test('the dialog warns about a restored database and names no file', () => {
    const dialog = /<dialog [^>]*id="va-unused-dialog"[\s\S]*?<\/dialog>/.exec(html)[0];
    const said = dialog.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(said, ['Delete photos without a submission', 'The photo files are removed from this PC. This cannot be undone.', 'Photos',
        'If the database was put back from an older copy, photos of submissions made after that copy are counted here too. Do not delete them then.',
        'Your password', 'Needed to delete photos.', 'Cancel', 'Delete photos']);
    assert.match(html, /<div class="va-alert va-alert-note" id="va-unused" hidden>/, 'hidden until there is something to say');
    assert.match(source, /'va-unused-password': 'Needed to delete photos\.'/, 'the same hint after a wrong password');
    // the page forgets a wrong password message as soon as somebody types, for this box too
    assert.match(source, /for \(const id of \[[^\]]*'va-unused-password'\]\)/);
});

test('the words are plain: no dashes, no names of files or programs', () => {
    const { vaUnusedText, vaUnusedResult } = openPage().ctx;
    const texts = [SOME, { ...SOME, count: 1 }, { state: 'tooMany', count: 3, older: 4 }, { state: 'busy' }, { state: 'unknown' }].map(vaUnusedText);
    texts.push(vaUnusedResult({ ...RESULT, deleted: 0, failed: 1, code: 'EBUSY', kept: 1, left: 1, stopped: 'ECONNRESET' }));
    for (const said of texts) {
        // one line sends the administrator to a folder, so that one names it
        const text = said.replace('in the uploads folder of the kiosk (photos and processed)', '');
        assert.doesNotMatch(text, /[\u2010-\u2015]|undefined|NaN|null|uploads|server|query|orphan/i, text);
        assert.doesNotMatch(text, /\w-\w/, text);
    }
});
// <Jun Kai end>
