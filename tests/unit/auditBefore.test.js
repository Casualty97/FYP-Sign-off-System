// Owner: Role 3, Jun Kai.
// Unit tests for the audit line of a permanent deletion: it is on this PC before the records go, so a server that stops right
// after the deletion leaves a line too. The real routes run with a stand in for MySQL, the real waiting entries
// (backend/core/pendingAudit.js) in a temporary folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const { create, request, settle } = require('./helpers/kioskRoutes');

const HASH = require('bcrypt').hashSync('made up', 4);
const STAFF = { user: { id: 1, username: 'staff', role: 'system_admin' } };
const WAYS = {
    DELETE_FEEDBACK: ['DELETE', '/api/admin/feedback/1', { password: 'made up' }, 'feedback'],
    DELETE_ARCHIVE_SELECTED: ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [1], password: 'made up' }, 'archived_feedback'],
    DELETE_ARCHIVE_BY_DATE: ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2026-09-30', password: 'made up' }, 'archived_feedback']
};

// a database for the waiting entries: rows holds the lines of the audit log, ids the entries it has
const auditDb = () => {
    const my = { rows: [], ids: new Set(), away: false };
    let open = null;
    const answer = (sql, values) => {
        if (/^INSERT INTO audit_receipts/.test(sql)) {
            if (my.ids.has(values[0])) return Object.assign(new Error('twice'), { code: 'ER_DUP_ENTRY', sqlState: '23000' });
            open = { id: values[0] };
        }
        if (/^INSERT INTO audit_logs/.test(sql)) open.row = `${values[0]} ${values[1]} ${values[2]} ${values[3]}`;
        if (sql === 'COMMIT') { my.ids.add(open.id); my.rows.push(open.row); }
        return null;
    };
    my.pool = () => ({ getConnection: (done) => setImmediate(() => (my.away ? done(Object.assign(new Error('away'), { code: 'ECONNREFUSED' }))
        : done(null, { query: (sql, values, back) => { const error = answer(sql.trim(), values); setImmediate(back, error, []); }, destroy() {}, release() {} }))) });
    return my;
};
const said = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((name) => {
    const entry = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return `${entry.action} ${entry.targetType} ${entry.targetId}${name.endsWith('.begun') ? ', begun' : ''}`;
});
const until = async (done) => { for (const end = Date.now() + 8000; !done(); await settle()) if (Date.now() > end) throw new Error('it did not happen'); };

// One deletion. atCommit() runs when the records go, atPhotos() when their photo is about to go. fail(sql) can refuse a statement
async function deletion(action, { atCommit, atPhotos, fail = () => null, commit = null } = {}) {
    const feedback = { id: 1, user_id: 7, name: 'Mei', is_active: 1, archive_status: 'archived', data_retention: 'longterm', photo_path: 'photos/Mei_1.png', processed_photo_path: null, comment: 'x', created_at: new Date('2020-01-01') };
    const kiosk = create({ answer(sql) {
        const text = sql.replace(/\s+/g, ' ').trim();
        const error = fail(text);
        if (error) return error;
        if (/LIMIT 1 FOR SHARE NOWAIT$/.test(text) || (/visitor_save_gate/.test(text) && /^SELECT/.test(text))) return [];
        if (/^SELECT role FROM admin_users/.test(text)) return [{ role: 'system_admin' }];
        if (/^SELECT password_hash FROM admin_users/.test(text)) return [{ password_hash: HASH }];
        if (/^SELECT \w+ AS path FROM/.test(text)) { if (atPhotos) atPhotos(dir); return []; }
        if (/^SELECT .* FROM feedback/.test(text) && !/COUNT/.test(text)) return [feedback];
        if (/^SELECT id FROM users WHERE id IN/.test(text)) return [];
        if (/^SELECT name FROM vip_management/.test(text) || /^SELECT f\.id, f\.data_retention/.test(text) || /FROM feedback_answers/.test(text)) return [];
        return undefined;
    } });
    const paths = require('../../backend/core/paths');
    paths.DATA = path.join(kiosk.folder, 'data');
    const dir = path.join(kiosk.folder, 'pending-audit');
    const pendingAudit = require('../../backend/core/pendingAudit'), my = auditDb();
    my.away = true; // the lines stay in their files, so the test can read them
    pendingAudit.start({ dir, pool: my.pool });
    let first = '';
    kiosk.onCommit = (answer) => { [first = ''] = fs.readdirSync(dir); if (atCommit) atCommit(dir); answer(commit); };
    kiosk.auth.loginUser = (username, typed, done) => done(null, { id: 1, username, role: 'system_admin' });
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    const [method, url, body] = WAYS[action];
    const { status } = await request(kiosk, method, url, { session: structuredClone(STAFF), body });
    await settle();
    const lines = said(dir), [last = ''] = fs.readdirSync(dir);
    pendingAudit.stop();
    return { status, lines, sameId: first.slice(14, 50) === last.slice(14, 50), dir, my, pendingAudit, remove: kiosk.remove };
}

