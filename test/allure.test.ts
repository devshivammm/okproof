import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allureToCtrf, sniffExtraFormat } from '../src/formats.js';
import { expandResults, loadResults, mergeOutcomes, parseResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { applyQuarantine } from '../src/quarantine.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

const result = (over: Record<string, unknown>): string =>
  JSON.stringify({
    uuid: 'u-1',
    historyId: 'h-1',
    name: 'Signs in',
    fullName: 'auth.LoginTest.signsIn',
    status: 'passed',
    stage: 'finished',
    start: 1000,
    stop: 2500,
    labels: [
      { name: 'parentSuite', value: 'Auth' },
      { name: 'suite', value: 'Login' },
      { name: 'tag', value: 'okproof:7.1' },
      { name: 'tag', value: 'smoke' },
    ],
    steps: [],
    attachments: [],
    ...over,
  });

test('allure: one result file becomes one outcome with suite, duration and an okproof tag label', () => {
  const r = parseResults(result({}), 'abc-result.json');
  assert.deepEqual(r.map((t) => [t.title, t.status, t.suite]), [['Signs in [okproof:7.1]', 'passed', 'Auth > Login']]);
  assert.match(r[0]!.evidence ?? '', /1\.5s/);
});

test('allure: statuses, broken counts as failed, flaky details, testClass suite, an array of results', () => {
  const c = (over: Record<string, unknown>) => allureToCtrf(result({ labels: [], ...over })).results.tests[0]!;
  assert.equal(c({ status: 'failed' }).status, 'failed');
  assert.equal(c({ status: 'broken' }).status, 'failed');
  assert.equal(c({ status: 'skipped' }).status, 'skipped');
  assert.equal(c({ status: 'unknown' }).status, 'other');
  assert.equal(c({ status: 'passed', statusDetails: { flaky: true } }).flaky, true);
  assert.equal(c({ status: 'failed', statusDetails: { flaky: true } }).flaky, undefined);
  assert.equal(c({ labels: [{ name: 'testClass', value: 'pkg.Cls' }] }).suite, 'pkg.Cls');
  const many = parseResults(`[${result({ uuid: 'a', name: 'A' })},${result({ uuid: 'b', name: 'B', status: 'failed', labels: [] })}]`, 'all.json');
  assert.deepEqual(many.map((t) => [t.title, t.status]), [['A [okproof:7.1]', 'passed'], ['B', 'failed']]);
  const flaky = parseResults(result({ statusDetails: { flaky: true }, labels: [] }), 'x-result.json');
  assert.equal(flaky[0]!.status, 'flaky');
});

test('allure: recognised by content, not mistaken for CTRF or a container file, and named with --format', () => {
  assert.equal(sniffExtraFormat(result({}), 'a-result.json'), 'allure');
  const container = JSON.stringify({ uuid: 'c', name: 'fixture', children: ['u-1'], befores: [], afters: [] });
  assert.equal(sniffExtraFormat(container, 'a-container.json'), undefined);
  assert.equal(parseResults(result({ labels: [] }), 'no-extension', 'allure').length, 1);
  assert.throws(() => parseResults(JSON.stringify({ uuid: 'x' }), 'r.json', 'allure'), /Not an Allure result/);
  assert.throws(() => parseResults('{nope', 'r.json', 'allure'), /Not valid Allure JSON/);
  assert.equal(inspectResults(result({ labels: [] }), 'a-result.json').testcases, 1);
});

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'okproof-allure-'));
  const dir = join(root, 'allure-results');
  await mkdir(dir);
  await writeFile(join(dir, 'one-result.json'), result({ uuid: 'one', name: 'Signs in' }));
  await writeFile(join(dir, 'two-result.json'), result({ uuid: 'two', name: 'Wrong password', status: 'failed', labels: [{ name: 'tag', value: 'okproof:7.2' }] }));
  await writeFile(join(dir, 'one-container.json'), JSON.stringify({ uuid: 'c', name: 'fixture', children: ['one'] }));
  await writeFile(join(dir, 'environment.properties'), 'Browser=Chrome\n');
  return root;
}

