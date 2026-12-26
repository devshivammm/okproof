# Differential proof and revert check

Compare tagged tests on base and head, or revert changes to check whether tests detect the work being removed.

[Reference index](README.md).

## Differential proof (zero tokens)

A test that passes before the change and after it proves nothing about the
change. It would have been green with or without the work. okproof can check
this without a model, just by running your tests twice:

```sh
okproof diff --base origin/main --test "npm test" --results junit.xml
```

`okproof diff` finds the merge base of `--base` (default `origin/main`) and
HEAD, and creates a temporary git worktree at each. Into both it copies the
current `.okproof/` folder and the test files that differ from the base, so the
tests are the PR's tests and the code is the base's code. It then runs your
`--test` command in each (through the shell, with `OKPROOF_SIDE=base` or
`OKPROOF_SIDE=head` in the environment), reads `--results` (JUnit XML, or CTRF
with `--format ctrf`) from each, and compares them per criterion:

| Status | Meaning |
| --- | --- |
| `proven-by-change` | its tagged tests fail or do not exist on the base, and pass on HEAD |
| `not-differential` | they pass on both: the test does not depend on this change |
| `regressed` | they pass on the base and fail on HEAD |
| `failing` | they fail on both |

The result is written to `.okproof/diff-<issue>.json`, with the base and head
commits and a hash of the criteria. `okproof ingest` and `okproof gate` read it:
a `not-differential` criterion is **not met** and `regressed` fails the gate. A
criterion independently verified as already true before the PR is fine; say so on its line with a
`pre` token in the leading block (`{pre}`, or `{#id E3 pre}`; see "Evidence
levels"). A bare `{pre}` anywhere in an older proof file's criterion text still
works:

```markdown
- [ ] {pre} Existing users can still sign in
```

or pass `--allow-preexisting` to `okproof diff` (or `okproof gate`) to accept all
of them. `--timeout <seconds>` limits each side (default 600).

### A real assertion may still check the wrong behavior

Consider a one-line CSV parser with a criterion to preserve a quoted comma in
the first field. A test checking only the row count can pass both before and
after a fix that changes how fields are split. An exact test checking both
returned field values fails on that representative defective base and passes
on the fixed head.

With the same criterion and tag, ordinary strict assertion evidence can be E2
for both tests on the fixed code. Differential verification distinguishes this
particular change: passing on both revisions is `not-differential` (the gate
blocks even if the ordinary ledger still says met); failing before and passing
after is `proven-by-change` (E3 when its other evidence checks hold). Use a real
test report on each revision, not an invented counterexample or assertion
count. Inspect what the assertion checks and choose a representative defect.
Do not mark a criterion preexisting simply because a weak test passed.
Differential proof establishes sensitivity to this change, not general
semantic sufficiency or coverage of all possible inputs.

Your working tree, index, branches and git config are never touched, and the
worktrees are removed even when the test command fails or times out. The
repository's `node_modules` is linked into each worktree, so install
dependencies first. Only committed code at HEAD is tested.

In the GitHub Action, set `differential: on` and `test-command` (and check out
with `fetch-depth: 0`, so the base branch and merge base exist). Both worktrees must
write to the same single literal file path; a results list or glob is not supported
with differential proof and is rejected before the worktree runs:

```yaml
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: okproof/okproof@v0
        with:
          results: junit.xml
          differential: 'on'
          test-command: npx vitest run --reporter=junit --outputFile=junit.xml
```

The command is passed to the shell through an environment variable, never
spliced into the workflow script.

## Revert check

`okproof diff` asks whether the tests *fail without the change*. The revert
check asks the reverse: do they *notice the change being undone*?

```sh
okproof revert-check --base origin/main --test "npm test" --results junit.xml
```

It lists the source files changed between the merge base and HEAD (tests,
`.okproof/`, docs, lockfiles and images are left out). In a temporary worktree at
HEAD it reverts each one to its base version, re-runs the tests, and records
which criteria have an observed tagged failure after passing at HEAD. Then it reverts all of them at once, to
catch a criterion that depends on two files together. A criterion whose tests
stay green no matter what is reverted is `uncovered`: its tests do not exercise
the change. Each covered criterion lists the files that cover it. Missing or unexecuted tagged tests, skipped-only outcomes, a file-load failure, or a missing report are `inconclusive` unless another revert run supplies an observed tagged failure.

`--max-runs <n>` (default 20) caps the per-file runs; with more files, they are
grouped by directory. `--issue <n>` limits it to one proof file. The result is
`.okproof/revert-<issue>.json`. The gate treats `uncovered` as not met, unless
you pass `--allow-uncovered` to `okproof revert-check` or `okproof gate`. An inconclusive result blocks the check and supplies no E3 evidence; the allowance does not convert missing evidence into coverage. Version 2 receipts record observed tagged failures, matching passing identities, and unobserved criteria separately. A truncated, aborted or count-mismatched report cannot supply revert coverage. The reader checks the current proof criteria; when a criterion passed at HEAD, it requires the union of run file paths to equal the recorded changed-source files, not the original run grouping. The exported `RevertFile` is now version 2 and `RevertStatus` includes `inconclusive`. Re-run older revert receipts with the updated command and gate: they cannot distinguish an observed failure from a missing test.

Limitations: both checks only see what your tests report. A missing base report in differential mode can look like proof by change; inspect it. In revert mode, when the run breaks before tagged tests execute, the missing evidence is inconclusive rather than coverage. They need a deterministic test suite, a checkout with history
(`fetch-depth: 0`), and a test command that works in a fresh checkout apart from
`node_modules`. Only the root `node_modules` is linked.

### Mutation mode

`okproof revert-check --mutate [--max-mutants 20] [--allow-survivors]` also mutates
the lines the PR added or changed (flipped comparisons and booleans, `+`/`-`,
`return` values) and re-runs the tests per mutant. A survivor across baseline-passing tagged criteria in the
criterion's estimated region is `weakly-covered`, and the gate fails unless
`--allow-survivors`. `strong` means no such survivor was observed, not that the
criterion independently caught every mutant. Result: `.okproof/mutate-<issue>.json`. See
[docs/mutation-and-revert-check.md](mutation-and-revert-check.md), which also
says how to use Stryker or PIT instead.
