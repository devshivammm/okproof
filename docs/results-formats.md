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

Notes: none of them carry an assertion count, so a criterion's evidence level is judged as for JUnit
("assertions unknown"). A TAP plan (`1..N`) larger than the tests present, or `Bail out!`, marks the run
incomplete. A TAP `# SKIP` directive may be spelled `# SKIPPED` (as TAP::Parser reads it). A Jest test file that failed
to run, or a TRX run whose `ResultSummary` outcome is `Aborted`, also marks the run incomplete. In Cucumber JSON a scenario tag `@okproof:7.1` becomes `[okproof:7.1]` on the test title; a scenario
with any failed step or failed hook (the `before`/`after` lists Cucumber-JVM and Ruby write, on the scenario or on a step) fails, one with undefined or skipped steps counts as skipped. In Allure results each test is its own file: pass the glob `'allure-results/*-result.json'` (quoted), or the
`allure-results` folder, which stands for the `*-result.json` files directly inside it (container files, attachments and
`environment.properties` are ignored). `broken` counts as failed, `skipped` as skipped, `unknown` as not passed; a passed
test with `statusDetails.flaky: true` is flaky. A label `tag` with the value `okproof:7.1` becomes `[okproof:7.1]` on
the title. The suite is the `parentSuite`, `suite` and `subSuite` labels (else `testClass`). A test that Allure retried
appears in several files and is merged to its worst result, so a retried failure stays a failure.
When an Allure test result provides a valid `historyId`, it is retained as `allureHistoryId` in
the ledger and participates in merge identity. Distinct parameterized cases sharing a display
title remain distinct, while matching history IDs with the same title and suite merge to the
worst outcome. When no history ID is available, the existing title/suite identity is used.
If a history-less observation overlaps an identified case in another file, it cannot
establish an independent case: it is conservatively combined with each matching known
history before evidence policy is applied. The displayed title and mapping file matches
are unchanged.

In Playwright JSON a result counts as passed only when its `expectedStatus` is `passed` and its last attempt passed. A
`test.fail()` test (expected `failed`) is never credited, whether it failed as expected or passed by surprise: it gets
the status `expected-failure` and its criterion is `failed`. An expected skip is `skipped`. A pass after a failed
attempt (Playwright's `flaky`) is flaky. The title is the `describe` titles and the test title joined by ` > `. In Jest
JSON a pass with `invocations` above 1 (`jest.retryTimes`) is flaky.

## Results larger than 50 MB

A results file up to 50 MB is read whole. A larger JUnit XML or CTRF JSON file is read as a stream, up to 2 GB, so
a run with a lot of `system-out` no longer has to be split:

- JUnit XML is read in 1 MB pieces. Only the structure okproof uses is kept (suites, testcases, failure, error,
  skipped and rerun markers, properties); text, CDATA and comments are dropped as they are read. The outcomes and the
  completeness check are the same as for the whole file. Memory is the size of that structure, not of the file; if
  the structure alone is over 50 MB the report is refused.
- CTRF JSON is scanned for `results.tests` and each test entry is read on its own (one entry may be up to 16 MB).
  `results.summary`, `results.extra`, `results.environment` and the top-level `extra` are kept for the completeness
  check. The brackets of the whole file are checked; the contents of the parts that are not read are not.
- TRX, TAP, Cucumber JSON and Jest JSON are converted from a whole document, so above 50 MB they are still refused
  with the "larger than the 50 MB limit" message. Split them or drop noisy output.

Across one run, all result files together can contain up to 2 GiB, including streamed files.
Files read whole also count toward a separate 200 MiB buffered total. Both totals use the
input bytes, including non-ASCII text and any UTF-8 byte-order mark. A single streamed
JUnit or CTRF file can still use the full 2 GiB. If a run exceeds a limit, split it into
separate runs or omit noisy output such as `system-out` from its reports.

The digest recorded in the ledger is the SHA-256 of the file's bytes in both cases.
