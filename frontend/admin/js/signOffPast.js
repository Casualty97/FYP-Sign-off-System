// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The two past parts of the sheet of one sign off, in words: "Known at 10:24 am" (thenLines) and "What happened after"
// (afterList). parts() gives both, and maintenanceSubmissions.js draws them. t is the row of the open journey, around the answer
// of GET /api/admin/twin/around for it, null when that could not be read. What was known comes from maintenancePlayback.stateAt
// with known. A fault has the title that it had at the time of its line. Each line says from when it is. A part that could not be read says
// so, and never counts as "none". tone is the mark of a line: 'bad' for a fault, 'wait' for something to look at, 'none' for
// what is not known. proof says which record the line comes from and its own time.
const signOffPast = (() => {
    const MIN = 60000, AFTER_MS = 60 * MIN;
    const { LOOK_MS, WRITE_MS } = maintenancePlayback; // a check, and a health round, have the time they began and can take this long
    const none = (v) => v === null || v === undefined, list = (v) => (Array.isArray(v) ? v : []);
    const time = (v) => (typeof v === 'number' ? v : Date.parse(v)), known = (at, T) => !none(at) && at <= T;
    const at = (ms, T) => maintenanceVerdict.when(ms, T).replace(/^(?=\d)/, 'at ').replace(/^(?=[A-Z])/, 'on ');
    const clock = (ms, T) => maintenanceVerdict.when(ms, T), first = (text) => text.charAt(0).toUpperCase() + text.slice(1);
    // with the seconds, for the proofs: "at 10:28:03 am"
    const exact = (ms, T) => at(ms, T).replace(/\d+:\d\d(?= )/, (hm) => `${hm}:${String(new Date(ms).getSeconds()).padStart(2, '0')}`);
    const of = (ms, T) => exact(ms, T).replace(/^(?:at|on) /, '');

    // When the answer went out: the arrival and its four steps. Without one of them nobody knows when that was, and the moment is
    // the arrival, which stays when a late save replaces the row. The server has the same rule (trace/signOffPast.js)
    function momentOf(t) {
        const steps = [t.line_ms, t.gate_ms, t.save_ms, t.reply_ms], from = time(t.received_at);
        return steps.some(none) ? { at: from, kind: 'arrived' } : { at: from + steps.reduce((sum, ms) => sum + Number(ms), 0), kind: 'answered' };
    }

    // Why the answer is not about the open journey, '' when it is. The rows are the ones around one moment, so the moment decides:
    // a late save gives the row another id and keeps it, and a feedback number that was given again has another one in the same row
    function notThis(t, around) {
        if (!around) return 'What is saved about the time around this sign off could not be read.';
        if (!around.moment) return 'The record of this sign off is not there any more, so this part cannot be shown.';
        if (around.at < around.moment.at) return 'The clock of the server was put back since this sign off, so what was known then cannot be shown.';
        return around.moment.at === momentOf(t).at ? '' : 'The server has another record under this link now. Open the sign off again to see this part.';
    }

    // The thank you email. The row has how long the sending took and not when it began, which was after the save. So it ended no
    // earlier than this. null: nobody knows, also when the visitor was not told that it is saved: the email can go out with a second
    // tap then, and when that came is not recorded
    const mailEnd = (t) => (t.outcome === 'saved' && !none(t.committed_at) && !none(t.email_ms) ? time(t.committed_at) + Number(t.email_ms) : null);
    // 0 ms: the kiosk held it back itself (trace/submissionTrace.js). In an older row a try can have been rounded to 0, and none that short sent anything
    const mailHeld = (t) => t.email_state === 'failed' && t.email_ms === 0;
    function mailThen(t, T) {
        if (t.email_state === 'none' || mailHeld(t)) return 'No email had gone out for it.';
        if (!['queued', 'sent', 'failed'].includes(t.email_state)) return 'Nothing is recorded about its email.';
        return t.email_state === 'queued' ? 'Its email was on its way.' : mailEnd(t) > T ? 'The email had not gone out yet.' : 'Whether its email had gone out by then is not known.';
    }
    // when a wall asked for its leaves. The rows of the list only have how long after the save that was
    const WALLS = ['2d', '3d'], wallAt = (t, kind) => {
        const own = t[`wall${kind}_at`], after = t[`wall${kind}_ms`];
        return own !== undefined ? (own === null ? null : time(own)) : none(after) || none(t.committed_at) ? null : time(t.committed_at) + Number(after);
    };
    function leafThen(t, T) {
        const had = WALLS.filter((kind) => known(wallAt(t, kind), T)).map((kind) => kind.toUpperCase());
        return had.length ? `The ${had.join(' and the ')} wall had asked for its leaves by then, and this one was among them.` : 'No wall is recorded as asking for this leaf by then.';
    }
    const failedAnswer = (t) => ['error', 'save_unknown'].includes(t.outcome);
    const saveTone = (t, state) => (state === 'saved' ? '' : failedAnswer(t) ? 'bad' : state === 'unknown' ? 'none' : 'wait');
    function signOffProof(t, m) {
        const came = `The journey record says that it arrived ${exact(time(t.received_at), m.at)}`;
        if (m.kind === 'arrived') return `${came}. One of its four steps has no time, so nobody knows when the answer went out.`;
        const end = mailEnd(t);
        return `${came} and that its four steps took ${rfDur(Math.max(0, m.at - time(t.received_at)))} together.${end > m.at && !mailHeld(t) ? ` Sending the email took ${rfDur(Number(t.email_ms))} and began after the save.` : ''}`;
    }
    function signOffThen(t, m, now) {
        if (m.kind === 'arrived') return `No time is recorded for its answer. So this is how it was when it arrived, ${at(m.at, now)}. Nothing of it was saved or sent then.`;
        const state = rfSaveState(t), took = `The answer went out ${at(m.at, now)}, ${rfDur(Math.max(0, m.at - time(t.received_at)))} after the sign off arrived.`;
        // what became of a save that failed can be found out minutes later, and the row does not say when
        if (failedAnswer(t)) return `${took} The answer was an error${t.outcome === 'save_unknown' ? ', and whether it was saved was not known' : ''}.`;
        if (state !== 'saved') return `${took} ${state === 'unknown' ? 'Whether it was saved was not known.' : 'It was not saved.'}`;
        return `${took} It was saved. ${mailThen(t, m.at)} ${leafThen(t, m.at)}`;
    }

    const NO_CHECK = { unread: 'What it found then could not be read.', 'not-recorded': 'No check is recorded in the 15 minutes before.', 'no-longer-kept': 'Its checks of that time are no longer kept.', 'not-there': 'No check of that time is recorded.', running: 'The only check of that time ran at about the same moment, so nobody knows whether its answer was there.' };
    const NEXT = ' The next check ran at about the same moment.';
    const FOUND = { ok: 'It was fine.', warn: 'It needed a look.', down: 'It failed.' }, TONE = { ok: '', warn: 'wait', down: 'bad' }, toneOf = (state) => TONE[state] ?? 'none';
    // why there is no check to show: what the record holds instead
    function noProof(reason, oldest, T) {
        if (reason === 'unread') return 'Reading this record from the database did not work.';
        if (reason === 'running') return 'The record has when the check began, and not when its answer was there.';
        if (reason === 'not-recorded') return `This record has nothing between ${clock(T - 15 * MIN, T)} and ${clock(T, T)}.`;
        return none(oldest) ? 'This record is empty.' : `The oldest entry that ${reason === 'not-there' ? 'is there' : 'is still kept'} is from ${of(oldest, T)}.`;
    }
    const STEP_IS = { ok: 'fine', warn: 'needed a look', down: 'failed' };
    // A save test that passed is used again for an hour, and the mail step gives what the last mail check found. So their results
    // can be older than the path check that names them. oldSave: when saving was tested, null when that is not recorded
    const oldSave = (run) => list(run.steps).filter((s) => s.key === 'save' && s.state === 'ok' && !(time(s.testedAt) > time(run.at) - 1000)).map((s) => ({ at: s.testedAt ? time(s.testedAt) : null }))[0];
    const untested = (data) => (data.stepTimes === false ? 'could not be read' : 'is not recorded');
    function stepSays(s, run, T, data) {
        const old = s.key === 'save' && oldSave(run), is = STEP_IS[s.state] || 'not known';
        return `${stepName(s.key)}: ${is}${old ? (old.at === null ? `, and when that was tested ${untested(data)}` : ` in the test of ${of(old.at, T)}`) : s.key === 'mail' && STEP_IS[s.state] ? ' in the last mail check' : ''}`;
    }
    const pathProof = (run, T, data) => `The visitor path check of ${of(time(run.at), T)}. ${list(run.steps).map((s) => stepSays(s, run, T, data)).join(', ')}.`;
    const stepName = (key) => (maintenanceVerdict.STEP[key] || { label: key }).label;
    const atSteps = (keys) => (keys.length ? ` at ${keys.map((key) => `"${stepName(key)}"`).join(' and ')}` : ''); // one is called "Saving a sign off"
    const checkedAt = (ms, T) => `Checked ${at(ms, T)}. `;
    function pathThen(run, T, data) {
        const bad = atSteps(list(run.steps).filter((s) => s.state === run.state).map((s) => s.key)), old = oldSave(run);
        return checkedAt(time(run.at), T) + (run.state === 'ok' ? 'It passed.' : FOUND[run.state] ? `${run.state === 'down' ? 'It failed' : 'It needed a look'}${bad}.` : 'Its result is not known.')
            + (!old ? '' : old.at === null ? ` When saving was last tested ${untested(data)}.` : ` Saving was last tested ${at(old.at, T)}.`);
    }
    // no tablet online while the kiosk was meant to be open is something to look at, as on the Maintenance page. It takes both to know it
    const roomTone = ({ tablets, open }) => (!tablets || !tablets.known || open === null ? 'none' : open && !tablets.online ? 'wait' : '');
    function roomThen(snap, T) {
        const { tablets, open } = snap;
        const say = !tablets ? 'How many tablets were online is not recorded.' : !tablets.known ? 'No tablet was known.' : `${tablets.online} of ${tablets.known} tablets ${tablets.online === 1 ? 'was' : 'were'} online.`;
        return `${checkedAt(snap.t, T)}${say} ${open === null ? 'Whether the kiosk was meant to be open is not recorded.' : `The kiosk was meant to be ${open ? 'open' : 'closed'}.`}`;
    }

    // How it was closed, from the event of its closing (how). A closing is not the end of a fault, only an outage has one. when:
    // ' at 10:32 am', or '' when the time stands beside the line. was: 'had been' in the first part
    const ENDS = {
        gone: (when, was) => `It ${was} closed${when}. The checks had not found it any more.`,
        'by-itself': (when, was) => `It ${was} closed${when} by the kiosk itself.`, // whether a check had judged it is not recorded
        'detector-off': (when, was) => `It ${was} closed${when && `${when},`} when its alarm was switched off. That does not show that it was over.`,
        'not-soon': (when, was) => `It ${was} closed${when}. The disk was not filling up fast enough for this alarm any more.`,
        staff: (when, was) => `Staff ${was === 'was' ? '' : 'had '}closed it${when}.`,
        'false-alarm': (when, was) => `Staff ${was === 'was' ? '' : 'had '}closed it${when} as a false alarm.`,
        'database-back': (when, was) => `The database ${was === 'was' ? '' : 'had '}answered again${when.replace(/^ (?:at|on) /, ' by ')}.`, // another check can have reached it before the one of the record
        'starter-restart': (when) => `The server was running again${when}.`,
        'update-put-back': (when) => `The previous version was back${when}.`
    };
    function endSays({ how, answeredBy, failedAt }, ms, T, { beside = false, was = 'was' } = {}) {
        const when = beside ? '' : ` ${at(ms, T)}`;
        if (!none(answeredBy)) return `The database ${was === 'was' ? '' : 'had '}answered again${beside ? '' : ` by ${clock(answeredBy, T)}`}. The last check that failed ran ${at(failedAt ?? ms, T)}.`;
        return ENDS[how] ? ENDS[how](when, was) : `It was over by ${beside ? 'then' : clock(ms, T)}. How it was closed is not recorded.`;
    }
    const severe = (severity) => (severity === 'critical' ? 'bad' : 'wait');
    // The title of a fault. The one of today can hold a newer number, so it says that
    const titled = (title, today) => title || `Title as it is today: ${today || 'Incident'}`;
    // Whether a fault is about this check: a health check has a key, and a step of the visitor path fails too when the database or
    // the kiosk server behind it is away
    const touches = (inc, key, step = null) => (inc.detector === 'path' ? inc.subject === step : inc.detector === 'services'
        && (inc.subject === key || (step !== null && (inc.subject === 'database' || (inc.subject === 'kiosk' && ['start', 'questions'].includes(step))))));
    const about = (inc, key, step) => touches(inc, key, step) && (inc.detector === 'path' || inc.kind === 'down');
    const failedSteps = (run, state = 'down') => list(run.steps).filter((s) => s.state === state).map((s) => s.key), NO_FAULT = 'No fault was open for it then.';
    // a fault that was known then. Not certain: what happened to it at about the same moment, as weak as the rows are
    const doubt = (f, T) => (f.over || f.sure ? '' : f.openedAt + LOOK_MS > T ? 'found' : known(f.closedAt, T) ? 'closed' : ''); // whether it was open at all
    function faultThen(f, T, data) {
        const out = [f.over ? (f.closedAt === null ? 'It was already over.' : endSays(f, f.closedAt, T, { was: 'had been' })) : `Open since ${clock(f.openedAt, T)}.`], unsure = doubt(f, T);
        if (!f.over && !f.sure) out.push(unsure === 'found' ? 'It was found at about the same moment, so whether it was known by then is not certain.' : unsure ? 'Whether it was still open is not certain.' : `It ${f.change === 'worse' ? 'got worse' : 'changed'} at about the same moment.`);
        if (f.quiet && !(f.over && f.how === 'false-alarm')) out.push('It was marked as a false alarm.');
        if (stateLost(f.evidence)) out.push(`Whether it changed after that ${stateWhy(data)}.`);
        return {
            label: 'Fault', name: titled(!f.later && f.title, f.title), text: out.join(' '), id: f.id, tone: f.over || f.quiet ? '' : severe(f.severity),
            proof: f.past ? `Incident ${f.id} was written down after it was over. The entries after it in the record show that this was before the sign off.` : `Incident ${f.id} was opened by a check ${exact(f.openedAt, T)}.${f.later ? '' : ` Its title is the one of ${none(f.titleAt) ? 'that check' : of(f.titleAt, T)}.`}`
        };
    }
    const stateLost = (e) => !!e && e.state === null; // a save fault whose path checks are not all there (trace/signOffPast.js)
    const stateWhy = (data) => (data.walks === null || data.stepTimes === false || (data.oldest || {}).walk === undefined ? 'could not be read' : 'is not known');

    const NO_HISTORY = 'Some faults have no history in the record, so they are missing here';
    // Whether anybody could find a fault: a snapshot only knows how it was at its own check, so never "from then on"
    const offText = (snap, T, end) => `${first(at(snap.t, T))} ${snap.alarms === 'detector-off' ? 'the alarm of the visitor path check was off' : 'fault alarms were off'}, so ${end}`;
    const keptOnly = (from, T) => `Closed incidents are only kept from ${of(from, T)} on.`;
    function faultsThen(st, T, oldest, data) {
        const { keptFrom } = data;
        const lines = st.open.concat(st.over).map((f) => faultThen(f, T, data)), say = (label, text, proof, tone = 'none') => lines.push({ label, text, tone, proof });
        const alarms = st.snap ? st.snap.alarms : null, open = 'No incident is recorded as open then', unread = 'Reading the incidents from the database did not work.';
        if (st.reasons.faults === 'not-recorded') say('Faults', `${NO_HISTORY}.`, 'An incident of that time has no entries about when it opened and closed.');
        else if (st.reasons.faults === 'no-longer-kept') say('Faults', `The ${lines.length ? 'other ' : ''}faults of that time are no longer kept.`, keptOnly(keptFrom.faults, T));
        else if (st.reasons.faults) say('Faults', lines.length ? 'The other faults of that time could not be read.' : 'The faults of that time could not be read.', unread);
        else if (!lines.length && alarms === 'on') say('Faults', st.untoldYet ? 'No open fault was known by then.' : 'No fault was open then.', `${open}, and the snapshot of ${of(st.snap.t, T)} says that fault alarms were on.`, '');
        else if (!lines.length) say('Faults', st.untoldYet ? 'No open fault was known by then.' : 'No fault is recorded as open then.', `${open}.`);
        if (alarms === null) say('Fault alarms', `Whether fault alarms were on then ${st.reasons.snap === 'unread' ? 'could not be read' : 'is not known'}.`, st.snap ? `The snapshot of ${of(st.snap.t, T)} does not say it.` : noProof(st.reasons.snap, oldest, T));
        else if (alarms !== 'on') say('Fault alarms', offText(st.snap, T, 'a fault could have gone unnoticed.'), `The snapshot of ${of(st.snap.t, T)} says so.`);
        return lines;
    }

    // The other sign offs around it that were not saved, by the rules and with the words of Maintenance (maintenance/realSaves.js).
    // The first part has the ones in a row before it, the second one the others until an hour after it. An answer without them was not read
    const othersOf = (data, part) => (data.others || {})[part] || { state: 'unread', why: 'read' }, count = (n) => n.toLocaleString('en-SG'), without = (o) => maintenanceVerdict.notSaved(o.n, o.unknown, o.visitors), whatOf = (o) => maintenanceVerdict.whatOf(o);
    const NOT_KNOWN = 'so whether they were saved is not known.', OTHERS = {
        before: { read: 'Whether the sign offs before it were saved could not be read.', waiting: `Some sign offs before it are not in the record yet, ${NOT_KNOWN}`, old: 'The sign offs before it are no longer kept.' },
        after: { read: 'Whether others were saved after it could not be read.', waiting: `Some sign offs after it are not in the record yet, ${NOT_KNOWN}`, clock: 'The clock of the server was put back, so whether others were saved after it is not known.', off: 'The server keeps no record of sign offs now, so whether others were saved after it is not known.' }
    };
    const MORE = { waiting: ' Some more are not in the record yet.', off: ' The server keeps no record of sign offs now, so more can be missing.' };
    // The visitor of this sign off tapped before it or after it too, and that was not saved. These are no other sign offs
    const triedText = ({ n, unknown }, part) => (n === 1 ? (part === 'before' ? 'an earlier try' : 'a later try') : `${count(n)} ${part === 'before' ? 'earlier' : 'later'} tries`) + ` of this visitor ${maintenanceVerdict.notSaved(n, unknown)}`;
    function triedLine({ tried }, part, T) {
        if (!tried) return [];
        const [from, last] = [time(tried.first), time(tried.last)], text = triedText(tried, part), one = tried.n === 1;
        return [{ label: 'Sign offs', at: part === 'after' && from > T ? from : null, text: `${text[0].toUpperCase()}${text.slice(1)}, ${one ? '' : 'the last one '}${at(last, T)}.`, tone: 'none',
            proof: one ? `The journey record of that try, which came in ${exact(last, T)}. It has the same visitor number as this sign off.` : `The journey records of these ${count(tried.n)} tries. They have the same visitor number as this sign off. The first one came in ${exact(from, T)}, the last one ${exact(last, T)}.`, ...(part === 'after' && from > T ? { name: 'Sign offs' } : {}) }];
    }
    // [] when they were saved, or when none came in: which of the two it was is not said. gap: another one stands between them whose
    // end was not known then, so they are not "the" ones before it
    const othersLine = (o, part, T) => otherOnes(o, part, T).concat(triedLine(o, part, T));
    function otherOnes(o, part, T) {
        const lastOf = (one) => (one.tries > one.n ? 'try' : 'one');
        const line = (text, tone, proof, ms = null) => [{ label: 'Sign offs', at: ms, text, tone, proof, ...(ms === null ? {} : { name: 'Sign offs' }) }];
        if (o.state === 'unread') return line(OTHERS[part][o.why] || OTHERS[part].read, 'none', o.why === 'read' ? 'Reading the journey records from the database did not work.' : o.why === 'old' ? 'The clean up deletes old journey records.' : 'The journey records do not say it.');
        if (o.state !== 'unsaved') return [];
        const from = time(o.first), last = time(o.last), one = o.n === 1, early = part === 'after' && from <= T; // came in before it, and its end was only known later
        const text = part === 'before' ? (one ? `${o.gap ? 'One' : 'The one'} before it, ${at(last, T)}, ${without(o)}.` : `${o.gap ? '' : 'The '}${count(o.n)} ${whatOf(o)} before it ${without(o)}, the last ${lastOf(o)} ${at(last, T)}.`)
            : !one ? `${count(o.n)} ${o.visitors ? 'other visitors' : 'others'} ${without(o)}, the last ${lastOf(o)} ${at(last, T)}.` : early ? `One that came in before it, ${at(last, T)}, ${without(o)}. That was only known later.` : `Another one ${without(o)}.`;
        return line(text + (MORE[o.why] || ''), o.warns ? 'wait' : 'none', one && !(o.tries > 1) ? `The journey record of that sign off, which came in ${exact(last, T)}.` : `The journey records of ${one ? `that sign off, ${count(o.tries)} tries` : `these ${count(o.n)} ${whatOf(o)}${o.tries > o.n ? `, ${count(o.tries)} tries` : ''}`}. The first one came in ${exact(from, T)}, the last one ${exact(last, T)}.`, part === 'after' && !early ? from : null);
    }
    // For the title: '' when they were saved, or when none came in. Only then it may say that no fault was there
    function othersShort(o, part, { more = false, until = '' } = {}) {
        const all = part === 'before' ? 'the sign offs before it' : 'the other sign offs';
        if (o.state === 'unread') return `${all} ${{ read: 'could not be read', old: 'are no longer kept' }[o.why] || 'are not known'}`;
        if (o.state !== 'unsaved') return o.tried ? triedText(o.tried, part) + (until === 'now' ? (o.tried.n === 1 ? '' : ' so far') : until) : '';
        const who = part === 'before' ? (o.n === 1 ? `${o.gap ? 'a' : 'the'} sign off before it` : `${o.gap ? '' : 'the '}${count(o.n)} ${whatOf(o)} before it`) : o.n === 1 ? 'another sign off' : `${count(o.n)} ${more ? 'more ' : ''}${whatOf(o)}`;
        return `${who} ${without(o)}${until !== 'now' ? until : o.n === 1 ? '' : ' so far'}`;
    }
    // two pieces with the same end are one: "the faults and the other sign offs could not be read"
    function together(text, other) {
        const [, what, end] = /^((?:the|some) .+) (could not be read|are no longer kept)$/.exec(text) || [];
        return end && other.endsWith(end) ? [`${what} and ${other}`, ''] : [text, other];
    }

    // The title of a part says the part in one line, because the part is folded (short in parts). It is made from what the lines are made
    // from, and never says more than they do. all: [text, drop, none, brief]. Too long for the line: the ones with the highest drop are left
    // out, and one without drop never is, because without it the rest would mislead. none: it says that no fault was there. It goes
    // first (FIRST), before anything that says why one can be missing.
    // Some only go when two lines are not enough: an outage that was over before the sign off (OVER), then the bad news of the sign off
    // itself (OWN), because the title of the sheet has it too, and at last what could not be read, beside sign offs that were not saved
    // (WEAK). Before that the pieces take their shorter words (brief). They also do when the sign off itself went, because "3 more" needs it
    const SHORT = 62, TWO_LINES = 78, FIRST = 9, OWN = 0.5, OVER = 0.7, WEAK = 0.4, many = (n, one, more) => (n === 1 ? one : more);
    function inShort(all) {
        const left = all.filter((p) => p && p[0]);
        const said = () => left.map(([text], i) => (i && i === left.length - 1 ? `${left[i - 1][2] ? 'but' : 'and'} ` : '') + text).join(', ');
        const give = (least) => { for (let worst; (worst = Math.max(0, ...left.map((p) => p[1] || 0))) > least && said().length > (worst < 1 ? TWO_LINES : SHORT);) left.splice(left.findIndex((p) => p[1] === worst), 1); };
        give(WEAK);
        if (said().length > TWO_LINES || all.some((p) => p && p[0] && p[1] === OWN && !left.includes(p))) left.forEach((p) => { p[0] = p[3] || p[0]; });
        give(0);
        return said();
    }
    const stepFaults = (st, key) => (step) => st.open.some((f) => about(f, key, step)), CHECKED = ['database', 'kiosk'], NO_WORD = 'no-word'; // a result that this page has no word for
    // What the checks of the first part leave open when no fault was: [the check that needs somebody, the checks that say nothing]
    function checksShort(st) {
        const health = st.health.filter((c) => CHECKED.includes(c.key)), run = st.walk && st.o.lastRun, bad = run && run.state === 'down' ? failedSteps(run) : [];
        const failed = health.some((c) => c.status === 'down' && !stepFaults(st, c.key)(null)) || (!!run && run.state === 'down' && (!bad.length || !bad.every(stepFaults(st, 'walk'))));
        const looks = health.some((c) => c.status === 'warn') || (!!run && run.state === 'warn'), found = { walk: run && run.state };
        for (const c of health) found[c.key] = c.status;
        const silent = [...CHECKED, 'walk'].filter((key) => !STEP_IS[found[key]]).map((key) => (found[key] ? NO_WORD : st.reasons[key])), all = silent.length === 3;
        return [failed ? 'a check had failed' : looks ? 'a check needed a look' : st.snap && roomTone(st.snap) === 'wait' ? 'no tablet was online' : '',
            silent.includes('unread') ? `${all ? 'the' : 'some'} checks could not be read` : !all ? '' : silent.includes('running') ? 'no check had finished for certain' : silent.includes('no-longer-kept') ? 'the checks are no longer kept' : silent.includes(NO_WORD) ? 'no result of a check is known' : 'no check is recorded'];
    }
    function thenShort(st, T, data) {
        const real = st.open.filter((f) => !f.quiet), unsure = real.filter((f) => doubt(f, T)).length, n = real.length - unsure, quiet = st.open.length - real.length, over = st.over.length > 0, alarms = st.snap ? st.snap.alarms : null;
        const open = n ? [[`${n} ${many(n, 'fault was', 'faults were')} open`], unsure && [`for ${unsure} more it is not certain`, 0, false, `maybe ${unsure} more`]] : unsure ? [[`whether ${many(unsure, '1 fault was', `${unsure} faults were`)} open is not certain`, 0, false, `maybe ${many(unsure, '1 fault was', `${unsure} faults were`)} open`]] : [];
        const some = open.length > 0, why = { unread: some ? 'some could not be read' : 'the faults could not be read', 'no-longer-kept': some ? 'others are no longer kept' : 'the faults of that time are no longer kept', 'not-recorded': some ? 'some have no history' : 'some faults have no history in the record' }[st.reasons.faults];
        const o = othersOf(data, 'before'), others = othersShort(o, 'before'), rest = o.state === 'unread' ? 1 : 0;
        const weak = o.state === 'unsaved' ? WEAK : 0, brief = weak ? `${count(o.n)} ${o.n === 1 ? 'sign off' : whatOf(o)} ${without(o)}` : '';
        if (some) return inShort([...open, why && [why, weak], [others, rest, false, brief]]);
        if (why) { const [faults, other] = together(why, others); return inShort([[faults, weak], [other, rest, false, brief]]); }
        const [needs, silent] = checksShort(st), [checks, other] = together(silent, others), rank = /be read|no longer/.test(silent) ? weak : 2, off = alarms === 'detection-off' ? 'fault alarms were off' : alarms === 'detector-off' ? 'one fault alarm was off' : '';
        if (quiet) return inShort([[many(quiet, '1 fault was marked as a false alarm', `${quiet} faults were marked as false alarms`)], [other, rest, false, brief], [needs, 1], [checks, rank]]);
        const none = st.untoldYet ? 'no open fault was known' : alarms === 'on' ? `no fault was open${over ? ' any more' : ''}` : `no fault is recorded as ${over ? 'still ' : ''}open`;
        return inShort([[!others && none, FIRST, true], [other, 0, false, brief], [needs], [checks, rank], [alarms === null && st.reasons.snap === 'unread' && !/be read/.test(silent + others) && 'not everything could be read', weak], [off, 3]]);
    }

    // "Known at 10:24 am": [{ label, text, tone, proof }], a fault also with name and id
    const knownThen = (t, around) => maintenancePlayback.stateAt(around.data, momentOf(t).at, { known: true });
    function thenLines(t, around, st = knownThen(t, around)) {
        const m = momentOf(t), T = m.at, oldest = around.data.oldest || {};
        const alone = (key, step) => (st.reasons.faults || st.open.some((f) => about(f, key, step)) ? '' : ` ${NO_FAULT}`); // for a check that failed
        const line = (label, key, r, text, tone, proof) => (r ? { label, text: text(r, T) + (st.next[key] ? NEXT : ''), tone: tone(r), proof: proof(r, T) } : { label, text: NO_CHECK[st.reasons[key]], tone: 'none', proof: noProof(st.reasons[key], oldest[key], T) });
        const health = (label, key) => line(label, key, st.health.find((c) => c.key === key), (r) => checkedAt(time(r.checkedAt), T) + (FOUND[r.status] || 'Its result is not known.') + (r.status === 'down' ? alone(key) : ''), (r) => toneOf(r.status),
            (r) => `The System Health check of ${of(time(r.checkedAt), T)}${r.summary ? ` says: "${r.summary}"` : '.'}`);
        const own = { label: 'Sign off', text: signOffThen(t, m, around.at), tone: m.kind === 'arrived' ? 'none' : failedAnswer(t) ? 'bad' : saveTone(t, rfSaveState(t)), proof: signOffProof(t, m) };
        return [own].concat(faultsThen(st, T, oldest.snap, around.data), othersLine(othersOf(around.data, 'before'), 'before', T), health('Database', 'database'), health('Kiosk server', 'kiosk'),
            line('Visitor path', 'walk', st.walk && st.o.lastRun, (run) => pathThen(run, T, around.data) + (run.state === 'down' && failedSteps(run).every((step) => alone('walk', step)) ? alone('walk') : ''), (run) => toneOf(run.state), (run) => pathProof(run, T, around.data)),
            line('Tablets', 'snap', st.snap, roomThen, roomTone, (snap) => `The snapshot of ${of(snap.t, T)}.`));
    }

    // What came of the sign off itself after the moment. at null: when that was is not recorded. id: the row the server read
    // mail: why its email did not go out, { why, said } from the server, or { unread }
    function ownAfter(t, m, id, now, mail = {}) {
        const out = [], T = m.at, state = rfSaveState(t), NO_TIME = 'The journey record has no time for it.';
        const add = (label, ms, text, tone = '', proof = NO_TIME) => out.push({ label, at: ms, text, tone, proof });
        // the same moment and another row: a late save took its place, and only the newer row knows what became of it
        if (isAnother(t, id)) return [{ label: 'Sign off', at: null, text: 'Its record has changed since it was opened. Open it again to see what became of it.', tone: 'none', proof: 'The server has a newer record of the same moment.' }];
        if (m.kind === 'arrived') {
            const done = none(t.committed_at) ? null : time(t.committed_at);
            if (state !== 'saved') add('Sign off', null, state === 'unknown' ? 'Whether it was saved is not known.' : 'It was not saved.', saveTone(t, state));
            else if (done === null) add('Sign off', null, 'It was saved. When is not recorded.');
            else add('Sign off', done, `It was saved, ${rfDur(Math.max(0, done - T))} after it arrived.`, '', `The journey record holds when the database confirmed the save: ${of(done, T)}.`);
        }
        if (m.kind === 'answered' && failedAnswer(t)) add('Sign off', null, state === 'saved' ? 'It was saved all the same. When that was found out is not recorded.' : state === 'unknown' ? 'Whether it was saved is not known.' : 'It was not saved.', saveTone(t, state), 'The journey record says so, and not when that was found out.');
        if (state !== 'saved') return out;
        const end = mailEnd(t), when = end === null ? ' When is not recorded.' : '', SAYS = 'The journey record says no more about it.';
        const took = end === null ? NO_TIME : `The journey record holds that the sending took ${rfDur(Number(t.email_ms))}, and not when it began. So it ended at about ${of(end, T)}, and not earlier.`;
        const why = mail.said ? ` ${mail.said}` : mail.unread ? ' Why could not be read.' : '', KEPT = mail.said ? ' It also holds why.' : '';
        if (t.email_state === 'sent') add('Email', end, `The mail server took its email.${when}`, '', took);
        else if (mailHeld(t)) add('Email', end, `The kiosk did not send its email.${why}`, 'wait', `The journey record holds 0 ms for it, as it does when the kiosk holds an email back itself.${KEPT}`);
        else if (t.email_state === 'failed' && mail.why === 'unsure') add('Email', end, `It is not known whether its email went out.${why}`, 'wait', took + KEPT);
        else if (t.email_state === 'failed') add('Email', end, `Its email failed.${when}${why}`, 'bad', took + KEPT);
        else if (t.email_state === 'none' && mail.said) add('Email', null, `No email went out for it.${why}`, 'none', 'The journey record says so.');
        else if (t.email_state === 'queued') add('Email', null, `Its email was on its way.${now - T > maintenancePlayback.MAIL_FOR_MS ? ' What became of it is not recorded.' : ''}`, 'none', SAYS);
        else if (m.kind === 'arrived') add('Email', null, t.email_state === 'none' ? 'No email went out for it.' : 'Nothing is recorded about its email.', 'none', SAYS);
        for (const kind of WALLS) {
            const ms = wallAt(t, kind);
            if (ms > T) add('Leaf', ms, `The ${kind.toUpperCase()} wall asked for its leaves, and this one was among them.`, '', `The journey record holds when a page with the ${kind.toUpperCase()} tree asked: ${of(ms, T)}. What its screen showed is not recorded.`);
        }
        return out;
    }

    // Whether the sign off itself failed in the part that the fault is about. Two things that happened, and no cause
    // mail: why its email did not go out (ownAfter). Once the login had worked, or when the reason could not be read, a fault of the login is not its trouble
    const AT_LOGIN = ['refused', 'certificate', 'login', 'account', 'unreachable'], atLogin = (mail = {}) => !mail.unread && (!mail.why || AT_LOGIN.includes(mail.why));
    const sameTrouble = (t, inc, s, mail) => (inc.detector === 'path' ? ['save', 'db'].includes(inc.subject) && s.severity !== 'warn' && t.outcome === 'error' && rfSaveState(t) === 'not-saved'
        : inc.detector === 'services' && inc.subject === 'email' && t.email_state === 'failed' && !mailHeld(t) && atLogin(mail));
    // Whether it was there at the sign off (during, from the server). began is the first check that failed, and the fault began at
    // any time after the last good check before it (good). Only the times say that, so it is never called the reason for anything
    // The two checks nearest to the sign off that found it. One time is not kept, or both are in one minute: without their times
    function bothSay([before, after], T) {
        if (none(after) || clock(before, T) === clock(after, T)) return 'Checks before and after this sign off';
        const a = at(before, T), b = at(after, T);
        return `The checks ${a} and ${a.slice(0, 3) === b.slice(0, 3) ? clock(after, T) : b}, before and after this sign off, both`;
    }
    // a good check of System Health can be a slow answer that needed a look. One of the path check was fine
    const stillFine = (inc) => (inc.detector === 'path' ? 'was still fine' : 'still got an answer');
    function placeSays(s, T, data, inc) {
        if (s.began === null && s.during === false) return `Its check ${s.old ? `of ${clock(s.good, T)} ${stillFine(inc)}` : `${stillFine(inc)} ${at(s.good, T)}`}, so it began after this sign off.`;
        if (s.began === null) return `When it began ${data.starts === false ? 'could not be read' : s.unread ? 'is not recorded, and its checks could not be read' : 'is not recorded'}.`;
        const NOBODY = 'nobody knows whether it was there at this sign off.', began = clock(s.began, T), first = T >= s.began ? clock(s.by, T) : began;
        const known = s.past && s.to !== null ? `It is recorded from ${began} to ${clock(s.to, T)}` : s.past && none(s.by) ? `It began ${at(s.began, T)}` : `It had begun by ${began}`;
        // old: how much older than its check an answer about the mail login can be
        const from = none(s.good) ? null : clock(s.good - (s.old || 0), T), OLD = s.old ? ` Its answer can be up to ${s.old / MIN} minutes old.` : '';
        const between = from === null ? `at ${first} or before` : from === first ? `at about ${first}` : `between ${from} and ${first}`;
        // the row of the sign off itself knows it before any check does
        if (s.took) {
            const TOOK = `but ${inc.subject === 'email' ? 'the mail server took the email of this sign off' : 'the kiosk server took this sign off'}.`;
            return T >= s.by ? `${known}, ${TOOK}` : s.unread ? `${known}. Its checks before that could not be read, ${TOOK}` : `It began ${between}, ${TOOK}`;
        }
        // between the two checks it can have gone and come back, so they are named and nothing more
        if (s.during && s.found) return `${known}. ${bothSay(s.found, T)} ${s.past ? 'failed' : 'found it'}.`;
        // one record for all of it: a wall page that loaded no leaves, a server that was away
        if (s.during) return `${known}, so it was going on during this sign off.`;
        if (s.saved && s.began > T) return `This sign off was still saved, so the fault began after it. ${s.first ? `The first check that found it ran ${at(s.began, T)}` : known}.`;
        if (s.saved) return s.past && !none(s.last) && s.last <= T ? `${known}. The database answered again by the time this sign off was saved.${none(s.answeredBy) && !none(s.reached) ? ` The first check that reached it ran ${at(s.reached, T)}.` : ''}` : `${known}, but this sign off was saved all the same.`;
        if (s.during === false && s.began <= T) return `${known}, so it was over before this sign off.`;
        if (s.during === false) return s.past ? `${known}, after this sign off.${s.to === null ? ' When it ended is not recorded.' : ''}` : `It began ${between}, after this sign off.`;
        if (s.paused) return `${known}. The checks paused around this sign off, so ${NOBODY}`;
        if (s.past && s.to === null) return `${known}. When it ended is not recorded, so ${NOBODY}`;
        // a read that failed is said before anything else, because then the rows may well know it
        if (T < s.by && s.unread) return `${known}. Its checks before that could not be read, so ${NOBODY}`;
        if (T < s.by) return `${s.past ? `${known}. ` : ''}It began ${between}, so ${NOBODY}`;
        // nobody looked for longer than the page calls a gap, for example over a night
        if (s.gap && s.gapFrom) return `It was found ${at(s.gap[0], T)} and ${at(s.gap[1], T)}. No check of it is recorded from ${clock(Math.ceil((s.gapFrom - 1000) / MIN) * MIN, T)} until then, so ${NOBODY}`; // the hours before were not read
        if (s.gap) return `It was found ${at(s.gap[0], T)} and next ${at(s.gap[1], T)}. No check of it is recorded in between, so ${NOBODY}`;
        if (s.last === undefined) return `${known}, and ${NOBODY}`;
        return `${known}. ${none(s.last) ? `Which check ${inc.kind === 'slow' ? 'found it' : 'failed'} last ${s.unread ? 'could not be read' : 'is not recorded'}` : `The last check that failed ran ${at(s.last, T)}`}${none(s.answeredBy) ? '' : `, and the database answered again by ${clock(s.answeredBy, T)}`}.${none(s.last) ? '' : OLD} So ${NOBODY}`;
    }
    // the newest answer of staff about it, when it came after the moment. The one that closed it is in the words of the closing
    const markedLater = (s, T) => { const m = list(s.marks).slice(-1)[0]; return m && m.falseAlarm && !known(m.at, T) && !(s.how === 'false-alarm' && m.at >= s.to && m.at - s.to <= LOOK_MS) ? m : null; };
    // not closed: the row only has when a check found it last, and after that nobody may have looked
    const stillOpen = (inc, T) => (!none(inc.closedAt) ? 'When it was closed is not recorded.' : none(inc.lastSeen) ? 'It is not closed.' : `It was last found ${at(inc.lastSeen, T)} and is not closed.`);
    function foundLater(s, T, data, inc, same) {
        const out = [!s.past ? 'A check found it.' : none(s.foundAt) ? 'It was only found out later. When is not recorded.' : 'It was only found out then.', placeSays(s, T, data, inc)];
        if (same) out.push('This sign off had the same trouble.');
        if (!s.past) out.push(s.to === null ? stillOpen(inc, T) : endSays(s, s.to, T));
        if (markedLater(s, T)) out.push('Staff marked it as a false alarm later.');
        return out.join(' ');
    }
    function faultsAfter(t, data, T, mail) {
        // told: when each fault that this part or the first one tells was there, for the checks that failed (failedAfter)
        const out = [], told = [], until = T + AFTER_MS, end = data.to, later = [], before = new Set(), worse = new Set(); // later, before and worse: for the title
        let found = false; // by a check of this hour
        for (const inc of list(data.incidents)) for (const s of list(inc.stretches)) {
            const say = (ms, text, tone, proof, title = s.title) => {
                out.push({ label: 'Fault', at: ms, name: titled(title, inc.title), text: text + (s.state === null ? ` Whether it changed later ${stateWhy(data)}.` : ''), id: inc.id, tone, proof: `Incident ${inc.id} ${proof}` });
            };
            if (s.past || s.from > T) {
                const same = sameTrouble(t, inc, s, mail);
                if (s.past && (s.answeredBy ?? s.to) !== null && (s.answeredBy ?? s.to) < data.from) continue; // over long before, in an incident that came back
                // written down later, but by the moment: that is in the first part. Found after the hour only when it was going on, or
                // when nobody can tell and the sign off itself failed there
                if ((s.past && known(s.toldAt, T)) || (s.from > until && !s.during && !(same && s.during === null && s.began !== null))) continue;
                told.push({ inc, from: (s.began ?? s.from - LOOK_MS) - 1000, to: s.to });
                found = found || (!s.past && s.from <= until);
                later.push({ id: inc.id, off: s.how === 'false-alarm' || !!markedLater(s, T), there: s.during === true, over: !!s.past && s.during === false && s.began <= T && !s.saved && !s.took }); // over: before this sign off (placeSays)
                say(s.past ? s.foundAt ?? s.to ?? s.from : s.from, foundLater(s, T, data, inc, same), severe(s.severity || inc.severity),
                    s.past ? 'was written down after it was over, so its times are older than its record.' : `was opened by a check ${exact(s.from, T)}.${s.began === null ? (none(s.good) ? '' : ` A check before it ${stillFine(inc)} ${exact(s.good, T)}.`) : `${s.first ? ` The first check that found it ran ${exact(s.began, T)}, the last good one before it ${exact(s.good, T)}` : ` It had begun by ${of(s.began, T)}`}.`}${s.old ? ` An answer can be up to ${s.old / MIN} minutes old.` : ''}`);
            } else {
                const mark = markedLater(s, T), named = (ms) => (list(s.worse).filter((x) => x.title && x.at <= ms).pop() || s).title; // the title it had by then
                if (mark) say(mark.at, 'Staff marked it as a false alarm.', '', `has an entry of ${of(mark.at, T)} that says so.`, named(mark.at));
                if (known(s.endToldAt, T)) continue;
                before.add(inc.id);
                told.push({ inc, from: s.from - LOOK_MS, to: s.to });
                const over = s.endToldAt === null ? ' When that was known is not recorded.' : s.endToldAt - s.to > LOOK_MS ? ' That was only known later.' : '';
                const all = maintenancePlayback.changes(s), severity = (all.filter((w) => w.at <= end).pop() || s).severity;
                for (const w of all) {
                    if (w.at + LOOK_MS <= T || w.at > until) continue;
                    if (w.grew) worse.add(inc.id);
                    say(w.at, `It ${w.grew ? 'got worse' : 'changed'}.`, severe(w.severity), `has an entry of ${of(w.at, T)} that says so.`, named(w.at));
                }
                if (s.to !== null && s.to <= until) say(s.answeredBy ?? s.to, endSays(s, s.to, T, { beside: true }) + (known(s.answeredBy ?? s.to, T) ? over : ''), '', `was closed with the time ${of(s.to, T)}.`, named(s.to));
                else if (s.to === null || s.to > end) say(end, s.to === null && !(inc.lastSeen >= end && none(inc.closedAt)) ? stillOpen(inc, T) : 'It was still open.', severe(severity), s.to === null ? 'has no closing in the record.' : `was closed later, ${at(s.to, T)}.`, named(end));
            }
        }
        return { lines: out, told, found, later, before, worse };
    }

    // The checks that failed (down), or needed a look (warn), after the moment and belong to no fault that is told, one line for each part
    const FAILS = { database: 'Database', kiosk: 'Kiosk server', email: 'Mail login', walk: 'Visitor path' };
    // The step "Mail" of a path check only repeats the newest check of the mail login. When that one failed after the sign off, it has a line of
    // its own already, or it belongs to a fault that is told, so the path check does not tell it a second time
    const MAIL_KEPT_MS = 41 * MIN; // the oldest answer that the step still takes: healthRecorder.js, maxAgeMs, with a round every 5 minutes
    function mailTold(data, { t: ms, steps }, T) {
        if (list(steps).some((s) => s.key === 'mail' && /^The login works/.test(s.summary || ''))) return false; // it is about the emails (email/state.js), not about the login
        const last = list(data.health).filter((r) => r.key === 'email' && r.t <= ms).reduce((a, b) => (a && a.t > b.t ? a : b), null);
        return !!last && last.status === 'down' && last.t + WRITE_MS > T && ms - last.t <= MAIL_KEPT_MS;
    }
    function failedAfter(data, T, now, told, state = 'down') {
        const down = state === 'down', belongs = down ? about : (inc, key, step) => touches(inc, key, step) || (step === 'mail' && inc.subject === 'email'); // a slow database needs a look and is not away
        const covered = (ms, key, step) => told.some((f) => belongs(f.inc, key, step) && f.from <= ms && (f.to === null || ms <= f.to));
        const rows = list(data.health).filter((r) => r.status === state && FAILS[r.key] && (down || r.key !== 'email') && r.t + WRITE_MS > T && !covered(r.t, r.key)).map((r) => ({ t: r.t, key: r.key, steps: [] }))
            .concat(list(data.walks).filter((w) => w.state === state && (w.known ?? w.t) + 1000 > T).map((w) => ({ t: w.t, key: 'walk', all: failedSteps(w, state).length, steps: failedSteps(w, state).filter((step) => !covered(w.t, 'walk', step) && !(step === 'mail' && mailTold(data, w, T))) })).filter((w) => !w.all || w.steps.length))
            .filter((r) => r.t <= data.to);
        // without all the incidents nobody can say that there was no fault for it
        const whole = data.incidents !== null && !list(data.incidents).some((inc) => !list(inc.stretches).length) && !((data.keptFrom || {}).faults > T);
        const lines = Object.keys(FAILS).flatMap((key) => {
            const own = rows.filter((r) => r.key === key).sort((a, b) => a.t - b.t), n = own.length, end = n && own[n - 1].t, steps = atSteps([...new Set(own.flatMap((r) => r.steps))]);
            if (!n) return [];
            // the last one of the hour is only the last one when the next check, or now, came shortly after it
            const next = Math.min(...list(key === 'walk' ? data.walks : data.health).filter((r) => (key === 'walk' || r.key === key) && r.t > end).map((r) => r.t), data.to >= now ? now : Infinity), ended = next - end <= 15 * MIN;
            const kind = `${key === 'walk' ? 'visitor path' : 'System Health'} check`;
            return [{ label: 'Checks', at: own[0].t, name: FAILS[key], tone: down ? 'bad' : 'wait', text: `${n === 1 ? 'A check' : `${n} checks`} ${down ? 'failed' : 'needed a look'}${steps}.${n === 1 || !ended ? '' : ` The last one ran ${at(end, T)}.`}${whole && down ? ` ${NO_FAULT}` : ''}`,
                proof: n === 1 ? `The ${kind} of ${of(end, T)} says so.` : `The ${kind}s between ${of(own[0].t, T)} and ${of(end, T)} say so.` }];
        });
        return { lines, count: rows.length };
    }

    // Until when somebody looked. "No fault was found" always says until when, and every hole in the looking is named after it
    function lookedUntil(data, T, now, told) {
        // short: the same for the title of the part (afterShort). instead: what stands there and not "no fault was found". notes: what is said beside it.
        // recorded: nobody knows whether fault alarms were on, so it only says that no fault is recorded, as the first part does
        const line = (text, tone, proof, short) => ({ line: { label: 'Checks', at: null, text, tone, proof }, short });
        if (data.incidents === null) return line('The faults after it could not be read.', 'none', 'Reading the incidents from the database did not work.', { instead: 'the faults could not be read', notes: [] });
        const out = [], lost = 'a fault may be missing here.', to = data.to, rows = [data.health, data.snaps, data.walks], oldest = Object.entries(data.oldest || {}), keptFrom = data.keptFrom || {};
        if (keptFrom.faults > T) return line(`The faults of that time are no longer kept, so ${lost}`, 'none', keptOnly(keptFrom.faults, T), { instead: 'the faults of that time are no longer kept', beside: 'others are no longer kept', notes: [] });
        const bare = list(data.incidents).filter((inc) => !list(inc.stretches).length && inc.openedAt <= to), some = told.lines > 0 || bare.length > 0;
        const lostOne = bare.some((inc) => inc.history !== 'none'), unreadIs = []; // what could not be read, the weightiest first
        if (bare.length) out.push(lostOne ? 'The history of some faults could not be read, so they are missing here.' : `${NO_HISTORY}.`);
        // one that opened after the hour is only told when it can have been there, and that needs its history and its start
        const untold = (inc) => (list(inc.stretches).length ? data.starts === false && inc.stretches.some((s) => s.from > to && s.began === null && s.during === null) : inc.openedAt > to && inc.history !== 'none');
        const lostStart = list(data.incidents).some(untold);
        if (lostStart) out.push('Whether faults found later had begun by then could not be read.');
        const times = [].concat(...rows.map(list)).map((r) => r.t).filter((ms) => ms > T && ms <= to).sort((a, b) => a - b), holes = maintenancePlayback.gaps(times, T, to);
        const open = holes.length && holes[holes.length - 1][1] === to ? holes.pop()[0] : to; // the checks stopped here
        // Not one check after it: is that so, or are they only not there to read? The oldest rows of all four parts tell
        const gone = oldest.length === 4 && !oldest.some(([key, ms]) => known(ms, T) || known(keptFrom[key], T)), empty = !times.length && open < to;
        const unread = !gone && ((!times.length && rows.includes(null)) || (empty && oldest.length < 4)), nobody = gone || unread || empty;
        // right after a sign off, before the next check
        const early = !nobody && !times.length && !told.found && to >= now, few = nobody || early ? 'some faults' : 'some'; // not "some" alone beside a line about the checks
        if (lostOne) unreadIs.push(`${few} could not be read`);
        if (early) return line(['No check is recorded since this sign off yet.', ...out].join(' '), 'none', `No reading after ${of(T, T)} could be found. Readings are the System Health checks, the visitor path checks and the snapshots.`, { instead: told.old ? `no check was recorded by ${clock(to, T)}` : 'no check is recorded yet', notes: [[unreadIs[0]], [lostStart && !unreadIs[0] && 'not everything could be read'], [bare.length && !lostOne && `${few} have no history`]] });
        // one kind of check that did not come: the others say until when somebody looked
        const missing = data.health === null ? 'System Health' : data.walks === null ? 'visitor path' : '', NONE = missing ? 'No other check' : 'No check';
        if (!nobody && missing) out.push(`The ${missing} checks after it could not be read, so a failed one may be missing here.`);
        const present = open >= now && !told.old;
        if (!nobody) out.push(`Until ${present ? 'now, ' : ''}${clock(open, T)}${present ? ',' : ''} no ${some ? 'other ' : ''}fault was found.`);
        // the path checks since then have used an older save test again
        let saving = '';
        const saves = list(data.walks).filter((w) => w.t > T && w.t <= to).flatMap((w) => list(w.steps).filter((s) => s.key === 'save'));
        if (!nobody && told.failed && saves.length && saves.every((s) => s.state === 'ok' && !(time(s.testedAt) > T))) {
            // the path checks can have stopped before the others
            const newest = Math.max(...list(data.walks).filter((w) => w.t <= to).map((w) => w.t));
            const tested = saves.every((s) => s.testedAt);
            if (!tested && data.stepTimes === false) unreadIs.push('not everything could be read');
            else saving = tested ? 'saving was not tested again' : 'whether saving was tested again is not known';
            out.push(tested ? `Saving was not tested again ${open - newest > 15 * MIN ? `by ${clock(newest, T)}` : 'in that time'}.` : `Whether saving was tested again in that time ${untested(data)}.`);
        }
        if (nobody) out.push(unread ? `The checks after it could not be read, so ${lost}` : gone ? `The checks of that time are no longer kept, so ${lost}` : `No check is recorded after this sign off, so ${lost}`);
        else if (open < to) out.push(`${NONE} is recorded after that, so ${lost}`);
        if (!nobody) for (const [a, b] of holes) out.push(`${NONE} is recorded between ${clock(a, T)} and ${clock(b, T)}, so ${lost}`);
        // the snapshot that counted at the moment, and the ones after it
        const snaps = list(data.snaps).filter((s) => s.t > T - 15 * MIN), at0 = snaps.filter((s) => s.t <= T).slice(-1), seen = at0.concat(snaps.filter((s) => s.t > T));
        const off = seen.find((s) => s.alarms !== null && s.alarms !== 'on'), untoldAlarms = !off && !nobody && (!seen.length || seen.some((s) => s.alarms === null));
        if (off) out.push(offText(off, T, lost));
        else if (untoldAlarms) out.push(`Whether fault alarms were on all the time ${data.snaps === null ? 'could not be read' : 'is not known'}.`);
        const saved = times.length ? `${times.length} ${times.length === 1 ? 'reading was' : 'readings were'} saved between ${clock(T, T)} and ${clock(to, T)}, the last one ${exact(times[times.length - 1], T)}.` : `No reading between ${clock(T, T)} and ${clock(to, T)} could be found.`;
        if (!nobody && missing) unreadIs.push('some checks could not be read');
        if (lostStart || (!nobody && !off && data.snaps === null)) unreadIs.push('not everything could be read');
        const short = { instead: !nobody ? '' : unread ? 'the checks could not be read' : gone ? 'the checks are no longer kept' : 'no check is recorded', some: bare.length > 0, recorded: untoldAlarms && data.snaps !== null,
            notes: [[(!unread || lostOne) && unreadIs[0]], [bare.length && !lostOne && `${few} have no history`], [!nobody && (holes.length || open < to) && 'some checks are missing', 2], [saving, 2], [off && 'alarms were not always on', 4]] };
        return line(out.join(' '), out.length > 1 || nobody ? 'none' : '', `${saved}${rows.includes(null) ? ' Not all of them could be read.' : ''} Readings are the System Health checks, the visitor path checks and the snapshots.`, short);
    }

    // What came of the sign off itself, for the title: only what is bad news or not known
    const isAnother = (t, id) => !none(id) && id !== t.id && t.outcome !== 'saved_late';
    function ownShort(t, m, id, mail = {}) {
        const state = rfSaveState(t);
        if (isAnother(t, id)) return 'the record of this sign off has changed';
        if (state !== 'saved') return m.kind !== 'arrived' && !failedAnswer(t) ? '' : state === 'unknown' ? 'whether this sign off was saved is not known' : 'this sign off was not saved';
        if (t.email_state === 'failed') return mailHeld(t) ? 'the kiosk did not send the email' : mail.why === 'unsure' ? 'the email may not have gone out' : 'the email failed';
        return t.outcome === 'saved_late' ? 'this sign off was saved late' : m.kind === 'answered' && failedAnswer(t) ? 'this sign off was saved all the same' : '';
    }
    // The title of the second part: this sign off first, then the faults, then what is missing. Each fault counts once, and one that the
    // first part has already does not count as another one. An outage that was over before can have been found before too, because nothing
    // shows when it was written down, so it does not count as found. until: how long after the sign off, while the hour is not over
    function afterShort(own, { later, before, worse, lines }, failed, looks, { instead, beside, some, recorded, notes }, until, o) {
        const once = (list) => [...new Set(list.map((f) => f.id))], found = once(later.filter((f) => !f.over)), ids = found.filter((id) => !before.has(id)), n = ids.length, back = found.length - n;
        const past = once(later).filter((id) => !before.has(id) && !found.includes(id)).length;
        const is = (what) => ids.filter((id) => later.some((f) => f.id === id && what(f))).length, off = is((f) => f.off), there = is((f) => f.there && !f.off);
        const each = (count, one, both, all) => (n === 1 ? one : count < n ? `${count} ` : n === 2 ? both : all);
        const head = n ? `${n} ${before.size ? 'more ' : ''}${many(n, 'fault was', 'faults were')} found${until === 'now' ? ' so far' : until}`
            : back ? many(back, 'a fault came back', `${back} faults came back`) : worse.size ? many(worse.size, 'a fault got worse', `${worse.size} faults got worse`)
                : past ? `${past} ${many(past, 'fault was', 'faults were')} over before this sign off` : '';
        const others = othersShort(o, 'after', { more: own === 'this sign off was not saved', until: head ? '' : until });
        const noFault = head || instead || others ? '' : `no ${lines.length || some ? 'other ' : ''}fault ${!recorded ? 'was found' : until.startsWith(' by') ? 'was recorded' : 'is recorded'}${until === 'now' ? ' yet' : until}`;
        // one that began just before the sign off can have failed when no other one is recorded: "no check is recorded" beside it would deny it
        const gap = failed && /^no check (is|was) recorded/.test(instead) ? / (yet$|by )/.test(instead) ? '' : 'some checks are missing' : instead, [missing, other] = together(head && beside ? beside : gap, others), said = /be read/.test(others) ? notes.filter(([text]) => text !== 'not everything could be read') : notes;
        return inShort([[own, OWN], [head, n || back || worse.size ? 0 : OVER], [noFault, FIRST, true], [other, head && o.state === 'unread' ? 1 : 0, false, other.replace(' more ', ' ')], [!n && failed && many(failed, 'a check failed', 'checks failed')], [noFault && !failed && looks && many(looks, 'a check needed a look', 'checks needed a look')],
            [off && (off < n ? `${off} ${many(off, 'was marked as a false alarm', 'were marked as false alarms')}` : `staff marked ${many(n, 'it as a false alarm', 'them as false alarms')}`), 2],
            [n && past && `${past} more ${many(past, 'was', 'were')} over before this sign off`, 2], [there && `${each(there, 'it ', 'both ', 'all ')}had begun before this sign off`, 1], [missing, o.state === 'unsaved' ? WEAK : 0], ...said.map(([text, drop]) => [text, drop || (o.state === 'unsaved' ? WEAK : 0)])]);
    }

    // "What happened after", oldest first: [{ label, at, text, tone, proof }], a fault also with its name and id. The last line
    // says until when somebody looked. Lines without a time stand before it. short: the title of the part
    function afterOf(t, around, old) {
        const m = momentOf(t), T = m.at, { data, at: now } = around, faults = faultsAfter(t, data, T, around.email), failed = failedAfter(data, T, now, faults.told), looks = failedAfter(data, T, now, faults.told, 'warn'), lines = faults.lines.concat(failed.lines), o = othersOf(data, 'after');
        const looked = lookedUntil(data, T, now, { lines: lines.length, found: faults.found, failed: failedAnswer(t), old });
        const until = data.to < now || data.to >= T + AFTER_MS ? '' : old ? ` by ${clock(data.to, T)}` : 'now';
        return { lines: ownAfter(t, m, around.id, now, around.email).concat(lines, looks.lines, othersLine(o, 'after', T)).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || 0).concat(looked.line), short: afterShort(ownShort(t, m, around.id, around.email), faults, failed.count, looks.count, looked.short, until, o), until };
    }
    const afterList = (t, around, old = false) => afterOf(t, around, old).lines;

    // Whether a later answer can say more: the hour after the sign off was not over, a fault was still open, or other sign offs were not in the record yet
    const isOpen = ({ incidents }) => list(incidents).some((inc) => list(inc.stretches).some((s) => !s.past && s.to === null));
    const canChange = ({ at: read, moment, data }) => !!moment && (read - moment.at < AFTER_MS || isOpen(data) || othersOf(data, 'after').why === 'waiting');

    // A usual day needs one line and not two: no fault was open, none was found, every check of the first part has a good result,
    // and after it a check of any kind is recorded at least every 15 minutes (the title of the second part says it when not). '' for any other day
    function oneShort(T, was, then, short, until) {
        const fine = was === 'no fault was open' && then.every((l) => !l.tone) && short === `no fault was found${until === 'now' ? ' yet' : until}`;
        return fine ? `Known at ${clock(T, T)} and ${until === '' ? 'in the hour after' : until === 'now' ? 'until now' : `until${until.slice(3)}`}: no fault` : '';
    }

    // Both parts with their headings, for an answer that is about the open journey (notThis). The times are the ones of the row and
    // of the answer, because the clock of this PC can be wrong. old: the answer was read a while ago, so nothing in it is "now".
    // one: the title when both stand in one fold
    function parts(t, around, old = false) {
        const m = momentOf(t), T = m.at, st = knownThen(t, around), then = thenLines(t, around, st), { lines: after, short, until } = afterOf(t, around, old), was = thenShort(st, T, around.data), { to } = around.data, read = to >= around.at;
        const end = `Until ${read && !old ? 'now, ' : ''}${clock(to, T)}${read && old ? ', when this was read' : ''}`, since = !read && isOpen(around.data) ? ` Read ${at(around.at, T)}.` : '', later = after.some((l) => l.at > to), went = m.kind === 'answered' ? 'the answer went out' : 'the sign off arrived';
        const how = [`Only what the kiosk had found out by ${of(T, T)} counts here, the time ${went}. What was written down later stands under "What happened after".`,
            after.some((l) => l.id) ? 'Whether a fault was there at this sign off comes from its times. It does not say that one led to the other.' : ''];
        return [{ key: 'then', title: `Known at ${clock(T, T)}`, short: was, one: oneShort(T, was, then, short, until), sub: 'What the kiosk had found out by then.', lines: then, ask: 'How do you know what was known then?', how: how[0] },
            { key: 'after', title: 'What happened after', short, sub: `${end}${later ? ', and what came later about this sign off' : ''}.${since}`, lines: after.map((l) => ({ ...l, label: l.at === null ? l.label : clock(l.at, T) })), ask: 'How do you know what happened after?', how: how[1] }];
    }

    return { momentOf, notThis, canChange, thenLines, afterList, parts };
})();
// <Jun Kai end>
