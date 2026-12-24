import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (recipe: string) => readFileSync(`docs/recipes/${recipe}.md`, 'utf8');

test('runner recipes use the CLI source-lint flag rather than the Action sentinel', () => {
  for (const recipe of ['e2e-junit', 'playwright', 'ctrf']) {
    const doc = read(recipe);
    assert.doesNotMatch(doc, /--lint\s+auto\b/, recipe);
    assert.match(doc, /`--lint`/, recipe);
    assert.match(doc, /`lint: auto`/, recipe);
    assert.match(doc, /`OKPROOF_LINT=auto`/, recipe);
  }
});

test('generic JUnit recipe points readers to the current runner command guide', () => {
  const doc = read('e2e-junit');
  assert.doesNotMatch(doc, /table in the README/);
  assert.match(doc, /\[runner guides\]\(\.\.\/results-and-runners\.md#runner-and-language-guides\)/);
});
