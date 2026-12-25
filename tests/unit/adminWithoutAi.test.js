// Owner: Role 3, Jun Kai.
// Unit tests for the admin pages while AI is off, on, not running or not known: nobody is told to use or to wait for an AI
// that is not there, and the rules, the map and the analysis stand on their own then.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { incidentPage } = require('./helpers/incidentPage');

const NOW = Date.parse('2026-12-23T01:30:00Z');
const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const read = (name) => fs.readFileSync(path.join(ADMIN, name), 'utf8').split('\r\n').join('\n');
const AI = /\bAI\b|dvis[eo]r|Ollama|Xenova|Qwen|Gemma|LocalGPT/;

test('the advice box offers the AI adviser only while it is switched on and its model is not known to be down', () => {
    const { run, set } = incidentPage(NOW);
    const box = (status, health, advice = null) => {
        set({ inc: { id: 1, status: 'open', detector: 'services', kind: 'down', subject: 'kiosk', advice }, told: status, checks: health });
        return run('if (told) { incidentsAdvisorOn = told.on === true && told.mayAsk === true; } mt.health = checks; miAdviserHtml(inc)');
    };
    const OFF = { on: false, mayAsk: false }, ON = { on: true, mayAsk: true }, ollama = (status) => [{ key: 'ollama', status }];
    const RULES = { source: 'rules', at: new Date(NOW).toISOString(), summary: 'The kiosk server stopped.', causes: [] };
    for (const [name, status, health] of [['before the server has said it', null, null], ['off', OFF, ollama('off')], ['on, but not running', ON, ollama('down')]]) {
        for (const html of [box(status, health), box(status, health, RULES)]) assert.doesNotMatch(html, AI, name);
        assert.match(box(status, health), /data-act="ask">Get advice from the rules<\/button>/, name);
    }
    for (const health of [ollama('ok'), ollama('warn'), null]) assert.match(box(ON, health), /data-act="ask">Ask the AI adviser<\/button>/);
    assert.match(box(ON, ollama('ok'), RULES), /data-act="ask">Ask the AI adviser<\/button>/);
    // the server's own word is needed too: a status without it leaves the page as it was, not on
    assert.match(read('js/incidents.js'), /^let incidentsAdvisorOn = false;/m);
});

test('an incident no AI ever looked at gets no reason for its rule advice, and one it did look at does', () => {
    const { run, set } = incidentPage(NOW);
    const steps = (...details) => {
        set({ data: { events: details.map((detail, i) => ({ type: 'advice', at: new Date(NOW + i * 1000).toISOString(), detail })) } });
        return JSON.parse(run("JSON.stringify(miFileSteps({ id: 1, detector: 'services' }, data).map((x) => x[2]))"));
    };
    assert.deepEqual(steps({ source: 'rules', localAiOff: true }, { source: 'rules', advisorOff: true }), ['The adviser used its built in rules', 'The adviser used its built in rules']);
    assert.deepEqual(steps({ source: 'llm' }, { source: 'rules', localAiOff: true })[1], 'The adviser used its built in rules, because the local AI is switched off');
    assert.deepEqual(steps({ source: 'rules', offDuring: true })[0], 'The adviser used its built in rules, because AI was switched off while the model was answering');
});

test('the map and the live twin leave the local AI out only while it is switched off on purpose', () => {
    globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
    const maintenanceVerdict = vm.runInThisContext(`${read('js/maintenanceVerdict.js').replace('const maintenanceVerdict', 'var maintenanceVerdict')}\nmaintenanceVerdict;`);
    const context = vm.createContext({ maintenanceVerdict, maintenanceDependencies: globalThis.maintenanceDependencies });
    vm.runInContext(`${read('js/maintenanceTwinPlan.js')}\nthis.plan = maintenanceTwinPlan;`, context);
    for (const [status, gone] of [['off', true], ['down', false], ['ok', false], ['unknown', false]]) {
        const health = [{ key: 'ollama', status }], nodes = maintenanceVerdict.nodes(null, health);
        assert.equal(!!nodes.ai.gone, gone, status);
        assert.equal(!!context.plan.model({ nodes, health, now: NOW }).parts.ai.hidden, gone, status);
    }
    assert.equal(!!maintenanceVerdict.nodes(null, null).ai.gone, false, 'no health answer is not "off"');
    assert.match(read('admin.css'), /\.mt-lines path\.is-gone, \.mt-node\.is-gone \{ visibility: hidden; \}/);
});

