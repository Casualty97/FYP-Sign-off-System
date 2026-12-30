// Owner: Role 3, Jun Kai.
// Unit tests for the "Database not reachable" panel of the Maintenance page (frontend/admin/js/maintenanceLocal.js), for
// the part of maintenance.js that asks its route, and for the places of the page that must not say "none" about a list
// that could not be read. The page scripts run here as they are, with stand-ins for the page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const read = (name) => fs.readFileSync(path.join(ADMIN, 'js', name), 'utf8');
const ml = vm.runInThisContext(`${read('maintenanceLocal.js')}\nmaintenanceLocal;`, { filename: 'maintenanceLocal.js' });
// the page's own escape helper, cut out of its file (analysis.js) so the tests use the real one
const escapeHtml = vm.runInThisContext(`(${/function escapeHtml\(text\) \{[\s\S]*?\n\}/.exec(read('analysis.js'))[0]})`);

const AT = '2026-12-05T06:00:00.000Z';
const before = (ms) => new Date(Date.parse(AT) - ms).toISOString();
const MIN = 60000;
const server = (more) => Object.assign({ key: 'admin', name: 'Admin server', state: 'read', at: before(20000), ageMs: 20000, late: false, spanMs: 30000,
    cpu: 12.4, memoryMb: 180.2, loopP99Ms: 20, loopMaxMs: 45, poolWaits: 0 }, more);
const NAMES = ['Incidents: the list, their history and their files', 'Sign offs and the recent feedback'];
// an answer of GET /api/admin/maintenance/local while the database refuses the connection
function down({ database, live, preserved = null, servers } = {}) {
    return {
        at: AT,
        live: Object.assign({
            everyMs: 30000, windowMs: 30 * MIN,
            servers: servers || [server(), server({ key: 'kiosk', name: 'Kiosk server', cpu: 3, memoryMb: 90, loopMaxMs: 12, poolWaits: 3 })],
            path: { state: 'down', note: null, checking: false, checkedAt: before(2 * MIN),
                steps: [{ key: 'start', label: 'Start screen', state: 'ok' }, { key: 'db', label: 'Database', state: 'down' }, { key: 'questions', label: 'Questions', state: 'skipped' }] },
            kiosk: { answers: true, open: true, checkedAt: before(4 * MIN), stale: false }
        }, live),
        database: Object.assign({ answers: false, reason: 'ECONNREFUSED', ms: 4, checkedAt: before(1000), waitMs: 1500, lastAnsweredAt: before(5 * MIN), lastAnsweredFrom: 'path' }, database),
        unavailable: NAMES.map((name, i) => ({ key: 'k' + i, name })),
        preserved
    };
}
const up = () => down({ database: { answers: true, reason: null } });
const part = (local, key, opts) => ml.view(local, opts).parts.find((p) => p.key === key);
const nowLines = (local, opts) => part(local, 'now', opts).lines;

test('the panel shows only while the route says that the database is not answering', () => {
    for (const local of [null, undefined, 'down', [], {}, { database: null }, { database: {} }, { database: { answers: null } }, { database: { answers: 0 } }, up()]) {
        assert.equal(ml.shows(local), false);
        assert.equal(ml.view(local), null);
        assert.equal(ml.html(ml.view(local), escapeHtml), '');
    }
    assert.equal(ml.shows(down()), true);
    assert.equal(ml.view(down()).title, 'Database not reachable');
    assert.equal(ml.TITLE, 'Database not reachable');
});

test('the route is asked only while a sign of a database fault is on the page', () => {
    const fine = () => ({ week: { runs: 3 }, line: [], disk: {}, outlook: {}, lastRun: { steps: [{ key: 'db', state: 'ok' }, { key: 'questions', state: 'ok' }] } });
    // an answer under 500 (a limit, a missing page) says nothing about the database, and neither does a message alone
    for (const calm of [undefined, null, {}, { overview: fine() }, { local: up(), overview: fine() }, { overview: null }, { overviewWaitMs: 4000 }, { overviewWaitMs: 0 },
        { incidentsStatus: null }, { incidentsStatus: 429 }, { incidentsStatus: 404 }, { incidentsStatus: 499 }, { incidentsStatus: '500' }, { incidentsError: 'Could not list the incidents' },
        { overviewFailed: true, failStatus: 429 }, { overviewFailed: true, failStatus: 403 }, { mode: 'gone' }]) assert.equal(ml.hint(calm), false, JSON.stringify(calm));
    assert.equal(ml.hint({ local: down(), overview: fine() }), true, 'the last answer says the database is not answering');
    for (const incidentsStatus of [500, 503]) assert.equal(ml.hint({ incidentsStatus, overview: fine() }), true, 'the list of incidents could not be read');
    for (const mode of ['down', 'mixed', 'partial', 'back']) assert.equal(ml.hint({ mode, local: up(), overview: fine() }), true, 'the panel is up: ' + mode);
    assert.equal(ml.hint({ overviewFailed: true }), true, 'the overview request failed');
    for (const failStatus of [null, 500, 502]) assert.equal(ml.hint({ overviewFailed: true, failStatus }), true, 'the overview request failed with ' + failStatus);
    assert.equal(ml.hint({ overviewWaitMs: 4001, overview: fine() }), true, 'the overview request has been waiting');
    assert.equal(ml.SLOW_OVERVIEW_MS, 4000);
    // the overview sends null for the parts it reads from the database when those reads failed
    assert.equal(ml.hint({ overview: Object.assign(fine(), { week: null, line: null }) }), true);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { week: null }) }), true, 'the 7 day record could not be read');
    assert.equal(ml.hint({ overview: Object.assign(fine(), { line: null }) }), true, 'the timeline could not be read');
    for (const part of ['week', 'line']) assert.equal(ml.hint({ overview: Object.assign(fine(), { [part]: undefined }) }), false, 'a part that is left out is no read that failed: ' + part);
    // the last path check saw the database fail
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: { steps: [{ key: 'db', state: 'down' }] } }) }), true);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: { steps: [{ key: 'db', state: 'warn' }, { key: 'questions', state: 'down' }, null] } }) }), false);
    assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun: null }) }), false);
    // a last run with no list of steps is no sign
    for (const lastRun of [{}, { steps: 'db' }, { steps: null }]) assert.equal(ml.hint({ overview: Object.assign(fine(), { lastRun }) }), false, JSON.stringify(lastRun));
});

test('how often the route is asked: every 9 s while the database is not answering or was not asked yet, every 30 s once it answers', () => {
    assert.deepEqual([ml.ASK_EVERY_MS, ml.ASK_CALM_MS], [9000, 30000]);
    for (const local of [null, down(), { database: { answers: null } }, {}, { database: null }, { database: 'up' }]) {
        assert.equal(ml.due(local, 8999), false);
        assert.equal(ml.due(local, 9000), true);
    }
    assert.equal(ml.due(up(), 9000), false);
    assert.equal(ml.due(up(), 29999), false);
    assert.equal(ml.due(up(), 30000), true);
    // a time that cannot be worked out never blocks the question
    assert.equal(ml.due(down(), NaN), true);
    assert.equal(ml.due(down(), Infinity), true, 'a page that never asked asks at once');
});

test('a question asked at once waits only the time the route reuses its answer', () => {
    assert.deepEqual(ml.waits, { every: 9000, calm: 30000, again: null });
    assert.equal(ml.againMs(down()), 3000, 'an answer with no reuse time');
    assert.equal(ml.againMs(down({ database: { reuseMs: 5000 } })), 5000);
    // a reuse time that is odd is kept within 1 s and 60 s
    assert.equal(ml.againMs(down({ database: { reuseMs: 0 } })), 1000);
    assert.equal(ml.againMs(down({ database: { reuseMs: 3600000 } })), 60000);
    for (const local of [null, {}, { database: null }, down({ database: { reuseMs: '3000' } })]) assert.equal(ml.againMs(local), 3000);
    assert.equal(ml.due(down(), 2999, true), false);
    assert.equal(ml.due(down(), 3000, true), true);
    assert.equal(ml.due(up(), 3000, true), true, 'a quick question does not wait the calm 30 s');
    try {
        ml.waits.again = 20;
        assert.equal(ml.againMs(down()), 20);
        assert.equal(ml.due(down(), 20, true), true);
    } finally {
        ml.waits.again = null;
    }
});

// one answer of the route at question time n s after AT: ok says whether the database answered
const reply = (ok, n, database) => {
    const local = ok ? down({ database: Object.assign({ answers: true, reason: null }, database) }) : down({ database });
    local.database.checkedAt = new Date(Date.parse(AT) + n * 1000).toISOString();
    local.at = new Date(Date.parse(AT) + n * 1000 + 500).toISOString();
    return local;
};
// the votes of a row of answers, one every 9 s on the page's steady clock, the first at 100 s
const row = (oks) => oks.reduce((votes, ok, i) => ml.vote(votes, reply(ok, i * 9), 100000 + i * 9000), []);
const CLEAN = { overview: { week: {}, line: [] }, overviewFailed: false };
// the state after each answer of a row, with the signs that the page holds
function walk(oks, signs = CLEAN) {
    let mode = null, votes = [];
    return oks.map((ok, i) => {
        votes = ml.vote(votes, reply(ok, i * 9), 100000 + i * 9000);
        mode = ml.judge(mode, votes, Object.assign({ now: 100000 + i * 9000 }, signs));
        return mode;
    });
}

test('an answer is one vote: an answer handed out again, or one with no result or no time, is no second vote', () => {
    const one = ml.vote([], reply(false, 0), 1000);
    assert.deepEqual(one, [{ at: Date.parse(AT), seen: 1000, ok: false }]);
    // the route hands out its last answer again for about 3 s: the same question time is not a second vote
    assert.deepEqual(ml.vote(one, reply(false, 0), 4000), one);
    assert.equal(ml.vote(one, reply(false, 3), 4000).length, 2);
    for (const odd of [null, {}, { database: null }, { database: { answers: null, checkedAt: AT } }, { database: { answers: 'false', checkedAt: AT } }, { database: { answers: false, checkedAt: 'x' } }, { database: { answers: false } }]) {
        assert.deepEqual(ml.vote(one, odd, 4000), one, JSON.stringify(odd));
    }
    for (const seen of [undefined, null, NaN, '4000']) assert.deepEqual(ml.vote(one, reply(false, 3), seen), one);
    // only the last 4, and only those of the past 5 minutes
    assert.deepEqual(row([true, false, true, false, true, false]).map((v) => v.ok), [true, false, true, false]);
    assert.deepEqual([ml.VOTES_KEPT, ml.VOTES_FOR_MS], [4, 300000]);
    const late = ml.vote(one, reply(true, 400), 1000 + 300001);
    assert.deepEqual(late.map((v) => v.ok), [true]);
    // a damaged list is read again from its votes that can be read
    assert.deepEqual(ml.vote([null, { ok: 'yes', at: 1, seen: 1 }, { ok: true, at: 5, seen: 2 }], reply(false, 0), 3).map((v) => v.ok), [true, false]);
});

test('the panel shows fast: 2 failed answers show it, and 1 does only with a second sign that the database does not work', () => {
    assert.deepEqual(walk([false]), [null]);
    assert.deepEqual(walk([false, false]), [null, 'down']);
    // a failed overview request or a server error of the incident list is the second vote
    assert.deepEqual(walk([false], { overviewFailed: true, failStatus: 500 }), ['down']);
    assert.deepEqual(walk([false], { overviewFailed: true, failStatus: null }), ['down'], 'an overview request with no answer at all');
    assert.deepEqual(walk([false], Object.assign({ incidentsStatus: 500 }, CLEAN)), ['down']);
    for (const signs of [{ overviewFailed: true, failStatus: 429 }, Object.assign({ incidentsStatus: 429 }, CLEAN), Object.assign({ incidentsStatus: 404 }, CLEAN)]) {
        assert.deepEqual(walk([false], signs), [null], JSON.stringify(signs));
    }
    // the same answer handed out again is no second vote
    let votes = ml.vote([], reply(false, 0), 1000);
    votes = ml.vote(votes, reply(false, 0), 4000);
    assert.equal(ml.judge(null, votes, Object.assign({ now: 4000 }, CLEAN)), null);
});

test('one blip never shows the panel, and answers that disagree keep it up with words that say the database comes and goes', () => {
    assert.deepEqual(walk([true, true, false, true, true]), [null, null, null, null, null]);
    assert.deepEqual(walk([false, true, false]), [null, null, 'mixed']);
    assert.deepEqual(walk([false, false, true]), [null, 'down', 'mixed']);
    assert.deepEqual(walk([false, false, true, false]), [null, 'down', 'mixed', 'mixed']);
    assert.deepEqual(walk([false, false, true, false, false]), [null, 'down', 'mixed', 'mixed', 'down']);
    // a single failed answer while the panel says the database answers again
    assert.equal(ml.judge('back', row([false, false, true, true, false]), Object.assign({ now: 136000 }, CLEAN)), 'mixed');
});

test('the panel hides slow: 2 passed answers in a row and then an overview asked after them that read every part', () => {
    const votes = row([false, false, true, true]);
    const after = 100000 + 3 * 9000;
    const at = (overviewFrom, more) => ml.judge('mixed', votes, Object.assign({ now: after, overviewFrom }, CLEAN, more));
    assert.equal(at(null), 'back', 'no overview yet');
    assert.equal(at(after - 1), 'back', 'an overview asked before the second passed answer');
    assert.equal(at(after), null);
    assert.equal(at(after + 5000), null);
    // an overview asked after the answers that still could not read a part
    assert.equal(at(after, { overview: { week: null, line: [] } }), 'partial');
    assert.equal(at(after, { overviewFailed: true, failStatus: 500 }), 'partial');
    assert.equal(at(after, { overview: null }), 'back', 'an overview with nothing in it');
    // parts that could not be read before the answers do not count yet
    assert.equal(at(after - 1, { overview: { week: null, line: null } }), 'back');
    // one passed answer is never enough
    assert.equal(ml.judge('down', row([false, false, true]), Object.assign({ now: after, overviewFrom: after + 9000 }, CLEAN)), 'mixed');
    // the panel stays while no answer counts, even when the votes are older than 5 minutes
    assert.equal(ml.judge('down', row([false, false]), Object.assign({ now: 100000 + 9000 + 300001 }, CLEAN)), 'down');
});

