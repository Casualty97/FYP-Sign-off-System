// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The numbers in this file are EXAMPLES. They are for the pictures whose name ends in "-example" and for nothing else:
// a test copy has almost no visitors, so its Dashboard would show empty charts. Nothing is saved, the browser changes
// the answers on their way to the page. Everything else on the page is what the copy really answered.
const STATS = { feedbackToday: 41, feedbackThisWeek: 201, feedbackThisMonth: 718 };
const DAYS = [31, 38, 0, 0, 42, 35, 29, 44, 40, 0, 0, 37, 33, 46, 39, 28, 0, 0, 41, 36, 45, 34, 30, 0, 0, 43, 38, 47, 32, 41];
const LEAVES = { leafData: [0, 43, 38, 47, 32, 41], pledgeData: [0, 40, 35, 45, 30, 38], totalLeaves: 201, totalPledges: 188 };

// the newest day is the last one, so a shorter answer gets the last ones and a longer one keeps its own older days
const last = (own, ours) => (Array.isArray(own) ? own.map((v, i) => { const k = ours.length - own.length + i; return k < 0 ? v : ours[k]; }) : own);

module.exports = async function example(page) {
    const change = (url, edit) => page.route(url, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        try {
            const response = await route.fetch(), body = await response.json();
            edit(body);
            await route.fulfill({ response, json: body });
        } catch (e) {
            // a page that closes in the middle is no fault; an answer that is not JSON goes through as it is
            await route.fallback().catch(() => {});
        }
    });
    // the part of the address up to "?", so /api/admin/dashboard/layout stays as it is
    await change((u) => u.pathname === '/api/admin/dashboard', (b) => { if (b.stats) Object.assign(b.stats, STATS); });
    await change((u) => u.pathname === '/api/admin/visitor-trends', (b) => { if (b.data) b.data.feedbackData = last(b.data.feedbackData, DAYS); });
    await change((u) => u.pathname === '/api/admin/leaf-pledge-trends', (b) => {
        if (b.data) Object.assign(b.data, { leafData: last(b.data.leafData, LEAVES.leafData), pledgeData: last(b.data.pledgeData, LEAVES.pledgeData), totalLeaves: LEAVES.totalLeaves, totalPledges: LEAVES.totalPledges });
    });
};
// <Jun Kai end>
