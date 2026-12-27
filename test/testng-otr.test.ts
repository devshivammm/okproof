import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { runTool, tools } from '../src/mcp/tools.js';
import { parseResults, loadResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
import { buildLedger, parseLedgerText, renderLedgerMarkdown, EXPECTED_FAILURE } from '../src/ledger.js';
import { buildCheckOutput } from '../src/checks.js';
import { buildSarif } from '../src/sarif.js';
import { finalize } from '../src/finalize.js';
import { buildReportHtml } from '../src/report.js';
import { parseProof } from '../src/proof.js';
import { applyMapping, parseMapping } from '../src/mapping.js';

const fixture = (name: string) => readFileSync(new URL('../../test/fixtures/testng-otr/' + name, import.meta.url), 'utf8');
const parse = (xml: string) => parseResults(xml, 'report.xml', 'testng-otr');
const mapped = (x: ReturnType<typeof parse>, title: string) =>
  applyMapping(x, parseMapping(JSON.stringify({'501.shared':[title]}))).outcomes;
const proof = parseProof('## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');

test('experimental TestNG OTR identical rows retain two logical outcomes and exact reported attempt histories in both views', () => {
  const events=fixture('identical-parallel-rows.events.xml'), hierarchy=fixture('identical-parallel-rows.hierarchy.xml');
  const a=parse(events), b=parse(hierarchy);
  assert.deepEqual(a,b);
  assert.equal(a.length,2);
  assert.ok(a.every(x=>/^[0-9a-f]{64}$/.test(String(Reflect.get(x,'otrInvocationDigest')))));
  assert.equal(new Set(a.map(x=>Reflect.get(x,'otrInvocationDigest'))).size,2);
  assert.deepEqual(a.map(x=>x.status), ['passed','flaky']);
  assert.deepEqual(a.map(x=>x.retryHistory), [[{retry:0,status:'passed'}],[{retry:0,status:'failed'},{retry:1,status:'passed'}]]);
  assert.ok(a.every(x=>x.assertions===undefined && !x.title.includes('[okproof:')));
  assert.equal(inspectResults(events,'report.xml','testng-otr').testcases,2);
  const l=buildLedger(proof,mapped(a,'test'),{strictAssertions:true});
  assert.equal(l.entries[0]?.verdict,'flaky');
  assert.equal(l.entries[0]?.tests.length,2);
  assert.equal(parseLedgerText(JSON.stringify(l)).ok,true);
  assert.equal(buildLedger(proof,a).entries[0]?.verdict,'untested');
});
test('first attempt pass is compatible only after explicit mapping, never manufactures strict runtime assertions', () => {
  const a=parse(fixture('first-attempt-success.events.xml'));
  assert.deepEqual(a,parse(fixture('first-attempt-success.hierarchy.xml')));
  const outcomes=mapped(a,'passes');
  assert.equal(buildLedger(proof,outcomes).entries[0]?.verdict,'met');
  assert.equal(buildLedger(proof,outcomes,{strictAssertions:true}).entries[0]?.verdict,'unproven');
  assert.equal(buildLedger(proof,a).entries[0]?.verdict,'untested');
});
test('UNAVAILABLE history is not invented and config error is not a test', () => {
  const a=parse(fixture('unknown-history.events.xml'));
  assert.deepEqual(a,parse(fixture('unknown-history.hierarchy.xml')));
  assert.equal(a.length,2);
  assert.ok(a.every(x=>x.retryHistory===undefined && x.status!=='passed'));
  assert.equal(buildLedger(proof,mapped(a,'test')).entries[0]?.verdict,'failed');
  assert.ok(inspectResults(fixture('unknown-history.events.xml'),'report.xml','testng-otr').truncated.length > 0);
});
test('exhausted retries and normal configuration-failure skips cannot become passing evidence',()=>{
  const r=parse(fixture('retries.events.xml'));
  assert.deepEqual(r.map(x=>x.status).sort(), ['failed','flaky']);
  const q=parse(fixture('configuration-failure.events.xml'));
  assert.equal(q.length,2); assert.ok(q.every(x=>x.status==='skipped'));
});
test('missing/mismatched identity, contradictory metadata and malformed XML fail closed', () => {
  const x=fixture('identical-parallel-rows.events.xml');
  for(const bad of [
    x.replace('https://testng.org/otr/experimental/0.1.0','https://invalid.local/0.1.0'),
    x.replace('id="5" kind="INVOCATION"','id="4" kind="INVOCATION"'),
    x.replace('attempts="2" history="COMPLETE"','attempts="3" history="COMPLETE"'),
    x.replace('recovered="true"','recovered="false"'),
    x.replace('number="2"','number="1"'),
    x.replace('resultId="00000000-0000-0000-0000-000000000003"','resultId="00000000-0000-0000-0000-000000000002"'),
    x.replace('<testng:node id="5" kind="INVOCATION" parentId="3"></testng:node>',''),
    x.replace('</e:events>',''),
    x.replace('<e:finished id="4"', '<e:finished id="5"'),
    x.replace('<e:events ', '<!DOCTYPE e:events SYSTEM "https://invalid.local/evil"><e:events '),
  ]) assert.throws(()=>parse(bad), /TestNG OTR/);
});
test('explicit single-file reader will not silently deduplicate event/hierarchy or accept mixed inputs',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'testng-otr-private-'));
  try{
    await writeFile(join(dir,'events.xml'),fixture('identical-parallel-rows.events.xml'));
    await writeFile(join(dir,'hierarchy.xml'),fixture('identical-parallel-rows.hierarchy.xml'));
    const r=await loadResults(['events.xml'],{cwd:dir,format:'testng-otr'});
    assert.equal(r.outcomes.length,2); assert.equal(r.metas[0]?.testcases,2);
    await assert.rejects(loadResults(['events.xml','hierarchy.xml'],{cwd:dir,format:'testng-otr'}),/one report file/);
    await assert.rejects(loadResults(['events.xml'],{cwd:dir,format:'testng-otr'},{bufferedFileBytes:10,bufferedRunBytes:100,runBytes:1000}),/larger than/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('CLI gate and MCP fresh status use same explicit reader and conservative evidence policy',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'testng-otr-cli-mcp-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'.okproof'));
  await writeFile(join(cwd,'.okproof','501.md'),'## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');
  await writeFile(join(cwd,'.okproof','mapping.json'),JSON.stringify({'501.shared':['test']}));
  await writeFile(join(cwd,'report.xml'),fixture('identical-parallel-rows.events.xml'));
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
  const r=spawnSync(process.execPath,[cli,'gate','--results','report.xml','--format','testng-otr','--json'],{cwd,encoding:'utf8',env:cleanEnv({}),timeout:30000});
  assert.equal(r.status,1,r.stderr);
  const gate=JSON.parse(r.stdout);
  assert.equal(gate.dirs[0].ledgers[0].criteria[0].verdict,'flaky');
  assert.equal(gate.dirs[0].ledgers[0].criteria[0].tests,2);
  const tool=tools.find(x=>x.name==='okproof_status')!;
  const result=await runTool(tool,{results:'report.xml',format:'testng-otr',json:true},{cwd});
  assert.notEqual(result.isError,true);
  const status=JSON.parse(result.content[0].text);
  assert.equal(status.done,false);
  assert.equal(status.todo[0].verdict,'flaky');
  const invalid=await runTool(tool,{results:'report.xml',format:'generic-otr',json:true},{cwd});
  assert.equal(invalid.isError,true);
});

test('namespace spoof and unsupported core-only report cannot be accepted by the experimental reader',()=>{
  const xml=fixture('identical-parallel-rows.events.xml');
  const bad=[
    xml.replace('https://schemas.opentest4j.org/reporting/events/0.2.0','https://fake.example/events'),
    xml.replace('xmlns:testng="https://testng.org/otr/experimental/0.1.0"','xmlns:testng="https://fake.example/extension"'),
    '<e:events xmlns:e="https://schemas.opentest4j.org/reporting/events/0.2.0"><e:started id="1" name="looks like a test"/><e:finished id="1"/></e:events>',
    '<testsuite><testcase name="test [okproof:501.shared]"/></testsuite>',
  ];
  for(const b of bad)assert.throws(()=>parse(b),/TestNG OTR/);
});

test('explicit adapter rejects unsupported final status, wrong placement, malformed XML and reversed per-node event time',()=>{
  const x=fixture('identical-parallel-rows.events.xml');
  const changes=[
    x.replace('attempts="2" history="COMPLETE" recovered="true" status="SUCCESS"','attempts="2" history="COMPLETE" recovered="true" status="BOGUS"'),
    x.replace('<testng:node id="5" kind="INVOCATION"','<testng:node id="5"kind="INVOCATION"'),
    x.replace('<testng:invocation dataProvider="rows" rowIndex="1"></testng:invocation>','<testng:invocation dataProvider="rows" rowIndex="1"><testng:outcome history="UNAVAILABLE"/></testng:invocation>'),
    x.replace('<e:reported id="5" time="2026-01-01T00:00:06Z">','<e:reported id="5" time="2025-01-01T00:00:06Z">'),
    x.replace('<testng:attempt end="2026-01-01T00:00:07Z"','<testng:attempt end="2026-01-01T00:00:03Z"'),
  ];
  for(const b of changes)assert.throws(()=>parse(b),/TestNG OTR/);
});
test('unknown history does not convey a stable logical identity, and unrecognized requirement metadata does not claim proof',()=>{
  const a=parse(fixture('unknown-history.events.xml'));
  assert.ok(a.every(x=>Reflect.get(x,'otrInvocationDigest')===undefined));
  const b=parse(fixture('first-attempt-success.events.xml'));
  assert.ok(b.every(x=>!x.title.includes('[okproof:') && x.assertions===undefined));
});

test('hierarchy cannot hide a sibling or failed container behind unsupported structure',()=>{
  const x=fixture('identical-parallel-rows.hierarchy.xml');
  const bad=[
    x.replace('<h:child duration="PT2S"','<h:child xmlns:h="https://fake.example/hierarchy" duration="PT2S"'),
    x.replace('<testng:configurations failed="0" passed="6" skipped="0"/>','<testng:configurations failed="1" passed="6" skipped="0"/>'),
    x.replace('<testng:node id="3" kind="CLASS" parentId="2"/>','<testng:node id="3" kind="INVOCATION" parentId="2"/>'),
    x.replace('<h:child duration="PT6S"','<h:root duration="PT6S"').replace('</h:child>\n    </h:child>\n  </h:root>', '</h:root>\n    </h:child>\n  </h:root>'),
  ];
  for(const b of bad)assert.throws(()=>parse(b),/TestNG OTR/);
});
test('partial producer histories cannot drive a clean gate from the same experimental report',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'testng-otr-partial-')); t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'report.xml'),fixture('unknown-history.events.xml'));
  await assert.rejects(loadResults(['report.xml'],{cwd,format:'testng-otr'}),/incomplete|unavailable|configuration/i);
});

