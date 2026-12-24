import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { explainCriterion, type Explained } from '../src/explain.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const env = cleanEnv({ OKPROOF_STRICT_ASSERTIONS: '1', OKPROOF_NO_COMMENT: '1', NODE_TEST_CONTEXT: undefined });
const id = '17.length';
const original = '## #17 Color tokens\n- [ ] {#length} The token contains at least four characters.\n';
const strict = original.replace('four', 'six');
const nativeTest = (minimum: number) => `import { test } from 'node:test';
import assert from 'node:assert/strict';
const token = ['b', 'l', 'u', 'e'].join('');
test('token length [okproof:17.length]', () => { assert.ok(token.length >= ${minimum}); });
`;

function node(cwd: string, args: string[], expected: number, input?: string) {
  const r = spawnSync(process.execPath, args, { cwd, env, input, encoding: 'utf8', timeout: 30_000 });
  assert.ifError(r.error);
  assert.equal(r.status, expected, `${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r;
}
function command(cwd: string, args: string[], expected = 0) {
  return node(cwd, [cli, ...args], expected);
}
function mcp(cwd: string, name: string, args: Record<string, unknown>) {
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
  ];
  const r = node(cwd, [cli, 'mcp'], 0, requests.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const result = r.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((x) => x.id === 2)?.result;
  assert.ok(result && !result.isError, r.stdout);
  return result.content[0].text as string;
}
function explain(cwd: string, extra: string[] = []): Explained {
  return JSON.parse(command(cwd, ['explain', id, '--json', ...extra]).stdout);
}

test('real saved evidence is not the current verdict after the proof changes, in CLI and MCP', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-explain-stale-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, '.okproof');
  await mkdir(dir);
  const proof = join(dir, '17.md');
  const tests = join(cwd, 'token.test.mjs');
  await writeFile(proof, original);
  await writeFile(tests, nativeTest(4));
  const passed = node(cwd, ['--test', '--test-reporter=junit', 'token.test.mjs'], 0).stdout;
  assert.match(passed, /token length \[okproof:17\.length\]/);
  await writeFile(join(cwd, 'pass.xml'), passed);
  command(cwd, ['ingest', 'pass.xml', '--strict-assertions', '--lint']);
  const validGate = command(cwd, ['gate', '--strict-assertions']);
  assert.match(validGate.stdout, /1\/1 criteria met/);
  assert.match(validGate.stderr, /UNTRUSTED ledger/);
  const valid = explain(cwd);
  assert.equal(valid.source, 'committed-ledger');
  assert.equal(valid.verdict, 'met');
  assert.equal(valid.level, 2);
  assert.equal(valid.tests.length, 1);
  assert.match(command(cwd, ['explain', id]).stdout, /committed ledger file, which may be stale or hand-written/);
  assert.match(mcp(cwd, 'okproof_explain', { id }), /verdict: met/i);
  assert.match(mcp(cwd, 'okproof_status', {}), /^Done:/);

  await writeFile(proof, strict);
  const staleGate = command(cwd, ['gate', '--strict-assertions'], 1);
  assert.match(staleGate.stderr + staleGate.stdout, /STALE:.*edited 17\.length/);
  assert.match(mcp(cwd, 'okproof_status', {}), /^Not done: 0 of 1 criteria proven/);
  const stale = explain(cwd);
  assert.equal(stale.schemaVersion, valid.schemaVersion);
  assert.equal(stale.command, 'explain');
  assert.equal(stale.id, id);
  assert.equal(stale.issue, '17');
  assert.match(stale.text, /six characters/);
  assert.equal(stale.source, 'committed-ledger');
  assert.equal(stale.verdict, 'unknown', 'a known-stale saved verdict cannot prove edited text');
  assert.equal(stale.level, undefined);
  assert.deepEqual(stale.tests, []);
  assert.deepEqual(stale.gaps, []);
  assert.match(stale.why, /current criterion is not proven/i);
  assert.match(stale.why, /re-run your tests.*rebuild the ledger/i);
  const cliText = command(cwd, ['explain', id]).stdout;
  const mcpText = mcp(cwd, 'okproof_explain', { id });
  for (const text of [cliText, mcpText]) {
    assert.match(text, /verdict: unknown/i);
    assert.match(text, /current criterion is not proven/i);
    assert.match(text, /committed ledger file, which may be stale or hand-written/);
    assert.doesNotMatch(text, /verdict: met/i);
    assert.doesNotMatch(text, /evidence E2\/E2/);
  }
  assert.ok(mcpText.endsWith(cliText.trimEnd()));

  await writeFile(tests, nativeTest(6));
  const failed = node(cwd, ['--test', '--test-reporter=junit', 'token.test.mjs'], 1).stdout;
  assert.match(failed, /assert\.ok\(token.length >= 6\)/);
  await writeFile(join(cwd, 'fresh.xml'), failed);
  const fresh = explain(cwd, ['--results', 'fresh.xml']);
  assert.equal(fresh.source, 'results');
  assert.equal(fresh.verdict, 'failed');
  assert.equal(fresh.tests.length, 1);
  assert.match(mcp(cwd, 'okproof_explain', { id, results: 'fresh.xml' }), /verdict: failed/i);

  // An added criterion also invalidates the entire saved ledger, even when this row's text did not change.
  await writeFile(proof, original + '- [ ] {#shade} The token identifies a shade.\n');
  const other = await explainCriterion({ id, dirs: [dir], results: [], json: true });
  assert.ok(other.ok);
  const staleOther: Explained = JSON.parse(other.lines[0]!);
  assert.equal(staleOther.verdict, 'unknown');
  assert.match(staleOther.why, /added 17\.shade/);
});
