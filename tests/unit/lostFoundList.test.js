// Owner: Role 3, Jun Kai.
// Unit tests for the Lost & Found list: an open report is always in it, the numbers are counted by the database, the page
// says when older resolved reports are left out, and the file holds every report. The real routes and the real script of
// the page run here. MySQL and the document are stand ins. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};

// a table that answers the three questions of the store: 30 open reports that are older than 700 resolved ones
const TABLE = Array.from({ length: 730 }, (_, i) => ({
    id: i + 1, tracking_code: `LF-${String(i + 1).padStart(5, '0')}`, report_type: i % 2 ? 'found' : 'lost', item_description: i ? `Item ${i + 1}` : 'red umbrella', location_text: 'Hall', details: '', current_page: '',
    contact_info: '', contact_info_encrypted: 'stored', item_photo_path: ['lost-found/x.png', '', null, null, null][i % 5], status: i < 20 ? 'new' : i < 30 ? 'reviewed' : 'resolved', created_at: new Date(Date.UTC(2026, 0, 1, i)), updated_at: null
}));
let broken = null, between = () => {};
const signOffs = Array.from({ length: 1200 }, () => ({ metadata: '{"captureMode":"photo"}', photo_path: null, processed_photo_path: null }));
const answer = (sql) => {
    if (/SELECT metadata, photo_path/.test(sql)) return signOffs.slice(0, Number((/LIMIT (\d+)/.exec(sql) || [])[1] || Infinity));
    if (!/^\s*SELECT[^]*FROM lost_found_reports/.test(sql)) return undefined;
    if (broken && broken.test(sql)) return new Error('the database is away');
    if (/COUNT\(/.test(sql)) {
        const groups = new Map();
        for (const row of TABLE) {
            const key = `${row.status} ${row.report_type}`, group = groups.get(key) || { status: row.status, report_type: row.report_type, reports: 0, photos: 0 };
            group.reports++; if (row.item_photo_path || !/COUNT\(NULLIF\(item_photo_path, ''\)\) AS photos/.test(sql)) group.photos++;
            groups.set(key, group);
        }
        return [...groups.values()];
    }
    const newest = [...TABLE].reverse(), limit = Number((/LIMIT (\d+)/.exec(sql) || [])[1] || Infinity);
    if (!/status <> 'resolved' OR id IN/.test(sql)) return newest.slice(0, limit);
    const resolved = newest.filter((row) => row.status === 'resolved');
    if (!/status = 'resolved' ORDER BY created_at DESC, id DESC LIMIT/.test(sql)) resolved.reverse();
    const listed = new Set(resolved.slice(0, limit));
    return newest.filter((row) => row.status !== 'resolved' || listed.has(row)).map((row) => ({ ...row }));
};
const kiosk = create({ answer: (sql) => { const rows = answer(sql); if (/^\s*SELECT[^]*FROM lost_found_reports/.test(sql)) between(); return rows; } });
kiosk.auth.decryptEmail = () => 'made up';
kiosk.auth.loginUser = (name, typed, done) => done(null, { username: name, role: 'system_admin' });
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(async () => { await settle(); kiosk.remove(); });
const ask = (method, url, body) => request(kiosk, method, `/api/admin/${url}`, { body, session: { user: { id: 1, username: 'staff', role: 'system_admin' } } });

// the page: its script with a document that keeps what is written into each element
async function page({ counts = true } = {}) {
    const element = () => ({ textContent: '', innerHTML: '', value: '', addEventListener() {} }), elements = {};
    const chosen = { status: '' };
    const context = vm.createContext({
        console: { log() {}, error() {}, warn() {} }, setTimeout() {}, clearTimeout() {}, sessionStorage: { getItem: () => 'system_admin' },
        document: { getElementById: (id) => (elements[id] ||= element()), querySelectorAll: () => [], querySelector: () => ({ value: chosen.status }) },
        escapeHtml: String, uiIcon: () => '', nickUsageAnalytics: null, allLostFoundReports: [], filteredLostFoundReports: [],
        fetch: async (url) => {
            await (context.wait || (() => {}))(url);
            const got = await ask('GET', url.replace('/api/admin/', ''));
            if (!counts && got.body) delete got.body.counts;
            return { ok: got.status === 200, status: got.status, json: async () => got.body };
        }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'lostFound.js'), 'utf8'), context);
    const show = async () => { await context.loadLostFoundReports(); await settle(); };
    const look = ({ search = '', type = '', status = '' } = {}) => {
        elements['lost-found-search-input'].value = search; elements['lost-found-type-filter'].value = type; chosen.status = status;
        context.filterLostFoundReports();
        return { line: elements['lost-found-summary'].textContent, rows: (elements['lost-found-reports-body'].innerHTML.match(/<b class="lf-code">/g) || []).length, html: elements['lost-found-reports-body'].innerHTML,
            chips: ['all', 'new', 'reviewed', 'resolved'].map((key) => elements[`lost-found-count-${key}`].textContent) };
    };
    context.document.getElementById('lost-found-search-input'); context.document.getElementById('lost-found-type-filter');
    return { show, look, elements, context };
}
const CUT = '200 older resolved reports are not listed here and not searched. Export CSV has every report.';

