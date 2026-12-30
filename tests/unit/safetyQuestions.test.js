// Owner: Role 3, Jun Kai.
// Unit tests for four questions that keep an admin from a step by accident: the sign out after a while without activity, the
// password before a deletion, the question before somebody takes the own rights away, and Cancel in the window that hibernates
// the server PC. The real page scripts run here, with a stand in for the browser. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MIN = 60000;
const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const store = (values = {}) => ({ values, getItem: (name) => values[name] ?? null, setItem(name, value) { values[name] = String(value); }, removeItem(name) { delete values[name]; } });
const settle = async () => { for (let i = 0; i < 20; i += 1) await null; };

function element(more) {
    return { value: '', textContent: '', innerHTML: '', className: '', disabled: false, open: false, dataset: {}, style: {}, hears: {}, classList: { add() {}, remove() {}, contains: () => false },
        addEventListener(type, work) { this.hears[type] = work; }, setAttribute() {}, append() {}, focus() { this.focused = true; }, remove() { this.gone = true; },
        showModal() { this.open = true; }, close() { this.open = false; if (this.hears.close) this.hears.close(); }, ...more };
}

// One admin page with the scripts named. fetched: every request as "METHOD address", answers: what the server says to it
function page(scripts, { session = { loggedUser: 'mei', accountId: '7', userRole: 'system_admin' }, answers = {} } = {}) {
    const parts = {}, hears = {}, fetched = [], bodies = [], notes = [], timers = new Map();
    const clock = { now: Date.UTC(2026, 11, 28, 2, 0, 0) };
    class At extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } }
    const made = [];
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {}, debug() {} }, Date: At, URL, AbortSignal, clearTimeout() {}, setTimeout: (work) => { work(); return 0; },
        setInterval: (work, every) => { const id = timers.size + 1; timers.set(id, { work, every, next: clock.now + every }); return id; }, clearInterval: (id) => { timers.delete(id); },
        sessionStorage: store(session), localStorage: store(), location: { hash: '', pathname: '/admin', reload() {} }, matchMedia: () => ({ matches: true }), addEventListener() {},
        document: { getElementById: (id) => parts[id] || null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, activeElement: null, body: { appendChild() {} },
            addEventListener(type, work) { (hears[type] ||= []).push(work); },
            createElement() { const inside = {}; const one = element({ querySelector: (what) => (inside[what] ||= element()) }); made.push(one); return one; } },
        fetch: async (url, options = {}) => {
            const asked = `${options.method || 'GET'} ${url}`;
            fetched.push(asked);
            bodies.push(options.body ? JSON.parse(options.body) : null);
            const answer = answers[asked] ?? { success: true };
            if (answer instanceof Error) throw answer;
            return { ok: (answer.status || 200) < 400, status: answer.status || 200, json: async () => { if (answer.cut) throw new SyntaxError('no JSON'); return answer; } };
        }
    });
    context.window = context;
    for (const name of scripts) vm.runInContext(script(name), context, { filename: name });
    context.showNotification = (text, type) => notes.push([type, text]);
    // the clock moves on, and what the page does every second or every minute happens on the way
    const wait = (ms) => {
        for (const end = clock.now + ms; clock.now < end;) {
            clock.now += 1000;
            for (const [id, timer] of [...timers]) if (timers.has(id) && timer.next <= clock.now) { timer.next += timer.every; timer.work(); }
        }
    };
    const press = (type, target = { closest: () => null }) => hears[type].forEach((work) => work({ target }));
    return { context, parts, fetched, bodies, notes, made, wait, press, timers };
}

// ---- the sign out after a while without activity

async function signedIn({ minutes = 30, session, remembered = null } = {}) {
    const p = page(['core.js'], { session, answers: { 'GET /api/admin/sign-in-settings': { success: true, settings: { idleMinutes: minutes } } } });
    for (const id of ['idle-dialog', 'idle-dialog-text', 'idle-dialog-countdown', 'idle-stay-btn']) p.parts[id] = element();
    p.outs = 0;
    p.context.handleLogout = () => { p.outs += 1; };
    p.context.adminRememberedUntil = () => remembered;
    p.context.initActivityTracking();
    p.context.startSessionMonitoring();
    await settle();
    p.shown = () => p.parts['idle-dialog'].open;
    return p;
}

