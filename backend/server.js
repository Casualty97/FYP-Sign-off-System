// Owner: shared (lead: Role 3, Jun Kai). Previous team: Preti (52), XY (Xuanyang) (10), Yu Kang (1).
//
//=============================================================
// Yu Kang Change Summary:
//=============================================================
//
// Bluetooth proximity code lives in backend/bluetooth.js (used by auth.js and adminRoutes.js), not here.
// The QR phone-pairing design once described in this header (JWT tokens, /connect, Socket.IO heartbeats,
// kiosks / qr_sessions / device_pairings tables) was never implemented. The kiosk QR comes from
// GET /api/generate-qr below and simply encodes the HTTPS feedback URL.
//
// ============================================================
// XY CHANGE SUMMARY (DONE BY XY)
// ============================================================
//
//changes
// 1. LIVE PULSE ROUTING
//    const pulseRoutes                - Live Pulse API routes for dashboard data (DONE BY XY)
//    app.use('/api/pulse')            - Public Pulse API route wiring (DONE BY XY)
//    app.get('/pulse')                - Public Pulse dashboard page route (DONE BY XY)
//
// 2. ACCESS CONTROL
//    Pulse dashboard                  - Public live-display route; no admin login required (DONE BY XY)
//
// 3. PUBLIC PARAMETER CONFIG ROUTE
//    parametersConfigStore            - Reads shared kiosk parameter settings for public pages (DONE BY XY)
//    GET /api/parameters              - Exposes retention text, pledge examples, tree settings and assets to frontend (DONE BY XY)
//
// 4. KIOSK PHOTO UPLOAD BODY LIMIT
//    upload error middleware          - Returns JSON for oversized uploads instead of an HTML error page (DONE BY XY), now in backend/core/bodyLimit.js
//
//=============================================================
// FIND COMMAND
//    rg -n "XY CHANGE SUMMARY|DONE BY XY" frontend backend
// ============================================================

// ============================================================
// SERVER.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
// 
// 1. DEPENDENCIES & CONFIGURATION
//    require('dotenv').config()       - Load environment variables (DONE BY PRETI)
//    const express                    - Express framework import (DONE BY PRETI)
//    const https                      - HTTPS server module (DONE BY PRETI)
//    const fs                         - File system operations (DONE BY PRETI)
//    const path                       - Path utilities (DONE BY PRETI)
//    const session                    - Express session middleware (DONE BY PRETI)
//    const db                         - Database connection (DONE BY PRETI)
//    const feedbackRoutes             - Feedback routes module (DONE BY PRETI)
//    const adminRoutes                - Admin routes module (DONE BY PRETI)
//    const dataExportRoutes           - Data export routes module (DONE BY PRETI)
//    const pledgeboardRoutes          - Pledgeboard routes module (DONE BY PRETI)
//    const os                         - Operating system utilities (DONE BY PRETI)
//    const emailService               - Email service utilities (DONE BY PRETI)
//    const treeRoutes                 - Tree routes module (DONE BY PRETI)
//    const dataRetentionCleanup       - Data retention cleanup module (DONE BY PRETI)
//    const QRCode                     - QR code generation library (DONE BY PRETI)
//    const app                        - Express application instance (DONE BY PRETI)
//    const PORT                       - Server port number (3000) (DONE BY PRETI)
//
// 2. NETWORK INTERFACE FUNCTIONS
//    function getAllNetworkIPs()      - Get all available network IP addresses (DONE BY PRETI)
//    function getSelectedIP()         - Determine which IP address to use for server (DONE BY PRETI)
//    function getInterfaceForIP()     - Get network interface name for given IP (DONE BY PRETI)
//    const localIP                    - Selected local IP address (DONE BY PRETI)
//    const interfaceName              - Network interface name (DONE BY PRETI)
//
// 3. SSL CERTIFICATE CONFIGURATION
//    const certsDir                   - SSL certificates directory path (DONE BY PRETI)
//    const sslOptions                 - SSL configuration options (DONE BY PRETI), made and checked by core/httpsCert.js (Jun Kai)
//
// 4. MIDDLEWARE CONFIGURATION
//    bodyLimit.apply(app)             - JSON and form bodies with their size limit (backend/core/bodyLimit.js)
//    app.use(session())               - Session middleware configuration (DONE BY PRETI)
//    app.use(express.static())        - Static file serving for frontend (DONE BY PRETI)
//    app.use('/uploads'               - Static file serving for uploads (DONE BY PRETI)
//    app.use('/assets'                - Static file serving for assets (DONE BY PRETI)
//
// 5. API ROUTES (COMBINED - KIOSK + ADMIN)
//    app.use('/api/feedback'          - Feedback submission and management routes (DONE BY PRETI)
//    app.use('/api/admin'             - Admin API routes (DONE BY PRETI)
//    app.use('/api/admin/data-export' - Data export API routes (DONE BY PRETI)
//    app.use('/api/pledgeboard'       - Pledgeboard data routes (DONE BY PRETI)
//    app.use('/api/tree'              - Tree data fetching routes (DONE BY PRETI)
//    app.get('/api/network-interfaces' - Get network interface information (DONE BY PRETI)
//    app.get('/api/server-info'       - Get server configuration information (DONE BY PRETI)
//    app.get('/api/generate-qr'       - Generate QR code for feedback URL (DONE BY PRETI)
//    app.get('/api/test-db'           - Test database connection endpoint (DONE BY PRETI)
//    app.get('/api/status'            - Server status for kiosk monitor (DONE BY PRETI)
//    app.get('/api/test-email-service' - Test email service endpoint (DONE BY PRETI)
//
// 6. PAGE ROUTES (COMBINED - KIOSK + ADMIN)
//    app.get('/feedback'              - Serve feedback HTML page (DONE BY PRETI)
//    app.get('/admin'                 - Serve admin HTML page (DONE BY PRETI)
//    app.get('/pledgeboard'           - Serve pledgeboard HTML page (DONE BY PRETI)
//    app.get('/tree'                  - Serve tree HTML page (DONE BY PRETI)
//    app.get('/3dTree'                - Serve 3D tree HTML page (DONE BY Yu Kang)
//    app.get('/'                      - Redirect root to /feedback (DONE BY PRETI)
//
// 7. SERVER STARTUP FUNCTIONS
//    function printServerInfo()       - Display server information on startup (DONE BY PRETI), certificate warning (Jun Kai)
//    function kioskPageLine()         - One start line: is the kiosk page open now, and why (Jun Kai)
//    function startServer()           - Start HTTPS or HTTP server (DONE BY PRETI)
//    const emailInitialized           - Email service initialization status (DONE BY PRETI)


