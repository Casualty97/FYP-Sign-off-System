// Owner: Role 3, Jun Kai.
// Unit tests for the incident file (backend/features/maintenance/incidentFile.js): which admin actions and log lines
// count as "what changed in the 30 minutes before", and the reading at that moment. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('util');
const { changesOf, readingOf, BEFORE_MS } = require('../../backend/features/maintenance/incidentFile');

const TO = Date.parse('2026-12-05T02:30:00.000Z');
const FROM = TO - BEFORE_MS;
const at = (min) => new Date(FROM + min * 60 * 1000);

test('only the 30 minutes before count, oldest first, and sign ins or downloads are left out', () => {
    const audit = [
        { action: 'HEALTH_SETTINGS_UPDATE', admin_username: 'systemadmin', created_at: at(20) },
        { action: 'LOGIN', admin_username: 'itstaff', created_at: at(5) },
        { action: 'DOWNLOAD_EXCEL', admin_username: 'itadmin', created_at: at(6) },
        { action: 'DELETE_FEEDBACK_DENIED', admin_username: 'itadmin', created_at: at(7) },
        { action: 'DELETE_QUESTION', admin_username: 'systemadmin', created_at: at(-1) }
    ];
    const rows = changesOf(audit, [{ at: at(10).toISOString(), level: 'error', message: 'Database query failed' }], FROM, TO);
    assert.deepEqual(rows.map((r) => [r.text, r.tag]), [
        ['Database query failed', 'Server logs'],
        ['Health settings were saved by systemadmin', 'Admin actions']
    ]);
    assert.equal(rows[1].at, at(20).toISOString());
});

test('an admin action reads as plain words, and a fix that ran by itself names no admin', () => {
    const audit = [
        { action: 'AIOPS_TEST_INCIDENT', admin_username: 'systemadmin', created_at: at(2) },
        { action: 'AIOPS_INCIDENT_FIX_AUTO', admin_username: 'automatic (approved in Settings)', created_at: at(4) },
        { action: 'SAVE_THEME', admin_username: null, created_at: at(6) },
        { action: 'AIOPS_INCIDENT_FIX_VERIFIED', admin_username: 'jane', created_at: at(7) },
        { action: 'AIOPS_INCIDENT_FIX_NOT_VERIFIED', admin_username: 'jane', created_at: at(8) }
    ];
    assert.deepEqual(changesOf(audit, [], FROM, TO).map((r) => r.text), [
        'A test incident was sent by systemadmin',
        'An automatic fix was due on an incident',
        'Save theme by an admin',
        'A fix was asked for on an incident, and the checks after that passed',
        'A fix was asked for on an incident, but the checks after that failed'
    ]);
});

test('the same log line many times is one row with its count, at its last time', () => {
    const logs = [3, 8, 12].map((m) => ({ at: at(m).toISOString(), level: 'warn', message: 'Mail login failed' }));
    const rows = changesOf([], logs, FROM, TO);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, 'Mail login failed (3 times)');
    assert.equal(rows[0].at, at(12).toISOString());
});

test('a log entry shows only its first line, without the stack trace, the folders and the fields of the error', () => {
    // as the servers write it: the text of the line, then the whole error
    const entry = (place) => {
        const error = Object.assign(new Error("Column count doesn't match value count at row 1"), { code: 'ER_WRONG_VALUE_COUNT_ON_ROW', sql: 'INSERT INTO audit_logs (action) VALUES (?, ?)' });
        error.stack = `${error}\n    at ${place} (C:\\kiosk\\backend\\audit.js:12:5)`;
        return util.format('Audit log failed:', error);
    };
    const logs = [
        [2, entry('saveTheme')],
        [4, entry('deleteUser')], // the same words from another place in the code
        [6, '\n  The mail login failed  \r\n    at send (C:\\kiosk\\mail.js:3:1)'],
        [8, 'x'.repeat(300)],
        [10, undefined]
    ].map(([m, message]) => ({ at: at(m).toISOString(), level: 'error', message }));
    assert.deepEqual(changesOf([], logs, FROM, TO).map((r) => r.text), [
        "Audit log failed: Error: Column count doesn't match value count at row 1 (2 times)",
        'The mail login failed',
        'x'.repeat(200),
        ''
    ]);
});

test('a log entry shows nothing that a visitor typed, because staff give the incident file to others', () => {
    const lines = ["Error saving a visit: Duplicate entry 'Mary O'Brien' for key 'users.name'", 'Failed to send email to mary@visitor.test', "ENOENT: open 'uploads/photos/Mary_2026-01-02T10-11-12-123Z.png'", 'The email of sign off 812 failed after 30 seconds'];
    const text = changesOf([], lines.map((message) => ({ at: at(10).toISOString(), level: 'error', message })), FROM, TO).map((r) => r.text).join(' | ');
    assert.ok(!/Mary|Brien|visitor\.test/i.test(text) && text.includes('Error saving a visit: Duplicate entry "..."') && text.includes('sign off 812 failed after 30 seconds'), text);
});

test('a flood keeps only the newest 12 rows', () => {
    const logs = Array.from({ length: 20 }, (_, i) => ({ at: at(i).toISOString(), level: 'error', message: `Error ${i}` }));
    const rows = changesOf([], logs, FROM, TO);
    assert.equal(rows.length, 12);
    assert.equal(rows[11].text, 'Error 19');
});

test('a reading becomes whole percentages, and a part that was not read stays empty', () => {
    const row = { sampled_at: new Date(TO), cpu_percent: '27.4', memory_percent: 61.6, gpu_percent: null, disk_percent: '48.0' };
    assert.deepEqual(readingOf(row), { at: new Date(TO).toISOString(), cpu: 27, memory: 62, gpu: null, disk: 48 });
    assert.equal(readingOf(undefined), null);
});
// <Jun Kai end>
