// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Sends every field of the public forms with every wrong kind of value through the real routes (kioskRoutes.js) and prints
// one JSON result for the test that started it (publicForms.test.js). It runs as its own process, because an error thrown
// inside a database callback ends the process, and only a process of its own can count such errors itself.
const fs = require('fs');
const { create, request, settle, savedFeedback } = require('./kioskRoutes');

const uncaught = [];
process.on('uncaughtException', (error) => uncaught.push(`uncaught: ${error && error.message}`));
process.on('unhandledRejection', (error) => uncaught.push(`unhandled: ${error && error.message}`));
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const LONG = 'x'.repeat(200000);
const DEEP = '@@deep@@';
const deepText = '['.repeat(20000) + ']'.repeat(20000);
// an email the usual pattern needs more than a second for
const SLOW_EMAIL = `a@${'.'.repeat(40000)}@`;

// every kind of value a request can hold; valid is what the kiosk page would send in that field
const KINDS = {
    'a list': (valid) => [valid],
    'an object': (valid) => ({ value: valid }),
    'a number': () => 7,
    true: () => true,
    null: () => null,
    'an empty text': () => '',
    'a very long text': () => LONG,
    'a nested list': (valid) => [[[valid]]],
    'nothing': () => undefined,
    'a list with a very long text': () => [LONG],
    'a list with zero': () => [0],
    'an object that cannot become text': () => ({ toString: 1, valueOf: 1 }),
    'a list of objects that cannot become text': () => [{ toString: 1, valueOf: 1 }],
    'a list nested 20,000 deep': () => DEEP
};

const setField = (body, field, value) => {
    const parts = field.split('.');
    const last = parts.pop();
    let holder = body;
    for (const part of parts) holder = holder[part];
    holder[last] = value;
};
const getField = (body, field) => field.split('.').reduce((holder, part) => holder && holder[part], body);

function forms(config) {
    const preset = config.contentSettings.pledgePresets[0];
    const photo = 'data:image/png;base64,iVBORw0KGgo=';
    return [
        {
            url: '/api/feedback/submit-feedback', method: 'POST',
            body: () => ({
                userData: {
                    name: 'Test Person', email: 'test@example.com', pledge: preset.text, pledgePresetIds: [preset.id], pledgeTopic: preset.topic, pledgeTopics: [preset.topic],
                    photoId: null, processedPhotoId: null, processedPhoto: null, photoSkipped: true, captureMode: 'none', selectedFaceAccessory: 'none', beautyFilterStrength: 'medium', boomerangQuality: null,
                    answers: { 1: '5', 2: 'Nice', 3: 'More time' }, q1: '5', q2: 'Nice', q3: 'More time'
                },
                device: 'desktop', theme: 'nature', retention: 'longterm'
            }),
            fields: ['userData', ...['name', 'email', 'pledge', 'pledgePresetIds', 'pledgeTopic', 'pledgeTopics', 'photoId', 'processedPhotoId', 'photo', 'processedPhoto', 'photoSkipped', 'captureMode',
                'selectedFaceAccessory', 'beautyFilterStrength', 'boomerangQuality', 'classGroup', 'answers', 'answers.1', 'answers.2', 'q1', 'q2', 'q3', 'feedbackSkipped', 'boomerangFrameDelayMs'].map((key) => `userData.${key}`),
            'device', 'theme', 'retention']
        },
        {
            url: '/api/feedback/save-photo', method: 'POST',
            body: () => ({ photo, userName: 'Test Person', device: 'desktop' }), fields: ['photo', 'userName', 'device']
        },
        {
            url: '/api/feedback/save-processed-photo', method: 'POST',
            body: () => ({ photo, boomerangFrames: null, boomerangFrameDelayMs: null, userName: 'Test Person', device: 'desktop', theme: 'nature', captureMode: 'photo', expectedFormat: 'png' }),
            fields: ['photo', 'boomerangFrames', 'boomerangFrameDelayMs', 'userName', 'device', 'theme', 'captureMode', 'expectedFormat']
        },
        {
            url: '/api/feedback/lost-found', method: 'POST',
            body: () => ({ report: { type: 'lost', item: 'Umbrella', location: 'Entrance', contact: 'test@example.com', details: '', itemPhotoDataUrl: null, itemPhotoName: '', activePageId: 'details-page' }, feedbackProgress: { userData: {} } }),
            fields: ['report', ...['type', 'item', 'location', 'contact', 'details', 'itemPhotoDataUrl', 'photoDataUrl', 'photo', 'itemPhotoName', 'photoName', 'activePageId', 'currentPage'].map((key) => `report.${key}`), 'feedbackProgress']
        },
        { url: '/api/feedback/visitor-passport', method: 'POST', body: () => ({ email: 'test@example.com' }), fields: ['email'] },
        { url: '/api/pledgeboard/like/5', method: 'POST', body: () => ({ userIdentifier: 'user_1_abc' }), fields: ['userIdentifier'] },
        { url: '/api/pledgeboard/unlike/5', method: 'DELETE', body: () => ({ userIdentifier: 'user_1_abc' }), fields: ['userIdentifier'] }
    ];
}