test('a failed answer older than 5 minutes is no vote, so a new sign alone does not show the panel', () => {
    const broke = { overviewFailed: true, failStatus: 500 };
    assert.equal(ml.judge(null, row([false]), Object.assign({ now: 100000 + 300000 }, broke)), 'down', 'a failed answer of exactly 5 minutes ago still counts');
    assert.equal(ml.judge(null, row([false]), Object.assign({ now: 100000 + 300001 }, broke)), null);
    assert.equal(ml.judge(null, row([false, false]), Object.assign({ now: 100000 + 9000 + 300001 }, CLEAN)), null, 'two failed answers that are both too old');
});

test('a database that answers a short check while the page could not read its parts keeps a panel that names those parts', () => {
    const week = { overview: { week: null, line: [] }, overviewFailed: false };
    assert.deepEqual(walk([true], week), ['partial']);
    assert.deepEqual(walk([true, true], { overview: { week: null, line: null }, overviewFailed: false }), ['partial', 'partial']);
    assert.deepEqual(walk([true], Object.assign({ incidentsStatus: 500 }, CLEAN)), ['partial']);
    assert.deepEqual(walk([true], Object.assign({ incidentsStatus: 429 }, CLEAN)), [null]);
    assert.deepEqual(ml.unread(week), ['the 7 day record']);
    assert.deepEqual(ml.unread({ overview: { line: null }, incidentsStatus: 502 }), ['the 7 day record', 'the timeline of the past 7 days', 'the incident list']);
    assert.deepEqual(ml.unread({ overviewFailed: true, failStatus: 500, overview: { week: null } }), ['the Maintenance overview'], 'a failed request is not read for its parts');
    for (const s of [undefined, null, {}, CLEAN, { overviewFailed: true, failStatus: 429 }, { overview: null }]) assert.deepEqual(ml.unread(s), [], JSON.stringify(s));
    // the parts read again: a panel that never had a failed answer ends with them
    let mode = ml.judge(null, row([true]), Object.assign({ now: 100000 }, week));
    mode = ml.judge(mode, row([true]), Object.assign({ now: 100000 }, CLEAN));
    assert.equal(mode, null);
});

test('the state of the panel is the same however often it is worked out', () => {
    const rows = [[false], [false, false], [false, true], [false, true, false], [false, false, true], [false, false, true, true], [true], [true, true, false], [true, false, true, true]];
    const signs = [CLEAN, { overviewFailed: true, failStatus: 500 }, { overview: { week: null, line: [] } }, Object.assign({ incidentsStatus: 500 }, CLEAN), Object.assign({ overviewFrom: 200000 }, CLEAN), {}];
    for (const oks of rows) for (const s of signs) for (const mode of [null, 'down', 'mixed', 'partial', 'back']) {
        const votes = row(oks), x = Object.assign({ now: 100000 + 9000 * oks.length }, s);
        const once = ml.judge(mode, votes, x);
        assert.equal(ml.judge(once, votes, x), once, JSON.stringify([oks, s, mode]));
    }
    // an odd state or odd votes are no state
    assert.equal(ml.judge('gone', [], {}), null);
    for (const votes of [undefined, null, 'votes', [null, {}]]) assert.equal(ml.judge('down', votes, CLEAN), 'down');
});

test('the next question goes out at once only when a new answer disagrees', () => {
    assert.equal(ml.soon(null, row([true])), false);
    assert.equal(ml.soon(null, row([false])), true);
    assert.equal(ml.soon('down', row([false])), false);
    assert.equal(ml.soon('down', row([true])), true);
    for (const mode of ['partial', 'back']) assert.equal(ml.soon(mode, row([true])), false);
    assert.equal(ml.soon('down', row([false, true])), true);
    assert.equal(ml.soon('mixed', row([true, false])), true);
    assert.equal(ml.soon('down', row([false, false])), false);
    assert.equal(ml.soon('back', row([false, true, true])), false);
    for (const votes of [[], null, undefined]) assert.equal(ml.soon('down', votes), false);
});

test('the band never says all working while the database is not answering, and an open fault keeps its own sentence', () => {
    const ok = { s: 'ok', base: 'ok', pill: 'Ready', icon: 'check', text: 'Visitors can sign off.', sub: 'Checked 2 min ago.' };
    const said = { text: 'The sign off checks pass again.', sub: 'Fixed by itself.', pill: '' };
    assert.deepEqual(ml.band(ok, said, down()), { s: 'warn', icon: 'alert', pill: 'Needs a look', dot: 'Database not reachable', text: 'Visitors may not be able to sign off: the database is not reachable.', lead: 'The last visitor path check passed.' });
    // a check that is running keeps the state of the run before it
    assert.equal(ml.band({ s: 'checking', base: 'ok' }, said, down()).lead, 'The last visitor path check passed.');
    // the amber pill of an open incident of another kind stays
    assert.equal(ml.band(ok, { text: ok.text, sub: '', pill: 'Fault open' }, down()).pill, 'Fault open');
    // any other state keeps its own headline as the small line
    const closed = ml.band({ s: 'meant', base: 'meant' }, { text: 'The kiosk is closed now.', sub: '' }, down());
    assert.deepEqual([closed.text, closed.lead], ['The database is not reachable.', 'The kiosk is closed now.']);
    // a sentence that says visitors can sign off is not repeated under one that says they may not
    assert.equal(ml.band({ s: 'warn', base: 'warn' }, { text: 'Visitors can sign off, but the wall is not loading.' }, down()).lead, 'The last visitor path check passed.');
    assert.equal(ml.band({ s: 'warn', base: 'warn' }, { text: 'The certificate failed the check.' }, down()).lead, 'The certificate failed the check.');
    // the last check said that the database comes and goes: that is not told twice, also not with the words of a closed kiosk
    for (const when of ['', ' when the kiosk opens']) assert.equal(ml.band({ s: 'warn', base: 'warn' }, { text: `Visitors may not be able to sign off${when}: the database comes and goes.` }, down()).lead, 'The last visitor path check got an answer from the database.');
    assert.equal(ml.band({ s: 'off' }, {}, down()).lead, '');
    for (const v of [{ s: 'fault', base: 'fault' }, { s: 'checking', base: 'fault' }, { s: 'fault' }, { s: 'fixing', base: 'fixing' }, { s: 'fault', base: 'fixing' }]) assert.equal(ml.band(v, said, down()), null);
    // a kiosk server that is back up is good news, and a database that does not work is not
    const back = ml.band({ s: 'fixing', base: 'fixing', back: true }, { text: 'Visitors can sign off, and the kiosk server is back up.', sub: '' }, down());
    assert.deepEqual([back.s, back.dot, back.lead], ['warn', 'Database not reachable', 'The last visitor path check passed. The kiosk server is back up.']);
    for (const local of [null, up(), {}]) assert.equal(ml.band(ok, said, local), null);
    assert.equal(ml.band(null, said, down()), null);
    assert.equal(ml.band(ok, null, down()), null);
});

test('the Database box of the map is not left green while the database is not answering', () => {
    const box = (s, line) => ({ database: { s, line, title: 'old' }, admin: { s: 'ok', line: 'Answering', title: '' } });
    for (const s of ['ok', 'idle']) {
        const nodes = box(s, 'Saving works');
        ml.tone(nodes, down());
        assert.deepEqual(nodes.database, { s: 'warn', line: 'Not reachable', title: 'The database did not answer the last time the admin server asked it' });
        assert.deepEqual(nodes.admin, { s: 'ok', line: 'Answering', title: '' });
    }
    // a box that already shows a fault or an open incident keeps its own words
    for (const s of ['fail', 'warn']) {
        const nodes = box(s, 'Fault open');
        ml.tone(nodes, down());
        assert.deepEqual(nodes.database, { s, line: 'Fault open', title: 'old' });
    }
    for (const local of [null, up(), {}]) {
        const nodes = box('ok', 'Saving works');
        ml.tone(nodes, local);
        assert.deepEqual(nodes.database, { s: 'ok', line: 'Saving works', title: 'old' });
    }
    for (const nodes of [null, {}, { database: null }]) assert.doesNotThrow(() => ml.tone(nodes, down()));
});

test('why the database is not answering is said in fixed words, with a plain error code and never an error text', () => {
    const lead = (database) => ml.view(down({ database })).lead;
    assert.deepEqual(lead({}), ['The database refused the connection. Checked just now.', 'It was last seen answering 5 min ago, by the visitor path check.']);
    assert.equal(lead({ reason: 'no-answer-in-time' })[0], 'The database did not answer within 1.5 seconds. Checked just now.');
    assert.equal(lead({ reason: 'no-answer-in-time', waitMs: 1000 })[0], 'The database did not answer within 1 second. Checked just now.');
    for (const waitMs of [null, 0, -5, '1500']) assert.equal(lead({ reason: 'no-answer-in-time', waitMs })[0], 'The database did not answer within the short wait. Checked just now.');
    assert.equal(lead({ reason: 'ETIMEDOUT' })[0], 'The connection to the database timed out. Checked just now.');
    assert.equal(lead({ reason: 'ER_ACCESS_DENIED_ERROR' })[0], 'The database answered with an error (ER_ACCESS_DENIED_ERROR). Checked just now.');
    assert.equal(lead({ reason: 'PROTOCOL_CONNECTION_LOST' })[0], 'The connection to the database failed (PROTOCOL_CONNECTION_LOST). Checked just now.');
    for (const reason of ['error', null, undefined, 7, 'connect ECONNREFUSED 127.0.0.1:3306', 'ER_<b>', 'Access denied for user \'x\'@\'localhost\'', 'E'.repeat(41)]) {
        assert.equal(lead({ reason })[0], 'The connection to the database failed. Checked just now.');
    }
    assert.equal(lead({ checkedAt: null })[0], 'The database refused the connection.');
    assert.equal(lead({ lastAnsweredFrom: 'health' })[1], 'It was last seen answering 5 min ago, by a System Health check.');
    assert.equal(lead({ lastAnsweredFrom: 'ping' })[1], 'It was last seen answering 5 min ago, by this page\'s own check.');
    assert.equal(lead({ lastAnsweredFrom: '<b>' })[1], 'It was last seen answering 5 min ago.');
    for (const lastAnsweredAt of [null, '', 'soon', 5]) assert.equal(lead({ lastAnsweredAt })[1], 'It has not been seen answering since the admin server started.');
});

test('a database that answers with an error is not called not reachable: every heading follows the kind of fault', () => {
    const ok = { s: 'ok', base: 'ok', pill: 'Ready', text: 'Visitors can sign off.' };
    const said = (local) => {
        const panel = ml.view(local), band = ml.band(ok, { text: '' }, local), nodes = { database: { s: 'ok', line: 'Saving works', title: '' } };
        ml.tone(nodes, local);
        return [panel.title, band.dot, band.text, nodes.database.line, nodes.database.title, panel.parts[2].head, panel.changes[0]];
    };
    const MAY = 'Changes that are saved in the database may not work now: acknowledging, resolving or marking an incident, asking for advice, approving a fix and raising a test incident can fail with an error, or wait without an answer while the database hangs.';
    const ERROR = ['Database answers with an error', 'Database answers with an error', 'Visitors may not be able to sign off: the database answers with an error.', 'Answers with an error',
        'The database answered the last question of the admin server with an error', 'May not be readable while the database answers with an error', MAY];
    const AWAY = ['Database not reachable', 'Database not reachable', 'Visitors may not be able to sign off: the database is not reachable.', 'Not reachable',
        'The database did not answer the last time the admin server asked it', 'Cannot be read until the database is back',
        'Changes that are saved in the database cannot be made now: acknowledging, resolving or marking an incident, asking for advice, approving a fix and raising a test incident fail with an error, or wait without an answer while the database hangs.'];
    // the kind the route sends comes first; an answer with no kind is read from its plain error code
    assert.deepEqual(said(down({ database: { reason: 'ER_ACCESS_DENIED_ERROR', kind: 'error' } })), ERROR);
    assert.deepEqual(said(down({ database: { reason: 'ER_BAD_DB_ERROR' } })), ERROR);
    assert.deepEqual(said(down({ database: { reason: 'ECONNREFUSED', kind: 'error' } })), ERROR);
    for (const database of [{}, { reason: 'no-answer-in-time', kind: 'unreachable' }, { reason: 'ETIMEDOUT' }, { reason: 'ER_ACCESS_DENIED_ERROR', kind: 'unreachable' }, { reason: null, kind: 'odd' }]) {
        assert.deepEqual(said(down({ database })), AWAY, JSON.stringify(database));
    }
    assert.deepEqual(part(down({ database: { kind: 'error' } }), 'unread').list, NAMES);
    assert.deepEqual(part(Object.assign(down({ database: { kind: 'error' } }), { unavailable: [] }), 'unread').list, ['What is saved in the database may not be readable.']);
});

test('the error text of the database, which can hold a login name, never reaches the panel, the band or the map', () => {
    const login = 'kiosk_login_7781';
    const database = { reason: 'ER_ACCESS_DENIED_ERROR', kind: 'error', message: 'Access denied for user \'' + login + '\'@\'localhost\'', sqlMessage: 'Access denied for user \'' + login + '\'@\'localhost\'', code: login };
    for (const mode of [undefined, 'down', 'mixed']) {
        const local = down({ database }), nodes = { database: { s: 'ok', line: '', title: '' } };
        ml.tone(nodes, local, mode);
        const out = [ml.html(ml.view(local, { mode }), escapeHtml), JSON.stringify(ml.band({ s: 'ok', base: 'ok' }, { text: '' }, local, mode)), JSON.stringify(nodes)].join(' ');
        assert.ok(out.includes('Database'), 'the check looks at the real words');
        assert.doesNotMatch(out, new RegExp(login + '|Access denied|localhost'));
    }
});