// ==================== 1. IMPORTS & INITIALIZATION ====================

require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true }); // backend/.env regardless of the working directory
// <Jun Kai start>
require('./core/log').setupLogging(); // request chatter only with LOG_LEVEL=debug
require('./core/log').captureEvents('server'); // warnings and errors also go to logs/app-events-server.jsonl for the anomaly detection
require('./core/sessionSecret').ensure(); // without SESSION_SECRET in .env: a random one saved in backend/data, never the public string
require('./core/keyCheck').warnAtStart(); // the email key, an unfinished key rotation and the database login; warnings only
require('./core/defaultPassword').checkAtStart(); // says so while the public password of database/schema.sql still opens the first admin account
// <Jun Kai end>
const express = require('express');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const paths = require('./core/paths');
const session = require('express-session');
const db = require('./core/db');
const feedbackRoutes = require('./features/feedback/routes');
const adminRoutes = require('./features/admin/routes');
const assetRoutes = require('./features/assets/routes');
const bluetoothAssets = require('./features/assets/bluetooth');
const dataExportRoutes = require('./features/archive/exportRoutes');
const pledgeboardRoutes = require('./features/pledgeboard/routes');
const pulseRoutes = require('./features/pulse/routes');
const os = require('os');
const emailService = require('./features/email/service');
const auth = require('./core/auth');
const parametersConfigStore = require('./features/parameters/store');

// Import tree routes and wire them to the shared DB
const { router: treeRoutes, setDatabase: setTreeDatabase, countLiveTreeLeaves } = require('./features/tree/routes');
const { withAutoTreeStage } = require('./features/parameters/treeStage');
const { serveChosenTree } = require('./features/parameters/treeDisplay');

// Import cleanup module
const dataRetentionCleanup = require('./features/archive/retention');
const kioskScheduler = require('./features/serverControl/scheduler');
const kioskRunLog = require('./features/serverControl/runLog'); // <Jun Kai/> why the kiosk stopped and started
const healthRoutes = require('./features/health/routes');
const healthPublicRoutes = require('./features/health/publicRoutes');
// <Jun Kai start>
const hardwareRoutes = require('./features/hardware/routes');
// <Jun Kai start>
const emailAdminRoutes = require('./features/email/adminRoutes');
// <Jun Kai end>
const hardwareSampler = require('./features/hardware/sampler');
const visitorArchiveRoutes = require('./features/archive/visitorRoutes');
const visitorArchiveScheduler = require('./features/archive/visitorScheduler');
const aiopsRoutes = require('./features/aiops/routes');
const aiopsEngine = require('./features/aiops/engine');
const reliabilityRecorder = require('./features/aiops/reliability');
const maintenanceRoutes = require('./features/maintenance/routes');
const maintenanceRunner = require('./features/maintenance/runner');
const twinRoutes = require('./features/trace/twinRoutes');
// <Jun Kai end>

// Import QR code generation
const QRCode = require('qrcode');

const app = express();
require('./core/securityHeaders').apply(app); // <Jun Kai/> security headers on every answer
// <Jun Kai start> a limit on requests per address (backend/core/requestLimit.js)
const { rateLimit } = require('express-rate-limit');
app.use(rateLimit(require('./core/requestLimit').EVERY_REQUEST));
// <Jun Kai end>
// <Jun Kai start>
const PORT = Number(process.env.PORT) || 3000;
// <Jun Kai end>


