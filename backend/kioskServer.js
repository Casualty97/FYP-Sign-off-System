// Owner: shared (lead: Role 3, Jun Kai). Previous team: Preti (48), XY (Xuanyang) (6), Caeden (4), Yu Kang (1).
// ============================================================
// XY CHANGE SUMMARY (DONE BY XY)
// ============================================================
//
// 1. LIVE PULSE ROUTING
//    const pulseRoutes                - Live Pulse API routes for kiosk server mode (DONE BY XY)
//    app.use('/api/pulse')            - Public Pulse API route wiring (DONE BY XY)
//    app.get('/pulse')                - Public Pulse dashboard page route (DONE BY XY)
//
// 2. ACCESS CONTROL
//    Pulse dashboard                  - Public live-display route; no admin login required (DONE BY XY)
//
// FIND COMMAND
//    rg -n "XY CHANGE SUMMARY|DONE BY XY" frontend backend
//
// CAEDEN CHANGE SUMMARY (DONE BY CAEDEN)
// ============================================================
//
// 1. PUBLIC PARAMETER CONFIG ROUTE
//    const parametersConfigStore      - Read shared kiosk parameter configuration (DONE BY CAEDEN)
//    GET /api/parameters              - Expose saved feedback/tree visual parameters to kiosk pages (DONE BY CAEDEN)
//
// FIND COMMAND
//    rg -n "DONE BY CAEDEN|CAEDEN CHANGE SUMMARY" frontend backend
// ============================================================

// ============================================================
// KIOSKSERVER.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
// 
// 1. DEPENDENCIES & CONFIGURATION
//    require('dotenv').config()       - Load environment variables (DONE BY PRETI)
//    const express                    - Express framework import (DONE BY PRETI)
//    const https                      - HTTPS server module (DONE BY PRETI)
//    const fs                         - File system operations (DONE BY PRETI)
//    const path                       - Path utilities (DONE BY PRETI)
//    const session                    - Express session middleware (DONE BY PRETI)
//    const os                         - Operating system utilities (DONE BY PRETI)
//    const db                         - Database connection (DONE BY PRETI)
//    const feedbackRoutes             - Feedback routes module (DONE BY PRETI)
//    const pledgeboardRoutes          - Pledgeboard routes module (DONE BY PRETI)
//    const emailService               - Email service utilities (DONE BY PRETI)
//    const treeRoutes                 - Tree routes module (DONE BY PRETI)
//    const dataRetentionCleanup       - Data retention cleanup module (DONE BY PRETI)
//    const QRCode                     - QR code generation library (DONE BY PRETI)
//    const app                        - Express application instance (DONE BY PRETI)
//    const PORT                       - Server port number (3003, this PC only, plain http) (DONE BY PRETI)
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
//    const sslOptions                 - SSL configuration options (DONE BY PRETI), read by core/httpsCert.js (Jun Kai)
//
// 4. MIDDLEWARE CONFIGURATION
//    bodyLimit.apply(app)             - JSON and form bodies with their size limit (backend/core/bodyLimit.js)
//    app.use(session())               - Session middleware configuration (DONE BY PRETI)
//    app.use(express.static())        - Static file serving for frontend (DONE BY PRETI)
//    app.use('/uploads'               - Static file serving for uploads (DONE BY PRETI)
//    app.use('/assets'                - Static file serving for assets (DONE BY PRETI)
//
// 5. API ROUTES (KIOSK)
//    app.use('/api/feedback'          - Feedback submission and management routes (DONE BY PRETI)
//    app.use('/api/pledgeboard'       - Pledgeboard data routes (DONE BY PRETI)
//    app.use('/api/tree'              - Tree data fetching routes (DONE BY PRETI)
//    app.get('/api/network-interfaces' - Get network interface information (DONE BY PRETI)
//    app.get('/api/server-info'       - Get server configuration information (DONE BY PRETI)
//    app.get('/api/generate-qr'       - Generate QR code for the HTTPS feedback URL (port 3000) (DONE BY PRETI)
//    app.get('/api/test-db'           - Test database connection endpoint (DONE BY PRETI)
//    app.get('/api/test-email-service' - Test email service endpoint (DONE BY PRETI)
//    app.get('/api/status'            - Server status for offline.html auto-refresh (DONE BY PRETI)
//
// 6. PAGE ROUTES (KIOSK)
//    app.get('/feedback'              - Serve feedback HTML page (DONE BY PRETI)
//    app.get('/pledgeboard'           - Serve pledgeboard HTML page (DONE BY PRETI)
//    app.get('/tree'                  - Serve tree HTML page (DONE BY PRETI)
//    app.get('/3dTree'                - Serve 3D tree HTML page (DONE BY Yu Kang)
//    app.get('/'                      - Redirect root to /feedback (DONE BY PRETI)
//
// 7. SERVER STARTUP FUNCTIONS
//    function printServerInfo()       - Display server information on startup (DONE BY PRETI), what it really is (Jun Kai)
//    function startServer()           - Start HTTP server on localhost:3003 (DONE BY PRETI)
//    const emailInitialized           - Email service initialization status (DONE BY PRETI)

