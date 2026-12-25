import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SarifLog } from '../src/sarif.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const imports = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
const location = (uri: string, startLine: number) => ({ physicalLocation: {
  artifactLocation: { uri }, region: { startLine },
} });
type Result = SarifLog['runs'][number]['results'][number];
const fields = (r: Result) => ({
  rule: r.ruleId, severity: r.level, id: r.partialFingerprints['okproof/criterionId'], locations: r.locations,
  related: r.relatedLocations,
});

async function project(t: TestContext, issue: number, proof: string) {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-sarif-native-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, 'proofs'));
  await mkdir(join(cwd, 'test'));
  const proofPath = join(cwd, 'proofs', issue + '.md');
  const resultsPath = join(cwd, 'results.xml');
  await writeFile(proofPath, proof);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
  return {
    async native(source: string, expectedExit: number) {
      await writeFile(join(cwd, 'test', 'palette.test.mjs'), imports + source);
      const result = run('--test', '--test-reporter=junit', 'test/palette.test.mjs');
      assert.equal(result.status, expectedExit, result.stdout + result.stderr);
      await writeFile(resultsPath, result.stdout);
      return result.stdout;
    },
    async report(native: string, expectedExit: number, ...flags: string[]) {
      const r = run(cli, 'gate', '--dir', 'proofs', '--results', 'results.xml', '--sarif', 'proof.sarif', '--json', ...flags);
      assert.equal(r.status, expectedExit, r.stdout + r.stderr);
      assert.equal(JSON.parse(r.stdout).ok, expectedExit === 0);
      const log: SarifLog = JSON.parse(await readFile(join(cwd, 'proof.sarif'), 'utf8'));
      assert.equal(log.version, '2.1.0');
      assert.equal(log.runs.length, 1);
      assert.equal(log.runs[0]!.tool.driver.name, 'okproof');
      assert.equal(await readFile(proofPath, 'utf8'), proof);
      assert.equal(await readFile(resultsPath, 'utf8'), native);
      return log.runs[0]!;
    },
  };
}

test('native gate replaces SARIF failures and omissions with an empty report on recovery', async t => {
  const p = await project(t, 77, '## #77 Neutral palette checks\n- [ ] {#color} Trim color token to blue\n- [ ] {#shape} Select round shape\n- [ ] {#width} Measure token width\n');
  const blue = "test('trim color [okproof:77.color]', () => assert.equal(' blue '.trim(), 'blue'));\n";
  const width = "test('measure width [okproof:77.width]', () => assert.equal('blue'.length, 4));\n";
  for (const state of ['failure', 'omitted', 'complete'] as const) {
    const failed = state === 'failure';
    const omitted = state === 'omitted';
    const shape = "test('select shape [okproof:77.shape]', () => assert.equal(" +
      (failed ? "'square'" : "'round'") + ", 'round'));\n";
    const native = await p.native(blue + shape + (omitted ? '' : width), failed ? 1 : 0);
    const report = await p.report(native, state === 'complete' ? 0 : 1);
    const rule = failed ? 'okproof/failed' : 'okproof/untested';
    assert.deepEqual(report.results.map(fields), state === 'complete' ? [] : [{
      rule, severity: 'error', id: failed ? '77.shape' : '77.width',
      locations: [location('proofs/77.md', failed ? 3 : 4)], related: undefined,
    }], state);
    assert.deepEqual(report.tool.driver.rules.map(r => r.id), state === 'complete' ? [] : [rule], state);
  }
});

test('native SARIF reports exact unmet criterion fingerprints and related lint locations', async t => {
  const p = await project(t, 71, '## #71 Palette\n- [ ] {#blue} Blue present.\n- [ ] {#orange} Orange present.\n- [ ] {#missing} Green present.\n- [ ] {#trim E3} Trim blue.\n- [ ] {#label} Palette label present.\n');
  const native = await p.native(
    "test('blue present [okproof:71.blue]', () => assert.ok(['blue'].includes('blue')));\n" +
    "test('orange present [okproof:71.orange]', () => assert.ok(['blue'].includes('orange')));\n" +
    "test('trim blue [okproof:71.trim]', () => assert.equal(' blue '.trim(), 'blue'));\n" +
    "test('palette label [okproof:71.label]', () => { String('blue'); });\n", 1);
  const report = await p.report(native, 1, '--strict-assertions', '--lint', '--tests', 'test');
  const expected = [
    { id: '71.orange', verdict: 'failed', proof: 3, test: 4 },
    { id: '71.missing', verdict: 'untested', proof: 4 },
    { id: '71.trim', verdict: 'insufficient', proof: 5, test: 5 },
    { id: '71.label', verdict: 'unproven', proof: 6, test: 6 },
  ];
  assert.deepEqual(report.results.map(fields), expected.map(c => ({
    rule: 'okproof/' + c.verdict, severity: 'error', id: c.id, locations: [location('proofs/71.md', c.proof)],
    related: c.test === undefined ? undefined : [{
      id: 1, message: { text: 'claiming test' }, ...location('test/palette.test.mjs', c.test),
    }],
  })));
  assert.deepEqual(report.tool.driver.rules.map(r => r.id), expected.map(c => 'okproof/' + c.verdict).sort());
});
