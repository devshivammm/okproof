import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

const packageVersion = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
const toolNames = [
  'okproof_add_criterion', 'okproof_criteria', 'okproof_explain', 'okproof_ingest_junit',
  'okproof_lint', 'okproof_status', 'okproof_suggest', 'okproof_verify_findings',
];

const negotiations = [
  { requested: '2024-11-05', negotiated: '2024-11-05' },
  { requested: '2025-03-26', negotiated: '2025-03-26' },
  { requested: '2025-06-18', negotiated: '2025-06-18' },
  { requested: '2026-07-28', negotiated: '2025-06-18' },
  { requested: '1999-01-01', negotiated: '2025-06-18' },
] as const;

for (const { requested, negotiated } of negotiations) {
  test(`okproof mcp over stdio: ${requested} negotiates ${negotiated} with compatible tools`, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'okproof-stdio-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, '.okproof'));
    await writeFile(join(cwd, '.okproof', '5.md'), '## #5 Demo\n- [ ] It works\n');

    const child = spawn(process.execPath, [cli, 'mcp'], {
      cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000,
    });
    const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const lines = output[Symbol.asyncIterator]();
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    // Attach immediately so a failed spawn is not an unhandled rejection before cleanup.
    void closed.catch(() => {});
    t.after(async () => {
      output.close();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    });

    const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    async function reply() {
      const line = await lines.next();
      assert.equal(line.done, false, `MCP server exited without a reply; stderr: ${stderr}`);
      return JSON.parse(line.value);
    }

    // Legacy clients could query tools without initialization; do not break their text contract
    // or expose features that have not yet been negotiated.
    send({ id: 'pre-ping', method: 'ping' });
    assert.deepEqual(await reply(), { jsonrpc: '2.0', id: 'pre-ping', result: {} });
    send({ method: 'notifications/initialized' }); // cannot negotiate a version by itself
    send({ id: 'pre-list', method: 'tools/list' });
    const preList = await reply();
    assert.equal(preList.id, 'pre-list');
    assert.deepEqual(preList.result.tools.map((tool: { name: string }) => tool.name).sort(), toolNames);
    assert.ok(preList.result.tools.every((tool: object) => !Object.hasOwn(tool, 'outputSchema')));
    send({ id: 'pre-status', method: 'tools/call', params: { name: 'okproof_status', arguments: { issue: '5' } } });
    const preStatus = await reply();
    assert.equal(preStatus.id, 'pre-status');
    assert.deepEqual(Object.keys(preStatus.result), ['content']);
    assert.equal(preStatus.result.content.length, 1);
    assert.equal(preStatus.result.content[0].type, 'text');
    send({ id: 'pre-json', method: 'tools/call', params: { name: 'okproof_status', arguments: { issue: '5', json: true } } });
    const preJson = await reply();
    assert.equal(preJson.id, 'pre-json');
    assert.deepEqual(Object.keys(preJson.result), ['content']);
    assert.equal(preJson.result.content.length, 1);
    assert.equal(JSON.parse(preJson.result.content[0].text).done, false);

    send({
      id: 'initialize', method: 'initialize',
      params: {
        protocolVersion: requested,
        capabilities: { roots: { listChanged: true } },
        clientInfo: { name: 'okproof-compatibility-test', version: '1.0.0' },
      },
    });
    const initialized = await reply();
    assert.deepEqual(initialized, {
      jsonrpc: '2.0', id: 'initialize',
      result: {
        protocolVersion: negotiated,
        capabilities: { tools: {} },
        serverInfo: { name: 'okproof', version: packageVersion },
      },
    });

    // A client that supports the returned version may continue after fallback.
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    const listed = await reply();
    assert.deepEqual(Object.keys(listed).sort(), ['id', 'jsonrpc', 'result']);
    assert.equal(listed.jsonrpc, '2.0');
    assert.equal(listed.id, 2);
    assert.deepEqual(Object.keys(listed.result), ['tools']);
    assert.ok(Array.isArray(listed.result.tools));
    assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name).sort(), toolNames);
    const status = listed.result.tools.find((tool: { name: string }) => tool.name === 'okproof_status');
    assert.equal(status.inputSchema.type, 'object');
    assert.equal(status.inputSchema.properties.issue.type, 'string');
    assert.equal(status.inputSchema.additionalProperties, false);

    send({ id: 'status', method: 'tools/call', params: { name: 'okproof_status', arguments: { issue: '5' } } });
    const called = await reply();
    assert.deepEqual(Object.keys(called).sort(), ['id', 'jsonrpc', 'result']);
    assert.equal(called.jsonrpc, '2.0');
    assert.equal(called.id, 'status');
    if (negotiated === '2025-06-18') {
      assert.equal(status.outputSchema.type, 'object');
      assert.deepEqual(Object.keys(called.result).sort(), ['content','structuredContent']);
      assert.equal(called.result.content.length, 2);
      assert.deepEqual(JSON.parse(called.result.content[1].text), called.result.structuredContent);
      assert.equal(called.result.structuredContent.done, false);
      assert.equal(called.result.structuredContent.total, 1);
    } else {
      assert.equal(status.outputSchema, undefined);
      assert.deepEqual(Object.keys(called.result), ['content']);
      assert.equal(called.result.content.length, 1);
    }
    const item = called.result.content[0];
    assert.deepEqual(item, preStatus.result.content[0], 'negotiation preserves the original text response');
    if (negotiated === '2025-06-18') assert.deepEqual(called.result.structuredContent, JSON.parse(preJson.result.content[0].text));
    assert.deepEqual(Object.keys(item).sort(), ['text', 'type']);
    assert.equal(item.type, 'text');
    const statusLines = item.text.split('\n');
    assert.equal(statusLines[0], 'Not done: 0 of 1 criteria proven.');
    const nextSteps = statusLines.indexOf('Next steps:');
    assert.notEqual(nextSteps, -1);
    assert.deepEqual(statusLines.slice(nextSteps + 1), [
      '- 5.1 (untested): "It works" — no passing test claims it; write one and tag its title. Tag: [okproof:5.1]',
    ]);

    child.stdin.end();
    assert.equal((await lines.next()).done, true, 'stdio sends no extra replies');
    assert.equal(await closed, 0, `MCP server stderr: ${stderr}`);
  });
}
