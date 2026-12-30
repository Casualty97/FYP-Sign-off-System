// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The step by step help for a "Database slow" incident. It is drawn in the fault panel of the Maintenance page, in the
// place of the list "What to try", and part 7 of the incident file shows the saved steps in the same words. The server
// works out every result (backend/features/maintenance/guideRules.js) and sends codes, numbers and times in the guide
// object of the incident. This file has the words, one for every code, and draws them. The words and the drawing ask the server nothing and have no clock of their own: the time now and the way
// a time is written come in with the view. The presses at the end of the file send the three requests of the guide.
// The steps follow the same rules every time. No AI is used, nothing starts by itself, and no sentence names a cause
// as proven.
const maintenanceGuide = (() => {
    const VERSION = 1;
    const RECORDS = ['archive', 'exports', 'servers', 'pc'];
    const HOLDS = ['archive', 'servers']; // the two that a restart of MySQL waits for, as in guideRules.js
    const UNKNOWN = 'This page has no words for this result.';
    const NO_TIME = 'a time that is not recorded';
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    const own = (table, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
    const arr = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : []);
    const count = (n, one, many) => (num(n) ? n : 'some') + ' ' + (n === 1 ? one : many || one + 's');
    const join = (items) => (items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);
    const msText = (v) => Math.round(v).toLocaleString('en-SG') + ' ms';
    const pct = (v) => (num(v) ? Math.round(v) + '%' : 'a value that is not recorded');
    // "every 5 minutes with today's setting"
    const everyText = (seconds) => (!num(seconds) || seconds <= 0 ? 'from time to time'
        : 'every ' + (seconds < 120 ? count(Math.round(seconds), 'second') : count(Math.round(seconds / 60), 'minute')) + " with today's setting");
    // "2:23 pm was slow again (1,240 ms)". regular: { at, ms }
    const regularText = (regular, t, how) => t(regular && regular.at) + ' was ' + how + (regular && num(regular.ms) ? ' (' + msText(regular.ms) + ')' : '');
    const clockOf = (view) => (time) => (num(time) && view && typeof view.clock === 'function' ? String(view.clock(time)) || NO_TIME : NO_TIME);

    const CHECK_AGAIN = 'Check the database again';

    // The words by the list a code stands in. The first lists have the names of CODES in guideRules.js. An entry is a
    // sentence, or a function of the facts beside the code and of t(), which writes a time.
    const WORDS = {
        check: { archive: 'Archive', exports: 'Exports and clean ups', servers: 'Kiosk servers', pc: 'Server PC', backup: 'Backup', disk: 'Task Manager', restart: 'Restart of MySQL' },
        did: { start: 'Started the checks', retry: 'Tried the checks without a result again', answer: 'Answered a question', recheck: 'Checked the database again' },
        // the checks inside a sentence
        name: {
            archive: 'archives', exports: 'exports and clean ups', servers: 'the kiosk servers', pc: 'the server PC', backup: 'a planned backup',
            disk: 'what uses the disk', restart: 'a restart of MySQL'
        },
        // the tag in front of a result. A lead always carries "not proven", and a check that found nothing says what is
        // recorded, never that nothing happened
        outcome: { lead: 'Possible cause, not proven', clear: 'Nothing recorded', unknown: 'Could not be established', done: 'Done', 'not-done': 'Not done' },
        // why a check has no result. Each sentence holds for every way its check can end with that reason: a read that
        // failed, came late or was cut, a start of the slow answers that no kept check shows, a gap in what is recorded
        reason: {
            unreadable: 'could not be read completely, so nothing is said about it.',
            damaged: 'cannot be told, because an entry for Audit Logs from that time is damaged.',
            'not-recorded': 'cannot be told, because what is recorded does not cover the whole time or does not show when the slow answers began.',
            'too-old': 'cannot be told, because the records of that time may already be deleted.',
            'too-early': 'cannot be told yet.',
            staff: 'staff could not find out.',
            'not-asked': 'this was not looked at.'
        },
        ended: {
            running: (f, t) => 'An archive run started at ' + t(f.start) + ' and was still running when this was read' + (num(f.readAt) ? ', at ' + t(f.readAt) : '') + '.',
            known: (f, t) => 'An archive ran from ' + t(f.start) + ' to ' + t(f.end) + '.',
            record: (f, t) => 'An archive ran from ' + t(f.start) + ' to ' + t(f.end) + ' by its record. Nothing else confirms that end.',
            'not-known': (f, t) => 'An archive run started at ' + t(f.start) + '. Its end is not known: the server restarted while it ran, or its recorded times do not fit together.',
            'not-saved': (f, t) => 'An archive run started at ' + t(f.start) + ' and has no end saved yet.',
            'not-recorded': (f, t) => 'An archive run started at ' + t(f.start) + ' and no end is recorded for it. The app was not working on an archive any more when it looked.'
        },
        // where a run or a job lies against the slow answers. f.job: an export, a download or a clean up, which has one time only
        order: {
            before: (f, t) => (f.job ? 'That is before the slow answers began: the database was still quick at ' + t(f.quick) + '.' : 'It started before the last check that was not slow, and no end before the first slow check is recorded.'),
            unclear: (f) => (f.job ? 'Whether that was before or after the slow answers began' : 'Which came first') + ' cannot be told.',
            after: (f) => (f.job ? 'That is after the first slow check.'
                : 'Its recorded start is after the first slow check. An archive already reads the database before that time is written, so this does not rule it out.'),
            'after-end': 'Its recorded start is after the first check that was not slow any more. An archive already reads the database before that time is written, so this does not rule it out.',
            ended: 'By its record it ended before the first slow check, but not before the last check that was not slow. So it may still have run when the slow answers began.',
            during: 'That is long after the first slow check, so it does not show how the slow answers began.',
            later: 'That is long after the first slow check, and a check in between was not slow any more, so it does not show how the slow answers began.'
        },
        // each audit row stands for another moment of its job, so each kind has its own sentence
        kind: {
            'export-started': (f, t) => 'An export was started at ' + t(f.at) + '. Its end is not recorded.',
            'download-asked': (f, t) => 'A download was asked for at ' + t(f.at) + '. Whether it ran is not recorded.',
            'download-done': (f, t) => 'A download was done at ' + t(f.at) + '. Its start is not recorded.',
            'cleanup-started': (f, t) => 'A clean up was started at ' + t(f.at) + '. Its end is not recorded.',
            'delete-started': (f, t) => 'A delete of archived records was started at ' + t(f.at) + '. Its end is not known.',
            'delete-done': (f, t) => 'A delete of archived records ended at ' + t(f.at) + '. Its start is not recorded.'
        },
        cause: {
            pool: 'requests waited for a free database connection', blocked: 'a server was blocked and could not answer',
            busy: "a server used a full core's worth of CPU over a reading", restart: 'a server started or restarted'
        },
        over: { cpu: 'CPU', memory: 'memory' },
        backup: {
            yes: 'Staff said that a backup or other work on the database was planned around that time.',
            no: 'Staff said that no backup or other work on the database was planned around that time.',
            'not-found-out': 'Staff could not find out whether a backup or other work on the database was planned.'
        },
        disk: {
            mysql: 'Staff said that MySQL (mysqld) used the disk most when they looked. That was later than the start of the incident.',
            other: 'Staff said that another program used the disk most when they looked. That was later than the start of the incident.',
            nothing: 'Staff said that nothing stood out in the use of the disk when they looked.',
            'not-checked': 'Staff could not check what uses the disk.'
        },
        restart: { done: 'Staff said that MySQL was restarted by hand.', 'not-done': 'Staff said that MySQL was not restarted.' },
        band: { under: 'under the alarm line', slow: 'slow', failed: 'failed' },
        rounds: {
            stopped: 'The regular checks have not run lately, so this incident may not be up to date.',
            'woke-up': 'The server PC has just woken up or the server has just started. The first answers after that can be slow, so the alarm does not count them either.'
        },
        clock: {
            changed: "The PC's clock was changed between the two checks. Both answer times are still right, but times of day are not put in order.",
            unknown: "Whether the PC's clock was changed between the two checks cannot be told, so times of day are not put in order."
        },
        // why two checks are not compared. f.regular: one of them is a regular health check, which the guide did not take.
        // f.file, here and below: the incident file, which can be read days later, gives no advice for the next minutes
        pair: {
            'no-reading': 'this check or the one before it gave no usable answer, or there is no check before it, so there is nothing to compare.',
            restarted: (f) => (f.regular ? 'one of the two is a regular health check, which this guide did not take itself, so the two are not compared.'
                : 'the readings do not show that both checks came from the same run of the admin server, so they are not compared. After a restart of that server this is always so.'),
            'out-of-order': 'the order of the two checks cannot be shown, so they are not compared.',
            'no-line': 'the alarm line cannot be worked out for this incident, so only the figures are shown.',
            'woke-up': (f) => 'the server PC has just woken up or the server has just started. The first answers after that can be slow, so the alarm does not count them either.' + (f.file ? '' : ' Check again in a few minutes.'),
            'rounds-stopped': 'the regular checks have not run lately, so this incident may not be up to date.',
            'before-not-sure': 'the check before was taken while the regular checks had stopped or the PC had just woken up, so it is not a fair one to compare with.'
        },
        // title: what to do, in a few words. text: how, or why. dont: what must not be done meanwhile
        next: {
            start: {
                title: 'Let the app look for a cause',
                text: (f) => (f.closed ? 'It looks in its own records for anything that ran at the time. It only reads records, and what it finds is saved with this incident.'
                    : 'It looks in its own records for anything that ran at the same time, and times the database once. It changes no setting and stops nothing. What it finds is saved with this incident.')
            },
            'database-panel': { title: CHECK_AGAIN, text: 'If this page shows the panel "Database not reachable", read it first: it shows what can still be read without the database.' },
            'wait-archive': {
                title: 'Wait for the archive to end', dont: 'Do not restart the server or MySQL while an archive runs.',
                text: 'A visitor data archive is running or being prepared, or it was when the app last looked. Check the database again when it has ended.'
            },
            recheck: { title: CHECK_AGAIN, text: 'The app is not working on an archive any more, so this shows how the database answers without one.' },
            'check-old': { title: CHECK_AGAIN, text: (f, t) => 'This help last checked it at ' + t(f.at) + ', and that says nothing about now.' },
            'check-unsure': { title: CHECK_AGAIN, text: 'The last check of this help gave no usable answer.' },
            'check-woke-up': {
                title: 'Check the database again in a few minutes',
                text: 'At the last check of this help the server PC had just woken up or the server had just started, and the first answers after that can be slow.'
            },
            'check-quick': { title: CHECK_AGAIN, text: (f, t) => 'The regular check at ' + regularText(f.regular, t, 'under the alarm line again') + '.' },
            'check-slow': { title: CHECK_AGAIN, text: (f, t) => 'The regular check at ' + regularText(f.regular, t, f.slow ? 'slow too' : 'slow again') + '.' },
            'check-restart': { title: CHECK_AGAIN, text: 'This shows whether the restart helped.' },
            'wait-backup': {
                title: 'Let the planned work end', dont: 'Do not restart the server or MySQL before that.',
                text: (f, t) => 'Staff said that work on the database was planned around ' + t(f.around) + '. If it still runs, let it end. Then check the database again.'
            },
            retry: {
                title: 'Try the checks without a result again',
                text: (f) => 'No result yet: ' + (f.names || 'the archive and the servers') + '. The restart of MySQL, which is the last step, waits for them.'
            },
            backup: {
                title: (f, t) => 'Ask IT: was a backup or other work on the database planned around ' + t(f.around) + '?',
                text: (f) => (f.over ? 'The answer can explain why it was slow, and a planned backup can be moved to a time when nobody uses the kiosk.' : 'A backup reads the whole database, and the app keeps no record of backups.')
            },
            disk: {
                title: (f) => (f.mysql === 'elsewhere' ? 'Ask IT what is using the disk on the PC that runs the database' : 'Look at what uses the disk on the server PC'),
                text: (f) => (f.mysql === 'elsewhere' ? "The kiosk's database does not run on this PC." : 'Press Ctrl + Shift + Esc on the server PC to open Task Manager, and click the Disk column.') +
                    ' It shows this moment only, not the time the incident opened.',
                dont: (f) => (f.mysql === 'elsewhere' ? '' : 'Do not end any program because of it.')
            },
            restart: {
                title: 'Last step: restart MySQL in a quiet moment', text: 'Visitors cannot sign off while MySQL restarts.',
                dont: (f) => (f.first ? 'First make sure that ' + f.first + ' is running, because a restart would break it off.' + (f.archive ? ' A System Admin sees an archive under Visitor Data Archive.' : '') : '')
            },
            'asked-restart': { title: 'Was MySQL restarted by hand during this incident?', text: 'If nobody did, press Not done.' },
            'to-it': {
                title: 'Hand it to IT',
                text: (f) => (f.slow ? 'It is still slow, and this help has nothing more to try. ' : 'This help has nothing more to try, and whether the database is still slow cannot be told. ') + WORDS.note.toIt
            }
        },
        // where the steps end
        stop: { none: { title: 'No step to take right now' }, full: { title: 'This help has no step left' } },
        leftOut: {
            closed: 'the incident is closed, and steps about what is happening right now are only offered while it is open',
            'archive-not-known': 'it is not known whether an archive is running, and a restart would break one off',
            'servers-not-checked': "the check of the kiosk's own servers has no result yet",
            'admin-blocked': 'the readings show a blocked server that may be the admin server, and the database is timed inside that server, so MySQL may not be what was slow',
            'not-seen-slow': 'no check that counts shows the database as slow right now',
            'rounds-stopped': 'the regular checks have not run lately, so this incident may not be up to date'
        },
        // what the checks after the end of an archive say about that lead
        archive: {
            'still-slow': (f, t) => 'The database was still slow at ' + t(f.at) + ', after the archive had ended, so the archive alone does not explain it.',
            'too-early': (f, t) => 'The archive ended only a few minutes before the check at ' + t(f.at) + ', which was still slow. It is too early to say whether the archive explains it.',
            'slow-again': (f, t) => 'The database was under the alarm line after the archive had ended and slow again at ' + t(f.at) + ' without it, so the archive alone does not explain it.',
            against: (f, t) => 'The database was already under the alarm line at ' + t(f.at) + ', while the archive was still running, so this speaks against the lead.',
            fits: (f, t) => 'Every check up to the end of the archive was slow, and the first one after it, at ' + t(f.at) + ', was not. That fits the lead, but it does not prove it.',
            'fits-reading': (f, t) => 'Every check was slow until the row of the archive was written, and every one from ' + t(f.at) + ' on was not. That fits the time in which an archive reads its records, but it does not prove it.',
            'not-known': 'Whether the slow answers stopped with the archive cannot be told from the checks.',
            'end-not-known': 'The end of the archive is not known for sure, so nothing is said about the checks after it.',
            'not-all': 'Only the archives nearest to the first slow check are listed. Another one may have ended later, so nothing is said about the checks after them.',
            'order-not-known': "The PC's clock was changed or the server restarted between the checks, or the start of the archive is not known. So the order of the archive and the checks cannot be told."
        },
        result: { better: 'Better', same: 'The same', worse: 'Worse', unknown: "Can't tell" },
        // in the place of "The same", when one of two slow answers took at least twice as long as the other
        pace: { faster: 'Still over the alarm line, but faster', slower: 'Still over the alarm line, and slower' },
        waits: {
            'none-since': (f, t) => 'No request has waited for a database connection in the readings from ' + t(f.from) + ' to ' + t(f.to) + '. Few requests may have been made in that time.',
            stopped: (f, t) => 'Requests, the check itself included, waited for a database connection up to ' + t(f.to) + '. The readings since then count none. Few requests may have been made in that time.',
            still: (f, t) => 'Requests, the check itself included, still waited for a database connection in the reading that ended at ' + t(f.to) + '.',
            'not-yet': 'Whether requests still wait for a database connection is not known yet: no whole reading from after the step before is saved so far.',
            'not-known': 'Whether requests still wait for a database connection is not known: readings are missing or damaged, or their times cannot be put in order.'
        },
        closing: {
            open: 'This incident is still open.',
            quiet: (f, t) => 'This incident closed at ' + t(f.closedAt) + ', because the alarm had been quiet for long enough' +
                (num(f.clearAfter) ? ' (' + count(f.clearAfter, 'minute') + " with today's setting)" : '') + '. That does not say why it was slow.',
            'detector-off': (f, t) => 'This incident was closed at ' + t(f.closedAt) + ', because its check was switched off. That does not show that the database recovered.',
            person: (f, t) => 'A person closed this incident at ' + t(f.closedAt) + '. That does not say why it was slow.',
            'not-known': (f, t) => 'This incident closed at ' + t(f.closedAt) + '. How it closed is not recorded.'
        },
        blindSpots: {
            'mysql-backup': 'MySQL backups', 'disk-use': 'how busy the disk was', 'query-locks': 'queries that block each other', 'connections-used': 'how many connections were in use',
            'archive-previews': 'archive previews', 'timed-clean-ups': 'the timed clean ups'
        },

        // the lists below are the page's own
        // the question of a check, for a check that has no result
        ask: {
            archive: 'Whether a visitor data archive ran at the time', exports: 'Whether an export, a download or a clean up started near it',
            servers: "Whether requests were held up inside the kiosk's own servers", pc: 'Whether the whole server PC was busy',
            disk: 'What uses the disk most', backup: 'Whether a backup or other work on the database was planned', restart: 'Whether MySQL was restarted by hand'
        },
        tag: { unreadable: 'Could not be read', 'too-early': 'Too early', staff: 'Not known', 'not-asked': 'Not asked', during: 'Also while it was slow', later: 'After the slow answers' },
        button: {
            backup: { yes: 'Yes, there was', no: 'No', 'not-found-out': 'I could not find out' },
            disk: { mysql: 'MySQL (mysqld)', other: 'Another program', nothing: 'Nothing stands out', 'not-checked': 'I could not check' },
            restart: { done: 'Done', 'not-done': 'Not done' }
        },
        why: {
            disk: 'What is busy on the disk now may be what slows the database.',
            restart: 'It is the only step that changes something, so it comes last and only while the database is still slow.'
        },
        first: { exports: 'no export', backup: 'no backup', archive: 'no visitor data archive' },
        // a question that can still be answered while another step comes first
        later: { restart: 'If you restarted MySQL by hand since, save it here:', backup: 'If IT has told you since, save it here:' },
        same: {
            under: 'The slow answers may already have been over at the check before.',
            slow: 'One answer each is too little to say whether it is getting quicker or slower.', pace: 'One answer each is too little to say that it stays that way.', failed: 'The check still fails.'
        },
        // a press that the server refused, by the code of its answer. 'no-answer' is the page's own: no answer came at all
        refusal: {
            'bad-request': 'The request was not understood. Reload the page and try again.',
            'not-found': 'This incident was not found. It may have been removed.',
            busy: (f, t) => (f.saving === true ? 'The step sent at ' + t(f.since) + ' has not been confirmed as saved yet, because the database has not answered. Nothing more can be saved for this incident until it has.'
                : 'Another check for this incident is still running. Wait until it has finished.'),
            unreadable: 'The saved steps could not be read, so nothing was done and nothing was saved. Try again.',
            'no-guide': (f) => (own(WORDS.noGuide, f.reason) ? WORDS.noGuide[f.reason] : 'This incident has no step by step help.'),
            'other-opening': 'This incident opened again after the page was loaded. The page shows the new state now.',
            full: 'No more steps can be saved for this incident.',
            'nothing-to-check': 'Every record check already has its result.',
            'nothing-new': 'Looked again: every check came out the same as before, so nothing new was saved.',
            answered: 'This question was already answered. The saved answer is shown.',
            'not-offered': 'This step is not offered right now.',
            closed: 'This incident is closed, so the database is not checked again for it.',
            'not-started': 'Start the checks first.',
            wait: (f, t) => (num(f.retryAt) ? 'The last check of this help gave no usable answer. The next one can start at ' + t(f.retryAt) + '.' : 'Another check of the database is still running.'),
            failed: 'The step could not be done. Nothing was saved. Try again.',
            'no-answer': 'No answer from the server. It is not certain that this step was saved.'
        },
        noGuide: {
            test: 'This incident has no step by step help, because it is a test incident.', 'other-kind': 'This kind of incident has no step by step help.',
            'false-alarm': 'This incident has no step by step help, because it was marked as a false alarm.',
            'no-opening': 'The step by step help is not available for this incident right now.'
        },
        saved: {
            yes: 'Saved with this incident.', 'not-sure': 'It is not certain that this was saved.',
            no: 'Not saved, so the incident file will not show this. Try again.', 'too-big': 'Not saved, because the step is too large. Tell the team.'
        },
        refused: { 'no-opening': 'The step by step help is not available for this incident right now.', error: 'The step by step help is not available for this incident right now.' },
        note: {
            rules: 'This help follows the same rules every time and uses no AI. It starts nothing by itself and proves no cause.',
            newer: 'The steps of this incident were saved by a newer version of the kiosk than this page knows, so they are not shown. Reload the page.',
            pressing: 'Another step for this incident is still being worked on or saved. The buttons come back when it has ended.',
            local: 'The database does not answer right now, so no step can be saved. The buttons come back when it answers.',
            silent: 'The page has no new answer from the server, so no step can be saved. The buttons come back when it answers.',
            // while a press is out. The server gives a press about 20 seconds at a slow database, and the page 30
            sending: 'This takes a few seconds, and up to 15 seconds while the database is slow. The result shows here by itself.',
            other: 'A step for another incident is still being worked on. The buttons can be used when it has ended.',
            toIt: 'Open the incident file and give it to IT.',
            nothingRan: 'This does not mean that nothing ran.',
            noLead: 'The records do not explain it.',
            reopened: (f, t) => 'This incident opened again at ' + t(f.at) + '.',
            cause: 'The cause is not known.',
            timed: 'The answer is timed inside the admin server, so a busy server also makes it look slow.',
            lasts: (f) => 'One answer under the alarm line does not show that it will last.' +
                (num(f.clearAfter) ? ' The incident closes by itself after ' + count(f.clearAfter, 'minute') + ' without the alarm.' : ''),
            alarmAfter: (f, t) => 'The alarm was still seen at ' + t(f.at) + ', long after ' + (f.file ? 'the newest check' : 'this help last checked the database') + ', so that check does not show how it went on.',
            byHand: 'A System Admin can also look by hand: Visitor Data Archive shows the archive runs, and Audit Logs the exports.',
            restart: "Ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.",
            waiting: (f) => 'An archive is being prepared, or one has no end saved yet.' + (f.file ? '' : ' Try again in a moment.'),
            readings: (f, t) => 'The readings of this time are saved by ' + t(f.at) + '.' + (f.file ? '' : ' Try again then.'),
            unclear: (f) => 'The database is only checked ' + (f.every || 'from time to time') + ', so the checks that are kept do not show the order more exactly.',
            adminBlocked: 'The database is timed inside the admin server, so the slow answers may not come from MySQL.',
            unread: (f) => count(f.n, 'saved step') + ' could not be read.',
            // the incident file: the summary of a guide that nobody used, and the steps of an opening before the newest one
            unused: 'No step of the guide is saved for this incident.',
            earlier: (f) => 'An earlier opening' + (f.day ? ' on ' + f.day : '') + ' also has ' + count(f.n, 'saved step') + '.'
        },
        // what only part 7 of the incident file says. It can be read long after the steps, so it says so
        file: {
            title: 'What staff checked with the guide', found: 'What the checks found', steps: 'The steps, one by one', newest: 'The newest check of the database',
            then: 'Below, each step stands with its time and is told as it was then. Who pressed is written in Audit Logs only.',
            worst: (f) => 'The slowest answer that the alarm saw was ' + (num(f.ms) ? msText(f.ms) : 'not recorded') + '.',
            unusedNow: 'No step of the guide is saved for the newest opening of this incident.',
            noReading: 'No answer time of the database is saved with these steps.',
            saving: 'A step was still being worked on or saved when this was read, so it may be missing here.',
            cause: 'The cause was not confirmed.'
        }
    };

    // the words for one code. A code this page does not know still shows as a sentence, never as an empty line
    function say(list, code, facts, view) {
        const entry = own(WORDS, list) && own(WORDS[list], code) ? WORDS[list][code] : null;
        const text = typeof entry === 'function' ? entry(facts || {}, clockOf(view)) : entry;
        return typeof text === 'string' && text ? text : UNKNOWN;
    }

    // the runs or the jobs that a check of the records found
    const rowsOf = (c) => arr(c.key === 'archive' ? c.runs : c.key === 'exports' ? c.jobs : null);

    // One check as { v, tag, text, small }. It takes a bare check object, because the checks of a step that was not saved
    // are only in that step. g: the guide. v is 'lead', 'clear', 'said' or 'unknown', and the page colours the tag by it
    function checkLine(c, g, view) {
        const t = clockOf(view), key = c.key, name = say('check', key), ask = own(WORDS.ask, key) ? WORDS.ask[key] : name;
        const noResult = { v: 'unknown', tag: own(WORDS.tag, c.reason) ? WORDS.tag[c.reason] : WORDS.outcome.unknown, text: ask + ': ' + say('reason', c.reason), small: [] };
        if (own(WORDS.button, key)) {
            if (!own(WORDS[key], c.answer)) return noResult;
            const v = ['lead', 'clear'].includes(c.outcome) ? c.outcome : c.reason === 'staff' ? 'unknown' : 'said';
            // every sentence of an answer says that staff said it, so the tag of one that found nothing is the name of the step
            return { v, tag: v === 'lead' ? WORDS.outcome.lead : v === 'unknown' ? WORDS.tag.staff : v === 'said' ? say('outcome', c.outcome) : name, text: say(key, c.answer), small: [] };
        }
        const rows = rowsOf(c), job = key === 'exports';
        // several in a row with the same place get its sentence once, behind the last one, where that sentence fits them all
        const once = (row, next) => Boolean(next) && next.order === row.order && (job || own(WORDS.tag, row.order));
        const facts = rows.map((row, i) => (job ? say('kind', row.kind, { at: row.at }, view) : say('ended', row.ended, { start: row.start, end: row.end, readAt: c.readAt }, view)) +
            (row.order && !once(row, rows[i + 1]) ? ' ' + say('order', row.order, { job, quick: c.lastNormal }, view) : ''));
        const unclear = rows.some((row) => row.order === 'unclear') ? say('note', 'unclear', { every: everyText(g && g.every) }) : '';
        // a list that was cut holds only a part of the records, so its number is "at least"
        const cut = c.cut === true ? 'There were more records of this time than were read, so this is only a part of them.' : '';
        const more = num(c.count) && c.count > rows.length && rows.length ? (cut ? 'At least ' : '') + c.count + ' are recorded for this time, and ' + rows.length + ' of them are shown.' : '';
        const span = 'from ' + t(c.from) + ' to ' + t(c.to);
        if (c.outcome === 'lead') {
            let text = facts.join(' ');
            if (key === 'servers') text = 'The readings from inside the kiosk servers show that ' + join(arr(c.seen).map((code) => say('cause', code))) + '.' + (c.adminBlocked === true ? ' ' + WORDS.note.adminBlocked : '');
            if (key === 'pc') {
                const part = (code) => {
                    const [top, line] = [pct(c.highest && c.highest[code]), '(amber line ' + pct(c.lines && c.lines[code]) + ')'];
                    return say('over', code) + (arr(c.always).includes(code) ? ' was at or over its line the whole time, at most ' + top + ' ' + line : ' reached ' + top + ' at ' + t(c.highestAt && c.highestAt[code]) + ' ' + line);
                };
                text = 'The server PC was busy: ' + join(arr(c.over).map(part)) + '.';
            }
            const open = key === 'servers' && arr(c.notKnown).length ? 'Not known from the readings: whether ' + join(arr(c.notKnown).map((code) => say('cause', code))) + '.' : '';
            // another archive that is being prepared. A run that has no end saved yet says so itself
            const wait = c.waiting === true && !rows.some((row) => row.ended === 'not-saved') ? say('note', 'waiting', { file: Boolean(view && view.file) }) : '';
            return { v: 'lead', tag: WORDS.outcome.lead, text: text || UNKNOWN, small: [unclear, more, cut, open, wait] };
        }
        // recorded, but too late to have to do with the start: no lead, and not "nothing recorded" either
        if (c.outcome === 'clear' && rows.length) return { v: 'said', tag: WORDS.tag[rows.some((row) => row.order === 'during') ? 'during' : 'later'], text: facts.join(' '), small: [more] };
        if (c.outcome === 'clear') {
            // what the records held when they were read. A record can still be written later, and a sample is one moment
            const found = key === 'servers' ? ': in their own readings ' + span + ' no request waited for a database connection, and neither server was blocked, at a full core or restarted.'
                : key === 'pc' ? ': every sample that is recorded ' + span + ' was under the amber lines (CPU ' + pct(c.lines && c.lines.cpu) + ', memory ' + pct(c.lines && c.lines.memory) + ').'
                    : ': none was recorded ' + span + ' when the app looked' + (num(c.readAt) ? ' at ' + t(c.readAt) : '') + '.';
            return { v: 'clear', tag: WORDS.outcome.clear, text: name + found, small: [] };
        }
        const file = Boolean(view && view.file), later = key === 'servers' && num(c.retryAt) ? say('note', 'readings', { at: c.retryAt, file }, view) : '';
        return { ...noResult, small: [...facts, c.waiting === true ? say('note', 'waiting', { file }) : '', later] };
    }

    // One answer time with the time it was taken at. A reading without the process that took it is a regular health check,
    // which the guide did not take itself
    function figure(r, view) {
        const got = r.failed === true ? 'no answer in time, or an error' : r.failed === false && num(r.ms) ? msText(r.ms) : 'no usable answer';
        return (num(r.pid) ? 'The check at ' : 'The regular check at ') + clockOf(view)(r.at) + ': ' + got + '.';
    }

    const resultName = (res) => (own(WORDS.pace, res.pace) ? WORDS.pace[res.pace] : say('result', res.result)) + ':';
    const sameText = (res) => say('same', own(WORDS.pace, res.pace) ? 'pace' : res.after);
    // the result of a reading held against the one before it, as [result, what it means]
    function resultText(r, res, before, view) {
        const [was, is] = [say('band', res.before), say('band', res.after)];
        if (own(WORDS.pace, res.pace)) return [resultName(res), (before ? msText(before.ms) + ' at the check before and ' : '') + msText(r.ms) + ' at this one. ' + sameText(res)];
        return [resultName(res), res.result === 'unknown' ? say('pair', res.reason, { regular: !num(r.pid) || Boolean(before && !num(before.pid)), file: view.file })
            : res.result === 'same' ? is + ' both times. ' + sameText(res) : is + ' at this check, ' + was + ' at the one before.'];
    }
    const usualText = (ms) => (num(ms) ? 'Usual answer: ' + msText(ms) + '.' : 'The usual answer time is not recorded.');

    // A reading with the one before it: the result when there is one, both figures, the alarm line and the usual answer.
    // Without a result only the figures are shown, so the page never works out a result of its own. view.file: the
    // incident file can be read long after the check, and the line was worked out with the setting of that day. view.brief:
    // the newest answer and its result already stand in the first line of the panel. servers: the check of the servers, or nothing
    function readingHtml(r, res, before, more, servers, view) {
        if (!r) return '';
        const soft = (text) => (text ? '<p class="mt-soft">' + miEsc(text) + '</p>' : '');
        const told = res ? resultText(r, res, before, view) : null;
        const head = !told ? '' : view.brief && res.result !== 'unknown' ? '' : '<p><b>' + miEsc(told[0]) + '</b> ' + miEsc(told[1]) + '</p>';
        const lines = (num(r.line) ? 'Alarm line: ' + msText(r.line) + (view.file ? ' with the setting of that time.' : " with today's setting.") : 'The alarm line cannot be worked out for this incident.') +
            (view.brief && num(r.usual) ? '' : ' ' + usualText(r.usual));
        return '<div class="mt-walk-read">' + head + soft((res && before ? figure(before, view) + ' ' : '') + (view.brief ? '' : figure(r, view) + ' ') + lines) +
            (!res && own(WORDS.rounds, r.rounds) ? soft(WORDS.rounds[r.rounds]) : '') +
            // two checks that are not compared anyway get no second sentence about the clock
            (res && own(WORDS.clock, res.clock) && (res.clock === 'changed' || res.result !== 'unknown') ? soft(WORDS.clock[res.clock]) : '') +
            (head || !res || res.result !== 'same' ? '' : soft(sameText(res))) + more.map(soft).join('') +
            // the servers matter for this figure only when their check found something or has no result
            soft(servers && servers.outcome !== 'clear' && servers.reason !== 'not-asked' ? WORDS.note.timed : '') + '</div>';
    }

    // more: what else is said about a check, by its key. What holds for two checks of the list stands at the first one
    const listHtml = (checks, g, view, more = {}) => {
        const told = new Set(['']);
        return checks.length ? '<ul class="mt-inv-list mt-walk-list">' + checks.map((c) => {
            const line = checkLine(c, g, view);
            const small = [...line.small, own(more, c.key) ? more[c.key] : ''].filter((text) => text && !told.has(text) && told.add(text));
            return '<li data-v="' + line.v + '"><span class="mt-inv-here">' + miEsc(line.tag) + '</span>' + miEsc(line.text) + small.map((text) => '<small>' + miEsc(text) + '</small>').join('') + '</li>';
        }).join('') + '</ul>' : '';
    };

    const serversOf = (checks) => arr(checks).find((c) => c.key === 'servers');
    // what a step says about the archive and about waiting requests, under its reading
    const after = (step, view) => [step.archive ? say('archive', step.archive.code, step.archive, view) : '', step.waits ? say('waits', step.waits.code, step.waits, view) : ''];
    const lastRead = (steps) => arr(steps).filter((step) => step.reading).pop() || null;

    // The sentences that the panel and the incident file both show. named: with the time the incident opened, and in the
    // file with its day
    const slowText = (guide, named, view) => {
        const n = guide.summary.slowInRow, day = named && view.file && view.day ? view.day(guide.opening) : '';
        return (num(n) && n > 0 ? 'Confirmed: at least ' + count(n, 'database check') + ' in a row ' + (n === 1 ? 'was' : 'were') + ' slow' : 'How many database checks in a row were slow is not recorded') +
            (named ? ', and the incident opened ' + (guide.summary.reopened === true ? 'again ' : '') + (day ? 'on ' + day : 'at ' + clockOf(view)(guide.opening)) : '') + '.';
    };
    // when the slow answers began, as the first press found it. Before that press there is nothing to say here
    function beganText(a, view) {
        const t = clockOf(view);
        if (!a) return '';
        if (!num(a.firstSlow)) return 'When the slow answers began is not known: ' + (a.reason === 'unreadable' ? 'the saved checks could not be read completely.' : 'the checks that are kept do not show it.');
        if (num(a.lastNormal) && a.exact === true) return 'The slow answers began between ' + t(a.lastNormal) + ' and ' + t(a.firstSlow) + '.';
        return 'The first slow check that is known was at ' + t(a.firstSlow) + '. ' + (num(a.lastNormal) ? 'The last check that was not slow was at ' + t(a.lastNormal) + ', and there is no usable check in between'
            : a.reason === 'unreadable' ? 'Older checks could not be read' : 'The checks that are kept do not show the last check before it that was not slow') + ', so the start is not known more exactly.';
    }
    // "The records do not explain it" only when each of the four record checks was made and found nothing
    const noLead = (leads, clear) => !leads.length && RECORDS.every((key) => clear.some((c) => c.key === key));
    const leadsText = (leads) => (leads.length ? count(leads.length, 'possible cause') + ' so far. That is not proof.' : '');
    function sumText(s) {
        const leads = arr(s.leads), clear = arr(s.clear), without = arr(s.notKnown).filter((c) => RECORDS.includes(c.key) && c.reason !== 'not-asked').length;
        return [leadsText(leads),
            without ? count(without, 'check of the records', 'checks of the records') + ' gave no result. ' + WORDS.note.nothingRan : '',
            noLead(leads, clear) ? WORDS.note.noLead : ''].filter(Boolean).join(' ');
    }
    // the newest reading with the one before it, and what the checks since then say. '' when no step has a reading
    function newestHtml(guide, view, told = {}) {
        const s = { ...guide.summary, ...told }, steps = arr(s.steps), read = lastRead(steps), before = read && lastRead(steps.slice(0, steps.indexOf(read)));
        if (!read) return '';
        // "under the alarm line" is only said from a code of the rules
        return readingHtml(read.reading, read.result, before && before.reading, [...after(s, view), num(s.alarmAfter) ? say('note', 'alarmAfter', { at: s.alarmAfter, file: view.file }, view) : '',
            s.band === 'under' && guide.closed !== true ? lastsText(guide, read) : ''], serversOf([...arr(s.leads), ...arr(s.notKnown)]), view);
    }
    const blindText = (s) => 'The app keeps no record of these, so none of them is ruled out: ' + join(arr(s.blindSpots).map((code) => say('blindSpots', code))) + '.';
    // the steps that are not offered, those with the same reason together
    const leftOutTexts = (steps) => [...new Set(arr(steps).map((step) => step.reason))].map((reason) =>
        join(arr(steps).filter((step) => step.reason === reason).map((step) => say('check', step.key))) + ': left out, because ' + say('leftOut', reason) + '.');

    // The first line of the panel: how the database answered at the newest check, or how the incident closed, or what the
    // alarm saw while there is no check yet. As [the result, the sentence]
    function stateText(guide, view) {
        const s = guide.summary, t = clockOf(view), step = lastRead(s.steps), r = step && step.reading, res = step && step.result;
        if (guide.closed === true) return ['', say('closing', s.closing, { closedAt: s.closedAt, clearAfter: guide.clearAfter }, view)];
        if (!r) return ['', slowText(guide, true, view) + ' ' + WORDS.note.cause];
        const when = ' when this help last checked it, at ' + t(r.at);
        return [res && res.result !== 'unknown' ? resultName(res) : '',
            r.failed === true ? 'The database did not answer' + when + '.'
                : r.waited === true ? 'The database answered' + when + ', but the questions of the app had to wait, for example for a lock.'
                    : r.failed !== false || !num(r.ms) ? 'The database gave no usable answer' + when + '.'
                        : 'The database ' + (s.band === 'under' ? 'was under the alarm line' : s.band === 'slow' ? 'was slow' : 'answered') + when + ': ' + msText(r.ms) + (num(r.usual) ? ', usually ' + msText(r.usual) : '') + '.'];
    }
    // The next step in words, as { title, text, dont }. The panel draws them
    function stepWords(guide, view) {
        const s = guide.summary, n = guide.next, read = lastRead(s.steps), names = (keys, list) => join(arr(keys).filter((key) => own(WORDS[list], key)).map((key) => WORDS[list][key]));
        const over = guide.closed === true || s.band === 'under';
        if (!(guide.stepsLeft > 0)) return { ...WORDS.stop.full, text: WORDS.refusal.full + (over ? '' : ' ' + WORDS.note.toIt), dont: '' };
        if (n.next === null) return { ...WORDS.stop.none, text: s.band === 'under' && guide.closed !== true ? lastsText(guide, read) : '', dont: '' };
        const entry = own(WORDS.next, n.next) ? WORDS.next[n.next] : { title: UNKNOWN };
        const facts = {
            closed: guide.closed === true, over, at: read ? read.reading.at : null, regular: n.regular, around: s.asked && num(s.asked.firstSlow) ? s.asked.firstSlow : guide.opening, mysql: guide.mysql, slow: s.band === 'slow',
            first: names(n.askFirst, 'first'), archive: arr(n.askFirst).includes('archive'), names: names(HOLDS.filter((key) => arr(n.again).includes(key)), 'name')
        };
        const put = (text) => (typeof text === 'function' ? text(facts, clockOf(view)) : text) || '';
        return { title: put(entry.title), text: put(entry.text), dont: put(entry.dont) };
    }
    // the same in one line, which screen readers say after a press
    function nextText(guide, view) {
        const { title, text, dont } = stepWords(guide, view);
        return [title + (/[.?]$/.test(title) ? '' : '.'), text, dont].filter(Boolean).join(' ');
    }
    // without regular checks no incident closes by itself
    const lastsText = (guide, read) => say('note', 'lasts', { clearAfter: read && read.reading.rounds === 'stopped' ? null : guide.clearAfter });
    // The record checks that found nothing, in one line, each with the time it looked at. Records say that nothing is
    // recorded, and readings that nothing in them stands out
    function clearText(checks, view) {
        const t = clockOf(view), part = (keys) => join(checks.filter((c) => keys.includes(c.key)).map((c) => say('check', c.key) + ' (' + t(c.from) + ' to ' + t(c.to) + ')'));
        const [rows, readings] = [part(['archive', 'exports']), part(['servers', 'pc'])];
        return [rows ? 'Nothing recorded: ' + rows + '.' : '', readings ? 'Nothing unusual in the readings: ' + readings + '.' : ''].filter(Boolean).join(' ');
    }
    // a guide that draws no steps, in one line
    const offText = (guide) => (guide.refused || guide.v === VERSION ? (own(WORDS.refused, guide.refused) ? WORDS.refused[guide.refused] : WORDS.refused.error) : WORDS.note.newer);

    // What is known so far in a few rows, as [kind, text, small print, sign]: the newest answer of the database, two possible
    // causes, what ran but not when it began, what is not known, and what found nothing. The rest stands under "All checks"
    const FOUND_ICON = { lead: 'clock', clear: 'tick', unknown: 'minus', said: 'clock' };
    const firstOf = (text) => (/^.*?[.?](?= |$)/.exec(text) || [text])[0];
    function foundRows(guide, view) {
        const s = guide.summary, t = clockOf(view), read = lastRead(s.steps), r = read && read.reading, res = read && read.result;
        const leads = arr(s.leads), unknown = arr(s.notKnown).filter((c) => c.reason !== 'not-asked'), clear = arr(s.clear).filter((c) => RECORDS.includes(c.key) && !rowsOf(c).length);
        const names = (checks) => join(checks.map((c) => say('name', c.key))) + '.';
        const newest = () => {
            if (guide.closed === true) {
                const text = say('closing', s.closing, { closedAt: s.closedAt, clearAfter: guide.clearAfter }, view), first = firstOf(text);
                return ['said', first, text.slice(first.length).trim()];
            }
            if (!r) return ['lead', num(s.slowInRow) && s.slowInRow > 0 ? slowText(guide, true, view) : 'The database was slow when this incident opened at ' + t(guide.opening) + '.', WORDS.note.cause];
            const small = [res && res.result !== 'unknown' ? resultName(res).replace(/:$/, '.') : '', num(r.usual) ? 'Usually ' + msText(r.usual) + '.' : ''].filter(Boolean).join(' ');
            if (r.failed === true) return ['lead', 'The database did not answer at ' + t(r.at) + '.', small];
            if (r.waited === true) return ['lead', 'The database answered at ' + t(r.at) + ', but the questions of the app had to wait, for example for a lock.', small];
            if (r.failed !== false || !num(r.ms)) return ['unknown', 'The check at ' + t(r.at) + ' gave no usable answer.', small];
            return [s.band === 'under' ? 'clear' : s.band === 'slow' ? 'lead' : 'said', 'The database took ' + msText(r.ms) + ' at ' + t(r.at) + '.', small];
        };
        // one sentence for a check, and how many of its runs are only listed below
        const row = (kind, c, small, more) => [kind, firstOf(checkLine(c, guide, view).text), small + '.' + (more > 0 ? ' ' + count(more, 'more', 'more') + ' below.' : '')];
        const others = (c) => Math.max(0, (rowsOf(c) || []).length - 1);
        const causes = leads.slice(0, 2).map((c, i) => [...row('lead', c, WORDS.outcome.lead, others(c) + (i === 1 ? leads.length - 2 : 0)), 'search']);
        const beside = arr(s.clear).filter((c) => RECORDS.includes(c.key) && rowsOf(c).length).map((c) => row('said', c, checkLine(c, guide, view).tag, others(c)));
        return [newest(), ...causes, ...beside, ...(unknown.length ? [['unknown', 'Not known: ' + names(unknown), unknown.some((c) => RECORDS.includes(c.key)) ? WORDS.note.nothingRan : '']] : []),
            ...(clear.length ? [['clear', 'Nothing found: ' + names(clear), noLead(leads, arr(s.clear)) ? WORDS.note.noLead : '']] : [])];
    }

    // whether the guide draws its own steps. Only then does it stand in the place of the list "What to try"
    const isFull = (guide) => Boolean(guide) && typeof guide === 'object' && !guide.refused && guide.v === VERSION &&
        Boolean(guide.summary) && typeof guide.summary === 'object' && Boolean(guide.next) && typeof guide.next === 'object';
    // a step that was not saved for sure is in the saved steps after all once one of them has its time and its kind
    const isSaved = (guide, step) => Boolean(step) && isFull(guide) && arr(guide.summary.steps).some((had) => had.at === step.at && had.did === step.did);

    // The HTML of the guide for the fault panel. guide: the guide object of the incident, as the server sent it.
    // view: { now, clock(ms), sending, unsaved, notice, local }
    //   sending: the data-act of the press that is on its way, 'other' for a press of another incident, or null
    //   unsaved: { saved, step } of a press that got its results but was not saved for sure, or null
    //   notice:  { code, ... } of a press that was refused, or null
    //   local:   'local' while the page shows that the database does not answer, 'silent' when the server went silent after that, else false
    // Gives the parts of the fault panel: next (one step at a time, with its buttons), found (what is known so far, in a few
    // rows) and all (every check with its times and limits, folded). note: the one grey line of a guide that draws no steps,
    // or what the server said to the last press. All '' for an incident without a guide, so the panel stays as it is.
    function panel(guide, view) {
        view = view || {};
        // what the server said to the last press. An incident that lost its guide with that answer still shows it
        const told = view.notice ? say('refusal', view.notice.code, view.notice, view) : '';
        const note = told ? '<p class="mt-walk-note">' + miEsc(told) + '</p>' : '';
        const parts = (more) => ({ next: '', found: '', all: '', note: '', ...more });
        if (!guide || typeof guide !== 'object') return parts({ note });
        const p = (text, cls) => (text ? '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + miEsc(text) + '</p>' : '');
        const soft = (text) => p(text, 'mt-soft');
        // a guide that draws no steps is one grey line under what the panel shows anyway
        if (!isFull(guide)) return parts({ note: p(offText(guide), 'mt-soft mt-gap') });
        const s = guide.summary, n = guide.next;
        const t = clockOf(view), used = s.used === true, closed = guide.closed === true, full = !(guide.stepsLeft > 0), steps = arr(s.steps);
        const leads = arr(s.leads), clear = arr(s.clear), notKnown = arr(s.notKnown).filter((c) => c.reason !== 'not-asked');
        const answers = full ? [] : arr(n.answers).filter((key) => own(WORDS.button, key));

        // no button while another press is out, no step can be saved or the database does not answer. A wait after a
        // check that failed only holds back the presses that time the database
        // a load in the middle of this page's own press of the incident also says pressing, and that is no other press
        const hold = guide.pressing === true && (!view.sending || view.sending === 'other') ? WORDS.note.pressing : full ? WORDS.refusal.full : view.local ? WORDS.note[view.local] : '';
        const wait = !closed && num(guide.readingAt) && !(view.shownFor >= guide.waitMs) ? say('refusal', 'wait', { retryAt: guide.readingAt }, view) : '';
        // While a press is out the buttons stay in the tab order, so the reader keeps the place: they are only marked
        // as not available, and press() sends nothing
        const button = (act, label, main, reads, more) => (hold || (reads && wait) ? '' : '<button type="button" class="mt-btn' + (main ? ' is-main' : '') + '" data-act="' + act + '"' + (more || '') +
            (view.sending ? ' aria-disabled="true"' : '') + '>' + miEsc(view.sending !== act ? label : act.indexOf('guide-answer-') === 0 ? 'Saving' : 'Checking') + '</button>');
        const row = (buttons) => (buttons.join('') ? '<div class="mt-btns">' + buttons.join('') + '</div>' : '');
        const answerRow = (key, but) => row(Object.keys(WORDS.button[key]).filter((answer) => answer !== but)
            .map((answer) => button('guide-answer-' + key + '-' + answer, WORDS.button[key][answer], false, false, ' data-key="' + key + '" data-answer="' + answer + '"')));
        const tryAgain = (main) => button('guide-checks', 'Try these again', main, false);

        // the box can take the focus, for a reader whose button is gone with the answer
        const u = view.unsaved, unsaved = Boolean(u && u.step && u.saved !== 'yes' && !isSaved(guide, u.step)), step = stepWords(guide, view);
        // a closed incident with nothing left to do or to answer gets one grey line in place of the box
        const over = closed && (full || n.next === null) && !answers.length && !unsaved;
        // after the closing nothing has to be done any more: what the help still offers is optional
        const extra = closed && !over, topic = extra ? 'Optional' : 'Your next step';
        let html = '<div class="' + (over ? '' : extra ? 'mt-go is-extra ' : 'mt-go ') + 'mt-walk" tabindex="-1" role="group" aria-label="' + (extra ? 'Optional, this incident is closed' : topic) + '">' + (over ? soft(nextText(guide, view)) : p(topic, 'mt-go-k'));
        if (unsaved) {
            // what it says about the archive stands beside the archive, as below
            const about = u.step.archive && arr(u.step.checks).some((c) => c.key === 'archive' && c.outcome === 'lead') ? say('archive', u.step.archive.code, u.step.archive, view) : '';
            html += '<div class="mt-walk-unsaved"><p><b>' + miEsc(say('saved', u.saved)) + '</b> ' + miEsc(say('did', u.step.did) + ' at ' + t(u.step.at) + '.') + '</p>' +
                readingHtml(u.step.reading, u.step.result, (lastRead(steps) || {}).reading, after(about ? { ...u.step, archive: null } : u.step, view), serversOf(u.step.checks), view) + listHtml(arr(u.step.checks), guide, view, { archive: about }) + '</div>';
        }

        // the next step with its buttons, one at a time
        const question = full ? null : n.next === 'asked-restart' ? 'restart' : own(WORDS.button, n.next) ? n.next : null;
        html += over ? '' : p(step.title, 'mt-go-q') + p(step.text, 'mt-go-why');
        // before a restart, what to make sure of stands above how it is done
        const first = n.next === 'restart' ? p(step.dont, 'mt-go-dont') : '';
        html += first;
        // the sentence of the playbook, with its bold parts
        if (question && n.next === 'restart') html += '<p class="mt-go-why">' + (typeof guide.restartStep === 'string' && guide.restartStep ? incidentStepHtml(guide.restartStep) : miEsc(WORDS.note.restart)) + '</p>';
        if (question) html += answerRow(question);
        // the way to the file saves nothing, so nothing holds it back
        const file = n.next === 'to-it' || (full && !closed && s.band !== 'under') ? '<button type="button" class="mt-btn is-main" data-act="file">Open the incident file</button>' : '';
        html += row([file, n.next === 'start' ? button('guide-checks', 'Start the checks', !closed, true) : n.next === 'retry' ? tryAgain(!closed) : '', n.recheck === true ? button('guide-recheck', CHECK_AGAIN, !question && !['retry', 'to-it'].includes(n.next), true) : '']);
        // Under the buttons, where the reader pressed: what the server said to the last press, then why a button is
        // missing or cannot be used while a press is out. A sentence that both would say stands once
        html += (told !== (hold || wait) ? note : '') + soft((full ? '' : hold) || wait || (!view.sending ? '' : view.sending === 'other' ? WORDS.note.other : WORDS.note.sending));
        if (!first) html += p(step.dont, 'mt-go-dont');
        // a question that can still be answered while another step comes first
        if (answers.includes('restart') && question !== 'restart') html += '<div class="mt-go-later">' + p(WORDS.later.restart) + answerRow('restart') + '</div>';
        if (answers.includes('backup') && n.next !== 'backup') html += '<div class="mt-go-later">' + p(WORDS.later.backup) + answerRow('backup', 'not-found-out') + '</div>';
        const next = html + '</div>';

        // All checks: the state in one line, then what may be behind it, what has no result, and what found nothing
        const [result, state] = stateText(guide, view);
        html = '<p>' + (result ? '<b>' + miEsc(result) + '</b> ' : '') + miEsc(state) + '</p>';
        html += soft([used && s.reopened === true ? say('note', 'reopened', { at: guide.opening }, view) : '', ...earlier(guide, view).slice(-1)].filter(Boolean).join(' '));
        if (question && own(WORDS.why, question) && n.next !== 'asked-restart') html += soft('Why this step: ' + say('why', question));
        if (n.next === 'to-it') html += leftOutTexts(n.leftOut).map(soft).join('');
        html += soft(beganText(s.asked, view));
        html += p(noLead(leads, clear) ? WORDS.note.noLead : leadsText(leads));
        // what the checks say about the archive stands beside it
        const archive = s.archive && leads.some((c) => c.key === 'archive') ? say('archive', s.archive.code, s.archive, view) : '';
        html += listHtml(leads, guide, view, { archive });
        const unread = notKnown.filter((c) => c.reason === 'unreadable' && RECORDS.includes(c.key)), rest = notKnown.filter((c) => !unread.includes(c));
        // An archive that still runs is asked again by "Check the database again", so it only stands here when that button
        // is not offered, as for a closed incident
        const again = arr(n.again).filter((key) => !(n.recheck === true && [...leads, ...clear].some((c) => c.key === key))), others = again.filter((key) => !unread.some((c) => c.key === key));
        const byHand = again.some((key) => ['archive', 'exports'].includes(key)) ? ' ' + WORDS.note.byHand : '';
        if (unread.length) {
            html += p('Could not be read: ' + join(unread.map((c) => say('check', c.key))) + '. ' + WORDS.note.nothingRan + (unread.length < RECORDS.length ? ' The other checks went on.' : '') + ' Try again in a minute.' + byHand);
        }
        html += listHtml(rest, guide, view);
        if (others.length) html += soft('These can be tried again: ' + join(others.map((key) => say('check', key))) + '.' + (unread.length ? '' : byHand));
        const empty = clear.filter((c) => RECORDS.includes(c.key) && !rowsOf(c).length);
        html += soft(clearText(empty, view));
        // the first saved answer counts, as in the rules
        const restart = steps.flatMap((step) => arr(step.checks)).find((c) => c.key === 'restart');
        html += listHtml([...clear.filter((c) => !empty.includes(c)), ...(restart ? [restart] : [])], guide, view);
        html += newestHtml(guide, { ...view, brief: !closed }, archive ? { archive: null } : {});
        if (used) html += soft(blindText(s));
        const unreadable = s.unread > 0 ? soft(say('note', 'unread', { n: s.unread })) : '';
        html += unreadable;
        const more = again.length && n.next !== 'retry' ? row([tryAgain(false)]) : '';
        return parts({
            next, found: '<h4>' + (closed ? 'What was found' : 'Found so far') + '</h4><ul class="mt-known-list">' + foundRows(guide, view).map(([v, text, small, icon]) => '<li data-v="' + v + '">' + uiIcon(icon || FOUND_ICON[v], 13) +
                '<span>' + miEsc(text) + (small ? '<small>' + miEsc(small) + '</small>' : '') + '</span></li>').join('') + '</ul>' + more,
            all: '<details class="mt-proc mt-all"><summary>' + (used ? 'All checks and their times' : 'How this help works') + '</summary><div class="mt-walk-all">' + (used ? html : earlier(guide, view).slice(-1).map(soft).join('') + unreadable) + soft(WORDS.note.rules) + '</div></details>'
        });
    }

    // the lines of the incident file about the openings before the newest one. view.day(ms) writes a day
    function earlier(guide, view) {
        const others = guide && guide.summary && guide.summary.others && typeof guide.summary.others === 'object' ? guide.summary.others : {};
        return Object.keys(others).map(Number).filter((start) => num(start) && others[start] > 0).sort((a, b) => a - b)
            .map((start) => say('note', 'earlier', { n: others[start], day: view && typeof view.day === 'function' ? view.day(start) : '' }));
    }

    // One saved step of the incident file: what staff did, and what came out of it. Of the checks only their tags stand
    // here, because the list above has the result that counts, and what was said about the archive and the waits is under
    // the newest check, because a later step can have changed it. The dot is grey, because green would read as a good result
    function stepHtml(step, before, guide, view) {
        const r = step.reading, checks = arr(step.checks).map((c) => ({ c, line: checkLine(c, guide, view) }));
        const results = checks.filter(({ c }) => !own(WORDS.button, c.key)).map(({ c, line }) => say('check', c.key) + ': ' + line.tag + '.').join(' ');
        const lines = [r ? figure(r, view) + (step.result ? ' ' + resultText(r, step.result, before, view).join(' ') : own(WORDS.rounds, r.rounds) ? ' ' + WORDS.rounds[r.rounds] : '') : '',
            results, ...checks.filter(({ c }) => own(WORDS.button, c.key)).map(({ line }) => line.text)];
        return '<li class="is-none"><i></i><time>' + miEsc(clockOf(view)(step.at)) + '</time><span>' + miEsc(say('did', step.did)) + lines.filter(Boolean).map((text) => '<small>' + miEsc(text) + '</small>').join('') + '</span></li>';
    }

    // Part 7 of the incident file: what the saved steps of the newest opening hold, in the words of the panel. '' for an
    // incident without a guide. view: { clock(ms), day(ms) }. It has no button, shows no step that was not saved, and names
    // nobody. It always ends with the sentence that the cause was not confirmed
    function filePart(guide, view) {
        if (!guide || typeof guide !== 'object') return '';
        view = { ...view, file: true };
        const p = (text) => '<p>' + miEsc(text) + '</p>', soft = (text) => (text ? '<p class="mt-soft">' + miEsc(text) + '</p>' : ''), title = (key) => '<h5>' + miEsc(WORDS.file[key]) + '</h5>';
        const wrap = (inner) => '<div class="mt-file-wide"><section class="mt-fsec mt-inv mt-checked"><h4><i>7</i>' + miEsc(WORDS.file.title) + '</h4>' + inner + '</section></div>';
        if (!isFull(guide)) return wrap(soft(offText(guide)));
        const s = guide.summary, steps = arr(s.steps), others = earlier(guide, view), sure = s.confirmed || {};
        // steps that are not shown, whatever the reason: a file that leaves them out must not read as complete
        const missing = [s.unread > 0 ? say('note', 'unread', { n: s.unread }) : '', guide.pressing === true ? WORDS.file.saving : ''].filter(Boolean);
        const rest = [...missing, ...others].map(soft).join('');
        if (s.used !== true) return wrap((missing.length ? '' : soft(others.length ? WORDS.file.unusedNow : WORDS.note.unused)) + rest);
        const facts = [arr(sure.seen).length ? join(arr(sure.seen).map((code) => say('cause', code))) + '.' : '', ...arr(sure.archives).map((run) => miLower(say('ended', 'known', run, view)))].filter(Boolean);
        return wrap(p(slowText(guide, true, view) + ' ' + say('file', 'worst', { ms: s.worst }) + ' ' + usualText(s.usual)) + facts.map((text) => p('Confirmed: ' + text)).join('') +
            (guide.closed === true ? p(say('closing', s.closing, { closedAt: s.closedAt, clearAfter: guide.clearAfter }, view)) : '') + soft(beganText(s.asked, view)) +
            title('found') + soft(sumText(s)) + listHtml([...arr(s.leads), ...arr(s.notKnown), ...arr(s.clear)], guide, view) + soft(blindText(s)) + leftOutTexts(s.leftOut).map(soft).join('') +
            title('steps') + soft(WORDS.file.then) + '<ul class="mt-log is-steps">' + steps.map((step, i) => stepHtml(step, (lastRead(steps.slice(0, i)) || {}).reading, guide, view)).join('') + '</ul>' +
            title('newest') + (newestHtml(guide, view) || soft(WORDS.file.noReading)) + rest + '<p class="mt-gap"><b>' + miEsc(WORDS.file.cause) + '</b></p>');
    }

    // The presses. From here down the file asks the server and reads the clock, for the three routes of the guide only.
    // Every wait is counted on performance.now(): the clock of a PC can be set, and a press must not wait for hours then
    const LIMIT_MS = 18000; // for one press. The server ends it after 15 seconds (PRESS_MS in guide.js)
    const QUIET_MS = 600; // after an answer was drawn: a double click must not answer the question that comes next
    const AGAIN_MS = 5000; // between two loads of the incident while a press or a save is still out
    // out: the press that is on its way, one at a time for the whole page. newest: the guide of the last answer to a press
    // shown: since when a guide is on this page
    const st = { out: null, unsaved: new Map(), notice: new Map(), newest: new Map(), shown: new WeakMap(), quiet: 0, timer: 0 };
    // a refusal about something that is still running. It ends when the incident was loaded again and no press is out
    const running = (n) => Boolean(n) && (n.code === 'busy' || (n.code === 'wait' && !num(n.retryAt)));

    // a number that is no date gives no words, and the guide then says that the time is not recorded
    const clockText = (ms) => (Number.isNaN(new Date(ms).getTime()) ? '' : miClock(new Date(ms).toISOString()));
    const viewOf = (key, guide) => ({
        shownFor: guide && st.shown.has(guide) ? performance.now() - st.shown.get(guide) : 0, clock: clockText,
        // an incident can open again within the hour, so an earlier opening has its time too
        day: (ms) => (clockText(ms) ? new Date(ms).toLocaleDateString('en-SG', { day: 'numeric', month: 'long' }) + ' at ' + maintenanceVerdict.when(ms, ms) : ''),
        sending: st.out ? (st.out.key === key ? st.out.act : 'other') : null,
        unsaved: st.unsaved.get(key) || null, notice: st.notice.get(key) || null,
        // only while the page shows that the database does not answer. In its other states a press is left to the server
        local: mt.localMode === 'down' && (mt.silent ? 'silent' : 'local')
    });

    // the guide of an answer goes into the detail of the incident, read as the page reads it (miData keeps one object in both stores)
    function put(key, guide) {
        miData(key).guide = guide;
        st.newest.set(key, guide);
    }

    // While a press of someone else or a save is still out, the incident is loaded again, so the buttons come back by themselves
    function again(key) {
        // not in the middle of this page's own press: such a load would only show the lock of that press
        if (!st.timer) st.timer = setTimeout(() => { st.timer = 0; if (!st.out) loadIncidentDetail(key); }, AGAIN_MS);
    }

    // Draws the page again, and nothing more for a reader who went elsewhere meanwhile. A reader whose button is gone
    // with the answer is put at the start of the guide, and the page does not jump. answered: what the server said to
    // the press, or else the buttons of the step that came with the answer, is brought into view by the shortest way.
    // begun: that answer was the one to "Start the checks", so a button with its request now is "Try these again"
    function paint(answered, begun) {
        const was = document.activeElement, held = Boolean(was && was.dataset && String(was.dataset.act).indexOf('guide-') === 0), y = window.scrollY;
        mtIncidentsRepaint();
        if (!held) return;
        // a narrow window scrolls as a whole, and the browser moves it when the line about the wait comes in: the pressed button keeps its place
        if (!answered && window.scrollY !== y) window.scrollTo(window.scrollX, y);
        const is = document.activeElement, box = document.querySelector('.mt-walk'), rows = box ? box.querySelectorAll('.mt-btns') : [];
        if (box && (begun || !(is && is.dataset && is.dataset.act))) box.focus({ preventScroll: true });
        const show = answered ? document.querySelector('.mt-walk-note') || rows[0] : null;
        if (show) show.scrollIntoView({ block: 'nearest' });
    }

    // A load that was asked before the answer of a press can arrive after it, with an older guide: one of an earlier
    // opening, or one with more steps left for the same opening. The guide of the answer stays then
    function newestGuide(key, data) {
        const kept = st.newest.get(key), g = data ? data.guide : null;
        if (g && kept && (g.opening < kept.opening || (g.opening === kept.opening && g.stepsLeft > kept.stepsLeft))) data.guide = kept;
        if (g && !st.shown.has(data.guide)) st.shown.set(data.guide, performance.now());
        return data ? data.guide : null;
    }

    // part 7 of the incident file, from the same guide as the fault panel. data: the detail of the incident from miData()
    function file(id, data) {
        const { clock, day } = viewOf(String(id)), guide = newestGuide(String(id), data), dayOf = (ms) => new Date(ms).toDateString();
        // the first line names the day of the opening, so only a time of another day has its day beside it
        return filePart(guide, { day, clock: (ms) => (dayOf(ms) === dayOf(guide.opening) ? maintenanceVerdict.when(ms, ms) : clock(ms)) });
    }

    // whether somebody is using this help: a step is saved, or a press is out or got no clear answer
    function begun(id, data) {
        const key = String(id), guide = data ? data.guide : null;
        return isFull(guide) && (guide.summary.used === true || st.notice.has(key) || Boolean(st.out && st.out.key === key));
    }

    // the parts of the guide for the fault panel, with what this page knows about its presses. data: the incident's detail from miData()
    function parts(id, data) {
        const key = String(id);
        const guide = newestGuide(key, data), u = st.unsaved.get(key), n = st.notice.get(key);
        // the step of a press is not shown under another opening
        if (u && isFull(guide) && guide.opening !== u.opening) st.unsaved.delete(key);
        if (running(n) && guide !== n.had && !(guide && guide.pressing === true)) st.notice.delete(key);
        if ((guide && guide.pressing === true) || running(st.notice.get(key))) again(key);
        return panel(guide, viewOf(key, guide));
    }

    // The answer of a press, for the incident it was asked for. got: { status, body }, or null when no answer came
    function take(key, got) {
        const status = got ? got.status : 0, body = (got && got.body) || {};
        if (status === 200 && body.guide) {
            // The step of this press, in the place of the one before. The panel draws it only while it is not saved for sure
            st.unsaved.set(key, { saved: body.saved, step: body.step, opening: body.guide.opening });
            put(key, body.guide);
        } else if (body.code) {
            if ('guide' in body) put(key, body.guide);
            st.notice.set(key, { code: body.code, reason: body.reason, since: body.since, saving: body.saving, retryAt: body.retryAt, had: miData(key).guide });
        } else if (status >= 400 && status < 500) {
            // refused before the press began. After a 401 the page signs the admin out by itself (core.js)
            if (status !== 401) showNotification(typeof body.error === 'string' && body.error ? body.error : 'The server refused the request (' + status + ').', 'error');
        } else {
            st.notice.set(key, { code: 'no-answer' });
            loadIncidentDetail(key);
        }
        st.quiet = performance.now() + QUIET_MS;
        paint(true, Boolean(status === 200 && body.step && body.step.did === 'start'));
        speak(spoken(key));
    }

    // The line for screen readers in the head of the panel. It is always on the page, because a reader may not hear a line
    // that comes in together with its words. After a press it says the next step, or why nothing was done
    function speak(text) {
        const line = document.getElementById('mt-f-say');
        if (line) line.textContent = text;
    }
    function spoken(key) {
        const { guide } = miData(key), view = viewOf(key, guide);
        if (view.notice) return say('refusal', view.notice.code, view.notice, view);
        return !isFull(guide) ? '' : (view.unsaved && view.unsaved.saved !== 'yes' ? say('saved', view.unsaved.saved) + ' ' : '') + (guide.next.next === null ? '' : 'Next step: ') + nextText(guide, view);
    }

    async function send(key, act, body) {
        st.out = { key, act };
        st.notice.delete(key);
        speak('');
        paint(false);
        const id = encodeURIComponent(key);
        const url = act === 'guide-checks' ? `/api/admin/maintenance/guide/${id}/checks` : act === 'guide-recheck' ? `/api/admin/maintenance/guide/${id}/recheck` : `/api/admin/maintenance/guide/${id}/answer`;
        const stop = typeof AbortController === 'function' ? new AbortController() : null;
        let timer = 0;
        // after the time limit the press ends as one without an answer, and an answer that comes later is never used
        const late = new Promise((resolve) => { timer = setTimeout(() => { resolve(null); if (stop) stop.abort(); }, LIMIT_MS); });
        const asked = (async () => {
            const res = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(stop ? { signal: stop.signal } : {}) });
            return { status: res.status, body: await res.json().catch(() => null) };
        })().catch(() => null);
        const got = await Promise.race([asked, late]);
        clearTimeout(timer);
        st.out = null;
        take(key, got);
    }

    // A click on a button in the fault panel. true when the button is one of the guide's, whether or not a request went
    // out. Nothing is sent while a press is out, right after an answer was drawn, or for a button that would not be
    // drawn at this moment: what marks a button as not available only arrives with the next paint
    function press(id, el) {
        const act = el && el.dataset ? String(el.dataset.act) : '';
        if (act.indexOf('guide-') !== 0) return false;
        const key = String(id), data = miData(key), guide = data ? data.guide : null;
        if (st.out || performance.now() < st.quiet || !Object.values(panel(guide, viewOf(key, guide))).join('').includes(' data-act="' + act + '"')) return true;
        send(key, act, act.indexOf('guide-answer-') === 0 ? { opening: guide.opening, key: el.dataset.key, answer: el.dataset.answer } : { opening: guide.opening });
        return true;
    }

    return { VERSION, UNKNOWN, WORDS, say, checkLine, isFull, isSaved, panel, earlier, filePart, parts, begun, file, press };
})();
// <Jun Kai end>
