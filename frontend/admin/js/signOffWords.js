// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The answer on top of the journey sheet (maintenanceSubmissions.js): one title, the worst thing that is true now, and at
// most one next action. What is true comes from the key and ok of the two lines about the leaf and the email, which the
// server works out (backend/features/trace/signOffNow.js). Their sentences are never read here.

const SO_LOOK = "Look at the wall screen. Its page may be closed, frozen, showing an earlier year, or opened at the admin server's address.";
const SO_SLOW_MS = 3000;
const soSearch = (why) => ({ label: 'Look on the Feedback page', to: 'feedback-data', why }), SO_TREE = { label: 'Open Tree Settings', to: 'tree-adjustment' };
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

// A second tap that belongs to this sign off got the thank you page: only that answer writes something about the email into
// a row whose first answer was an error. The row does not say more about it
const soSecondTry = (t) => (t.outcome === 'error' || t.outcome === 'save_unknown') && !!t.email_state && rfSaveState(t) === 'saved';

// t: the row of the sign off. leaf, email: the two lines, undefined while they are still being read. failed: they could not
// be read. now: the server's clock. wallFault: the open fault about the wall. noSignOffs: the last check found that visitors
// cannot sign off. systemAdmin: only this role can save the tree settings. Gives { title, act: { label, to, id, why } or null, todo: a sentence or '' }
function answerOf(t, { leaf, email = {}, failed, now, wallFault, noSignOffs, systemAdmin }) {
    const say = (title, act = null) => ({ title, act: typeof act === 'string' ? null : act, todo: typeof act === 'string' ? act : '' });
    const today = soDay(miMs(t.received_at)) === soDay(now), near = 'near ' + (today ? miClock : miStamp)(t.received_at); // a name alone can be another sign off
    const key = leaf ? leaf.key : { 'not-saved': 'not-saved', unknown: 'not-known' }[rfSaveState(t)] || '';
    if (key === 'not-saved' && t.outcome === 'daily_limit') return say('Not saved, because this email had already signed off ' + (today ? 'today' : 'that day'), soSearch('Look there for the sign off before this one, under the name of the visitor.'));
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
    const again = email.again ? { label: 'Send the email again', to: 'resend' } : null, lost = email.ok === false;
    if (leaf.ok === false) {
        const [text, act] = SO_AWAY[key] || ['its leaf is not on the tree'];
        const help = act === 'word' ? leaf.listed && { label: 'Open Feedback Reports', to: 'feedback-report', why: 'Its row ' + near + ' shows which word was found. Older rows are under "Show all".' }
            : act === 'wall' ? (wallFault ? { label: 'See how to fix the wall', to: 'fault', id: wallFault } : leaf.look && SO_LOOK) : act === SO_TREE && !systemAdmin ? 'Ask a system admin to change the tree settings.' : act;
        return say('Saved, but ' + text + (lost ? ', and the email failed' : ''), help || (lost ? again : null)); // a lost email is never hidden
    }
    // who has left can only be reached by email. One that went out told the visitor, so nobody has to do it any more
    const tell = 'Tell the visitor that the sign off is saved.', later = email.key === 'later', told = later || email.key === 'sent', why = 'So the visitor knows that the sign off is saved.', gone = t.outcome === 'client_gone' || t.outcome === 'saved_late';
    const sent = lost || email.key === 'queued', left = told ? null : again && (sent || gone) ? { ...again, ...(sent ? {} : { label: 'Send the email' }), why } : tell;
    const end = later ? ', and an email went out later' : told ? ', and the email went out' : lost ? ', and the email failed' : '', waited = t.committed_at ? miMs(t.committed_at) - miMs(t.received_at) : 0;
    if (t.outcome === 'saved_late') return say("Saved late, after the visitor's screen had left" + end, left);
    if (SO_FIRST[t.outcome] && !soSecondTry(t)) return say('Saved' + (t.outcome === 'client_gone' && waited >= SO_SLOW_MS ? ' after ' + rfDur(waited) : '') + ', but ' + SO_FIRST[t.outcome] + end, t.outcome === 'error' && again ? { ...again, label: 'Send the email', why } : left);
    const on = leaf.ok ? 'Saved and on the tree' : 'Saved', total = rfTotal(t);
    if (lost) return say(on + ', but the email failed', again);
    if (email.key === 'queued') return say(on + ', but the email may not have gone out', again);
    if (key === 'wall-soon' || key === 'landing') return say('Saved, and its leaf is on the way');
    if (email.key === 'on-its-way') return say(on + ', and the email is on its way');
    if (t.outcome === 'saved' && total >= SO_SLOW_MS) return say(on + ', but the answer took ' + rfDur(total));
    if (SO_END[key]) return say(SO_END[key], key === 'made-room' && (rfMs(t.wall2d_ms) ?? rfMs(t.wall3d_ms)) !== null ? 'Tell the visitor that the wall had loaded the leaf, and that newer ones took its place.' : null);
    if (key === 'last-year') return say('Saved, and its leaf is on the tree of ' + leaf.year);
    return say(email.ok ? (leaf.ok ? 'Saved, on the tree and emailed' : 'Saved and emailed') : on);
}

