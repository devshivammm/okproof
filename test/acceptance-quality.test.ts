import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';

const benchmark = fileURLToPath(new URL('../../scripts/acceptance-quality.mjs', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('offline acceptance corpus reports every case and checks controlled alternative implementations [okproof:181.1] [okproof:228.1]', { timeout: 60_000 }, () => {
  const result = spawnSync(process.execPath, [benchmark, cli], { env: cleanEnv(), encoding: 'utf8', timeout: 55_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.catalogVersion, 1);
  assert.equal(typeof report.packageVersion, 'string');
  assert.match(report.fixtureRevision, /^[0-9a-f]{64}$/);
  assert.equal(report.runtimeIdentity.scope, 'compiled-runtime-files-v1');
  assert.match(report.runtimeIdentity.sha256, /^[0-9a-f]{64}$/);
  assert.ok(report.runtimeIdentity.files > 1);
  assert.deepEqual(report.agreement, { matched: 8, total: 8 });
  assert.deepEqual(report.confusion, { expectedAcceptObservedAccept: 3, expectedAcceptObservedReject: 0,
    expectedRejectObservedAccept: 0, expectedRejectObservedReject: 5, otherExit: 0 });
  const missing = report.rows.find((row: { id: string }) => row.id === 'missing');
  assert.equal(missing.runner.omitCriterion, true);
  assert.equal(missing.runner.filter, null);
  assert.equal(missing.runner.taggedTestcases, 0);
  assert.equal(missing.runner.unrelatedPassed, true);
  assert.equal(missing.result.verdict, 'untested');
  const retry = report.rows.find((row: { id: string }) => row.id === 'failed-prior-attempt');
  assert.deepEqual([retry.prior.sequence, retry.runner.sequence], [1, 2]);
  assert.deepEqual([retry.prior.runnerExit, retry.runner.runnerExit], [1, 0]);
  assert.deepEqual([retry.prior.failedTaggedTestcases, retry.runner.failedTaggedTestcases], [1, 0]);
  assert.deepEqual(retry.result.command.slice(-4), ['--results', retry.prior.reportFile, '--results', retry.runner.reportFile]);
  assert.deepEqual([retry.result.exit, retry.result.verdict], [1, 'failed']);
  const { runner, result: filtered } = report.controls.nativeFilter;
  assert.equal(runner.omitCriterion, false);
  assert.equal(runner.filter, 'unrelated');
  assert.equal(runner.runnerExit, 0);
  assert.equal(runner.unrelatedPassed, true);
  assert.ok(runner.taggedTestcases === 0 || runner.taggedTestcases === 1);
  assert.equal(runner.skippedTaggedTestcases, runner.taggedTestcases);
  assert.equal(filtered.exit, 1);
  assert.equal(filtered.verdict, runner.taggedTestcases ? 'failed' : 'untested');
  assert.deepEqual(report.comparisons.map((row: { actual: string }) => row.actual),
    ['potentially-underconstrained', 'potentially-overconstrained', 'distinguishes-controls']);
});


test('acceptance benchmark identity binds changed nested runtime bytes with the same entry point', async (t) => {
  const { runtimeTreeIdentity } = await import(new URL('../../scripts/runtime-tree-identity.mjs', import.meta.url).href);
  const dir = mkdtempSync(join(tmpdir(), 'okproof-runtime-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, 'cli.js');
  const nested = join(dir, 'nested');
  mkdirSync(nested);
  writeFileSync(entry, 'import "./nested/gate.js";\n');
  const module = join(nested, 'gate.js');
  writeFileSync(module, 'export const label = "before";\n');
  const before = runtimeTreeIdentity(entry);
  assert.deepEqual(runtimeTreeIdentity(entry), before);
  writeFileSync(module, 'export const label = "after";\n');
  const after = runtimeTreeIdentity(entry);
  assert.equal(before.files, 2);
  assert.equal(after.files, before.files);
  assert.notEqual(after.sha256, before.sha256);
});
