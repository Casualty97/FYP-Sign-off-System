// Owner: Role 3, Jun Kai.
// Unit tests for part 7 of the incident file, "What staff checked with the guide": filePart() and file() of
// frontend/admin/js/maintenanceGuide.js and its hook in maintenanceIncidents.js. The guide objects are made from saved
// steps by the real rules, with the builders of maintenanceGuideWords.test.js, and the whole file is drawn by the real
// page scripts on the stand in of incidentFileEpisode.test.js. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC, and the tests read them
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// everything above the first test of another test file
function above(name, wanted) {
    const head = fs.readFileSync(path.join(__dirname, name), 'utf8').split('\r\n').join('\n').split("\ntest('")[0];
    const lab = { exports: {} };
    new Function('require', 'module', '__dirname', `${head}\nmodule.exports = { ${wanted} };`)(require, lab, __dirname);
    return lab.exports;
}
const { guide, rules, guideOf, words, opened, started, startedWith, answered, rechecked, step, event, closing, reading, archive, run, exported, job, servers, pc, askedOf, CLOSED, RUNNING, POOL, BUSY, INCIDENT, OPENED, EVERY, at, iso, clock, has, hasNot, count } =
    above('maintenanceGuideWords.test.js', 'guide, rules, guideOf, words, opened, started, startedWith, answered, rechecked, step, event, closing, reading, archive, run, exported, job, servers, pc, askedOf, CLOSED, RUNNING, POOL, BUSY, INCIDENT, OPENED, EVERY, at, iso, clock, has, hasNot, count');
// the panel in one piece
const panelOf = (g, view) => Object.values(guide.panel(g, view)).join('');
const { closingOf } = require('../../backend/features/aiops/fixRuns');
const { filePage, read } = above('incidentFileEpisode.test.js', 'filePage, read');

const DAY = (ms) => new Date(ms).toISOString().slice(0, 10) + ' at ' + clock(ms);
const VIEW = { clock, day: DAY };
const shown = []; // everything that was drawn here, for the test of the words that part 7 may not hold
const html = (g, view) => { const out = guide.filePart(g, { ...VIEW, ...view }); shown.push(out); return out; };
const part = (g, view) => words(html(g, view));
const WRAP = ['<div class="mt-file-wide"><section class="mt-fsec mt-inv mt-checked"><h4><i>7</i>What staff checked with the guide</h4>', '</section></div>'];
const only = (...lines) => WRAP[0] + lines.map((text) => `<p class="mt-soft">${text}</p>`).join('') + WRAP[1];
const LAST = '<p class="mt-gap"><b>The cause was not confirmed.</b></p>' + WRAP[1];
// the lines of one saved step: its time, what staff did, and what came out of it
const stepsOf = (out) => [...out.split('<ul class="mt-log is-steps">')[1].split('</ul>')[0].matchAll(/<li class="is-none"><i><\/i><time>([^<]*)<\/time><span>([^<]*)((?:<small>[^<]*<\/small>)*)<\/span><\/li>/g)].map((m) => [words(m[1]), words(m[2]), ...m[3].split('</small>').slice(0, -1).map(words)]);
const foundOf = (out) => [...out.split('mt-walk-list">')[1].split('</ul>')[0].matchAll(/<li data-v="(\w+)"><span class="mt-inv-here">([^<]*)<\/span>(.*?)<\/li>/g)].map((m) => [m[1], words(m[2]), words(m[3])]);

