# Contributing

## Before your first push

```bash
npm ci                 # exact versions from package-lock.json
npm run hooks:install  # runs the checks below before every push (optional but recommended)
```

## Checks that CI runs

| Command | What it does |
|---|---|
| `npm run lint` | ESLint. Errors fail CI, warnings are listed in the job summary. |
| `npm run contracts` | Codebase contracts: every `/api/...` the pages call exists, every `onclick` names a real function, every element id a script uses exists, no function declared twice, `.env.example` matches the code, SQL table names exist, CDN scripts are pinned, no key or password is printed, and the route table matches `tests/contracts/routes.snapshot.txt`. |
| `npm run test:unit` | The unit tests in `tests/unit` (`node tests/run-unit.js`, which starts `node --test` and checks that every file ran). |
| `npm run check` | All three of the above. This is what the pre-push hook runs. |
| `npm run smoke` | Boots both servers against your local MySQL, hits the public endpoints and the admin login, stops them. Needs MySQL running. |
| `npm run smoke:full` | Same plus one feedback submission. Only run this where `backend/config/emailConfig.json` has no real credentials, or a real email will be sent. |
| `node tests/smoke.js --archive` | What CI runs: `smoke:full` plus the Visitor Data Archive step, which seeds its own records, archives and deletes them and checks the zip. Only against a throwaway database, with blank email settings. |
| `npm run routes:update` | Rewrites the route snapshot after you add, rename or remove a route. Commit it in the same change. |

CI also boots the servers on Ubuntu and Windows with a fresh MySQL 8.4, scans new commits for secrets, and checks the
pull request title and files.

### How the CI run is put together

One run of `.github/workflows/ci.yml` has these jobs. The job `changes` looks which areas a change touches, and the jobs
below it use that answer.

```
starts at once                         starts when "changes" is done (about 15 s)
  pr-rules                               smoke (Linux, Windows)
  secret-scan                            installer-checks    only when the installer is touched
  static (ESLint, contracts)             package (3 parts)   only when the installer is touched
  unit (2 parts, Linux)                  put-back (3 parts)  only when the installer is touched
  unit-windows (4 parts)                 power-cut (6 parts) only when the installer is touched
  dependency-audit                       app-scan            only when the servers are touched
  code-scan (CodeQL, 2 languages)
        |                                      |
        +---> ci-summary: the only check a merge needs (all jobs above but the two scans)
        +---> scan-summary: code-scan and app-scan
```

The unit tests always run on both systems. The job `changes` compares the changed files with two lists, and that decides about the
jobs that cost most:

| Run | Smoke test on Windows, page scan (list `backend`) | Installer jobs (list `install`) |
| --- | --- | --- |
| pull request | when a changed file is in the list | when a changed file is in the list |
| by hand on a branch | always | when a changed file is in the list, or always with the scope "everything" |
| push to main, by hand on main or on a tag | always | always |

- A file outside the areas that the line `unknown` names counts for both lists. So a new kind of file runs everything until
  somebody has looked what it can reach.
- The list `install` holds the programs that an install runs and the files they load, but not the two servers and their pages (see "What stays open").
  A unit test follows each `require` with a written path and names a file that is missing. It does not see a path that is put together, a file
  that is only read, or a program that is started. Such a file has to be added to the list by hand.
- All jobs on a branch: `gh workflow run ci.yml --ref <branch> -f scope=everything`, or the choice on the page of GitHub. The list of the
  runs shows the scope of each run by hand. A branch without any change against main runs everything too.
- GitHub never counts a run by hand for a merge, green or red. The merge asks for the `ci-summary` of the pull request, so read the result of a run by
  hand yourself.

Until December 2026 a run by hand on a branch did everything and took about 10 minutes. The installer jobs are 58 of the about 75 runner minutes
of a whole run, and 109 of 150 such runs in 26 hours had no changed file in the list `install`. Such a run now leaves these jobs out.

