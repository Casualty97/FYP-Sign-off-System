// Owner: Role 3, Jun Kai.
// The year book of the tree (GET /api/tree/years) with many sign offs. The 3D wall asks for it every 30 seconds, and the
// server answers nobody else while it works out the year of each leaf, so that work has to stay small. The real route runs
// with a stand in for the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

let leaves = [];
const kiosk = create({ answer: (sql) => (/GROUP_CONCAT\(answer_value/.test(sql) ? leaves : undefined) });
// the helper puts a stand in there for the tests of the sign off; here it is the real one
delete require.cache[require.resolve('../../backend/features/tree/routes')];
const tree = require('../../backend/features/tree/routes');
tree.setDatabase(require('../../backend/core/db'));
kiosk.app.use('/api/tree', tree.router);
test.after(async () => { await settle(); kiosk.remove(); });

const leaf = (id, at) => ({ id, created_at: at === null ? null : new Date(at), comment: 'I pledge to walk.', answer_values: null });
const book = async () => (await request(kiosk, 'GET', '/api/tree/years')).body.years;

// counts how often a date formatter is made while work runs: each one costs about 0.06 ms
async function formattersMade(work) {
    const { toLocaleString, toLocaleDateString, toLocaleTimeString } = Date.prototype, Format = Intl.DateTimeFormat;
    let made = 0;
    const counted = (real) => function (...args) { made += 1; return real.apply(this, args); };
    Object.assign(Date.prototype, { toLocaleString: counted(toLocaleString), toLocaleDateString: counted(toLocaleDateString), toLocaleTimeString: counted(toLocaleTimeString) });
    Intl.DateTimeFormat = new Proxy(Format, { construct: (target, args) => { made += 1; return new target(...args); }, apply: (target, self, args) => { made += 1; return target(...args); } });
    try { await work(); } finally {
        Object.assign(Date.prototype, { toLocaleString, toLocaleDateString, toLocaleTimeString });
        Intl.DateTimeFormat = Format;
    }
    return made;
}

test('the book makes no date formatter for each leaf', async () => {
    leaves = Array.from({ length: 2000 }, (_, i) => leaf(i + 1, Date.UTC(2025, 5, 1) + i * 60000));
    let years;
    const made = await formattersMade(async () => { years = await book(); });
    assert.equal(years.find((one) => one.year === 2025).leafCount, 2000);
    assert.ok(made < 10, `${made} formatters for 2000 leaves`);
});

test('a leaf belongs to the year of Singapore, to the second', async () => {
    const turn = Date.UTC(2024, 11, 31, 16); // 1 January 2025, midnight in Singapore
    leaves = [leaf(3, turn + 1000), leaf(2, turn), leaf(1, turn - 1000)];
    const [y2025, y2024] = (await book()).filter((one) => one.year < 2026);
    assert.deepEqual([y2025.year, y2025.leafCount, y2025.firstSubmission, y2025.lastSubmission], [2025, 2, new Date(turn).toISOString(), new Date(turn + 1000).toISOString()]);
    assert.deepEqual([y2024.year, y2024.leafCount, y2024.firstSubmission], [2024, 1, new Date(turn - 1000).toISOString()]);
});

test('a time that cannot be read costs its own leaf only', async () => {
    leaves = [leaf(3, NaN), leaf(2, Date.UTC(2025, 2, 1)), leaf(1, Date.UTC(2025, 1, 1))];
    assert.equal((await book()).find((one) => one.year === 2025).leafCount, 2);
});
// <Jun Kai end>
