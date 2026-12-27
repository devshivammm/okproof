# Changed code that no test ran

The gate evaluates criterion evidence. `okproof coverage-diff` reports changed executable lines without recorded execution in the supplied LCOV report. It does not establish semantic correctness.

```sh
npx c8 --reporter=lcov npm test              # or: jest --coverage, vitest --coverage, coverage lcov, ...
npx okproof coverage-diff --base origin/main --lcov coverage/lcov.info
```

```text
okproof coverage-diff: 1 of 2 changed executable lines ran (50.0%, minimum 100%).
  src/playlist.js: not run: 3
Changed code that no test ran is not proven by any criterion. Add a tagged test that exercises it, or remove the change.
```

- **Input.** An LCOV report. c8 and istanbul (`--reporter=lcov`), Jest and Vitest (`--coverage`), coverage.py
  (`coverage lcov`) and Go (`gcov2lcov`) all write one. Absolute paths in it are made relative to the repository.
- **What counts.** Lines added or changed between the merge base of `--base` and HEAD, in source files (not tests,
  docs or lock files; the same rule the differential check uses). A changed line the report does not list is not
  executable (a comment, a blank line, a type) and is ignored. A changed source file the report does not list at all was
  never loaded by the tests, and all of its changed lines count as not run.
- **Exit code.** 0 when at least `--min` percent (default 100) of the changed executable lines ran, 1 when fewer did,
  2 for a usage or read error. `--report-only` exits 0 even if a coverage threshold is missed. `--json` prints
  `{ schema, schemaVersion, ok, percent, min, changed, covered, files: [{ file, lines, changed, notLoaded }] }`.
- **For the strongest reading,** collect the coverage from the criterion-tagged tests only (for example
  `vitest --coverage -t "okproof:"`). Then "ran" means "ran under a criterion-tagged test".

Line coverage says a line ran, not that a test checked what it did; [weak-tests.md](weak-tests.md) and the
[revert check](differential-and-revert.md) cover that part.

## Report or require changed branch coverage

A test can execute the line of a conditional without exercising all its outcomes. Use an LCOV export with branch records to see which reported outcomes on changed lines were taken:

```sh
npx okproof coverage-diff --base origin/main --lcov coverage/lcov.info --branches
npx okproof coverage-diff --base origin/main --lcov coverage/lcov.info --min-branches 100
```

`--branches` reports outcomes without enforcing a branch threshold. `--min-branches` also reports them and requires the stated percentage (0–100) in addition to the existing line minimum. A recorded outcome with zero hits or a `-` count was not taken. The changed line is the statement line reported by LCOV. Outcomes on unchanged lines and outcomes explicitly marked unreachable by LCOV don't count. Repeated LCOV records count an outcome once only when its block layout agrees. Conflicting layouts for the same block across repeated records are reported as incompatible, rather than merged by positional IDs that different compiler expansions can reuse. Conflicting flags for one outcome within a single record are invalid. Branch totals describe only what the instrumenter reported, not the branches it omitted or whether a test asserted the right behavior.

Missing, malformed, or incompatible branch records for changed files are listed explicitly. Every source record for a changed file must supply branch data: a valid repeated record cannot replace a line-only or unfinished record. If some changed files have usable data, their counts are marked partial; a branch minimum still fails. An explicit `BRF:0` is usable data, unlike a line-only record. If no source lines changed, or every changed file supplied usable branch data but no outcome was reported on a changed line, the branch check is not applicable, rather than 100% covered. A coverage threshold never changes an acceptance verdict.

With `--json`, either branch option adds a separate `branches` object. Its `status` is `available`, `partial`, `unavailable` or `not-applicable`. The fields `changed` and `covered` count branch outcomes, `percent` is `null` if no outcomes were counted, and `min` and `ok` are `null` for advisory reporting. `unavailable` lists files with missing, invalid, or incompatible branch records and `files` lists the missed outcomes by line, block and branch. With a branch minimum, the top-level `ok` requires both line and branch checks; `--report-only` leaves these verdicts intact but exits 0 after a successful read. JSON and behavior without either branch option are unchanged.

## Plan tests before running them

`okproof test-plan --base origin/main --links links.json --json` suggests tagged tests. Links: `{"schemaVersion":1,"links":[{"path":"src/a.ts","criteria":["1.1"]},{"path":"src/shared.ts","shared":true}]}`. Exact tracked paths, manifest identical to base. Map ignored inputs or run full suite. Uncertain links/inventory, shared/structural changes, missing tests: full suite. Advisory; no execution, inferred dependencies, evidence or gate changes.
