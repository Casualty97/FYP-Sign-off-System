// Owner: Role 3, Jun Kai.
// One of the contract checks (run.js): every route of the admin page asks for a sign-in before anything else runs. The
// files are found through the two servers, so a new file with admin routes is checked without being added to a list.
// tests/unit/signInCheck.test.js shows that the check fails for each kind of hole.
// <Jun Kai start>
const path = require('path');

const SERVERS = ['backend/server.js', 'backend/kioskServer.js'];
// /api/admin/... and the admin part of another feature, such as /api/pledgeboard/admin/topics
const ADMIN = /^\/api\/([^/]+\/)?admin(\/|$)/;
const GUARDS = ['auth.requireAuth', 'auth.requireAdmin'];
// a guard that one file has of its own; it looks at the sign-in and the role before its own rule
const OWN_GUARDS = { 'backend/features/archive/exportRoutes.js': ['requireDataExportUnlocked'] };
// open on purpose, each with its reason
const OPEN = new Map([
  ['POST /api/admin/login', 'the sign-in itself'],
  ['POST /api/admin/logout-audit', 'has to work after the session ended, to end "keep me signed in" on that browser'],
  ['GET /api/admin/remember', 'tells the sign-in page whether this browser is still signed in, and nothing else without a session'],
  ['GET /api/admin/recovery-view', 'has its own check: only on the kiosk PC, with a link that ends after a few minutes'],
  ['POST /api/admin/password-reset/request', 'for an admin who cannot sign in'],
  ['POST /api/admin/password-reset/verify-code', 'for an admin who cannot sign in'],
  ['POST /api/admin/password-reset/check-link', 'for an admin who cannot sign in'],
  ['POST /api/admin/password-reset/complete', 'for an admin who cannot sign in'],
]);
// put in front of admin routes without answering a request themselves
const IN_FRONT = [/^rememberRestore$/, /^require\('\.\.\/serverControl\/policyChanges'\)\.middleware$/];
const inFront = (what) => IN_FRONT.some((known) => known.test(what));