const notPlain = (value) => value !== null && !['string', 'number', 'boolean'].includes(typeof value);

(async () => {
    const fresh = () => {
        const next = create();
        // a returning visitor is in the table, so the save also decrypts and compares
        next.users.push({ id: 9, name: 'Someone Else', email_encrypted: next.auth.encryptEmail('test@example.com'), visit_count: 1 });
        return next;
    };
    let kiosk = fresh();
    const kiosks = [kiosk];
    const replace = () => { kiosk = fresh(); kiosks.push(kiosk); };
    const results = [];

    // an answer that never comes is found after waitMs. On a PC that is busy with other programs a good one can need seconds
    async function once(form, body, raw, waitMs = 10000) {
        const from = kiosk.queries.length;
        const errorsBefore = uncaught.length;
        const text = raw !== undefined ? raw : JSON.stringify(body).split(`"${DEEP}"`).join(deepText);
        const start = process.cpuUsage(); // the time this process really worked, so another program on a busy PC does not count
        const answer = await request(kiosk, form.method, form.url, { text, waitMs });
        await settle();
        const { user, system } = process.cpuUsage(start);
        const ms = Math.round((user + system) / 1000);
        const queries = kiosk.queries.splice(from);
        const errors = uncaught.slice(errorsBefore);
        const saved = savedFeedback({ queries })[0];
        const result = {
            hung: Boolean(answer.hung), status: answer.status, errors, ms,
            json: answer.body !== null && typeof answer.body === 'object', text: String(answer.text || '').slice(0, 160),
            refusedFor: answer.body && Array.isArray(answer.body.errors) ? answer.body.errors.map((e) => e.field) : [],
            badValues: queries.filter((q) => q.params.some(notPlain)).map((q) => q.sql.slice(0, 60)),
            savedBytes: saved ? saved.metadataBytes : null,
            // what the saved row holds that is not a short text, a number or a list of short texts
            oddMetadata: saved ? Object.entries(saved.metadata).filter(([, v]) => (Array.isArray(v) ? v.some(notPlain) : notPlain(v))).map(([k]) => k) : []
        };
        if (answer.hung || errors.length) replace(); // the line of saves is stuck after such an error
        return result;
    }

    // the first sign offs load what the route loads on first use
    for (const form of forms(kiosk.config)) { await once(form, form.body()); await once(form, form.body()); }

    // the listeners above do see an error thrown in a database callback, and a rejected promise nobody waits for
    const [signOff] = forms(kiosk.config);
    kiosk.throwInCallback = true;
    results.push({ control: 'a throw in a database callback', ...(await once(signOff, signOff.body(), undefined, 1000)) });
    const before = uncaught.length;
    Promise.reject(new Error('rejected on purpose'));
    await settle();
    results.push({ control: 'a rejected promise', errors: uncaught.slice(before) });

    for (const form of forms(kiosk.config)) {
        const cases = form.fields.flatMap((field) => Object.entries(KINDS).map(([kind, make]) => ({ field, kind, make })));
        if (form.url.endsWith('submit-feedback')) cases.push({ field: 'userData.email', kind: 'a list with a slow email', make: () => [SLOW_EMAIL] }, { field: 'userData.email', kind: 'a slow email', make: () => SLOW_EMAIL });
        if (form.url.endsWith('visitor-passport')) cases.push({ field: 'email', kind: 'a list with a slow email', make: () => [SLOW_EMAIL] });
        for (const { field, kind, make } of cases) {
            const send = () => {
                const body = form.body();
                setField(body, field, make(getField(body, field)));
                return once(form, body);
            };
            let result = await send();
            // a busy PC can make one run slow; a slow pattern is slow every time
            for (let again = 0; result.ms >= 100 && again < 2; again++) {
                const next = await send();
                result = { ...next, ms: Math.min(result.ms, next.ms), errors: [...result.errors, ...next.errors] };
            }
            results.push({ form: form.url, field, kind, ...result });
        }
        for (const [kind, raw] of [['no body', ''], ['an empty object', '{}'], ['a list', '[]'], ['a list nested 20,000 deep', deepText]]) {
            results.push({ form: form.url, field: 'the whole body', kind, ...(await once(form, null, raw)) });
        }
    }
    for (const old of kiosks) old.remove();
    fs.writeFileSync(process.argv[2], JSON.stringify(results));
    process.exit(0);
})();
// <Jun Kai end>
