// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Section 5 of the incident file, "What visitors met", and the proof from visitors in section 4, "How it ended". The
// server counts both (backend/features/maintenance/impact.js, sent as file.impact by
// GET /api/admin/maintenance/incident-file/:id) and this file only words the result. It never guesses how many
// visitors would have come: a quiet time and a broken kiosk both save nothing.
const maintenanceImpact = (() => {
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
    const HOUR_MS = 60 * 60 * 1000;
    const LOOK = ' To check one, search the visitor\'s name on the Feedback page.';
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

    // section 5: { lead, lines, soft } or null for a test incident
    function during(r, ctx) {
        if (ctx.test) return null;
        if (!r) return { lead: 'What visitors met could not be read.', lines: [], soft: [] };
        // a reopened incident is counted from its reopening only (backend/features/maintenance/impact.js windowOf)
        const back = r.reopenedAt ? ctx.clock(Date.parse(r.reopenedAt)) : null;
        const span = back
            ? (r.cut ? 'in the first day after it reopened at ' + back : r.open ? 'since it reopened at ' + back : 'from its reopening at ' + back + ' to its end')
            : (r.cut ? 'in the first day of this incident' : r.open ? 'since this incident opened' : 'while this incident was open');
        const out = { lead: '', lines: [], soft: [] };
        if (r.visitors === 'old') out.lead = 'The sign off records of this time are not kept any more. The kiosk keeps them for 30 days.';
        else if (r.visitors === 'before') out.lead = 'No sign off records go back to this time, so what visitors met is not known.';
        else if (r.visitors === 'unrecorded') {
            out.lead = r.unrecordedWhy === 'off'
                ? 'Sign offs are not being recorded, because sign off timing is switched off (SIGNOFF_TRACE). What visitors met is not known.'
                : 'Sign offs could not be recorded in this time, because the database was down. What visitors met is not known.';
        } else if (r.visitors !== 'ok' || !r.during) out.lead = 'The sign off records of this time could not be read.';
        else {
            // n: sign offs that the server knows of and that are not in the records (yet). They count as sent, and this file does
            // not know their end
            const d = r.during, n = r.notRecorded || 0, all = d.received + n;
            if (!all) {
                out.lead = 'No visitor sign off was recorded ' + span + '.';
                if (r.open) out.soft.push('A sign off that is still being saved is only recorded once it ends.');
                out.soft.push(QUIET);
            } else {
                // a sign off that nobody could check is not counted as lost
                if ((d.unknown || n) && !d.saved && !r.journeysCut) out.lead = (all === 1 ? 'The one sign off' : 'None of the ' + all + ' sign offs') + ' sent ' + span + (all === 1 ? ' is not known to be saved.' : ' is known to be saved.');
                else out.lead = (r.journeysCut || d.unknown || n ? 'At least ' : '') + d.saved + ' of ' + plural(all, 'sign off') + ' sent ' + span + (d.saved === 1 ? ' was' : ' were') + ' saved.';
                // rows can be lost while the database is down. Said in this first sentence, because the top of the file shows only this one
                if (r.databaseDown) out.lead = 'The database was down in this time, so only the sign offs that the server knows of are counted: ' + out.lead[0].toLowerCase() + out.lead.slice(1);
                if (n) out.lines.push(plural(n, 'sign off') + (n === 1 ? ' is' : ' are') + ' not in the records, so this file cannot say whether ' + (n === 1 ? 'it was' : 'they were') + ' saved.' + (d.unknown ? '' : LOOK));
                if (d.late) out.lines.push(plural(d.late, 'sign off') + (d.late === 1 ? ' was' : ' were') + " saved late: the save ended over a minute after the visitor's screen had left.");
                if (d.answeredError) out.lines.push((d.answeredError === d.saved ? (d.saved === 1 ? 'It' : 'All the saved ones') : d.answeredError + ' of the saved ones') + ' got an error as the answer after the save. No thank you email is recorded for ' + (d.answeredError === 1 ? 'it' : 'them') + ', and the visitor may think it was not saved or may have sent it again.');
                if (d.unknown) out.lines.push('For ' + plural(d.unknown, 'sign off') + ' it is not known whether ' + (d.unknown === 1 ? 'it was' : 'they were') + ' saved: the connection to the database broke during the save, or the end of the save was not recorded.' + LOOK);
                if (d.failed) out.lines.push(plural(d.failed, 'sign off') + ' failed: the save went wrong, or the visitor left the screen before it went through.');
                if (d.limit) out.lines.push(plural(d.limit, 'sign off') + (d.limit === 1 ? ' was' : ' were') + ' stopped by the daily limit for one email address. That is the limit working, not a fault.');
                if (d.emailsSent || d.emailsFailed || d.emailsUnknown) out.lines.push('Thank you emails: ' + d.emailsSent + ' sent' + (d.emailsFailed ? ', ' + d.emailsFailed + ' failed' : '') + (d.emailsUnknown ? ', ' + d.emailsUnknown + ' with no result recorded' : '') + '.');
                if (Number.isFinite(d.slowestMs)) out.lines.push('The slowest saved sign off took ' + (d.slowestAtLeast ? 'at least ' : '') + (d.slowestMs < 60000 ? (d.slowestMs / 1000).toFixed(1) + ' s' : ctx.short(d.slowestMs / 1000)) + ' on the server' + (d.slowestAtLeast ? ' (one of its steps was not timed)' : '') + '.');
            }
            if (r.server === 'kiosk' && r.tabletsSaved) out.lines.push('The feedback page kept working: ' + plural(r.tabletsSaved, 'sign off') + (r.tabletsSaved === 1 ? ' was' : ' were') + ' saved through the main server, which does not need the kiosk server.');
        }
        out.lines.push(opening(r.opening, ctx));
        if (r.cut) out.soft.push('This incident lasted longer than a day, so only its first day is counted.');
        return out;
    }

    // The same for a database outage whose end nobody saw: a.end is its last failed check, so nothing is said to come after
    // the end. A sign off that was saved, or a path check that passed, shows that the database answered by then.
    function unseen(a, signOffsKnown, looked, soFar, ctx) {
        const out = [], by = ', so the database answered again by then.', none = ' is recorded in ' + looked + ' after the last failed check (' + ctx.clock(Date.parse(a.end)) + ')' + soFar + '.';
        const pass = a.walksKnown ? a.firstPassedOldSave || a.firstPassedCheck : null, sign = signOffsKnown ? a.firstSignOff : null;
        // without the time it was saved only the time it came in is known
        if (sign) out.push(a.savedAt ? 'A visitor sign off was saved ' + ctx.at(Date.parse(a.savedAt)) + by : 'A visitor sign off that came in ' + ctx.at(Date.parse(sign.at)) + ' was saved, so the database answered again.');
        else if (signOffsKnown) out.push('No saved visitor sign off' + none);
        if (pass) out.push('The visitor path check passed ' + ctx.at(Date.parse(pass.at)) + by);
        else if (a.walksKnown) out.push('No passed visitor path check' + none);
        if (out.length && !sign && !pass) out.push('When the database answered again is not known.');
        return out;
    }

    // The sign offs before the first proof that were neither proof nor a failed save, as one more sentence each. They also
    // stand behind "no sign off was saved ...", which only speaks of sign offs that were answered in time
    function between(a) {
        const n = a.savedOnlyBefore || 0, u = a.unknownBefore || 0, one = a.firstSignOff ? 'earlier sign off' : 'sign off';
        return (n ? ' ' + plural(n, one) + (n === 1 ? ' was' : ' were') + ' saved, but the visitor got an error or had left over a minute before.' : '')
            + (u ? ' For ' + plural(u, one) + ' it is not known whether ' + (u === 1 ? 'it was' : 'they were') + ' saved.' : '');
    }

    // section 4: the proof from visitors and the path check after the end, one sentence each; [] when there is none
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
        if (signOffsKnown && r.server === 'kiosk') {
            // a kiosk server incident: tablet sign offs go through the main server, so only these prove it works again
            const failed = a.failedBefore ? ' ' + plural(a.failedBefore, 'sign off') + ' through the kiosk server failed before it.' : '', more = between(a), clean = a.savedOnlyBefore ? ' without a problem' : '';
            const f = a.firstSignOff;
            if (f && f.via === 'wall') out.push('A visitor\'s leaf reached a wall screen ' + after(f) + '. The wall screens load their leaves from the kiosk server.' + failed + more);
            else if (f) out.push((a.savedOnlyBefore || a.unknownBefore ? 'A' : 'The first') + ' sign off through the kiosk server was saved ' + after(f) + '.' + failed + more);
            else out.push((fresh || (a.unknownBefore && !clean) ? 'No sign off ' + (a.unknownBefore && !clean ? 'is known to have' : 'has') + ' gone through the kiosk server' : 'No sign off went through the kiosk server') + clean + (fresh ? ' or reached a wall screen since it ended yet.' : ' or reached a wall screen in ' + looked + ' after it ended' + (hour ? '' : ' so far') + '.') + (a.failedBefore ? ' ' + plural(a.failedBefore, 'sign off') + ' through the kiosk server failed in that time.' : '') + more);
        } else if (signOffsKnown) {
            if (a.firstSignOff) {
                const mail = a.firstSignOff.email === 'sent' ? ', and the thank you email was sent' : a.firstSignOff.email === 'failed' ? ', but the thank you email failed' : '';
                out.push((a.savedOnlyBefore || a.unknownBefore ? 'A' : 'The first') + ' visitor sign off was saved ' + after(a.firstSignOff) + mail + '.' + (a.failedBefore ? ' ' + plural(a.failedBefore, 'sign off') + ' failed before it.' : '') + between(a));
            } else {
                const clean = a.savedOnlyBefore ? ' without a problem' : '';
                const none = a.unknownBefore && !clean ? 'No visitor sign off is known to be saved' : 'No visitor sign off ' + (fresh ? 'has been' : 'was') + ' saved' + clean;
                out.push(none + (fresh ? ' since it ended yet.' : ' in ' + looked + ' after it ended' + (hour ? '' : ' so far') + '.') + (a.failedBefore ? ' ' + plural(a.failedBefore, 'sign off') + ' failed in that time.' : '') + between(a));
            }
        }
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
        const span = t.signOffs ? ' (' + plural(t.signOffs, 'sign off') + ' in this stretch)' : '';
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