test('explicit OTR baseline path uses logical invocation counts and rejects incompatible source instead of zero',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'testng-otr-baseline-')); t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'.okproof'));
  await writeFile(join(cwd,'.okproof','501.md'),'## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');
  await writeFile(join(cwd,'.okproof','mapping.json'),JSON.stringify({'501.shared':['passes']}));
  await writeFile(join(cwd,'current.xml'),fixture('first-attempt-success.events.xml'));
  await writeFile(join(cwd,'baseline.xml'),fixture('identical-parallel-rows.hierarchy.xml'));
  await writeFile(join(cwd,'legacy.xml'),'<testsuite><testcase name="passes"/></testsuite>');
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
  const gate=(baseline:string)=>spawnSync(process.execPath,[cli,'gate','--results','current.xml','--format','testng-otr','--baseline',baseline,'--json'],{cwd,encoding:'utf8',env:cleanEnv({}),timeout:30000});
  const count=gate('1'); assert.equal(count.status,0,count.stderr);
  for(const baseline of ['baseline.xml','2','legacy.xml']){
    const r=gate(baseline); assert.equal(r.status,2,baseline+': '+r.stderr);
    assert.equal(r.stderr, '');
    const error = JSON.parse(r.stdout).error;
    assert.equal(error.code, 'read_error');
    assert.match(error.message, /TestNG OTR/i);
  }
});

