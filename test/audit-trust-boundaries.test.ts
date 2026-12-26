import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { MAX_PROOF_BYTES } from '../src/proof.js';
import { scrubEnv } from '../src/scrub-env.js';
import { expandResults } from '../src/results-merge.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const proof = '## #9 Palette\n- [ ] {#blue} Palette includes blue\n';
const report = '<testsuite><testcase name="palette includes blue [okproof:9.blue]" assertions="1"/></testsuite>';

const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: cleanEnv(), timeout: 15_000 });
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, r.stderr);
};
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'okproof-trust-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.okproof'));
  return root;
}

test('check accepts ordinary proof files and refuses oversized discovered proofs', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, '.okproof', '9.md'), proof);
  const positive = run(cwd, 'check', '--json');
  assert.equal(positive.status, 0, positive.stderr);
  assert.equal(JSON.parse(positive.stdout).ok, true);
  await writeFile(join(cwd, '.okproof', '9.md'), proof + 'x'.repeat(MAX_PROOF_BYTES));
  const oversized = run(cwd, 'check');
  assert.equal(oversized.status, 2, oversized.stdout + oversized.stderr);
  assert.match(oversized.stderr, /larger than/);
});
test('check never reads a discovered symlinked proof', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'neutral.md'), proof);
  try { await symlink(join(cwd, 'neutral.md'), join(cwd, '.okproof', '9.md')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('account cannot create symlinks'); throw e; }
  const r = run(cwd, 'check');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /symlink/);
  assert.doesNotMatch(r.stdout, /Palette includes blue/);
});
test('scrubEnv drops additional credential aliases and userinfo URLs without removing ordinary settings', () => {
  const r = scrubEnv({ PATH: '/bin', DATABASE_URL: 'postgres://user:fake@db.invalid/test',
    SIGNING_KEY: 'synthetic', gh_pat: 'synthetic', SENTRY_DSN: 'synthetic', MY_PASS: 'synthetic',
    SERVICE_URL: 'https://api.invalid/', APP_MODE: 'test', SIMPLE_URL: 'placeholder' });
  assert.deepEqual(r, { PATH: '/bin', SERVICE_URL: 'https://api.invalid/', APP_MODE: 'test', SIMPLE_URL: 'placeholder' });
});
test('gate warns about git-tracked result inputs, but ordinary generated files do not change verdicts', async t => {
  const cwd = await fixture(t);
  git(cwd, 'init', '-q');
  await writeFile(join(cwd, '.okproof', '9.md'), proof);
  await mkdir(join(cwd, 'results'));
  await writeFile(join(cwd, 'results', 'a[1].xml'), report);
  const receipt = () => {
    const r = run(cwd, 'gate', '--results', 'results/*.xml', '--strict-assertions', '--json');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout) as { warnings: string[]; ok: boolean };
  };
  assert.equal(receipt().warnings.length, 0);
  git(cwd, 'add', '--', 'results/a[1].xml');
  const tracked = receipt();
  assert.equal(tracked.ok, true);
  assert.equal(tracked.warnings.filter(w => /git-tracked test results/.test(w)).length, 1);
  assert.ok(tracked.warnings.some(w => w.includes('results/a[1].xml')));
  const text = run(cwd, 'gate', '--results', 'results/*.xml', '--strict-assertions');
  assert.equal(text.status, 0);
  assert.match(text.stderr, /git-tracked test results/);
});
test('result glob does not discover an ordinary leaf symlink', async t => {
  const cwd = await fixture(t);
  await mkdir(join(cwd, 'results'));
  await writeFile(join(cwd, 'outside.xml'), report);
  await writeFile(join(cwd, 'results', 'real.xml'), report);
  try { await symlink(join(cwd, 'outside.xml'), join(cwd, 'results', 'link.xml')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('account cannot create symlinks'); throw e; }
  assert.deepEqual(await expandResults(['results/*.xml'], cwd), [join(cwd, 'results', 'real.xml')]);
});
test('tracked-result advisory ignores indexed directory descendants that are not the selected file', async t => {
  const cwd = await fixture(t);
  git(cwd, 'init', '-q');
  await writeFile(join(cwd, '.okproof', '9.md'), proof);
  await mkdir(join(cwd, 'results', 'report.xml'), { recursive: true });
  await writeFile(join(cwd, 'results', 'report.xml', 'old.txt'), 'neutral control');
  git(cwd, 'add', '--', 'results/report.xml/old.txt');
  await rm(join(cwd, 'results', 'report.xml'), { recursive: true });
  await writeFile(join(cwd, 'results', 'report.xml'), report);
  const r = run(cwd, 'gate', '--results', 'results/*.xml', '--strict-assertions', '--json');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal((JSON.parse(r.stdout) as { warnings: string[] }).warnings.filter(w => /git-tracked test results/.test(w)).length, 0);
});
test('gate notes reported literal criterion tags absent from the configured lint source scan without changing proof policy', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, '.okproof', '9.md'), proof);
  await writeFile(join(cwd, 'report.xml'), report);
  await mkdir(join(cwd, 'tests'));
  const testFile = join(cwd, 'tests', 'palette.test.mjs');
  const testBody = (tag: string) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('palette includes blue ${tag}', () => { assert.ok(['blue'].includes('blue')); });\n`;
  await writeFile(testFile, testBody(''));
  const receipt = (...flags: string[]) => {
    const r = run(cwd, 'gate', '--results', 'report.xml', '--strict-assertions', '--json', ...flags);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout) as { warnings: string[]; ok: boolean };
  };
  assert.equal(receipt().warnings.length, 0, 'no source check when lint not requested');
  const unknown = receipt('--lint', '--strict-relevance');
  assert.equal(unknown.ok, true, 'no stronger evidence policy inferred from source scan');
  assert.equal(unknown.warnings.filter(w => /literal source tags/.test(w)).length, 1);
  assert.ok(unknown.warnings.some(w => w.includes('9.blue')));
  await writeFile(testFile, testBody('[okproof:9.blue]'));
  assert.equal(receipt('--lint', '--strict-relevance').warnings.filter(w => /literal source tags/.test(w)).length, 0);
});

test('tracked-result advisory distinguishes a POSIX literal backslash filename from a directory separator', { skip: process.platform === 'win32' }, async t => {
  const cwd = await fixture(t);
  git(cwd, 'init', '-q');
  await writeFile(join(cwd, '.okproof', '9.md'), proof);
  await mkdir(join(cwd, 'results'));
  await writeFile(join(cwd, 'results', 'report.xml'), report);
  git(cwd, 'add', '--', 'results/report.xml');
  const selected = 'results\\report.xml';
  await writeFile(join(cwd, selected), report);
  const receipt = () => {
    const r = run(cwd, 'gate', '--results', selected, '--strict-assertions', '--json');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return (JSON.parse(r.stdout) as {warnings: string[]}).warnings.filter(w => /git-tracked test results/.test(w));
  };
  assert.deepEqual(receipt(), [], 'directory separator alias is not the selected report');
  git(cwd, 'add', '--', selected);
  assert.equal(receipt().length, 1);
  assert.ok(receipt()[0]!.includes(JSON.stringify(selected)));
});
