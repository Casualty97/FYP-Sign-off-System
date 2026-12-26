// Owner: Role 3, Jun Kai. <Jun Kai start>
// For the test of the card for a silent tablet: a small model of the real things (a tablet, its page, the Wi-Fi, the router and
// the server PC) and a person who does only what the card says. It knows nothing of the words of the card. It is a model: none of
// it was seen on a real tablet yet (drill F in docs/validation-procedures.md).
// A tablet whose reports the database could not save is left out: the page shows the fault of the database first.
const HEALTHY = { present: true, power: 'on', page: 'runs', frozenOn: null, id: 'known', asks: 'now', trusts: true, onWifi: true, router: 'works', pc: 'here', letsIn: true, removed: false };
// every cause with each way it can look
const CAUSES = {
    dark: [{ power: 'asleep' }, { power: 'empty' }],
    page: [{ page: 'error' }, { page: 'elsewhere' }],
    stuck: [{ page: 'frozen', frozenOn: 'start' }, { page: 'frozen', frozenOn: 'offline' }],
    wifi: [{ onWifi: false }],
    newid: [{ id: 'new' }],
    gone: [{ present: false }],
    address: [{ asks: 'old' }], // the server PC has a new address, and the page still asks the old one
    cert: [{ trusts: false }, { trusts: false, page: 'warning' }],
    router: [{ router: 'off' }, { router: 'no-way' }],
    pcnet: [{ pc: 'none' }, { pc: 'other' }],
    blocked: [{ letsIn: false }]
};
const way = (s) => s.onWifi && s.router === 'works' && s.pc === 'here' && s.letsIn;
const reports = (s) => s.present && s.power === 'on' && s.page === 'runs' && way(s) && s.asks === 'now' && s.trusts;
const solved = (s) => s.removed || (reports(s) && s.id === 'known');
// a rule of Windows or of the Wi-Fi keeps the tablets away: nobody but IT support can end that
const onlyIt = (s) => !s.letsIn || s.router === 'no-way';

function look(s) {
    if (!s.present) return 'absent';
    if (s.power !== 'on') return 'dark';
    if (s.page === 'error' || s.page === 'elsewhere') return 'other';
    if (s.page === 'warning') return 'warning';
    if (s.page === 'frozen') return s.frozenOn;
    return way(s) && s.asks === 'now' && s.trusts ? 'start' : 'offline';
}
// what a person finds out with a step that changes nothing. locked: the settings of the tablet cannot be opened
const CHECK = {
    wifi: (s, locked) => (locked ? 'locked' : s.router === 'off' ? 'missing' : s.onWifi ? 'on' : 'listed'),
    router: (s) => (s.router === 'off' ? 'off' : 'on'),
    compare: (s) => (s.asks === 'now' ? 'same' : 'other'),
    pc: (s) => (s.pc === 'none' || s.router === 'off' ? 'no' : s.pc === 'other' ? 'other' : 'right'),
    find: (s) => (s.id === 'new' && reports(s) ? 'one' : 'none')
};
const reach = (s) => s.present && s.power === 'on';
const ACT = {
    power: (s) => (!s.present ? s : s.power === 'empty' ? { ...s, power: 'on', page: 'elsewhere', frozenOn: null } : { ...s, power: 'on' }),
    // at a new address the page is another site for the browser: it asks about the certificate, and the id of the tablet is gone
    open: (s) => (!reach(s) ? s : !way(s) ? { ...s, page: 'error', frozenOn: null }
        : s.asks === 'old' ? { ...s, page: 'warning', frozenOn: null, asks: 'now', trusts: false, id: 'new' } : { ...s, page: s.trusts ? 'runs' : 'warning', frozenOn: null }),
    accept: (s) => (way(s) ? { ...s, page: 'runs', trusts: true } : { ...s, page: 'error' }),
    join: (s) => (reach(s) && s.router !== 'off' ? { ...s, onWifi: true } : s),
    lamp: (s) => ({ ...s, router: 'works' }),
    pcjoin: (s) => ({ ...s, pc: 'here' }),
    name: (s) => (reports(s) ? { ...s, id: 'known' } : s),
    clear: (s) => (s.present ? s : { ...s, removed: true })
};
// when a sentence of the card fits, from what the person has seen and done. The page that says it is offline is opened again only
// after a look at the Wi-Fi or the router, and a warning is left only when the address is another one
const FITS = {
    power: (n) => !n.did.power, wifi: (n) => !n.wifi, join: (n) => n.wifi === 'listed', router: (n) => !n.router && ['missing', 'locked'].includes(n.wifi), lamp: (n) => n.router === 'off',
    open: (n) => (n.look === 'warning' ? n.compare === 'other' : !n.opened && (n.look !== 'offline' || n.wifi === 'on' || n.router === 'on')), compare: (n) => !n.compare, accept: (n) => n.compare === 'same', clear: (n) => !n.did.clear,
    find: (n) => !n.find, name: (n) => n.find === 'one' && !n.did.name, pc: (n) => !n.pc && !n.did.pcjoin, pcjoin: (n) => ['no', 'other'].includes(n.pc), it: () => true
};
// after a step that changed something, what was seen before it does not count any more
const FORGET = { power: ['opened'], join: ['opened', 'wifi'], lamp: ['opened', 'wifi', 'router', 'pc'], pcjoin: ['opened', 'pc'] };

// steps: the help of the incident, as playbooks.js gives it. Gives how it ended (solved, it, none, loop), the world then and the steps
function play(steps, from, locked = false) {
    const rows = steps.flatMap((step) => step.cases || []), row = (key) => (rows.find((r) => r.key === key) || { lines: [] }).lines.map((line) => line.does).filter(Boolean);
    let s = from; const n = { look: look(s), did: {} }, log = [];
    for (;;) {
        if (solved(s)) return { end: 'solved', s, log };
        if (log.length > 40) return { end: 'loop', s, log };
        const rest = n.look === 'start' ? 'name' : n.look === 'dark' || n.look === 'absent' ? '' : 'still';
        const fits = (does) => { if (!FITS[does]) throw new Error('the card tells a step that nobody knows: ' + does); return FITS[does](n); };
        const near = row(n.look).find(fits), what = near || row(rest).find(fits);
        if (!what || what === 'it') return { end: what || 'none', s, log };
        // "Not solved yet?" has to be opened first, once
        if (!near && !log.includes('more')) log.push('more');
        log.push(what);
        n.did[what] = true;
        if (CHECK[what]) { n[what] = CHECK[what](s, locked); continue; }
        s = ACT[what](s);
        for (const old of [...(FORGET[what] || []), 'compare', 'find']) n[old] = null;
        if (what === 'open' || what === 'accept') n.opened = true;
        if (what === 'join' || what === 'lamp') n.wifi = s.onWifi && !locked ? 'on' : null;
        n.look = look(s);
    }
}

// every cause alone and every two of them, in each way they can look. The page and the page that hangs say the same thing twice
const together = (list) => list.reduce((all, cause) => all.flatMap((s) => CAUSES[cause].map((how) => ({ ...s, ...how }))), [HEALTHY]);
const names = Object.keys(CAUSES), shows = (cause) => CAUSES[cause].some((how) => how.page);
const pairs = names.flatMap((a, i) => names.slice(i + 1).filter((b) => !(shows(a) && shows(b))).map((b) => [a, b]));
const worlds = [...names.map((a) => [a]), ...pairs].flatMap((causes) => together(causes).map((state) => ({ causes, state })));

module.exports = { CAUSES, HEALTHY, worlds, play, onlyIt, FITS };
// <Jun Kai end>