test('attempt metadata cannot be moved to start or container nodes',()=>{
  const x=fixture('identical-parallel-rows.events.xml');
  const reported=x.match(/<e:reported id="5"[^>]*><attachments>([\s\S]*?)<\/attachments><\/e:reported>/)!;
  assert.ok(reported);
  const attempt=reported[1]!;
  const started=x.match(/<e:started id="5"[^>]*>[\s\S]*?<\/e:started>/)![0]!;
  const moved=x.replace(reported[0],'').replace(started,started.replace('</e:started>', '<attachments>'+attempt+'</attachments></e:started>'));
  const container=x.replace('<e:finished id="3" time="2026-01-01T00:00:09Z"></e:finished>', '<e:finished id="3" time="2026-01-01T00:00:09Z"><attachments>'+attempt+'</attachments></e:finished>');
  assert.notEqual(moved,x); assert.notEqual(container,x);
  assert.throws(()=>parse(moved),/TestNG OTR/);
  assert.throws(()=>parse(container),/TestNG OTR/);
});

test('configuration nodes cannot disappear as successful, absent or aborted while suite claims zero failures',()=>{
  const x=fixture('configuration-failure.events.xml');
  const hidden=x.replace('failed="1" passed="0" skipped="0"','failed="0" passed="0" skipped="0"');
  for(const status of ['SUCCESSFUL','FAILED','ABORTED']){
    const b=hidden.replace('status="ERRORED"','status="'+status+'"');
    assert.notEqual(b,hidden);
    assert.throws(()=>parse(b),/TestNG OTR/);
  }
  const absent=hidden.replace(/<result status="ERRORED">[\s\S]*?<\/result>/,'');
  assert.notEqual(absent,hidden); assert.throws(()=>parse(absent),/TestNG OTR/);
  const actual=parse(x);
  assert.equal(actual.length,2); assert.ok(actual.every(o=>o.status==='skipped'));
});

