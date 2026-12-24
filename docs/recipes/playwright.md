# Recipe: Playwright to okproof

Two ways. Use the reporter when you can: it counts real `expect` steps and detects flaky tests. Use Playwright's JUnit output when you cannot change the config.

## A. The okproof reporter (recommended)

Install okproof as a development dependency and commit your lockfile:

```bash
npm install --save-dev --save-exact okproof
```

Append the okproof reporter to the reporters you already use. Do not pass
`--reporter` on the test command: it replaces the configured reporters.

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [
    ['list'], // Keep this and any other existing reporters.
    ['okproof/playwright', {
      github: false, // The gate owns the PR check and comment.
      resultsFile: process.env.OKPROOF_PLAYWRIGHT_RESULTS_FILE,
    }],
  ],
});
```

Tag the test, not the describe block:

```ts
test('a member sees the theme selector [okproof:142.1]', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('combobox', { name: 'Theme' })).toBeVisible();
});
```

For a single run (POSIX shell):

```bash
OKPROOF_PLAYWRIGHT_RESULTS_FILE=okproof-results.json npx playwright test
npx okproof gate --results okproof-results.json --strict-assertions
```

The generated workflows (`okproof init --workflow --runner playwright`, with or
without `--split`) set the output variable themselves and gate on this CTRF file,
not a JUnit report. If you're migrating an existing workflow, add the reporter
entry first, then update its test command and results input together. `init`
does not overwrite an existing configuration or workflow.

For shards, leave `OKPROOF_PLAYWRIGHT_RESULTS_FILE` unset. Each
`npx playwright test --shard=N/TOTAL` writes its own
`okproof-results/shard-N-of-TOTAL.json` in the same CTRF format. Upload each shard's
file as a separate artifact. After all shards finish, verify that each expected
file was collected and gate on the combined results:

```bash
npx okproof gate --results 'okproof-results/shard-*.json' --strict-assertions
```

A test with no `expect` step is `unproven`; a test that passed only on a retry is
`flaky`, never `met`. Assertions made with `node:assert` or chai are not
Playwright `expect` steps and count as 0. The gate reads the results files, not
the per-shard ledgers. See [merging several results files](../results-and-runners.md#several-results-files-several-proof-folders).

## B. Playwright's JUnit output

```bash
PLAYWRIGHT_JUNIT_OUTPUT_NAME=junit.xml npx playwright test --reporter=junit
npx okproof gate --results junit.xml --strict-assertions --lint
```

On the CLI, bare `--lint` discovers test source, or use an explicit path such as
`--lint test`. The GitHub Action uses `lint: auto`; the equivalent environment
setting is `OKPROOF_LINT=auto`.

Playwright writes no assertion count, so with strict assertions on the count comes from `okproof lint` reading your test source. A retried pass looks like a plain pass in this file, so a flaky test cannot be detected; okproof prints a warning when it recognises the file. Add the reporter (A) or a CTRF reporter if you need flaky detection.

## Check it worked

Break one assertion on purpose and re-run: the criterion must turn `failed`. Remove the `expect` and re-run: it must turn `unproven`. If neither happens, the tag is not in the reported title.
