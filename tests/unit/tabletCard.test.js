// Owner: Role 3, Jun Kai. <Jun Kai start>
// The card for a silent tablet: its lines played through every cause of the model in helpers/tabletWorld.js, its first line
// for each kind of incident, the address it may show, and how the panel and the incident file draw it. Run with: npm run test:unit
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const playbooks = require('../../backend/features/aiops/playbooks');
const { forTablets } = require('../../backend/core/pcAddress');
const world = require('./helpers/tabletWorld');
const { incidentPage } = require('./helpers/incidentPage');

const ROOT = path.join(__dirname, '../..');
const ONE = { id: 7, detector: 'tablets', kind: 'offline', subject: 'dev-1', evidence: { name: 'Entrance' } }, ALL = { id: 8, detector: 'tablets', kind: 'all-offline', subject: null, evidence: { names: ['Entrance', 'Foyer'] } };
const stepsOf = (incident) => playbooks.helpFor(incident, null).steps;
const rowsOf = (steps) => steps.flatMap((step) => step.cases || []);

// every world, for a person who can open the settings of the tablet and for one who cannot: the ones that ended well, and all steps
function playAll(steps) {
    const sum = { runs: 0, solved: 0, it: 0, bad: [], steps: 0, most: 0 };
    for (const locked of [false, true]) for (const { causes, state } of world.worlds) {
        const { end, s, log } = world.play(steps, state, locked);
        sum.runs += 1; sum.steps += log.length; sum.most = Math.max(sum.most, log.length);
        if (end === 'solved') sum.solved += 1;
        else if (end === 'it' && (world.onlyIt(s) || (locked && !s.onWifi))) sum.it += 1;
        else sum.bad.push(`${causes.join('+')} ${locked ? 'locked ' : ''}${end}: ${log.join(' ')}`);
    }
    return sum;
}

test('who follows the card gets every tablet back, or ends at IT support where nobody else can help', () => {
    assert.equal(world.worlds.length, 135);
    for (const incident of [ONE, ALL]) assert.deepEqual(playAll(stepsOf(incident)), { runs: 270, solved: 196, it: 74, bad: [], steps: 1335, most: 11 });
    // no line is there for nothing: without any one of them a person ends worse, or walks another way
    const steps = stepsOf(ONE), whole = JSON.stringify(playAll(steps));
    let lines = 0;
    for (const row of rowsOf(steps)) for (const line of row.lines.filter((l) => l.does)) {
        lines += 1;
        const less = steps.map((step) => (!step.cases ? step : { ...step, cases: step.cases.map((r) => (r !== row ? r : { ...r, lines: r.lines.filter((l) => l !== line) })) }));
        assert.notEqual(JSON.stringify(playAll(less)), whole, `${row.key}: ${line.does}`);
    }
    assert.equal(lines, 21);
});

test('a new address of the server PC needs the warning line and then the name', () => {
    const play = (steps) => world.play(steps, { ...world.HEALTHY, asks: 'old' });
    const steps = stepsOf(ONE);
    assert.deepEqual(play(steps).log, ['wifi', 'open', 'compare', 'accept', 'more', 'find', 'name']);
    const without = (...keys) => steps.map((step) => (step.cases ? { ...step, cases: step.cases.filter((row) => !keys.includes(row.key)) } : step));
    assert.equal(play(without('name')).end, 'none');
    assert.notEqual(play(without('warning')).end, 'solved');
    // only somebody who read the same numbers is sent past the warning
    const row = rowsOf(steps).find((r) => r.key === 'warning').lines;
    assert.deepEqual(row.map((l) => l.does), ['compare', 'accept', 'open']);
    assert.match(row[1].text, /^It has the same numbers as the address below: /);
    assert.match(row[2].text, /^It has other numbers: do not go on\./);
});

