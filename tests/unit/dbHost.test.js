// Owner: Role 3, Jun Kai.
// Unit tests for backend/core/dbHost.js: which database hosts may fetch MySQL's login key without TLS. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { isLocalDbHost } = require('../../backend/core/dbHost');

test('a database on this PC may fetch the login key', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', ' LocalHost ', undefined, null, '']) {
        assert.equal(isLocalDbHost(host), true, `host ${JSON.stringify(host)}`);
    }
});

test('any other host may not fetch the login key', () => {
    for (const host of ['192.168.1.20', '10.0.0.5', 'db.example.com', 'localhost.example.com', '127.0.0.2', '0.0.0.0', '[::1]']) {
        assert.equal(isLocalDbHost(host), false, `host ${JSON.stringify(host)}`);
    }
});
// <Jun Kai end>
