import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolveCriteriaBaseInfo } from '../src/criteria-diff.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: cleanEnv({ OKPROOF_NO_COMMENT: '1' }) });
}
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** An origin where main moved on (a criterion was added) after the pr branch was created, and the pr did not touch the proof files. */
async function originWithMovedBase(): Promise<string> {
  const origin = await mkdtemp(join(tmpdir(), 'okproof-mb-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'config', 'user.email', 't@example.com');
  git(origin, 'config', 'user.name', 't');
  git(origin, 'config', 'commit.gpgsign', 'false');
  await mkdir(join(origin, '.okproof'));
  await writeFile(join(origin, '.okproof', '7.md'), '## #7 Playlist\n- [ ] {#play} play starts the selected track\n');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'base');
  git(origin, 'checkout', '-q', '-b', 'pr');
  await writeFile(join(origin, 'feature.txt'), 'a feature\n');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'pr work, no proof change');
  git(origin, 'checkout', '-q', 'main');
  await writeFile(join(origin, '.okproof', '7.md'), '## #7 Playlist\n- [ ] {#play} play starts the selected track\n- [ ] {#skip} skip advances to the next track\n');
  git(origin, 'commit', '-qam', 'main adds a criterion');
  return origin;
}

async function clone(origin: string, depth: number | undefined): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-mb-clone-'));
  const url = pathToFileURL(origin).href;
  const d = depth === undefined ? [] : ['--depth', String(depth)];
  git(dir, 'init', '-q', '-b', 'pr');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'remote', 'add', 'origin', url);
  git(dir, 'fetch', '-q', '--no-tags', ...d, 'origin', 'pr');
  git(dir, 'checkout', '-q', 'FETCH_HEAD');
  git(dir, 'fetch', '-q', '--no-tags', ...d, 'origin', 'main:refs/remotes/origin/main');
  return dir;
}

