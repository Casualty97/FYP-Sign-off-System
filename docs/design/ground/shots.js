// Owner: Role 3, Jun Kai.
// Takes the pictures of the "Ground line" look from a running copy of the kiosk.
//   node shots.js prepare                 signs in, sets both checks to one minute, keeps a tablet open (runs until stopped)
//   node shots.js set <1..8> [state,...]  the pictures of one set; without states those of the state the copy is in now
//   node shots.js one <picture name> ...  single pictures, for example ground-maintenance-kioskdown-1440x900-light
// KIOSK_ADMIN chooses another copy, KIOSK_WAIT how many seconds to wait for a state (8),
// GROUND_LOOK another folder with look.css and look.js, GROUND_OUT another folder for the pictures.
// The sign in is read from docs/START_HERE.md when it runs. The session is kept in the temp folder only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const HERE = __dirname;
const LOOK = process.env.GROUND_LOOK || HERE;
const OUT = process.env.GROUND_OUT || path.join(HERE, 'out');
const ROOT = path.resolve(HERE, '..', '..', '..');
const ADMIN = process.env.KIOSK_ADMIN || 'https://localhost:3000';
const PORT = new URL(ADMIN).port;
const KEEP = path.join(os.tmpdir(), 'ground-session-' + PORT + '.json');
const TABLET = path.join(os.tmpdir(), 'ground-tablet-' + PORT + '.json');
const NO3D = ['--disable-3d-apis'];
const WITH3D = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const WAIT = Number(process.env.KIOSK_WAIT || 8) * 1000;
const MOST = 500000;

const SETS = {
    1: { page: 'maintenance', sizes: ['1440x900'], themes: ['light'], states: ['normal', 'slow', 'kioskdown', 'kioskgone', 'aioff'] },
    2: { page: 'maintenance', sizes: ['1440x900'], themes: ['dark'], states: ['normal', 'kioskdown', 'kioskgone'] },
    3: { page: 'maintenance', sizes: ['1440x900'], themes: ['light', 'dark'], states: ['normal', 'kioskdown'], ends: ['-3d-twin'] },
    4: { page: 'maintenance', sizes: ['390x844'], themes: ['light'], states: ['normal', 'kioskdown', 'kioskgone'] },
    5: { page: 'maintenance', sizes: ['1920x1080', '1366x768', '1280x720', '1024x700', '960x600'], themes: ['light'], states: ['kioskdown'] },
    6: { page: 'maintenance', sizes: ['1440x900'], themes: ['light'], states: ['kioskdown'], ends: ['-zoom1.25', '-zoom1.5', '-zoom2'] },
    7: { page: 'dashboard', states: ['normal'], list: ['1440x900-light', '1440x900-dark', '390x844-light'], ends: ['-example'] },
    8: { page: 'hardware', sizes: ['1440x900'], themes: ['light'], states: ['normal'] }
};
const PAGES = ['maintenance', 'dashboard', 'hardware'];
const STATES = SETS[1].states;

// the counts of the task, only for pictures whose name ends with -example
const EXAMPLE = {
    stats: { feedbackToday: 41, feedbackThisWeek: 201, feedbackThisMonth: 718 },
    days: [31, 38, 0, 0, 42, 35, 29, 44, 40, 0, 0, 37, 33, 46, 39, 28, 0, 0, 41, 36, 45, 34, 30, 0, 0, 43, 38, 47, 32, 41],
    leaves: { leafData: [0, 43, 38, 47, 32, 41], pledgeData: [0, 40, 35, 45, 30, 38], totalLeaves: 201, totalPledges: 188 }
};

const json = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// "log in with" stands on the line above the name and the word it needs
function login() {
    const text = fs.readFileSync(path.join(ROOT, 'docs', 'START_HERE.md'), 'utf8');
    const m = text.match(/log in with\s+`([^`]+)`\s*\/\s*`([^`]+)`/);
    if (!m) throw new Error('No first login found in docs/START_HERE.md');
    return { username: m[1], password: m[2] };
}

