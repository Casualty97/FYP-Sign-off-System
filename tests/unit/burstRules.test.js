// Owner: Role 3, Jun Kai.
// A model for the next step of a burst of errors (backend/features/maintenance/burstRules.js and burst.js): causes that begin and end, sign offs, emails,
// logins, and a person who follows the main step and remembers nothing. It only shows that the rows fit together. Each row alone: burst.test.js.
// <Jun Kai start>
const test = require('node:test'), assert = require('node:assert/strict'); require('../../backend/core/clock').clock = (t) => new Date(t).toISOString(); // writing the times would be most of the work here
const { createBurst, SENT_SQL, FAILED_SQL } = require('../../backend/features/maintenance/burst'), { WORDS, ofRow, nextLogin } = require('../../backend/features/email/state'), { read, count } = require('../../backend/features/maintenance/realSaves');
const MIN = 60 * 1000, NOW = Date.parse('2026-12-28T06:00:00Z'), LOGIN = ['refused', 'account'], NO_SAVE = ['errors', 'lock'], DRIVES = ['drive', 'quietDrive', 'mysqlDrive']; // NOW: the panel is opened
const LINES = { login: ['Error details: Error: Invalid login', { code: 'EAUTH' }], email: ['Error details: Error: Message failed', { code: 'EMESSAGE' }], drop: ['Error details: Error: Connection closed', { code: 'ECONNECTION' }], aborted: ['Error details: Error: Sending was aborted', { code: 'EABORT' }], slow: ['Error: Lock wait timeout', { code: 'ER_LOCK_WAIT_TIMEOUT' }], lock: ['Error: Lock wait timeout', { code: 'ER_LOCK_WAIT_TIMEOUT' }], errors: ['Error: x', { code: 'PROTOCOL_CONNECTION_LOST' }], // what each cause writes
    drive: ['Error: no space left', { code: 'ENOSPC' }], quietDrive: ['Photo not saved: Error'], mysqlDrive: ['Error: The table is full', { code: 'ER_RECORD_FILE_FULL' }], column: ['Error: Unknown column', { code: 'ER_BAD_FIELD_ERROR' }], mistake: ['TypeError: x'] };
