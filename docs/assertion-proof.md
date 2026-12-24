# What counts as an assertion, runner by runner

For automated evidence, all claiming tests not set aside by quarantine must pass cleanly, and at least one must qualify under the assertion policy. A recorded zero cannot supply that evidence. With strict assertions on, an unknown count cannot qualify unless enabled and permitted source lint supplies assertion evidence; with strict assertions off, unknown counts can qualify for compatibility, not because a runtime assertion was observed. Explicitly accepted [manual evidence](manual-evidence.md) is a separate path only when no tagged test claims the criterion. This page describes each input and what its evidence means.

Two settings decide what "unknown" means:

- **Strict assertions** (`--strict-assertions`, `OKPROOF_STRICT_ASSERTIONS=1`, the reporter option `strictAssertions: true`, the Action input `strict-assertions`, which is `true` by default). With it on, a passing test whose count is unknown is weak. With it off (the command line default), unknown is not weak and the criterion can be `met`. A count of exactly `0` is weak either way.
- **Lint** (`--lint` on `ingest` and `gate`; the Action's `lint` input, `auto` by default). It reads your test source and can supply an assertion signal for an unknown count, or mark a test weak. The `--exclude-lint-upgraded` policy refuses lint-supplied counts. It never overrides a count the runner reported, with one exception (below).

The ledger Markdown and PR evidence table label source-lint evidence, unknown counts,
counts with unspecified origin, and existing manual records. An older ledger with a
count but no recorded source does not gain runtime provenance from this display.
These labels do not change the criterion's evidence grade or verdict.

## The table

| Input | How the count is obtained | If unknown | okproof still guarantees | okproof does not guarantee |
| --- | --- | --- | --- | --- |
| Playwright with the okproof reporter | Counts `expect` steps in the result's step tree, nested and `expect.soft` included | Only when the result has no step list at all. A step list with no `expect` in it is a count of 0 | A test with no `expect` step is `unproven` even without strict mode; a retried pass is `flaky` | That an `expect` step checks something relevant; assertions from `node:assert` or chai are not steps and count as 0 |
| Playwright's own JUnit output | None. Playwright writes no `assertions` attribute | Always unknown | Status of each test; with strict mode and no lint, every such criterion is `unproven` | That a retried test was flaky: a pass on retry looks like a plain pass |
| CTRF JSON | `extra.assertions` on a test, when it is a whole number of 0 or more | Unknown when the field is missing, a string, negative or fractional | Status, flaky (`flaky: true` or `retries` above 0), and the count when given | That the number is true: okproof trusts the reporter that wrote it |
| Generic JUnit XML | The `assertions` attribute of `<testcase>`, or a testcase property named `assertions` / `okproof.assertions` when the attribute is absent or invalid; 1 to 9 trimmed digits | Unknown when neither source provides a valid count; the `<testsuite>` attribute is not read | Status, and flaky from `<flakyFailure>`, `<flakyError>`, `<rerunFailure>`, `<rerunError>` or a non-zero `rerun` property | That a runner that wrote a count counted real assertions |
| Static lint of test source | Finds assertion words in the tagged test body; not a count, a yes or no | A language or file lint does not read is simply not judged | Catches a test with no assertion, and five weak patterns (below) | Anything lint cannot see: helpers, page objects, a meaningless assertion that is not trivial |

## Playwright with the okproof reporter

Source: `src/playwright.ts`, function `countAssertions` and `onTestEnd`.

The reporter walks the step tree of each test result and counts every step whose `category` is `expect`. Nested steps are counted, so is an `expect.soft`. Three results run through it:

- A tree with two `expect` steps nested in a `test.step` and one at the top: the count is 3.
- An empty step list (`[]`): the count is 0.
- No `steps` field at all: the count is `undefined`.

That gives three behaviours, each seen in a run of the reporter against a two-criterion proof file:

- The step list holds `expect` steps: counted, the criterion is `met`.
- The step list holds only `pw:api` and hook steps: count 0, the ledger says `1 unproven (no assertions)`, **with or without strict mode**.
- No step list: unknown. With default settings the ledger said `1/2 criteria met`; with `strictAssertions: true` it said `0/2 criteria met, 1 unproven (no assertions)`.

The okproof Playwright reporter also records a bounded observed `retryHistory` in test entries in ledger JSON:
ordered `{ retry, status }` values, with retry ordinal 0 for the first attempt. Its CTRF output carries the same optional
sequence in `extra.okproofRetryHistory`. Absent history (including older producers, gaps, malformed or contradictory
metadata, or more than 32 attempts) means unknown, not zero retries. Identical histories from duplicate reports are retained once; differing or unavailable
histories for the same merged test are omitted rather than joined. This is advisory metadata only; final verdicts and
assertion-evidence policy are unchanged. Other producers' standard retry flags still affect flakiness as before, but
this field does not infer their attempt histories.

The reporter does not run lint, and it only turns strict mode on from the `strictAssertions` option or the `OKPROOF_STRICT_ASSERTIONS=1` environment variable. The Action's `strict-assertions` default applies to the Action's own `ingest` and `gate` steps, not to a reporter running inside your `playwright test` process.

A test that passes only after a retry (`result.retry > 0`) is recorded as `flaky` and its criterion is `flaky`, never `met`.

## Playwright's own JUnit output

Source: `src/junit.ts` `outcomeOf` (no `assertions` attribute is written by Playwright, so the count is always unknown) and `src/results-merge.ts` `looksLikePlaywrightJUnit`.

Two consequences:

- With strict mode on and no lint, every criterion proven only from this file is `unproven`. Run on such a file: `criterion 1.1 is UNPROVEN (no assertions)`. With strict mode off, the same file gave `2/2 criteria met`.
- A test that failed and then passed on retry is written as a plain pass, so okproof sees `passed`. It cannot be flagged `flaky` from this file.

When the file contains Playwright's `[[ATTACHMENT|` marker inside a `<testsuite>`, `gate` and `ingest` print:

```
okproof: pwjunit.xml looks like Playwright's JUnit output, which shows a test that passed on retry as a plain pass, so a flaky test cannot be detected from it. Use the okproof reporter or CTRF for Playwright to get the flaky verdict.
```

The warning is a heuristic on that marker. A Playwright JUnit file without any attachment does not trigger it, and the retry blind spot is still there. Use the okproof reporter, or a CTRF reporter that sets `flaky` or `retries`.

### `test.fail()`, `test.fixme()` and `test.skip()` in JUnit

A test marked `test.fail()` that fails is an *expected* result to Playwright, and its JUnit file writes it as a plain
pass. JUnit has no field for the expected status, so okproof cannot tell it from a real pass by reading the file alone.
With `--lint`, okproof reads the test source: a tagged test that calls `test.fail(`, `test.fixme(` or `test.skip(`
(on the test itself or inside its body, with or without a condition) is withheld. Its result gets the status
`expected-failure`, the criterion is `failed`, and the ledger's `reason` says why:

```
withheld: "upload a file [okproof:1.1]" is marked test.fail()/test.fixme()/test.skip(), and JUnit reports an expected failure as a pass; ...
```

`okproof lint` lists such tests as `EXPECTED`. Without `--lint` the JUnit path cannot see the annotation, so it is a
known limit of that path. The strict paths are the okproof Playwright reporter and Playwright's JSON reporter
(`--format playwright-json`), which carry the expected status: a result counts as passed only when Playwright
expected it to pass and it did.

## CTRF JSON

Source: `src/ctrf.ts`, function `parseCTRF`.

`extra.assertions` is read when it is `typeof number`, an integer and not below 0. In a run, `2` was accepted; `"2"` (a string) and `-1` were both treated as unknown, and under strict mode both criteria were `unproven`. A test with no `extra` is unknown. Status `passed` with `flaky: true` or `retries` above 0 becomes `flaky`.

CTRF has no standard assertion count. A CTRF writer has to put the number in `extra.assertions` for okproof to see it. See "If your runner is not listed".

## Generic JUnit XML

Source: `src/junit.ts`, function `outcomeOf` (the `counted` line).

Two things supply a count: the `assertions` attribute on `<testcase>`, or, when that is absent or invalid, a `<property name="assertions" value="N"/>` (or `okproof.assertions`) inside the `<testcase>`, for reporters that can attach properties but not attributes. Either is read only if its trimmed value is 1 to 9 digits. Checked with `assertions=" 4 "` (read as 4), `assertions="1.5"` (unknown), and `assertions="9"` on the `<testsuite>` (ignored). In CTRF the count is `extra.assertions` on the test (a non-negative integer). No other attribute, tag or property supplies a count. When it is absent the count is unknown; strict mode then makes the test weak, enabled, permitted source lint can supplement it.

JUnit does carry flaky information in some runners: `<flakyFailure>`, `<flakyError>`, `<rerunFailure>`, `<rerunError>`, and a `<property name="rerun" ...>` (also `reruns`, `rerun_count`) whose value is not `0`, empty or `false`. A testcase with one of these is `flaky`. Some runners write a retried test as several `<testcase>` entries instead (same file, classname, suite and name) in one file. If every failure comes before a pass (fail-pass, fail-fail-pass), the group is one `flaky` outcome that takes its assertion count from the last passing attempt. A failure after a pass (pass-fail, fail-pass-fail) or no pass at all (fail-fail) stays `failed`, skipped attempts are ignored, and the same test in two different results files is not merged. Checked with `<flakyFailure>` and a `rerun=1` property: both criteria were `flaky`, with or without strict mode.

## The static lint

Source: `src/lint.ts` (`analyzeSource`, `discoverTestFiles`, `applyLintToOutcomes`) and `src/weak-signals.ts` (`ASSERTION`, `judge`).

**What it reads.** Test files whose name matches the usual conventions (`*.test.*`, `*.spec.*`, `*.e2e.*`, `*.cy.*`, files under `__tests__/`, `test_*.py`, `*_test.py`, `*_test.go`, Java, Kotlin and C# test names), with the extensions `ts tsx js jsx mjs cjs mts cts py go java kt cs`. Directory scans skip `node_modules`, `dist` and `.git`, files over 1 MB, and anything past 5000 files.

**Ruby, PHP and Rust.** Lint reads RSpec (`describe`/`context`/`it`/`specify`, assertions `expect`, `should`, `is_expected`, `assert_*`), PHPUnit and Pest (`test*` methods, `#[Test]`, `@test`, `it()`/`test()`; assertions `$this->assert*`, `expectException`, `expect()`, mock `expects`) and Rust (`#[test]`, `#[tokio::test]`, `#[rstest]`; `assert!`, `assert_eq!`, `assert_ne!`, `panic!`, `#[should_panic]`). It reports a test with no assertion and a test whose only assertions are constants (`assert_eq!(1, 1)`). It does not find dead code or swallowed failures in these languages. Test files are `*_spec.rb`, `*_test.rb`, `*Test.php`, and Rust `tests/*.rs`, `*_test.rs`, `*_tests.rs`; a Rust unit-test file in `src/` is scanned when named with `--tests path/to/file.rs`.

**What it does not read.** Every other extension. If you name a single file explicitly with `--tests path/to/file`, lint reads it whatever its extension, and judges a language it does not know as if it were JavaScript; treat that as meaningless.

**Which assertion words count** (`ASSERTION` in `src/weak-signals.ts`, applied to the body with strings and comments blanked): `expect(` or `expect.`, `assert(`, `assert.x(`, `assertX(` (with a call parenthesis), Python's `assert x` statement, `.should`, `should(`, `t.Error`, `t.Fatal`, `require.`, `.not.to`, `.toBe`, `.toEqual`, `.toHave`, `.toMatch`, `.toThrow`, `.toContain`, `.toStrictEqual`, `pytest.raises`, `Assert.`, `Assertions.` and `.Should…`. `expect.assertions(n)` and `expect.hasAssertions()` are declarations, not assertions.

**The weak kinds it reports.** Each was run against a TypeScript test; these are the `lint` outcomes:

| Kind | Example | Reported as |
| --- | --- | --- |
| No assertion at all | `const count = 1;` | `no assertion in test body` |
| `expect.assertions(0)` | `expect.assertions(0);` | `no assertion that can fail (expect.assertions(0))` |
| Only in dead code | `if (false) { expect(...) }`, or code after `return` or `throw` | `... (only in dead code)` |
| Only in a function the test never calls | `function check() { expect(...) }` never mentioned again | `... (only in a function the test never calls)` |
| Only inside a try/catch that swallows the failure | `try { expect(...) } catch (e) { console.log(e) }`, where the catch neither throws, fails nor asserts | `... (only inside try/catch that swallows the failure)` |
| Only constant or fixture comparisons | `expect(2 + 2).toBe(4)`, `expect(page).toBeDefined()`, Python `assert 1 == 1` | `... (only constant or fixture comparisons)` |

The old trivial patterns (`expect(true).toBe(true)`, `assert True`, `self.assertTrue(True)`) are caught as well. Fixture names are `page browser context browserContext driver app client request server`. One real assertion next to a trivial one is enough to pass. A test that only calls a helper which asserts is reported as weak (the helper body is not followed), and a tag in a comment above a test is not followed.

**How lint feeds the ledger** (`applyLintToOutcomes`), checked with `gate --results <file> --lint`:

- A test lint calls weak gets count 0, so its criterion is `unproven`. All six weak tests above came out `UNPROVEN (no assertions)`.
- A runner count above 0 stands, except when lint calls the test trivial (dead code, constants, fixtures and so on). With `assertions="5"` on a constants-only test, lint overrode it to 0. With `assertions="5"` on a test lint calls weak only because it has no assertion, the runner's 5 stood and the criterion was met.
- A runner count of exactly 0 is never raised by lint. With `assertions="0"` on a test whose source has a real `expect`, the criterion was still `unproven`.
- Unknown count plus a real assertion found by lint becomes 1: `okproof lint: real assertion found (runner reported no count)`. This is how runners that report no counts at all (JUnit from `node --test`, Vitest, Jest) stay usable under strict mode.
- Lint matches findings to results by the `[okproof:<id>]` tag, the test title and, when both sides give one, the file. It says nothing when a title matches both a weak and a strong test.

Lint also reports advisory relevance and over-claiming warnings, and a test it calls unrelated cannot reach E2 (see the README, "Weak and unrelated tests").

## How the inputs combine into verdicts

Source: `src/ledger.ts` (`isWeak`, `buildLedger`) and `src/evidence.ts` (`gradeEvidence`).

- A test is weak when its count is 0, or when strict mode is on and the count is unknown (`isWeak`).
- Every claiming test must be `passed`. Any flaky test makes the criterion `flaky`; anything else not passed makes it `failed`.
- If every claiming test is weak, the verdict is `unproven`. Otherwise it is `met`, subject to the required level.
- **`unproven`**: the tagged tests passed, but none is known to have asserted. In the runs it was exit 1 from `gate` and the line `is UNPROVEN (no assertions): add a real assertion to ...`.
- **`insufficient`**: the tests would make the criterion `met`, but its evidence level is below the level it requires. A criterion written `{E3}` with a passing, counted test gave: `criterion 3.1 has E2 evidence but requires E3: survive adversarial verification ...`, and `explain 3.1` showed `verdict: INSUFFICIENT EVIDENCE   evidence E2/E3`. Assertion counts do not lift a criterion past E2; E3 needs `okproof verify`, or a diff marking it `proven-by-change` or a version 2 revert file recording an observed tagged failure and `covered`.
- Levels: a criterion with a passing tagged test is E1. E2 needs every tagged test passed cleanly, at least one not weak and not called unrelated by lint (`gradeEvidence`). A weak criterion therefore stops at E1.
- `unproven` does not depend on `--min-level`: with `--min-level E1`, a test that asserted nothing was still `unproven`.

## If your runner is not listed

1. **Preferred: CTRF with `extra.assertions`.** If you can write the report yourself (a small custom reporter or a post-processing script), emit a CTRF test object with `"extra": { "assertions": <whole number> }`. JUnit can also carry counts through the testcase attribute or property described above. Use a number your runner counted, not a constant: okproof cannot tell.
2. **Or let lint read the source** (`--lint`, on by default in the Action). That works only for the languages above, and only finds out whether an assertion word is present, not how many ran.
3. **Or relax strict mode** (`strict-assertions: false`), accepting that an unknown count is not weak. Then a test with no assertion that lint cannot read will be `met` if it passes. Do this knowingly.
4. If you can do neither, keep strict mode on. The criterion will say `unproven` and tell you to add a real assertion, which is the safe failure.

If strict mode is on and lint is off in the Action, it prints a warning that every test with no reported count is unproven.

## Limits

- A deterministic tool cannot judge whether an assertion is **meaningful**. okproof knows a test passed and, at best, that an assertion ran or an assertion word is in the source. It does not know the assertion checks the right thing.
- Lint catches **trivial patterns**, not every weak test. `expect(response).toBeTruthy()` on a value that is always truthy, an assertion on the wrong field, an assertion repeated from setup, an assertion in a helper, or a Page Object method that does not check anything will all pass.
- Lint is a heuristic with no parser; a hit is a prompt to look, not a verdict. It is biased towards not flagging, so a missed weak test is more likely than a false one.
- A runner's count is trusted as given. A reporter or CTRF writer that writes a made-up number defeats the count; protect your reporter configuration and the results path like the proof files (see [the trust model](trust.md)).
- The Playwright reporter counts `expect` steps only. A Playwright test that asserts with `node:assert` or chai reports 0.
- A pass on retry in Playwright's own JUnit output cannot be told from a clean pass.
- The strongest checks are the ones that do not rely on a count: the differential proof, the revert check and the verifier (see the README). Use them for criteria that matter.

## What was run

All in a temporary folder with `.okproof/1.md` (two criteria) and a results file, using `node dist/src/cli.js gate --results <file> --min-level E1` and `node dist/src/cli.js explain <id> --results <file>`, with and without `--strict-assertions`, and with `--lint`. The repros: JUnit with no counts, with `assertions` values `3`, `0`, `" 4 "`, `1.5`; JUnit with `<flakyFailure>` and a `rerun` property; a Playwright-style JUnit file with an attachment marker; CTRF with `extra.assertions` as `2`, `"2"` and `-1`; the reporter driven with step lists; `okproof lint` on a TypeScript spec with each weak kind, a Python test, a Java test, a Go test, and Ruby and Rust files.


## Tags on a parent test

A tag on a test that has nested subtests (reported as `Parent > child`, `Parent/child`, or as tests inside a suite named for the parent) claims the criterion for the parent entry only. The gate prints a line naming the subtests that do not carry the tag, and says when a subtest failed while the parent is reported as passed. Tag each subtest, or pass `--tag-scope suite` so a subtest also claims what its parent entry claims.
