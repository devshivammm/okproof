# Offline CI job diagnostics (schema v1)

```sh
okproof ci-diagnose --expected expected.json --receipt receipt.json --json
```

This standalone read-only command makes **no network requests**, starts no tests
or reruns, and never changes proof grades, ledgers, Action verdicts or required
checks. Exit 0 means the diagnostic ran, even for unknown or failed tests.
Invalid arguments, unreadable files and structurally invalid input exit 2.
Input must be UTF-8 JSON in regular files (expected at most 4 KiB, receipt at most
2 MiB); duplicate keys are rejected.

The independent expected file identifies one exact GitHub Actions job:

```json
{
  "schemaVersion": 1,
  "identity": {
    "repo": "example/project",
    "run": "123",
    "attempt": 2,
    "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "job": "456"
  }
}
```

Use decimal strings for GitHub identifiers (including job runner ID) so they
remain exact. In the separately collected receipt, copy the identity from
the capture, not from the expected file. The `job` contains the fields below
from the individual job response (normalize IDs to decimal strings without
loss). A null/missing job yields unknown. A partial listing cannot stand in
for the individual response: preserve missing fields. In particular, a run
attempt endpoint may include retained jobs from an earlier attempt. Preserve
the job's own `run_attempt`; if it is missing, don't invent it. A missing
`steps` field is not an empty array.

```json
{
  "schemaVersion": 1,
  "identity": {"repo":"example/project","run":"123","attempt":2,"head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","job":"456"},
  "job": {
    "id":"456","run_id":"123","run_attempt":2,
    "head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "url":"https://api.github.com/repos/example/project/actions/jobs/456",
    "run_url":"https://api.github.com/repos/example/project/actions/runs/123",
    "status":"completed","conclusion":"cancelled","runner_id":"0","steps":[]
  }
}
```

A step entry carries `number` (positive integer), `status`, `conclusion`
(string or null) and `started_at` (RFC 3339 timestamp with offset, or null). Classifications:

- `queued`: matching job currently queued, no known assigned runner or started step.
- `canceled-before-execution`: matching terminal canceled job, explicitly
  unassigned runner, explicit empty steps and no contradictory report evidence.
- `completed-success`: observed job success, **not** proof or CI completeness.
- `unknown`: missing/mismatched receipts, other states, cancellation after
  allocation, or failure without independently attributable native evidence.
  V1 deliberately never labels a job a verified test failure: the artifact
  metadata below does not establish its producing job/attempt/step.

## Supplied native report observation (optional)

Collect a provenance manifest when the actual test step produces the report,
not retrospectively from a workflow title or logs. Supply it in the receipt's
`report` field with:

- `identity`: manifest's exact repository/run/attempt/full head/job.
- `step`: manifest's numeric step identifier.
- `artifactId` and `source`: artifact ID and its canonical GitHub REST URL
  (`https://api.github.com/repos/{repo}/actions/artifacts/{artifactId}`).
- `artifact`: independently collected artifact metadata, including `id`, `url`
  and `workflow_run: { id, head_sha }` (normalize IDs to strings).
- `format`: `ctrf`.
- `sha256`: lowercase SHA-256 of the report's exact UTF-8 bytes.
- `content`: report text, without reformatting.

The command matches the claimed job, step, artifact manifest and artifact
run/head, hashes the report bytes and runs the existing CTRF parser. Explicit
artifact job or attempt metadata, when present, must not contradict the
expected identity. It requires the native
summary (`tests`, `passed`, `failed`, `skipped`, `pending`, `other`) to
match all named test rows and requires a parsed failed case. This establishes
only internal consistency of the supplied report, not completeness of the real
workflow, the artifact ZIP, or the capture process. GitHub's artifact metadata
does not independently establish the producing job, attempt or step; a
caller-supplied manifest cannot substitute for that attribution. Even when
all local checks pass, classification stays unknown; the command reports
`nativeReportObservation` with `attributionVerified: false`. No verified job
test failure is emitted. A report lacking full native summary counters is
unknown, including producers that provide only a test count. Other formats, absent artifacts,
wrong identity, malformed/truncated native content, mismatched digest and an
unlinked artifact produce unknown. A declared number of failures or supplied
boolean `verified`/ `complete` cannot substitute for bytes and matching fields.
There is no implicit artifact collection or extraction.

Optional `annotation` (identity, source, message) is shown separately as the
caller's source-linked provider observation (`suppliedAnnotation`), not an
authenticated fact, only when the job's own `check_run_url`
matches the same repository and source is exactly that check-run's
`/annotations` endpoint. The cause remains unknown: do not infer a provider
outage or a test failure from arbitrary log or annotation text. Do not include
sensitive provider messages when sharing the local diagnostic.

JSON output is schema version 1 and contains the classification, reason,
observed provider state (or null), supplied native report observation (or null),
supplied annotation (or null), cause (unknown), `advisory: true` and
`authenticityVerified: false`. The receipt is **caller-supplied**; fields,
hashes, or URLs do not establish who created the capture or whether it is
honest. Inspect provenance independently; do not use this diagnostic as a
merge gate or as a source of acceptance verdicts.
