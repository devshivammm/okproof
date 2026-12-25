import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Action self-test checks the full PR history without credential persistence or guard overrides', () => {
  const workflow = readFileSync('.github/workflows/self-test.yml', 'utf8');
  const checkout = workflow.match(/      - uses: actions\/checkout@[^\n]+\n        with:\n(?:          [^\n]+\n)+/)?.[0] ?? '';
  assert.match(checkout, /^          fetch-depth: 0$/m);
  assert.match(checkout, /^          persist-credentials: false$/m);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(workflow, /^          (?:criteria-guard|tamper-guard): ['"]?false/m);
  assert.doesNotMatch(workflow, /^          (?:allow-criteria-change|allow-test-change): ['"]?true/m);
});
