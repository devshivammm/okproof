import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const doc = (name: string) => readFileSync(`docs/${name}.md`, 'utf8');
test('assertion and evidence-level descriptions distinguish strict, compatibility and manual paths', () => {
  const assertions = doc('assertion-proof');
  const levels = doc('evidence-levels');
  assert.match(assertions.split('\n')[2]!, /strict assertions.*unknown count.*source lint.*strict assertions off.*compatibility.*manual evidence/i);
  assert.match(levels.match(/^\| E2 .*$/m)?.[0] ?? '', /unknown counts.*strict assertions.*off/i);
  assert.match(levels, /under the configured\nassertion policy/);
  assert.match(assertions.match(/^\| Generic JUnit XML .*$/m)?.[0] ?? '', /assertions.*property.*okproof\.assertions/);
  assert.doesNotMatch(assertions, /only route that carries a count/);
});
test('sync describes implemented opt-in push and current versus legacy tag hash lengths', () => {
  const sync = doc('reviewing-and-sync');
  assert.doesNotMatch(sync, /Not built yet:[^\n]*sync --push/);
  assert.match(sync, /sync --issue 142 --push` \(opt-in\)/);
  assert.match(sync, /8 hex digits/);
  assert.match(sync, /4 hex digits/);
});

test('assertion descriptions include invalid JUnit attribute fallback, lint policy, and no-tag manual restriction', () => {
  const assertions = doc('assertion-proof');
  const levels = doc('evidence-levels');
  const row = assertions.match(/^\| Generic JUnit XML .*$/m)?.[0] ?? '';
  assert.match(row, /absent or invalid/);
  assert.match(row, /1 to 9 trimmed digits/);
  assert.match(assertions.split('\n')[2]!, /enabled.*permitted.*manual evidence.*no tagged test/i);
  assert.match(levels.match(/^\| E2 .*$/m)?.[0] ?? '', /enabled and permitted source lint/);
  assert.match(levels, /manual evidence.*only when no tagged test/i);
});

test('design rationale describes the implemented evidence ladder and its policy limits', () => {
  const why = readFileSync('WHY.md', 'utf8');
  assert.doesNotMatch(why, /full\s+ladder is planned|Evidence Levels \(planned model\)|does not yet print a level/);
  assert.match(why, /ledger records.*verdict.*level/i);
  const row = (level: string) => why.match(new RegExp('^\\| ' + level + ' .*$','m'))?.[0] ?? '';
  assert.match(row('E1'), /tagged test passed.*quarantine.*passed cleanly/i);
  assert.match(row('E2'), /runner count.*permitted source lint.*compatibility.*unknown/i);
  assert.match(row('E3'), /E2.*verifier.*differential.*revert.*red-first/i);
  assert.match(row('E4'), /E3.*CI.*results.*base.*red-first.*required/i);
  assert.match(why, /\(docs\/evidence-levels\.md\)/);
});
