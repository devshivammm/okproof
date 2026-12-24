import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Go native JUnit guidance keeps tag claiming distinct from strict lint association', () => {
  const guide = readFileSync('docs/results-and-runners.md', 'utf8');
  const row = guide.match(/^\| Go \|.*$/m)?.[0] ?? '';
  assert.match(row, /gotestsum --junitfile junit\.xml/);
  assert.match(row, /equal_tokens\[okproof:1\.1\]/);
  assert.match(guide, /Go replaces spaces with underscores/);
  assert.match(guide, /without a space before the tag/);
  assert.match(guide, /Go JUnit.*no assertion count/);
  assert.match(guide, /static evidence, not a runtime assertion count/);
  assert.match(guide, /--strict-assertions --lint --tests/);
});

// Unmodified Go 1.24.6 / gotestsum 1.12.3 native XML captures from the
// self-contained neutral source fixture. No Go install is needed for this
// parser/lint regression. The separately executed native runs had exits 0,0,1,0.
import { mkdtemp, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { parseJUnit } from '../src/junit.js';
import { lintOutcomes } from '../src/lint.js';

const sourceDir = fileURLToPath(new URL('../../test/fixtures/runners/gotestsum-native/', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
test('actual gotestsum captures preserve strict evidence association and negative controls', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-go-junit-'));
  try {
    await mkdir(join(root, '.okproof'));
    await writeFile(join(root, '.okproof', '1.md'), '## #1 Toy tokens\n- [ ] Equal tokens stay equal\n- [ ] Join tokens in order\n');
    const source = readFileSync(join(sourceDir, 'tokens_test.go.txt'), 'utf8');
    const controls = [
      ['complete', 0, [['met', 2], ['met', 2]]],
      ['missing', 1, [['met', 2], ['untested', 0]]],
      ['failing', 1, [['met', 2], ['failed', 0]]],
      ['spaced', 1, [['unproven', 1], ['unproven', 1]]],
    ] as const;
    for (const [name, exit, verdicts] of controls) {
      await writeFile(join(root, 'tokens_test.go'), name === 'spaced' ? source.replace('equal_tokens[okproof:', 'equal tokens [okproof:').replace('join_tokens[okproof:', 'join tokens [okproof:') : source);
      await copyFile(join(sourceDir, `recipe-${name}.xml`), join(root, 'junit.xml'));
      const run = (flags: string[]) => spawnSync(process.execPath, [cli, 'gate', '--results', 'junit.xml', '--require-issues', '1', '--json', ...flags], { cwd: root, encoding: 'utf8', env: cleanEnv() });
      const actual = run(['--strict-assertions', '--lint', '--tests', 'tokens_test.go']);
      assert.equal(actual.status, exit, actual.stderr + actual.stdout);
      assert.deepEqual(JSON.parse(actual.stdout).dirs[0].ledgers[0].criteria.map((c: { verdict: string; level: number }) => [c.verdict, c.level]), verdicts);
      if (name === 'complete') {
        const unknown = run(['--strict-assertions']);
        assert.equal(unknown.status, 1, unknown.stderr + unknown.stdout);
        assert.deepEqual(JSON.parse(unknown.stdout).dirs[0].ledgers[0].criteria.map((c: { verdict: string; level: number }) => [c.verdict, c.level]), [['unproven', 1], ['unproven', 1]]);
        const native = parseJUnit(readFileSync(join(root, 'junit.xml'), 'utf8'));
        assert.ok(native.every((o) => o.assertions === undefined));
        const lint = await lintOutcomes(native, { dir: root, tests: 'tokens_test.go' });
        assert.equal(lint.upgraded.length, 2);
        assert.deepEqual(lint.outcomes.filter((o) => o.title.includes('[okproof:')).map((o) => o.assertionsFrom), ['lint', 'lint']);
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
