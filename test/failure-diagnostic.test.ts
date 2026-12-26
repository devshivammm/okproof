import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { explainCriterion } from '../src/explain.js';
import { parseJUnit } from '../src/junit.js';
import { parseLedgerText } from '../src/ledger.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const native = fileURLToPath(new URL('../../test/fixtures/acceptance-quality/failure-markers.test.mjs', import.meta.url));
const typed = '<testsuite><testcase name="neutral claim [okproof:41.1]"><failure type="org.opentest4j.AssertionFailedError"/></testcase></testsuite>';

test('failure diagnostics name bounded report fields and never turn a failure into proof [okproof:176.1]', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-failure-diagnostic-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof', '41.md'), '## #41 Test failure diagnostics\n- [ ] Assertion outcome\n- [ ] Unknown exception\n- [ ] Timeout outcome\n- [ ] Hook interruption\n');
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
  const invoke = (path: string, ...args: string[]) =>
    spawnSync(process.execPath, [path, ...args], { cwd, env, encoding: 'utf8', timeout: 10_000 });
  const runner = spawnSync(process.execPath, ['--test', '--test-reporter=junit', native],
    { cwd, env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(runner.status, 1, runner.stdout + runner.stderr);
  writeFileSync(join(cwd, 'native.xml'), runner.stdout);
  writeFileSync(join(cwd, 'typed.xml'), typed);
  const timeout = parseJUnit(runner.stdout).find((row) => row.title.includes('41.3'));
  assert.equal(timeout?.status, 'failed');
  assert.equal(timeout?.failureDiagnostic?.kind, 'timeout');
  const expected = [
    ['native.xml', '41.1', { kind: 'unknown' }],
    ['native.xml', '41.2', { kind: 'unknown' }],
    ['native.xml', '41.3', { kind: 'timeout', source: 'junit.failure.type', marker: 'testTimeoutFailure' }],
    ['typed.xml', '41.1', { kind: 'assertion', source: 'junit.failure.type', marker: 'org.opentest4j.AssertionFailedError' }],
  ] as const;
  for (const [report, criterion, diagnostic] of expected) {
    const explain = invoke(cli, 'explain', criterion, '--results', report, '--json');
    assert.equal(explain.status, 0, explain.stderr);
    const packet = JSON.parse(explain.stdout);
    assert.equal(packet.verdict, 'failed');
    assert.equal(packet.level, 0);
    assert.deepEqual(packet.tests[0].failureDiagnostic, diagnostic);
    const gate = invoke(cli, 'gate', '--results', report, '--json');
    assert.equal(gate.status, 1, gate.stderr);
    assert.equal(JSON.parse(gate.stdout).ok, false);
  }
  const negotiated = await explainCriterion({ id: '41.3', dirs: [join(cwd, '.okproof')],
    results: ['native.xml'], includeStructured: true }, { cwd });
  assert.equal(negotiated.ok, true);
  if (negotiated.ok) {
    assert.match(negotiated.lines.join('\n'), /reported timeout marker/);
    assert.ok(negotiated.structured?.tests.length);
    assert.equal(Object.hasOwn(negotiated.structured!.tests[0]!, 'failureDiagnostic'), false);
  }
  const git = spawnSync('git', ['init', '--quiet'], { cwd, env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(git.status, 0, git.stderr);
  const review = invoke(cli, 'review', '--results', 'typed.xml', '--json');
  assert.equal(review.status, 0, review.stderr);
  const reviewed = JSON.parse(review.stdout).rows.find((row: { id: string }) => row.id === '41.1');
  assert.equal(reviewed.verdict, 'failed');
  assert.equal(reviewed.tests[0].failureDiagnostic.kind, 'assertion');
  const ingest = invoke(cli, 'ingest', 'native.xml');
  assert.equal(ingest.status, 0, ingest.stderr);
  const persisted = readFileSync(join(cwd, '.okproof', 'ledger-41.json'), 'utf8');
  assert.equal(parseLedgerText(persisted).ok, true);
  for (const marker of [['testTimeoutFailure'], ['testTimeoutFailure', 'hookFailed'], null, {}, 42]) {
    const modified = JSON.parse(persisted);
    const diag = modified.entries.find((entry: { id: string }) => entry.id === '41.3').tests[0].failureDiagnostic;
    assert.equal(diag.marker, 'testTimeoutFailure');
    diag.marker = marker;
    const found = parseLedgerText(JSON.stringify(modified));
    assert.equal(found.ok, false, JSON.stringify(marker));
    if (!found.ok) assert.match(found.problems.join('\n'), /failureDiagnostic is not a supported failure marker/);
  }
  const conflicting = typed.replace('</testcase>', '<failure type="testTimeoutFailure"/></testcase>');
  assert.equal(parseJUnit(conflicting)[0]?.failureDiagnostic, undefined);
});
