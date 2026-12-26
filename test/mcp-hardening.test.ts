import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool, tools } from '../src/mcp/tools.js';
import { finalize } from '../src/finalize.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { runInit } from '../src/init.js';
import { createProtocol } from '../src/mcp/protocol.js';
import { createQueue, MAX_PENDING } from '../src/mcp/server.js';

const SECRET = 'TOPSECRET-OUTSIDE-CONTENT';

async function project() {
  const base = await mkdtemp(join(tmpdir(), 'okproof-harden-'));
  const cwd = join(base, 'proj');
  const outside = join(base, 'outside');
  await mkdir(join(cwd, '.okproof'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(cwd, '.okproof', '1.md'), '## #1 Thing\n\n- [ ] it works\n');
  return { cwd, outside };
}

async function call(cwd: string, name: string, args: Record<string, unknown> = {}) {
  const tool = tools.find((t) => t.name === name)!;
  const r = await runTool(tool, args, { cwd });
  return { text: r.content[0]!.text, isError: r.isError === true };
}

/** Symlinks can need privileges on Windows; skip with a reason instead of failing. */
async function link(t: TestContext, target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, 'file');
    return true;
  } catch (e) {
    t.skip(`cannot create symlinks here: ${(e as NodeJS.ErrnoException).code}`);
    return false;
  }
}

const JUNIT = '<testsuite><testcase name="it works [okproof:1.1]"/></testsuite>';

test('status results: newline plus an absolute outside path is refused and never opened', async () => {
  const { cwd, outside } = await project();
  await writeFile(join(cwd, 'a.xml'), JUNIT);
  const out = join(outside, 'x.xml');
  await writeFile(out, SECRET);
  const r = await call(cwd, 'okproof_status', { results: `a.xml\n${out}` });
  assert.equal(r.isError, true);
  assert.match(r.text, /single path/);
  assert.ok(!r.text.includes(SECRET));
  const r2 = await call(cwd, 'okproof_status', { results: `a.xml\r${out}` });
  assert.equal(r2.isError, true);
  const r3 = await call(cwd, 'okproof_status', { results: `a.xml\0${out}` });
  assert.equal(r3.isError, true);
});

test('status results: a glob on the second line cannot reach outside files', async () => {
  const { cwd, outside } = await project();
  await writeFile(join(cwd, 'a.xml'), JUNIT);
  await writeFile(join(outside, 'x.xml'), SECRET);
  const r = await call(cwd, 'okproof_status', { results: `a.xml\n${outside.split('\\').join('/')}/*.xml` });
  assert.equal(r.isError, true);
  assert.ok(!r.text.includes(SECRET));
  const g = await call(cwd, 'okproof_status', { results: '*.xml' });
  assert.equal(g.isError, true);
  assert.match(g.text, /globs are not supported/);
});

test('status results: format ctrf on a non-JSON outside file leaks nothing', async () => {
  const { cwd, outside } = await project();
  const out = join(outside, 'secret.txt');
  await writeFile(out, SECRET);
  const r = await call(cwd, 'okproof_status', { results: `a.json\n${out}`, format: 'ctrf' });
  assert.equal(r.isError, true);
  assert.ok(!r.text.includes(SECRET));
  const direct = await call(cwd, 'okproof_status', { results: out, format: 'ctrf' });
  assert.equal(direct.isError, true);
  assert.ok(!direct.text.includes(SECRET));
});

