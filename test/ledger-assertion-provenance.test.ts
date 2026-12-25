import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { renderLedgerMarkdown, type Ledger, type LedgerEntry } from '../src/ledger.js';
import { whyVerdict } from '../src/explain.js';
import { renderReport } from '../src/comment.js';
import { buildReportHtml } from '../src/report.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = join(process.cwd(), 'dist/src/cli.js');
test('native JUnit static assertion provenance survives the shared ledger and PR markdown', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-provenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.okproof'));
  writeFileSync(join(root, '.okproof', '77.md'), '## #77 Palette\n- [ ] {#color} Select the color\n');
  writeFileSync(join(root, 'palette.test.mjs'), "import {test} from 'node:test';import assert from 'node:assert/strict';test('color [okproof:77.color]',()=>assert.equal(['blue'][0],'blue'));");
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const native = spawnSync(process.execPath, ['--test','--test-reporter=junit','palette.test.mjs'], { cwd: root, env, encoding:'utf8' });
  assert.equal(native.status, 0, native.stderr);
  assert.match(native.stdout, /<testcase name="color \[okproof:77.color\]"/);
  assert.doesNotMatch(native.stdout, /\bassertions=/);
  writeFileSync(join(root,'junit.xml'),native.stdout);
  const ingest = spawnSync(process.execPath,[cli,'ingest','junit.xml','--strict-assertions','--lint','palette.test.mjs'],{cwd:root,env,encoding:'utf8'});
  assert.equal(ingest.status,0,ingest.stderr);
  const ledger: Ledger = JSON.parse(readFileSync(join(root,'.okproof','ledger-77.json'),'utf8'));
  assert.equal(ledger.entries[0]!.verdict,'met');
  assert.equal(ledger.entries[0]!.level,2);
  assert.equal(ledger.entries[0]!.tests[0]!.assertionsFrom,'lint');
  const ledgerMarkdown = readFileSync(join(root,'.okproof','ledger-77.md'),'utf8');
  for (const md of [ledgerMarkdown,renderReport([{ledgers:[ledger]}])]) {
    assert.match(md,/source lint \(runner count unknown\)/);
    assert.match(md,/met \| E2\/E2/);
  }
  const savedPath = join(root, '.okproof', 'ledger-77.json');
  const before = readFileSync(savedPath, 'utf8');
  const report = spawnSync(process.execPath, [cli, 'report', '--out', 'report.html', '.okproof/ledger-77.json'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(report.status, 0, report.stderr);
  const html = readFileSync(join(root, 'report.html'), 'utf8');
  assert.match(html, /1 test\(s\): source lint \(runner count unknown\)/);
  assert.equal(readFileSync(savedPath, 'utf8'), before);

});

test('rendered assertion provenance keeps old count origin unknown and labels existing manual evidence', () => {
  const base: Ledger = { issue: '77', title:'Palette', proven:true, entries:[
    {id:'77.color',text:'Select color',verdict:'met',tests:[{title:'color',status:'passed',assertions:2}]},
    {id:'77.shape',text:'Preserve shape',verdict:'met',tests:[{title:'shape',status:'passed'}]},
    {id:'77.manual',text:'Inspect palette',verdict:'met',tests:[],manual:{tester:'fixture',date:'2026-12-23',result:'pass',signed:true}},
  ] };
  const before = JSON.stringify(base);
  const md = renderLedgerMarkdown(base);
  assert.match(md,/77\.color[^\n]+assertion count recorded \(origin unspecified\)/);
  assert.match(md,/77\.shape[^\n]+assertion count unknown/);
  assert.match(md,/77\.manual[^\n]+manual record \(signed; pass\)/);
  const html = buildReportHtml([{ label: 'saved', ledger: base }]);
  for (const [id, label] of [
    ['77.color', '1 test(s): assertion count recorded (origin unspecified)'],
    ['77.shape', '1 test(s): assertion count unknown'],
    ['77.manual', 'manual record (signed; pass)'],
  ]) {
    const row = html.split('</tr>').find(r => r.includes(`<code>${id}</code>`));
    assert.ok(row?.includes(label), `${id}: saved HTML shows only recorded origin`);
  }

  assert.equal(JSON.stringify(base),before);
});


test('legacy assertion origins agree across explanation, ledger Markdown, PR summary and saved HTML', () => {
  const entry: LedgerEntry = { id: '77.color', text: 'Select color', verdict: 'met', level: 2, required: 2,
    tests: [{ title: 'color', status: 'passed', assertions: 1 }], 'lint-upgraded': ['color'] };
  const second = { title: 'color', status: 'passed', assertions: 2, file: 'second.test.mjs' };
  const ambiguous = { ...entry, tests: [...entry.tests, second] };
  const explicit = { ...entry, tests: [{ ...entry.tests[0]!, assertionsFrom: 'lint' as const }, second] };
  const nonPassing = { ...entry, verdict: 'failed' as const, tests: [{ title: 'color', status: 'skipped', assertions: 0 }] };
  const render = (e: LedgerEntry) => {
    const ledger: Ledger = { issue: '77', title: 'Palette', proven: e.verdict === 'met', entries: [e] };
    const before = JSON.stringify(ledger);
    const outputs = [renderLedgerMarkdown(ledger), renderReport([{ ledgers: [ledger] }]), buildReportHtml([{ label: 'saved', ledger }])];
    assert.equal(JSON.stringify(ledger), before);
    return outputs;
  };
  assert.match(whyVerdict(entry, entry), /source lint.*runner count is unknown/i);
  for (const output of render(entry)) {
    assert.match(output, /1 test\(s\): source lint \(runner count unknown\)/);
    assert.doesNotMatch(output, /assertion count recorded \(origin unspecified\)/);
  }
  assert.match(whyVerdict(ambiguous, ambiguous), /legacy.*multiple.*ambiguous/i);
  for (const output of render(ambiguous)) {
    assert.match(output, /2 test\(s\): legacy source-lint association ambiguous/);
    assert.doesNotMatch(output, /assertion count recorded \(origin unspecified\)|source lint \(runner count unknown\)/);
  }
  for (const output of render(explicit)) {
    assert.match(output, /1 test\(s\): source lint \(runner count unknown\)/);
    assert.match(output, /1 test\(s\): assertion count recorded \(origin unspecified\)/);
  }
  for (const output of render(nonPassing)) {
    assert.doesNotMatch(output, /source lint \(runner count unknown\)|legacy source-lint association ambiguous/);
    assert.match(output, /1 test\(s\): assertion count recorded \(origin unspecified\)/);
  }
});
