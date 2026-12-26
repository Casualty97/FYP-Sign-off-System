// Owner: Role 3, Jun Kai.
// Unit tests for the words of Audit Logs and of the lists. The page scripts run here as they are. The order of the entries
// comes from the server and is checked in auditList.test.js and tests/smoke.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const source = script('audit.js');

test('a delete tells the photos that stayed', () => {
    const context = vm.createContext({ console });
    vm.runInContext(source, context, { filename: 'audit.js' });
    const said = (target_type) => { context.log = { action: 'DELETE_FEEDBACK', target_type, target_id: 7 }; return vm.runInContext('auditSentence(log).text', context); };
    assert.deepEqual(['feedback:1 photo not deleted (EBUSY)', 'feedback'].map(said), ['deleted feedback #7, 1 photo not deleted (EBUSY)', 'deleted feedback #7']);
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
