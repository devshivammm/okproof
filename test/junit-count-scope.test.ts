import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessMetas } from '../src/build-identity.js';
import { inspectJUnit, assessCompleteness, type ResultsMeta } from '../src/results-meta.js';
import { JUnitReducer } from '../src/results-stream.js';
import { parseJUnit } from '../src/junit.js';
import { cleanEnv } from './helpers/clean-env.js';

const row = (name: string) => '<testcase name="' + name + '"/>';
const suite = (count: number | undefined, body: string) => '<testsuite' + (count === undefined ? '' : ' tests="' + count + '"') + '>' + body + '</testsuite>';
const wrap = (body: string, count?: number) => '<testsuites' + (count === undefined ? '' : ' tests="' + count + '"') + '>' + body + '</testsuites>';
const scoped = (m: ResultsMeta) => (m as ResultsMeta & { declaredScopeTestcases?: number }).declaredScopeTestcases;
const mixed = wrap(suite(2, row('a') + row('b')) + row('direct'));
const missing = wrap(suite(2, row('a')) + row('direct'));

test('an uncounted wrapper compares declared outer suite counts only with their owned testcases', () => {
  const cases = [
    mixed,
    wrap(row('direct') + suite(2, row('a') + row('b'))),
    wrap(suite(2, suite(1, row('nested')) + row('owned direct')) + row('outside')),
  ];
  for (const xml of cases) {
    const m = inspectJUnit(xml);
    assert.equal(m.testcases, 3);
    assert.equal(m.declared, 2);
    assert.equal(scoped(m), 2);
    assert.equal(assessCompleteness(m).partial, false);
    assert.equal(assessCompleteness(m, 3).partial, false);
    assert.deepEqual(assessCompleteness(m, 4).reasons, ['3 testcases is fewer than the baseline of 4']);
  }
  const empty = inspectJUnit(wrap('<testsuite tests="0"/>' + row('direct')));
  assert.equal(scoped(empty), 0);
  assert.equal(assessCompleteness(empty).partial, false);
});

test('real missing or extra suite rows cannot be masked by unrelated direct testcases', () => {
  const m = inspectJUnit(missing);
  assert.equal(m.testcases, 2);
  assert.equal(m.declared, 2);
  assert.equal(scoped(m), 1);
  assert.deepEqual(assessCompleteness(m, 2).reasons, ['the report summary says 2 tests but holds 1 testcases within the declared count scopes']);
  const extra = inspectJUnit(wrap(suite(1, row('a') + row('b')) + row('outside')));
  assert.deepEqual(assessCompleteness(extra).reasons, ['the report summary says 1 tests but holds 2 testcases within the declared count scopes']);
  const empty = inspectJUnit(wrap('<testsuite tests="1"/>' + row('direct')));
  assert.equal(assessCompleteness(empty).partial, true);
});

test('explicit root counts and legacy uncounted suite behavior retain precedence', () => {
  const full = inspectJUnit(wrap(suite(99, row('a') + row('b')) + row('direct'), 3));
  assert.equal(full.declared, 3);
  assert.equal(scoped(full), undefined);
  assert.equal(assessCompleteness(full).partial, false);
  const bad = inspectJUnit(wrap(suite(99, row('a') + row('b')) + row('direct'), 2));
  assert.deepEqual(assessCompleteness(bad).reasons, ['the report summary says 2 tests but holds 3 testcases']);
  const singleton = inspectJUnit(suite(3, suite(2, row('a') + row('b')) + row('direct')));
  assert.equal(singleton.declared, 3);
  assert.equal(scoped(singleton), undefined);
  assert.equal(assessCompleteness(singleton).partial, false);
  const unknown = inspectJUnit(wrap(suite(2, row('a')) + suite(undefined, row('b')) + row('direct')));
  assert.equal(unknown.declared, undefined);
  assert.equal(scoped(unknown), undefined);
  assert.equal(assessCompleteness(unknown).partial, false);
});

