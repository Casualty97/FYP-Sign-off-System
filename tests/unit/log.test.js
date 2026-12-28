// Owner: Role 3, Jun Kai.
// Unit tests for the terminal log level and the warning/error capture. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { setupLogging, captureEvents, onPurpose, eventFile, forLog, emailForLog, withoutVisitor } = require('../../backend/core/log');

test('forLog takes the line breaks out of a request value, so it cannot start a fake log line', () => {
    assert.equal(forLog('bob\r\n✅ Admin signed in: systemadmin'), 'bob✅ Admin signed in: systemadmin');
    assert.equal(forLog('a\nb\rc'), 'abc');
    assert.equal(forLog(42), '42');
    assert.equal(forLog(undefined), 'undefined', 'the same text console.log printed before');
});

test('emailForLog shows only the first two letters and the domain of a visitor email', () => {
    assert.equal(emailForLog('john.tan@gmail.com'), 'jo***@gmail.com');
    assert.equal(emailForLog('a@rp.edu.sg'), 'a***@rp.edu.sg');
    assert.equal(emailForLog('evil@x.com\nfake line'), 'ev***@x.comfake line');
    assert.equal(emailForLog('not an email'), '***');
    assert.equal(emailForLog(''), '');
});

test('console.debug is silent unless LOG_LEVEL=debug', () => {
    const original = console.debug;
    try {
        assert.equal(setupLogging('debug'), false);
        assert.equal(console.debug, original, 'debug keeps every line');
        assert.equal(setupLogging(' DEBUG '), false, 'case and spaces do not matter');
        assert.equal(setupLogging(''), true);
        assert.notEqual(console.debug, original, 'the default hides the request chatter');
        assert.equal(console.debug('hidden'), undefined);
    } finally {
        console.debug = original;
    }
});

test('captureEvents keeps warnings and errors as JSON lines, skips [aiops] lines, cuts long ones and rotates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-unit-'));
    const original = { warn: console.warn, error: console.error };
    const printed = [];
    // the capture wraps whatever console.warn is at the time, so a quiet one keeps the test output clean
    console.warn = (...args) => printed.push(['warn', ...args]);
    console.error = (...args) => printed.push(['error', ...args]);
    const capture = captureEvents('unit', { dir, maxBytes: 1000 });
    const lines = (file = capture.file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    try {
        assert.equal(capture.file, eventFile('unit', dir));
        assert.equal(captureEvents('again', { dir }), capture, 'installed once per process');
        console.warn('disk %s at %d%%', 'C:', 91);
        console.error(new Error('boom'));
        console.warn('[aiops] the detection talking to itself');
        assert.equal(printed.length, 3, 'everything still prints');
        const kept = lines();
        assert.equal(kept.length, 2);
        assert.equal(kept[0].process, 'unit');
        assert.equal(kept[0].level, 'warn');
        assert.equal(kept[0].message, 'disk C: at 91%');
        assert.ok(!Number.isNaN(Date.parse(kept[0].at)));
        assert.equal(kept[1].level, 'error');
        assert.match(kept[1].message, /^Error: boom/);

        console.error('Thank-you email to jane.tan+rp@example.edu.sg failed');
        assert.equal(lines()[2].message, 'Thank-you email to <email> failed', 'a visitor address is never written to the file');
        assert.equal(printed.length, 4);

        console.warn('x'.repeat(390));
        assert.equal(fs.existsSync(`${capture.file}.1`), false, 'not rotated until the file passes maxBytes');
        console.warn('y'.repeat(500));
        assert.equal(lines(`${capture.file}.1`).length, 4, 'the full file moved to .1');
        const fresh = lines();
        assert.equal(fresh.length, 1);
        assert.equal(fresh[0].message.length, 400, 'messages are cut at 400 characters');
    } finally {
        capture.stop();
        console.warn = original.warn;
        console.error = original.error;
        fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(console.warn, original.warn, 'stop() puts the console back');
});

