// Owner: Role 3, Jun Kai.
// Reads whose zip this is: whether it is there, the number and the time in its manifest, and the checksum file beside it. leftFiles.js starts this as
// a program of its own. Reading from a drive that hangs holds one of the 4 threads that the server has for all its files, and
// a thread cannot be stopped: after 4 such files no page opens any more. A program can be stopped.
// <Jun Kai start>
const fs = require('fs');
const zip = require('../../core/zip');

const file = process.argv[2];
setTimeout(() => process.kill(process.pid, 'SIGKILL'), 60 * 1000).unref(); // the server that asked may be gone

async function manifestOf() {
    const handle = await zip.openZip(file);
    const { archiveId, createdAt } = await zip.readJsonEntry(handle, (await zip.listEntries(handle)).get('manifest.json'));
    return { archiveId, createdAt };
}

manifestOf().catch(() => ({})).then(async (found) => {
    const gone = await fs.promises.stat(file).then(() => false, ({ code }) => ['ENOENT', 'ENOTDIR'].includes(code));
    const sum = await fs.promises.readFile(`${file}.sha256`, 'utf8').catch(() => '');
    process.stdout.write(JSON.stringify({ ...found, sum, gone }), () => process.exit());
});
// <Jun Kai end>
