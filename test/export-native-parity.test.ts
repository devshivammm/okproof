import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJUnit } from '../src/junit.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const expected = [
  { id: '71.blue', verdict: 'met', level: 2, required: 2, title: 'blue present [okproof:71.blue]', status: 'passed', xray: 'PASSED' },
  { id: '71.orange', verdict: 'failed', level: 0, required: 2, title: 'orange present [okproof:71.orange]', status: 'failed', xray: 'FAILED' },
  { id: '71.missing', verdict: 'untested', level: 0, required: 2, title: '', status: '', xray: 'TODO' },
  { id: '71.trim', verdict: 'insufficient', level: 2, required: 3, title: 'trim blue [okproof:71.trim]', status: 'passed', xray: 'FAILED' },
  { id: '71.label', verdict: 'unproven', level: 1, required: 2, title: 'palette label [okproof:71.label]', status: 'passed', xray: 'FAILED' },
];
type Criterion = { id: string; verdict: string; level: number; required: number; tests: number };
const verdictRow = (c: Criterion) => [c.id, c.verdict, c.level, c.required, c.tests];

test('native ledger exports preserve criterion verdicts even when the native test passed', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-native-export-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await mkdir(join(cwd, 'test'));
  const proofPath = join(cwd, '.okproof', '71.md');
  const proof = '## #71 Palette\n- [ ] {#blue} Blue present.\n- [ ] {#orange} Orange present.\n- [ ] {#missing} Green present.\n- [ ] {#trim E3} Trim blue.\n- [ ] {#label} Palette label present.\n';
  await writeFile(proofPath, proof);
  await writeFile(join(cwd, 'test', 'palette.test.mjs'), `
import { test } from 'node:test';
import assert from 'node:assert/strict';
test('blue present [okproof:71.blue]', () => assert.ok(['blue'].includes('blue')));
test('orange present [okproof:71.orange]', () => assert.ok(['blue'].includes('orange')));
test('trim blue [okproof:71.trim]', () => assert.equal(' blue '.trim(), 'blue'));
test('palette label [okproof:71.label]', () => { String('blue'); });
`);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  const native = run('--test', '--test-reporter=junit', 'test/palette.test.mjs');
  assert.equal(native.status, 1, native.stdout + native.stderr);
  assert.deepEqual(parseJUnit(native.stdout).map(outcome => [outcome.title, outcome.status, outcome.assertions]),
    expected.filter(c => c.title).map(c => [c.title, c.status, undefined]));
  const reportPath = join(cwd, 'native.xml');
  await writeFile(reportPath, native.stdout);
  const policy = ['--strict-assertions', '--lint', '--tests', 'test'];
  const gated = run(cli, 'gate', '--results', 'native.xml', ...policy, '--json');
  assert.equal(gated.status, 1, gated.stderr);
  const gate = JSON.parse(gated.stdout);
  assert.equal(gate.ok, false);
  const expectedVerdicts = expected.map(c => [c.id, c.verdict, c.level, c.required, c.title ? 1 : 0]);
  assert.deepEqual(gate.dirs[0].ledgers[0].criteria.map(verdictRow), expectedVerdicts);
  const ingest = run(cli, 'ingest', 'native.xml', ...policy);
  assert.equal(ingest.status, 0, ingest.stderr);
  const ledgerPath = join(cwd, '.okproof', 'ledger-71.json');
  const saved = await readFile(ledgerPath, 'utf8');
  const ledger = JSON.parse(saved);
  assert.equal(ledger.proven, false);
  assert.deepEqual(ledger.entries.map((c: Omit<Criterion, 'tests'> & { tests: unknown[] }) =>
    [c.id, c.verdict, c.level, c.required, c.tests.length]), expectedVerdicts);

  const xray = run(cli, 'export', '--format', 'xray', '.okproof');
  assert.equal(xray.status, 0, xray.stderr);
  const xrayRows = JSON.parse(xray.stdout).tests.map((c: { testInfo: { definition: string }; status: string; comment: string }) =>
    [c.testInfo.definition, c.status, c.comment]);
  assert.deepEqual(xrayRows, expected.map(c => [
    'okproof:' + c.id,
    c.xray,
    'okproof verdict: ' + c.verdict + ', evidence E' + c.level + ' of E' + c.required +
      (c.title ? '; tests: ' + c.title + ' (' + c.status + ')' : ''),
  ]));

  const csv = run(cli, 'export', '--format', 'csv', '.okproof');
  assert.equal(csv.status, 0, csv.stderr);
  const [header, ...rows] = csv.stdout.trimEnd().split(/\r?\n/);
  assert.equal(header, 'run,issue,issue_title,criterion,criterion_text,verdict,level,required,test,test_status,test_file,evidence,commit,run_at');
  // These fixed neutral fields have no quotes or line breaks; ignore the variable path and timing fields.
  const csvRows = rows.map(row => {
    const cells = /^"[^"]*","71","Palette","(71\.\w+)","[^"]*","([a-z-]+)","(E\d)","(E\d)","([^"]*)","([^"]*)",/.exec(row);
    assert.ok(cells, 'CSV contains the expected neutral criterion and test fields');
    return cells.slice(1);
  });
  assert.deepEqual(csvRows, expected.map(c => [c.id, c.verdict, 'E' + c.level, 'E' + c.required, c.title, c.status]));

  const stats = run(cli, 'export', '--format', 'stats', '.okproof');
  assert.equal(stats.status, 0, stats.stderr);
  assert.deepEqual(JSON.parse(stats.stdout), {
    schema: 'okproof/stats', schemaVersion: 1,
    groups: [{
      group: '.okproof', ledgers: 1, criteria: 5, met: 1, rate: 20, proven: 0,
      byVerdict: { met: 1, failed: 1, untested: 1, insufficient: 1, unproven: 1 },
    }],
  });
  assert.equal(await readFile(ledgerPath, 'utf8'), saved);
  assert.equal(await readFile(proofPath, 'utf8'), proof);
  assert.equal(await readFile(reportPath, 'utf8'), native.stdout);
});
