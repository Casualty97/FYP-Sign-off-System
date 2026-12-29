// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The answer on top of the journey sheet (maintenanceSubmissions.js): one title, the worst thing that is true now, and at
// most one next action at the top. What is true comes from the key and ok of the two lines about the leaf and the email, which the
// server works out (backend/features/trace/signOffNow.js). Their sentences are never read here.

const SO_LOOK = "Look at the wall screen. Its page may be closed, frozen, showing an earlier year, or opened at the admin server's address.";
const SO_SLOW_MS = 3000;
const soSearch = (why) => (/ Archived Feedback page /.test(why) ? { label: 'Look on the Archived Feedback page', to: 'archive', why } : { label: 'Look on the Feedback page', to: 'feedback-data', why }), SO_TREE = { label: 'Open Tree Settings', to: 'tree-adjustment' };
// something keeps the leaf away: how the title goes on after "Saved, but", and the page that helps. wall: somebody
// has to look at the wall. word: the page that shows the word, when it has a row of this sign off
const SO_AWAY = {
    flagged: ['it gets no leaf on the tree', 'word'],
    off: ['it gets no leaf on the tree'],
    'no-date': ['it gets no leaf on the tree'],
    bare: ['the tree shows no leaves now', SO_TREE],
    hidden: ['the wall shows no leaves now', SO_TREE],
    'no-tree': ['the layout of the wall has no tree'],
    'wall-missed': ['the wall has not loaded the leaf', 'wall'],
    'wall-behind': ['the wall has not loaded the leaf yet', 'wall'],
    'wall-away': ['the wall is not loading its leaves now', 'wall']
};
// the end that every leaf comes to. It is told last, so it never hides a lost email
const SO_END = {
    'made-room': 'Saved, and newer leaves have taken its place', 'room-soon': 'Saved, and newer leaves are about to take its place', archived: 'Saved, and archived without its leaf'
};
// what the first answer of the server was, when it was not "your feedback is saved"
const SO_FIRST = {
    client_gone: "the visitor's screen left first", error: 'the server answered with an error', save_unknown: 'the visitor was told that it is not known'
};
const soDay = (ms) => new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', dateStyle: 'short' }).format(ms);

// A second tap that belongs to this sign off got the thank you page, or read that it is saved already: only that answer writes something about the email into
// a row whose first answer was an error. The row does not say more about it
const soSecondTry = (t) => (t.outcome === 'error' || t.outcome === 'save_unknown') && !!t.email_state && rfSaveState(t) === 'saved';

// The name of the button that sends the email of a sign off, wherever it stands: the guide of a mail fault and the list of the emails that did not go out name it too.
// tried: when staff tried it, null when that could not be read, and undefined when nobody did
const soSendName = (email) => (['not-started', 'not-recorded'].includes(email.key) && email.tried === undefined ? 'Send the email' : 'Send the email again');

