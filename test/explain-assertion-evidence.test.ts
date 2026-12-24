import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { whyVerdict } from '../src/explain.js';
import { buildLedger, type LedgerEntry } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { cleanEnv } from './helpers/clean-env.js';

const tested = { id: '7.1', text: 'Read a blue token', verdict: 'met', level: 2, required: 2 } as const;
test('met explanation reports recorded assertion evidence without inventing runtime provenance', () => {
  const why = (tests: LedgerEntry['tests'], rest: Partial<LedgerEntry> = {}) =>
    whyVerdict({ ...tested, tests, ...rest }, tested);
  assert.match(why([{title:'recorded',status:'passed',assertions:2}]), /records? a positive assertion count/i);
  assert.doesNotMatch(why([{title:'recorded',status:'passed',assertions:2}]), /made a real assertion/i);
  const oldStatic = why([{title:'inferred',status:'passed',assertions:1}], {'lint-upgraded':['inferred']});
  assert.match(oldStatic, /source lint.*static/i);
  assert.match(oldStatic, /runner count.*unknown/i);
  assert.doesNotMatch(oldStatic, /made a real assertion/i);
  const mixed = why([{title:'positive',status:'passed',assertions:2},{title:'unknown',status:'passed'}]);
  assert.match(mixed, /positive assertion count/i);
  assert.match(mixed, /counts.*unknown/i);
  const manual = why([], { manual:{tester:'neutral-tester',date:'2099-01-01',result:'pass',signed:false} });
  assert.equal(manual, 'An unsigned manual record reports a pass for this criterion.');
});

test('native unknown-count compatibility and static lint explanations are truthful without changing gate grades', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-neutral-explain-'));
  try {
    mkdirSync(join(cwd,'.okproof')); mkdirSync(join(cwd,'test'));
    writeFileSync(join(cwd,'.okproof','7.md'),'## #7 Color tokens\n- [ ] Read a blue token\n- [ ] Read an amber token\n- [ ] Sort two color tokens\n');
    writeFileSync(join(cwd,'test','colors.test.mjs'),"import {test} from 'node:test';\nimport assert from 'node:assert/strict';\n" +
      "test('Read a blue token [okproof:7.1]', () => { const token='blue'; });\n" +
      "test('Read an amber token [okproof:7.2]', () => { assert.ok(true); });\n" +
      "test('Sort two color tokens [okproof:7.3]', () => { assert.deepEqual(['blue','amber'].sort(), ['amber','blue']); });\n");
    const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
    const run = (args: string[], input?: string) => spawnSync(process.execPath,args,{cwd,env,input,encoding:'utf8',timeout:60000});
    const report = run(['--test','--test-reporter=junit','test/colors.test.mjs']);
    assert.equal(report.status,0,report.stderr);
    assert.doesNotMatch(report.stdout,/assertions=/); writeFileSync(join(cwd,'junit.xml'),report.stdout);
    const cli = join(process.cwd(),'dist','src','cli.js');
    const call = (args: string[],input?: string) => run([cli,...args],input);
    const gate = (flags:string[]) => call(['gate','--results','junit.xml','--require-issues','7',...flags]);
    const explain = (id:string,flags:string[]) => {
      const r=call(['explain',id,'--results','junit.xml','--json',...flags]);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    };
    assert.equal(gate([]).status,0,'documented compatibility behavior must remain');
    for (const id of ['7.1','7.2','7.3']) {
      const e=explain(id,[]);
      assert.equal(e.schemaVersion,1);assert.equal(e.verdict,'met');assert.equal(e.level,2);
      assert.match(e.why,/assertion counts?.*unknown/i);
      assert.match(e.why,/compatibility/i);
      assert.doesNotMatch(e.why,/made a real assertion/i);
    }
    assert.equal(gate(['--strict-assertions']).status,1);
    assert.equal(gate(['--strict-assertions','--lint','test']).status,1);
    for (const id of ['7.1','7.2']) {
      const weak=explain(id,['--strict-assertions','--lint','test']);
      assert.equal(weak.verdict,'unproven');assert.equal(weak.level,1);
    }
    const inferred=explain('7.3',['--strict-assertions','--lint','test']);
    assert.equal(inferred.verdict,'met');assert.equal(inferred.level,2);
    assert.match(inferred.why,/source lint.*static/i);
    assert.match(inferred.why,/runner count.*unknown/i);
    assert.doesNotMatch(inferred.why,/made a real assertion/i);
    const messages=[
      {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'okproof_explain',arguments:{id:'7.1',results:'junit.xml'}}},
    ];
    const m=call(['mcp'], messages.map(x=>JSON.stringify(x)).join('\n')+'\n');
    assert.equal(m.status,0,m.stderr);
    const reply=m.stdout.trim().split('\n').map(line=>JSON.parse(line)).find(x=>x.id===2);
    assert.ok(reply);assert.notEqual(reply.result.isError,true);
    assert.match(reply.result.content[0].text,/assertion counts?.*unknown/i);
    assert.doesNotMatch(reply.result.content[0].text,/made a real assertion/i);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

test('same-title explicit lint provenance does not hide another recorded positive count', () => {
  const proof = parseProof('## #7 Color tokens\n- [ ] Read a blue token\n');
  const title = 'Read a blue token [okproof:7.1]';
  const entry = buildLedger(proof, [
    { title, file: 'test/first.test.mjs', status: 'passed', assertions: 2 },
    { title, file: 'test/second.test.mjs', status: 'passed', assertions: 1, assertionsFrom: 'lint' },
  ], { strictAssertions: true }).entries[0]!;
  assert.equal(entry.verdict, 'met');
  assert.deepEqual(entry['lint-upgraded'], [title]);
  const explicit = whyVerdict(entry, proof.criteria[0]!);
  assert.match(explicit, /records? a positive assertion count/i);
  assert.match(explicit, /source lint.*static/i);
  assert.doesNotMatch(explicit, /no positive assertion count/i);

  const legacy: LedgerEntry = { ...entry, tests: entry.tests.map(({ assertionsFrom, ...outcome }) => outcome) };
  const ambiguous = whyVerdict(legacy, proof.criteria[0]!);
  assert.match(ambiguous, /legacy.*multiple.*ambiguous/i);
  assert.doesNotMatch(ambiguous, /at least one passing test records a positive assertion count/i);
  assert.doesNotMatch(ambiguous, /source lint supplied static assertion evidence/i);
});

test('strict mixed known and unknown counts do not imply compatibility was active', () => {
  const proof = parseProof('## #7 Color tokens\n- [ ] Read a blue token\n');
  const title = 'Read a blue token [okproof:7.1]';
  const entry = buildLedger(proof, [
    { title, status: 'passed', assertions: 2, file: 'test/first.test.mjs' },
    { title, status: 'passed', file: 'test/second.test.mjs' },
  ], { strictAssertions: true, minLevel: 1 }).entries[0]!;
  assert.equal(entry.verdict, 'met');
  const explanation = whyVerdict(entry, proof.criteria[0]!);
  assert.match(explanation, /unknown counts do not establish that assertions ran/i);
  assert.match(explanation, /compatibility policy may accept/i);
  assert.doesNotMatch(explanation, /compatibility acceptance/i);
});
