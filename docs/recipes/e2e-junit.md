# Recipe: end-to-end runners and other JUnit producers to okproof

Any tool that can write JUnit XML can feed okproof, including end-to-end test runners with a JUnit reporter (for example `e2e run --reporter junit`, if your tool has it), Cypress, Jest, Vitest, pytest, JUnit 5, Go (gotestsum) and .NET.

See the [runner guides](../results-and-runners.md#runner-and-language-guides) for tagging and export examples.

```bash
# 1. your runner writes junit.xml
# 2. ingest and gate
npx okproof ingest junit.xml
npx okproof gate --results junit.xml --strict-assertions --lint
```

On the CLI, bare `--lint` discovers test source, or use an explicit path such as
`--lint test`. The GitHub Action uses `lint: auto`; the equivalent environment
setting is `OKPROOF_LINT=auto`.

For Python projects, `okproof init --runner pytest --workflow` (also with
`--split`) selects Python 3.12, installs pytest and a root `requirements.txt`
when present, and writes `junit.xml`. Review the generated Python version and
replace its install step with your project's locked or custom dependency setup
as needed; keep the results path consistent. Use parameterized IDs containing
`[okproof:<id>]`, or the opt-in [pytest marker adapter](../other-ways-to-attach.md)
for custom markers.

## What to check on your producer

1. **The tag reaches the XML.** The test title the runner puts in `<testcase name="...">` must contain `[okproof:<issue>.<n>]`. Look at the file, not the source.
2. **Assertions.** okproof reads the `assertions` attribute of `<testcase>` when it is a whole number. Most producers do not write it, so the count is unknown, and with strict assertions an unknown count needs an assertion-aware reporter or explicit source lint (`--lint`) to find a qualifying assertion in the source. Lint reads JavaScript, TypeScript, Python, Go, Java, Kotlin and C#.
3. **Flaky.** A retried test counts as flaky only if the producer writes `<flakyFailure>`, `<flakyError>`, `<rerunFailure>`, `<rerunError>` or a non-zero `rerun` property. A producer that records only the last attempt hides flakiness.
4. **One file per spec.** If each spec overwrites the same file, only the last one survives. Write one file per spec or shard and pass a glob: `--results 'results/*.xml'`.
5. **Which commit.** Have the run write the commit into the report (`okproof.commit` JUnit property), so a stale result file is refused as `wrong-build`.

## When your runner is not listed

[What counts as an assertion](../assertion-proof.md) ends with the steps for an unlisted runner. TAP, TRX, Cucumber JSON, Jest JSON and Allure are read directly ([results formats](../results-formats.md)); anything else, convert to JUnit first.
