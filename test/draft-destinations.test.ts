import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
test('draft invalid stub destination leaves no partial files and permits corrected retry [okproof:288.1] [okproof:288.2] [okproof:288.4]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-draft-destination-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'issue.md'), '- [ ] Parse the blue token\n');
  await writeFile(join(cwd, 'blocked'), 'not a directory\n');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'draft', '--issue', '7', '--issue-body', 'issue.md', '--runner', 'node', ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
  const bad = run('--tests-out', 'blocked/palette.test.mjs');
  assert.equal(bad.status, 1); assert.match(bad.stderr, /destination|directory/i);
  assert.equal(existsSync(join(cwd, '.okproof/7.md')), false);
  assert.equal(await readFile(join(cwd, 'blocked'), 'utf8'), 'not a directory\n');
  for (const path of ['.okproof/7.md', '.okproof/7.md/palette.test.mjs']) {
    const collision = run('--tests-out', path);
    assert.equal(collision.status, 1);
    assert.match(collision.stderr, /distinct files/);
    assert.equal(existsSync(join(cwd, '.okproof/7.md')), false);
  }
  const good = run('--tests-out', 'custom/palette.test.mjs');
  assert.equal(good.status, 0, good.stderr);
  assert.match(await readFile(join(cwd, '.okproof/7.md'), 'utf8'), /Parse the blue token/);
  assert.match(await readFile(join(cwd, 'custom/palette.test.mjs'), 'utf8'), /okproof:7\./);
  assert.equal(run('--tests-out', 'custom/palette.test.mjs').status, 1);
});
test('draft rejects tests-out without a runner and preserves proof-only and dry-run modes [okproof:288.3]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-draft-options-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'issue.md'), '- [ ] Parse the blue token\n');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'draft', '--issue', '8', '--issue-body', 'issue.md', ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
  const bad = run('--tests-out', 'unused.test.mjs');
  assert.equal(bad.status, 2); assert.match(bad.stderr, /--tests-out.*--runner/);
  assert.equal(existsSync(join(cwd, '.okproof')), false);
  assert.equal(run('--runner', 'node', '--tests-out', 'custom/palette.test.mjs', '--dry-run').status, 0);
  assert.equal(existsSync(join(cwd, '.okproof')), false);
  assert.equal(existsSync(join(cwd, 'custom')), false);
  assert.equal(run().status, 0);
  assert.equal(existsSync(join(cwd, '.okproof/8.md')), true);
});