test('a database that comes and goes, parts that could not be read and a database that answers again each have their own words', () => {
    const mixed = ml.view(down(), { mode: 'mixed' });
    assert.equal(mixed.title, 'Database comes and goes');
    assert.deepEqual(mixed.lead.slice(0, 2), ['The database comes and goes: some of its last checks answered and some did not.', 'The database refused the connection. Checked just now.']);
    assert.equal(mixed.parts[2].head, 'May not be readable while the database comes and goes');
    assert.match(mixed.changes[0], /^Changes that are saved in the database may not work now: /);
    assert.deepEqual(ml.view(up(), { mode: 'mixed' }).lead, ['The database comes and goes: some of its last checks answered and some did not.', 'It answered the last check. Checked just now.']);
    const partial = ml.view(up(), { mode: 'partial', unread: ['the 7 day record', 'the timeline of the past 7 days', 'the incident list'] });
    assert.deepEqual(partial, { title: 'Parts of the page could not be read', lead: ['The database answered a short check, but the page could not read the 7 day record, the timeline of the past 7 days and the incident list.'], old: '', parts: [], changes: [] });
    for (const unread of [undefined, [], [null, '']]) assert.deepEqual(ml.view(up(), { mode: 'partial', unread }).lead, ['The database answered a short check, but the page could not read some of its parts.']);
    assert.deepEqual(ml.view(up(), { mode: 'back' }).lead, ['The database answers again. This panel stays until the database has answered 2 checks in a row and the page has read the Maintenance overview again.']);
    assert.equal(ml.view(up(), { mode: 'back' }).title, 'Database answers again');
    // the band and the map never say all working while one of these is up
    const ok = { s: 'ok', base: 'ok', pill: 'Ready', text: 'Visitors can sign off.' };
    for (const [mode, dot, text, line] of [['mixed', 'Database comes and goes', 'Visitors may not be able to sign off: the database comes and goes.', 'Comes and goes'],
        ['partial', 'Parts of the page could not be read', 'The database answers, but parts of this page could not be read.', 'Parts not read'],
        ['back', 'Database answers again', 'The database answers again. The page is reading the Maintenance overview again.', 'Answers again']]) {
        const band = ml.band(ok, { text: '', pill: '' }, up(), mode);
        assert.deepEqual([band.s, band.pill, band.dot, band.text], ['warn', 'Needs a look', dot, text]);
        const nodes = { database: { s: 'ok', line: 'Saving works', title: '' } };
        ml.tone(nodes, up(), mode);
        assert.deepEqual([nodes.database.s, nodes.database.line], ['warn', line]);
    }
    // a state that is given as no state hides it, even while the last answer says the database does not answer
    for (const mode of [null, 'gone']) {
        assert.equal(ml.view(down(), { mode }), null);
        assert.equal(ml.band(ok, { text: '' }, down(), mode), null);
    }
});

test('the panel has three separate parts with plain names, and says what cannot be changed now', () => {
    const panel = ml.view(down());
    assert.deepEqual(panel.parts.map((p) => [p.key, p.head]), [['now', 'What the servers show now'], ['saved', 'Saved evidence'], ['unread', 'Cannot be read until the database is back']]);
    assert.deepEqual(part(down(), 'now').lines, [
        'Admin server: reading from 20 s ago: CPU 12% of one core, memory 180 MB, longest pause 45 ms, no request waited for a database connection.',
        'Kiosk server: reading from 20 s ago: CPU 3% of one core, memory 90 MB, longest pause 12 ms, 3 requests waited for a database connection.',
        'Visitor path check: last ran 2 min ago. Start screen: passed. Database: failed. Questions: not checked.',
        'Kiosk server check: it answered 4 min ago.'
    ]);
    assert.deepEqual(part(down(), 'unread').list, NAMES);
    assert.equal(panel.old, '');
    assert.deepEqual(panel.changes, [
        'Changes that are saved in the database cannot be made now: acknowledging, resolving or marking an incident, asking for advice, approving a fix and raising a test incident fail with an error, or wait without an answer while the database hangs.',
        'Check now still runs, but its result is not saved to the 7 day record.',
        'Detection settings, and Undo or Keep of an Operating Hours change (System Admin only), are kept in files, so they still save. Their audit entries wait on the server PC and go into the audit log once the database answers again.',
        'Starting the kiosk server on the Operating Hours page (System Admin only) does not stop the admin server. The kiosk server then waits until the database answers. Only when the database answers with a fault, for example that it does not accept the sign in of the kiosk, does it stop again by itself within a minute.',
        'Restarting the app signs every admin out, and signing in again needs the database.'
    ]);
    // a list of names that did not come still says that something cannot be read
    for (const unavailable of [undefined, null, [], [null, { name: '' }, { key: 'x' }]]) {
        assert.deepEqual(part(Object.assign(down(), { unavailable }), 'unread').list, ['What is saved in the database cannot be read.']);
    }
});

test('the panel says how many audit entries wait and how many may be missing from the audit log, and nothing when there is nothing to say', () => {
    const counts = (more) => ({ readable: true, waiting: 0, damaged: 0, oldestAt: null, stopped: null, notKept: { signedIn: 0, open: 0 }, ...more });
    // what the counts add: right after the sentence about the settings that still save, with every other sentence kept
    const added = (audit, opts) => {
        const { changes } = ml.view(Object.assign(down(), { audit }), opts);
        assert.deepEqual([...changes.slice(0, 3), ...changes.slice(-2)], ml.view(down(), opts).changes);
        return changes.slice(3, -2);
    };
    assert.deepEqual(added(counts()), [], 'nothing waits and nothing is missing');
    assert.deepEqual(added(undefined), [], 'the answer of a server that does not count them yet');
    // the entries that wait, with the age of the oldest one from the server clock
    const oldestAt = before(12 * MIN);
    assert.deepEqual(added(counts({ waiting: 1, oldestAt })), ['1 audit entry waits on the server PC (12 min old).']);
    assert.deepEqual(added(counts({ waiting: 3, oldestAt, stopped: 'ECONNREFUSED' })), ['3 audit entries wait on the server PC (the oldest is 12 min old).']);
    assert.equal(added(counts({ waiting: 3, oldestAt }), { mode: 'mixed' }).length, 1, 'also while the database comes and goes');
    assert.deepEqual(added(counts({ waiting: 3, oldestAt }), { passedMs: 2 * MIN }), ['3 audit entries wait on the server PC (the oldest is 14 min old). This may not be how it is now.']);
    // the clock of the server PC was set back since, so no age is made up
    for (const at of [before(-5 * MIN), null, 'never']) assert.deepEqual(added(counts({ waiting: 2, oldestAt: at })), ['2 audit entries wait on the server PC.']);
    // the entries that could not be kept, and the ones that will never be sent
    const lost = (signedIn, open, damaged) => added(counts({ notKept: { signedIn, open }, damaged }));
    assert.deepEqual(lost(1, 0, 0), ['1 audit entry could not be kept on the server PC since the admin server started, so it may be missing from the audit log.']);
    assert.deepEqual(lost(1, 2, 0), ['3 audit entries could not be kept on the server PC since the admin server started, so they may be missing from the audit log.']);
    assert.deepEqual(lost(0, 0, 1), ['1 audit entry has a damaged file or was refused by the database, so it may be missing from the audit log.']);
    assert.deepEqual(lost(2, 0, 2), ['2 audit entries could not be kept on the server PC since the admin server started and 2 audit entries have a damaged file or were refused by the database, so they may be missing from the audit log.']);
    assert.equal(added(counts({ waiting: 1, oldestAt, damaged: 1 })).length, 2);
    // a folder that could not be read is said, because silence would read as none
    const UNREAD = 'The folder of waiting audit entries could not be read.';
    for (const audit of [null, {}, [], 'none', counts({ readable: false, waiting: null, damaged: null }), counts({ readable: false, waiting: 0 }), counts({ waiting: '3' }), counts({ waiting: -1 }), counts({ waiting: '<b>1</b>' })]) {
        assert.deepEqual(added(audit), [UNREAD], JSON.stringify(audit));
    }
    assert.deepEqual(added(counts({ readable: false, waiting: null, damaged: null, notKept: { signedIn: 1, open: 0 } })), [UNREAD, lost(1, 0, 0)[0]]);
    // an answer that is not there or cannot be read adds nothing
    for (const local of [null, 'x']) assert.deepEqual(ml.view(local, { mode: 'mixed' }).changes, ml.view(down(), { mode: 'mixed' }).changes);
    // once the database answers again the entries are on their way, and the panel has no part about changes
    for (const mode of ['partial', 'back']) assert.deepEqual(ml.view(Object.assign(up(), { audit: counts({ waiting: 2, oldestAt, damaged: 1 }) }), { mode }).changes, []);
});

test('a figure that was not measured is said and never shown as 0', () => {
    const line = nowLines(down({ servers: [server({ cpu: null, memoryMb: undefined, loopMaxMs: '45', poolWaits: null })] }))[0];
    assert.equal(line, 'Admin server: reading from 20 s ago: CPU not measured, memory not measured, longest pause not measured, waits for a database connection not measured.');
    assert.doesNotMatch(line, /\b0\b/);
    for (const poolWaits of [-1, 1.5, NaN, '3']) assert.match(nowLines(down({ servers: [server({ poolWaits })] }))[0], /waits for a database connection not measured\.$/);
    assert.match(nowLines(down({ servers: [server({ poolWaits: 1 })] }))[0], /, 1 request waited for a database connection\.$/);
    assert.match(nowLines(down({ servers: [server({ cpu: 0, memoryMb: 0, loopMaxMs: 0 })] }))[0], /CPU 0% of one core, memory 0 MB, longest pause 0 ms,/);
});

test('no reading, a reading that could not be read and a late reading never read as a server that is fine', () => {
    const first = (change, live) => nowLines(down({ servers: [server(change)], live }))[0];
    assert.equal(first({ state: 'none', cpu: 12 }), 'Admin server: no reading in the past 30 min.');
    assert.equal(first({ state: 'none' }, { windowMs: null }), 'Admin server: no reading in the past 30 min.');
    assert.equal(first({ state: 'unreadable', cpu: 12 }), 'Admin server: its readings file could not be read.');
    for (const state of ['weird', undefined]) assert.equal(first({ state, cpu: 12 }), 'Admin server: its readings could not be read.');
    assert.equal(first({ late: true, ageMs: 5 * MIN }),
        'Admin server: no reading for 5 min (one is due every 30 s), so this may not be how it is now. The last one: CPU 12% of one core, memory 180 MB, longest pause 45 ms, no request waited for a database connection.');
    assert.match(first({ late: true, ageMs: null }), /^Admin server: no reading for a time that is not known \(one is due every 30 s\)/);
    assert.match(first({ ageMs: null }), /^Admin server: reading from at a time that is not known: /);
    assert.match(first({ name: '' }), /^A server: reading from 20 s ago/);
    for (const servers of [[], [null, 'x']]) assert.equal(nowLines(down({ servers }))[0], 'The server readings could not be read.');
    const bare = Object.assign(down(), { live: null });
    assert.deepEqual(part(bare, 'now').lines, ['The server readings could not be read.', 'Visitor path check: could not be read.', 'Kiosk server check: could not be read.']);
});

test('the path check line and the kiosk server check line say how old they are, and an old kiosk check does not repeat its result', () => {
    const lines = (live) => nowLines(down({ live })).slice(-2);
    const steps = [{ key: 'start', label: 'Start screen', state: 'ok' }, { key: 'save', state: 'warn' }, { state: 'new' }, null];
    assert.equal(lines({ path: { checkedAt: before(2 * MIN), checking: true, steps } })[0],
        'Visitor path check: last ran 2 min ago. Start screen: passed. save: needs a look. A step: not known. A check is running now.');
    assert.equal(lines({ path: { checkedAt: before(2 * MIN), steps: null } })[0], 'Visitor path check: last ran 2 min ago.');
    assert.equal(lines({ path: { checkedAt: null, steps } })[0], 'Visitor path check: it has not run since the admin server started.');
    assert.equal(lines({ path: { checkedAt: null, checking: true } })[0], 'Visitor path check: it has not run since the admin server started. A check is running now.');
    assert.equal(lines({ path: null })[0], 'Visitor path check: could not be read.');
    assert.equal(lines({ kiosk: { answers: false, open: true, checkedAt: before(4 * MIN), stale: false } })[1], 'Kiosk server check: it did not answer 4 min ago.');
    const old = lines({ kiosk: { answers: null, open: true, checkedAt: before(50 * MIN), stale: true } })[1];
    assert.equal(old, 'Kiosk server check: the last one ran 50 min ago, which is too old to show how the kiosk server is now.');
    assert.doesNotMatch(old, /answer/);
    assert.equal(lines({ kiosk: { answers: null, checkedAt: null, stale: true } })[1], 'Kiosk server check: the last one has no time that can be read, which is too old to show how the kiosk server is now.');
    assert.equal(lines({ kiosk: { answers: null, checkedAt: null, stale: false } })[1], 'Kiosk server check: no result to show.');
    assert.equal(lines({ kiosk: null })[1], 'Kiosk server check: could not be read.');
    // a result with no time that can be read is not given an age
    for (const checkedAt of [null, undefined, 'x']) {
        assert.equal(lines({ kiosk: { answers: true, open: true, checkedAt, stale: false } })[1], 'Kiosk server check: it answered at a time that is not known.');
    }
});

