# Weak and unrelated tests

Part of the okproof reference; the [README](../README.md) has the short version and the full list of pages.

## Weak and unrelated tests

A tag is a claim; an assertion is evidence. A tagged test that passes but makes
zero assertions proves nothing, so okproof will not call its criterion met.
Silence is not proof.

A criterion gets one of four verdicts:

- `failed`: any claiming test failed, was flaky, skipped or timed out.
- `unproven` (shown as "UNPROVEN (no assertions)"): the claiming tests passed, but every one of them is weak. The ledger lists the weak test titles.
- `met`: all counted claiming tests passed and at least one qualifies under the assertion policy. A compatibility pass can accept an unknown runner count; explicitly enabled source lint supplies static evidence, not a runner-reported count. A recorded count does not itself prove that the assertions establish the criterion.
- `untested`: no test claims it.

A test is weak when its assertion count is exactly `0`. On the command line an
unknown count (the runner did not say) is not weak, so runners without counts
keep working. Pass `--strict-assertions` (or set `OKPROOF_STRICT_ASSERTIONS=1`) to
`okproof ingest`, or `strictAssertions: true` to the reporter, to treat unknown as
weak. The GitHub Action does this by default (`strict-assertions: false` relaxes
it); with lint on, a real assertion lint finds in the test source replaces an
unknown count, so node:test, Vitest and Jest users are not punished.

How each runner reports counts (the full table, with what happens when the count is unknown and what is not guaranteed, is in [What counts as an assertion, runner by runner](assertion-proof.md)):

- **Playwright reporter**: counts `expect` steps in the result's step tree, nested ones and `expect.soft` included. A result with no step list is unknown.
- **JUnit**: the `assertions="N"` attribute on `<testcase>` (PHPUnit style). Absent means unknown. A testcase that passed only after a retry is `flaky`, so never met: `<flakyFailure>`/`<flakyError>` (Maven Surefire), `<rerunFailure>`/`<rerunError>`, or a `rerun`/`reruns`/`rerun_count` property that is not `0`.
- **CTRF**: `extra.assertions` on a test, when it is a number. Otherwise unknown.

A confirmed verifier refutation still makes a criterion `failed`.

### `okproof lint`

A static check that needs no test run:

```bash
npx okproof lint                       # scan the working directory
npx okproof lint --tests tests/ui      # limit to a directory or file
npx okproof lint --tests "tests/**/*.spec.ts"  # quote globs so lint, not the shell, expands them
```

The optional positional argument is one scan directory. Unknown options,
extra directories, and missing or unreadable inputs are usage errors
(exit 2). A valid explicit selection with no matching test files reports
that in its text and JSON output. A default scan of an empty directory
still works.

