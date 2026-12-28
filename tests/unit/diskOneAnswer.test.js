// Owner: Role 3, Jun Kai.
// Every place that shows a time until the disk is full says the same one: the answer of
// backend/features/maintenance/predict.js. The readings are made up. Each text comes from the real function of its page, and
// the Hardware page and the Dashboard get their answer through the real route. The list of the places is in
// docs/features/disk-forecast.md. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

process.env.TZ = 'Asia/Singapore';
const root = (name) => path.join(__dirname, '..', '..', name);
const read = (name) => fs.readFileSync(root(name), 'utf8');
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { all: (sql, params, done) => done(null, /AS used|AS n,/.test(sql) ? [] : [{ next: null, days: 0, oldest: null, newest: null }]), get: () => {}, run: () => {} } };
const routes = require('../../backend/features/hardware/routes');
const predict = require('../../backend/features/maintenance/predict');
const windows = require('../../backend/features/maintenance/windows');
const { withDisk } = require('../../backend/features/maintenance/archiveRoom');
const detectors = require('../../backend/features/aiops/detectors');

const HOUR = 3600000, DAY = 24 * HOUR, LAST = Date.parse('2026-12-16T04:00:00Z'), TOTAL = 500, RISE = 'drift:rising:disk';
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();
const page = (files, give, box) => vm.runInNewContext(files.map((f) => read('frontend/admin/js/' + f)).join('\n') + `\n;({ ${give} })`, box);
const quiet = { log() {}, error() {}, debug() {} };
const card = page(['maintenanceTimeline.js'], 'mtlDisk, mtlDiskNews, mtlDiskSoon, mtlWindow, mtlRoom, mtlWin, mtlRoomState', { mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500, miEsc: String, sessionStorage: { getItem: () => 'system_admin' } });
const shown = {};
const hardware = page(['hardware.js'], 'renderHardwareForecast, hardwareDiskLeftOut, hardwareForecastInfo, hardwareForecastFacts, setMode: (m) => { hardwareMode = m; }, underGraph: () => hardwareDiskForecastText', {
    document: { addEventListener() {}, getElementById: (id) => (shown[id] = shown[id] || {}) }, window: { addEventListener() {} }, localStorage: { getItem: () => null }, console: quiet, escapeHtmlSafe: String
});
const facts = page(['incidents.js'], 'incidentFacts', { document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} }, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, console: quiet });

// used(h): GB used h hours before LAST; days: since when there are readings; more: the question comes that many hours after LAST.
// A reading is the average of its hour, and at LAST the newest hour has only just begun
const readings = (used, { days = 30, more = 0 } = {}) => Array.from({ length: days * 24 + 1 }, (_, i) => days * 24 - i).map((h) => ({ t: LAST - h * HOUR, v: Math.round(used(h || more ? h - 0.5 : 0) * 10) / 10 }));
const slow = (perDay, now) => (h) => now - (perDay * h) / 24;
const log = (h) => 470 - 2 * Math.min(h, 6) - 0.3 * h / 24; // 2 GB an hour for 6 hours, 30 GB free

// what the small card of the dashboard says for it
const BRIEF = {
    'at the speed of the newest 3 hours of readings': 'until the disk is full at this speed',
    'at the speed before the break in the readings': 'until the disk is full at its last speed',
    'at the speed of the newest 24 hours of readings': 'until the disk is full at its 24 h speed'
};

