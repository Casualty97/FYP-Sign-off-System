// Owner: Role 3, Jun Kai.
// Sentences on the admin pages that name a number of the code or say what became of the records: they have to say what
// the code does. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const html = read('frontend/admin/admin.html');
const { passwordProblem, PASSWORD_MAX_BYTES } = require('../../backend/core/accountEmail');
const { MAX_PER_USER } = require('../../backend/core/rememberMe');
const { MAX_ATTEMPTS } = require('../../backend/features/archive/visitorSchedule');

test('the login page and the server say the same about a password that is too long', () => {
    const page = read('frontend/admin/js/passwordReset.js');
    const answer = passwordProblem('x'.repeat(PASSWORD_MAX_BYTES + 1));
    assert.match(answer, /at most 72 characters\. Accented letters, Chinese characters and emoji count as 2 or more\./);
    assert.ok(page.includes(`length > ${PASSWORD_MAX_BYTES}) return passwordResetSay('${answer}', 'error')`));
});

test('the numbers in the help texts are the numbers of the code', () => {
    assert.ok(html.includes(`tried again after 1 hour, at most ${MAX_ATTEMPTS - 1} more times for that period.`), 'the first run is one of the tries');
    assert.ok(html.includes(`or after ${MAX_PER_USER} newer sign ins of that account with this box ticked.`));
});

// the page script of the Visitor Data Archive with a stand in for the page; says what the Archive dialog and the toast tell
function endOf(run) {
    const parts = {}, toasts = [];
    const part = (id) => (parts[id] ||= { id, open: false, innerHTML: '', textContent: '', dataset: {}, hidden: false });
    const ctx = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {},
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [] },
        showNotification: (text, kind) => toasts.push([kind, text]), uiPill: (tone, word) => word, escapeHtmlSafe: String
    });
    vm.runInContext(read('frontend/admin/js/visitorArchive.js'), ctx, { filename: 'visitorArchive.js' });
    for (const name of ['vaSetArchiveMode', 'vaAnnounce']) ctx[name] = () => {};
    ctx.vaShowResult(run);
    ctx.run = run;
    vm.runInContext('vaData = {}; vaRuns = [run]; vaWatchRunId = run.id; vaCheckWatched();', ctx);
    return { lead: parts['va-run-result'].innerHTML.match(/va-result-lead">([^<]*)</)[1], toast: toasts[0] };
}
const run = (status, error) => ({ id: 7, status, error, deleteRecords: true, counts: { feedback: 3 }, file: {} });

test('a run that stopped in the delete step never says that nothing was deleted or that the records are still there', () => {
    const START = 'The archive stopped during the delete step';
    assert.ok(read('backend/features/archive/visitorRunner.js').includes(`\`${START} and `), 'the words the server saves');
    for (const [status, words] of [['failed', START], ['saved', START], ['failed', 'The server stopped during the delete step']]) { // the last ones are in older rows
        const error = `${words} and the archive file is missing. Check whether the records are still in the database before archiving again.`;
        const end = endOf(run(status, error));
        assert.equal(end.lead, 'It is not known whether the records were deleted.', status);
        assert.deepEqual(end.toast, ['error', error], status);
    }
});

test('the other ends of a run keep their words', () => {
    const full = endOf(run('failed', 'The archive could not be written: ENOSPC'));
    assert.equal(full.lead, 'The archive could not be made. Nothing was deleted.');
    assert.deepEqual(full.toast, ['error', 'Archive failed: The archive could not be written: ENOSPC']);
    const kept = endOf(run('saved', 'Stopped before the records were deleted; they are still in the database.'));
    assert.equal(kept.lead, 'The archive was saved and checked, but the records are still in the database.');
    assert.equal(kept.toast[0], 'info');
    // cut off: only the sentence of the server says what is known about the records
    for (const error of ['The archive stopped before its file was finished. Nothing was deleted.', 'It is not known yet whether the records were deleted, because that has not been read from the database yet.']) {
        const cut = endOf(run('interrupted', error));
        assert.deepEqual([cut.lead, cut.toast], ['The archive was interrupted.', ['warning', `Archive interrupted: ${error}`]]);
    }
});
// <Jun Kai end>
