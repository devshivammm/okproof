# Reviewing a pull request with okproof

For a reviewer or tester who does not run builds or tests and does not edit the repository. okproof can
help on the review side, but only with what it already does. This page says what that is and what is not
built yet.

## What works today, read-only

The author (or the author's coding agent) keeps the criteria in `.okproof/<issue>.md` and the tests
tagged `[okproof:<id>]`. CI runs the tests. You then read, and run nothing:

1. **The check run and PR comment** from the okproof Action show each criterion as met, failed,
   unproven, untested, insufficient, flaky, partial or wrong-build, with the evidence level.
2. **Download the CI results** (the JUnit or CTRF artifact) and run
   `npx okproof explain <id> --results <file>` for one criterion, or
   `npx okproof gate --results <file>` for the whole verdict. These read files; they do not run tests.
3. **`npx okproof lint`** reads the test source and flags weak or unrelated assertions. It does not
   execute anything.
4. **`npx okproof check --issue-body <file> --issue <n>`** compares the proof file with the issue text and
   shows criteria that were added, removed or reworded after the issue was written.

## What to check as a reviewer

- Every criterion in the issue has a criterion in the proof file, with the same meaning.
- Every criterion has a test that really asserts it (not an empty or trivial one).
- The pull request did not weaken a criterion: reworded it to be easier, lowered its evidence level, added
  `pre`, or deleted it. Today you read the diff of `.okproof/` for this. Put `.okproof/` under CODEOWNERS
  so a change to it needs your approval (see [trust.md](trust.md)).

## Criteria changes and the reviewer table

- `npx okproof criteria-diff --base origin/main` lists every change to the criteria since the base and marks the ones that
  weaken the proof (removed, reworded, level lowered, `pre` added, `{verify}` dropped, id moved).
- `npx okproof review --results junit.xml --base origin/main` prints one table per pull request: criterion, what changed in it,
  result and level, the tests that claim it (with file and line, and whether that file changed in this pull request), and flags.
- `npx okproof tamper-check --base origin/main` lists what the pull request did to the tests: a test deleted, `.skip` or `.only` added, a snapshot rewritten, an `exit(0)` shortcut added (failures a reviewer must allow with the `okproof-test-change` label), and fewer assertions (a warning). A moved test is not a deleted one.
- `npx okproof matrix --results junit.xml --dir .okproof --dir other-proofs` is the repository-wide view: every criterion of every issue in
  every folder, unmet first (failed, flaky, unproven, untested, insufficient, partial, wrong-build), then met, each with its evidence level
  against the level required and the tests that claim it. It exits 1 when any criterion is not met and 0 otherwise; `--report-only` always
  exits 0 (for a dashboard), `--json` prints one document ([json-output.md](json-output.md)), and `--html matrix.html` writes a static page
  with no script, named issue tables and keyboard jump links. Limits: it judges only the results files you give it, so a test suite that was not run
  shows up as untested criteria, not as a missing report; a folder with no proof files is noted and contributes nothing;
  and, like the gate, it cannot tell whether a test is a good test.
- In CI the Action runs both: `criteria-guard` fails the gate on a weakening change and `reviewer-table` writes the table to the job
  summary. A weakening change is approved by adding the `okproof-criteria-change` label. The Action reads the label from the event, so the workflow must run on label changes: `on: pull_request: types: [opened, synchronize, reopened, labeled, unlabeled]`. Without `labeled`, adding the label does nothing until the next push.
- **What is compared.** `criteria-diff`, `tamper-check` and the guards compare with the merge base of the base branch and HEAD, so changes made on the base branch after the pull request branched are not counted as the pull request's. A shallow clone (the Action checkout default, `fetch-depth: 1`) has no merge base. The Action then deepens the fetch (HEAD and the base branch, in steps up to about 3,000 commits) until one exists. If none is found, or you run the CLI in a shallow clone yourself, the comparison is with the tip of the base branch: okproof prints `no merge base in this clone: comparing with the tip of <ref>...` on stderr (and `comparedAgainst: "tip"` plus `note` in the `--json` output of `criteria-diff`; the gate’s JSON also includes the warning), a criterion added on the base branch can then show as removed, and the gate is not failed by the note itself. The reviewer table also includes this comparison warning in Markdown and its JSON `warnings` array, even when there are no criteria to display. A tip comparison can include base-only changes; use `fetch-depth: 0` for an exact comparison.
- A change to `.okproof/` still deserves a human read. Put it under CODEOWNERS so the approval is recorded.

The Markdown output of `okproof review` shows unverified recorded source and sync proof digests from local sync markers,
whether the local proof content matches its recorded digest, and unknown values when the record is absent or unavailable.
The second proof read checks consistency with the evaluated snapshot only. Even a matching recorded digest does not
authenticate the marker or source; the source record remains unverified. Use `sync --check` to check the live source separately.
Verdicts and JSON output are unchanged.

## Criteria from a table of cases

If the issue keeps its cases as a table, `okproof sync --issue <n> --table "<heading>" --id-col ID --text-col Expected` turns each row
into a criterion with the case id as its stable id.

## Limits

okproof still needs an `.okproof/` folder in the repository, so a reviewer who cannot add files needs the author to add them first. The
guard compares proof files, not the meaning of a reworded criterion: it tells you a criterion changed and shows the old text.
