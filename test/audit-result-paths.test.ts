import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandResults, loadResults } from '../src/results-merge.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const report = '<testsuite><testcase name="neutral" assertions="1"/></testsuite>';
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const d = await mkdtemp(join(tmpdir(), 'okproof-result-paths-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  const root = join(d, 'root');
  const outside = join(d, 'outside');
  await mkdir(root);
  await mkdir(outside);
  return { root, outside };
}
test('automatic results discovery refuses a symlinked directory prefix within the working directory', async t => {
  const { root, outside } = await fixture(t);
  await mkdir(join(outside, 'nested'));
  await writeFile(join(outside, 'a.xml'), report);
  await writeFile(join(outside, 'nested', 'b.xml'), report);
  await writeFile(join(outside, 'one-result.json'), '{}');
  try { await symlink(outside, join(root, 'linked'), 'dir'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('account cannot create symlinks'); throw e; }
  for (const spec of ['linked/*.xml', 'linked/nested/*.xml', 'linked']) {
    await assert.rejects(expandResults([spec], root), /symlink/i, spec);
  }
  // An explicitly selected report file can still be a link. No claim of provenance is inferred.
  assert.equal((await loadResults(['linked/a.xml'], { cwd: root })).outcomes.length, 1);
});

test('result files that are not regular files fail with an ordinary diagnostic rather than blocking', { skip: process.platform === 'win32' }, async t => {
  const { root } = await fixture(t);
  const fifo = join(root, 'report.xml');
  const make = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  if (make.error && (make.error as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('mkfifo unavailable');
  assert.equal(make.status, 0, make.stderr);
  const result = spawnSync(process.execPath, [cli, 'gate', '--results', fifo], {
    cwd: root, encoding: 'utf8', env: cleanEnv(), timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /not a regular file/);
});

test('Allure directory preflight refuses to enumerate a symlinked folder and supports ordinary or explicitly external directories', async t => {
  const { root, outside } = await fixture(t);
  const ordinary = join(root, 'allure');
  await mkdir(ordinary);
  await writeFile(join(ordinary, 'one-result.json'), '{}');
  await writeFile(join(outside, 'two-result.json'), '{}');
  const linked = join(root, 'linked-allure');
  try { await symlink(outside, linked, 'dir'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return t.skip('account cannot create symlinks'); throw e; }
  const calls: string[] = [];
  const original = fsp.readdir;
  // Observe actual directory reads; let the original syscall do the work.
  fsp.readdir = ((...args: unknown[]) => {
    calls.push(String(args[0]));
    return Reflect.apply(original, fsp, args);
  }) as typeof original;
  syncBuiltinESMExports();
  try {
    await assert.rejects(expandResults([linked], root), /symlink/i);
    assert.equal(calls.includes(linked), false, 'reject the path before directory enumeration');
    assert.deepEqual(await expandResults(['allure'], root), [join(ordinary, 'one-result.json')]);
    assert.deepEqual(await expandResults([outside], root), [join(outside, 'two-result.json')]);
  } finally {
    fsp.readdir = original;
    syncBuiltinESMExports();
  }
});