// One kiosk. cause: { kind, from, to, size, and for the email: who, others, quiet, kept (when a login was made), again (what a person sent again), coded }
function kiosk(causes, { opened, alarm, known }) {
    const w = { t: Math.min(...causes.map((c) => c.from)) - 3 * MIN, lines: [], visitors: [], signs: [], run: null, tries: [], test: null, kept: null, last: null, ends: null }, mails = causes.filter((c) => !LINES[c.kind]), coded = mails.every((c) => c.coded);
    const lost = (v) => v.failed && !v.out, runs = (v) => v.ends > w.t, unsent = () => w.visitors.filter((v) => (lost(v) || v.cut) && !v.out && (v.ends || v.at) >= NOW - opened - 5 * MIN), newVisitor = (at) => { sign(at); return w.visitors[w.visitors.push({ id: 800 + w.visitors.length, at }) - 1]; }, saves = (t) => !active(NO_SAVE, t);
    const active = (kinds, t = w.t) => causes.some((c) => kinds.includes(c.kind) && t >= c.from && t < c.to), log = (t, [message, more]) => w.lines.push({ at: new Date(t).toISOString(), level: 'error', message, ...more });
    function send(t, { visitor, person, big = true }) { // no visitor: a test email of a person, or a Lost and Found report
        if (active(['silent'], t) && visitor && !person && !visitor.ends) { visitor.ends = t + 10 * MIN; return false; } // the mail server says nothing, so the try ends after 10 minutes
        const half = active(LOGIN, t) ? 'login' : active(['content'], t) || (visitor && big && active(['some'], t)) ? 'email' : active(['dropped'], t) ? 'drop' : active(['silent'], t) || visitor?.ends === t ? 'aborted' : null, own = ['email', 'aborted'].includes(half) || !coded;
        if (person && !visitor) w.test = { ok: !half, at: t + 9 }; if (!half) { if (visitor) visitor.out = t; else if (person) w.kept = null; return true; } log(t, [`${visitor ? 'Failed to send email' : person ? 'Email service test failed' : 'Error sending Lost & Found alert email'}: x`]);
        log(t + 1, [LINES[half][0], coded && LINES[half][1]]); if (half === 'login') w.refusedAt = t; if (!person) log(t + 2, ['❌ Thank-you email failed: x']);
        if (visitor) { visitor.failed = true; if (person) w.tries.push({ visitor, at: t, own }); } if (!(w.last?.at > t)) w.last = { at: t, own, person }; return false;
    }
    const check = (t) => { const before = w.kept; w.kept = { at: t, code: active(LOGIN, t) ? 'refused' : 'ready' }; lookAgain(t); w.kept.again = before && (before.code === 'refused') === (w.kept.code === 'refused') && t - before.at < 16 * MIN ? before.again + 1 : 0; };
    function lookAgain(t) { // health/checks.js asks the database again, without a login
        const newest = w.visitors.filter((v) => v.out || v.failed).slice(-3); if (w.kept && w.kept.code !== 'refused') Object.assign(w.kept, { seenAt: t, code: newest.length === 3 && newest.every(lost) && !w.visitors.some((v) => v.out > Math.max(...newest.map((one) => one.ends || one.at))) ? 'not-sent' : 'ready' });
    }
    function minute(t) {
        for (const v of w.visitors) if (v.ends && !v.cut && !v.failed && v.ends <= t) send(v.ends, { visitor: v, big: false });
        for (const c of mails) if (c.restart && c.from + c.restart <= t) { c.restart = 0; w.started = t; for (const v of w.visitors) v.cut = v.cut || v.ends > t; } // the server started again, and nobody knows the end of these
        for (const c of mails) { const still = c.quiet && t > NOW - 3 * MIN, on = active([c.kind], t) && (c.kind !== 'silent' || (t - Math.ceil(c.from / MIN) * MIN) % (5 * MIN) === 0), visitor = c.who === 'visitor';
            if (c.kept && t >= c.kept) c.kept = check(c.kept);
            if (!still && on && (!visitor || saves(t))) send(t, { visitor: visitor && newVisitor(t) }); if (!still && c.others && saves(t + 20000) && (c.kind === 'some' || !on)) send(t + 20000, { visitor: newVisitor(t + 20000), big: false });
            if (c.again && c.againAt <= t) { send(t + 30000, { person: true, visitor: visitor && !c.again.includes('test') && w.visitors.find(lost) }); if (c.again === 'try test') send(t + 35000, { person: true }); c.again = null; }
        }
        for (const c of causes) if (LINES[c.kind] && active([c.kind], t) && !(c.quiet && t > NOW - 3 * MIN)) for (let i = 0; i < c.size; i++) { log(t + 40000 + i, LINES[c.kind]); if (NO_SAVE.includes(c.kind)) sign(t + 40000 + i); }
        if (t % (5 * MIN) === 4 * MIN) pathCheck(t);
    }
    // a sign off of a visitor, and the path check with its test sign off: the timer uses a pass of the last hour again (saveCheck.js)
    const sign = (t) => w.signs.push({ received_at: t, feedback_id: 1, outcome: saves(t) ? 'saved' : 'error' });
    function pathCheck(t, pressed) {
        lookAgain(t);
        const { testedAt } = w.run?.steps[0].detail || {}, again = testedAt && !pressed && t - testedAt < 60 * MIN && !w.signs.some((s) => s.outcome === 'error' && s.received_at >= testedAt), fails = !again && !saves(t);
        if (fails) log(t + 1000, LINES.lock); w.run = { at: t, steps: [{ key: 'save', state: fails ? 'down' : 'ok', detail: fails ? null : { testedAt: again ? testedAt : t } }] };
    }
    async function pass(minutes) {
        for (const to = w.t + minutes * MIN; w.t < to; w.t = Math.min(to, (Math.floor(w.t / MIN) + 1) * MIN)) if (w.t % MIN === 0) minute(w.t); if (w.ends) { w.ends = w.ends(); await new Promise(setImmediate); }
    }
    const state = () => (active(['account']) ? 'unreadable' : w.kept ? w.kept.code : 'not-checked'), outs = () => w.visitors.map((v) => v.out || 0).filter((t) => t >= NOW - opened).sort((a, b) => a - b);
    const open = (kinds, after, stays) => known && causes.some((c) => kinds.includes(c.kind) && w.t - c.from > after * MIN && w.t < c.to + stays * MIN), slow = () => active(['slow']) || open(['slow'], 5, 10);
    return { w, active, runs, send, sign, pathCheck, unsent, pass, state, slow, coded, outs, burst: createBurst({
        now: () => w.t, opened: () => NOW - opened, events: () => w.lines, traced: () => true, test: () => w.test, run: () => w.run, starts: async () => ({ main: w.started }), shut: () => false, off: () => false, saves: async () => count(await read({ run: async () => w.signs.slice(-200).reverse(), savedAlone: async () => ({ rows: [], cut: null }), now: w.t })), ping: async () => (active(['slow']) ? 900 : 12), free: async () => (active(['drive', 'quietDrive']) ? 0.1 : alarm ? 24 : 212) * 1024 ** 3,
        mail: () => ({ ...ofRow({ status: 'warn', summary: WORDS[state()] }), at: w.kept && w.kept.at, nextAt: nextLogin(w.kept, w.t), seenAt: w.kept?.seenAt }), login: () => new Promise((done) => { if (nextLogin(w.kept, w.t)) done(); else w.ends = () => { check(w.t); done(); }; }),
        open: async () => [open(['slow'], 5, 10) && { id: 5, fingerprint: 'services:slow:database' }, open(LOGIN, 8, 0) && { id: 6, fingerprint: 'services:down:email' }, alarm && { id: 7, fingerprint: 'disk:full:-' }].filter(Boolean),
        rows: async (sql, [first, last, ended]) => (sql === SENT_SQL ? [{ first: outs()[0], last: outs().at(-1) }] : sql === FAILED_SQL ? w.visitors.filter((v) => !v.out && v.at >= first && v.at <= last && (v.ends > w.t || v.cut || (v.failed && (v.ends || v.at) >= ended))).map((v) => ({ id: v.id, feedback_id: v.id, server: 'main', outcome: 'saved', email_state: v.failed ? 'failed' : 'queued', received_at: new Date(v.at) })).reverse() : w.tries.map((t) => ({ id: t.visitor.id, at: t.at, settled: t.visitor.out ? 1 : 0 })).reverse())
    }) };
}
// Follows the main step until nothing is left. Gives what went wrong, or null
async function follow(causes, options) {
    const k = kiosk(causes, options), { w, active } = k, went = []; await k.pass((NOW - w.t) / MIN);
    for (let waits = 0, checks = 0; went.length < 20;) {
        const closed = w.t - Date.parse(w.lines.at(-1).at) > 15 * MIN, ask = () => k.burst.forIncident({ detector: 'logs', kind: 'burst', status: closed ? 'resolved' : 'open' }, []), a = await ask();
        if (!a || closed) return a && !a.step ? null : 'no answer, or a closed incident with a step';
        const { button, done, steps, after } = a.step, kind = done ? 'done' : button ? button.kind : steps ? 'steps' : /^Press "Check/.test(a.step.text) ? 'check' : /ign off once/.test(a.step.text) ? 'once' : /^Wait until/.test(a.step.text) ? 'until' : 'wait', isTest = kind === 'mail' && !steps, sends = isTest || kind === 'signoff', parts = [a.main, ...a.others.map((o) => o.part)];
        const unsent = k.unsent(), lastOut = k.outs().at(-1) || 0, since = lastOut < w.last?.at, own = since && w.last.own; went.push(a.row); waits = kind === 'wait' ? waits + 1 : 0; checks = ['check', 'once', 'until'].includes(kind) ? checks + 1 : 0;
        const closes = causes.some((c) => c.kind === 'silent') ? 26 : 16, [kinds, minutes] = sends || ['wait', 'check', 'once', 'until'].includes(kind) ? [[], 0] : a.row === 2 ? [LOGIN, 5] : a.row === 1 ? [DRIVES, closes] : a.row === 8 ? [['slow'], 10] : { email: [['content', 'some', 'dropped', 'silent'], 8], database: [NO_SAVE, closes], update: [['column'], closes], null: [['mistake'], closes] }[a.main] || [];
        // an email that fails by itself, as far as the kiosk can know it, also when its cause is over by now
        const itself = w.tries.some((t) => t.own && !t.visitor.out && k.outs()[0] < t.at) || (own && (w.last.person || w.t - w.last.at < 2 * MIN || k.state() === 'not-sent')), refused = active(['account']) || (active(['refused']) && w.refusedAt > w.kept?.at) || (k.state() === 'refused' && w.t - w.kept.at <= 5 * MIN && (lastOut <= w.kept.at || since));
        const wrong = Object.entries({ // a fault of the emails that no email has met yet (w.last) cannot be known
            'a part is not named': a.lines.kinds.some((x) => !parts.includes(x.part)) || (unsent.length && w.last && !parts.includes('email')), 'a wrong "nothing to repair"': done && (causes.some((c) => active([c.kind]) && (LINES[c.kind] || w.last)) || unsent.length || w.visitors.some((v) => k.runs(v) && !v.cut && w.t - v.at > MIN / 2)), 'no email went out': a.row === 4 && since && (unsent.length || !(w.test?.ok && w.test.at > w.last.at)),
            words: /undefined|null|NaN|Infinity|[–—]/.test(JSON.stringify([a.found, a.reason, done || a.works, a.step.text, a.shown, a.ruledOut, a.notKnown, a.others.map((o) => [o.found, o.step])])), 'waits for ever': waits > 6 || checks > 2, 'a second try': sends && own && w.last.person, 'the band says that emails are not sent': done && k.state() === 'not-sent',
            'a test email while a visitor waits': isTest && unsent.length, 'this email went out': kind === 'signoff' && !unsent.some((v) => v.id === button.id && !(k.runs(v) && v.cut)), 'sent while the login fails': sends && active(LOGIN) && k.coded, 'the login works': a.row === 2 && (!refused || (kind === 'incident' && button.id !== 6)),
            'no drive is full': /^(?:Free|Find)/.test(a.step.text) && !active(DRIVES), 'the database is not slow': a.row === 8 && !k.slow(), 'nothing for the technical team': kind === 'file' && !active(kinds) && !(a.main === 'email' && itself)
        }).find(([, is]) => is);
        if (wrong || done) return wrong ? `${wrong[0]}: rows ${went.join(' > ')}` : null;
        for (let id = sends && button.id; sends;) { // one sign off after the other, as the panel names them
            if (!k.send(w.t, { person: true, visitor: isTest ? null : w.visitors.find((v) => v.id === id) }) || isTest || a.row === 7) break;
            const { button: next } = w.started ? (await ask()).step : { button: { kind: 'signoff', id: k.unsent().at(-1)?.id } }; if (next?.kind !== 'signoff' || !next.id) break; id = next.id; // asked only when a server ended: it takes time
        }
        if (kind === 'check') k.pathCheck(w.t, true); if (kind === 'once') k.sign(w.t); await k.pass(kind === 'until' ? 11 : ['wait', 'check', 'once'].includes(kind) ? 1 / 3 : sends ? 3 : 5); for (const c of causes) if (kinds.includes(c.kind)) c.to = Math.min(c.to, w.t); // repaired
        await k.pass(minutes); if (a.row === 2) w.kept = null; if (after) { k.send(w.t, { person: true, visitor: w.visitors.find((v) => v.id === after.id) }); await k.pass(1); }
    }
    return `a circle: ${went.join(' > ')}`;
}
const cross = (sets) => Object.entries(sets).reduce((all, [key, values]) => all.flatMap((one) => values.map((v) => ({ ...one, [key]: v }))), [{}]), EACH = { who: ['visitor', 'report'], others: [false, true], kept: ['long', 'before', 'within'], coded: [true, false] };
const EMAILS = [...cross({ ...EACH, kind: ['refused', 'content'], when: ['over', 'on', 'quiet', 'late'], again: [null, 'middle', 'last', 'middle test'] }), ...cross({ ...EACH, kind: ['account'], when: ['on', 'quiet'], again: [null, 'last'] }),
    ...cross({ ...EACH, kind: ['dropped'], when: ['on', 'quiet', 'over'], again: [null, 'last'] }), ...cross({ ...EACH, who: ['visitor'], kept: ['long', 'within'], kind: ['silent'], when: ['on', 'quiet', 'over'], again: [null], restart: [0, 14.5] }), ...cross({ ...EACH, who: ['visitor'], kind: ['some'], when: ['on', 'quiet'], again: [null, 'middle', 'last', 'last test', 'try test'] })], OTHERS = [{ kind: 'slow', when: 'over' }, ...['on', 'quiet', 'over'].map((when) => ({ kind: 'lock', when })), ...['slow', 'errors', ...DRIVES, 'column', 'mistake'].map((kind) => ({ kind, when: 'on' }))];