for (const [action, [, , , type]] of Object.entries(WAYS)) {
    test(`${action}: the line is on this PC before the records go, and the result takes its place`, async () => {
        const seen = {};
        const done = await deletion(action, { atCommit: (dir) => { seen.commit = said(dir); }, atPhotos: (dir) => { seen.photos = said(dir); } });
        const begun = [`${action} ${type}:not known if deleted 1, begun`];
        assert.deepEqual(seen, { commit: begun, photos: begun }, 'a server that stops at one of these moments leaves this line');
        assert.deepEqual([done.status, done.lines, done.sameId], [200, [`${action} ${type} 1`], true], 'one line at the end, not two, also when the server stops between the two');
        done.remove();
    });

    test(`${action}: nothing was deleted, so no line says that something was`, async () => {
        const refused = await deletion(action, { fail: (sql) => (/^SELECT id.* FROM feedback WHERE .* FOR UPDATE$/.test(sql) ? Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }) : null) });
        assert.deepEqual([refused.status, refused.lines], [503, []]);
        refused.remove();
    });
}

test('the server stopped after the deletion: the next one sends the line, once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-before-')), my = auditDb();
    const { createPendingAudit } = require('../../backend/core/pendingAudit');
    const quiet = { log() {}, warn() {} };
    const server = createPendingAudit({ dir, pool: my.pool, log: quiet });
    const fields = { action: 'DELETE_FEEDBACK', username: 'staff', targetType: 'feedback:not known if deleted', targetId: 9, ip: null, userAgent: null };
    const begun = server.begin(fields);
    await server.run();
    assert.deepEqual([my.rows, fs.readdirSync(dir).length], [[], 1], 'this server still works on it');
    assert.equal(server.counts().waiting, 0, 'and it is no entry that waits');

    // the same file, begun by a process that is gone
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const [name] = fs.readdirSync(dir);
    fs.renameSync(path.join(dir, name), path.join(dir, name.replace(`.${process.pid}.`, `.${gone}.`)));
    await createPendingAudit({ dir, pool: my.pool, log: quiet }).run();
    assert.deepEqual([my.rows, fs.readdirSync(dir)], [['DELETE_FEEDBACK staff feedback:not known if deleted 9'], []]);

    // stopped after the result was written and before the first file was gone: one line, and it is the result
    const second = server.begin(fields);
    server.keep({ ...fields, targetType: 'feedback' }, { id: second.id });
    const left = fs.readdirSync(dir).find((file) => file.endsWith('.begun'));
    fs.renameSync(path.join(dir, left), path.join(dir, left.replace(`.${process.pid}.`, `.${gone}.`)));
    await server.run();
    await until(() => !fs.readdirSync(dir).length);
    assert.deepEqual(my.rows.slice(1), ['DELETE_FEEDBACK staff feedback 9']);

    // a server that hangs for ever keeps no line back for ever
    server.begin(fields);
    await createPendingAudit({ dir, pool: my.pool, log: quiet, now: () => Date.now() + 31 * 60 * 1000 }).run();
    assert.deepEqual([my.rows.length, fs.readdirSync(dir)], [3, []]);
    assert.equal(begun.end(), false, 'its file is gone already, and that is no fault');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the first line cannot be removed for a while: it goes later, and it is never sent', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-before-')), my = auditDb();
    const { createPendingAudit } = require('../../backend/core/pendingAudit');
    let ahead = 0;
    const server = createPendingAudit({ dir, pool: my.pool, log: { log() {}, warn() {} }, now: () => Date.now() + ahead });
    const begun = server.begin({ action: 'DELETE_FEEDBACK', username: 'staff', targetType: 'feedback:not known if deleted', targetId: 9, ip: null, userAgent: null });
    const held = t.mock.method(fs, 'unlinkSync', () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); });
    assert.equal(begun.end(), false);
    ahead = 31 * 60 * 1000;
    await server.run();
    assert.deepEqual([my.rows, fs.readdirSync(dir).length], [[], 1], 'the deletion was refused, so no line may say something else');
    held.mock.restore();
    await server.run();
    assert.deepEqual([my.rows, fs.readdirSync(dir)], [[], []]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a server that cannot be asked still runs, so its first line waits', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-before-')), my = auditDb();
    const server = require('../../backend/core/pendingAudit').createPendingAudit({ dir, pool: my.pool, log: { log() {}, warn() {} } });
    server.begin({ action: 'DELETE_FEEDBACK', username: 'staff', targetType: 'feedback:not known if deleted', targetId: 9, ip: null, userAgent: null });
    t.mock.method(process, 'kill', () => { throw Object.assign(new Error('another user'), { code: 'EPERM' }); });
    await server.run();
    assert.deepEqual([my.rows, fs.readdirSync(dir).length], [[], 1]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a folder that takes no file stops no deletion, and the server window says it', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-before-')), 'a file');
    fs.writeFileSync(file, '');
    const { createPendingAudit } = require('../../backend/core/pendingAudit');
    const warned = [];
    assert.equal(createPendingAudit({ dir: path.join(file, 'x'), pool: auditDb().pool, log: { log() {}, warn: (text) => warned.push(text) } }).begin({ action: 'DELETE_FEEDBACK' }), null);
    assert.match(warned.join(), /DELETE_FEEDBACK.*could not be written.*(ENOTDIR|EEXIST|ENOENT)/);

    // the route goes on and answers
    let answer = null;
    const res = { json: (body) => { answer = body; } };
    require('../../backend/core/audit').beforeDelete({ session: STAFF, headers: {} }, res, 'DELETE_FEEDBACK', 'feedback', 1);
    res.json({ success: true });
    assert.deepEqual(answer, { success: true });
});
// <Jun Kai end>
