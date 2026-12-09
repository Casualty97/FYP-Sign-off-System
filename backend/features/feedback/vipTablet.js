const { isIP } = require('node:net');

function normalizeVipTabletIp(value) {
    if (typeof value !== 'string') return '';
    const address = value.trim();
    const version = isIP(address);
    if (version === 4) return address;
    if (version !== 6 || address.includes('%')) return '';

    const normalized = new URL('http://[' + address + ']').hostname.slice(1, -1);
    const mapped = normalized.match(/^::ffff:([0-9a-f]+):([0-9a-f]+)$/);
    if (!mapped) return normalized;
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function isVipTabletSubmission(configuredIp, remoteAddress) {
    const expected = normalizeVipTabletIp(configuredIp);
    return expected !== '' && expected === normalizeVipTabletIp(remoteAddress);
}

module.exports = { normalizeVipTabletIp, isVipTabletSubmission };
