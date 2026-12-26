// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Where both servers keep the sessions of their browsers: in memory, with the store that comes with express-session, as
// before. That store drops a session that ran out only when the same browser comes back with it. A phone that signs off
// once never comes back, so each one left a session behind until the server was restarted. Here all of them are looked at
// every ten minutes, and the ones that ran out (30 minutes after the last request) are dropped.
const session = require('express-session');

const LOOK_EVERY_MS = 10 * 60 * 1000;

function create({ every = LOOK_EVERY_MS } = {}) {
    const store = new session.MemoryStore();
    // all() reads every session, and the store drops the ones that ran out while it reads them
    setInterval(() => store.all(() => {}), every).unref();
    return store;
}

module.exports = { create };
// <Jun Kai end>
