// Owner: Role 3, Jun Kai. <Jun Kai start>
// A kiosk that Operating Hours closed after somebody changed them. Off hours with a next opening are never a fault. A kiosk
// that no policy opens again is one, in every place that speaks of it. The saves run through the real functions of the server
// and the real scripts of the Maintenance page, each at its own time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

process.env.TZ = 'Asia/Singapore'; // the policies count in the zone of the PC
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'closed-after-change-'));
process.env.SCHEDULE_CONFIG_PATH = path.join(DIR, 'kiosk-schedules.json');
process.env.POLICY_CHANGES_PATH = path.join(DIR, 'policy-changes.json');
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => path.join(DIR, name), DATA: DIR });
const control = require('../../backend/features/serverControl/control');
const openState = require('../../backend/features/serverControl/openState');
const policies = require('../../backend/features/serverControl/policies');
const changes = require('../../backend/features/serverControl/policyChanges');
const draftCheck = require('../../backend/features/serverControl/draftCheck');
const { decide } = require('../../backend/features/maintenance/readiness');
const { incidentPage } = require('./helpers/incidentPage');
const { tabletsCheck, SAVES } = require('./helpers/readiness');

const JS = path.join(__dirname, '../../frontend/admin/js');
const PAGE = fs.readFileSync(path.join(JS, 'maintenance.js'), 'utf8').replace(/\r\n/g, '\n');
const MIN = 60000;
const t = (text) => new Date(`${text}:00+08:00`); // '2027-01-04T18:05', the time in Singapore
const iso = (ms) => new Date(ms).toISOString(), t0 = Date.UTC(2027, 0, 6);
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').trim();
const said = (text) => JSON.parse(JSON.stringify(text === undefined ? null : text)); // a value of the page's own context

const week = (start_time, end_time, more = {}) => ({ id: 1, schedule_name: 'Weekdays', action: 'active', is_active: true, schedule_type: 'weekly', days_of_week: [2, 3, 4, 5, 6], start_time, end_time, ...more });
const day = (date, more = {}) => ({ id: 2, schedule_name: 'Test day', action: 'active', is_active: true, schedule_type: 'specific_date', specific_date: date, start_time: '08:00', end_time: '18:00', ...more });
const stop = (more = {}) => ({ id: 3, schedule_name: 'Holiday', action: 'stop', is_active: true, schedule_type: 'daily', start_time: '00:00', end_time: '00:00', ...more });

test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// saves: [time, list, who] one after the other, from the list `first` on. Then what the server and the page say at `now`
function world({ first = [], saves, now, keep = null, mode = 'auto', modeAt = null, env = {}, byAdmin = false, lost = false }) {
    fs.rmSync(changes.FILE, { force: true });
    let list = first;
    const entries = saves.map(([at, after, who = 'jane']) => { const entry = changes.record({ who, before: list, after, at: t(at).getTime() }); list = after; return entry; });
    control.writeSchedulesConfig({ schedules: list });
    if (keep) changes.keep(entries[entries.length - 1].id, 'jane', { at: t(keep).getTime() });
    if (lost) fs.rmSync(changes.FILE, { force: true });
    const moment = t(now), work = { env, readMode: () => mode, readClosed: () => (byAdmin ? { by: 'jane' } : null) };
    const opts = { now: moment, work, modeSince: () => modeAt && t(modeAt).toISOString() };
    const change = changes.pending(opts);
    return { change, opts, open: openState.work({ ...work, now: moment }), meant: Boolean(change && change.kept), id: entries.length ? entries[entries.length - 1].id : null, now: moment.getTime() };
}

// the page of the Maintenance with this answer: the band, whether a card opens by itself, the card behind a click on the
// kiosk box, the box, and the button in the header
function pageOf({ change, open, meant, now }, { role = 'system_admin', steps = {}, state = 'ok', undone = null, ...more } = {}) {
    const page = incidentPage(now);
    page.parts['maintenance-page'] = { classList: { contains: () => true } };
    const status = { state, alarms: 'on', faults: [], week: null, lastRun: { at: iso(now - 2 * MIN), state,
        steps: ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, state: 'ok', ms: 12, summary: 'works', detail: key === 'questions' ? { count: 3 } : key === 'start' ? open : null, ...steps[key] })) }, ...more };
    status.readiness = decide({ status, open, meant, tablets: tabletsCheck([20, 40]), saves: SAVES, now });
    page.run(fs.readFileSync(path.join(JS, 'maintenanceLocal.js'), 'utf8') + '\n' + /function mtVerdict\(\) \{[\s\S]*?\n\}/.exec(PAGE)[0]);
    page.set({ o: status, change: change && JSON.parse(JSON.stringify(change)), undone, sessionStorage: { getItem: () => role } });
    page.run(`mt.overview = o; mt.loaded = true; mt.health = [{ key: 'kiosk', status: 'ok', summary: 'Reachable' }]; mt.localMode = null; incidentsList = []; incidentsLoadedAt = Date.now(); mi.html = new WeakMap();
        mtIncidentsRepaint = () => {}; miAutoShow = miPolicyLoad = () => {}; mi.policy.change = change; mi.policy.undone = undone;`);
    return page;
}
function look(seen, opts) {
    const page = pageOf(seen, opts);
    const band = said(page.run('(() => { const v = mtVerdict(), said = mtBandExtra(v); return { s: said.s || v.s, text: said.text, sub: said.sub, pill: said.pill, act: (mtBandAct(v, said) || {}).label || null, own: mi.policyOn }; })()'));
    const header = said(page.run('(() => { const v = maintenanceVerdict.verdict(o); return [v.s, v.dot, v.text]; })()'));
    const box = said(page.run("(() => { const n = maintenanceVerdict.nodes(o, mt.health).kiosk; return [n.s, n.line, n.title]; })()"));
    const clicked = page.run("miHideFault = () => {}; miShowPart('kiosk'); mi.policyOn");
    page.run(`${clicked ? 'miPolicyView' : 'miPartView'}(document.getElementById('mt-fault'))`);
    const card = { policy: clicked, tone: page.parts['mt-fault'].dataset.tone, tag: words(page.parts['mt-f-tag'].innerHTML), title: page.parts['mt-f-title'].textContent, sub: page.parts['mt-f-sub'].textContent, body: words(page.parts['mt-f-body'].innerHTML), html: page.parts['mt-f-body'].innerHTML };
    return { page, band, header, box, card };
}

const STUCK = 'The kiosk is closed, and no policy opens it again.', CLOSED = 'The kiosk is closed by Operating Hours.';
const until = (when) => `Visitors see the closed screen until ${when}.`;

