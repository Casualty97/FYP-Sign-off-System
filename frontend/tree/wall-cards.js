// Compact views of the live Pulse dashboard for the tree canvas.
const wallCardDefinitions = [
    ['wallToday', 'Pledges Today', d => d.stats.pledgesToday],
    ['wallMonth', 'This Month', d => d.stats.pledgesThisMonth],
    ['wallLeaves', 'Digital Leaves', d => d.stats.treeLeaves],
    ['wallTotal', 'All-Time Pledges', d => d.stats.totalPledges],
    ['wallCampaign', 'Current Campaign', d => `${d.stats.pledgesThisMonth} of ${d.stats.campaignGoal} pledges`],
    ['wallEarners', 'Top Badge Earners', d => d.topBadgeEarners.slice(0, 3).map(v => `${v.name} · ${v.badgeCount}`).join('\n') || 'No badges earned yet'],
    ['wallPledges', 'Newest Anonymous Pledges', d => d.newestPledges[0]?.pledge || 'No pledges yet'],
    ['wallBadges', 'Badge Mix', d => d.badgeBreakdown.slice(0, 3).map(v => `${v.badge} · ${v.count}`).join('\n') || 'No badges yet'],
    ['wallGrowing', 'Growing Digital Tree', d => `${d.stats.treeLeaves} digital leaves`],
    ['wallClock', 'Clock', () => new Date().toLocaleTimeString('en-SG', {hour:'2-digit', minute:'2-digit'})]
];
const wallCards = wallCardDefinitions.map(([key, label, value]) => {
    const element = document.createElement('section');
    element.className = 'pulse-title-positioned wall-card';
    element.dataset.wallCard = key;
    element.hidden = true;
    const heading = document.createElement('strong');
    heading.textContent = label;
    const content = document.createElement('div');
    content.textContent = 'Loading…';
    element.append(heading, content);
    if (key === 'wallGrowing') {
        const image = document.createElement('img');
        image.src = '/assets/Tree/stage4.png';
        image.alt = '';
        element.insertBefore(image, content);
    }
    document.body.append(element);
    return {key, element, content, value};
});

let wallCardsLoading = false;
let wallCardsUpdated = 0;
async function refreshWallCards() {
    if (wallCardsLoading || Date.now() - wallCardsUpdated < 5000 ||
        !wallCards.some(card => card.element.getClientRects().length)) return;
    wallCardsLoading = true;
    try {
        const response = await fetch('/api/pulse/summary', {cache:'no-store'});
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error('Pulse unavailable');
        for (const card of wallCards) card.content.textContent = card.value(data);
    } catch {
        for (const card of wallCards) card.content.textContent = 'Pulse unavailable';
    } finally {
        wallCardsUpdated = Date.now();
        wallCardsLoading = false;
    }
}

function applyWallCards(layout) {
    for (const {key, element} of wallCards) {
        const p = layout[key];
        element.hidden = !Number.isFinite(p?.x) || !Number.isFinite(p?.y);
        if (!element.hidden) {
            element.style.setProperty('--pulse-title-x', `${p.x}vw`);
            element.style.setProperty('--pulse-title-y', `${p.y}vh`);
        }
    }
    refreshWallCards();
}
