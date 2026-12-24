import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('doctor recognizes the explicit gate base option and preserves history diagnostics', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-doctor-base-'));
  try {
    await mkdir(join(cwd, '.github', 'workflows'), { recursive: true });
    await writeFile(join(cwd, '.github', 'CODEOWNERS'), '/.okproof/ @team\n');
    await writeFile(join(cwd, '.gitignore'), '.okproof/ledger-*\n');
    const diagnose = async (options: string, depth: number) => {
      await writeFile(join(cwd, '.github', 'workflows', 'proof.yml'), [
        'name: proof', 'on: pull_request', 'jobs:', '  prove:', '    runs-on: ubuntu-latest', '    steps:',
        '      - uses: actions/checkout@v4', '        with:', '          fetch-depth: ' + depth,
        '      - run: npx okproof gate --results junit.xml' + options, '',
      ].join('\n'));
      const r = spawnSync(process.execPath, [cli, 'doctor', '--no-network', '--json'], {
        cwd, encoding: 'utf8', env: cleanEnv({ OKPROOF_CHROME: undefined }), timeout: 30_000,
      });
      assert.ifError(r.error);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return JSON.parse(r.stdout).checks as Array<{ id: string; status: string; message: string }>;
    };
    for (const option of [' --base origin/main', ' --base=origin/main']) {
      const checks = await diagnose(option, 0);
      assert.equal(checks.some(c => c.id === 'base'), false, JSON.stringify(checks));
      assert.equal(checks.some(c => c.id === 'shallow-guards'), false);
    }
    const missing = await diagnose('', 0);
    assert.equal(missing.filter(c => c.id === 'base').length, 1);
    assert.match(missing.find(c => c.id === 'base')!.message, /runs without --base/);
    const similar = await diagnose(' --base-ref origin/main', 0);
    assert.equal(similar.filter(c => c.id === 'base').length, 1, 'a different flag must not look like --base');
    const shallow = await diagnose(' --base origin/main', 1);
    assert.equal(shallow.some(c => c.id === 'base'), false);
    assert.equal(shallow.filter(c => c.id === 'shallow-guards').length, 1);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