// text: the words of every place, worked out by hand
const WORLDS = {
    'days with a range': { used: (h) => 440 - 5 * h / 24 - (Math.floor(h / 24) % 2 ? 1 : 0), text: 'about 12 days', range: true },
    'weeks away': { used: slow(1, 400), text: 'about 100 days' },
    'something fills it now': { used: log, text: 'about 15 hours', basis: 'at the speed of the newest 3 hours of readings' },
    'the PC was off for a night': { used: log, more: 14, text: 'about 15 hours', basis: 'at the speed before the break in the readings' },
    'the PC was off for a weekend': { used: log, more: 62, text: 'about 15 hours', old: true },
    'an open incident about the rise': { used: (h) => 470 - 8 * Math.min(h, 24) / 24 - 0.3 * h / 24, open: true, text: 'about 4 days', basis: 'at the speed of the newest 24 hours of readings' },
    'a copy that is over': { used: (h) => 440 - 30 * Math.max(0, Math.min(1, (h - 6) / 3)) - 0.25 * h / 24, open: true, text: 'about 231 days', came: 30, range: true },
    '35 hours': { used: (h) => 470 - 0.87 * Math.min(h, 12), text: 'about 34 hours', basis: 'at the speed of the newest 3 hours of readings' },
    'less than a day': { used: slow(5, 499), text: 'less than a day' },
    'more than 10 years': { used: slow(0.05, 200), text: 'more than 10 years' },
    'an old estimate with a range': { used: (h) => 440 - 5 * h / 24 - (Math.floor(h / 24) % 2 ? 1 : 0), more: 48, text: 'about 10 days', old: true, range: true },
    'an old estimate': { used: slow(5, 440), more: 48, text: 'about 10 days', old: true },
    'an old estimate whose date is over': { used: slow(5, 494), more: 70, text: 'date has passed', old: true, over: true },
    'a range from today': { used: (h) => 495 - 1.2 * h / 24 - (Math.floor(h / 48) % 2 ? 2.5 : 0), text: 'about 3 days', range: true },
    'not growing': { used: () => 300, text: 'not growing', none: true },
    'emptier each day': { used: slow(-1, 300), text: 'not growing', none: true, emptier: true },
    'too few days': { used: slow(5, 440), days: 3, learning: true },
    'not read': { failed: true }
};
async function places(world) {
    const now = LAST + (world.more || 0) * HOUR, points = world.failed ? [] : readings(world.used, world);
    const current = predict.predictor({ clock: () => now, load: async () => { if (world.failed) throw new Error('down'); return { points, totalGb: TOTAL }; }, rise: async () => !!world.open });
    const answer = await current(), was = predict.current;
    let sent;
    predict.current = async () => answer;
    try {
        const handler = routes.stack.find((l) => l.route && l.route.path === '/series').route.stack.at(-1).handle;
        await handler({ query: { range: '24h', horizon: '24' } }, { status() { return this; }, json: (body) => { sent = JSON.parse(JSON.stringify(body)); } });
    } finally { predict.current = was; }
    assert.equal(sent.success, true, JSON.stringify(sent));
    const forecast = sent.forecast, out = {}, info = hardware.hardwareForecastInfo(forecast);
    const open = world.open ? { list: [{ fingerprint: RISE, status: 'open' }] } : null;
    out['Maintenance: the card'] = plain(card.mtlDisk(answer, !!open));
    const soon = card.mtlDiskSoon(answer);
    out['Maintenance: the sentence at the top'] = soon ? `${soon.text}. ${soon.sub}` : null;
    card.mtlRoomState.data = withDisk({ state: 'ready', records: 4, counts: { feedback: 4, lostFound: 0, photos: 0 }, keep: { feedback: { amount: 1, unit: 'years' }, lostFound: null }, deleteAfter: true, includePhotos: true, sameDrive: true, photoBytes: 0, zipBytes: 0, photosFreedBytes: 0, freedBytes: 0, uploadsBytes: null }, answer, now);
    out['Maintenance: the archive row'] = plain(card.mtlRoom().more);
    hardware.setMode('forecast');
    hardware.renderHardwareForecast(forecast, null);
    out['Hardware: the line of the tile'] = shown['hardware-disk-next'].textContent;
    out['Hardware: the numbers under the graph'] = plain(shown['hardware-forecast-facts'].innerHTML).split('Disk full in')[1];
    out['Hardware: the facts of the disk'] = hardware.hardwareForecastFacts('disk', info, 88).map((f) => f.join(' ')).join(' | ');
    out['Hardware: the text of the graph'] = hardware.underGraph();
    const widgets = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console: quiet, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '', fetch: async () => ({ ok: true, status: 200, json: async () => sent }) });
    vm.runInContext(read('frontend/admin/js/dashboardWidgets.js') + '\nthis.widgets = dashboardWidgets;', widgets);
    const it = { type: 'forecast', size: 'M' };
    await widgets.widgets.load(widgets.widgets.needsOf(it));
    out['Dashboard: the disk card'] = plain(widgets.widgets.html(it, { w: 400, h: 170 }, 'Disk forecast'));
    // at 90 % the alarm of the full disk names the time too, and the slow rise when it could fill the disk soon
    const input = { points, totalGb: TOTAL, percent: 91, readAt: now, sensitivity: 5, now, rising: !!world.open }, full = points.length ? detectors.detectDisk(input) : null;
    if (full && full.detector) {
        out['Incident: disk filling up'] = `${full.title}. ${full.explanation}`;
        out['Incident: its facts'] = JSON.stringify(facts.incidentFacts({ ...full, status: 'open' }));
    }
    const series = points.filter((p) => p.t > now - 7 * DAY).map((p) => ({ t: p.t, v: p.v / TOTAL * 100 }));
    const creep = points.length ? detectors.detectDrift({ series, metric: 'disk', now, sensitivity: 5, disk: { points, totalGb: TOTAL } }) : null;
    if (creep && creep.detector) out['Incident: slow creep'] = creep.explanation;
    const ranked = windows.recommend({ now, hours: 2, list: null, evidence: null, archiveRuns: [], disk: answer });
    return { answer, out, ranked, sent };
}