// Under the title of a sign off that took 3 s or more: the step that held most of that time, from the numbers of its own row. usual:
// the usual times that the page has read for it (rf.usual), and without them only that number is left out. It gives no reason
const SO_UNREAD = { line: 'How long it waited in line is not recorded.', gate: 'How long it waited at the save gate is not recorded.', save: 'How long the save took is not recorded.' };
function slowSay(t, usual) {
    const data = (usual && usual.state === 'ok' && usual.data) || {}, all = RF_STAGES.map(([key, field]) => ({ key, ms: rfMs(t[field]) }));
    const steps = all.filter((s) => s.ms !== null).sort((a, b) => b.ms - a.ms), total = steps.reduce((sum, s) => sum + s.ms, 0), top = steps[0];
    // who left has no reply. The first step without a time is where nobody saw the end
    const lost = all.find((s) => s.ms === null && s.key !== 'reply'), unread = lost ? [SO_UNREAD[lost.key]] : [];
    // the recorder waits a minute for the save of a visitor who has left (submissionTrace.js), so without its time it was slow too
    if (total < SO_SLOW_MS) return lost && t.outcome === 'client_gone' ? unread[0] : '';
    const NAMES = { line: 'the wait in line', gate: 'the save gate', reply: 'the reply', save: rfSaveState(t) === 'saved' ? 'the save' : t.outcome === 'daily_limit' ? 'the check of the daily limit' : 'the try to save' };
    const usually = ({ key, ms }) => { const j = rfJudged(key, t) && maintenanceTwinPlan.usual(ms, (data.steps || {})[key], Number.isFinite(data.min) ? data.min : 20); return j && Number.isFinite(j.median) ? ', usually ' + rfDur(j.median) : ''; };
    const took = (list) => list.filter((s) => s.ms >= 1000).map((s) => 'T' + NAMES[s.key].slice(1) + ' took ' + rfDur(s.ms) + usually(s) + '.');
    if (all.some((s) => s.ms === null)) return [...took(steps), ...unread].join(' ');
    if (top.ms * 2 <= total) {
        const parts = steps.filter((s) => s.ms >= 500).map((s) => NAMES[s.key] + ' ' + rfDur(s.ms));
        return 'No single step took most of the ' + rfDur(total) + ': ' + parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] + '.';
    }
    // waited_behind counts every form that had its turn, also one that failed or was refused
    const n = rfMs(t.waited_behind), before = top.key !== 'line' || n === null ? [] : [n === 0 ? 'No other save was ahead of it.' : n === 1 ? '1 other form had its turn in that time.' : n + ' other forms had their turn in that time.'];
    return [rfDur(top.ms) + ' of the ' + rfDur(total) + ' was ' + NAMES[top.key] + usually(top) + '.', ...before, ...took(steps.slice(1))].join(' ');
}
// <Jun Kai end>