test('every age is counted from the server clock plus the time since the answer reached the page', () => {
    const later = ml.view(down(), { passedMs: MIN });
    assert.equal(later.lead[0], 'The database refused the connection. Checked 1 min ago.');
    assert.equal(later.lead[1], 'It was last seen answering 6 min ago, by the visitor path check.');
    assert.match(later.parts[0].lines[0], /^Admin server: reading from 1 min ago: /);
    assert.match(later.parts[0].lines[2], /^Visitor path check: last ran 3 min ago\./);
    // an answer that came 1 min ago is older than 30 s, so the line about now says it may have changed
    assert.equal(later.parts[0].lines[3], 'Kiosk server check: it answered 5 min ago. This may not be how it is now.');
    // an answer that the page could not replace says so once it is older than 30 s
    assert.equal(ml.OLD_AFTER_MS, 30000);
    assert.equal(ml.view(down(), { passedMs: 30000 }).old, '');
    assert.equal(ml.view(down(), { passedMs: 30001 }).old, 'This panel could not be updated for 30 s. The page keeps trying.');
    assert.equal(ml.view(down(), { passedMs: 125000 }).old, 'This panel could not be updated for 2 min. The page keeps trying.');
    for (const passedMs of [undefined, null, -5000, NaN, '60000']) assert.equal(ml.view(down(), { passedMs }).lead[0], 'The database refused the connection. Checked just now.');
    // a time after the server's own clock, or a clock that cannot be read, is not turned into an age
    const ahead = new Date(Date.parse(AT) + MIN).toISOString();
    assert.equal(ml.view(down({ database: { checkedAt: ahead } })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
    assert.equal(ml.view(down({ database: { checkedAt: ahead } }), { passedMs: 3 * MIN }).lead[0], 'The database refused the connection. Checked at a time that is not known.',
        'the time the answer has been on the page does not turn it into an age either');
    assert.equal(ml.view(Object.assign(down(), { at: 'now' })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
    // a time before 1970 is a number below 0, and with no readable clock it is still not turned into an age
    assert.equal(ml.view(Object.assign(down({ database: { checkedAt: '1960-01-01T00:00:00.000Z' } }), { at: 'now' })).lead[0], 'The database refused the connection. Checked at a time that is not known.');
});

test('once the panel could not be updated for longer than 30 s, every line about now says it may not be how it is now', () => {
    const MAYBE = ' This may not be how it is now.';
    for (const passedMs of [0, 30000]) for (const line of nowLines(down(), { passedMs })) assert.ok(!line.endsWith(MAYBE), line);
    for (const [passedMs, age] of [[30001, '50 s'], [10 * MIN, '10 min'], [60 * MIN, '1 h']]) {
        const panel = ml.view(down(), { passedMs });
        const lines = panel.parts[0].lines;
        assert.equal(lines.length, 4);
        for (const line of lines) assert.ok(line.endsWith(MAYBE), line);
        assert.match(lines[0], new RegExp('^Admin server: reading from ' + age + ' ago: '));
        assert.equal(panel.old, 'This panel could not be updated for ' + ml.span(passedMs) + '. The page keeps trying.');
    }
    assert.equal(ml.view(down(), { passedMs: 60 * MIN }).old, 'This panel could not be updated for 1 h. The page keeps trying.');
    // a late reading already says so, and says it once
    const late = nowLines(down({ servers: [server({ late: true, ageMs: 5 * MIN })] }), { passedMs: 10 * MIN })[0];
    assert.equal(late.split('may not be how it is now').length, 2, late);
    // the saved evidence is not about now and keeps its words
    assert.deepEqual(part(down(), 'saved', { passedMs: 10 * MIN }).lines, ['No saved evidence can be shown yet.']);
});

test('the wait figure names the pools it watched, and a moved PC clock or a readings file that cannot be read is said', () => {
    const first = (change) => nowLines(down({ servers: [server(change)] }))[0];
    assert.match(first({ poolWaits: 3, poolsWatched: ['main', 'maintenance'], poolsNotWatched: ['outlook'] }), /, 3 requests waited for a database connection \(pools watched: main, maintenance; not watched: disk forecast\)\.$/);
    assert.match(first({ poolsWatched: ['main', 'twin-feed', 'visitor-save-gate', 'submission-trace', 'local-ping'], poolsNotWatched: [] }),
        /, no request waited for a database connection \(pools watched: main, live twin, visitor save, submission trace, database check\)\.$/);
    assert.match(first({ poolsWatched: ['main', 'x', 'y'], poolsNotWatched: ['z'] }), /\(pools watched: main, 2 others; not watched: 1 other\)\.$/);
    assert.match(first({ poolsWatched: [], poolsNotWatched: ['outlook'] }), /\(pools watched: none; not watched: disk forecast\)\.$/);
    assert.match(first({ poolsWatched: ['main', 'pending-audit', 'maintenance-checks'], poolsNotWatched: [] }), /\(pools watched: main, audit entries, path checks\)\.$/);
    for (const pools of [{}, { poolsWatched: null, poolsNotWatched: 'main' }, { poolsWatched: [], poolsNotWatched: [] }, { poolsWatched: [7, null] }]) {
        assert.match(first(pools), /, no request waited for a database connection\.$/, JSON.stringify(pools));
    }
    // with no wait figure there is nothing that the pools belong to
    assert.match(first({ poolWaits: null, poolsWatched: ['main'] }), /, waits for a database connection not measured\.$/);
    assert.equal(first({ state: 'unreadable' }), 'Admin server: its readings file could not be read.');
    assert.equal(first({ state: 'ahead', aheadMs: 2 * 3600000 }), 'Admin server: its newest readings are dated 2 h after the clock of the server PC, so the PC clock seems to have moved. No reading can be shown.');
    assert.equal(first({ state: 'ahead', aheadMs: null }), 'Admin server: its newest readings are dated some time after the clock of the server PC, so the PC clock seems to have moved. No reading can be shown.');
    assert.match(first({ aheadMs: 5 * MIN }), /connection\. Newer readings are dated 5 min after the clock of the server PC, so the PC clock seems to have moved\.$/);
    assert.match(first({ late: true, ageMs: 5 * MIN, aheadMs: 2 * MIN }), /\. Newer readings are dated 2 min after the clock of the server PC, so the PC clock seems to have moved\.$/);
    for (const aheadMs of [0, null, undefined, -5, '60000']) assert.doesNotMatch(first({ aheadMs }), /clock/);
});

test('a length of time is rounded down and an unknown one stays unknown', () => {
    const table = [[0, 'under 10 s'], [9999, 'under 10 s'], [10000, '10 s'], [59999, '50 s'], [60000, '1 min'], [3599999, '59 min'], [3600000, '1 h'], [172799999, '47 h'], [172800000, '2 days']];
    for (const [ms, words] of table) assert.equal(ml.span(ms), words);
    for (const ms of [-1, null, undefined, NaN, Infinity, '5000']) assert.equal(ml.span(ms), null);
});

// ---- saved evidence ----

const copy = (more) => Object.assign({ incidentId: 41, detector: 'services', kind: 'down', subject: 'kiosk', openedAt: before(20 * MIN), episodeStart: before(25 * MIN),
    state: 'final', capturedAt: before(15 * MIN), finalisedAt: before(10 * MIN), rulesVersion: 4, readingsAvailable: true, readingsState: { admin: 'read', kiosk: 'read' }, linesLeftOut: false, complete: true,
    causes: [{ key: 'database', verdict: 'seen' }, { key: 'disk', verdict: 'not seen' }] }, more);
const folder = (more) => Object.assign({ readable: true, total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: 4 }, more);
const savedPart = (preserved, opts) => part(down({ preserved }), 'saved', opts);
const NOT_NOTHING = 'This does not mean that nothing was saved.';
const NOT_KNOWN = 'It is not known whether older copies were removed to stay within the storage limits.';
const EMPTY_FOLDER = 'An empty folder does not show that no fault happened.';

test('the one reader of the saved evidence tells an empty slot, a folder that could not be read and a list apart', () => {
    for (const none of [null, undefined]) assert.deepEqual(ml.saved(none), { state: 'slot' });
    // rulesNow is set even when the folder could not be read, and every other key is null then
    const unread = { readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: 4 };
    for (const bad of [unread, { readable: false }, {}, { readable: 'true', total: 0, shown: [] }, { readable: 1, total: 0, shown: [] }, { total: 0, shown: [] }, 'none', [], 0, false]) {
        assert.deepEqual(ml.saved(bad), { state: 'unreadable' });
    }
    for (const odd of [{ total: null }, { total: -1 }, { total: 1.5 }, { total: '0' }, { shown: null }, { shown: {} }, { total: undefined }]) assert.deepEqual(ml.saved(folder(odd)), { state: 'unknown' });
    // a folder that does not exist yet: readable, with nothing in it
    assert.deepEqual(ml.saved(folder()), { state: 'empty', total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: '4' });
    // 0 in total is empty only when nothing else says that copies are there
    for (const some of [{ unreadable: 2 }, { more: 3 }, { shown: [copy()] }]) assert.equal(ml.saved(folder(some)).state, 'list');
    assert.equal(ml.saved(folder({ unreadable: null, more: undefined })).state, 'empty');
    const full = ml.saved(folder({ total: 12, shown: [copy(), 'x', null], more: 7, unreadable: 3, evicted: { removed: 2, complete: false } }));
    assert.deepEqual([full.state, full.total, full.more, full.unreadable, full.rulesNow, full.shown.length], ['list', 12, 7, 3, '4', 1]);
    assert.deepEqual(full.evicted, { removed: 2, complete: false });
    // an entry that is itself a list is not a copy
    assert.equal(ml.saved(folder({ total: 2, shown: [[], copy()] })).shown.length, 1);
    assert.deepEqual(full.shown[0], { id: '41', detector: 'services', kind: 'down', subject: 'kiosk', openedAt: Date.parse(before(20 * MIN)), episodeStart: Date.parse(before(25 * MIN)), state: 'final',
        capturedAt: Date.parse(before(15 * MIN)), finalisedAt: Date.parse(before(10 * MIN)), rulesVersion: '4', readings: true, servers: { admin: 'read', kiosk: 'read' }, leftOut: false, complete: true,
        causes: [{ key: 'database', verdict: 'seen' }, { key: 'disk', verdict: 'not seen' }] });
});

test('the reader takes the count of removed copies only from the key removed, and a field it cannot read stays unknown', () => {
    assert.equal(ml.saved(folder({ evicted: null })).evicted, null);
    // an older name of the key is not read as a count
    for (const evicted of [{ count: 3, complete: true }, { removed: -1, complete: true }, { removed: '2', complete: true }, { removed: 1.5 }, 3, 'none', []]) assert.equal(ml.saved(folder({ evicted })).evicted, null);
    // the list of removed copies counts as complete only when it says so
    for (const complete of [undefined, null, false, 'true', 1]) assert.deepEqual(ml.saved(folder({ evicted: { removed: 0, complete } })).evicted, { removed: 0, complete: false });
    for (const [field, value] of [['more', -1], ['more', '7'], ['unreadable', 2.5], ['unreadable', null]]) assert.equal(ml.saved(folder({ total: 3, [field]: value }))[field], null);
    assert.equal(ml.saved(folder({ rulesNow: undefined })).rulesNow, '');
    const odd = ml.saved(folder({ total: 1, shown: [copy({ incidentId: null, state: 'draft', readingsAvailable: 'yes', complete: 1, linesLeftOut: -2, causes: 'database', rulesVersion: null, openedAt: 'x', finalisedAt: null })] })).shown[0];
    assert.deepEqual([odd.id, odd.state, odd.readings, odd.complete, odd.leftOut, odd.causes, odd.rulesVersion, odd.openedAt, odd.finalisedAt], ['', 'unknown', null, null, null, null, '', null, null]);
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ causes: [{ key: 'disk' }, { verdict: 'seen' }] })] })).shown[0].causes, [{ key: 'disk', verdict: '' }, { key: '', verdict: 'seen' }]);
    // one entry that is no cause makes the whole list unreadable
    for (const causes of [[{ key: 'disk' }, null, 'x', { verdict: 'seen' }], [null], ['x'], [[]]]) assert.equal(ml.saved(folder({ total: 1, shown: [copy({ causes })] })).shown[0].causes, null, JSON.stringify(causes));
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ causes: [] })] })).shown[0].causes, []);
});

test('saved evidence that cannot be shown or read never reads as nothing saved', () => {
    assert.deepEqual(savedPart(null), { key: 'saved', head: 'Saved evidence', lines: ['No saved evidence can be shown yet.'], items: [], soft: [NOT_NOTHING] });
    assert.deepEqual(savedPart({ readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: 4 }),
        { key: 'saved', head: 'Saved evidence', lines: ['The folder of saved evidence could not be read.'], items: [], soft: [NOT_NOTHING] });
    assert.deepEqual(savedPart(folder({ total: null })), { key: 'saved', head: 'Saved evidence', lines: ['The list of saved evidence could not be shown.'], items: [], soft: [NOT_NOTHING] });
    for (const preserved of [null, { readable: false }, folder({ total: null }), folder({ shown: null })]) {
        assert.doesNotMatch(JSON.stringify(savedPart(preserved)), /No copy is saved|No copy is recorded as removed|holds/);
    }
});

test('an empty folder says that no copy is saved now, and never that nothing was ever saved when copies were removed', () => {
    assert.deepEqual(savedPart(folder()), { key: 'saved', head: 'Saved evidence', lines: ['No copy is saved in the evidence folder now.'], items: [],
        soft: ['No copy is recorded as removed to stay within the storage limits.', EMPTY_FOLDER] });
    assert.deepEqual(savedPart(folder({ evicted: { removed: 3, complete: true } })).soft, ['3 older copies were removed to stay within the storage limits.', EMPTY_FOLDER]);
    assert.deepEqual(savedPart(folder({ evicted: { removed: 1, complete: false } })).soft,
        ['At least 1 older copy was removed to stay within the storage limits. The list of removed copies is not complete.', EMPTY_FOLDER]);
    // a damaged list of removed copies gives 0 with complete false: 0 is not "none" then
    assert.deepEqual(savedPart(folder({ evicted: { removed: 0, complete: false } })).soft,
        ['The list of removed copies is not complete, so older copies may have been removed to stay within the storage limits.', EMPTY_FOLDER]);
    for (const evicted of [null, undefined, { count: 3, complete: true }]) assert.deepEqual(savedPart(folder({ evicted })).soft, [NOT_KNOWN, EMPTY_FOLDER]);
    for (const evicted of [{ removed: 3, complete: true }, { removed: 0, complete: false }, { removed: 0 }, null]) {
        assert.doesNotMatch(savedPart(folder({ evicted })).soft.join(' '), /No copy is recorded as removed/);
    }
    assert.deepEqual(savedPart(folder({ more: null, unreadable: undefined })).soft, ['How many of the newest copies could not be read is not known.', 'How many older copies were left out of this list is not known.',
        'No copy is recorded as removed to stay within the storage limits.', EMPTY_FOLDER]);
});

test('the count line names the copies that could not be read and the older ones that were not read', () => {
    const line = (more) => savedPart(folder(more)).lines;
    assert.deepEqual(line({ total: 12, shown: [copy(), copy({ incidentId: 40 })], more: 7, unreadable: 3 }),
        ['The evidence folder holds 12 saved copies. 2 are shown here. 3 of the newest copies could not be read. 7 older copies were not read for this list.']);
    assert.deepEqual(line({ total: 1, shown: [copy()] }), ['The evidence folder holds 1 saved copy.']);
    assert.deepEqual(line({ total: 4, shown: [copy()], more: 1, unreadable: 1 }), ['The evidence folder holds 4 saved copies. 1 is shown here. 1 of the newest copies could not be read. 1 older copy was not read for this list.']);
    assert.deepEqual(line({ total: 3, shown: [], unreadable: 3 }), ['The evidence folder holds 3 saved copies. None of them can be shown here. 3 of the newest copies could not be read.']);
    // copies are counted but none came with the list, and nothing else says why: that is never an empty folder
    assert.deepEqual(line({ total: 3 }), ['The evidence folder holds 3 saved copies. None of them can be shown here.']);
    assert.equal(ml.saved(folder({ total: 3 })).state, 'list');
    assert.doesNotMatch(JSON.stringify(savedPart(folder({ total: 3 }))), /No copy is saved|No copy is recorded as removed|An empty folder/);
    // a total that does not fit what came with it is not repeated
    assert.deepEqual(line({ total: 0, shown: [copy()] }), ['The number of saved copies could not be worked out.']);
    assert.deepEqual(line({ total: 1, shown: [copy(), copy()] }), ['The number of saved copies could not be worked out.']);
    assert.deepEqual(line({ total: 0, unreadable: 2 }), ['The number of saved copies could not be worked out. 2 of the newest copies could not be read.']);
    // a list with copies says nothing about removed copies when none were removed, and says it when some were
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()] })).soft, []);
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()], evicted: { removed: 2, complete: true } })).soft, ['2 older copies were removed to stay within the storage limits.']);
    assert.deepEqual(savedPart(folder({ total: 1, shown: [copy()], evicted: null, more: null })).soft, ['How many older copies were left out of this list is not known.', NOT_KNOWN]);
});

