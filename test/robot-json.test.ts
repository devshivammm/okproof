import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseRobotJson } from '../src/robot-json.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = (name: string) => readFileSync(new URL(`../../test/fixtures/robot-json/${name}.json`, import.meta.url), 'utf8');

test('native Robot reports preserve terminal results and meaningful test tags [okproof:159.1]', () => {
  const native = parseRobotJson(fixture('native'));
  assert.equal(native.meta.testcases, 2);
  assert.deepEqual(native.outcomes.map((row) => row.status), ['passed', 'passed']);
  assert.equal(native.outcomes[0]?.suite, 'Suites > Nested > Labels');
  assert.equal(native.outcomes[0]?.file, 'suites/nested/labels.robot');
  assert.deepEqual(native.outcomes[0]?.robotTags, ['neutral', 'okproof:41.alpha']);
  assert.ok(native.outcomes.every((row) => row.assertions === undefined && row.retryHistory === undefined));
  assert.deepEqual(parseRobotJson(fixture('skipped')).outcomes.map((row) => row.status), ['passed', 'skipped']);
  assert.deepEqual(parseRobotJson(fixture('setup')).outcomes[1]?.failureDiagnostic,
    { kind: 'setup', source: 'robot.setup.status', marker: 'FAIL' });
  assert.throws(() => parseRobotJson(fixture('stopped')), /stopped early/);
  assert.throws(() => parseRobotJson(fixture('merged')), /Rebot/);
  const corrupt = JSON.parse(fixture('native'));
  corrupt.statistics.total.pass = 3;
  assert.throws(() => parseRobotJson(JSON.stringify(corrupt)), /disagree/);
  assert.throws(() => parseRobotJson(fixture('native').slice(0, -100)), /malformed JSON/);
  assert.throws(() => parseRobotJson(fixture('native').replace('Robot 7.3.2', 'Robot 7.3.3')), /7\.3\.2/);
});

test('installed CLI explicitly loads native Robot reports and keeps incomplete evidence blocked [okproof:159.2]', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-robot-json-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof', '41.md'), '## #41 Normalize labels\n- [ ] {#alpha} Lowercase a label\n- [ ] {#beta} Keep labels unique\n');
  for (const name of ['native', 'failed', 'stopped', 'skipped', 'filtered', 'setup', 'retry', 'merged']) {
    writeFileSync(join(cwd, name + '.json'), fixture(name));
  }
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, env: cleanEnv(), encoding: 'utf8', timeout: 10_000 });
  const gate = (name: string, ...args: string[]) => run('gate', '--json', '--format', 'robot-json', '--results', name + '.json', ...args);
  for (const [name, code] of [['native', 0], ['skipped', 1], ['filtered', 1], ['failed', 1], ['setup', 1], ['stopped', 2], ['merged', 2]] as const) {
    const result = gate(name);
    assert.equal(result.status, code, `${name}: ${result.stdout}${result.stderr}`);
  }
  const strict = gate('native', '--strict-assertions');
  assert.equal(strict.status, 1, strict.stderr);
  assert.match(strict.stdout, /"verdict":"unproven"/);
  const partial = gate('filtered', '--baseline', 'native.json');
  assert.equal(partial.status, 1, partial.stderr);
  assert.match(partial.stdout, /"verdict":"partial"/);
  const finalOnly = gate('retry');
  assert.equal(finalOnly.status, 0, finalOnly.stdout + finalOnly.stderr);
  assert.match(finalOnly.stderr, /retry history are unknown/);
  assert.equal(gate('retry', '--strict-assertions').status, 1);
  const retry = gate('retry', '--results', 'failed.json');
  assert.equal(retry.status, 2);
  assert.match(retry.stdout, /exactly one report/);
  const ingest = run('ingest', 'native.json', '--format', 'robot-json');
  assert.equal(ingest.status, 0, ingest.stderr);
  assert.equal(run('gate', '--json').status, 0);
});
