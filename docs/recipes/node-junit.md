# Recipe: the native Node test runner to okproof

Use Node.js 22 or later for this walkthrough (the generated workflow selects
Node 22; the commands were verified with Node 24.24.0 and okproof 0.5.0).
The core CLI also supports Node 20: check your runtime has the built-in
JUnit reporter if you use an older supported release. No browser, model
API key, or extra test framework is needed.

## 1. Add a proof and tag the tests

In your Node project (run `npm init -y` first if it is an empty directory):

```bash
npm install --save-dev --save-exact okproof@0.5.0
npx okproof init --issue 71 --title "Parser token behavior" --runner junit
```

Replace the placeholder checklist in `.okproof/71.md` with the two criteria
below. Use stable IDs so editing the order of criteria does not change the
test tags.

```markdown
## #71 Parser token behavior
- [ ] {#literal} The separator preserves following option-looking tokens as literal tokens.
- [ ] {#boolean} A boolean option leaves the following plain token positional.
```

Add these two files under `test/`. They test the built-in Node argument
parser, not a mocked result; in your project, use your actual code.

```js
// test/literal.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';

test('separator preserves following literal tokens [okproof:71.literal]', () => {
  const parsed = parseArgs({ args: ['--', '--blue', 'circle'], allowPositionals: true });
  assert.deepEqual(parsed.positionals, ['--blue', 'circle']);
});
```

```js
// test/boolean.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';

test('boolean option leaves following token positional [okproof:71.boolean]', () => {
  const parsed = parseArgs({
    args: ['--bright', 'circle'],
    options: { bright: { type: 'boolean' } },
    allowPositionals: true,
  });
  assert.equal(parsed.values.bright, true);
  assert.deepEqual(parsed.positionals, ['circle']);
});
```

Run `npx okproof check` to see the exact tags, then run the native tests and
let Node write the JUnit report:

```bash
node --test --test-reporter=junit --test-reporter-destination=junit.xml
npx okproof gate --results junit.xml --require-issues 71 --strict-assertions --lint
```

Letting Node write the file avoids shell-specific output encodings; Windows
PowerShell 5.1 writes UTF-16LE with `>`.

The runner reports whether tests passed; the gate should report 2/2
criteria met in this clean example. The native JUnit report carries
tagged test titles, but **does not report assertion counts**.
`--strict-assertions` refuses an unknown count without qualifying evidence.
`--lint` explicitly enables source lint, a heuristic that can recognize
assertion code; it does not measure executed assertions or turn an
unknown runner count into a measured one. Keep strict assertions enabled
and use the normal [assertion evidence rules](../assertion-proof.md).

## 2. Independently check the missing and failing controls

Run just the first test and re-evaluate its actual report:

```bash
node --test --test-reporter=junit --test-reporter-destination=junit.xml test/literal.test.mjs
npx okproof gate --results junit.xml --require-issues 71 --strict-assertions --lint
```

The runner exits 0, but the gate must exit 1 with `71.boolean` untested.
Then temporarily change only the expected positional value in the second
test to `['triangle']`. Run both tests again and evaluate the JUnit report,
even though the runner exits 1. The gate must exit 1 with
`71.boolean` failed. Restore the test and rerun both to get 2/2 again.
Run the gate as a separate command after a failed test; in CI, keep the
condition described below so failure is not swallowed.

To persist the complete results and optionally produce an HTML proof,
run after regenerating the passing report:

```bash
npx okproof ingest junit.xml --strict-assertions --lint
npx okproof report --out proof.html .okproof/ledger-71.json
```

A fresh-results gate alone does not save a ledger. A local report is
not CI approval or build provenance.

## 3. Adapt the generated JUnit workflow

To add a GitHub Actions starter workflow after creating your proof, pass
the same issue explicitly so you do not scaffold a second placeholder.
It does not overwrite an existing proof or workflow:

```bash
npx okproof init --issue 71 --title "Parser token behavior" --workflow --runner junit
```
The generic JUnit workflow has a placeholder `npm test` step; replace
that step with the native report command for your project:

```yaml
- name: Run tests (JUnit)
  run: node --test --test-reporter=junit --test-reporter-destination=junit.xml
```

Keep the separately generated okproof Action step, including its release
commit pin, `if: ${{ !cancelled() }}` and its `results` input set to `junit.xml`.
The test step retains the native runner exit code and the report remains
available to the Action even after a test failure. Do not mask the test
exit or disable required checks. Keep the Action's strict assertions and
source lint settings enabled (defaults: `strict-assertions: 'true'`,
`lint: auto`). Protect the proof files and workflow through the normal
[GitHub Action setup](../github-action.md).
