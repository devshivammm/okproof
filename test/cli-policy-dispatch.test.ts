import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const positionalProof = '## #1 Palette\n- [ ] Display blue.\n';
const taggedTest = "test('Display blue [okproof:1.1]', () => { expect(palette.color).toBe('blue'); });\n";
const run = (cwd: string, args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [cli, ...args], { cwd, env: cleanEnv(env), encoding: 'utf8', timeout: 30_000 });

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'okproof-policy-dispatch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  assert.equal(git.status, 0, git.stderr);
  await mkdir(join(root, '.okproof'));
  await mkdir(join(root, 'tests'));
  await writeFile(join(root, '.okproof', '1.md'), positionalProof);
  await writeFile(join(root, 'tests', 'selected.test.ts'), taggedTest);
  await writeFile(join(root, 'tests', 'excluded.test.ts'), taggedTest);
  return root;
}

test('check warns for explicitly supplied ineffective evidence flags while preserving JSON and exit status', async t => {
  const root = await fixture(t);
  const baseline = run(root, ['check', '--json']);
  assert.equal(baseline.status, 0, baseline.stderr);
  const explicit = run(root, ['check', '--json', '--strict-assertions', '--strict-relevance', '--max-claims', '3', '--lint=tests', '--tests', 'tests', '--min-level=E2', '--tag-scope', 'suite', '--proof-matches-base', '--allow-quarantined', '--checks', '--expect-commit', 'off', '--expect-url', 'https://example.invalid/', '--baseline', '1', '--format=zzz']);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.deepEqual(JSON.parse(explicit.stdout), JSON.parse(baseline.stdout));
  for (const flag of ['--strict-assertions', '--strict-relevance', '--max-claims', '--lint', '--tests', '--min-level', '--tag-scope', '--proof-matches-base', '--allow-quarantined', '--checks', '--expect-commit', '--expect-url', '--baseline', '--format']) {
    assert.ok(explicit.stderr.split('\n').some(l => l.includes(flag) && l.includes('has no effect')), flag);
  }
  assert.doesNotMatch(explicit.stderr, /https:\/\/example\.invalid/); // flag name only, not caller values
  const inherited = run(root, ['check', '--json'], { OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_LINT: 'auto', OKPROOF_MIN_LEVEL: 'E4', OKPROOF_EXPECT_COMMIT: 'abcdef0123456789' });
  assert.equal(inherited.status, 0);
  assert.deepEqual(JSON.parse(inherited.stdout), JSON.parse(baseline.stdout));
  assert.doesNotMatch(inherited.stderr, /has no effect/);
});

test('gate accepts and applies supported result policy flags without inapplicable-flag warnings', async t => {
  const root = await fixture(t);
  const file = join(root, 'results.xml');
  const results = (n: number) => '<testsuite><testcase name="Display blue [okproof:1.1]" assertions="' + n + '"/></testsuite>';
  await writeFile(file, results(1));
  const args = ['gate', '--results', 'results.xml', '--format', 'junit', '--strict-assertions', '--min-level', 'E2', '--tag-scope', 'test', '--expect-commit', 'off', '--baseline', '1', '--json'];
  const pass = run(root, args);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.equal(JSON.parse(pass.stdout).ok, true);
  assert.doesNotMatch(pass.stderr, /has no effect/);
  await writeFile(file, results(0));
  const fail = run(root, args);
  assert.equal(fail.status, 1, fail.stdout + fail.stderr);
  assert.equal(JSON.parse(fail.stdout).ok, false);
  assert.doesNotMatch(fail.stderr, /has no effect/);
});

