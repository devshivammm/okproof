import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('manual check distinguishes unmatched histories from an empty history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-manual-orphan-'));
  try {
    const dir = join(root, '.okproof');
    await mkdir(dir);
    const env = cleanEnv({});
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' });
    const check = (...args: string[]) => {
      const r = run('manual', 'check', ...args);
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    assert.match(check(), /^No manual evidence files\./);
    for (const issue of ['8', '9']) {
      await writeFile(join(dir, `${issue}.md`), `## #${issue} Palette\n- [ ] {#color E1} A blue color token is visible\n`);
      const add = run('manual', 'add', '--issue', issue, '--criterion', 'color', '--tester', 'local-demo', '--result', 'pass', '--build', 'a'.repeat(40));
      assert.equal(add.status, 0, add.stderr);
    }
    const orphan = join(dir, 'manual-9.json');
    const original = await readFile(orphan);
    await rename(join(dir, '9.md'), join(root, 'retired-proof.md'));
    const mixed = check();
    assert.match(mixed, /8\.color .*unsigned \(E1\)/);
    assert.match(mixed, /manual-9\.json ignored: no matching readable proof file\./);
    assert.doesNotMatch(mixed, /No manual evidence files\./);
    assert.doesNotMatch(check('--issue', '8'), /manual-9\.json/);
    const selected = check('--issue', '9');
    assert.match(selected, /manual-9\.json ignored: no matching readable proof file\./);
    assert.doesNotMatch(selected, /No manual evidence files\.|8\.color/);
    assert.match(check('--issue', '10'), /^No manual evidence files\./);
    await rename(join(dir, '8.md'), join(root, 'also-retired.md'));
    const both = check();
    assert.match(both, /manual-8\.json ignored: no matching readable proof file\./);
    assert.match(both, /manual-9\.json ignored: no matching readable proof file\./);
    assert.doesNotMatch(both, /No manual evidence files\./);
    await writeFile(join(dir, '9.md'), 'not a readable proof\n');
    assert.match(check('--issue', '9'), /manual-9\.json ignored: no matching readable proof file\./);
    assert.deepEqual(await readFile(orphan), original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
