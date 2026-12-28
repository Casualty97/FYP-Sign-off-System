// Owner: Role 3, Jun Kai.
// The visitor path checks that the database has not taken yet (checksLog.js). A check fails when the database is away, and
// the same database should keep it, so without this list the outage was missing from the week count, the timeline and the
// playback afterwards. A row that could not be sent waits here and goes in with the next check, oldest first. It also
// waits in a file, one line for each row, so a restart of the server in the middle of an outage loses nothing.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');

const MOST = 2000; // rows that can wait: a week of checks at the usual 5 minutes. Then the oldest ones go

// The values of the row are the trouble, so sending it again cannot help: the SQL states 22 and 23, and error 1366, a sign
// that the column cannot hold (it has the general state HY000)
const refused = (error) => /^2[23]/.test(String(error.sqlState)) || error.errno === 1366;

// file: where the rows wait. send(row) saves one row and fails when the database did not take it. A row can be sent twice,
// when only the answer got lost, so send must not write it twice. report(error) is told why a row did not go in.
function createWaiting({ file, send, report, most = MOST }) {
    let rows = null; // oldest first
    let fileKnown = false; // the file was read, or there was none. Until then it can hold checks that nobody counted yet
    const inFile = new WeakSet();
    let sending = null;

    // What waits since the server last ran. A line that was cut off by a power cut is left out. When another program holds
    // the file, it is read again at the next check, and what came meanwhile stands after it
    function read() {
        let text = '';
        try {
            text = fs.readFileSync(file, 'utf8');
            fileKnown = true;
        } catch (error) {
            fileKnown = error.code === 'ENOENT';
            if (!fileKnown) report(error);
        }
        const found = [];
        for (const line of text.split('\n')) {
            try {
                const row = JSON.parse(line);
                if (Array.isArray(row)) found.push(row);
            } catch { /* cut off, or the end of the file */ }
        }
        const since = (rows || []).filter((row) => !inFile.has(row));
        found.forEach((row) => inFile.add(row));
        rows = found.concat(since).slice(-most);
    }
    const list = () => {
        if (!rows) read();
        return rows;
    };

    // The file holds what waits. It only goes when nothing waits any more: a row that was sent since then is sent again
    // after a restart, and the database has it already. A file that could not be read stays
    function keep() {
        try {
            const fresh = list().filter((row) => !inFile.has(row));
            if (fresh.length) {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                // a new line first: the last one can be cut off
                fs.appendFileSync(file, fresh.map((row) => `\n${JSON.stringify(row)}`).join(''));
                fresh.forEach((row) => inFile.add(row));
            } else if (fileKnown && !list().length) fs.rmSync(file, { force: true });
        } catch (error) { report(error); }
    }

    async function sendAll() {
        while (list().length) {
            const row = list()[0];
            try { await send(row); } catch (error) {
                report(error);
                if (!refused(error)) return;
            }
            rows = list().filter((other) => other !== row);
        }
    }

    // One run at a time: a row that comes meanwhile is sent by that run
    async function add(row) {
        if (!fileKnown) read();
        rows.push(row);
        rows = rows.slice(-most);
        if (!sending) sending = sendAll().finally(() => { sending = null; });
        await sending;
        keep();
    }

    return { add, list };
}

module.exports = { createWaiting, MOST };
// <Jun Kai end>
