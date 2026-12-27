# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

Besides the usual Added, Changed, Fixed and Security sections, each release lists **Breaking** (a change that can stop a working setup, with the migration step) and **Deprecated** (still works, named for removal, with the version) when there is something to say. The deprecation window and what counts as public are in [RELEASING.md](RELEASING.md#deprecation-policy). Until 1.0, a minor version may contain breaking changes; they are always listed here.

## [Unreleased]

## [0.6.3] - 2026-12-27

### Added

- Add optional pinned-key Ed25519 result receipts binding completed report bytes and length to an explicit commit and nonce; authenticity does not prove test execution, assertions, or freshness independently.
- Explicit experimental JUnit Platform OTR 0.2.0 event/hierarchy reader with native case identities, leaf-only default claims and conservative lifecycle validation. Assertion counts and retry history remain unknown.
- Add an advisory test-plan command that recommends tagged tests from explicit changed-path links and falls back to the full suite on uncertain impact.
- Record opt-in, claim-only GitLab, Azure Pipelines, CircleCI and Bitbucket job identity in ledger, gate JSON and doctor output without treating those environment variables as authenticated test evidence.
- Add the opt-in offline `ci-diagnose` command for exact-job interruption and unattributed CTRF report observations, separate from acceptance and CI verdicts.
- Add opt-in native Robot result JSON, exact Allure history mapping, bounded failure markers in explain and review, structured usage errors for check, gate and explain, and an installed CLI capability inventory.
- Export deterministic, byte-bounded advisory evidence context packets from an explicit ledger and caller-supplied policy, with prioritized criteria, provenance and exact-entry delta omission.
- Add opt-in `gate --expected-shards` warnings from native Playwright JSON shard metadata without changing verdicts or defaults.
- Add a named, non-release fast contributor test subset without retries; full CI and publication checks are unchanged.
- Add an explicit single-file native Go test JSON reader preserving package/test identity and rejecting incomplete or ambiguous streams.
- MCP protocol 2025-06-18 now advertises and returns validated structured criteria, status and explanation data, preserves text and older protocols, and supports explicit repository-confined source lint on fresh status/explain results using matching strict policy and assertion provenance.
- Read explicit single-file native NUnit 3/4 XML and Cucumber Messages 28.1 NDJSON with conservative execution, status, identity and completeness handling; do not infer missing assertions or retries.
- Add an opt-in paired CTRF ingestion benchmark with balanced process order, recorded effect bounds and advisory uncertainty reporting. (#229)
- Add an opt-in run-level gate for explicit aborts, truncation and baseline deficits, without treating ambiguous legacy summary counts as proof of incompleteness.
- Add an opt-in strict command environment with exact operator-selected passthrough, preserving the default scrub and command-consent gates.

### Changed

- Document an executable enterprise acceptance-evidence walkthrough, dated project activity, and consistent product positioning across the README and documentation site.
- Extend the pinned experimental TestNG OTR conformance fixtures to cover both representations for all eight scenarios, including parameter identities and tolerated failures.
- Tighten experimental TestNG OTR title mappings: when a title matches multiple distinct visible logical invocations, all-clean results remain unproven instead of met; failed or recovered/flaky outcomes still block. v0.6.2 could mark an all-clean same-title group met, and this change can make previously passing checks non-passing. Do not use duplicate display titles to claim individual rows; a single visible row cannot establish that filtered or omitted rows ran. Attempt histories and assertion counts are preserved; non-TestNG group mappings are unchanged.
- Explain unmatched asserting source evidence in CLI and MCP without increasing an unknown assertion count or changing the proof verdict.
- Clarify installed export capability prerequisites and stdout behavior for evidence-packet mode, and document independent gate blockers and CLI-only native reader/policy scope for agents.

### Fixed

- Accept newline-separated Action results paths and globs while keeping policy environment values single-line. Validate differential proof’s single result path before worktree execution and expose the existing optional tests-list gate manifest through an Action input.
- Warn on explicit evidence flags that have no effect on the chosen command, preserving JSON and exit behavior. Honor migrate-ids --tests scope and preflight complete, confined proof and test write plans before mutation.
- Expose the existing shallow-history base-tip comparison warning in gate JSON without changing the comparison or verdict.
- Treat explicit JUnit testcase nonexecution statuses as skipped, including native GoogleTest suppressed cases without a skipped child, while retaining failed-child precedence and ordinary run statuses.
- Preserve exact and delimited runner-suite mapping matches without attaching a criterion to an unrelated testcase whose name merely ends in the mapped title.
- Render untrusted autolink-shaped references as literal text in local Markdown reports, without changing canonical evidence.
- MCP status now retains criterion-specific gate blockers and actionable remediation without changing ledger verdicts or counts, and quotes and bounds newly surfaced textual and remediation diagnostics as data while retaining full JSON warnings. Declared MCP input argument schemas reject unknown keys, missing required arguments, and invalid types before invoking any tool; suggest limits match the documented 1–20 integer range.
- Report strict relevance failures as blocking JSON, SARIF and check-run diagnostics, improve word matching for CJK criteria, and recognize narrowly defined weak expression-bodied assertions.
- Preserve existing incomplete-run advisories in matrix and MCP status structured JSON without altering verdicts, stderr or human/HTML matrix output; keep fresh result-file diagnostic warnings available in MCP status and explanation.
- Recognize buffered TAP subtest results as leaf evidence instead of treating a group summary as an executed assertion; preserve skipped/TODO and failed subtests and explicit suite-level tag scope.
- Speed up issue-body checklist comparisons while preserving matching and drift output.

## [0.6.2] - 2026-12-26

### Added

- Experimental `--format testng-otr` support for one TestNG Open Test Reporting events or hierarchy XML report with the draft TestNG 0.1.0 extension. Preserve producer-reported logical invocations and observed retry history; recovered tests remain flaky, unknown assertion counts remain unknown, and incomplete reports cannot establish acceptance. This is not a generic OTR reader.

### Fixed

- Preserve distinct native Allure case identities across unambiguous result files while retaining legacy merging for ambiguous, flaky, and oversized groups.
- Compare uncounted JUnit wrappers' declared suite totals with the testcase rows those suites own, while retaining explicit root totals and all observed rows for baseline checks.
- MCP explanations of fresh results now honor the configured minimum evidence level, so they no longer report an E2 pass when the gate requires E3.
- Show wrong-build criterion counts in saved HTML run summaries when present, and clarify the revert receipt reader’s changed-source file coverage check.
- Warn about unsupported native TestNG XML and the evidence limits of its legacy JUnit exporter.
- Validate contributor DCO sign-offs in the actual Git trailer block rather than matching message prose. Link the observed CLA consent comment in the check summary and clarify the existing contributor signing steps, without changing the agreement or representing a comment as a cryptographic signature.

## [0.6.1] - 2026-12-25

### Fixed

- Make release verification exercise the unstamped fallback and the exact stamped commit independently, without weakening the SHA pin or publication checks.

## [0.6.0] - 2026-12-25

The GitHub v0.6.0 tag is retained. That release did not publish to npm because the stamped-build test verification stopped before packaging; v0.6.1 is the corrected release and contains the changes below.

### Breaking

- Revert-check receipts now use version 2 and record observed tagged failures. Re-run version 1 receipts with 0.6.0; consumers of the exported receipt types must support version 2 and the `inconclusive` status. Missing or incomplete results no longer establish revert coverage.
- `okproof draft --runner node` now writes `tests/okproof-<issue>.test.mjs` so Node 20+ can discover the JavaScript stub without a TypeScript loader. If scripts expect the old `.test.ts` path, update them or set `--tests-out` explicitly. Other runners are unchanged.
- Generated Playwright workflows now use retry-aware CTRF output from the okproof reporter, leaving other configured reporters intact. Before using a newly generated workflow, install okproof as a dev dependency and add its reporter as described in the Playwright recipe. Existing workflows are not overwritten.
- Quarantine expiry now rejects impossible calendar dates and timestamps without an explicit time zone. Add `Z` or an explicit offset to a timestamp rather than relying on the runner's local time zone. Valid `YYYY-MM-DD` expires at the end of the UTC day as before.

### Added

- Document native Bats TAP/JUnit commands and the limits of assertion evidence.
- `okproof coverage-diff --branches` reports changed branch outcomes separately from lines. Use `--min-branches <percent>` to also require a branch threshold; missing branch data does not pass it.
- `okproof <command> --help` (or `okproof help <command>`) prints the usage of that command only, instead of reading `--help` as an argument.
- `okproof coverage-diff --base <ref> --lcov <file> [--min <percent>]` lists the source lines a pull request added or changed that the test run did not execute, from any LCOV report, and fails below the minimum (default 100%). See docs/coverage-diff.md.
- Doctor reports known problems with an explicitly configured browser path and makes clear that finding a candidate does not verify that it can launch.
- Add versioned JSON output to okproof doctor with stable check IDs, severity, status, category, and remediation.
- `okproof draft --issue <n> --issue-body <file> [--runner vitest|jest|playwright|node|pytest]` writes the proof file from the issue's acceptance criteria (checkboxes, or plain bullets under an "Acceptance criteria" heading) with stable ids, and one failing, tagged test stub per criterion. It never overwrites an existing file. See docs/draft.md.
- `okproof export --format csv|xray|stats <ledger.json|dir>...`: a traceability matrix CSV for audits (formula cells neutralised), an Xray JSON test-execution import with optional Jira requirement keys, and the proof rate per folder of ledgers (for example one folder per agent). See docs/export.md.
- `okproof gate --base <ref> --changed-only` judges only the issues a change touches (changed proof files, tags in changed tests, linked issues); the criteria and tamper checks still cover the whole folder, and a change that touches none of them is judged in full.
- Show manual evidence expiry dates and configurable advisory renewal reminders in manual checks and gate notes.
- `okproof mcp` now sends MCP tool annotations: the five tools that only read are marked `readOnlyHint`, and `okproof_ingest_junit`, `okproof_add_criterion` and `okproof_verify_findings` are marked as writing, so clients can distinguish read-only tools when applying their own approval policy.
- `okproof export --format metadata` produces a JSON proof summary without criterion text, test names or paths. Use `--preview` to see what the summary includes before exporting. The existing CSV, Xray and stats formats remain available.
- Add a shareable, offline HTML walkthrough of a blocked acceptance gate, generated from a reproducible fixture and real CLI output.
- Retain bounded observed Playwright retry histories in ledger JSON and the opt-in reporter CTRF metadata, without changing evidence grades.
- Publish draft version 1 Acceptance Proof Record conformance fixtures and verify them against the public ledger reader in CI.
- Ship an opt-in pytest module that records per-case acceptance markers and explicitly supplied build identity in JUnit without changing assertion evidence.
- Generate explicit pinned Python setup and editable pytest dependency installation in both init workflow templates.
- Add an opt-in maintainer benchmark for proof parsing, result ingestion, mapping and source lint, with reproducible fixtures and advisory baseline comparison.
- `okproof sync --from` reports skipped and unrecognized requirement blocks with their source lines and reasons. `--strict-import` refuses a sync that would omit unrecognized blocks, without changing supported IDs.
- `okproof_status` takes `json: true` and answers with `{ done, met, total, todo, warnings }`: one todo item per unmet criterion with its verdict, the action to take and the tag, so an agent can work through the list and call again until `done` is true.

### Changed

- Update the pinned Node setup action to v7.2.0 across CI and generated workflows.
- Show existing incomplete-run advisories in the check summary without changing the gate result.
- Publish the agent-readable documentation index and full text on the docs site, and clarify verdicts and optional attestations in the short index.
- Include the official documentation homepage in the MCP Registry manifest and validate that it matches npm metadata.
- Document the reviewed release-only SemVer decision, require canonical stable release tags and refuse GitHub prerelease events.
- Pin the manual split-trust workflow example to an immutable okproof release and clarify how to keep the pull request checkout separate from the trusted Action.
- Make static proof pages and reports easier to navigate with a keyboard and assistive technology. Add section links, named scrollable tables, scoped headers and a text label for criteria absent from a run.
- Lead saved HTML reports and CI summaries with verdict counts and the criteria that need attention, while preserving the full evidence tables.

### Fixed

- `gate --base` reads the base proof files, the proof side files and the test files it checks for retagging with one `git cat-file --batch` call instead of one or more git processes per file, which matters for large proof folders, especially on Windows.
- Reuse delimiter and block boundaries when linting Ruby, PHP and Rust tests, reducing repeated scanning on large or incomplete sources without changing test recognition.
- Reject ignored check directories and issue selectors before reading proof files.
- Show help for every supported CLI command, including page and harden, without running the command.
- Wait for pending CLI output before exiting so large JSON documents and diagnostics remain complete when piped to slow consumers. Command-specific exit codes are unchanged.
- A test title from `mapping.json` is printed without control characters or line breaks, and the incomplete-run warning reaches stderr when a caller (matrix, review, MCP) gives no reporter.
- Count actual bytes toward combined buffered and streamed result budgets, with a diagnostic for the file that exceeded the limit. Single large streamed JUnit and CTRF files remain supported.
- Reject explicitly missing values consistently in verify, check and manual check.
- Treat JUnit testcases reported as disabled by CTest as skipped, not passing evidence.
- Accept a leading UTF-8 byte-order mark in CTRF completeness checks, consistently with outcome parsing.
- Print CTRF-specific fresh-result and optional local-ledger guidance when initializing a CTRF project.
- Make decision and report guidance accurately reflect recorded assertions and manual evidence.
- Explain how to diagnose a passing but not-differential assertion using a representative counterexample.
- The Docker image pins the SHA-512 of the published okproof 0.5.0 tarball, so it builds again.
- Reject invalid doctor arguments instead of silently running diagnostics on the default configuration.
- Recognize an explicit gate base option in doctor workflow diagnostics.
- Link the documentation index directly from the homepage navigation, separately from the reference.
- Prevent draft destination errors from stranding new proof files, and validate runner-specific output options.
- Expose the existing strict assertion option and its compatibility behavior in result-based command help.
- Explain met criteria using the recorded assertion evidence without claiming that unknown counts or static lint prove runtime assertions.
- Explain manual evidence accurately and apply the existing manual-evidence opt-in when CLI or MCP explanations rebuild from results.
- `explain` now withholds a known-stale saved ledger verdict and directs users to rebuild it, matching the gate.
- Validate explicit export option values before reading ledger inputs; reject requirement-key outside the documented Xray format.
- `mapping.json` now uses an indexed lookup instead of scanning the mapping entries for each test result. Commands that do not need the verifier, browser driver or MCP server no longer load them.
- Clarify that MCP finding confirmation can be quote-only and does not establish a reproduced claim.
- The homepage and quick start now guide a new project from initialization to a local HTML proof report.
- Lead generated agent guidance with the fresh result-based gate and status calls; explain when a persisted local ledger is needed.
- Expose detected incomplete-run warnings in gate JSON without changing verdicts or duplicating the human warning.
- Clarify that saved reports and proof-page history use the supplied ledger order, not timestamp chronology.
- `okproof init --hooks` now protects proof files from NotebookEdit too: the hook matcher is `Edit|Write|MultiEdit|NotebookEdit`. Re-running `okproof init --hooks --yes` widens the matcher an earlier version wrote.
- Report partial or blocked hook installation accurately when existing user-owned scripts are preserved, and restrict removal guidance to managed files and settings.
- Ctrl-C or a cancelled CI job (SIGINT, SIGTERM) now removes the temporary git worktree, stops the test command's processes and closes headless Chrome before exiting with 130 or 143. A worktree an earlier interrupted run left registered no longer blocks the next run.
- On Windows, closing Chrome now ends its child processes too, and the temporary profile folder is removed with retries.
- Show the Action’s default strict assertion, relevance, and source-lint settings in the local JUnit initialization guidance.
- Correct the documented limits of source lint and browser probes, and clarify model-free E3 evidence and CI binding.
- Keep automatic format routing consistent for large CTRF and recognized buffered-only JSON reports.
- Show recorded assertion provenance and manual evidence in the shared ledger and PR evidence table.
- Keep distinct ledger folders separate in statistics and disambiguate their run labels in reports, pages and exports.
- Reject malformed saved legacy assertion provenance with a clear ledger diagnostic before rendering.
- Reject invalid standalone lint flags and scan paths, and report valid explicit test selectors with no matching files in text and JSON.
- Enforce the 1,000-record limit consistently when adding or reading manual evidence, with a clear diagnostic instead of a partial history.
- Distinguish ignored manual histories without a matching readable proof from an empty manual check. Evidence selection is unchanged.
- Resolve relative manual signing key paths from the invocation directory, including paths containing spaces.
- Distinguish missing test titles, missing source-file metadata, and different files in unmatched mapping diagnostics. Matching and evidence rules are unchanged.
- Give saved matrix HTML named issue tables, scoped headers and keyboard jump links without changing verdicts or output policy.
- Use consistent bounded proof and ledger reads across the gate and MCP status.
- Explain skipped-only blocking evidence correctly in MCP status next steps.
- Distinguish unknown assertion counts from recorded zero counts in MCP status remediation guidance without changing evidence policy.
- Clarify suite-relative mutation labels and per-criterion kill attribution without changing mutation verdicts or policy.
- Write Node JUnit reports directly in the onboarding examples so shell redirection cannot re-encode them.
- Report named OpenSpec scenarios that have no supported step list items before strict import can write a proof.
- Preserve literal test names in one-title-per-line test manifests so valid results match when using `gate --tests-list`.
- Describe a proof baseline as unconfirmed, rather than changed, when no matching base is attested; retain the next step when a match is supplied.
- A proof file saved with a byte-order mark (common on Windows) now parses. Before, it failed, and at the base of a pull request it was skipped, so removing its criteria went unreported.
- Wrap long run labels when printing proof history so typical histories retain visible verdict columns.
- Show differing recorded criterion wording beside historical verdicts on saved proof pages, without rejudging the evidence.
- Keep full ledger SHA-256 digests readable when printing a proof page to paper or PDF.
- Keep the website installation pin and structured version anchored to a reviewed published stable version until the next release is verified.
- The generated reference preserves older section links and renders the definition-of-done disclosure.
- Retain the exact tested tarball, SBOM and attestation before npm publication, with attempt-specific artifact names so retries preserve earlier verification assets.
- Recognize verified checkout path aliases in review, test suggestions and LCOV coverage without guessing file identity. Send portable keyboard events without inventing platform-native key codes.
- Clarify assertion evidence, reporter setup and contributor guidance; unattended gate examples now require fresh results.
- Show recorded assertion-origin labels in saved HTML evidence tables, using the same conservative wording as ledger Markdown.
- Keep saved HTML reports readable when printing to paper or PDF from a dark-mode browser.
- Keep saved report column headings and verdict words readable by scrolling wide tables locally instead of breaking fixed words into fragments.
- List supported result formats in gate and ingest help and the existing candidate cap in suggest help.
- A CTRF or results file that starts with a byte-order mark is now read instead of refused.
- A CTRF test entry that is not an object is refused with the index of the entry, instead of a type error; a name that is not a string no longer crashes ingest.
- A results path that is not a regular file (a folder, FIFO or device) is refused instead of being read.
- Leave observed retry history unknown when explicit CTRF retry counts disagree, without changing the verdict.
- Show the existing base-tip fallback warning in reviewer tables and JSON when a clone has no merge base.
- Review reports now match test source lines by file and title, recognize absolute paths inside the checkout, and report unknown change status as unavailable rather than unchanged. The JavaScript review API resolves relative proof directories, results, and scan globs from its configured working directory.
- Show recorded local sync digests and local proof match status in reviewer Markdown, explicitly without checking the live source.
- Compare only direct proof files when the explicitly selected proof folder is the repository root.
- Correct source-lint command examples and distinguish the CLI flag from Action and environment automatic lint settings in runner recipes.
- Keep saved report assertion provenance and skipped-test next steps consistent with recorded evidence.
- Show recorded partial-criterion counts in saved report run tables and prioritize complete-results rerun guidance for partial criteria.
- Show recorded incomplete-run advisories in saved HTML reports and proof-page histories, even when criteria are met.
- Resolve a file-based test-count baseline once per sharded results run instead of rereading it for every shard.
- Explain when skipped tagged tests block a criterion without reporting that an assertion failed. Skips still block the gate.
- Preserve Spec Kit scenario IDs when a numbered story heading only changes whitespace.
- Keep long artifact filenames and issue titles readable on narrow saved reports and proof pages without widening the whole document.
- Reject non-object test entries in streamed CTRF reports with their entry index, matching buffered CTRF handling.
- Avoid duplicate native-report and source suggestions consuming the candidate limit when their file and title identify the same test unambiguously.
- Preserve the original sync invocation in drift recovery guidance instead of suggesting an incomplete command.
- Every GitHub API request now times out (30 s by default, `OKPROOF_HTTP_TIMEOUT`), and a request GitHub rate-limited (429, or 403 with `retry-after`) is tried once more; a read is also retried after a 5xx. A hung connection no longer holds the job until the runner limit.
- Every git command now times out (600 s by default, `OKPROOF_GIT_TIMEOUT`) with a message naming the command.
- `okproof verify` model requests time out after 300 s by default (`OKPROOF_MODEL_TIMEOUT`) instead of the SDK default of ten minutes.
- `okproof mcp` answers a tool call that runs past 900 s (`OKPROOF_MCP_TOOL_TIMEOUT`) with an error, so later calls are not blocked, and the server stops when its client goes away.
- When the pull request comment cannot be posted, GitHub Actions now shows a warning annotation, so an older comment is not mistaken for this run's result.
- Distinguish missing assertion counts from recorded zero and nonqualifying evidence in gate and explain remediation.
- Show the existing full verify-findings command options in public CLI help.
- Recognize explicit VSTest abort diagnostics in failed TRX summaries as incomplete-run evidence.
- Reject ambiguous Xray execution exports with mixed revisions or repeated criterion definitions, without changing other export formats.

### Security

- Harden evidence verification against invalid results and claims.
- TAP: a `# SKIPPED` directive (TAP::Parser reads any word starting with SKIP as the directive) counted the test as passed. It is skipped now.
- CTRF: a passed test with earlier attempts in `retryAttempts` counted as a clean pass. It is flaky now.
- Cucumber JSON: a failed `before`/`after` hook written beside the steps (Cucumber-JVM, Ruby), on the scenario or on a step, was ignored. The scenario fails now.
- A run that looks incomplete (a truncated JUnit file, a summary or TAP plan with more tests than listed, `Bail out!`, `--baseline`, a Jest test file that crashed, a TRX run VSTest reports as aborted) was silent when every criterion was met. `gate` and `ingest` now print `warning: the test results look incomplete: ...`.
- A new `mapping.json` entry attaching a criterion to an existing test bypassed `--require-new-tests-for-new-claims` and was not listed. With `--base` the gate now lists each mapping claim added since the base, and the policy fails it (tag the test in its source instead).
- Removing or changing `holdout.lock.json` in a pull request was not flagged. The criteria guard now treats it like a quarantine change (`okproof-criteria-change` approves it).
- The tamper check missed an assertion taken out of a one-line test (`test('x', () => { assert(...) })` rewritten without the assertion). It now notes "fewer assertions" for that file.
- A test title with control characters reached the JSON `warnings` of a dangling tag raw; they are replaced now.
- Release: `v0` moves only after the npm publish and the signed release assets both succeed, and a new **Repoint major tag** workflow points `v0` back at an earlier release. The suite also runs on the stamped build that ships, the publish job uses the npm bundled with Node 24 instead of installing one, and Dependabot now covers the Docker, Cargo and pip launchers.
- Reject missing or blank required CLI option values before command dispatch.
- A line break in a JUnit `classname`, `file` or suite, or in a CTRF `filePath`, suite or attachment path, is now replaced with a space, so a results file cannot start a workflow command line in CI output.
- `tamper-check`: a `.gitattributes` line such as `*.spec.ts -diff` no longer hides test changes. The diff is read as text, and a test file git still shows as binary fails the check.
- `tamper-check`: test and snapshot paths that git quotes (they contain `"`, `\` or a control character) are now unquoted, so changes to them are inspected.

## [0.5.0] - 2026-12-19

### Added

- `okproof init --hooks` writes Claude Code hooks (a `Stop` hook that blocks finishing while `okproof gate` fails, a `PreToolUse` hook that blocks edits under `.okproof/`) and merges them into `.claude/settings.json` (existing files only with `--yes`); `okproof_explain` MCP tool (read-only). See docs/agent-hooks.md.
- `okproof tamper-check --base <ref>`, and `okproof gate --base` runs it too: fails on a test deleted, `.skip`/`.only` (and `xit`, `fit`, `@Disabled`, `@pytest.mark.skip` and similar) added, a snapshot file rewritten, or a `process.exit(0)`/`sys.exit(0)` added; warns on fewer assertions. A test moved to another file is not reported; renaming its title is reported as a removal. More than 500 changed test files fails the check, since the rest cannot be inspected. The Action's `tamper-guard` input (on by default) and the `okproof-test-change` label as a reviewer's override; `--allow-test-change`, `--skip-tamper-check` and `--skip-criteria-check` on `gate`.
- `docs/assertion-proof.md`: what counts as an assertion, runner by runner (reporter, Playwright JUnit, CTRF, JUnit, lint), what happens when the count is unknown, and the limits.
- `okproof matrix --results <file|glob>... [--dir d]... [--json] [--html <file>] [--report-only]`: a repository-wide view of every criterion in every proof folder, unmet ones first. Exits 1 when any criterion is not met.
- `okproof sync --from ears|openspec|speckit|spec`: criteria with stable ids from a requirements or spec file (EARS acceptance criteria, OpenSpec scenarios, Spec Kit requirements and acceptance scenarios, or a plain MUST/SHALL list), with `--check` drift detection. See docs/spec-adapters.md.
- `--results` reads Allure results (`allure-results/*-result.json`, or the folder itself) and `--format allure` names the format (issue #36).
- New documentation: recipes for Playwright, CTRF and JUnit-producing runners (`docs/recipes/`), criterion-quality guidance, a privacy statement for what `verify` sends to a model, known limits of the gate, a split-trust workflow template (`docs/workflows/split-trust.yml`, `docs/split-trust.md`), a draft Acceptance Proof Record specification (`docs/spec/`), a pilot plan, an adopter due-diligence checklist, a succession plan, an SBOM and licence policy, and `docs/open-points-status.md`, which tracks every open point from the reviews and where it is closed.
- `docs/environment.md`: every `OKPROOF_*` environment variable in one table, checked against the code by a test; `docs/ROADMAP.md`, `docs/adr/` (decision records), `docs/maintainer-actions.md` and `examples/agent-demo` (a skipped and an assertionless test that okproof blocks, no browser needed).
- SECURITY.md states fix-time targets and the disclosure window.
- Gate policy switches: `--require-base` (`OKPROOF_REQUIRE_BASE=1`) fails a run that has criteria but no `--base`; `--refuse-committed-ledgers` (`OKPROOF_REFUSE_COMMITTED_LEDGERS=1`) fails a run without `--results`. A committed ledger is reported as UNTRUSTED, and `okproof doctor` hints at the base.
- `okproof harden --replay` runs the live replay itself (Chrome, or an injected driver in tests) and refuses unless the bug is gone; `--runner node-test` writes a plain node:test file (docs/harden.md).
- `okproof harden <repro.json>` writes a reviewable Playwright test, tagged to the criterion, from a verifier repro whose bug is fixed (docs/harden.md).
- Results files above 50 MB are read as a stream when they are JUnit XML or CTRF JSON (up to 2 GB), without loading the whole file; TRX, TAP, Cucumber and Jest JSON keep the size limit (issue #42).
- `okproof lint` reads Ruby (RSpec), PHP (PHPUnit and Pest) and Rust test files: it finds tagged tests and flags those with no assertion or only constant ones (issue #38).
- `okproof manual add|check` and `gate --accept-manual` (or `OKPROOF_ACCEPT_MANUAL=1`): signed manual tester records for criteria with no tagged test; signed records count as E2, unsigned as E1 (docs/manual-evidence.md). Changing `.okproof/testers.json` in a pull request now needs the criteria-change override.
- A tag on a test with nested subtests is reported with the untagged subtests listed; `--tag-scope suite` hands the parent tag to `Parent > child` entries. JUnit reads an `assertions` property as the assertion count when the attribute is absent.
- `--override-requires-code-owner` (Action input `override-requires-code-owner`): the override labels count only when a code owner added them.
- Playwright JSON reports (`--reporter=json`, `--format playwright-json`) are read: a result counts as passed only when its expected status is `passed` and it passed; a retry-only pass is flaky. Jest JSON passes that needed more than one invocation are flaky.
- `okproof page` writes one static HTML proof page: criteria by run with the history of verdicts and the sha256 of every ledger (docs/proof-page.md).
- pytest markers attach a criterion: `@pytest.mark.okproof("7.1")` with a small conftest fixture is read from the JUnit testcase property, and `okproof lint` reads the decorator (issue #37).
- `okproof red-first` and `gate --require-red-first` (or `OKPROOF_REQUIRE_RED_FIRST=1`): a criterion test must fail on the base commit and pass on HEAD; E4 under the policy needs it; ledger entries gain `redFirst` (docs/red-first.md).
- With `--base`, the gate and `okproof review` list tests that existed at the base and gained a criterion tag in the pull request. The policy switch `--require-new-tests-for-new-claims` (`OKPROOF_REQUIRE_NEW_TESTS_FOR_NEW_CLAIMS=1`) fails such a test when only its tag changed. Adding a tag to a test is no longer reported as a removed test by the tamper check.
- `okproof sync --source markdown|json-export --ref <path>` reads an issue from a Markdown file or a Jira, Linear or GitLab JSON export; new `IssueSource` interface (docs/issue-sources.md). Holdout criteria: a hash-committed file read only at gate time (docs/holdout-criteria.md).
- Each release attaches an SPDX SBOM (`okproof-<version>.spdx.json`) written by `scripts/make-sbom.mjs` (`npm sbom`, no new dependency); the release fails if the SBOM lists anything besides okproof. The dependency-review licence deny list now covers the GPL, AGPL, LGPL, SSPL, BUSL and non-commercial families. The ruleset script lists the Windows Node 20, macOS and launcher checks.
- Optional advisory semantic auditor scaffold in packages/semantic-auditor (separate package, bring your own model) and a documented advice reader in the core (docs/semantic-auditor.md).
- The PR comment, job summary, HTML report and gate output always list tests that claim more than 2 criteria, with the count, whether or not a `--max-claims` limit is set. The gate result is unchanged unless a limit is set.

### Fixed

- The release workflow's MCP registry job waits until npm shows the new version before it publishes. npm takes a few minutes to show an upload, and the registry checks npm, so publishing straight away failed with "version was not found" (it did on 0.4.0).
- The semantic-auditor advice reader no longer throws when `audit-<issue>.json` does not exist.
- `okproof --help`, `-h` and `help` print the usage (one command per line) and exit 0; `--version`, `-v` and `version` print the version. Before, `okproof --help` exited 2, which also broke the Docker image's default command. `okproof check` and `okproof verify` now stop with exit 2 and "Unknown option --x" on a flag they do not know, instead of ignoring a typo.
- `criteria-diff`, `tamper-check` and the Action's `criteria-guard` no longer show changes made on the base branch as changes made by the pull request when the checkout is shallow (#45). The Action deepens the fetch until a merge base exists and warns if none is found; the CLI prints a note (and `comparedAgainst` in the JSON) when it has to compare with the base branch tip.
- A criterion whose text contains `[okproof:` is now an error (that is the tag a test carries, so it cannot sit inside a criterion), and `okproof sync` neutralises the sequence when it copies an issue line. A criterion ticked by hand (`- [x]`) is still ignored, and the gate now says so. The gate also warns when it is run without `--base`, because a criterion weakened after its tests were written is then not detected.
- `docs/json-output.md` lists all eight verdicts (`partial` and `wrong-build` were missing); `docs/editor-integration.md` no longer says no editor extension exists; the 0.3.0 and 0.4.0 release dates in CHANGELOG.md and CITATION.cff now match the tags.
- Playwright `test.fail()`, `test.fixme()` and `test.skip()` tests are no longer credited as proof. With `--lint`, a tagged JUnit pass whose test source carries one of these calls (conditional or not) is withheld with a reason; the okproof Playwright reporter does not credit a test Playwright expected not to pass.
- Review follow-ups: the evidence-file guard compares git objects at HEAD, so a file the job wrote during the run (the differential step's diff-<n>.json) is not flagged and a committed symlink or huge file is never read; the split-trust gate gives okproof the checked pull request head as OKPROOF_RECORDED_COMMIT, so results that do not record a commit are not judged against the default branch; saved verify files keep assertionsPassed and backedBy; okproof matrix reports every proof file the ledger builder skips (oversize, symlink), not only files that do not parse.
- `okproof gate` no longer fails with ENOENT when the proof folder has no holdout.lock.json.
- The `okproof init --hooks` protect hook now also blocks `NotebookEdit`, and sees through Windows path tricks (trailing dots and spaces, `::$DATA` and `::$INDEX_ALLOCATION` suffixes, 8.3 short names), symbolic links into `.okproof/`, and custom proof folders named in `OKPROOF_PROOF_DIRS`. The Stop hook runs `npx` from an empty temporary folder so a project `.npmrc` or local install cannot change which okproof runs. `init --hooks` no longer reuses an existing hook script with other content (it keeps it, reports it and adds no settings entry), and the CODEOWNERS tip names `quarantine.json`. `docs/agent-hooks.md` lists every case where the hooks fail open.
- `okproof init` refuses to write through a symbolic link (AGENTS.md, CLAUDE.md, .mcp.json, .github, .claude, the workflow and hook files) and strips line breaks and control characters from `--title`, so it stays one heading line.
- Committed ledger files are now validated before anything trusts them. The gate, `okproof report`, `explain` and the trust checks reject a ledger that is not an object, has a non-array `entries`, a null or id-less entry, an unknown verdict, an evidence level outside E0 to E4, oversized lists or strings, or a `proven` flag that disagrees with its own entries (for example `proven: true` beside a failed criterion). The gate reports such a ledger as a problem naming the file and fails; it no longer crashes or silently skips it. Ledgers now carry `"schemaVersion": 1`; older ledgers without it still validate, and a newer version is refused with "upgrade okproof". `validateLedger`, `parseLedgerText` and `VERDICTS` are exported.
- `okproof lint`: a second tag in the same test title (`test('a [okproof:1.1] [okproof:1.2]', ...)`) belongs to that test again and no longer starts a subtest of its own.
- `okproof gate` no longer stops with ENOENT when the proof folder has no `holdout.lock.json`.
- TRX results are read when the attributes are camelCase (`testName`, `className`), as Visual Studio writes them.
- `okproof lint` no longer takes quadratic time on a Python `assert` followed by a long run of blanks (the trivial-assert pattern now matches each run of blanks one way), and Python lines are capped at 20,000 characters.
- `okproof lint` treats a subtest written inside a test (`t.test(...)`, `t.it(...)`, `test.step(...)`) as its own test: its tag claims only that subtest, and one tag on the parent no longer covers every subtest, so a criterion whose test is a subtest is no longer reported untested. A `quarantine.json` entry that matches no flaky test in the results is reported instead of silently doing nothing.
- MCP: git and repro commands used by `okproof_verify_findings` and `okproof_status` no longer block the server (async).
- MCP: `okproof_status` and `okproof_explain` take `results` as exactly one path inside the working directory. A value with line breaks, NUL or glob characters is refused, so it can no longer open files outside the folder or quote their content in an error. `format` is limited to `junit` or `ctrf`. Requests past 64 waiting now get JSON-RPC error -32000 "server busy" instead of growing an unbounded queue.
- Ledger and proof writes (`okproof ingest`, `okproof_ingest_junit`, `okproof_add_criterion`) refuse a symbolic link at the file instead of overwriting its target.
- The MCP tools `okproof_status` and `okproof_explain` judge by the same policy as the command line and the Action (minimum level, strict assertions, tag scope, quarantine, required issues, all read from the `OKPROOF_*` variables) and report the policy they used with every verdict, so an agent sees the verdict CI will give. `okproof_ingest_junit` goes through the shared results path (CTRF as well as JUnit, size caps, tag scope, quarantine, minimum level) instead of its own reader. A malformed `OKPROOF_REQUIRE_ISSUES` is reported rather than swallowed.
- Paths with non-ASCII characters: git quotes them unless -z is used, so the criteria guard (the evidence-file check and the base proof listing) and the verify-findings --base scope filter now read NUL-separated paths. A changed quarantine.json or a weakened proof in a folder such as packages/cafe-with-an-accent/.okproof was not seen before.
- Criterion text, test titles and evidence in the ledger comment are flattened to one line and escaped (HTML, mentions, backticks, link and image brackets), with or without an evidence link, and the linked-proof Action step encodes file names in workflow command messages so a pull request cannot inject commands.
- Parser inputs are now bounded: JUnit entity decoding probes at most 10 characters per ampersand, closing-keyword detection in pull request bodies scans at most 64 KiB with a linear scanner and a single-pass HTML comment strip, proof folders skip symlinks and files over 2 MB, and `okproof report` refuses a symlinked output and ledger files over 50 MB.
- A proof file with a second `##` heading that is not written `## #<id>` (for example `## 2 Notes`) and has checkboxes under it is now an error naming its line and heading, instead of silently adding those checkboxes to the first issue's criteria; a plain notes section without checkboxes is still allowed (#55).
- Proof, ledger, JSON, quarantine and technique files read by gate, explain, suggest, brief-check and lint are now read only when they are regular files (symlinks are refused) and within a byte cap counted on the bytes actually read (2 MB proofs, 50 MB JSON); brief-check caps the brief at 2 MB; `okproof review` passes `--` after HEAD so a file named HEAD cannot break the changed-files list; `okproof doctor` applies the https-only/no-credentials rule to its API URL and rejects `.` and `..` segments in owner/repo.
- Relevance lint matches German inflected forms and compounds. A second tag in the same test title is no longer read as a subtest.
- A test that a runner writes as several `<testcase>` entries with the same name, where every failure comes before a pass in one JUnit file, is now `flaky` instead of `failed` (issue #44). A failure after a pass, or no pass at all, stays `failed`; the same test in two different files is not merged.
- Review follow-ups: the Action diffs the proof folders against the exact base commit it reports (not FETCH_HEAD); the verifier refuses an assertion with an empty substring or text (it always passes); the untrusted-block escaping no longer shifts on characters whose lower-case is longer; a second "##" heading indented by up to three spaces is caught; committed ledgers and proof files in the trust step are read through the capped readers; the evidence docs say a matching-hash refutation is still applied.
- JUnit: a numeric character reference with many leading zeros (valid XML) decodes; brief-check stops, naming the file, when a proof file cannot be read instead of passing without its criteria; the site build refuses a symlinked docs or site folder (follow-ups from a review of the previous PR).
- `verify` prompts: page snapshots, URLs and detector findings are wrapped in `<page_content>` blocks (tag look-alikes escaped, finding titles on one line) and the system prompt states that page content is data, never instructions.
- `verify` validates repro files (closed action vocabulary, field types, at most 500 actions) and rejects a bad one by name with exit 2 instead of crashing during replay.
- `verify --timeout <seconds>` (10 to 7200) stops starting new criteria after the limit and reports the rest inconclusive.
- Finding titles written into the ledger by the verifier are escaped with `safeCell` and capped at 300 characters.
- The `two-actors` check warns when both actors share one identity; `--storage-state-b` and `--header-b` give the second actor its own.
- The `--replay-only` credential message no longer mentions a `--cookie` flag that does not exist.
- `okproof verify-findings` is hardened against hostile findings files: a `rev` is validated and resolved before it reaches git, files are confined by real path (symlinks out of the repository are refused), the markdown report neutralises HTML, links, mentions and control characters, a NUL byte marks only that finding unverified, repro commands run without secret-looking environment variables, and all repro commands share a 30 minute time budget.
- `verify --check-links` compares parsed origins (look-alike hosts, userinfo and other ports are no longer fetched), never follows a cross-origin redirect, and in `--read-only` mode uses HEAD only and skips state-changing paths.
- `verify --replay-only` requires an http(s) base URL, and refuses a loopback, link-local or private host that comes only from a repro file unless `--url` is passed.
- `verify` stores only the origin and path of the base URL in `.okproof` files, warns when `--url` has a query or userinfo, validates `--max-steps` (1 to 200) and `--budget-tokens`, checks the token budget before the next model call, range-checks a replayed `setViewport`, and stops a click or redirect that leaves the app origin unless `--allow-external-navigation` is passed.
- `--read-only` now also refuses Enter inside a form and buttons named Confirm, Yes, OK, Place order, Checkout or Submit.
- The browser driver gives every DevTools call a 60 second timeout and caps each problem log at 500 entries.
- The VS Code extension no longer stops refreshing CodeLens and diagnostics when a cloned repo holds a malformed ledger (null entries, wrong types): every shape is validated and bad pieces are skipped, and refresh and the file watchers can no longer reject unhandled. Proof and ledger files over 1 MB are skipped, ledger verdicts outside the known words show as "unknown", and definitions reuse the file Uri from the workspace search. The extension now declares no support for virtual workspaces and full support for untrusted ones (it executes nothing from the workspace).

### Breaking

- An evidence file (`verify-<n>.json`, `diff-<n>.json`, `revert-<n>.json`) that is committed to the branch, lacks the proof file's `criteriaHash`, or lacks the CI run stamp no longer counts as evidence, so a repository that committed such files will see criteria fall back to E2 until the verifier or the differential step runs in CI again. Hand-made `verify-` files are ignored and reported. Migration: re-run the verifier and the differential step in the pull request job and commit nothing under `verify-*`, `diff-*` or `revert-*`.
- Committed ledgers are validated: a ledger that is malformed, has an unknown verdict or level, or whose `proven` disagrees with its entries is a gate failure that names the file, where before some of these crashed or were skipped. Ledgers written by okproof carry `"schemaVersion": 1`. Migration: rebuild ledgers with `okproof ingest`; do not edit them by hand.
- `okproof check` and `okproof verify` reject a flag they do not know (exit 2) instead of ignoring it, so a script with a misspelled flag that used to run now fails. Migration: run `okproof --help` and fix the flag.

### Changed

- `okproof attestation verify` pins the signer workflow and source ref the ledger records (run.workflow, run.ref) by default; `--no-pin` turns it off. Ledgers now record both.
- `okproof attestation verify` takes `--signer-workflow` and `--source-ref` to pin the workflow file and ref that signed, reads the attestation whose subject is the ledger you pass, passes the file after `--`, and fails when the ledger's own `proven` disagrees with the signed predicate. The header comment no longer claims more than `--repo` checks.
- Changelog fragments: each change adds a small file to `changelog.d/` instead of editing `CHANGELOG.md`, so pull requests no longer conflict on it. `node scripts/changelog.mjs --release` moves them into Unreleased at release time, and CI checks they are well-formed.
- CI: checkouts no longer persist the token in `.git/config` (ci, codeql, dco); the DCO check requires a `Signed-off-by` that matches the commit author or committer; the Action self-test re-runs when an override label is added or removed.
- The changelog has a `breaking` fragment category (a **Breaking** section with the migration step), and RELEASING.md states the deprecation policy: what is public, a deprecation window of two minor releases before removal until 1.0, and the per-format stability of the proof file, the ledger and the draft files.
- The README is now a short entry page. The reference sections moved to `docs/` (proof files and the gate, results and runners, evidence levels, weak tests, differential proof and revert check, reviewing and sync, the GitHub Action, the browser driver and verifier); the section anchors in the README that moved are now links on those pages.
- `okproof doctor` warns when the workflow checks out with depth 1 while the criteria guard is on (the guards compare with the merge base, which a depth-1 checkout does not have). Use `fetch-depth: 0`, or let the Action deepen the fetch.
- `okproof sync` reads the GitHub issue through the `IssueSource` interface (`githubSource`) instead of calling the fetcher directly; behaviour is unchanged. The Markdown and JSON-export readers refuse files over 1 MiB and non-regular files.
- A committed ledger entry at E3 is credited with E2 unless a valid verify, diff or revert file backs it now. Evidence that lint upgraded from unknown to asserting is recorded as `lint-upgraded` in the ledger, and `--exclude-lint-upgraded` (`OKPROOF_EXCLUDE_LINT_UPGRADED=1`) stops it lifting E1 to E2.
- Pinned dependencies (OpenSSF Scorecard): the Docker image installs the npm tarball only after its pinned SHA-512 matches, and the release workflow checks the `mcp-publisher` archive against a pinned SHA-256 before the signature check.
- The point-in-time audit reports were removed from the repository root (the current review is docs/security-audit-2026-12.md). CI now builds the Rust and Docker launchers, checks that `llms-full.txt` is current, runs on macOS and on Node 20 for Windows, and a test checks that the launcher, CITATION and CHANGELOG versions match `package.json` and that the packed tarball stays small. The npm publish step uses trusted publishing (OIDC) when no token is configured.
- Repository scripts: `pages.yml` uses the same pinned checkout as the other workflows without keeping the token; `timestamp-release.ps1` pins the signing workflow when it verifies the tarball; `pack-smoke.mjs` runs the packed CLI with an allowlisted environment; the site build skips symbolic links under `docs/` and `site/`.
- The package root no longer re-exports internals (ScriptedModel, SYSTEM_PROMPT, TOOLS, the CDP client, probes, detectors); import them from okproof/verify or okproof/driver.

### Security

- A pull request could lift any criterion to E3 by committing a two-line `diff-<n>.json` or `revert-<n>.json` (the criteria hash is a plain sha256, and it was optional for those two files) without running a verifier. Now every `verify-`, `diff-` and `revert-<n>.json` must carry the proof file's `criteriaHash`, and in GitHub Actions also a `produced` stamp (`runId`, `runAttempt`, `repository`, `sha`) that matches the reading job's run id and attempt, so a file committed to the branch supplies no evidence. okproof now writes the stamp itself. `readAdversarialDetailed` returns the list of ignored files with the reason. The criteria guard (`criteria-diff`, and the gate with `--base`) now also flags a pull request that adds or changes `verify-`, `diff-` or `revert-<n>.json`, changes `quarantine.json`, or removes or changes a `repro/<id>.json`; the `okproof-criteria-change` label approves it. See `docs/adversarial-evidence.md`.
- The browser driver talks to Chrome over --remote-debugging-pipe by default, so no loopback debugging port is opened; the launch falls back to a port when the pipe cannot start, and `transport: 'port'` forces it.
- The release workflow now enforces "a vX.Y.Z tag on main" in the publish job itself (tag pattern and `git merge-base --is-ancestor` against `main`) before any test, build or publish step runs, instead of relying on the `npm` environment settings. It also publishes the exact tarball it attested, not a second pack of the same tree.
- `okproof init --workflow --split` writes a split-trust pair of workflows: `okproof-tests.yml` runs the pull request's own install and tests with a read-only token and no secrets, and `okproof-gate.yml` (a `workflow_run` workflow) downloads the results as data, checks the pull request identity against GitHub's record, and runs the pinned published okproof with the write token without ever running the pull request's code. The default single workflow is unchanged. See docs/fork-pull-requests.md.
- `okproof gate --tests-list <file>` (`OKPROOF_TESTS_LIST`) checks tagged results against the saved output of `npx playwright test --list` (or one title per line) and fails on a result that names a test the suite does not have.
- Test titles have their line breaks stripped before they reach workflow-command output (a title containing a line break could start a `::` command), and more output writers refuse a symbolic link at the target.
- The verifier no longer takes the model's word for a pass. A `held` verdict now needs at least one assertion (assert_text, assert_url or assert_no_problems) that passed during the run; `conclude holds=true` with none becomes `inconclusive` with outcome `unbacked` and the reason "the model concluded the criterion holds but no assertion passed, so nothing checkable backs it". The result records how many assertions passed and which. The criterion text is sent inside its own `<criterion>` block (a look-alike closing tag is defanged) and the system prompt tells the model it is data, not instructions, so text in a proof file or on the page under test cannot talk the verifier into `holds=true`.
- Replays of repro files that carry actor tags (`two-actors`) are origin-locked like every other replay: a `goto` to another origin, or to a `file:`, `about:` or `javascript:` URL, is refused, aborts the replay and is reported as REFUSED. Both replay paths share one check (`gotoOriginRefusal`), which also refuses URLs with embedded credentials.
- The Stop hook written by `okproof init --hooks` now shows criterion text and gate messages to the agent as quoted data (a data note, control characters stripped, 300 character cap, JSON quoting) instead of printing them raw as part of its "not done" instructions.
- `diff`, `revert-check` and `mutate` skip a file that is, or sits under, a symbolic link committed in the pull request (it would have been read or written outside the worktree), and their `git diff` calls no longer run a configured external diff or textconv filter. The Action drops symbolic links from the proof folder before it uploads ledgers.

## [0.4.0] - 2026-11-30

### Security

- `okproof_verify_findings` (MCP): repro commands in a findings file now run only when the person who starts the server passes `okproof mcp --allow-commands` (or sets `OKPROOF_MCP_ALLOW_COMMANDS=1`) and the agent asks for them. Before, the agent's own `allow_commands: true` was enough to run shell commands from an untrusted file.
- `okproof verify-findings --base` and the MCP tool refuse a base ref that starts with `-`; before, `--output=<file>` reached `git diff` as an option and wrote a file.
- Action: the E4 base comparison now covers every folder in `proof-dirs`. In a monorepo that used only `packages/*/.okproof` it compared a folder that did not exist and granted E4 even when a package's proof files changed.

### Fixed

- `parseProof` skips fenced code blocks and rejects a second `## #<id>` issue heading; before, an example checkbox in a fence became a criterion and a second heading was silently merged into the first issue.
- `okproof check --issue-body` reads the issue with the scanner `okproof sync` uses (code fences skipped, an "Acceptance criteria" section honoured), so the two commands agree.
- `finalize` (and so the Playwright reporter) treats a missing proof folder as nothing to do and skips one malformed proof file instead of failing every ledger.
- JUnit: a testcase with both `<skipped>` and `<failure>` is `failed`, not `skipped`.
- `okproof lint` finds Cypress `*.cy.*` files and files under `__tests__/`.
- The `init` workflow grants `checks: write`, so a fresh install gets the check run.
- The Playwright reporter reads tags on enclosing `describe` titles, reports evidence paths relative to the working directory, and writes no PR comment from a `--shard` run.
- The release workflow runs the tests before it stamps the release commit, so the stamped build is not run against tests that expect the placeholder.
- Docs: `docs/trust.md` on `--header` now matches the code (the app's own origin only); the MCP tool no longer claims a proof can never be weakened (the tools cannot, a direct edit can: use CODEOWNERS).

### Added

- Criteria-diff guard: `okproof criteria-diff --base <ref>`, `okproof gate --base <ref> [--allow-criteria-change]`, and the Action inputs `criteria-guard` (default on) with the `okproof-criteria-change` label as the reviewer's override. It fails on a removed or reworded criterion, a lowered evidence level, `pre` added, `{verify}` dropped, or a positional id that moved.
- `okproof review --results <file|glob> [--base <ref>] [--json]` and the Action input `reviewer-table`: one table of criterion, change, result, level, claiming tests (file, line, changed in this pull request) and flags. Reads files only.
- `okproof sync --table <heading> [--id-col ID] [--text-col Expected]`: criteria from a table of cases, with the case id as the stable id.
- A warning when a results file looks like Playwright's JUnit output, where a retried test is a plain pass.
- `packaging/`: thin launchers that run the npm package of the same version, so the `okproof` command is available from pip (`pypi/`), cargo (`crates/`) and a container image (`docker/`), and the name is not left free for someone else. The Python launcher is built, checked with twine and unit-tested; the Rust and Docker ones are not built in CI. Publishing is maintainer-run, after the npm release.
- `scripts/timestamp-release.ps1`: a maintainer-run script that checks a release tarball's attestation, anchors its hash with OpenTimestamps and attaches the proof to the release.
- docs/provenance.md: who made okproof and how to prove it (registry and release records), how to verify an official release (`npm audit signatures`, `gh attestation verify`), the name and logo policy, and what to do about a copy or a false ownership claim.
- `.editorconfig`, a maintenance and support policy in the README, a pre-1.0 status badge, and a weekly workflow (`stale.yml`, issues labelled `needs-info` only) that closes issues waiting on the reporter.
- docs/reviewing-prs.md (a read-only guide for reviewers), and the skill says what to do when the MCP tools are not connected.
- Several results files: `--results` takes repeated values and globs for `ingest` and `gate`; outcomes merge (file, classname, suite, name), the worst status and lowest assertion count win across files; ledgers record `results: [{path, sha256}]` and `run: {id, sha, timestamp}`.
- Monorepos: repeatable `--dir` and the Action's `proof-dirs` input; each folder is gated on its own ledgers, one comment section per folder.
- Check run: `okproof gate --checks` and the Action's `checks` input publish one `okproof` check run with annotations; a token that cannot write checks falls back to the job summary.
- Flaky verdict (not met, shown apart from `failed`) and `<dir>/quarantine.json` with `--allow-quarantined`.
- `--tag-scope suite`; lint reads Java, Kotlin and C# tests and warns about a tag only on a describe, suite or class.
- `--json` for `check`, `gate` and `lint`; `okproof explain <id>`; `okproof suggest` and the `okproof_suggest` MCP tool. See docs/json-output.md.
- Ingest and gate warn about tests that claim a criterion no proof file lists.
- README guides for runners and languages, and the Cypress per-spec `[hash]` recipe.
- `okproof gate --replays <file>` / `--require-replays`, and `verify --replay-only --json [file]`: a committed `repro/*.json` needs a passing replay from the same job; the Action has a `replays` input.
- `okproof_status` takes `results` (rebuild in memory) and shows run identity; it refuses "Done" when the ledger predates HEAD. Ledgers record `run: { commit, run_id, at }`.
- `okproof verify --dry-run`, `--read-only` (default when `CI=true`) / `--allow-destructive`, `--confirm 2of3`, `--concurrency`, `--check-links`.
- `ingest --require-issues` and `OKPROOF_REQUIRE_ISSUES`.
- `editors/vscode/`: a small VS Code extension (diagnostics for malformed and unknown `[okproof:id]` tags, CodeLens with claiming-test counts on criterion lines, go to definition from a tag). A separate package, not part of the npm tarball; its logic is tested from the root.
- `okproof revert-check --mutate [--max-mutants n] [--allow-survivors]`: deterministic mutation of the lines a PR changed, one test run per mutant in a temporary worktree. Criteria with surviving mutants are `weakly-covered` and fail the gate unless allowed. Writes `.okproof/mutate-<issue>.json`. See docs/mutation-and-revert-check.md.
- Optional tag text hash `[okproof:142.3#a1b2]` and `okproof tag-hash <id>`: the gate and `okproof lint` report a hashed tag whose criterion text changed. Tags without a hash are unchanged.
- `okproof sync --push` (opt-in): appends criteria only the proof file has to the issue body with a validated GitHub API PATCH; never edits or removes existing text.
- `okproof verify --concurrency <1-8>`: criteria run in parallel on the probe-first path, with a shared probe cache and one lazily made model; results, files and log keep criterion order.
- New verdicts `partial` and `wrong-build`. A results file that looks incomplete (fewer testcases than `--baseline`, an abort or truncation marker, a summary count that disagrees with its testcases, XML that ends inside a suite) makes criteria with no evidence `partial`, and a testcase cut off at the end of the file is no longer trusted as a pass. With `--expect-commit <sha>` / `OKPROOF_EXPECT_COMMIT` (and optionally `--expect-url`), results that name another commit, or none, make every criterion `wrong-build`. The Action sets the commit by default (inputs `expect-commit`, `expect-url`, `baseline`). See `docs/proof-first.md`.
- A "Decision" header on the ledger and PR comment: counts, the single blocking reason, and the criteria that still need a live check after deploy.
- Root-cause variants: confirmed failures are re-run with varied input, repetition, reload, back and forward, 375px width and offline-then-online, and the result is saved in the repro file as `variants`. `verify --no-variants` turns it off; `verify --replay-only --variants` re-runs them and reports a narrow fix.
- Sequence checks `n-records`, `two-actors` (two independent browser contexts) and `in-app-navigation`, run when a criterion's words match. `verify --no-sequences` turns them off. Driver: `src/driver/contexts.ts`, a `forward` action, and the `noFieldValue` check.
- `okproof verify-findings <file>` and the MCP tool `okproof_verify_findings`: check review findings against the code (confirmed, fixed, false-positive-suspect, outside-scope, unverified) with no model. See `docs/review-findings.md`.
- `okproof brief-check <brief.md> [dir]` and the Action input `brief`: compare a product brief's must/never/always/shall rules with the proof files.
- JSON schemas under `docs/schemas/`.
- Attested runtime: the Action installs the exact published `okproof` version of its own `package.json` from npm and checks it with `npm audit signatures` (input `runtime: published`, the default; `source` builds from the action folder for a ref that is not a release). `okproof init` pins the Action to a full commit sha.
- Signed ledgers: the Action input `attest` signs the ledgers with a Sigstore attestation (GitHub OIDC); `okproof attestation verify <ledger.json> --repo owner/name` checks one. `upload-ledgers` and `artifact-name` upload the ledgers and a static report as a workflow artifact.
- `okproof report [--out file.html] <ledger.json|dir>...`: one static HTML report from ledger files, with history when several are given.
- Issue provenance: `okproof sync` records a digest of the issue and of the proof file in one comment line, so the gate can say whether the issue or the proof file changed since the last sync.
- MCP Registry listing: `mcpName` in package.json, `server.json` at the repository root, `scripts/check-server-json.mjs` (run by the tests and `npm run smoke`), an optional `mcp-registry` release job (off unless the repository variable `MCP_REGISTRY` is `true`), and docs/mcp-registry.md and docs/mcp-directories.md. `server.json` is not shipped in the npm tarball.

### Changed

- A criterion whose tests passed only on retry is now `flaky` instead of `failed` (still not met).
- The job summary is written even when the pull request comment is off. Comments are cut at a table row with a "N more criteria" footer, and evidence links to the CI run.
- `buildLedger` indexes outcomes by claimed id: linear instead of criteria times outcomes.
- One run identity in every ledger: `run` carries both `commit`/`run_id`/`at` and `sha`/`id`/`timestamp` (same values); readers accept either set.
- A re-run on the same commit updates the existing `okproof` check run (found by name and head sha) and sends only annotations it does not already show, instead of creating a second run.
- Proof headings and checkbox items are scanned with plain string code instead of regular expressions that backtrack polynomially on long runs of white space (CodeQL `js/polynomial-redos`); accepted input is unchanged.

### Security

- Replay is origin-locked: a replayed `goto` to another origin is refused, `--replay-only` with credentials needs `--url` and refuses a repro recorded against another origin, and `--header` values are added to same-origin requests only (Fetch interception) instead of every request.
- A marked PR comment is adopted only when the token's own identity wrote it, so another user's lookalike comment cannot silence okproof.
- MCP: `okproof_add_criterion` validates before writing (and allows 20 adds per session); paths are resolved through symlinks; input lines over 1 MB are dropped; criterion and test text in tool output is shown as quoted data.
- On Linux as root, Chrome's `--no-sandbox` now prints a warning.

### Fixed

- One gate verdict everywhere: the PR comment, the Action `proven` output and MCP status apply the same linked-issue and file-name checks as `okproof gate` (`evaluateGate` options `requireIssues`, `checkNames`).
- Lint results are matched to runner outcomes by full test title (and file when known), not substring, so a weak `login` test no longer marks `login works` weak.
- The assertion heuristic counts call forms only, so a variable named `assertions` is not an assertion.
- The Node 22 requirement of the browser driver and verifier is reported clearly on Node 20.

### Docs and community

- Launch kit in `docs/launch/` (post, Show HN and Reddit variants, thread, 90-second demo script), all describing only what 0.4.0 ships.
- README: animated terminal of the real demo output (`docs/assets/demo.svg`) and the OpenSSF Best Practices badge. `scripts/make-assets.mjs` regenerates it and the 1280x640 social preview with okproof's own driver; see `docs/assets/README.md`. The roadmap no longer lists the revert check as unbuilt (it shipped in 0.3.0).
- `docs/bestpractices-answers.md`: draft OpenSSF Best Practices (passing) answers, with the maintainer-only items marked.
- `scripts/apply-rulesets.ps1`: maintainer script to apply the `main` ruleset (required checks, review count and code-owner review as parameters, `-DryRun`). `docs/maintainers.md` states the review policy, including that both maintainer accounts are one person.
- CODEOWNERS names `.okproof/`, `.github/`, `action.yml` and release files explicitly.
- `docs/good-first-issues.md` (six starter issues) and `scripts/create-issues.ps1` to file them; `docs/reviewers-wanted.md`; `SUPPORT.md`; `docs/repo-settings.md` (topics and the `gh repo edit` command); `docs/adoption.md` (pilot guide and tracker).
- The feature request template now asks for acceptance criteria.
- Docs site, CITATION.cff, llms.txt, discoverability kit: a GitHub Pages site built from the docs by `scripts/build-site.mjs` (no dependencies; `.github/workflows/pages.yml`), `CITATION.cff`, `llms.txt` and `llms-full.txt` (`npm run llms`), more accurate npm `keywords` and `homepage`, a clearer skill description, and maintainer checklists in `docs/discoverability/`.

## [0.3.0] - 2026-11-29

### Added

- `okproof diff --base <ref> --test <command> --results <file>`: differential proof. Runs the PR's tests on the merge base and on HEAD in temporary git worktrees (zero tokens, no model). A criterion is `proven-by-change`, `not-differential` (passes on both: not met, unless the criterion carries the `pre` token, or `--allow-preexisting`), `regressed` or `failing`. Writes `.okproof/diff-<issue>.json`; the gate and ledger honour it.
- `okproof revert-check`: reverts each changed source file in a worktree and records which criteria's tests notice; a criterion whose tests stay green is `uncovered` (not met, unless `--allow-uncovered`). Writes `.okproof/revert-<issue>.json`.
- Action inputs `differential` (`off`/`on`) and `test-command`. Needs `fetch-depth: 0`.
- `okproof gate --allow-preexisting --allow-uncovered`.
- Evidence levels E0 to E4 (README, "Evidence levels"). Ledger entries carry `level`, `required` and `gaps`; a criterion is met only when its level reaches the level it requires. A criterion line can require a level with a `{E3}` token, combinable with `{#id}` and `pre` (`{#pay E3 pre}`); the default is E2, set with `--min-level` or the Action's `min-level` input. The ledger table and PR comment gain a Level column (`E2/E3 ▰▰▱`), gate messages say what evidence is missing, and `okproof_status` shows levels and the next step to raise each. New verdict `insufficient`. E3 reads optional `verify-<n>.json`, `diff-<n>.json` and `revert-<n>.json`; E4 is attested only by `gate --results` with `--proof-matches-base` (the Action passes it when `.okproof/` matches the base branch).
- Verifier cost: snapshot diffs after the first view (full snapshot at least every fifth view), a per-criterion token budget (`--budget-tokens`, default 20000, 0 for none; an over-budget run is `inconclusive`), tokens per criterion in `verify-<n>.json` and the CLI output.

- Zero-token probes: `okproof verify` now runs deterministic probes first (persistence, back-forward, double-submit, narrow-viewport, keyboard, offline, hostile-input), each replay-confirmed with no model, and calls the model only for criteria no probe refuted. `--probes-only` runs just the probes and needs no key; `--no-probes` restores model-only behaviour. See the README section "Zero-token probes".
- Driver: `page.goto(url, { waitUntil: 'load' | 'domcontentloaded' | 'networkidle', timeoutMs })` and `okproof verify --wait-until`. A page that does not finish loading fails with the event it waited for and what to try instead. `page.doubleClick(ref)` and `page.requests()` were added too.
- `okproof doctor [--repo owner/name] [--dir d] [--check job] [--no-network]`: read-only checks that CODEOWNERS covers `.okproof/`, branch protection or a ruleset requires the okproof check and code-owner review, `.gitignore` ignores ledgers, and the workflow passes `results` (and `fetch-depth` when differential is on). Exit 1 on a failure.
- Gate: `{verify}` in a proof file heading and `--require-verify` make `verify-<issue>.json` mandatory.
- Action inputs: `allow-committed-ledgers`, `strict-assertions`, `strict-relevance`, `max-claims`, `allow-empty`, `require-linked-proof`, `require-verify`. The CLI reads the matching `OKPROOF_LINT`, `OKPROOF_STRICT_ASSERTIONS`, `OKPROOF_STRICT_RELEVANCE`, `OKPROOF_MAX_CLAIMS` variables.
- `okproof lint --max-claims N`: a test claiming more than N criteria (default 3) is reported `OVERCLAIM`; with `--strict-relevance` it fails.
- `okproof init` prints a copy-paste tag example for the chosen runner.
- `.gitattributes` (LF everywhere) and a Windows job in CI.

### Changed

- JUnit parsing uses a linear-time XML tokenizer instead of regular expressions: quoted attributes containing `>` or `/`, comments (a `<testcase>` inside a comment no longer counts), CDATA, processing instructions, DOCTYPE, entities, namespaces and nested suites. Results files over 50 MB (JUnit and CTRF) are refused with a clear error.
- The gate fails (it used to note) when a repro exists for an issue but `verify-<issue>.json` is missing.
- The proof file written by `okproof init` is marked `{placeholder}` and fails the gate until its example criteria are replaced.
- The Action fails when no `results` input is given (set `allow-committed-ledgers: true` to keep the old behaviour), treats unknown assertion counts as weak and enables strict relevance by default. When lint finds a real assertion in a test whose runner reported no count, the count becomes positive.
- Lint treats as weak: constant-only comparisons, `toBeDefined`/`toBeTruthy`/`not.toBeNull` on fixtures (`page`, `browser`, `driver`, ...), `expect.assertions(0)`, assertions in dead code, in functions the test never calls, or in a `try/catch` that swallows the failure.
- README no longer states "made a real assertion" as fact: it depends on runner counts and heuristic lint. docs/trust.md opens with the trust model (CODEOWNERS and required review are the real control).
- The Action parses its inputs once (`scripts/action-options.mjs`) instead of in each step.
- With `--lint`, a passing test that lint calls "possibly unrelated" now holds its criterion at E1, which fails the default E2 requirement (it was advisory before). Use `{E1}` on a criterion, `--min-level E1`, or fix the test.

## [0.2.0] - 2026-11-24

### Added

- `okproof init [--issue N --title T] [--runner r] [--agents] [--workflow] [--yes]`: one-step setup of `.okproof/`, a CI workflow, and agent files (AGENTS.md, CLAUDE.md, skill, `.mcp.json`). Never overwrites.
- Lint findings feed the ledger: `okproof ingest <results> --lint [path|glob]` and `okproof gate --results <file> --lint [path|glob]` mark tests lint finds weak (no or trivial assertions) as asserting nothing, so their criterion is `unproven` even when the runner reports no assertion counts. Matched by tag and title. The Action has a `lint` input (`auto`, a path or glob, or `off`).
- JUnit: a passing `<testcase>` with `<flakyFailure>`, `<flakyError>`, `<rerunFailure>`, `<rerunError>` or a non-zero `rerun` property is `flaky`, never met.
- `okproof lint` flags tagged tests whose only assertions are trivial (`expect(true).toBe(true)`, `assert True`, ...) as weak, and warns when a tagged test never mentions any key word of its criterion ("possibly unrelated"; advisory, `--strict-relevance` makes it fail). Also in `lintTests()` and the new `okproof_lint` MCP tool.
- `okproof gate --results <file>`: rebuild ledgers in memory from this job's test results and ignore committed ones; `--require-issues 142,143`; results and proof sha256 recorded in ledgers. See docs/trust.md.
- Linked-issue enforcement in the Action (`require-linked`): a PR that closes an issue with no proof file fails the gate.
- Verifier: per-detector attribution of findings (`--strict-detectors` restores page-global attribution); authentication with `--storage-state`, `--header` and `--login`.
- Stable criterion ids, `{#id}` prefix on a criterion line (docs/stable-ids.md).
- Property-based tests (fast-check, a dev dependency only) for the parsers, issue sync, lint scanner and ledger invariants.
- Release workflow attaches the packed tarball and its build-provenance attestation bundle (`okproof-<version>.intoto.jsonl`) to the GitHub release.

### Changed

- The gate is the single source of truth: the Action `proven` output, the PR comment headline and MCP `okproof_status` all use `evaluateGate`. GitHub posting is more robust. `verify-<issue>.json` records a `criteriaHash`, and stale verifier results fail the gate.
- Relevance check treats regex and template literals in the test body as text. The lint scanner tells a regex from a division by the preceding token.
- `--tests` globs are matched by a plain string matcher (no regular expression built from the pattern), with a 512 character limit.
- `@anthropic-ai/sdk` peer dependency is pinned to `>=1.0.0 <2.0.0`.
- Docs say precisely what is checked; signed ledgers and the hosted proof page are marked roadmap. WHY.md replaces the vision and rationale documents; governance and roadmap moved into the README "Project" section and CONTRIBUTING.md. CODEOWNERS protection for `.okproof/` is documented. README rewritten around a quick start.

## [0.1.0] - 2026-11-24

First release. okproof checks a pull request against the acceptance criteria in
its issue and ends with a ledger that marks each criterion met, failed or
untested.

### Added
- Proof files (`.okproof/<issue>.md`) that hold the acceptance criteria, and tests
  that claim criteria by `[okproof:<issue>.<n>]` tag. A ledger
  (`.okproof/ledger-<issue>.json` and `.md`) marks each criterion met, failed or
  untested. Untested and flaky passes never count as met.
- `okproof gate`: exits 1 unless every proof file has a fresh, fully met ledger.
  The proof file is the source of truth. A criterion added, removed or edited
  after the ledger was written makes it stale, a missing or invalid ledger
  fails, and an empty directory fails unless `--allow-empty` is passed.
- `okproof check [dir]`: validates proof files and prints each criterion's tag.
  `check --issue-body <file> [--issue N]` fails when the issue's checkboxes and
  the proof file disagree, in either direction.
- Ledger posted as one pull request comment that reruns update, and written to
  the job summary, in GitHub Actions. `OKPROOF_NO_COMMENT=1` turns this off; a
  read-only fork token is skipped, not fatal.
- Playwright Test reporter (`okproof/playwright`). A pass that needs a retry is
  flaky, and a recorded trace is linked as evidence.
- `okproof ingest` for JUnit XML (Jest, Vitest, pytest, JUnit, Cypress, Go and
  more) and CTRF JSON, with format auto-detection and `--format junit|ctrf`.
- Own Chrome driver (`okproof/driver`): talks the DevTools Protocol directly over
  Node's built-in WebSocket, returns short accessibility-tree snapshots, and
  acts by ref. Honours `OKPROOF_CHROME`. Needs Node 22.
- MCP server (`okproof mcp`, stdio) with `okproof_criteria`, `okproof_status`,
  `okproof_ingest_junit` and `okproof_add_criterion`, so coding agents check the
  definition of done before claiming a task is finished. Agents can add
  criteria but not remove or edit them. Ships `skills/okproof/SKILL.md`, a Claude
  Code skill for that loop.
- Composite GitHub Action (`okproof/okproof`) with `results`, `dir`, `gate`,
  `comment`, `node-version` and `github-token` inputs, and `proven` and
  `summary` outputs.
- Verifier (`okproof verify --url <app>`, `okproof/verify`): an adversarial agent
  that tries to prove each criterion false through the driver. Every action is
  recorded as JSON, and a violation counts only if its assertion fails again
  when replayed with no model in a fresh browser; unconfirmed claims are
  listed and do not fail the criterion. Writes `verify-<issue>.json`,
  model-free repro scripts and screenshots, and `okproof ingest` turns a
  confirmed refutation into a failed criterion. `--replay-only` reruns saved
  repros with no model and no key, and exits 1 while a bug still reproduces.
- Model-free detectors that run after every action: console errors, uncaught
  exceptions, failed requests and HTTP 4xx/5xx, unnamed interactive elements,
  horizontal overflow and (opt in) broken links, confirmed by replay.
  Severity 3 or more refutes a criterion.
- Anthropic model adapter that needs an explicit key (`OKPROOF_ANTHROPIC_API_KEY`
  or `new AnthropicModel({ apiKey })`) and never falls back to other
  credentials. `@anthropic-ai/sdk` is an optional peer dependency, and any
  `ModelClient` can be used instead.
- Project vision, roadmap, governance, trademark policy and CLA.
- `npm run smoke`: packs the package, extracts the tarball and runs the packed
  CLI and every export path, in CI on Node 22.

### Security
- Supply chain: all GitHub Actions pinned by commit SHA, CodeQL, OpenSSF
  Scorecard, dependency review, DCO check, Dependabot, and zero runtime
  dependencies.
- Releases are published only by the release workflow, with an npm provenance
  attestation and an attested tarball.
- Gate bypasses closed: the gate reads proof files, not ledgers, as the source
  of truth, with regression tests for the bypass cases.
- Linear-time regexes for JUnit attributes and snapshot refs (CodeQL
  polynomial-ReDoS), and race-free proof reads in the MCP server.
- MCP tools keep `dir` inside the working directory.

### Known limits
- The Anthropic adapter has been tested against a fake client only, not the
  live API.
- The driver and verifier need Node 22 or later; the rest runs on Node 20.
- Ledger and proof file formats are not yet documented as a stable schema.
