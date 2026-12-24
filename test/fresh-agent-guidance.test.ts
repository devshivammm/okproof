import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInit, agentSnippet } from '../src/init.js';
import { packageVersion } from '../src/release-info.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const read = (cwd: string, name: string) => readFile(join(cwd, name), 'utf8');
const doc = (path: string) => readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

test('generated agent guidance and shipped skill use a fresh results path and condition JSON on the schema [okproof:271.1] [okproof:271.4]', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-agent-guidance-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const init = await runInit({ cwd, agents: true, runner: 'junit', issue: '77', title: 'Palette' });
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await read(cwd, name);
    assert.ok(text.includes(`npx okproof@${packageVersion()} gate --results <results>`));
    assert.match(text, /okproof_status.*\{"results": "results\.xml"\}/);
    assert.match(text, /if the installed tool schema offers.*json/);
    assert.match(text, /CI approval/);
    assert.doesNotMatch(text, /ingest <results>.*and\s+`npx okproof@[^`]+ gate`/);
  }
  assert.match(init.lines.join('\n'), /gate --results junit\.xml/);
  assert.ok(agentSnippet('9.8.7').includes('npx okproof@9.8.7 gate --results <results>'));
  const skill = await read(cwd, '.claude/skills/okproof/SKILL.md');
  assert.equal(skill, await doc('skills/okproof/SKILL.md'));
  assert.match(skill, /okproof_status.*\{"results": "results\.xml"\}/);
  assert.match(skill, /if the installed tool schema offers.*json/);
  assert.match(skill, /CI approval/);
  assert.ok((await doc('README.md')).replace(/\r\n/g, '\n').includes(agentSnippet().trimEnd()));
  const guide = await doc('docs/agent-platforms.md');
  assert.match(guide, /\{"results": "results\.xml"\}/);
  assert.match(guide, /0\.5\.0[^\n]*text/);
  assert.match(guide, /\{"results": "results\.xml", "json": true\}/);
});

test('agent guidance reserves ingest for a persisted ledger, local HTML report or Stop hook [okproof:271.2]', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-agent-guidance-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await runInit({ cwd, agents: true, runner: 'junit' });
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await read(cwd, name);
    assert.match(text, /ingest <results>.*only/);
    assert.match(text, /local HTML report/);
    assert.match(text, /Stop hook/);
  }
  const skill = await read(cwd, '.claude/skills/okproof/SKILL.md');
  assert.match(skill, /ingest <results>.*only/);
  assert.match(skill, /local HTML report/);
  assert.match(skill, /Stop hook/);
  const guide = await doc('docs/agent-platforms.md');
  assert.match(guide, /only to persist evidence/);
  assert.match(guide, /Stop hook/);
  assert.match(guide, /local HTML report/);
});

test('a real Node JUnit report can be gated and inspected through MCP without a ledger write [okproof:271.3] [okproof:271.4]', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-agent-guidance-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await runInit({ cwd, issue: '77', title: 'Palette' });
  const proof = '## #77 Palette\n- [ ] Selecting Blue displays the selected color\n';
  await writeFile(join(cwd, '.okproof', '77.md'), proof);
  await writeFile(join(cwd, 'palette.test.mjs'), `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('selecting Blue displays the selected color [okproof:77.1]', () => { const colors = ['red', 'blue']; assert.equal(colors[1], 'blue'); });\n`);
  const runner = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'palette.test.mjs'], { cwd, encoding: 'utf8', env: cleanEnv({ NODE_TEST_CONTEXT: undefined }) });
  assert.equal(runner.status, 0, runner.stderr);
  assert.match(runner.stdout, /<testcase[^>]+77\.1/);
  await writeFile(join(cwd, 'results.xml'), runner.stdout);
  const before = await readdir(join(cwd, '.okproof'));
  assert.deepEqual(before, ['77.md']);
  // Keep the gate strict; supply source lint because JUnit does not carry assertion counts.
  const gate = spawnSync(process.execPath, [cli, 'gate', '--results', 'results.xml', '--strict-assertions', '--lint', 'palette.test.mjs'], { cwd, encoding: 'utf8', env: cleanEnv() });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /1\/1 criteria met/);
  // The current MCP status uses its configured policy, which may differ from the strict CLI gate.
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'okproof_status', arguments: { results: 'results.xml', json: true } } },
  ];
  const server = spawnSync(process.execPath, [cli, 'mcp'], { cwd, encoding: 'utf8', env: cleanEnv(), input: messages.map((m) => JSON.stringify(m)).join('\n') + '\n' });
  assert.equal(server.status, 0, server.stderr);
  const replies = server.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const inventory = replies.find((r) => r.id === 2).result.tools;
  const status = inventory.find((tool: { name: string }) => tool.name === 'okproof_status');
  assert.equal(status.annotations.readOnlyHint, true);
  assert.ok(status.inputSchema.properties.results);
  assert.ok(status.inputSchema.properties.json);
  const answer = JSON.parse(replies.find((r) => r.id === 3).result.content[0].text);
  assert.equal(answer.done, true);
  assert.equal(answer.met, 1);
  assert.deepEqual(await readdir(join(cwd, '.okproof')), before);
  assert.equal(await read(cwd, '.okproof/77.md'), proof);
});
