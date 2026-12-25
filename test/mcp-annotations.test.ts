import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProtocol } from '../src/mcp/protocol.js';

test('tools/list marks every tool read-only or not, and only the readers as read-only', async () => {
  const out: any[] = [];
  const p = createProtocol({ write: (l) => void out.push(JSON.parse(l)) });
  await p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  const tools = out[0].result.tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
  for (const t of tools) assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', `${t.name} has no readOnlyHint`);
  const readOnly = tools.filter((t) => t.annotations!.readOnlyHint).map((t) => t.name).sort();
  assert.deepEqual(readOnly, ['okproof_criteria', 'okproof_explain', 'okproof_lint', 'okproof_status', 'okproof_suggest']);
});

test('tools/list distinguishes quote-only confirmation from a reproduced finding', async () => {
  const out: any[] = [];
  const p = createProtocol({ write: (l) => void out.push(JSON.parse(l)) });
  await p.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  const tool = out[0].result.tools.find((t: { name: string }) => t.name === 'okproof_verify_findings');
  assert.equal(tool.annotations.readOnlyHint, false);
  assert.match(tool.description, /confirmed.*matching quote without a repro.*permitted repro that still fails/i);
  assert.match(tool.description, /claim itself was not run/i);
  assert.match(tool.description, /repro commands require both server operator and caller opt-in/i);
});