test('every place says the same time until the disk is full', async () => {
    for (const [name, world] of Object.entries(WORLDS)) {
        const { answer, out, ranked } = await places(world), at = (place) => `${name}, ${place}: ${out[place]}`;
        for (const [place, text] of Object.entries(out)) {
            if (text === null || (place === 'Maintenance: the archive row' && (world.none || world.over || world.learning || world.failed))) continue;
            if (world.failed || world.learning) {
                if (!/graph$|^Incident/.test(place)) assert.match(text, world.failed ? /could not be read|not available|not ready/ : /needs 3 more days|not ready/i, at(place));
                // only the alarm of a fast rise names a time before there is a forecast, at the speed it was found with
                if (place !== 'Incident: slow creep') assert.doesNotMatch(text, /about \d|full in \d/, at(place));
            } else if (place === 'Hardware: the text of the graph') {
                if (world.basis) assert.ok(text.includes(world.basis), at(place));
            } else if (place === 'Dashboard: the disk card') { // the number stands alone there
                assert.ok(text.toLowerCase().includes(world.text.replace(/^about /, '')), at(place));
                // the card names the time, the range and the free space. The copy has no room here, Hardware and Maintenance name it
                if (world.came) assert.match(text, /until the disk is full \(\d+ to \d+\) \d+ of \d+ GB free$/, at(place));
                if (world.basis) assert.ok(text.includes(BRIEF[world.basis]), at(place));
            } else if (place === 'Incident: its facts' && world.none) continue;
            else if (place === 'Incident: disk filling up' && world.none) assert.match(text, /not been growing/, at(place));
            else if (place === 'Maintenance: the card' && (world.none || world.over)) assert.match(text, world.none ? /The disk is not growing/ : /The estimated full date has passed/, at(place));
            else assert.ok(text.toLowerCase().includes(world.text), at(place));
            if (world.basis && /^Incident: (disk|slow)/.test(place)) assert.ok(text.toLowerCase().includes(world.basis.slice(0, 27)), at(place));
            // a copy that is over is named beside the usual growth
            if (world.came && /the card|text of the graph|disk filling up/.test(place)) assert.match(text, /30 GB (came|of the last)[^.]*24 hours/, at(place));
        }
        // a disk that gets emptier has no growth below zero
        for (const [place, text] of Object.entries(out)) assert.doesNotMatch(text || '', /-\d[\d.]* GB/, at(place));
        if (world.emptier) {
            assert.match(out['Hardware: the facts of the disk'], /Growth None the disk got emptier by 1 GB per day over the last \d+ days/);
            assert.match(out['Incident: its facts'], /"label":"Growth","value":"None","hint":"the disk got emptier by 1 GB a day /);
        }
        // the rough range is the same one everywhere, and only beside whole days. The Hardware page names the day of an old estimate instead
        const small = (/\((\d+ to \d+|not before \d+)\)/.exec(out['Dashboard: the disk card']) || [])[1];
        const ranges = ['Maintenance: the card', 'Hardware: the numbers under the graph', 'Hardware: the facts of the disk'].map((place) => (/(\d+ to \d+ days|not before \d+ days)/i.exec(out[place]) || [''])[0].toLowerCase()).concat(small ? small + ' days' : '');
        if (!world.open && !world.old) assert.equal(new Set(ranges).size, 1, name + ': ' + JSON.stringify(ranges));
        if (world.range) assert.match(ranges[0], /\d/, name);
        // the row about a quiet time counts with the first day of that answer
        assert.equal(ranked.fullAt, answer && answer.left && answer.usable && !world.none ? answer.left.firstAt : null, name);
    }
});

test('the small disk card never names a time without its range, also beside a copy and for an old estimate', async () => {
    const seen = {};
    for (const [name, world] of Object.entries(WORLDS)) {
        const { answer, out } = await places(world), left = answer && answer.left, said = out['Dashboard: the disk card'];
        if (!left || ['none', 'over', 'due'].includes(left.kind)) continue;
        // a time from the speed of some hours has no range, so the card says which speed. Whole days have none when their first and their last day are the same, or both are over 10 years
        const wanted = left.range ? '(' + left.range.replace(/ days$/, '') + ')' : left.kind !== 'days' ? BRIEF[left.basis].replace('until the disk is full ', '') : '';
        if (!wanted) assert.ok(answer.daysLow === answer.daysHigh || answer.daysLow > 3650, name + ': ' + JSON.stringify([answer.daysLow, answer.daysHigh]));
        assert.ok(said.includes('until the disk is full' + (wanted && ' ' + wanted)), name + ': ' + said);
        if (left.range) seen[[left.came ? 'copy' : '', answer.stale ? 'old' : ''].join('') || 'range'] = true;
    }
    assert.deepEqual(Object.keys(seen).sort(), ['copy', 'old', 'range']);
});

test('the growth and the 24 hours on the Hardware page go by the speed of the answer, and the card says what is not known yet', async () => {
    const { answer, out } = await places(WORLDS['something fills it now']), facts = out['Hardware: the facts of the disk'];
    assert.ok(answer.left.gbPerDay > 40 && answer.gbPerDay < 10, JSON.stringify([answer.left.gbPerDay, answer.gbPerDay]));
    assert.ok(facts.includes(`Growth ${answer.left.gbPerDay} GB per day at the speed of the newest 3 hours of readings`), facts);
    assert.match(facts, /^In 24 hours 9[78]% /); // from 88 %
    const goesOn = /The next hours of readings show whether it goes on/;
    assert.match((await places(WORLDS['the PC was off for a night'])).out['Maintenance: the card'], goesOn);
    assert.doesNotMatch(out['Maintenance: the card'], goesOn);
    // on a PC with office hours the newest 24 hours of readings are not the last 24 hours
    const leftOut = (inDays) => hardware.hardwareDiskLeftOut({ left: { kind: 'days' }, lately: { gb: 20.4, inDays, told: false } });
    assert.deepEqual([leftOut(1), leftOut(3.1)], [' Not counted: 20 GB of the last 24 hours.', ' Not counted: 20 GB of the newest 24 hours of readings.']);
});

test('a day that is a year away has its year, and a small amount is not 0 GB', async () => {
    const far = plain(card.mtlDisk((await places({ used: slow(0.3, 380) })).answer, true));
    assert.match(far, /Rough range \d+ to \d+ days, \w{3} \d+( \w{3})?( 202[78])? to \w{3} \d+ \w{3} 202[78]\.|Around \w{3} \d+ \w{3} 202[78]\./, far);
    assert.doesNotMatch(plain(card.mtlDisk((await places(WORLDS['days with a range'])).answer, false)), /202\d/);
    const now = LAST, tiny = readings((h) => 20 + 0.01 * (100 - h / 24) + (h < 12 * 24 ? 0.45 : 0)), outlook = predict.atNow(predict.diskOutlook(tiny, 40, now), now);
    assert.equal(outlook.leftOut.length, 1, JSON.stringify(outlook.leftOut));
    assert.match(card.mtlDiskNews(outlook).join(' '), /About 0\.[45]\d GB came at once/);
});

test('a page that is newer than the server it asks has no time, and it does not break', async () => {
    const { sent } = await places(WORLDS['something fills it now']), old = JSON.parse(JSON.stringify(sent));
    delete old.forecast.disk.left;
    const info = hardware.hardwareForecastInfo(old.forecast);
    hardware.renderHardwareForecast(old.forecast, null);
    assert.match(hardware.hardwareForecastFacts('disk', info, 88).join(' | ').replace(/,\s*/g, ' '), /could not be read just now \| Disk full in \u2013/);
    const widgets = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console: quiet, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '', fetch: async () => ({ ok: true, status: 200, json: async () => old }) });
    vm.runInContext(read('frontend/admin/js/dashboardWidgets.js') + '\nthis.widgets = dashboardWidgets;', widgets);
    const it = { type: 'forecast', size: 'M' };
    await widgets.widgets.load(widgets.widgets.needsOf(it));
    assert.match(plain(widgets.widgets.html(it, { w: 400, h: 170 }, 'Disk forecast')), /The disk readings could not be read just now/);
    const was = card.mtlRoomState.data;
    card.mtlRoomState.data = { ...was, diskState: 'filling', diskKind: undefined, leftNow: undefined, leftAfter: undefined };
    assert.match(plain(card.mtlRoom().more), /There is no recent disk forecast/);
    card.mtlRoomState.data = was;
});

