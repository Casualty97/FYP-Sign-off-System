// Owner: Role 3, Jun Kai.
// Unit tests for the advice in plain words that follows what the readings from inside the kiosk servers found
// (backend/features/maintenance/staffGuidance.js): which group each finding goes to, which steps the staff get, what is
// said when readings are missing or the findings are broken, and that nothing in it can be run. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { guidanceFor } = require('../../backend/features/maintenance/staffGuidance');
const { diagnose } = require('../../backend/features/maintenance/serverDiagnosis');

const TITLES = {
    pool: 'Requests waited for a free database connection', blocked: 'A server was blocked and could not answer',
    busy: "A server used a full core's worth of CPU over a reading", restart: 'A server started or restarted',
    memoryShare: 'The kiosk servers used the memory', cpuShare: 'The kiosk servers used the CPU', heap: 'A server was close to its own memory limit'
};
const GROUPS = { memory: ['memoryShare', 'heap'], cpu: ['cpuShare', 'busy'], requests: ['pool', 'blocked', 'busy', 'restart'] };
const FOR = 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).';
const AGAINST = 'The longest delay was 0.0 s (admin server). A blocked server shows 1.0 s or more.';
const UNSURE = 'The longest delay was 0.9 s (admin server). The delay figure can read a block up to 150 ms short, so a block of 1.0 s is not ruled out.';
const HOLE = 'No readings from the kiosk server were kept for this time.';

// one cause as serverDiagnosis.js gives it: the sentences decide the verdict there, so the same rule is used here
function cause(key, verdict, more = {}) {
    const lists = verdict === 'seen' ? { for: [FOR] } : verdict === 'not known' ? { unknown: [UNSURE] }
        : verdict === 'not seen' ? { against: [AGAINST] } : { against: [AGAINST], unknown: [UNSURE] };
    return { key, title: TITLES[key], for: [], against: [], unknown: [], ...lists, verdict, ...more };
}
// a whole diagnosis of one kind of incident; verdictOf gives the verdict of each cause it checks ('not seen' when left out)
function found(group, verdictOf = {}, more = {}) {
    return {
        used: true, group, reopened: false, started: '2026-12-17T04:00:00.000Z', from: '2026-12-17T03:50:00.000Z', to: '2026-12-17T04:02:00.000Z',
        readings: { admin: 25, kiosk: 25 }, complete: true, unknown: [], causes: GROUPS[group].map((key) => cause(key, verdictOf[key] || 'not seen')), ...more
    };
}
const keysOf = (list) => list.map((item) => item.key);
const stepFor = (out, key) => out.steps.filter((s) => s.key === key).map((s) => s.text).join(' ');
const lastStep = (out) => out.steps[out.steps.length - 1];
// every sentence this file wrote itself (the evidence is passed through as the diagnosis wrote it)
const ownText = (out) => [out.note, ...out.possible.map((p) => p.text), ...out.unknown.flatMap((u) => [u.text, u.check]), ...out.steps.map((s) => s.text)].filter(Boolean);
function allKeys(value, into = new Set()) {
    if (Array.isArray(value)) value.forEach((v) => allKeys(v, into));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { into.add(k); allKeys(v, into); }
    return into;
}

// the same readings as tests/unit/serverDiagnosis.test.js: one line every 30 s from 10 minutes before to 2 minutes after
const OPENED = '2026-12-17T04:00:00.000Z'; // 12:00 pm in Singapore
const O = Date.parse(OPENED);
const NOW = O + 60 * 60 * 1000;
const STARTED = '2026-12-17T01:00:00.000Z';
const slowDb = { detector: 'services', kind: 'slow', subject: 'database', opened_at: OPENED };
const memorySpike = { detector: 'spike', kind: 'high', subject: 'memory', opened_at: OPENED };
const cpuSpike = { detector: 'spike', kind: 'high', subject: 'cpu', opened_at: OPENED };
function series({ pid = 10, change = () => ({}) } = {}) {
    const out = [];
    for (let s = -600; s <= 120; s += 30) {
        const line = {
            at: new Date(O + s * 1000).toISOString(), pid, started: STARTED, cpu: 5, rssMb: 200, heapMb: 60, heapLimitMb: 4096,
            loopP99Ms: 2, loopMaxMs: 10, pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 },
            mono: O + s * 1000 - Date.parse(STARTED), spanMs: 30000, watched: ['main'], ...change(s)
        };
        if (!('cpuMs' in line)) line.cpuMs = Math.round(line.cpu * 300);
        out.push(line);
    }
    return out;
}
const quiet = () => ({ admin: series(), kiosk: series({ pid: 20 }) });

test('a cause the readings show goes to "seen" with its own sentences, and gets its own step', () => {
    for (const [group, keys] of Object.entries(GROUPS)) for (const key of keys) {
        const out = guidanceFor(found(group, { [key]: 'seen' }));
        assert.equal(out.state, 'read');
        assert.deepEqual(out.seen, [{ key, title: TITLES[key], evidence: [FOR] }], key);
        assert.deepEqual(keysOf(out.against).sort(), keys.filter((k) => k !== key).sort(), key);
        assert.equal(out.steps.filter((s) => s.key === key).length, 1, key);
        // with a cause shown, the closing "nothing was found" step is not given
        assert.equal(out.steps.some((s) => s.key === null), false, key);
    }
});