test('an experimental TestNG container carrying a terminal status is refused',()=>{
  const x=fixture('identical-parallel-rows.events.xml');
  const bad=x.replace('<e:finished id="3" time="2026-01-01T00:00:09Z"></e:finished>', '<e:finished id="3" time="2026-01-01T00:00:09Z"><result status="ABORTED"/></e:finished>');
  assert.notEqual(bad,x); assert.throws(()=>parse(bad),/TestNG OTR/);
});

test('MCP result capabilities disclose explicit experimental TestNG OTR, not general OTR',()=>{
  for(const name of ['okproof_status','okproof_ingest_junit','okproof_explain']){
    const tool=tools.find(x=>x.name===name)!;
    const schema=tool.inputSchema as {properties:Record<string,{enum?:string[];description?:string}>};
    assert.deepEqual(schema.properties.format?.enum,['junit','ctrf','testng-otr','junit-otr','nunit','cucumber-messages']);
    const path=schema.properties[name==='okproof_ingest_junit'?'file':'results'];
    assert.match(path?.description??'',/experimental testng-otr/i);
    assert.match(path?.description??'',/explicit/i);
  }
});

test('recognizable OTR root cannot silently fall through generic JUnit in mixed reports, including streaming',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'testng-otr-mixed-')); t.after(()=>rm(cwd,{recursive:true,force:true}));
  const otr=fixture('identical-parallel-rows.events.xml');
  const junit='<testsuite><testcase name="passes [okproof:501.shared]"/></testsuite>';
  await writeFile(join(cwd,'otr.xml'),otr);
  await writeFile(join(cwd,'junit.xml'),junit);
  for(const format of [undefined,'junit'] as const){
    for(const limits of [undefined,{bufferedFileBytes:10,bufferedRunBytes:10000,runBytes:10000}]){
      await assert.rejects(loadResults(['otr.xml','junit.xml'],{cwd,format},limits),/explicit.*testng-otr/i);
    }
  }
  const generic='<testsuite><system-out><![CDATA[<e:events xmlns:e="https://schemas.opentest4j.org/reporting/events/0.2.0"/>]]></system-out><testcase name="pass"/></testsuite>';
  assert.equal(parseResults(generic,'generic.xml').length,1);
});