const FULL = () => [opened(), started(1240, { archive: archive([run(at(11), at(24))]), exports: exported([job(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), servers: POOL, pc: BUSY }),
    answered(33, 'backup', 'not-found-out'), answered(35, 'disk', 'mysql'), rechecked(reading(46, 14)), closing()];

test('an incident without a guide has no part 7, and one without a saved step has one line', () => {
    for (const none of [null, undefined, '', 0]) assert.equal(html(none), '');
    // it says what is saved, and not what staff did: a save can have failed
    assert.equal(html(guideOf([opened()])), only('No step of the guide is saved for this incident.'));
    assert.equal(html(guideOf([opened(), closing()], CLOSED)), only('No step of the guide is saved for this incident.'));
    // a guide that cannot be shown is the line of the panel
    for (const [g, code] of [[{ v: 1, refused: 'no-opening' }, 'no-opening'], [{ v: 1, refused: 'error' }, 'error'], [{ v: 1, refused: 'new-code' }, 'error'], [{ v: 1, refused: null }, 'error']]) {
        assert.equal(html(g), only(guide.WORDS.refused[code]), code);
        has(words(panelOf(g, VIEW)), words(guide.WORDS.refused[code]));
    }
    assert.equal(html({ ...guideOf([opened(), started()]), v: 2 }), only(guide.WORDS.note.newer));
});

test('that no step is saved is only said when no step can be missing', () => {
    const NOBODY = 'No step of the guide is saved for this incident.';
    // a saved step that cannot be read, a press that is still out, and steps of an opening before this one
    const broken = guideOf([opened(), event(at(31), 'guide', { v: 1, opening: OPENED, did: 'start', reading: 'soon' })]);
    assert.deepEqual([broken.summary.used, broken.summary.unread], [false, 1]);
    assert.equal(html(broken), only('1 saved step could not be read.'));
    const pressing = guideOf([opened()], {}, { pressing: true });
    assert.equal(html(pressing), only('A step was still being worked on or saved when this was read, so it may be missing here.'));
    const before = at(-7 * 24 * 60), again = guideOf([event(before, 'opened'), { ...step(31, 'start'), detail: { v: 1, opening: before, did: 'recheck', asked: null, checks: [], reading: null, result: null, archive: null, waits: null } },
        event(at(-6 * 24 * 60), 'resolved', { auto: true }), event(OPENED, 'reopened')]);
    assert.deepEqual([again.summary.used, { ...again.summary.others }], [false, { [before]: 1 }]);
    assert.equal(html(again), only('No step of the guide is saved for the newest opening of this incident.', `An earlier opening on ${DAY(before)} also has 1 saved step.`));
    for (const g of [broken, pressing, again]) hasNot(part(g), NOBODY);
    // beside saved steps the same lines stand at the end, so the file does not read as complete
    const full = { ...guideOf(FULL(), CLOSED), pressing: true };
    const missing = html({ ...full, summary: { ...full.summary, unread: 2, others: { [before]: 3 } } });
    assert.ok(missing.endsWith('<p class="mt-soft">2 saved steps could not be read.</p><p class="mt-soft">A step was still being worked on or saved when this was read, so it may be missing here.</p>' +
        `<p class="mt-soft">An earlier opening on ${DAY(before)} also has 3 saved steps.</p>` + LAST));
});

test('a file with every kind of step tells what is confirmed, what was found, each step with its time, and ends with the cause that was not confirmed', () => {
    const out = html(guideOf(FULL(), CLOSED));
    assert.ok(out.startsWith(WRAP[0]) && out.endsWith(LAST));
    has(words(out), 'Confirmed: at least 3 database checks in a row were slow, and the incident opened on 2026-12-17 at 06:16. The slowest answer that the alarm saw was 1,310 ms. Usual answer: 11 ms. Confirmed: requests waited for a free database connection. Confirmed: an archive ran from 06:11 to 06:24.',
        'This incident closed at 06:56, because the alarm had been quiet for long enough (10 minutes with today\'s setting). That does not say why it was slow. The slow answers began between 06:09 and 06:14.', '5 possible causes so far. That is not proof.',
        'The app keeps no record of these, so none of them is ruled out: MySQL backups,');
    // the restart was offered and nobody said whether it was done: that is not a step that was left out
    hasNot(words(out), 'left out');
    // two steps with one reason stand in one line
    assert.equal(part(guideOf([opened(), started(), closing()], CLOSED)).split('left out').length - 1, 1);
    has(part(guideOf([opened(), started(), closing()], CLOSED)), 'Task Manager and Restart of MySQL: left out, because the incident is closed,');
    assert.deepEqual(foundOf(out).map(([v, tag, text]) => [v, tag, text.slice(0, 40)]), [['lead', 'Possible cause, not proven', 'An archive ran from 06:11 to 06:24. Whic'], ['lead', 'Possible cause, not proven', 'An export was started at 06:12. Its end '], ['lead', 'Possible cause, not proven', 'The readings from inside the kiosk serve'],
        ['lead', 'Possible cause, not proven', 'The server PC was busy: CPU reached 91% '], ['lead', 'Possible cause, not proven', 'Staff said that MySQL (mysqld) used the '], ['unknown', 'Not known', 'Staff could not find out whether a backu']]);
    assert.deepEqual(stepsOf(out), [
        ['06:31', 'Started the checks', 'The check at 06:31: 1,240 ms.', 'Archive: Possible cause, not proven. Exports and clean ups: Possible cause, not proven. Kiosk servers: Possible cause, not proven. Server PC: Possible cause, not proven.'],
        ['06:33', 'Answered a question', 'Staff could not find out whether a backup or other work on the database was planned.'],
        ['06:35', 'Answered a question', 'Staff said that MySQL (mysqld) used the disk most when they looked. That was later than the start of the incident.'],
        ['06:46', 'Checked the database again', 'The check at 06:46: 14 ms. Better: under the alarm line at this check, slow at the one before.']
    ]);
    has(words(out), 'The newest check of the database Better: under the alarm line at this check, slow at the one before. The check at 06:31: 1,240 ms. The check at 06:46: 14 ms. Alarm line: 500 ms with the setting of that time. Usual answer: 11 ms.');
    // while it is open nothing is said about a closing, and one good answer does not stand for the end of it
    const open = part(guideOf(FULL().slice(0, -1)));
    hasNot(open, 'closed at', 'still open');
    has(open, 'One answer under the alarm line does not show that it will last. The incident closes by itself after 10 minutes without the alarm.');
    // what the evidence does not hold is said as that
    has(part(guideOf([opened(), started()], { evidence: null })), 'How many database checks in a row were slow is not recorded, and the incident opened on 2026-12-17 at 06:16. The slowest answer that the alarm saw was not recorded. The usual answer time is not recorded.');
    has(part(guideOf([opened(), started()]), { day: () => '' }), 'and the incident opened at 06:16.');
});

test('part 7 says what the panel says: each check, the same newest check, and the closing in the words of its code', () => {
    const gone = archive([run(at(11), null, { live: false })], { starting: false });
    const LONG = askedOf({ now: at(200) });
    const states = {
        'one step': guideOf([opened(), started()]), 'a running archive': guideOf([opened(), started(1240, RUNNING)], {}, {}, { busy: true }), 'every kind': guideOf(FULL().slice(0, -1)), 'an end that was never saved': guideOf([opened(), started(1240, { archive: gone })]),
        'nothing readable': guideOf([opened(), startedWith(null, { archive: archive(null), exports: exported(null), servers: servers({}, { now: OPENED + 30000 }), pc: pc(null) })]), 'no answer': guideOf([opened(), started(null)]),
        'too early': guideOf([opened(), started(1240, { archive: archive([], { busy: true }), servers: servers({}, { now: OPENED + 30000 }) })]),
        'a start that is not known': guideOf([opened(), step(31, 'start', { asked: askedOf({ unread: true }), checks: [archive([])], reading: reading(31, 1240) })]), 'worse, then the same': guideOf([opened(), started(700), rechecked(reading(46, 1400), reading(31, 700))]),
        'another run of the server': guideOf([opened(), started(), rechecked(reading(46, 900, { pid: 9, started: at(40) }))]), 'just woken up': guideOf([opened(), started(), rechecked(reading(46, 900, { rounds: 'woke-up' }))]),
        'much faster, and still slow': guideOf([opened(), started(4900), rechecked(reading(46, 520), reading(31, 4900), { archive: { code: 'too-early', at: at(46) } })]),
        'long after the start': guideOf([opened(), startedWith(reading(31, 1240), { archive: archive([run(at(180), at(190))], { asked: LONG, now: at(200) }), exports: exported([job(at(190), 'DATA_EXPORT_PLEDGES')], { asked: LONG }) })]),
        'restarted by hand': guideOf([opened(), started(), answered(33, 'backup', 'no'), answered(34, 'disk', 'nothing'), answered(40, 'restart', 'done')])
    };
    // the panel gives advice for the next minutes and names today's setting. A file that is read days later does neither
    const now = [' Try again in a moment.', ' Try again then.', ' Check again in a few minutes.'];
    const asFile = (text) => now.reduce((left, part) => left.split(part).join(''), text).split("ms with today's setting.").join('ms with the setting of that time.');
    const seen = new Set();
    for (const [name, g] of Object.entries(states)) {
        const out = html(g), file = words(out), panel = words(panelOf(g, { ...VIEW, now: at(60) })), told = new Set();
        for (const c of [...g.summary.leads, ...g.summary.notKnown, ...g.summary.clear]) {
            const line = guide.checkLine(c, { every: EVERY }, VIEW), small = line.small.filter((text) => !told.has(text) && told.add(text)), said = words([line.tag, line.text, ...small].join(' '));
            // the panel has the checks that found nothing in one line, and the ones that could not be read in another
            const name = guide.WORDS.check[c.key], record = rules.RECORDS.includes(c.key);
            if (record && c.outcome === 'clear' && !(c.runs || c.jobs || []).length) has(panel, `${name} (${clock(c.from)} to ${clock(c.to)})`);
            else if (record && c.reason === 'unreadable') assert.match(panel, new RegExp('Could not be read: [^.]*' + name));
            else if (c.reason !== 'not-asked') has(panel, words(line.text));
            has(file, asFile(said));
            for (const part of now) if (said.includes(part)) seen.add(part);
        }
        assert.equal(foundOf(out).length, g.summary.leads.length + g.summary.notKnown.length + g.summary.clear.length, name);
        // the panel says the newest answer in its first line, so what is left of its reading is a part of the one in the file
        const read = (text) => words((text.match(/<div class="mt-walk-read">.*?<\/div>/) || [''])[0]), short = asFile(read(panelOf(g, { ...VIEW, now: at(60) })));
        assert.equal(short === '', read(out) === '', name);
        for (const sentence of short.split(/(?<=\.) /).filter(Boolean)) has(read(out), sentence);
        if (words(panelOf(g, VIEW)).includes(now[2])) seen.add(now[2]);
        for (const part of now) hasNot(file, part.trim());
        assert.equal(stepsOf(out).length, g.summary.steps.length, name);
        assert.ok(out.endsWith(LAST), name);
    }
    assert.deepEqual([...seen].sort(), [...now].sort(), 'each piece of advice that the file leaves out was really in the panel');
    has(part(states['nothing readable']), 'No answer time of the database is saved with these steps.', '4 checks of the records gave no result. This does not mean that nothing ran.');
    has(part(states['an end that was never saved']), 'An archive run started at 06:11 and no end is recorded for it.');
    has(part(states['much faster, and still slow']), 'Still over the alarm line, but faster: 4,900 ms at the check before and 520 ms at this one. One answer each is too little to say that it stays that way.');
    has(part(states['long after the start']), 'The records do not explain it.', 'Also while it was slow An archive ran from 09:00 to 09:10.', 'Also while it was slow An export was started at 09:10.', 'Archive: Also while it was slow. Exports and clean ups: Also while it was slow.');
    has(part(states['restarted by hand']), '06:40 Answered a question Staff said that MySQL was restarted by hand.');
    // each way an incident can close
    for (const [detail, code] of [[{ auto: true }, 'quiet'], [{ auto: true, reason: 'detector-off' }, 'detector-off'], [{ by: 'Mei Ling' }, 'person'], [{}, 'not-known']]) {
        const g = guideOf([opened(), started(), closing(detail)], { ...CLOSED, resolved_by: detail.by || 'auto' });
        assert.equal(g.summary.closing, code);
        has(part(g), guide.say('closing', code, { closedAt: at(56), clearAfter: 10 }, VIEW));
        hasNot(part(g), 'Mei Ling');
    }
});

test('a step is told as it was at its time, and the list above it with the result that counts now', () => {
    const early = { archive: archive([run(at(11), null, { live: false })]), exports: exported(null) };
    const g = guideOf([opened(), started(1240, early), step(38, 'retry', { checks: [archive([run(at(11), at(24))]), exported([])], reading: reading(38, 1300), result: rules.compare(reading(31, 1240), reading(38, 1300), 5000) })]);
    const out = html(g);
    assert.deepEqual(stepsOf(out).map((line) => line.slice(0, 2).concat(line[line.length - 1].split(' Kiosk servers')[0])), [['06:31', 'Started the checks', 'Archive: Possible cause, not proven. Exports and clean ups: Could not be read.'],
        ['06:38', 'Tried the checks without a result again', 'Archive: Possible cause, not proven. Exports and clean ups: Nothing recorded.']]);
    assert.deepEqual(foundOf(out).filter(([, , text]) => /archive ran|Exports/.test(text)).map(([v]) => v), ['lead', 'clear']);
    // a later reading that the alarm contradicts is told with that, and nothing that looked settled in it stays
    const alarm = guideOf([opened(), started(), rechecked(reading(46, 14), reading(31, 1240), { archive: { code: 'fits', at: at(46) }, waits: { code: 'none-since', from: at(31), to: at(46) } })], { last_seen_at: iso(at(75)) });
    has(part(alarm), 'The alarm was still seen at 07:15, long after the newest check, so that check does not show how it went on.');
    hasNot(part(alarm), 'That fits the lead', 'No request has waited');
    // each step is held against the reading that stood before it, here a regular health check, and not against the newest one
    const [regular, first, last] = [reading(31, 900, { pid: null, started: null }), reading(46, 900), reading(50, 880)];
    const mixed = stepsOf(html(guideOf([opened(), startedWith(regular), rechecked(first, regular), step(50, 'recheck', { reading: last, result: rules.compare(first, last, 5000) })])));
    has(mixed[0][2], 'The regular check at 06:31: 900 ms.');
    has(mixed[1][2], "Can't tell: one of the two is a regular health check, which this guide did not take itself, so the two are not compared.");
    has(mixed[2][2], 'The same: slow both times.');
    // a reading of a check that found the PC just woken up says so in its step
    has(stepsOf(html(guideOf([opened(), startedWith(reading(31, 900, { rounds: 'woke-up' }))])))[0][2], '900 ms. The server PC has just woken up');
});

test('forty steps are all drawn, each once and in order, and none is cut', () => {
    const events = [opened(), started()];
    let last = reading(31, 1240);
    for (let i = 1; i < 40; i++) {
        const next = reading(31 + 3 * i, 700 + 11 * i);
        events.push(step(31 + 3 * i, 'recheck', { reading: next, result: rules.compare(last, next, 5000) }));
        last = next;
    }
    const g = guideOf(events), lines = stepsOf(html(g));
    assert.deepEqual([g.summary.steps.length, g.stepsLeft, lines.length], [40, 0, 40]);
    lines.forEach((line, i) => has(line.join(' '), clock(at(31 + 3 * i)), i ? (700 + 11 * i).toLocaleString('en-SG') + ' ms.' : '1,240 ms.'));
    assert.ok(html(g).endsWith(LAST));
});

test('part 7 takes every word from the list of the panel: another word there is another word here', () => {
    // a copy of the script whose words are all replaced by the name of their place
    const ctx = vm.createContext({ document: { getElementById: () => null }, incidentText: String });
    vm.runInContext(`var window = globalThis; ${read('analysis.js').match(/function escapeHtml\(text\) \{[^}]*\}/)[0]} ${read('vips.js').match(/function escapeHtmlSafe\(value\) \{[\s\S]*?\n\}/)[0]}`, ctx);
    const marked = vm.runInContext(`${read('maintenanceGuide.js')}\nmaintenanceGuide;`, ctx);
    vm.runInContext(read('maintenanceIncidents.js'), ctx);
    const places = [];
    const mark = (table, at) => Object.keys(table).forEach((key) => {
        if (table[key] && typeof table[key] === 'object') return mark(table[key], [...at, key]);
        const place = `[${[...at, key].join('/')}]`;
        places.push([place, table[key]]);
        table[key] = place;
    });
    mark(marked.WORDS, []);
    const g = guideOf(FULL(), CLOSED);
    const out = words(marked.filePart({ ...g, pressing: true, summary: { ...g.summary, leftOut: [{ key: 'restart', reason: 'closed' }], unread: 1, others: { [at(-99)]: 2 } } }, VIEW));
    for (const part of ['file/title', 'file/worst', 'file/found', 'file/steps', 'file/then', 'file/newest', 'file/saving', 'file/cause', 'closing/quiet', 'cause/pool', 'ended/known', 'did/start', 'did/recheck', 'result/better', 'band/under', 'backup/not-found-out', 'disk/mysql',
        'leftOut/closed', 'blindSpots/mysql-backup', 'note/unread', 'note/earlier', 'note/timed', 'outcome/lead', 'tag/staff', 'kind/export-started', 'order/unclear', 'check/archive']) has(out, `[${part}]`);
    // with the marks away, no sentence of the list is left that was typed a second time
    for (const [place, entry] of places) {
        const text = typeof entry === 'function' ? entry({}, () => 'a time') : entry;
        if (text.length > 24) hasNot(out, text);
        // only some steps have a warning
        assert.ok(text || place.endsWith('/dont]'), place);
    }
    // and each word that only the file has is used in one of its states
    const all = shown.map(words).join('\n');
    for (const [code, entry] of Object.entries(guide.WORDS.file)) has(all, typeof entry === 'function' ? 'The slowest answer that the alarm saw was 1,310 ms.' : entry, ...(code === 'worst' ? ['The slowest answer that the alarm saw was not recorded.'] : []));
});

test('part 7 has no button and no link, names nobody, takes nothing from the server as HTML and never sounds surer than the records', () => {
    const HOSTILE = '<img src=x onerror=alert(1)>';
    const deep = (v, change) => (Array.isArray(v) ? v.map((x) => deep(x, change)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'v' ? x : deep(x, change)])) : change(v));
    for (const g of [guideOf(FULL(), CLOSED), guideOf([opened(), started(1240, RUNNING)]), guideOf([opened()])]) {
        for (const change of [(v) => (typeof v === 'string' ? HOSTILE : v), (v) => (typeof v === 'number' ? HOSTILE : v), (v) => (typeof v === 'boolean' || v === null ? v : HOSTILE), () => null]) {
            const out = guide.filePart(deep(g, change), { clock: (ms) => '<u>' + ms + '</u>', day: (ms) => '<u>' + ms + '</u>' });
            assert.ok(out.length > 100);
            hasNot(out, '<img', '<u>', 'undefined', 'NaN', '[object');
        }
        for (const view of [{}, undefined, { clock: () => '' }]) hasNot(words(guide.filePart(g, view)), 'undefined', 'NaN', '[object');
    }
    has(html(guideOf(FULL(), CLOSED), { clock: (ms) => '<u>' + ms + '</u>' }), `<time>&lt;u&gt;${at(31)}&lt;/u&gt;</time>`);
    assert.ok(shown.length > 40, `${shown.length} drawn`);
    for (const out of shown) {
        hasNot(out, '<button', '<a ', 'href', 'data-act', 'class="mt-walk"', 'mt-walk-note', 'mt-btn');
        hasNot(words(out), 'caused by', 'fixed', 'solved', 'back to normal', 'normal', '\u2014', '\u2013', 'undefined', 'NaN', '[object', 'you checked', 'certainly', 'probably', 'likely', guide.UNKNOWN);
    }
});

