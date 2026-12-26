// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A page that was opened some time ago never undoes what somebody else saved since. In seen it sends what each setting
// that it saves was when it opened ({ 'group.key': value }). A request without seen is saved as it is.
const { isDeepStrictEqual } = require('util');

const at = (data, name) => name.split('.').reduce((value, key) => value?.[key], data) ?? null;

// Answers 409 and gives true when one of them is something else now, unless both chose the same. stored: the settings of now
function changedMeanwhile(res, body, stored, more = {}) {
    const now = JSON.parse(JSON.stringify(stored ?? {}));
    const changed = Object.keys(body?.seen || {}).filter((name) => ![body.seen[name], at(body, name)].some((value) => isDeepStrictEqual(value, at(now, name))));
    if (!changed.length) return false;
    res.status(409).json({ success: false, changed, now: Object.fromEntries(changed.map((name) => [name, at(now, name)])), ...more,
        error: 'This was changed somewhere else after the page was opened, so your change was not saved. Load the page again (F5) to see what is saved now, then make your change once more.' });
    return true;
}

module.exports = { changedMeanwhile };
// <Jun Kai end>
