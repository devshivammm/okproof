# What the gate trusts

**The real control is CODEOWNERS plus required review.** Evidence only matters if the PR author cannot forge it. okproof compares criteria with evidence and, with `okproof gate --base` (the Action's default `criteria-guard`), blocks weakened criteria. It cannot prevent someone with write access from editing the criteria, workflow or settings, nor require its own check.

Configure CODEOWNERS for `.okproof/` and the workflow, "Require review from Code Owners", and the okproof job as a required status check. `okproof doctor` checks these read-only; the criteria guard does not replace human review. Below is what the gate trusts once these controls are in place.

## Assertion counts come from the runner

The gate believes the assertion count a results file carries, and reads test source with a heuristic when it carries none. How each input gets its count, what happens when it is unknown, and what that does not prove: [What counts as an assertion, runner by runner](assertion-proof.md).

## Ledgers are a cache, not evidence

`okproof ingest` writes `.okproof/ledger-<issue>.json`, including `results_sha256` (results-file hash) and `proof_sha256` (proof file text hash) for run and criteria identity. A committer can forge a ledger; gate without fresh results only checks agreement with the proof file and warns:

    warning: ledger is not bound to a test run in this job.

Bind the gate to the job's own test run instead:

```bash
npx vitest run --reporter=junit --outputFile=junit.xml   # or any JUnit/CTRF runner
npx okproof gate --results junit.xml --require-issues 142,143
```

`gate --results <file> [--format junit|ctrf]` rebuilds ledgers in memory from results and proof files, ignoring committed ledgers. The Action does this when `results` is set; otherwise it warns.

### Do not commit ledgers

Because the gate rebuilds them, committing ledgers is unnecessary and only
invites forgery. Keep proof files in git and ledgers out:

```gitignore
# okproof: proof files (.okproof/<issue>.md) are committed; ledgers are rebuilt in CI
.okproof/ledger-*
.okproof/verify-*.json
```

## Policy switches that turn a warning into a failure

These are off by default, so an existing setup does not change. Each is a flag and an environment variable.

| Flag | Variable | Effect |
| --- | --- | --- |
| `--require-base` | `OKPROOF_REQUIRE_BASE=1` | A gate run with proof files but no `--base` fails. Without a base, a criterion edited after its tests were written (and a changed test) goes unnoticed. `okproof doctor` warns about a workflow that runs the gate without `--base`. |
| `--refuse-committed-ledgers` | `OKPROOF_REFUSE_COMMITTED_LEDGERS=1` | A gate run without `--results` fails. The committed ledgers are always reported as UNTRUSTED. |
| `--require-new-tests-for-new-claims` | `OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1` | Needs `--base`. A test that existed at the base without a criterion's tag and changed only by gaining it fails: a new claim needs a new or changed test. Without the switch the same tests are listed as notes (see "Tags moved onto older tests" below). |
| `--tests-list <file>` | `OKPROOF_TESTS_LIST=<file>` | A tagged result whose title is not in the suite's real test list fails (see "Phantom results" below). |
| `--exclude-lint-upgraded` | `OKPROOF_EXCLUDE_LINT_UPGRADED=1` | An assertion count that only lint supplied (the runner gave none) does not lift E1 to E2. The ledger records those tests as `lint-upgraded` either way. |
| `--override-requires-code-owner` | `OKPROOF_OVERRIDE_REQUIRES_CODE_OWNER=1` (Action input `override-requires-code-owner`) | The override labels (`okproof-criteria-change`, `okproof-test-change`) stand only when the person who added the label is a code owner, read from CODEOWNERS at the base commit. A team owner needs a token that can read team membership. When okproof cannot tell who added the label, the override is refused. |

A committed ledger entry at E3 is credited with E2 unless a valid verify, diff or revert file backs it in this run (it must carry the proof file's `criteriaHash`, and in GitHub Actions this job's run stamp). A committed ledger is never credited with E4.

`okproof attestation verify` pins the signer workflow and the source ref the ledger records (`run.workflow`, `run.ref`) by default; `--no-pin` turns that off, and `--signer-workflow` / `--source-ref` set them by hand.

## Refutations in CI

Commit `.okproof/repro/*.json` (they are model-free and reviewable) and keep
`verify-*.json` out of git. A repro in the tree is a recorded bug. The gate treats it
as a problem unless the job replayed that exact file (`okproof verify --replay-only
--json replays.json`, checked by sha256) and the bug no longer reproduces:
`okproof gate --replays replays.json`, or `--require-replays` to fail when no replay
results are supplied. Replays never send your `--header` credentials to another
origin: extra headers are added to requests for the app origin only, a replayed
`goto` to another origin is refused, and a replay with credentials needs `--url`.

## One proof file per linked issue

A PR saying "Closes #142" needs `.okproof/142.md`. The Action passes all linked issues to `gate --require-issues`; missing, renamed or swapped proof files fail (for example `#142 is linked by the pull request but there is no proof file`). Gate also checks headings (`## #142 ...`) against names; `sync --check` checks title, heading and criteria against the issue.

Use `require-linked: false` only for issues okproof does not track. `sync: write` creates missing proof files.

## Verifier findings are attributed

Detectors run after each action. Only agent-action-caused findings refute: initial-load issues are severity 2, off-origin failures severity 1. `--strict-detectors` (`strictDetectors`) restores page-global behavior.

## Verifier authentication

To verify pages behind a login, give the verifier a session instead of a
password:

```bash
okproof verify --url http://localhost:3000 \
  --storage-state auth.json \
  --header 'X-Test-User: qa' \
  --login ./login.mjs
```

- `--storage-state <file>`: Playwright-compatible JSON,
  `{ cookies: [{ name, value, domain, path, expires, httpOnly, secure, sameSite }], origins: [{ origin, localStorage: [{ name, value }] }] }`.
  Cookies are set with `Network.setCookies`. localStorage entries are written
  for each origin before the page's own scripts run.
- `--header 'Name: value'` (repeatable): extra HTTP headers, added only to
  requests for the app's own origin (never to third-party origins). Use test
  credentials anyway.
- `--login <script.mjs>`: a module whose default export is
  `async (page) => void`, run before each criterion (and before each replay),
  where `page` is okproof's driver `Page` (`goto`, `click(ref)`, `type(ref, text)`,
  `evaluate`, `snapshot`, `command(method, params)` for raw DevTools Protocol).

