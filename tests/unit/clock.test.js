// Owner: Role 3, Jun Kai.
// Unit tests for the time of day in the texts of the server (backend/core/clock.js): the form of the admin pages, always in
// Singapore time, whatever time zone the PC has. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { clock } = require('../../backend/core/clock');

const TIMES = [['2026-12-26T01:48:59Z', '9:48 am'], ['2026-12-25T16:00:00Z', '12:00 am'], ['2026-12-26T04:00:00Z', '12:00 pm'], ['2026-12-26T15:59:00Z', '11:59 pm']];

test('a time of day reads like on the admin pages, with plain spaces', () => {
    for (const [at, text] of TIMES) for (const given of [at, new Date(at), Date.parse(at)]) assert.equal(clock(given), text);
});

test('the time zone of the PC changes nothing', () => {
    const ask = `const { clock } = require('./backend/core/clock'); console.log(${JSON.stringify(TIMES.map(([at]) => at))}.map(clock).join('|'))`;
    for (const TZ of ['UTC', 'America/New_York', 'Asia/Singapore']) {
        const said = execFileSync(process.execPath, ['-e', ask], { cwd: require('node:path').join(__dirname, '../..'), env: { ...process.env, TZ }, encoding: 'utf8' }).trim();
        assert.equal(said, TIMES.map(([, text]) => text).join('|'), TZ);
    }
});
// <Jun Kai end>
