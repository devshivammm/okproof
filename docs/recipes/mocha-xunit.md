# Recipe: standalone Mocha to okproof

Use Node.js 22 or later. Mocha's built-in xUnit reporter writes JUnit-compatible
XML; no reporter adapter is required. These commands were verified with Mocha
11.7.5. Keep your project's installed okproof version and lockfile.

## 1. Write the requirements and tests

In an empty project:

```bash
npm init -y
npm install --save-dev --save-exact okproof@0.5.0 mocha@11.7.5
npx okproof init --issue 294 --title "Token behavior" --runner junit
```

Replace the placeholder in `.okproof/294.md` with:

```markdown
## #294 Token behavior
- [ ] {#split} Splits comma-separated tokens in order
- [ ] {#trim} Removes surrounding whitespace from a token
```

Create this small implementation and its tests. In a real project, test your
existing implementation instead.

```js
// tokens.cjs
exports.split = input => input.split(',');
exports.trim = input => input.trim();
```

```js
// test/tokens.test.cjs
const assert = require('node:assert/strict');
const { split, trim } = require('../tokens.cjs');
describe('token behavior', () => {
  it('splits comma-separated tokens in order [okproof:294.split]', () => {
    assert.deepEqual(split('blue,green'), ['blue', 'green']);
  });
  it('removes surrounding whitespace from a token [okproof:294.trim]', () => {
    assert.equal(trim('  blue  '), 'blue');
  });
});
```

Run `npx okproof check` to verify the tags.

## 2. Run the native reporter and gate

Let Mocha write the report directly:

```bash
npx mocha test/tokens.test.cjs --reporter xunit --reporter-option output=junit.xml
npx okproof gate --results junit.xml --require-issues 294 --strict-assertions --strict-relevance --lint test/tokens.test.cjs
```

In a POSIX shell, `npx mocha test/tokens.test.cjs --reporter xunit > junit.xml`
is equivalent. The runner and gate both exit 0 for the complete sample (2/2
criteria met). Mocha's XML does not include assertion counts. Under strict
assertions, an unknown count alone is unproven; explicit source lint can
recognize the assertions but is not a measured runtime count. Strict
relevance is a conservative check, not semantic proof: use test titles
that describe the actual tested behavior. Do not invent wording simply to
make a criterion pass.

Run only the first test and gate its fresh report:

```bash
npx mocha test/tokens.test.cjs --grep 'splits comma-separated' --reporter xunit --reporter-option output=junit.xml
npx okproof gate --results junit.xml --require-issues 294 --strict-assertions --strict-relevance --lint test/tokens.test.cjs
```

The runner exits 0 but the gate exits 1 (`294.trim` is untested).
Next replace `exports.trim = input => input.trim();` with
`exports.trim = input => input;` and run the full test command and gate again.
The runner and gate both exit 1, with `294.trim` failed. Restore the implementation,
rerun the full suite and gate, then optionally persist a local report:

```bash
npx okproof ingest junit.xml --strict-assertions --strict-relevance --lint test/tokens.test.cjs
npx okproof report --out proof.html .okproof/ledger-294.json
```

A fresh-results gate does not need a saved ledger. A local report is not CI
approval.

## 3. Adapt the JUnit workflow

After the proof is written, scaffold a workflow with the same issue:

```bash
npx okproof init --issue 294 --title "Token behavior" --workflow --runner junit
```

Replace the template's generic test step with:

```yaml
- name: Run tests (JUnit)
  run: npx mocha test/tokens.test.cjs --reporter xunit --reporter-option output=junit.xml
```

Keep the separate okproof Action step and its `if: ${{ !cancelled() }}`
condition, with `results: junit.xml`. The failed runner step remains failed;
the gate can still evaluate its report. Do not mask either exit status.
The Action enables strict assertions and strict relevance by default. Its
`lint: auto` scans sources; to limit it as above, set
`lint: test/tokens.test.cjs` on the Action step. Protect proof files and the
workflow using the normal [GitHub Action setup](../github-action.md).