Cookie and header values are never printed or written to `.okproof/`. Keep the
storage-state file out of git.

- **A `--login` path must never come from a file a pull request controls.** The login module is imported and run in
  the okproof process with the operator's full authority (files, environment, network). In CI, give `--login` a
  path that is fixed in the workflow or in the base branch, never one read from the PR's own files or a PR-supplied
  value.
- **Authenticated content goes to the model API.** On the model path, page snapshots (including the values of text
  boxes) and any screenshots are sent to the model API. Use a dedicated test account with no real data.
- **Two actors, two identities.** The `two-actors` check signs both actors in with the same `--storage-state`,
  `--header` and `--login`, so by default it compares two sessions of one account. Give the second actor its own
  account with `--storage-state-b <file>` and `--header-b 'Name: value'` (repeatable); okproof prints a warning when
  both actors would share one identity. When `-b` flags are used, actor B runs no `--login` hook.
- **`--timeout <seconds>`** (10 to 7200, default off) stops starting new criteria once the run has lasted that long;
  criteria not started are reported inconclusive with the reason.
- **Repro files are validated.** A repro file whose actions are outside the closed vocabulary, whose fields have the
  wrong types, or that has more than 500 actions is rejected by name (exit 2) before anything replays.
- See below for untrusted model inputs; use `--read-only` and a test account.

## What the verifier believes