What stays open: all of `backend/` and `frontend/` is packed into the offline package, and only a few of these files stand in the list. When one of
the others breaks an install, neither the run by hand nor the pull request shows it. The push to main tries a whole install, after the merge.
A red run of main makes no release. Choose "everything" for a change that could do that, for example at the start of the
servers, the sign in or the pages that `tests/install/kiosk-check.js` asks for.

No run counts as the proof for another one, not even for the same files. Only 19 of those 150 runs had the files that main got in the
end, so it would save little. And in one week six jobs turned red on files that had been green before. One of them showed
a real fault, a certificate that no program could read.

Until December 2026 the smoke test, the page scan and the package waited for `static` (ESLint, contracts and unit
tests, about 2 minutes), although they use nothing of it. The waiting saved runner time when `static` failed, and that
happened in 2 of the last 300 runs. Now they start side by side, and the unit tests run in parts at the same time.

| Kind of change | Required check before | Now |
| --- | --- | --- |
| pages only | about 3 min (worked out) | 1 min 19 s |
| servers | 3 min 29 s | 2 min 8 s |
| the installer | 12 min 43 s | 8 min 11 s, and see "Changes of the installer" below |

The numbers before are the middle values of green pull request runs from 23 to 25 December 2026: 42 runs that touched the
servers without the package, and 8 with it. None of those runs changed only pages, so that number is worked out from the times of the
jobs such a change would have waited for. The numbers now are the middle values of eight
trial runs of one commit: three for the pages, three for the servers and two for the installer. That is a small sample.
The price is runner time: a change of the servers now uses about 2 and a half minutes more of it (13 instead of 11), because the
unit tests also run on Windows. Runner time is free for a public repository.

Changes of the installer: with the tests for power cuts and failed updates, a change of the installer needed three long jobs, and the way
to a finished `ci-summary` took 9 min 37 s without the waiting for runners (the middle value of 18 runs of 26 December 2026,
the slowest 11 min 48 s). Now `package` and `put-back` run in three parts each and `power-cut` in six, and it takes
about 7 minutes (4 runs: 6 min 34 s and 6 min 44 s with an earlier state of the parts, 7 min 11 s and 8 min 45 s with this
one, so a small sample). More parts would not help much: a part needs about
3 and a half minutes to build the package and to install the kiosk it works on, and its own checks take 1 and a half to
2 and a half. The price is about 15 minutes more on Windows runners for each run (61 to 64 instead of 48).

How a job that did not run is kept from looking green:

- GitHub counts a skipped job as passed. So `.github/scripts/ci-summary.js` works out, from the kind of run and the
  areas the job `changes` found, whether each job had to run. A job that had to run and was skipped, cancelled or is missing
  turns the check red. A skip that is fine is shown with its reason. A job without a rule in that file is red too.
- The unit tests are dealt out to the parts by Node itself, so a new test file needs no list. `tests/run-unit.js` looks
  for the files a second time, fails when a file ran no test or only skipped its tests, and passes on the names of the files that ran.
  `ci-summary` checks that the parts together are every file on each system, and shows the numbers. A test file that hangs
  is ended after 5 minutes and named, and a part where many files hang is stopped after 8. On your own PC a file that skipped all its tests is only named, because the test of
  the asset scanner needs Python and skips itself without it.
- The three long install tests are shared the same way. `tests/install/parts.ps1` counts their sections in every part, and
  `ci-summary` checks that the parts together did all of them, so a part that is red, was cancelled or did nothing shows.
- Now and then the download of the code stands still for minutes (11 of about 6,400 from 23 to 26 December 2026, and three
  runs turned red because of it). In the jobs that load all files, two settings of the checkout step make git give up such a
  download after 30 seconds, and the step tries it again. A job with a sparse checkout must not have these settings, because
  the step that loads its files is not repeated. A unit test looks at both.
