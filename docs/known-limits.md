# Known limits of the gate

Things the gate does not do, stated once so nobody has to find them out the hard way. Each has what to do about it. The trust model is in [trust.md](trust.md); the assertion rules are in [assertion-proof.md](assertion-proof.md).

| Limit | Why / mitigation |
| --- | --- |
| Override labels `okproof-criteria-change` / `okproof-test-change` are soft controls | Restrict label permissions (triage+), require CODEOWNERS review on `.okproof/`, inspect label history; self-test reruns on label changes. See [optional code-owner override policy](trust.md#policy-switches-that-turn-a-warning-into-a-failure). |
| Lint can raise E1 to E2 when the runner omits counts; relevance is heuristic | Static patterns can be gamed and vary by language. Ruby/PHP/Rust do not detect dead code/swallowed failures; Rust `src/` unit tests may need `--tests`. Keep strict assertions, use measured Playwright/CTRF counts; review important tests, require `{E3}`, use `explain`, and [mapping](other-ways-to-attach.md) for untagged reported names. [Full assertion rules](assertion-proof.md). |
| Committed ledger can be forged | `allow-committed-ledgers` or no `--results` reads repository ledgers with a warning. Keep them out of Git; rebuild with fresh `--results`. [Trust](trust.md). |
| Agent protect hook only sees file-editing tools | `Edit`, `Write`, `MultiEdit`, `NotebookEdit` are covered, shell redirects not; enforce CODEOWNERS and CI criteria guard. [Fail-open cases](agent-hooks.md). |
| E3/E4 need more than ordinary test passes; `held` needs one passed assertion but no CI replay | Use model-free Git-based [diff/revert](differential-and-revert.md) or optional verifier (CI tests the built-in model adapter with a fake client, not the live API), with [E4 CI/baseline requirements](evidence-levels.md); `held` is at most E3, not a test replacement. |
| Verifier supports Chrome/Chromium/Edge only | No Firefox/WebKit; `--probes-only` without matching probe/refutation is inconclusive. [Probe scope](verifier.md). |
| Playwright JUnit hides retries | Retried pass is ordinary pass; use [okproof reporter or CTRF](recipes/playwright.md). |
| Results can lie; timestamp age not checked | Runner counts/statuses are trusted, duplicate JSON keys last-win (`JSON.parse`); compatibility accepts unknown counts. Generate fresh results in the gate job, compare claimed commit with `--expect-commit` (not proof tests used it), enable strict assertions; a timestamp alone says nothing about tested build. |
| Incomplete runs warn and fail criteria left untested | Truncated report, excess summary/TAP plan, bailout, crashed Jest or aborted TRX warn `the test results look incomplete`; recorded valid tests can remain met. TRX `Counters` totals are not compared (data-driven rows differ). Rerun; use `--baseline <n>`. [Partial runs](proof-first.md#partial-runs). |
| Parent/describe title tags may claim all children | Playwright/Jest include describe titles; JUnit/CTRF suites require `--tag-scope suite`. Tag individual tests; every claimant must pass and assert. [Runner naming](results-and-runners.md). |
| Removed assertions are advisory tamper notes | Heuristic count changes may reflect helper refactors. Review `fewer assertions`; strict measured counts make empty tests unproven. |
| No semantic proof that tests are good | Passing/tagged/asserting tests plus keyword overlap cannot establish correct behavior. Review [criterion quality](criterion-quality.md); semantic checks are roadmap work. |
