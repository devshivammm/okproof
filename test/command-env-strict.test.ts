import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runShell } from '../src/worktree.js';
import { cleanEnv } from './helpers/clean-env.js';
import { verifyFindings, type ReviewFinding } from '../src/verify-findings.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const INPUTS = {
  OKPROOF_COMMAND_ENV: 'strict',
  OKPROOF_COMMAND_ENV_ALLOW: 'OKPROOF_TEST_VISIBLE,OKPROOF_TEST_API_KEY',
  OKPROOF_INHERIT_ENV: undefined,
  OKPROOF_TEST_VISIBLE: 'fixture-allowed',
  OKPROOF_TEST_API_KEY: 'fixture-explicit',
  OKPROOF_TEST_ORDINARY: 'fixture-ordinary',
  HOME: '/fixture-home',
  OKPROOF_SIDE: 'fixture-fake-side',
};
const SHOW = 'node -e "console.log(JSON.stringify([process.env.OKPROOF_TEST_VISIBLE,process.env.OKPROOF_TEST_API_KEY,process.env.OKPROOF_TEST_ORDINARY,process.env.HOME,process.env.OKPROOF_SIDE]))"';

async function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(entries)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };
  apply(values);
  try { return await run(); } finally { apply(before); }
}

test('strict worktree execution keeps only exact approved names and engine-controlled side', async () => {
  await withEnv(INPUTS, async () => {
    const result = await runShell(SHOW, process.cwd(), 'base', 30000);
    assert.equal(result.exitCode, 0, result.outputTail);
    assert.deepEqual(JSON.parse(result.outputTail), ['fixture-allowed', 'fixture-explicit', null, null, 'base']);
  });
});

test('strict plus full inheritance and malformed exact allowlist are refused before running child', async () => {
  await withEnv({ ...INPUTS, OKPROOF_INHERIT_ENV: '1' }, async () => {
    await assert.rejects(runShell('exit 19', process.cwd(), 'head', 30000), /strict.*inherit|inherit.*strict/i);
  });
  for (const bad of ['OKPROOF_TEST_*', 'OKPROOF_TEST_VISIBLE,,HOME', 'OKPROOF_SIDE', 'NAME=fixture-not-for-logs']) {
    await withEnv({ ...INPUTS, OKPROOF_COMMAND_ENV_ALLOW: bad }, async () => {
      await assert.rejects(runShell('exit 19', process.cwd(), 'head', 30000), e => {
        assert.match(String(e), /OKPROOF_COMMAND_ENV_ALLOW/);
        assert.doesNotMatch(String(e), /fixture-not-for-logs/);
        return true;
      });
    });
  }
});

const PROBE = 'node -e "process.exit(process.env.OKPROOF_TEST_ORDINARY ? 19 : process.env.OKPROOF_TEST_VISIBLE && process.env.OKPROOF_TEST_API_KEY && !process.env.HOME && !process.env.OKPROOF_SIDE ? 3 : 17)"';
const finding: ReviewFinding = { id: 'env', title: 'Boundary', claim: 'Synthetic environment probe', severity: 'high', repro: { command: PROBE } };

test('strict findings execution passes approved exact names, removes unrelated env and cannot inherit side', async () => {
  await withEnv(INPUTS, async () => {
    const result = await verifyFindings([finding], { allowCommands: true });
    assert.match(result[0]!.reason, /exit 3/);
  });
});

test('CLI findings conflict exits as usage error, without running the trusted test fixture command', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-strict-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'findings.json'), JSON.stringify([{ ...finding, repro: { command: 'node -e "require(\'fs\').writeFileSync(\'ran\',\'yes\')"' } }]));
  const run = spawnSync(process.execPath, [cli, 'verify-findings', 'findings.json', '--allow-commands'], {
    cwd, encoding: 'utf8', env: cleanEnv({ ...INPUTS, OKPROOF_INHERIT_ENV: '1' }), timeout: 30000,
  });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /strict.*inherit|inherit.*strict/i);
  assert.equal(existsSync(join(cwd, 'ran')), false);
});

test('real MCP findings command respects operator environment only and preserves dual command consent', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-strict-mcp-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'okproof_verify_findings', arguments: { findings: [finding], allow_commands: true } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'okproof_verify_findings', arguments: { findings: [finding] } } },
  ];
  const invoke = (enabled: boolean) => {
    const run = spawnSync(process.execPath, [cli, 'mcp', ...(enabled ? ['--allow-commands'] : [])], { cwd,
      env: cleanEnv(INPUTS), encoding: 'utf8', timeout: 30000, input: requests.map(x => JSON.stringify(x)).join('\n') + '\n' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim().split('\n').map(x => JSON.parse(x));
  };
  const replies = invoke(true);
  assert.match(replies.find(x => x.id === 2).result.content[0].text, /exit 3/);
  assert.match(replies.find(x => x.id === 3).result.content[0].text, /not run/);
  assert.match(invoke(false).find(x => x.id === 2).result.content[0].text, /allow_commands was ignored/);
});

test('portable strict allowlist uses exact POSIX names and rejects ambiguous Windows case aliases', async () => {
  const m = await import('../src/scrub-env.js') as unknown as { commandEnv?: (env: NodeJS.ProcessEnv, options: { windows: boolean }) => NodeJS.ProcessEnv };
  assert.equal(typeof m.commandEnv, 'function');
  const env = { OKPROOF_COMMAND_ENV: 'strict', OKPROOF_COMMAND_ENV_ALLOW: 'exact', PATH: '/bin', SystemRoot: 'C:\\Windows', TEMP: '/tmp', exact: 'yes', EXACT: 'no', NODE_OPTIONS: 'fixture', SSH_AUTH_SOCK: 'fixture', HOME: 'fixture' };
  const posix = m.commandEnv!(env, { windows: false });
  assert.deepEqual({ ...posix }, { PATH: '/bin', SystemRoot: 'C:\\Windows', TEMP: '/tmp', exact: 'yes' });
  assert.throws(() => m.commandEnv!(env, { windows: true }), /ambiguous/i);
  const win = m.commandEnv!({ okproof_command_env: 'strict', okproof_command_env_allow: 'exact', Path: 'bin', SYSTEMROOT: 'C:\\Windows', Exact: 'fixture' }, { windows: true });
  assert.deepEqual({ ...win }, { Path: 'bin', SYSTEMROOT: 'C:\\Windows', Exact: 'fixture' });
});
