// Owner: Role 3, Jun Kai.
// The order in which this PC's network addresses are tried for a link or a QR code. The main server picks the address that
// phones and staff use (getSelectedIP in server.js): the preferred adapter, then Wi-Fi or a cable, and a virtual adapter
// (VMware, Hyper-V, WSL) last. The kiosk server took the first adapter it found, so its links could lead nowhere.
// tests/unit/lostFoundEmail.test.js runs the code of both servers and compares the address they pick.
// A PC without a network still has an address to show: localhost, one that Windows made up (169.254) or one of a virtual
// adapter. forTablets says whether a tablet can use the picked one, for the card of a silent tablet (aiops/tabletCard.js).
// <Jun Kai start>
const VIRTUAL = /vmware|vethernet|wsl|hyper-v|virtualbox|vbox|docker|loopback|bluetooth|tailscale|zerotier|npcap|tap-/i;

// ips: [{ interface, address }], as getAllNetworkIPs gives them
function likeMainServer(ips) {
    const preferred = (process.env.PREFERRED_INTERFACE || 'Wi-Fi 2').toLowerCase();
    const place = ({ interface: name }) => (name.toLowerCase() === preferred ? 0 : VIRTUAL.test(name) ? 3 : /wi-?fi|wlan|ethernet/i.test(name) ? 1 : 2);
    return [...ips].sort((a, b) => place(a) - place(b));
}

// picked: the address the main server hands out. chosen: a person set it for this PC (--ip or SERVER_IP).
// yes: it is of a real network. none: the PC is on no network a tablet can reach. unsure: only a virtual adapter has an
// address (with Hyper-V that can be the real network), or one whose name does not tell what it is, such as the one of a VPN
function forTablets(ips, picked, chosen = false) {
    const real = ({ address }) => !/^(127|169\.254|0)\./.test(address);
    const own = ips.find(({ address }) => address === picked);
    if (own && real(own) && (chosen || (/wi-?fi|wlan|ethernet/i.test(own.interface) && !VIRTUAL.test(own.interface)) || own.interface.toLowerCase() === (process.env.PREFERRED_INTERFACE || '').toLowerCase())) return 'yes';
    return ips.some(real) ? 'unsure' : 'none';
}

module.exports = { likeMainServer, forTablets };
// <Jun Kai end>