// Bind host controls what network interfaces the server listens on. (Done By Yu Kang)
// Default to 0.0.0.0 so phones on the same LAN can connect reliably. (Done By Yu Kang)
function getBindHost() {
    let bindHost = null;
    const args = process.argv.slice(2);

    for (const arg of args) {
        if (arg.startsWith('--bind=')) {
            bindHost = arg.split('=')[1];
            break;
        }
    }

    if (!bindHost && process.env.BIND_HOST) {
        bindHost = process.env.BIND_HOST;
    }

    return bindHost || '0.0.0.0';
}

// ==================== 2. NETWORK INTERFACE FUNCTIONS ====================
// CROSS-PLATFORM: os.networkInterfaces() works on Windows, Linux, and macOS
// Automatically detects WiFi, Ethernet, and other network adapters
// Perfect for QR code generation and mobile device access

// Get all available network interfaces and their IPs
function getAllNetworkIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    
    for (const ifaceName in interfaces) {
        for (const iface of interfaces[ifaceName]) {
            // Skip internal and non-IPv4 addresses
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push({
                    interface: ifaceName,
                    address: iface.address,
                    mac: iface.mac,
                    cidr: iface.cidr
                });
            }
        }
    }
    return ips;
}

// Get selected IP address
function getSelectedIP() {
    // Priority: Command line argument > Environment variable > First available IP
    let selectedIP = null;
    const preferredInterface = process.env.PREFERRED_INTERFACE || 'Wi-Fi 2';
    
    // Check command line arguments (e.g., node server.js --ip=192.168.1.100)
    const args = process.argv.slice(2);
    for (const arg of args) {
        if (arg.startsWith('--ip=')) {
            selectedIP = arg.split('=')[1];
            break;
        }
    }
    
    // Check environment variable
    if (!selectedIP && process.env.SERVER_IP) {
        selectedIP = process.env.SERVER_IP;
    }
    
    // Validate the selected IP is available
    if (selectedIP) {
        const availableIPs = getAllNetworkIPs();
        const isValidIP = availableIPs.some(ip => ip.address === selectedIP);
        
        if (!isValidIP) {
            console.warn(`⚠️  Selected IP "${selectedIP}" is not available on any network interface`);
            console.log('   Available IPs:');
            availableIPs.forEach(ip => {
                console.log(`   - ${ip.address} (${ip.interface})`);
            });
            console.log('   Using first available IP instead');
            selectedIP = null;
        }
    }
    
    // Use first available IP if none selected
    if (!selectedIP) {
        const availableIPs = getAllNetworkIPs();

        // Prefer the configured interface (default: Wi-Fi 2) for mobile/QR access. (Done By Yu Kang)
        const preferredIP = availableIPs.find(
            ip => ip.interface.toLowerCase() === preferredInterface.toLowerCase()
        );

        if (preferredIP) {
            selectedIP = preferredIP.address;
            console.log(`📡 Using preferred interface IP: ${selectedIP} (${preferredIP.interface})`);
            return selectedIP;
        }

        // Skip virtual adapters (VMware, Hyper-V, WSL...) so the QR code gets the Wi-Fi or Ethernet address
        const virtualAdapter = /vmware|vethernet|wsl|hyper-v|virtualbox|vbox|docker|loopback|bluetooth|tailscale|zerotier|npcap|tap-/i;
        const physical = availableIPs.filter((ip) => !virtualAdapter.test(ip.interface));
        const physicalPreferred = physical.find((ip) => /wi-?fi|wlan|ethernet/i.test(ip.interface)) || physical[0];
        if (physicalPreferred) {
            selectedIP = physicalPreferred.address;
            console.log(`📡 Using ${physicalPreferred.interface}: ${selectedIP} (virtual adapters skipped)`);
            return selectedIP;
        }

        if (availableIPs.length > 0) {
            selectedIP = availableIPs[0].address;
            console.log(`📡 Using first available IP: ${selectedIP} (${availableIPs[0].interface})`);
        } else {
            selectedIP = 'localhost';
            console.log('⚠️  No network interfaces found. Using localhost');
        }
    }
    
    return selectedIP;
}

// Get interface name for the selected IP
function getInterfaceForIP(ipAddress) {
    const interfaces = os.networkInterfaces();
    
    for (const ifaceName in interfaces) {
        for (const iface of interfaces[ifaceName]) {
            if (iface.family === 'IPv4' && iface.address === ipAddress) {
                return ifaceName;
            }
        }
    }
    return 'Unknown';
}

const localIP = getSelectedIP();
const interfaceName = getInterfaceForIP(localIP);
const bindHost = getBindHost();

// ==================== 3. SSL CERTIFICATE CONFIGURATION ====================

// <Jun Kai start> the certificate is made on this PC and checked at every start (core/httpsCert.js). The previous one
// was kept in the repo with its key, and it named no address, so no browser could trust it.
const certsDir = paths.CERTS;
const httpsCert = require('./core/httpsCert');
const sslOptions = httpsCert.loadOrMake(certsDir);
// <Jun Kai end>

// ==================== 4. MIDDLEWARE CONFIGURATION ====================

require('./core/bodyLimit').apply(app); // <Jun Kai/> JSON and form bodies: 1 MB, and 50 MB for the picture routes only