// the whole incident file of a row, with the guide in the detail of the incident as the server sends it
async function wholeFile(row, given, { now = at(60), without = false } = {}) {
    const page = filePage({ ...INCIDENT, severity: 'warn', occurrences: 1, test: false, fix: null, fixRun: null, advice: null, ...row, id: 7 });
    page.clock.now = now;
    page.ctx.performance = performance;
    vm.runInContext(`${read('vips.js').match(/function escapeHtmlSafe\(value\) \{[\s\S]*?\n\}/)[0]} var window = globalThis;`, page.ctx);
    if (!without) vm.runInContext(read('maintenanceGuide.js'), page.ctx, { filename: 'maintenanceGuide.js' });
    page.story = { success: true, incident: page.ctx.incidentsList[0], started: iso(OPENED), events: FULL().slice(0, -1).map((e) => ({ ...e, incident_id: 7, detail: e.detail || {} })).filter((e) => e.type !== 'guide'), help: [], fix: null, fixKind: null, floor: null, ...given };
    await page.open();
    return page;
}

test('part 7 stands last in the incident file, over its full width, and only for an incident with a guide', async () => {
    const g = guideOf(FULL(), CLOSED);
    const file = (await wholeFile(CLOSED, { guide: g })).html();
    const at7 = file.indexOf(WRAP[0]);
    assert.ok(at7 > file.indexOf('<h4><i>6</i>') && file.indexOf('<h4><i>6</i>') > 0);
    assert.ok(file.slice(at7).startsWith(WRAP[0]) && file.includes(LAST + '</div><div class="mt-file-foot">'));
    // the times are written by the page, in Singapore
    has(words(file.slice(at7)), 'the incident opened on 17 December at 2:16 pm.', '2:31 pm Started the checks', '2:46 pm Checked the database again', 'The check at 2:46 pm: 14 ms.');
    // read days later it says the same, because the day stands in the first line. Only a time of another day has its own
    const late = reading(14 * 60, 900);
    const past = guideOf([opened(), started(), step(14 * 60, 'recheck', { reading: late, result: rules.compare(reading(31, 1240), late, 5000) }), closing()], CLOSED);
    for (const [days, midnight] of [[2, 'Fri 4:00 am'], [9, '18 Dec, 4:00 am']]) {
        const read = async (guideNow) => words((await wholeFile(CLOSED, { guide: guideNow }, { now: at(days * 24 * 60) })).html().split(WRAP[0])[1]);
        assert.equal(await read(g), words(file.slice(at7 + WRAP[0].length)));
        has(await read(past), 'opened on 17 December at 2:16 pm.', '2:31 pm Started the checks', `${midnight} Checked the database again`);
    }
    // an earlier opening of the same day has its time too
    has(words((await wholeFile(CLOSED, { guide: { ...g, summary: { ...g.summary, others: { [at(-120)]: 2 } } } })).html()), 'An earlier opening on 17 December at 12:00 pm also has 2 saved steps.');
    // a start that is a number and no date is left out
    has(words((await wholeFile(CLOSED, { guide: { ...g, summary: { ...g.summary, others: { 9e15: 1 } } } })).html()), 'An earlier opening also has 1 saved step.');
    has(words((await wholeFile({}, { guide: guideOf([opened()]) })).html()), '7 What staff checked with the guide No step of the guide is saved for this incident. Print the report');
    // no guide, a story that is still being read, and a page without the script
    const bare = await wholeFile({}, { guide: null }), old = await wholeFile({}, {}), other = await wholeFile({}, { guide: g }, { without: true });
    for (const page of [bare, old, other]) assert.equal(count(page.html(), 'What staff checked'), 0);
    assert.equal(bare.html(), other.html(), 'without a guide the file is what it was before');
    // a person who closed it is named in part 4 as before, and not in part 7
    const person = (await wholeFile({ ...CLOSED, resolved_by: 'Mei Ling' }, { guide: guideOf([opened(), started(), closing({ by: 'Mei Ling' })], { ...CLOSED, resolved_by: 'Mei Ling' }) })).html();
    assert.ok(count(person.split(WRAP[0])[0], 'Mei Ling') > 0);
    hasNot(person.split(WRAP[0])[1], 'Mei Ling');
});