test('full history: a base branch that moved shows no false weakening, compared with the merge base', async () => {
  const dir = await clone(await originWithMovedBase(), undefined);
  const r = run(dir, ['criteria-diff', '--base', 'origin/main', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.comparedAgainst, 'merge-base');
  assert.equal(j.note, undefined);
  assert.deepEqual(j.changes, []);
  assert.doesNotMatch(r.stderr, /no merge base/);
});

test('shallow clone: the comparison falls back to the tip, says so on stderr and in the JSON, and does not fail the gate by itself', async () => {
  const dir = await clone(await originWithMovedBase(), 1);
  assert.equal(resolveCriteriaBaseInfo(dir, 'origin/main').comparedAgainst, 'tip');
  const r = run(dir, ['criteria-diff', '--base', 'origin/main', '--json']);
  const j = JSON.parse(r.stdout);
  assert.equal(j.comparedAgainst, 'tip');
  assert.match(j.note, /no merge base in this clone: comparing with the tip of origin\/main, which may include changes made on that branch; fetch more history \(fetch-depth: 0\)/);
  assert.match(r.stderr, /no merge base in this clone: comparing with the tip of origin\/main/);
  // Text mode prints the line too, once.
  const t = run(dir, ['criteria-diff', '--base', 'origin/main', '--allow-criteria-change']);
  assert.equal(t.status, 0, t.stdout + t.stderr);
  assert.equal(t.stderr.split('no merge base in this clone').length - 1, 1);
});

test('deepening the shallow clone restores the exact comparison', async () => {
  const dir = await clone(await originWithMovedBase(), 1);
  git(dir, 'fetch', '-q', '--no-tags', '--unshallow', 'origin', 'pr', 'main:refs/remotes/origin/main');
  const r = run(dir, ['criteria-diff', '--base', 'origin/main', '--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).comparedAgainst, 'merge-base');
});

test('tamper-check prints the same note in a shallow clone and none with full history', async () => {
  const origin = await originWithMovedBase();
  const shallow = run(await clone(origin, 1), ['tamper-check', '--base', 'origin/main']);
  assert.match(shallow.stderr, /no merge base in this clone/);
  const full = run(await clone(origin, undefined), ['tamper-check', '--base', 'origin/main']);
  assert.doesNotMatch(full.stderr, /no merge base/);
});

test('review shows the tip fallback in JSON and Markdown instead of silently presenting base-only changes', async (t) => {
  const origin = await originWithMovedBase();
  t.after(() => rm(origin, { recursive: true, force: true }));
  const dir = await clone(origin, 1);
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'playlist.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
test('play starts the selected track [okproof:7.play]', () => {
  const playlist = ['blue', 'red'];
  assert.equal(playlist[0], 'blue');
});
`);
  const runner = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'playlist.test.mjs'], { cwd: dir, encoding: 'utf8', env: cleanEnv({ NODE_TEST_CONTEXT: undefined }) });
  assert.equal(runner.status, 0, runner.stderr);
  assert.match(runner.stdout, /\[okproof:7\.play\]/, 'native report contains the actual criterion tag');
  await writeFile(join(dir, 'junit.xml'), runner.stdout);
  const gateArgs = ['gate', '--results', 'junit.xml', '--base', 'origin/main', '--json'];
  const shallowGate = run(dir, gateArgs);
  assert.equal(shallowGate.status, 1, shallowGate.stdout + shallowGate.stderr);
  const shallowReceipt = JSON.parse(shallowGate.stdout);
  assert.match(shallowReceipt.problems.join('\n'), /7\.skip REMOVED/);
  assert.equal(shallowReceipt.dirs[0].ledgers[0].criteria.find((c: { id: string }) => c.id === '7.play').verdict, 'met');
  assert.equal(shallowReceipt.warnings.filter((w: string) => /no merge base in this clone/.test(w)).length, 1);
  assert.equal(shallowGate.stderr.split('no merge base in this clone').length - 1, 1);
  const args = ['review', '--results', 'junit.xml', '--base', 'origin/main'];
  const fallback = run(dir, [...args, '--json']);
  assert.equal(fallback.status, 0, fallback.stderr);
  const data = JSON.parse(fallback.stdout);
  assert.equal(data.base, git(dir, 'rev-parse', 'origin/main').trim());
  assert.ok(data.removed.some((c: { id: string }) => c.id === '7.skip'), 'tip fallback includes a base-only criterion');
  assert.equal(data.warnings.filter((w: string) => /no merge base in this clone/.test(w)).length, 1);
  const md = run(dir, args);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /no merge base in this clone: comparing with the tip of origin\/main/);
  assert.match(md.stdout, /fetch-depth: 0/);
  // Even an empty review explains why its comparison was not exact.
  await mkdir(join(dir, 'empty'));
  assert.match(run(dir, [...args, '--dir', 'empty']).stdout, /no merge base in this clone/);
  git(dir, 'fetch', '-q', '--no-tags', '--unshallow', 'origin', 'pr', 'main:refs/remotes/origin/main');
  const fullGate = run(dir, gateArgs);
  assert.equal(fullGate.status, 0, fullGate.stdout + fullGate.stderr);
  assert.equal(JSON.parse(fullGate.stdout).ok, true);
  assert.ok(JSON.parse(fullGate.stdout).warnings.every((w: string) => !/no merge base in this clone/.test(w)));
  assert.doesNotMatch(fullGate.stderr, /no merge base/);
  const exact = run(dir, [...args, '--json']);
  assert.equal(exact.status, 0, exact.stderr);
  const full = JSON.parse(exact.stdout);
  assert.equal(full.base, git(dir, 'merge-base', 'origin/main', 'HEAD').trim());
  assert.deepEqual(full.removed, []);
  assert.ok(full.warnings.every((w: string) => !/no merge base/.test(w)));
  assert.doesNotMatch(run(dir, args).stdout, /no merge base/);
});
