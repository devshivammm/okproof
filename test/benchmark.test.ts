import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/benchmark.mjs', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 120_000 });

test('benchmark reports measured work, input sizes and environment [okproof:133.1] [okproof:133.2] [okproof:133.3]', (t) => {
  const measured = spawnSync(process.execPath, [script, '--profile', 'small', '--samples', '1'], {
    encoding: 'utf8', timeout: 120_000, env: { ...process.env, NODE_OPTIONS: '--trace-warnings' },
  });
  assert.equal(measured.status, 0, measured.stderr);
  assert.doesNotMatch(measured.stdout, /--trace-warnings/, 'raw environment options are not exported');
  const baseline = JSON.parse(measured.stdout);
  assert.equal(baseline.schemaVersion, 1);
  assert.equal(baseline.validationContract, 'semantic-v1');
  assert.equal(baseline.environment.node, process.version);
  assert.equal(baseline.samples, 1);
  assert.match(baseline.build.revision, /^[a-f0-9]{40,64}$/);
  assert.match(baseline.fixtures.small.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(baseline.fixtures.small.counts, { criteria: 12, outcomes: 120, mappingEntries: 120, sourceFiles: 6, sourceTests: 60 });
  assert.deepEqual(Object.keys(baseline.fixtures.small.bytes), ['proof', 'junit', 'ctrf', 'mapping', 'lint']);
  assert.ok(Object.values(baseline.fixtures.small.bytes).every((bytes) => Number.isInteger(bytes) && Number(bytes) > 0));
  assert.deepEqual(baseline.measurements.map((entry: { workload: string }) => entry.workload), ['proof', 'junit', 'ctrf', 'mapping', 'lint']);
  for (const row of baseline.measurements) {
    assert.equal(row.profile, 'small');
    assert.equal(row.sampleMs.length, 1);
    assert.ok(Number.isFinite(row.medianMs) && row.medianMs >= 0);
    assert.ok(Number.isInteger(row.peakRssKiB) && row.peakRssKiB > 0);
  }

  const directory = mkdtempSync(join(tmpdir(), 'okproof-bench-compare-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const basePath = join(directory, 'base.json');
  const candidatePath = join(directory, 'candidate.json');
  writeFileSync(basePath, JSON.stringify(baseline));
  const candidate = structuredClone(baseline);
  const baseRow = baseline.measurements[0];
  const row = candidate.measurements[0];
  row.medianMs = baseRow.medianMs * 2 + 10;
  row.sampleMs = [row.medianMs];
  row.peakRssKiB = baseRow.peakRssKiB * 2 + 32 * 1024;
  writeFileSync(candidatePath, JSON.stringify(candidate));

  const comparison = run('--compare', basePath, candidatePath);
  assert.equal(comparison.status, 0, comparison.stderr);
  const compared = JSON.parse(comparison.stdout);
  assert.deepEqual(compared.regressions.map((r: { workload: string; metric: string }) => [r.workload, r.metric]), [
    ['proof', 'medianMs'], ['proof', 'peakRssKiB'],
  ]);
  const unchanged = run('--compare', basePath, basePath);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.deepEqual(JSON.parse(unchanged.stdout).regressions, []);

  const legacy = structuredClone(baseline);
  delete legacy.validationContract;
  writeFileSync(candidatePath, JSON.stringify(legacy));
  const mixedContract = run('--compare', basePath, candidatePath);
  assert.equal(mixedContract.status, 2, mixedContract.stderr);
  assert.match(mixedContract.stderr, /validation contracts differ/i);
  assert.equal(mixedContract.stdout, '');
  const legacySelf = run('--compare', candidatePath, candidatePath);
  assert.equal(legacySelf.status, 0, legacySelf.stderr);

  const mismatched = structuredClone(candidate);
  mismatched.fixtures.small.sha256 = '0'.repeat(64);
  writeFileSync(candidatePath, JSON.stringify(mismatched));
  const refused = run('--compare', basePath, candidatePath);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /fixture/i);
  assert.equal(refused.stdout, '');

  const invalidMeasurement = structuredClone(candidate);
  invalidMeasurement.measurements[0].sampleMs = [];
  writeFileSync(candidatePath, JSON.stringify(invalidMeasurement));
  const invalid = run('--compare', basePath, candidatePath);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /invalid measurement/i);

  candidate.environment.node = 'v0.0.0';
  writeFileSync(candidatePath, JSON.stringify(candidate));
  const wrongEnvironment = run('--compare', basePath, candidatePath);
  assert.notEqual(wrongEnvironment.status, 0);
  assert.match(wrongEnvironment.stderr, /environment/i);
});

test('benchmark rejects invalid selector and sample counts', () => {
  for (const args of [['--profile', 'unknown'], ['--samples', '0'], ['--samples', '2.5'], ['--mystery']]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /profile|samples|option/);
    assert.equal(result.stdout, '');
  }
});

