// Owner: Role 3, Jun Kai.
// The public pledge list (GET /api/pledgeboard/pledges) and the leaves of the tree with many sign offs. The thank you page
// asks for both three times after each sign off, and the server answers nobody else while it goes through the rows, so the
// work for each row has to stay small. The answer must be the same as when every row was judged in full. The real routes run
// with a stand in for the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

let pledges = [];
const kiosk = create({ answer: (sql) => (/LEFT JOIN pledge_likes/.test(sql) ? pledges : undefined) });
const { formatPledgeRow } = kiosk.pledgeboard;
const { isFeedbackFlagged, analyzeFlaggedFeedbackText, analyzeFlaggedPledge } = require('../../backend/features/analysis/flagged');
test.after(async () => { await settle(); kiosk.remove(); });

const list = async () => (await request(kiosk, 'GET', '/api/pledgeboard/pledges')).body.pledges;
const row = (id, pledge, metadata) => ({ id, name: `Visitor ${id}`, pledge, metadata, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, id)), like_count: id % 3 });

// how often work calls one function of a built in thing, for the calls that `counts` picks
async function calls(owner, name, counts, work) {
    const real = owner[name];
    let made = 0;
    owner[name] = function (...args) { if (counts(this, args)) made += 1; return real.apply(this, args); };
    try { await work(); } finally { owner[name] = real; }
    return made;
}

test('the list holds the same pledges in the same order as when the details of every row were read', async () => {
    const sentences = ['I pledge to save water every day.', 'You are all stupid and I hate this', 'Trams', 'I will never give up', '\u{1F600}', 'I am not  going', 'I am not going']; // the last two are judged differently
    const details = [null, '', 'broken {', 'null', '[]', '"negative"', '7', JSON.stringify({ pledge: 'a negative word in the text' }), '{"pledgeSentiment":"\\u006eegative"}', '{"pledgeSentiment":"\\u006eegative","pledgeStatus":"approved"}'];
    for (const pledgeSentiment of [undefined, null, 'negative', 'neutral', 'positive', 'needs_review', 'Negative']) {
        for (const pledgeStatus of [undefined, null, '', 'approved', 'pending', 'rejected', 1]) details.push(JSON.stringify({ device: 'tablet', pledgeSentiment, pledgeStatus }));
    }
    pledges = sentences.flatMap((sentence, s) => details.map((metadata, d) => row(s * 100 + d + 1, sentence, metadata)));
    const inFull = pledges.filter((one) => formatPledgeRow(one).moderation_status === 'approved');
    assert.ok(inFull.length > 150 && inFull.length < pledges.length - 50, `${inFull.length} of ${pledges.length}`);
    assert.deepEqual(await list(), inFull.map(({ id, name, pledge, created_at, like_count }) => ({ id, name, pledge, created_at: created_at.toISOString(), like_count })));
});

test('a sentence that many visitors chose is judged once, and the details of a plain row are not read', async () => {
    pledges = Array.from({ length: 2000 }, (_, i) => row(i + 1, i % 2 ? 'I pledge to save water every day.' : 'I pledge to walk to school.', JSON.stringify({ device: 'tablet', pledgeSentiment: 'positive', pledgeStatus: 'approved' })));
    let shown;
    const judged = await calls(RegExp.prototype, 'test', (pattern) => pattern.source === '(?<![a-z])hate', async () => { shown = await list(); });
    assert.equal(shown.length, 2000);
    assert.equal(judged, 2, 'one time for each different sentence');
    const read = await calls(JSON, 'parse', (self, [text]) => /pledgeStatus/.test(text), async () => { await request(kiosk, 'GET', '/api/pledgeboard/pledges'); });
    assert.equal(read, 0);
});

test('whether a leaf is flagged is answered without making its texts ready to be shown', async () => {
    const texts = [null, undefined, '', '  ', 'It was  fun', 'terrible\n\n tour', 'not bad at all', 'What rubbish', 0, 7, 'st\u200bupid', 'ｈａｔｅ'];
    const cleaned = await calls(String.prototype, 'replace', (self, [pattern]) => String(pattern) === '/\\s+/g', () => { for (const text of texts) isFeedbackFlagged([text, text, text]); });
    assert.equal(cleaned, 0);
    for (const pledge of texts) for (const answer of texts) {
        assert.equal(isFeedbackFlagged([pledge, answer]), analyzeFlaggedPledge(pledge).flagged || analyzeFlaggedFeedbackText(answer).flagged, `${pledge} | ${answer}`);
        assert.equal(isFeedbackFlagged(pledge), analyzeFlaggedPledge(pledge).flagged);
    }
});
// <Jun Kai end>
