// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Two admins with the Mail Account page open: a save that started from an older state of the account is not taken, like on
// Operating Hours (docs/features/email.md). The account is one login, so it is never put together from the values of two people.
// The page only gets the account with its password masked, also here
const { createHash } = require('crypto');
const configStore = require('./configStore');

const PARTS = ['provider', 'senderEmail', 'gmail.user', 'gmail.pass', 'outlook.user', 'outlook.pass', 'custom.host', 'custom.port', 'custom.secure', 'custom.user', 'custom.pass'];
const MASK = '********';
const at = (cfg, name) => String(name.split('.').reduce((value, key) => value?.[key], cfg) ?? '');
// Tells a new password from the old one, which the masked values cannot: another text after each save. It is made from the file's number,
// size and times, never from what is in it
const signNow = () => createHash('sha256').update(String(configStore.emailConfigMark())).digest('hex');

let last = null; // the newest save of this server: { sign, who, at }
const noteSave = (who) => { last = { sign: signNow(), who, at: new Date().toISOString() }; };

// What the page is given, and sends back as seen. by: who saved the account last, null when that is not known
function forPage() {
    const sign = signNow(); // before the read, so a save in between counts as newer
    return { config: configStore.getSafeEmailConfig(), sign, by: last && last.sign === sign ? { who: last.who, at: last.at } : null };
}

// Is the account another one now than the page had. Another password only counts when this page has a new one too, else the one that
// was saved stays
function isOlder(seen, typed) {
    const now = forPage();
    return PARTS.some((name) => at(seen.config, name) !== at(now.config, name)) || (typed && seen.sign !== now.sign);
}
const typedPassword = (body) => ['gmail', 'outlook', 'custom'].some((name) => name === String(body.provider).toLowerCase() && body[name]?.pass && body[name].pass !== MASK);

const OLD_PAGE = 'This page is older than the last update of the kiosk, so nothing was changed. Load it again (F5), then make the change once more.';
const CHANGED = 'Not saved: the mail account was changed after this page had read it.';
const senderNow = () => { const { config } = forPage(); return config.senderEmail || config[config.provider]?.user || ''; };
// answers 409 and gives true when the save is not taken
function refused(res, body) {
    const known = body.seen && typeof body.seen === 'object';
    if (known && !isOlder(body.seen, typedPassword(body))) return false;
    res.status(409).json(known ? { success: false, changed: true, error: CHANGED } : { success: false, error: OLD_PAGE });
    return true;
}
module.exports = { forPage, noteSave, isOlder, senderNow, refused, CHANGED };
// <Jun Kai end>