// Feedback Reports on a small stand in for its page
async function reportsPage(answer) {
    const el = (more = {}) => ({ hidden: false, innerHTML: '', textContent: '', classList: { add() {}, remove() {} }, focus() {}, ...more });
    const options = [...read('admin.html').split('<select id="analysis-mode"')[1].split('</select>')[0].matchAll(/<option value="([^"]+)">([^<]+)</g)].map(([, value, text]) => ({ value, text, textContent: text, disabled: false, dataset: {} }));
    const parts = { 'analysis-mode': el({ value: 'qwen', options, get selectedIndex() { return options.findIndex((o) => o.value === this.value); } }), 'fr-modes': el(), 'ai-cache-open': el(), 'ai-cache-panel': el(), 'feedback-report-page': el(), 'feedback-analysis-header': el() };
    const page = vm.createContext({ console: { log() {}, error() {} }, document: { getElementById: (id) => parts[id] || null, addEventListener() {} }, window: {}, fetch: async () => { if (!answer) throw new Error('no answer'); return { ok: answer.success, json: async () => answer }; } });
    vm.runInContext(read('js/analysis.js'), page, { filename: 'analysis.js' });
    vm.runInContext('escapeHtmlSafe = (x) => String(x);', page);
    await vm.runInContext('refreshAnalysisModes()', page);
    return parts;
}

test('Feedback Reports shows the AI modes and their cache only while the page knows that they are on', async () => {
    const effective = (reportModels) => ({ success: true, effective: { reportModels } });
    for (const [name, answer] of [['off', effective(false)], ['not readable', { success: false, error: 'x' }], ['no answer', null], ['an answer without the switches', { success: true, effective: {} }]]) {
        const p = await reportsPage(answer);
        assert.equal(p['analysis-mode'].value, 'rule-based', name);
        assert.doesNotMatch(p['fr-modes'].innerHTML, AI, name);
        assert.deepEqual([p['fr-modes'].hidden, p['ai-cache-open'].hidden, p['ai-cache-panel'].hidden], [true, true, true], name);
    }
    const on = await reportsPage(effective(true));
    assert.equal(on['analysis-mode'].value, 'qwen', 'a picked mode stays');
    assert.equal((on['fr-modes'].innerHTML.match(/role="radio"/g) || []).length, 5);
    assert.deepEqual([on['fr-modes'].hidden, on['ai-cache-open'].hidden], [false, false]);
});

test('the fixed texts of the Maintenance page and of Feedback Reports name no AI outside the parts that go when it is off', () => {
    const html = read('admin.html').replace(/<!--[\s\S]*?-->/g, ''), between = (from, to) => { const start = html.indexOf(from), end = html.indexOf(to, start); assert.ok(start > 0 && end > start, from); return html.slice(start, end); };
    const words = (piece) => piece.replace(/<template[^>]*>|<[^>]+>/g, ' ');
    const page = between('<div id="maintenance-page"', '<div id="incidents-ai-rows">');
    assert.match(words(page), /Predict\. Diagnose\. Prevent\./, 'the text of the info button is read');
    assert.doesNotMatch(words(page), AI);
    const reports = between('<div id="feedback-report-page"', '<aside class="ui-sidepanel" id="ai-cache-panel"').replace(/<select id="analysis-mode"[\s\S]*?<\/select>/, '').replace(/<button[^>]*id="ai-cache-open"[\s\S]*?<\/button>/, '');
    assert.match(words(reports), /Press Analyze feedback/);
    assert.doesNotMatch(words(reports), AI);
});
// <Jun Kai end>
