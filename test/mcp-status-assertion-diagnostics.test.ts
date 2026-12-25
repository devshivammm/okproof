import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';

test('strict MCP status distinguishes a native unknown count from a recorded zero without altering verdicts', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-status-color-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof', '7.md'), '## #7 Palette\n- [ ] Read a blue token\n');
  writeFileSync(join(cwd, 'color.test.mjs'), `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('Blue token [okproof:7.1]', () => assert.equal(['blue'][0], 'blue'));\n`);
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_STRICT_ASSERTIONS: '1' });
  const native = spawnSync(process.execPath, ['--test','--test-reporter=junit','color.test.mjs'], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(native.status, 0, native.stderr);
  assert.doesNotMatch(native.stdout, /\bassertions=/);
  writeFileSync(join(cwd, 'unknown.xml'), native.stdout);
  // A separate ordinary XML fixture explicitly records zero; the native runner did not emit it.
  writeFileSync(join(cwd, 'zero.xml'), '<testsuite name="palette" tests="1" failures="0" errors="0" skipped="0"><testcase name="Blue token [okproof:7.1]" assertions="0"/></testsuite>');
  const cli = join(process.cwd(), 'dist/src/cli.js');
  const status = (results: string, json = true) => {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'okproof_status', arguments: { results, issue: '7', json } } },
    ];
    const r = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env, input: requests.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    const reply = r.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((m) => m.id === 2);
    assert.ok(reply); assert.notEqual(reply.result.isError, true);
    return json ? JSON.parse(reply.result.content[0].text) : reply.result.content[0].text;
  };
  const unknown = status('unknown.xml');
  const zero = status('zero.xml');
  for (const result of [unknown, zero]) {
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.done, false);
    assert.equal(result.met, 0);
    assert.equal(result.total, 1);
    assert.equal(result.todo[0].verdict, 'unproven');
  }
  assert.match(unknown.todo[0].action, /assertion count.*unknown/i);
  assert.doesNotMatch(unknown.todo[0].action, /asserted nothing|recorded zero/i);
  assert.match(zero.todo[0].action, /recorded zero/i);
  assert.match(zero.todo[0].action, /add a real assertion/i);
  const unknownText: string = status('unknown.xml', false);
  const zeroText: string = status('zero.xml', false);
  for (const text of [unknownText, zeroText]) assert.match(text, /Not done: 0 of 1 criteria proven/);
  const unknownRaise = unknownText.split('Raise the evidence (one level at a time):')[1]!;
  const zeroRaise = zeroText.split('Raise the evidence (one level at a time):')[1]!;
  assert.match(unknownRaise, /assertion counts.*unknown/i);
  assert.doesNotMatch(unknownRaise, /add a real.*assertion/i);
  assert.match(zeroRaise, /recorded zero/i);
  assert.match(zeroRaise, /add a real assertion/i);
});


test('saved status guidance does not attribute recorded weak evidence to the current server policy', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-status-recorded-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  const proof = '## #7 Palette\n- [ ] Read a blue token\n';
  writeFileSync(join(cwd, '.okproof', '7.md'), proof);
  const ledger = buildLedger(parseProof(proof), [{ title: 'Blue token [okproof:7.1]', status: 'passed', assertions: 1, assertionsFrom: 'lint' }], { strictAssertions: true, excludeLintUpgraded: true });
  assert.equal(ledger.entries[0]!.verdict, 'unproven');
  writeFileSync(join(cwd, '.okproof', 'ledger-7.json'), JSON.stringify(ledger));
  const cli = join(process.cwd(), 'dist/src/cli.js');
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'okproof_status', arguments: { issue: '7', json: true } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'okproof_status', arguments: { issue: '7' } } },
  ];
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_EXCLUDE_LINT_UPGRADED: '0' });
  const r = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env, input: messages.map(m => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  const replies = r.stdout.trim().split('\n').map(line => JSON.parse(line));
  const structured = replies.find(m => m.id === 2);
  const readable = replies.find(m => m.id === 3);
  assert.ok(structured); assert.ok(readable);
  assert.notEqual(structured.result.isError, true); assert.notEqual(readable.result.isError, true);
  const status = JSON.parse(structured.result.content[0].text);
  assert.equal(status.done, false); assert.equal(status.todo[0].verdict, 'unproven');
  for (const guidance of [status.todo[0].action, readable.result.content[0].text]) {
    assert.doesNotMatch(guidance, /does not qualify under the current policy/i);
    assert.match(guidance, /policy used when (?:building|the ledger was built)/i);
  }
});