test('each sentence tells the step that the model plays for it, and nothing dangerous', () => {
    const TELLS = {
        power: /^Plug it in, wait a minute and switch it on\.$/, wifi: /[Ll]ook in \*\*Settings\*\*, \*\*Wi-Fi\*\*/, join: /^It is not on the Wi-Fi of the kiosk: join it/, router: /not in the list.*: look whether the Wi-Fi router has power\.$/,
        lamp: /^No lamp on the router is on: switch it on/, open: /[Oo]pen the kiosk page (again: type the address below|with the address below)/, compare: /^Look at the address in the bar/, accept: /press \*\*Advanced\*\* \(or \*\*Show Details\*\*\) and go on to the page\.$/,
        clear: /^Not in use any more: clear its name/, find: /look for an entry that is \*\*Online\*\* and begins with \*\*dev-\*\*/, name: /^Exactly one entry fits: clear the name of the old entry first, then give that name to the new one/,
        pc: /^Look at the server PC: is it on the network/, pcjoin: /^It is not: connect it again, then open the kiosk page again\.$/, it: /call IT support/
    };
    assert.deepEqual(Object.keys(TELLS).sort(), Object.keys(world.FITS).sort());
    for (const incident of [ONE, ALL]) {
        const steps = stepsOf(incident);
        for (const row of rowsOf(steps)) {
            for (const { does, text } of row.lines) { if (does !== null) assert.match(text, TELLS[does], `${row.key} ${does}`); }
            assert.match(row.short, /^[A-Z].*[.?]$/);
            // the short words name the first step of the line
            assert.match(row.short, { power: /Plug it in/, wifi: /Wi-Fi/, compare: /Compare the address/, open: /^Open the kiosk page again/, clear: /Clear its name/, find: /new tablet/ }[row.lines[0].does], row.key);
        }
        const text = steps.map((step) => step.text).join(' ');
        // a reader that knows only text gets every word of the card
        for (const said of steps.flatMap((step) => [step.title, ...(step.more || []), ...(step.cases || []).flatMap((row) => [row.sees, ...row.lines.map((l) => l.text)])]).filter(Boolean)) assert.ok(text.includes(said), said);
        assert.doesNotMatch(text, /restart|unplug|reset|Kiosk server|Operating Hours|probab|percent|%|\{|undefined|null/i);
    }
});

test('the first line fits the incident: one tablet, all of them, and a test', () => {
    const lead = (incident) => { const steps = stepsOf(incident); assert.deepEqual(steps.map((s) => s.lead === true), steps.map((s, i) => i === 0)); return steps[0].text; };
    assert.equal(lead(ONE), 'Go to the tablet **Entrance** and look at its screen before you touch it.');
    assert.equal(lead({ ...ONE, evidence: { name: ' Tablet 2 ' } }), 'Go to **Tablet 2** and look at its screen before you touch it.');
    for (const evidence of [{}, null, 'x', { name: 5 }, { name: ' ' }]) assert.equal(lead({ ...ONE, evidence }), 'Go to the tablet and look at its screen before you touch it.');
    assert.equal(lead(ALL), 'Go to the nearest tablet and look at its screen before you touch it.');
    assert.equal(lead({ ...ONE, evidence: { name: 'Entrance', test: true } }), 'This is a test incident, so nobody has to go to a tablet. On a real one, go to the tablet **Entrance** and look at its screen before you touch it.');
    assert.equal(lead({ ...ALL, evidence: JSON.stringify({ test: true }) }), 'This is a test incident, so nobody has to go to a tablet. On a real one, go to the nearest tablet and look at its screen before you touch it.');
    const last = (incident) => stepsOf(incident).pop().text;
    assert.match(last(ALL), /Then do the same on the other tablets\./);
    assert.doesNotMatch(last(ONE), /other tablets/);
});

test('an address counts for the tablets only when it is of a real network of the PC', () => {
    const of = (list) => list.map(([name, address]) => ({ interface: name, address }));
    const saved = process.env.PREFERRED_INTERFACE;
    delete process.env.PREFERRED_INTERFACE;
    try {
        const REAL = ['Wi-Fi', '192.168.1.20'], HYPER = ['vEthernet (WSL)', '172.28.0.1'], MADE = ['Ethernet', '169.254.7.7'];
        assert.equal(forTablets(of([REAL, HYPER]), '192.168.1.20'), 'yes');
        assert.equal(forTablets([], 'localhost'), 'none');
        assert.equal(forTablets(of([MADE]), '169.254.7.7'), 'none');
        assert.equal(forTablets(of([['Loop', '127.0.0.2']]), '127.0.0.2'), 'none');
        assert.equal(forTablets(of([HYPER]), '172.28.0.1'), 'unsure');
        assert.equal(forTablets(of([['ProtonVPN', '10.2.0.2']]), '10.2.0.2'), 'unsure');
        for (const name of ['Ethernet 2', 'WiFi', 'WLAN']) assert.equal(forTablets(of([[name, '10.0.0.5']]), '10.0.0.5'), 'yes', name);
        assert.equal(forTablets(of([MADE, REAL]), '169.254.7.7'), 'unsure');
        assert.equal(forTablets(of([REAL]), 'localhost'), 'unsure');
        assert.equal(forTablets(of([HYPER]), '172.28.0.1', true), 'yes'); // a person set this address
        assert.equal(forTablets(of([MADE]), '169.254.7.7', true), 'none');
        process.env.PREFERRED_INTERFACE = 'vethernet (wsl)'; // or this adapter
        assert.equal(forTablets(of([HYPER]), '172.28.0.1'), 'yes');
    } finally { if (saved === undefined) delete process.env.PREFERRED_INTERFACE; else process.env.PREFERRED_INTERFACE = saved; }
});

test('the server says with the code whether a tablet can use its address, and leaves the rest of the answer alone', async () => {
    const code = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8').replace(/\r\n/g, '\n');
    const cut = (from, to) => { const at = code.indexOf(from); assert.ok(at >= 0, from); return code.slice(at, code.indexOf(to, at) + to.length); };
    const answer = async (adapters, { env = {}, argv = [] } = {}) => {
        let handler, body;
        const pc = vm.createContext({
            console: { log() {}, warn() {}, error() {} }, process: { env, argv: ['node', 'server.js', ...argv] }, sslOptions: {}, PORT: 3000, localIP: 'start', interfaceName: 'start', QRCode: { toString: async (url) => `<svg>${url}</svg>` },
            os: { networkInterfaces: () => Object.fromEntries(adapters.map(([name, address]) => [name, [{ family: 'IPv4', internal: false, address }]])) },
            require: (name) => require(path.join(ROOT, 'backend', name)), app: { get: (route, fn) => { handler = fn; } }
        });
        vm.runInContext([cut('function getAllNetworkIPs() {', '\n}'), cut('function getSelectedIP() {', '\n}'), cut('const addressNow = () => {', '\n};'), cut("\napp.get('/api/generate-qr'", '\n});')].join('\n'), pc);
        await handler({}, { json: (sent) => { body = sent; }, status() { return this; } });
        return body;
    };
    const REAL = ['Wi-Fi', '192.168.1.20'], HYPER = ['vEthernet (WSL)', '172.28.0.1'];
    const whole = await answer([HYPER, REAL]);
    assert.deepEqual({ ...whole }, { success: true, qrSvg: '<svg>https://192.168.1.20:3000/feedback</svg>', url: 'https://192.168.1.20:3000/feedback', ip: 'start', interface: 'start', port: 3000, forTablets: 'yes' });
    assert.deepEqual([(await answer([])).forTablets, (await answer([])).url], ['none', 'https://localhost:3000/feedback']);
    assert.equal((await answer([['Ethernet', '169.254.7.7']])).forTablets, 'none');
    assert.equal((await answer([HYPER])).forTablets, 'unsure');
    assert.equal((await answer([HYPER], { env: { SERVER_IP: '172.28.0.1' } })).forTablets, 'yes');
    assert.equal((await answer([HYPER], { argv: ['--ip=172.28.0.1'] })).forTablets, 'yes');
    assert.equal((await answer([HYPER], { env: { SERVER_IP: '10.0.0.9' } })).forTablets, 'unsure');
});

// ---- the page ----
const NOW = Date.parse('2026-12-25T02:00:00Z');
const row = (over) => ({ id: 7, detector: 'tablets', kind: 'offline', subject: 'dev-1', severity: 'warn', status: 'open', title: 'Entrance offline for 25 minutes', evidence: { name: 'Entrance' }, opened_at: '2026-12-25T01:30:00Z', last_seen_at: '2026-12-25T01:59:00Z', occurrences: 3, look: 'found', ...over });
const cardOf = (incident) => ({ success: true, incident, events: [], guide: null, help: playbooks.helpFor(incident, null), fix: null, fixKind: null });
const drawn = (over, status) => {
    const page = incidentPage(NOW), incident = row(over);
    if (status) { page.set({ status }); page.run('incidentsStatus = status'); }
    const said = page.show(incident, cardOf(incident));
    return { page, said, panel: page.parts['mt-f-body'].innerHTML, file: page.parts['mt-file'].innerHTML };
};
const cardIn = (html) => (html.match(/<div class="inc-card">.*?<\/button><\/div>/s) || [''])[0];

test('the panel and the incident file show the same card, each line folded with its own name', () => {
    for (const incident of [{}, { kind: 'all-offline', subject: null, evidence: { names: ['A', 'B'] } }]) {
        const { panel, file } = drawn(incident);
        assert.ok(cardIn(panel).length > 3000);
        assert.equal(cardIn(file), cardIn(panel));
        assert.equal(cardIn(panel).split('<div class="inc-address"').length, 2);
        const names = [...cardIn(panel).matchAll(/<details class="inc-(?:case|more)" data-k="card:7:(\w+)"><summary data-act="fold" data-h="card-(\w+)">/g)].map((m) => { assert.equal(m[1], m[2]); return m[1]; });
        assert.deepEqual(names, ['dark', 'offline', 'warning', 'start', 'other', 'absent', 'more', 'name', 'still']);
        assert.doesNotMatch(panel + file, /undefined|\*\*|null/);
        // the file has the card in place of the button that leads to the panel
        assert.doesNotMatch(file, /data-act="to-panel"/);
    }
    // another incident keeps its button and its list
    const disk = drawn({ detector: 'disk', kind: 'full', subject: null, evidence: {} });
    assert.match(disk.file, /data-act="to-panel"/);
    assert.doesNotMatch(disk.file, /inc-steps/);
    assert.match(drawn({ evidence: { name: '<img src=x>' } }).panel, /Go to the tablet <strong>&lt;img src=x&gt;<\/strong>/);
});

test('an incident that is over, or not found any more, sends nobody to a tablet', () => {
    for (const over of [{ status: 'resolved', resolved_at: '2026-12-25T01:59:30Z', resolved_by: 'auto', resolve_reason: 'cleared' }, { status: 'resolved', resolved_at: '2026-12-25T01:59:30Z', verdict: 'false-alarm', verdict_by: 'x', verdict_at: '2026-12-25T01:59:30Z' }, { look: 'gone' }]) {
        const { panel, file } = drawn(over);
        assert.doesNotMatch(panel + file, /inc-card|inc-address|before you touch it/, JSON.stringify(over));
    }
    // the checks pause while the kiosk is closed and just after it opened, and then the panel says that there is nothing to do
    const checks = (own, quietNow) => ({ enabled: true, quietNow, lastTickAt: '2026-12-25T01:59:30Z', nextTickAt: '2026-12-25T02:00:30Z', detectors: [{ key: 'tablets', label: 'T', enabled: true, state: 'normal', ...own }] });
    for (const status of [checks({}, true), checks({ note: 'Watching again since 9:55 am' }, false)]) {
        const { panel, file } = drawn({ look: 'old' }, status);
        assert.match(panel, /<p class="mt-go-q">Nothing to do now<\/p>/);
        assert.match(file, /<dt>What to do<\/dt><dd>Nothing now\.<\/dd>/);
        assert.doesNotMatch(panel + file, /inc-card|before you touch it/);
    }
    // the kiosk server is not checked then either, and its steps stay as they are
    const { said } = drawn({ detector: 'services', kind: 'down', subject: 'kiosk', evidence: {}, look: 'old' }, checks({}, true));
    assert.match(said.panel, /the kiosk server is not watched while it is closed/);
    assert.doesNotMatch(said.panel, /finds the tablet silent/);
    // a pause with another reason leaves the card where it is, and so does a check that found the tablet silent
    for (const [look, status] of [['old', checks({ state: 'no-data' }, false)], ['found', checks({}, true)]]) assert.ok(cardIn(drawn({ look }, status).panel), look);
    const test = drawn({ test: true, evidence: { name: 'Entrance', test: true } });
    for (const html of [test.panel, test.file]) assert.match(cardIn(html), /<p class="mt-go-q">This is a test incident, so nobody has to go to a tablet\. On a real one, go to the tablet/);
});

test('the card shows an address only when the server says a tablet can use it, and takes an old one away', async () => {
    const { page } = drawn({}), draw = () => page.run("incidentAddressHtml('W')"), URL = 'https://192.168.1.20:3000/feedback';
    page.run('painted = 0; renderIncidents = () => { painted += 1; };');
    const ask = async (reply) => { page.set({ reply }); page.run('incidentAddress.at = 0; incidentAddress.asking = false; incidentsFetch = (...asked) => { lastAsked = asked; return reply(); };'); draw(); await new Promise((done) => setImmediate(done)); return draw(); };
    assert.match(draw(), /data-s="wait".*Asking the server PC for its address\./);
    const good = { success: true, qrSvg: '<svg a="#"></svg>', url: URL, forTablets: 'yes' };
    const shown = await ask(async () => good);
    assert.match(shown, /data-s="yes"><img src="data:image\/svg\+xml,%3Csvg%20a%3D%22%23%22%3E%3C%2Fsvg%3E"/);
    assert.ok(shown.includes(`<b class="inc-url">${URL.replace('/feedback', '<wbr>/feedback')}</b><p>W</p>`));
    assert.deepEqual([page.run('lastAsked[0]'), page.run('painted')], ['/api/generate-qr', 1]);
    // every answer after a good one replaces it, and only a clear yes with a whole address and its code is one
    for (const [reply, state] of [[async () => ({ ...good, forTablets: 'none' }), 'none'], [async () => ({ ...good, forTablets: 'unsure' }), 'unsure'], [async () => { throw new Error('no answer'); }, 'unread'],
        [async () => ({ ...good, forTablets: undefined }), 'unread'], [async () => ({ ...good, url: 'https://localhost:3000/feedback' }), 'unread'], [async () => ({ ...good, url: URL + '"><script>' }), 'unread'], [async () => ({ ...good, qrSvg: undefined }), 'unread']]) {
        await ask(async () => good);
        const html = await ask(reply);
        assert.match(html, new RegExp(`^<div class="inc-address" data-s="${state}">`), state);
        assert.doesNotMatch(html, /192\.168|<img|localhost/);
        assert.match(html, /do not go past a warning on a tablet\./);
    }
    // not asked again before 25 seconds, and never twice at a time
    let asked = 0;
    page.set({ reply: () => { asked += 1; return new Promise(() => {}); } });
    page.run(`incidentAddress.at = Date.now() - 24000;`); draw();
    assert.equal(asked, 0);
    page.run(`incidentAddress.at = Date.now() - 25000;`); draw(); draw();
    assert.equal(asked, 1);
    // the question stops after 10 seconds, so a server that hangs does not keep an old address on the card
    page.set({ setTimeout: (run, ms) => { if (ms === 10000) page.set({ stop: run }); return 1; } });
    await ask(async () => good);
    assert.match(await ask(() => new Promise((ok, no) => { page.run('lastAsked[1].signal').addEventListener('abort', () => no(new Error('stopped'))); })), /data-s="yes"/);
    page.run('stop()');
    await new Promise((done) => setImmediate(done));
    assert.match(draw(), /data-s="unread"/);
});
// <Jun Kai end>
