import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';
import { inputSchemaProblem } from '../src/mcp/input-schema.js';
import { createProtocol } from '../src/mcp/protocol.js';
import type { ToolDefinition } from '../src/mcp/tools.js';
import { lintTests } from '../src/lint.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '../src/cli.js');
const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_STRICT_ASSERTIONS: '1' });
const proof = '## #77 Palette\n- [ ] {#blue} The palette includes blue\n';

function project(t: TestContext, text = proof) {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-mcp-o5-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof/77.md'), text);
  return cwd;
}
function cliRun(cwd: string, args: string[], environment = env) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, env: environment, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}
function native(cwd: string, title = 'The palette includes blue [okproof:77.blue]', body = 'assert.equal(palette[0], "blue")') {
  writeFileSync(join(cwd, 'palette.test.mjs'), `import { test } from 'node:test'; import assert from 'node:assert/strict';\nconst palette = ['blue'];\ntest(${JSON.stringify(title)}, () => { ${body}; });\n`);
  const report = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'palette.test.mjs'], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(report.status, 0, report.stderr);
  assert.doesNotMatch(report.stdout, /\bassertions=/);
  writeFileSync(join(cwd, 'results.xml'), report.stdout);
}
function session(cwd: string, calls: { name: string; arguments?: unknown }[], protocolVersion = '2025-06-18', environment = env) {
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ...calls.map((params, i) => ({ jsonrpc: '2.0', id: i + 3, method: 'tools/call', params })),
  ];
  const r = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env: environment, input: requests.map(r => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8', timeout: 45_000 });
  assert.equal(r.error, undefined, String(r.error)); assert.equal(r.status, 0, r.stderr);
  const replies = r.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, calls.length + 2);
  const toolList = replies.find(x => x.id === 2).result.tools;
  return { protocolVersion: replies.find(x => x.id === 1).result.protocolVersion, tools: toolList as any[], replies: calls.map((_, i) => replies.find(x => x.id === i + 3)), stderr: r.stderr };
}
const resultOf = (reply: any) => { assert.equal(reply.error, undefined); assert.notEqual(reply.result.isError, true, JSON.stringify(reply.result)); return reply.result; };

test('negotiated modern status, criteria and explain advertise and return correct structured objects, retaining exact legacy first content', t => {
  const cwd = project(t);
  const calls = [
    { name: 'okproof_criteria' }, { name: 'okproof_status' },
    { name: 'okproof_status', arguments: { json: true } },
    { name: 'okproof_explain', arguments: { id: '77.blue' } },
    { name: 'okproof_lint' },
  ];
  const modern = session(cwd, calls);
  assert.equal(modern.protocolVersion, '2025-06-18');
  const schemas = new Map(modern.tools.map(tool => [tool.name, tool.outputSchema]));
  for (const name of ['okproof_criteria','okproof_status','okproof_explain']) assert.equal(schemas.get(name)?.type, 'object', name);
  assert.equal(schemas.get('okproof_lint'), undefined);
  for (const [i, name] of ['okproof_criteria','okproof_status','okproof_status','okproof_explain'].entries()) {
    const result = resultOf(modern.replies[i]);
    assert.equal(inputSchemaProblem(schemas.get(name), result.structuredContent, 'output'), undefined);
    assert.deepEqual(JSON.parse(result.content[i === 2 ? 0 : 1].text), result.structuredContent);
  }
  const criteria = modern.replies[0].result.structuredContent;
  assert.equal(criteria.issues[0].issue, '77');
  assert.deepEqual(criteria.issues[0].criteria[0], { id: '77.blue', text: 'The palette includes blue', tag: '[okproof:77.blue]' });
  const status = modern.replies[1].result.structuredContent;
  assert.equal(status.done, false); assert.equal(status.total, 1); assert.equal(status.todo[0].id, '77.blue');
  assert.deepEqual(modern.replies[2].result.structuredContent, status);
  const explain = modern.replies[3].result.structuredContent;
  assert.equal(explain.id, '77.blue'); assert.equal(explain.source, 'none'); assert.equal(explain.verdict, 'unknown');
  for (const version of ['2025-03-26','2024-11-05']) {
    const legacy = session(cwd, calls, version);
    assert.equal(legacy.protocolVersion, version);
    assert.ok(legacy.tools.every(tool => !Object.hasOwn(tool, 'outputSchema')));
    for (const [i, reply] of legacy.replies.entries()) {
      const r = resultOf(reply);
      assert.equal(r.structuredContent, undefined); assert.equal(r.content.length, 1);
      assert.deepEqual(r.content[0], modern.replies[i].result.content[0]);
    }
  }
});