// DONE BY PRETI
// Runs on port 3003 on this PC only (127.0.0.1 and ::1). There is no gateway on 3001: visitors use server.js on 3000. <Jun Kai/>

require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true }); // backend/.env regardless of the working directory
// <Jun Kai start>
require('./core/log').setupLogging(); // request chatter only with LOG_LEVEL=debug
require('./core/log').captureEvents('kiosk'); // warnings and errors also go to logs/app-events-kiosk.jsonl for the anomaly detection
require('./core/sessionSecret').ensure(); // the same secret as server.js (backend/data/session-secret when .env has none)
require('./core/keyCheck').warnAtStart(); // this server saves the visitor emails, so a wrong key matters here first
// <Jun Kai end>
const express = require('express');
const http = require('http');
const path = require('path');
const paths = require('./core/paths');
const session = require('express-session');
const os = require('os');

const db = require('./core/db');
const feedbackRoutes = require('./features/feedback/routes');
const pledgeboardRoutes = require('./features/pledgeboard/routes');
const pulseRoutes = require('./features/pulse/routes');
const emailService = require('./features/email/service');
const parametersConfigStore = require('./features/parameters/store');

const { router: treeRoutes, setDatabase: setTreeDatabase, countLiveTreeLeaves } = require('./features/tree/routes');
const { withAutoTreeStage } = require('./features/parameters/treeStage');
const { serveChosenTree } = require('./features/parameters/treeDisplay');
const dataRetentionCleanup = require('./features/archive/retention');
const QRCode = require('qrcode');
// <Jun Kai start>
const { signedInOrThisPc } = require('./core/localPc'); // for the routes that tell about the server itself
const kioskOpenState = require('./features/serverControl/openState'); // whether the policies have the kiosk open now
const STARTED_AT = new Date().toISOString(); // a kiosk page reloads itself when this changed (heartbeat.js)
const uploadsGate = require('./core/uploadsGate'); // visitor files: only for the browser that just made the file
// <Jun Kai end>

const app = express();
require('./core/securityHeaders').apply(app); // <Jun Kai/> security headers on every answer
// <Jun Kai start> a limit on requests per address (backend/core/requestLimit.js)
const { rateLimit } = require('express-rate-limit');
app.use(rateLimit(require('./core/requestLimit').EVERY_REQUEST));
// <Jun Kai end>
// <Jun Kai/> this PC only (127.0.0.1 and ::1); visitors use server.js on port 3000. KIOSK_PORT is only set by the
// load lab (scripts/load-lab.js), which runs its own copy of this server next to the real one
const PORT = Number(process.env.KIOSK_PORT) || 3003;

// ==================== NETWORK INTERFACE FUNCTIONS ====================

function getAllNetworkIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];

  for (const ifaceName in interfaces) {
    for (const iface of interfaces[ifaceName]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({
          interface: ifaceName,
          address: iface.address,
          mac: iface.mac,
          cidr: iface.cidr,
        });
      }
    }
  }
  return ips;
}

