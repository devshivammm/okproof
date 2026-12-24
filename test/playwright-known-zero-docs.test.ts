import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Playwright reporter guidance distinguishes recorded zero from a missing assertion count', () => {
  const text = readFileSync('docs/results-and-runners.md', 'utf8');
  const item = text.match(/^- The (?:okproof )?Playwright reporter counts[\s\S]*?(?=^-[ \t]|^##|$)/m)?.[0] ?? '';
  assert.match(item, /recorded zero makes the test weak even without strict assertions/i);
  assert.match(item, /source lint cannot raise a recorded zero/i);
  assert.match(item, /use Playwright's `expect` or an assertion-aware reporter/i);
  assert.match(item, /missing assertion count .*explicit source lint/i);
  assert.doesNotMatch(item, /or let lint find the assertion/);
});
