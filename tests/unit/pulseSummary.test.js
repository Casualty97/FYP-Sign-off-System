// Owner: Role 3, Jun Kai.
// Unit tests for GET /api/pulse/summary (backend/features/pulse/routes.js), which the pulse screen and the cards on the wall
// show to everybody: only pledges that the pledge board shows too, the real number of leaves, and only names that may be
// shown. The real pulse, pledge board and tree routes run with a stand in for the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};

let rows = [], treeFails = false;
const newest = (sql) => { const n = Number((/LIMIT (\d+)/.exec(sql) || [])[1] || 1e9); return rows.slice(0, n); };
const kiosk = create({ answer: (sql) => {
    if (/GROUP_CONCAT\(answer_value/.test(sql)) return treeFails ? new Error('gone') : rows.map((r) => ({ feedback_id: r.id, name: r.name, visit_count: 1, comment: r.comment, answer_values: null, data_retention: r.data_retention }));
    if (/COUNT\(pl\.id\) as like_count/.test(sql)) return rows.map((r) => ({ id: r.id, name: r.name, pledge: r.comment, metadata: r.metadata, like_count: 0 }));
    if (/FROM feedback/.test(sql) && /created_at DESC/.test(sql)) return newest(sql).map((r) => ({ ...r }));
    return undefined;
} });
// the helper puts a stand in there for the tests of the sign off; here it is the real one
delete require.cache[require.resolve('../../backend/features/tree/routes')];
const tree = require('../../backend/features/tree/routes');
tree.setDatabase(require('../../backend/core/db'));
kiosk.app.use('/api/pulse', require('../../backend/features/pulse/routes'));
kiosk.app.use('/api/tree', tree.router);
test.after(async () => { await settle(); kiosk.remove(); });

const row = (id, comment, metadata = {}, extra = {}) => ({ id, user_id: id, name: `Visitor ${id}`, visit_count: 1, comment, metadata: typeof metadata === 'string' ? metadata : JSON.stringify(metadata), data_retention: 'longterm', created_at: `2026-12-20T00:00:${String(59 - id % 60).padStart(2, '0')}.000Z`, ...extra });
const summary = async () => { const { status, body } = await request(kiosk, 'GET', '/api/pulse/summary'); return { status, ...body }; };
const shown = async () => (await summary()).newestPledges.map((one) => one.id);

test('a pledge that waits for staff or was rejected is not in the newest pledges, as on the pledge board', async () => {
    const bad = 'This place is terrible and I hate it';
    rows = [
        row(1, 'I pledge to walk more'), row(2, bad), row(3, bad, { pledgeStatus: 'rejected' }), row(4, 'I will use the stairs', { pledgeSentiment: 'negative', pledgeStatus: 'approved' }),
        row(5, 'I will save water', { pledgeSentiment: 'negative', pledgeStatus: 'rejected' }), row(6, 'I will bring a bottle', { pledgeSentiment: 'negative' }),
        row(7, 'I pledge to bin my rubbish') // its leaf is on the tree, but the board waits for staff
    ];
    const board = (await request(kiosk, 'GET', '/api/pledgeboard/pledges')).body.pledges.map((one) => one.id);
    assert.deepEqual(board, [1, 4]);
    assert.deepEqual(await shown(), board);
});
test('a pledge whose words keep its leaf off the tree is not shown, also when staff approved it', async () => {
    rows = [row(1, 'You idiot, pick up your rubbish', { pledgeStatus: 'approved' }), row(2, 'I pledge to walk')];
    assert.deepEqual((await request(kiosk, 'GET', '/api/tree')).body.map((leaf) => leaf.name), ['Visitor 2']);
    assert.deepEqual(await shown(), [2]);
});
test('eight pledges are shown, also behind a row of hidden ones, and the visitor is not named', async () => {
    rows = [...Array.from({ length: 40 }, (_, i) => row(i + 1, 'I hate this terrible place')), ...Array.from({ length: 20 }, (_, i) => row(i + 41, 'I pledge to walk'))];
    assert.deepEqual(await shown(), [41, 42, 43, 44, 45, 46, 47, 48]);
    assert.ok((await summary()).newestPledges.every((one) => !JSON.stringify(one).includes(rows[40].name)));
});
test('the number of leaves is the number on the tree, not the 80 rows that the screen draws', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60000 }); // the tree keeps its count for 10 seconds
    rows = [...Array.from({ length: 130 }, (_, i) => row(i + 1, 'I pledge to walk')), row(131, 'You idiot')];
    const { stats, treeVisitors } = await summary();
    assert.equal(stats.treeLeaves, 130);
    assert.equal(stats.treeLeaves, (await request(kiosk, 'GET', '/api/tree')).body.length);
    assert.equal(treeVisitors.length, 80);
});
test('leaves that cannot be counted are an error, never a wrong number', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120000 });
    treeFails = true;
    assert.equal((await summary()).status, 500);
    treeFails = false;
    assert.equal((await summary()).status, 200);
});
test('only a visitor whose name may be kept is named among the badge earners', async () => {
    rows = [row(1, 'I pledge to walk'), row(2, 'I pledge to walk', {}, { data_retention: 'temporary' }), row(3, 'I pledge to walk', {}, { data_retention: 'indefinite' }), row(4, 'I pledge to walk', {}, { data_retention: null })];
    const { topBadgeEarners, badgeBreakdown } = await summary();
    assert.deepEqual(topBadgeEarners.map((one) => one.name).sort(), ['Visitor 1', 'Visitor 3']);
    assert.equal(badgeBreakdown.reduce((n, one) => n + one.count, 0), 4); // the badges themselves count for all
});
test('two people with one name are two badge earners, and one person on two days stays one', async () => {
    const day = (n) => `2026-12-${n}T03:00:00.000Z`;
    rows = [
        row(1, 'I pledge to walk', { pledgeTopic: 'climate-change' }, { user_id: 7, name: 'Alex Tan', created_at: day(20) }),
        row(2, 'I pledge to save water', { pledgeTopic: 'ocean-conservation' }, { user_id: 8, name: 'Alex Tan', created_at: day(19) }),
        row(3, '', {}, { user_id: 8, name: 'Alex Tan', created_at: day(18) }),
        row(4, 'I pledge to walk', { pledgeTopic: 'climate-change' }, { user_id: 9, name: 'Mei Lin', created_at: day(17) })
    ];
    const { topBadgeEarners } = await summary();
    assert.deepEqual(topBadgeEarners, [
        { name: 'Alex Tan', badgeCount: 3, latestBadge: 'Ocean Guardian', lastSeen: day(19) },
        { name: 'Alex Tan', badgeCount: 2, latestBadge: 'Climate Champion', lastSeen: day(20) },
        { name: 'Mei Lin', badgeCount: 2, latestBadge: 'Climate Champion', lastSeen: day(17) }
    ]); // no number of a row, and nothing that tells the two apart in the database is sent
    assert.ok(kiosk.queries.some(({ sql }) => sql.startsWith('SELECT f.user_id, u.name')));
});
test('one damaged record does not take the screen down', async () => {
    rows = [row(1, 'I pledge to walk', 'null'), row(2, 'I pledge to walk', '{"pledge'), row(3, 'I pledge to walk', '7'), row(4, 'I pledge to walk', null)];
    const answer = await summary();
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.newestPledges.map((one) => one.id), [1, 2, 3, 4]);
});
// <Jun Kai end>
