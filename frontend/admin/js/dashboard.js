// Owner: Role 3, Jun Kai.
// Part 4/30 of the admin page: the Dashboard's two entry points and the trend chart of Feedback Reports (load order in admin.html).
// ==================== 4. DASHBOARD MANAGEMENT ====================
// Global chart instances
let visitorTrendsChart = null;
let currentChartRange = 'week';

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

// the axes of a chart follow light and dark (the graph of Feedback Reports)
function dashboardChartColors() {
    const dark = document.documentElement.dataset.theme === 'dark';
    return { text: dark ? '#cbd5e1' : '#475569', grid: dark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.07)' };
}
// <Jun Kai end>

// ==================== CHART FUNCTIONALITY (UPDATED FOR REAL DATA) ====================

// Load feedback trends data from REAL database
async function loadVisitorTrendsData() {
    try {
        console.log('📈 Fetching REAL feedback trends from database...');
        
        const response = await fetch('/api/admin/visitor-trends?range=' + currentChartRange);
        
        if (response.ok) {
            const data = await response.json();
            
            if (data.success && data.data) {
                console.log('✅ Got REAL feedback trends data');
                
                const hasData = data.data.feedbackData.some(f => f > 0);
                
                if (!hasData) {
                    console.log('ℹ️  No feedback data yet - showing empty chart');
                }
                
                // Only pass feedback data (no visitor data)
                createVisitorTrendsChart(
                    data.data.labels, 
                    data.data.feedbackData
                );
                return;
            }
        }
        
        console.log('⚠️  Feedback trends API not available - showing empty chart');
        createEmptyVisitorTrendsChart();
        
    } catch (error) {
        console.error('❌ Error loading feedback trends:', error);
        createEmptyVisitorTrendsChart();
    }
}

function getVisitorTrendsCanvas() {
    // <Jun Kai/> the graph of Feedback Reports; the Dashboard draws its own trend in a widget (dashboardWidgets.js)
    return document.getElementById('feedbackTrendChart');
}

// Create feedback trends chart (feedback only - no visitor data)
function createVisitorTrendsChart(labels, feedbackData) {
    const ctx = getVisitorTrendsCanvas();
    if (!ctx) {
        console.warn('visitorTrendsChart canvas not found');
        return;
    }
    
    if (visitorTrendsChart) {
        visitorTrendsChart.destroy();
    }
    const colors = dashboardChartColors(); // <Jun Kai/> the axes follow light and dark

    visitorTrendsChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Feedback',
                    data: feedbackData,
                    borderColor: 'rgb(37, 99, 235)',
                    backgroundColor: 'rgba(37, 99, 235, 0.1)',
                    borderWidth: 2.5,
                    fill: true,
                    tension: 0.35,
                    pointRadius: 3.5,
                    pointBackgroundColor: 'rgb(37, 99, 235)',
                    pointBorderColor: '#fff',
                    pointBorderWidth: 2,
                    pointHoverRadius: 6
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                intersect: false,
                mode: 'index'
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'bottom',
                    labels: {
                        usePointStyle: true,
                        padding: 15,
                        font: {
                            size: 12,
                            weight: '500'
                        }
                    }
                },
                tooltip: {
                    backgroundColor: 'rgba(0, 0, 0, 0.8)',
                    padding: 12,
                    titleColor: '#fff',
                    titleFont: {
                        size: 13,
                        weight: 'bold'
                    },
                    bodyColor: '#fff',
                    bodyFont: {
                        size: 12
                    },
                    borderColor: 'rgba(255, 255, 255, 0.1)',
                    borderWidth: 1,
                    displayColors: true,
                    callbacks: {
                        label: function(context) {
                            return ' ' + context.dataset.label + ': ' + context.parsed.y;
                        }
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    grace: '10%', // <Jun Kai/> room above the highest point, so the smooth line is not cut off
                    grid: {
                        color: colors.grid, // <Jun Kai/>
                        drawBorder: false
                    },
                    ticks: {
                        precision: 0,
                        color: colors.text, // <Jun Kai/>
                        font: {
                            size: 11
                        }
                    }
                },
                x: {
                    grid: {
                        display: false,
                        drawBorder: false
                    },
                    ticks: {
                        color: colors.text, // <Jun Kai/>
                        font: {
                            size: 10
                        }
                    }
                }
            }
        }
    });

    console.log('✅ Visitor trends chart created with REAL data');
}

// Fallback for empty visitor trends
function createEmptyVisitorTrendsChart() {
    const labels = [];
    const emptyData = [];
    
    for (let i = 6; i >= 0; i--) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        const dayName = date.toLocaleDateString('en-US', { weekday: 'short' });
        const dateLabel = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        labels.push(`${dayName}\n${dateLabel}`);
        emptyData.push(0);
    }
    
    createVisitorTrendsChart(labels, emptyData, emptyData);
}

// Fallback to sample data (only if API completely fails)
function createVisitorTrendsChartWithSampleData() {
    const labels = [];
    const visitorData = [];
    const feedbackData = [];
    
    for (let i = 6; i >= 0; i--) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        labels.push(date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
        visitorData.push(Math.floor(Math.random() * 50) + 30);
        feedbackData.push(Math.floor(Math.random() * 30) + 10);
    }
    
    createVisitorTrendsChart(labels, visitorData, feedbackData);
}

// Update chart range
function updateChartRange(range, button) {
    currentChartRange = range;
    // <Jun Kai start> only the buttons next to the pressed one change: before, every chart button on the page lost its
    // active look (also Bar and Line). The old buttons pass no button, so the click event finds it.
    const pressed = button || (typeof event !== 'undefined' && event && event.target ? event.target.closest('button') : null);
    if (pressed && pressed.parentElement) {
        pressed.parentElement.querySelectorAll('button').forEach(btn => {
            btn.classList.toggle('active', btn === pressed);
            if (btn.hasAttribute('aria-pressed')) btn.setAttribute('aria-pressed', btn === pressed ? 'true' : 'false');
        });
    }
    // <Jun Kai end>

    loadVisitorTrendsData(); // <Jun Kai/> the graph itself shows the change, no extra message
}


// ==================== INITIALIZATION ====================

// Initialize dashboard when page loads
document.addEventListener('DOMContentLoaded', () => {
    // Check if Chart.js is loaded
    if (typeof Chart === 'undefined') {
        console.warn('⚠️ Chart.js not loaded. Please add it to your HTML.');
        console.warn('Add this line to your admin.html <head>:');
        console.warn('<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>');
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

