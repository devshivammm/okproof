import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Reporter from '../src/playwright.js';
import { parseCTRF } from '../src/ctrf.js';
import { buildLedger, parseLedgerText, type TestOutcome } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { loadResults, mergeOutcomes } from '../src/results-merge.js';
import { streamResultsFile } from '../src/results-stream.js';

const history = (value: TestOutcome): unknown => (value as TestOutcome & { retryHistory?: unknown }).retryHistory;
const seq = (...statuses: string[]) => statuses.map((status, retry) => ({ retry, status }));
const proof = parseProof('## #77 Palette\n- [ ] {#first} blue token\n- [ ] {#retry} red token\n- [ ] {#twice} green token\n- [ ] {#terminal} violet token\n');
const expected = [seq('passed'), seq('failed', 'passed'), seq('failed', 'failed', 'passed'), seq('failed', 'failed', 'failed')];

test('own Playwright reporter retains observed attempts through CTRF and ledger without changing grades', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-retry-history-'));
  try {
    await writeFile(join(root, '77.md'), '## #77 Palette\n- [ ] {#first} blue token\n- [ ] {#retry} red token\n- [ ] {#twice} green token\n- [ ] {#terminal} violet token\n');
    const file = join(root, 'results.json');
    const reporter = new Reporter({ dir: root, resultsFile: file, github: false });
    reporter.onBegin({});
    ['first', 'retry', 'twice', 'terminal'].forEach((id, i) => {
      const title = `token ${id} [okproof:77.${id}]`;
      const t = { title, id, titlePath: () => ['', 'p', 'palette.spec.ts', title], location: { file: 'palette.spec.ts' } };
      for (const a of expected[i]!) reporter.onTestEnd(t as never, { ...a, duration: 1, attachments: [], steps: [{ category: 'expect' }] } as never);
    });
    await reporter.onEnd();
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(raw.results.tests.map((x: { extra?: { okproofRetryHistory?: unknown } }) => x.extra?.okproofRetryHistory), expected);
    const outcomes = parseCTRF(raw);
    assert.deepEqual(outcomes.map(history), expected);
    const streamed = await streamResultsFile(file, 'ctrf', 11);
    assert.deepEqual(streamed.outcomes.map(history), expected);
    const duplicate = join(root, 'duplicate.json');
    await writeFile(duplicate, await readFile(file));
    const merged = await loadResults([file, file, duplicate]);
    assert.deepEqual(merged.outcomes.map(history), expected);
    assert.equal(merged.outcomes.length, 4);
    const ledger = buildLedger(proof, outcomes);
    assert.deepEqual(ledger.entries.map(e => e.verdict), ['met','flaky','flaky','failed']);
    assert.deepEqual(ledger.entries.map(e => e.level), [2,0,0,0]);
    assert.deepEqual(ledger.entries.map(e => history(e.tests[0]!)), expected);
    const parsed = parseLedgerText(JSON.stringify(ledger));
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.deepEqual(parsed.ledger.entries.map(e => history(e.tests[0]!)), expected);
    const stored = JSON.parse(await readFile(join(root, 'ledger-77.json'), 'utf8'));
    assert.deepEqual(stored.entries.map((e: { tests: TestOutcome[] }) => history(e.tests[0]!)), expected);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('explicit complete retry history is bounded, metadata-only and old inputs remain unknown', () => {
  const input = (h?: unknown) => parseCTRF({ results: { tests: [{ name: 'token [okproof:77.first]', status: 'passed', flaky: true, extra: { assertions: 1, ...(h !== undefined ? { okproofRetryHistory: h } : {}) } }] } })[0]!;
  assert.equal(history(input()), undefined);
  assert.equal(input().status, 'flaky');
  assert.deepEqual(history(input(seq('failed', 'passed'))), seq('failed', 'passed'));
  for (const malformed of [[], [{retry: 1, status: 'passed'}], [{retry: 0,status: 'other'}], [{retry: 0,status: 'passed', stdout: 'not retained'}], seq(...Array(33).fill('passed'))]) {
    const out = input(malformed);
    assert.equal(history(out), undefined);
    assert.equal(out.status, 'flaky');
  }
  const standard = parseCTRF({ results: { tests: [{ name: 'x', status: 'passed', retries: 2, retryAttempts: [{status: 'failed'}] }] } })[0]!;
  assert.equal(standard.status, 'flaky');
  assert.equal(history(standard), undefined);
  const conflicting = (status: string, retryHistory: unknown) => parseCTRF({ results: { tests: [{ name: 'x', status, extra: { okproofRetryHistory: retryHistory } }] } })[0]!;
  const noFlaky = conflicting('passed', seq('failed','passed'));
  assert.equal(noFlaky.status, 'passed');
  assert.equal(history(noFlaky), undefined);
  const wrongFinal = conflicting('failed', seq('failed','passed'));
  assert.equal(wrongFinal.status, 'failed');
  assert.equal(history(wrongFinal), undefined);
  const valid = buildLedger(proof, [input(seq('failed','passed'))]);
  const bad = JSON.parse(JSON.stringify(valid));
  bad.entries[0].tests[0].retryHistory = [{retry: 1,status:'passed'}];
  assert.equal(parseLedgerText(JSON.stringify(bad)).ok, false);
  bad.entries[0].tests[0].retryHistory = seq('passed');
  assert.equal(parseLedgerText(JSON.stringify(bad)).ok, false);
});

test('duplicate report histories are idempotent, while conflicting or unknown history stays unknown', () => {
  const item = (h?: unknown, status = 'passed') => parseCTRF({ results: { tests: [{ name:'token [okproof:77.first]', filePath:'palette.spec.ts', status, flaky:true, extra: {assertions:1,...(h!==undefined?{okproofRetryHistory:h}:{})} }] } })[0]!;
  const a = item(seq('failed','passed'));
  const b = item(seq('failed','failed','passed'));
  assert.deepEqual(history(mergeOutcomes([[a],[a]])[0]!), seq('failed','passed'));
  assert.equal(history(mergeOutcomes([[a],[b]])[0]!), undefined);
  assert.equal(history(mergeOutcomes([[a],[item()]])[0]!), undefined);
  const failed = item(seq('failed','failed'), 'failed');
  const worst = mergeOutcomes([[a],[failed]])[0]!;
  assert.equal(worst.status, 'failed');
  assert.equal(history(worst), undefined);
});


test('reporter with missing or over-cap observed ordinals leaves history unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-retry-unknown-'));
  try {
    await writeFile(join(root,'77.md'), '## #77 Palette\n- [ ] {#first} blue token\n');
    const file = join(root,'results.json');
    const reporter = new Reporter({ dir: root, resultsFile: file, github: false });
    reporter.onBegin({});
    const observe = (id: string, ordinals: number[]) => {
      const title = `${id} token [okproof:77.first]`;
      const t = {id, title, titlePath: () => ['', 'p', 'palette.spec.ts', title]};
      ordinals.forEach((retry,i) => reporter.onTestEnd(t as never, {retry,status: i===ordinals.length-1?'passed':'failed',duration:1,attachments:[],steps:[{category:'expect'}]} as never));
    };
    observe('late', [1]);
    observe('gap', [0,2]);
    observe('over-cap', Array.from({length:33},(_,i)=>i));
    await reporter.onEnd();
    const out = parseCTRF(await readFile(file,'utf8'));
    assert.equal(out.length,3);
    assert.ok(out.every(t=>t.status==='flaky' && history(t)===undefined));
  } finally { await rm(root,{recursive:true,force:true}); }
});
