# Fork pull requests and the split-trust workflow

## What happens to a fork pull request in the default workflow

`okproof init --workflow` writes one `pull_request` workflow. Forks receive a read-only token and no secrets: gate still runs/fails, but cannot publish a check run or comment (job summary only).

## The risk: the pull request's code runs in the privileged job

On same-repository branches, that job runs PR-controlled `npm ci` and tests before okproof with `pull-requests: write` and `checks: write`. PR code can fabricate reports, alter later inputs or poison caches, publishing under the workflow identity. See [trust.md](trust.md): the author must not control evidence authority.

## When to use the split workflow

Use split trust for forks or to isolate branch code from write tokens. Trusted private committers may prefer the simpler single workflow.

```
npx okproof init --workflow --split
```

Writes two files (not `okproof.yml`):

1. `.github/workflows/okproof-tests.yml` (`okproof tests`), `pull_request`, `contents: read`, no secrets. Uses `--runner` install/test steps; uploads `okproof-results` (results and `okproof-pr.json` with PR number, head/merge commits, base branch).
2. `.github/workflows/okproof-gate.yml` (`okproof gate`), `workflow_run` of completed `okproof tests`, only PR runs finished/failed, not cancelled. Permissions: `contents: read`, `pull-requests: read`, `checks: write`, `actions: read`.

## How the gate works

The privileged gate never executes PR code:

- Pinned `actions/download-artifact` reads `okproof-results` from triggering `run-id` / `github-token` in `with:` into `$RUNNER_TEMP`.
- A Node step validates `okproof-pr.json`: positive integer PR, full 40 lowercase hex head/merge SHA, plain base branch validated by string code, head exactly GitHub's `workflow_run.head_sha`. Exports via `GITHUB_OUTPUT` with random heredoc delimiter.
- GitHub API must confirm the PR head/base; a fork cannot redirect the gate to another PR's commit.
- `actions/checkout` fetches the validated head with `persist-credentials: false`. Proofs and test sources are data for lint/tamper checks; never run its `npm`, `npx` or scripts.
- Use a trusted external okproof Action pinned to a full release SHA. Bootstrap code runs from that Action ref even with `runtime: published`; never use PR checkout `uses: ./`. No persisted credentials in the untrusted checkout.
- Publish `okproof` check on PR head; ledger in gate job summary.

Every third-party Action pinned to full SHA; expressions only in `env:`/`with:`, never `run:`.

## What it does NOT protect

- PR tests can still fabricate results. Split trust protects okproof runtime, check and optional attestation, not report honesty. Require test review, proof-folder CODEOWNERS and tamper guard (deleted tests, `.skip`, `.only`, rewritten snapshots).
- Template omits attestation: `id-token: write` and `attestations: write` sign PR-produced data; add only if acceptable.
- `workflow_run` lacks `pull_request` payload: no PR comment, `okproof-criteria-change` / `okproof-test-change` label overrides, or linked-issue detection (`Closes #N`). A guard failure cannot be label-overridden here. Set gate `issue` input for fixed issue. Check has no annotations.
- Guards compare against base; if private repo credential-less checkout cannot fetch it, gate fails closed. Set `criteria-guard: 'false'` and `tamper-guard: 'false'` only if you accept that.

## GitHub settings and approvals

- `workflow_run` uses default-branch workflow: merge both files first; PR workflow changes don't take effect yet. `workflows: [...]` must exactly match tests workflow `name:`.
- Approve first-time fork tests under Settings → Actions → General → "Approve and run workflows from fork pull requests"; gate runs after tests complete.
- Keep "Send write tokens to workflows from pull requests" and "Send secrets and variables to workflows from pull requests" **off**. Never switch to `pull_request_target` for comments.
- Require gate-published check `okproof`, not tests job, in branch protection.

## Manual setup without init

Write both files or run `okproof init --workflow --split` in a scratch directory and adapt. Preserve all rules above: read-only tests without secrets; gate `workflow_run` validates artifact/API identity, credential-less head checkout as data only, trusted `okproof/okproof@<full commit sha>` with `runtime: published`. Replace movable tags with verified release SHA before enabling.

## Which commit the results belong to

The gate runs in a different workflow from the tests, so `GITHUB_SHA` there (the default branch, on `workflow_run`) says
nothing about them. When a results file does not record its own commit (`okproof.commit`), the generated gate passes the pull
request head it already checked against GitHub's record of the run as `OKPROOF_RECORDED_COMMIT`, and `expect-commit` compares
that. A results file that records its own commit still takes precedence.
