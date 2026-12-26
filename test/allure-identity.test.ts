import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLedger, parseLedgerText, type TestOutcome } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { applyQuarantine, type QuarantineState } from '../src/quarantine.js';
import { loadResults, mergeOutcomes, parseResults } from '../src/results-merge.js';

type IdentityOutcome = TestOutcome & { allureHistoryDigest?: string };
const digest = (o: TestOutcome): string | undefined => (o as IdentityOutcome).allureHistoryDigest;
const hash = (id: string): string => createHash('sha256').update(id).digest('hex');
const title = 'Palette case [okproof:77.color]';
const proof = parseProof('## #77 Palette\n- [ ] {#color} Select the color\n');
const quarantine: QuarantineState = { active: [{ test: title, owner: 'QA', expires: '2099-01-01' }], expired: [], problems: [] };
const native = (id: unknown, status = 'passed', tagged = true, flaky = false) => ({
  uuid: 'native-fixture', name: 'Palette case', fullName: 'neutral#palette', status, historyId: id,
  labels: [{ name: 'suite', value: 'palette' }, ...(tagged ? [{ name: 'tag', value: 'okproof:77.color' }] : [])],
  statusDetails: { flaky }, parameters: [{ name: 'tone', value: 'PRIVATE_PARAMETER_SENTINEL' }],
});
const read = (row: object): TestOutcome[] => parseResults(JSON.stringify(row), 'native-result.json', 'allure');
const strip = (parts: TestOutcome[][]): TestOutcome[][] => parts.map(rows => rows.map(row => {
  const copy: IdentityOutcome = { ...row };
  delete copy.allureHistoryDigest;
  return copy;
}));
function outcome(parts: TestOutcome[][], strictAssertions = false, honourQuarantine = false) {
  const rows = mergeOutcomes(parts);
  const ledger = buildLedger(proof, honourQuarantine ? applyQuarantine(rows, quarantine).outcomes : rows, { strictAssertions });
  return { rows, ledger };
}

test('fully known native cases across separate files preserve opaque distinct identities and worst retry outcome', () => {
  const ids = ['history-A', 'history-B', 'history-C', 'history-D'];
  const parts = ids.map(id => read(native(id)));
  const { rows, ledger } = outcome(parts);
  assert.deepEqual(rows.map(digest), ids.map(hash));
  assert.deepEqual(rows.map(o => o.title), [title, title, title, title]);
  assert.equal(ledger.proven, true);
  assert.equal(ledger.entries[0]!.level, 2);
  assert.equal(outcome(parts, true).ledger.entries[0]!.verdict, 'unproven');
  const retry = outcome([...parts, read(native(ids[1], 'failed')), read(native(ids[1]))]);
  assert.equal(retry.rows.length, 4);
  assert.deepEqual(retry.rows.map(o => o.status), ['passed', 'failed', 'passed', 'passed']);
  assert.equal(retry.ledger.proven, false);
  const saved = JSON.stringify(retry.ledger);
  assert.ok(!saved.includes('PRIVATE_PARAMETER_SENTINEL'));
  for (const id of ids) assert.ok(!saved.includes(id));
  assert.equal(parseLedgerText(saved).ok, true);
});

test('ambiguous mixtures fall back to the exact legacy merge without a new identity or passing credit', () => {
  const knownFlaky = read(native('history-A', 'passed', true, true));
  const knownPass = read(native('history-B'));
  const groups: TestOutcome[][][] = [
    [knownFlaky, knownPass], [knownFlaky, knownPass, read(native(undefined))],
    [read(native('history-A')), read(native('history-B')), read(native(undefined, 'failed'))],
    [read(native('history-A')), read(native('history-B')), read(native('invalid id', 'passed'))],
    [read(native('history-A')), read(native('history-B')), read(native('x'.repeat(257)))],
    [read(native('history-A')), read(native('history-B')), read(native(123))],
    [read(native('history-A')), read(native('history-B')), read(native(''))],
    [read(native('history-A')), read(native('history-B')), parseResults(JSON.stringify({ results: { tests: [{ name: title, suite: 'palette', status: 'passed', allureHistoryDigest: hash('foreign') }] } }), 'report.json', 'ctrf')],
    [[...read(native('history-A')), ...read(native('history-B'))], read(native('history-A', 'failed'))],
    [[{ ...read(native('history-A'))[0]!, assertions: 0 }], [{ ...read(native('history-B'))[0]!, assertions: 1 }]],
  ];
  for (const parts of groups) for (const ordered of [parts, [...parts].reverse()]) {
    const expected = mergeOutcomes(strip(ordered));
    assert.deepEqual(mergeOutcomes(ordered), expected);
    for (const strictAssertions of [false, true]) for (const honourQuarantine of [false, true]) {
      assert.deepEqual(outcome(ordered, strictAssertions, honourQuarantine).ledger, outcome(strip(ordered), strictAssertions, honourQuarantine).ledger);
    }
  }
  assert.equal(outcome(groups[1]!, false, true).ledger.entries[0]!.verdict, 'flaky');
});

