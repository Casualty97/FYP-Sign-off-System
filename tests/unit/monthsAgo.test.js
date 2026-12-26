// Owner: Role 3, Jun Kai.
// Unit tests for "some months ago" on the admin pages, at the ends of months: the quick picks of the permanent delete by
// date (archiveDeletion.js), Past month of the Audit Logs (lostFound.js) and the range of the sentiment chart (analysis.js).
// The page functions run here as they are, with a set time. The results must not depend on the zone of this PC.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8').replace(/\r\n/g, '\n');
// one function of a page script, up to the first line that is only its closing brace
const part = (source, name) => {
    const from = source.indexOf(`\nfunction ${name}(`);
    assert.notEqual(from, -1, name);
    return source.slice(from, source.indexOf('\n}\n', from) + 3);
};
const feedback = read('feedback.js'), deletion = read('archiveDeletion.js');
const SOURCE = [
    /^const SGT_OFFSET_MS = .*$/m.exec(feedback)[0],
    ...['getSGTDateComponents', 'formatDateToSGTString', 'monthsAgoSGT'].map((name) => part(feedback, name)),
    part(deletion, 'setQuickDeleteDate'), part(deletion, 'showDeletionConfirmationModal'),
    part(read('lostFound.js'), 'setDateRangePreset'), ...['buildTimelineFromItems', 'rangeStart', 'updateLineChartForRange'].map((name) => part(read('analysis.js'), name)),
    part(feedback, 'todaySGT')
].join('\n');

