import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('criteria-diff compares only direct proof children when the selected directory is the repository root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-root-scope-'));
  try {
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: cleanEnv() });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    };
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env: cleanEnv() });
    const compare = (expected: number, ...args: string[]) => {
      const r = run('criteria-diff', '--base', 'HEAD', '--json', ...args);
      assert.equal(r.status, expected, r.stdout + r.stderr);
      return JSON.parse(r.stdout).changes;
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Neutral test');
    git('config', 'user.email', 'neutral@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    await mkdir(join(root, '.okproof'));
    await mkdir(join(root, 'test'));
    await writeFile(join(root, '81.md'), '## #81 Root tokens\n- [ ] {#blue} Uppercase blue token.\n');
    await writeFile(join(root, '.okproof', '82.md'), '## #82 Nested tokens\n- [ ] {#red} Lowercase red token.\n');
    await writeFile(join(root, 'test', 'token.test.mjs'), "import {test} from 'node:test';import assert from 'node:assert/strict';\ntest('Uppercase blue token [okproof:81.blue]',()=>assert.equal('blue'.toUpperCase(),'BLUE'));\n");
    git('add', '.');
    git('commit', '-qm', 'base');
    assert.deepEqual(compare(0, '.'), []);
    assert.deepEqual(compare(0, '--dir', '.'), []);
    assert.deepEqual(compare(0), []);
    const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'test/token.test.mjs'], { cwd: root, encoding: 'utf8', env: cleanEnv({ NODE_TEST_CONTEXT: undefined }) });
    assert.equal(native.status, 0, native.stdout + native.stderr);
    await writeFile(join(root, 'junit.xml'), native.stdout);
    const gate = run('gate', '--dir', '.', '--base', 'HEAD', '--results', 'junit.xml', '--strict-assertions', '--lint', '--tests', 'test/*.test.mjs', '--json');
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
    assert.deepEqual(JSON.parse(gate.stdout).dirs[0].ledgers[0].criteria.map((c: { id: string; verdict: string }) => [c.id, c.verdict]), [['81.blue', 'met']]);
    await writeFile(join(root, '81.md'), '## #81 Root tokens\n- [ ] {#blue} Inspect blue token.\n');
    await writeFile(join(root, '.okproof', '82.md'), '## #82 Nested tokens\n- [ ] {#red} Inspect red token.\n');
    assert.deepEqual(compare(1, '.').map((c: { issue: string; kind: string }) => [c.issue, c.kind]), [['81', 'edited']]);
    assert.deepEqual(compare(1, '.okproof').map((c: { issue: string; kind: string }) => [c.issue, c.kind]), [['82', 'edited']]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