It finds tests whose title has `[okproof:<id>]` and reports the ones with no
assertion in the body (`expect(`, `assert`, `.should(`, `t.Error`, `t.Fatal`,
`require.`, `toBe`, `toEqual`, `toHave`, ...), or whose only assertions are
trivial: `expect(true).toBe(true)`, `expect(1).toBe(1)`, `expect(true).toBeTruthy()`,
`assert.ok(true)`, `assert.equal(1, 1)`, `assert True`, `assert 1 == 1`,
`self.assertTrue(True)` and the like. It also treats as not asserting anything:
constant-only comparisons (`expect(2 + 2).toBe(4)`, `assert 2 + 2 == 4`),
`toBeDefined()`, `toBeTruthy()` or `not.toBeNull()` on a fixture such as `page`,
`browser`, `context`, `driver` or `app` (also `!!page`), `expect.assertions(0)`,
assertions only inside `if (false)` or after a `return`, only inside a local
function the test never calls, or only inside a `try { } catch { }` that swallows
the failure. One real assertion next to a trivial one is enough to pass this
check. A test that claims more criteria than `--max-claims` (default 3) is
reported `OVERCLAIM`: advisory, and a failure with `--strict-relevance`. Whatever the limit, the PR comment, the job
summary, `okproof report` and the gate output always list each test that claims more than 2 criteria, with the count,
so one weak test standing in for many criteria is visible; the gate result changes only when a limit is set
(`--max-claims` or `OKPROOF_MAX_CLAIMS`) together with `--strict-relevance`. A tagged test that calls `test.fail(`,
`test.fixme(` or `test.skip(` is reported `EXPECTED`, and with `--lint` its JUnit pass is withheld
(see [What counts as an assertion](assertion-proof.md#testfail-testfixme-and-testskip-in-junit)). It also reports tags naming a
criterion that no proof file lists, and criteria no tagged test claims. It
exits 1 on a weak test or a dangling tag. Untested criteria are listed but do
not fail the run. Also available as `lintTests()` and the `okproof_lint` MCP tool.

It scans `*.test.*`, `*.spec.*`, `*.e2e.*`, `test_*.py`, `*_test.py` and
`*_test.go`, skipping `node_modules`, `dist` and `.git`, files over 1 MB and
anything past 5000 files. It is a heuristic with no parser: it follows
brackets while skipping strings, comments and regex literals (JS, TS, Go) or
reads the indented block (Python). Put the tag in the test title. A test
that only calls a helper which asserts is reported weak, and a tag in a comment
above a test is not followed. Treat a hit as a prompt to look, not a verdict.
The ledger counts from your runner are the authority.

Some runners report no assertion counts at all (JUnit from `node --test`, for
example), so a test with no assertion would be marked met. Feed lint into the
ledger to close that gap:

```bash
npx okproof ingest junit.xml --lint            # scan every test file under the working directory
npx okproof ingest junit.xml --lint tests/ui   # or a path or glob (`--lint=<path>` also works)
npx okproof gate --results junit.xml --lint
```

A test lint finds weak (no assertion, or only trivial ones) is counted as having
asserted nothing, so its criterion is `unproven`. Lint findings are matched to
results by the `[okproof:<id>]` tag plus the test title. A count your runner
does report stands, except for tests lint calls trivial. A test lint calls
unrelated does not fail ingest, but it keeps its criterion at evidence level E1,
which fails the default E2 (see [Evidence levels](evidence-levels.md#evidence-levels)); add
`--strict-relevance` to make ingest and the gate fail outright. After a bare `--lint`, a
following word is read as the path; write `--lint=` to put the proof folder
after it. `gate --lint` needs `--results`.

#### Possibly unrelated tests

A tag is a claim, and an agent optimising for a green gate can tag a test that
checks something else. For every tagged test that does assert, lint compares the
claimed criterion with the test body and reports:

```
possibly unrelated: test 'login works' claims 5.1 ('A user can reset their password by email') but never mentions password, email, reset
```

`okproof lint` itself only prints warnings and exits 0 (when its findings feed a
ledger with `--lint`, an unrelated test caps its criterion at E1; see
[Evidence levels](evidence-levels.md#evidence-levels)). Add `--strict-relevance`
(`strictRelevance: true` for `lintTests()` and the MCP tool) to make each one a
failure (exit 1).

How it works: the criterion is lowercased and split on non-letters, a small
built-in stopword list and words shorter than 3 characters are dropped (so are
"user"/"users", which start nearly every criterion), and simple stems are
compared (`s`, `es`, `ed`, `ing`). The test body contributes its identifiers,
split on camelCase and snake_case, and its string literals. The test's own title
and (in Python) function name do not count, because they are the easiest thing to
copy from the criterion. If **none** of the criterion's key words appear in the
body, the test is reported. One shared word is enough to stay quiet.

Known limits, so you can weigh a hit:

- **Synonyms are out of scope.** A test that calls `changePass()` for "reset the password" is reported (false positive).
- **Compound words** such as `signup` against "sign up" do not match.
- **Helpers hide intent.** A test that only calls `runScenario()` mentions nothing; the words live in the helper.
- **Page objects and fixtures** (`loginPage.submit()`) can carry the meaning outside the test body.
- **False negatives are easy.** A test can mention the right words and still check nothing relevant; one shared word passes, and a common word in the criterion (such as "list") matches almost anything.
- It checks wording, not behaviour. It cannot tell that a test is wrong, only that it never talks about the thing it claims.
- Code identifiers such as `expect`, `test`, `page` and `assert` are ignored as body words, but the same words in a string literal count.

Treat it as a prompt to open the test, not a verdict.
