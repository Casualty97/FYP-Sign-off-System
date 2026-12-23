// Owner: Role 3, Jun Kai.
// GET /api/feedback/test-db (backend/features/feedback/routes.js) gets an answer in every case. Loading the whole route
// file makes the upload folders and starts the email service, so only the text of this one route runs here, with the
// real get() of backend/core/db.js on a stand in pool. No database is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let answer = null; // what the stand in pool answers with
const pool = { on() {}, getConnection() {}, query(sql, params, callback) { assert.deepEqual(params, []); setImmediate(callback, ...answer); } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const db = require('../../backend/core/db');
Module._load = load;

const source = fs.readFileSync(path.resolve(__dirname, '../../backend/features/feedback/routes.js'), 'utf8').replace(/\r\n/g, '\n');
const from = source.indexOf("\nrouter.get('/test-db'"); // at the start of a line, not in the list at the top of the file
const text = source.slice(from, source.indexOf('\n});', from) + 4);
let route = null;
new Function('router', 'db', text)({ get: (url, handler) => { route = handler; } }, db);

// calls the route and gives its status and body, or null when there is no answer
const ask = () => new Promise((resolve) => {
    const res = { code: 200, status(code) { res.code = code; return res; }, json(body) { resolve({ status: res.code, body }); } };
    route({}, res);
    setTimeout(resolve, 300, null);
});

test('GET /api/feedback/test-db answers with and without a table, and when the database fails', async () => {
    assert.equal(typeof route, 'function', 'the route is found in the file');
    answer = [null, [{ name: 'feedback' }]];
    assert.deepEqual(await ask(), { status: 200, body: { message: 'Database is working!', tables: 'Tables exist' } });
    answer = [null, []];
    assert.deepEqual(await ask(), { status: 200, body: { message: 'Database is working!', tables: 'No tables found' } });
    // anyone can open this address, so the words of the database, with its address and account, stay out of the answer
    answer = [Object.assign(new Error("Access denied for user 'x'@'localhost'"), { code: 'ER_ACCESS_DENIED_ERROR' })];
    assert.deepEqual(await ask(), { status: 500, body: { error: 'Database error' } });
});
// <Jun Kai end>
