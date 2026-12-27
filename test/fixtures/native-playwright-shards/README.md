# Neutral Playwright shard reports

Projected from native Playwright 1.66.1 JSON on Node 24.24.0. Retained native `config.version`, `config.shard`, and the suite/spec/outcome fields used by the adapter; dropped host paths, timestamps, error stack and timing noise.

In an empty project with `@playwright/test@1.66.1`, create two files importing `{ test, expect }` from `@playwright/test`:

- `a.spec.mjs`: `test('alpha [okproof:901.1]', () => expect(1).toBe(1));`
- `b.spec.mjs`: `test('beta [okproof:901.1]', () => expect(2).toBe(2));`

Run `npx playwright test --workers=1 --reporter=json --shard=1/2` and repeat for `2/2`, `1/3`, `2/3` and `3/3`. All exit 0; `3/3` has zero rows. Omit the shard flag for `unsharded.json`; for `failure.json`, change beta's expected value to 3 and rerun `2/2` (exit 1). No browser fixtures are used. The tests make malformed values and duplicate filenames as explicit negative controls.
