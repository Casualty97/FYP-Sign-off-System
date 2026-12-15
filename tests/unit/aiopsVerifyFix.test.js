// Owner: Role 3, Jun Kai.
// Unit tests for the checks after a fix (backend/features/aiops/verifyFix.js): the rounds against a small local
// server that plays the kiosk server, the outcome of the rounds and the early stop. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const verifyFix = require('../../backend/features/aiops/verifyFix');

// a stand in kiosk server; answers holds what each path returns, so a test can break one part
function kiosk(answers) {
    const server = http.createServer((req, res) => {
        const answer = answers[req.url];
        if (!answer) { res.writeHead(404); return res.end(); }
        res.writeHead(answer.status || 200, { 'content-type': answer.type || 'application/json', ...(answer.location ? { location: answer.location } : {}) });
        res.end(answer.body || '');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const healthy = () => ({
    '/api/status': { body: JSON.stringify({ online: true, status: 'running' }) },
    // like the real kiosk server with the 3D tree chosen: /tree moves to /tree/, which moves to /3dTree/
    '/tree': { status: 301, location: '/tree/' },
    '/tree/': { status: 302, location: '/3dTree/' },
    '/3dTree/': { type: 'text/html; charset=UTF-8', body: '<!DOCTYPE html><title>tree</title>' },
    '/api/parameters': { body: JSON.stringify({ success: true, parameters: {} }) },
    '/api/tree/years': { body: JSON.stringify({ success: true, currentYear: 2026, years: [] }) },
    // the leaf list both wall pages load (tree/routes.js answers a bare array)
    '/api/tree': { type: 'application/json; charset=utf-8', body: JSON.stringify([{ id: 1, name: 'A', pledge: 'Walk more' }]) }
});

async function roundAgainst(answers) {
    const server = await kiosk(answers);
    try {
        return await verifyFix.makeProbe({ port: server.address().port })();
    } finally {
        server.close();
    }
}

const states = (round) => Object.fromEntries(Object.entries(round.steps).map(([key, step]) => [key, step.state]));

test('a working kiosk server passes every step, following the move to the chosen tree', async () => {
    const round = await roundAgainst(healthy());
    assert.deepEqual(states(round), { status: 'ok', page: 'ok', settings: 'ok', leaves: 'ok', tree: 'ok' });
    assert.ok(Date.parse(round.at));
    assert.equal(verifyFix.judge(true, [round]).ok, true);
});

test('a wall page that keeps moving fails instead of being followed for ever', async () => {
    const round = await roundAgainst({ ...healthy(), '/tree': { status: 302, location: '/tree/' }, '/tree/': { status: 302, location: '/tree' } });
    assert.equal(states(round).page, 'down');
    assert.match(round.steps.page.summary, /answered 302/);
});

test('a kiosk server that does not answer stops the round after the first step', async () => {
    const server = await kiosk({});
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    const round = await verifyFix.makeProbe({ port })();
    assert.deepEqual(states(round), { status: 'down' });
    assert.match(round.steps.status.summary, /No answer/);
    assert.deepEqual(verifyFix.judge(true, [round]), { action: true, service: false, wall: false, ok: false });
});

test('each part of the wall is checked on its own', async () => {
    const noLeaves = healthy();
    noLeaves['/api/tree/years'] = { status: 500, body: JSON.stringify({ success: false, years: [] }) };
    assert.deepEqual(states(await roundAgainst(noLeaves)), { status: 'ok', page: 'ok', settings: 'ok', leaves: 'down', tree: 'ok' });

    const badSettings = healthy();
    badSettings['/api/parameters'] = { body: 'not json' };
    assert.deepEqual(states(await roundAgainst(badSettings)), { status: 'ok', page: 'ok', settings: 'down', leaves: 'ok', tree: 'ok' });

    const noPage = healthy();
    noPage['/3dTree/'] ={ type: 'application/json', body: '{}' };
    assert.deepEqual(states(await roundAgainst(noPage)), { status: 'ok', page: 'down', settings: 'ok', leaves: 'ok', tree: 'ok' });

    const offline = healthy();
    offline['/api/status'] = { body: JSON.stringify({ online: false }) };
    assert.deepEqual(states(await roundAgainst(offline)), { status: 'down' });
});

test('a leaf list that fails to load fails the wall, whatever the other steps say', async () => {
    for (const broken of [
        { status: 500, body: JSON.stringify({ error: 'Database not initialized' }) },
        { type: 'text/html', body: '<!DOCTYPE html><title>error</title>' },
        { body: JSON.stringify({ success: true, leaves: [] }) }
    ]) {
        const answers = healthy();
        answers['/api/tree'] = broken;
        const round = await roundAgainst(answers);
        assert.deepEqual(states(round), { status: 'ok', page: 'ok', settings: 'ok', leaves: 'ok', tree: 'down' });
        const outcome = verifyFix.judge(true, [round]);
        assert.equal(outcome.service, true);
        assert.equal(outcome.wall, false);
        assert.equal(outcome.ok, false);
    }
});

test('a leaf list bigger than the 512 KB the probe keeps still passes', async () => {
    const leaves = [];
    while (JSON.stringify(leaves).length < 600 * 1024) leaves.push({ id: leaves.length + 1, name: 'Visitor', pledge: 'I will bring my own bottle to school every day' });
    const answers = healthy();
    answers['/api/tree'] = { type: 'application/json; charset=utf-8', body: JSON.stringify(leaves) };
    assert.ok(answers['/api/tree'].body.length > 600 * 1024);
    const round = await roundAgainst(answers);
    assert.equal(states(round).tree, 'ok');
    assert.equal(verifyFix.judge(true, [round]).wall, true);
});

test('judge: the service and the wall count only when every round passed', () => {
    const ok = { steps: { status: { state: 'ok' }, page: { state: 'ok' }, settings: { state: 'ok' }, leaves: { state: 'ok' }, tree: { state: 'ok' } } };
    const wallDown = { steps: { ...ok.steps, leaves: { state: 'down' } } };
    const noTree = { steps: { ...ok.steps, tree: { state: 'down' } } };
    assert.equal(verifyFix.judge(true, [ok, noTree]).wall, false);
    const { tree, ...withoutTree } = ok.steps;
    assert.equal(tree.state, 'ok');
    assert.equal(verifyFix.judge(true, [{ steps: withoutTree }]).wall, false, 'a round that never asked for the leaf list does not pass the wall');
    assert.deepEqual(verifyFix.judge(true, [ok, ok, ok]), { action: true, service: true, wall: true, ok: true });
    assert.deepEqual(verifyFix.judge(true, [ok, wallDown]), { action: true, service: true, wall: false, ok: false });
    assert.deepEqual(verifyFix.judge(false, [ok]), { action: false, service: false, wall: false, ok: false });
    assert.deepEqual(verifyFix.judge(true, []), { action: true, service: false, wall: false, ok: false });
});

test('the verifier runs three rounds with a pause between them and stops at the first failed one', async () => {
    const ok = { steps: { status: { state: 'ok' }, page: { state: 'ok' }, settings: { state: 'ok' }, leaves: { state: 'ok' }, tree: { state: 'ok' } } };
    const down = { steps: { status: { state: 'down' } } };
    const waits = [];
    const wait = async (ms) => { waits.push(ms); };

    let calls = 0;
    const good = verifyFix.createVerifier({ probe: async () => { calls++; return ok; }, wait });
    const passed = await good.after(true);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [verifyFix.GAP_MS, verifyFix.GAP_MS]);
    assert.equal(passed.ok, true);
    assert.equal(passed.rounds.length, 3);
    assert.equal(passed.wanted, 3);

    const answers = [ok, down, ok];
    const flaky = verifyFix.createVerifier({ probe: async () => answers.shift(), wait });
    const failed = await flaky.after(true);
    assert.equal(failed.rounds.length, 2, 'the third round is not asked for');
    assert.equal(failed.ok, false);
    assert.equal(failed.service, false);

    let asked = 0;
    const none = await verifyFix.createVerifier({ probe: async () => { asked++; return ok; }, wait }).after(false);
    assert.equal(asked, 0, 'a failed start gets no rounds');
    assert.equal(none.ok, false);

    const broken = verifyFix.createVerifier({ probe: async () => { throw new Error('boom'); }, wait });
    const before = await broken.before();
    assert.equal(before.error, 'boom');
    assert.equal((await broken.after(true)).ok, false);
});
// <Jun Kai end>
