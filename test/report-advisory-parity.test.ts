import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const advisory = (warnings: string[]) => warnings.filter(w => w.includes('test results look incomplete'));

test('matrix and stdio MCP JSON preserve existing incomplete report advisory without changing verdicts', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-advisory-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const dir of ['.okproof', 'other']) {
    await mkdir(join(cwd, dir));
    await writeFile(join(cwd, dir, '77.md'), '## #77 Palette\n- [ ] {#blue} Blue token\n');
  }
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const run = (args: string[], input?: string) => spawnSync(process.execPath, args, { cwd, env, input, encoding: 'utf8', timeout: 30_000 });
  await writeFile(join(cwd, 'palette.test.mjs'), 'import { describe, it, test } from "node:test"; import assert from "node:assert/strict"; describe("Palette",()=>{it("blue [okproof:77.blue]",()=>assert.equal("blue","blue"));it("green",()=>assert.equal(2+2,4));});test("direct",()=>assert.equal(1,1));');
  const native = run(['--test', '--test-reporter=junit', 'palette.test.mjs']);
  assert.equal(native.status, 0, native.stderr);
  const complete = native.stdout;
  const omitted = complete.replace(/<testcase name="green"[^>]*\/>/, '');
  assert.notEqual(omitted, complete);
  const unknown = omitted.replace(/ tests="2"/, '');
  assert.notEqual(unknown, omitted);
  const mcp = (results?: string, json = true) => {
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'okproof_status', arguments: { ...(results ? { results } : {}), issue: '77', json } } },
    ];
    const r = run([cli, 'mcp'], messages.map(m => JSON.stringify(m)).join('\n') + '\n');
    assert.equal(r.status, 0, r.stderr);
    const reply = r.stdout.trim().split('\n').map(line => JSON.parse(line)).find(m => m.id === 2);
    assert.ok(reply); assert.notEqual(reply.result.isError, true);
    return { stderr: r.stderr, value: json ? JSON.parse(reply.result.content[0].text) : reply.result.content[0].text };
  };
  for (const [xml, expected] of [[complete, false], [omitted, true], [unknown, false]] as const) {
    await writeFile(join(cwd, 'report.xml'), xml);
    const gate = run([cli, 'gate', '--results', 'report.xml', '--require-issues', '77', '--json']);
    assert.equal(gate.status, 0, gate.stderr + gate.stdout);
    const g = JSON.parse(gate.stdout), warnings = advisory(g.warnings);
    assert.equal(warnings.length, expected ? 1 : 0);
    const matrix = run([cli, 'matrix', '--results', 'report.xml', '--dir', '.okproof', '--dir', 'other', '--json', '--html', 'matrix.html']);
    assert.equal(matrix.status, 0, matrix.stderr + matrix.stdout);
    const m = JSON.parse(matrix.stdout);
    assert.deepEqual(m.summary, { criteria: 2, met: 2, unmet: 0, byVerdict: {} });
    assert.deepEqual(advisory(m.warnings), warnings);
    if (expected) assert.equal(matrix.stderr.split(warnings[0]).length - 1, 2, 'stderr remains unchanged for each proof dir');
    assert.doesNotMatch(await readFile(join(cwd, 'matrix.html'), 'utf8'), /test results look incomplete/, 'JSON-only advisory must not alter HTML');
    const text = run([cli, 'matrix', '--results', 'report.xml']);
    assert.equal(text.status, 0);
    assert.doesNotMatch(text.stdout, /test results look incomplete/);
    const status = mcp('report.xml');
    assert.equal(status.value.done, true); assert.equal(status.value.met, 1); assert.equal(status.value.total, 1);
    assert.deepEqual(advisory(status.value.warnings), warnings);
    if (expected) assert.ok(status.stderr.includes(warnings[0]));
    assert.doesNotMatch(mcp('report.xml', false).value, /test results look incomplete/);
  }
  await writeFile(join(cwd, '.okproof', '77.md'), '## #77 Palette\n- [ ] {#blue} Blue token\n- [ ] {#green} Green token\n');
  await writeFile(join(cwd, 'report.xml'), omitted);
  const blocked = run([cli, 'matrix', '--results', 'report.xml', '--json']);
  assert.equal(blocked.status, 1);
  const reportOnly = run([cli, 'matrix', '--results', 'report.xml', '--json', '--report-only']);
  assert.equal(reportOnly.status, 0);
  assert.equal(reportOnly.stdout, blocked.stdout);
  assert.equal(advisory(JSON.parse(reportOnly.stdout).warnings).length, 1);
  assert.equal(mcp('report.xml').value.done, false);
  assert.deepEqual(advisory(mcp().value.warnings), [], 'saved status does not invent fresh report warnings');
});
