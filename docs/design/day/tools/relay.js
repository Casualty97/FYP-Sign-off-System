// Owner: Role 3, Jun Kai.
// A small relay: node relay.js <from> <to> [fileWithDelayMs]. Each side is a port on 127.0.0.1 or the path of a socket.
// With a delay file, every piece of an answer waits that many milliseconds (the file is read again each time).
const net = require('net'), fs = require('fs');
const [, , from, to, delayFile] = process.argv;
const at = (x) => (/^\d+$/.test(x) ? { port: Number(x), host: '127.0.0.1' } : { path: x });
if (!/^\d+$/.test(from)) fs.rmSync(from, { force: true });
const wait = () => { try { return Number(fs.readFileSync(delayFile, 'utf8')) || 0; } catch { return 0; } };
net.createServer((a) => {
    const b = net.connect(at(to));
    a.pipe(b);
    if (!delayFile) b.pipe(a);
    else {
        let free = 0;
        b.on('data', (d) => { const due = Math.max(Date.now() + wait(), free); free = due; setTimeout(() => a.writable && a.write(d), due - Date.now()); });
        b.on('end', () => setTimeout(() => a.end(), wait() + 50));
    }
    a.on('error', () => b.destroy()); b.on('error', () => a.destroy()); a.on('close', () => b.destroy());
}).listen(at(from));
