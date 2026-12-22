// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Files that belong to one PC and never go into the repo: [pattern of the path, what it is].
// Used by the pull request check (check-pr.js, the files of one pull request) and by the contract checks
// (tests/contracts/run.js, every file that git tracks).
module.exports = [
  [/^uploads\/(?!.*\.gitkeep$)/, 'visitor photos'],
  [/\.log$/, 'log files'],
  [/^logs\//, 'log files'],
  [/^backend\/\.env$/, 'the real .env'],
  [/^backend\/\.env\.(?!example$)/, '.env variants'],
  [/^backend\/certs\//, 'certificates'],
  [/^backend\/cache\//, 'the analysis cache'],
  [/^backend\/data\//, 'runtime settings (edit backend/config/defaults/ instead)'],
  [/(^|\/)node_modules\//, 'node_modules'],
];
// <Jun Kai end>