// t: the row of the sign off. leaf, email: the two lines, undefined while they are still being read. failed: they could not
// be read. now: the server's clock. wallFault: the open fault about the wall. noSignOffs: the last check found that visitors
// cannot sign off. systemAdmin: only this role can save the tree settings. Gives { title, act: { label, to, id, why } or null, todo: a sentence or '' }.
// leaf: what helps the leaf, in the same form or as a sentence, when the email takes the place at the top. It stands on the line of the leaf then
function answerOf(t, { leaf, email = {}, failed, now, wallFault, noSignOffs, systemAdmin }) {
    const say = (title, act = null) => ({ title, act: typeof act === 'string' ? null : act, todo: typeof act === 'string' ? act : '' });
    const today = soDay(miMs(t.received_at)) === soDay(now), near = 'near ' + (today ? miClock : miStamp)(t.received_at); // a name alone can be another sign off
    const key = leaf ? leaf.key : { 'not-saved': 'not-saved', unknown: 'not-known' }[rfSaveState(t)] || '';
    if (key === 'not-saved' && t.outcome === 'daily_limit') return say('Not saved, because this email had already signed off ' + (today ? 'today' : 'that day'), soSearch('Look there for the sign off before this one. It has the same email, and the name can be another one.'));
    if (key === 'not-saved') {
        return say(t.outcome === 'client_gone' ? "Not saved, and the visitor's screen left first" : 'Not saved, because the server hit an error',
            noSignOffs && today ? { label: 'See why visitors may not be able to sign off', to: 'band' } : 'Ask the visitor to sign off again, unless the name is on the Feedback page with a time ' + near + '.');
    }
    if (key === 'not-known') return say('It is not known whether this was saved', soSearch('If the name is listed there with a time ' + near + ', it was saved.'));
    if (!leaf) return say(failed ? 'Saved, but its leaf and its email could not be read' : 'Saved');
    if (key === 'deleted') return say('Saved, and deleted later by an admin');
    if (key === 'gone') return say('Saved, but the record is gone');
    // what is known to be wrong comes before what could not be read
    if (key === 'unread' && !email.again) return say('Saved, but where its leaf is could not be read');
    // email.next: what the server says to do before it is sent again (backend/features/email/mailWhy.js). After an address that was not taken, and when the
    // visitor can have the email already, that comes first, and the line of the email still has the link to send it
    const again = !email.again ? null : email.key === 'unsure' ? email.next || null : ['address', 'own'].includes(email.why) ? (systemAdmin ? { ...soSearch(email.next), id: t.feedback_id } : email.next)
        : { label: soSendName(email), to: 'resend', ...(email.next ? { why: email.next } : {}) }, lost = email.ok === false,
        // its try is over and nothing says that it went out, or nothing is recorded about the first one and the try of staff did not work
        unsure = ['unsure', 'queued'].includes(email.key) || !!(again && email.tried);
    if (leaf.ok === false) {
        const [text, act] = SO_AWAY[key] || ['its leaf is not on the tree'];
        const help = act === 'word' ? leaf.listed && { label: 'Open Feedback Reports', to: 'feedback-report', why: 'Its row ' + near + ' shows which word was found. Older rows are under "Show all".' }
            : act === 'wall' ? (wallFault ? { label: 'See how to fix the wall', to: 'fault', id: wallFault } : leaf.look && SO_LOOK) : act === SO_TREE && !systemAdmin ? 'Ask a system admin to change the tree settings.' : act;
        const first = lost || unsure ? again : null; // the visitor waits for the email, and the leaf comes by itself once the wall loads it. A lost email is never hidden
        return { ...say('Saved, but ' + text + (lost ? ', and the email failed' : unsure ? ', and the email may not have gone out' : ''), first || help), ...(first && help ? { leaf: help } : {}) };
    }
    // who has left can only be reached by email. One that went out told the visitor, so nobody has to do it any more
    const tell = 'Tell the visitor that the sign off is saved.', later = email.key === 'later', told = later || email.key === 'sent', why = 'So the visitor knows that the sign off is saved.', gone = t.outcome === 'client_gone' || t.outcome === 'saved_late';
    const sent = lost || unsure, left = told ? null : again && (sent || gone) ? (again.to === 'resend' ? { why, ...again } : again) : tell;
    const end = later ? ', and an email went out later' : told ? ', and the email went out' : lost ? ', and the email failed' : email.key === 'unsure' ? ', and the email may not have gone out' : '', waited = t.committed_at ? miMs(t.committed_at) - miMs(t.received_at) : 0;
    if (t.outcome === 'saved_late') return say("Saved late, after the visitor's screen had left" + end, left);
    if (SO_FIRST[t.outcome] && !soSecondTry(t)) return say('Saved' + (t.outcome === 'client_gone' && waited >= SO_SLOW_MS ? ' after ' + rfDur(waited) : '') + ', but ' + SO_FIRST[t.outcome] + end, t.outcome === 'error' && again && again.to === 'resend' ? { why, ...again } : left);
    const on = leaf.ok ? 'Saved and on the tree' : 'Saved', total = rfTotal(t);
    if (lost) return say(on + ', but the email failed', again);
    if (unsure) return say(on + ', but the email may not have gone out', again);
    if (key === 'wall-soon' || key === 'landing') return say('Saved, and its leaf is on the way');
    if (email.key === 'on-its-way') return say(on + ', and the email is on its way');
    if (t.outcome === 'saved' && total >= SO_SLOW_MS) return say(on + ', but the answer took ' + rfDur(total));
    if (SO_END[key]) return say(SO_END[key], key === 'made-room' && (rfMs(t.wall2d_ms) ?? rfMs(t.wall3d_ms)) !== null ? 'Tell the visitor that the wall had loaded the leaf, and that newer ones took its place.' : null);
    if (key === 'last-year') return say('Saved, and its leaf is on the tree of ' + leaf.year);
    return say(email.ok ? (leaf.ok ? 'Saved, on the tree and emailed' : 'Saved and emailed') : on);
}