test('status results: one in-cwd file still works', async () => {
  const { cwd } = await project();
  await writeFile(join(cwd, 'a.xml'), JUNIT);
  const r = await call(cwd, 'okproof_status', { results: 'a.xml', format: 'junit' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Done|1\.1/);
});

test('format rejects unsupported values for status and explain', async () => {
  const { cwd } = await project();
  await writeFile(join(cwd, 'a.xml'), JUNIT);
  for (const name of ['okproof_status', 'okproof_explain']) {
    const r = await call(cwd, name, { ...(name === 'okproof_explain' ? { id: '1.1' } : {}), results: 'a.xml', format: 'yaml' });
    assert.equal(r.isError, true, name);
    assert.match(r.text, /"format" must be/);
  }
});

test('explain results: array items and strings obey the single-path rule', async () => {
  const { cwd, outside } = await project();
  const out = join(outside, 'x.xml');
  await writeFile(out, SECRET);
  await writeFile(join(cwd, 'a.xml'), JUNIT);
  for (const results of [[`a.xml\n${out}`], [`${outside}/*.xml`], `a.xml\n${out}`]) {
    const r = await call(cwd, 'okproof_explain', { id: '1.1', results });
    assert.equal(r.isError, true);
    assert.ok(!r.text.includes(SECRET));
  }
});

test('status tool description says results is a single path inside the working directory', () => {
  const status = tools.find((t) => t.name === 'okproof_status')!;
  const props = (status.inputSchema as { properties: Record<string, { description?: string; enum?: string[] }> }).properties;
  assert.match(props.results!.description!, /ONE .* path inside the working directory/);
  assert.deepEqual(props.format!.enum, ['junit', 'ctrf', 'testng-otr', 'junit-otr', 'nunit', 'cucumber-messages']);
});

test('finalize: a symlinked ledger-N.json is refused and the target is unchanged', async (t) => {
  const { cwd, outside } = await project();
  const dir = join(cwd, '.okproof');
  const target = join(outside, 'target.json');
  await writeFile(target, 'ORIGINAL');
  if (!(await link(t, target, join(dir, 'ledger-1.json')))) return;
  await assert.rejects(finalize([], { dir, github: false }), /symbolic link/);
  assert.equal(await readFile(target, 'utf8'), 'ORIGINAL');
});

test('finalize: a symlinked ledger-N.md is refused and the target is unchanged', async (t) => {
  const { cwd, outside } = await project();
  const dir = join(cwd, '.okproof');
  const target = join(outside, 'target.md');
  await writeFile(target, 'ORIGINAL');
  if (!(await link(t, target, join(dir, 'ledger-1.md')))) return;
  await assert.rejects(finalize([], { dir, github: false }), /symbolic link/);
  assert.equal(await readFile(target, 'utf8'), 'ORIGINAL');
});

test('finalize: first write and rewrite of regular ledgers still work', async () => {
  const { cwd } = await project();
  const dir = join(cwd, '.okproof');
  await finalize([], { dir, github: false });
  await finalize([], { dir, github: false });
  assert.ok((await readdir(dir)).includes('ledger-1.json'));
  assert.equal(JSON.parse(await readFile(join(dir, 'ledger-1.json'), 'utf8')).issue, '1');
});

test('add_criterion: a symlinked <issue>.md is a ToolFailure and the target is unchanged', async (t) => {
  const { cwd, outside } = await project();
  const target = join(outside, 'target.md');
  const body = '## #7 Outside\n\n- [ ] one\n';
  await writeFile(target, body);
  if (!(await link(t, target, join(cwd, '.okproof', '7.md')))) return;
  const r = await call(cwd, 'okproof_add_criterion', { issue: '7', text: 'two' });
  assert.equal(r.isError, true);
  assert.match(r.text, /symbolic link/);
  assert.equal(await readFile(target, 'utf8'), body);
});

test('add_criterion: creating and appending to a regular file still works', async () => {
  const { cwd } = await project();
  const a = await call(cwd, 'okproof_add_criterion', { issue: '9', title: 'New', text: 'first' });
  assert.equal(a.isError, false, a.text);
  const b = await call(cwd, 'okproof_add_criterion', { issue: '9', text: 'second' });
  assert.equal(b.isError, false, b.text);
  assert.equal(await readFile(join(cwd, '.okproof', '9.md'), 'utf8'), '## #9 New\n\n- [ ] {#first} first\n- [ ] {#second} second\n');
});

test('init: refuses to write through symlinks (AGENTS.md, .mcp.json, .github, .claude)', async (t) => {
  const { cwd, outside } = await project();
  const target = join(outside, 'agents.md');
  await writeFile(target, 'ORIGINAL');
  if (!(await link(t, target, join(cwd, 'AGENTS.md')))) return;
  await assert.rejects(runInit({ cwd, agents: true }), /symbolic link/);
  assert.equal(await readFile(target, 'utf8'), 'ORIGINAL');

  const c2 = (await project()).cwd;
  const mcp = join(outside, 'mcp.json');
  await writeFile(mcp, '{}');
  await symlink(mcp, join(c2, '.mcp.json'), 'file');
  await assert.rejects(runInit({ cwd: c2, agents: true }), /symbolic link/);
  assert.equal(await readFile(mcp, 'utf8'), '{}');

  const c3 = (await project()).cwd;
  await mkdir(join(outside, 'gh'));
  try {
    await symlink(join(outside, 'gh'), join(c3, '.github'), 'junction');
  } catch {
    return;
  }
  await assert.rejects(runInit({ cwd: c3, workflow: true }), /symbolic link/);
  assert.deepEqual(await readdir(join(outside, 'gh')), []);

  const c4 = (await project()).cwd;
  await mkdir(join(outside, 'cl'));
  await symlink(join(outside, 'cl'), join(c4, '.claude'), 'junction');
  await assert.rejects(runInit({ cwd: c4, agents: true }), /symbolic link/);
  assert.deepEqual(await readdir(join(outside, 'cl')), []);
});

test('init: --title cannot break out of the heading line', async () => {
  const { cwd } = await project();
  const c = join(cwd, '..', 'fresh');
  await mkdir(c);
  await runInit({ cwd: c, issue: '5', title: 'Nice\n- [x] injected criterion\r\n## #6 evil\u0000\u2028end' });
  const text = await readFile(join(c, '.okproof', '5.md'), 'utf8');
  const lines = text.split('\n');
  assert.equal(lines.filter((l) => l.startsWith('## ')).length, 1);
  assert.ok(lines[0]!.startsWith('## #5 Nice') && lines[0]!.includes('injected criterion'));
  assert.ok(!/[\r\u0000\u2028]/.test(text));
});

test('server queue: bounded, extra work is refused, accepted work runs in order', async () => {
  const log: string[] = [];
  const q = createQueue(2, (m) => log.push(m));
  const order: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  assert.equal(q.submit(async () => { await gate; order.push(1); }), true);
  assert.equal(q.submit(async () => { order.push(2); }), true);
  assert.equal(q.submit(async () => { order.push(3); }), false);
  assert.equal(q.depth(), 2);
  release();
  await q.idle();
  assert.deepEqual(order, [1, 2]);
  assert.equal(q.depth(), 0);
  assert.equal(q.submit(async () => { order.push(4); }), true);
  await q.idle();
  assert.deepEqual(order, [1, 2, 4]);
  assert.ok(MAX_PENDING >= 1 && MAX_PENDING <= 64);
});

test('protocol rejectBusy: -32000 server busy for a request id, silence for notifications and junk', async () => {
  const out: any[] = [];
  const p = createProtocol({ write: (l) => void out.push(JSON.parse(l)), cwd: process.cwd() });
  await p.rejectBusy(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }));
  await p.rejectBusy(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/x' }));
  await p.rejectBusy('not json');
  await p.rejectBusy('null');
  assert.deepEqual(out, [{ jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'server busy' } }]);
});


