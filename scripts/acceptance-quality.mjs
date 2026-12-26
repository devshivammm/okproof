import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runtimeTreeIdentity } from './runtime-tree-identity.mjs';

const fixture = new URL('../test/fixtures/acceptance-quality/', import.meta.url);
const catalogBytes = readFileSync(new URL('cases.json', fixture));
const testSource = readFileSync(new URL('fixture.test.mjs', fixture));
const oracleSource = readFileSync(new URL('validate.mjs', fixture));
const catalog = JSON.parse(catalogBytes);
const cli = resolve(process.argv[2] ?? 'dist/src/cli.js');
const builds = {
  reference: 'export const normalize = (labels) => [...new Set(labels.map((label) => label.trim().toLowerCase()))];\n',
  alternative: 'export function normalize(labels) { const unique = []; for (const label of labels) { const value = label.trim().toLowerCase(); if (!unique.includes(value)) unique.unshift(value); } return unique; }\n',
  counterexample: 'export const normalize = () => ["alpha", "gamma"];\n',
};
const digest = (value) => createHash('sha256').update(value).digest('hex');
const criterion = '41.labels';
const cliDigest = digest(readFileSync(cli));
const runtimeIdentity = runtimeTreeIdentity(cli);
const testRevision = digest(testSource);
const fixtureRevision = digest(JSON.stringify([digest(catalogBytes), testRevision, digest(oracleSource), builds]));
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL'].includes(key.toUpperCase())));
const workspace = mkdtempSync(join(tmpdir(), 'okproof-acceptance-quality-'));

function run(cwd, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 15_000 });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, result.stderr);
  return result;
}

function project(name) {
  const dir = join(workspace, name);
  mkdirSync(join(dir, '.okproof'), { recursive: true });
  writeFileSync(join(dir, '.okproof', '41.md'), `## #41 Normalize labels\n- [ ] {#labels} ${catalog.criterion}\n`);
  writeFileSync(join(dir, 'fixture.test.mjs'), testSource);
  writeFileSync(join(dir, 'validate.mjs'), oracleSource);
  return dir;
}

function observe(dir, build, assertion, report, { filter, forceFailure = false, omitCriterion = false, sequence } = {}) {
  writeFileSync(join(dir, 'implementation.mjs'), builds[build]);
  const args = ['--test', '--test-reporter=junit', ...(filter ? ['--test-name-pattern', filter] : []), 'fixture.test.mjs'];
  const result = run(dir, args, { OKPROOF_FIXTURE_ASSERTION: assertion, ...(forceFailure ? { OKPROOF_FIXTURE_FORCE_FAILURE: '1' } : {}),
    ...(omitCriterion ? { OKPROOF_FIXTURE_OMIT_CRITERION: '1' } : {}) });
  // Inspect the native reporter's testcase rows; never rewrite the evidence.
  const nativeRows = result.stdout.match(/<testcase\b[^>]*?(?:\/>|>[\s\S]*?<\/testcase>)/g) ?? [];
  const taggedRows = nativeRows.filter((row) => row.slice(0, row.indexOf('>')).includes(`[okproof:${criterion}]`));
  const unrelatedPassed = nativeRows.some((row) => row.slice(0, row.indexOf('>')).includes('name="unrelated output is available"') &&
    !/<(?:skipped|failure|error)\b/.test(row));
  writeFileSync(join(dir, report), result.stdout);
  return { build, buildIdentity: digest(builds[build]), testRevision, criterion, assertion, filter: filter ?? null, forceFailure, omitCriterion,
    observedReport: nativeRows.length > 0, taggedTestcases: taggedRows.length,
    skippedTaggedTestcases: taggedRows.filter((row) => /<skipped\b/.test(row)).length,
    failedTaggedTestcases: taggedRows.filter((row) => /<(?:failure|error)\b/.test(row)).length,
    unrelatedPassed, reportFile: report, ...(sequence === undefined ? {} : { sequence }), runnerExit: result.status, command: ['node', ...args] };
}

function gate(dir, args) {
  const result = run(dir, [cli, 'gate', '--json', ...args]);
  let packet;
  try { packet = JSON.parse(result.stdout); } catch { /* Report an invalid packet as an observed outcome. */ }
  const entry = packet?.dirs?.flatMap((d) => d.ledgers ?? []).flatMap((l) => l.criteria).find((e) => e.id === criterion);
  const verdict = packet?.command !== 'gate' ? 'invalid-packet' : entry?.verdict ??
    (packet.problems?.some((p) => /stale/i.test(p)) ? 'stale' : packet.error?.code ?? 'missing');
  return { exit: result.status, verdict, level: entry?.level ?? null, command: ['okproof', 'gate', '--json', ...args] };
}

function compare(rows) {
  if (rows.length !== 3 || new Set(rows.map((row) => row.buildIdentity)).size !== 3 ||
      new Set(rows.map((row) => JSON.stringify([row.testRevision, row.criterion, row.assertion, row.filter, row.forceFailure, row.omitCriterion]))).size !== 1 ||
      !rows.every((row) => row.runnerExit === 0 || row.runnerExit === 1)) return 'inconclusive';
  if (!rows.every((row) => row.observedReport && row.validation?.matches === (row.build !== 'counterexample'))) return 'inconclusive';
  const reference = rows.find((row) => row.build === 'reference');
  const alternative = rows.find((row) => row.build === 'alternative');
  const counterexample = rows.find((row) => row.build === 'counterexample');
  if (reference?.runnerExit !== 0 || !alternative || !counterexample) return 'inconclusive';
  const signals = [];
  if (alternative.runnerExit === 1) signals.push('potentially-overconstrained');
  if (counterexample.runnerExit === 0) signals.push('potentially-underconstrained');
  return signals.join(',') || 'distinguishes-controls';
}