function getSelectedIP() {
  let selectedIP = null;

  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg.startsWith('--ip=')) {
      selectedIP = arg.split('=')[1];
      break;
    }
  }

  if (!selectedIP && process.env.SERVER_IP) {
    selectedIP = process.env.SERVER_IP;
  }

  if (selectedIP) {
    const availableIPs = getAllNetworkIPs();
    const isValidIP = availableIPs.some((ip) => ip.address === selectedIP);

    if (!isValidIP) {
      console.warn(`⚠️ Selected IP "${selectedIP}" is not available. Using first available IP instead.`);
      selectedIP = null;
    }
  }

  if (!selectedIP) {
    const availableIPs = require('./core/pcAddress').likeMainServer(getAllNetworkIPs()); // <Jun Kai/>
    if (availableIPs.length > 0) {
      selectedIP = availableIPs[0].address;
      console.log(`📡 Using first available IP: ${selectedIP} (${availableIPs[0].interface})`);
    } else {
      selectedIP = 'localhost';
      console.log('⚠️ No network interfaces found. Using localhost');
    }
  }

  return selectedIP;
}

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

// <Jun Kai start> picked without a line in the terminal: this server listens on this PC only, so its address is only
// used by the info routes and the QR code, and the first adapter it found (often a virtual one) is not worth printing
function pickAddressQuietly(fallback = 'localhost') {
  const say = console.log;
  console.log = () => {}; // getSelectedIP prints what it picks
  try { return getSelectedIP(); } catch { return fallback; } finally { console.log = say; }
}
const localIP = pickAddressQuietly();
// <Jun Kai end>
const interfaceName = getInterfaceForIP(localIP);

// ==================== SSL CERTIFICATE CONFIGURATION ====================

// NOTE: SSL is handled by gateway server, but we keep this for direct access if needed
const certsDir = paths.CERTS;
// <Jun Kai start> only read: the main server (server.js) makes the certificate and replaces it when needed
// (core/httpsCert.js). Both servers start together, and two writers could leave one server's key next to the
// other's certificate.
// This server listens on plain http, so the certificate is only named by /api/server-info and nothing is printed for it.
const sslOptions = require('./core/httpsCert').loadOnly(certsDir);
// <Jun Kai end>

// ==================== MIDDLEWARE CONFIGURATION ====================

require('./core/bodyLimit').apply(app); // <Jun Kai/> JSON and form bodies: 1 MB, and 50 MB for the picture routes only

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'your-secret-key-change-in-production',
    resave: true,
    saveUninitialized: false,
    store: require('./core/sessionStore').create(), // <Jun Kai/> drops the sessions that ran out
    rolling: true,
    cookie: {
      // <Jun Kai start> this server listens on plain http (http.createServer below), and a "secure" cookie is never
      // set over http, so no visitor ever had a session here. The photo download on the thank-you page needs one
      // (backend/core/uploadsGate.js)
      secure: false,
      // <Jun Kai end>
      httpOnly: true,
      maxAge: 1800000,
      sameSite: 'lax',
    },
  })
);

// Static files
app.use(express.static(paths.FRONTEND));
app.use('/uploads', uploadsGate.gate, express.static(paths.UPLOADS)); // <Jun Kai/>
app.use('/assets', express.static(paths.ASSETS));

// Wire DB into tree routes
setTreeDatabase(db);

// ==================== API ROUTES (KIOSK) ====================

app.use('/api/health', require('./features/health/publicRoutes')); // tablet heartbeats
app.use('/api/feedback', require('./features/trace/submissionTrace').watchSubmissions('kiosk')); // <Jun Kai/> live twin timing
app.use('/api/feedback', require('./core/requestAddress').watch); // <Jun Kai/> for the limit on visitor emails of one address
require('./features/trace/wallWatch').watch(); // <Jun Kai/> the wall screens load their leaves from this server
app.use('/api/feedback', feedbackRoutes);
app.use('/api/pledgeboard', pledgeboardRoutes);
app.use('/api/pulse', pulseRoutes);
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

