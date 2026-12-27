// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The live twin's wall watch. The 2D and 3D wall screens (frontend/tree and frontend/3dTree) keep asking the kiosk
// server for the tree's leaves (GET /api/tree, backend/features/tree/routes.js), and each leaf is one feedback
// submission. The first time a screen of a kind gets a leaf it did not have before, the time goes into that
// submission's row (submission_traces.wall2d_at or wall3d_at, written by traceStore.js), so the live twin can show how
// long a submission took to reach each wall. On a screen's first load the leaves it gets are taken as already shown and
// get no time, because the watch cannot tell when the screen first got them. The one exception is a leaf made in the
// last 15 seconds (FRESH_MS), which no screen can have shown for long, so its time is written. twin_wall_screens keeps
// when each kind of screen started watching and when it last asked, so a submission made while a wall was off is not
// shown as slow.
// Only the kiosk server watches (kioskServer.js calls watch()), because the wall screens load from it. A request
// counts only when the page that made it (its address, which the browser sends as the Referer header) is a wall
// screen showing this year's live tree: the demo, preview and embedded copies, the year review, the tablet pages and
// the admin pages are left out.
const traceStore = require('./traceStore');

// a Map, so an address such as x:constructor finds nothing instead of a built in property of a plain object. Each wall
// is listed with and without the slash at the end, because the server sends /tree on to /tree/ (frontend/tree is a
// folder) and the browser then names /tree/ as the page.
const WALL_PAGES = new Map([['/tree', '2d'], ['/tree/', '2d'], ['/3dtree', '3d'], ['/3dtree/', '3d']]);
// address options of copies that are not the live wall (the demos, the admin's previews and captures);
// the 3D tree's quality, orbit, weather and clean options are used on the real wall, so a page with those still counts.
// The admin's previews and captures also load other addresses (/tree-preview/..., /3dTree/3dTree.html), which never count.
const NOT_LIVE_OPTIONS = ['capture2d', 'demo', 'demofall', 'demolanding', 'demoyears', 'draft', 'embed', 'preview', 'vieweditor', 'year'];
// A wall with a saved layout (Wall Studio, frontend/tree/composition.js) shows the tree in a frame of its own, /tree/?tile=tree,
// and the page around it never asks for the leaves. On the kiosk server that frame is the real wall: the admin's own
// preview of the layout loads from the admin server, which does not watch. Any other tile is no tree
const LAYOUT_TILE = 'tree';
// Both walls ask at least every 2 minutes while they show the live tree (2D: TREE_LIVE_FALLBACK_MS in
// frontend/tree/tree.js; 3D: leafRefreshMs, at most 120000), and a browser can wake the timers of a covered window only once
// a minute, which makes it 3 minutes and 10 seconds with the time of the load. A screen that has not asked for longer than
// that was closed, switched off or showing another year.
const AWAY_MS = 200 * 1000;
const SCREEN_EVERY_MS = 10 * 1000;  // how often a screen's last load is written
// A leaf made this recently is new to any screen, even one that has just started, for example a screen that was away
// and is woken by the live update that brings the leaf. feedback.created_at is kept in whole seconds, so a leaf made
// just now can look up to a second younger than it is, even a moment in the future, and SLACK_MS allows for that.
const FRESH_MS = 15 * 1000;
const SLACK_MS = 2 * 1000;

// The kind of wall screen that made the request ('2d' or '3d'), or null when it is not a live wall screen
function wallKind(req) {
    const from = req.headers && (req.headers.referer || req.headers.referrer);
    if (typeof from !== 'string' || !from) return null;
    let page;
    try {
        page = new URL(from);
    } catch {
        return null;
    }
    for (const [option, value] of page.searchParams) {
        if (NOT_LIVE_OPTIONS.includes(option.toLowerCase())) return null;
        if (option.toLowerCase() === 'tile' && value !== LAYOUT_TILE) return null;
    }
    return WALL_PAGES.get(page.pathname.toLowerCase()) || null;
}

// A leaf is known by its feedback id and when it was made: ids start over when the feedback table is emptied
const leafKey = (leaf) => `${leaf.id}@${leaf.created_at instanceof Date ? leaf.created_at.getTime() : leaf.created_at}`;
// How long ago a leaf was made, in ms (NaN when it has no created_at, so it is never fresh)
const ageOf = (leaf, at) => (leaf.created_at instanceof Date ? at - leaf.created_at.getTime() : NaN);

// store and the options are swapped in by the tests
function createWallWatch(store = traceStore.store, { now = Date.now, tracingOn = traceStore.tracingOn } = {}) {
    let watching = false;
    const screens = {}; // per kind: the leaves it last had, when it last asked and when that was last written

    function sawLeaves(kind, leaves) {
        const shown = new Map();
        for (const leaf of leaves) {
            if (leaf && !leaf.archived && Number.isInteger(leaf.id) && leaf.id > 0) shown.set(leafKey(leaf), leaf);
        }
        const at = now();
        const screen = screens[kind];
        // the first load since the server started, since the screen came back, or since the clock of the PC was put back (else
        // nothing was written until it caught up): what it has now is where it starts, apart from the fresh leaves. One that
        // another load already showed keeps that first time (WALL_SEEN_SQL).
        if (!screen || at < screen.askedAt - SLACK_MS || at - screen.askedAt > AWAY_MS) {
            screens[kind] = { shown, askedAt: at, writtenAt: at, lost: false };
            traceStore.safely(() => store.wallScreen(kind, true));
            for (const leaf of shown.values()) {
                const age = ageOf(leaf, at);
                if (age >= -SLACK_MS && age <= FRESH_MS) traceStore.safely(() => store.wallSeen(kind, leaf.id, leaf.created_at));
            }
            return;
        }
        for (const [key, leaf] of shown) {
            if (!screen.shown.has(key)) traceStore.safely(() => store.wallSeen(kind, leaf.id, leaf.created_at));
        }
        screen.shown = shown;
        screen.askedAt = at;
        if (screen.lost || at - screen.writtenAt >= SCREEN_EVERY_MS) {
            screen.writtenAt = at;
            traceStore.safely(() => store.wallScreen(kind, screen.lost));
            screen.lost = false;
        }
    }

    return {
        watch() {
            watching = true;
        },
        // Called by GET /api/tree after its reply, with the leaves it sent; live is false for another year's leaves.
        // Never throws.
        saw(req, leaves, live) {
            try {
                if (!watching || !live || !Array.isArray(leaves) || !tracingOn()) return;
                const kind = wallKind(req);
                if (kind) sawLeaves(kind, leaves);
            } catch (error) {
                traceStore.reportOnce(error);
            }
        },
        // Called when GET /api/tree answers with an error. The wall page then shows no leaves until it gets them again, and they
        // come back one after the other like new ones, so it counts as a page that has just started. Never throws.
        failed(req) {
            try {
                const kind = tracingOn() && wallKind(req), screen = kind && screens[kind];
                if (!screen || screen.lost) return;
                screen.lost = true;
                traceStore.safely(() => store.wallLost(kind));
            } catch (error) {
                traceStore.reportOnce(error);
            }
        }
    };
}

const wallWatch = createWallWatch();

module.exports = { watch: wallWatch.watch, saw: wallWatch.saw, failed: wallWatch.failed, createWallWatch, wallKind, AWAY_MS, FRESH_MS, SLACK_MS };
// <Jun Kai end>