function pageAt(moment) {
    const now = Date.parse(moment), parts = {}, asked = [];
    const element = () => ({ value: '', dataset: {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [], showModal() {}, focus() {}, remove() {} });
    class PageDate extends Date {
        constructor(...given) { super(...(given.length ? given : [now])); }
        static now() { return now; }
    }
    const document = {
        body: { appendChild() {} },
        getElementById: (id) => (id === 'archive-delete-dialog' ? null : (parts[id] = parts[id] || element())),
        createElement: () => {
            const inside = {};
            return Object.assign(element(), { querySelector: (what) => (inside[what] = inside[what] || element()) });
        }
    };
    const page = vm.createContext({ Date: PageDate, document, previewBulkDelete: () => asked.push('preview'), filterAuditLogs: () => asked.push('audit') });
    vm.runInContext(SOURCE, page);
    return { page, parts, asked, now };
}
// The same test on a PC in each of these zones. A value with a slash in the environment is not passed on by every shell, so
// the zone is set here, and it is checked that it is on
const HOUR_AT_UTC_MIDNIGHT = { UTC: 0, 'Asia/Singapore': 8, 'America/Los_Angeles': 16, 'Pacific/Kiritimati': 14 };
function inEveryZone(name, check) {
    for (const [zone, hour] of Object.entries(HOUR_AT_UTC_MIDNIGHT)) {
        test(`${name} (PC in ${zone})`, () => {
            const before = process.env.TZ;
            process.env.TZ = zone;
            try {
                assert.equal(new Date('2026-12-31T00:00:00Z').getHours(), hour, 'the zone of this check is on');
                check();
            } finally {
                if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
            }
        });
    }
}
const quick = (moment) => ['3months', '6months', '1year', '2years', '3years'].map((pick) => {
    const { page, parts, asked } = pageAt(moment);
    page.setQuickDeleteDate(pick);
    assert.deepEqual(asked, ['preview']);
    return parts['bulk-delete-date'].value;
});

inEveryZone('delete by date: "3 months ago" never goes past the month it names, or a day more would be deleted for good', () => {
    assert.deepEqual(quick('2026-12-31T23:59:59+08:00'), ['2026-09-30', '2026-06-30', '2025-12-31', '2024-12-31', '2023-12-31']);
    assert.deepEqual(quick('2027-01-01T00:00:00+08:00'), ['2026-10-01', '2026-07-01', '2026-01-01', '2025-01-01', '2024-01-01']);
    assert.deepEqual(quick('2027-05-31T12:00:00+08:00'), ['2027-02-28', '2026-11-30', '2026-05-31', '2025-05-31', '2024-05-31']);
    assert.deepEqual(quick('2028-02-29T12:00:00+08:00'), ['2027-11-29', '2027-08-29', '2027-02-28', '2026-02-28', '2025-02-28']);
    assert.deepEqual(quick('2028-05-31T12:00:00+08:00').slice(0, 1), ['2028-02-29']);
});

inEveryZone('delete by date: the day is the one in Singapore, also from midnight to 8 am', () => {
    assert.equal(quick('2027-01-01T07:59:59+08:00')[2], '2026-01-01');
    assert.equal(quick('2027-03-31T05:00:00+08:00')[1], '2026-09-30');
    assert.equal(quick('2027-02-28T16:00:00+08:00')[0], '2026-11-28', 'from the day itself, not from the end of the month');
});

inEveryZone('delete by date: an unknown pick changes nothing', () => {
    const { page, parts, asked } = pageAt('2027-01-01T12:00:00+08:00');
    page.setQuickDeleteDate('');
    page.setQuickDeleteDate('4months');
    assert.deepEqual([parts['bulk-delete-date'].value, asked], ['', []]);
});

inEveryZone('delete by date: the last window names the day with its month as a word, and says what the server counts', () => {
    const { page } = pageAt('2027-01-01T12:00:00+08:00');
    let dialog = null;
    const make = page.document.createElement;
    page.document.createElement = (tag) => (dialog = make(tag));
    page.showDeletionConfirmationModal(12, 'date', '2026-10-01');
    assert.equal(dialog.querySelector('h3').textContent, 'Delete 12 archived records from before 1 October 2026?');
    assert.match(dialog.innerHTML, /<strong>12<\/strong> archived feedback entries, everything signed off before 1 October 2026<\/li>/);
    page.showDeletionConfirmationModal(1, 'selected');
    assert.equal(dialog.querySelector('h3').textContent, 'Delete 1 selected record?');
});

inEveryZone('Audit Logs: Past month begins on the same day of the month before, or on its last day', () => {
    const from = (moment) => {
        const { page, parts } = pageAt(moment);
        page.setDateRangePreset('month');
        return [parts['filter-date-from'].value, parts['filter-date-to'].value];
    };
    assert.deepEqual(from('2026-12-31T23:00:00+08:00'), ['2026-11-30', '2026-12-31']);
    assert.deepEqual(from('2027-01-01T00:00:00+08:00'), ['2026-12-01', '2027-01-01']);
    assert.deepEqual(from('2027-03-31T09:00:00+08:00'), ['2027-02-28', '2027-03-31']);
    const { page, parts } = pageAt('2027-01-01T00:00:00+08:00');
    page.setDateRangePreset('week');
    assert.equal(parts['filter-date-from'].value, '2026-12-25');
});

// what the chart of Feedback Reports draws for a range, and its heading
function chartAt(moment, range, items) {
    const { page, parts, now } = pageAt(moment);
    page.window = { latestFeedbackInsightItems: items || Array.from({ length: 24 * 400 }, (_, i) => ({ date: new Date(now - i * 3600000).toISOString(), sentiment: 'neutral' })) };
    let drawn = null;
    page.createSentimentLineChart = (timeline) => { drawn = timeline; };
    page.updateLineChartForRange(range);
    return { drawn: JSON.parse(JSON.stringify(drawn)), heading: (parts.feedbackDemographicsHeading || {}).textContent };
}

inEveryZone('sentiment chart: the past week, month and year begin on the right day, and that day is whole', () => {
    const first = (moment, range) => { const { drawn } = chartAt(moment, range); assert.equal(drawn[0].neutral, 24, 'from midnight on'); return [drawn[0].date, drawn.at(-1).date]; };
    assert.deepEqual(first('2027-03-31T12:00:00+08:00', 'monthly'), ['2027-02-28', '2027-03-31']);
    assert.deepEqual(first('2027-01-01T00:00:00+08:00', 'monthly'), ['2026-12-01', '2027-01-01']);
    assert.deepEqual(first('2028-02-29T12:00:00+08:00', 'yearly'), ['2027-02-28', '2028-02-29']);
    assert.deepEqual(first('2027-01-01T07:59:59+08:00', 'weekly'), ['2026-12-25', '2027-01-01']);
});

inEveryZone('sentiment chart: a day without feedback stands in it as 0, up to today, and the heading says what is counted', () => {
    const items = ['2026-11-01', '2026-11-02', '2026-11-02', '2026-11-30', '2026-12-24'].map((day) => ({ date: day + 'T05:00:00.000Z', sentiment: 'Positive' }));
    const all = chartAt('2026-12-26T09:00:00+08:00', 'all', [...items, { sentiment: 'positive' }, { date: 'damaged', sentiment: 'positive' }, { date: '#', sentiment: 'positive' }]);
    assert.deepEqual([all.drawn.length, all.drawn[0].date, all.drawn.at(-1).date], [56, '2026-11-01', '2026-12-26']);
    assert.deepEqual(all.drawn.filter((day) => day.positive).map((day) => [day.date, day.positive]), [['2026-11-01', 1], ['2026-11-02', 2], ['2026-11-30', 1], ['2026-12-24', 1]]);
    assert.ok(all.drawn.every((day) => day.neutral === 0 && day.negative === 0));
    assert.equal(all.heading, 'Text responses over time (all time)');
    const page = read('analysis.js');
    assert.match(page, /<h4 id="feedbackDemographicsHeading">Text responses over time \(all time\)<\/h4>/);
    assert.match(page, /Each point counts the text responses of one day that hold an opinion\. One visitor can give several\. Archived feedback is not counted\./);
    const week = chartAt('2026-12-26T09:00:00+08:00', 'weekly', items);
    assert.deepEqual([week.heading, week.drawn.map((day) => day.positive)], ['Text responses over time (weekly)', [0, 0, 0, 0, 0, 1, 0, 0]]);
    assert.deepEqual(chartAt('2026-12-26T09:00:00+08:00', 'weekly', items.slice(0, 4)).drawn.map((day) => day.positive), Array(8).fill(0), 'a week with nothing in it');
    assert.deepEqual(chartAt('2026-12-26T09:00:00+08:00', 'all', []).drawn, []);
});

inEveryZone('sentiment chart: it begins with the oldest text that was read, never with days whose feedback is archived, and ends today', () => {
    const items = ['2026-12-24', '2026-12-25', '2037-01-10'].map((day) => ({ date: day + 'T05:00:00.000Z', sentiment: 'neutral' }));
    for (const range of ['all', 'yearly', 'monthly', 'weekly']) assert.deepEqual(chartAt('2026-12-26T09:00:00+08:00', range, items).drawn.map((day) => [day.date, day.neutral]), [['2026-12-24', 1], ['2026-12-25', 1], ['2026-12-26', 0]], range);
    assert.deepEqual(chartAt('2026-12-26T09:00:00+08:00', 'all', items.slice(2)).drawn, [], 'only a text of the future');
});
// <Jun Kai end>
