import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTool, tools } from '../src/mcp/tools.js';
import { cleanEnv } from './helpers/clean-env.js';
import { parseResults, loadResults } from '../src/results-merge.js';
import { inspectResults } from '../src/results-meta.js';
import { buildLedger, parseLedgerText } from '../src/ledger.js';
import { parseProof, claimedCriteria } from '../src/proof.js';
import { applyTagScope } from '../src/tag-scope.js';
const fixture = (name: string) => readFileSync(new URL('../../test/fixtures/junit-otr/native.' + name + '.xml', import.meta.url), 'utf8');
const parse = (xml: string) => parseResults(xml, 'report.xml', 'junit-otr');
const ids = ['blue','tag','nested','dynamic','rows','suite','parent','factory','skip','abort','fail'];
const proof = parseProof('## #71 Native report\n' + ids.map(id=>'- [ ] {#'+id+'} '+id).join('\n'));
const verdicts=(outcomes: ReturnType<typeof parse>, strictAssertions=false)=>Object.fromEntries(buildLedger(proof,outcomes,{strictAssertions}).entries.map(e=>[e.id.split('.')[1],e.verdict]));

test('native JUnit Platform event and converted hierarchy retain leaf identities, statuses and direct tags only',()=>{
  assert.match(fixture('events'),/<e:reported /);
  const a=parse(fixture('events')), b=parse(fixture('hierarchy'));
  const sort=(x:typeof a)=>[...x].sort((l,r)=>String(Reflect.get(l,'nativeCaseDigest')).localeCompare(String(Reflect.get(r,'nativeCaseDigest'))));
  assert.deepEqual(sort(a),sort(b));
  assert.equal(a.length,10);
  assert.equal(new Set(a.map(x=>Reflect.get(x,'nativeCaseDigest'))).size,10);
  assert.ok(a.every(x=>/^[a-f0-9]{64}$/.test(String(Reflect.get(x,'nativeCaseDigest'))) && x.assertions===undefined && x.retryHistory===undefined));
  const rows=a.filter(x=>claimedCriteria(x.title).includes('71.rows'));
  assert.equal(rows.length,2); assert.equal(rows[0]?.title,rows[1]?.title);
  assert.deepEqual(verdicts(a),{blue:'met',tag:'met',nested:'met',dynamic:'met',rows:'met',suite:'untested',parent:'untested',factory:'untested',skip:'failed',abort:'failed',fail:'failed'});
  assert.equal(verdicts(a,true).blue,'unproven');
  assert.equal(verdicts(applyTagScope(a,'suite')).suite,'met');
  assert.equal(parseLedgerText(JSON.stringify(buildLedger(proof,a))).ok,true);
  assert.equal(inspectResults(fixture('events'),'report.xml','junit-otr').testcases,10);
});
test('negative controls reject missing or conflicting evidence rather than yielding a clean pass',()=>{
  const a=fixture('events'), b=fixture('hierarchy');
  const bad=[a.replace('</e:events>',''), a.replace(/<e:finished[^>]*>[\s\S]*?<\/e:finished>/,''),
    a.replace(/<junit:uniqueId>[^<]*<\/junit:uniqueId>/,''),a.replace('<junit:type>CONTAINER</junit:type>','<junit:type>CONTAINER_AND_TEST</junit:type>'),
    a.replace('status="SUCCESSFUL"','status="UNKNOWN"'), a.replace('status="SUCCESSFUL"','status="FAILED"'),
    a.replace('<e:events ', '<!DOCTYPE e:events SYSTEM "https://invalid.local/evil"><e:events '),
    a.replace('<junit:type>TEST</junit:type>','<junit:type><junit:type>TEST</junit:type></junit:type>'),
    b.replace('<result status="SUCCESSFUL"/>',''),b.replace('<result status="SUCCESSFUL"/>','<result status="SUCCESSFUL"/><result status="FAILED"/>')];
  for(const xml of bad){assert.notEqual(xml===a||xml===b,true,'mutation did not change fixture');assert.throws(()=>parse(xml),/JUnit Platform OTR/);}
  assert.throws(()=>parseResults(fixture('events'),'report.xml'),/Open Test Reporting/);
  assert.throws(()=>parseResults(fixture('events'),'report.xml','testng-otr'),/TestNG OTR/);
  const unavailable=a.replace('https://schemas.opentest4j.org/reporting/events/0.2.0','https://schemas.opentest4j.org/reporting/events/0.3.0');
  assert.throws(()=>parseResults(unavailable,'report.xml'),/Open Test Reporting/);
  assert.throws(()=>parse(unavailable),/JUnit Platform OTR/);
  const injected=a.replace('neutral observation','[okproof:71.advisory]');
  assert.ok(parse(injected).every(x=>!claimedCriteria(x.title).includes('71.advisory')));
});
test('SUCCESSFUL terminal outcomes cannot contradict native failure or skip details',()=>{
  for(const view of ['events','hierarchy']){
    const xml=fixture(view);
    for(const status of ['FAILED','SKIPPED','ABORTED']){
      const changed=xml.replace('status="'+status+'"','status="SUCCESSFUL"');
      assert.notEqual(changed,xml);
      assert.throws(()=>parse(changed),/JUnit Platform OTR:.*contradict/);
    }
  }
});
test('repeated long native ancestry is bounded before expanding the suite for every leaf',()=>{
  // Neutral synthetic negative control from the native hierarchy shape: 750 leaves,
  // two long ancestor names and an inherited requirement tag. The input is modest
  // but copying the ancestry into every outcome would amplify it beyond the limit.
  const tag='okproof:71.'+'x'.repeat(3980);
  const start='2000-01-01T00:00:00Z';
  const metadata=(uid:string,type:string,tagged=false)=>'<metadata><junit:uniqueId>'+uid+'</junit:uniqueId><junit:type>'+type+'</junit:type>'+(tagged?'<tags><tag>'+tag+'</tag></tags>':'')+'</metadata>';
  const leaf=(i:number)=>'<h:child start="'+start+'" duration="PT0S" name="leaf">'+metadata('leaf'+i,'TEST')+'<result status="SUCCESSFUL"/></h:child>';
  const report=(count:number)=>'<h:execution xmlns:h="https://schemas.opentest4j.org/reporting/hierarchy/0.2.0" xmlns="https://schemas.opentest4j.org/reporting/core/0.2.0" xmlns:junit="https://schemas.junit.org/open-test-reporting">'+
    '<h:root start="'+start+'" duration="PT1S" name="'+'r'.repeat(4000)+'">'+metadata('root','CONTAINER',true)+
    '<h:child start="'+start+'" duration="PT1S" name="'+'s'.repeat(4000)+'">'+metadata('suite','CONTAINER')+
    Array.from({length:count},(_,i)=>leaf(i)).join('')+'<result status="SUCCESSFUL"/></h:child><result status="SUCCESSFUL"/></h:root></h:execution>';
  assert.equal(parse(report(2)).length,2);
  assert.throws(()=>parse(report(750)),/JUnit Platform OTR:.*aggregate ancestry/);
});
test('CLI gate uses explicit reader with incomplete, default, and strict controls',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'junit-otr-cli-')); t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'.okproof'));
  await writeFile(join(cwd,'.okproof','71.md'),'## #71 Native report\n- [ ] {#blue} Blue palette present\n');
  await writeFile(join(cwd,'report.xml'),fixture('events')); await writeFile(join(cwd,'hierarchy.xml'),fixture('hierarchy'));
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url));
  const gate=(file:string,extra:string[]=[],baseline?:string)=>spawnSync(process.execPath,[cli,'gate','--results',file,'--format','junit-otr','--json',...extra],{cwd,encoding:'utf8',env:cleanEnv(baseline===undefined?{}:{OKPROOF_BASELINE:baseline}),timeout:30000});
  assert.equal(gate('report.xml').status,0,gate('report.xml').stderr);
  assert.equal(gate('hierarchy.xml').status,0);
  assert.equal(gate('report.xml',[],'hierarchy.xml').status,0);
  const short=gate('report.xml',[],'11');
  assert.equal(short.status,2,short.stdout+short.stderr);
  assert.equal(short.stderr,'');
  const shortError=JSON.parse(short.stdout);
  assert.equal(shortError.schemaVersion,1);
  assert.equal(shortError.command,'gate');
  assert.equal(shortError.ok,false);
  assert.equal(shortError.error.code,'read_error');
  assert.match(shortError.error.message,/JUnit Platform OTR: incomplete experimental report/);
  assert.equal(gate('report.xml',['--strict-assertions']).status,1);
  const status=await runTool(tools.find(x=>x.name==='okproof_status')!,{results:'report.xml',format:'junit-otr',json:true},{cwd});
  assert.notEqual(status.isError,true,status.content[0]?.text);
  assert.equal(JSON.parse(status.content[0].text).done,true);
  await assert.rejects(loadResults(['report.xml','hierarchy.xml'],{cwd,format:'junit-otr'}),/one report file/);
  await writeFile(join(cwd,'report.xml'),fixture('events').replace('</e:events>',''));
  assert.notEqual(gate('report.xml').status,0);
});