test('a saved copy shows what kind of copy it is right in front of its causes, so a partial or incomplete one never reads as a clean result', () => {
    const item = (more, rulesNow = 4, opts) => savedPart(folder({ total: 1, shown: [copy(more)], rulesNow }), opts).items[0];
    assert.deepEqual(item(), { head: 'Incident 41: down, kiosk (found by services)', lines: [
        'Opened on 2026-12-05 05:40 UTC. This episode started on 2026-12-05 05:35 UTC. Saved on 2026-12-05 05:45 UTC, finished on 2026-12-05 05:50 UTC.',
        'Final copy, diagnosis complete, readings of the admin server and the kiosk server saved with it. Causes: database: seen; disk: not seen. Rules version 4.'
    ] });
    const partial = item({ state: 'partial', complete: false, readingsAvailable: false, finalisedAt: null, linesLeftOut: true, rulesVersion: 3,
        causes: [{ key: 'database', verdict: 'not seen in the readings kept' }, { key: 'disk', verdict: 'not known' }] });
    assert.equal(partial.lines[0], 'Opened on 2026-12-05 05:40 UTC. This episode started on 2026-12-05 05:35 UTC. Saved on 2026-12-05 05:45 UTC.');
    assert.equal(partial.lines[1], 'Partial copy (not the final one, so parts can be missing), diagnosis incomplete, no server readings saved with it. ' +
        'Causes: database: not seen in the readings kept; disk: not known. A cause that this copy does not show as seen is not ruled out. ' +
        'Judged by rules version 3, not version 4 that is in use now.');
    // each thing that makes a copy less than whole brings the warning by itself, and so does a field that is missing
    const WARN = / A cause that this copy does not show as seen is not ruled out\./;
    assert.doesNotMatch(item().lines[1], WARN);
    for (const less of [{ state: 'partial' }, { complete: false }, { readingsAvailable: false }, { state: 'draft' }, { state: undefined }, { complete: undefined }, { readingsAvailable: undefined }]) {
        assert.match(item(less).lines[1], WARN, JSON.stringify(less));
    }
    assert.match(item({ state: 'draft' }).lines[1], /^A copy of a kind this page does not know, diagnosis complete, readings of the admin server and the kiosk server saved with it\./);
    assert.match(item({ complete: undefined, readingsAvailable: 'yes' }).lines[1], /^Final copy, not known whether the diagnosis is complete, not known whether server readings were saved with it\./);
    // linesLeftOut true: the copy was too large, so its lines were not kept, but its diagnosis was made from them
    assert.equal(item({ linesLeftOut: true }).lines[1], 'Final copy, diagnosis complete, judged from server readings that were not kept with it, because the copy was too large. ' +
        'Causes: database: seen; disk: not seen. Rules version 4.');
    assert.equal(item({ linesLeftOut: true, readingsAvailable: false }).lines[1], 'Final copy, diagnosis complete, no server readings saved with it. ' +
        'Causes: database: seen; disk: not seen. A cause that this copy does not show as seen is not ruled out. Rules version 4.');
    // anything but true or false (the count an older shape had, a missing field) is not known, never "all lines kept"
    for (const odd of [undefined, null, 0, 3, 'true']) {
        assert.match(item({ linesLeftOut: odd }).lines[1], / Whether its reading lines were kept is not known\. Rules version 4\.$/, String(odd));
    }
    // rules: an older version is named, a missing one is said, and with no version in use nothing is compared
    assert.match(item({ rulesVersion: 3 }).lines[1], / Judged by rules version 3, not version 4 that is in use now\.$/);
    assert.match(item({ rulesVersion: null }).lines[1], / Its rules version is not known\.$/);
    assert.match(item({ rulesVersion: 3 }, null).lines[1], / Rules version 3\.$/);
    assert.match(item({ causes: null }).lines[1], /\. Its causes could not be read\. /);
    assert.match(item({ causes: [] }).lines[1], /\. It names no cause\. /);
    assert.match(item({ causes: [{ key: '', verdict: '' }] }).lines[1], /\. Causes: a cause with no name: no verdict\. /);
    // a list of causes that holds an entry that is no cause is damaged as a whole: it never reads as no cause or as a shorter list
    for (const causes of [[null], ['database'], [[]], [{ key: 'database', verdict: 'seen' }, null]]) {
        const said = item({ causes }).lines[1];
        assert.match(said, /\. Its causes could not be read\. /, JSON.stringify(causes));
        assert.doesNotMatch(said, /It names no cause|Causes:/, JSON.stringify(causes));
    }
    // missing names and times are said, and the episode start is left out when it is the opening time
    assert.equal(item({ incidentId: null, detector: '', kind: '', subject: '' }).head, 'An incident');
    assert.equal(item({ kind: '', detector: '' }).head, 'Incident 41: kiosk');
    assert.equal(item({ openedAt: null, episodeStart: null, capturedAt: 'x', finalisedAt: null }).lines[0], 'Opened at a time that is not known. Saved at a time that is not known.');
    assert.equal(item({ episodeStart: before(20 * MIN), finalisedAt: null }).lines[0], 'Opened on 2026-12-05 05:40 UTC. Saved on 2026-12-05 05:45 UTC.');
    // the page gives its own clock words
    assert.equal(item({ finalisedAt: null, episodeStart: null }, 4, { when: (ms) => 'at T' + (Date.parse(AT) - ms) / MIN }).lines[0], 'Opened at T20. Saved at T15.');
});

test('a saved copy names the servers whose readings it holds, and warns as the incident file does when one could not be read', () => {
    const item = (states, more) => savedPart(folder({ total: 1, shown: [copy(Object.assign({ readingsState: states }, more))] })).items[0].lines[1];
    const WARN = / A cause that this copy does not show as seen is not ruled out\./;
    const LOST = (who) => 'The readings of ' + who + ' could not be read when the copy was made, so readings that this copy does not hold may still have been on disk.';
    // a server with no lines is named as such, and that alone does not make the copy less than whole
    const one = item({ admin: 'read', kiosk: 'none' });
    assert.match(one, /^Final copy, diagnosis complete, readings of the admin server saved with it, none of the kiosk server\. Causes:/);
    assert.doesNotMatch(one, WARN);
    // a server whose file could not be read: never "server readings saved with it" as if both were there
    const kiosk = item({ admin: 'read', kiosk: 'unreadable' });
    assert.match(kiosk, /^Final copy, diagnosis complete, readings of the admin server saved with it\. Causes:/);
    assert.ok(kiosk.includes(' ' + LOST('the kiosk server') + ' '), kiosk);
    assert.match(kiosk, WARN);
    assert.doesNotMatch(kiosk, /admin server could not be read|kiosk server saved/);
    assert.ok(item({ admin: 'unreadable', kiosk: 'read' }).includes(LOST('the admin server')));
    // both unreadable, with no lines saved: no readings, both named, and the warning
    const none = item({ admin: 'unreadable', kiosk: 'unreadable' }, { readingsAvailable: false });
    assert.match(none, /no server readings saved with it\. /);
    assert.ok(none.includes(LOST('the admin server and the kiosk server')), none);
    assert.match(none, WARN);
    // a state the page does not know is not known, never "read" or "none", and it brings the warning
    for (const odd of [undefined, null, 'yes', [], { admin: 'read' }, { admin: 'read', kiosk: 'ok' }, { admin: 'read', kiosk: true }]) {
        const said = item(odd);
        assert.match(said, WARN, JSON.stringify(odd));
        assert.doesNotMatch(said, /readings of the admin server and the kiosk server saved|could not be read when the copy/, JSON.stringify(odd));
    }
    assert.match(item({ admin: 'read', kiosk: 'ok' }), /readings of the admin server saved with it, not known for the kiosk server\. /);
    assert.match(item(undefined), /server readings saved with it, but not known of which server\. /);
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ readingsState: 'read' })] })).shown[0].servers, { admin: null, kiosk: null });
    assert.deepEqual(ml.saved(folder({ total: 1, shown: [copy({ readingsState: { admin: 'none', kiosk: 'READ' } })] })).shown[0].servers, { admin: 'none', kiosk: null });
});

test('a saved copy dated after the clock of the server PC says so, because the list puts it above copies that are really newer', () => {
    const after = (ms) => new Date(Date.parse(AT) + ms).toISOString();
    const item = (more, at = AT) => part(Object.assign(down({ preserved: folder({ total: 1, shown: [copy(more)] }) }), { at }), 'saved').items[0].lines[1];
    const LATER = / This copy is dated .+ after the clock of the server PC, so the PC clock seems to have moved\./;
    assert.doesNotMatch(item(), LATER);
    assert.match(item({ openedAt: '2099-01-01T00:00:00.000Z', capturedAt: '2099-01-01T00:05:00.000Z', finalisedAt: null }), LATER);
    // each of its times counts: opened, saved and finished
    for (const field of ['openedAt', 'capturedAt', 'finalisedAt']) assert.match(item({ [field]: after(2 * 60 * MIN) }), / This copy is dated 2 h after the clock of the server PC, so the PC clock seems to have moved\. /, field);
    // up to a minute after the clock is the same rule as the server's readings: not a moved clock
    assert.doesNotMatch(item({ capturedAt: after(MIN) }), LATER);
    assert.match(item({ capturedAt: after(MIN + 1000) }), LATER);
    // no clock of the server PC that can be read: nothing is compared
    for (const at of [null, 'x', '']) assert.doesNotMatch(item({ capturedAt: after(60 * MIN) }, at), LATER, String(at));
    // a copy whose times cannot be read is not called later
    assert.doesNotMatch(item({ openedAt: 'x', capturedAt: null, finalisedAt: null }), LATER);
    // the note does not take the place of the warning: a final, complete copy dated later has no warning of its own
    assert.doesNotMatch(item({ capturedAt: after(60 * MIN) }), / A cause that this copy does not show as seen/);
});

// ---- what goes into the page ----

test('every text of the panel goes through the escape helper it is given, and with no helper nothing is written', () => {
    const preserved = folder({ total: 5, shown: [copy(), copy({ state: 'partial', linesLeftOut: true })], more: null, unreadable: 1, evicted: { removed: 1, complete: false } });
    const audit = { readable: true, waiting: 2, damaged: 1, oldestAt: before(MIN), stopped: null, notKept: { signedIn: 1, open: 0 } };
    for (const local of [down(), down({ preserved }), down({ preserved: folder() }), down({ preserved: { readable: false } }), Object.assign(down(), { audit })]) {
        const panel = ml.view(local, { passedMs: 2 * MIN });
        const texts = [];
        const html = ml.html(panel, (text) => { texts.push(String(text)); return '{{' + (texts.length - 1) + '}}'; });
        // with the escaped texts taken out, only the fixed tags are left: no text and no value sits outside the helper
        const tags = html.replace(/\{\{\d+\}\}/g, '').match(/<[^>]*>/g);
        assert.equal(html.replace(/\{\{\d+\}\}/g, '').replace(/<[^>]*>/g, ''), '');
        for (const tag of tags) assert.match(tag, /^<\/?(div|h3|h4|p|ul|li|strong|span)( class="[a-z -]+")?>$/, tag);
        // and every line of the panel was handed to it
        const all = [panel.title, ...panel.lead, panel.old, 'Changes', ...panel.changes];
        for (const p of panel.parts) all.push(p.head, ...(p.lines || []), ...(p.list || []), ...(p.soft || []), ...(p.items || []).flatMap((item) => [item.head, ...item.lines]));
        assert.deepEqual(texts.slice().sort(), all.filter(Boolean).sort());
    }
    const panel = ml.view(down());
    for (const none of [undefined, null, 'escapeHtml', {}]) assert.equal(ml.html(panel, none), '');
    assert.equal(ml.html(null, escapeHtml), '');
    // a panel that is up to date writes no empty line in the place of the "could not be updated" line
    const handed = [];
    const written = ml.html(panel, (text) => { handed.push(String(text)); return escapeHtml(text); });
    assert.equal(panel.old, '');
    assert.ok(handed.every(Boolean), 'no empty text is handed over');
    assert.doesNotMatch(written, /<(p|li|span|h3|h4|strong)( class="[a-z -]+")?><\/\1>/);
});