test('migrate-ids respects the supplied tests path for dry-run and actual retagging', async t => {
  const root = await fixture(t);
  const dry = run(root, ['migrate-ids', '--tests=tests/selected.test.ts', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /retagged.*selected\.test\.ts/);
  assert.doesNotMatch(dry.stdout, /excluded\.test\.ts/);
  assert.equal(await readFile(join(root, '.okproof', '1.md'), 'utf8'), positionalProof);
  const migrate = run(root, ['migrate-ids', '--tests', 'tests/selected.test.ts']);
  assert.equal(migrate.status, 0, migrate.stderr);
  assert.match(await readFile(join(root, '.okproof', '1.md'), 'utf8'), /\{#display-blue\}/);
  assert.match(await readFile(join(root, 'tests', 'selected.test.ts'), 'utf8'), /\[okproof:1\.display-blue\]/);
  assert.equal(await readFile(join(root, 'tests', 'excluded.test.ts'), 'utf8'), taggedTest);
  assert.doesNotMatch(migrate.stderr, /has no effect/);
});

test('migrate-ids rejects an explicit nonexistent tests path without rewriting any proof or test', async t => {
  const root = await fixture(t);
  const migrate = run(root, ['migrate-ids', '--tests', 'tests/missing.test.ts']);
  assert.equal(migrate.status, 2, migrate.stdout + migrate.stderr);
  assert.match(migrate.stderr, /No such test path/);
  assert.equal(await readFile(join(root, '.okproof', '1.md'), 'utf8'), positionalProof);
  assert.equal(await readFile(join(root, 'tests', 'selected.test.ts'), 'utf8'), taggedTest);
  assert.equal(await readFile(join(root, 'tests', 'excluded.test.ts'), 'utf8'), taggedTest);
});

async function assertUnchanged(root: string) {
  assert.equal(await readFile(join(root, '.okproof', '1.md'), 'utf8'), positionalProof);
  assert.equal(await readFile(join(root, 'tests', 'selected.test.ts'), 'utf8'), taggedTest);
  assert.equal(await readFile(join(root, 'tests', 'excluded.test.ts'), 'utf8'), taggedTest);
}

test('migrate-ids refuses an unmatched explicit glob before any changes', async t => {
  const root = await fixture(t);
  const result = run(root, ['migrate-ids', '--tests', 'tests/unknown*.test.ts']);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /no test files matched/i);
  await assertUnchanged(root);
});

test('migrate-ids confines explicit test mutations to the project root', async t => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), 'okproof-migration-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const target = join(outside, 'external.test.ts');
  await writeFile(target, taggedTest);
  const result = run(root, ['migrate-ids', '--tests', target]);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /outside the project root/);
  await assertUnchanged(root);
  assert.equal(await readFile(target, 'utf8'), taggedTest);
});

test('migrate-ids refuses explicit linked test leaves and directory prefixes before any changes', async t => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), 'okproof-migration-linked-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const target = join(outside, 'linked.test.ts');
  await writeFile(target, taggedTest);
  try {
    await symlink(target, join(root, 'tests', 'linked.test.ts'), 'file');
    await symlink(outside, join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')) return t.skip('symbolic links unavailable');
    throw e;
  }
  for (const path of ['tests/linked.test.ts', 'linked-dir/linked.test.ts', 'linked-dir/*.test.ts']) {
    const result = run(root, ['migrate-ids', '--tests', path]);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /symbolic link/);
    await assertUnchanged(root);
    assert.equal(await readFile(target, 'utf8'), taggedTest);
  }
});

test('migrate-ids preflights every planned proof write before changing any other proof', async t => {
  const root = await fixture(t);
  const target = join(root, 'outside.md');
  const otherProof = '## #2 Palette\n- [ ] Display red.\n';
  await writeFile(target, otherProof);
  try { await symlink(target, join(root, '.okproof', '2.md'), 'file'); }
  catch (e) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')) return t.skip('symbolic links unavailable');
    throw e;
  }
  const result = run(root, ['migrate-ids', '--tests', 'tests/selected.test.ts']);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /symbolic link/);
  await assertUnchanged(root);
  assert.equal(await readFile(target, 'utf8'), otherProof);
});

test('migrate-ids still supports a deliberately selected regular external proof folder with bounded test scope', async t => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), 'okproof-migration-proof-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, '1.md'), positionalProof);
  const result = run(root, ['migrate-ids', outside, '--tests', 'tests/selected.test.ts']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(await readFile(join(outside, '1.md'), 'utf8'), /\{#display-blue\}/);
  assert.match(await readFile(join(root, 'tests', 'selected.test.ts'), 'utf8'), /\[okproof:1\.display-blue\]/);
  assert.equal(await readFile(join(root, '.okproof', '1.md'), 'utf8'), positionalProof);
  assert.equal(await readFile(join(root, 'tests', 'excluded.test.ts'), 'utf8'), taggedTest);
});