try {
  const rows = catalog.cases.map(({ id, build, assertion, omitCriterion, mode, expectedRunner, expectedGate, expectedVerdict }) => {
    const dir = project(id);
    const prior = mode === 'second-report' ? observe(dir, build, assertion, 'prior.xml', { forceFailure: true, sequence: 1 }) : undefined;
    const runner = observe(dir, build, assertion, 'result.xml', { omitCriterion, ...(prior ? { sequence: 2 } : {}) });
    let gateArgs = [...(prior ? ['--results', prior.reportFile] : []), '--results', runner.reportFile];
    if (mode === 'strict') gateArgs.push('--strict-assertions');
    if (mode === 'unrelated-change') {
      const git = (...args) => {
        const result = spawnSync('git', ['-c', `core.hooksPath=${join(dir, '.no-hooks')}`, ...args],
          { cwd: dir, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, '.no-config') }, encoding: 'utf8', timeout: 10_000 });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
      };
      git('init', '--quiet');
      git('add', '.okproof', 'fixture.test.mjs', 'implementation.mjs');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture base');
      const base = git('rev-parse', 'HEAD');
      writeFileSync(join(dir, 'notes.txt'), 'Local neutral notes.\n');
      git('add', 'notes.txt');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Unrelated notes');
      gateArgs.push('--base', base);
    }
    if (mode === 'stale') {
      const ingested = run(dir, [cli, 'ingest', 'result.xml']);
      assert.equal(ingested.status, 0, ingested.stderr);
      writeFileSync(join(dir, '.okproof', '41.md'), `## #41 Normalize labels\n- [ ] {#labels} ${catalog.criterion} Empty strings are omitted.\n`);
      gateArgs = [];
    }
    const result = gate(dir, gateArgs);
    return { id, expectedRunner, expectedGate, expectedVerdict, runner, ...(prior ? { prior } : {}), result,
      agreement: runner.observedReport && (!omitCriterion || (runner.taggedTestcases === 0 && runner.unrelatedPassed)) &&
        (!prior || (prior.runnerExit === 1 && prior.taggedTestcases === 1 && prior.failedTaggedTestcases === 1 &&
          runner.taggedTestcases === 1 && runner.failedTaggedTestcases === 0 && runner.skippedTaggedTestcases === 0)) &&
        runner.runnerExit === expectedRunner && result.exit === expectedGate && result.verdict === expectedVerdict };
  });
  // A filtered test may be serialized as skipped or omitted, depending on Node.
  // Keep this observation separate from the eight scored cases.
  const filterDir = project('native-filter-control');
  const filtered = observe(filterDir, 'reference', 'members', 'result.xml', { filter: 'unrelated' });
  const filterResult = gate(filterDir, ['--results', 'result.xml']);
  const controls = { nativeFilter: { runner: filtered, result: filterResult } };
  const comparisons = catalog.comparisons.map(({ id, assertion, expected }) => {
    const observations = Object.keys(builds).map((build) => {
      const dir = project(`${id}-${build}`);
      const observed = observe(dir, build, assertion, 'result.xml');
      const oracle = run(dir, ['validate.mjs']);
      const validation = oracle.status === 0 ? JSON.parse(oracle.stdout) : undefined;
      return { ...observed, validation };
    });
    const actual = compare(observations);
    assert.equal(compare(observations.slice(0, 2)), 'inconclusive');
    assert.equal(compare([observations[0], { ...observations[1], testRevision: 'different' }, observations[2]]), 'inconclusive');
    assert.equal(compare([observations[0], { ...observations[1], buildIdentity: observations[0].buildIdentity }, observations[2]]), 'inconclusive');
    assert.equal(compare([observations[0], { ...observations[1], validation: undefined }, observations[2]]), 'inconclusive');
    return { id, expected, actual, observations };
  });
  const confusion = { expectedAcceptObservedAccept: 0, expectedAcceptObservedReject: 0,
    expectedRejectObservedAccept: 0, expectedRejectObservedReject: 0, otherExit: 0 };
  for (const { expectedGate, result } of rows) {
    if (result.exit !== 0 && result.exit !== 1) confusion.otherExit++;
    else if (expectedGate === 0) confusion[result.exit === 0 ? 'expectedAcceptObservedAccept' : 'expectedAcceptObservedReject']++;
    else confusion[result.exit === 0 ? 'expectedRejectObservedAccept' : 'expectedRejectObservedReject']++;
  }
  const version = run(workspace, [cli, '--version']);
  assert.equal(version.status, 0, version.stderr);
  console.log(JSON.stringify({
    catalogVersion: catalog.version, fixtureRevision, testRevision, cliDigest, runtimeIdentity, packageVersion: version.stdout.trim(),
    environment: { node: process.version, platform: process.platform, architecture: process.arch },
    agreement: { matched: rows.filter((row) => row.agreement).length, total: rows.length }, confusion, rows, comparisons, controls,
  }, null, 2));
  process.exitCode = rows.every((row) => row.agreement) && comparisons.every((row) => row.actual === row.expected) ? 0 : 1;
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