test('part 7 is about the opening it names, also while the page still reads the file of an incident that opened again', async () => {
    const page = await wholeFile(CLOSED, { guide: guideOf(FULL(), CLOSED) });
    const seven = () => words(page.html().split(WRAP[0])[1]);
    const back = at(70);
    page.clock.now = at(75);
    page.setRow({ status: 'open', resolved_at: null, resolved_by: null, occurrences: 2, last_seen_at: iso(at(74)) });
    page.run('miPaintFile()');
    has(seven(), 'opened on 17 December at 2:16 pm.', 'This incident closed at 2:56 pm');
    const events = [...FULL(), event(back, 'reopened')];
    const now = guideOf(events, { last_seen_at: iso(at(74)) });
    page.ctx.next = JSON.parse(JSON.stringify(now));
    page.run('miData("7").guide = next; miPaintFile()');
    has(seven(), 'No step of the guide is saved for the newest opening of this incident. An earlier opening on 17 December at 2:16 pm also has 4 saved steps.');
    hasNot(seven(), 'closed at');
});

test('part 7 and part 4 of one file say the same about how the incident closed', async () => {
    const say = { quiet: ['Closed by itself', 'alarm had been quiet for long enough'], 'detector-off': ['Its check was switched off in Detection settings', 'its check was switched off'], person: ['Closed by Mei Ling', 'A person closed this incident'], 'not-known': ['Why it closed is not recorded.', 'How it closed is not recorded.'] };
    // the last one: a closing that was saved without its event, so the event of the row is missing
    for (const [detail, code] of [[{ auto: true }, 'quiet'], [{ auto: true, reason: 'detector-off' }, 'detector-off'], [{ by: 'Mei Ling' }, 'person'], [{ by: 'Mei Ling', reason: 'false-alarm' }, 'person'], [{}, 'not-known'], [null, 'not-known']]) {
        const row = { ...CLOSED, resolved_by: (detail && detail.by) || 'auto', verdict: null }, events = [opened(), started(), ...(detail ? [closing(detail)] : [])];
        const g = guideOf(events, row);
        const file = words((await wholeFile({ ...row, closing: closingOf({ ...INCIDENT, ...row }, { resolved: events[2] || null }, {}) }, { guide: g })).html());
        const [four, seven] = [file.split('4 How it ended')[1].split(' 5 What visitors')[0], file.split('7 What staff checked with the guide')[1]];
        for (const [other, texts] of Object.entries(say)) [four, seven].forEach((text, i) => (other === code ? has : hasNot)(text, texts[i]));
    }
});