function timed(c, opened, size) { // a cause with its times. The first error is 4 minutes older than the incident
    const from = c.when === 'late' ? NOW - 1.5 * MIN : NOW - opened - (c.kind === 'silent' ? 14 : 4) * MIN, to = c.when === 'over' ? NOW - Math.max(2.5 * MIN, Math.min(opened / 3 + MIN, 10 * MIN)) : Infinity, until = c.when === 'quiet' ? NOW - 3 * MIN : Math.min(to, NOW);
    return { ...c, from, to, size, restart: c.restart * MIN || 0, quiet: c.when === 'quiet', kept: from + { long: -60, before: -2, within: 2 }[c.kept] * MIN, againAt: c.again && (/^middle/.test(c.again) ? (from + until) / 2 : until - MIN) };
}
test('a person who follows the main step repairs every cause and every pair of causes, with one try at most', async () => {
    const wrong = [], pairs = OTHERS.flatMap((one, i) => [[one], ...OTHERS.slice(i + 1).map((two) => [one, two])]), turn = { n: 0 }, email = (times = 1) => EMAILS[((turn.n += 7) * times) % EMAILS.length]; // the emails in turn, so all of them come
    const runs = cross({ opened: [3 * MIN, 7 * MIN, 30 * MIN], alarm: [true, false], known: [true, false] }).flatMap((flags, f) => [...EMAILS.filter((mail, i) => Math.floor(i / 5) % 4 === f % 4).map((mail) => [mail]), ...pairs, ...pairs,
        ...OTHERS.flatMap((one) => Array.from({ length: 18 }, () => [email(), one])), ...Array.from({ length: 40 }, () => [email(), email(13)])].filter(([a, b]) => a.kind !== b?.kind).map((list, i) => [list, i % 2 ? [1, 5] : [4, 1], flags]));
    for (const [list, sizes, flags] of runs) { const said = await follow(list.map((c, i) => timed(c, flags.opened, sizes[i])), flags); if (said) wrong.push(`${said} | ${JSON.stringify([list, sizes, flags])}`);
    }
    assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} of ${runs.length} wrong`);
});
// <Jun Kai end>