test('scoped count metadata agrees with the streamed reducer and preserves abort and open-case signals', () => {
  const docs = [mixed, missing, wrap(suite(2, row('a')) + row('direct'), 2),
    '<testsuites aborted="true"><testsuite tests="2"><testcase name="a"/><testcase name="open"/>',
    '<testsuites><testsuite tests="2"><testcase name="a"/><testcase name="open">'];
  for (const xml of docs) for (const chunk of [1, 7, 64, xml.length]) {
    const reducer = new JUnitReducer();
    for (let offset = 0; offset < xml.length; offset += chunk) reducer.feed(xml.slice(offset, offset + chunk), false);
    reducer.feed('', true);
    assert.deepEqual(inspectJUnit(reducer.text()), inspectJUnit(xml));
    assert.deepEqual(parseJUnit(reducer.text()), parseJUnit(xml));
  }
  assert.ok(assessCompleteness(inspectJUnit(docs[3]!)).reasons.some(x => x.includes('aborted')));
  const open = assessCompleteness(inspectJUnit(docs[4]!));
  assert.deepEqual(open.interrupted, ['open']);
  assert.ok(open.reasons.some(x => x.includes('ends inside')));
});

test('shard assessment aggregates owned counts but preserves unknown-shard and baseline behavior', async () => {
  const whole = inspectJUnit(suite(1, row('shard')));
  const unknown = inspectJUnit(suite(undefined, row('unknown')));
  assert.deepEqual(await assessMetas([inspectJUnit(mixed), whole], { OKPROOF_BASELINE: '4' }), {});
  assert.deepEqual((await assessMetas([inspectJUnit(missing), whole], { OKPROOF_BASELINE: '3' })).partial?.reasons,
    ['the report summary says 3 tests but holds 2 testcases within the declared count scopes']);
  assert.deepEqual(await assessMetas([inspectJUnit(missing), unknown], { OKPROOF_BASELINE: '3' }), {});
  assert.deepEqual((await assessMetas([inspectJUnit(mixed), whole], { OKPROOF_BASELINE: '5' })).partial?.reasons,
    ['4 testcases is fewer than the baseline of 5']);
  const abort = inspectJUnit('<testsuite aborted="true"><testcase name="x"/></testsuite>');
  assert.ok((await assessMetas([inspectJUnit(mixed), abort], {})).partial?.reasons.some(x => x.includes('aborted')));
});

test('native JUnit shard count errors cannot cancel when declared scopes exclude unrelated rows', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-count-shards-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const source = (direct: boolean) => 'import { describe, it, test } from "node:test"; describe("Palette",()=>{it("blue",()=>{});it("green",()=>{});});' + (direct ? 'test("direct",()=>{});' : '');
  const native = async (file: string, direct: boolean) => {
    await writeFile(join(cwd, file), source(direct));
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=junit', file], { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const mixedXml = await native('mixed.test.mjs', true);
  const wholeXml = await native('whole.test.mjs', false);
  const mixedMeta = inspectJUnit(mixedXml);
  const wholeMeta = inspectJUnit(wholeXml);
  assert.deepEqual([mixedMeta.declared, scoped(mixedMeta), mixedMeta.testcases], [2, 2, 3]);
  assert.deepEqual([wholeMeta.declared, scoped(wholeMeta), wholeMeta.testcases], [2, undefined, 2]);
  assert.deepEqual(await assessMetas([mixedMeta, wholeMeta], {}), {});
  const omitGreen = (xml: string) => xml.replace(/<testcase name="green"[^>]*\/>/, '');
  const missingMeta = inspectJUnit(omitGreen(mixedXml));
  const extraMeta = inspectJUnit(wholeXml.replace(/ tests="2"/, ' tests="1"'));
  assert.deepEqual([missingMeta.declared, scoped(missingMeta), missingMeta.testcases], [2, 1, 2]);
  assert.deepEqual([extraMeta.declared, extraMeta.testcases], [1, 2]);
  assert.deepEqual((await assessMetas([missingMeta, wholeMeta], {})).partial?.reasons,
    ['the report summary says 4 tests but holds 3 testcases within the declared count scopes']);
  const reason = '2 reports disagree with their own declared test counts despite matching merged totals';
  for (const pair of [[missingMeta, extraMeta], [extraMeta, missingMeta]]) {
    assert.deepEqual((await assessMetas(pair, {})).partial?.reasons, [reason]);
    assert.deepEqual((await assessMetas(pair, { OKPROOF_BASELINE: '5' })).partial?.reasons,
      ['4 testcases is fewer than the baseline of 5', reason]);
  }
  // Uncounted shards and legacy raw-only aggregates retain the existing policy.
  const unknown = inspectJUnit(wholeXml.replace(/ tests="2"/, ''));
  assert.equal(unknown.declared, undefined);
  assert.deepEqual(await assessMetas([missingMeta, extraMeta, unknown], {}), {});
  const legacyMissing = inspectJUnit(omitGreen(wholeXml));
  assert.deepEqual([legacyMissing.declared, legacyMissing.testcases], [2, 1]);
  assert.deepEqual(await assessMetas([legacyMissing, extraMeta], {}), {});
});

