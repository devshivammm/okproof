# Weak and unrelated tests

Find missing, weak, or unrelated assertions and distinguish source lint from observed runner counts.

[Reference index](README.md).

## Weak and unrelated tests

A tag is a claim. A recorded-zero test supplies no qualifying assertion evidence.

Common criterion verdicts:

- `failed`: a counted claiming test failed, skipped or timed out.
- `flaky`: counted tests only passed or were flaky, with at least one flaky; also when all claiming tests are quarantined flaky tests.
- `unproven`: tests passed but none supplies qualifying evidence. Gate labels distinguish recorded zero from insufficient assertion evidence.
- `met`: all counted claiming tests passed and at least one qualifies under the assertion policy. A compatibility pass can accept an unknown runner count; explicitly enabled source lint supplies static evidence, not a runner-reported count. A recorded count does not itself prove that the assertions establish the criterion.
- `untested`: no test claims it.

A test is weak when its assertion count is exactly `0`. On the command line an
unknown count (the runner did not say) is not weak, so runners without counts
keep working. Pass `--strict-assertions` (or set `OKPROOF_STRICT_ASSERTIONS=1`) to
`okproof ingest`, or `strictAssertions: true` to the reporter, to treat unknown as
weak. The GitHub Action does this by default (`strict-assertions: false` relaxes
it); with lint on, a real assertion lint finds in the test source replaces an
unknown count, so node:test, Vitest and Jest users are not punished.

For the runner-specific count and retry rules, see [assertion proof](assertion-proof.md). A confirmed verifier refutation still makes a criterion `failed`.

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

Lint checks tagged `[okproof:<id>]` tests for missing assertions, trivial constants/fixture-only assertions, dead code, unused helpers and swallowed failures. Examples include `expect(true).toBe(true)`, `expect(1).toBe(1)`, `expect(true).toBeTruthy()`, `assert.ok(true)`, `assert.equal(1, 1)`, `assert True`, `assert 1 == 1`, `self.assertTrue(True)`, `toBeDefined()` or `toBeTruthy()` on `page` (including `!!page`), and `expect.assertions(0)`. See [supported languages, patterns and limits](assertion-proof.md#the-static-lint); one real assertion is enough. It also reports dangling tags, unclaimed criteria, `EXPECTED` (`test.fail`, `test.fixme`, `test.skip`, withheld JUnit passes with `--lint`) and `OVERCLAIM` above `--max-claims` (default 3). Weak tests and dangling tags fail lint; untested criteria do not. Overclaims are advisory unless `--strict-relevance`; regardless of limit, comments, job summaries, reports and gate output list tests claiming more than 2 criteria with counts. Gate failure requires the configured limit (`--max-claims` or `OKPROOF_MAX_CLAIMS`) plus `--strict-relevance`. Also available through `lintTests()` and `okproof_lint` MCP. The source scanner follows brackets while skipping strings/comments/regex (JS/TS/Go) or indented blocks (Python), not a parser; runner counts remain authoritative except the [documented trivial-pattern exception](assertion-proof.md#the-static-lint).

Some runners report no assertion counts at all (JUnit from `node --test`, for
example), so a test with no assertion would be marked met. Feed lint into the
ledger to close that gap:

```bash
npx okproof ingest junit.xml --lint            # scan every test file under the working directory
npx okproof ingest junit.xml --lint tests/ui   # or a path or glob (`--lint=<path>` also works)
npx okproof gate --results junit.xml --lint
```

`--lint` feeds weak and unrelated findings into the ledger. Matching uses the criterion tag and test title (file when available); measured counts and strict mode follow [the assertion policy](assertion-proof.md#the-static-lint). Unrelated tests are capped at E1 (below default E2); `--strict-relevance` fails ingest and gate outright. After bare `--lint`, the following word is its path; use `--lint=` before a positional proof folder. `gate --lint` requires `--results`.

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

Relevance is lexical overlap: the tagged test title (without tags), body identifiers (camel/snake case) and strings count. English drops stopwords/short words (including user/users), stems `s`, `es`, `ed`, `ing`; see [multilingual rules](non-english.md) for Unicode, German/Spanish/French and bounded CJK fallback requiring two meaningful segments. Ordinary matching can pass on one shared word. Code words (`expect`, `test`, `page`, `assert`) are ignored in body identifiers, not strings. Synonyms, English compounds (`signup` vs `sign up`), helpers and page objects can hide intent; relevant title or words can coexist with meaningless assertions. Not semantic proof.

Treat it as a prompt to open the test, not a verdict.
