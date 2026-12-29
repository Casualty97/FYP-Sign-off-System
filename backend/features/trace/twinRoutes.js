// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The live twin's feed API, mounted at /api/admin/twin on the main server (session required): the recent feedback
// submissions for the Recent feedback card on Maintenance and Diagnostics, and the live stream that tells the page when
// they change (twinFeed.js).
const express = require('express');
const auth = require('../../core/auth');
const findSignOffs = require('./findSignOffs');
const emailsLeft = require('./emailsLeft');
const twinFeed = require('./twinFeed');
const usualTimes = require('./usualTimes');
const signOffPast = require('./signOffPast');

const router = express.Router();
const feed = twinFeed.createTwinFeed();

// GET /api/admin/twin/traces?limit=50  the newest submissions of the past 7 days, newest first, with when each kind of
// wall screen started being watched and last loaded the leaves, which tree the walls are set to show, and tree: the line
// about the newest leaves (null when it is not known)
router.get('/traces', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store'); // always fresh, and never kept by the browser after the admin signs out
    try {
        const [list, tree] = await Promise.all([twinFeed.recent(req.query.limit), twinFeed.treeLine()]);
        res.json({ success: true, ...list, tree });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'The recent feedback could not be loaded. Try again.' });
    }
});

// GET /api/admin/twin/signoff?of=7341  one sign off, however old while its journey is kept (30 days): by its feedback
// number, or of=t9912-1766628372123 for one that was not saved. trace is null when no such journey is there. now holds the
// two lines about its leaf and its email (signOffNow.js)
router.get('/signoff', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const found = await twinFeed.signOff(req.query.of, { systemAdmin: req.session.user.role === 'system_admin' });
        if (!found) return res.status(400).json({ success: false, error: 'This is not the number of a sign off.' });
        res.json({ success: true, ...found });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'This sign off could not be read. Try again.' });
    }
});

// GET /api/admin/twin/find?at=1766628372123  the sign offs nearest to a moment (at=now: the newest ones), or ?from=&to= all of
// a stretch of up to 24 hours, oldest first, 20 at a time (&after= the next of the page before), with what is known about that
// time (findSignOffs.js)
router.get('/find', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const found = await findSignOffs.find(req.query);
        if (found.error) return res.status(400).json({ success: false, error: found.error });
        res.json({ success: true, ...found });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'The sign offs could not be read. Try again.' });
    }
});

// GET /api/admin/twin/emails-left  the sign offs of the last 7 days whose email did not go out and still has to be sent again,
// newest first, each with what is known about it (emailsLeft.js)
router.get('/emails-left', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json({ success: true, ...(await emailsLeft.list()) });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'The emails could not be read. Try again.' });
    }
});

// GET /api/admin/twin/usual?before=2026-12-14T10:00:00.000Z  the usual time of each step of a submission, from the
// submissions in the 30 days before that time (usualTimes.js); without before, the 30 days up to now
router.get('/usual', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json({ success: true, ...(await usualTimes.usualTimes(req.query.before)) });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'The usual times could not be worked out. Try again.' });
    }
});

// GET /api/admin/twin/around?of=7341  the saved readings and faults from 20 minutes before the answer of one sign off to an hour
// after it, by the same link as /signoff (signOffPast.js). moment is null when no such journey is there
router.get('/around', auth.requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const found = await signOffPast.around(req.query.of);
        if (!found) return res.status(400).json({ success: false, error: 'This is not the number of a sign off.' });
        res.json({ success: true, ...found });
    } catch (error) {
        twinFeed.reportOnce(error);
        res.status(500).json({ success: false, error: 'What was saved around this sign off could not be read. Try again.' });
    }
});

// GET /api/admin/twin/events  the live stream: "ready" on connecting, "traces" when the submissions change
router.get('/events', auth.requireAuth, feed.handler);

module.exports = router;
// <Jun Kai end>
