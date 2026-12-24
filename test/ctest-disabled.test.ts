import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseJUnit } from '../src/junit.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { streamResultsFile } from '../src/results-stream.js';
import { parseResults } from '../src/trust.js';

// Native CTest 3.31.6 --output-junit, from madler/zlib at
// 51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf. The upstream example and example64
// test names were given neutral criterion tags; example64 had DISABLED TRUE.
const fixture = fileURLToPath(new URL('../../test/fixtures/runners/ctest-3.31.6-disabled.xml', import.meta.url));
const xml = readFileSync(fixture, 'utf8');

test('native CTest disabled testcase cannot prove its criterion in compatibility mode', () => {
  const outcomes = parseJUnit(xml);
  assert.deepEqual(outcomes.map(o => o.status), ['passed', 'skipped']);
  assert.deepEqual(parseResults(xml, fixture), outcomes);
  const proof = parseProof('## #901 zlib\n- [ ] {#roundtrip} Demonstrates byte-for-byte round trips\n- [ ] {#largefile} Passes with large-file interface\n');
  assert.deepEqual(buildLedger(proof, outcomes).entries.map(e => e.verdict), ['met', 'failed']);
});

test('streamed CTest disabled report retains skipped outcome', async () => {
  for (const chunk of [1, 5, 64]) {
    const streamed = await streamResultsFile(fixture, 'junit', chunk);
    assert.deepEqual(streamed.outcomes.map(o => o.status), ['passed', 'skipped']);
    assert.deepEqual(streamed.outcomes, parseJUnit(xml));
    assert.equal(streamed.meta.testcases, 2);
  }
});

test('JUnit disabled flag is local to its testcase, with failure precedence and ordinary statuses intact', () => {
  const outcomes = parseJUnit('<testsuite>' +
    '<testcase name="disabled" status="disabled" assertions="4"/>' +
    '<testcase name="failed" status="disabled"><failure/></testcase>' +
    '<testcase name="flaky" status="disabled"><flakyFailure/></testcase>' +
    '<testcase name="run" status="run"/>' +
    '<testcase name="other" status="custom"/>' +
    '<testcase name="ordinary"/>' +
    '<testcase name="skipped" status="notrun"><skipped/></testcase>' +
    '</testsuite>');
  assert.deepEqual(outcomes.map(o => o.status), ['skipped', 'failed', 'skipped', 'passed', 'passed', 'passed', 'skipped']);
});