test('without activity the notice comes 2 minutes before the end, counts down and then signs out once', async () => {
    const p = await signedIn();
    p.wait(27 * MIN);
    assert.deepEqual([p.shown(), p.outs], [false, 0]);
    p.wait(MIN);
    assert.deepEqual([p.shown(), p.parts['idle-dialog-countdown'].textContent, p.parts['idle-stay-btn'].focused], [true, '2:00', true]);
    assert.match(p.parts['idle-dialog-text'].textContent, /signs out after 30 minutes without activity/);
    p.wait(MIN + 1000);
    assert.deepEqual([p.shown(), p.parts['idle-dialog-countdown'].textContent, p.outs], [true, '0:59', 0]);
    p.wait(59 * 1000);
    assert.deepEqual([p.shown(), p.outs, p.timers.size], [false, 1, 0]);
    assert.ok(Object.values(p.context.localStorage.values).includes('You were signed out after 30 minutes without activity.'), 'the login page says why');
    p.wait(60 * MIN);
    assert.equal(p.outs, 1);
});

test('a click, a key or another admin tab starts the count again, also while the notice is open', async () => {
    for (const type of ['mousedown', 'keydown', 'touchstart', 'click']) {
        const p = await signedIn();
        p.wait(29 * MIN);
        assert.equal(p.shown(), true);
        p.press(type);
        assert.equal(p.shown(), false, type);
        p.wait(27 * MIN);
        assert.deepEqual([p.shown(), p.outs], [false, 0], type);
        p.wait(3 * MIN);
        assert.equal(p.outs, 1, type);
    }
    const two = await signedIn();
    const [name] = Object.keys(two.context.localStorage.values);
    two.wait(29 * MIN);
    two.context.localStorage.setItem(name, two.context.Date.now()); // somebody works in the other tab
    two.wait(27 * MIN);
    assert.deepEqual([two.shown(), two.outs], [false, 0]);
});

test('the end comes to the second, and also when the browser cannot show the notice', async () => {
    const p = await signedIn();
    p.wait(10 * 1000);
    p.press('click'); // the end is now between two of the looks that come once a minute
    p.wait(30 * MIN - 1000);
    assert.deepEqual([p.shown(), p.outs], [true, 0]);
    p.wait(1000);
    assert.equal(p.outs, 1);
    const old = await signedIn();
    old.parts['idle-dialog'].showModal = null;
    old.wait(30 * MIN);
    assert.deepEqual([old.shown(), old.outs], [false, 1]);
});

test('a press inside the notice is no activity by itself: only Stay signed in and Esc go on, and they renew the session', async () => {
    const p = await signedIn();
    p.wait(29 * MIN);
    p.press('mousedown', { closest: (what) => (what === '#idle-dialog' ? {} : null) });
    assert.equal(p.shown(), true);
    let stopped = 0;
    p.parts['idle-dialog'].hears.cancel({ preventDefault() { stopped += 1; } });
    assert.deepEqual([p.shown(), stopped, p.fetched.filter((one) => one === 'POST /api/admin/keep-alive').length], [false, 1, 1]);
    p.wait(27 * MIN);
    assert.equal(p.outs, 0);
});

test('a short time gets 1 minute of notice, 0 means never, and a remembered or signed out page is left alone', async () => {
    const short = await signedIn({ minutes: 5 });
    short.wait(3 * MIN);
    assert.equal(short.shown(), false);
    short.wait(MIN);
    assert.deepEqual([short.shown(), short.parts['idle-dialog-countdown'].textContent, short.outs], [true, '1:00', 0]);
    short.wait(MIN);
    assert.equal(short.outs, 1);
    for (const never of [{ minutes: 0 }, { remembered: Date.UTC(2027, 0, 1) }, { session: {} }]) {
        const p = await signedIn(never);
        p.wait(10 * 60 * MIN);
        assert.deepEqual([p.shown(), p.outs], [false, 0], JSON.stringify(never));
    }
});

