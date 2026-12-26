# Results files, runners and flaky tests

Combine supported runner reports and inspect flaky, incomplete, or missing test evidence.

[Reference index](README.md).

## Several results files, several proof folders

Sharded Playwright runs, Cypress (one file per spec), Jest projects and monorepos write more than one results file.
`--results` takes repeated values and globs (quote the glob so your shell does not expand it):

```bash
npx okproof ingest --results 'results/*.xml' --results extra/ctrf.json
npx okproof gate --results 'results/*.xml' --require-issues 142
```

- The original form `okproof ingest <file> [dir]` still works, and its file may be a glob. A glob that matches nothing is an error.
- Outcomes are merged. The same test (file, classname, suite and name) reported by two different files counts once, and the worse status and the lower assertion count win, so a failure in one shard is never hidden by a pass in another. Identical outcomes inside one file are kept.
- Each ledger records `results: [{path, sha256}]` and `run: {id, sha, timestamp}` (from `GITHUB_RUN_ID`, `GITHUB_SHA`). `results_sha256` is the hash of the one file, or of the sorted `path:sha256` lines.
- Monorepo: `--dir` is repeatable (`okproof ingest --results 'r/*.xml' --dir packages/a/.okproof --dir packages/b/.okproof`). Each folder is gated on its own ledgers, an issue may have a proof file in only one folder, and the PR comment has one section per folder. The Action takes the same list in the `proof-dirs` input (one folder per line).
- Test names that claim a criterion no proof file lists are reported as warnings by `ingest` and `gate`.

## Flaky tests

A criterion whose claiming tests pass only after a retry has its own verdict, **flaky**. It is not met (the gate fails), and it is shown apart from `failed` so a flaky test is not mistaken for a real regression. A failed test still wins over a flaky one.

To keep a known flaky test from blocking merges while it is fixed, list it in `<proof folder>/quarantine.json`:

```json
[{ "test": "theme preview [okproof:142.2]", "owner": "ui-team", "expires": "2026-12-31" }]
```

- `test` is the exact title the runner reports. `owner` and `expires` are both required.
- `expires` accepts a valid calendar date (`YYYY-MM-DD`), active through 23:59:59.999 UTC that day, or an ISO datetime
  with an explicit time zone, such as `2028-02-29T18:30Z` or `2028-03-01T00:00+05:30`. Offsets without a colon are
  accepted as well. A datetime without a time zone is invalid; the runner's local clock settings never set the zone.
- Quarantine applies only with `--allow-quarantined` (Action input `allow-quarantined`), on both `ingest` and `gate --results`, so the comment and the gate always agree.
- Only flaky tests can be quarantined. A quarantined test is set aside: it never counts as evidence, so a criterion still needs another clean, asserting passing test. It stays listed in the ledger and the comment with its owner and expiry.
- Past expiry times and invalid dates are ignored and reported separately.
- **Protect this file with CODEOWNERS**, like the proof files. It decides what the gate may ignore; if a pull request can edit it, the pull request can quarantine its own flaky failures.

A skipped test is still "not met". If a test is legitimately skipped on one platform, tag a different test for that criterion rather than expecting the skip to count.

## Runner and language guides

A test claims a criterion by carrying `[okproof:<id>]` in the title the runner reports. Runners report the leaf test title, so tag the test, not its describe block (`okproof lint` warns about a tag that is only on a describe or suite). If your runner reports suite or class names and you want a tag there, pass `--tag-scope suite`: tags in the JUnit classname, the testsuite name or the CTRF suite then also claim the tests inside. It is off by default.

