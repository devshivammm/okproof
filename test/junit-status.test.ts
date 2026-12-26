import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJUnit } from '../src/junit.js';
import { streamResultsFile } from '../src/results-stream.js';
import { cleanEnv } from './helpers/clean-env.js';

const fixture = fileURLToPath(new URL('../../test/fixtures/runners/googletest-status/', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('native GoogleTest suppressed case never proves an explicitly mapped criterion until actually enabled', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-gtest-status-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.okproof'));
  await writeFile(join(cwd, '.okproof', '19.md'), '## #19 Arithmetic\n- [ ] {#second} Second addition\n');
  // GoogleTest identifiers cannot contain the inline criterion tag; use a unique reported title.
  await writeFile(join(cwd, '.okproof', 'mapping.json'), JSON.stringify({ '19.second': ['DISABLED_SecondAddition'] }));
  for (const [scenario, status, expectedExit, verdict] of [
    ['default', 'skipped', 1, 'failed'],
    ['enabled', 'passed', 0, 'met'],
  ] as const) {
    const file = join(fixture, scenario + '.xml');
    const xml = await readFile(file, 'utf8');
    const buffered = parseJUnit(xml);
    assert.deepEqual(buffered.map(r => r.status), ['passed', status]);
    for (const chunk of [1, 5, 64]) {
      const streamed = await streamResultsFile(file, 'junit', chunk);
      assert.deepEqual(streamed.outcomes, buffered);
      assert.equal(streamed.meta.testcases, 2);
    }
    const result = spawnSync(process.execPath, [cli, 'gate', '--results', file, '--json'], { cwd, env: cleanEnv(), timeout: 30_000, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, expectedExit, result.stdout + result.stderr);
    const json = JSON.parse(result.stdout);
    assert.equal(json.dirs[0].ledgers[0].criteria[0].verdict, verdict);
  }
});

test('explicit JUnit nonexecution attributes fail closed without changing ordinary or failure statuses', () => {
  const rows = parseJUnit('<testsuite>' +
    '<testcase name="notrun" status="notrun" assertions="2"/>' +
    '<testcase name="skipped" status="skipped" assertions="2"/>' +
    '<testcase name="disabled" status="disabled" assertions="2"/>' +
    '<testcase name="conflicting" status="notrun"><failure/></testcase>' +
    '<testcase name="run" status="run" result="completed"/>' +
    '<testcase name="custom" status="custom"/>' +
    '<testcase name="ordinary"/>' +
    '</testsuite>');
  assert.deepEqual(rows.map(row => row.status), ['skipped', 'skipped', 'skipped', 'failed', 'passed', 'passed', 'passed']);
});