// Network info
app.get('/api/network-interfaces', signedInOrThisPc, (req, res) => { // <Jun Kai/> a request made on this PC (nobody signs in on the kiosk server)
  res.json({
    interfaces: getAllNetworkIPs(),
    current: { ip: localIP, interface: interfaceName, port: PORT },
  });
});

// Server info
app.get('/api/server-info', signedInOrThisPc, (req, res) => { // <Jun Kai/> a request made on this PC (nobody signs in on the kiosk server)
  const protocol = sslOptions ? 'https' : 'http';
  const url = `${protocol}://${localIP}:${PORT}/feedback`;

  res.json({
    ip: localIP,
    interface: interfaceName,
    port: PORT,
    protocol,
    url,
    httpsAvailable: sslOptions !== null,
    networkInterfaces: getAllNetworkIPs(),
    certsPath: sslOptions ? certsDir : null,
  });
});

// QR code (for feedback URL) - points at the HTTPS server on port 3000
app.get('/api/generate-qr', async (req, res) => {
  try {
    // Phones must use the HTTPS server on port 3000 (the 3001 gateway is not started on Windows)
    // <Jun Kai start> the address is picked again for each code: right after a power cut the network can come up after
    // this server, and the address picked at the start is then localhost or a virtual adapter's
    const addressNow = pickAddressQuietly(localIP);
    const url = `https://${addressNow}:3000/feedback`;
    // <Jun Kai end>

    const qrSvg = await QRCode.toString(url, {
      type: 'svg',
      errorCorrectionLevel: 'H',
      margin: 1,
      width: 200,
      color: { dark: '#000000', light: '#ffffff' },
    });

    res.json({ success: true, qrSvg, url, ip: localIP, interface: interfaceName, port: 3001 });
  } catch (error) {
    console.error('Error generating QR code:', error);
    res.status(500).json({ success: false, error: 'Failed to generate QR code' });
  }
});

// Test database connection
app.get('/api/test-db', signedInOrThisPc, (req, res) => { // <Jun Kai/> a request made on this PC (nobody signs in on the kiosk server)
  db.query(
    'SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = ?',
    [process.env.DB_NAME || 'dp_kiosk_db'],
    (err, results) => {
      if (err) return res.status(500).json({ error: 'Database error: ' + err.message });
      res.json({
        message: 'MySQL database is working!',
        tables: results.length > 0 ? results.map((r) => r.TABLE_NAME) : 'No tables found',
        database: process.env.DB_NAME || 'dp_kiosk_db',
      });
    }
  );
});

// Email test endpoint
app.get('/api/test-email-service', signedInOrThisPc, (req, res) => { // <Jun Kai/> a request made on this PC (nobody signs in on the kiosk server)
  const emailInitialized = emailService.initEmailService();
  if (emailInitialized) {
    res.json({
      success: true,
      message: 'Email service initialized',
      smtpUser: process.env.SMTP_USER || 'Using default',
    });
  } else {
    res.json({
      success: false,
      message: 'Email service failed to initialize',
      error: 'Check SMTP credentials',
    });
  }
});

// ==================== Offline Auto Refresh ===================
// Status endpoint - for offline.html to detect when server is back online
app.get('/api/status', (req, res) => {
  res.json({
    online: true,
    status: 'running',
    message: 'Kiosk server is online',
    timestamp: new Date().toISOString(),
    // <Jun Kai start> for the kiosk page (frontend/feedback/js/heartbeat.js): when this server started, and whether
    // the policies have the kiosk open now ({ open, opensAt, closedBy })
    startedAt: STARTED_AT,
    ready: db.reached(), // false: the database has not answered since this server started
    ...kioskOpenState.current()
    // <Jun Kai end>
  });
});

// ==================== PAGE ROUTES (KIOSK) ====================

