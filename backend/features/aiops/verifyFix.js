// Owner: Role 3, Jun Kai.
// After a fix has run, proves that it worked instead of waiting for the next health checks. A fix start only says the
// programme started; this asks the started kiosk server itself, three times 20 seconds apart, for what the wall
// screen loads from it:
// - service: the kiosk server answers (GET /api/status)
// - wall: the wall page (/tree, or /3dTree when the 3D tree is chosen), the wall's settings (/api/parameters) and the
//   leaves from the database (/api/tree/years) and the leaf list both wall pages draw (/api/tree) all load
// Everything is a read, so nothing is saved, no leaf appears and no email is sent. The tablets are not part of it:
// they use the admin server, and the visitor path check on the Maintenance page already watches that one.
// The same round runs once before the fix starts, so the record shows what was broken and what came back.
// <Jun Kai start>
const { makeRequester } = require('../maintenance/probes');

const ROUNDS = 3;
const GAP_MS = 20 * 1000;
const REDIRECTS = [301, 302, 303, 307, 308];
const MOVES = 3;

const elapsed = (start) => Math.round(Number(process.hrtime.bigint() - start) / 1e6);
const step = (state, ms, summary) => ({ state, ms, summary });
const jsonOf = (body) => { try { return JSON.parse(body); } catch { return null; } };

// One GET against the kiosk server, turned into a step: ok when check(answer) is true, down otherwise
async function ask(request, path, accept, okText, check) {
    const start = process.hrtime.bigint();
    let answer;
    try {
        answer = await request(path, accept);
        // The wall page moves to the tree the Display setting chose, and /tree first moves to /tree/, so with the 3D
        // tree it takes two moves (/tree, /tree/, /3dTree/). Up to MOVES are followed, always on the kiosk server.
        for (let moves = 0; moves < MOVES && REDIRECTS.includes(answer.status) && answer.location; moves++) {
            const next = new URL(answer.location, 'http://kiosk');
            answer = await request(next.pathname + next.search, accept);
        }
    } catch (error) {
        return step('down', elapsed(start), error.code === 'TIMEOUT' ? error.message : `No answer: ${error.code || error.message}`);
    }
    const ms = elapsed(start);
    if (answer.status !== 200) return step('down', ms, `${path} answered ${answer.status}`);
    return check(answer) ? step('ok', ms, okText) : step('down', ms, `${path} answered without what the wall needs`);
}

// One round of the steps against the kiosk server. Every step is kept short: state, time and one line.
function makeProbe({ port, host = '127.0.0.1' }) {
    const request = makeRequester({ port, host });
    const json = 'application/json';
    return async () => {
        const at = new Date().toISOString();
        const status = await ask(request, '/api/status', json, 'The kiosk server answers', (a) => { const b = jsonOf(a.body); return !!(b && b.online === true); });
        // nothing else can pass while the server gets no answer, so the round stops there
        if (status.state === 'down') return { at, steps: { status } };
        const [page, settings, leaves, tree] = await Promise.all([
            ask(request, '/tree', 'text/html', 'The wall page loads', (a) => /text\/html/i.test(a.type || '')),
            ask(request, '/api/parameters', json, 'The wall settings load', (a) => { const b = jsonOf(a.body); return !!(b && b.success === true); }),
            ask(request, '/api/tree/years', json, 'The leaves load from the database', (a) => { const b = jsonOf(a.body); return !!(b && b.success === true && Array.isArray(b.years)); }),
            // only the start of the list is looked at: the probe keeps 512 KB of a body, and a long list must still pass
            ask(request, '/api/tree', json, 'The leaf list the wall draws loads', (a) => /json/i.test(a.type || '') && a.body.trimStart().startsWith('['))
        ]);
        return { at, steps: { status, page, settings, leaves, tree } };
    };
}

// What the rounds add up to. The service and the wall count only when every round passed, so a server that answers
// once and then falls over again is not called recovered.
function judge(actionOk, rounds) {
    const passed = (keys) => rounds.length > 0 && rounds.every((r) => keys.every((key) => r.steps && r.steps[key] && r.steps[key].state === 'ok'));
    const service = !!actionOk && passed(['status']);
    const wall = service && passed(['page', 'settings', 'leaves', 'tree']);
    return { action: !!actionOk, service, wall, ok: wall };
}

// probe: one round as above (a fake in the tests). wait is the pause between rounds. The rounds stop at the first
// one that fails, because the outcome is then known.
function createVerifier({ probe, rounds = ROUNDS, gapMs = GAP_MS, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
    const safeProbe = async () => {
        try { return await probe(); } catch (error) { return { at: new Date().toISOString(), steps: {}, error: String(error.message || error).slice(0, 200) }; }
    };
    async function after(actionOk) {
        const done = [];
        if (actionOk) {
            for (let i = 0; i < rounds; i++) {
                if (i > 0) await wait(gapMs);
                const round = await safeProbe();
                done.push(round);
                if (!judge(true, [round]).ok) break;
            }
        }
        return { ...judge(actionOk, done), rounds: done, wanted: rounds };
    }
    return { before: safeProbe, after };
}

module.exports = { ROUNDS, GAP_MS, makeProbe, judge, createVerifier };
// <Jun Kai end>
