// Owner: Role 3, Jun Kai.
// flat.js <state>: does everything of the map work when 3D (WebGL) is switched off? Presses every part and every station
// by mouse and by keyboard, plays back a past moment, and asks for the live twin. Never presses a fix, a check or a false alarm
const { open, dress, go } = require('../shoot.js');
const state = process.argv[2] || 'normal';
(async () => {
  const res = [], say = (ok, what, more = '') => { res.push(ok); console.log((ok ? 'right  ' : 'WRONG  ') + what + (more ? '  | ' + String(more).replace(/\s+/g, ' ').slice(0, 150) : '')); };
  const { browser, page } = await open({ width: 1440, height: 900, theme: 'light' });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await dress(page); await go(page, 'maintenance'); await page.waitForTimeout(1500);
  say(await page.evaluate(() => !document.createElement('canvas').getContext('webgl2') && !document.createElement('canvas').getContext('webgl')), 'the browser gives no WebGL');
  // the panel of a part and that of a station are two places of the product; one of them has to be on the screen
  const slot = () => page.evaluate(() => ['#mt-part-slot', '#mt-fault-slot'].map((q) => { const e = document.querySelector(q), r = e && e.getBoundingClientRect(); return e && r.width > 40 && r.height > 20 && r.bottom > 60 && r.top < innerHeight ? e.innerText.trim() : ''; }).filter(Boolean).join(' '));
  const shut = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };
  const all = await page.evaluate(() => [...document.querySelectorAll('.mt-node[data-node], .mt-step[data-step]')].map((e) => (e.dataset.node ? `.mt-node[data-node="${e.dataset.node}"]` : `.mt-step[data-step="${e.dataset.step}"]`)));
  for (const sel of all) {
    const name = await page.evaluate((s) => (document.querySelector(s).getAttribute('aria-label') || document.querySelector(s).textContent).split(':')[0].trim(), sel);
    const el = page.locator(sel).first();
    if (!(await el.isVisible())) { console.log('left out ' + sel + ' ' + name + ': not on the screen'); continue; }
    for (const how of ['mouse', 'keyboard']) {
      await shut(); const before = await slot();
      try { await page.evaluate(() => scrollTo(0, 0)); if (how === 'mouse') await el.click({ timeout: 2500 }); else { await el.focus(); await page.keyboard.press('Enter'); } } catch (e) { say(false, name + ' by ' + how, e.message.split('\n').slice(0, 4).join(' ')); continue; }
      await page.waitForTimeout(350); const now = await slot();
      say(!!now && now !== before, name + ' by ' + how + (now ? '' : ' opens nothing'), now);
    }
  }
  await shut();
  // the product plays a past moment only in its 3D view, so without 3D the line of the 24 hours must not offer it
  const line = await page.evaluate(() => { const e = document.querySelector('#room-strip .rm-line'); return e ? { play: 'play' in e.dataset, hand: getComputedStyle(e).cursor } : null; });
  say(!!line && !line.play && line.hand !== 'pointer', 'the line of the 24 hours does not offer the playback', JSON.stringify(line));
  // the live twin is asked for: the page has to say why it is not there, and the map stays
  const twin = page.locator('#mt-views').getByText(/live twin/i).first();
  if (await twin.isVisible().catch(() => false)) {
    await twin.click({ timeout: 2500 }).catch((e) => say(false, 'Live twin can be pressed', e.message)); await page.waitForTimeout(1200);
    const t = await text(); say(/needs 3D graphics|map shows the same parts/i.test(t), 'Live twin says why it is not there', (t.match(/[^\n]*(needs 3D graphics|same parts)[^\n]*/i) || [''])[0]);
    say(await page.evaluate(() => { const r = document.querySelector('#mt-map').getBoundingClientRect(); return r.width > 300 && r.height > 150; }), 'the map stays on the screen');
  } else say(true, 'Live twin is not offered without 3D');
  say(!errors.length, 'no script error', errors[0]);
  console.log(state + ': ' + res.filter(Boolean).length + ' right, ' + res.filter((x) => !x).length + ' wrong');
  await browser.close();
})().catch((e) => { console.log(e.message.slice(0, 300)); process.exit(1); });
