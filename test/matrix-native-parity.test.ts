import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { cleanEnv } from './helpers/clean-env.js';
import { parseJUnit } from '../src/junit.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
type Criterion = { id: string; verdict: string; level: number; required: number };
const tuple = (c: Criterion) => [c.id, c.verdict, c.level, c.required];

// Capture only the fixed neutral fixture IDs and verdict text in generated matrix rows.
function displayedRows(html: string): Array<[string, string]> {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap(row => {
    const cells = [...row[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
    const id = /(?:^|>)\s*(71\.\w+)\s*(?:<|$)/.exec(cells[0]?.[1] ?? '')?.[1];
    if (id === undefined) return [];
    const verdict = /(?:^|>)\s*([a-z-]+)\s*(?:<|$)/.exec(cells[2]?.[1] ?? '')?.[1];
    assert.ok(verdict, 'criterion row displays a verdict');
    return [[id, verdict]];
  });
}

test('native JUnit matrix agrees with gate verdicts, preserves order and gives consistent diagnostic outputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-native-matrix-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The report consumer is separate from the runner checkout: source lint cannot fill unknown counts.
  const producer = join(root, 'producer');
  const consumer = join(root, 'consumer');
  await mkdir(producer);
  await mkdir(join(consumer, '.okproof'), { recursive: true });
  await writeFile(join(producer, 'palette.test.mjs'), `
import { test } from 'node:test';
import assert from 'node:assert/strict';
test('blue present [okproof:71.blue]', () => assert.ok(['blue'].includes('blue')));
test('orange present [okproof:71.orange]', () => assert.ok(['blue'].includes('orange')));
test('yellow present [okproof:71.yellow]', () => assert.ok(['blue'].includes('yellow')));
test('trim blue [okproof:71.trim]', () => assert.equal(' blue '.trim(), 'blue'));
test('purple present [okproof:71.purple]', { skip: true }, () => assert.ok(['blue'].includes('purple')));
`);
  await writeFile(join(consumer, '.okproof/71.md'), [
    '## #71 Palette',
    '- [ ] {#blue} Blue present.',
    '- [ ] {#orange} Orange present.',
    '- [ ] {#missing} Green present.',
    '- [ ] {#yellow} Yellow present.',
    '- [ ] {#trim E3} Trim blue.',
    '- [ ] {#other} Red present.',
    '- [ ] {#purple} Purple present.',
    '',
  ].join('\n'));
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'palette.test.mjs'], {
    cwd: producer, env, encoding: 'utf8',
  });
  assert.equal(native.status, 1, native.stderr);
  assert.deepEqual(parseJUnit(native.stdout).map(o => [o.title, o.status, o.assertions]), [
    ['blue present [okproof:71.blue]', 'passed', undefined],
    ['orange present [okproof:71.orange]', 'failed', undefined],
    ['yellow present [okproof:71.yellow]', 'failed', undefined],
    ['trim blue [okproof:71.trim]', 'passed', undefined],
    ['purple present [okproof:71.purple]', 'skipped', undefined],
  ]);
  await writeFile(join(consumer, 'junit.xml'), native.stdout);
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd: consumer, env, encoding: 'utf8',
  });
  for (const strict of [false, true]) {
    const args = ['--results', 'junit.xml', ...(strict ? ['--strict-assertions'] : [])];
    const expected = [
      ['71.orange', 'failed', 0, 2],
      ['71.yellow', 'failed', 0, 2],
      ['71.purple', 'failed', 0, 2],
      ...(strict ? [['71.blue', 'unproven', 1, 2], ['71.trim', 'unproven', 1, 3]] : []),
      ['71.missing', 'untested', 0, 2],
      ['71.other', 'untested', 0, 2],
      ...(strict ? [] : [['71.trim', 'insufficient', 2, 3], ['71.blue', 'met', 2, 2]]),
    ];
    const gateResult = run('gate', ...args, '--json');
    assert.equal(gateResult.status, 1, gateResult.stderr);
    const gate = JSON.parse(gateResult.stdout);
    assert.equal(gate.ok, false);
    const matrixResult = run('matrix', ...args, '--json');
    assert.equal(matrixResult.status, 1, matrixResult.stderr);
    const matrix = JSON.parse(matrixResult.stdout);
    assert.equal(matrix.ok, false);
    assert.deepEqual(matrix.summary, strict
      ? { criteria: 7, met: 0, unmet: 7, byVerdict: { failed: 3, unproven: 2, untested: 2 } }
      : { criteria: 7, met: 1, unmet: 6, byVerdict: { failed: 3, untested: 2, insufficient: 1 } });
    assert.deepEqual(matrix.issues.map((i: { issue: string }) => i.issue), ['71']);
    assert.deepEqual(matrix.issues[0].criteria.map(tuple), expected, 'urgency order and equal-rank proof order');
    const gateRows = gate.dirs.flatMap((d: { ledgers: Array<{ criteria: Criterion[] }> }) =>
      d.ledgers.flatMap(l => l.criteria.map(tuple)));
    assert.deepEqual(gateRows.sort(), [...expected].sort(), 'all IDs, verdicts and evidence levels agree with gate');

    const reportOnly = run('matrix', ...args, '--json', '--report-only');
    assert.equal(reportOnly.status, 0, reportOnly.stderr);
    assert.equal(reportOnly.stdout, matrixResult.stdout, 'report-only changes the exit code, not the diagnostic');

    const html = join(consumer, strict ? 'strict.html' : 'compat.html');
    const text = run('matrix', ...args, '--html', html);
    assert.equal(text.status, 1, text.stderr);
    const expectedDisplay = expected.map(([id, verdict]) => [id, verdict]);
    const textRows = [...text.stdout.matchAll(/^  (?:ok  |FAIL) (71\.\w+)  (\S+)/gm)]
      .map(row => [row[1], row[2]]);
    assert.deepEqual(textRows, expectedDisplay);
    assert.deepEqual(displayedRows(await readFile(html, 'utf8')), expectedDisplay);
  }
  assert.equal(await readFile(join(consumer, 'junit.xml'), 'utf8'), native.stdout);
});