// Session middleware - set secure based on HTTPS availability
// app.use(session({
//     secret: process.env.SESSION_SECRET || 'your-secret-key-change-in-production',
//     resave: false,
//     saveUninitialized: false,
//     cookie: { 
//         secure: sslOptions !== null,
//         httpOnly: true,
//         maxAge: 1800000 // 30 minutes
//     }
// }));

app.use(session({
    secret: process.env.SESSION_SECRET || 'your-secret-key-change-in-production',
    // <Jun Kai start> false: a request that did not change the session must not save it again. With true, a request
    // still running at sign out saved the ended session back and the old cookie kept working
    resave: false,
    // <Jun Kai end>
    saveUninitialized: false,
    store: require('./core/sessionStore').create(), // <Jun Kai/> drops the sessions that ran out
    rolling: true,  
    cookie: { 
        secure: sslOptions !== null,
        httpOnly: true,
        maxAge: 1800000,
        sameSite: 'lax'
    }
}));
// <Jun Kai start> "Keep me signed in for 1 day": a valid token cookie signs the admin back in (backend/core/rememberMe.js)
const { restore: rememberRestore, router: rememberRoutes } = require('./core/rememberMe');
// an admin account that was deleted or changed while signed in is signed out at its next request, on every path.
// It stands before the restore below, so a kept sign-in comes back with the account as it is now, or not at all
const adminSessions = require('./core/adminSessions');
const { signedInOrThisPc } = require('./core/localPc'); // for the routes that tell about the server itself
const kioskOpenState = require('./features/serverControl/openState'); // whether the policies have the kiosk open now
const STARTED_AT = new Date().toISOString(); // a kiosk page reloads itself when this changed (heartbeat.js)
// The address to hand out now (the QR code, the page after the PC was off): picked again each time, the way it is
// picked at the start. Right after a power cut the network can come up after the server, and the address picked at
// the start is then localhost or a virtual adapter's. getSelectedIP prints what it picks: not for every QR code.
const addressNow = () => {
    const say = console.log;
    console.log = () => {};
    try { return getSelectedIP(); } finally { console.log = say; }
};
// no admin page waits for ever on a MySQL that hangs (core/readGuard.js). Only the addresses of the admin page, and those of
// the tree when an admin asks: the tree inside the admin page keeps asking after the admin went on to another page. Tablets
// get the visitor form from this server too, and it asks for its questions once, so an error there would stay on the screen.
// It stands before everything that reads the database
const readGuard = db.guardReads();
app.use('/api/admin', (req, res, next) => { req.cameAt = performance.now(); next(); }); // a deletion counts from here (archive/oneDeletion.js)
app.use(['/api/admin', '/api/pledgeboard/admin'], readGuard);
app.use(['/api/tree', '/api/parameters'], (req, res, next) => (req.session.user ? readGuard(req, res, next) : next()));
app.use(['/api/admin', '/api/pledgeboard/admin'], require('./core/requestFaults').watch); // an error in a database callback ends its request only
app.use(adminSessions.dropEnded);
app.use('/api/admin', rememberRestore);
app.use('/api/pledgeboard/admin', rememberRestore); // the admin page's pledge routes ask for a sign-in too
app.use('/api', require('./core/signedInAs').watch); // a change from a page that was opened for another account stops here
app.use(require('./core/auditActions').watch); // the Audit Logs rows of the admin actions that write none themselves
app.use('/api/admin/remember', rememberRoutes);
// sign-out after no activity: the minutes every admin page counts (backend/core/idleSignOut.js)
const { router: idleSignOutRoutes } = require('./core/idleSignOut');
app.use('/api/admin/sign-in-settings', idleSignOutRoutes);
// the History to read only, for the page that opens by itself after the PC was off (serverControl/recoveryView.js)
const { router: recoveryViewRoutes } = require('./features/serverControl/recoveryView');
app.use('/api/admin/recovery-view', recoveryViewRoutes);
// <Jun Kai end>

// Pulse screen is public so it can be shown without an admin session.

// Serve the admin page before static directory handling so /admin and /admin/
// both load the same HTML and use the same absolute asset paths.
app.get(['/admin', '/admin/'], (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'admin', 'admin.html'));
});

// <Jun Kai start> the one table of the kiosk's parts and path check steps, shared with the path check. Plain data
// with no login and no database read, so the Maintenance page still has it while the database is down
app.get('/admin/js/maintenanceDependencies.js', (req, res) => {
    res.type('application/javascript').sendFile(path.join(__dirname, 'features', 'maintenance', 'dependencies.js'));
});
// <Jun Kai end>

// Serve static files
// <Jun Kai start> the two tree pages go through their gated routes, not out as plain files (backend/core/pageGates.js)
app.use(require('./core/pageGates').middleware(paths.FRONTEND));
// <Jun Kai end>
app.use(express.static(paths.FRONTEND));
// <Jun Kai start> visitor files: for a signed-in admin, or the browser that just made the file (backend/core/uploadsGate.js)
app.use('/uploads', require('./core/uploadsGate').gate, express.static(paths.UPLOADS));
// <Jun Kai end>
app.use('/assets', express.static(paths.ASSETS));

// Wire the shared DB into the tree routes
setTreeDatabase(db);