test('each cause that is seen gets the step written for it', () => {
    const step = (group, key) => stepFor(guidanceFor(found(group, { [key]: 'seen' })), key);
    assert.match(step('requests', 'blocked'), /what the server named in that finding was doing at the time it gives.*part 1 of this incident file.*a data export, an archive run, a large upload/);
    assert.match(step('requests', 'pool'), /what used the database at that time.*If a database incident opened at about the same time, follow the advice shown with this incident too/);
    assert.match(step('requests', 'busy'), /what the kiosk was doing at that time: many sign offs at once, or a data export/);
    assert.match(step('requests', 'restart'), /started or restarted at the time that finding gives. Check the server log \(logs folder\).*a crash, an update, or a person restarting it/);
    assert.match(step('cpu', 'cpuShare'), /the kiosk's own work added to the load. Find out what the kiosk was doing at that time/);
    assert.match(step('memory', 'memoryShare'), /the kiosk's own work added to the load. Find out what the kiosk was doing at that time/);
});

test('a server close to its memory limit: the step names the real restart button and says this advice does not press it', () => {
    const text = stepFor(guidanceFor(found('memory', { heap: 'seen' })), 'heap');
    assert.match(text, /^The server named in that finding was close to its own memory limit\. This advice restarts nothing by itself\. If it keeps happening/);
    assert.match(text, /a System Admin can do it by hand with the Restart application button on the Operating Hours page, which only works in Manual mode/);
    assert.match(text, /It restarts the whole kiosk application, so choose a time when no visitor is using the kiosk/);
});

test('a full core and a large share of the CPU seen together give one step, not two that say the same', () => {
    const out = guidanceFor(found('cpu', { cpuShare: 'seen', busy: 'seen' }));
    assert.deepEqual(keysOf(out.seen), ['cpuShare', 'busy']);
    assert.deepEqual(keysOf(out.steps), ['cpuShare']);
    // without the share, the full core keeps its own step
    assert.deepEqual(keysOf(guidanceFor(found('cpu', { busy: 'seen' })).steps), ['busy', 'cpuShare']);
});

test('steps come in a fixed order, a restart first', () => {
    const out = guidanceFor(found('requests', { pool: 'seen', blocked: 'seen', busy: 'seen', restart: 'seen' }));
    assert.deepEqual(keysOf(out.steps), ['restart', 'blocked', 'pool', 'busy']);
});

test('"not seen" with every reading kept goes to "against" as firm; "not seen in the readings kept" is marked limited', () => {
    const firm = guidanceFor(found('requests'));
    assert.deepEqual(firm.seen, []);
    assert.deepEqual(firm.unknown, []);
    assert.deepEqual(firm.against, ['restart', 'blocked', 'pool', 'busy'].map((key) => ({ key, title: TITLES[key], evidence: [AGAINST], limited: false, mixed: false })));
    const weak = guidanceFor(found('requests', { blocked: 'not seen in the readings kept' }));
    assert.deepEqual(weak.against.find((a) => a.key === 'blocked'), { key: 'blocked', title: TITLES.blocked, evidence: [AGAINST], limited: true, mixed: false });
    assert.equal(weak.against.filter((a) => a.limited).length, 1);
});

test('a "not seen" verdict is not firm when readings were missing, or when the list of missing readings is not there', () => {
    const holes = guidanceFor(found('requests', {}, { unknown: [HOLE], complete: false }));
    assert.equal(holes.against.every((a) => a.limited), true);
    assert.deepEqual(holes.unknown, [{ key: null, text: 'Some readings from inside the servers are missing or cannot be used for this time.', why: [HOLE], check: holes.unknown[0].check }]);
    assert.match(holes.unknown[0].check, /Check the server log \(logs folder\) around that time for a restart, a stop or an error/);
    for (const gone of [undefined, null, 'none', 0]) {
        const out = guidanceFor(found('requests', {}, { unknown: gone }));
        assert.equal(out.against.every((a) => a.limited), true, String(gone));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not say whether any readings were missing for this time.'], String(gone));
    }
    // a cause with its own unsure sentence is not firm either, even if its verdict says so
    const unsure = guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => cause(key, 'not seen', key === 'pool' ? { unknown: [UNSURE] } : {})) }));
    assert.deepEqual(unsure.against.filter((a) => a.limited).map((a) => a.key), ['pool']);
});

const NONE_SHOWN = 'The readings show none of the causes';
const CLOCK = "The PC's clock moved by as much as 42 s against the servers' own timers, so a reading saved up to 42 s before or after this time may belong to it. " +
    'The readings were not read that far out, so what such a reading shows is not known.';
const SAVED_AGAIN = 'A reading from the admin server at 12:00 pm was saved again with different figures, so none of the copies is used.';

test('a clock that moved is the only thing missing, and it names no server: nothing is firm and "none of the causes" is never said', () => {
    for (const group of Object.keys(GROUPS)) for (const verdict of ['not seen', 'not seen in the readings kept']) {
        const name = `${group} ${verdict}`;
        // the cause sentences are as sure as they can be, so only the line about the clock holds the advice back
        const causes = GROUPS[group].map((key) => cause(key, verdict, { unknown: [] }));
        const out = guidanceFor(found(group, {}, { complete: false, unknown: [CLOCK], causes }));
        assert.deepEqual(keysOf(out.against).sort(), [...GROUPS[group]].sort(), name);
        assert.equal(out.against.every((a) => a.limited === true), true, name);
        assert.deepEqual(out.seen, [], name);
        assert.deepEqual(out.unknown.map((u) => u.why), [[CLOCK]], name);
        assert.match(out.unknown[0].check, /Check the server log \(logs folder\)/, name);
        assert.equal(out.steps.some((s) => s.text.startsWith(NONE_SHOWN)), false, name);
        assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, name);
        assert.match(lastStep(out).text, /a cause inside them is not ruled out/, name);
    }
    // the line alone decides it: a flag that wrongly says every reading was kept changes nothing
    const flagged = guidanceFor(found('requests', {}, { complete: true, unknown: [CLOCK] }));
    assert.equal(flagged.against.length, 4);
    assert.equal(flagged.against.some((a) => !a.limited), false);
    assert.equal(lastStep(flagged).text.startsWith(NONE_SHOWN), false);
    // without the line the same findings are firm, so it is the line that held them back
    const whole = guidanceFor(found('requests'));
    assert.equal(whole.against.every((a) => a.limited === false), true);
    assert.equal(lastStep(whole).text.startsWith(NONE_SHOWN), true);
});

test('a reading that was saved twice with different figures is not used: every cause stays limited and the line is given as the reason', () => {
    for (const own of [{}, { unknown: [] }]) {
        const causes = GROUPS.requests.map((key) => cause(key, 'not seen in the readings kept', own));
        const out = guidanceFor(found('requests', {}, { complete: false, unknown: [SAVED_AGAIN], causes }));
        assert.deepEqual(keysOf(out.against), ['restart', 'blocked', 'pool', 'busy']);
        assert.equal(out.against.filter((a) => a.limited === false).length, 0);
        assert.equal(out.against.find((a) => a.key === 'blocked').limited, true);
        assert.equal(out.unknown.some((u) => u.why.includes(SAVED_AGAIN)), true);
        assert.equal(lastStep(out).text.startsWith(NONE_SHOWN), false);
        assert.match(lastStep(out).text, /^The readings cannot say for certain/);
        assert.equal(ownText(out).some((text) => /ruled out/.test(text) && !/not ruled out/.test(text)), false);
    }
});

test('a "not seen" verdict is not firm unless the findings say themselves that every reading was kept, even with nothing listed as missing', () => {
    for (const complete of [false, undefined, null, 'true', 1, 0]) {
        const name = String(complete);
        const out = guidanceFor(found('requests', {}, { complete }));
        assert.equal(out.against.length, 4, name);
        assert.equal(out.against.every((a) => a.limited === true), true, name);
        assert.equal(lastStep(out).text.startsWith(NONE_SHOWN), false, name);
        assert.match(lastStep(out).text, /a cause inside them is not ruled out/, name);
        // a CPU incident: the step about other programs stays a check, and another program stays only possible
        const cpu = guidanceFor(found('cpu', {}, { complete }));
        assert.equal(cpu.against.length === 2 && cpu.against.every((a) => a.limited === true), true, name);
        assert.match(stepFor(cpu, 'cpuShare'), /^In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU\. .* so this is not certain\./, name);
        assert.equal(cpu.possible.length, 1, name);
    }
    // the same findings with the flag set are firm, so it is the flag that held them back
    const whole = guidanceFor(found('cpu'));
    assert.equal(whole.against.length === 2 && whole.against.every((a) => a.limited === false), true);
    assert.match(stepFor(whole, 'cpuShare'), /^The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest\./);
    assert.deepEqual(whole.possible, []);
});