test('pinned experimental native OTR corpus preserves outcomes and identities in both views',()=>{
  const expected=[
    ['configuration-failure',['skipped','skipped']],
    ['first-attempt-success',['passed']],
    ['identical-parallel-rows',['passed','flaky']],
    ['outcomes',['failed','failed','skipped','passed','skipped']],
    ['parameters-and-factory',['passed','passed','passed','passed']],
    ['retries',['failed','flaky']],
    ['success-percentage',['failed','passed','failed','passed']],
    ['unknown-history',['other','skipped']],
  ] as const;
  for(const [name,statuses] of expected){
    const events=fixture(name+'.events.xml'), hierarchy=fixture(name+'.hierarchy.xml');
    const a=parse(events), b=parse(hierarchy);
    assert.deepEqual(a,b,name);
    assert.deepEqual(a.map(x=>x.status),statuses,name);
    assert.equal(inspectResults(events,'events.xml','testng-otr').testcases,statuses.length,name);
    assert.deepEqual(inspectResults(events,'events.xml','testng-otr').truncated,inspectResults(hierarchy,'hierarchy.xml','testng-otr').truncated,name);
    assert.ok(a.every(x=>x.assertions===undefined),name);
    const identities=a.map(x=>Reflect.get(x,'otrInvocationDigest')).filter(Boolean);
    assert.equal(new Set(identities).size,name==='unknown-history'?0:statuses.length,name);
  }
});

test('native empirical parameter identities and tolerated failures cannot hide missing or failed proof',()=>{
  for(const view of ['events','hierarchy']){
    const params=parse(fixture('parameters-and-factory.'+view+'.xml'));
    const eur=mapped(params,'converts on EUR');
    assert.equal(buildLedger(proof,eur).entries[0]?.tests.length,2);
    assert.equal(buildLedger(proof,eur).entries[0]?.verdict,'unproven');
    assert.equal(buildLedger(proof,eur,{strictAssertions:true}).entries[0]?.verdict,'unproven');
    const normal=mapped(parse(fixture('outcomes.'+view+'.xml')),'throwsTheExpectedException');
    assert.equal(buildLedger(proof,normal).entries[0]?.verdict,'met');
    assert.equal(buildLedger(proof,normal,{strictAssertions:true}).entries[0]?.verdict,'unproven');
    const xml=fixture('success-percentage.'+view+'.xml');
    const tolerated=mapped(parse(xml),'halfOfThemPass');
    assert.equal(buildLedger(proof,tolerated).entries[0]?.tests.length,4);
    assert.equal(buildLedger(proof,tolerated).entries[0]?.verdict,'failed');
    assert.equal(buildLedger(proof,tolerated,{strictAssertions:true}).entries[0]?.verdict,'failed');
    const contradicted=xml.replace(/(<testng:outcome\b[^>]*\bstatus=")SUCCESS_PERCENTAGE_FAILURE(")/,'$1SUCCESS$2');
    assert.notEqual(contradicted,xml);
    assert.throws(()=>parse(contradicted),/TestNG OTR:.*disagree/);
  }
});

/** Synthetic two-invocation reductions of the genuine pinned success-percentage
 * event fixture; not additional upstream runs. Keep each selected invocation's
 * native status and attempt/result identity; remove the other complete nodes. */
