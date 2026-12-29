// Owner: Role 3, Jun Kai.
// Kiosk Settings that would stop visitors on the feedback page. A save with one of them is refused with a sentence for the
// page. A settings file that already holds one is handled like every other value that cannot be used (core/settingsFile.js):
// the value read last or the built in one takes its place for visitors, the rules of the server and the admin page alike,
// staff are told, and a copy of the file is kept. Used by store.js and by the parameters routes of the admin page.
// Tests: tests/unit/visitorPageSettings.test.js.
// <Jun Kai start>
const { isNumber } = require('../../core/settingsFile');

const PHOTO_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];
const PHOTO_MB = 5; // the page makes pictures of up to 8.4 MB, and the server takes twice the setting (pageMadeMb in core/photoFiles.js)
const NAME_MIN = 2; // many names have two letters (Li, Ng), and the page and the server count only the letters
const isText = (value) => typeof value === 'string';
const formats = (value) => [...new Set((Array.isArray(value) ? value.filter(isText) : isText(value) ? value.split(',') : [])
    .map((ending) => ending.trim().toLowerCase().replace(/^\.+/, '')).filter(Boolean))];
const number = (value, other) => (isNumber(value) && Number(value)) || other; // 0 and an empty box set no limit
const lengthsOf = (presets) => (Array.isArray(presets) ? presets : []).map((pledge) => (isText(pledge?.text) ? pledge.text.trim().length : 0)).filter(Boolean);
const misfits = (rules, lengths) => lengths.filter((length) => length < number(rules.pledgeMinLength, 0) || length > number(rules.pledgeMaxLength, Infinity)).length;

// keys: the settings that belong together, wrong(rules, lengths of the listed pledges): do they stop visitors? why: the
// sentence of a refused save
const CHECKS = [
    {
        keys: ['allowedPhotoFormats'], wrong: (rules) => !formats(rules.allowedPhotoFormats).some((ending) => PHOTO_FORMATS.includes(ending)),
        why: () => 'the list of allowed photo formats (step 6, Photo) has none of jpg, jpeg, png and webp in it, so a visitor on a phone could not upload a usual photo. Enter at least one of them.'
    },
    {
        keys: ['maxPhotoFileSizeMb'], wrong: (rules) => number(rules.maxPhotoFileSizeMb, PHOTO_MB) < PHOTO_MB,
        why: () => `the largest photo size (step 6, Photo) is below ${PHOTO_MB} MB. The visitor page makes pictures of up to 8.4 MB, and the kiosk takes them up to twice the size that is set here, so it would refuse its own photos. Enter ${PHOTO_MB} or more.`
    },
    {
        keys: ['nameMinLength'], wrong: (rules) => number(rules.nameMinLength, 0) > NAME_MIN,
        why: () => `the shortest name allowed (step 3, Details) is above ${NAME_MIN} characters, so a visitor with a short name, like Li or Ng, could not finish. Enter ${NAME_MIN} or less.`
    },
    {
        keys: ['nameMinLength', 'nameMaxLength'], wrong: (rules) => Math.max(1, number(rules.nameMinLength, 0)) > number(rules.nameMaxLength, Infinity),
        why: () => 'the shortest name allowed (step 3, Details) is longer than the longest one, so no name would be accepted.'
    },
    {
        keys: ['pledgeMinLength', 'pledgeMaxLength'], wrong: (rules, lengths) => misfits(rules, lengths) > 0,
        why: (rules, lengths) => `${misfits(rules, lengths)} of the ${lengths.length} listed pledges are shorter or longer than the pledge length allows (step 5, Pledge), so a visitor who chooses one could not finish. The listed pledges have ${Math.min(...lengths)} to ${Math.max(...lengths)} characters.`
    }
];

// The rules as they are saved, or an error with the sentence (statusCode, as the other checks of the routes)
function checkedRules(rules, pledgePresets) {
    const lengths = lengthsOf(pledgePresets);
    const found = CHECKS.find(({ wrong }) => wrong(rules, lengths));
    if (found) throw Object.assign(new Error(`Not saved: ${found.why(rules, lengths)}`), { statusCode: 400 });
    return { ...rules, allowedPhotoFormats: formats(rules.allowedPhotoFormats) };
}

// The places of such values in all settings, for core/settingsFile.js. Without a listed pledge nobody could finish either
function wrongPlaces({ validationRules, contentSettings }) {
    const lengths = lengthsOf(contentSettings.pledgePresets);
    const places = CHECKS.filter(({ wrong }) => wrong(validationRules, lengths)).flatMap(({ keys }) => keys.map((key) => `validationRules.${key}`));
    return lengths.length ? places : [...places, 'contentSettings.pledgePresets'];
}

// All settings the way visitors get them. An emptied text is the built in one again; only the message of the thank you
// screen may be empty, because the page takes the subtitle then
function forVisitors(config, builtIn) {
    const messages = { ...config.feedbackMessages };
    const empty = (key) => !isText(messages[key]) || !messages[key].trim();
    for (const [key, text] of Object.entries(builtIn.feedbackMessages)) {
        if (empty(key) && key !== 'thankYouSubtitle' && (key !== 'thankYouMessage' || empty('thankYouSubtitle'))) messages[key] = text;
    }
    return { ...config, validationRules: { ...config.validationRules, allowedPhotoFormats: formats(config.validationRules.allowedPhotoFormats) }, feedbackMessages: messages };
}

module.exports = { checkedRules, wrongPlaces, forVisitors };
// <Jun Kai end>
