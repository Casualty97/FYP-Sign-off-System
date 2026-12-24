// Owner: Role 3, Jun Kai.
// Unit test for the order of Audit Logs. The time of an entry has whole seconds, so a delete that started and the same delete
// when it was done can have the same time: they stand in the order they were written. The page script
// (frontend/admin/js/audit.js) runs here as it is. The order of the server is checked in tests/smoke.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'audit.js'), 'utf8');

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
// <Jun Kai end>
