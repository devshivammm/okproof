# Other ways to attach a criterion to a test

A `[okproof:<id>]` tag in the test title is the default. Three more ways, for tests whose titles you cannot edit:

- **Playwright annotation.** With the okproof reporter, `test('plays', { annotation: { type: 'okproof', description: '7.play' } }, ...)`
  (or `test.info().annotations.push(...)`) claims criterion `7.play`. Several ids may be comma or space separated.
  Lint does not see annotations in source, only the reporter does, so run the gate with the reporter's results.
- **Mapping file.** `.okproof/mapping.json` maps a criterion to tests by their reported title. Use the exact title where possible; a leaf title can also match after whitespace or a suite/name delimiter (for example `Suite > Test one`), but not inside a longer joined name:

  ```json
  { "7.login": ["Signs in with a password"], "7.lock": [{ "title": "Locks out after 5 tries", "file": "tests/auth.test.ts" }] }
  ```

  The tag is added to the matching test's title when the results are read (ingest, gate, review). Entries that match
  no test are listed, and a file-qualified mapping requires matching source-file metadata in the report. A matching
  title alone is not enough. Delimited suffixes can still be ambiguous across suites, so use the full reported title and file where available. For pytest JUnit use `-o junit_family=xunit1` so the report includes testcase files; its
  default xunit2 family can omit them. The mapping warning distinguishes absent title, missing file metadata, and
  a different reported file. The file is under the same CODEOWNERS rule as the proof files. With `--base`, the gate lists
  each entry added since the base, and `--require-new-tests-for-new-claims` fails it (see [trust.md](trust.md)).
- **pytest marker.** `@pytest.mark.okproof("7.1")` claims criterion `7.1`.
  pytest does not add marks to JUnit by default. Opt in to the module
  `okproof_pytest` from the installed npm package's
  `integrations/pytest` directory. Nothing is loaded automatically. Install a
  version that includes the adapter as a local project dev dependency first;
  running only `npx okproof` does not put the module in local `node_modules`.

  ```sh
  npm install --save-dev okproof
  PYTHONPATH="$(npm root)/okproof/integrations/pytest${PYTHONPATH:+:$PYTHONPATH}" \
    python -m pytest -p okproof_pytest -o junit_family=xunit1 --junitxml=junit.xml
  npx okproof gate --results junit.xml
  ```

  On Windows, add the same directory to `PYTHONPATH` using your shell and
  the Windows path separator. With an older package, the equivalent
  [pytest marker fixture](https://github.com/okproof/okproof/blob/main/test/pytest-marker.test.ts) can be used instead.

  Use `pytest.param(value, marks=pytest.mark.okproof("7.1"))` to mark just
  one parameter case. A mark on a function, class, or module applies to
  every test to which pytest attaches it. Duplicate IDs on the same case
  are written once. Each case carries its own `okproof` JUnit property;
  when running separate jobs, write a separate results file per job.

  If the runner verified the tested commit or deployment, pass
  `--okproof-tested-commit <sha>` or `--okproof-tested-origin <http(s)-origin>`
  to pytest. The adapter does not infer build identity from the checkout
  or CI environment. It does not contact the deployment.

  `xunit1` is recommended for consumers that validate JUnit against a
  schema. pytest also emits testcase properties in `xunit2`, and okproof
  reads them, but not all other xunit2 consumers accept those extensions.
  The adapter does not count assertions. With strict assertions, an absent
  count stays unproven unless supported, explicitly enabled source lint
  supplies evidence. A marker applied only to a parameter case may not be
  recognized by source lint.

# Sharded Playwright runs

Under `--shard`, the okproof reporter writes `okproof-results/shard-<n>-of-<total>.json` (CTRF, with assertion counts and
no PR comment). Set `resultsFile` in the reporter options to write it for unsharded runs too. Upload each shard's file as
an artifact, download them into one folder, and run `okproof gate --results 'okproof-results/*.json'`: the files are merged
(a test seen twice keeps its worst result).