// ==================== 5. API ROUTES ====================

// <Jun Kai start>
// times each feedback submission for the live twin (backend/features/trace/submissionTrace.js), so it comes first
const submissionTrace = require('./features/trace/submissionTrace');
app.use('/api/feedback', submissionTrace.watchSubmissions('main'));
app.use('/api/feedback', require('./core/requestAddress').watch); // for the limit on visitor emails of one address
// <Jun Kai end>
app.use('/api/feedback', feedbackRoutes);
app.use('/api/admin/health', healthRoutes);
app.use('/api/health', healthPublicRoutes);
// <Jun Kai start> the widgets each admin puts on the Dashboard (backend/features/dashboard)
const dashboardRoutes = require('./features/dashboard/routes');
app.use('/api/admin/dashboard', dashboardRoutes);
// <Jun Kai end>
// <Jun Kai start>
app.use('/api/admin/hardware', hardwareRoutes);
// <Jun Kai start>
app.use('/api/admin/email', emailAdminRoutes);
// <Jun Kai end>
app.use('/api/admin/visitor-archive', visitorArchiveRoutes);
app.use('/api/admin/aiops', aiopsRoutes);
app.use('/api/admin/maintenance', maintenanceRoutes);
app.use('/api/admin/twin', twinRoutes); // the recent feedback and its live stream on Maintenance and Diagnostics
// <Jun Kai end>
// <Jun Kai start> a forgotten admin password: a code and a link by email (backend/features/passwordReset). Open without a
// sign-in, on this admin server only. The link starts with the PC's own address, never with the Host header.
const { router: passwordResetRouter, configure: configurePasswordReset } = require('./features/passwordReset/routes');
configurePasswordReset({ linkBase: () => `${sslOptions ? 'https' : 'http'}://${addressNow()}:${PORT}` });
app.use('/api/admin/password-reset', passwordResetRouter);
if (process.env.PASSWORD_RESET_TEST_OUTBOX) console.warn('⚠️  PASSWORD_RESET_TEST_OUTBOX is set: reset emails are written to that file instead of being sent (tests only)');
// <Jun Kai end>
app.use('/api/admin', assetRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/data-export', dataExportRoutes);
app.use('/api/pledgeboard', pledgeboardRoutes);
app.use('/api/pulse', pulseRoutes);

// Tree API for the leaves (names from feedback.db)
app.use('/api/tree', treeRoutes);

app.get('/api/parameters', async (req, res) => {
    try {
        // In Auto, the tree's growth stage follows its leaf count (features/parameters/treeStage.js).
        const parameters = await withAutoTreeStage(parametersConfigStore.readPublicParametersConfig(), countLiveTreeLeaves);
        parameters.featureFlags = require('./features/email/state').flagsForVisitors(parameters.featureFlags); // <Jun Kai/> in this answer only
        res.json({ success: true, parameters });
    } catch (error) {
        console.error('Error loading public parameters:', error);
        res.status(500).json({ success: false, error: 'Failed to load parameters' });
    }
});

// API endpoint to get all network interfaces
app.get('/api/network-interfaces', signedInOrThisPc, (req, res) => { // <Jun Kai/> a signed-in admin, or a request made on this PC
    const interfaces = getAllNetworkIPs();
    res.json({
        interfaces: interfaces,
        current: {
            ip: localIP,
            interface: interfaceName,
            port: PORT
        }
    });
});

// API endpoint to get server info (IP, protocol, QR code)
app.get('/api/server-info', signedInOrThisPc, (req, res) => { // <Jun Kai/> a signed-in admin, or a request made on this PC
    const protocol = sslOptions ? 'https' : 'http';
    const url = `${protocol}://${localIP}:${PORT}/feedback`;
    
    res.json({
        ip: localIP,
        bindHost: bindHost,
        interface: interfaceName,
        port: PORT,
        protocol: protocol,
        url: url,
        httpsAvailable: sslOptions !== null,
        networkInterfaces: getAllNetworkIPs(),
        certsPath: sslOptions ? certsDir : null
    });
});

// Generate QR code endpoint
app.get('/api/generate-qr', async (req, res) => {
    try {
        const protocol = sslOptions ? 'https' : 'http';
        // <Jun Kai start> the address the PC has now, and whether a tablet can use it (core/pcAddress.js)
        const address = addressNow(), chosen = address === process.env.SERVER_IP || process.argv.includes(`--ip=${address}`);
        const forTablets = require('./core/pcAddress').forTablets(getAllNetworkIPs(), address, chosen);
        const url = `${protocol}://${address}:${PORT}/feedback`;
        // <Jun Kai end>
        
        
        const qrSvg = await QRCode.toString(url, {
            type: 'svg',
            errorCorrectionLevel: 'H',
            margin: 1,
            width: 200,
            color: {
                dark: '#000000',
                light: '#ffffff'
            }
        });
        
        res.json({
            success: true,
            qrSvg: qrSvg,
            url: url,
            ip: localIP,
            interface: interfaceName,
            port: PORT,
            forTablets // <Jun Kai/>
        });
    } catch (error) {
        console.error('Error generating QR code:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Failed to generate QR code' 
        });
    }
});