test('a cause that is not known goes to "unknown" with why and the check that would help', () => {
    const checks = {
        pool: /part 1 of this incident file, "What changed in the 30 minutes before", for a database error or a large job/,
        blocked: /part 1 of this incident file.*for an admin action or an error just before it/,
        busy: /part 1 of this incident file.*for a large job just before it/,
        restart: /Check the server log \(logs folder\) for a start or a restart at that time. The History on the Operating Hours page/,
        memoryShare: /Open Task Manager on the server PC and sort by Memory.*which may differ from the time of the incident/,
        cpuShare: /Open Task Manager on the server PC and sort by CPU.*which may differ from the time of the incident/,
        heap: /No other record holds this. If the incident opens again, its new readings may show it/
    };
    for (const [group, keys] of Object.entries(GROUPS)) for (const key of keys) {
        const out = guidanceFor(found(group, { [key]: 'not known' }));
        assert.deepEqual(keysOf(out.unknown), [key]);
        assert.match(out.unknown[0].text, /^The readings cannot say (whether|how much) /, key);
        assert.deepEqual(out.unknown[0].why, [UNSURE], key);
        assert.match(out.unknown[0].check, checks[key], key);
        assert.equal(keysOf(out.seen).includes(key) || keysOf(out.against).includes(key), false, key);
    }
});

test('a verdict that its own sentences do not back is not known, whatever it says', () => {
    const one = (more) => guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'not seen', more) : cause(key, 'not seen'))) }));
    const sortOf = (out) => (keysOf(out.seen).includes('blocked') ? 'seen' : keysOf(out.against).includes('blocked') ? 'against' : keysOf(out.unknown).includes('blocked') ? 'unknown' : 'gone');
    // "seen" with no sentence for it, or with a list that is not a list
    assert.equal(sortOf(one({ verdict: 'seen' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: 'The admin server could not answer.' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: [null, 7, '', '   ', {}] })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'seen', for: [FOR] })), 'seen');
    // "not seen" with a sentence for it, or with none against it
    assert.equal(sortOf(one({ for: [FOR] })), 'unknown');
    assert.equal(sortOf(one({ against: [] })), 'unknown');
    assert.equal(sortOf(one({ against: 'nothing' })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'not seen in the readings kept', against: [] })), 'unknown');
    assert.equal(sortOf(one({ verdict: 'not seen in the readings kept', for: [FOR] })), 'unknown');
    // a verdict this file does not know, a missing one, and one of the wrong type
    for (const verdict of ['ruled out', 'SEEN', '', undefined, null, 1, true, ['seen']]) assert.equal(sortOf(one({ verdict })), 'unknown', String(verdict));
    assert.equal(sortOf(one({ verdict: 'ruled out', for: [FOR], against: [] })), 'unknown');
});

test('a cause this file does not know is left out, and broken entries do not stop the rest', () => {
    const causes = [null, undefined, 7, 'blocked', [], { key: 'aliens', title: 'Aliens', for: [FOR], against: [], unknown: [], verdict: 'seen' },
        { key: 'constructor', for: [FOR], verdict: 'seen' }, { title: 'No key', for: [FOR], verdict: 'seen' }, cause('blocked', 'seen'), cause('pool', 'not seen')];
    const out = guidanceFor(found('requests', {}, { causes }));
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(keysOf(out.against), ['pool']);
    assert.equal(JSON.stringify(out).includes('Aliens'), false);
    // the two causes of this kind of incident that are missing were not checked, and that is said. So is what was left out.
    assert.deepEqual(out.unknown.map((u) => [u.key, u.text]), [
        ['restart', 'These findings do not say whether a server started or restarted, so it was not checked.'],
        ['busy', "These findings do not say whether a server used a full core's worth of CPU, so it was not checked."],
        [null, 'These findings hold something this advice has no rule for, so it is left out of this advice.']
    ]);
    assert.equal(out.unknown[2].check, 'Read it in the list "Inside the admin and kiosk servers" in this incident file.');
});

test('a cause this file has no rule for may be one the readings showed, so "none seen" is never said over it', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    assert.match(lastStep(guidanceFor(found('requests', {}, { causes: firm }))).text, /^The readings show none of the causes they check/);
    for (const extra of [{ key: 'gpuHot', title: 'The GPU was hot', for: [FOR], against: [], unknown: [], verdict: 'seen' }, { key: 'gpuHot', verdict: 'not seen', against: [AGAINST] }, null, 7, 'pool', []]) {
        const out = guidanceFor(found('requests', {}, { causes: [...firm, extra] }));
        assert.deepEqual(out.seen, [], JSON.stringify(extra));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings hold something this advice has no rule for, so it is left out of this advice.'], JSON.stringify(extra));
        assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/, JSON.stringify(extra));
    }
});

test('a cause of another kind of incident counts too: one that is only "not seen in the readings kept" keeps "none seen" from being said', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    const weak = guidanceFor(found('requests', {}, { causes: [...firm, cause('heap', 'not seen in the readings kept')] }));
    assert.deepEqual(weak.unknown, []);
    assert.match(lastStep(weak).text, /^The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment/);
    // firmly not seen, it changes nothing
    assert.match(lastStep(guidanceFor(found('requests', {}, { causes: [...firm, cause('heap', 'not seen')] }))).text, /^The readings show none of the causes they check/);
});

test('two answers for one cause are not used, and it is listed once as not known', () => {
    const out = guidanceFor(found('requests', {}, { causes: [cause('blocked', 'seen'), cause('blocked', 'not seen'), cause('pool', 'not seen'), cause('busy', 'not seen'), cause('restart', 'not seen')] }));
    assert.deepEqual(out.seen, []);
    assert.equal(keysOf(out.against).includes('blocked'), false);
    assert.deepEqual(out.unknown, [{ key: 'blocked', text: 'These findings give more than one answer on whether a server was blocked and could not answer, so none of them is used.', why: [], check: out.unknown[0].check }]);
    assert.equal(out.steps.some((s) => s.key === 'blocked'), false);
});

