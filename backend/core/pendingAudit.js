// Owner: Role 3, Jun Kai.
// Keeps an audit entry on this PC until the database has it, so an outage of the database does not lose who changed
// what. core/audit.js hands every entry to keep(): it becomes one small file in backend/data/pending-audit first, it is
// sent to the database right after, and the file is deleted only when the database has the entry. What could not be sent
// is tried again every minute, and once when a server starts.
//
// Sent twice, written once: the id of an entry goes into audit_receipts in the same transaction as its row in
// audit_logs. An entry that is sent again (the answer was lost, the server stopped in between, the other server sent it
// too) meets its own id there, and then only its file is deleted.
//
// A deletion writes its entry before it starts (begin), with the ending .<pid>.begun. The entry with the result takes its
// place. When the server stops in between, the first one is sent, so the records are not gone without a line. Never while that
// server runs: it writes a sign of life on the file every minute. The result always gets its line, also when the first one was
// sent, because it has an id of its own (otherId).
//
// Only a server that called start() uses the folder. Tests and scripts load core/audit.js too and write nothing here.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const paths = require('./paths');
const clockCheck = require('./clockCheck');
const { writeJsonAtomic } = require('./jsonFile');

const DIR = path.join(paths.DATA, 'pending-audit');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// Every limit and wait of this file. start() takes other values by the same names.
const LIMITS = Object.freeze({
    waiting: 1000, // entries that can wait on this PC
    openShare: 100, // an entry of a request without a sign in is kept only while fewer than this wait
    opened: 100, // files that one between() opens
    everyMs: MINUTE, // how often waiting entries are tried again
    connectMs: 2000, // for the connection to the database
    answerMs: 5000, // for each answer of the database
    lockSeconds: 4, // for a table that something else has locked. Below answerMs: the database notices a closed connection
    // only when its own wait is over, so without this limit every try would leave one more connection there
    unfinishedMs: MINUTE, // a file that never got its name is looked at when it is older than this
    begunMs: 30 * MINUTE, // so long without a sign of life, and the program with the number of that server is another one
    damaged: 100, // set aside files: the newest are kept,
    damagedMs: 30 * DAY, // and none for longer than this
    receiptDays: 30, // how long the database remembers which entries it has
    pruneMs: DAY
});

// <time of the action in ms, 13 digits>-<id>.json; the same name plus .<pid>.tmp while it is written, plus .damaged
// when it was set aside
const ENTRY = /^(\d{13})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;
const NAME_LENGTH = 55;
const nameOf = (file) => file.slice(0, NAME_LENGTH);
const timeOf = (file) => Number(file.slice(0, 13));

