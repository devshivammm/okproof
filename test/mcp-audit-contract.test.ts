import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';
import { parseProof } from '../src/proof.js';
import { buildLedger } from '../src/ledger.js';
import { criteriaHash } from '../src/verify/ledger.js';
import { criterionTextHash } from '../src/taghash.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '../src/cli.js');
const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_STRICT_ASSERTIONS: '1' });
const palette = '## #142 Colors\n- [ ] {#blue} The palette includes blue\n- [ ] {#red} The palette includes red\n';

function project(t: TestContext, proof = palette) {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-mcp-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.okproof'));
  writeFileSync(join(cwd, '.okproof/142.md'), proof);
  return cwd;
}

function report(cwd: string, blueHash = '', blueFailure = false, red = true) {
  writeFileSync(join(cwd, 'results.xml'), '<testsuite name="palette">' +
    '<testcase name="blue [okproof:142.blue' + blueHash + ']" assertions="1">' + (blueFailure ? '<failure/>' : '') + '</testcase>' +
    (red ? '<testcase name="red [okproof:142.red]" assertions="1"/>' : '') + '</testsuite>');
}

function gate(cwd: string, environment = env) {
  const r = spawnSync(process.execPath, [cli, 'gate', '--results', 'results.xml', '--json'], { cwd, env: environment, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.error, undefined, String(r.error));
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, r.status === 0);
  return body as { ok: boolean; problems: string[] };
}

function mcp(cwd: string, calls: { name: string; arguments?: unknown }[], environment = env) {
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...calls.map((params, i) => ({ jsonrpc: '2.0', id: i + 2, method: 'tools/call', params })),
  ];
  const r = spawnSync(process.execPath, [cli, 'mcp'], { cwd, env: environment, input: requests.map(r => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.status, 0, r.stderr);
  const replies = r.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, calls.length + 1);
  return calls.map((_, i) => {
    const reply = replies.find(r => r.id === i + 2);
    assert.ok(reply, `missing reply ${i + 2}`);
    return reply;
  });
}

function status(cwd: string, environment = env) {
  const [structured, readable] = mcp(cwd, [
    { name: 'okproof_status', arguments: { results: 'results.xml', json: true } },
    { name: 'okproof_status', arguments: { results: 'results.xml' } },
  ], environment);
  assert.notEqual(structured.result.isError, true);
  assert.notEqual(readable.result.isError, true);
  return { json: JSON.parse(structured.result.content[0].text), text: readable.result.content[0].text as string };
}

test('real MCP status explains a stale criterion tag even when every ledger row is met', t => {
  const cwd = project(t);
  report(cwd, '#0000');
  const cliGate = gate(cwd);
  const result = status(cwd);
  const stale = cliGate.problems.find(p => p.includes('text changed since this test was tagged'))!;
  assert.ok(stale);
  assert.equal(result.json.done, false);
  assert.equal(result.json.met, 2);
  assert.equal(result.json.total, 2);
  assert.equal(result.json.warnings.filter((w: string) => w === stale).length, 1, JSON.stringify(result.json));
  const action = result.json.todo.find((x: any) => x.id === '142.blue');
  // The additive todo item's verdict must stay in the existing ledger-value
  // vocabulary; its action distinguishes an independent gate failure.
  assert.equal(action.verdict, 'failed');
  assert.match(action.action, /^Gate blocked despite ledger verdict met:/);
  assert.match(result.text, /MET {2}142\.blue/);
  assert.match(action.action, /okproof tag-hash 142.blue/);
  assert.match(result.text, /okproof tag-hash 142.blue/);
  report(cwd, '#' + criterionTextHash('The palette includes blue'));
  assert.equal(gate(cwd).ok, true);
  const clean = status(cwd);
  assert.equal(clean.json.done, true);
  assert.deepEqual(clean.json.todo, []);
  assert.deepEqual(clean.json.warnings, []);
});

test('a failed row with a stale tag retains the separate gate blocker without duplicating the ordinary failure or todo', t => {
  const cwd = project(t);
  report(cwd, '#0000', true, false);
  const cliGate = gate(cwd);
  const result = status(cwd);
  const stale = cliGate.problems.find(p => p.includes('text changed since this test was tagged'))!;
  assert.ok(stale);
  assert.equal(result.json.done, false);
  assert.equal(result.json.todo.length, 2);
  assert.equal(result.json.todo.filter((x: any) => x.id === '142.blue').length, 1);
  assert.equal(result.json.todo.find((x: any) => x.id === '142.blue').verdict, 'failed');
  assert.match(result.json.todo.find((x: any) => x.id === '142.blue').action, /okproof tag-hash 142.blue/);
  assert.deepEqual(result.json.warnings, [stale]);
  report(cwd, '', true, false);
  assert.deepEqual(status(cwd).json.warnings, []);
});

