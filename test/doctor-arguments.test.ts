import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { cleanEnv } from './helpers/clean-env.js';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('doctor rejects invalid arguments rather than evaluating defaults [okproof:297.1] [okproof:297.3]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-doctor-arguments-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'doctor', '--no-network', ...args], {
    cwd, encoding: 'utf8', env: cleanEnv({ GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_API_URL: '' }),
  });
  for (const [args, wanted] of [
    [['--unknown'], /unknown option/i],
    [['extra'], /positional|unexpected/i],
    [['--json', 'extra'], /positional|unexpected/i],
    [['--dir'], /--dir/],
    [['--dir='], /--dir/],
    [['--repo'], /--repo/],
    [['--check'], /--check/],
    [['--json=true'], /--json/],
    [['--no-network=false'], /--no-network/],
    [['--format', 'junit'], /unknown option/i],
  ] as const) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, wanted);
    assert.equal(result.stdout, '');
  }
});

test('doctor preserves offline text and JSON diagnostics and legitimate values [okproof:297.2]', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-doctor-valid-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'doctor', '--no-network', ...args], {
    cwd, encoding: 'utf8', env: cleanEnv({ GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_API_URL: '' }),
  });
  assert.equal(run('--json').status, 1);
  await mkdir(join(cwd, '.github', 'workflows'), { recursive: true });
  await writeFile(join(cwd, '.github', 'CODEOWNERS'), '/.okproof/ @team\n');
  await writeFile(join(cwd, '.gitignore'), '.okproof/ledger-*\n');
  await writeFile(join(cwd, '.github', 'workflows', 'okproof.yml'), [
    'on:', '  pull_request:', '    types: [opened, synchronize, reopened]', 'jobs:', '  prove:',
    '    steps:', '      - uses: okproof/okproof@v0', '        with:', '          results: junit.xml', '',
  ].join('\n'));
  const json = run('--json', '--dir=.okproof', '--check', 'prove', '--repo', 'example/palette');
  assert.equal(json.status, 0, json.stderr);
  const doc = JSON.parse(json.stdout);
  assert.equal(doc.schemaVersion, 1);
  assert.equal(doc.ok, true);
  assert.equal(doc.checks.find((c: { id: string }) => c.id === 'github')?.status, 'skipped');
  const text = run('--dir', '.okproof', '--check=prove');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /OK|WARN/);
});
