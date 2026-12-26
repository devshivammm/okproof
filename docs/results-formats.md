# Results formats

`--results` reads JUnit XML and CTRF JSON, and also:

| Format | Recognised by | `--format` |
| --- | --- | --- |
| TRX (.NET / VSTest) | `.trx`, or a `<TestRun>` root | `trx` |
| TAP (13/14) | `.tap`, or `TAP version` | `tap` |
| Cucumber JSON | an array of features with `elements` | `cucumber` |
| Jest JSON (`jest --json`) | `testResults` with `assertionResults` | `jest` |
| Allure results (`allure-results/*-result.json`) | an object with `uuid`, `name` and `status` | `allure` |
| Playwright JSON (`--reporter=json`) | an object with `suites` and `config` or `stats` | `playwright-json` |

Notes: these adapters do not import assertion counts; JUnit's unknown-count rules apply.
TestNG JUnit may lose case IDs, assertions and retry data. Experimental `--format testng-otr` reads one event OR hierarchy report with `https://testng.org/otr/experimental/0.1.0`, not general OTR. Complete producer IDs/history required; recovery stays flaky, assertions unknown. Map reported titles explicitly. No mixed reports; numeric or same-format baseline. Incomplete reports block; retain runner exit.
Experimental `--format junit-otr` reads one JUnit Platform 1.14.5 Open Test Reporting 0.2.0 event or converted hierarchy report. Leaf display-name claims and direct JUnit `@Tag("okproof:7.1")` claims survive; inherited metadata tags are excluded by default (even if redundantly declared by the leaf), and container claims count only with explicit suite tag scope. Native unique IDs preserve distinct rows inside the report, not cross-run retry or assertion evidence. Ordinary pass/fail/skipped/aborted results are preserved; incomplete structures, contradictory terminal success details, unsupported descriptors, non-successful containers and excessive aggregate ancestry expansion are refused. Keep the runner exit status, use one report view per invocation, and use a numeric or same-format baseline. This is not generic OTR; TestNG retains its separate reader.
Explicit `--format go-json`: one buffered `go test -json -count=1` stdout file, no globs or repeats. Package and exact test name identify results; assertion counts, source and retries are unknown. Map names explicitly; same names across packages may both match. Open lifecycles, build or unattributed package failures and malformed streams reject. Ignore attributes; mixed benchmark/profiling runs are unsupported. Keep the runner exit; missing whole packages are unknown.
TAP reads leaf tests in indented subtest blocks (Node TAP13 headers, or bare TAP14 nesting). Tags on parent groups count only with `--tag-scope suite`; skipped/TODO or incomplete subtests never become passing evidence from a group summary. Ambiguous indented test-like output is not promoted to evidence. Empty Node suites remain nonpassing group outcomes.
JUnit testcase status attributes `disabled`, `notrun`, or `skipped` denote nonexecution even without a `<skipped/>` child; this preserves native GoogleTest suppressed and CTest disabled cases.
A TAP plan (`1..N`) larger than observed tests, `Bail out!`, a Jest file that failed to run, or TRX `ResultSummary` outcome `Aborted` marks the run incomplete. TAP accepts `# SKIP` and `# SKIPPED`. For VSTest `Failed`, only the explicit English `RunInfo` error "The active test run was aborted." (optional "Reason: ..." suffix) also marks incomplete; ordinary, unrecognized or localized messages do not. In Cucumber JSON a scenario tag `@okproof:7.1` becomes `[okproof:7.1]` on the test title; a scenario
with any failed step or failed hook (the `before`/`after` lists Cucumber-JVM and Ruby write, on the scenario or on a step) fails, one with undefined or skipped steps counts as skipped. In Allure results each test is its own file: pass the glob `'allure-results/*-result.json'` (quoted), or the
`allure-results` folder, which stands for the `*-result.json` files directly inside it (container files, attachments and
`environment.properties` are ignored). `broken` counts as failed, `skipped` as skipped, `unknown` as not passed; a passed
test with `statusDetails.flaky: true` is flaky. A label `tag` with the value `okproof:7.1` becomes `[okproof:7.1]` on
the title. The suite is the `parentSuite`, `suite` and `subSuite` labels (else `testClass`). A test that Allure retried
may span files; matching cases keep the worst result. See [native history identity and fallback](spec/acceptance-proof-record.md#native-allure-case-identity).

In Playwright JSON a result counts as passed only when its `expectedStatus` is `passed` and its last attempt passed. A
`test.fail()` test (expected `failed`) is never credited, whether it failed as expected or passed by surprise: it gets
the status `expected-failure` and its criterion is `failed`. An expected skip is `skipped`. A pass after a failed
attempt (Playwright's `flaky`) is flaky. The title is the `describe` titles and the test title joined by ` > `. In Jest
JSON a pass with `invocations` above 1 (`jest.retryTimes`) is flaky.

**QtTest 5.15.15:** The tested native `junitxml` reporter is not suitable for direct status-preserving gating with okproof. Use a reporter verified to preserve per-test outcomes in a supported format, and keep the original test runner exit status in CI.

## Results larger than 50 MB

Files up to 50 MB are buffered. Larger JUnit/CTRF files stream up to 2 GB:

- JUnit XML is read in 1 MB pieces. Only suites, testcases, failure/error/skipped/rerun markers and properties are retained; text, CDATA and comments are dropped. Outcomes and completeness match buffered parsing. Retained structure over 50 MB is refused.
- CTRF streams `results.tests` individually (16 MB per entry), keeping `results.summary`, `results.extra`, `results.environment` and top-level `extra` for completeness. Brackets are checked throughout; unread contents are not.
- TRX, TAP, Cucumber, Jest, Allure, Playwright JSON and experimental TestNG and JUnit Platform OTR, NUnit, Cucumber Messages and Go JSON are buffered; above 50 MB use smaller reports or JUnit/CTRF. Auto-detection uses report shape, not nested metadata field names.
- Robot 7.3.2: one explicit `--format robot-json` file. Test tags map claims. Assertion counts and retries remain unknown.

Run limits: 2 GiB total (one streamed file may use it), plus 200 MiB buffered total. Both count input bytes including Unicode and UTF-8 BOM. Split runs or omit noisy `system-out` if a limit is exceeded.

The digest recorded in the ledger is the SHA-256 of the file's bytes in both cases.

### Explicit native NUnit and Cucumber Messages

- `--format nunit`: one native NUnitLite XML report (`test-run`), tested with NUnit 3.14.0 and 4.3.2. Keeps native per-case assertion counts when present, distinct producer case identities and skipped, inconclusive, invalid and failed statuses. Exact `okproof`, `okproof.id` or `okproof.ids` properties on a case or its directly associated ParameterizedMethod can claim criteria. Does not infer retries, assertion quality or identity across reports. Inconsistent totals, malformed XML or parent-only failures block.
- `--format cucumber-messages`: one native Messages NDJSON report; tested with Cucumber.js 12.2.0 / protocol 28.1.0 (other producers and versions not validated). Uses explicit `@okproof:<id>` tags, real completed step and scenario-hook events, observed retries and distinct case IDs. Missing steps, unknown outcomes, incomplete runs and unexplained run failures block. Assertion counts remain unknown; use strict assertions when the runner must record a count. Attachments are not dereferenced.

Both require explicit format, reject multi-report merging and are buffered. Native case digests distinguish cases within the accepted report only; they are not cross-run identity or proof authority. Retain the original test runner's exit status in CI.