// Under the title of a sign off that took 3 s or more: the step that held most of that time, from the numbers of its own row. usual:
// the usual times that the page has read for it (rf.usual), and without them only that number is left out. It gives no reason
const SO_UNREAD = { line: 'No turn in the line of saves is recorded.', gate: 'How long it waited at the save gate is not recorded.', save: 'How long the save took is not recorded.' };
function slowSay(t, usual) {
    const data = (usual && usual.state === 'ok' && usual.data) || {}, all = RF_STAGES.map(([key, field]) => ({ key, ms: rfMs(t[field]) }));
    const steps = all.filter((s) => s.ms !== null).sort((a, b) => b.ms - a.ms), total = steps.reduce((sum, s) => sum + s.ms, 0), top = steps[0];
    // who left has no reply. The first step without a time is where the record ends. A form that failed before the line has no turn either
    const lost = all.find((s) => s.ms === null && s.key !== 'reply'), unread = lost ? [SO_UNREAD[lost.key]] : [];
    // a save has no time only when the recorder gave up on it after a minute (submissionTrace.js), so that one was slow too
    if (total < SO_SLOW_MS) return lost && lost.key === 'save' ? unread[0] : '';
    const NAMES = { line: 'the wait in line', gate: 'the save gate', reply: 'the reply', save: rfSaveState(t) === 'saved' ? 'the save' : t.outcome === 'daily_limit' ? 'the check of the daily limit' : 'the try to save' };
    const usually = ({ key, ms }) => { const j = rfJudged(key, t) && maintenanceTwinPlan.usual(ms, (data.steps || {})[key], Number.isFinite(data.min) ? data.min : 20); return j && Number.isFinite(j.median) ? ', usually ' + rfDur(j.median) : ''; };
    const took = (list) => list.filter((s) => s.ms >= 1000).map((s) => 'T' + NAMES[s.key].slice(1) + ' took ' + rfDur(s.ms) + usually(s) + '.');
    if (all.some((s) => s.ms === null)) return [...took(steps), ...unread].join(' ');
    if (top.ms * 2 <= total) {
        const parts = steps.filter((s) => s.ms >= 500).map((s) => NAMES[s.key] + ' ' + rfDur(s.ms));
        return 'No single step took most of the ' + rfDur(total) + ': ' + parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] + '.';
    }
    // waited_behind counts every form that had its turn, also one that failed or was refused
    const n = rfMs(t.waited_behind), before = top.key !== 'line' || n === null ? [] : [n === 0 ? 'No other save was ahead of it.' : n === 1 ? '1 other form had its turn in that time.' : n.toLocaleString('en-SG') + ' other forms had their turn in that time.'];
    // when it was nearly all of it, the two figures are the same
    const share = rfDur(top.ms) === rfDur(total) ? took([top])[0] : rfDur(top.ms) + ' of the ' + rfDur(total) + ' was ' + NAMES[top.key] + usually(top) + '.';
    return [share, ...before, ...took(steps.slice(1))].join(' ');
}

// ---- "Find a sign off" (maintenanceFind.js) ----

