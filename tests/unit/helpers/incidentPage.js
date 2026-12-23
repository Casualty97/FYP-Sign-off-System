// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// For the unit tests of what staff read about an incident: the real routes of the incidents over any store, and the real
// scripts of the Maintenance page on a small stand in for the browser. No database, no server and no network is used.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PAGE = path.join(__dirname, '..', '..', '..', 'frontend', 'admin', 'js');
const read = (name) => fs.readFileSync(path.join(PAGE, name), 'utf8');

// list(store) gives the rows of GET /incidents, card(store, id) the body of GET /incidents/:id, both as they travel
function incidentRoutes() {
    const at = (file) => require.resolve(`../../../backend/${file}`);
    const stub = (file, exports) => { require.cache[at(file)] = { id: at(file), filename: at(file), loaded: true, exports }; };
    const pass = (req, res, next) => next();
    const engine = { store: null, advisor: { isBusy: () => false }, fixer: null };
    stub('core/auth', { requireAuth: pass, requireAdmin: pass });
    stub('core/audit', { logAudit() {} });
    stub('core/db', {});
    stub('features/aiops/engine', engine);
    const router = require('../../../backend/features/aiops/routes');
    async function ask(url, store, req) {
        engine.store = store;
        const { route } = router.stack.find((item) => item.route && item.route.path === url && item.route.methods.get);
        let body = null;
        const res = { status() { return res; }, json(sent) { body = JSON.parse(JSON.stringify(sent)); } };
        await route.stack[route.stack.length - 1].handle(req, res);
        return body;
    }
    return {
        list: async (store) => (await ask('/incidents', store, { query: { status: 'all' } })).incidents,
        card: (store, id) => ask('/incidents/:id', store, { params: { id: String(id) } })
    };
}

module.exports = { incidentRoutes };
// <Jun Kai end>