| Stack | How to tag and export |
| --- | --- |
| Native Node test runner | Tag the leaf `node:test` title and run `node --test --test-reporter=junit --test-reporter-destination=junit.xml`. See [native Node JUnit recipe](recipes/node-junit.md) for strict source lint, CI, and local reports. |
| Mocha | Tag the leaf `it` title and use the built-in `xunit` reporter. See [native Mocha xUnit recipe](recipes/mocha-xunit.md) for strict source lint and CI. |
| Robot Framework | Use native `robot --xunit` results and exact reported test names. See [native Robot xUnit recipe](recipes/robot-xunit.md) for mapping and assertion limits. |
| Lua/Busted | Use the built-in JUnit reporter and exact reported test names. See [native Busted JUnit recipe](recipes/busted-junit.md) for mapping and assertion limits. |
| Bats (Bash) | Tag the `@test` title and export native TAP or JUnit. See [Bats native TAP and JUnit](#bats-native-tap-and-junit) for compatibility and strict limits. |
| pytest | The tag must be in the test id. Use `@pytest.mark.parametrize("x", [...], ids=["case a [okproof:1.1]", ...])`, or a function name with the tag in a `pytest.param(..., id="... [okproof:1.1]")`. A tag only in a docstring or comment is not in the JUnit name. Or mark the test `@pytest.mark.okproof("1.1")` and record it with a conftest fixture (see [other ways to attach](other-ways-to-attach.md)). Set `junit_family=xunit1` (in `pytest.ini`) so `classname` and `file` are written. |
| Go | `gotestsum --junitfile junit.xml ./...` and `t.Run("equal_tokens[okproof:1.1]", ...)`; subtests report as `Test/equal_tokens[okproof:1.1]`. See the naming note below for strict source lint. |
| JUnit 5 (Java, Kotlin) | `@DisplayName("formats bytes [okproof:1.1]")` may carry the criterion when the producer puts the display name in the testcase name; inspect the generated XML. Configure the reporter as needed (for example Surefire `reportNameFormat` or Gradle JUnit XML). Kotlin may name the method in backticks. See [JUnit Platform Console legacy XML](#junit-platform-console-legacy-xml) for method-name reports. |
| .NET | `dotnet test --logger "junit;LogFilePath=junit.xml"` (the JUnit logger package) or convert a `.trx` file with a JUnit converter first. `[Fact(DisplayName = "signs in [okproof:1.1]")]`. |
| RSpec | `rspec --format RspecJunitFormatter --out junit.xml` (the `rspec_junit_formatter` gem); put the tag in the `it "..."` string. |
| Cypress | `--reporter junit --reporter-options mochaFile=results/junit-[hash].xml`, then `--results 'results/*.xml'`. A single `mochaFile=junit.xml` is overwritten by each spec. |
| Playwright | Shards write one file each; ingest them with a glob. The okproof reporter counts `expect` steps. |

**Go JUnit with source lint.** Go replaces spaces with underscores in subtest names. A spaced title may still claim the criterion, but the reported name may not match lint’s source title. Use underscores in the source title without a space before the tag, as above. Go JUnit from gotestsum 1.12.3 has no assertion count; `okproof gate --results junit.xml --strict-assertions --lint --tests path/to/token_test.go` can supply static evidence, not a runtime assertion count, when the source match is eligible. A criterion relying only on unknown counts without eligible lint remains unproven in strict mode.

`okproof lint` scans JavaScript, TypeScript, Python, Go, Java, Kotlin and C# test files (`*.test.*`, `*.spec.*`, `*.e2e.*`, Cypress `*.cy.*`, files under `__tests__/`, and the Python, Go, Java, Kotlin and C# conventions). It also reads Ruby (RSpec `*_spec.rb`, `*_test.rb`), PHP (PHPUnit and Pest `*Test.php`) and Rust (`tests/*.rs`, `*_test.rs`; name a `src/` file with `--tests` for unit tests) and flags a test with no assertion or only constant ones (`expect(true).to eq(true)`, `$this->assertTrue(true)`, `assert!(true)`). In Ruby the tag goes in the `it` string; in PHP in the docblock, a comment or the Pest `it('...')` title; in Rust in a comment above the `#[test]` function (a Rust test name cannot carry a tag, so attach it with the mapping file). For Java, Kotlin and C# the tag normally sits in an annotation or attribute; lint judges the next method body. A method with no block body (an abstract method, a Kotlin or C# expression body) is not judged. Assertion words it recognises: `assertEquals`, `assertThat`, `Assert.`, `Assertions.`, `.Should()` and the other assertion words listed above.

### Bats native TAP and JUnit

With Bats 1.12.0 and okproof 0.5.0, the native TAP and JUnit formatters
preserve tagged test titles. With Bats and Node installed, in an empty
project run `npm init -y`, `npm install --save-dev --save-exact okproof@0.5.0`,
and `mkdir -p .okproof test`. Save these files:

```markdown
<!-- .okproof/75.md -->
## #75 Text formatting
- [ ] {#lines} Two lines can be counted.
- [ ] {#case} A lowercase token can be uppercased.
```

```bash
# test/lines.bats
@test "counts two lines [okproof:75.lines]" {
  run bash -c 'printf "blue\nred\n" | wc -l'
  [ "$status" -eq 0 ]
  [ "$output" -eq 2 ]
}
```

```bash
# test/case.bats
@test "uppercases a token [okproof:75.case]" {
  run bash -c 'printf blue | tr a-z A-Z'
  [ "$status" -eq 0 ]
  [ "$output" = BLUE ]
}
```

Run either native formatter and gate its own report (do not merge the
two reports of the same run):

```bash
bats --formatter tap test/lines.bats test/case.bats > results.tap
npx okproof gate --results results.tap --require-issues 75
bats --formatter junit test/lines.bats test/case.bats > junit.xml
npx okproof gate --results junit.xml --require-issues 75
```

The complete compatibility-mode gate should exit 0 with 2/2 criteria met.
Run either formatter with only `test/lines.bats` for an omitted-test
control: the gate exits 1 with `75.case` untested. Temporarily change
`BLUE` to `RED` in the second test and run both; the runner and gate exit 1
with `75.case` failed. Run the gate separately after a failed test and
preserve the runner's exit status in CI. Restore the assertion afterwards.

The native formats don't report assertion counts, and okproof
does not support Bash/Bats source scanning. With
`--strict-assertions` the passing native reports leave those criteria
unproven (E1) even when `--lint --tests 'test/*.bats'` is supplied.
The compatibility result is E2, not strict assertion evidence; do not
relax a project's strict policy to make this example green. See
[assertion evidence](assertion-proof.md).

### JUnit Platform Console legacy XML

With JUnit Platform Console 1.11.4, the legacy XML reporter can put a Java
method name, such as `<testcase name="formatBytes()"`, in the runtime test
record while putting the tagged `@DisplayName("formats bytes [okproof:81.format]")`
in `system-out`. A tag in report logs does not claim a criterion. Check the
actual testcase name in the XML rather than relying on the source annotation
or the console's output.

If the reported titles are unique across the results you are evaluating,
you can attach those exact names with a [mapping file](other-ways-to-attach.md).
For example, in `.okproof/mapping.json`:

```json
{
  "81.format": ["formatBytes()"],
  "81.parse": ["parseBytes()"]
}
```

A mapping attaches a criterion to the reported test; it does not measure
assertions. Avoid ambiguous names, and do not guess a source file that the
report did not identify. The legacy report may omit assertion counts altogether.
Inspect the source lint and current report separately:

```bash
npx okproof lint --tests src/ --json
npx okproof gate --results TEST-junit-jupiter.xml --strict-assertions --lint --tests src/
npx okproof explain 81.parse --results TEST-junit-jupiter.xml --strict-assertions --lint --tests src/
```

Source lint may find an assertion in a tagged display-name test but be unable
to associate that finding with the reported method-name identity. An unknown
assertion count then remains unproven in strict mode, even when the source
assertion is present. Check how the reporter names the testcase and use a
supported report that retains a matching source/runtime test identity or records
qualifying assertion counts. Do not infer assertion counts from a criterion tag alone.
Keep strict assertions enabled; do not treat the mapping or a compatibility-mode
pass as proof of runtime assertions. See [how source lint matches results](assertion-proof.md).

### Limits worth knowing

- The okproof Playwright reporter counts `expect` steps only. Assertions made with `node:assert` or chai inside a Playwright test are not counted; when no `expect` steps ran, the reporter records 0. A recorded zero makes the test weak even without strict assertions; source lint cannot raise a recorded zero. Use Playwright's `expect` or an assertion-aware reporter that measures the actual assertions. A missing assertion count (not zero) can instead be supplemented by explicit source lint (`--lint`), subject to the configured policy.
- Relevance matching (lint, `suggest`) stems English words only. Criteria and test names in other languages get weaker relevance signals.
- `okproof suggest` is advisory. It never edits a test.

## Command output as JSON

`okproof check`, `gate`, `lint`, `explain` and `suggest` accept `--json`: stdout is exactly one JSON document and everything else goes to stderr. Every document has `schemaVersion` (currently `1`) and `command`. Fields are documented in [docs/json-output.md](json-output.md); new fields may be added, existing ones keep their meaning within a schema version.

`okproof explain 142.3 [--results 'results/*.xml']` shows the tests that claim a criterion, what each one did and why the criterion is in its state (also the read-only `okproof_explain` MCP tool). `okproof suggest` ranks existing untagged tests for each untested criterion (also the `okproof_suggest` MCP tool).

## Check run

With `--checks` (Action input `checks`, default `true`) `okproof gate` publishes one check run named `okproof` on the pull request head commit: a summary table and annotations on the test file and line (or the proof file line) of every criterion that is not met, plus dangling tags. It is built from the same problem list that decides the exit code. It needs `checks: write`; when the token cannot write checks (a fork's read-only token, a missing permission) okproof falls back to the job summary with a one-line note and never fails the run. The pull request comment stays controlled by `comment`. Evidence cells in the comment and summary link to the CI run.

### Optional signed results receipt

A separate Ed25519 receipt authenticates the exact completed result bytes and length, full lowercase commit SHA, and an externally supplied canonical base64url nonce (16–96 bytes). The verifier must obtain its expected SPKI public key, commit and fresh nonce independently of the tested code; signing uses an unencrypted PKCS8 PEM key kept outside the untrusted checkout. Keep the receipt path new for each run. This does not change gate evidence levels, prove assertions or test execution, or prevent reuse of the same nonce; the trusted verifier owns freshness. Use trusted directories, and upload the report and receipt together. Never expose the private key to untrusted test code.

After a real pytest run, for example:

```sh
pytest --junitxml=results.xml
okproof results-receipt sign results.xml --key "$SIGN_KEY" --commit "$EXPECTED_SHA" --nonce "$RUN_NONCE" --out results.receipt.json
okproof results-receipt verify results.xml --key "$TRUSTED_PUB" --commit "$EXPECTED_SHA" --nonce "$RUN_NONCE" --receipt results.receipt.json
```

Preserve the test runner exit code separately; signing a failed report is not a pass. Verify before ingesting the same unchanged report. Do not let files change between verification and ingestion.

The Playwright reporter also accepts explicit `resultsFile` and `receipt: { key, commit, nonce, out }` options. Both output paths must be new; a signing or writing error marks the reporter run failed. Never use the in-process signer with an untrusted runner that can access the signing key; use the separately controlled post-run signer instead. This receipt is distinct from GitHub artifact attestation.