test('malformed advertised structured output becomes a tool error rather than a nonconforming result', async () => {
  const replies: any[] = [];
  const tool = {
    name: 'malformed', description: 'test', inputSchema: { type: 'object' },
    outputSchema: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'], additionalProperties: false },
    handler: async () => ({ text: 'not valid', structuredContent: { done: 'yes' } }),
  } as unknown as ToolDefinition;
  const invalidText = { ...tool, name: 'malformed-text', handler: async () => ({ text: 42, structuredContent: { done: true } }) } as unknown as ToolDefinition;
  const protocol = createProtocol({ tools: [tool, invalidText], write: line => { replies.push(JSON.parse(line)); } });
  await protocol.handleLine(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}}));
  await protocol.handleLine(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'malformed'}}));
  assert.equal(replies[1].result.isError, true);
  assert.equal(replies[1].result.structuredContent, undefined);
  assert.match(replies[1].result.content[0].text, /output schema/i);
  await protocol.handleLine(JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'malformed-text'}}));
  assert.equal(replies[2].result.isError, true);
  assert.equal(replies[2].result.structuredContent, undefined);
  assert.match(replies[2].result.content[0].text, /text fallback/i);
});

test('explicit confined lint opt-in gives actual native JUnit strict gate/status/explain parity and explicit assertion origin', t => {
  const cwd = project(t); native(cwd);
  const cliGate = cliRun(cwd, ['gate','--results','results.xml','--lint','palette.test.mjs','--strict-assertions','--json']);
  assert.equal(cliGate.status, 0, cliGate.stderr + cliGate.stdout);
  const calls = [
    {name:'okproof_status',arguments:{results:'results.xml',json:true}},
    {name:'okproof_status',arguments:{results:'results.xml',lint:'palette.test.mjs',json:true}},
    {name:'okproof_explain',arguments:{id:'77.blue',results:'results.xml'}},
    {name:'okproof_explain',arguments:{id:'77.blue',results:'results.xml',lint:true}},
  ];
  const r = session(cwd, calls, '2025-06-18', {...env, OKPROOF_LINT:'auto'});
  const [before, after, explainBefore, explainAfter] = r.replies.map(resultOf);
  assert.equal(before.structuredContent.done, false, 'server env does not silently enable source scanning');
  assert.equal(before.structuredContent.todo[0].verdict, 'unproven');
  assert.equal(after.structuredContent.done, true);
  assert.match(after.structuredContent.warnings.join(' '), /real assertion found.*runner reported no count/);
  assert.equal(explainBefore.structuredContent.verdict, 'unproven');
  assert.equal(explainBefore.structuredContent.tests[0].assertions, undefined);
  assert.equal(explainAfter.structuredContent.verdict, 'met');
  assert.equal(explainAfter.structuredContent.tests[0].assertionOrigin, 'lint');
  assert.match(explainAfter.structuredContent.why, /Source lint supplied static assertion evidence; the runner count is unknown/);
  const strictExclude = session(cwd, [calls[1],calls[3]], '2025-06-18', {...env, OKPROOF_EXCLUDE_LINT_UPGRADED:'1'});
  assert.equal(resultOf(strictExclude.replies[0]).structuredContent.done, false);
  assert.equal(resultOf(strictExclude.replies[1]).structuredContent.verdict, 'unproven');
});

