// Owner: Role 3, Jun Kai.
// One read of each kind at a time, for the database reads that the Maintenance page asks again and again (checksLog.js
// and the open incident of the kiosk server in routes.js).
// <Jun Kai start>

// read(kind, start) starts the read (start is an async function), or shares the one of that kind that is still out.
// After waitMs its callers get null, but the read keeps its place until it ends: giving it up would not stop it in
// MySQL, so a new query every round would pile up there. Calls that come in that time get null at once, and never its
// late answer. A read that fails gives null too. A caller with less time left gives a shorter limit of its own.
function createOneRead({ waitMs }) {
    const reading = {};
    return (kind, start, limitMs = waitMs) => {
        if (reading[kind]) return reading[kind];
        reading[kind] = new Promise((resolve) => {
            const timer = setTimeout(resolve, limitMs, null);
            const end = (value) => {
                clearTimeout(timer);
                reading[kind] = null;
                resolve(value);
            };
            start().then(end, () => end(null));
        });
        return reading[kind];
    };
}

module.exports = { createOneRead };
// <Jun Kai end>
