// Owner: Role 3, Jun Kai.
// The order in which this PC's network addresses are tried for a link or a QR code. The main server picks the address that
// phones and staff use (getSelectedIP in server.js): the preferred adapter, then Wi-Fi or a cable, and a virtual adapter
// (VMware, Hyper-V, WSL) last. The kiosk server took the first adapter it found, so its links could lead nowhere.
// tests/unit/lostFoundEmail.test.js runs the code of both servers and compares the address they pick.
// <Jun Kai start>
const VIRTUAL = /vmware|vethernet|wsl|hyper-v|virtualbox|vbox|docker|loopback|bluetooth|tailscale|zerotier|npcap|tap-/i;

// ips: [{ interface, address }], as getAllNetworkIPs gives them
function likeMainServer(ips) {
    const preferred = (process.env.PREFERRED_INTERFACE || 'Wi-Fi 2').toLowerCase();
    const place = ({ interface: name }) => (name.toLowerCase() === preferred ? 0 : VIRTUAL.test(name) ? 3 : /wi-?fi|wlan|ethernet/i.test(name) ? 1 : 2);
    return [...ips].sort((a, b) => place(a) - place(b));
}

module.exports = { likeMainServer };
// <Jun Kai end>