function twoRows(ids: readonly string[]): string {
  let xml=fixture('success-percentage.events.xml');
  for(const id of ['4','5','6','7']) if(!ids.includes(id)) {
    xml=xml.replace(new RegExp('<e:started id="'+id+'"[\\s\\S]*?</e:started>\\n?'),'')
      .replace(new RegExp('<e:finished id="'+id+'"[\\s\\S]*?</e:finished>\\n?'),'');
  }
  return xml.replaceAll('invocationCount="4"','invocationCount="2"');
}

test('TestNG OTR ambiguous title mapping preserves both observed verdicts in either order without granting proof',()=>{
  for(const [ids,statuses,verdict] of [
    [['4','5'],['failed','passed'],'failed'],
    [['5','6'],['passed','failed'],'failed'],
    [['5','7'],['passed','passed'],'unproven'],
  ] as const){
    const raw=parse(twoRows(ids));
    const mapping=applyMapping(raw,parseMapping(JSON.stringify({'501.shared':['halfOfThemPass']})));
    assert.deepEqual(raw.map(o=>o.status),statuses);
    assert.equal(new Set(raw.map(o=>o.otrInvocationDigest)).size,2);
    assert.ok(raw.every(o=>o.assertions===undefined && o.retryHistory?.length===1));
    assert.deepEqual(mapping.outcomes.map(o=>o.status),statuses);
    assert.deepEqual(mapping.outcomes.map(o=>o.retryHistory),raw.map(o=>o.retryHistory));
    assert.deepEqual(mapping.outcomes.map(o=>o.otrInvocationDigest),raw.map(o=>o.otrInvocationDigest));
    assert.ok(mapping.outcomes.every(o=>o.assertions===undefined));
    for (const strictAssertions of [false,true]){
      const ledger=buildLedger(proof,mapping.outcomes,{strictAssertions});
      assert.equal(ledger.proven,false);
      const entry=ledger.entries[0]!;
      assert.equal(entry.verdict,verdict);
      assert.equal(entry.tests.length,2);
      assert.match(entry.reason??'',/ambiguous.*TestNG OTR/i);
      assert.equal(parseLedgerText(JSON.stringify(ledger)).ok,true);
    }
  }
  // Same-title rows in other formats retain their existing group policy.
  const other=[{title:'halfOfThemPass',status:'passed'},{title:'halfOfThemPass',status:'passed'}];
  assert.equal(buildLedger(proof,mapped(other,'halfOfThemPass')).entries[0]?.verdict,'met');
});

test('CLI and MCP report ambiguous TestNG OTR duplicate-title mapping, preserving failure precedence',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'testng-otr-ambiguous-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'.okproof'));
  await writeFile(join(cwd,'.okproof','501.md'),'## #501 Neutral trial\n- [ ] {#shared} Required behavior\n');
  await writeFile(join(cwd,'.okproof','mapping.json'),JSON.stringify({'501.shared':['halfOfThemPass']}));
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
  const tool=tools.find(x=>x.name==='okproof_status')!;
  for(const [ids,expected] of [
    [['4','5'],'failed'],[['5','6'],'failed'],[['5','7'],'unproven'],
  ] as const){
    await writeFile(join(cwd,'report.xml'),twoRows(ids));
    const r=spawnSync(process.execPath,[cli,'gate','--results','report.xml','--format','testng-otr','--json'],{cwd,encoding:'utf8',env:cleanEnv({}),timeout:30000});
    assert.equal(r.status,1,r.stdout+r.stderr);
    const gate=JSON.parse(r.stdout);
    assert.equal(gate.dirs[0].ledgers[0].criteria[0].verdict,expected);
    assert.equal(gate.dirs[0].ledgers[0].criteria[0].tests,2);
    assert.match(gate.problems.join('\n'),/ambiguous.*TestNG OTR/i);
    const statusResult=await runTool(tool,{results:'report.xml',format:'testng-otr',json:true},{cwd});
    assert.notEqual(statusResult.isError,true);
    const status=JSON.parse(statusResult.content[0].text);
    assert.equal(status.done,false);
    assert.equal(status.todo[0].verdict,expected);
    assert.match(status.todo[0].action,/ambiguous.*TestNG OTR/i);
  }
});

