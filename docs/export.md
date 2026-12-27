# Exporting ledgers: traceability, Xray, proof rate, and sharing

`okproof export` turns ledger files (`ledger-<issue>.json`, from a run or from CI artifacts) into formats other tools
and people read. The verdicts are the ledgers' own; nothing is re-judged. Export rejects result-evaluation options such
as `--min-level` and `--expect-commit`; apply those when running the gate. Every ledger is validated first, as
`okproof report` does, and an invalid one stops the export.

```sh
npx okproof export --format csv   --out traceability.csv .okproof
npx okproof export --format xray  --requirement-key "PROJ-{issue}" --out xray.json .okproof
npx okproof export --format stats runs/claude runs/copilot
npx okproof export --format metadata --preview
```

## csv: traceability matrix

One row per criterion and test (a criterion with no test still gets a row): `run, issue, issue_title, criterion,
criterion_text, verdict, level, required, test, test_status, test_file, evidence, commit, run_at`. This is the
requirement-to-test-to-run record that change-management controls ask for (for example SOC 2 CC8.1 or ISO 27001 A.8.32),
taken from the run that gated the merge. Keep the CSV with the signed ledgers
([attestation-policy.md](attestation-policy.md)) so the record can be checked, not only read.

A cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`, so a test title cannot run as
a formula when the file is opened in a spreadsheet.

## xray: Jira Xray import

The Xray JSON test-execution format: one test per criterion, `PASSED` when met, `TODO` when untested, `FAILED` otherwise,
with the verdict, evidence level and tests in the comment. `--requirement-key "PROJ-{issue}"` links each test to a Jira
requirement; `{issue}` is replaced by the ledger's issue. One export represents one execution: multiple issues at the
same recorded revision are supported, but mixed revisions, a mixture of missing and recorded revisions, or repeated
criterion definitions are rejected. Export separate runs in separate files. Import it with Xray's
`POST /api/v2/import/execution` endpoint (Xray Cloud) or `/rest/raven/1.0/import/execution` (Xray Server).

## stats: proof rate per group

```json
{ "schema": "okproof/stats", "schemaVersion": 1,
  "groups": [{ "group": "claude", "ledgers": 12, "criteria": 40, "met": 37, "rate": 92.5, "proven": 10, "byVerdict": { "met": 37, "untested": 3 } }] }
```

A group is the folder the ledgers came from; identical leaf folder names are distinguished using their parent suffixes. Keep each agent's, model's or team's CI artifacts in a folder of its own
and the stats compare them: how often their work was proven, and what kept it from being proven.

## metadata: proof summary for sharing

Preview the exact categories of fields included and excluded before reading any ledgers. Then export the summary:

```sh
npx okproof export --format metadata --preview
npx okproof export --format metadata --out proof-summary.json .okproof
```

The JSON envelope has `schema: "okproof/metadata"`, `schemaVersion: 1` and a `ledgers` array, with one summary per input
ledger. Each summary includes `proven`, the `criteria` count, a breakdown `byVerdict`, and counts `byLevel` and
`byRequiredLevel` across E0–E4. Missing levels are counted as `unrecorded`. If present and in the expected numeric form,
`runId` is a string containing the CI run ID and its attempt when available. No issue or criterion identifiers, titles,
criterion text, test names, file names, paths, evidence references, commit IDs, timestamps or other ledger fields are copied.

Metadata export does not verify source trust or change verdicts. Counts and CI run IDs can still reveal information:
review the JSON before sharing. The HTML report and original export formats are unchanged and still contain their
usual details; keep them for reviewers authorized to see those details.

## Bounded evidence packet (advisory)

```sh
npx okproof export --format evidence-packet --max-bytes 4096 --policy policy.json ledger-175.json > packet.json
```

Required policy keys:

```json
{"minLevel":2,"strictAssertions":true,"tagScope":"test","allowQuarantined":false,"requireRedFirst":false,"acceptManual":false,"requireIssues":[],"requireBase":false,"refuseCommittedLedgers":true}
```

One validated ledger. JSON byte cap includes newline. Ledger SHA-256, recorded identity (null if absent), policy/digest (`caller-supplied-not-ledger-verified`), verdicts/advice. Non-met first, ID order; count omissions, fail if envelope cannot fit. Excludes text, test details, paths/URLs. For aggregate sharing use metadata.

`--since packet.json`: complete v1 same-issue/policy baseline. Omit only matching digests and decisions; hidden edits reconsidered. Separate removed/unchanged counts. Prior unauthenticated; retain ledger. No regrading, tests, writes, attestation or gate changes.

Windows device, verbatim-namespace and alternate-stream paths are refused.