test('every open report is in the list, also when it is older than 700 resolved ones', async () => {
    const { body, text } = await ask('GET', 'lost-found-reports');
    assert.deepEqual(['new', 'reviewed', 'resolved'].map((status) => body.reports.filter((report) => report.status === status).length), [20, 10, 500]);
    assert.equal(body.reports.at(-1).tracking_code, 'LF-00001');
    assert.deepEqual([body.reports[0].tracking_code, body.reports[499].tracking_code, body.reports[500].tracking_code], ['LF-00730', 'LF-00231', 'LF-00030'], 'the newest 500 resolved ones');
    assert.equal(/feedback_progress|contact_info|stored/.test(text), false);
    assert.equal(kiosk.queries.some((q) => /feedback_progress/.test(q.sql) && /^SELECT/.test(q.sql)), false, 'the kiosk answers of a report are not even read');
});

test('the page counts what the database has and says what the list leaves out', async () => {
    const { show, look } = await page();
    await show();
    assert.deepEqual([look().rows, look().chips], [530, ['730', '20', '10', '700']]);
    assert.equal(look().line, `530 of 730 reports shown. ${CUT}`);
    assert.equal(look({ status: 'new' }).line, `20 of 730 reports shown. ${CUT}`);
    assert.deepEqual(look({ type: 'lost' }).chips, ['365', '10', '5', '350']);
    const oldest = look({ search: 'red umbrella' });
    assert.deepEqual([oldest.rows, oldest.chips], [1, ['1', '1', '0', '0']]);
    assert.match(look({ search: 'LF-00031' }).html, /No listed report matches/, 'one of the older resolved reports');
});

test('a list that holds everything says nothing about a cut', async () => {
    const all = TABLE.splice(0, TABLE.length);
    const { show, look } = await page();
    try {
        TABLE.push(...all.slice(0, 530));
        await show();
        assert.deepEqual([look().line, look().chips], ['530 of 530 reports shown', ['530', '20', '10', '500']]);
        assert.match(look({ search: 'nothing like it' }).html, /No report matches/);
        TABLE.push(all[530]);
        await show();
        assert.equal(look().line, '530 of 531 reports shown. 1 older resolved report is not listed here and not searched. Export CSV has every report.');
        TABLE.splice(1);
        await show();
        assert.equal(look().line, '1 of 1 report shown');
        TABLE.splice(0);
        await show();
        assert.deepEqual([look().line, look().chips], ['0 of 0 reports shown', ['0', '0', '0', '0']]);
    } finally { TABLE.splice(0, TABLE.length, ...all); }
});

