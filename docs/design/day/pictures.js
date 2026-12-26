// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Takes the pictures of the new look: node pictures.js <state> [filter]
//   state   normal, kioskdown, kioskgone, slow or aioff. The kiosk on https://localhost:3000 has to be in that state.
//   filter  only the pictures whose name fits, for example "390x844" or "dark" (a regular expression).
// Desktop pictures have one pixel per point. The phone pictures (390x844) have two, so their letters are easy to read.
// The pictures named "example" show example counts that this script puts into the answers. No real visitor is behind them.
// Settings: PLAYWRIGHT (folder of the playwright package), KIOSK_URL, COPY (a name for the kept session), LOOK (the folder
// with look.css and look.js, when it is not this one).
// measure.js uses the functions at the end of this file too.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require(process.env.PLAYWRIGHT || '/opt/node-tools/node_modules/playwright');

const BASE = process.env.KIOSK_URL || 'https://localhost:3000', OUT = path.join(__dirname, 'out');
const LOOK = process.env.LOOK || __dirname;
const GUIDE = path.join(__dirname, '../../START_HERE.md');
// the cookie of the session never goes into the repository folder
const KEEP = path.join(os.tmpdir(), 'kiosk-day-session-' + (process.env.COPY || 'one') + '.json');
const FLAGS = { map: ['--disable-3d-apis'], twin: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };
const MAX_BYTES = 500 * 1000, CALM_CPU = 60, CALM_WAIT_MS = 20000, TOGETHER = 12;

// the sentence at the top of Maintenance says which state the kiosk is in
const VERDICT = {
    normal: /^Visitors can sign off\.$/, aioff: /^Visitors can sign off\.$/, kioskdown: /kiosk server does not answer/,
    kioskgone: /kiosk server is back up/, slow: /database is slow/
};

// ---------- the list ----------
function list(state) {
    const all = [], add = (states, page, w, h, theme, more = {}) => { if (states.includes(state)) all.push({ page, w, h, theme, zoom: 1, scale: 1, ending: '', ...more }); };
    add(['normal', 'slow', 'kioskdown', 'kioskgone', 'aioff'], 'maintenance', 1440, 900, 'light');
    add(['normal', 'kioskdown', 'kioskgone'], 'maintenance', 1440, 900, 'dark');
    add(['normal', 'kioskdown', 'kioskgone'], 'maintenance', 390, 844, 'light', { scale: 2 });
    [[1920, 1080], [1366, 768], [1280, 720], [1024, 700], [960, 600]].forEach(([w, h]) => add(['kioskdown'], 'maintenance', w, h, 'light'));
    [1.25, 1.5, 2].forEach((zoom) => add(['kioskdown'], 'maintenance', 1440, 900, 'light', { zoom, ending: '-zoom' + zoom }));
    ['light', 'dark'].forEach((theme) => add(['normal'], 'dashboard', 1440, 900, theme, { ending: '-example', example: true }));
    add(['normal'], 'dashboard', 390, 844, 'light', { scale: 2, ending: '-example', example: true });
    add(['normal'], 'hardware', 1440, 900, 'light');
    ['light', 'dark'].forEach((theme) => add(['normal', 'kioskdown'], 'maintenance', 1440, 900, theme, { twin: true, ending: '-3d-twin' }));
    return all.map((x) => ({ ...x, name: `day-${x.page}-${state}-${x.w}x${x.h}-${x.theme}${x.ending}.png` }));
}

// ---------- the browser ----------
const launch = (twin) => chromium.launch({ args: FLAGS[twin ? 'twin' : 'map'] });