test('a value that holds HTML reaches the page as text', () => {
    const bad = '<script>alert(1)</script>', attr = '"><img src=x onerror=alert(1)>', quote = '\'onmouseover=\'alert(1)';
    const local = down({
        servers: [server({ name: bad }), server({ name: attr, state: 'none' }), server({ name: quote, state: 'unreadable' })],
        live: { path: { checkedAt: before(MIN), steps: [{ key: bad, label: attr, state: 'ok' }, { key: quote, state: bad }] } },
        database: { reason: bad, lastAnsweredFrom: bad },
        preserved: folder({ total: 1, rulesNow: bad, shown: [copy({ incidentId: bad, detector: attr, kind: quote, subject: bad, rulesVersion: attr, causes: [{ key: bad, verdict: attr }, { key: quote, verdict: bad }] })] })
    });
    local.unavailable = [{ key: 'x', name: bad }, { key: 'y', name: attr }];
    const html = ml.html(ml.view(local, { when: () => bad }), escapeHtml);
    assert.doesNotMatch(html, /<(script|img)|onerror=alert\(1\)>|'onmouseover/);
    assert.doesNotMatch(html.replace(/<\/?(div|h3|h4|p|ul|li|strong|span)( class="[a-z -]+")?>/g, ''), /[<>"']/);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(html.includes('&#39;onmouseover=&#39;alert(1)'));
    // the reason is never the text that came: only fixed words or a plain code
    assert.ok(html.includes('<p>The connection to the database failed. Checked just now.</p>'));
});

test('the page loads the panel script before the page script, the panel starts hidden, and the page gives it its escape helper', () => {
    const page = fs.readFileSync(path.join(ADMIN, 'admin.html'), 'utf8');
    const at = (text) => { const i = page.indexOf(text); assert.notEqual(i, -1, text); return i; };
    assert.ok(at('<script src="/admin/js/maintenanceLocal.js"></script>') < at('<script src="/admin/js/maintenance.js"></script>'));
    assert.match(page, /<section class="mt-card mt-local" id="mt-local" aria-label="Database not reachable" tabindex="0" hidden><\/section>/);
    assert.ok(at('id="mt-band"') < at('id="mt-local"'));
    const script = read('maintenance.js');
    assert.ok(script.includes('maintenanceLocal.view(mt.local, { mode: mt.localMode, unread: maintenanceLocal.unread(mtLocalSigns()), passedMs: mtNow() - mt.localAt, when })'));
    assert.ok(script.includes('const html = maintenanceLocal.html(panel, escapeHtml);'));
    assert.ok(script.includes('box.hidden = !html;'));
});

// ---- asking the route ----

// mtNow(), mtLocalSigns(), mtAsk() and mtLocalSync() of maintenance.js, cut out of its file and run with stand-ins for the page around it
const ASKS = ['mtNow', 'mtLocalSigns', 'mtAsk', 'mtLocalSync'].map((name) => new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(read('maintenance.js'))[0]).join('\n');
const QUICK = { timeout: 2000 };
function pageThatAsks() {
    // page.t: the clock of the PC, which can be moved; page.mono: the steady clock of the page
    const page = { t: 1000000, mono: 50000, asked: [], loads: [], paints: 0, panelPaints: 0, open: true, user: 'admin', waiting: [], timers: new Map(), timerId: 0 };
    class Clock extends Date { static now() { return page.t; } }
    const ctx = vm.createContext({
        Date: Clock,
        performance: { now: () => page.mono },
        setTimeout: (run, ms) => { page.timerId += 1; page.timers.set(page.timerId, { run, ms }); return page.timerId; },
        clearTimeout: (id) => { page.timers.delete(id); },
        mt: { built: true, local: null, localAt: 0, localAsked: -Infinity, localBusy: false, localVotes: [], localMode: null, localSoon: 0,
            overview: null, failed: false, failStatus: null, overviewFrom: null, overviewSince: 0 },
        // page.gone: the Maintenance page is not in the document at all
        document: { getElementById: (id) => (id === 'maintenance-page' && !page.gone ? { classList: { contains: (name) => name === 'active' && page.open } } : null) },
        sessionStorage: { getItem: (key) => (key === 'loggedUser' ? page.user : null) },
        incidentsErrorStatus: null,
        incidentsFetch: (url) => { page.asked.push(url); return new Promise((resolve, reject) => { page.waiting.push({ resolve, reject }); }); },
        mtLoad: (source) => { page.loads.push('load ' + source); },
        loadIncidents: (force) => { page.loads.push('incidents ' + force); },
        mtPaint: () => { page.paints += 1; },
        mtLocalPaint: () => { page.panelPaints += 1; }
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(ASKS, ctx, { filename: 'maintenance.js' });
    page.ctx = ctx;
    page.mt = ctx.mt;
    page.sync = () => vm.runInContext('mtLocalSync()', ctx);
    // the state that mtPaint() works out from what the page holds now (the same line as in mtPaint)
    page.judge = () => vm.runInContext('mt.localMode = maintenanceLocal.judge(mt.localMode, mt.localVotes, mtLocalSigns())', ctx);
    // the quick question that is set: its wait, or null
    page.soon = () => { const timer = page.mt.localSoon ? page.timers.get(page.mt.localSoon) : null; return timer ? timer.ms : null; };
    page.fire = () => { const timer = page.timers.get(page.mt.localSoon); page.timers.delete(page.mt.localSoon); return timer.run(); };
    // the next waiting request gets its answer, and the page has dealt with it (a quick question hands back no promise)
    const settle = () => new Promise((done) => { setImmediate(done); });
    page.answer = async (run, local, data) => { page.waiting.shift().resolve(data || { success: true, local }); await run; await settle(); };
    page.fail = async (run, status) => { page.waiting.shift().reject(Object.assign(new Error('failed'), { status })); await run; await settle(); };
    return page;
}
// lists made inside the page are copied, so a strict compare does not trip over the page's own Array
const VOTE = (page) => Array.from(page.mt.localVotes, (v) => v.ok);

test('with no sign of a database fault the page never asks the route', QUICK, async () => {
    const page = pageThatAsks();
    page.mt.overview = { week: {}, line: [], lastRun: { steps: [{ key: 'db', state: 'ok' }] } };
    // an answer under 500 of the incident list or of the overview is no sign either
    page.ctx.incidentsErrorStatus = 429;
    await page.sync();
    page.mono += 60000;
    page.mt.failed = true;
    page.mt.failStatus = 429;
    await page.sync();
    assert.deepEqual(page.asked, []);
    assert.deepEqual([page.paints, page.timers.size], [0, 0]);
});

test('with a sign the page asks the one route, one request at a time, and not again before 9 s have passed', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    const first = page.sync();
    assert.deepEqual(page.asked, ['/api/admin/maintenance/local']);
    assert.equal(page.mt.localBusy, true);
    // a second round while the first request is still out sends nothing
    page.mono += 2000;
    await page.sync();
    assert.equal(page.asked.length, 1);
    await page.answer(first, reply(false, 0));
    assert.equal(page.mt.localBusy, false);
    // the age of the answer counts from the question, so a slow answer never reads newer than it is
    assert.equal(page.mt.localAt, 50000);
    assert.equal(page.paints, 1);
    assert.deepEqual(page.loads, []);
    // the time is counted from the moment of asking, not from the answer
    page.mono = 50000 + 8999;
    await page.sync();
    assert.equal(page.asked.length, 1);
    page.mono = 50000 + 9000;
    const second = page.sync();
    assert.equal(page.asked.length, 2);
    await page.answer(second, reply(false, 9));
    assert.deepEqual(page.loads, []);
});

test('the wait between two questions is counted on the steady clock, so a moved PC clock neither stops nor rushes them', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    await page.answer(page.sync(), reply(false, 0));
    // the PC clock is set 1 day ahead: no question goes out before 9 s on the steady clock
    page.t += 24 * 3600000;
    page.mono += 8999;
    await page.sync();
    assert.equal(page.asked.length, 1);
    // the PC clock is set 1 hour back: the question still goes out after 9 s
    page.t -= 25 * 3600000;
    page.mono += 1;
    await page.answer(page.sync(), reply(false, 9));
    assert.equal(page.asked.length, 2);
    assert.equal(page.mt.localAt, page.mono);
});

test('the page does not ask while another page is open, while signed out or before the Maintenance page is built', QUICK, async () => {
    for (const change of [(p) => { p.open = false; }, (p) => { p.user = null; }, (p) => { p.mt.built = false; }, (p) => { p.mt.localBusy = true; }, (p) => { p.gone = true; }]) {
        const page = pageThatAsks();
        page.ctx.incidentsErrorStatus = 500;
        change(page);
        await page.sync();
        assert.deepEqual(page.asked, []);
    }
});

test('the panel shows on the first failed answer only with a second sign, and an answer that disagrees is checked again at once', QUICK, async () => {
    const page = pageThatAsks();
    // an overview request that has been waiting more than 4 s is a reason to ask, but not a second vote
    page.mt.overviewSince = page.mono - 5000;
    await page.answer(page.sync(), reply(false, 0, { reuseMs: 5000 }));
    assert.deepEqual([page.mt.localMode, VOTE(page)], [null, [false]]);
    // the next question goes out once the route has a new answer, not after 9 s
    assert.equal(page.soon(), 5000);
    page.mono += 5000;
    const again = page.fire();
    assert.equal(page.asked.length, 2);
    await page.answer(again, reply(false, 5));
    assert.deepEqual([page.mt.localMode, VOTE(page)], ['down', [false, false]]);
    assert.equal(page.soon(), null, 'two answers that agree need no quick question');
    // a failed overview request is the second vote: one failed answer shows the panel then
    const other = pageThatAsks();
    Object.assign(other.mt, { failed: true, failStatus: 503 });
    await other.answer(other.sync(), reply(false, 0));
    assert.equal(other.mt.localMode, 'down');
});

test('the same answer handed out again is no second vote and sets no new quick question', QUICK, async () => {
    const page = pageThatAsks();
    page.mt.overviewSince = page.mono - 5000;
    await page.answer(page.sync(), reply(false, 0));
    assert.equal(page.soon(), 3000);
    page.mono += 3000;
    const again = page.fire();
    await page.answer(again, reply(false, 0));
    assert.deepEqual([page.mt.localMode, VOTE(page), page.soon()], [null, [false], null]);
});

test('an answer with no result clears the answer the page holds, and an answer with one is kept as it came', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    const first = reply(false, 0);
    await page.answer(page.sync(), first);
    assert.equal(page.mt.local, first);
    page.mono += 9000;
    await page.answer(page.sync(), null, { success: true });
    assert.equal(page.mt.local, null);
    assert.equal(page.mt.localAt, page.mono);
});

test('once the database answers again the panel waits for 2 answers and a fresh overview, asks the overview and the incidents once, and then ends', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    await page.answer(page.sync(), reply(false, 0));
    assert.equal(page.mt.localMode, 'down');
    // one good answer: the database comes and goes, and it is asked again once the route has a new answer
    page.mono += 9000;
    await page.answer(page.sync(), reply(true, 9));
    assert.equal(page.mt.localMode, 'mixed');
    assert.deepEqual(page.loads, []);
    assert.equal(page.soon(), 3000);
    page.mono += 3000;
    await page.answer(page.fire(), reply(true, 12));
    // two good answers in a row: the page reads what it could not read before
    assert.equal(page.mt.localMode, 'back');
    assert.deepEqual(page.loads, ['load overview', 'incidents true']);
    const second = page.mono;
    // the reads come back whole: the next paint ends the panel
    page.mono += 400;
    Object.assign(page.mt, { overview: { week: {}, line: [] }, failed: false, failStatus: null, overviewFrom: second + 1 });
    page.ctx.incidentsErrorStatus = null;
    assert.equal(page.judge(), null);
    // with no sign left the page stops asking
    page.mono += 600000;
    await page.sync();
    assert.equal(page.asked.length, 3);
    assert.deepEqual(page.loads, ['load overview', 'incidents true']);
});

test('a database that answers while the incident list fails with a server error keeps a panel that names that list', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    page.mt.overview = { week: {}, line: [] };
    await page.answer(page.sync(), reply(true, 0));
    assert.equal(page.mt.localMode, 'partial');
    assert.deepEqual(page.loads, [], 'nothing is asked again for a panel that never had a failed answer');
    assert.deepEqual(Array.from(vm.runInContext('maintenanceLocal.unread(mtLocalSigns())', page.ctx)), ['the incident list']);
    // the list is read again: the panel ends
    page.ctx.incidentsErrorStatus = null;
    assert.equal(page.judge(), null);
});

test('an overview with only one part that could not be read makes the page ask, and a database that answers gives a panel that names that part', QUICK, async () => {
    for (const [part, name] of [['week', 'the 7 day record'], ['line', 'the timeline of the past 7 days']]) {
        const page = pageThatAsks();
        page.mt.overview = Object.assign({ week: {}, line: [], lastRun: { steps: [{ key: 'db', state: 'ok' }] } }, { [part]: null });
        const run = page.sync();
        assert.deepEqual(page.asked, ['/api/admin/maintenance/local'], part);
        await page.answer(run, reply(true, 0));
        assert.equal(page.mt.localMode, 'partial', part);
        assert.deepEqual(Array.from(vm.runInContext('maintenanceLocal.unread(mtLocalSigns())', page.ctx)), [name]);
        // the part is read again: the panel ends
        page.mt.overview[part] = part === 'week' ? {} : [];
        assert.equal(page.judge(), null, part);
    }
});

test('a request to the route that fails keeps the last answer and its votes, sets no quick question, and the page waits 9 s before it asks again', QUICK, async () => {
    const page = pageThatAsks();
    page.ctx.incidentsErrorStatus = 500;
    await page.answer(page.sync(), reply(false, 0));
    const answer = page.mt.local, cameAt = page.mt.localAt, votes = page.mt.localVotes;
    page.mono += 9000;
    await page.fail(page.sync(), 500);
    assert.equal(page.mt.local, answer);
    assert.equal(page.mt.localAt, cameAt, 'the age of the kept answer goes on counting from when it came');
    assert.deepEqual([page.mt.localVotes, page.mt.localMode, page.soon()], [votes, 'down', null]);
    assert.equal(page.mt.localBusy, false);
    assert.deepEqual(page.loads, []);
    page.mono += 8999;
    await page.sync();
    assert.equal(page.asked.length, 2);
    page.mono += 1;
    page.sync();
    assert.equal(page.asked.length, 3);
});

test('an answer that says signed out clears the panel and its quick question, and leaves the page to the sign in screen', QUICK, async () => {
    const page = pageThatAsks();
    // a route that hands out its answer for 20 s: the quick question still waits when the 9 s round asks
    page.mt.overviewSince = page.mono - 5000;
    await page.answer(page.sync(), reply(false, 0, { reuseMs: 20000 }));
    assert.equal(page.soon(), 20000);
    const paints = page.paints;
    page.mono += 9000;
    await page.fail(page.sync(), 401);
    assert.deepEqual([page.mt.local, page.mt.localVotes.length, page.mt.localMode, page.mt.localSoon, page.timers.size], [null, 0, null, 0, 0]);
    assert.equal(page.mt.localBusy, false);
    assert.equal(page.paints, paints, 'the whole page is not painted again for an admin who is signed out');
    assert.equal(page.panelPaints, 1);
    assert.deepEqual(page.loads, []);
});

test('the waits of the page can be set for a test, and the page reads them on every question', QUICK, async () => {
    const page = pageThatAsks();
    const waits = vm.runInContext('maintenanceLocal.waits', page.ctx);
    waits.every = 10;
    page.ctx.incidentsErrorStatus = 500;
    await page.answer(page.sync(), reply(false, 0));
    page.mono += 10;
    page.sync();
    assert.equal(page.asked.length, 2);
});