test('allure: a glob and the results folder itself both load every *-result.json', async () => {
  const root = await folder();
  try {
    const viaGlob = await loadResults(['allure-results/*-result.json'], { cwd: root });
    const viaDir = await loadResults(['allure-results'], { cwd: root });
    for (const r of [viaGlob, viaDir]) {
      assert.deepEqual(
        r.outcomes.map((o) => [o.title, o.status]).sort(),
        [['Signs in [okproof:7.1]', 'passed'], ['Wrong password [okproof:7.2]', 'failed']],
      );
      assert.equal(r.files.length, 2);
    }
    assert.equal(viaGlob.digest, viaDir.digest);
    await mkdir(join(root, 'empty'));
    await assert.rejects(expandResults(['empty'], root), /no \*-result\.json files/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('allure: ingest writes a ledger from an allure-results folder', async () => {
  const root = await folder();
  try {
    await mkdir(join(root, '.okproof'));
    await writeFile(join(root, '.okproof', '7.md'), '## #7 Login\n- [ ] Sign in\n- [ ] Reject a wrong password\n');
    const run = spawnSync(process.execPath, [cli, 'ingest', 'allure-results'], { cwd: root, encoding: 'utf8', env: cleanEnv({ OKPROOF_NO_COMMENT: '1', GITHUB_ACTIONS: '' }) });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const ledger = JSON.parse(await readFile(join(root, '.okproof', 'ledger-7.json'), 'utf8'));
    assert.deepEqual(ledger.entries.map((e: { verdict: string }) => e.verdict), ['met', 'failed']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('allure: native shared display title preserves parameter histories while merging a retry', async () => {
  // Sanitized native Allure report shape; fixture names, parameter values and IDs
  // are neutral replacements that preserve the observed identity relationships.
  const fixture = fileURLToPath(new URL('../../test/fixtures/runners/allure-parameterized', import.meta.url));
  const r = await loadResults([fixture]);
  assert.equal(r.files.length, 5);
  assert.equal(r.outcomes.length, 4);
  assert.equal(r.outcomes.filter((o) => o.status === 'passed').length, 3);
  assert.equal(r.outcomes.filter((o) => o.status === 'failed').length, 1);
  assert.equal(new Set(r.outcomes.map((o) => o.allureHistoryId)).size, 4);
  assert.ok(r.outcomes.every((o) => o.allureHistoryId));
  assert.ok(r.outcomes.every((o) => o.title === 'Palette tokens [okproof:73.color]'));
});

test('allure: same native history merges conservatively; absent history keeps legacy title merge', () => {
  const row = (historyId: unknown, status: string) =>
    parseResults(result({ historyId, status }), 'x-result.json');
  const same = mergeOutcomes([row('history-1', 'failed'), row('history-1', 'passed')]);
  assert.deepEqual(same.map((o) => [o.allureHistoryId, o.status]), [['history-1', 'failed']]);
  const legacy = mergeOutcomes([row(undefined, 'failed'), row(undefined, 'passed')]);
  assert.deepEqual(legacy.map((o) => [o.allureHistoryId, o.status]), [[undefined, 'failed']]);
  const mixed = mergeOutcomes([row(undefined, 'failed'), row('history-1', 'passed')]);
  assert.deepEqual(mixed.map((o) => [o.allureHistoryId, o.status]), [['history-1', 'failed']]);
  const distinct = mergeOutcomes([row('history-1', 'failed'), row(undefined, 'passed'), row('history-2', 'passed')]);
  assert.deepEqual(distinct.map((o) => [o.allureHistoryId, o.status]), [['history-1', 'failed'], ['history-2', 'passed']]);
  // Within-file duplicates (without an overlapping legacy key in another file)
  // retain the existing semantics.
  const sameFile = mergeOutcomes([[...row('history-1', 'passed'), ...row(undefined, 'passed')], []]);
  assert.equal(sameFile.length, 2);
});

test('JUnit: actual split parameterized cases retain distinct report names', async () => {
  const fixture = fileURLToPath(new URL('../../test/fixtures/runners/junit-parameterized', import.meta.url));
  const r = await loadResults([join(fixture, '*.xml')], { literal: false });
  assert.equal(r.outcomes.length, 4);
  assert.equal(new Set(r.outcomes.map((o) => o.title)).size, 4);
  assert.ok(r.outcomes.every((o) => o.status === 'passed' && o.allureHistoryId === undefined));
});

test('allure: overlapping history-less and identified observations reconcile before quarantine', () => {
  const tagged = 'Signs in [okproof:7.1]';
  const known = parseResults(result({ historyId: 'history-1', statusDetails: { flaky: true } }), 'one-result.json');
  const unknown = parseResults(JSON.stringify({ results: { tests: [{ name: tagged, status: 'passed', suite: 'Auth > Login', extra: { assertions: 1 } }] } }), 'r.json');
  const active = [{ test: tagged, owner: 'qa', expires: '2999-01-01' }];
  const proof = parseProof('## #7 Example\n- [ ] Check result\n');
  for (const parts of [[known, unknown], [unknown, known]]) {
    const merged = mergeOutcomes(parts);
    const applied = applyQuarantine(merged, { active, expired: [], problems: [] });
    const ledger = buildLedger(proof, applied.outcomes, { strictAssertions: true });
    assert.equal(ledger.proven, false);
    assert.equal(ledger.entries[0]!.verdict, 'flaky');
    assert.deepEqual(merged.map((o) => [o.allureHistoryId, o.status, o.assertions]), [['history-1', 'flaky', undefined]]);
  }
});