// the first login of a test copy stands in the guide. It is only typed into the form, never printed
function login() {
    const text = fs.readFileSync(GUIDE, 'utf8'), at = text.indexOf('log in with');
    const found = at < 0 ? [] : [...text.slice(at, at + 200).matchAll(/`([^`]+)`/g)].slice(0, 2).map((m) => m[1]);
    if (found.length < 2) throw new Error('The first login was not found in docs/START_HERE.md');
    return found;
}

// signs in once and keeps the session for the next run
async function session(browser) {
    const plain = { ignoreHTTPSErrors: true };
    let kept = null;
    try { kept = JSON.parse(fs.readFileSync(KEEP, 'utf8')); } catch { /* the first run has none */ }
    if (kept) {
        const ctx = await browser.newContext({ ...plain, storageState: kept.state });
        const ok = (await ctx.request.get(BASE + '/api/admin/maintenance/status')).ok();
        await ctx.close();
        if (ok) return kept;
    }
    const ctx = await browser.newContext(plain), p = await ctx.newPage(), [user, word] = login();
    await p.goto(BASE + '/admin');
    await p.fill('#username', user);
    await p.fill('#password', word);
    await p.click('#login-go');
    // the reason stays short here, because a long one could repeat what was typed
    await p.waitForFunction(() => sessionStorage.getItem('loggedUser'), null, { timeout: 15000 }).catch(() => { throw new Error('The sign in did not work'); });
    await p.waitForTimeout(500);
    kept = { state: await ctx.storageState(), session: await p.evaluate(() => ({ ...sessionStorage })) };
    fs.writeFileSync(KEEP, JSON.stringify(kept), { mode: 0o600 });
    await ctx.close();
    return kept;
}

// example counts for the Dashboard. A list ends today, so its last numbers are used, as many as the answer has labels
const DAYS = [31, 38, 22, 27, 42, 35, 29, 44, 40, 19, 24, 37, 33, 46, 39, 28, 21, 26, 41, 36, 45, 34, 30, 18, 25, 43, 47, 38, 32, 41];
const LEAVES = [24, 41, 46, 36, 31, 41], PLEDGES = [22, 38, 43, 34, 29, 38];
async function examples(ctx) {
    const change = (part, fill) => ctx.route((u) => u.pathname === '/api/admin/' + part, async (route) => {
        const answer = await route.fetch(), json = await answer.json();
        fill(json);
        await route.fulfill({ response: answer, json });
    });
    const last = (numbers, labels) => numbers.slice(-labels.length);
    await change('dashboard', (j) => Object.assign(j.stats, { feedbackToday: 41, feedbackThisWeek: 244, feedbackThisMonth: 920 }));
    await change('visitor-trends', (j) => { j.data.feedbackData = last(DAYS, j.data.labels); });
    await change('leaf-pledge-trends', (j) => Object.assign(j.data, { leafData: last(LEAVES, j.data.labels), pledgeData: last(PLEDGES, j.data.labels), totalLeaves: 219, totalPledges: 204 }));
}

// one page in a window of its own. shot: an entry of the list. o.motion: with movement, o.plain: without the new look
async function open(browser, kept, shot, o = {}) {
    const zoom = shot.zoom || 1;
    const ctx = await browser.newContext({
        ignoreHTTPSErrors: true, timezoneId: 'Asia/Singapore', locale: 'en-SG', storageState: kept.state, reducedMotion: o.motion ? 'no-preference' : 'reduce',
        viewport: { width: Math.round(shot.w / zoom), height: Math.round(shot.h / zoom) }, deviceScaleFactor: zoom * (shot.scale || 1)
    });
    await ctx.addInitScript(([s, theme]) => {
        if (!location.pathname.startsWith('/admin')) return;
        for (const k in s) sessionStorage.setItem(k, s[k]);
        localStorage.setItem('adminColorScheme', theme);
    }, [kept.session, shot.theme || 'light']);
    if (o.init) await ctx.addInitScript(o.init);
    if (shot.example) await examples(ctx);
    const page = await ctx.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
    await page.goto(BASE + '/admin#' + shot.page);
    await ready(page, shot.page);
    if (!o.plain) await addLook(page);
    if (shot.twin) {
        await page.evaluate(() => mtSetView('twin'));
        await page.waitForFunction(() => mt.twin || mt.twinDead, null, { timeout: 30000 });
        if (await page.evaluate(() => mt.twinDead)) throw new Error('The live twin did not open: ' + await page.evaluate(() => mt.el.note.textContent));
        // the scene places its labels and plays the newest events once
        await page.waitForTimeout(4000);
        await page.waitForFunction(() => !document.querySelector('.mt-step.is-wait, .mt-step.is-now'), null, { timeout: 10000 }).catch(() => {});
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000);
    return { page, ctx, errors, shot };
}

const READY = {
    maintenance: () => typeof mt !== 'undefined' && mt.built && mt.loaded && mt.health && mt.live && !mt.checking,
    dashboard: () => { const a = document.getElementById('wg-answer'); return !!a && !a.hidden && !!a.innerText.trim(); },
    hardware: () => /\d/.test(document.getElementById('hardware-cpu-value').textContent)
};
async function ready(page, name) {
    await page.waitForFunction(READY[name], null, { timeout: 30000 }).catch(() => { throw new Error('The page ' + name + ' was not ready after 30 seconds'); });
    await page.waitForTimeout(800);
}

async function addLook(page) {
    await page.evaluate(() => { document.documentElement.dataset.look = 'day'; });
    await page.addStyleTag({ content: fs.readFileSync(path.join(LOOK, 'look.css'), 'utf8') });
    await page.addScriptTag({ content: fs.readFileSync(path.join(LOOK, 'look.js'), 'utf8') });
}

// the page has to say what was asked for. A picture of the wrong state is worse than none
async function mustBe(page, state) {
    const said = await page.evaluate(() => ({ text: document.getElementById('mt-verdict').textContent, ai: mt.el.node.ai.classList.contains('is-gone') }));
    if (!VERDICT[state].test(said.text)) throw new Error(`The kiosk is not in the state ${state}. The page says: "${said.text}"`);
    if (state === 'aioff' && !said.ai) throw new Error('The kiosk is not in the state aioff. Local AI is switched on');
    return said;
}

// the CPU value the page shows, null when it shows none
const shownCpu = (page) => page.evaluate(() => {
    const active = document.querySelector('.page.active'), el = active && active.querySelector('.mt-hw[data-k="cpu"] b, #hardware-cpu-value'), n = el ? parseFloat(el.textContent) : NaN;
    return Number.isFinite(n) ? n : null;
});

// opening a page is work for the processor, and the page shows that. So it rests until the shown value is a calm one
async function calm(pages) {
    const until = Date.now() + CALM_WAIT_MS;
    await pages[0].waitForTimeout(6000);
    while (Date.now() < until) {
        const seen = await Promise.all(pages.map(shownCpu));
        if (seen.every((n) => n === null || n < CALM_CPU)) break;
        await pages[0].waitForTimeout(1000);
    }
    // the state of the server PC was read while the browser started, so it is asked once more
    await Promise.all(pages.map((p) => p.evaluate(() => { if (document.getElementById('maintenance-page').classList.contains('active')) { mtLoad('health'); mtLoad('live'); } })));
    await pages[0].waitForTimeout(2000);
}

// ---------- the files ----------
// fewer colours make a large picture smaller. No dots are mixed in, so flat areas stay flat
const FEWER = 'import sys\nfrom PIL import Image\nim = Image.open(sys.argv[1]).convert("RGB")\n' +
    'im.quantize(int(sys.argv[2]), method=Image.Quantize.MEDIANCUT, kmeans=2, dither=Image.Dither.NONE).save(sys.argv[1], optimize=True)\n';
function save(name, png) {
    const file = path.join(OUT, name);
    fs.writeFileSync(file, png);
    let colours = 0;
    for (const n of [256, 128, 64]) {
        if (fs.statSync(file).size < MAX_BYTES) break;
        fs.writeFileSync(file, png);
        execFileSync('python3', ['-I', '-c', FEWER, file, String(n)]);
        colours = n;
    }
    const size = fs.statSync(file).size;
    if (size >= MAX_BYTES) throw new Error(name + ' is still ' + Math.round(size / 1000) + ' KB');
    return Math.round(size / 1000) + ' KB' + (colours ? ', ' + colours + ' colours' : '');
}

async function main() {
    const [, , state, filter = ''] = process.argv;
    if (!VERDICT[state]) throw new Error('Use: node pictures.js <' + Object.keys(VERDICT).join('|') + '> [filter]');
    const shots = list(state).filter((x) => new RegExp(filter).test(x.name));
    if (!shots.length) throw new Error('No picture of this state fits the filter');
    fs.mkdirSync(OUT, { recursive: true });
    let bad = 0;
    for (const twin of [false, true]) {
        const mine = shots.filter((x) => !!x.twin === twin);
        if (!mine.length) continue;
        const browser = await launch(twin);
        try {
            const kept = await session(browser);
            // some pages are opened first, then rest together, and their pictures are taken one after the other
            const step = twin ? 2 : TOGETHER;
            for (let i = 0; i < mine.length; i += step) {
                const opened = [];
                for (const shot of mine.slice(i, i + step)) {
                    opened.push(await open(browser, kept, shot));
                    if (shot.page === 'maintenance') await mustBe(opened[opened.length - 1].page, state);
                }
                await calm(opened.map((x) => x.page));
                for (const { page, ctx, errors, shot } of opened) {
                    let note = '';
                    if (shot.page === 'maintenance') {
                        const said = await mustBe(page, state);
                        if (state === 'normal' && said.ai) note += ', AI is switched off here, so this looks like aioff';
                    }
                    const cpu = await shownCpu(page);
                    if (cpu !== null) note += ', CPU ' + cpu + ' %' + (cpu >= CALM_CPU ? ' (NOT CALM)' : '');
                    console.log(shot.name + ': ' + save(shot.name, await page.screenshot()) + note);
                    if (errors.length) { bad++; console.log('  ERROR on the page: ' + errors.join(' | ')); }
                    await ctx.close();
                }
            }
        } finally { await browser.close(); }
    }
    if (bad) throw new Error(bad + ' of the pages had an error');
}

module.exports = { launch, session, open, mustBe, VERDICT };
if (require.main === module) main().catch((e) => { console.error('FAILED: ' + e.message.split('\n')[0]); process.exit(1); });
// <Jun Kai end>
