// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Section 3 of the incident file, "What visitors met", and the proof from visitors in section 2, "How it ended". The
// server counts both (backend/features/maintenance/impact.js, sent as file.impact by
// GET /api/admin/maintenance/incident-file/:id) and this file only words the result. It never guesses how many
// visitors would have come: a quiet time and a broken kiosk both save nothing.
const maintenanceImpact = (() => {
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
    // A visitor whose save failed taps Submit again. each: every try is a sign off of its own for sure (backend/features/trace/visitors.js).
    // Otherwise the page speaks of tries
    const word = (each) => (n, first = '') => (each ? plural(n, first + 'sign off') : plural(n, first + 'try', first + 'tries'));
    const HOUR_MS = 60 * 60 * 1000;
    const LOOK = ' To check one, search the visitor\'s name on the Feedback page.';
    // what the page knows about a time without journeys, beside how many were saved. A fact, and never told as the cause
    const WHY = { old: ' The kiosk keeps the records of how sign offs went for 30 days.', before: ' Those records do not go back to this time.', begun: (at) => ' Those records begin at ' + at + '.', off: ' Sign off timing is switched off (SIGNOFF_TRACE).' };
    // "The records show no ..." speaks of the records and never of the visitors: a sign off that was deleted since is in none
    const none = (read, what) => 'The records ' + (read ? '' : 'that could be read ') + 'show no ' + what;
    const be = (n) => (n === 1 ? ' was' : ' were');
    const QUIET = 'A quiet time and a broken kiosk both save nothing, so this does not show how many visitors were turned away.';

    // ctx.short(seconds) gives "6 min"; ctx.clock(ms) gives "2:05 pm"
    function opening(o, ctx) {
        if (!o) return 'Whether the kiosk was meant to be open then is not recorded.';
        const s = (ms) => ctx.short(ms / 1000);
        const parts = [];
        if (o.openMs > 0) parts.push('open for ' + s(o.openMs));
        if (o.closedMs > 0) parts.push('closed for ' + s(o.closedMs));
        let text;
        if (!parts.length) text = 'Whether the kiosk was meant to be open then is not recorded.';
        else if (!o.closedMs && !o.unknownMs) text = 'The kiosk was meant to be open the whole time.';
        else if (!o.openMs && !o.unknownMs) text = 'The kiosk was closed the whole time.';
        else text = 'The kiosk was meant to be ' + parts.join(' and ') + (o.unknownMs > 0 ? ', and it is not recorded for ' + s(o.unknownMs) : '') + '.';
        if (Number.isFinite(o.tabletsKnown) && o.tabletsKnown > 0 && Number.isFinite(o.tabletsMin)) {
            text += o.tabletsMin === o.tabletsMax
                ? ' ' + o.tabletsMin + ' of ' + plural(o.tabletsKnown, 'known device') + ' had the feedback page open.'
                : ' Between ' + o.tabletsMin + ' and ' + o.tabletsMax + ' of ' + plural(o.tabletsKnown, 'known device') + ' had the feedback page open.';
        }
        // the snapshots stopped, or a snapshot could not read the tablets (impact.js openingOf)
        if (o.tabletsUnknownMs > 0) {
            if (Number.isFinite(o.tabletsMin)) text += ' Whether a device had it open is not known for ' + s(o.tabletsUnknownMs) + '.';
            else if (parts.length) text += ' Whether a device had the feedback page open is not recorded.';
        }
        return text;
    }

    // what is recorded about the thank you emails of saved sign offs that got an error as the answer: staff can send one later, and a
    // second tap gets one too
    function afterError({ answeredError: n, answeredLater: later = 0, answeredUnread: unread = 0 }) {
        const left = n - later - unread, think = ' may think it was not saved or may have sent it again.', part = (k, text) => k && k + ' ' + text;
        if (later === n) return n === 1 ? 'Its thank you email went out later.' : 'Their thank you emails went out later.';
        if (left === n) return 'No thank you email is recorded for ' + (n === 1 ? 'it' : 'them') + ', and the visitor' + think;
        if (unread === n) return 'Whether a thank you email went out later is not known, and the visitor' + think;
        const parts = [part(later, 'the thank you email went out later'), part(left, 'none is recorded'), part(unread, 'it is not known')].filter(Boolean);
        return 'For ' + parts.slice(0, -1).join(', for ') + ' and for ' + parts[parts.length - 1] + '. A visitor without one' + think;
    }

    // The end of the first sentence of section 3: how many of the visitors who failed in this time were saved in the hour after it.
    // left: how many of them there are, sure: or at most. Only who was saved for certain is counted: "at least" when one more of
    // them can be, and nothing when nobody is certain, because then it can be somebody who was never here
    function savedSoon(d, a, left, sure) {
        const l = d.later;
        if (!l || !a || !l.sure) return '';
        const whole = l.sure === left, n = whole || (l.all && l.sure === l.most) ? l.sure : 'at least ' + l.sure;
        return (d.saved ? ', and ' + n + ' more ' : ', but ' + (!sure || !whole ? n : left === 1 ? 'it' : left === 2 ? 'both' : 'all ' + left) + ' got through ')
            + (a.lookedMs >= HOUR_MS ? 'in the hour after ' : 'since ') + (a.endKnown === false ? 'the last failed check' : 'it ended');
    }

    // section 3: { lead, lines, soft } or null for a test incident
    function during(r, ctx) {
        if (ctx.test) return null;
        if (!r) return { lead: 'What visitors met could not be read.', lines: [], soft: [] };
        // a reopened incident is counted from its reopening only (backend/features/maintenance/impact.js windowOf)
        const back = r.reopenedAt ? ctx.clock(Date.parse(r.reopenedAt)) : null;
        const span = back
            ? (r.cut ? 'in the first day after it reopened at ' + back : r.open ? 'since it reopened at ' + back : 'from its reopening at ' + back + ' to its end')
            : (r.cut ? 'in the first day of this incident' : r.open ? 'since this incident opened' : 'while this incident was open');
        const out = { lead: '', lines: [], soft: [] };
        // the same time counted from both tables (backend/features/trace/bothSides.js). null: one of them could not be read
        const s = r.both, half = s === null;
        if (half && (r.visitors === 'old' || r.visitors === 'before')) out.lead = 'Some records of this time could not be read, so how many sign offs were saved is not known.';
        else if (!s && r.visitors === 'old') out.lead = 'The sign off records of this time are not kept any more. The kiosk keeps them for 30 days.';
        else if (!s && r.visitors === 'before') out.lead = 'No sign off records go back to this time, so what visitors met is not known.';
        else if (!s && r.visitors === 'unrecorded') {
            out.lead = r.unrecordedWhy === 'off'
                ? 'Sign offs are not being recorded, because sign off timing is switched off (SIGNOFF_TRACE). What visitors met is not known.'
                : 'Sign offs could not be recorded in this time, because the database was down. What visitors met is not known.';
        } else if (!s && (r.visitors !== 'ok' || !r.during)) out.lead = 'The sign off records of this time could not be read.';
        else {
            // n: sign offs that the server knows of and that are not in the records (yet). They count as sent, and this file does
            // not know their end
            // alone: saved, and how it went is not in the records
            // since: the records begin inside this time, and they are told of from there
            // t: how many sign offs stand behind the tries
            const known = r.visitors === 'ok', since = !known && r.since ? r.since : null, d = known ? r.during : since || { received: 0, saved: 0 }, n = r.notRecorded || 0, all = d.received + n, alone = s ? s.alone : 0;
            // saved in the second in which it opened or ended, so it can be from just before or just after it
            const atStart = s ? s.atStart || 0 : 0, atEnd = s ? s.atEnd || 0 : 0, near = atStart + atEnd;
            const t = d.tries, each = !t || (t.sure && t.signOffs === t.tries), sent = word(each);
            // early: came in shortly before and saved in it. e: what is on record of the saved ones that the first sentence counts
            const early = s ? s.early : d.early || 0;
            let e = d, colon = ': ';
            const cut = r.journeysCut || (s && s.cut), it = (k) => (k === s.saved ? (k === 1 ? 'it' : 'they') : k === 1 ? 'one of the saved ones' : k + ' of the saved ones');
            // the main server started again in this time. The tries that waited are in its file (trace/waitingFile.js), but not the newest ones: "none" would say too much
            const down = r.databaseDown || r.unrecordedWhy === 'database', again = r.startedAgain ? ' started again at ' + ctx.clock(Date.parse(r.startedAgain)) : '', LOST = ' A try that was still running then, or had just ended, can be missing.', empty = !alone && !all && !early && !(s && s.sent);
            if (empty) {
                out.lead = near ? 'No visitor sign off is known to be saved ' + span + '.' : none(!half && !cut, known ? 'visitor sign off that came in or was saved ' : 'saved visitor sign off ') + span + '.';
                if (known && r.open) out.soft.push('A sign off that is still being saved is only recorded once it ends.');
                out.soft.push(QUIET);
            } else if (s ? !s.sent : !all) {
                if (s && s.recorded) e = s.recorded;
                out.lead = (half || cut || near || !known ? 'At least ' : '') + plural(early, 'visitor sign off') + ' that came in shortly before' + be(early) + ' saved ' + span + '.';
            } else if (alone || !known || (cut && !d.saved)) {
                if (s && s.recorded) e = s.recorded;
                // a feedback that was deleted since is in no record
                const saved = s ? s.saved : 0, came = s ? s.sent + s.early : all;
                out.lead = (saved ? (cut || near || !known || d.unknown || s.pairs ? 'At least ' : '') + plural(saved, 'visitor sign off') + be(saved) + ' saved ' : 'No visitor sign off is known to be saved ') + span +
                    (came <= saved ? '.' : each ? ', of at least ' + came + ' that' + be(came) + ' sent.' : ', in at least ' + came + ' tries.');
            } else {
                // a sign off that nobody could check is not counted as lost
                const sum = each || cut ? all : t.signOffs, of = word(!cut || each)(sum), soon = cut ? '' : savedSoon(d, r.after, sum - d.saved, each || t.sure), doubt = d.unknown || n || half;
                if (!each && !t.sure && !cut) {
                    out.lead = sent(all) + (sum < all ? ' from ' + (sum > 1 ? 'at most ' : '') + plural(sum, 'visitor') : '') + ' came ' + span + ': '
                        + (d.saved ? (doubt || near ? 'at least ' : '') + d.saved + be(d.saved) + ' saved' : doubt || near ? 'none is known to be saved' : 'none was saved') + soon + '.';
                    colon = '. ';
                } else if (doubt && !d.saved && !cut) out.lead = (sum === 1 ? 'The one sign off' : 'None of the ' + of) + ' sent ' + span + (sum === 1 ? ' is not known to be saved' : ' is known to be saved') + soon + '.';
                else out.lead = (cut || near || doubt ? 'At least ' : '') + d.saved + ' of ' + of + ' sent ' + span + be(d.saved) + ' saved' + soon + '.';
            }
            // rows can be lost while the database is down. Said in this first sentence, because the top of the file shows only this one
            if (empty && again) {
                out.lines.push(out.lead);
                out.lead = (down ? 'The database was down in this time, and the' : 'The') + ' main server' + again + ', so how many visitors tried to sign off ' + span + ' could not be read.' + LOST;
            } else if (down) out.lead = 'The database was down in this time, so only the sign offs that the server knows of are counted' + colon + out.lead[0].toLowerCase() + out.lead.slice(1);
            else if (half && (all || early)) out.lead = 'The saved feedback of this time could not be read, so only the sign offs that the server knows of are counted' + colon + out.lead[0].toLowerCase() + out.lead.slice(1);
            if (again && down && !empty) out.lines.push('The main server' + again + '.' + LOST + ' So there can be more tries than this file says.');
            const why = since ? WHY.begun(ctx.clock(Date.parse(since.recordsFrom))) : WHY[r.unrecordedWhy || r.visitors] || '', fresh = s ? s.fresh : 0, lost = alone - fresh, cap = (text) => text[0].toUpperCase() + text.slice(1);
            // 16 minutes: STILL_MS in bothSides.js
            if (fresh) out.lines.push(cap(it(fresh)) + be(fresh) + ' saved in the last 16 minutes, so how ' + (fresh === 1 ? 'it' : 'they') + ' went can still be written down.');
            if (lost) out.lines.push('How ' + it(lost) + ' went is not on record, so a failed sign off can be missing here too.' + why);
            else if (!known) out.lines.push('A failed sign off of this time can be missing in the records.' + why);
            if (s && s.after && (alone || !known)) out.lines.push(plural(s.after, 'sign off') + ' that came in then' + be(s.after) + ' saved only after this time.');
            if (near) out.lines.push((near === 1 ? 'One' : near) + (alone || all || early ? ' more' : '') + ' sign off' + (near === 1 ? '' : 's') + be(near) + ' saved in the second in which this incident '
                + (atStart && atEnd ? 'opened or ended' : atStart ? (back ? 'reopened' : 'opened') : 'ended') + ', so ' + (near === 1 ? 'it' : 'they') + ' may have been saved just ' + (atStart && atEnd ? 'before or after' : atStart ? 'before' : 'after') + ' it.');
            if (known || since) {
                const rec = e.saved === 1 ? 'the one on record as saved' : 'the ' + e.saved + ' on record as saved';
                // one that waits in the memory of the server can be one of the saved ones
                const rest = Math.max(0, n - alone);
                if (alone && s.pairs) out.lines.push((s.pairs === 1 ? 'One' : 'Up to ' + s.pairs) + ' of the saved ones can be the same sign off as one below that ' + (s.orFailed ? 'failed or ' : '') + 'is not known to be saved.');
                if (rest) out.lines.push((alone ? 'At least ' + sent(rest, 'more ') : sent(rest)) + (rest === 1 ? ' is' : ' are') + ' not in the records, so this file cannot say whether ' + (rest === 1 ? 'it was' : 'they were') + ' saved.' + (d.unknown ? '' : LOOK));
                if (e.late) out.lines.push(plural(e.late, 'sign off') + (e.late === 1 ? ' was' : ' were') + " saved late: the save ended over a minute after the visitor's screen had left.");
                if (e.answeredError) out.lines.push((e.answeredError === e.saved && !alone && !half && !cut ? (e.saved === 1 ? 'It' : 'All the saved ones') : alone && e.saved === 1 ? cap(rec) : e.answeredError + ' of ' + (alone ? rec : 'the saved ones')) + ' got an error as the answer after the save. ' + afterError(e));
                if (d.unknown) out.lines.push('For ' + sent(d.unknown) + ' it is not known whether ' + (d.unknown === 1 ? 'it was' : 'they were') + ' saved: the database did not confirm the save, or the end of the save was not recorded.' + LOOK);
                if (d.failed) out.lines.push(sent(d.failed) + ' failed: the save went wrong, or the visitor left the screen before it went through.');
                if (d.limit) out.lines.push(sent(d.limit) + (d.limit === 1 ? ' was' : ' were') + ' stopped by the daily limit for one email address. That is the limit working, not a fault.');
                if (e.emailsSent || e.emailsFailed || e.emailsUnknown) out.lines.push('Thank you emails' + (alone ? ' of ' + rec : '') + ': ' + e.emailsSent + ' sent' + (e.emailsFailed ? ', ' + e.emailsFailed + ' failed' : '') + (e.emailsUnknown ? ', ' + e.emailsUnknown + ' with no result recorded' : '') + '.'
                    + (e.emailsLater ? ' ' + (e.emailsLater < e.emailsFailed ? e.emailsLater + ' of the failed ones' : e.emailsFailed === 1 ? 'The failed one' : 'The failed ones') + ' went out later.' : ''));
                if (Number.isFinite(e.slowestMs)) out.lines.push((!alone ? 'The slowest saved sign off' + (e === d && early ? ' that came in then' : '') : e.saved === 1 ? cap(rec) : 'The slowest of ' + rec) + ' took ' + (e.slowestAtLeast ? 'at least ' : '') + (e.slowestMs < 60000 ? (e.slowestMs / 1000).toFixed(1) + ' s' : ctx.short(e.slowestMs / 1000)) + ' on the server' + (e.slowestAtLeast ? ' (one of its steps was not timed)' : '') + '.');
            }
            // the check that opened it finds a fault some seconds late
            const b = r.before, few = b ? b.failed + b.unknown : 0, opened = back ? ' before it reopened' : ' before it opened';
            if (b) out.lines.push(word(b.each)(few, all ? 'more ' : '') + (b.unknown ? ' sent' : ' failed') + ' in the ' + (b.firstMs < 1500 ? 'second' : ctx.short(b.firstMs / 1000)) + opened + (b.unknown ? (few === 1 ? ' is' : ' are') + ' not known to be saved.' : '.'));
            if (r.server === 'kiosk' && r.tabletsSaved) out.lines.push('The feedback page kept working: ' + plural(r.tabletsSaved, 'sign off') + (r.tabletsSaved === 1 ? ' was' : ' were') + ' saved through the main server, which does not need the kiosk server.');
        }
        out.lines.push(opening(r.opening, ctx));
        if ((half || (s && s.cut)) && !/could not be read/.test(out.lead)) out.soft.push('Not all records of this time could be read, so there can be more saved sign offs than this file says.');
        if (r.cut) out.soft.push('This incident lasted longer than a day, so only its first day is counted.');
        return out;
    }

    // The same for a database outage whose end nobody saw: a.end is its last failed check, so nothing is said to come after
    // the end. A sign off that was saved, or a path check that passed, shows that the database answered by then.
    function unseen(a, signOffsKnown, looked, soFar, ctx) {
        const out = [], by = ', so the database answered again by then.', time = ' in ' + looked + ' after the last failed check (' + ctx.clock(Date.parse(a.end)) + ')' + soFar + '.';
        const pass = a.walksKnown ? a.firstPassedOldSave || a.firstPassedCheck : null, sign = signOffsKnown ? a.firstSignOff : null;
        // without the time it was saved only the time it came in is known
        if (sign) out.push(a.savedAt ? 'A visitor sign off was saved ' + ctx.at(Date.parse(a.savedAt)) + by : 'A visitor sign off that came in ' + ctx.at(Date.parse(sign.at)) + ' was saved, so the database answered again.');
        else if (a.alone) out.push(plural(a.alone, 'visitor sign off') + be(a.alone) + ' saved' + time);
        else if (signOffsKnown) out.push(none(a.alone !== null, 'saved visitor sign off') + time + missed(a));
        if (pass) out.push('The visitor path check passed ' + ctx.at(Date.parse(pass.at)) + by);
        else if (a.walksKnown) out.push('No passed visitor path check is recorded' + time);
        if (out.length && !sign && !pass) out.push('When the database answered again is not known.');
        return out;
    }

    const missed = (a) => (a.alone === null ? ' The saved feedback could not be read, so one can be missing here.' : '');

    // The sign offs before the first proof that were neither proof nor a failed save, as one more sentence each. They also
    // stand behind "no sign off was saved ...", which only speaks of sign offs that were answered in time
    function between(a, first) {
        const n = a.savedOnlyBefore || 0, u = a.unknownBefore || 0, one = first ? 'earlier ' : a.alone && !a.pairs ? 'other ' : '';
        return (n ? ' ' + plural(n, one + 'sign off') + (n === 1 ? ' was' : ' were') + ' saved, but the visitor got an error or had left over a minute before.' : '')
            + (u ? ' For ' + word(a.each !== false)(u, one) + ' it is not known whether ' + (u === 1 ? 'it was' : 'they were') + ' saved.' : '')
            + (first && a.alone ? ' ' + plural(a.alone, 'earlier sign off') + be(a.alone) + ' saved too, but how ' + (a.alone === 1 ? 'it' : 'they') + ' went is not on record.' : '')
            + (a.pairs ? ' A sign off that ' + (a.orFailed ? 'failed or ' : '') + 'is not known to be saved can be one of the saved ones.' : '');
    }

    // section 2: the proof from visitors and the path check after the end, one sentence each; [] when there is none
    function recovery(r, ctx) {
        if (ctx.test || !r || !r.after) return [];
        const a = r.after, out = [];
        const hour = a.lookedMs >= HOUR_MS;
        const looked = hour ? 'the hour' : 'the ' + ctx.short(a.lookedMs / 1000);
        // closed less than a minute ago: "in the 0 s after it ended" would read oddly
        const fresh = a.lookedMs < 60000;
        const after = (x) => ctx.short(x.afterMs / 1000) + ' after it ended (' + ctx.clock(Date.parse(x.at)) + ')';
        // the server says whether the hour after was recorded (a database outage can end inside it)
        const signOffsKnown = a.signOffsKnown !== undefined ? a.signOffsKnown : r.visitors === 'ok';
        if (a.endKnown === false) return unseen(a, signOffsKnown, fresh ? 'the first minute' : looked, hour ? '' : ' so far', ctx);
        // "The first" only when nothing on record can have been first
        const f = signOffsKnown ? a.firstSignOff : null, The = a.savedOnlyBefore || a.unknownBefore || a.alone || a.alone === null || a.endSecond ? 'A' : 'The first', more = between(a, f), lost = word(a.each !== false);
        const time = fresh ? ' since it ended' : ' in ' + looked + ' after it ended' + (hour ? '' : ' so far'), ends = (fresh ? ' yet' : '') + time + '.';
        const again = f && f.again ? ' by a visitor who had failed while it was open' : '';
        if (signOffsKnown && r.server === 'kiosk') {
            // a kiosk server incident: tablet sign offs go through the main server, so only these prove it works again
            const failed = a.failedBefore ? ' ' + lost(a.failedBefore) + ' through the kiosk server failed before it.' : '', clean = a.savedOnlyBefore ? ' without a problem' : '';
            if (f && f.via === 'wall') out.push('A visitor\'s leaf reached a wall screen ' + after(f) + '. The wall screens load their leaves from the kiosk server.' + failed + more);
            else if (f) out.push(The + ' sign off through the kiosk server was saved ' + after(f) + again + '.' + failed + more);
            // whether the leaf of such a sign off reached a wall screen is not looked up here, so nothing is said about it
            else out.push((a.alone ? plural(a.alone + (a.savedElsewhere || 0), 'sign off') + be(a.alone + (a.savedElsewhere || 0)) + ' saved' + time + (a.savedElsewhere ? ': ' + a.savedElsewhere + ' through the main server, and for ' + a.alone + ' the server is not on record.' : ', but through which server is not on record.') : (a.unknownBefore && !clean ? 'No sign off is known to be saved through the kiosk server or to have reached a wall screen' : none(a.alone !== null, 'sign off saved through the kiosk server' + clean + ' and no new leaf on a wall screen')) + ends + missed(a)) + (a.failedBefore ? ' ' + lost(a.failedBefore) + ' through the kiosk server failed in that time.' : '') + more);
        } else if (r.server !== 'kiosk' && (signOffsKnown || a.firstAlone)) {
            if (f) {
                const mail = f.email === 'sent' ? ', and the thank you email was sent' : f.email === 'failed' ? (f.emailLater ? ', and the thank you email failed at first and went out later' : ', but the thank you email failed') : '';
                out.push(The + ' visitor sign off was saved ' + after(f) + again + mail + '.' + (a.failedBefore ? ' ' + lost(a.failedBefore) + ' failed before it.' : '') + more);
            } else {
                const clean = a.savedOnlyBefore ? ' without a problem' : '';
                const seen = a.firstAlone ? 'A visitor sign off was saved ' + after(a.firstAlone) + '. How it was answered is not on record, so it does not show whether the visitor got the answer.'
                    : (a.unknownBefore && !clean ? 'No visitor sign off is known to be saved' : none(a.alone !== null, clean ? 'visitor sign off saved' + clean : 'saved visitor sign off')) + ends + missed(a);
                out.push(seen + (a.failedBefore ? ' ' + lost(a.failedBefore) + ' failed in that time.' : '') + more);
            }
        }
        // a second outage: whether somebody could sign off after it says nothing about this incident
        if (a.downAgain && !signOffsKnown && !a.firstAlone) out.push('No saved sign off is known from before the database was down again, ' + after(a.downAgain) + '.');
        if (a.walksKnown) {
            // a pass that reused a save test from before the end does not prove saving works again (impact.js)
            const old = a.firstPassedOldSave;
            const oldWhy = old && old.testedAt ? 'it reused a save test from ' + ctx.clock(Date.parse(old.testedAt)) + ', before the end' : 'when its save test ran was not recorded';
            out.push(a.firstPassedCheck
                ? 'The visitor path check passed ' + after(a.firstPassedCheck) + '.'
                : old ? 'The visitor path check passed ' + after(old) + ', but ' + oldWhy + ', so it is not new proof that saving works after the end.'
                : fresh ? 'The visitor path check has not passed since it ended yet.' : 'The visitor path check did not pass in ' + looked + ' after it ended' + (hour ? '' : ' so far') + '.');
        }
        return out;
    }

    // where the sign offs spent their time (file.impact.timing, signOffTimes.js). The server words each cause; this
    // only adds the heading line and the tag. Gives null when there is nothing to show.
    const VERDICT = { supported: 'Supported', weakened: 'Weakened', 'not-widespread': 'Not widespread', 'ruled-out': 'Ruled out', 'not-checked': 'Not checked' };
    function timing(t, ctx) {
        if (!t || typeof t !== 'object') return null;
        const span = t.signOffs ? ' (' + word(t.each !== false)(t.signOffs) + ' in this stretch)' : '';
        if (t.state === 'too-few') return { lead: 'Too few sign offs were timed while it was open to tell where the time went. At least ' + t.min + ' are needed.', causes: [] };
        if (t.state === 'failed') return { lead: 'The usual sign off times could not be read, so the times were not compared' + span + '.', causes: [] };
        if (t.state === 'skipped') {
            const when = t.at && Number.isFinite(Date.parse(t.at)) ? ' at ' + ctx.clock(Date.parse(t.at)) : '';
            const how = t.reason === 'database-down' ? 'was not answering' : 'was slow' + (Number.isFinite(t.ms) ? ' (' + t.ms + ' ms)' : '');
            return { lead: 'Not compared this time. At its last check' + when + ' the database ' + how + ', and reading the usual times would add to its load. Open this incident again once the database is quick.', causes: [] };
        }
        if (t.state !== 'judged' || !Array.isArray(t.causes)) return null;
        const lead = (t.anySlow ? 'Each step of the sign offs compared with its usual time'
            : t.anyTail ? 'No step was slower than usual in its middle time, but some sign offs took much longer than usual'
                : 'No step of the sign offs was slower than usual') + span + '.';
        return { lead, causes: t.causes.map((c) => ({ verdict: c.verdict, tag: VERDICT[c.verdict] || c.verdict, claim: c.claim, because: c.because })) };
    }

    return { during, recovery, opening, timing, QUIET };
})();
// <Jun Kai end>