// Test route
app.get('/api/test-db', signedInOrThisPc, (req, res) => { // <Jun Kai/> a signed-in admin, or a request made on this PC
    db.query(
        "SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = ?",
        [process.env.DB_NAME || 'dp_kiosk_db'],
        (err, results) => {
            if (err) {
                return res.status(500).json({ error: 'Database error: ' + err.message });
            }
            res.json({
                message: 'MySQL database is working!',
                tables: results.length > 0 ? results.map(r => r.TABLE_NAME) : 'No tables found',
                database: process.env.DB_NAME || 'dp_kiosk_db'
            });
        }
    );
});

// Status endpoint for kiosk status monitor
// Returns online: true for standalone mode (Windows/testing without gateway)
// In production with gateway, the gateway handles this endpoint
app.get('/api/status', (req, res) => {
    res.json({
        online: true,
        mode: 'standalone',
        server: 'kiosk',
        message: 'Server is running (standalone mode)',
        timestamp: new Date().toISOString(),
        // <Jun Kai start> for the kiosk page (frontend/feedback/js/heartbeat.js): when this server started, and whether
        // the policies have the kiosk open now ({ open, opensAt, closedBy })
        startedAt: STARTED_AT,
        ready: db.reached(), // false: the database has not answered since this server started
        ...kioskOpenState.current()
        // <Jun Kai end>
    });
});

// ==================== 6. PAGE ROUTES ====================

app.get('/feedback', (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'feedback', 'feedback.html'));
});

app.get('/pledgeboard', (req, res) => { // <Jun Kai/> phones and tablets too, as on the kiosk server
    res.sendFile(path.join(paths.FRONTEND, 'Pledgeboard', 'Pledgeboard.html'));
});

app.get(['/admin', '/admin/'], (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'admin', 'admin.html'));
});

// <Jun Kai start> The Tree Animation Demo shows the 3D tree by default and the 2D tree with ?tree=2d (its dock switches
// between them), whichever tree the wall shows: Wei Jie's tree page with the demo dock's script and styles added to its
// head (frontend/treeDemo/), so his page files stay as they are.
app.get(['/tree-demo', '/tree-demo/'], auth.requireAuth, (req, res) => {
    const page = req.query.tree === '2d' ? path.join(paths.FRONTEND, 'tree', 'tree.html') : path.join(paths.FRONTEND, '3dTree', '3dTree.html');
    fs.readFile(page, 'utf8', (err, html) => {
        if (err) return res.status(500).send('The tree page could not be read.');
        const demo = '  <link rel="stylesheet" href="/treeDemo/treeDemo.css">\n  <script src="/treeDemo/treeDemo.js"></script>\n</head>';
        res.type('html').set('Cache-Control', 'no-store').send(html.replace('</head>', demo));
    });
});
// <Jun Kai end>

// <Jun Kai start> The Tree Settings preview (admin/js/treeAdjustment.js) shows either tree before the choice between
// them is saved, so these two addresses skip the move to the chosen tree below. Signed in only, as the demo.
app.get('/tree-preview/2d', auth.requireAuth, (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'tree', 'tree.html'));
});
app.get('/tree-preview/3d', auth.requireAuth, (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, '3dTree', '3dTree.html'));
});
// <Jun Kai end>

// The 2D or 3D tree, as chosen in the admin's Display 2D/3D Tree: the other address goes straight to the
// chosen tree (features/parameters/treeDisplay.js).
app.get('/tree', serveChosenTree('2d', (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'tree', 'tree.html'));
}));

app.get(['/3dTree', '/3dtree'], serveChosenTree('3d', (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, '3dTree', '3dTree.html'));
}));

app.get('/pulse', (req, res) => {
    res.sendFile(path.join(paths.FRONTEND, 'pulse', 'pulse.html'));
});

// Default redirect
app.get('/', (req, res) => {
    res.redirect('/feedback');
});

// ==================== 7. CERTIFICATE & SERVER FUNCTIONS ====================

// Start server
function startServer() {
    // DB schema is provided in database/schema.sql; run manually or via migration (Done By Yu Kang)

    let server;
    if (sslOptions) {
        server = https.createServer(sslOptions, app);
    } else {
        server = http.createServer(app);
    }

    server.on('error', (err) => {
        console.error(err.code === 'EADDRINUSE' ? `❌ Port ${PORT} is already in use (another server.js running?)` : `❌ Server failed to start: ${err.message}`);
        process.exit(1);
    });
    server.listen(PORT, bindHost, () => {
        printServerInfo(!!sslOptions);
        bluetoothAssets.startBluetoothScanner();
        submissionTrace.startCleanup(); // <Jun Kai/> deletes live twin rows older than 30 days
    });
}