async function open(browser, opt) {
    const kept = json(KEEP);
    const ctx = await browser.newContext({
        ignoreHTTPSErrors: true, timezoneId: 'Asia/Singapore', locale: 'en-SG',
        viewport: { width: opt.w, height: opt.h }, deviceScaleFactor: opt.scale || 1,
        isMobile: !!opt.phone, hasTouch: !!opt.phone,
        storageState: kept ? kept.state : undefined,
        reducedMotion: opt.still ? 'reduce' : 'no-preference'
    });
    await ctx.addInitScript(([session, dark]) => {
        // the preview frames of the page have no storage
        try {
            localStorage.setItem('adminLastActivity', String(Date.now())); // else the page signs out after half an hour
            // only once in a tab: a page that was signed out would load again and again
            if (window === top && session && window.name !== 'ground' && !sessionStorage.getItem('loggedUser')) Object.entries(session).forEach(([k, v]) => sessionStorage.setItem(k, v));
            if (window === top) window.name = 'ground';
            localStorage.setItem('adminColorScheme', dark ? 'dark' : 'light');
        } catch { /* no storage */ }
    }, [kept ? kept.session : null, !!opt.dark]);
    return ctx;
}

async function signIn(browser) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, timezoneId: 'Asia/Singapore' });
    const page = await ctx.newPage();
    await page.goto(ADMIN + '/admin', { waitUntil: 'load' });
    const who = login();
    await page.fill('#username', who.username);
    await page.fill('#password', who.password);
    await page.click('#login-go');
    await page.waitForFunction(() => document.getElementById('admin-dashboard').style.display === 'block');
    const session = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage)));
    fs.writeFileSync(KEEP, JSON.stringify({ state: await ctx.storageState(), session }), { mode: 0o600 });
    return { ctx, page };
}

// a kept session that the server does not know any more is made again
async function needSession(browser) {
    if (json(KEEP)) {
        const ctx = await open(browser, { w: 800, h: 600 });
        await room(ctx);
        const answer = await ctx.request.get(ADMIN + '/api/admin/aiops/settings');
        await ctx.close();
        if (answer.ok()) return;
        if (![401, 403].includes(answer.status())) throw new Error('The copy at ' + ADMIN + ' answers with ' + answer.status());
    }
    const { ctx } = await signIn(browser);
    await ctx.close();
}

// The server takes 1000 requests a minute from one address, and a page needs about 35. Before the limit this waits
async function room(ctx) {
    const answer = await ctx.request.get(ADMIN + '/admin'), said = answer.headers().ratelimit || '';
    const left = Number((said.match(/remaining=(\d+)/) || [])[1]), reset = Number((said.match(/reset=(\d+)/) || [])[1]);
    if (answer.status() !== 429 && !(left < 260)) return;
    console.log('  note: near the limit of 1000 requests a minute, waiting ' + (reset || 60) + ' s');
    await pause(((reset || 60) + 1) * 1000);
}

// ---------- a page with the look ----------
async function ready(page, name) {
    if (name === 'maintenance') await page.waitForFunction(() => typeof mt !== 'undefined' && mt.built && mt.loaded && mt.health && mt.live, null, { timeout: 20000 });
    else await page.waitForFunction((id) => document.getElementById('admin-dashboard').style.display === 'block' && document.getElementById(id + '-page').classList.contains('active'), name, { timeout: 20000 });
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
}

const lookFile = (n) => (fs.existsSync(path.join(LOOK, n)) ? fs.readFileSync(path.join(LOOK, n), 'utf8') : '');

async function putLook(page) {
    const css = lookFile('look.css'), js = lookFile('look.js');
    if (!css) throw new Error('There is no look.css in ' + LOOK);
    await page.evaluate(() => { document.documentElement.dataset.look = 'ground'; });
    await page.addStyleTag({ content: css });
    if (js) await page.addScriptTag({ content: js });
}

// what the page itself says, in the words of the states of the task
function stateOf(page) {
    return page.evaluate(() => {
        const v = document.getElementById('mt-verdict'), f = document.getElementById('mt-fault'), t = document.getElementById('mt-f-title');
        const said = v ? v.textContent : '', title = f && !f.hidden ? t.textContent : '';
        const button = !!(f && !f.hidden && f.querySelector('.mt-btns button'));
        const ai = document.querySelector('[data-node="ai"]'), kiosk = document.querySelector('[data-node="kiosk"]');
        // the help first says that it reads the incident
        const read = !!(f && !f.hidden && f.querySelector('.mt-go-q') && !/Reading the/.test(f.textContent));
        const is = [];
        // one failed check of the kiosk server is not an incident yet, but not normal either
        if (/^Visitors can sign off\.$/.test(said) && !title && kiosk && kiosk.dataset.s === 'ok') is.push('normal');
        if (is.length && ai && ai.classList.contains('is-gone')) is.push('aioff');
        if (/kiosk server does not answer/.test(said) && /Kiosk server down/.test(title) && read && button) is.push('kioskdown');
        if (/kiosk server is back up/.test(said) && (!title || read)) is.push('kioskgone');
        if (/Database slow/.test(title) && read) is.push('slow');
        return { is, said: said + (title ? ' / ' + title : '') };
    });
}

