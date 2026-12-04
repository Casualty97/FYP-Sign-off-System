// Owner: Role 3, Jun Kai.
// The widgets an admin can put on the Dashboard: each type with its name, its group in the widget gallery, the sizes
// it can take and the size it starts with. The page draws them (frontend/admin/js/dashboardWidgets.js) and the server
// checks a saved layout against this list (layout.js).
// <Jun Kai start>
// columns and rows a size takes on the board: Small, Medium, Large, Extra large
const SIZES = { S: [1, 1], M: [2, 1], L: [2, 2], XL: [4, 2] };

// the periods of the Feedback trends chart (GET /api/admin/visitor-trends?range=)
const RANGES = ['week', 'month', 'year'];

const GROUPS = [
    { key: 'visitors', label: 'Visitors' },
    { key: 'tree', label: 'Tree' },
    { key: 'kiosk', label: 'Kiosk' },
    { key: 'monitoring', label: 'Monitoring' },
    { key: 'data', label: 'Data' },
    { key: 'shortcuts', label: 'Shortcuts' }
];

// hasRange: the widget keeps a period of its own. roles: only these roles may have the widget, because the route its
// numbers come from lets no other role in (a type without roles is for every signed in role)
const TYPES = [
    { type: 'today', name: 'Feedback today', group: 'visitors', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'month', name: 'This month', group: 'visitors', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'trends', name: 'Feedback trends', group: 'visitors', sizes: ['M', 'L', 'XL'], defaultSize: 'XL', hasRange: true },
    { type: 'breakdown', name: 'Feedback breakdown', group: 'visitors', sizes: ['S', 'M'], defaultSize: 'M' },
    { type: 'visitors', name: 'Visitors', group: 'visitors', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'passport', name: 'Journey Passport', group: 'visitors', sizes: ['M', 'L'], defaultSize: 'M' },
    { type: 'stamps', name: 'Most stamps', group: 'visitors', sizes: ['M', 'L'], defaultSize: 'L' },
    { type: 'leaves', name: 'Leaves', group: 'tree', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'pledges', name: 'Pledges', group: 'tree', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'daily', name: 'Daily leaves and pledges', group: 'tree', sizes: ['M', 'L'], defaultSize: 'M' },
    { type: 'kiosk', name: 'Kiosk', group: 'kiosk', sizes: ['S', 'M'], defaultSize: 'M' },
    { type: 'needs', name: 'Needs you', group: 'kiosk', sizes: ['M', 'L'], defaultSize: 'L' },
    { type: 'alerts', name: 'Intervention alerts', group: 'kiosk', sizes: ['M', 'L'], defaultSize: 'M' },
    { type: 'status', name: 'System status', group: 'kiosk', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'hardware', name: 'Hardware', group: 'monitoring', sizes: ['S', 'M', 'L'], defaultSize: 'M' },
    { type: 'forecast', name: 'Disk forecast', group: 'monitoring', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'incidents', name: 'Incidents', group: 'monitoring', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'health', name: 'System Health', group: 'monitoring', sizes: ['S', 'M'], defaultSize: 'S' },
    { type: 'archive', name: 'Visitor Data Archive', group: 'data', sizes: ['S', 'M'], defaultSize: 'S', roles: ['system_admin'] },
    { type: 'audit', name: 'Audit log', group: 'data', sizes: ['M', 'L'], defaultSize: 'M', roles: ['system_admin'] },
    { type: 'actions', name: 'Quick actions', group: 'shortcuts', sizes: ['S', 'M'], defaultSize: 'M' }
];

// the board of an admin who has not changed anything: the cards of the Overview the Dashboard had before
const STANDARD = [
    { type: 'today', size: 'S' },
    { type: 'month', size: 'S' },
    { type: 'leaves', size: 'S' },
    { type: 'pledges', size: 'S' },
    { type: 'kiosk', size: 'M' },
    { type: 'trends', size: 'XL' },
    { type: 'needs', size: 'L' },
    { type: 'daily', size: 'M' },
    { type: 'breakdown', size: 'M' },
    { type: 'actions', size: 'M' }
];

// The standard board of each role: the old Overview with the newer widgets that role may use after it, filling the 6
// columns with no gap. The Kiosk card opens Operating Hours, a System Admin page, so the IT roles get Incidents in its
// place. IT Staff opens the same pages as IT Admin (it only may not delete), so the two get the same board. A role
// not listed here gets STANDARD.
const IT_BOARD = [
    { type: 'today', size: 'S' },
    { type: 'month', size: 'S' },
    { type: 'leaves', size: 'S' },
    { type: 'pledges', size: 'S' },
    { type: 'incidents', size: 'M' },
    { type: 'trends', size: 'XL' },
    { type: 'needs', size: 'L' },
    { type: 'daily', size: 'M' },
    { type: 'breakdown', size: 'M' },
    { type: 'actions', size: 'M' },
    { type: 'health', size: 'M' },
    { type: 'hardware', size: 'M' },
    { type: 'forecast', size: 'M' }
];
const STANDARDS = {
    system_admin: [
        ...STANDARD,
        { type: 'health', size: 'M' },
        { type: 'incidents', size: 'M' },
        { type: 'hardware', size: 'M' },
        { type: 'forecast', size: 'M' },
        { type: 'archive', size: 'M' },
        { type: 'audit', size: 'M' }
    ],
    IT_admin: IT_BOARD,
    IT_staff: IT_BOARD
};

module.exports = { SIZES, RANGES, GROUPS, TYPES, STANDARD, STANDARDS };
// <Jun Kai end>
