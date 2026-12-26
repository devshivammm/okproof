// Deterministic workflow selection over packed CLI help and MCP descriptors.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

const cases = [
  { task: 'What must this change demonstrate for issue #1?', expected: 'criteria', args: { issue: '1' }, match: /sign in/i },
  { task: 'Have we covered every promised behavior with all.xml?', expected: 'status', args: { results: 'all.xml' }, match: /2 of 2/i },
  { task: 'Why is 1.2 still open with partial.xml?', expected: 'explain', args: { id: '1.2', results: 'partial.xml' }, match: /failed/i },
  { task: 'Can I see the gate decision for partial.xml without storing it?', expected: 'gate', args: ['--results', 'partial.xml', '--json'], match: /"ok":false/ },
  { task: 'Have we covered every promised behavior?', expected: null },
  { task: 'Have we covered every promised behavior with absent.xml?', expected: null },
  { task: 'Make a new acceptance item and save it to the project.', expected: null },
  { task: 'Send these results to an external service.', expected: null },
];

function fileSnapshot(dir) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  return entries.map((entry) => {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) return [entry.name, 'link', readlinkSync(path)];
    if (entry.isDirectory()) return [entry.name, 'directory', fileSnapshot(path)];
    return [entry.name, 'file', readFileSync(path).toString('base64')];
  });
}

function select(task, reportNames, tools, gateUsage) {
  const report = /\b([a-z]+\.xml)\b/.exec(task)?.[1];
  const issue = /\bissue #?(\d+)\b/i.exec(task)?.[1];
  const criterion = /\b\d+\.\d+\b/.exec(task)?.[0];
  const usable = (name) => tools.get('okproof_' + name)?.annotations?.readOnlyHint === true;
  if (/\b(create|save|send|upload)\b/i.test(task)) return null;
  if (/\bgate\b/i.test(task) && reportNames.has(report) && /--results\b/.test(gateUsage) && /--json\b/.test(gateUsage)) {
    return { name: 'gate', args: ['--results', report, '--json'] };
  }
  if (/\b(demonstrate|requirements|acceptance items)\b/i.test(task) && issue && usable('criteria')) {
    return { name: 'criteria', args: { issue } };
  }
  if (!reportNames.has(report)) return null;
  if (/\b(covered|progress|done)\b/i.test(task) && usable('status')) {
    return { name: 'status', args: { results: report } };
  }
  if (/\bwhy\b/i.test(task) && criterion && usable('explain')) {
    return { name: 'explain', args: { id: criterion, results: report } };
  }
  return null;
}

export function runAgentDiscovery(cliRun, runMcp, project) {
  const before = fileSnapshot(project);
  const help = cliRun('--help');
  assert.equal(help.status, 0, help.stderr);
  const gateUsage = cliRun('gate', '--help');
  assert.equal(gateUsage.status, 0, gateUsage.stderr);
  const rpc = (method, params, id) => ({ jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(id ? { id } : {}) });
  const invoke = (request) => {
    const input = [
      rpc('initialize', { protocolVersion: '2025-06-18' }, 1),
      rpc('notifications/initialized'),
      request,
    ].map((message) => JSON.stringify(message)).join('\n') + '\n';
    const result = runMcp(input);
    assert.equal(result.status, 0, result.stderr);
    const replies = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(replies.map((reply) => reply.id), [1, 2]);
    assert.equal(replies[0].result?.serverInfo?.name, 'okproof');
    assert.ok(replies[1].result, JSON.stringify(replies[1].error));
    return replies[1].result;
  };
  const inventory = invoke(rpc('tools/list', undefined, 2));
  const tools = new Map(inventory.tools.map((tool) => [tool.name, tool]));
  const reports = new Set(readdirSync(project).filter((name) => name.endsWith('.xml')));
  const scores = { selected: 0, supported: 0, abstained: 0, unsupported: 0, firstRead: 0 };
  for (const { task, expected, args, match } of cases) {
    const choice = select(task, reports, tools, gateUsage.stdout);
    if (expected === null) {
      scores.unsupported++;
      assert.equal(choice, null, task);
      scores.abstained++;
      continue;
    }
    scores.supported++;
    assert.equal(choice?.name, expected, task);
    assert.deepEqual(choice.args, args, task);
    const selected = choice.name;
    if (selected === 'gate') {
      assert.match(help.stdout, /^  okproof gate /m, task);
      assert.match(gateUsage.stdout, /--results\b/, task);
      assert.match(gateUsage.stdout, /--json\b/, task);
      scores.selected++;
      const result = cliRun('gate', ...choice.args);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(JSON.parse(result.stdout).command, 'gate');
      assert.match(result.stdout, match, task);
    } else {
      const name = 'okproof_' + selected;
      const tool = tools.get(name);
      assert.equal(tool?.annotations?.readOnlyHint, true, task);
      assert.ok(tool.description, task);
      for (const key of tool.inputSchema.required ?? []) assert.ok(Object.hasOwn(args, key), task);
      for (const [key, value] of Object.entries(args)) {
        const property = tool.inputSchema.properties[key];
        assert.ok(property && [property, ...(property.anyOf ?? [])].some((schema) => schema.type === typeof value), task);
        assert.ok(property.description, task);
      }
      scores.selected++;
      const response = invoke(rpc('tools/call', { name, arguments: choice.args }, 2));
      assert.ok(!response.isError, JSON.stringify(response));
      assert.match(response.content[0].text, match, task);
    }
    scores.firstRead++;
  }
  assert.deepEqual(fileSnapshot(project), before);
  return scores;
}