// ---- the password before a deletion

const COPIES = 'POST /api/admin/visitor-archive/copies', CHECK = 'POST /api/admin/verify-password', DELETE = 'DELETE /api/admin/feedback/5';

function deleting(answers, session) {
    const p = page(['feedbackDeletion.js'], { answers, session });
    p.moved = [];
    p.context.dialogClosed = async () => {};
    p.context.feedbackDeleted = (id) => p.moved.push(['feedback', id]);
    p.context.archiveDeleted = (id) => p.moved.push(['archive', id]);
    p.context.showPasswordPrompt = (text, options) => { p.asked = text; p.check = options.check; return new Promise((resolve) => { p.close = resolve; }); };
    return p;
}

test('nothing is deleted before the server has said yes to the password', async () => {
    for (const [says, shown] of [
        [{ success: false, error: 'Wrong one' }, 'Wrong one'], [{ status: 401, success: false }, 'That password is not right. Try again.'],
        [{ status: 500, cut: true }, 'That password is not right. Try again.'], [{ cut: true }, 'That password is not right. Try again.']
    ]) {
        const p = deleting({ [CHECK]: says });
        await p.context.deleteFeedback(5);
        assert.match(p.asked, /^Delete feedback 5\?[^]*cannot be undone/);
        assert.deepEqual(p.fetched, [COPIES], 'opening the window only asks which archive files hold a copy');
        assert.equal(await p.check('typed'), shown);
        assert.deepEqual([p.fetched, p.bodies], [[COPIES, CHECK], [{ ids: [5] }, { password: 'typed' }]]);
        p.close(null);
        await settle();
        assert.deepEqual([p.fetched, p.moved], [[COPIES, CHECK], []]);
    }
    const lost = deleting({ [CHECK]: new TypeError('Failed to fetch') });
    await lost.context.deleteFeedback(5);
    await assert.rejects(lost.check('typed'), /Failed to fetch/);
    assert.deepEqual(lost.fetched, [COPIES, CHECK]);
    const out = deleting({}, {});
    await out.context.deleteFeedback(5);
    assert.equal(await out.check('typed'), 'Your session has ended. Sign in again.');
    assert.deepEqual(out.fetched, [COPIES]);
});

test('the right password deletes the one asked for, once, and only then the list moves on', async () => {
    for (const [open, list] of [['deleteFeedback', 'feedback'], ['deleteArchiveFeedback', 'archive']]) {
        const p = deleting({});
        await p.context[open](5);
        assert.equal(await p.check('typed'), null);
        assert.equal(await p.check('typed'), null, 'a second Enter while the window closes');
        assert.deepEqual([p.fetched, p.moved], [[COPIES, CHECK, DELETE], []]);
        assert.deepEqual(p.bodies[2], { password: 'typed' }, 'the server checks it again before it deletes');
        p.close('typed');
        await settle();
        assert.deepEqual(p.moved, [[list, 5]]);
    }
    const cancelled = deleting({});
    await cancelled.context.deleteFeedback(5);
    cancelled.close(null);
    await settle();
    assert.deepEqual([cancelled.fetched, cancelled.moved], [[COPIES], []]);
    const failed = deleting({ [DELETE]: { status: 500, success: false, error: 'Not deleted' } });
    await failed.context.deleteFeedback(5);
    assert.equal(await failed.check('typed'), 'Not deleted');
    failed.close(null);
    await settle();
    assert.deepEqual(failed.moved, []);
});

// ---- the question before somebody takes the own rights away

async function editing({ id = 7, role = 'staff', yes = false }) {
    const p = page(['users.js']);
    p.questions = [];
    for (const [name, value] of [['edit-username', 'mei'], ['edit-full-name', 'Mei'], ['edit-email', ''], ['edit-user-password', ''], ['edit-user-error', '']]) p.parts[name] = element({ value });
    Object.assign(p.context, { usersPickedRole: () => role, formatRoleName: (name) => `<${name}>`, uiConfirm: async (question) => { p.questions.push(question); return yes; },
        uiOnlyChanged: (before, now) => ({ ...now, seen: { role: 'system_admin' } }), closeEditUserModal() {}, loadUsers() {} });
    await p.context.handleEditUser({ preventDefault() {} }, id);
    await settle();
    p.saved = p.fetched.filter((one) => one.startsWith('PUT '));
    return p;
}

