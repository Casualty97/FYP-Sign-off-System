// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// New tablets on the heartbeat route. The route has no sign-in (a kiosk page has none), and every made-up device id
// added a row, without end.
//  - a device that is already known is never limited: its row is only updated;
//  - one address may add 5 new devices an hour;
//  - the table holds 200 devices at most. The phone of every visitor who opens the form is one of them. When it is full,
//    devices without a name that were quiet for an hour make room, so a tablet always gets in. A tablet with a name stays.
const NEW_PER_ADDRESS = 5;
const WINDOW_MS = 60 * 60 * 1000;
const MAX_DEVICES = 200;
const QUIET_MINUTES = 60;
const added = new Map(); // address -> times a new device was added from it

const recent = (address, now) => (added.get(address) || []).filter((time) => now - time < WINDOW_MS);

function mayAdd(address, now = Date.now()) {
    return recent(address, now).length < NEW_PER_ADDRESS;
}

function noteAdded(address, now = Date.now()) {
    added.set(address, [...recent(address, now), now]);
    if (added.size > 500) for (const key of added.keys()) if (!recent(key, now).length) added.delete(key);
}

// names: { deviceId: name } of the tablets (tabletNames.js)
function makeRoom(names) {
    const keep = Object.keys(names || {});
    return {
        sql: `DELETE FROM device_heartbeats WHERE last_seen < NOW() - INTERVAL ${QUIET_MINUTES} MINUTE${keep.length ? ` AND device_id NOT IN (${keep.map(() => '?').join(', ')})` : ''}`,
        params: keep
    };
}

// for the tests
function reset() {
    added.clear();
}

module.exports = { mayAdd, noteAdded, makeRoom, reset, NEW_PER_ADDRESS, WINDOW_MS, MAX_DEVICES, QUIET_MINUTES };
// <Jun Kai end>
