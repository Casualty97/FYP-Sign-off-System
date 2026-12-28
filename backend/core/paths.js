// Owner: shared (lead: Role 3, Jun Kai). Previous team: none marked.
// Absolute paths used by the backend. Everything that touches the filesystem goes through here,
// so files can move between folders without breaking paths.
const path = require('path');

const fs = require('fs');
const { waitForSave, writeJsonAtomic, sumOf } = require('./jsonFile'); // <Jun Kai/>

const ROOT = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(ROOT, 'backend');
const DATA = path.join(BACKEND, 'data'); // runtime copies the admin page rewrites; not in git
const DEFAULTS = path.join(BACKEND, 'config', 'defaults'); // committed starting values

// <Jun Kai start>
// The files that every kiosk only gets when their page is opened for the first time
const MADE_LATER = ['dashboard-layout.json', 'tablet-names.json'];
// The files that both servers make as soon as they start, and that no install step makes
const MADE_AT_START = ['parametersConfig.json', 'form-ui.json', 'pledge-topics.json'];
// Said when a default took the place of a settings file on a kiosk that ran before: it was deleted, or an update brought a
// new one. A kiosk is new until one of the files above was there an hour before this server started
function ranBefore() {
  const started = Date.now() - process.uptime() * 1000;
  return MADE_AT_START.some((other) => {
    try { return fs.statSync(path.join(DATA, other)).birthtimeMs < started - 60 * 60 * 1000; } catch { return false; }
  });
}
function tellCopied(name) {
  if (MADE_LATER.includes(name) || !ranBefore()) return;
  console.warn(`⚠️ ${name} was not in the data folder of the kiosk, so the built in one was copied there. When the kiosk had this file before, its settings are lost: check them on the admin page and save them again, or put the file back from a backup.`);
}
// The files with a time after which something is deleted or put away. A note beside such a copy keeps when it was made and
// whether the kiosk ran before, so nothing goes by a built in time that nobody chose (settingsFile.js)
const NOTED = ['parametersConfig.json'];
function noteCopy(target, seed) {
  try { writeJsonAtomic(`${target}.copied`, { at: Date.now(), sum: sumOf(fs.readFileSync(seed)), ranBefore: ranBefore() }); } catch { /* no note: the log says it */ }
}
// <Jun Kai end>

/**
 * Path of a runtime JSON file in backend/data/. On first use the committed default from
 * backend/config/defaults/ is copied there, so a fresh clone starts with sane settings and
 * later edits made in the admin page never show up as git changes. A file that is only being swapped
 * by a save is waited for, so the default never takes the place of saved settings.
 */
function dataFile(name) {
  const target = path.join(DATA, name);
  if (!fs.existsSync(target) && !waitForSave(target)) { // <Jun Kai/>
    fs.mkdirSync(DATA, { recursive: true });
    const seed = path.join(DEFAULTS, name);
    if (fs.existsSync(seed)) {
      if (NOTED.includes(name)) noteCopy(target, seed); // <Jun Kai/> before the copy, so the other server never reads one without its note
      // Both servers start at once and may seed the same file: the first copy wins, the other
      // sees EEXIST (or a transient EBUSY on Windows) and simply uses the file.
      for (let attempt = 0; attempt < 10; attempt++) {
        try { fs.copyFileSync(seed, target, fs.constants.COPYFILE_EXCL); tellCopied(name); break; }
        catch (error) {
          if (fs.existsSync(target) && error.code !== 'EBUSY') break;
          if (attempt === 9) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    }
  }
  return target;
}

module.exports = {
  ROOT,
  BACKEND,
  FRONTEND: path.join(ROOT, 'frontend'),
  ASSETS: path.join(ROOT, 'assets'),
  UPLOADS: path.join(ROOT, 'uploads'),
  DATABASE: path.join(ROOT, 'database'),
  CONFIG: path.join(BACKEND, 'config'),
  DEFAULTS,
  DATA,
  CACHE: path.join(BACKEND, 'cache'),
  CERTS: path.join(BACKEND, 'certs'),
  ENV_FILE: path.join(BACKEND, '.env'),
  dataFile,
};