- On Windows git sometimes freezes altogether, and those two settings cannot end that (three jobs of 28 December 2026 stood
  still for 15 to 38 minutes). So every checkout on Windows, in `ci.yml`, `capacity.yml` and `release.yml`, has a limit of
  3 minutes and one second try. A good checkout took less than 40 seconds (412 of them from 26 to 28 December 2026). The second
  try clears away what the first one left and loads everything again, and when it fails too, the job is red. A job that needed
  it stays green and shows the error "has timed out after 3 minutes" on the page of the run. A unit test checks that both
  tries are there and load the same files. A new job on Windows needs both.
- Now and then the page scanner stops without a report (4 of about 1,900 scans from 23 to 26 December 2026). `.github/scripts/scan-pages.js` then
  prints the end of the scanner's own log and scans that one page once more. The table says "second try". A scan that gave
  an answer, good or bad, is never done again, and neither is one of a page that did not open. A page without an answer after
  two tries is red.
- `.github/scripts/scan-report.js` only calls a scan done when its result is complete: for the page scan one new report
  for each of the five pages, for CodeQL one result file with rules in it, for `npm audit` and ESLint an answer that says
  how much was looked at. "Completed, nothing found", "completed with findings" and "not complete" are three answers.
- `tests/unit/ciWorkflow.test.js` compares the conditions in `ci.yml` with the rules in `ci-summary.js`. It also knows
  the exact command of each check, the few steps that may have a condition and the two lists of paths, so a change that
  switches one of these off fails a unit test. For everything else it keeps a fingerprint of each job of `ci.yml`,
  `release.yml` and `maintenance.yml`. After a change on purpose the test shows the new fingerprint: look whether the job
  still does its whole work, then write it down there. New versions of the actions do not need that,
  except for the two that are pinned to a commit (dorny/paths-filter and ankane/setup-mysql).

`code-scan` and `app-scan` do not stop a merge. `ci-summary` says so and shows how far they are. When one of them
fails, the run is red, and a red run of main makes no release.

A new job needs three things: its place in `needs` of `ci-summary` (or `scan-summary`), a line in `JOBS` of
`ci-summary.js` that says when it runs, and the new fingerprints in `tests/unit/ciWorkflow.test.js`. The unit tests fail
until all are there.

To run one part of the unit tests as CI does: `npm run test:unit -- --part 1/2`.

A whole run on your own PC takes four test files at the same time, or half of the cores when that is more. To choose the
number yourself, set `TEST_FILES` first: `$env:TEST_FILES = 2` in PowerShell, or `TEST_FILES=2 npm run test:unit` in Git
Bash. `npm run check` uses it too.

## Branches, commits, pull requests

- Branch from `main`: `type/short-description`, e.g. `feat/archive-export`, `fix/tree-refresh`.
- One feature folder per pull request where possible. Big mechanical changes get the `big-change` label.
- PR title is a Conventional Commit and becomes the commit on `main` (squash merge):
  `type(scope): description`. Types: feat, fix, docs, chore, refactor, test, ci, build, perf, style.
  Scopes are the feature folders plus core, ci, docs, deps, db, tests, scripts, legacy, admin.
- Never commit: visitor photos, logs, `backend/.env`, certificates, the analysis cache, `node_modules`.
  The `.gitignore` blocks new ones and CI refuses them.
- If you change a route, update `tests/contracts/routes.snapshot.txt` (`npm run routes:update`) and cover the route in
  `tests/smoke.js` in the same PR.
- Fill in the pull request template. The reviewer checks the Test Specification line against the FYP test spec.

## Changing the database

`database/schema.sql` is frozen (fresh installs only). Every change is a migration:

```bash
npm run db:new -- add_hardware_samples    # creates database/migrations/001_add_hardware_samples.sql
npm run db:migrate                         # applies pending migrations to your local database
npm run db:snapshot                        # regenerates database/schema.snapshot.sql (needs MYSQL_ROOT_PASSWORD)
```

Commit the migration and the snapshot together. After `git pull`, run `npm run db:migrate`.
Details and rules: `database/migrations/README.md`.

## Who owns what

See the Team modules table in `README.md` and `CODEOWNERS`. Edit shared files additively and tell the owner.
