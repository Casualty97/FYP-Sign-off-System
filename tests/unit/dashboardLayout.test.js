// Owner: Role 3, Jun Kai.
// Unit tests for the Dashboard board on the server: the list of widgets (backend/features/dashboard/catalogue.js) and
// the store of each admin's layout (layout.js). The store works on a temp file here, so backend/data is never
// touched. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../../backend/core/paths');
const catalogue = require('../../backend/features/dashboard/catalogue');
const layout = require('../../backend/features/dashboard/layout');

// paths.dataFile is pointed at a temp file for one test and put back after it
function withTempFile(start, run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-layout-'));
    const target = path.join(dir, 'dashboard-layout.json');
    if (start !== null) fs.writeFileSync(target, typeof start === 'string' ? start : JSON.stringify(start));
    const real = paths.dataFile;
    paths.dataFile = () => target;
    try {
        run(() => JSON.parse(fs.readFileSync(target, 'utf8')), target);
    } finally {
        paths.dataFile = real;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('every widget of the catalogue has sizes the board knows, a start size it can take and a group', () => {
    const groups = catalogue.GROUPS.map((group) => group.key);
    const types = catalogue.TYPES.map((entry) => entry.type);
    assert.equal(new Set(types).size, types.length, 'no type is listed twice');
    assert.deepEqual(types.slice().sort(), ['actions', 'alerts', 'archive', 'audit', 'breakdown', 'daily', 'forecast', 'hardware', 'health', 'incidents',
        'kiosk', 'leaves', 'month', 'needs', 'passport', 'pledges', 'stamps', 'status', 'today', 'trends', 'visitors']);
    assert.deepEqual(groups, ['visitors', 'tree', 'kiosk', 'monitoring', 'data', 'shortcuts']);
    for (const entry of catalogue.TYPES) {
        assert.ok(entry.name, entry.type);
        assert.ok(entry.sizes.length > 0 && entry.sizes.every((size) => catalogue.SIZES[size]), `${entry.type} sizes`);
        assert.ok(entry.sizes.includes(entry.defaultSize), `${entry.type} starts with a size it can take`);
        assert.ok(groups.includes(entry.group), `${entry.type} group`);
    }
    assert.deepEqual(catalogue.SIZES, { S: [1, 1], M: [2, 1], L: [2, 2], XL: [4, 2] });
});

test('the standard board is the old Overview and passes the check unchanged', () => {
    assert.deepEqual(catalogue.STANDARD.map((item) => `${item.type}:${item.size}`),
        ['today:S', 'month:S', 'leaves:S', 'pledges:S', 'kiosk:M', 'trends:XL', 'needs:L', 'daily:M', 'breakdown:M', 'actions:M']);
    assert.deepEqual(layout.clean(catalogue.STANDARD), catalogue.STANDARD);
    const seed = JSON.parse(fs.readFileSync(path.join(paths.DEFAULTS, 'dashboard-layout.json'), 'utf8'));
    assert.deepEqual(seed, { users: {} }, 'the committed starting file holds no admin');
});

test('clean drops a type that is not a widget, a size the type cannot take and a second widget of one type', () => {
    assert.deepEqual(layout.clean([
        { type: 'today', size: 'S' },
        { type: 'nonsense', size: 'S' },
        { type: 'today', size: 'M' },
        { type: 'trends', size: 'S' },
        { type: 'kiosk', size: 'XL' },
        { type: 'kiosk', size: 'M' },
        { type: 'needs', size: 'L' }
    ]), [{ type: 'today', size: 'S' }, { type: 'kiosk', size: 'M' }, { type: 'needs', size: 'L' }]);
});

test('clean keeps the order, takes no other field, and keeps a period only on Feedback trends', () => {
    assert.deepEqual(layout.clean([
        { type: 'trends', size: 'L', range: 'month', id: 'w7', html: '<b>x</b>' },
        { type: 'today', size: 'M', range: 'year' },
        { type: 'actions', size: 'S', extra: { deep: true } }
    ]), [{ type: 'trends', size: 'L', range: 'month' }, { type: 'today', size: 'M' }, { type: 'actions', size: 'S' }]);
    for (const range of catalogue.RANGES) assert.equal(layout.clean([{ type: 'trends', size: 'XL', range }])[0].range, range);
    for (const range of ['day', 'month30', '', null, 7, ['week'], { week: 1 }]) {
        assert.deepEqual(layout.clean([{ type: 'trends', size: 'XL', range }]), [{ type: 'trends', size: 'XL' }], String(range));
    }
});

test('clean drops items that are not widgets at all, also the names every object has', () => {
    const odd = [null, undefined, 'today', 7, true, [], ['today', 'S'], {}, { type: 'today' }, { size: 'S' },
        { type: '__proto__', size: 'S' }, { type: 'constructor', size: 'S' }, { type: 'toString', size: 'S' },
        { type: ['today'], size: 'S' }, { type: 'today', size: ['S'] }, { type: 'today', size: 's' }];
    assert.deepEqual(layout.clean(odd), []);
    assert.deepEqual(layout.clean([...odd, { type: 'leaves', size: 'M' }]), [{ type: 'leaves', size: 'M' }]);
});

test('clean refuses what is not a list and a list of more than 40 items', () => {
    for (const value of [undefined, null, 'today', 12, {}, { 0: { type: 'today', size: 'S' }, length: 1 }]) {
        assert.equal(layout.clean(value), null, JSON.stringify(value));
    }
    const item = { type: 'today', size: 'S' };
    assert.equal(layout.MAX_ITEMS, 40);
    assert.deepEqual(layout.clean(Array(40).fill(item)), [item], '40 items are read, the 39 repeats are dropped');
    assert.equal(layout.clean(Array(41).fill(item)), null);
    assert.deepEqual(layout.clean([]), [], 'an empty board is a layout');
});

test('an admin with nothing saved gets the standard board, as a copy', () => {
    withTempFile({ users: {} }, () => {
        const board = layout.layoutFor(12);
        assert.deepEqual(board, catalogue.STANDARD);
        board[0].size = 'M';
        board.pop();
        assert.deepEqual(layout.layoutFor(12), catalogue.STANDARD, 'changing the answer does not change the standard board');
    });
    withTempFile(null, () => assert.deepEqual(layout.layoutFor(12), catalogue.STANDARD, 'no file yet'));
    withTempFile('not json', () => assert.deepEqual(layout.layoutFor(12), catalogue.STANDARD, 'a file that cannot be read'));
    withTempFile({ users: { 12: { layout: 'everything' } } }, () => assert.deepEqual(layout.layoutFor(12), catalogue.STANDARD, 'an entry that is not a list'));
    withTempFile({ users: {} }, () => {
        for (const id of ['__proto__', 'constructor', 'toString']) assert.deepEqual(layout.layoutFor(id), catalogue.STANDARD, id);
    });
});

test('save keeps one layout per admin and answers with what it kept', () => {
    withTempFile({ users: { 3: { layout: [{ type: 'kiosk', size: 'S' }], updated_at: '2026-12-01T00:00:00.000Z' } } }, (saved) => {
        const kept = layout.save(12, [{ type: 'trends', size: 'L', range: 'year' }, { type: 'trends', size: 'XL' }, { type: 'ghost', size: 'S' }, { type: 'today', size: 'M' }]);
        assert.deepEqual(kept, [{ type: 'trends', size: 'L', range: 'year' }, { type: 'today', size: 'M' }]);
        assert.deepEqual(layout.layoutFor(12), kept);
        assert.deepEqual(layout.layoutFor('12'), kept, 'the id as text finds the same admin');
        assert.deepEqual(layout.layoutFor(3), [{ type: 'kiosk', size: 'S' }], 'the other admin keeps theirs');
        assert.deepEqual(layout.layoutFor(4), catalogue.STANDARD);
        assert.deepEqual(saved().users['3'], { layout: [{ type: 'kiosk', size: 'S' }], updated_at: '2026-12-01T00:00:00.000Z' });
        assert.ok(!Number.isNaN(Date.parse(saved().users['12'].updated_at)));
    });
});

test('an empty board stays empty, and a layout that is refused writes nothing', () => {
    withTempFile({ users: {} }, (saved, target) => {
        assert.deepEqual(layout.save(12, []), []);
        assert.deepEqual(layout.layoutFor(12), [], 'every widget removed is not the standard board');
        const before = fs.readFileSync(target, 'utf8');
        assert.equal(layout.save(12, 'today'), null);
        assert.equal(layout.save(12, Array(41).fill({ type: 'today', size: 'S' })), null);
        assert.equal(layout.save(12, undefined), null);
        assert.equal(fs.readFileSync(target, 'utf8'), before);
    });
});

test('a hand edited file is read through the same check', () => {
    withTempFile({ users: { 12: { layout: [{ type: 'today', size: 'XL' }, { type: 'month', size: 'S' }, { type: 'month', size: 'M' }, { type: 'old-widget', size: 'S' }] } } }, () => {
        assert.deepEqual(layout.layoutFor(12), [{ type: 'month', size: 'S' }]);
    });
});

const ROLES = ['system_admin', 'IT_admin', 'IT_staff'];
const ONLY_SYSTEM = ['archive', 'audit'];

test('only a System Admin may have the archive and audit widgets, a missing or unknown role gets neither', () => {
    const limited = catalogue.TYPES.filter((entry) => entry.roles).map((entry) => entry.type);
    assert.deepEqual(limited, ONLY_SYSTEM);
    const names = (role) => layout.typesFor(role).map((entry) => entry.type);
    assert.equal(names('system_admin').length, catalogue.TYPES.length);
    for (const role of ['IT_admin', 'IT_staff', undefined, '', 'SYSTEM_ADMIN', 'admin', '__proto__', 'constructor', 42, ['system_admin']]) {
        assert.deepEqual(names(role), catalogue.TYPES.map((entry) => entry.type).filter((type) => !ONLY_SYSTEM.includes(type)), String(role));
    }
    const archive = catalogue.TYPES.find((entry) => entry.type === 'archive');
    assert.equal(layout.allowed(archive, 'system_admin'), true);
    assert.equal(layout.allowed(archive, 'IT_admin'), false);
    assert.equal(layout.allowed(catalogue.TYPES[0], undefined), true, 'a type without roles is for every role');
});

test('clean and save drop a widget the role may not have, and a System Admin keeps it', () => {
    const asked = [{ type: 'archive', size: 'S' }, { type: 'today', size: 'S' }, { type: 'audit', size: 'L' }];
    assert.deepEqual(layout.clean(asked, 'system_admin'), asked);
    for (const role of ['IT_admin', 'IT_staff', undefined]) assert.deepEqual(layout.clean(asked, role), [{ type: 'today', size: 'S' }], String(role));
    withTempFile({ users: {} }, (saved) => {
        assert.deepEqual(layout.save(7, asked, 'IT_admin'), [{ type: 'today', size: 'S' }]);
        assert.deepEqual(saved().users['7'].layout, [{ type: 'today', size: 'S' }], 'the file never holds the dropped widgets');
    });
});

test('opening a board leaves out what the role may not have but never changes the saved file', () => {
    const mine = [{ type: 'audit', size: 'M' }, { type: 'month', size: 'S' }];
    withTempFile({ users: { 5: { layout: mine } } }, (saved) => {
        assert.deepEqual(layout.layoutFor(5, 'IT_staff'), [{ type: 'month', size: 'S' }]);
        assert.deepEqual(layout.layoutFor(5, 'system_admin'), mine);
        assert.deepEqual(saved().users['5'].layout, mine);
    });
    withTempFile({ users: { 5: { layout: [{ type: 'audit', size: 'M' }] } } }, () => {
        assert.deepEqual(layout.layoutFor(5, 'IT_admin'), [], 'a saved board that only held such widgets opens empty, not as the standard board');
    });
});

test('each role starts with its own standard board, as a copy', () => {
    for (const role of ROLES) {
        withTempFile({ users: {} }, () => {
            const board = layout.layoutFor(9, role);
            assert.deepEqual(board, catalogue.STANDARDS[role], role);
            board[0].size = 'M';
            assert.deepEqual(layout.standardFor(role), catalogue.STANDARDS[role], `${role}: changing the answer does not change the standard board`);
        });
    }
    assert.equal(catalogue.STANDARDS.IT_admin, catalogue.STANDARDS.IT_staff, 'IT Admin and IT Staff share one board');
    for (const role of [undefined, '', 'admin', '__proto__', 'constructor', 'toString', 7]) {
        assert.deepEqual(layout.standardFor(role), catalogue.STANDARD, `${String(role)} gets the old Overview`);
    }
});

test('every standard board passes the check of its role unchanged and fits the dashboard limit', () => {
    for (const role of ROLES) {
        const board = catalogue.STANDARDS[role];
        assert.deepEqual(layout.clean(board, role), board, role);
        assert.ok(board.length <= layout.MAX_ITEMS);
    }
    const it = catalogue.STANDARDS.IT_admin.map((item) => item.type);
    for (const type of ['kiosk', ...ONLY_SYSTEM]) assert.ok(!it.includes(type), `${type} is not on the IT board`);
    assert.deepEqual(catalogue.STANDARDS.system_admin.slice(0, catalogue.STANDARD.length), catalogue.STANDARD, 'the System Admin board starts with the old Overview');
});
// <Jun Kai end>