async function untilState(page, state) {
    const end = Date.now() + WAIT;
    let now = await stateOf(page);
    while (!now.is.includes(state) && Date.now() < end) { await pause(400); now = await stateOf(page); }
    if (!now.is.includes(state)) throw new Error('The copy at ' + ADMIN + ' is not in the state "' + state + '". It says: ' + (now.said || 'nothing yet') + (state === 'normal' && /again\.$/.test(now.said) ? ' It says so for a while after an incident has closed.' : ''));
}

// The health check reads the processor for 0.4 s when a page asks for it, so it sees the browsers of this script and says
// that the Admin server is in trouble. The page asks again (its own request) when all pages of the set are loaded.
let loading = 0, turn = Promise.resolve();
async function quietReadings(page, name) {
    for (const end = Date.now() + 25000; loading > 0 && Date.now() < end;) await pause(150);
    const mine = turn.then(async () => {
        if (name === 'hardware') {
            // a fresh copy has readings of the last hour only, so that range is chosen with the page's own button
            await page.click('.hw-seg-btn[data-range="1h"]');
            return pause(5500); // its own next reading
        }
        if (name === 'dashboard') return page.evaluate(() => { const b = document.getElementById('dashboard-refresh-btn'); if (b) b.click(); }).then(() => pause(1200)).then(() => page.evaluate(() => { const b = document.querySelector('.notification-close'); if (b) b.click(); }));
        const busy = () => page.evaluate(() => {
            const n = document.querySelector('[data-node="admin"]'), b = document.querySelector('[data-node="pc"] .mt-hw[data-k="cpu"] b');
            return { health: n.dataset.s !== 'ok' && /CPU (8[5-9]|9\d|100)%/.test(n.title), live: b ? parseInt(b.textContent, 10) >= 85 : false };
        });
        for (let i = 0, b = await busy(); i < 8 && (b.health || b.live); i++) {
            await pause(500);
            if (b.health) await page.evaluate(() => mtLoad('health'));
            if (b.live) await page.evaluate(() => mtLoad('live'));
            b = await busy();
            if (i === 7 && (b.health || b.live)) console.log('  note: the processor reads 85 % or more in one of these pictures');
        }
    });
    turn = mine.catch(() => {});
    await mine;
}

// no check runs, no movement is left, nothing has the focus
async function calm(page) {
    await page.waitForFunction(() => document.fonts.status === 'loaded' && !document.querySelector('.mt-step.is-busy, .mt-node.is-busy'), null, { timeout: 15000 }).catch(() => {});
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity), null, { timeout: 4000 }).catch(() => {});
    await page.evaluate(() => { window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur(); });
    await page.mouse.move(0, 0);
}

async function twin(page) {
    if (!await page.evaluate(() => mtHasWebGL())) throw new Error('mtHasWebGL() is false: this browser has no 3D');
    await page.evaluate(() => mtSetView('twin'));
    await page.waitForFunction(() => mt.twinDead || (mt.twin && mt.twin.isShown() && document.getElementById('mt-twin-canvas').width > 300), null, { timeout: 20000 }).catch(async () => {
        const hides = await page.evaluate(() => { for (let e = document.getElementById('mt-twin-canvas'); e; e = e.parentElement) if (getComputedStyle(e).display === 'none') return (e.id ? '#' + e.id : e.className) + ' is not displayed'; return 'the scene did not start in 20 s'; });
        throw new Error('The live twin is not on the page: ' + hides);
    });
    const note = await page.evaluate(() => (mt.twinDead ? document.getElementById('mt-twin-note').textContent : ''));
    if (note) throw new Error('The live twin stopped: ' + note);
    await page.waitForFunction(() => !mt.twin.tracesBusy() && !mt.twin.dotsBusy(), null, { timeout: 15000 }).catch(() => {});
    // the scene has drawn when its own picture has many colours and stays the same
    let last = '';
    for (let i = 0; i < 20; i++) {
        const png = await page.locator('#mt-twin-canvas').screenshot();
        const { data } = await require('sharp')(png).raw().toBuffer({ resolveWithObject: true });
        const seen = new Set();
        for (let k = 0; k + 2 < data.length; k += 12) seen.add((data[k] >> 3) * 1024 + (data[k + 1] >> 3) * 32 + (data[k + 2] >> 3));
        const sum = png.toString('base64');
        if (seen.size > 40 && sum === last) return;
        last = sum;
        await pause(300);
    }
    console.log('  note: the 3D scene still moved when the picture was taken');
}

