// Owner: Role 3, Jun Kai.
// The command line installer's last check: waits until the admin page of a freshly started kiosk answers, and when a
// kiosk screen port is given, until the kiosk screen server answers as well.
//   node scripts/install/wait-ready.js <port> [seconds] [kiosk screen port]     exit 0 when they answer, 1 when not in time
// The server makes its own certificate, so it is not checked here (this only asks the server on this PC).
// startAll.js keeps the admin server running when the kiosk screen server stops, so an answer from the admin page
// alone does not prove that both servers run.
// <Jun Kai start>
const https = require('https');
const http = require('http');

const port = Number(process.argv[2]) || 3000;
const until = Date.now() + (Number(process.argv[3]) || 120) * 1000;
const kioskPort = Number(process.argv[4]) || 0;

function ask(lib, onPort = port, path = '/admin') {
    return new Promise((resolve) => {
        const req = lib.get({ host: '127.0.0.1', port: onPort, path, rejectUnauthorized: false, timeout: 4000 }, (res) => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(0));
    });
}

// asks again every 1.5 seconds until an HTTP answer comes (any status below 500), or the time is up (0)
async function waitFor(check) {
    while (Date.now() < until) {
        const status = await check();
        if (status >= 200 && status < 500) return status;
        await new Promise((r) => setTimeout(r, 1500));
    }
    return 0;
}

(async () => {
    const status = await waitFor(async () => (await ask(https)) || (await ask(http)));
    if (!status) {
        console.log(`the admin page did not answer on port ${port} in time`);
        process.exit(1);
    }
    console.log(`the admin page answers on port ${port} (HTTP ${status})`);
    if (kioskPort) {
        // the kiosk screen server is plain http on this PC only
        const screen = await waitFor(() => ask(http, kioskPort, '/api/status'));
        if (!screen) {
            console.log(`the kiosk screen server did not answer on port ${kioskPort} in time`);
            process.exit(1);
        }
        console.log(`the kiosk screen server answers on port ${kioskPort} (HTTP ${screen})`);
    }
    process.exit(0);
})();
// <Jun Kai end>
