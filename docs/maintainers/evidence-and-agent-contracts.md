# Evidence and installed agent contracts

## Native results and diagnostics

Use `okproof gate --results output.json --format robot-json --json` with the
native JSON output of Robot Framework 7.3.2. Supply one literal report file.
The reader preserves nested suite names, source files, test statuses and
reported test tags. A test tag like `okproof:41.labels` maps to a criterion.
The native positional IDs identify rows within a single report. Result
selection may change those IDs. A complete report can still contain a
filtered selection. Supply `--baseline N` when a lower test count should be
diagnosed. The reader rejects count mismatches, explicit runner interruption,
unsupported producers and Rebot output. Assertion counts and retry history are
unknown, including fresh `--rerunfailed` output. Strict assertion policy
requires qualifying evidence independently. See the
[checked-in producer commands](../../test/fixtures/robot-json/README.md).

For exact native Allure identity matching, place
`{"41.labels":[{"runnerIdentity":{"kind":"allure-history","digest":"<sha256>"}}]}`
in the proof directory's mapping.json. Use the lowercase SHA-256 of the exact
UTF-8 runner historyId. Only the native Allure adapter supplies this identity.
A missing identity or multiple retained rows with the same identity leave the
mapping unresolved. The existing new-mapping guard also covers this selector.
Files that cannot safely retain native identity during merge cannot match this
selector. The legacy string and title/file forms remain available.

The optional failure diagnostic in explain and review names the report field
and marker that supplied it. The marker describes a producer's observation.
Node JUnit's generic testCodeFailure may represent an assertion or another
exception and receives an unknown cause. Diagnostic classification does not
change run status, gate decisions, or evidence levels.

## JSON and installed discovery

`okproof check --json`, `gate --json` and `explain --json` return a version 1
error document on stdout for exit 2. Read `error.code` for usage_error,
read_error or execution_error, and `error.message` for display. The error
document has schemaVersion, command and ok set to false. Completed evaluations
retain their existing document shapes, including gate findings with exit 1.
Other JSON-capable commands can still report an early error through stderr.

`okproof capabilities --json` emits the installed version, public CLI
synopses, documented options, prerequisites and possible effects. Per-command
conditions describe when an effect is enabled. It reads package metadata
without inspecting the working project or dispatching any commands. Use MCP
`tools/list` to inspect the actual connected server's tool schemas.

`npm run smoke` exercises the packed CLI help and MCP inventory in a neutral
project. The deterministic corpus scores workflow choice, abstention and
first valid read-only call separately, and checks that fixture bytes are
unchanged. The current corpus contains four supported workflows and four
abstention cases. It measures those rules on those tasks, without a model or
agent performance claim.

## Acceptance quality corpus

Run `node scripts/acceptance-quality.mjs [path/to/okproof-cli.js]` after
building, or point it at the CLI entry from an installed release. It runs
offline with Node's native JUnit reporter and local Git for the unrelated
change case. The full npm test suite reruns it without external credentials.
The JSON report retains package version, CLI entry digest, fixture and test
revisions, runner commands, expected and actual results, and a confusion table.
The gate evaluates existing evidence policy. A changed observation fails the
test and needs review of the case and the code.

The fixture criterion permits output reordering. The reference iterates in
first-seen order and the alternative intentionally reverses it. A separate oracle checks both implementations against three predeclared
input/output samples. It checks membership and uniqueness while allowing either order. The counterexample
returns the wrong members with the correct count. A count-only assertion
accepts it, while an exact-order assertion rejects the allowed alternative.
A membership assertion separates both controls. Every comparison uses
the same test revision, criterion and scope and has distinct implementation
source digests. The source digests identify these fixture files. They do not
authenticate a build or substantiate implementation equivalence in general.
Missing, inconsistent or incompatible controls are inconclusive. This
advisory has no effect on test verdicts or evidence grades.

The case labels are draft engineering expectations pending human review.
Treat the selected results as a reproducibility check, with no product-wide
accuracy claim.