async function exampleCounts(page) {
    const change = (url, put) => page.route(url, async (route) => {
        const real = await route.fetch(), body = await real.json();
        put(body);
        await route.fulfill({ response: real, json: body });
    });
    const some = (o, values) => Object.keys(values).forEach((k) => { if (o && k in o) o[k] = values[k]; });
    await change((u) => u.pathname === '/api/admin/dashboard', (b) => some(b.stats, EXAMPLE.stats));
    await change((u) => u.pathname === '/api/admin/visitor-trends', (b) => { if (b.data && b.data.feedbackData) b.data.feedbackData = EXAMPLE.days.slice(-b.data.feedbackData.length); });
    await change((u) => u.pathname === '/api/admin/leaf-pledge-trends', (b) => some(b.data, EXAMPLE.leaves));
}

// ---------- the pictures ----------
function parse(name) {
    const m = name.replace(/\.png$/, '').match(/^(?:ground-)?([a-z]+)-([a-z]+)-(\d+)x(\d+)-(light|dark)(-3d-twin|-zoom[\d.]+|-example)?$/);
    if (!m || !PAGES.includes(m[1]) || !STATES.includes(m[2])) throw new Error('Not a picture name of the task: ' + name);
    const end = m[6] || '', zoom = end.startsWith('-zoom') ? Number(end.slice(5)) : 1;
    return {
        page: m[1], state: m[2], dark: m[5] === 'dark', twin: end === '-3d-twin', example: end === '-example',
        w: Math.round(m[3] / zoom), h: Math.round(m[4] / zoom), scale: zoom, phone: Number(m[3]) < 500,
        file: 'ground-' + m.slice(1, 3).join('-') + '-' + m[3] + 'x' + m[4] + '-' + m[5] + end + '.png'
    };
}

// a palette without dots keeps the edges of the letters clean
async function save(png, file) {
    const sharp = require('sharp');
    let out = png, note = '';
    if (out.length >= MOST) out = await sharp(png).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    if (out.length >= MOST) {
        out = await sharp(png).png({ palette: true, colours: 256, quality: 100, dither: 0, compressionLevel: 9 }).toBuffer();
        note = ', written with a palette of 256 colours (was ' + Math.round(png.length / 1000) + ' KB)';
    }
    if (out.length >= MOST) note += ', STILL TOO LARGE';
    fs.writeFileSync(path.join(OUT, file), out);
    return Math.round(out.length / 1000) + ' KB' + note;
}

// the repository is public, so no picture shows which account is signed in
async function nameless(page) {
    const { username } = login();
    await page.evaluate((me) => {
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.includes(me)) n.data = n.data.split(me).join('staff');
    }, username);
}

async function shoot(browser, p) {
    let mine = 1;
    const loaded = () => { loading -= mine; mine = 0; };
    loading++;
    const ctx = await open(browser, p);
    try {
        await room(ctx);
        const page = await ctx.newPage(), errors = [];
        page.on('pageerror', (e) => { if (!/sandboxed/.test(e.message)) errors.push(e.message); });
        // the other pages do not say the whole state, so the Maintenance page is asked first
        if (p.page !== 'maintenance') {
            const ask = await ctx.newPage();
            await ask.goto(ADMIN + '/admin#maintenance');
            await ready(ask, 'maintenance');
            await untilState(ask, p.state);
            await ask.close();
        }
        if (p.example) await exampleCounts(page);
        await page.goto(ADMIN + '/admin#' + p.page);
        await ready(page, p.page);
        if (p.page === 'maintenance') await untilState(page, p.state);
        await putLook(page);
        await pause(900);
        if (p.twin) await twin(page);
        loaded();
        await quietReadings(page, p.page);
        await nameless(page);
        await calm(page);
        await pause(300);
        if (p.page === 'maintenance') await untilState(page, p.state);
        console.log(p.file + '  ' + await save(await page.screenshot(), p.file) + (errors.length ? '  PAGE ERROR ' + errors[0] : ''));
    } finally { loaded(); await ctx.close(); }
}

async function many(list) {
    if (!list.length) throw new Error('No picture to take');
    fs.mkdirSync(OUT, { recursive: true });
    const wrong = [];
    for (const deep of [false, true]) {
        const part = list.filter((p) => p.twin === deep);
        if (!part.length) continue;
        const browser = await chromium.launch({ args: deep ? WITH3D : NO3D });
        try {
            await needSession(browser);
            const queue = part.slice(), side = Array.from({ length: Math.min(6, part.length) }, async () => {
                for (let p = queue.shift(); p; p = queue.shift()) await shoot(browser, p).catch((e) => wrong.push(p.file + ': ' + e.message.split('\n')[0]));
            });
            await Promise.all(side);
        } finally { await browser.close(); }
    }
    if (wrong.length) throw new Error('Not taken:\n  ' + wrong.join('\n  '));
}