test('reports that could not be read are never shown as 0', async () => {
    const { show, look, elements } = await page();
    await show();
    assert.equal(elements['nick-analytics-lost-found-photos'].textContent, '146/730');
    try {
        for (const part of [/COUNT\(/, /ORDER BY created_at/]) {
            broken = part;
            assert.equal((await ask('GET', 'lost-found-reports')).status, 500, String(part));
            await show();
            assert.deepEqual([look().line, look().chips], ['The reports could not be loaded', ['?', '?', '?', '?']], String(part));
            assert.match(look().html, /Could not load the reports/);
        }
        broken = /COUNT\(/;
        await show();
        assert.equal(elements['nick-analytics-lost-found-photos'].textContent, '--');
    } finally { broken = null; }
    await show();
    assert.deepEqual([look().rows, look().chips[0], elements['nick-analytics-captures'].textContent], [530, '730', '1200']);
});

// the tiles above the list count the reports too: without them the first question is the one of the list
const noTiles = (url) => (/usage/.test(url) ? new Promise(() => {}) : undefined);
test('a report that is resolved between the two questions to the database is not named as left out', async () => {
    const all = TABLE.splice(0, TABLE.length, ...TABLE.slice(0, 40));
    between = () => { TABLE[0].status = 'resolved'; };
    try {
        const { counts, reports } = (await ask('GET', 'lost-found-reports')).body;
        const listed = reports.filter((report) => report.status === 'resolved').length, counted = counts.filter((group) => group.status === 'resolved').reduce((sum, group) => sum + group.reports, 0);
        assert.deepEqual([listed, counted], [11, 10]);
        // the page: the numbers, the rows and the line say the same, also when a new report came in between
        const { show, look, context } = await page();
        context.wait = noTiles;
        let left = 1;
        between = () => { if (left-- > 0) { TABLE[1].status = 'resolved'; TABLE.push({ ...TABLE[2], id: 9000, tracking_code: 'LF-09000' }); } };
        await show();
        assert.deepEqual([look().line, look().rows, look().chips], ['41 of 41 reports shown', 41, ['41', '19', '10', '12']]);
        assert.deepEqual(look({ type: 'found' }).chips.map(Number).reduce((all, n, i) => (i ? all - n : n)), 0);
    } finally { all[1].status = 'new'; between = () => {}; all[0].status = 'new'; TABLE.splice(0, TABLE.length, ...all); }
});

test('a report that comes in between does not make the number of older resolved ones smaller', async () => {
    const { show, look, context } = await page();
    context.wait = noTiles;
    let left = 1;
    between = () => { if (left-- > 0) TABLE.push({ ...TABLE[2], id: 9001, tracking_code: 'LF-09001' }); };
    try {
        await show();
        assert.equal(look().line, `531 of 731 reports shown. ${CUT}`);
        assert.deepEqual(look().chips, ['731', '21', '10', '700']);
    } finally { between = () => {}; TABLE.pop(); }
});

test('a search during the first load shows no 0, and an older load that answers last changes nothing', async () => {
    const { show, look, elements, context } = await page();
    elements['lost-found-summary'] = { textContent: 'Loading' };
    elements['lost-found-search-input'].value = 'umbrella';
    context.filterLostFoundReports();
    assert.deepEqual([elements['lost-found-summary'].textContent, elements['lost-found-count-all']], ['Loading', undefined]);
    let open, held = false;
    context.wait = (url) => (/lost-found-reports$/.test(url) && !held ? (held = true, new Promise((resolve) => { open = resolve; })) : undefined);
    const first = context.loadLostFoundReports();
    await show();
    assert.equal(look().chips[0], '730');
    const all = TABLE.splice(0, TABLE.length, TABLE[0]);
    try { open(); await first; await settle(); } finally { TABLE.splice(0, TABLE.length, ...all); }
    assert.equal(look().chips[0], '730', 'the answer of the older load is not used');
    // nor its failure
    let fail; held = false;
    context.wait = (url) => (/lost-found-reports$/.test(url) && !held ? (held = true, new Promise((resolve, reject) => { fail = reject; })) : undefined);
    const second = context.loadLostFoundReports();
    await show();
    fail(new Error('the connection broke')); await second; await settle();
    assert.deepEqual([look().rows, look().chips[0]], [530, '730']);
});

test('an answer without counts still shows the list and counts its rows', async () => {
    const { show, look } = await page({ counts: false });
    await show();
    assert.deepEqual([look().line, look().chips], ['530 of 530 reports shown', ['530', '20', '10', '500']]);
});

test('the file holds every report, and the usage numbers count all of them', async () => {
    const { status, text } = await ask('POST', 'lost-found-reports/export.csv', { password: 'made up' });
    assert.deepEqual([status, (text.match(/"LF-\d{5}"/g) || []).length], [200, 730]);
    const { lostFound, captures } = (await ask('GET', 'nick-usage-analytics')).body.analytics;
    assert.deepEqual([lostFound, captures.photo], [{ total: 730, withPhotos: 146, byStatus: { new: 20, reviewed: 10, resolved: 700 }, byType: { lost: 365, found: 365 } }, 1200]);
});
// <Jun Kai end>