test('native Node JUnit mixed suite and direct tests preserve verdicts and unmatched criterion stays untested', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-count-scope-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  const native = 'import { describe, it, test } from "node:test"; import assert from "node:assert/strict"; describe("Palette",()=>{it("blue [okproof:77.blue]",()=>assert.equal("blue".toUpperCase(),"BLUE"));it("green [okproof:77.green]",()=>assert.equal("green".toUpperCase(),"GREEN"));});test("direct [okproof:77.direct]",()=>assert.equal(1+1,2));';
  await writeFile(join(cwd, 'palette.test.mjs'), native);
  const run = (args: string[]) => spawnSync(process.execPath, args, { cwd, env: cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' }), encoding: 'utf8', timeout: 30_000 });
  const result = run(['--test', '--test-reporter=junit', 'palette.test.mjs']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(inspectJUnit(result.stdout).testcases, 3);
  assert.equal(inspectJUnit(result.stdout).declared, 2);
  assert.equal(scoped(inspectJUnit(result.stdout)), 2);
  await writeFile(join(cwd, 'results.xml'), result.stdout);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const criteria = '## #77 Palette\n- [ ] {#blue} Blue uppercase\n- [ ] {#green} Green uppercase\n- [ ] {#direct} Direct addition\n';
  for (const unmatched of [false, true]) {
    await writeFile(join(cwd, '.okproof', '77.md'), criteria + (unmatched ? '- [ ] {#missing} Unmatched criterion\n' : ''));
    const gate = run([cli, 'gate', '--results', 'results.xml', '--require-issues', '77', '--json']);
    assert.equal(gate.status, unmatched ? 1 : 0, gate.stderr + gate.stdout);
    const receipt = JSON.parse(gate.stdout);
    assert.ok(!receipt.warnings.some((w: string) => w.includes('incomplete')));
    const rows = receipt.dirs[0].ledgers[0].criteria;
    assert.deepEqual(rows.map((r: { verdict: string; level: number }) => [r.verdict, r.level]),
      [['met', 2], ['met', 2], ['met', 2], ...(unmatched ? [['untested', 0]] : [])]);
  }
});

test('scope correction does not reinterpret a producer count unit or ignore skipped rows inside declared suites', () => {
  // These are synthetic count conventions, not producer detection.
  for (const [xml, declared, observed] of [
    [wrap(suite(16, row('a') + row('b'))), 16, 2],
    [wrap('<testsuite tests="1" skipped="1">' + row('passed') + '<testcase name="skipped"><skipped/></testcase></testsuite>'), 1, 2],
  ] as const) {
    const m = inspectJUnit(xml);
    assert.equal(m.declared, declared);
    assert.equal(m.testcases, observed);
    assert.equal(scoped(m), undefined);
    assert.deepEqual(assessCompleteness(m).reasons, [`the report summary says ${declared} tests but holds ${observed} testcases`]);
  }
});
