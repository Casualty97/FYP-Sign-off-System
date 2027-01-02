// Owner: Role 3, Jun Kai.
// Unit tests for backend/features/trace/waitingFile.js: the tries of visitors that wait for the database are not forgotten when the
// server starts again. A server of its own (helpers/waitingServer.js) is killed at every step, and the table that is counted is here,
// outside of it: no try is there twice, and none that nobody made. Run: npm run test:unit
// <Jun Kai start>
const { it, after } = require('node:test');
const test = (name, work) => it(name, { timeout: 45000 }, work); // a server that never does what is waited for fails its test, and the others go on
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { until } = require('./helpers/until');
const { createWaitingFile, FIELDS, MAX_BYTES } = require('../../backend/features/trace/waitingFile');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'waiting-sign-offs-'));
const servers = new Set();
after(() => { for (const child of servers) child.kill('SIGKILL'); fs.rmSync(root, { recursive: true, force: true }); });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let folders = 0;

// What submission_traces does with the statements of the recorder. down: MySQL is away, silent: it does not answer
function openPlace(server = 'main') {
    const place = { dir: path.join(root, String(++folders)), rows: [], down: false, silent: false, asked: [], inserts: 0, killAt: 0, at: Date.now() - 60000 };
    place.file = path.join(place.dir, `waiting-sign-offs-${server}.json`);
    fs.mkdirSync(place.dir);
    const ms = (date) => date?.getTime() ?? null;
    place.answer = (sql, params) => {
        const { rows } = place;
        if (/^INSERT INTO submission_traces \(feedback_id, server/.test(sql)) {
            const [feedbackId, name, source, receivedAt, lineMs, gateMs, saveMs, replyMs, , outcome, , emailState, emailMs, visit] = params;
            const row = { feedbackId, server: name, source, at: ms(receivedAt), lineMs, gateMs, saveMs, replyMs, outcome, emailState, emailMs, visit }, old = feedbackId ? rows.findIndex((other) => other.feedbackId === feedbackId) : -1;
            if (old >= 0) rows[old] = row; else rows.push(row);
            place.inserts++;
            return [];
        }
        if (/^SELECT 1 FROM submission_traces WHERE feedback_id = \? AND received_at >= \? LIMIT 1$/.test(sql)) return rows.filter((row) => row.feedbackId === params[0] && row.at >= ms(params[1]));
        if (/OR outcome = 'saved_late' OR \(\? = 'save_unknown' AND line_ms <=> \?\)\) LIMIT 1$/.test(sql)) return rows.filter((row) => row.server === params[0] && row.at === ms(params[1]) && (row.outcome === 'saved_late' || (params[7] === 'save_unknown' && row.lineMs === params[8]) || (!row.feedbackId && [row.outcome, row.lineMs, row.gateMs, row.saveMs, row.replyMs].every((value, i) => value === params[i + 2]))));
        if (/^SELECT 1 FROM submission_traces WHERE feedback_id IS NULL/.test(sql)) return rows.filter((row) => !row.feedbackId && row.server === params[0] && row.at === ms(params[1]) && row.outcome === params[2] && row.lineMs === params[3]);
        if (/^DELETE FROM submission_traces WHERE feedback_id IS NULL AND outcome = 'client_gone'/.test(sql)) {
            const at = rows.findIndex((row) => !row.feedbackId && row.outcome === 'client_gone' && row.server === params[0] && row.at === ms(params[1]));
            if (at >= 0) rows.splice(at, 1);
            return [];
        }
        assert.match(sql, /^UPDATE submission_traces SET email_/, 'a statement that this table does not know');
        return [];
    };
    // the feedback ids and the numbers of the tries in the table, sorted
    place.tries = () => place.rows.map((row) => row.at - place.at).sort((a, b) => a - b);
    place.saved = () => (fs.existsSync(place.file) ? JSON.parse(fs.readFileSync(place.file, 'utf8')).rows : []);
    place.start = async ({ open = true } = {}) => {
        const child = fork(path.join(__dirname, 'helpers', 'waitingServer.js'), [place.dir, server], { serialization: 'advanced', silent: true }), waits = new Map();
        servers.add(child);
        let id = 0;
        const gone = new Promise((resolve) => child.once('exit', (code) => { servers.delete(child); resolve(code); }));
        const ready = new Promise((resolve) => child.on('message', async (message) => {
            if (message.ready) return resolve();
            if (message.did) return waits.get(message.did)(message.result);
            place.asked.push(message.sql);
            if (place.silent) return;
            const rows = place.down ? null : place.answer(message.sql, message.params);
            if (place.killAt && /^INSERT/.test(message.sql) && place.inserts === place.killAt) return child.kill('SIGKILL'); // it is in the table, and nobody hears it
            if (place.slowMs) await wait(place.slowMs);
            child.send(rows ? { answer: message.ask, rows: rows.length ? [{ 1: 1 }] : [] } : { answer: message.ask, error: 'ECONNREFUSED' }, () => {});
        }));
        await ready;
        const run = { gone, kill: () => { child.kill('SIGKILL'); return gone; }, tell: (what, more = {}) => Promise.race([gone, new Promise((resolve) => { waits.set(++id, resolve); child.send({ do: what, id, ...more }, () => {}); })]) };
        run.try = (n, kind = 'error', feedbackId = null) => run.tell('try', { n, at: place.at, kind, feedbackId });
        if (open) await run.tell('open');
        return run;
    };
    // the next start with the database back: what is in the table when nothing waits any more
    place.settle = async () => {
        Object.assign(place, { down: false, silent: false, killAt: 0 });
        const run = await place.start();
        await run.tell('again');
        assert.equal((await run.tell('count')).waiting, 0);
        await until(() => !fs.existsSync(place.file));
        await run.kill();
        return place.tries();
    };
    return place;
}

