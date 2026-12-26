import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  assert.deepEqual(report.agreement, { matched: 8, total: 8 });
  assert.deepEqual(report.confusion, { expectedAcceptObservedAccept: 3, expectedAcceptObservedReject: 0,
    expectedRejectObservedAccept: 0, expectedRejectObservedReject: 5, otherExit: 0 });
  assert.deepEqual(report.comparisons.map((row: { actual: string }) => row.actual),
    ['potentially-underconstrained', 'potentially-overconstrained', 'distinguishes-controls']);
});