function printServerInfo(isHttps) {
    const protocol = isHttps ? 'HTTPS' : 'HTTP';
    const availableIPs = getAllNetworkIPs();
    const platform = os.platform();
    const platformNames = {
        'win32': 'Windows',
        'linux': 'Linux',
        'darwin': 'macOS',
        'freebsd': 'FreeBSD'
    };
    
    console.log('\n🌐 ============================================');
    console.log('   FEEDBACK KIOSK SERVER');
    console.log('============================================');
    console.log(`💻 Platform: ${platformNames[platform] || platform}`);
    console.log(`🔌 Bind Host: ${bindHost}`);
    console.log(`📡 Selected Interface: ${interfaceName}`);
    console.log(`📡 Selected IP: ${localIP}`);
    console.log(`🚀 ${protocol}: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}`);
    console.log(`📊 Feedback: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/feedback`);
    console.log(`🏆 Pledgeboard: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/pledgeboard`);
    console.log(`🌳 Tree: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/tree`);
    console.log(`🌳 3D Tree: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/3dTree`);
    console.log(`⚙️  Admin: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/admin`);
    console.log(`📦 Data Export: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/api/admin/data-export`); 
    console.log(`📅 Started: ${new Date().toLocaleString('en-SG', { timeZone: 'Asia/Singapore' })}`);
    console.log('🌏 Timezone: Singapore (UTC+8)');
    console.log(`🗄️  Database: MySQL (${process.env.DB_NAME || 'dp_kiosk_db'})`);
    console.log(`🔐 HTTPS certificate: ${isHttps ? path.join(certsDir, httpsCert.CERT_FILE) : 'none, so plain http'}`); // <Jun Kai/>
    console.log('============================================');

    console.log('\n🌐 Available Network Interfaces:');
    if (availableIPs.length > 0) {
        availableIPs.forEach(ip => {
            const indicator = ip.address === localIP ? '→ ' : '  ';
            console.log(`   ${indicator}${ip.address} (${ip.interface}) ${ip.cidr ? `[${ip.cidr}]` : ''}`);
        });
    } else {
        console.log('   No network interfaces found');
    }
    // <Jun Kai start> two things worth knowing at the start, so the terminal answers them without the admin page
    console.log(`\n${kioskPageLine()}`);
    // a browser warns at an address the certificate does not name, for example after the PC joined another network
    if (isHttps && !httpsCert.namesAddress(sslOptions.cert, localIP)) {
        console.log(`⚠️  The HTTPS certificate does not name ${localIP}, so a browser that opens https://${localIP}:${PORT} says "Not secure". To fix it: npm run cert:renew, restart, then npm run cert:trust.`);
    }
    // <Jun Kai end>
    
    console.debug('\n📱 Mobile Access (QR Code URLs):');
    console.debug(`   Feedback: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/feedback`);
    console.debug(`   Pledgeboard: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/pledgeboard`);
    console.debug(`   QR API: ${isHttps ? 'https' : 'http'}://${localIP}:${PORT}/api/generate-qr`);
    
    // Platform-specific tips
    if (platform === 'win32') {
        console.debug('\n💡 Windows Tips:');
        console.debug('   • Use start-simple.bat for easy testing');
        console.debug('   • Check firewall for ports 3000-3002');
        console.debug('   • For production, use Linux with systemd');
    } else if (platform === 'linux') {
        console.debug('\n💡 Linux Tips:');
        console.debug('   • Use systemctl for service management');
        console.debug('   • Check firewall: sudo ufw status');
        console.debug('   • For scheduling: Use kiosk-schedules.json');
    }
    
    console.log('============================================\n');

    // Initialize data retention cleanup system
    dataRetentionCleanup.initializeCleanup();
    // Schedules (record each switch-off, start the kiosk server when a policy needs it); off with KIOSK_AUTOMATION=off
    kioskScheduler.start();
    // <Jun Kai start>
    // audit entries wait in files on this PC while the database is down; first, so everything below can use it
    require('./core/pendingAudit').start();
    // from when on every change of an admin has an audit row, for the incident file
    require('./core/auditSince').start();
    // why the last run ended and this one began, and the policy check after the PC was off (History on Server Schedule)
    kioskRunLog.begin({ port: PORT, https: isHttps, host: addressNow });
    hardwareSampler.start();
    // anomaly detection: health recorder, log reader and the incident checks (System Health page); the visitor path
    // check's runs are read at each check, so its faults become incidents too. Fault emails link to this PC's own address
    aiopsEngine.start({ maintenance: () => maintenanceRunner.pathInput(), linkBase: () => `${sslOptions ? 'https' : 'http'}://${addressNow()}:${PORT}` });
    // uptime, time to detect and time to recover of each finished day, worked out once an hour (reliability_daily)
    reliabilityRecorder.start();
    // this server's own CPU, memory, delays and database waits every 30 s, for the incident file (aiops/serverReadings.js)
    require('./features/aiops/serverReadings').start({ server: 'admin', pools: db.pools, onNewPool: db.onNewPool });
    // a saved copy of those readings for each time an incident opened, because the readings themselves are deleted
    // after 3 days (maintenance/incidentEvidence.js). It only writes files; it starts no action and sends nothing
    require('./features/maintenance/incidentEvidence').start();
    if (process.env.MAINTENANCE_TEST_OUTBOX) console.warn('⚠️  MAINTENANCE_TEST_OUTBOX is set: fault emails are written to that file instead of being sent (tests only)');
    visitorArchiveScheduler.start(); // finishes interrupted archives, then automatic archiving and file expiry
    require('./features/feedback/emailLookup').start(); // fills users.email_lookup for visitors saved without it
    // the visitor path check (Maintenance page) asks this server the way a kiosk would, on the address it listens on
    maintenanceRunner.startOnServer({ port: PORT, host: bindHost, cert: sslOptions ? sslOptions.cert : null });
    // <Jun Kai end>
}