test('captureEvents never throws when the file cannot be written: one warning, then silence', () => {
    const original = { warn: console.warn, error: console.error };
    const printed = [];
    console.warn = (...args) => printed.push(args.join(' '));
    console.error = () => {};
    // a file where the folder should be, so mkdir and every append fail
    const blocker = path.join(os.tmpdir(), `log-unit-blocker-${process.pid}`);
    fs.writeFileSync(blocker, 'not a folder');
    const capture = captureEvents('unit', { dir: path.join(blocker, 'logs') });
    try {
        console.warn('first');
        console.warn('second');
        console.error('third');
        const complaints = printed.filter((line) => line.startsWith('[aiops] cannot write'));
        assert.equal(complaints.length, 1);
        assert.deepEqual(printed.filter((line) => !line.startsWith('[aiops]')), ['first', 'second']);
    } finally {
        capture.stop();
        console.warn = original.warn;
        console.error = original.error;
        fs.rmSync(blocker, { force: true });
    }
});
// one start of the capture with quiet consoles: what each console printed, and what the file keeps
function captured(use) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-unit-'));
    const names = ['debug', 'log', 'info', 'warn', 'error'];
    const original = Object.fromEntries(names.map((name) => [name, console[name]]));
    const printed = [];
    for (const name of names) console[name] = (...args) => printed.push([name, util.format(...args), args]);
    const capture = captureEvents('unit', { dir });
    try {
        use();
        const text = fs.existsSync(capture.file) ? fs.readFileSync(capture.file, 'utf8').trim() : '';
        const lines = text ? text.split('\n').map((line) => JSON.parse(line)) : [];
        return { printed, kept: lines.map(({ message }) => message), levels: lines.map(({ level }) => level) };
    } finally {
        capture.stop();
        Object.assign(console, original);
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
const STAMP = '2026-12-24T12-25-54-178Z_f57285e4b7ee1bc8';
const errorOf = (work) => { try { work(); } catch (error) { return error; } throw new Error('this should have failed'); };

test('no line shows the name of a photo or an address of a visitor, wherever it stands', () => {
    const missing = path.join(os.tmpdir(), 'not-there', 'uploads');
    const photo = path.join(missing, 'photos', `Zebraquokka_Tan_mobile_${STAMP}.png`);
    const values = [
        [errorOf(() => fs.writeFileSync(photo, 'x'))], ['moving', errorOf(() => fs.renameSync(photo, path.join(missing, 'processed', 'Zebraquokka.gif')))],
        [{ file: 'D:\\uploads\\photos\\Zebraquokka Tan.JPG' }], [`/srv/uploads/lost-found/Zebraquokka's keys.jpeg`], [`photos/Zebraquokka_${STAMP}.webp`], ['photos/Zebraquokka Tan.gif'], ['lost-found/Zebraquokka keys.png'],
        [`Zebraquokka_Tan_mobile_${STAMP}.png is not there`], [`/api?file=%2Fuploads%2Fphotos%2FZebraquokka%20Tan_${STAMP}.png&x=1`], ['file=%2Fphotos%2FZebraquokka.png'],
        ["open 'C:\\uploads\\processed\\Zebraquokka_Tan_mob"],
        ['ZEBRAQUOKKA.TAN@EXAMPLE.ORG'], ['to=zebraquokka@example.org;'], ['zebraquokka%40example.org'], ["o'zebraquokka@example.org"], ['zébraquokka@exämple.org'],
        ['%s wrote', 'zebraquokka+rp@example.edu.sg'], [{ rejected: ['zebraquokka@example.org'] }]
    ];
    const { printed, kept } = captured(() => { for (const args of values) for (const name of ['debug', 'log', 'info', 'warn', 'error']) console[name](...args); });
    assert.deepEqual([printed.length, kept.length], [values.length * 5, values.length * 2]);
    for (const line of [...printed.map(([, text]) => text), ...kept]) {
        assert.doesNotMatch(line, /quokka/i);
        assert.match(line, /photo-of-a-visitor|<email>/);
    }
    assert.match(kept[0], /ENOENT: no such file or directory, open '.*uploads.photos.photo-of-a-visitor'/, 'what went wrong and where stays');
});

test('every address that the form takes goes, and what stands around it stays', () => {
    for (const [line, clean] of [
        ['553 5.1.3 <Zebraquokka@gmail,com.sg>: rejected', '553 5.1.3 <<email>>: rejected'], ['<Zebraquokka@my_mail.example.org>', '<<email>>'], ['Zebraquokka@mail.123.', '<email>.'],
        ['<Zebraquokka@(home).example.org>: rejected', '<<email>>: rejected'], ['(to Zebraquokka@mail.(home).org)', '(to <email>)'], ['Zebraquokka/Tan=1@example.org', '<email>'], ['"Zebraquokka":(Tan@example.org', '<email>'], ['"Zebraquokka":(@example).org', '<email>'],
        ['<a@b,com>: rejected', '<<email>>: rejected'], ['to a@b.com.', 'to <email>.'], ['a@b.com, c@d.com', '<email>, <email>'], ['a@b.com,Zebraquokka@d.com;e@f.com', '<email>,<email>;<email>'],
        ['["a@b.com","Zebraquokka@d.com"]', '["<email>","<email>"]'], ["'Zebraquokka@x'y.com'", "'<email>'"], ['Zebraquokka@x.y)z.com (kept)', '<email> (kept)'], ["to 'Zebraquokka'@'mail.org'", "to '<email>'"], ['/npm/Zebraquokka@10.0.0.5', '<email>'], ['Zebraquokka%40example.org,Zebraquokka%40example.org', '<email>,<email>'],
        [JSON.stringify({ email: 'Zebraquokka"Tan@example.org', n: 1 }), '{"email":"<email>","n":1}'], [`${'z'.repeat(300)}@example.org`, `${'z'.repeat(46)}<email>`]
    ]) assert.equal(withoutVisitor(line), clean);
    const start = performance.now(); // 200 KB of odd text take no minute
    for (const part of ['a@', '(".)', '%40.', `${'<(.'.repeat(84)}@${'.)>'.repeat(84)}`]) withoutVisitor(part.repeat(200 * 1024 / part.length));
    assert.ok(performance.now() - start < 9000);
});

test('the long line is cut after the name is out of it, not before', () => {
    const { kept } = captured(() => console.warn(`${'x'.repeat(380)} zebraquokka.tan@example.org`));
    assert.match(kept[0], /x <email>$/);
});

test('a line without a visitor is printed and kept as it was, and the masked address stays', () => {
    const error = new Error('no name in it');
    const texts = [
        'Uploads folder: C:\\kiosk\\uploads\\photos', '[visitor email held back] the daily limit of the kiosk', `Email to ${emailForLog('jo.tan@example.org')} failed`, `(${emailForLog('jo@(home).gmail,com')})`,
        "Access denied for user 'root'@'localhost'", "Access denied for user 'kiosk'@'192.168.1.5'", 'npm @xenova/transformers@2.1.0', '@xenova/x.js of root@localhost', 'at x (C:\\k\\node_modules\\@xenova\\x.js:1:2)', 'https://cdn.example/npm/chart.js@4.4.0/dist/chart.umd.js',
        'photos/lost-found/12.png does not match its checksum.', '/uploads/photos/12.jpg 404', 'settings.json.damaged-2026-12-24T12-25-54-178Z', 'POST /api/admin/data-export/photos/all: 500'
    ];
    const { printed, kept } = captured(() => { texts.forEach((text) => console.warn(text)); console.error(error); });
    assert.deepEqual(printed.map(([, text]) => text), [...texts, util.format(error)]);
    assert.equal(printed.at(-1)[2][0], error, 'the terminal gets the error itself, with its colours');
    assert.deepEqual(kept.slice(0, texts.length), texts);
});

test('the detection still counts the same fault as the same kind of line', () => {
    const { templateOf } = require('../../backend/features/aiops/detectors');
    const error = errorOf(() => fs.writeFileSync(path.join(os.tmpdir(), 'not-there', 'uploads', 'photos', `Zebraquokka_Tan_mobile_${STAMP}.png`), 'x'));
    for (const before of [util.format('Error saving photo:', error), 'Thank-you email to jane.tan@example.edu.sg failed', `GET /uploads/photos/Zebraquokka_${STAMP}.png 404`]) {
        const { kept: [now] } = captured(() => console.error(before));
        assert.notEqual(now, before);
        assert.equal(templateOf(now), templateOf(before.replace(/\S+@\S+/, '<email>')));
    }
});

test('an error line about something done on purpose is kept as a warning, and a real error with the same words is not', () => {
    onPurpose.add('No mail account is set up');
    const { levels } = captured(() => {
        console.error('Thank-you email failed:', 'No mail account is set up');
        console.error('Thank-you email failed:', new Error('No mail account is set up'));
    });
    onPurpose.delete('No mail account is set up');
    assert.deepEqual(levels, ['warn', 'error']);
});

test('debug lines stay switched off while the capture runs, and stop() puts every console back', () => {
    const original = { debug: console.debug, log: console.log, info: console.info };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-unit-'));
    try {
        setupLogging('');
        const silent = console.debug;
        const capture = captureEvents('unit', { dir });
        assert.equal(console.debug, silent, 'no text is made for a line that nobody sees');
        assert.notEqual(console.log, original.log);
        capture.stop();
        assert.deepEqual([console.log, console.info, console.debug], [original.log, original.info, silent]);
    } finally {
        Object.assign(console, original);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
// <Jun Kai end>