test('findings with no cause this file knows say that no advice can be drawn, never that all is well', () => {
    for (const causes of [[], undefined, null, 'none', [{ key: 'other', verdict: 'seen', for: [FOR] }]]) {
        for (const group of ['requests', 'weather', undefined, 'constructor']) {
            const out = guidanceFor({ used: true, group, complete: true, unknown: [], causes });
            assert.equal(out.state, 'read');
            assert.deepEqual([out.seen, out.against], [[], []]);
            assert.equal(out.unknown.length > 0, true, JSON.stringify([causes, group]));
            assert.match(lastStep(out).text, /^The readings cannot say for certain what happened inside the two kiosk servers/);
            if (group !== 'requests') {
                assert.deepEqual(out.possible, []);
                assert.match(out.unknown[0].text, /name no cause this advice knows, so no advice can be drawn from them. That is not a sign that nothing was wrong/);
            }
        }
    }
});

test('possible explanations are the ones the readings do not measure, per kind of incident, with no order of chance', () => {
    assert.equal(guidanceFor(found('memory')).possible.length, 1);
    assert.match(guidanceFor(found('memory')).possible[0].text, /^Another program on the server PC used memory at the same time.*do not measure other programs\.$/);
    const weakCpu = found('cpu', { cpuShare: 'not seen in the readings kept' });
    assert.equal(guidanceFor(weakCpu).possible.length, 1);
    assert.match(guidanceFor(weakCpu).possible[0].text, /^Another program on the server PC used the CPU at the same time.*do not measure other programs\.$/);
    assert.deepEqual(guidanceFor(found('requests')).possible.map((p) => p.text.split('.')[0]), [
        'The database program (MySQL) was slow or not running by itself', 'The server PC as a whole was held up: another program kept it busy, it was short of memory, or it went to sleep',
        'Something these readings do not cover, such as a wrong setting, a missing file or the network'
    ]);
    // they stay possible when a cause is seen: a share the two servers held does not say what the other programs did
    assert.deepEqual(guidanceFor(found('cpu', { cpuShare: 'seen' })).possible, guidanceFor(weakCpu).possible);
    assert.deepEqual(guidanceFor(found('cpu', { cpuShare: 'not known' })).possible, guidanceFor(weakCpu).possible);
    assert.deepEqual(guidanceFor(found('requests', { blocked: 'seen', restart: 'not known' })).possible, guidanceFor(found('requests')).possible);
    for (const out of [guidanceFor(found('memory')), guidanceFor(weakCpu), guidanceFor(found('requests'))]) {
        for (const p of out.possible) assert.deepEqual(Object.keys(p), ['text']);
    }
});

test('once the readings firmly show the two servers used little of the CPU, other programs are no longer listed as only possible', () => {
    const out = guidanceFor(found('cpu'));
    assert.deepEqual(out.possible, []);
    assert.match(out.steps[0].text, /so other programs on the server PC used the rest/);
    // the last step then does not point at a list that is empty
    assert.equal(lastStep(out).text, 'The readings show none of the causes they check inside the two kiosk servers. That does not mean nothing was wrong, only that the cause was not found there. ' +
        'For what to do next, follow the advice shown with this incident.');
    assert.match(lastStep(guidanceFor(found('requests'))).text, /only that the cause was not found there\. Look at the possible explanations listed here and follow the advice shown with this incident\.$/);
    assert.match(lastStep(guidanceFor(found('cpu', { busy: 'not seen in the readings kept' }))).text, /is not ruled out\. For what to do next, follow the advice shown with this incident\.$/);
    assert.match(lastStep(guidanceFor(found('memory'))).text, /only that the cause was not found there\. Look at the possible explanations listed here and follow the advice shown with this incident\.$/);
});

test('the step about other programs is only given for an incident about the CPU or the memory of the PC', () => {
    const firm = GROUPS.requests.map((key) => cause(key, 'not seen'));
    for (const verdict of ['not seen', 'not seen in the readings kept']) {
        for (const group of ['requests', 'memory', 'weather', undefined]) {
            const out = guidanceFor(found('requests', {}, { group, causes: [...firm, cause('cpuShare', verdict)] }));
            assert.equal(stepFor(out, 'cpuShare'), '', `${verdict} ${group}`);
            assert.equal(JSON.stringify(out.steps).includes('Task Manager'), false, `${verdict} ${group}`);
        }
        for (const group of ['requests', 'cpu', 'weather', undefined]) {
            const out = guidanceFor(found('requests', {}, { group, causes: [...firm, cause('memoryShare', verdict)] }));
            assert.equal(stepFor(out, 'memoryShare'), '', `${verdict} ${group}`);
        }
    }
});

