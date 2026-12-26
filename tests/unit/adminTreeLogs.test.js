// Owner: Role 3, Jun Kai.
// The admin page logs how many leaves it loaded and never the list itself: the browser keeps the last 1,000 things a page
// logged, so an open tab kept one whole list for each load. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/tree.js'), 'utf8');

test('loading the leaves hands no list to the console', async () => {
    const logged = [], shown = [];
    const keep = (...args) => logged.push(...args);
    const leaves = Array.from({ length: 3 }, (_, id) => ({ id, name: 'visitor' }));
    const page = vm.createContext({
        console: { log: keep, info: keep, debug: keep, warn: keep, error: keep },
        fetch: async () => ({ ok: true, status: 200, json: async () => leaves }),
        setTreeLeavesStatus() {}, loadTreePreview() {}, showTreeVipCard() {}, async loadTreeStageSelection() {}, async loadAvailableTreeBackgrounds() {},
        updateDigitalTreeTable: (list) => shown.push(list),
    });
    vm.runInContext(source.slice(0, source.indexOf('function getStageFromLeafCount(')), page);
    await page.loadDigitalTreeData();
    assert.equal(await page.getCurrentLeafCount(), 3);
    assert.equal(shown[0], leaves, 'the table still gets the list');
    assert.ok(logged.includes(3), 'the number is logged');
    assert.deepEqual(logged.filter((one) => one && typeof one === 'object'), []);
});
// <Jun Kai end>
