import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseResults } from '../src/results-merge.js';
import { assessCompleteness, inspectResults } from '../src/results-meta.js';

// Sanitized native VSTest 17.11.1 reports from YamlDotNet at
// ae480660f4fb26f3eb0b41c1d1fcf21c0e9d9e73: preserve all result names,
// statuses, counters and RunInfo messages; omit IDs, hosts and local paths.
const load = (name: string): string => readFileSync(new URL('../../test/fixtures/runners/' + name + '.trx', import.meta.url), 'utf8');
const aborted = load('vstest-17.11.1-aborted');
const assertionFailure = load('vstest-17.11.1-assertion-failure');
const meta = (xml: string) => inspectResults(xml, 'results.trx');

test('native failed-summary TRX with explicit VSTest run abort is incomplete even when all observed tests passed', () => {
  assert.equal(meta(aborted).testcases, 13);
  assert.deepEqual(meta(aborted).truncated, ['the report marks the run as aborted']);
  assert.equal(assessCompleteness(meta(aborted)).partial, true);
  assert.equal(parseResults(aborted, 'results.trx').filter(o => o.status === 'passed').length, 13);
});

test('native ordinary assertion failure is not an incomplete run', () => {
  assert.equal(meta(assertionFailure).testcases, 13);
  assert.deepEqual(meta(assertionFailure).truncated, []);
  assert.equal(assessCompleteness(meta(assertionFailure)).partial, false);
  assert.equal(parseResults(assertionFailure, 'results.trx').filter(o => o.status === 'failed').length, 1);
});

test('TRX run abort recognition is scoped to explicitly reported error RunInfo text', () => {
  const phrase = 'The active test run was aborted. Reason: Test host process crashed';
  const wrap = (body: string) => '<TestRun><ResultSummary outcome="Failed">' + body + '</ResultSummary></TestRun>';
  for (const body of [
    '<Output><StdOut>' + phrase + '</StdOut></Output>',
    '<RunInfos><RunInfo outcome="Warning"><Text>' + phrase + '</Text></RunInfo></RunInfos>',
    '<Text>' + phrase + '</Text>',
    '<RunInfos><RunInfo outcome="Error"><Text>Test assertion failed: ' + phrase + '</Text></RunInfo></RunInfos>',
    '<!-- <RunInfos><RunInfo outcome="Error"><Text>' + phrase + '</Text></RunInfo></RunInfos> -->',
  ]) assert.deepEqual(meta(wrap(body)).truncated, [], body);
  assert.deepEqual(meta('<TestRun><ResultSummary outcome="Aborted"/></TestRun>').truncated, ['the report marks the run as aborted']);
});
