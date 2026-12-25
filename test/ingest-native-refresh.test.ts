import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJUnit } from '../src/junit.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
type Criterion = { id: string; verdict: string; level: number; required: number; tests: number };
const row = (c: Criterion) => [c.id, c.verdict, c.level, c.required, c.tests];

test('reingest replaces current saved evidence at the same native results path on failure, omission and recovery', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-native-ingest-refresh-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  const proofPath = join(cwd, '.okproof', '77.md');
  const proof = '## #77 Neutral palette\n- [ ] {#color} Trim color token to blue\n- [ ] {#shape} Select round shape\n- [ ] {#width} Measure token width\n';
  await writeFile(proofPath, proof);
  const reportPath = join(cwd, 'results.xml');
  const jsonPath = join(cwd, '.okproof', 'ledger-77.json');
  const markdownPath = join(cwd, '.okproof', 'ledger-77.md');
  const current = join(cwd, 'palette.test.mjs');
  const redundant = join(cwd, 'additional.test.mjs');
  const imports = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
  const blue = "test('trim color [okproof:77.color]', () => assert.equal(' blue '.trim(), 'blue'));\n";
  const width = "test('measure width [okproof:77.width]', () => assert.equal('blue'.length, 4));\n";
  await writeFile(redundant, imports +
    "test('extra trim [okproof:77.color]', () => assert.equal(' blue '.trim(), 'blue'));\n");
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  for (const state of ['complete', 'failure', 'omitted', 'recovered'] as const) {
    const failed = state === 'failure';
    const omitted = state === 'omitted';
    const full = state === 'complete' || state === 'recovered';
    const shape = "test('select round shape [okproof:77.shape]', () => assert.equal(" +
      (failed ? "'square'" : "'round'") + ", 'round'));\n";
    await writeFile(current, imports + blue + shape + (omitted ? '' : width));
    const native = run('--test', '--test-reporter=junit', 'palette.test.mjs', ...(full ? ['additional.test.mjs'] : []));
    assert.equal(native.status, failed ? 1 : 0, state + ': ' + native.stdout + native.stderr);
    const outcomes = parseJUnit(native.stdout).map(o => [o.title, o.status]);
    assert.deepEqual(outcomes.sort(), [
      ['trim color [okproof:77.color]', 'passed'],
      ['select round shape [okproof:77.shape]', failed ? 'failed' : 'passed'],
      ...(omitted ? [] : [['measure width [okproof:77.width]', 'passed']]),
      ...(full ? [['extra trim [okproof:77.color]', 'passed']] : []),
    ].sort(), state + ': native runner cases and statuses');
    // Each normal run supplies a newly produced report at the same path.
    await writeFile(reportPath, native.stdout);
    const expected = [
      ['77.color', 'met', 2, 2, full ? 2 : 1],
      ['77.shape', failed ? 'failed' : 'met', failed ? 0 : 2, 2, 1],
      ['77.width', omitted ? 'untested' : 'met', omitted ? 0 : 2, 2, omitted ? 0 : 1],
    ];
    const ingest = run(cli, 'ingest', 'results.xml');
    assert.equal(ingest.status, 0, state + ': ' + ingest.stderr);
    const saved = JSON.parse(await readFile(jsonPath, 'utf8'));
    assert.equal(saved.proven, full, state);
    assert.deepEqual(saved.entries.map((c: Omit<Criterion, 'tests'> & { tests: unknown[] }) =>
      [c.id, c.verdict, c.level, c.required, c.tests.length]), expected, state + ': saved current rows');
    assert.equal(saved.proof_sha256, digest(proof), state);
    assert.equal(saved.results_sha256, digest(native.stdout), state);
    assert.deepEqual(saved.results, [{ path: 'results.xml', sha256: digest(native.stdout) }], state);

    const markdown = await readFile(markdownPath, 'utf8');
    assert.match(markdown, full ? /\*\*Decision: DONE\.\*\* 3 met/ : failed
      ? /\*\*Decision: NOT DONE\.\*\* 2 met · 1 failed/ : /\*\*Decision: NOT DONE\.\*\* 2 met · 1 untested/,
    state + ': current Markdown decision');
    const gate = run(cli, 'gate', '--results', 'results.xml', '--json');
    assert.equal(gate.status, full ? 0 : 1, state + ': ' + gate.stderr);
    const evaluated = JSON.parse(gate.stdout);
    assert.equal(evaluated.ok, full, state);
    assert.deepEqual(evaluated.dirs[0].ledgers[0].criteria.map(row), expected, state + ': fresh gate rows');
    assert.equal(await readFile(proofPath, 'utf8'), proof, state);
    assert.equal(await readFile(reportPath, 'utf8'), native.stdout, state);
  }
});