app.get('/feedback', (req, res) => {
  res.sendFile(path.join(paths.FRONTEND, 'feedback', 'feedback.html'));
});

app.get('/pledgeboard', (req, res) => {
  res.sendFile(path.join(paths.FRONTEND, 'Pledgeboard', 'Pledgeboard.html'));
});

// The 2D or 3D tree, as chosen in the admin's Display 2D/3D Tree: the other address goes straight to the
// chosen tree (features/parameters/treeDisplay.js).
app.get('/tree', serveChosenTree('2d', (req, res) => {
  res.sendFile(path.join(paths.FRONTEND, 'tree', 'tree.html'));
}));

app.get('/3dTree', serveChosenTree('3d', (req, res) => {
  res.sendFile(path.join(paths.FRONTEND, '3dTree', '3dTree.html'));
}));

app.get('/pulse', (req, res) => {
  res.sendFile(path.join(paths.FRONTEND, 'pulse', 'pulse.html'));
});

app.get('/', (req, res) => {
  res.redirect('/feedback');
});

// ==================== START SERVER ====================

function printServerInfo() {
  // <Jun Kai start> what this server really is: a helper on this PC only, over plain http. There is no gateway on 3001;
  // visitors, tablets and phones use the main server (server.js) on port 3000, which prints its own addresses
  console.log('\n🌐 ============================================');
  console.log('   KIOSK SERVER (this PC only)');
  console.log('============================================');
  console.log(`🔌 Port: ${PORT} over plain http`);
  console.log(`📊 On this PC: http://localhost:${PORT}/feedback`);
  console.log(`📅 Started: ${new Date().toLocaleString('en-SG', { timeZone: 'Asia/Singapore' })}`);
  console.log('💡 Visitors, tablets and phones use the main server on port 3000 (see FEEDBACK KIOSK SERVER)');
  console.log('============================================\n');
  // <Jun Kai end>

  dataRetentionCleanup.initializeCleanup();
}

function startServer() {
  // Local only, on both loopback addresses: 'localhost' alone resolved to ::1 on Windows, so http://127.0.0.1:3003 failed
  // <Jun Kai/> A PC without IPv6 has no ::1, and 127.0.0.1 is enough then. Without 127.0.0.1 the server ends
  const noIpv6 = ['EADDRNOTAVAIL', 'EAFNOSUPPORT'];
  let printed = false;
  ['127.0.0.1', '::1'].forEach((host) => {
    const server = http.createServer(app);
    server.on('error', (err) => {
      if (host === '::1' && noIpv6.includes(err.code)) return console.warn('⚠️ This PC has no ::1 (IPv6), so the kiosk server uses 127.0.0.1 only'); // <Jun Kai/>
      console.error(err.code === 'EADDRINUSE' ? `❌ Port ${PORT} on ${host} is already in use (another kioskServer.js running?)` : `❌ Kiosk server failed to start on ${host}: ${err.message}`);
      process.exit(1);
    });
    server.listen(PORT, host, () => {
      if (!printed) { printed = true; printServerInfo(); } // <Jun Kai/> no https flag: this server is plain http
      if (process.send) process.send('answers', () => {}); // <Jun Kai/> for startAll.js: a kiosk server that ends before this is started again
    });
  });
}

// Initialize email service at startup
// <Jun Kai/> its emails lead to the admin page, which the main server has. That one makes the certificate, so it is looked up for each email
emailService.startEmail({ linkBase: () => `${require('./core/httpsCert').loadOnly(certsDir) ? 'https' : 'http'}://${pickAddressQuietly(localIP)}:${Number(process.env.PORT) || 3000}` });

startServer();
// <Jun Kai start> this server's own CPU, memory, delays and database waits every 30 s, for the admin incident file
require('./features/aiops/serverReadings').start({ server: 'kiosk', pools: db.pools, onNewPool: db.onNewPool });
// sends the audit entries that wait on this PC too, for example while the admin server is stopped (core/pendingAudit.js)
require('./core/pendingAudit').start();
// <Jun Kai end>
