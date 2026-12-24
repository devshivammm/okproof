import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Explained } from '../src/explain.js';
import { buildLedger, type TestOutcome } from '../src/ledger.js';
import { addManualRecord, readManualEvidence } from '../src/manual-evidence.js';
import { parseProof } from '../src/proof.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const raw = [
  '## #1 Color tokens',
  '- [ ] {#approved E1} The blue token is visible',
  '- [ ] {#rejected E1} The amber marker is aligned',
  '- [ ] {#strong E2} The green label is legible',
  '- [ ] {#automated E1} The violet marker renders',
  '',
].join('\n');
const labels = [
  ['approved', 'pass'],
  ['rejected', 'fail'],
  ['strong', 'pass'],
  ['automated', 'pass'],
] as const;
const tester = 'fixture-reviewer';
const notes = 'fixture private note';
const tag = (id: string) => `[okproof:${id}]`;
const resultFile = 'results.xml';
const anAutomatedFailure: TestOutcome = {
  title: `The violet marker renders ${tag('1.automated')}`,
  status: 'failed',
  assertions: 2,
};

async function withProject(run: (root: string, dir: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'okproof-explain-manual-'));
  const dir = join(root, '.okproof');
  try {
    await mkdir(dir);
    await writeFile(join(dir, '1.md'), raw);
    await writeFile(join(root, resultFile), `<testsuite><testcase name="${anAutomatedFailure.title}" assertions="2"><failure/></testcase></testsuite>`);
    const proof = parseProof(raw);
    for (const [label, result] of labels) {
      await addManualRecord({ dir, proof, criterion: `1.${label}`, tester, result, build: 'a'.repeat(40), date: '2026-12-01', notes });
    }
    const { evidence, problems } = await readManualEvidence(dir, proof, { commits: [] });
    assert.deepEqual(problems, []);
    const ledger = buildLedger(proof, [anAutomatedFailure], { adversarial: new Map([...evidence].map(([id, manual]) => [id, { manual }])) });
    await writeFile(join(dir, 'ledger-1.json'), JSON.stringify(ledger));
    await run(root, dir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function execute(cwd: string, arguments_: string[], acceptManual: boolean, input?: string): string {
  const result = spawnSync(process.execPath, [cli, ...arguments_], {
    cwd, input, encoding: 'utf8', timeout: 60_000,
    env: cleanEnv({ OKPROOF_ACCEPT_MANUAL: acceptManual ? '1' : undefined }),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout.trimEnd();
}

const argsFor = (label: string, fromResults: boolean) => ['explain', `1.${label}`, ...(fromResults ? ['--results', resultFile] : [])];

function mcpLines(cwd: string, which: readonly string[], fromResults: boolean, acceptManual: boolean): string[] {
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...which.map((label, i) => ({
      jsonrpc: '2.0', id: i + 2, method: 'tools/call',
      params: { name: 'okproof_explain', arguments: { id: `1.${label}`, ...(fromResults ? { results: resultFile } : {}) } },
    })),
  ];
  const output = execute(cwd, ['mcp'], acceptManual, messages.map((m) => JSON.stringify(m)).join('\n') + '\n');
  const replies = output.split('\n').map((line) => JSON.parse(line) as { id: number; result?: { isError?: boolean; content?: { text: string }[] } });
  return which.map((_, i) => {
    const result = replies.find((line) => line.id === i + 2)?.result;
    assert.equal(result?.isError === true, false, result?.content?.[0]?.text);
    const text = result?.content?.[0]?.text;
    assert.ok(text?.includes('\n\n'));
    return text!.slice(text!.indexOf('\n\n') + 2);
  });
}

function cliExplanation(cwd: string, label: string, fromResults: boolean, acceptManual: boolean): Explained {
  const rawJson = execute(cwd, [...argsFor(label, fromResults), '--json'], acceptManual);
  const result = JSON.parse(rawJson) as Explained;
  assert.doesNotMatch(rawJson, /fixture private note|fixture-reviewer/);
  assert.deepEqual(Object.keys(result).sort(), ['schemaVersion', 'command', 'id', 'issue', 'text', 'source', 'verdict', 'level', 'required', 'why', 'tests', 'gaps'].sort());
  return result;
}

test('stored explanations attribute manual verdicts without dropping the ledger trust warning', async () => {
  await withProject(async (cwd) => {
    const cases = [
      ['approved', 'met', /unsigned manual record.*reports a pass/i],
      ['rejected', 'failed', /unsigned manual record.*reports a failure/i],
      ['strong', 'insufficient', /unsigned manual record.*E1.*requires E2/i],
    ] as const;
    const cliText = cases.map(([label]) => execute(cwd, argsFor(label, false), false));
    const viaMcp = mcpLines(cwd, cases.map(([label]) => label), false, false);
    assert.deepEqual(viaMcp, cliText);
    for (const [index, [label, verdict, why]] of cases.entries()) {
      const answer = cliExplanation(cwd, label, false, false);
      assert.equal(answer.source, 'committed-ledger');
      assert.equal(answer.verdict, verdict);
      assert.deepEqual(answer.tests, []);
      assert.match(answer.why, why);
      assert.match(cliText[index]!, /committed ledger file, which may be stale or hand-written/);
      assert.doesNotMatch(cliText[index]!, /fixture private note|fixture-reviewer/);
    }
  });
});

test('fresh CLI and MCP explanations honor manual opt-in without overriding a tagged test', async () => {
  await withProject(async (cwd) => {
    const cases = [
      ['approved', 'met', /unsigned manual record.*reports a pass/i],
      ['rejected', 'failed', /unsigned manual record.*reports a failure/i],
      ['strong', 'insufficient', /unsigned manual record.*E1.*requires E2/i],
      ['automated', 'failed', /claiming test did not pass/i],
    ] as const;
    const cliText = cases.map(([label]) => execute(cwd, argsFor(label, true), true));
    const viaMcp = mcpLines(cwd, cases.map(([label]) => label), true, true);
    assert.deepEqual(viaMcp, cliText);
    for (const [index, [label, verdict, why]] of cases.entries()) {
      const answer = cliExplanation(cwd, label, true, true);
      assert.equal(answer.source, 'results');
      assert.equal(answer.verdict, verdict);
      assert.match(answer.why, why);
      assert.equal(answer.tests.length, label === 'automated' ? 1 : 0);
      if (label === 'automated') assert.doesNotMatch(answer.why, /manual/i);
      assert.doesNotMatch(cliText[index]!, /fixture private note|fixture-reviewer/);
    }
    const off = cliExplanation(cwd, 'approved', true, false);
    assert.equal(off.verdict, 'untested');
    assert.deepEqual(mcpLines(cwd, ['approved'], true, false), [execute(cwd, argsFor('approved', true), false)]);
  });
});

test('fresh CLI and MCP explanations do not count manual records for stale criteria', async () => {
  await withProject(async (cwd, dir) => {
    const changed = raw.replace('The blue token is visible', 'The blue token is hidden');
    assert.notEqual(changed, raw, 'the stale-criteria control must actually change the criterion text');
    await writeFile(join(dir, '1.md'), changed);
    const answer = cliExplanation(cwd, 'approved', true, true);
    assert.equal(answer.verdict, 'untested');
    assert.equal(answer.source, 'results');
    assert.doesNotMatch(answer.why, /manual/i);
    assert.deepEqual(mcpLines(cwd, ['approved'], true, true), [execute(cwd, argsFor('approved', true), true)]);
  });
});