test('the print view holds part 7: it may run over a page, and no step, result or title is torn from what belongs to it', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.css'), 'utf8').split('\r\n').join('\n');
    const print = css.split('@media print {').slice(1).map((block) => block.split('\n}')[0]).filter((block) => block.includes('mt-print-file')).join('\n');
    has(print, '#mt-file .mt-fsec.mt-inv { break-inside: auto; }', '#mt-file .mt-checked :is(li, .mt-walk-read) { break-inside: avoid; }', '#mt-file .mt-checked :is(h4, h5, h5 + p) { break-after: avoid; }', '#mt-file .mt-checked p:last-child { break-before: avoid; }');
    // nothing hides it, and each class it draws has a rule on the page
    for (const line of print.split('\n').filter((l) => l.includes('display: none'))) hasNot(line, 'mt-file-wide', 'mt-checked', 'mt-walk', 'mt-log');
    // paper is white: the dark colours, which the page makes from each rule of the screen, are not made from a rule for the print
    const scheme = read('colorScheme.js').split('\r\n').join('\n'), from = scheme.indexOf('function adminDarkRules(rules) {');
    const dark = vm.runInNewContext(`${scheme.slice(from, scheme.indexOf('\n}', from) + 2)} const adminDarkRule = (rule) => 'dark ' + rule.of; adminDarkRules`);
    const media = (mediaText, of) => ({ type: 4, media: { mediaText }, cssRules: [{ type: 1, of }] });
    assert.deepEqual([...dark([{ type: 1, of: 'screen' }, media('print', 'paper'), media('(max-width: 900px)', 'narrow')])], ['dark screen', '@media (max-width: 900px) { dark narrow }']);
    for (const name of new Set([...shown.join('').matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(' ')))) assert.ok(new RegExp(`\\.${name}(?![\\w-])`).test(css), name);
});
// <Jun Kai end>