test('MCP criteria and status reject nonregular auto-discovered proof entries', async (t) => {
  const { cwd, outside } = await project();
  const target = join(outside, 'fixture.md');
  await writeFile(target, '## #7 Neutral fixture\n- [ ] Purple sample\n');
  if (!(await link(t, target, join(cwd, '.okproof', '7.md')))) return;
  for (const name of ['okproof_criteria', 'okproof_status']) {
    const r = await call(cwd, name, { issue: '7' });
    assert.match(r.text, /symlink|cannot read/i);
    assert.doesNotMatch(r.text, /Purple sample|Neutral fixture/);
  }
});

test('MCP status uses only regular validated saved ledgers', async (t) => {
  const { cwd, outside } = await project();
  const target = join(outside, 'fixture.json');
  const ledger = buildLedger(parseProof('## #1 Thing\n\n- [ ] it works\n'), [{ title: 'Purple sample [okproof:1.1]', status: 'passed', assertions: 1 }]);
  await writeFile(target, JSON.stringify(ledger));
  if (!(await link(t, target, join(cwd, '.okproof', 'ledger-1.json')))) return;
  const r = await call(cwd, 'okproof_status', { issue: '1', json: true });
  assert.equal(r.isError, false, r.text);
  const value = JSON.parse(r.text);
  assert.equal(value.done, false);
  assert.equal(value.met, 0);
  assert.match(value.warnings.join(' '), /symlink/i);
  const text = await call(cwd, 'okproof_status', { issue: '1' });
  assert.doesNotMatch(text.text, /Purple sample/);
});
