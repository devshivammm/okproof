# Reviewing a pull request and keeping criteria in sync

Part of the okproof reference; the [README](../README.md) has the short version and the full list of pages.

## Reviewing a pull request

okproof judges a pull request against the proof files in the pull request, so a change that removes a
criterion, rewords it to be easier, lowers its evidence level, adds `pre`, drops `{verify}`, or moves a
positional id would be judged against the weakened file. Three commands close that gap and give a reviewer
something to read. None of them runs your tests.

- **`okproof criteria-diff --base origin/main`** lists what the pull request did to each criterion and which
  changes weaken the proof. It exits 1 on a weakening change, `--json` for scripts.
- **`okproof gate --base origin/main`** adds the same check to the gate. A weakened criterion fails the gate
  even when every remaining test passes. `--allow-criteria-change` is for a reviewer who has read the change.
  The comparison is against the merge base (or the base ref itself in a shallow clone).
- **`okproof review --results <file|glob>... --base origin/main`** prints one table: each criterion, what
  changed in it, its result and evidence level, the tests that claim it (file and line, and whether that test
  file changed in this pull request) and any weak or quarantined tests. `--json` is available.
  A known checkout path is shown relative to the repository. A source line is shown for a unique best
  title match among the criterion's source claims, restricted to the reported file when it resolves to
  a known checkout path. If the report omits the file, the title match may infer a source file and line.
  With a base, test file change status is unavailable when a tracked file cannot be identified
  (the test's `changed` field is omitted in JSON).
  The JavaScript API's `buildReview({ cwd, ... })` resolves relative proof directories, results and test globs
  from `cwd` without changing the caller's working directory.

- **`okproof matrix --results <file|glob>... [--dir d]...`** answers a repository-wide question: which criteria, across every issue
  and every proof folder, have no linked passing test right now? It prints a summary line, then each issue with its unmet
  criteria first and the met ones after. Exit 1 when any criterion is not met, so a criterion nobody tests cannot slip by;
  `--report-only` always exits 0 (for dashboards), `--json` prints one document, `--html <file>` writes a static page.

`review` and `matrix` use source lint; `explain --results` needs explicit `--lint` to use it.
`review` needs a Git checkout. For `review` and `explain`, exit 0 means diagnosis completed, not proof passed.

In the Action this is on by default: `criteria-guard` fails the gate on a weakening change, and a reviewer
approves one by adding the **`okproof-criteria-change`** label to the pull request. The label is read from the
event, so the workflow must also run when labels change: `on: pull_request: types: [opened, synchronize, reopened, labeled, unlabeled]`
(`okproof init --workflow` writes that). If `base-ref` is set but the base branch cannot be fetched, the gate fails instead of skipping the guard; `reviewer-table` writes the table
to the job summary. Both need the base branch (`base-ref`). More for reviewers: [docs/reviewing-prs.md](reviewing-prs.md).

The same diff also shows what a pull request did to the **tests**. **`okproof tamper-check --base origin/main`** (and
`gate --base`, which runs it too) fails on changes that can make a criterion pass without proving it: a test deleted
(one whose title is declared nowhere else, so moving a test to another file is fine, but renaming its title is reported as a removal), `.skip`, `xit`, `@Disabled`, `@pytest.mark.skip`
and similar added, `.only` or `fit` added (the rest of the run is skipped), a snapshot file rewritten, or a
`process.exit(0)` / `sys.exit(0)` added. Fewer assertions than before is a warning, never a failure. A reviewer allows a
deliberate change with the **`okproof-test-change`** label (the Action's `tamper-guard`, on by default) or
`--allow-test-change`. This reads the diff: it knows test titles in JavaScript, TypeScript, Python and Go, and the
skip, only, snapshot and exit checks work on any language's test files; it is a heuristic that says "look here", not a
proof, and a reviewer decides. A marker inside a string or a trailing comment is data and is ignored (a test of a tool
like this one is full of them); it reads one line at a time, so a template literal that was opened on an earlier line is
not known to be open. `--skip-tamper-check` and `--skip-criteria-check` turn either comparison off for `gate --base`.

An issue that keeps its cases in a table (ID, case, expected) works too:
`okproof sync --issue 142 --table "Test cases" --id-col ID --text-col Expected` makes each row a criterion whose stable
id is the case id, so a test tagged `[okproof:142.s1]` keeps pointing at case S1 whatever happens to the row order.

A spec file works the same way: `okproof sync --issue 142 --from ears --body-file requirements.md` (formats `ears`, `openspec`, `speckit`, `spec`) turns its acceptance criteria, scenarios or requirements into criteria with ids taken from the spec's structure, and `--check` fails when the spec changes. See [docs/spec-adapters.md](spec-adapters.md) for each format and what it does not read.

## Keep criteria in sync with the issue

The GitHub issue is the source of truth. Instead of copying its checkboxes by hand:

```sh
npx okproof sync --issue 142            # needs GITHUB_REPOSITORY (or --repo owner/name) and GITHUB_TOKEN/GH_TOKEN
npx okproof sync --issue 142 --body-file issue.md [--title "Workspace theme settings"]   # offline
npx okproof sync --issue 142 --check    # CI: change nothing, exit 1 on drift
```

This writes `.okproof/142.md` (or the `[dir]` you pass; it must be inside the current directory). Rules:

- `- [ ]`, `- [x]` and `* [ ]` lines count; checkboxes inside fenced code blocks do not.
- If the issue has a heading named "Acceptance criteria" (any level), only the checkboxes under it count, up to the next heading of the same or higher level. Otherwise all checkboxes count.
- On an existing file, criteria already there keep their order and ids, new ones are appended, deleted ones are removed. Reordering in the issue alone is not drift.
- Ids are positional (`142.<n>`), so removing a middle criterion renumbers the later ones. okproof prints a warning listing `[okproof:142.3] -> [okproof:142.2]` so you can re-tag those tests.
- The file is rewritten from the issue, so hand-added notes in it are lost. An edited checkbox counts as one removed and one added.
- With `--body-file` the title comes from `--title`, else the first heading that is not "Acceptance criteria", else the file's current title.
- `--check` fails with "proof file is out of date with issue #n; run okproof sync", and says why: the issue changed since the last sync, the proof file was edited locally, both, or (for a file written before this existed) that it cannot tell.
- **Provenance.** `sync` writes one comment line under the heading, `<!-- okproof:issue updated_at=... sha256=... proof_sha256=... -->`. `sha256` is a digest of the issue's title and criteria at the sync, `proof_sha256` a digest of the proof file itself, and `updated_at` is the issue's timestamp for people to read. `--check` compares the recorded digests with the issue and the file, so it can tell "the issue changed" from "someone edited the proof file". `updated_at` is never compared (labels and comments change it). Files without the line behave as before; the next `sync` adds it, keeping any notes in a file that is already in step.
- A `--results` gate rebuilds its ledger from this job's tests, so it cannot see that a positional id was re-pointed since the tests were tagged. Where a committed ledger exists, the gate fails it as STALE (naming the edited ids). Stable ids avoid the problem.

`okproof sync --issue 142 --push` (opt-in) first appends criteria that only the
proof file has to the issue body (append only; needs `issues: write`), then syncs.

Tags may carry a text hash, `[okproof:142.3#a1b2c3d4]` (`okproof tag-hash 142.3` prints
it). New tags use 8 hex digits; older tags with 4 hex digits remain compatible.
If the criterion text is edited later, the gate and `okproof lint` report
"criterion text changed since this test was tagged". Tags without a hash work as before.

In the Action, `sync: check` (the default) does this on every run. It uses the `issue` input, or else the issues the PR body closes ("Closes #N", "Fixes #N", "Resolves #N" in the same repo, ignoring code blocks and HTML comments) that already have a proof file in `dir`. `sync: write` only rewrites the files in the workspace; committing them is up to your workflow. `sync: off` skips it.
