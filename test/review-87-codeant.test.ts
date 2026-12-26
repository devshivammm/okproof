import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mappedClaimLines, mappedClaimProblems, mappedClaimsGained } from '../src/retagged.js';

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

test('a mapping title with a line break or control character never reaches printed notes or problems', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-map-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  await mkdir(join(root, '.okproof'));
  await writeFile(join(root, '.okproof', '1.md'), '## #1 One\n- [ ] {#a} one works\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  const base = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  await writeFile(join(root, '.okproof', 'mapping.json'), JSON.stringify({ '1.a': ['real title\n::error::forged\u001b[2Jline'] }));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'map');
  const found = mappedClaimsGained(root, base, '.okproof');
  assert.equal(found.length, 1);
  for (const line of [...mappedClaimLines(found), ...mappedClaimProblems(found)]) {
    assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/, 'no control character or line break');
    assert.match(line, /real title ::error::forged \[2Jline/);
  }
});

test('a stable native mapping is still a new unproved claim for the retagging guard', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-map-native-'));
  const { rm } = await import('node:fs/promises');
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, 'init', '-q', '-b', 'main');
  const commit = (...args: string[]) => git(root, '-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-q', '--no-gpg-sign', ...args);
  commit('--allow-empty', '-m', 'base');
  const base = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  await mkdir(join(root, '.okproof'));
  const selector = { runnerIdentity: { kind: 'allure-history', digest: 'a'.repeat(64) } };
  await writeFile(join(root, '.okproof', 'mapping.json'), JSON.stringify({ '1.a': [selector] }));
  git(root, 'add', '-A');
  commit('-m', 'mapping');
  const found = mappedClaimsGained(root, base, '.okproof');
  assert.deepEqual(found, [{ file: '.okproof/mapping.json', id: '1.a', test: 'an Allure history identity' }]);
  assert.match(mappedClaimProblems(found).join('\n'), /requires/);
  assert.deepEqual(mappedClaimsGained(root, 'HEAD', '.okproof'), []);
});

test('an incomplete-run warning reaches stderr when the caller gives no reporter', async () => {
  const { ledgersFromResults } = await import('../src/trust.js');
  const dir = await mkdtemp(join(tmpdir(), 'okproof-incomplete-'));
  await writeFile(join(dir, '1.md'), '## #1 One\n- [ ] {#a} one works\n');
  // The summary says 3 tests, but only 1 testcase follows: the run looks incomplete.
  await writeFile(join(dir, 'r.xml'), '<testsuite tests="3"><testcase name="one works [okproof:1.a]" assertions="1"/></testsuite>');
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await ledgersFromResults(dir, join(dir, 'r.xml'));
  } finally {
    process.stderr.write = original;
  }
  assert.ok(written.some((w) => /incomplete|fewer|missing/i.test(w)), written.join(''));
});