test('little of the CPU was the two servers: only a firm finding says other programs used the rest', () => {
    const firm = stepFor(guidanceFor(found('cpu')), 'cpuShare');
    assert.match(firm, /^The readings show the two kiosk servers used only a small part of the PC's CPU, so other programs on the server PC used the rest\. Open Task Manager on the server PC and sort by CPU/);
    for (const weak of [found('cpu', { cpuShare: 'not seen in the readings kept' }), found('cpu', {}, { unknown: [HOLE] }), found('cpu', {}, { unknown: undefined })]) {
        const text = stepFor(guidanceFor(weak), 'cpuShare');
        assert.match(text, /^In the readings that were kept, the two kiosk servers used only a small part of the PC's CPU\. Some readings are missing or unsure, so this is not certain\. Check Task Manager/);
        assert.equal(text.includes('used the rest'), false);
    }
    // not known, or seen: no "other programs" step at all
    assert.equal(stepFor(guidanceFor(found('cpu', { cpuShare: 'not known' })), 'cpuShare'), '');
    assert.equal(stepFor(guidanceFor(found('cpu', { cpuShare: 'seen' })), 'cpuShare').includes('Task Manager'), false);
});

test('little of the memory was the two servers: always worded as a check, because memory is only read once per reading', () => {
    for (const verdict of ['not seen', 'not seen in the readings kept']) {
        const text = stepFor(guidanceFor(found('memory', { memoryShare: verdict })), 'memoryShare');
        assert.match(text, /^In the readings that were kept, the two kiosk servers held only a small part of the PC's memory\. Memory is read once per reading, so a rise between two readings would not show\. Check Task Manager/);
        assert.equal(text.includes('used the rest'), false);
    }
    assert.equal(stepFor(guidanceFor(found('memory', { memoryShare: 'not known' })), 'memoryShare'), '');
});

test('nothing seen: the last step says what that does and does not mean, and never that there was no fault', () => {
    // every cause of this kind checked and firmly not seen
    assert.match(lastStep(guidanceFor(found('requests'))).text, /^The readings show none of the causes they check inside the two kiosk servers\. That does not mean nothing was wrong, only that the cause was not found there\./);
    // only seen in the readings kept, the readings not complete, a cause of this kind not checked, or a kind this file does not know
    const open = /^The readings that were kept show none of the causes they check inside the two kiosk servers, but they may not cover every moment, so a cause inside them is not ruled out\./;
    assert.match(lastStep(guidanceFor(found('requests', { pool: 'not seen in the readings kept' }))).text, open);
    for (const complete of [false, undefined, null, 'true', 1]) assert.match(lastStep(guidanceFor(found('requests', {}, { complete }))).text, open, String(complete));
    // anything not known, a kind of incident this file does not know among it
    const cannot = /^The readings cannot say for certain what happened inside the two kiosk servers in these minutes, so a cause inside them is not ruled out\. Do the checks listed here for what cannot be told, and follow the advice shown with this incident\.$/;
    for (const group of ['weather', undefined, null, 'constructor', 7]) {
        const out = guidanceFor(found('requests', {}, { group }));
        assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.'], String(group));
        assert.match(lastStep(out).text, cannot, String(group));
    }
    assert.match(lastStep(guidanceFor(found('requests', { restart: 'not known' }))).text, cannot);
    assert.match(lastStep(guidanceFor(found('requests', {}, { unknown: [HOLE] }))).text, cannot);
    assert.match(lastStep(guidanceFor(found('requests', {}, { causes: [cause('pool', 'not seen'), cause('blocked', 'not seen'), cause('busy', 'not seen')] }))).text, cannot);
    assert.match(lastStep(guidanceFor(found('requests', { pool: 'not known', blocked: 'not known', busy: 'not known', restart: 'not known' }, { unknown: [HOLE], complete: false }))).text, cannot);
});

test('readings that could not be read: said as such with a check, never as nothing wrong', () => {
    // a list is never findings, even one that carries the fields of findings
    const list = Object.assign([], { used: true, causes: [cause('blocked', 'seen')] });
    for (const broken of [null, undefined, 'used', 0, 7, true, [], [{ used: true }], list, {}, { causes: 'none' }, { used: 'yes' }]) {
        const out = guidanceFor(broken);
        assert.equal(out.state, 'unread', JSON.stringify(broken));
        assert.match(out.note, /could not be read, so they say nothing about what caused this incident\. That is not a sign that nothing was wrong\./);
        assert.deepEqual([out.seen, out.possible, out.against], [[], [], []]);
        assert.deepEqual(out.unknown.map((u) => [u.text, u.check]), [[out.note, 'Open this incident file again in a few minutes. If the readings still cannot be read, check the server log (logs folder) for an error about them.']]);
        assert.deepEqual(out.steps, [{ key: null, text: out.unknown[0].check }]);
    }
});

test('findings that throw when they are read still give the "could not be read" answer', () => {
    const throwing = { get used() { throw new Error('broken'); } };
    assert.equal(guidanceFor(throwing).state, 'unread');
    const inside = found('requests');
    Object.defineProperty(inside.causes[1], 'verdict', { get() { throw new Error('broken'); } });
    assert.equal(guidanceFor(inside).state, 'unread');
    const list = found('requests');
    Object.defineProperty(list, 'unknown', { get() { throw new Error('broken'); } });
    assert.deepEqual(guidanceFor(list), guidanceFor(null));
});

test('a test incident and a kind that does not use the readings get a note and no advice', () => {
    const test1 = guidanceFor({ used: false, test: true });
    assert.deepEqual(test1, { state: 'test', note: 'This is a test incident, so no advice is drawn from the real readings for it.', seen: [], possible: [], against: [], unknown: [], steps: [] });
    // the test mark wins over everything else in the object
    assert.deepEqual(guidanceFor({ ...found('requests', { blocked: 'seen' }), test: true }), test1);
    const unused = guidanceFor({ used: false });
    assert.equal(unused.state, 'unused');
    assert.match(unused.note, /^The readings from inside the servers are not used for this kind of incident, so no advice is drawn from them\./);
    assert.deepEqual([unused.seen, unused.possible, unused.against, unused.unknown, unused.steps], [[], [], [], [], []]);
    // "not used" is believed even when causes came with it
    assert.equal(guidanceFor({ ...found('requests', { blocked: 'seen' }), used: false }).state, 'unused');
});

test('a test incident never gets advice from real findings, whatever the findings object says', () => {
    const real = found('requests', { blocked: 'seen' });
    for (const incident of [{ fingerprint: 'test:services:database', detector: 'services' }, { detector: 'test', kind: 'sample' }]) {
        assert.equal(guidanceFor(real, incident).state, 'test', JSON.stringify(incident));
        assert.equal(guidanceFor(null, incident).state, 'test');
    }
});

test('the advice needs only the findings: the incident changes nothing unless it is a test', () => {
    for (const d of [found('requests', { blocked: 'seen' }), found('cpu'), found('memory', { heap: 'not known' }), null, { used: false }]) {
        const alone = guidanceFor(d);
        for (const incident of [undefined, null, {}, slowDb, { ...cpuSpike, id: 12, status: 'open', advice: { action: 'close-heavy-apps' } }, 'text', 7]) {
            assert.deepEqual(guidanceFor(d, incident), alone);
        }
    }
});

test('findings saved in an older form are read as far as they go, and what they lack is said', () => {
    // no group, no complete flag, no list of missing readings, and a marker this file does not know
    const old = { rulesVersion: 1, used: true, causes: [cause('blocked', 'seen'), cause('pool', 'not seen')] };
    const out = guidanceFor(old);
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(out.against.map((a) => [a.key, a.limited]), [['pool', true]]);
    assert.deepEqual(out.unknown.map((u) => u.text), ['These findings do not say whether any readings were missing for this time.',
        'These findings do not name a kind of incident this advice knows, so it cannot say whether every cause was checked.']);
    assert.deepEqual(out.possible, []);
    assert.deepEqual(keysOf(out.steps), ['blocked']);
    // no "used" flag at all, only the causes
    assert.deepEqual(guidanceFor({ causes: old.causes }), out);
    // a cause without a title gets this file's own
    const bare = guidanceFor({ used: true, causes: [{ key: 'heap', for: [FOR], verdict: 'seen' }, { key: 'restart', title: 42, against: [AGAINST], verdict: 'not seen' }] });
    assert.deepEqual(bare.seen, [{ key: 'heap', title: TITLES.heap, evidence: [FOR] }]);
    assert.equal(bare.against[0].title, TITLES.restart);
});

test('readings against a cause that others showed are kept beside it, marked as mixed', () => {
    const out = guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { against: [AGAINST] }) : cause(key, 'not seen'))) }));
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.deepEqual(out.against.find((a) => a.key === 'blocked'), { key: 'blocked', title: TITLES.blocked, evidence: [AGAINST], limited: true, mixed: true });
    assert.equal(out.against.filter((a) => a.mixed).length, 1);
});