// Only the code of an error is printed: its message and its sql can hold the values of the entry
const codeOf = (error) => String((error && (error.code || error.name)) || 'unknown error');
// The values of the entry are the trouble (SQL states 22 and 23, and one code MySQL files under its general state), so
// sending it again cannot help. A double key in audit_logs is trouble of the table, and a later try can get through
const refuses = (error) => error.code !== 'ER_DUP_ENTRY'
    && (/^2[23]/.test(String(error.sqlState)) || error.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD');
// For steps that may fail now and are done by a later run: another program holds the file, or the other server was first
const attempt = (step) => { try { step(); return true; } catch { return false; } };
// The id of the result of a begun entry, and back
const otherId = (id) => id.replace(/[0-9a-f]/g, (digit) => (15 - parseInt(digit, 16)).toString(16));
// Does the server that began this entry still run? EPERM: it does, under another user
const runs = (file) => {
    try { process.kill(Number(file.split('.').at(-2)), 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

function createPendingAudit(given = {}) {
    const d = {
        ...LIMITS,
        dir: DIR,
        now: () => Date.now(),
        up: () => performance.now(), // goes on evenly when the clock of the PC is set
        // a pool of its own with one connection, so entries never wait behind other work and never hold it up
        pool: () => require('./db').sidePool('pending-audit', 1, { connectTimeout: d.connectMs, waitForConnections: false }),
        log: console,
        ...given
    };
    const notKept = { signedIn: 0, open: 0 };
    const refusing = { signedIn: false, open: false }; // the last entry of this kind was not kept, and that was printed
    const mine = new Set(); // begun entries of this server that have not ended
    const others = new Map(); // of the other server: { sign, up, ms }, ms: how long it gave no sign of life
    const over = new Set(); // ids of begun entries that are not needed any more, whose files could not be deleted
    const landed = new Set(); // ids the database has, whose files could not be deleted: they are not sent again
    let stopped = null; // the code of the error that ended the last run, null when it got through
    let arrived = 0; // entries that reached the database since a run got through
    let saidNoReceipts = false;
    let prunedAt = -Infinity;
    let timer = null;
    let running = null;
    let again = false;

    const fileOf = (name) => path.join(d.dir, name);

    // The files of entries, oldest first. Any other file in the folder is left alone
    function list() {
        let files = [];
        try { files = fs.readdirSync(d.dir).sort(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        files = files.filter((file) => ENTRY.test(nameOf(file)));
        const entries = files.filter((file) => file.length === NAME_LENGTH);
        const begun = files.filter((file) => file.includes('.begun')); // .tmp too
        const unfinished = files.filter((file) => file.endsWith('.tmp') && !begun.includes(file));
        // waiting: the names of every entry that is still to be sent, the unfinished files included
        return { entries, unfinished, begun, waiting: [...entries, ...unfinished].map(nameOf).sort(), damaged: files.filter((file) => file.endsWith('.damaged')) };
    }

    // The entry in a file, or null when its text is not one. Throws when the file cannot be opened. Every value is
    // checked for its kind, because the database driver turns an object into parts of the statement
    function read(file) {
        const text = fs.readFileSync(fileOf(file), 'utf8');
        const [, time, id] = ENTRY.exec(nameOf(file));
        let entry = null;
        try { entry = JSON.parse(text); } catch { /* cut off */ }
        const good = entry && entry.id === id && entry.at === Number(time) && typeof entry.action === 'string'
            && [entry.username, entry.targetType, entry.ip, entry.userAgent].every((value) => value === null || typeof value === 'string')
            && (entry.targetId === null || Number.isInteger(entry.targetId)) && [undefined, true].includes(entry.ends);
        return good ? entry : null;
    }

    // True when the entry is in a file now, so it reaches the database sooner or later. False: it is counted here and
    // the caller sends it straight to the database, as before. Never throws and never waits for the database.
    // open: the request has no sign in. Such entries get a small share, so a stranger cannot take the places of the rest
    // began: the id of the entry that was begun for this action. ends: this is its result
    function keep(fields, { open = false, at = d.now(), began = null } = {}) {
        const id = began ? otherId(began) : randomUUID();
        const who = open ? 'open' : 'signedIn';
        const name = `${String(at).padStart(13, '0')}-${id}.json`;
        let why = null; // why the entry is not kept
        try {
            const waiting = list().waiting.length;
            if (waiting >= (open ? d.openShare : d.waiting)) why = `${waiting} entries wait already`;
            else {
                fs.mkdirSync(d.dir, { recursive: true });
                // flush: the text is on the disk before the file gets its name
                writeJsonAtomic(fileOf(name), { id, at, ...(began && { ends: true }), ...fields }, { flush: true });
            }
        } catch (error) {
            why = codeOf(error);
            // another program that holds the new file stops its rename, and its removal too. The text is complete then
            // and gets its name a minute later, so sending the entry now as well would give two rows. When the folder
            // cannot be read either, it is sent now: a second row is better than none
            if (error.syscall === 'rename') attempt(() => { if (list().waiting.includes(name)) why = null; });
        }
        if (why) {
            notKept[who] += 1;
            if (!refusing[who]) d.log.warn(`⚠️ The audit entry ${fields.action} is not kept on this PC (${why}), it goes straight to the database`);
            refusing[who] = true;
            return false;
        }
        refusing[who] = false;
        setImmediate(run);
        return true;
    }

    // The entry of a deletion before it starts: { id, end }, or null when it could not be written. It is only sent when
    // end() was never called
    function begin(fields) {
        const at = d.now(), id = randomUUID();
        const name = `${String(at).padStart(13, '0')}-${id}.json.${process.pid}.begun`, file = fileOf(name);
        try {
            fs.mkdirSync(d.dir, { recursive: true });
            writeJsonAtomic(file, { id, at, ...fields }, { flush: true });
            mine.add(name);
        } catch (error) {
            over.add(id); // a part of it can be there
            d.log.warn(`⚠️ The first audit entry of ${fields.action} could not be written on this PC (${codeOf(error)}). When the server stops in the middle now, no line tells of it`);
            return null;
        }
        return {
            id,
            end() {
                mine.delete(name);
                try { fs.unlinkSync(file); return true; } catch (error) { if (error.code !== 'ENOENT') over.add(id); return false; }
            }
        };
    }

    const signOfLife = () => mine.forEach((name) => attempt(() => fs.utimesSync(fileOf(name), new Date(), new Date())));

    // Is the server gone that began this entry? Windows can give its number to another program, which then seems to be that
    // server: so the sign of life counts too. Time in which this one did not look (the PC slept) counts as one look
    function isLeft(file) {
        if (mine.has(file)) return false;
        if (!runs(file) || Number(file.split('.').at(-2)) === process.pid) return true;
        let sign;
        if (!attempt(() => { sign = fs.statSync(fileOf(file)).mtimeMs; })) return false;
        const last = others.get(file), up = d.up();
        const ms = last && last.sign === sign ? last.ms + Math.min(up - last.up, 2 * d.everyMs) : 0;
        others.set(file, { sign, up, ms });
        return ms >= d.begunMs;
    }

    function setAside(file, why) {
        fs.renameSync(fileOf(file), fileOf(`${nameOf(file)}.damaged`));
        d.log.warn(`⚠️ A file in backend/data/pending-audit was set aside and is not sent: ${why}`);
    }

    // Old set aside files. Each on its own, so a file that is held never stops the rest
    function tidy() {
        const { damaged } = list();
        const clockSure = !clockCheck.waitMs();
        damaged.forEach((file, i) => {
            if (damaged.length - i <= d.damaged && !(clockSure && d.now() - timeOf(file) > d.damagedMs)) return;
            attempt(() => {
                fs.unlinkSync(fileOf(file));
                d.log.warn('⚠️ An old file that had been set aside was deleted from backend/data/pending-audit');
            });
        });
    }

    // One answer of the database, or an error after answerMs. The driver starts its own query timeout only when the
    // query is sent, so one that waits behind a stuck query would wait for ever. An answer that comes later is not used
    const answer = (begin, tooLate = () => {}) => new Promise((resolve, reject) => {
        let over = false;
        const timeout = setTimeout(() => {
            over = true;
            reject(Object.assign(new Error('the database did not answer in time'), { code: 'NO_ANSWER_IN_TIME' }));
        }, d.answerMs);
        const done = (error, result) => {
            if (over) return error ? undefined : tooLate(result);
            clearTimeout(timeout);
            if (error) reject(error); else resolve(result);
        };
        begin(done);
    });
    const close = (connection) => attempt(() => connection.destroy());
    // a connection that comes too late is closed, or it would hold the only place of the pool for ever
    const connect = () => answer((done) => d.pool().getConnection(done), close);
    const ask = (connection, sql, values = []) => answer((done) => connection.query(sql, values, done));

    // True when the row went in, false when the database had the entry already. An error with refused set means that
    // the database never takes these values. After false or an error a transaction is still open, so the caller closes
    // the connection and the database undoes it
    async function send(connection, entry) {
        await ask(connection, 'START TRANSACTION');
        try {
            await ask(connection, 'INSERT INTO audit_receipts (request_id) VALUES (?)', [entry.id]);
            // the begun entry of this result is not needed any more. When it is there already, both lines stay
            if (entry.ends) await ask(connection, 'INSERT IGNORE INTO audit_receipts (request_id) VALUES (?)', [otherId(entry.id)]);
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') return false;
            if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
            if (!saidNoReceipts) d.log.warn('⚠️ The table audit_receipts is missing (npm run db:migrate makes it). Until then an audit entry that is sent twice is written twice');
            saidNoReceipts = true;
        }
        try {
            await ask(connection, `INSERT INTO audit_logs (action, admin_username, target_type, target_id, ip_address, user_agent, created_at)
                VALUES (?, ?, ?, ?, ?, ?, FROM_UNIXTIME(?))`,
            [entry.action, entry.username, entry.targetType, entry.targetId, entry.ip, entry.userAgent, Math.floor(entry.at / 1000)]);
        } catch (error) {
            error.refused = refuses(error);
            throw error;
        }
        await ask(connection, 'COMMIT');
        return true;
    }

    // Sends what waits, oldest first. An error of the database ends it and everything stays for the next run
    async function pass() {
        let connection = null;
        const drop = () => { if (connection) close(connection); connection = null; };
        try {
            tidy();
            // the server stopped before an unfinished file got its name, or another program held it. An old one is sent as it
            // is, also where Windows lets nobody rename or delete it. One that is cut off is set aside below
            const { entries, unfinished, begun } = list();
            const age = (file) => Math.abs(d.now() - timeOf(file));
            // the result stands in a file of its own already, or the deletion was refused: the first entry goes and is never sent
            const idOf = (file) => ENTRY.exec(nameOf(file))[2], done = new Set([...entries.map((file) => otherId(idOf(file))), ...over]);
            for (const file of begun.filter((name) => done.has(idOf(name)))) if (attempt(() => fs.unlinkSync(fileOf(file)))) over.delete(idOf(file));
            const old = [...unfinished.filter((file) => age(file) >= d.unfinishedMs), ...begun.filter((file) => !done.has(idOf(file)) && isLeft(file))];
            for (const file of others.keys()) if (!begun.includes(file)) others.delete(file);
            for (const file of [...entries, ...old].sort()) {
                let entry;
                try { entry = read(file); } catch { continue; } // held by another program, or already sent by the other server
                if (!entry) { attempt(() => setAside(file, 'its text is not a whole audit entry')); continue; }
                if (!landed.has(entry.id)) {
                    if (!connection) {
                        connection = await connect();
                        await ask(connection, 'SET SESSION lock_wait_timeout = ?', [d.lockSeconds]);
                    }
                    try {
                        if (!await send(connection, entry)) drop();
                    } catch (error) {
                        if (!error.refused) throw error;
                        drop();
                        attempt(() => setAside(file, `the database refused ${entry.action} (${codeOf(error)})`));
                        continue;
                    }
                    arrived += 1;
                }
                if (!attempt(() => fs.unlinkSync(fileOf(file)))) landed.add(entry.id);
            }
            // the ids of old entries, once a day. Never while an entry waits: its id can be the only sign that it landed
            if (connection && d.now() - prunedAt >= d.pruneMs && !list().waiting.length) {
                prunedAt = d.now();
                await ask(connection, 'DELETE FROM audit_receipts WHERE created_at < NOW() - INTERVAL ? DAY', [d.receiptDays]).catch(drop);
            }
            if (stopped && arrived) d.log.log(`✅ Audit entries that waited on this PC and are in the database now: ${arrived}`);
            stopped = null;
            arrived = 0;
            if (connection) connection.release();
        } catch (error) {
            drop();
            if (!stopped) d.log.warn(error.syscall === 'scandir' ? `⚠️ The folder backend/data/pending-audit cannot be read (${codeOf(error)}). New audit entries go straight to the database`
                : `⚠️ Audit entries cannot go to the database now (${codeOf(error)}). They wait in files on this PC and are tried again every minute`);
            stopped = codeOf(error);
        }
    }

    // One run at a time. An entry written during a run asks for another one, so none is left behind. Never rejects
    function run() {
        again = true;
        if (!running) {
            running = (async () => {
                while (again) { again = false; await pass(); }
                running = null;
            })();
        }
        return running;
    }

    function start() {
        timer = setInterval(() => { signOfLife(); run(); }, d.everyMs);
        timer.unref();
        setImmediate(run); // what waits since this PC last ran
    }

    // The entry of a file that can get its next name while it is looked for. undefined: the database has it by now
    function readAnyName(file) {
        for (const name of new Set([file, nameOf(file), `${nameOf(file)}.damaged`])) {
            try { return read(name); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        return undefined;
    }

    // The entries of [from, to] that the database does not have, newest first: at most max of the actions that wanted()
    // takes. Of each only the action, the admin and the time in whole seconds, as the table keeps it. Changes nothing
    //   readable: false when the folder could not be read
    //   damaged:  how many files of that time hold no whole entry
    //   unread:   how many files of that time were not opened (held by another program, or too many)
    //   more:     true when there were max entries and older files are left
    function between(from, to, { max, wanted }) {
        const found = { readable: true, entries: [], damaged: 0, unread: 0, more: false };
        let files;
        try { files = list(); } catch { return { ...found, readable: false }; }
        const second = (ms) => Math.floor(ms / 1000) * 1000;
        const inTime = [...new Map([...files.unfinished, ...files.entries, ...files.damaged].map((file) => [nameOf(file), file]))]
            .filter(([name]) => second(timeOf(name)) >= from && second(timeOf(name)) <= to && !landed.has(ENTRY.exec(name)[2]))
            .sort(([a], [b]) => (a < b ? 1 : -1)).map(([, file]) => file);
        for (const [i, file] of inTime.entries()) {
            if (found.entries.length === max) { found.more = true; break; }
            if (i === d.opened) { found.unread += inTime.length - i; break; }
            let entry;
            try { entry = readAnyName(file); } catch { found.unread += 1; continue; }
            if (entry === undefined) continue;
            // the other server can be writing a file that has no name yet
            if (!entry) found[file.endsWith('.tmp') && Math.abs(d.now() - timeOf(file)) < d.unfinishedMs ? 'unread' : 'damaged'] += 1;
            else if (wanted(entry.action)) found.entries.push({ action: entry.action, username: entry.username, at: second(entry.at) });
        }
        return found;
    }

    // What waits on this PC and what could not be kept, as numbers only. stopped: why the last run ended early
    function counts() {
        let found = null;
        attempt(() => { found = list(); });
        // an entry that the database has does not wait, also while its file cannot be deleted
        const waiting = found && found.waiting.filter((name) => !landed.has(ENTRY.exec(name)[2]));
        return {
            readable: Boolean(found), waiting: waiting && waiting.length, damaged: found && found.damaged.length,
            oldestAt: waiting && waiting.length ? new Date(timeOf(waiting[0])).toISOString() : null, stopped, notKept: { ...notKept }
        };
    }

    return { keep, begin, run, counts, between, start, stop: () => clearInterval(timer) };
}

let server = null; // the one of this server; null in tests and scripts, where nothing is kept
function stop() {
    if (server) server.stop();
    server = null;
}
function start(options) {
    stop();
    server = createPendingAudit(options);
    server.start();
}

module.exports = {
    LIMITS, DIR, createPendingAudit, start, stop,
    keep: (fields, more) => Boolean(server) && server.keep(fields, more),
    begin: (fields) => (server ? server.begin(fields) : null),
    counts: () => (server ? server.counts() : null),
    between: (...given) => (server || createPendingAudit()).between(...given) // the folder is there also when nothing is sent
};
// <Jun Kai end>
