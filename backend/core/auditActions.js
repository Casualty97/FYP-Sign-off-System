// Owner: Role 3, Jun Kai.
// Writes the Audit Logs row of every admin action whose own route writes none. watch() stands in front of the routes in
// server.js and looks at the answer: no answer that says it worked, no row. The row is a file on this PC before the
// answer leaves (core/pendingAudit.js), so it is also there when the action stops this server.
// tests/unit/auditRoutes.test.js knows every route that changes something and fails for one without a row.
// <Jun Kai start>
const express = require('express');
const { createHmac, randomBytes } = require('crypto');
const { logForRoute } = require('./audit');

// the page sent the same request twice (a double click) when both came within this time
const TWICE_MS = 2000;

const control = () => require('../features/serverControl/control');
const policyOf = (id) => control().readSchedulesConfig().schedules.find((policy) => policy.id === parseInt(id, 10));
const assetIds = () => require('../features/assets/store').readBluetoothAssets().map((asset) => asset.bluetoothId);
// a record number from an address, or none when it is not a plain number
const number = (text) => (/^\d{1,9}$/.test(String(text)) ? Number(text) : null);
const record = (type, param = 'id') => ({ params }) => [type, number(params[param])];

// about(facts) gives [target type, target number, action], from the answer, from what is saved, or from a checked part of
// the address, never from an unchecked body: no password, no name or email of a visitor. The action is only given where
// one route has more than one. null: nothing was changed, so no row. facts: { answer, params, body, before }
//   before: read when the request comes in, for what is gone afterwards
//   partly: the answer says that it failed, but a part of it was done (the closed screen went away)
//   again: two equal requests are two actions (two new questions, two mails)
const row = (actions, about = () => [], more = {}) => ({ actions: [actions].flat(), about, ...more });

const ACTIONS = {
    'PUT /api/admin/feedback/:id': row('EDIT_FEEDBACK', record('feedback')),
    'POST /api/admin/archive/update-status': row('UPDATE_ARCHIVE_STATUS', ({ answer }) => ['feedback', number(answer.archivedNow)]),

    'POST /api/admin/users': row('ADD_USER', ({ answer }) => ['user', number(answer.user ? answer.user.id : answer.userId)], { again: true }),
    'PUT /api/admin/users/:id': row('EDIT_USER', record('user')),
    'DELETE /api/admin/users/:id': row('DELETE_USER', record('user')),
    'POST /api/admin/users/:id/restore': row('RESTORE_USER', record('user')),
    'DELETE /api/admin/users/:id/permanent': row('PERMANENT_DELETE_USER', record('user')),

    'POST /api/admin/overlays': row('ADD_OVERLAY', ({ answer }) => ['overlay', number(answer.overlay.id)], { again: true }),
    'DELETE /api/admin/overlays/:id': row('DELETE_OVERLAY', record('overlay')),
    'POST /api/admin/questions': row('ADD_QUESTION', ({ answer }) => ['question', number(answer.questionId)], { again: true }),
    'PUT /api/admin/questions/:id': row('EDIT_QUESTION', record('question')),
    'DELETE /api/admin/questions/:id': row('DELETE_QUESTION', record('question')),
    'PUT /api/admin/countdown-management': row('COUNTDOWN_UPDATED', ({ answer }) => ['countdown_seconds', number(answer.countdown_seconds)]),
    'PUT /api/admin/feedback-analysis-cache-storage': row('ANALYSIS_STORAGE_UPDATED', ({ answer }) => [`analysis_storage:${answer.storageMode}`]),

    // the address of a mail is a person's, so it stays out
    'POST /api/admin/email-config/test': row('SEND_TEST_EMAIL', undefined, { again: true }),
    'POST /api/feedback/test-email': row('SEND_TEST_EMAIL', undefined, { again: true }),
    'POST /api/feedback/send-email': row('SEND_VISITOR_EMAIL', undefined, { again: true }),
    'POST /api/feedback/feedback/:id/retry-email': row('RESEND_VISITOR_EMAIL', record('feedback'), { again: true }),

    'POST /api/admin/server-schedules': row('ADD_POLICY', ({ answer }) => [`policy:${answer.schedule.schedule_name}`]),
    'PUT /api/admin/server-schedules/:id': row('EDIT_POLICY', ({ answer }) => [`policy:${answer.schedule.schedule_name}`]),
    'DELETE /api/admin/server-schedules/:id': row('DELETE_POLICY', ({ before }) => [before ? `policy:${before}` : 'policy'],
        { before: ({ id }) => policyOf(id)?.schedule_name }),
    'PUT /api/admin/server-schedules/:id/toggle': row(['SWITCH_ON_POLICY', 'SWITCH_OFF_POLICY', 'EDIT_POLICY'], ({ params }) => {
        const policy = attempt(() => policyOf(params.id));
        if (!policy) return ['policy', null, 'EDIT_POLICY'];
        return [`policy:${policy.schedule_name}`, null, require('../features/serverControl/policies').isEnabled(policy) ? 'SWITCH_ON_POLICY' : 'SWITCH_OFF_POLICY'];
    }),
    'POST /api/admin/server-schedules/reorder': row('REORDER_POLICIES', ({ answer }) => ['policies', answer.schedules.length]),
    'POST /api/admin/server-schedules/enable-all': row('ENABLE_ALL_POLICIES', ({ answer }) => ['policies', number(answer.enabled_count)]),
    'POST /api/admin/server-schedules/disable-all': row('DISABLE_ALL_POLICIES', ({ answer }) => ['policies', number(answer.disabled_count)]),

    'POST /api/admin/server/start': row('START_KIOSK', () => ['server'], { partly: (answer) => answer.opened === true }),
    'POST /api/admin/server/close': row('CLOSE_KIOSK', ({ before }) => (before ? null : ['server']), { before: () => Boolean(control().readModeConfig().kioskClosed) }),
    'POST /api/admin/server/stop': row('HIBERNATE_PC', () => ['server']),
    'POST /api/admin/server/restart': row('RESTART_SERVERS', () => ['server']),
    'POST /api/admin/server/mode': row('SERVER_MODE_UPDATED', ({ answer }) => [`server_mode:${answer.mode}`]),
    'PUT /api/admin/hardware/settings': row('HARDWARE_SETTINGS_UPDATE', () => ['hardware']),

    // VIEW_: only how one admin sees a page, so an incident file leaves it out of "What changed", as it does with every view
    'PUT /api/admin/dashboard/layout': row('VIEW_LAYOUT_DASHBOARD', () => ['dashboard']),
    'PUT /api/admin/health/layout': row('VIEW_LAYOUT_HEALTH', () => ['health']),
    'PUT /api/admin/health/tablets/:deviceId/name': row('RENAME_TABLET', ({ answer }) => [`tablet:${answer.deviceId}`]),
    'DELETE /api/admin/health/tablets/:deviceId': row('DELETE_TABLET', ({ params }) => [`tablet:${params.deviceId}`]),

    'PUT /api/admin/assets/settings': row('ASSET_SETTINGS_UPDATE', () => ['asset_settings']),
    // the answer is the whole list, so the row names the asset only when the list holds it (or held it, for a delete)
    'POST /api/admin/assets': row('SAVE_ASSET', ({ answer, body }) => {
        const id = String(body.bluetoothId || body.bluetooth_id || body.id || '').trim().toUpperCase();
        return [answer.assets.some((asset) => asset.bluetoothId === id) ? `asset:${id}` : 'asset'];
    }),
    'DELETE /api/admin/assets/:bluetoothId': row('DELETE_ASSET', ({ answer, params, before }) => {
        const id = params.bluetoothId.trim().toUpperCase();
        return before.includes(id) && !answer.assets.some((asset) => asset.bluetoothId === id) ? [`asset:${id}`] : null;
    }, { before: assetIds }),

    'PUT /api/pledgeboard/admin/pledges/:feedbackId/status': row(['APPROVE_PLEDGE', 'REJECT_PLEDGE', 'HOLD_PLEDGE'], ({ answer }) => ['pledge', number(answer.feedbackId),
        { approved: 'APPROVE_PLEDGE', rejected: 'REJECT_PLEDGE', pending: 'HOLD_PLEDGE' }[answer.status]]),
    'PUT /api/pledgeboard/admin/topics': row('PLEDGE_TOPICS_UPDATED', ({ answer }) => ['pledge_topics', answer.topics.length])
};