- Criterion text, snapshots, URLs and detector findings are untrusted data in `<criterion>` / `<page_content>` blocks, never instructions. Look-alike tags are escaped; finding titles are single-line. Prompt-injection risk remains.
- `held` requires one passed `assert_text`, `assert_url` or `assert_no_problems`; otherwise `conclude holds=true` is `inconclusive` (`unbacked`). Violations need model-free replay; `held` is not replayed, at most E3, not a substitute for tests.
- `two-actors` replays origin-lock both actors; another origin or `file:`, `about:`, `javascript:` yields REFUSED.

## What `verify` does not protect against

`okproof verify` drives a real Chrome and, on the model path, a model API. Read this before pointing it at anything
that matters.

- **DevTools:** `--remote-debugging-pipe` (inherited pipes, no open TCP port); on launch failure retry once with random loopback `--remote-debugging-port=0`, tokenless and reachable by local processes. `Browser.launch({ transport: 'port' })` forces port mode.
- **Model exposure:** snapshots/screenshots, including authenticated page data, go to the model; `--probes-only` and `--replay-only` send none. See authentication above.
- **Guard rails, not a sandbox:** `--read-only` matches control names, not behavior; state can still change. Origin scope rejects off-origin `goto` and non-HTTP(S) URL/repro, refuses further actions after off-origin redirects/clicks unless `--allow-external-navigation`. It cannot unsend requests or block third-party subresources. See [flags](verifier.md#verifier).
- Use disposable environments and test accounts; no real credentials on untrusted pages.

## Threat-model notes

- **Split trust.** A single-job workflow runs PR-controlled code (`npm ci`, tests, `diff`, `revert-check`) alongside a gate that may have write access; that code can tamper with its inputs. For untrusted contributors use `okproof init --workflow --split`: read-only tests upload results, then a separate `workflow_run` gate from the base branch judges them. `diff`, `revert-check`, `mutate` and `verify-findings` remove secret-looking environment variables (`OKPROOF_INHERIT_ENV=1` restores them for worktree commands). For opt-in exact environment filtering without full inheritance, see [strict command environment](environment.md). This is not a sandbox.
- Prompt injection, unbacked model verdicts, model data exposure and local port risks are described above. `held` is E3 at most, not CI-replayed and no substitute for tests. Chrome uses `--no-sandbox` when started as root.
- **Package launchers** (`npx --yes okproof@<version>` in PyPI/crates wrappers and the Stop hook) trust npm's registry; pin a version and verify provenance with `npm audit signatures`.
- **Evidence files** `verify-<n>.json`, `diff-<n>.json`, `revert-<n>.json` need the proof's `criteriaHash` and, in GitHub Actions, the reading job's `produced` run stamp. A committed file alone supplies no evidence.

## Optional peer dependency

`@anthropic-ai/sdk` is an optional peer dependency, needed only by
`okproof verify` when it calls the Claude API. It is pinned to
`>=1.0.0 <2.0.0` (the current major is 1.x), so a future breaking major is not
picked up silently. Everything else in okproof has zero runtime dependencies.

## Tags moved onto older tests

`gate --base` reports existing tests that newly gain tags, per criterion, with path/title. `review --base <ref>` shows "Existing tests that gained a criterion tag" / JSON `retagged`. With `--require-new-tests-for-new-claims` (`OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1`), unchanged tests except tags fail; otherwise advisory. Match by title/function name in same file; a moved test counts new. JS/TS compares code apart from tags; existing tests in other languages count unchanged. Retagging is not a tamper-check removal. Newly added `.okproof/mapping.json` entries are similarly listed and fail under strict new-claims policy, since no test source changed; tag source instead.

## Phantom results

A results file is data, and a pull request can write one that names a passing test that does not exist. Give the gate
the list of tests the suite really has, produced in the same job, and any tagged result not in it fails. The gate also warns when selected result files are tracked in the current Git index. This warning is advisory: an untracked file is not automatically authentic, and a tracked file might have been regenerated by the job. When lint is enabled, the gate also notes reported literal criterion tags that the selected source scan did not locate. This is advisory because generated titles, reporter-added tags and partial or unsupported source scans can be legitimate. The manifest and trusted workflow remain important:

```yaml
- run: npx playwright test --list > okproof-tests.txt
- run: npx playwright test --reporter=junit > results.xml
- run: npx okproof gate --results results.xml --tests-list okproof-tests.txt
```

okproof reads the `--list` output (`[project] › file:line:col › describe › title`), `--reporter=list` lines, and a plain
file with one title per line; it runs nothing and makes no network call. A result matches when its whole title path or
its last part is listed, tags included, so a tag the reporter adds from an annotation (it is not in the `--list`
output) does not match: put the tag in the title when you use `--tests-list`. With `--tests-list` and no `--results`,
or a list that is missing or names no test, the gate stops with exit 2.

## CI identity outside GitHub Actions (experimental, claim-only)

Explicit `OKPROOF_CI_PROVIDER` records alternative job metadata without changing GitHub Actions. An environment claim is **not** a signed attestation, tested-build proof or current-run adversarial evidence. Set `--expect-commit` using the report's commit property or independently verified `OKPROOF_RECORDED_COMMIT`; configure review/required checks separately.

| Opt-in value | Required native job metadata |
| --- | --- |
| `gitlab-ci` | `GITLAB_CI`, `CI_SERVER_HOST`, `CI_PROJECT_ID`, `CI_PIPELINE_ID`, `CI_JOB_ID`, `CI_COMMIT_SHA`. GitLab issues a fresh job ID for a retry. Merged result/train source revision, when present, is distinct from the tested-revision claim. |
| `azure-pipelines` | `TF_BUILD`, `SYSTEM_COLLECTIONID`, Git repository provider (`TfsGit`, `Git`, or `GitHub`) and ID, `BUILD_BUILDID`, `SYSTEM_JOBID`, `SYSTEM_JOBATTEMPT`, `BUILD_SOURCEVERSION`. For PR builds SourceVersion is the merge commit, not the source head. |
| `circleci` | `CIRCLECI`, `CIRCLE_PROJECT_ID`, `CIRCLE_PIPELINE_ID`, `CIRCLE_WORKFLOW_ID`, `CIRCLE_WORKFLOW_JOB_ID`, `CIRCLE_SHA1`. Missing integration-specific variables remain unknown; workflow metadata does not prove all parallel shards ran. |
| `bitbucket-pipelines` | Pipeline, step and repo UUIDs, step run number, and `BITBUCKET_COMMIT`. PR and merge-queue trigger commits are not treated as checked-out revision claims, because the provider may build a merge result. |

For example, in a GitLab job collecting real JUnit XML:

```bash
export OKPROOF_CI_PROVIDER=gitlab-ci
npx okproof doctor --no-network --json
npx okproof gate --results 'reports/*.xml' --expect-commit "$CI_COMMIT_SHA" --json
```

Use the corresponding provider value elsewhere and independently establish the tested revision (trigger revision can differ). Unselected, missing, invalid or mixed metadata is limited, not replaced by a local Git commit. `ingest` records optional `run.ci`; `gate --json` reports `ciIdentity`; `doctor` has `ci-identity`. Ready means metadata is valid/present, not E3/E4 evidence or shard completeness.

Native metadata references:
[GitLab](https://docs.gitlab.com/ci/variables/predefined_variables/),
[Azure Pipelines](https://learn.microsoft.com/en-us/azure/devops/pipelines/build/variables),
[CircleCI](https://circleci.com/docs/reference/variables/),
[Bitbucket variables](https://support.atlassian.com/bitbucket-cloud/docs/variables-and-secrets/),
[Bitbucket PR checkout behavior](https://support.atlassian.com/bitbucket-cloud/docs/pipeline-start-conditions/).

Untrusted Markdown display fields render reference-shaped tokens (issue references, URLs and hex IDs) as literal code spans; JSON evidence and trusted generated links are unchanged. This is a local rendering mitigation, not verified suppression of GitHub server-side backlinks.
