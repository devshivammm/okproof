import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('contributor guide and PR checklist use consistent local validation, documentation and evidence language', () => {
  const guide = readFileSync('CONTRIBUTING.md', 'utf8');
  const template = readFileSync('.github/pull_request_template.md', 'utf8');
  assert.match(guide, /npm run build[\s\S]*?node --test dist\/test\//);
  assert.match(guide, /npm test.*passes locally/);
  assert.match(template, /Behaviour changes.*fails.*passes with it; documentation-only.*links, commands, and examples/);
  assert.match(template, /`npm test` passes locally/);
  assert.match(template, /`npm run smoke` passes/);
  assert.doesNotMatch(template, /node scripts\/pack-smoke\.mjs/);
  for (const doc of [guide, template]) {
    assert.match(doc, /known-zero/i);
    assert.match(doc, /unknown[\s\S]*?compatibility/i);
    assert.doesNotMatch(doc, /assertion-less\s+results (?:still )?never count as proven/i);
  }
  assert.match(guide, /after commenting, ask a maintainer to rerun the CLA check/i);
});
