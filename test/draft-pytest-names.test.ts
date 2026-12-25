import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { draftCriteriaBody, testStubs } from '../src/draft.js';
import { parseJUnit } from '../src/junit.js';
import { claimedCriteria, parseProof } from '../src/proof.js';

const body = '## Acceptance criteria\n- {#sum} Compute A+B\n- {#difference} Compute A-B\n- {#product} Compute A*B\n';
const pairs = [
  ['72.sum', 'test_compute_a_b'],
  ['72.difference', 'test_compute_a_b_2'],
  ['72.product', 'test_compute_a_b_3'],
];
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('pytest draft generates a distinct function and matching marker for each colliding name', () => {
  const criteria = parseProof('## #72 Arithmetic\n' + draftCriteriaBody(body)).criteria;
  const source = testStubs('pytest', criteria);
  assert.deepEqual(criteria.map(c => c.id), pairs.map(p => p[0]));
  const functions = [...source.matchAll(/^def (test_\w+)\(\):$/gm)].map(m => m[1]);
  assert.deepEqual(functions, pairs.map(p => p[1]));
  const markers = [...source.matchAll(/^@pytest\.mark\.okproof\("(72\.\w+)"\)\ndef (test_\w+)\(\):$/gm)]
    .map(m => [m[1], m[2]]);
  assert.deepEqual(markers, pairs);
  assert.equal(source.match(/^    pytest\.fail\(/gm)?.length, pairs.length);
});

// As in the other pytest integration tests, exercise the native runner when it is installed.
const pytestAvailable = spawnSync('python', ['-m', 'pytest', '--version'], { encoding: 'utf8' }).status === 0;
test('pytest draft native reports preserve each colliding criterion through stub failure and replacement', {
  skip: pytestAvailable ? false : 'pytest is not installed',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-pytest-draft-names-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'issue.md'), body);
  const env = cleanEnv({
    OKPROOF_NO_COMMENT: '1',
    PYTHONPATH: fileURLToPath(new URL('../../integrations/pytest', import.meta.url)),
    PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1',
    PYTEST_ADDOPTS: undefined,
    PYTHONDONTWRITEBYTECODE: '1',
  });
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const drafted = run(process.execPath, [cli, 'draft', '--issue', '72', '--title', 'Arithmetic',
    '--issue-body', 'issue.md', '--runner', 'pytest']);
  assert.equal(drafted.status, 0, drafted.stderr);
  const proofPath = join(cwd, '.okproof', '72.md');
  const proof = await readFile(proofPath, 'utf8');
  assert.deepEqual(parseProof(proof).criteria.map(c => c.id), pairs.map(p => p[0]));
  const testsPath = join(cwd, 'tests', 'test_okproof_72.py');
  const generated = await readFile(testsPath, 'utf8');
  assert.deepEqual([...generated.matchAll(/^def (test_\w+)\(\):$/gm)].map(m => m[1]), pairs.map(p => p[1]));

  for (const implemented of [false, true]) {
    if (implemented) {
      await writeFile(testsPath, `import pytest

@pytest.mark.okproof("72.sum")
def test_compute_a_b():
    assert 7 + 3 == 10

@pytest.mark.okproof("72.difference")
def test_compute_a_b_2():
    assert 7 - 3 == 4

@pytest.mark.okproof("72.product")
def test_compute_a_b_3():
    assert 7 * 3 == 21
`);
    }
    const report = implemented ? 'implemented.xml' : 'stubs.xml';
    const native = run('python', ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-p', 'okproof_pytest',
      '--strict-markers', '-o', 'junit_family=xunit1', '--junitxml=' + report, 'tests']);
    assert.equal(native.status, implemented ? 0 : 1, native.stdout + native.stderr);
    const xml = await readFile(join(cwd, report), 'utf8');
    const outcomes = parseJUnit(xml);
    assert.deepEqual(outcomes.map(o => [claimedCriteria(o.title), o.status, o.assertions]),
      pairs.map(([id]) => [[id], implemented ? 'passed' : 'failed', undefined]));
    const gated = run(process.execPath, [cli, 'gate', '--results', report, '--json']);
    assert.equal(gated.status, implemented ? 0 : 1, gated.stderr);
    const gate = JSON.parse(gated.stdout);
    assert.equal(gate.ok, implemented);
    assert.deepEqual(gate.dirs[0].ledgers[0].criteria.map((c: { id: string; verdict: string; level: number; tests: number }) =>
      [c.id, c.verdict, c.level, c.tests]),
      pairs.map(([id]) => [id, implemented ? 'met' : 'failed', implemented ? 2 : 0, 1]));
    assert.equal(await readFile(join(cwd, report), 'utf8'), xml);
  }
  assert.equal(await readFile(proofPath, 'utf8'), proof);
});
