const test = require('node:test');
const assert = require('node:assert/strict');
test('trial: this one has to fail', () => { assert.equal(1, 2); });