test('one retry history is one logical row, not an ambiguous title mapping',()=>{
  for(const view of ['events','hierarchy']){
    const raw=parse(fixture('retries.'+view+'.xml'));
    const outcomes=mapped(raw,'recovers');
    const entry=buildLedger(proof,outcomes).entries[0]!;
    assert.equal(entry.verdict,'flaky');
    assert.equal(entry.reason,undefined);
    assert.equal(entry.tests.length,1);
    assert.equal(entry.tests[0]?.ambiguousOtrClaims,undefined);
    assert.equal(entry.tests[0]?.assertions,undefined);
    assert.deepEqual(entry.tests[0]?.retryHistory,[{retry:0,status:'failed'},{retry:1,status:'passed'}]);
  }
});

test('ambiguous TestNG OTR mapping remains conservative with quarantine and build assessments',()=>{
  const raw=parse(fixture('identical-parallel-rows.events.xml'));
  const outcomes=mapped(raw,'test');
  const quarantined=outcomes.map(o=>o.status==='flaky'?{...o,quarantined:{owner:'fixture',expires:'2027-12-31'}}:o);
  const l=buildLedger(proof,quarantined);
  assert.equal(l.entries[0]?.verdict,'unproven');
  assert.equal(l.entries[0]?.tests.length,2);
  assert.equal(l.entries[0]?.quarantined?.length,1);
  const saved=parseLedgerText(JSON.stringify(l));
  assert.equal(saved.ok,true);
  if(saved.ok){
    const entry=saved.ledger.entries[0]!;
    assert.ok(entry.tests.every(o=>o.ambiguousOtrClaims?.includes('501.shared')));
    assert.ok(entry.tests.every(o=>o.assertions===undefined));
    assert.deepEqual(entry.tests.map(o=>o.retryHistory),raw.map(o=>o.retryHistory));
  }
  const wrong=buildLedger(proof,quarantined,{run:{build:{ok:false,recorded:{source:'results',commit:'abcdef0'},expected:{commits:['0123456']},reason:'different revision'}}});
  assert.equal(wrong.entries[0]?.verdict,'wrong-build');
  assert.match(wrong.entries[0]?.reason??'',/different revision/);
  const partial=buildLedger(proof,quarantined,{run:{partial:{partial:true,reasons:['interrupted report'],interrupted:[quarantined[0]!.title]}}});
  assert.equal(partial.entries[0]?.verdict,'partial');
  assert.match(partial.entries[0]?.reason??'',/cut off/);
});

test('TestNG OTR ambiguity is accurately labeled in annotations, SARIF and ledger Markdown',()=>{
  const location=new Map([['501.shared',{file:'.okproof/501.md',line:2}]]);
  for(const [ids,expected] of [[['5','7'],'unproven'],[['4','5'],'failed']] as const){
    const ledger=buildLedger(proof,mapped(parse(twoRows(ids)),'halfOfThemPass'));
    const groups=[{dir:'.okproof',ledgers:[ledger],proofLines:location}];
    const annotation=buildCheckOutput(groups,{ok:false,problems:[]}).annotations[0]!;
    const sarif=buildSarif(groups).runs[0]!.results[0]!;
    assert.match(annotation.message,/Ambiguous TestNG OTR/);
    assert.match(sarif.message.text,/Ambiguous TestNG OTR/);
    assert.match(renderLedgerMarkdown(ledger),/Ambiguous TestNG OTR/);
    if(expected==='unproven'){
      assert.match(annotation.title,/UNPROVEN \(ambiguous mapping\)/);
      assert.match(sarif.message.text,/UNPROVEN \(ambiguous mapping\)/);
      assert.doesNotMatch(annotation.message,/asserted nothing/i);
      assert.doesNotMatch(sarif.message.text,/no assertions/i);
    }else {
      assert.match(annotation.title,/FAILED/);
      assert.match(annotation.message,/Failing:.*\(failed\)/);
      assert.match(sarif.message.text,/Failing:.*\(failed\)/);
    }
  }
  const flaky=buildLedger(proof,mapped(parse(fixture('identical-parallel-rows.events.xml')),'test'));
  const markdown=renderLedgerMarkdown(flaky);
  assert.match(markdown,/passed only on retry/i);
  assert.match(markdown,/Ambiguous TestNG OTR/);
  const group=[{dir:'.okproof',ledgers:[flaky],proofLines:location}];
  assert.match(buildCheckOutput(group,{ok:false,problems:[]}).annotations[0]!.message,/Passed only on a retry/);
  assert.match(buildCheckOutput(group,{ok:false,problems:[]}).annotations[0]!.message,/Ambiguous TestNG OTR/);
  assert.match(buildSarif(group).runs[0]!.results[0]!.message.text,/Ambiguous TestNG OTR/);

  // Generic no-assertion diagnostics are not changed.
  const weak=buildLedger(proof,[{title:'weak [okproof:501.shared]',status:'passed',assertions:0}]);
  const generic=[{dir:'.okproof',ledgers:[weak],proofLines:location}];
  assert.match(buildCheckOutput(generic,{ok:false,problems:[]}).annotations[0]!.title,/UNPROVEN \(no assertions\)/);
  assert.match(buildSarif(generic).runs[0]!.results[0]!.message.text,/UNPROVEN \(no assertions\)/);
});

