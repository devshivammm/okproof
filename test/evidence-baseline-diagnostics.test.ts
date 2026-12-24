import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProof } from '../src/proof.js';
import { criteriaHash } from '../src/verify/ledger.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() });
const proof = '## #77 Palette\n- [ ] Selecting Blue displays the selected color\n';
const report = { results: { tool: { name: 'okproof-playwright' }, summary: { tests: 1 }, tests: [
  { name: 'selecting Blue displays the selected color [okproof:77.1]', status: 'passed', extra: { assertions: 1 } },
] } };

async function fixture(root: string, text = proof): Promise<void> {
  await mkdir(join(root, '.okproof'));
  await writeFile(join(root, '.okproof', '77.md'), text);
  await writeFile(join(root, 'result.json'), JSON.stringify(report));
}

test('explain reports an unconfirmed proof baseline without claiming a difference outside Git', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await fixture(root);
  assert.notEqual(git(root, 'rev-parse', '--is-inside-work-tree').status, 0);
  const explain = run(root, 'explain', '77.1', '--results', 'result.json', '--json');
  assert.equal(explain.status, 0, explain.stderr);
  const data = JSON.parse(explain.stdout);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.command, 'explain');
  assert.equal(data.verdict, 'met');
  assert.equal(data.level, 2);
  assert.equal(data.required, 2);
  assert.match(data.gaps[1], /has not been confirmed unchanged from the base branch/);
  assert.match(data.gaps[1], /if the folder differs/);
  assert.doesNotMatch(data.gaps[1], /the \.okproof\/ folder differs from the base branch/);
  const text = run(root, 'explain', '77.1', '--results', 'result.json');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /has not been confirmed unchanged from the base branch/);
  const gate = run(root, 'gate', '--results', 'result.json', '--strict-assertions', '--require-issues', '77');
  assert.equal(gate.status, 0, gate.stderr);
  assert.match(gate.stdout, /1\/1 criteria met/);
  assert.match(gate.stdout + gate.stderr, /not compared with a base branch/);
});

test('E4 still requires affirmative base confirmation after a real Git folder match or mismatch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const strictProof = proof.replace('- [ ] ', '- [ ] {E4} ');
  await fixture(root, strictProof);
  // Use a qualifying, bound differential result to reach E3. This isolates the existing E4 rule.
  await writeFile(join(root, '.okproof', 'diff-77.json'), JSON.stringify({ criteriaHash: criteriaHash(parseProof(strictProof)), results: [{ criterionId: '77.1', verdict: 'proven-by-change' }] }));
  assert.equal(git(root, 'init', '-q').status, 0);
  assert.equal(git(root, 'add', '.okproof').status, 0);
  const commit = git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Toy proof baseline');
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(git(root, 'diff', '--quiet', 'HEAD', '--', '.okproof').status, 0);
  const noConfirmation = run(root, 'gate', '--results', 'result.json', '--strict-assertions', '--base', 'HEAD');
  assert.equal(noConfirmation.status, 1, noConfirmation.stderr);
  assert.match(noConfirmation.stderr, /has E3 evidence but requires E4: the \.okproof\/ folder has not been confirmed unchanged from the base branch/);
  const match = run(root, 'gate', '--results', 'result.json', '--strict-assertions', '--base', 'HEAD', '--proof-matches-base');
  assert.equal(match.status, 0, match.stderr);
  // Change an ignored comment only: criteriaHash and E3 evidence stay the same, but the folder differs.
  await writeFile(join(root, '.okproof', '77.md'), strictProof + '\n<!-- illustrative note -->\n');
  assert.equal(git(root, 'diff', '--quiet', 'HEAD', '--', '.okproof').status, 1);
  const mismatch = run(root, 'gate', '--results', 'result.json', '--strict-assertions', '--base', 'HEAD');
  assert.equal(mismatch.status, 1, mismatch.stderr);
  assert.match(mismatch.stderr, /has E3 evidence but requires E4.*if the folder differs/);
});
