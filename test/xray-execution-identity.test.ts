import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { toXray } from '../src/export.js';
import type { ReportRun } from '../src/report.js';

function run(issue: string, revision: string | undefined, status: 'passed' | 'failed'): ReportRun {
  const proof = parseProof(`## #${issue} Numeric sequence\n- [ ] {#sum} The sequence sums to six.\n`);
  const ledger = buildLedger(proof, [{ title: `sequence sum [okproof:${issue}.sum]`, status, assertions: 1 }]);
  return { label: `run/ledger-${issue}.json`, ledger: { ...ledger, run: revision ? { commit: revision } : {} } };
}
const a = 'a'.repeat(40); const b = 'b'.repeat(40);
const first = run('37', a, 'passed');
const other = run('38', a, 'failed');

test('Xray one execution rejects mixed revision and duplicate definitions, preserves same revision multi-issue', () => {
  assert.throws(() => toXray([first, run('38', b, 'failed')]), /mixed.*revision/i);
  assert.throws(() => toXray([first, run('38', undefined, 'failed')]), /revision.*missing|missing.*revision/i);
  assert.throws(() => toXray([first, run('37', a, 'failed')]), /duplicate.*criterion/i);
  const valid = toXray([first, other], 'DEMO-{issue}') as { info: { revision: string }; tests: Array<{ testInfo: { requirementKeys: string[] }; status: string }> };
  assert.equal(valid.info.revision, a);
  assert.deepEqual(valid.tests.map(t => t.status), ['PASSED', 'FAILED']);
  assert.deepEqual(valid.tests.map(t => t.testInfo.requirementKeys), [['DEMO-37'], ['DEMO-38']]);
  const unknown = toXray([run('37', undefined, 'passed'), run('38', undefined, 'failed')]) as { info: { revision?: string } };
  assert.equal(unknown.info.revision, undefined);
});

test('Xray CLI refuses ambiguous execution with no JSON and does not replace an existing file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-xray-identity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const one = join(root, 'ledger-37.json'); const two = join(root, 'ledger-38.json');
  const output = join(root, 'export.json');
  await writeFile(one, JSON.stringify(first.ledger));
  await writeFile(two, JSON.stringify(run('38', b, 'failed').ledger));
  await writeFile(output, 'prior export\n');
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const execute = (format: string, ...args: string[]) => spawnSync(process.execPath, [cli, 'export', '--format', format, ...args], { encoding: 'utf8' });
  const invalid = execute('xray', '--out', output, one, two);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /revision.*separate|separate.*revision/i);
  assert.equal(await readFile(output, 'utf8'), 'prior export\n');
  const stats = execute('stats', one, two);
  assert.equal(stats.status, 0, stats.stderr);
  const single = execute('xray', one);
  assert.equal(single.status, 0, single.stderr);
  assert.equal(JSON.parse(single.stdout).info.revision, a);
});