test('ledger Markdown preserves a withheld expected-failure cause alongside OTR ambiguity',()=>{
  // Synthetic combined diagnostic control, not a native producer result.
  const rows=mapped(parse(twoRows(['4','5'])),'halfOfThemPass').map(o=>o.status==='failed'
    ? {...o,status:EXPECTED_FAILURE,retryHistory:undefined}:o);
  const entry=buildLedger(proof,rows);
  assert.equal(entry.entries[0]?.verdict,'failed');
  assert.match(entry.entries[0]?.reason??'',/withheld:.*test\.fail\(\)/);
  assert.match(entry.entries[0]?.reason??'',/Ambiguous TestNG OTR/);
  const markdown=renderLedgerMarkdown(entry);
  assert.match(markdown,/withheld:.*test\.fail\(\)/);
  assert.match(markdown,/Ambiguous TestNG OTR/);
});

test('finalize distinguishes ambiguous TestNG OTR from ordinary weak assertions in its summary',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'okproof-otr-finalize-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'501.md'),'## #501 Neutral trial\n- [ ] {#shared} Required behavior\n- [ ] {#weak} Other criterion\n');
  const outcomes=[...mapped(parse(twoRows(['5','7'])),'halfOfThemPass'),{title:'weak [okproof:501.weak]',status:'passed',assertions:0}];
  const result=await finalize(outcomes,{dir,github:false,run:{}});
  assert.match(result.lines.join('\n'),/1 unproven \(ambiguous TestNG OTR mapping\)/);
  assert.match(result.lines.join('\n'),/1 unproven \(no assertions\)/);
  assert.doesNotMatch(result.lines.join('\n'),/2 unproven \(no assertions\)/);
});

test('HTML attention guidance isolates ambiguous criterion and preserves independent proof',()=>{
  const two= parseProof('## #501 Neutral trial\n- [ ] {#shared} Required behavior\n- [ ] {#other} Independent behavior\n');
  const outcomes=[...mapped(parse(twoRows(['5','7'])),'halfOfThemPass'),{title:'independent [okproof:501.other]',status:'passed',assertions:1}];
  const ledger=buildLedger(two,outcomes);
  assert.deepEqual(ledger.entries.map(e=>e.verdict),['unproven','met']);
  // Saved ledger can omit optional evidence gaps: next step must still be accurate.
  const saved={...ledger,entries:ledger.entries.map(e=>({...e,gaps:undefined}))};
  const html=buildReportHtml([{label:'neutral',ledger:saved}]);
  assert.match(html,/Next: Ambiguous TestNG OTR title mapping/);
  assert.doesNotMatch(html,/Next: [^<]*(?:assertion|asserts nothing)/i);
});
