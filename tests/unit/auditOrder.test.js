// Owner: Role 3, Jun Kai.
// Unit tests for the order and the words of Audit Logs. The time of an entry has whole seconds, so a delete that started and the same delete
// when it was done can have the same time: they stand in the order they were written. The page script
// (frontend/admin/js/audit.js) runs here as it is. The order of the server is checked in tests/smoke.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const source = script('audit.js');

test('entries of the same second stand in the order they were written, and a delete tells the photos that stayed', () => {
    const entries = [[7, 0], [9, 2], [5, 0], [6, 0], [8, 1]].map(([id, second]) => ({ id, created_at: `2026-12-24T04:20:0${second}.000Z` }));
    const context = vm.createContext({ entries, console, allAuditLogs: [], filteredAuditLogs: [], currentSortField: 'created_at', currentSortDirection: 'desc' });
    vm.runInContext(source, context, { filename: 'audit.js' });
    const order = (direction) => {
        vm.runInContext(`currentSortDirection = '${direction}'; filteredAuditLogs = entries.slice(); sortFilteredLogs();`, context);
        return Array.from(vm.runInContext('filteredAuditLogs.map((entry) => entry.id)', context));
    };
    assert.deepEqual(order('desc'), [9, 8, 7, 6, 5]);
    assert.deepEqual(order('asc'), [5, 6, 7, 8, 9]);

    const said = (action, target_type, target_id) => { context.log = { action, target_type, target_id }; return vm.runInContext('auditSentence(log).text', context); };
    assert.equal(said('DELETE_FEEDBACK', 'feedback:1 photo not deleted (EBUSY)', 7), 'deleted feedback #7, 1 photo not deleted (EBUSY)');
    assert.equal(said('DELETE_FEEDBACK', 'feedback', 7), 'deleted feedback #7');
});

test('the line on the page about a photo that stays is not taken away after a few seconds, because it can hold a path', () => {
    const status = { style: {} };
    let timers = 0;
    const context = vm.createContext({ document: { addEventListener() {}, getElementById: () => status }, setTimeout: () => ++timers, clearTimeout() {} });
    vm.runInContext(`${script('submissionList.js')}\nconst view = makeSubmissionList({ key: 'archive' }); view.say('stays', true);`, context);
    assert.deepEqual([status.textContent, timers], ['stays', 0]);
    vm.runInContext("view.say('goes')", context);
    assert.deepEqual([status.textContent, timers], ['goes', 1]);
});
// <Jun Kai end>