test('the places are all there in the worlds above, so none of them is passed over', async () => {
    const seen = new Set();
    for (const world of Object.values(WORLDS)) for (const [place, text] of Object.entries((await places(world)).out)) if (text) seen.add(place);
    assert.equal(seen.size, 11, [...seen].join(', '));
    const { out } = await places(WORLDS['something fills it now']);
    assert.ok(['Maintenance: the sentence at the top', 'Maintenance: the archive row', 'Incident: disk filling up', 'Incident: its facts', 'Incident: slow creep'].every((place) => out[place]), Object.keys(out).join(', '));
});

test('no other file reads the full date, so a new place has to stand in this list and in the document', () => {
    const NAMES = /\b(daysUntilFull|fullAt|diskForecast|diskOutlook|leftNow|leftAfter|fullIn)\b|\bdisk\.left\b/;
    const walk = (dir) => fs.readdirSync(root(dir), { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === 'data' ? [] : e.isDirectory() ? walk(dir + '/' + e.name) : /\.(js|html)$/.test(e.name) ? [dir + '/' + e.name] : []));
    const files = [...walk('backend'), ...walk('frontend')];
    assert.ok(files.length > 200 && files.includes('backend/features/maintenance/predict.js'), String(files.length));
    assert.deepEqual(files.filter((f) => NAMES.test(read(f))).sort(), [
        'backend/features/aiops/detectors.js', 'backend/features/aiops/testIncidents.js', 'backend/features/hardware/diskPoints.js', 'backend/features/hardware/diskTrend.js',
        'backend/features/hardware/forecast.js', 'backend/features/hardware/routes.js', 'backend/features/maintenance/archiveRoom.js', 'backend/features/maintenance/predict.js',
        'backend/features/maintenance/windows.js', 'frontend/admin/js/dashboardWidgets.js', 'frontend/admin/js/hardware.js', 'frontend/admin/js/incidents.js', 'frontend/admin/js/maintenanceTimeline.js'
    ]);
    // the Hardware route makes no forecast of its own any more
    assert.doesNotMatch(read('backend/features/hardware/routes.js'), /diskForecast\(|daysUntil\(/);
});
// <Jun Kai end>