// loadIncidents() of incidents.js, with stand-ins for the requests and the page parts it draws
function incidentList() {
    // the Maintenance page is open, and no other page part is there
    const open = { classList: { contains: (name) => name === 'active' } };
    const ctx = vm.createContext({ document: { addEventListener() {}, getElementById: (id) => (id === 'maintenance-page' ? open : null) }, window: {}, console: { warn() {}, log() {}, debug() {} }, setTimeout, clearTimeout });
    vm.runInContext(read('incidents.js'), ctx, { filename: 'incidents.js' });
    const list = { next: null };
    ctx.incidentsFetchStandIn = (url) => list.next(url);
    vm.runInContext('incidentsFetch = incidentsFetchStandIn; renderIncidents = () => {}; renderIncidentsBadge = () => {};', ctx);
    list.load = async (next) => { list.next = next; await vm.runInContext('loadIncidents(true)', ctx); return vm.runInContext('incidentsErrorStatus', ctx); };
    return list;
}

test('the incident list keeps the status of its last failed load for the database panel, and a good load clears it', QUICK, async () => {
    const list = incidentList();
    const fail = (status) => () => Promise.reject(Object.assign(new Error('failed'), { status }));
    const good = (url) => Promise.resolve(url.includes('/status') ? { success: true, status: {} } : { success: true, incidents: [] });
    assert.equal(await list.load(fail(500)), 500);
    assert.equal(await list.load(good), null);
    assert.equal(await list.load(fail(429)), 429);
    assert.equal(await list.load(fail(undefined)), null, 'a request with no answer at all has no status');
    assert.equal(await list.load(fail(503)), 503);
    assert.equal(await list.load(good), null);
});