test('native identity is size-bounded, native-only, and does not infer tags', () => {
  const boundary = 'z'.repeat(256);
  assert.equal(digest(read(native(boundary))[0]!), hash(boundary));
  for (const invalid of [undefined, '', 'x'.repeat(257), ' ', 'a/b', 42, {}, ['id']]) assert.equal(digest(read(native(invalid))[0]!), undefined);
  const ordinary = parseResults(JSON.stringify({ results: { tests: [{ name: title, status: 'passed', allureHistoryDigest: hash('foreign'), extra: { allureHistoryDigest: hash('foreign') } }] } }), 'report.json', 'ctrf');
  assert.equal(digest(ordinary[0]!), undefined);
  const untagged = read(native(undefined, 'failed', false));
  const parts = [read(native('history-A')), untagged];
  const rows = mergeOutcomes(parts);
  assert.equal(rows[1]!.title, 'Palette case');
  assert.equal(rows[1]!.status, 'failed');
  assert.equal(outcome(parts).ledger.proven, outcome(strip(parts)).ledger.proven);
  const persisted = buildLedger(proof, read(native('history-A')));
  assert.equal(parseLedgerText(JSON.stringify(persisted)).ok, true);
  for (const invalid of [null, 4, 'a'.repeat(63), 'g'.repeat(64)]) {
    const bad = { ...persisted, entries: [{ ...persisted.entries[0]!, tests: [{ ...persisted.entries[0]!.tests[0]!, allureHistoryDigest: invalid }] }] };
    assert.equal(parseLedgerText(JSON.stringify(bad)).ok, false);
  }
});

test('a single array report keeps legacy same-file duplicates without assigning ambiguous case digests', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-allure-identity-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'native.json'), JSON.stringify([native('history-A'), native('history-B'), native(undefined, 'failed')]));
  const loaded = await loadResults(['native.json'], { cwd, format: 'allure' });
  assert.deepEqual(loaded.outcomes.map(row => row.status), ['passed', 'passed', 'failed']);
  assert.deepEqual(loaded.outcomes.map(digest), [undefined, undefined, undefined]);
});

test('identity expansion respects the existing saved-ledger reader cap across mixed JUnit and native files', () => {
  const junit = (n: number) => parseResults('<testsuite tests="' + n + '">' +
    Array.from({ length: n }, (_, i) => '<testcase name="Other case ' + i + ' [okproof:77.color]" assertions="1"/>').join('') +
    '</testsuite>', 'report.xml', 'junit');
  for (const n of [998, 999]) {
    const parts = [read(native('history-A')), read(native('history-B')), junit(n)];
    const legacy = outcome(strip(parts));
    assert.equal(legacy.rows.length, n + 1);
    assert.equal(parseLedgerText(JSON.stringify(legacy.ledger)).ok, true);
    const current = outcome(parts);
    assert.equal(current.rows.length, 1000);
    assert.equal(digest(current.rows[0]!), n === 998 ? hash('history-A') : undefined);
    assert.equal(parseLedgerText(JSON.stringify(current.ledger)).ok, true);
    assert.equal(current.ledger.proven, legacy.ledger.proven);
    assert.equal(current.ledger.entries[0]!.level, legacy.ledger.entries[0]!.level);
  }
});