async function nowState() {
    const browser = await chromium.launch({ args: NO3D });
    try {
        await needSession(browser);
        const page = await (await open(browser, { w: 1440, h: 900 })).newPage();
        await page.goto(ADMIN + '/admin#maintenance');
        await ready(page, 'maintenance');
        return await stateOf(page);
    } finally { await browser.close(); }
}

async function set(number, wanted) {
    const s = SETS[number];
    if (!s) throw new Error('There are the sets 1 to 8');
    let states = wanted ? wanted.split(',') : s.states;
    const odd = states.find((x) => !s.states.includes(x));
    if (odd) throw new Error('Set ' + number + ' has no state "' + odd + '", only ' + s.states.join(', '));
    if (!wanted) {
        const now = await nowState(), can = states.filter((x) => now.is.includes(x));
        if (!can.length) throw new Error('The copy at ' + ADMIN + ' is in none of the states ' + states.join(', ') + '. It says: ' + now.said);
        if (can.length < states.length) console.log('The copy is now in the state ' + can.join(' and ') + '. Left out: ' + states.filter((x) => !can.includes(x)).join(', '));
        states = can;
    }
    const views = s.list || s.sizes.flatMap((z) => s.themes.map((t) => z + '-' + t));
    await many(states.flatMap((st) => views.flatMap((v) => (s.ends || ['']).map((e) => parse('ground-' + s.page + '-' + st + '-' + v + e)))));
}

// ---------- the copy ----------
async function prepare() {
    const browser = await chromium.launch({ args: NO3D });
    const { page } = await signIn(browser);
    const want = { healthEverySeconds: 60, pathCheckEverySeconds: 60 };
    const said = await page.evaluate(async (body) => {
        const now = (await (await fetch('/api/admin/aiops/settings')).json()).settings;
        if (Object.keys(body).every((k) => now[k] === body[k])) return 'were already set to 60 seconds';
        const a = await fetch('/api/admin/aiops/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return a.ok ? 'set to 60 seconds' : 'NOT set, the answer was ' + a.status;
    }, want);
    console.log('Signed in. Both checks ' + said + '.');
    // the kept storage holds the name of the tablet, so a new start is the same tablet
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, timezoneId: 'Asia/Singapore', storageState: json(TABLET) || undefined });
    const tablet = await ctx.newPage();
    // Its endless animation takes a whole processor core without a graphics card, and the admin page then shows that load
    tablet.on('load', () => tablet.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' }).catch(() => {}));
    await tablet.goto(ADMIN + '/feedback/');
    await tablet.waitForFunction(() => localStorage.getItem('kioskDeviceId'));
    const id = await tablet.evaluate(() => localStorage.getItem('kioskDeviceId'));
    fs.writeFileSync(TABLET, JSON.stringify({ cookies: [], origins: [{ origin: new URL(ADMIN).origin, localStorage: [{ name: 'kioskDeviceId', value: id }] }] }), { mode: 0o600 });
    // a name people can read, given with the product's own setting, as staff would do it
    const named = await page.evaluate(async (dev) => {
        for (let i = 0; i < 20; i++) {
            const a = await fetch('/api/admin/health/tablets/' + dev + '/name', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Tablet 1' }) });
            if (a.ok) return 'is called Tablet 1';
            if (a.status !== 404) return 'has no name, the answer was ' + a.status;
            await new Promise((r) => setTimeout(r, 2000)); // it has not reported yet
        }
        return 'has no name, it never reported';
    }, id);
    console.log('The tablet is open and ' + named + '. Stop with Ctrl+C.');
    await new Promise((done) => ['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, done)));
    await browser.close();
}

module.exports = { chromium, open, signIn, needSession, room, ready, putLook, lookFile, stateOf, calm, parse, SETS, KEEP, ADMIN, HERE, ROOT, NO3D, WITH3D };

if (require.main === module) {
    const [what, ...rest] = process.argv.slice(2);
    const run = { prepare, set: () => set(rest[0], rest[1]), one: () => many(rest.map(parse)) }[what];
    if (!run) { console.log('node shots.js prepare | set <1..8> [state,...] | one <picture name> ...'); process.exit(1); }
    Promise.resolve().then(run).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