// ---- "none" about a list that could not be read ----

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const { withReadiness } = require('./helpers/readiness');
const mv = vm.runInThisContext(`${read('maintenanceVerdict.js')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });
const NOW = Date.parse('2026-12-05T06:00:00Z');
const okSteps = () => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 20, summary: '', detail: key === 'start' ? { open: true, opensAt: null } : undefined }));
const overview = (more, now = NOW) => withReadiness(Object.assign({ state: 'ok', note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: new Date(NOW + 3 * MIN).toISOString(),
    lastRun: { at: new Date(NOW - 2 * MIN).toISOString(), trigger: 'timer', state: 'ok', steps: okSteps() } }, more), { now });
const kioskSilent = { kioskServer: { answers: false, open: true, checkedAt: new Date(NOW - 4 * MIN).toISOString(), stale: false } };

// the incident part of the page (maintenanceIncidents.js) with stand-ins for the page parts it writes to
function incidentsPage(panel = true) {
    const el = () => ({ innerHTML: '', textContent: '', hidden: false, dataset: {}, classList: { remove() {}, add() {}, toggle() {} }, contains: () => false, querySelector: () => null, querySelectorAll: () => [] });
    const parts = { 'mt-feed-list': el(), 'mt-f-tag': el(), 'mt-f-title': el(), 'mt-f-sub': el(), 'mt-f-body': el(), 'mt-f-foot': el() };
    const page = { parts, on: false };
    const ctx = vm.createContext({
        document: { activeElement: null, getElementById: (id) => (page.on ? parts[id] || null : null) },
        maintenanceDependencies: globalThis.maintenanceDependencies, incidentText: String, escapeHtml,
        incidentsList: [], incidentsError: null, incidentsLoadedAt: 0, incidentsDetail: new Map(),
        incidentIsOpen: (incident) => incident.status === 'open' || incident.status === 'acknowledged', INCIDENT_RANK: { critical: 0, warn: 1, info: 2 },
        MT_NODES: { database: { name: 'Database', steps: ['db', 'questions', 'save'] } },
        mt: { failed: false, overview: null, health: [], checking: false, local: null }
    });
    vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    if (panel) vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    // the script binds itself to the page only when the page parts are there, so it loads with none
    vm.runInContext(read('maintenanceIncidents.js'), ctx, { filename: 'maintenanceIncidents.js' });
    page.on = true;
    page.ctx = ctx;
    page.run = (code) => vm.runInContext(code, ctx);
    return page;
}
const kioskIncident = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: new Date(Date.now() - 10 * MIN).toISOString() };
const LOST = 'Could not list the incidents';

test('before the first load and after a failed load, the page never works out that no kiosk incident is open', () => {
    const page = incidentsPage();
    assert.equal(page.run('mtKioskDown()'), undefined, 'nothing was read yet');
    page.ctx.incidentsLoadedAt = Date.now();
    assert.equal(page.run('miListStale()'), false);
    assert.equal(page.run('mtKioskDown()'), null, 'a list that was read and holds none says none');
    page.ctx.incidentsError = LOST;
    assert.equal(page.run('miListStale()'), true);
    assert.equal(page.run('mtKioskDown()'), undefined, 'a list that could not be read again cannot say none');
    // an incident that the older list holds is still shown
    page.ctx.incidentsList = [kioskIncident];
    assert.equal(page.run('mtKioskDown()').id, 7);
    // unless the newer status says that it is not there or not found any more
    const mark = (kioskDown) => { page.ctx.mt.overview = { kioskDown }; return page.run('mtKioskDown()'); };
    assert.deepEqual([mark({ id: 7, gone: false }).id, mark({ id: 7, gone: true }), mark(null)], [7, undefined, undefined]);
    page.ctx.mt.overview = null;
    page.ctx.incidentsList = [Object.assign({}, kioskIncident, { test: true })];
    assert.equal(page.run('mtKioskDown()'), undefined);
    page.ctx.incidentsError = null;
    assert.equal(page.run('mtKioskDown()'), null);
});

test('the band does not say that no incident is open for a silent kiosk server when the list could not be read', () => {
    const read1 = mv.verdict(overview(kioskSilent), { now: NOW, kiosk: null });
    assert.equal(read1.sub, 'No incident is open for it. Checked 4 min ago.');
    const lost = mv.verdict(overview(kioskSilent), { now: NOW, kiosk: undefined, kioskUnread: true });
    assert.deepEqual([lost.s, lost.text], ['warn', 'Visitors can sign off, but the kiosk server is not answering.']);
    assert.equal(lost.sub, 'Whether an incident is open for it could not be read just now. Checked 4 min ago.');
    // the mark of the status route counts again while the list cannot be read
    const marked = Object.assign(overview(kioskSilent), { kioskDown: { id: 7, since: new Date(NOW - 10 * MIN).toISOString() } });
    assert.equal(mv.verdict(marked, { now: NOW, kiosk: undefined, kioskUnread: true }).s, 'fault');
    assert.notEqual(mv.verdict(marked, { now: NOW, kiosk: null }).s, 'fault');
    // a reason that is known stays
    assert.match(mv.verdict(overview(Object.assign({ alarms: 'detection-off' }, kioskSilent)), { now: NOW, kioskUnread: true }).sub, /Anomaly detection is off, so no incident opens\./);
    // and the page hands over what it knows about the list
    assert.ok(read('maintenance.js').includes('const kioskUnread = typeof miListStale === \'function\' && miListStale();'));
    assert.ok(read('maintenance.js').includes('checking: mt.checking, kiosk, kioskUnread, open, mayOpen: '));
});

test('the feed says that it could not be read, not that nothing happened yet, when the list could not be read', () => {
    const page = incidentsPage();
    const feed = page.parts['mt-feed-list'];
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mtPaintFeed()');
    assert.equal(feed.innerHTML, '<p class="mt-soft">Nothing yet. The faults the kiosk finds show here, with how each one ended.</p>');
    page.ctx.incidentsError = LOST;
    page.run('mtPaintFeed()');
    assert.equal(feed.innerHTML, '<p class="mt-soft">Could not be read just now.</p>');
});

test('the panel of a map box says that its past faults could not be read, not that there were none, and does not call a silent database working', () => {
    const page = incidentsPage();
    const body = page.parts['mt-f-body'], tag = page.parts['mt-f-tag'];
    const fault = { dataset: {}, classList: { remove() {} } };
    page.ctx.fault = fault;
    page.ctx.mt.overview = overview();
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mi.part = "database"; miPartView(fault)');
    assert.ok(body.innerHTML.includes('<p class="mt-soft">No faults in the past 7 days.</p>'));
    assert.ok(body.innerHTML.includes('<b>Nothing flagged.</b> Its last check passed.'));
    assert.equal(tag.innerHTML, '<i></i>Nothing flagged');
    page.ctx.incidentsError = LOST;
    page.run('miPartView(fault)');
    assert.ok(body.innerHTML.includes('<p class="mt-soft">Its faults of the past 7 days could not be read just now.</p>'));
    assert.ok(!body.innerHTML.includes('No faults in the past 7 days.'));
    // one failed answer with no second sign does not show the panel yet, so the box keeps its words
    page.ctx.mt.local = down();
    page.ctx.mt.localMode = null;
    page.run('miPartView(fault)');
    assert.ok(body.innerHTML.includes('<b>Nothing flagged.</b> Its last check passed.'));
    // the panel shows: the database is not reachable, while the last path check still shows it passed
    page.ctx.mt.localMode = 'down';
    page.run('miPartView(fault)');
    assert.ok(!body.innerHTML.includes('Its last check passed.'));
    assert.ok(body.innerHTML.includes('<b>Flagged:</b> not reachable, the database did not answer the last time the admin server asked it'));
    assert.equal(tag.innerHTML, '<i></i>Flagged');
    assert.equal(fault.dataset.tone, 'amber');
});

test('the panel of a map box still opens on a page that did not load the panel script', () => {
    const page = incidentsPage(false);
    assert.equal(page.run('typeof maintenanceLocal'), 'undefined');
    page.ctx.fault = { dataset: {}, classList: { remove() {} } };
    page.ctx.mt.overview = overview();
    page.ctx.incidentsLoadedAt = Date.now();
    page.run('mi.part = "database"; miPartView(fault)');
    assert.ok(page.parts['mt-f-body'].innerHTML.includes('<b>Nothing flagged.</b> Its last check passed.'));
    assert.equal(page.parts['mt-f-tag'].innerHTML, '<i></i>Nothing flagged');
});

// ---- the page around the panel ----

const PAGE = read('maintenance.js');
// one top level function of maintenance.js, as it is written there
const cut = (name) => new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(PAGE)[0];
// an overview whose last path check ran 2 minutes before the real clock, so the page's own clock words fit
const freshRun = (state = 'ok', steps = okSteps()) => overview({ state, nextRunAt: new Date(Date.now() + 3 * MIN).toISOString(),
    lastRun: { at: new Date(Date.now() - 2 * MIN).toISOString(), trigger: 'timer', state, steps } }, Date.now());

test('the band of a silent kiosk server can be worked out when the page hands over no options', () => {
    const silent = { kioskServer: { answers: false, open: true, checkedAt: new Date(Date.now() - 4 * MIN).toISOString(), stale: false } };
    const said = mv.verdict(Object.assign(freshRun(), silent));
    assert.deepEqual([said.s, said.text], ['warn', 'Visitors can sign off, but the kiosk server is not answering.']);
    assert.match(said.sub, /^No incident is open for it\. Checked 4 min ago\.$/);
});

// mtPaint() of maintenance.js with stand-ins for the page parts it writes to and for the painters it calls
function pageThatPaints() {
    const el = () => { const e = { dataset: {}, textContent: '', innerHTML: '', title: '', said: {}, classList: { toggle() {} }, setAttribute(key, value) { e.said[key] = value; } }; return e; };
    const pair = () => Object.assign(el(), { firstChild: el(), lastChild: el() });
    const each = () => new Proxy({}, { get: (all, key) => all[key] || (all[key] = pair()) });
    const page = { ids: each(), icon: el(), dots: [], syncs: 0, panelPaints: 0 };
    page.el = { band: pair(), node: each(), line: each(), edge: each(), when: el() };
    const ctx = vm.createContext({
        maintenanceDependencies: globalThis.maintenanceDependencies, escapeHtml,
        document: { getElementById: (id) => page.ids[id] }, incidentsPageOpen: () => true,
        mt: { built: true, loaded: true, failed: false, failStatus: null, overview: freshRun(), overviewFrom: null, overviewSince: 0, health: [], checking: false,
            local: null, localVotes: [], localMode: null, el: page.el, subHtml: null },
        performance: { now: () => 50000 },
        MT_NODES: { database: { name: 'Database', steps: ['db', 'questions', 'save'] } }, MT_EDGE_STEPS: {},
        mtQ: () => page.icon, uiIcon: (name) => 'icon ' + name,
        mtPaintSteps: (cards) => { page.cards = cards; }, mtPaintLive() {}, mtTwinRepaint() {},
        mtPaintDot: (v) => { page.dots.push(v); }, mtLocalPaint: () => { page.panelPaints += 1; }, mtLocalSync: () => { page.syncs += 1; }
    });
    vm.runInContext(`${read('maintenanceVerdict.js')}\nglobalThis.maintenanceVerdict = maintenanceVerdict;`, ctx, { filename: 'maintenanceVerdict.js' });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(['mtNow', 'mtLocalSigns', 'mtStepCards', 'mtVerdict', 'mtPaintBandAct', 'mtTwinLargeSay', 'mtPaint'].map(cut).join('\n'), ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.paint = () => vm.runInContext('mtPaint()', ctx);
    page.run = (code) => vm.runInContext(code, ctx);
    page.give = (name, value) => { ctx[name] = value; };
    return page;
}

test('a band sentence that moves under the database sentence is written as text, never as HTML', () => {
    const page = pageThatPaints();
    // the sentence of an open incident, which the page normally writes as text, with the line under it that is already HTML
    page.give('mtBandExtra', () => ({ text: 'Open: <img src=x onerror=alert(1)> & more', sub: '<a href="#i">See it</a>' }));
    page.mt.failed = true;
    page.mt.live = {}; // the PC readings still come, so the server is not silent
    page.mt.local = down();
    page.mt.localMode = 'down';
    page.paint();
    assert.equal(page.ids['mt-verdict'].textContent, 'Visitors may not be able to sign off: the database is not reachable.');
    assert.equal(page.ids['mt-verdict-sub'].innerHTML, 'Open: &lt;img src=x onerror=alert(1)&gt; &amp; more <a href="#i">See it</a>');
});

test('while the panel shows, the band, the header dot, the Database box and the live map say that the database is not reachable', () => {
    const page = pageThatPaints();
    const box = () => [page.el.node.database.dataset.s, page.el.line.database.textContent];
    page.paint();
    assert.equal(page.el.band.dataset.s, 'ok');
    assert.equal(page.ids['mt-verdict'].textContent, 'Visitors can sign off.');
    const fine = box();
    assert.equal(fine[0], 'ok');
    assert.equal(page.dots[0].s, 'ok');
    // one failed answer with no second sign: no panel yet, so the band keeps the words of the path check
    page.mt.local = down();
    page.paint();
    assert.equal(page.el.band.dataset.s, 'ok');
    page.mt.localMode = 'down';
    page.paint();
    assert.equal(page.el.band.dataset.s, 'warn');
    assert.equal(page.icon.innerHTML, 'icon alert');
    assert.deepEqual([page.ids['mt-pill'].dataset.s, page.ids['mt-pill-word'].textContent], ['warn', 'Needs a look']);
    assert.equal(page.ids['mt-verdict'].textContent, 'Visitors may not be able to sign off: the database is not reachable.');
    assert.match(page.ids['mt-verdict-sub'].innerHTML, /^The last visitor path check passed\./);
    assert.deepEqual(box(), ['warn', 'Not reachable']);
    assert.equal(page.el.node.database.said['aria-label'], 'Database: Not reachable');
    assert.equal(page.mt.twinIn.nodes.database.s, 'warn', 'the live map gets the same box');
    const dot = page.dots[2];
    assert.deepEqual([dot.s, dot.base, dot.dot, dot.pill, dot.text], ['warn', 'warn', 'Database not reachable', 'Needs a look', 'Visitors may not be able to sign off: the database is not reachable.']);
    // every paint brings the panel up to date and lets the page ask the route again when that is due
    assert.deepEqual([page.panelPaints, page.syncs], [3, 3]);
    // the database answers again and the panel has ended: the page says what the path check says, as before
    page.mt.local = up();
    page.mt.localMode = null;
    page.paint();
    assert.equal(page.el.band.dataset.s, 'ok');
    assert.equal(page.ids['mt-verdict'].textContent, 'Visitors can sign off.');
    assert.deepEqual(box(), fine);
    assert.deepEqual([page.dots[3].s, page.dots[3].text], ['ok', 'Visitors can sign off.']);
});

test('a fault that the path check found keeps its own sentence, colour and box while the panel shows', () => {
    const steps = okSteps().map((step) => (step.key === 'db' ? Object.assign(step, { state: 'down', ms: null, summary: 'The database did not answer: ECONNREFUSED' }) : step));
    const said = (local) => {
        const page = pageThatPaints();
        page.mt.overview = freshRun('down', steps);
        page.mt.local = local;
        page.mt.localMode = local ? 'down' : null;
        page.paint();
        return [page.el.band.dataset.s, page.ids['mt-verdict'].textContent, page.ids['mt-pill-word'].textContent, page.el.node.database.dataset.s, page.el.line.database.textContent, page.dots[0].s, page.dots[0].text];
    };
    const alone = said(null);
    assert.deepEqual([alone[0], alone[3], alone[5]], ['fault', 'fail', 'fault']);
    assert.deepEqual(said(down()), alone);
});

test('a database that answers while a part of the page could not be read never reads as all working', () => {
    const cases = [
        [(page) => { page.mt.overview = Object.assign(freshRun(), { week: null, line: [] }); }, 'The database answered a short check, but the page could not read the 7 day record.'],
        [(page) => { page.mt.overview = Object.assign(freshRun(), { week: {}, line: [] }); page.give('incidentsErrorStatus', 503); }, 'The database answered a short check, but the page could not read the incident list.']
    ];
    for (const [change, lead] of cases) {
        const page = pageThatPaints();
        change(page);
        // one passed answer and no state yet: the paint works the state out from what the page holds
        page.mt.local = up();
        page.mt.localVotes = [{ at: Date.parse(AT), seen: 50000, ok: true }];
        page.paint();
        assert.equal(page.mt.localMode, 'partial');
        assert.equal(page.el.band.dataset.s, 'warn');
        assert.equal(page.ids['mt-verdict'].textContent, 'The database answers, but parts of this page could not be read.');
        assert.equal(page.ids['mt-pill-word'].textContent, 'Needs a look');
        assert.deepEqual([page.el.node.database.dataset.s, page.el.line.database.textContent], ['warn', 'Parts not read']);
        assert.deepEqual([page.dots[0].s, page.dots[0].dot], ['warn', 'Parts of the page could not be read']);
        for (const text of [page.ids['mt-verdict'].textContent, page.ids['mt-pill-word'].textContent, page.dots[0].text, page.dots[0].pill]) {
            assert.ok(!/Ready|can sign off|checks pass/.test(text), text);
        }
        // the panel names the part, with the same line that mtLocalPaint() uses
        assert.equal(page.run('maintenanceLocal.view(mt.local, { mode: mt.localMode, unread: maintenanceLocal.unread(mtLocalSigns()) }).lead[0]'), lead);
    }
});

// mtLocalPaint() of maintenance.js with the real panel module and a stand-in for the panel's place on the page
function pageWithPanel() {
    // page.t: the clock of the PC, which can be moved; page.mono: the steady clock of the page
    const page = { t: 2000000, mono: 80000, writes: 0, html: '' };
    class Clock extends Date { static now() { return page.t; } }
    page.box = { hidden: true, said: {}, setAttribute(key, value) { page.box.said[key] = value; }, get innerHTML() { return page.html; }, set innerHTML(html) { page.html = html; page.writes += 1; } };
    const ctx = vm.createContext({
        Date: Clock, escapeHtml,
        performance: { now: () => page.mono },
        // page.gone: the document has no place for the panel
        document: { getElementById: (id) => (id === 'mt-local' && !page.gone ? page.box : null) },
        mt: { local: null, localAt: 0, localHtml: '', localMode: null, localVotes: [], overview: null, failed: false, failStatus: null, overviewFrom: null, overviewSince: 0 },
        incidentsErrorStatus: null,
        miAt: (iso) => 'at T ' + iso.slice(11, 16)
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(['mtNow', 'mtLocalSigns', 'mtLocalPaint'].map(cut).join('\n'), ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.paint = () => vm.runInContext('mtLocalPaint()', ctx);
    // the route's answer and the state the page worked out for it
    page.show = (local, mode) => { page.mt.local = local; page.mt.localMode = mode; };
    return page;
}

test('the panel is on the page only while its state says so, with its ages counted on the steady clock and the page\'s clock words', () => {
    const page = pageWithPanel();
    page.paint();
    assert.deepEqual([page.box.hidden, page.html, page.writes], [true, '', 0]);
    // one failed answer with no state yet: no panel
    page.show(down(), null);
    page.paint();
    assert.deepEqual([page.box.hidden, page.html, page.writes], [true, '', 0]);
    page.show(down({ preserved: folder({ total: 1, shown: [copy({ finalisedAt: null, episodeStart: null })] }) }), 'down');
    page.mt.localAt = page.mono - MIN;
    page.paint();
    assert.equal(page.box.hidden, false);
    assert.equal(page.box.said['aria-label'], 'Database not reachable');
    assert.ok(page.html.startsWith('<div class="mt-local-top"><h3>Database not reachable</h3><p>The database refused the connection. Checked 1 min ago.</p>'));
    assert.ok(page.html.includes('<span>Opened at T 05:40. Saved at T 05:45.</span>'));
    // the same words are not written to the page twice, and a later minute is
    page.paint();
    assert.equal(page.writes, 1);
    page.mono += MIN;
    page.paint();
    assert.equal(page.writes, 2);
    assert.ok(page.html.includes('Checked 2 min ago.'));
    assert.ok(page.html.includes('<p class="mt-soft">This panel could not be updated for 2 min. The page keeps trying.</p>'));
    assert.ok(page.html.includes('This may not be how it is now.'));
    // the PC clock is moved 1 day ahead and then 1 hour back: the ages do not move with it
    const html = page.html;
    for (const jump of [24 * 3600000, -25 * 3600000]) {
        page.t += jump;
        page.paint();
        assert.deepEqual([page.html, page.writes], [html, 2]);
    }
    // an answer that just came: no warning about its age
    page.mt.localAt = page.mono;
    page.paint();
    assert.ok(!page.html.includes('could not be updated'));
    assert.ok(!page.html.includes('This may not be how it is now.'));
    // the state ends the panel, whatever the last answer was
    for (const local of [up(), null, down()]) {
        page.show(down(), 'down');
        page.paint();
        assert.equal(page.box.hidden, false);
        page.show(local, null);
        page.paint();
        assert.deepEqual([page.box.hidden, page.html], [true, '']);
    }
    // a document with no place for the panel is left alone
    const bare = pageWithPanel();
    bare.gone = true;
    bare.show(down(), 'down');
    bare.paint();
    assert.deepEqual([bare.writes, bare.box.hidden], [0, true]);
});

test('the panel of a database that answers names the parts of the page that could not be read', () => {
    const page = pageWithPanel();
    page.show(up(), 'partial');
    page.mt.localAt = page.mono;
    page.mt.overview = { week: null, line: [] };
    page.paint();
    assert.equal(page.box.hidden, false);
    assert.equal(page.box.said['aria-label'], 'Parts of the page could not be read');
    assert.ok(page.html.includes('The database answered a short check, but the page could not read the 7 day record.'));
    assert.ok(!/Ready|can sign off|checks pass/.test(page.html));
});

// mtLoad(), mtLocalSync() and the 5 s round of maintenance.js together, with a clock and requests that the test holds
function pageThatPolls() {
    const page = { t: 5000000, mono: 90000, asked: [], waiting: {}, rounds: [], timers: 0, open: true, user: 'admin', paints: 0, panelPaints: 0 };
    class Clock extends Date { static now() { return page.t; } }
    const ctx = vm.createContext({
        Date: Clock, mtTimer: null, mtTick: 0,
        performance: { now: () => page.mono },
        mt: { built: true, loaded: false, busy: {}, local: null, localAt: 0, localAsked: -Infinity, localBusy: false, localVotes: [], localMode: null, localSoon: 0,
            overview: null, failed: false, failStatus: null, failText: '', overviewFrom: null, overviewSince: 0, asks: {} },
        setInterval: (run, ms) => { page.rounds.push({ run, ms }); return 1; },
        setTimeout: () => { page.timers += 1; return page.timers; }, clearTimeout() {},
        document: { getElementById: (id) => (id === 'maintenance-page' ? { classList: { contains: (name) => name === 'active' && page.open } } : null) },
        sessionStorage: { getItem: (key) => (key === 'loggedUser' ? page.user : null) },
        incidentsErrorStatus: null,
        incidentsFetch: (url) => { page.asked.push(url); return new Promise((resolve, reject) => { page.waiting[url] = { resolve, reject }; }); },
        loadIncidents() {}, mtPaintLive() {},
        mtPaint: () => { page.paints += 1; }, mtLocalPaint: () => { page.panelPaints += 1; }
    });
    vm.runInContext(read('maintenanceLocal.js'), ctx, { filename: 'maintenanceLocal.js' });
    vm.runInContext(['mtNow', 'mtLocalSigns', 'mtAsk', 'mtLost', 'mtDatabaseTurned', 'mtLoad', 'mtLocalSync', 'startMaintenancePolling'].map(cut).join('\n'), ctx, { filename: 'maintenance.js' });
    page.mt = ctx.mt;
    page.run = (code) => vm.runInContext(code, ctx);
    page.asks = (url) => page.asked.filter((asked) => asked === url).length;
    return page;
}
const OVERVIEW = '/api/admin/maintenance/overview', LOCAL = '/api/admin/maintenance/local';

test('an overview request that hangs is noticed by the 5 s round, and a second call does not start its waiting time again', QUICK, async () => {
    const page = pageThatPolls();
    page.run('startMaintenancePolling()');
    assert.deepEqual(page.rounds.map((round) => round.ms), [5000]);
    const round = page.rounds[0].run;
    const load = page.run('mtLoad("overview")');
    assert.equal(page.mt.overviewSince, page.mono);
    const since = page.mono;
    // 4 s of waiting is not yet a sign, also when the PC clock jumps 1 hour on in between
    page.mono += 4000;
    page.t += 3600000;
    round();
    assert.equal(page.asks(LOCAL), 0);
    assert.equal(page.panelPaints, 1, 'the round moves the ages in the panel on');
    // the second round asks the overview again, which joins the request that is still out
    page.mono += 1000;
    round();
    assert.equal(page.asks(OVERVIEW), 1);
    assert.equal(page.mt.overviewSince, since);
    assert.equal(page.asks(LOCAL), 1, 'the hanging request is a sign, with no repaint in between');
    assert.equal(page.paints, 0);
    // the request ends: it no longer counts as waiting, and the panel knows when it was asked
    page.waiting[OVERVIEW].resolve({ success: true, overview: { week: {}, line: [] } });
    await load;
    assert.deepEqual([page.mt.overviewSince, page.mt.loaded, page.mt.failed, page.mt.failStatus, page.mt.overviewFrom], [0, true, false, null, since]);
});

test('an overview request that fails with a server error stops counting as waiting and becomes a sign of its own', QUICK, async () => {
    const page = pageThatPolls();
    const load = page.run('mtLoad("overview")');
    const from = page.mono;
    page.mono += 700;
    page.waiting[OVERVIEW].reject(Object.assign(new Error('Could not load the overview'), { status: 500 }));
    await load;
    assert.deepEqual([page.mt.overviewSince, page.mt.loaded, page.mt.failed, page.mt.failStatus, page.mt.overviewFrom], [0, true, true, 500, from]);
    page.run('startMaintenancePolling()');
    page.rounds[0].run();
    assert.equal(page.asks(LOCAL), 1);
});

test('an overview request that fails with too many requests or another answer under 500 is no sign', QUICK, async () => {
    for (const status of [429, 403]) {
        const page = pageThatPolls();
        const load = page.run('mtLoad("overview")');
        page.waiting[OVERVIEW].reject(Object.assign(new Error('Too many requests'), { status }));
        await load;
        assert.deepEqual([page.mt.failed, page.mt.failStatus], [true, status]);
        page.run('startMaintenancePolling()');
        page.rounds[0].run();
        assert.equal(page.asks(LOCAL), 0, String(status));
    }
});

test('the 5 s round asks nothing while another page is open or nobody is signed in', QUICK, () => {
    for (const change of [(p) => { p.open = false; }, (p) => { p.user = null; }]) {
        const page = pageThatPolls();
        page.mt.failed = true;
        change(page);
        page.run('startMaintenancePolling()');
        page.rounds[0].run();
        assert.deepEqual([page.asked, page.panelPaints], [[], 0]);
    }
});
// <Jun Kai end>
