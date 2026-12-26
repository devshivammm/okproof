# JSON output

With command-first syntax (for example, `okproof check --json`), completed evaluations print one JSON document on stdout, even with exit 1 findings. For `check`, `gate` and `explain`, structured usage, read and execution error paths emit `{schemaVersion, command, ok: false, error: {code, message}}` on exit 2. Not every exit 2 has a JSON document: `check --json` stops with stderr only if a proof file is skipped (for example, a symlink, non-regular file or oversized file). Other commands may also emit only stderr. Every document has `"schemaVersion": 1` and `"command"`. Fields are additive within a version.

Check the CLI exit code separately, read stdout through EOF, and parse JSON only when stdout contains a document. Empty stdout on exit 2 is an error, not a successful evaluation.

## check

`{ schemaVersion, command: "check", ok, dirs: [{ dir, proofs: [{ issue, title, criteria: [{ id, text, level? }] }] }], drift? }`

`drift` (with `--issue-body`): `{ issue, onlyInIssue: string[], onlyInProof: string[] }`. `ok` is false when they differ (exit 1).

## gate

`{ schemaVersion, command: "gate", ok, problems, notes, warnings, dirs: [{ dir, ok, problems, notes, ledgers? }] }`

The `warnings` array includes an already-detected incomplete results warning (for example, fewer testcases than an explicit baseline); the same warning remains on stderr. It is advisory when every criterion still has qualifying evidence. An ordinary passing gate does not attest that every expected shard arrived.

`ledgers` (only with `--results`): `[{ issue, title, proven, criteria: [{ id, text, verdict, level?, required?, tests }] }]`. `verdict` is one of the eight verdicts: `met`, `failed`, `flaky`, `unproven`, `untested`, `insufficient`, `partial` (the results file lost tests, see `--baseline`) and `wrong-build` (the tests ran against a different commit or URL than expected). The ledger files okproof writes (`ledger-<issue>.json`) carry `"schemaVersion": 1`; a ledger without the field (older okproof) is accepted, any other value is refused ("upgrade okproof"). Every ledger read from disk is validated first: an invalid one (wrong shape, unknown verdict, level outside 0 to 4, or `proven` disagreeing with its entries) is a gate problem naming the file, never a pass. With several proof folders, top-level `problems` are prefixed with `[dir]`. Exit code: 0 ok, 1 not proven, 2 usage or read error (JSON error).

## lint

`{ schemaVersion, command: "lint", ok, weak, asserting, overclaims, unrelated, dangling, suiteTagged, untested, filesScanned, notes }`

Findings carry `file`, `line`, `ids` (or `id`), `title`. `untested` is `[{ id, text }]`.
If a valid explicit `--tests` selector matches no test files, `filesScanned` is
0 and `notes` explains why. That note does not fail the scan. Exit code: 0 if
lint passes, 1 for lint findings that fail the scan, 2 for invalid options or
unreadable inputs (message on stderr, no document).

## explain

`{ schemaVersion, command: "explain", id, issue, text, source, verdict, level?, required?, why, tests: [{ title, status, assertions?, evidence?, quarantined? }], gaps }`

`source` is `results`, `committed-ledger` or `none`.

## suggest

`{ schemaVersion, command: "suggest", suggestions: [{ id, text, candidates: [{ title, file?, line?, score, shared, tag }] }], notes }`

## matrix

`{ schemaVersion, command: "matrix", ok, summary: { criteria, met, unmet, byVerdict }, issues: [{ dir, issue, title, criteria: [{ id, text, verdict, met, level?, required?, tests: [{ title, status, file? }], reason? }] }], problems, warnings, notes }`

`problems` lists proof files that could not be read. Their criteria are missing from the matrix, so any entry makes `ok` false.

`byVerdict` counts only unmet criteria (for example `{ "failed": 2, "untested": 1 }`). Within each issue the unmet criteria come first, in the order failed, flaky, unproven, untested, insufficient, partial, wrong-build, then the met ones. `file` is the source file the test runner reported, when it reported one. Exit code: 0 every criterion met (or `--report-only`), 1 at least one unmet, 2 usage or read error (no document).

## doctor

```
{ schemaVersion: 1, command: "doctor", ok, checks: [
  { id, severity, status, category, message, remediation }
] }
```

`okproof doctor --json` keeps the exit status and checks from text mode.
Exit 0 means no error-level checks; exit 1 means at least one error-level check.
A warning, skipped check or unavailable check does not by itself make `ok` false.

- `severity`: `info`, `warning`, or `error`.
- `status`: `passed` when the condition is met, `failed` for an observed problem
  (which may be advisory), `skipped` when the check did not run, or `unavailable`
  when a remote result could not be determined.
- `category`: `configuration` for repository or input settings, `permissions` for
  a permissions check or explicit access denial, or `network` for unavailable or
  skipped remote checks without confirmed access denial. An unreadable API
  response is not evidence that branch protection is absent.
- `remediation`: a suggested next step, or `null` for a passing check. `message` and
  `remediation` are human-readable; use the other fields for machine decisions.

Check IDs are stable within schema v1 and can repeat (for example, for different
workflows): `codeowners`, `gitignore`, `workflow`, `workflow-checks`, `workflow-labeled`,
`base`, `shallow-guards`, `fetch-depth`, `github`, `required-check`, `codeowner-review`,
and `browser-path`. Consumers should tolerate new diagnostic IDs and additional fields.

`browser-path` appears only when `OKPROOF_CHROME` is set. It is advisory:
`failed` means the configured path could not be used as a local executable
candidate, and `skipped` means doctor did not verify a launch. Doctor leaves
symbolic links, junctions, paths containing `..`, and paths ending with a
directory separator or `/.` unverified. It does not run the configured program.

## SARIF (gate --sarif)

`okproof gate --sarif <file>` writes a SARIF 2.1.0 log: one `error` result per criterion that is not met, with rule id
`okproof/<verdict>` (`failed`, `untested`, `unproven`, `insufficient`, ...), located at the criterion's line in its
proof file, and the claiming test (known with `--lint`) as a related location. The fingerprint
`okproof/criterionId` is the criterion id (for example `7.2`). The Action's opt-in `sarif-file` input passes the flag; upload the
file with `github/codeql-action/upload-sarif` in your own step (it needs `security-events: write`).

With `--lint --strict-relevance`, unrelated and over-claiming tagged tests are gate failures (exit 1), not
result-read errors. JSON includes blocking problems and optional per-directory `relevanceFindings` (`id`,
`rule`, `file`, `line`) without changing actual evidence verdicts. SARIF adds
`okproof/strict-relevance-unrelated` and `okproof/strict-relevance-overclaim` results at the tagged test,
and check runs include failure annotations.

The composite Action still fails on strict relevance. With its gate enabled, it continues past that specific
ingest failure to produce fresh gate diagnostics; infrastructure errors stop immediately. The `proven` output
is computed after the configured gate, so a guard failure cannot be overridden by a met ledger.