test('CLI and MCP scope unmatched asserting source to relevant criteria without upgrading unknown reports', t => {
  const cwd = project(t, proof + '- [ ] {#green} The palette includes green\n- [ ] {#blueberry} The palette includes blueberry\n');
  native(cwd, 'The palette includes blue [okproof:77.blue] [okproof:77.green]');
  // Genuine report carries two claims; the differently named static source
  // asserts only blue. Neither a shared outcome nor an ID prefix establishes
  // that the diagnostic applies to green or blueberry.
  writeFileSync(join(cwd, 'palette.test.mjs'), `import { test } from 'node:test'; import assert from 'node:assert/strict';\nconst palette = ['blue'];\ntest('asserts indexed color [okproof:77.blue]', () => { assert.equal(palette[0], 'blue'); });\n`);
  const message = /asserting source.*could not be associated with the reported test identity/;
  const calls = [
    { name: 'okproof_status', arguments: { results: 'results.xml', json: true } },
    { name: 'okproof_status', arguments: { results: 'results.xml', json: true, lint: true } },
    ...['77.blue', '77.green', '77.blueberry'].map(id => ({ name: 'okproof_explain', arguments: { id, results: 'results.xml', lint: true } })),
  ];
  const [before, status, explain, green, blueberry] = session(cwd, calls).replies.map(resultOf);
  assert.doesNotMatch(before.structuredContent.warnings.join(' '), message);
  assert.equal(status.structuredContent.done, false);
  assert.equal(status.structuredContent.todo[0].verdict, 'unproven');
  assert.match(status.structuredContent.warnings.join(' '), message);
  assert.equal(explain.structuredContent.verdict, 'unproven');
  assert.equal(explain.structuredContent.level, 1);
  assert.equal(explain.structuredContent.tests[0].assertions, undefined);
  assert.match(explain.structuredContent.warnings.join(' '), message);
  assert.match(explain.content[0].text, message);
  for (const unrelated of [green, blueberry]) {
    assert.doesNotMatch(unrelated.structuredContent.warnings.join(' '), message);
    assert.doesNotMatch(unrelated.content[0].text, message);
  }
  assert.equal(green.structuredContent.verdict, 'unproven');
  assert.equal(blueberry.structuredContent.verdict, 'untested');
  for (const id of ['77.blue', '77.green', '77.blueberry']) {
    const args = ['explain', id, '--results', 'results.xml', '--lint', 'palette.test.mjs'];
    const human = cliRun(cwd, args);
    const json = cliRun(cwd, [...args, '--json']);
    assert.equal(human.status, 0, human.stderr);
    assert.equal(json.status, 0, json.stderr);
    const warnings = JSON.parse(json.stdout).warnings ?? [];
    if (id === '77.blue') {
      assert.match(human.stdout, message);
      assert.match(warnings.join(' '), message);
    } else {
      assert.doesNotMatch(human.stdout, message);
      assert.doesNotMatch(warnings.join(' '), message);
    }
  }
});

test('lint strict relevance is a visible status blocker matching gate, even when a report passed', t => {
  const cwd = project(t); native(cwd, 'unrelated controls [okproof:77.blue]', 'assert.equal(2 + 2, 4)');
  const g = cliRun(cwd, ['gate','--results','results.xml','--lint','palette.test.mjs','--strict-relevance','--json']);
  assert.equal(g.status, 1, g.stderr + g.stdout);
  const detail = JSON.parse(g.stdout).problems.find((p:string)=>p.includes('--strict-relevance'));
  assert.ok(detail);
  const r = session(cwd, [{name:'okproof_status',arguments:{results:'results.xml',json:true,lint:'palette.test.mjs',strictRelevance:true}}]);
  const status = resultOf(r.replies[0]).structuredContent;
  assert.equal(status.done, false);
  assert.ok(status.warnings.includes(detail));
  assert.equal(status.todo.filter((x:any)=>x.id==='77.blue').length,1);
  assert.match(status.todo.find((x:any)=>x.id==='77.blue').action,/strict-relevance/);
});

