# doctor: workflow capability checks

`okproof doctor` reads each workflow that uses the okproof Action and warns when:

- it has no `checks: write` permission. The Action then falls back to the job summary
  instead of publishing a check run. Fix: add `checks: write` to the job's `permissions`.
- its `pull_request` trigger does not list `labeled` and `unlabeled`. The
  `okproof-criteria-change` label override is read from the event, so it is ignored
  until the next push. Fix: `types: [opened, synchronize, reopened, labeled, unlabeled]`.

A workflow that has both produces two passing lines and no warning.

For a single run-time job, use the separate offline
`okproof ci-diagnose --expected expected.json --receipt receipt.json --json`.
It distinguishes observed CI state from native report evidence without
changing any verdict. See the [receipt contract](spec/ci-diagnose.md).
