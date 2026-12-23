// Owner: Role 3, Jun Kai.
// One read of each kind at a time, for the database reads that the Maintenance page asks again and again (checksLog.js
// and the open incident of the kiosk server in routes.js).
// <Jun Kai start>

// read(kind, start) starts the read, or shares the one of that kind that is still out. After waitMs its callers get
// null, but the read keeps its place until it ends: giving it up would not stop it in MySQL, so a new query every round
// would pile up there. Calls that come in that time get null at once, and never its late answer. A read that fails gives
// null too. keepMs: after this long a read that never ended loses its place, for a pool where a connection that died
// without a word is noticed late; left out, only its end frees the place
function createOneRead({ waitMs, keepMs = Infinity }) {
    const reading = {};
    return (kind, start) => {
        // the steady clock, so a moved PC clock frees nothing
        const now = performance.now(), out = reading[kind];
        if (out && now - out.from < keepMs) return out.answer;
        const place = { from: now };
        reading[kind] = place;
        place.answer = new Promise((resolve) => {
            const timer = setTimeout(resolve, waitMs, null);
            const end = (value) => {
                clearTimeout(timer);
                if (reading[kind] === place) reading[kind] = null;
                resolve(value);
            };
            new Promise((done) => { done(start()); }).then(end, () => end(null));
        });
        return place.answer;
    };
}

module.exports = { createOneRead };
// <Jun Kai end>