// off hours with a next opening. line: what the band says about the change, or null when the change is not what is special now
const CALM = [
    ['the first policy, saved in the evening', { saves: [['2027-01-04T18:05', [week('08:00', '17:00')]]], now: '2027-01-04T18:06' }, 'Tue 8:00 am', 'jane added "Weekdays" in Operating Hours at 6:05 pm.'],
    ['the same evening after midnight', { saves: [['2027-01-04T18:05', [week('08:00', '17:00')]]], now: '2027-01-05T00:32' }, '8:00 am', 'jane added "Weekdays" in Operating Hours on Mon 6:05 pm.'],
    ['three evenings later it is a normal evening', { saves: [['2027-01-04T18:05', [week('08:00', '17:00')]]], now: '2027-01-07T23:00' }, 'Fri 8:00 am', null],
    ['Friday evening to Monday', { saves: [['2027-01-04T18:05', [week('08:00', '17:00')]]], now: '2027-01-08T23:00' }, 'Mon 8:00 am', null],
    ['a day that ends earlier', { first: [week('08:00', '18:00')], saves: [['2027-01-08T15:05', [week('08:00', '17:00')]]], now: '2027-01-08T17:30' }, 'Mon 8:00 am', 'jane edited "Weekdays" in Operating Hours at 3:05 pm.'],
    ['the same after the old end of the day, when both lists say closed', { first: [week('08:00', '18:00')], saves: [['2027-01-08T15:05', [week('08:00', '17:00')]]], now: '2027-01-08T19:00' }, 'Mon 8:00 am', null],
    ['the same on the next working day', { first: [week('08:00', '18:00')], saves: [['2027-01-08T15:05', [week('08:00', '17:00')]]], now: '2027-01-11T17:30' }, 'Tue 8:00 am', null],
    ['the same in the minute it closes on the next working day', { first: [week('08:00', '18:00')], saves: [['2027-01-08T15:05', [week('08:00', '17:00')]]], now: '2027-01-11T17:00' }, 'Tue 8:00 am', null],
    ['hours that begin later, on the next morning', { first: [week('08:00', '17:00')], saves: [['2027-01-06T15:00', [week('10:00', '19:00')]]], now: '2027-01-07T09:00' }, '10:00 am', 'jane edited "Weekdays" in Operating Hours on Wed 3:00 pm.'],
    ['a day taken out, on the first of those days', { first: [week('08:00', '17:00')], saves: [['2027-01-06T15:00', [week('08:00', '17:00', { days_of_week: [2, 3, 4, 5] })]]], now: '2027-01-08T10:00' }, 'Mon 8:00 am', 'jane edited "Weekdays" in Operating Hours on Wed 3:00 pm.'],
    ['a day taken out, a week later', { first: [week('08:00', '17:00')], saves: [['2027-01-06T15:00', [week('08:00', '17:00', { days_of_week: [2, 3, 4, 5] })]]], now: '2027-01-15T10:00' }, 'Mon 8:00 am', null],
    ['one policy deleted, the other one opens on Saturday', { first: [week('08:00', '17:00'), week('10:00', '15:00', { id: 5, schedule_name: 'Saturday', days_of_week: [7] })], saves: [['2027-01-05T10:00', [week('10:00', '15:00', { id: 5, schedule_name: 'Saturday', days_of_week: [7] })]]], now: '2027-01-05T10:05' }, 'Sat 10:00 am', 'jane deleted "Weekdays" in Operating Hours at 10:00 am.'],
    ['9:00 typed instead of 18:00, in the middle of the day', { first: [week('08:00', '18:00')], saves: [['2027-01-12T09:50', [week('08:00', '09:00')]]], now: '2027-01-12T10:00' }, 'Wed 8:00 am', 'jane edited "Weekdays" in Operating Hours at 9:50 am.'],
    ['a Stop that ends later today', { first: [week('08:00', '18:00')], saves: [['2027-01-12T13:30', [stop({ schedule_name: 'Cleaning', start_time: '13:00', end_time: '17:00' }), week('08:00', '18:00')]]], now: '2027-01-12T14:00' }, '5:00 pm', 'jane added "Cleaning" in Operating Hours at 1:30 pm.'],
    ['the same Stop, one day later', { first: [week('08:00', '18:00')], saves: [['2027-01-12T14:00', [stop({ schedule_name: 'Cleaning', start_time: '13:00', end_time: '17:00' }), week('08:00', '18:00')]]], now: '2027-01-13T14:00' }, '5:00 pm', null],
    ['a public holiday that was saved the week before', { first: [week('08:00', '17:00')], saves: [['2027-01-26T15:00', [day('2027-02-05', { action: 'stop', schedule_name: 'New Year', start_time: '00:00', end_time: '00:00' }), week('08:00', '17:00')]]], now: '2027-02-05T10:00' }, 'Mon 8:00 am', 'jane added "New Year" in Operating Hours on 26 Jan, 3:00 pm.'],
    ['the end of the year', { first: [week('08:00', '17:00')], saves: [['2026-12-31T16:00', [week('08:00', '16:30')]]], now: '2026-12-31T16:45' }, 'Fri 8:00 am', 'jane edited "Weekdays" in Operating Hours at 4:00 pm.'],
    ['the first minutes of the new year', { first: [week('08:00', '17:00')], saves: [['2026-12-31T16:00', [week('08:00', '16:30')]]], now: '2027-01-01T00:05' }, '8:00 am', null],
    ['the wrong month was typed, so the next opening is far away', { saves: [['2027-01-05T09:00', [day('2027-07-05')]]], now: '2027-02-20T12:00' }, 'Mon, 5 Jul 8:00 am', 'jane added "Test day" in Operating Hours on 5 Jan, 9:00 am.']
];
for (const [name, at, opens, line] of CALM) {
    test(`off hours with a next opening are no fault: ${name}`, () => {
        const seen = world(at), { band, header, box, card } = look(seen);
        assert.deepEqual([band.s, band.text, band.pill, band.own], ['meant', CLOSED, '', false], 'the band is calm and no card opens by itself');
        assert.ok(band.sub.includes(until(opens)), band.sub);
        assert.deepEqual([header, box.slice(0, 2)], [['meant', 'Closed', CLOSED], ['closed', 'Opens ' + opens]]);
        if (line) {
            assert.ok(band.sub.startsWith(line.replace(/"/g, '&quot;')), band.sub);
            assert.equal(band.act, 'Look at the change');
            assert.doesNotMatch(band.sub, /Checked/, 'the map says when');
            assert.deepEqual([card.policy, card.tone, card.tag, card.title, card.sub], [true, 'grey', 'Closed', CLOSED, `Opens ${opens}.`]);
        } else assert.deepEqual([seen.change, band.act, card.policy, card.title], [null, null, false, 'Kiosk server'], band.sub);
        for (const text of [band.sub, card.body, card.title]) assert.doesNotMatch(text, /opening hours|Nothing reopens|no policy opens/, text);
    });
}

// closed, and no policy opens it again. since: when it really closed, null when it was closed before the first save that is known. back: putting the last change back helps
const EVERY = [week('08:00', '17:00')], OVER = [day('2027-01-13')];
const STUCKS = [
    ['a policy for one day that is over', { saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T10:00' }, 'Wed 6:00 pm', true],
    ['the same in the minute it closes', { saves: [['2027-01-13T10:00', OVER]], now: '2027-01-13T18:00' }, '6:00 pm', true],
    ['the same three weeks later', { saves: [['2027-01-13T10:00', OVER]], now: '2027-02-03T10:00' }, 'Wed, 13 Jan 6:00 pm', true],
    ['the normal hours were switched off while a policy for one day was left', { first: [...OVER, ...EVERY], saves: [['2027-01-13T10:00', [...OVER, week('08:00', '17:00', { is_active: false })]]], now: '2027-01-14T03:00' }, 'Wed 6:00 pm', true],
    ['the last Active policy was deleted at night and a Stop policy stays', { first: [stop({ schedule_type: 'weekly', days_of_week: [1] }), ...EVERY], saves: [['2027-01-05T22:00', [stop({ schedule_type: 'weekly', days_of_week: [1] })]]], now: '2027-01-05T22:01' }, null, true],
    ['a Stop policy that never ends', { first: EVERY, saves: [['2027-01-05T09:00', [stop(), ...EVERY]]], now: '2027-01-05T09:01' }, '9:00 am', true],
    ['the policy of the one day got another name afterwards', { saves: [['2027-01-13T10:00', OVER], ['2027-01-14T09:00', [day('2027-01-13', { schedule_name: 'Test' })], 'ben']], now: '2027-01-14T10:00' }, 'Wed 6:00 pm', false]
];
for (const [name, at, since, back] of STUCKS) {
    test(`a kiosk that no policy opens again is a fault in every place: ${name}`, () => {
        const seen = world(at), { band, header, box, card } = look(seen);
        assert.deepEqual([band.s, band.text, band.pill, band.own], ['warn', STUCK, 'Closed', true], 'amber, and the card opens by itself');
        assert.deepEqual([header, box], [['warn', 'Needs a look: kiosk closed', STUCK], ['warn', 'Closed now', 'Closed by Operating Hours, and no policy opens it again']]);
        assert.deepEqual([card.policy, card.tone, card.tag, card.title, card.sub], [true, 'amber', 'No opening planned', STUCK, since ? `Closed since ${since}.` : '']);
        assert.match(card.body, /Nothing reopens it until Operating Hours changes\..*Was the kiosk closed on purpose\?/);
        assert.match(card.html, back ? /class="mt-btn is-main" data-act="policy-undo"/ : /class="mt-btn is-main" data-act="hours">Open Operating Hours</);
        assert.equal(card.html.includes('policy-undo'), back, 'the last change is only offered to be put back when that opens the kiosk');
        assert.match(card.html, /data-act="policy-keep"/);
    });
}

test('"Closed since" names a time at which the kiosk was closed, also after the mode was switched, and no time when that is not known', () => {
    const closedAt = (seen, ms) => openState.work({ ...seen.opts.work, now: new Date(ms) }).open === false;
    for (const [name, at] of [...CALM.filter((c) => c[3]), ...STUCKS]) {
        const seen = world(at), since = Date.parse(seen.change.since);
        if (seen.change.since === null) { assert.match(name, /deleted at night/); continue; }
        assert.ok(closedAt(seen, since), `${name}: ${seen.change.since}`);
        assert.ok(since <= seen.now, name);
    }
    // saved again and again while it was closed: the time stays the one of the closing
    const many = ['09:00', '09:05', '09:10'].map((at, i) => ['2027-01-14T' + at, [day('2027-01-13', { schedule_name: 'Test ' + i })]]);
    const at = { saves: [['2027-01-13T10:00', OVER], ...many], now: '2027-01-14T10:00' };
    assert.equal(world(at).change.since, t('2027-01-13T18:00').toISOString());
    // the list of changes does not reach back to it, or has a gap
    assert.equal(world({ first: OVER, saves: many, now: at.now }).change.since, null);
    world(at);
    const log = JSON.parse(fs.readFileSync(changes.FILE, 'utf8'));
    log.changes.splice(1, 1);
    fs.writeFileSync(changes.FILE, JSON.stringify(log));
    assert.equal(changes.pending({ now: t(at.now), work: { env: {}, readMode: () => 'auto', readClosed: () => null }, modeSince: () => null }).since, null);
    // saved in manual mode at 3 pm, the mode was switched to automatic at 7 pm
    const late = { saves: [['2027-01-13T19:10', [day('2027-01-12')]]], now: '2027-01-13T21:00', modeAt: '2027-01-13T20:00' };
    assert.equal(world(late).change.since, t('2027-01-13T20:00').toISOString());
    // the clock of the PC was set back behind the save
    const back = world({ saves: [['2027-01-13T10:00', [day('2027-01-12')]]], now: '2027-01-13T09:00' });
    assert.deepEqual([back.change.since, look(back).card.sub], [null, '']);
});

test('nothing is a fault while the policies do not close the kiosk, or an admin closed it', () => {
    const at = { saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T10:00' };
    for (const more of [{ mode: 'manual' }, { mode: 'unknown' }, { env: { KIOSK_AUTOMATION: 'off' } }, { env: { KIOSK_AUTOMATION: 'dry-run' } }]) {
        const seen = world({ ...at, ...more });
        assert.deepEqual([seen.change, seen.open.open, look(seen).header[0]], [null, true, 'ok'], JSON.stringify(more));
    }
    const hand = world({ ...at, mode: 'manual', byAdmin: true });
    assert.deepEqual([hand.change, look(hand).band.text, look(hand).band.act], [null, 'The kiosk is closed by an admin.', 'Open Operating Hours']);
});

test('"Keep it closed" counts from the last closing on, so an answer from before a planned day does not hide what comes after it', () => {
    const at = { saves: [['2027-01-11T18:00', OVER]], now: '2027-01-14T10:00' };
    const meant = look(world({ ...at, keep: '2027-01-13T19:00' }));
    assert.deepEqual([meant.band.s, meant.band.text, meant.band.pill, meant.header[0], meant.box[0]], ['meant', CLOSED, 'Closed on purpose', 'meant', 'closed']);
    const before = look(world({ ...at, keep: '2027-01-11T18:05' })); // the day was still to come then
    assert.deepEqual([before.band.s, before.band.text, before.header[0]], ['warn', STUCK, 'warn']);
    // so it is asked again, and the new answer counts. After that the first one stays
    const seen = world({ ...at, keep: '2027-01-11T18:05' });
    for (const [who, when] of [['ben', '2027-01-14T10:00'], ['kim', '2027-01-14T10:01']]) assert.equal(changes.keep(seen.id, who, { ...seen.opts, at: t(when).getTime() }).kept.by, 'ben');
    const again = changes.pending({ ...seen.opts, now: t('2027-01-14T10:05') });
    assert.equal(again.kept.by, 'ben');
    assert.equal(look({ ...seen, change: again, meant: true }).header[0], 'meant');
});

test('a kiosk that no policy opens again is a fault without a name when nobody knows who changed the hours', () => {
    const seen = world({ saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T10:00', lost: true }), { band, header, card } = look(seen);
    assert.deepEqual([seen.change, band.s, band.text, band.act, header[0]], [null, 'warn', STUCK, 'Open Operating Hours', 'warn']);
    assert.deepEqual([card.policy, card.tone], [false, 'amber']);
    assert.match(card.body, /closed now, closed by Operating Hours, and no policy opens it again/);
    assert.equal(look(seen, { role: 'IT_staff' }).band.act, null, 'Operating Hours is only for a System Admin');
});

test('a mail account or a test table that does not work does not hide a kiosk that no policy opens again', () => {
    const stuck = world({ saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T10:00' });
    const mail = { state: 'warn', steps: { mail: { state: 'warn', summary: 'the mail server cannot be reached', detail: { status: 'down' } } } };
    const both = look(stuck, mail);
    assert.deepEqual([both.band.s, both.band.text, both.band.act, both.header[2]], ['warn', STUCK, null, STUCK]);
    assert.match(both.page.run('maintenanceVerdict.verdict(o)').sub, /emails may not be sent/);
    // a fault that stops the sign off still comes first
    const down = look(stuck, { state: 'down', steps: { db: { state: 'down', summary: 'No answer' } } });
    assert.equal(down.band.s, 'fault');
    // and in normal off hours the mail account is the sentence, as before
    const calm = look(world({ saves: [['2027-01-04T18:05', EVERY]], now: '2027-01-04T18:06' }), mail);
    assert.match(calm.band.text, /emails may not be sent/);
});

// ---- the way back ----
const undoCheck = (seen) => draftCheck.check({ kind: 'undo', id: seen.id }, { now: new Date(seen.now), work: seen.opts.work });

test('the check of "Restore previous settings" says what goes, what comes back and what the kiosk does then, and saves nothing', () => {
    const first = world({ saves: [['2027-01-04T18:05', EVERY]], now: '2027-01-05T00:32' });
    const file = fs.readFileSync(process.env.SCHEDULE_CONFIG_PATH, 'utf8'), kept = fs.readFileSync(changes.FILE, 'utf8');
    const open = undoCheck(first);
    assert.deepEqual([open.kind, open.open, open.opensNow, open.closesAt, open.why, open.newlyEndless], ['undo', true, true, null, 'no-policy', true]);
    assert.deepEqual([open.undo.gone.map((p) => p.schedule_name), open.undo.back, open.undo.changed, open.undo.opensAt], [['Weekdays'], [], [], t('2027-01-05T08:00').toISOString()]);
    assert.deepEqual([fs.readFileSync(process.env.SCHEDULE_CONFIG_PATH, 'utf8'), fs.readFileSync(changes.FILE, 'utf8')], [file, kept]);
    const typed = undoCheck(world({ first: [week('08:00', '18:00')], saves: [['2027-01-12T09:50', [week('08:00', '09:00', { updated_at: 'x' })]]], now: '2027-01-12T10:00' }));
    assert.deepEqual(typed.undo.changed.map((c) => [c.now.end_time, c.then.end_time]), [['09:00', '18:00']]);
    assert.equal(typed.closesAt, t('2027-01-12T18:00').toISOString());
    // at night the old hours leave it closed until the morning
    const night = undoCheck(world({ first: [...OVER, ...EVERY], saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T03:00' }));
    assert.deepEqual([night.open, night.opensNow, night.opensAt, night.undo.back.length], [false, false, t('2027-01-14T08:00').toISOString(), 1]);
    // only the order
    const a = week('08:00', '17:00'), b = stop({ schedule_type: 'weekly', days_of_week: [2] });
    const order = undoCheck(world({ first: [a, b], saves: [['2027-01-04T10:00', [b, a]]], now: '2027-01-04T10:01' }));
    assert.deepEqual([order.undo.order, order.undo.changed, order.undo.gone, order.undo.back], [true, [], [], []]);
});

test('the check refuses what Undo would refuse, with the same words', () => {
    const seen = world({ saves: [['2027-01-04T18:05', EVERY]], now: '2027-01-04T18:06' });
    const answers = (id) => [draftCheck.check({ kind: 'undo', id }, { now: new Date(seen.now), work: seen.opts.work }), changes.undo(id, 'ben')].map(({ status, error }) => [status, error]);
    const [gone, goneUndo] = answers(99);
    assert.deepEqual([gone, gone[0]], [goneUndo, 404]);
    const twice = [...EVERY, day('2027-01-13')];
    control.writeSchedulesConfig({ schedules: twice });
    const [other, otherUndo] = answers(seen.id);
    assert.deepEqual([other, other[0]], [otherUndo, 409], 'the file was changed by hand');
    changes.record({ who: 'jane', before: EVERY, after: twice, at: seen.now });
    const [newer, newerUndo] = answers(seen.id);
    assert.deepEqual([newer, newer[0]], [newerUndo, 409]);
    assert.match(newer[1], /A newer Operating Hours change exists/);
    assert.deepEqual(control.readSchedulesConfig().schedules, twice, 'nothing was written');
});

// the page with the answers of the server above. check(n) gives the n-th answer; asked collects the windows
function pressing(seen, { check, yes = [true, true, true] }) {
    const page = pageOf(seen), asked = [], sent = [], told = [];
    page.run(fs.readFileSync(path.join(JS, 'serverControl.js'), 'utf8'));
    let n = 0;
    page.set({ ask: async (options) => { asked.push(said({ ...options, still: Boolean(options.still) })); return yes[asked.length - 1]; }, answer: async (change) => { n += 1; return JSON.parse(JSON.stringify(await check(n, change))); },
        send: async (url, options) => { sent.push([url, options.method]); return { change: { at: iso(seen.now), who: 'jane' } }; }, tell: (text) => told.push(text) });
    page.run('var realCheck = policyCheck; uiConfirm = ask; policyCheck = answer; incidentsFetch = send; showNotification = tell; mtPaint = () => {}; mtCheckNow = () => {}; miShowPart("kiosk");');
    return { page, asked, sent, told, keep: () => page.run(`miPolicyDo('keep', '${seen.change.id}')`),
        // a click on the button of the card. ran: what the click started
        press: () => page.run(`(() => { let ran; const real = miAskRestore; miAskRestore = (id) => (ran = real(id)); try { miAct({ target: { closest: () => ({ dataset: { act: 'policy-undo', id: '${seen.change.id}' } }) } }); } finally { miAskRestore = real; } return ran; })()`) };
}

test('"Restore previous settings" asks first and says exactly what goes and what the kiosk does then', async () => {
    const at = world({ saves: [['2027-01-04T18:05', EVERY]], now: '2027-01-05T00:32' });
    const no = pressing(at, { check: () => undoCheck(at), yes: [false] });
    await no.press();
    assert.deepEqual([no.asked.length, no.sent], [1, []], 'Cancel changes nothing');
    const [{ title, message, confirmText, danger, still }] = no.asked;
    assert.deepEqual([title, confirmText, danger, still], ['Restore the previous settings?', 'Restore previous settings', true, true]);
    assert.equal(message, ['jane added "Weekdays" in Operating Hours on Mon 6:05 pm.', '"Weekdays" is deleted: Active, Mon, Tue, Wed, Thu, Fri, 8:00 am to 5:00 pm.',
        'This opens the kiosk now, and nothing closes it again: with no enabled policy it is open day and night. That is outside the hours that are set now: they open it today 8:00 am.'].join('\n\n'));
    const yes = pressing(at, { check: () => undoCheck(at) });
    await yes.press();
    assert.deepEqual([yes.asked.length, yes.sent], [1, [[`/api/admin/maintenance/policy-change/${at.change.id}/undo`, 'POST']]]);

    const typed = world({ first: [week('08:00', '18:00')], saves: [['2027-01-12T09:50', [week('08:00', '09:00')], 'ben']], now: '2027-01-12T10:00' }), one = pressing(typed, { check: () => undoCheck(typed), yes: [false] });
    await one.press();
    assert.equal(one.asked[0].message, ['ben edited "Weekdays" in Operating Hours at 9:50 am.', '"Weekdays" goes back to what it was.\nHours: now 8:00 am to 9:00 am, before 8:00 am to 6:00 pm.',
        'This opens the kiosk now. It closes again Today 6:00 pm. That is outside the hours that are set now: they open it tomorrow 8:00 am.'].join('\n\n'));

    const night = world({ first: [...OVER, ...EVERY], saves: [['2027-01-13T10:00', OVER]], now: '2027-01-14T03:00' }), late = pressing(night, { check: () => undoCheck(night), yes: [false] });
    await late.press();
    assert.equal(late.asked[0].message, ['jane deleted "Weekdays" in Operating Hours on Wed 10:00 am.', '"Weekdays" comes back: Active, Mon, Tue, Wed, Thu, Fri, 8:00 am to 5:00 pm.',
        'The kiosk stays closed now. It opens again Today 8:00 am.'].join('\n\n'));

    // several policies stand below each other, without an empty line between them
    const more = world({ first: [...EVERY, day('2027-01-20')], saves: [['2027-01-05T09:00', [stop()]]], now: '2027-01-05T09:01' }), list = pressing(more, { check: () => undoCheck(more), yes: [false] });
    await list.press();
    assert.equal(list.asked[0].message.split('\n\n')[1], '"Holiday" is deleted: Stop, Every day, All day.\n"Weekdays" comes back: Active, Mon, Tue, Wed, Thu, Fri, 8:00 am to 5:00 pm.\n"Test day" comes back: Active, Wed, 20 Jan 2027, 8:00 am to 6:00 pm.');
});

test('it asks again when the restore would do something else by the time of the answer', async () => {
    const list = { first: [week('08:00', '18:00')], saves: [['2027-01-12T09:50', [week('08:00', '09:00')]]] };
    const day = world({ ...list, now: '2027-01-12T17:59' }), evening = { ...day, now: t('2027-01-12T18:01').getTime() };
    const two = pressing(day, { check: (n) => undoCheck(n === 1 ? day : evening) });
    await two.press();
    assert.deepEqual([two.asked.length, two.sent.length], [2, 1]);
    assert.match(two.asked[0].message, /This opens the kiosk now\./);
    assert.match(two.asked[1].message, /The kiosk stays closed now\. It opens again Tomorrow 8:00 am\./);
    assert.doesNotMatch(two.asked[1].message, /outside the hours/, 'only when it opens the kiosk now');
});

test('after a restore the page says whether the kiosk is open or when it opens', () => {
    const list = { first: [...OVER, ...EVERY], saves: [['2027-01-13T10:00', OVER]] };
    const card = (now) => {
        const seen = world({ ...list, now });
        assert.equal(changes.undo(seen.id, 'ben', { at: seen.now }).status, 200);
        const undone = changes.lastUndo({ now: new Date(seen.now), work: seen.opts.work }), after = { change: changes.pending(seen.opts), open: openState.work({ ...seen.opts.work, now: new Date(seen.now) }), meant: false, now: seen.now };
        assert.equal(after.change, null);
        const page = pageOf(after, { undone });
        page.run("mi.policyOn = true; miPolicyView(document.getElementById('mt-fault'))");
        return [page.parts['mt-f-title'].textContent, words(page.parts['mt-f-body'].innerHTML)];
    };
    const night = card('2027-01-14T03:00'), morning = card('2027-01-14T10:00');
    assert.equal(night[0], CLOSED);
    assert.match(night[1], /^Visitors see the closed screen until 8:00 am\. What happened Previous settings restored at 3:00 am by ben\. Operating Hours are as they were before the change, and the kiosk opens 8:00 am\.$/);
    assert.equal(morning[0], 'The kiosk is open again.');
    assert.match(morning[1], /and the kiosk is open\.$/);
});

test('a Stop policy that never ends reads the same on System Health and on the Dashboard', async (t) => {
    const { open } = world({ first: EVERY, saves: [['2027-01-05T09:00', [stop(), ...EVERY]]], now: '2027-01-05T09:01' });
    assert.deepEqual([open.opensAt, open.closedBy], [null, 'Holiday']);
    const scheduler = require('../../backend/features/serverControl/scheduler'), state = { enabled: true, mode: 'auto', activeSchedules: 2, activePolicies: 1, kiosk: open, stoppedBy: { schedule: 'Holiday', until: null } };
    t.mock.method(scheduler, 'getStatus', (done) => done(state));
    const health = await require('../../backend/features/health/checks').checkAutomation();
    assert.deepEqual([health.status, health.summary], ['warn', 'AUTO mode but no enabled policy opens the kiosk again, so the kiosk page stays closed']);
    Object.assign(state, { kiosk: { ...open, opensAt: iso(t0) }, stoppedBy: { schedule: 'Holiday', until: iso(t0) } });
    assert.equal((await require('../../backend/features/health/checks').checkAutomation()).status, 'ok', 'a Stop policy that ends is a normal plan');
    const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '', document: { createElement: () => ({ getContext: () => null }) },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, kiosk_running: true, kiosk: open }) }) });
    vm.runInContext(fs.readFileSync(path.join(JS, 'dashboardWidgets.js'), 'utf8') + '\nthis.widgets = dashboardWidgets;', page);
    await page.widgets.load(['kiosk']);
    assert.match(words(page.widgets.html({ type: 'kiosk', size: 'M' }, { w: 400, h: 200 }, 'Kiosk')), /closed by the Stop policy "Holiday", and no policy opens it again/);
});

test('the card of a change opens by itself only for the fault, also when the change was looked at in off hours before', () => {
    const list = { saves: [['2027-01-13T10:00', OVER]] }, calm = world({ first: [], saves: [['2027-01-12T18:05', OVER]], now: '2027-01-12T18:06' }), stuck = world({ ...list, now: '2027-01-13T18:01' });
    const page = pageOf(calm), opens = () => page.run('mi.policyOn = false; mi.faultId = mi.part = mi.step = mi.fileId = null; miPolicyAutoShow(); mi.policyOn');
    page.run('mi.policy.shownId = null');
    assert.equal(opens(), false, 'off hours');
    page.run('miSelect = mtIncidentsRepaint = () => {}; miShowPolicy()'); // a click on "Look at the change"
    page.set({ change: { ...JSON.parse(JSON.stringify(stuck.change)), id: calm.change.id } });
    page.run('mi.policy.change = change');
    assert.deepEqual([opens(), opens()], [true, false], 'the fault opens it, once');
});

test('Recent activity and the panel for a database that does not answer know that the kiosk is closed', () => {
    for (const [at, text] of [[STUCKS[0][1], STUCK], [CALM[0][1], CLOSED]]) {
        const page = pageOf(world(at), { steps: { mail: { state: 'unknown' } } });
        const row = said(page.run('miFeedRows()')).find((r) => /checks passed/.test(r.title));
        assert.deepEqual([row.title, row.how], ['4 of 5 checks passed', text]);
        const local = said(page.run("(() => { const v = mtVerdict(); return maintenanceLocal.band(v, mtBandExtra(v), null, 'down'); })()"));
        assert.deepEqual([local.text, local.lead], ['The database is not reachable.', text], 'nobody can sign off now anyway');
    }
});

test('in off hours the button of the band belongs to a fault that is open, and the line about the change stays', () => {
    const page = pageOf(world(CALM[0][1])), fault = { id: 31, detector: 'spike', kind: 'high', subject: 'cpu', status: 'open', severity: 'warning', title: 'CPU higher than usual: 84%', evidence: { metric: 'cpu', value: 84 }, opened_at: iso(t('2027-01-04T17:50').getTime()), last_seen_at: iso(t('2027-01-04T18:05').getTime()) };
    page.set({ list: [fault] });
    const seen = said(page.run('incidentsList = list; (() => { const v = mtVerdict(), extra = mtBandExtra(v), act = mtBandAct(v, extra); return [v.s, extra.pill, extra.sub, act && act.act, act && String(act.inc)]; })()'));
    assert.deepEqual([seen[0], seen[1], seen[3], seen[4]], ['meant', 'Fault open', 'show-fault', '31']);
    assert.match(seen[2], /^jane added/);
});

test('after Keep the page asks the server again, so the header and the band turn grey together', async () => {
    const one = pressing(world(STUCKS[0][1]), { check: () => null }), loaded = [];
    one.page.set({ load: (what) => loaded.push(what), kept: async () => ({ kept: { by: 'jane', at: iso(0) } }) });
    one.page.run('mtLoad = load; incidentsFetch = kept;');
    await one.keep();
    assert.deepEqual([loaded, one.asked], [['overview'], []]);
});

test('a database that does not answer, or comes and goes, is named before a kiosk that no policy opens again, and the box of the kiosk goes on saying that', () => {
    const none = { state: 'skipped', summary: 'Not tried' }, MAY = 'Visitors may not be able to sign off when the kiosk opens: the database ';
    const down = { state: 'down', steps: { db: { state: 'down', summary: 'The database did not answer: ECONNREFUSED' }, questions: none, save: none } };
    const goes = { state: 'warn', steps: { db: { state: 'warn', summary: 'It answers now, but it comes and goes: 12 s ago it did not answer' } } };
    for (const [answer, s, dot, text, database] of [[down, 'fault', 'Fault: Database', MAY + 'does not answer.', 'No answer'], [goes, 'warn', 'Needs a look: Database', MAY + 'comes and goes.', 'Comes and goes']]) {
        const { band, header, box, page } = look(world(STUCKS[0][1]), answer);
        assert.deepEqual([band.s, band.text, header], [s, text, [s, dot, text]]);
        assert.deepEqual([box, page.run('maintenanceVerdict.nodes(o, mt.health).database.line')], [['warn', 'Closed now', 'Closed by Operating Hours, and no policy opens it again'], database]);
    }
    // a table that is missing stops no sign off, so there the kiosk that stays closed comes first
    assert.equal(look(world(STUCKS[0][1]), { state: 'warn', steps: { db: { state: 'warn', summary: 'Table maintenance_probe is missing: run npm run db:migrate' } } }).band.text, STUCK);
});

test('a kiosk server that does not answer stands beside it', () => {
    const stuck = world(STUCKS[0][1]), calm = world(CALM[0][1]), server = (now) => ({ kioskServer: { answers: false, open: null, checkedAt: iso(now - MIN), stale: false } });
    const told = look(stuck, server(stuck.now)), verdict = (seen, more) => said(pageOf(seen, more).run('(() => { const { s, text, sub, note } = maintenanceVerdict.verdict(o); return { s, text, sub, note: note || null }; })()'));
    assert.deepEqual([told.band.s, told.band.text, told.header[2]], ['warn', STUCK, STUCK]);
    assert.equal(verdict(stuck, server(stuck.now)).note, 'The kiosk server is not running now.');
    assert.match(verdict(stuck, { kioskServer: { answers: null, open: false, checkedAt: iso(stuck.now - 60 * MIN), stale: true } }).sub, /The kiosk server was last checked /);
    assert.equal(verdict(stuck, { kioskDown: { id: 7, since: iso(stuck.now - MIN) } }).text, 'The kiosk is closed, and the kiosk server does not answer.');
    const grey = look(calm, server(calm.now)).band.sub;
    assert.equal(grey.split('The kiosk server is not running now.').length, 2, `said once: ${grey}`);
    assert.match(grey, /jane added/);
});

test('a refusal of the server is told in its own words, and nothing is asked twice', async () => {
    const seen = world(CALM[0][1]), one = pressing(seen, { check: () => { throw new Error('not used'); } }), refused = Object.assign(new Error('A newer Operating Hours change exists. Undo that one first.'), { status: 409 });
    one.page.set({ refuse: async () => { throw refused; }, warn: () => {} });
    one.page.run('policyCheck = realCheck; policyRequest = refuse; incidentsFetch = refuse;');
    await one.press();
    assert.deepEqual([one.asked, one.told], [[], ['A newer Operating Hours change exists. Undo that one first.']], 'no question about something the server refuses');
    // no answer at all: it asks, and says that it is not known
    const none = pressing(seen, { check: () => null, yes: [false] });
    await none.press();
    assert.match(none.asked[0].message, /What this does to the kiosk now could not be checked\.$/);
    // the page went on to something else while the question stood there
    const away = pressing(seen, { check: () => undoCheck(seen) });
    away.page.run('const askNow = uiConfirm; uiConfirm = async (options) => { const yes = await askNow(options); mi.policyOn = false; return yes; };');
    await away.press();
    assert.deepEqual([away.asked.length, away.sent, away.told], [1, [], ['Nothing was changed, because the page does not show this change any more.']]);
    // the card shows an older change than the page knows, or a restore runs already
    const other = pressing(seen, { check: () => undoCheck(seen) });
    await other.page.run("miAskRestore('99')");
    other.page.run("mi.policy.doing = 'keep'");
    await other.press();
    assert.deepEqual([other.asked, other.sent], [[], []]);
});

test('what a restore changes does not count the time of a save, or a switch that says the same', () => {
    const p = week('08:00', '17:00');
    assert.deepEqual(changes.takesBack({ before: [{ ...p, updated_at: 'a', is_active: 1 }], after: [{ ...p, updated_at: 'b', is_active: true }] }), { gone: [], back: [], changed: [], order: false });
    assert.equal(changes.takesBack({ before: [p], after: [{ ...p, is_active: false }] }).changed.length, 1);
});

test('the status of the Maintenance page says that no policy opens the kiosk again, until a System Admin keeps it closed', async (t) => {
    const file = (name) => require.resolve('../../backend/features/' + name), kept = {};
    const stub = (name, exports) => { kept[file(name)] = require.cache[file(name)]; require.cache[file(name)] = { id: file(name), filename: file(name), loaded: true, exports }; };
    const none = (sql, params, done) => done(new Error('no database in this test')), run = { state: 'ok', faults: [], lastRun: { at: iso(Date.now()), state: 'ok', steps: [] } };
    let open = { open: false, opensAt: null, closedBy: null }, answer = null, asked = 0;
    stub('../core/db', { all: none, get: none, run: none, sidePool: () => ({ query: none }) });
    stub('aiops/engine', { quiet: () => ({}), store: { list: async () => [] } });
    stub('maintenance/runner', { status: () => run, overview: () => run, isStarted: () => true, runNow: async () => run.lastRun, endedFaults: () => [] });
    stub('health/checks', { checkTablets: async () => tabletsCheck([20]) });
    stub('maintenance/realSaves', { now: async () => SAVES });
    stub('serverControl/openState', { current: () => open, policiesInForce: () => null });
    stub('maintenance/routes', {});
    delete require.cache[file('maintenance/routes')];
    t.after(() => { for (const [name, was] of Object.entries(kept)) if (was) require.cache[name] = was; else delete require.cache[name]; });
    t.mock.method(changes, 'pending', () => { asked += 1; if (answer === 'broken') throw new Error('no file'); return answer; });
    const router = require(file('maintenance/routes'));
    const said = () => new Promise((resolve) => router.stack.find((layer) => layer.route && layer.route.path === '/status').route.stack.slice(-1)[0].handle({ session: { user: { username: 'x' } } }, { json: (body) => resolve(body.status.readiness.noOpening) }));
    assert.equal(await said(), true, 'nobody knows a change');
    answer = { kept: null };
    assert.equal(await said(), true);
    answer = { kept: { by: 'jane', at: iso(Date.now()) } };
    assert.equal(await said(), false);
    answer = 'broken';
    assert.equal(await said(), true, 'the list of changes cannot be read');
    const before = asked;
    for (const other of [{ open: true }, { open: false, opensAt: iso(Date.now() + MIN) }, null]) { open = other; assert.equal(await said(), false); }
    assert.equal(asked, before, 'the list is only read while no policy opens the kiosk');
    open = { open: false, opensAt: null, byAdmin: true };
    answer = null;
    assert.equal(await said(), false, 'closed by hand');
});

test('an account that is no System Admin reads who changed the hours, without a button that would be refused', () => {
    for (const at of [CALM[0][1], STUCKS[0][1]]) {
        const { card } = look(world(at), { role: 'IT_staff' });
        assert.doesNotMatch(card.html, /<button/);
        assert.match(card.body, /A System Admin can/);
        assert.match(card.body, /jane added/);
    }
});

test('the fault names the save after which nothing opened the kiosk any more, also when somebody saved again after it', () => {
    const endless = [['2027-01-05T10:00', [stop(), ...EVERY], 'ben'], ['2027-01-05T10:05', [stop({ schedule_name: 'New Year' }), ...EVERY], 'jane']];
    const named = (seen) => look(seen).band.sub.replace(/&quot;/g, '"');
    const seen = world({ first: EVERY, saves: endless, now: '2027-01-05T10:10' });
    assert.equal(named(seen), 'ben added "Holiday" in Operating Hours at 10:00 am.');
    assert.match(look(seen).card.body, /What was found Changed: ben added &quot;Holiday&quot;/);
    assert.deepEqual([seen.change.id, seen.change.helps, seen.change.known], [seen.id, false, true], 'Undo and Keep stay with the newest save');
    // the hours closed it at 5 pm as on every day. The save at 6 pm took the next opening away, and not the save that made the hours
    const evening = world({ first: [], saves: [['2027-01-04T12:00', EVERY], ['2027-01-05T18:00', [day('2027-01-04')], 'ben'], ['2027-01-05T18:05', [day('2027-01-04', { schedule_name: 'Old' })], 'kim']], now: '2027-01-05T19:00' });
    assert.deepEqual([evening.change.who, evening.change.since], ['ben', t('2027-01-05T17:00').toISOString()]);
    // the day of the policy was still to come when it got another name
    assert.equal(world({ first: EVERY, saves: [['2027-01-12T10:00', OVER], ['2027-01-13T12:00', [day('2027-01-13', { schedule_name: 'Test' })], 'ben']], now: '2027-01-14T10:00' }).change.who, 'jane');
    // no save that is kept did it, or one between them is missing: it only tells of the last change
    const older = { first: [stop()], saves: [['2027-01-05T10:05', [stop({ schedule_name: 'New Year' })]]], now: '2027-01-05T10:10' };
    assert.equal(named(world(older)), 'Last change: jane edited "New Year" in Operating Hours at 10:05 am.');
    assert.match(look(world(older)).card.body, /What was found Last change: jane edited/);
    world({ first: EVERY, saves: [...endless, ['2027-01-05T10:07', [stop({ schedule_name: 'Feast' }), ...EVERY], 'kim']], now: '2027-01-05T10:10' });
    const log = JSON.parse(fs.readFileSync(changes.FILE, 'utf8'));
    log.changes.splice(1, 1);
    fs.writeFileSync(changes.FILE, JSON.stringify(log));
    const gap = changes.pending(seen.opts);
    assert.deepEqual([gap.who, gap.known, gap.helps], ['kim', false, false]);
    // an account without the right only reads of a restore when there is one
    const staff = (at) => look(world(at), { role: 'IT_staff' }).card.body;
    assert.match(staff(STUCKS[0][1]), /A System Admin can restore the previous settings or keep the kiosk closed\./);
    assert.match(staff({ first: EVERY, saves: endless, now: '2027-01-05T10:10' }), /A System Admin can change Operating Hours or keep the kiosk closed\./);
});

test('"Keep it closed" does not count for a closing after the mode was switched, and counts when the clock was set back', () => {
    const at = { saves: [['2026-12-30T10:00', [day('2026-12-29')]]], keep: '2026-12-30T18:00', now: '2027-01-25T10:05' };
    assert.equal(look(world(at)).header[0], 'meant');
    const again = world({ ...at, modeAt: '2027-01-25T10:00' }), { band, header, box } = look(again); // manual mode from 4 January on, and automatic again
    assert.deepEqual([band.s, band.text, header[0], box[0], again.change.kept], ['warn', STUCK, 'warn', 'warn', null]);
    assert.equal(changes.keep(again.id, 'ben', { ...again.opts, at: again.now }).kept.by, 'ben', 'and it can be answered again');
    assert.equal(world({ ...at, modeAt: '2026-12-30T17:00' }).change.kept.by, 'jane', 'switched before the answer');
    const back = world({ first: EVERY, saves: [['2027-01-05T10:00', [stop(), ...EVERY]]], keep: '2027-01-05T09:06', now: '2027-01-05T09:07' });
    assert.deepEqual([back.change.kept.by, look(back).header[0]], ['jane', 'meant']);
});

test('the time of the mode is the time it was switched, not the one of the same mode saved again or of Close kiosk', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 25, 2) });
    const since = () => control.readModeConfig().last_updated, first = iso(Date.now());
    control.writeModeConfig({ mode: 'manual', updated_by: 'jane' });
    assert.equal(since(), first);
    t.mock.timers.tick(20 * MIN);
    control.writeModeConfig({ mode: 'manual', updated_by: 'ben' });
    control.setKioskClosed('jane');
    control.setKioskClosed(null);
    assert.deepEqual([since(), control.readModeConfig().updated_by], [first, 'ben']);
    control.writeModeConfig({ mode: 'auto', updated_by: 'ben' });
    assert.equal(since(), iso(Date.now()));
});

test('a normal evening long after the last change does not count through all the days since then', (t) => {
    const at = { first: [week('08:00', '18:00')], saves: [['2026-01-08T15:05', [week('08:00', '17:00')]]], now: '2027-01-12T22:00' }, seen = world(at), real = policies.transitions, days = [];
    t.mock.method(policies, 'transitions', (list, from, to) => { days.push((to - from) / 86400000); return real(list, from, to); });
    assert.equal(changes.pending(seen.opts), null);
    assert.ok(Math.max(0, ...days) < 40, `${Math.max(...days)} days at once`);
    // the check of this test: between the old and the new end of the day it has to look
    changes.pending({ ...seen.opts, now: new Date('2027-01-12T17:30:00+08:00') });
    assert.ok(Math.max(...days) > 300);
});

test('a start screen that only needs a look does not hide a kiosk that no policy opens again, and one that failed does', () => {
    const stuck = world(STUCKS[0][1]), step = (state, summary) => ({ state, steps: { start: { state, summary, detail: null } } });
    const old = look(stuck, step('warn', "The server's own certificate failed the check (CERT_HAS_EXPIRED)"));
    assert.deepEqual([old.band.text, old.header, old.box, old.card.policy], [STUCK, ['warn', 'Needs a look: kiosk closed', STUCK], ['warn', 'Closed now', 'Closed by Operating Hours, and no policy opens it again'], true]);
    assert.match(old.page.run('maintenanceVerdict.verdict(o)').sub, /^Visitors see the closed screen until Operating Hours changes\. The certificate of the start screen failed the check\. Checked/);
    const down = look(stuck, step('down', 'No answer: ECONNREFUSED'));
    assert.deepEqual([down.header.slice(0, 2), down.box.slice(0, 2)], [['fault', 'Fault: Start screen'], ['ok', 'Running']]);
    const calm = look(world(CALM[0][1]), step('warn', 'x'));
    assert.deepEqual([calm.header[1], calm.box[1]], ['Needs a look: Start screen', 'Running'], 'normal off hours: as before');
});

test('one press is one question, also while the server is slow, and after Cancel nothing goes out', async () => {
    const seen = world(CALM[0][1]), answers = [], slow = () => new Promise((done) => answers.push(() => done(undoCheck(seen)))), settle = () => new Promise((done) => setImmediate(done));
    const one = pressing(seen, { check: slow, yes: [false, true] });
    const both = [one.press(), one.press()];
    await settle();
    assert.equal(answers.length, 1, 'the second press asks the server nothing');
    answers[0]();
    await Promise.all(both);
    assert.deepEqual([one.asked.length, one.asked[0].wait, one.sent, one.told], [1, 500, [], []]);
    // and the button works again after Cancel, and after an error
    one.page.run('const real = policyCheck; policyCheck = async () => { throw new Error("x"); };');
    await assert.rejects(one.press());
    one.page.run('policyCheck = real');
    const next = one.press();
    await settle();
    answers[1]();
    await settle();
    answers[2]();
    await next;
    assert.deepEqual([one.asked.length, one.sent.length], [2, 1]);
});

test('a change that another System Admin kept in the meantime is not restored, and the page says who kept it', async () => {
    const at = STUCKS[0][1], seen = world(at), KEPT = 'Nothing was changed, because ben pressed "Keep it closed" in the meantime.';
    const kept = 'mi.policy.change = { ...mi.policy.change, kept: { by: "ben", at: "2027-01-14T01:59:00Z" } };';
    // the page knows it already: while the question stands there, or while the first answer was on its way
    const open = pressing(seen, { check: () => undoCheck(seen) });
    open.page.run(`const askNow = uiConfirm; uiConfirm = async (options) => { const yes = await askNow(options); ${kept} return yes; };`);
    await open.press();
    assert.deepEqual([open.asked.length, open.sent, open.told], [1, [], [KEPT]]);
    const early = pressing(seen, { check: () => { early.page.run(kept); return undoCheck(seen); } });
    await early.press();
    assert.deepEqual([early.asked, early.sent, early.told], [[], [], [KEPT]], 'no question about it');
    // the page asks every 10 seconds, so the server looks as well
    assert.equal(changes.keep(seen.id, 'ben', { ...seen.opts, at: seen.now }).status, 200);
    assert.deepEqual(changes.undo(seen.id, 'jane', { ...seen.opts, at: seen.now + 2000 }), { status: 409, error: KEPT });
    assert.deepEqual(control.readSchedulesConfig().schedules, OVER, 'nothing was written');
    // an answer that does not count any more stops nobody
    const old = world({ saves: [['2027-01-11T18:00', OVER]], keep: '2027-01-11T18:05', now: at.now });
    assert.equal(changes.undo(old.id, 'jane', { ...old.opts, at: old.now }).status, 200);
});

test('while a restore runs both buttons are off, and after it the page shows the answer of the server and checks the path again', async () => {
    const seen = world(STUCKS[0][1]), one = pressing(seen, { check: () => undoCheck(seen) }), checked = [], undone = { at: iso(seen.now), who: 'jane', open: false, opensAt: iso(seen.now + 60 * MIN) };
    let off = null;
    const buttons = () => { one.page.run("miPolicyView(document.getElementById('mt-fault'))"); return (one.page.parts['mt-f-body'].innerHTML.match(/<button[^>]*data-act="policy-(undo|keep)"[^>]*>/g) || []).map((b) => / disabled>/.test(b)); };
    assert.deepEqual(buttons(), [false, false]);
    one.page.run('mi.policy.doing = "keep"');
    assert.deepEqual(buttons(), [true, true]);
    one.page.run('mi.policy.doing = null');
    const calm = pressing(world(CALM[0][1]), { check: () => null });
    calm.page.run("mi.policy.doing = 'keep'; miPolicyView(document.getElementById('mt-fault'))");
    assert.match(calm.page.parts['mt-f-body'].innerHTML, /data-act="policy-undo"[^>]* disabled>/);
    one.page.set({ back: async () => { off = one.page.run('mi.policy.doing'); return { change: { at: iso(0), who: 'x' }, undone }; }, again: () => checked.push(1) });
    one.page.run('incidentsFetch = back; mtCheckNow = again;');
    await one.press();
    assert.deepEqual([off, said(one.page.run('mi.policy.undone')), one.page.run('mi.policy.change'), checked.length], ['undo', undone, null, 1]);
    buttons();
    assert.match(words(one.page.parts['mt-f-body'].innerHTML), /the kiosk opens 11:00 am/);
});

test('the question names the order when the order is all that comes back, and a kept change opens no card', async () => {
    const a = week('08:00', '17:00'), b = stop({ schedule_type: 'weekly', days_of_week: [2] }), seen = world({ first: [a, b], saves: [['2027-01-04T10:00', [b, a]]], now: '2027-01-04T10:01' });
    const one = pressing(seen, { check: () => undoCheck(seen), yes: [false] });
    await one.press();
    assert.equal(one.asked[0].message.split('\n\n')[1], 'The policies go back to the order they had.');
    const page = pageOf(world({ ...STUCKS[0][1], keep: '2027-01-14T09:00' }));
    page.run('mi.policy.shownId = null; mi.policyOn = false; mi.faultId = mi.part = mi.step = mi.fileId = null; miPolicyAutoShow()');
    assert.equal(page.run('mi.policyOn'), false);
});

test('half a year of evenings: the page never calls off hours with a next opening a fault', () => {
    const lists = [EVERY, [week('08:00', '18:00')], [week('08:00', '09:00')], [stop({ start_time: '12:00', end_time: '13:00' }), ...EVERY], [week('20:00', '02:00', { schedule_type: 'daily' })], [day('2027-06-01'), ...EVERY]];
    let closed = 0;
    for (const before of [[], ...lists.slice(0, 2)]) for (const after of lists) {
        if (before === after) continue;
        fs.rmSync(changes.FILE, { force: true });
        changes.record({ who: 'jane', before, after, at: t('2027-01-04T18:05').getTime() });
        control.writeSchedulesConfig({ schedules: after });
        for (let at = t('2027-01-04T18:07').getTime(); at < t('2027-07-01T00:00').getTime(); at += 101 * 3600000 + 7 * MIN) {
            const now = new Date(at), work = { env: {}, readMode: () => 'auto', readClosed: () => null }, state = openState.work({ now, work, ...work }), change = changes.pending({ now, work, modeSince: () => null });
            if (state.open) { assert.equal(change, null); continue; }
            closed += 1;
            assert.ok(state.opensAt && (!change || change.opensAt === state.opensAt), `${now} ${JSON.stringify(change)}`);
            if (change) assert.equal(policies.winnerAt(before, now) || !before.length ? true : false, true, 'only while the earlier hours would have it open');
        }
    }
    assert.ok(closed > 300, `${closed} closed moments looked at`);
});
// <Jun Kai end>
