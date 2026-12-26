// Takes the pictures of the look "room" on a running copy (see notes.md). Nothing of the product changes: the browser
// adds look.css and look.js and answers with the changed maintenanceTwin.js.
//
//   node shoot.js <state> <shot> [<shot> ...]
//   a shot:   <page>:<width>x<height>:<light|dark>[:3d-twin|:example|:zoom1.5]
//   options:  --today (the page without the look), --out <folder>, --click <css selector>, --wait <ms>, --calm
//
// The state only goes into the file name: the copy has to be in that state already.
// playwright is taken from NODE_PATH or from PW, the folder it is installed in.
const fs = require('fs'), path = require('path');
const { chromium } = require(process.env.PW || 'playwright');
const HERE = __dirname, LOOK = process.env.LOOK_DIR || HERE, BASE = process.env.KIOSK_URL || 'https://localhost:3000';
const argv = process.argv.slice(2), opt = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv.splice(i, 2)[1]; }, flag = (n) => { const i = argv.indexOf(n); return i >= 0 && !!argv.splice(i, 1); };

// the first sign in of an empty test database stands in docs/START_HERE.md; it is read there and never printed
function login() {
    if (process.env.KIOSK_USER && process.env.KIOSK_PASS) return [process.env.KIOSK_USER, process.env.KIOSK_PASS];
    const doc = fs.readFileSync(path.join(HERE, '../../START_HERE.md'), 'utf8').split('\n');
    const at = doc.findIndex((l) => l.includes('/admin') && l.includes('certificate warning'));
    const m = /`([^`]+)` \/ `([^`]+)`/.exec(doc.slice(at, at + 4).join('\n'));
    if (!m) throw new Error('No first sign in found');
    return [m[1], m[2]];
}
const type = { '.css': 'text/css', '.js': 'text/javascript' };

async function open({ width, height, theme, scale = 1, three = false, look = true, calm = false, phone = false }) {
    const browser = await chromium.launch({ args: three ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--disable-3d-apis'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height }, deviceScaleFactor: scale, timezoneId: 'Asia/Singapore', locale: 'en-SG', reducedMotion: calm ? 'reduce' : 'no-preference', isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('  page error:', e.message.slice(0, 200)));
    // the browser hands out the files of the look, so the server and the repository stay as they are
    const read = (file) => fs.readFileSync(fs.existsSync(path.join(LOOK, file)) ? path.join(LOOK, file) : path.join(HERE, file), 'utf8');
    // while the look is made it lives in parts with one owner each: scene (the drawing), look (the page), pages (the rest)
    const whole = (file) => ['scene', 'look', 'pages'].map((n) => file.replace('look', n)).filter((f) => fs.existsSync(path.join(HERE, f)) || fs.existsSync(path.join(LOOK, f))).map(read).join('\n');
    const give = (url, file) => page.route(url, (r) => r.fulfill({ contentType: type[path.extname(file)], body: file.startsWith('look') ? whole(file) : read(file) }));
    if (look) {
        await give('**/admin/look/look.css*', 'look.css');
        await give('**/admin/look/look.js*', 'look.js');
        if (fs.existsSync(path.join(HERE, 'maintenanceTwin.js')) || fs.existsSync(path.join(LOOK, 'maintenanceTwin.js'))) await give('**/admin/js/twin/maintenanceTwin.js*', 'maintenanceTwin.js');
    }
    await page.goto(BASE + '/admin', { waitUntil: 'domcontentloaded' });
    const [user, pass] = login();
    await page.fill('#username', user);
    await page.fill('#password', pass);
    await page.click('#login-go');
    await page.waitForFunction(() => sessionStorage.getItem('loggedUser') && document.querySelector('#dashboard-page'), null, { timeout: 15000 });
    await page.evaluate((t) => adminApplyScheme(t), theme);
    // the mouse still stands where the sign in button was and would colour what is under it
    await page.mouse.move(1, 1);
    return { browser, page };
}

async function dress(page) {
    await page.evaluate(() => new Promise((done, bad) => {
        document.documentElement.dataset.look = 'room';
        const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/admin/look/look.css?' + Date.now() });
        const js = Object.assign(document.createElement('script'), { src: '/admin/look/look.js?' + Date.now() });
        css.onload = () => document.body.append(js);
        js.onload = done; css.onerror = js.onerror = bad;
        document.head.append(css);
    }));
    if (!(await page.evaluate(() => !!window.roomLook))) throw new Error('the look did not start');
}

// Every page is reached through Maintenance: with an open incident the product goes there by itself after the sign in, and
// the room on the Dashboard knows the tablets only after the first health check was read
async function go(page, name) {
    await page.evaluate(() => openIncidentsPage());
    await page.waitForFunction(() => typeof mt !== 'undefined' && mt.built && mt.loaded && mt.health && mt.live, null, { timeout: 40000 });
    if (name !== 'maintenance') await page.evaluate((n) => showPage(n), name);
}

module.exports = { open, dress, go };

if (require.main === module) (async () => {
    const today = flag('--today'), calm = flag('--calm'), click = opt('--click'), wait = Number(opt('--wait') || 1200), out = path.resolve(opt('--out') || path.join(HERE, 'out'));
    const [state, ...shots] = argv;
    fs.mkdirSync(out, { recursive: true });
    await Promise.all(shots.map(async (shot) => {
        const [name, size, theme, extra = ''] = shot.split(':'), [w, h] = size.split('x').map(Number);
        const zoom = Number((/^zoom([\d.]+)/.exec(extra) || [])[1] || 1), three = extra.startsWith('3d');
        const { browser, page } = await open({ width: Math.round(w / zoom), height: Math.round(h / zoom), theme, scale: zoom, three, look: !today, calm, phone: w < 500 });
        try {
            if (extra === 'example') await require('./example.js')(page);
            await go(page, name);
            if (!today) await dress(page);
            await page.waitForTimeout(600);
            if (three) {
                if (!(await page.evaluate(() => mtHasWebGL()))) console.log('  no WebGL in this browser');
                await page.evaluate(() => mtSetView('twin'));
                await page.waitForFunction(() => mt.twin || mt.twinDead, null, { timeout: 60000 });
                await page.waitForTimeout(2500);
            }
            if (click) { await page.click(click); await page.waitForTimeout(500); }
            await page.waitForTimeout(wait);
            const file = `room-${name}-${state}-${size}-${theme}${extra ? '-' + extra : ''}.png`;
            await page.screenshot({ path: path.join(out, file) });
            console.log(file, Math.round(fs.statSync(path.join(out, file)).size / 1024) + ' KB');
        } catch (e) { console.log('FAILED', shot, e.message.split('\n')[0]); }
        await browser.close();
    }));
})();
