// Owner: Role 3, Jun Kai.
// The widgets each admin put on the Dashboard, in their order: the type, its size and, for the Feedback trends
// chart, its period. Saved per admin id in backend/data/dashboard-layout.json, seeded from
// backend/config/defaults/dashboard-layout.json. An admin with nothing saved gets the standard board (catalogue.js).
// <Jun Kai start>
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const { TYPES, RANGES, STANDARD } = require('./catalogue');

const MAX_ITEMS = 40;
const BY_TYPE = new Map(TYPES.map((entry) => [entry.type, entry]));

// looked up at each use, so the unit tests can point it at a temp file
const file = () => paths.dataFile('dashboard-layout.json');

function read() {
    const data = readJson(file(), null);
    return data && data.users && typeof data.users === 'object' ? data : { users: {} };
}

// The layout with only what the catalogue allows. An item is dropped when its type is not a widget, its size is not
// one that type can take, or the type is on the board already. Returns null when the layout is not a list or holds
// more than MAX_ITEMS items.
function clean(layout) {
    if (!Array.isArray(layout) || layout.length > MAX_ITEMS) return null;
    const seen = new Set();
    const kept = [];
    for (const item of layout) {
        const entry = item && typeof item === 'object' ? BY_TYPE.get(item.type) : null;
        if (!entry || !entry.sizes.includes(item.size) || seen.has(entry.type)) continue;
        seen.add(entry.type);
        const widget = { type: entry.type, size: item.size };
        if (entry.hasRange && RANGES.includes(item.range)) widget.range = item.range;
        kept.push(widget);
    }
    return kept;
}

// What this admin's board shows. An empty list is a choice too (every widget removed), so only an admin with nothing
// saved, or with a file entry that cannot be read, gets the standard board.
function layoutFor(userId) {
    const users = read().users;
    const key = String(userId);
    const saved = Object.hasOwn(users, key) && users[key] ? clean(users[key].layout) : null;
    return saved || STANDARD.map((item) => ({ ...item }));
}

// Returns the saved layout, or null when it is not a list or is too long (nothing is written then)
function save(userId, layout) {
    const kept = clean(layout);
    if (!kept) return null;
    const data = read();
    data.users[String(userId)] = { layout: kept, updated_at: new Date().toISOString() };
    writeJsonAtomic(file(), data);
    return kept;
}

module.exports = { MAX_ITEMS, clean, layoutFor, save };
// <Jun Kai end>