test('the database is away, the server is killed and starts again: every try is in the table once, with what was known of it', async () => {
    const place = openPlace();
    place.down = true;
    const first = await place.start();
    await first.try(1);
    await first.try(2, 'limit');
    await first.try(3, 'saved', 41);
    await first.try(4, 'gone');
    await first.try(5, 'unknown'); // its save is still looked for
    await until(() => place.saved().length === 5);
    await first.tell('email', { n: 3 }); // after the file was written
    await until(() => place.saved().length === 5 && place.saved().some((row) => row.emailState === 'failed'));
    const text = fs.readFileSync(place.file, 'utf8');
    assert.doesNotMatch(text, /zebra|quokka|example|10\.1\.2\.3|0{20}/i, 'no name, no address, no answer and no mark');
    assert.deepEqual([...new Set(place.saved().flatMap(Object.keys))].sort(), Object.keys(FIELDS).sort());
    await first.kill();
    assert.deepEqual(place.rows, []);

    const second = await place.start();
    assert.equal((await second.tell('count')).waiting, 5, 'they count as not recorded from the start');
    await second.try(6);
    await second.tell('again');
    await until(() => place.saved().length === 6);
    await second.kill();
    assert.deepEqual(await place.settle(), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(place.rows.sort((a, b) => a.at - b.at).map((row) => [row.outcome, row.feedbackId, row.lineMs, row.emailState, row.server]), [
        ['error', null, 1, null, 'main'], ['daily_limit', null, 2, null, 'main'], ['saved', 41, 3, 'failed', 'main'], ['client_gone', null, 4, null, 'main'], ['save_unknown', null, 5, null, 'main'], ['error', null, 6, null, 'main']]);
    assert.ok(place.rows.every((row) => /^[0-9a-z]+-\d+/.test(row.visit)), 'and the number of the sign off');
});

test('killed at every step of the file: the old list or the new one is there, never half of one', async () => {
    await Promise.all([['half of the file', [1, 2]], ['before it gets its name', [1, 2]], ['after it got its name', [1, 2, 3]]].map(async ([at, kept]) => {
        const place = openPlace();
        place.down = true;
        const first = await place.start();
        for (const n of [1, 2]) await first.try(n);
        await until(() => place.saved().length === 2);
        await first.tell('die', { at });
        await first.try(3);
        await first.gone;
        assert.deepEqual(place.saved().map((row) => row.lineMs), kept, at);
        assert.deepEqual(await place.settle(), kept, at);
    }));
    await Promise.all(['before the file goes', 'after the file went'].map(async (at) => {
        const place = openPlace();
        place.down = true;
        const first = await place.start();
        for (const n of [1, 2]) await first.try(n);
        await until(() => place.saved().length === 2);
        place.down = false;
        await first.tell('die', { at });
        await first.tell('again');
        await first.gone;
        assert.equal(fs.existsSync(place.file), at === 'before the file goes');
        assert.deepEqual(await place.settle(), [1, 2], at);
        assert.equal(place.inserts, 2, 'nothing was written twice');
    }));
});

test('killed after each row that went into the table: the rows that are in stay one each, and the others follow', async () => {
    const kinds = [[1, 'error'], [2, 'saved', 41], [3, 'limit'], [4, 'gone'], [5, 'saved', 42]];
    await Promise.all([1, 2, 3, 4, 5].map(async (killAt) => {
        const place = openPlace();
        place.down = true;
        const first = await place.start();
        for (const given of kinds) await first.try(...given);
        await until(() => place.saved().length === 5);
        Object.assign(place, { down: false, killAt });
        await first.tell('again');
        await first.gone;
        assert.equal(place.rows.length, killAt);
        // and once more while the next server puts them back
        place.killAt = killAt < 5 ? killAt + 1 : 0;
        const second = await place.start();
        await second.tell('again');
        if (place.killAt) await second.gone; else await second.kill();
        assert.deepEqual(await place.settle(), [1, 2, 3, 4, 5], `killed after row ${killAt}`);
        assert.equal(place.inserts, 5);
    }));
});

test('a visitor whose screen left and whose save ended later is one sign off, however often the server is killed', async () => {
    await Promise.all([[true, 0], [true, 1], [false, 0], [false, 1]].map(async ([goneIsIn, killAt]) => {
        const place = openPlace();
        place.down = !goneIsIn;
        const first = await place.start();
        await first.try(1, 'gone');
        place.down = true;
        await first.tell('late', { n: 1, feedbackId: 41 });
        await until(() => place.saved().some((row) => row.late));
        await first.kill();
        assert.deepEqual(place.rows.map((row) => row.outcome), goneIsIn ? ['client_gone'] : []);
        if (killAt) {
            Object.assign(place, { down: false, killAt: place.inserts + 1 }); // the saved row is in, the old one is not gone yet
            const second = await place.start();
            await second.tell('again');
            await second.gone;
        }
        await place.settle();
        assert.deepEqual(place.rows.map((row) => [row.outcome, row.feedbackId]), [['saved_late', 41]], JSON.stringify({ goneIsIn, killAt }));
    }));
});

test('the end of a save was looked for and is found: killed before the file knows it, the try is still there once', async () => {
    await Promise.all([['saved', 41], ['not-saved', null]].map(async ([answer, feedbackId]) => {
        const place = openPlace();
        place.down = true;
        const first = await place.start();
        await first.try(1, 'unknown', 41);
        await until(() => place.saved().length === 1);
        assert.equal(place.saved()[0].outcome, 'save_unknown');
        Object.assign(place, { down: false, killAt: 1 });
        await first.tell('found', { n: 1, how: answer });
        await first.gone;
        assert.equal(place.saved()[0].outcome, 'save_unknown', 'the file is the old one');
        await place.settle();
        assert.deepEqual(place.rows.map((row) => [row.outcome, row.feedbackId]), [['error', feedbackId]], answer);
    }));
});

test('a server that ends by itself writes what waits, and so does one that MySQL never answers or whose save is looked for', async () => {
    const place = openPlace();
    place.down = true;
    const first = await place.start();
    await first.try(1);
    await first.tell('exit'); // sooner than the half second
    await first.gone;
    place.silent = true;
    const second = await place.start();
    for (const [n, kind] of [[2, 'error'], [3, 'unknown'], [4, 'saved']]) {
        await wait(700); // nothing else is written then
        await second.try(n, kind, kind === 'saved' ? 41 : null);
        await until(() => place.saved().length === n);
    }
    await second.tell('email', { n: 4 });
    await until(() => place.saved().some((row) => row.emailState === 'failed'));
    await second.kill();
    assert.deepEqual(await place.settle(), [1, 2, 3, 4]);
});

test('with the database there no file is made', async () => {
    const place = openPlace(), run = await place.start();
    const looks = setInterval(() => assert.deepEqual(fs.readdirSync(place.dir), []), 20);
    for (let n = 1; n <= 30; n++) await run.try(n, 'saved', 40 + n);
    await wait(900);
    clearInterval(looks);
    assert.deepEqual([place.rows.length, (await run.tell('count')).waiting], [30, 0]);
    // visitors without a break, and each row takes a moment: at every time some rows are on their way
    place.slowMs = 60;
    let made = 0;
    const watch = setInterval(() => { made += fs.readdirSync(place.dir).length; }, 5);
    for (let n = 31; n <= 110; n++) { await run.try(n, 'saved', 40 + n); await wait(20); }
    await until(async () => (await run.tell('count')).waiting === 0);
    await wait(700);
    clearInterval(watch);
    assert.deepEqual([made, place.rows.length], [0, 110], 'a row that is only on its way is not written into a file');
    await run.kill();
});

test('a file with other people\'s words, wrong values or too many rows: only good rows count, and the server starts', async () => {
    const at = Date.now() - 60000, good = { receivedAt: at, outcome: 'error', feedbackId: null, source: 'mobile', lineMs: 3, gateMs: null, saveMs: null, replyMs: null, committedAt: null, waitedBehind: 0, visit: 'k-1', emailState: null, emailMs: null, emailWhy: null };
    const dir = path.join(root, 'read'), file = path.join(dir, 'waiting-sign-offs-main.json');
    fs.mkdirSync(dir);
    const read = (text) => {
        const said = [], disk = createWaitingFile({ server: 'main', dir, keepDays: 30, log: { warn: (line) => said.push(line) } });
        fs.writeFileSync(file, text);
        return { rows: disk.read(), said, disk };
    };
    assert.deepEqual(read(JSON.stringify({ rows: [good] })).rows, [{ row: { ...good, server: 'main', receivedAt: new Date(at) }, late: false }]);
    const wrong = [{ outcome: 'x' }, { outcome: null }, { receivedAt: '2026-12-30' }, { receivedAt: null }, { receivedAt: Date.now() - 366 * 86400000 }, { feedbackId: 0 }, { feedbackId: '41' }, { feedbackId: 1.5 },
        { source: 'Siti' }, { lineMs: -1 }, { lineMs: 1e12 }, { lineMs: '3' }, { committedAt: 'now' }, { visit: 'Siti' }, { visit: `k-${'1'.repeat(60)}` }, { emailState: 'siti@example.com' }, { emailWhy: 'siti@example.com' }, { name: 'Siti' }, { late: 'yes' }];
    for (const change of wrong) {
        const { rows, said } = read(JSON.stringify({ rows: [{ ...good, ...change }, { ...good, lineMs: 4 }] }));
        assert.deepEqual(rows.map((entry) => entry.row.lineMs), [4], JSON.stringify(change));
        assert.deepEqual([said.length, /siti/i.test(said.join())], [1, false], 'it is told once, without what stands there');
    }
    const missing = { ...good };
    delete missing.visit;
    assert.deepEqual([null, 5, [], missing].map((odd) => read(JSON.stringify({ rows: [odd] })).rows), [[], [], [], []]);
    assert.equal(read(JSON.stringify({ rows: [good, good] })).rows.length, 1);
    assert.equal(read(JSON.stringify({ rows: Array.from({ length: 700 }, (none, i) => ({ ...good, lineMs: i })) })).rows.length, 500);
    const { disk } = read('');
    assert.ok(disk.write(Array.from({ length: 700 }, (none, i) => ({ row: { ...good, receivedAt: new Date(at), committedAt: new Date(at), feedbackId: 2147483647 - i, lineMs: 2147483647, gateMs: 2147483647, saveMs: 2147483647, replyMs: 2147483647, visit: 'k'.repeat(20) + '-123456789012=1234567890??', name: 'Siti' }, late: true }))));
    const text = fs.readFileSync(file, 'utf8');
    console.log(`the longest file is ${text.length} bytes`);
    assert.deepEqual([JSON.parse(text).rows.length, text.length < MAX_BYTES / 2, /Siti/.test(text)], [500, true, false]);
    for (const text of ['', '{', '{"rows":[', 'null', '[]', '{"rows":5}', '\0\0\0\0', JSON.stringify({ rows: [good] }) + ' '.repeat(MAX_BYTES)]) {
        const { rows, said, disk: damaged } = read(text);
        assert.deepEqual([rows, said.length], [[], 1], JSON.stringify(text.slice(0, 20)));
        assert.match(said[0], /is damaged, so the tries of visitors that waited in it for the database are lost$/);
        assert.ok(damaged.write([]) && !fs.existsSync(file), 'and the next start does not tell it again');
    }
});

test('the clock of the PC is wrong at a start: the tries stay in the file until it fits, and the log says why', async () => {
    const at = Date.now() - 60000, row = (n, receivedAt = at) => ({ receivedAt, outcome: 'error', feedbackId: null, source: 'mobile', lineMs: n, gateMs: null, saveMs: null, replyMs: null, committedAt: null, waitedBehind: 0, visit: `k-${n}`, emailState: null, emailMs: null, emailWhy: null });
    const dir = path.join(root, 'clock'), file = path.join(dir, 'waiting-sign-offs-main.json'), DAY = 86400000, lines = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).rows.map((saved) => saved.lineMs) : []);
    fs.mkdirSync(dir);
    for (const [days, fits] of [[-2, false], [40, false], [-0.5, true], [20, true]]) {
        const said = [], start = (now) => createWaitingFile({ server: 'main', dir, keepDays: 30, now, log: { warn: (line) => said.push(line) } });
        fs.writeFileSync(file, JSON.stringify({ rows: [row(1), row(2)] }));
        const wrong = start(() => Date.now() + days * DAY), found = wrong.read(), text = fs.readFileSync(file, 'utf8');
        assert.deepEqual([found.length, said.length], fits ? [2, 0] : [0, 1], `${days} days`);
        if (fits) continue;
        assert.match(said[0], /^⚠️ 2 of the 2 tries in backend\/data\/waiting-sign-offs-main\.json have a time that does not fit the clock of this PC\. They stay in the file until a start at which it does$/);
        // a try of this run comes and goes, and then nothing waits any more
        assert.ok(wrong.write([]) && fs.readFileSync(file, 'utf8') === text);
        assert.ok(wrong.write([{ row: { ...row(3), receivedAt: new Date() } }]));
        assert.deepEqual(lines(), [3, 1, 2]);
        assert.ok(wrong.write([]));
        assert.deepEqual([lines(), start(Date.now).read().map((entry) => entry.row.lineMs)], [[1, 2], [1, 2]], 'the clock is right again');
    }
    // one that looks older than a year goes for good
    fs.writeFileSync(file, JSON.stringify({ rows: [row(1, at - 366 * DAY)] }));
    const old = createWaitingFile({ server: 'main', dir, keepDays: 30, log: { warn() {} } });
    assert.deepEqual([old.read(), old.write([]), fs.existsSync(file)], [[], true, false]);
    // the new ones go first when there is no room for all
    fs.writeFileSync(file, JSON.stringify({ rows: [row(1, at + 3 * DAY)] }));
    const full = createWaitingFile({ server: 'main', dir, keepDays: 30, log: { warn() {} } });
    full.read();
    full.write(Array.from({ length: 500 }, (none, i) => ({ row: { ...row(i + 10), receivedAt: new Date(at) } })));
    assert.deepEqual([lines().length, lines().includes(1)], [500, false]);
});

