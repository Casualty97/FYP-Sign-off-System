// Owner: Role 3, Jun Kai.
// Part 4/30 of the admin page: the Dashboard's two entry points (load order in admin.html).
// ==================== 4. DASHBOARD MANAGEMENT ====================
// <Jun Kai start> The Dashboard is a board of widgets (dashboardBoard.js places them, dashboardWidgets.js loads and
// draws their numbers). These two names stay because the sign in, the page start and the sidebar call them.
// Opens the board: the first call gets the admin's layout, every later call loads the numbers again.
async function loadDashboardData() {
    try {
        await dashboardBoard.load();
    } catch (error) {
        console.error('Error loading the dashboard:', error);
        showNotification('Error loading dashboard data', 'error');
    }
}

// The Refresh button: the icon turns once while the numbers load again
function refreshDashboard() {
    const btn = document.getElementById('dashboard-refresh-btn');
    if (btn) {
        btn.classList.add('is-spinning');
        setTimeout(() => btn.classList.remove('is-spinning'), 900);
    }
    loadDashboardData();
    showNotification('Dashboard refreshed', 'success');
}
// <Jun Kai end>


// ==================== INITIALIZATION ====================

// Initialize dashboard when page loads
document.addEventListener('DOMContentLoaded', () => {
    // Check if Chart.js is loaded
    if (typeof Chart === 'undefined') {
        console.warn('Chart.js did not load: frontend/admin/vendor/chart.umd.js is missing or was changed'); // <Jun Kai/>
    } else {
        console.log('✅ Chart.js is loaded and ready');
    }
});

/* ==================== HELPER FUNCTIONS ====================
 * These can be used throughout the admin panel
 */

// Format number with commas
function formatNumber(num) {
    return num.toLocaleString();
}

// Calculate percentage
function calculatePercentage(value, total) {
    if (total === 0) return 0;
    return Math.round((value / total) * 100);
}

// Format date for display
function formatDate(date) {
    return new Date(date).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
    });
}

// Format time for display
function formatTime(date) {
    return new Date(date).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit'
    });
}

console.log('✅ Enhanced dashboard JavaScript loaded - Updated version with working charts');

