// <Jun Kai start> What the Maintenance page and the header dot say about the visitor path check. No page parts in
// here, only words and states worked out from the status route, so the unit tests can try every case
// (tests/unit/maintenanceVerdict.test.js). The colour comes from the last run and the tablets: green only when the run is
// fresh and passed, never from the number of faults, so a failed step with the alarms off still shows red.
const maintenanceVerdict = (() => {
    const KIOSK_DOWN = 'The kiosk server does not answer.';
    // the server answers after a fix, but the wall does not load (opts.kiosk.head 'wall')
    const KIOSK_WALL = 'The wall page does not load from the kiosk server.';
    // the newest check found the kiosk server working again, and its incident is still open in case the fault comes back
    const KIOSK_BACK = { sub: 'The newest check found it working. Its incident closes when it stays that way.', pill: 'Checks passed', fixing: true, head: 'back' };
    const STEP = {
        start: { n: 1, label: 'Start screen', chip: 'Start screen', down: 'No answer', look: 'Certificate failed', fault: 'The start screen does not open.', warn: 'The certificate of the start screen failed the check.' },
        db: { n: 2, label: 'Database', chip: 'Saves', down: 'No answer', look: 'Table missing', fault: 'The database does not answer.', warn: 'The database check cannot run: a table is missing.' },
        questions: { n: 3, label: 'Questions', chip: 'Questions', down: 'Not loading', look: 'No questions', fault: 'The feedback questions do not load.', warn: 'The feedback form has no questions to show.' },
        save: { n: 4, label: 'Saving a sign off', chip: 'Sign off', down: 'Not saving', look: 'Needs a look', fault: 'A test sign off could not be saved.', warn: 'The save check needs a look.' },
        mail: { n: 5, label: 'Mail', chip: 'Mail', look: 'Not ready', fault: 'The mail check failed.', warn: 'The mail check failed.' }
    };
    // what failed about the mail, by the words of the check (health/checks.js): only a refused sign in is about the login
    const MAIL_FAULTS = [
        [/log in/i, 'Login fails', 'the mail login fails'],
        [/reach/i, 'Not reached', 'the mail server cannot be reached'],
        [/later/i, 'Try later', 'the mail server asks to try again later'],
        [/certificate/i, 'Not trusted', 'the certificate of the mail server was not accepted'],
        [/account is gone/i, 'Account gone', 'the saved mail account is gone'], // the account itself (backend/features/email/state.js)
        [/cannot be read/i, 'Not readable', 'the saved mail account cannot be read'],
        [/not complete/i, 'Not complete', 'the saved mail account is not complete'],
        [/were not sent/i, 'Not sent', 'none of the newest 3 visitor emails went out']
    ];
    function mailFault(step) {
        const [, look, text] = MAIL_FAULTS.find(([word]) => word.test(String(step.summary || ''))) || [null, STEP.mail.look, 'the mail check failed'];
        return { look, text };
    }
    // The database answered this check, and a moment ago it did not (runner.js). That is no missing table: sign offs are lost each
    // time it is away, so it stands before every other step that needs a look. A saved run only has the words
    const goes = (step) => !!step && /comes and goes/.test(String(step.summary || ''));
    // the short word for a step that needs a look
    const lookOf = (step) => (step.key === 'mail' ? mailFault(step).look : goes(step) ? 'Comes and goes' : (STEP[step.key] || {}).look || 'Needs a look');
    // A mail step without an answer: nobody set an account up, or nothing was checked. A saved run only has the words
    const unsaid = (step) => (/^Mail is not set up/.test(String(step.summary || '')) ? 'Not set up' : 'Not checked');
    // The sentence at the top answers one question first: can visitors sign off now? MAY_NOT when a step that a sign off needs
    // failed in the check. Never "cannot": the check is one try, made by the server itself, not by a visitor.
    // NOT_KNOWN when no check shows it
    const MAY_NOT = 'Visitors may not be able to sign off', NOT_KNOWN = 'It is not known if visitors can sign off';
    const PASSED = 'The sign off checks passed', CAN = 'Visitors can sign off';
    const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);
    const ABOUT = {
        start: 'The kiosk asks the admin server for the start screen, the same page visitors see on the tablets.',
        db: 'The kiosk saves a test record, reads it back and deletes it again. No visitor feedback is touched.',
        questions: 'The kiosk loads the questions of the feedback form, the way a tablet does. They come from the database.',
        save: 'The kiosk saves a test sign off through the same code a tablet uses, then undoes it before it is kept, and writes a small test file into the two photo folders. No visitor feedback is touched and no email is sent. A pass counts for an hour, or until a sign off of a visitor is not saved, and Check now always saves again.',
        mail: 'Sends visitors their email after feedback. This step reads what the System Health mail check saw when it last signed in. Not timed, because the email goes out after the visitor leaves.'
    };
    // the box on the map that each step tries, from the one table of parts and steps (maintenanceDependencies.js,
    // loaded before this file). The start screen comes from the admin server (port 3000), so step 1 is about that box;
    // the kiosk server (port 3003) only feeds the walls and has its own System Health check
    const PART = Object.fromEntries(maintenanceDependencies.STEPS.map((s) => [s.key, s.blames]));
    const stepsFor = maintenanceDependencies.stepsFor;
    const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const msText = (v) => (v < 1000 ? Math.round(v) + ' ms' : (v / 1000).toFixed(2) + ' s');
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
    // today only the time, another day with its weekday in front, and with its date once the weekday alone could be another week
    const when = (ms, now) => {
        const day = (at) => new Date(at).setHours(0, 0, 0, 0), days = Math.abs(Math.round((day(ms) - day(now)) / 86400000));
        return (days ? new Date(ms).toLocaleDateString('en-SG', { weekday: 'short', ...(days > 6 ? { day: 'numeric', month: 'short' } : {}), ...(days > 300 ? { year: 'numeric' } : {}) }) + ' ' : '') + clock(ms);
    };
    function ago(ms, now) {
        const mins = Math.round(Math.max(0, now - ms) / 60000);
        if (mins < 1) return 'just now';
        if (mins < 60) return mins + ' min ago';
        return 'at ' + when(ms, now);
    }
    const list = (a) => (a.length < 2 ? String(a[0]) : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
    const stepsOf = (o) => (o && o.lastRun && Array.isArray(o.lastRun.steps) ? o.lastRun.steps : []);
    const stepOf = (o, key) => stepsOf(o).find((x) => x && x.key === key) || null;
    // whether the kiosk is open now comes with the answer (readiness); a saved run of the playback only has its own first step
    const openFrom = (o, s) => (o.readiness && typeof o.readiness.open === 'boolean' ? o.readiness : s.detail || {});
    const closedNow = (o) => { const s = stepOf(o, 'start'); return !!(s && s.state === 'ok' && openFrom(o, s).open === false); };
    const opensAt = (o) => { const s = stepOf(o, 'start'), t = s ? toMs(openFrom(o, s).opensAt) : NaN; return Number.isFinite(t) ? t : null; };
    const byAdmin = (o) => { const s = stepOf(o, 'start'); return !!(s && openFrom(o, s).byAdmin); };
    const closer = (o) => (byAdmin(o) ? 'an admin' : 'Operating Hours');
    const closedText = (o) => 'The kiosk is closed by ' + closer(o) + '.';
    // Operating Hours close the kiosk, no policy opens it again, and nobody said that this is meant (readiness.js noOpening): a
    // fault, and not normal off hours. A start screen that only needs a look (the certificate of the server) does not hide it
    const NO_OPENING = 'The kiosk is closed, and no policy opens it again.';
    const noOpening = (o) => { const s = stepOf(o, 'start'); return !!s && ['ok', 'warn'].includes(s.state) && openFrom(o, s).noOpening === true; };
    // the step the verdict is about: the first that failed, else a database that comes and goes, else the first that needs a look
    const worstStep = (o) => stepsOf(o).find((x) => x.state === 'down') || stepsOf(o).find(goes) || stepsOf(o).find((x) => x.state === 'warn') || null;

    // the mail login and the test table are not needed for a sign off, so the other steps still say whether it works. '' when not
    const works = (o, step) => (o.state === 'warn' && step && ['mail', 'db'].includes(step.key) && !goes(step) && ['start', 'questions', 'save'].every((key) => (stepOf(o, key) || {}).state === 'ok') ? able(readinessOf(o)) : '');
    // the sign off itself was saved, and the photo folders took no file (saveCheck.js)
    const noPhoto = (step) => step.key === 'save' && step.state === 'warn' && !!(step.detail && step.detail.photo);
    const PHOTOS_FAIL = 'Photos fail';
    // the sentence about the step that failed or needs a look. A kiosk that is closed now has no visitors to stop yet
    function stepText(o, step) {
        const info = step && STEP[step.key], r = readinessOf(o), later = r.open === false ? ' when the kiosk opens' : '';
        if (o.state === 'down') return MAY_NOT + later + ': ' + (info ? lower(step.state === 'down' ? info.fault : info.warn) : 'the last check found a fault.');
        if (!info) return NOT_KNOWN + ': the last check found something to look at.';
        if (step.key === 'questions') return MAY_NOT + later + ': ' + lower(info.warn);
        if (goes(step)) return MAY_NOT + later + ': the database comes and goes.';
        if (noPhoto(step)) return 'Visitors with a photo may not be able to sign off' + later + ': the photo cannot be saved.' + (signOffs(o, Date.now()).text ? '' : ' Without one it works.');
        if (works(o, step)) return works(o, step) + (step.key === 'mail' ? ', but emails may not be sent: ' + mailFault(step).text + '.' : ', but the database check cannot run: a table is missing.');
        return NOT_KNOWN + ': ' + (['mail', 'db'].includes(step.key) ? 'some checks gave no answer, and ' : '') + (step.key === 'mail' ? mailFault(step).text + '.' : lower(info.warn));
    }
    // "can" needs a tablet that reports, an open kiosk, and a newest real sign off that was saved, or none on record yet (readiness.js,
    // level ready). The checks alone only show that they passed
    const able = (r) => (r.open === true && r.tablets && r.tablets.online && r.saves && ['saved', 'none'].includes(r.saves.state) ? CAN : PASSED);
    // The newest sign offs of real visitors in words. The server works out the one answer (readiness.saves, realSaves.js), and every
    // place that speaks of them asks here: the band, the header button, the Dashboard, the cards of the steps and of the faults,
    // and the Database box. The answer does not depend on the last check.
    //   text   the sentence, '' when the newest one was saved, when there is none on record, or when the answer has none of it
    //   short, card   the same for the header button and for the card of the Sign off step
    //   n      how many were not saved. A visitor who tapped again and again is one of them (tries: the taps). visitors: these are n
    //          different visitors for certain. warns: 3 or more, and the kiosk is not closed. end: what ends that warning
    //   head, came   the same as the headline and the first sentence under it
    //   link   'signoffs' while the list of sign offs still holds the last of them: it goes back 7 days (maintenanceSubmissions.js)
    const UNREAD = {
        read: 'The newest sign offs could not be read.', waiting: 'It is not on record yet if the newest sign off was saved.',
        clock: 'The clock of the server PC was set back, so the newest sign offs are not known.', old: 'No sign off was saved in the last 30 days.'
    };
    // how n sign offs without a save are told. unknown: some of them can have been saved
    const notSaved = (n, unknown, visitors) => (unknown ? (n > 1 ? 'have' : 'has') + ' no save on record' : visitors ? 'could not sign off' : (n > 1 ? 'were' : 'was') + ' not saved');
    const whatOf = (s) => (s.visitors ? 'visitors' : 'sign offs');
    function signOffs(o, now) {
        const s = (o && o.readiness && o.readiness.saves) || {}, out = { text: '', short: '', card: '', n: 0, warns: false, head: '', came: '', end: '', read: '', link: undefined };
        if (s.state === 'off') return { ...out, text: 'The server keeps no record of sign offs.', short: 'Sign offs not recorded', card: 'Not recorded' };
        if (s.state === 'unread') return { ...out, text: UNREAD[s.why] || UNREAD.read, short: 'Sign offs not known', card: 'Newest not known' };
        if (s.state !== 'unsaved') return out;
        const last = when(toMs(s.last), now), many = s.n > 1, more = s.tries > s.n, the = 'The newest ' + (many ? s.n + ' ' + whatOf(s) : 'sign off'), not = ' ' + notSaved(s.n, s.unknown, s.visitors) + (more && !many ? ' in ' + s.tries + ' tries' : '');
        // the newest read gave nothing, so an earlier one is told
        const read = s.readAt ? 'This was last read at ' + when(toMs(s.readAt), now) + '.' : '';
        return { text: (many || more ? the + not + ', the last ' + (more && many ? 'try' : 'one') + ' at ' + last : the + ' at ' + last + not) + '.' + (read && ' ' + read), short: s.unknown ? 'No save on record' : 'Newest ' + (many ? s.n + ' ' + whatOf(s) : 'sign off') + ' not saved',
            card: (many ? s.n : 'Newest') + (s.unknown ? ' not on record' : ' not saved'), n: s.n, warns: s.warns === true, head: the + not + '.', came: (more ? 'The last try' : many ? 'The last one' : 'It') + ' was at ' + last + '.' + (read && ' ' + read), end: s.warns === true ? 'Sign off once on a tablet: a saved one ends this warning.' : '', read, link: now - toMs(s.last) < 7 * 86400000 ? 'signoffs' : undefined };
    }

    function checkedPart(o, now) {
        const at = toMs(o.lastRun.at), next = toMs(o.nextRunAt);
        return 'Checked ' + ago(at, now) + (Number.isFinite(next) && next > now ? ', next check in ' + (next - now < 60000 ? 'under a minute' : plural(Math.round((next - now) / 60000), 'minute')) : '') + '.';
    }
    // The server decides what may be claimed (readiness.js), and only the words are made here. An answer that does not
    // belong to the run on the page claims nothing
    const SUBJECT = { start: 'the start screen', db: 'the database', questions: 'the questions', save: 'saving a sign off', mail: 'email' };
    const OLD_ANSWER_MS = 3 * 60000; // the header button asks every 20 seconds, the page more often
    const readinessOf = (o) => (o.readiness && o.readiness.runAt === (o.lastRun ? o.lastRun.at : null) ? o.readiness : {});
    function claim(o, now) {
        const r = readinessOf(o), tab = r.tablets || {}, last = toMs(tab.lastAt), missing = r.noAnswer || [];
        const tablets = tab.state === 'online' ? (tab.online ? (tab.online === 1 ? '1 tablet is online.' : tab.online + ' tablets are online.') : 'A tablet last reported at ' + when(last, now) + '.')
            : tab.state === 'other' ? 'Only a device without a name is reporting.' : tab.state === 'stopped' ? 'The last one reported at ' + when(last, now) + '.' : ['none-today', 'never'].includes(tab.state) ? 'No tablet has reported today.' : '';
        // amber only while Operating Hours say that a tablet should be on. Without them every evening would be a warning
        const tone = tab.gone && tab.expected ? 'warn' : 'off';
        const mail = missing.find((m) => m.step === 'mail'), email = !mail ? '' : mail.why === 'not-set-up' ? 'Mail is not set up.' : 'Email could not be checked.';
        const quietAlarms = !!o.alarms && o.alarms !== 'on';
        const real = signOffs(o, now);
        // the band shows two lines, so the time comes last and gets shorter the more there is to say. The map has it too ("Last checked")
        const say = (v, ...parts) => {
            const said = [...parts, quietAlarms ? 'Fault alarms are off.' : ''].filter(Boolean), much = said.length + (real.text ? 1 : 0);
            const time = v.s !== 'ok' || much > 2 ? '' : much > 1 ? 'Checked ' + ago(toMs(o.lastRun.at), now) + '.' : checkedPart(o, now);
            // gaps: what is still worth saying when another fact takes the line under the sentence
            return Object.assign({ level: r.level, icon: 'check', gaps: [tab.online ? '' : tablets.replace('last one', 'last tablet'), email, quietAlarms ? 'Fault alarms are off.' : ''].filter(Boolean) }, v, { sub: [...said, time].filter(Boolean).join(' ') });
        };
        if (r.level === 'ready') return say({ s: 'ok', pill: 'Ready', text: CAN + '.', dot: 'Visitors can sign off' }, tablets, email);
        if (r.level === 'passed') return say({ s: 'ok', pill: 'Checks passed', text: PASSED + '.', dot: 'Checks passed' }, tablets, email);
        if (r.level === 'quiet') return say({ s: tone, mayNot: tone === 'warn', pill: tone === 'warn' ? 'Needs a look' : 'No tablet', icon: tone === 'warn' ? 'alert' : 'clock', text: (tone === 'warn' ? MAY_NOT + ': ' : PASSED + ', but ') + 'no tablet is reporting.', dot: 'No tablet is reporting', link: 'tablets' },
            tab.state === 'stopped' ? tablets : 'None has reported today.',
            tone !== 'warn' ? email : quietAlarms ? email || 'The server checks passed.' : email ? email.slice(0, -1) + ', the rest passed.' : 'The checks on the server passed.');
        if (r.level === 'not-saving') {
            const [first, last] = [r.saves.first, r.saves.last].map((t) => when(toMs(t), now));
            // a step that needs a look can be the reason, so the button leads there. Email and the test table are not needed for a sign off
            const step = ['start', 'questions', 'save'].map((key) => stepOf(o, key)).find((x) => x && x.state === 'warn');
            return say({ s: 'warn', mayNot: true, warns: true, pill: 'Needs a look', icon: 'alert', text: MAY_NOT + ': ' + lower(real.head), dot: real.short, link: real.link, step: step && step.key, read: real.read },
                step ? (noPhoto(step) ? 'The check could not save a photo.' : STEP[step.key].warn) : '',
                'They came ' + (first === last ? 'at ' + last : 'from ' + first + ' to ' + last) + '.', real.read, real.end);
        }
        if (r.level === 'incomplete') {
            const names = list(missing.filter((m) => m.why !== 'not-set-up').map((m) => SUBJECT[m.step]));
            return say({ s: tone, pill: 'No answer', icon: 'alert', text: NOT_KNOWN + ': some checks gave no answer.', dot: 'Some checks gave no answer', link: tab.gone ? 'tablets' : undefined },
                names[0].toUpperCase() + names.slice(1) + ' could not be checked.', tab.gone ? 'No tablet is reporting.' : tablets, mail && mail.why === 'not-set-up' ? email : '');
        }
        if (r.clockBack) return { s: 'off', pill: 'Not checked', icon: 'clock', text: NOT_KNOWN + ': the clock of the server PC was set back.', sub: 'So it is not clear how old the last check is. Press Check now to check again.', dot: 'Not checked lately' };
        return { s: 'off', pill: 'Not checked', icon: 'clock', text: NOT_KNOWN + ': the last check gave no clear result.', sub: 'Press Check now to check again.', dot: 'Not checked' };
    }
    // whether the failed step opens an incident. A certificate warning never does; the database and the mail login can already
    // be an incident of the System Health checks, so nothing is promised for them
    function alarmPart(o, step) {
        if (step.key === 'mail') return '';
        if (['start', 'save'].includes(step.key) && step.state === 'warn' && !noPhoto(step)) return 'This does not open an incident.';
        if (o.alarms === 'detection-off') return 'Anomaly detection is off, so no incident opens.';
        if (o.alarms === 'detector-off') return 'The Visitor path check alarm is off, so no incident opens.';
        const fault = (o.faults || []).find((f) => f && f.step === step.key);
        if (fault && fault.quiet) return 'It was marked as a false alarm, so no incident opens while it keeps failing.';
        if (fault) return Number.isFinite(fault.runs) ? 'Confirmed after ' + plural(fault.runs, 'failed check') + '.' : 'Confirmed.';
        return step.key === 'db' ? '' : 'Not confirmed yet.';
    }

    // s: ok, warn, fault, fixing (a fault whose fix runs), meant (closed by the hours or by an admin), off (not known), or checking on top
    // of ok, meant and off. opts.readAt: when the page got this answer, by its own clock
    function verdict(o, opts) {
        const now = (opts && opts.now) || Date.now(), readAt = opts && opts.readAt;
        const old = Number.isFinite(readAt) && Math.abs(now - readAt) > OLD_ANSWER_MS;
        let v;
        if (!o || (opts && opts.failed)) {
            v = { s: 'off', pill: 'No answer', icon: 'alert', text: NOT_KNOWN + ': the server did not answer.', sub: (opts && opts.failedText) || 'The page tries again in a minute.', dot: 'Cannot reach the server' };
        } else if (old) {
            v = { s: 'off', pill: 'Old answer', icon: 'clock', text: NOT_KNOWN + ' now: the last answer of the server is from ' + when(readAt, now) + '.', sub: 'The page asks again now.', dot: 'No new answer' };
        } else if (readinessOf(o).level === 'not-saving') {
            v = claim(o, now);
        } else if (o.state === 'unknown' || !o.lastRun) {
            const run = o.lastRun;
            if (/not running/i.test(o.note || '')) v = { text: NOT_KNOWN + ': the visitor path check is not running.', sub: run ? 'Last check at ' + when(toMs(run.at), now) + '.' : 'It starts about a minute after the server starts.', dot: 'Not checked yet' };
            else if (!run) v = { text: NOT_KNOWN + ' yet: the first check has not run.', sub: 'Press Check now to run it.', dot: 'Not checked yet' };
            else v = { text: NOT_KNOWN + ' now: the last check ran at ' + when(toMs(run.at), now) + '.', sub: 'That check ' + ({ down: 'found a fault', warn: 'needed a look' }[run.state] || 'passed') + '. Press Check now to check again.', dot: 'Not checked lately' };
            Object.assign(v, { s: 'off', pill: 'Not checked', icon: 'clock' });
        } else if (o.state !== 'down' && noOpening(o) && !goes(stepOf(o, 'db'))) {
            // nobody can sign off until somebody changes the hours, so this comes before a mail account that does not work, but not
            // before a database that is down or comes and goes
            const step = worstStep(o);
            v = { s: 'warn', shut: true, alone: true, pill: 'Closed', icon: 'alert', text: NO_OPENING, dot: 'Needs a look: kiosk closed',
                sub: 'Visitors see the closed screen until Operating Hours changes. ' + (o.state === 'warn' ? (step && step.key === 'start' ? STEP.start.warn : stepText(o, step)) + ' ' : '') + checkedPart(o, now) };
        } else if (o.state === 'down' || o.state === 'warn') {
            const step = worstStep(o), info = step && STEP[step.key], down = o.state === 'down';
            const text = stepText(o, step);
            v = { s: down ? 'fault' : 'warn', step: info ? step.key : undefined, mayNot: text.startsWith(MAY_NOT), works: works(o, step), pill: down ? 'Fault found' : 'Needs a look', icon: 'alert', text, sub: [step ? alarmPart(o, step) : '', checkedPart(o, now)].filter(Boolean).join(' '), dot: (down ? 'Fault: ' : 'Needs a look: ') + (info ? info.label : 'visitor path') };
        } else if (closedNow(o)) {
            // a sentence about the sign offs stands in front of this line, so it gets shorter then
            const at = opensAt(o), also = !!signOffs(o, now).text, checked = checkedPart(o, now), SEE = 'Visitors see the closed screen', how = opts && opts.mayOpen === false ? 'A System Admin can open it on Operating Hours.' : 'Start kiosk on Operating Hours opens it.';
            v = { s: 'meant', byAdmin: byAdmin(o), pill: 'Closed', icon: 'clock', text: closedText(o), dot: 'Closed', checked,
                sub: byAdmin(o) ? (also ? how : SEE + '. ' + how + ' Checked ' + ago(toMs(o.lastRun.at), now) + '.') : SEE + (at ? ' until ' + when(at, now) : '') + '.' + (also ? '' : ' ' + checked) };
        } else {
            v = claim(o, now);
        }
        // a page that could not reach the server does not know how it is now
        const reached = !!o && !old && !(opts && opts.failed);
        // What is known about the newest sign offs of visitors, whatever else the band says. Not when the sentence says it itself, and
        // "not known" not beside a sentence that already says so or a step that failed
        const real = signOffs(reached ? o : null, now), told = v.warns || (!real.n && (v.s === 'fault' || v.text.startsWith(NOT_KNOWN)));
        v.link = v.link || real.link;
        // The kiosk server only feeds the wall screen. The tablets use the main server, so the path above keeps passing
        // while it is stopped, and its open incident is a fault of its own. opts.kiosk comes from the page ({ sub, pill,
        // fixing, head } with where the fix stands, or null once the incidents are read); o.kioskDown is the bare mark of the
        // status. head: what the checks after a fix found, when the kiosk server answers again.
        const mark = o && o.kioskDown, ks = o && o.kioskServer;
        let kiosk = opts && opts.kiosk !== undefined ? opts.kiosk : mark && mark.gone ? { ...mark, ...KIOSK_BACK } : mark;
        // "back up" needs a check that is not too old. Without one its state now is not known, and the line below says so
        if (kiosk && kiosk.head === 'back' && ks && ks.stale) kiosk = null;
        const back = !!kiosk && kiosk.head === 'back';
        // no incident of the list belongs to an answer that is missing or too old
        if (v.s === 'off' && !v.level) v.alone = true;
        // a passed path check shows that a sign off can be saved, but only a tablet that reports shows that a visitor can do it
        const fine = v.level === 'ready' ? CAN : ['passed', 'quiet'].includes(v.level) ? PASSED : v.works || '';
        const lead = v.mayNot ? v.text.replace(/\.$/, '') + ', and ' : fine ? fine + ', but ' : v.s === 'meant' || v.shut ? 'The kiosk is closed, and ' : '';
        const beside = (text) => (lead ? lead + lower(text) : text);
        // the page on the wall itself (o.wall, backend wallPresence.js) stopped, although the kiosk server works
        const wall = reached && (!kiosk || back) && !(ks && ks.answers === false) ? wallFact(o, now) : null;
        const more = lead ? (v.level === 'quiet' && !v.mayNot ? 'No tablet is reporting. ' : v.read ? v.read + ' ' : '') : NOT_KNOWN + '. ';
        // the line under a warning about sign offs says what ends it. More about the kiosk server stands in its own card
        if (kiosk && !back && reached && v.s !== 'fault') {
            // a form without questions, or sign offs that are not saved, stop visitors, and the kiosk server only the wall: the
            // button stays with them then
            const step = v.mayNot ? v.step : undefined, link = v.warns ? real.link : undefined, stays = !!(step || v.warns);
            v = { s: kiosk.fixing && !stays ? 'fixing' : 'fault', step, link, mayNot: v.mayNot, warns: v.warns, pill: kiosk.pill || 'Fault found', icon: 'alert', text: beside(kiosk.head === 'wall' ? KIOSK_WALL : KIOSK_DOWN), sub: more + (v.warns ? real.end : kiosk.sub || 'The wall screen on the server PC cannot load its pages.'), dot: v.warns ? v.dot : 'Fault: kiosk server', incidentId: stays ? undefined : kiosk.id };
        }
        // With no open incident the band still says when the newest kiosk server check failed (o.kioskServer: { answers,
        // open, checkedAt, stale }). Closed on purpose stays closed with one line about it; open, it needs a look. The
        // reason no incident is open: a false alarm mark (o.kioskQuiet: { id, by, at }) or anomaly detection switched off.
        // The time named is the kiosk server check's own, not the visitor path check's.
        const ksAt = ks ? toMs(ks.checkedAt) : NaN;
        const ksChecked = Number.isFinite(ksAt) ? ' Checked ' + ago(ksAt, now) + '.' : '';
        const calm = ['ok', 'meant', 'off'].includes(v.s) || !!v.level || !!v.shut;
        if (ks && ks.stale && !kiosk && reached && calm) {
            // a check too old to show the server now (System Health has not run lately) is said, never read as a pass
            v.sub += ' The kiosk server ' + (Number.isFinite(ksAt) ? 'was last checked ' + ago(ksAt, now) : 'has not been checked recently') + ', so its state now is not known.';
        }
        if (ks && ks.answers === false && !kiosk && reached && calm) {
            if (v.s === 'meant' || v.shut || ks.open === false) {
                v.note = 'The kiosk server is not running now.';
                v.sub = v.note + ' ' + v.sub;
            } else {
                const marked = o.kioskQuiet;
                const why = marked ? (marked.by ? marked.by + ' marked it' : 'It was marked') + ' as a false alarm, so no incident opens.' : o.alarms === 'detection-off' ? 'Anomaly detection is off, so no incident opens.'
                    // opts.kioskUnread: the page could not read the list of incidents again, so it cannot say that none is open
                    : opts && opts.kioskUnread ? 'Whether an incident is open for it could not be read just now.' : 'No incident is open for it.';
                v = { s: 'warn', alone: true, link: real.link, ...(v.warns ? { step: v.step, mayNot: true, warns: true } : {}), pill: 'Needs a look', icon: 'alert', text: beside('The kiosk server is not answering.'), sub: more + (v.warns ? real.end : why + ksChecked), dot: v.warns ? v.dot : 'Needs a look: kiosk server' };
            }
        }
        // The sign off works, but another fault that concerns it is open (a slow database, a tablet, the disk): the top of the
        // page must not look as if all is well. opts.open comes from the page ({ id, text, sub } with the words for the worst
        // one, or null when there is none); o.openFaults is the bare count of the status, for the header button
        const listed = !!opts && opts.open !== undefined, open = listed ? opts.open : o && o.openFaults > 0 ? {} : null, calmNow = v.s === 'ok';
        if (open && calmNow) {
            v = { ...v, s: 'warn', open: true, pill: 'Fault open', icon: 'alert', text: v.text.replace(/\.$/, '') + ', but ' + (open.text || 'a fault is open') + '.',
                sub: [open.sub, v.sub].filter(Boolean).join(' '), dot: 'Fault open', incidentId: open.id };
        }
        // The wall is no part of a sign off, so it is the second fact, and behind another open fault it only gets the line below
        const wallFirst = !!wall && !wall.quiet && calmNow && !open;
        if (wallFirst) {
            v = { ...v, s: 'warn', open: true, wall: true, pill: 'Needs a look', icon: 'alert', text: v.text.replace(/\.$/, '') + ', but ' + lower(wall.text), sub: [wall.sub, ...(v.gaps || [])].join(' '), dot: 'Needs a look: wall screen', incidentId: wall.id,
                alone: wall.id === undefined }; // no incident yet: the button must not open another one
        } else if (wall && v.s !== 'fault') v.sub += ' ' + wall.text;
        // The kiosk server works again. Good news stands beside the first fact and never in front of something that needs a look
        if (back && reached && calmNow && !open && !wallFirst) {
            // the wall is only named when its page loaded after the fault began: the best proof there is that it runs again
            const w = o.wall, again = !!w && w.state === 'running' && !!mark && toMs(w.lastAt) > toMs(mark.since);
            v = { ...v, s: 'fixing', back: true, pill: kiosk.pill, text: v.text.replace(/\.$/, '') + ', and the kiosk server is back up.', sub: kiosk.sub + (again ? ' A wall page loaded its leaves at ' + when(toMs(w.lastAt), now) + '.' : ''), dot: 'Kiosk server is back up', incidentId: kiosk.id };
        } else if (back && reached && v.s !== 'fault') v.sub += ' The kiosk server is back up.';
        // a list that could not be read is not an empty one
        if (calmNow && !listed && o.openFaults === null) v.sub += ' Whether a fault is open could not be read just now.';
        // what the page knows about the kiosk server's own fault, for the map and the live twin: 'down', 'back' or ''
        v.kiosk = !kiosk ? '' : back ? 'back' : 'down';
        // real: the sentence about the sign offs. The band (mtBandExtra) and the Dashboard (answer) put it into the small line (lineOf),
        // so no line of another fact can drop it. grey: nothing is known to be wrong, and green would say that all is well
        v.real = told ? '' : real.text;
        v.base = v.s;
        v.grey = v.s === 'ok' && !!v.real;
        if (v.grey) Object.assign(v, { icon: 'clock', dot: real.short });
        // Nothing else is wrong, so the sign offs that were not saved are the headline, as in the header button. came: the first
        // sentence under it, checks: the sentence that stood in their place
        if (v.grey && real.n) Object.assign(v, { checks: v.text, text: real.head, came: real.came });
        // a check going on never covers a fault or a warning
        if (((opts && opts.checking) || (o && o.checking)) && !(opts && opts.failed) && ['ok', 'meant', 'off'].includes(v.s)) Object.assign(v, { s: 'checking', pill: 'Checking', icon: 'refresh', sub: 'Checking the five steps now.' });
        return v;
    }

    // The small line belongs to the headline. When that names another fact, the sign offs come after it, or the "it" of that fact
    // would mean them. checks: what stands after the time when the sign offs are the headline
    const lineOf = (v, sub, real, other, checks = v.checks) => (v.came ? [v.came, checks, sub] : other || ['warn', 'fault', 'fixing'].includes(v.base || v.s) ? [sub, real] : [real, sub]).filter(Boolean).join(' ');

    // The page on the wall as the band says it, null when there is nothing to say: it runs, it is not known, or nobody
    // needs it now. quiet: an admin marked its alarm as false, so it only gets the line under a sentence that stays calm. Only
    // that its page loads is known, never that the screen is on
    function wallFact(o, now) {
        const w = o.wall, at = w ? toMs(w.lastAt) : NaN;
        if (!w || !['silent', 'not-seen'].includes(w.state) || !Number.isFinite(at)) return null;
        const mins = Math.floor((now - at) / 60000), marked = w.incidentId === null || w.incidentId === undefined ? undefined : w.incidentId;
        const since = w.state === 'silent' && mins < 60 ? 'for ' + plural(Math.max(1, mins), 'minute') : 'since ' + wallWhen(at, now);
        return { id: marked, quiet: !!w.quiet, text: 'The wall screen has not loaded its leaves ' + since + (w.quiet ? ', and that was marked as a false alarm' : '') + '.', sub: 'Go to the wall and press F5. If that does not help, open localhost:3003/tree there.' };
    }
    // why it is too early to say more
    const WALL_WHY = { looks: 'It was watched for less than 10 minutes without a gap.', kiosk: 'It waits until the kiosk server is known to work since then.', database: 'The last check could not save, so the time of a load may not be saved either.', opening: 'The kiosk opened or its server started less than half an hour ago.' };
    // a weekday alone would be wrong for a day of last week
    const wallWhen = (at, now) => (now - at < 6 * 86400000 ? when(at, now) : new Date(at).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' }));
    // the Tree wall box: what a wall page itself showed, never the monitor. own: the box has its own words for a click on it
    function wallBox(o, now) {
        const box = wallSaid(o, now);
        return box && { ...box, own: true };
    }
    function wallSaid(o, now) {
        const w = o && o.wall, at = w ? toMs(w.lastAt) : NaN, last = Number.isFinite(at) ? ' The last one was at ' + wallWhen(at, now) + '.' : '';
        const falseMark = w && w.quiet ? ' It was marked as a false alarm.' : '', counts = ' Only a page that was opened at localhost:3003/tree on the server PC counts.';
        const idle = (line, title, more = '') => ({ s: 'idle', k: 'unknown', line, title: title + last + more });
        if (!w || w.state === 'off') return null;
        if (w.state === 'running') return { s: 'ok', line: 'Loaded ' + wallWhen(at, now), title: 'A wall page last loaded its leaves at ' + wallWhen(at, now) + '. After 10 minutes without a load it counts as stopped. It shows the page, not that the screen is on.' };
        if (w.state === 'silent') return { s: 'warn', line: 'Leaves stopped', title: 'No wall page has loaded its leaves since ' + wallWhen(at, now) + '.' + falseMark + counts };
        if (w.state === 'not-seen') return { s: 'warn', line: 'Not seen yet', title: 'No wall page has loaded its leaves ' + (w.opened ? 'since the kiosk opened.' : 'in the last 24 hours.') + last + falseMark + counts };
        if (w.state === 'unread') return idle('Could not be read', 'It could not be read when a wall page last loaded its leaves.');
        if (w.state === 'waiting') return idle('Not known yet', w.why === 'start' ? 'The first look has not been made yet.' : 'No wall page loaded its leaves in the last 10 minutes. ' + (WALL_WHY[w.why] || 'It is too early to say more.'));
        if (w.state === 'brief') return idle('Ran only briefly', 'The last wall page ran for less than 10 minutes, so it can be somebody who only looked.');
        if (w.state === 'closed') return idle('Not checked now', 'The wall is only checked while the kiosk is open.');
        if (w.state === 'no-hours') return idle('Not checked now', 'The wall is only checked while Operating Hours say that the kiosk is open.');
        if (w.state === 'no-tree') return idle('Not checked', 'The saved layout of the wall shows no tree, so its page loads no leaves.');
        return idle('No wall seen', 'No wall page has loaded its leaves in the last 7 days.', counts);
    }

    // The one button at the end of the band: the way to the first thing that needs somebody. f holds what the page knows.
    // away false: the panel it leads to is on the screen, so the next step is already there and no button is needed
    const FIX_ACT = { offer: 'Look at the fix', running: 'Follow the fix', over: 'See what happened', test: 'Show the test incident' };
    function bandAct(f) {
        const to = (part, act, label) => (part.away === false ? null : { act, label, inc: part.id === undefined ? '' : String(part.id), step: part.step || '' });
        // a fault that is over needs nobody, so the way to the sign offs stands first
        if (f.fault && !(f.signoffs && f.fault.fix === 'over')) return to(f.fault, 'show-fault', FIX_ACT[f.fault.fix] || 'Show the next step');
        if (f.step) return to(f.step, 'show-step', 'Show the next step');
        if (f.change) return to(f.change, 'show-policy', 'Look at the change');
        if (f.ended && !f.signoffs) return to(f.ended, 'show-fault', 'See how it ended');
        if (f.byAdmin) return to({}, 'hours', 'Open Operating Hours');
        if (f.tablets) return to({}, 'tablets', 'View tablets');
        if (f.signoffs) return to({}, 'signoffs', 'View the sign offs');
        return f.disk ? to({}, 'show-disk', 'See the forecast') : null;
    }

    // the chips on the map: one for each step, in order
    function chips(o) {
        return Object.keys(STEP).map((key) => {
            const info = STEP[key], st = stepOf(o, key), out = { key, n: info.n, label: info.chip };
            if (!st) return Object.assign(out, { s: 'idle', b: 'Not checked', title: 'Step ' + info.n + ', ' + info.label.toLowerCase() + ': not checked yet' });
            const say = (b, s) => Object.assign(out, { s, b, title: 'Step ' + info.n + ', ' + info.label.toLowerCase() + ': ' + st.summary });
            if (st.state === 'down') return say('Failed', 'fail');
            if (st.state === 'warn') return say('Needs a look', 'warn');
            if (st.state === 'skipped') return say('', 'blocked');
            if (st.state === 'unknown') return say(unsaid(st), 'idle');
            if (key === 'start' && closedNow(o)) return say('Closed by ' + closer(o), 'closed');
            if (key === 'mail') return say('Ready', 'ok');
            return say(Number.isFinite(st.ms) ? msText(st.ms) : 'Passed', 'ok');
        });
    }

    // the boxes: the ones with steps follow the run, the others the System Health checks (mail there can disagree, so
    // the Email box follows its step only)
    const TONE = { ok: 'ok', warn: 'warn', down: 'fail' };
    const RANK = { idle: 0, ok: 1, warn: 2, fail: 3 };
    // now: the time to count "today" from (the tests pass a fixed one). kiosk: what the verdict knows about the kiosk server
    // (v.kiosk), so that the box and the sentence say the same. Without it the mark of the status counts
    function nodes(o, checks, now, kiosk) {
        const kioskDown = kiosk === undefined ? !!(o && o.kioskDown && !o.kioskDown.gone) : kiosk === 'down';
        const health = {};
        (Array.isArray(checks) ? checks : []).forEach((c) => { if (c && c.key) health[c.key] = c; });
        const fromHealth = (key, words) => {
            const c = health[key];
            if (!c) return { s: 'idle', line: 'Not checked', title: '' };
            return { s: TONE[c.status] || 'idle', line: words[c.status] || 'Unknown', title: c.summary || '' };
        };
        const start = stepOf(o, 'start');
        // the Admin server box is the worse of its CPU and memory check and step 1, which asks it for the start screen.
        // Step 1 passed: it answers, and the CPU and memory go to the hover text
        let admin = fromHealth('server', { ok: 'Running', warn: 'Needs a look', down: 'In trouble' });
        if (start && (start.state === 'down' || start.state === 'warn')) {
            const s = start.state === 'down' ? 'fail' : 'warn';
            if (RANK[s] >= RANK[admin.s]) admin = { s, line: STEP.start[start.state === 'down' ? 'down' : 'look'], title: start.summary || '' };
        } else if (start && start.state === 'ok' && admin.s !== 'warn' && admin.s !== 'fail') admin = { s: 'ok', line: 'Answering', title: admin.title };
        const out = {
            tablets: fromHealth('tablets', { ok: 'Online', warn: 'None online', down: 'Offline', off: 'Switched off' }),
            admin,
            ai: fromHealth('ollama', { ok: 'Ready', warn: 'Needs a look', down: 'Not running', off: 'Switched off' }),
            pc: fromHealth('disk', {})
        };
        // switched off on purpose: nothing uses it, so the map and the live twin leave its box out
        if (health.ollama && health.ollama.status === 'off') out.ai.gone = true;
        // the Tablets check lists every tablet it knows, so the box can say how many report in. Once a tablet has a name, only the
        // named ones count, as in the line at the top (readiness.js tabletsOf): the phone of a visitor reports too
        const tab = health.tablets, devices = tab && tab.status === 'ok' && tab.detail && Array.isArray(tab.detail.devices) ? tab.detail.devices.filter(Boolean) : [];
        const named = devices.filter((d) => d.name), online = (named.length ? named : devices).filter((d) => d.online).length;
        if (online) out.tablets.line = online + ' online';
        // like the line at the top: no tablet has to report while the kiosk is closed or the hours do not say open
        const due = (o && o.readiness && o.readiness.tablets) || {};
        if (out.tablets.s === 'warn' && (closedNow(o) || due.expected === false)) out.tablets.s = 'idle';
        // a fault marked as a false alarm is not open: its incident is closed
        const faults = o && Array.isArray(o.faults) ? o.faults.filter((f) => f && !f.quiet).length : 0;
        if (faults) out.admin.line = plural(faults, 'fault') + ' open';
        const pick = (keys) => keys.map((k) => stepOf(o, k)).filter(Boolean);
        const stepBox = (keys, okLine) => {
            const st = pick(keys), bad = st.find((x) => x.state === 'down') || st.find((x) => x.state === 'warn');
            // a short word in the box, the whole sentence of the server when the mouse is on it
            if (bad) return { s: bad.state === 'down' ? 'fail' : 'warn', line: bad.state === 'down' ? (STEP[bad.key] || {}).down || 'Needs a look' : lookOf(bad), title: bad.summary };
            if (st.length && st.every((x) => x.state === 'ok')) return { s: 'ok', line: okLine, title: '' };
            return { s: 'idle', line: 'Not checked', title: '' };
        };
        // the Kiosk server box (:3003) in layers: its own System Health check, then the closed line of step 1, then an open
        // "Kiosk server down" fault, with the same words as the Live twin. A check that failed wins over both
        const kc = health.kiosk, openKnown = !!(start && start.state === 'ok' && start.detail && start.detail.open === true);
        if (kc && kc.status === 'down') out.kiosk = { s: 'fail', line: 'Not running', title: kc.summary || '' };
        else if (kc && kc.status === 'ok') out.kiosk = { s: 'ok', line: openKnown ? 'Open now' : 'Running', title: kc.summary || '' };
        else if (kc && kc.status === 'warn') out.kiosk = { s: 'warn', line: 'Needs a look', title: kc.summary || '' };
        else out.kiosk = { s: 'idle', line: openKnown ? 'Open now' : 'Not checked', title: '' };
        if (out.kiosk.s !== 'fail' && (closedNow(o) || noOpening(o))) { const at = opensAt(o), today = now || Date.now(), shut = noOpening(o); out.kiosk = { s: shut ? 'warn' : 'closed', line: at ? 'Opens ' + when(at, today) : 'Closed now', title: 'Closed by ' + closer(o) + (at ? ' until ' + when(at, today) : shut ? ', and no policy opens it again' : '') }; }
        if (out.kiosk.s !== 'fail' && kioskDown) out.kiosk = { s: 'fail', line: 'Fault open', title: '' };
        // photos go onto the disk of the server PC and not into the database
        const saving = stepOf(o, 'save'), photosFail = !!saving && noPhoto(saving);
        if (photosFail && out.pc.s !== 'fail') out.pc = { s: 'warn', line: PHOTOS_FAIL, title: saving.summary };
        out.database = stepBox(photosFail ? ['db', 'questions'] : ['db', 'questions', 'save'], 'Running');
        // only the database's own check (step 2) shows it down. A failed function that reads it (the questions, saving a
        // sign off) while step 2 passed only asks for a look: the fault can be in that one function, not the whole database
        const dbOwn = stepOf(o, 'db'), dbBad = out.database.s === 'fail' && pick(['questions', 'save']).find((x) => x.state === 'down');
        if (dbBad && dbOwn && dbOwn.state === 'ok') {
            out.database = { s: 'warn', line: out.database.line, title: STEP[dbBad.key].label + ' failed: ' + (dbBad.summary || 'no answer') + '. The database answered its own check, so this does not show the whole database is down.' };
        }
        // the three steps passed, and still the sign offs of visitors are not saved. Like a step that fails while the database answers
        const real = signOffs(o, now || Date.now());
        if (real.warns && out.database.s === 'ok') out.database = { s: 'warn', signOffs: true, line: real.card, title: real.text + ' The database answered its own check, so this does not show that the database is the reason.' };
        const mail = stepOf(o, 'mail');
        out.email = !mail ? { s: 'idle', line: 'Not checked', title: '' } : mail.state === 'ok' ? { s: 'ok', line: 'Ready to send', title: mail.summary } : mail.state === 'warn' ? { s: 'warn', line: mailFault(mail).look, title: mail.summary } : { s: 'idle', line: unsaid(mail), title: mail.summary };
        // the boxes no check watches: their state is only ever expected from the parts they need (the walk of the one
        // table), never seen. Only the tree wall can say more (wallBox), as long as nothing it needs is down. k: 'expected' or 'unknown' tells the page to draw them apart from a box a check saw.
        // What counts as seen: the database step of a run that is not too old (state 'unknown' past 3 intervals), and
        // the kiosk server by the live twin's rule, its own check if fresh, else an open "Kiosk server down" fault
        const seen = {};
        const db = stepOf(o, 'db');
        if (db && o.state !== 'unknown' && (db.state === 'down' || db.state === 'ok')) seen.database = db.state;
        const kcFresh = kc && !(o && o.kioskServer && o.kioskServer.stale) ? kc.status : null;
        if (kcFresh === 'down' || (kioskDown && kcFresh !== 'ok' && kcFresh !== 'warn')) seen.kiosk = 'down';
        else if (kcFresh === 'ok') seen.kiosk = 'ok';
        const walked = maintenanceDependencies.walk(seen);
        const name = (p) => maintenanceDependencies.PARTS[p].name.toLowerCase();
        // [the words when expected, what the part does]
        const WORDS = { tree: ['Leaves cannot load', 'It shows the leaves.'], archive: ['Cannot open', 'It keeps old data.'], pledge: ['Pledges cannot load', 'It shows the pledges.'] };
        Object.keys(WORDS).forEach((id) => {
            const w = walked[id] || { state: 'unknown', because: [] };
            if (w.state === 'expected') {
                const because = w.because.map((p) => 'the ' + name(p));
                out[id] = { s: 'warn', k: 'expected', line: WORDS[id][0], title: 'Expected, not seen: no check watches the ' + name(id) + ' itself, and ' + list(because) + (because.length > 1 ? ' it needs are' : ' it needs is') + ' down.' };
                return;
            }
            const box = id === 'tree' ? wallBox(o, now || Date.now()) : null;
            if (box) { out[id] = box; return; }
            const needs = maintenanceDependencies.providers(id);
            const allOk = needs.length && needs.every((p) => seen[p] === 'ok');
            out[id] = { s: 'idle', k: 'unknown', line: 'Not monitored', title: WORDS[id][1] + ' No check watches it. ' + (allOk ? 'What it needs, ' + list(needs.map((p) => 'the ' + name(p))) + (needs.length > 1 ? ', are' : ', is') + ' working, but that does not show the ' + name(id) + ' works.' : 'Nothing it needs was seen down, but that does not show it works.') };
        });
        return out;
    }

    // The five steps at the top of the page, in the order a visitor meets them: a name, one short state and its colour.
    // The times and the sentences of the check are in the panel a click opens.
    // opts.failed, opts.readAt and opts.now: as for verdict. opts.faults: { step: { s, text, title } }, what an open incident
    // says about a step (maintenanceIncidents.js). It never lowers the colour of a step that failed
    const CARDS = [['start', 'Start screen', 'monitor', 'Opens'], ['questions', 'Questions', 'message', 'Load'], ['save', 'Sign off', 'edit', 'Test saved'], ['db', 'Saving', 'database', 'Database answers'], ['mail', 'Email', 'mail', 'Ready to send']];
    const NAME = Object.fromEntries(CARDS.map(([key, name]) => [key, name]));
    const CARD_TONE = { idle: 0, closed: 0, ok: 1, warn: 2, fail: 3 };
    function cards(o, opts) {
        const now = (opts && opts.now) || Date.now(), readAt = opts && opts.readAt;
        const reached = !!o && !(opts && opts.failed) && !(Number.isFinite(readAt) && Math.abs(now - readAt) > OLD_ANSWER_MS);
        // a check from long ago says nothing about now, so its green is not kept
        const unread = !reached ? ['Not known', 'The page has no new answer from the server.'] : !o.lastRun ? ['Not checked yet', ''] : o.state === 'unknown' ? ['Not checked lately', 'Last checked ' + when(toMs(o.lastRun.at), now) + '.'] : null;
        return CARDS.map(([key, name, icon, fine]) => {
            const st = stepOf(o, key), info = STEP[key], out = { key, name, icon }, real = key === 'save' && reached ? signOffs(o, now) : { text: '' };
            const say = (s, text, title) => Object.assign(out, { s, text, title: title || '' });
            // a warning does not wait for a check that is missing, too old, or did not get to this step
            if (real.warns && (unread || !st || !['ok', 'warn', 'down'].includes(st.state))) say('warn', real.card, real.text + ' ' + real.end).signOffs = true;
            else if (unread) say('idle', unread[0], unread[1]);
            else if (!st) say('idle', 'Not checked');
            else if (st.state === 'down') say('fail', info.down || 'Failed', st.summary);
            else if (st.state === 'warn') say('warn', noPhoto(st) ? PHOTOS_FAIL : lookOf(st), st.summary + (real.text && '. ' + real.text));
            else if (st.state === 'skipped') say('idle', 'Not tried', st.summary);
            else if (st.state !== 'ok') say('idle', unsaid(st), st.summary);
            else if (key === 'start' && closedNow(o)) say('closed', 'Closed now', closedText(o));
            else {
                const count = key === 'questions' && st.detail ? Number(st.detail.count) : NaN, checked = st.summary + (Number.isFinite(st.ms) ? ', ' + msText(st.ms) : '');
                // the test was saved. That is not green while the sign offs of visitors were not, or are not known
                if (real.text) Object.assign(say(real.warns ? 'warn' : 'idle', real.card, [real.text, real.end, checked].filter(Boolean).join(' ')), { passed: true, signOffs: true });
                else say('ok', count > 0 ? count + (count === 1 ? ' question loads' : ' questions load') : fine, checked);
            }
            const fault = reached && opts && opts.faults ? opts.faults[key] : null;
            return fault && CARD_TONE[fault.s] > CARD_TONE[out.s] ? Object.assign(out, fault) : out;
        });
    }

    // The level of proof the checks after a kiosk fix reached, of the 5 in aiops/verifyFix.js: worked out from the
    // outcomes, so an older record gets one too, and level 4 only with the passed test sign off that backs it. The
    // server's fixCheck() (aiops/fixes.js) does the same.
    function fixLevel(check) {
        const c = check || {};
        const base = c.wall ? 3 : c.service ? 2 : c.action ? 1 : 0;
        return base === 3 && Number(c.level) === 4 && c.path && c.path.ok === true ? 4 : base;
    }

    // What the checks after a kiosk fix proved when they passed, as the end of "<fix> worked: ...". It names what was
    // asked and the level reached, so it never says more than was checked: no browser and no wall screen is involved.
    function fixProof(check) {
        const c = check || {};
        const level = fixLevel(c);
        const rounds = Number(c.rounds) || 0;
        let text = 'the kiosk server answers and serves the wall page and its data (checked ' + rounds + (rounds === 1 ? ' time)' : ' times)');
        if (level >= 4) return text + ', and a test sign off was saved and undone. Proof: level 4 of 5, a real wall screen showing the tree is not checked from this PC.';
        text += '. Proof: level ' + level + ' of 5, ';
        if (c.path && c.path.reason) return text + 'level 4 was not reached (' + String(c.path.reason).replace(/[.\s]+$/, '') + ').';
        return text + 'no test sign off was tried after it.';
    }

    return { STEP, NAME, ABOUT, PART, stepsFor, KIOSK_DOWN, KIOSK_BACK, NO_OPENING, closedText, signOffs, notSaved, whatOf, verdict, lineOf, bandAct, chips, cards, nodes, msText, when, fixLevel, fixProof };
})();
// <Jun Kai end>