test('sentences are kept once, cut when very long, and at most 8 per finding', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Reading ${i} was late.`);
    const out = guidanceFor(found('requests', {}, {
        unknown: [...many, ...many],
        causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { for: [FOR, FOR, ` ${FOR} `, 'x'.repeat(5000), ...many] }) : cause(key, 'not known', { unknown: many })))
    }));
    assert.deepEqual(out.seen[0].evidence, [FOR, 'x'.repeat(600), ...many.slice(0, 6)]);
    for (const u of out.unknown) assert.deepEqual(u.why, many.slice(0, 8));
});

test('the findings are not changed, and the advice is plain data', () => {
    const d = found('requests', { blocked: 'seen', restart: 'not known' }, { unknown: [HOLE] });
    const before = JSON.stringify(d);
    const out = guidanceFor(Object.freeze(d));
    assert.equal(JSON.stringify(d), before);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
    assert.deepEqual(Object.keys(out), ['state', 'note', 'seen', 'possible', 'against', 'unknown', 'steps']);
});

// every kind of answer this file can give, for the wording checks below
function everyAnswer() {
    const verdicts = ['seen', 'not seen', 'not seen in the readings kept', 'not known'];
    const out = [guidanceFor(null), guidanceFor({ used: false, test: true }), guidanceFor({ used: false }), guidanceFor({ used: true }), guidanceFor(found('requests', {}, { unknown: undefined })),
        guidanceFor(found('requests', {}, { group: 'weather' })), guidanceFor(found('requests', {}, { causes: [...found('requests').causes, { key: 'other', verdict: 'seen', for: [FOR] }] }))];
    for (const [group, keys] of Object.entries(GROUPS)) {
        for (const key of keys) for (const verdict of verdicts) {
            out.push(guidanceFor(found(group, { [key]: verdict })), guidanceFor(found(group, { [key]: verdict }, { unknown: [HOLE], complete: false })));
        }
        for (const verdict of verdicts) out.push(guidanceFor(found(group, Object.fromEntries(keys.map((key) => [key, verdict])))));
        out.push(guidanceFor(found(group, {}, { causes: [cause(keys[0], 'seen'), cause(keys[0], 'not seen')] })));
    }
    return out;
}

test('no sentence says there was no fault, gives a chance as a number, or ranks one cause over another', () => {
    const answers = everyAnswer();
    const sentences = [...new Set(answers.flatMap(ownText))];
    assert.equal(sentences.length > 40, true, String(sentences.length));
    for (const text of sentences) {
        assert.equal(/no fault|nothing (is|was) wrong|all clear|working normally|no problem/i.test(text.replace(/That is not a sign that nothing was wrong|That does not mean nothing was wrong/g, '')), false, text);
        assert.equal(text.includes('%'), false, text);
        assert.equal(/\d/.test(text.replace(/part 1|Part 1|30 minutes/g, '')), false, text);
        assert.equal(/likel|probab|chance|risk|odds|percent|confiden|most of|mainly|certainly|caused by|(is|was) the cause/i.test(text), false, text);
        assert.equal([8211, 8212].some((code) => text.includes(String.fromCharCode(code))), false, text);
    }
    // wherever nothing was found, the sentence that says so also says what that does not mean
    for (const text of sentences) if (/show none of the causes/.test(text)) assert.match(text, /does not mean nothing was wrong|is not ruled out/, text);
});

test('nothing in the advice can be run: no action, fix or playbook, and no figure of how likely a cause is', () => {
    const allowed = ['state', 'note', 'seen', 'possible', 'against', 'unknown', 'steps', 'key', 'title', 'evidence', 'limited', 'mixed', 'text', 'why', 'check'];
    const hostile = found('requests', { blocked: 'seen' }, { action: 'restart-kiosk-server', fix: 'start-kiosk', playbook: 'restart', likelihood: 'high' });
    hostile.causes[1] = { ...hostile.causes[1], action: 'restart-kiosk-server', fix: { key: 'start-kiosk' }, likelihood: 'high', run: true };
    for (const out of [...everyAnswer(), guidanceFor(hostile, { advice: { action: 'restart-kiosk-server', causes: [{ cause: 'x', likelihood: 'high' }] } })]) {
        for (const key of allKeys(out)) assert.equal(allowed.includes(key), true, key);
        assert.equal(/restart-kiosk-server|start-kiosk|close-heavy-apps|check-mysql|review-server-log/.test(JSON.stringify(out)), false);
        for (const step of out.steps) assert.deepEqual(Object.keys(step), ['key', 'text']);
    }
});

test('real findings, a slow database with the admin server blocked: seen with its time, the rest against, one step', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    const out = guidanceFor(diagnose(slowDb, readings, NOW), slowDb);
    assert.deepEqual(keysOf(out.seen), ['blocked']);
    assert.equal(out.seen[0].evidence[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    assert.deepEqual(out.against.map((a) => [a.key, a.limited]), [['restart', false], ['pool', false], ['busy', false]]);
    assert.deepEqual(out.unknown, []);
    assert.deepEqual(keysOf(out.steps), ['blocked']);
    assert.equal(out.possible.length, 3);
});

test('real findings, quiet servers: a database incident finds nothing inside them, and that is not called an all clear', () => {
    const out = guidanceFor(diagnose(slowDb, quiet(), NOW));
    assert.deepEqual([out.seen, out.unknown], [[], []]);
    assert.equal(out.against.length, 4);
    assert.equal(out.against.some((a) => a.limited), false);
    assert.deepEqual(keysOf(out.steps), [null]);
    assert.match(out.steps[0].text, /^The readings show none of the causes they check inside the two kiosk servers\. That does not mean nothing was wrong/);
});

test('real findings, quiet servers: a CPU incident points at other programs, a memory incident only asks to check them', () => {
    const cpu = guidanceFor(diagnose(cpuSpike, quiet(), NOW));
    assert.deepEqual(cpu.against.map((a) => [a.key, a.limited]), [['cpuShare', false], ['busy', false]]);
    assert.match(cpu.steps[0].text, /so other programs on the server PC used the rest/);
    assert.deepEqual([cpu.possible, cpu.unknown], [[], []]);
    const memory = guidanceFor(diagnose(memorySpike, quiet(), NOW));
    assert.deepEqual(memory.against.map((a) => [a.key, a.limited]), [['heap', true], ['memoryShare', true]]);
    assert.match(memory.steps[0].text, /^In the readings that were kept, the two kiosk servers held only a small part of the PC's memory/);
    assert.match(lastStep(memory).text, /is not ruled out/);
    assert.equal(JSON.stringify(memory).includes('used the rest'), false);
});

test('real findings, no readings kept at all: every cause is not known, with its check, and nothing reads as fine', () => {
    const out = guidanceFor(diagnose(slowDb, { admin: [], kiosk: [] }, NOW));
    assert.deepEqual([out.seen, out.against], [[], []]);
    assert.deepEqual(keysOf(out.unknown), ['restart', 'blocked', 'pool', 'busy', null]);
    for (const u of out.unknown) assert.equal(typeof u.check === 'string' && u.check.length > 20, true);
    assert.equal(out.unknown[4].why.length > 0, true);
    assert.deepEqual(keysOf(out.steps), [null]);
    assert.match(out.steps[0].text, /^The readings cannot say for certain what happened inside the two kiosk servers/);
    // a server whose file could not be read is no different
    const unreadable = guidanceFor(diagnose(slowDb, { admin: null, kiosk: series({ pid: 20 }) }, NOW));
    assert.deepEqual(unreadable.seen, []);
    assert.equal(unreadable.against.every((a) => a.limited), true);
    assert.match(lastStep(unreadable).text, /^The readings cannot say for certain/);
});

test('real findings of a test incident and of a kind that does not use the readings', () => {
    const made = { ...slowDb, fingerprint: 'test:services:database' };
    assert.equal(guidanceFor(diagnose(made, quiet(), NOW), made).state, 'test');
    const disk = { detector: 'disk', kind: 'low', opened_at: OPENED };
    assert.equal(guidanceFor(diagnose(disk, quiet(), NOW), disk).state, 'unused');
});

const ROOT = path.join(__dirname, '..', '..');
// the incident file's own code (frontend/admin/js/maintenanceIncidents.js) without the page: miBind() is left out, and
// the escaper is the page's own, from analysis.js
function incidentFilePage(more = {}) {
    const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', name), 'utf8');
    const page = vm.createContext({ console, ...more });
    vm.runInContext(read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0], page, { filename: 'analysis.js' });
    const source = read('maintenanceIncidents.js').split(/\r?\n/).filter((line) => line.trim() !== 'miBind();').join('\n');
    return vm.runInContext(`${source}\n({ miFileGuidance, miFileReads, miFileServers });`, page, { filename: 'maintenanceIncidents.js' });
}
const shown = (guidance) => incidentFilePage().miFileGuidance({ file: { guidance } });
const count = (html, part) => html.split(part).length - 1;
// what is left of the block once the few tags it may use are taken out: any other tag, a button or a link among them, stays
const withoutItsTags = (html) => html.replace(/<\/?(div|h5|ul|ol|li|span|small|p)( (class|data-v)="[a-z -]*")*>/g, '');
const NOTE = 'This advice follows fixed rules on the findings above. It does not use AI and it starts nothing by itself.';

test('the incident file shows the advice in its four groups, each with its own tag, and the steps as a numbered list', () => {
    const html = shown(guidanceFor(found('requests', { blocked: 'seen', restart: 'not known', pool: 'not seen in the readings kept' })));
    assert.equal(html.startsWith('<div class="mt-srv mt-guide"><h5>What the readings point to</h5><ul class="mt-inv-list mt-srv-list">'), true, html.slice(0, 120));
    assert.equal(html.includes(`<li data-v="seen"><span class="mt-inv-here">Confirmed by the readings</span>A server was blocked and could not answer<small>${FOR}</small></li>`), true);
    assert.equal(count(html, '<li><span class="mt-inv-here">Possible, not confirmed</span>'), 3);
    assert.equal(html.includes('<li><span class="mt-inv-here">Possible, not confirmed</span>The database program (MySQL) was slow or not running by itself.'), true);
    assert.equal(html.includes('<li data-v="not-seen-in-the-readings-kept"><span class="mt-inv-here">Not seen in the readings kept</span>Requests waited for a free database connection</li>'), true);
    assert.equal(html.includes('<li data-v="not-seen"><span class="mt-inv-here">The readings point away</span>A server used a full core&#39;s worth of CPU over a reading</li>'), true);
    assert.equal(html.includes('<li data-v="not-known"><span class="mt-inv-here">Cannot be told</span>The readings cannot say whether a server started or restarted.' +
        '<small>To find out: Check the server log (logs folder) for a start or a restart at that time. The History on the Operating Hours page says when the kiosk stopped and started, and why.</small></li>'), true);
    assert.equal(html.includes('</ul><h5 class="mt-gap">What you can do</h5><ol class="mt-inv-list"><li>A server stopped answering for a moment.'), true);
    assert.equal(count(html, '<ol'), 1);
    assert.equal(html.endsWith(`</ol><p class="mt-soft mt-inv-note">${NOTE} Confirmed means the readings show it in these minutes. It does not prove it caused the incident.</p></div>`), true, html.slice(-200));
    // confirmed first, then possible, then what the readings point away from, then what cannot be told, then the steps
    const places = ['Confirmed by the readings', 'Possible, not confirmed', 'Not seen in the readings kept', 'The readings point away', 'Cannot be told', 'What you can do'].map((part) => html.indexOf(part));
    assert.deepEqual(places, [...places].sort((a, b) => a - b));
    assert.equal(places.includes(-1), false);
});

test('the incident file leaves out a group that has nothing, and only speaks of "confirmed" when something is', () => {
    const cpu = shown(guidanceFor(found('cpu')));
    for (const tag of ['Confirmed by the readings', 'Possible, not confirmed', 'Cannot be told', 'Not seen in the readings kept', 'Confirmed means']) assert.equal(cpu.includes(tag), false, tag);
    assert.equal(count(cpu, '<span class="mt-inv-here">The readings point away</span>'), 2);
    assert.equal(count(cpu.slice(cpu.indexOf('<ol')), '<li>'), 2);
    assert.equal(cpu.endsWith(`<p class="mt-soft mt-inv-note">${NOTE}</p></div>`), true);
    // readings against a cause that others showed get their own tag
    const mixed = shown(guidanceFor(found('requests', {}, { causes: GROUPS.requests.map((key) => (key === 'blocked' ? cause(key, 'seen', { against: [AGAINST] }) : cause(key, 'not seen'))) })));
    assert.equal(mixed.includes('<li data-v="not-seen-in-the-readings-kept"><span class="mt-inv-here">Some readings point away</span>A server was blocked and could not answer</li>'), true);
    // steps alone, or groups alone, still make a block
    assert.equal(shown({ steps: [{ key: null, text: 'Check the server log.' }] }),
        `<div class="mt-srv mt-guide"><h5>What the readings point to</h5><h5 class="mt-gap">What you can do</h5><ol class="mt-inv-list"><li>Check the server log.</li></ol><p class="mt-soft mt-inv-note">${NOTE}</p></div>`);
    assert.equal(shown({ possible: [{ text: 'Another program.' }] }),
        `<div class="mt-srv mt-guide"><h5>What the readings point to</h5><ul class="mt-inv-list mt-srv-list"><li><span class="mt-inv-here">Possible, not confirmed</span>Another program.</li></ul><p class="mt-soft mt-inv-note">${NOTE}</p></div>`);
});

test('the incident file adds no line under an item that has none: no check, no sentences', () => {
    const line = (v, tag, text) => `<li data-v="${v}"><span class="mt-inv-here">${tag}</span>${text}</li>`;
    // something that cannot be told with no check, or an empty one, gets no "Check:" line
    const told = shown({ unknown: [{ key: null, text: 'One thing.' }, { key: null, text: 'Another thing.', check: '' }, { key: null, text: 'A third thing.', check: null }] });
    assert.equal(told.includes(line('not-known', 'Cannot be told', 'One thing.') + line('not-known', 'Cannot be told', 'Another thing.') + line('not-known', 'Cannot be told', 'A third thing.')), true, told);
    assert.equal(told.includes('Check'), false);
    assert.equal(told.includes('undefined') || told.includes('null'), false);
    // a confirmed cause whose sentences are missing, or are not a list, still shows its name
    const bare = shown({ seen: [{ key: 'blocked', title: 'A server was blocked' }, { key: 'pool', title: 'Requests waited', evidence: 'at noon' }, { key: 'heap', title: 'Close to its limit', evidence: null }] });
    assert.equal(bare.includes(line('seen', 'Confirmed by the readings', 'A server was blocked') + line('seen', 'Confirmed by the readings', 'Requests waited') + line('seen', 'Confirmed by the readings', 'Close to its limit')), true, bare);
    assert.equal(bare.includes('<small>'), false);
});

test('the incident file shows no advice block for a test incident, a kind that does not use the readings, or a file that did not load', () => {
    const { miFileGuidance } = incidentFilePage();
    const real = guidanceFor(found('requests', { blocked: 'seen' }));
    assert.equal(miFileGuidance({ file: { guidance: real } }).includes('What the readings point to'), true);
    assert.equal(miFileGuidance({ file: { guidance: guidanceFor({ used: false, test: true }) } }), '');
    assert.equal(miFileGuidance({ file: { guidance: guidanceFor({ used: false }) } }), '');
    assert.equal(miFileGuidance({ error: true, file: { guidance: real } }), '');
    assert.equal(miFileGuidance({}), '');
    assert.equal(miFileGuidance({ file: {} }), '');
    for (const guidance of [null, undefined, '', 'text', 7, true, {}, [], { seen: 'yes', steps: 'restart' }, { seen: [null, 7, 'x'], steps: [null, { text: '' }, { key: 'blocked' }] }]) {
        assert.equal(miFileGuidance({ file: { guidance } }), '', JSON.stringify(guidance));
    }
});

test('readings that could not be read: the incident file says so once, with the check as the one step', () => {
    const html = shown(guidanceFor(null));
    assert.equal(count(html, '<li'), 2);
    assert.equal(html.includes('<li data-v="not-known"><span class="mt-inv-here">Cannot be told</span>The readings from inside the servers could not be read, so they say nothing about what caused this incident. ' +
        'That is not a sign that nothing was wrong.</li>'), true);
    assert.equal(html.includes('<ol class="mt-inv-list"><li>Open this incident file again in a few minutes.'), true);
    // the check is the step, so it is not printed a second time under the line
    assert.equal(html.includes('To find out: ') || html.includes('<small>'), false);
    assert.equal(count(html, 'Open this incident file again in a few minutes.'), 1);
});

test('the advice block is only text to read: no button, link or other tag, even when the text holds some', () => {
    const hostile = {
        seen: [{ key: 'blocked', title: '<img src=x onerror=alert(1)>', evidence: ['<script>alert(1)</script>', '"quoted" & \'single\''] }],
        possible: [{ text: '<b>bold</b>' }],
        against: [{ key: 'pool', title: '<a href="/api/admin/maintenance/fix">Run the fix</a>', limited: true }, { key: 'busy', title: '<i>x</i>', mixed: true }, { key: 'restart', title: '<u>x</u>' }],
        unknown: [{ key: null, text: '<button onclick="run()">Restart</button>', check: '<input type="submit">' }],
        steps: [{ key: null, text: '<button data-fix="start-kiosk">Approve and start</button>' }]
    };
    const html = shown(hostile);
    assert.equal(/[<>]/.test(withoutItsTags(html)), false, withoutItsTags(html));
    assert.equal(html.includes('&lt;button data-fix=&quot;start-kiosk&quot;&gt;Approve and start&lt;/button&gt;'), true);
    assert.equal(html.includes('&quot;quoted&quot; &amp; &#39;single&#39;'), true);
    assert.equal(count(html, '<small>'), 3);
    // the check itself can fail: a real button in the block is found
    assert.equal(/[<>]/.test(withoutItsTags(html.replace('</ol>', '</ol><button>Run</button>'))), true);
    // and every answer the server can give is shown without one
    for (const out of everyAnswer()) {
        const block = shown(out);
        assert.equal(/[<>]/.test(withoutItsTags(block)), false, block);
        assert.equal(/<(button|a|input|form|select|textarea)\b|onclick|href=/i.test(block), false, block);
    }
});

test('the advice block sits right under the findings from inside the servers, in the readings part of the incident file', () => {
    // the findings above the block print clock times, which another page script words: a fixed word stands in for it here
    const page = incidentFilePage({ maintenanceVerdict: { when: () => 'then' } });
    const servers = found('requests', { blocked: 'seen' });
    const extra = { file: { reading: null, servers, guidance: guidanceFor(servers) } };
    const html = page.miFileReads(extra, { events: [] });
    const [findings, advice] = [page.miFileServers(extra), page.miFileGuidance(extra)];
    assert.equal(findings.includes('A server was blocked and could not answer'), true, findings);
    assert.equal(advice.startsWith('<div class="mt-srv mt-guide"><h5>What the readings point to</h5>'), true, advice.slice(0, 80));
    // the findings come first and the advice follows them with nothing in between, inside the readings part
    assert.equal(html.includes(findings + advice), true);
    assert.equal(html.startsWith('<section') && html.endsWith('</section>'), true);
    assert.equal(count(html, '<section'), 1);
    assert.equal(count(html, 'What the readings point to'), 1);
    // a test incident keeps what the findings say about it and gets no advice block
    const drill = { file: { reading: null, servers: { used: false, test: true }, guidance: guidanceFor({ used: false, test: true }) } };
    const made = page.miFileReads(drill, { events: [] });
    assert.equal(page.miFileServers(drill).includes('test incident'), true);
    assert.equal(made.includes(page.miFileServers(drill)), true);
    assert.equal(made.includes('mt-guide'), false);
});

test('the incident file route adds the advice from the findings it has just read, before it answers', () => {
    const source = fs.readFileSync(path.join(ROOT, 'backend', 'features', 'maintenance', 'routes.js'), 'utf8');
    const from = source.indexOf("router.get('/incident-file/:id'");
    const route = source.slice(from, source.indexOf('router.', from + 10));
    const [read, add, answer] = ['serverDiagnosis.forIncident(', 'file.guidance = staffGuidance.guidanceFor(file.servers, incident);', 'res.json({ success: true, file })'].map((part) => route.indexOf(part));
    assert.equal(from > 0 && read > 0, true);
    assert.equal(add > read && answer > add, true, JSON.stringify([read, add, answer]));
});
// <Jun Kai end>
