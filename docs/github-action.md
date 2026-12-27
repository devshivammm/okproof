# GitHub Action

Configure the composite GitHub Action to gate pull requests on fresh results and protected criteria.

[Reference index](README.md).

## GitHub Action

okproof ships as a composite action. Run your tests so they write JUnit XML, then
call it:

```yaml
name: okproof
on: pull_request

jobs:
  prove:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write # lets okproof post and update its one PR comment
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx vitest run --reporter=junit --outputFile=junit.xml
      - id: okproof
        uses: okproof/okproof@v0
        with:
          results: junit.xml
      - run: echo "proven=${{ steps.okproof.outputs.proven }}"
```

Inputs: `results` (JUnit XML or CTRF path, or newline-separated paths or globs; **required** unless `allow-committed-ledgers: true`,
because without it the gate would trust ledger files anyone can commit), `dir` (default `.okproof`),
`gate` (default `true`, fail unless proven), `comment` (default `true`),
`issue` (issue number to sync from; default: detected from the PR body),
`sync` (`check` default, `write` or `off`),
`min-level` (default `E2`, see [Evidence levels](evidence-levels.md#evidence-levels)), `base-ref` (branch the proof folder is compared with to allow E4; default the PR base),
`differential` (`off` default, or `on`, with `test-command` and one literal results file path; see Differential proof),
`tests-list` (optional manifest path from the current job; with fresh results the gate fails any tagged result title absent from the manifest),
`lint` (`auto` default scans your test files, marks assertion-less tests weak and counts a real assertion lint finds; a path or glob limits the scan; `off` disables it),
`require-complete-run` (default `false`: requires gate/fresh results; see [run-level gate](proof-first.md#optional-run-level-gate)),
`strict-assertions` (default `true`: an unknown assertion count is weak unless lint found a real assertion),
`strict-relevance` (default `true`: a test that never mentions its criterion, or claims more than `max-claims`, fails),
`max-claims` (default 3),
`require-linked` (default `true`), `require-linked-proof` (default: same as `require-linked`; fails when the PR adds or changes a proof file whose issue it does not link, and always warns),
`require-verify` (default `false`), `allow-empty` (default `false`), `node-version` (default `22`), `github-token` (default `${{ github.token }}`).

The gate policy switches that have no input (for example `OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1`) are read from
the environment, so set them with `env:` on the Action step. With `tests-list` (or the existing `OKPROOF_TESTS_LIST` env;
a nonempty input takes precedence),
save the suite's real test list in an earlier step of the same job (`npx playwright test --list > okproof-tests.txt`)
and point the variable at that file; see [Trust](trust.md#phantom-results).

For a required check that must run on every pull request, set `allow-empty: true`
so a PR with no proof file passes (linked issues still need theirs), and do not
filter the workflow with `on.pull_request.paths`: a required check that is skipped
blocks the merge. A `paths:` filter is fine for a check that is not required.
Outputs: `proven` (`true` or `false`) and `summary` (one line per proof file).
Set `comment: false` to skip the PR comment and job summary (for forks, or
when you only want the gate). The CLI honours the same switch as
`OKPROOF_NO_COMMENT=1`.

### Pin the Action by commit SHA

Releases are tagged `v0.x.y`, and a moving `v0` tag points at the latest one.
**Tags are mutable**: `v0` is moved on every release, and a `v0.x.y` tag can be
re-pointed by anyone who can push tags. A full commit SHA cannot. Pin the Action
the way you pin your other third-party actions:

```yaml
      - uses: okproof/okproof@<full 40-character commit sha> # v0.6.2
```

`okproof init --workflow` does this for you in a published release (the release
workflow stamps its own commit into the package). A build that does not know its
commit writes `@v0` plus a comment asking you to pin, never a made-up SHA. Let
Dependabot (`package-ecosystem: github-actions`) propose the next SHA.

### What runs: the published, attested package

By default (`runtime: published`) the Action does not build okproof from source on
your runner. It reads its own version from the `package.json` of the commit you
pinned, installs exactly that version from npm into a temporary folder (scripts
off, registry fixed to `https://registry.npmjs.org/`), runs `npm audit signatures`
there (the registry signature and the build-provenance attestation), and then uses
that same verified copy. If the version is not on npm, or the check fails, or npm
is unreachable, the job fails: it never falls back to a source build. There is no
`npm ci` of dev dependencies and no compile step on your runner.

Set `runtime: source` only for a ref that is not a release (a fork, a branch under
test, this repository's own self-test); it runs `npm ci` and `tsc` as before.

### Signed ledgers

Set `attest: true` and give the job `id-token: write` and `attestations: write`:

```yaml
    permissions:
      contents: read
      id-token: write
      attestations: write
    steps:
      - uses: okproof/okproof@<full commit sha> # v0.6.2
        with:
          results: junit.xml
          attest: true
```

After the gate, the Action writes an in-toto Statement (`okproof-attestation.statement.json`) and
its predicate (type `https://okproof.dev/attestation/ledger/v1`) next to the ledgers, and signs them
with `actions/attest` (Sigstore, keyless, GitHub OIDC). The subjects are the ledger files by sha256
(the Statement also lists the git commit); the predicate holds the result (`proven` or
`not-proven`), every criterion's verdict and level, the commit and the run URL. A job without
OIDC, and any pull request from a fork, skips signing with a notice and the gate is unaffected.
(The attestation action's own README also lists `artifact-metadata: write`; that is for storage
records of container images and is not needed here.)

Verify a ledger you downloaded from the run's `okproof-ledgers` artifact:

```sh
npx okproof attestation verify ledger-142.json --repo owner/name
# or directly:
gh attestation verify ledger-142.json --repo owner/name --predicate-type https://okproof.dev/attestation/ledger/v1
```

**What a valid attestation proves, and what it does not.** It proves that a workflow in that
repository produced exactly these ledger bytes. It does **not** prove the criteria were met: a
failed gate is signed too, with `result: not-proven`. `okproof attestation verify` exits 0 only when
the signature verifies, the predicate lists the file's digest and the result is `proven`; a deploy
step that wants the evidence should require the same. It also does not say the tests are good
tests, and a checkout that is not the signing workflow's run is not covered.

### Ledger artifact and report

By default (`upload-ledgers: true`) every run, including a failed gate, uploads the ledger JSON files
and a static `okproof-report.html` as the `okproof-ledgers` artifact (set `artifact-name` when you
call the action more than once per workflow run, such as a matrix). A failed upload never fails the
job. Review artifact contents and who may access them; test titles and paths may be sensitive.
Build a report yourself from one or more ledgers, oldest first, for a history per issue:

```sh
npx okproof report --out report.html run1/ledger-142.json run2/ledger-142.json
npx okproof report .okproof        # every ledger-*.json in a folder
```

The report is one file: inline CSS, no script, no external asset, a CSP that allows nothing else,
and every criterion text and test title escaped. It shows per issue the verdict counts, flaky test
results and each criterion's tests, and re-judges nothing.

### Fork pull requests

Use the `pull_request` trigger. On a pull request from a fork GitHub gives the job a
read-only token and no secrets: the gate still runs and still fails the check, and
okproof skips the PR comment (it writes the job summary instead). **Never switch the
workflow to `pull_request_target` to get comments on fork PRs.** That trigger runs
with a write token and secrets while your job checks out and runs the fork's code,
which is how repositories get taken over. Nothing in okproof needs it; to see the
ledger on a fork PR, read the job summary or download the ledger artifact.

If the pull request's own code must not share a job with a write token (outside
contributors, or branch authors you do not fully trust), run
`okproof init --workflow --split`. It writes a `pull_request` tests workflow with a
read-only token and a `workflow_run` gate that judges the results as data and publishes
the check run, never running the pull request's code. It does not stop a dishonest
results file. See [docs/fork-pull-requests.md](fork-pull-requests.md).