// Never throws: a row that cannot be made must not stop the action or its answer
function attempt(work) {
    try { return work(); } catch (error) { console.error(`Audit log: a row could not be made (${error.message})`); return undefined; }
}

const SALT = randomBytes(32); // the body of a request can hold a password, so only a salted hash of it is compared
let last = { key: null, at: 0 }; // the last row, of any admin
// True for the second of two equal requests. Only next to each other: on, off and on again are three actions
function isTwice({ again }, req, who, at) {
    const key = again ? null : createHmac('sha256', SALT).update(JSON.stringify([who, req.method, req.originalUrl, req.body])).digest('hex');
    const twice = key !== null && key === last.key && Math.abs(at - last.at) < TWICE_MS;
    last = { key, at };
    return twice;
}

function writeRow(entry, req, res, facts, who, at) {
    const { answer } = facts;
    if (!answer) return;
    // changes: 0 means that there was no such record
    const worked = res.statusCode >= 200 && res.statusCode <= 299 && answer.success !== false && answer.changes !== 0;
    if (!worked && !(entry.partly && entry.partly(answer))) return;
    // a text that cannot be made is left out, the row stays. Not where the route has more than one action: which one it was
    // has to be known
    const target = attempt(() => entry.about(facts));
    if (entry.actions.length > 1 && !(target && entry.actions.includes(target[2]))) return;
    if (target === null || isTwice(entry, req, who, at)) return;
    const [type, id, action] = target || [];
    logForRoute(action || entry.actions[0], who, type, id, req);
}

const router = express.Router();
for (const [route, entry] of Object.entries(ACTIONS)) {
    const [method, address] = route.split(' ');
    router[method.toLowerCase()](address, (req, res, next) => {
        const who = req.session?.user?.username;
        if (who) {
            const at = performance.now(); // not the clock of the PC, which can be set back
            const params = { ...req.params };
            const before = entry.before && attempt(() => entry.before(params));
            const { json } = res;
            res.json = function (answer) {
                attempt(() => writeRow(entry, req, res, { answer, params, body: req.body || {}, before }, who, at));
                return json.call(this, answer);
            };
        }
        next();
    });
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']); // an express router would answer OPTIONS by itself
module.exports = { ACTIONS, watch: (req, res, next) => (READS.has(req.method) ? next() : router(req, res, next)) };
// <Jun Kai end>
