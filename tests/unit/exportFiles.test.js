// Owner: Role 3, Jun Kai.
// Unit tests for what leaves the admin page as a file: every CSV opens in Excel with its letters right, the zip of the
// photos counts what is in it, and the school impact report prints no pledge with a flagged word, is readable in the
// languages of the kiosk and never stops on a damaged row. The real routes run in a small app. MySQL and the password
// check are stand ins. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('node:zlib');
const express = require('express');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {}; // the routes print a line for each step

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-export-files-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.dataFile = (name) => path.join(HOME, name);
for (const folder of ['photos', 'processed']) fs.mkdirSync(path.join(paths.UPLOADS, folder), { recursive: true });

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let feedback = [], answers = [], questions = [], audit = [], lostFound = [];
const ofKind = (sql, rows) => rows.filter((row) => { const kind = /archive_status = '(\w+)'/.exec(sql); return !kind || row.archive_status === kind[1]; });
const answer = (sql) => {
    if (/FROM audit_logs/.test(sql)) return audit;
    if (/FROM lost_found_reports/.test(sql)) return lostFound;
    if (/FROM feedback_answers/.test(sql)) return answers;
    if (/FROM questions/.test(sql)) return questions;
    return /FROM feedback f/.test(sql) ? ofKind(sql, feedback) : [];
};
let late = null; // set: the question for the photos waits until the test lets it go on
const ask = (sql, params, callback) => {
    const reply = () => typeof callback === 'function' && callback.call({ lastID: 1, changes: 1 }, null, answer(sql));
    return late && /FROM feedback f/.test(sql) ? late(reply) : setImmediate(reply);
};
const pool = { on() {}, query: ask, promise: () => ({ query: async () => [[]] }), getConnection() {} };
standIn('../../backend/core/db', { pool, get: ask, all: ask, run: ask, query: ask, withTransaction() {}, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {} });
require('../../backend/core/requestLimit').heavyWork = (req, res, next) => next(); // more downloads than one admin may start in a few minutes
const zipModule = require('../../backend/core/zip'), makeZip = zipModule.createZipArchive, zips = [];
zipModule.createZipArchive = (...options) => { zips.push(makeZip(...options)); return zips.at(-1); };
require('../../backend/core/auth').loginUser = (name, typed, done) => done(null, { username: name, role: 'system_admin' });

const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.session = { user: { id: 1, username: 'staff', role: 'system_admin' }, data_export_unlocked: true, data_export_unlock_time: new Date() };
    next();
});
app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)));
test.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

