import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { parseJUnit } from '../src/junit.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const failure = 'a tagged test failed; fix the code (not the criterion) and re-run';
const skipped = 'a tagged test was skipped; run the skipped test to collect evidence';
const omitted = 'no passing test claims it; write one and tag its title';
const cases = [
  { id: '71.pass', verdict: 'met', level: 2, tests: 1, action: '' },
  { id: '71.skip', verdict: 'failed', level: 0, tests: 1, action: skipped },
  { id: '71.failure', verdict: 'failed', level: 0, tests: 1, action: failure },
  { id: '71.mixed', verdict: 'failed', level: 0, tests: 2, action: failure },
  { id: '71.omitted', verdict: 'untested', level: 0, tests: 0, action: omitted },
  { id: '71.sibling', verdict: 'failed', level: 0, tests: 2, action: skipped },
  { id: '71.plural', verdict: 'failed', level: 0, tests: 2, action: 'tagged tests were skipped; run the skipped tests to collect evidence' },
];

test('MCP status directs skipped-only evidence to execution, not a code fix, for fresh and saved native results', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-mcp-skipped-action-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  const proofPath = join(cwd, '.okproof', '71.md');
  const proof = '## #71 Palette\n- [ ] {#pass} Blue present.\n- [ ] {#skip} Green present.\n- [ ] {#failure} Orange present.\n- [ ] {#mixed} Select shape.\n- [ ] {#omitted} Measure width.\n- [ ] {#sibling} Preserve label.\n- [ ] {#plural} Select two tones.\n';
  await writeFile(proofPath, proof);
  await writeFile(join(cwd, 'palette.test.mjs'), `
import { test } from 'node:test';
import assert from 'node:assert/strict';
test('blue present [okproof:71.pass]', () => assert.ok(['blue'].includes('blue')));
test.skip('green present [okproof:71.skip]', () => assert.ok(['green'].includes('green')));
test('orange present [okproof:71.failure]', () => assert.ok(['blue'].includes('orange')));
test.skip('shape label [okproof:71.mixed]', () => assert.equal('round', 'round'));
test('shape chosen [okproof:71.mixed]', () => assert.equal('square', 'round'));
test('label present [okproof:71.sibling]', () => assert.equal('blue'.length, 4));
test.skip('label trimmed [okproof:71.sibling]', () => assert.equal(' blue '.trim(), 'blue'));
test.skip('bright tone [okproof:71.plural]', () => assert.equal('yellow', 'yellow'));
test.skip('dark tone [okproof:71.plural]', () => assert.equal('navy', 'navy'));
`);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const native = run('--test', '--test-reporter=junit', 'palette.test.mjs');
  assert.equal(native.status, 1, native.stdout + native.stderr);
  assert.deepEqual(parseJUnit(native.stdout).map(o => o.status), [
    'passed', 'skipped', 'failed', 'skipped', 'failed', 'passed', 'skipped', 'skipped', 'skipped',
  ]);
  const reportPath = join(cwd, 'results.xml');
  await writeFile(reportPath, native.stdout);
  const gate = run(cli, 'gate', '--results', 'results.xml', '--json');
  assert.equal(gate.status, 1, gate.stderr);
  const receipt = JSON.parse(gate.stdout);
  assert.equal(receipt.ok, false);
  assert.deepEqual(receipt.dirs[0].ledgers[0].criteria.map((c: { id: string; verdict: string; level: number; tests: number }) =>
    [c.id, c.verdict, c.level, c.tests]), cases.map(c => [c.id, c.verdict, c.level, c.tests]));

  // An ordinary local ingest writes the saved ledger. MCP calls below are read-only.
  const ingest = run(cli, 'ingest', 'results.xml');
  assert.equal(ingest.status, 0, ingest.stderr);
  const ledgerPath = join(cwd, '.okproof', 'ledger-71.json');
  const saved = await readFile(ledgerPath, 'utf8');

  function status(args: Record<string, unknown>) {
    const input = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'okproof_status', arguments: args } },
    ].map(message => JSON.stringify(message)).join('\n') + '\n';
    const r = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env, encoding: 'utf8', input, timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    const result = r.stdout.trim().split('\n').map(line => JSON.parse(line)).find(message => message.id === 2)?.result;
    assert.ok(result && !result.isError);
    return result.content[0].text as string;
  }
  for (const source of [{ results: 'results.xml' }, {}]) {
    const body = JSON.parse(status({ ...source, json: true }));
    assert.equal(body.done, false);
    assert.equal(body.met, 1);
    assert.equal(body.total, cases.length);
    assert.deepEqual(body.todo.map((item: { id: string; verdict: string; action: string; tag: string }) =>
      [item.id, item.verdict, item.action, item.tag]), cases.filter(c => c.action).map(c =>
      [c.id, c.verdict, c.action, '[okproof:' + c.id + ']']));
    const text = status(source);
    const next = text.split('Next steps:')[1]?.split('Raise the evidence')[0] ?? '';
    for (const c of cases.filter(c => c.action)) {
      const line = next.split('\n').find(line => line.startsWith('- ' + c.id + ' (' + c.verdict + ')'));
      assert.ok(line && line.includes(c.action), 'action for ' + c.id);
    }
  }
  assert.equal(await readFile(ledgerPath, 'utf8'), saved);
  assert.equal(await readFile(proofPath, 'utf8'), proof);
  assert.equal(await readFile(reportPath, 'utf8'), native.stdout);
});
