// Owner: Role 3, Jun Kai. Previous team: none marked.
// <Jun Kai start> a damaged file is copied before a new account is saved over it, and no text of it is ever passed on
const settingsFile = require('../../core/settingsFile').open('emailConfig.json');

const noAccount = () => ({
  provider: 'gmail',
  senderEmail: '',
  gmail: { user: '', pass: '' },
  outlook: { user: '', pass: '' },
  custom: { host: '', port: 587, secure: false, user: '', pass: '' }
});

// why the last read gave no saved account (a damaged file, or one that cannot be opened), or null
const emailConfigProblem = () => settingsFile.trouble();
// how the last read went: ok, missing, gone, damaged or unreadable
const emailConfigState = () => settingsFile.state();
// another text after each save, also one of the other server. The login is not read for it
const emailConfigMark = () => settingsFile.mark();

// The saved account with every part the pages expect, or an empty one. Without a provider when the file could not be
// read: which one it was is not known.
function getEmailConfig() {
  const saved = settingsFile.read();
  const empty = noAccount();
  if (!saved) return settingsFile.state() === 'missing' ? empty : { ...empty, provider: '' };
  const cfg = { ...empty, ...saved, provider: saved.provider || empty.provider };
  for (const part of ['gmail', 'outlook', 'custom']) cfg[part] = { ...empty[part], ...saved[part] };
  return cfg;
}

// Returns a function that puts the file from before this save back
const saveEmailConfig = (cfg) => settingsFile.save(cfg);
// <Jun Kai end>

function getSafeEmailConfig() {
  const cfg = getEmailConfig();
  const mask = (v) => (v ? '********' : '');

  return {
    provider: cfg.provider,
    senderEmail: cfg.senderEmail,
    gmail: { user: cfg.gmail?.user || '', pass: mask(cfg.gmail?.pass) },
    outlook: { user: cfg.outlook?.user || '', pass: mask(cfg.outlook?.pass) },
    custom: {
      host: cfg.custom?.host || '',
      port: cfg.custom?.port ?? 587,
      secure: !!cfg.custom?.secure,
      user: cfg.custom?.user || '',
      pass: mask(cfg.custom?.pass)
    }
  };
}

module.exports = { getEmailConfig, saveEmailConfig, getSafeEmailConfig, emailConfigProblem, emailConfigState, emailConfigMark };