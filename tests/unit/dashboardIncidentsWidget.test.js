// Owner: Role 3, Jun Kai.
// Unit tests for the Incidents widget of the Dashboard (frontend/admin/js/dashboardWidgets.js): the last closed incident
// is called closed and never fixed, because the list does not say that the fault is gone. The real file runs here with a
// fake page.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.join(__dirname, '../../frontend/admin/js/dashboardWidgets.js');
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// the rows the widget draws for these open and closed incidents: [dot, title, words]
async function rowsOf(open, closed) {
    const asked = [];
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance,
        escapeHtmlSafe: esc, uiIcon: () => '', incidentAgoText: () => '5 min ago',
        fetch: async (url) => {
            asked.push(url);
            return { ok: true, status: 200, json: async () => ({ success: true, incidents: url.includes('status=open') ? open : closed }) };
        }
    });
    vm.runInContext(`${fs.readFileSync(FILE, 'utf8')}\nthis.widgets = dashboardWidgets;`, context);
    const it = { type: 'incidents', size: 'L' };
    await context.widgets.load(context.widgets.needsOf(it));
    const html = context.widgets.html(it, { w: 600, h: 400 }, 'Incidents');
    assert.equal(asked.length, 2);
    assert.equal(html.split('<div class="wg-item" data-open-incident=').length - 1, open.length + closed.length, 'a click on a row opens its incident');
    return [...html.matchAll(/<i class="is-(\w+)"[^>]*><\/i><div><strong title="([^"]*)">.*?<\/strong><span title="([^"]*)">/g)].map((m) => m.slice(1));
}

test('the last closed incident is called closed, whatever closed it, and a false alarm is called one', async () => {
    const closed = { title: 'Kiosk server down', status: 'resolved', resolved_at: '2026-12-23T01:00:00Z', resolved_by: 'auto', verdict: null };
    assert.deepEqual(await rowsOf([], [closed]), [['soft', 'Kiosk server down', 'Closed 5 min ago']]);
    assert.deepEqual(await rowsOf([], [{ ...closed, fixRun: { ok: true, proof: 'failed' } }]), [['soft', 'Kiosk server down', 'Closed 5 min ago']]);
    assert.deepEqual(await rowsOf([], [{ ...closed, verdict: 'false-alarm' }]), [['soft', 'Kiosk server down', 'False alarm, closed 5 min ago']]);
    // nobody saw the end of this database outage, so its closing time is its last failed check
    const unseen = { ...closed, title: 'Database down', closing: { reason: 'database-back', endKnown: false } };
    assert.deepEqual(await rowsOf([], [unseen]), [['soft', 'Database down', 'Last failed check 5 min ago']]);
    assert.deepEqual(await rowsOf([], [{ ...unseen, verdict: 'false-alarm' }]), [['soft', 'Database down', 'False alarm, last failed check 5 min ago']]);
    assert.deepEqual(await rowsOf([{ title: 'CPU busy', severity: 'warn', opened_at: '2026-12-23T01:00:00Z' }], [closed]), [['amber', 'CPU busy', 'Needs a look · 5 min ago'], ['soft', 'Kiosk server down', 'Closed 5 min ago']]);
});
// <Jun Kai end>