test('MCP lint opt-in rejects nonlocal, control, symlink and no-fresh-result paths before reading', t => {
  const cwd = project(t); native(cwd);
  const outside = mkdtempSync(join(tmpdir(), 'okproof-outside-o5-'));
  t.after(()=>rmSync(outside,{recursive:true,force:true}));
  writeFileSync(join(outside,'outside.test.mjs'),'throw new Error("NEUTRAL_OUTSIDE")');
  let symlink = false;
  try { symlinkSync(outside, join(cwd, 'outside-link'), 'dir'); symlink=true; } catch (e) { if (process.platform !== 'win32') throw e; }
  const fifo = process.platform !== 'win32' && spawnSync('mkfifo', [join(cwd,'blocked.fifo')]).status === 0;
  const paths = ['../outside.test.mjs', join(outside,'outside.test.mjs'), '/', 'palette.test.mjs\nother', 'palette.test.mjs\u2028other', '**/../outside.test.mjs', ...(symlink?['outside-link/**/*.test.mjs']:[]), ...(fifo?['blocked.fifo']:[])];
  const calls = paths.flatMap(lint=>[
    {name:'okproof_status',arguments:{results:'results.xml',lint}},
    {name:'okproof_explain',arguments:{id:'77.blue',results:'results.xml',lint}},
  ]).concat([
    {name:'okproof_status',arguments:{lint:true} as any},
    {name:'okproof_status',arguments:{results:'results.xml',strictRelevance:true} as any},
  ]);
  const r = session(cwd,calls);
  for (const reply of r.replies) {
    assert.equal(reply.result.isError,true,JSON.stringify(reply));
    assert.equal(reply.result.structuredContent,undefined);
    assert.doesNotMatch(reply.result.content[0].text,/NEUTRAL_OUTSIDE/);
  }
  assert.equal(existsSync(join(cwd,'.okproof/ledger-77.json')),false);
});


test('confined scanner itself rejects a symlink-selected external source rather than following an open/stat probe', async t => {
  const cwd = project(t);
  const outside = mkdtempSync(join(tmpdir(), 'okproof-scanner-outside-'));
  t.after(() => rmSync(outside, {recursive:true,force:true}));
  writeFileSync(join(outside,'external.test.mjs'), 'test("The palette includes blue [okproof:77.blue]", () => assert.equal(value, "blue"));');
  try { symlinkSync(outside,join(cwd,'outside-link'),'dir'); } catch(e) {
    if (process.platform==='win32') { t.skip('symlink unavailable'); return; }
    throw e;
  }
  await assert.rejects(lintTests({dir:cwd, tests:'outside-link', confinedScan:true} as any), /confined|symlink|outside/i);
});

test('MCP lint honors explicit maxClaims and server strict relevance with the same overclaim gate reasons', t => {
  const cwd = project(t, proof + '- [ ] {#color} The palette includes a color\n');
  native(cwd, 'The palette includes blue color [okproof:77.blue] [okproof:77.color]');
  const policy = { ...env, OKPROOF_STRICT_RELEVANCE:'1', OKPROOF_MAX_CLAIMS:'1' };
  const g = cliRun(cwd,['gate','--results','results.xml','--lint','palette.test.mjs','--json'],policy);
  assert.equal(g.status,1,g.stderr+g.stdout);
  const gateProblems: string[] = JSON.parse(g.stdout).problems.filter((p:string)=>p.includes('over-claiming'));
  assert.equal(gateProblems.length,2,JSON.stringify(gateProblems));
  const r = session(cwd,[
    {name:'okproof_status',arguments:{results:'results.xml',lint:true,json:true}},
    {name:'okproof_status',arguments:{results:'results.xml',lint:true,json:true,maxClaims:999999,strictRelevance:false}},
  ],'2025-06-18',policy);
  const [defaultMax,explicitMax] = r.replies.map(reply=>resultOf(reply).structuredContent);
  assert.equal(defaultMax.done,false);
  for (const detail of gateProblems) assert.ok(defaultMax.warnings.includes(detail),JSON.stringify(defaultMax));
  assert.equal(defaultMax.todo.filter((item:any)=>item.id==='77.blue').length,1);
  assert.equal(defaultMax.todo.filter((item:any)=>item.id==='77.color').length,1);
  assert.equal(explicitMax.done,false);
  for (const detail of gateProblems) assert.ok(explicitMax.warnings.includes(detail),JSON.stringify(explicitMax));
  const relaxed = session(cwd,[
    {name:'okproof_status',arguments:{results:'results.xml',lint:true,json:true}},
    {name:'okproof_status',arguments:{results:'results.xml',lint:true,json:true,maxClaims:1}},
  ],'2025-06-18',{...policy,OKPROOF_MAX_CLAIMS:'2'});
  const [configured,strict] = relaxed.replies.map(reply=>resultOf(reply).structuredContent);
  assert.ok(configured.warnings.every((line:string)=>!line.includes('over-claiming')));
  assert.equal(strict.done,false);
  for (const detail of gateProblems) assert.ok(strict.warnings.includes(detail),JSON.stringify(strict));
});