const lineOf = (text, at) => text.slice(0, at).split('\n').length;
// only comments that start a line are taken out, so an address with /* in it can never hide the code after it
const withoutComments = (text) => text.replace(/^[ \t]*\/\*[^]*?\*\//gm, (comment) => comment.replace(/[^\n]/g, ''))
  .split('\n').map((line) => (/^\s*\/\//.test(line) ? '' : line)).join('\n');
const fileOf = (from, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)).replace(/(\.js)?$/, '.js');

// what is mounted, as far as its first line goes: a handler written there goes on after it and is never one of the known names
const firstLine = (rest) => rest.replace(/\);.*$/, '');

// read(file) gives the text of a file, files are the scripts of the backend. Returns the problems; .note says what was checked.
module.exports = function signInCheck({ read, files }) {
  const problems = [];
  const mounts = new Map(); // router file -> the addresses it is mounted at
  for (const server of SERVERS) {
    const text = withoutComments(read(server));
    const routers = {};
    for (const m of text.matchAll(/const\s+(\w+)\s*=\s*require\((['"])(\.[^'"]+)\2\)/g)) routers[m[1]] = fileOf(server, m[3]);
    for (const m of text.matchAll(/const\s*\{([^}]*)\}\s*=\s*require\((['"])(\.[^'"]+)\2\)/g)) {
      const name = /\brouter\b(?:\s*:\s*(\w+))?/.exec(m[1]);
      if (name) routers[name[1] || 'router'] = fileOf(server, m[3]);
    }
    for (const m of text.matchAll(/\bapp\.use\(\s*(['"`])(\/[^'"`]*)\1\s*,\s*(.*)/g)) {
      const what = firstLine(m[3]);
      const inline = /^require\((['"])(\.[^'"]+)\1\)$/.exec(what);
      const file = inline ? fileOf(server, inline[2]) : routers[what];
      if (file && files.includes(file) && /\bRouter\(/.test(read(file))) mounts.set(file, (mounts.get(file) || new Set()).add(m[2]));
      else if (ADMIN.test(m[2]) && !inFront(what)) problems.push(`${server}:${lineOf(text, m.index)} app.use('${m[2]}', ${what}) cannot be read by this check: mount one router file there, as the other lines do`);
    }
  }

  const checked = new Set(), open = new Set(), withAdmin = new Set();
  const look = (file, text, at, method, address, guard) => {
    const name = `${method.toUpperCase()} ${address}`;
    if (!ADMIN.test(address)) return;
    withAdmin.add(file);
    const guarded = [...GUARDS, ...(OWN_GUARDS[file] || [])].includes(guard);
    if (OPEN.has(name)) {
      open.add(name);
      if (guarded) problems.push(`${file}:${lineOf(text, at)} ${name} has a sign-in check now: take it off the open list in tests/contracts/signInCheck.js`);
      return;
    }
    checked.add(name);
    if (!guarded) problems.push(`${file}:${lineOf(text, at)} ${name} answers without a sign-in: put auth.requireAuth (any admin role) or auth.requireAdmin (system admin) right after the path`);
  };

  for (const file of files) {
    const text = withoutComments(read(file));
    // routes written on the server itself
    for (const m of text.matchAll(/\bapp\.(get|post|put|delete|patch|all|use)\(\s*(\[[^\]]*\]|(['"`])[^'"`]*\3)(?:\s*,\s*([\w.]+))?/g)) {
      const addresses = [...m[2].matchAll(/(['"`])([^'"`]+)\1/g)].map((x) => x[2]);
      if (m[1] === 'use') { if (m[2].startsWith('[') && addresses.some((a) => ADMIN.test(a))) problems.push(`${file}:${lineOf(text, m.index)} app.use with a list of addresses cannot be read by this check`); continue; }
      for (const address of addresses) look(file, text, m.index, m[1], address, m[4]);
    }

    const routers = [...text.matchAll(/(?:(\w+)\s*=\s*)?(?:express\.)?\bRouter\(/g)];
    if (!routers.length) continue;
    if (!mounts.has(file)) { problems.push(`${file}: it makes a router, but neither server mounts it in a line this check can read, so its routes cannot be checked`); continue; }
    if (routers.length > 1 || routers[0][1] !== 'router') problems.push(`${file}: this check reads one router per file, with the name router`);
    const routes = [...text.matchAll(/\brouter\.(get|post|put|delete|patch|all)\(\s*(['"`])([^'"`]+)\2\s*,\s*([\w.]*)/g)];
    const written = [...text.matchAll(/\brouter\.(get|post|put|delete|patch|all|route)\(/g)].length;
    if (!written || written !== routes.length) problems.push(`${file}: ${written} routes but ${routes.length} could be read by this check (a route written in a new shape)`);
    for (const prefix of mounts.get(file)) {
      for (const m of routes) look(file, text, m.index, m[1], (prefix + (m[3] === '/' ? '' : m[3])).replace(/\/+/g, '/'), m[4]);
      for (const m of text.matchAll(/\brouter\.use\(\s*(['"`])([^'"`]+)\1\s*,\s*(.*)/g)) {
        if (ADMIN.test(prefix + m[2]) && !inFront(firstLine(m[3]))) problems.push(`${file}:${lineOf(text, m.index)} router.use('${m[2]}', ...) can answer without a sign-in: write it as a route`);
      }
    }
  }
  for (const name of OPEN.keys()) if (!open.has(name)) problems.push(`${name} is on the open list in tests/contracts/signInCheck.js but is not a route any more`);
  problems.note = `${checked.size} admin routes in ${withAdmin.size} files ask for a sign-in first, ${open.size} are open on purpose`;
  return problems;
};
// <Jun Kai end>
