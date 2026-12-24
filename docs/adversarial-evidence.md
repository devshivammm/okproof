# Adversarial evidence files

Evidence level E3 ("survived adversarial verification") rests on three kinds of file in the proof folder:

| File | Written by | Counts for E3 when |
| --- | --- | --- |
| `verify-<n>.json` | `okproof verify` | a criterion's verdict is `held` |
| `diff-<n>.json` | `okproof diff` (differential proof) | a criterion is `proven-by-change` or `covered` |
| `revert-<n>.json` | `okproof revert-check` | version 2 `covered`, backed by an observed tagged failure |

(`mutate-<n>.json` is written the same way and carries the same stamp.) These files are the output of a job. They are not
something a person or a pull request writes. If anyone could commit them, anyone could claim E3 without a verifier ever running.

## Who may produce them

Only okproof, running in the job that reads them. Do not commit them. Do commit `repro/<id>.json` (confirmed refutations the
gate replays) and keep `quarantine.json` under CODEOWNERS.

## How a file is bound to the job

Every file okproof writes carries:

- `criteriaHash`: sha256 of the proof file's criteria (id and text). It ties the file to the criteria it judged.
- `produced`: `{ "runId", "runAttempt", "repository", "sha" }`, from `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`,
  `GITHUB_REPOSITORY` and `GITHUB_SHA`. All four are empty strings outside GitHub Actions.

When the gate, `finalize` or `trust` reads the files (`readAdversarial`):

1. `criteriaHash` is required for all three kinds. A file with none, or a different one, supplies no evidence.
2. In GitHub Actions (`GITHUB_ACTIONS=true`), `produced.runId` and `produced.runAttempt` must equal the reading job's
   `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`, and the run id must not be empty. A file committed before the job started cannot
   contain this job's run id, so a committed or forged file is ignored. A file written by an earlier step of the same job is accepted.
3. Outside CI (a developer or an agent working locally) rule 1 applies and rule 2 does not, so a developer can inspect a file
   downloaded from a CI artifact.

Ignored files are not an error: they supply no evidence, and the criterion falls short of its level with the usual gap text.
One exception, on purpose: a verifier *refutation* (a result with the verdict `refuted` in a `verify-<n>.json` whose criteria hash matches) is
still applied without the run stamp, because it can only make a criterion fail and never raise its level. A committed refutation is a
record a reviewer can see and the guard below flags; it cannot lift a criterion.
`readAdversarialDetailed(dir, proof, options?)` returns `{ evidence, ignored }`; `ignored` has one sentence per ignored file saying why
(no criteriaHash, stale criteriaHash, not produced by this job). `readAdversarial` returns the evidence map only.

## What the criteria guard flags

`okproof criteria-diff --base <ref>` (and the gate when it is given a base) reports, relative to the merge base, as a weakening
change that needs a reviewer:

- `verify-*.json`, `diff-*.json` or `revert-*.json` added or changed in a proof folder. Remove the committed file.
- any change to `quarantine.json` (a pull request could otherwise quarantine its own failing tests).
- a `repro/<id>.json` removed or changed (a pull request could otherwise drop a confirmed refutation). Adding a new repro file is allowed.
- `holdout.lock.json` removed or changed (a pull request could otherwise drop the holdout criteria, see [holdout-criteria.md](holdout-criteria.md)). Adding one is allowed.

A reviewer approves any of these with the `okproof-criteria-change` label (or `--allow-criteria-change`). Line endings alone are not a change.

## Residual risk

The binding proves a file was written during this job, not that a trustworthy verifier wrote it. In the default workflow the pull
request's own code (its tests, its scripts) runs in the same job as okproof, so a hostile pull request could write a file with this
run's id while the job runs. Closing that needs the pull request's code to run somewhere the gate's job does not trust, or the gate to run
from the base branch's workflow. See [fork pull requests](fork-pull-requests.md). E4 additionally requires the proof folder to match the
base branch, which the guard above protects.
