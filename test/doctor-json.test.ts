import { cleanEnv } from './helpers/clean-env.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/doctor.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = new URL('../../test/fixtures/doctor-v1-offline.json', import.meta.url);

function command(cwd: string, args: string[]) {
  const result = spawnSync(process.execPath, [cli, 'doctor', ...args], {
    cwd, encoding: 'utf8', timeout: 30_000,
    // This fixture describes setup without the optional configured-browser diagnostic.
    env: cleanEnv({ GITHUB_TOKEN: '', GH_TOKEN: '', GITHUB_API_URL: '', OKPROOF_CHROME: undefined }),
  });
  assert.ifError(result.error);
  return result;
}

test('doctor JSON v1 has a stable shape, one document and parity with text output', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'doctor-json-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const args = ['--no-network'];
  const json = command(cwd, [...args, '--json']);
  const plain = command(cwd, args);
  assert.equal(json.status, plain.status);
  assert.equal(json.status, 1);
  assert.equal(json.stderr, '');
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(parsed, JSON.parse(await readFile(fixture, 'utf8')));
  assert.deepEqual(parsed.checks.map((check: { message: string }) => check.message),
    plain.stdout.trimEnd().split(/\r?\n/).slice(0, -1).map(line => line.slice(6)));
  assert.match(command(cwd, ['--help']).stdout, /doctor .*\[--json\]/);

  await mkdir(join(cwd, '.github', 'workflows'), { recursive: true });
  await writeFile(join(cwd, '.github', 'CODEOWNERS'), '/.okproof/ @team\n');
  await writeFile(join(cwd, '.gitignore'), '.okproof/ledger-*\n');
  await writeFile(join(cwd, '.github', 'workflows', 'okproof.yml'), [
    'on:',
    '  pull_request:',
    '    types: [opened, synchronize, reopened]',
    'jobs:',
    '  prove:',
    '    steps:',
    '      - uses: okproof/okproof@v0',
    '        with:',
    '          results: junit.xml',
    '',
  ].join('\n'));
  const warning = command(cwd, ['--json', ...args]);
  assert.equal(warning.status, 0, warning.stderr);
  const output = JSON.parse(warning.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.checks.find((c: { id: string }) => c.id === 'workflow-checks').category, 'permissions');
  assert.equal(output.checks.find((c: { id: string }) => c.id === 'workflow-labeled').category, 'configuration');
  assert.equal(output.checks.find((c: { id: string }) => c.id === 'codeowners').remediation, null);
  assert.equal(output.checks.find((c: { id: string }) => c.id === 'github').status, 'skipped');
});

test('doctor diagnostics separate denied access and unavailable network, without exposing the token', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'doctor-json-network-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const token = 'sentinel-not-a-real-token';
  const denied = await runDoctor({
    cwd, repo: 'o/r', token,
    fetchImpl: async () => new Response('{"message":"Bad credentials"}', { status: 401 }),
  });
  const deniedCheck = denied.checks.find(c => c.id === 'github');
  assert.equal(deniedCheck?.category, 'permissions');
  assert.equal(deniedCheck?.status, 'unavailable');

  const throttled = await runDoctor({
    cwd, repo: 'o/r', token,
    fetchImpl: async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 }),
  });
  const throttledCheck = throttled.checks.find(c => c.id === 'github');
  assert.equal(throttledCheck?.category, 'network');
  assert.equal(throttledCheck?.status, 'unavailable');

  const partial = await runDoctor({
    cwd, repo: 'o/r', token,
    fetchImpl: async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/repos/o/r') return Response.json({ default_branch: 'main' });
      if (path.includes('/rules/branches/')) {
        return Response.json([{ type: 'pull_request', parameters: { require_code_owner_review: true } }]);
      }
      return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
    },
  });
  assert.equal(partial.checks.find(c => c.id === 'codeowner-review')?.status, 'passed');
  const required = partial.checks.find(c => c.id === 'required-check');
  assert.equal(required?.level, 'warn');
  assert.equal(required?.category, 'permissions');
  assert.equal(required?.status, 'unavailable');
  const unavailable = await runDoctor({
    cwd, repo: 'o/r', token,
    fetchImpl: async () => { throw new Error(`Network is down: ${token}`); },
  });
  const unavailableCheck = unavailable.checks.find(c => c.id === 'github');
  assert.equal(unavailableCheck?.category, 'network');
  assert.equal(unavailableCheck?.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(unavailable), /sentinel-not-a-real-token/);
});
