// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A server of its own for tests/unit/waitingFile.test.js, which can be killed: the real recorder with its file, and a MySQL whose table is
// in the test, so what is in the table does not go with the server. The test says what happens (message.do).
// Arguments: the folder of the file, the name of the server
const Module = require('module');
const fs = require('fs');

const asked = new Map();
let next = 1;
const query = (sql, params) => new Promise((resolve, reject) => { asked.set(next, { resolve, reject }); process.send({ ask: next++, sql: sql.replace(/\s+/g, ' ').trim(), params }); });
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'mysql2' ? { createPool: () => ({ on() {}, getConnection() {}, end() {}, promise: () => ({ query: async (sql, params) => [await query(sql, params)] }) }) } : load.call(this, request, ...rest);
};
const traceStore = require('../../../backend/features/trace/traceStore');
const { createTracer } = require('../../../backend/features/trace/submissionTrace');

const [dir, server] = process.argv.slice(2);
const die = () => process.kill(process.pid, 'SIGKILL');
const real = { ...fs };
// the server is gone in the middle of this step of the file
const DIE = {
    'half of the file': () => { fs.writeFileSync = (file, text) => { real.writeFileSync(file, text.slice(0, text.length / 2)); die(); }; },
    'before it gets its name': () => { fs.renameSync = die; },
    'after it got its name': () => { fs.renameSync = (...names) => { real.renameSync(...names); die(); }; },
    'before the file goes': () => { fs.rmSync = die; },
    'after the file went': () => { fs.rmSync = (...given) => { real.rmSync(...given); die(); }; }
};
let clock = 0;
const tracer = createTracer(undefined, { now: () => clock, tracingOn: () => true });
const traces = new Map(), ends = new Map();
const STEPS = {
    // n names the try: it is in the time it came in and in how long it waited
    try({ n, at, kind, feedbackId }) {
        clock = at + n;
        const trace = tracer.newTrace(server, 'mobile', { visitMark: String(n).padStart(32, '0'), userData: { name: 'Zebraquokka', email: `zebra${n}@example.com`, comment: 'quokka answer' } }, '10.1.2.3');
        traces.set(n, trace);
        clock += n;
        trace.mark('line_left');
        if (kind === 'gone') return trace.finish(null, true);
        trace.mark('gate_passed');
        if (kind === 'saved') trace.mark('committed', { feedbackId });
        if (kind === 'unknown') trace.mark('commit_unknown', { feedbackId, waitedMs: 5, end: new Promise((resolve) => { ends.set(n, resolve); }) });
        trace.mark('released');
        trace.mark('replied');
        if (kind === 'saved') trace.answered({ success: true, data: { emailQueued: true } });
        trace.finish(kind === 'limit' ? 429 : kind === 'saved' ? 200 : 500, false);
    },
    found({ n, how }) { ends.get(n)(how); },
    late({ n, feedbackId }) { for (const step of ['gate_passed', 'committed']) traces.get(n).mark(step, { feedbackId }); },
    email({ n }) { traces.get(n).mark('email_start'); clock += 40; traces.get(n).mark('email_done', { success: false, why: 'login' }); },
    die({ at }) { DIE[at](); },
    held({ times }) { let left = times; fs.readFileSync = (file, ...rest) => { if (String(file).startsWith(dir) && left-- > 0) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return real.readFileSync(file, ...rest); }; },
    refuse({ on }) { fs.renameSync = on ? () => { refused++; throw Object.assign(new Error('full'), { code: 'ENOSPC' }); } : real.renameSync; },
    open() { traceStore.keepOnDisk(server, { dir }); },
    async again() { await traceStore.tryAgain(); },
    count() { return { waiting: traceStore.unrecorded(0, Infinity), warnings, refused }; },
    exit() { process.exit(0); }
};
const warnings = [];
let refused = 0;
for (const kind of ['log', 'warn', 'error']) console[kind] = (...words) => warnings.push(words.join(' '));

process.on('message', async (message) => {
    if (message.answer) {
        const { resolve, reject } = asked.get(message.answer);
        asked.delete(message.answer);
        return message.error ? reject(Object.assign(new Error(message.error), { code: message.error })) : resolve(message.rows);
    }
    const result = await STEPS[message.do](message);
    process.send({ did: message.id, result });
});
process.send({ ready: true });
// <Jun Kai end>
