# Environment variables

Every `OKPROOF_*` variable okproof reads. Flags win over variables. Unless a row says otherwise, a boolean variable is on only when it is exactly `1`; any other value (`true`, `yes`, `0`, empty) is off.

`test/env-docs.test.ts` fails when `src/`, `skills/`, `action.yml` or the Action scripts read an `OKPROOF_*` name that is not in this table.

| Variable | Read by | Meaning |
| --- | --- | --- |
| `OKPROOF_STRICT_ASSERTIONS` | CLI, reporter, MCP | `1`: a test that reports no assertion count does not count as proof. The Action sets it from its `strict-assertions` input. |
| `OKPROOF_MIN_LEVEL` | CLI | Minimum evidence level a criterion must reach (`E1` to `E4`). `--min-level` wins. |
| `OKPROOF_PROOF_MATCHES_BASE` | CLI | `1`: the proof folder must be identical to the base branch's (the E4 comparison). |
| `OKPROOF_ALLOW_QUARANTINED` | CLI, Action | `1`: a quarantined test may still prove a criterion. |
| `OKPROOF_REQUIRE_RED_FIRST` | CLI, MCP | `1`: every criterion not marked `pre` needs a red-first record from this job (`okproof red-first`); the same as `gate --require-red-first` (docs/red-first.md). |
| `OKPROOF_HOLDOUT_FILE` | CLI | Path of the hidden holdout criteria file, read only at gate time (docs/holdout-criteria.md). |
| `OKPROOF_BASE_URL` | generated tests | Base URL the tests written by `okproof harden` use; the recorded origin is the default (docs/harden.md). |
| `OKPROOF_ACCEPT_MANUAL` | CLI, MCP | `1`: [manual tester records](manual-evidence.md) count for criteria with no tagged test; the same as `gate --accept-manual`. CLI and MCP explanations use this setting when rebuilding from supplied results. Reading a saved ledger still only explains what was recorded. |
| `OKPROOF_MANUAL_WARN_DAYS` | CLI | Advisory look-ahead for manual evidence expiry, in whole UTC days from 0 (today only) to 3650. The default is 14; invalid values use the default. Applies to `manual check` and gates that accept manual evidence. Does not change evidence or gate verdicts. |
| `OKPROOF_CHECKS` | CLI, Action | `1`: publish the result as a check run (needs `checks: write`). |
| `OKPROOF_TAG_SCOPE` | CLI, Action | Where a test tag may be claimed from (see `--tag-scope`). |
| `OKPROOF_REQUIRE_ISSUES` | CLI, MCP, Action | Comma-separated issue numbers the proof folder must cover (the pull request's linked issues). |
| `OKPROOF_EXPECT_COMMIT` | CLI, Action | Commit(s) the tests must have run against. A result recorded for another build is `wrong-build`. |
| `OKPROOF_EXPECT_URL` | CLI, Action | URL (origin) the tests must have run against. |
| `OKPROOF_REQUIRE_BASE` | CLI | `1`: same as `okproof gate --require-base`: a gate run with proof files but no `--base` fails instead of warning that weakened criteria go unnoticed. |
| `OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS` | CLI | `1`: same as `gate --require-new-tests-for-new-claims`: with `--base`, a test that existed at the base and only gained a criterion tag fails (docs/trust.md). |
| `OKPROOF_TESTS_LIST` | CLI | Path of the saved `npx playwright test --list` output (or one title per line); same as `gate --tests-list`: a tagged result not in it fails (docs/trust.md). |
| `OKPROOF_PLAYWRIGHT_RESULTS_FILE` | Generated Playwright workflows and the opt-in reporter configuration | Output file for retry-aware CTRF JSON. The generated workflows set this to `okproof-results.json` under the runner’s temporary directory; set it to a local path for a single run. With the documented reporter configuration, unset means no file for a single run and `okproof-results/shard-N-of-TOTAL.json` for a shard (see the [Playwright recipe](recipes/playwright.md)). |
| `OKPROOF_REFUSE_COMMITTED_LEDGERS` | CLI | `1`: same as `--refuse-committed-ledgers`: a gate run without `--results` fails; ledgers committed to git are untrusted. |
| `OKPROOF_EXCLUDE_LINT_UPGRADED` | CLI | `1`: same as `okproof gate --exclude-lint-upgraded`: an assertion count that only lint supplied (recorded as `lint-upgraded` in the ledger) does not lift E1 to E2. |
| `OKPROOF_OVERRIDE_REQUIRES_CODE_OWNER` | CLI, Action | `1`: same as `okproof gate --override-requires-code-owner`: in GitHub Actions, `--allow-criteria-change` and `--allow-test-change` (the labels) stand only when the person who added the label is a code owner (CODEOWNERS at the base commit). If okproof cannot tell who labelled, the override is refused. |
| `OKPROOF_STRICT_IDS` | CLI | `1` (or `true`): same as `okproof gate --strict-ids`: with `--base`, a changed proof file that still uses positional ids fails the gate instead of warning. |
| `OKPROOF_POSITIONAL_IDS` | CLI | `1`: `okproof sync` writes positional ids (`142.1`) instead of stable slugs for new criteria. |
| `OKPROOF_REVIEWER_COMMENT` | CLI, Action | `1`: the pull request comment includes the reviewer table. The Action sets it from its `reviewer-table` input. |
| `OKPROOF_REVIEW_BASE` | CLI, Action | Base commit the reviewer table compares against. The Action sets it to the resolved base. |
| `OKPROOF_CI_PROVIDER` | CLI, MCP, reporters | Explicit alternate provider identity metadata: `gitlab-ci`, `azure-pipelines`, `circleci`, or `bitbucket-pipelines`. Claims only, not validated test evidence ([trust](trust.md)). |
| `OKPROOF_RECORDED_COMMIT` | gate | A commit the caller already verified (the split-trust workflow passes the PR head here). |
| `OKPROOF_BASELINE` | CLI, Action | Baseline results used to detect a partial run (a result file that lost tests). |
| `OKPROOF_REQUIRE_COMPLETE_RUN` | CLI, Action | `1`: opt in to [strict run completeness](proof-first.md#optional-run-level-gate); default off. |
| `OKPROOF_LINT` | CLI | `off`, `auto`, or a path: whether and where static lint evidence is read. |
| `OKPROOF_STRICT_RELEVANCE` | CLI, Action | `1`: a test that shares no words with the criterion it claims is an error, not a warning. |
| `OKPROOF_MAX_CLAIMS` | CLI, Action | Positive integer (up to 6 digits): the most criteria one test may claim. |
| `OKPROOF_NO_COMMENT` | CLI, Action | `1`: do not post the pull request comment. |
| `OKPROOF_HTTP_TIMEOUT` | GitHub client | Seconds one GitHub API request may take (1 to 600, default 30). A request GitHub rate-limited is tried once more. |
| `OKPROOF_MODEL_TIMEOUT` | verifier | Seconds one model request of `okproof verify` may take (10 to 3600, default 300). |
| `OKPROOF_MCP_TOOL_TIMEOUT` | MCP | Seconds one `okproof mcp` tool call may take before it is answered with an error (1 to 86400, default 900). |
| `OKPROOF_GIT_TIMEOUT` | CLI, MCP | Seconds one git command may take (1 to 86400, default 600). Raise it for a very large repository. |
| `OKPROOF_COMMENT_AUTHOR` | GitHub client | Login whose comment okproof updates (default `github-actions[bot]`). |
| `OKPROOF_ALLOW_EMPTY` | Action | `1`: a proof folder with no criteria is not a failure. |
| `OKPROOF_REQUIRE_VERIFY` | Action | `1`: pass `--require-verify` to the gate. |
| `OKPROOF_REQUIRE_LINKED_PROOF` | Action | `1`: every linked issue must have a proof file. |
| `OKPROOF_ALLOW_SOURCE_RUNTIME` | Action | `1`: allow `runtime: source` on `pull_request_target` / `workflow_run` (dangerous; see docs/trust.md). |
| `OKPROOF_MCP_ALLOW_COMMANDS` | MCP server | `1`: same as `okproof mcp --allow-commands`: `okproof_verify_findings` may run repro commands. |
| `OKPROOF_ANTHROPIC_API_KEY` | `verify` | API key for the Anthropic verifier. `ANTHROPIC_API_KEY` is never read. |
| `OKPROOF_CHROME` | `verify`, driver | Path to a Chrome, Chromium or Edge binary. |
| `OKPROOF_INHERIT_ENV` | worktree runs | `1`: test commands run with the full environment (`--inherit-env`). Off, secret-looking variables are removed. |
| `OKPROOF_COMMAND_ENV` | worktree runs, findings (CLI/MCP) | `strict`: pass only portable shell/runtime variables and explicitly allowed names. Unset or `scrub` preserves the best-effort default. Strict conflicts with full inheritance. |
| `OKPROOF_COMMAND_ENV_ALLOW` | strict command environment | Optional comma-separated exact environment names, chosen by the trusted operator (no patterns; Windows matches case-insensitively). An allowed credential is deliberately passed; never put values here. |
| `OKPROOF_INGEST_STRICT_RELEVANCE_FAILED` | internal Action gate handoff | `true`: records an observed strict-relevance failure from ingest, so the gate cannot turn it into success. Internal Action state; do not set it. |
| `OKPROOF_SIDE` | set by okproof | `base` or `head`: which side a differential test command is running on. Set for your command; do not set it yourself. |
| `OKPROOF_ALLOW_PROOF_EDIT` | Claude Code hook | `1`: the protect hook lets the agent edit proof files. |
| `OKPROOF_PROOF_DIRS` | Claude Code hook | Comma-separated custom proof folders the protect hook guards. |
| `OKPROOF_CLI` | Claude Code hook | Path to a local `cli.js` the stop hook runs instead of the pinned `npx okproof`. |
| `OKPROOF_STRICT_IDS` | `gate` | `1`: a changed proof file that still has positional criterion ids fails the gate instead of warning (same as `--strict-ids`). |
| `OKPROOF_POSITIONAL_IDS` | `sync` | `1`: new criteria get positional ids instead of a stable `{#slug}` (same as `--positional-ids`). |
| `OKPROOF_HOLDOUT_FILE` | `gate` | Path to the holdout criteria file, checked against `holdout.lock.json` ([holdout-criteria.md](holdout-criteria.md)). |
| `OKPROOF_REVIEWER_COMMENT` | `ingest` (set by the Action) | `1`: add the reviewer table to the pull request comment (the Action's `reviewer-table` input). |
| `OKPROOF_REVIEW_BASE` | `ingest` (set by the Action) | Base commit the reviewer table compares with. |
| `OKPROOF_BASE_URL` | tests written by `harden` | Origin the hardened Playwright test opens; the recorded origin is the default. |
| `OKPROOF_NO_RETRY` | `npm test` | `1`: do not retry a failed test file (use when fixing a flaky test). |

Strict command environment is opt-in, for example `OKPROOF_COMMAND_ENV=strict OKPROOF_COMMAND_ENV_ALLOW=HOME,PROJECT_MODE okproof diff ...`. It forwards PATH, Windows system/command settings, temp and locale names where present; HOME, arbitrary variables and loader settings are absent unless explicitly allowed. The operator controls the exact list, not a findings file or MCP caller. `OKPROOF_SIDE` remains engine-controlled. This is an environment filter, not a sandbox or a guarantee against access to secrets through files, other processes or the network.
