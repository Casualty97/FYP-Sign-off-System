// Owner: Role 3, Jun Kai.
// Unit tests for the two addresses of the kiosk server (backend/kioskServer.js): a PC without IPv6 has no ::1, and the
// server goes on with 127.0.0.1. Any other fault still ends it. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/serverProcess');

const start = (refused) => startServer('kioskServer.js', { env: { KIOSK_PORT: '3553' }, refused });
const BOTH = [{ port: 3553, host: '127.0.0.1' }, { port: 3553, host: '::1' }];

test('a PC without IPv6 has no ::1, and the kiosk server goes on with 127.0.0.1 and says so once', () => {
    for (const code of ['EAFNOSUPPORT', 'EADDRNOTAVAIL']) {
        const { ended, ports, text } = start({ '::1': code });
        assert.deepEqual([ended, ports], [null, BOTH], code);
        assert.equal(text.match(/This PC has no ::1 \(IPv6\), so the kiosk server uses 127\.0\.0\.1 only/g)?.length, 1, code);
        assert.match(text, /KIOSK SERVER \(this PC only\)/);
        assert.doesNotMatch(text, /Port: .*::1/, 'the first lines do not name an address that is not open');
    }
});

test('any other fault of an address ends the kiosk server with exit code 1, and so does a PC without 127.0.0.1', () => {
    const faults = [{ '::1': 'EADDRINUSE' }, { '::1': 'EACCES' }, { '127.0.0.1': 'EADDRINUSE' }, { '127.0.0.1': 'EADDRNOTAVAIL' }, { '127.0.0.1': 'EAFNOSUPPORT' },
        { '127.0.0.1': 'EADDRNOTAVAIL', '::1': 'EADDRNOTAVAIL' }, { '127.0.0.1': 'EAFNOSUPPORT', '::1': 'EAFNOSUPPORT' }, { '127.0.0.1': 'EADDRINUSE', '::1': 'EAFNOSUPPORT' }];
    for (const refused of faults) {
        const { ended, text } = start(refused);
        assert.equal(ended, 1, JSON.stringify(refused));
        assert.match(text, /❌ (Port 3553 on \S+ is already in use|Kiosk server failed to start on )/, JSON.stringify(refused));
    }
});
// <Jun Kai end>
