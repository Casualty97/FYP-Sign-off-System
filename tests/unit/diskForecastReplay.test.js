// Owner: Role 3, Jun Kai.
// The disk forecast over many made up disks whose future is known, next to the one straight line it replaced (26 Dec
// 2026). A change that makes it blind for growth that speeds up, or makes it cry wolf after an install, fails here.
// Fixed seeds, so it gives the same answer every time. Run: npm run test:unit
// (the full table: node scripts/disk-forecast-replay.js)
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, overall, METHODS, makeDisk } = require('../../scripts/disk-forecast-replay');

const LINE = 'one line, 30 days (before)', CHOSEN = 'chosen: average steps';

test('over 28 kinds of disks the forecast warns more often in time than one straight line, and seldom without a reason', () => {
    const result = run({ seed: 5001, disks: 12, methods: { [LINE]: METHODS[LINE], [CHOSEN]: METHODS[CHOSEN] } });
    // the kinds a disk mostly is, and the 11 harder ones after them: installs over days, logs that are deleted, a PC that was off
    const usual = Object.fromEntries(Object.entries(result).slice(0, 17)), hard = Object.fromEntries(Object.entries(result).slice(17));
    const all = (method, key) => overall(usual, method, key), harder = (method, key) => overall(hard, method, key);
    const of = (kind, key, method = CHOSEN) => result[kind][method][key];
    const numbers = JSON.stringify(Object.fromEntries(['missed', 'falseDays', 'falseEver', 'daysOff', 'held', 'before'].map((key) => [key, [all(LINE, key), all(CHOSEN, key)].map((v) => Math.round(v * 1000) / 1000)])));
    assert.equal(Object.keys(result).length, 28);
    assert.ok(all(CHOSEN, 'missed') < all(LINE, 'missed') - 0.08, numbers);
    assert.ok(all(CHOSEN, 'daysOff') < 0.85 * all(LINE, 'daysOff'), numbers);
    assert.ok(all(CHOSEN, 'falseDays') < 0.04, numbers);
    assert.ok(harder(CHOSEN, 'missed') < harder(LINE, 'missed') - 0.2 && harder(CHOSEN, 'falseDays') < 0.11, JSON.stringify([harder(CHOSEN, 'missed'), harder(LINE, 'missed'), harder(CHOSEN, 'falseDays')]));
    assert.ok(all(CHOSEN, 'held') > 0.68 && all(LINE, 'held') < 0.5, numbers);
    assert.ok(of('speeds up at once', 'missed') < 0.4 && of('speeds up at once', 'missed') < of('speeds up at once', 'missed', LINE), JSON.stringify(result['speeds up at once']));
    assert.ok(of('clean up, then growth', 'missed') < 0.25, JSON.stringify(result['clean up, then growth']));
    assert.ok(of('cleaned twice, still growing', 'missed') < 0.15, JSON.stringify(result['cleaned twice, still growing']));
    assert.ok(of('cleaned by hand 3 times, then not', 'missed') < 0.15, JSON.stringify(result['cleaned by hand 3 times, then not']));
    for (const kind of ['one jump', 'one long copy (5 to 20 h)', 'installs on two evenings']) assert.ok(of(kind, 'falseEver') <= 0.2, kind + JSON.stringify(result[kind]));
    for (const kind of ['steady', 'quiet weekends', 'nearly full']) assert.ok(of(kind, 'held') > 0.8, kind + JSON.stringify(result[kind]));
});

test('the made up disks are the same for the same seed, and full when they say so', () => {
    const one = makeDisk('steady', 42), again = makeDisk('steady', 42), other = makeDisk('steady', 43);
    assert.deepEqual(one, again);
    assert.notDeepEqual(one.points, other.points);
    const full = Array.from({ length: 20 }, (_, i) => makeDisk('steady', i)).filter((d) => d.fullAt !== null);
    assert.ok(full.length >= 5);
    for (const d of full) assert.ok(d.points.every((p) => p.t < d.fullAt && p.v <= d.total + 0.1));
});
// <Jun Kai end>