test('a damaged file, one that another program holds and a full disk never stop a sign off or a start', async () => {
    const damaged = openPlace();
    fs.writeFileSync(damaged.file, '{"rows":[{"rec');
    const run = await damaged.start();
    await until(() => !fs.existsSync(damaged.file)); // so it is told once and not at every start
    await run.try(1);
    assert.deepEqual([damaged.tries(), (await run.tell('count')).warnings.length], [[1], 1]);
    await run.kill();

    const held = openPlace();
    held.down = true;
    const before = await held.start();
    await before.try(1);
    await until(() => held.saved().length === 1);
    await before.kill();
    const next = await held.start({ open: false });
    await next.tell('held', { times: 1 }); // the first look finds it held, the one 5 s later does not
    await next.tell('open');
    await next.try(2);
    await wait(900);
    assert.deepEqual(held.saved().map((row) => row.lineMs), [1], 'what nobody could read is not written over');
    await until(() => held.saved().length === 2);
    await next.kill();
    assert.deepEqual(await held.settle(), [1, 2]);

    const full = openPlace();
    full.silent = true; // so no try that ends writes the file
    const last = await full.start();
    await last.tell('refuse', { on: true });
    for (let n = 1; n <= 30; n++) await last.try(n);
    await until(async () => (await last.tell('count')).refused === 2); // it is tried again after 5 s
    const { waiting, warnings } = await last.tell('count');
    assert.deepEqual([waiting, warnings.filter((line) => /could not be written \(ENOSPC\)/.test(line)).length, fs.readdirSync(full.dir)], [30, 1, []]);
    await last.tell('refuse', { on: false });
    await until(() => full.saved().length === 30);
    await last.kill();
    assert.equal((await full.settle()).length, 30);
});

test('the two servers have a file each, and only a server that starts makes use of one', async () => {
    const place = openPlace('kiosk');
    place.down = true;
    const run = await place.start();
    await run.try(1);
    await until(() => place.saved().length === 1);
    await run.kill();
    await place.settle();
    assert.equal(place.rows[0].server, 'kiosk');

    const quiet = openPlace();
    quiet.down = true;
    const without = await quiet.start({ open: false });
    await without.try(1);
    await wait(900);
    assert.deepEqual(fs.readdirSync(quiet.dir), []);
    await without.kill();
});

test('a feedback id that started again belongs to the new sign off, and the old try does not come back over it', async () => {
    const place = openPlace();
    place.down = true;
    const first = await place.start();
    await first.try(1, 'saved', 41);
    await until(() => place.saved().length === 1);
    await first.kill();
    place.rows.push({ feedbackId: 41, server: 'main', at: place.at + 500, outcome: 'saved' });
    assert.deepEqual(await place.settle(), [500]);
});
// <Jun Kai end>