const get = async (route, password) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/${route}`, password ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) } : undefined);
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes, text: bytes.toString('utf8') };
};
let id = 1000;
const signOff = (comment, metadata = {}, more = {}) => {
    id--;
    return {
        id, feedback_id: id, user_id: id, name: 'Made Up', user_name: 'Made Up', email_encrypted: '', visit_count: 1, comment, feedback: comment, metadata: typeof metadata === 'string' ? metadata : JSON.stringify(metadata),
        photo_path: null, processed_photo_path: null, data_retention: 'longterm', archive_status: 'not_archived', created_at: new Date('2026-12-20T02:00:00Z'), feedback_created: new Date('2026-12-20T02:00:00Z'), like_count: 0, ...more
    };
};

test('every CSV file starts with the mark that tells Excel the text is UTF-8, also with no row', async () => {
    const files = [['data-export/feedback/full'], ['data-export/feedback/not-archived'], ['data-export/feedback/archived'], ['data-export/audit-log'], ['data-export/school-impact/csv'],
        ['lost-found-reports/export.csv', 'made up'], ['download-excel', 'made up'], ['download-archive-excel', 'made up']];
    for (const full of [true, false]) {
        feedback = full ? [signOff('我承诺节约用水'), signOff('我承诺节约用水', {}, { archive_status: 'archived' })] : [];
        audit = full ? [{ id: 1, admin_username: '李老师' }] : [];
        lostFound = full ? [{ id: 1, item_description: '钱包' }] : [];
        for (const [route, password] of files) {
            const got = await get(route, password);
            assert.deepEqual([got.status, got.bytes.toString('hex', 0, 3), got.bytes.toString('hex', 3, 6) === 'efbbbf'], [200, 'efbbbf', false], `${route} ${full}`);
            if (full) assert.match(got.text, /我承诺节约用水|李老师|钱包/, route);
        }
        assert.match((await get('lost-found-reports/export.csv', 'made up')).text, /^\uFEFF"TrackingCode","Type","Item","Location","Contact"/);
    }
});

test('the feedback file has the topics and the status of each pledge', async () => {
    questions = [{ id: 7, question_text: 'How often?' }];
    feedback = [signOff('I pledge to walk', { pledgeTopics: ['climate-change', 'ocean-conservation'] }), signOff('I hate this', { pledgeStatus: 'rejected', pledgeSentiment: 'negative' }), signOff('', {})];
    answers = [{ feedback_id: feedback[0].id, question_id: 7, answer_value: '1-2' }];
    const lines = (await get('data-export/feedback/full')).text.split('\r\n').map((line) => line.slice(1, -1).split('","'));
    const at = (name) => lines[0].indexOf(name);
    assert.deepEqual(lines.slice(1, 4).map((line) => [line[at('Pledge Topics')], line[at('Pledge Status')], line[at('Q: How often?')]]),
        [['climate-change; ocean-conservation', 'approved', "'1-2"], ['N/A', 'rejected', 'N/A'], ['N/A', 'N/A', 'N/A']]);
    questions = []; answers = [];
});

// name -> text of every file in a zip (the sizes stand in the list at its end, because the file is written as a stream)
function unzip(zip) {
    const files = {};
    for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at !== -1; at = zip.indexOf('PK\x01\x02', at + 4, 'latin1')) {
        const name = zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28));
        const from = zip.readUInt32LE(at + 42), begin = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28);
        const packed = zip.subarray(begin, begin + zip.readUInt32LE(at + 20));
        files[files[name] === undefined ? name : `${name} again`] = (zip.readUInt16LE(at + 10) ? zlib.inflateRawSync(packed) : packed).toString('utf8');
    }
    return files;
}

test('the readme of the photo zip counts the photos in the zip and names the ones that are missing', async () => {
    for (const name of ['photos/a.png', 'photos/b.png', 'processed/a.png', 'processed/b.png']) fs.writeFileSync(path.join(paths.UPLOADS, name), `picture ${name}`);
    fs.mkdirSync(path.join(paths.UPLOADS, 'photos', 'folder.png'));
    fs.writeFileSync(path.join(HOME, 'outside.png'), 'not a photo');
    const photo = (raw, processed) => signOff('I pledge', {}, { photo_path: raw, processed_photo_path: processed });
    feedback = [photo('photos/a.png', 'processed/a.png'), photo('photos/gone.png', null), photo('photos/a.png', 'processed/gone.png'), photo('photos/folder.png', null), photo('../outside.png', null), photo('photos/b.png', null), photo(null, null), photo('processed/b.png', null)];
    const files = unzip((await get('data-export/photos/all')).bytes);
    assert.deepEqual(Object.keys(files).sort(), ['photos/processed/a.png', `photos/raw/${feedback[7].id}-b.png`, 'photos/raw/a.png', 'photos/raw/b.png', 'readme.txt'].sort());
    assert.equal(files['photos/raw/b.png'], 'picture photos/b.png');
    assert.equal(files[`photos/raw/${feedback[7].id}-b.png`], 'picture processed/b.png'); // another photo with the same name
    const readme = files['readme.txt'];
    assert.match(readme, /^Number of feedback records: 8$/m);
    assert.match(readme, /^Number of photo files \(raw\): 3$/m);
    assert.match(readme, /^Number of photo files \(processed\): 1$/m);
    const missing = [...readme.matchAll(/^- feedback (\d+), (raw|processed) photo ([^:]+): (.+)$/gm)].map((m) => m.slice(1, 5));
    assert.deepEqual(missing.map(([number, kind, name]) => [Number(number), kind, name]),
        [[feedback[1].id, 'raw', 'gone.png'], [feedback[2].id, 'processed', 'gone.png'], [feedback[3].id, 'raw', 'folder.png'], [feedback[4].id, 'raw', 'outside.png']]);
    // "gone" is only said of a file that is gone
    assert.deepEqual(missing.map(([, , , why]) => /gone/.test(why)), [true, true, false, false]);
    assert.match(readme, /^Missing photos: 4$/m);

    feedback = [photo('photos/a.png', null)];
    assert.match(unzip((await get('data-export/photos/all')).bytes)['readme.txt'], /^Missing photos: 0$/m);
});

test('a photo download that is stopped, or that fails, ends at once and never looks like a whole one', async (t) => {
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(paths.UPLOADS, 'photos', `big${i}.png`), require('crypto').randomBytes(1e6));
    feedback = Array.from({ length: 20 }, (_, i) => signOff('I pledge', {}, { photo_path: `photos/big${i}.png` }));
    const readFile = fs.promises.readFile, error = console.error, errors = [];
    console.error = (...words) => errors.push(words.join(' '));
    t.after(() => { fs.promises.readFile = readFile; console.error = error; });
    let reads = 0, fail = false;
    fs.promises.readFile = (file, ...more) => {
        if (/big\d+\.png$/.test(String(file)) && ++reads > 5 && fail) return Promise.resolve({ get code() { throw new Error('made up fault'); } });
        return readFile(file, ...more);
    };
    const download = (stopAfter) => new Promise((resolve) => {
        const request = http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/admin/data-export/photos/all' }, (res) => {
            let bytes = 0;
            res.on('data', (part) => { bytes += part.length; if (bytes > stopAfter) request.destroy(); });
            res.on('end', () => resolve('whole'));
            res.on('error', () => resolve('cut off'));
        });
        request.on('error', () => resolve('cut off'));
    });
    assert.equal(await download(2e6), 'cut off');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(zips.at(-1).destroyed, true, 'the zip is closed');
    assert.deepEqual(errors, [], 'a stopped download is no error');
    assert.ok(reads < 20, `${reads} of 20 photos were read for a download that was stopped after two`);
    reads = 0; fail = true;
    assert.equal(await Promise.race([download(Infinity), new Promise((resolve) => setTimeout(resolve, 5000, 'no end').unref())]), 'cut off');
});

const csvReport = async () => { const got = await get('data-export/school-impact/csv'); assert.equal(got.status, 200, got.text); return got.text; };
const numberOf = (csv, label) => { const m = new RegExp(`^"${label}[^"]*","([^"]*)"\r?$`, 'm').exec(csv); return m && Number(m[1]); };
// what stands in the PDF: the texts, where each line ends (measured by the letters of the font) and the pictures
const pdfReport = async () => {
    const got = await get('data-export/school-impact/pdf');
    assert.equal(got.status, 200, got.text.slice(0, 200));
    const raw = got.bytes.toString('latin1');
    const texts = [...raw.matchAll(/ Tm \(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => new TextDecoder('windows-1252').decode(Buffer.from(m[1].replace(/\\(.)/g, '$1'), 'latin1')));
    return { raw, texts, all: texts.join('\n'), pictures: (raw.match(/\/Subtype \/Image/g) || []).length };
};

test('the school report never prints a pledge with a flagged word and says how many were left out', async () => {
    const swear = ['fuck plastic', 'I will punch the stupid idiot who litters', 'my moron classmates should recycle'];
    feedback = [...swear.map((text) => signOff(text, { pledgeStatus: 'approved' })), signOff('I pledge to walk'), signOff('I hate it', { pledgeStatus: 'rejected', pledgeSentiment: 'negative' }), signOff('This is horrible and I hate it', {})];
    const csv = await csvReport(), pdf = await pdfReport();
    for (const text of swear) for (const report of [csv, pdf.all]) assert.equal(report.includes(text), false, text);
    assert.match(csv, /I pledge to walk/);
    assert.match(pdf.all, /I pledge to walk/);
    // the statuses are the ones of the pledge board: a harsh pledge that staff has not seen yet waits there
    assert.deepEqual(['Feedback With Pledge Added', 'Approved Pledges', 'Pending Pledges', 'Rejected Pledges', 'Flagged Pledges'].map((label) => numberOf(csv, label)), [6, 4, 1, 1, 3]);
    feedback = [...swear.map((text) => signOff(text)), ...Array.from({ length: 12 }, (_, i) => signOff(`I pledge to walk ${i}`))];
    for (const text of [await csvReport(), (await pdfReport()).all]) assert.match(text, /the newest 10 of 12/);
    for (const line of [/^Approved pledges: 4$/m, /^Pending pledges: 1$/m, /^Rejected pledges: 1$/m, /^Flagged pledges: 3 /m]) assert.match(pdf.all, line);
});

test('the pledges of the school report are pledges that Pulse may show and that staff did not reject or still have to judge', async () => {
    const { formatPledgeRow } = require('../../backend/features/pledgeboard/routes'), { isFeedbackFlagged } = require('../../backend/features/analysis/flagged');
    const may = (row) => !/"(rejected|pending)"/.test(row.metadata) && formatPledgeRow({ ...row, pledge: row.comment }).moderation_status === 'approved' && !isFeedbackFlagged([row.comment]); // mayBeShown of pulse/routes.js
    feedback = ['I pledge to walk', 'fuck plastic', 'I hate this', 'not bad at all', 'I pledge to pick up rubbish', 'you are all useless'].flatMap((text) => [undefined, 'approved', 'pending', 'rejected'].map((status, i) => signOff(`${text} ${i}`, status ? { pledgeStatus: status } : {}))).slice(0, 24);
    const shown = feedback.filter(may).slice(0, 10).map((row) => row.comment);
    const csv = await csvReport();
    assert.ok(shown.length > 3 && shown.length < feedback.length);
    assert.deepEqual(feedback.filter((row) => csv.includes(`"${row.comment}"`)).map((row) => row.comment), shown);
});

test('one damaged row never stops the school report', async () => {
    const values = [null, 5, true, '', 'text', [], ['a', 1, null], {}, { a: 1 }, { toString: null }, { toString: 'x', valueOf: 3 }, '__proto__', 'constructor'];
    const fields = ['pledgeTopic', 'pledgeTopics', 'classGroup', 'className', 'group', 'pledgeStatus', 'pledgeSentiment', 'pledgeSkipped'];
    const damaged = [...fields.flatMap((field) => values.map((value) => ({ [field]: value }))), ...['null', '5', '"text"', '[]', '{"pledgeTopic":', '', '{"__proto__":{"a":1}}']];
    const dates = [null, undefined, 'damaged', new Date('nonsense'), 0];
    feedback = [...damaged.map((metadata) => signOff('I pledge to walk', metadata)), ...dates.map((created_at) => signOff('I pledge to walk', {}, { created_at })), signOff(null), signOff('\u0000\u0007 \ud800 & <b>', {}), signOff('The good one 水', { pledgeTopic: 'climate-change' })].reverse();
    feedback.push(signOff('a'.repeat(60000), {}), ...['a', '我', 'walk to school '].map((text) => signOff('I pledge', { classGroup: text.repeat(60000 / text.length) })), signOff(`水${'\u0301'.repeat(500)}`));
    const csv = await csvReport(), pdf = await pdfReport();
    assert.equal(numberOf(csv, 'Feedback Submissions'), feedback.length);
    assert.match(csv, /"The good one 水","Climate Change"/);
    assert.doesNotMatch(csv + pdf.all, /\[object|undefined|NaN|function/);
    assert.match(pdf.all.replace(/\n/g, ' '), /cut here, the whole text is in the CSV file/);
    assert.ok(pdf.raw.match(/\/Type \/Page /g).length < 5, 'one long text does not fill the report');
    // nobody is left out of the sums
    const [pledges, ...parts] = ['Feedback With Pledge Added', 'Approved Pledges', 'Pending Pledges', 'Rejected Pledges'].map((label) => numberOf(csv, label));
    assert.equal(parts.reduce((sum, n) => sum + n, 0), pledges);
    assert.equal(pledges + numberOf(csv, 'Feedback Without Pledge'), feedback.length);
});

const { widthOf } = (() => { try { return require('../../backend/features/archive/pdfText'); } catch { return {}; } })();
test('every line of the PDF stays inside the page and its letters are right', async () => {
    const wide = [`${'W'.repeat(300)} end`, `${'W'.repeat(60)} end`, 'WWWWWWWWWW '.repeat(20), 'I’ll bring my own bottle – every day, “promise” € (100%) \\ café', 'Line one\nLine two\tof it'];
    feedback = wide.map((text) => signOff(text));
    const pdf = await pdfReport();
    assert.match(pdf.all, /I’ll bring my own bottle – every day, “promise” € \(100%\) \\ café/);
    assert.match(pdf.all, /Line one Line two of it/);
    assert.match(pdf.raw, /\/WinAnsiEncoding/);
    const ends = pdf.texts.map((text) => 54 + widthOf(text));
    assert.ok(Math.max(...ends) <= 595 - 54, `the widest line ends at ${Math.max(...ends)}`);
    assert.equal((pdf.all.replace(/\s/g, '').match(/W/g) || []).length, 560); // no letter is lost
    // the places of the parts, which a reader needs to open the file
    const at = Number(/startxref\n(\d+)/.exec(pdf.raw)[1]);
    assert.equal(pdf.raw.slice(at, at + 4), 'xref');
    [...pdf.raw.slice(at).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => assert.equal(pdf.raw.slice(Number(m[1]), Number(m[1]) + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
});

test('a pledge in Chinese or Tamil is drawn, and a text this PC has no letters for is named as one', async () => {
    const pdfText = require('../../backend/features/archive/pdfText');
    const here = pdfText.canDraw('我承诺节约用水');
    feedback = [signOff('我承诺节约用水和用电'), signOff('நான் தண்ணீரை சேமிப்பேன்'), signOff('Save water 🌱'), signOff('שלום to all')];
    const pdf = await pdfReport(), sentences = pdf.texts.filter((text) => /read it in the CSV file/.test(text));
    if (here && pdfText.canDraw('நான்')) assert.equal(pdf.pictures, 3);
    assert.equal(pdf.pictures + sentences.length, 4, pdf.all);
    assert.equal(pdfText.canDraw('שלום'), false);
    assert.match(sentences.at(-1), /^Visitor 4 \(Not Selected\): .*read it in the CSV file.* to all$/);
    assert.match(await csvReport(), /"我承诺节约用水和用电"[^]*"שלום to all"/);
});

test('a text is only drawn with a font that is here, and a picture stays on its page', async (t) => {
    const pdfText = require('../../backend/features/archive/pdfText'), exists = fs.existsSync, drawn = [];
    let fonts = [], pixels = [900, 40];
    const draw = { extractChannel: () => draw, raw: () => draw, toBuffer: async () => { if (!pixels) throw new Error('made up'); return { data: Buffer.alloc(pixels[0] * pixels[1]), info: { width: pixels[0], height: pixels[1] } }; } };
    const real = require.cache[require.resolve('sharp')];
    standIn('sharp', (options) => { drawn.push(options.text.text); return draw; });
    fs.existsSync = (file) => (/Fonts/.test(String(file)) ? fonts.includes(path.basename(String(file))) : exists(file));
    t.after(() => { fs.existsSync = exists; require.cache[require.resolve('sharp')] = real; });

    const can = () => ['我', 'நான்', 'Save 🌱', 'שלום'].map(pdfText.canDraw);
    assert.deepEqual(can(), [false, false, false, false]);
    fonts = ['arial.ttf'];
    assert.deepEqual(can(), [false, false, true, false]);
    fonts = ['arial.ttf', 'msyh.ttc'];
    assert.deepEqual(can(), [true, false, true, false]);
    fonts = ['arial.ttf', 'Nirmala.ttc'];
    assert.deepEqual(can(), [false, true, true, false]);
    fonts = ['arial.ttf', 'msyh.ttc', 'Nirmala.ttc'];

    assert.deepEqual(Object.keys(await pdfText.pdfText('水 & <b>')), ['picture', 'pixels', 'width', 'height']);
    assert.equal(drawn.at(-1), '水 &amp; &lt;b>'); // the drawing reads & and < as signs of its own
    for (const size of [null, [900, 1200]]) { // the drawing failed, or came out higher than a page has room for
        pixels = size;
        assert.match((await pdfText.pdfText('Save 水')).text, /^Save \(this text cannot be printed here, read it in the CSV file\)$/);
    }

    // pictures of 72 to 288 points between lines of text: nothing leaves the page and nothing lies on something else
    for (const height of [200, 500, 800]) {
        pixels = [900, height];
        feedback = Array.from({ length: 10 }, (_, i) => signOff(i % 3 ? `水 ${i}` : `I pledge ${i}`));
        const { raw, pictures } = await pdfReport();
        assert.equal(pictures, 6);
        for (const page of raw.split('endstream').filter((part) => /\nBT\n/.test(part))) {
            const boxes = [...page.matchAll(/^1 0 0 1 54 ([-\d.]+) Tm \((.*)\) Tj$/gm)].filter((m) => m[2]).map((m) => [Number(m[1]) - 2, Number(m[1]) + 8])
                .concat([...page.matchAll(/^q [\d.]+ 0 0 ([\d.]+) 54 ([-\d.]+) cm/gm)].map((m) => [Number(m[2]), Number(m[2]) + Number(m[1])])).sort((a, b) => b[1] - a[1]);
            boxes.forEach(([foot, top], i) => assert.ok(foot > 30 && top < 842 - 30 && (!i || top <= boxes[i - 1][0]), `${height}: ${JSON.stringify(boxes)}`));
        }
    }
});

test('what staff rejected or still has to judge is not printed, whatever its words or the saved tone say', async () => {
    const tones = [undefined, 'positive', 'neutral', 'negative', 'needs_review'];
    feedback = ['rejected', 'pending'].flatMap((pledgeStatus) => tones.map((pledgeSentiment) => signOff(`${pledgeStatus} ${pledgeSentiment}`, { pledgeStatus, pledgeSentiment }))).concat(signOff('I pledge to walk', { pledgeStatus: 'approved' }));
    const csv = await csvReport(), pdf = await pdfReport();
    assert.doesNotMatch(csv + pdf.all, /rejected (undefined|positive|neutral|negative|needs)|pending (undefined|positive|neutral|negative|needs)/);
    assert.deepEqual(['Approved Pledges', 'Pending Pledges', 'Rejected Pledges'].map((label) => numberOf(csv, label)), [1, 5, 5]);
    const status = (await get('data-export/feedback/full')).text.match(/"(approved|pending|rejected)"/g);
    assert.deepEqual(['approved', 'pending', 'rejected'].map((name) => status.filter((s) => s === `"${name}"`).length), [1, 5, 5]);
});

test('a flagged word with a letter in it that nobody sees is still a flagged word', async () => {
    feedback = ['st\u200bupid', 'stu\u200dpid', 'st\u00adupid', '\uff53\uff54\uff55\uff50\uff49\uff44', 'st\0upid'].map((word, i) => signOff(`my friend ${i} is ${word}`)).concat(signOff('I pledge to walk 我走路 நான் 🌱👨‍👩‍👧'));
    const csv = await csvReport(), pdf = await pdfReport();
    assert.doesNotMatch(csv + pdf.all, /my friend/);
    assert.deepEqual([numberOf(csv, 'Flagged Pledges'), /I pledge to walk/.test(csv)], [5, true]);
});

test('the school report counts what is in Feedback now, and the month begins at midnight in Singapore', async () => {
    const day = new Date(Date.now() + 8 * 3600e3), first = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1) - 8 * 3600e3;
    feedback = [signOff('in the first minute', {}, { created_at: new Date(first + 1000) }), signOff('the second before', {}, { created_at: new Date(first - 1000) }), signOff('in the archive', {}, { archive_status: 'archived' })];
    const csv = await csvReport();
    assert.deepEqual(['Feedback Submissions', 'Pledges This Month'].map((label) => numberOf(csv, label)), [2, 1]);
    feedback = [signOff('a', {}, { photo_path: 'photos/a.png' }), signOff('b', {}, { photo_path: 'photos/b.png', archive_status: 'archived' })];
    for (const [route, names] of [['not-archived', ['a']], ['archived', ['b']], ['all', ['a', 'b']]]) assert.deepEqual(Object.keys(unzip((await get(`data-export/photos/${route}`)).bytes)).sort(), [...names.map((name) => `photos/raw/${name}.png`), 'readme.txt'], route);
});

test('a browser that leaves while the database is asked gets no zip made', async (t) => {
    const errors = [], error = console.error, before = zips.length;
    console.error = (...words) => errors.push(words.join(' '));
    t.after(() => { console.error = error; late = null; });
    feedback = [signOff('a', {}, { photo_path: 'photos/a.png' })];
    const asked = new Promise((resolve) => { late = resolve; });
    const request = http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/admin/data-export/photos/all' });
    request.on('error', () => {});
    const goOn = await asked;
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    goOn();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual([zips.length, errors], [before, []]);
});

test('the school report says what it counts, every topic of a pledge, and a class only when somebody gave one', async () => {
    feedback = [signOff('I pledge to walk', { pledgeTopics: ['climate-change', 'ocean-conservation'], pledgeTopic: 'climate-change' }), signOff('I pledge to swim', { pledgeTopic: 'ocean-conservation' })];
    let csv = await csvReport(), pdf = await pdfReport();
    assert.deepEqual(['Ocean Conservation', 'Climate Change'].map((label) => numberOf(csv, label)), [2, 1]);
    assert.doesNotMatch(csv + pdf.all, /Class|Not provided/);
    for (const text of [csv, pdf.all]) assert.match(text, /Archived and deleted ones are not counted/);
    const classes = Array.from({ length: 14 }, (_, i) => signOff('I pledge', { classGroup: `Class ${i}` }));
    feedback = [...classes, signOff('I pledge', { classGroup: 'you stupid idiots' })];
    csv = await csvReport(); pdf = await pdfReport();
    for (const text of [csv, pdf.all]) assert.match(text, /the 12 with the most pledges of 15/);
    for (const text of [csv, pdf.all]) assert.match(text, /the newest 10 of 15/);
    // a flagged word in the name of a class or a topic is not printed either
    feedback = [signOff('I pledge', { classGroup: 'Class 1' }), signOff('I pledge', { classGroup: 'you stupid idiots', pledgeTopics: ['climate-change', 'you stupid idiots'] })];
    csv = await csvReport(); pdf = await pdfReport();
    assert.doesNotMatch(csv + pdf.all, /stupid/);
    for (const text of [csv, pdf.all]) assert.match(text, /Class 1[^]*Not provided/);
    // but the name that staff gave a topic stays, whatever words it has
    feedback = [signOff('I pledge', { pledgeTopic: 'help-the-poor' })];
    fs.writeFileSync(path.join(HOME, 'pledge-topics.json'), JSON.stringify([{ value: 'help-the-poor', label: 'Help the poor' }]));
    try { assert.equal(numberOf(await csvReport(), 'Help the poor'), 1); } finally { fs.rmSync(path.join(HOME, 'pledge-topics.json')); }
});

// <Jun Kai end>