test('paired benchmark associates balanced runs by side, not by position', async () => {
  const moduleUrl = new URL('../../scripts/benchmark-paired.mjs', import.meta.url).href;
  const { collectPairs } = await import(moduleUrl);
  const calls: string[] = [];
  const rows = collectPairs(16, (side: string) => {
    calls.push(side);
    return calls.length;
  });
  assert.equal(calls.join(''), 'ABBA'.repeat(8));
  assert.deepEqual(rows.slice(0, 4), [
    { order: 'AB', baseline: 1, candidate: 2 },
    { order: 'BA', baseline: 4, candidate: 3 },
    { order: 'AB', baseline: 5, candidate: 6 },
    { order: 'BA', baseline: 8, candidate: 7 },
  ]);
  for (const n of [0, 14, 17, 26, NaN]) {
    assert.throws(() => collectPairs(n, () => assert.fail('invalid count still triggered work')), /even/i);
  }
});

test('paired benchmark reports the bound, order effects, and inconclusive mixed observations', async () => {
  const moduleUrl = new URL('../../scripts/benchmark-paired.mjs', import.meta.url).href;
  const { summarizePairs } = await import(moduleUrl);
  const sample = (elapsedMs: number, peakRssKiB = 50_000) => ({ elapsedMs, peakRssKiB });
  const rows = (before: number, ab: number, ba = ab) => Array.from({ length: 16 }, (_, i) => ({
    order: i % 2 ? 'BA' : 'AB',
    baseline: sample(before),
    candidate: sample(i % 2 ? ba : ab),
  }));
  const compare = (pairs: ReturnType<typeof rows>, percent = 50) =>
    summarizePairs(pairs, percent, { elapsedMs: 5, peakRssKiB: 16_384 });

  assert.equal(compare(rows(10, 15)).elapsedMs.classification, 'stable-regression');
  assert.equal(compare(rows(10, 5)).elapsedMs.classification, 'stable-improvement');
  assert.equal(compare(rows(1, 4)).elapsedMs.classification, 'no-material-effect');
  assert.equal(compare(rows(20, 26)).elapsedMs.classification, 'no-material-effect');
  assert.equal(compare(rows(20, 26), 25).elapsedMs.classification, 'stable-regression');
  assert.equal(compare(rows(0, 0)).elapsedMs.classification, 'no-material-effect');
  const mixed = compare(rows(10, 16, 10));
  assert.equal(mixed.elapsedMs.classification, 'inconclusive');
  assert.equal(mixed.elapsedMs.medianScore, 0.6);
  assert.deepEqual(mixed.elapsedMs.observedRange, { min: 0, max: 1.2 });
  assert.deepEqual(mixed.elapsedMs.orderRanges, { AB: { min: 1.2, max: 1.2 }, BA: { min: 0, max: 0 } });
  assert.equal(mixed.peakRssKiB.classification, 'no-material-effect');
  assert.throws(() => compare(rows(1, Infinity)), /invalid paired measurement/i);
  assert.throws(() => compare(rows(1, 1).slice(1)), /balanced/i);
  const duplicateOrder = rows(1, 1);
  duplicateOrder[1].order = 'AB';
  assert.throws(() => compare(duplicateOrder), /balanced/i);
  const invalidRss = rows(1, 1);
  invalidRss[0].candidate.peakRssKiB = 0;
  assert.throws(() => compare(invalidRss), /invalid paired measurement/i);
});

test('paired benchmark rejects invalid options without measuring or changing legacy compare', () => {
  for (const args of [
    ['--paired', '.'],
    ['--paired', '.', '.', '--pairs', '15'],
    ['--paired', '.', '.', '--effect-percent', '101'],
    ['--paired', '.', '.', '--profile', 'all'],
    ['--paired', '.', '.', '--pairs', '16', '--pairs', '18'],
    ['--paired', '.', '.', '--samples', '1'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /paired|pairs|effect-percent/i);
    assert.equal(result.stdout, '');
  }
});


test('paired benchmark refuses incompatible compiler, config, build script and dependency identities', async () => {
  const moduleUrl = new URL('../../scripts/benchmark-paired.mjs', import.meta.url).href;
  const { assertMatchingBuildConfig } = await import(moduleUrl);
  const config = {
    tsconfigSha256: 'a'.repeat(64),
    buildScriptSha256: 'b'.repeat(64),
    lockPackagesSha256: 'c'.repeat(64),
    typescript: 'Version 7.1.2',
  };
  assert.doesNotThrow(() => assertMatchingBuildConfig(config, structuredClone(config)));
  for (const key of Object.keys(config)) {
    assert.throws(() => assertMatchingBuildConfig(config, { ...config, [key]: 'different' }), /configurations differ/);
  }
});

test('worker refuses count-preserving incorrect benchmark results', t => {
  const dir = mkdtempSync(join(tmpdir(), 'okproof-bench-contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkout = join(dir, 'candidate');
  const src = join(checkout, 'dist', 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(checkout, 'package.json'), '{"type":"module"}');
  // This is a deliberately incorrect stand-in for the measured operation, not a
  // report parser fixture. All 120 result identities are present but status is wrong.
  writeFileSync(join(src, 'results-merge.js'), `
    export async function loadResults() {
      return {outcomes: Array.from({length: 120}, (_, i) => ({
        title: 'renders frame ' + i + ' [okproof:133.' + (i % 12 + 1) + ']',
        status: 'passed', assertions: 2, classname: 'frames', suite: 'frames'
      }))};
    }
  `);
  const result = run('--worker', checkout, dir, 'small', 'junit', '1');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /junit.*status/i);
  assert.equal(result.stdout, '');
});