const soFormat = (options) => { const format = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore', ...options }); return (ms) => format.format(ms); };
const soDate = soFormat({ day: 'numeric', month: 'short' });
const soTime = soFormat({ hour: 'numeric', minute: '2-digit', hour12: true });
const soSeconds = soFormat({ hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
// a time of the day that is looked at (ref) needs no date
const soDateOf = (ms, ref) => (soDay(ms) === soDay(ref) ? '' : soDate(ms));
const soWhen = (ms, ref) => (soDateOf(ms, ref) ? soDateOf(ms, ref) + ', ' : '') + soTime(ms);

// the two fields of the search, in Singapore time wherever the browser is, and the moment they name (null while one is empty)
function soFields(ms) { const [day, time] = new Date(ms + 8 * 3600000).toISOString().split('T'); return { day, time: time.slice(0, 5) }; }
function soMoment(day, time) { return miMs(day + 'T' + time + ':00+08:00'); }

// One row of the list: how it ended in the words of the card, what is missing, and how long it took. Amber when somebody should
// look at it, also when it is saved. found: the answer it came with. For email_try_ms from its save on its email can be on its way
function soRow(t, ref, found) {
    const o = rfOutcome(t), total = rfTotal(t), at = miMs(t.received_at), wall = rfMs(t.wall2d_ms) !== null || rfMs(t.wall3d_ms) !== null;
    const lost = !t.emailed_at && (t.email_state === 'failed' || (t.email_state === 'queued' && miMs(found.at) - miMs(t.committed_at) >= found.email_try_ms));
    const failed = t.emailed_at === undefined ? 'the first email failed' : 'email failed'; // whether a later one went out was not read
    const mail = t.emailed_at ? (t.email_state === 'failed' ? 'emailed later' : 'emailed') : { sent: 'emailed', failed, none: 'no email was due', queued: 'email not confirmed' }[t.email_state] || 'nothing recorded about the email';
    return {
        kind: o.kind === 'ok' && (lost || total >= SO_SLOW_MS) ? 'person' : o.kind, day: soDateOf(at, ref), time: soSeconds(at),
        title: t.outcome === 'saved' ? 'Saved' : o.short, missing: o.saved ? (wall ? 'Loaded by the wall, ' : 'No wall load recorded, ') + mail : '', took: total === null ? '' : rfDur(total)
    };
}

// One row of the list "Visitors still without their email" (emailsLeft.js on the server): why it did not go out, and what staff tried
function leftRow(t, ref) {
    const { do: todo, text, tried, lost } = t.left, at = miMs(t.received_at);
    if (t.emailed_at) return { kind: 'ok', day: soDateOf(at, ref), time: soSeconds(at), title: 'An email went out', missing: '', took: '' }; // it was sent just now, and the list is not read again yet
    return { kind: 'person', day: soDateOf(at, ref), time: soSeconds(at), title: todo === 'ask' ? 'The email may not have gone out' : 'The email did not go out', missing: text + (tried ? ' Staff ' + (lost ? 'sent it ' : 'tried to send it ') + (soDateOf(tried, ref) ? 'on ' : 'at ') + soWhen(tried, ref) + (lost ? ', but the answer was lost.' : ', but nothing confirmed that it went out.') : ''), took: '' };
}
// what to do with the rows, above them. stop: why none can go out now
const leftSay = ({ stop, count, ask }) => [
    stop ? 'None of them can go out now. ' + stop + '.' : 'Open one and press "Send the email again" there. The kiosk does not send them again by itself.',
    ask ? (ask === count ? 'Ask these visitors first whether the email arrived. Else it can arrive twice.' : 'Where it says "may not have gone out", ask the visitor first. Else the email can arrive twice.') : ''
].filter(Boolean);

// A stretch in which a form can have left no record (holesOf in backend/features/trace/findSignOffs.js)
const SO_HOLE = {
    database: 'the database was away, so a form sent then may have left no record.', // most are written down once it is back (rowFor in traceStore.js)
    restart: 'the kiosk was starting again, and the tablets could not reach it. A form sent from a tablet then did not arrive.',
    update: 'an update ran and was put back. The kiosk was stopped for a part of it, and a form sent while it was stopped did not arrive.',
    nothing: 'nothing was recorded. The kiosk may have been off or without its database, or its clock was changed. So a form sent then may have left no record.'
};
// told: the reason stands above the list already (soFold), so it is not said again
function holeText(hole, ref, told) {
    const from = soWhen(hole.from, ref), to = soWhen(hole.to, ref);
    return (from === to ? 'Around ' + from : from + ' to ' + to) + ': ' + (told && hole.why === 'nothing' ? 'nothing was recorded.' : SO_HOLE[hole.why]);
}

// More than SO_FEW stretches of which only the missing checks are known: one sentence for all of them, and only the longest one stays
// in the list, and the one that was asked about: at is in it, or it is the nearest one within 15 minutes. Gives [the sentence or '',
// the stretches of the list]
const SO_FEW = 3;
function soFold(holes, ref, at) {
    const bare = holes.filter((h) => h.why === 'nothing'), long = Math.max(...bare.map((h) => h.to - h.from)), most = bare.find((h) => h.to - h.from === long);
    const off = (h) => Math.max(h.from - at, at - h.to), here = bare.find((h) => off(h) <= 15 * 60000 && bare.every((o) => off(h) <= off(o)));
    if (bare.length <= SO_FEW) return ['', holes];
    return [bare.length + ' stretches between ' + soWhen(Math.min(...bare.map((h) => h.from)), ref) + ' and ' + soWhen(Math.max(...bare.map((h) => h.to)), ref) + ' have no record, the longest of '
        + (long < 90 * 60000 ? Math.ceil(long / 60000) + ' min.' : Math.ceil(long / 3600000) + ' h.') + SO_HOLE.nothing.slice(SO_HOLE.nothing.indexOf('.') + 1), holes.filter((h) => h.why !== 'nothing' || h === most || h === here)];
}

// what is not known about the stretches without a record
const soRecording = (recording) => (!recording ? 'Whether the kiosk was recording at that time could not be read just now.' : recording.known ? '' : 'Whether the kiosk was recording at that time is not known.');

const SO_OFF = 'The steps of new sign offs are not written down now, because that is switched off on the server. The feedback itself is still saved.';
// The row of a sign off is written when it is over, up to a minute after the screen of the visitor left
const SO_AGAIN = 'search again'; // a button in the sheet
const soSaving = ({ at, to, off }) => (!off && miMs(at) - to < 120000 ? 'A sign off is listed once it is saved. If the visitor has only just signed off, ' + SO_AGAIN + ' in a minute.' : '');
// The answer when no sign off is recorded between from and to, from the answer of the server (GET /api/admin/twin/find). It
// tells what is recorded about that time, says what could not be read, and never that nobody came. moment: the time that was
// asked for, or the end of a stretch
function noneText({ at, kept_days: days, from, to, before, after, recording, around, off }, moment = to) {
    const now = miMs(at), oldest = now - days * MI_DAY, near = [before, after].filter((ms) => typeof ms === 'number').map((ms) => (soDateOf(ms, from) ? 'on ' : 'at ') + soWhen(ms, from));
    const nearest = near.length === 2 ? ['The nearest ones came ' + near.join(' and ') + '.'] : near.length ? ['The nearest one came ' + near[0] + '.'] : before === null ? ['None is recorded in the last ' + days + ' days.'] : [];
    // older ones are only deleted every few hours, so the nearest one can be older than that too
    const kept = from < oldest ? ['The steps of a sign off are kept for ' + days + ' days, so one from then may be deleted already.'] : [];
    if (moment < oldest) return { title: 'This time is more than ' + days + ' days ago', lines: [...kept, ...nearest], todo: null };
    const holes = recording ? recording.holes.filter((h) => h.from < to && h.to > from) : [], { closed, tablets } = around || {}, one = tablets && tablets.of === 1;
    return {
        title: 'No sign off is recorded between ' + soWhen(from, now) + ' and ' + soWhen(to, from),
        // the feedback can be saved without a journey: its row is written after it, into the same database
        todo: closed === true ? null : 'Look for the name on the Feedback page first. If it is not there, ask the visitor to sign off again.',
        lines: [
            soSaving({ at, to, off }), ...kept, ...nearest, ...holes.map((h) => holeText(h, from)),
            soRecording(recording),
            !around ? 'Whether the kiosk was open then could not be read just now.' : closed === null ? 'Whether the kiosk was open then is not recorded.'
                : closed ? 'The kiosk was closed ' + (closed === 'part' ? 'for a part of' : 'at') + ' that time.' : '',
            closed !== true && tablets && tablets.online === 0 && (tablets.named ? (one ? 'The named tablet was not' : 'None of the ' + tablets.of + ' named tablets was') + ' online'
                : (one ? 'The only known device did not have' : 'None of the ' + tablets.of + ' known devices had') + ' the feedback page open') + ' at the checks in that time.',
            off && SO_OFF,
            !holes.length && 'A form leaves no record when it was never sent or did not reach the kiosk. It also leaves none when its photo could not be saved, when the kiosk refused it, or when writing down its steps was off.'
        ].filter(Boolean)
    };
}
// <Jun Kai end>
