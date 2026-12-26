// Owner: Role 3, Jun Kai.
// Kiosk Settings that would stop every visitor on the feedback page. A save with one of them is refused with a sentence
// for the page. A settings file that already holds one is read with the built in value in its place, by the feedback page,
// by the rules of the server and by the admin page alike, so staff see what visitors get. Used by store.js and by the
// parameters routes of the admin page. Tests: tests/unit/visitorPageSettings.test.js.
// <Jun Kai start>
const PHOTO_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];
const formats = (value) => [...new Set((Array.isArray(value) ? value : String(value ?? '').split(','))
    .map((ending) => String(ending).trim().toLowerCase().replace(/^\.+/, '')).filter(Boolean))];

// keys: the settings that belong together, wrong(rules, pledges): do they stop everybody? why: the sentence of a refused save
const CHECKS = [
    {
        keys: ['allowedPhotoFormats'], wrong: (rules) => !rules.allowedPhotoFormats.some((ending) => PHOTO_FORMATS.includes(ending)),
        why: 'the list of allowed photo formats (step 6, Photo) has none of jpg, jpeg, png and webp in it, so the kiosk would refuse every photo. Enter at least one of them.'
    },
    {
        keys: ['maxPhotoFileSizeMb'], wrong: (rules) => Number(rules.maxPhotoFileSizeMb) < 0,
        why: 'the largest photo size (step 6, Photo) is below 0, so the kiosk would refuse every photo. Enter 1 or more.'
    },
    {
        keys: ['nameMinLength', 'nameMaxLength'], wrong: (rules) => Number(rules.nameMinLength) > Number(rules.nameMaxLength || 9999),
        why: 'the shortest name allowed (step 3, Details) is longer than the longest one, so no name would be accepted.'
    },
    {
        keys: ['pledgeMinLength', 'pledgeMaxLength'],
        wrong: (rules, pledges) => pledges.length > 0 && !pledges.some(({ length }) => length >= Number(rules.pledgeMinLength || 0) && length <= Number(rules.pledgeMaxLength || 9999)),
        why: 'none of the listed pledges is as long as the pledge length asks for (step 5, Pledge), so no visitor could finish.'
    }
];
const textsOf = (presets) => (Array.isArray(presets) ? presets : []).map((pledge) => String(pledge?.text ?? '').trim()).filter(Boolean);

// The rules as they are saved, or an error with the sentence (statusCode, as the other checks of the routes)
function checkedRules(rules, pledgePresets) {
    const next = { ...rules, allowedPhotoFormats: formats(rules.allowedPhotoFormats) };
    const found = CHECKS.find(({ wrong }) => wrong(next, textsOf(pledgePresets)));
    if (found) throw Object.assign(new Error(`Not saved: ${found.why}`), { statusCode: 400 });
    return next;
}

// config: all settings with the built in ones filled in. An emptied text is the built in one again; only the message of
// the thank you screen may be empty, because the subtitle is shown in its place then
function forVisitors(config, builtIn) {
    const rules = { ...config.validationRules, allowedPhotoFormats: formats(config.validationRules.allowedPhotoFormats) };
    for (const { keys, wrong } of CHECKS) {
        if (wrong(rules, textsOf(config.contentSettings.pledgePresets))) for (const key of keys) rules[key] = builtIn.validationRules[key];
    }
    const messages = { ...config.feedbackMessages };
    const empty = (key) => typeof messages[key] !== 'string' || !messages[key].trim();
    for (const [key, text] of Object.entries(builtIn.feedbackMessages)) {
        if (empty(key) && key !== 'thankYouSubtitle' && (key !== 'thankYouMessage' || empty('thankYouSubtitle'))) messages[key] = text;
    }
    return { ...config, validationRules: rules, feedbackMessages: messages };
}

module.exports = { checkedRules, forVisitors };
// <Jun Kai end>