// <Jun Kai start>
// One line at the start: is the kiosk page open now, and why. It is the same answer the kiosk page gets (openState.js),
// so a kiosk that always shows its closed screen is explained in the terminal too.
function kioskPageLine() {
    try {
        const state = kioskOpenState.work();
        if (state.open) {
            const setting = String(process.env.KIOSK_AUTOMATION || 'on').toLowerCase();
            const why = setting === 'off' ? 'automation is off on this machine'
                : setting === 'dry-run' ? 'automation only logs on this machine'
                : !kioskOpenState.hoursKnown() ? 'the mode or the policies could not be read'
                : require('./features/serverControl/control').readModeConfig().mode !== 'auto' ? 'Manual mode' : 'Automatic mode';
            return `🚪 Kiosk page: open now (${why})`;
        }
        if (state.byAdmin) return '🚪 Kiosk page: closed by an admin (Close kiosk, Manual mode). Start kiosk on the Operating Hours page opens it again.';
        const by = state.closedBy ? ` by the Stop policy "${state.closedBy}"` : '';
        if (state.opensAt) {
            const opens = new Date(state.opensAt).toLocaleString('en-SG', { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
            return `🚪 Kiosk page: closed now${by || ' (off hours)'}, opens ${opens}`;
        }
        return `🚪 Kiosk page: closed${by}, and no enabled policy opens it again (Automatic mode). On the Operating Hours page, switch to Manual mode or switch on a policy.`;
    } catch {
        return '🚪 Kiosk page: could not tell whether it is open (the schedule files could not be read)';
    }
}
// <Jun Kai end>

// ==================== 8. SERVER STARTUP & INITIALIZATION ====================

// Email test endpoint
app.get('/api/test-email-service', signedInOrThisPc, (req, res) => { // <Jun Kai/> a signed-in admin, or a request made on this PC
    const emailInitialized = emailService.initEmailService();
    if (emailInitialized) {
        res.json({ 
            success: true, 
            message: 'Email service initialized',
            smtpUser: process.env.SMTP_USER || 'Using default'
        });
    } else {
        res.json({ 
            success: false, 
            message: 'Email service failed to initialize',
            error: 'Check SMTP credentials'
        });
    }
});

// Initialize email service
emailService.startEmail({ linkBase: () => `${sslOptions ? 'https' : 'http'}://${addressNow()}:${PORT}` }); // <Jun Kai/>

// Display help if requested
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
    console.log('\nUsage:');
    console.log('  node server.js [options]');
    console.log('\nOptions:');
    console.log('  --ip=<IP_ADDRESS>    Specify the IP address to bind to');
    console.log('  --bind=<HOST>        Specify bind host (default: 0.0.0.0)');
    console.log('  --help, -h           Show this help message');
    console.log('\nExamples:');
    console.log('  node server.js --ip=192.168.1.100');
    console.log('  node server.js --ip=10.0.0.5');
    console.log('\nEnvironment Variables:');
    console.log('  SERVER_IP=<IP_ADDRESS>  Specify IP via environment variable');
    console.log('  PREFERRED_INTERFACE=<NAME> Prefer adapter when auto-selecting IP (default: Wi-Fi 2)');
    console.log('  BIND_HOST=<HOST>        Specify bind host (default: 0.0.0.0)');
    console.log('  PORT=<PORT_NUMBER>      Change port (default: 3000)');
    console.log('\nAvailable IPs:');
    const availableIPs = getAllNetworkIPs();
    if (availableIPs.length > 0) {
        availableIPs.forEach(ip => {
            console.log(`  - ${ip.address} (${ip.interface})`);
        });
    } else {
        console.log('  No network interfaces found');
    }
    console.log('');
    process.exit(0);
}

// Start the server
process.once('exit', () => bluetoothAssets.stopBluetoothScanner());
startServer();

// ==================== PLATFORM-SPECIFIC NOTES ====================
// 
// WINDOWS (Testing/Development):
// - Use start-simple.bat to start all servers
// - Run node find-ip.js to get network IP for QR codes
// - Mobile devices must be on same WiFi network
// - Accept self-signed certificate warning in browsers
// - For firewall: netsh advfirewall firewall add rule name="Kiosk" dir=in action=allow protocol=TCP localport=3000-3002
//
// LINUX (previous team's design, see legacy/README.md; not used by the current Windows deployment):
// - systemd services (gateway.service, admin.service, kiosk.service)
// - scheduleRunner.js with cron for automated scheduling
// - For firewall: sudo ufw allow 3000:3002/tcp
// - SSL certificates in /certs/ directory
//
// BOTH PLATFORMS:
// - Network IP detection works automatically
// - QR codes use detected network IP
// - Self-signed SSL certificates auto-generated
// - Database connection via db.js (MySQL)
// - Environment variables in .env file
//
// ============================================================