test('criterion-specific differential failures are surfaced even if another diagnostic already describes the row', t => {
  const cwd = project(t);
  report(cwd);
  writeFileSync(join(cwd, '.okproof/diff-142.json'), JSON.stringify({
    criteriaHash: criteriaHash(parseProof(palette)),
    criteria: [{ id: '142.blue', status: 'not-differential' }],
  }));
  const cliGate = gate(cwd);
  const detail = cliGate.problems.find(p => p.includes('NOT DIFFERENTIAL'))!;
  assert.ok(detail);
  const result = status(cwd);
  assert.equal(result.json.done, false);
  assert.equal(result.json.warnings.filter((w: string) => w === detail).length, 1, JSON.stringify(result.json));
  assert.equal(result.json.todo.filter((x: any) => x.id === '142.blue').length, 1);
  assert.match(result.json.todo.find((x: any) => x.id === '142.blue').action, /NOT DIFFERENTIAL/);
  assert.match(result.text, /NOT DIFFERENTIAL/);
});

test('red-first findings retain criterion remediation without adding a new verdict or hiding issue-level blockers', t => {
  const cwd = project(t);
  report(cwd);
  const policy = { ...env, OKPROOF_REQUIRE_RED_FIRST: '1' };
  writeFileSync(join(cwd, '.okproof/redfirst-142.json'), JSON.stringify({
    criteriaHash: criteriaHash(parseProof(palette)),
    criteria: [{ id: '142.red', status: 'red-first' }],
  }));
  const cliGate = gate(cwd, policy);
  const detail = cliGate.problems.find(p => p.includes('142.blue is NOT RED-FIRST'))!;
  assert.ok(detail);
  const failed = status(cwd, policy);
  assert.equal(failed.json.done, false);
  assert.ok(failed.json.warnings.includes(detail));
  const item = failed.json.todo.find((x: any) => x.id === '142.blue');
  assert.equal(item.verdict, 'failed');
  assert.match(item.action, /NOT RED-FIRST/);
  assert.match(failed.text, /NOT RED-FIRST/);
  rmSync(join(cwd, '.okproof/redfirst-142.json'));
  const missing = status(cwd, policy);
  assert.equal(missing.json.done, false);
  assert.match(missing.json.warnings.join(' '), /redfirst-142.json is missing/);
  // This issue-level reason also contained " criterion " and used to be
  // hidden. Its newly rendered text is therefore quoted too.
  assert.match(missing.text, /\n- "#142: red-first proof is required but redfirst-142.json is missing/);
  writeFileSync(join(cwd, '.okproof/verify-142.json'), JSON.stringify({ issue: '142', title: 'Color', baseUrl: 'x', criteriaHash: 'old', results: [] }));
  assert.match(status(cwd, policy).text, /\n- #142: verifier results are stale/);
});

test('real MCP enforces advertised argument shape before reading or writing', t => {
  const cwd = project(t);
  report(cwd);
  const invalid = [
    { name: 'okproof_criteria', arguments: { bogus: 1 } },
    { name: 'okproof_status', arguments: { json: 'yes' } },
    { name: 'okproof_suggest', arguments: { max: 'abc' } },
    { name: 'okproof_status', arguments: { format: 'yaml' } },
    { name: 'okproof_status', arguments: { dir: null } },
    { name: 'okproof_explain', arguments: { id: '142.blue', results: ['results.xml', 1] } },
    { name: 'okproof_ingest_junit', arguments: {} },
    { name: 'okproof_add_criterion', arguments: { issue: '123', text: 'A criterion', title: 'Title', ignored: true } },
    { name: 'okproof_verify_findings', arguments: { findings: [], allow_commands: 'yes' } },
    { name: 'okproof_criteria', arguments: JSON.parse('{"__proto__":{}}') },
  ];
  const replies = mcp(cwd, invalid);
  for (const [index, reply] of replies.entries()) {
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    assert.equal(reply.result.isError, true, JSON.stringify({ input: invalid[index], reply }));
    assert.equal(typeof reply.result.content[0].text, 'string');
  }
  assert.equal(existsSync(join(cwd, '.okproof/123.md')), false);
});

test('MCP keeps documented optional and union argument forms and distinguishes envelope errors', t => {
  const cwd = project(t);
  report(cwd);
  const valid: { name: string; arguments?: unknown }[] = [
    { name: 'okproof_criteria' },
    { name: 'okproof_criteria', arguments: {} },
    { name: 'okproof_status', arguments: { json: true, results: 'results.xml', format: 'junit' } },
    { name: 'okproof_explain', arguments: { id: '142.blue', results: 'results.xml' } },
    { name: 'okproof_explain', arguments: { id: '142.blue', results: ['results.xml'] } },
    { name: 'okproof_suggest', arguments: { max: 3 } },
    { name: 'okproof_verify_findings', arguments: { findings: [], allow_commands: false } },
  ];
  writeFileSync(join(cwd, 'findings.json'), '[]');
  valid.push({ name: 'okproof_verify_findings', arguments: { findings: 'findings.json', allow_commands: false } });
  const invalidEnvelope = [{ name: 'okproof_criteria', arguments: null }, { name: 'okproof_criteria', arguments: [] }, { name: 'unknown' }];
  const replies = mcp(cwd, [...valid, ...invalidEnvelope]);
  for (const reply of replies.slice(0, valid.length)) {
    assert.equal(reply.error, undefined);
    assert.notEqual(reply.result.isError, true, JSON.stringify(reply));
  }
  for (const reply of replies.slice(valid.length)) assert.equal(reply.error?.code, -32602, JSON.stringify(reply));
});

test('an ordinary partial row preserves the distinct reason from actual incomplete report metadata', t => {
  const cwd = project(t);
  writeFileSync(join(cwd, 'results.xml'), '<testsuite name="palette" tests="2"><testcase name="blue [okproof:142.blue]" assertions="1"/></testsuite>');
  const cliGate = gate(cwd);
  const detail = cliGate.problems.find(p => p.includes('142.red is partial') && p.includes('2 tests but holds 1 testcases'))!;
  assert.ok(detail, JSON.stringify(cliGate));
  const result = status(cwd);
  assert.equal(result.json.done, false);
  const todo = result.json.todo.find((x: any) => x.id === '142.red');
  assert.equal(todo.verdict, 'partial');
  assert.ok(result.json.warnings.includes(detail), JSON.stringify(result.json));
  assert.ok(todo.action.includes(detail));
});

test('a saved wrong-build row preserves the actual prior build mismatch reason', t => {
  const cwd = project(t);
  report(cwd);
  const mismatch = { ...env, GITHUB_SHA: 'aaaaaaa', OKPROOF_EXPECT_COMMIT: 'bbbbbbb' };
  const ingest = spawnSync(process.execPath, [cli, 'ingest', 'results.xml'], { cwd, env: mismatch, encoding: 'utf8', timeout: 30_000 });
  assert.equal(ingest.error, undefined, String(ingest.error));
  assert.equal(ingest.status, 0, ingest.stdout + ingest.stderr);
  const cliGate = spawnSync(process.execPath, [cli, 'gate', '--json'], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(cliGate.error, undefined, String(cliGate.error));
  assert.equal(cliGate.status, 1, cliGate.stderr);
  const detail = JSON.parse(cliGate.stdout).problems.find((p: string) => p.includes('142.blue is wrong-build') && p.includes('aaaaaaa') && p.includes('bbbbbbb'));
  assert.ok(detail, cliGate.stdout);
  const [reply] = mcp(cwd, [{ name: 'okproof_status', arguments: { json: true } }]);
  assert.notEqual(reply.result.isError, true, JSON.stringify(reply));
  const result = JSON.parse(reply.result.content[0].text);
  assert.equal(result.done, false);
  const todo = result.todo.find((x: any) => x.id === '142.blue');
  assert.equal(todo.verdict, 'wrong-build');
  assert.ok(result.warnings.includes(detail), JSON.stringify(result));
  assert.ok(todo.action.includes(detail));
});


test('newly surfaced saved-ledger gate warnings quote source-controlled line and control characters in text only', t => {
  const cwd = project(t);
  // Controlled stored evidence: the existing parser validates these fields as
  // strings but does not one-line saved titles/reasons. Both remain gate failures.
  const title = 'blue [okproof:142.blue#0000]\nNEUTRAL_TITLE\rNEUTRAL_CR\u001b[2J\u0085NEUTRAL_NEL\u2028NEUTRAL_LS\u2029NEUTRAL_PS\u202eEND';
  const reason = 'incomplete producer metadata\nNEUTRAL_REASON\u001b[2J\u0085TAIL';
  const ledger = buildLedger(parseProof(palette), [{ title, status: 'passed', assertions: 1 }], {
    strictAssertions: true,
    run: { partial: { partial: true, reasons: [reason] } },
  });
  writeFileSync(join(cwd, '.okproof/ledger-142.json'), JSON.stringify(ledger));
  const cliGate = spawnSync(process.execPath, [cli, 'gate', '--json'], { cwd, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(cliGate.error, undefined, String(cliGate.error));
  assert.equal(cliGate.status, 1, cliGate.stderr);
  const problems: string[] = JSON.parse(cliGate.stdout).problems;
  const stale = problems.find(p => p.includes('text changed since this test was tagged'))!;
  const partial = problems.find(p => p.includes('142.red is partial'))!;
  assert.ok(stale.includes(title), JSON.stringify(stale));
  assert.ok(partial.includes(reason), JSON.stringify(partial));
  const [structured, readable] = mcp(cwd, [
    { name: 'okproof_status', arguments: { json: true } },
    { name: 'okproof_status', arguments: {} },
  ]);
  assert.notEqual(structured.result.isError, true);
  assert.notEqual(readable.result.isError, true);
  const result = JSON.parse(structured.result.content[0].text);
  const plain: string = readable.result.content[0].text;
  assert.equal(result.done, false);
  assert.ok(result.warnings.includes(stale));
  assert.ok(result.warnings.includes(partial));
  const blueAction = result.todo.find((x: any) => x.id === '142.blue').action;
  const redAction = result.todo.find((x: any) => x.id === '142.red').action;
  assert.match(blueAction, /Gate blocked despite ledger verdict met:.*quoted repository data/i);
  assert.match(redAction, /quoted repository data/i);
  assert.doesNotMatch(blueAction + redAction, /[\r\n\u001b\u0085\u2028\u2029\u202e]/u);
  assert.match(blueAction, /\\nNEUTRAL_TITLE/);
  assert.match(redAction, /\\nNEUTRAL_REASON/);
  assert.match(blueAction, /okproof tag-hash 142.blue/);
  assert.doesNotMatch(plain, /\nNEUTRAL_(TITLE|REASON)|[\r\u001b\u0085\u2028\u2029\u202e]/u);
  assert.match(plain, /\\nNEUTRAL_TITLE/);
  assert.match(plain, /\\nNEUTRAL_REASON/);
  assert.match(plain, /\\u0085NEUTRAL_NEL/);
  assert.match(plain, /\\u2028NEUTRAL_LS/);
});


test('MCP suggest enforces the advertised integer range and preserves actual limits and default', t => {
  const cwd = project(t, '## #142 Colors\n- [ ] {#blue} The palette includes blue\n');
  writeFileSync(join(cwd, 'palette.test.ts'), Array.from({ length: 25 }, (_, i) => `test("blue palette candidate ${i}", () => {});`).join('\n'));
  const limits = [1, 20, undefined, 0, 21, 1.5] as const;
  const replies = mcp(cwd, limits.map(max => ({ name: 'okproof_suggest', arguments: { tests: 'palette.test.ts', ...(max === undefined ? {} : { max }) } })));
  for (const [i, expected] of [1, 20, 3].entries()) {
    const reply = replies[i];
    assert.notEqual(reply.result.isError, true, JSON.stringify(reply));
    assert.equal((reply.result.content[0].text.match(/Add \[okproof:142\.blue\]/g) ?? []).length, expected);
  }
  const invalid = replies.slice(3);
  assert.deepEqual(invalid.map(r => r.result.isError === true), [true, true, true], JSON.stringify(invalid));
  for (const r of invalid) assert.match(r.result.content[0].text, /max.*(integer|1|20)/i);
  for (const max of [0, 21, 1.5]) {
    const cliResult = spawnSync(process.execPath, [cli, 'suggest', '--tests', 'palette.test.ts', '--max', String(max)], { cwd, env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(cliResult.error, undefined, String(cliResult.error));
    assert.equal(cliResult.status, 2);
    assert.match(cliResult.stderr, /whole number from 1 to 20/);
  }
});

test('long newly surfaced diagnostic text keeps the remediation suffix while structured JSON remains complete', t => {
  const cwd = project(t);
  const longTitle = 'blue ' + 'x'.repeat(3500) + ' [okproof:142.blue#0000]';
  const ledger = buildLedger(parseProof(palette), [
    { title: longTitle, status: 'passed', assertions: 1 },
    { title: 'red [okproof:142.red]', status: 'passed', assertions: 1 },
  ], { strictAssertions: true });
  writeFileSync(join(cwd, '.okproof/ledger-142.json'), JSON.stringify(ledger));
  const [structured, readable] = mcp(cwd, [
    { name: 'okproof_status', arguments: { json: true } },
    { name: 'okproof_status', arguments: {} },
  ]);
  const result = JSON.parse(structured.result.content[0].text);
  const plain: string = readable.result.content[0].text;
  assert.equal(result.done, false);
  assert.ok(result.warnings.some((p: string) => p.includes(longTitle)));
  assert.ok(!result.todo[0].action.includes('x'.repeat(1000)));
  assert.match(result.todo[0].action, /full diagnostic in JSON warnings/);
  assert.match(result.todo[0].action, /okproof tag-hash 142.blue/);
  assert.ok(!plain.includes('x'.repeat(1000)), 'long untrusted text should be bounded in human mode');
  assert.match(plain, /full diagnostic in JSON warnings/);
  assert.match(plain, /okproof tag-hash 142.blue/);
});
