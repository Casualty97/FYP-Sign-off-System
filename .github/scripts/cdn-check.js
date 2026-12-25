// Owner: Role 3, Jun Kai.
// Asks for every file that the pages load from the internet and fails when one is gone (weekly, maintenance.yml).
//   node .github/scripts/cdn-check.js
// Some addresses in the pages are folders: the library adds the file name itself. The answer for a folder says nothing
// about its files, so a real file of it is asked for instead.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');

const HOSTS = /https?:\/\/(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com|ajax\.googleapis\.com|storage\.googleapis\.com)[^'"`\s)<>]*/g;
// the end of a folder address, and one file that the page loads from it
const FOLDERS = [
    [/\/@mediapipe\/tasks-vision@[\d.]+\/wasm\/?$/, 'vision_wasm_internal.wasm'],
    [/\/@vladmandic\/face-api@[\d.]+\/model\/?$/, 'tiny_face_detector_model-weights_manifest.json'],
];

function pageFiles(folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) return ['node_modules', '.git', 'legacy'].includes(entry.name) ? [] : pageFiles(full);
        return /\.(js|html)$/.test(entry.name) ? [full] : [];
    });
}
const addressesIn = (texts) => [...new Set(texts.flatMap((text) => text.match(HOSTS) || []))].sort();
function fileOf(address) {
    const folder = FOLDERS.find(([end]) => end.test(address));
    return folder ? `${address.replace(/\/$/, '')}/${folder[1]}` : address;
}

// One line for each address. A short fault of the network gets a second try, a 404 does not need one
async function check(addresses, ask = (url) => fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) })) {
    const lines = [];
    for (const address of addresses) {
        const url = fileOf(address);
        let answer = url.endsWith('/') ? 'a folder, and this check knows no file of it:' : '';
        for (let attempt = 1; attempt <= 2 && !/^(ok|404|a folder.*)$/.test(answer); attempt++) {
            try { const r = await ask(url); answer = r.ok ? 'ok' : String(r.status); } catch (e) { answer = e.message; }
        }
        lines.push({ ok: answer === 'ok', text: `${answer} ${url}${url === address ? '' : ' (stands for the folder)'}` });
    }
    return lines;
}

// Prints the answers and gives the exit code
async function report(addresses, ask) {
    if (!addresses.length) { console.log('::error::no address was found in the pages, so nothing was checked'); return 1; }
    const lines = await check(addresses, ask), bad = lines.filter((line) => !line.ok);
    for (const line of lines) console.log(line.ok ? line.text : `::error::${line.text}`);
    console.log(`${addresses.length} addresses checked, ${bad.length} not reachable`);
    return bad.length ? 1 : 0;
}
async function main() {
    process.exitCode = await report(addressesIn(pageFiles(path.join(__dirname, '..', '..', 'frontend')).map((file) => fs.readFileSync(file, 'utf8'))));
}

module.exports = { addressesIn, pageFiles, fileOf, check, report };
if (require.main === module) main();
// <Jun Kai end>
