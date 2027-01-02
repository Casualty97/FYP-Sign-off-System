// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Looks at what a public form sent before any other code uses it. Nobody signs in to send a form, so a request can hold a
// list, an object or a very long text where the kiosk page sends a short text. Such a value was harmful in two places: an
// error inside a database callback ends the whole server, and a pattern on a very long text keeps it busy.
// A wrong name, email or pledge is refused. A wrong value of a smaller field counts as not given, so it never costs a
// visitor the sign off. Only the fields the server reads are looked at: the page sends more (see submit.js).

const NAME_MAX = 255;        // users.name
const EMAIL_MAX = 254;       // the longest real address; the email pattern gets slow on a very long one
const PLEDGE_MAX = 20000;    // feedback.comment holds 65,535 bytes and one character takes up to 3
const COPY_MAX = 4000;       // two answers are also kept in feedback.metadata: 65,535 bytes, and one character takes up to 6
const ANSWER_MAX = 20000;    // feedback_answers.answer_value holds as much as feedback.comment
const SHORT_MAX = 100;
const LIST_MAX = 200;

const isText = (value) => typeof value === 'string';
const isGiven = (value) => value !== undefined && value !== null;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (isText(value) ? value : '');
const shortText = (value) => (isText(value) && value.length <= SHORT_MAX ? value : null);
const isShortId = (value) => shortText(value) !== null || Number.isFinite(value);

// One answer as text. A very long answer keeps its first part, because refusing it would lose the whole sign off
function answerText(value, max = ANSWER_MAX) {
    if (typeof value === 'boolean' || Number.isFinite(value)) return String(value);
    if (!isText(value)) return undefined;
    return value.length > max ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : value;
}

const DETAILS = ['captureMode', 'selectedFaceAccessory', 'beautyFilterStrength', 'boomerangQuality', 'classGroup'];

// Puts the body of a sign off right in place and returns what is wrong with it, in the route's own { field, message } shape.
// An empty list means every value that is left has the type the save expects; the validation rules still run after it.
function cleanSignOff(body) {
    const errors = [];
    const refuse = (field, message) => errors.push({ field, message });
    body.device = shortText(body.device);
    body.theme = shortText(body.theme);
    for (const mark of ['signOffMark', 'visitMark', 'visitBefore']) if (typeof body[mark] !== 'string' || !/^[0-9a-f]{32}$/.test(body[mark])) body[mark] = ''; // nextVisitor.js makes them
    if (!isRecord(body.userData)) body.userData = {};
    const userData = body.userData;

    if (!isGiven(userData.name)) userData.name = ''; // the name column takes no empty value
    if (!isText(userData.name)) refuse('name', 'Name must be text.');
    else if (userData.name.length > NAME_MAX) refuse('name', `Name must be ${NAME_MAX} characters or fewer.`);

    if (isGiven(userData.email) && (!isText(userData.email) || userData.email.length > EMAIL_MAX)) {
        refuse('email', 'Email format is invalid.');
    }

    if (isGiven(userData.pledge) && !isText(userData.pledge)) refuse('pledge', 'Pledge must be text.');
    else if (text(userData.pledge).length > PLEDGE_MAX) refuse('pledge', 'The pledge is too long.');

    const { pledgeTopic, pledgeTopics } = userData;
    const topicList = Array.isArray(pledgeTopics) ? pledgeTopics : [];
    if (topicList.length > LIST_MAX || topicList.some((topic) => isGiven(topic) && shortText(topic) === null) || text(pledgeTopic).length > PLEDGE_MAX) {
        refuse('pledgeTopic', 'The pledge topics could not be read.');
    }
    // no list of ids at all is fine (an older page sends the pledge text only); a list that cannot be read chooses nothing
    const ids = userData.pledgePresetIds;
    if (ids !== undefined && !(Array.isArray(ids) && ids.length <= LIST_MAX && ids.every(isShortId))) userData.pledgePresetIds = [];

    for (const key of ['photoId', 'processedPhotoId']) {
        if (isGiven(userData[key]) && (!isText(userData[key]) || userData[key].length > NAME_MAX)) userData[key] = null;
    }
    for (const key of DETAILS) {
        if (isGiven(userData[key])) userData[key] = shortText(userData[key]);
    }
    if (!isRecord(userData.answers)) userData.answers = {};
    for (const key of ['q2', 'q3']) userData[key] = answerText(userData[key], COPY_MAX);
    return errors;
}

// The body of the two photo routes: every value has the right type or is left out. The name, device and theme become a part of
// the file name, and Windows takes no file name longer than 255 characters, so they are cut
function cleanPhotoForm(body) {
    const from = isRecord(body) ? body : {};
    const { boomerangFrames: frames, boomerangFrameDelayMs: delay } = from;
    return {
        photo: text(from.photo),
        userName: text(from.userName).slice(0, 80),
        device: text(from.device).slice(0, 30),
        theme: text(from.theme).slice(0, 60),
        captureMode: text(from.captureMode),
        expectedFormat: text(from.expectedFormat),
        boomerangFrames: Array.isArray(frames) && frames.length >= 2 && frames.every(isText) ? frames : null,
        boomerangFrameDelayMs: Number.isFinite(delay) || isText(delay) ? delay : null
    };
}

const REPORT_TEXTS = ['type', 'item', 'location', 'contact', 'details', 'itemPhotoDataUrl', 'photoDataUrl', 'photo', 'itemPhotoName', 'photoName', 'activePageId', 'currentPage'];

// What is wrong with a lost and found report, or null
function lostFoundProblem(report, progress) {
    if (!isRecord(report)) return 'The report could not be read.';
    const wrong = REPORT_TEXTS.find((key) => isGiven(report[key]) && !isText(report[key]));
    if (wrong) return `The report could not be read: ${wrong} must be text.`;
    try {
        JSON.stringify(progress); // the save stores it as JSON, and a list nested thousands of levels deep cannot be written
    } catch {
        return 'The report could not be read: the form progress is not valid.';
    }
    return null;
}

module.exports = { cleanSignOff, cleanPhotoForm, lostFoundProblem, answerText, text, NAME_MAX, EMAIL_MAX, PLEDGE_MAX, ANSWER_MAX };
// <Jun Kai end>