test('a System Admin who gives the own role away is asked first, and No saves nothing', async () => {
    const no = await editing({});
    assert.equal(no.questions.length, 1);
    assert.deepEqual([no.questions[0].title, no.questions[0].danger], ['Change your own role to <staff>?', true]);
    assert.match(no.questions[0].message, /Only another System Admin can give the role back\./);
    assert.deepEqual(no.fetched, []);
    const yes = await editing({ yes: true });
    assert.deepEqual([yes.questions.length, yes.saved], [1, ['PUT /api/admin/users/7']]);
    assert.equal(yes.bodies[yes.fetched.indexOf('PUT /api/admin/users/7')].role, 'staff');
});

test('the role of somebody else, and an own account that stays System Admin, are saved without that question', async () => {
    for (const [one, address] of [[{ id: 8 }, 'PUT /api/admin/users/8'], [{ role: 'system_admin' }, 'PUT /api/admin/users/7']]) {
        const p = await editing(one);
        assert.deepEqual([p.questions, p.saved], [[], [address]]);
    }
});

// ---- the window that hibernates the server PC

async function hibernating({ auto = false } = {}) {
    const p = page(['serverControl.js']);
    p.parts['auto-mode-toggle'] = { checked: auto };
    p.context.checkServerStatus = p.context.loadAutomationStatus = () => {};
    p.context.stopServer();
    await settle();
    p.dialog = p.made.find((one) => one.hears.cancel);
    return p;
}

test('Cancel and Esc in the hibernate window send nothing, and the window starts on Cancel', async () => {
    for (const end of [(d) => d.querySelector('[data-ui-cancel]').hears.click(), (d) => d.hears.cancel({ preventDefault() {} }), (d) => d.close()]) {
        const p = await hibernating();
        assert.deepEqual([p.dialog.open, p.dialog.querySelector('h3').textContent, p.fetched], [true, 'Hibernate the server PC?', []]);
        assert.deepEqual([p.dialog.querySelector('[data-ui-cancel]').focused, p.dialog.querySelector('[data-ui-ok]').focused], [true, undefined]);
        end(p.dialog);
        await settle();
        assert.deepEqual([p.dialog.open, p.dialog.gone, p.fetched, p.notes], [false, true, [], []]);
    }
});

test('a press on the red button while the window fades out after Cancel sends nothing', async () => {
    const p = page(['serverControl.js']), later = [];
    Object.assign(p.context, { matchMedia: () => ({ matches: false }), setTimeout: (work) => later.push(work) });
    p.parts['auto-mode-toggle'] = { checked: false };
    p.context.stopServer();
    const dialog = p.made.find((one) => one.hears.cancel);
    dialog.querySelector('[data-ui-cancel]').hears.click();
    assert.deepEqual([dialog.open, later.length], [true, 1], 'it is still on the screen');
    dialog.querySelector('form').hears.submit({ preventDefault() {} });
    later.forEach((work) => work());
    await settle();
    assert.deepEqual([dialog.open, p.fetched], [false, []]);
});

test('only the confirm button hibernates the PC, "Close kiosk instead" does not, and Automatic mode does not even ask', async () => {
    const yes = await hibernating();
    yes.dialog.querySelector('form').hears.submit({ preventDefault() {} });
    await settle();
    assert.deepEqual(yes.fetched, ['POST /api/admin/server/stop']);
    const tip = await hibernating();
    tip.dialog.querySelector('[data-ctl-tip]').hears.click();
    await settle();
    assert.deepEqual(tip.fetched, ['POST /api/admin/server/close']);
    const auto = await hibernating({ auto: true });
    assert.deepEqual([auto.dialog, auto.fetched, auto.notes], [undefined, [], [['warning', 'Switch to manual mode first to control the kiosk by hand']]]);
});
// <Jun Kai end>
